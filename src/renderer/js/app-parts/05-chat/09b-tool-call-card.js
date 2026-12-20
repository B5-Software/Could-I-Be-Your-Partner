  const toolGroupSummaries = new WeakMap();
  const updateToolGroup = new WeakMap();
  const toolCardSelector = '.tool-call, .tool-call-card';

  function compactPathLabel(value) {
    const clean = String(value || '').trim().replace(/[\\/]+$/, '');
    if (!clean) return '';
    const parts = clean.split(/[\\/]/).filter(Boolean);
    if (parts.length <= 2) return clean;
    return parts.slice(-2).join('/');
  }

  function compactTextLabel(value, max = 64) {
    const oneLine = String(value || '').replace(/\r?\n[\s\S]*/, '').replace(/\s+/g, ' ').trim();
    if (!oneLine) return '';
    return oneLine.length > max ? oneLine.slice(0, max - 1) + '…' : oneLine;
  }

  function summarizeToolTarget(toolName, args) {
    if (!args || typeof args !== 'object') return '';
    const name = String(toolName || '');
    if (args.path) return compactPathLabel(args.path);
    if (Array.isArray(args.paths) && args.paths.length) {
      const first = compactPathLabel(args.paths[0]);
      return args.paths.length > 1 ? `${first} +${args.paths.length - 1}` : first;
    }
    if (args.source && args.destination) {
      return `${compactPathLabel(args.source)} → ${compactPathLabel(args.destination)}`;
    }
    if (args.pattern) {
      const dir = args.directory ? compactPathLabel(args.directory) : (Array.isArray(args.paths) && args.paths[0] ? compactPathLabel(args.paths[0]) : '');
      const pat = compactTextLabel(args.pattern, 36);
      return dir ? `${pat} · ${dir}` : pat;
    }
    if (args.directory) return compactPathLabel(args.directory);
    if (args.script) return compactTextLabel(args.script, 64);
    if (args.command) return compactTextLabel(args.command, 64);
    if (args.query) return compactTextLabel(args.query, 60);
    if (args.url) {
      try {
        const parsed = new URL(String(args.url));
        return compactTextLabel(parsed.hostname + parsed.pathname, 56);
      } catch {
        return compactTextLabel(args.url, 56);
      }
    }
    if (args.jobId) return `${args.action || 'poll'} #${String(args.jobId).slice(0, 8)}`;
    if (args.terminalId != null && /terminal/i.test(name)) return `#${args.terminalId}`;
    for (const key of ['name', 'title', 'filePath', 'filename', 'id', 'expression', 'code']) {
      if (typeof args[key] === 'string' && args[key].trim()) return compactTextLabel(args[key], 56);
    }
    for (const value of Object.values(args)) {
      if (typeof value === 'string' && value.trim()) return compactTextLabel(value, 56);
    }
    return '';
  }

  function cleanupToolGroups(transcript) {
    for (const node of [...transcript.children]) {
      if (node.classList.contains('tool-call-group')) node.remove();
      else if (node.matches(toolCardSelector)) delete node.dataset.toolGroup;
    }
  }

  function renderToolGroups(transcript) {
    const children = [...transcript.children];
    const summaries = new Set(children.filter(node => node.classList.contains('tool-call-group')));
    let consecutive = [];
    function finish() {
      const [first, second] = consecutive;
      if (!second) {
        if (first) delete first.dataset.toolGroup;
        consecutive = [];
        return;
      }
      let group = toolGroupSummaries.get(first);
      if (!group) {
        const summary = document.createElement('button');
        summary.className = 'tool-call-group';
        summary.type = 'button';
        summary.setAttribute('aria-expanded', 'false');
        summary.innerHTML = '<i class="fa-solid fa-layer-group tool-group-icon" aria-hidden="true"></i><span class="tool-group-caption"></span><code class="tool-group-live" hidden></code><i class="fa-solid fa-chevron-right tool-group-chevron" aria-hidden="true"></i>';
        group = { summary, cards: [] };
        summary.addEventListener('click', () => {
          const expanded = summary.getAttribute('aria-expanded') !== 'true';
          summary.setAttribute('aria-expanded', String(expanded));
          for (const card of group.cards) card.dataset.toolGroup = expanded ? 'expanded' : 'collapsed';
        });
        toolGroupSummaries.set(first, group);
      }
      const { summary } = group;
      group.cards = consecutive;
      const expanded = summary.getAttribute('aria-expanded') === 'true';
      let success = 0, failed = 0, activeCard = null;
      for (const card of consecutive) {
        card.dataset.toolGroup = expanded ? 'expanded' : 'collapsed';
        if (card.dataset.toolState === 'complete') success++;
        else if (card.dataset.toolState === 'failed') failed++;
        else activeCard = card;
      }
      const count = consecutive.length;
      const pending = count - success - failed;
      const state = pending > 0 ? 'running' : (failed > 0 ? 'failed' : 'complete');
      summary.dataset.toolGroupState = state;
      const leadIcon = summary.querySelector('.tool-group-icon');
      if (leadIcon) {
        leadIcon.className = pending > 0
          ? 'fa-solid fa-spinner fa-spin tool-group-icon'
          : (failed > 0 ? 'fa-solid fa-triangle-exclamation tool-group-icon' : 'fa-solid fa-layer-group tool-group-icon');
      }
      const label = t('ui.tools.group', '调用了 {total} 个工具，{success} 个成功，{failed} 个失败', { total: count, success, failed }) +
        (pending ? t('ui.tools.groupPending', '，{count} 个执行中', { count: pending }) : '');
      const caption = summary.querySelector('.tool-group-caption');
      if (caption && caption.textContent !== label) caption.textContent = label;
      const liveEl = summary.querySelector('.tool-group-live');
      if (liveEl) {
        const liveTarget = activeCard?.querySelector('.tool-call-summary')?.textContent ||
          activeCard?.querySelector('.tool-call-header > span')?.textContent || '';
        liveEl.textContent = pending > 0 ? liveTarget : '';
        liveEl.hidden = !(pending > 0 && liveTarget);
      }
      if (summary.nextElementSibling !== first) transcript.insertBefore(summary, first);
      summaries.delete(summary);
      consecutive = [];
    }
    for (const node of children) {
      if (node.classList.contains('tool-call-group')) continue;
      if (node.matches(toolCardSelector) && node.querySelector('.tool-call-disclosure')) consecutive.push(node);
      else finish();
    }
    finish();
    for (const obsolete of summaries) obsolete.remove();
  }

  for (const { id } of SCROLL_BTN_TARGETS) {
    const transcript = document.getElementById(id);
    if (!transcript) continue;
    let queued = false;
    const schedule = () => {
      if (queued) return;
      queued = true;
      requestAnimationFrame(() => {
        queued = false;
        if (document.documentElement.dataset.shellLayout === 'sidebar') renderToolGroups(transcript);
        else cleanupToolGroups(transcript);
      });
    };
    updateToolGroup.set(transcript, schedule);
    new MutationObserver(schedule).observe(transcript, { childList: true });
    new MutationObserver(schedule).observe(document.documentElement, { attributes: true, attributeFilter: ['data-frontend'] });
    window.addEventListener('languagechange', schedule);
  }

  function markToolCard(card, failed) {
    card.dataset.toolState = failed ? 'failed' : 'complete';
    const icon = card.querySelector('.tool-call-header > i');
    if (icon) icon.className = 'fa-solid ' + (failed ? 'fa-xmark' : 'fa-check');
    updateToolGroup.get(card.parentElement)?.();
  }

  function wireToolDisclosure(card, toolName, args, summaryText = summarizeToolTarget(toolName || card.dataset.toolName, args)) {
    const header = card.querySelector('.tool-call-header');
    if (!header) return;
    if (summaryText && !header.querySelector('.tool-call-summary')) {
      const code = document.createElement('code');
      code.className = 'tool-call-summary';
      code.textContent = summaryText;
      header.append(code);
    }
    const description = header.querySelector('span')?.textContent || '';
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'tool-call-disclosure';
    button.setAttribute('aria-expanded', 'false');
    button.setAttribute('aria-label', t('ui.toolDetails', '工具调用详情') + ' · ' + description);
    button.innerHTML = '<i class="fa-solid fa-chevron-right" aria-hidden="true"></i>';
    header.append(button);
  }

  document.addEventListener('click', event => {
    const button = event.target.closest?.('.tool-call-disclosure');
    if (!button || document.documentElement.dataset.shellLayout !== 'sidebar') return;
    const card = button.closest('.tool-call, .tool-call-card');
    const expanded = card.classList.toggle('tool-call-expanded');
    button.setAttribute('aria-expanded', String(expanded));
  });

  const deferredToolResults = new WeakMap();
  // A short substring can retain its entire backing string for the lifetime of the card.
  function boundedToolText(text, limit) {
    if (!text || text.length <= limit) return text || '';
    return text.slice(0, limit).split('').join('');
  }
  function addToolCallToChat(displayName, toolName, args, callId) {
    // runSubAgent 工具调用不在此显示卡片 — 子代理有独立的卡片和详情模态框
    // 避免 args 中过长的任务描述和 result 撑爆聊天页面
    if (toolName === 'runSubAgent') return;
    displayName = i18nGetToolDesc(toolName, displayName);

    const el = document.createElement('div');
    el.className = 'tool-call';
    el.id = `tool-${toolName}-${Date.now()}`;
    el.dataset.toolName = toolName;
    if (callId) el.dataset.toolCallId = callId;
    // 截断 args：字符串值限制 200 字符，对象 JSON 限制 500 字符
    const argsStr = Object.entries(args || {})
      .map(([k, v]) => {
        if (typeof v === 'string') return `${k}: ${boundedToolText(v, 200)}${v.length > 200 ? '…' : ''}`;
        const json = JSON.stringify(v);
        return `${k}: ${json.length > 500 ? boundedToolText(json, 500) + '…' : json}`;
      })
      .join('\n');
    appendChatElement(el);
    const summary = summarizeToolTarget(toolName, args);
    const render = () => renderToolCard(el, displayName, toolName, argsStr, summary);
    if (toolName !== 'presentInteractive' && window.VirtualScroller?.deferRow(el, render, 128)) {
      deferredToolResults.set(el, null);
    } else {
      render();
      rememberInteractiveData(el, toolName, args);
    }
    return el;
  }

  function renderToolCard(el, displayName, toolName, argsStr, summary) {
    el.innerHTML = `
      <div class="tool-call-header">
        <i class="fa-solid fa-gear fa-spin"></i>
        <span>${escapeHtml(t('ui.tools.call', '调用工具 · {name}', { name: displayName }))}</span>
        <span class="trng-badge" style="display:none"><i class="fa-solid fa-satellite-dish"></i> TRNG</span>
      </div>
      ${argsStr ? `<div class="tool-call-args">${escapeHtml(argsStr)}</div>` : ''}
      <div class="tool-call-result" style="display:none"></div>`;
    wireToolDisclosure(el, toolName, null, summary);
    const preview = deferredToolResults.get(el);
    if (preview) paintToolResult(el, preview);
    if (el.classList.contains('tool-call-expanded')) {
      el.querySelector('.tool-call-disclosure')?.setAttribute('aria-expanded', 'true');
    }
  }

  function updateToolCallResult(toolName, result, isError = false, callId = null, el = null) {
    if (!el && callId) {
      // 同一轮多个同名工具调用时，必须按 callId 精确匹配，
      // 否则多个结果会全部覆盖到最后一个卡片上。
      el = chatMessages.querySelector(`[data-tool-call-id="${cssEscape(callId)}"]`) || window.VirtualScroller?.tool(callId);
    }
    if (!el) {
      const els = chatMessages.querySelectorAll(`[data-tool-name="${toolName}"]`);
      el = els[els.length - 1];
    }
    if (!el) return;
    const isFailure = isError || result?.ok === false;
    const text = typeof result === 'string' ? result : JSON.stringify(result, null, 2);
    const preview = { isFailure, trng: result?.entropySource?.startsWith?.('TRNG'), text: boundedToolText(text, 500) };
    if (deferredToolResults.has(el)) deferredToolResults.set(el, preview);
    if (el.childElementCount) paintToolResult(el, preview);
    else markToolCard(el, isFailure);
    renderInteractiveResult(el, result);
  }

  function paintToolResult(el, {isFailure, trng, text}) {
    markToolCard(el, isFailure);
    if (trng) {
      const badge = el.querySelector('.trng-badge');
      if (badge) badge.style.display = 'inline-flex';
    }
    const resultEl = el.querySelector('.tool-call-result');
    if (resultEl) {
      resultEl.style.display = 'block';
      resultEl.textContent = text;
      if (isFailure) resultEl.classList.add('error');
    }
  }
