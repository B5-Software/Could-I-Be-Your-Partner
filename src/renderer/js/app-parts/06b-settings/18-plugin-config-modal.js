  // ---- 插件配置模态框（替代 renderer 不支持的 window.prompt）----
  let pluginConfigTarget = null;
  function openPluginConfigModal(plugin) {
    pluginConfigTarget = plugin;
    const title = document.getElementById('plugin-config-title');
    const ta = document.getElementById('plugin-config-textarea');
    const err = document.getElementById('plugin-config-error');
    if (title) title.textContent = t('js.18pluginconfigmodal.0e5a87fc', { p0: plugin.name });
    if (ta) ta.value = JSON.stringify(plugin.config || {}, null, 2);
    if (err) err.style.display = 'none';
    document.getElementById('plugin-config-modal')?.classList.remove('hidden');
  }
  function closePluginConfigModal() {
    fadeOutHide(document.getElementById('plugin-config-modal'));
    pluginConfigTarget = null;
  }
  document.getElementById('btn-close-plugin-config')?.addEventListener('click', closePluginConfigModal);
  document.getElementById('btn-cancel-plugin-config')?.addEventListener('click', closePluginConfigModal);
  document.getElementById('btn-save-plugin-config')?.addEventListener('click', async () => {
    const plugin = pluginConfigTarget;
    const ta = document.getElementById('plugin-config-textarea');
    const err = document.getElementById('plugin-config-error');
    if (!plugin || !ta) return;
    let patch;
    try {
      patch = JSON.parse(ta.value || '{}');
      if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new Error(t('js.18pluginconfigmodal.498679ba'));
    } catch (e) {
      if (err) { err.textContent = t('js.18pluginconfigmodal.c71afa9c') + e.message; err.style.display = ''; }
      return;
    }
    const r = await window.api.dsSetPluginConfig(plugin.id, patch);
    if (!r.ok) {
      if (err) { err.textContent = r.error || t('ui.mcp.saveFailed'); err.style.display = ''; }
      return;
    }
    closePluginConfigModal();
    window.showToast?.(t('js.18pluginconfigmodal.5ae8adf5', { p0: plugin.name }), 'success', 2500);
    await renderPluginsList();
    await refreshDsPluginTools();
  });
