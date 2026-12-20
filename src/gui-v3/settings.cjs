/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';

// Use V2's generated controls for ordering, translated labels, ranges and help.
// Backend catalog fields supply the actual persisted values and validated types.
const layout = require('../shared/generated/settings-catalog.json');
const { sectionData, sectionForm, handleSectionFormSubmit, handleRichSectionAction } = require('./settings-sections.cjs');
const valueAt = (settings, key) => key.split('.').reduce((obj, part) => obj?.[part], settings);
const fontOptions = { zh: ['Noto Sans SC', 'LXGW WenKai', 'Noto Serif SC'], en: ['Inter', 'Source Sans 3', 'Noto Sans'], de: ['Inter', 'Source Sans 3', 'Noto Sans'] };

const EXTRA_OPTIONS = {
  'cibypIm.ownerMode': [
    { value: 'none', label: '不自动处理' },
    { value: 'create', label: '新建会话' },
    { value: 'continue', label: '继续上次会话' },
  ],
  'theme.frontend': [
    { value: 'v1', label: '青春 (Electron)' },
    { value: 'v2', label: '专业 (Electron)' },
    { value: 'v3', label: 'V3 原生 (Rust)' },
  ],
  'proxy.mode': [
    { value: 'none', label: '不使用代理' },
    { value: 'system', label: '系统代理' },
    { value: 'manual', label: '手动配置' },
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
    { value: 'network', label: '网络 API' },
    { value: 'serial', label: '串口' },
  ],
  'sandbox.modeOverrides.chat': [
    { value: '', label: '跟随默认' },
    { value: 'danger-full-access', label: '完全访问' },
    { value: 'workspace-write', label: '工作区可写' },
    { value: 'read-only', label: '只读' },
  ],
  'sandbox.modeOverrides.code': [
    { value: '', label: '跟随默认' },
    { value: 'danger-full-access', label: '完全访问' },
    { value: 'workspace-write', label: '工作区可写' },
    { value: 'read-only', label: '只读' },
  ],
  'sandbox.modeOverrides.babe': [
    { value: '', label: '跟随默认' },
    { value: 'danger-full-access', label: '完全访问' },
    { value: 'workspace-write', label: '工作区可写' },
    { value: 'read-only', label: '只读' },
  ],
};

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
  const playwrightDefaults = { mode: 'auto', path: '', dataMode: 'isolated', followLang: true, headless: false, bannerEnabled: true, args: '' };
  const normOverride = (v) => (v == null ? '' : String(v));
  const rawOv = settings.sandbox?.modeOverrides || {};
  return {
    ...settings,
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
    ime: { opacity: 0.95, ...settings.ime },
    resources: { mirror: '', voiceModelDir: '', ...settings.resources },
    playwright: { ...playwrightDefaults, ...settings.playwright },
  };
}

// Only declared UI controls are editable. Arbitrary backend state (including
// account tokens, cached counters and internal model ids) is never a form.
const additionalControls = [
  ['cibypim', '主人消息', 'cibypIm.ownerUsername', '主人用户名'],
  ['cibypim', '主人消息', 'cibypIm.ownerMode', '收到主人消息时'],
  ['cibypim', '主人消息', 'cibypIm.pollIntervalSec', '检查间隔（秒）', '每 10 到 3600 秒检查一次。'],
  ['security', '后台托盘', 'trayEnabled', '启用系统托盘'],
  ['network', '网络搜索', 'webResearch.engine', '默认搜索引擎', 'Fusion 同时查询四个引擎，去重后按相关度排序。'],
  ['network', '网络代理', 'proxy.mode', '代理模式'],
  ['entropy', '随机数来源', 'entropy.source', '熵源'],
  ['entropy', 'TRNG 设备配置', 'entropy.trngMode', '连接方式'],
  ['resources', '语音模型与可选组件', 'resources.mirror', '下载源'],
  ['resources', '语音模型与可选组件', 'resources.voiceModelDir', '模型下载目录', '留空使用应用数据目录下的 voice-models。'],
  ['runtime', '虚拟机沙盒（CIBYP-VM-OS）', 'runtime.vm.variant', '虚拟机版本'],
  ['logs', '日志记录', 'logging.enabled', '持久保存日志'],
  ['logs', '日志记录', 'logging.level', '最低日志级别'],
  ['logs', '日志记录', 'logging.dir', '日志目录', '留空使用默认日志目录。'],
  ['logs', '日志记录', 'logging.captureRenderer', '记录前端错误'],
  ['logs', '存储限制', 'logging.maxFileSizeMB', '单个日志文件上限（MB）'],
  ['logs', '存储限制', 'logging.maxTotalSizeMB', '日志总容量上限（MB）'],
  ['logs', '存储限制', 'logging.maxFiles', '最多保留文件数'],
  ['logs', '存储限制', 'logging.autoOverwrite', '空间不足时覆盖最早的日志'],
];
for (const [id, label] of Object.entries({
  phone: '手机号', idCard: '身份证号', ssn: '社保号 / SSN', apiKey: 'API Key', sshKey: 'SSH 私钥',
  env: '.env 密钥', tor: 'Tor 地址和密钥', gitKey: 'Git Key', configPassword: '配置密码', evasion: '变换逃逸检测',
})) additionalControls.push(['security', '过滤内容类别', 'privacyProtection.categories.' + id, label]);
for (const [id, name] of Object.entries({ bing: 'Bing', exa: 'Exa', parallel: 'Parallel', tinyfish: 'TinyFish' })) {
  for (const [key, label] of Object.entries({ provider: '服务提供方', endpoint: '地址（留空使用默认）', apiKey: 'API Key', tool: 'MCP 工具名（可选）' }))
    additionalControls.push(['network', name + ' 服务配置', 'webResearch.providers.' + id + '.' + key, label]);
}
const options = (pairs) => Object.entries(pairs).map(([value, label]) => ({ value, label }));
EXTRA_OPTIONS['theme.mode'] = options({ system: '跟随系统', light: '浅色', dark: '深色' });
EXTRA_OPTIONS['resources.mirror'] = options({ cn: '中国大陆镜像（自动回退官方源）', official: '官方源' });
EXTRA_OPTIONS['logging.level'] = options({ debug: '调试', info: '信息', warn: '警告', error: '错误' });
EXTRA_OPTIONS['entropy.source'] = options({ csprng: '系统安全随机数（CSPRNG）', trng: '硬件真随机数（TRNG）' });
const ratioPaths = new Set(['contextCompaction.thresholdRatio', 'contextCompaction.retainRatio', 'voice.ttsSpeed', 'voice.ttsVolume', 'ime.opacity']);
const jsonPaths = new Set(['decision.customHeaders', 'decision.extraBody', 'terminal.args', 'terminal.vm.args']);

function nativeFields(catalog, settings, choicesByPath = {}) {
  const backend = new Map((catalog?.fields || []).map((field) => [field.path, field]));
  settings = withMissingDefaults(settings);
  const extraDefs = [
    ['cibypIm.ownerUsername', 'cibypim'], ['cibypIm.ownerMode', 'cibypim'], ['cibypIm.pollIntervalSec', 'cibypim'],
    ['theme.frontend', 'theme'],
    ['babe.name', 'babe'], ['babe.gender', 'babe'], ['babe.age', 'babe'], ['babe.personality', 'babe'],
    ['babe.persona', 'babe'], ['babe.userNickname', 'babe'], ['babe.proactiveInterval', 'babe'], ['babe.initialAffection', 'babe'],
    ['llm.forceVision', 'llm'], ['llm.externalVision.apiUrl', 'llm'], ['llm.externalVision.apiKey', 'llm'], ['llm.externalVision.model', 'llm'],
    ['sandbox.modeOverrides.chat', 'sandbox'], ['sandbox.modeOverrides.code', 'sandbox'], ['sandbox.modeOverrides.babe', 'sandbox'],
    ['ime.opacity', 'ime'], ['resources.mirror', 'resources'], ['resources.voiceModelDir', 'resources'],
    ['voice.hotkey', 'voice'],
    ['playwright.mode', 'playwright'], ['playwright.path', 'playwright'], ['playwright.dataMode', 'playwright'],
    ['playwright.followLang', 'playwright'], ['playwright.headless', 'playwright'], ['playwright.bannerEnabled', 'playwright'], ['playwright.args', 'playwright'],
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
    if (jsonPaths.has(key)) raw = JSON.stringify(raw ?? (key.endsWith('.args') ? [] : {}), null, 2);
    if (!['string', 'boolean', 'number'].includes(typeof raw)) return;
    seen.add(key);
    const secret = typeof raw === 'string' && (field.secret || control.type === 'password' || key === 'email.emailPass' || key === 'decision.customHeaders');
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
    const choices = choicesByPath[key] || EXTRA_OPTIONS[key] || (control.options?.length ? control.options : providerOpt || field.options || []);
    const finite = (v) => v != null && v !== '' && Number.isFinite(Number(v)) ? Number(v) : null;
    const isRange = control.type === 'range';
    const limit = (prop) => {
      if (key === 'cibypIm.pollIntervalSec') return prop === 'min' ? 10 : 3600;
      if (!isRange) return finite(key === 'llm.timeoutMs' ? control[prop] : field[prop] ?? control[prop]);
      const bound = finite(control[prop]);
      return bound === null ? null : bound / scale;
    };
    const label = key === 'playwright.headless' ? '无头模式（隐藏浏览器窗口）' : control.label;
    result.push({
      path: key, category: control.category, label,
      section: control.section || '',
      help: control.help || '',
      placeholder: control.placeholder || '',
      kind: typeof raw, secret,
      multiline: control.type === 'textarea' || jsonPaths.has(key),
      value: secret ? ((raw && raw !== '{}') || (key === 'webControl.password' && settings.webControl?.passwordHash) ? '••••••' : '') : String(raw),
      min: limit('min'), max: limit('max'),
      step: isRange ? (finite(control.step) || 1) / scale : 0,
      unit: key === 'voice.ttsSpeed' ? '×' : ratio ? '%' : key === 'voice.ttsChunkChars' ? ' 字' : key === 'theme.contentWidth' ? ' px' : '',
      options: choices.filter(o => !(key === 'terminal.vm.shell' && ['cmd','powershell'].includes(o.value))).map(o => ({
        value: typeof raw === 'number' ? String(Number(o.value)) : String(o.value), label: String(o.label),
      })),
    });
  }
  for (const [category, section, path, label, help] of additionalControls)
    add(backend.get(path), { category, section, label, help });
  for (const control of layout.fields) {
    if (['button', 'summary', 'file', 'hidden'].includes(control.type) || !control.path) continue;
    if (control.path.startsWith('terminal.vm.')) {
      add(backend.get(control.path.replace('terminal.vm.', 'terminal.')), { ...control, section: '本机终端' });
      add(backend.get(control.path), { ...control, section: '虚拟机终端' });
    } else {
      add(backend.get(control.path), control);
    }
  }
  for (const [language, choices] of Object.entries(fontOptions)) {
    if (seen.has('fonts.' + language)) continue;
    const fontLabels = { 'Noto Sans SC': 'Noto Sans SC（思源黑体 · 无衬线）', 'LXGW WenKai': 'LXGW WenKai（霞鹜文楷 · 手写楷体）', 'Noto Serif SC': 'Noto Serif SC（思源宋体 · 衬线）' };
    const { label, help, section } = layout.fields.find(f => f.id === 'setting-font-' + language);
    result.push({
      path: 'fonts.' + language, category: 'fonts', label, help, section,
      kind: 'string', value: settings.fonts?.[language] || '',
      options: ['', ...choices].map(value => ({ value, label: fontLabels[value] || value || '系统默认' })),
      min: null, max: null,
    });
  }
  const groupOrder = new Map();
  for (const f of result) {
    const group = f.category + '/' + f.section;
    if (!groupOrder.has(group)) groupOrder.set(group, groupOrder.size);
  }
  return result.sort((a, b) => groupOrder.get(a.category + '/' + a.section) - groupOrder.get(b.category + '/' + b.section));
}

function settingValue(catalog, settings, path, input, choicesByPath) {
  const field = nativeFields(catalog, settings, choicesByPath).find((item) => item.path === path);
  if (!field) throw Error('此设置需要专用管理界面');
  let value = input;
  if (field.kind === 'number') {
    if (String(input).trim() === '') throw Error('请输入有效数值');
    value = Number(input);
    if (!Number.isFinite(value) || (field.min !== null && value < field.min) || (field.max !== null && value > field.max))
      throw Error(`数值超出允许范围 ${field.min ?? '—'} ~ ${field.max ?? '—'}`);
  } else if (field.kind === 'boolean') {
    if (![true, false, 'true', 'false'].includes(input)) throw Error('无效的开关值');
    value = input === true || input === 'true';
  } else if (typeof input !== 'string') {
    throw Error('请输入文本');
  }
  if (field.options.length && !field.options.some((option) => option.value === String(value)))
    throw Error('请选择有效的选项');
  if (/^theme\.(accentColor|backgroundColor)$/.test(path) && !/^#[\da-f]{6}$/i.test(value)) throw Error('请输入 #RRGGBB 格式的颜色');
  if (/^sandbox\.modeOverrides\.(chat|code|babe)$/.test(path) && value === '') return null;
  if (path === 'llm.timeoutMs') return Math.round(value * 1000);
  if (path === 'toolExposure.mode') return value ? 'adaptive' : 'all';
  if (path === 'voice.sttSendKeywords') return value.split(/[,，、\s]+/).filter(Boolean);
  if (jsonPaths.has(path)) {
    const args = path.endsWith('.args');
    let parsed;
    try { parsed = JSON.parse(value.trim() || (args ? '[]' : '{}')); }
    catch { throw Error(args ? '请填写有效的启动参数数组' : '请填写有效的 JSON 对象'); }
    if (args) {
      if (!Array.isArray(parsed) || parsed.length > 32 || parsed.some(v => typeof v !== 'string' || v.includes('\0')))
        throw Error('启动参数最多包含 32 个字符串');
    } else if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw Error('请填写 JSON 对象');
    return parsed;
  }
  return value;
}

async function routeSpecialSave(call, dotPath, value, patch, settings, providers) {
  const ipc = (channel, ...args) => call('ipc:invoke', channel, ...args);
  if (dotPath === 'runtime.location') return ipc('runtime:setLocation', value);
  if (dotPath === 'runtime.workspaceMode') return ipc('runtime:setWorkspaceMode', value);
  if (dotPath.startsWith('logging.')) return call('logs:request', 'configure', patch.logging);
  if (dotPath.startsWith('cibypIm.')) return ipc('cibypIm:saveConfig', patch.cibypIm);
  if (dotPath === 'webControl.enable2FA' && value && !settings.webControl?.totpSecret) throw Error('请先生成并验证 TOTP 密钥');
  if (dotPath === 'webControl.password' && !value) patch.webControl.passwordHash = '';
  if (dotPath === 'runtime.vm.variant') return ipc('vm:setVariant', value);
  if (dotPath === 'resources.mirror') return ipc('resources:voiceModels:setMirror', value);
  if (dotPath === 'imageGen.provider') {
    const preset = providers?.find(p => p.id === value);
    if (preset) {
      const prev = settings?.imageGen || {};
      if (!prev.apiUrl || providers.some(p => p.id !== value && p.defaultUrl === prev.apiUrl))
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

const row = (label, detail = '', action = '', target = '', button = '') => ({ label: String(label), detail: String(detail), action, target: String(target), button });
const mib = (bytes) => `${(Number(bytes || 0) / 1048576).toFixed(1)} MiB`;
const stateLabel = (status) => status ? String(status) : '未知';

// Presentation values from the same backend operations used by the V2 panels.
// Never send raw service responses, which can include model keys and MCP environment variables.
async function sectionRows(call, category) {
  const ipc = (channel, ...args) => call('ipc:invoke', channel, ...args);
  const checked = async (promise) => {
    const result = await promise;
    if (result?.ok === false) throw Error(result.error || '读取失败');
    return result;
  };
  let data;
  switch (category) {
    case 'llm': {
      const settings = await call('getSettings');
      return (settings.llm?.pool || []).map((m) => row(m.label || m.model, `${m.provider || ''} · ${m.enabled === false ? '已停用' : '已启用'}${m.id === settings.llm.activeEntryId ? ' · 默认模型' : ''}`, m.enabled !== false && m.id !== settings.llm.activeEntryId ? 'model-default' : '', m.id, '设为默认'));
    }
    case 'artifacts':
      data = await checked(call('artifacts:list', { limit: 100 }));
      return (data.items || []).map((a) => row(a.name || a.filename || a.path, a.path || a.sessionTitle || ''));
    case 'history-management':
      data = await checked(call('history:manage', 'list', {}));
      return [row('已保存会话', data.total), ...(data.rows || []).map((h) => row(h.title || '未命名会话', h.mode))];
    case 'usage':
      return await Promise.all(['daily', 'weekly', 'monthly'].map(async (period, i) => {
        const v = await checked(ipc('usage:getRange', period));
        return row(['今日', '本周', '本月'][i], `${v.totalTokens || 0} Token · ${v.requestCount || 0} 次请求 · $${Number(v.costUSD || 0).toFixed(4)}`);
      }));
    case 'wallet':
      data = await checked(call('wallet:request', 'list', {}));
      return (data.wallets || []).map((w) => row(w.name || w.label || w.id, w.address || w.chain || ''));
    case 'mcp':
      data = await checked(ipc('mcp:listServers'));
      return (data || []).map((m) => row(m.name, `${stateLabel(m.status)} · ${m.toolCount || 0} 个工具`, m.status === 'connected' ? 'mcp-disconnect' : 'mcp-connect', m.name, m.status === 'connected' ? '断开' : '连接'));
    case 'plugins':
      data = await checked(ipc('plugins:list'));
      return (data.plugins || []).map((p) => row(p.name || p.id, `${p.version || ''} · ${p.enabled ? '启用' : '停用'}`, p.enabled ? 'plugin-disable' : 'plugin-enable', p.id, p.enabled ? '停用' : '启用'));
    case 'devices':
      data = await checked(ipc('remote:invoke', 'device.page', { offset: 0, limit: 32 }));
      return (data.result?.items || []).map((d) => row(d.label || d.id, d.online ? '在线' : '离线'));
    case 'resources': {
      const results = await Promise.all([checked(ipc('resources:voiceModels:status')), checked(ipc('resources:components:status'))]);
      return results.flatMap((v, i) => (v.models || v.components || []).map((m) => row(m.label || m.name || m.id, m.downloading ? '下载中' : m.installed ? '已安装' : '未安装', m.downloading ? (i ? 'component-cancel' : 'voice-cancel') : m.installed ? '' : (i ? 'component-download' : 'voice-download'), m.id, m.downloading ? '取消下载' : '下载')));
    }
    case 'environment':
      data = await checked(ipc('env:detect'));
      return Object.entries(data.results || data).filter(([, v]) => v && typeof v === 'object' && 'found' in v).map(([key, v]) => row(key, v.found ? `${v.version || '已安装'} · ${v.path || v.command || ''}` : '未发现'));
    case 'playwright':
      data = await checked(ipc('pw:searchBrowsers'));
      return [row('浏览器启动测试', '使用已保存的配置', 'playwright-test', '', '测试'), ...(data.browsers || []).map(b => row(b.name, b.path))];
    case 'runtime':
      data = await checked(ipc('runtime:getLocation'));
      return [row('当前执行位置', data.location === 'vm' ? '虚拟机' : '本机'), row('虚拟机状态', stateLabel(data.vmState), data.vmReady ? 'vm-stop' : 'vm-start', '', data.vmReady ? '停止' : '启动')];
    case 'sandbox':
      data = await checked(ipc('sandbox:getStatus'));
      return [row('沙箱状态', stateLabel(data.status || data.mode || (data.available ? '可用' : '已检查')), 'sandbox-probe', '', '检测')];
    case 'firmware':
      data = await checked(call('firmware:request', 'list', {}));
      return [row('Micro 固件', data.firmware?.version || '已读取固件清单'), ...(data.ports || []).map((p) => row(p.path || p.port || p, p.manufacturer || '串口'))];
    case 'logs':
      data = await checked(call('logs:request', 'status', {}));
      return [row('日志目录', data.effectiveDir || ''), row('日志总大小', mib(data.totalBytes)), ...(data.files || []).map((f) => row(f.name || f.file || '', mib(f.size)))];
    case 'app-data':
      data = await checked(call('appdata:request', 'inspect', {}));
      return [row('应用数据目录', data.userDataDir), row('总占用', mib(data.totalAgentBytes)), row('磁盘剩余', mib(data.diskFreeBytes)), ...(data.categories || []).map((d) => row(d.id, mib(d.bytes)))];
    case 'updates':
      data = await checked(ipc('updates:status'));
      return [row('更新状态', stateLabel(data.state || data.status || data.phase), 'updates-check', '', '检查更新'), row('更新下载', '从已配置的更新频道下载', 'updates-download', '', '下载')];
    case 'fedikitten':
    case 'cibypim':
      data = await checked(ipc(category === 'fedikitten' ? 'fedikitten:getState' : 'cibypIm:getState'));
      return [row('账号状态', data.connected || data.loggedIn ? '已连接' : stateLabel(data.status || '未连接'))];
    case 'network-privacy':
      data = await checked(ipc('privacyTor:status'));
      return [row('Tor', stateLabel(data.phase || data.status), data.phase === 'ready' ? 'tor-stop' : 'tor-start', '', data.phase === 'ready' ? '停止' : '启动')];
    default:
      return [];
  }
}

async function sectionAction(call, category, action, target) {
  const ipc = (channel, ...args) => call('ipc:invoke', channel, ...args);
  // All commands are explicitly bound to the category and the expected IPC operation.
  const actions = {
    'mcp-connect': ['mcp', 'mcp:connect', [target]], 'mcp-disconnect': ['mcp', 'mcp:disconnect', [target]],
    'plugin-enable': ['plugins', 'plugins:setEnabled', [target, true]], 'plugin-disable': ['plugins', 'plugins:setEnabled', [target, false]],
    'voice-download': ['resources', 'resources:voiceModels:download', [target]], 'voice-cancel': ['resources', 'resources:voiceModels:cancel', [target]],
    'component-download': ['resources', 'resources:components:download', [target]], 'component-cancel': ['resources', 'resources:components:cancel', [target]],
    'vm-start': ['runtime', 'vm:start', []], 'vm-stop': ['runtime', 'vm:stop', []],
    'updates-check': ['updates', 'updates:check', []], 'updates-download': ['updates', 'updates:start', []],
    'sandbox-probe': ['sandbox', 'sandbox:probe', []], 'tor-start': ['network-privacy', 'privacyTor:start', []], 'tor-stop': ['network-privacy', 'privacyTor:stop', []],
  };
  if (category === 'llm' && action === 'model-default') {
    const settings = await call('getSettings');
    const entry = (settings.llm?.pool || []).find((e) => e.id === target && e.enabled !== false);
    if (!entry) throw Error('模型不可用');
    return ipc('settings:set', { llm: { pool: settings.llm.pool, activeEntryId: target, maxContextLength: entry.contextLength || settings.llm.maxContextLength, maxContextLengthExplicit: false } });
  }
  if (category === 'playwright' && action === 'playwright-test') {
    const settings = await call('getSettings');
    await ipc('pw:closeBrowser');
    return ipc('pw:testLaunch', settings.playwright || {});
  }
  const entry = actions[action];
  if (!entry || entry[0] !== category) throw Error('不支持的设置操作');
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
