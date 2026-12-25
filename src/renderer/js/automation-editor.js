/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 * Copyright (c) 2026 B5-Software
 *
 * 自动化任务编辑器窗口：IDE 风格，主题实时跟随主窗口。
 */

(function () {
  'use strict';

  const api = window.automationEditorAPI;
  const $ = (id) => document.getElementById(id);
  let monacoReady = null;
  let monacoEditor = null;
  let currentTask = null;
  let dirty = false;
  let validateTimer = null;

  const initialId = new URLSearchParams(location.search).get('id') || null;

  function setDirty(v) {
    dirty = !!v;
    $('ae-dirty')?.classList.toggle('hidden', !dirty);
    const title = $('ae-title');
    if (title) {
      const name = ($('ae-name')?.value || '').trim() || window.t('js.automationeditor.91234e26');
      title.textContent = `${name}${dirty ? ' •' : ''}`;
    }
  }

  function cssVar(name, fallback) {
    const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
    return v || fallback;
  }

  function colorWithAlpha(color, alpha) { return window.EditorColors.withAlpha(color, alpha); }
  function normalizeMonacoColor(color) { return window.EditorColors.hex(color); }

  function applyCssTheme(theme, shouldUseDarkColors) {
    // 与 subapp-theme.js 的 applyThemeToDoc 对齐：强调色 6 变量 + 背景亮度推导 + 文本派生，
    // 保证 automation-editor.css 引用的全部变量（含 --bg-secondary/--text-secondary 等）都有值
    const t = theme && typeof theme === 'object' ? theme : {};
    document.documentElement.dataset.focusOutlines = t.focusOutlines === false ? 'off' : 'on';
    const mode = t.mode || 'system';
    let isDark;
    if (mode === 'dark') isDark = true;
    else if (mode === 'light') isDark = false;
    else isDark = shouldUseDarkColors !== undefined ? !!shouldUseDarkColors : false;
    document.documentElement.setAttribute('data-theme', isDark ? 'dark' : 'light');

    const hex2rgb = (hex) => ({
      r: parseInt(hex.slice(1, 3), 16),
      g: parseInt(hex.slice(3, 5), 16),
      b: parseInt(hex.slice(5, 7), 16)
    });
    const clamp = (v) => Math.max(0, Math.min(255, Math.round(v)));

    // 强调色（6 变量）
    const accent = /^#[0-9a-fA-F]{6}$/.test(t.accentColor || '') ? t.accentColor : (isDark ? '#6c8cff' : '#4f8cff');
    const { r: ar, g: ag, b: ab } = hex2rgb(accent);
    const root = document.documentElement.style;
    root.setProperty('--accent', accent);
    root.setProperty('--accent-light', `rgb(${clamp(ar + 40)}, ${clamp(ag + 40)}, ${clamp(ab + 40)})`);
    root.setProperty('--accent-dark', `rgb(${clamp(ar - 30)}, ${clamp(ag - 30)}, ${clamp(ab - 30)})`);
    root.setProperty('--accent-bg', `rgba(${ar}, ${ag}, ${ab}, 0.08)`);
    root.setProperty('--accent-bg-hover', `rgba(${ar}, ${ag}, ${ab}, 0.14)`);
    root.setProperty('--accent-rgb', `${ar},${ag},${ab}`);

    // 背景色（4 变量，按亮度推导层级）
    const bg = /^#[0-9a-fA-F]{6}$/.test(t.backgroundColor || '') ? t.backgroundColor : (isDark ? '#17181d' : '#f5f7fa');
    const { r: br, g: bgc, b: bb } = hex2rgb(bg);
    const lum = (0.299 * br + 0.587 * bgc + 0.114 * bb) / 255;
    const dark = lum < 0.5;
    root.setProperty('--bg-primary', bg);
    if (dark) {
      root.setProperty('--bg-secondary', `rgb(${clamp(br + 20)}, ${clamp(bgc + 20)}, ${clamp(bb + 20)})`);
      root.setProperty('--bg-tertiary', `rgb(${clamp(br + 30)}, ${clamp(bgc + 30)}, ${clamp(bb + 30)})`);
      root.setProperty('--bg-hover', `rgb(${clamp(br + 40)}, ${clamp(bgc + 40)}, ${clamp(bb + 40)})`);
    } else {
      root.setProperty('--bg-secondary', `rgb(${clamp(br - 10)}, ${clamp(bgc - 10)}, ${clamp(bb - 10)})`);
      root.setProperty('--bg-tertiary', `rgb(${clamp(br - 20)}, ${clamp(bgc - 20)}, ${clamp(bb - 20)})`);
      root.setProperty('--bg-hover', `rgb(${clamp(br - 5)}, ${clamp(bgc - 5)}, ${clamp(bb - 5)})`);
    }

    // 文本 / 边框 / 状态色（按模式派生）
    if (dark) {
      root.setProperty('--text-primary', '#e8eaf2');
      root.setProperty('--text-secondary', '#a8adbf');
      root.setProperty('--text-tertiary', '#7d8296');
      root.setProperty('--border', '#33364a');
      root.setProperty('--danger', '#ff6b5e');
      root.setProperty('--success', '#3ddc84');
    } else {
      root.setProperty('--text-primary', '#1a1a2e');
      root.setProperty('--text-secondary', '#5a5a7a');
      root.setProperty('--text-tertiary', '#8a8aaa');
      root.setProperty('--border', '#e2e6ee');
      root.setProperty('--danger', '#e74c3c');
      root.setProperty('--success', '#27ae60');
    }
    applyMonacoTheme();
  }

  function defineMonacoTheme() {
    if (!window.monaco) return;
    const isDark = document.documentElement.getAttribute('data-theme') === 'dark';
    const accent = normalizeMonacoColor(cssVar('--accent', isDark ? '#6c8cff' : '#4f8cff'));
    const background = normalizeMonacoColor(cssVar('--bg-primary', isDark ? '#1a1a30' : '#f5f7fa'));
    const foreground = normalizeMonacoColor(cssVar('--text-primary', isDark ? '#e8e8f0' : '#1a1a2e'));
    const secondary = normalizeMonacoColor(cssVar('--text-secondary', isDark ? '#a0a0c0' : '#5a5a7a'));
    const border = normalizeMonacoColor(cssVar('--border', isDark ? '#333360' : '#e2e6ee'));
    // 当前行高亮用中性色（若用强调色，用户主题为红/粉系时会出现红色行背景）
    const lineHighlight = isDark ? '#ffffff0a' : '#00000009';
    window.monaco.editor.defineTheme('cipyp-dsl', {
      base: isDark ? 'vs-dark' : 'vs',
      inherit: true,
      rules: [
        { token: 'comment', foreground: isDark ? '#7a8ca8' : '#8590a2', fontStyle: 'italic' },
        { token: 'keyword', foreground: accent },
        { token: 'string', foreground: isDark ? '#8fd39a' : '#2e7d4f' },
        { token: 'number', foreground: isDark ? '#ffc66d' : '#b26a00' },
        { token: 'type', foreground: accent },
        { token: 'function', foreground: accent },
        { token: 'variable', foreground: isDark ? '#b8c7ff' : '#4a4a7a' }
      ],
      colors: {
        'editor.background': background,
        'editor.foreground': foreground,
        'editorLineNumber.foreground': secondary,
        'editorLineNumber.activeForeground': accent,
        'editorCursor.foreground': accent,
        ...window.EditorColors.selection(accent, isDark),
        'editor.lineHighlightBackground': lineHighlight,
        'editorLineNumber.activeBackground': lineHighlight,
        'editorIndentGuide.background1': colorWithAlpha(accent, 0.14),
        'editorIndentGuide.activeBackground1': colorWithAlpha(accent, 0.32),
        'editorWidget.background': background,
        'editorWidget.border': border,
        'editorSuggestWidget.background': background,
        'editorSuggestWidget.border': border,
        'editorSuggestWidget.selectedBackground': colorWithAlpha(accent, 0.18),
        'scrollbarSlider.background': colorWithAlpha(accent, 0.22),
        'scrollbarSlider.hoverBackground': colorWithAlpha(accent, 0.32),
        'editorGutter.background': background
      }
    });
  }

  function applyMonacoTheme() {
    if (!window.monaco || !monacoEditor) return;
    defineMonacoTheme();
    monacoEditor.updateOptions({ theme: 'cipyp-dsl' });
  }

  function ensureMonaco() {
    if (monacoReady) return monacoReady;
    monacoReady = new Promise((resolve, reject) => {
      if (typeof require === 'undefined' || !require.config) { reject(new Error(window.t('js.automationeditor.9c4ed4f9'))); return; }
      require.config({ paths: { vs: '../../../node_modules/monaco-editor/min/vs' } });
      window.MonacoEnvironment = {
        getWorkerUrl: function () {
          const base = new URL('../../../node_modules/monaco-editor/min/vs', location.href).href;
          const workerMain = new URL('../../../node_modules/monaco-editor/min/vs/base/worker/workerMain.js', location.href).href;
          const blob = new Blob([
            'self.MonacoEnvironment = { baseUrl: "' + base + '" };',
            'importScripts("' + workerMain + '");'
          ], { type: 'application/javascript' });
          return URL.createObjectURL(blob);
        }
      };
      require(['vs/editor/editor.main'], () => resolve(window.monaco), reject);
    });
    return monacoReady;
  }

  async function initMonaco() {
    if (monacoEditor) return monacoEditor;
    const monaco = await ensureMonaco();
    const host = $('ae-editor-host');
    if (!host) return null;
    defineMonacoTheme();
    monacoEditor = monaco.editor.create(host, {
      value: currentTask?.dsl || window.t('js.automationeditor.1efd5da0'),
      language: 'javascript',
      theme: 'cipyp-dsl',
      automaticLayout: true,
      minimap: { enabled: true, maxColumn: 80 },
      fontSize: 13,
      fontLigatures: true,
      tabSize: 2,
      scrollBeyondLastLine: false,
      padding: { top: 10, bottom: 10 },
      bracketPairColorization: { enabled: true },
      renderWhitespace: 'selection',
      smoothScrolling: true,
      cursorSmoothCaretAnimation: 'on'
    });
    monacoEditor.onDidChangeModelContent(() => {
      setDirty(true);
      scheduleValidate();
    });
    monacoEditor.onDidChangeCursorPosition((e) => {
      const el = $('ae-status-pos');
      if (el) el.textContent = `Ln ${e.position.lineNumber}, Col ${e.position.column}`;
    });
    monacoEditor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => save());
    monacoEditor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter, () => testRender());
    return monacoEditor;
  }

  function renderTriggerConfig(type) {
    const host = $('ae-trigger-config');
    if (!host) return;
    const cfg = currentTask?.trigger?.config || {};
    if (type === 'schedule') {
      host.innerHTML = `
        <label class="ae-field">
          <span class="ae-label">cron${window.t('js.automationeditor.0bf4bc6f')}</span>
          <input type="text" id="ae-cron" placeholder="*/5 * * * *" value="${escapeAttr(cfg.cron || '*/5 * * * *')}">
        </label>
        <p class="ae-hint">${window.t('js.automationeditor.fac76412')}<code>*/5 * * * *</code> ${window.t('js.11budgetpricing.7757f757')} 5 ${window.t('js.automationeditor.8c38ab73')}<code>0 9 * * 1-5</code> ${window.t('js.automationeditor.27b4a6ae')} 9 ${window.t('js.automationeditor.93f6e815')}</p>`;
    } else if (type === 'notification') {
      host.innerHTML = `
        <div class="ae-config-grid">
          <label class="ae-field full">
            <span class="ae-label">${window.t('js.automationeditor.b7b4290e')}</span>
            <select id="ae-notif-kind">
              <option value="any" ${cfg.kind === 'any' ? 'selected' : ''}>${window.t('js.automationeditor.623a8d38')}</option>
              <option value="sessionDone" ${cfg.kind === 'sessionDone' ? 'selected' : ''}>${window.t('js.automationeditor.8af295d0')}</option>
              <option value="sessionError" ${cfg.kind === 'sessionError' ? 'selected' : ''}>${window.t('js.automationeditor.15da88f2')}</option>
              <option value="approval" ${cfg.kind === 'approval' ? 'selected' : ''}>${window.t('v3.bridge.db942675')}</option>
              <option value="other" ${cfg.kind === 'other' ? 'selected' : ''}>${window.t('v3.ui.1a26edf9')}</option>
            </select>
          </label>
          <label class="ae-field">
            <span class="ae-label">${window.t('js.automationeditor.453279e9')}</span>
            <input type="text" id="ae-notif-title" value="${escapeAttr(cfg.titleRegex || '')}" placeholder=".*${window.t('ui.tools.completed')}.*">
          </label>
          <label class="ae-field">
            <span class="ae-label">${window.t('js.automationeditor.c5ea6edd')}</span>
            <input type="text" id="ae-notif-body" value="${escapeAttr(cfg.bodyRegex || '')}" placeholder=".*${window.t('ui.tools.failed')}.*">
          </label>
        </div>`;
    } else {
      host.innerHTML = `
        <p class="ae-hint">${window.t('js.automationeditor.1081dd29')} <code>127.0.0.1:8765</code>).</p>
        <pre style="font-size:11px;background:var(--ae-bg);padding:8px;border-radius:8px;overflow:auto">POST /trigger/{id}
Authorization: Bearer &lt;token&gt;
Content-Type: application/json

{"${window.t('js.automationeditor.623a8d38')}":"JSON ${window.t('js.automationeditor.47718a75')} DSL args"}</pre>`;
    }
    host.querySelectorAll('input, select').forEach((el) => {
      el.addEventListener('input', () => setDirty(true));
      el.addEventListener('change', () => setDirty(true));
    });
  }

  function escapeAttr(s) {
    return String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  }

  function collectTask() {
    const type = $('ae-trigger-type')?.value || 'schedule';
    let config = {};
    if (type === 'schedule') config = { cron: ($('ae-cron')?.value || '').trim() };
    if (type === 'notification') {
      config = {
        kind: $('ae-notif-kind')?.value || 'any',
        titleRegex: ($('ae-notif-title')?.value || '').trim(),
        bodyRegex: ($('ae-notif-body')?.value || '').trim()
      };
    }
    return {
      id: currentTask?.id || undefined,
      name: ($('ae-name')?.value || '').trim() || window.t('js.automationeditor.91234e26'),
      enabled: $('ae-enabled')?.checked !== false,
      trigger: { type, config },
      delivery: { mode: ['continue', 'superagent'].includes($('ae-delivery-mode')?.value) ? $('ae-delivery-mode').value : 'new' },
      dsl: monacoEditor ? monacoEditor.getValue() : '',
      runCount: currentTask?.runCount || 0,
      lastRunAt: currentTask?.lastRunAt || null,
      lastError: currentTask?.lastError || null
    };
  }

  function showOutput(text, kind) {
    const out = $('ae-output');
    const body = $('ae-output-body');
    if (!out || !body) return;
    out.classList.remove('hidden');
    body.textContent = text || '';
    body.style.color = kind === 'error' ? 'var(--ae-danger)' : 'var(--ae-text)';
  }

  function setValid(ok, message) {
    const el = $('ae-status-valid');
    if (!el) return;
    el.classList.toggle('ae-valid', ok);
    el.classList.toggle('ae-invalid', !ok);
    el.innerHTML = ok
      ? window.t('js.automationeditor.9b036a88')
      : `<i class="fa-solid fa-circle-xmark"></i> ${escapeAttr(message || window.t('js.automationeditor.83f5670f'))}`;
  }

  async function scheduleValidate() {
    clearTimeout(validateTimer);
    validateTimer = setTimeout(async () => {
      const r = await api.testTask(collectTask(), {});
      if (r && r.ok) {
        setValid(true);
      } else {
        setValid(false, (r && r.error) || window.t('js.automationeditor.b164ae2a'));
      }
    }, 500);
  }

  async function save() {
    const task = collectTask();
    if (task.trigger.type === 'schedule' && !/^\S+\s+\S+\s+\S+\s+\S+\s+\S+$/.test(task.trigger.config.cron)) {
      showOutput(window.t('js.automationeditor.fe1f8e42'), 'error');
      return;
    }
    const r = await api.saveTask(task);
    if (!r.ok) { showOutput(r.error || window.t('ui.mcp.saveFailed'), 'error'); return; }
    currentTask = r.task;
    refreshMeta();
    setDirty(false);
    showOutput(window.t('js.automationeditor.6f6311c2') + (currentTask.name || window.t('js.automationeditor.91234e26')), 'ok');
  }

  async function testRender() {
    const r = await api.testTask(collectTask(), {});
    if (r.ok) {
      setValid(true);
      showOutput(window.t('js.automationeditor.3a39ab40') + (r.result?.prompt || ''), 'ok');
    } else {
      setValid(false, r.error);
      showOutput(r.error || window.t('js.automationeditor.b164ae2a'), 'error');
    }
  }

  async function runNow() {
    if (dirty) await save();
    if (!currentTask?.id) return;
    const r = await api.runTask(currentTask.id, {});
    showOutput(r.ok
      ? window.t('js.automationeditor.93f7e821', { p0: r.result?.sessionKey || '—' })
      : (r.error || window.t('js.01automationpage.9746cfc7')), r.ok ? 'ok' : 'error');
  }

  function refreshMeta() {
    const t = currentTask || {};
    $('ae-run-count').textContent = String(t.runCount || 0);
    $('ae-last-run').textContent = t.lastRunAt ? new Date(t.lastRunAt).toLocaleString() : '—';
    $('ae-task-id').textContent = t.id || '—';
    const err = $('ae-last-error');
    if (err) {
      err.classList.toggle('hidden', !t.lastError);
      err.textContent = t.lastError || '';
    }
    $('ae-tab-name').textContent = `${t.id || 'new'}.dsl`;
    setDirty(false);
  }

  async function loadTask(id) {
    if (id) {
      const r = await api.getTask(id);
      if (r.ok) currentTask = r.task;
    }
    if (!currentTask) {
      currentTask = {
        name: '', enabled: true,
        trigger: { type: 'schedule', config: { cron: '*/5 * * * *' } },
        delivery: { mode: 'new' },
        dsl: window.t('js.automationeditor.1efd5da0')
      };
    }
    $('ae-name').value = currentTask.name || '';
    $('ae-enabled').checked = !!currentTask.enabled;
    $('ae-trigger-type').value = currentTask.trigger?.type || 'schedule';
    renderTriggerConfig(currentTask.trigger?.type || 'schedule');
    const deliverySel = $('ae-delivery-mode');
    if (deliverySel) deliverySel.value = ['continue', 'superagent'].includes(currentTask.delivery?.mode) ? currentTask.delivery.mode : 'new';
    if (monacoEditor) monacoEditor.setValue(currentTask.dsl || '');
    refreshMeta();
  }

  function bindEvents() {
    ['ae-name'].forEach((id) => $(id)?.addEventListener('input', () => setDirty(true)));
    $('ae-enabled')?.addEventListener('change', () => setDirty(true));
    $('ae-delivery-mode')?.addEventListener('change', () => setDirty(true));
    $('ae-trigger-type')?.addEventListener('change', (e) => {
      setDirty(true);
      renderTriggerConfig(e.target.value);
    });
    $('btn-save')?.addEventListener('click', save);
    $('btn-test')?.addEventListener('click', testRender);
    $('btn-run')?.addEventListener('click', runNow);
    $('btn-copy-task-id')?.addEventListener('click', async () => {
      const id = currentTask?.id;
      if (!id) { showOutput(window.t('js.automationeditor.f45be7c7'), 'error'); return; }
      try {
        await navigator.clipboard.writeText(String(id));
        showOutput(window.t('js.automationeditor.e7c2a6f7') + id, 'ok');
      } catch {
        showOutput(window.t('js.automationeditor.f13ae111'), 'error');
      }
    });
    $('btn-close-output')?.addEventListener('click', () => $('ae-output')?.classList.add('hidden'));
    // 文档按钮：窗口内浮层展示（自动化与 DSL / HTTP 信号接口）
    const openDoc = async (topic, title) => {
      const overlay = $('ae-doc-overlay');
      const body = $('ae-doc-body');
      const titleEl = $('ae-doc-title');
      if (!overlay || !body) return;
      if (titleEl) titleEl.innerHTML = '<i class="fa-solid fa-book"></i> ' + title;
      body.textContent = window.t('js.automationeditor.300ee3de');
      overlay.classList.remove('hidden');
      try {
        const r = await api.getGuide(topic);
        body.textContent = (r && r.ok) ? (r.guide || window.t('js.automationeditor.c6db2737')) : ((r && r.error) || window.t('js.automationeditor.f7ab13b9'));
      } catch (e) {
        body.textContent = window.t('js.automationeditor.7d7864e5') + e.message;
      }
    };
    $('ae-doc-link')?.addEventListener('click', (e) => { e.preventDefault(); openDoc('all', window.t('html.automationeditor.b47adf1a')); });
    $('ae-doc-http')?.addEventListener('click', (e) => { e.preventDefault(); openDoc('http', window.t('html.automationeditor.70f38757')); });
    $('btn-close-doc')?.addEventListener('click', () => $('ae-doc-overlay')?.classList.add('hidden'));
    (() => {
      const overlay = $('ae-doc-overlay');
      if (!overlay) return;
      const hide = () => overlay.classList.add('hidden');
      let downOnBackdrop = false;
      overlay.addEventListener('mousedown', (e) => { downOnBackdrop = e.target === overlay; });
      overlay.addEventListener('mouseup', (e) => {
        const shouldClose = downOnBackdrop && e.target === overlay;
        downOnBackdrop = false;
        if (shouldClose) hide();
      });
    })();
    $('btn-close')?.addEventListener('click', async () => {
      if (dirty && !window.confirm(window.t('js.automationeditor.5289d811'))) return;
      api.closeWindow();
    });
    window.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); save(); }
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); testRender(); }
    });
    api.onOpenRequest((payload) => {
      if (payload && payload.id) loadTask(payload.id);
    });
    api.onThemeApply(({ theme, shouldUseDarkColors }) => applyCssTheme(theme, shouldUseDarkColors));
    api.onThemeChanged(({ shouldUseDarkColors }) => applyCssTheme(null, shouldUseDarkColors));
  }

  async function init() {
    bindEvents();
    await loadTask(initialId);
    await initMonaco();
    // 初始主题：theme:get 现在返回完整 theme（accent/bg），打开即跟随主程序
    try {
      const t = await api.getTheme();
      applyCssTheme(t && t.theme, t && t.shouldUseDarkColors);
    } catch { applyCssTheme(null, undefined); }
  }

  init().catch((e) => {
    showOutput(window.t('js.45vmsettings.a7173d6c') + (e && e.message ? e.message : String(e)), 'error');
  });
})();
