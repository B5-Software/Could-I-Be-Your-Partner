  // ---- 更新检查（GitHub Releases）----
  let updatePanelState = { phase: 'idle' };
  let knownUpdate = null;
  function updateRestartMessage(state) {
    if (!state.restartIssue) return state.error;
    const key = 'panel.updateRestart.' + state.restartIssue;
    const msg = t(key);
    return msg !== key ? msg : state.error;
  }
  const updDownloadEl = document.getElementById('setting-updates-download');
  updDownloadEl?.addEventListener('change', async () => {
    try { await window.api.updatesSave({ autoDownload: updDownloadEl.checked }); }
    catch (error) { updDownloadEl.checked = !updDownloadEl.checked; window.showToast?.(error.message, 'error'); }
  });
  const updAutoEl = document.getElementById('setting-updates-auto');
  updAutoEl?.addEventListener('change', async () => {
    const s = await readSettings();
    if (!s.updates) s.updates = {};
    s.updates.autoCheckEnabled = updAutoEl.checked;
    const r = await window.api.updatesSave({ autoCheckEnabled: updAutoEl.checked });
    if (r?.ok) s.updates = r.updates;
    await saveSettings(s);
  });
  const updIntervalEl = document.getElementById('setting-updates-interval');
  updIntervalEl?.addEventListener('change', async () => {
    const s = await readSettings();
    if (!s.updates) s.updates = {};
    s.updates.intervalHours = Number(updIntervalEl.value);
    const r = await window.api.updatesSave({ intervalHours: Number(updIntervalEl.value) });
    if (r?.ok) s.updates = r.updates;
    await saveSettings(s);
  });
  const updChannelEl = document.getElementById('setting-updates-channel');
  updChannelEl?.addEventListener('change', async () => {
    const channel = updChannelEl.value === 'all' ? 'all' : 'stable';
    const s = await readSettings();
    if (!s.updates) s.updates = {};
    s.updates.channel = channel;
    const r = await window.api.updatesSave({ channel });
    if (r?.ok) s.updates = r.updates;
    await saveSettings(s);
  });

  // 渲染更新检查结果区（lastResult 快照或本次手动检查结果）
  function renderUpdateCheckResult(upd, manual) {
    const checked = new Date(upd?.lastCheckedAt || '');
    document.getElementById('updates-last-checked').textContent = Number.isNaN(checked.getTime()) ? '' : t('ui.update.lastChecked').replace('{time}', checked.toLocaleString());
    const wrap = document.getElementById('updates-result-wrap');
    const statusEl = document.getElementById('updates-check-status');
    const currentEl = document.getElementById('updates-current-version');
    const bodyEl = document.getElementById('updates-result-body');
    const last = upd?.lastResult;
    if (manual?.error) {
      if (statusEl) { statusEl.removeAttribute('data-i18n'); statusEl.textContent = t('js.38updatessettings.a7fd9c5d') + manual.error; statusEl.style.color = 'var(--danger, #e05252)'; }
      return;
    }
    if (!last && !manual) return;
    const latest = manual?.latest || last;
    knownUpdate = { ...latest, updateAvailable: manual ? !!manual.updateAvailable : last?.updateAvailable === true };
    const isNewer = manual ? !!manual.updateAvailable : (last?.updateAvailable === true);
    const curVersion = (manual?.current || updatePanelState.currentVersion || '').replace(/^v/i, '');
    if (statusEl) {
      statusEl.removeAttribute('data-i18n');
      statusEl.textContent = isNewer ? t('ui.update.available') : t('ui.update.current');
      statusEl.style.color = 'var(--success, #4caf50)';
    }
    if (wrap) wrap.hidden = false;
    if (currentEl) {
      currentEl.removeAttribute('data-i18n');
      currentEl.textContent = 'v' + curVersion + ' → v' + (latest?.version || '').replace(/^v/i, '');
    }
    if (bodyEl && latest) {
      const tag = (latest.tagName || '').replace(/^v/i, '');
      const body = latest.body || t('js.38updatessettings.ee16cc2e');
      bodyEl.innerHTML = '';
      const h = document.createElement('div');
      h.style.marginBottom = '8px';
      h.innerHTML = `<strong>${escapeHtml(tag)}${latest.prerelease ? ' <span style="color:var(--warning,#e6a23c)">(pre-release)</span>' : ''}</strong><span style="color:var(--text-tertiary);font-size:11px"> ${t('js.38updatessettings.7f39f4d4')} ${escapeHtml((latest.publishedAt || '').slice(0, 10))}</span>`;
      const p = document.createElement('div');
      p.style.lineHeight = '1.6';
      p.innerHTML = renderMarkdown(body);
      bodyEl.appendChild(h);
      bodyEl.appendChild(p);
    }
    renderUpdateManagement(updatePanelState);
  }

  function renderUpdateManagement(state) {
    const source = state.installation?.source;
    const labels = { launcher: t('ui.update.sourceLauncher'), release: t('ui.update.sourceRelease'), development: t('ui.update.sourceDev') };
    document.getElementById('updates-install-source').textContent = labels[source] || '';
    document.getElementById('updates-install-hint').textContent = source === 'launcher'
      ? t('ui.update.managedHint')
      : source === 'development' ? t('ui.update.devHint')
      : t('ui.update.directHint');
    const version = document.getElementById('updates-current-version');
    if (state.currentVersion) {
      version.removeAttribute('data-i18n');
      version.textContent = 'v' + state.currentVersion + (knownUpdate?.version ? ' → ' + knownUpdate.version : '');
    }
    const active = ['checking', 'downloading', 'installing'].includes(state.phase);
    btnUpdatesCheck.disabled = active;
    const download = document.getElementById('btn-updates-download');
    download.hidden = source === 'development' || active || state.phase === 'ready' || !(knownUpdate?.updateAvailable || state.phase === 'error');
    const install = document.getElementById('btn-updates-install');
    install.hidden = state.phase !== 'ready';
    install.textContent = t('ui.update.install');
    const progress = document.getElementById('updates-download-progress');
    progress.hidden = state.phase !== 'downloading';
    if (state.total) progress.value = Math.min(100, Math.round((state.downloaded || 0) / state.total * 100));
    else progress.removeAttribute('value');
    document.getElementById('updates-progress-detail').textContent = state.phase === 'ready' ? t('ui.update.verified')
      : state.phase === 'downloading' && state.total ? `${((state.downloaded || 0) / 1048576).toFixed(1)} / ${(state.total / 1048576).toFixed(1)} MiB` : '';
    const phases = { checking: t('ui.update.checking'), downloading: t('ui.update.downloading'), ready: t('ui.update.newReady'), installing: t('ui.update.installing'), current: t('ui.update.current') };
    const status = document.getElementById('updates-check-status');
    if (state.restartIssue) { status.removeAttribute('data-i18n'); status.textContent = updateRestartMessage(state); }
    else if (state.phase === 'error') { status.removeAttribute('data-i18n'); status.textContent = t('ui.update.error') + state.error; }
    else if (state.phase === 'current' && knownUpdate?.updateAvailable) { status.removeAttribute('data-i18n'); status.textContent = t('ui.update.available'); }
    else if (phases[state.phase]) { status.removeAttribute('data-i18n'); status.textContent = phases[state.phase]; }
    status.style.color = state.phase === 'error' || state.restartIssue ? 'var(--danger)' : 'var(--text-primary)';
  }
  async function confirmUpdateInstall(button, skipConfirm = false) {
    const current = await window.api.updatesStatus();
    if (current.phase !== 'ready') { displayDownloadState(current); return; }
    if (!skipConfirm && !window.confirm(t('ui.update.confirm'))) return;
    button.disabled = true;
    try { const result = await window.api.updatesInstall(); if (!result.ok) throw new Error(updateRestartMessage(result)); }
    catch (error) { window.showToast?.(error.message, 'error'); button.disabled = false; }
  }
  document.getElementById('btn-updates-download')?.addEventListener('click', async () => {
    try { displayDownloadState(await window.api.updatesStart()); } catch (error) { window.showToast?.(error.message, 'error'); }
  });
  document.getElementById('btn-updates-install')?.addEventListener('click', event => { void confirmUpdateInstall(event.currentTarget); });

  const btnUpdatesCheck = document.getElementById('btn-updates-check');
  btnUpdatesCheck?.addEventListener('click', async () => {
    const statusEl = document.getElementById('updates-check-status');
    if (statusEl) { statusEl.textContent = t('html.index.5fc65af5'); statusEl.style.color = 'var(--text-secondary)'; }
    try {
      const r = await window.api.updatesCheck();
      renderUpdateCheckResult({ lastResult: r?.ok ? { ...r.latest, updateAvailable: r.updateAvailable } : null }, r);
    } catch (e) {
      renderUpdateCheckResult({}, { error: e.message });
    }
  });
  const btnUpdatesOpenRelease = document.getElementById('btn-updates-open-release');
  btnUpdatesOpenRelease?.addEventListener('click', async () => {
    const s = await readSettings();
    const url = s.updates?.lastResult?.htmlUrl;
    await window.api.updatesOpenRelease(url || 'https://github.com/B5-Software/Could-I-Be-Your-Partner/releases');
  });

  // Language settings save button
  let updateNotice = null;
  let stopUpdateDock = null;
  let dismissedUpdateVersion = '';
  function removeUpdateNotice() {
    const notice = updateNotice;
    if (!notice) return;
    updateNotice = null;
    stopUpdateDock?.(); stopUpdateDock = null;
    if (!window.CibypMotion?.enabled()) { notice.remove(); return; }
    notice.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 160 }).finished.finally(() => notice.remove());
  }
  function syncSidebarUpdateBadge(state) {
    const buttons = document.querySelectorAll('[data-page="settings"], .v2-settings-btn');
    buttons.forEach((btn) => {
      let badge = btn.querySelector('.sidebar-update-badge');
      if (state.phase === 'ready' || state.phase === 'downloading') {
        if (!badge) {
          badge = document.createElement('span');
          badge.className = 'sidebar-update-badge';
          btn.style.position = btn.style.position || 'relative';
          btn.append(badge);
        }
        if (state.phase === 'ready') {
          badge.classList.remove('downloading');
          badge.textContent = '1';
          badge.title = t('js.38updatessettings.ecace981', { p0: state.version || '' });
        } else {
          badge.classList.add('downloading');
          badge.textContent = '';
          const pct = state.total ? Math.round(((state.downloaded || 0) / state.total) * 100) : 0;
          badge.title = t('js.38updatessettings.01216633', { p0: state.version || '', p1: pct });
        }
      } else if (badge) {
        badge.remove();
      }
    });
  }
  function displayDownloadState(state) {
    if (!state) return;
    updatePanelState = state;
    renderUpdateManagement(state);
    syncSidebarUpdateBadge(state);
    if (state.phase === 'idle') return;
    const ready = state.phase === 'ready';
    if (ready && dismissedUpdateVersion !== state.version) {
      if (!updateNotice) {
        updateNotice = document.createElement('section');
        updateNotice.className = 'app-update-notice';
        updateNotice.setAttribute('role', 'status');
        updateNotice.setAttribute('aria-live', 'polite');
        const top = document.createElement('div'); top.className = 'app-update-top';
        const icon = document.createElement('span'); icon.className = 'app-update-symbol';
        icon.innerHTML = '<i class="fa-solid fa-arrows-rotate" aria-hidden="true"></i>';
        const heading = document.createElement('div'); heading.className = 'app-update-heading';
        const title = document.createElement('strong'); title.textContent = t('ui.update.newReady');
        const version = document.createElement('span'); version.className = 'app-update-version';
        heading.append(title, version);
        const close = document.createElement('button'); close.className = 'app-update-close'; close.setAttribute('aria-label', t('ui.update.later'));
        close.innerHTML = '<i class="fa-solid fa-xmark" aria-hidden="true"></i>';
        close.onclick = () => { dismissedUpdateVersion = state.version; removeUpdateNotice(); };
        top.append(icon, heading, close);
        const label = document.createElement('p'); label.className = 'app-update-label';
        const footer = document.createElement('div'); footer.className = 'app-update-footer';
        const verified = document.createElement('span'); verified.className = 'app-update-verified';
        verified.innerHTML = '<i class="fa-solid fa-check-double" aria-hidden="true"></i>';
        const safe = document.createElement('span'); safe.textContent = t('ui.update.verified'); verified.append(safe);
        const button = document.createElement('button'); button.className = 'app-update-install'; button.textContent = t('ui.update.install');
        button.onclick = () => confirmUpdateInstall(button, true);
        footer.append(verified, button);
        updateNotice.append(top, label, footer); document.body.append(updateNotice);
        stopUpdateDock = window.CibypNoticeDock.mount(updateNotice);
        if (window.CibypMotion?.enabled()) updateNotice.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 180 });
      }
      updateNotice.querySelector('.app-update-version').textContent = 'v' + state.version;
      updateNotice.querySelector('.app-update-label').textContent = state.restartIssue ? updateRestartMessage(state) : t('ui.update.restartHint');
    } else if (!ready) {
      removeUpdateNotice();
      const text = state.phase === 'error' ? t('ui.update.error') + state.error
        : state.phase === 'current' ? t('ui.update.current')
        : state.phase === 'installing' ? t('ui.update.installing')
        : state.phase === 'downloading' ? t('ui.update.downloading') + (state.total ? ` ${Math.round(state.downloaded / state.total * 100)}%` : '')
        : t('ui.update.checking');
      const status = document.getElementById('updates-check-status'); if (status) status.textContent = text;
    }
  }
  window.api.onUpdatesState(displayDownloadState);
  window.api.updatesStatus().then(displayDownloadState).catch(console.error);
