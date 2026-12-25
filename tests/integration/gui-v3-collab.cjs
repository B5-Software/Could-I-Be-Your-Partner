/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
// Verifies Electron -> "Open V3 in Rust Window" launches cibyp-gui.exe (pure-Rust CIBYPNativeV3),
// reuses Electron's existing backend owner (no duplicate backend), spawns zero msedgewebview2
// processes in the main V3 window, and keeps Electron's tasks running when the Rust window exits.
const { app, BrowserWindow } = require('electron');
app.disableHardwareAcceleration();
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { once } = require('node:events');

const root = path.resolve(__dirname, '../..');
const cache = path.join(root, '.cache');
fs.mkdirSync(cache, { recursive: true });
const profile = fs.mkdtempSync(path.join(cache, 'gui-v3-collab-'));
for (const dir of ['data', 'documents', 'workspace']) fs.mkdirSync(path.join(profile, dir));
app.setPath('userData', profile);
app.setPath('documents', path.join(profile, 'documents'));

const server = http.createServer((req, res) => {
  req.resume();
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(
    JSON.stringify({
      id: 'collab',
      model: 'fixture',
      choices: [
        { message: { role: 'assistant', content: 'Collab reply ok' }, finish_reason: 'stop' },
      ],
      usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
    }),
  );
});

const cleanup = () => {
  for (let i = 0; i < 5; i++) {
    try {
      fs.rmSync(profile, { recursive: true, force: true });
      return;
    } catch {}
  }
};

function findRustPids() {
  try {
    const out = execFileSync(
      'powershell.exe',
      ['-NoProfile', '-Command', '(Get-Process -Name cibyp-gui -ErrorAction SilentlyContinue).Id'],
      { encoding: 'utf8', windowsHide: true },
    );
    return out
      .split(/\s+/)
      .map((s) => Number(s.trim()))
      .filter((n) => Number.isFinite(n) && n > 0);
  } catch {
    return [];
  }
}

function hasVisibleV3Window(pid) {
  const targetPid = Number(pid);
  if (!Number.isInteger(targetPid) || targetPid <= 0) return false;
  const script = [
    'Add-Type -TypeDefinition @"',
    'using System;',
    'using System.Text;',
    'using System.Runtime.InteropServices;',
    'public static class V3WinCheck {',
    '  public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);',
    '  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc cb, IntPtr lParam);',
    '  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);',
    '  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetClassName(IntPtr hWnd, StringBuilder sb, int nMax);',
    '  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);',
    '  public static bool HasVisible(uint target) {',
    '    bool found = false;',
    '    EnumWindows((hwnd, lp) => {',
    '      uint p; GetWindowThreadProcessId(hwnd, out p);',
    '      if (p != target) return true;',
    '      var sb = new StringBuilder(64);',
    '      if (GetClassName(hwnd, sb, sb.Capacity) > 0 && sb.ToString() == "CIBYPNativeV3" && IsWindowVisible(hwnd)) {',
    '        found = true;',
    '        return false;',
    '      }',
    '      return true;',
    '    }, IntPtr.Zero);',
    '    return found;',
    '  }',
    '}',
    '"@',
    `if ([V3WinCheck]::HasVisible(${targetPid})) { "true" } else { "false" }`,
  ].join('\n');
  try {
    const out = execFileSync('powershell.exe', ['-NoProfile', '-Command', script], {
      encoding: 'utf8',
      windowsHide: true,
    });
    return out.trim() === 'true';
  } catch {
    return false;
  }
}

function countDescendantWebView2(pid) {
  const targetPid = Number(pid);
  if (!Number.isInteger(targetPid) || targetPid <= 0) return -1;
  const script = [
    `$target = [uint32]${targetPid};`,
    '$all = Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,Name;',
    '$children = @{};',
    'foreach ($p in $all) {',
    '  $pp = [uint32]$p.ParentProcessId;',
    '  if (-not $children.ContainsKey($pp)) { $children[$pp] = New-Object System.Collections.Generic.List[uint32] }',
    '  $children[$pp].Add([uint32]$p.ProcessId)',
    '}',
    '$q = New-Object System.Collections.Generic.Queue[uint32];',
    '$seen = @{}; $q.Enqueue($target); $seen[$target] = $true;',
    'while ($q.Count -gt 0) {',
    '  $cur = $q.Dequeue();',
    '  if ($children.ContainsKey($cur)) {',
    '    foreach ($ch in $children[$cur]) {',
    '      if (-not $seen.ContainsKey($ch)) { $seen[$ch] = $true; $q.Enqueue($ch) }',
    '    }',
    '  }',
    '}',
    "@($all | Where-Object { $_.Name -ieq 'msedgewebview2.exe' -and $seen.ContainsKey([uint32]$_.ProcessId) }).Count",
  ].join(' ');
  try {
    const out = execFileSync('powershell.exe', ['-NoProfile', '-Command', script], {
      encoding: 'utf8',
      windowsHide: true,
    });
    return Number(out.trim());
  } catch {
    return -1;
  }
}

async function until(fn, label, timeoutMs = 45000) {
  const start = Date.now();
  while (!(await fn())) {
    if (Date.now() - start > timeoutMs) throw new Error('Timed out: ' + label);
    await new Promise((r) => setTimeout(r, 150));
  }
}

(async () => {
  let exitCode = 0;
  let launchedPids = [];
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    fs.writeFileSync(
      path.join(profile, 'data/settings.json'),
      JSON.stringify({
        onboardingCompleted: true,
        runtime: { location: 'host' },
        trayEnabled: false,
        closeToTray: 'never',
        updates: { autoCheckEnabled: false },
        notifications: { enabled: false },
        voice: { wakeEnabled: false },
        automaticMemory: { enabled: false },
        decision: { enabled: false },
        animations: false,
        modalAnimations: false,
        theme: {
          frontend: 'v2',
          mode: 'light',
          backgroundColor: '#f8f9fc',
          accentColor: '#4d66dc',
        },
        llm: {
          provider: 'openai-compat',
          apiUrl: 'http://127.0.0.1:' + server.address().port + '/v1',
          apiKey: 'local-fixture',
          model: 'fixture',
          streamResponses: false,
        },
      }),
    );
    const main = require('../../src/main/main');
    await app.whenReady();
    await until(() => main.getBackend(), 'backend');
    await until(
      () =>
        BrowserWindow.getAllWindows().some((w) =>
          w.webContents.getURL().includes('/pages/index.html'),
        ),
      'electron window',
    );
    const win = BrowserWindow.getAllWindows().find((w) =>
      w.webContents.getURL().includes('/pages/index.html'),
    );
    await until(
      () =>
        win.webContents.executeJavaScript(
          '!!window.CibypFrontendShell && !!window.__sessionManager?.getActive("chat")',
        ),
      'electron renderer ready',
    );
    const hasBtn = await win.webContents.executeJavaScript(`
      window.navigatePage('settings');
      window.activateSettingsTab('theme');
      const btn = document.getElementById('open-rust-window');
      !!btn && !btn.hidden;
    `);
    assert.equal(hasBtn, true, 'Open Rust V3 button missing');

    const beforePids = new Set(findRustPids());
    const clientsBefore = main.getBackend().clients?.size || 0;
    const launchResult = await win.webContents.executeJavaScript(
      'window.openRustDesktop(window.__sessionManager.getActive("chat").agent.backendKey)',
    );
    assert.equal(launchResult.ok, true);

    await until(
      () => (main.getBackend().clients?.size || 0) > clientsBefore,
      'Rust window connected to Electron owner backend',
      45000,
    );
    const newRustPids = findRustPids().filter((pid) => !beforePids.has(pid));
    launchedPids = newRustPids;
    assert.equal(
      newRustPids.length,
      1,
      'Expected exactly 1 launched cibyp-gui.exe process, got ' + newRustPids.join(','),
    );
    const primaryPid = newRustPids[0];
    await until(
      () => hasVisibleV3Window(primaryPid),
      'Rust window CIBYPNativeV3 is visible (IsWindowVisible == true)',
      10000,
    );
    const webviewChildren = countDescendantWebView2(primaryPid);
    assert.equal(
      webviewChildren,
      0,
      'Pure-Rust V3 main window must spawn 0 msedgewebview2.exe children, got ' + webviewChildren,
    );
    console.log('[V3 collab] Rust window visible, zero WebView2, connected to Electron owner', {
      electronPid: process.pid,
      rustPid: primaryPid,
      webviewChildren,
    });

    const relaunchResult = await win.webContents.executeJavaScript(
      'window.openRustDesktop(window.__sessionManager.getActive("chat").agent.backendKey)',
    );
    assert.equal(relaunchResult.ok, true);
    await new Promise((r) => setTimeout(r, 800));
    const afterRelaunchPids = findRustPids().filter((pid) => !beforePids.has(pid));
    launchedPids = [...new Set([...launchedPids, ...afterRelaunchPids])];
    assert.deepEqual(
      afterRelaunchPids,
      [primaryPid],
      'Second launch must focus existing V3 window without spawning duplicates',
    );
    assert.equal(
      hasVisibleV3Window(primaryPid),
      true,
      'Existing V3 window must remain visible after second launch',
    );

    for (const pid of launchedPids) {
      try {
        process.kill(pid);
      } catch {}
    }
    launchedPids = [];
    await new Promise((r) => setTimeout(r, 800));
    const replyOk = await win.webContents.executeJavaScript(`(async () => {
      window.navigatePage('chat');
      const input = document.getElementById('chat-input');
      input.value = '继续任务';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      document.getElementById('btn-send').click();
      const end = Date.now() + 15000;
      while (Date.now() < end) {
        if (document.getElementById('chat-messages').textContent.includes('Collab reply ok')) return true;
        await new Promise((r) => setTimeout(r, 100));
      }
      return false;
    })()`);
    assert.equal(replyOk, true, 'Electron task failed after Rust window closed');
    console.log('[V3 collab] PASS');
  } catch (error) {
    console.error('[V3 collab] FAIL', error);
    exitCode = 1;
  } finally {
    for (const pid of launchedPids) {
      try {
        process.kill(pid);
      } catch {}
    }
    server.close();
    cleanup();
    app.exit(exitCode);
  }
})();
