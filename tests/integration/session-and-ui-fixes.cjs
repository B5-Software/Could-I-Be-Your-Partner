/* SPDX-License-Identifier: GPL-3.0-or-later */
// End-to-end verification for active session switching mid-stream, Quant live SSE streaming,
// V1 message-manager icon styling, Ctrl+K focus ring without inscribed rectangle, and switches.
const { app, ipcMain, BrowserWindow, dialog } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');

app.disableHardwareAcceleration();
require('../../src/main/services/codeoss-service').CodeOSSService.prototype.open = async function (
  directory,
) {
  return { ok: true, path: directory, location: 'host' };
};
require('../../src/main/tarot-tools').getTrngDraw = async () => ({
  cardIndex: 12,
  isReversed: false,
});

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'cibyp-stream-ui-verify-'));
for (const name of ['data', 'documents', 'workspace']) fs.mkdirSync(path.join(profile, name));
const presented = path.join(profile, 'workspace', 'test-report.txt');
fs.writeFileSync(presented, 'File presentation fixture');
const chatWorkspace = path.join(profile, 'Custom Chat Workspace');
fs.mkdirSync(chatWorkspace);
const composerWorkspace = path.join(profile, 'Composer Workspace');
fs.mkdirSync(composerWorkspace);
let pickedChatWorkspace = chatWorkspace;
const savedImage = path.join(profile, 'saved-image.png');
const fixtureImage =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Zl8sAAAAASUVORK5CYII=';
const showSaveDialog = dialog.showSaveDialog.bind(dialog);
dialog.showSaveDialog = (parent, options) =>
  options.title === '保存图片'
    ? Promise.resolve({ canceled: false, filePath: savedImage })
    : showSaveDialog(parent, options);
const showOpenDialog = dialog.showOpenDialog.bind(dialog);
dialog.showOpenDialog = (parent, options) =>
  options.title === '选择 Chat 工作目录'
    ? Promise.resolve({ canceled: false, filePaths: [pickedChatWorkspace] })
    : showOpenDialog(parent, options);
app.setPath('userData', profile);
app.setPath('documents', path.join(profile, 'documents'));
fs.writeFileSync(
  path.join(profile, 'data/settings.json'),
  JSON.stringify({
    onboardingCompleted: true,
    features: { quant: true },
    language: 'zh-CN',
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
    theme: { frontend: 'v1', mode: 'light', accentColor: '#e91e8c', backgroundColor: '#ffffff' },
    llm: {
      provider: 'openai-compat',
      apiUrl: 'http://stream-fixture.local/v1',
      apiKey: 'fixture',
      model: 'StreamFixture',
      streamResponses: true,
    },
  }),
);

// Controllable SSE stream queue for Chat & Quant live streaming assertions
const pendingStreams = [];
let manualStreams = true;
function createControlledSseResponse(requestBody = null) {
  const encoder = new TextEncoder();
  let controller;
  const stream = new ReadableStream({
    start(c) {
      controller = c;
    },
  });
  const handle = {
    request: requestBody,
    push(delta) {
      const payload = JSON.stringify({ choices: [{ delta }] });
      controller.enqueue(encoder.encode(`data: ${payload}\n\n`));
    },
    finish() {
      const payload = JSON.stringify({
        choices: [{ delta: {}, finish_reason: 'stop' }],
        usage: { prompt_tokens: 18, completion_tokens: 12, total_tokens: 30 },
      });
      controller.enqueue(encoder.encode(`data: ${payload}\n\n`));
      controller.enqueue(encoder.encode('data: [DONE]\n\n'));
      controller.close();
    },
  };
  pendingStreams.push(handle);
  return new Response(stream, {
    status: 200,
    headers: { 'content-type': 'text/event-stream' },
  });
}

require('../../src/main/net-proxy').install = () => {};
const realFetch = global.fetch;
global.fetch = async (url, options) => {
  if (String(url).includes('stream-fixture.local')) {
    let isStream = false;
    let parsedBody = null;
    try {
      parsedBody = JSON.parse(String(options?.body || '{}'));
      isStream = parsedBody.stream === true;
    } catch {
      isStream = false;
    }
    if (!isStream) {
      return new Response(
        JSON.stringify({
          choices: [{ message: { role: 'assistant', content: '[]' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }
    const response = createControlledSseResponse(parsedBody);
    // Auto-complete any extra follow-up turn when not expecting a manually controlled stream
    if (!manualStreams) {
      const extra = pendingStreams[pendingStreams.length - 1];
      setTimeout(() => {
        try {
          extra.finish();
        } catch {
          /* ignore */
        }
      }, 20);
    }
    return response;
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
    if (event.level === 'error' && /Uncaught|Initialization failed/.test(event.message))
      errors.push(event.message);
  });
});

let finished = false;
const timeout = setTimeout(
  () => finish(new Error('session-and-ui-fixes verification timed out')),
  120000,
);
function finish(error) {
  if (finished) return;
  finished = true;
  clearTimeout(timeout);
  for (const h of pendingStreams) {
    try {
      h.finish();
    } catch {
      /* already closed */
    }
  }
  if (error) console.error('[session-and-ui-fixes] FAIL', error);
  else console.log('[session-and-ui-fixes] PASS');
  app.exit(error ? 1 : 0);
}

async function until(check, message, timeoutMs = 25000) {
  const deadline = Date.now() + timeoutMs;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(message);
    await new Promise((r) => setTimeout(r, 40));
  }
}

const helpers = `
  const check = (v, m) => { if (!v) throw new Error(m); };
  const until = async (fn, m = 'Condition timed out') => { const end = Date.now() + 20000; while (!(await fn())) { if (Date.now() > end) throw new Error(m); await new Promise(r => setTimeout(r, 40)); } };
  const paint = () => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
`;

ipcMain.once('app:renderer-ready', (event) =>
  setTimeout(async () => {
    const contents = event.sender;
    const win = BrowserWindow.fromWebContents(contents);
    const savePreview = async (name) => {
      const dest = path.resolve(__dirname, '../../.cache/previews/' + name + '.png');
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, (await win.capturePage()).toPNG());
    };
    try {
      win.setContentSize(1440, 920);
      await contents.executeJavaScript(`(async () => { ${helpers}
        await until(() => window.CibypFrontendShell && window.__sessionManager && window.CibypQuant && window.CibypSuperAgent);
        await paint();
      })()`);

      // 1. V1 message-manager button uses FontAwesome solid icon matching neighbors
      await contents.executeJavaScript(`(async () => { ${helpers}
        check(document.documentElement.dataset.frontend === 'v1', 'Expected V1 initial mode');
        const btn = document.querySelector('.chat-actions .message-manager-trigger');
        check(btn, 'Missing message-manager button');
        const fa = btn.querySelector('.v2-original-icon');
        const svg = btn.querySelector('.v2-icon');
        check(fa && fa.classList.contains('fa-comment-dots'), 'Missing FontAwesome icon on message-manager');
        check(getComputedStyle(fa).display !== 'none', 'FontAwesome icon should be visible in V1');
        check(svg && getComputedStyle(svg).display === 'none', 'V2 SVG icon should be hidden in V1');
        const workspace = document.getElementById('btn-choose-chat-workspace');
        check(getComputedStyle(workspace.querySelector('.fa-folder-tree')).display !== 'none', 'V1 workspace chooser lost its original icon');
        check(getComputedStyle(workspace.querySelector('svg.v2-icon')).display === 'none', 'Professional workspace icon leaked into V1');
        await paint();
      })()`);
      await savePreview('verify-v1-toolbar');

      // 2. Chat active session switching mid-stream (SSE)
      await contents.executeJavaScript(`(async () => { ${helpers}
        window.__s1 = window.__sessionManager.getActive('chat');
        await window.__s1.agent.setMinimalMode(true);
        const input = document.getElementById('chat-input');
        input.value = 'Verify active stream switch restore';
        document.getElementById('btn-send').click();
      })()`);
      await until(() => pendingStreams.length >= 1, 'Chat SSE stream did not start');
      const chatStream = pendingStreams[0];
      chatStream.push({ reasoning_content: 'Planning answer...' });
      chatStream.push({ content: 'Chunk-1 ' });
      chatStream.push({
        reasoning_content: Array.from(
          { length: 70 },
          (_, index) => '\n\nReasoning line ' + index,
        ).join(''),
      });
      await contents.executeJavaScript(`(async () => { ${helpers}
        const scroller = document.getElementById('chat-messages');
        await until(() => scroller.querySelector('.reasoning-content')?.textContent.includes('Reasoning line 69'));
        const reasoning = scroller.querySelector('.reasoning-content');
        check(reasoning.scrollHeight > reasoning.clientHeight, 'Reasoning fixture must be scrollable');
        const spacer = document.createElement('div');
        spacer.id = 'reasoning-scroll-fixture';
        spacer.style.flex = '0 0 1250px';
        scroller.prepend(spacer);
        window.forceScrollToBottom(scroller);
        reasoning.scrollTop = 30;
        reasoning.dispatchEvent(new WheelEvent('wheel', { deltaY: -15, bubbles: true }));
        window.__reasoningScroll = reasoning.scrollTop;
        const atBottom = () => scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop <= 2;
        const scrollButton = () => document.querySelector('.scroll-to-bottom-btn:not(.sbb-hidden)');
        spacer.style.flexBasis = '1350px';
        window.requestAutoScroll(scroller);
        await paint();
        check(atBottom(), 'Scrolling inside reasoning disabled transcript follow');

        scroller.scrollTop -= 8;
        await paint();
        check(!scrollButton(), 'One small scroll paused transcript follow');
        await until(atBottom, 'Transcript did not recover after a small accidental scroll');

        spacer.hidden = true;
        await paint();
        spacer.hidden = false;
        await paint();
        check(atBottom(), 'Shrinking and restoring content disabled transcript follow');

        for (let i = 0; i < 4; i++) {
          scroller.scrollTop -= 10;
          await new Promise(r => requestAnimationFrame(r));
        }
        check(scrollButton(), 'Consecutive small movements did not pause transcript follow');
        window.__transcriptScroll = scroller.scrollTop;
      })()`);
      chatStream.push({ reasoning_content: '\n\nReasoning continued' });
      await contents.executeJavaScript(`(async () => { ${helpers}
        const reasoning = document.querySelector('#chat-messages .reasoning-content');
        await until(() => reasoning.textContent.includes('Reasoning continued'));
        check(Math.abs(reasoning.scrollTop - window.__reasoningScroll) < 2, 'Streaming reasoning changed the scroll position from ' + window.__reasoningScroll + ' to ' + reasoning.scrollTop);
        const scroller = document.getElementById('chat-messages');
        check(Math.abs(scroller.scrollTop - window.__transcriptScroll) < 2, 'Streaming reasoning pulled the transcript back to the bottom');
        const atBottom = () => scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop <= 2;
        const scrollButton = () => document.querySelector('.scroll-to-bottom-btn:not(.sbb-hidden)');
        scroller.scrollTop = scroller.scrollHeight - scroller.clientHeight - 10;
        await until(atBottom, 'Scrolling down near the bottom did not resume follow');
        check(!scrollButton(), 'Return-to-bottom button stayed visible after resuming');

        scroller.scrollTop -= 100;
        await until(scrollButton, 'Larger movement did not show the return-to-bottom button');
        scrollButton().click();
        check(atBottom() && !scrollButton(), 'Return-to-bottom button did not restore follow');
        document.getElementById('reasoning-scroll-fixture').remove();
      })()`);

      await contents.executeJavaScript(`(async () => { ${helpers}
        await until(() => document.getElementById('chat-messages').textContent.includes('Chunk-1'), 'Initial stream chunk did not appear');
        // Switch away to a brand new Session 2 while Session 1 is actively streaming
        const beforeCount = window.__sessionManager.list('chat').length;
        document.getElementById('btn-new-chat').click();
        await until(() => window.__sessionManager.list('chat').length === beforeCount + 1, 'Did not create Session 2');
        window.__s2 = window.__sessionManager.getActive('chat');
        check(window.__s2.key !== window.__s1.key, 'Did not switch to Session 2');
        check(!document.getElementById('chat-messages').textContent.includes('Chunk-1'), 'Session 1 stream leaked into Session 2');
      })()`);

      // Emit a chunk while Session 1 is in background!
      chatStream.push({ content: 'Chunk-2 ' });
      chatStream.push({ content: 'Chunk-2 ' });
      await new Promise((r) => setTimeout(r, 120));

      // Switch back to Session 1 mid-stream via real session tab click and verify full live restoration
      await contents.executeJavaScript(`(async () => { ${helpers}
        const tab = document.querySelector('#chat-session-tabs .session-tab[data-session-key="' + window.__s1.key + '"]');
        check(tab, 'Missing Session 1 tab');
        tab.click();
        await until(() => window.__sessionManager.getActive('chat').key === window.__s1.key, 'Did not switch back to Session 1');
        await until(() => document.getElementById('chat-messages').textContent.includes('Chunk-2 Chunk-2'), 'Restored active stream lost a repeated delta');
        check(document.getElementById('chat-messages').textContent.includes('Chunk-1'), 'Restored active stream missing initial chunk');
        check(document.querySelectorAll('#chat-messages .message.user').length === 1, 'User message duplicated after switching back');
        check(!document.querySelector('#chat-messages .welcome-message'), 'Welcome message wrongly shown on active stream');
      })()`);

      // Emit final chunk while viewing Session 1 and close SSE
      chatStream.push({ content: 'Chunk-3!' });
      chatStream.finish();
      await contents.executeJavaScript(`(async () => { ${helpers}
        await until(() => !window.__s1.agent.running, 'Chat session 1 did not finish');
        await until(() => document.getElementById('chat-messages').textContent.includes('Chunk-3!'), 'Final chunk missing after restore');
        check(document.querySelectorAll('#chat-messages .message.user').length === 1, 'User message count mismatch after completion');
        const assistantMsgs = [...document.querySelectorAll('#chat-messages .message.assistant:not(.thinking-indicator)')];
        check(assistantMsgs.length === 1, 'Expected 1 assistant message, got ' + assistantMsgs.length);
        check(assistantMsgs[0].textContent.includes('Chunk-1 Chunk-2 Chunk-2 Chunk-3!'), 'Final assistant text mismatch: ' + assistantMsgs[0].textContent);
        const rail = document.getElementById('chat-messages').previousElementSibling;
        await until(() => rail.querySelector('.request-jump-stop'));
        const jump = rail.querySelector('.request-jump-stop');
        jump.dispatchEvent(new PointerEvent('pointerenter'));
        check(!rail.querySelector('.request-jump-preview').hidden && rail.querySelector('.request-jump-preview').textContent.includes('Verify active stream switch restore'), 'Request preview is missing');
        jump.click();
        check(jump.getAttribute('aria-current') === 'true' && rail.querySelector('.request-jump-preview').hidden, 'Request marker did not activate');
        window.__s1.agent.onMessage('error', 'Fixture request failure');
        check(document.getElementById('toast-container').textContent.includes('Fixture request failure'), 'Request failure did not use a toast');
        check(!document.getElementById('chat-messages').textContent.includes('Fixture request failure'), 'A transient failure was inserted into the chat');
      })()`);
      console.log('[session-and-ui-fixes] 1/5 Active session mid-stream switch & restore passed');

      await contents.executeJavaScript(`(async () => { ${helpers}
        document.getElementById('btn-choose-chat-workspace').click();
        await until(() => window.__s1.agent.workspacePath === ${JSON.stringify(chatWorkspace)}, 'The active Chat did not adopt its selected workspace');
        check(window.__s2.agent.workspacePath !== window.__s1.agent.workspacePath, 'Chat workspace leaked into another session');
        const saved = await window.api.historyGet(window.__s1.agent.conversationId);
        check(saved.workspacePath === ${JSON.stringify(chatWorkspace)}, 'Chat workspace was not persisted to history');
        check(saved.workspaceExplicit, 'Workspace selection was not marked explicit');
      })()`);

      // 3. Switch to V2: verify V2 icon swap + Ctrl+K focus ring without inscribed rectangle
      await contents.executeJavaScript(`(async () => { ${helpers}
        const s = await window.api.getSettings();
        await window.api.setSettings({ theme: { ...s.theme, frontend: 'v2' } });
        await until(() => document.documentElement.dataset.frontend === 'v2');
        const btn = document.querySelector('.chat-actions .message-manager-trigger');
        check(getComputedStyle(btn.querySelector('.v2-original-icon')).display === 'none', 'V1 icon leaked into V2');
        check(getComputedStyle(btn.querySelector('.v2-icon')).display !== 'none', 'V2 SVG icon hidden in V2');
        const workspace = document.getElementById('btn-choose-chat-workspace');
        const workspaceIcon = workspace.querySelector('svg.v2-icon');
        const folderIcon = document.querySelector('#btn-open-workspace svg.v2-icon');
        check(getComputedStyle(workspace.querySelector('.fa-folder-tree')).display === 'none', 'V1 workspace icon leaked into V2');
        check(workspaceIcon.getBoundingClientRect().width > 0 &&
          workspaceIcon.getBoundingClientRect().width === folderIcon.getBoundingClientRect().width &&
          workspaceIcon.getAttribute('stroke-width') === folderIcon.getAttribute('stroke-width'),
          'Workspace chooser does not match the professional toolbar icons');
        const input = {
          title: 'Structured summary',
          columns: ['Name', 'Score'],
          rows: [['<img src=x onerror=alert(1)>', 5], ['Second', 2]],
          chartColumn: 1,
        };
        window.__s1.agent.onToolCall('presentInteractive', input, 'calling', null, 'interactive-fixture');
        window.__s1.agent.onToolCall('presentInteractive', input, 'done', { ok: true, presentation: 'interactive-table' }, 'interactive-fixture');
        const call = document.querySelector('[data-tool-call-id="interactive-fixture"]');
        const args = call.querySelector('.tool-call-args');
        check(getComputedStyle(args).display === 'none', 'Professional tool call opens expanded');
        call.querySelector('.tool-call-disclosure').click();
        check(getComputedStyle(args).display !== 'none', 'Professional tool call did not expand');
        const widget = document.querySelector('.interactive-content').shadowRoot;
        check(widget.querySelectorAll('tbody tr').length === 2 && !widget.querySelector('img'), 'Widget did not render literal content safely');
        const filter = widget.querySelector('input');
        filter.value = 'Second';
        filter.dispatchEvent(new Event('input'));
        check(widget.querySelectorAll('tbody tr').length === 1, 'Widget filter did not update');
        for (const [id, ok] of [['tools-success', true], ['tools-failed', false]]) {
          window.__s1.agent.onToolCall('readFile', { path: id }, 'calling', null, id);
          window.__s1.agent.onToolCall('readFile', { path: id }, 'done', { ok }, id);
        }
        await until(() => document.querySelector('#chat-messages .tool-call-group')?.textContent.includes('2'));
        const group = document.querySelector('#chat-messages .tool-call-group');
        const first = group.nextElementSibling;
        check(group.textContent.includes('1 个成功，1 个失败'), 'Incorrect tool group totals');
        check(getComputedStyle(first).display === 'none', 'Tool group should start collapsed');
        group.click();
        check(getComputedStyle(first).display !== 'none', 'Tool group did not reveal its tool calls');
        check(first.querySelector('.tool-call-summary')?.textContent === 'tools-success', 'Tool call collapsed row missing target summary');
        check(parseFloat(getComputedStyle(first.querySelector('.tool-call-disclosure')).borderRadius) > 0, 'Tool disclosure highlight has square corners');
        document.getElementById('v2-cmd-trigger').click();
        await until(() => document.querySelector('.v2-cmd-dialog[open]'));
        const cmdInput = document.querySelector('.v2-cmd-input');
        const cmdDialog = document.querySelector('.v2-cmd-dialog');
        cmdInput.focus();
        await paint();
        check(getComputedStyle(cmdInput).outlineStyle === 'none', 'Ctrl+K input drew an inscribed rectangle outline');
        check(getComputedStyle(cmdInput).boxShadow === 'none', 'Ctrl+K input drew an inner box-shadow');
        check(getComputedStyle(cmdDialog).boxShadow !== 'none', 'Ctrl+K outer dialog missing focus emphasis');
      })()`);
      await savePreview('verify-v2-cmd-focus');
      await contents.executeJavaScript(`document.querySelector('.v2-cmd-dialog').close();`);
      console.log('[session-and-ui-fixes] 2/5 V1/V2 icon & Ctrl+K focus emphasis passed');

      const verifyRequestOverlay = `
        const transcript = document.getElementById('chat-messages');
        const preview = transcript.previousElementSibling.querySelector('.request-jump-preview');
        const paddingWithPreview = parseFloat(getComputedStyle(transcript).paddingLeft);
        check(paddingWithPreview === window.__requestJumpIdlePadding,
          'Hovering request jump shifted chat layout: ' + window.__requestJumpIdlePadding + ' -> ' + paddingWithPreview);
        check(!preview.hidden && preview.getBoundingClientRect().width >= 180,
          'Request preview overlay should be visible and readable');
      `;
      await contents.executeJavaScript(`(async () => { ${helpers}
        const transcript = document.getElementById('chat-messages');
        const rail = transcript.previousElementSibling;
        const markers = () => [...rail.querySelectorAll('.request-jump-stop')];
        await until(() => markers().length === 1, 'Assistant, widget or tool calls were indexed');
        const fixture = [];
        const appendMessage = (role, text, time) => {
          const message = document.createElement('div');
          message.className = 'message ' + role;
          const body = document.createElement('div');
          body.className = 'message-content';
          body.textContent = text;
          message.append(body);
          if (time) {
            const stamp = document.createElement('div');
            stamp.className = 'message-time';
            stamp.textContent = time;
            message.append(stamp);
          }
          transcript.append(message);
          fixture.push(message);
          return message;
        };
        appendMessage('user', 'Review the project notes', '06:52');
        appendMessage('assistant', 'I will read the project notes.');
        const tool = document.createElement('div');
        tool.className = 'tool-call';
        fixture.push(transcript.appendChild(tool));
        const lastReply = appendMessage('assistant streaming', 'The project notes are ready to review.');
        appendMessage('user', 'Check the attachment', '07:05');
        appendMessage('assistant', 'The attachment is available.');
        await until(() => markers().length === 3, 'Request index must have one marker per user message');
        await paint();
        window.__requestJumpIdlePadding = parseFloat(getComputedStyle(transcript).paddingLeft);
        markers()[1].dispatchEvent(new PointerEvent('pointerenter'));
        const preview = rail.querySelector('.request-jump-preview');
        check(preview.querySelector('strong').textContent === 'Review the project notes', 'Incorrect request preview heading');
        check(preview.querySelector('p').textContent === 'I will read the project notes.', 'Index included an unfinished reply');
        check(preview.querySelector('.request-jump-counter').textContent.includes('2') && preview.querySelector('.request-jump-counter').textContent.includes('3'), 'Request preview missing index counter');
        check(preview.querySelector('.request-jump-time').textContent === '06:52', 'Request preview missing timestamp');
        lastReply.classList.remove('streaming');
        await until(() => preview.querySelector('p').textContent === 'The project notes are ready to review.', 'Index did not switch to the final reply in this turn');
        await paint();
        { ${verifyRequestOverlay} }
        window.__requestJumpFixture = fixture;
      })()`);
      await savePreview('verify-v2-request-index');
      win.setContentSize(900, 920);
      await contents.executeJavaScript(`(async () => { ${helpers}
        await paint();
        window.__requestJumpIdlePadding = parseFloat(getComputedStyle(document.getElementById('chat-messages')).paddingLeft);
        ${verifyRequestOverlay}
        transcript.previousElementSibling.querySelector('.request-jump-stops').dispatchEvent(new PointerEvent('pointerleave'));
        check(preview.hidden, 'Request preview stayed visible when leaving the rail');
        window.__requestJumpFixture.forEach(node => node.remove());
        delete window.__requestJumpFixture;
        delete window.__requestJumpIdlePadding;
      })()`);
      win.setContentSize(1440, 920);
      await require('./interactive-widget-fixture.cjs').verifyInteractiveWidget(contents, {
        limits: true,
      });
      await contents.executeJavaScript(`(async () => { ${helpers}
        const widget = document.querySelector('.agent-widget');
        widget.scrollIntoView({block:'center',behavior:'instant'});
        await paint();
        const bounds = widget.getBoundingClientRect();
        check(bounds.height > 300 && bounds.top >= 0 && bounds.bottom <= innerHeight,
          'Interactive preview was outside the viewport: ' + JSON.stringify(bounds));
      })()`);
      await savePreview('interactive-allocation');

      pickedChatWorkspace = composerWorkspace;
      await contents.executeJavaScript(`(async () => { ${helpers}
        const button = document.querySelector('.chat-input-area .v2-composer-workspace');
        button.click();
        await until(() => window.__s1.agent.workspacePath === ${JSON.stringify(composerWorkspace)}, 'Professional composer did not change the workspace');
        await until(() => button.textContent.includes('Composer Workspace'), 'Professional composer kept the old directory label');
      })()`);

      await contents.executeJavaScript(`(async () => { ${helpers}
        window.__s1.agent.onToolCall('generateImage', {}, 'calling', null, 'save-image-fixture');
        window.__s1.agent.onToolCall('generateImage', {}, 'done', { ok: true, url: ${JSON.stringify(fixtureImage)} }, 'save-image-fixture');
        document.querySelector('.chat-image-toolbar [data-act="download"]').click();
        await until(() => document.getElementById('toast-container').textContent.includes('图片已保存到'));
        check(!document.getElementById('chat-messages').textContent.includes('图片已保存到'), 'Image save inserted a chat entry');
      })()`);
      assert.deepEqual(
        fs.readFileSync(savedImage),
        Buffer.from(fixtureImage.split(',')[1], 'base64'),
      );

      await contents.executeJavaScript(`(async () => { ${helpers}
        const request = (...args) => window.api.backendRequest('history:manage', ...args);
        const { rows } = await request('list');
        check(rows.some(row => row.mode === 'chat'), 'History management did not list the completed chat');
        const chosen = rows.find(row => row.mode === 'chat');
        const { text } = await request('backup', { rows: [chosen], password: 'fixture-password' });
        check(JSON.parse(text).format === 'cibyp-conversations-encrypted', 'Encrypted archive was not sealed');
        const { restored, failed } = await request('restore', { text, password: 'fixture-password' });
        check(restored.length === 1 && failed.length === 0 && restored[0].id !== chosen.id, 'Backup was not restored to a new conversation');
        const { deleted } = await request('delete', { rows: restored });
        check(deleted[0].ok, 'Batch deletion did not remove the restored copy');
        const entropy = (...args) => window.api.backendRequest('entropy:request', ...args);
        await entropy('save', { pools: [{ id: 'on-host', name: 'OS fixture' }], activePoolId: 'on-host' });
        const { sources } = await entropy('test', { id: 'on-host' });
        check(sources.length === 1 && sources[0].kind === 'os' && sources[0].status === 'used', 'Native entropy pool sampling failed');
        await entropy('save', { pools: [], activePoolId: '' });
        await window.__s1.agent.setMinimalMode(false);
        const file = await window.__s1.agent.executeTool('presentFile', {
          path: ${JSON.stringify(presented)}, title: 'Presented report'
        });
        check(file.ok, 'Agent file presentation failed: ' + JSON.stringify(file));
        const catalog = await window.api.backendRequest('artifacts:list', { query: 'Presented report' });
        check(catalog.items.length === 1 && catalog.items[0].filename === 'test-report.txt', 'Presented file missing from artifact catalog');
        const files = await window.api.localSearch(${JSON.stringify(path.dirname(presented))}, 'test-report.*');
        check(files.ok && files.results.length === 1, 'Isolated file lookup failed: ' + JSON.stringify(files));
        window.navigatePage('settings');
        await until(() => document.getElementById('page-settings').classList.contains('active'), 'Settings did not open');
        document.querySelector('.settings-tab[data-tab="artifacts"]').click();
        await until(() => document.querySelector('#settings-presented-artifacts li')?.textContent.includes('Presented report'), 'Artifact was not shown in settings');
        document.querySelector('.settings-tab[data-tab="history-management"]').click();
        await until(() => document.querySelector('#settings-history-management li'), 'History manager did not render conversations');
        document.querySelector('.settings-tab[data-tab="entropy"]').click();
        await paint();
        await until(() => !document.querySelector('[data-pool-new]').disabled, 'Entropy settings did not load');
        document.querySelector('[data-pool-new]').click();
        const poolForm = document.querySelector('[data-pool-form]');
        poolForm.elements.poolName.value = '命运之牌';
        poolForm.elements.drand.checked = true;
        poolForm.elements.hardware.checked = true;
        poolForm.elements.device.value = '/dev/hwrng';
        poolForm.elements.active.checked = true;
        poolForm.requestSubmit();
        await until(() => document.querySelector('#entropy-pool-select option')?.textContent === '命运之牌' && !poolForm.querySelector('[data-pool-test]').disabled, 'Entropy pool editor did not save');
        poolForm.querySelector('[data-pool-test]').click();
        await until(() => document.querySelector('[data-pool-grid] [data-entropy-kind="hardware"][data-used="true"]'), 'Entropy pool test did not render source status');
        check(document.querySelector('[data-pool-grid] [data-entropy-kind="drand"][data-used="false"]'), 'Failed source missing from the grid');
        check(document.querySelector('[data-pool-grid] [data-entropy-kind="device"]').title.includes('/dev/hwrng'), 'RNG path missing from source details');
        check(document.querySelectorAll('.entropy-pool-tile').length === 4, 'Entropy source tiles unavailable');
        document.querySelector('[data-pool-live]').click();
        await until(() => document.querySelectorAll('[data-pool-grid] > div').length > 1, 'Live sample history did not advance');
        // Verify Cosmic Quantum Entropy Observatory mounted, renders live 128-bit lattice, and executes real Tarot collapse
        check(document.getElementById('entropy-cosmos-canvas'), 'Missing Cosmic Entropy Observatory canvas');
        check(document.querySelectorAll('#entropy-observatory-stage .eo-bit').length === 128, 'Expected 128-bit entropy lattice');
        // Verify toggle focus outline is not overlapped by buttons underneath
        const toggleRect = poolForm.querySelector('.entropy-pool-toggle').getBoundingClientRect();
        const saveBtnRect = poolForm.querySelector('button[type="submit"]').getBoundingClientRect();
        check(
          saveBtnRect.top - toggleRect.bottom >= 8,
          'Entropy pool toggle focus ring overlaps action toolbar: gap=' + (saveBtnRect.top - toggleRect.bottom),
        );
        // Verify Observatory does NOT falsely report TRNG locked when pool hardware is unavailable
        const entPanel = document.querySelector('#page-settings .settings-panel[data-tab="entropy"]');
        window.dispatchEvent(new CustomEvent('cibyp:entropy-sample', {
          detail: {
            source: 'pool',
            activePoolId: 'offline-hw',
            pools: [{ id: 'offline-hw', hardware: true, drand: false, devices: [] }],
            sources: [{ kind: 'os', status: 'used' }, { kind: 'hardware', status: 'unavailable' }],
          },
        }));
        check(
          entPanel.getAttribute('data-eo-mode') !== 'trng',
          'Observatory falsely entered TRNG mode when pool hardware was unavailable',
        );
        check(
          !document.querySelector('#entropy-observatory-stage [data-eo-coupling]').textContent.includes('TRNG'),
          'Observatory coupling readout falsely displayed TRNG when hardware was unavailable',
        );
        // Restore verified sample for observatory preview
        window.dispatchEvent(new CustomEvent('cibyp:entropy-sample', {
          detail: {
            source: 'pool',
            activePoolId: document.getElementById('entropy-pool-select').value,
            pools: [{ id: document.getElementById('entropy-pool-select').value, hardware: true, drand: true, devices: ['/dev/hwrng'] }],
            sources: [{ kind: 'os', status: 'used' }, { kind: 'drand', status: 'unavailable' }, { kind: 'hardware', status: 'used' }, { kind: 'device', status: 'unavailable' }],
          },
        }));
        document.querySelector('#entropy-observatory-stage [data-eo-action="tarot"]').click();
        await until(() => document.querySelector('#entropy-observatory-stage .eo-tarot-badge'), 'Observatory Tarot draw preview did not render');
      })()`);
      await contents.executeJavaScript(`(async () => { ${helpers}
        const entPanel = document.querySelector('#page-settings .settings-panel[data-tab="entropy"]');
        if (entPanel) entPanel.scrollTop = 0;
        await paint();
        await paint();
      })()`);
      await savePreview('entropy-observatory');
      await contents.executeJavaScript(`(async () => { ${helpers}
        document.getElementById('entropy-pools-settings').scrollIntoView({block:'start',behavior:'instant'});
        await paint();
        await paint();
      })()`);
      await savePreview('entropy-pool');

      // 4. SuperAgent switches & Code workspace selector
      await contents.executeJavaScript(`(async () => { ${helpers}
        window.navigatePage('superagent');
        await until(() => document.querySelector('#page-superagent .super-composer'));
        await until(() => document.querySelectorAll('#page-superagent [data-preferences] input[type="checkbox"]').length >= 3);
        const switches = [...document.querySelectorAll('#page-superagent [data-preferences] input[type="checkbox"]')];
        for (const el of switches) {
          const after = getComputedStyle(el, '::after');
          const trackW = el.getBoundingClientRect().width;
          const left = parseFloat(after.left);
          const width = parseFloat(after.width);
          check(after.transform === 'none', 'Switch thumb has stray transform: ' + after.transform);
          check(left >= 0 && left + width <= trackW - 1, 'Switch thumb outside track: ' + JSON.stringify({ left, width, trackW }));
        }
        const modeSelect = document.querySelector('#page-superagent .super-composer select[name="mode"]');
        modeSelect.value = 'code';
        modeSelect.dispatchEvent(new Event('change'));
        await paint();
        check(!document.querySelector('#page-superagent [data-workspace-bar]').hidden, 'SuperAgent Code workspace bar did not show');
      })()`);
      await savePreview('verify-superagent-code');
      console.log('[session-and-ui-fixes] 3/5 SuperAgent switches & Code workspace bar passed');

      // 5. Quant chat live SSE streaming (reasoning + markdown rendered BEFORE stream finishes)
      await contents.executeJavaScript(`(async () => { ${helpers}
        window.navigatePage('quant');
        await until(() => document.getElementById('page-quant').classList.contains('active'));
        const ws = await window.api.backendRequest('quant:request', 'workspace.create', {
          name: 'Stream Check',
          market: { venue: 'coinbase', product: 'BTC-USD', interval: 3600 },
        });
        await window.CibypQuant.open();
        await until(() => document.querySelector('#page-quant [data-chat-input]'));
        document.querySelector('#page-quant [data-action="trading-risk"]').click();
        await until(() => document.querySelector('.quant-risk-dialog[open]'));
        const riskDialog = document.querySelector('.quant-risk-dialog[open]');
        const riskForm = riskDialog.querySelector('form');
        await until(() => !riskForm.elements.limit.disabled);
        riskForm.elements.limit.value = '7';
        riskForm.elements.usdLimit.value = '1250.25';
        riskForm.requestSubmit();
        await until(() => riskDialog.querySelector('[data-risk-value="remaining"]').textContent === '7', 'Shared risk limit not updated');
        check(riskDialog.querySelector('[data-risk-usd="remaining"]').textContent === '$1250.25', 'USD limit not updated');
        check(riskDialog.getBoundingClientRect().width > 300, 'Risk dialog is not visibly laid out');
        await paint();
      })()`);
      await savePreview('quant-risk-limit');
      await contents.executeJavaScript(`(async () => { ${helpers}
        document.querySelector('.quant-risk-dialog [data-risk-close]').click();
        await until(() => !document.querySelector('.quant-risk-dialog[open]'));
        const qInput = document.querySelector('#page-quant [data-chat-input]');
        qInput.value = 'Stream a quick signal check';
        document.querySelector('#page-quant [data-chat-form]').requestSubmit();
      })()`);
      await until(() => pendingStreams.length >= 2, 'Quant chat SSE stream did not start');
      const quantStream = pendingStreams[1];
      quantStream.push({ reasoning_content: 'Checking orderbook momentum...' });
      quantStream.push({ content: '**Alpha** signal ' });

      await contents.executeJavaScript(`(async () => { ${helpers}
        await until(() => {
          const el = document.querySelector('#page-quant .quant-stream');
          return el && el.textContent.includes('Alpha') && el.querySelector('strong');
        }, 'Quant chat did not render live streaming markdown before stream end');
        const reasoningEl = document.querySelector('#page-quant .quant-stream .quant-reasoning');
        check(reasoningEl && !reasoningEl.hidden && reasoningEl.textContent.includes('Checking orderbook momentum'), 'Quant reasoning stream missing');
        check(document.querySelector('#page-quant [data-chat-working]').hidden, 'Quant working placeholder still visible while streaming tokens');
      })()`);
      // Wait past the old 120ms debounce window to confirm duplicate stream-chunk events do NOT wipe stream!
      await new Promise((r) => setTimeout(r, 250));
      await contents.executeJavaScript(`(async () => { ${helpers}
        const el = document.querySelector('#page-quant .quant-stream');
        check(el && el.textContent.includes('Alpha'), 'Quant stream was wiped during streaming!');
      })()`);

      manualStreams = false;
      quantStream.push({ content: 'confirmed.' });
      quantStream.finish();
      await contents.executeJavaScript(`(async () => { ${helpers}
        await until(() => {
          const text = document.querySelector('#page-quant [data-chat-messages]').textContent;
          return text.includes('Alpha signal confirmed.') && !document.querySelector('#page-quant .quant-stream .streaming-cursor');
        }, 'Quant final streamed message did not settle');
      })()`);
      console.log('[session-and-ui-fixes] 4/6 Quant live SSE streaming passed');

      // 6. Chat hot-append while running (must NOT be blocked by _preparingMessage; survives session switch)
      const hotStreamStart = pendingStreams.length;
      manualStreams = true;
      await contents.executeJavaScript(`(async () => { ${helpers}
        window.navigatePage('chat');
        await until(() => document.getElementById('page-chat').classList.contains('active'));
        const tab1 = document.querySelector('#chat-session-tabs .session-tab[data-session-key="' + window.__s1.key + '"]');
        tab1.click();
        await until(() => window.__sessionManager.getActive('chat').key === window.__s1.key);
        const input = document.getElementById('chat-input');
        input.value = 'Hot append base turn';
        document.getElementById('btn-send').click();
      })()`);
      await until(
        () => pendingStreams.length > hotStreamStart,
        'Chat hot-append base stream did not start',
      );
      const hotBaseStream = pendingStreams[hotStreamStart];
      hotBaseStream.push({ content: 'Working on base turn...' });

      await contents.executeJavaScript(`(async () => { ${helpers}
        await until(() => window.__s1.agent.running && document.getElementById('chat-messages').textContent.includes('Working on base turn...'));
        const input = document.getElementById('chat-input');
        const sendBtn = document.getElementById('btn-send');
        check(!sendBtn.classList.contains('hidden'), 'Send button should stay visible during running for hot-append');
        input.value = 'Hot follow-up instruction';
        sendBtn.click();
        await until(() => input.value === '', 'Hot-append click did not clear chat input (blocked by _preparingMessage?)');
        await until(() => document.getElementById('chat-messages').textContent.includes('Hot follow-up instruction'), 'Hot-append user bubble did not appear');
        const matches = [...document.querySelectorAll('#chat-messages .message.user')].filter(el => el.textContent.includes('Hot follow-up instruction'));
        check(matches.length === 1, 'Expected exactly 1 hot-append user bubble, got ' + matches.length);

        // Switch away to Session 2 and back BEFORE base stream finishes: pending hot message must survive replay!
        const tab2 = document.querySelector('#chat-session-tabs .session-tab[data-session-key="' + window.__s2.key + '"]');
        tab2.click();
        await until(() => window.__sessionManager.getActive('chat').key === window.__s2.key);
        const tab1 = document.querySelector('#chat-session-tabs .session-tab[data-session-key="' + window.__s1.key + '"]');
        tab1.click();
        await until(() => window.__sessionManager.getActive('chat').key === window.__s1.key);
        await until(() => document.getElementById('chat-messages').textContent.includes('Hot follow-up instruction'), 'Pending hot-append bubble disappeared after switching back');
      })()`);

      hotBaseStream.finish();
      await until(
        () => pendingStreams.length > hotStreamStart + 1,
        'Hot-append follow-up LLM turn did not start after base stream finished',
      );
      const hotFollowupStream = pendingStreams[hotStreamStart + 1];
      assert.ok(
        (hotFollowupStream.request?.messages || []).some(
          (m) =>
            m.role === 'user' &&
            String(m.content).includes('【用户追加消息】Hot follow-up instruction'),
        ),
        'Follow-up LLM request did not contain injected hot message',
      );
      hotFollowupStream.push({ content: 'Hot-append acknowledged!' });
      hotFollowupStream.finish();

      await contents.executeJavaScript(`(async () => { ${helpers}
        await until(() => !window.__s1.agent.running, 'Chat session 1 did not finish after hot-append');
        await until(() => document.getElementById('chat-messages').textContent.includes('Hot-append acknowledged!'), 'Hot-append reply did not render');
      })()`);
      console.log('[session-and-ui-fixes] 5/7 Chat hot-append while running passed');

      // 7. Settings Assistant highlight stroke must NOT be clipped on the left/top + AppData workspace move wizard
      await contents.executeJavaScript(`(async () => { ${helpers}
        window.navigatePage('settings');
        await until(() => document.getElementById('page-settings').classList.contains('active'));
        const panel = document.querySelector('#page-settings .settings-panel.active');
        check(panel, 'Missing active settings panel');
        const group = panel.querySelector('.settings-group');
        check(group, 'Missing settings-group inside active settings panel');
        group.classList.add('settings-assistant-target');
        await paint();
        const panelRect = panel.getBoundingClientRect();
        const groupRect = group.getBoundingClientRect();
        const cs = getComputedStyle(group);
        const outlineReach = (parseFloat(cs.outlineWidth) || 0) + (parseFloat(cs.outlineOffset) || 0);
        check(outlineReach > 0, 'Expected visible settings-assistant-target outline, got ' + outlineReach);
        check(
          groupRect.left - panelRect.left >= outlineReach,
          'Settings assistant left highlight outline is clipped: gap=' + (groupRect.left - panelRect.left) + ', outlineReach=' + outlineReach,
        );
        check(
          groupRect.top - panelRect.top >= outlineReach,
          'Settings assistant top highlight outline is clipped: gap=' + (groupRect.top - panelRect.top) + ', outlineReach=' + outlineReach,
        );
        group.classList.remove('settings-assistant-target');

        panel.classList.add('settings-assistant-target');
        await paint();
        check(parseFloat(getComputedStyle(panel).outlineOffset) < 0, 'Panel fallback highlight should use inset negative outline-offset');
        panel.classList.remove('settings-assistant-target');

        // Verify App Data panel renders Agent Workspace location card + opens move wizard
        window.activateSettingsTab('app-data');
        await until(() => document.querySelector('#settings-app-data [data-ad-action="moveWorkspaces"]'), 'Missing moveWorkspaces button in App Data panel');
        document.querySelector('#settings-app-data [data-ad-action="moveWorkspaces"]').click();
        await until(() => document.querySelector('dialog.wallet-wizard-dialog[open]'), 'Workspace move wizard dialog did not open');
        document.querySelector('dialog.wallet-wizard-dialog[open] [data-close]').click();
        await until(() => !document.querySelector('dialog.wallet-wizard-dialog[open]'));

        // Verify <select> dropdowns use custom inset chevron (not cramped against right border)
        document.querySelector('.settings-tab[data-tab="llm"]').click();
        await until(() => {
          const el = document.getElementById('setting-llm-effort-strategy');
          return el && el.getBoundingClientRect().width > 0;
        });
        const effortSelect = document.getElementById('setting-llm-effort-strategy');
        effortSelect.scrollIntoView({ block: 'center', behavior: 'instant' });
        await paint();
        await new Promise((r) => setTimeout(r, 120));
        await paint();
        const selectStyle = getComputedStyle(effortSelect);
        check(selectStyle.appearance === 'none', 'Select should use custom appearance: none, got ' + selectStyle.appearance);
        check(selectStyle.backgroundImage.includes('data:image/svg+xml'), 'Select missing custom SVG chevron: ' + selectStyle.backgroundImage);
        check(parseFloat(selectStyle.paddingRight) >= 34, 'Select right padding too small for inset chevron: ' + selectStyle.paddingRight);
        check(
          selectStyle.backgroundPosition.includes('calc(100% - 12px)') ||
            selectStyle.backgroundPosition.includes('right 12px'),
          'Select chevron not inset from right edge: ' + selectStyle.backgroundPosition,
        );
      })()`);
      await savePreview('select-dropdowns');
      console.log(
        '[session-and-ui-fixes] 6/7 Settings highlight non-clipping, select chevron & workspace move UI passed',
      );

      assert.deepEqual(errors, [], 'Uncaught renderer errors: ' + errors.join('; '));
      console.log('[session-and-ui-fixes] 7/7 Zero renderer errors');
      finish();
    } catch (error) {
      finish(error);
    }
  }, 500),
);

require('../../src/main/main');
