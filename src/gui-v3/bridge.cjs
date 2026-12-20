/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
// Presentation bridge for the 100% pure-Rust native GUI V3.
// Carries compact JSONL presentation values only; never loads Electron.
const { randomUUID } = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const vm = require('node:vm');
const { presentation } = require('../shared/reasoning');
const { sessionStats } = require('./session-stats.cjs');
const { nativeFields, settingValue, routeSpecialSave, sectionAction, sectionData, sectionForm, handleSectionFormSubmit, handleRichSectionAction } = require('./settings.cjs');
const { createPanelsState, handlePanelsOp, handleDesktopToolCall, formatTriggerSummary } = require('./panels-bridge.cjs');
const { buildQuantDetailFrame, handleQuantOp } = require('./quant-bridge.cjs');

function rows(view) {
  const result = [];
  const calls = new Map();
  for (const m of view.messages || []) {
    if (m.metadata?.kind === 'context-update') continue;
    for (const t of m.tool_calls || []) if (t.id) calls.set(t.id, t.function?.name || t.name);
    const role = m.role;
    const content = m.metadata?.displayContent ?? m.content;
    let text = Array.isArray(content)
      ? content
          .filter((p) => p.type === 'text')
          .map((p) => p.text)
          .join('\n')
      : String(content ?? '');
    const files = m.metadata?.attachments || m.attachments || [];
    const localImage = file => typeof file === 'string' && path.isAbsolute(file)
      && !/^[\\/]{2}/.test(file) && /\.(png|jpe?g|gif|webp|bmp|svg)$/i.test(file);
    const images = files.filter(f => f.isImage).map(f => f.hostPath || f.path).filter(localImage);
    let detail = role === 'tool' ? text : '';
    if (role === 'tool' && (m.name || calls.get(m.tool_call_id)) === 'generateImage') {
      try {
        const generated = JSON.parse(text);
        if (generated.ok && localImage(generated.path)) {
          images.push(generated.path);
          text = path.basename(generated.path);
          // Do not transfer an embedded data URL on every stream update.
          detail = generated.path;
        }
      } catch { /* Keep the original error response. */ }
    }
    if (role === 'tool')
      text = (m.name || '工具') + '   ' + text.replace(/\s+/g, ' ').slice(0, 180);
    if (m.metadata?.attachments?.length)
      text += '\n' + m.metadata.attachments.map((a) => '↳ ' + a.name).join('\n');
    const reasoning = role === 'assistant' && presentation(m).reasoning;
    let time = '';
    const ts = m.timestamp || m.createdAt || m.metadata?.timestamp;
    if (ts) {
      const d = new Date(ts);
      if (!Number.isNaN(d.getTime())) {
        time = String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
      }
    }
    if (text.trim() || reasoning || images.length)
      result.push({ role, text, ...(images.length ? { images } : {}), ...(detail && detail !== text ? {detail: detail.slice(0, 262144)} : {}), ...(reasoning ? { reasoning } : {}), ...(time ? { time } : {}) });
  }
  if (view.unadmittedInput?.text) result.push({ role: 'user', text: view.unadmittedInput.text });
  for (const msg of view.pendingHotMessages || []) result.push({ role: 'user', text: msg.text });
  const stream = view.activeStream;
  if (stream && (stream.content || stream.reasoning) && !stream.finalized)
    result.push({ role: 'stream', text: stream.content || '', reasoning: stream.reasoning || '' });
  return result;
}

async function fileAttachment(file, call, upload) {
  if (!file) return [];
  const stat = await fs.stat(file);
  if (!stat.isFile()) throw new Error('请选择有效文件');
  if (stat.size > 100 * 1024 * 1024) throw new Error('文件大小不能超过 100 MiB');
  const name = path.basename(file);
  const ext = path.extname(name).toLowerCase();
  const mime = {'.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.gif':'image/gif','.webp':'image/webp','.bmp':'image/bmp','.svg':'image/svg+xml'}[ext] || '';
  const attachment = { name, path: file, size: stat.size, type: mime, isImage: !!mime };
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
    if (!saved?.ok || !saved.path) throw Error(saved?.error || '附件导入失败');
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
  throw new Error('请选择不超过 256 KB 的文本文件，或先连接本地服务上传大文件');
}

function modelMenu(llm = {}, key) {
  const items = (llm.pool || [])
    .filter((e) => e?.enabled !== false && e?.model && e?.id)
    .map((e) => ({ id: e.id, title: e.label || e.model }));
  return { type: 'models', key, model: llm.model || '', items };
}

let managedFontDir;
function appearance(settings = {}) {
  const theme = settings.theme || {};
  const fonts = settings.fonts || {};
  const latin = [fonts.en, fonts.de].find(name => ['Inter', 'Source Sans 3', 'Noto Sans'].includes(name));
  return {
    themeMode: String(theme.mode || 'system'), dark: theme.mode === 'dark',
    contentWidth: Number(theme.contentWidth || 1280), density: String(theme.density || 'compact'),
    focusOutlines: theme.focusOutlines !== false, bgColor: String(theme.backgroundColor || '#f7f8fa'),
    accentColor: String(theme.accentColor || '#3d4148'),
    fontFace: ['Noto Sans SC', 'LXGW WenKai', 'Noto Serif SC'].includes(fonts.zh) ? fonts.zh : 'Microsoft YaHei',
    latinFont: latin || 'Segoe UI',
    fontDir: managedFontDir ??= path.join(require('../tui/electron-shim').createAppPaths().userData, 'components', 'ui-fonts'),
    animations: settings.animations !== false, modalAnimations: settings.modalAnimations !== false,
    trayEnabled: settings.trayEnabled !== false, closeToTray: String(settings.closeToTray || 'ask'),
  };
}

function setNested(obj, dotPath, value) {
  const parts = String(dotPath || '')
    .split('.')
    .filter(Boolean);
  if (!parts.length || parts.some((p) => ['__proto__', 'constructor', 'prototype'].includes(p)))
    throw new Error('Invalid setting path');
  let cur = obj;
  for (let i = 0; i < parts.length - 1; i++) {
    const k = parts[i];
    if (!cur[k] || typeof cur[k] !== 'object' || Array.isArray(cur[k])) cur[k] = {};
    cur = cur[k];
  }
  cur[parts[parts.length - 1]] = value;
  return obj;
}

let cachedToolDefs = null;
async function loadStaticToolDefs() {
  if (cachedToolDefs) return cachedToolDefs;
  try {
    const file = path.resolve(__dirname, '../renderer/js/tools-def.js');
    const source = await fs.readFile(file, 'utf8');
    const sandbox = { console: { warn() {}, error() {}, log() {} } };
    vm.createContext(sandbox);
    vm.runInContext(
      source +
        '\nglobalThis.__defs = typeof TOOL_DEFINITIONS !== "undefined" ? TOOL_DEFINITIONS : [];\nglobalThis.__cats = typeof CATEGORY_META !== "undefined" ? CATEGORY_META : {}; globalThis.__toolApi = {getAllToolDefinitions, filterToolDefsByConfig, isToolEnabledForSettings, isConfigGatedTool, registerMcpTools, registerDsPluginTools, clearDsPluginTools};',
      sandbox,
      { timeout: 1500 },
    );
    cachedToolDefs = {
      api: sandbox.__toolApi,
      defs: Array.isArray(sandbox.__defs)
        ? sandbox.__defs.map((t) => ({
            name: String(t.name || ''),
            desc: String(t.desc || ''),
            category: String(t.category || '其他'),
            sensitive: !!t.sensitive,
          }))
        : [],
      cats:
        sandbox.__cats && typeof sandbox.__cats === 'object'
          ? Object.fromEntries(
              Object.entries(sandbox.__cats).map(([k, v]) => [k, String(v?.desc || '')]),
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
async function home(dir, send) {
  const { setLanguage, write } = require('./i18n.cjs').createLocale(send);
  async function read(name) {
    try {
      return JSON.parse(await fs.readFile(path.join(dir, 'data', name), 'utf8'));
    } catch (e) {
      if (e.code === 'ENOENT') return null;
      throw e;
    }
  }
  const index = await read('history-index.json');
  if (!index || index.version !== 3) {
    const files = await fs.readdir(path.join(dir, 'data', 'history')).catch(() => []);
    if (files.some((file) => file.endsWith('.json'))) return false;
  }
  const key = 'v3:' + randomUUID();
  const settings = await read('settings.json');
  setLanguage(settings?.language);
  const items = Object.values(index?.entries || {})
    .filter((h) => h?.id)
    .sort((a, b) =>
      String(b.updatedAt || b.createdAt || '').localeCompare(
        String(a.updatedAt || a.createdAt || ''),
      ),
    )
    .map((h) => ({ id: h.id, title: h.title || '未命名对话' }));
  write({ type: 'view', key, title: '新对话' });
  write({ type: 'sidebar', items });
  write({ ...modelMenu(settings?.llm, key), ...appearance(settings || {}) });
  write({ type: 'parked' });
  return true;
}

function makeBridge(call, send, initialKey = '', extra = {}) {
  const { setLanguage, write } = require('./i18n.cjs').createLocale(send);
  let key = '',
    mode = 'chat',
    selected = 0,
    timer,
    version = 0,
    menuVersion = 0,
    loading = false;
  let toolMode = 'chat';
  let knowledgeVersion = 0, memoryVersion = 0;
  let codeWorkspace = '';
  let historyVersion = 0;
  let quantVersion = 0;
  let selectedQuant = '';
  let superVersion = 0;
  let selectedSuper = '';
  let settingsVersion = 0;
  let settingChoices = {};
  let imageProviders = [];
  const sectionVersions = new Map();
  const sectionOptions = new Map();
  let enrollment;
  let settingsQueue = Promise.resolve();
  let assistantKey = '';
  let assistantTimer;
  let assistantVersion = 0;
  async function assistantView() {
    const id = assistantKey;
    const seq = ++assistantVersion;
    if (!id) return;
    const data = await call('getView', id, { includeDisplay: false, includeWorking: false });
    if (id !== assistantKey || seq !== assistantVersion) return;
    write({ type: 'settings_assistant_data', busy: !!data.session?.busy, items: rows(data) });
  }
  const panelsState = extra.panelsState || createPanelsState();
  const known = new Map(),
    created = new Set();

  async function sidebar() {
    const seq = ++menuVersion;
    const sessions = await call('listSessions');
    const history = await call('listHistory', mode, mode === 'code' ? codeWorkspace : undefined);
    if (seq !== menuVersion) return;
    const items = [],
      opened = new Set();
    known.clear();
    for (const s of (sessions || [])
      .filter((s) => s.mode === mode && (!s.profile || s.profile === 'default'))
      .reverse()) {
      known.set(s.key, s);
      if (s.conversationId) opened.add(s.conversationId);
      if (!s.title && !s.conversationId && !s.busy && !created.has(s.key)) continue;
      items.push({
        id: s.key,
        title: s.title || (s.temporary ? '临时会话' : mode === 'babe' ? 'Babe 对话' : '新对话'),
        live: true,
        busy: !!s.busy,
        temp: !!s.temporary,
      });
    }
    for (const h of history || [])
      if (h.id && !opened.has(h.id)) items.push({ id: h.id, title: h.title || '未命名对话' });
    write({ type: 'sidebar', mode, items });
  }

  async function view() {
    const current = key,
      seq = ++version;
    if (!current) return;
    const data = await call('getView', current, { includeDisplay: false, includeWorking: false });
    if (seq !== version || current !== key) return;
    if (!data?.session) throw new Error('会话已关闭，请新建对话');
    const s = data.session,
      pending = data.pendingInteraction;
    const prompt = pending
      ? { id: pending.id, kind: pending.kind, detail: JSON.stringify(pending.payload, null, 2) }
      : null;
    const compact = data.stats?.compaction;
    const stats = sessionStats(s, data.stats);
    write({
      type: 'view',
      key,
      mode: s.mode || mode,
      title: s.title || (s.temporary ? '临时会话' : '新对话'),
      temp: !!s.temporary,
      busy: !!s.busy,
      model: s.model || '',
      workspace: s.codeWorkspacePath || s.workspacePath || '',
      effort: data.llmOverride?.reasoningEffort || s.reasoningEffort || '',
      tarot: s.tarotCard?.name || '',
      contextUsed: stats.used + stats.reserve,
      contextMax: stats.max,
      stats,
      messages: rows(data),
      prompt,
      info: compact?.phase === 'running' ? '正在压缩上下文…' : s.lastError || '',
    });
  }

  async function models() {
    const revision = settingsVersion;
    const current = key,
      settings = (await call('getSettings')) || {};
    const { llm = {} } = settings;
    if (current === key) {
      if (revision === settingsVersion) setLanguage(settings.language);
      write({
        ...modelMenu(llm, key),
        aiName: String(settings?.aiPersona?.name || 'Partner'),
        runtime: settings?.runtime?.location === 'vm' ? 'VM' : '本机',
        ...appearance(settings),
        codeWorkspace: String(settings?.codeMode?.lastWorkspace || ''),
      });
    }
  }

  const error = (e) => write({ type: 'error', text: String(e?.message || e).slice(0, 600) });

  async function select(id = '', live = false, temp = false, workspace = '') {
    const turn = ++selected;
    loading = true;
    try {
      if (live && !known.has(id)) throw new Error('会话已失效');
      if (mode === 'code') {
        if (workspace) codeWorkspace = workspace;
        else if (live) codeWorkspace = known.get(id)?.workspacePath || codeWorkspace;
        if (!codeWorkspace) codeWorkspace = (await call('getSettings'))?.codeMode?.lastWorkspace || '';
      }
      let next = id;
      if (!live) {
        next = initialKey || 'v3:' + randomUUID();
        initialKey = '';
        await call('createSession', { key: next, mode, temporary: temp, ephemeral: temp, ...(mode === 'code' ? { workspacePath: codeWorkspace, codeWorkspacePath: codeWorkspace } : {}) });
        created.add(next);
        if (id) {
          const loaded = await call('openHistory', next, id);
          if (!loaded?.ok) {
            await call('close', next);
            created.delete(next);
            throw new Error(loaded?.error || '无法打开会话');
          }
        }
      }
      if (turn !== selected) return;
      key = next;
      Promise.resolve(extra.desktop?.request?.('window:toolHost', 'attach', key)).catch(() => {});
      await view();
      await sidebar();
      models().catch(error);
    } finally {
      if (turn === selected) loading = false;
    }
  }

  function event(e) {
    if (assistantKey && e.key === assistantKey) {
      if (e.type === 'agent-message' && e.messageType === 'settings-navigate') {
        write({ type: 'settings_assistant_target', category: String(e.data?.category || e.data?.tab || ''), text: String(e.data?.label || '') });
      }
      clearTimeout(assistantTimer);
      assistantTimer = setTimeout(() => assistantView().catch(() => {}), 100);
      return;
    }
    if (e.type === 'connection') {
      write({ type: 'connection', online: e.connected });
      if (!e.connected) return;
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
    if (e.type === 'settingsChanged') models().catch(error);
    if (timer) return;
    timer = setTimeout(() => {
      timer = null;
      if (loading) return;
      Promise.all([view(), sidebar()]).catch(error);
    }, 90);
  }

  async function command(msg) {
    try {
      if (msg.op === 'session_stats') {
        const id = String(msg.id || '');
        if (!known.has(id) && id !== key) return;
        const stats = await call('getStats', id).catch(() => null);
        const session = known.get(id);
        if (stats && session) write({ type: 'session_stats', key: id, stats: sessionStats(session, stats) });
        return;
      }
      if (msg.op === 'new') return await select('', false, !!msg.temp);
      if (msg.op === 'open') return await select(msg.id, !!msg.live);
      if (msg.op === 'history_open') {
        mode = ['chat','code','babe'].includes(msg.mode) ? msg.mode : 'chat';
        if (mode === 'code') codeWorkspace = String(msg.workspace || codeWorkspace || (await call('getSettings'))?.codeMode?.lastWorkspace || '');
        const sessions = await call('listSessions');
        const existing = (sessions || []).find(s => s.mode === mode && s.conversationId === msg.id && (!s.profile || s.profile === 'default') && (mode !== 'code' || s.workspacePath === codeWorkspace));
        if (existing) { known.set(existing.key, existing); return await select(existing.key, true); }
        return await select(msg.id, false, false, codeWorkspace);
      }
      if (msg.op === 'switch_mode') {
        const nextMode = ['chat', 'code', 'babe'].includes(msg.mode) ? msg.mode : 'chat';
        mode = nextMode;
        const sessions = (await call('listSessions')) || [];
        const existing = sessions.find(
          (s) => s.mode === mode && (!s.profile || s.profile === 'default'),
        );
        if (existing) {
          known.set(existing.key, existing);
          await select(existing.key, true, false);
        } else {
          await select('', false, false);
        }
        return;
      }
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
        const result = await call('deleteHistory', msg.mode || mode, msg.id, msg.workspace || codeWorkspace);
        if (result === false || result?.ok === false) throw Error(result?.error || '删除历史失败');
        await sidebar();
        write({ type: 'history_dirty' });
        return;
      }
      if (msg.op === 'history_rename' || msg.op === 'history_topics') {
        const result = msg.op === 'history_topics' ? await call('ipc:invoke', 'history:setTopics', msg.id, msg.topics) : await call('renameHistory', msg.mode || mode, msg.id, msg.title, msg.workspace || codeWorkspace);
        if (result === false || result?.ok === false) throw Error(result?.error || '保存历史失败');
        await sidebar(); write({ type: 'history_dirty' }); return;
      }
      if (msg.op === 'history_load') {
        const seq = ++historyVersion;
        const targetMode = ['chat', 'code', 'babe'].includes(msg.mode) ? msg.mode : mode;
        const workspace = targetMode === 'code' ? String(msg.workspace || codeWorkspace || (await call('getSettings'))?.codeMode?.lastWorkspace || '') : '';
        const query = String(msg.query || '').trim();
        const field = msg.field === 'content' ? 'content' : 'title';
        const page = Math.max(0, Number(msg.page || 0));
        const limit = 40;
        let list;
        let total = 0;
        let hasMore = false;
        const snippets = {};
        if (query) {
          const result = await call('ipc:invoke', 'history:search', { mode: targetMode, field, query, workspacePath: workspace, taggedOnly: msg.view === 'topics', offset: page * limit, limit });
          if (result?.ok === false) throw Error(result.error || '历史搜索失败');
          list = result?.results || [];
          total = Number(result?.total ?? list.length);
          hasMore = list.length >= limit || (page + 1) * limit < total;
          for (const item of list) {
            if (item.id && item.snippet) snippets[String(item.id)] = String(item.snippet).slice(0, 140);
          }
        } else {
          const all = (await call('listHistory', targetMode, workspace)) || [];
          total = all.length;
          list = all.slice(page * limit, (page + 1) * limit);
          hasMore = (page + 1) * limit < total;
        }
        if (seq !== historyVersion) return;
        write({
          type: 'history_data',
          mode: targetMode,
          total,
          hasMore,
          snippets,
          items: list.map((h) => ({
            id: String(h.id || ''),
            title: String(h.title || '未命名对话'),
            updatedAt: String(h.updatedAt || h.createdAt || ''),
            count: Number(h.messageCount || 0),
            topics: Array.isArray(h.topics) ? h.topics : [],
            workspace: h.workspacePath || workspace,
          })),
        });
        return;
      }
      if (msg.op === 'babe_load') {
        const settings = await call('getSettings').catch(() => ({}));
        const rel = await call('ipc:invoke', 'babe-relationship:get').catch(() => null);
        write({
          type: 'babe_data',
          name: String(settings?.babe?.name || 'Babe'),
          persona: String(settings?.babe?.personality || ''),
          stage: String(rel?.stageLabel || rel?.stage || '初识'),
          mood: String(rel?.mood || '平静自在'),
          affection: Number(rel?.metrics?.affection ?? 30),
          trust: Number(rel?.metrics?.trust ?? 20),
          familiarity: Number(rel?.metrics?.familiarity ?? 15),
          revision: Number(rel?.revision ?? 0),
          daysTogether: Number(rel?.daysTogether ?? 1),
          nextStageHint: String(rel?.nextStageHint || ''),
          milestones: Array.isArray(rel?.milestones) ? rel.milestones : [],
          memories: Array.isArray(rel?.memories)
            ? rel.memories.slice(0, 30).map((m) => ({
                id: String(m.id || ''),
                kind: String(m.kind || 'shared'),
                content: String(m.content || ''),
                created_at: String(m.createdAt || ''),
              }))
            : [],
        });
        return;
      }
      if (msg.op === 'code_tree') {
        const dir = String(msg.path || '');
        const res = dir
          ? await call('ipc:invoke', 'fs:listDirectory', dir)
          : await call('ipc:invoke', 'workspace:getFileTree', msg.depth || 2).catch(() => null);
        const entries = Array.isArray(res?.entries)
          ? res.entries
          : Array.isArray(res?.items)
            ? res.items
            : Array.isArray(res)
              ? res
              : [];
        write({
          type: 'code_tree',
          root: String(res?.path || res?.root || dir || ''),
          entries: entries.slice(0, 200).map((e) => ({
            name: String(e.name || path.basename(e.path || '')),
            path: String(e.path || ''),
            isDir: !!(e.isDir || e.isDirectory || e.type === 'directory'),
          })),
        });
        return;
      }
      if (msg.op === 'code_read') {
        const file = String(msg.path || '');
        if (!file) return;
        const res = await call('ipc:invoke', 'fs:readFile', file);
        write({
          type: 'code_file',
          path: file,
          content: String(res?.content ?? res?.text ?? '').slice(0, 200_000),
          truncated: String(res?.content ?? res?.text ?? '').length > 200_000,
          error: res?.ok === false ? String(res?.error || '读取失败') : '',
        });
        return;
      }
      if (msg.op === 'code_write') {
        const previous = await call('ipc:invoke', 'fs:readFile', msg.path);
        if (!previous?.ok || (typeof msg.original === 'string' && String(previous.content ?? previous.text ?? '') !== msg.original)) throw Error('文件已变化，请重新读取后编辑');
        const res = await call('ipc:invoke', 'fs:writeFile', msg.path, String(msg.content ?? ''));
        if (res?.ok === false) throw Error(res.error || '保存失败');
        write({
          type: 'note',
          key,
          text: res?.ok === false ? res?.error || '保存失败' : '文件已保存',
        });
        write({ type: 'record_saved', id: msg.path });
        return await command({ op: 'code_read', path: msg.path });
      }
      if (msg.op === 'code_run') {
        const res = await call('ipc:invoke', 'code:runShell', String(msg.command || ''), msg.cwd || codeWorkspace, undefined, { sessionKey: key });
        write({
          type: 'code_output',
          output: String(res?.output ?? res?.stdout ?? '') + (res?.stderr ? '\n' + res.stderr : ''),
          exitCode: Number(res?.exitCode ?? res?.code ?? 0),
        });
        return;
      }
      if (msg.op === 'code_open_codeoss') {
        if (typeof extra.openCodeOSS === 'function') {
          const url = await extra.openCodeOSS(msg.workspace);
          write({ type: 'open_surface', page: 'codeoss', url });
        } else {
          write({ type: 'note', key, text: 'Code-OSS 独立服务不可用' });
        }
        return;
      }
      if (msg.op === 'babe_proactive') {
        if (mode !== 'babe' || !key) throw Error('请先打开 Babe 会话');
        const result = await call('agentAction', key, 'proactiveSend', ['关心用户今天过得怎么样']);
        if (result?.ok === false) throw Error(result.error || '主动消息失败');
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
        const created = await call('quant:request', 'workspace.create', { name: String(msg.name || '新量化策略'), ...(msg.venue ? { venue: msg.venue } : {}) });
        if (!created?.id) throw Error('量化项目创建失败');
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
          call('superagent:request', 'status', {}), call('superagent:request', 'list', { offset: 0, limit: 100 }), call('superagent:request', 'deliveries', { offset: 0, limit: 100 }), call('superagent:request', 'events', { offset: 0, limit: 100 }),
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
          deliveries: (deliveriesRes?.items || deliveriesRes?.deliveries || []).map((d) => ({
            id: String(d.id || ''),
            summary: String(d.summary || '').slice(0, 160),
            status: String(d.status || ''),
            read: !!d.read,
            taskId: String(d.taskId || ''),
          })),
          events: (events?.items || []).filter(e => ['pending', 'routing', 'needs_attention'].includes(e.status)).map(e => ({ id: String(e.id), summary: String(e.text || e.source || ''), status: String(e.status || '') })),
        });
        if (selectedSuper && allTasks.some(t => t.id === selectedSuper)) await command({ op: 'super_detail', id: selectedSuper });
        return;
      }
      if (msg.op === 'super_save_config') {
        await call('superagent:request', 'configure', msg.config || {});
        write({ type: 'note', key, text: '已保存 SuperAgent 运行偏好' });
        return await command({ op: 'super_load' });
      }
      if (msg.op === 'super_create') {
        await call('superagent:request', 'submit', { operationId: 'v3-' + randomUUID(), text: String(msg.text || ''), mode: msg.mode || 'chat', ...(msg.id ? { taskId: msg.id } : {}), ...(msg.workspace ? { workspacePath: msg.workspace } : {}) });
        write({ type: 'note', key, text: '已派发 SuperAgent 任务' });
        return await command({ op: 'super_load' });
      }
      if (msg.op === 'super_detail') {
        const id = String(msg.id || '');
        selectedSuper = id;
        if (!id) return;
        const detail = await call('superagent:request', 'get', { id });
        if (id !== selectedSuper) return;
        const pending = detail.view?.pendingInteraction;
        write({ type: 'super_detail', id, items: detail.view ? rows(detail.view) : [], text: String(detail.task?.summary || ''), prompt: pending ? { id: pending.id, kind: pending.kind, detail: JSON.stringify(pending.payload, null, 2) } : null, revision: pending?.revision || 0 });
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
          await call('superagent:request', 'respond', { id: msg.id, interactionId: msg.interactionId, revision: msg.revision, response: msg.response });
        }
        return await command({ op: 'super_load' });
      }
      if (msg.op === 'quant_load') {
        const seq = ++quantVersion;
        const [list, risk, wallet, capabilities] = await Promise.all([call('quant:request', 'workspace.list', {}), call('quant:request', 'risk.status', {}).catch(() => null), call('wallet:request', 'list', {}).catch(() => null), call('quant:request', 'capabilities', {}).catch(() => null)]);
        const id = String(msg.id || selectedQuant || list[0]?.id || '');
        const active = list.find(w => w.id === id)?.id || list[0]?.id || '';
        const current = active ? await call('quant:request', 'workspace.get', { id: active }) : null;
        if (seq !== quantVersion) return;
        selectedQuant = active;
        const projects = list.map((w) => ({
          id: String(w.id || ''),
          name: String(w.name || w.title || w.symbol || '策略'),
          symbol: String(w.product || ''),
          venue: String(w.venue || ''),
          cash: String(w.id === active ? current.paper?.cash ?? '' : ''),
          position: String(w.id === active ? current.paper?.position ?? '' : ''),
          fees: String(w.id === active ? current.paper?.fees ?? '' : ''),
        }));
        const candles = (current?.candles || []).slice(-180).map(c => [c.open,c.high,c.low,c.close].map(Number)).filter(c => c.every(Number.isFinite) && c[1] >= c[2]);
        write({
          type: 'quant_data',
          projects,
          selectedId: active,
          riskStatus: risk ? `已用 ${risk.total ?? 0} / ${risk.limit ?? '不限'} 签名` : '风控状态不可用',
          walletStatus: wallet?.wallets?.length ? `${wallet.wallets.length} 个钱包 · ${wallet.wallets.filter(w => w.unlocked).length} 已解锁` : '未配置钱包',
          candles,
          quote: current?.quote?.price == null ? '' : String(current.quote.price),
          marketStatus: current?.lastError || (current?.quote ? '行情已读取' : '暂无行情，点击刷新读取'),
          venues: (capabilities?.venues || []).map(v => typeof v === 'string' ? v : v.id).filter(Boolean),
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
        const [{ defs, cats, api }, settings, mcpTools, pluginTools, permissions] = await Promise.all([
          loadStaticToolDefs(),
          call('getSettings').catch(() => ({})),
          call('ipc:invoke', 'mcp:listTools').catch(() => []),
          call('ipc:invoke', 'ds:listTools').catch(() => ({})),
          call('ipc:invoke', 'computer:permissions').catch(() => null),
        ]);
        if (requestedMode !== toolMode) return;
        if (api) {
          api.registerMcpTools(mcpTools?.tools || []);
          api.clearDsPluginTools();
          for (const plugin of pluginTools?.plugins || []) api.registerDsPluginTools(plugin.id, plugin.name, plugin.tools || [], Object.fromEntries((plugin.tools || []).map(t => [t.name, t.schema])));
        }
        const items = (api ? api.filterToolDefsByConfig(api.getAllToolDefinitions(requestedMode), settings) : defs).map((d) => ({ name: d.name, desc: d.desc, category: d.category, sensitive: !!d.sensitive, enabled: api ? api.isToolEnabledForSettings(d.name, settings) : settings.tools?.[d.name] !== false, locked: !!api?.isConfigGatedTool(d.name), compatTier: String(d.compatTier || ''), optimized: !!d.optimized }));
        write({
          type: 'tools_data',
          autoOptimize: !!settings?.autoOptimizeToolSelection,
          permissions: permissions ? { ready: !!permissions.ready, location: permissions.location, accessibility: permissions.accessibility, screen: permissions.screen } : null,
          auth: [!!settings.toolAuthGranted?.playwright, !!settings.toolAuthGranted?.computerUse],
          categories: Object.entries(cats).map(([name, desc]) => ({ name, desc })),
          mcpCount: (mcpTools?.tools || []).length,
          schemaTokens: items.filter((t) => t.enabled).length * 180,
          optimizationSummary: settings?.autoOptimizeToolSelection ? '· 自动按需加载' : '',
          items,
        });
        return;
      }
      if (msg.op === 'tools_toggle') {
        const current = await call('getSettings');
        const names = Array.isArray(msg.names) ? msg.names : [msg.name];
        const { api } = await loadStaticToolDefs();
        const allowed = new Set(api?.getAllToolDefinitions(toolMode).filter(d => !api.isConfigGatedTool(d.name)).map(d => d.name) || []);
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
        if (!['playwright', 'computerUse'].includes(msg.category)) throw Error('未知授权类别');
        await call('ipc:invoke', 'settings:set', { toolAuthGranted: { [msg.category]: false } });
        return await command({ op: 'tools_load' });
      }
      if (msg.op === 'skills_load') {
        const res = await call('ipc:invoke', 'skills:list').catch(() => []);
        const user = Array.isArray(res?.skills) ? res.skills : Array.isArray(res) ? res : [];
        const { BUNDLED_SKILLS } = require('../data/bundled-skills');
        const names = new Set(user.map(s => s.name));
        const list = [...BUNDLED_SKILLS.filter(s => !names.has(s.name)), ...user];
        write({
          type: 'skills_data',
          items: list.map((s) => ({
            id: String(s.id || s.name || ''),
            name: String(s.name || s.id || ''),
            desc: String(s.description || s.desc || '').slice(0, 200),
            enabled: s.enabled !== false,
            bundled: !!s.bundled,
            overrides_bundled: !!(s.overridesBundled || (s.name && BUNDLED_SKILLS.some((b) => b.name === s.name) && !s.bundled)),
            scripts_count: Array.isArray(s.scripts) ? s.scripts.length : Number(s.scriptsCount || 0),
          })),
        });
        return;
      }
      if (msg.op === 'skills_import') {
        const parser = await fs.readFile(path.resolve(__dirname, '../renderer/js/skill-parsers.js'), 'utf8');
        const context = vm.createContext({ getPathBasename: path.basename, getPathDirname: path.dirname, joinPath: path.join, window: { api: { listDirectory: (dir) => call('ipc:invoke', 'fs:listDirectory', dir) } } });
        vm.runInContext(parser + '\nglobalThis.skillApi = {buildStandardSkillFromMarkdown, collectSkillScripts};', context, { timeout: 1000 });
        const failures = [];
        for (const file of Array.isArray(msg.paths) ? msg.paths : []) {
          try {
            const read = await call('ipc:invoke', 'fs:readFile', file);
            if (!read?.ok) throw Error(read?.error || '读取失败');
            const scripts = await context.skillApi.collectSkillScripts(path.dirname(file));
            const payload = context.skillApi.buildStandardSkillFromMarkdown(file, String(read.content || '').replace(/\r\n/g, '\n'), scripts);
            const user = await call('ipc:invoke', 'skills:list');
            const existing = (user?.skills || user || []).find(s => s.sourcePath === file);
            const result = existing ? await call('ipc:invoke', 'skills:update', existing.id, payload) : await call('ipc:invoke', 'skills:create', payload);
            if (!result || result.ok === false) throw Error(result?.error || '导入失败');
          } catch (error) { failures.push(`${path.basename(file)}: ${error.message}`); }
        }
        write({ type: 'note', key, text: failures.length ? failures.join('；') : 'Skill 导入完成' });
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
          items: list.slice(0, 100).map((k) => ({
            id: String(k.id || ''),
            title: String(k.title || k.source || '知识条目').slice(0, 120),
            content: String(k.content || k.text || '').slice(0, 300),
          })),
        });
        return;
      }
      if (msg.op === 'knowledge_import') {
        const failures = [];
        for (const file of Array.isArray(msg.paths) ? msg.paths : []) {
          try {
            const result = await call('ipc:invoke', 'knowledge:importFile', file, msg.workspace || '');
            if (!result?.ok) throw Error(result?.error || '导入失败');
            const title = result.fileName || path.basename(file);
            await call('ipc:invoke', 'knowledge:add', { title, content: result.content });
            if (result.images?.length) await call('ipc:invoke', 'knowledge:add', { title: `${title} - 图片`, content: `图片文件：${result.images.join(', ')}` });
          } catch (error) { failures.push(`${path.basename(file)}: ${error.message}`); }
        }
        write({ type: 'note', key, text: failures.length ? failures.join('；') : '知识库导入完成' });
        return await command({ op: 'knowledge_load', query: msg.query || '' });
      }
      if (msg.op === 'knowledge_detail') {
        const data = await call('ipc:invoke', 'knowledge:search', '');
        const item = (data?.items || data?.results || data || []).find(k => k.id === msg.id);
        if (!item) throw Error('知识条目不存在');
        write({ type: 'knowledge_detail', id: item.id, title: item.title, text: String(item.content || '').slice(0, 262144) });
        return;
      }
      if (msg.op === 'knowledge_add') {
        await call('ipc:invoke', 'knowledge:add', {
          title: String(msg.title || '笔记'),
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
          call('ipc:invoke', 'automatic-memory:list', String(msg.query || '')).catch(
            () => [],
          ),
        ]);
        if (seq !== memoryVersion) return;
        const norm = (r) =>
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
            .map((m) => ({
              id: String(m.id || ''),
              content: String(m.content || m.text || '').slice(0, 262144),
              truncated: String(m.content || m.text || '').length > 262144,
              tags: Array.isArray(m.tags) ? m.tags.join(', ') : '',
            })),
          auto: norm(auto)
            .slice(0, 100)
            .map((m) => ({
              id: String(m.id || ''),
              content: String(m.content || m.text || '').slice(0, 600),
              kind: String(m.category || m.kind || '记忆'),
            })),
        });
        return;
      }
      if (msg.op === 'memory_add') {
        await call('ipc:invoke', 'memory:add', { content: String(msg.content || ''), tags: Array.isArray(msg.tags) ? msg.tags : [] });
        write({ type: 'record_saved', id: String(msg.id || '') });
        return await command({ op: 'memory_load', query: msg.query || '' });
      }
      if (msg.op === 'memory_delete') {
        if (msg.auto) {
          const result = await call('ipc:invoke', 'automatic-memory:remove', { id: msg.id, revision: msg.revision });
          if (!result?.ok) throw Error(result?.conflict ? '记忆发生变化，请刷新后重试' : '删除失败');
        }
        else await call('ipc:invoke', 'memory:delete', msg.id);
        return await command({ op: 'memory_load', query: msg.query || '' });
      }
      if (msg.op === 'memory_edit') {
        const data = { content: String(msg.content || ''), tags: Array.isArray(msg.tags) ? msg.tags : [] };
        if (msg.auto) {
          const result = await call('ipc:invoke', 'automatic-memory:edit', { id: msg.id, content: data.content, revision: msg.revision });
          if (!result?.ok) throw Error(result?.conflict ? '记忆发生变化，请刷新后重试' : '保存失败');
        } else await call('ipc:invoke', 'memory:update', { id: msg.id, data });
        write({ type: 'note', key, text: '记忆已保存' });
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
          items: list.map((a) => ({
            id: String(a.id || ''),
            name: String(a.name || a.title || '触发任务'),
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
        write({ type: 'note', key, text: '已触发执行' });
        return;
      }
      if (msg.op === 'automation_delete') {
        await call('ipc:invoke', 'automation:delete', msg.id);
        return await command({ op: 'automation_load' });
      }
      if (msg.op === 'todo_load') {
        const res = await call('getTodos').catch(() => ({ items: [] }));
        write({
          type: 'todo_data',
          items: (res?.items || []).map((t) => ({
            id: String(t.id ?? ''),
            text: String(t.text || ''),
            done: !!t.done,
          })),
        });
        return;
      }
      if (msg.op === 'todo_add') {
        await call('ipc:invoke', 'todo:mutate', { action: 'add', text: String(msg.text || '') });
        return await command({ op: 'todo_load' });
      }
      if (msg.op === 'todo_update') {
        await call('ipc:invoke', 'todo:mutate', { action: 'update', id: Number(msg.id), text: String(msg.text || '') });
        return await command({ op: 'todo_load' });
      }
      if (msg.op === 'todo_toggle') {
        await call('toggleTodo', Number(msg.id));
        return await command({ op: 'todo_load' });
      }
      if (msg.op === 'todo_delete') {
        await call('ipc:invoke', 'todo:mutate', { action: 'remove', id: Number(msg.id) });
        return await command({ op: 'todo_load' });
      }
      if (msg.op === 'terminal_load') {
        const res = await call('ipc:invoke', 'terminal:list').catch(() => ({ terminals: [] }));
        const list = Array.isArray(res?.terminals) ? res.terminals : Array.isArray(res) ? res : [];
        write({
          type: 'terminal_data',
          items: list.map((t) => ({
            id: String(t.id ?? ''),
            title: String(t.lastCommand || '终端 ' + t.id),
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
        if (!res?.ok) throw new Error(res?.error || '创建终端失败');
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
        ).catch((e) => ({ output: e.message }));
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
        const current = key;
        if (!current) return;
        let res = null;
        try {
          res = await call('getSessionModels', current);
        } catch {
          const settings = (await call('getSettings').catch(() => ({}))) || {};
          const llm = settings.llm || {};
          res = {
            busy: false,
            selected: llm.activeEntryId || '',
            model: llm.model || '',
            effort: llm.reasoningEffort || 'off',
            defaultEffort: llm.reasoningEffort || 'off',
            variants: [],
            entries: (llm.pool || [])
              .filter((e) => e?.enabled !== false && e?.model && e?.id)
              .map((e) => ({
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
            ? res.variants.map((v) => ({
                id: String(v?.id || ''),
                label: String(v?.label || v?.id || ''),
              }))
            : [],
          entries: Array.isArray(res?.entries)
            ? res.entries.map((e) => ({
                id: String(e?.id || ''),
                label: String(e?.label || e?.model || ''),
                model: String(e?.model || ''),
                provider: String(e?.provider || ''),
                default: !!e?.default,
              }))
            : [],
        });
        return;
      }
      if (msg.op === 'downloads_load') {
        if (msg.start) await call('ipc:invoke', 'aria2:start').catch(() => {});
        const st = await call('ipc:invoke', 'aria2:status').catch(() => ({ ready: false, port: 0 }));
        const res = st?.ready
          ? await call('ipc:invoke', 'aria2:list-all').catch(() => ({}))
          : { active: [], waiting: [], stopped: [] };
        const flat = [
          ...(Array.isArray(res?.active) ? res.active : []),
          ...(Array.isArray(res?.waiting) ? res.waiting : []),
          ...(Array.isArray(res?.stopped) ? res.stopped : []),
        ];
        const globalSpeed = (Array.isArray(res?.active) ? res.active : []).reduce(
          (acc, d) => acc + (parseInt(d?.downloadSpeed || '0', 10) || 0),
          0,
        );
        const normDl = (d) => {
          const total = parseInt(d?.totalLength || '0', 10) || 0;
          const completed = parseInt(d?.completedLength || '0', 10) || 0;
          const speed = parseInt(d?.downloadSpeed || '0', 10) || 0;
          const f0 = d?.files?.[0];
          const rawName = f0?.path
            ? String(f0.path).split(/[\\/]/).pop()
            : String(f0?.uris?.[0]?.uri || d?.name || '下载任务').split('/').pop();
          return {
            id: String(d?.gid || d?.id || ''),
            name: rawName || '下载任务',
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
        if (!url) throw new Error('请输入下载链接');
        await call('ipc:invoke', 'aria2:start');
        const opts = {};
        if (msg.filename) opts.out = String(msg.filename).trim();
        if (msg.dir) opts.dir = String(msg.dir).trim();
        const res = await call('ipc:invoke', 'aria2:add-uri', url, opts);
        if (res?.ok === false) throw new Error(res.error || '添加下载失败');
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
            if (d?.gid) await call('ipc:invoke', 'aria2:remove-result', String(d.gid)).catch(() => {});
          }
        }
        return await command({ op: 'downloads_load', start: false });
      }
      if (msg.op === 'msg_manager_load') {
        const current = key;
        if (!current) return;
        const data = await call('getView', current, { includeDisplay: true, includeWorking: false });
        if (current !== key || !data?.session) return;
        const rawMap = new Map(
          (data.messages || []).map((m) => [m.metadata?.messageId, m]),
        );
        const items = (data.displayMessages || [])
          .filter(
            (m) =>
              m?.id &&
              ['user', 'assistant', 'tool'].includes(m.role) &&
              !['context-update', 'compaction-checkpoint'].includes(rawMap.get(m.id)?.metadata?.kind),
          )
          .map((m) => ({
            id: String(m.id),
            role: String(m.role),
            content:
              typeof m.content === 'string'
                ? m.content.slice(0, 400)
                : Array.isArray(m.content)
                  ? m.content
                      .filter((p) => p?.type === 'text')
                      .map((p) => p.text)
                      .join('\n')
                      .slice(0, 400)
                  : '',
            excluded: rawMap.get(m.id)?.metadata?.contextExcluded === true,
          }));
        write({ type: 'msg_manager_data', key: current, busy: !!data.session.busy, items });
        return;
      }
      if (msg.op === 'msg_manager_preview') {
        const current = key;
        if (!current) return;
        const ids = Array.isArray(msg.ids) ? msg.ids.map(String) : [];
        if (!ids.length) {
          write({ type: 'msg_manager_preview', key: current, text: '' });
          return;
        }
        const plan = await call('getMessageEditPlan', current, ids, String(msg.scope || 'both'));
        if (current !== key) return;
        const total = Number(plan?.totalRemoved ?? plan?.removedCount ?? ids.length);
        const rawCount = Number(plan?.rawRemovedCount ?? plan?.removedRaw ?? total);
        const kept = Number(plan?.keptRawCount ?? plan?.keptCount ?? 0);
        write({
          type: 'msg_manager_preview',
          key: current,
          text: `选中 ${ids.length} 条，包含关联消息共 ${total} 条；将移除 ${rawCount} 条原始上下文。\n保留前 ${kept} 条上下文及系统提示原文，后续缓存由模型服务重新计算。`,
        });
        return;
      }
      if (msg.op === 'msg_manager_apply') {
        const current = key;
        if (!current) return;
        const ids = Array.isArray(msg.ids) ? msg.ids.map(String) : [];
        if (!ids.length) return;
        const res = await call('editMessages', current, ids, String(msg.scope || 'both'));
        if (res?.ok === false) throw new Error(res.error || '删除消息失败');
        if (current === key) {
          await view();
          await command({ op: 'msg_manager_load' });
        }
        return;
      }
      if (msg.op === 'settings_load') {
        const version = ++settingsVersion;
        const [catalog, settings, loc, images, vm] = await Promise.all([
          call('settings:catalog'),
          call('getSettings'),
          call('ipc:invoke', 'runtime:getLocation').catch(() => ({ location: 'host' })),
          call('ipc:invoke', 'image:providers').catch(() => null),
          call('ipc:invoke', 'vm:variants').catch(() => null),
        ]);
        if (version !== settingsVersion) return;
        setLanguage(settings.language);
        settingChoices = {};
        imageProviders = images?.providers || [];
        if (imageProviders.length) {
          settingChoices['imageGen.provider'] = imageProviders.map(p => ({ value: p.id, label: p.label }));
          const preset = imageProviders.find(p => p.id === settings.imageGen?.provider);
          if (preset?.sizes?.length)
            settingChoices['imageGen.imageSize'] = [...new Set([settings.imageGen?.imageSize, ...preset.sizes].filter(Boolean))].map(value => ({ value, label: value }));
        }
        if (vm?.variants?.length) settingChoices['runtime.vm.variant'] = vm.variants.map(v => ({
          value: v.id, label: v.label + (v.installed ? '（已安装）' : ''),
        }));
        write({
          type: 'settings_data',
          categories: (catalog?.categories || []).map((c) => ({
            id: String(c.id || ''),
            label: String(c.label || c.id || ''),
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
        const cv = typeof codeossVer === 'string' ? codeossVer : codeossVer?.version || codeossVer?.tag || '';
        write({
          type: 'about_data',
          version: pkgVersion,
          builtinsCount: defs.length,
          codeossVersion: String(cv || ''),
        });
        return;
      }
      if (msg.op === 'settings_set') {
        const save = settingsQueue.then(async () => {
          const [settings, catalog] = await Promise.all([call('getSettings'), call('settings:catalog')]);
          const patch = {};
          const value = settingValue(catalog, settings, msg.path, msg.value, settingChoices);
          setNested(patch, msg.path, value);
          const result = await routeSpecialSave(call, msg.path, value, patch, settings, imageProviders);
          if (result?.ok === false) throw Error(result.error || '设置保存失败');
          if (msg.path === 'language') setLanguage(value);
          if (msg.editor) write({ type: 'record_saved', id: msg.path });
          write({ type: 'note', key, text: '设置已保存' });
          await command({ op: 'settings_load' });
        });
        settingsQueue = save.catch(() => {});
        return await save;
      }
      if (msg.op === 'form_request') {
        let current = {};
        if (msg.category === 'knowledge' && msg.action === 'edit') {
          const data = await call('ipc:invoke', 'knowledge:search', '').catch(() => []);
          current = (data?.items || data?.results || data || []).find((k) => k.id === msg.target) || {};
        } else if (msg.category === 'theme' && msg.action === 'custom-css') {
          const st = await call('getSettings').catch(() => ({}));
          current = st.theme || {};
        }
        const form = sectionForm(String(msg.category || ''), String(msg.action || ''), String(msg.target || ''), current);
        if (form) write({ type: 'form_open', form });
        return;
      }
      if (msg.op === 'form_cancel') {
        enrollment = undefined;
        return;
      }
      if (msg.op === 'form_submit') {
        try {
          let res;
          if (msg.action === 'totp-setup') {
            if (!enrollment || enrollment.category !== msg.category || Date.now() >= enrollment.until)
              throw Error('验证已过期，请重新设置');
            const { TOTP, Secret } = require('otpauth');
            const token = String(msg.values?.code || '').trim();
            const { secret } = enrollment;
            const authenticator = new TOTP({ secret: Secret.fromBase32(secret) });
            if (!/^\d{6}$/.test(token) || authenticator.validate({ token, window: 1 }) === null)
              throw Error('验证码无效，请重新输入');
            if (msg.category === 'email') res = await call('ipc:invoke', 'email:saveTOTPSecret', secret);
            else {
              res = await call('ipc:invoke', 'settings:set', { webControl: { totpSecret: secret } });
              if (res?.ok !== false) res = await call('ipc:invoke', 'webControl:reconfigure');
            }
            if (res?.ok !== false) enrollment = undefined;
          } else {
            res = await handleSectionFormSubmit(call, String(msg.category || ''), String(msg.action || ''), String(msg.target || ''), msg.values || {});
          }
          if (res?.ok === false) throw Error(res.error || '提交失败');
          write({ type: 'form_result', close: true, status: '已保存' });
          if (msg.category === 'knowledge') await command({ op: 'knowledge_load', query: '' });
          else if (msg.category === 'code') await command({ op: 'code_tree', path: msg.target || codeWorkspace });
          else if (msg.category === 'llm') { await command({ op: 'settings_load' }); await models(); }
          if (msg.category && !['knowledge', 'code', 'theme', 'onboarding'].includes(msg.category))
            await command({ op: 'settings_section', category: msg.category });
        } catch (err) {
          write({ type: 'form_result', error: String(err.message || err) });
        }
        return;
      }
      if (msg.op === 'settings_section' || msg.op === 'settings_section_action') {
        const category = String(msg.category || '');
        const version = (sectionVersions.get(category) || 0) + 1;
        sectionVersions.set(category, version);
        const current = () => sectionVersions.get(category) === version;
        const opts = { ...sectionOptions.get(category) };
        if (msg.tab != null) opts.tab = String(msg.tab);
        if (msg.query != null) {
          opts.query = String(msg.query);
          opts.offset = 0;
        }
        const action = msg.op === 'settings_section_action' ? msg.action : '';
        const filter = category === 'logs' && { 'log-file': 'file', 'log-level': 'level', 'log-search': 'query' }[action];
        const pagination = category === 'history-management' && action === 'history-page';
        if (filter) opts[filter] = String(msg.target || '');
        if (pagination) opts.offset = Math.max(0, Number(msg.target) || 0);
        sectionOptions.set(category, opts);
        let failure = '';
        try {
          if (action && !filter && !pagination && action !== 'refresh' && action !== 'budget-refresh') {
            let result = await handleRichSectionAction(call, category, action, msg.target, msg.selectedIds || [], { ...opts, desktop: extra.desktop });
            if (result === null) result = await sectionAction(call, category, action, msg.target);
            if (result?.__openForm) {
              if (!current()) return;
              if (action === 'totp-setup') {
                enrollment = { category, secret: result.__openForm.fields[0].value, until: Date.now() + 300_000 };
              }
              write({ type: 'form_open', form: result.__openForm });
              return;
            }
            if (result?.ok === false) throw Error(result.error || '操作失败');
            if (result?.message || ['email-test', 'llm-test', 'playwright-test', 'sandbox-probe'].includes(action))
              write({ type: 'note', key, text: String(result?.message || '测试成功') });
            if (category === 'llm') { await command({ op: 'settings_load' }); await models(); }
          }
          const section = await sectionData(call, category, opts, { desktop: extra.desktop });
          if (current()) write({ type: 'rich_section', section });
        } catch (error) {
          failure = String(error.message || error);
          if (current()) write({ type: 'rich_section', section: { category, title: '加载失败', error: failure, rows: [] } });
        } finally {
          if (current()) write({ type: 'settings_section_data', category, error: failure, items: [] });
        }
        return;
      }
      if (msg.op === 'settings_assistant_open') {
        if (!assistantKey) {
          const id = 'settings:' + randomUUID();
          assistantKey = id;
          try { await call('createSession', { key: id, mode: 'chat', profile: 'settings-assistant' }); }
          catch (error) { if (assistantKey === id) assistantKey = ''; throw error; }
          if (assistantKey !== id) { await call('close', id).catch(() => {}); return; }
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
        if (!assistantKey) throw Error('设置助手尚未连接');
        const id = assistantKey;
        const result = msg.op === 'settings_assistant_stop' ? await call('stop', id) : await call('sendMessage', id, String(msg.text || ''));
        if (result?.ok === false) throw Error(result.error || '设置助手请求失败');
        if (assistantKey === id) await assistantView();
        return;
      }
      if (msg.op === 'set_workspace') {
        if (key && msg.path) {
          await call('setWorkspace', key, String(msg.path), { local: true });
          if (mode === 'code') { codeWorkspace = String(msg.path); await sidebar(); }
          await view();
        }
        return;
      }
      if (msg.op === 'open_workspace') {
        let target = String(msg.path || '').trim();
        if (!target && key) {
          const current = await call('getView', key, { includeDisplay: false, includeWorking: false }).catch(() => null);
          target = current?.session?.codeWorkspacePath || current?.session?.workspacePath || '';
          if (!target && mode !== 'code') {
            const prep = await call('prepareWorkspace', key, null, { create: true }).catch(() => null);
            target = prep?.workspacePath || prep?.hostPath || '';
            if (target) await view();
          }
        }
        if (!target && mode === 'code') target = codeWorkspace || '';
        const res = await call('ipc:invoke', 'workspace:openInExplorer', target || undefined);
        if (res?.ok === false) throw new Error(res.error || '打开工作目录失败');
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
      if (msg.op === 'remote_disconnect' && typeof extra.disconnectRemote === 'function') {
        extra.disconnectRemote();
        write({ type: 'connection', online: true, shared: !!extra.shared, remote: '' });
        await select('', false, false);
        return;
      }
      if (await handleQuantOp(msg.op, msg, { call, write })) return;
      if (await handlePanelsOp(msg.op, msg, { call, write, panelsState, getKey: () => key, getMode: () => mode, getWorkspace: () => codeWorkspace, emitView: view, reloadBabe: () => command({ op: 'babe_load' }) })) return;
      if (msg.op === 'memory_clear_auto') return await command({ op: 'memory_load', query: msg.query || '' });

      if (!key || key !== msg.key) throw new Error('当前会话已切换');
      const target = key;
      let answer;
      switch (msg.op) {
        case 'send': {
          const paths = Array.isArray(msg.files) ? msg.files : msg.file ? [msg.file] : [];
          const files = [];
          for (const file of paths) files.push(...await fileAttachment(file, call, extra.upload));
          if (mode === 'code' && typeof msg.editorContext === 'string') {
            await call('configureSession', target, { editorContext: msg.editorContext });
          }
          answer = await call('sendMessage', target, msg.text, files, { background: true });
          break;
        }
        case 'model':
          answer = await call('selectSessionModel', target, msg.id);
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
          write({ type: 'note', key, text: '正在压缩上下文…' });
          const compact = await call('agentAction', target, 'compactNow', [msg.text]);
          answer = compact.result;
          write({ type: 'note', key: target, text: answer?.message || '压缩完成' });
          break;
        }
        case 'undo': {
          answer = await call('undo', target);
          if (answer?.ok)
            write({ type: 'draft', key: target, text: answer.text || answer.message || '' });
          break;
        }
        case 'answer': {
          const p = (
            await call('getView', target, { includeDisplay: false, includeWorking: false })
          ).pendingInteraction;
          if (!p || p.id !== msg.id || p.scope === 'quant-questionnaire')
            throw new Error('请求已变更，请重新确认');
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
          throw new Error('未知操作');
      }
      if (answer?.ok === false) throw new Error(answer.error || answer.message || '操作未完成');
      if (msg.op === 'send') write({ type: 'accepted', key: target });
      if (target === key) await view();
      if (msg.op === 'model') {
        await models();
        await command({ op: 'session_models' });
      } else if (msg.op === 'effort') {
        await command({ op: 'session_models' });
      }
    } catch (e) {
      if (msg.op === 'send')
        write({ type: 'rejected', key: msg.key, text: msg.text, file: msg.file, ...(Array.isArray(msg.files) ? { files: msg.files } : {}) });
      error(e);
    }
  }
  return { event, command, select, sidebar, view, created };
}

async function main() {
  const out = process.stdout.write.bind(process.stdout);
  process.stdout.write = process.stderr.write.bind(process.stderr);
  const write = (value) => out(JSON.stringify(value) + '\n');
  // Capture CLI arg before localOwner/bootNodeRuntime rewrites process.argv.
  const arg2 = process.argv[2] || '';
  const initialKey = /^v3:[a-f0-9-]{36}$/.test(arg2) ? arg2 : '';
  const { createAppPaths, candidateUserDataDirs } = require('../tui/electron-shim');
  const dir = createAppPaths().userData;
  const dirs = process.env.CIBYP_USER_DATA ? [] : candidateUserDataDirs();
  const { readBackend } = require('../main/core/backend-discovery');
  const hasOwner = [dir, ...dirs].some((d) => d && readBackend(d));
  if (!hasOwner && arg2 === '--index' && (await home(dir, write).catch(() => false)))
    return;

  const { localOwner, remoteClient } = require('./owner.cjs');
  const { createCodeWorkspace } = require('./code-workspace.cjs');
  const code = createCodeWorkspace();
  let remote = null;
  let bridge;
  const panelsState = createPanelsState();
  const publish = (channel, payload) => {
    if (channel === 'agent:session-event') bridge?.event(payload);
    if (channel === 'settings:changed') write({ type: 'settings_dirty' });
    if (channel === 'resources:components:progress' && payload?.componentId === 'ui-fonts' && payload.phase === 'done')
      write({ type: 'fonts_changed' });
    if (channel === 'skills:changed') void bridge?.command({ op: 'skills_load' });
    if (channel === 'automation:changed') void bridge?.command({ op: 'automation_load' });
    if (channel === 'babe-relationship:changed') void bridge?.command({ op: 'babe_load' });
    if (channel === 'terminal:data' || channel === 'terminal:created' || channel === 'terminal:exit')
      bridge?.event({ type: channel, ...payload });
    if (channel === 'backend:connection') bridge?.event({ type: 'connection', ...payload });
    if (channel === 'backend:reconnected') {
      if (payload?.pid) write({ type: 'connection', online: true, ownerPid: payload.pid });
      bridge?.event({ type: 'reconnected' });
    }
    if (channel === 'window:toolCall') {
      const res = handleDesktopToolCall(payload, write, panelsState);
      if (payload?.id !== undefined) {
        Promise.resolve(
          owner.desktop?.request?.('window:toolHost', 'result', payload.id, res),
        ).catch(() => {});
      }
    }
    if (channel === 'cas:state') write({ type: 'cas_state', ...payload });
    if (channel === 'ds:approvalRequest') {
      write({
        type: 'ds_approval',
        id: String(payload?.id || ''),
        title: String(payload?.title || payload?.pluginName || '插件权限请求'),
        text: String(payload?.detail || payload?.message || ''),
        permissions: Array.isArray(payload?.permissions) ? payload.permissions.join(', ') : String(payload?.permissions || ''),
      });
    }
    if (channel === 'updates:state') write({ type: 'updates_state', ...payload });
    if (channel === 'todo:state') void bridge?.command({ op: 'todo_load' });
    if (channel === 'usage:changed') void bridge?.command({ op: 'chat_meta_load' });
    if (channel === 'mcp:servers-changed' || channel === 'plugins:changed') {
      void bridge?.command({ op: 'tools_load' });
    }
    if (channel === 'automatic-memory:changed') void bridge?.command({ op: 'memory_load', query: '' });
    if (['vm:state', 'privacyTor:state', 'remoteTor:state', 'claude:changed', 'chatgpt:changed'].includes(channel)) {
      write({ type: 'settings_dirty' });
    }
  };
  const native = async (op, payload) => {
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
        return res?.ok === false ? res.error || '打开目录失败' : '';
      } catch (e) {
        return e.message || '打开目录失败';
      }
    }
    return { ok: true, canceled: true, filePaths: [] };
  };
  const owner = await localOwner(publish, native);
  const call = (method, ...args) => (remote || owner).call(method, ...args);

  bridge = makeBridge(call, write, initialKey, {
    shared: !!owner.client,
    desktop: owner.desktop,
    panelsState,
    upload: (name, bytes) => require('./desktop.cjs').saveUpload(remote || owner, name, bytes),
    remoteStatus: () => ({ connected: !!remote, url: remote?.client.url || '' }),
    openCodeOSS: async (workspace) => {
      const res = await code.open(remote || owner, workspace);
      return res?.url || '';
    },
    connectRemote: async (opts) => {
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
  await bridge.command({ op: 'new' });
  Promise.all([
    call('getSettings').catch(() => ({})),
    call('ipc:invoke', 'agent:get-pending-session').catch(() => null),
  ])
    .then(([settings, pending]) => {
      write({
        type: 'tray_prefs',
        trayEnabled: !!settings?.trayEnabled,
        closeToTray: String(settings?.closeToTray || 'never'),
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
          items: items.slice(0, 8).map((p) => ({
            id: String(p.id || ''),
            title: String(p.title || '未完成会话'),
            mode: String(p.mode || 'chat'),
            updated_at: String(p.updatedAt || ''),
          })),
        });
      }
    })
    .catch(() => {});
  const input = require('node:readline').createInterface({
    input: process.stdin,
    crlfDelay: Infinity,
  });
  input.on('close', () => {
    code.close();
    remote?.close();
    owner.close();
    process.exit(0);
  });
  input.on('line', (line) => {
    try {
      void bridge.command(JSON.parse(line));
    } catch (e) {
      write({ type: 'error', text: e.message });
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
