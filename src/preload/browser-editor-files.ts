/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
// Editors execute in this browser. Files still use the backend's host/VM IO.
type RequestFn = (method: string, ...args: unknown[]) => Promise<unknown>;
interface PickerLike {
  invoke(channel: string, ...args: unknown[]): Promise<unknown>;
}
interface ChooseOptions {
  defaultPath?: unknown;
  properties?: string[];
  [key: string]: unknown;
}
interface StatusResult {
  ok?: boolean;
  error?: string;
  [key: string]: unknown;
}
interface ReadResult extends StatusResult {
  content: string;
}
interface PickerResult {
  ok?: boolean;
  error?: string;
  path?: string;
  paths?: string[];
  [key: string]: unknown;
}
interface ProjectJsonResult {
  ok: boolean;
  data?: unknown;
  [key: string]: unknown;
}
interface DxfResult {
  ok: boolean;
  dxf: string;
  [key: string]: unknown;
}
interface SvgResult {
  ok: boolean;
  svg: string;
  [key: string]: unknown;
}
interface PngResult {
  ok: boolean;
  dataUrl: string;
  [key: string]: unknown;
}
interface MultiFileResult {
  ok: boolean;
  data: {
    manifest: unknown;
    files: Array<{ name: string; data: unknown }>;
  };
  [key: string]: unknown;
}
interface EditorWindow extends Window {
  cadImportDxfString(content: string, path?: string): unknown;
  cadGetHatchPatterns(): unknown;
  pcbGetMultiFiles(name: string): MultiFileResult;
  cadGetProjectJSON(): ProjectJsonResult;
  pcbGetProjectJSON(): ProjectJsonResult;
  cadLoadProjectJSON(project: unknown, path: string): unknown;
  pcbLoadMultiFiles(manifest: unknown, contents: Record<string, unknown>): unknown;
  pcbImportData(name: string, content: string): unknown;
  pcbLoadProjectJSON(project: unknown): unknown;
  cadGetDxfString(): DxfResult;
  cadGetSVGString(): SvgResult;
  cadGetPNGDataUrl(width: number, height: number): PngResult;
}

function createBrowserEditorFiles(request: RequestFn, picker: PickerLike) {
  const type = window.location.pathname.endsWith('/cipypcad.html')
    ? 'cipypcad'
    : window.location.pathname.endsWith('/pcbeda.html')
      ? 'pcbeda'
      : '';
  const actions = new Set([
    'saveProjectDialog',
    'loadProjectDialog',
    'saveImageDialog',
    'saveFileDialog',
    'exportDirDialog',
    'importFileDialog',
    'importDxfDialog',
    'saveProject',
    'loadProject',
    'exportDxf',
    'exportImage',
    'getHatchPatterns',
  ]);
  const invoke = (channel: string, ...args: unknown[]): Promise<unknown> =>
    request('ipc:invoke', channel, ...args);
  const basename = (raw: unknown): string => String(raw).split(/[/\\]/).pop()!;
  const dirname = (raw: unknown): string =>
    String(raw)
      .replace(/\\/g, '/')
      .replace(/\/[^/]*$/, '');
  const editorWindow = window as unknown as EditorWindow;
  async function read(file: unknown) {
    const result = (await invoke('fs:readFile', file, 'utf-8')) as ReadResult;
    if (!result.ok) throw new Error(result.error);
    return result.content;
  }
  async function write(file: unknown, data: unknown) {
    const result = (await invoke('filePicker:write', file, data)) as StatusResult;
    if (!result.ok) throw new Error(result.error);
    return { ok: true, path: file };
  }
  async function choose(save: boolean, options: ChooseOptions = {}) {
    const base = (await invoke('workspace:getBase')) as string;
    const result = (await picker.invoke(save ? 'dialog:saveFile' : 'dialog:openFile', {
      ...options,
      defaultPath: options.defaultPath
        ? base.replace(/[\\/]$/, '') + '/' + basename(options.defaultPath)
        : base,
    })) as PickerResult;
    return result.ok ? { ok: true, path: result.path || result.paths![0] } : result;
  }
  return {
    handles(channel: string) {
      const [prefix, action] = channel.split(':');
      return !!type && prefix === type && actions.has(action);
    },
    async invoke(channel: string, ...args: unknown[]) {
      const action = channel.split(':')[1];
      try {
        if (action === 'saveProjectDialog')
          return await choose(true, {
            defaultPath: type === 'cipypcad' ? 'project.cipyproj' : 'project.cipypcb',
          });
        if (action === 'loadProjectDialog')
          return await choose(false, { properties: ['openFile'] });
        if (action === 'saveImageDialog' || action === 'saveFileDialog')
          return await choose(true, { defaultPath: args[0] || 'export.png' });
        if (action === 'exportDirDialog')
          return await choose(false, { properties: ['openDirectory'] });
        if (action === 'importFileDialog' || action === 'importDxfDialog') {
          const chosen = await choose(false, { properties: ['openFile'] });
          if (!chosen.ok) return chosen;
          const content = await read(chosen.path);
          return type === 'cipypcad'
            ? editorWindow.cadImportDxfString(content, chosen.path)
            : { ...chosen, name: basename(chosen.path), content };
        }
        const file = args[0] as string;
        if (action === 'getHatchPatterns') return editorWindow.cadGetHatchPatterns();
        if (action === 'saveProject') {
          if (type === 'pcbeda' && args[1]) {
            const result = editorWindow.pcbGetMultiFiles(
              basename(file).replace(/\.cibypcbproj$/i, ''),
            );
            if (!result.ok) return result;
            await write(file, JSON.stringify(result.data.manifest, null, 2));
            for (const item of result.data.files)
              await write(
                dirname(file) + '/' + basename(item.name),
                JSON.stringify(item.data, null, 2),
              );
            return { ok: true, path: file, files: result.data.files.length + 1 };
          }
          const result =
            type === 'cipypcad'
              ? editorWindow.cadGetProjectJSON()
              : editorWindow.pcbGetProjectJSON();
          return result.ok ? await write(file, JSON.stringify(result.data, null, 2)) : result;
        }
        if (action === 'loadProject') {
          const content = await read(file);
          if (type === 'cipypcad')
            return editorWindow.cadLoadProjectJSON(JSON.parse(content), file);
          if (/\.cibypcbproj$/i.test(file)) {
            const manifest = JSON.parse(content),
              contents: Record<string, unknown> = {};
            for (const item of manifest.files || [])
              contents[item.file] = JSON.parse(
                await read(dirname(file) + '/' + basename(item.file)),
              );
            return editorWindow.pcbLoadMultiFiles(manifest, contents);
          }
          return /\.(kicad_pcb|kicad_net|net|csv|txt)$/i.test(file)
            ? editorWindow.pcbImportData(basename(file), content)
            : editorWindow.pcbLoadProjectJSON(JSON.parse(content));
        }
        if (action === 'exportDxf') {
          const result = editorWindow.cadGetDxfString();
          return result.ok ? await write(file, result.dxf) : result;
        }
        if (action === 'exportImage') {
          if (args[1] === 'svg') {
            const result = editorWindow.cadGetSVGString();
            return result.ok ? await write(file, result.svg) : result;
          }
          const result = editorWindow.cadGetPNGDataUrl(1920, 1080);
          if (!result.ok) return result;
          return await write(file, await (await fetch(result.dataUrl)).arrayBuffer());
        }
        throw new Error('Unsupported editor file operation');
      } catch (error) {
        return { ok: false, error: (error as Error).message };
      }
    },
  };
}

export = { createBrowserEditorFiles };
