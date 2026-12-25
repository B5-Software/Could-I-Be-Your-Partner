  // ============ Code 历史虚拟滚动 + Ctrl/Cmd+F 搜索 ============
  let codeHistoryRawItems = [];
  let codeHistorySearch = null;

  function ensureCodeHistoryListAttached() {
    const listEl = document.getElementById('code-history-list');
    if (!listEl || typeof HistoryList === 'undefined') return false;
    if (!listEl.dataset.hlAttached) {
      listEl.dataset.hlAttached = '1';
      HistoryList.attach(listEl, {
        renderItem: renderCodeHistoryItem,
        onAction: handleCodeHistoryAction,
        renderEmpty: () => t('js.13codehistorypage.d8358537'),
        stride: 78,
        overscan: 8
      });
      codeHistorySearch = (typeof window.makeHistorySearchV2 === 'function') ? window.makeHistorySearchV2({
        key: 'code-history',
        inputId: 'code-history-search-input',
        countId: 'code-history-search-count',
        listId: 'code-history-list',
        searchMode: 'code',
        getWorkspacePath: () => codeWorkspacePath,
        getRawItems: () => codeHistoryRawItems,
        getTitleText: (item) => item.title || '',
        renderItem: renderCodeHistoryItem,
        renderContentItem: renderCodeHistoryContentItem,
        onAction: handleCodeHistoryAction,
        restoreItems: () => HistoryList.setItems(listEl, codeHistoryRawItems)
      }) : null;
    }
    return true;
  }

  function renderCodeHistoryItem(item) {
    const date = new Date(item.ts);
    const timeStr = date.toLocaleString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
    const live = (typeof getSessionLiveState === 'function') ? getSessionLiveState('code', item) : null;
    return `
      <div class="history-item" data-id="${item.id}">
        <div class="history-info">
          <div class="history-title">${escapeHtml(item.title || t('eda.untitled'))} ${sessionStatusBadge(live ? live.status : item.status, live ? live.lastError : item.lastError, live ? live.attention : null)}</div>
          <div class="history-time">${timeStr} · ${item.messageCount || 0} ${t('js.13codehistorypage.3bee8e7c')}${item.workingMs > 0 ? t('js.14codehistoryvirtual.7dfa629f', { p0: formatWorkDuration(item.workingMs) }) : ''}</div>
        </div>
        <div class="history-actions">
          <button class="btn-icon" data-action="continue" title="${t('js.01historypage.88af8083')}"><i class="fa-solid fa-play"></i></button>
          <button class="btn-icon" data-action="export-json" title="${t('js.01historypage.87f22f91')} JSON"><i class="fa-solid fa-file-code"></i></button>
          <button class="btn-icon" data-action="export-md" title="${t('js.01historypage.87f22f91')} Markdown"><i class="fa-solid fa-file-lines"></i></button>
          <button class="btn-icon" data-action="delete" title="${t('ui.mcp.remove')}"><i class="fa-solid fa-trash-can"></i></button>
        </div>
      </div>`;
  }

  function renderCodeHistoryContentItem(item) {
    const date = new Date(item.updatedAt || item.ts || Date.now());
    const timeStr = date.toLocaleString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
    const live = (typeof getSessionLiveState === 'function') ? getSessionLiveState('code', item) : null;
    const snippets = Array.isArray(item.snippets) ? item.snippets.slice(0, 10) : [];
    const snippetsHtml = snippets.map(s => `<div class="history-snippet">${(typeof buildSearchSnippetHtml === 'function') ? buildSearchSnippetHtml(s) : escapeHtml(s.hit || '')}</div>`).join('');
    const moreHtml = (item.snippetTotal && item.snippetTotal > 10)
      ? `<div class="history-snippet-more">${t('js.02historyvirtualscroll.1cb39e38')} ${item.snippetTotal - 10} ${t('js.02historyvirtualscroll.57ca481c')}</div>`
      : '';
    return `
      <div class="history-item history-item-content" data-id="${item.id}">
        <div class="history-info">
          <div class="history-title">${escapeHtml(item.title || t('eda.untitled'))} ${sessionStatusBadge(live ? live.status : item.status, live ? live.lastError : item.lastError, live ? live.attention : null)}</div>
          <div class="history-time">${timeStr} · ${item.messageCount || 0} ${t('js.13codehistorypage.3bee8e7c')}${item.workingMs > 0 ? t('js.14codehistoryvirtual.7dfa629f', { p0: formatWorkDuration(item.workingMs) }) : ''}</div>
          <div class="history-snippets">${snippetsHtml}${moreHtml}</div>
        </div>
        <div class="history-actions">
          <button class="btn-icon" data-action="continue" title="${t('js.01historypage.88af8083')}"><i class="fa-solid fa-play"></i></button>
          <button class="btn-icon" data-action="export-json" title="${t('js.01historypage.87f22f91')} JSON"><i class="fa-solid fa-file-code"></i></button>
          <button class="btn-icon" data-action="export-md" title="${t('js.01historypage.87f22f91')} Markdown"><i class="fa-solid fa-file-lines"></i></button>
          <button class="btn-icon" data-action="delete" title="${t('ui.mcp.remove')}"><i class="fa-solid fa-trash-can"></i></button>
        </div>
      </div>`;
  }

  async function handleCodeHistoryAction(action, item) {
    if (!item || !item.id) return;
    const id = item.id;
    if (action === 'continue') {
      let session = sessionManager ? sessionManager.list('code').find(s => String(s.id) === String(id)) : null;
      if (session) {
        codeCurrentHistoryId = id;
        await activateSession('code', session.key);
        document.querySelector('.nav-item[data-page="code"]')?.click();
        return;
      }
      stopVoicePlayback();
      const loadRes = await window.api.codeLoadHistory(codeWorkspacePath, id);
      if (loadRes.ok && loadRes.data) {
        codeCurrentHistoryId = id;
        const conv = loadRes.data;
        session = await createCodeSession(null, false);
        if (!session) return;
        codeAgent = session.agent;
        await codeAgent.loadFromHistory(conv);
        session.id = String(id);
        session.title = conv.title || session.title;
        if (!window.CibypBackendViews) sessionManager.retag(session, id);
        await activateSession('code', session.key, { force: true });
        document.querySelector('.nav-item[data-page="code"]')?.click();
      }
    } else if (action === 'export-json' || action === 'export-md') {
      const loadRes = await window.api.codeLoadHistory(codeWorkspacePath, id);
      if (!loadRes.ok || !loadRes.data) {
        if (typeof window.showMessageModal === 'function') window.showMessageModal(t('js.13codehistorypage.9b11b3d5'), t('js.01historypage.67533812'), 'error');
        return;
      }
      await exportConversationToFile(loadRes.data, action === 'export-json' ? 'json' : 'md');
    } else if (action === 'delete') {
      const titleForConfirm = item.title || t('js.01historypage.26a0f32c');
      const confirmed = await window.confirmDialog(t('js.01historypage.73b6b4d4', { p0: String(titleForConfirm).slice(0, 40) }), t('js.01historypage.726b6ec5'));
      if (!confirmed) return;
      await (window.CibypBackendViews?.request('deleteHistory', 'code', id, codeWorkspacePath) || window.api.codeDeleteHistory(codeWorkspacePath, id));
      loadCodeHistoryPage();
    }
  }

  async function loadCodeHistoryPageVirtual() {
    const listEl = document.getElementById('code-history-list');
    if (!listEl) return;
    ensureCodeHistoryListAttached();
    HistoryList.showMessage(listEl, t('js.13codehistorypage.98e11916'));
    try {
      const result = await window.api.codeListHistory(codeWorkspacePath);
      if (result.ok && Array.isArray(result.history)) {
        codeHistoryRawItems = result.history;
      } else {
        codeHistoryRawItems = [];
      }
      if (codeHistorySearch) codeHistorySearch.refresh();
      else HistoryList.setItems(listEl, codeHistoryRawItems);
    } catch (e) {
      HistoryList.showMessage(listEl, `<div class="empty-state"><i class="fa-solid fa-triangle-exclamation"></i><p>${escapeHtml(e.message)}</p></div>`);
    }
  }

  // Code mode event handlers
  async function selectCodeWorkspace() {
    const result = await window.api.codeOpenWorkspace();
    if (result.ok && result.path) {
      const opened = await loadCodeFileTree(result.path);
      if (!opened?.ok) return;
      await adoptCodeOSSWorkspace(opened);
    }
  }
  document.getElementById('btn-code-open-workspace')?.addEventListener('click', selectCodeWorkspace);

  document.getElementById('btn-code-new-chat')?.addEventListener('click', () => {
    stopVoicePlayback(); // 清空语音播放队列
    createCodeSession().catch(err => console.error(t('js.14codehistoryvirtual.6a0bf611'), err));
  });

  // 在系统文件管理器中打开当前工作区（Windows 资源管理器 / macOS Finder）
  // 启动时根据平台动态设置按钮 title（Finder / 资源管理器）
  (function _initCodeExplorerBtnTitle() {
    const btn = document.getElementById('btn-code-open-in-explorer');
    if (btn) {
      const fmName = _fileManagerName();
      btn.title = t('js.14codehistoryvirtual.fba86c3c', { p0: fmName });
    }
  })();
  document.getElementById('btn-code-open-in-explorer')?.addEventListener('click', () => {
    if (!codeWorkspacePath) {
      window.showMessageModal(t('js.14codehistoryvirtual.3608eebd'), t('ui.language.notice'), 'warning');
      return;
    }
    window.api.workspaceOpenInExplorer?.(codeWorkspacePath);
  });
