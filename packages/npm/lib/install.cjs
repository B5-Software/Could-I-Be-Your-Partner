/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { resolveRuntime } = require('./updates.cjs');
const { registerDesktop } = require('./desktop.cjs');
const execFileAsync = promisify(execFile);

async function cleanManualPathConflict() {
  // On Windows, if a previous manual NSIS install added ...\Could I Be Your Partner\resources\cli
  // to the user PATH, remove that entry so the freshly installed npm global `cibyp` takes effect cleanly.
  if (process.platform !== 'win32') return;
  try {
    const script = [
      "$ErrorActionPreference='Stop'",
      "$key=[Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment',$true)",
      "if($key){try{$val=[string]$key.GetValue('Path','',[Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames);$kind=$key.GetValueKind('Path');$parts=@($val -split ';' | Where-Object { $_ -and ($_ -notmatch '(?i)Could I Be Your Partner[\\\\/]resources[\\\\/]cli[\\\\/]?\"?$') });$next=$parts -join ';';if($next -ne $val){$key.SetValue('Path',$next,$kind)}}finally{$key.Dispose()}}",
    ].join('; ');
    await execFileAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
      windowsHide: true,
      timeout: 10000,
    });
  } catch {
    /* Best-effort PATH conflict cleanup. */
  }
}

async function install() {
  if (process.env.CIBYP_SKIP_INSTALL === '1') return;
  // A sudo global installation must create the invoking user's launcher/cache.
  if (
    process.platform !== 'win32' &&
    process.getuid?.() === 0 &&
    /^[1-9]\d*$/.test(process.env.SUDO_UID || '') &&
    /^\d+$/.test(process.env.SUDO_GID || '')
  ) {
    process.setgid(Number(process.env.SUDO_GID));
    process.setuid(Number(process.env.SUDO_UID));
    const home = require('node:os').userInfo().homedir;
    const path = require('node:path');
    process.env.CIBYP_CACHE_DIR = path.join(
      home,
      process.platform === 'darwin' ? 'Library/Caches/cibyp/npm' : '.cache/cibyp/npm',
    );
    process.env.XDG_DATA_HOME = path.join(home, '.local/share');
  }
  await cleanManualPathConflict();
  const runtime = await resolveRuntime();
  try {
    const shortcut = await registerDesktop(runtime, {
      home: require('node:os').userInfo().homedir,
    });
    console.error('[cibyp] GUI launcher registered: ' + shortcut);
  } catch (error) {
    // CLI/TUI and the complete runtime remain usable on headless/read-only desktops.
    console.error(
      '[cibyp] Desktop registration failed: ' +
        error.message +
        '. Retry with cibyp --install-only.',
    );
  }
}

if (require.main === module)
  install().catch((error) => {
    console.error('[cibyp] Installation failed:', error.message);
    process.exitCode = 1;
  });
module.exports = { install };
