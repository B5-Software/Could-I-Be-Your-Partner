/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';

const fs: typeof import('node:fs') = require('node:fs');
const path: typeof import('node:path') = require('node:path');
const { APP_ROOT } = require('../../shared/repo-paths') as { APP_ROOT: string };
const readline: typeof import('node:readline') = require('node:readline');
const { spawn } = require('node:child_process') as {
  spawn: typeof import('node:child_process').spawn;
};

const DEFAULT_ROOT = APP_ROOT;

interface TranslateApi {
  translate(language: string, key: string): string;
}

const { translate } = require('../../shared/i18n.cjs') as TranslateApi;

interface TrayLabels {
  openGui: string;
  openWebUi: string;
  voiceWake: string;
  resetCss: string;
  quit: string;
}

interface TrayBinarySpec {
  command: string;
  args: string[];
}

interface ResolveTrayBinaryOptions {
  platform?: string;
  resources?: string;
  root?: string;
}

interface NativeTrayOptions {
  onClick?: () => void;
  onAction?: (id: string) => void;
  onExit?: (code: number) => void;
  platform?: string;
  resources?: string;
  root?: string;
  spawnProcess?: typeof spawn;
  binary?: TrayBinarySpec | null;
}

interface TrayMenu {
  op: 'menu';
  tooltip: string;
  webuiRunning: boolean;
  voiceWakeEnabled: boolean;
  labels: TrayLabels;
}

function buildTrayLabels(language = 'zh-CN'): TrayLabels {
  return {
    openGui: translate(language, 'tray.openGui'),
    openWebUi: translate(language, 'tray.openWebUi'),
    voiceWake: translate(language, 'tray.voiceWake'),
    resetCss: translate(language, 'tray.resetCss'),
    quit: translate(language, 'tray.quit'),
  };
}

function resolveTrayBinary({
  platform = process.platform,
  resources = process.env.CIBYP_PACKAGED_RESOURCES || '',
  root = DEFAULT_ROOT,
}: ResolveTrayBinaryOptions = {}): TrayBinarySpec | null {
  if (platform === 'win32') {
    const command = resources
      ? path.join(resources, 'gui-v3', 'cibyp-gui.exe')
      : path.join(root, 'native/gui-v3/target/release/cibyp-gui.exe');
    if (!fs.existsSync(command)) return null;
    return { command, args: ['--tray'] };
  }
  if (platform === 'darwin') {
    const command = resources
      ? path.join(resources, 'native-tray', 'cibyp-tray')
      : path.join(root, 'native/macos-tray/cibyp-tray');
    if (!fs.existsSync(command)) return null;
    const base = resources ? path.join(resources, 'app.asar.unpacked') : root;
    const templateIcon = path.join(base, 'assets/icons/icons/trayHeartTemplate.png');
    const fallbackIcon = path.join(base, 'assets/icons/icon.png');
    const iconPath = fs.existsSync(templateIcon)
      ? templateIcon
      : fs.existsSync(fallbackIcon)
        ? fallbackIcon
        : '';
    return { command, args: iconPath ? ['--icon', iconPath] : [] };
  }
  return null;
}

function createNativeTray({
  onClick,
  onAction,
  onExit,
  platform = process.platform,
  resources = process.env.CIBYP_PACKAGED_RESOURCES || '',
  root = DEFAULT_ROOT,
  spawnProcess = spawn,
  binary = undefined,
}: NativeTrayOptions = {}) {
  const spec = binary === undefined ? resolveTrayBinary({ platform, resources, root }) : binary;
  if (!spec || !spec.command) return null;

  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;

  const child = spawnProcess(spec.command, spec.args || [], {
    stdio: ['pipe', 'pipe', 'ignore'],
    windowsHide: true,
    env,
  });

  let closed = false;
  let ready = false;
  let lastMenu: TrayMenu | null = null;

  const send = (payload: unknown): boolean => {
    if (closed || !child.stdin || child.stdin.destroyed) return false;
    try {
      child.stdin.write(JSON.stringify(payload) + '\n');
      return true;
    } catch {
      return false;
    }
  };

  if (child.stdout) {
    const rl = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
    rl.on('line', (line: string) => {
      let msg: unknown;
      try {
        msg = JSON.parse(line);
      } catch {
        return;
      }
      if (!msg || typeof msg !== 'object') return;
      const message = msg as { event?: unknown; id?: unknown };
      if (message.event === 'ready') {
        ready = true;
        if (lastMenu) send(lastMenu);
      } else if (message.event === 'click') {
        onClick?.();
      } else if (message.event === 'action' && typeof message.id === 'string') {
        onAction?.(message.id);
      }
    });
  }

  child.once('error', () => {
    closed = true;
    onExit?.(1);
  });
  child.once('exit', (code) => {
    closed = true;
    onExit?.(code ?? 0);
  });

  return {
    pid: child.pid,
    updateMenu({
      language = 'zh',
      webuiRunning = false,
      voiceWakeEnabled = false,
      tooltip = 'Could I Be Your Partner',
    }: {
      language?: string;
      webuiRunning?: boolean;
      voiceWakeEnabled?: boolean;
      tooltip?: string;
    } = {}) {
      lastMenu = {
        op: 'menu',
        tooltip,
        webuiRunning: !!webuiRunning,
        voiceWakeEnabled: !!voiceWakeEnabled,
        labels: buildTrayLabels(language),
      };
      if (ready || !closed) return send(lastMenu);
      return false;
    },
    notify(title: unknown, body: unknown) {
      return send({ op: 'notify', title: String(title || ''), body: String(body || '') });
    },
    isRunning() {
      return !closed && child.exitCode === null;
    },
    destroy() {
      if (closed) return;
      send({ op: 'quit' });
      closed = true;
      try {
        child.stdin?.end();
      } catch {
        /* ignore */
      }
      const timer = setTimeout(() => {
        if (child.exitCode === null) {
          try {
            child.kill();
          } catch {
            /* ignore */
          }
        }
      }, 800);
      timer.unref?.();
    },
  };
}

export { buildTrayLabels, resolveTrayBinary, createNativeTray };
