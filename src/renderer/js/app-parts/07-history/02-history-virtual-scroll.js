  // ============ 历史虚拟滚动 + Ctrl/Cmd+F 搜索 + #话题集 ============
  let historyRawItems = [];
  let historySearch = null;
  let historyViewMode = 'all'; // 'all' | 'topics'
  let selectedHistoryTopic = null; // null = 全部带话题的对话
  let topicsContentSearchTimer = null;
  let topicsSearchSeq = 0;

  function renderHistoryTopicPillsHtml(topics) {
    if (!Array.isArray(topics) || !topics.length) return '';
    return `<div class="history-topic-tags">${topics.slice(0, 8).map(tp =>
      `<button type="button" class="history-topic-pill" data-action="filter-topic" data-topic="${escapeHtml(tp)}" title="${t('js.02historyvirtualscroll.6ae25bb2')} #${escapeHtml(tp)}">#${escapeHtml(tp)}</button>`
    ).join('')}</div>`;
  }

  function formatHistoryTime(h) {
    let timeStr = t('js.01historypage.53695a85');
    const ts = h.timestamp ? (typeof h.timestamp === 'number' ? h.timestamp : Date.parse(h.timestamp))
      : (h.updatedAt ? (typeof h.updatedAt === 'number' ? h.updatedAt : Date.parse(h.updatedAt)) : null)
      || (h.createdAt ? (typeof h.createdAt === 'number' ? h.createdAt : Date.parse(h.createdAt)) : null);
    if (ts && !isNaN(ts)) {
      timeStr = new Date(ts).toLocaleString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
    }
    return timeStr;
  }

  function ensureHistoryListAttached() {
    const list = document.getElementById('history-list');
    if (!list || typeof HistoryList === 'undefined') return false;
    if (!list.dataset.hlAttached) {
      list.dataset.hlAttached = '1';
      HistoryList.attach(list, {
        renderItem: renderHistoryItem,
        onAction: handleHistoryAction,
        renderEmpty: () => t('js.01historypage.2c922458'),
        stride: 78,
        overscan: 8
      });
      historySearch = (typeof window.makeHistorySearchV2 === 'function') ? window.makeHistorySearchV2({
        key: 'history',
        inputId: 'history-search-input',
        countId: 'history-search-count',
        listId: 'history-list',
        searchMode: 'chat',
        getRawItems: () => historyRawItems,
        getTitleText: (item) => `${item.title || ''} ${(Array.isArray(item.topics) ? item.topics.map(tp => '#' + tp).join(' ') : '')}`,
        renderItem: renderHistoryItem,
        renderContentItem: renderHistoryContentItem,
        onAction: handleHistoryAction,
        restoreItems: () => HistoryList.setItems(list, historyRawItems)
      }) : null;
      if (historySearch) window.registerPageSearch?.('history', {
        ...historySearch,
        open: () => historyViewMode === 'topics'
          ? document.getElementById('history-topics-search-input')?.focus()
          : historySearch.open()
      });
    }
    return true;
  }

  function renderHistoryItem(h) {
    const timeStr = formatHistoryTime(h);
    const countText = h.messageCount ? t('js.02historyvirtualscroll.74a7e9bb', { p0: h.messageCount }) : '';
    const workText = h.workingMs > 0 ? t('js.02historyvirtualscroll.7dfa629f', { p0: formatWorkDuration(h.workingMs) }) : '';
    const live = (typeof getSessionLiveState === 'function') ? getSessionLiveState('chat', h) : null;
    const status = live ? live.status : h.status;
    const attention = live ? live.attention : null;
    const lastError = live ? live.lastError : h.lastError;
    const topicsHtml = renderHistoryTopicPillsHtml(h.topics);
    return `
      <div class="history-item" data-id="${escapeHtml(h.id)}">
        <div class="history-info">
          <div class="history-title-row">
            <div class="history-title">${escapeHtml(h.title || t('ui.archive.unknown'))} ${sessionStatusBadge(status, lastError, attention)}</div>
            ${topicsHtml}
          </div>
          <div class="history-time">${timeStr}${countText}${workText}</div>
        </div>
        <div class="history-actions">
          <button class="btn-icon" data-action="continue" title="${t('js.01historypage.88af8083')}"><i class="fa-solid fa-play"></i></button>
          <button class="btn-icon" data-action="edit-topics" title="${t('js.02historyvirtualscroll.30afa373')}"><i class="fa-solid fa-hashtag"></i></button>
          <button class="btn-icon" data-action="open-workspace" title="${t('ui.chat.openWorkspace')}"><i class="fa-solid fa-folder-open"></i></button>
          <button class="btn-icon" data-action="export-json" title="${t('js.01historypage.87f22f91')} JSON"><i class="fa-solid fa-file-code"></i></button>
          <button class="btn-icon" data-action="export-md" title="${t('js.01historypage.87f22f91')} Markdown"><i class="fa-solid fa-file-lines"></i></button>
          <button class="btn-icon" data-action="delete" title="${t('ui.mcp.remove')}"><i class="fa-solid fa-trash-can"></i></button>
        </div>
      </div>`;
  }

  function renderHistoryContentItem(h) {
    const timeStr = formatHistoryTime(h);
    const countText = h.messageCount ? t('js.02historyvirtualscroll.74a7e9bb', { p0: h.messageCount }) : '';
    const workText = h.workingMs > 0 ? t('js.02historyvirtualscroll.7dfa629f', { p0: formatWorkDuration(h.workingMs) }) : '';
    const live = (typeof getSessionLiveState === 'function') ? getSessionLiveState('chat', h) : null;
    const snippets = Array.isArray(h.snippets) ? h.snippets.slice(0, 10) : [];
    const snippetsHtml = snippets.map(s => `<div class="history-snippet">${(typeof buildSearchSnippetHtml === 'function') ? buildSearchSnippetHtml(s) : escapeHtml(s.hit || '')}</div>`).join('');
    const moreHtml = (h.snippetTotal && h.snippetTotal > 10)
      ? `<div class="history-snippet-more">${t('js.02historyvirtualscroll.1cb39e38')} ${h.snippetTotal - 10} ${t('js.02historyvirtualscroll.57ca481c')}</div>`
      : '';
    const topicsHtml = renderHistoryTopicPillsHtml(h.topics);
    return `
      <div class="history-item history-item-content" data-id="${escapeHtml(h.id)}">
        <div class="history-info">
          <div class="history-title">${escapeHtml(h.title || t('ui.archive.unknown'))} ${sessionStatusBadge(live ? live.status : h.status, live ? live.lastError : h.lastError, live ? live.attention : null)}</div>
          <div class="history-time">${timeStr}${countText}${workText}</div>
          ${topicsHtml}
          <div class="history-snippets">${snippetsHtml}${moreHtml}</div>
        </div>
        <div class="history-actions">
          <button class="btn-icon" data-action="continue" title="${t('js.01historypage.88af8083')}"><i class="fa-solid fa-play"></i></button>
          <button class="btn-icon" data-action="edit-topics" title="${t('js.02historyvirtualscroll.30afa373')}"><i class="fa-solid fa-hashtag"></i></button>
          <button class="btn-icon" data-action="open-workspace" title="${t('ui.chat.openWorkspace')}"><i class="fa-solid fa-folder-open"></i></button>
          <button class="btn-icon" data-action="export-json" title="${t('js.01historypage.87f22f91')} JSON"><i class="fa-solid fa-file-code"></i></button>
          <button class="btn-icon" data-action="export-md" title="${t('js.01historypage.87f22f91')} Markdown"><i class="fa-solid fa-file-lines"></i></button>
          <button class="btn-icon" data-action="delete" title="${t('ui.mcp.remove')}"><i class="fa-solid fa-trash-can"></i></button>
        </div>
      </div>`;
  }

  function sanitizeHistoryFileName(name) {
    return (name || t('v3.bridge.8d104761')).replace(/[\\/:*?"<>|]/g, '_');
  }

  function buildHistoryMarkdown(conv) {
    const title = conv.title || t('ui.archive.unknown');
    const createdAt = conv.createdAt ? new Date(conv.createdAt).toLocaleString('zh-CN') : '';
    const updatedAt = conv.updatedAt ? new Date(conv.updatedAt).toLocaleString('zh-CN') : '';
    const lines = [];
    lines.push(`# ${title}`);
    lines.push('');
    if (createdAt) lines.push(t('js.01historypage.0c7bac5d', { p0: createdAt }));
    if (updatedAt) lines.push(t('js.01historypage.44184359', { p0: updatedAt }));
    if (conv.workspacePath) lines.push(t('js.01historypage.cdeb01ab', { p0: conv.workspacePath }));
    lines.push('');
    (conv.messages || []).forEach(msg => {
      if (msg.metadata?.kind === 'context-update') return;
      const role = msg.role || 'assistant';
      const roleName = role === 'user' ? t('js.03onboardingfreenotice.9ba763ea') : role === 'assistant' ? 'AI' : role === 'system' ? t('v3.cat.system') : t('ui.sidebar.tools');
      lines.push(`## ${roleName}`);
      if (role === 'assistant') lines.push(ReasoningData.markdown(msg));
      if (role === 'tool') {
        let toolContent = msg.content;
        try { toolContent = JSON.stringify(JSON.parse(msg.content), null, 2); } catch {}
        lines.push('```json');
        lines.push(toolContent || '');
        lines.push('```');
      } else {
        lines.push(msg.content || '');
      }
      lines.push('');
    });
    return lines.join('\n');
  }

  /**
   * 共享的对话导出实现（Chat / Code / Babe 历史与 /export 命令共用）：
   * 原生保存对话框 + 与 Chat 历史一致的 JSON / Markdown 格式。
   * @returns {Promise<string|null>} 成功返回保存路径；用户取消/失败返回 null
   */
  async function exportConversationToFile(conv, format) {
    if (!conv) return null;
    const settings = await readSettings();
    conv = ReasoningData.retention(conv, settings.llm?.preserveEncryptedReasoning === true);
    const isJson = format === 'json';
    const filename = `${sanitizeHistoryFileName(conv.title || t('v3.bridge.8d104761'))}.${isJson ? 'json' : 'md'}`;
    const result = await window.api.saveFileDialog({
      title: isJson ? t('js.01historypage.4b1971f1') : t('js.01historypage.bf7d9467'),
      defaultPath: filename,
      filters: isJson ? [{ name: 'JSON', extensions: ['json'] }] : [{ name: 'Markdown', extensions: ['md'] }]
    });
    if (!result.ok || !result.path) return null;
    const content = isJson ? JSON.stringify(conv, null, 2) : buildHistoryMarkdown(conv);
    const saveResult = await window.api.writeFile(result.path, content);
    if (saveResult.ok) {
      if (typeof window.showMessageModal === 'function') {
        window.showMessageModal(t('js.01historypage.18623f90', { p0: result.path }), t('js.01historypage.c893536c'), 'success');
      }
      return result.path;
    }
    if (typeof window.showMessageModal === 'function') {
      window.showMessageModal(`${t('js.01historypage.38ab5838')}${saveResult.error || t('ui.tui.unknownError')}`, t('js.01historypage.67533812'), 'error');
    }
    return null;
  }

  async function openEditTopicsModal(item) {
    if (!item || !item.id || typeof window.api.historySetTopics !== 'function') return;
    let draft = mergeTopics(Array.isArray(item.topics) ? item.topics : []);
    const overlay = document.createElement('div');
    overlay.className = 'modal-overlay';
    overlay.style.cssText = 'display:flex;align-items:center;justify-content:center;z-index:9600;background:rgba(0,0,0,0.48);';
    const card = document.createElement('div');
    card.className = 'modal-content';
    card.style.cssText = 'width:min(460px,92vw);padding:20px;border-radius:14px;background:var(--bg-elevated,var(--bg-secondary));border:1px solid var(--border);box-shadow:var(--shadow-lg);';
    card.innerHTML = `
      <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:12px;">
        <h3 style="margin:0;font-size:15px;"><i class="fa-solid fa-hashtag" style="color:var(--accent);margin-right:6px;"></i>${t('js.02historyvirtualscroll.4d6e63cd')}</h3>
        <button type="button" class="btn-icon" data-close aria-label="${t('ui.common.close')}"><i class="fa-solid fa-xmark"></i></button>
      </div>
      <div style="font-size:12px;color:var(--text-secondary);margin-bottom:10px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(item.title || t('ui.archive.unknown'))}</div>
      <div class="history-topic-tags" data-chips style="min-height:28px;margin-bottom:12px;"></div>
      <div style="display:flex;gap:8px;margin-bottom:14px;">
        <input type="text" data-input placeholder="${t('js.02historyvirtualscroll.6222fff4')}" style="flex:1;padding:8px 10px;border-radius:8px;border:1px solid var(--border);background:var(--bg-primary);color:var(--text-primary);font-size:13px;" autocomplete="off">
        <button type="button" class="btn-secondary" data-add>${t('v3.bridge.94191ce2')}</button>
      </div>
      <div style="display:flex;justify-content:flex-end;gap:8px;">
        <button type="button" class="btn-secondary" data-close>${t('ui.camera.cancel')}</button>
        <button type="button" class="btn-primary" data-save>${t('js.02historyvirtualscroll.154dacdb')}</button>
      </div>`;
    overlay.appendChild(card);
    document.body.appendChild(overlay);

    const chipsEl = card.querySelector('[data-chips]');
    const inputEl = card.querySelector('[data-input]');
    const renderChips = () => {
      if (!draft.length) {
        chipsEl.innerHTML = t('js.02historyvirtualscroll.6fea63d5');
        return;
      }
      chipsEl.innerHTML = draft.map((tp, idx) =>
        `<span class="history-topic-pill">#${escapeHtml(tp)} <button type="button" data-rm="${idx}" style="border:none;background:none;color:inherit;cursor:pointer;padding:0 0 0 4px;" aria-label="${t('js.02historyvirtualscroll.cbf083ce')}</button></span>`
      ).join('');
      chipsEl.querySelectorAll('[data-rm]').forEach(btn => {
        btn.addEventListener('click', () => {
          draft.splice(Number(btn.dataset.rm), 1);
          renderChips();
        });
      });
    };
    const addFromInput = () => {
      const raw = String(inputEl.value || '').trim();
      if (!raw) return;
      const pieces = raw.split(/[\s,，;；]+/).map(s => normalizeTopic(s)).filter(Boolean);
      draft = mergeTopics(draft, pieces);
      inputEl.value = '';
      renderChips();
    };
    renderChips();
    inputEl.focus();

    const closeModal = () => overlay.remove();
    overlay.addEventListener('click', e => { if (e.target === overlay) closeModal(); });
    card.querySelectorAll('[data-close]').forEach(btn => btn.addEventListener('click', closeModal));
    card.querySelector('[data-add]').addEventListener('click', addFromInput);
    inputEl.addEventListener('keydown', e => {
      if (e.key === 'Enter') { e.preventDefault(); addFromInput(); }
      else if (e.key === 'Escape') closeModal();
    });
    card.querySelector('[data-save]').addEventListener('click', async () => {
      addFromInput();
      const res = await window.api.historySetTopics(item.id, draft).catch(err => ({ ok: false, error: err.message }));
      if (!res?.ok) {
        showToast(res?.error || t('js.02historyvirtualscroll.30ea8ae8'), 'error');
        return;
      }
      item.topics = res.topics || draft;
      const existing = historyRawItems.find(h => String(h.id) === String(item.id));
      if (existing) Object.assign(existing, { topics: item.topics, topicsManual: true });
      window.CibypComposerMentions?.invalidateTopicCache?.();
      closeModal();
      refreshHistoryViews();
      showToast(t('js.02historyvirtualscroll.51ac30b4'), 'success', 2000);
    });
  }

  async function handleHistoryAction(action, item, eventOrBtn) {
    if (action === 'filter-topic') {
      const btnEl = eventOrBtn?.target?.closest?.('[data-action]') || eventOrBtn;
      const topic = btnEl?.dataset?.topic || item?.topic;
      if (topic) openHistoryTopic(topic);
      return;
    }
    if (!item || !item.id) return;
    const id = item.id;

    if (action === 'edit-topics') {
      await openEditTopicsModal(item);
      return;
    }

    if (action === 'continue') {
      const existing = sessionManager ? sessionManager.list('chat').find(s => String(s.id) === String(id)) : null;
      if (existing) {
        await activateSession('chat', existing.key);
        navigatePage('chat');
        return;
      }
      stopVoicePlayback();
      const conv = await window.api.historyGet(id);
      if (!conv) return;
      const ag = new Agent();
      ag.mode = 'chat';
      await ag.init();
      await ag.loadFromHistory(conv);
      wireChatAgent(ag);
      const target = sessionManager.registerAgent('chat', ag, { id: conv.id, title: conv.title || t('ui.archive.unknown') });
      agent = ag;
      await activateSession('chat', target.key, { force: true });
      navigatePage('chat');
    } else if (action === 'open-workspace') {
      const conv = await window.api.historyGet(id);
      if (conv?.workspacePath) {
        window.api.workspaceOpenInExplorer(conv.workspacePath);
      } else {
        alert(t('js.01historypage.45afa838'));
      }
    } else if (action === 'export-json' || action === 'export-md') {
      const conv = await window.api.historyGet(id);
      if (!conv) return;
      await exportConversationToFile(conv, action === 'export-json' ? 'json' : 'md');
    } else if (action === 'delete') {
      const conv = await window.api.historyGet(id).catch(() => null);
      const titleForConfirm = conv?.title || t('js.01historypage.26a0f32c');
      const confirmed = await window.confirmDialog(t('js.01historypage.73b6b4d4', { p0: String(titleForConfirm).slice(0, 40) }), t('js.01historypage.726b6ec5'));
      if (!confirmed) return;
      await (window.CibypBackendViews?.request('deleteHistory', 'chat', id) || window.api.historyDelete(id));
        if (!window.CibypBackendViews && agent.conversationId === id) {
        agent.newConversation();
        clearChatMessagesUI();
        setTitlebarTitle(t('ui.archive.unknown'));
      }
      loadHistoryPage();
    }
  }

  function setHistoryViewMode(mode, topicToSelect) {
    clearTimeout(topicsContentSearchTimer);
    topicsSearchSeq++;
    historyViewMode = mode === 'topics' ? 'topics' : 'all';
    if (topicToSelect !== undefined) selectedHistoryTopic = topicToSelect;
    const btnAll = document.getElementById('btn-history-view-all');
    const btnTopics = document.getElementById('btn-history-view-topics');
    const listEl = document.getElementById('history-list');
    const topicsViewEl = document.getElementById('history-topics-view');
    const allSearchBar = document.getElementById('history-all-search-bar');
    if (btnAll) {
      btnAll.classList.toggle('active', historyViewMode === 'all');
      btnAll.setAttribute('aria-selected', String(historyViewMode === 'all'));
    }
    if (btnTopics) {
      btnTopics.classList.toggle('active', historyViewMode === 'topics');
      btnTopics.setAttribute('aria-selected', String(historyViewMode === 'topics'));
    }
    listEl?.classList.toggle('hidden', historyViewMode === 'topics');
    allSearchBar?.classList.toggle('hidden', historyViewMode === 'topics');
    topicsViewEl?.classList.toggle('hidden', historyViewMode !== 'topics');
    HistoryList.scrollToTop(listEl);
    if (historyViewMode === 'topics') {
      renderHistoryTopicsView();
    } else historySearch?.refresh();
  }

  function renderHistoryTopicsSidebar() {
    const listEl = document.getElementById('history-topics-list');
    const badgeEl = document.getElementById('history-topics-total-badge');
    if (!listEl) return;
    const index = buildTopicIndex(historyRawItems);
    if (badgeEl) {
      badgeEl.textContent = String(index.topics.length);
      badgeEl.classList.toggle('hidden', index.topics.length === 0);
    }
    const filterQ = String(document.getElementById('history-topics-filter-input')?.value || '').trim().replace(/^[#＃]+\s*/, '').toLowerCase();
    const visibleTopics = filterQ
      ? index.topics.filter(t => t.topic.toLowerCase().includes(filterQ))
      : index.topics;

    const rows = [];
    rows.push(`
      <button type="button" class="history-topic-nav-item${selectedHistoryTopic === null ? ' active' : ''}" data-topic-nav="">
        <span class="history-topic-nav-name"><i class="fa-solid fa-layer-group" style="margin-right:6px;"></i>${t('js.02historyvirtualscroll.079ebe1b')}</span>
        <span class="history-topic-nav-count">${index.taggedCount}</span>
      </button>`);
    if (!visibleTopics.length) {
      rows.push(`<div class="composer-mention-empty">${index.topics.length ? t('js.02historyvirtualscroll.ffcdf177') : t('js.02historyvirtualscroll.ea5188e3')}</div>`);
    } else {
      for (const bucket of visibleTopics) {
        const active = selectedHistoryTopic && selectedHistoryTopic.toLowerCase() === bucket.topic.toLowerCase();
        rows.push(`
          <button type="button" class="history-topic-nav-item${active ? ' active' : ''}" data-topic-nav="${escapeHtml(bucket.topic)}">
            <span class="history-topic-nav-name">#${escapeHtml(bucket.topic)}</span>
            <span class="history-topic-nav-count">${bucket.count}</span>
          </button>`);
      }
    }
    listEl.innerHTML = rows.join('');
    listEl.querySelectorAll('[data-topic-nav]').forEach(btn => {
      btn.addEventListener('click', () => {
        selectedHistoryTopic = btn.dataset.topicNav || null;
        renderHistoryTopicsView();
      });
    });
  }

  async function renderHistoryTopicsItems(offset = 0) {
    const seq = ++topicsSearchSeq;
    const itemsEl = document.getElementById('history-topics-items');
    const titleEl = document.getElementById('history-topics-active-title');
    const countEl = document.getElementById('history-topics-active-count');
    if (!itemsEl) return;
    if (!offset) {
      itemsEl.scrollTop = 0;
      if (countEl) countEl.textContent = '';
    }

    const searchQuery = String(document.getElementById('history-topics-search-input')?.value || '').trim();
    const searchMode = document.getElementById('history-topics-search-mode')?.value || 'title';

    if (titleEl) {
      if (selectedHistoryTopic) {
        titleEl.removeAttribute('data-i18n');
        titleEl.textContent = selectedHistoryTopic;
      } else {
        titleEl.setAttribute('data-i18n', 'v3.ui.454672c5');
        titleEl.textContent = t('v3.ui.454672c5');
      }
    }

    if (searchQuery && searchMode === 'content' && typeof window.api.historySearch === 'function') {
      if (!offset) itemsEl.innerHTML = t('js.02historyvirtualscroll.d815d2c3');
      const res = await window.api.historySearch({
        mode: 'chat',
        field: 'content',
        taggedOnly: true,
        topic: selectedHistoryTopic || undefined,
        query: searchQuery,
        offset,
        limit: 40,
      }).catch(err => ({ ok: false, error: err.message }));
      if (seq !== topicsSearchSeq) return;
      if (!res?.ok) {
        itemsEl.innerHTML = `<div class="empty-state"><i class="fa-solid fa-triangle-exclamation"></i><p>${escapeHtml(res?.error || t('core.liteeditor.b9786d51'))}</p></div>`;
        return;
      }
      const list = filterHistoriesByTopic(
        (Array.isArray(res.results) ? res.results : []).filter(h => h.topics?.length),
        selectedHistoryTopic,
      );
      if (countEl) countEl.textContent = t('js.02historyvirtualscroll.77f73339', { p0: res.total ?? list.length });
      if (!list.length) {
        itemsEl.innerHTML = t('js.02historyvirtualscroll.c88decfe');
        return;
      }
      if (!offset) itemsEl.replaceChildren();
      itemsEl.querySelector('.history-topics-more')?.remove();
      itemsEl.insertAdjacentHTML('beforeend', list.map(h => renderHistoryContentItem(h)).join(''));
      if (res.hasMore) {
        const more = document.createElement('button');
        more.className = 'btn btn-sm history-topics-more';
        more.type = 'button';
        more.textContent = t('v3.ui.3a0fab49');
        more.addEventListener('click', () => {
          if (seq !== topicsSearchSeq) return;
          more.disabled = true;
          void renderHistoryTopicsItems(offset + res.results.length);
        });
        itemsEl.append(more);
      }
      return;
    }

    const basePool = filterHistoriesByTopic(historyRawItems, selectedHistoryTopic, searchQuery, true);
    if (countEl) countEl.textContent = t('js.02historyvirtualscroll.30d0b3f7', { p0: basePool.length });
    if (!basePool.length) {
      itemsEl.innerHTML = `<div class="empty-state"><i class="fa-solid fa-hashtag"></i><p>${
        searchQuery
          ? t('js.02historyvirtualscroll.25f92743')
          : t('js.02historyvirtualscroll.af297367')
      }</p></div>`;
      return;
    }
    itemsEl.innerHTML = basePool.map(h => renderHistoryItem(h)).join('');
  }

  function renderHistoryTopicsView() {
    renderHistoryTopicsSidebar();
    void renderHistoryTopicsItems();
  }

  function refreshHistoryViews() {
    const list = document.getElementById('history-list');
    if (list) {
      if (historySearch) historySearch.refresh();
      else HistoryList.setItems(list, historyRawItems);
    }
    // Only a fresh index may invalidate a deep link opened from a message.
    if (selectedHistoryTopic && !filterHistoriesByTopic(historyRawItems, selectedHistoryTopic).length) {
      selectedHistoryTopic = null;
    }
    renderHistoryTopicsSidebar();
    if (historyViewMode === 'topics') {
      void renderHistoryTopicsItems();
    }
  }

  function openHistoryTopic(topic) {
    const norm = normalizeTopic(topic);
    if (!norm) return;
    const filter = document.getElementById('history-topics-filter-input');
    const query = document.getElementById('history-topics-search-input');
    if (filter) filter.value = '';
    if (query) query.value = '';
    if (!document.getElementById('page-history')?.classList.contains('active')) navigatePage('history');
    setHistoryViewMode('topics', norm);
  }
  window.openHistoryTopic = openHistoryTopic;

  function ensureHistoryTopicsControlsWired() {
    const viewAllBtn = document.getElementById('btn-history-view-all');
    if (!viewAllBtn || viewAllBtn.dataset.topicsWired) return;
    viewAllBtn.dataset.topicsWired = '1';
    viewAllBtn.addEventListener('click', () => setHistoryViewMode('all'));
    document.getElementById('btn-history-view-topics')?.addEventListener('click', () => setHistoryViewMode('topics'));
    document.getElementById('history-topics-filter-input')?.addEventListener('input', () => renderHistoryTopicsSidebar());
    const topicSearchInput = document.getElementById('history-topics-search-input');
    const topicSearchMode = document.getElementById('history-topics-search-mode');
    const scheduleTopicsSearch = () => {
      topicsSearchSeq++;
      clearTimeout(topicsContentSearchTimer);
      topicsContentSearchTimer = setTimeout(() => void renderHistoryTopicsItems(), 180);
    };
    topicSearchInput?.addEventListener('input', scheduleTopicsSearch);
    topicSearchMode?.addEventListener('change', () => void renderHistoryTopicsItems());
    document.getElementById('history-topics-items')?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-action]');
      if (!btn) return;
      const action = btn.dataset.action;
      if (action === 'filter-topic') {
        if (btn.dataset.topic) openHistoryTopic(btn.dataset.topic);
        return;
      }
      const card = btn.closest('.history-item');
      const id = card?.dataset?.id;
      const item = historyRawItems.find(h => String(h.id) === String(id)) || (id ? { id } : null);
      if (item) void handleHistoryAction(action, item, btn);
    });
  }

  async function loadHistoryPageVirtual() {
    const list = document.getElementById('history-list');
    if (!list) return;
    ensureHistoryListAttached();
    ensureHistoryTopicsControlsWired();
    HistoryList.showMessage(list, t('js.02historyvirtualscroll.62851a0c'));
    try {
      const histories = await window.api.historyList();
      historyRawItems = Array.isArray(histories) ? histories : [];
      refreshHistoryViews();
    } catch (e) {
      HistoryList.showMessage(list, `<div class="empty-state"><i class="fa-solid fa-triangle-exclamation"></i><p>${t('js.02historyvirtualscroll.f1d6e341')}: ${escapeHtml(e.message || '')}</p></div>`);
    }
  }
