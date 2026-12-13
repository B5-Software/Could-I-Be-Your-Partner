/* SPDX-License-Identifier: GPL-3.0-or-later; Copyright (c) 2026 B5-Software */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

test('consolidated tool catalog is lean, 1-to-1 matched, and every enum action maps cleanly', () => {
  const tdSrc = fs.readFileSync('src/renderer/js/tools-def.js', 'utf8');
  const tdCtx = vm.createContext({ window: {}, console });
  vm.runInContext(
    tdSrc + '\n;this._TD = TOOL_DEFINITIONS; this._getSchemas = getToolSchemas;',
    tdCtx,
  );
  const defs = tdCtx._TD;
  assert.ok(defs.length <= 70, `expected consolidated catalog <= 70 tools, got ${defs.length}`);

  const allMap = Object.fromEntries(defs.map((d) => [d.name, true]));
  const schemas = tdCtx._getSchemas(allMap);
  assert.equal(
    schemas.length,
    defs.length,
    'TOOL_DEFINITIONS and getToolSchemas must match 1-to-1',
  );

  const agentSrc = fs.readFileSync('src/renderer/js/agent.js', 'utf8');
  const prevCM = global.ContextManager;
  global.ContextManager = class DummyCM {};
  let resolveConsolidatedToolCall;
  try {
    delete require.cache[require.resolve('../../src/renderer/js/agent.js')];
    ({ resolveConsolidatedToolCall } = require('../../src/renderer/js/agent.js'));
  } finally {
    global.ContextManager = prevCM;
  }

  const switchCases = new Set([...agentSrc.matchAll(/^\s{8}case '([^']+)':/gm)].map((m) => m[1]));
  // Also include ffmpeg inline fallthrough cases
  for (const m of agentSrc.matchAll(/case '(ffmpeg[A-Za-z]+)':/g)) switchCases.add(m[1]);

  const actionTools = [
    'fileOps',
    'terminalControl',
    'eslint',
    'cibypCas',
    'lean4',
    'downloadFile',
    'networkTool',
    'knowledgeBase',
    'memory',
    'skill',
    'automation',
    'manageContext',
    'systemUtility',
    'canvas',
    'spreadsheet',
    'officeDocument',
    'officeRaw',
    'ffmpeg',
    'browser',
    'cad',
    'pcbProject',
    'pcbSchematic',
    'pcbBoard',
    'serial',
    'fedikitten',
    'cibypIm',
  ];

  for (const toolName of actionTools) {
    const sc = schemas.find((s) => s.function.name === toolName);
    assert.ok(sc, `missing schema for ${toolName}`);
    const actions = sc.function.parameters.properties.action?.enum || [];
    assert.ok(actions.length > 0, `${toolName} must enumerate actions`);
    for (const act of actions) {
      const resolved = resolveConsolidatedToolCall(toolName, { action: act, value: '42' });
      assert.notEqual(
        resolved.name,
        '__consolidated_error',
        `${toolName}(action=${act}) failed to resolve`,
      );
      if (!resolved.name.startsWith('fedikitten') && !resolved.name.startsWith('cibypim')) {
        assert.ok(
          switchCases.has(resolved.name),
          `${toolName}(action=${act}) mapped to missing handler ${resolved.name}`,
        );
      }
    }
  }

  // Verify special dispatches
  assert.equal(
    resolveConsolidatedToolCall('runCode', { runtime: 'sandbox', code: '1' }).name,
    'runJavaScriptCode',
  );
  assert.equal(
    resolveConsolidatedToolCall('runCode', { runtime: 'node', code: '1' }).name,
    'runNodeJavaScriptCode',
  );
  assert.equal(
    resolveConsolidatedToolCall('webRender', { mode: 'content', url: 'https://a' }).name,
    'offscreenRenderContent',
  );
  assert.equal(
    resolveConsolidatedToolCall('webRender', { mode: 'ocr', url: 'https://a' }).name,
    'offscreenRenderOCR',
  );
  assert.equal(
    resolveConsolidatedToolCall('cibypCas', { action: 'baseConvert', value: '10.5' }).name,
    'fractionBaseConvert',
  );
  assert.equal(
    resolveConsolidatedToolCall('cibypCas', { action: 'baseConvert', value: '255' }).name,
    'baseConvert',
  );
  assert.equal(
    resolveConsolidatedToolCall('downloadFile', { url: 'https://a' }).name,
    'downloadFile',
  );
  assert.equal(
    resolveConsolidatedToolCall('fileOps', { action: 'bogus' }).name,
    '__consolidated_error',
  );
});
