  // ---- 会话交互卡片（问卷/游戏邀请等）跨切换保留 ----
  function sessionContainerEl(session) {
    if (!session) return null;
    if (session.mode === 'code') return document.getElementById('code-chat-messages');
    if (session.mode === 'babe') return document.getElementById('babe-chat-messages');
    return chatMessages;
  }

  // 会话激活后：把挂在离屏根节点上的交互卡片移回可见容器
  function flushSessionUiRoot(session) {
    if (!session || !session.uiRoot) return;
    const container = sessionContainerEl(session);
    if (!container) return;
    while (session.uiRoot.firstChild) {
      container.appendChild(session.uiRoot.firstChild);
    }
    if (typeof window.forceScrollToBottom === 'function') window.forceScrollToBottom(container);
  }

  // 会话切走前：把属于该会话的交互卡片从可见容器收回离屏根节点
  function retractSessionUiRoot(session) {
    if (!session || !session.uiRoot) return;
    const container = sessionContainerEl(session);
    if (!container) return;
    const nodes = container.querySelectorAll(`[data-session-key="${cssEscape(session.key)}"]`);
    for (const node of nodes) session.uiRoot.appendChild(node);
  }

  // 创建交互卡片时使用：卡片挂到所属会话的离屏根节点，
  // 会话激活时立即冲入可见容器，保证后台会话的卡片不丢、不串到别的会话。
  function appendSessionCard(session, node) {
    if (!session || !node) return;
    node.dataset.sessionKey = session.key;
    session.uiRoot.appendChild(node);
    if (session.active) flushSessionUiRoot(session);
  }

  // 切回会话时重放后台期间缓冲的瞬时 UI 事件（文件呈递/命运牌/牌阵）
  function applyBufferedUiEvents(session) {
    if (!session || !Array.isArray(session.uiEvents) || !session.uiEvents.length) return;
    for (const ev of session.uiEvents) {
      try {
        if (ev.type === 'present-file' && typeof addFilePresentCard === 'function') {
          addFilePresentCard(ev.data);
        } else if (ev.type === 'tarot-spread' && typeof addTarotSpreadToChat === 'function') {
          addTarotSpreadToChat(ev.result, { playRitual: false, animateEntrance: true });
        } else if (ev.type === 'tarot' && ev.data && agentTarot) {
          // 后台期间命运牌文本未写入聊天记录，这里以 UI-only 方式补渲染
          const data = ev.data;
          const iconHtml = data.icon ? `<i class="fa-solid ${data.icon}"></i>` : '<i class="fa-solid fa-star"></i>';
          const _lang = (typeof i18nGetLanguage === 'function' ? i18nGetLanguage() : 'zh-CN');
          const _isZh = (_lang === 'zh-CN');
          const position = data.isReversed ? (_isZh ? t('panel.entropyObservatory.tarotReversed') : 'Reversed') : (_isZh ? t('panel.entropyObservatory.tarotUpright') : 'Upright');
          const _cardName = _isZh ? data.name : (data.nameEn || data.name);
          const meaning = data.isReversed ? data.meaningOfReversed : data.meaningOfUpright;
          const eSource = data.entropySource || 'CSPRNG';
          const isTRNG = eSource.startsWith('TRNG');
          const trngBadge = isTRNG ? '<span class="trng-badge" style="margin-left:6px;font-size:9px;padding:1px 6px"><i class="fa-solid fa-satellite-dish"></i> TRNG</span>' : '';
          agentTarot.innerHTML = `${iconHtml}<span>${_isZh ? t('js.02agentcallbacks.97901813') : 'Tarot: '}${_cardName}(${position})</span>${trngBadge}`;
          agentTarot.title = `${_cardName}(${position}) - ${meaning || ''} [${eSource}]`;
          agentTarot.classList.toggle('tarot3d-clickable', tarotDraw3D.isEnabled());
          const entropyNote = isTRNG ? (_isZh ? t('js.08sessioncards.2fae249b') : ' [TRNG Hardware Random]') : '';
          addSystemMessage(`${_isZh ? t('js.02agentcallbacks.0f49a781') : 'Drew Tarot: '}${_cardName}(${position})${_isZh ? '（' : ' ('}${data.nameEn}${_isZh ? '）' : ')'}${entropyNote}\n${meaning || ''}`, { persist: false });
        }
      } catch { /* ignore */ }
    }
  }

  function clearChatWorkTimer() {
    if (window._workTimer) {
      clearInterval(window._workTimer);
      window._workTimer = null;
    }
    window._workStartTime = null;
  }

  // 切回会话时同步发送/停止按钮与状态显示
  function syncSessionControls(mode, session) {
    const ag = session?.agent;
    if (mode === 'chat') {
      clearChatWorkTimer();
      if (ag && (ag.running || ag._preparingMessage)) {
        if (typeof setSendButtons === 'function') setSendButtons(true);
        if (agentStatus) {
          const preparing = !ag.running && ag._preparingMessage;
          const label = preparing
            ? t('ui.chat.preparing')
            : t('ui.chat.working');
          agentStatus.innerHTML = `<i class="fa-solid fa-circle"></i> ${escapeHtml(label)} <span id="work-duration" style="margin-left:6px;font-variant-numeric:tabular-nums">00:00</span>`;
          agentStatus.className = 'agent-status working';
          window._workStartTime = ag._runStartedAt || session?.startedAt || Date.now();
          const updateDur = () => {
            const el = document.getElementById('work-duration');
            if (!el || !window._workStartTime) return;
            const sec = Math.max(0, Math.floor((Date.now() - window._workStartTime) / 1000));
            const mm = String(Math.floor(sec / 60)).padStart(2, '0');
            const ss = String(sec % 60).padStart(2, '0');
            el.textContent = `${mm}:${ss}`;
          };
          updateDur();
          window._workTimer = setInterval(updateDur, 1000);
        }
        const hasStream = typeof hasVisibleChatStreamBubble === 'function' && hasVisibleChatStreamBubble();
        if (!hasStream && typeof addThinkingIndicator === 'function' && !document.getElementById('thinking-indicator')) {
          addThinkingIndicator();
        }
      } else {
        if (typeof setSendButtons === 'function') setSendButtons(false);
        if (typeof removeThinkingIndicator === 'function') removeThinkingIndicator();
        if (agentStatus) {
          agentStatus.innerHTML = `<i class="fa-solid fa-circle"></i> ${escapeHtml(t('ui.chat.standby'))}`;
          agentStatus.className = 'agent-status';
        }
      }
      const att = session?.attention;
      if (att && agentStatus) {
        clearChatWorkTimer();
        agentStatus.innerHTML = `<i class="fa-solid fa-circle"></i> ${escapeHtml(att.label || t('js.08sessioncards.e6f4cc75'))}`;
        agentStatus.className = 'agent-status working';
      }
      // 多会话镜像：同步状态栏与发送/停止按钮到 WebUI
      window.CibypTempChat?.sync?.(session);
      if (!isRemoteMode) {
        try {
          WebUIMirror.pushDomEvent({ type: 'dom_update', selector: '#agent-status', html: agentStatus.outerHTML });
          if (btnStop) WebUIMirror.pushDomEvent({ type: 'dom_update', selector: '#btn-stop', attr: 'class', value: btnStop.className });
          if (btnSend) WebUIMirror.pushDomEvent({ type: 'dom_update', selector: '#btn-send', attr: 'class', value: btnSend.className });
        } catch { /* ignore */ }
      }
    } else if (mode === 'code') {
      // 热对话：运行期间保留发送按钮，允许在任务执行中追加指令
      document.getElementById('btn-code-send')?.classList.remove('hidden');
      const status = document.getElementById('code-agent-status');
      if (status) status.textContent = session?.attention?.label || (ag?.running || ag?.codeTaskPending ? t('v3.ui.1cac8ac7') : t('ui.chat.standby'));
      if (typeof refreshCodeStopButton === 'function') refreshCodeStopButton();
    } else if (mode === 'babe') {
      if (typeof refreshBabeStopButton === 'function') refreshBabeStopButton();
    }
  }

  /**
   * 批量关闭指定模式的会话。
   * - 若关闭后该模式没有剩余会话，立即新建一个（标签栏常驻，绝不出现空栏）；
   * - 若关闭的是当前激活会话，则自动激活剩余的第一个会话。
   */
