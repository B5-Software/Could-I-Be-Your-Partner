  // ---- 运行位置（本机 / 虚拟机）+ 虚拟机沙盒（CIBYP-VM-OS）----
  // 说明：资源下载/重置/自检全部走 window.api.vm.*；切换运行位置需要重启应用。
  const VM_VARIANT_INFO = {}; // 由 vm:variants 填充

  function _fmtBytes(n) {
    const v = Number(n) || 0;
    if (v >= 1024 ** 3) return (v / 1024 ** 3).toFixed(2) + ' GB';
    if (v >= 1024 ** 2) return (v / 1024 ** 2).toFixed(1) + ' MB';
    if (v >= 1024) return (v / 1024).toFixed(0) + ' KB';
    return v + ' B';
  }

  function _vmSetText(id, text, warn) {
    const el = document.getElementById(id);
    if (!el) return;
    el.textContent = text;
    el.style.color = warn ? 'var(--warning, #b7791f)' : 'var(--text-secondary)';
  }

  async function refreshVmAssetsStatus() {
    if (!window.api.vm) return;
    const variant = (document.getElementById('setting-vm-variant') || {}).value || 'base';
    try {
      const st = await window.api.vm.assetsStatus(variant);
      const info = VM_VARIANT_INFO[variant] || {};
      if (st && st.installed) {
        const sel = st.selected || (st.versions || [])[0] || {};
        _vmSetText('vm-assets-status', t('js.45vmsettings.494cd01f', { p0: variant, p1: sel.version || '', p2: _fmtBytes(sel.bytes), p3: st.dir }), false);
        const btn = document.getElementById('btn-vm-download');
        if (btn) btn.innerHTML = t('js.45vmsettings.1e51f7ae');
      } else if (st && (st.versions || []).length) {
        _vmSetText('vm-assets-status', t('js.45vmsettings.cd5df14f', { p0: (st.missing || []).join(', ') }), true);
      } else {
        _vmSetText('vm-assets-status', `${t('v3.bridge.6f7dc945')}${info.limitMB ? t('js.45vmsettings.069d9770', { p0: info.limitMB }) : ''}`, true);
      }
    } catch (e) {
      _vmSetText('vm-assets-status', t('js.15sandboxsettings.152af7db') + (e.message || e), true);
    }
  }

  async function refreshVmRuntimeStatus() {
    if (!window.api.vm) return;
    try {
      const st = await window.api.vm.status();
      const inst = (st && st.inst) || {};
      const label = {
        idle: t('html.index.b2ba9634'), checking: t('js.45vmsettings.989aa8fc'), booting: t('js.45vmsettings.7e0798ca'), preparing: t('js.45vmsettings.5456ad88'),
        ready: t('v3.perms.ready'), restoring: t('js.45vmsettings.17c9c091'), saving: t('js.45vmsettings.954d938d'), stopping: t('page.splash.state.stopping'), failed: t('page.splash.state.failed')
      }[inst.state] || inst.state || t('v3.perms.unknown');
      const accel = inst.accel ? t('js.45vmsettings.c70dd8e0', { p0: inst.accel }) : '';
      _vmSetText('vm-runtime-status',
        `${inst.state === 'ready' ? '✅' : inst.state === 'failed' ? '⚠️' : 'ℹ️'} ${label}${inst.imageVersion ? ` · ${inst.variant} ${inst.imageVersion}` : ''}${accel}` +
        (inst.detail ? ` · ${inst.detail}` : '') +
        (inst.uptimeMs ? t('js.45vmsettings.d8ae440d', { p0: Math.round(inst.uptimeMs / 1000) }) : ''),
        inst.state === 'failed');
      const pre = document.getElementById('vm-serial-tail');
      if (pre) {
        const tail = inst.serialTail || '';
        pre.style.display = tail ? 'block' : 'none';
        if (tail) pre.textContent = tail.slice(-4000);
      }
    } catch (e) {
      _vmSetText('vm-runtime-status', t('js.15sandboxsettings.152af7db') + (e.message || e), true);
    }
  }

  async function refreshVmSyncStatus(extra) {
    const el = document.getElementById('vm-sync-status');
    const rootEl = document.getElementById('vm-ws-root');
    if (!el || !window.api.vm.syncStatus) return;
    try {
      const st = await window.api.vm.syncStatus();
      const when = st.lastSyncAt ? new Date(st.lastSyncAt).toLocaleTimeString() : t('js.45vmsettings.eeee8928');
      if (rootEl) rootEl.textContent = st.workspaceRoot ? t('js.45vmsettings.b73d5888', { p0: st.workspaceRoot }) : '';
      if (st.workspaceMode === 'isolated') {
        _vmSetText('vm-sync-status', t('js.45vmsettings.15b6fc16'), false);
        return;
      }
      const modeNote = t('js.45vmsettings.2a4a4de8');
      const detail = extra || '';
      _vmSetText('vm-sync-status',
        t('js.45vmsettings.8c949bba', { p0: when, p1: st.lastReason || modeNote, p2: st.baselineFiles || 0 }) +
        (detail ? ` · ${detail}` : ''), false);
    } catch (e) {
      _vmSetText('vm-sync-status', t('js.15sandboxsettings.152af7db') + (e.message || e), true);
    }
  }

  document.getElementById('btn-vm-file-manager')?.addEventListener('click', async () => {
    const result = await window.api.vm.openFileManager();
    if (!result.ok) showToast(result.error);
  });

  function _vmBindSyncButtons() {
    const run = async (direction, label) => {
      _vmSetText('vm-sync-status', t('js.45vmsettings.79f30cbf', { p0: label }), false);
      try {
        const r = await window.api.vm.sync({ direction });
        if (r && r.ok) {
          window.showToast?.(`${t('js.45vmsettings.e5c86fdd')}${r.pushed}${t('js.45vmsettings.dd0f32a3')}${r.pulled}${t('js.45vmsettings.a2ac802f')}${r.deleted}${r.conflicts && r.conflicts.length ? t('js.45vmsettings.ac838fb1', { p0: r.conflicts.length }) : ''}`, 'success', 3000);
          refreshVmSyncStatus(t('js.45vmsettings.0e0edf12', { p0: r.ms }));
        } else {
          _vmSetText('vm-sync-status', t('js.45vmsettings.e70a9ddf', { p0: label }) + ((r && r.error) || t('ui.tui.unknownError')), true);
        }
      } catch (e) {
        _vmSetText('vm-sync-status', t('js.45vmsettings.e70a9ddf', { p0: label }) + (e.message || e), true);
      }
    };
    document.getElementById('btn-vm-sync')?.addEventListener('click', () => run('both', t('js.45vmsettings.e21a8984')));
    document.getElementById('btn-vm-sync-push')?.addEventListener('click', () => run('push', t('js.45vmsettings.a71772f6')));
    document.getElementById('btn-vm-sync-pull')?.addEventListener('click', () => run('pull', t('js.45vmsettings.c8380ad7')));
    document.getElementById('btn-vm-ws-root')?.addEventListener('click', async () => {
      const r = await window.api.vm.chooseWorkspaceRoot();
      if (r && r.ok) {
        window.showToast?.(t('js.45vmsettings.69804ef7') + r.dir, 'success', 3500);
        _vmMarkRestartRequired(t('js.45vmsettings.8b3f52bd'));
        refreshVmSyncStatus();
      }
    });
    if (typeof window.api.vm.onSyncDone === 'function') {
      window.api.vm.onSyncDone((r) => {
        if (r && r.ok) refreshVmSyncStatus(t('js.45vmsettings.2660bcc7', { p0: r.pushed, p1: r.pulled }));
      });
    }
    if (typeof window.api.vm.onSyncWarn === 'function') {
      window.api.vm.onSyncWarn((w) => {
        if (w && w.message) window.showToast?.(w.message, 'warning', 4000);
      });
    }
  }

  function _vmUpdateKindsLabel(p) {
    return { qemu: t('js.45vmsettings.ee1b23f4'), image: t('js.45vmsettings.94eb151b'), kernel: t('js.45vmsettings.8f190c51'), initrd: 'initrd' }[p.kind] || p.kind || '';
  }

  async function refreshVmForwards() {
    const el = document.getElementById('vm-forwards');
    if (!el || !window.api.vm.listForwards) return;
    try {
      const r = await window.api.vm.listForwards();
      const list = (r && r.forwards) || [];
      if (!list.length) { el.textContent = t('html.index.29a3ebf4'); return; }
      el.innerHTML = list
        .map((f) => `VM :${f.guestPort} → <a href="#" data-host-port="${f.hostPort}" class="vm-fwd-link">http://127.0.0.1:${f.hostPort}</a> <a href="#" data-remove-port="${f.hostPort}" style="color:var(--warning,#b7791f)">${t('js.45vmsettings.ec7ae06b')}</a>`)
        .join('<br>');
      el.querySelectorAll('[data-remove-port]').forEach((a) => a.addEventListener('click', async (ev) => {
        ev.preventDefault();
        await window.api.vm.unforwardPort(Number(a.dataset.removePort));
        refreshVmForwards();
      }));
      el.querySelectorAll('[data-host-port]').forEach((a) => a.addEventListener('click', (ev) => {
        ev.preventDefault();
        try { window.api.openExternal?.(a.getAttribute('href')) || window.open(a.getAttribute('href'), '_blank'); } catch (_) { /* ignore */ }
      }));
    } catch { /* ignore */ }
  }

  async function _vmRefreshWhpxButton(accel) {
    const btn = document.getElementById('btn-vm-enable-whpx');
    if (!btn) return;
    const isWin = (navigator.userAgent || '').includes('Windows');
    const unavailable = !accel || !accel.available || (accel.backend && accel.backend === 'tcg');
    btn.hidden = !(isWin && unavailable);
  }

  async function refreshVmDownloadUi() {
    const sel = document.getElementById('vm-dl-mirror');
    if (!sel || sel.dataset.ready === '1' || !window.api.vm.mirrors) return;
    try {
      const r = await window.api.vm.mirrors();
      if (!r || !r.ok) return;
      sel.innerHTML = '';
      for (const m of r.mirrors) {
        const opt = document.createElement('option');
        opt.value = m.id;
        opt.textContent = m.prefix ? `${m.id}（${m.prefix}）` : t('js.45vmsettings.e06a3031');
        sel.appendChild(opt);
      }
      sel.value = r.current || 'official';
      sel.dataset.ready = '1';
    } catch { /* ignore */ }
  }

  async function refreshBackendEngineSettings() {
    const sel = document.getElementById('setting-runtime-backend-engine');
    const badge = document.getElementById('backend-engine-status-badge');
    if (!sel || !window.api?.backendRequest) return;
    try {
      const caps = await window.api.backendRequest('backend:capabilities');
      const active = caps?.backendEngine || 'node';
      sel.value = active;
      const rustAvailable = Boolean(caps?.availableEngines?.rust);
      const rustOpt = sel.querySelector('option[value="rust"]');
      if (rustOpt) rustOpt.disabled = !rustAvailable;
      if (badge) {
        badge.textContent = rustAvailable
          ? active.toUpperCase()
          : t('backend.engine.rustMissing');
      }
    } catch { /* ignore */ }
  }

  async function refreshVmSettings() {
    await refreshBackendEngineSettings();
    if (!window.api.vm || !window.api.runtime) return;
    try {
      const rt = await window.api.runtime.getLocation();
      const locEl = document.getElementById('setting-runtime-location');
      const wsEl = document.getElementById('setting-runtime-workspace-mode');
      if (locEl) locEl.value = (rt && rt.location) || 'host';
      if (wsEl) wsEl.value = (rt && rt.workspaceMode) || 'shared';
      const quickResume = document.getElementById('setting-vm-quick-resume');
      if (quickResume) quickResume.checked = (await readSettings()).runtime?.vm?.quickResume !== false;

      const variants = await window.api.vm.variants();
      const sel = document.getElementById('setting-vm-variant');
      if (sel && variants && variants.ok) {
        const current = sel.value;
        sel.innerHTML = '';
        for (const v of variants.variants) {
          VM_VARIANT_INFO[v.id] = v;
          const opt = document.createElement('option');
          opt.value = v.id;
          opt.textContent = `${v.label}（≤${v.limitMB}MB${v.installed ? t('js.45vmsettings.f7b11922') : ''}）`;
          sel.appendChild(opt);
        }
        // 变体持久化：优先用后端当前值（否则首次渲染会落到第一项 base）
        sel.value = (variants.current || current || 'base');
        _vmUpdateVariantDesc();
      }
      await Promise.all([refreshVmAssetsStatus(), refreshVmRuntimeStatus(), refreshVmSyncStatus(), refreshVmForwards(), refreshVmDownloadUi()]);
      _vmRefreshWhpxButton(null);
    } catch (e) {
      _vmSetText('vm-assets-status', t('js.45vmsettings.a7173d6c') + (e.message || e), true);
    }
  }

  function _vmUpdateVariantDesc() {
    const sel = document.getElementById('setting-vm-variant');
    const desc = document.getElementById('vm-variant-desc');
    if (!sel || !desc) return;
    const info = VM_VARIANT_INFO[sel.value];
    desc.textContent = info ? info.desc : '';
  }

  function _vmMarkRestartRequired(text) {
    const row = document.getElementById('runtime-restart-row');
    const hint = document.getElementById('runtime-restart-hint');
    if (hint) hint.textContent = text || t('js.45vmsettings.30f6edf1');
    if (row) row.hidden = false;
  }

  document.getElementById('setting-runtime-backend-engine')?.addEventListener('change', async (e) => {
    const sel = e.target;
    const target = sel.value;
    if (!window.api?.backendRequest) return;
    try {
      window.showToast?.(t('backend.engine.switching', { engine: target.toUpperCase() }), 'info', 3000);
      const res = await window.api.backendRequest('backend:switchEngine', { engine: target, force: false });
      if (res && res.ok === false) {
        window.showToast?.(res.error || t('backend.engine.busyPrompt'), 'error', 4000);
        await refreshBackendEngineSettings();
      } else {
        window.showToast?.(t('backend.engine.switched', { engine: target.toUpperCase() }), 'success', 3000);
      }
    } catch (err) {
      window.showToast?.(err?.message || String(err), 'error', 4000);
      await refreshBackendEngineSettings();
    }
  });

  document.getElementById('setting-runtime-location')?.addEventListener('change', async (e) => {
    const target = e.target.value;
    window.api.runtime.setLocation(target).then((r) => {
      if (r && r.ok) {
        _vmMarkRestartRequired(target === 'vm'
          ? t('js.45vmsettings.4a1a7e66')
          : t('js.45vmsettings.cf1e7d23'));
        window.showToast?.(t('js.45vmsettings.b3801f1d'), 'success', 2500);
      }
    }).catch((err) => window.showToast?.(t('js.02onboardingwizard.b1216300') + (err.message || err), 'error', 3000));
  });

  document.getElementById('setting-runtime-workspace-mode')?.addEventListener('change', async (e) => {
    const target = e.target.value;
    window.api.runtime.setWorkspaceMode(target).then((r) => {
      if (r && r.ok) {
        _vmMarkRestartRequired(target === 'isolated'
          ? t('js.45vmsettings.03f69389')
          : t('js.45vmsettings.9f2d138d'));
        window.showToast?.(t('js.45vmsettings.79d95d19'), 'success', 2500);
      }
    }).catch((err) => window.showToast?.(t('js.02onboardingwizard.b1216300') + (err.message || err), 'error', 3000));
  });

  document.getElementById('btn-runtime-relaunch')?.addEventListener('click', () => {
    window.api.runtime.relaunch();
  });

  document.getElementById('setting-vm-quick-resume')?.addEventListener('change', async (event) => {
    try {
      await saveSettings({ runtime: { vm: { quickResume: event.target.checked } } });
    } catch (error) {
      event.target.checked = !event.target.checked;
      window.showToast?.(error.message || String(error), 'error');
    }
  });

  document.getElementById('setting-vm-variant')?.addEventListener('change', async (e) => {
    _vmUpdateVariantDesc();
    const r = await window.api.vm.setVariant(e.target.value);
    if (r && r.ok) {
      window.showToast?.(t('js.45vmsettings.8bf59b22'), 'success', 2500);
      refreshVmAssetsStatus();
    }
  });

  document.getElementById('btn-vm-download')?.addEventListener('click', async () => {
    if (!window.api.vm) return;
    const variant = (document.getElementById('setting-vm-variant') || {}).value || 'base';
    const wrap = document.getElementById('vm-progress-wrap');
    const bar = document.getElementById('vm-progress-bar');
    const txt = document.getElementById('vm-progress-text');
    if (wrap) wrap.hidden = false;
    const cancelBtn = document.getElementById('btn-vm-cancel-download');
    if (cancelBtn) cancelBtn.hidden = false;
    _vmSetText('vm-assets-status', t('js.45vmsettings.87d062b6'), false);
    try {
      const r = await window.api.vm.download({ variant });
      if (r && r.ok) {
        window.showToast?.(t('js.45vmsettings.46abcd29', { p0: r.version }), 'success', 4000);
        _vmMarkRestartRequired(t('js.45vmsettings.184e5130'));
        _vmSetText('vm-assets-status', t('js.45vmsettings.e511a571', { p0: r.variant, p1: r.version }), false);
      } else {
        _vmSetText('vm-assets-status', t('js.45vmsettings.b0578cac') + ((r && r.error) || t('ui.tui.unknownError')), true);
      }
    } catch (e) {
      _vmSetText('vm-assets-status', t('js.45vmsettings.b0578cac') + (e.message || e), true);
    } finally {
      if (cancelBtn) cancelBtn.hidden = true;
      if (bar) bar.style.width = '0%';
      if (txt) txt.textContent = '';
      setTimeout(() => { if (wrap) wrap.hidden = true; }, 1500);
      refreshVmAssetsStatus();
    }
  });

  document.getElementById('btn-vm-cancel-download')?.addEventListener('click', async () => {
    await window.api.vm.cancelDownload().catch(() => {});
    window.showToast?.(t('js.45vmsettings.c957ba92'), 'info', 2000);
  });

  document.getElementById('btn-vm-reset')?.addEventListener('click', async () => {
    const ok = await (typeof window.confirmDialog === 'function'
      ? window.confirmDialog(
        t('js.45vmsettings.94af16f4'),
        t('html.index.b5bddf9a'))
      : Promise.resolve(window.confirm(t('js.45vmsettings.b1fb0fc4'))));
    if (!ok) return;
    try {
      const r = await window.api.vm.reset();
      if (r && r.ok) window.showToast?.(t('js.45vmsettings.7e3cc9b5'), 'success', 2500);
      else window.showToast?.(t('js.45vmsettings.90356c5e') + ((r && r.error) || ''), 'error', 3000);
    } catch (e) {
      window.showToast?.(t('js.45vmsettings.90356c5e') + (e.message || e), 'error', 3000);
    }
    refreshVmRuntimeStatus();
  });

  document.getElementById('btn-vm-open-dir')?.addEventListener('click', () => {
    window.api.vm.openAssetsDir().catch(() => {});
  });

  document.getElementById('btn-vm-choose-dir')?.addEventListener('click', async () => {
    const r = await window.api.vm.chooseAssetsDir();
    if (r && r.ok) {
      window.showToast?.(t('js.45vmsettings.5b903643') + r.dir, 'success', 3000);
      refreshVmAssetsStatus();
    }
  });

  document.getElementById('btn-vm-probe')?.addEventListener('click', async () => {
    _vmSetText('vm-probe-status', t('js.45vmsettings.9c6ce158'), false);
    try {
      const r = await window.api.vm.probe();
      if (!r || !r.ok) {
        _vmSetText('vm-probe-status', t('js.15sandboxsettings.c1b5948a') + ((r && r.error) || t('ui.tui.unknownError')), true);
        return;
      }
      const lines = [];
      lines.push(r.qemuVersion ? `QEMU：${r.qemuVersion}` : t('js.45vmsettings.28c5a42a'));
      if (r.accel) {
        lines.push(r.accel.available
          ? t('js.45vmsettings.e27da195', { p0: r.accel.backend, p1: r.accel.detail })
          : t('js.45vmsettings.fb79db57', { p0: r.accel.detail }));
      }
      const installed = (r.variants || []).filter(v => v.status && v.status.installed).map(v => v.id);
      lines.push(`${t('js.45vmsettings.7881e887')}${installed.length ? installed.join(', ') : t('v3.bridge.6f7dc945')}`);
      lines.push(t('js.45vmsettings.850b4701', { p0: r.assetsDir }));
      _vmSetText('vm-probe-status', lines.join('　|　'), !(r.accel && r.accel.available));
      _vmRefreshWhpxButton(r.accel);
    } catch (e) {
      _vmSetText('vm-probe-status', t('js.15sandboxsettings.c1b5948a') + (e.message || e), true);
    }
  });

  document.getElementById('btn-vm-start')?.addEventListener('click', async () => {
    _vmSetText('vm-runtime-status', t('ui.tui.vmBooting'), false);
    const r = await window.api.vm.start().catch((e) => ({ ok: false, error: e.message }));
    if (!r || !r.ok) window.showToast?.(t('js.45vmsettings.0acdb072') + ((r && r.error) || ''), 'error', 4000);
    setTimeout(refreshVmRuntimeStatus, 800);
  });

  document.getElementById('btn-vm-stop')?.addEventListener('click', async () => {
    await window.api.vm.stop().catch(() => {});
    refreshVmRuntimeStatus();
  });

  document.getElementById('btn-vm-enable-whpx')?.addEventListener('click', async () => {
    const ok = typeof window.confirmDialog === 'function'
      ? await window.confirmDialog(t('js.45vmsettings.b66ddd64'), t('js.45vmsettings.dd60a6e2'))
      : window.confirm(t('js.45vmsettings.573e961a'));
    if (!ok) return;
    _vmSetText('vm-probe-status', t('js.45vmsettings.9aece805'), false);
    const r = await window.api.vm.enableWhpx();
    if (r && r.ok) {
      window.showToast?.(r.note || t('js.45vmsettings.4f1b80a7'), 'success', 5000);
      _vmSetText('vm-probe-status', t('js.45vmsettings.10b4a422'), false);
    } else {
      _vmSetText('vm-probe-status', t('js.45vmsettings.aee6bd7e') + ((r && r.error) || t('ui.tui.unknownError')), true);
    }
  });

  document.getElementById('btn-vm-desktop')?.addEventListener('click', async () => {
    // 桌面来自已安装的 OS 镜像，窗口内部连接 Wayland / VNC。
    const st = await window.api.vm.status().catch(() => null);
    if (!st || !st.inst || st.inst.state !== 'ready') {
      window.showToast?.(t('js.45vmsettings.27c71986'), 'warning', 3500);
      return;
    }
    await window.api.vm.openDesktop();
  });

  document.getElementById('btn-vm-dl')?.addEventListener('click', async () => {
    const url = (document.getElementById('vm-dl-url') || {}).value || '';
    const dir = (document.getElementById('vm-dl-dir') || {}).value || '/workspace';
    const mirror = (document.getElementById('vm-dl-mirror') || {}).value || 'official';
    const wrap = document.getElementById('vm-dl-progress-wrap');
    const bar = document.getElementById('vm-dl-bar');
    const txt = document.getElementById('vm-dl-progress-text');
    const cancelBtn = document.getElementById('btn-vm-dl-cancel');
    if (!/^https?:\/\//i.test(String(url).trim())) { window.showToast?.(t('js.45vmsettings.fc242d21'), 'warning', 3000); return; }
    if (wrap) wrap.hidden = false;
    if (cancelBtn) cancelBtn.hidden = false;
    _vmSetText('vm-dl-status', t('js.45vmsettings.d430fb92'), false);
    try {
      const r = await window.api.vm.downloadFile({ url: String(url).trim(), dir, mirror });
      if (r && r.ok) {
        _vmSetText('vm-dl-status', t('js.45vmsettings.67d0d503', { p0: r.path, p1: _fmtBytes(r.size) }), false);
        window.showToast?.(t('js.45vmsettings.6a174b14', { p0: r.path }), 'success', 4000);
      } else {
        _vmSetText('vm-dl-status', t('js.45vmsettings.b0578cac') + ((r && r.error) || t('ui.tui.unknownError')), true);
      }
    } catch (e) {
      _vmSetText('vm-dl-status', t('js.45vmsettings.b0578cac') + (e.message || e), true);
    } finally {
      if (cancelBtn) cancelBtn.hidden = true;
      if (bar) bar.style.width = '0%';
      if (txt) txt.textContent = '';
      setTimeout(() => { if (wrap) wrap.hidden = true; }, 1200);
    }
  });
  document.getElementById('btn-vm-dl-cancel')?.addEventListener('click', async () => {
    await window.api.vm.cancelDownload().catch(() => {});
    window.showToast?.(t('js.45vmsettings.c957ba92'), 'info', 2000);
  });

  document.getElementById('btn-vm-forward')?.addEventListener('click', async () => {    const input = document.getElementById('vm-forward-port');
    const port = parseInt((input && input.value) || '', 10);
    if (!port || port < 1 || port > 65535) { window.showToast?.(t('js.45vmsettings.3a0e5b17'), 'warning', 3000); return; }
    const r = await window.api.vm.forwardPort(port);
    if (r && r.ok) {
      window.showToast?.(t('js.45vmsettings.80c04687', { p0: port, p1: r.url }), 'success', 4000);
      if (input) input.value = '';
    } else {
      window.showToast?.(t('js.45vmsettings.5b48b259') + ((r && r.error) || t('ui.tui.unknownError')), 'error', 4000);
    }
    refreshVmForwards();
  });

  // 下载进度事件（与资源下载页共用同一套事件机制）
  if (window.api.vm && typeof window.api.vm.onProgress === 'function') {
    window.api.vm.onProgress((p) => {
      const bar = document.getElementById('vm-progress-bar');
      const txt = document.getElementById('vm-progress-text');
      if (!p) return;
      const kindLabel = _vmUpdateKindsLabel(p);
      if (p.kind === 'vm-file') {
        const dbar = document.getElementById('vm-dl-bar');
        const dtxt = document.getElementById('vm-dl-progress-text');
        const dwrap = document.getElementById('vm-dl-progress-wrap');
        if (dwrap) dwrap.hidden = false;
        if (dbar && typeof p.percent === 'number') dbar.style.width = Math.max(0, Math.min(100, p.percent)) + '%';
        if (dtxt) dtxt.textContent = `${p.filename || ''}${p.percent != null ? ` · ${p.percent}%` : ''}${p.downloaded != null && p.total ? ` · ${_fmtBytes(p.downloaded)} / ${_fmtBytes(p.total)}` : ''}${p.speed ? ` · ${_fmtBytes(p.speed)}/s` : ''}`;
        return;
      }
      if (bar && typeof p.percent === 'number') bar.style.width = Math.max(0, Math.min(100, p.percent)) + '%';
      if (txt) {
        const speed = p.speed ? ` · ${_fmtBytes(p.speed)}/s` : '';
        txt.textContent = `${kindLabel}${p.percent != null ? ` · ${p.percent}%` : ''}` +
          (p.downloaded != null && p.total ? ` · ${_fmtBytes(p.downloaded)} / ${_fmtBytes(p.total)}` : '') + speed;
      }
    });
  }
  if (window.api.vm && typeof window.api.vm.onState === 'function') {
    window.api.vm.onState(() => { refreshVmRuntimeStatus(); });
  }
  if (window.api.vm && typeof window.api.vm.onSerial === 'function') {
    window.api.vm.onSerial(() => { /* 串口日志按需刷新，避免高频重排 */ });
  }

  // 首次渲染 + 打开该标签页时刷新
  if (window.api.vm) {
    _vmBindSyncButtons();
    refreshVmSettings().catch(() => {});
  }
