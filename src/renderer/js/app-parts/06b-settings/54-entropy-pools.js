  (() => {
    const section = document.getElementById('entropy-pools-settings');
    const panel = section.closest('.settings-panel');
    const select = section.querySelector('select');
    const form = section.querySelector('form');
    const status = section.querySelector('[role="status"]');
    const sources = section.querySelector('ul');
    const activity = section.querySelector('[data-pool-activity]');
    const grid = activity.querySelector('[data-pool-grid]');
    const live = activity.querySelector('[data-pool-live]');
    const testButton = form.querySelector('[data-pool-test]');
    const removeButton = form.querySelector('[data-pool-remove]');
    const label = (key, fallback, args) => t('ui.entropy.' + key, fallback, args);
    const rpc = (action, args) => window.api.backendRequest('entropy:request', action, args);
    let saved = {}, id = '', draft = false, busy = false, generation = 0;
    let timer, polling = false, lastActivity = '';

    const sourceName = source => source.device || ({
      os: label('os', t('ui.entropy.os')), drand: 'drand Quicknet',
      hardware: label('hardware', t('ui.entropy.hardware')), device: label('deviceShort', t('ui.entropy.deviceShort')),
    })[source.kind];
    const sampleStatus = source => source.status === 'used' ? label('used', t('js.54entropypools.c3e6db26')) : label('unavailable', t('js.54entropypools.e4b648cc'));
    const deviceColors = ['#159c88', '#2a8eb0', '#71883b', '#987535', '#b65d79', '#8162ba'];

    function markSource(element, source, devices) {
      element.dataset.entropyKind = source.kind;
      element.dataset.used = String(source.status === 'used');
      if (source.device) element.style.setProperty('--entropy-color', deviceColors[devices.indexOf(source.device)]);
    }

    function drawReport(report) {
      const devices = (report?.sources || []).map(source => source.device).filter(Boolean);
      sources.replaceChildren(...(report?.sources || []).map(source => {
        const item = document.createElement('li');
        const title = document.createElement('strong');
        const detail = document.createElement('small');
        markSource(item, source, devices);
        title.textContent = sourceName(source);
        detail.textContent = sampleStatus(source);
        if (source.round) detail.textContent += ' · #' + source.round;
        item.append(title, detail);
        return item;
      }));
    }

    function drawActivity(rawReports) {
      const reports = Array.isArray(rawReports) ? rawReports.filter(r => r && typeof r === 'object') : [];
      const key = JSON.stringify(reports);
      if (key === lastActivity) return;
      lastActivity = key;
      const last = reports.at(-1);
      drawReport(last);
      window.dispatchEvent(new CustomEvent('cibyp:entropy-sample', {
        detail: {
          source: saved.source || 'csprng',
          activePoolId: saved.activePoolId || '',
          pools: saved.pools || [],
          sources: Array.isArray(last?.sources) ? last.sources : [],
        },
      }));
      activity.querySelector('[data-pool-empty]').hidden = reports.length > 0;
      grid.replaceChildren(...reports.slice().reverse().map(report => {
        const row = document.createElement('div');
        const time = document.createElement('time');
        time.dateTime = new Date(report.time || Date.now()).toISOString();
        time.textContent = new Date(report.time || Date.now()).toLocaleTimeString();
        row.append(time);
        const reportSources = Array.isArray(report.sources) ? report.sources : [];
        const devices = reportSources.map(source => source.device).filter(Boolean);
        for (const source of reportSources) {
          const cell = document.createElement('span');
          markSource(cell, source, devices);
          cell.title = [sourceName(source), sampleStatus(source), source.round && '#' + source.round].filter(Boolean).join(' · ');
          cell.setAttribute('role', 'img');
          cell.setAttribute('aria-label', cell.title);
          row.append(cell);
        }
        return row;
      }));
    }

    const devices = () => [...new Set(form.elements.device.value.split(/\r?\n/).map(value => value.trim()).filter(Boolean))];
    function deviceCount() {
      section.querySelector('[data-entropy-device-count]').textContent = label('deviceCount', t('js.54entropypools.9c4745c1'), { count: devices().length });
    }

    function render() {
      const pools = saved.pools || [];
      select.replaceChildren(...pools.map(pool => new Option(pool.name, pool.id)));
      if (draft || !pools.length) select.add(new Option(label('none', t('js.54entropypools.c8ca67e2')), ''));
      select.value = draft ? '' : id;
      const pool = pools.find(pool => pool.id === id);
      form.hidden = !draft && !pool;
      form.elements.poolName.value = pool?.name || '';
      form.elements.drand.checked = pool?.drand === true;
      form.elements.hardware.checked = pool?.hardware === true;
      form.elements.device.value = (pool?.devices || (pool?.device ? [pool.device] : [])).join('\n');
      deviceCount();
      activity.hidden = !pool || draft;
      form.elements.active.checked = saved.source === 'pool' && Boolean(id) && saved.activePoolId === id;
      document.querySelectorAll('.entropy-mode-btn').forEach(button =>
        button.classList.toggle('active', button.dataset.source === (saved.source || 'csprng')));
      document.getElementById('entropy-trng-settings').style.display =
        saved.source === 'trng' || pools.some(pool => pool.hardware) ? '' : 'none';
      window.dispatchEvent(new CustomEvent('cibyp:entropy-sample', {
        detail: {
          source: saved.source || 'csprng',
          activePoolId: saved.activePoolId || '',
          pools,
          sources: [],
        },
      }));
      fields();
    }

    function fields() {
      const pool = (saved.pools || []).some(pool => pool.id === id);
      section.querySelectorAll('button, input, select, textarea').forEach(control => { control.disabled = busy; });
      testButton.disabled = busy || !pool;
      removeButton.disabled = busy || !pool;
      section.querySelector('[data-pool-new]').disabled = busy || (saved.pools || []).length >= 8;
    }

    async function refreshReport() {
      const requestId = ++generation;
      if (draft || !id) { drawActivity([]); return; }
      const reports = await rpc('activity', { id });
      if (requestId === generation) drawActivity(reports);
    }

    const page = section.closest('.page');
    const visible = () => !document.hidden && panel.classList.contains('active') && page.classList.contains('active');
    function schedule() {
      clearTimeout(timer);
      if (!visible() || polling || draft || !id) return;
      timer = setTimeout(async () => {
        if (!visible() || busy || draft || !id) { schedule(); return; }
        polling = true;
        try {
          if (live.checked) await rpc('test', { id });
          await refreshReport();
        } catch (error) {
          if (live.checked) status.textContent = label('error', t('js.54entropypools.7661db78')) + ' · ' + (error.message || error);
        } finally {
          polling = false;
          schedule();
        }
      }, live.checked ? 5000 : 1800);
    }
    live.addEventListener('change', schedule);
    document.addEventListener('visibilitychange', schedule);
    form.elements.device.addEventListener('input', deviceCount);

    async function work(task) {
      if (busy) return;
      busy = true;
      fields();
      try {
        await task();
      } catch (error) {
        status.textContent = label('error', t('js.54entropypools.7661db78')) + ' · ' + (error.message || error);
      } finally {
        busy = false;
        fields();
        schedule();
      }
    }

    async function load() {
      saved = (await readSettings()).entropy || {};
      const pools = saved.pools || [];
      if (!pools.some(pool => pool.id === id)) id = saved.activePoolId || pools[0]?.id || '';
      render();
      await refreshReport();
    }

    async function save(pools, activePoolId) {
      saved = await rpc('save', { pools, activePoolId });
      draft = false;
      if (!pools.some(pool => pool.id === id)) id = saved.activePoolId || pools[0]?.id || '';
      render();
      await refreshReport();
      status.textContent = label('saved', t('js.54entropypools.60303886'));
    }

    select.addEventListener('change', () => {
      id = select.value;
      draft = false;
      live.checked = false;
      status.textContent = '';
      render();
      void work(refreshReport);
    });
    section.querySelector('[data-pool-new]').addEventListener('click', () => {
      id = '';
      draft = true;
      live.checked = false;
      status.textContent = '';
      render();
      drawActivity([]);
      schedule();
      form.elements.poolName.focus();
    });
    form.addEventListener('submit', event => {
      event.preventDefault();
      void work(async () => {
        const paths = devices();
        if (paths.length > 6 || paths.some(path => !/^\/dev\/[a-z\d/_-]{1,160}$/i.test(path))) {
          status.textContent = label('invalidDevices', t('js.54entropypools.b569c09a'));
          return;
        }
        const previous = id;
        if (draft) id = 'pool-' + Array.from(crypto.getRandomValues(new Uint8Array(12)), byte =>
          byte.toString(16).padStart(2, '0')).join('');
        const pool = { id, devices: paths, name: form.elements.poolName.value.trim(),
          drand: form.elements.drand.checked, hardware: form.elements.hardware.checked };
        if (!pool.name) { form.elements.poolName.focus(); return; }
        const pools = [...(saved.pools || [])];
        const index = pools.findIndex(item => item.id === id);
        if (index < 0) pools.push(pool);
        else pools[index] = pool;
        const active = saved.source === 'pool' ? saved.activePoolId : '';
        try { await save(pools, form.elements.active.checked ? id : active === id ? '' : active); }
        catch (error) { id = previous; throw error; }
      });
    });
    testButton.addEventListener('click', () => void work(async () => {
      status.textContent = label('testing', t('js.54entropypools.3871488f'));
      await rpc('test', { id });
      await refreshReport();
      status.textContent = label('tested', t('js.54entropypools.90d054b2'));
    }));
    removeButton.addEventListener('click', () => void work(async () => {
      const active = saved.source === 'pool' ? saved.activePoolId : '';
      await save(saved.pools.filter(pool => pool.id !== id), active === id ? '' : active);
    }));
    document.querySelectorAll('.entropy-mode-btn').forEach(button => button.addEventListener('click', () => {
      saved = { ...saved, source: button.dataset.source };
      if (!form.hidden) form.elements.active.checked = false;
    }));
    new MutationObserver(() => {
      if (visible()) void work(load);
      else schedule();
    }).observe(panel, { attributes: true, attributeFilter: ['class'] });
    new MutationObserver(() => {
      if (!visible()) live.checked = false;
      schedule();
    }).observe(page, { attributes: true, attributeFilter: ['class'] });
  })();
