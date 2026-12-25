  // ---- Babe Mode 事件绑定 ----
  document.getElementById('btn-babe-send')?.addEventListener('click', sendBabeMessage);
  document.getElementById('btn-babe-stop')?.addEventListener('click', () => {
    stopVoicePlayback();
    const session = sessionManager?.getActive('babe');
    if (session) sessionManager.stop(session);
  });
  document.getElementById('btn-babe-new')?.addEventListener('click', async () => {
    stopVoicePlayback(); // 清空语音播放队列
    await createBabeSession();
  });
  document.getElementById('btn-babe-proactive')?.addEventListener('click', () => {
    if (!babeAgent) {
      window.showMessageModal(t('js.09babeevents.f9f5a28f'), t('ui.language.notice'), 'warning');
      return;
    }
    babeProactiveMessage();
  });
  document.getElementById('babe-chat-input')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== 229) {
      e.preventDefault();
      sendBabeMessage();
    }
  });
