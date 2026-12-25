/* SPDX-License-Identifier: GPL-3.0-or-later */
/* global window, document, top, location, innerWidth, innerHeight */
// Runs only in the offscreen window created with an isolated fixture profile.
(() => {
  if (window !== top || !location.href.includes('/pages/index.html')) return;
  const errors = [],
    steps = [];
  const note = (text) => {
    if (errors.length < 24) errors.push(String(text).slice(0, 450));
  };
  window.addEventListener('error', (e) => note(e.message || e.target?.outerHTML || e.type), true);
  window.addEventListener('unhandledrejection', (e) => note(e.reason?.stack || e.reason));
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const check = (value, label) => {
    if (!value) throw Error(label);
  };
  async function until(fn, label, timeout = 9000) {
    const start = Date.now();
    while (!(await fn())) {
      if (Date.now() - start > timeout) throw Error(label);
      await sleep(45);
    }
  }
  const byId = (id) => document.getElementById(id);
  const host = (name, ...args) =>
    window.ipc.postMessage(
      '!' + JSON.stringify({ id: crypto.randomUUID(), args: [name, ...args] }),
    );
  const queryHost = (name, ...args) =>
    new Promise((resolve, reject) => {
      const id = crypto.randomUUID();
      const listen = (event) => {
        const reply = JSON.parse(event.data);
        if (reply.id !== id) return;
        window.chrome.webview.removeEventListener('message', listen);
        clearTimeout(timer);
        if (reply.error) reject(Error(reply.error));
        else resolve(reply.result);
      };
      const timer = setTimeout(() => {
        window.chrome.webview.removeEventListener('message', listen);
        reject(Error('Host query timeout ' + name));
      }, 10000);
      window.chrome.webview.addEventListener('message', listen);
      window.ipc.postMessage('!' + JSON.stringify({ id, args: [name, ...args] }));
    });
  const result = {};
  async function capture(name) {
    await sleep(190);
    const ok = await queryHost('test:capture', name);
    check(ok, 'Capture failed ' + name);
  }
  async function waitSurfaceLoaded(page, timeout = 14000) {
    await until(
      async () => {
        const snap = await queryHost('test:surfaces');
        return snap.open.includes(page) && snap.loaded[page];
      },
      'surface load ' + page,
      timeout,
    );
    const snap = await queryHost('test:surfaces');
    const info = snap.loaded[page];
    check(info && Array.isArray(info.errors), 'missing loaded info for ' + page);
    check(info.errors.length === 0, page + ' errors: ' + info.errors.join('; '));
    return info;
  }
  async function waitSurfaceClosed(page, timeout = 9000) {
    await until(
      async () => {
        const snap = await queryHost('test:surfaces');
        return !snap.open.includes(page);
      },
      'surface close ' + page,
      timeout,
    );
  }
  let sent = false;
  const finish = () => {
    if (sent) return;
    sent = true;
    const root = document.documentElement;
    host('test:result', {
      ...result,
      steps,
      errors,
      frontend: root?.dataset.frontend,
      ready: !!window.CibypFrontendShell,
      api: !!window.api,
      title: document.title,
      scripts: document.scripts.length,
      screen: [innerWidth, innerHeight],
    });
  };
  setTimeout(() => {
    result.error = 'Page timed out';
    finish();
  }, 155000);
  async function run() {
    await until(
      () => window.CibypFrontendShell && window.__sessionManager?.getActive('chat'),
      'boot',
      26000,
    );
    await sleep(400);
    check(
      window.api.platform === 'win32' && !window.require && !window.process && !window.cibypBackend,
      'desktop isolation',
    );
    check(
      window.desktopToolHost && window.avatarStudio && window.desktopDiagnostics,
      'desktop-only APIs',
    );
    const root = document.documentElement;
    check(root.dataset.frontend === 'v3' && root.dataset.shellLayout === 'sidebar', 'V3 entry');
    check((await window.api.getSettings()).theme.frontend === 'v1', 'startup overwrote preference');
    const initial = window.__sessionManager.getActive('chat');
    const input = byId('chat-input');
    check(document.querySelector('#sidebar #session-tabs-host') && input, 'chat surface');
    steps.push('V3 startup');
    await capture('home');
    await window.desktopDiagnostics.sample();
    await sleep(300);
    result.metrics = await window.desktopDiagnostics.sample();
    check(
      result.metrics.processes.length >= 3 && result.metrics.processes.every((p) => p.memory > 0),
      'process metrics',
    );
    check(Array.isArray(await window.avatarStudio.request('list')), 'avatar presets');
    const remoteStatus = await window.api.backendRequest('ipc:invoke', 'backend:remote-status');
    check(remoteStatus && remoteStatus.connected === false, 'remote status');
    const notif = await window.api.sendNotification({ title: 'V3 测试通知', body: '隔离测试' });
    check(notif && notif.ok === true, 'desktop notification');
    const trayOn = await window.api.backendRequest('ipc:invoke', 'tray:set-enabled', true);
    check(trayOn?.settings?.trayEnabled === true, 'tray enable');
    const trayOff = await window.api.backendRequest('ipc:invoke', 'tray:set-enabled', false);
    check(trayOff?.settings?.trayEnabled === false, 'tray disable');
    steps.push('diagnostics, notifications, tray, remote status');
    input.value = 'Draft preserved across all layouts';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    window.navigatePage('settings');
    window.activateSettingsTab('theme');
    await until(() => byId('setting-frontend').value === 'v3', 'appearance setting');
    const selector = byId('setting-frontend');
    for (const frontend of ['v1', 'v2', 'v3']) {
      selector.value = frontend;
      selector.dispatchEvent(new Event('change', { bubbles: true }));
      await until(() => root.dataset.frontend === frontend, 'switch ' + frontend);
      check((await window.api.getSettings()).theme.frontend === frontend, 'persisted ' + frontend);
      check(
        input === byId('chat-input') && input.value === 'Draft preserved across all layouts',
        'draft',
      );
      check(window.__sessionManager.getActive('chat') === initial, 'session identity');
    }
    steps.push('appearance and draft');
    await capture('appearance');
    window.navigatePage('chat');
    input.value = '本机隔离窗口测试';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    byId('btn-send').click();
    await until(
      () => byId('chat-messages').textContent.includes('Rust desktop reply'),
      'local reply',
      16000,
    );
    steps.push('end-to-end chat');
    await capture('chat');
    byId('v2-new-session').click();
    await until(
      () =>
        window.__sessionManager.getActive('chat') !== initial &&
        document.querySelector('#chat-messages .welcome-message'),
      'new chat',
    );
    await window.api.setSettings({ theme: { mode: 'dark', backgroundColor: '#171a22' } });
    await until(() => root.dataset.theme === 'dark', 'dark mode');
    await capture('night');
    window.navigatePage('superagent');
    await until(
      () => document.querySelector('#page-superagent .super-composer'),
      'superagent panel',
    );
    check(
      !document.querySelector('#page-superagent .super-error:not([hidden])'),
      'superagent service',
    );
    steps.push('SuperAgent');
    byId('mode-btn-babe').click();
    await until(
      () => window.getCurrentMode() === 'babe' && window.__sessionManager.getActive('babe'),
      'Babe mode',
    );
    await capture('babe');
    steps.push('Babe');
    byId('mode-btn-chat').click();
    await until(() => window.getCurrentMode() === 'chat', 'chat return');

    // Verify wake capture window is NEVER started when wake is disabled.
    const initialSurfaces = await queryHost('test:surfaces');
    check(
      !initialSurfaces.open.includes('voice-capture'),
      'voice-capture started with wake disabled',
    );

    // Native Win32 child window verification: Skill Editor open, move, reuse, close, reopen, close.
    await window.api.openSkillEditor({});
    const seInfo = await waitSurfaceLoaded('skill-editor', 16000);
    check(seInfo.title.length > 0, 'skill editor title');
    const seBefore = await queryHost('test:surface-action', 'skill-editor', 'bounds');
    const seMoved = await queryHost('test:surface-action', 'skill-editor', 'move');
    check(seMoved.ok, 'skill editor move');
    const seAfter = await queryHost('test:surface-action', 'skill-editor', 'bounds');
    check(
      seAfter.x === seBefore.x + 40 && seAfter.y === seBefore.y + 30,
      'skill editor bounds moved',
    );
    const reused = await window.api.openSkillEditor({});
    check(reused?.reused === true, 'skill editor reuse');
    await queryHost('test:surface-action', 'skill-editor', 'wm-close');
    await waitSurfaceClosed('skill-editor');
    await window.api.openSkillEditor({});
    await waitSurfaceLoaded('skill-editor', 16000);
    await queryHost('test:surface-action', 'skill-editor', 'wm-close');
    await waitSurfaceClosed('skill-editor');
    steps.push('skill editor native window');

    // Remaining native child windows (strict CSP editors, games, VM, voice bar).
    const secondary = [
      ['automation-editor', () => window.api.openAutomationEditor(null)],
      ['sanguosha', () => window.api.openSanguosha(3)],
      ['flyingflower', () => window.api.openFlyingFlower(2)],
      ['undercover', () => window.api.openUndercover(3)],
      ['idiom', () => window.api.openIdiom(2)],
      ['guesscharacter', () => window.api.openGuessCharacter(2, 'mixed')],
      ['vm-file-manager', () => window.api.vm.openFileManager()],
      ['vm-desktop', () => window.api.vm.openDesktop()],
      ['voice-bar', () => window.api.voiceBarOpen()],
    ];
    for (const [page, open] of secondary) {
      await open();
      await waitSurfaceLoaded(page, 16000);
      await queryHost('test:surface-action', page, 'wm-close');
      await waitSurfaceClosed(page);
    }

    // CAD and PCB guarded close handshake: WM_CLOSE -> close-requested -> confirmClose('close')
    for (const [page, open] of [
      ['cipypcad', () => window.api.openCipypCad()],
      ['pcbeda', () => window.api.openPcbEda()],
    ]) {
      await open();
      await waitSurfaceLoaded(page, 18000);
      const b = await queryHost('test:surface-action', page, 'bounds');
      check(b.ok && b.width > 0 && b.height > 0, page + ' bounds');
      await queryHost('test:surface-action', page, 'wm-close');
      await waitSurfaceClosed(page, 10000);
    }
    const afterSurfaces = await queryHost('test:surfaces');
    check(afterSurfaces.open.length === 0, 'surfaces left open: ' + afterSurfaces.open.join(','));
    check(!afterSurfaces.loaded['voice-capture'], 'voice-capture unexpectedly loaded');
    steps.push('all 12 interactive native child windows');

    const pages = [...document.querySelectorAll('#main-content > .page')].map((page) =>
      page.id.slice(5),
    );
    for (const page of pages.filter(
      (p) => !['code', 'babe', 'code-history', 'babe-history'].includes(p),
    )) {
      window.navigatePage(page);
      await sleep(60);
      check(
        byId('page-' + page).classList.contains('active') && !byId('page-' + page).inert,
        'missing ' + page,
      );
      check(
        document.querySelectorAll('#main-content > .page.active').length === 1,
        'duplicate active page ' + page,
      );
    }
    window.navigatePage('settings');
    await sleep(190);
    const tabs = [...document.querySelectorAll('.settings-tab')].filter(
      (tab) => !tab.hidden && !tab.classList.contains('hidden'),
    );
    check(tabs.length >= 30, 'settings categories');
    for (const tab of tabs) {
      tab.click();
      check(
        document.querySelector('.settings-panel[data-tab="' + tab.dataset.tab + '"].active'),
        'missing ' + tab.dataset.tab,
      );
    }
    steps.push(pages.length + ' page destinations, ' + tabs.length + ' settings categories');
    byId('mode-btn-code').click();
    await until(() => window.getCurrentMode() === 'code', 'Code mode');
    const viewport = byId('codeoss-viewport');
    if (window.testFullCode) {
      await until(
        () => viewport.querySelector('iframe') || viewport.dataset.state === 'error',
        'Code workspace loading',
        48000,
      );
      const editor = viewport.querySelector('iframe');
      check(
        editor?.src.startsWith('http://127.0.0.1:') && !editor.src.includes('token'),
        'Code workspace URL ' + viewport.dataset.state,
      );
      await sleep(4600);
      await capture('code');
      steps.push('Code-OSS web host');
    } else {
      await until(
        () => viewport.dataset.state === 'lite' || viewport.querySelector('iframe'),
        'Code offline fallback',
        25000,
      );
      steps.push('Code offline state: ' + viewport.dataset.state);
    }
    result.ok = true;
  }
  run()
    .catch((e) => {
      result.error = e.stack || e.message;
    })
    .finally(finish);
})();
