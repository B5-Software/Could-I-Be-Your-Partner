  /* ==================== 设置页：资源下载（语音模型） ==================== */
  // 注意：这些状态必须用 var（函数作用域提升）。06 在文件顺序上早于 09，
  // 会在 appEntry 早期就调用 initResourceDownloads()；若用 let/const 会因 TDZ
  // 抛异常并被调用处的 try/catch 静默吞掉，导致下载按钮事件永远不会绑定。
  var RES_KIND_LABEL = { vad: 'VAD', kws: '唤醒词', stt: '语音识别', tts: '语音合成' };
  var COMP_KIND_LABEL = { ide: '桌面 IDE', media: '音视频', vision: '离线 OCR', network: '隐私网络', appearance: 'UI 字体' };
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
      if (!st || st.ok === false) throw new Error((st && st.error) || '状态读取失败');
      _resModels = st.models || [];
      const mirrorEl = document.getElementById('setting-res-mirror');
      if (mirrorEl) mirrorEl.value = st.mirror || 'cn';
      const dirEl = document.getElementById('setting-res-dir');
      if (dirEl) dirEl.value = st.dir || '';
      renderResourceModels();
    } catch (e) {
      listEl.innerHTML = `<div class="empty-state"><i class="fa-solid fa-triangle-exclamation"></i><p>读取模型状态失败：${_escResHtml(e && e.message ? e.message : e)}</p></div>`;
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
    if (downloading) status = `${p.detail || '下载中'} · ${pct}%`;
    else if (c.installed) {
      const sourceTag = c.source === 'bundled' ? '（随包内置）' : c.source === 'dev-assets' ? '（开发目录缓存）' : '';
      status = `已安装${sourceTag}${c.bytes ? ' · ' + fmtBytes(c.bytes) : ''}`;
    } else status = `未安装 · ${c.size || ''}${c.mirrorNote ? ' · ' + c.mirrorNote : ''}`;
    const deletable = c.installed && (c.source === 'managed' || c.source === 'dev-assets');
    const safeId = _escResHtml(c.id);
    const action = downloading
      ? `<button class="btn-secondary btn-sm" data-comp-act="cancel" data-comp-id="${safeId}">取消</button>`
      : deletable
        ? `<button class="btn-secondary btn-sm" data-comp-act="delete" data-comp-id="${safeId}">删除</button>`
        : c.installed
          ? `<span class="res-opt">已就绪</span>`
          : `<button class="btn-primary btn-sm" data-comp-act="download" data-comp-id="${safeId}"><i class="fa-solid fa-download"></i> 高速下载</button>`;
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
      if (!st || st.ok === false) throw new Error((st && st.error) || '组件状态读取失败');
      _resComponents = st.components || [];
      for (const c of _resComponents) {
        if (c.downloading) _compActive.add(c.id);
      }
      listEl.innerHTML = _resComponents.length
        ? _resComponents.map(componentCardHtml).join('')
        : '<div class="empty-state"><p>暂无可选组件</p></div>';
    } catch (e) {
      listEl.innerHTML = `<div class="empty-state"><i class="fa-solid fa-triangle-exclamation"></i><p>读取组件状态失败：${_escResHtml(e && e.message ? e.message : e)}</p></div>`;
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
        ? `${p.detail || '下载中'} · ${pct}%`
        : (c.installed ? `已安装${c.bytes ? ' · ' + fmtBytes(c.bytes) : ''}` : `未安装 · ${c.size || ''}`);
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
        summaryEl.textContent = st?.error || 'Lean 4 状态读取失败';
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
        ? `本机：已就绪（${st.host.version || st.host.source}${st.host.workerWarm ? ' · 常驻热池中' : ''}）`
        : '本机：未安装';
      const vmText = st.vm?.available
        ? `虚拟机：已就绪（${st.vm.version || st.vm.source}${st.vm.workerWarm ? ' · 常驻热池中' : ''}）`
        : st.vm?.reason === 'vm-not-ready'
          ? '虚拟机：未启动'
          : '虚拟机：未安装';
      const threadsText = `并行 ${st.effectiveThreads || 2} 核 · 当前执行位置：${st.activeLocation === 'vm' ? '虚拟机' : '本机'}`;
      summaryEl.textContent = `${hostText} ｜ ${vmText} ｜ ${threadsText}`;

      const vmBtn = document.getElementById('btn-lean4-install-vm');
      if (vmBtn) vmBtn.disabled = !!(st.install?.active || st.vm?.reason === 'vm-not-ready');
      const hostBtn = document.getElementById('btn-lean4-install-host');
      if (hostBtn) hostBtn.disabled = !!st.install?.active;
    } catch (e) {
      summaryEl.textContent = `Lean 4 状态读取失败：${e?.message || e}`;
    }
  }

  function resourceCardHtml(m) {
    const downloading = _resActive.has(m.id);
    const p = _resProgress[m.id] || {};
    const pct = downloading ? Math.max(0, Math.min(99, p.percent || 0)) : (m.installed ? 100 : 0);
    let status;
    if (downloading) status = `下载中 ${pct}%${p.file ? ' · ' + p.file.split(/[\\/]/).pop() : ''}`;
    else if (m.installed) status = `已下载${m.bytes ? ' · ' + fmtBytes(m.bytes) : ''}`;
    else status = `未下载 · ${m.size || ''}`;
    const safeId = _escResHtml(m.id);
    const action = downloading
      ? `<button class="btn-secondary btn-sm" data-res-act="cancel" data-res-id="${safeId}">取消</button>`
      : m.installed
        ? `<button class="btn-secondary btn-sm" data-res-act="delete" data-res-id="${safeId}">删除</button>`
        : `<button class="btn-secondary btn-sm" data-res-act="download" data-res-id="${safeId}"><i class="fa-solid fa-download"></i> 下载</button>`;
    return `
      <div class="res-model-card" id="res-model-${safeId}">
        <div class="res-model-info">
          <div class="res-model-name">${_escResHtml(m.label)}
            <span class="${m.required ? 'res-req' : 'res-opt'}">${m.required ? '必需' : '可选'}</span>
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
      listEl.innerHTML = '<div class="empty-state"><p>暂无模型清单</p></div>';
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
        ? `下载中 ${pct}%${p.file ? ' · ' + p.file.split(/[\\/]/).pop() : ''}`
        : (m.installed ? `已下载${m.bytes ? ' · ' + fmtBytes(m.bytes) : ''}` : `未下载 · ${m.size || ''}`);
    }
    if (progressEl) progressEl.style.display = downloading ? '' : 'none';
    if (barEl) barEl.style.width = pct + '%';
  }
