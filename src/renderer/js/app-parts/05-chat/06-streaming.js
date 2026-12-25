  function clearChatStreamingBubbles() {
    for (const bubble of streamingBubbles.values()) {
      if (bubble?.renderTimer) clearTimeout(bubble.renderTimer);
    }
    streamingBubbles.clear();
  }

  function hasVisibleChatStreamBubble() {
    for (const bubble of streamingBubbles.values()) {
      if (bubble?.el?.isConnected && bubble.shown) return true;
    }
    return false;
  }

  function restoreChatStreamBubble(stream) {
    if (!stream || (!stream.requestId && !stream.content && !stream.reasoning)) return null;
    const reqId = stream.requestId || 'restored-' + Date.now();
    startStreamingMessage(reqId);
    const bubble = streamingBubbles.get(reqId);
    if (!bubble) return null;
    setReasoningLabel(bubble.reasoningEl, stream);
    bubble.rawReasoning = stream.reasoning || '';
    bubble.rawContent = stream.content || '';
    bubble.contentStarted = Boolean(bubble.rawContent);
    if (bubble.rawReasoning) {
      bubble.reasoningEl.style.display = '';
      bubble.reasoningShown = true;
      bubble.reasoningEl.classList.toggle('collapsed', !!stream.finalized && !!bubble.rawContent.trim());
      window.VirtualReasoning.set(bubble.reasoningContentEl, bubble.rawReasoning, {
        live: !stream.finalized && !bubble.contentStarted, follow: !stream.finalized
      });
    }
    if (bubble.rawContent) {
      bubble.contentEl.innerHTML =
        renderMarkdown(bubble.rawContent) + (stream.finalized ? '' : '<span class="streaming-cursor"></span>');
    }
    if (bubble.rawContent || bubble.rawReasoning) {
      bubble.el.style.display = '';
      bubble.shown = true;
      removeThinkingIndicator();
    }
    if (stream.finalized) {
      streamingBubbles.delete(reqId);
      if (!bubble.rawContent.trim() && bubble.rawReasoning.trim()) {
        if (bubble.contentEl) bubble.contentEl.style.display = 'none';
        if (bubble.timeEl) bubble.timeEl.style.display = 'none';
      }
      window.CibypMessages?.bind(bubble.el, { mode: 'chat', role: 'assistant', content: bubble.rawContent });
      bubble.el.classList.remove('streaming');
      registerFinalBubble(bubble, bubble.rawContent, bubble.rawReasoning, stream);
    }
    scrollChatToBottom();
    return bubble;
  }

  function startStreamingMessage(requestId) {
    const existing = streamingBubbles.get(requestId);
    if (existing) {
      if (existing.renderTimer) clearTimeout(existing.renderTimer);
      if (existing.el?.isConnected) return;
      streamingBubbles.delete(requestId);
    }
    // Remove welcome message if present
    const welcome = chatMessages.querySelector('.welcome-message');
    if (welcome) welcome.remove();
    // 保留思考指示器直到第一个 chunk 到达——避免流式开始前的视觉空白期。
    // appendStreamChunk 在首个 chunk 到达时会移除 thinking 指示器。

    const msg = document.createElement('div');
    msg.className = 'message assistant streaming';
    msg.id = 'stream-' + requestId;
    const time = new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
    const avatarHTML = makeFramedAvatarHTML(agent.settings?.aiPersona?.avatar, true);
    msg.innerHTML = `
      <div class="message-avatar">${avatarHTML}</div>
      <div class="message-body">
        <div class="reasoning-section" style="display:none;">
          <div class="reasoning-header" onclick="this.parentElement.classList.toggle('collapsed')">
            <i class="fa-solid fa-brain"></i>
            <span>${t('ui.reasoning.text')}</span>
            <i class="fa-solid fa-chevron-down reasoning-toggle-icon"></i>
          </div>
          <div class="reasoning-content markdown-body"></div>
        </div>
        <div class="message-content markdown-body"></div>
        <div class="message-time">${time}</div>
      </div>`;
    msg.style.display = 'none'; // hidden until first chunk arrives
    appendChatElement(msg);
    streamingBubbles.set(requestId, {
      el: msg,
      contentEl: msg.querySelector('.message-content'),
      reasoningEl: msg.querySelector('.reasoning-section'),
      reasoningContentEl: msg.querySelector('.reasoning-content'),
      timeEl: msg.querySelector('.message-time'),
      rawContent: '',
      rawReasoning: '',
      renderTimer: null,
      shown: false,
      reasoningShown: false,
      contentStarted: false // 标记 final content 是否开始（用于移除 reasoning 光标）
    });
  }

  // Appends a chunk to the streaming bubble (throttled markdown re-render).
  function appendStreamChunk(requestId, chunk) {
    let bubble = streamingBubbles.get(requestId);
    if (!bubble || !bubble.el?.isConnected) {
      startStreamingMessage(requestId);
      bubble = streamingBubbles.get(requestId);
    }
    if (!bubble) return;
    const chunkContent = typeof chunk === 'string' ? chunk : (chunk?.content || '');
    const chunkReasoning = typeof chunk === 'object' ? ReasoningData.presentation(chunk).reasoning : '';
    setReasoningLabel(bubble.reasoningEl, chunk);
    if (chunk?.reasoningKind) bubble.reasoningKind = chunk.reasoningKind;
    if (!chunkContent && !chunkReasoning) return;

    if (chunkReasoning) {
      bubble.rawReasoning += chunkReasoning;
      bubble.reasoningDelta = (bubble.reasoningDelta || '') + chunkReasoning;
      bubble.reasoningDirty = true;
      if (!bubble.reasoningShown) {
        bubble.reasoningEl.style.display = '';
        bubble.reasoningShown = true;
      }
    }
    if (chunkContent) {
      bubble.rawContent += chunkContent;
      bubble.contentDirty = true;
      if (!bubble.contentStarted && bubble.rawReasoning) bubble.reasoningDirty = true;
      bubble.contentStarted = true; // 标记 final content 开始，停止 reasoning 光标
    }
    if (!bubble.shown) {
      bubble.el.style.display = '';
      bubble.shown = true;
      // 第一个 chunk 到达，移除思考指示器（流式内容接管显示）
      removeThinkingIndicator();
    }
    // Throttle markdown re-render to ~8 fps to avoid layout thrash on long streams.
    if (!bubble.renderTimer) {
      bubble.renderTimer = setTimeout(() => {
        bubble.renderTimer = null;
        if (!bubble.el?.isConnected) return;
        if (bubble.contentDirty) {
          bubble.contentDirty = false;
          bubble.contentEl.innerHTML = renderMarkdown(bubble.rawContent) + '<span class="streaming-cursor"></span>';
        }
        if (bubble.reasoningDirty) {
          bubble.reasoningDirty = false;
          window.VirtualReasoning.set(bubble.reasoningContentEl, bubble.rawReasoning, {
            live: !bubble.contentStarted, delta: bubble.reasoningDelta || '', follow: true
          });
          bubble.reasoningDelta = '';
        }
        scrollChatToBottom();
      }, 120);
    }
  }

  // Finalizes the streaming bubble: full markdown render, collapse reasoning.
  function finalizeStreamMessage(requestId, data) {
    // main.js 先广播的无 content 流结束信号：不固化，等待带权威 content 的结束（agent.js commit）。
    // 只有 data 携带 content（或为字符串内容）时才做最终固化，避免显示停留在流式累积的中间状态。
    const isAuthoritativeFinal = (typeof data === 'string')
      || !(data && typeof data === 'object')
      || data.content !== undefined;
    if (!isAuthoritativeFinal) return;
    let bubble = streamingBubbles.get(requestId);
    const fullContent = typeof data === 'object' ? (data?.content || '') : (typeof data === 'string' ? data : '');
    const fullReasoning = typeof data === 'object' ? ReasoningData.presentation(data).reasoning : '';
    if ((!bubble || !bubble.el?.isConnected) && (fullContent.trim() || fullReasoning.trim())) {
      startStreamingMessage(requestId);
      bubble = streamingBubbles.get(requestId);
    }
    if (!bubble) return;
    streamingBubbles.delete(requestId);
    if (bubble.renderTimer) {
      clearTimeout(bubble.renderTimer);
      bubble.renderTimer = null;
    }
    setReasoningLabel(bubble.reasoningEl, data);
    const content = fullContent || bubble.rawContent;
    const reasoning = fullReasoning || bubble.rawReasoning;
    // Non-streaming and completed-only providers may never send a delta.
    if (content || reasoning) { bubble.el.style.display = ''; bubble.shown = true; removeThinkingIndicator(); }

    if (!content || !content.trim()) {
      if (!reasoning || !reasoning.trim()) {
        // Empty response (e.g. only tool calls) — remove the placeholder bubble.
        bubble.el.remove();
        // 增量推送：移除空响应的流式气泡
        if (bubble.el.id) {
          WebUIMirror.pushDomEvent({ type: 'dom_remove', selector: '#' + bubble.el.id });
        }
        return;
      }
      // 仅 reasoning 无 final content：隐藏空的内容气泡和时间戳，只保留 reasoning 容器
      if (bubble.contentEl) bubble.contentEl.style.display = 'none';
      if (bubble.timeEl) bubble.timeEl.style.display = 'none';
      if (bubble.reasoningContentEl && reasoning.trim()) {
        bubble.reasoningEl.style.display = '';
        bubble.reasoningEl.classList.remove('collapsed'); // reasoning-only 时默认展开
        window.VirtualReasoning.set(bubble.reasoningContentEl, reasoning);
      }
      window.CibypMessages?.bind(bubble.el, {mode:'chat', role:'assistant', content:content});
      bubble.el.classList.remove('streaming');
      registerFinalBubble(bubble, content, reasoning, data);
      scrollChatToBottom();
      return;
    }
    bubble.rawContent = content;
    if (bubble.contentEl) {
      bubble.contentEl.innerHTML = content ? renderMarkdown(content) : '';
    }
    // After completion: collapse reasoning by default (user can expand)
    if (bubble.reasoningContentEl && reasoning && reasoning.trim()) {
      bubble.reasoningEl.style.display = '';
      bubble.reasoningEl.classList.add('collapsed');
      window.VirtualReasoning.set(bubble.reasoningContentEl, reasoning);
    }
    window.CibypMessages?.bind(bubble.el, {mode:'chat', role:'assistant', content});
    bubble.el.classList.remove('streaming');
    registerFinalBubble(bubble, content, reasoning, data);
    scrollChatToBottom();
  }

  // ---- 图片操作公共实现（右键菜单 / 悬浮工具栏 / 预览工具栏共用）----
