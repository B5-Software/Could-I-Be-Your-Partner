  // ---- 工具首次使用授权模态框（Playwright / Computer Use）----
  // 不同类别展示不同的风险说明
  const _TOOL_AUTH_META = {
    playwright: {
      title: t('js.23toolauthmodal.bf311d4b'),
      icon: 'fa-globe',
      warning: `<strong>AI ${t('js.23toolauthmodal.fa00e141')}Playwright）。</strong><br>${t('js.23toolauthmodal.ca25a472')} AI ${t('js.23toolauthmodal.ef24bc20')}`
        + `<ul><li>${t('js.23toolauthmodal.ad78ae2c')}</li>`
        + `<li>${t('js.23toolauthmodal.e29eb07f')}</li>`
        + `<li>${t('js.23toolauthmodal.1f74186b')}</li></ul>`
    },
    computerUse: {
      title: t('js.23toolauthmodal.64d2108a'),
      icon: 'fa-desktop',
      warning: `<strong>AI ${t('js.23toolauthmodal.f029c22f')}Computer Use Protocol）。</strong><br>${t('js.23toolauthmodal.98b89093')}`
        + `<ul><li>${t('js.23toolauthmodal.7180e424')}</li>`
        + `<li>${t('js.23toolauthmodal.a299e189')}</li>`
        + `<li>${t('js.23toolauthmodal.fc841a58')}</li></ul>`
        + `<strong>${t('js.23toolauthmodal.60cc84bd')}</strong>`
    }
  };

  /**
   * 显示"工具首次使用授权"模态框。
   * @param {string} toolName - 当前调用的工具名（用于显示）
   * @param {'playwright'|'computerUse'} category - 授权类别
   * @param {object} agentInstance - 当前模式的 agent 实例（用于回调 resolveToolAuth）
   */
  function showToolAuthModal(toolName, category, agentInstance) {
    if (!toolAuthModal) return;
    _toolAuthAgent = agentInstance || null;
    const meta = _TOOL_AUTH_META[category] || {
      title: t('html.index.8d2d1a89'),
      icon: 'fa-shield-halved',
      warning: `<strong>AI ${t('js.23toolauthmodal.26abd897')} ${toolName}。</strong><br>${t('js.23toolauthmodal.16974bb3')}`
    };
    if (toolAuthTitleEl) toolAuthTitleEl.textContent = meta.title;
    if (toolAuthIconEl) toolAuthIconEl.className = `fa-solid ${meta.icon}`;
    if (toolAuthWarningEl) toolAuthWarningEl.innerHTML = meta.warning;
    const toolDef = TOOL_DEFINITIONS.find(t => t.name === toolName);
    const dispName = toolDef?.desc || toolName;
    if (toolAuthToolEl) {
      toolAuthToolEl.innerHTML = `${t('js.23toolauthmodal.162bc5ec')}<code>${escapeHtmlSimple(toolName)}</code> — ${escapeHtmlSimple(dispName)}`;
    }
    toolAuthModal.classList.remove('hidden');
    if (category === 'computerUse' && toolAuthWarningEl && window.api.computerPermissions) {
      const helper = document.createElement('div');
      helper.className = 'computer-auth-helper'; helper.setAttribute('role', 'status');
      toolAuthWarningEl.appendChild(helper);
      const owner = _toolAuthAgent;
      const refresh = async () => {
        const state = await window.api.computerPermissions();
        if (_toolAuthAgent !== owner || !helper.isConnected) return;
        helper.innerHTML = `<p>${t('js.23toolauthmodal.fa4708bd')}${state.location === 'vm' ? t('ui.frontend.vm') : t('ui.frontend.host')} · ${state.ready ? t('js.23toolauthmodal.55d5aca5') : t('js.23toolauthmodal.9ce2db29')}</p>
          ${state.guidance ? `<p>${escapeHtmlSimple(state.guidance)}</p>` : ''}
          ${state.location === 'host' && state.platform === 'darwin' ? t('js.23toolauthmodal.9d8717bf') : ''}`;
        helper.querySelector('[data-recheck]')?.addEventListener('click', () => refresh().catch(() => {}));
        helper.querySelectorAll('[data-grant]').forEach(button => button.addEventListener('click', async () => {
          button.disabled = true;
          try {
            const result = await window.api.computerRequestPermission(button.dataset.grant);
            if (result.alreadyRequested) await window.api.computerOpenPermissionSettings(button.dataset.grant);
            await refresh();
          } catch (error) { helper.textContent = error.message; }
        }));
        WebUIMirror.pushDomEvent({ type: 'dom_replace', container: '#' + toolAuthWarningEl.id, html: toolAuthWarningEl.innerHTML });
      };
      refresh().catch(error => { if (helper.isConnected) helper.textContent = error.message; });
    }
    WebUIMirror.pushDomEvent({ type: 'dom_update', selector: '#tool-auth-modal', attr: 'class', value: toolAuthModal.className });
    // 系统通知
    sendAppNotification('approval', t('v3.ui.e8b69c47'), t('js.23toolauthmodal.8b03ae3e', { p0: dispName }));
  }

  function _closeToolAuthModal() {
    if (!toolAuthModal) return;
    fadeOutHide(toolAuthModal, () => {
      WebUIMirror.pushDomEvent({ type: 'dom_update', selector: '#tool-auth-modal', attr: 'class', value: toolAuthModal.className });
    });
  }

  function _resolveToolAuth(decision) {
    _closeToolAuthModal();
    const a = _toolAuthAgent;
    _toolAuthAgent = null;
    try {
      if (a && typeof a.resolveToolAuth === 'function') a.resolveToolAuth(decision);
    } catch (e) { /* ignore */ }
    // 授权决策完成后，异步刷新工具页"授权状态列表"
    // agent 在 'allow-always' 时会异步写入 settings.toolAuthGranted，等其完成再刷新
    if (decision === 'allow-always' || decision === 'allow-once' || decision === 'deny') {
      setTimeout(() => {
        try { renderToolAuthList(); } catch {}
      }, 300);
    }
  }

  const _btnToolAuthDeny = document.getElementById('btn-tool-auth-deny');
  const _btnToolAuthOnce = document.getElementById('btn-tool-auth-once');
  const _btnToolAuthAlways = document.getElementById('btn-tool-auth-always');
  const _btnCloseToolAuth = document.getElementById('btn-close-tool-auth');
  if (_btnToolAuthDeny) _btnToolAuthDeny.addEventListener('click', () => _resolveToolAuth('deny'));
  if (_btnToolAuthOnce) _btnToolAuthOnce.addEventListener('click', () => _resolveToolAuth('allow-once'));
  if (_btnToolAuthAlways) _btnToolAuthAlways.addEventListener('click', () => _resolveToolAuth('allow-always'));
  if (_btnCloseToolAuth) _btnCloseToolAuth.addEventListener('click', () => _resolveToolAuth('deny'));
