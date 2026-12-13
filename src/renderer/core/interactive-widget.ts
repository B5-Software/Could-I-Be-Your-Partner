/* SPDX-License-Identifier: GPL-3.0-or-later */
import DOMPurify from 'dompurify';

declare const CIBYP_WIDGET_WORKER: string;
type Widget = { title: string; html: string; css: string; script: string; height: number };
type Labels = { failed: string; interactive: string };
type Action = {
  action: string;
  type: string;
  value: string;
  checked: boolean;
  key: string;
  buttons: number;
  x: number;
  y: number;
};
type Rendering = { html: string; css?: string };

const tags =
  'article section main header footer aside nav div span p br hr h1 h2 h3 h4 h5 h6 small strong em b i u s sub sup ul ol li dl dt dd table caption thead tbody tfoot tr th td pre code blockquote figure figcaption details summary form label fieldset legend button input select option textarea output meter progress svg g path rect circle ellipse line polyline polygon text tspan title desc defs lineargradient radialgradient stop'.split(
    ' ',
  );
const attributes =
  'class id style title role aria-label aria-describedby aria-expanded aria-checked aria-valuemin aria-valuemax aria-valuenow tabindex open type value min max step checked selected disabled placeholder rows cols for colspan rowspan data-action data-pointer viewbox preserveaspectratio x y x1 x2 y1 y2 dx dy cx cy r rx ry d points width height transform fill fill-opacity stroke stroke-width stroke-opacity stroke-linejoin stroke-linecap text-anchor dominant-baseline opacity offset stop-color stop-opacity gradientunits gradienttransform'.split(
    ' ',
  );
const properties =
  /^(?:display|position|inset|top|left|right|bottom|z-index|overflow(?:-x|-y)?|visibility|opacity|box-sizing|(?:max-|min-)?(?:width|height)|margin(?:-[\w-]+)?|padding(?:-[\w-]+)?|border(?:-[\w-]+)?|outline(?:-[\w-]+)?|background(?:-color)?|box-shadow|color|font(?:-[\w-]+)?|line-height|text(?:-[\w-]+)?|direction|letter-spacing|word(?:-[\w-]+)?|white-space|list-style(?:-type)?|vertical-align|flex(?:-[\w-]+)?|gap|row-gap|column-gap|align(?:-[\w-]+)?|justify(?:-[\w-]+)?|grid(?:-[\w-]+)?|order|place(?:-[\w-]+)?|object-fit|aspect-ratio|transform(?:-origin)?|cursor|accent-color|touch-action|user-select|fill|fill-opacity|stroke(?:-[\w-]+)?)$/;
const inputTypes = new Set([
  'text',
  'number',
  'checkbox',
  'radio',
  'range',
  'color',
  'date',
  'time',
  'search',
  'button',
  'submit',
  'reset',
]);
const unsafeValue = /\\|url\s*\(|image-set\s*\(|(?:element|expression|src|paint)\s*\(|[{}<>]/i;
const largeValue = (value: string) =>
  (value.match(/-?\d*\.?\d+(?:e[+-]?\d+)?/gi) ?? []).some(
    (number) => Math.abs(Number(number)) > 4096,
  ) || /repeat\(\s*(?:[7-9]\d|6[5-9]|\d{3,})[\s,]/i.test(value);

function cleanDeclaration(style: CSSStyleDeclaration) {
  return Array.from(style)
    .slice(0, 36)
    .flatMap((name) => {
      const value = style.getPropertyValue(name);
      return properties.test(name) &&
        value.length <= 700 &&
        !unsafeValue.test(value) &&
        !largeValue(value)
        ? [name + ':' + value]
        : [];
    })
    .join(';');
}

function cleanCss(css: string) {
  if (css.length > 12 * 1024) throw Error('Widget CSS budget exceeded');
  const parser = new CSSStyleSheet();
  parser.replaceSync(css);
  let count = 0;
  const rules = (items: CSSRuleList, depth = 0): string =>
    Array.from(items)
      .flatMap((rule) => {
        if (++count > 96) return [];
        if (
          rule instanceof CSSStyleRule &&
          rule.selectorText.length <= 220 &&
          !/:has\(/i.test(rule.selectorText)
        )
          return [rule.selectorText + '{' + cleanDeclaration(rule.style) + '}'];
        if (depth < 2 && rule instanceof CSSMediaRule && rule.conditionText.length <= 160)
          return ['@media ' + rule.conditionText + '{' + rules(rule.cssRules, depth + 1) + '}'];
        return [];
      })
      .join('');
  return rules(parser.cssRules);
}

function cleanHtml(html: string) {
  if (html.length > 16 * 1024) throw Error('Widget markup budget exceeded');
  const template = document.createElement('template');
  template.innerHTML = html;
  const sanitized = DOMPurify.sanitize(template.content, {
    ALLOWED_TAGS: tags,
    ALLOWED_ATTR: attributes,
    ALLOW_DATA_ATTR: false,
    RETURN_DOM_FRAGMENT: true,
  });
  if (!sanitized) return '';
  const elements = sanitized.querySelectorAll('*');
  if (elements.length > 420) throw Error('Widget element budget exceeded');
  for (const element of elements) {
    let depth = 0;
    for (let parent = element.parentElement; parent; parent = parent.parentElement)
      if (++depth > 24) throw Error('Widget nesting budget exceeded');
    if (element.hasAttribute('style'))
      element.setAttribute('style', cleanDeclaration((element as HTMLElement).style));
    for (const attr of [
      'fill',
      'stroke',
      'transform',
      'x',
      'y',
      'width',
      'height',
      'viewBox',
      'r',
      'rx',
      'ry',
      'stroke-width',
      'points',
      'd',
    ]) {
      const value = element.getAttribute(attr);
      if (
        value &&
        (unsafeValue.test(value) || (attr !== 'fill' && attr !== 'stroke' && largeValue(value)))
      )
        element.removeAttribute(attr);
    }
    if (element.tagName === 'INPUT' && !inputTypes.has((element as HTMLInputElement).type))
      element.setAttribute('type', 'text');
    const action = element.getAttribute('data-action');
    if (action && !/^[a-z\d_.:-]{1,64}$/i.test(action)) element.removeAttribute('data-action');
  }
  template.content.replaceChildren(sanitized);
  return template.innerHTML;
}

// Runs in the opaque-origin iframe. Only this trusted bridge is permitted to execute there.
function frameBridge() {
  const frameRoot = document.getElementById('widget-root')!;
  const widgetStyle = document.getElementById('widget-style')!;
  const template = document.createElement('template');
  function updateChildren(current: ParentNode, next: ParentNode) {
    const children = Array.from(next.childNodes);
    for (const [index, updated] of children.entries()) {
      const previous = current.childNodes[index];
      if (!previous) current.appendChild(updated);
      else if (
        previous instanceof Element &&
        updated instanceof Element &&
        previous.tagName === updated.tagName &&
        previous.namespaceURI === updated.namespaceURI &&
        previous.getAttribute('data-action') === updated.getAttribute('data-action')
      ) {
        for (const name of previous.getAttributeNames()) {
          if (!updated.hasAttribute(name)) previous.removeAttribute(name);
        }
        for (const { name, value } of updated.attributes) {
          if (previous.getAttribute(name) !== value) previous.setAttribute(name, value);
        }
        updateChildren(previous, updated);
      } else if (previous.nodeType === Node.TEXT_NODE && updated.nodeType === Node.TEXT_NODE) {
        if (previous.nodeValue !== updated.nodeValue) previous.nodeValue = updated.nodeValue;
      } else current.replaceChild(updated, previous);
    }
    while (current.childNodes.length > children.length) current.removeChild(current.lastChild!);
  }
  const connect = (event: MessageEvent) => {
    if (event.source !== parent || event.data !== 'attach-cibyp-widget' || !event.ports[0]) return;
    window.removeEventListener('message', connect);
    const port = event.ports[0];
    port.onmessage = ({ data }) => {
      if (data.css !== undefined) widgetStyle.textContent = data.css;
      if (data.html === undefined) return;
      const focused = (document.activeElement as HTMLElement | null)?.dataset.action;
      template.innerHTML = data.html;
      updateChildren(frameRoot, template.content);
      if (focused && !frameRoot.contains(document.activeElement))
        frameRoot
          .querySelector<HTMLElement>('[data-action="' + CSS.escape(focused) + '"]')
          ?.focus({ preventScroll: true });
    };
    for (const type of [
      'click',
      'input',
      'change',
      'submit',
      'keydown',
      'pointerdown',
      'pointermove',
      'pointerup',
      'pointercancel',
    ]) {
      frameRoot.addEventListener(type, (event) => {
        if (type === 'submit') event.preventDefault();
        const target = (event.target as Element).closest<HTMLElement>('[data-action]');
        if (!target || !target.dataset.action) return;
        if (type.startsWith('pointer') && !target.hasAttribute('data-pointer')) return;
        if (type === 'pointerdown' && event.isTrusted)
          target.setPointerCapture((event as PointerEvent).pointerId);
        const control = event.target as HTMLInputElement;
        const { left, top } = target.getBoundingClientRect();
        const pointer = event as MouseEvent;
        port.postMessage({
          action: target.dataset.action,
          type,
          value: String(control.value ?? '').slice(0, 2048),
          checked: control.checked === true,
          key: String((event as KeyboardEvent).key ?? '').slice(0, 32),
          buttons: pointer.buttons || 0,
          x: Math.round(pointer.clientX - left) || 0,
          y: Math.round(pointer.clientY - top) || 0,
        });
      });
    }
    port.postMessage('ready');
  };
  window.addEventListener('message', connect);
}

const active = new Map<HTMLDetailsElement, () => void>();
let removalObserver: MutationObserver | undefined;
function collectClosed() {
  for (const [widget, close] of active) if (!widget.isConnected || !widget.open) close();
  if (!active.size) removalObserver?.disconnect();
}

export function mountInteractiveWidget(card: HTMLElement, spec: Widget, labels: Labels) {
  const panel = document.createElement('details');
  panel.className = 'agent-widget';
  const caption = document.createElement('summary');
  caption.textContent = spec.title;
  const content = document.createElement('div');
  const error = document.createElement('p');
  error.className = 'agent-widget-error';
  error.setAttribute('role', 'status');
  error.hidden = true;
  panel.append(caption, content, error);
  card.after(panel);
  function open() {
    if (active.has(panel) || !panel.isConnected) return;
    collectClosed();
    if (active.size >= 3) {
      const oldest = active.keys().next().value!;
      oldest.open = false;
      active.get(oldest)?.();
    }
    let initial: Rendering;
    try {
      initial = { html: cleanHtml(spec.html), css: cleanCss(spec.css) };
    } catch {
      error.textContent = labels.failed;
      error.hidden = false;
      return;
    }
    error.hidden = true;
    const frame = document.createElement('iframe');
    frame.title = spec.title + ' · ' + labels.interactive;
    frame.sandbox.add('allow-scripts');
    frame.referrerPolicy = 'no-referrer';
    frame.height = String(spec.height);
    const nonce = Array.from(crypto.getRandomValues(new Uint8Array(18)), (byte) =>
      byte.toString(16).padStart(2, '0'),
    ).join('');
    frame.srcdoc = `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"><style>html{color-scheme:light dark}body{margin:0;padding:14px;font:14px system-ui,sans-serif;overflow-wrap:anywhere}*,*::before,*::after{box-sizing:border-box}svg{max-width:100%}button,input,select,textarea{font:inherit}input,select,textarea{max-width:100%}</style><style id="widget-style"></style><main id="widget-root"></main><script nonce="${nonce}">(${frameBridge.toString()})()</script>`;
    const { port1, port2 } = new MessageChannel();
    let worker: Worker | undefined;
    let watchdog: number | undefined;
    let busy = false;
    let pending: Action | undefined;
    const stopWorker = () => {
      clearTimeout(watchdog);
      worker?.terminate();
      worker = undefined;
      busy = false;
    };
    const fail = () => {
      stopWorker();
      error.textContent = labels.failed;
      error.hidden = false;
    };
    const send = (turn: object, timeout: number) => {
      busy = true;
      clearTimeout(watchdog);
      watchdog = window.setTimeout(fail, timeout);
      worker!.postMessage(turn);
    };
    port1.onmessage = ({ data }) => {
      if (data === 'ready') {
        clearTimeout(watchdog);
        port1.postMessage(initial);
        if (!spec.script) return;
        try {
          const url = URL.createObjectURL(
            new Blob([CIBYP_WIDGET_WORKER], { type: 'application/javascript' }),
          );
          try {
            worker = new Worker(url);
          } finally {
            URL.revokeObjectURL(url);
          }
          worker.onerror = fail;
          worker.onmessage = ({ data }) => {
            clearTimeout(watchdog);
            busy = false;
            if (!data?.ok) {
              fail();
              return;
            }
            if (data.rendering) {
              try {
                port1.postMessage({
                  html: cleanHtml(data.rendering.html),
                  ...(data.rendering.css !== undefined && { css: cleanCss(data.rendering.css) }),
                });
              } catch {
                fail();
                return;
              }
            }
            if (pending) {
              const event = pending;
              pending = undefined;
              send({ type: 'event', event }, 600);
            }
          };
          send({ type: 'start', script: spec.script }, 4000);
        } catch {
          fail();
        }
      } else if (worker && data && /^[a-z\d_.:-]{1,64}$/i.test(data.action)) {
        if (!busy) send({ type: 'event', event: data }, 600);
        else if (data.type !== 'pointermove' || !pending || pending.type === 'pointermove')
          pending = data;
      }
    };
    frame.addEventListener(
      'load',
      () => frame.contentWindow?.postMessage('attach-cibyp-widget', '*', [port2]),
      { once: true },
    );
    watchdog = window.setTimeout(fail, 4000);
    content.append(frame);
    active.set(panel, () => {
      active.delete(panel);
      stopWorker();
      port1.close();
      frame.remove();
    });
    removalObserver ??= new MutationObserver(collectClosed);
    removalObserver.observe(document.body, { childList: true, subtree: true });
  }
  panel.addEventListener('toggle', () => {
    if (panel.open) open();
    else collectClosed();
  });
  // Place the initial visualization in the transcript with the Agent's answer.
  panel.open = true;
  return panel;
}
