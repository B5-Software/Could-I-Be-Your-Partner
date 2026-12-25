/* SPDX-License-Identifier: GPL-3.0-or-later; Copyright (c) 2026 B5-Software */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const esbuild = require('esbuild');
const { assembleLegacy } = require('./lib/renderer-parts.cjs');

const root = path.resolve(__dirname, '..');
const partsDirectory = path.join(root, 'src/renderer/js/app-parts');

const LEGACY_SHARED_SCRIPTS = [
  'agent-iterations.js',
  'interactive-content.js',
  'provider-limits.js',
  'token-policy.js',
  'approval-policy.js',
  'settings-overview.js',
  'environment-panel.js',
  'token-usage.js',
  'attachments.js',
  'text-edit.js',
  'avatar-source.js',
  'reasoning.js',
  'babe-relationship.js',
  'tor-bridges.js',
  'editor-colors.js',
];

function emitLegacySharedScripts() {
  const outDir = path.join(root, 'src/shared/generated');
  fs.mkdirSync(outDir, { recursive: true });
  for (const name of LEGACY_SHARED_SCRIPTS) {
    const src = path.join(root, 'build/backend/shared', name);
    if (!fs.existsSync(src)) throw new Error('Missing compiled shared script: ' + name);
    fs.copyFileSync(src, path.join(outDir, name));
  }
  const hostScript = path.join(root, 'build/backend/agent/host.js');
  if (!fs.existsSync(hostScript)) throw new Error('Missing compiled shared script: agent/host.js');
  const hostClassic = fs
    .readFileSync(hostScript, 'utf8')
    .replace(
      /^module\.exports = AgentHostKit;$/m,
      'if (typeof module !== "undefined" && module.exports) module.exports = AgentHostKit;',
    )
    .replace(/^\/\/# sourceMappingURL=.*$/m, '');
  fs.writeFileSync(path.join(outDir, 'agent-host.js'), hostClassic);
  const prompts = path.join(root, 'build/backend/shared/locales/agent-prompts.js');
  if (!fs.existsSync(prompts)) throw new Error('Missing compiled shared script: agent-prompts.js');
  fs.copyFileSync(prompts, path.join(outDir, 'agent-prompts.js'));
}

async function buildApp() {
  await require('./build-backend-ts.cjs').buildBackend({ quiet: true });
  emitLegacySharedScripts();
  if (process.platform === 'win32') require('./lib/ime-index.cjs').prepareImeIndex(root);
  require('./lib/i18n-build.cjs').buildI18nArtifacts(root);
  require('./lib/settings-catalog.cjs').buildSettingsCatalog(root);
  {
    const bundledSkills = require('../src/data/bundled-skills').BUNDLED_SKILLS || [];
    const outDir = path.join(root, 'src/shared/generated');
    fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(
      path.join(outDir, 'bundled-skills.json'),
      JSON.stringify(bundledSkills, null, 2) + '\n',
    );
  }
  require('./generate-interface-icons.cjs');
  const widgetWorker = await esbuild.build({
    entryPoints: [path.join(root, 'src/renderer/core/interactive-worker.ts')],
    write: false,
    bundle: true,
    platform: 'browser',
    format: 'iife',
    target: 'chrome120',
    minify: true,
    legalComments: 'inline',
  });
  const files = JSON.parse(
    fs.readFileSync(path.join(root, 'src/renderer/legacy-parts.json'), 'utf8'),
  );
  const header = [
    'import { tablerIcon } from ' +
      JSON.stringify(path.join(root, 'src/renderer/core/interface-icon.ts')) +
      ';',
    'import builtinAvatarFrames from ' +
      JSON.stringify(path.join(root, 'src/shared/avatar-frames.json')) +
      ';',
    'import { mountInteractiveWidget } from ' +
      JSON.stringify(path.join(root, 'src/renderer/core/interactive-widget.ts')) +
      ';',
    'import { SuperAgentPanel } from ' +
      JSON.stringify(path.join(root, 'src/renderer/core/super-agent.ts')) +
      ';',
    'import { FirmwarePanel } from ' +
      JSON.stringify(path.join(root, 'src/renderer/core/firmware-panel.ts')) +
      ';',
    'import { LogsPanel } from ' +
      JSON.stringify(path.join(root, 'src/renderer/core/logs-panel.ts')) +
      ';',
    'import { AppDataPanel } from ' +
      JSON.stringify(path.join(root, 'src/renderer/core/app-data-panel.ts')) +
      ';',
    'import { EntropyObservatory } from ' +
      JSON.stringify(path.join(root, 'src/renderer/core/entropy-observatory.ts')) +
      ';',
    'import { TarotDraw3DController } from ' +
      JSON.stringify(path.join(root, 'src/renderer/core/tarot-draw-3d.ts')) +
      ';',
    'import { renderDraftQuote, clearDraftQuote, renderMessageQuote } from ' +
      JSON.stringify(path.join(root, 'src/renderer/core/composer-quote.ts')) +
      ';',
    'import { ComposerMentionsController, formatUserRichTokensHtml } from ' +
      JSON.stringify(path.join(root, 'src/renderer/core/composer-mentions.ts')) +
      ';',
    'import { buildTopicIndex, filterHistoriesByTopic, mergeTopics, normalizeTopic } from ' +
      JSON.stringify(path.join(root, 'src/shared/topics.ts')) +
      ';',
    'import { CasPanel } from ' +
      JSON.stringify(path.join(root, 'src/renderer/core/cas-panel.ts')) +
      ';',
    'import { WalletPanel } from ' +
      JSON.stringify(path.join(root, 'src/renderer/core/wallet-panel.ts')) +
      ';',
    'import { QuantWorkbench } from ' +
      JSON.stringify(path.join(root, 'src/renderer/core/quant-workbench.ts')) +
      ';',
    'import { FrontendShell } from ' +
      JSON.stringify(path.join(root, 'src/renderer/core/frontend-shell.ts')) +
      ';',
    'import { openMessageManager, confirmMessageRemoval } from ' +
      JSON.stringify(path.join(root, 'src/renderer/core/message-manager.ts')) +
      ';',
    'import { TodoStore } from ' +
      JSON.stringify(path.join(root, 'src/renderer/core/todo-store.ts')) +
      ';',
    'import { installVmFileDialog } from ' +
      JSON.stringify(path.join(root, 'src/renderer/core/vm-file-dialog.ts')) +
      ';',
    'import { CodeAgentPanel } from ' +
      JSON.stringify(path.join(root, 'src/renderer/core/code-agent-panel.ts')) +
      ';',
    'import { CodeOSSController } from ' +
      JSON.stringify(path.join(root, 'src/renderer/core/codeoss.ts')) +
      ';',
    'import { activatePage, DockPanels, setDisclosureOpen, motionEnabled, installMotionPreferences } from ' +
      JSON.stringify(path.join(root, 'src/renderer/core/surfaces.ts')) +
      ';',
    'import { TodoSidebar } from ' +
      JSON.stringify(path.join(root, 'src/renderer/core/todo-sidebar.ts')) +
      ';',
    'import { calculateTokenCost } from ' +
      JSON.stringify(path.join(root, 'src/shared/pricing.ts')) +
      ';',
    'import { waitForDependency, reportBootstrapFailure, installRendererErrorLogging } from ' +
      JSON.stringify(path.join(root, 'src/renderer/core/bootstrap.ts')) +
      ';',
    'import { installBackendGating } from ' +
      JSON.stringify(path.join(root, 'src/renderer/core/backend-gating.ts')) +
      ';',
    'const appReady = (async function appEntry() {',
    'installBackendGating();',
  ].join('\n');
  // The compatibility layer retains its lexical scope while features migrate to imports.
  // Never normalize whitespace inside source: that changes template literal contents.
  const assembled = assembleLegacy(partsDirectory, files, header);
  await esbuild.build({
    stdin: {
      contents: assembled,
      resolveDir: root,
      sourcefile: path.join(root, 'src/renderer/js/legacy-entry.js'),
      loader: 'js',
    },
    outfile: path.join(root, 'src/renderer/js/app.js'),
    bundle: true,
    format: 'esm',
    platform: 'browser',
    define: { CIBYP_WIDGET_WORKER: JSON.stringify(widgetWorker.outputFiles[0].text) },
    target: 'chrome140',
    sourcemap: true,
    sourcesContent: true,
    treeShaking: false,
    logOverride: { 'duplicate-object-key': 'error' },
    banner: {
      js: '/* Generated by esbuild. Edit source modules, not this file. */',
    },
  });
  await esbuild.build({
    entryPoints: [path.join(root, 'src/shared/pricing.ts')],
    outfile: path.join(root, 'src/shared/generated/pricing.cjs'),
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node24',
    sourcemap: true,
  });
  const preloadDirectory = path.join(root, 'src/preload');
  await esbuild.build({
    entryPoints: [path.join(root, 'src/renderer/core/browser-child-dialog.ts')],
    outfile: path.join(preloadDirectory, 'generated/browser-child-dialog.js'),
    bundle: true,
    platform: 'browser',
    format: 'iife',
    target: 'chrome120',
    define: {
      CIBYP_BROWSER_DIALOG_LABELS: JSON.stringify(
        require('../build/backend/shared/i18n.cjs').getPrefixSlice('ui.vmFileDialog'),
      ),
    },
  });
  await esbuild.build({
    entryPoints: [path.join(preloadDirectory, 'preload.ts')],
    outfile: path.join(preloadDirectory, 'generated/browser-preload.js'),
    bundle: true,
    platform: 'browser',
    format: 'iife',
    target: 'chrome120',
    alias: { electron: path.join(preloadDirectory, 'browser-electron.ts') },
    define: { 'process.platform': 'window.cibypPlatform', __CIBYP_RUST__: 'false' },
  });
  const preloads = fs
    .readdirSync(preloadDirectory)
    .filter((file) => file === 'preload.ts' || file.endsWith('-preload.ts'));
  for (const page of Object.values(require('../build/backend/shared/browser-pages.js'))) {
    await esbuild.build({
      stdin: {
        contents: "require('./preload.ts'); require('./" + page + "-preload.ts');",
        resolveDir: preloadDirectory,
      },
      outfile: path.join(preloadDirectory, 'generated/browser-' + page + '-preload.js'),
      bundle: true,
      platform: 'browser',
      format: 'iife',
      target: 'chrome120',
      alias: { electron: path.join(preloadDirectory, 'browser-electron.ts') },
      define: { 'process.platform': 'window.cibypPlatform', __CIBYP_RUST__: 'false' },
    });
  }
  const surfaces = require('../src/gui-v3/surfaces.cjs').pages;
  for (const page of ['', ...Object.values(surfaces)]) {
    const preload = page ? page + '-preload.js' : 'preload.js';
    const preloadSource = page ? page + '-preload.ts' : 'preload.ts';
    const source = page.startsWith('voice-') ? 'voice-preload.ts' : preloadSource;
    const isolated = page === 'vm-desktop' || page.startsWith('voice-');
    const preamble =
      "window.cibypPlatform='win32';" +
      (page ? `window.cibypSurface=${JSON.stringify(page)};` : '');
    await esbuild.build({
      stdin: {
        contents:
          preamble +
          (isolated ? '' : "require('./preload.ts');") +
          (page ? "require('./" + source + "');" : ''),
        resolveDir: preloadDirectory,
      },
      outfile: path.join(preloadDirectory, 'generated/v3-' + preload),
      bundle: true,
      platform: 'browser',
      format: 'iife',
      target: 'chrome120',
      alias: { electron: path.join(preloadDirectory, 'browser-electron.ts') },
      define: { 'process.platform': '"win32"', __CIBYP_RUST__: 'true' },
    });
  }
  await esbuild.build({
    entryPoints: preloads.map((file) => path.join(preloadDirectory, file)),
    outdir: path.join(preloadDirectory, 'generated'),
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node24',
    external: ['electron'],
    sourcemap: true,
  });
  require('./build-info')();
  await esbuild.build({
    entryPoints: [path.join(root, 'integrations/codeoss/extension/extension.js')],
    outfile: path.join(root, 'integrations/codeoss/extension/dist/extension.cjs'),
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node22',
    external: ['vscode'],
    define: {
      CIBYP_CODEOSS_EXT_LABELS: JSON.stringify(
        require('../build/backend/shared/i18n.cjs').getPrefixSlice('ext.codeoss'),
      ),
    },
  });
  await require('./lib/guest-tool-bundle.cjs').buildGuestToolWorker(root);
  await require('./build-backend-ts.cjs').buildBackend({ quiet: true });
  // Export canonical Node tool schemas for Rust backend searchable full catalog
  try {
    const toolsDef = require('../src/renderer/js/tools-def.js');
    const chatSchemas = new Map();
    for (const s of toolsDef.getToolSchemas(null, 'chat') || []) {
      const name = s?.function?.name;
      if (name) chatSchemas.set(name, s);
    }
    const codeSchemas = new Map();
    for (const s of toolsDef.getToolSchemas(null, 'code') || []) {
      const name = s?.function?.name;
      if (name) codeSchemas.set(name, s);
    }
    const defsByName = new Map();
    for (const d of toolsDef.TOOL_DEFINITIONS || []) {
      if (d?.name) defsByName.set(d.name, d);
    }
    const allNames = new Set([...defsByName.keys(), ...chatSchemas.keys(), ...codeSchemas.keys()]);
    const catalogTools = [];
    for (const name of allNames) {
      const d = defsByName.get(name) || {};
      const schema = chatSchemas.get(name) || codeSchemas.get(name) || null;
      const modes = [];
      if (toolsDef.isToolAvailableForMode(name, 'chat')) modes.push('chat');
      if (toolsDef.isToolAvailableForMode(name, 'code')) modes.push('code');
      if (toolsDef.isToolAvailableForMode(name, 'babe')) modes.push('babe');
      catalogTools.push({
        name,
        desc: String(d.desc || schema?.function?.description || ''),
        category: String(d.category || 'other'),
        sensitive: Boolean(d.sensitive),
        modes,
        parameters: schema?.function?.parameters || { type: 'object', properties: {} },
      });
    }
    const generatedDir = path.join(root, 'src/shared/generated');
    fs.mkdirSync(generatedDir, { recursive: true });
    fs.writeFileSync(
      path.join(generatedDir, 'node-tools-catalog.json'),
      JSON.stringify({ version: 1, tools: catalogTools }, null, 2),
      'utf8',
    );
  } catch (err) {
    console.warn('[build] Skipped node-tools-catalog.json export:', err?.message || err);
  }
  console.log(
    '[build] Built renderer, shared TypeScript and ' +
      preloads.length +
      ' sandboxed preloads (' +
      files.length +
      ' legacy parts)',
  );
}

if (require.main === module)
  buildApp().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
module.exports = { buildApp };
