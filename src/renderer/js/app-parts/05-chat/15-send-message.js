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
    const text = chatInput.value.trim();
    if (!text && currentAttachments.length === 0) return;

    const targetAgent = agent;
    if (targetAgent._preparingMessage && !targetAgent.running) return;

    const pendingAttachments = [...currentAttachments];
    await Promise.all(pendingAttachments.map(att => att.pendingSave).filter(Boolean));
    for (const att of pendingAttachments) {
      if (att && 'pendingSave' in att) delete att.pendingSave;
    }
    if (pendingAttachments.some(att => att.error)) {
      showToast(t('ui.attachments.failed', '附件导入失败，请移除后重新选择。'), 'error');
      return;
    }

    // Remote 模式：转发到远程 WS，不在本地执行 Agent
    if (isRemoteMode && remoteWs && remoteWs.readyState === WebSocket.OPEN) {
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

      if (fullMsg) addMessageToChat('user', fullMsg);
      addThinkingIndicator();
      remoteWs.send(JSON.stringify({ type: 'sendMessage', message: fullMsg }));
      return;
    }

    const chatSession = sessionManager?.getByAgent(targetAgent);
    const isTargetActive = () => !chatSession || chatSession.active;

    // 热对话：Agent工作中时注入新消息
    if (targetAgent.running) {
      chatInput.value = '';
      chatInput.style.height = 'auto';
      WebUIMirror.pushDomEvent({ type: 'dom_value', selector: '#chat-input', value: '' });

      const rawAttachments = [...currentAttachments];
      clearAttachments();
      const previewAttachments = typeof sanitizeAttachmentsForSend === 'function'
        ? sanitizeAttachmentsForSend(rawAttachments)
        : rawAttachments;

      if (isTargetActive()) addMessageToChat('user', text, previewAttachments);
      window.api.webControlPushMessage('user', text);

      try {
        const cleanAttachments = await preprocessChatAttachments(rawAttachments, targetAgent);
        if (targetAgent.running) {
          await targetAgent.injectHotMessage(text, cleanAttachments);
        } else {
          // 附件预处理期间上一轮刚好结束：直接开启新一轮，避免热消息滞留
          if (isTargetActive() && !document.getElementById('thinking-indicator')) addThinkingIndicator();
          await targetAgent.sendMessage(text, cleanAttachments);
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
      const queuedAttachments = typeof sanitizeAttachmentsForSend === 'function'
        ? sanitizeAttachmentsForSend(currentAttachments)
        : [...currentAttachments];
      clearAttachments();
      chatInput.value = '';
      chatInput.style.height = 'auto';
      if (isTargetActive()) addMessageToChat('user', text, queuedAttachments);
      sessionManager.queue(chatSession, { text, attachments: queuedAttachments });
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
      if (limitCheck.exceeded && limitCheck.action !== 'warn') {
        if (isTargetActive()) {
          addSystemMessage(limitCheck.kind === 'tokens' ? '今日 Token 用量已达上限；请到设置 → 消费与用量上限调整。' : 'LLM 消费已达预算上限；请到设置 → 消费与用量上限调整。');
        }
        return;
      }

      chatInput.value = '';
      chatInput.style.height = 'auto';
      WebUIMirror.pushDomEvent({ type: 'dom_value', selector: '#chat-input', value: '' });

      const rawAttachments = [...currentAttachments];
      clearAttachments();
      const previewAttachments = typeof sanitizeAttachmentsForSend === 'function'
        ? sanitizeAttachmentsForSend(rawAttachments)
        : rawAttachments;

      if (isTargetActive()) {
        addMessageToChat('user', text, previewAttachments);
        if (!document.getElementById('thinking-indicator')) addThinkingIndicator();
      }
      window.api.webControlPushMessage('user', text);

      const cleanAttachments = await preprocessChatAttachments(rawAttachments, targetAgent);
      await targetAgent.sendMessage(text, cleanAttachments);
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
