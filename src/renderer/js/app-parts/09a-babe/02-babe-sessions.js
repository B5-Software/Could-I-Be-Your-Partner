  async function initBabeAgent() {
    if (babeAgent) {
      // 已初始化，仅更新显示
      updateBabeAffection(babeAgent.babeAffection);
      updateBabePersonaDisplay();
      return true;
    }
    try {
      babeAgent = new Agent();
      babeAgent.mode = 'babe';
      babeAgent.settings = await window.api.getSettings();
      if (!babeAgent.settings.tools || typeof babeAgent.settings.tools !== 'object') {
        babeAgent.settings.tools = {};
      }
      babeAgent.systemInfo = await window.api.getFullSystemInfo();
      const maxCtx = babeAgent.settings.llm?.maxContextLength || 131072;
      babeAgent.contextManager = new ContextManager(maxCtx);
      babeAgent.contextManager.setMaxTokens(maxCtx);
      babeAgent.contextManager.setOutputReserve(babeAgent.settings.llm?.maxResponseTokens || 8192);
      babeAgent.conversationId = Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
      await babeAgent.refreshBabeRelationship();
      await babeAgent.refreshSkillsCatalog();
      babeAgent.contextManager.setSystemPrompt(babeAgent.getSystemPrompt());
      setupAgentStreamSubscriptions(babeAgent, 'babe');
      wireBabeAgent(babeAgent);
      updateBabeAffection(babeAgent.babeAffection);
      updateBabePersonaDisplay();
      // 启动主动消息定时器
      restartBabeProactiveTimer();
      if (sessionManager) {
        const babeSession = sessionManager.registerAgent('babe', babeAgent, {
          title: babeAgent.conversationTitle || t('js.02babesessions.7eafbb07')
        });
        sessionManager.activate('babe', babeSession.key);
      }
      return true;
    } catch (e) {
      console.error('[Babe] initBabeAgent failed:', e);
      addBabeMessage('system', t('js.02babesessions.12d962df') + e.message);
      return false;
    }
  }

  async function createBabeSession(activate = true) {
    const ag = new Agent();
    ag.mode = 'babe';
    ag.settings = await window.api.getSettings();
    if (!ag.settings.tools || typeof ag.settings.tools !== 'object') ag.settings.tools = {};
    ag.systemInfo = await window.api.getFullSystemInfo();
    const maxCtx = ag.settings.llm?.maxContextLength || 131072;
    ag.contextManager = new ContextManager(maxCtx);
    ag.contextManager.setMaxTokens(maxCtx);
    ag.contextManager.setOutputReserve(ag.settings.llm?.maxResponseTokens || 8192);
    ag.conversationId = Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
    await ag.refreshBabeRelationship();
    await ag.refreshSkillsCatalog();
    ag.contextManager.setSystemPrompt(ag.getSystemPrompt());
    wireBabeAgent(ag);
    setupAgentStreamSubscriptions(ag, 'babe');
    if (!sessionManager) return null;
    const session = sessionManager.registerAgent('babe', ag, { title: t('js.02babesessions.7eafbb07') });
    if (activate) activateSession('babe', session.key);
    return session;
  }

  async function replayBabeSession(session, opts = {}) {
    const msgsEl = document.getElementById('babe-chat-messages');
    if (!msgsEl || !session?.agent) return false;
    if (typeof clearBabeStreamBubble === 'function') clearBabeStreamBubble();
    else babeStreamBubble = null;
    msgsEl.innerHTML = '';
    WebUIMirror.pushDomEvent({ type: 'dom_clear', container: '#babe-chat-messages' });
    const messages = session.agent.contextManager?.getHistoryMessages() || [];
    const activeStream = session.agent._activeStream || null;
    const unadmittedInput = session.agent._unadmittedInput || null;
    const hasLive = Boolean(activeStream || unadmittedInput || session.agent.running);
    const babeGeneration = (window.__babeReplayGeneration = (window.__babeReplayGeneration || 0) + 1);
    const isCancelled = () =>
      window.__babeReplayGeneration !== babeGeneration || (opts.cancelCheck ? opts.cancelCheck() : false);
    if (messages.length === 0 && !hasLive) {
      msgsEl.innerHTML = `<div class="babe-welcome"><div class="babe-welcome-icon"><i class="fa-solid fa-heart"></i></div><h2>${t('v3.ui.abeeaa3a')}</h2><p>${t('js.02babesessions.bdaf2ddf')}~</p></div>`;
      updateBabeAffection(session.agent.babeAffection);
      return true;
    }
    const total = messages.length;
    const chunkSize = 30;
    const toolCallMap = {};
    const needChunking = total > chunkSize;
    if (needChunking) showHistoryProgress(total);
    try {
      for (let start = 0; start < total; start += chunkSize) {
        if (isCancelled()) return false;
        const end = Math.min(total, start + chunkSize);
        for (let i = start; i < end; i++) {
          const m = messages[i];
          if (!m || m.metadata?.kind === 'context-update') continue;
          if (m.role === 'user') {
            addBabeMessage('user', m);
          } else if (m.role === 'assistant') {
            const textContent = extractTextContent(m.content);
            if (textContent || ReasoningData.presentation(m).reasoning) addBabeMessage('assistant', { ...m, content: textContent });
            if (m.tool_calls && m.tool_calls.length > 0) {
              for (const tc of m.tool_calls) {
                const toolName = tc.function?.name || 'tool';
                let args = {};
                try { args = JSON.parse(tc.function?.arguments || '{}'); } catch {}
                const toolDef = TOOL_DEFINITIONS.find(t => t.name === toolName);
                const displayName = toolDef?.desc || toolName;
                const card = addBabeToolCall({ name: displayName, toolName, args, callId: tc.id });
                if (tc.id && card) toolCallMap[tc.id] = { card, name: toolName };
              }
            }
          } else if (m.role === 'tool') {
            const key = m.tool_call_id;
            const entry = key ? toolCallMap[key] : null;
            let result = m.content;
            if (Array.isArray(result)) result = extractTextContent(result);
            if (typeof result === 'string') { try { result = JSON.parse(result); } catch {} }
            if (entry) {
              const statusEl = entry.card.querySelector('.tool-call-status');
              const resultStr = typeof result === 'string' ? result : JSON.stringify(result);
              const ok = (result && typeof result === 'object') ? result.ok !== false : true;
              markToolCard(entry.card, !ok);
              if (statusEl) {
                statusEl.innerHTML = (ok ? t('js.02babesessions.c6ab4f23') : t('js.02babesessions.6ef58872')) +
                  (resultStr ? `<pre class="tool-call-result">${escapeHtml(resultStr.slice(0, 800))}</pre>` : '');
              }
              renderInteractiveResult(entry.card, result);
            } else {
              addBabeMessage('system', t('js.09codesessions.3bf46ce3', { p0: m.name || 'tool', p1: String(result).slice(0, 200) }));
            }
          } else if (m.role === 'system' && m.metadata?.type !== 'error') {
            addBabeMessage('system', typeof m.content === 'string' ? m.content : String(m.content || ''));
          }
        }
        if (needChunking) {
          updateHistoryProgress(end, total, end >= total ? t('js.04historyreplay.aab9383c') : t('js.04historyreplay.c391b426', { p0: end, p1: total }));
          await yieldHistoryUI();
        }
      }
      if (isCancelled()) return false;
      if (unadmittedInput && (unadmittedInput.text || unadmittedInput.quote || unadmittedInput.attachments?.length)) {
        addBabeMessage('user', unadmittedInput.text || '', unadmittedInput.attachments || [], unadmittedInput.quote);
      }
      if (activeStream && typeof restoreBabeStreamBubble === 'function') {
        restoreBabeStreamBubble(activeStream);
      }
    } finally {
      if (needChunking) hideHistoryProgress();
    }
    requestAnimationFrame(() => {
      if (isCancelled()) return;
      if (typeof window.forceScrollToBottom === 'function') window.forceScrollToBottom(msgsEl);
      else scrollChatToBottom(msgsEl);
    });
    updateBabeAffection(session.agent.babeAffection);
    return true;
  }
