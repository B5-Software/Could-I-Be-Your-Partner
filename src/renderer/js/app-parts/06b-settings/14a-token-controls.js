  function refreshTokenSettings(settings) {
    const s = settings || agent.settings;
    const set = (id, value, check = false) => {
      const el = document.getElementById(id);
      if (!el || document.activeElement === el) return;
      if (check) el.checked = !!value; else el.value = String(value);
    };
    set('setting-llm-ctx', s.llm.maxContextLength);
    set('setting-llm-max-response', s.llm.maxResponseTokens);
    set('setting-agent-iteration-limit', AgentIterations.limit(s.agent?.iterationLimit));
    set('setting-llm-daily-limit', s.budget?.dailyTokenLimit || 0);
    set('toggle-tool-discovery', s.toolExposure?.mode !== 'all', true);
    set('toggle-auto-optimize-tools', s.autoOptimizeToolSelection, true);
    set('tool-schema-budget', s.toolExposure?.budgetTokens || 4000);
    const adaptive = s.toolExposure?.mode !== 'all';
    document.getElementById('tool-schema-budget').disabled = !adaptive;
    const target = currentMode === 'code' ? codeAgent : currentMode === 'babe' ? babeAgent : agent;
    const limits = target?.getTokenLimits?.() || TokenPolicy.resolve(s);
    const nf = n => Number(n).toLocaleString();
    const box = document.getElementById('token-allocation');
    box.replaceChildren();
    for (const [title, amount] of [[t('v3.bridge.956e8e2c'), limits.contextTokens], [t('v3.bridge.39d0c325'), limits.outputTokens], [t('v3.bridge.060e0d66'), limits.inputTokens], [t('v3.bridge.0c5ced2a'), adaptive ? limits.toolTokens : null]]) {
      const cell = document.createElement('div');
      const name = document.createElement('span'); name.textContent = title;
      const number = document.createElement('strong'); number.textContent = amount == null ? t('v3.bridge.e6bc5b93') : nf(amount);
      cell.append(name, number); box.append(cell);
    }
    const source = document.createElement('p'); source.className = 'setting-hint';
    source.textContent = `${t('js.14atokencontrols.f3c2d821')}${currentMode === 'code' ? 'Code' : currentMode === 'babe' ? 'Babe' : 'Chat'}${t('js.14atokencontrols.b51dd6dc')}${limits.source === 'pool' ? t('js.14atokencontrols.605214e1') : limits.source === 'session' ? t('js.14atokencontrols.b8d96f42') : t('js.14atokencontrols.7a76aaf5')}${t('js.14atokencontrols.71dc2907')}${limits.outputTokens < limits.requestedOutput ? t('js.14atokencontrols.2ed140ba') : ''}`;
    box.append(source);
    const hint = document.getElementById('tool-selection-settings-hint');
    hint.textContent = s.autoOptimizeToolSelection && s.decision?.enabled && s.decision?.usages?.toolSelection !== false
      ? t('js.14atokencontrols.613abcc8')
      : s.autoOptimizeToolSelection ? t('js.14atokencontrols.c595829c') : t('js.14atokencontrols.e7f1a124');
  }
  window.refreshTokenSettings = refreshTokenSettings;

  document.getElementById('tool-schema-budget').addEventListener('change', async e => {
    await saveSettings({ toolExposure: { budgetTokens: Number(e.target.value) } });
    renderToolsStats();
  });
  for (const [id, patch] of [['toggle-tool-discovery', checked => ({ toolExposure: { mode: checked ? 'adaptive' : 'all' } })],
    ['toggle-auto-optimize-tools', checked => ({ autoOptimizeToolSelection: checked })]]) {
    document.getElementById(id).addEventListener('change', async e => {
      await saveSettings(patch(e.target.checked));
      updateReoptimizeButtonVisibility(); renderToolsStats();
    });
  }
