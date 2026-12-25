/* SPDX-License-Identifier: GPL-3.0-or-later */
// Display adapter shared by GUI and WebUI. Never loaded by the Node Agent core.
const _backendAgentT = (k, p) => (typeof window !== "undefined" && typeof window.t === "function" ? window.t(k, p) : typeof globalThis !== "undefined" && typeof globalThis.t === "function" ? globalThis.t(k, p) : typeof require === "function" ? require("../../shared/i18n.cjs").t(k, p) : k);
(() => {
  if (!window.api?.backendRequest) return;
  const views = new Set();
  const desktopReady = window.desktopToolHost?.listen(async ({key, group, method, args}) => {
    const owner = [...views].find(a => a.backendKey === key && !a._backendClosed);
    if (!owner) return {ok:false, error:_backendAgentT('js.backendagent.095a6526')};
    const gui = owner.host.gui;
    if (group === 'game') return gui.showGameInvitation(...args, owner);
    if (group === 'appearance') {
      const style = getComputedStyle(document.documentElement);
      const tokens = ['--bg-primary','--bg-secondary','--bg-tertiary','--bg-hover','--accent','--accent-light','--accent-dark','--accent-bg','--text-primary','--text-secondary','--text-tertiary','--border','--radius-md','--chat-content-width'];
      return {mode:document.documentElement.dataset.theme,frontend:document.documentElement.dataset.frontend,
        variables:Object.fromEntries(tokens.map(name=>[name,style.getPropertyValue(name).trim()])),
        schemes: [...ThemeManager.lightSchemes, ...ThemeManager.darkSchemes]};
    }
    if (!['canvas','spreadsheet'].includes(group) || !Object.hasOwn(gui[group], method)) throw Error('Unknown desktop tool');
    return gui[group][method](...args);
  });
  const request = (method, ...args) => window.api.backendRequest(method, ...args);
  const readView = key => request('getView', key, { includeDisplay: false, compactWorking: true });
  const proto = Agent.prototype;
  const applySettings = proto.applySettings;
  proto.applySettings = function(settings) {
    return applySettings.call(this, this._runtimeOverride ? { ...settings, runtime: { ...settings.runtime, location: this._runtimeOverride } } : settings);
  };
  let first = true;
  function hydrate(a, view) {
    if (!view || a._backendClosed) return;
    if (typeof view.viewSeq === 'number' && typeof a._viewSeq === 'number' && view.viewSeq < a._viewSeq) {
      return;
    }
    if (typeof view.viewSeq === 'number') a._viewSeq = view.viewSeq;
    const s = view.session;
    a._runtimeOverride = view.runtimeOverride;
    if (a._runtimeOverride && a.settings) a.applySettings(a.settings);
    a.backendKey = s.key; a.sessionKey = s.key; a.mode = s.mode;
    a.conversationId = s.conversationId; a.conversationTitle = s.title;
    const workspaceChanged = a.workspacePath !== s.workspacePath;
    a.workspacePath = s.workspacePath; a.codeWorkspacePath = s.mode === 'code' ? s.workspacePath : null;
    a.workspaceName = s.workspaceName || '';
    a.minimalMode = s.minimalMode; a.babeAffection = s.affection;
    a.ephemeral = s.ephemeral === true || s.temporary === true;
    a.temporaryMode = s.temporary === true;
    a.topics = Array.isArray(view.topics) ? view.topics : (Array.isArray(s.topics) ? s.topics : []);
    a.running = s.busy; a.sessionStatus = s.status === 'running' ? 'working' : s.status;
    if (s.busy) a._preparingMessage = false;
    a._activeStream = view.activeStream || null;
    a._unadmittedInput = view.unadmittedInput || null;
    a._pendingHotMessages = Array.isArray(view.pendingHotMessages) ? view.pendingHotMessages : [];
    a._runStartedAt = view.stats?.runStartedAt || view.startedAt || null;
    a.workingMs = Number(view.stats?.workingMs || 0);
    a.lastRunMs = Number(view.stats?.lastRunMs || 0);
    a._workStartAt = view.stats?.workStartAt || null;
    a._pendingInteraction = view.pendingInteraction || null;
    const history = view.messages || [];
    // The renderer only mirrors the backend. In particular [] is an explicit clear.
    const working = view.workingEntries || view.workingMessages;
    const systemPrompt = typeof view.systemPrompt === 'string'
      ? { role: 'system', content: view.systemPrompt } : view.systemPrompt;
    a.contextManager.loadFromHistory(history, working ? {
      version: 2,
      entries: working.map(entry => ({ message: typeof entry === 'number' ? history[entry] : entry })),
      systemPrompt,
      ...view.workingStats,
    } : undefined);
    for (const property of ['tarotCard', 'sessionUsage', 'sessionUsageByModel', 'skills', 'skillsCatalog', 'optimizedToolNames', 'optimizedToolReason', 'subAgents', 'cachedWorkspaceTree']) if (view[property] !== undefined) a[property] = view[property];
    a._backendToolSchemas = view.runtimeToolSchemas;
    if ((view.modelRevision || 0) >= (a._backendModelRevision || 0)) {
      a.llmOverride = view.llmOverride || a.llmOverride;
      a._backendModelRevision = view.modelRevision || 0;
    }
    a.approvalOverride = view.approvalOverride ?? null;
    a._backendStats = view.stats;
    a.babeRelationship = view.stats?.relationship || null;
    a._compactionState = view.stats?.compaction || null;
    const session = window.__sessionManager?.getByAgent(a);
    if (session) {
      if (s.conversationId && String(session.id) !== String(s.conversationId)) {
        session.id = String(s.conversationId);
      }
      if (s.title && session.title !== s.title) session.title = s.title;
      if (view.startedAt && s.busy) session.startedAt = view.startedAt;
      if (workspaceChanged && session.active) window.CibypFrontendShell?.refresh();
    }
  }
  proto._ensureBackend = async function (attachLatest = false) {
    if (this._backendClosed) throw new Error('This conversation has been closed');
    views.add(this);
    if (this._backendReady) return this._backendReady;
    this._backendReady = (async () => {
      if (attachLatest && !this.ephemeral && !this.backendKey) {
        const sessions = await request('listSessions');
        this.backendKey = sessions.filter(s => s.mode === this.mode && !s.ephemeral && !s.temporary && (!s.profile || s.profile === 'default')).at(-1)?.key;
      }
      const options = { key: this.backendKey || this.sessionKey || 'session:' + this.mode + ':' + crypto.randomUUID(), mode: this.mode, workspacePath: this.codeWorkspacePath || this.workspacePath, minimalMode: this.minimalMode, ephemeral: this.ephemeral === true, temporary: this.temporaryMode === true || this.ephemeral === true, profile: this._profile || 'default' };
      this.backendKey = options.key;
      const [settings, view] = await Promise.all([window.api.getSettings(), request('initialize', options)]);
      if (options.profile === 'default' && options.temporary && !view?.session?.temporary && !view?.session?.ephemeral) {
        // Never allow a stale backend to turn a private draft into a persistent session.
        views.delete(this);
        await request('close', options.key).catch(console.error);
        throw new Error(_backendAgentT('js.backendagent.72792687'));
      }
      this.settings = settings; this.syncTokenLimits(); hydrate(this, view);
      if (desktopReady) {
        await desktopReady;
        if (!this._backendClosed) await window.desktopToolHost.attach(this.backendKey);
      }
      // Readiness must not keep the initial transcript and settings alive.
      return true;
    })().catch(error => { this._backendReady = null; throw error; });
    return this._backendReady;
  };
  proto.init = async function () { const attach = first; first = false; await this._ensureBackend(attach); };
  proto.setSessionKey = function (key) { this.sessionKey = this.backendKey || key; };
  function sanitizeAttachments(attachments) {
    return (Array.isArray(attachments) ? attachments : []).filter(Boolean).map((att) => {
      const clean = {};
      for (const [k, v] of Object.entries(att)) {
        if (k === 'pendingSave' || v === undefined || typeof v === 'function' || typeof v === 'symbol') continue;
        if (v && typeof v === 'object' && typeof v.then === 'function') continue;
        clean[k] = v;
      }
      return clean;
    });
  }
  function pushLocalUserEcho(a, text) {
    const now = Date.now();
    const list = (a._localUserEchoes = (a._localUserEchoes || []).filter(e => now - e.ts < 15000));
    const token = { text: String(text || ''), ts: now };
    list.push(token);
    return token;
  }
  function dropLocalUserEcho(a, token) {
    if (!a._localUserEchoes || !token) return;
    const idx = a._localUserEchoes.indexOf(token);
    if (idx >= 0) a._localUserEchoes.splice(idx, 1);
  }
  function consumeLocalUserEcho(a, text) {
    if (!a._localUserEchoes?.length) return false;
    const now = Date.now();
    a._localUserEchoes = a._localUserEchoes.filter(e => now - e.ts < 15000);
    const target = String(text || '');
    const idx = a._localUserEchoes.findIndex(e => e.text === target);
    if (idx < 0) return false;
    a._localUserEchoes.splice(idx, 1);
    return true;
  }
  proto.sendMessage = async function (text, attachments = [], { quote, excludedTopics } = {}) {
    const generation = this._stopGeneration;
    await this._ensureBackend();
    if (generation !== this._stopGeneration) return { ok: true, stopped: true };
    const mentionsCtx = typeof this._pendingExplicitMentionsContext === 'string' ? this._pendingExplicitMentionsContext : '';
    this._pendingExplicitMentionsContext = '';
    const values = { llmOverride: this.llmOverride, modelRevision: this._backendModelRevision || 0, workspacePath: this.codeWorkspacePath, editorContext: this.contextManager._contextSources?.get(_backendAgentT('js.11codesend.da166942')) || '', explicitMentionsContext: mentionsCtx };
    const configured = await request('configureSession', this.backendKey, values);
    if (generation !== this._stopGeneration) return { ok: true, stopped: true };
    hydrate(this, configured);
    this.running = true; this.stopped = false; this._preparingMessage = false;
    const echo = pushLocalUserEcho(this, text);
    let emitted = false;
    try { const result = await request('sendMessage', this.backendKey, text, sanitizeAttachments(attachments), { quote, excludedTopics }); if (!result.ok) throw new Error(result.error); emitted = true; return result; }
    finally { if (!emitted) dropLocalUserEcho(this, echo); if (!this._backendClosed) hydrate(this, await readView(this.backendKey)); }
  };
  proto.injectHotMessage = async function (text, attachments = [], { quote, excludedTopics } = {}) {
    await this._ensureBackend();
    const echo = pushLocalUserEcho(this, text);
    let emitted = false;
    let injected = false;
    try {
      const result = await request('inject', this.backendKey, text, sanitizeAttachments(attachments), { quote, excludedTopics });
      if (result && result.ok === false) throw new Error(result.error || _backendAgentT('ui.chat.sendFailed'));
      emitted = true;
      injected = result?.injected === true;
      return result;
    } finally {
      if (!emitted) dropLocalUserEcho(this, echo);
      if (!injected && !this._backendClosed) hydrate(this, await readView(this.backendKey));
    }
  };
  proto.stop = function () {
    this._stopGeneration = (this._stopGeneration || 0) + 1;
    this.stopped = true;
    this.running = false;
    this._preparingMessage = false;
    this._activeStreamRequestId = null;
    if (this._backendClosed) return Promise.resolve({ ok: true });
    return this._ensureBackend().then(() => this._backendClosed ? { ok: true } : request('stop', this.backendKey));
  };
  proto.resolveApproval = function (response) { return request('respond', this.backendKey, response); };
  proto.resolveToolAuth = function (response) { return request('respond', this.backendKey, response); };
  proto.setMinimalMode = async function (enabled) { await this._ensureBackend(); const result = await request('setMinimalMode', this.backendKey, enabled); hydrate(this, await readView(this.backendKey)); return result; };
  proto.setTemporaryMode = async function (enabled) {
    await this._ensureBackend();
    let result;
    try {
      result = await request('setTemporaryMode', this.backendKey, enabled);
    } catch (error) {
      // Older owners can accept initialize({ephemeral}) without supporting in-place changes.
      if (/Unknown backend method/i.test(error.message)) return { ok: false, unsupported: true };
      throw error;
    }
    if (!result?.ok) return result;
    hydrate(this, await readView(this.backendKey));
    return this.ephemeral === enabled ? result : { ok: false, error: _backendAgentT('js.backendagent.1c2f68d9') };
  };
  for (const method of ['saveToHistory', 'loadFromHistory', 'optimizeToolsForConversation', 'resetOptimizedTools', 'refreshSkillsCatalog', 'proactiveSend', 'executeTool', 'compactNow', 'clearContextOnly']) {
    proto[method] = async function (...args) {
      if (this._backendClosed && ['saveToHistory', 'resetOptimizedTools', 'refreshSkillsCatalog'].includes(method)) return null;
      await this._ensureBackend();
      const value = await request('agentAction', this.backendKey, method, args);
      if (value?.view) { hydrate(this, value.view); return value.result; }
      return value;
    };
  }
  proto.unsubscribeStreams = function () {
    views.delete(this);
    if (!this._backendClosed && this.ephemeral && this.backendKey) request('close', this.backendKey).catch(console.error);
  };
  proto.agentLoop = function () { throw new Error('Agent execution is owned by the backend'); };
  const localSchemas = proto.getRuntimeToolSchemas;
  proto.getRuntimeToolSchemas = function () { return this._backendToolSchemas || localSchemas.call(this); };
  function refreshView(a) {
    if (!a || a._backendClosed || !a.backendKey) return Promise.resolve(null);
    return readView(a.backendKey).then(view => {
      hydrate(a, view);
      window.CibypCompactionUI?.refresh();
      return view;
    });
  }
  // Coalesce event bursts per agent. Explicit activation and send requests still
  // read a fresh snapshot immediately. A change during a read gets one trailing read.
  const pendingRefresh = new WeakMap();
  let leavingPage = false;
  window.addEventListener?.('pagehide', () => {
    leavingPage = true;
    for (const view of views) {
      clearTimeout(pendingRefresh.get(view)?.timer);
      pendingRefresh.delete(view);
    }
  });
  window.addEventListener?.('pageshow', () => { leavingPage = false; });
  function scheduleRefresh(a, replaced = false) {
    if (leavingPage || a._backendClosed) return;
    const pending = pendingRefresh.get(a);
    if (pending) {
      pending.dirty = pending.reading;
      pending.replaced ||= replaced;
      // A terminal status or edit supersedes the streaming throttle.
      if (pending.delayed && !pending.reading && (!a.running || replaced)) {
        clearTimeout(pending.timer);
        pending.run();
      }
      return;
    }
    const state = { reading: false, dirty: false, replaced };
    pendingRefresh.set(a, state);
    state.run = async () => {
      state.reading = true;
      const notify = state.replaced;
      state.replaced = false;
      try {
        const view = await refreshView(a);
        if (notify && view && !a._backendClosed) a.onMessage?.('conversation-replaced', view);
      } catch (error) {
        if (!leavingPage && !a._backendClosed) console.error('[backend] View refresh failed', error.stack || error);
      } finally {
        pendingRefresh.delete(a);
        if (state.dirty && !a._backendClosed) scheduleRefresh(a, state.replaced);
      }
    };
    const longSession = (a.contextManager.historyMessages?.length || 0) > 64;
    state.delayed = a.running && !replaced && longSession;
    state.timer = setTimeout(state.run, state.delayed ? 360 : 24);
  }
  function dispatchBackendEvent(a, event, opts = {}) {
    if (!a || !event || a._backendClosed) return;
    if (event.type === 'session-closed') { a._backendClosed = true; a.running = false; views.delete(a); return; }
    if (event.type === 'agent-message') {
      if (event.messageType === 'message-stored') {
        window.CibypMessages?.admitted(a, event.data);
        if (!opts.fromReplay) scheduleRefresh(a);
        return;
      }
      if (event.messageType === 'context-compaction') {
        a._compactionState = event.data;
        window.CibypCompactionUI?.refresh();
      }
      a.onMessage?.(event.messageType, event.data);
      const session = window.__sessionManager?.getByAgent(a);
      if (!opts.fromReplay && window.VoiceUI && (!session || session.active)) {
        if (event.messageType === 'stream-chunk' && event.data?.content) window.VoiceUI.feedStreamChunk(event.data.content);
        if (event.messageType === 'stream-end') window.VoiceUI.feedStreamEnd(event.data?.content || null);
      }
    }
    else if (event.type === 'message' && event.role === 'user' && !consumeLocalUserEcho(a, event.content)) a.onMessage?.('user', { content: event.content, attachments: event.attachments, quote: event.quote, excludedTopics: event.excludedTopics });
    else if (event.type === 'tool-call') {
      let result = event.result; try { result = JSON.parse(result); } catch { /* Plain text result. */ }
      a.onToolCall?.(event.name, event.args, event.status === 'running' ? 'calling' : event.status, result, event.callId);
      if (!opts.fromReplay && (event.status === 'done' || event.status === 'denied' || event.status === 'error')) {
        scheduleRefresh(a);
      }
    } else if (event.type === 'title') { a.conversationTitle = event.title; a.onTitleChange?.(event.title); }
    else if (event.type === 'temporary') { a.ephemeral = event.temporary === true; a.temporaryMode = event.temporary === true; window.CibypTempChat?.sync?.(); }
    else if (event.type === 'status') {
      a.running = event.status === 'running';
      if (a.running) { a._preparingMessage = false; a._runStartedAt ||= Date.now(); }
      else a._runStartedAt = null;
      a.onStatusChange?.(a.running ? 'working' : event.status);
    }
    else if (event.type === 'notification' && event.notificationType === 'toast') window.showToast?.(event.payload?.message, event.payload?.type, event.payload?.duration);
    if (!opts.fromReplay && ['status', 'usage', 'view-changed', 'context-compaction', 'messages-deleted'].includes(event.type)) {
      scheduleRefresh(a, event.type === 'messages-deleted');
    }
  }
  window.api.onBackendEvent(event => {
    for (const a of views) {
      if (event.key !== a.backendKey) continue;
      if (event.type === 'session-closed') { a._backendClosed = true; a.running = false; views.delete(a); continue; }
      const session = window.__sessionManager?.getByAgent(a);
      if (session && session._replaying) {
        if (!Array.isArray(session._replayQueue)) session._replayQueue = [];
        session._replayQueue.push(event);
        continue;
      }
      dispatchBackendEvent(a, event);
    }
  });
  window.CibypBackendViews = { hydrate, request, views, refreshView, dispatchEvent: dispatchBackendEvent };
})();
