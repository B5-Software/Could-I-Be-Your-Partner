'use strict';

// Keep logical rows for navigation and late tool results, but only mount nearby
// pages. A page never spans an interactive card or another untracked sibling.
(function () {
  const PAGE_SIZE = 16;
  const LIMIT = 64;
  const rows = new Map();
  const tools = new Map();
  const mounted = new Set();
  const spacers = new Map();
  let container, observer, resize, batch, paused, frame, tail, pinned;
  let large = false;
  let gap = 16;
  let chars = 0;
  let userRevision = 0;

  function attach(el) {
    reset();
    container?.removeEventListener('scroll', schedule);
    resize?.disconnect();
    container = el;
    observer = new IntersectionObserver(
      (entries) => {
        if (paused || batch) return;
        for (const { target, isIntersecting } of entries) {
          const page = spacers.get(target);
          if (page && isIntersecting && target.parentNode === container) mount(page);
        }
        schedule();
      },
      { root: el, rootMargin: '650px 0px' },
    );
    resize = new ResizeObserver(schedule);
    resize.observe(el);
    el.addEventListener('scroll', schedule, { passive: true });
  }

  function target(el) {
    return rows.get(el)?.page.spacer || el;
  }

  function list(el) {
    if (el !== container || !spacers.size) return Array.from(el.children);
    const result = [];
    for (const child of el.children) {
      const page = spacers.get(child);
      if (page) for (const row of page.items) result.push(row.el);
      else result.push(child);
    }
    return result;
  }

  function park(page, height, margin = '') {
    const spacer = document.createElement('div');
    spacer.className = 'vsc-spacer';
    spacer.style.height = height + 'px';
    spacer.style.marginBlock = margin;
    spacer.setAttribute('aria-hidden', 'true');
    page.items[0].el.before(spacer);
    page.spacer = spacer;
    mounted.delete(page);
    spacers.set(spacer, page);
    for (const row of page.items) {
      const el = row.el;
      const section = el.querySelector('.reasoning-section');
      if (section) {
        row.expanded = !section.classList.contains('collapsed');
        row.scroll = window.VirtualReasoning.position(section.querySelector('.reasoning-content'));
        window.VirtualReasoning.release(el);
      }
      el.remove();
      el.replaceChildren();
      el.style.animation = 'none';
    }
    if (!batch) observer.observe(spacer);
  }

  function mount(page) {
    const spacer = page.spacer;
    if (!spacer || spacer.parentNode !== container) return;
    observer.unobserve(spacer);
    spacers.delete(spacer);
    page.spacer = null;
    const fragment = document.createDocumentFragment();
    for (const row of page.items) {
      fragment.append(row.el);
      row.render();
      if (row.expanded != null) {
        row.el.querySelector('.reasoning-section')?.classList.toggle('collapsed', !row.expanded);
        if (row.expanded)
          window.VirtualReasoning.restore(row.el.querySelector('.reasoning-content'), row.scroll);
      }
    }
    spacer.replaceWith(fragment);
    mounted.add(page);
  }

  function deferRow(el, render, estimate, preview, adopted = false, single = false) {
    if (!container || el.parentNode !== container || rows.has(el)) return false;
    const previous = el.previousElementSibling;
    if (
      !tail ||
      (batch && large && !tail.spacer) ||
      single ||
      tail.single ||
      tail.items.length >= PAGE_SIZE ||
      (tail.spacer || tail.items.at(-1).el) !== previous ||
      (!batch && tail.spacer)
    ) {
      tail = { items: [], spacer: null, single };
      mounted.add(tail);
    }
    const row = { el, render, preview, page: tail };
    rows.set(el, row);
    if (el.matches('.message.user')) userRevision++;
    if (el.dataset.toolCallId) tools.set(el.dataset.toolCallId, el);
    tail.items.push(row);
    chars += (preview?.text?.length || 0) + (preview?.reasoning?.length || 0);
    large ||= rows.size > LIMIT || chars > 200000;
    if (batch && large && !adopted) {
      if (tail.spacer) {
        el.remove();
        tail.estimate += estimate + gap;
        tail.spacer.style.height = tail.estimate + 'px';
      } else {
        tail.estimate = tail.items.length * (estimate + gap) - gap;
        park(tail, tail.estimate);
      }
    } else {
      if (!adopted) render();
      schedule();
    }
    return true;
  }

  function schedule() {
    if (!frame && !batch && !paused && large) frame = requestAnimationFrame(recycle);
  }

  function recycle() {
    frame = 0;
    if (!container || paused || batch || !large) return;
    const rect = container.getBoundingClientRect();
    const changes = [];
    for (const page of mounted) {
      if (page === pinned) continue;
      const first = page.items[0].el,
        last = page.items.at(-1).el;
      if (first.parentNode !== container || last.parentNode !== container) continue;
      if (!rect.height) {
        changes.push([page, page.height || page.items.length * 120]);
        continue;
      }
      const top = first.getBoundingClientRect().top;
      const bottom = last.getBoundingClientRect().bottom;
      // Hidden tool cards are represented by a shared V2 summary.
      if (!first.getClientRects().length || !last.getClientRects().length) continue;
      const before = parseFloat(getComputedStyle(first).marginTop) || 0;
      const after = parseFloat(getComputedStyle(last).marginBottom) || 0;
      page.height = bottom - top + before + after;
      if (bottom >= rect.top - 1050 && top <= rect.bottom + 1050) continue;
      if (page.items.some((row) => row.el.contains(document.activeElement))) continue;
      changes.push(
        page.single
          ? [page, bottom - top, getComputedStyle(first).marginBlock]
          : [page, page.height],
      );
    }
    for (const change of changes) park(...change);
  }

  function markBatchStart(count = 0) {
    batch = true;
    large ||= count > LIMIT;
    if (container) gap = parseFloat(getComputedStyle(container).rowGap) || 0;
  }

  function markBatchEnd() {
    batch = false;
    container?.dispatchEvent(new Event('transcript-ready'));
    let remaining = PAGE_SIZE;
    for (const page of Array.from(spacers.values()).reverse()) {
      if (remaining <= 0) break;
      mount(page);
      remaining -= page.items.length;
    }
    for (const spacer of spacers.keys()) observer.observe(spacer);
    if (container) window.forceScrollToBottom(container);
    schedule();
  }

  function reveal(el, pin = false) {
    const page = rows.get(el)?.page;
    if (page) {
      if (pin) pinned = page;
      mount(page);
      schedule();
    }
    if (el.dataset.lazy === '0') restoreBody(el);
    return el;
  }
  function resume() {
    paused = false;
    for (const spacer of spacers.keys()) {
      observer.unobserve(spacer);
      observer.observe(spacer);
    }
    schedule();
  }
  function reset() {
    batch = paused = large = false;
    tail = pinned = null;
    chars = 0;
    observer?.disconnect();
    cancelAnimationFrame(frame);
    frame = 0;
    for (const page of mounted)
      for (const row of page.items) window.VirtualReasoning.release(row.el);
    rows.clear();
    userRevision++;
    tools.clear();
    mounted.clear();
    spacers.clear();
  }

  // Compatibility for callers that supply their own message shell.
  function observeMessage(el, raw) {
    const template = el.innerHTML;
    const render = () => {
      if (!el.firstChild) el.innerHTML = template;
      const body = el.querySelector('.message-content');
      if (body) body.innerHTML = window.renderMarkdown(raw);
    };
    if (!deferRow(el, render, 76, { text: raw }, false, true)) render();
  }

  // Code and Babe have separate tool layouts. Observe the message bodies
  // directly so a wheel event never walks the entire transcript.
  const lazyStates = new WeakMap();
  const bodies = new WeakMap();
  function restoreBody(el) {
    const item = bodies.get(el);
    if (!item) return;
    el.dataset.lazy = '1';
    el.style.minHeight = '';
    item.body.innerHTML = window.renderMarkdown(item.text);
  }

  function attachLazyContainer(el, { contentSel }) {
    if (!el || lazyStates.has(el)) return;
    const observer = new IntersectionObserver(
      (entries) => {
        const updates = [];
        for (const { target, isIntersecting, boundingClientRect } of entries) {
          if (target.parentElement !== el || !bodies.has(target)) continue;
          if (isIntersecting) {
            if (target.dataset.lazy === '0') updates.push(() => restoreBody(target));
          } else if (boundingClientRect.height && target.dataset.lazy !== '0') {
            updates.push(() => {
              target.style.minHeight = boundingClientRect.height + 'px';
              target.dataset.lazy = '0';
              bodies.get(target).body.replaceChildren();
            });
          }
        }
        updates.forEach((update) => update());
      },
      { root: el, rootMargin: '900px 0px' },
    );
    new MutationObserver((records) => {
      for (const record of records)
        for (const target of record.removedNodes) {
          if (target.nodeType !== 1 || target.parentElement === el) continue;
          observer.unobserve(target);
          window.VirtualReasoning.release(target);
        }
    }).observe(el, { childList: true });
    lazyStates.set(el, { contentSel, observer });
  }

  function observeBody(el, text, painted = false) {
    if (!text) return;
    const state = lazyStates.get(el.parentElement);
    const body = el.querySelector(state?.contentSel || '.message-content, .babe-msg-bubble');
    if (!body) return;
    bodies.set(el, { body, text });
    if (!painted) {
      if (state && el.parentElement.childElementCount > LIMIT) {
        el.dataset.lazy = '0';
        el.style.minHeight = '90px';
      } else restoreBody(el);
    }
    state?.observer.observe(el);
  }

  window.VirtualScroller = {
    replaying: (el) => el === container && batch,
    userRevision: (el) => (el === container ? userRevision : null),
    attach,
    deferRow,
    list,
    target,
    reveal,
    observeMessage,
    preview: (el) => rows.get(el)?.preview || bodies.get(el),
    tool: (id) => tools.get(id),
    releaseSearch() {
      pinned = null;
      schedule();
    },
    markBatchStart,
    markBatchEnd,
    pause() {
      paused = true;
    },
    resume,
    reset,
    attachLazyContainer,
    observeBody,
  };
})();
