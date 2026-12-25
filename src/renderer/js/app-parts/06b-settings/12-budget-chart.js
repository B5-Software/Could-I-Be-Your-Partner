  async function refreshBudgetStatus(budget) {
    const statusEl = document.getElementById('budget-status');
    if (!statusEl) return;
    try {
      // 使用新的 budget:getStatus API（后端已根据价格表+峰谷价计算好）
      const st = await window.api.budgetGetStatus();
      for (const [id, used, limit] of [['setting-llm-usage', st.daily?.tokensUsed, st.daily?.tokenLimit],
        ['setting-img-usage', st.daily?.imagesUsed, st.daily?.imageLimit]]) {
        const hint = document.getElementById(id);
        if (hint) {
          hint.textContent = t('js.12budgetchart.a193aabd', { p0: used || 0, p1: limit > 0 ? ' / ' + limit : '' });
          hint.classList.toggle('warning', limit > 0 && used >= limit * 0.8);
        }
      }
      const fmt = (v) => `$${(Number(v) || 0).toFixed(4)}`;
      const fmtLimit = (v) => `$${(Number(v) || 0).toFixed(2)}`;
      const renderSection = (title, info) => {
        const limit = info.limitUSD > 0;
        const pct = info.pct;
        const barColor = info.level === 'danger' ? '#f44336' : (info.level === 'warn' ? '#ff9800' : 'var(--accent)');
        return `
          <div style="margin-bottom:12px">
            <div style="display:flex;justify-content:space-between;margin-bottom:4px;font-weight:600">
              <span>${title}</span><span style="color:${barColor}">${fmt(info.costUSD)}${limit ? ` / ${fmtLimit(info.limitUSD)} (${pct.toFixed(1)}%)` : t('js.12budgetchart.55148269')}</span>
            </div>
            ${limit ? `<div style="height:6px;background:var(--border);border-radius:3px;overflow:hidden;margin-bottom:6px"><div style="height:100%;width:${pct}%;background:${barColor};transition:width 0.3s"></div></div>` : ''}
            <div style="font-size:11px;color:var(--text-secondary);display:grid;grid-template-columns:1fr 1fr;gap:2px 12px">
              <span>${t('v3.bridge.e8850440')} ${fmt(info.inputCost)}</span>
              <span>${t('v3.bridge.ded698ae')} ${fmt(info.outputCost)}</span>
              <span>${t('js.12budgetchart.37ec7f1b')} ${fmt(info.cacheReadCost)}</span>
              <span>${t('js.12budgetchart.6d103bdf')} ${fmt(info.cacheWriteCost)}</span>
            </div>
          </div>
        `;
      };
      const peak = st?.peakHours || {};
      const peakBadge = peak.enabled ? `<span style="font-size:10px;color:var(--text-tertiary);margin-left:6px">${t('html.index.e4cde8eb')} ${peak.start}-${peak.end}</span>` : '';
      statusEl.innerHTML = `
        ${renderSection(t('js.12budgetchart.90f78b21') + peakBadge, st?.daily || {})}
        ${st?.weekly ? renderSection(t('js.12budgetchart.0f3a96bc'), st.weekly) : ''}
        ${renderSection(t('js.12budgetchart.677afc63'), st?.monthly || {})}
      `;
      // 同步刷新图表区域（若存在）
      const activePeriod = document.querySelector('.budget-period-btn.active');
      if (activePeriod) loadBudgetChart(activePeriod.dataset.period);
    } catch (e) {
      statusEl.innerHTML = `<span style="color:var(--danger)">${t('v3.bridge.f6b7a41e')}: ${e.message}</span>`;
    }
  }

  // 预算统计图表：渲染卡片 + 柱状图 + 圆环占比
  async function loadBudgetChart(period) {
    const summaryEl = document.getElementById('budget-chart-summary');
    const chartEl = document.getElementById('budget-chart');
    const ringsEl = document.getElementById('budget-rings');
    if (!summaryEl || !chartEl || !ringsEl) return;
    try {
      const [status, usage] = await Promise.all([
        window.api.budgetGetStatus(),
        window.api.usageGetRange(period || 'daily')
      ]);
      if (!status?.ok) {
        summaryEl.innerHTML = t('js.12budgetchart.ea58a04d');
        return;
      }
      const periodInfo = status[period || 'daily'] || {};
      const periodLabels = { daily: t('v3.bridge.574cd4fb'), weekly: t('v3.bridge.e16e8248'), monthly: t('v3.bridge.389f0007') };
      const fmt = (v) => `$${(Number(v) || 0).toFixed(4)}`;
      const fmtLimit = (v) => `$${(Number(v) || 0).toFixed(2)}`;
      const hasLimit = periodInfo.limitUSD > 0;
      const pct = periodInfo.pct || 0;
      const barColor = periodInfo.level === 'danger' ? '#f44336' : (periodInfo.level === 'warn' ? '#ff9800' : 'var(--accent)');

      // 卡片
      const cards = [
        { label: t('js.12budgetchart.8dabb680', { p0: periodLabels[period] }), value: fmt(periodInfo.costUSD), accent: true },
        { label: t('v3.bridge.73ee33ae'), value: fmt(periodInfo.inputCost) },
        { label: t('v3.bridge.bf3dec58'), value: fmt(periodInfo.outputCost) }
      ];
      if ((periodInfo.cacheReadCost || 0) > 0) cards.push({ label: t('v3.bridge.4e35ee62'), value: fmt(periodInfo.cacheReadCost) });
      if ((periodInfo.cacheWriteCost || 0) > 0) cards.push({ label: t('v3.bridge.8112b4b6'), value: fmt(periodInfo.cacheWriteCost) });
      summaryEl.innerHTML = cards.map(c =>
        `<div class="usage-card${c.accent ? ' accent' : ''} cost">
          <div class="usage-card-label">${c.label}</div>
          <div class="usage-card-value">${c.value}</div>
        </div>`
      ).join('');

      // 柱状图（按小时或按日）
      const isHourly = usage.isHourly;
      const chartData = isHourly ? (usage.hours || []) : (usage.days || []);
      const max = Math.max(0.0001, ...chartData.map(d => d.costUSD || 0));
      if (chartData.length === 0) {
        chartEl.innerHTML = t('js.03usagestats.e8e5dcac');
      } else {
        chartEl.innerHTML = chartData.map(d => {
          const h = Math.max(2, Math.round(((d.costUSD || 0) / max) * 100));
          const label = isHourly ? `${d.hour}h` : (d.date || '').slice(5);
          const title = isHourly ? `${d.hour}:00 - ${fmt(d.costUSD)}` : `${d.date}: ${fmt(d.costUSD)}`;
          return `<div title="${title}" style="flex:1;min-width:4px;height:${h}px;background:var(--accent);border-radius:2px 2px 0 0;position:relative;">
            <div style="position:absolute;bottom:-16px;left:50%;transform:translateX(-50%);font-size:9px;opacity:0.5;white-space:nowrap;">${label}</div>
          </div>`;
        }).join('');
      }

      // 圆环占比（日/周/月三个）
      const periods = ['daily', 'weekly', 'monthly'];
      const labels = { daily: t('js.12budgetchart.15917f3b'), weekly: t('js.12budgetchart.451b8670'), monthly: t('js.12budgetchart.d9b59879') };
      ringsEl.innerHTML = periods.map(p => {
        const info = status[p] || {};
        const pPct = info.pct || 0;
        const pColor = info.level === 'danger' ? '#f44336' : (info.level === 'warn' ? '#ff9800' : 'var(--accent)');
        const r = 15.915;
        const dashArray = `${(pPct/100 * 100).toFixed(1)} ${(100 - pPct/100 * 100).toFixed(1)}`;
        return `<div style="text-align:center">
          <svg viewBox="0 0 36 36" width="64" height="64">
            <circle cx="18" cy="18" r="${r}" fill="none" stroke="var(--border)" stroke-width="3"/>
            <circle cx="18" cy="18" r="${r}" fill="none" stroke="${pColor}" stroke-width="3"
              stroke-dasharray="${dashArray}" stroke-dashoffset="0" transform="rotate(-90 18 18)" stroke-linecap="round"/>
            <text x="18" y="20" text-anchor="middle" font-size="9" fill="var(--text-primary)" font-weight="600">${pPct.toFixed(0)}%</text>
          </svg>
          <div style="font-size:11px;color:var(--text-secondary);margin-top:4px">${labels[p]}${t('js.12budgetchart.0dcf0e01')}</div>
          <div style="font-size:10px;color:var(--text-tertiary)">${fmt(info.costUSD)}${info.limitUSD > 0 ? ' / ' + fmtLimit(info.limitUSD) : ''}</div>
        </div>`;
      }).join('');
    } catch (e) {
      console.error('loadBudgetChart failed:', e);
    }
  }

  // 预算周期按钮切换
  document.querySelectorAll('.budget-period-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.budget-period-btn').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      loadBudgetChart(btn.dataset.period);
    });
  });
  // 周期设置变化时刷新图表
  document.getElementById('setting-budget-timezone')?.addEventListener('change', () => loadBudgetChart('daily'));
  document.getElementById('setting-budget-week-mode')?.addEventListener('change', () => loadBudgetChart('weekly'));
  document.getElementById('setting-budget-month-mode')?.addEventListener('change', () => loadBudgetChart('monthly'));
  loadBudgetSettings();

  // ── Terminal Settings ──
  // settings.terminal = { abortStrategy: 'kill'|'clearC'|'none', shell: 'auto'|..., customShellPath }
