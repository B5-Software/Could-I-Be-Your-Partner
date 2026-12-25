/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 * Copyright (c) 2026 B5-Software
 *
 * This file is part of Could I Be Your Partner.
 */

// ---- Slash 命令模式（输入框以 / 开头） ----
// 支持：/model 切换模型（会话级）、/variant 切换变体（思考强度）、/minimal 切换极简模式、/help
// 参考 OpenCode 的斜杠命令交互：浮层面板、↑↓ 选择、Enter 执行、Tab 补全、Esc 关闭。
// 命令执行不把文本当消息发送；切换模型后自动收敛变体，避免 400。
(function () {
  'use strict';

  const INPUT_MODE_MAP = [
    { id: 'chat-input', mode: 'chat' },
    { id: 'code-chat-input', mode: 'code' },
    { id: 'babe-chat-input', mode: 'babe' }
  ];

  const COMMAND_DEFS = [
    { cmd: '/super', icon: 'fa-diagram-project', desc: 'SuperAgent' },
    { cmd: '/goal', icon: 'fa-bullseye', desc: t('js.01commandpalette.714cd3c3') },
    { cmd: '/quant', icon: 'fa-chart-line', desc: t('js.01commandpalette.4c600c99') },
    { cmd: '/update', icon: 'fa-download', desc: t('js.01commandpalette.06a834d7') },
    { cmd: '/cwd', icon: 'fa-folder-open', desc: t('js.01commandpalette.82a2b455') },
    { cmd: '/model', icon: 'fa-robot', desc: t('js.01commandpalette.8a2e5890') },
    { cmd: '/variant', icon: 'fa-gauge-high', desc: t('js.01commandpalette.89670544') },
    { cmd: '/minimal', icon: 'fa-wand-magic-sparkles', desc: t('js.01commandpalette.7aef08f0') },
    { cmd: '/temp', icon: 'fa-user-secret', desc: t('js.01commandpalette.c1a0d6f0') },
    { cmd: '/fork', icon: 'fa-code-branch', desc: t('js.01commandpalette.1e49cde2') },
    { cmd: '/undo', icon: 'fa-rotate-left', desc: t('js.01commandpalette.422ae225') },
    { cmd: '/history', icon: 'fa-clock-rotate-left', desc: t('js.01commandpalette.fef03466'), shortcut:'history' },
    { cmd: '/topics', icon: 'fa-hashtag', desc: t('js.01commandpalette.58af7e82'), shortcut:'topics' },
    { cmd: '/usage', icon: 'fa-chart-bar', desc: t('ui.settings.tabs.usage'), shortcut:'usage' },
    { cmd: '/logs', icon: 'fa-scroll', desc: t('js.01commandpalette.a8ce4026'), shortcut:'logs' },
    { cmd: '/todo', icon: 'fa-list-check', desc: t('ui.frontend.openTodo'), shortcut:'todo' },
    { cmd: '/stop', icon: 'fa-stop', desc: t('js.01commandpalette.cc63628f'), shortcut:'stop' },
    { cmd: '/debug', icon: 'fa-bug', desc: t('js.01commandpalette.435d9900'), shortcut:'debug' },
    { cmd: '/clear', icon: 'fa-broom', desc: t('js.01commandpalette.c10d3303') },
    { cmd: '/compact', icon: 'fa-compress', desc: t('js.01commandpalette.346f4385') },
    { cmd: '/new', icon: 'fa-plus', desc: t('js.01commandpalette.ddc3018b') },
    { cmd: '/config', icon: 'fa-gear', desc: t('js.01commandpalette.6da90ddf') },
    { cmd: '/doctor', icon: 'fa-stethoscope', desc: t('js.01commandpalette.0cc8a76b') },
    { cmd: '/export', icon: 'fa-file-export', desc: t('js.01commandpalette.adb8d092') },
    { cmd: '/vmdesk', icon: 'fa-desktop', desc: t('js.01commandpalette.5a40615b') },
    { cmd: '/help', icon: 'fa-circle-question', desc: t('js.01commandpalette.bd724a84') }
  ];

  // /config 的设置分类：运行时从设置侧栏 DOM 动态读取（单一数据源，永不与 index.html 失同步）
  function getSettingsTabs() {
    const root = document.getElementById('page-settings') || document;
    const seen = new Set();
    const out = [];
    root.querySelectorAll('.settings-tab[data-tab]').forEach((tab) => {
      const id = tab.dataset.tab;
      if (!id || tab.hidden || seen.has(id)) return;
      if (tab.style.display === 'none') return;
      seen.add(id);
      const label = (tab.textContent || '').replace(/\s+/g, ' ').trim() || id;
      let icon = 'fa-gear';
      const iconEl = tab.querySelector('i');
      if (iconEl) {
        for (const cls of iconEl.classList) {
          if (cls.startsWith('fa-') && cls !== 'fa-solid' && cls !== 'fa-regular' && cls !== 'fa-brands') {
            icon = cls;
            break;
          }
        }
      }
      out.push({ id, label, icon });
    });
    return out;
  }

  let panel = null;
  let panelInput = null;
  let panelItems = [];
  let selectedIndex = 0;
  let loading = false;
  let outsideMousedownHandler = null;

  function getAgentForInput(input) {
    const id = input && input.id;
    if (id === 'chat-input') return (typeof agent !== 'undefined' ? agent : null);
    if (id === 'code-chat-input') return (typeof codeAgent !== 'undefined' ? codeAgent : null);
    if (id === 'babe-chat-input') return (typeof babeAgent !== 'undefined' ? babeAgent : null);
    return null;
  }

  function getModeForInput(input) {
    const entry = INPUT_MODE_MAP.find(e => e.id === input?.id);
    return entry ? entry.mode : null;
  }

  function ensurePanel() {
    if (panel && document.body.contains(panel)) return panel;
    panel = document.createElement('div');
    panel.className = 'cmd-palette';
    panel.style.display = 'none';
    document.body.appendChild(panel);
    return panel;
  }

  function positionPanel(input) {
    const p = ensurePanel();
    const rect = input.getBoundingClientRect();
    p.style.left = `${Math.max(8, rect.left)}px`;
    p.style.width = `${Math.max(220, rect.width)}px`;
    p.style.bottom = `${Math.max(8, window.innerHeight - rect.top + 8)}px`;
  }

  function renderItems(items) {
    panelItems = items || [];
    selectedIndex = panelItems.length > 0 ? 0 : -1;
    const p = ensurePanel();
    if (!panelItems.length) {
      p.innerHTML = t('js.01commandpalette.a0207959');
      return;
    }
    p.innerHTML = panelItems.map((it, i) => `
      <div class="cmd-palette-item${i === selectedIndex ? ' selected' : ''}" data-index="${i}">
        <i class="fa-solid ${it.icon || 'fa-circle'}"></i>
        <div class="cmd-palette-item-body">
          <div class="cmd-palette-item-label">${esc(it.label)}</div>
          ${it.desc ? `<div class="cmd-palette-item-desc">${esc(it.desc)}</div>` : ''}
        </div>
        ${it.badge ? `<span class="cmd-palette-item-badge">${esc(it.badge)}</span>` : ''}
      </div>`).join('');
    p.querySelectorAll('.cmd-palette-item').forEach(el => {
      const idx = Number(el.dataset.index);
      // 鼠标悬停高亮（与键盘 ↑↓ 共用 selectedIndex）
      el.addEventListener('mouseenter', () => {
        if (Number(el.dataset.index) !== selectedIndex) {
          selectedIndex = Number(el.dataset.index);
          highlightSelected();
        }
      });
      el.addEventListener('mousedown', (e) => {
        e.preventDefault();
        e.stopPropagation();
        selectedIndex = idx;
        executeSelected();
      });
    });
    highlightSelected();
  }

  function highlightSelected() {
    const p = panel;
    if (!p) return;
    p.querySelectorAll('.cmd-palette-item').forEach(el => {
      el.classList.toggle('selected', Number(el.dataset.index) === selectedIndex);
    });
    const sel = p.querySelector('.cmd-palette-item.selected');
    if (sel && typeof sel.scrollIntoView === 'function') {
      sel.scrollIntoView({ block: 'nearest' });
    }
  }

  function esc(s) {
    return String(s ?? '').replace(/[<>&"']/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function parseCommandText(text) {
    const t = String(text || '').trim();
    if (!t.startsWith('/')) return { cmd: null, query: '' };
    const m = t.match(/^(\/[a-z-]+)(?:\s+([\s\S]*))?$/i);
    if (!m) return { cmd: t.split(/\s+/)[0].toLowerCase(), query: '' };
    return { cmd: m[1].toLowerCase(), query: (m[2] || '').trim() };
  }

  async function openPanel(input) {
    const text = input.value || '';
    if (!text.startsWith('/')) { closePanel(); return; }
    const ag = getAgentForInput(input);
    panelInput = input;
    positionPanel(input);
    const { cmd, query } = parseCommandText(text);

    // 顶层命令菜单（含模糊过滤）
    if (!cmd || cmd === '/' || !COMMAND_DEFS.some(c => c.cmd === cmd)) {
      const q = (cmd === '/' ? '' : (cmd || '').slice(1)).toLowerCase();
      const defs = COMMAND_DEFS.filter(c => !q || c.cmd.includes(q) || c.desc.toLowerCase().includes(q));
      renderItems(defs.map(c => ({ ...c, label: c.cmd, badge: null })));
      showPanel();
      return;
    }

    const def = COMMAND_DEFS.find(c => c.cmd === cmd);
    if (def?.shortcut) {
      renderItems([{label:def.desc, icon:def.icon, action:def.shortcut, query:query.trim()}]);
      showPanel();return;
    }
    if (cmd === '/help') {
      renderItems(COMMAND_DEFS.map(c => ({ ...c, label: c.cmd })));
      showPanel();
      return;
    }
    if (cmd === '/minimal') {
      const mode = getModeForInput(input);
      const on = ag && ag.minimalMode === true;
      if (mode === 'babe') {
        renderItems([{ label: t('v3.ui.3ca253c7'), icon: 'fa-circle-info', desc: t('js.01commandpalette.876d1d6d') }]);
      } else {
        renderItems([{
          label: on ? t('js.01commandpalette.08d7d2ac') : t('js.01commandpalette.21076182'),
          icon: 'fa-wand-magic-sparkles',
          desc: on ? t('js.01commandpalette.79ed2180') : t('js.01commandpalette.5cd1b5e8'),
          badge: on ? t('js.01commandpalette.6a89a0f4') : t('js.01commandpalette.ec1efadb')
        }]);
      }
      showPanel();
      return;
    }
    if (cmd === '/model') {
      const s = (ag && ag.settings) || {};
      const pool = (Array.isArray(s.llm?.pool) ? s.llm.pool : [])
        .filter(e => e && e.enabled !== false && e.model)
        .sort((a, b) => (Number(a.priority) || 0) - (Number(b.priority) || 0));
      if (pool.length === 0) {
        renderItems([{ label: t('js.01commandpalette.1b89c00d'), icon: 'fa-circle-info', desc: t('js.01commandpalette.b24bfd7b') }]);
        showPanel();
        return;
      }
      const q = query.toLowerCase();
      const activeId = ag?.llmOverride?.poolEntryId || '';
      const activeModel = ag ? ag.getActiveModelId() : '';
      renderItems(pool
        .map((e, i) => ({ e, i }))
        .filter(({ e, i }) => !q
          || String(e.label || '').toLowerCase().includes(q)
          || String(e.model || '').toLowerCase().includes(q)
          || String(i + 1) === q)
        .map(({ e, i }) => ({
          label: `${i + 1}. ${e.label || e.model}`,
          entryId: e.id,
          model: e.model,
          icon: 'fa-layer-group',
          desc: t('js.01commandpalette.c77a3a2f', { p0: e.model, p1: e.provider, p2: Number(e.intelligence) || 0, p3: e.effort || 'off' }),
          badge: (e.id === activeId || (!activeId && e.model === activeModel)) ? t('ui.tui.currentSession') : (e.id === s.llm?.activeEntryId ? t('ui.models.default') : '')
        })));
      showPanel();
      return;
    }
    if (cmd === '/variant') {
      loading = true;
      renderItems([{ label: t('js.01commandpalette.d0e71b88'), icon: 'fa-spinner fa-spin' }]);
      showPanel();
      const variants = await fetchVariants(ag);
      loading = false;
      if (panelInput !== input) return;
      const activeEffort = ag ? ag.getActiveReasoningEffort() : 'off';
      const q = query.toLowerCase();
      renderItems(variants
        .filter(v => !q || String(v.label || '').toLowerCase().includes(q) || String(v.id || '').includes(q))
        .map(v => ({
          label: v.label,
          icon: 'fa-gauge-high',
          desc: `wire: ${v.id}`,
          badge: v.id === activeEffort ? t('ui.tui.currentSession') : ''
        })));
      showPanel();
      return;
    }
    if (cmd === '/fork') {
      const mode = getModeForInput(input);
      const n = parseInt(query, 10);
      if (mode === 'babe') {
        renderItems([{ label: t('ui.tui.forkBabeUnsupported'), icon: 'fa-circle-info', desc: t('js.01commandpalette.5f899d2b') }]);
      } else {
        renderItems([{
          label: (Number.isFinite(n) && n > 0) ? t('js.01commandpalette.03172de9', { p0: n }) : t('js.01commandpalette.4b06dfb2'),
          icon: 'fa-code-branch',
          desc: t('js.01commandpalette.7f93b541'),
          action: 'fork',
          upto: (Number.isFinite(n) && n > 0) ? n : null
        }]);
      }
      showPanel();
      return;
    }
    if (cmd === '/undo') {
      renderItems([{label:t('js.01commandpalette.dde9df93'),icon:'fa-rotate-left',desc:t('js.01commandpalette.6ac0b5ed'),action:'undo'}]);
      showPanel();
      return;
    }
    if (cmd === '/clear') {
      renderItems([{
        label: t('js.01commandpalette.18b2f033'),
        icon: 'fa-broom',
        desc: t('js.01commandpalette.2f979cd5'),
        action: 'clear'
      }]);
      showPanel();
      return;
    }
    if (cmd === '/compact') {
      renderItems([{
        label: query ? t('js.01commandpalette.eecdf7c0', { p0: query.slice(0, 30) }) : t('js.01commandpalette.c83b4b70'),
        icon: 'fa-compress',
        desc: t('js.01commandpalette.3af21cb9'),
        action: 'compact',
        focus: query || null
      }]);
      showPanel();
      return;
    }
    if (cmd === '/new') {
      renderItems([{
        label: t('js.01commandpalette.ddc3018b'),
        icon: 'fa-plus',
        desc: t('js.01commandpalette.283e6eb3', { p0: getModeForInput(input) || 'chat' }),
        action: 'new'
      }]);
      showPanel();
      return;
    }
    if (cmd === '/temp') {
      const mode = getModeForInput(input);
      if (mode !== 'chat') {
        renderItems([{ label: t('js.01commandpalette.fbb7cdd0'), icon: 'fa-user-secret', desc: t('js.01commandpalette.f2ae7143') }]);
      } else {
        const isTemp = ag?.ephemeral === true;
        const hasMsg = (ag?.contextManager?.getHistoryMessages?.() || []).some(m => m.role === 'user');
        renderItems([{
          label: isTemp ? (hasMsg ? t('js.01commandpalette.e56ca4ec') : t('js.19workspaceandwelcome.74dbdf0f')) : (hasMsg ? t('js.01commandpalette.e56ca4ec') : t('js.01commandpalette.1fc6eaa9')),
          icon: 'fa-user-secret',
          desc: t('js.01commandpalette.ac0405af'),
          action: 'temp'
        }]);
      }
      showPanel();
      return;
    }
    if (cmd === '/config') {
      const q = query.toLowerCase();
      renderItems(getSettingsTabs()
        .filter((t) => !q || t.id.toLowerCase().includes(q) || t.label.toLowerCase().includes(q))
        .map((t) => ({
          label: t.label,
          icon: t.icon,
          desc: `tab: ${t.id}`,
          action: 'config',
          tab: t.id
        })));
      showPanel();
      return;
    }
    if (cmd === '/doctor') {
      renderItems([{
        label: t('js.01commandpalette.fe954909'),
        icon: 'fa-stethoscope',
        desc: t('js.01commandpalette.b0c224f5'),
        action: 'doctor'
      }]);
      showPanel();
      return;
    }
    if (cmd === '/update') {
      const items = [{ label: t('ui.update.download'), icon: 'fa-download', action: 'update' },
        { label: t('ui.update.install'), icon: 'fa-rotate', action: 'update-install' }];
      renderItems(query.toLowerCase() === 'install' ? items.slice(1) : items);
      showPanel(); return;
    }
    if (cmd === '/goal') {
      const value = query.trim();
      const action = !value ? 'status' : ['status', 'pause', 'resume', 'clear'].includes(value) ? value : 'set';
      renderItems([{ label: action === 'set' ? value : t('ui.goal.' + action, action), icon: 'fa-bullseye', action: 'goal', goalAction: action, objective: action === 'set' ? value : '' }]); showPanel(); return;
    }
    if (cmd === '/quant') {
      renderItems([{ label: t('ui.quant.title'), icon: 'fa-chart-line', action: 'quant' }]); showPanel(); return;
    }
    if (cmd === '/super') {
      renderItems([{ label: 'SuperAgent', icon: 'fa-diagram-project', action: 'superagent' }]); showPanel(); return;
    }
    if (cmd === '/cwd') {
      renderItems([{ label: typeof t === 'function' ? t('ui.cwd.open') : t('ui.cwd.open'), icon: 'fa-folder-open', action: 'cwd' }]);
      showPanel();
      return;
    }
    if (cmd === '/vmdesk') {
      renderItems([{
        label: t('html.index.2ceb4b29'),
        icon: 'fa-desktop',
        desc: t('js.01commandpalette.3b1e0d66'),
        action: 'vmdesk'
      }]);
      showPanel();
      return;
    }
    if (cmd === '/export') {
      const q = query.toLowerCase();
      const formats = [
        { id: 'md', label: 'Markdown（.md）', desc: t('js.01commandpalette.5e1c12c8') },
        { id: 'json', label: 'JSON（.json）', desc: t('js.01commandpalette.fac34c89') }
      ].filter(f => !q || f.id.includes(q) || f.label.includes(q));
      renderItems(formats.map(f => ({
        label: f.label,
        icon: 'fa-file-export',
        desc: f.desc,
        action: 'export',
        format: f.id
      })));
      showPanel();
      return;
    }
    closePanel();
  }

  function showPanel() {
    const p = ensurePanel();
    p.style.display = 'block';
    // 只在面板打开期间注册外部点击关闭监听，面板关闭时零全局干扰
    if (!outsideMousedownHandler) {
      outsideMousedownHandler = (e) => {
        if (!panel.contains(e.target)) closePanel();
      };
      document.addEventListener('mousedown', outsideMousedownHandler, true);
    }
  }

  function closePanel() {
    if (panel) panel.style.display = 'none';
    if (outsideMousedownHandler) {
      document.removeEventListener('mousedown', outsideMousedownHandler, true);
      outsideMousedownHandler = null;
    }
    panelInput = null;
    panelItems = [];
    selectedIndex = 0;
    loading = false;
  }

  async function fetchModelList(ag) {
    const s = (ag && ag.settings) || {};
    const provider = s.llm?.provider || 'openai-compat';
    let models = [];
    try {
      if (provider === 'opencode-zen') {
        const res = await window.api.zenFetchModels();
        if (res && res.ok && Array.isArray(res.models)) {
          models = res.models.map(m => ({ id: m.id || m.name, name: m.name || m.id }));
        }
      } else {
        const res = await window.api.llmFetchModels(provider, s.llm?.apiUrl || '', s.llm?.apiKey || '');
        if (res && res.ok && Array.isArray(res.models)) {
          models = res.models.map(m => ({ id: m.id || m.name, name: m.name || m.id }));
        }
      }
    } catch (_) { /* 网络失败走缓存兜底 */ }
    if (!models.length && typeof llmFetchedModels !== 'undefined' && Array.isArray(llmFetchedModels)) {
      models = llmFetchedModels.map(m => ({ id: m.id || m.name, name: m.name || m.id }));
    }
    if (!models.length && s.llm?.model) {
      models = [{ id: s.llm.model, name: t('js.01commandpalette.723381c5') }];
    }
    return models;
  }

  async function fetchVariants(ag) {
    const s = (ag && ag.settings) || {};
    const ov = (ag && ag.llmOverride) || {};
    const provider = ov.provider || s.llm?.provider || 'openai-compat';
    const model = ag ? ag.getActiveModelId() : (s.llm?.model || '');
    try {
      const isZenGo = provider === 'opencode-zen' || provider === 'opencode-go';
      const apiUrl = isZenGo ? '' : (ov.apiUrl || s.llm?.apiUrl || '');
      const apiKey = ov.apiKey || (isZenGo ? (s.llm?.zenApiKey || '') : (s.llm?.apiKey || ''));
      const res = await window.api.llmCapabilities?.(provider, model, apiUrl, apiKey);
      if (res && res.ok && Array.isArray(res.variants) && res.variants.length) return res.variants;
    } catch (_) { /* 走兜底 */ }
    const fallback = ['off', 'auto', 'low', 'medium', 'high'];
    const labels = { off: t('ui.common.close'), auto: t('js.29llmvariants.738e1f9f'), low: t('ui.models.effort.low'), medium: t('ui.models.effort.medium'), high: t('ui.models.effort.high') };
    return fallback.map(id => ({ id, label: labels[id], wire: id }));
  }

  async function executeSelected() {
    if (!panelInput || selectedIndex < 0 || selectedIndex >= panelItems.length) return;
    const item = panelItems[selectedIndex];
    const input = panelInput;
    const text = input.value || '';
    const { cmd } = parseCommandText(text);
    const ag = getAgentForInput(input);

    // 命令菜单项（顶层模糊匹配 / /help）：补全命令名并打开对应面板
    if (item && item.cmd && String(item.cmd).startsWith('/')) {
      completeCommand(input, item.cmd);
      return;
    }

    if (item && item.action) {
      // Commit the command before any await. Its completion may happen on a
      // different tab or after the user has started typing their next draft.
      clearAndClose(input);
      try {
        if (item.action === 'undo') {
          const session = window.__sessionManager.getByAgent(ag);
          if (!session) throw Error(t('js.01commandpalette.0a0062a0'));
          await ag._ensureBackend();
          const result = await window.api.backendRequest('undo', ag.backendKey);
          if (!result.ok) throw Error(result.error);
          session.draft = result.text || '';
          session.draftQuote = result.quote ? [].concat(result.quote) : null;
          if (result.attachments?.length) {
            session.draftAttachments = result.attachments;
            if (session.active && session.mode==='chat') { currentAttachments=result.attachments; renderAttachments(); }
            if (session.active && session.mode==='babe') { babeAttachments=result.attachments; renderBabeAttachments(); }
          }
          session.draftExcludedTopics = result.excludedTopics || [];
          if (session.active) {
            await activateSession(session.mode, session.key, {force:true});
            if (!session.active) return;
            input.value = session.draft;
            window.CibypComposerMentions?.setSelection(input, [], session.draftExcludedTopics);
            renderDraftQuote(session);
            input.dispatchEvent(new Event('input'));
            input.focus();
          }
          window.showToast?.(t('js.01commandpalette.fd6a43f8'));
          return;
        }
        await runAction(item.action, item, input, ag);
      } catch (e) {
        if (typeof window.showToast === 'function') window.showToast(t('js.01commandpalette.fb80bfe2') + (e && e.message ? e.message : e), 'error', 4000);
      }
      return;
    }

    if (cmd === '/model') {
      if (item.entryId) await applyPoolEntry(ag, item.entryId);
      else if (item.label && !item.label.includes('模型池')) {
        // 兜底：按名称/序号在模型池里找
        const s = (ag && ag.settings) || {};
        const pool = (Array.isArray(s.llm?.pool) ? s.llm.pool : []).filter(e => e && e.enabled !== false && e.model);
        const q = String(item.label).toLowerCase();
        const hit = pool.find(e => e.id === item.label || String(e.label || '').toLowerCase() === q || String(e.model || '').toLowerCase() === q);
        if (hit) await applyPoolEntry(ag, hit.id);
      }
      clearAndClose(input);
      return;
    }
    if (cmd === '/variant') {
      await applyVariant(ag, item);
      clearAndClose(input);
      return;
    }
    if (cmd === '/minimal') {
      await toggleMinimal(ag, input);
      clearAndClose(input);
      return;
    }
    clearAndClose(input);
  }

  // 把输入框补全为完整命令（/mod → /model ），触发 input 事件打开对应面板
  function completeCommand(input, cmd) {
    if (!input || !cmd) return;
    input.value = cmd + ' ';
    input.dispatchEvent(new Event('input'));
    try {
      const len = input.value.length;
      if (typeof input.setSelectionRange === 'function') input.setSelectionRange(len, len);
    } catch (_) { /* 某些 textarea 状态异常时忽略 */ }
    if (typeof input.focus === 'function') input.focus();
  }

  function clearAndClose(input) {
    // 先关闭面板再清空输入框，避免合成 input 事件与面板状态互相干扰
    closePanel();
    input.value = '';
    const session = window.__sessionManager?.getActive(getModeForInput(input));
    if (session) session.draft = '';
    // 仅在输入框所在页面可见时派发 input 事件并聚焦。
    // /config、/doctor 会切到设置页：此时 input 已隐藏，若派发合成 input，
    // 自动调高处理器会按 scrollHeight=0 把高度写成 0px，返回后输入框塌陷无法点击。
    if (input.offsetParent !== null) {
      input.dispatchEvent(new Event('input'));
    }
    if (typeof input.focus === 'function' && input.offsetParent !== null) {
      input.focus();
    }
  }

  async function runAction(action, item, input, ag) {
    const mode = getModeForInput(input);
    switch (action) {
      case 'history': navigatePage('history'); setHistoryViewMode('all'); break;
      case 'topics':
        if(item.query) window.openHistoryTopic(item.query.replace(/^#/,''));
        else {navigatePage('history'); setHistoryViewMode('topics');}
        break;
      case 'usage': case 'logs': case 'debug': openSettingsTab(action); break;
      case 'todo': document.getElementById('btn-todo-sidebar')?.click(); break;
      case 'stop': await ag.stop(); break;
      case 'goal': {
        await ag._ensureBackend();
        const goal = await window.api.backendRequest('goalCommand', ag.backendKey, item.goalAction, item.objective);
        window.showToast?.(goal ? goal.status + ' · ' + goal.objective : t('ui.goal.none'));
        break;
      }
      case 'quant': navigatePage('quant'); break;
      case 'superagent': navigatePage('superagent'); break;
      case 'update': await window.api.updatesStart(); window.showToast?.(t('ui.update.started')); break;
      case 'update-install': {
        const state = await window.api.updatesStatus();
        if (!window.confirm(state.kind === 'launcher' ? t('ui.update.launcherConfirm') : t('ui.update.confirm'))) break;
        const r = await window.api.updatesInstall(); if (!r.ok) window.showToast?.(updateRestartMessage(r), 'error'); break;
      }
      case 'fork': await forkConversation(ag, input, item.upto ?? null); break;
      case 'clear': await clearContext(ag); break;
      case 'compact': await compactContext(ag, item.focus); break;
      case 'new': createNewSessionForMode(mode); break;
      case 'temp': await window.CibypTempChat?.toggle?.(); break;
      case 'config': openSettingsTab(item.tab); break;
      case 'doctor': openSettingsTab('environment'); break;
      case 'export': await exportConversation(ag, item.format || 'md'); break;
      case 'vmdesk': await openVmDesktopCommand(); break;
      case 'cwd': {
        const result = await window.api.workspaceOpenCurrent(ag?.workspacePath);
        if (!result.ok) showToast(result.code === 'NO_DESKTOP' ? t('ui.cwd.noDesktop') : result.error);
        break;
      }
      default: break;
    }
  }

  /** 打开 VM 桌面：逻辑复刻设置页按钮（45-vm-settings.js）——未就绪提示，不静默失败 */
  async function openVmDesktopCommand() {
    try {
      const st = await window.api.vm.status().catch(() => null);
      if (!st || !st.inst || st.inst.state !== 'ready') {
        // 未启动：先尝试拉起（graphicsStart 内部会自动 vmService.start()）
        const started = await window.api.vm.graphicsStart({}).catch((e) => ({ ok: false, error: e.message }));
        if (!started || started.ok === false) {
          window.showToast?.(t('js.45vmsettings.27c71986'), 'warning', 3500);
          return;
        }
      }
      await window.api.vm.openDesktop();
    } catch (e) {
      window.showToast?.(t('js.01commandpalette.18b07812') + (e.message || String(e)), 'error', 4000);
    }
  }

  async function forkConversation(ag, input, uptoIndex) {
    if (!ag) return;
    const mode = getModeForInput(input);
    if (mode === 'babe') {
      if (typeof window.showToast === 'function') window.showToast(t('ui.tui.forkBabeUnsupported'), 'warn', 3000);
      return;
    }
    const full = (ag.contextManager && typeof ag.contextManager.getHistoryMessages === 'function')
      ? ag.contextManager.getHistoryMessages() : [];
    const utils = (typeof window !== 'undefined' && window.CIBYPForkUtils) || {};
    const trunc = (uptoIndex && typeof utils.truncateToUserMessage === 'function')
      ? utils.truncateToUserMessage(full, uptoIndex)
      : { truncated: full, lastUserText: '' };
    const newId = Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
    const forkConv = {
      id: newId,
      title: (ag.conversationTitle || t('ui.archive.unknown')) + t('ui.tui.forkSuffix'),
      ts: Date.now(),
      updatedAt: new Date().toISOString(),
      schemaVersion: 2,
      messages: trunc.truncated || [],
      summaries: Array.isArray(ag.contextManager?.summaries) ? ag.contextManager.summaries.slice() : [],
      tarotCard: ag.tarotCard || null,
      workspacePath: ag.workspacePath || null,
      mode,
      status: 'idle',
      lastError: null,
      usage: { prompt: 0, completion: 0, total: 0, cached: 0, cacheCreation: 0, estimated: false },
      usageByModel: {},
      llmOverride: { ...(ag.llmOverride || {}) },
      minimal: ag.minimalMode === true,
      parentId: ag.conversationId || null,
      parentTitle: ag.conversationTitle || '',
      subAgents: []
    };
    if (mode === 'chat') {
      const ag2 = new Agent();
      ag2.mode = 'chat';
      await ag2.init();
      // 分支共享源会话工作目录（不新建 workspace）
      if (ag.workspacePath) {
        ag2.workspacePath = ag.workspacePath;
        try {
          const tree = await window.api.workspaceGetFileTree(ag.workspacePath);
          if (tree && tree.ok) ag2.cachedWorkspaceTree = tree.tree;
        } catch (_) { /* 文件树失败不影响分支 */ }
        try { await window.api.webControlSetWorkDir(ag.workspacePath); } catch (_) { /* ignore */ }
      }
      await ag2.loadFromHistory(forkConv);
      wireChatAgent(ag2);
      const session = sessionManager.registerAgent('chat', ag2, { id: newId, title: forkConv.title });
      session.draft = trunc.lastUserText || '';
      activateSession('chat', session.key);
      try { await ag2.saveToHistory(); } catch (_) { /* ignore */ }
    } else if (mode === 'code') {
      forkConv._restorePrompt = trunc.lastUserText || '';
      await createCodeSession(forkConv);
      if (typeof codeAgent !== 'undefined' && codeAgent && String(codeAgent.conversationId) === newId) {
        try { await codeAgent.saveToHistory(); } catch (_) { /* ignore */ }
      }
    }
    if (typeof window.showToast === 'function') window.showToast(t('js.01commandpalette.5eb2e3fc', { p0: forkConv.title }), 'success', 4000);
  }

  async function clearContext(ag) {
    if (!ag) return;
    if (ag.running) {
      if (typeof window.showToast === 'function') window.showToast(t('js.01commandpalette.50aa32a5'), 'warn', 3500);
      return;
    }
    if (typeof ag.clearContextOnly === 'function') await ag.clearContextOnly();
    if (typeof updateContextProgress === 'function') { try { updateContextProgress(); } catch (_) {} }
    if (typeof window.showToast === 'function') window.showToast(t('js.01commandpalette.7da08167'), 'success', 3000);
  }

  const compacting = new WeakSet();
  async function compactContext(ag, focus) {
    if (!ag?.compactNow) return window.showToast?.(t('js.01commandpalette.0bc910ef'), 'warn');
    if (compacting.has(ag) || ag._compactionState?.phase === 'running')
      return window.showToast?.(t('js.01commandpalette.7a571c5c'), 'info');
    compacting.add(ag);
    try {
      const result = await ag.compactNow(focus);
      if (result?.queued) window.showToast?.(t('ui.compaction.queued'), 'info');
      if (!result?.ok && ag._compactionState?.phase !== 'error')
        window.showToast?.(result?.message || t('js.01commandpalette.27a1b968'), 'error');
    } catch (error) {
      window.showToast?.(error.message || t('js.01commandpalette.27a1b968'), 'error');
    } finally {
      compacting.delete(ag);
      window.CibypCompactionUI?.refresh();
      updateContextProgress();
    }
  }

  // The send buttons can be clicked after the command popup has lost focus.
  window.CibypHandleCompactInput = input => {
    const ag = getAgentForInput(input);
    const { cmd, query } = parseCommandText(input.value);
    if (cmd === '/compact') {
      clearAndClose(input);
      void compactContext(ag, query);
      return true;
    }
    if (compacting.has(ag) || (ag?._compactionState?.source === 'manual' && ag._compactionState.phase === 'running')) {
      window.showToast?.(t('js.01commandpalette.3828ff36'), 'info');
      return true;
    }
    return false;
  };

  function createNewSessionForMode(mode) {
    if (typeof createNewSession === 'function') {
      createNewSession(mode);
    } else if (typeof window.showToast === 'function') {
      window.showToast(t('js.01commandpalette.20a1e761'), 'error', 3000);
    }
  }

  function openSettingsTab(tabId) {
    const valid = getSettingsTabs().some((t) => t.id === tabId);
    const target = valid ? tabId : null;
    document.querySelector('.nav-item[data-page="settings"]')?.click();
    if (!target) return;
    const started = Date.now();
    const tryTab = () => {
      const page = document.getElementById('page-settings');
      const tab = document.querySelector(`.settings-tab[data-tab="${target}"]`);
      if (tab && !tab.hidden && page && page.classList.contains('active')) {
        if (typeof window.activateSettingsTab === 'function') window.activateSettingsTab(target);
        else tab.click();
      } else if (Date.now() - started < 4000) {
        setTimeout(tryTab, 80);
      }
    };
    setTimeout(tryTab, 120);
  }
  // 暴露给其他模块（本文件外层是 IIFE）：语音设置页等需要跳转到指定设置标签
  window.openSettingsTab = openSettingsTab;

  async function exportConversation(ag, format) {
    if (!ag) return;
    // 复用 Chat 历史导出实现：原生保存对话框 + 一致 JSON/Markdown 格式
    const conv = {
      title: ag.conversationTitle || t('ui.archive.unknown'),
      createdAt: ag.sessionStartTime || Date.now(),
      updatedAt: Date.now(),
      workspacePath: ag.codeWorkspacePath || ag.workspacePath || '',
      mode: ag.mode || 'chat',
      messages: (ag.contextManager && typeof ag.contextManager.getHistoryMessages === 'function')
        ? ag.contextManager.getHistoryMessages() : []
    };
    await exportConversationToFile(conv, format === 'json' ? 'json' : 'md');
  }

  async function applyPoolEntry(ag, entryId) {
    if (!ag || !entryId) return;
    if (window.CibypBackendViews) {
      await ag._ensureBackend();
      const result = await window.CibypBackendViews.request('selectSessionModel', ag.backendKey, entryId);
      if (!result.ok) throw new Error(result.error);
      window.CibypBackendViews.hydrate(ag, result.view);
      window.CibypFrontendShell?.refresh();
      return;
    }
    const s = ag.settings || {};
    const pool = Array.isArray(s.llm?.pool) ? s.llm.pool : [];
    const entry = pool.find(e => e && e.id === entryId);
    if (!entry) {
      if (typeof window.showToast === 'function') window.showToast(t('js.01commandpalette.d23a4c29'), 'warn', 3000);
      return;
    }
    ag.llmOverride = {
      ...(ag.llmOverride || {}),
      model: entry.model,
      poolEntryId: entry.id,
      provider: entry.provider || null,
      apiUrl: entry.apiUrl || null,
      apiKey: entry.apiKey || null,
      autoOpencodeHeaders: entry.autoOpencodeHeaders,
      vision: entry.vision === true,
      reasoningEffort: entry.effort || 'off'
    };
    let extra = '';
    try {
      const provider = entry.provider || 'openai-compat';
      const apiUrl = provider === 'opencode-zen' || provider === 'opencode-go' ? '' : (entry.apiUrl || '');
      const apiKey = entry.apiKey || '';
      const res = await window.api.llmCapabilities?.(provider, entry.model, apiUrl, apiKey);
      if (res && res.ok && Array.isArray(res.variants) && res.variants.length) {
        const ids = res.variants.map(v => v.id);
        if (!ids.includes(ag.llmOverride.reasoningEffort)) {
          const def = res.defaultId || 'off';
          ag.llmOverride.reasoningEffort = def;
          const label = (res.variants.find(v => v.id === def) || {}).label || def;
          extra = t('js.01commandpalette.e93e40cd', { p0: label });
        }
      }
    } catch (_) { /* 收敛失败不阻断切换 */ }
    if (typeof ag.applySettings === 'function') { try { ag.applySettings(ag.settings); } catch (_) {} }
    try { await ag.saveToHistory?.(); } catch (_) {}
    if (typeof window.showToast === 'function') {
      window.showToast(t('js.01commandpalette.00a1ab09', { p0: entry.label || entry.model, p1: extra }), 'success', 4500);
    }
  }

  async function applyVariant(ag, item) {
    if (!ag || !item || !item.id || item.id === 'loading') return;
    ag.llmOverride = ag.llmOverride || {};
    ag.llmOverride.reasoningEffort = item.id;
    if (typeof ag.applySettings === 'function') { try { ag.applySettings(ag.settings); } catch (_) {} }
    try { await ag.saveToHistory?.(); } catch (_) {}
    if (typeof window.showToast === 'function') window.showToast(t('js.01commandpalette.51bae666', { p0: item.label }), 'success', 3500);
  }

  async function toggleMinimal(ag, input) {
    if (!ag) return;
    if (getModeForInput(input) === 'babe') {
      if (typeof window.showToast === 'function') window.showToast(t('v3.ui.3ca253c7'), 'warn', 3000);
      return;
    }
    const result = await ag.setMinimalMode(!ag.minimalMode);
    if (!result.ok) {
      window.showToast?.(result.error, 'warn', 3500);
      return;
    }
    updateMinimalBadge(input, ag.minimalMode);
    if (typeof window.showToast === 'function') {
      window.showToast(ag.minimalMode ? t('js.01commandpalette.7dc4319f') : t('js.01commandpalette.22b1fb19'), 'success', 3500);
    }
  }

  function updateMinimalBadge(input, on) {
    if (!input) return;
    const wrap = input.closest('.input-wrapper, .code-chat-input, .babe-chat-input');
    if (!wrap) return;
    let badge = wrap.querySelector(':scope > .minimal-mode-badge');
    if (!on) {
      if (badge) badge.remove();
      return;
    }
    if (!badge) {
      badge = document.createElement('span');
      badge.className = 'minimal-mode-badge';
      badge.innerHTML = t('js.01commandpalette.955ad311');
      wrap.insertBefore(badge, wrap.firstChild);
    }
  }

  // 各输入框打开时同步极简徽标
  function syncBadges() {
    // 以 SessionManager 的活动会话为准（切换会话后 agent 全局变量重新赋值存在时序，
    // 直接读 sm.getActive(mode).agent 才能拿到新激活会话，避免极简徽标串到旧会话）
    const sm = (typeof window !== 'undefined' ? window.__sessionManager : null);
    for (const entry of INPUT_MODE_MAP) {
      const input = document.getElementById(entry.id);
      let ag = null;
      if (sm && typeof sm.getActive === 'function') {
        ag = (sm.getActive(entry.mode) || {}).agent || null;
      }
      if (!ag) ag = getAgentForInput(input);
      if (input && ag) updateMinimalBadge(input, ag.minimalMode === true);
    }
  }

  // 文档级捕获监听：先于各输入框自身的 Enter 处理器执行，命令模式拦截发送
  document.addEventListener('keydown', (e) => {
    if (!panel || panel.style.display === 'none') return;
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      const cur = panelInput;
      closePanel();
      if (cur) { cur.value = ''; cur.dispatchEvent(new Event('input')); cur.focus(); }
      return;
    }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      e.stopPropagation();
      if (!panelItems.length) return;
      const delta = e.key === 'ArrowDown' ? 1 : -1;
      selectedIndex = (selectedIndex + delta + panelItems.length) % panelItems.length;
      highlightSelected();
      return;
    }
    if (e.key === 'Enter' || e.key === 'Tab') {
      // 有可执行项时拦截（顶层命令菜单选择命令；模型/变体/极简选择项）
      if (selectedIndex >= 0 && selectedIndex < panelItems.length) {
        e.preventDefault();
        e.stopPropagation();
        executeSelected();
        return;
      }
      // 无匹配项：Enter 放行，按普通消息发送；Tab 只关闭面板
      if (e.key === 'Tab') {
        e.preventDefault();
        e.stopPropagation();
        closePanel();
      }
      return;
    }
  }, true);

  // 输入变化：以 / 开头打开面板，否则关闭
  document.addEventListener('input', (e) => {
    const t = e.target;
    if (!t || !INPUT_MODE_MAP.some(m => m.id === t.id)) return;
    if (t.value && t.value.startsWith('/')) {
      openPanel(t);
    } else if (panel && panel.style.display !== 'none' && panelInput === t) {
      closePanel();
    }
  }, true);

  // 窗口尺寸变化 / 滚动时重定位
  window.addEventListener('resize', () => { if (panelInput && panel && panel.style.display !== 'none') positionPanel(panelInput); });
  document.addEventListener('scroll', () => {
    if (panelInput && panel && panel.style.display !== 'none') positionPanel(panelInput);
  }, true);

  // 页面/模式切换时强制关闭面板：彻底避免面板残留在其他标签页上方遮挡点击
  document.querySelectorAll('.nav-item[data-page]').forEach(btn => {
    btn.addEventListener('click', () => closePanel());
  });
  document.querySelectorAll('.mode-btn').forEach(btn => {
    btn.addEventListener('click', () => closePanel());
  });

  // 启动时同步各输入框的极简徽标（此时 DOM 已解析，part 01 已初始化主 Agent）
  syncBadges();
  // 会话激活时同步徽标（新会话 Agent 可能替换）
  if (typeof window.AppBus !== 'undefined' && window.AppBus && window.AppBus.addEventListener) {
    window.AppBus.addEventListener('session-activated', () => syncBadges());
    window.AppBus.addEventListener('session-deactivated', () => syncBadges());
  }
  window._cmdPaletteRefreshBadges = syncBadges;
})();
