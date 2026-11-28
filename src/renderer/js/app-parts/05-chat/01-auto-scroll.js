  // ---- Chat Functions ----
  // 自动滚动控制器（stick-to-bottom，Chat/Code/Babe 共用）：
  // 小幅上滚先保留位置，连续上滚超过阈值时暂停跟随。
  // 主消息区实际移动才影响跟随，推理块和工具输出有自己的滚动位置。
  const _autoScrollStates = new WeakMap();
  const AUTO_SCROLL_BOTTOM_EPS = 2;
  const AUTO_SCROLL_PAUSE_DISTANCE = 32;
  const AUTO_SCROLL_RESUME_DISTANCE = 16;
  const AUTO_SCROLL_SETTLE_MS = 180;
  const SCROLL_BTN_TARGETS = [
    { id: 'chat-messages', inputSelector: '.chat-input-area' },
    { id: 'code-chat-messages', inputSelector: '.code-chat-input' },
    { id: 'babe-chat-messages', inputSelector: '.babe-chat-input' },
  ];

  function _containerAtBottom(container) {
    return (container.scrollHeight - container.scrollTop - container.clientHeight) <= AUTO_SCROLL_BOTTOM_EPS;
  }

  function _setAutoScroll(st, stick) {
    clearTimeout(st.settleTimer);
    st.settleTimer = 0;
    st.upwardTravel = 0;
    st.stick = stick;
    st.container.classList.toggle('follow-latest', stick);
    _updateScrollButton(st);
  }

  function _ensureScrollState(container) {
    let st = _autoScrollStates.get(container);
    if (st) return st;
    st = {
      container, stick: true, scheduled: false, lastTop: container.scrollTop,
      upwardTravel: 0, settleTimer: 0, btn: null,
    };
    _autoScrollStates.set(container, st);
    container.classList.add('follow-latest');

    container.addEventListener('scroll', () => {
      if (!container.clientHeight) return;
      const top = container.scrollTop;
      const maxTop = Math.max(0, container.scrollHeight - container.clientHeight);
      const gap = maxTop - top;
      // A shorter transcript can clamp scrollTop to its new bottom.
      const movement = top - Math.min(st.lastTop, maxTop);
      st.lastTop = top;
      const returningToBottom = !st.stick && movement > 0 && gap <= AUTO_SCROLL_RESUME_DISTANCE;
      if (gap <= AUTO_SCROLL_BOTTOM_EPS || returningToBottom) {
        if (!st.stick || st.settleTimer) {
          _setAutoScroll(st, true);
          _scheduleAutoScroll(st);
        }
      } else if (st.stick && (movement < 0 || (movement > 0 && st.settleTimer))) {
        st.upwardTravel = Math.max(0, st.upwardTravel - movement);
        if (st.upwardTravel >= AUTO_SCROLL_PAUSE_DISTANCE) {
          _setAutoScroll(st, false);
        } else {
          clearTimeout(st.settleTimer);
          st.settleTimer = setTimeout(() => {
            st.settleTimer = 0;
            st.upwardTravel = 0;
            _scheduleAutoScroll(st);
          }, AUTO_SCROLL_SETTLE_MS);
        }
      }
    }, { passive: true });

    const onGrow = () => {
      _scheduleAutoScroll(st);
      _updateScrollButton(st);
    };
    new MutationObserver(onGrow).observe(container, {
      childList: true, subtree: true, characterData: true,
      attributes: true, attributeFilter: ['class', 'hidden', 'open'],
    });
    container.addEventListener('load', (e) => {
      if (e.target?.tagName === 'IMG') onGrow();
    }, true);
    return st;
  }

  function _scheduleAutoScroll(st) {
    if (!st.stick || st.scheduled || st.settleTimer) return;
    st.scheduled = true;
    requestAnimationFrame(() => {
      st.scheduled = false;
      if (!st.stick || st.settleTimer || !st.container.clientHeight) return;
      const container = st.container;
      container.scrollTop = container.scrollHeight;
      st.lastTop = container.scrollTop;
    });
  }

  // 请求自动滚动（吸附状态才生效）
  function requestAutoScroll(container) {
    if (container) _scheduleAutoScroll(_ensureScrollState(container));
  }

  // 强制回到底部并恢复吸附（历史回放/切换会话）
  function forceScrollToBottom(container) {
    if (!container) return;
    const st = _ensureScrollState(container);
    container.scrollTop = container.scrollHeight;
    st.lastTop = container.scrollTop;
    _setAutoScroll(st, true);
  }

  // 搜索和索引定位属于明确的导航操作，直接按目标位置更新跟随状态。
  function scrollChatToPosition(container, top) {
    const st = _ensureScrollState(container);
    container.scrollTop = top;
    st.lastTop = container.scrollTop;
    _setAutoScroll(st, _containerAtBottom(container));
  }

  function _updateScrollButton(st) {
    if (!st.btn) return;
    const container = st.container;
    const shouldShow = !st.stick && container.clientHeight > 0 && !_containerAtBottom(container);
    st.btn.classList.toggle('sbb-hidden', !shouldShow);
    st.btn.tabIndex = shouldShow ? 0 : -1;
    if (!shouldShow) return;
    const rect = container.getBoundingClientRect();
    const inputArea = st.inputSelector ? document.querySelector(st.inputSelector) : null;
    const inputTop = inputArea ? inputArea.getBoundingClientRect().top : rect.bottom;
    st.btn.style.right = Math.max(12, Math.round(window.innerWidth - rect.right + 18)) + 'px';
    st.btn.style.bottom = Math.max(12, Math.round(window.innerHeight - inputTop + 12)) + 'px';
  }

  function _ensureScrollButton(container, inputSelector) {
    const st = _ensureScrollState(container);
    st.inputSelector = inputSelector;
    if (st.btn) return st.btn;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'scroll-to-bottom-btn sbb-hidden';
    btn.setAttribute('aria-label', 'scroll to bottom');
    btn.innerHTML = '<i class="fa-solid fa-arrow-down"></i>';
    btn.addEventListener('click', () => forceScrollToBottom(container));
    document.body.appendChild(btn);
    st.btn = btn;
    _updateScrollButton(st);
    window.addEventListener('resize', () => _updateScrollButton(st));
    try {
      const ro = new ResizeObserver(() => {
        _scheduleAutoScroll(st);
        _updateScrollButton(st);
      });
      ro.observe(container);
      const inputArea = inputSelector ? document.querySelector(inputSelector) : null;
      if (inputArea) ro.observe(inputArea);
    } catch { /* ignore */ }
    return btn;
  }

  function _initAutoScrollTargets() {
    SCROLL_BTN_TARGETS.forEach(({ id, inputSelector }) => {
      const container = document.getElementById(id);
      if (!container) return;
      _ensureScrollButton(container, inputSelector);
    });
  }

  // 滚动到指定聊天容器的底部（保留旧签名，供现有调用点复用）
  function scrollChatToBottom(targetEl) {
    const container = targetEl || document.getElementById('thinking-indicator')?.parentElement || chatMessages;
    requestAutoScroll(container);
  }

  // 元素所在模式的滚动容器
  function _scrollContainerOf(el) {
    const container = el && el.closest && el.closest('#chat-messages, #code-chat-messages, #babe-chat-messages');
    return container || document.getElementById('thinking-indicator')?.parentElement || chatMessages;
  }

  function scrollElementIntoView(el) {
    scrollChatToBottom(_scrollContainerOf(el));
  }

  function renderStreamingReasoning(element, html) {
    const previous = element.scrollTop;
    const follow = element.scrollHeight - previous - element.clientHeight <= 2;
    element.innerHTML = html;
    element.scrollTop = follow ? element.scrollHeight : previous;
  }

  _initAutoScrollTargets();
  window.requestAutoScroll = requestAutoScroll;
  window.forceScrollToBottom = forceScrollToBottom;

  // 暴露 renderMarkdown 供 VirtualScroller 使用
  window.renderMarkdown = renderMarkdown;

  function appendChatElement(el) {
    // 模式感知：根据当前模式把元素追加到对应的消息容器，
    // 避免 Code/Babe 模式的问卷等交互逃逸到 Chat 模式。
    let targetMessagesEl = chatMessages;
    if (currentMode === 'code') {
      targetMessagesEl = document.getElementById('code-chat-messages') || chatMessages;
    } else if (currentMode === 'babe') {
      targetMessagesEl = document.getElementById('babe-chat-messages') || chatMessages;
    }
    const thinking = document.getElementById('thinking-indicator');
    const insertedBeforeThinking = thinking && targetMessagesEl === chatMessages;
    if (insertedBeforeThinking) {
      targetMessagesEl.insertBefore(el, thinking);
    } else {
      targetMessagesEl.appendChild(el);
    }
    scrollChatToBottom(targetMessagesEl);
    // 增量推送：非远程模式才序列化 outerHTML 推送（序列化大元素开销大）
    if (!isRemoteMode) {
      WebUIMirror.pushDomEvent({
        type: 'dom_append',
        container: getChatContainerSelector(),
        html: el.outerHTML,
        before: insertedBeforeThinking ? '#thinking-indicator' : null,
      });
    }
  }
