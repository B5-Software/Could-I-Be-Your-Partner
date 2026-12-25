  // ---- 自动化触发设置（HTTP 信号服务器，fail-closed + Token 列表权限） ----
  let autoCfg = { enabled: false, allowNoToken: false, serverPort: 8765, tokens: [] };
  let autoTasks = [];
  async function loadAutomationSettings() {
    const s = await readSettings();
    autoCfg = s.automation || autoCfg;
    const enabledEl = document.getElementById('setting-automation-enabled');
    const noTokenEl = document.getElementById('setting-automation-allow-notoken');
    const portEl = document.getElementById('setting-automation-port');
    if (enabledEl) enabledEl.checked = autoCfg.enabled === true;
    if (noTokenEl) noTokenEl.checked = autoCfg.allowNoToken === true;
    if (portEl) portEl.value = autoCfg.serverPort || 8765;
    renderAutomationTokens();
    refreshAutomationServerStatus();
  }
  async function refreshAutomationTasks() {
    try {
      const res = await window.api.automationList();
      autoTasks = (res && res.ok && res.tasks) || [];
    } catch { autoTasks = []; }
    renderAutomationTokens();
  }
  async function saveAutomationCfg(cfgPatch, toast) {
    const r = await window.api.automationUpdateSettings(cfgPatch);
    if (!r || !r.ok) {
      window.showToast?.(r?.error || window.t('ui.mcp.saveFailed'), 'error', 2500);
      return null;
    }
    autoCfg = r.settings;
    renderAutomationTokens();
    if (toast) window.showToast?.(toast, 'success', 2000);
    refreshAutomationServerStatus();
    return r;
  }
  function fmtExpiry(ms) {
    if (!ms || ms <= 0) return '';
    const d = new Date(ms);
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
  }
  function renderAutomationTokens() {
    const listEl = document.getElementById('automation-tokens-list');
    if (!listEl) return;
    const tokens = autoCfg.tokens || [];
    listEl.innerHTML = '';
    if (tokens.length === 0) {
      listEl.innerHTML = window.t('js.16automationsettings.a88adeed');
    }
    tokens.forEach(t => {
      const row = document.createElement('div');
      row.className = 'automation-token-row';
      row.style.cssText = 'border:1px solid var(--border-color, rgba(128,128,128,.25));border-radius:8px;padding:8px 10px;display:flex;flex-direction:column;gap:6px';
      row.innerHTML = `
        <div style="display:flex;gap:8px;align-items:center">
          <input type="text" data-field="name" value="${escapeHtml(t.name || '')}" placeholder="${window.t('ui.entropy.name')}" style="width:120px">
          <input type="text" data-field="value" readonly value="${escapeHtml(t.value || '')}" style="flex:1;font-family:monospace;font-size:12px">
          <button class="btn-secondary btn-sm" data-act="copy" title="${window.t('panel.wizard.copy')}"><i class="fa-solid fa-copy"></i></button>
          <button class="btn-secondary btn-sm" data-act="roll" title="${window.t('js.16automationsettings.d0c0aabc')}"><i class="fa-solid fa-rotate"></i></button>
          <button class="btn-secondary btn-sm" data-act="del" title="${window.t('ui.mcp.remove')}" style="color:#c0392b"><i class="fa-solid fa-trash"></i></button>
        </div>
        <div style="display:flex;gap:12px;flex-wrap:wrap;align-items:center;font-size:12px">
          <label class="checkbox-label" style="flex-shrink:0">
            <input type="checkbox" data-field="allowParams" ${t.allowParams === false ? '' : 'checked'}> ${window.t('js.16automationsettings.98545c99')}
          </label>
          <label style="display:inline-flex;align-items:center;gap:4px;color:var(--text-secondary);white-space:nowrap;flex-shrink:0">
            ${window.t('panel.walletPortfolio.portfolioHours')}
            <input type="datetime-local" data-field="expiresAt" value="${escapeHtml(fmtExpiry(t.expiresAt))}" style="width:auto">
            <button class="btn-secondary btn-sm" data-act="clear-expiry" title="${window.t('js.16automationsettings.2a36fb92')}" style="display:${t.expiresAt ? '' : 'none'}">${window.t('v3.ui.7b15e5e8')}</button>
          </label>
          <label style="display:inline-flex;align-items:center;gap:4px;color:var(--text-secondary);white-space:nowrap;flex-shrink:0">
            ${window.t('js.16automationsettings.86f947e1')}
            <select data-field="scope">
              <option value="all" ${t.scope === 'all' ? 'selected' : ''}>${window.t('js.16automationsettings.e12f5f8e')}</option>
              <option value="selected" ${Array.isArray(t.scope) ? 'selected' : ''}>${window.t('js.16automationsettings.4f65d558')}</option>
            </select>
          </label>
          ${expiredHint(t)}
        </div>
        <div data-role="scope-detail" style="display:${Array.isArray(t.scope) ? 'flex' : 'none'};padding-left:16px;flex-wrap:wrap;gap:8px">
          ${renderScopeTasks(t)}
        </div>`;
      listEl.appendChild(row);
      row.querySelector('[data-field="name"]').addEventListener('change', (e) => {
        updateToken(t.id, { name: e.target.value });
      });
      row.querySelector('[data-field="allowParams"]').addEventListener('change', (e) => {
        updateToken(t.id, { allowParams: e.target.checked });
      });
      row.querySelector('[data-field="expiresAt"]').addEventListener('change', (e) => {
        const v = e.target.value;
        updateToken(t.id, { expiresAt: v ? new Date(v).getTime() : 0 });
      });
      row.querySelector('[data-field="scope"]').addEventListener('change', (e) => {
        updateToken(t.id, { scope: e.target.value === 'all' ? 'all' : [] });
      });
      row.querySelector('[data-act="copy"]').addEventListener('click', () => {
        navigator.clipboard.writeText(t.value || '').then(
          () => window.showToast?.(window.t('js.16automationsettings.92b85ea1'), 'success', 1500),
          () => window.showToast?.(window.t('ui.chat.copyFailed'), 'error', 2000)
        );
      });
      row.querySelector('[data-act="roll"]').addEventListener('click', async () => {
        const r = await window.api.automationGenerateTokenValue();
        if (!r || !r.ok) return;
        await updateToken(t.id, { value: r.value });
        window.showToast?.(window.t('js.16automationsettings.34d9c594'), 'success', 2000);
      });
      row.querySelector('[data-act="del"]').addEventListener('click', async () => {
        const next = (autoCfg.tokens || []).filter(x => x.id !== t.id);
        await saveAutomationCfg({ tokens: next });
      });
      const clearExpiry = row.querySelector('[data-act="clear-expiry"]');
      if (clearExpiry) clearExpiry.addEventListener('click', async () => {
        await updateToken(t.id, { expiresAt: 0 });
      });
      row.querySelectorAll('[data-role="scope-task"]').forEach(cb => {
        cb.addEventListener('change', (e) => {
          const scope = Array.isArray(t.scope) ? t.scope.slice() : [];
          const id = e.target.value;
          const i = scope.indexOf(id);
          if (e.target.checked) { if (i < 0) scope.push(id); }
          else if (i >= 0) scope.splice(i, 1);
          updateToken(t.id, { scope });
        });
      });
    });
  }
  function expiredHint(t) {
    if (!t.expiresAt || t.expiresAt <= 0) return '';
    const expired = t.expiresAt < Date.now();
    return `<span style="color:${expired ? '#c0392b' : 'var(--text-tertiary)'}">${expired ? window.t('js.16automationsettings.500ca81c') : '（' + new Date(t.expiresAt).toLocaleString() + window.t('js.16automationsettings.5b53c44c')}</span>`;
  }
  function renderScopeTasks(t) {
    const sel = Array.isArray(t.scope) ? t.scope : [];
    if (autoTasks.length === 0) {
      return window.t('js.16automationsettings.289c3d08');
    }
    return autoTasks.map(task => {
      const checked = sel.includes(task.id);
      return `<label class="checkbox-label">
        <input type="checkbox" data-role="scope-task" value="${escapeHtml(task.id)}" ${checked ? 'checked' : ''}> ${escapeHtml(task.name || task.id)}
      </label>`;
    }).join('');
  }
  async function updateToken(id, patch) {
    const tokens = (autoCfg.tokens || []).map(t => t.id === id ? Object.assign({}, t, patch) : t);
    await saveAutomationCfg({ tokens });
  }
  async function refreshAutomationServerStatus() {
    const el = document.getElementById('automation-settings-server-status');
    if (!el) return;
    try {
      const res = await window.api.automationList();
      const srv = (res && res.server) || { running: false, state: 'off' };
      const tokenCount = autoCfg.tokens ? autoCfg.tokens.length : 0;
      if (srv.running && srv.insecure) {
        el.textContent = window.t('js.16automationsettings.dd7dcfde', { p0: srv.port || '?' });
        el.style.color = '#c0392b';
      } else if (srv.running) {
        el.textContent = window.t('js.16automationsettings.654acd68', { p0: srv.port || '?', p1: tokenCount });
        el.style.color = 'var(--text-secondary)';
      } else if (srv.state === 'disabled') {
        el.textContent = window.t('js.16automationsettings.1b7c31df');
        el.style.color = 'var(--text-tertiary)';
      } else if (srv.state === 'missing-token') {
        el.textContent = window.t('js.16automationsettings.c9bf1492');
        el.style.color = 'var(--warning, #b7791f)';
      } else {
        el.textContent = window.t('js.16automationsettings.33a6d1fa');
        el.style.color = 'var(--text-tertiary)';
      }
    } catch (e) {
      el.textContent = window.t('js.15sandboxsettings.152af7db') + (e.message || e);
    }
  }
  document.getElementById('setting-automation-enabled')?.addEventListener('change', async (e) => {
    const r = await saveAutomationCfg({ enabled: e.target.checked });
    if (!r) { e.target.checked = !e.target.checked; return; }
    window.showToast?.(e.target.checked ? window.t('js.16automationsettings.715e3166') : window.t('js.16automationsettings.c6d66b9d'), 'success', 2000);
  });
  document.getElementById('setting-automation-allow-notoken')?.addEventListener('change', async (e) => {
    const r = await saveAutomationCfg({ allowNoToken: e.target.checked });
    if (!r) { e.target.checked = !e.target.checked; return; }
    window.showToast?.(e.target.checked ? window.t('js.16automationsettings.22b647da') : window.t('js.16automationsettings.72f81ca2'), 'success', 2000);
  });
  document.getElementById('setting-automation-port')?.addEventListener('change', async (e) => {
    const v = Number(e.target.value);
    if (!Number.isInteger(v) || v < 1 || v > 65535) {
      e.target.value = autoCfg.serverPort || 8765;
      window.showToast?.(window.t('js.16automationsettings.6c5a6fee'), 'error', 2500);
      return;
    }
    const r = await saveAutomationCfg({ serverPort: v }, window.t('js.16automationsettings.d7d8af33'));
    if (r) e.target.value = r.settings.serverPort;
  });
  document.getElementById('btn-automation-add-token')?.addEventListener('click', async () => {
    const gen = await window.api.automationGenerateTokenValue();
    if (!gen || !gen.ok) { window.showToast?.(gen?.error || window.t('v3.bridge.64ba75d9'), 'error', 2500); return; }
    const tokens = (autoCfg.tokens || []).concat([{
      name: window.t('js.16automationsettings.1c9ed302'),
      value: gen.value,
      scope: 'all',
      allowParams: true,
      expiresAt: 0
    }]);
    const r = await saveAutomationCfg({ tokens }, window.t('js.16automationsettings.0428f995'));
    if (!r) window.showToast?.(window.t('js.16automationsettings.9d563ebb'), 'error', 2500);
  });
  loadAutomationSettings();
  refreshAutomationTasks();
