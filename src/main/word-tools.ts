/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 * Copyright (c) 2026 B5-Software
 *
 * This file is part of Could I Be Your Partner.
 *
 * Office-Word 工具实现：读取用 mammoth/officeparser，生成用 docx，
 * 模板填充用 docxtemplater + pizzip，样式与元数据读取用正规解析器。
 * 不做“解包 + 正则拼 XML”的硬解。
 */

'use strict';

const fs = require('fs');
const path = require('path');
const { extractOfficeText } = require('./services/office-text') as {
  extractOfficeText(filePath: string): Promise<string>;
};

const { resolveImagePath } = require('./ppt-maker') as {
  resolveImagePath(
    imagePath: unknown,
    workspaceRoot: string,
  ): { ok: true; abs: string } | { ok: false; error: string };
};

interface AdmZipEntry {
  getData(): Buffer;
}

interface AdmZipInstance {
  getEntry(name: string): AdmZipEntry | null;
}

interface AdmZipConstructor {
  new (filePath?: string): AdmZipInstance;
}

interface XmlParserOptions {
  ignoreAttributes?: boolean;
  attributeNamePrefix?: string;
  isArray?: (name: string) => boolean;
}

type XmlRecord = Record<string, unknown>;

interface XmlParserInstance {
  parse(input: string): XmlRecord;
}

interface XmlParserConstructor {
  new (options?: XmlParserOptions): XmlParserInstance;
}

interface MammothMessage {
  message?: string;
}

interface MammothResult {
  value?: string;
  messages?: MammothMessage[];
}

interface MammothModule {
  convertToHtml(input: { path: string }): Promise<MammothResult>;
  extractRawText(input: { path: string }): Promise<MammothResult>;
}

interface WordBlock {
  type?: unknown;
  level?: unknown;
  text?: unknown;
  align?: unknown;
  bold?: unknown;
  italic?: unknown;
  items?: unknown;
  headers?: unknown;
  rows?: unknown;
  path?: unknown;
  width?: unknown;
  height?: unknown;
  lines?: unknown;
}

interface WordDocumentSpec {
  blocks?: unknown;
  author?: unknown;
  title?: unknown;
  subtitle?: unknown;
  outputPath?: unknown;
}

interface WordMetadataAccumulator {
  title?: unknown;
  subject?: unknown;
  creator?: unknown;
  keywords?: unknown;
  description?: unknown;
  lastModifiedBy?: unknown;
  createdAt?: unknown;
  modifiedAt?: unknown;
  revision?: string | null;
  pageCount?: number | null;
  wordCount?: number | null;
  application?: string;
}

interface WordStyleInfo {
  id: string;
  name: string;
  type: string;
  basedOn: string;
  next: string;
}

function requireAdmZip(): AdmZipConstructor | null {
  try {
    return require('adm-zip') as AdmZipConstructor;
  } catch {
    return null;
  }
}

function requireXMLParser(): XmlParserConstructor | null {
  try {
    return require('fast-xml-parser').XMLParser as XmlParserConstructor;
  } catch {
    return null;
  }
}

function cleanText(v: unknown, max = 20000): string {
  return String(v ?? '')
    .trim()
    .slice(0, max);
}

function isDocx(filePath: string): boolean {
  return path.extname(filePath).toLowerCase() === '.docx';
}
function isOdt(filePath: string): boolean {
  return path.extname(filePath).toLowerCase() === '.odt';
}

function sanitizeDocxName(name: unknown): string {
  let n = String(name || '')
    .replace(/[\\/:*?"<>|]/g, '-')
    .replace(/\s+/g, ' ')
    .trim();
  if (!n) n = 'document.docx';
  if (!/\.docx$/i.test(n)) n += '.docx';
  return n;
}

function textVal(node: unknown): string {
  if (node === null || node === undefined) return '';
  if (typeof node === 'object') {
    const record = node as Record<string, unknown>;
    if (typeof record['#text'] === 'string') return record['#text'];
    return String(record['#text'] ?? node ?? '');
  }
  return String(node);
}

/**
 * 提取 Word 文本。
 * - .docx → mammoth（纯文本 / HTML）
 * - .odt → officeparser（纯文本）
 */
async function extractWordText(filePath?: string, format: unknown = 'text') {
  if (!filePath || !fs.existsSync(filePath))
    return { ok: false, error: '文件不存在: ' + (filePath || '') };
  const fmt = String(format || 'text').toLowerCase();
  if (isDocx(filePath)) {
    try {
      const mammoth = require('mammoth') as MammothModule;
      const result =
        fmt === 'html'
          ? await mammoth.convertToHtml({ path: filePath })
          : await mammoth.extractRawText({ path: filePath });
      return {
        ok: true,
        type: 'docx',
        format: fmt,
        content: result.value || '',
        warnings: (result.messages || [])
          .map((m: MammothMessage) => (m && m.message ? m.message : String(m)))
          .slice(0, 20),
      };
    } catch (e) {
      const err = e as Error;
      return { ok: false, error: `读取docx失败：${err.message}` };
    }
  }
  if (isOdt(filePath)) {
    if (fmt !== 'text') return { ok: false, error: '.odt 仅支持 text 格式提取' };
    try {
      const content = await extractOfficeText(filePath);
      return { ok: true, type: 'odt', format: 'text', content: content || '' };
    } catch (e) {
      const err = e as Error;
      return { ok: false, error: `读取odt失败：${err.message}` };
    }
  }
  return { ok: false, error: '仅支持 .docx / .odt 文件' };
}

/**
 * 用 docx 库按结构化 blocks 生成新文档。
 * blocks: heading / paragraph / bullets / numbered / table / image / pageBreak / spacer
 */
async function createWordDocument(spec: WordDocumentSpec = {}, workspacePath = '') {
  const docx = require('docx');
  const {
    Document,
    Packer,
    Paragraph,
    TextRun,
    HeadingLevel,
    Table,
    TableRow,
    TableCell,
    WidthType,
    AlignmentType,
    ImageRun,
    PageBreak,
    BorderStyle,
    ShadingType,
  } = docx;

  const blocks: unknown[] = Array.isArray(spec.blocks) ? spec.blocks : [];
  if (!blocks.length) return { ok: false, error: 'blocks 不能为空' };
  const maxChildren = 2000;
  const children: unknown[] = [];

  const alignMap: Record<string, unknown> = {
    left: AlignmentType.LEFT,
    center: AlignmentType.CENTER,
    right: AlignmentType.RIGHT,
    justify: AlignmentType.JUSTIFIED,
  };
  const headingLevels: unknown[] = [
    HeadingLevel.HEADING_1,
    HeadingLevel.HEADING_2,
    HeadingLevel.HEADING_3,
    HeadingLevel.HEADING_4,
    HeadingLevel.HEADING_5,
    HeadingLevel.HEADING_6,
  ];

  try {
    for (let i = 0; i < blocks.length && children.length < maxChildren; i++) {
      const b = (blocks[i] || {}) as WordBlock;
      const type = String(b.type || 'paragraph').toLowerCase();
      if (type === 'heading') {
        const level = Math.max(1, Math.min(6, Number(b.level) || 1));
        children.push(
          new Paragraph({
            heading: headingLevels[level - 1],
            spacing: { before: 240, after: 160 },
            children: [new TextRun({ text: cleanText(b.text, 5000) })],
          }),
        );
      } else if (type === 'paragraph') {
        children.push(
          new Paragraph({
            alignment: alignMap[String(b.align).toLowerCase()] || AlignmentType.LEFT,
            spacing: { after: 120 },
            children: [
              new TextRun({
                text: cleanText(b.text, 5000),
                bold: !!b.bold,
                italics: !!b.italic,
              }),
            ],
          }),
        );
      } else if (type === 'bullets' || type === 'numbered') {
        const items: unknown[] = (Array.isArray(b.items) ? b.items : []).slice(0, 200);
        for (const item of items) {
          children.push(
            new Paragraph({
              bullet: type === 'bullets' ? { level: 0 } : undefined,
              numbering:
                type === 'numbered' ? { reference: 'default-numbering', level: 0 } : undefined,
              spacing: { after: 80 },
              children: [new TextRun({ text: cleanText(item, 2000) })],
            }),
          );
        }
      } else if (type === 'table') {
        const headers: unknown[] = (Array.isArray(b.headers) ? b.headers : []).slice(0, 12);
        const rows: unknown[] = (Array.isArray(b.rows) ? b.rows : []).slice(0, 100);
        const tableRows = [];
        if (headers.length) {
          tableRows.push(
            new TableRow({
              children: headers.map(
                (h) =>
                  new TableCell({
                    shading: { fill: 'E8EEF8', type: ShadingType.CLEAR, color: 'auto' },
                    margins: { top: 80, bottom: 80, left: 120, right: 120 },
                    children: [
                      new Paragraph({
                        children: [new TextRun({ text: cleanText(h, 2000), bold: true })],
                      }),
                    ],
                  }),
              ),
            }),
          );
        }
        for (const r of rows) {
          tableRows.push(
            new TableRow({
              children: (Array.isArray(r) ? r : []).slice(0, headers.length || 12).map(
                (c: unknown) =>
                  new TableCell({
                    margins: { top: 80, bottom: 80, left: 120, right: 120 },
                    children: [
                      new Paragraph({ children: [new TextRun({ text: cleanText(c, 2000) })] }),
                    ],
                  }),
              ),
            }),
          );
        }
        if (tableRows.length) {
          children.push(
            new Table({
              width: { size: 100, type: WidthType.PERCENTAGE },
              rows: tableRows,
              borders: {
                top: { style: BorderStyle.SINGLE, size: 4 },
                bottom: { style: BorderStyle.SINGLE, size: 4 },
                left: { style: BorderStyle.SINGLE, size: 4 },
                right: { style: BorderStyle.SINGLE, size: 4 },
                insideHorizontal: { style: BorderStyle.SINGLE, size: 4 },
                insideVertical: { style: BorderStyle.SINGLE, size: 4 },
              },
            }),
          );
        }
      } else if (type === 'image') {
        const imgRes = resolveImagePath(b.path, workspacePath);
        if (!imgRes.ok)
          return { ok: false, error: `第 ${i + 1} 个内容块图片错误：${imgRes.error}` };
        const imgBuf = fs.readFileSync(imgRes.abs);
        children.push(
          new Paragraph({
            alignment: AlignmentType.CENTER,
            children: [
              new ImageRun({
                data: imgBuf,
                transformation: {
                  width: Number(b.width) > 0 ? Number(b.width) : 420,
                  height: Number(b.height) > 0 ? Number(b.height) : 280,
                },
              }),
            ],
          }),
        );
      } else if (type === 'pagebreak') {
        children.push(new Paragraph({ children: [new PageBreak()] }));
      } else if (type === 'spacer') {
        children.push(
          new Paragraph({
            spacing: { after: Math.max(0, Number(b.lines) || 1) * 120 },
            children: [],
          }),
        );
      } else {
        children.push(
          new Paragraph({
            spacing: { after: 120 },
            children: [new TextRun({ text: cleanText(b.text, 5000) })],
          }),
        );
      }
    }

    const doc = new Document({
      creator: cleanText(spec.author, 200) || 'CIBYP',
      title: cleanText(spec.title, 400),
      description: cleanText(spec.subtitle, 400),
      sections: [{ properties: {}, children }],
    });
    const buffer = await Packer.toBuffer(doc);

    const rawOut = String(spec.outputPath || 'document.docx').trim();
    const outAbs = path.isAbsolute(rawOut)
      ? path.normalize(rawOut)
      : path.resolve(workspacePath || process.cwd(), sanitizeDocxName(rawOut));
    if (!/\.docx$/i.test(outAbs)) return { ok: false, error: '输出文件必须以 .docx 结尾' };
    fs.mkdirSync(path.dirname(outAbs), { recursive: true });
    fs.writeFileSync(outAbs, buffer);
    return { ok: true, path: outAbs, fileName: path.basename(outAbs), blockCount: children.length };
  } catch (e) {
    const err = e as Error;
    return { ok: false, error: err && err.message ? err.message : String(err) };
  }
}

/**
 * 用 docxtemplater + pizzip 按 {{KEY}} 占位符填充模板并另存。
 * 占位符被 Word 拆成多个 run 也能正确合并替换，保留全部格式。
 */
function fillWordTemplate(
  templatePath?: string,
  outputPath?: string,
  data: unknown = {},
  workspacePath = '',
) {
  try {
    const PizZip = require('pizzip');
    const Docxtemplater = require('docxtemplater');
    if (!templatePath || !fs.existsSync(templatePath))
      return { ok: false, error: '模板不存在: ' + (templatePath || '') };
    if (!isDocx(templatePath)) return { ok: false, error: '模板必须是 .docx 文件' };

    const zip = new PizZip(fs.readFileSync(templatePath));
    const doc = new Docxtemplater(zip, {
      paragraphLoop: true,
      linebreaks: true,
      nullGetter: () => '',
      // docxtemplater v3 默认分隔符已改为单花括号，这里显式保持经典的 {{KEY}} 语法
      delimiters: { start: '{{', end: '}}' },
    });
    doc.render(data && typeof data === 'object' ? data : {});

    const rawOut = String(outputPath || 'filled.docx').trim();
    const outAbs = path.isAbsolute(rawOut)
      ? path.normalize(rawOut)
      : path.resolve(workspacePath || path.dirname(templatePath), sanitizeDocxName(rawOut));
    if (!/\.docx$/i.test(outAbs)) return { ok: false, error: '输出文件必须以 .docx 结尾' };
    fs.mkdirSync(path.dirname(outAbs), { recursive: true });
    fs.writeFileSync(outAbs, doc.getZip().generate({ type: 'nodebuffer', compression: 'DEFLATE' }));
    return { ok: true, path: outAbs, fileName: path.basename(outAbs) };
  } catch (e) {
    const err = e as Error | null | undefined;
    return { ok: false, error: `模板填充失败：${err && err.message ? err.message : String(err)}` };
  }
}

/**
 * 读取 Word 元数据。
 * docx → docProps/core.xml + docProps/app.xml；odt → meta.xml。
 * 使用 fast-xml-parser 正规解析（非正则硬解）。
 */
async function getWordMetadata(filePath?: string) {
  if (!filePath || !fs.existsSync(filePath))
    return { ok: false, error: '文件不存在: ' + (filePath || '') };
  if (!isDocx(filePath) && !isOdt(filePath))
    return { ok: false, error: '仅支持 .docx / .odt 文件' };
  try {
    const AdmZip = requireAdmZip();
    const XMLParser = requireXMLParser();
    if (!AdmZip) return { ok: false, error: '缺少 adm-zip 依赖' };
    if (!XMLParser) return { ok: false, error: '缺少 fast-xml-parser 依赖' };
    const zip = new AdmZip(filePath);
    const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '@_' });
    const m: WordMetadataAccumulator = {};

    if (isDocx(filePath)) {
      const core = zip.getEntry('docProps/core.xml');
      const app = zip.getEntry('docProps/app.xml');
      if (core) {
        const p =
          (parser.parse(core.getData().toString('utf8'))['cp:coreProperties'] as
            XmlRecord | undefined) || {};
        m.title =
          (p['dc:title'] !== undefined
            ? p['dc:title']
            : p['dcterms:title'] !== undefined
              ? p['dcterms:title']
              : '') || '';
        m.subject = p['dc:subject'] || '' || '';
        m.creator = p['dc:creator'] || '' || '';
        m.keywords = p['cp:keywords'] || '' || '';
        m.description = p['dc:description'] || '' || '';
        m.lastModifiedBy = p['cp:lastModifiedBy'] || '' || '';
        m.createdAt = p['dcterms:created'] || p['dcterms:created'] || '' || '';
        m.modifiedAt = p['dcterms:modified'] || '' || '';
        m.revision = (p['cp:revision'] as string | undefined) || '' || null;
      }
      if (app) {
        const p =
          (parser.parse(app.getData().toString('utf8'))['ep:extended-properties'] as
            XmlRecord | undefined) || {};
        const props = (p['ep:Properties'] as XmlRecord | undefined) || {};
        m.pageCount = Number(props['ep:Pages']) || null;
        m.wordCount = Number(props['ep:Words']) || null;
        m.application = (p['ep:Application'] as string | undefined) || '';
      }
    } else {
      const meta = zip.getEntry('meta.xml');
      if (meta) {
        const p =
          (parser.parse(meta.getData().toString('utf8'))['office:document-meta'] as
            XmlRecord | undefined) || {};
        const office = (p['office:meta'] as XmlRecord | undefined) || {};
        const titleNode = Array.isArray(office['dc:title'])
          ? office['dc:title'][0]
          : office['dc:title'];
        const creatorNode = Array.isArray(office['dc:creator'])
          ? office['dc:creator'][0]
          : office['dc:creator'];
        m.title = textVal(titleNode);
        m.creator = textVal(creatorNode);
        m.keywords = '';
        m.description = textVal(office['meta:description']);
        m.createdAt = office['meta:creation-date'] || '' || '';
        m.modifiedAt = office['dc:date'] || '' || '';
        const stats = (office['meta:document-statistic'] as XmlRecord | undefined) || {};
        m.pageCount = Number(stats['@_meta:page-count']) || null;
        m.wordCount = Number(stats['@_meta:word-count']) || null;
        m.revision = (office['meta:editing-cycles'] as string | undefined) || '' || null;
        m.application = (office['meta:generator'] as string | undefined) || '';
      }
    }
    const stat = fs.statSync(filePath);
    return {
      ok: true,
      type: isDocx(filePath) ? 'docx' : 'odt',
      metadata: {
        title: textVal(m.title),
        subject: textVal(m.subject),
        creator: textVal(m.creator),
        keywords: textVal(m.keywords),
        description: textVal(m.description),
        lastModifiedBy: textVal(m.lastModifiedBy),
        createdAt: textVal(m.createdAt),
        modifiedAt: textVal(m.modifiedAt),
        revision: m.revision || null,
        pageCount: m.pageCount || null,
        wordCount: m.wordCount || null,
        application: m.application || '',
      },
      file: { size: stat.size, modifiedAt: stat.mtime.toISOString() },
    };
  } catch (e) {
    const err = e as Error;
    return { ok: false, error: `读取元数据失败：${err.message}` };
  }
}

/**
 * 读取 Word 样式列表。用 fast-xml-parser 解析 styles.xml（正规 XML 解析，非正则）。
 */
function listWordStyles(filePath?: string) {
  try {
    if (!filePath || !fs.existsSync(filePath))
      return { ok: false, error: '文件不存在: ' + (filePath || '') };
    if (!isDocx(filePath) && !isOdt(filePath))
      return { ok: false, error: '仅支持 .docx / .odt 文件' };
    const AdmZip = requireAdmZip();
    const XMLParser = requireXMLParser();
    if (!AdmZip) return { ok: false, error: '缺少 adm-zip 依赖' };
    if (!XMLParser) return { ok: false, error: '缺少 fast-xml-parser 依赖' };

    const zip = new AdmZip(filePath);
    const styles: WordStyleInfo[] = [];
    if (isDocx(filePath)) {
      const entry = zip.getEntry('word/styles.xml');
      if (!entry) return { ok: true, type: 'docx', styles: [], count: 0 };
      const parser = new XMLParser({
        ignoreAttributes: false,
        attributeNamePrefix: '@_',
        isArray: (name) => name === 'w:style',
      });
      const parsed = parser.parse(entry.getData().toString('utf8'));
      const root = (parsed['w:styles'] as XmlRecord | undefined) || {};
      const list = (root['w:style'] as XmlRecord[] | undefined) || [];
      for (const st of list) {
        const nameNode = (st['w:name'] as XmlRecord | undefined) || {};
        styles.push({
          id: (st['@_w:styleId'] as string | undefined) || '',
          name: (nameNode['@_w:val'] as string | undefined) || '',
          type: (st['@_w:type'] as string | undefined) || '',
          basedOn:
            (((st['w:basedOn'] as XmlRecord | undefined) || {})['@_w:val'] as string | undefined) ||
            '',
          next:
            (((st['w:next'] as XmlRecord | undefined) || {})['@_w:val'] as string | undefined) ||
            '',
        });
      }
      return { ok: true, type: 'docx', styles, count: styles.length };
    }

    // ODT：styles.xml 使用 style: 命名空间
    const entry = zip.getEntry('styles.xml');
    if (!entry) return { ok: true, type: 'odt', styles: [], count: 0 };
    const parser = new XMLParser({
      ignoreAttributes: false,
      attributeNamePrefix: '@_',
      isArray: (name) => name === 'style:style',
    });
    const parsed = parser.parse(entry.getData().toString('utf8'));
    const root = (parsed['office:document-styles'] as XmlRecord | undefined) || {};
    const officeStyles = root['office:styles'] as XmlRecord | undefined;
    const list =
      officeStyles && officeStyles['style:style']
        ? (officeStyles['style:style'] as XmlRecord[])
        : [];
    for (const st of list) {
      styles.push({
        id: (st['@_style:name'] as string | undefined) || '',
        name: (st['@_style:name'] as string | undefined) || '',
        type: (st['@_style:family'] as string | undefined) || '',
        basedOn: (st['@_style:parent-style-name'] as string | undefined) || '',
        next: '',
      });
    }
    return { ok: true, type: 'odt', styles, count: styles.length };
  } catch (e) {
    const err = e as Error;
    return { ok: false, error: `读取样式失败：${err.message}` };
  }
}

export = {
  extractWordText,
  createWordDocument,
  fillWordTemplate,
  getWordMetadata,
  listWordStyles,
};
