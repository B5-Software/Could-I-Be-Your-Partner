/* SPDX-License-Identifier: GPL-3.0-or-later */
// Real shared renderer and backend. LLM responses are local fixtures; no user data.
const { app, ipcMain, BrowserWindow } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');
const memoryProfile = process.argv.includes('--memory-profile');
if (!memoryProfile) app.disableHardwareAcceleration();
const nativeCodeOSS = process.argv.includes('--native-codeoss');
if (!nativeCodeOSS) {
  // CI shell coverage does not download an IDE. The explicit native run uses the real runtime.
  require('../../src/main/services/codeoss-service').CodeOSSService.prototype.open =
    async function (directory) {
      return { ok: true, path: directory, location: 'host' };
    };
}
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'cibyp-frontends-'));
const workspace = path.join(profile, 'workspace');
for (const name of ['data', 'documents', 'workspace']) fs.mkdirSync(path.join(profile, name));
const webChatWorkspace = path.join(profile, 'Web Chat Workspace');
fs.mkdirSync(path.join(webChatWorkspace, 'browser-directory-fixture'), { recursive: true });
fs.writeFileSync(path.join(workspace, 'notes.md'), '# Shared workspace\n');
app.setPath('userData', profile);
app.setPath('documents', path.join(profile, 'documents'));
fs.writeFileSync(
  path.join(profile, 'data/settings.json'),
  JSON.stringify({
    onboardingCompleted: true,
    runtime: { location: 'host' },
    trayEnabled: false,
    closeToTray: 'never',
    notifications: { enabled: false },
    updates: { autoCheckEnabled: false },
    voice: { wakeEnabled: false },
    automaticMemory: { enabled: false },
    decision: { enabled: false },
    tarotVisible: false,
    animations: false,
    modalAnimations: false,
    theme: { frontend: 'v1', mode: 'light', accentColor: '#3d4148', backgroundColor: '#f7f8fa' },
    codeMode: { lastWorkspace: workspace },
    imageGen: {
      provider: 'openai',
      model: 'studio-fixture',
      apiUrl: 'http://image.fixture.local/v1/images/generations',
      apiKey: 'fixture',
      n: 2,
    },
    llm: {
      provider: 'openai-compat',
      apiUrl: 'http://fixture.local/v1',
      apiKey: 'fixture',
      model: 'Fixture model',
      streamResponses: false,
    },
  }),
);
let hold = false;
let release;
let calls = 0;
require('../../src/main/net-proxy').install = () => {};
const realFetch = global.fetch;
global.fetch = async (url, options) => {
  if (String(url).includes('image.fixture.local')) {
    assert.equal(JSON.parse(options.body).n, 1);
    const data = fs.readFileSync(
      path.resolve(
        __dirname,
        JSON.parse(options.body).prompt.includes('frame only')
          ? '../../src/renderer/assets/avatar-frames/bloom.png'
          : '../../assets/icons/icons/512x512.png',
      ),
      'base64',
    );
    return Response.json({ data: [{ b64_json: data }] });
  }
  if (String(url).includes('fixture.local')) {
    calls++;
    if (hold)
      await new Promise((resolve) => {
        release = resolve;
      });
    return new Response(
      JSON.stringify({
        choices: [
          {
            message: {
              role: 'assistant',
              content:
                'The same task continued across both interfaces.\n\n| Interface | Backend |\n| --- | --- |\n| V1 | Shared |\n| V2 | Shared |',
            },
            finish_reason: 'stop',
          },
        ],
        usage: { prompt_tokens: 32, completion_tokens: 20, total_tokens: 52 },
      }),
      { headers: { 'content-type': 'application/json' } },
    );
  }
  if (/^http:\/\/127\.0\.0\.1:/.test(String(url))) return realFetch(url, options);
  return new Response('{}', { headers: { 'content-type': 'application/json' } });
};
require('undici').fetch = global.fetch;
const errors = [];
app.on('browser-window-created', (_event, win) => {
  win.setOpacity(0);
  win.setSkipTaskbar(true);
  win.webContents.setBackgroundThrottling(false);
  win.webContents.on('console-message', (event) => {
    if (event.level === 'error') console.error('[renderer]', event.message.slice(0, 300));
    if (
      event.level === 'error' &&
      /Uncaught|Initialization failed|Failed to load /.test(event.message)
    )
      errors.push(event.message);
  });
});
let finished = false;
const timeout = setTimeout(
  () => finish(new Error('Frontend shell verification timed out')),
  180000,
);
function finish(error) {
  if (finished) return;
  finished = true;
  clearTimeout(timeout);
  hold = false;
  release?.();
  if (error) console.error('[frontend-shell] FAIL', error);
  else if (process.argv.includes('--v3-reference'))
    console.log('[frontend-shell] PASS: captured V2 reference windows and measurements');
  else
    console.log(
      '[frontend-shell] PASS: shared components, active task, drafts, settings, modes, keyboard, responsive layout and screenshots',
    );
  app.exit(error ? 1 : 0);
}
const checkHelpers = `
  const check = (v, message) => { if(!v) throw new Error(message); };
  const until = async (fn, message = 'Condition timed out') => { const end = Date.now()+30000; while(!(await fn())) { if(Date.now()>end) throw new Error(message + ' (' + String(fn).slice(0,210) + ')'); await new Promise(r=>setTimeout(r,40)); } };
  const paint = () => new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));
`;
async function until(check, message, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(message);
    await new Promise((resolve) => setTimeout(resolve, 60));
  }
}
ipcMain.once('app:renderer-ready', (event) =>
  setTimeout(async () => {
    const contents = event.sender;
    const win = BrowserWindow.fromWebContents(contents);
    // Windows runners can request reduced motion globally. Control it explicitly
    // so both enabled transitions and reduced-motion behavior are exercised.
    const motionPreference = (value) =>
      contents.debugger.sendCommand('Emulation.setEmulatedMedia', {
        features: [{ name: 'prefers-reduced-motion', value }],
      });
    const screenshot = async (name) => {
      const destination = path.resolve(
        __dirname,
        '../../.cache/screenshots/frontend-' + name + '.png',
      );
      fs.mkdirSync(path.dirname(destination), { recursive: true });
      fs.writeFileSync(destination, (await win.capturePage()).toPNG());
      console.log('[frontend-shell] screenshot', name);
    };
    try {
      contents.debugger.attach('1.3');
      await motionPreference('no-preference');
      win.setContentSize(1440, 940);
      if (memoryProfile) {
        await require('./memory-profile.cjs')(contents, checkHelpers, profile);
        return finish();
      }
      if (process.argv.includes('--chat-only')) {
        await require('./chat-interactions.cjs')(contents, checkHelpers, screenshot);
        return finish();
      }
      if (process.argv.includes('--studio-only')) {
        await require('./studio-and-cas.cjs')(contents, checkHelpers, screenshot);
        return finish();
      }
      await contents.executeJavaScript(`(async () => { ${checkHelpers}
      await until(()=>window.CibypFrontendShell && window.__sessionManager);
      check(document.documentElement.dataset.frontend==='v1','V1 default changed');
      window.__sharedManager=window.__sessionManager;
      window.__sharedAgent=window.__sessionManager.getActive('chat').agent;
      window.__sharedInput=document.getElementById('chat-input');
      window.__sharedComponents=[...document.querySelectorAll('#main-content > .page, .nav-item, .mode-btn, #btn-send, #btn-camera, #btn-attach-file, #btn-mic, #btn-todo-toggle')];
      await window.__sharedAgent.setMinimalMode(true);
      document.getElementById('chat-input').value='Keep the project requirements.';
      document.getElementById('btn-send').click();
    })()`);
      await contents.executeJavaScript(
        `(async()=>{${checkHelpers} await until(()=>!window.__sharedAgent.running && document.getElementById('chat-messages').textContent.includes('The same task continued'));})()`,
      );
      const verifyRequestRail = () =>
        contents.executeJavaScript(`(async () => { ${checkHelpers}
        const list = document.getElementById('chat-messages');
        const rail = list.previousElementSibling;
        const stops = rail.querySelector('.request-jump-stops');
        const top = list.scrollTop;
        const fixtures = Array.from({ length: 140 }, (_, i) => {
          const item = document.createElement('div');
          item.className = 'message user';
          item.innerHTML = '<div class="message-content">Request ' + i + '</div>';
          return item;
        });
        list.append(...fixtures);
        await until(() => rail.classList.contains('is-overflowing'), 'Long request index did not overflow');
        await paint();
        check(stops.scrollHeight > stops.clientHeight && stops.firstElementChild.offsetHeight >= 13, 'Request markers shrank to fit');
        stops.scrollTop = 0;
        await until(() => !rail.querySelector('.later').hidden, 'No later request indicator');
        const before = list.scrollTop;
        stops.dispatchEvent(new WheelEvent('wheel', {deltaY:90,bubbles:true,cancelable:true}));
        await paint();
        check(stops.scrollTop > 0 && before === list.scrollTop, 'Request wheel moved the conversation');
        await until(() => !rail.querySelector('.earlier').hidden, 'No earlier request indicator');
        stops.scrollTop = stops.scrollHeight;
        await until(() => rail.querySelector('.later').hidden, 'Later request indicator stayed at the end');
        fixtures.forEach(item => item.remove());
        await until(() => !rail.classList.contains('is-overflowing'), 'Long index state survived cleanup');
        list.scrollTop = top;
        await paint();
      })()`);
      await verifyRequestRail();
      hold = true;
      await contents.executeJavaScript(`(async()=>{${checkHelpers}
      document.getElementById('chat-input').value='Continue working while the interface switches.';
      document.getElementById('btn-send').click();
      await until(()=>window.__sharedAgent.running);
      document.getElementById('chat-input').value='Draft survives the switch';
      document.getElementById('chat-input').dispatchEvent(new Event('input',{bubbles:true}));
      window.navigatePage('settings'); window.activateSettingsTab('theme');
      await until(()=>document.getElementById('setting-frontend').value==='v1');
      const selector=document.getElementById('setting-frontend'); selector.value='v2'; selector.dispatchEvent(new Event('change',{bubbles:true}));
      await until(()=>document.documentElement.dataset.frontend==='v2');
      check(window.__sharedAgent.running, 'Switch stopped the running Agent');
      check(window.__sharedManager===window.__sessionManager, 'Switch replaced session manager');
      check(window.__sharedInput===document.getElementById('chat-input'), 'Switch replaced composer');
      check(document.getElementById('chat-input').value==='Draft survives the switch','Draft was lost');
      check(window.__sharedComponents.every(node=>node.isConnected),'Feature component was replaced');
      check(document.getElementById('session-tabs-host').closest('#sidebar'),'Sessions not in V2 sidebar');
      check(document.querySelector('.mode-switcher').closest('#sidebar'),'Modes not in V2 sidebar');
      for (const value of ['v1', 'v2', 'v1', 'v2']) {
        selector.value=value; selector.dispatchEvent(new Event('change',{bubbles:true}));
        await until(()=>document.documentElement.dataset.frontend===value, 'Appearance switch failed ' + value);
        await paint();
        check((await window.api.getSettings()).theme.frontend===value, 'Appearance not saved ' + value);
        check(window.__sharedAgent.running && window.__sharedManager===window.__sessionManager,'Switch interrupted the active session');
        check(window.__sharedInput===document.getElementById('chat-input') && window.__sharedInput.value==='Draft survives the switch','Switch lost draft');
        check(!!document.querySelector('#sidebar #session-tabs-host')===(value!=='v1'),'Wrong sidebar layout');
        check(document.querySelectorAll('#session-tabs-host').length===1,'Duplicate sessions');
        if (window.api.platform==='win32') check(!document.getElementById('open-rust-window').hidden, 'Rust launcher missing');
      }
      window.navigatePage('chat'); await paint();
    })()`);
      assert.ok(release, 'The real model request was not held');
      hold = false;
      release();
      await contents.executeJavaScript(
        `(async()=>{${checkHelpers} await until(()=>!window.__sharedAgent.running); const av=document.querySelector('#chat-messages .message-avatar'); check(av && getComputedStyle(av).display==='none','Chat avatar should be hidden in V2'); await paint();})()`,
      );
      await verifyRequestRail();
      await screenshot('v2-chat-light');
      await contents.executeJavaScript(`(async()=>{${checkHelpers}
        const button=document.querySelector('.chat-input-area .v2-composer-approval');
        check(button && button.dataset.policy==='ask', 'Missing approval policy pill');
        check(document.getElementById('btn-attach-file').getBoundingClientRect().right <= button.getBoundingClientRect().left, 'Attachment overlaps policy');
        button.click();
        const rows=document.querySelectorAll('.v2-approval-menu [role=radio]');
        check(rows.length===3 && rows[0].getAttribute('aria-checked')==='true','Approval choices unavailable');
        await paint();
      })()`);
      await screenshot('v2-approval');
      await contents.executeJavaScript(`(async()=>{${checkHelpers}
        const button=document.querySelector('.chat-input-area .v2-composer-approval');
        document.querySelector('.v2-approval-menu [data-policy=assist]').click();
        await until(()=>button.dataset.policy==='assist','Switch current conversation to assisted review');
        check((await window.api.getSettings()).approval.defaultPolicy==='ask','Session change modified global policy');
        button.click();
        document.querySelector('.approval-menu-reset').click();
        await until(()=>button.dataset.policy==='ask','Reset conversation policy');
        button.click();
        document.querySelector('.approval-menu-header button').click();
        await until(()=>document.querySelector('.settings-panel[data-tab=security].active .approval-choices:not([hidden])'),'Security settings link');
        const reviewer=document.getElementById('setting-approval-reviewer');
        reviewer.value='system-one'; reviewer.dispatchEvent(new Event('change',{bubbles:true}));
        await until(async()=>(await window.api.getSettings()).approval.reviewer==='system-one','Independent reviewer');
        reviewer.value='llm'; reviewer.dispatchEvent(new Event('change',{bubbles:true}));
        await until(async()=>(await window.api.getSettings()).approval.reviewer==='llm','Restore LLM reviewer');
        document.querySelector('.approval-choices [data-policy=assist]').click();
        await until(async()=>(await window.api.getSettings()).approval.defaultPolicy==='assist','Change policy default');
        await until(()=>button.dataset.policy==='assist','Inherited policy did not update');
        document.querySelector('.approval-choices [data-policy=ask]').click();
        await until(async()=>(await window.api.getSettings()).approval.defaultPolicy==='ask','Restore policy');
        window.activateSettingsTab('context');
        const strategy=document.getElementById('setting-context-prune');
        check(!strategy.checked && document.getElementById('setting-context-semantic').checked,'Default compaction strategies');
        strategy.click();
        await until(async()=>(await window.api.getSettings()).contextCompaction.pruneToolResults===true,'Opt in to tool result shortening');
        strategy.click();
        await until(async()=>(await window.api.getSettings()).contextCompaction.pruneToolResults===false,'Opt out of shortening');
        window.navigatePage('chat'); await paint();
      })()`);
      if (process.argv.includes('--v3-reference')) {
        const geometry = {};
        const comprehensive = process.argv.includes('--all-settings');
        async function captureLayout(name, selectors) {
          geometry[name] = await contents.executeJavaScript(`(() => {
            const result = { width: innerWidth, height: innerHeight, dpr: devicePixelRatio };
            for (const selector of ${JSON.stringify(selectors)}) {
              const element = document.querySelector(selector);
              if (!element) continue;
              const { x, y, width, height } = element.getBoundingClientRect();
              const { fontSize, fontWeight, lineHeight, backgroundColor, color } = getComputedStyle(element);
              result[selector] = [x, y, width, height, fontSize, fontWeight, lineHeight, backgroundColor, color];
            }
            return result;
          })()`);
          await screenshot('v2-' + name);
        }
        const chatSelectors = [
          '#chat-messages',
          '#chat-messages .message.user',
          '#chat-messages .user .message-content',
          '#chat-messages .user .message-time',
          '#chat-messages .message.assistant',
          '#chat-messages .assistant .message-content',
          '#chat-messages .assistant p',
          '#chat-messages .assistant .message-time',
          '#chat-messages table',
          '#chat-messages th',
          '#chat-messages td',
          '#page-chat .input-wrapper',
          '#chat-input',
          '#page-chat .input-actions',
          '#page-chat .v2-composer-model',
          '#page-chat .v2-composer-location',
          '#btn-send',
          '#page-chat .request-jump',
          '#page-chat .request-jump-stop',
        ];
        await captureLayout('chat-compact', chatSelectors);
        if (comprehensive) {
          await contents.executeJavaScript(`(async()=>{${checkHelpers}
            document.getElementById('osk-toggle-btn').click();
            await until(() => document.querySelector('#oskey:not(.hidden) .oskey-key'));
            await paint();
          })()`);
          await captureLayout('keyboard', [
            '#oskey',
            '.oskey-titlebar',
            '#oskey-candidates',
            '.oskey-key',
            '.oskey-nav-row',
            '#oskey-space',
          ]);
          await contents.executeJavaScript("document.getElementById('osk-toggle-btn').click()");
        }
        for (const density of ['comfortable', 'spacious', 'compact']) {
          await contents.executeJavaScript(`(async()=>{${checkHelpers}
            document.documentElement.dataset.density='${density}';
            await paint();
          })()`);
          if (density !== 'compact') await captureLayout('chat-' + density, chatSelectors);
        }
        for (const [name, selector, details] of [
          [
            'jump',
            '#page-chat .request-jump-stop',
            [
              '#page-chat .request-jump-preview',
              '#page-chat .request-jump-preview strong',
              '#page-chat .request-jump-preview p',
              '#page-chat .request-jump-meta',
            ],
          ],
          [
            'context',
            '#chat-context-indicator',
            [
              '.context-tooltip',
              '.context-tooltip-title',
              '.context-tooltip-mini-ring',
              '.context-tooltip-row',
            ],
          ],
          [
            'session',
            '#chat-session-tabs .session-tab',
            [
              '#session-tab-popover',
              '.stp-title',
              '.stp-label',
              '.stp-value',
              '.stp-right-title',
              '.stp-ctx-row',
              '.stp-ctx-bar',
              '.stp-ctx-total',
            ],
          ],
        ]) {
          const point = await contents.executeJavaScript(`(() => {
            const b=document.querySelector('${selector}').getBoundingClientRect();
            return {x:Math.round(b.x + b.width/2), y:Math.round(b.y+b.height/2)};
          })()`);
          contents.sendInputEvent({ type: 'mouseMove', ...point });
          await new Promise((resolve) => setTimeout(resolve, 700));
          await captureLayout(name, [selector, ...details]);
          if (!geometry[name][details[0]]?.[2]) throw Error('Missing V2 hover reference: ' + name);
        }
        contents.sendInputEvent({ type: 'mouseMove', x: 20, y: 15 });
        await contents.executeJavaScript(`(async()=>{${checkHelpers}
          window.navigatePage('settings'); window.activateSettingsTab('overview'); await paint();
        })()`);
        let previous;
        const tabs = comprehensive
          ? await contents.executeJavaScript(
              "[...document.querySelectorAll('.settings-tab[data-tab]')].map(el=>el.dataset.tab).filter(id=>id!=='debug').concat('debug')",
            )
          : [
              'overview',
              'fonts',
              'language',
              'context',
              'security',
              'network',
              'budget',
              'voice',
              'theme',
              'debug',
            ];
        for (const tab of tabs) {
          assert.match(tab, /^[a-z0-9-]+$/);
          await contents.executeJavaScript(`(async()=>{${checkHelpers}
            window.activateSettingsTab('${tab}');
            await until(() => document.querySelector('.settings-panel.active')?.dataset.tab === '${tab}');
            await paint();
          })()`);
          // capturePage can still return the previous compositor frame on Windows.
          await new Promise((resolve) => setTimeout(resolve, 120));
          await until(
            async () => {
              const pixels = (await win.capturePage()).toBitmap();
              if (previous?.equals(pixels)) return false;
              previous = pixels;
              return true;
            },
            'Stale V2 settings surface: ' + tab,
            5000,
          );
          await captureLayout('settings-' + tab, [
            '.settings-panel.active',
            '.settings-panel.active .settings-group',
            '.settings-panel.active h3',
            '.settings-panel.active label',
            '.settings-panel.active select',
            '.settings-panel.active .setting-hint',
          ]);
          if (comprehensive && tab === 'ai') {
            await contents.executeJavaScript(`(async()=>{${checkHelpers}
              await until(() => document.querySelector('#setting-ai-avatar-frame-grid .avatar-studio-open'));
              document.querySelector('#setting-ai-avatar-frame-grid .avatar-studio-open').click();
              await until(() => document.querySelector('.avatar-studio[open] .studio-curated img')?.complete);
              await paint();
            })()`);
            await captureLayout('avatar-studio', [
              '.avatar-studio',
              '.studio-compose',
              '.studio-curated',
              '.studio-library',
            ]);
            await contents.executeJavaScript(
              "document.querySelector('.avatar-studio [data-close]').click()",
            );
          }
          if (comprehensive)
            geometry['settings-' + tab].controls = await contents.executeJavaScript(`(() => {
            const root = document.querySelector('.settings-panel.active');
            return [...root.querySelectorAll('h3, h4, input, select, textarea, button, label, .setting-hint')].flatMap(el => {
              const {x, y, width, height} = el.getBoundingClientRect();
              if (width < 1 || height < 1) return [];
              const {fontSize, fontWeight, lineHeight} = getComputedStyle(el);
              const label = el.matches('input, select, textarea') ? '' : el.textContent.trim().replace(/\\s+/g,' ').slice(0,72);
              return [[el.localName, el.id, label, ...[x, y, width, height].map(Math.round), fontSize, fontWeight, lineHeight]];
            });
          })()`);
        }
        await contents.executeJavaScript(`(async()=>{${checkHelpers}
          document.getElementById('debug-processes').click();
          await until(()=>document.querySelector('#debug-task-manager[open] tbody tr'));
          await paint();
        })()`);
        await captureLayout('task-manager', [
          '#debug-task-manager',
          '#debug-task-manager header',
          '#debug-task-manager tbody tr',
          '#debug-task-manager footer',
        ]);
        if (comprehensive) {
          await contents.executeJavaScript("document.getElementById('debug-task-manager').close()");
          for (const page of [
            'tools',
            'skills',
            'knowledge',
            'memory',
            'automation',
            'history',
            'superagent',
            'quant',
            'about',
            'babe',
            'code',
          ]) {
            await contents.executeJavaScript(`(async()=>{${checkHelpers}
              window.navigatePage('${page}');
              await until(()=>document.getElementById('page-${page}')?.classList.contains('active'));
              await paint();
            })()`);
            await new Promise((resolve) => setTimeout(resolve, 320));
            await captureLayout(page, [
              '#page-' + page,
              '#page-' + page + ' h2',
              '#page-' + page + ' .page-header',
            ]);
          }
        }
        fs.writeFileSync(
          path.resolve(__dirname, '../../.cache/screenshots/v2-measurements.json'),
          JSON.stringify(geometry, null, 2),
        );
        return finish();
      }
      await contents.executeJavaScript(`(async()=>{${checkHelpers}
        const icons=[...document.querySelectorAll('.fa-solid,.fa-regular,.fa-brands,.fas,.far,.fab,.fa')];
        const missing=icons.filter(el=>!getComputedStyle(el).getPropertyValue('--tabler-icon')).map(el=>el.className);
        check(icons.length>50 && !missing.length,'V2 missing icons '+[...new Set(missing)].join(', '));
        const dynamic=document.createElement('i');
        dynamic.className='fa-solid fa-spinner fa-spin';
        document.body.appendChild(dynamic);
        const mask=()=>getComputedStyle(dynamic,'::before').maskImage;
        const busy=mask();
        dynamic.className='fa-solid fa-check';
        check(busy.includes('data:image/svg+xml') && mask()!=='none' && busy!==mask(),'V2 dynamic icon replacement failed');
        dynamic.remove();
        window.navigatePage('settings'); window.activateSettingsTab('network-privacy');
        await until(()=>document.querySelector('.settings-panel[data-tab="network-privacy"]').classList.contains('active'));
        const settings=await window.api.getSettings();
        check(settings.networkPrivacy.tor.enabled===false,'Network privacy must be opt-in');
        const initial=await window.api.privacyTorStatus(); check(initial.phase==='stopped','Tor must not start by visiting settings');
        const catalog=await window.api.backendRequest('settings:catalog');
        check(catalog.fields.some(field=>field.path==='networkPrivacy.tor.enabled' && field.category==='network-privacy'),'Shared settings catalog is missing privacy');
        check(document.getElementById('setting-privacy-tor-enabled').closest('.toggle-switch'),'Privacy checkbox was not styled as a switch');
        const bridgeInput=document.getElementById('setting-privacy-tor-bridges');
        bridgeInput.value='invalid transport bridge';
        bridgeInput.dispatchEvent(new Event('change',{bubbles:true}));
        await until(()=>document.getElementById('privacy-tor-status').textContent.includes(' · '));
        check((await window.api.getSettings()).networkPrivacy.tor.bridges===settings.networkPrivacy.tor.bridges,'Invalid bridge was saved');
        bridgeInput.value=settings.networkPrivacy.tor.bridges||'';
        bridgeInput.dispatchEvent(new Event('change',{bubbles:true}));
        await until(()=>!document.getElementById('privacy-tor-status').textContent.includes(' · '));
        await paint();
      })()`);
      await screenshot('network-privacy');
      await contents.executeJavaScript(`(async()=>{${checkHelpers}
        window.activateSettingsTab('llm');
        check(document.querySelector('#setting-opencode-transport option[value="sdk"]'),'SDK request engine is missing');
        const select=document.getElementById('setting-opencode-transport'); select.value='sdk'; select.dispatchEvent(new Event('change',{bubbles:true}));
        await until(async()=>(await window.api.getSettings()).llm.opencodeTransport==='sdk');
        select.value='cibyp';select.dispatchEvent(new Event('change',{bubbles:true}));
        await until(async()=>(await window.api.getSettings()).llm.opencodeTransport==='cibyp');
        window.navigatePage('chat');await paint();
      })()`);
      await contents.executeJavaScript(`(async()=>{${checkHelpers}
        check(getComputedStyle(document.querySelector('.titlebar-center')).webkitAppRegion==='drag','Titlebar blank center is not draggable');
        check(getComputedStyle(document.getElementById('btn-close')).webkitAppRegion==='no-drag','Window button lost click target');
        const idle=document.querySelector('.session-status-dot.idle'); if(idle) check(getComputedStyle(idle).display==='none','Idle session dot still visible');
        const before=await window.api.getSettings();
        await window.api.setSettings({llm:{pool:[{id:'fixture-primary',label:'Fixture model',model:'Fixture model',provider:'openai-compat',apiUrl:'http://fixture.local/v1',apiKey:'fixture',effort:'off',enabled:true},{id:'fixture-reasoning',label:'Reasoning model',model:'gpt-5',provider:'openai-compat',apiUrl:'http://fixture.local/v1',apiKey:'fixture',effort:'high',enabled:true}]}});
        document.querySelector('.chat-input-area .v2-composer-model').click();
        await until(()=>document.querySelector('.reasoning-picker-model')?.textContent.includes('Fixture'));
        document.querySelector('.reasoning-picker-model').click();
        await until(()=>document.querySelector('.model-picker-option[data-entry-id="fixture-reasoning"]'));
        document.querySelector('.model-picker-option[data-entry-id="fixture-reasoning"]').click();
        await until(()=>!document.querySelector('.model-picker'));
        check(window.__sharedAgent.getActiveModelId()==='gpt-5','Model selection did not reach backend');
        check(document.querySelector('.chat-input-area .v2-composer-model span').textContent==='Reasoning model','Composer did not use the custom model name');
        check((await window.api.getSettings()).llm.model===before.llm.model,'Session selection changed global default');
        document.querySelector('.chat-input-area .v2-composer-model').click();
        await until(()=>document.querySelector('.reasoning-picker input')?.max==='4');
        const slider=document.querySelector('.reasoning-picker input'); slider.value='2';slider.dispatchEvent(new Event('input'));slider.dispatchEvent(new Event('change'));
        await until(()=>!document.querySelector('.reasoning-picker')?.hasAttribute('aria-busy') && window.__sharedAgent.getActiveReasoningEffort()==='low');
        document.querySelector('.reasoning-picker-reset').click();
        await until(()=>!document.querySelector('.reasoning-picker')?.hasAttribute('aria-busy') && window.__sharedAgent.getActiveReasoningEffort()==='high');
        window.__effortPanel=document.querySelector('.reasoning-picker');
        await window.api.setSettings({animations:true}); await until(()=>document.documentElement.dataset.animations!=='off'); await paint();
        check(document.querySelector('.reasoning-picker')===window.__effortPanel,'Repeated appearance notification closed slider');
        check(parseFloat(getComputedStyle(document.querySelector('.reasoning-picker-thumb')).transitionDuration)>0,'Slider has no step transition');
        const request=window.CibypBackendViews.request;
        window.CibypBackendViews.request=async (...args)=>{ if(args[0]==='setSessionReasoning') await new Promise(r=>setTimeout(r,120)); return request(...args); };
        slider.value='1';slider.dispatchEvent(new Event('input'));slider.dispatchEvent(new Event('change'));
        check(slider.value==='1' && !slider.disabled,'Saving reset or disabled slider');
        slider.value='3';slider.dispatchEvent(new Event('input'));slider.dispatchEvent(new Event('change'));
        check(slider.value==='3' && getComputedStyle(document.querySelector('.reasoning-picker-thumb')).opacity==='1','Pending slider flickers');
        await until(()=>!window.__effortPanel.hasAttribute('aria-busy') && window.__sharedAgent.getActiveReasoningEffort()==='medium');
        check(document.querySelector('.reasoning-picker')===window.__effortPanel && slider.value==='3','Rapid changes did not retain final selection');
        window.CibypBackendViews.request=request;
        await window.api.setSettings({animations:false}); await paint();
        check(getComputedStyle(document.querySelector('.reasoning-picker-thumb')).transitionDuration==='0s','Global motion switch ignored');
        const fill=document.querySelector('.reasoning-picker-fill'), thumb=document.querySelector('.reasoning-picker-thumb');
        check(getComputedStyle(fill).borderTopRightRadius==='0px','Filled slider edge is still rounded');
        check(Math.abs(fill.getBoundingClientRect().right-(thumb.getBoundingClientRect().left+thumb.getBoundingClientRect().width/2))<1,'Slider fill does not reach the thumb center');
        await paint();
      })()`);
      await contents.executeJavaScript(
        `(async()=>{${checkHelpers} await window.api.setSettings({animations:true}); await until(()=>document.documentElement.dataset.animations!=='off');})()`,
      );
      await motionPreference('reduce');
      await contents.executeJavaScript(`(async()=>{${checkHelpers}
        await paint();
        check(matchMedia('(prefers-reduced-motion: reduce)').matches,'Reduced-motion emulation failed');
        check(getComputedStyle(document.querySelector('.reasoning-picker-thumb')).transitionDuration==='0s','System reduced-motion preference ignored');
      })()`);
      await motionPreference('no-preference');
      await contents.executeJavaScript(
        `(async()=>{${checkHelpers} await window.api.setSettings({animations:false}); await until(()=>document.documentElement.dataset.animations==='off'); await paint();})()`,
      );
      await screenshot('v2-reasoning');
      const drag = await contents.executeJavaScript(
        `(()=>{const input=document.querySelector('.reasoning-picker input'),r=input.getBoundingClientRect();return{x:r.left+16+(r.width-32)*Number(input.value)/Number(input.max),target:r.left+16+(r.width-32)*.44,y:r.top+r.height/2};})()`,
      );
      contents.sendInputEvent({
        type: 'mouseDown',
        x: Math.round(drag.x),
        y: Math.round(drag.y),
        button: 'left',
        clickCount: 1,
      });
      contents.sendInputEvent({
        type: 'mouseMove',
        x: Math.round(drag.target),
        y: Math.round(drag.y),
      });
      await contents.executeJavaScript(`(async()=>{${checkHelpers}
        // sendInputEvent queues native events; pointerdown can finish before the
        // following mousemove. Wait for its fractional value, not only the down flag.
        await until(()=>document.querySelector('.reasoning-picker-track')?.dataset.dragging==='true' && !Number.isInteger(Number(document.querySelector('.reasoning-picker input').value)),'Pointer drag did not produce a continuous value');
        const slider=document.querySelector('.reasoning-picker input');
        check(!Number.isInteger(Number(slider.value)),'Pointer drag still jumps between discrete values');
        await window.api.setSettings({animations:true});await paint();
        check(document.querySelector('.reasoning-picker')===window.__effortPanel,'Appearance refresh closed active pointer drag');
        check(getComputedStyle(document.querySelector('.reasoning-picker-thumb')).opacity==='1','Thumb dimmed during pointer drag');
      })()`);
      contents.sendInputEvent({
        type: 'mouseUp',
        x: Math.round(drag.target),
        y: Math.round(drag.y),
        button: 'left',
        clickCount: 1,
      });
      await contents.executeJavaScript(`(async()=>{${checkHelpers}
        await until(()=>!window.__effortPanel.hasAttribute('aria-busy') && document.querySelector('.reasoning-picker input').value==='2');
        check(parseFloat(getComputedStyle(document.querySelector('.reasoning-picker-thumb')).transitionDuration)>0,'Release has no snap animation');
        await window.api.setSettings({animations:false}); await paint();
      })()`);
      await contents.executeJavaScript(`(async()=>{${checkHelpers}
        document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
        document.querySelector('[data-message-manager="chat"]').click();
        await until(()=>document.querySelector('.message-manager-row'));
        check(document.querySelector('.message-manager-scope').value==='both','Message deletion must default to chat and context');
        document.querySelector('.message-manager-row').click();
        await until(()=>!document.querySelector('.message-manager .btn-danger').disabled); await paint();
      })()`);
      await screenshot('v2-message-manager');
      await contents.executeJavaScript(
        `document.querySelector('.message-manager header button').click();`,
      );
      await contents.executeJavaScript(`(async()=>{${checkHelpers}
        document.getElementById('btn-todo-toggle').click(); await until(()=>!document.getElementById('todo-panel').classList.contains('hidden'));
        check(!document.querySelector('.message-manager'),'Todo button opened message manager');
        check(!document.querySelector('.message-manager-trigger .fa-list-check'),'Manager reused Todo icon');
        document.getElementById('btn-close-todo').click(); await until(()=>document.getElementById('todo-panel').classList.contains('hidden'));
        document.getElementById('btn-chat-search').click(); await paint();
        const bar=document.querySelector('.chat-search-bar').getBoundingClientRect(), title=document.getElementById('titlebar').getBoundingClientRect(), main=document.getElementById('main-content').getBoundingClientRect();
        check(bar.top>=title.bottom && bar.left>=main.left && bar.right<=main.right,'Search bar is behind titlebar or outside content');
        const hit=document.elementFromPoint(bar.left+20,bar.top+20);check(document.getElementById('chat-search-overlay').contains(hit),'Search is covered by another surface');
        document.getElementById('chat-search-input').value='same task';document.getElementById('chat-search-input').dispatchEvent(new Event('input')); await paint();
      })()`);
      await screenshot('v2-search');
      await contents.executeJavaScript(`(async()=>{${checkHelpers}
        document.getElementById('chat-search-close').click();await until(()=>document.getElementById('chat-search-overlay').classList.contains('hidden'));
        const rows=[...document.querySelectorAll('#chat-messages .message.user,#chat-messages .message.assistant:not(.thinking-indicator)')];
        const view=await window.CibypBackendViews.request('getView',window.__sharedAgent.backendKey);
        for(const row of rows){check(!!row.dataset.messageId,'Live message has no authoritative ID');check(view.messages.some(m=>m.metadata?.messageId===row.dataset.messageId),'Live ID does not match stored message');}
        const target=rows.filter(row=>row.classList.contains('assistant')).at(-1);
        window.__deletedMessageId=target.dataset.messageId;target.querySelector('.message-delete-action').click();
        await until(()=>document.querySelector('.message-delete-dialog .btn-danger')?.disabled===false);await paint();
      })()`);
      await screenshot('v2-delete-message');
      await contents.executeJavaScript(`(async()=>{${checkHelpers}
        document.querySelector('.message-delete-dialog .btn-danger').click();
        await until(()=>!document.querySelector('.message-delete-dialog'));
        await until(()=>!document.querySelector('[data-message-id="'+window.__deletedMessageId+'"]'));
        const view=await window.CibypBackendViews.request('getView',window.__sharedAgent.backendKey);
        check(!view.messages.some(m=>m.metadata?.messageId===window.__deletedMessageId),'Direct deletion left transcript');
        check(!view.workingMessages.some(m=>m.metadata?.messageId===window.__deletedMessageId),'Direct deletion left raw context');
        check(view.messages.filter(m=>m.role==='user' && m.metadata?.kind!=='context-update').length===2,'Assistant deletion removed unrelated user messages');
        const first=document.querySelector('#chat-messages .message.user');
        first.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,clientX:500,clientY:300}));
        const action=document.querySelector('.message-context-menu [data-message-action="delete-after"]');
        check(action && !action.disabled,'Delete-following action is unavailable'); action.click();
        await until(()=>document.querySelector('.message-delete-dialog .btn-danger')?.disabled===false);
        check(document.querySelector('.message-delete-dialog .message-manager-preview').textContent.includes('3'),'Following-message deletion preview omitted messages');
        document.querySelector('.message-delete-dialog .btn-secondary').click();
      })()`);
      console.log('[frontend-shell] Active task and draft preservation passed');
      await contents.executeJavaScript(`(async()=>{${checkHelpers}
      const search=document.getElementById('v2-session-search'); search.value='NO_MATCH_123'; search.dispatchEvent(new Event('input'));
      check(document.querySelector('#chat-session-tabs .session-tab.v2-filtered'),'Session filtering failed');
      const settings=await window.api.getSettings(); await window.api.setSettings({theme:{...settings.theme,frontend:'v1'}});
      await until(()=>document.documentElement.dataset.frontend==='v1');
      check(document.getElementById('session-tabs-host').parentElement.id==='main-content','V1 session tabs not restored');
      check(document.querySelector('.mode-switcher').closest('#titlebar'),'V1 modes not restored');
      check(document.querySelector('#sidebar > .sidebar-nav'),'V1 navigation not restored');
      check(!document.querySelector('.session-tab.v2-filtered'),'V2 filter leaked into V1');
      check(!document.getElementById('sidebar').inert,'V1 sidebar remained inert');
      check(!document.getElementById('v2-rail'),'Removed 48px icon rail should not exist');
      check(getComputedStyle(document.getElementById('v2-sidebar-toggle')).display==='none','V2 sidebar toggle leaked into V1');
      check(window.__sharedInput.value==='Draft survives the switch','Round trip lost draft');
      await window.api.setSettings({theme:{...settings.theme,frontend:'v2'}});
      await until(()=>document.documentElement.dataset.frontend==='v2');
      search.value=''; search.dispatchEvent(new Event('input'));
      const pages=[...document.querySelectorAll('#main-content > .page')].map(page=>page.id.slice(5));
      check(!document.querySelector('.nav-item[data-page="quant"]').hidden,'Quant navigation is hidden');
      for(const page of pages.filter(p=>!['code','babe','code-history','babe-history'].includes(p))) {
        window.navigatePage(page); await paint();
        check(document.getElementById('page-'+page).classList.contains('active'),page+' cannot open');
        check(!document.getElementById('page-'+page).inert,page+' remains inert');
        check(document.querySelectorAll('#main-content > .page.active').length===1,'Multiple pages active');
      }
      window.navigatePage('settings'); window.activateSettingsTab('theme');
      await paint();
      check(document.querySelectorAll('.settings-tab').length>=30,'Missing settings categories');
      for(const button of document.querySelectorAll('.settings-tab')) {
        if(button.hidden || button.classList.contains('hidden')) continue;
        button.click();
        const panel=document.querySelector('.settings-panel[data-tab="'+button.dataset.tab+'"]');
        check(panel && panel.classList.contains('active'),'Missing settings panel '+button.dataset.tab);
      }
      window.activateSettingsTab('theme');
    })()`);
      await screenshot('v2-settings');
      console.log('[frontend-shell] All shared page and settings destinations passed');
      await contents.executeJavaScript(`(async()=>{${checkHelpers}
        window.navigatePage('chat'); await paint();
        document.getElementById('v2-inspector-toggle').click(); await paint();
        check(document.documentElement.dataset.v2Inspector==='open','V2 inspector did not open');
        check(getComputedStyle(document.getElementById('v2-inspector')).display==='flex','V2 inspector not visible');
        document.querySelector('#v2-inspector [data-inspector-tab="activity"]').click(); await paint();
        document.getElementById('v2-inspector-toggle').click(); await paint();
        check(document.documentElement.dataset.v2Inspector==='closed','V2 inspector did not close');
        document.getElementById('v2-cmd-trigger').click();
        await until(()=>document.querySelector('.v2-cmd-dialog[open]'));
        document.querySelector('.v2-cmd-input').value='SuperAgent';
        document.querySelector('.v2-cmd-input').dispatchEvent(new Event('input'));
        check(document.querySelector('.v2-cmd-item')?.textContent.includes('SuperAgent'),'Command palette did not filter SuperAgent');
        document.querySelector('.v2-cmd-dialog').close();
        window.navigatePage('superagent');
        await until(()=>document.querySelector('#page-superagent .super-composer'));
        check(window.CibypSuperAgent,'Shared SuperAgent component missing');
        check(document.querySelector('.nav-item[data-page="superagent"] .v2-icon').innerHTML !== document.querySelector('.nav-item[data-page="automation"] .v2-icon').innerHTML,'SuperAgent and automation icons are indistinguishable');
        check(document.querySelector('#page-superagent .super-shell').getBoundingClientRect().width > document.querySelector('#page-superagent').clientWidth * .85,'SuperAgent content is too narrow');
        check(document.querySelectorAll('#page-superagent .super-error:not([hidden])').length===0,'SuperAgent backend unavailable');
        await paint();
      })()`);
      await screenshot('superagent-full-app');
      if (process.argv.includes('--superagent-preview')) {
        finish();
        return;
      }
      await contents.executeJavaScript(`(async()=>{${checkHelpers}
      document.getElementById('mode-btn-babe').click();
      await until(()=>window.getCurrentMode()==='babe' && window.__sessionManager.getActive('babe'));
      document.getElementById('babe-chat-input').value='A Babe draft';
      document.getElementById('babe-chat-input').dispatchEvent(new Event('input',{bubbles:true}));
      const before=window.__sessionManager.list('babe').length;
      document.getElementById('v2-new-session').click();
      await until(()=>window.__sessionManager.list('babe').length===before+1);
      check(window.__sessionManager.list('babe').some(s=>s.draft==='A Babe draft'),'Babe session draft missing');
      document.getElementById('v2-new-session').click();
      await until(()=>window.__sessionManager.list('babe').length===before+2);
      const tabs=[...document.querySelectorAll('#babe-session-tabs .session-tab')];
      const dragged=tabs[0].dataset.sessionKey, target=tabs[1], bounds=target.getBoundingClientRect();
      const transfer=new DataTransfer(); transfer.setData('text/plain',dragged);
      target.dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:transfer,clientY:bounds.bottom-1,clientX:bounds.left+1}));
      check(window.__sessionManager.ordered('babe')[1].key===dragged,'Vertical session drop inserted at the wrong index');
      const first=document.querySelector('#babe-session-tabs .session-tab'); first.focus(); first.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowDown',bubbles:true}));
      check(document.activeElement!==first && document.activeElement.classList.contains('session-tab'),'Keyboard session navigation failed');
      document.getElementById('btn-babe-relationship').click();
      check(!document.getElementById('babe-relationship-panel').hidden,'Relationship panel unavailable');
      document.getElementById('btn-babe-relationship-close').click();
      const babeInput=document.getElementById('babe-chat-input'), babeSend=document.getElementById('btn-babe-send');
      babeInput.value='Keep this Babe draft';
      babeInput.dispatchEvent(new Event('input',{bubbles:true}));
      check(babeInput.closest('.v2-babe-composer'),'Babe composer not unified');
      babeInput.focus(); await paint();
      const border=getComputedStyle(babeInput.closest('.v2-babe-composer')).borderColor;
      const accent=getComputedStyle(document.documentElement).getPropertyValue('--accent').trim();
      const swatch=document.createElement('span'); swatch.style.color=accent; document.body.append(swatch);
      check(border===getComputedStyle(swatch).color, 'Babe focus does not follow accent '+accent+' / '+border); swatch.remove();
      const settings=await window.api.getSettings();
      await window.api.setSettings({theme:{...settings.theme,frontend:'v1'}});
      await until(()=>document.documentElement.dataset.frontend==='v1');
      check(babeInput.parentElement.classList.contains('babe-chat-input') && babeSend.parentElement===babeInput.parentElement,'V1 Babe controls not restored');
      await window.api.setSettings({theme:{...settings.theme,frontend:'v2'}});
      await until(()=>document.documentElement.dataset.frontend==='v2');
      check(babeInput===document.getElementById('babe-chat-input') && babeInput.value==='Keep this Babe draft','Babe composer switch lost draft or identity');
      check(getComputedStyle(document.getElementById('babe-avatar')).display!=='none','Babe avatar should remain visible in V2');
      await paint();
    })()`);
      await screenshot('v2-babe');
      await contents.executeJavaScript(`(async()=>{${checkHelpers}
      document.getElementById('mode-btn-code').click();
      await until(()=>{
        const session = window.__sessionManager.getActive('code');
        return window.getCurrentMode()==='code' && session?._renderedOnce && !session._replaying;
      }, 'Code workspace/session unavailable');
      check(document.getElementById('code-workspace-path').textContent.includes('workspace'),'Workspace missing');
      document.getElementById('code-chat-input').value='Code draft';
      document.getElementById('code-chat-input').dispatchEvent(new Event('input',{bubbles:true}));
      const modeAgent=window.__sessionManager.getActive('code').agent;
      const s=await window.api.getSettings(); await window.api.setSettings({theme:{...s.theme,frontend:'v1'}});
      await until(()=>document.documentElement.dataset.frontend==='v1');
      await window.api.setSettings({theme:{...s.theme,frontend:'v2'}});
      await until(()=>document.documentElement.dataset.frontend==='v2');
      check(window.__sessionManager.getActive('code').agent===modeAgent,'Code agent replaced');
      check(document.getElementById('code-chat-input').value==='Code draft','Code draft lost');
      document.getElementById('btn-code-immersive').click(); await paint();
      check(getComputedStyle(document.getElementById('sidebar')).display==='none','Sidebar visible in immersive mode');
      check(getComputedStyle(document.getElementById('v2-sidebar-toggle')).display==='none','Sidebar toggle visible in immersive mode');
      check(getComputedStyle(document.getElementById('btn-code-immersive')).display!=='none','Cannot exit immersive mode');
      document.getElementById('btn-code-immersive').click(); await paint();
    })()`);
      if (nativeCodeOSS) {
        const service = globalThis.__cibypWorkbenchHost;
        await until(() => service.activePeer(), 'Native Code-OSS did not connect', 60000);
        await until(() => service.visible, 'Native Code-OSS not visible');
        const view = await contents.executeJavaScript(
          'document.getElementById("codeoss-viewport").getBoundingClientRect().toJSON()',
        );
        assert.equal(service.bounds.x, Math.round(view.x));
        assert.equal(service.bounds.width, Math.round(view.width));
        await service.request('ide.command', {
          command: 'workbench.action.terminal.toggleTerminal',
        });
        await until(
          async () =>
            (await service.view.webContents.executeJavaScript('document.body.innerText')).includes(
              'notes.md',
            ),
          'Real IDE explorer unavailable',
        );
        const editorShot = await service.view.webContents.capturePage({ stayAwake: true });
        assert.ok(!editorShot.isEmpty(), 'Native IDE did not paint');
        fs.writeFileSync(
          path.resolve(__dirname, '../../.cache/screenshots/frontend-v2-code-editor.png'),
          editorShot.toPNG(),
        );
        win.setMinimumSize(0, 0);
        win.setContentSize(850, 940);
        await contents.executeJavaScript(`(async()=>{${checkHelpers}
          await paint(); document.getElementById('v2-sidebar-toggle').click(); await paint();
        })()`);
        await until(() => !service.visible, 'Native IDE covered the narrow sidebar drawer');
        await contents.executeJavaScript("document.querySelector('.v2-sidebar-backdrop').click()");
        await until(() => service.visible, 'Native IDE did not return after closing drawer');
        win.setContentSize(1440, 940);
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
      await screenshot('v2-code');
      await contents.executeJavaScript(`(async()=>{${checkHelpers}
      document.getElementById('mode-btn-chat').click(); await until(()=>window.getCurrentMode()==='chat');
      const s=await window.api.getSettings(); await window.api.setSettings({theme:{...s.theme,frontend:'v2',mode:'dark',backgroundColor:'#18191c',accentColor:'#8ca6ef'}});
      await until(()=>document.documentElement.dataset.theme==='dark');
      window.navigatePage('chat'); await paint();
      check(getComputedStyle(document.documentElement).getPropertyValue('--accent').trim()==='#8ca6ef','Accent not shared');
      i18nSetLanguage('en');
      check(document.querySelector('#v2-new-session span').textContent==='New conversation','English shell missing');
      i18nSetLanguage('de');
      check(document.querySelector('#v2-new-session span').textContent==='Neue Unterhaltung','German shell missing');
      i18nSetLanguage('zh-CN'); await paint();
    })()`);
      await screenshot('v2-chat-dark');
      await contents.executeJavaScript(`(async()=>{ ${checkHelpers}
        const sidebar = document.getElementById('sidebar');
        const toggle = document.getElementById('v2-sidebar-toggle');
        if (document.documentElement.dataset.v2Sidebar === 'closed') toggle.click();
        await paint();
        const width = sidebar.getBoundingClientRect().width;
        check(width > 0, 'Expected the desktop sidebar to be open');
        sidebar.querySelector('[data-page="quant"]').click();
        const quant = document.getElementById('page-quant');
        await until(() => quant.classList.contains('active'));
        await paint();
        const bounds = sidebar.getBoundingClientRect();
        check(Math.abs(bounds.width - width) < 1 && !sidebar.inert, 'Quant hid or resized the sidebar');
        check(quant.getBoundingClientRect().left >= bounds.right - 1, 'Quant overlapped the sidebar');
        toggle.click();
        await paint();
        check(sidebar.getBoundingClientRect().width === 0, 'Sidebar could not close in Quant');
        toggle.click();
        await paint();
        check(sidebar.getBoundingClientRect().width > 0, 'Sidebar could not reopen in Quant');
        sidebar.querySelector('[data-page="chat"]').click();
        await until(() => document.getElementById('page-chat').classList.contains('active'));
      })()`);
      if (!nativeCodeOSS) {
        // Browser UI uses the same entry point and backend settings/events.
        const webStatus = await contents.executeJavaScript('window.api.webControlStart()');
        assert.ok(webStatus.running, webStatus.error);
        const web = new BrowserWindow({
          show: false,
          width: 1440,
          height: 940,
          webPreferences: {
            offscreen: true,
            contextIsolation: true,
            nodeIntegration: false,
            partition: 'frontend-shell-web',
          },
        });
        await web.loadURL(webStatus.url + '/login');
        const loginSettings = await contents.executeJavaScript('window.api.getSettings()');
        for (const language of ['zh-CN', 'en', 'de']) {
          await contents.executeJavaScript(
            `window.api.setSettings(${JSON.stringify({ language, theme: { mode: 'light', backgroundColor: '#f7f8fa' } })})`,
          );
          for (const width of [1440, 390]) {
            web.setContentSize(width, 900);
            await web.loadURL(webStatus.url + '/login');
            await web.webContents.executeJavaScript(`(async()=>{${checkHelpers}
              const reveal=document.getElementById('reveal'), password=document.getElementById('password');
              check(reveal.querySelector('svg') && !reveal.textContent.trim(),'Translated label replaced the eye icon');
              check(!!reveal.getAttribute('aria-label'),'Missing accessible password control');
              password.value='private draft';reveal.click();check(password.type==='text' && password.value==='private draft','Reveal lost password');
              check(parseFloat(getComputedStyle(password).paddingRight)>=46,'Revealed password overlaps eye');
              reveal.click();check(password.type==='password' && reveal.getAttribute('aria-pressed')==='false','Hide failed');
              const eye=reveal.getBoundingClientRect(), field=password.getBoundingClientRect();check(eye.width>=32 && eye.left>=field.left && eye.right<=field.right && eye.bottom<=field.bottom,'Eye outside input');
              check(document.documentElement.scrollWidth<=innerWidth,'Login overflows narrow screen'); await paint();
            })()`);
            if (language === 'zh-CN')
              fs.writeFileSync(
                path.resolve(__dirname, '../../.cache/screenshots/webui-login-' + width + '.png'),
                (await web.webContents.capturePage({ stayAwake: true })).toPNG(),
              );
          }
        }
        await contents.executeJavaScript(
          `window.api.setSettings(${JSON.stringify({ language: loginSettings.language, theme: loginSettings.theme })})`,
        );
        web.setContentSize(1440, 940);
        await web.loadURL(webStatus.url + '/login');
        await web.webContents.executeJavaScript(
          "document.getElementById('password').value='frontend-shell-test';document.querySelector('form').requestSubmit();",
        );
        await until(() => web.webContents.getURL().includes('/index.html'), 'WebUI login failed');
        await until(
          () =>
            web.webContents.executeJavaScript(
              '!!window.CibypFrontendShell && !!window.__sessionManager',
            ),
          'WebUI bootstrap failed',
        );
        await until(
          () => web.webContents.executeJavaScript("!!window.__sessionManager.getActive('chat')"),
          'WebUI Chat session is not ready',
        );
        await require('./interactive-widget-fixture.cjs').verifyInteractiveWidget(web.webContents);
        await web.webContents.executeJavaScript(`(async()=>{${checkHelpers}
        check(document.documentElement.dataset.frontend==='v2','WebUI did not read shared frontend preference');
        check(document.querySelector('#sidebar #session-tabs-host'),'WebUI shell missing');
        window.__webInput=document.getElementById('chat-input'); window.__webInput.value='Browser draft';
        document.getElementById('btn-attach-file').click();
        await until(()=>document.querySelector('.attachment-source-menu[open]')); await paint();
        const modal=document.querySelector('.attachment-source-menu'), rect=modal.getBoundingClientRect();
        check(Math.abs(rect.left+rect.width/2-innerWidth/2)<2 && Math.abs(rect.top+rect.height/2-innerHeight/2)<2,'Attachment picker is not centered');
        modal.querySelector('button:last-child').click();
        window.__webInput.dispatchEvent(new Event('input',{bubbles:true}));
        await window.api.setSettings({theme:{frontend:'v1'}});
        await until(()=>document.documentElement.dataset.frontend==='v1');
        check(document.querySelector('#main-content > #session-tabs-host'),'Browser V1 restore failed');
        await window.api.setSettings({theme:{frontend:'v3'}});
        await until(()=>document.documentElement.dataset.frontend==='v2','WebUI V3 maps to V2 layout');
        check(document.querySelector('#sidebar #session-tabs-host'),'WebUI V2 sidebar layout missing');
        check(!window.openRustDesktop && !window.desktopToolHost && !window.desktopDiagnostics, 'WebUI received native capabilities');
        check(window.__webInput.value==='Browser draft', 'WebUI draft lost when normalizing v3 to v2');
        await window.api.setSettings({theme:{frontend:'v2'}});
        await until(()=>document.documentElement.dataset.frontend==='v2');
        check(window.__webInput===document.getElementById('chat-input') && window.__webInput.value==='Browser draft','Browser draft lost');
        document.querySelector('.chat-input-area .v2-composer-workspace').click();
        await until(()=>document.querySelector('.vm-file-dialog-modal #go')?.onclick, 'WebUI folder picker missing');
        const picker = document.querySelector('.vm-file-dialog-modal');
        picker.querySelector('#directory').value = ${JSON.stringify(webChatWorkspace)};
        picker.querySelector('#go').click();
        await until(()=>[...picker.querySelectorAll('.entry')].some(row=>row.textContent.includes('browser-directory-fixture')), 'WebUI host directory did not load');
        picker.querySelector('#choose').click();
        await until(()=>window.__sessionManager.getActive('chat').agent.workspacePath===${JSON.stringify(webChatWorkspace)}, 'WebUI Chat did not adopt the host directory');
        check(document.querySelector('.chat-input-area .v2-composer-workspace').textContent.includes('Web Chat Workspace'), 'Composer did not display its selected directory');
        window.navigatePage('settings'); window.activateSettingsTab('theme'); await paint();
        check(document.getElementById('setting-frontend').value==='v2','Browser settings selector out of sync');
        const theme=(await window.api.getSettings()).theme;
        check(theme.mode==='dark' && theme.accentColor==='#8ca6ef' && theme.backgroundColor==='#18191c','Frontend preference erased sibling appearance settings');
        await until(()=>document.getElementById('setting-accent-color').value===theme.accentColor,'Browser appearance controls not hydrated');
        await paint();
      })()`);
        await until(
          () => contents.executeJavaScript('document.documentElement.dataset.frontend==="v2"'),
          'GUI did not receive shared frontend preference',
        );
        fs.writeFileSync(
          path.resolve(__dirname, '../../.cache/screenshots/frontend-v2-webui.png'),
          (await web.webContents.capturePage({ stayAwake: true })).toPNG(),
        );
        const browserQuant = await web.webContents.executeJavaScript(`(async()=>{${checkHelpers}
        const workspace = await window.api.backendRequest('quant:request','workspace.create',{name:'Browser quant layout fixture',venue:'coinbase'});
        const sidebar = document.getElementById('sidebar');
        if (document.documentElement.dataset.v2Sidebar === 'closed') document.getElementById('v2-sidebar-toggle').click();
        window.navigatePage('quant');
        await until(()=>!document.querySelector('[data-layout]').hidden);
        await paint();
        const bounds = sidebar.getBoundingClientRect();
        check(bounds.width > 0 && !sidebar.inert, 'WebUI Quant hid the sidebar');
        check(document.getElementById('page-quant').getBoundingClientRect().left >= bounds.right - 1, 'WebUI Quant overlapped the sidebar');
        const mode = document.querySelector('[data-action=immersive]');
        mode.click();
        await until(()=>document.querySelector('[data-layout]').dataset.layout==='immersive');
        const bar = document.querySelector('[data-quant-split=assistant]');
        const key = bar.getAttribute('aria-orientation') === 'horizontal' ? 'ArrowDown' : 'ArrowRight';
        const setting = key === 'ArrowDown' ? 'focusStackMarketHeight' : 'focusMarketShare';
        bar.dispatchEvent(new KeyboardEvent('keydown',{key}));
        let value;
        await until(async()=>{
          value = (await window.api.backendRequest('quant:request','workspace.get',{id:workspace.id})).preferences[setting];
          return Number.isInteger(value);
        });
        check(document.querySelector('[data-chart-card]').getBoundingClientRect().height>300, 'Browser chart clipped in immersive layout');
        return {id:workspace.id,setting,value};
      })()`);
        const fromDesktop = await contents.executeJavaScript(
          `window.api.backendRequest('quant:request','workspace.get',{id:${JSON.stringify(browserQuant.id)}})`,
        );
        assert.equal(fromDesktop.preferences[browserQuant.setting], browserQuant.value);
        web.destroy();
        console.log(
          '[frontend-shell] Authenticated WebUI, shared preference and browser draft passed',
        );
      }
      win.setMinimumSize(0, 0);
      win.setContentSize(550, 850);
      await contents.executeJavaScript(`(async()=>{${checkHelpers}
      await paint(); check(document.documentElement.dataset.v2Sidebar==='closed','Mobile sidebar not collapsed');
      window.navigatePage('quant');
      await until(()=>document.getElementById('page-quant').classList.contains('active'));
      document.getElementById('v2-sidebar-toggle').click(); await paint();
      const sidebar = document.getElementById('sidebar'), sidebarBounds = sidebar.getBoundingClientRect();
      check(sidebarBounds.width > 0 && !sidebar.inert,'Mobile sidebar cannot open over Quant');
      check(sidebar.contains(document.elementFromPoint(sidebarBounds.left + 12, sidebarBounds.top + 12)), 'Quant covered the mobile sidebar');
      document.querySelector('.v2-sidebar-backdrop').click(); await paint();
      check(document.getElementById('sidebar').inert,'Mobile sidebar cannot close');
      window.navigatePage('chat');
      await until(()=>document.getElementById('page-chat').classList.contains('active'));
      await paint();
      const send=document.getElementById('btn-send').getBoundingClientRect();
      check(send.right<=innerWidth && send.bottom<=innerHeight && send.width>0,'Send button clipped on mobile');
      check(document.documentElement.scrollWidth<=innerWidth,'Horizontal document overflow');
      const messages=document.getElementById('chat-messages');
      check(messages.scrollWidth<=messages.clientWidth+1,'Chat area has horizontal overflow');
      const title=document.querySelector('.titlebar-center').getBoundingClientRect(), controls=document.querySelector('.titlebar-controls').getBoundingClientRect();
      check(title.right<=controls.left+1,'Title overlaps window controls');
    })()`);
      await screenshot('v2-narrow');
      win.setContentSize(1440, 940);
      await contents.executeJavaScript(`(async()=>{${checkHelpers}
        const s=await window.api.getSettings(); await window.api.setSettings({theme:{...s.theme,frontend:'v2',mode:'light',backgroundColor:'#f7f8fa',accentColor:'#3d4148'}});
        const count=window.__sessionManager.list('chat').length;
        document.getElementById('v2-new-session').click();
        await until(()=>window.__sessionManager.list('chat').length===count+1);
        await until(()=>document.querySelector('#chat-messages .welcome-message'));
        const quick=document.querySelector('.chat-input-area .quick-actions');
        check(quick && quick.querySelectorAll('button').length>=3,'Welcome actions not below composer');
        const input=document.getElementById('chat-input'); input.value='Welcome draft'; input.dispatchEvent(new Event('input',{bubbles:true}));
        await window.api.setSettings({theme:{frontend:'v1'}});
        await until(()=>document.documentElement.dataset.frontend==='v1');
        check(quick===document.querySelector('#chat-messages .welcome-message .quick-actions'),'V1 welcome actions not restored');
        await window.api.setSettings({theme:{frontend:'v2'}});
        await until(()=>document.documentElement.dataset.frontend==='v2');
        check(quick===document.querySelector('.chat-input-area .quick-actions') && input.value==='Welcome draft','Welcome switch lost quick actions or draft');
        input.value=''; input.dispatchEvent(new Event('input',{bubbles:true}));
        window.CibypFrontendShell.invalidateHistory();
        await new Promise(r=>setTimeout(r,800));
        const openIds=new Set([...document.querySelectorAll('#chat-session-tabs .session-tab')].map(t=>t.dataset.historyId));
        check([...document.querySelectorAll('.v2-recent-item')].every(t=>!openIds.has(t.dataset.historyId)),'Sidebar repeats open conversations');
        await paint();
      })()`);
      await screenshot('v2-welcome');
      await contents.executeJavaScript(`(async()=>{${checkHelpers}
        const transfer=new DataTransfer(); transfer.items.add(new File(['# Monthly project notes'], 'project-notes.md', {type:'text/markdown'}));
        document.querySelector('.chat-input-area').dispatchEvent(new DragEvent('drop',{bubbles:true,dataTransfer:transfer}));
        await until(()=>document.querySelector('#attachments-preview .attachment-item'));
        check(document.querySelector('.input-wrapper #attachments-preview'),'Attachments are outside composer');
        const preview=document.getElementById('attachments-preview'), rect=preview.getBoundingClientRect(), input=document.querySelector('.input-wrapper').getBoundingClientRect();
        check(rect.left>=input.left && rect.right<=input.right,'Attachment card overflows composer');
        check(getComputedStyle(preview).borderTopWidth==='0px','Old full-width attachment strip remains');await paint();
      })()`);
      await screenshot('v2-attachments');
      await contents.executeJavaScript(`(async()=>{${checkHelpers}
        const s=await window.api.getSettings(); await window.api.setSettings({theme:{...s.theme,mode:'dark',backgroundColor:'#18191c',accentColor:'#8ca6ef'}});
        await until(()=>document.documentElement.dataset.theme==='dark'); await paint();
      })()`);
      await screenshot('v2-welcome-dark');
      await contents.executeJavaScript(`(async()=>{${checkHelpers}
        const owner=window.__sessionManager.getActive('chat').agent, key=owner.backendKey;
        await owner.sendMessage('Delete this fixture conversation');
        const view=await window.CibypBackendViews.request('getView',key);
        await window.CibypBackendViews.request('deleteHistory','chat',view.session.conversationId);
        await until(()=>window.__sessionManager.getActive('chat')?.agent.backendKey!==key && window.__sessionManager.getActive('chat'));
        await owner.resetOptimizedTools(); await owner.saveToHistory();
        check((await window.CibypBackendViews.request('getView',key))===null,'Deleted session was resurrected');
        const next=window.__sessionManager.getActive('chat').agent;
        await next.sendMessage('Continue after deletion');
        check(!next._backendClosed && next.conversationId,'Replacement conversation is not usable');
      })()`);
      await require('./chat-interactions.cjs')(contents, checkHelpers, screenshot);
      await contents.executeJavaScript(`(async () => { ${checkHelpers}
        const $ = id => document.getElementById(id);
        window.navigatePage('settings');
        window.activateSettingsTab('debug');
        check(window.desktopDiagnostics && !$('debug-devtools').disabled,'Desktop debugging controls unavailable');
        for (const id of ['fps','cpu','memory','frame']) $('debug-'+id).click();
        const overlay = $('debug-overlay');
        await until(()=>!overlay.hidden && [...overlay.querySelectorAll('b')].every(el=>el.textContent!=='—'),'Performance overlay did not update');
        check(getComputedStyle(overlay).pointerEvents==='none','Overlay intercepts clicks');
        $('debug-processes').click();
        await until(()=>$('debug-task-manager').querySelectorAll('tbody tr').length>=2,'Missing process metrics');
        $('debug-pause').click();
        await paint();
      })()`);
      await screenshot('debug-tasks');
      await contents.executeJavaScript(`(async () => { ${checkHelpers}
        document.getElementById('debug-task-manager').close();
        await paint();
      })()`);
      await screenshot('debug');
      await require('./studio-and-cas.cjs')(contents, checkHelpers, screenshot);
      await contents.executeJavaScript(`(async () => { ${checkHelpers}
        for (const el of document.querySelectorAll('[data-debug-stat]')) el.click();
        check(document.getElementById('debug-overlay').hidden,'Performance overlay stayed active');
        await paint();
      })()`);
      assert.ok(calls >= 2);
      assert.deepEqual(errors, []);
      const saved = JSON.parse(fs.readFileSync(path.join(profile, 'data/settings.json')));
      assert.equal(saved.theme.frontend, 'v2');
      finish();
    } catch (error) {
      finish(error);
    }
  }, 800),
);
(async () => {
  const reservation = require('node:net').createServer();
  await new Promise((resolve) => reservation.listen(0, '127.0.0.1', resolve));
  const port = reservation.address().port;
  await new Promise((resolve) => reservation.close(resolve));
  const file = path.join(profile, 'data/settings.json');
  const settings = JSON.parse(fs.readFileSync(file));
  settings.webControl = {
    enabled: false,
    host: '127.0.0.1',
    port,
    password: 'frontend-shell-test',
  };
  fs.writeFileSync(file, JSON.stringify(settings));
  require('../../src/main/main.js');
})().catch(finish);
