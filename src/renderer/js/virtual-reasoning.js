// Each reasoning pane has its own scroll position and lifetime, independent of the transcript.
// The raw text is authoritative. Only the unfinished block can change during an append.
(() => {
  const panes = new WeakMap();
  const SIZE = 2048;
  const BUFFER = 480;
  const spacer = () => {
    const node = document.createElement('div');
    node.setAttribute('aria-hidden', 'true');
    return node;
  };

  function indexText(pane) {
    if (pane.pending == null) return;
    const blocks = pane.blocks;
    let text = pane.pending;
    pane.pending = null;
    let start = 0;
    let base = 0;
    let fence = '';
    if (blocks.length) {
      const tail = blocks.pop();
      base = tail.start;
      text = tail.text + text;
      fence = tail.fence;
      pane.mounted.delete(blocks.length);
    }
    const from = blocks.length;
    while (start < text.length) {
      let end = Math.min(start + SIZE, text.length);
      if (end < text.length) {
        const fragment = text.slice(start, end);
        let split = fragment.lastIndexOf('\n\n');
        if (split < SIZE / 2) split = fragment.lastIndexOf('\n');
        if (split >= SIZE / 2) end = start + split + 1;
        else if (/[\uD800-\uDBFF]/.test(text[end - 1])) end--;
      }
      const part = text.slice(start, end);
      const block = {
        start: base + start,
        end: base + end,
        text: part,
        fence,
        lines: part.split('\n').length,
      };
      for (const match of part.matchAll(/^ {0,3}(\x60{3,}|~{3,})([^\n]*)/gm)) {
        if (!fence) fence = match[0];
        else if (match[1][0] === fence.trim()[0] && !match[2].trim()) fence = '';
      }
      block.open = fence;
      blocks.push(block);
      start = end;
    }
    offsets(pane, from);
  }

  function offsets(pane, from) {
    const { blocks, y } = pane;
    y.length = blocks.length + 1;
    y[0] = 0;
    for (let i = from; i < blocks.length; ++i) {
      const block = blocks[i];
      y[i + 1] =
        y[i] +
        (block.height ||
          Math.max(block.lines, Math.ceil((block.end - block.start) / pane.columns)) * 22);
    }
  }

  function locate(blocks, position, value) {
    let low = 0,
      high = blocks.length - 1;
    while (low < high) {
      const mid = (low + high) >> 1;
      if (value(mid) <= position) low = mid + 1;
      else high = mid;
    }
    return low;
  }

  function readScroll(pane) {
    const { el } = pane;
    pane.top = el.scrollTop;
    pane.follow = el.scrollHeight - el.clientHeight - pane.top <= 3;
  }

  function draw(pane, target) {
    const { el, section, blocks, y } = pane;
    if (section.classList.contains('collapsed')) {
      pane.mounted.clear();
      // Short excerpts remain available for accessibility, without parsing Markdown.
      const excerpt = pane.raw.length <= SIZE ? pane.raw : '';
      if (el.firstElementChild || el.textContent !== excerpt) el.textContent = excerpt;
      return;
    }
    if (!el.isConnected || !el.clientWidth) return;
    // The next wheel/drag may have moved the viewport before the previous
    // frame's scroll event arrives. Never write that stale position back.
    if (target == null && pane.before.isConnected && el.scrollTop !== pane.top) readScroll(pane);
    indexText(pane);
    if (!blocks.length) {
      el.replaceChildren();
      return;
    }
    // A resize or remount invalidates height estimates. Keep the logical
    // anchor until that block has been measured at the new width.
    const resizing = pane.width !== el.clientWidth;
    const saved = pane.saved || (resizing && pane.width ? position(el) : null);
    pane.saved = null;
    if (resizing) {
      pane.width = el.clientWidth;
      pane.columns = Math.max(10, Math.floor(pane.width / 11));
      for (const block of blocks) block.height = 0;
      offsets(pane, 0);
    }
    const follow = target == null && pane.follow;
    const restored = target == null && !follow && saved;
    const anchor =
      target ??
      (follow
        ? blocks.length - 1
        : restored
          ? locate(blocks, saved.offset, (i) => blocks[i].end)
          : locate(blocks, pane.top, (i) => y[i + 1]));
    const delta = target != null ? 0 : restored ? saved.within : pane.top - y[anchor];
    const pos = follow ? y.at(-1) : Math.min(y[anchor + 1] - 1, y[anchor] + Math.max(0, delta));
    // Even very dense or whitespace-only Markdown has a bounded DOM window.
    const first = Math.max(
      anchor - 4,
      locate(blocks, pos - BUFFER - (follow ? 400 : 0), (i) => y[i + 1]),
    );
    const last = Math.min(
      blocks.length - 1,
      anchor + 4,
      locate(blocks, pos + BUFFER + 400, (i) => y[i + 1]),
    );
    let changed =
      resizing || first !== pane.first || last !== pane.last || !pane.before.isConnected;
    const visible = new Map();
    for (let i = first; i <= last; i++) {
      let node = pane.mounted.get(i);
      if (!node) {
        const block = blocks[i];
        node = document.createElement('div');
        node.className = 'reasoning-block';
        node.dataset.start = String(block.start);
        const prefix = block.fence ? block.fence + '\n' : '';
        const suffix =
          block.open && i + 1 < blocks.length ? '\n' + block.open.trim().match(/^[~\x60]+/)[0] : '';
        node.innerHTML = window.renderMarkdown(prefix + block.text + suffix);
        if (i === blocks.length - 1 && pane.live) {
          const cursor = document.createElement('span');
          cursor.className = 'streaming-cursor';
          node.append(cursor);
        }
        changed = true;
      }
      visible.set(i, node);
    }
    pane.first = first;
    pane.last = last;
    pane.mounted = visible;
    if (changed) {
      // Keep unchanged nodes in place (selections, code blocks and scroll readers).
      if (pane.before.parentElement !== el) el.replaceChildren(pane.before, pane.after);
      let next = pane.before.nextSibling;
      for (const node of visible.values()) {
        if (next !== node) el.insertBefore(node, next);
        next = node.nextSibling;
      }
      while (next && next !== pane.after) {
        const old = next;
        next = old.nextSibling;
        old.remove();
      }
      for (const [i, node] of visible) blocks[i].height = node.offsetHeight || 1;
      offsets(pane, first);
    }
    pane.before.style.height = y[first] + 'px';
    pane.after.style.height = y.at(-1) - y[last + 1] + 'px';
    if (changed || follow || target != null) {
      el.scrollTop = follow
        ? el.scrollHeight
        : y[anchor] + Math.min(delta, y[anchor + 1] - y[anchor] - 1);
      pane.top = el.scrollTop;
    }
  }

  function schedule(pane) {
    if (pane.frame) return;
    pane.frame = requestAnimationFrame(() => {
      pane.frame = 0;
      draw(pane);
    });
  }

  function create(el) {
    const section = el.closest('.reasoning-section');
    section.classList.add('has-reasoning');
    const pane = {
      el,
      section,
      raw: '',
      blocks: [],
      mounted: new Map(),
      y: [0],
      columns: 60,
      before: spacer(),
      after: spacer(),
      follow: false,
      top: 0,
    };
    pane.scroll = () => {
      if (!el.clientHeight) return;
      readScroll(pane);
      if (pane.blocks.length > 1) schedule(pane);
    };
    el.addEventListener('scroll', pane.scroll, { passive: true });
    pane.resize = new ResizeObserver(() => schedule(pane));
    pane.resize.observe(el);
    pane.toggle = new MutationObserver(() => schedule(pane));
    pane.toggle.observe(section, { attributes: true, attributeFilter: ['class', 'style'] });
    panes.set(el, pane);
    return pane;
  }

  function set(el, raw, { live = false, delta, follow = live } = {}) {
    if (!el) return;
    const pane = panes.get(el) || create(el);
    const text = String(raw || '');
    if (!pane.raw) pane.follow = follow;
    if (pane.live === live && pane.raw === text) return;
    pane.live = live;
    // Keep the hot path independent of the prefix length. Slicing the end of
    // a growing JS rope would flatten the whole string on every token.
    if (typeof delta === 'string' && pane.raw.length + delta.length === text.length) {
      pane.pending = (pane.pending || '') + delta;
    } else {
      pane.blocks.length = 0;
      pane.mounted.clear();
      pane.pending = text;
    }
    pane.raw = text;
    if (pane.section.classList.contains('collapsed')) draw(pane);
    else schedule(pane);
  }
  function reveal(el, offset) {
    const pane = panes.get(el);
    if (!pane?.raw) return;
    indexText(pane);
    pane.section.classList.remove('collapsed');
    pane.follow = false;
    draw(
      pane,
      locate(pane.blocks, offset, (i) => pane.blocks[i].end),
    );
  }
  function release(root) {
    for (const el of root.querySelectorAll('.reasoning-content')) {
      const pane = panes.get(el);
      if (!pane) continue;
      cancelAnimationFrame(pane.frame);
      pane.resize.disconnect();
      pane.toggle.disconnect();
      el.removeEventListener('scroll', pane.scroll);
      panes.delete(el);
    }
  }
  function position(el) {
    const pane = panes.get(el);
    if (!pane?.blocks.length) return null;
    // A device pixel can land just before the intended boundary at fractional DPI.
    const index = locate(pane.blocks, pane.top + 1, (i) => pane.y[i + 1]);
    return {
      offset: pane.blocks[index].start,
      within: Math.max(0, pane.top - pane.y[index]),
      follow: pane.follow,
    };
  }
  function restore(el, saved) {
    const pane = panes.get(el);
    if (!pane) return;
    pane.saved = saved;
    pane.follow = !!saved?.follow;
    schedule(pane);
  }
  window.VirtualReasoning = {
    set,
    release,
    reveal,
    position,
    restore,
    raw: (el) => panes.get(el)?.raw,
  };
})();
