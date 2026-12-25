  // ---- Open Workspace ----
  if (btnOpenWorkspace) {
    btnOpenWorkspace.addEventListener('click', async () => {
      try {
      let result;
      if (agent.workspacePath) {
        result = await window.api.workspaceOpenInExplorer(agent.workspacePath);
      } else {
        const base = await window.api.workspaceGetBase();
        const directory = typeof base === 'string' ? base : base?.path;
        if (!directory) throw new Error(base?.error || t('ui.workspace.unavailable'));
        result = await window.api.openFileExplorer(directory);
      }
      if (result?.ok === false) throw new Error(result.error);
      } catch (error) { showToast(error.message, 'error'); }
    });
  }

  const chooseChatWorkspace = document.getElementById('btn-choose-chat-workspace');
  async function selectChatWorkspace(mode = 'chat') {
    if (chooseChatWorkspace?.disabled) return;
    const target = sessionManager?.getActive(mode)?.agent || (mode === 'babe' ? babeAgent : agent);
    if (chooseChatWorkspace) chooseChatWorkspace.disabled = true;
    try {
      await target._ensureBackend();
      const { request, hydrate } = window.CibypBackendViews;
      const key = target.backendKey;
      const view = await request('getView', key);
      if (view.session.busy) throw new Error(t('ui.workspace.chatBusy'));
      const picked = await window.api.openFileDialog({
        directory: true,
        hostDirectory: true,
        defaultPath: view.session.hostWorkspacePath ||
          (target.settings?.runtime?.location !== 'vm' ? view.session.workspacePath : undefined),
        title: t('ui.workspace.chooseChat'),
      });
      if (!picked?.ok || !picked.paths?.[0]) {
        if (picked?.error) throw new Error(picked.error);
        return;
      }
      const result = await request('setWorkspace', key, picked.paths[0], { local: true });
      if (!result.ok) throw new Error(result.error);
      const updated = await request('getView', key);
      if (updated?.session && !target._backendClosed) hydrate(target, updated);
      window.CibypFrontendShell?.refresh();
      showToast(t('ui.workspace.chatSelected', {
        path: result.hostPath || result.workspacePath,
      }), 'success');
    } finally {
      if (chooseChatWorkspace) chooseChatWorkspace.disabled = false;
    }
  }
  chooseChatWorkspace?.addEventListener('click', () => {
    void selectChatWorkspace().catch(error => showToast(error.message, 'error'));
  });

  // 统一的 Chat 欢迎消息渲染：根据生图模型配置与临时对话状态决定欢迎页内容
  function renderChatWelcome() {
    const activeSession = sessionManager?.getActive('chat');
    const activeAg = activeSession?.agent || agent;
    const isTemp = activeAg?.ephemeral === true;
    syncTempChatUI(activeSession);
    const imgConfigured = !!(activeAg?.settings?.imageGen?.apiUrl && activeAg?.settings?.imageGen?.model);
    const imgBtn = imgConfigured
      ? `<button class="quick-action-btn" data-prompt-key="ui.quickPrompt.generateImage"><i class="fa-solid fa-image"></i> ${escapeHtml(t('ui.chat.generateImage'))}</button>`
      : '';
    if (isTemp) {
      chatMessages.innerHTML = `
        <div class="welcome-message welcome-message-temporary">
          <div class="welcome-icon welcome-icon-temporary"><i class="fa-solid fa-user-secret"></i></div>
          <h2>${escapeHtml(t('ui.chat.tempWelcomeTitle'))}</h2>
          <p>${escapeHtml(t('ui.chat.tempWelcomeDesc'))}</p>
          <div class="quick-actions">
            <button class="quick-action-btn" data-prompt-key="ui.quickPrompt.draftEmail"><i class="fa-solid fa-envelope"></i> ${escapeHtml(t('ui.quickAction.draftEmail'))}</button>
            <button class="quick-action-btn" data-prompt-key="ui.quickPrompt.polishText"><i class="fa-solid fa-pen-nib"></i> ${escapeHtml(t('ui.quickAction.polishText'))}</button>
            <button class="quick-action-btn" data-prompt-key="ui.quickPrompt.brainstorm"><i class="fa-solid fa-lightbulb"></i> ${escapeHtml(t('ui.quickAction.brainstorm'))}</button>
          </div>
        </div>`;
    } else {
      chatMessages.innerHTML = `
        <div class="welcome-message">
          <div class="welcome-icon"><i class="fa-solid fa-wand-magic-sparkles"></i></div>
          <h2>${escapeHtml(t('ui.chat.welcomeTitle'))}</h2>
          <p>${escapeHtml(t(imgConfigured ? 'ui.chat.welcomeDescWithImage' : 'ui.chat.welcomeDescNoImage'))}</p>
          <div class="quick-actions">
            <button class="quick-action-btn" data-prompt-key="ui.quickPrompt.searchNews"><i class="fa-solid fa-magnifying-glass"></i> ${escapeHtml(t('ui.chat.searchNews'))}</button>
            ${imgBtn}
            <button class="quick-action-btn" data-prompt-key="ui.quickPrompt.todoList"><i class="fa-solid fa-list-check"></i> ${escapeHtml(t('ui.chat.todoList'))}</button>
            <button class="quick-action-btn" data-prompt-key="ui.quickPrompt.writeCode"><i class="fa-solid fa-code"></i> ${escapeHtml(t('ui.chat.writeCode'))}</button>
          </div>
        </div>`;
    }
    document.querySelectorAll('.quick-action-btn').forEach(btn => {
      btn.addEventListener('click', () => { chatInput.value = btn.dataset.promptKey ? t(btn.dataset.promptKey) : (btn.dataset.prompt || ''); sendMessage(); });
    });
    // 增量推送：替换聊天容器内容为欢迎页
    WebUIMirror.pushDomEvent({ type: 'dom_replace', container: '#chat-messages', html: chatMessages.innerHTML });
  }

  // ---- 临时对话模式（无痕模式） ----
  const btnTempChat = document.getElementById('btn-temp-chat');
  const tempChatBanner = document.getElementById('temp-chat-banner');
  const btnTempChatExit = document.getElementById('btn-temp-chat-exit');
  const pageChatEl = document.getElementById('page-chat');

  function syncTempChatUI(sessionArg) {
    const activeSession = sessionManager?.getActive('chat') || sessionArg;
    const ag = activeSession?.agent || agent;
    const isTemp = ag?.ephemeral === true;
    const hasMessages = (ag?.contextManager?.getHistoryMessages?.() || []).some(m => m.role === 'user');
    pageChatEl?.classList.toggle('is-temporary-chat', isTemp);
    tempChatBanner?.classList.toggle('hidden', !isTemp);
    if (btnTempChat) {
      btnTempChat.classList.toggle('active', isTemp);
      btnTempChat.setAttribute('aria-pressed', String(isTemp));
      btnTempChat.title = isTemp
        ? (hasMessages ? t('js.19workspaceandwelcome.dfa02043') : t('js.19workspaceandwelcome.74dbdf0f'))
        : (hasMessages ? t('js.19workspaceandwelcome.3efeef95') : t('js.19workspaceandwelcome.18ca0305'));
      btnTempChat.setAttribute('aria-label', btnTempChat.title);
    }
    if (chatInput) {
      chatInput.placeholder = isTemp
        ? t('js.19workspaceandwelcome.5843d0c0')
        : t('js.19workspaceandwelcome.b7ee57ff');
    }
  }

  async function toggleOrStartTemporaryChat() {
    if (isRemoteMode) {
      showToast(t('js.19workspaceandwelcome.90aef230'), 'warn');
      return;
    }
    const activeSession = sessionManager?.getActive('chat');
    const ag = activeSession?.agent || agent;
    if (!ag) return;
    const hasMessages = (ag.contextManager?.getHistoryMessages?.() || []).some(m => m.role === 'user');
    if (ag.running || ag._preparingMessage || hasMessages) {
      stopVoicePlayback();
      await createNewSession('chat', { temporary: true });
      showToast(t('js.19workspaceandwelcome.83d0155c'), 'info', 3000);
      return;
    }
    const next = !ag.ephemeral;
    const res = await ag.setTemporaryMode?.(next);
    if (res?.unsupported || !ag.setTemporaryMode) {
      await createNewSession('chat', { temporary: next });
      return;
    }
    if (!res?.ok) {
      showToast(res?.error || t('js.19workspaceandwelcome.fc56cbcd'), 'warn', 3500);
      return;
    }
    const nextTitle = next ? t('js.06sessiontabs.37c08f73') : t('v3.ui.16abc199');
    ag.conversationTitle = nextTitle;
    if (activeSession) activeSession.title = nextTitle;
    if (activeSession === sessionManager?.getActive('chat')) {
      syncTempChatUI(activeSession);
      setTitlebarTitle(nextTitle);
      if (chatMessages?.querySelector('.welcome-message')) renderChatWelcome();
    }
    renderAllSessionTabs();
    showToast(
      next ? t('js.19workspaceandwelcome.ff1c9efc') : t('js.19workspaceandwelcome.fa2d38a8'),
      'info',
      3000
    );
  }

  async function exitTemporaryChat() {
    const activeSession = sessionManager?.getActive('chat');
    const ag = activeSession?.agent || agent;
    if (!ag?.ephemeral) return;
    const hasMessages = (ag.contextManager?.getHistoryMessages?.() || []).some(m => m.role === 'user');
    if (!hasMessages && !ag.running && !ag._preparingMessage) {
      await toggleOrStartTemporaryChat();
      return;
    }
    stopVoicePlayback();
    await createNewSession('chat', { temporary: false });
    showToast(t('js.19workspaceandwelcome.c63e02dd'), 'info', 2500);
  }

  btnTempChat?.addEventListener('click', () => {
    void toggleOrStartTemporaryChat().catch(error => showToast(error.message, 'error'));
  });
  btnTempChatExit?.addEventListener('click', () => {
    void exitTemporaryChat().catch(error => showToast(error.message, 'error'));
  });
  window.CibypTempChat = {
    sync: syncTempChatUI,
    toggle: toggleOrStartTemporaryChat,
    exit: exitTemporaryChat,
  };

  // New chat
  btnNewChat.addEventListener('click', () => {
    stopVoicePlayback(); // 清空语音播放队列
    if (isRemoteMode && remoteWs && remoteWs.readyState === WebSocket.OPEN) {
      remoteWs.send(JSON.stringify({ type: 'newChat' }));
      setTitlebarTitle(t('ui.archive.unknown'));
      clearChatMessagesUI();
      renderChatWelcome();
      return;
    }
    createNewSession('chat');
  });
