  async function loadCodeHistoryPage() {
    const listEl = document.getElementById('code-history-list');
    const descEl = document.getElementById('code-history-desc');
    if (!listEl) return;
    if (!codeWorkspacePath) {
      listEl.innerHTML = t('js.13codehistorypage.26a4a78b');
      if (descEl) descEl.textContent = t('html.index.753701d9');
      return;
    }
    if (descEl) descEl.textContent = t('js.13codehistorypage.933589dc', { p0: codeWorkspacePath });
    if (typeof HistoryList !== 'undefined') {
      await loadCodeHistoryPageVirtual();
      return;
    }
    listEl.innerHTML = t('js.13codehistorypage.98e11916');
    try {
      const result = await window.api.codeListHistory(codeWorkspacePath);
      if (result.ok && result.history && result.history.length > 0) {
        // 对齐 Chat 模式结构：history-info(标题+时间) / history-actions(按钮组)
        listEl.innerHTML = result.history.map(item => {
          const date = new Date(item.ts);
          const timeStr = date.toLocaleString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
          const live = (typeof getSessionLiveState === 'function') ? getSessionLiveState('code', item) : null;
          return `
          <div class="history-item" data-id="${item.id}">
            <div class="history-info">
              <div class="history-title">${escapeHtml(item.title || t('eda.untitled'))} ${sessionStatusBadge(live ? live.status : item.status, live ? live.lastError : item.lastError, live ? live.attention : null)}</div>
              <div class="history-time">${timeStr} · ${item.messageCount || 0} ${t('js.13codehistorypage.3bee8e7c')}${item.workingMs > 0 ? t('js.13codehistorypage.7dfa629f', { p0: formatWorkDuration(item.workingMs) }) : ''}</div>
            </div>
            <div class="history-actions">
              <button class="btn-icon history-continue" data-id="${item.id}" title="${t('js.01historypage.88af8083')}"><i class="fa-solid fa-play"></i></button>
              <button class="btn-icon history-export-json" data-id="${item.id}" title="${t('js.01historypage.87f22f91')}JSON"><i class="fa-solid fa-file-code"></i></button>
              <button class="btn-icon history-export-md" data-id="${item.id}" title="${t('js.01historypage.87f22f91')}Markdown"><i class="fa-solid fa-file-lines"></i></button>
              <button class="btn-icon history-delete" data-id="${item.id}" title="${t('ui.mcp.remove')}"><i class="fa-solid fa-trash-can"></i></button>
            </div>
          </div>`;
        }).join('');
        listEl.querySelectorAll('.history-continue').forEach(btn => {
          btn.addEventListener('click', async () => {
            const id = btn.dataset.id;
            let session = sessionManager ? sessionManager.list('code').find(s => String(s.id) === String(id)) : null;
            if (session) {
              codeCurrentHistoryId = id;
              await activateSession('code', session.key);
              document.querySelector('.nav-item[data-page="code"]')?.click();
              return;
            }
            stopVoicePlayback(); // 切换会话前清空语音播放队列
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
          });
        });
        listEl.querySelectorAll('.history-delete').forEach(btn => {
          btn.addEventListener('click', async () => {
            // 对齐 Babe 模式：删除 Code 历史记录前二次确认，防止误删
            const titleForConfirm = btn.closest('.history-item')?.querySelector('.history-title')?.textContent?.trim() || t('js.01historypage.26a0f32c');
            const confirmed = await window.confirmDialog(t('js.01historypage.73b6b4d4', { p0: String(titleForConfirm).slice(0, 40) }), t('js.01historypage.726b6ec5'));
            if (!confirmed) return;
            await (window.CibypBackendViews?.request('deleteHistory', 'code', btn.dataset.id, codeWorkspacePath) || window.api.codeDeleteHistory(codeWorkspacePath, btn.dataset.id));
            loadCodeHistoryPage();
          });
        });
        const bindCodeExport = (btn, isJson) => {
          btn.addEventListener('click', async () => {
            const loadRes = await window.api.codeLoadHistory(codeWorkspacePath, btn.dataset.id);
            if (!loadRes.ok || !loadRes.data) {
              if (typeof window.showMessageModal === 'function') window.showMessageModal(t('js.13codehistorypage.9b11b3d5'), t('js.01historypage.67533812'), 'error');
              return;
            }
            await exportConversationToFile(loadRes.data, isJson ? 'json' : 'md');
          });
        };
        listEl.querySelectorAll('.history-export-json').forEach(btn => bindCodeExport(btn, true));
        listEl.querySelectorAll('.history-export-md').forEach(btn => bindCodeExport(btn, false));
      } else {
        listEl.innerHTML = t('js.13codehistorypage.d8358537');
      }
      // 推送历史列表到 WebUI/Remote
      WebUIMirror.pushDomEvent({ type: 'dom_replace', container: '#page-code-history', html: document.getElementById('page-code-history').innerHTML });
    } catch (e) {
      listEl.innerHTML = `<div class="empty-state"><i class="fa-solid fa-triangle-exclamation"></i><p>${e.message}</p></div>`;
      WebUIMirror.pushDomEvent({ type: 'dom_replace', container: '#page-code-history', html: document.getElementById('page-code-history').innerHTML });
    }
  }
