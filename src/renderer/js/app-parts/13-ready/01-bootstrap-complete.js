  // Initialize @ mention & # topic composer popovers on Chat and Code inputs.
  if (typeof ComposerMentionsController === 'function') {
    const composerMentions = new ComposerMentionsController();
    window.CibypComposerMentions = composerMentions;
    const getEnabledTools = () => (typeof TOOL_DEFINITIONS !== 'undefined' && Array.isArray(TOOL_DEFINITIONS) ? TOOL_DEFINITIONS : []);
    if (chatInput) {
      composerMentions.attach({
        input: chatInput,
        mode: 'chat',
        getAgent: () => sessionManager?.getActive('chat')?.agent || agent,
        getWorkspacePath: () => (sessionManager?.getActive('chat')?.agent || agent)?.workspacePath || null,
        getTools: getEnabledTools,
      });
    }
    const codeInputEl = document.getElementById('code-chat-input');
    if (codeInputEl) {
      composerMentions.attach({
        input: codeInputEl,
        mode: 'code',
        getAgent: () => sessionManager?.getActive('code')?.agent || codeAgent,
        getWorkspacePath: () => codeWorkspacePath || (sessionManager?.getActive('code')?.agent || codeAgent)?.codeWorkspacePath || null,
        getTools: getEnabledTools,
      });
    }
  }
  window.CibypTempChat?.sync?.();

  // Every page and mode is initialized before settings notifications and UI work run.
  await normalizeToolSettings();
  setTitlebarTitle(agent.conversationTitle || t('ui.archive.unknown'));
  updateReoptimizeButtonVisibility();
  updateContextProgress();
  renderAllSessionTabs();
  showSessionTabsForMode(currentMode);

  // Wait for fonts and a painted frame before revealing the main window.
  // Hidden windows throttle requestAnimationFrame to ~1fps in Chromium, so cap
  // the paint wait after flushing layout to avoid a ~1.5-2s startup stall.
  if (typeof window.api.rendererReady === 'function') {
    await document.fonts.ready;
    void document.documentElement.offsetHeight;
    await new Promise(resolve => {
      let settled = false;
      const done = () => { if (!settled) { settled = true; resolve(); } };
      requestAnimationFrame(() => requestAnimationFrame(done));
      setTimeout(done, 48);
    });
    window.api.rendererReady();
  }
