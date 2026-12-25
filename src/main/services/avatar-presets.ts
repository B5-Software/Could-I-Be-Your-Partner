/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
const { t: _t } = require('../../shared/i18n.cjs') as {
  t(key: string, second?: unknown, third?: unknown): string;
};
const fs = require('node:fs/promises') as typeof import('node:fs/promises');
const path = require('node:path') as typeof import('node:path');
const { rendererPath } = require('../../shared/repo-paths') as {
  rendererPath(...segments: string[]): string;
};
const { randomUUID } = require('node:crypto') as typeof import('node:crypto');
const { translate } = require('../../shared/i18n.cjs') as {
  translate(language: string, key: string, second?: unknown, third?: unknown): string;
};
const builtins = require('../../shared/avatar-frames.json') as Record<string, { nameKey: string }>;
const validId = /^preset-[a-f0-9-]{36}$/;

interface AvatarProfile {
  avatar?: unknown;
  avatarFrame?: unknown;
  [key: string]: unknown;
}

interface AvatarSettings {
  aiPersona?: AvatarProfile;
  userProfile?: AvatarProfile;
  babe?: AvatarProfile;
  language?: string;
  [key: string]: unknown;
}

interface NativeImageLike {
  isShim?: boolean;
  createFromDataURL(dataUrl: string): {
    getSize(): { width: number; height: number };
    toPNG(): Buffer;
  };
}

interface AvatarPresetRecord {
  id: string;
  name: string;
  kind: string;
  path: string;
}

interface SharpImage {
  metadata(): Promise<{ format?: string; width?: number; height?: number }>;
  png(): { toBuffer(): Promise<Buffer> };
}

type SharpFactory = (input: Buffer, options?: { limitInputPixels?: number }) => SharpImage;

function createAvatarPresets(
  dataDir: string,
  getSettings: () => AvatarSettings,
  nativeImage: NativeImageLike,
) {
  const dir = path.join(dataDir, 'avatar-presets');
  const png = (id: string): string => path.join(dir, id + '.png');
  const metadata = (id: string): string => path.join(dir, id + '.json');
  async function record(id: string): Promise<AvatarPresetRecord> {
    if (!validId.test(id)) throw Error('Invalid preset');
    const { name, kind } = JSON.parse(await fs.readFile(metadata(id), 'utf8')) as {
      name: string;
      kind: string;
    };
    return { id, name, kind, path: png(id) };
  }
  async function list(): Promise<AvatarPresetRecord[]> {
    await fs.mkdir(dir, { recursive: true });
    const rows: AvatarPresetRecord[] = [];
    for (const filename of await fs.readdir(dir)) {
      if (!filename.endsWith('.json')) continue;
      try {
        rows.push(await record(filename.slice(0, -5)));
      } catch {
        /* isolate damaged presets */
      }
    }
    return rows;
  }
  async function request(action: string, args: Record<string, unknown> = {}): Promise<unknown> {
    if (action === 'list') return list();
    const name = String(args.name || '')
      .trim()
      .slice(0, 60);
    if ((action === 'save' || action === 'rename') && !name)
      throw Error(_t('main.service.avatar.nameRequired'));
    if (action === 'save') {
      if (
        !['frame', 'avatar'].includes(args.kind as string) ||
        typeof args.dataUrl !== 'string' ||
        args.dataUrl.length > 4 * 1024 * 1024 ||
        !args.dataUrl.startsWith('data:image/png;base64,')
      )
        throw Error('Invalid preset image');
      let width: number | undefined, height: number | undefined, buffer: Buffer;
      if (nativeImage.isShim) {
        const sharp = require('sharp') as SharpFactory;
        const image = sharp(Buffer.from(args.dataUrl.split(',')[1], 'base64'), {
          limitInputPixels: 768 * 768,
        });
        const meta = await image.metadata();
        if (meta.format !== 'png') throw Error('Invalid preset image');
        ({ width, height } = meta);
        buffer = await image.png().toBuffer();
      } else {
        const image = nativeImage.createFromDataURL(args.dataUrl);
        ({ width, height } = image.getSize());
        buffer = image.toPNG();
      }
      if (!width || width !== height || width > 768) throw Error('Invalid preset size');
      const id = 'preset-' + randomUUID();
      await fs.mkdir(dir, { recursive: true });
      await fs.writeFile(png(id), buffer, { flag: 'wx' });
      try {
        await fs.writeFile(metadata(id), JSON.stringify({ name, kind: args.kind }), {
          flag: 'wx',
        });
      } catch (e) {
        await fs.unlink(png(id));
        throw e;
      }
      return record(id);
    }
    const item = await record(args.id as string);
    if (action === 'rename') {
      await fs.writeFile(metadata(item.id), JSON.stringify({ name, kind: item.kind }));
      return { ...item, name };
    }
    if (action === 'delete') {
      const settings = getSettings();
      if (
        [settings.aiPersona, settings.userProfile, settings.babe].some(
          (profile) => profile?.avatar === item.path || profile?.avatarFrame === item.id,
        )
      )
        throw Error(_t('main.service.avatar.inUse'));
      await fs.unlink(metadata(item.id));
      await fs.unlink(item.path);
      return true;
    }
    throw Error('Invalid preset action');
  }
  async function frames(): Promise<Array<Record<string, unknown>>> {
    const assets = rendererPath('assets', 'avatar-frames');
    const legacy = (await fs.readdir(assets))
      .filter((f) => f.endsWith('.svg'))
      .sort()
      .map((file) => ({ id: file.slice(0, -4), file, legacy: true }));
    const saved = (await list())
      .filter((p) => p.kind === 'frame')
      .map(({ id, name }) => ({ id, name }));
    const language = getSettings?.()?.language || 'zh-CN';
    return [
      ...Object.entries(builtins).map(([id, { nameKey }]) => ({
        id,
        nameKey,
        name: translate(language, nameKey),
        file: id + '.png',
      })),
      ...saved,
      ...legacy,
    ];
  }
  async function frame(id: unknown): Promise<string> {
    if (typeof id !== 'string' || !/^[\w-]+(?:\.svg)?$/.test(id))
      throw Error('Invalid avatar frame');
    const assets = rendererPath('assets', 'avatar-frames');
    if (Object.hasOwn(builtins, id) || validId.test(id)) {
      const file = validId.test(id) ? png(id) : path.join(assets, id + '.png');
      const b64 = await fs.readFile(file, 'base64');
      return (
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512"><image width="512" height="512" href="data:image/png;base64,' +
        b64 +
        '"/></svg>'
      );
    }
    return fs.readFile(path.join(assets, id.endsWith('.svg') ? id : id + '.svg'), 'utf8');
  }
  return { request, frames, frame };
}
export { createAvatarPresets };
