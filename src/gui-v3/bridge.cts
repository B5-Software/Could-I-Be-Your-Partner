/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
const { t: __i18nT } = require('../shared/i18n.cjs');
// Presentation bridge for the 100% pure-Rust native GUI V3.
// Carries compact JSONL presentation values only; never loads Electron.
const { randomUUID } = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const { rendererPath } = require('../shared/repo-paths');
const vm = require('node:vm');
const { presentation } = require('../shared/reasoning');
const { presentation: userPresentation } = require('../shared/attachments');
const { sessionStats } = require('./session-stats.cjs');
const {
  createPanelsState,
  handlePanelsOp,
  handleDesktopToolCall,
  cancelGames,
  formatTriggerSummary,
} = require('./panels-bridge.cjs');
const { buildQuantDetailFrame, handleQuantOp } = require('./quant-bridge.cjs');

function normalizeAttachments(files: unknown) {
  if (!Array.isArray(files)) return [];
  const out = [];
  for (const f of files) {
    if (!f || typeof f !== 'object') continue;
    const filePath = String(f.hostPath || f.path || '');
    const name = String(f.name || (filePath ? path.basename(filePath) : '') || 'file').trim();
    if (!name) continue;
    const rawSize = Number(f.size);
    const size = Number.isFinite(rawSize) && rawSize > 0 ? Math.round(rawSize) : 0;
    const isImage = Boolean(f.isImage || /\.(png|jpe?g|gif|webp|bmp|svg)$/i.test(name));
    out.push({ name, path: filePath, size, isImage });
  }
  return out;
}

function summarizeToolArgs(args: any) {
  if (args == null) return '';
  if (typeof args === 'string') return args.replace(/\s+/g, ' ').trim().slice(0, 140);
  if (typeof args !== 'object') return String(args).slice(0, 140);
  for (const key of ['path', 'filePath', 'command', 'cmd', 'query', 'url', 'pattern']) {
    const val = args[key];
    if (typeof val === 'string' && val.trim()) {
      return `${key}: ${val.replace(/\s+/g, ' ').trim()}`.slice(0, 140);
    }
  }
  const parts = [];
  for (const [k, v] of Object.entries(args)) {
    if (v == null || v === '') continue;
    const s = typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : JSON.stringify(v);
    parts.push(`${k}: ${s}`);
    if (parts.join(', ').length >= 140) break;
  }
  return parts.join(', ').slice(0, 140);
}

function formatToolDetail(name: any, args: any, status: any, result: any) {
  const payload = {
    tool: name || __i18nT('v3.nav.tools'),
    status: status || 'done',
    ...(args !== undefined ? { args } : {}),
    ...(result !== undefined && result !== null ? { result } : {}),
  };
  try {
    return JSON.stringify(payload, null, 2).slice(0, 262144);
  } catch {
    return String(result ?? args ?? '').slice(0, 262144);
  }
}

function editableMessage(m: any) {
  return (
    m?.metadata?.messageId &&
    ['user', 'assistant', 'tool'].includes(m.role) &&
    !['context-update', 'compaction-checkpoint'].includes(m.metadata.kind)
  );
}

const rowCache = new WeakMap<object, any>();

function rows(view: any, liveToolList: any[] = []) {
  const result: any[] = [];
  const calls = new Map<string, { name: any; args: any }>();
  const seenToolIds = new Set<string>();
  const localImage = (file: any): boolean =>
    typeof file === 'string' &&
    path.isAbsolute(file) &&
    !/^[\\/]{2}/.test(file) &&
    /\.(png|jpe?g|gif|webp|bmp|svg)$/i.test(file);
  const defaultToolLabel = __i18nT('v3.nav.tools');
  for (const m of view.messages || []) {
    if (m.metadata?.kind === 'context-update') continue;
    for (const t of m.tool_calls || []) {
      if (t.id)
        calls.set(t.id, {
          name: t.function?.name || t.name,
          args: t.function?.arguments ?? t.args,
        });
    }
    const role = m.role;
    const callMeta = role === 'tool' ? calls.get(m.tool_call_id) : undefined;
    if (role === 'tool' && m.tool_call_id) seenToolIds.add(String(m.tool_call_id));
    const meta = m.metadata;
    const cached = rowCache.get(m);
    if (
      cached &&
      cached.role === role &&
      cached.content === m.content &&
      cached.attachments === m.attachments &&
      cached.name === m.name &&
      cached.toolCallId === m.tool_call_id &&
      cached.timestamp === m.timestamp &&
      cached.createdAt === m.createdAt &&
      cached.reasoning === m.reasoning &&
      cached.reasoningContent === m.reasoning_content &&
      cached.reasoningSummary === m.reasoning_summary &&
      cached.meta === meta &&
      cached.metaDisplay === meta?.displayContent &&
      cached.metaKind === meta?.kind &&
      cached.metaId === meta?.messageId &&
      cached.metaExcluded === meta?.contextExcluded &&
      cached.metaAttachments === meta?.attachments &&
      cached.metaTs === meta?.timestamp &&
      cached.callName === callMeta?.name &&
      cached.callArgs === callMeta?.args &&
      (role !== 'tool' || cached.toolLabel === defaultToolLabel)
    ) {
      if (cached.row) result.push(cached.row);
      continue;
    }
    const display = role === 'user' ? userPresentation(m) : null;
    const content = display?.content ?? m.metadata?.displayContent ?? m.content;
    let text = Array.isArray(content)
      ? content
          .filter((p: any) => p.type === 'text')
          .map((p: any) => p.text)
          .join('\n')
      : String(content ?? '');
    const files = display?.attachments?.length
      ? display.attachments
      : m.metadata?.attachments || m.attachments || [];
    const attachments = role === 'user' || role === 'assistant' ? normalizeAttachments(files) : [];
    const images = files
      .filter((f: any) => f.isImage)
      .map((f: any) => f.hostPath || f.path)
      .filter(localImage);
    let detail = role === 'tool' ? text : '';
    let toolName = role === 'tool' ? String(m.name || callMeta?.name || defaultToolLabel) : '';
    let toolStatus = role === 'tool' ? 'done' : '';
    if (role === 'tool') {
      let generatedImage = false;
      try {
        const parsed = JSON.parse(text);
        if (parsed?.ok === false || (parsed?.error && !parsed?.ok)) toolStatus = 'error';
        if (toolName === 'generateImage' && parsed?.ok && localImage(parsed.path)) {
          images.push(parsed.path);
          text = path.basename(parsed.path);
          // Do not transfer an embedded data URL on every stream update.
          detail = parsed.path;
          generatedImage = true;
        }
      } catch {
        /* Keep the original response. */
      }
      if (!generatedImage && callMeta?.args !== undefined) {
        detail = formatToolDetail(toolName, callMeta.args, toolStatus, detail);
      }
      text = toolName + '   ' + text.replace(/\s+/g, ' ').slice(0, 180);
    }
    const reasoning = role === 'assistant' && presentation(m).reasoning;
    let time = '';
    const ts = m.timestamp || m.createdAt || m.metadata?.timestamp;
    if (ts) {
      const d = new Date(ts);
      if (!Number.isNaN(d.getTime())) {
        time =
          String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
      }
    }
    const row =
      text.trim() || reasoning || images.length || attachments.length
        ? {
            role,
            text,
            ...(editableMessage(m)
              ? { id: String(m.metadata.messageId), editable: true }
              : role === 'tool' && m.tool_call_id
                ? { id: String(m.tool_call_id) }
                : {}),
            ...(m.metadata?.contextExcluded ? { excluded: true } : {}),
            ...(role === 'tool' ? { toolName, toolStatus } : {}),
            ...(images.length ? { images } : {}),
            ...(attachments.length ? { attachments } : {}),
            ...(detail && detail !== text
              ? detail.length <= 512
                ? { detail, hasDetail: true }
                : { hasDetail: true }
              : {}),
            ...(reasoning ? { reasoning } : {}),
            ...(time ? { time } : {}),
          }
        : null;
    rowCache.set(m, {
      role,
      content: m.content,
      attachments: m.attachments,
      name: m.name,
      toolCallId: m.tool_call_id,
      timestamp: m.timestamp,
      createdAt: m.createdAt,
      reasoning: m.reasoning,
      reasoningContent: m.reasoning_content,
      reasoningSummary: m.reasoning_summary,
      meta,
      metaDisplay: meta?.displayContent,
      metaKind: meta?.kind,
      metaId: meta?.messageId,
      metaExcluded: meta?.contextExcluded,
      metaAttachments: meta?.attachments,
      metaTs: meta?.timestamp,
      callName: callMeta?.name,
      callArgs: callMeta?.args,
      toolLabel: role === 'tool' ? defaultToolLabel : '',
      row,
    });
    if (row) result.push(row);
  }
  const unadmittedAtt = normalizeAttachments(view.unadmittedInput?.attachments);
  if (view.unadmittedInput?.text || unadmittedAtt.length)
    result.push({
      role: 'user',
      text: String(view.unadmittedInput?.text || ''),
      ...(unadmittedAtt.length ? { attachments: unadmittedAtt } : {}),
    });
  for (const msg of view.pendingHotMessages || []) {
    const hotAtt = normalizeAttachments(msg.attachments);
    result.push({
      role: 'user',
      text: String(msg.text || ''),
      ...(hotAtt.length ? { attachments: hotAtt } : {}),
    });
  }
  for (const t of liveToolList || []) {
    if (!t || !t.name || t.name === 'runSubAgent') continue;
    if (t.id && seenToolIds.has(String(t.id))) continue;
    const status = ['running', 'done', 'denied', 'error'].includes(t.status) ? t.status : 'running';
    const argsSummary = summarizeToolArgs(t.args);
    const resultSummary =
      typeof t.result === 'string' && t.result.trim()
        ? t.result.replace(/\s+/g, ' ').trim().slice(0, 140)
        : '';
    const preview = status === 'running' ? argsSummary : resultSummary || argsSummary;
    const text = (preview ? `${t.name}   ${preview}` : String(t.name)).slice(0, 196);
    const detail = formatToolDetail(t.name, t.args, status, t.result);
    result.push({
      role: 'tool',
      ...(t.id ? { id: String(t.id) } : {}),
      toolName: String(t.name),
      toolStatus: status,
      text,
      ...(detail && detail !== text
        ? detail.length <= 512
          ? { detail, hasDetail: true }
          : { hasDetail: true }
        : {}),
    });
  }
  const stream = view.activeStream;
  if (stream && (stream.content || stream.reasoning) && !stream.finalized)
    result.push({ role: 'stream', text: stream.content || '', reasoning: stream.reasoning || '' });
  return result;
}

async function fileAttachment(file: string, call: any, upload: any) {
  if (!file) return [];
  const stat = await fs.stat(file);
  if (!stat.isFile()) throw new Error(__i18nT('v3.bridge.2cf0d51b'));
  if (stat.size > 100 * 1024 * 1024) throw new Error(__i18nT('v3.bridge.d0b8a142'));
  const name = path.basename(file);
  const ext = path.extname(name).toLowerCase();
  const mime =
    (
      {
        '.png': 'image/png',
        '.jpg': 'image/jpeg',
        '.jpeg': 'image/jpeg',
        '.gif': 'image/gif',
        '.webp': 'image/webp',
        '.bmp': 'image/bmp',
        '.svg': 'image/svg+xml',
      } as Record<string, string>
    )[ext] || '';
  const attachment: Record<string, any> = {
    name,
    path: file,
    size: stat.size,
    type: mime,
    isImage: !!mime,
  };
  if (stat.size <= 256 * 1024) {
    const data = await fs.readFile(file);
    if (!data.includes(0)) {
      try {
        const text = new TextDecoder('utf-8', { fatal: true }).decode(data);
        attachment.extractedText = text;
      } catch {
        // Fall through to upload for binary files
      }
    }
  }
  if (typeof upload === 'function') {
    const saved = await upload(name, await fs.readFile(file));
    if (!saved?.ok || !saved.path) throw Error(saved?.error || __i18nT('v3.bridge.732e48f5'));
    attachment.path = saved.path;
    return [attachment];
  }
  if (attachment.extractedText !== undefined && !attachment.isImage) return [attachment];
  if (typeof call === 'function') {
    const data = await fs.readFile(file);
    const saved = await call('ipc:invoke', 'fs:saveUploadedFile', path.basename(file), data);
    if (saved?.ok) {
      return [{ ...attachment, path: saved.path || file }];
    }
  }
  throw new Error(__i18nT('v3.bridge.a2c36d4f'));
}

function resolveConfiguredEffort(llm: any = {}) {
  const active = (llm.pool || []).find((e: any) => e?.id === llm.activeEntryId);
  return String(active?.effort || llm.reasoningEffort || '');
}

function modelMenu(llm: any = {}, key: string) {
  const items = (llm.pool || [])
    .filter((e: any) => e?.enabled !== false && e?.model && e?.id)
    .map((e: any) => ({ id: e.id, title: e.label || e.model }));
  return { type: 'models', key, model: llm.model || '', items };
}

let managedFontDir: string | undefined;
function appearance(settings: Record<string, any> = {}) {
  const theme = settings.theme || {};
  const fonts = settings.fonts || {};
  const order = /^de(?:[-_]|$)/i.test(settings.language || '')
    ? [fonts.de, fonts.en]
    : [fonts.en, fonts.de];
  const latin = order.find((name: any) => ['Inter', 'Source Sans 3', 'Noto Sans'].includes(name));
  return {
    themeMode: String(theme.mode || 'system'),
    dark: theme.mode === 'dark',
    contentWidth: Number(theme.contentWidth || 1280),
    density: String(theme.density || 'compact'),
    focusOutlines: theme.focusOutlines !== false,
    bgColor: String(theme.backgroundColor || '#f7f8fa'),
    accentColor: String(theme.accentColor || '#3d4148'),
    fontFace: ['Noto Sans SC', 'LXGW WenKai', 'Noto Serif SC'].includes(fonts.zh)
      ? fonts.zh
      : 'Microsoft YaHei',
    latinFont: latin || 'Segoe UI',
    fontDir: (managedFontDir ??= path.join(
      require('../tui/electron-shim').createAppPaths().userData,
      'components',
      'ui-fonts',
    )),
    animations: settings.animations !== false,
    modalAnimations: settings.modalAnimations !== false,
    trayEnabled: settings.trayEnabled !== false,
    closeToTray: String(settings.closeToTray || 'ask'),
  };
}

function setNested(obj: Record<string, any>, dotPath: any, value: any) {
  const parts = String(dotPath || '')
    .split('.')
    .filter(Boolean);
  if (!parts.length || parts.some((p) => ['__proto__', 'constructor', 'prototype'].includes(p)))
    throw new Error('Invalid setting path');
  let cur: any = obj;
  for (let i = 0; i < parts.length - 1; i++) {
    const k = parts[i];
    if (!cur[k] || typeof cur[k] !== 'object' || Array.isArray(cur[k])) cur[k] = {};
    cur = cur[k];
  }
  cur[parts[parts.length - 1]] = value;
  return obj;
}

let cachedToolDefs: { api?: any; defs: any[]; cats: Record<string, any> } | null = null;
async function loadStaticToolDefs() {
  if (cachedToolDefs) return cachedToolDefs;
  try {
    const toolsDef = require('../renderer/js/tools-def.js');
    cachedToolDefs = {
      api: toolsDef,
      defs: Array.isArray(toolsDef.TOOL_DEFINITIONS)
        ? toolsDef.TOOL_DEFINITIONS.map((t: any) => ({
            name: String(t.name || ''),
            desc: String(t.desc || ''),
            category: String(t.category || __i18nT('v3.ui.1a26edf9')),
            sensitive: !!t.sensitive,
          }))
        : [],
      cats:
        toolsDef.CATEGORY_META && typeof toolsDef.CATEGORY_META === 'object'
          ? Object.fromEntries(
              Object.entries(toolsDef.CATEGORY_META as Record<string, any>).map(([k, v]) => [
                k,
                String(v?.desc || ''),
              ]),
            )
          : {},
    };
  } catch {
    cachedToolDefs = { defs: [], cats: {} };
  }
  return cachedToolDefs;
}

// A cold home screen needs titles, not a live Agent, plugins or a server.
// Read only the existing metadata index. The normal owner handles old formats.
async function home(dir: string, send: (value: Record<string, any>) => void) {
  const { setLanguage, write } = require('./i18n.cjs').createLocale(send);
  async function read(name: string) {
    try {
      return JSON.parse(await fs.readFile(path.join(dir, 'data', name), 'utf8'));
    } catch (e) {
      if ((e as { code?: string }).code === 'ENOENT') return null;
      throw e;
    }
  }
  const index = await read('history-index.json');
  if (!index || index.version !== 3) {
    const files = await fs.readdir(path.join(dir, 'data', 'history')).catch(() => []);
    if (files.some((file: string) => file.endsWith('.json'))) return false;
  }
  const key = 'v3:' + randomUUID();
  const settings = await read('settings.json');
  if (settings?.runtime?.location === 'vm') return false;
  setLanguage(settings?.language);
  const items = Object.values((index?.entries || {}) as Record<string, any>)
    .filter((h: any) => h?.id)
    .sort((a: any, b: any) =>
      String(b.updatedAt || b.createdAt || '').localeCompare(
        String(a.updatedAt || a.createdAt || ''),
      ),
    )
    .map((h: any) => ({ id: h.id, title: h.title || __i18nT('ui.frontend.untitled') }));
  write({
    type: 'view',
    key,
    title: __i18nT('ui.frontend.new'),
    effort: resolveConfiguredEffort(settings?.llm),
  });
  write({ type: 'sidebar', items });
  write({ ...modelMenu(settings?.llm, key), ...appearance(settings || {}) });
  write({ type: 'parked' });
  return true;
}

function historyDate(value: any): string {
  if (!value) return '';
  const d = new Date(value);
  if (!Number.isFinite(d.getTime())) return String(value);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}/${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function makeBridge(
  call: any,
  send: (value: Record<string, any>) => void,
  initialKey = '',
  extra: Record<string, any> = {},
) {
  const { setLanguage, write, translate, getLanguage } = require('./i18n.cjs').createLocale(send);
  const avatars = require('./avatars.cjs').createAvatarController(call, write, extra);
  const keyboard = require('./keyboard.cjs').controller(write, extra.imeProfile);
  let key = '',
    mode = 'chat',
    selected = 0,
    timer: ReturnType<typeof setTimeout> | null | undefined,
    version = 0,
    menuVersion = 0,
    loading = false;
  let toolMode = 'chat';
  let lastLoadedTools: Set<string> | null = null;
  let knowledgeVersion = 0,
    memoryVersion = 0;
  let codeWorkspace = '';
  let historyVersion = 0;
  let quantVersion = 0;
  let selectedQuant = '';
  let superVersion = 0;
  let selectedSuper = '';
  let settingsVersion = 0;
  let settingChoices: Record<string, any[]> = {};
  let contextModel: { key: any; override: Record<string, any> } | undefined;
  let imageProviders: any[] = [];
  const sectionVersions = new Map<string, number>();
  const sectionOptions = new Map<string, any>();
  let enrollment: { category: string; secret: any; until: number } | undefined;
  let settingsQueue: Promise<void> = Promise.resolve();
  let assistantKey = '';
  let assistantTimer: ReturnType<typeof setTimeout> | undefined;
  let assistantVersion = 0;
  async function assistantView() {
    const id = assistantKey;
    const seq = ++assistantVersion;
    if (!id) return;
    const data = await call('getView', id, {
      includeDisplay: false,
      includeWorking: false,
      includeAgentDetails: false,
    });
    if (id !== assistantKey || seq !== assistantVersion) return;
    write({ type: 'settings_assistant_data', busy: !!data.session?.busy, items: rows(data) });
  }
  const panelsState = extra.panelsState || createPanelsState();
  const known = new Map<string, any>(),
    created = new Set<string>();
  const liveTools = new Map<string, Map<string, any>>();
  let liveToolSeq = 0;
  let toolTimer: ReturnType<typeof setTimeout> | null = null;

  async function sidebar() {
    const seq = ++menuVersion;
    const sessions = await call('listSessions');
    const history = await call('listHistory', mode, mode === 'code' ? codeWorkspace : undefined);
    if (seq !== menuVersion) return;
    const items: any[] = [],
      opened = new Set<string>();
    known.clear();
    for (const s of (sessions || [])
      .filter((s: any) => s.mode === mode && (!s.profile || s.profile === 'default'))
      .reverse()) {
      known.set(s.key, s);
      if (s.conversationId) opened.add(s.conversationId);
      if (!s.title && !s.conversationId && !s.busy && !created.has(s.key)) continue;
      items.push({
        id: s.key,
        title:
          s.title ||
          (s.temporary
            ? __i18nT('v3.bridge.bf207520')
            : mode === 'babe'
              ? __i18nT('v3.bridge.8d9b594e')
              : __i18nT('ui.frontend.new')),
        live: true,
        busy: !!s.busy,
        temp: !!s.temporary,
      });
    }
    for (const h of history || [])
      if (h.id && !opened.has(h.id))
        items.push({ id: h.id, title: h.title || __i18nT('ui.frontend.untitled') });
    write({ type: 'sidebar', mode, items });
  }

  async function view(navigation?: any, committed?: any) {
    const current = navigation?.key || key;
    const seq = ++version;
    if (!current) return;
    if (current === key && toolTimer) {
      clearTimeout(toolTimer);
      toolTimer = null;
    }
    const data =
      committed ||
      (await call('getView', current, {
        includeDisplay: false,
        includeWorking: false,
        includeAgentDetails: false,
      }));
    if (navigation ? navigation.turn !== selected : seq !== version || current !== key) return;
    if (!data?.session) throw new Error(__i18nT('v3.bridge.4ea70a0e'));
    // Commit the active key, mode and workspace together only after a successful load.
    if (navigation) {
      ++version;
      key = current;
      mode = navigation.mode;
      if (mode === 'code') codeWorkspace = navigation.workspace;
      Promise.resolve(extra.desktop?.request?.('window:toolHost', 'attach', key)).catch(() => {});
    }
    const s = data.session,
      pending = data.pendingInteraction;
    const map = liveTools.get(current);
    let liveList: any[] = [];
    if (map) {
      for (const m of data.messages || []) {
        if (m.role === 'tool' && m.tool_call_id) map.delete(String(m.tool_call_id));
      }
      if (!s.busy) {
        liveTools.delete(current);
      } else {
        liveList = [...map.values()];
      }
    }
    const prompt = pending
      ? { id: pending.id, kind: pending.kind, detail: JSON.stringify(pending.payload, null, 2) }
      : null;
    const compact = data.stats?.compaction;
    const stats = sessionStats(s, data.stats);
    const { model, provider, poolEntryId, contextLength } = data.llmOverride || {};
    const override = Object.entries({ model, provider, poolEntryId, contextLength }).filter(
      ([, v]: [string, any]) => v != null,
    );
    contextModel = { key: current, override: Object.fromEntries(override) };
    write({
      type: 'view',
      key,
      mode: s.mode || mode,
      minimal: s.minimalMode === true,
      title: s.title || (s.temporary ? __i18nT('v3.bridge.bf207520') : __i18nT('ui.frontend.new')),
      temp: !!s.temporary,
      busy: !!s.busy,
      model: s.model || '',
      workspace: s.codeWorkspacePath || s.workspacePath || '',
      approvalDefault: data.approvalDefault || 'ask',
      approvalOverride: data.approvalOverride || null,
      effort: data.llmOverride?.reasoningEffort || s.reasoningEffort || '',
      tarot: s.tarotCard?.name || '',
      contextUsed: stats.used + stats.reserve,
      contextMax: stats.max,
      stats,
      messages: rows(data, liveList),
      prompt,
      info:
        compact?.phase === 'queued'
          ? __i18nT('ui.compaction.queued')
          : compact?.phase === 'running'
            ? __i18nT('v3.bridge.bbedee46')
            : s.lastError || '',
    });
  }

  async function models() {
    const revision = settingsVersion;
    const current = key;
    const [config, voice]: any[] = await Promise.all([
      call('getSettings'),
      call('ipc:invoke', 'voice:getStatus').catch(() => null),
    ]);
    const settings = config || {};
    const { llm = {} } = settings;
    if (current === key) {
      if (revision === settingsVersion) {
        setLanguage(settings.language);
        keyboard.configure(settings.ime);
      }
      avatars.sync(settings).catch(error);
      write({
        ...modelMenu(llm, key),
        micReady: !!(
          voice?.ok &&
          voice.supported !== false &&
          settings.voice?.sttEnabled !== false &&
          (voice.capabilities?.stt
            ? voice.capabilities.stt.ready !== false
            : voice.modelsReady === true)
        ),
        aiName: String(settings?.aiPersona?.name || 'Partner'),
        runtime: settings?.runtime?.location === 'vm' ? 'VM' : __i18nT('ui.frontend.host'),
        ...appearance(settings),
        codeWorkspace: String(settings?.codeMode?.lastWorkspace || ''),
      });
    }
  }

  const error = (e: unknown) =>
    write({ type: 'error', text: String((e as Error | undefined)?.message || e).slice(0, 600) });

  async function sessionModels(targetKey = key) {
    const current = targetKey;
    if (!current) return;
    let res: any = null;
    try {
      res = await call('getSessionModels', current);
    } catch {
      const settings = (await call('getSettings').catch(() => ({}))) || {};
      const llm = settings.llm || {};
      const configuredEffort = resolveConfiguredEffort(llm) || 'off';
      res = {
        busy: false,
        selected: llm.activeEntryId || '',
        model: llm.model || '',
        effort: configuredEffort,
        defaultEffort: configuredEffort,
        variants: [],
        entries: (llm.pool || [])
          .filter((e: any) => e?.enabled !== false && e?.model && e?.id)
          .map((e: any) => ({
            id: e.id,
            label: e.label || e.model,
            model: e.model,
            provider: e.provider || 'openai-compat',
            default: e.id === llm.activeEntryId,
          })),
      };
    }
    if (current !== key) return;
    write({
      type: 'session_models',
      key: current,
      busy: !!res?.busy,
      selected: String(res?.selected || ''),
      model: String(res?.model || ''),
      effort: String(res?.effort || 'off'),
      defaultEffort: String(res?.defaultEffort || 'off'),
      variants: Array.isArray(res?.variants)
        ? res.variants.map((v: any) => ({
            id: String(v?.id || ''),
            label: String(v?.label || v?.id || ''),
          }))
        : [],
      entries: Array.isArray(res?.entries)
        ? res.entries.map((e: any) => ({
            id: String(e?.id || ''),
            label: String(e?.label || e?.model || ''),
            model: String(e?.model || ''),
            provider: String(e?.provider || ''),
            default: !!e?.default,
          }))
        : [],
    });
  }

  async function select(
    id = '',
    live = false,
    temp = false,
    workspace = '',
    turn = ++selected,
    nextMode = mode,
  ) {
    loading = true;
    try {
      if (live && !known.has(id)) throw new Error(__i18nT('v3.bridge.51b3f50b'));
      if (nextMode === 'code') {
        workspace ||=
          (live && known.get(id)?.workspacePath) ||
          codeWorkspace ||
          (await call('getSettings'))?.codeMode?.lastWorkspace ||
          '';
      }
      if (turn !== selected) return;
      let next = id;
      if (!live) {
        next = initialKey || 'v3:' + randomUUID();
        initialKey = '';
        const sessionOpts = {
          key: next,
          mode: nextMode,
          temporary: temp,
          ephemeral: temp,
          ...(nextMode === 'code'
            ? { workspacePath: workspace, codeWorkspacePath: workspace }
            : {}),
        };
        await call('createSession', sessionOpts);
        created.add(next);
        if (!id && (nextMode !== 'code' || workspace)) {
          await call('initialize', sessionOpts, { includeView: false }).catch((err: any) => {
            if (
              !/Unknown backend method|unexpected initialize/i.test(String(err?.message || err))
            ) {
              throw err;
            }
          });
        }
        if (id) {
          const loaded = await call('openHistory', next, id, { includeDisplay: false });
          if (!loaded?.ok) {
            await call('close', next);
            created.delete(next);
            throw new Error(loaded?.error || __i18nT('v3.bridge.ab0e25b0'));
          }
        }
      }
      if (turn !== selected) return;
      await view({ key: next, mode: nextMode, workspace, turn });
      if (turn !== selected) return;
      await sidebar().catch(error);
      models().catch(error);
      sessionModels(next).catch(() => {});
    } finally {
      if (turn === selected) loading = false;
    }
  }

  // Reserve the navigation before any asynchronous lookup. A slow workspace lookup
  // must not switch the active session back after a later click.
  async function changeMode(msg: Record<string, any>) {
    const turn = ++selected;
    const nextMode: string = ['chat', 'code', 'babe'].includes(msg.mode) ? msg.mode : 'chat';
    const historyId = msg.op === 'history_open' ? String(msg.id || '') : '';
    loading = true;
    try {
      const workspace =
        nextMode === 'code'
          ? String(
              msg.workspace ||
                codeWorkspace ||
                (await call('getSettings'))?.codeMode?.lastWorkspace ||
                '',
            )
          : '';
      const sessions = await call('listSessions');
      if (turn !== selected) return;
      const matches = (sessions || []).filter(
        (s: any) =>
          s.mode === nextMode &&
          (!s.profile || s.profile === 'default') &&
          (!historyId || s.conversationId === historyId) &&
          (!workspace || String(s.workspacePath || s.codeWorkspacePath || '') === workspace),
      );
      const existing = matches.find((s: any) => s.key === key) || matches.at(-1);
      if (existing) known.set(existing.key, existing);
      await select(existing?.key || historyId, !!existing, false, workspace, turn, nextMode);
    } catch (error) {
      if (turn !== selected) return;
      write({ type: 'mode_error', mode, text: String((error as Error).message || error) });
    } finally {
      if (turn === selected) loading = false;
    }
  }

  let todoRevision = 0;
  function showTodos(value: any) {
    // getTodos returns the shared runtime array. The disk store also publishes
    // revisioned { items } snapshots after writes from any frontend.
    const items = Array.isArray(value) ? value : value?.items;
    if (!Array.isArray(items)) return;
    ++todoRevision;
    write({
      type: 'todo_data',
      items: items.map((t: any) => ({
        id: String(t.id ?? ''),
        text: String(t.text || ''),
        done: !!t.done,
      })),
    });
  }

  function event(e: Record<string, any>) {
    if (e.type === 'todo') return showTodos(e);
    if (assistantKey && e.key === assistantKey) {
      if (e.type === 'agent-message' && e.messageType === 'settings-navigate') {
        write({
          type: 'settings_assistant_target',
          category: String(e.data?.category || e.data?.tab || ''),
          text: String(e.data?.label || ''),
        });
      }
      clearTimeout(assistantTimer);
      assistantTimer = setTimeout(() => assistantView().catch(() => {}), 100);
      return;
    }
    if (e.type === 'connection') {
      write({ type: 'connection', online: e.connected });
      if (!e.connected) return;
    }
    if (e.type === 'tool-call') {
      if (!e.key || e.name === 'runSubAgent') return;
      let map = liveTools.get(e.key);
      if (!map) {
        map = new Map();
        liveTools.set(e.key, map);
      }
      let mapKey = e.callId ? String(e.callId) : '';
      if (!mapKey && e.status !== 'running') {
        for (const [k, v] of [...map.entries()].reverse()) {
          if (v.name === e.name && v.status === 'running') {
            mapKey = k;
            break;
          }
        }
      }
      if (!mapKey) mapKey = `anon:${++liveToolSeq}`;
      const prev = map.get(mapKey);
      map.set(mapKey, {
        id: e.callId ? String(e.callId) : prev?.id || '',
        name: String(e.name || prev?.name || __i18nT('v3.nav.tools')),
        args: e.args !== undefined ? e.args : prev?.args,
        status: String(e.status || 'running'),
        result: e.result !== undefined ? e.result : prev?.result,
      });
      if (e.key === key && !loading && !toolTimer) {
        toolTimer = setTimeout(() => {
          toolTimer = null;
          if (!loading) view().catch(error);
        }, 30);
      }
      return;
    }
    if (e.type === 'session-closed') liveTools.delete(e.key);
    if (e.type === 'status' && e.status === 'interrupted') {
      liveTools.delete(e.key);
      if (key === e.key) {
        ++version;
        write({ type: 'interrupted', key });
      }
    }
    if (e.type === 'stream-chunk') {
      const reasoning = presentation(e.data).reasoning;
      if (e.key === key && (e.data?.content || reasoning))
        write({ type: 'delta', key, text: e.data?.content || '', reasoning });
      return;
    }
    if (e.type === 'superagent') {
      write({ type: 'superagent_dirty' });
      return;
    }
    if (e.type === 'terminal:data') {
      write({
        type: 'terminal_chunk',
        id: String(e.id),
        data: String(e.data || ''),
        endOffset: Number(e.endOffset || 0),
      });
      return;
    }
    if (e.type === 'terminal:exit') {
      write({ type: 'terminal_exit', id: String(e.id), exitCode: Number(e.exitCode ?? 0) });
      void command({ op: 'terminal_load' });
      return;
    }
    if (e.type === 'terminal:created') {
      void command({ op: 'terminal_load' });
      return;
    }
    if (
      ![
        'connection',
        'reconnected',
        'message',
        'message-stored',
        'stream-end',
        'interaction',
        'interaction-resolved',
        'status',
        'session-created',
        'session-closed',
        'title',
        'view-changed',
        'messages-deleted',
        'compaction',
        'settingsChanged',
      ].includes(e.type)
    )
      return;
    if (e.type === 'settingsChanged') {
      models().catch(error);
      sessionModels().catch(() => {});
    }
    if (timer) return;
    timer = setTimeout(() => {
      timer = null;
      if (loading) return;
      Promise.all([view(), sidebar()]).catch(error);
    }, 90);
  }

  async function command(msg: Record<string, any>): Promise<any> {
    try {
      if (msg.op === 'ime') return keyboard.command(msg);
      if (msg.op === 'session_stats') {
        const id = String(msg.id || '');
        if (!known.has(id) && id !== key) return;
        const stats = await call('getStats', id).catch(() => null);
        const session = known.get(id);
        if (stats && session)
          write({ type: 'session_stats', key: id, stats: sessionStats(session, stats) });
        return;
      }
      if (msg.op === 'new') return await select('', false, !!msg.temp);
      if (msg.op === 'env_install') {
        const turn = ++selected;
        try {
          if (extra.remoteStatus?.().connected) throw Error(__i18nT('v3.bridge.5be9769e'));
          const { buildInstallPrompt } = require('../shared/environment-panel');
          const kinds = [...new Set(String(msg.kinds || '').split(','))];
          const text = buildInstallPrompt(kinds);
          if (!text) throw Error(__i18nT('agent.toolReturn.unknown_action'));
          await select('', false, false, '', turn, 'chat');
          if (turn === selected) await command({ op: 'send', key, text });
        } catch (err) {
          if (turn === selected)
            write({
              type: 'mode_error',
              mode,
              text: translate(String((err as Error).message || err)),
            });
        }
        return;
      }
      if (msg.op === 'open') return await select(msg.id, !!msg.live);
      if (msg.op === 'history_open' || msg.op === 'switch_mode') return await changeMode(msg);
      if (msg.op === 'close_session') {
        const target = String(msg.id || '');
        if (!target) return;
        await call('close', target);
        created.delete(target);
        if (target === key) await select('', false, false);
        else await sidebar();
        return;
      }
      if (msg.op === 'delete_history') {
        const result = await call(
          'deleteHistory',
          msg.mode || mode,
          msg.id,
          msg.workspace || codeWorkspace,
        );
        if (result === false || result?.ok === false)
          throw Error(result?.error || __i18nT('v3.bridge.d48cb93c'));
        await sidebar();
        write({ type: 'history_dirty' });
        return;
      }
      if (msg.op === 'session_title') {
        const title = String(msg.title || '').trim();
        if (!msg.id || msg.id !== key || !title) return;
        const result = await call('setTitle', msg.id, title);
        if (result?.ok === false) throw Error(result.error || __i18nT('v3.bridge.6c2e49c5'));
        await sidebar();
        write({ type: 'history_dirty' });
        return;
      }
      if (msg.op === 'history_rename' || msg.op === 'history_topics') {
        const result =
          msg.op === 'history_topics'
            ? await call('ipc:invoke', 'history:setTopics', msg.id, msg.topics)
            : await call(
                'renameHistory',
                msg.mode || mode,
                msg.id,
                msg.title,
                msg.workspace || codeWorkspace,
              );
        if (result === false || result?.ok === false)
          throw Error(result?.error || __i18nT('v3.bridge.6c2e49c5'));
        await sidebar();
        write({ type: 'history_dirty' });
        return;
      }
      if (msg.op === 'history_load') {
        const seq = ++historyVersion;
        const targetMode = ['chat', 'code', 'babe'].includes(msg.mode) ? msg.mode : mode;
        const workspace =
          targetMode === 'code'
            ? String(
                msg.workspace ||
                  codeWorkspace ||
                  (await call('getSettings'))?.codeMode?.lastWorkspace ||
                  '',
              )
            : '';
        const query = String(msg.query || '').trim();
        const field = msg.field === 'content' ? 'content' : 'title';
        const page = Math.max(0, Math.trunc(Number(msg.page)) || 0);
        const limit = 40;
        const taggedOnly = msg.view === 'topics';
        const topic = taggedOnly ? String(msg.topic || '') : '';
        const counts = new Map<any, number>();
        let index: any;
        if (taggedOnly || !query) {
          index = (await call('listHistory', targetMode, workspace)) || [];
          if (taggedOnly) {
            for (const row of index)
              for (const label of row.topics || []) counts.set(label, (counts.get(label) || 0) + 1);
            index = index.filter((row: any) =>
              topic ? row.topics?.includes(topic) : row.topics?.length,
            );
          }
        }
        let list: any[];
        let total = 0;
        let hasMore = false;
        const snippets: Record<string, string> = {};
        if (query) {
          const result = await call('ipc:invoke', 'history:search', {
            mode: targetMode,
            field,
            query,
            workspacePath: workspace,
            taggedOnly,
            topic,
            offset: page * limit,
            limit,
          });
          if (result?.ok === false) throw Error(result.error || __i18nT('v3.bridge.e1c35413'));
          list = result?.results || [];
          total = Number(result?.total ?? list.length);
          hasMore = result?.hasMore ?? (page + 1) * limit < total;
          for (const item of list) {
            const snippet = item.snippets?.[0];
            const sample = snippet
              ? [snippet.pre, snippet.hit, snippet.post].join('')
              : item.snippet;
            if (item.id && sample)
              snippets[String(item.id)] = String(sample).replace(/\s+/g, ' ').slice(0, 140);
          }
        } else {
          total = index.length;
          list = index.slice(page * limit, (page + 1) * limit);
          hasMore = (page + 1) * limit < total;
        }
        if (seq !== historyVersion) return;
        write({
          type: 'history_data',
          mode: targetMode,
          total,
          hasMore,
          snippets,
          topicCounts: [...counts.entries()].sort((a, b) => b[1] - a[1]),
          items: list.map((h: any) => ({
            id: String(h.id || ''),
            title: String(h.title || __i18nT('ui.frontend.untitled')),
            updatedAt: historyDate(h.updatedAt || h.createdAt),
            status: String(h.status || ''),
            workingMs: Math.max(0, Math.round(Number(h.workingMs) || 0)),
            count: Number(h.messageCount || 0),
            topics: Array.isArray(h.topics) ? h.topics : [],
            workspace: h.workspacePath || workspace,
          })),
        });
        return;
      }
      if (msg.op === 'avatar_action') {
        try {
          await avatars.action(msg);
          write({ type: 'avatar_result', action: msg.action, token: msg.token });
        } catch (err) {
          write({
            type: 'avatar_result',
            action: msg.action,
            token: msg.token,
            error: translate(String((err as Error).message || err)),
          });
        }
        return;
      }
      if (msg.op === 'babe_load') {
        const settings = await call('getSettings').catch(() => ({}));
        const rel = await call('ipc:invoke', 'babe-relationship:get').catch(() => null);
        write({
          type: 'babe_data',
          name: String(settings?.babe?.name || 'Babe'),
          persona: String(settings?.babe?.personality || ''),
          stage: String(rel?.stage || 'strangers'),
          mood: String(rel?.mood || 'calm'),
          unavailable: !rel || rel.ok === false,
          paused: rel?.enabled === false,
          hideMetrics: settings?.babe?.relationship?.showMetrics === false,
          affection: Number(rel?.metrics?.affection ?? 30),
          trust: Number(rel?.metrics?.trust ?? 20),
          familiarity: Number(rel?.metrics?.familiarity ?? 5),
          revision: Number(rel?.revision ?? 0),
          daysTogether: Number(rel?.daysTogether ?? 0),
          nextStageHint: rel?.next?.stage
            ? rel.next.eligible
              ? __i18nT('v3.bridge.325e0459')
              : __i18nT('v3.bridge.5d428a46')
            : '',
          milestones: Array.isArray(rel?.milestones)
            ? rel.milestones.map((m: any) => ({
                stage: String(m.kind || m.stage || ''),
                date: m.at ? new Date(m.at).toLocaleDateString(settings?.language || 'zh-CN') : '',
              }))
            : [],
          memories: Array.isArray(rel?.memories)
            ? rel.memories
                .slice()
                .reverse()
                .map((m: any) => ({
                  id: String(m.id || ''),
                  kind: String(m.kind || 'shared'),
                  content: String(m.content || ''),
                  created_at: String(m.createdAt || ''),
                }))
            : [],
        });
        return;
      }
      if (msg.op.startsWith('code_') && msg.op !== 'code_open_codeoss') {
        const ipc = (channel: string, ...args: any[]) => call('ipc:invoke', channel, ...args);
        const root =
          codeWorkspace ||
          msg.workspace ||
          (msg.op === 'code_tree' && !msg.path
            ? (await call('getSettings'))?.codeMode?.lastWorkspace
            : '') ||
          '';
        if (
          await require('./code-panel.cjs').runCode(msg.op, msg, {
            ipc,
            write,
            key: msg.key || key,
            state: panelsState,
            workspace: root,
          })
        )
          return;
      }
      if (msg.op === 'code_open_codeoss') {
        if (typeof extra.openCodeOSS === 'function') {
          const workspace = String(
            msg.workspace ||
              codeWorkspace ||
              (await call('getSettings').catch(() => ({})))?.codeMode?.lastWorkspace ||
              '',
          ).trim();
          const res = await extra.openCodeOSS(workspace);
          const url =
            typeof res === 'string' ? res.trim() : String(res?.webUrl || res?.url || '').trim();
          if (!url) {
            write({
              type: 'note',
              key,
              text: String(
                (typeof res === 'object' && res?.error) || __i18nT('v3.bridge.aea339d3'),
              ),
            });
          } else {
            write({ type: 'open_surface', page: 'codeoss', url });
          }
        } else {
          write({ type: 'note', key, text: __i18nT('v3.bridge.a367e2b4') });
        }
        return;
      }
      if (msg.op === 'babe_proactive') {
        if (mode !== 'babe' || !key) throw Error(__i18nT('v3.bridge.de295a98'));
        const result = await call('agentAction', key, 'proactiveSend', [
          __i18nT('v3.bridge.8f55b3c0'),
        ]);
        if (result?.ok === false) throw Error(result.error || __i18nT('v3.bridge.8336caa1'));
        await view();
        return;
      }
      if (msg.op === 'clear_chat') {
        if (key) {
          await call('close', key).catch(() => {});
          created.delete(key);
        }
        return await select('', false, false);
      }
      if (msg.op === 'quant_new') {
        const created = await call('quant:request', 'workspace.create', {
          name: String(msg.name || __i18nT('v3.bridge.152b36b1')),
          ...(msg.venue ? { venue: msg.venue } : {}),
        });
        if (!created?.id) throw Error(__i18nT('v3.bridge.7071d9de'));
        write({ type: 'record_saved', id: '' });
        return await command({ op: 'quant_load', id: created.id });
      }
      if (msg.op === 'quant_refresh') {
        const id = String(msg.id || selectedQuant);
        if (!id) return;
        await call('quant:request', 'market.refresh', { id });
        return await command({ op: 'quant_load', id });
      }
      if (msg.op === 'super_load') {
        const seq = ++superVersion;
        const [status, initial, deliveriesRes, events] = await Promise.all([
          call('superagent:request', 'status', {}),
          call('superagent:request', 'list', { offset: 0, limit: 100 }),
          call('superagent:request', 'deliveries', { offset: 0, limit: 100 }),
          call('superagent:request', 'events', { offset: 0, limit: 100 }),
        ]);
        const allTasks = [...(initial?.items || [])];
        for (let offset = initial.next; offset != null && offset < 1000;) {
          const next = await call('superagent:request', 'list', { offset, limit: 100 });
          allTasks.push(...(next?.items || []));
          offset = next.next;
        }
        if (seq !== superVersion) return;
        const cfg = status?.config || {};
        write({
          type: 'super_data',
          paused: !!status?.paused,
          counts: { ...(status?.counts || {}), all: initial.total || allTasks.length },
          pending: Number(status?.pending || 0),
          maxConcurrency: Number(cfg.maxWorkers || 2),
          config: {
            enabled: cfg.enabled !== false,
            independentCheck: cfg.watchdog !== false,
            proactiveObserve: !!cfg.proactive,
            maxTurns: Number(cfg.maxAttempts || 12),
            maxTokens: Number(cfg.maxTokens || 100000),
            coordinatorModel: String(cfg.routerModel || ''),
            workerModel: String(cfg.workerModel || ''),
            observePolicy: String(cfg.rules || ''),
            allowedSources: Array.isArray(cfg.sources)
              ? cfg.sources.map(String)
              : ['github', 'automation', 'notification'],
          },
          error: String(status?.error || ''),
          tasks: allTasks.map((t) => ({
            id: String(t.id || ''),
            title: String(t.title || t.goal || '').slice(0, 120),
            status: String(t.status || ''),
            summary: String(t.summary || t.result || '').slice(0, 240),
            attempts: Number(t.attempts || 0),
            tokens: Number(t.tokens || 0),
            generation: Number(t.generation || 0),
            updatedAt: Number(t.updatedAt || 0),
            mode: String(t.mode || 'chat'),
          })),
          deliveries: (deliveriesRes?.items || deliveriesRes?.deliveries || []).map((d: any) => ({
            id: String(d.id || ''),
            summary: String(d.summary || '').slice(0, 160),
            status: String(d.status || ''),
            read: !!d.read,
            taskId: String(d.taskId || ''),
          })),
          events: (events?.items || [])
            .filter((e: any) => ['pending', 'routing', 'needs_attention'].includes(e.status))
            .map((e: any) => ({
              id: String(e.id),
              summary: String(e.text || e.source || ''),
              status: String(e.status || ''),
            })),
        });
        if (selectedSuper && allTasks.some((t) => t.id === selectedSuper))
          await command({ op: 'super_detail', id: selectedSuper });
        return;
      }
      if (msg.op === 'super_save_config') {
        await call('superagent:request', 'configure', msg.config || {});
        write({ type: 'note', key, text: __i18nT('v3.bridge.55e046c8') });
        return await command({ op: 'super_load' });
      }
      if (msg.op === 'super_create') {
        await call('superagent:request', 'submit', {
          operationId: 'v3-' + randomUUID(),
          text: String(msg.text || ''),
          mode: msg.mode || 'chat',
          ...(msg.id ? { taskId: msg.id } : {}),
          ...(msg.workspace ? { workspacePath: msg.workspace } : {}),
        });
        write({ type: 'note', key, text: __i18nT('v3.bridge.a1ae6c42') });
        return await command({ op: 'super_load' });
      }
      if (msg.op === 'super_detail') {
        const id = String(msg.id || '');
        selectedSuper = id;
        if (!id) return;
        const detail = await call('superagent:request', 'get', { id });
        if (id !== selectedSuper) return;
        const pending = detail.view?.pendingInteraction;
        write({
          type: 'super_detail',
          id,
          items: detail.view ? rows(detail.view) : [],
          text: String(detail.task?.summary || ''),
          prompt: pending
            ? {
                id: pending.id,
                kind: pending.kind,
                detail: JSON.stringify(pending.payload, null, 2),
              }
            : null,
          revision: pending?.revision || 0,
        });
        return;
      }
      if (msg.op === 'super_action') {
        const act = String(msg.action || '');
        if (['pause', 'resume'].includes(act)) {
          await call('superagent:request', act, {});
        } else if (['stop', 'retry'].includes(act)) {
          await call('superagent:request', act, { id: msg.id, generation: msg.generation });
        } else if (act === 'mark_read') {
          await call('superagent:request', 'ack', { id: msg.id });
        } else if (act === 'retry-event' || act === 'delete') {
          await call('superagent:request', act, { id: msg.id });
          if (act === 'delete' && selectedSuper === msg.id) selectedSuper = '';
        } else if (act === 'respond') {
          await call('superagent:request', 'respond', {
            id: msg.id,
            interactionId: msg.interactionId,
            revision: msg.revision,
            response: msg.response,
          });
        }
        return await command({ op: 'super_load' });
      }
      if (msg.op === 'quant_load') {
        const seq = ++quantVersion;
        const [list, risk, wallet, capabilities] = await Promise.all([
          call('quant:request', 'workspace.list', {}),
          call('quant:request', 'risk.status', {}).catch(() => null),
          call('wallet:request', 'list', {}).catch(() => null),
          call('quant:request', 'capabilities', {}).catch(() => null),
        ]);
        const id = String(msg.id || selectedQuant || list[0]?.id || '');
        const active = list.find((w: any) => w.id === id)?.id || list[0]?.id || '';
        const current = active
          ? await call('quant:request', 'workspace.get', { id: active })
          : null;
        if (seq !== quantVersion) return;
        selectedQuant = active;
        const projects = list.map((w: any) => ({
          id: String(w.id || ''),
          name: String(w.name || w.title || w.symbol || __i18nT('v3.bridge.f3c49831')),
          symbol: String(w.product || ''),
          venue: String(w.venue || ''),
          cash: String(w.id === active ? (current.paper?.cash ?? '') : ''),
          position: String(w.id === active ? (current.paper?.position ?? '') : ''),
          fees: String(w.id === active ? (current.paper?.fees ?? '') : ''),
        }));
        const candles = (current?.candles || [])
          .slice(-180)
          .map((c: any) => [c.open, c.high, c.low, c.close].map(Number))
          .filter((c: number[]) => c.every(Number.isFinite) && c[1] >= c[2]);
        write({
          type: 'quant_data',
          projects,
          selectedId: active,
          riskStatus: risk
            ? __i18nT('v3.bridgeFmt.5e7fb090', {
                p0: risk.total ?? 0,
                p1: risk.limit ?? __i18nT('v3.bridge.unlimited'),
              })
            : __i18nT('v3.bridge.2bbd068c'),
          walletStatus: wallet?.wallets?.length
            ? __i18nT('v3.bridgeFmt.07a42120', {
                p0: wallet.wallets.length,
                p1: wallet.wallets.filter((w: any) => w.unlocked).length,
              })
            : __i18nT('v3.bridge.976811a5'),
          candles,
          quote: current?.quote?.price == null ? '' : String(current.quote.price),
          marketStatus:
            current?.lastError ||
            (current?.quote ? __i18nT('v3.bridge.90d23db2') : __i18nT('v3.bridge.15711385')),
          venues: (capabilities?.venues || [])
            .map((v: any) => (typeof v === 'string' ? v : v.id))
            .filter(Boolean),
        });
        if (active && current) {
          const [book, hist, docs] = await Promise.all([
            call('quant:request', 'market.orderbook', { id: active }).catch(() => null),
            call('quant:request', 'history.list', { id: active }).catch(() => null),
            call('quant:request', 'research.list', { id: active }).catch(() => null),
          ]);
          write(buildQuantDetailFrame(active, current, risk, book, hist, docs, current.chat));
        }
        return;
      }
      if (msg.op === 'tools_load') {
        if (['chat', 'code', 'babe'].includes(msg.mode)) toolMode = msg.mode;
        const requestedMode = toolMode;
        const [{ defs, cats, api }, settings, mcpTools, pluginTools, permissions] =
          await Promise.all([
            loadStaticToolDefs(),
            call('getSettings').catch(() => ({})),
            call('ipc:invoke', 'mcp:listTools').catch(() => []),
            call('ipc:invoke', 'ds:listTools').catch(() => ({})),
            call('ipc:invoke', 'computer:permissions').catch(() => null),
          ]);
        if (requestedMode !== toolMode) return;
        let items, schemas;
        if (api) {
          const prevMcpTools = api.MCP_DYNAMIC_TOOLS ? api.MCP_DYNAMIC_TOOLS.slice() : null;
          const prevMcpSchemas = api.MCP_DYNAMIC_SCHEMAS ? { ...api.MCP_DYNAMIC_SCHEMAS } : null;
          const prevDsTools = api.DS_PLUGIN_TOOLS ? api.DS_PLUGIN_TOOLS.slice() : null;
          const prevDsSchemas = api.DS_PLUGIN_SCHEMAS ? { ...api.DS_PLUGIN_SCHEMAS } : null;
          try {
            api.registerMcpTools(mcpTools?.tools || []);
            api.clearDsPluginTools();
            for (const plugin of pluginTools?.plugins || [])
              api.registerDsPluginTools(
                plugin.id,
                plugin.name,
                plugin.tools || [],
                Object.fromEntries((plugin.tools || []).map((t: any) => [t.name, t.schema])),
              );
            items = api
              .filterToolDefsByConfig(api.getAllToolDefinitions(requestedMode), settings)
              .map((d: any) => ({
                name: d.name,
                desc: d.desc,
                category: d.category,
                pluginName: d.pluginName || '',
                sensitive: !!d.sensitive,
                enabled: api.isToolEnabledForSettings(d.name, settings),
                locked: !!api.isConfigGatedTool(d.name),
                compatTier: String(d.compatTier || ''),
                optimized: !!d.optimized,
              }));
            const enabledMap = Object.fromEntries(items.map((t: any) => [t.name, t.enabled]));
            schemas = api.getToolSchemas(enabledMap, requestedMode);
          } finally {
            if (prevMcpTools) {
              api.MCP_DYNAMIC_TOOLS.length = 0;
              api.MCP_DYNAMIC_TOOLS.push(...prevMcpTools);
            }
            if (prevMcpSchemas) {
              for (const k of Object.keys(api.MCP_DYNAMIC_SCHEMAS))
                delete api.MCP_DYNAMIC_SCHEMAS[k];
              Object.assign(api.MCP_DYNAMIC_SCHEMAS, prevMcpSchemas);
            }
            if (prevDsTools) {
              api.DS_PLUGIN_TOOLS.length = 0;
              api.DS_PLUGIN_TOOLS.push(...prevDsTools);
            }
            if (prevDsSchemas) {
              for (const k of Object.keys(api.DS_PLUGIN_SCHEMAS)) delete api.DS_PLUGIN_SCHEMAS[k];
              Object.assign(api.DS_PLUGIN_SCHEMAS, prevDsSchemas);
            }
          }
        } else {
          items = defs.map((d: any) => ({
            name: d.name,
            desc: d.desc,
            category: d.category,
            pluginName: d.pluginName || '',
            sensitive: !!d.sensitive,
            enabled: settings.tools?.[d.name] !== false,
            locked: false,
            compatTier: String(d.compatTier || ''),
            optimized: !!d.optimized,
          }));
        }
        lastLoadedTools = new Set(items.filter((t: any) => !t.locked).map((t: any) => t.name));
        write({
          type: 'tools_data',
          autoOptimize: !!settings?.autoOptimizeToolSelection,
          permissions: permissions
            ? {
                ready: !!permissions.ready,
                location: permissions.location,
                accessibility: permissions.accessibility,
                screen: permissions.screen,
              }
            : null,
          auth: [!!settings.toolAuthGranted?.playwright, !!settings.toolAuthGranted?.computerUse],
          toolCategories: cats,
          mcpCount: (mcpTools?.tools || []).length,
          schemaTokens: schemas ? Math.ceil(JSON.stringify(schemas).length / 4) : 0,
          optimizationSummary: settings?.autoOptimizeToolSelection
            ? __i18nT('v3.bridge.60129813')
            : '',
          items,
        });
        return;
      }
      if (msg.op === 'tools_toggle') {
        const current = await call('getSettings');
        const names = Array.isArray(msg.names) ? msg.names : [msg.name];
        const { api } = await loadStaticToolDefs();
        const allowed = new Set(
          api
            ?.getAllToolDefinitions(toolMode)
            .filter((d: any) => !api.isConfigGatedTool(d.name))
            .map((d: any) => d.name) || [],
        );
        if (lastLoadedTools) for (const name of lastLoadedTools) allowed.add(name);
        const nextTools = { ...(current?.tools || {}) };
        for (const name of names) if (allowed.has(name)) nextTools[name] = !!msg.enabled;
        await call('ipc:invoke', 'settings:set', { tools: nextTools });
        return await command({ op: 'tools_load' });
      }
      if (msg.op === 'tools_auto_optimize') {
        await call('ipc:invoke', 'settings:set', { autoOptimizeToolSelection: !!msg.enabled });
        return await command({ op: 'tools_load' });
      }
      if (msg.op === 'tools_revoke') {
        if (!['playwright', 'computerUse'].includes(msg.category))
          throw Error(__i18nT('v3.bridge.ee8ea4ba'));
        await call('ipc:invoke', 'settings:set', { toolAuthGranted: { [msg.category]: false } });
        return await command({ op: 'tools_load' });
      }
      if (msg.op === 'skills_load') {
        const res = await call('ipc:invoke', 'skills:list').catch(() => []);
        const user = Array.isArray(res?.skills) ? res.skills : Array.isArray(res) ? res : [];
        const { BUNDLED_SKILLS } = require('../data/bundled-skills');
        const names = new Set(user.map((s: any) => s.name));
        const list = [...BUNDLED_SKILLS.filter((s: any) => !names.has(s.name)), ...user];
        write({
          type: 'skills_data',
          items: list.map((s: any) => ({
            id: String(s.id || s.name || ''),
            name: String(s.name || s.id || ''),
            desc: String(s.description || s.desc || '').slice(0, 200),
            enabled: s.enabled !== false,
            bundled: !!s.bundled,
            overrides_bundled: !!(
              s.overridesBundled ||
              (s.name && BUNDLED_SKILLS.some((b: any) => b.name === s.name) && !s.bundled)
            ),
            kind: String(s.type || ''),
            scripts_count: Array.isArray(s.scripts)
              ? s.scripts.filter((file: any) =>
                  /\.(js|mjs|cjs|py|sh|bash|zsh|ps1|bat|cmd)$/i.test(
                    String(file?.name || file || ''),
                  ),
                ).length
              : Number(s.scriptsCount || 0),
          })),
        });
        return;
      }
      if (msg.op === 'skills_import') {
        const parser = await fs.readFile(rendererPath('js', 'skill-parsers.js'), 'utf8');
        const context = vm.createContext({
          getPathBasename: path.basename,
          getPathDirname: path.dirname,
          joinPath: path.join,
          window: {
            api: { listDirectory: (dir: any) => call('ipc:invoke', 'fs:listDirectory', dir) },
          },
        });
        vm.runInContext(
          parser + '\nglobalThis.skillApi = {buildStandardSkillFromMarkdown, collectSkillScripts};',
          context,
          { timeout: 1000 },
        );
        const failures = [];
        for (const file of Array.isArray(msg.paths) ? msg.paths : []) {
          try {
            const read = await call('ipc:invoke', 'fs:readFile', file);
            if (!read?.ok) throw Error(read?.error || __i18nT('v3.bridge.d9f607a2'));
            const scripts = await context.skillApi.collectSkillScripts(path.dirname(file));
            const payload = context.skillApi.buildStandardSkillFromMarkdown(
              file,
              String(read.content || '').replace(/\r\n/g, '\n'),
              scripts,
            );
            const user = await call('ipc:invoke', 'skills:list');
            const existing = (user?.skills || user || []).find((s: any) => s.sourcePath === file);
            const result = existing
              ? await call('ipc:invoke', 'skills:update', existing.id, payload)
              : await call('ipc:invoke', 'skills:create', payload);
            if (!result || result.ok === false)
              throw Error(result?.error || __i18nT('v3.bridge.a01a8d53'));
          } catch (error) {
            failures.push(`${path.basename(file)}: ${(error as Error).message}`);
          }
        }
        write({
          type: 'note',
          key,
          text: failures.length ? failures.join('；') : __i18nT('v3.bridge.b39770c2'),
        });
        return await command({ op: 'skills_load' });
      }
      if (msg.op === 'skills_delete') {
        await call('ipc:invoke', 'skills:delete', msg.id);
        return await command({ op: 'skills_load' });
      }
      if (msg.op === 'knowledge_load') {
        const seq = ++knowledgeVersion;
        const res = await call('ipc:invoke', 'knowledge:search', String(msg.query || '')).catch(
          () => [],
        );
        if (seq !== knowledgeVersion) return;
        const list = Array.isArray(res?.items)
          ? res.items
          : Array.isArray(res?.results)
            ? res.results
            : Array.isArray(res)
              ? res
              : [];
        write({
          type: 'knowledge_data',
          items: list.slice(0, 100).map((k: any) => ({
            id: String(k.id || ''),
            title: String(k.title || k.source || __i18nT('v3.bridge.8cacb5b9')).slice(0, 120),
            content: String(k.content || k.text || '').slice(0, 300),
          })),
        });
        return;
      }
      if (msg.op === 'knowledge_import') {
        const failures = [];
        for (const file of Array.isArray(msg.paths) ? msg.paths : []) {
          try {
            const result = await call(
              'ipc:invoke',
              'knowledge:importFile',
              file,
              msg.workspace || '',
            );
            if (!result?.ok) throw Error(result?.error || __i18nT('v3.bridge.a01a8d53'));
            const title = result.fileName || path.basename(file);
            await call('ipc:invoke', 'knowledge:add', { title, content: result.content });
            if (result.images?.length)
              await call('ipc:invoke', 'knowledge:add', {
                title: __i18nT('v3.bridgeFmt.993dae1c', { p0: title }),
                content: __i18nT('v3.bridgeFmt.6f0b0d9f', { p0: result.images.join(', ') }),
              });
          } catch (error) {
            failures.push(`${path.basename(file)}: ${(error as Error).message}`);
          }
        }
        write({
          type: 'note',
          key,
          text: failures.length ? failures.join('；') : __i18nT('v3.bridge.05f77d6a'),
        });
        return await command({ op: 'knowledge_load', query: msg.query || '' });
      }
      if (msg.op === 'knowledge_detail') {
        const data = await call('ipc:invoke', 'knowledge:search', '');
        const item = (data?.items || data?.results || data || []).find((k: any) => k.id === msg.id);
        if (!item) throw Error(__i18nT('v3.bridge.e21cf7fe'));
        write({
          type: 'knowledge_detail',
          id: item.id,
          title: item.title,
          text: String(item.content || '').slice(0, 262144),
        });
        return;
      }
      if (msg.op === 'knowledge_add') {
        await call('ipc:invoke', 'knowledge:add', {
          title: String(msg.title || __i18nT('v3.note.defaultTitle')),
          content: String(msg.content || ''),
        });
        return await command({ op: 'knowledge_load', query: msg.query || '' });
      }
      if (msg.op === 'knowledge_delete') {
        await call('ipc:invoke', 'knowledge:delete', msg.id);
        return await command({ op: 'knowledge_load', query: msg.query || '' });
      }
      if (msg.op === 'memory_load') {
        const seq = ++memoryVersion;
        const [manual, auto] = await Promise.all([
          call('ipc:invoke', 'memory:search', String(msg.query || '')).catch(() => []),
          call('ipc:invoke', 'automatic-memory:list', String(msg.query || '')).catch(() => []),
        ]);
        if (seq !== memoryVersion) return;
        const norm = (r: any): any[] =>
          Array.isArray(r?.items)
            ? r.items
            : Array.isArray(r?.results)
              ? r.results
              : Array.isArray(r)
                ? r
                : [];
        write({
          type: 'memory_data',
          revision: Number(auto?.revision || 0),
          manual: norm(manual)
            .slice(0, 100)
            .map((m: any) => ({
              id: String(m.id || ''),
              content: String(m.content || m.text || '').slice(0, 262144),
              truncated: String(m.content || m.text || '').length > 262144,
              tags: Array.isArray(m.tags) ? m.tags.join(', ') : '',
            })),
          auto: norm(auto)
            .slice(0, 100)
            .map((m: any) => ({
              id: String(m.id || ''),
              content: String(m.content || m.text || '').slice(0, 600),
              kind: String(m.category || m.kind || __i18nT('v3.cat.memory')),
            })),
        });
        return;
      }
      if (msg.op === 'memory_add') {
        await call('ipc:invoke', 'memory:add', {
          content: String(msg.content || ''),
          tags: Array.isArray(msg.tags) ? msg.tags : [],
        });
        write({ type: 'record_saved', id: String(msg.id || '') });
        return await command({ op: 'memory_load', query: msg.query || '' });
      }
      if (msg.op === 'memory_delete') {
        if (msg.auto) {
          const result = await call('ipc:invoke', 'automatic-memory:remove', {
            id: msg.id,
            revision: msg.revision,
          });
          if (!result?.ok)
            throw Error(
              result?.conflict ? __i18nT('v3.bridge.18bd2a83') : __i18nT('v3.bridge.72250c59'),
            );
        } else await call('ipc:invoke', 'memory:delete', msg.id);
        return await command({ op: 'memory_load', query: msg.query || '' });
      }
      if (msg.op === 'memory_edit') {
        const data = {
          content: String(msg.content || ''),
          tags: Array.isArray(msg.tags) ? msg.tags : [],
        };
        if (msg.auto) {
          const result = await call('ipc:invoke', 'automatic-memory:edit', {
            id: msg.id,
            content: data.content,
            revision: msg.revision,
          });
          if (!result?.ok)
            throw Error(
              result?.conflict ? __i18nT('v3.bridge.18bd2a83') : __i18nT('ui.mcp.saveFailed'),
            );
        } else await call('ipc:invoke', 'memory:update', { id: msg.id, data });
        write({ type: 'note', key, text: __i18nT('v3.bridge.a2c61c30') });
        write({ type: 'record_saved', id: String(msg.id || '') });
        return await command({ op: 'memory_load', query: msg.query || '' });
      }
      if (msg.op === 'automation_load') {
        const [res, settings] = await Promise.all([
          call('ipc:invoke', 'automation:list').catch(() => []),
          call('getSettings').catch(() => ({})),
        ]);
        const srv = settings?.automation || null;
        const list = Array.isArray(res?.tasks)
          ? res.tasks
          : Array.isArray(res?.items)
            ? res.items
            : Array.isArray(res)
              ? res
              : [];
        write({
          type: 'automation_data',
          server: srv
            ? {
                running: !!srv.enabled,
                state: srv.enabled ? 'running' : 'stopped',
                port: Number(srv.serverPort || 0),
                url: srv.serverPort ? `http://127.0.0.1:${srv.serverPort}` : '',
                insecure: !!srv.allowNoToken,
                token_count: Array.isArray(srv.tokens) ? srv.tokens.length : 0,
              }
            : undefined,
          items: list.map((a: any) => ({
            id: String(a.id || ''),
            name: String(a.name || a.title || __i18nT('v3.bridge.2db3fa49')),
            trigger: String(a.trigger?.type || a.schedule || ''),
            triggerSummary: formatTriggerSummary(a.trigger),
            deliveryMode: String(a.deliveryMode || a.target || 'new'),
            enabled: a.enabled !== false,
            lastRun: String(a.lastRunAt || ''),
            runCount: Number(a.runCount || 0),
            lastError: String(a.lastError || ''),
          })),
        });
        return;
      }
      if (msg.op === 'automation_toggle') {
        await call('ipc:invoke', 'automation:setEnabled', msg.id, !!msg.enabled);
        return await command({ op: 'automation_load' });
      }
      if (msg.op === 'automation_run') {
        await call('ipc:invoke', 'automation:run', msg.id);
        write({ type: 'note', key, text: __i18nT('v3.bridge.6239745c') });
        return;
      }
      if (msg.op === 'automation_delete') {
        await call('ipc:invoke', 'automation:delete', msg.id);
        return await command({ op: 'automation_load' });
      }
      if (msg.op === 'todo_load') {
        const revision = ++todoRevision;
        const current = await call('getTodos');
        if (revision === todoRevision) showTodos(current);
        return;
      }
      if (
        ['todo_add', 'todo_update', 'todo_toggle', 'todo_delete', 'todo_clear_done'].includes(
          msg.op,
        )
      ) {
        const id = Number(msg.id);
        const text = String(msg.text || '');
        const mutate = (args: Record<string, any>) => call('ipc:invoke', 'todo:mutate', args);
        const revision = ++todoRevision;
        let res: any;
        if (msg.op === 'todo_clear_done') {
          const before = await call('getTodos');
          const selected = new Set((msg.ids || []).map(Number));
          const operations = (Array.isArray(before) ? before : before?.items || [])
            .filter((item: any) => item.done && selected.has(item.id))
            .map((item: any) => ({ action: 'remove', id: item.id }));
          for (let i = 0; i < operations.length; i += 200) {
            res = await mutate({ operations: operations.slice(i, i + 200) });
            if (res?.ok === false) break;
          }
        } else if (msg.op === 'todo_add') res = await mutate({ action: 'add', text });
        else if (msg.op === 'todo_update') res = await mutate({ action: 'update', id, text });
        else if (msg.op === 'todo_toggle') res = await call('toggleTodo', id);
        else res = await mutate({ action: 'remove', id });
        if (revision === todoRevision) {
          if (Array.isArray(res?.items)) showTodos(res);
          else await command({ op: 'todo_load' });
        }
        if (res?.ok === false)
          throw new Error(
            res.error ||
              res.results?.find((r: any) => !r.ok)?.error ||
              __i18nT('v3.bridge.223fb3c8'),
          );
        return;
      }
      if (msg.op === 'terminal_load') {
        const res = await call('ipc:invoke', 'terminal:list').catch(() => ({ terminals: [] }));
        const list = Array.isArray(res?.terminals) ? res.terminals : Array.isArray(res) ? res : [];
        write({
          type: 'terminal_data',
          items: list.map((t: any) => ({
            id: String(t.id ?? ''),
            title: String(t.lastCommand || __i18nT('v3.bridge.beb0c9a1') + t.id),
            cwd: String(t.cwd || ''),
            shell: String(t.shellName || ''),
          })),
        });
        return;
      }
      if (msg.op === 'terminal_make') {
        const res = await call('ipc:invoke', 'terminal:make', String(msg.cwd || ''), {
          sessionKey: key || undefined,
        });
        if (!res?.ok) throw new Error(res?.error || __i18nT('v3.bridge.4b9a34ca'));
        const id = String(res.terminalId ?? '');
        write({ type: 'terminal_created', id, cwd: String(res.cwd || '') });
        await command({ op: 'terminal_load' });
        if (id) await command({ op: 'terminal_history', id });
        return;
      }
      if (msg.op === 'terminal_history') {
        const id = Number(msg.id);
        const res = await call('ipc:invoke', 'terminal:getHistory', id).catch(() => null);
        if (res?.ok) {
          write({
            type: 'terminal_history',
            id: String(id),
            history: String(res.history || ''),
            endOffset: Number(res.endOffset || 0),
          });
        }
        return;
      }
      if (msg.op === 'terminal_write') {
        const id = Number(msg.id);
        if (id > 0) await call('ipc:invoke', 'terminal:write', id, String(msg.data ?? ''));
        return;
      }
      if (msg.op === 'terminal_resize') {
        const id = Number(msg.id);
        if (id > 0) {
          await call(
            'ipc:invoke',
            'terminal:resize',
            id,
            Math.max(10, Math.floor(Number(msg.cols || 80))),
            Math.max(4, Math.floor(Number(msg.rows || 24))),
          ).catch(() => {});
        }
        return;
      }
      if (msg.op === 'terminal_run') {
        const res = await call(
          'ipc:invoke',
          'terminal:run',
          Number(msg.id),
          String(msg.command || ''),
        ).catch((e: any) => ({ output: e.message }));
        return await command({
          op: 'terminal_load',
          output: String(res?.output ?? res?.stdout ?? '').slice(-4000),
        });
      }
      if (msg.op === 'terminal_kill') {
        await call('ipc:invoke', 'terminal:kill', Number(msg.id));
        return await command({ op: 'terminal_load' });
      }
      if (msg.op === 'session_models') {
        return await sessionModels();
      }
      if (msg.op === 'downloads_load') {
        if (msg.start) await call('ipc:invoke', 'aria2:start').catch(() => {});
        const st = await call('ipc:invoke', 'aria2:status').catch(() => ({
          ready: false,
          port: 0,
        }));
        const res = st?.ready
          ? await call('ipc:invoke', 'aria2:list-all').catch(() => ({}))
          : { active: [], waiting: [], stopped: [] };
        const flat = [
          ...(Array.isArray(res?.active) ? res.active : []),
          ...(Array.isArray(res?.waiting) ? res.waiting : []),
          ...(Array.isArray(res?.stopped) ? res.stopped : []),
        ];
        const globalSpeed = (Array.isArray(res?.active) ? res.active : []).reduce(
          (acc: number, d: any) => acc + (parseInt(d?.downloadSpeed || '0', 10) || 0),
          0,
        );
        const normDl = (d: any) => {
          const total = parseInt(d?.totalLength || '0', 10) || 0;
          const completed = parseInt(d?.completedLength || '0', 10) || 0;
          const speed = parseInt(d?.downloadSpeed || '0', 10) || 0;
          const f0 = d?.files?.[0];
          const rawName = f0?.path
            ? String(f0.path).split(/[\\/]/).pop()
            : String(f0?.uris?.[0]?.uri || d?.name || __i18nT('v3.bridge.1ed8c078'))
                .split('/')
                .pop();
          return {
            id: String(d?.gid || d?.id || ''),
            name: rawName || __i18nT('v3.bridge.1ed8c078'),
            status: String(d?.status || ''),
            progress: total > 0 ? Math.min(100, Math.round((completed / total) * 100)) : 0,
            completed,
            total,
            speed,
            error: String(d?.errorMessage || ''),
          };
        };
        write({
          type: 'downloads_data',
          aria2Ready: !!st?.ready,
          aria2Port: Number(st?.port || 0),
          globalSpeed,
          items: flat.map(normDl),
        });
        return;
      }
      if (msg.op === 'downloads_add') {
        const url = String(msg.url || '').trim();
        if (!url) throw new Error(__i18nT('v3.bridge.547529c0'));
        await call('ipc:invoke', 'aria2:start');
        const opts: Record<string, any> = {};
        if (msg.filename) opts.out = String(msg.filename).trim();
        if (msg.dir) opts.dir = String(msg.dir).trim();
        const res = await call('ipc:invoke', 'aria2:add-uri', url, opts);
        if (res?.ok === false) throw new Error(res.error || __i18nT('v3.bridge.57f7a933'));
        return await command({ op: 'downloads_load', start: false });
      }
      if (msg.op === 'downloads_action') {
        const act = String(msg.action || '');
        const gid = String(msg.id || '');
        if (act === 'pause' && gid) await call('ipc:invoke', 'aria2:pause', gid);
        else if (act === 'resume' && gid) await call('ipc:invoke', 'aria2:unpause', gid);
        else if (act === 'cancel' && gid) await call('ipc:invoke', 'aria2:cancel', gid);
        else if (act === 'remove' && gid) await call('ipc:invoke', 'aria2:remove-result', gid);
        else if (act === 'clear_done') {
          const all = await call('ipc:invoke', 'aria2:list-all').catch(() => ({ stopped: [] }));
          for (const d of all?.stopped || []) {
            if (d?.gid)
              await call('ipc:invoke', 'aria2:remove-result', String(d.gid)).catch(() => {});
          }
        }
        return await command({ op: 'downloads_load', start: false });
      }
      if (['msg_manager_load', 'msg_manager_preview', 'msg_manager_apply'].includes(msg.op)) {
        const current = key;
        if (!current || (msg.key && msg.key !== current))
          throw new Error(__i18nT('ui.messageEdit.stale'));
        const revision = msg.revision;
        const send = (type: string, body: Record<string, any>) => {
          if (current === key) write({ type, key: current, revision, ...body });
        };
        const load = async () => {
          const data = await call('getView', current, {
            includeDisplay: false,
            includeWorking: false,
            includeAgentDetails: false,
          });
          if (!data?.session) throw new Error(__i18nT('ui.messageEdit.stale'));
          const items = (data.messages || []).filter(editableMessage).map((m: any) => {
            const content =
              m.role === 'user'
                ? userPresentation(m).content
                : (m.metadata?.displayContent ?? m.content);
            return {
              id: String(m.metadata.messageId),
              role: m.role,
              content:
                (Array.isArray(content)
                  ? content
                      .filter((part: any) => part?.type === 'text')
                      .map((part: any) => part.text)
                      .join('\n')
                  : String(content || '')
                ).slice(0, 400) || __i18nT('ui.messageEdit.emptyMessage'),
              excluded: m.metadata.contextExcluded === true,
            };
          });
          return { items, busy: !!data.session.busy };
        };
        if (msg.op === 'msg_manager_load') {
          send('msg_manager_data', await load());
          return;
        }
        let ids = Array.isArray(msg.ids) ? msg.ids.map(String) : [];
        if (!ids.length) throw new Error(__i18nT('ui.messageEdit.empty'));
        const scope = msg.scope || 'both';
        if (msg.op === 'msg_manager_preview') {
          if (msg.fromHere) {
            // Include calls without a visible bubble. Freeze exactly this set at confirmation.
            const { items } = await load();
            const start = items.findIndex((m: any) => m.id === ids[0]);
            if (start < 0) throw new Error(__i18nT('ui.messageEdit.stale'));
            ids = items.slice(start).map((m: any) => m.id);
          }
          const plan = await call('getMessageEditPlan', current, ids, scope);
          const text = __i18nT('v3.bridgeFmt.737660eb', {
            p0: plan.selectedCount,
            p1: plan.affectedCount,
            p2: plan.rawContextCount,
            p3: plan.preservedPrefixCount,
          });
          send('msg_manager_preview', {
            ids,
            text,
            warning: plan.retainedInSummary ? __i18nT('ui.messageEdit.summary') : '',
          });
          return;
        }
        const res = await call('editMessages', current, ids, scope);
        if (!res?.ok) throw new Error(res?.error || __i18nT('ui.messageEdit.failed'));
        if (current === key) {
          liveTools.delete(current);
          await view(undefined, res.view);
          send('msg_manager_saved', {});
        }
        return;
      }
      if (msg.op === 'settings_load') {
        const { nativeFields } = require('./settings.cjs');
        const version = ++settingsVersion;
        const [catalog, settings, loc, images, vm, caps] = await Promise.all([
          call('settings:catalog'),
          call('getSettings'),
          call('ipc:invoke', 'runtime:getLocation').catch(() => ({ location: 'host' })),
          call('ipc:invoke', 'image:providers').catch(() => null),
          call('ipc:invoke', 'vm:variants').catch(() => null),
          call('backend:capabilities').catch(() => null),
        ]);
        if (version !== settingsVersion) return;
        setLanguage(settings.language);
        keyboard.configure(settings.ime);
        settingChoices = {
          'runtime.backendEngine': [
            { value: 'node', label: __i18nT('backend.engine.node') },
            {
              value: 'rust',
              label: __i18nT('backend.engine.rust') + (caps?.availableEngines?.rust ? '' : ' [!]'),
            },
          ],
        };
        imageProviders = images?.providers || [];
        if (imageProviders.length) {
          settingChoices['imageGen.provider'] = imageProviders.map((p) => ({
            value: p.id,
            label: p.label,
          }));
          const preset = imageProviders.find((p) => p.id === settings.imageGen?.provider);
          if (preset?.sizes?.length)
            settingChoices['imageGen.imageSize'] = [
              ...new Set([settings.imageGen?.imageSize, ...preset.sizes].filter(Boolean)),
            ].map((value) => ({ value, label: value }));
        }
        if (vm?.variants?.length)
          settingChoices['runtime.vm.variant'] = vm.variants.map((v: any) => ({
            value: v.id,
            label: v.label + (v.installed ? __i18nT('v3.bridge.17e8b600') : ''),
          }));
        const cards = require('../shared/settings-overview')(
          settings,
          require('../shared/token-policy'),
          ['en', 'de'].includes(settings.language) ? settings.language : 'zh-CN',
          translate,
        );
        const summaries = new Map<any, any>(
          cards.map(([id, , , value]: any[]): [any, any] => [
            id,
            id === 'theme' || id === 'runtime' ? translate(value) : value,
          ]),
        );
        write({
          type: 'settings_data',
          categories: (catalog?.categories || [])
            .filter((c: any) => c.id !== 'general')
            .map((c: any) => ({
              id: String(c.id || ''),
              label: String(c.labels?.[getLanguage()] || c.label || c.id || ''),
              help: translate('ui.settingsHelp.' + c.id, c.help || ''),
              keywords: translate('ui.settingsKeywords.' + c.id, c.keywords || ''),
              summary: summaries.get(c.id) || '',
            })),
          fields: nativeFields(catalog, settings, settingChoices),
          location: String(loc?.location || 'host'),
          ...appearance(settings),
          accent: String(settings?.theme?.accentColor || '#4f8cff'),
          remoteUrl: extra.remoteStatus?.()?.url || '',
        });
        return;
      }
      if (msg.op === 'about_load') {
        let pkgVersion = '';
        try {
          pkgVersion = String(require('../../package.json').version || '');
        } catch {}
        const [{ defs }, codeossVer] = await Promise.all([
          loadStaticToolDefs(),
          call('ipc:invoke', 'codeoss:version').catch(() => null),
        ]);
        const cv =
          typeof codeossVer === 'string'
            ? codeossVer
            : codeossVer?.version || codeossVer?.tag || '';
        write({
          type: 'about_data',
          version: pkgVersion,
          builtinsCount: defs.length,
          codeossVersion: String(cv || ''),
        });
        return;
      }
      if (msg.op === 'terminal_shell_check' || msg.op === 'terminal_shell_pick') {
        const location = msg.location === 'vm' ? 'vm' : 'host';
        try {
          await settingsQueue;
          if (msg.op === 'terminal_shell_pick') {
            const selected = await call('ipc:invoke', 'terminal:pickShell', location);
            if (selected?.canceled) return;
            if (!selected?.ok || !selected.file)
              throw Error(selected?.error || __i18nT('v3.bridge.a8f85525'));
            await command({
              op: 'settings_set',
              path: location === 'vm' ? 'terminal.vm.customShellPath' : 'terminal.customShellPath',
              value: selected.file,
            });
            return;
          }
          const result = await call('ipc:invoke', 'terminal:shellInfo', location);
          if (!result?.ok) throw Error(result?.error || __i18nT('v3.bridge.20da6713'));
          const args = result.args?.length ? ' ' + JSON.stringify(result.args) : '';
          write({ type: 'terminal_shell', location, text: result.file + args });
        } catch (err) {
          write({
            type: 'terminal_shell',
            location,
            error: translate(String((err as Error).message || err)),
          });
        }
        return;
      }
      if (msg.op === 'splash_reset_css') {
        try {
          await call('ipc:invoke', 'app:reset-custom-css');
          write({ type: 'splash_css_reset', ok: true });
        } catch {
          write({ type: 'splash_css_reset', ok: false });
        }
        return;
      }
      if (msg.op === 'splash_emergency_host') {
        await call('ipc:invoke', 'vm:emergencyHostMode').catch(() => {});
        write({ type: 'splash_boot', ready: true, vmMode: false });
        return;
      }
      if (msg.op === 'quit') {
        await settingsQueue.catch(() => {});
        if (
          typeof msg.closeToTray === 'string' &&
          ['ask', 'always', 'never'].includes(msg.closeToTray)
        ) {
          await call('ipc:invoke', 'settings:set', { closeToTray: msg.closeToTray }).catch(
            () => {},
          );
        }
        if (msg.shutdownOwner === true && extra.shared) {
          await call('backend:shutdown').catch(() => {});
        }
        if (typeof extra.onQuit === 'function') extra.onQuit(!!msg.force);
        return;
      }
      if (msg.op === 'settings_set') {
        const { settingValue, routeSpecialSave } = require('./settings.cjs');
        const save = settingsQueue.then(async () => {
          const [settings, catalog] = await Promise.all([
            call('getSettings'),
            call('settings:catalog'),
          ]);
          const patch = {};
          const value = settingValue(catalog, settings, msg.path, msg.value, settingChoices);
          setNested(patch, msg.path, value);
          const result = await routeSpecialSave(
            call,
            msg.path,
            value,
            patch,
            settings,
            imageProviders,
          );
          if (result?.ok === false) {
            if (msg.path === 'runtime.backendEngine' && result.code === 'RESOURCE_BUSY') {
              write({
                type: 'backend_switch_busy',
                target: String(value || ''),
                busyCount: Number(result.busyCount || 1),
              });
              await command({ op: 'settings_load' });
              return;
            }
            throw Error(result.error || __i18nT('v3.bridge.8878363b'));
          }
          if (msg.path === 'language') setLanguage(value);
          if (msg.path.startsWith('fonts.') || msg.path === 'language') {
            // Apply immediately, without waiting for the rest of the settings panel.
            const latest = await call('getSettings');
            write({ type: 'fonts_changed', ...appearance(latest) });
          }
          if (
            msg.path === 'theme.frontend' &&
            (value === 'v1' || value === 'v2') &&
            typeof extra.onSwitchFrontend === 'function'
          ) {
            extra.onSwitchFrontend(value);
          }
          if (msg.editor) write({ type: 'record_saved', id: msg.path });
          write({ type: 'note', key, text: __i18nT('v3.bridge.cb84a961') });
          await command({ op: 'settings_load' });
          if (msg.path === 'closeToTray' || msg.path === 'trayEnabled') {
            const latest = await call('getSettings').catch(() => null);
            if (latest) {
              write({
                type: 'tray_prefs',
                trayEnabled: latest.trayEnabled !== false,
                closeToTray: String(latest.closeToTray || 'ask'),
              });
            }
          }
          if (msg.path.startsWith('babe.')) await command({ op: 'babe_load' });
          if (msg.path.startsWith('terminal.') && msg.path !== 'terminal.abortStrategy') {
            write({
              type: 'terminal_shell',
              location: msg.path.startsWith('terminal.vm.') ? 'vm' : 'host',
              text: translate(__i18nT('v3.bridge.c492ef47')),
            });
          }
          const category = /^(llm\.|toolExposure\.)/.test(msg.path)
            ? 'context'
            : /^(budget\.|imageGen\.dailyMaxImages|decision\.dailyMaxCalls)/.test(msg.path)
              ? 'budget'
              : '';
          if (category && sectionVersions.has(category))
            await command({ op: 'settings_section', category });
        });
        settingsQueue = save.catch(() => {});
        return await save;
      }
      if (msg.op === 'form_request') {
        const { sectionForm } = require('./settings.cjs');
        let current: Record<string, any> = {};
        if (msg.category === 'knowledge' && msg.action === 'edit') {
          const data = await call('ipc:invoke', 'knowledge:search', '').catch(() => []);
          current =
            (data?.items || data?.results || data || []).find((k: any) => k.id === msg.target) ||
            {};
        } else if (msg.category === 'theme' && msg.action === 'custom-css') {
          const st = await call('getSettings').catch(() => ({}));
          current = st.theme || {};
        }
        const form = sectionForm(
          String(msg.category || ''),
          String(msg.action || ''),
          String(msg.target || ''),
          current,
        );
        if (form) write({ type: 'form_open', form });
        return;
      }
      if (msg.op === 'form_cancel') {
        enrollment = undefined;
        return;
      }
      if (msg.op === 'form_submit') {
        const { handleSectionFormSubmit } = require('./settings.cjs');
        try {
          let res: any;
          if (msg.action === 'totp-setup') {
            if (
              !enrollment ||
              enrollment.category !== msg.category ||
              Date.now() >= enrollment.until
            )
              throw Error(__i18nT('v3.bridge.1e81b84e'));
            const { TOTP, Secret } = require('otpauth');
            const token = String(msg.values?.code || '').trim();
            const { secret } = enrollment;
            const authenticator = new TOTP({ secret: Secret.fromBase32(secret) });
            if (!/^\d{6}$/.test(token) || authenticator.validate({ token, window: 1 }) === null)
              throw Error(__i18nT('v3.bridge.e92f6722'));
            if (msg.category === 'email')
              res = await call('ipc:invoke', 'email:saveTOTPSecret', secret);
            else {
              res = await call('ipc:invoke', 'settings:set', {
                webControl: { totpSecret: secret },
              });
              if (res?.ok !== false) res = await call('ipc:invoke', 'webControl:reconfigure');
            }
            if (res?.ok !== false) enrollment = undefined;
          } else {
            res = await handleSectionFormSubmit(
              call,
              String(msg.category || ''),
              String(msg.action || ''),
              String(msg.target || ''),
              msg.values || {},
              {
                language: getLanguage(),
                remote: !!extra.remoteStatus?.().connected,
              },
            );
          }
          if (res?.ok === false) throw Error(res.error || __i18nT('v3.bridge.d05232f1'));
          write({ type: 'form_result', close: true, status: __i18nT('ui.settingsSearch.saved') });
          if (res?.message) write({ type: 'note', key, text: String(res.message) });
          if (msg.category === 'knowledge') await command({ op: 'knowledge_load', query: '' });
          else if (msg.category === 'code') {
            write({
              type: 'code_mutation',
              key,
              action: msg.action,
              path: msg.target,
              root: res.dir,
              file: res.file,
            });
            await command({
              op: 'code_tree',
              path: res.dir || codeWorkspace,
              expand: res.dir !== codeWorkspace,
            });
            if (msg.action === 'new-file') await command({ op: 'code_read', path: res.file });
          } else if (msg.category === 'llm') {
            await command({ op: 'settings_load' });
            await models();
          }
          if (msg.category && !['knowledge', 'code', 'theme', 'onboarding'].includes(msg.category))
            await command({ op: 'settings_section', category: msg.category });
        } catch (err) {
          write({ type: 'form_result', error: String((err as Error).message || err) });
        }
        return;
      }
      if (msg.op === 'settings_section' || msg.op === 'settings_section_action') {
        const { sectionData, sectionAction, handleRichSectionAction } = require('./settings.cjs');
        const category = String(msg.category || '');
        const version = (sectionVersions.get(category) || 0) + 1;
        sectionVersions.set(category, version);
        const current = () => sectionVersions.get(category) === version;
        const opts: Record<string, any> = { ...sectionOptions.get(category) };
        if (msg.tab != null) opts.tab = String(msg.tab);
        if (msg.query != null) {
          opts.query = String(msg.query);
          opts.offset = 0;
        }
        const action = msg.op === 'settings_section_action' ? msg.action : '';
        const filter =
          category === 'logs' &&
          (
            { 'log-file': 'file', 'log-level': 'level', 'log-search': 'query' } as Record<
              string,
              string
            >
          )[action];
        const pagination = category === 'history-management' && action === 'history-page';
        if (filter) opts[filter] = String(msg.target || '');
        if (pagination) opts.offset = Math.max(0, Number(msg.target) || 0);
        sectionOptions.set(category, opts);
        let failure = '',
          actionError = '',
          snapshot: any,
          checkResult: any;
        try {
          if (['ai', 'user', 'babe'].includes(category)) {
            if (category === 'babe') await command({ op: 'babe_load' });
            await avatars.load();
            return;
          }
          if (
            action &&
            !filter &&
            !pagination &&
            action !== 'refresh' &&
            action !== 'budget-refresh'
          ) {
            try {
              let result: any = await handleRichSectionAction(
                call,
                category,
                action,
                msg.target,
                msg.selectedIds || [],
                {
                  ...opts,
                  desktop: extra.desktop,
                  language: getLanguage(),
                  remote: !!extra.remoteStatus?.().connected,
                },
              );
              if (result === null) result = await sectionAction(call, category, action, msg.target);
              if (result?.__openForm) {
                if (!current()) return;
                if (action === 'totp-setup') {
                  enrollment = {
                    category,
                    secret: result.__openForm.fields[0].value,
                    until: Date.now() + 300_000,
                  };
                }
                write({ type: 'form_open', form: result.__openForm });
                return;
              }
              if (result?.__checkResult) checkResult = result.__checkResult;
              if (result?.ok === false)
                actionError = String(result.error || __i18nT('panel.superAgent.error'));
              if (category === 'app-data') snapshot = result?.snapshot;
              if (
                result?.message ||
                ['email-test', 'llm-test', 'playwright-test', 'sandbox-probe'].includes(action)
              )
                write({
                  type: 'note',
                  key,
                  text: String(result?.message || __i18nT('v3.bridge.94b6e63d')),
                });
              if (category === 'llm' && result?.ok !== false) {
                await command({ op: 'settings_load' });
                await models();
              }
            } catch (err) {
              actionError = String((err as Error).message || err);
            }
          }
          const section = await sectionData(call, category, opts, {
            desktop: extra.desktop,
            panelsState,
            snapshot,
            checkResult,
            language: getLanguage(),
            translate,
            remote: !!extra.remoteStatus?.().connected,
            override: contextModel?.key === key ? contextModel.override : undefined,
          });
          if (actionError) {
            section.error = section.error || actionError;
            if (current()) write({ type: 'note', key, text: actionError });
          }
          if (current()) write({ type: 'rich_section', section });
        } catch (error) {
          failure = String((error as Error).message || error);
          if (current())
            write({
              type: 'rich_section',
              section: { category, title: __i18nT('v3.bridge.f6b7a41e'), error: failure, rows: [] },
            });
        } finally {
          if (current())
            write({
              type: 'settings_section_data',
              category,
              error: failure || actionError,
              items: [],
            });
        }
        return;
      }
      if (msg.op === 'settings_assistant_open') {
        if (!assistantKey) {
          const id = 'settings:' + randomUUID();
          assistantKey = id;
          try {
            await call('createSession', { key: id, mode: 'chat', profile: 'settings-assistant' });
          } catch (error) {
            if (assistantKey === id) assistantKey = '';
            throw error;
          }
          if (assistantKey !== id) {
            await call('close', id).catch(() => {});
            return;
          }
        }
        return await assistantView();
      }
      if (msg.op === 'settings_assistant_close') {
        const id = assistantKey;
        assistantKey = '';
        clearTimeout(assistantTimer);
        if (id) await call('close', id).catch(() => {});
        return;
      }
      if (msg.op === 'settings_assistant_send' || msg.op === 'settings_assistant_stop') {
        if (!assistantKey) throw Error(__i18nT('v3.bridge.6f17347b'));
        const id = assistantKey;
        const result =
          msg.op === 'settings_assistant_stop'
            ? await call('stop', id)
            : await call('sendMessage', id, String(msg.text || ''));
        if (result?.ok === false) throw Error(result.error || __i18nT('v3.bridge.f38bfeba'));
        if (assistantKey === id) await assistantView();
        return;
      }
      if (msg.op === 'set_workspace') {
        const current = msg.key || key;
        if (current && current === key && msg.path) {
          const result = await call('setWorkspace', current, String(msg.path), { local: true });
          if (!result?.ok) throw new Error(result?.error || __i18nT('ui.workspace.unavailable'));
          if (key !== current) return;
          if (mode === 'code') {
            codeWorkspace = result.workspacePath || String(msg.path);
            await sidebar();
            if (key === current)
              await command({
                op: 'code_tree',
                key: current,
                path: codeWorkspace,
                resetRoot: true,
              });
          }
          if (key === current) await view();
        }
        return;
      }
      if (msg.op === 'open_workspace') {
        let target = String(msg.path || '').trim();
        if (!target && key) {
          const current = await call('getView', key, { metadataOnly: true }).catch(() => null);
          target = current?.session?.codeWorkspacePath || current?.session?.workspacePath || '';
          if (!target && mode !== 'code') {
            const prep = await call('prepareWorkspace', key, null, { create: true }).catch(
              () => null,
            );
            target = prep?.workspacePath || prep?.hostPath || '';
            if (target) await view();
          }
        }
        if (!target && mode === 'code') target = codeWorkspace || '';
        const res = await call('ipc:invoke', 'workspace:openInExplorer', target || undefined);
        if (res?.ok === false) throw new Error(res.error || __i18nT('v3.bridge.36986b8c'));
        return;
      }
      if (msg.op === 'open_surface') {
        write({
          type: 'open_surface',
          page: String(msg.page || ''),
          query: String(msg.query || ''),
          url: String(msg.url || ''),
        });
        return;
      }
      if (msg.op === 'remote_connect' && typeof extra.connectRemote === 'function') {
        const info = await extra.connectRemote({
          url: String(msg.url || ''),
          password: String(msg.password || ''),
          code: String(msg.code || ''),
        });
        write({ type: 'connection', online: true, shared: false, remote: info.url });
        await select('', false, false);
        return;
      }
      if (msg.op === 'tool_detail') {
        const reqId = String(msg.id || '');
        let detailText = '';
        const lt = [...(liveTools.get(key)?.values() || [])].find(
          (t) => String(t?.id || '') === reqId,
        );
        if (lt) {
          detailText = formatToolDetail(lt.name, lt.args, lt.status, lt.result);
        } else if (key) {
          const v = await call('getView', key, {
            includeDisplay: false,
            includeWorking: false,
          }).catch(() => null);
          const calls = new Map<string, { name: any; args: any }>();
          for (const m of v?.messages || []) {
            for (const t of m.tool_calls || []) {
              if (t.id)
                calls.set(String(t.id), {
                  name: t.function?.name || t.name,
                  args: t.function?.arguments ?? t.args,
                });
            }
            if (
              m.role === 'tool' &&
              String(m.tool_call_id || m.metadata?.messageId || '') === reqId
            ) {
              const callMeta = calls.get(String(m.tool_call_id || ''));
              const toolName = String(m.name || callMeta?.name || __i18nT('v3.nav.tools'));
              const rawText = Array.isArray(m.content)
                ? m.content
                    .filter((p: any) => p.type === 'text')
                    .map((p: any) => p.text)
                    .join('\n')
                : String(m.content ?? '');
              let toolStatus = 'done';
              try {
                const parsed = JSON.parse(rawText);
                if (parsed?.ok === false || (parsed?.error && !parsed?.ok)) toolStatus = 'error';
              } catch {}
              detailText =
                callMeta?.args !== undefined
                  ? formatToolDetail(toolName, callMeta.args, toolStatus, rawText)
                  : rawText.slice(0, 262144);
              break;
            }
          }
        }
        write({ type: 'tool_detail_data', key, id: reqId, text: detailText });
        return;
      }
      if (msg.op === 'backend_switch') {
        const target = String(msg.engine || 'node');
        write({
          type: 'note',
          key: '',
          text: __i18nT('backend.engine.switching', { engine: target.toUpperCase() }),
        });
        const res = await call('backend:switchEngine', {
          engine: target,
          force: Boolean(msg.force),
        });
        if (res?.ok === false) {
          if (res.code === 'RESOURCE_BUSY') {
            write({
              type: 'backend_switch_busy',
              target,
              busyCount: Number(res.busyCount || 1),
            });
            return;
          }
          write({
            type: 'error',
            key: '',
            text: String(res.error || __i18nT('backend.engine.busyPrompt')),
          });
        }
        return;
      }
      if (msg.op === 'remote_disconnect' && typeof extra.disconnectRemote === 'function') {
        extra.disconnectRemote();
        write({ type: 'connection', online: true, shared: !!extra.shared, remote: '' });
        await select('', false, false);
        return;
      }
      if (await handleQuantOp(msg.op, msg, { call, write })) return;
      if (
        await handlePanelsOp(msg.op, msg, {
          call,
          write,
          panelsState,
          getKey: () => key,
          getMode: () => mode,
          getWorkspace: () => codeWorkspace,
          emitView: view,
          reloadBabe: () => command({ op: 'babe_load' }),
        })
      )
        return;
      if (msg.op === 'memory_clear_auto')
        return await command({ op: 'memory_load', query: msg.query || '' });

      if (!key || key !== msg.key) throw new Error(__i18nT('v3.bridge.61a48bb7'));
      const target = key;
      let answer;
      switch (msg.op) {
        case 'send': {
          const paths = Array.isArray(msg.files) ? msg.files : msg.file ? [msg.file] : [];
          const files = [];
          for (const file of paths) files.push(...(await fileAttachment(file, call, extra.upload)));
          if (mode === 'code' && typeof msg.editorContext === 'string') {
            await call('configureSession', target, { editorContext: msg.editorContext });
          }
          answer = await call('sendMessage', target, msg.text, files, { background: true });
          break;
        }
        case 'approval':
          answer = await call('setSessionApproval', target, msg.policy);
          break;
        case 'model':
          answer = await call('selectSessionModel', target, msg.id);
          break;
        case 'minimal':
          if (mode === 'babe') throw Error(__i18nT('v3.ui.3ca253c7'));
          answer = await call('setMinimalMode', target, msg.enabled === true);
          break;
        case 'effort':
          answer = await call('setSessionReasoning', target, msg.effort || null);
          break;
        case 'tarot_draw':
          await call('ipc:invoke', 'tarot:draw', { sessionKey: target });
          answer = { ok: true };
          break;
        case 'stop':
          answer = await call('stop', target);
          break;
        case 'compact': {
          const compact = await call('agentAction', target, 'compactNow', [msg.text]);
          answer = compact.result;
          write({
            type: 'note',
            key: target,
            text: answer?.queued
              ? __i18nT('ui.compaction.queued')
              : answer?.message || __i18nT('v3.bridge.cd6980f3'),
          });
          break;
        }
        case 'undo': {
          answer = await call('undo', target);
          if (answer?.ok)
            write({ type: 'draft', key: target, text: answer.text || answer.message || '' });
          break;
        }
        case 'answer': {
          const p = (await call('getView', target, { metadataOnly: true })).pendingInteraction;
          if (!p || p.id !== msg.id || p.scope === 'quant-questionnaire')
            throw new Error(__i18nT('v3.bridge.1f72d69d'));
          const response =
            p.kind === 'questions'
              ? { answers: String(msg.text || '').split('\n') }
              : p.kind === 'approval'
                ? msg.allow === true
                : msg.allow === true
                  ? 'allow-once'
                  : 'deny';
          answer = await call('respond', target, response, p.id);
          break;
        }
        default:
          throw new Error(__i18nT('agent.toolReturn.unknown_action'));
      }
      if (answer?.ok === false)
        throw new Error(answer.error || answer.message || __i18nT('v3.bridge.223fb3c8'));
      if (msg.op === 'send') write({ type: 'accepted', key: target });
      if (target === key) await view();
      if (msg.op === 'model') {
        await models();
        await command({ op: 'session_models' });
      } else if (msg.op === 'effort') {
        await command({ op: 'session_models' });
      }
    } catch (e) {
      if (msg.op?.startsWith('msg_manager_')) {
        write({
          type: 'msg_manager_error',
          revision: msg.revision,
          key: msg.key || key,
          text: String((e as Error | undefined)?.message || e).slice(0, 600),
        });
        return;
      }
      if (msg.op === 'send')
        write({
          type: 'rejected',
          key: msg.key,
          text: msg.text,
          file: msg.file,
          ...(Array.isArray(msg.files) ? { files: msg.files } : {}),
        });
      error(e);
    }
  }
  return { event, command, select, sidebar, view, created, dispose: keyboard.shutdown };
}

async function main() {
  const out = process.stdout.write.bind(process.stdout);
  process.stdout.write = process.stderr.write.bind(process.stderr);
  const write = (value: Record<string, any>) => out(JSON.stringify(value) + '\n');
  // Capture CLI arg before localOwner/bootNodeRuntime rewrites process.argv.
  const arg2 = process.argv[2] || '';
  const initialKey = /^v3:[a-f0-9-]{36}$/.test(arg2) ? arg2 : '';
  const { createAppPaths, candidateUserDataDirs } = require('../tui/electron-shim');
  const dir = createAppPaths().userData;
  const dirs = process.env.CIBYP_USER_DATA ? [] : candidateUserDataDirs();
  const { readBackend } = require('../main/core/backend-discovery');
  const hasOwner = [dir, ...dirs].some((d) => d && readBackend(d));
  if (!hasOwner && arg2 === '--index' && (await home(dir, write).catch(() => false))) return;

  const { localOwner, remoteClient } = require('./owner.cjs');
  const { createCodeWorkspace } = require('./code-workspace.cjs');
  const code = createCodeWorkspace();
  let remote: any = null;
  let bridge: ReturnType<typeof makeBridge> | undefined;
  let switchingUntil = 0;
  const panelsState = createPanelsState();
  const publish = (channel: string, payload: any) => {
    if (channel === 'agent:session-event') {
      if (
        payload.type === 'session-closed' ||
        (payload.type === 'status' && payload.status === 'interrupted')
      )
        cancelGames(panelsState, payload.key);
      bridge?.event(payload);
    }
    if (channel === 'backend:shutting-down') {
      if (payload?.reason === 'engine-switch' || Date.now() < switchingUntil) return;
      write({ type: 'backend_shutdown' });
    }
    if (channel === 'tray:state') {
      write({ type: 'tray_prefs', ownerTray: Boolean(payload?.managed) });
    }
    if (
      channel === 'vm:state' ||
      channel === 'vm:progress' ||
      channel === 'vm:serial' ||
      channel === 'vm:boot-begin' ||
      channel === 'vm:boot-ready' ||
      channel === 'vm:boot-failed' ||
      channel === 'vm:error'
    ) {
      write({ type: 'splash_vm', channel, data: payload });
    }
    if (channel === 'settings:changed') write({ type: 'settings_dirty' });
    if (channel === 'resources:components:progress' || channel === 'runtime-components:progress') {
      const compId = String(payload?.componentId || payload?.id || '');
      const phase = String(payload?.phase || '');
      if (compId) {
        if (phase === 'done' || phase === 'error') {
          panelsState.componentProgress?.delete(compId);
        } else {
          if (!panelsState.componentProgress) panelsState.componentProgress = new Map();
          panelsState.componentProgress.set(compId, payload);
        }
      }
      const now = Date.now();
      const terminal = phase === 'done' || phase === 'error';
      if (terminal || now - (panelsState.lastResourcesRefresh || 0) >= 250) {
        panelsState.lastResourcesRefresh = now;
        void bridge?.command({ op: 'settings_section', category: 'resources' });
      }
      if (compId === 'ui-fonts' && phase === 'done') write({ type: 'fonts_changed' });
    }
    if (channel === 'skills:changed') void bridge?.command({ op: 'skills_load' });
    if (channel === 'automation:changed') void bridge?.command({ op: 'automation_load' });
    if (channel === 'babe-relationship:changed') void bridge?.command({ op: 'babe_load' });
    if (
      channel === 'terminal:data' ||
      channel === 'terminal:created' ||
      channel === 'terminal:exit'
    )
      bridge?.event({ type: channel, ...payload });
    if (channel === 'backend:connection') bridge?.event({ type: 'connection', ...payload });
    if (channel === 'backend:switching') {
      switchingUntil = Date.now() + 25000;
      const target = String(payload?.to || '').toLowerCase();
      write({
        type: 'note',
        key: '',
        text: __i18nT('backend.engine.switching', {
          engine: target ? target.toUpperCase() : 'NEW',
        }),
      });
      if (owner?.backend && target === 'rust') {
        // In-process Node owner exits ~120ms after spawning Rust owner; delay 60ms so spawn completes first.
        setTimeout(() => {
          try {
            write({ type: 'backend_switch_reconnect', engine: 'rust' });
          } catch {}
        }, 60);
      }
    }
    if (channel === 'backend:reconnected') {
      if (payload?.pid) write({ type: 'connection', online: true, ownerPid: payload.pid });
      if (payload?.backendEngine || payload?.features) {
        write({
          type: 'backend_capabilities',
          engine: payload.backendEngine || 'node',
          availableEngines: payload.availableEngines || { node: true, rust: false },
          features: payload.features || {},
        });
        if (payload.backendEngine === 'rust' && payload.availableEngines?.rust) {
          // Hand off to direct Rust --v3-bridge so zero node.exe processes remain.
          write({ type: 'backend_switch_reconnect', engine: 'rust' });
          return;
        }
      }
      bridge?.event({ type: 'reconnected' });
    }
    if (channel === 'window:toolCall') {
      // A game invitation stays pending until its actual user decision.
      Promise.resolve()
        .then(() => handleDesktopToolCall(payload, write, panelsState))
        .catch((error) => ({ ok: false, error: error.message }))
        .then((result) =>
          payload?.id === undefined
            ? undefined
            : owner.desktop?.request?.('window:toolHost', 'result', payload.id, result),
        )
        .catch(() => {});
    }
    if (channel === 'cas:state') require('./cas.cjs').publishCas(panelsState, write, payload);
    if (channel === 'ds:approvalRequest') {
      write({
        type: 'ds_approval',
        id: String(payload?.id || ''),
        title: String(payload?.title || payload?.pluginName || __i18nT('v3.ui.22ee7468')),
        text: String(payload?.detail || payload?.message || ''),
        permissions: Array.isArray(payload?.permissions)
          ? payload.permissions.join(', ')
          : String(payload?.permissions || ''),
      });
    }
    if (channel === 'updates:state') write({ type: 'updates_state', ...payload });
    if (channel === 'todo:state') bridge?.event({ type: 'todo', items: payload?.items });
    if (channel === 'usage:changed') void bridge?.command({ op: 'chat_meta_load' });
    if (channel === 'mcp:servers-changed' || channel === 'plugins:changed') {
      void bridge?.command({ op: 'tools_load' });
    }
    if (channel === 'automatic-memory:changed')
      void bridge?.command({ op: 'memory_load', query: '' });
    if (
      [
        'vm:state',
        'privacyTor:state',
        'remoteTor:state',
        'claude:changed',
        'chatgpt:changed',
      ].includes(channel)
    ) {
      write({ type: 'settings_dirty' });
    }
  };
  const native = async (op: string, payload: any) => {
    if (op === 'notify' && payload?.title) {
      write({
        type: 'notification',
        title: String(payload.title).slice(0, 63),
        text: String(payload.body || '').slice(0, 255),
      });
      return { ok: true };
    }
    if (op === 'surface' && payload?.command === 'open' && payload?.page) {
      write({
        type: 'open_surface',
        page: payload.page,
        query: payload.query || '',
        url: '',
      });
      return { ok: true };
    }
    if (op === 'path' && typeof payload === 'string' && payload) {
      try {
        const res = await require('../main/services/open-directory').openDirectory(payload);
        return res?.ok === false ? res.error || __i18nT('v3.bridge.6651d083') : '';
      } catch (e) {
        return (e as Error).message || __i18nT('v3.bridge.6651d083');
      }
    }
    return { ok: true, canceled: true, filePaths: [] };
  };
  const owner = await localOwner(publish, native);
  const call = (method: string, ...args: any[]) => (remote || owner).call(method, ...args);

  let shuttingDown = false;
  let bootPollTimer: ReturnType<typeof setInterval> | null = null;
  const shutdown = (force = false) => {
    if (shuttingDown) return;
    shuttingDown = true;
    clearInterval(bootPollTimer as NodeJS.Timeout | undefined);
    bootPollTimer = null;
    cancelGames(panelsState);
    bridge?.dispose();
    code.close();
    remote?.close();
    const ownsBackend = !!owner.backend;
    owner.close({ force });
    if (!ownsBackend) {
      process.exit(0);
      return;
    }
    if (force) {
      const fallback = setTimeout(() => process.exit(0), 3000);
      fallback.unref?.();
    }
  };

  bridge = makeBridge(call, write, initialKey, {
    imeProfile: dir,
    shared: !!owner.client,
    desktop: owner.desktop,
    panelsState,
    onQuit: (force: boolean) => shutdown(force),
    onSwitchFrontend: (frontend: string) => {
      write({
        type: 'note',
        key: '',
        text: __i18nT('v3.bridgeFmt.3403aae1', { p0: frontend.toUpperCase() }),
      });
      void (async () => {
        const resources = process.env.CIBYP_PACKAGED_RESOURCES || undefined;
        // When V3 hosts an in-process embedded Node owner, spawn a detached replacement
        // Node backend waiting on our PID before exiting so the launched Electron V1/V2
        // window has a clean surviving backend owner.
        if (owner?.backend) {
          try {
            require('../main/core/backend-engine').spawnEngineProcess('node', {
              userData: dir,
              waitPid: process.pid,
              resources: resources || '',
            });
          } catch {
            /* best effort; Electron --frontend-only also calls ensureBackend if needed */
          }
        }
        await require('../main/core/app-launcher').launchFrontend(frontend, {
          userData: dir,
          resources,
        });
        write({ type: 'frontend_switched', frontend });
        if (owner?.backend) {
          setTimeout(() => {
            try {
              owner.close({ force: true });
            } catch {}
          }, 150);
        }
      })().catch((err: any) =>
        write({ type: 'error', text: err.message || __i18nT('v3.bridge.9afe8a62') }),
      );
    },
    upload: (name: string, bytes: any) =>
      require('./desktop.cjs').saveUpload(remote || owner, name, bytes),
    remoteStatus: () => ({ connected: !!remote, url: remote?.client.url || '' }),
    openCodeOSS: async (workspace: string) => {
      const res = await code.open(remote || owner, workspace);
      if (res?.ok === false)
        return { ok: false, error: res.error || __i18nT('v3.bridge.58fe4ce0') };
      const url = String(res?.webUrl || res?.url || '').trim();
      if (!url)
        return {
          ok: false,
          error: res?.error || __i18nT('v3.bridge.aea339d3'),
        };
      return { ok: true, url };
    },
    connectRemote: async (opts: { url: string; password: string; code?: string }) => {
      const next = await remoteClient(opts, publish);
      code.reset();
      remote?.close();
      remote = next;
      return { url: opts.url };
    },
    disconnectRemote: () => {
      code.reset();
      remote?.close();
      remote = null;
    },
  });

  write({ type: 'connection', online: true, shared: !!owner.client, ownerPid: owner.pid });
  Promise.resolve(owner.desktop?.request?.('window:toolHost', 'ready')).catch(() => {});
  const bootMetadata = Promise.all([
    call('getSettings').catch(() => ({})),
    call('ipc:invoke', 'agent:get-pending-session').catch(() => null),
    call('snapshot', { metadataOnly: true }).catch(() => null),
    call('boot:state').catch(() => ({ ready: true })),
    call('ipc:invoke', 'runtime:getLocation').catch(() => ({ location: 'host' })),
  ])
    .then(async ([settings, pending, snap, bootState, loc]: any[]) => {
      if (snap?.backendEngine || snap?.features) {
        write({
          type: 'backend_capabilities',
          engine: snap.backendEngine || 'node',
          availableEngines: snap.availableEngines || { node: true, rust: false },
          features: snap.features || {},
        });
      }
      const vmMode = loc?.location === 'vm';
      const vmStatus = vmMode ? await call('ipc:invoke', 'vm:status').catch(() => null) : null;
      const bootReady = bootState?.ready !== false;
      write({
        type: 'splash_boot',
        ready: bootReady,
        vmMode,
        status: vmStatus || null,
      });
      if (!bootReady && !shuttingDown) {
        bootPollTimer = setInterval(() => {
          if (shuttingDown) {
            clearInterval(bootPollTimer as NodeJS.Timeout | undefined);
            bootPollTimer = null;
            return;
          }
          call('boot:state')
            .then((next: any) => {
              if (next?.ready !== false) {
                clearInterval(bootPollTimer as NodeJS.Timeout | undefined);
                bootPollTimer = null;
                write({ type: 'splash_boot', ready: true, vmMode });
              }
            })
            .catch(() => {});
        }, 400);
        bootPollTimer.unref?.();
      }
      write({
        type: 'tray_prefs',
        trayEnabled: settings?.trayEnabled !== false,
        closeToTray: String(settings?.closeToTray || 'ask'),
        ownerTray: Boolean(snap?.trayManaged),
      });
      write({
        type: 'onboarding_status',
        completed: settings?.onboardingCompleted !== false,
        provider: String(settings?.llm?.provider || 'openai-compat'),
      });
      const items = Array.isArray(pending?.items)
        ? pending.items
        : Array.isArray(pending)
          ? pending
          : pending?.id
            ? [pending]
            : [];
      if (items.length) {
        write({
          type: 'pending_recovery',
          items: items.slice(0, 8).map((p: any) => ({
            id: String(p.id || ''),
            title: String(p.title || __i18nT('v3.bridge.3c101790')),
            mode: String(p.mode || 'chat'),
            updated_at: String(p.updatedAt || ''),
          })),
        });
      }
    })
    .catch(() => {});
  await bridge.command({ op: 'new' });
  void bootMetadata;
  const input = require('node:readline').createInterface({
    input: process.stdin,
    crlfDelay: Infinity,
  });
  let quitPromise: Promise<any> | null = null;
  input.on('close', () => {
    if (quitPromise) {
      void quitPromise.finally(() => shutdown(true));
    } else {
      shutdown(false);
    }
  });
  input.on('line', (line: string) => {
    try {
      const msg = JSON.parse(line);
      if (msg?.op === 'quit') {
        quitPromise = Promise.resolve(bridge.command(msg)).catch(() => {});
        return;
      }
      void bridge.command(msg);
    } catch (e) {
      write({ type: 'error', text: (e as Error).message });
    }
  });
}

if (require.main === module)
  main().catch((e) => {
    process.stderr.write(String(e.stack || e));
    process.exitCode = 1;
    process.stdin.destroy();
  });

module.exports = { makeBridge, rows, home };
