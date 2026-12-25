  for (const { id } of SCROLL_BTN_TARGETS) {
    const transcript = document.getElementById(id);
    if (!transcript) continue;
    const shell = transcript.parentElement;
    shell.classList.add('request-jump-anchor');
    const rail = document.createElement('nav');
    rail.className = 'request-jump';
    rail.hidden = true;
    const stops = document.createElement('div');
    stops.className = 'request-jump-stops';
    const preview = document.createElement('div');
    preview.className = 'request-jump-preview';
    preview.id = id + '-request-preview';
    preview.role = 'tooltip';
    preview.hidden = true;
    const heading = document.createElement('strong');
    const excerpt = document.createElement('p');
    const meta = document.createElement('div');
    meta.className = 'request-jump-meta';
    const counter = document.createElement('span');
    counter.className = 'request-jump-counter';
    const timeEl = document.createElement('time');
    timeEl.className = 'request-jump-time';
    meta.append(counter, timeEl);
    preview.append(heading, excerpt, meta);
    const pageButtons = [-1, 1].map(direction => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'request-jump-more ' + (direction < 0 ? 'earlier' : 'later');
      button.hidden = true;
      button.addEventListener('click', () => {
        hidePreview();
        const step = Math.max(15, stops.clientHeight - 15);
        stops.scrollBy({ top: direction * step, behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
      });
      return button;
    });
    rail.append(stops, ...pageButtons, preview);
    function updateOverflow() {
      const overflow = rail.clientHeight >= 62 && stops.scrollHeight > rail.clientHeight + 1;
      rail.classList.toggle('is-overflowing', overflow);
      const before = overflow && stops.scrollTop > 1;
      const after = overflow && stops.scrollTop + stops.clientHeight < stops.scrollHeight - 1;
      rail.classList.toggle('has-earlier', before);
      rail.classList.toggle('has-later', after);
      pageButtons[0].hidden = !before;
      pageButtons[1].hidden = !after;
    }
    transcript.before(rail);

    let entries = [], active = null, showing = null, selectedTop = null, frame = 0, pendingStops = false;
    const markers = new Map();
    let userRevision;
    const messageClass = id === 'babe-chat-messages' ? '.babe-message' : '.message';
    const userSelector = messageClass + '.user';
    const replySelector = messageClass + '.assistant:not(.streaming, .thinking-indicator)';
    const textFrom = (node, limit) => {
      const body = node.querySelector('.message-content, .babe-msg-bubble');
      const visibleText = body?.textContent;
      const text = visibleText?.trim() || window.VirtualScroller?.preview?.(node)?.text || node.dataset.lazyRaw || node.dataset.vscRawContent ||
        Array.from(node.querySelectorAll('.message-attachment-card strong'), name => name.textContent).join(' · ');
      return text.slice(0, limit * 4).replace(/\s+/g, ' ').trim().slice(0, limit);
    };
    const timeFrom = (node) => {
      const raw = (node.querySelector('.message-time, .babe-msg-time')?.textContent || window.VirtualScroller?.preview?.(node)?.time || '').trim();
      return raw.replace(/^(\d{1,2}:\d{2}):\d{2}$/, '$1');
    };
    const replyChanges = new MutationObserver(records => {
      if (showing && records.some(({ target }) => target.parentElement === transcript && target.matches(replySelector)))
        updatePreview();
    });

    function hidePreview() {
      showing?.button.removeAttribute('aria-describedby');
      showing = null;
      preview.hidden = true;
      replyChanges.disconnect();
    }

    function positionPreview() {
      if (!showing) return;
      const marker = showing.button.getBoundingClientRect();
      const bounds = rail.getBoundingClientRect();
      const midpoint = marker.top + marker.height / 2 - bounds.top;
      preview.style.top = Math.max(0, Math.min(bounds.height - preview.offsetHeight,
        midpoint - preview.offsetHeight / 2)) + 'px';
    }

    function updatePreview() {
      const entry = showing;
      if (window.VirtualScroller.target(entry.message).parentElement !== transcript) return;
      heading.textContent = textFrom(entry.message, 180) || entry.button.getAttribute('aria-label');
      const index = entries.indexOf(entry);
      let reply = '';
      const messages = window.VirtualScroller.list(transcript);
      const start = messages.indexOf(entry.message);
      for (let i = start + 1; i < messages.length; i++) {
        const message = messages[i];
        if (message.matches(userSelector)) break;
        if (message.matches(replySelector)) reply = textFrom(message, 240) || reply;
      }
      excerpt.textContent = reply;
      excerpt.hidden = !reply;
      counter.textContent = t('ui.requestJump.counter', {
        index: index + 1,
        total: entries.length,
      });
      const timestamp = timeFrom(entry.message);
      timeEl.textContent = timestamp;
      timeEl.hidden = !timestamp;
      positionPreview();
    }

    function showPreview(entry) {
      hidePreview();
      preview.hidden = false;
      showing = entry;
      entry.button.setAttribute('aria-describedby', preview.id);
      updatePreview();
      replyChanges.observe(transcript, { attributes: true, attributeFilter: ['class'], subtree: true });
    }

    function setActive(entry) {
      if (active !== entry) {
        active?.button.removeAttribute('aria-current');
        if (active) active.button.tabIndex = -1;
        active = entry;
        if (active) {
          active.button.setAttribute('aria-current', 'true');
          active.button.tabIndex = 0;
        }
      }
      if (active && !rail.matches(':hover, :focus-within')) {
        const top = active.button.offsetTop;
        const edge = stops.scrollTop + stops.clientHeight;
        if (top < stops.scrollTop) stops.scrollTop = top;
        else if (top + active.button.offsetHeight > edge)
          stops.scrollTop = top + active.button.offsetHeight - stops.clientHeight;
      }
    }

    function syncActive() {
      frame = 0;
      if (!entries.length || transcript.clientHeight === 0) return;
      if (selectedTop === transcript.scrollTop && active) return;
      selectedTop = null;
      const edge = transcript.getBoundingClientRect().top + 30;
      let low = 0, high = entries.length - 1;
      if (transcript.scrollTop + transcript.clientHeight >= transcript.scrollHeight - 2) low = high;
      while (low < high) {
        const mid = Math.ceil((low + high) / 2);
        if (window.VirtualScroller.target(entries[mid].message).getBoundingClientRect().top <= edge) low = mid;
        else high = mid - 1;
      }
      setActive(entries[low]);
    }

    function queueActive() {
      if (!frame) frame = requestAnimationFrame(syncActive);
    }

    function jump(entry) {
      entry.target = window.VirtualScroller.reveal(entry.message);
      if (!entry.target.isConnected) return;
      const offset = entry.target.getBoundingClientRect().top - transcript.getBoundingClientRect().top - 16;
      scrollChatToPosition(transcript, transcript.scrollTop + offset);
      selectedTop = transcript.scrollTop;
      setActive(entry);
      hidePreview();
    }

    function syncStops() {
      pendingStops = false;
      userRevision = window.VirtualScroller.userRevision(transcript);
      entries = [];
      const retained = new Set();
      for (const message of window.VirtualScroller.list(transcript)) {
        const target = window.VirtualScroller.target(message);
        if (!message.matches(userSelector)) continue;
        let entry = markers.get(message);
        if (!entry) {
          const button = document.createElement('button');
          button.type = 'button';
          button.className = 'request-jump-stop';
          button.tabIndex = -1;
          entry = { button, message, target };
          button.addEventListener('pointerenter', () => showPreview(entry));
          button.addEventListener('focus', () => showPreview(entry));
          button.addEventListener('click', () => jump(entry));
          markers.set(message, entry);
        }
        entry.target = target;
        const next = stops.children[entries.length];
        if (next !== entry.button) stops.insertBefore(entry.button, next || null);
        if (entry.index !== entries.length) entry.button.setAttribute('aria-label', t('ui.requestJump.entry', {
          index: entries.length + 1,
        }));
        entry.index = entries.length;
        entries.push(entry);
        retained.add(message);
      }
      for (const [message, entry] of markers) {
        if (retained.has(message)) continue;
        if (showing === entry) hidePreview();
        if (active === entry) { active = null; selectedTop = null; }
        entry.button.remove();
        markers.delete(message);
      }
      rail.hidden = !entries.length;
      updateOverflow();
      if (!active && entries.length) setActive(entries[0]);
      if (showing) updatePreview();
      queueActive();
    }

    const layout = new ResizeObserver(() => {
      if (!transcript.clientHeight) return;
      const top = transcript.getBoundingClientRect().top - shell.getBoundingClientRect().top;
      rail.style.top = Math.max(0, top) + 8 + 'px';
      rail.style.height = Math.max(0, transcript.clientHeight - 16) + 'px';
      const previewWidth = Math.min(300, Math.max(180, Math.floor((transcript.clientWidth - 44) * 0.52)));
      shell.style.setProperty('--request-jump-preview-width', previewWidth + 'px');
      updateOverflow();
      positionPreview();
      queueActive();
    });
    layout.observe(shell);
    layout.observe(transcript);
    function queueStops() {
      if (pendingStops || window.VirtualScroller.replaying(transcript)) return;
      pendingStops = true;
      requestAnimationFrame(syncStops);
    }
    transcript.addEventListener('transcript-ready', queueStops);
    new MutationObserver(records => {
      // Page swaps change marker positions, but not their logical order.
      if (userRevision != null && userRevision === window.VirtualScroller.userRevision(transcript)
          && records.some(record => [...record.addedNodes, ...record.removedNodes].some(node => node.matches?.('.vsc-spacer')))) {
        queueActive();
        return;
      }
      queueStops();
    }).observe(transcript, { childList: true });
    transcript.addEventListener('scroll', queueActive, { passive: true });
    stops.addEventListener('scroll', () => {
      updateOverflow();
      if (showing) {
        const button = showing.button, pos = button.offsetTop - stops.scrollTop;
        if (pos + button.offsetHeight < 0 || pos >= stops.clientHeight) hidePreview();
        else positionPreview();
      }
    }, { passive: true });
    rail.addEventListener('wheel', e => {
      if (!rail.classList.contains('is-overflowing') || e.ctrlKey || !e.deltaY) return;
      e.preventDefault();
      e.stopPropagation();
      const scale = e.deltaMode === 1 ? 15 : e.deltaMode === 2 ? stops.clientHeight : 1;
      stops.scrollTop += e.deltaY * scale;
    }, { passive: false });
    stops.addEventListener('pointerleave', hidePreview);
    rail.addEventListener('focusout', event => { if (!rail.contains(event.relatedTarget)) hidePreview(); });
    rail.addEventListener('keydown', event => {
      if (event.key === 'Escape' && showing) {
        hidePreview();
        event.stopPropagation();
        return;
      }
      const index = entries.findIndex(entry => entry.button === event.target);
      const step = Math.max(1, Math.floor(stops.clientHeight / 15) - 1);
      const next = { ArrowDown: index + 1, ArrowUp: index - 1, PageUp: index - step, PageDown: index + step, Home: 0, End: entries.length - 1 }[event.key];
      if (index < 0 || next === undefined) return;
      event.preventDefault();
      entries[Math.max(0, Math.min(entries.length - 1, next))].button.focus();
    });
    const localize = () => {
      rail.setAttribute('aria-label', t('ui.requestJump'));
      pageButtons.forEach((button, i) => {
        button.title = t(i ? 'ui.requestJump.later' : 'ui.requestJump.earlier');
        button.setAttribute('aria-label', button.title);
      });
      for (const entry of entries) entry.index = -1;
      syncStops();
    };
    localize();
    window.addEventListener('languagechange', localize);
  }
