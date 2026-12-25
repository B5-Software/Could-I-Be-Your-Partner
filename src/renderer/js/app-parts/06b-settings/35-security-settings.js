  const approvalDefault = document.getElementById('setting-approval-default');
  const approvalReviewer = document.getElementById('setting-approval-reviewer');
  const approvalChoices = approvalDefault.parentElement.querySelector('.approval-choices');
  const approvalRows = [...approvalChoices.querySelectorAll('[data-policy]')];

  function loadApprovalSettings(settings) {
    const value = ApprovalPolicy.effective(settings);
    approvalDefault.value = value;
    approvalReviewer.value = ApprovalPolicy.reviewer(settings);
    for (const row of approvalRows) {
      const selected = row.dataset.policy === value;
      row.setAttribute('aria-checked', String(selected));
      row.tabIndex = selected ? 0 : -1;
    }
    approvalDefault.hidden = true;
    approvalChoices.hidden = false;
    document.getElementById('approval-reviewer-disabled').hidden =
      approvalReviewer.value !== 'system-one' || !!settings.decision?.enabled;
  }

  async function saveApprovalOption(key, value) {
    const before = await readSettings();
    try {
      if (key === 'defaultPolicy' && value === 'full' && ApprovalPolicy.effective(before) !== value &&
          !await window.api.confirmSensitive(t('ui.approval.confirmDefault'))) return;
      await saveSettings({ approval: { [key]: value } });
    } finally {
      loadApprovalSettings(await readSettings());
      window.CibypFrontendShell?.refresh();
    }
  }
  for (const [index, row] of approvalRows.entries()) {
    row.addEventListener('click', () => saveApprovalOption('defaultPolicy', row.dataset.policy));
    row.addEventListener('keydown', e => {
      const delta = { ArrowUp: -1, ArrowLeft: -1, ArrowDown: 1, ArrowRight: 1 }[e.key];
      if (!delta) return;
      e.preventDefault();
      const next = approvalRows[(index + delta + approvalRows.length) % approvalRows.length];
      next.focus();
      next.click();
    });
  }
  approvalDefault.addEventListener('change', () => saveApprovalOption('defaultPolicy', approvalDefault.value));
  approvalReviewer.addEventListener('change', () => saveApprovalOption('reviewer', approvalReviewer.value));

  // 隐私信息保护：总开关与过滤触发器
  function updatePrivacyTriggerState(enabled) {
    const item = document.getElementById('privacy-trigger-item');
    if (item) {
      item.querySelectorAll('input').forEach(inp => { inp.disabled = !enabled; });
      item.style.opacity = enabled ? '' : '0.5';
    }
    const catItem = document.getElementById('privacy-categories-item');
    if (catItem) {
      catItem.querySelectorAll('input').forEach(inp => { inp.disabled = !enabled; });
      catItem.style.opacity = enabled ? '' : '0.5';
    }
  }

  async function savePrivacySettings() {
    const s = await readSettings();
    const categories = {};
    document.querySelectorAll('#privacy-categories-item input[data-cat]').forEach(inp => {
      categories[inp.dataset.cat] = inp.checked;
    });
    s.privacyProtection = {
      enabled: document.getElementById('setting-privacy-enabled').checked,
      filterResults: document.getElementById('setting-privacy-filter-results').checked,
      filterArgs: document.getElementById('setting-privacy-filter-args').checked,
      filterTerminal: document.getElementById('setting-privacy-filter-terminal').checked,
      filterAttachments: document.getElementById('setting-privacy-filter-attachments').checked,
      categories
    };
    await saveSettings(s);
  }

  document.getElementById('setting-privacy-enabled').addEventListener('change', (e) => {
    updatePrivacyTriggerState(e.target.checked);
    savePrivacySettings();
  });
  ['setting-privacy-filter-results', 'setting-privacy-filter-args', 'setting-privacy-filter-terminal'].forEach(id => {
    document.getElementById(id).addEventListener('change', () => savePrivacySettings());
  });

  // 后台托盘：关闭窗口行为
  document.getElementById('setting-close-to-tray')?.addEventListener('change', async (e) => {
    const mode = e.target.value;
    if (!['ask', 'always', 'never'].includes(mode)) return;
    try {
      const r = await window.api.traySetCloseToTray(mode);
      if (r && r.ok) {
        try { agent.settings = r.settings; } catch {}
      }
    } catch (err) {
      console.error('[Tray] set closeToTray failed:', err);
    }
  });

  // 后台托盘：测试隐藏按钮
  document.getElementById('btn-tray-test-hide')?.addEventListener('click', () => {
    try { window.api.trayHideToTray(); } catch (err) {
      console.error('[Tray] test hide failed:', err);
    }
  });

  // Usage reset button
  document.getElementById('btn-reset-usage')?.addEventListener('click', async () => {
    const confirmed = await window.api.confirmSensitive(t('js.35securitysettings.a3d1b652'));
    if (!confirmed) return;

    const s = await readSettings();
    s.llm.dailyTokensUsed = 0;
    s.llm.dailyTokenDate = '';
    s.imageGen.dailyImagesUsed = 0;
    s.imageGen.dailyImageDate = '';
    await saveSettings(s);

    // Refresh display
    document.getElementById('setting-llm-usage').textContent = t('html.index.1058d261');
    document.getElementById('setting-img-usage').textContent = t('html.index.1058d261');
    window.showToast(t('js.35securitysettings.1118b6df'), 'success');
    await refreshBudgetStatus();
  });
