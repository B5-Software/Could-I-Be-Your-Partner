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
        if (!directory) throw new Error(base?.error || t('ui.workspace.unavailable', '工作目录不可用'));
        result = await window.api.openFileExplorer(directory);
      }
      if (result?.ok === false) throw new Error(result.error);
      } catch (error) { showToast(error.message, 'error'); }
    });
  }

  const chooseChatWorkspace = document.getElementById('btn-choose-chat-workspace');
  async function selectChatWorkspace() {
    if (chooseChatWorkspace?.disabled) return;
    const target = sessionManager?.getActive('chat')?.agent || agent;
    if (chooseChatWorkspace) chooseChatWorkspace.disabled = true;
    try {
      await target._ensureBackend();
      const { request, hydrate } = window.CibypBackendViews;
      const key = target.backendKey;
      const view = await request('getView', key);
      if (view.session.busy) throw new Error(t('ui.workspace.chatBusy', '请先停止当前任务，再更换工作目录'));
      const picked = await window.api.openFileDialog({
        directory: true,
        hostDirectory: true,
        defaultPath: view.session.hostWorkspacePath ||
          (target.settings?.runtime?.location !== 'vm' ? view.session.workspacePath : undefined),
        title: t('ui.workspace.chooseChat', '选择 Chat 工作目录'),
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
      showToast(t('ui.workspace.chatSelected', '当前 Chat 工作目录已设为 {path}', {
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
    const activeAg = sessionManager?.getActive('chat')?.agent || agent;
    const isTemp = activeAg?.ephemeral === true;
    const imgConfigured = !!(activeAg?.settings?.imageGen?.apiUrl && activeAg?.settings?.imageGen?.model);
    const imgBtn = imgConfigured
      ? `<button class="quick-action-btn" data-prompt="帮我生成一张风景图片"><i class="fa-solid fa-image"></i> 生成图片</button>`
      : '';
    if (isTemp) {
      chatMessages.innerHTML = `
        <div class="welcome-message welcome-message-temporary">
          <div class="welcome-icon welcome-icon-temporary"><i class="fa-solid fa-user-secret"></i></div>
          <h2>临时对话模式</h2>
          <p>本次对话不会保存到历史记录，也不会读取或写入你的长期记忆。关闭会话标签页或退出应用后自动清除。</p>
          <div class="quick-actions">
            <button class="quick-action-btn" data-prompt="帮我起草一封简短礼貌的邮件"><i class="fa-solid fa-envelope"></i> 起草邮件</button>
            <button class="quick-action-btn" data-prompt="帮我润色一段文字"><i class="fa-solid fa-pen-nib"></i> 润色文本</button>
            <button class="quick-action-btn" data-prompt="帮我快速头脑风暴 5 个点子"><i class="fa-solid fa-lightbulb"></i> 头脑风暴</button>
          </div>
        </div>`;
    } else {
      chatMessages.innerHTML = `
        <div class="welcome-message">
          <div class="welcome-icon"><i class="fa-solid fa-wand-magic-sparkles"></i></div>
          <h2>你好，我是你的AI伙伴</h2>
          <p>我可以帮你完成各种任务，包括文件操作、代码编写、信息搜索${imgConfigured ? '、图像生成' : ''}等。告诉我你需要什么帮助吧！</p>
          <div class="quick-actions">
            <button class="quick-action-btn" data-prompt="帮我搜索一下最新的科技新闻"><i class="fa-solid fa-magnifying-glass"></i> 搜索新闻</button>
            ${imgBtn}
            <button class="quick-action-btn" data-prompt="帮我创建一个待办事项列表"><i class="fa-solid fa-list-check"></i> 待办事项</button>
            <button class="quick-action-btn" data-prompt="帮我写一段JavaScript代码"><i class="fa-solid fa-code"></i> 编写代码</button>
          </div>
        </div>`;
    }
    document.querySelectorAll('.quick-action-btn').forEach(btn => {
      btn.addEventListener('click', () => { chatInput.value = btn.dataset.prompt; sendMessage(); });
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
        ? (hasMessages ? '新建临时对话（当前对话为临时模式）' : '关闭临时对话模式')
        : (hasMessages ? '新建临时对话（不保存历史与记忆）' : '开启临时对话模式（不保存历史与记忆）');
      btnTempChat.setAttribute('aria-label', btnTempChat.title);
    }
    if (chatInput) {
      chatInput.placeholder = isTemp
        ? '临时对话中（不保存历史与记忆）… 输入 @ 提及上下文，# 添加话题'
        : '输入消息… 输入 @ 提及文件/技能/工具，# 标记话题';
    }
  }

  async function toggleOrStartTemporaryChat() {
    if (isRemoteMode) {
      showToast('远程镜像模式暂不支持切换临时对话', 'warn');
      return;
    }
    const activeSession = sessionManager?.getActive('chat');
    const ag = activeSession?.agent || agent;
    if (!ag) return;
    const hasMessages = (ag.contextManager?.getHistoryMessages?.() || []).some(m => m.role === 'user');
    if (ag.running || ag._preparingMessage || hasMessages) {
      stopVoicePlayback();
      await createNewSession('chat', { temporary: true });
      showToast('已开启新的临时对话（不保存历史与记忆）', 'info', 3000);
      return;
    }
    const next = !ag.ephemeral;
    const res = await ag.setTemporaryMode?.(next);
    if (res?.unsupported || !ag.setTemporaryMode) {
      await createNewSession('chat', { temporary: next });
      return;
    }
    if (!res?.ok) {
      showToast(res?.error || '无法切换临时对话模式', 'warn', 3500);
      return;
    }
    const nextTitle = next ? '临时对话' : '未命名会话';
    ag.conversationTitle = nextTitle;
    if (activeSession) activeSession.title = nextTitle;
    if (activeSession === sessionManager?.getActive('chat')) {
      syncTempChatUI(activeSession);
      setTitlebarTitle(nextTitle);
      if (chatMessages?.querySelector('.welcome-message')) renderChatWelcome();
    }
    renderAllSessionTabs();
    showToast(
      next ? '已开启临时对话模式（不保存历史与记忆）' : '已切换回常规对话模式',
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
    showToast('已切换至新的常规对话', 'info', 2500);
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
      setTitlebarTitle('未命名对话');
      clearChatMessagesUI();
      renderChatWelcome();
      return;
    }
    createNewSession('chat');
  });
