  /* ==================== 设置页：资源下载（语音模型） ==================== */
  // 注意：这些状态必须用 var（函数作用域提升）。06 在文件顺序上早于 09，
  // 会在 appEntry 早期就调用 initResourceDownloads()；若用 let/const 会因 TDZ
  // 抛异常并被调用处的 try/catch 静默吞掉，导致下载按钮事件永远不会绑定。
  var RES_KIND_LABEL = { vad: 'VAD', kws: t('js.04resourcepanel.7bc221a9'), stt: t('html.index.df3dd6ab'), tts: t('js.04resourcepanel.b3496ecc') };
  var COMP_KIND_LABEL = { ide: t('js.04resourcepanel.a5f2b24c'), media: t('js.04resourcepanel.5aef0593'), vision: t('js.04resourcepanel.50ab4adc'), network: t('js.04resourcepanel.5de0ee46'), appearance: t('js.04resourcepanel.bb48a915') };
  var _resModels = [];
  var _resProgress = {}; // modelId -> progress payload
  var _resActive = new Set(); // 正在下载的 modelId
  var _resComponents = [];
  var _compProgress = {}; // componentId -> progress payload
  var _compActive = new Set(); // 正在下载的 componentId
  var _resBound = false;
  var _resDownloadingAll = false;

  function fmtBytes(n) {
    if (!n || n <= 0) return '0 B';
    if (n >= 1024 * 1024 * 1024) return (n / 1024 / 1024 / 1024).toFixed(2) + ' GB';
    if (n >= 1024 * 1024) return (n / 1024 / 1024).toFixed(1) + ' MB';
    if (n >= 1024) return (n / 1024).toFixed(0) + ' KB';
    return n + ' B';
  }

  function _escResHtml(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function _escCssStr(s) {
    return String(s == null ? '' : s).replace(/[\\'\r\n]/g, '');
  }

  async function refreshResourcePanel() {
    const listEl = document.getElementById('res-models-list');
    if (!listEl || !window.api?.voiceModelsStatus) return;
    try {
      const st = await window.api.voiceModelsStatus();
      if (!st || st.ok === false) throw new Error((st && st.error) || t('js.04resourcepanel.cb91720c'));
      _resModels = st.models || [];
      const mirrorEl = document.getElementById('setting-res-mirror');
      if (mirrorEl) mirrorEl.value = st.mirror || 'cn';
      const dirEl = document.getElementById('setting-res-dir');
      if (dirEl) dirEl.value = st.dir || '';
      renderResourceModels();
    } catch (e) {
      listEl.innerHTML = `<div class="empty-state"><i class="fa-solid fa-triangle-exclamation"></i><p>${t('js.04resourcepanel.827e545b')}${_escResHtml(e && e.message ? e.message : e)}</p></div>`;
    }
    refreshComponentsPanel().catch(() => {});
    refreshLean4Panel().catch(() => {});
  }

  async function applyManagedUiFonts() {
    if (!window.api?.componentsFontFaces) return;
    try {
      const res = await window.api.componentsFontFaces();
      const faces = Array.isArray(res?.faces) ? res.faces : [];
      let styleEl = document.getElementById('cibyp-managed-ui-fonts');
      if (!faces.length) {
        if (styleEl) styleEl.remove();
        return;
      }
      if (!styleEl) {
        styleEl = document.createElement('style');
        styleEl.id = 'cibyp-managed-ui-fonts';
        document.head.appendChild(styleEl);
      }
      styleEl.textContent = faces
        .map(
          (f) =>
            `@font-face { font-family: '${_escCssStr(f.family)}'; src: url('${_escCssStr(f.url)}') format('truetype'); font-weight: 100 900; font-style: normal; font-display: swap; }`,
        )
        .join('\n');
    } catch (_) { /* ignore */ }
  }

  function componentCardHtml(c) {
    const downloading = _compActive.has(c.id) || !!c.downloading;
    const p = _compProgress[c.id] || {};
    const pct = downloading ? Math.max(0, Math.min(99, p.percent || 0)) : (c.installed ? 100 : 0);
    let status;
    if (downloading) status = `${p.detail || t('v3.ui.327d59b5')} · ${pct}%`;
    else if (c.installed) {
      const sourceTag = c.source === 'bundled' ? t('js.04resourcepanel.ce4387dd') : c.source === 'dev-assets' ? t('js.04resourcepanel.e2e359ae') : '';
      status = t('js.04resourcepanel.a1e9183f', { p0: sourceTag, p1: c.bytes ? ' · ' + fmtBytes(c.bytes) : '' });
    } else status = t('js.04resourcepanel.974599b0', { p0: c.size || '', p1: c.mirrorNote ? ' · ' + c.mirrorNote : '' });
    const deletable = c.installed && (c.source === 'managed' || c.source === 'dev-assets');
    const safeId = _escResHtml(c.id);
    const action = downloading
      ? `<button class="btn-secondary btn-sm" data-comp-act="cancel" data-comp-id="${safeId}">${t('ui.camera.cancel')}</button>`
      : deletable
        ? `<button class="btn-secondary btn-sm" data-comp-act="delete" data-comp-id="${safeId}">${t('ui.mcp.remove')}</button>`
        : c.installed
          ? `<span class="res-opt">${t('v3.perms.ready')}</span>`
          : `<button class="btn-primary btn-sm" data-comp-act="download" data-comp-id="${safeId}"><i class="fa-solid fa-download"></i> ${t('core.liteeditor.9f1696b2')}</button>`;
    return `
      <div class="res-model-card" id="res-comp-${safeId}">
        <div class="res-model-info">
          <div class="res-model-name">${_escResHtml(c.label)}
            <span class="res-kind">${_escResHtml(COMP_KIND_LABEL[c.kind] || c.kind)}</span>
          </div>
          ${c.desc ? `<div class="res-model-meta" style="opacity:0.82;margin-bottom:2px">${_escResHtml(c.desc)}</div>` : ''}
          <div class="res-model-meta" data-role="status">${_escResHtml(status)}</div>
          <div class="res-model-progress" data-role="progress" ${downloading ? '' : 'style="display:none"'}>
            <div class="res-progress-bar"><i data-role="bar" style="width:${pct}%"></i></div>
          </div>
        </div>
        <div class="res-model-actions">${action}</div>
      </div>`;
  }

  async function refreshComponentsPanel() {
    const listEl = document.getElementById('res-components-list');
    if (!listEl || !window.api?.componentsStatus) return;
    try {
      const st = await window.api.componentsStatus();
      if (!st || st.ok === false) throw new Error((st && st.error) || t('js.04resourcepanel.80b8c378'));
      _resComponents = st.components || [];
      for (const c of _resComponents) {
        if (c.downloading) _compActive.add(c.id);
      }
      listEl.innerHTML = _resComponents.length
        ? _resComponents.map(componentCardHtml).join('')
        : t('js.04resourcepanel.68856f58');
    } catch (e) {
      listEl.innerHTML = `<div class="empty-state"><i class="fa-solid fa-triangle-exclamation"></i><p>${t('js.04resourcepanel.0d47a801')}${_escResHtml(e && e.message ? e.message : e)}</p></div>`;
    }
  }

  function updateComponentCard(id) {
    const c = _resComponents.find((x) => x.id === id);
    const card = document.getElementById('res-comp-' + id);
    if (!c || !card) return;
    const downloading = _compActive.has(id);
    const p = _compProgress[id] || {};
    const pct = downloading ? Math.max(0, Math.min(99, p.percent || 0)) : (c.installed ? 100 : 0);
    const statusEl = card.querySelector('[data-role="status"]');
    const progressEl = card.querySelector('[data-role="progress"]');
    const barEl = card.querySelector('[data-role="bar"]');
    if (statusEl) {
      statusEl.textContent = downloading
        ? `${p.detail || t('v3.ui.327d59b5')} · ${pct}%`
        : (c.installed ? t('js.04resourcepanel.30525667', { p0: c.bytes ? ' · ' + fmtBytes(c.bytes) : '' }) : t('js.04resourcepanel.0baa01aa', { p0: c.size || '' }));
    }
    if (progressEl) progressEl.style.display = downloading ? '' : 'none';
    if (barEl) barEl.style.width = pct + '%';
  }

  async function refreshLean4Panel() {
    const summaryEl = document.getElementById('lean4-status-summary');
    if (!summaryEl || !window.api?.lean4Status) return;
    try {
      const st = await window.api.lean4Status();
      if (!st || st.ok === false) {
        summaryEl.textContent = st?.error || t('js.04resourcepanel.18960e7a');
        return;
      }
      const cfg = st.config || {};
      const setChecked = (id, v) => { const el = document.getElementById(id); if (el) el.checked = !!v; };
      const setVal = (id, v) => { const el = document.getElementById(id); if (el) el.value = v ?? ''; };
      setChecked('setting-lean4-sandbox', cfg.sandbox !== false);
      setChecked('setting-lean4-keep-warm', cfg.keepWarm !== false);
      setVal('setting-lean4-threads', cfg.threads ?? 0);
      setVal('setting-lean4-memory', cfg.memoryMB ?? 2048);
      setVal('setting-lean4-heartbeats', cfg.maxHeartbeats ?? 200000);
      setVal('setting-lean4-bin', cfg.binaryPath || '');

      const hostText = st.host?.available
        ? `${t('js.04resourcepanel.833f2b40')}${st.host.version || st.host.source}${st.host.workerWarm ? t('js.04resourcepanel.68835402') : ''}）`
        : t('js.04resourcepanel.503e8f20');
      const vmText = st.vm?.available
        ? `${t('js.04resourcepanel.42beef2f')}${st.vm.version || st.vm.source}${st.vm.workerWarm ? t('js.04resourcepanel.68835402') : ''}）`
        : st.vm?.reason === 'vm-not-ready'
          ? t('js.04resourcepanel.1fb4a418')
          : t('js.04resourcepanel.c3fd5f15');
      const threadsText = `${t('js.04resourcepanel.195b038d')}${st.effectiveThreads || 2}${t('js.04resourcepanel.8d236763')}${st.activeLocation === 'vm' ? t('ui.frontend.vm') : t('ui.frontend.host')}`;
      summaryEl.textContent = `${hostText} ｜ ${vmText} ｜ ${threadsText}`;

      const vmBtn = document.getElementById('btn-lean4-install-vm');
      if (vmBtn) vmBtn.disabled = !!(st.install?.active || st.vm?.reason === 'vm-not-ready');
      const hostBtn = document.getElementById('btn-lean4-install-host');
      if (hostBtn) hostBtn.disabled = !!st.install?.active;
    } catch (e) {
      summaryEl.textContent = t('js.04resourcepanel.fd3074a5', { p0: e?.message || e });
    }
  }

  function resourceCardHtml(m) {
    const downloading = _resActive.has(m.id);
    const p = _resProgress[m.id] || {};
    const pct = downloading ? Math.max(0, Math.min(99, p.percent || 0)) : (m.installed ? 100 : 0);
    let status;
    if (downloading) status = t('js.04resourcepanel.7b62f68a', { p0: pct, p1: p.file ? ' · ' + p.file.split(/[\\/]/).pop() : '' });
    else if (m.installed) status = t('js.04resourcepanel.c1c01c17', { p0: m.bytes ? ' · ' + fmtBytes(m.bytes) : '' });
    else status = t('js.04resourcepanel.421cc68c', { p0: m.size || '' });
    const safeId = _escResHtml(m.id);
    const action = downloading
      ? `<button class="btn-secondary btn-sm" data-res-act="cancel" data-res-id="${safeId}">${t('ui.camera.cancel')}</button>`
      : m.installed
        ? `<button class="btn-secondary btn-sm" data-res-act="delete" data-res-id="${safeId}">${t('ui.mcp.remove')}</button>`
        : `<button class="btn-secondary btn-sm" data-res-act="download" data-res-id="${safeId}"><i class="fa-solid fa-download"></i> ${t('v3.bridge.2b9d0131')}</button>`;
    return `
      <div class="res-model-card" id="res-model-${safeId}">
        <div class="res-model-info">
          <div class="res-model-name">${_escResHtml(m.label)}
            <span class="${m.required ? 'res-req' : 'res-opt'}">${m.required ? t('js.04resourcepanel.a83f091c') : t('v3.ui.53e32830')}</span>
            <span class="res-kind">${_escResHtml(RES_KIND_LABEL[m.kind] || m.kind)}</span>
          </div>
          <div class="res-model-meta" data-role="status">${_escResHtml(status)}</div>
          <div class="res-model-progress" data-role="progress" ${downloading ? '' : 'style="display:none"'}>
            <div class="res-progress-bar"><i data-role="bar" style="width:${pct}%"></i></div>
          </div>
        </div>
        <div class="res-model-actions">${action}</div>
      </div>`;
  }

  function renderResourceModels() {
    const listEl = document.getElementById('res-models-list');
    if (!listEl) return;
    if (!_resModels.length) {
      listEl.innerHTML = t('js.04resourcepanel.66cfd8fc');
      return;
    }
    listEl.innerHTML = _resModels.map(resourceCardHtml).join('');
  }

  function updateResourceModelCard(id) {
    const m = _resModels.find(x => x.id === id);
    const card = document.getElementById('res-model-' + id);
    if (!m || !card) return;
    const downloading = _resActive.has(id);
    const p = _resProgress[id] || {};
    const pct = downloading ? Math.max(0, Math.min(99, p.percent || 0)) : (m.installed ? 100 : 0);
    const statusEl = card.querySelector('[data-role="status"]');
    const progressEl = card.querySelector('[data-role="progress"]');
    const barEl = card.querySelector('[data-role="bar"]');
    if (statusEl) {
      statusEl.textContent = downloading
        ? t('js.04resourcepanel.7b62f68a', { p0: pct, p1: p.file ? ' · ' + p.file.split(/[\\/]/).pop() : '' })
        : (m.installed ? t('js.04resourcepanel.c1c01c17', { p0: m.bytes ? ' · ' + fmtBytes(m.bytes) : '' }) : t('js.04resourcepanel.421cc68c', { p0: m.size || '' }));
    }
    if (progressEl) progressEl.style.display = downloading ? '' : 'none';
    if (barEl) barEl.style.width = pct + '%';
  }
