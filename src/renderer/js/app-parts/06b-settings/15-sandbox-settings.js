  // ---- 沙箱设置 + 后端自检 ----
  async function loadSandboxSettings(probeStatus = false) {
    const s = await readSettings();
    const sb = s.sandbox || {};
    const setSel = (id, v) => { const el = document.getElementById(id); if (el) el.value = v ?? ''; };
    setSel('setting-sandbox-default', sb.defaultMode || 'danger-full-access');
    setSel('setting-sandbox-chat', sb.modeOverrides?.chat || '');
    setSel('setting-sandbox-code', sb.modeOverrides?.code || '');
    setSel('setting-sandbox-babe', sb.modeOverrides?.babe || '');
    const approvalEl = document.getElementById('setting-sandbox-approval');
    if (approvalEl) approvalEl.checked = sb.requireApproval !== false;
    if (probeStatus) refreshSandboxStatus();
  }
  async function refreshSandboxStatus() {
    const el = document.getElementById('sandbox-backend-status');
    if (!el || typeof window.api.sandboxGetStatus !== 'function') return;
    try {
      const st = await window.api.sandboxGetStatus();
      if (st.backendAvailable) {
        el.textContent = `✅ ${st.detail}（enforcement: ${st.enforcement}）`;
        el.style.color = 'var(--text-secondary)';
      } else {
        el.textContent = t('js.15sandboxsettings.ec3d2cc6', { p0: st.detail });
        el.style.color = 'var(--warning, #b7791f)';
      }
    } catch (e) {
      el.textContent = t('js.15sandboxsettings.152af7db') + (e.message || e);
    }
  }
  async function updateSandboxSettings(patch, toast) {
    const s = await readSettings();
    if (!s.sandbox || typeof s.sandbox !== 'object') s.sandbox = {};
    if (patch.modeOverrides !== undefined) {
      if (!s.sandbox.modeOverrides || typeof s.sandbox.modeOverrides !== 'object') s.sandbox.modeOverrides = {};
      Object.assign(s.sandbox.modeOverrides, patch.modeOverrides);
      delete patch.modeOverrides;
    }
    Object.assign(s.sandbox, patch);
    await saveSettings(s);
    // 同步到各 agent 实例
    for (const a of [agent, codeAgent, babeAgent]) {
      if (a && a.settings) a.settings.sandbox = s.sandbox;
    }
    if (toast) window.showToast?.(toast, 'success', 2000);
  }
  document.getElementById('setting-sandbox-default')?.addEventListener('change', async (e) => {
    await updateSandboxSettings({ defaultMode: e.target.value }, t('js.15sandboxsettings.96ec4f99'));
  });
  document.getElementById('setting-sandbox-chat')?.addEventListener('change', async (e) => {
    await updateSandboxSettings({ modeOverrides: { chat: e.target.value || null } });
  });
  document.getElementById('setting-sandbox-code')?.addEventListener('change', async (e) => {
    await updateSandboxSettings({ modeOverrides: { code: e.target.value || null } });
  });
  document.getElementById('setting-sandbox-babe')?.addEventListener('change', async (e) => {
    await updateSandboxSettings({ modeOverrides: { babe: e.target.value || null } });
  });
  document.getElementById('setting-sandbox-approval')?.addEventListener('change', async (e) => {
    await updateSandboxSettings({ requireApproval: !!e.target.checked });
  });
  document.getElementById('btn-sandbox-probe')?.addEventListener('click', async () => {
    const el = document.getElementById('sandbox-backend-status');
    if (el) el.textContent = t('js.15sandboxsettings.f9953285');
    try {
      const r = await window.api.sandboxProbe();
      if (r.ok) {
        if (el) el.textContent = r.readOnlyWriteDenied
          ? t('js.15sandboxsettings.2fa73dc7', { p0: r.backend, p1: r.enforcement })
          : t('js.15sandboxsettings.a61fda83', { p0: r.backend });
      } else {
        if (el) el.textContent = `${t('js.15sandboxsettings.4e3c4a88')}${r.error || r.detail || t('ui.tui.unknownError')}`;
      }
    } catch (e) {
      if (el) el.textContent = t('js.15sandboxsettings.c1b5948a') + (e.message || e);
    }
  });
  loadSandboxSettings(false);
  window.addEventListener('cibyp:page-changed', (ev) => {
    if (ev?.detail?.page === 'settings') refreshSandboxStatus();
  });
