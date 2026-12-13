  async function startModelDownload(id) {
    if (!window.api?.voiceModelsDownload || _resActive.has(id)) return;
    _resActive.add(id);
    _resProgress[id] = { percent: 0 };
    updateResourceModelCard(id);
    try {
      const r = await window.api.voiceModelsDownload(id);
      if (r?.ok) window.showToast('模型下载完成', 'success', 2500);
      else if (r?.error && r.error !== '已取消' && !/取消/.test(r.error)) {
        window.showToast('下载失败: ' + r.error, 'error', 5000);
      }
    } catch (e) {
      window.showToast('下载失败: ' + e.message, 'error', 5000);
    } finally {
      _resActive.delete(id);
      delete _resProgress[id];
      await refreshResourcePanel();
      await refreshVoiceGate();
      await refreshVoiceModelStatus();
    }
  }

  async function downloadAllRequiredModels() {
    if (_resDownloadingAll) return;
    _resDownloadingAll = true;
    const btn = document.getElementById('btn-res-download-all');
    if (btn) { btn.disabled = true; btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> 下载中…'; }
    try {
      const pending = _resModels.filter(m => m.required && !m.installed);
      for (const m of pending) {
        await startModelDownload(m.id);
        await refreshResourcePanel();
      }
      if (pending.length === 0) window.showToast('必需模型均已下载', 'info', 2500);
    } finally {
      _resDownloadingAll = false;
      if (btn) { btn.disabled = false; btn.innerHTML = '<i class="fa-solid fa-download"></i> 下载全部必需模型'; }
      await refreshResourcePanel();
    }
  }

  function initResourceDownloads() {
    if (_resBound) return;
    _resBound = true;
    document.getElementById('setting-res-mirror')?.addEventListener('change', async (e) => {
      await window.api.voiceModelsSetMirror(e.target.value);
    });
    document.getElementById('btn-res-choose-dir')?.addEventListener('click', async () => {
      const r = await window.api.voiceModelsChooseDir();
      if (r && r.ok) {
        await refreshResourcePanel();
        await refreshVoiceGate();
      }
    });
    document.getElementById('btn-res-open-dir')?.addEventListener('click', () => {
      const dir = document.getElementById('setting-res-dir')?.value;
      window.api.voiceModelsOpenDir(dir || undefined);
    });
    document.getElementById('btn-res-download-all')?.addEventListener('click', () => downloadAllRequiredModels());
    document.getElementById('res-models-list')?.addEventListener('click', async (e) => {
      const btn = e.target.closest('button[data-res-act]');
      if (!btn) return;
      const id = btn.dataset.resId;
      const act = btn.dataset.resAct;
      if (act === 'download') await startModelDownload(id);
      else if (act === 'cancel') await window.api.voiceModelsCancel(id);
      else if (act === 'delete') {
        const confirmed = window.api.confirmSensitive
          ? await window.api.confirmSensitive('确定删除该语音模型文件吗？')
          : window.confirm('确定删除该语音模型文件吗？');
        if (!confirmed) return;
        const r = await window.api.voiceModelsDelete(id);
        if (r && r.ok === false) window.showToast(r.error || '删除失败', 'error');
        await refreshResourcePanel();
        await refreshVoiceGate();
      }
    });
    window.api.onVoiceModelsProgress?.((p) => {
      if (!p || !p.modelId) return;
      _resProgress[p.modelId] = p;
      updateResourceModelCard(p.modelId);
    });

    // 可选运行时组件（Code-OSS / FFmpeg / OCR / Tor / CJK 字体）
    const startComponentDownload = async (id) => {
      if (!window.api?.componentsDownload || _compActive.has(id)) return;
      _compActive.add(id);
      _compProgress[id] = { percent: 0, detail: '准备下载…' };
      updateComponentCard(id);
      try {
        const r = await window.api.componentsDownload(id);
        if (r?.ok) {
          window.showToast('组件安装完成', 'success', 2800);
          if (id === 'ui-fonts') await applyManagedUiFonts();
        } else if (r?.error && r.error !== '已取消' && !/取消/.test(r.error)) {
          window.showToast('组件下载失败: ' + r.error, 'error', 5000);
        }
      } catch (e) {
        window.showToast('组件下载失败: ' + e.message, 'error', 5000);
      } finally {
        _compActive.delete(id);
        delete _compProgress[id];
        await refreshComponentsPanel();
      }
    };
    window.startComponentDownload = startComponentDownload;

    document.getElementById('res-components-list')?.addEventListener('click', async (e) => {
      const btn = e.target.closest('button[data-comp-act]');
      if (!btn) return;
      const id = btn.dataset.compId;
      const act = btn.dataset.compAct;
      if (act === 'download') await startComponentDownload(id);
      else if (act === 'cancel') await window.api.componentsCancel(id);
      else if (act === 'delete') {
        const confirmed = window.api.confirmSensitive
          ? await window.api.confirmSensitive('确定删除该可选组件吗？删除后可随时重新下载。')
          : window.confirm('确定删除该可选组件吗？删除后可随时重新下载。');
        if (!confirmed) return;
        const r = await window.api.componentsDelete(id);
        if (r && r.ok === false) window.showToast(r.error || '删除失败', 'error');
        if (id === 'ui-fonts') await applyManagedUiFonts();
        await refreshComponentsPanel();
      }
    });

    window.api.onComponentsProgress?.((p) => {
      if (!p || !p.componentId) return;
      if (p.phase === 'done' || p.phase === 'error') {
        _compActive.delete(p.componentId);
        delete _compProgress[p.componentId];
        refreshComponentsPanel().catch(() => {});
        if (p.phase === 'done' && p.componentId === 'ui-fonts') {
          applyManagedUiFonts().catch(() => {});
        }
        return;
      }
      _compActive.add(p.componentId);
      _compProgress[p.componentId] = p;
      updateComponentCard(p.componentId);
    });

    // 启动时自动注入已按需下载的 CJK UI 字体
    applyManagedUiFonts().catch(() => {});

    // Lean 4 沙箱配置与一键托管安装
    const saveLean4Settings = async () => {
      if (!window.api?.lean4Request) return;
      const patch = {
        sandbox: document.getElementById('setting-lean4-sandbox')?.checked !== false,
        keepWarm: document.getElementById('setting-lean4-keep-warm')?.checked !== false,
        threads: parseInt(document.getElementById('setting-lean4-threads')?.value || '0', 10) || 0,
        memoryMB: parseInt(document.getElementById('setting-lean4-memory')?.value || '2048', 10) || 2048,
        maxHeartbeats: parseInt(document.getElementById('setting-lean4-heartbeats')?.value || '200000', 10) || 200000,
        binaryPath: (document.getElementById('setting-lean4-bin')?.value || '').trim(),
      };
      const statusEl = document.getElementById('lean4-action-status');
      try {
        await window.api.lean4Request('configure', patch);
        if (statusEl) statusEl.textContent = 'Lean 4 参数已保存并应用';
        if (typeof refreshLean4Panel === 'function') await refreshLean4Panel();
      } catch (e) {
        if (statusEl) statusEl.textContent = '保存失败: ' + (e?.message || e);
      }
    };
    ['setting-lean4-sandbox', 'setting-lean4-keep-warm', 'setting-lean4-threads', 'setting-lean4-memory', 'setting-lean4-heartbeats', 'setting-lean4-bin'].forEach((id) => {
      document.getElementById(id)?.addEventListener('change', () => { saveLean4Settings().catch(() => {}); });
    });

    const runLean4Install = async (location) => {
      const statusEl = document.getElementById('lean4-action-status');
      const hostBtn = document.getElementById('btn-lean4-install-host');
      const vmBtn = document.getElementById('btn-lean4-install-vm');
      if (hostBtn) hostBtn.disabled = true;
      if (vmBtn) vmBtn.disabled = true;
      if (statusEl) statusEl.textContent = location === 'vm' ? '正在虚拟机中下载并安装 Lean 4…' : '正在本机下载并安装 Lean 4…';
      try {
        const res = await window.api.lean4Install({ location });
        if (res?.ok) {
          if (statusEl) statusEl.textContent = `Lean 4 (${location === 'vm' ? '虚拟机' : '本机'}) 安装完成`;
          window.showToast?.('Lean 4 工具链安装完成', 'success', 3000);
        } else {
          if (statusEl) statusEl.textContent = '安装失败: ' + (res?.error || '未知错误');
          window.showToast?.('Lean 4 安装失败: ' + (res?.error || '未知错误'), 'error', 5000);
        }
      } catch (e) {
        if (statusEl) statusEl.textContent = '安装异常: ' + (e?.message || e);
      } finally {
        if (typeof refreshLean4Panel === 'function') await refreshLean4Panel();
      }
    };
    document.getElementById('btn-lean4-install-host')?.addEventListener('click', () => runLean4Install('host'));
    document.getElementById('btn-lean4-install-vm')?.addEventListener('click', () => runLean4Install('vm'));
    document.getElementById('btn-lean4-restart')?.addEventListener('click', async () => {
      const statusEl = document.getElementById('lean4-action-status');
      try {
        await window.api.lean4Request('restart');
        if (statusEl) statusEl.textContent = '已重启 Lean 4 常驻 Worker';
        if (typeof refreshLean4Panel === 'function') await refreshLean4Panel();
      } catch (e) {
        if (statusEl) statusEl.textContent = '重启失败: ' + (e?.message || e);
      }
    });
    window.api.onLean4InstallProgress?.((p) => {
      const statusEl = document.getElementById('lean4-action-status');
      if (!statusEl || !p) return;
      if (p.stage === 'downloading') statusEl.textContent = `正在下载 Lean 4 (${p.location || ''}) ${p.percent ?? 0}%…`;
      else if (p.stage === 'extracting') statusEl.textContent = `正在解压并配置 Lean 4 (${p.location || ''})…`;
      else if (p.stage === 'ready') statusEl.textContent = 'Lean 4 安装就绪';
      else if (p.stage === 'error') statusEl.textContent = '安装失败: ' + (p.error || '');
    });
    // 语音设置页「前往资源下载」
    document.getElementById('btn-voice-goto-resources')?.addEventListener('click', () => {
      // openSettingsTab 定义在命令面板 IIFE 内，通过 window 暴露；不可用时直接激活面板兜底
      if (typeof window.openSettingsTab === 'function') {
        window.openSettingsTab('resources');
        return;
      }
      if (typeof window.activateSettingsTab === 'function' && window.activateSettingsTab('resources')) return;
      document.querySelectorAll('.settings-tab').forEach(b => b.classList.toggle('active', b.dataset.tab === 'resources'));
      document.querySelectorAll('.settings-panel').forEach(p => p.classList.toggle('active', p.dataset.tab === 'resources'));
      if (typeof refreshResourcePanel === 'function') refreshResourcePanel().catch(() => {});
    });
  }
