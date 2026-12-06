/* Real renderer + IPC + Agent loop, without credentials or paid requests. */
const { app, ipcMain } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'cibyp-settings-assistant-'));
fs.mkdirSync(path.join(profile, 'data'));
fs.mkdirSync(path.join(profile, 'documents'));
app.setPath('userData', profile);
app.setPath('documents', path.join(profile, 'documents'));
fs.writeFileSync(
  path.join(profile, 'data/settings.json'),
  JSON.stringify({
    onboardingCompleted: true,
    runtime: { location: 'host' },
    trayEnabled: false,
    notifications: { enabled: false },
    updates: { autoCheckEnabled: false },
    voice: { wakeEnabled: false },
    theme: { mode: 'light', accentColor: '#4767d6' },
    llm: {
      provider: 'opencode-zen',
      model: 'big-pickle',
      apiKey: 'public',
      zenApiKey: 'public',
      pool: [],
      autoOpencodeHeaders: false,
      streamResponses: false,
    },
    user: { name: 'Private identity' },
    email: { enabled: false, pass: 'PRIVATE-SECRET' },
    language: 'zh-CN',
  }),
);
require('../../src/main/net-proxy').install = () => {};
let chatRequests = 0;
const errors = [];
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const encoder = new TextEncoder();
function streamReply(parts, signal) {
  let index = 0;
  return new Response(
    new ReadableStream({
      async pull(controller) {
        await delay(index ? 550 : 20);
        if (signal?.aborted) {
          controller.error(signal.reason);
          return;
        }
        const part = parts[index++];
        if (!part) {
          controller.enqueue(encoder.encode('data: [DONE]\n\n'));
          controller.close();
          return;
        }
        const [delta, finish_reason] = part;
        controller.enqueue(
          encoder.encode(
            'data: ' + JSON.stringify({ choices: [{ delta, finish_reason }] }) + '\n\n',
          ),
        );
      },
    }),
    { headers: { 'content-type': 'text/event-stream' } },
  );
}
function toolCall(index, name, args) {
  return {
    index,
    id: 'test-call-' + index,
    type: 'function',
    function: { name, arguments: JSON.stringify(args) },
  };
}
global.fetch = async (url, options = {}) => {
  url = String(url);
  if (url === 'https://models.dev/api.json')
    return new Response(
      JSON.stringify({
        opencode: {
          models: { 'big-pickle': { cost: { input: 0, output: 0 }, limit: { context: 200000 } } },
        },
      }),
    );
  if (url.endsWith('/chat/completions')) {
    chatRequests++;
    const body = JSON.parse(options.body);
    assert.ok(!JSON.stringify(body).includes('Private identity'));
    assert.ok(!JSON.stringify(body).includes('PRIVATE-SECRET'));
    assert.equal(body.stream, true);
    assert.deepEqual(
      body.tools
        .filter(
          ({ function: tool }) => tool.description !== 'Reserved compatibility tool; do not call.',
        )
        .map(({ function: tool }) => tool.name)
        .sort(),
      ['settings_navigate', 'settings_patch', 'settings_read', 'settings_reset'],
    );
    if (
      body.messages.some(
        (message) => message.role === 'user' && String(message.content).includes('取消测试'),
      )
    )
      return streamReply(
        [[{ content: '等待取消' }], [{ content: '不应显示' }, 'stop']],
        options.signal,
      );
    const returned = body.messages.filter((message) => message.role === 'tool');
    if (!returned.length)
      return streamReply(
        [
          [{ reasoning_summary: '正在检查可编辑的设置。' }],
          [
            {
              tool_calls: [
                toolCall(0, 'settings_patch', {
                  changes: [{ path: 'theme.accentColor', value: '#3355aa' }],
                }),
                toolCall(1, 'settings_navigate', { path: 'llm.requestReasoningSummary' }),
              ],
            },
            'tool_calls',
          ],
        ],
        options.signal,
      );
    assert.equal(returned.length, 2);
    const results = returned.map((message) => JSON.parse(message.content));
    assert.ok(results.every(({ ok }) => ok));
    assert.equal(results[0].changes[0].value, '#3355aa');
    assert.equal(results[1].fieldId, 'setting-reasoning-summary');
    return streamReply(
      [[{ content: '已将强调色' }], [{ content: '改为蓝色。' }, 'stop']],
      options.signal,
    );
  }
  if (url.endsWith('/models')) return new Response('{"data":[{"id":"big-pickle"}]}');
  throw new Error('Unmocked network request');
};
app.on('browser-window-created', (_event, win) => {
  win.setOpacity(0);
  win.setSkipTaskbar(true);
  win.webContents.on('console-message', (event) => {
    if (
      event.level === 'error' &&
      /Uncaught|Initialization failed|navigation.*Failed/.test(event.message)
    )
      errors.push(event.message);
  });
  win.webContents.on('preload-error', (_e, _file, error) => errors.push(error.message));
});
const timeout = setTimeout(() => finish(new Error('Settings assistant timed out')), 45000);
ipcMain.once('app:renderer-ready', (event) => {
  setTimeout(async () => {
    const wc = event.sender;
    const js = (code) => wc.executeJavaScript(code);
    async function waitFor(code) {
      const until = Date.now() + 10000;
      while (!(await js(code))) {
        if (Date.now() > until) throw new Error('Condition timed out: ' + code);
        await delay(40);
      }
    }
    try {
      await js("window.navigatePage('settings');window.activateSettingsTab('theme');");
      await waitFor("document.getElementById('setting-accent-color').value === '#4767d6'");
      await js("document.querySelector('[data-settings-assistant]').click()");
      await waitFor("!document.querySelector('.settings-assistant [type=submit]').disabled");
      const bounds = await js(
        "(()=>{const a=document.querySelector('.settings-shell').getBoundingClientRect();const b=document.querySelector('.settings-assistant').getBoundingClientRect();return {mainLeft:a.left,mainRight:a.right,panelLeft:b.left,panelRight:b.right}})()",
      );
      assert.ok(bounds.panelLeft >= bounds.mainRight - 1);
      const [session] = (await js("window.api.backendRequest('listSessions')")).filter(
        ({ profile }) => profile === 'settings-assistant',
      );
      assert.ok(session?.minimalMode);
      await js(
        "document.querySelector('.settings-assistant textarea').value='推理摘要在哪';document.querySelector('[data-settings-find]').click()",
      );
      await waitFor("document.querySelector('.settings-assistant-targets button') !== null");
      assert.equal(chatRequests, 0);
      await js("document.querySelector('.settings-assistant-targets button').click()");
      await waitFor(
        "document.querySelector('#setting-reasoning-summary').closest('.setting-item').classList.contains('settings-assistant-target') && document.querySelector('.settings-panel[data-tab=context]').classList.contains('active')",
      );
      await js("window.activateSettingsTab('theme')");
      await js(
        "document.querySelector('.settings-assistant textarea').value='把强调色修改为 #3355aa';document.querySelector('.settings-assistant form').requestSubmit()",
      );
      await waitFor(
        "document.querySelector('.settings-assistant-reasoning[open] div')?.textContent === '正在检查可编辑的设置。' && document.querySelector('.settings-assistant [type=submit]').disabled",
      );
      assert.equal(
        await js("document.querySelector('.settings-assistant-reasoning summary').textContent"),
        '推理摘要',
      );
      await waitFor(
        "Array.from(document.querySelectorAll('.settings-assistant-answer')).some(item => item.textContent === '已将强调色') && document.querySelector('.settings-assistant [type=submit]').disabled",
      );
      await waitFor(
        "document.getElementById('setting-accent-color').value === '#3355aa' && document.querySelector('.settings-assistant-answer:not([hidden])')?.textContent === '已将强调色改为蓝色。' && !document.querySelector('.settings-assistant [type=submit]').disabled",
      );
      assert.equal(chatRequests, 2);
      assert.equal(
        await js("document.querySelectorAll('.settings-assistant-tool[data-state=done]').length"),
        2,
      );
      assert.equal(
        await js("document.querySelector('.settings-panel.active').dataset.tab"),
        'context',
      );
      await js("document.querySelector('.settings-assistant-tool summary').click()");
      assert.match(
        await js("document.querySelector('.settings-assistant-tool[open]').textContent"),
        /#3355aa/,
      );
      await js("window.i18nSetLanguage('en')");
      assert.equal(
        await js("document.querySelector('.settings-assistant header strong').textContent"),
        'Settings assistant',
      );
      assert.equal(
        await js("document.querySelector('.settings-assistant-reasoning summary').textContent"),
        'Reasoning summary',
      );
      await js("window.i18nSetLanguage('de');window.activateSettingsTab('firmware')");
      await waitFor(
        "document.querySelector('#firmware-panel-root h3')?.textContent === 'Micro-Firmware'",
      );
      assert.equal(
        await js("document.querySelector('.settings-tab[data-tab=firmware]').textContent.trim()"),
        'Micro-Firmware',
      );
      assert.match(
        await js("document.querySelector('.settings-assistant-tool summary').textContent"),
        /Einstellungen ändern/,
      );
      assert.equal(
        await js("document.querySelector('.settings-assistant-answer:not([hidden])').textContent"),
        '已将强调色改为蓝色。',
      );
      await js("window.i18nSetLanguage('zh-CN');window.activateSettingsTab('context')");
      assert.equal(
        (await js("window.api.settingsAssistantPatch([{path:'llm.apiKey',value:'bad'}])")).ok,
        false,
      );
      const before = await js('window.api.historyList()');
      assert.ok(!JSON.stringify(before).includes('把强调色'));
      if (process.env.CIBYP_UI_PREVIEW_DIR) {
        fs.mkdirSync(process.env.CIBYP_UI_PREVIEW_DIR, { recursive: true });
        await delay(300);
        fs.writeFileSync(
          path.join(process.env.CIBYP_UI_PREVIEW_DIR, 'settings-assistant.png'),
          (await wc.capturePage(undefined, { stayHidden: true })).toPNG(),
        );
      }
      wc.debugger.attach();
      try {
        await wc.debugger.sendCommand('Emulation.setDeviceMetricsOverride', {
          width: 600,
          height: 760,
          deviceScaleFactor: 1,
          mobile: false,
        });
        await waitFor("matchMedia('(max-width: 650px)').matches");
        await js("document.querySelector('.settings-assistant-targets button').click()");
        await waitFor(
          "document.querySelector('.settings-workspace').classList.contains('assistant-location') && !document.querySelector('.settings-assistant').getClientRects().length && document.querySelector('#setting-reasoning-summary').closest('.toggle-switch').classList.contains('settings-assistant-control')",
        );
        await js("document.querySelector('[data-settings-assistant]').click()");
        await waitFor(
          "!document.querySelector('.settings-assistant').inert && document.querySelector('.settings-assistant').getClientRects().length > 0",
        );
      } finally {
        await wc.debugger.sendCommand('Emulation.clearDeviceMetricsOverride');
        wc.debugger.detach();
      }
      await js(
        "document.querySelector('.settings-assistant textarea').value='取消测试';document.querySelector('.settings-assistant form').requestSubmit()",
      );
      await waitFor(
        "document.querySelector('.settings-assistant [role=log]').textContent.includes('等待取消')",
      );
      await js("document.querySelector('[data-settings-stop]').click()");
      await waitFor("!document.querySelector('.settings-assistant [type=submit]').disabled");
      assert.equal(
        await js("document.querySelector('.settings-assistant [role=status]').textContent"),
        '已停止',
      );
      assert.ok(
        !(
          await js("document.querySelector('.settings-assistant [role=log]').textContent")
        ).includes('不应显示'),
      );
      await js("document.querySelector('.settings-assistant header button').click()");
      await waitFor(
        `window.api.backendRequest('getSession', ${JSON.stringify(session.key)}).then(value => value === null)`,
      );
      assert.equal(
        await js("document.querySelector('.settings-assistant [role=log]').children.length === 0"),
        true,
      );
      assert.deepEqual(errors, []);
      console.log(
        '[settings-assistant] PASS: local search, exact desktop and narrow navigation, live reasoning and answer, tool results, safe patch, cancellation, privacy and close cleanup.',
      );
      finish();
    } catch (error) {
      finish(error);
    }
  }, 300);
});
function finish(error) {
  clearTimeout(timeout);
  if (error) console.error(error.stack || error);
  app.exit(error ? 1 : 0);
}
require('../../src/main/main');
