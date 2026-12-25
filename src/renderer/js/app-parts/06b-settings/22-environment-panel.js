  // ---- 环境检测面板（Python / Node+npm 或 Bun 任选其一 / Git）----
  const { buildEnvironmentRows, buildInstallPrompt, RUNTIME_CHOICES, KIND_DESCRIPTIONS } = window.EnvironmentPanel;

  function renderEnvironmentPanel(result) {
    const list = document.getElementById('env-detect-list');
    const actions = document.getElementById('env-detect-actions');
    const status = document.getElementById('env-detect-status');
    if (!list) return;
    if (!result || !result.ok) {
      if (status) status.textContent = t('js.22environmentpanel.c5b963c7') + ((result && result.error) || t('ui.tui.unknownError'));
      list.innerHTML = '';
      if (actions) actions.innerHTML = '';
      return;
    }
    const platformLabel = ({ win32: 'Windows', darwin: 'macOS', linux: 'Linux' })[result.platform] || (result.platform || '');
    if (status) status.textContent = t('js.22environmentpanel.b36927f4', { p0: platformLabel ? `（${platformLabel}）` : '' });
    const rows = buildEnvironmentRows(result.results || {});
    const missing = rows.filter(r => !r.found && !r.optional).map(r => r.kind);
    list.innerHTML = rows.map(row => {
      const badgeTitle = escapeHtml(row.fullText || row.text || t('panel.environment.installed'));
      const badge = row.found
        ? `<span class="env-badge ok" title="${badgeTitle}"><i class="fa-solid fa-circle-check"></i><span class="env-badge-text">${escapeHtml(row.text || t('panel.environment.installed'))}</span></span>`
        : `<span class="env-badge missing"><i class="fa-solid fa-triangle-exclamation"></i><span class="env-badge-text">${row.optional ? t('v3.bridge.ca168139') : t('v3.bridge.6b23a287')}</span></span>`;
      const pathLine = (row.found && row.path) ? `<div class="env-path" title="${escapeHtml(row.path)}">${escapeHtml(row.path)}</div>` : '';
      const disabled = isRemoteMode ? t('js.22environmentpanel.46d0470e') : '';
      let installBtns = '';
      if (!row.found) {
        if (row.kind === 'lean4') {
          installBtns = `<button class="btn-secondary btn-sm env-lean4-goto-resources">${t('v3.bridge.ae132e79')}</button>`;
        } else if (Array.isArray(row.choices)) {
          installBtns = `<div class="env-actions">${row.choices.map(c => `<button class="btn-primary btn-sm env-install-btn" data-install="${c}" ${disabled}>${t('v3.bridge.087db63a')} ${escapeHtml(RUNTIME_CHOICES[c].label)}</button>`).join('')}</div>`;
        } else {
          installBtns = `<button class="btn-primary btn-sm env-install-btn" data-install="${row.kind}" ${disabled}>${t('js.22environmentpanel.c0fec6a7')} Agent ${t('v3.bridge.087db63a')}</button>`;
        }
      }
      return `
        <div class="env-detect-row">
          <div class="env-icon"><i class="${row.icon}"></i></div>
          <div class="env-main">
            <div class="env-name">${row.label}<span class="env-hint">${escapeHtml(row.hint)}</span></div>
            ${pathLine}
          </div>
          ${badge}
          ${installBtns}
        </div>`;
    }).join('');
    if (actions) {
      actions.innerHTML = (missing.length && !isRemoteMode)
        ? `<button class="btn-primary btn-sm" id="btn-env-install-all"><i class="fa-solid fa-wrench"></i> ${t('js.22environmentpanel.90798fa8')} Agent ${t('js.22environmentpanel.10dcb5b7')}${missing.length}）</button>`
        : '';
      const allBtn = document.getElementById('btn-env-install-all');
      if (allBtn) allBtn.addEventListener('click', () => askAgentInstallMissing(missing));
    }
    list.querySelectorAll('.env-install-btn').forEach(btn => {
      btn.addEventListener('click', () => askAgentToInstall(btn.dataset.install));
    });
    list.querySelectorAll('.env-lean4-goto-resources').forEach(btn => {
      btn.addEventListener('click', () => {
        if (typeof window.openSettingsTab === 'function') window.openSettingsTab('resources');
        else if (typeof window.activateSettingsTab === 'function') window.activateSettingsTab('resources');
      });
    });
  }

  async function openChatSessionAndSend(prompt) {
    if (typeof createNewSession !== 'function') throw new Error(t('js.05sessionevents.544a1c98'));
    await createNewSession('chat');
    // 等待会话激活完成（跨模式切换是异步的）
    await new Promise(r => setTimeout(r, 80));
    // 确保导航到聊天页（用户可能停留在设置页，而当前模式已是 chat）
    document.querySelector('.nav-item[data-page="chat"]')?.click();
    const sm = window.__sessionManager;
    const session = sm ? sm.getActive('chat') : null;
    const ag = (session && session.agent) || agent;
    if (!ag) throw new Error(t('js.22environmentpanel.dec5fb35'));
    if (typeof addMessageToChat === 'function') addMessageToChat('user', prompt);
    if (typeof addThinkingIndicator === 'function') addThinkingIndicator();
    try {
      await ag.sendMessage(prompt, []);
    } finally {
      if (typeof removeThinkingIndicator === 'function') removeThinkingIndicator();
    }
  }

  async function askAgentToInstall(kind) {
    if (!KIND_DESCRIPTIONS[kind]) return;
    const btn = document.querySelector(`.env-install-btn[data-install="${kind}"]`);
    const original = btn ? btn.textContent : '';
    if (btn) { btn.disabled = true; btn.textContent = t('js.22environmentpanel.69b4e733'); }
    try {
      await openChatSessionAndSend(buildInstallPrompt([kind]));
    } catch (e) {
      console.error(t('js.22environmentpanel.22f6a56f'), e);
      if (btn) { btn.disabled = false; btn.textContent = original || t('v3.bridge.3c769205'); }
    }
  }

  async function askAgentInstallMissing(kinds) {
    if (!kinds || !kinds.length) return;
    const btn = document.getElementById('btn-env-install-all');
    if (btn) { btn.disabled = true; btn.textContent = t('js.22environmentpanel.69b4e733'); }
    try {
      await openChatSessionAndSend(buildInstallPrompt(kinds));
    } catch (e) {
      console.error(t('js.22environmentpanel.22f6a56f'), e);
      if (btn) { btn.disabled = false; btn.textContent = t('js.22environmentpanel.fd521ba9', { p0: kinds.length }); }
    }
  }

  async function refreshEnvironmentPanel() {
    const status = document.getElementById('env-detect-status');
    if (status) status.textContent = t('v3.ui.f2f55d74');
    const list = document.getElementById('env-detect-list');
    if (list) list.innerHTML = t('js.22environmentpanel.e61eb521');
    try {
      const result = await window.api.detectEnvironment();
      renderEnvironmentPanel(result);
    } catch (e) {
      renderEnvironmentPanel({ ok: false, error: e && e.message ? e.message : String(e) });
    }
  }

  document.getElementById('btn-env-refresh')?.addEventListener('click', refreshEnvironmentPanel);
