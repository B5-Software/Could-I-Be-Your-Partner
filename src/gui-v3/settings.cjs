/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
const { t: __i18nT, translate, normalizeLanguage } = require('../shared/i18n.cjs');

// Use V2's generated controls for ordering, translated labels, ranges and help.
// Backend catalog fields supply the actual persisted values and validated types.
const { readSettingsCatalog } = require('../main/core/settings-catalog');
const {
  sectionData,
  sectionForm,
  handleSectionFormSubmit,
  handleRichSectionAction,
} = require('./settings-sections.cjs');
const valueAt = (settings, key) => key.split('.').reduce((obj, part) => obj?.[part], settings);
const fontOptions = {
  zh: ['Noto Sans SC', 'LXGW WenKai', 'Noto Serif SC'],
  en: ['Inter', 'Source Sans 3', 'Noto Sans'],
  de: ['Inter', 'Source Sans 3', 'Noto Sans'],
};

const EXTRA_OPTIONS = {
  'cibypIm.ownerMode': [
    { value: 'none', labelKey: 'v3.bridge.e7205bf3' },
    { value: 'create', labelKey: 'v3.bridge.3da224c4' },
    { value: 'continue', labelKey: 'v3.bridge.fc4ac8e6' },
  ],
  'theme.frontend': [
    { value: 'v1', labelKey: 'ui.frontend.v1' },
    { value: 'v2', labelKey: 'ui.frontend.v2' },
    { value: 'v3', labelKey: 'ui.frontend.v3' },
  ],
  'proxy.mode': [
    { value: 'none', labelKey: 'v3.bridge.4f187022' },
    { value: 'system', labelKey: 'v3.bridge.0ece14cf' },
    { value: 'manual', labelKey: 'v3.bridge.42767ab3' },
  ],
  'webResearch.engine': [
    { value: 'fusion', label: 'Fusion' },
    { value: 'bing', label: 'Bing' },
    { value: 'exa', label: 'Exa' },
    { value: 'parallel', label: 'Parallel' },
    { value: 'tinyfish', label: 'TinyFish' },
  ],
  'entropy.source': [
    { value: 'csprng', label: 'CSPRNG' },
    { value: 'trng', label: 'TRNG' },
  ],
  'entropy.trngMode': [
    { value: 'network', labelKey: 'v3.bridge.f9fc408a' },
    { value: 'serial', labelKey: 'v3.cat.serial' },
  ],
  'sandbox.modeOverrides.chat': [
    { value: '', labelKey: 'v3.bridge.a34dc290' },
    { value: 'danger-full-access', labelKey: 'v3.bridge.31fe5494' },
    { value: 'workspace-write', labelKey: 'v3.bridge.cd9f1d4b' },
    { value: 'read-only', labelKey: 'v3.bridge.ffc1d065' },
  ],
  'sandbox.modeOverrides.code': [
    { value: '', labelKey: 'v3.bridge.a34dc290' },
    { value: 'danger-full-access', labelKey: 'v3.bridge.31fe5494' },
    { value: 'workspace-write', labelKey: 'v3.bridge.cd9f1d4b' },
    { value: 'read-only', labelKey: 'v3.bridge.ffc1d065' },
  ],
  'sandbox.modeOverrides.babe': [
    { value: '', labelKey: 'v3.bridge.a34dc290' },
    { value: 'danger-full-access', labelKey: 'v3.bridge.31fe5494' },
    { value: 'workspace-write', labelKey: 'v3.bridge.cd9f1d4b' },
    { value: 'read-only', labelKey: 'v3.bridge.ffc1d065' },
  ],
};
const resolveExtraOptions = (key, t) =>
  (EXTRA_OPTIONS[key] || []).map((o) => ({
    value: o.value,
    label: o.labelKey ? t(o.labelKey) : o.label,
  }));

function withMissingDefaults(settings = {}) {
  const babeDefaults = {
    name: '',
    gender: '',
    age: '',
    personality: '',
    persona: '',
    userNickname: '',
    proactiveInterval: 0,
    initialAffection: 30,
  };
  const extVisionDefaults = { apiUrl: '', apiKey: '', model: '' };
  const modeOverrideDefaults = { chat: '', code: '', babe: '' };
  const playwrightDefaults = {
    mode: 'auto',
    path: '',
    dataMode: 'isolated',
    followLang: true,
    headless: false,
    bannerEnabled: true,
    args: '',
  };
  const normOverride = (v) => (v == null ? '' : String(v));
  const rawOv = settings.sandbox?.modeOverrides || {};
  return {
    ...settings,
    closeToTray: settings.closeToTray || 'ask',
    theme: { frontend: 'v1', ...settings.theme },
    cibypIm: { ownerUsername: '', ownerMode: 'none', pollIntervalSec: 300, ...settings.cibypIm },
    babe: { ...babeDefaults, ...settings.babe },
    llm: {
      ...settings.llm,
      forceVision: settings.llm?.forceVision ?? false,
      externalVision: { ...extVisionDefaults, ...settings.llm?.externalVision },
    },
    sandbox: {
      ...settings.sandbox,
      modeOverrides: {
        chat: normOverride(rawOv.chat ?? modeOverrideDefaults.chat),
        code: normOverride(rawOv.code ?? modeOverrideDefaults.code),
        babe: normOverride(rawOv.babe ?? modeOverrideDefaults.babe),
      },
    },
    ime: { opacity: 1, ...settings.ime },
    runtime: { autoDeclineUnsupportedTools: false, ...settings.runtime },
    resources: { mirror: '', voiceModelDir: '', ...settings.resources },
    playwright: { ...playwrightDefaults, ...settings.playwright },
  };
}

// Only declared UI controls are editable. Arbitrary backend state (including
// account tokens, cached counters and internal model ids) is never a form.
function extraControls(t, language, layout) {
  const additionalControls = [
    ['cibypim', t('v3.bridge.e8ff6fa7'), 'cibypIm.ownerUsername', t('v3.bridge.9353048b')],
    ['cibypim', t('v3.bridge.e8ff6fa7'), 'cibypIm.ownerMode', t('v3.bridge.c96172ba')],
    [
      'cibypim',
      t('v3.bridge.e8ff6fa7'),
      'cibypIm.pollIntervalSec',
      t('v3.bridge.1c03f013'),
      t('v3.bridge.82148289'),
    ],
    ['security', t('v3.bridge.a910af79'), 'trayEnabled', t('v3.bridge.32703018')],
    [
      'network',
      t('ui.search.title'),
      'webResearch.engine',
      t('ui.search.engine'),
      layout.groupHelp?.searchLabels?.[language] || layout.groupHelp?.search,
    ],
    ['network', t('v3.bridge.b046fe27'), 'proxy.mode', t('v3.bridge.7414c412')],
    ['entropy', t('v3.bridge.c5d2621c'), 'entropy.source', t('v3.settings.tab.entropy')],
    ['entropy', t('v3.bridge.2f64d7e0'), 'entropy.trngMode', t('ui.mcp.transport')],
    ['resources', t('v3.bridge.2c846967'), 'resources.mirror', t('v3.bridge.abdb438f')],
    [
      'resources',
      t('v3.bridge.2c846967'),
      'resources.voiceModelDir',
      t('v3.bridge.f1b38c0f'),
      t('v3.bridge.7835a77e'),
    ],
    ['runtime', t('v3.bridge.cc7428a0'), 'runtime.vm.variant', t('v3.bridge.cd66b4dd')],
    [
      'runtime',
      t('backend.engine.title'),
      'runtime.autoDeclineUnsupportedTools',
      t('backend.engine.autoDeclineUnsupported'),
      t('backend.engine.autoDeclineUnsupportedDesc'),
    ],
    ['logs', t('v3.bridge.ec1a39e2'), 'logging.enabled', t('v3.bridge.9f0179dc')],
    ['logs', t('v3.bridge.ec1a39e2'), 'logging.level', t('panel.logs.level')],
    [
      'logs',
      t('v3.bridge.ec1a39e2'),
      'logging.dir',
      t('v3.bridge.5dc77ebd'),
      t('v3.bridge.5f27c43d'),
    ],
    ['logs', t('v3.bridge.ec1a39e2'), 'logging.captureRenderer', t('v3.bridge.8e04f2d9')],
    ['logs', t('v3.bridge.fd72584d'), 'logging.maxFileSizeMB', t('v3.bridge.045d963f')],
    ['logs', t('v3.bridge.fd72584d'), 'logging.maxTotalSizeMB', t('panel.logs.maxTotalSize')],
    ['logs', t('v3.bridge.fd72584d'), 'logging.maxFiles', t('v3.bridge.65ce5ad3')],
    ['logs', t('v3.bridge.fd72584d'), 'logging.autoOverwrite', t('v3.bridge.83a90330')],
  ];
  for (const [id, label] of Object.entries({
    phone: t('v3.bridge.5a9cc5e8'),
    idCard: t('v3.bridge.4aadf39c'),
    ssn: t('v3.bridge.82398df5'),
    apiKey: 'API Key',
    sshKey: t('v3.bridge.4f94c31e'),
    env: t('v3.bridge.d75c6986'),
    tor: t('v3.bridge.67794e6c'),
    gitKey: 'Git Key',
    configPassword: t('v3.bridge.2337b2f9'),
    evasion: t('v3.bridge.ffdddb90'),
  }))
    additionalControls.push([
      'security',
      t('v3.bridge.8d75e326'),
      'privacyProtection.categories.' + id,
      label,
    ]);
  for (const [id, name] of Object.entries({
    bing: 'Bing',
    exa: 'Exa',
    parallel: 'Parallel',
    tinyfish: 'TinyFish',
  })) {
    for (const [key, label] of Object.entries({
      provider: t('v3.bridge.14e30552'),
      endpoint: t('ui.search.endpoint'),
      apiKey: 'API Key',
      tool: t('ui.search.mcpTool'),
    }))
      additionalControls.push([
        'network',
        name + t('v3.bridge.5e19e178'),
        'webResearch.providers.' + id + '.' + key,
        label,
      ]);
  }
  return additionalControls;
}
EXTRA_OPTIONS['theme.mode'] = [
  { value: 'system', labelKey: 'ui.settingsOverview.themeSystem' },
  { value: 'light', labelKey: 'ui.settingsOverview.themeLight' },
  { value: 'dark', labelKey: 'ui.settingsOverview.themeDark' },
];
EXTRA_OPTIONS['resources.mirror'] = [
  { value: 'cn', labelKey: 'v3.bridge.180f82d9' },
  { value: 'official', labelKey: 'v3.bridge.212e81e6' },
];
EXTRA_OPTIONS['logging.level'] = [
  { value: 'debug', labelKey: 'v3.ui.f4c117af' },
  { value: 'info', labelKey: 'v3.ui.2da40f40' },
  { value: 'warn', labelKey: 'v3.ui.5521e368' },
  { value: 'error', labelKey: 'ui.error' },
];
EXTRA_OPTIONS['entropy.source'] = [
  { value: 'csprng', labelKey: 'v3.bridge.df1a15c9' },
  { value: 'trng', labelKey: 'v3.bridge.04fa6db9' },
];
const ratioPaths = new Set([
  'contextCompaction.thresholdRatio',
  'contextCompaction.retainRatio',
  'voice.ttsSpeed',
  'voice.ttsVolume',
  'ime.opacity',
]);
const jsonPaths = new Set([
  'decision.customHeaders',
  'decision.extraBody',
  'terminal.args',
  'terminal.vm.args',
]);

function nativeFields(catalog, settings, choicesByPath = {}) {
  const layout = readSettingsCatalog();
  const backend = new Map((catalog?.fields || []).map((field) => [field.path, field]));
  settings = withMissingDefaults(settings);
  const language = normalizeLanguage(settings.language);
  const local = (key) => translate(language, key);
  const extraDefs = [
    ['cibypIm.ownerUsername', 'cibypim'],
    ['cibypIm.ownerMode', 'cibypim'],
    ['cibypIm.pollIntervalSec', 'cibypim'],
    ['theme.frontend', 'theme'],
    ['closeToTray', 'security'],
    ['babe.name', 'babe'],
    ['babe.gender', 'babe'],
    ['babe.age', 'babe'],
    ['babe.personality', 'babe'],
    ['babe.persona', 'babe'],
    ['babe.userNickname', 'babe'],
    ['babe.proactiveInterval', 'babe'],
    ['babe.initialAffection', 'babe'],
    ['llm.forceVision', 'llm'],
    ['llm.externalVision.apiUrl', 'llm'],
    ['llm.externalVision.apiKey', 'llm'],
    ['llm.externalVision.model', 'llm'],
    ['sandbox.modeOverrides.chat', 'sandbox'],
    ['sandbox.modeOverrides.code', 'sandbox'],
    ['sandbox.modeOverrides.babe', 'sandbox'],
    ['ime.opacity', 'ime'],
    ['resources.mirror', 'resources'],
    ['resources.voiceModelDir', 'resources'],
    ['voice.hotkey', 'voice'],
    ['playwright.mode', 'playwright'],
    ['playwright.path', 'playwright'],
    ['playwright.dataMode', 'playwright'],
    ['playwright.followLang', 'playwright'],
    ['playwright.headless', 'playwright'],
    ['playwright.bannerEnabled', 'playwright'],
    ['playwright.args', 'playwright'],
  ];
  for (const [p, cat] of extraDefs) {
    if (!backend.has(p)) backend.set(p, { path: p, category: cat, secret: /apiKey/i.test(p) });
  }
  const result = [];
  const seen = new Set();
  function add(field, control) {
    if (!field || seen.has(field.path) || !control?.label) return;
    const key = field.path;
    if (['theme.customCss', 'theme.customCssEnabled', 'email.totpSecret'].includes(key)) return;
    let raw = valueAt(settings, key);
    if (key === 'voice.sttSendKeywords' && Array.isArray(raw)) raw = raw.join('、');
    if (key === 'toolExposure.mode') raw = raw !== 'all';
    if (key === 'llm.timeoutMs' && typeof raw === 'number') raw /= 1000;
    if (jsonPaths.has(key))
      raw = JSON.stringify(
        raw ?? (key.endsWith('.args') ? [] : {}),
        null,
        key.endsWith('.args') ? 0 : 2,
      );
    if (!['string', 'boolean', 'number'].includes(typeof raw)) return;
    seen.add(key);
    const secret =
      typeof raw === 'string' &&
      (field.secret ||
        control.type === 'password' ||
        key === 'email.emailPass' ||
        key === 'decision.customHeaders');
    const ratio = ratioPaths.has(key);
    const scale = ratio ? 100 : 1;
    const providerOpt = /^webResearch\.providers\.[^.]+\.provider$/.test(field.path)
      ? [
          { value: 'mcp', label: 'MCP' },
          { value: 'bing', label: 'Bing' },
          { value: 'exa', label: 'Exa API' },
          { value: 'parallel', label: 'Parallel API' },
          { value: 'tinyfish', label: 'TinyFish API' },
          { value: 'tavily', label: 'Tavily API' },
          { value: 'brave', label: 'Brave API' },
          { value: 'searxng', label: 'SearXNG' },
        ]
      : null;
    const choices =
      choicesByPath[key] ||
      (EXTRA_OPTIONS[key] ? resolveExtraOptions(key, local) : null) ||
      (control.options?.length ? control.options : providerOpt || field.options || []);
    const finite = (v) => (v != null && v !== '' && Number.isFinite(Number(v)) ? Number(v) : null);
    const isRange = control.type === 'range';
    const limit = (prop) => {
      if (key === 'cibypIm.pollIntervalSec') return prop === 'min' ? 10 : 3600;
      if (!isRange)
        return finite(key === 'llm.timeoutMs' ? control[prop] : (field[prop] ?? control[prop]));
      const bound = finite(control[prop]);
      return bound === null ? null : bound / scale;
    };
    const label =
      key === 'playwright.headless'
        ? local('v3.bridge.0a9d0540')
        : control.labels?.[language] || control.label;
    result.push({
      path: key,
      category: control.category,
      label,
      section: control.sectionLabels?.[language] || control.section || '',
      intro: control.introLabels?.[language] || control.intro || '',
      introSpacing: control.introSpacing || 0,
      toggle: control.toggle || '',
      width: control.width || 0,
      rows: control.rows || 0,
      help:
        (key === 'proxy.mode' &&
          (layout.groupHelp?.proxyLabels?.[language] || layout.groupHelp?.proxy)) ||
        control.helpLabels?.[language] ||
        control.help ||
        '',
      placeholder: control.placeholderLabels?.[language] || control.placeholder || '',
      kind: typeof raw,
      secret,
      multiline: control.type === 'textarea' || (jsonPaths.has(key) && !key.endsWith('.args')),
      value: secret
        ? (raw && raw !== '{}') ||
          (key === 'webControl.password' && settings.webControl?.passwordHash)
          ? '••••••'
          : ''
        : String(raw),
      min: limit('min'),
      max: limit('max'),
      step: isRange ? (finite(control.step) || 1) / scale : 0,
      unit:
        key === 'voice.ttsSpeed'
          ? '×'
          : ratio
            ? '%'
            : key === 'voice.ttsChunkChars'
              ? local('v3.bridge.9f8ba62c')
              : key === 'theme.contentWidth'
                ? ' px'
                : '',
      options: choices
        .filter((o) => !(key === 'terminal.vm.shell' && ['cmd', 'powershell'].includes(o.value)))
        .map((o) => ({
          value: typeof raw === 'number' ? String(Number(o.value)) : String(o.value),
          label: String(key === 'language' ? o.label : o.labels?.[language] || o.label),
        })),
    });
  }
  for (const [category, section, path, label, help] of extraControls(local, language, layout))
    add(backend.get(path), { category, section, label, help });
  for (const control of layout.fields) {
    if (['button', 'summary', 'file', 'hidden'].includes(control.type) || !control.path) continue;
    if (control.path.startsWith('terminal.vm.')) {
      add(backend.get(control.path.replace('terminal.vm.', 'terminal.')), control);
      add(backend.get(control.path), control);
    } else {
      add(backend.get(control.path), control);
    }
  }
  for (const [script, choices] of Object.entries(fontOptions)) {
    if (seen.has('fonts.' + script)) continue;
    const fontLabels = {
      'Noto Sans SC': local('v3.bridge.0d316903'),
      'LXGW WenKai': local('v3.bridge.600a2646'),
      'Noto Serif SC': local('v3.bridge.71b3ea21'),
    };
    const control = layout.fields.find((f) => f.id === 'setting-font-' + script);
    result.push({
      path: 'fonts.' + script,
      category: 'fonts',
      label: control.labels?.[language] || control.label,
      help: control.helpLabels?.[language] || control.help || '',
      section: control.sectionLabels?.[language] || control.section,
      kind: 'string',
      value: settings.fonts?.[script] || '',
      options: ['', ...choices].map((value) => ({
        value,
        label: fontLabels[value] || value || local('v3.bridge.52298037'),
      })),
      min: null,
      max: null,
    });
  }
  const groupOrder = new Map();
  for (const f of result) {
    const group = f.category + '/' + f.section;
    if (!groupOrder.has(group)) groupOrder.set(group, groupOrder.size);
  }
  return result.sort(
    (a, b) =>
      groupOrder.get(a.category + '/' + a.section) - groupOrder.get(b.category + '/' + b.section),
  );
}

function settingValue(catalog, settings, path, input, choicesByPath) {
  const field = nativeFields(catalog, settings, choicesByPath).find((item) => item.path === path);
  if (!field) throw Error(__i18nT('v3.bridge.02f2d221'));
  let value = input;
  if (field.kind === 'number') {
    if (String(input).trim() === '') throw Error(__i18nT('v3.ui.0ffe6209'));
    value = Number(input);
    if (
      !Number.isFinite(value) ||
      (field.min !== null && value < field.min) ||
      (field.max !== null && value > field.max)
    )
      throw Error(__i18nT('v3.bridgeFmt.e1867eb9', { p0: field.min ?? '—', p1: field.max ?? '—' }));
  } else if (field.kind === 'boolean') {
    if (![true, false, 'true', 'false'].includes(input)) throw Error(__i18nT('v3.bridge.c46e270b'));
    value = input === true || input === 'true';
  } else if (typeof input !== 'string') {
    throw Error(__i18nT('v3.bridge.9be8ac45'));
  }
  if (field.options.length && !field.options.some((option) => option.value === String(value)))
    throw Error(__i18nT('v3.bridge.cda54fe3'));
  if (/^theme\.(accentColor|backgroundColor)$/.test(path) && !/^#[\da-f]{6}$/i.test(value))
    throw Error(__i18nT('v3.bridge.16642ca9'));
  if (/^sandbox\.modeOverrides\.(chat|code|babe)$/.test(path) && value === '') return null;
  if (path === 'llm.timeoutMs') return Math.round(value * 1000);
  if (path === 'toolExposure.mode') return value ? 'adaptive' : 'all';
  if (path === 'voice.sttSendKeywords') return value.split(/[,，、\s]+/).filter(Boolean);
  if (jsonPaths.has(path)) {
    const args = path.endsWith('.args');
    let parsed;
    try {
      parsed = JSON.parse(value.trim() || (args ? '[]' : '{}'));
    } catch {
      throw Error(args ? __i18nT('v3.bridge.d3c09be0') : __i18nT('v3.bridge.6f002ef3'));
    }
    if (args) {
      if (
        !Array.isArray(parsed) ||
        parsed.length > 32 ||
        parsed.some((v) => typeof v !== 'string' || v.includes('\0'))
      )
        throw Error(__i18nT('v3.bridge.ec73973c'));
    } else if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
      throw Error(__i18nT('v3.bridge.d8c2727d'));
    return parsed;
  }
  return value;
}

async function routeSpecialSave(call, dotPath, value, patch, settings, providers) {
  const ipc = (channel, ...args) => call('ipc:invoke', channel, ...args);
  if (dotPath === 'runtime.location') return ipc('runtime:setLocation', value);
  if (dotPath === 'runtime.backendEngine') {
    const res = await call('backend:switchEngine', { engine: value, force: false });
    if (res?.ok === false) throw Error(res.error || __i18nT('backend.engine.busyPrompt'));
    return res;
  }
  if (dotPath === 'runtime.workspaceMode') return ipc('runtime:setWorkspaceMode', value);
  if (dotPath.startsWith('logging.')) return call('logs:request', 'configure', patch.logging);
  if (dotPath.startsWith('cibypIm.')) return ipc('cibypIm:saveConfig', patch.cibypIm);
  if (dotPath === 'webControl.enable2FA' && value && !settings.webControl?.totpSecret)
    throw Error(__i18nT('ui.webui.needTotp'));
  if (dotPath === 'webControl.password' && !value) patch.webControl.passwordHash = '';
  if (dotPath === 'runtime.vm.variant') return ipc('vm:setVariant', value);
  if (dotPath === 'resources.mirror') return ipc('resources:voiceModels:setMirror', value);
  if (dotPath === 'imageGen.provider') {
    const preset = providers?.find((p) => p.id === value);
    if (preset) {
      const prev = settings?.imageGen || {};
      if (!prev.apiUrl || providers.some((p) => p.id !== value && p.defaultUrl === prev.apiUrl))
        patch.imageGen.apiUrl = preset.defaultUrl || '';
      if (!prev.model && preset.models?.length) patch.imageGen.model = preset.models[0];
    }
  }
  if (dotPath.startsWith('updates.')) return ipc('updates:save', patch.updates || {});
  if (/^automation\.(enabled|allowNoToken|serverPort)$/.test(dotPath)) {
    return ipc('automation:updateSettings', patch.automation || {});
  }
  if (dotPath.startsWith('lean4.')) return call('lean4:request', 'configure', patch.lean4 || {});
  const res = await ipc('settings:set', patch);
  if (dotPath.startsWith('webControl.') && res?.ok !== false) return ipc('webControl:reconfigure');
  if (dotPath.startsWith('playwright.')) await ipc('pw:closeBrowser').catch(() => {});
  if (dotPath.startsWith('proxy.')) await ipc('proxy:apply').catch(() => {});
  return res;
}

const row = (label, detail = '', action = '', target = '', button = '') => ({
  label: String(label),
  detail: String(detail),
  action,
  target: String(target),
  button,
});
const mib = (bytes) => `${(Number(bytes || 0) / 1048576).toFixed(1)} MiB`;
const stateLabel = (status) => (status ? String(status) : __i18nT('v3.perms.unknown'));

// Presentation values from the same backend operations used by the V2 panels.
// Never send raw service responses, which can include model keys and MCP environment variables.
async function sectionRows(call, category) {
  const ipc = (channel, ...args) => call('ipc:invoke', channel, ...args);
  const checked = async (promise) => {
    const result = await promise;
    if (result?.ok === false) throw Error(result.error || __i18nT('v3.bridge.d9f607a2'));
    return result;
  };
  let data;
  switch (category) {
    case 'llm': {
      const settings = await call('getSettings');
      return (settings.llm?.pool || []).map((m) =>
        row(
          m.label || m.model,
          `${m.provider || ''} · ${m.enabled === false ? __i18nT('panel.walletNetwork.networkStopped') : __i18nT('v3.bridge.25d28431')}${m.id === settings.llm.activeEntryId ? __i18nT('v3.bridge.bc191922') : ''}`,
          m.enabled !== false && m.id !== settings.llm.activeEntryId ? 'model-default' : '',
          m.id,
          __i18nT('v3.bridge.536a009a'),
        ),
      );
    }
    case 'artifacts':
      data = await checked(call('artifacts:list', { limit: 100 }));
      return (data.items || []).map((a) =>
        row(a.name || a.filename || a.path, a.path || a.sessionTitle || ''),
      );
    case 'history-management':
      data = await checked(call('history:manage', 'list', {}));
      return [
        row(__i18nT('v3.bridge.e1e535b0'), data.total),
        ...(data.rows || []).map((h) => row(h.title || __i18nT('v3.ui.16abc199'), h.mode)),
      ];
    case 'usage':
      return await Promise.all(
        ['daily', 'weekly', 'monthly'].map(async (period, i) => {
          const v = await checked(ipc('usage:getRange', period));
          return row(
            [
              __i18nT('v3.bridge.574cd4fb'),
              __i18nT('v3.bridge.e16e8248'),
              __i18nT('v3.bridge.389f0007'),
            ][i],
            __i18nT('v3.bridgeFmt.72c3e47e', {
              p0: v.totalTokens || 0,
              p1: v.requestCount || 0,
              p2: Number(v.costUSD || 0).toFixed(4),
            }),
          );
        }),
      );
    case 'wallet':
      data = await checked(call('wallet:request', 'list', {}));
      return (data.wallets || []).map((w) =>
        row(w.name || w.label || w.id, w.address || w.chain || ''),
      );
    case 'mcp':
      data = await checked(ipc('mcp:listServers'));
      return (data || []).map((m) =>
        row(
          m.name,
          __i18nT('v3.bridgeFmt.237ebec2', { p0: stateLabel(m.status), p1: m.toolCount || 0 }),
          m.status === 'connected' ? 'mcp-disconnect' : 'mcp-connect',
          m.name,
          m.status === 'connected' ? __i18nT('ui.mcp.disconnect') : __i18nT('ui.mcp.connect'),
        ),
      );
    case 'plugins':
      data = await checked(ipc('plugins:list'));
      return (data.plugins || []).map((p) =>
        row(
          p.name || p.id,
          `${p.version || ''} · ${p.enabled ? __i18nT('v3.bridge.d4e9ca3d') : __i18nT('v3.bridge.d989e551')}`,
          p.enabled ? 'plugin-disable' : 'plugin-enable',
          p.id,
          p.enabled ? __i18nT('v3.bridge.d989e551') : __i18nT('v3.bridge.d4e9ca3d'),
        ),
      );
    case 'devices':
      data = await checked(ipc('remote:invoke', 'device.page', { offset: 0, limit: 32 }));
      return (data.result?.items || []).map((d) =>
        row(
          d.label || d.id,
          d.online ? __i18nT('ui.remoteDevices.online') : __i18nT('ui.remoteDevices.offline'),
        ),
      );
    case 'resources': {
      const results = await Promise.all([
        checked(ipc('resources:voiceModels:status')),
        checked(ipc('resources:components:status')),
      ]);
      return results.flatMap((v, i) =>
        (v.models || v.components || []).map((m) =>
          row(
            m.label || m.name || m.id,
            m.downloading
              ? __i18nT('v3.ui.327d59b5')
              : m.installed
                ? __i18nT('panel.environment.installed')
                : __i18nT('v3.bridge.6f7dc945'),
            m.downloading
              ? i
                ? 'component-cancel'
                : 'voice-cancel'
              : m.installed
                ? ''
                : i
                  ? 'component-download'
                  : 'voice-download',
            m.id,
            m.downloading ? __i18nT('v3.ui.7115f2e2') : __i18nT('v3.bridge.2b9d0131'),
          ),
        ),
      );
    }
    case 'environment':
      data = await checked(ipc('env:detect'));
      return Object.entries(data.results || data)
        .filter(([, v]) => v && typeof v === 'object' && 'found' in v)
        .map(([key, v]) =>
          row(
            key,
            v.found
              ? `${v.version || __i18nT('panel.environment.installed')} · ${v.path || v.command || ''}`
              : __i18nT('v3.bridge.f61f28c6'),
          ),
        );
    case 'playwright':
      data = await checked(ipc('pw:searchBrowsers'));
      return [
        row(
          __i18nT('v3.bridge.1b443662'),
          __i18nT('v3.bridge.457aa3bf'),
          'playwright-test',
          '',
          __i18nT('v3.bridge.0b5d7ed5'),
        ),
        ...(data.browsers || []).map((b) => row(b.name, b.path)),
      ];
    case 'runtime':
      data = await checked(ipc('runtime:getLocation'));
      return [
        row(
          __i18nT('v3.bridge.6ff6d74a'),
          data.location === 'vm' ? __i18nT('ui.frontend.vm') : __i18nT('ui.frontend.host'),
        ),
        row(
          __i18nT('v3.bridge.1f850951'),
          stateLabel(data.vmState),
          data.vmReady ? 'vm-stop' : 'vm-start',
          '',
          data.vmReady ? __i18nT('ui.chat.stop') : __i18nT('ui.settings.labels.start'),
        ),
      ];
    case 'sandbox':
      data = await checked(ipc('sandbox:getStatus'));
      return [
        row(
          __i18nT('v3.bridge.dcbb166b'),
          stateLabel(
            data.status ||
              data.mode ||
              (data.available
                ? __i18nT('panel.quantNativePaper.npAvailable')
                : __i18nT('v3.bridge.87b66da6')),
          ),
          'sandbox-probe',
          '',
          __i18nT('v3.bridge.b3ff0c73'),
        ),
      ];
    case 'firmware':
      data = await checked(call('firmware:request', 'list', {}));
      return [
        row(
          __i18nT('v3.settings.tab.firmware'),
          data.firmware?.version || __i18nT('v3.bridge.a9c946a9'),
        ),
        ...(data.ports || []).map((p) =>
          row(p.path || p.port || p, p.manufacturer || __i18nT('v3.cat.serial')),
        ),
      ];
    case 'logs':
      data = await checked(call('logs:request', 'status', {}));
      return [
        row(__i18nT('v3.bridge.5dc77ebd'), data.effectiveDir || ''),
        row(__i18nT('v3.bridge.08f0a656'), mib(data.totalBytes)),
        ...(data.files || []).map((f) => row(f.name || f.file || '', mib(f.size))),
      ];
    case 'app-data':
      data = await checked(call('appdata:request', 'inspect', {}));
      return [
        row(__i18nT('v3.bridge.4e173af0'), data.userDataDir),
        row(__i18nT('v3.ui.9dbccb05'), mib(data.totalAgentBytes)),
        row(__i18nT('v3.bridge.865a47db'), mib(data.diskFreeBytes)),
        ...(data.categories || []).map((d) => row(d.id, mib(d.bytes))),
      ];
    case 'updates':
      data = await checked(ipc('updates:status'));
      return [
        row(
          __i18nT('v3.bridge.69d14924'),
          stateLabel(data.state || data.status || data.phase),
          'updates-check',
          '',
          __i18nT('v3.bridge.a6df3858'),
        ),
        row(
          __i18nT('v3.bridge.10059451'),
          __i18nT('v3.bridge.3378aca3'),
          'updates-download',
          '',
          __i18nT('v3.bridge.2b9d0131'),
        ),
      ];
    case 'fedikitten':
    case 'cibypim':
      data = await checked(
        ipc(category === 'fedikitten' ? 'fedikitten:getState' : 'cibypIm:getState'),
      );
      return [
        row(
          __i18nT('v3.bridge.67104f03'),
          data.connected || data.loggedIn
            ? __i18nT('ui.mcp.connected')
            : stateLabel(data.status || __i18nT('ui.mcp.disconnected')),
        ),
      ];
    case 'network-privacy':
      data = await checked(ipc('privacyTor:status'));
      return [
        row(
          'Tor',
          stateLabel(data.phase || data.status),
          data.phase === 'ready' ? 'tor-stop' : 'tor-start',
          '',
          data.phase === 'ready' ? __i18nT('ui.chat.stop') : __i18nT('ui.settings.labels.start'),
        ),
      ];
    default:
      return [];
  }
}

async function sectionAction(call, category, action, target) {
  const ipc = (channel, ...args) => call('ipc:invoke', channel, ...args);
  // All commands are explicitly bound to the category and the expected IPC operation.
  const actions = {
    'mcp-connect': ['mcp', 'mcp:connect', [target]],
    'mcp-disconnect': ['mcp', 'mcp:disconnect', [target]],
    'plugin-enable': ['plugins', 'plugins:setEnabled', [target, true]],
    'plugin-disable': ['plugins', 'plugins:setEnabled', [target, false]],
    'voice-download': ['resources', 'resources:voiceModels:download', [target]],
    'voice-cancel': ['resources', 'resources:voiceModels:cancel', [target]],
    'component-download': ['resources', 'resources:components:download', [target]],
    'component-cancel': ['resources', 'resources:components:cancel', [target]],
    'vm-start': ['runtime', 'vm:start', []],
    'vm-stop': ['runtime', 'vm:stop', []],
    'updates-check': ['updates', 'updates:check', []],
    'updates-download': ['updates', 'updates:start', []],
    'sandbox-probe': ['sandbox', 'sandbox:probe', []],
    'tor-start': ['network-privacy', 'privacyTor:start', []],
    'tor-stop': ['network-privacy', 'privacyTor:stop', []],
  };
  if (category === 'llm' && action === 'model-default') {
    const settings = await call('getSettings');
    const entry = (settings.llm?.pool || []).find((e) => e.id === target && e.enabled !== false);
    if (!entry) throw Error(__i18nT('v3.bridge.06b93a09'));
    return ipc('settings:set', {
      llm: {
        pool: settings.llm.pool,
        activeEntryId: target,
        maxContextLength: entry.contextLength || settings.llm.maxContextLength,
        maxContextLengthExplicit: false,
      },
    });
  }
  if (category === 'playwright' && action === 'playwright-test') {
    const settings = await call('getSettings');
    await ipc('pw:closeBrowser');
    return ipc('pw:testLaunch', settings.playwright || {});
  }
  const entry = actions[action];
  if (!entry || entry[0] !== category) throw Error(__i18nT('v3.bridge.29c9fa9c'));
  return ipc(entry[1], ...entry[2]);
}

module.exports = {
  nativeFields,
  settingValue,
  routeSpecialSave,
  sectionRows,
  sectionAction,
  sectionData,
  sectionForm,
  handleSectionFormSubmit,
  handleRichSectionAction,
};
