  let codePreparingAgent = null;
  async function submitCodeTask(text, attachments, context, allowQueue = true, quote) {
    if (!codeWorkspacePath) throw new Error(t('ui.status.openWorkspaceFirst'));
    if (!codeAgent && !await initCodeAgent()) throw new Error(t('js.11codesend.54a6a3f2'));
    const ag = codeAgent;
    const session = sessionManager?.getByAgent(ag);
    if (allowQueue && session && !session.active) throw new Error(t('js.11codesend.fa3f951e'));
    const workspace = codeWorkspacePath;
    const editorWorkspace = context?.workspace?.[0]?.path;
    const windowsHost = context?.workspace?.[0]?.location !== 'vm' && ag.systemInfo?.platform === 'win32';
    const workspaceKey = value => { const key = value.replace(/\\/g, '/'); return windowsHost ? key.toLowerCase() : key; };
    if (editorWorkspace && workspaceKey(editorWorkspace) !== workspaceKey(workspace)) {
      throw new Error(t('js.11codesend.fbcd155a'));
    }
    const inputEl = document.getElementById('code-chat-input');
    const excludedTopics = allowQueue ? window.CibypComposerMentions?.getExcludedTopics(inputEl) : [];
    const mentionRes = inputEl
      ? await window.CibypComposerMentions?.consumeMentionsContext?.(inputEl, text, ag)
      : null;
    if (ag !== codeAgent || workspace !== codeWorkspacePath || (allowQueue && session && !session.active)) throw new Error(t('js.11codesend.efcef9fd'));
    if (mentionRes?.contextText) {
      ag._pendingExplicitMentionsContext = mentionRes.contextText;
      ag.contextManager?.setTransientContextSource?.(t('js.15sendmessage.a5b4f6f5'), mentionRes.contextText);
    } else {
      ag._pendingExplicitMentionsContext = '';
    }
    const taskAttachments = attachments.map(item => ({ ...item, extractedText: item.extractedText || item.content || '' }));
    if (mentionRes?.contextText && (ag.running || ag.codeTaskPending)) {
      taskAttachments.push({ name: t('js.15sendmessage.6c94e6fe'), type: 'text/plain', extractedText: mentionRes.contextText });
      ag._pendingExplicitMentionsContext = '';
    }
    ag.contextManager.setContextSource(t('js.11codesend.da166942'), context?.content ? JSON.stringify(context, null, 2) : '');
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
    if (!canStart && !allowQueue) throw new Error(t('js.11codesend.a1d2c1b5'));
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
      addCodeMessage('system', t('js.15sendmessage.21612f6c'), false);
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
      if (!workspace) throw new Error(t('ui.status.openWorkspaceFirst'));
      const context = await codeAgentPanel.context();
      if (ag !== codeAgent || workspace !== codeWorkspacePath) throw new Error(t('js.11codesend.efcef9fd'));
      if (!codeAgent && !await initCodeAgent()) throw new Error(t('js.11codesend.54a6a3f2'));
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
