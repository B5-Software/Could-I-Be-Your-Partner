  // ---- 终端可见化：模态框 + Ctrl+T + xterm.js ----
  // 让所有 node-pty 终端可见（默认后台监听，Agent 也在操作）
  // 用户可通过 Ctrl+T 或 Code 工具栏的"显示终端"按钮打开终端模态框
  // 不同 terminalID 以标签页形式显示，用户可操作
  (function initTerminalModal() {
    const modal = document.getElementById('terminal-modal');
    const tabsEl = document.getElementById('terminal-tabs');
    const containerEl = document.getElementById('terminal-container');
    if (!modal || !tabsEl || !containerEl) return;
    if (typeof window.Terminal === 'undefined') {
      console.warn(t('js.15terminalmodal.9f6bc13f'));
      return;
    }

    // 终端实例缓存：id -> { term, fit, panel, exited }
    const instances = new Map();
    let activeId = null;
    let dataListenerBound = false;
    let refreshing = null;
    function terminalError(error) {
      const message = t('ui.terminal.error', { error: error?.message || String(error) });
      if (window.showMessageModal) window.showMessageModal(message, t('ui.error'), 'error');
      else showToast(message, 'error');
    }
    function writeOutput(inst, event) {
      if (!inst.loaded) { inst.pending.push(event); return; }
      let data = event.data;
      if (Number.isInteger(event.endOffset)) {
        if (event.endOffset <= inst.endOffset) return;
        data = data.slice(Math.max(0, inst.endOffset - (event.endOffset - data.length)));
        inst.endOffset = event.endOffset;
      }
      inst.term.write(data);
    }

    // 获取当前主题（强调色 + 深浅色）
    function getXtermTheme() {
      const isDark = document.documentElement.dataset.theme !== 'light';
      const accent = (getComputedStyle(document.documentElement).getPropertyValue('--accent') || '').trim() || '#6366f1';
      return {
        background: isDark ? '#1e1e2e' : '#ffffff',
        foreground: isDark ? '#cdd6f4' : '#1e1e2e',
        cursor: accent,
        cursorAccent: isDark ? '#1e1e2e' : '#ffffff',
        selectionBackground: accent + '40',
        black: '#1e1e2e',
        red: '#f38ba8',
        green: '#a6e3a1',
        yellow: '#f9e2af',
        blue: '#89b4fa',
        magenta: '#cba6f7',
        cyan: '#94e2d5',
        white: isDark ? '#cdd6f4' : '#1e1e2e',
        brightBlack: isDark ? '#585b70' : '#a6adc8',
        brightRed: '#f38ba8',
        brightGreen: '#a6e3a1',
        brightYellow: '#f9e2af',
        brightBlue: '#89b4fa',
        brightMagenta: '#cba6f7',
        brightCyan: '#94e2d5',
        brightWhite: isDark ? '#ffffff' : '#000000'
      };
    }

    function escapeHtml(s) {
      return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    }

    // 创建 xterm 实例并附加到指定面板
    function createTerminalPanel(id) {
      const panel = document.createElement('div');
      panel.className = 'terminal-panel';
      panel.dataset.terminalId = String(id);
      panel.style.display = 'none';
      containerEl.appendChild(panel);

      const term = new window.Terminal({
        cursorBlink: true,
        fontSize: 13,
        fontFamily: 'Consolas, "Courier New", Menlo, monospace',
        theme: getXtermTheme(),
        allowProposedApi: true,
        scrollback: 5000
      });

      let fit = null;
      const FitCtor = (window.FitAddon && (window.FitAddon.FitAddon || window.FitAddon)) || null;
      if (FitCtor) {
        try {
          fit = new FitCtor();
          term.loadAddon(fit);
        } catch (e) { console.warn('[Terminal] FitAddon load failed:', e); }
      }

      term.open(panel);
      const inst = { term, fit, panel, exited: false, loaded: false, pending: [], endOffset: 0 };
      instances.set(id, inst);

      // 用户输入回写到 pty
      term.onData(data => {
        window.api.writeTerminal(id, data).then(result => { if (!result?.ok) throw new Error(result?.error || 'Terminal input failed'); }).catch(terminalError);
      });
      // 调整大小时通知 pty
      term.onResize(({ cols, rows }) => {
        window.api.resizeTerminal(id, cols, rows).catch(terminalError);
      });

      // 异步加载历史并 fit
      setTimeout(async () => {
        if (fit) { try { fit.fit(); } catch {} }
        try {
          const result = await window.api.getTerminalHistory(id);
          if (!result?.ok) throw new Error(result?.error || 'Terminal history unavailable');
          if (result.history) term.write(result.history);
          inst.endOffset = result.endOffset || 0;
          inst.loaded = true;
          for (const event of inst.pending) writeOutput(inst, event);
          inst.pending.length = 0;
        } catch (error) {
          inst.loaded = true;
          for (const event of inst.pending) writeOutput(inst, event);
          inst.pending.length = 0;
          terminalError(error);
        }
      }, 50);

      return instances.get(id);
    }

    function createTabElement(meta) {
      const tab = document.createElement('div');
      tab.className = 'terminal-tab';
      tab.dataset.terminalId = String(meta.id);
      const label = meta.lastCommand || t('v3.fmt.f14cff47', { p0: meta.id });
      const cwdName = meta.cwd ? meta.cwd.split(/[/\\]/).pop() : '';
      tab.innerHTML = `<i class="fa-solid fa-terminal"></i>
        <span class="terminal-tab-label">${escapeHtml(label)}</span>
        ${cwdName ? `<span class="terminal-tab-cwd" title="${escapeHtml(meta.cwd)}">${escapeHtml(cwdName)}</span>` : ''}
        <button class="terminal-tab-close" title="${t('js.15terminalmodal.ab30cfb2')}" type="button"><i class="fa-solid fa-xmark"></i></button>`;
      // 点击 tab 本身：切换终端
      tab.addEventListener('click', (e) => {
        if (e.target.closest('.terminal-tab-close')) return; // 关闭按钮单独处理
        switchToTerminal(meta.id);
      });
      // 关闭按钮：杀掉该终端，并阻止冒泡
      const closeBtn = tab.querySelector('.terminal-tab-close');
      if (closeBtn) {
        closeBtn.addEventListener('click', async (e) => {
          e.stopPropagation();
          try { await window.api.killTerminal(meta.id); } catch (error) { terminalError(error); }
          // onTerminalExit 会触发 refreshTerminalList
        });
      }
      return tab;
    }

    function switchToTerminal(id) {
      activeId = id;
      tabsEl.querySelectorAll('.terminal-tab').forEach(t => {
        t.classList.toggle('active', String(t.dataset.terminalId) === String(id));
      });
      containerEl.querySelectorAll('.terminal-panel').forEach(p => {
        p.style.display = String(p.dataset.terminalId) === String(id) ? 'block' : 'none';
      });
      const inst = instances.get(id);
      if (inst) {
        if (inst.fit) { try { inst.fit.fit(); } catch {} }
        try { inst.term.focus(); } catch {}
      }
    }

    function showEmptyState() {
      let empty = containerEl.querySelector('.terminal-empty');
      if (!empty) {
        empty = document.createElement('div');
        empty.className = 'terminal-empty';
        empty.innerHTML = `<i class="fa-solid fa-terminal"></i>
          <p class="terminal-empty-title">${t('v3.ui.d90fa395')}</p>
          <p class="terminal-empty-hint">${t('js.15terminalmodal.59db8c51')} <i class="fa-solid fa-plus"></i> ${t('js.15terminalmodal.37005046')} Agent ${t('js.15terminalmodal.b0c54721')}</p>`;
        containerEl.appendChild(empty);
      }
      empty.style.display = 'flex';
    }
    function hideEmptyState() {
      const empty = containerEl.querySelector('.terminal-empty');
      if (empty) empty.style.display = 'none';
    }

    async function refreshTerminalList() {
      if (refreshing) return refreshing;
      refreshing = updateTerminalList().finally(() => { refreshing = null; });
      return refreshing;
    }
    async function updateTerminalList() {
      if (typeof window.api.listTerminals !== 'function') return;
      const result = await window.api.listTerminals();
      if (!result?.ok) throw new Error(result?.error || 'Terminal list unavailable');
      const existingTabs = new Set(Array.from(tabsEl.querySelectorAll('.terminal-tab')).map(t => t.dataset.terminalId));
      const currentIds = new Set(result.terminals.map(t => String(t.id)));

      // 添加新终端的 tab + panel
      for (const meta of result.terminals) {
        const sid = String(meta.id);
        if (!existingTabs.has(sid)) {
          tabsEl.appendChild(createTabElement(meta));
          createTerminalPanel(meta.id);
        } else {
          // 更新现有 tab 的标签
          const tab = tabsEl.querySelector(`.terminal-tab[data-terminal-id="${sid}"]`);
          if (tab) {
            const label = meta.lastCommand || t('v3.fmt.f14cff47', { p0: meta.id });
            const labelEl = tab.querySelector('.terminal-tab-label');
            if (labelEl) labelEl.textContent = label;
          }
        }
      }

      // 移除已退出的 tab + panel
      for (const existingId of existingTabs) {
        if (!currentIds.has(existingId)) {
          const tab = tabsEl.querySelector(`.terminal-tab[data-terminal-id="${existingId}"]`);
          if (tab) tab.remove();
          const inst = instances.get(Number(existingId));
          if (inst) {
            try { inst.term.dispose(); } catch {}
            instances.delete(Number(existingId));
          }
          const panel = containerEl.querySelector(`.terminal-panel[data-terminal-id="${existingId}"]`);
          if (panel) panel.remove();
        }
      }

      // 若无激活终端，激活第一个；若激活的已退出，切换到第一个
      if (activeId === null || !currentIds.has(String(activeId))) {
        if (result.terminals.length > 0) {
          switchToTerminal(result.terminals[0].id);
          hideEmptyState();
        } else {
          activeId = null;
          showEmptyState();
        }
      } else {
        hideEmptyState();
      }
    }

    async function openTerminalModal() {
      modal.classList.remove('hidden');
      try { await refreshTerminalList(); } catch (error) { terminalError(error); }
      setTimeout(() => {
        const inst = instances.get(activeId);
        if (inst) {
          if (inst.fit) { try { inst.fit.fit(); } catch {} }
          try { inst.term.focus(); } catch {}
        }
      }, 100);
    }
    function closeTerminalModal() {
      fadeOutHide(modal);
    }

    document.getElementById('btn-code-show-terminals')?.addEventListener('click', openTerminalModal);
    document.getElementById('btn-chat-show-terminals')?.addEventListener('click', openTerminalModal);
    document.getElementById('btn-close-terminal-modal')?.addEventListener('click', closeTerminalModal);

    document.getElementById('btn-terminal-new')?.addEventListener('click', async () => {
      const button = document.getElementById('btn-terminal-new');
      if (button.disabled) return;
      button.disabled = true;
      button.setAttribute('aria-busy', 'true');
      button.querySelector('i').className = 'fa-solid fa-spinner fa-spin';
      try {
      // Open in the visible session, so another mode's project never steals cwd.
      const activeAgent = currentMode === 'code' ? codeAgent : currentMode === 'babe' ? babeAgent : agent;
      const cwd = (currentMode === 'code' && codeWorkspacePath) || activeAgent?.workspacePath || null;
      const result = await window.api.makeTerminal(cwd, activeAgent?.sessionKey || null);
      if (result && result.ok) {
        await refreshTerminalList();
        switchToTerminal(result.terminalId);
      } else {
        throw new Error(result?.error || 'Terminal creation failed');
      }
      } catch (error) { terminalError(error); }
      finally { button.disabled = false; button.removeAttribute('aria-busy'); button.querySelector('i').className = 'fa-solid fa-plus'; }
    });

    // Keep existing panels current even while the modal is closed.
    function bindDataListener() {
      if (dataListenerBound) return;
      dataListenerBound = true;
      window.api.onTerminalData?.(event => {
        const { id } = event;
        const inst = instances.get(id);
        if (inst && inst.term) {
          try { writeOutput(inst, event); } catch (error) { terminalError(error); }
        }
      });
      window.api.onTerminalCreated?.(() => { if (!modal.classList.contains('hidden')) refreshTerminalList().catch(terminalError); });
      window.api.onBackendReconnected?.(() => {
        for (const inst of instances.values()) { inst.term.dispose(); inst.panel.remove(); }
        instances.clear(); tabsEl.replaceChildren(); activeId = null;
        if (!modal.classList.contains('hidden')) refreshTerminalList().catch(terminalError);
      });
      window.api.onTerminalExit?.(({ id }) => {
        const inst = instances.get(id);
        if (inst) {
          inst.exited = true;
          try { inst.term.write(t('js.15terminalmodal.0f0792aa')); } catch {}
          const tab = tabsEl.querySelector(`.terminal-tab[data-terminal-id="${id}"]`);
          if (tab) tab.classList.add('terminal-tab-exited');
        }
        setTimeout(() => refreshTerminalList().catch(terminalError), 200);
      });
    }
    bindDataListener();

    // Ctrl+T 快捷键：模态框关闭时打开，已打开时新建终端
    document.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && (e.key === 't' || e.key === 'T')) {
        // 避免与输入框冲突
        const tag = (e.target && e.target.tagName) || '';
        if (tag === 'INPUT' || tag === 'TEXTAREA') return;
        e.preventDefault();
        if (modal.classList.contains('hidden')) {
          openTerminalModal();
        } else {
          document.getElementById('btn-terminal-new')?.click();
        }
      }
      if (e.key === 'Escape' && !modal.classList.contains('hidden')) {
        closeTerminalModal();
      }
    });

    // 主题切换时刷新所有 xterm 实例
    const themeObserver = new MutationObserver(() => {
      if (instances.size === 0) return;
      const theme = getXtermTheme();
      for (const { term } of instances.values()) {
        try { term.options.theme = theme; } catch {}
      }
    });
    themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });

    // 模态框尺寸变化时触发 fit
    const resizeObserver = new ResizeObserver(() => {
      const inst = instances.get(activeId);
      if (inst && inst.fit) { try { inst.fit.fit(); } catch {} }
    });
    resizeObserver.observe(containerEl);
  })();
