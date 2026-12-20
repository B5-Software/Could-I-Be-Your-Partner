  // ---- Send Message ----
  async function preprocessChatAttachments(attachments, targetAgent) {
    if (!attachments || attachments.length === 0) return [];
    await copyAttachmentsToWorkspace(attachments, targetAgent.workspacePath);
    for (const att of attachments) {
      if (att && 'pendingSave' in att) delete att.pendingSave;
      if (att.isImage && att.path) {
        try {
          const ocrResult = await window.api.ocrRecognize(att.path);
          if (ocrResult.ok && ocrResult.text) {
            att.ocrText = ocrResult.text;
          }
        } catch (e) { console.error('OCR error:', e); }
      } else if (att.path) {
        const ext = String(att.name || '').split('.').pop().toLowerCase();
        const officeFormats = ['docx', 'xlsx', 'pptx', 'doc', 'xls', 'ppt', 'pdf', 'odt', 'ods', 'odp'];
        if (officeFormats.includes(ext)) {
          try {
            const importResult = await window.api.knowledgeImportFile(att.path, targetAgent.workspacePath);
            if (importResult.ok && importResult.content) {
              const workspacePath = targetAgent.workspacePath;
              if (workspacePath) {
                const textFileName = att.name.replace(/\.\w+$/, '.txt');
                const textFilePath = typeof joinWorkspacePath === 'function'
                  ? joinWorkspacePath(workspacePath, textFileName)
                  : `${workspacePath}/${textFileName}`;
                const saveResult = await window.api.writeFile(textFilePath, importResult.content);
                if (saveResult.ok) {
                  att.convertedPath = textFilePath;
                  att.extractedText = `已转换为文本文件：${textFilePath}`;
                } else {
                  att.extractedText = importResult.content;
                }
              } else {
                att.extractedText = importResult.content;
              }
              if (importResult.images && importResult.images.length > 0) {
                att.extractedImages = importResult.images;
              }
            }
          } catch (e) { console.error('Document extraction error:', e); }
        }
      }
    }
    return typeof sanitizeAttachmentsForSend === 'function'
      ? sanitizeAttachmentsForSend(attachments)
      : attachments;
  }

  async function sendMessage() {
    if (window.CibypHandleCompactInput?.(chatInput)) return;
    const text = chatInput.value.trim();
    const targetAgent = agent;
    const chatSession = sessionManager?.getByAgent(targetAgent);
    if (!isRemoteMode && chatSession && (!chatSession.active || chatSession._replaying)) return;
    const quote = chatSession?.draftQuote;
    const excludedTopics = window.CibypComposerMentions?.getExcludedTopics(chatInput) || [];
    if (!text && !quote && currentAttachments.length === 0) return;
    if (targetAgent._preparingMessage && !targetAgent.running) return;

    const pendingAttachments = [...currentAttachments];
    await Promise.all(pendingAttachments.map(att => att.pendingSave).filter(Boolean));
    if (agent !== targetAgent || quote !== chatSession?.draftQuote || (!isRemoteMode && chatSession && !chatSession.active)) return;
    for (const att of pendingAttachments) {
      if (att && 'pendingSave' in att) delete att.pendingSave;
    }
    if (pendingAttachments.some(att => att.error)) {
      showToast(t('ui.attachments.failed', '附件导入失败，请移除后重新选择。'), 'error');
      return;
    }

    // Remote 模式：转发到远程 WS，不在本地执行 Agent
    if (isRemoteMode && remoteWs && remoteWs.readyState === WebSocket.OPEN) {
      clearDraftQuote(chatSession, quote);
      window.CibypComposerMentions?.clearExcludedTopics(chatInput);
      const attachments = typeof sanitizeAttachmentsForSend === 'function'
        ? sanitizeAttachmentsForSend(currentAttachments)
        : [...currentAttachments];
      clearAttachments();
      chatInput.value = '';
      chatInput.style.height = 'auto';

      let fullMsg = text;
      if (attachments.length > 0) {
        const uploadedPaths = [];
        for (const att of attachments) {
          const up = await uploadAttachmentRemote(att);
          if (up) uploadedPaths.push(`附件: ${up.path} (${up.name})`);
          else fullMsg += `\n[附件上传失败: ${att.name}]`;
        }
        if (uploadedPaths.length > 0) {
          fullMsg = (text ? text + '\n' : '') + uploadedPaths.join('\n');
        }
      }

      if (fullMsg || quote) addMessageToChat('user', fullMsg, [], quote, excludedTopics);
      addThinkingIndicator();
      remoteWs.send(JSON.stringify({ type: 'sendMessage', message: AttachmentData.withQuote(fullMsg, quote) }));
      return;
    }

    const isTargetActive = () => !chatSession || chatSession.active;

    // 热对话：Agent工作中时注入新消息
    if (targetAgent.running) {
      clearDraftQuote(chatSession, quote);
      window.CibypComposerMentions?.clearExcludedTopics(chatInput);
      chatInput.value = '';
      chatInput.style.height = 'auto';
      WebUIMirror.pushDomEvent({ type: 'dom_value', selector: '#chat-input', value: '' });

      const rawAttachments = [...currentAttachments];
      clearAttachments();
      const previewAttachments = typeof sanitizeAttachmentsForSend === 'function'
        ? sanitizeAttachmentsForSend(rawAttachments)
        : rawAttachments;

      if (isTargetActive()) addMessageToChat('user', text, previewAttachments, quote, excludedTopics);
      window.api.webControlPushMessage('user', text);

      try {
        const mentionRes = await window.CibypComposerMentions?.consumeMentionsContext?.(chatInput, text, targetAgent);
        const cleanAttachments = await preprocessChatAttachments(rawAttachments, targetAgent);
        if (mentionRes?.contextText) {
          targetAgent._pendingExplicitMentionsContext = mentionRes.contextText;
        }
        if (targetAgent.running) {
          const hotAttachments = mentionRes?.contextText
            ? [...cleanAttachments, { name: '@显式提及上下文', type: 'text/plain', extractedText: mentionRes.contextText }]
            : cleanAttachments;
          targetAgent._pendingExplicitMentionsContext = '';
          await targetAgent.injectHotMessage(text, hotAttachments, { quote, excludedTopics });
        } else {
          // 附件预处理期间上一轮刚好结束：直接开启新一轮，避免热消息滞留
          if (isTargetActive() && !document.getElementById('thinking-indicator')) addThinkingIndicator();
          await targetAgent.sendMessage(text, cleanAttachments, { quote, excludedTopics });
        }
      } catch (err) {
        console.error('[chat-send] hot message injection failed:', err);
        showToast(err?.message || t('ui.chat.sendFailed', '消息发送失败'), 'error');
        if (isTargetActive()) addSystemMessage(`消息发送失败：${err?.message || String(err)}`, { persist: false });
      } finally {
        if (isTargetActive() && !targetAgent.running) {
          removeThinkingIndicator();
          if (chatSession && typeof syncSessionControls === 'function') {
            syncSessionControls('chat', chatSession);
          } else {
            setSendButtons(false);
            if (agentStatus) {
              agentStatus.innerHTML = `<i class="fa-solid fa-circle"></i> ${escapeHtml(t('ui.chat.standby', '待命中'))}`;
              agentStatus.className = 'agent-status';
            }
          }
        }
      }
      return;
    }

    if (chatSession && !targetAgent.running && !sessionManager.requestStart(chatSession)) {
      clearDraftQuote(chatSession, quote);
      window.CibypComposerMentions?.clearExcludedTopics(chatInput);
      const queuedAttachments = typeof sanitizeAttachmentsForSend === 'function'
        ? sanitizeAttachmentsForSend(currentAttachments)
        : [...currentAttachments];
      clearAttachments();
      chatInput.value = '';
      chatInput.style.height = 'auto';
      if (isTargetActive()) addMessageToChat('user', text, queuedAttachments, quote, excludedTopics);
      sessionManager.queue(chatSession, { text, attachments: queuedAttachments, quote, excludedTopics });
      if (isTargetActive()) addSystemMessage('当前并发会话较多，本消息已排队，有空闲槽位后会自动开始。', { persist: false });
      return;
    }

    // 正常发送（Agent空闲时）
    targetAgent._preparingMessage = true;
    if (isTargetActive()) {
      if (chatSession && typeof syncSessionControls === 'function') {
        syncSessionControls('chat', chatSession);
      } else {
        setSendButtons(true);
        if (agentStatus) {
          agentStatus.innerHTML = `<i class="fa-solid fa-circle"></i> ${escapeHtml(t('ui.chat.preparing', '准备附件中...'))}`;
          agentStatus.className = 'agent-status working';
        }
      }
    }

    try {
      const limitCheck = await window.api.budgetCheck();
      if (!isTargetActive() || agent !== targetAgent || quote !== chatSession?.draftQuote) return;
      if (limitCheck.exceeded && limitCheck.action !== 'warn') {
        if (isTargetActive()) {
          addSystemMessage(limitCheck.kind === 'tokens' ? '今日 Token 用量已达上限；请到设置 → 消费与用量上限调整。' : 'LLM 消费已达预算上限；请到设置 → 消费与用量上限调整。');
        }
        return;
      }

      clearDraftQuote(chatSession, quote);
      window.CibypComposerMentions?.clearExcludedTopics(chatInput);
      chatInput.value = '';
      chatInput.style.height = 'auto';
      WebUIMirror.pushDomEvent({ type: 'dom_value', selector: '#chat-input', value: '' });

      const rawAttachments = [...currentAttachments];
      clearAttachments();
      const previewAttachments = typeof sanitizeAttachmentsForSend === 'function'
        ? sanitizeAttachmentsForSend(rawAttachments)
        : rawAttachments;

      if (isTargetActive()) {
        addMessageToChat('user', text, previewAttachments, quote, excludedTopics);
        if (!document.getElementById('thinking-indicator')) addThinkingIndicator();
      }
      window.api.webControlPushMessage('user', text);

      const mentionRes = await window.CibypComposerMentions?.consumeMentionsContext?.(chatInput, text, targetAgent);
      if (mentionRes?.contextText) {
        targetAgent._pendingExplicitMentionsContext = mentionRes.contextText;
        targetAgent.contextManager?.setTransientContextSource?.('显式提及上下文', mentionRes.contextText);
      } else {
        targetAgent._pendingExplicitMentionsContext = '';
      }
      const cleanAttachments = await preprocessChatAttachments(rawAttachments, targetAgent);
      await targetAgent.sendMessage(text, cleanAttachments, { quote, excludedTopics });
    } catch (err) {
      console.error('[chat-send] sendMessage failed:', err);
      const msg = err?.message || String(err);
      showToast(msg || t('ui.chat.sendFailed', '消息发送失败'), 'error');
      if (isTargetActive()) {
        addSystemMessage(`消息发送失败：${msg}`, { persist: false });
      }
    } finally {
      targetAgent._preparingMessage = false;
      if (isTargetActive()) {
        if (!targetAgent.running) {
          removeThinkingIndicator();
          if (chatSession && typeof syncSessionControls === 'function') {
            syncSessionControls('chat', chatSession);
          } else {
            setSendButtons(false);
            if (agentStatus) {
              agentStatus.innerHTML = `<i class="fa-solid fa-circle"></i> ${escapeHtml(t('ui.chat.standby', '待命中'))}`;
              agentStatus.className = 'agent-status';
            }
          }
        }
      }
    }
  }
