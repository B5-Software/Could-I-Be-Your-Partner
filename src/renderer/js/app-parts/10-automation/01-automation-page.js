  // ============ 自动化任务页（触发：定时/通知/HTTP → 新 Chat 会话） ============
  function triggerSummary(trigger) {
    if (!trigger) return '—';
    if (trigger.type === 'schedule') return window.t('v3.bridgeFmt.175e30ac', { p0: trigger.config?.cron || '?' });
    if (trigger.type === 'notification') {
      const parts = [trigger.config?.kind || 'any'];
      if (trigger.config?.titleRegex) parts.push(window.t('js.01automationpage.8f4282ed', { p0: trigger.config.titleRegex }));
      if (trigger.config?.bodyRegex) parts.push(window.t('js.01automationpage.fe66f8c6', { p0: trigger.config.bodyRegex }));
      return window.t('js.01automationpage.20c40aa1', { p0: parts.join(' ') });
    }
    if (trigger.type === 'http') return `HTTP POST /trigger/${trigger.config?.path || '{id}'}`;
    return trigger.type;
  }

  // 编辑/新建在独立 IDE 窗口中进行（实时跟随主窗口主题）
  function openAutomationEditor(task) {
    if (typeof window.api.openAutomationEditor === 'function') {
      window.api.openAutomationEditor(task?.id || null);
    }
  }

  async function loadAutomationPage() {
    const res = await window.api.automationList();
    const listEl = document.getElementById('automation-list');
    const serverEl = document.getElementById('automation-server-status');
    if (!listEl) return;
    const tasks = (res && res.ok && res.tasks) || [];
    const server = (res && res.server) || { running: false };
    if (serverEl) {
      if (server.running) {
        serverEl.textContent = server.insecure
          ? window.t('js.01automationpage.296c0c42', { p0: server.url })
          : `${window.t('js.01automationpage.26cc32a4')}${server.url}/trigger/:id（POST，Authorization: Bearer <${window.t('js.01automationpage.0b6fd94e')} Token>）`;
      } else if (server.state === 'missing-token') {
        serverEl.textContent = window.t('js.01automationpage.ecdc6c1f');
      } else if (server.state === 'disabled') {
        serverEl.textContent = window.t('js.01automationpage.dfc61ad4');
      } else {
        serverEl.textContent = window.t('js.01automationpage.dfb1f735');
      }
    }
    if (!tasks.length) {
      listEl.innerHTML = window.t('js.01automationpage.16099926');
      return;
    }
    listEl.innerHTML = tasks.map(t => `
      <div class="automation-card" data-id="${escapeHtml(t.id)}">
        <div style="flex:1;min-width:0">
          <div style="display:flex;align-items:center;gap:8px">
            <i class="fa-solid fa-bolt" style="color:var(--accent)"></i>
            <strong>${escapeHtml(t.name)}</strong>
            <span style="font-size:11px;color:var(--text-tertiary)">${escapeHtml(triggerSummary(t.trigger))}</span>
            <span style="font-size:10.5px;padding:1px 8px;border-radius:99px;border:1px solid var(--border);color:var(--text-tertiary)" title="${window.t('js.01automationpage.99d709a7')}">${(t.delivery && t.delivery.mode === 'continue') ? window.t('js.01automationpage.c8022a13') : window.t('js.01automationpage.12d6fdf4')}</span>
          </div>
          <div style="font-size:11px;color:var(--text-tertiary);margin-top:2px">${window.t('js.01automationpage.274338eb')} ${t.runCount || 0} ${window.t('game.guesschar.timesUnit')}${t.lastRunAt ? window.t('js.01automationpage.710e894e', { p0: new Date(t.lastRunAt).toLocaleString() }) : ''}${t.lastError ? ` · <span style="color:var(--danger)">${escapeHtml(t.lastError)}</span>` : ''}</div>
        </div>
        <div style="display:flex;align-items:center;gap:8px">
          <div class="toggle-switch"><input type="checkbox" ${t.enabled ? 'checked' : ''} data-auto-toggle="${escapeHtml(t.id)}"><span class="toggle-slider"></span></div>
          <button class="btn-secondary btn-sm" data-auto-copy="${escapeHtml(t.id)}" title="${window.t('js.01automationpage.ecdc5d69')}ID"><i class="fa-regular fa-copy"></i></button>
          <button class="btn-secondary btn-sm" data-auto-run="${escapeHtml(t.id)}"><i class="fa-solid fa-play"></i></button>
          <button class="btn-secondary btn-sm" data-auto-edit="${escapeHtml(t.id)}"><i class="fa-solid fa-pen"></i></button>
          <button class="btn-secondary btn-sm" data-auto-delete="${escapeHtml(t.id)}"><i class="fa-solid fa-trash-can"></i></button>
        </div>
      </div>`).join('');
    listEl.querySelectorAll('[data-auto-toggle]').forEach(cb => {
      cb.addEventListener('change', async () => {
        const r = await window.api.automationSetEnabled(cb.dataset.autoToggle, cb.checked);
        if (!r.ok) { cb.checked = !cb.checked; window.showToast?.(r.error, 'error', 3000); }
        loadAutomationPage();
      });
    });
    listEl.querySelectorAll('[data-auto-copy]').forEach(btn => {
      btn.addEventListener('click', async () => {
        const id = btn.dataset.autoCopy || '';
        if (!id) return;
        try {
          await navigator.clipboard.writeText(id);
          window.showToast?.(window.t('js.01automationpage.74576b1d', { p0: id }), 'success', 2500);
        } catch {
          window.showToast?.(window.t('js.01automationpage.bd1a36d4'), 'error', 3000);
        }
      });
    });
    listEl.querySelectorAll('[data-auto-run]').forEach(btn => {
      btn.addEventListener('click', async () => {
        const r = await window.api.automationRun(btn.dataset.autoRun, {});
        window.showToast?.(r.ok ? window.t('js.01automationpage.e66efaa5') : (r.error || window.t('js.01automationpage.9746cfc7')), r.ok ? 'success' : 'error', 3000);
        loadAutomationPage();
      });
    });
    listEl.querySelectorAll('[data-auto-edit]').forEach(btn => {
      btn.addEventListener('click', () => openAutomationEditor(tasks.find(x => x.id === btn.dataset.autoEdit)));
    });
    listEl.querySelectorAll('[data-auto-delete]').forEach(btn => {
      btn.addEventListener('click', async () => {
        if (!await window.confirmDialog(window.t('js.01automationpage.2b1a1641'), window.t('v3.ui.0705816c'))) return;
        await window.api.automationDelete(btn.dataset.autoDelete);
        loadAutomationPage();
      });
    });
  }

  document.getElementById('btn-automation-new')?.addEventListener('click', () => openAutomationEditor(null));
  window.api.onAutomationChanged?.(() => {
    if (document.getElementById('page-automation')?.classList.contains('active')) loadAutomationPage().catch(console.error);
  });
  // 编辑器窗口保存/删除后，主页面回到前台时刷新列表
  window.addEventListener('focus', () => {
    if (document.getElementById('page-automation')?.classList.contains('active')) loadAutomationPage();
  });

  // 自动化分发：按任务投递模式（delivery.mode）新建或继续 Chat 会话并发送渲染后的提示词
  if (typeof window.api.onAutomationDispatch === 'function') {
    window.api.onAutomationDispatch(async (payload) => {
      if (typeof createNewSession !== 'function') throw new Error(window.t('js.05sessionevents.544a1c98'));
      const mode = payload && payload.delivery && payload.delivery.mode === 'continue' ? 'continue' : 'new';
      const sm = window.__sessionManager;
      let continued = false;
      if (mode === 'continue' && sm) {
        // 兜底链（与"主人来信"一致）：当前激活且有内容的 chat → 最近非运行中有内容的 chat
        const hasContent = (s) => ((s.agent && s.agent.contextManager && Array.isArray(s.agent.contextManager.messages)) ? s.agent.contextManager.messages.length : 0) > 0;
        const chats = sm.list().filter(s => s && s.mode === 'chat');
        let target = chats.find(s => s.active && hasContent(s))
          || chats.find(s => s.status !== 'running' && s.status !== 'queued' && hasContent(s))
          || null;
        if (target) {
          if (typeof activateSession === 'function') {
            await activateSession('chat', target.key);
            await new Promise(r => setTimeout(r, 60));
          }
          continued = true;
        }
      }
      if (!continued) {
        await createNewSession('chat');
        await new Promise(r => setTimeout(r, 80));
      }
      document.querySelector('.nav-item[data-page="chat"]')?.click();
      const session = sm ? sm.getActive('chat') : null;
      const ag = (session && session.agent) || agent;
      if (!ag) throw new Error(window.t('js.22environmentpanel.dec5fb35'));
      const prompt = String(payload.prompt || '');
      if (typeof addMessageToChat === 'function') addMessageToChat('user', prompt);
      if (typeof addThinkingIndicator === 'function') addThinkingIndicator();
      try {
        // 运行中 → 排队（followup 语义），空闲 → 直接发送
        if (ag.running || (sm && typeof sm.requestStart === 'function' && !sm.requestStart(session))) {
          if (sm && typeof sm.queue === 'function') sm.queue(session, { text: prompt, attachments: [] });
          else await ag.sendMessage(prompt, []);
        } else {
          await ag.sendMessage(prompt, []);
        }
      } finally {
        if (typeof removeThinkingIndicator === 'function') removeThinkingIndicator();
      }
      return { sessionKey: ag.sessionKey || (session && session.key) || null, continued };
    });
  }
