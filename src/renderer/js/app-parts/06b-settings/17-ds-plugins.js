  // ---- DeepSeek 插件：工具注册 + 管理页 ----
  async function refreshDsPluginTools() {
    if (typeof window.api.dsListPluginTools !== 'function') return;
    try {
      const res = await window.api.dsListPluginTools();
      if (!res || !res.ok) return;
      clearDsPluginTools();
      for (const p of res.plugins || []) {
        const tools = (p.tools || []).map(t => ({
          name: t.name,
          description: t.description,
          icon: 'fa-puzzle-piece',
          compatTier: t.compatTier || 'native'
        }));
        const schemas = {};
        for (const t of p.tools || []) schemas[t.name] = t.schema || { type: 'object', properties: {} };
        registerDsPluginTools(p.id, p.name, tools, schemas);
      }
      // 工具集变化：同步提示词（会话冻结纪律——下个会话生效；这里只更新定义与页面）
      agent.contextManager?.setSystemPrompt(agent.getSystemPrompt());
      if (document.getElementById('page-tools')?.classList.contains('active')) loadToolsPage();
    } catch (e) {
      console.error(t('js.17dsplugins.714c0213'), e);
    }
  }
  async function renderPluginsList() {
    const listEl = document.getElementById('plugins-list');
    if (!listEl || typeof window.api.dsListPlugins !== 'function') return;
    const res = await window.api.dsListPlugins();
    const plugins = (res && res.ok && Array.isArray(res.plugins)) ? res.plugins : [];
    if (plugins.length === 0) {
      listEl.innerHTML = t('js.17dsplugins.b13422c6');
      return;
    }
    listEl.innerHTML = plugins.map(p => {
      const tier = p.compatTier || 'native';
      const issues = (p.compatIssues || []).slice(0, 2).map(i => `<div style="color:var(--error-color,#d04848);font-size:11px">⚠ ${escapeHtml(i)}</div>`).join('');
      const srcLabel = p.source?.type === 'local' ? t('js.17dsplugins.e8666c37') : p.source?.type === 'npm' ? 'npm' : p.source?.type === 'github' ? 'GitHub' : 'tgz';
      return `
        <div class="plugin-card" data-plugin-id="${escapeHtml(p.id)}">
          <div class="plugin-card-main">
            <div class="plugin-card-name">
              <i class="fa-solid fa-puzzle-piece" style="color:var(--accent)"></i>
              ${escapeHtml(p.name)} <span style="font-size:11px;color:var(--text-tertiary)">v${escapeHtml(p.version)}</span>
              <span class="ds-compat-badge ${tier}">${tier}</span>
            </div>
            <div class="plugin-card-desc">${escapeHtml(p.description || '')}</div>
            <div style="font-size:11px;color:var(--text-tertiary);margin-top:3px">${srcLabel} · ${p.toolCount} ${t('js.01toolspage.2a84b2cc')}</div>
            ${issues}
          </div>
          <div class="plugin-card-actions">
            <div class="toggle-switch"><input type="checkbox" ${p.enabled ? 'checked' : ''} data-plugin-toggle="${escapeHtml(p.id)}"><span class="toggle-slider"></span></div>
            <button class="btn-secondary btn-sm" data-plugin-config="${escapeHtml(p.id)}">${t('js.17dsplugins.d7d7ce79')}</button>
            <button class="btn-secondary btn-sm" data-plugin-update="${escapeHtml(p.id)}" title="${t('ui.settings.tabs.updates')}"><i class="fa-solid fa-rotate"></i></button>
            <button class="btn-secondary btn-sm" data-plugin-uninstall="${escapeHtml(p.id)}"><i class="fa-solid fa-trash-can"></i></button>
          </div>
        </div>`;
    }).join('');
    listEl.querySelectorAll('input[data-plugin-toggle]').forEach(cb => {
      cb.addEventListener('change', async () => {
        const r = await window.api.dsSetPluginEnabled(cb.dataset.pluginToggle, cb.checked);
        if (!r.ok) { cb.checked = !cb.checked; window.showToast?.(r.error, 'error', 3000); return; }
        window.showToast?.(`${t('js.17dsplugins.d6157230')}${cb.checked ? t('v3.bridge.d4e9ca3d') : t('js.17dsplugins.be70be5a')}${t('js.17dsplugins.8062ab35')}`, 'success', 2500);
        await renderPluginsList();
        await refreshDsPluginTools();
      });
    });
    listEl.querySelectorAll('[data-plugin-uninstall]').forEach(btn => {
      btn.addEventListener('click', async () => {
        const ok = await window.confirmDialog(t('js.17dsplugins.6faec6d6'), t('js.17dsplugins.af91141a'));
        if (!ok) return;
        const r = await window.api.dsUninstallPlugin(btn.dataset.pluginUninstall);
        if (!r.ok) { window.showToast?.(r.error, 'error', 3000); return; }
        await renderPluginsList();
        await refreshDsPluginTools();
      });
    });
    listEl.querySelectorAll('[data-plugin-config]').forEach(btn => {
      btn.addEventListener('click', () => {
        const plugin = plugins.find(p => p.id === btn.dataset.pluginConfig);
        if (!plugin) return;
        openPluginConfigModal(plugin);
      });
    });
    listEl.querySelectorAll('[data-plugin-update]').forEach(btn => {
      btn.addEventListener('click', async () => {
        const plugin = plugins.find(p => p.id === btn.dataset.pluginUpdate);
        if (!plugin) return;
        const isLocal = plugin.source?.type === 'local';
        let ref = null;
        if (isLocal) {
          // 本地安装：更新需选择一个新目录（或原来的目录）
          const pick = await window.api.openFileDialog({ directory: true, title: t('js.17dsplugins.f6a3403b', { p0: plugin.name }) });
          if (!pick || !pick.ok || !Array.isArray(pick.paths) || !pick.paths.length) return;
          ref = pick.paths[0];
        }
        const confirmText = isLocal
          ? t('js.17dsplugins.8b0bb6f3', { p0: plugin.name })
          : `${t('js.17dsplugins.e768c8fe')}${plugin.name}${t('js.17dsplugins.8962c439')}${(plugin.source?.type || t('tui.quant.source')).toUpperCase()}${t('js.17dsplugins.ec1a6cfe')}`;
        if (!await window.confirmDialog(confirmText, t('js.17dsplugins.42afb389'))) return;

        const statusEl = document.getElementById('plugin-install-status');
        if (statusEl) statusEl.textContent = t('js.17dsplugins.44c78ce6', { p0: plugin.name });
        let offProgress = null;
        if (typeof window.api.onPluginsInstallProgress === 'function') {
          offProgress = window.api.onPluginsInstallProgress((p) => {
            if (!statusEl || !p) return;
            statusEl.textContent = t('js.17dsplugins.fb22812c', { p0: String(p.line || p.stage || '').slice(-140) });
          });
        }
        let r;
        try {
          r = await window.api.dsUpdatePlugin(plugin.id, ref);
        } catch (e) {
          r = { ok: false, error: e.message };
        } finally {
          if (typeof offProgress === 'function') { try { offProgress(); } catch { /* ignore */ } }
        }
        if (statusEl) {
          statusEl.textContent = (r && r.ok)
            ? t('js.17dsplugins.58eceac3', { p0: (r.plugin && r.plugin.name) || plugin.name, p1: (r.plugin && r.plugin.version) || '' })
            : `❌ ${(r && r.error) || t('v3.bridge.8f8818f0')}`;
        }
        await renderPluginsList();
        await refreshDsPluginTools();
      });
    });
  }
