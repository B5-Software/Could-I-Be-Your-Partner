/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
interface BackendEvent {
  type?: string;
  channel?: string;
  payload?: unknown;
  snapshot?: unknown;
  [key: string]: unknown;
}

interface BackendClientLike {
  url: string;
  login(password: string, code?: string): Promise<Record<string, unknown>>;
  connect(options?: { metadataOnly?: boolean }): Promise<Record<string, unknown>>;
  close(): void;
  request<T = unknown>(method: string, ...args: unknown[]): Promise<T>;
  onEvent(listener: (event: BackendEvent) => void): unknown;
}

interface ClientFilePickerLike {
  handles(channel: string): boolean;
  invoke(channel: string, ...args: unknown[]): unknown;
  close(): void;
}

interface RemoteClientEntry {
  client: BackendClientLike;
  picker: ClientFilePickerLike;
}

interface RemoteSender {
  id: number | string;
  isDestroyed(): boolean;
  send(channel: string, ...args: unknown[]): void;
  once(event: 'destroyed', listener: () => void): unknown;
}

interface RemoteConnectOptions {
  url?: string;
  password?: string;
  code?: string;
}

interface RouteEvent {
  sender?: { id?: unknown } | null;
  [key: string]: unknown;
}

const { BackendClient } = require('../../shared/backend-client') as {
  BackendClient: new (options: {
    url: string;
    socketFactory: (address: string, token: string) => unknown;
  }) => BackendClientLike;
};

function createRemoteBackend() {
  const clients = new Map<unknown, RemoteClientEntry>();
  const localChannel = (channel: string): boolean =>
    /^(window:|tray:|app:renderer-(?:ready|failed)|app:startup-(?:retry|close)|backend:remote|codeoss:layout)/.test(
      channel,
    );
  return {
    has(sender: { id?: unknown } | null | undefined): boolean {
      return clients.has(sender?.id);
    },
    async connect(
      sender: RemoteSender,
      { url, password, code }: RemoteConnectOptions = {},
    ): Promise<{ ok: true; url: string; pid: unknown } | { ok: false; error: string | undefined }> {
      const client = new BackendClient({
        url: url as string,
        socketFactory: (address, token) =>
          new (require('ws'))(address, {
            headers: { Authorization: 'Bearer ' + token },
            followRedirects: false,
            handshakeTimeout: 15000,
            maxPayload: 20 * 1024 * 1024,
            perMessageDeflate: false,
          }),
      });
      try {
        await client.login(password as string, code);
        const snapshot = await client.connect({ metadataOnly: true });
        if (sender.isDestroyed()) {
          client.close();
          throw new Error('Window closed');
        }
        clients.get(sender.id)?.picker.close();
        clients.get(sender.id)?.client.close();
        const { createClientFilePicker } = require('../../shared/client-file-picker') as {
          createClientFilePicker: (
            request: (channel: string, ...args: unknown[]) => Promise<unknown>,
            publish: (channel: string, payload: unknown) => void,
          ) => ClientFilePickerLike;
        };
        const picker = createClientFilePicker(
          (channel, ...args) => client.request('ipc:invoke', channel, ...args),
          (channel, payload) => {
            if (!sender.isDestroyed()) sender.send(channel, payload);
          },
        );
        clients.set(sender.id, { client, picker });
        client.onEvent((event) => {
          if (sender.isDestroyed()) {
            client.close();
            return;
          }
          if (event.channel) sender.send(event.channel, event.payload);
          else if (event.type === 'snapshot') sender.send('backend:reconnected', event.snapshot);
          else if (event.type === 'connection') sender.send('backend:connection', event);
          else if (event.type === 'authentication-required') {
            sender.send('backend:connection', { connected: false, authenticationRequired: true });
            this.disconnect(sender);
          }
        });
        sender.once('destroyed', () => {
          picker.close();
          client.close();
          if (clients.get(sender.id)?.client === client) clients.delete(sender.id);
        });
        return { ok: true, url: client.url, pid: snapshot.pid };
      } catch (error) {
        client.close();
        return { ok: false, error: (error as Error).message };
      }
    },
    disconnect(sender: { id?: unknown }) {
      const entry = clients.get(sender.id);
      entry?.picker.close();
      entry?.client.close();
      clients.delete(sender.id);
      return { ok: true };
    },
    status(sender: { id?: unknown }) {
      const entry = clients.get(sender.id);
      return { connected: !!entry, url: entry?.client.url || '' };
    },
    route(
      channel: string,
      handler: (event: RouteEvent, ...args: unknown[]) => unknown,
      { send = false }: { send?: boolean } = {},
    ): (event: RouteEvent, ...args: unknown[]) => unknown {
      return (event, ...args) => {
        const remote = clients.get(event.sender?.id)?.client;
        if (!remote || localChannel(channel)) return handler(event, ...args);
        const picker = clients.get(event.sender!.id)!.picker;
        if (picker.handles(channel)) return picker.invoke(channel, ...args);
        if (channel === 'codeoss:open')
          return remote
            .request<{ webUrl?: string; [key: string]: unknown }>(
              'ipc:invoke',
              'codeoss:open-web',
              ...args,
            )
            .then((result) => {
              if (!result.webUrl) return result;
              const address = new URL(result.webUrl, remote.url);
              if (
                address.origin !== remote.url ||
                address.username ||
                address.password ||
                !/^\/codeoss\/[0-9a-f]{48}\//.test(address.pathname)
              )
                throw new Error('Invalid remote workspace URL');
              return { ...result, webUrl: address.href };
            });
        return channel === 'backend:request'
          ? remote.request(...(args as [string, ...unknown[]]))
          : remote.request(send ? 'ipc:send' : 'ipc:invoke', channel, ...args);
      };
    },
    close() {
      for (const entry of clients.values()) {
        entry.picker.close();
        entry.client.close();
      }
      clients.clear();
    },
  };
}
export { createRemoteBackend };
