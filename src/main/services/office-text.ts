/* SPDX-License-Identifier: GPL-3.0-or-later; Copyright (c) 2026 B5-Software */
'use strict';
const { t: _t } = require('../../shared/i18n.cjs') as {
  t(key: string, second?: unknown, third?: unknown): string;
};

const fs = require('node:fs') as typeof import('node:fs');
const path = require('node:path') as typeof import('node:path');

interface AdmZipEntry {
  entryName: string;
  getData(): Buffer;
}

interface AdmZipInstance {
  getEntries(): AdmZipEntry[];
  getEntry(name: string): AdmZipEntry | null;
}

interface AdmZipConstructor {
  new (filePath?: string): AdmZipInstance;
}

interface XmlParserInstance {
  parse(input: string): unknown;
}

interface XmlParserConstructor {
  new (options?: Record<string, unknown>): XmlParserInstance;
}

interface IconvModule {
  encodingExists(encoding: string): boolean;
  decode(buf: Buffer, encoding: string): string;
}

const AdmZip = require('adm-zip') as AdmZipConstructor;
const { XMLParser } = require('fast-xml-parser') as { XMLParser: XmlParserConstructor };
const iconv = require('iconv-lite') as IconvModule;

const orderedXmlParser = new XMLParser({
  preserveOrder: true,
  ignoreAttributes: true,
  trimValues: false,
  parseTagValue: false,
  processEntities: true,
});

function walkOrderedXml(
  nodes: unknown,
  onOpen: (tag: string) => void,
  onText: (text: string) => void,
  onClose: (tag: string) => void,
): void {
  if (!Array.isArray(nodes)) return;
  for (const node of nodes as unknown[]) {
    if (!node || typeof node !== 'object') continue;
    const record = node as Record<string, unknown>;
    for (const key of Object.keys(record)) {
      if (key === ':@') continue;
      if (key === '#text') {
        const value = record[key];
        if (value !== undefined && value !== null) onText(String(value));
      } else {
        onOpen(key);
        walkOrderedXml(record[key], onOpen, onText, onClose);
        onClose(key);
      }
    }
  }
}

function localName(tag: string): string {
  const idx = tag.indexOf(':');
  return idx >= 0 ? tag.slice(idx + 1) : tag;
}

function extractPptxXmlParagraphs(xmlText: string): string {
  const parsed = orderedXmlParser.parse(xmlText);
  const lines: string[] = [];
  let inParagraph = false;
  let inText = false;
  let buf = '';
  const flush = (): void => {
    const trimmed = buf.replace(/[ \t]+$/g, '');
    if (trimmed.trim()) lines.push(trimmed);
    buf = '';
  };
  walkOrderedXml(
    parsed,
    (tag) => {
      const name = localName(tag);
      if (name === 'p') {
        inParagraph = true;
        buf = '';
      } else if (name === 't') {
        inText = true;
      } else if (name === 'br' && inParagraph) {
        buf += '\n';
      } else if (name === 'tab' && inParagraph) {
        buf += '\t';
      }
    },
    (text) => {
      if (inText) buf += text;
    },
    (tag) => {
      const name = localName(tag);
      if (name === 't') {
        inText = false;
      } else if (name === 'p') {
        if (inParagraph) flush();
        inParagraph = false;
      }
    },
  );
  return lines.join('\n');
}

function numericSortByRegex(
  entries: AdmZipEntry[],
  pattern: RegExp,
): Array<{ entry: AdmZipEntry; index: number }> {
  return entries
    .map((entry) => {
      const match = entry.entryName.match(pattern);
      return match ? { entry, index: Number(match[1]) } : null;
    })
    .filter((item): item is { entry: AdmZipEntry; index: number } => item !== null)
    .sort((a, b) => a.index - b.index);
}

function extractPptx(filePath: string): string {
  const zip = new AdmZip(filePath);
  const all = zip.getEntries();
  const slides = numericSortByRegex(all, /^ppt\/slides\/slide(\d+)\.xml$/i);
  const notesMap = new Map<number, AdmZipEntry>(
    numericSortByRegex(all, /^ppt\/notesSlides\/notesSlide(\d+)\.xml$/i).map(
      (item): [number, AdmZipEntry] => [item.index, item.entry],
    ),
  );
  const sections: string[] = [];
  for (const { entry, index } of slides) {
    const slideText = extractPptxXmlParagraphs(entry.getData().toString('utf8'));
    const notesEntry = notesMap.get(index);
    const notesText = notesEntry
      ? extractPptxXmlParagraphs(notesEntry.getData().toString('utf8'))
      : '';
    const block = [slideText, notesText ? `[Notes]\n${notesText}` : ''].filter(Boolean).join('\n');
    if (block) sections.push(block);
  }
  return sections.join('\n\n');
}

function extractOdfDocument(filePath: string, isSpreadsheet = false): string {
  const zip = new AdmZip(filePath);
  const contentEntry = zip.getEntry('content.xml');
  if (!contentEntry) throw new Error(_t('main.service.office.missingContentXml'));
  const xmlText = contentEntry.getData().toString('utf8');
  const parsed = orderedXmlParser.parse(xmlText);

  if (isSpreadsheet) {
    const rows: string[] = [];
    let currentRow: string[] | null = null;
    let currentCell: string[] | null = null;
    let inPara = false;
    walkOrderedXml(
      parsed,
      (tag) => {
        const name = localName(tag);
        if (name === 'table-row') currentRow = [];
        else if (name === 'table-cell' && currentRow) currentCell = [];
        else if ((name === 'p' || name === 'h') && currentCell) inPara = true;
        else if (name === 's' && inPara && currentCell) currentCell.push(' ');
        else if (name === 'tab' && inPara && currentCell) currentCell.push('\t');
      },
      (text) => {
        if (inPara && currentCell) currentCell.push(text);
      },
      (tag) => {
        const name = localName(tag);
        if (name === 'p' || name === 'h') inPara = false;
        else if (name === 'table-cell' && currentRow && currentCell) {
          currentRow.push(currentCell.join('').trim());
          currentCell = null;
        } else if (name === 'table-row' && currentRow) {
          while (currentRow.length && currentRow[currentRow.length - 1] === '') currentRow.pop();
          if (currentRow.some((cell) => cell !== '')) rows.push(currentRow.join('\t'));
          currentRow = null;
        }
      },
    );
    return rows.join('\n');
  }

  const lines: string[] = [];
  let inPara = false;
  let buf = '';
  const flush = (): void => {
    const clean = buf.replace(/[ \t]+$/g, '');
    if (clean.trim()) lines.push(clean);
    buf = '';
  };
  walkOrderedXml(
    parsed,
    (tag) => {
      const name = localName(tag);
      if (name === 'p' || name === 'h') {
        inPara = true;
        buf = '';
      } else if (name === 'tab' && inPara) {
        buf += '\t';
      } else if (name === 'line-break' && inPara) {
        buf += '\n';
      } else if (name === 's' && inPara) {
        buf += ' ';
      }
    },
    (text) => {
      if (inPara) buf += text;
    },
    (tag) => {
      const name = localName(tag);
      if (name === 'p' || name === 'h') {
        if (inPara) flush();
        inPara = false;
      }
    },
  );
  return lines.join('\n');
}

const RTF_SKIP_DESTINATIONS = new Set<string>([
  'fonttbl',
  'colortbl',
  'stylesheet',
  'info',
  'pict',
  'object',
  'header',
  'footer',
  'headerl',
  'headerr',
  'headerf',
  'footerl',
  'footerr',
  'footerf',
  'listtable',
  'listoverridetable',
  'revtbl',
  'rsidtbl',
  'generator',
  'themedata',
  'colorschememapping',
  'latentstyles',
  'datastore',
  'xmlnstbl',
  'mmathPr',
  'fldinst',
]);

const RTF_CODEPAGE_MAP: Record<number, string> = {
  437: 'cp437',
  850: 'cp850',
  874: 'windows-874',
  932: 'shift_jis',
  936: 'gbk',
  949: 'euc-kr',
  950: 'big5',
  1250: 'windows-1250',
  1251: 'windows-1251',
  1252: 'windows-1252',
  1253: 'windows-1253',
  1254: 'windows-1254',
  1255: 'windows-1255',
  1256: 'windows-1256',
  1257: 'windows-1257',
  1258: 'windows-1258',
  65001: 'utf8',
};

function decodeRtfHexBytes(bytes: number[], codepage: number): string {
  if (!bytes.length) return '';
  const enc = RTF_CODEPAGE_MAP[codepage] || 'windows-1252';
  const buf = Buffer.from(bytes);
  return iconv.encodingExists(enc) ? iconv.decode(buf, enc) : buf.toString('latin1');
}

function extractRtfText(rawText: unknown): string {
  const src = String(rawText || '');
  const len = src.length;
  let i = 0;
  let codepage = 1252;
  const stack = [{ uc: 1, skip: false }];
  let out = '';
  let hexBuf: number[] = [];
  let skipChars = 0;

  const flushHex = (): void => {
    if (!hexBuf.length) return;
    if (!stack[stack.length - 1].skip) {
      out += decodeRtfHexBytes(hexBuf, codepage);
    }
    hexBuf = [];
  };

  while (i < len) {
    const ch = src[i];
    if (ch === '{') {
      flushHex();
      const top = stack[stack.length - 1];
      stack.push({ uc: top.uc, skip: top.skip });
      i++;
      continue;
    }
    if (ch === '}') {
      flushHex();
      if (stack.length > 1) stack.pop();
      i++;
      continue;
    }
    if (ch === '\r' || ch === '\n') {
      i++;
      continue;
    }
    if (ch === '\\') {
      i++;
      if (i >= len) break;
      const next = src[i];
      if (next === "'") {
        // Hex escape \'hh
        const hex = src.slice(i + 1, i + 3);
        if (/^[0-9a-fA-F]{2}$/.test(hex)) {
          if (skipChars > 0) {
            skipChars--;
          } else {
            hexBuf.push(parseInt(hex, 16));
          }
          i += 3;
          continue;
        }
        i++;
        continue;
      }
      flushHex();
      if (next === '\\' || next === '{' || next === '}') {
        if (skipChars > 0) skipChars--;
        else if (!stack[stack.length - 1].skip) out += next;
        i++;
        continue;
      }
      if (next === '*') {
        stack[stack.length - 1].skip = true;
        i++;
        continue;
      }
      if (next === '~') {
        if (!stack[stack.length - 1].skip) out += ' ';
        i++;
        continue;
      }
      if (next === '\r' || next === '\n') {
        if (!stack[stack.length - 1].skip) out += '\n';
        i++;
        continue;
      }
      if (!/[a-zA-Z]/.test(next)) {
        i++;
        continue;
      }
      let word = '';
      while (i < len && /[a-zA-Z]/.test(src[i])) {
        word += src[i++];
      }
      let numStr = '';
      if (i < len && (src[i] === '-' || /[0-9]/.test(src[i]))) {
        numStr += src[i++];
        while (i < len && /[0-9]/.test(src[i])) numStr += src[i++];
      }
      if (i < len && src[i] === ' ') i++;
      const param = numStr !== '' ? parseInt(numStr, 10) : null;
      const state = stack[stack.length - 1];

      if (word === 'ansicpg' && Number.isFinite(param)) {
        codepage = param as number;
      } else if (word === 'uc' && Number.isFinite(param) && (param as number) >= 0) {
        state.uc = param as number;
      } else if (RTF_SKIP_DESTINATIONS.has(word)) {
        state.skip = true;
      } else if (!state.skip) {
        if (word === 'u' && Number.isFinite(param)) {
          const codeUnit = (param as number) < 0 ? (param as number) + 65536 : (param as number);
          out += String.fromCharCode(codeUnit);
          skipChars = state.uc;
        } else if (word === 'par' || word === 'line' || word === 'row') {
          out += '\n';
        } else if (word === 'tab' || word === 'cell') {
          out += '\t';
        } else if (word === 'emdash') {
          out += '—';
        } else if (word === 'endash') {
          out += '–';
        } else if (word === 'lquote') {
          out += '‘';
        } else if (word === 'rquote') {
          out += '’';
        } else if (word === 'ldblquote') {
          out += '“';
        } else if (word === 'rdblquote') {
          out += '”';
        } else if (word === 'bullet') {
          out += '•';
        }
      }
      continue;
    }
    flushHex();
    if (skipChars > 0) {
      skipChars--;
    } else if (!stack[stack.length - 1].skip) {
      out += ch;
    }
    i++;
  }
  flushHex();
  return out.replace(/\n{3,}/g, '\n\n').trim();
}

/** Lightweight native Office/ODF/RTF text extractor (replaces 144 MB officeparser). */
async function extractOfficeText(filePath: string): Promise<string> {
  const ext = path.extname(String(filePath || '')).toLowerCase();
  if (ext === '.pptx') return extractPptx(filePath);
  if (ext === '.odt' || ext === '.odp') return extractOdfDocument(filePath, false);
  if (ext === '.ods') return extractOdfDocument(filePath, true);
  if (ext === '.rtf') {
    const raw = await fs.promises.readFile(filePath, 'latin1');
    return extractRtfText(raw);
  }
  if (ext === '.docx') {
    const mammoth = require('mammoth') as {
      extractRawText(input: { path: string }): Promise<{ value?: string }>;
    };
    const result = await mammoth.extractRawText({ path: filePath });
    return result.value || '';
  }
  throw new Error(`Unsupported office format for text extraction: ${ext || '(none)'}`);
}

export { extractOfficeText, extractRtfText };
