/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';

const { CasSession, sample3d } = require('../shared/cas');
const { sample2d } = require('../shared/cas/scene.cjs');

const string = (v: unknown): string => String(v ?? '');
const num = (v: unknown, fallback: number): number =>
  Number.isFinite(v) ? (v as number) : fallback;
const rows = (v: unknown): Record<string, any>[] =>
  Array.isArray(v)
    ? v.filter((item): item is Record<string, any> => !!item && typeof item === 'object')
    : [];

// One base64 buffer per solid keeps large meshes out of serde_json::Value's
// nested arrays. Each face is a count followed by that many xyz triples.
function meshBuffer(faces: number[][][]): string {
  const size = faces.reduce((len, f) => len + 4 + f.length * 12, 0);
  const buf = Buffer.alloc(size);
  let offset = 0;
  for (const face of faces) {
    offset = buf.writeUInt32LE(face.length, offset);
    for (const point of face) {
      for (let i = 0; i < 3; i++) offset = buf.writeFloatLE(point[i], offset);
    }
  }
  return buf.toString('base64');
}

function view(v: unknown, defaults: Record<string, number>): Record<string, number> {
  const out: Record<string, number> = { ...defaults };
  for (const k of Object.keys(out))
    out[k] = num((v as Record<string, unknown> | undefined)?.[k], defaults[k]);
  if (!(out.xMax > out.xMin && out.yMax > out.yMin)) return defaults;
  return out;
}

function scene(snapshot: Record<string, any>) {
  const session = new CasSession();
  const v2 = view(snapshot.viewport2d, session.viewport2d);
  const v3 = view(snapshot.viewport3d, { ...session.viewport3d, zoom: 1 });
  session.loadSnapshot(snapshot);
  const scope = session.getNumericScope();
  const objects = rows(snapshot.objects).map((obj) => {
    const entry: Record<string, any> = {
      id: string(obj.id),
      label: string(obj.label || obj.expr || obj.id),
      kind: string(obj.kind),
      color: string(obj.color),
      visible: obj.visible !== false,
      dashed: !!obj.dashed,
      width: num(obj.lineWidth, 2.2),
      alpha: num(obj.fillAlpha, 0.18),
    };
    if (entry.visible) {
      try {
        if (entry.kind.endsWith('3d')) entry.mesh = meshBuffer(sample3d(obj, v3, scope));
        else Object.assign(entry, sample2d(obj, v2, scope));
      } catch (err) {
        entry.error = (err as Error).message;
      }
    }
    return entry;
  });
  return {
    history: rows(snapshot.history)
      .reverse()
      .map((h) => ({
        id: string(h.id),
        input: string(h.input),
        exact: string(h.exact ?? h.error),
        latex: string(h.latex),
        numeric: typeof h.numeric === 'object' ? '' : string(h.numeric),
        steps: Array.isArray(h.steps) ? h.steps.map(string) : [],
      })),
    variables: [
      ...Object.entries(snapshot.vars || {}).map(
        ([name, value]: [string, unknown]) => name + ' = ' + value,
      ),
      ...Object.entries(snapshot.funcs || {}).map(
        ([name, def]: [string, any]) =>
          name + '(' + (def.params || []).join(', ') + ') = ' + def.body,
      ),
    ],
    objects,
    sliders: rows(snapshot.sliders),
    bounds: [v2.xMin, v2.xMax, v2.yMin, v2.yMax],
    space: [v3.xMin, v3.xMax, v3.yMin, v3.yMax, v3.yaw, v3.pitch, v3.zoom],
  };
}

function publishCas(
  state: Record<string, any>,
  write: (frame: Record<string, any>) => void,
  payload: Record<string, any>,
): void {
  if (!payload?.snapshot) return;
  state.casRevision = (state.casRevision || 0) + 1;
  const { action, openPanel, tab, snapshot } = payload;
  try {
    write({ type: 'cas_state', action, openPanel, tab, scene: scene(snapshot) });
  } catch (err) {
    write({ type: 'cas_state', action: 'error', error: (err as Error).message });
  }
}

async function handleCas(
  op: string,
  msg: Record<string, any>,
  ipc: (channel: string, ...args: any[]) => Promise<any>,
  write: (frame: Record<string, any>) => void,
  state: Record<string, any>,
  workspace?: string,
): Promise<boolean> {
  let action = op.slice(4);
  const before = state.casRevision;
  let res: any, tab: any;
  try {
    switch (action) {
      case 'load':
        res = await ipc('cas:scene', 'get');
        action = 'get';
        break;
      case 'eval':
        res = await ipc('cas:eval', string(msg.expr), {});
        break;
      case 'plot':
        res = await ipc('cas:plot', { expr: string(msg.expr), view: msg.dim === 3 ? '3d' : '2d' });
        tab = res?.view;
        break;
      case 'slider':
        res = await ipc('cas:slider', msg.slider);
        break;
      case 'clear':
        res = await ipc('cas:scene', action, {
          clearHistory: !!msg.history,
          clearVars: !!msg.history,
          keepScene: !!msg.history,
        });
        break;
      case 'delete':
      case 'style':
      case 'viewport':
      case 'removeSlider':
        res = await ipc('cas:scene', action, msg);
        break;
      case 'open':
        res = await ipc('cas:load', msg.path);
        break;
      case 'save':
      case 'export': {
        const dir = msg.workspace || workspace || '';
        res =
          action === 'save'
            ? await ipc('cas:save', dir, msg.fileName)
            : await ipc('cas:export', dir, { format: msg.format, view: msg.view });
        if (res?.ok) {
          write({ type: 'cas_state', action, path: res.path });
          return true;
        }
        break;
      }
      default:
        return false;
    }
    if (!res?.ok) throw Error(res?.error || 'CAS ' + action);
    // A local IPC event normally contains the authoritative, complete scene.
    // A remote or older backend may only send the operation result.
    if (before === state.casRevision) {
      const snapshot = res.snapshot || (await ipc('cas:scene', 'get'))?.snapshot;
      if (!snapshot) throw Error('CAS ' + action);
      if (before === state.casRevision) publishCas(state, write, { action, tab, snapshot });
    }
  } catch (err) {
    write({ type: 'cas_state', action: 'error', error: (err as Error).message });
  }
  return true;
}

module.exports = { publishCas, handleCas, scene };
