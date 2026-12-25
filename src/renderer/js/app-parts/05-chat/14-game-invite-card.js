  // ---- Game Invitation Card ----
  const GAME_META = {
    flyingFlower: { name: t('game.flyingflower.title'), icon: 'fa-feather', desc: t('js.14gameinvitecard.3326e717'), defaultAgents: 2 },
    sanguosha: { name: t('game.sanguosha.title'), icon: 'fa-khanda', desc: t('js.14gameinvitecard.516cd3fa'), defaultAgents: 3 },
    undercover: { name: t('game.undercover.title'), icon: 'fa-user-secret', desc: t('js.14gameinvitecard.8636fc01'), defaultAgents: 4 },
    idiom: { name: t('game.idiom.title'), icon: 'fa-link', desc: t('js.14gameinvitecard.4d4e7652'), defaultAgents: 3 },
    guessCharacter: { name: t('game.guesschar.title'), icon: 'fa-magnifying-glass', desc: t('js.14gameinvitecard.f6b9a5d8'), defaultAgents: 1 },
  };

  window.showGameInvitation = function(game, message, suggestedAgents, callingAgent) {
    return new Promise((resolve) => {
      const meta = GAME_META[game] || { name: game, icon: 'fa-gamepad', desc: '', defaultAgents: 2 };
      const numAgents = suggestedAgents || meta.defaultAgents;
      const time = new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });

      // 会话进入"等待游戏邀请回应"状态：标签页/历史列表显示指示器，而不是"运行中"
      const ownerAgent = callingAgent || agent;
      const ownerSession = window.__sessionManager?.getByAgent(ownerAgent);
      if (window.__sessionManager && ownerSession) {
        window.__sessionManager.setAttention(ownerSession, { kind: 'game', label: t('js.14gameinvitecard.bdfbb0c0') });
      }

      // Wrap inside AI message bubble (like askQuestions)
      const msg = document.createElement('div');
      msg.className = 'message assistant';

      const avatarHTML = makeFramedAvatarHTML(agent.settings?.aiPersona?.avatar, true);

      const body = document.createElement('div');
      body.className = 'message-body';

      const card = document.createElement('div');
      card.className = 'game-invite-card';
      card.innerHTML = `
        <div class="game-invite-header">
          <div class="game-invite-icon"><i class="fa-solid ${meta.icon}"></i></div>
          <div class="game-invite-info">
            <h4>${escapeHtml(meta.name)}</h4>
            <p>${escapeHtml(meta.desc)}</p>
          </div>
        </div>
        ${message ? `<div class="game-invite-msg">${escapeHtml(message)}</div>` : ''}
        ${game === 'guessCharacter' ? '' : `<div class="game-invite-agents">
          <label>${t('js.14gameinvitecard.d9702f04')} Agent ${t('js.14gameinvitecard.a54cc093')}</label>
          <input type="number" min="1" max="8" value="${numAgents}" class="agent-count-input" />
        </div>`}
        <div class="game-invite-actions">
          <button class="btn-game-ignore">${t('eda.restore.ignore')}</button>
          <button class="btn-game-accept"><i class="fa-solid fa-play"></i> ${t('js.14gameinvitecard.2857a370')}</button>
        </div>`;

      const timeEl = document.createElement('div');
      timeEl.className = 'message-time';
      timeEl.textContent = time;

      body.appendChild(card);
      body.appendChild(timeEl);

      msg.innerHTML = `<div class="message-avatar">${avatarHTML}</div>`;
      msg.appendChild(body);

      const btnAccept = card.querySelector('.btn-game-accept');
      const btnIgnore = card.querySelector('.btn-game-ignore');
      const agentInput = card.querySelector('.agent-count-input');

      btnAccept.addEventListener('click', () => {
        if (window.__sessionManager && ownerSession) window.__sessionManager.setAttention(ownerSession, null);
        const count = agentInput ? (parseInt(agentInput.value) || numAgents) : numAgents;
        card.classList.add('accepted');
        btnAccept.textContent = t('js.14gameinvitecard.ca47a2dc');
        btnAccept.disabled = true;
        btnIgnore.disabled = true;
        if (agentInput) agentInput.disabled = true;
        resolve({ accepted: true, game, agentCount: count });
      });

      btnIgnore.addEventListener('click', () => {
        if (window.__sessionManager && ownerSession) window.__sessionManager.setAttention(ownerSession, null);
        card.classList.add('ignored');
        btnAccept.disabled = true;
        btnIgnore.disabled = true;
        if (agentInput) agentInput.disabled = true;
        resolve({ accepted: false, game, agentCount: 0 });
      });

      if (ownerSession && typeof appendSessionCard === 'function') {
        appendSessionCard(ownerSession, msg);
      } else {
        appendChatElement(msg);
      }

      // Add right-click deletion support (counts as that turn's AI message)
      msg.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        showMessageContextMenu(e, msg, 'assistant');
      });

      scrollElementIntoView(msg);
    });
  };

  function addThinkingIndicator() {
    addThinkingIndicatorWithText(t('ui.status.aiThinking'));
  }

  function addThinkingIndicatorWithText(text) {
    removeThinkingIndicator();
    const el = document.createElement('div');
    el.className = 'thinking';
    el.id = 'thinking-indicator';
    el.innerHTML = `<div class="thinking-dots"><span></span><span></span><span></span></div><span>${escapeHtml(text || t('ui.status.aiThinking'))}</span>`;
    chatMessages.appendChild(el);
    scrollChatToBottom();
    // 增量推送：思考指示器追加到 chat 容器
    WebUIMirror.pushDomEvent({
      type: 'dom_append',
      container: '#chat-messages',
      html: el.outerHTML,
    });
  }

  function removeThinkingIndicator() {
    const el = document.getElementById('thinking-indicator');
    if (el) el.remove();
    scrollChatToBottom();
    // 增量推送：移除思考指示器
    WebUIMirror.pushDomEvent({ type: 'dom_remove', selector: '#thinking-indicator' });
  }

  function setSendButtons(isWorking) {
    if (isWorking) {
      if (btnStop) btnStop.classList.remove('hidden');
      // 热对话：发送按钮始终可见
    } else {
      // 仅在未播放语音时才隐藏停止按钮
      const speaking = (window.VoiceUI && window.VoiceUI.isSpeaking) ? window.VoiceUI.isSpeaking() : false;
      if (btnStop) btnStop.classList.toggle('hidden', !speaking);
      btnSend.classList.remove('hidden');
    }
  }
