  async function initCodeAgent() {
    // 先退订旧实例的监听器，避免 ipcRenderer 监听器累积
    unsubscribeAgentStreams(codeAgent);
    if (codeAgent && sessionManager) {
      const oldSession = sessionManager.getByAgent(codeAgent);
      if (oldSession) sessionManager.close(oldSession);
    }
    if (!codeWorkspacePath) {
      window.showMessageModal(t('ui.status.openWorkspaceFirst'), t('ui.language.notice'), 'warning');
      return false;
    }
    codeAgent = new Agent();
    codeAgent.mode = 'code';
    codeAgent.workspacePath = codeWorkspacePath;
    codeAgent.codeWorkspacePath = codeWorkspacePath; // 用于 saveToHistory 的 code 分支
    codeAgent.settings = await window.api.getSettings();
    if (!codeAgent.settings.tools || typeof codeAgent.settings.tools !== 'object') {
      codeAgent.settings.tools = {};
    }
    codeAgent.systemInfo = await window.api.getFullSystemInfo();
    codeAgent.contextManager = new ContextManager(codeAgent.settings.llm?.maxContextLength || 131072);
    codeAgent.contextManager.setMaxTokens(codeAgent.settings.llm?.maxContextLength || 131072);
    codeAgent.contextManager.setOutputReserve(codeAgent.settings.llm?.maxResponseTokens || 8192);
    codeAgent.conversationId = Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
    await codeAgent.refreshSkillsCatalog();
    codeAgent.contextManager.setSystemPrompt(codeAgent.getSystemPrompt());
    setupAgentStreamSubscriptions(codeAgent, 'code');
    wireCodeAgent(codeAgent);

    if (sessionManager) {
      const codeSession = sessionManager.registerAgent('code', codeAgent, {
        title: codeAgent.conversationTitle || t('js.09codesessions.5dba2c3f')
      });
      sessionManager.activate('code', codeSession.key);
    }
    return true;
  }

  async function createCodeSession(forkConv = null, activate = true) {
    const ag = new Agent();
    ag.mode = 'code';
    ag.workspacePath = codeWorkspacePath || '';
    ag.codeWorkspacePath = codeWorkspacePath || '';
    ag.settings = await window.api.getSettings();
    if (!ag.settings.tools || typeof ag.settings.tools !== 'object') ag.settings.tools = {};
    ag.systemInfo = await window.api.getFullSystemInfo();
    ag.contextManager = new ContextManager(ag.settings.llm?.maxContextLength || 131072);
    ag.contextManager.setMaxTokens(ag.settings.llm?.maxContextLength || 131072);
    ag.contextManager.setOutputReserve(ag.settings.llm?.maxResponseTokens || 8192);
    ag.conversationId = Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
    await ag.refreshSkillsCatalog();
    ag.contextManager.setSystemPrompt(ag.getSystemPrompt());
    wireCodeAgent(ag);
    setupAgentStreamSubscriptions(ag, 'code');
    if (forkConv) await ag.loadFromHistory(forkConv);
    if (!sessionManager) return null;
    const session = sessionManager.registerAgent('code', ag, {
      title: (forkConv && forkConv.title) || t('js.09codesessions.5dba2c3f')
    });
    // /fork N 语义：分支后把该条用户消息恢复到输入框供编辑重发
    if (forkConv && forkConv._restorePrompt) session.draft = forkConv._restorePrompt;
    // Initial page loading may finish after the user has switched modes.
    // Explicit New/Fork actions still activate their newly created session.
    if (activate || currentMode === 'code') activateSession('code', session.key);
    return session;
  }

  /**
   * 对齐 Chat/Babe：首次进入 Code 模式时自动创建第一个会话标签。
   * 不强制要求工作区（工作区缺失只在发送消息时提示），
   * 因此没有工作区也能看到会话标签，交互与其它模式一致。
   */
  async function ensureCodeFirstSession() {
    if (codeAgent) return codeAgent;
    if (sessionManager && sessionManager.list('code').length > 0) return null;
    if (!codeWorkspacePath) {
      try { codeWorkspacePath = await window.api.codeGetLastWorkspace(); } catch { /* ignore */ }
      if (codeWorkspacePath) {
        const wsPathEl = document.getElementById('code-workspace-path');
        if (wsPathEl) {
          wsPathEl.removeAttribute('data-i18n');
          wsPathEl.textContent = codeWorkspacePath;
        }
      }
    }
    return createCodeSession(null, false);
  }

  async function replayCodeSession(session, opts = {}) {
    const msgsEl = document.getElementById('code-chat-messages');
    if (!msgsEl || !session?.agent) return false;
    if (typeof clearCodeStreamBubble === 'function') clearCodeStreamBubble();
    else codeStreamBubble = null;
    msgsEl.innerHTML = '';
    WebUIMirror.pushDomEvent({ type: 'dom_clear', container: '#code-chat-messages' });
    const messages = session.agent.contextManager?.getHistoryMessages() || [];
    const total = messages.length;
    const chunkSize = 40;
    const toolCallMap = {};
    const activeStream = session.agent._activeStream || null;
    const unadmittedInput = session.agent._unadmittedInput || null;
    const pendingHotMessages = Array.isArray(session.agent._pendingHotMessages) ? session.agent._pendingHotMessages : [];
    const hasLive = Boolean(activeStream || unadmittedInput || pendingHotMessages.length > 0 || session.agent.running);
    const codeGeneration = (window.__codeReplayGeneration = (window.__codeReplayGeneration || 0) + 1);
    const isCancelled = () =>
      window.__codeReplayGeneration !== codeGeneration || (opts.cancelCheck ? opts.cancelCheck() : false);
    if (total === 0 && !hasLive) {
      msgsEl.innerHTML = `<div class="welcome-message code-agent-welcome"><i class="fa-solid fa-code"></i><h2>${t('v3.ui.812d3e5d')}</h2><p>${t('js.09codesessions.d7877b1c')}AI ${t('js.09codesessions.b9e5fe01')}</p></div>`;
      return true;
    }
    const needChunking = total > chunkSize;
    if (needChunking) showHistoryProgress(total);
    try {
      for (let start = 0; start < total; start += chunkSize) {
        if (isCancelled()) return false;
        const end = Math.min(total, start + chunkSize);
        for (let i = start; i < end; i++) {
          const msg = messages[i];
          if (!msg || msg.metadata?.kind === 'context-update') continue;
          if (msg.role === 'user') {
            addCodeMessage('user', msg, false);
          } else if (msg.role === 'assistant') {
            const textContent = extractTextContent(msg.content);
            if (textContent || ReasoningData.presentation(msg).reasoning) addCodeMessage('assistant', { ...msg, content: textContent }, false);
            if (msg.tool_calls && msg.tool_calls.length > 0) {
              for (const tc of msg.tool_calls) {
                const toolName = tc.function?.name || 'tool';
                let args = {};
                try { args = JSON.parse(tc.function?.arguments || '{}'); } catch {}
                const toolDef = TOOL_DEFINITIONS.find(t => t.name === toolName);
                const displayName = toolDef?.desc || toolName;
                const card = addCodeToolCall({ name: displayName, toolName, args, callId: tc.id });
                if (tc.id && card) toolCallMap[tc.id] = { card, name: toolName };
              }
            }
          } else if (msg.role === 'tool') {
            const key = msg.tool_call_id;
            const entry = key ? toolCallMap[key] : null;
            let result = msg.content;
            if (Array.isArray(result)) result = extractTextContent(result);
            if (typeof result === 'string') { try { result = JSON.parse(result); } catch {} }
            if (entry) {
              addCodeToolResult({ result, name: entry.name, callId: key });
            } else {
              const resultStr = typeof result === 'string' ? result : JSON.stringify(result);
              addCodeMessage('system', t('js.09codesessions.3bf46ce3', { p0: msg.name || 'tool', p1: resultStr.slice(0, 200) }), false);
            }
          } else if (msg.role === 'system' && msg.metadata?.type !== 'error') {
            addCodeMessage('system', typeof msg.content === 'string' ? msg.content : String(msg.content || ''), false);
          }
        }
        if (needChunking) {
          updateHistoryProgress(end, total, end >= total ? t('js.04historyreplay.aab9383c') : t('js.04historyreplay.c391b426', { p0: end, p1: total }));
          await yieldHistoryUI();
        }
      }
      if (isCancelled()) return false;
      if (unadmittedInput && (unadmittedInput.text || unadmittedInput.quote || unadmittedInput.attachments?.length)) {
        addCodeMessage('user', unadmittedInput.text || '', false, unadmittedInput.attachments || [], unadmittedInput.quote);
      }
      if (activeStream && typeof restoreCodeStreamBubble === 'function') {
        restoreCodeStreamBubble(activeStream);
      }
      if (pendingHotMessages.length > 0) {
        for (const pendingHot of pendingHotMessages) {
          if (!pendingHot || (!pendingHot.text && !pendingHot.quote && !pendingHot.attachments?.length)) continue;
          addCodeMessage('user', pendingHot.text || '', false, pendingHot.attachments || [], pendingHot.quote);
        }
      }
    } finally {
      if (needChunking) hideHistoryProgress();
    }
    requestAnimationFrame(() => {
      if (isCancelled()) return;
      if (typeof window.forceScrollToBottom === 'function') window.forceScrollToBottom(msgsEl);
      else scrollChatToBottom(msgsEl);
    });
    return true;
  }
