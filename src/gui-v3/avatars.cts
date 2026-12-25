/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
const { t: __i18nT } = require('../shared/i18n.cjs');
const path = require('node:path');
const { rendererPath } = require('../shared/repo-paths');
const fs = require('node:fs/promises');
const frames = require('../shared/avatar-frames.json');

const roles: Record<string, string> = { ai: 'aiPersona', user: 'userProfile', babe: 'babe' };
const framePath = rendererPath('assets', 'avatar-frames');
const builtins = new Map<string, Promise<string>>();

function fromUrl(dataUrl?: string | null): Buffer {
  const match = /^data:image\/(?:jpeg|jpg|png|webp|gif|bmp);base64,([a-z0-9+/=]+)$/i.exec(
    dataUrl || '',
  );
  if (!match || match[1].length > 32 * 1024 * 1024) throw Error(__i18nT('v3.bridge.23d3e2af'));
  return Buffer.from(match[1], 'base64');
}

async function square(input: any, size: number, mask = false): Promise<string> {
  const sharp = require('sharp');
  const image = sharp(input, { limitInputPixels: 4096 * 4096 * 4 })
    .rotate()
    .resize(size, size, { fit: 'cover' })
    .toColourspace('srgb')
    .ensureAlpha();
  if (mask) {
    // Same transparent opening and outer feather as V2's prepareAvatarAsset.
    const svg =
      '<svg width="512" height="512" xmlns="http://www.w3.org/2000/svg"><defs><radialGradient id="cutout">' +
      '<stop offset="68%" stop-opacity="0"/><stop offset="70.5%" stop-opacity="1"/><stop offset="98%" stop-opacity="1"/>' +
      '<stop offset="100%" stop-opacity="0"/></radialGradient></defs><rect width="512" height="512" fill="url(#cutout)"/></svg>';
    image.composite([{ input: Buffer.from(svg), blend: 'dest-in' }]);
  }
  return (await image.png().toBuffer()).toString('base64');
}

async function builtin(id: string) {
  const curated = Object.hasOwn(frames, id);
  if (!curated && !/^frame-\d{3}$/.test(id)) return null;
  if (!builtins.has(id)) {
    const file = path.join(framePath, id + (curated ? '.png' : '.svg'));
    builtins.set(
      id,
      square(file, 128).catch((err) => {
        builtins.delete(id);
        throw err;
      }),
    );
  }
  return { id, group: curated ? 'curated' : 'legacy', ...frames[id], png: await builtins.get(id) };
}

function createAvatarController(
  call: (method: string, ...args: any[]) => Promise<any>,
  write: (value: Record<string, any>) => void,
  extra: Record<string, any>,
) {
  const ipc = (channel: string, ...args: any[]) => call('ipc:invoke', channel, ...args);
  const local = () => !extra.remoteStatus?.().connected && !!extra.desktop?.request;
  let current = '',
    revision = 0,
    listVersion = 0,
    generation = 0,
    draft: { kind: string; dataUrl: string } | undefined;
  let allowed = new Set<string>();
  let presets: any[] = [];
  let sentBuiltins = false;
  const request = (method: string, args?: any) => {
    if (!local()) throw Error(__i18nT('v3.ui.dbacf6c4'));
    return extra.desktop.request('window:avatarPresets', method, args);
  };

  async function frame(id: string) {
    const asset = await builtin(id);
    if (asset) return asset;
    if (!/^preset-[a-f0-9-]{36}$/.test(id)) return {};
    const result = await ipc('avatar-frames:get', id);
    const url = /href="(data:image\/png;base64,[a-zA-Z0-9+/=]+)"/.exec(result?.content || '')?.[1];
    return { id, group: 'preset', png: await square(fromUrl(url), 128) };
  }

  async function sync(settings: Record<string, any>, force = false) {
    const fields = Object.values(roles).map((k) => [settings[k]?.avatar, settings[k]?.avatarFrame]);
    const signature = fields.some(([image, id]) => image || id) ? JSON.stringify(fields) : '';
    if (!force && signature === current) return;
    const turn = ++revision;
    const photos = Object.values(roles).some((k) => settings[k]?.avatar)
      ? await call('chat:appearance')
      : {};
    const profiles: Record<string, any> = {};
    await Promise.all(
      Object.entries(roles).map(async ([role, key]) => {
        const url = photos?.[role]?.avatar;
        const id = settings[key]?.avatarFrame;
        let photo: Record<string, unknown> = {};
        if (url) {
          try {
            photo = { png: await square(fromUrl(url), 160) };
          } catch {
            /* A missing or damaged image should not hide the other profiles. */
          }
        }
        profiles[role] = {
          photo,
          frame: id ? await frame(id).catch(() => ({ id })) : {},
        };
      }),
    );
    if (turn !== revision) return;
    current = signature;
    write({ type: 'avatar_data', profiles });
  }

  async function load() {
    const turn = ++listVersion;
    const [catalog, items, settings] = await Promise.all([
      ipc('avatar-frames:list'),
      local() ? request('list').catch(() => []) : [],
      call('getSettings'),
    ]);
    if (!catalog?.ok && !Array.isArray(catalog?.frames))
      throw Error(catalog?.error || __i18nT('v3.bridge.478f2c24'));
    const rows: any[] = catalog.frames || [];
    const list: any[] = Array.isArray(items) ? items : [];
    const assets: any[] = [];
    const immutable = !sentBuiltins;
    // Bound peak memory when the original PNGs are large.
    for (let i = 0; i < rows.length; i += 4) {
      if (turn !== listVersion) return;
      const batch = await Promise.all(
        rows.slice(i, i + 4).map(async (row) => {
          if (!immutable && !row.id.startsWith('preset-')) return null;
          const asset = await frame(row.id).catch(() => null);
          return asset?.png ? { ...asset, name: row.name || asset.name || row.id } : null;
        }),
      );
      assets.push(...batch.filter(Boolean));
    }
    await sync(settings);
    if (turn !== listVersion) return;
    presets = list;
    allowed = new Set(rows.map((r) => r.id));
    sentBuiltins = true;
    write({
      type: 'avatar_library',
      assets,
      replace: immutable,
      local: local(),
      presets: list.map(({ id, name, kind }) => ({ id, name, kind })),
    });
  }

  async function action(msg: Record<string, any>) {
    const role = String(msg.role || '');
    const id = String(msg.id || '');
    const kind = msg.kind === 'frame' ? 'frame' : 'avatar';
    const name = String(msg.name || '')
      .trim()
      .slice(0, 60);
    const preset = presets.find((item) => item.id === id);
    if (!Object.hasOwn(roles, role)) throw Error(__i18nT('v3.bridge.32cdc757'));
    const save = async (key: string, value: unknown) => {
      const res = await ipc('settings:set', { [roles[role]]: { [key]: value } });
      if (res?.ok === false) throw Error(res.error || __i18nT('v3.bridge.8878363b'));
      await sync(await call('getSettings'), true);
    };
    switch (msg.action) {
      case 'clear':
        return save('avatar', '');
      case 'pick': {
        // Never forward a native path to a remote backend.
        const file = String(msg.path || '');
        if (
          !path.isAbsolute(file) ||
          /^[\\/]{2}/.test(file) ||
          !/\.(jpe?g|png|webp|gif|bmp)$/i.test(file)
        )
          throw Error(__i18nT('v3.bridge.23d3e2af'));
        const stat = await fs.stat(file);
        if (!stat.isFile() || stat.size > 24 * 1024 * 1024)
          throw Error(__i18nT('v3.bridge.23d3e2af'));
        const png = await square(await fs.readFile(file), 512);
        return save('avatar', 'data:image/png;base64,' + png);
      }
      case 'frame':
        if (id && !allowed.has(id)) throw Error(__i18nT('v3.bridge.7410e522'));
        return save('avatarFrame', id);
      case 'apply':
        if (!local() || !preset) throw Error(__i18nT('v3.bridge.d64e2883'));
        return preset.kind === 'frame' ? save('avatarFrame', id) : save('avatar', preset.path);
      case 'discard':
        generation++;
        draft = undefined;
        return;
      case 'generate': {
        if (!local()) throw Error(__i18nT('v3.ui.dbacf6c4'));
        const prompt = String(msg.prompt || '')
          .trim()
          .slice(0, 2000);
        if (!prompt) throw Error(__i18nT('v3.bridge.ee1f4892'));
        const turn = ++generation;
        draft = undefined;
        const instruction =
          kind === 'avatar'
            ? 'Square profile portrait, centered subject, face fully visible within a circular crop, no letters.'
            : 'Square circular avatar frame only, intricate ornament in a ring from 70% to 98% of radius, transparent empty center and corners, no face, no text.';
        const result = await extra.desktop.request(
          'window:avatarGenerate',
          instruction + ' ' + prompt,
        );
        if (turn !== generation) return;
        if (!result?.ok) throw Error(result?.error || __i18nT('v3.bridge.64ba75d9'));
        const png = await square(fromUrl(result.dataUrl), 512, kind === 'frame');
        const preview = await square(Buffer.from(png, 'base64'), 160);
        if (turn !== generation) return;
        draft = { kind, dataUrl: 'data:image/png;base64,' + png };
        write({
          type: 'avatar_preview',
          token: msg.token,
          preview: { png: preview, name: Array.from(prompt).slice(0, 24).join('') },
        });
        return;
      }
      case 'save':
        if (!draft || draft.kind !== kind) throw Error(__i18nT('v3.bridge.bcececd3'));
        if (!name) throw Error(__i18nT('v3.bridge.d86a2457'));
        {
          const saving = draft;
          await request('save', { ...saving, name });
          if (draft === saving) draft = undefined;
        }
        break;
      case 'rename':
      case 'delete':
        if (!preset) throw Error(__i18nT('v3.bridge.d64e2883'));
        await request(msg.action, { id, name });
        break;
      default:
        throw Error(__i18nT('agent.toolReturn.unknown_action'));
    }
    await load();
  }

  return { sync, load, action };
}
module.exports = { createAvatarController };
