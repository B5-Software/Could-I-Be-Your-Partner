/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
// Reuse the GUI modal and its keyboard/focus behavior in every remote frontend.
// Modal lifetime and responses belong to the requesting client, never a GUI window.
type Publish = (channel: string, payload: unknown) => void;
type RequestFn = (channel: string, ...args: unknown[]) => Promise<unknown>;
interface PendingItem {
  resolve: (value: unknown) => void;
  config: Record<string, unknown>;
}
interface FilePickerRequestResult {
  ok?: boolean;
  path?: string;
  [key: string]: unknown;
}
function createClientFilePicker(request: RequestFn, publish: Publish) {
  const pending = new Map<string, PendingItem>();
  let queue: Promise<unknown> = Promise.resolve();
  let closed = false;
  function finish(id: string, value?: unknown): void {
    const item = pending.get(id);
    if (!item) return;
    pending.delete(id);
    publish('vmFileDialog:close', { id });
    item.resolve(value || { ok: false, canceled: true, paths: [] });
  }
  return {
    handles: (channel: string): boolean =>
      [
        'dialog:openFile',
        'dialog:saveFile',
        'vmFileDialog:config',
        'vmFileDialog:browse',
        'vmFileDialog:mkdir',
        'vmFileDialog:choose',
        'vmFileDialog:cancel',
      ].includes(channel),
    async invoke(channel: string, ...args: unknown[]): Promise<unknown> {
      if (channel.startsWith('dialog:')) {
        const operation = queue.then(async () => {
          if (closed) return { ok: false, canceled: true, paths: [] };
          const config = (await request(
            'filePicker:prepare',
            channel === 'dialog:saveFile',
            args[0],
          )) as Record<string, unknown>;
          if (closed) return { ok: false, canceled: true, paths: [] };
          const id = globalThis.crypto.randomUUID();
          return new Promise((resolve) => {
            pending.set(id, { resolve, config });
            publish('vmFileDialog:open', { id, config });
          });
        });
        queue = operation.catch(() => {});
        return operation;
      }
      const [id, raw, overwrite] = args as [string, unknown, unknown];
      const item = pending.get(id);
      if (!item) throw new Error('File picker is closed');
      if (channel === 'vmFileDialog:config') return item.config;
      if (channel === 'vmFileDialog:browse')
        return request('filePicker:browse', raw, item.config.hostDirectory);
      if (channel === 'vmFileDialog:mkdir') return request('filePicker:mkdir', raw);
      if (channel === 'vmFileDialog:cancel') {
        finish(id);
        return { ok: true };
      }
      const result = (await request(
        'filePicker:validate',
        raw,
        item.config,
        overwrite,
      )) as FilePickerRequestResult;
      if (result.ok)
        finish(
          id,
          item.config.save ? { ok: true, path: result.path } : { ok: true, paths: [result.path] },
        );
      return result;
    },
    close(): void {
      closed = true;
      for (const id of pending.keys()) finish(id);
    },
  };
}
export { createClientFilePicker };
