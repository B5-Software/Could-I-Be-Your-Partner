/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
declare const __CIBYP_RUST__: boolean | undefined;
const { BackendClient } =
  require('../shared/backend-client') as typeof import('../shared/backend-client');

interface SocketLike {
  readyState: number;
  bufferedAmount: number;
  send(data: string): void;
  close(): void;
}
interface ClientEvent {
  type?: string;
  id: string;
  result: unknown;
  error?: string | null;
  connected: boolean;
  snapshot: unknown;
  channel: string;
  payload: unknown;
  [key: string]: unknown;
}
interface Snapshot {
  platform?: string;
  [key: string]: unknown;
}
interface ClientLike {
  socket?: SocketLike;
  request(method: string, ...args: unknown[]): Promise<unknown>;
  connect(options?: { metadataOnly?: boolean }): Promise<Snapshot>;
  onEvent(listener: (event: ClientEvent) => void): (() => void) | undefined;
  close(): void;
}
interface VoiceControl {
  resolve: (value: unknown) => void;
  reject: (reason: unknown) => void;
  timer: ReturnType<typeof setTimeout>;
}
interface VoiceSettings {
  language?: string;
  voice?: { ttsVolume?: number; [key: string]: unknown };
  [key: string]: unknown;
}
interface RecognitionSession {
  recognition: SpeechRecognitionLike;
  sessionId: unknown;
  text: string;
  canceled: boolean;
}
interface SpeechRecognitionLike {
  lang: string;
  interimResults: boolean;
  onresult: ((event: { results: Iterable<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  abort(): void;
  stop(): void;
}
type SpeechRecognitionConstructor = new () => SpeechRecognitionLike;
interface CibypWindow extends Window {
  SpeechRecognition?: SpeechRecognitionConstructor;
  webkitSpeechRecognition?: SpeechRecognitionConstructor;
  cibypBackend: unknown;
  cibypPlatform?: string;
}
interface FileFilter {
  extensions?: string[];
  [key: string]: unknown;
}
interface ChooseFilesOptions {
  multiple?: boolean;
  filters?: FileFilter[];
  [key: string]: unknown;
}
interface ChooseFilesResult {
  ok: boolean;
  canceled?: boolean;
  error?: string;
  paths: unknown[];
  files?: Array<Record<string, unknown>>;
  [key: string]: unknown;
}
interface StartRecognitionOptions {
  sessionId?: unknown;
  [key: string]: unknown;
}
interface SpeakData {
  text?: unknown;
  lang?: string;
  speed?: unknown;
  reqId?: unknown;
  [key: string]: unknown;
}
interface AvatarResult {
  ok: boolean;
  path?: string;
  dataUrl?: string;
  error?: string;
  [key: string]: unknown;
}
interface VoiceStatus {
  capabilities: {
    stt?: { ready?: unknown; [key: string]: unknown };
    [key: string]: unknown;
  };
  [key: string]: unknown;
}
interface VoiceAudioValue {
  sessionId?: unknown;
  samples?: unknown;
  [key: string]: unknown;
}
type Listener = (event: unknown, payload: unknown) => unknown;
interface IpcRendererFacade {
  isRust: boolean | undefined;
  invoke(channel: string, ...args: unknown[]): Promise<unknown>;
  send(channel: string, ...args: unknown[]): void;
  invokeSend(channel: string, args: unknown[]): Promise<unknown>;
  on(channel: string, listener: Listener): void;
  removeListener(channel: string, listener: Listener): void;
}

const rust = typeof __CIBYP_RUST__ !== 'undefined' && __CIBYP_RUST__;
const client = (
  rust
    ? require('../gui-v3/webview-client').createClient()
    : new BackendClient({
        url: window.location.origin,
        onError: (error) => console.error('[backend]', error),
      })
) as ClientLike;
const listeners = new Map<string, Set<Listener>>();
const voiceControls = new Map<string, VoiceControl>();
function finishVoiceControl(id: string, result: unknown, error: string | null | undefined) {
  const pending = voiceControls.get(id);
  if (!pending) return;
  clearTimeout(pending.timer);
  voiceControls.delete(id);
  if (error) pending.reject(new Error(error));
  else pending.resolve(result);
}
function sendVoiceControl(channel: string, sessionId: unknown) {
  const socket = client.socket;
  if (!socket || socket.readyState !== 1)
    return Promise.reject(new Error('Audio connection is unavailable'));
  const id = window.crypto.randomUUID();
  return new Promise<unknown>((resolve, reject) => {
    const timer = setTimeout(() => finishVoiceControl(id, null, 'Audio control timed out'), 30000);
    voiceControls.set(id, { resolve, reject, timer });
    try {
      socket.send(
        JSON.stringify({
          type: 'voice-control',
          id,
          sessionId,
          action: channel.endsWith('cancel') ? 'cancel' : 'stop',
        }),
      );
    } catch (error) {
      finishVoiceControl(id, null, (error as Error).message);
    }
  });
}
const publish = (channel: string, payload?: unknown): void => {
  for (const listener of listeners.get(channel) || []) listener({}, payload);
};
const { createBrowserSurfaces } =
  require('./browser-surfaces') as typeof import('./browser-surfaces');
const { createBrowserWorkspace } =
  require('./browser-workspace') as typeof import('./browser-workspace');
const surfaces = createBrowserSurfaces(publish);
const openWorkspace = createBrowserWorkspace((...args) => client.request(...args));
async function upload(name: string, bytes: ArrayBuffer) {
  if (bytes.byteLength > 100 * 1024 * 1024) throw new Error('Attachment exceeds 100 MiB');
  const response = await fetch('/api/upload?' + new URLSearchParams({ name }), {
    method: 'POST',
    redirect: 'error',
    headers: { 'Content-Type': 'application/octet-stream', 'X-CIBYP-Client': '1' },
    body: bytes,
  });
  const result = await response.json();
  if (!response.ok || !result.ok) throw new Error(result.error || 'Upload failed');
  return result;
}
function chooseFiles(options: ChooseFilesOptions = {}): Promise<ChooseFilesResult> {
  return new Promise<ChooseFilesResult>((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.multiple = !!options.multiple;
    if (options.filters?.length)
      input.accept = options.filters
        .flatMap((filter) => filter.extensions || [])
        .filter((ext) => ext !== '*')
        .map((ext) => '.' + ext)
        .join(',');
    input.oncancel = () => resolve({ ok: false, canceled: true, paths: [] });
    input.onchange = async () => {
      try {
        const files: Array<Record<string, unknown>> = [];
        for (const file of input.files || [])
          files.push({
            ...(await upload(file.name, await file.arrayBuffer())),
            name: file.name,
            size: file.size,
          });
        resolve({ ok: true, files, paths: files.map((file) => file.path) });
      } catch (error) {
        resolve({ ok: false, error: (error as Error).message, paths: [] });
      }
    };
    input.click();
  });
}
let voiceSettings: VoiceSettings | undefined;
let recognitionSession: RecognitionSession | null | undefined;
async function startRecognition(options: StartRecognitionOptions = {}) {
  const browserWindow = window as unknown as CibypWindow;
  const Recognition = browserWindow.SpeechRecognition || browserWindow.webkitSpeechRecognition;
  if (!Recognition)
    return {
      ok: false,
      error: 'Download the STT model on the backend or use a browser with speech recognition',
    };
  if (!window.isSecureContext)
    return { ok: false, error: 'Microphone access requires HTTPS or localhost' };
  recognitionSession?.recognition.abort();
  const recognition = new Recognition();
  voiceSettings = (await client.request('getSettings')) as VoiceSettings;
  recognition.lang = voiceSettings.language || window.navigator.language;
  recognition.interimResults = true;
  const state: RecognitionSession = {
    recognition,
    sessionId: options.sessionId,
    text: '',
    canceled: false,
  };
  recognitionSession = state;
  recognition.onresult = (event) => {
    state.text = [...event.results].map((result) => result[0].transcript).join('');
    publish('voice:stt-partial', { sessionId: state.sessionId, text: state.text });
  };
  recognition.onerror = (event) => {
    state.canceled = true;
    publish('voice:error', { sessionId: state.sessionId, error: event.error });
  };
  recognition.onend = () => {
    if (recognitionSession === state) recognitionSession = null;
    publish('voice:stt-final', {
      sessionId: state.sessionId,
      text: state.canceled ? '' : state.text,
      browserRecognition: true,
    });
  };
  recognition.start();
  return { ok: true, sessionId: state.sessionId, browserRecognition: true };
}
async function speak(data: SpeakData) {
  if (!window.speechSynthesis)
    return { ok: false, error: 'Speech synthesis is unavailable in this browser' };
  voiceSettings = (await client.request('getSettings')) as VoiceSettings;
  const utterance = new window.SpeechSynthesisUtterance(String(data.text || ''));
  utterance.lang =
    data.lang === 'auto'
      ? voiceSettings.language || window.navigator.language
      : data.lang || window.navigator.language;
  utterance.rate = Math.max(0.5, Math.min(2, Number(data.speed) || 1));
  utterance.volume = Math.max(0, Math.min(1, voiceSettings.voice?.ttsVolume ?? 1));
  utterance.onend = () => publish('voice:tts-done', { reqId: data.reqId });
  utterance.onerror = (event) =>
    publish('voice:tts-error', { reqId: data.reqId, error: event.error });
  window.speechSynthesis.speak(utterance);
  return { ok: true, reqId: data.reqId };
}
function chooseAvatar(): Promise<AvatarResult> {
  return new Promise<AvatarResult>((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/png,image/jpeg,image/gif,image/webp';
    input.oncancel = () => resolve({ ok: false });
    input.onchange = async () => {
      const file = input.files?.[0];
      if (!file) return resolve({ ok: false });
      try {
        if (file.size > 10 * 1024 * 1024) throw new Error('Avatar exceeds 10 MiB');
        const bitmap = await window.createImageBitmap(file);
        const canvas = document.createElement('canvas');
        const scale = Math.min(1, 512 / Math.max(bitmap.width, bitmap.height));
        canvas.width = Math.max(1, Math.round(bitmap.width * scale));
        canvas.height = Math.max(1, Math.round(bitmap.height * scale));
        canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
        bitmap.close();
        resolve({ ok: true, path: '', dataUrl: canvas.toDataURL('image/png') });
      } catch (error) {
        resolve({ ok: false, error: (error as Error).message });
      }
    };
    input.click();
  });
}
const { createClientFilePicker } =
  require('../shared/client-file-picker') as typeof import('../shared/client-file-picker');
const picker = createClientFilePicker(
  (channel: string, ...args: unknown[]) => client.request('ipc:invoke', channel, ...args),
  (channel: string, payload: unknown) => {
    for (const listener of listeners.get(channel) || []) listener({}, payload);
  },
);
const editorPicker = {
  async invoke(channel: string, ...args: unknown[]): Promise<unknown> {
    if (rust && channel.startsWith('dialog:') && (await client.request('desktop:useHostPicker')))
      return client.request('ipc:invoke', channel, ...args);
    return picker.invoke(channel, ...args);
  },
};
const { createBrowserEditorFiles } =
  require('./browser-editor-files') as typeof import('./browser-editor-files');
const editorFiles = createBrowserEditorFiles((...args) => client.request(...args), editorPicker);
const UPLOAD_CHUNK_BYTES = 4 * 1024 * 1024;
const MAX_UPLOAD_BYTES = 100 * 1024 * 1024;
async function uploadRustFile(name: unknown, data: unknown) {
  let bytes: Uint8Array;
  if (data instanceof ArrayBuffer) bytes = new Uint8Array(data);
  else if (ArrayBuffer.isView(data))
    bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  else return client.request('ipc:invoke', 'fs:saveUploadedFile', name, data);
  if (bytes.byteLength > MAX_UPLOAD_BYTES) throw new Error('Attachment exceeds 100 MiB');
  if (bytes.byteLength <= UPLOAD_CHUNK_BYTES)
    return client.request('ipc:invoke', 'fs:saveUploadedFile', name, bytes);
  const { uploadId } = (await client.request('desktop:upload-start', name, bytes.byteLength)) as {
    uploadId: string;
  };
  try {
    let index = 0;
    for (let offset = 0; offset < bytes.byteLength; offset += UPLOAD_CHUNK_BYTES) {
      const slice = bytes.subarray(offset, Math.min(offset + UPLOAD_CHUNK_BYTES, bytes.byteLength));
      await client.request('desktop:upload-chunk', uploadId, index++, slice);
    }
    return await client.request('desktop:upload-finish', uploadId);
  } catch (error) {
    await client.request('desktop:upload-abort', uploadId).catch(() => {});
    throw error;
  }
}
const detachClientEvents = client.onEvent((event) => {
  if (event.type === 'voice-control-result')
    finishVoiceControl(event.id, event.result, event.error);
  if (event.type === 'connection' && !event.connected)
    for (const id of voiceControls.keys())
      finishVoiceControl(id, null, 'Audio connection interrupted');
  if (event.type === 'snapshot')
    for (const listener of listeners.get('backend:reconnected') || []) listener({}, event.snapshot);
  if (event.type === 'connection')
    for (const listener of listeners.get('backend:connection') || []) listener({}, event);
  if (!rust && event.type === 'authentication-required') window.location.replace('/login');
  for (const listener of listeners.get(event.channel) || []) listener({}, event.payload);
});
const ready = client.connect({ metadataOnly: true }).then((snapshot) => {
  if (!rust) (window as unknown as CibypWindow).cibypBackend = client;
  (window as unknown as CibypWindow).cibypPlatform = snapshot.platform;
  return snapshot.platform;
});
window.addEventListener('pagehide', () => {
  recognitionSession?.recognition.abort();
  picker.close();
  detachClientEvents?.();
  for (const pending of voiceControls.values()) clearTimeout(pending.timer);
  voiceControls.clear();
  listeners.clear();
  client.close();
  window.speechSynthesis?.cancel();
});
window.addEventListener('pageshow', (event) => {
  if (event.persisted) window.location.reload();
});
ready.catch((error: { message: string }) => {
  if (!rust && /Authentication|401/.test(error.message)) window.location.replace('/login');
});
const ipcRenderer: IpcRendererFacade = {
  isRust: rust,
  async invoke(channel: string, ...args: unknown[]): Promise<unknown> {
    await ready;
    if (rust) {
      if (channel === 'backend:request') return client.request(...(args as [string, ...unknown[]]));
      if (channel === 'dialog:confirm') return window.confirm(String(args[0] || ''));
      if (channel === 'fs:saveUploadedFile') return uploadRustFile(args[0], args[1]);
      if (
        surfaces.handles(channel) ||
        channel === 'vm:openDesktop' ||
        channel === 'voice:bar:open' ||
        channel === 'voice:bar:close'
      )
        return client.request('desktop:surface', channel, ...args);
      if (editorFiles.handles(channel)) return editorFiles.invoke(channel, ...args);
      if (picker.handles(channel)) {
        if (channel.startsWith('dialog:') && (await client.request('desktop:useHostPicker')))
          return client.request('ipc:invoke', channel, ...args);
        return picker.invoke(channel, ...args);
      }
      if (/^(sanguosha|flyingflower|undercover|idiom|guesscharacter):getConfig$/.test(channel)) {
        const params = new URLSearchParams(location.search);
        return {
          aiCount: Number(params.get('aiCount')) || 3,
          category: params.get('category') || 'mixed',
        };
      }
      if (channel === 'avatar:pickAndEncode') return chooseAvatar();
      return client.request('ipc:invoke', channel, ...args);
    }
    if (channel === 'avatar:pickAndEncode') return chooseAvatar();
    if (channel === 'dialog:pickLocalFiles') return chooseFiles(args[0] as ChooseFilesOptions);
    if (channel === 'workspace:openInExplorer' || channel === 'shell:openFileExplorer')
      return openWorkspace(args[0]);
    if (channel === 'fs:saveUploadedFile') return upload(args[0] as string, args[1] as ArrayBuffer);
    if (channel === 'dialog:confirm') return window.confirm(String(args[0] || ''));
    if (channel === 'voice:tts:speak') return speak(args[0] as SpeakData);
    if (channel === 'voice:tts:stop') {
      window.speechSynthesis?.cancel();
      return { ok: true };
    }
    if (channel === 'voice:getStatus') {
      const status = (await client.request('ipc:invoke', channel)) as VoiceStatus;
      const browserWindow = window as unknown as CibypWindow;
      return {
        ...status,
        supported: true,
        browser: true,
        capabilities: {
          ...status.capabilities,
          stt: {
            ready: !!(
              window.isSecureContext &&
              (status.capabilities?.stt?.ready ||
                browserWindow.SpeechRecognition ||
                browserWindow.webkitSpeechRecognition)
            ),
          },
          tts: { ready: !!window.speechSynthesis },
          wake: { ready: false },
        },
      };
    }
    if (channel === 'voice:stt:start') {
      const result = (await client.request('ipc:invoke', channel, ...args)) as
        { ok?: unknown } | null | undefined;
      return result?.ok ? result : startRecognition(args[0] as StartRecognitionOptions);
    }
    if (
      (channel === 'voice:stt:stop' || channel === 'voice:stt:cancel') &&
      recognitionSession?.sessionId === args[0]
    ) {
      recognitionSession!.canceled = channel.endsWith('cancel');
      recognitionSession!.recognition[recognitionSession!.canceled ? 'abort' : 'stop']();
      return { ok: true };
    }
    if (channel === 'voice:stt:stop' || channel === 'voice:stt:cancel')
      return sendVoiceControl(channel, args[0]);
    if (/^(sanguosha|flyingflower|undercover|idiom|guesscharacter):getConfig$/.test(channel))
      return {
        aiCount: Number(new URLSearchParams(window.location.search).get('aiCount')) || 3,
        category: new URLSearchParams(window.location.search).get('category') || 'mixed',
      };
    if (surfaces.handles(channel)) return surfaces.invoke(channel, args[0]);
    if (editorFiles.handles(channel)) return editorFiles.invoke(channel, ...args);
    if (picker.handles(channel)) return picker.invoke(channel, ...args);
    if (channel === 'backend:request') return client.request(...(args as [string, ...unknown[]]));
    if (channel === 'codeoss:open')
      return client.request('ipc:invoke', 'codeoss:open-web', ...args);
    if (channel === 'codeoss:layout') return null;
    if (channel === 'backend:remote-status') return { connected: false, url: '' };
    if (channel === 'window:isMaximized') return false;
    return client.request('ipc:invoke', channel, ...args);
  },
  send(channel: string, ...args: unknown[]) {
    if (!rust && channel === 'voice:audio') {
      const value = args[0] as VoiceAudioValue,
        socket = client.socket;
      if (!socket || socket.readyState !== 1 || socket.bufferedAmount > 1024 * 1024) {
        publish('voice:error', {
          sessionId: value.sessionId,
          error: 'Audio connection interrupted; reconnect and try again',
        });
        return;
      }
      socket.send(
        JSON.stringify(
          { type: 'voice-audio', sessionId: value.sessionId, samples: value.samples },
          (require('../shared/wire-values') as typeof import('../shared/wire-values')).replacer,
        ),
      );
      return;
    }
    this.invokeSend(channel, args).catch((error: unknown) => console.error('[backend]', error));
  },
  async invokeSend(channel: string, args: unknown[]) {
    await ready;
    return client.request('ipc:send', channel, ...args);
  },
  on(channel: string, listener: Listener) {
    if (!listeners.has(channel)) listeners.set(channel, new Set());
    listeners.get(channel)!.add(listener);
  },
  removeListener(channel: string, listener: Listener) {
    listeners.get(channel)?.delete(listener);
  },
};
const contextBridge = {
  exposeInMainWorld(name: string, value: unknown) {
    (window as unknown as Record<string, unknown>)[name] = value;
  },
};
export = { ipcRenderer, contextBridge };
