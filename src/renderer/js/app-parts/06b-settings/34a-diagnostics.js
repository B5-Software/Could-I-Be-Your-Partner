  // The overlay and process table share one sampler. No timers on a hidden or idle window.
  (() => {
    const byId = id => document.getElementById(id);
    const api = window.desktopDiagnostics;
    const overlay = byId('debug-overlay');
    const dialog = byId('debug-task-manager');
    const position = byId('debug-position');
    const period = byId('debug-period');
    const controls = [...document.querySelectorAll('[data-debug-stat]')];
    const storeKey = 'cibyp.performance-overlay';
    let saved;
    try { saved = JSON.parse(localStorage.getItem(storeKey)); } catch { /* optional */ }
    const restoreSelect = (el, value) => {
      if ([...el.options].some(option => option.value === value)) el.value = value;
    };
    restoreSelect(position, saved?.position);
    restoreSelect(period, saved?.period);
    byId('debug-desktop-only').hidden = !!api;
    for (const id of ['debug-devtools','debug-processes','debug-cpu','debug-memory']) {
      byId(id).disabled = !api;
    }
    for (const el of controls) {
      el.checked = !el.disabled && saved?.[el.dataset.debugStat] === true;
    }

    let timer, raf, lastFrame, frames, sampling = false, paused = false;
    let snapshot = null;
    let sort = 'memory';
    let direction = -1;
    const show = (key, text) => {
      overlay.querySelector('[data-stat="' + key + '"] b').textContent = text;
    };
    const memoryText = kib => (kib / 1024).toFixed(1) + ' MiB';
    const cpuText = cpu => cpu.toFixed(1) + '%';
    const names = () => ({
      Browser: t('ui.debug.main'),
      MainWindow: t('ui.debug.window'),
      Tab: t('ui.debug.renderer'),
      GPU: 'GPU',
      Utility: t('ui.debug.utility'),
      Backend: 'CIBYP',
    });

    function drawTable() {
      if (!dialog.open || !snapshot) return;
      const labels = names();
      const {processes, privateMemory} = snapshot;
      byId('debug-count').textContent = t('ui.debug.count', {count: processes.length});
      byId('debug-total-cpu').textContent = 'CPU ' + cpuText(snapshot.cpu);
      byId('debug-total-memory').textContent = 'RAM ' + memoryText(snapshot.memory);
      byId('debug-task-info').textContent = privateMemory
        ? t('ui.debug.private')
        : t('ui.debug.rss');
      for (const button of dialog.querySelectorAll('[data-sort]')) {
        const th = button.closest('th');
        if (button.dataset.sort === sort) th.setAttribute('aria-sort', direction === -1 ? 'descending' : 'ascending');
        else th.removeAttribute('aria-sort');
      }
      const rows = [...processes].sort((a,b) => direction * (a[sort] - b[sort]) || a.pid - b.pid);
      const tbody = dialog.querySelector('tbody');
      for (let i = 0; i < rows.length; i++) {
        const item = rows[i];
        const row = tbody.rows[i] || tbody.insertRow();
        const name = labels[item.type] || item.type;
        const values = [
          item.name ? name + ' · ' + item.name : name, String(item.pid), cpuText(item.cpu),
          memoryText(item.memory), memoryText(item.peak),
        ];
        values.forEach((value, index) => {
          const cell = row.cells[index] || row.insertCell();
          if (cell.textContent !== value) cell.textContent = value;
        });
      }
      while (tbody.rows.length > rows.length) tbody.deleteRow(-1);
    }

    const needsMetrics = () => api && !document.hidden &&
      ((dialog.open && !paused) || byId('debug-cpu').checked || byId('debug-memory').checked);
    async function sample() {
      if (sampling || !needsMetrics()) return;
      sampling = true;
      try {
        const data = await api.sample();
        if (!needsMetrics()) return;
        const processes = Array.isArray(data?.processes) ? data.processes : [];
        const cpu = processes.reduce((sum, item) => sum + (Number(item?.cpu) || 0), 0);
        const memory = processes.reduce((sum, item) => sum + (Number(item?.memory) || 0), 0);
        show('cpu', cpuText(cpu));
        show('memory', memoryText(memory));
        if (dialog.open && !paused) {
          snapshot = { ...data, processes, cpu, memory };
          drawTable();
        }
      } catch (error) {
        show('cpu', '—');
        show('memory', '—');
        if (dialog.open) byId('debug-task-info').textContent = error.message;
      } finally {
        sampling = false;
      }
    }
    function frame() {
      frames++;
      raf = requestAnimationFrame(frame);
    }
    function tick() {
      if (frames) {
        const now = performance.now();
        const ms = (now - lastFrame) / frames;
        show('fps', String(Math.round(1000 / ms)));
        show('frame', ms.toFixed(1));
        lastFrame = now;
        frames = 0;
      }
      void sample();
    }
    function stop() {
      cancelAnimationFrame(raf);
      clearInterval(timer);
      frames = 0;
    }
    function sync() {
      stop();
      overlay.dataset.position = position.value;
      for (const el of controls) {
        overlay.querySelector('[data-stat="' + el.dataset.debugStat + '"]').hidden = !el.checked;
      }
      overlay.hidden = !controls.some(el => el.checked);
      if (document.hidden || (overlay.hidden && !needsMetrics())) return;
      if (byId('debug-fps').checked || byId('debug-frame').checked) {
        lastFrame = performance.now();
        raf = requestAnimationFrame(frame);
      }
      void sample();
      timer = setInterval(tick, Number(period.value) * 1000);
    }
    for (const el of [...controls, position, period]) {
      el.addEventListener('change', () => {
        const prefs = {position:position.value, period:period.value};
        for (const control of controls) prefs[control.dataset.debugStat] = control.checked;
        try { localStorage.setItem(storeKey, JSON.stringify(prefs)); } catch { /* optional */ }
        sync();
      });
    }
    byId('debug-devtools').addEventListener('click', () => {
      api.openDevTools().catch(error => showToast(error.message, 'error'));
    });
    function setPaused(value) {
      paused = value;
      byId('debug-pause').textContent = paused
        ? t('ui.debug.resume') : t('ui.debug.pause');
      sync();
    }
    byId('debug-processes').addEventListener('click', () => {
      dialog.showModal();
      setPaused(false);
    });
    byId('debug-pause').addEventListener('click', () => setPaused(!paused));
    dialog.addEventListener('close', () => {
      snapshot = null;
      dialog.querySelector('tbody').replaceChildren();
      sync();
    });
    for (const button of dialog.querySelectorAll('[data-sort]')) {
      button.addEventListener('click', () => {
        direction = sort === button.dataset.sort ? -direction : -1;
        sort = button.dataset.sort;
        drawTable();
      });
    }
    document.addEventListener('visibilitychange', sync);
    window.addEventListener('pagehide', stop);
    sync();
  })();
