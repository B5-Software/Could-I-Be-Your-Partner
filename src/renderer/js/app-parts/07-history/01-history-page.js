  // ---- History Page ----
  async function loadHistoryPage() {
    const list = document.getElementById('history-list');
    if (!list) return;

    // Remote 模式：通过 WS 拉取远端历史，继续/删除均转发到远端
    if (isRemoteMode && remoteWs && remoteWs.readyState === WebSocket.OPEN) {
      list.innerHTML = t('js.01historypage.bc36c39d');
      try {
        const resp = await remoteWsRequest({ type: 'getHistory' }, 'history', 8000);
        const histories = resp.history || [];
        if (!histories || histories.length === 0) {
          list.innerHTML = t('js.01historypage.4cece280');
          return;
        }
        list.innerHTML = histories.map(h => {
          let timeStr = t('js.01historypage.53695a85');
          const ts = h.timestamp ? (typeof h.timestamp === 'number' ? h.timestamp : Date.parse(h.timestamp))
            : (h.createdAt ? (typeof h.createdAt === 'number' ? h.createdAt : Date.parse(h.createdAt)) : null);
          if (ts && !isNaN(ts)) timeStr = new Date(ts).toLocaleString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
          return `
          <div class="history-item" data-id="${escapeHtml(h.id)}">
            <div class="history-info">
            <div class="history-title">${escapeHtml(h.title || t('ui.archive.unknown'))} ${sessionStatusBadge(h.status || 'idle', null)}</div>
              <div class="history-time">${timeStr}</div>
            </div>
            <div class="history-actions">
              <button class="btn-icon history-continue" data-id="${escapeHtml(h.id)}" title="${t('js.01historypage.88af8083')}"><i class="fa-solid fa-play"></i></button>
              <button class="btn-icon history-delete" data-id="${escapeHtml(h.id)}" title="${t('ui.mcp.remove')}"><i class="fa-solid fa-trash-can"></i></button>
            </div>
          </div>`;
        }).join('');
        list.querySelectorAll('.history-continue').forEach(btn => {
          btn.addEventListener('click', () => {
            if (!remoteWs || remoteWs.readyState !== WebSocket.OPEN) return;
            remoteWs.send(JSON.stringify({ type: 'loadConversation', id: btn.dataset.id }));
            // 高亮当前项；远端加载后会推送 messagesSync
            list.querySelectorAll('.history-item').forEach(el => el.classList.toggle('active', el.dataset.id === btn.dataset.id));
            // 切换到对话页
            navigatePage('chat');
            clearChatMessagesUI();
            addThinkingIndicator();
          });
        });
        list.querySelectorAll('.history-delete').forEach(btn => {
          btn.addEventListener('click', async () => {
            if (!confirm(t('js.01historypage.d7a368d9'))) return;
            try {
              await remoteWsRequest({ type: 'deleteConversation', id: btn.dataset.id }, 'conversationDeleted', 8000);
            } catch (e) { /* 忽略，仍刷新列表 */ }
            loadHistoryPage();
          });
        });
      } catch (e) {
        list.innerHTML = `<div class="empty-state"><i class="fa-solid fa-triangle-exclamation"></i><p>${t('js.01historypage.472eb5d3')}: ${escapeHtml(e.message || '')}</p></div>`;
      }
      return;
    }

    // 本地模式：优先走虚拟滚动 + 搜索 + 事件委托；下方旧的全量渲染保留为回退
    if (typeof HistoryList !== 'undefined') {
      await loadHistoryPageVirtual();
      return;
    }

    const histories = await window.api.historyList();
    if (!histories || histories.length === 0) {
      list.innerHTML = t('js.01historypage.2c922458');
      return;
    }
    list.innerHTML = histories.map(h => {
      let timeStr = t('js.01historypage.53695a85');
      if (h.timestamp) {
        const ts = typeof h.timestamp === 'number' ? h.timestamp : Date.parse(h.timestamp);
        if (!isNaN(ts)) {
          timeStr = new Date(ts).toLocaleString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
        }
      } else if (h.createdAt) {
        const ts = typeof h.createdAt === 'number' ? h.createdAt : Date.parse(h.createdAt);
        if (!isNaN(ts)) {
          timeStr = new Date(ts).toLocaleString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
        }
      }
      const live = (typeof getSessionLiveState === 'function') ? getSessionLiveState('chat', h) : null;
      return `
      <div class="history-item" data-id="${h.id}">
        <div class="history-info">
          <div class="history-title">${escapeHtml(h.title || t('ui.archive.unknown'))} ${sessionStatusBadge(live ? live.status : h.status, live ? live.lastError : h.lastError, live ? live.attention : null)}</div>
          <div class="history-time">${timeStr}</div>
        </div>
        <div class="history-actions">
          <button class="btn-icon history-continue" data-id="${h.id}" title="${t('js.01historypage.88af8083')}"><i class="fa-solid fa-play"></i></button>
          <button class="btn-icon history-open-workspace" data-id="${h.id}" title="${t('ui.chat.openWorkspace')}"><i class="fa-solid fa-folder-open"></i></button>
          <button class="btn-icon history-export-json" data-id="${h.id}" title="${t('js.01historypage.87f22f91')} JSON"><i class="fa-solid fa-file-code"></i></button>
          <button class="btn-icon history-export-md" data-id="${h.id}" title="${t('js.01historypage.87f22f91')} Markdown"><i class="fa-solid fa-file-lines"></i></button>
          <button class="btn-icon history-delete" data-id="${h.id}" title="${t('ui.mcp.remove')}"><i class="fa-solid fa-trash-can"></i></button>
        </div>
      </div>
      `;
    }).join('');

    const sanitizeFileName = (name) => (name || t('v3.bridge.8d104761')).replace(/[\\/:*?"<>|]/g, '_');
    const buildMarkdown = (conv) => {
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
    };

    list.querySelectorAll('.history-continue').forEach(btn => {
      btn.addEventListener('click', async () => {
        const existing = sessionManager ? sessionManager.list('chat').find(s => String(s.id) === String(btn.dataset.id)) : null;
        if (existing) {
          await activateSession('chat', existing.key);
          navigatePage('chat');
          return;
        }
        stopVoicePlayback(); // 切换会话前清空语音播放队列
        const conv = await window.api.historyGet(btn.dataset.id);
        if (conv) {
          const ag = new Agent();
          ag.mode = 'chat';
          await ag.init();
          await ag.loadFromHistory(conv);
          wireChatAgent(ag);
          const target = sessionManager.registerAgent('chat', ag, { id: conv.id, title: conv.title || t('ui.archive.unknown') });
          agent = ag;
          await activateSession('chat', target.key, { force: true });
          navigatePage('chat');
        }
      });
    });

    list.querySelectorAll('.history-open-workspace').forEach(btn => {
      btn.addEventListener('click', async () => {
        const conv = await window.api.historyGet(btn.dataset.id);
        if (conv?.workspacePath) {
          window.api.workspaceOpenInExplorer(conv.workspacePath);
        } else {
          alert(t('js.01historypage.45afa838'));
        }
      });
    });

    list.querySelectorAll('.history-export-json').forEach(btn => {
      btn.addEventListener('click', async () => {
        const conv = await window.api.historyGet(btn.dataset.id);
        if (!conv) return;
        const filename = `${sanitizeFileName(conv.title || t('v3.bridge.8d104761'))}.json`;
        const result = await window.api.saveFileDialog({
          title: t('js.01historypage.4b1971f1'),
          defaultPath: filename,
          filters: [{ name: 'JSON', extensions: ['json'] }]
        });
        if (!result.ok || !result.path) return;
        const content = JSON.stringify(ReasoningData.retention(conv, (await readSettings()).llm?.preserveEncryptedReasoning === true), null, 2);
        const saveResult = await window.api.writeFile(result.path, content);
        if (saveResult.ok) {
          showMessageModal(t('js.01historypage.18623f90', { p0: result.path }), t('js.01historypage.c893536c'), 'success');
        } else {
          showMessageModal(`${t('js.01historypage.38ab5838')}${saveResult.error || t('ui.tui.unknownError')}`, t('js.01historypage.67533812'), 'error');
        }
      });
    });

    list.querySelectorAll('.history-export-md').forEach(btn => {
      btn.addEventListener('click', async () => {
        const conv = await window.api.historyGet(btn.dataset.id);
        if (!conv) return;
        const filename = `${sanitizeFileName(conv.title || t('v3.bridge.8d104761'))}.md`;
        const result = await window.api.saveFileDialog({
          title: t('js.01historypage.bf7d9467'),
          defaultPath: filename,
          filters: [{ name: 'Markdown', extensions: ['md'] }]
        });
        if (!result.ok || !result.path) return;
        const content = buildHistoryMarkdown(ReasoningData.retention(conv, (await readSettings()).llm?.preserveEncryptedReasoning === true));
        const saveResult = await window.api.writeFile(result.path, content);
        if (saveResult.ok) {
          showMessageModal(t('js.01historypage.18623f90', { p0: result.path }), t('js.01historypage.c893536c'), 'success');
        } else {
          showMessageModal(`${t('js.01historypage.38ab5838')}${saveResult.error || t('ui.tui.unknownError')}`, t('js.01historypage.67533812'), 'error');
        }
      });
    });

    list.querySelectorAll('.history-delete').forEach(btn => {
      btn.addEventListener('click', async () => {
        // 对齐 Babe 模式：删除历史记录前二次确认，防止误删
        const conv = await window.api.historyGet(btn.dataset.id).catch(() => null);
        const titleForConfirm = conv?.title || t('js.01historypage.26a0f32c');
        const confirmed = await window.confirmDialog(t('js.01historypage.73b6b4d4', { p0: String(titleForConfirm).slice(0, 40) }), t('js.01historypage.726b6ec5'));
        if (!confirmed) return;
        await (window.CibypBackendViews?.request('deleteHistory', 'chat', btn.dataset.id) || window.api.historyDelete(btn.dataset.id));
        if (!window.CibypBackendViews && agent.conversationId === btn.dataset.id) {
          agent.newConversation();
          clearChatMessagesUI();
          setTitlebarTitle(t('ui.archive.unknown'));
        }
        loadHistoryPage();
      });
    });
    // 增量推送：替换历史列表内容
    WebUIMirror.pushDomEvent({ type: 'dom_replace', container: '#history-list', html: list.innerHTML });
  }
