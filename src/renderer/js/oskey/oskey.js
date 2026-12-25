/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 * Copyright (c) 2026 B5-Software
 * This file is part of Could I Be Your Partner.
 *
 * 屏幕软键盘核心：悬浮键盘 + 候选条 + 焦点追踪 + 文本注入。
 * - 自动识别聚焦的 input/textarea/contenteditable
 * - 中文（雾凇拼音词库）/ 英文 / 德文 输入模式
 * - 通过 window.api 与设置页、WebUI 同步
 */
(function (global) {
  'use strict';

  const DEFAULT_SETTINGS = {
    enabled: false,
    mode: 'zh',           // 默认输入模式 zh / en / de
    candidateCount: 9,
    opacity: 1,           // 键盘整体透明度 0.2-1（默认不透明）
    schema: 'quanpin',    // RIME 输入方案：quanpin / xiaohe / zrm / ms
    fuzzyPinyin: true,    // RIME 模糊音开关
    userDict: true,       // RIME UserDB 自学习词频开关
  };

  const SCHEMA_ORDER = ['quanpin', 'xiaohe', 'zrm', 'ms'];
  const SCHEMA_SHORT_LABELS = {
    quanpin: window.t('v3.ui.8dbae6e6'),
    xiaohe: window.t('v3.ui.308a2c62'),
    zrm: window.t('v3.ui.b7a04b12'),
    ms: window.t('v3.ui.4d2f8c7f'),
  };

  const LAYOUTS = {
    zh: [
      ['q', 'w', 'e', 'r', 't', 'y', 'u', 'i', 'o', 'p'],
      ['a', 's', 'd', 'f', 'g', 'h', 'j', 'k', 'l'],
      ['z', 'x', 'c', 'v', 'b', 'n', 'm'],
    ],
    en: [
      ['q', 'w', 'e', 'r', 't', 'y', 'u', 'i', 'o', 'p'],
      ['a', 's', 'd', 'f', 'g', 'h', 'j', 'k', 'l'],
      ['z', 'x', 'c', 'v', 'b', 'n', 'm'],
    ],
    de: [
      ['q', 'w', 'e', 'r', 't', 'z', 'u', 'i', 'o', 'p'],
      ['a', 's', 'd', 'f', 'g', 'h', 'j', 'k', 'l', 'ö'],
      ['y', 'x', 'c', 'v', 'b', 'n', 'm', 'ä', 'ü', 'ß'],
    ],
  };

  // 大写映射（德语变音符；ß 用正式大写 ẞ）
  const DE_UPPER = { 'ä': 'Ä', 'ö': 'Ö', 'ü': 'Ü', 'ß': 'ẞ' };
  const upperKey = (s) => (s.length === 1 ? (DE_UPPER[s] || s.toUpperCase()) : s);

  // 数字 / 符号键盘
  const NUM_LAYOUT = [
    ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0'],
    ['-', '/', ':', ';', '(', ')', '€', '&', '@', '"'],
    ['.', ',', '?', '!', "'", '¿', '¡', '#'],
  ];
  const SYM_LAYOUT = [
    ['[', ']', '{', '}', '#', '%', '^', '*', '+', '='],
    ['_', '\\', '|', '~', '<', '>', '€', '£', '¥', '·'],
    ['.', ',', '?', '!', "'", '"', '(', ')'],
  ];

  function OskCore() {
    this.settings = Object.assign({}, DEFAULT_SETTINGS);
    this.ime = new global.OskIme();
    this.visible = false;
    this.dictLoaded = false;
    this._focused = null;
    this._root = null;
    this._candBar = null;
    this._keyboard = null;
    this._modeBtn = null;
    this._dictPromise = null;
    this._stateAttr = {};
    this._numPad = false;         // 数字/符号键盘是否显示
    this._symPad = false;         // 数字键盘内二级符号页

    this.ime.onChange = (state) => this._onImeChange(state);
  }

  /* ---------- 初始化 ---------- */

  OskCore.prototype.init = async function () {
    if (this._root) return;
    this._buildDom();
    this._bindFocusTracking();
    window.addEventListener('languagechange', () => this._refreshI18n());
    await this._loadSettings();
    this._restoreGeometry();
    if (this.settings.enabled) {
      this._ensureDict().catch(() => {});
      this.show();
    }
  };

  OskCore.prototype._loadSettings = async function () {
    try {
      if (global.window?.api?.getSettings) {
        const s = await global.window.api.getSettings();
        if (s && s.ime) this.settings = Object.assign({}, DEFAULT_SETTINGS, s.ime);
      }
    } catch (_) { /* 忽略：子页面可能无 getSettings */ }
    this.ime.setMaxCandidates(this.settings.candidateCount);
    this.ime.setMode(this.settings.mode);
    this._syncEngineConfig();
    this._applyStyleSettings();
  };

  OskCore.prototype._syncEngineConfig = function () {
    const engine = global.ImeEngineInstance;
    if (engine && typeof engine.configure === 'function') {
      engine.configure({
        schema: this.settings.schema || 'quanpin',
        fuzzyPinyin: this.settings.fuzzyPinyin !== false,
        userDict: this.settings.userDict !== false,
      });
    }
    this._refreshSchemaBtn();
  };

  // 应用透明度 / 高斯模糊到键盘面板
  OskCore.prototype._applyStyleSettings = function () {
    if (!this._root) return;
    this._root.style.setProperty('--oskey-opacity',
      String(Math.max(0.2, Math.min(1, parseFloat(this.settings.opacity) || 1))));
  };

  /* ---------- 字典加载（优先解压 assets/ime/ime-dict-zh.json.gz，回退 .js） ---------- */

  OskCore.prototype._ensureDict = function () {
    if (this.dictLoaded || (this.ime.mode !== 'zh' && this._latinLoaded)) return Promise.resolve(true);
    if (this._dictPromise) return this._dictPromise;

    const loadScript = (src) => new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = src;
      script.onload = () => { script.remove(); resolve(true); };
      script.onerror = () => { script.remove(); reject(new Error('dict load failed: ' + src)); };
      document.head.appendChild(script);
    });

    const loadZhDict = async () => {
      if (global.ImeZhDict) {
        global.ImeEngineInstance.initZh(global.ImeZhDict);
        return true;
      }
      // 1. Prefer main-process IPC loader: works reliably in packaged file:// Electron builds
      //    where fetch('file:///...ime-dict-zh.json.gz') is blocked by Chromium/CSP and .js is excluded.
      if (global.api && typeof global.api.imeLoadDict === 'function') {
        try {
          const res = await global.api.imeLoadDict('zh');
          if (res && res.ok && typeof res.json === 'string' && res.json.length > 0) {
            const data = JSON.parse(res.json);
            global.ImeZhDict = data;
            global.ImeEngineInstance.initZh(data);
            return true;
          }
        } catch (_) {
          /* Fall through to HTTP fetch / script fallback */
        }
      }
      // 2. HTTP/WebUI path: compact gzipped JSON (~17 MB vs 56 MB JS) via native DecompressionStream
      if (typeof fetch === 'function' && typeof DecompressionStream === 'function') {
        try {
          const resp = await fetch('../../../assets/ime/ime-dict-zh.json.gz');
          if (resp.ok && resp.body) {
            const decompressed = resp.body.pipeThrough(new DecompressionStream('gzip'));
            const text = await new Response(decompressed).text();
            const data = JSON.parse(text);
            global.ImeZhDict = data;
            global.ImeEngineInstance.initZh(data);
            return true;
          }
        } catch (_) {
          /* Fall back to uncompressed JS in dev environments without .json.gz */
        }
      }
      // 3. Dev fallback: uncompressed JS dictionary
      await loadScript('../../../assets/ime/ime-dict-zh.js');
      if (global.ImeZhDict) {
        global.ImeEngineInstance.initZh(global.ImeZhDict);
        return true;
      }
      return false;
    };

    const auxFiles = [
      ['../../../assets/ime/ime-dict-en.js', 'ImeEnWords', (d) => global.ImeEngineInstance.initEn(d)],
      ['../../../assets/ime/ime-dict-de.js', 'ImeDeWords', (d) => global.ImeEngineInstance.initDe(d)],
    ];

    const chinese = this.ime.mode === 'zh';
    this._dictPromise = Promise.all([
      chinese && loadZhDict(),
      ...auxFiles.filter(f => !global[f[1]]).map((f) => loadScript(f[0]).then(() => {
        const data = global[f[1]];
        if (data) f[2](data);
      }).catch(() => false)),
    ])
      .then(() => {
        this.dictLoaded = !!global.ImeZhDict;
        this._latinLoaded = !!global.ImeEnWords && !!global.ImeDeWords;
        this._dictPromise = null;
        if (!this.visible) this._releaseDict();
        else if (!chinese && this.ime.mode === 'zh') return this._ensureDict();
        return this.ime.mode === 'zh' ? this.dictLoaded : this._latinLoaded;
      })
      .catch((err) => { this._dictPromise = null; throw err; });
    return this._dictPromise;
  };

  /* ---------- DOM 构建 ---------- */

  OskCore.prototype._buildDom = function () {
    const cssId = 'oskey-css';
    if (!document.getElementById(cssId)) {
      const link = document.createElement('link');
      link.id = cssId;
      link.rel = 'stylesheet';
      link.href = '../css/oskey.css';
      document.head.appendChild(link);
    }

    const root = document.createElement('div');
    root.id = 'oskey';
    root.className = 'oskey hidden';
    root.innerHTML =
      '<div class="oskey-titlebar" id="oskey-titlebar">' +
        '<span class="oskey-title">' + this._L('oskey.title', window.t('v3.ui.6f29d85a')) + '</span>' +
        '<div class="oskey-func-group">' +
          window.t('js.oskey.6e1463b8') +
          window.t('js.oskey.5d75fd9f') +
          '<button type="button" class="oskey-func" data-act="backspace" id="oskey-backspace" title="' + this._L('oskey.backspace', window.t('js.oskey.1d9911c0')) + '"><i class="fa-solid fa-delete-left"></i></button>' +
          '<button type="button" class="oskey-func" data-act="clear" title="' + this._L('oskey.clear', window.t('cad.btn.clearConsole')) + '"><i class="fa-solid fa-eraser"></i></button>' +
          '<button type="button" class="oskey-func" data-act="close" title="' + this._L('oskey.close', window.t('ui.common.close')) + '"><i class="fa-solid fa-xmark"></i></button>' +
        '</div>' +
      '</div>' +
      '<div class="oskey-candidate-bar" id="oskey-candidates">' +
        '<div class="oskey-buffer" id="oskey-buffer"></div>' +
        '<div class="oskey-cand-list" id="oskey-cand-list"></div>' +
        '<div class="oskey-page-nav" id="oskey-page-nav">' +
          window.t('js.oskey.a59b09be') +
          window.t('js.oskey.ab2d667d') +
        '</div>' +
      '</div>' +
      '<div class="oskey-keyboard">' +
        '<div class="oskey-rows" id="oskey-rows"></div>' +
        '<div class="oskey-nav-row">' +
          '<button type="button" class="oskey-key oskey-key-pad" data-act="numpad" id="oskey-numpad">?123</button>' +
          '<button type="button" class="oskey-key oskey-key-shift" data-act="shift" id="oskey-shift"><i class="fa-solid fa-arrow-up"></i></button>' +
          window.t('js.oskey.6ff7d25b') +
          '<button type="button" class="oskey-key oskey-key-space" data-act="space" id="oskey-space">' + this._L('oskey.space', window.t('v3.ui.816bea70')) + '</button>' +
          '<button type="button" class="oskey-key oskey-key-enter" data-act="enter" title="' + this._L('oskey.enter', window.t('js.oskey.9809a2ca')) + '"><i class="fa-solid fa-arrow-turn-down"></i></button>' +
        '</div>' +
      '</div>' +
      '<div class="oskey-resize-handle" id="oskey-resize-handle" title="' + this._L('oskey.resize', window.t('js.oskey.3ec045e0')) + '"></div>';
    document.body.appendChild(root);

    this._root = root;
    this._candBar = root.querySelector('#oskey-candidates');
    this._keyboard = root.querySelector('#oskey-rows');
    this._modeBtn = root.querySelector('#oskey-mode');

    this._buildLayout();
    this._bindDragResize();
    this._applyStyleSettings();

    root.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      const el = e.target.closest('[data-act]');
      if (!el) return;
      const act = el.getAttribute('data-act');
      const letter = el.getAttribute('data-key');
      this._handleAction(act, letter);
    });

    // 候选条点击（左键选词，右键遗忘用户自学习词条）
    this._candBar.addEventListener('pointerdown', (e) => {
      const item = e.target.closest('.oskey-cand-item');
      if (item && e.button === 0) {
        e.preventDefault();
        const idx = parseInt(item.getAttribute('data-idx'), 10);
        this._commitCandidate(idx);
      }
    });
    this._candBar.addEventListener('contextmenu', (e) => {
      const item = e.target.closest('.oskey-cand-item');
      if (!item) return;
      e.preventDefault();
      const idx = parseInt(item.getAttribute('data-idx'), 10);
      if (this.ime.forgetCandidate && this.ime.forgetCandidate(idx)) {
        global.showToast?.(window.t('js.oskey.1a0dc390'), 'info', 1800);
      }
    });
  };

  /* ---------- 国际化 ---------- */

  // 有 t()（i18n.js）时翻译，否则用中文回退文本
  OskCore.prototype._L = function (key, fallback) {
    return (typeof t === 'function') ? t(key, fallback) : fallback;
  };

  // 语言切换后刷新软键盘可翻译文案
  OskCore.prototype._refreshI18n = function () {
    if (!this._root) return;
    const title = this._root.querySelector('.oskey-title');
    if (title) title.textContent = this._L('oskey.title', window.t('v3.ui.6f29d85a'));
    const space = this._root.querySelector('#oskey-space');
    if (space) space.textContent = this._L('oskey.space', window.t('v3.ui.816bea70'));
    const bs = this._root.querySelector('[data-act="backspace"]');
    if (bs) bs.setAttribute('title', this._L('oskey.backspace', window.t('js.oskey.1d9911c0')));
    const clear = this._root.querySelector('[data-act="clear"]');
    if (clear) clear.setAttribute('title', this._L('oskey.clear', window.t('cad.btn.clearConsole')));
    const close = this._root.querySelector('[data-act="close"]');
    if (close) close.setAttribute('title', this._L('oskey.close', window.t('ui.common.close')));
    const enter = this._root.querySelector('[data-act="enter"]');
    if (enter) enter.setAttribute('title', this._L('oskey.enter', window.t('js.oskey.9809a2ca')));
    const handle = this._root.querySelector('#oskey-resize-handle');
    if (handle) handle.setAttribute('title', this._L('oskey.resize', window.t('js.oskey.3ec045e0')));
  };

  /* ---------- 拖拽移动 / 缩放 ---------- */

  OskCore.prototype._bindDragResize = function () {
    const root = this._root;
    if (!root) return;

    // 标题栏拖拽移动
    const titlebar = root.querySelector('#oskey-titlebar');
    if (titlebar) {
      titlebar.addEventListener('pointerdown', (e) => {
        if (e.target.closest('[data-act]')) return; // 不拦截按钮
        e.preventDefault();
        const startX = e.clientX, startY = e.clientY;
        const rect = root.getBoundingClientRect();
        const startLeft = rect.left, startTop = rect.top;
        const onMove = (ev) => {
          const nl = startLeft + (ev.clientX - startX);
          const nt = startTop + (ev.clientY - startY);
          const maxL = Math.max(0, window.innerWidth - root.offsetWidth);
          const maxT = Math.max(0, window.innerHeight - root.offsetHeight);
          root.style.left = Math.max(0, Math.min(nl, maxL)) + 'px';
          root.style.top = Math.max(0, Math.min(nt, maxT)) + 'px';
          root.style.right = 'auto';
          root.style.bottom = 'auto';
        };
        const onUp = () => {
          document.removeEventListener('pointermove', onMove);
          document.removeEventListener('pointerup', onUp);
          this._saveGeometry();
        };
        document.addEventListener('pointermove', onMove);
        document.addEventListener('pointerup', onUp);
      });
    }

    // 右下角手柄缩放
    const handle = root.querySelector('#oskey-resize-handle');
    if (handle) {
      handle.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const startX = e.clientX, startY = e.clientY;
        const rect = root.getBoundingClientRect();
        const startW = rect.width, startH = rect.height;
        const onMove = (ev) => {
          const nw = Math.max(300, startW + (ev.clientX - startX));
          const nh = Math.max(220, startH + (ev.clientY - startY));
          root.style.width = Math.min(nw, window.innerWidth - rect.left - 8) + 'px';
          root.style.height = Math.min(nh, window.innerHeight - rect.top - 8) + 'px';
        };
        const onUp = () => {
          document.removeEventListener('pointermove', onMove);
          document.removeEventListener('pointerup', onUp);
          this._saveGeometry();
        };
        document.addEventListener('pointermove', onMove);
        document.addEventListener('pointerup', onUp);
      });
    }
  };

  // 位置/大小持久化（localStorage，跨页面生效；有 setSettings 时同步设置）
  OskCore.prototype._saveGeometry = function () {
    const root = this._root;
    if (!root) return;
    const r = root.getBoundingClientRect();
    const geom = { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) };
    try {
      localStorage.setItem('oskey-geom', JSON.stringify(geom));
    } catch (_) {}
    try {
      if (global.window?.api?.setSettings) {
        global.window.api.setSettings({ ime: Object.assign({}, this.settings, { geom }) });
      }
    } catch (_) {}
  };

  OskCore.prototype._restoreGeometry = function () {
    let geom = null;
    try {
      const raw = localStorage.getItem('oskey-geom');
      if (raw) geom = JSON.parse(raw);
    } catch (_) {}
    if (!geom && this.settings.geom) geom = this.settings.geom;
    if (!geom) return;
    const root = this._root;
    if (!root) return;
    const w = Math.max(300, Math.min(geom.w || 560, window.innerWidth - 16));
    const h = Math.max(220, Math.min(geom.h || 300, window.innerHeight - 16));
    root.style.width = w + 'px';
    root.style.height = h + 'px';
    if (typeof geom.x === 'number') {
      const maxL = Math.max(0, window.innerWidth - root.offsetWidth);
      root.style.left = Math.max(0, Math.min(geom.x, maxL)) + 'px';
      root.style.right = 'auto';
    }
    if (typeof geom.y === 'number') {
      const maxT = Math.max(0, window.innerHeight - root.offsetHeight);
      root.style.top = Math.max(0, Math.min(geom.y, maxT)) + 'px';
      root.style.bottom = 'auto';
    }
  };

  OskCore.prototype._buildLayout = function () {
    if (!this._keyboard) return;
    const rows = this._currentRows();
    const showShifted = this.ime.shift && !this._numPad;
    let html = '';
    for (const row of rows) {
      html += '<div class="oskey-row">';
      for (const k of row) {
        const key = String(k);
        const isDigit = this._numPad ? /^[0-9]$/.test(key) : false;
        const act = isDigit ? 'digit' : 'letter';
        const label = (this.ime.mode !== 'zh' && showShifted && /^[A-Za-z\u00C0-\u024F]$/.test(key)) ? upperKey(key) : key;
        const safeKey = key.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
        const safeLabel = label.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
        html += `<button type="button" class="oskey-key" data-key="${safeKey}" data-act="${act}">${safeLabel}</button>`;
      }
      html += '</div>';
    }
    this._keyboard.innerHTML = html;
    this._refreshModeBtn();
    this._refreshPadBtn();
  };

  // 依据当前状态返回按键行
  OskCore.prototype._currentRows = function () {
    if (this._numPad) return this._symPad ? SYM_LAYOUT : NUM_LAYOUT;
    return LAYOUTS[this.ime.mode] || LAYOUTS.zh;
  };

  // 数字/符号键盘切换：字母 → 数字 → 符号 → 字母
  OskCore.prototype._toggleNumPad = function () {
    if (!this._numPad) {
      this._numPad = true;
      this._symPad = false;
    } else if (!this._symPad) {
      this._symPad = true;
    } else {
      this._numPad = false;
      this._symPad = false;
    }
    this._buildLayout();
    this._renderIme();
  };

  OskCore.prototype._refreshPadBtn = function () {
    const btn = this._root && this._root.querySelector('#oskey-numpad');
    if (!btn) return;
    if (!this._numPad) {
      btn.textContent = '?123';
    } else if (this._symPad) {
      btn.textContent = 'abc';
    } else {
      btn.textContent = '#+=';
    }
  };

  OskCore.prototype._refreshModeBtn = function () {
    if (!this._modeBtn) return;
    const m = this.ime.mode;
    this._modeBtn.textContent = m === 'zh' ? window.t('ui.models.effort.medium') : (m === 'en' ? 'EN' : 'DE');
    this._modeBtn.setAttribute('data-mode', m);
    this._refreshSchemaBtn();
    const sepBtn = this._root && this._root.querySelector('#oskey-sep');
    if (sepBtn) sepBtn.style.display = m === 'zh' ? '' : 'none';
  };

  OskCore.prototype._refreshSchemaBtn = function () {
    const btn = this._root && this._root.querySelector('#oskey-schema');
    if (!btn) return;
    const isZh = this.ime.mode === 'zh';
    btn.style.display = isZh ? '' : 'none';
    const sc = this.settings.schema || 'quanpin';
    btn.textContent = SCHEMA_SHORT_LABELS[sc] || window.t('v3.ui.8dbae6e6');
    btn.setAttribute('data-schema', sc);
  };

  OskCore.prototype._cycleSchema = function () {
    const cur = this.settings.schema || 'quanpin';
    const next = SCHEMA_ORDER[(SCHEMA_ORDER.indexOf(cur) + 1) % SCHEMA_ORDER.length];
    this.settings.schema = next;
    this._syncEngineConfig();
    this.ime.reset();
    this._renderIme();
    try {
      if (global.window?.api?.setSettings) {
        global.window.api.setSettings({ ime: Object.assign({}, this.settings) });
      }
    } catch (_) {}
  };

  /* ---------- 焦点追踪 ---------- */

  OskCore.prototype._isEditable = function (el) {
    if (!el || !el.isConnected) return false;
    const tag = (el.tagName || '').toLowerCase();
    if (tag === 'textarea') return true;
    if (tag === 'input') {
      const t = (el.type || 'text').toLowerCase();
      return !['button', 'checkbox', 'radio', 'file', 'submit', 'range', 'color', 'hidden'].includes(t);
    }
    if (el.isContentEditable) return true;
    return false;
  };

  OskCore.prototype._bindFocusTracking = function () {
    document.addEventListener('focusin', (e) => {
      const t = e.target;
      if (this._isEditable(t)) {
        this._focused = t;
      }
    });
    document.addEventListener('focusout', (e) => {
      const t = e.target;
      if (t === this._focused) {
        // 若焦点转移到 OSK 内部，不解除
        if (e.relatedTarget && this._root && this._root.contains(e.relatedTarget)) return;
        this._focused = null;
      }
    });
  };

  OskCore.prototype._focusedEl = function () {
    const el = this._focused;
    if (el && el.isConnected && this._isEditable(el)) return el;
    const active = document.activeElement;
    if (active && this._isEditable(active)) return active;
    return null;
  };

  /* ---------- 文本注入 ---------- */

  OskCore.prototype._insertText = function (text) {
    const el = this._focusedEl();
    if (!el) return;
    if (el.isContentEditable) {
      document.execCommand('insertText', false, text);
      return;
    }
    const start = el.selectionStart ?? el.value.length;
    const end = el.selectionEnd ?? el.value.length;
    el.value = el.value.slice(0, start) + text + el.value.slice(end);
    const pos = start + text.length;
    el.setSelectionRange(pos, pos);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  };

  /* ---------- 动作处理 ---------- */

  OskCore.prototype._handleAction = function (act, letter) {
    switch (act) {
      case 'letter':
        this._onLetter(letter);
        break;
      case 'mode':
        this._cycleMode();
        break;
      case 'schema':
        this._cycleSchema();
        break;
      case 'page-prev':
        this.ime.prevPage();
        break;
      case 'page-next':
        this.ime.nextPage();
        break;
      case 'backspace':
        this._onBackspace();
        break;
      case 'clear':
        this.ime.clearInput();
        this._renderIme();
        break;
      case 'close':
        this.hide();
        break;
      case 'shift':
        this.ime.shift = !this.ime.shift;
        this._buildLayout();
        this._refreshShiftBtn();
        break;
      case 'space':
        this._onSpace();
        break;
      case 'enter':
        this._onEnter();
        break;
      case 'numpad':
        this._toggleNumPad();
        break;
      case 'digit':
        this._onDigit(letter);
        break;
    }
  };

  // 数字键：模式缓冲非空时选中候选词；其余直接输出
  OskCore.prototype._onDigit = function (digit) {
    if (this.ime.buffer) {
      const n = parseInt(digit, 10);
      if (n >= 1 && n <= this.ime.candidates.length) {
        this._commitCandidate(n - 1);
        return;
      }
    }
    this._insertText(digit);
  };

  OskCore.prototype._onLetter = function (letter) {
    if (!this._focusedEl()) return;
    if (this.ime.mode === 'zh') {
      if (this.ime.typeLetter(letter)) {
        this._renderIme();
        return;
      }
    } else {
      // en/de：直接输出字母，并根据光标前单词更新预测
      this._insertText(this.ime.letterForInsert(letter));
      this._syncLatinBuffer();
      return;
    }
    this._insertText(this.ime.letterForInsert(letter));
  };

  OskCore.prototype._onBackspace = function () {
    if (this.ime.mode === 'zh' && this.ime.hasComposition()) {
      this.ime.backspace();
      this._renderIme();
      return;
    }
    this._insertDelete();
    if (this.ime.mode !== 'zh') this._syncLatinBuffer();
  };

  OskCore.prototype._insertDelete = function () {
    const el = this._focusedEl();
    if (!el) return;
    if (el.isContentEditable) {
      document.execCommand('delete');
      return;
    }
    const start = el.selectionStart ?? el.value.length;
    const end = el.selectionEnd ?? el.value.length;
    if (start === end) {
      if (start <= 0) return;
      el.value = el.value.slice(0, start - 1) + el.value.slice(end);
      const pos = Math.max(0, start - 1);
      el.setSelectionRange(pos, pos);
    } else {
      el.value = el.value.slice(0, start) + el.value.slice(end);
      el.setSelectionRange(start, start);
    }
    el.dispatchEvent(new Event('input', { bubbles: true }));
  };

  OskCore.prototype._onSpace = function () {
    if (this.ime.mode === 'zh' && this.ime.hasComposition()) {
      this._commitCandidate(this.ime.selected);
      return;
    }
    if (this.ime.buffer) {
      // en/de：有单词前缀时上屏当前（或选中）词并补空格
      this._commitLatin(this.ime.selected, ' ');
      return;
    }
    this._insertText(' ');
  };

  OskCore.prototype._onEnter = function () {
    if (this.ime.mode === 'zh' && this.ime.hasComposition()) {
      if (this.ime.candidates.length && !this.ime.shift) {
        this._commitCandidate(this.ime.selected);
      } else {
        const raw = this.ime.commitBuffer();
        if (raw) this._insertText(raw);
        this._renderIme();
      }
      return;
    }
    if (this.ime.buffer && this.ime.mode !== 'zh') {
      if (this.ime.candidates.length) this._commitCandidate(this.ime.selected);
      else this._commitLatin(this.ime.selected, ' ');
    }
    const el = this._focusedEl();
    if (!el) return;
    const tag = (el.tagName || '').toLowerCase();
    if (tag === 'textarea') {
      this._insertText('\n');
    } else {
      const form = el.closest('form');
      if (form) form.requestSubmit?.();
    }
  };

  OskCore.prototype._cycleMode = function () {
    const order = ['zh', 'en', 'de'];
    const next = order[(order.indexOf(this.ime.mode) + 1) % order.length];
    this._numPad = false;
    this._symPad = false;
    this.ime.shift = false;
    this.ime.setMode(next);
    if (this.visible) this._ensureDict().catch(() => {});
    this._buildLayout();
    this._refreshShiftBtn();
    this._renderIme();
  };

  OskCore.prototype._refreshShiftBtn = function () {
    const btn = this._root.querySelector('#oskey-shift');
    if (btn) btn.classList.toggle('active', this.ime.shift);
  };

  /* ---------- 候选上屏 ---------- */

  OskCore.prototype._commitCandidate = function (idx) {
    if (this.ime.mode !== 'zh') {
      this._commitLatin(idx);
      return;
    }
    const hadCands = this.ime.candidates.length > 0;
    const word = this.ime.commitSelected(idx);
    if (word !== null && word !== undefined) {
      this._insertText(word);
    } else if (!hadCands && this.ime.hasComposition()) {
      // 无候选时上屏拼音原文
      const raw = this.ime.commitBuffer();
      if (raw) this._insertText(raw);
    }
    this._renderIme();
  };

  // 英/德候选上屏：替换光标前的当前单词，然后重置缓冲
  OskCore.prototype._commitLatin = function (_idx, suffix) {
    const el = this._focusedEl();
    const cand = this.ime.candidates[_idx];
    if (el && !el.isContentEditable) {
      const text = el.value || '';
      const start = el.selectionStart ?? text.length;
      const end = el.selectionEnd ?? text.length;
      const m = text.slice(0, start).match(/[A-Za-z\u00C0-\u024F'\\-]*$/);
      const prefix = m ? m[0] : '';
      const word = cand ? cand.word : prefix;
      const wStart = start - prefix.length;
      const insert = word + (suffix || '');
      el.value = text.slice(0, wStart) + insert + text.slice(end);
      const pos = wStart + insert.length;
      el.setSelectionRange(pos, pos);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    } else if (cand) {
      this._insertText(cand.word + (suffix || ''));
    }
    // 对齐 zh：上屏后强制清空候选状态
    this.ime.reset();
    this._renderIme();
  };

  /* ---------- en/de 预测辅助 ---------- */

  // 光标前的当前英/德单词前缀（input/textarea）
  OskCore.prototype._latinPrefix = function () {
    const el = this._focusedEl();
    if (!el || el.isContentEditable) return '';
    const text = el.value || '';
    const start = el.selectionStart ?? text.length;
    const m = text.slice(0, start).match(/[A-Za-z\u00C0-\u024F'\\-]*$/);
    return m ? m[0] : '';
  };

  // 输入字母后同步当前单词前缀到 IME 缓冲
  OskCore.prototype._syncLatinBuffer = function () {
    if (this.ime.mode === 'zh') return;
    const prefix = this._latinPrefix();
    if (prefix !== this.ime.buffer) {
      this.ime.setLatinBuffer(prefix);
    }
  };

  /* ---------- 渲染 ---------- */

  OskCore.prototype._onImeChange = function (state) {
    this._renderIme(state);
    this._pushWebState();
  };

  OskCore.prototype._renderIme = function (state) {
    if (!this._root) return;
    state = state || this.ime.getState();
    const bufferEl = this._root.querySelector('#oskey-buffer');
    const listEl = this._root.querySelector('#oskey-cand-list');
    const navEl = this._root.querySelector('#oskey-page-nav');
    const prevBtn = this._root.querySelector('#oskey-page-prev');
    const nextBtn = this._root.querySelector('#oskey-page-next');
    if (!bufferEl || !listEl) return;

    const showCands = !!(state.buffer || state.confirmedText);
    bufferEl.innerHTML = '';
    if (showCands) {
      if (state.confirmedText) {
        const cf = document.createElement('span');
        cf.className = 'oskey-preedit-confirmed';
        cf.textContent = state.confirmedText;
        bufferEl.appendChild(cf);
      }
      if (state.activePreedit) {
        const ac = document.createElement('span');
        ac.className = 'oskey-preedit-active';
        ac.textContent = state.confirmedText ? ' ' + state.activePreedit : state.activePreedit;
        bufferEl.appendChild(ac);
      }
    }

    listEl.innerHTML = '';
    const cands = showCands ? (state.candidates || []) : [];
    for (let i = 0; i < cands.length; i++) {
      const c = cands[i];
      const item = document.createElement('button');
      item.type = 'button';
      item.className = 'oskey-cand-item' + (i === state.selected ? ' selected' : '') + (c.isUser ? ' is-user' : '');
      item.setAttribute('data-idx', String(i));
      if (c.isUser) item.title = window.t('js.oskey.9c3af18d');
      const idxSpan = document.createElement('span');
      idxSpan.className = 'oskey-cand-idx';
      idxSpan.textContent = String(i + 1);
      const wordSpan = document.createElement('span');
      wordSpan.className = 'oskey-cand-word';
      wordSpan.textContent = c.word;
      item.appendChild(idxSpan);
      item.appendChild(wordSpan);
      listEl.appendChild(item);
    }

    if (navEl && prevBtn && nextBtn) {
      const multiPage = showCands && (state.totalPages || 0) > 1;
      navEl.style.display = multiPage ? 'inline-flex' : 'none';
      prevBtn.disabled = !state.hasPrevPage;
      nextBtn.disabled = !state.hasNextPage;
    }
    this._refreshModeBtn();
  };

  /* ---------- 显隐 ---------- */

  OskCore.prototype._releaseDict = function () {
    this.dictLoaded = this._latinLoaded = false;
    global.ImeEngineInstance?.releaseDictionaries?.();
    global.ImeZhDict = global.ImeEnWords = global.ImeDeWords = null;
  };

  OskCore.prototype.show = function () {
    if (!this._root) return;
    this._root.classList.remove('hidden');
    this.visible = true;
    this._ensureDict().catch(() => {});
    this._pushWebState();
  };

  OskCore.prototype.hide = function () {
    if (!this._root) return;
    this._root.classList.add('hidden');
    this.visible = false;
    this.ime.reset();
    this._releaseDict();
    this._renderIme();
    this._pushWebState();
  };

  OskCore.prototype.toggle = function () {
    if (this.visible) this.hide();
    else this.show();
  };

  /* ---------- WebUI 同步 ---------- */

  OskCore.prototype._pushWebState = function () {
    try {
      if (global.window?.api?.webControlPushOskState) {
        global.window.api.webControlPushOskState({ visible: this.visible, mode: this.ime.mode });
      }
    } catch (_) {}
  };

  /* ---------- 设置同步 ---------- */

  OskCore.prototype.applySettings = function (imeSettings) {
    if (!imeSettings) return;
    this.settings = Object.assign({}, DEFAULT_SETTINGS, imeSettings);
    this.ime.setMaxCandidates(this.settings.candidateCount);
    this.ime.setMode(this.settings.mode || 'zh');
    if (this.visible) this._ensureDict().catch(() => {});
    this._syncEngineConfig();
    this._buildLayout();
    this._renderIme();
    this._applyStyleSettings();
    // 注意：这里不根据 enabled 隐式 show/hide。
    // 拖动结束保存几何会触发 settings 广播 → applySettings，若在此 hide，
    // "启动时自动打开"关闭时已手动打开的键盘会在拖动后消失。
    // enabled 的显式显隐由设置页开关（app.js setting-ime-enabled）与 toggle 按钮处理。
  };

  global.OskCore = OskCore;

  // 子页面（CAD/EDA/小游戏）通过 window.oskey 暴露的轻量接口
  global.OskGlobal = {
    toggle: () => {
      const osk = global.OskCoreInstance;
      if (!osk) return;
      if (osk.visible) osk.hide();
      else {
        osk._ensureDict().catch(() => {});
        osk.show();
      }
    },
    show: () => {
      const osk = global.OskCoreInstance;
      if (osk) { osk._ensureDict().catch(() => {}); osk.show(); }
    },
    hide: () => { global.OskCoreInstance && global.OskCoreInstance.hide(); },
    isVisible: () => !!(global.OskCoreInstance && global.OskCoreInstance.visible),
  };

  // 页面加载完成自动初始化（主窗口与子页面共用）
  function bootOsk() {
    if (global.OskCoreInstance) return;
    const osk = new OskCore();
    global.OskCoreInstance = osk;
    osk.init();
  }
  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', bootOsk);
    } else {
      bootOsk();
    }
  }
})(typeof window !== 'undefined' ? window : globalThis);
