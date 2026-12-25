/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
const path = require('node:path');
const { t } = require('../shared/i18n.cjs');

const pathFor = (name: string) => (name.startsWith('/') ? path.posix : path.win32);
const maxText = 2 * 1024 * 1024;
const normal = (text: unknown) => String(text ?? '').replace(/\r\n?/g, '\n');
const fileText = (res: any): string => String(res?.content ?? res?.text ?? '');
const errorText = (res: any): string => String(res?.error || t('v3.bridge.d9f607a2'));
const isImage = (name: string): boolean => /\.(png|jpe?g|gif|bmp|webp)$/i.test(name);
function entryPath(dir: string, name: string): string {
  const api = pathFor(dir);
  if (!dir || !name || /[\\/\0]/.test(name) || name === '.' || name === '..') return '';
  return api.join(dir, name);
}

async function changeFile(
  ipc: (channel: string, ...args: any[]) => Promise<any>,
  action: string,
  target: string,
  name?: unknown,
) {
  const api = pathFor(target);
  const dir = action === 'rename' ? api.dirname(target) : target;
  const nextName = String(name || '').trim();
  const file = entryPath(dir, nextName);
  if (!file || (api === path.win32 && /[:*?"<>|]|[. ]$/.test(nextName))) {
    return { ok: false, error: t('v3.code.invalidName') };
  }
  const list: any = await ipc('fs:listDirectory', dir);
  if (!list?.ok) return { ok: false, error: errorText(list) };
  if (
    list.entries.some((e: any) =>
      api === path.win32 ? e.name.toLowerCase() === nextName.toLowerCase() : e.name === nextName,
    )
  ) {
    return { ok: false, error: t('v3.code.exists') };
  }
  const result =
    action === 'new-file'
      ? await ipc('fs:createFile', file, '', { exclusive: true })
      : action === 'new-folder'
        ? await ipc('fs:makeDirectory', file)
        : await ipc('fs:moveFile', target, file, { exclusive: true });
  return { ...result, file, dir };
}

async function readFile(ipc: (channel: string, ...args: any[]) => Promise<any>, file: string) {
  const stat = await ipc('fs:presentableFile', file).catch(() => null);
  const size = stat?.size || 0;
  if (isImage(file) && size <= 8 * 1024 * 1024) {
    const res = await ipc('fs:readFileBase64', file);
    if (res?.ok && res.data)
      return { image: String(res.data).split(',').pop(), readonly: true, size };
  }
  if (
    size > maxText * 2 ||
    /\.(?:exe|dll|zip|gz|7z|pdf|xlsx?|pptx?|docx?|wasm|woff2?|ttf|otf|pdb|a|o|class)$/i.test(file)
  ) {
    return { readonly: true, error: t('v3.code.binary'), size };
  }
  const res = await ipc('fs:readFile', file);
  if (res?.ok === false) return { readonly: true, error: errorText(res) };
  const raw = fileText(res);
  if (raw.includes('\0')) return { readonly: true, error: t('v3.code.binary'), size };
  const truncated = raw.length > maxText;
  return {
    content: raw.slice(0, maxText),
    encoding: res?.encoding || 'utf-8',
    eol: res?.eol || 'lf',
    bom: !!res?.bom,
    readonly: truncated,
    truncated,
    size,
  };
}

async function saveFile(
  ipc: (channel: string, ...args: any[]) => Promise<any>,
  msg: Record<string, any>,
) {
  const previous = await ipc('fs:readFile', msg.path);
  const base = fileText(previous);
  // Native controls store CRLF, incoming files can contain LF, CR, or mixed EOLs.
  if (
    !previous?.ok ||
    typeof msg.original !== 'string' ||
    base !== msg.original ||
    (msg.encoding && previous.encoding && msg.encoding !== previous.encoding) ||
    (typeof msg.bom === 'boolean' && !!previous.bom !== msg.bom)
  ) {
    throw Error(t('v3.bridge.5356c4dc'));
  }
  const eol = previous.eol === 'crlf' ? '\r\n' : previous.eol === 'cr' ? '\r' : '\n';
  const text = normal(msg.content).replace(/\n/g, eol);
  if (normal(base) === normal(text)) return base;
  const res = await ipc('fs:writeFile', msg.path, text, {
    encoding: previous.encoding,
    eol: previous.eol,
    bom: !!previous.bom,
    expectedContent: base,
    preserveLineEndings: true,
  });
  if (!res?.ok) throw Error(res?.error || t('ui.mcp.saveFailed'));
  return text;
}

function quickMatches(files: any[], query: string): string[] {
  const q = query.toLowerCase().replaceAll('\\', '/');
  const scored: { name: string; rank: number }[] = [];
  for (const entry of files) {
    const name = typeof entry === 'string' ? entry : entry.path || entry.name;
    if (!name) continue;
    const key = name.toLowerCase().replaceAll('\\', '/');
    const label = key.split('/').pop() as string;
    if (q && !key.includes(q) && !q.includes('*') && !q.includes('?')) continue;
    const rank = label === q ? 0 : label.startsWith(q) ? 1 : label.includes(q) ? 2 : 3;
    scored.push({ name, rank });
  }
  return scored
    .sort(
      (a, b) => a.rank - b.rank || a.name.length - b.name.length || a.name.localeCompare(b.name),
    )
    .map((x) => x.name);
}

async function searchContent(
  ipc: (channel: string, ...args: any[]) => Promise<any>,
  root: string,
  msg: Record<string, any>,
) {
  const query = String(msg.query || '');
  if (!root || !query) return { items: [] };
  const res = await ipc('fs:searchInFiles', [root], query, {
    ignoreCase: !msg.caseSensitive,
    isRegex: !!msg.regex,
    maxResults: 500,
    include: msg.include || '',
    exclude: msg.exclude || '',
  });
  if (res?.ok === false) throw Error(errorText(res));
  const groups = res?.matches || res?.results || res?.hits || [];
  const items: { path: string; line: number; column: number; length: number; text: string }[] = [];
  for (const group of groups) {
    for (const hit of group.matches || [group]) {
      const path = String(hit.path || hit.file || group.file || group.path || '');
      if (!path) continue;
      items.push({
        path,
        line: Number(hit.line || 1),
        column: Number(hit.column || 1),
        length: Math.max(0, (hit.matchEnd || 0) - (hit.matchStart || 0)),
        text: String(hit.text || hit.preview || '').slice(0, 400),
      });
    }
  }
  return { items, truncated: !!res?.truncated, summary: res?.message || '' };
}

async function changes(
  ipc: (channel: string, ...args: any[]) => Promise<any>,
  root: string,
  update?: any,
) {
  const [ide, git]: any[] = await Promise.all([
    update || ipc('codeoss:changes', 'list').catch(() => null),
    root ? ipc('code:workingTree', root).catch(() => null) : null,
  ]);
  const items: {
    id: string;
    path: string;
    source: string;
    status: any;
    summary: string;
    diff: string;
  }[] = (ide?.changes || (Array.isArray(ide) ? ide : [])).map((c: any) => ({
    id: String(c.id || c.path),
    path: String(c.path || ''),
    source: 'ide',
    status: c.status || (c.created ? 'A' : 'M'),
    summary: String(c.label || c.summary || ''),
    diff: String(c.diff || ''),
  }));
  for (const change of git?.changes || []) {
    if (!items.some((item) => item.path === change.path)) items.push(change);
  }
  return { items, error: git?.error || '' };
}

async function runCode(
  op: string,
  msg: Record<string, any>,
  {
    ipc,
    write,
    state,
    workspace,
    key,
  }: {
    ipc: (channel: string, ...args: any[]) => Promise<any>;
    write: (value: Record<string, any>) => void;
    state: Record<string, any>;
    workspace: string;
    key: string;
  },
) {
  const root = String(msg.workspace || workspace || '');
  const seq = (state.codeSeq ||= new Map());
  const scope = op === 'code_tree' ? op + ':' + msg.path : op;
  const ticket = (state.codeSerial || 0) + 1;
  state.codeSerial = ticket;
  seq.set(scope, ticket);
  const result = (type: string, values: Record<string, any>) => {
    if (seq.get(scope) === ticket || op === 'code_write') write({ key, type, ...values });
  };
  let reply = 'error';
  try {
    switch (op) {
      case 'code_tree': {
        reply = 'code_tree';
        const dir = String(msg.path || root);
        if (!dir) {
          result(reply, { root: '', entries: [] });
          break;
        }
        const res = await ipc('fs:listDirectory', dir);
        if (res?.ok === false) throw Error(errorText(res));
        const entries: any[] = (res?.entries || res?.items || (Array.isArray(res) ? res : []))
          .map((e: any) => {
            const name = e.name || pathFor(dir).basename(e.path || '');
            return {
              name,
              path: entryPath(dir, name),
              isDir: !!(e.isDir || e.isDirectory || e.type === 'directory'),
            };
          })
          .filter((e: any) => e.path)
          .sort(
            (a: any, b: any) =>
              Number(b.isDir) - Number(a.isDir) ||
              a.name.localeCompare(b.name, undefined, { numeric: true }),
          );
        result(reply, {
          root: dir,
          entries,
          resetRoot: msg.resetRoot === true,
          expand: msg.expand === true,
        });
        break;
      }
      case 'code_read': {
        reply = 'code_file';
        if (msg.path)
          result(reply, {
            path: msg.path,
            line: msg.line || 0,
            column: msg.column || 0,
            span: msg.span || 0,
            ...(await readFile(ipc, msg.path)),
          });
        break;
      }
      case 'code_write': {
        reply = 'code_saved';
        const content = await saveFile(ipc, msg);
        result(reply, { path: msg.path, content });
        if (!msg.editor) {
          write({ type: 'record_saved', id: msg.path });
          write({ type: 'code_file', key, path: msg.path, content });
        }
        break;
      }
      case 'code_search':
        reply = 'code_search_results';
        result(reply, { query: msg.query || '', ...(await searchContent(ipc, root, msg)) });
        break;
      case 'code_quick_search': {
        reply = 'code_quick_results';
        const query = String(msg.query || '')
          .trim()
          .replaceAll('\\', '/');
        if (!root) {
          result(reply, { query, items: [] });
          break;
        }
        const res = await ipc('fs:localSearch', root, '*' + (query.split('/').pop() || '') + '*', {
          ignoreCase: true,
          fileOnly: true,
          maxResults: 500,
        });
        if (res?.ok === false) throw Error(errorText(res));
        const list = res?.results || res?.files || res?.items || (Array.isArray(res) ? res : []);
        result(reply, { query, items: quickMatches(list, query), truncated: !!res?.truncated });
        break;
      }
      case 'code_run': {
        reply = 'code_output';
        const res = await ipc(
          'code:runShell',
          String(msg.command || ''),
          msg.cwd || root,
          undefined,
          { sessionKey: key },
        );
        result(reply, {
          output: [res?.output ?? res?.stdout, res?.stderr, res?.error].filter(Boolean).join('\n'),
          exitCode: Number(res?.exitCode ?? res?.code ?? (res?.ok === false ? 1 : 0)) || 0,
        });
        break;
      }
      case 'code_changes_load':
        reply = 'code_changes';
        result(reply, await changes(ipc, root));
        break;
      case 'code_change_action': {
        reply = 'code_changes';
        const updated = await ipc('codeoss:changes', msg.action, msg.id);
        if (updated?.ok === false) throw Error(errorText(updated));
        result(reply, await changes(ipc, root, updated));
        break;
      }
      case 'code_diff': {
        reply = 'code_diff';
        const fromGit = String(msg.id).startsWith('git:');
        const res = fromGit
          ? await ipc('code:workingTree', root, msg.path)
          : await ipc('codeoss:changes', 'preview', msg.id).catch(() => null);
        if (!res && !fromGit) {
          await ipc('codeoss:changes', 'open', msg.id);
          return true;
        }
        if (res?.ok === false) throw Error(errorText(res));
        result(reply, { path: msg.path, content: res?.diff || t('v3.code.noDiff') });
        break;
      }
      case 'code_delete': {
        reply = 'code_mutation';
        const file = String(msg.path || '');
        const api = pathFor(root);
        const rel = api.relative(root, file);
        if (!root || !rel || api.isAbsolute(rel) || rel.split(api.sep)[0] === '..')
          throw Error(t('v3.code.invalidName'));
        const res = await ipc(msg.dir ? 'fs:deleteDirectory' : 'fs:deleteFile', file);
        if (!res?.ok) throw Error(errorText(res));
        result(reply, { path: file, root: api.dirname(file), action: 'delete' });
        break;
      }
      default:
        return false;
    }
  } catch (e) {
    const error = String((e as Error).message || e);
    result(reply, {
      error,
      path: msg.path || '',
      query: msg.query || '',
      items: [],
      readonly: true,
      output: error,
      exitCode: 1,
    });
    if (op === 'code_write' && !msg.editor) write({ type: 'error', key, text: error });
  } finally {
    if (seq.get(scope) === ticket) seq.delete(scope);
  }
  return true;
}

module.exports = { runCode, changeFile, pathFor };
