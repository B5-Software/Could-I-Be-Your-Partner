/* SPDX-License-Identifier: GPL-3.0-or-later */
const assert = require('node:assert/strict');

async function verifyInteractiveWidget(contents, { limits = false } = {}) {
  const evaluate = (expression, frame = contents.mainFrame) => frame.executeJavaScript(expression);
  const diagnostics = [];
  const capture = (event) => {
    if (event.level === 'error' || event.level === 'warning') diagnostics.push(event.message);
  };
  contents.on('console-message', capture);
  async function until(fn, message) {
    const deadline = Date.now() + 9000;
    while (Date.now() < deadline) {
      const value = await fn();
      if (value) return value;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw Error(message);
  }
  const draw = async (id, spec) =>
    contents.executeJavaScript(`(async () => {
      const agent = window.__sessionManager.getActive('chat').agent;
      await agent.setMinimalMode(false);
      const input = ${JSON.stringify(spec)};
      agent.onToolCall('presentInteractive', input, 'calling', null, ${JSON.stringify(id)});
      const result = await agent.executeTool('presentInteractive', input);
      agent.onToolCall('presentInteractive', input, 'done', result, ${JSON.stringify(id)});
      return result;
    })()`);
  const markup = (value) =>
    `<article><header><small>POSITION SIZING</small><h2>Allocation explorer</h2></header><p>Adjust exposure against a $1,000 test portfolio.</p><label>Target allocation <input type="range" min="0" max="100" value="${value}" data-action="size"></label><div class="allocation-bar" data-action="bar" data-pointer><span style="width:${value}%"></span></div><dl><dt>Amount</dt><dd><output>$${value * 10}</output></dd></dl><button type="button" data-action="increase">Add 5 points</button></article>`;
  const source = {
    title: 'Allocation explorer',
    height: 320,
    html:
      markup(25) +
      '<input type="file" hidden><img src="https://widget-fixture.invalid/image.png"><script>document.body.dataset.widgetMarker = 1</script>',
    css: 'article{padding:18px;border:1px solid #345;border-radius:14px;background:rgb(21,30,47);color:white}h2{margin:5px 0}small{color:#a4c9ff;letter-spacing:1px}label{display:flex;align-items:center;gap:12px}input{accent-color:#93c5fd}.allocation-bar{width:100px;height:10px;margin:10px 0;background:#3b506b;border-radius:5px;overflow:hidden;cursor:ew-resize;touch-action:none}.allocation-bar span{display:block;height:100%;background:#93c5fd}dt{opacity:.8}dd{font-size:28px;margin:0}button{padding:7px 12px;border:0;border-radius:6px;background:#bfdbfe;color:#142138}body::after{content:"";background:url(https://widget-fixture.invalid/css)}',
    script:
      'let value=25; const html=' +
      markup.toString() +
      `; if ([typeof fetch, typeof document, typeof require, typeof parent].some(t => t !== "undefined")) throw Error("Unexpected host capability");
       globalThis.onEvent = (e) => {
         if (e.action === "increase" && e.type === "click") value += 5;
         else if (e.action === "size" && e.type === "input") value = Number(e.value);
         else if (e.action === "bar" && e.type === "pointermove" && e.buttons === 1) value = Math.max(0, Math.min(100, e.x));
         else return;
         render(html(value));
       };`,
  };
  try {
    const result = await draw('custom-allocation', source);
    assert.equal(result.presentation, 'interactive-widget', JSON.stringify(result));
    await until(
      () =>
        evaluate(
          "document.querySelector('.agent-widget iframe')?.sandbox.value === 'allow-scripts'",
        ),
      'Widget sandbox was not created',
    );
    const frame = await until(
      () => contents.mainFrame.frames.find(({ url }) => url === 'about:srcdoc'),
      'Isolated widget frame was not found',
    );
    await until(
      () => evaluate("document.querySelector('output')?.textContent === '$250'", frame),
      'Widget did not paint',
    );
    assert.equal(
      await evaluate("document.querySelector('.agent-widget iframe').contentDocument === null"),
      true,
    );
    assert.equal(
      await evaluate(
        "!document.querySelector('img,input[type=file]') && !document.body.dataset.widgetMarker && !document.getElementById('widget-style').textContent.includes('widget-fixture.invalid')",
        frame,
      ),
      true,
    );
    await evaluate("document.querySelector('[data-action=increase]').click()", frame);
    await until(
      () => evaluate("document.querySelector('output')?.textContent === '$300'", frame),
      'VM click did not update the widget',
    );
    await evaluate(
      `(() => {
      const bar = document.querySelector('[data-action=bar]');
      bar.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, buttons: 1, clientX: bar.getBoundingClientRect().left + 40 }));
    })()`,
      frame,
    );
    await until(
      () => evaluate("document.querySelector('output')?.textContent === '$400'", frame),
      'Pointer interaction did not update the widget',
    );
    await evaluate(
      "globalThis.fixtureSlider=document.querySelector('[data-action=size]');fixtureSlider.focus();fixtureSlider.value='60';fixtureSlider.dispatchEvent(new Event('input',{bubbles:true}));",
      frame,
    );
    await until(
      () => evaluate("document.querySelector('output')?.textContent === '$600'", frame),
      'VM range input did not update the widget',
    );
    assert.equal(
      await evaluate(
        "fixtureSlider === document.querySelector('[data-action=size]') && fixtureSlider === document.activeElement",
        frame,
      ),
      true,
    );
    if (limits) {
      for (const [id, script] of [
        ['bounded-cpu', 'for (;;) {}'],
        ['bounded-memory', 'const allocation = "x".repeat(16 * 1024 * 1024); render(allocation)'],
      ]) {
        assert.equal(
          (await draw(id, { title: id, html: '<p>Static fallback</p>', script })).ok,
          true,
        );
        await until(
          () =>
            evaluate(
              `(() => { const panel = Array.from(document.querySelectorAll('.agent-widget')).find(el => el.firstChild.textContent === ${JSON.stringify(id)}); return panel && !panel.querySelector('.agent-widget-error').hidden; })()`,
            ),
          id + ' sandbox limit was not reported',
        );
      }
      assert.equal(await evaluate("!!document.querySelector('.chat-input-area textarea')"), true);
      await evaluate(
        "document.querySelectorAll('.agent-widget').forEach(el => { if (el.firstChild.textContent !== 'Allocation explorer') el.remove() });",
      );
    }
  } catch (error) {
    if (diagnostics.length) error.message += ' [' + diagnostics.slice(-5).join(' | ') + ']';
    throw error;
  } finally {
    contents.off('console-message', capture);
  }
}

module.exports = { verifyInteractiveWidget };
