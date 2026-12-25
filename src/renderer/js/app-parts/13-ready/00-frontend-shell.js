  installRendererErrorLogging();
  const frontendShell = new FrontendShell({
    mode: () => currentMode,
    context: () => {
      const active = sessionManager?.getActive(currentMode)?.agent;
      return {
        sessionKey: sessionManager?.getActive(currentMode)?.key,
        approvalPolicy: (active || agent).getApprovalPolicy(),
        approvalOverride: (active || agent).approvalOverride,
        defaultPolicy: ApprovalPolicy.effective((active || agent).settings),
        workspace: active?.codeWorkspacePath || active?.workspacePath || (currentMode === 'code' ? codeWorkspacePath : ''),
        model: active?.getActiveModelId() || agent.getActiveModelId() || '',
        modelLabel: active?.settings?.llm?.pool?.find(row => row.id === (active.llmOverride?.poolEntryId || active.settings?.llm?.activeEntryId) && row.model === active.getActiveModelId())?.label || active?.llmOverride?.label || '',
        effort: active?.getActiveReasoningEffort() || '',
        workspaceName: active?.workspaceName || '',
        runtime: t(active?.settings?.runtime?.location === 'vm' ? 'ui.frontend.vm' : 'ui.frontend.host', active?.settings?.runtime?.location === 'vm' ? t('ui.frontend.vm') : t('ui.frontend.host')),
      };
    },
    translate: (key, fallback) => t(key, fallback),
    create: mode => createNewSession(mode),
    history: async mode => {
      if (mode === 'chat') return await window.api.historyList() || [];
      if (mode === 'babe') return await window.api.babeHistoryList() || [];
      if (!codeWorkspacePath) return [];
      const result = await window.api.codeListHistory(codeWorkspacePath);
      if (!result.ok) throw new Error(result.error || 'History unavailable');
      return result.history || [];
    },
    resume: async (mode, item) => {
      const live = sessionManager?.list(mode).find(session => String(session.id) === String(item.id));
      if (live) { await activateSession(mode, live.key); navigatePage(mode); return; }
      if (mode === 'chat') await handleHistoryAction('continue', item);
      else if (mode === 'code') await handleCodeHistoryAction('continue', item);
      else await handleBabeHistoryAction('continue', item);
      navigatePage(mode);
    },
    navigate: page => navigatePage(page),
    settings: () => { navigatePage('settings'); window.activateSettingsTab('llm'); },
    models: async () => {
      const active = sessionManager?.getActive(currentMode)?.agent || agent;
      await active._ensureBackend();
      return window.CibypBackendViews.request('getSessionModels', active.backendKey);
    },
    selectModel: async id => {
      const active = sessionManager?.getActive(currentMode)?.agent || agent;
      await active._ensureBackend();
      const result = await window.CibypBackendViews.request('selectSessionModel', active.backendKey, id);
      if (!result.ok) throw new Error(result.error);
      window.CibypBackendViews.hydrate(active, result.view);
      frontendShell.refresh(); updateContextProgress();
      return result;
    },
    openWorkspace: async () => {
      const active = sessionManager?.getActive(currentMode)?.agent || agent;
      const directory = active.codeWorkspacePath || active.workspacePath || (currentMode === 'code' ? codeWorkspacePath : '');
      const result = await window.api.workspaceOpenInExplorer(directory);
      if (result?.ok === false) throw new Error(result.error);
      return result;
    },
    chooseChatWorkspace: selectChatWorkspace,
    switchWorkspace: () => currentMode === 'code' ? selectCodeWorkspace() : selectChatWorkspace(currentMode),
    scrollChatToPosition,
    approvalSettings: () => { navigatePage('settings'); window.activateSettingsTab('security'); },
    setApproval: async policy => {
      const active = sessionManager?.getActive(currentMode)?.agent || agent;
      await active._ensureBackend();
      const next = ApprovalPolicy.effective(active.settings, policy);
      if (next === 'full' && active.getApprovalPolicy() !== next &&
          !await window.api.confirmSensitive(t('ui.approval.confirmSession'))) return;
      const result = await window.CibypBackendViews.request('setSessionApproval', active.backendKey, policy);
      if (!result.ok) throw new Error(result.error);
      window.CibypBackendViews.hydrate(active, result.view);
    },
    setEffort: async value => {
      const active = sessionManager?.getActive(currentMode)?.agent || agent;
      await active._ensureBackend();
      const result = await window.CibypBackendViews.request('setSessionReasoning', active.backendKey, value);
      if (!result.ok) throw new Error(result.error);
      window.CibypBackendViews.hydrate(active, result.view); frontendShell.refresh();
      return result;
    },
    reportError: error => { console.error('[frontend]', error); showToast(error?.message || t('ui.frontend.actionFailed'), 'error'); },
  });
  window.CibypFrontendShell = frontendShell;
  window.CibypWallet = new WalletPanel({
    notify: message => showToast(message, 'info'),
    request: (action, input) => window.api.backendRequest('wallet:request', action, input),
    subscribe: listener => window.api.onBackendEvent(listener), language: () => i18nGetLanguage(),
  });
  window.addEventListener('cibyp:quant-open-wallet', () => { navigatePage('settings'); window.activateSettingsTab('wallet'); });
  window.CibypQuant = new QuantWorkbench({
    request: (action, input) => window.api.backendRequest('quant:request', action, input),
    backend: (method, ...args) => window.api.backendRequest(method, ...args),
    subscribe: listener => window.api.onBackendEvent(listener),
    language: () => i18nGetLanguage(), markdown: text => renderMarkdown(text),
  });
  window.CibypSuperAgent = new SuperAgentPanel({
    request: (action, input) => window.api.backendRequest('superagent:request', action, input),
    settings: () => window.api.getSettings(),
    language: () => i18nGetLanguage(),
    subscribe: listener => window.api.onBackendEvent(listener),
    markdown: text => renderMarkdown(text),
    openWorkspace: async dir => {
      const result = await window.api.workspaceOpenInExplorer(dir);
      if (result?.ok === false) throw new Error(result.error);
      return result;
    },
    pickWorkspace: async (title) => {
      const result = await window.api.openFileDialog({ directory: true, title });
      if (!result?.ok || !result.paths?.length) return null;
      return result.paths[0];
    },
    pickHostWorkspace: async () => {
      const result = await window.api.codeOpenWorkspace();
      if (!result?.ok || !result.path) return null;
      return result.path;
    },
  });
  for (const event of ['session-created', 'session-closed', 'session-title']) {
    AppBus.on(event, () => { frontendShell.invalidateHistory(); frontendShell.refresh(); });
  }
  AppBus.on('session-status', event => {
    if (['done', 'idle', 'error'].includes(event.detail?.status)) frontendShell.invalidateHistory();
  });
  window.api.onSettingsChanged?.(() => { frontendShell.refresh(); });
  new FirmwarePanel({
    request: (action,input) => window.api.backendRequest('firmware:request',action,input),
    language: () => i18nGetLanguage(),
    confirm: message => window.api.confirmSensitive(message),
  });
  window.CibypLogs = new LogsPanel({
    request: (action, input) => window.api.backendRequest('logs:request', action, input),
    language: () => i18nGetLanguage(),
    notify: (message, type) => showToast(message, type || 'info'),
  });
  window.CibypAppData = new AppDataPanel({
    request: (action, input) => window.api.backendRequest('appdata:request', action, input),
    language: () => i18nGetLanguage(),
    notify: (message, type) => showToast(message, type || 'info'),
  });
  window.CibypEntropyObservatory = new EntropyObservatory({
    language: () => i18nGetLanguage(),
    readSettings: () => window.api.getSettings(),
    requestEntropy: (action, input) => window.api.backendRequest('entropy:request', action, input),
    drawTarot: () => window.api.drawTarot?.(),
    testTrng: () => window.api.trngTest?.(),
    openFirmwareTab: () => window.activateSettingsTab?.('firmware'),
    notify: (message, type) => showToast(message, type || 'info'),
  });
  window.CibypCas = new CasPanel(window.api || {});
