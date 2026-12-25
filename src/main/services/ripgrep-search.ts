/* SPDX-License-Identifier: GPL-3.0-or-later; Copyright (c) 2026 B5-Software */
'use strict';

const fs = require('node:fs') as typeof import('node:fs');
const path = require('node:path') as typeof import('node:path');
const { APP_ROOT, srcPath } = require('../../shared/repo-paths') as {
  APP_ROOT: string;
  srcPath(...segments: string[]): string;
};
const { spawn, spawnSync } = require('node:child_process') as typeof import('node:child_process');
const { t: _t } = require('../../shared/i18n.cjs') as {
  t(key: string, second?: unknown, third?: unknown): string;
};
const { DEFAULT_IGNORED_DIRS, BINARY_EXTS, globToRegex, clipLine } =
  require('./file-search-worker') as {
    DEFAULT_IGNORED_DIRS: Set<string>;
    BINARY_EXTS: Set<string>;
    globToRegex(pattern: string, ignoreCase?: boolean): RegExp;
    clipLine(line: string, max?: number): string;
  };

const BINARY_GLOB = `!*.{${[...BINARY_EXTS].join(',')}}`;
const ROOT = APP_ROOT;

let cachedBin: string | null | undefined = undefined;
let cachedEnvOverride: string | undefined = undefined;

interface LocalSearchOptions {
  ignoreCase?: boolean;
  maxResults?: number;
  fileOnly?: boolean;
  dirOnly?: boolean;
  regex?: boolean;
  depth?: number;
  includeIgnored?: boolean;
  timeoutMs?: number;
  maxEntries?: number;
}

interface LocalSearchSuccess {
  ok: true;
  results: string[];
  count: number;
  entriesVisited: number;
  truncated: boolean;
  stopReason?: string;
  engine: 'rg';
}

interface SearchFailure {
  ok: false;
  error: string;
}

type LocalSearchResult = LocalSearchSuccess | SearchFailure;

interface SearchInFilesOptions {
  isRegex?: boolean;
  ignoreCase?: boolean;
  include?: unknown;
  exclude?: unknown;
  encoding?: unknown;
  maxResults?: number;
  contextLines?: number;
  multiline?: boolean;
  includeIgnored?: boolean;
  maxFileBytes?: number;
  maxFilesScanned?: number;
  timeoutMs?: number;
}

interface SearchMatch {
  line: number;
  column: number;
  text: string;
  matchStart: number;
  matchEnd: number;
  contextBefore: string[];
  contextAfter: string[];
}

interface SearchFileResult {
  file: string;
  matches: SearchMatch[];
}

interface SearchInFilesSuccess {
  ok: true;
  matches: SearchFileResult[];
  totalMatches: number;
  filesScanned: number;
  filesWithMatches: number;
  truncated: boolean;
  stopReason?: string;
  engine: 'rg';
  message: string;
}

type SearchInFilesResult = SearchInFilesSuccess | SearchFailure;

interface RgSubmatch {
  start?: unknown;
  end?: unknown;
}

interface RgEventData {
  path?: unknown;
  lines?: unknown;
  line_number?: unknown;
  submatches?: unknown;
  stats?: { searches?: unknown };
  [key: string]: unknown;
}

interface RgEvent {
  type?: unknown;
  data?: RgEventData;
  [key: string]: unknown;
}

type RegisterChild = (child: import('node:child_process').ChildProcess) => (() => void) | undefined;

function osDirKey(): string {
  if (process.platform === 'win32') return 'win';
  if (process.platform === 'darwin') return 'mac';
  return 'linux';
}

function probeExecutable(candidate: string): boolean {
  try {
    const res = spawnSync(candidate, ['--version'], {
      stdio: 'ignore',
      timeout: 2500,
      windowsHide: true,
    });
    return !res.error && res.status === 0;
  } catch {
    return false;
  }
}

function findRipgrepBinary(): string | null {
  if (process.env.CIBYP_DISABLE_RG === '1') return null;
  const envOverride = process.env.CIBYP_RG_PATH || '';
  if (cachedBin !== undefined && cachedEnvOverride === envOverride) return cachedBin;
  cachedEnvOverride = envOverride;

  const exeName = process.platform === 'win32' ? 'rg.exe' : 'rg';
  const targetDir = `${process.platform}-${process.arch}`;
  const codeossPlatform = `${osDirKey()}-${process.arch}`;
  const candidates: string[] = [];

  if (envOverride) candidates.push(envOverride);

  const roots = [
    ROOT,
    srcPath(),
    process.cwd(),
    process.env.CIBYP_PACKAGED_RESOURCES,
    process.env.CIBYP_PACKAGED_RESOURCES &&
      path.join(process.env.CIBYP_PACKAGED_RESOURCES, 'app.asar.unpacked'),
    process.env.CIBYP_PACKAGED_RESOURCES && path.join(process.env.CIBYP_PACKAGED_RESOURCES, 'app'),
  ].filter((value): value is string => Boolean(value));

  for (const base of roots) {
    candidates.push(path.join(base, 'assets', 'rg', targetDir, exeName));
    candidates.push(path.join(base, 'assets', 'rg', codeossPlatform, exeName));
    candidates.push(
      path.join(
        base,
        'assets',
        'codeoss',
        codeossPlatform,
        'app',
        'node_modules',
        '@vscode',
        'ripgrep-universal',
        'bin',
        targetDir,
        exeName,
      ),
    );
    candidates.push(
      path.join(base, 'node_modules', '@vscode', 'ripgrep-universal', 'bin', targetDir, exeName),
    );
    candidates.push(path.join(base, 'node_modules', '@vscode', 'ripgrep', 'bin', exeName));
  }

  if (process.env.CIBYP_USER_DATA) {
    candidates.push(
      path.join(
        process.env.CIBYP_USER_DATA,
        'components',
        'codeoss',
        'app',
        'node_modules',
        '@vscode',
        'ripgrep-universal',
        'bin',
        targetDir,
        exeName,
      ),
    );
  }

  for (const file of candidates) {
    try {
      if (fs.existsSync(file) && fs.statSync(file).isFile() && probeExecutable(file)) {
        cachedBin = file;
        return cachedBin;
      }
    } catch {
      /* try next candidate */
    }
  }

  if (probeExecutable(exeName)) {
    cachedBin = exeName;
    return cachedBin;
  }

  cachedBin = null;
  return null;
}

function resetRipgrepCache(): void {
  cachedBin = undefined;
  cachedEnvOverride = undefined;
}

function utf8ByteOffsetToUtf16(str: string, byteOffset: number): number {
  if (!byteOffset || byteOffset <= 0) return 0;
  // Fast path: pure ASCII prefix
  if (Buffer.byteLength(str, 'utf8') === str.length) {
    return Math.min(byteOffset, str.length);
  }
  const buf = Buffer.from(str, 'utf8');
  return buf.subarray(0, Math.min(byteOffset, buf.length)).toString('utf8').length;
}

function stripLineEnding(text: string): string {
  if (!text) return '';
  if (text.endsWith('\r\n')) return text.slice(0, -2);
  if (text.endsWith('\n') || text.endsWith('\r')) return text.slice(0, -1);
  return text;
}

function decodeRgField(field: unknown): string {
  const f = field as { text?: unknown; bytes?: unknown } | null | undefined;
  if (!f) return '';
  if (typeof f.text === 'string') return f.text;
  if (typeof f.bytes === 'string') return Buffer.from(f.bytes, 'base64').toString('utf8');
  return '';
}

function runLocalSearchRg(
  rgBin: string,
  dirPath: unknown,
  pattern: string,
  options: LocalSearchOptions = {},
  registerChild?: RegisterChild,
): Promise<LocalSearchResult | null> {
  const {
    ignoreCase = true,
    maxResults = 200,
    fileOnly = false,
    dirOnly = false,
    regex = false,
    depth = -1,
    includeIgnored = false,
    timeoutMs = 15000,
    maxEntries = 50000,
  } = options;

  // rg --files enumerates files only; delegate directory-inclusive searches to Node worker.
  if (!fileOnly || dirOnly) return Promise.resolve(null);
  if (!dirPath || typeof dirPath !== 'string') {
    return Promise.resolve({ ok: false, error: _t('main.service.search.dirRequired') });
  }

  let searchRegex: RegExp;
  try {
    searchRegex = regex
      ? new RegExp(pattern, ignoreCase ? 'i' : '')
      : globToRegex(pattern, ignoreCase);
  } catch (e) {
    return Promise.resolve({
      ok: false,
      error: `Invalid ${regex ? 'regex' : 'glob'} pattern: ${(e as { message?: unknown }).message}`,
    });
  }

  const cap = Math.max(1, Math.min(2000, Number(maxResults) || 200));
  const hardTimeout = Math.max(1000, Math.min(60000, Number(timeoutMs) || 15000));
  const args = ['--files', '--no-ignore', '--hidden', '--color=never', '--no-messages'];
  if (depth >= 0) args.push('--max-depth', String(depth + 1));
  if (!includeIgnored) {
    for (const dir of DEFAULT_IGNORED_DIRS) {
      args.push('-g', `!${dir}/**`, '-g', `!${dir}`);
    }
  }
  args.push('--', dirPath);

  return new Promise<LocalSearchResult | null>((resolve) => {
    let settled = false;
    let truncated = false;
    let stopReason = '';
    let entriesVisited = 0;
    let buf = '';
    const results: string[] = [];

    const child = spawn(rgBin, args, {
      stdio: ['ignore', 'pipe', 'ignore'],
      windowsHide: true,
    });
    const unregister = registerChild?.(child);

    const finish = (payload: LocalSearchResult | null): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      unregister?.();
      if (child.exitCode === null && child.signalCode === null) {
        try {
          child.kill('SIGKILL');
        } catch {
          /* ignore */
        }
      }
      resolve(payload);
    };

    const timer = setTimeout(() => {
      truncated = true;
      stopReason = 'timeout';
      finish({
        ok: true,
        results,
        count: results.length,
        entriesVisited,
        truncated,
        stopReason,
        engine: 'rg',
      });
    }, hardTimeout);
    timer.unref?.();

    const processLine = (line: string): void => {
      if (!line || truncated) return;
      entriesVisited++;
      if (entriesVisited > maxEntries) {
        truncated = true;
        stopReason = 'maxEntries';
        finish({
          ok: true,
          results,
          count: results.length,
          entriesVisited,
          truncated,
          stopReason,
          engine: 'rg',
        });
        return;
      }
      const full = path.resolve(line);
      if (searchRegex.test(path.basename(full))) {
        results.push(full);
        if (results.length >= cap) {
          truncated = true;
          stopReason = 'maxResults';
          finish({
            ok: true,
            results,
            count: results.length,
            entriesVisited,
            truncated,
            stopReason,
            engine: 'rg',
          });
        }
      }
    };

    child.stdout!.setEncoding('utf8');
    child.stdout!.on('data', (chunk: string) => {
      if (settled) return;
      buf += chunk;
      let start = 0;
      for (;;) {
        const nl = buf.indexOf('\n', start);
        if (nl === -1) break;
        const line =
          nl > start && buf.charCodeAt(nl - 1) === 13
            ? buf.slice(start, nl - 1)
            : buf.slice(start, nl);
        processLine(line);
        if (settled) return;
        start = nl + 1;
      }
      buf = start > 0 ? buf.slice(start) : buf;
    });

    child.once('error', () => finish(null));
    child.once('close', (code) => {
      if (settled) return;
      if (buf) processLine(stripLineEnding(buf));
      if (settled) return;
      if (code !== 0 && code !== 1 && results.length === 0) {
        finish(null);
        return;
      }
      finish({
        ok: true,
        results,
        count: results.length,
        entriesVisited,
        truncated,
        ...(stopReason ? { stopReason } : {}),
        engine: 'rg',
      });
    });
  });
}

function runSearchInFilesRg(
  rgBin: string,
  paths: unknown,
  pattern: unknown,
  options: SearchInFilesOptions = {},
  registerChild?: RegisterChild,
): Promise<SearchInFilesResult | null> {
  if (!Array.isArray(paths) || paths.length === 0) {
    return Promise.resolve({ ok: false, error: _t('main.service.search.pathsRequired') });
  }
  if (!pattern || typeof pattern !== 'string') {
    return Promise.resolve({ ok: false, error: _t('main.service.search.patternRequired') });
  }
  const pathList = paths as unknown[];

  const {
    isRegex = false,
    ignoreCase = true,
    include = '',
    exclude = '',
    encoding = '',
    maxResults = 500,
    contextLines = 0,
    multiline = false,
    includeIgnored = false,
    maxFileBytes = 2 * 1024 * 1024,
    maxFilesScanned = 5000,
    timeoutMs = 25000,
  } = options;

  // Explicit legacy encodings (e.g. gbk, shift_jis) fall back to Node worker + iconv-lite.
  if (encoding) return Promise.resolve(null);

  if (isRegex) {
    try {
      new RegExp(pattern, (ignoreCase ? 'i' : '') + (multiline ? 'gm' : 'g'));
    } catch (e) {
      return Promise.resolve({
        ok: false,
        error: `Invalid regex pattern: ${(e as { message?: unknown }).message}`,
      });
    }
  }

  const includeGlobs = include
    ? String(include)
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
    : [];
  const excludeGlobs = exclude
    ? String(exclude)
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
    : [];
  const includeRegexes = includeGlobs.map((g) => globToRegex(g, true));
  const excludeRegexes = excludeGlobs.map((g) => globToRegex(g, true));

  const validPaths: string[] = [];
  let filesSkippedLarge = 0;
  for (const p of pathList) {
    if (!p || typeof p !== 'string') continue;
    try {
      const stat = fs.statSync(p);
      if (stat.isDirectory()) {
        validPaths.push(p);
      } else if (stat.isFile()) {
        const ext = path.extname(p).slice(1).toLowerCase();
        if (BINARY_EXTS.has(ext)) continue;
        const base = path.basename(p);
        if (includeRegexes.length > 0 && !includeRegexes.some((re) => re.test(base))) continue;
        if (excludeRegexes.length > 0 && excludeRegexes.some((re) => re.test(base))) continue;
        if (stat.size === 0) continue;
        if (stat.size > maxFileBytes) {
          filesSkippedLarge++;
          continue;
        }
        validPaths.push(p);
      }
    } catch {
      /* skip invalid path */
    }
  }

  const formatResult = (
    results: SearchFileResult[],
    totalMatches: number,
    filesScanned: number,
    filesWithMatches: number,
    truncated: boolean,
    stopReason: string,
  ): SearchInFilesSuccess => {
    const skippedNote =
      filesSkippedLarge > 0
        ? _t('main.service.search.skippedLarge', { count: filesSkippedLarge })
        : '';
    const truncNote = truncated
      ? stopReason === 'timeout'
        ? _t('main.service.search.truncTimeout')
        : _t('main.service.search.trunc')
      : '';
    return {
      ok: true,
      matches: results,
      totalMatches,
      filesScanned,
      filesWithMatches,
      truncated,
      ...(stopReason ? { stopReason } : {}),
      engine: 'rg',
      message: _t('main.service.search.summary', {
        matches: totalMatches,
        files: filesWithMatches,
        scanned: filesScanned,
        skipped: skippedNote,
        trunc: truncNote,
      }),
    };
  };

  if (validPaths.length === 0) {
    return Promise.resolve(formatResult([], 0, 0, 0, false, ''));
  }

  const cap = Math.max(1, Math.min(2000, Number(maxResults) || 500));
  const ctxLines = Math.max(0, Math.min(10, Number(contextLines) || 0));
  const hardTimeout = Math.max(1000, Math.min(60000, Number(timeoutMs) || 25000));

  const args = [
    '--json',
    '--no-ignore',
    '--hidden',
    '--color=never',
    '--no-messages',
    '--max-filesize',
    String(maxFileBytes),
  ];
  if (!isRegex) args.push('--fixed-strings');
  if (ignoreCase) args.push('--ignore-case');
  else args.push('--case-sensitive');
  if (multiline) args.push('--multiline');
  if (ctxLines > 0) args.push('-C', String(ctxLines));
  if (!includeIgnored) {
    for (const dir of DEFAULT_IGNORED_DIRS) {
      args.push('-g', `!${dir}/**`, '-g', `!${dir}`);
    }
  }
  args.push('--iglob', BINARY_GLOB);
  for (const g of includeGlobs) args.push('--iglob', g);
  for (const g of excludeGlobs) args.push('--iglob', '!' + g);
  args.push('-e', pattern, '--', ...validPaths);

  return new Promise<SearchInFilesResult | null>((resolve) => {
    let settled = false;
    let truncated = false;
    let stopReason = '';
    let totalMatches = 0;
    let filesScanned = 0;
    let filesWithMatches = 0;
    let buf = '';
    const results: SearchFileResult[] = [];

    // Per-file state between ripgrep's `begin` and `end` JSON events.
    let currentFile = '';
    let currentLineMap: Map<number, string> | null = null;
    let currentMatches: SearchMatch[] | null = null;

    const flushFile = (): void => {
      if (!currentFile || !currentMatches || currentMatches.length === 0) {
        currentFile = '';
        currentLineMap = null;
        currentMatches = null;
        return;
      }
      if (ctxLines > 0 && currentLineMap) {
        for (const m of currentMatches) {
          for (let l = Math.max(1, m.line - ctxLines); l < m.line; l++) {
            const text = currentLineMap.get(l);
            if (text !== undefined) m.contextBefore.push(clipLine(text, 300));
          }
          for (let l = m.line + 1; l <= m.line + ctxLines; l++) {
            const text = currentLineMap.get(l);
            if (text !== undefined) m.contextAfter.push(clipLine(text, 300));
          }
        }
      }
      filesWithMatches++;
      results.push({ file: currentFile, matches: currentMatches });
      currentFile = '';
      currentLineMap = null;
      currentMatches = null;
    };

    const child = spawn(rgBin, args, {
      stdio: ['ignore', 'pipe', 'ignore'],
      windowsHide: true,
    });
    const unregister = registerChild?.(child);

    const finish = (payload: SearchInFilesResult | null): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      unregister?.();
      if (child.exitCode === null && child.signalCode === null) {
        try {
          child.kill('SIGKILL');
        } catch {
          /* ignore */
        }
      }
      resolve(payload);
    };

    const timer = setTimeout(() => {
      flushFile();
      truncated = true;
      stopReason = 'timeout';
      finish(
        formatResult(
          results,
          totalMatches,
          Math.max(filesScanned, filesWithMatches),
          filesWithMatches,
          truncated,
          stopReason,
        ),
      );
    }, hardTimeout);
    timer.unref?.();

    const handleEvent = (line: string): void => {
      if (!line || settled) return;
      let ev: RgEvent;
      try {
        ev = JSON.parse(line) as RgEvent;
      } catch {
        return;
      }
      if (ev.type === 'begin') {
        flushFile();
        currentFile = path.resolve(decodeRgField(ev.data?.path));
        currentLineMap = ctxLines > 0 ? new Map() : null;
        currentMatches = [];
      } else if (ev.type === 'context') {
        if (currentLineMap && typeof ev.data?.line_number === 'number') {
          const text = stripLineEnding(decodeRgField(ev.data.lines));
          currentLineMap.set(ev.data.line_number, text);
        }
      } else if (ev.type === 'match') {
        if (!currentFile) {
          currentFile = path.resolve(decodeRgField(ev.data?.path));
          currentLineMap = ctxLines > 0 ? new Map() : null;
          currentMatches = [];
        }
        const rawText = decodeRgField(ev.data?.lines);
        const lineNo = Number(ev.data?.line_number) || 1;
        const submatches = Array.isArray(ev.data?.submatches) ? ev.data.submatches : [];
        if (multiline) {
          const splitLines = stripLineEnding(rawText).split(/\r?\n/);
          if (currentLineMap) {
            for (let i = 0; i < splitLines.length; i++) {
              currentLineMap.set(lineNo + i, splitLines[i]);
            }
          }
          for (const sub of submatches) {
            if (totalMatches >= cap) {
              flushFile();
              truncated = true;
              stopReason = 'maxResults';
              finish(
                formatResult(
                  results,
                  totalMatches,
                  Math.max(filesScanned, filesWithMatches),
                  filesWithMatches,
                  truncated,
                  stopReason,
                ),
              );
              return;
            }
            const subMatch = sub as RgSubmatch | null | undefined;
            const startUtf16 = utf8ByteOffsetToUtf16(rawText, Number(subMatch?.start) || 0);
            const endUtf16 = utf8ByteOffsetToUtf16(rawText, Number(subMatch?.end) || 0);
            const before = rawText.slice(0, startUtf16);
            const newlineCount = (before.match(/\n/g) || []).length;
            const lastNl = before.lastIndexOf('\n');
            const col0 = lastNl === -1 ? startUtf16 : startUtf16 - lastNl - 1;
            const hitLineText = splitLines[newlineCount] ?? splitLines[0] ?? '';
            const matchLen = Math.max(0, endUtf16 - startUtf16);
            currentMatches!.push({
              line: lineNo + newlineCount,
              column: col0 + 1,
              text: clipLine(hitLineText),
              matchStart: col0,
              matchEnd: col0 + matchLen,
              contextBefore: [],
              contextAfter: [],
            });
            totalMatches++;
          }
        } else {
          const lineText = stripLineEnding(rawText);
          if (currentLineMap) currentLineMap.set(lineNo, lineText);
          if (totalMatches >= cap) {
            flushFile();
            truncated = true;
            stopReason = 'maxResults';
            finish(
              formatResult(
                results,
                totalMatches,
                Math.max(filesScanned, filesWithMatches),
                filesWithMatches,
                truncated,
                stopReason,
              ),
            );
            return;
          }
          const sub = (submatches[0] as RgSubmatch | undefined) || { start: 0, end: 0 };
          const matchStart = utf8ByteOffsetToUtf16(lineText, Number(sub.start) || 0);
          const matchEnd = utf8ByteOffsetToUtf16(lineText, Number(sub.end) || 0);
          currentMatches!.push({
            line: lineNo,
            column: matchStart + 1,
            text: clipLine(lineText),
            matchStart,
            matchEnd,
            contextBefore: [],
            contextAfter: [],
          });
          totalMatches++;
        }
      } else if (ev.type === 'end') {
        flushFile();
        if (filesWithMatches >= maxFilesScanned) {
          truncated = true;
          stopReason = 'maxFilesScanned';
          finish(
            formatResult(
              results,
              totalMatches,
              Math.max(filesScanned, filesWithMatches),
              filesWithMatches,
              truncated,
              stopReason,
            ),
          );
        }
      } else if (ev.type === 'summary') {
        const searches = Number(ev.data?.stats?.searches);
        if (Number.isFinite(searches) && searches >= 0) filesScanned = searches;
      }
    };

    child.stdout!.setEncoding('utf8');
    child.stdout!.on('data', (chunk: string) => {
      if (settled) return;
      buf += chunk;
      let start = 0;
      for (;;) {
        const nl = buf.indexOf('\n', start);
        if (nl === -1) break;
        const line =
          nl > start && buf.charCodeAt(nl - 1) === 13
            ? buf.slice(start, nl - 1)
            : buf.slice(start, nl);
        handleEvent(line);
        if (settled) return;
        start = nl + 1;
      }
      buf = start > 0 ? buf.slice(start) : buf;
    });

    child.once('error', () => finish(null));
    child.once('close', (code) => {
      if (settled) return;
      if (buf) handleEvent(stripLineEnding(buf));
      if (settled) return;
      flushFile();
      // Exit code 2 indicates regex syntax unsupported by Rust regex (e.g. lookahead/backref)
      // or an error: fall back cleanly to the Node worker.
      if (code !== 0 && code !== 1) {
        finish(null);
        return;
      }
      finish(
        formatResult(
          results,
          totalMatches,
          Math.max(filesScanned, filesWithMatches),
          filesWithMatches,
          truncated,
          stopReason,
        ),
      );
    });
  });
}

export { findRipgrepBinary, resetRipgrepCache, runLocalSearchRg, runSearchInFilesRg };
