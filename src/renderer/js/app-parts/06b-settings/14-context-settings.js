  // ---- 上下文压缩设置（水位线策略）----
  const compactionSwitches = {
    semantic: 'semanticSummary',
    prune: 'pruneToolResults',
    decision: 'decisionPruning',
    truncate: 'truncateOnOverflow',
    limit: 'limitSummaryTokens',
  };
  for (const [id, key] of Object.entries(compactionSwitches)) {
    document.getElementById('setting-context-' + id)?.addEventListener('change', e => {
      if (key === 'limitSummaryTokens') setSummaryLimitEnabled(e.target.checked);
      return updateContextCompactionSettings({ [key]: e.target.checked });
    });
  }
  function setSummaryLimitEnabled(enabled) {
    const input = document.getElementById('setting-context-max-tokens');
    if (input) {
      input.disabled = !enabled;
      input.closest('.setting-item').hidden = !enabled;
    }
  }
  async function loadContextCompactionSettings() {
    const s = await readSettings();
    const c = s.contextCompaction || {};
    const strategyEl = document.getElementById('setting-agent-tool-strategy');
    if (strategyEl) strategyEl.value = s.agent?.toolCallStrategy || 'balanced';
    setSummaryLimitEnabled(c.limitSummaryTokens === true);
    const summaryEl = document.getElementById('setting-reasoning-summary');
    const preserveEl = document.getElementById('setting-reasoning-preserve');
    const restrictScanEl = document.getElementById('setting-agent-restrict-disk-scan');
    if (summaryEl) summaryEl.checked = s.llm?.requestReasoningSummary !== false;
    if (preserveEl) preserveEl.checked = s.llm?.preserveEncryptedReasoning === true;
    if (restrictScanEl) restrictScanEl.checked = s.agent?.restrictDiskScan !== false;
    const autoEl = document.getElementById('setting-context-auto');
    const thEl = document.getElementById('setting-context-threshold');
    const thVal = document.getElementById('setting-context-threshold-val');
    const rtEl = document.getElementById('setting-context-retain');
    const rtVal = document.getElementById('setting-context-retain-val');
    const retriesEl = document.getElementById('setting-context-retries');
    const maxTEl = document.getElementById('setting-context-max-tokens');
    if (autoEl) autoEl.checked = c.enabled !== false;
    for (const [id, key] of Object.entries(compactionSwitches)) {
      const input = document.getElementById('setting-context-' + id);
      if (input) input.checked = key === 'semanticSummary' ? c[key] !== false : c[key] === true;
    }
    if (thEl) {
      thEl.value = String(Math.round((Number(c.thresholdRatio) || 0.80) * 100));
      if (thVal) thVal.textContent = `${thEl.value}%`;
    }
    if (rtEl) {
      rtEl.value = String(Math.round((Number(c.retainRatio) || 0.16) * 100));
      if (rtVal) rtVal.textContent = `${rtEl.value}%`;
    }
    if (retriesEl) retriesEl.value = String(c.compactionRetries ?? 1);
    if (maxTEl) maxTEl.value = String(c.summarizeMaxTokens ?? 2048);
  }
  async function updateContextCompactionSettings(patch, toast) {
    await saveSettings({ contextCompaction: patch });
    if (toast) window.showToast?.(toast, 'success', 2000);
  }
  // 滑动条指示器实时跟随拖动（input 事件），保存仍走 change（释放时落盘）
  function bindRangeIndicator(rangeId, valId, min, max) {
    const range = document.getElementById(rangeId);
    const val = document.getElementById(valId);
    if (!range || !val) return;
    range.addEventListener('input', () => {
      const v = Math.max(min, Math.min(max, Number(range.value) || min));
      val.textContent = `${v}%`;
    });
  }
  bindRangeIndicator('setting-context-threshold', 'setting-context-threshold-val', 60, 95);
  bindRangeIndicator('setting-context-retain', 'setting-context-retain-val', 5, 40);
  document.getElementById('setting-agent-iteration-limit')?.addEventListener('change', async (e) => {
    const value = e.target.valueAsNumber;
    if (!AgentIterations.valid(value)) {
      e.target.value = String(AgentIterations.limit((await window.api.getSettings()).agent?.iterationLimit));
      return;
    }
    await saveSettings({ agent: { iterationLimit: value } });
  });
  document.getElementById('setting-agent-tool-strategy')?.addEventListener('change', e =>
    saveSettings({ agent: { toolCallStrategy: e.target.value } }));
  document.getElementById('setting-agent-restrict-disk-scan')?.addEventListener('change', async (e) => {
    await saveSettings({ agent: { restrictDiskScan: !!e.target.checked } });
  });
  document.getElementById('setting-context-auto')?.addEventListener('change', async (e) => {
    await updateContextCompactionSettings({ enabled: !!e.target.checked }, t('js.14contextsettings.dab3083b') + (e.target.checked ? t('ui.tui.configOn') : t('ui.common.close')));
  });
  document.getElementById('setting-context-threshold')?.addEventListener('change', async (e) => {
    const pct = Math.max(60, Math.min(95, Number(e.target.value) || 80));
    e.target.value = String(pct);
    const valEl = document.getElementById('setting-context-threshold-val');
    if (valEl) valEl.textContent = `${pct}%`;
    await updateContextCompactionSettings({ thresholdRatio: pct / 100 });
  });
  document.getElementById('setting-context-retain')?.addEventListener('change', async (e) => {
    const pct = Math.max(5, Math.min(40, Number(e.target.value) || 16));
    e.target.value = String(pct);
    const valEl = document.getElementById('setting-context-retain-val');
    if (valEl) valEl.textContent = `${pct}%`;
    await updateContextCompactionSettings({ retainRatio: pct / 100 });
  });
  document.getElementById('setting-context-retries')?.addEventListener('change', async (e) => {
    const v = Math.max(0, Math.min(5, Number(e.target.value)));
    e.target.value = String(v);
    await updateContextCompactionSettings({ compactionRetries: v });
  });
  document.getElementById('setting-context-max-tokens')?.addEventListener('change', async (e) => {
    const v = Math.max(512, Math.min(8192, Number(e.target.value) || 2048));
    e.target.value = String(v);
    await updateContextCompactionSettings({ summarizeMaxTokens: v });
  });
  document.getElementById('btn-context-compact-now')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    const statusEl = document.getElementById('context-compact-status');
    const targetAgent = (typeof currentMode !== 'undefined' && currentMode === 'code') ? codeAgent
      : ((typeof currentMode !== 'undefined' && currentMode === 'babe') ? babeAgent : agent);
    const cm = targetAgent?.contextManager;
    if (!cm) {
      if (statusEl) statusEl.textContent = t('js.14contextsettings.8c6e569e');
      return;
    }
    btn.disabled = true;
    if (statusEl) statusEl.textContent = t('js.14contextsettings.ee1d9d4a');
    try {
      const res = await targetAgent.compactNow();
      if (statusEl) {
        const stats = targetAgent._backendStats?.context || cm.getStats();
        statusEl.textContent = res.queued ? t('ui.compaction.queued') : res.skipped
          ? t('js.14contextsettings.4f812d58', { p0: res.message, p1: stats.usageWithReserve ?? stats.usage })
          : t('js.14contextsettings.699cfb42', { p0: res.message, p1: stats.usageWithReserve ?? stats.usage });
      }
    } catch (err) {
      if (statusEl) statusEl.textContent = t('js.14contextsettings.43fd39ce') + (err.message || err);
    } finally {
      btn.disabled = false;
    }
  });
  loadContextCompactionSettings();
  document.getElementById('setting-reasoning-summary')?.addEventListener('change', (event) => saveSettings({ llm: { requestReasoningSummary: event.target.checked } }));
  document.getElementById('setting-reasoning-preserve')?.addEventListener('change', (event) => saveSettings({ llm: { preserveEncryptedReasoning: event.target.checked } }));
