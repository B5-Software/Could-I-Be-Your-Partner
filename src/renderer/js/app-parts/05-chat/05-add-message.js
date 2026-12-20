  function addMessageToChat(role, content, attachments = [], quote = content?.metadata?.quote || content?.quote, excludedTopics = content?.metadata?.excludedTopics || content?.excludedTopics) {
    const reasoningDisplay = ReasoningData.presentation(content);
    const messageId = typeof content === 'object' && content ? (content.metadata?.messageId || content.id) : '';
    const contextExcluded = content?.metadata?.contextExcluded === true;
    if (content && typeof content === 'object') {
      const display = AttachmentData.presentation({ role, ...content });
      content = display.content; attachments = display.attachments;
    }
    // Remove welcome message if present
    const welcome = chatMessages.querySelector('.welcome-message');
    if (welcome) welcome.remove();

    const msg = document.createElement('div');
    msg.className = `message ${role}`;
    if (messageId) msg.dataset.messageId = messageId;
    if (contextExcluded) msg.dataset.contextExcluded = 'true';
    const time = new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });

    appendChatElement(msg);
    registerMessageRow(msg, role, content, reasoningDisplay, time, attachments, quote, excludedTopics, contextExcluded);
  }

  function registerFinalBubble(bubble, content, reasoning, data) {
    const reasoningKind = data?.reasoningKind || bubble.reasoningKind;
    registerMessageRow(bubble.el, 'assistant', content, {reasoning, reasoningKind},
      bubble.timeEl?.textContent || '', [], null, null, false, true);
  }

  function registerMessageRow(msg, role, content, reasoningDisplay, time, attachments, quote, excludedTopics, contextExcluded, adopted = false) {
    const assistant = role === 'assistant';
    const render = () => {
      const avatar = role === 'user'
        ? (isRemoteMode ? remoteAvatars?.user : agent.settings?.userProfile?.avatar)
        : (isRemoteMode ? remoteAvatars?.ai : agent.settings?.aiPersona?.avatar);
      const rendered = assistant
        ? renderMarkdown(content)
        : formatUserRichTokensHtml(content, escapeHtml, excludedTopics);
      msg.innerHTML = `
        <div class="message-avatar">${makeFramedAvatarHTML(avatar || '', assistant)}</div>
        <div class="message-body">
          <div class="message-content${assistant ? ' markdown-body' : ''}">${rendered}</div>
          <div class="message-time">${time}</div>
        </div>`;
      if (role === 'user') {
        renderMessageQuote(msg, quote);
        msg.querySelectorAll('.inline-topic-token').forEach(btn => {
          btn.addEventListener('click', () => window.openHistoryTopic?.(btn.dataset.topic));
        });
      }
      const body = msg.querySelector('.message-body');
      renderMessageAttachments(body, attachments);
      if (contextExcluded) {
        const badge = document.createElement('small');
        badge.className = 'message-context-excluded';
        badge.textContent = t('ui.messageEdit.excluded','已移出上下文');
        body.append(badge);
      }
      if (assistant) renderMessageReasoning(body, reasoningDisplay);
      window.CibypMessages?.bind(msg, { mode: 'chat', role, content });
      if (adopted && !content.trim() && reasoningDisplay.reasoning) {
        msg.querySelector('.message-time').style.display = 'none';
      }
    };
    const preview = {
      text: content || attachments.map(file => file.name).join(' · '),
      reasoning: reasoningDisplay.reasoning,
      extras: [].concat(quote || []).map(q => q.text).concat(attachments.map(file => file.name)),
      time,
    };
    if (window.VirtualScroller?.deferRow(msg, render, content && reasoningDisplay.reasoning ? 126 : 76, preview, adopted)) return;
    if (!adopted) render();
  }

  function setReasoningLabel(section, data) {
    const title = section?.querySelector('.reasoning-header span');
    if (title && data?.reasoningKind) title.textContent = ReasoningData.label(data.reasoningKind, t);
  }
  function renderMessageReasoning(body, data) {
    if (!body || !data.reasoning) return;
    const section = document.createElement('div');
    section.className = 'reasoning-section collapsed';
    section.innerHTML = '<div class="reasoning-header"><i class="fa-solid fa-brain"></i><span></span><i class="fa-solid fa-chevron-down reasoning-toggle-icon"></i></div><div class="reasoning-content markdown-body"></div>';
    setReasoningLabel(section, data);
    window.VirtualReasoning.set(section.querySelector('.reasoning-content'), data.reasoning);
    section.querySelector('.reasoning-header').addEventListener('click', () => section.classList.toggle('collapsed'));
    body.prepend(section);
  }
  function renderMessageAttachments(body, attachments) {
    const files = AttachmentData.normalize(attachments);
    if (!body || !files.length) return;
    const container = document.createElement('div');
    container.className = 'message-attachments';
    for (const file of files) {
      const card = document.createElement('button');
      card.type = 'button'; card.className = 'message-attachment-card';
      const extension = file.name.split('.').pop().slice(0, 8).toUpperCase();
      const size = file.size == null ? '' : file.size >= 1048576 ? (file.size / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(file.size / 1024)) + ' KB';
      card.innerHTML = `<span class="attachment-card-icon"><i class="fa-solid ${file.isImage ? 'fa-image' : 'fa-file-lines'}"></i></span><span class="attachment-card-copy"><strong>${escapeHtml(file.name)}</strong><small>${escapeHtml([extension, size].filter(Boolean).join(' · '))}</small></span><i class="fa-solid fa-arrow-down attachment-card-action"></i>`;
      card.disabled = !file.path;
      card.addEventListener('click', async () => {
        card.disabled = true;
        try {
          const result = await window.api.readFileBase64(file.path);
          if (!result?.ok || !result.data) throw new Error(result?.error || t('ui.attachment.unavailable', '附件已移动或无法读取'));
          if (file.isImage) openImageModal(result.data, { path: file.path });
          else { const anchor = document.createElement('a'); anchor.href = result.data; anchor.download = file.name; anchor.click(); }
        } catch (error) { showToast(error.message, 'error'); }
        finally { card.disabled = false; }
      });
      container.appendChild(card);
    }
    body.insertBefore(container, body.querySelector('.message-time, .babe-msg-time'));
  }

  // ---- Streaming message rendering ----
  // Creates a placeholder assistant bubble for a streaming response.
