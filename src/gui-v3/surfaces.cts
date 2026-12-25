/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';

const pages: Readonly<Record<string, string>> = Object.freeze({
  ...require('../shared/browser-pages'),
  'vm-desktop': 'vm-desktop',
  'voice-bar': 'voice-bar',
  'voice-capture': 'voice-capture',
});
const names: ReadonlySet<string> = new Set(Object.values(pages));
const gamePages: ReadonlySet<string> = new Set([
  'sanguosha',
  'flyingflower',
  'undercover',
  'idiom',
  'guesscharacter',
]);

const EXACT_ALLOWLIST: Readonly<Record<string, ReadonlySet<string>>> = Object.freeze({
  'vm-desktop': new Set([
    'theme:get',
    'vm:graphicsStatus',
    'vm:graphicsStart',
    'vm:graphicsStop',
    'vm:graphicsChromium',
    'vm:openExternal',
  ]),
  'voice-bar': new Set([
    'settings:get',
    'theme:get',
    'voice:audio',
    'voice:stt:start',
    'voice:stt:stop',
    'voice:stt:cancel',
    'voice:tts:speak',
    'voice:tts:stop',
    'voice:bar:command',
    'voice:bar:show-main',
    'voice:bar:close',
    'voice:client-state',
  ]),
  'voice-capture': new Set(['theme:get', 'voice:audio', 'voice:client-state']),
  'vm-file-manager': new Set([
    'settings:get',
    'theme:get',
    'vm-files:initial',
    'vm-files:list',
    'vm-files:mkdir',
    'vm-files:transfer',
    'vm-files:cancel',
    'vm-files:window',
  ]),
  'skill-editor': new Set([
    'settings:get',
    'theme:get',
    'skills:list',
    'skills:create',
    'skills:update',
    'skills:delete',
    'skill-editor:getSkill',
    'code:runJS',
    'code:runNodeJS',
    'code:runShell',
    'code:runPython',
    'fs:readFile',
    'fs:writeFile',
    'fs:listDirectory',
    'dialog:openFile',
    'dialog:saveFile',
    'workspace:getBase',
  ]),
  'automation-editor': new Set([
    'settings:get',
    'theme:get',
    'automation:get',
    'automation:save',
    'automation:run',
    'automation:test',
    'automation:guide',
  ]),
  cipypcad: new Set([
    'settings:get',
    'theme:get',
    'workspace:getBase',
    'fs:readFile',
    'dialog:openFile',
    'dialog:saveFile',
  ]),
  pcbeda: new Set([
    'settings:get',
    'theme:get',
    'workspace:getBase',
    'fs:readFile',
    'dialog:openFile',
    'dialog:saveFile',
  ]),
});

const GAME_CHANNELS: ReadonlySet<string> = new Set([
  'settings:get',
  'theme:get',
  'decision:call',
  'decision:noul',
  'decision:choice',
  'llm:chat',
  'game:result',
  'game:trngGetSeed',
]);

function surfaceRequest(
  source: string | undefined,
  channel: string,
  value?: any,
  category?: string,
) {
  if (channel === 'surface:drag' || channel === 'surface:maximizeToggle') {
    if (!source || !names.has(source)) throw Error('Wrong window');
    const command = channel.slice('surface:'.length);
    if (command === 'maximizeToggle' && (source === 'voice-bar' || source === 'voice-capture'))
      throw Error('Window cannot maximize');
    return { page: source, command };
  }
  const [key, action] = String(channel).split(':');
  const type =
    channel === 'vm:openDesktop' || channel === 'vm:close'
      ? 'vm-desktop'
      : channel.startsWith('voice:bar:')
        ? 'voice-bar'
        : key;
  if (!Object.hasOwn(pages, type) || type === 'voice-capture') throw Error('Unknown window');
  const page = pages[type];
  const command =
    action === 'openDesktop'
      ? 'open'
      : action === 'bar'
        ? channel.split(':')[2]
        : action === 'window'
          ? value?.action
          : action;
  if (command === 'open') {
    if (source) throw Error('Only the main window can open a new surface');
    const query = new URLSearchParams();
    const initial = typeof value === 'number' ? { aiCount: value, category } : value || {};
    if (initial.id) query.set('id', String(initial.id).slice(0, 256));
    if (initial.readonly) query.set('readonly', '1');
    if (initial.aiCount) query.set('aiCount', String(initial.aiCount));
    if (initial.category) query.set('category', String(initial.category).slice(0, 128));
    return { page, command, query: String(query), initial };
  }
  if (source !== page && !(page === 'voice-bar' && !source)) throw Error('Wrong window');
  if (
    ![
      'close',
      'confirmClose',
      'minimize',
      'maximize',
      'maximizeToggle',
      'isMaximized',
      'toggleMaximize',
      'drag',
    ].includes(command)
  )
    throw Error('Unknown window operation');
  if (command === 'confirmClose' && value !== 'close' && value !== 'cancel')
    throw Error('Invalid close confirmation');
  return { page, command, value };
}

function childCanCall(page: string, method: string, args: any[]): boolean {
  if (!names.has(page)) return false;
  if (
    ['desktop:surface', 'desktop:connect', 'desktop:useHostPicker', 'desktop:loaded'].includes(
      method,
    )
  )
    return true;
  if (!['ipc:invoke', 'ipc:send'].includes(method)) return false;
  const channel = args[0];
  if (typeof channel !== 'string') return false;
  if (/^(?:window|tray|backend|app|codeoss|webControl):/.test(channel)) return false;
  if (page !== 'vm-desktop' && !page.startsWith('voice-') && channel.startsWith('vmFileDialog:'))
    return true;
  if (page === 'skill-editor' && channel.startsWith('filePicker:')) return true;
  if (page === 'cipypcad' && (channel.startsWith('cipypcad:') || channel.startsWith('filePicker:')))
    return true;
  if (page === 'pcbeda' && (channel.startsWith('pcbeda:') || channel.startsWith('filePicker:')))
    return true;
  if (gamePages.has(page)) {
    if (GAME_CHANNELS.has(channel)) return true;
    if (page === 'sanguosha' && channel === 'sanguosha:aiDecision') return true;
    if (page === 'guesscharacter' && channel === 'avatar-frames:get') return true;
    return false;
  }
  return !!EXACT_ALLOWLIST[page]?.has(channel);
}

module.exports = { pages, names, surfaceRequest, childCanCall };
