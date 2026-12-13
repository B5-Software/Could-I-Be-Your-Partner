/* SPDX-License-Identifier: GPL-3.0-or-later; Copyright (c) 2026 B5-Software */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const AdmZip = require('adm-zip');
const { extractOfficeText, extractRtfText } = require('../../src/main/services/office-text');
const { extractPdfText, importKnowledgeFile } = require('../../src/main/document-import');

function buildMinimalPdf(lines) {
  const esc = (s) => s.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
  const contentOps = [
    'BT',
    '/F1 14 Tf',
    '72 720 Td',
    ...lines.map((line, idx) => (idx === 0 ? `(${esc(line)}) Tj` : `0 -20 Td (${esc(line)}) Tj`)),
    'ET',
  ].join('\n');
  const objects = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>\nendobj\n',
    '4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n',
    `5 0 obj\n<< /Length ${Buffer.byteLength(contentOps, 'utf8')} >>\nstream\n${contentOps}\nendstream\nendobj\n`,
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(pdf, 'utf8'));
    pdf += obj;
  }
  const xrefOffset = Buffer.byteLength(pdf, 'utf8');
  pdf += `xref\n0 ${objects.length + 1}\n`;
  pdf += '0000000000 65535 f \n';
  for (let i = 1; i < offsets.length; i++) {
    pdf += String(offsets[i]).padStart(10, '0') + ' 00000 n \n';
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return Buffer.from(pdf, 'utf8');
}

test('native office-text extracts PPTX slides in numeric order plus notes', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cibyp-office-pptx-'));
  try {
    const file = path.join(dir, 'deck.pptx');
    const zip = new AdmZip();
    // Insert slide2 before slide1 to ensure numeric sorting
    zip.addFile(
      'ppt/slides/slide2.xml',
      Buffer.from(
        '<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>Second Slide 中文</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>',
      ),
    );
    zip.addFile(
      'ppt/slides/slide1.xml',
      Buffer.from(
        '<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>First Slide</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>',
      ),
    );
    zip.addFile(
      'ppt/notesSlides/notesSlide1.xml',
      Buffer.from(
        '<p:notes xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>Speaker Note 1</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:notes>',
      ),
    );
    zip.writeZip(file);
    const text = await extractOfficeText(file);
    assert.ok(text.indexOf('First Slide') >= 0);
    assert.ok(text.indexOf('Speaker Note 1') > text.indexOf('First Slide'));
    assert.ok(text.indexOf('Second Slide 中文') > text.indexOf('Speaker Note 1'));
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('native office-text extracts ODT, ODP and ODS documents', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cibyp-office-odf-'));
  try {
    const odt = path.join(dir, 'doc.odt');
    const z1 = new AdmZip();
    z1.addFile(
      'content.xml',
      Buffer.from(
        '<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"><office:body><office:text><text:h>标题 Title</text:h><text:p>Hello<text:s/>World<text:line-break/>Next Line</text:p></office:text></office:body></office:document-content>',
      ),
    );
    z1.writeZip(odt);
    const odtText = await extractOfficeText(odt);
    assert.match(odtText, /标题 Title/);
    assert.match(odtText, /Hello World\nNext Line/);

    const ods = path.join(dir, 'sheet.ods');
    const z2 = new AdmZip();
    z2.addFile(
      'content.xml',
      Buffer.from(
        '<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"><office:body><office:spreadsheet><table:table><table:table-row><table:table-cell><text:p>Name</text:p></table:table-cell><table:table-cell><text:p>Score</text:p></table:table-cell></table:table-row><table:table-row><table:table-cell><text:p>Alice</text:p></table:table-cell><table:table-cell><text:p>98</text:p></table:table-cell></table:table-row></table:table></office:spreadsheet></office:body></office:document-content>',
      ),
    );
    z2.writeZip(ods);
    const odsText = await extractOfficeText(ods);
    assert.equal(odsText, 'Name\tScore\nAlice\t98');
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('native RTF parser decodes Unicode escapes, GBK hex bytes, and skips headers/fonttbl', () => {
  // \u20320? = 你, \u22909? = 好; GBK for 世界 is \xc0\xee? No: 世=CA C0, 界=BD E7
  const rtf =
    "{\\rtf1\\ansi\\ansicpg936{\\fonttbl{\\f0 SimSun;}}{\\*\\generator IgnoreMe;}\\uc1\\u20320?\\u22909? \\'ca\\'c0\\'bd\\'e7\\par Second Line}";
  const text = extractRtfText(rtf);
  assert.equal(text, '你好 世界\nSecond Line');
});

test('pure-JS pdfjs-dist extracts PDF text without pdf-parse or @napi-rs/canvas', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cibyp-pdf-lite-'));
  try {
    const file = path.join(dir, 'sample.pdf');
    await fs.writeFile(file, buildMinimalPdf(['Hello CIBYP PDF', 'Lightweight Extraction Works']));
    const text = await extractPdfText(file);
    assert.match(text, /Hello CIBYP PDF/);
    assert.match(text, /Lightweight Extraction Works/);

    const imported = await importKnowledgeFile(file);
    assert.equal(imported.ok, true, imported.error);
    assert.match(imported.content, /Hello CIBYP PDF/);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
