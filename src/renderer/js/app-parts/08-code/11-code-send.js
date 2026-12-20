  let codePreparingAgent = null;
  async function submitCodeTask(text, attachments, context, allowQueue = true, quote) {
    if (!codeWorkspacePath) throw new Error('请先打开工作区文件夹');
    if (!codeAgent && !await initCodeAgent()) throw new Error('Agent 初始化失败');
    const ag = codeAgent;
    const session = sessionManager?.getByAgent(ag);
    if (allowQueue && session && !session.active) throw new Error('会话已改变，请重新发送。');
    const workspace = codeWorkspacePath;
    const editorWorkspace = context?.workspace?.[0]?.path;
    const windowsHost = context?.workspace?.[0]?.location !== 'vm' && ag.systemInfo?.platform === 'win32';
    const workspaceKey = value => { const key = value.replace(/\\/g, '/'); return windowsHost ? key.toLowerCase() : key; };
    if (editorWorkspace && workspaceKey(editorWorkspace) !== workspaceKey(workspace)) {
      throw new Error('编辑器工作区已改变，请等待切换完成后重试。');
    }
    const inputEl = document.getElementById('code-chat-input');
    const excludedTopics = allowQueue ? window.CibypComposerMentions?.getExcludedTopics(inputEl) : [];
    const mentionRes = inputEl
      ? await window.CibypComposerMentions?.consumeMentionsContext?.(inputEl, text, ag)
      : null;
    if (ag !== codeAgent || workspace !== codeWorkspacePath || (allowQueue && session && !session.active)) throw new Error('会话或工作区已改变，请重新发送。');
    if (mentionRes?.contextText) {
      ag._pendingExplicitMentionsContext = mentionRes.contextText;
      ag.contextManager?.setTransientContextSource?.('显式提及上下文', mentionRes.contextText);
    } else {
      ag._pendingExplicitMentionsContext = '';
    }
    const taskAttachments = attachments.map(item => ({ ...item, extractedText: item.extractedText || item.content || '' }));
    if (mentionRes?.contextText && (ag.running || ag.codeTaskPending)) {
      taskAttachments.push({ name: '@显式提及上下文', type: 'text/plain', extractedText: mentionRes.contextText });
      ag._pendingExplicitMentionsContext = '';
    }
    ag.contextManager.setContextSource('当前编辑器', context?.content ? JSON.stringify(context, null, 2) : '');
    ag.workspacePath = workspace;
    ag.codeWorkspacePath = workspace;
    if (ag.running || ag.codeTaskPending) {
      clearDraftQuote(session, quote);
      if (allowQueue) window.CibypComposerMentions?.clearExcludedTopics(inputEl);
      addCodeMessage('user', text, true, attachments, quote);
      clearCodeAttachments();
      const input = document.getElementById('code-chat-input');
      if (input) {
        input.value = '';
        input.style.height = 'auto';
      }
      WebUIMirror.pushDomEvent({ type: 'dom_value', selector: '#code-chat-input', value: '' });
      await ag.injectHotMessage(text, taskAttachments, { quote, excludedTopics });
      return;
    }
    const canStart = !session || sessionManager.requestStart(session);
    if (!canStart && !allowQueue) throw new Error('当前并发会话已达上限，请稍后重试。');
    clearDraftQuote(session, quote);
    if (allowQueue) window.CibypComposerMentions?.clearExcludedTopics(inputEl);
    addCodeMessage('user', text, true, attachments, quote);
    clearCodeAttachments();
    const input = document.getElementById('code-chat-input');
    input.value = '';
    input.style.height = 'auto';
    WebUIMirror.pushDomEvent({ type: 'dom_value', selector: '#code-chat-input', value: '' });
    if (!canStart) {
      sessionManager.queue(session, { text, attachments: taskAttachments, quote, excludedTopics });
      addCodeMessage('system', '当前并发会话较多，本消息已排队，有空闲槽位后会自动开始。', false);
      return;
    }
    ag.codeTaskPending = true;
    if (session) sessionManager.setStatus(session, SessionStatus.RUNNING);
    try {
      const task = ag.sendMessage(text, taskAttachments, { quote, excludedTopics });
      syncSessionControls('code', session);
      await task;
    } finally {
      ag.codeTaskPending = false;
      if (codeAgent === ag) syncSessionControls('code', session);
      await ag.saveToHistory();
      codeWorkbench.refreshOpenFiles().catch(() => {});
    }
  }

  async function sendCodeMessage() {
    const input = document.getElementById('code-chat-input');
    if (window.CibypHandleCompactInput?.(input)) return;
    const text = input.value.trim();
    const quote = sessionManager?.getActive('code')?.draftQuote;
    if ((!text && !quote && !codeCurrentAttachments.length) || codePreparingAgent) return;
    const ag = codeAgent;
    const workspace = codeWorkspacePath;
    const attachments = [...codeCurrentAttachments];
    const preparation = {};
    codePreparingAgent = preparation;
    document.getElementById('btn-code-send').disabled = true;
    try {
      if (!workspace) throw new Error('请先打开工作区文件夹');
      const context = await codeAgentPanel.context();
      if (ag !== codeAgent || workspace !== codeWorkspacePath) throw new Error('会话或工作区已改变，请重新发送。');
      if (!codeAgent && !await initCodeAgent()) throw new Error('Agent 初始化失败');
      const task = submitCodeTask(text, attachments, context, true, quote);
      codePreparingAgent = null;
      document.getElementById('btn-code-send').disabled = false;
      await task;
    } catch (error) {
      showToast(error.message, 'error');
    } finally {
      if (codePreparingAgent === preparation) codePreparingAgent = null;
      if (!codePreparingAgent) document.getElementById('btn-code-send').disabled = false;
    }
  }
