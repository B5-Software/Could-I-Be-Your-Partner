/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
const { t: __i18nT } = require('../shared/i18n.cjs');
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const readline = require('node:readline');
const wire = require('../shared/wire-values');
const { localOwner, remoteClient } = require('./owner.cjs');
const { createCodeWorkspace } = require('./code-workspace.cjs');
const { surfaceRequest, childCanCall, names } = require('./surfaces.cjs');

const MAX_UPLOAD_BYTES = 100 * 1024 * 1024;
const MAX_UPLOAD_CHUNK_BYTES = 8 * 1024 * 1024;
const MAX_CONCURRENT_UPLOADS = 4;

async function saveUpload(owner: any, name: string, bytes: any) {
  if (bytes.byteLength > MAX_UPLOAD_BYTES) throw Error('Attachment exceeds 100 MiB');
  if (owner.backend) return owner.call('ipc:invoke', 'fs:saveUploadedFile', name, bytes);
  const { url, token } = owner.client;
  const response = await fetch(url + '/api/upload?' + new URLSearchParams({ name }), {
    method: 'POST',
    redirect: 'error',
    headers: {
      Authorization: 'Bearer ' + token,
      'Content-Type': 'application/octet-stream',
      'X-CIBYP-Client': '1',
    },
    body: bytes,
  });
  const result = await response.json();
  if (!response.ok || !result.ok) throw Error(result.error || 'Upload failed');
  return result;
}

async function pickFiles(
  owner: any,
  native: (op: string, payload?: any) => Promise<any>,
  options: Record<string, any> = {},
) {
  const { canceled, filePaths } = await native('open', {
    ...options,
    directory: false,
    properties: ['openFile', ...(options.multiple ? ['multiSelections'] : [])],
  });
  if (canceled) return { ok: false, canceled: true, paths: [] };
  const files: any[] = [];
  for (const file of filePaths) {
    const stat = await fs.stat(file);
    if (!stat.isFile() || stat.size > MAX_UPLOAD_BYTES) throw Error('Attachment exceeds 100 MiB');
    const name = path.basename(file);
    const result = await saveUpload(owner, name, await fs.readFile(file));
    if (!result?.ok) throw Error(result.error || 'File import failed');
    files.push({ ...result, name, size: stat.size });
  }
  return { ok: true, files, paths: files.map((item) => item.path) };
}

function sanitizeLoadedPayload(value: any) {
  const title = typeof value?.title === 'string' ? value.title.slice(0, 256) : '';
  const errors = Array.isArray(value?.errors)
    ? value.errors.slice(0, 12).map((item: any) => String(item).slice(0, 450))
    : [];
  return { title, errors };
}

function toBytes(data: any): Buffer {
  if (data instanceof ArrayBuffer) return Buffer.from(data);
  if (ArrayBuffer.isView(data)) return Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  throw Error('Invalid upload chunk');
}

function themeQueryFrom(themeResult: any) {
  const theme = themeResult?.theme || {};
  const dark =
    theme.mode === 'dark' || (theme.mode !== 'light' && themeResult?.shouldUseDarkColors !== false);
  const accent = /^#[0-9a-f]{6}$/i.test(theme.accentColor || '')
    ? theme.accentColor.slice(1)
    : '4f8cff';
  const bg = /^#[0-9a-f]{6}$/i.test(theme.backgroundColor || '')
    ? theme.backgroundColor.slice(1)
    : dark
      ? '17181d'
      : 'f5f7fa';
  return String(new URLSearchParams({ dark: dark ? '1' : '0', accent, bg }));
}

async function createDesktop(
  native: (op: string, payload?: any) => Promise<any>,
  send: (value: Record<string, any>, prefix?: string) => void,
  options: Record<string, any> = {},
) {
  let remote: any,
    closed = false;
  const uploads = new Map<string, any>();
  const code = createCodeWorkspace();
  const publish = (channel: string, payload: any) => {
    if (closed) return;
    send({ channel, payload });
    if (
      /^(?:theme|settings|skills|automation|vm-files|vm|voice|voicebar|voice-capture):/.test(
        channel,
      )
    )
      send({ channel, payload }, '@*|');
  };
  const owner: any =
    options.owner ||
    (await localOwner((channel: string, payload: any) => {
      if (!remote) publish(channel, payload);
    }, native));
  const settings = await owner.call('getSettings');
  const prefs = {
    pid: owner.pid,
    trayEnabled: settings.trayEnabled === true,
    closeToTray: settings.closeToTray || 'ask',
  };
  const status = () => ({ connected: !!remote, url: remote?.client.url || '' });
  const useHostPicker = async () =>
    !remote && (await owner.call('ipc:invoke', 'runtime:getLocation'))?.location !== 'vm';

  async function onHostEvent(event: any) {
    if (closed || !event || typeof event !== 'object') return;
    if (event.surfaceClosed === 'voice-bar') {
      await owner.call('ipc:invoke', 'voice:bar:close').catch(() => {});
    } else if (event.surfaceClosed === 'vm-file-manager') {
      await owner.call('ipc:invoke', 'vm-files:cancel').catch(() => {});
    }
  }

  async function request(page: string, method: string, ...args: any[]) {
    if (closed || typeof method !== 'string' || method === 'backend:shutdown')
      throw Error('Unknown request');
    if (page && !childCanCall(page, method, args)) throw Error('Unknown child capability');
    if (method === 'desktop:surface') {
      const req = surfaceRequest(page, ...args);
      if (req.page === 'vm-desktop' && req.command === 'open' && !req.query) {
        const theme = await owner.call('ipc:invoke', 'theme:get').catch(() => null);
        req.query = themeQueryFrom(theme);
      }
      return native('surface', req);
    }
    if (method === 'desktop:loaded' && page) {
      return native('surface', {
        page,
        command: 'loaded',
        ...sanitizeLoadedPayload(args[0]),
      });
    }
    if (method === 'desktop:connect')
      return { platform: process.platform, ...prefs, shared: !!owner.client };
    if (method === 'desktop:useHostPicker') return useHostPicker();

    const target = remote || owner;
    if (!page && method === 'desktop:upload-start') {
      const [name, totalBytes] = args;
      if (uploads.size >= MAX_CONCURRENT_UPLOADS) throw Error('Too many concurrent uploads');
      if (typeof name !== 'string' || !name || !Number.isSafeInteger(totalBytes) || totalBytes < 0)
        throw Error('Invalid upload metadata');
      if (totalBytes > MAX_UPLOAD_BYTES) throw Error('Attachment exceeds 100 MiB');
      const uploadId = crypto.randomUUID();
      uploads.set(uploadId, { name, totalBytes, received: 0, nextIndex: 0, chunks: [], target });
      return { uploadId };
    }
    if (!page && method === 'desktop:upload-chunk') {
      const [uploadId, index, data] = args;
      const entry = uploads.get(uploadId);
      if (!entry) throw Error('Upload not found');
      if (index !== entry.nextIndex) throw Error('Out-of-order upload chunk');
      const bytes = toBytes(data);
      if (bytes.byteLength > MAX_UPLOAD_CHUNK_BYTES) throw Error('Upload chunk too large');
      if (
        entry.received + bytes.byteLength > entry.totalBytes ||
        entry.received + bytes.byteLength > MAX_UPLOAD_BYTES
      ) {
        uploads.delete(uploadId);
        throw Error('Attachment exceeds 100 MiB');
      }
      entry.chunks.push(bytes);
      entry.received += bytes.byteLength;
      entry.nextIndex++;
      return { ok: true, received: entry.received };
    }
    if (!page && method === 'desktop:upload-finish') {
      const [uploadId] = args;
      const entry = uploads.get(uploadId);
      if (!entry) throw Error('Upload not found');
      uploads.delete(uploadId);
      if (entry.received !== entry.totalBytes) throw Error('Incomplete upload');
      const assembled = Buffer.concat(entry.chunks, entry.received);
      return saveUpload(entry.target, entry.name, assembled);
    }
    if (!page && method === 'desktop:upload-abort') {
      uploads.delete(args[0]);
      return { ok: true };
    }

    if (method === 'ipc:invoke' || method === 'ipc:send') {
      const [channel, ...values] = args;
      switch (channel) {
        case 'voice:bar:command':
        case 'voice:bar:show-main':
          await native('tray:show-window', prefs);
          publish('voice:bar:fill', {
            text: values[0]?.text || '',
            autoSend: channel === 'voice:bar:command' && values[0]?.autoSend !== false,
          });
          return null;
        case 'notifications:send': {
          const opts = values[0];
          if (!opts || !opts.title) return { ok: false, error: 'missing title' };
          if (!remote) {
            await owner.call('ipc:invoke', 'notifications:send', opts).catch(() => {});
          }
          return native('notify', opts);
        }
        case 'backend:remote-status':
          return status();
        case 'backend:remote-connect':
          try {
            const next = await remoteClient(values[0], publish);
            code.reset();
            remote?.close();
            remote = next;
            await owner.desktop.request('window:toolHost', 'ready');
            return { ok: true, ...status(), pid: next.pid };
          } catch (error) {
            return { ok: false, error: (error as Error).message };
          }
        case 'backend:remote-disconnect':
          code.reset();
          remote?.close();
          remote = null;
          return { ok: true };
        case 'window:toolHost':
          if (remote) return null;
          return owner.desktop.request(channel, ...values);
        case 'window:avatarGenerate':
        case 'window:avatarPresets':
          if (remote) throw Error(__i18nT('v3.ui.dbacf6c4'));
          return owner.desktop.request(channel, ...values);
        case 'codeoss:open':
          return code.open(target, ...values);
        case 'codeoss:layout':
          return null;
        case 'tray:set-enabled':
        case 'tray:set-close-to-tray':
        case 'tray:respond-close-decision': {
          const decision = values[0];
          const patch: Record<string, any> = {};
          if (channel === 'tray:set-enabled') patch.trayEnabled = !!decision;
          else if (
            ['always', 'never'].includes(decision) ||
            (channel === 'tray:set-close-to-tray' && ['ask', 'once'].includes(decision))
          )
            patch.closeToTray = decision;
          if (Object.keys(patch).length) {
            await owner.call('ipc:invoke', 'settings:set', patch);
            Object.assign(prefs, patch);
          }
          return {
            ...(await native(channel, { ...prefs, decision })),
            settings: await owner.call('getSettings'),
          };
        }
        case 'tray:hide-to-tray':
        case 'tray:show-window':
          return native(channel, prefs);
        case 'dialog:openFile':
        case 'dialog:saveFile': {
          if (!(await useHostPicker())) throw Error('Use the workspace picker');
          const save = channel === 'dialog:saveFile';
          const result = await native(save ? 'save' : 'open', values[0]);
          return {
            ok: !result.canceled,
            canceled: result.canceled,
            ...(save ? { path: result.filePath || '' } : { paths: result.filePaths || [] }),
          };
        }
        case 'dialog:pickLocalFiles':
          return pickFiles(target, native, values[0]);
        case 'fs:saveUploadedFile':
          return saveUpload(target, values[0], values[1]);
        case 'clipboard:read':
        case 'clipboard:write':
          if (await useHostPicker()) {
            if (channel === 'clipboard:read')
              return { ok: true, location: 'host', content: await native('clipboard-read') };
            await native('clipboard-write', values[0]);
            return { ok: true, location: 'host' };
          }
          break;
        case 'app:renderer-ready':
        case 'app:renderer-failed':
          return native(channel, { ...prefs, message: values[0] });
      }
    }
    return target.call(method, ...args);
  }
  return {
    request,
    onHostEvent,
    close() {
      if (closed) return;
      closed = true;
      uploads.clear();
      code.close();
      remote?.close();
      owner.close();
    },
  };
}

async function main() {
  const output = process.stdout.write.bind(process.stdout);
  // The runtime and its plugins may log to stdout; only protocol frames may
  // reach the renderer. Keep logs on stderr, including during cold startup.
  process.stdout.write = process.stderr.write.bind(process.stderr);
  const surfaceIndex = process.argv.indexOf('--surface');
  const pinnedSurface = surfaceIndex >= 0 ? process.argv[surfaceIndex + 1] || '' : '';
  if (surfaceIndex >= 0 && !names.has(pinnedSurface)) {
    throw Error('Invalid --surface argument');
  }
  let closed = false,
    nextNative = 0;
  const pending = new Map<
    number,
    { resolve: (value: any) => void; reject: (reason?: any) => void }
  >();
  const send = (value: Record<string, any>, prefix = '') => {
    if (!closed) output(prefix + JSON.stringify(value, wire.replacer) + '\n');
  };
  function native(op: string, payload?: any): Promise<any> {
    if (closed) return Promise.reject(Error('Window closed'));
    return new Promise<any>((resolve, reject) => {
      const nativeId = ++nextNative;
      pending.set(nativeId, { resolve, reject });
      send({ nativeId, op, payload }, '!');
    });
  }
  const started = createDesktop(native, send);
  started.catch((error: any) => {
    console.error(error);
    send({ type: 'closed', error: error.message });
    send({ op: 'app:renderer-failed', payload: { message: error.message } }, '!');
  });
  const input = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  input.on('line', async (line: string) => {
    let id: string | undefined;
    let page = '',
      prefix = '';
    try {
      if (line.startsWith('!')) {
        const hostFrame = JSON.parse(line.slice(1), wire.reviver);
        if (hostFrame.nativeId) {
          const item = pending.get(hostFrame.nativeId);
          pending.delete(hostFrame.nativeId);
          if (hostFrame.error) item?.reject(Error(hostFrame.error));
          else item?.resolve(hostFrame.result);
        } else {
          await (await started).onHostEvent(hostFrame);
        }
        return;
      }
      if (line.startsWith('@')) {
        const index = line.indexOf('|');
        if (index < 0) return;
        page = line.slice(1, index);
        if (!names.has(page)) return;
        if (pinnedSurface && page !== pinnedSurface) return;
        prefix = line.slice(0, index + 1);
        line = line.slice(index + 1);
      } else if (pinnedSurface) {
        return;
      }
      const frame = JSON.parse(line, wire.reviver);
      if (typeof frame.id !== 'string' || frame.id.length > 96 || !Array.isArray(frame.args))
        return;
      id = frame.id;
      const result = await (await started).request(page, frame.method, ...frame.args);
      send({ id, result }, prefix);
    } catch (error) {
      if (id) send({ id, error: (error as Error).message }, prefix);
      else console.error('Invalid desktop request:', (error as Error).message);
    }
  });
  input.on('close', async () => {
    closed = true;
    for (const item of pending.values()) item.reject(Error('Window closed'));
    pending.clear();
    try {
      (await started).close();
    } catch {
      process.exitCode = 1;
    }
  });
}
if (require.main === module)
  main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
module.exports = { createDesktop, saveUpload, sanitizeLoadedPayload };
