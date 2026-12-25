  let budgetMiniGeneration = 0;
  async function refreshBudgetMiniBars() {
    const generation = ++budgetMiniGeneration;
    try {
      const st = await window.api.budgetGetStatus();
      if (!st?.ok) return;
      const daily = st.daily || {};
      const monthly = st.monthly || {};
      // 三种模式的预算小条使用同一份数据（按当日总花费）
      const targets = [{ id: 'chat-budget-mini-bar', agent }, { id: 'code-budget-mini-bar', agent: codeAgent }, { id: 'babe-budget-mini-bar', agent: babeAgent }];
      const states = await Promise.all(targets.map(({ agent: a }) => window.api.subscriptionUsage(a?._llmOptions?.() || {})));
      if (generation !== budgetMiniGeneration) return;
      for (const [index, { id }] of targets.entries()) {
        const el = document.getElementById(id);
        if (!el) continue;
        const subscription = states[index];
        window.api.webControlPushSubscriptionUsage?.({ ...subscription, mode: ['chat', 'code', 'babe'][index] });
        if (subscription?.subscription) {
          el.style.display = '';
          const fill = el.querySelector('.bmb-fill'); const label = el.querySelector('.bmb-cost');
          if (subscription.indicator) {
            if (label) label.textContent = subscription.indicator.text;
            if (fill) fill.style.width = subscription.indicator.pct + '%';
            el.title = subscription.indicator.title;
            el.dataset.level = subscription.indicator.level;
            continue;
          }
          const quota = subscription.selected;
          let pct = 0;
          if (subscription.mode === 'api-equivalent') {
            const equivalent = subscription.equivalent;
            const known = equivalent && (equivalent.pricedRequests > 0 || equivalent.unknownRequests === 0);
            const limit = subscription.equivalentLimitUSD;
            pct = known && limit > 0 ? equivalent.costUSD / limit * 100 : 0;
            if (label) label.textContent = known ? `${chatGPTText(t('panel.usage.equivalent'))} $${equivalent.costUSD.toFixed(4)}${limit > 0 ? ' / $' + limit.toFixed(2) : ''}${equivalent.unknownRequests > 0 ? ' *' : ''}` : chatGPTText(t('js.05budgetminibars.e5906b04'));
            el.title = chatGPTText(t('js.05budgetminibars.4a2e7050')) + (equivalent?.unknownRequests > 0 ? '\n' + chatGPTText(t('js.05budgetminibars.84527a62')) : '');
          } else if (quota) {
            pct = quota.usedPercent;
            const period = chatGPTText(quota.period === '5hour' ? t('panel.usage.5hour') : quota.period === 'weekly' ? t('panel.usage.weekly') : quota.period === 'monthly' ? t('panel.usage.monthly') : t('panel.usage.other'));
            if (label) label.textContent = `${period} · ${(100 - pct).toFixed(0)}% ${chatGPTText(t('panel.usage.remaining'))}`;
            el.title = `${quota.label} · ${period}${quota.resetsAt ? '\n' + chatGPTText(t('panel.usage.reset')) + ': ' + new Date(quota.resetsAt).toLocaleString() : ''}`;
          } else {
            if (label) label.textContent = chatGPTText(t('panel.usage.unavailable'));
            el.title = subscription.error || chatGPTText(t('js.05budgetminibars.03f7cc8a'));
          }
          if (fill) fill.style.width = Math.max(0, Math.min(100, pct)) + '%';
          el.dataset.level = pct >= 100 ? 'danger' : pct >= 80 ? 'warn' : 'normal';
          continue;
        }
        const cost = daily.costUSD || 0;
        const limit = daily.limitUSD || 0;
        // 仅在 (有限额) 或 (已花费 > 0) 时显示
        if (limit > 0 || cost > 0) {
          el.style.display = '';
          el.dataset.level = daily.level || 'normal';
          const fill = el.querySelector('.bmb-fill');
          const costEl = el.querySelector('.bmb-cost');
          if (fill) fill.style.width = `${Math.min(100, daily.pct || 0)}%`;
          if (costEl) {
            const fmtCost = cost >= 0.01 ? `$${cost.toFixed(4)}` : `$${cost.toFixed(6)}`;
            costEl.textContent = limit > 0 ? `${fmtCost} / $${limit.toFixed(2)}` : fmtCost;
          }
          // title 包含今日/本月详情
          const peakTag = (st.peakHours?.enabled) ? t('js.05budgetminibars.2981c7f8', { p0: st.peakHours.start, p1: st.peakHours.end }) : '';
          el.title = t('js.05budgetminibars.d33b24e9', { p0: cost.toFixed(4), p1: limit > 0 ? ` / $${limit.toFixed(2)}` : '', p2: (monthly.costUSD || 0).toFixed(4), p3: peakTag });
        } else {
          el.style.display = 'none';
        }
      }
    } catch (_) { /* 静默失败：不影响主流程 */ }
  }
  // 启动时和每 5 秒刷新一次（实时性，但又不至于过频）
  refreshBudgetMiniBars();
  setInterval(refreshBudgetMiniBars, 5000);
  // 监听 LLM 流结束事件以即时刷新
  try {
    window.api.onStreamEnd?.(() => { setTimeout(refreshBudgetMiniBars, 300); });
  } catch (_) {}

  // 刷新上下文指示器右侧的"当前会话消费"小数字（按 agent.sessionUsage + 价格表实时计算）
  function refreshSessionCostMini() {
    try {
      const agents = [
        { id: 'chat-session-cost', agent: typeof agent !== 'undefined' ? agent : null },
        { id: 'code-session-cost', agent: typeof codeAgent !== 'undefined' ? codeAgent : null },
        { id: 'babe-session-cost', agent: typeof babeAgent !== 'undefined' ? babeAgent : null }
      ];
      for (const { id, agent: a } of agents) {
        const el = document.getElementById(id);
        if (!el) continue;
        const su = a?.sessionUsage;
        if (!su) { el.style.display = 'none'; continue; }
        // 混合模型：按分桶逐模型计价求和；旧数据回退到当前模型单价
        const byModel = a?.sessionUsageByModel || {};
        const entries = Object.entries(byModel)
          .filter(([, u]) => u && (u.total > 0 || u.prompt > 0 || u.completion > 0));
        let totalCost = 0;
        let modelLabel = '';
        let priced = false;
        if (entries.length > 0) {
          const names = [];
          for (const [model, mu] of entries) {
            const cost = computeSessionCostForModel(a, model, mu);
            if (cost) {
              totalCost += cost.totalCost;
              priced = true;
              names.push(model);
            }
          }
          modelLabel = names.join(' + ');
        } else {
          const activeModel = (typeof a?.getActiveModelId === 'function') ? a.getActiveModelId() : a?.settings?.llm?.model;
          const cost = computeSessionCostForModel(a, activeModel, su);
          if (cost) {
            totalCost = cost.totalCost;
            priced = true;
            modelLabel = activeModel || '';
          }
        }
        if (!priced) { el.style.display = 'none'; continue; }
        if (totalCost > 0) {
          el.style.display = '';
          const valEl = el.querySelector('.scm-value');
          const fmtCost = totalCost >= 0.01 ? `$${totalCost.toFixed(4)}` : `$${totalCost.toFixed(6)}`;
          if (valEl) valEl.textContent = (su.estimated ? '~' : '') + fmtCost;
          const subscription = ['chatgpt-codex', 'opencode-go'].includes(a.llmOverride?.provider || a.settings?.llm?.provider);
          el.title = `${subscription ? chatGPTText(t('js.05budgetminibars.66f120ea')) : chatGPTText(t('js.05budgetminibars.621fb7e2'))}${su.estimated ? ' ~' : ''}: ${fmtCost}\n${modelLabel || ''}`;
        } else {
          el.style.display = 'none';
        }
      }
    } catch (_) { /* 静默失败 */ }
  }
  setInterval(refreshSessionCostMini, 1000);

  btnReoptimizeTools?.addEventListener('click', async () => {
    if (!agent.settings?.autoOptimizeToolSelection) return;
    const seed = chatInput.value.trim() || (typeof agent.getLatestUserMessageText === 'function' ? agent.getLatestUserMessageText() : '') || t('js.05budgetminibars.c08aee08');
    await agent.optimizeToolsForConversation(seed, t('js.05budgetminibars.c8897bbc'));
    updateReoptimizeButtonVisibility();
    if (document.getElementById('page-tools')?.classList.contains('active')) {
      loadToolsPage();
    }
  });
