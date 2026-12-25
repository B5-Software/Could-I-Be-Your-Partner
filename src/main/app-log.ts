/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 * Copyright (c) 2026 B5-Software
 *
 * This file is part of Could I Be Your Partner.
 *
 * 持久化日志 + 崩溃记录：支持日志级别过滤、自定义目录、单文件/总量上限、
 * 自动轮转覆盖、敏感凭据脱敏、渲染进程日志采集与诊断包导出。
 */

'use strict';

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

interface LoggingConfig {
  enabled: boolean;
  level: string;
  dir: string;
  maxFileSizeMB: number;
  maxTotalSizeMB: number;
  maxFiles: number;
  autoOverwrite: boolean;
  captureRenderer: boolean;
}

type LogFileKind = 'main' | 'tui' | 'backend' | 'other';

interface LogFileInfo {
  name: string;
  path: string;
  size: number;
  mtimeMs: number;
  active: boolean;
  kind: LogFileKind;
}

interface Originals {
  log: (...args: unknown[]) => void;
  info: (...args: unknown[]) => void;
  warn: (...args: unknown[]) => void;
  error: (...args: unknown[]) => void;
  debug: (...args: unknown[]) => void;
}

interface LoggingInitOptions {
  logDir?: string;
  app?: { getPath(name: string): string };
  config?: unknown;
  crashDir?: string;
}

interface ClientLogEntry {
  level?: unknown;
  source?: unknown;
  message?: unknown;
  stack?: unknown;
  url?: unknown;
  line?: unknown;
  [key: string]: unknown;
}

interface AppendClientLogResult {
  ok: boolean;
  skipped?: boolean;
  throttled?: boolean;
  filtered?: boolean;
  deduplicated?: boolean;
}

interface LoggingStatus {
  config: LoggingConfig;
  effectiveDir: string;
  defaultDir: string;
  currentLogFile: string;
  totalBytes: number;
  fileCount: number;
  pausedByLimit: boolean;
  files: LogFileInfo[];
}

interface ReadTailOptions {
  file?: string;
  lines?: number;
  level?: string;
  search?: string;
}

interface ReadTailResult {
  lines: string[];
  totalMatched: number;
  file: string;
}

interface CrashRecord {
  ts: number;
  source: string;
  message: string;
  stack: string;
  extra: unknown;
  [key: string]: unknown;
}

interface CrashRecordInput {
  source?: unknown;
  message?: unknown;
  stack?: unknown;
  extra?: unknown;
  [key: string]: unknown;
}

interface DumpFileInfo {
  path: string;
  size: number;
  mtimeMs: number;
}

const MAX_CRASH_RECORDS = 20;
const LEVEL_RANK: Record<string, number> = { debug: 10, info: 20, warn: 30, error: 40 };

const DEFAULT_LOGGING_CONFIG: LoggingConfig = {
  enabled: true,
  level: 'info',
  dir: '',
  maxFileSizeMB: 10,
  maxTotalSizeMB: 100,
  maxFiles: 20,
  autoOverwrite: true,
  captureRenderer: true,
};

let defaultLogDir = '';
let logDir = '';
let crashDir = '';
let currentLogFile = '';
let currentBytes = 0;
let installed = false;
let originals: Originals | null = null;
let pausedByLimit = false;
let config: LoggingConfig = { ...DEFAULT_LOGGING_CONFIG };
let clientWriteWindowStart = 0;
let clientWriteCount = 0;
let lastClientKey = '';
let lastClientAt = 0;

function ensureDir(dir: string): void {
  try {
    fs.mkdirSync(dir, { recursive: true });
  } catch {
    /* ignore */
  }
}

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
}

function normalizeLoggingConfig(raw: unknown = {}): LoggingConfig {
  const src: Record<string, unknown> =
    raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const level = String(src.level || DEFAULT_LOGGING_CONFIG.level).toLowerCase();
  const dirStr = typeof src.dir === 'string' ? src.dir.trim() : '';
  return {
    enabled: src.enabled !== false,
    level: Object.hasOwn(LEVEL_RANK, level) ? level : DEFAULT_LOGGING_CONFIG.level,
    dir: dirStr ? path.resolve(dirStr) : '',
    maxFileSizeMB: clampInt(src.maxFileSizeMB, 1, 200, DEFAULT_LOGGING_CONFIG.maxFileSizeMB),
    maxTotalSizeMB: clampInt(src.maxTotalSizeMB, 10, 2048, DEFAULT_LOGGING_CONFIG.maxTotalSizeMB),
    maxFiles: clampInt(src.maxFiles, 1, 200, DEFAULT_LOGGING_CONFIG.maxFiles),
    autoOverwrite: src.autoOverwrite !== false,
    captureRenderer: src.captureRenderer !== false,
  };
}

function dateStamp(): string {
  const d = new Date();
  const pad = (n: number): string => String(n).padStart(2, '0');
  const ms = String(d.getMilliseconds()).padStart(3, '0');
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}-${ms}`;
}

function redactText(input: unknown): string {
  let text = String(input ?? '');
  text = text
    .replace(/\b(Bearer\s+)[A-Za-z0-9._~+/=-]{12,}/gi, '$1***')
    .replace(/\b(sk-[A-Za-z0-9_-]{12,})\b/g, 'sk-***')
    .replace(
      /([?&](?:api[_-]?key|token|access_token|key|password|passphrase|secret)=)[^&\s"']+/gi,
      '$1***',
    )
    .replace(
      /("(?:api[_-]?key|apiKey|password|passphrase|secret|privateKey|mnemonic|accessToken|refreshToken)"\s*:\s*")[^"]+(")/gi,
      '$1***$2',
    );
  return text;
}

function listDirLogFiles(targetDir: string = logDir): LogFileInfo[] {
  if (!targetDir) return [];
  let names: string[] = [];
  try {
    names = fs.readdirSync(targetDir);
  } catch {
    return [];
  }
  const out: LogFileInfo[] = [];
  for (const name of names) {
    if (!name.endsWith('.log')) continue;
    const full = path.join(targetDir, name);
    try {
      const st = fs.lstatSync(full);
      if (!st.isFile()) continue;
      const kind: LogFileKind = name.startsWith('main-')
        ? 'main'
        : name.startsWith('tui-')
          ? 'tui'
          : name === 'backend.log'
            ? 'backend'
            : 'other';
      out.push({
        name,
        path: full,
        size: st.size,
        mtimeMs: st.mtimeMs,
        active: full === currentLogFile,
        kind,
      });
    } catch {
      /* ignore */
    }
  }
  out.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return out;
}

function enforceRetention(): void {
  if (!logDir) return;
  try {
    const maxTotalBytes = config.maxTotalSizeMB * 1024 * 1024;
    const allFiles = listDirLogFiles(logDir);
    const mainFiles = allFiles.filter((f) => f.kind === 'main');
    let totalBytes = allFiles.reduce((sum, f) => sum + f.size, 0);

    if (!config.autoOverwrite) {
      pausedByLimit = totalBytes >= maxTotalBytes;
      return;
    }

    pausedByLimit = false;
    // Remove excess main log files beyond maxFiles (oldest first, never active)
    if (mainFiles.length > config.maxFiles) {
      for (const item of mainFiles.slice(config.maxFiles)) {
        if (item.active) continue;
        try {
          fs.unlinkSync(item.path);
          totalBytes = Math.max(0, totalBytes - item.size);
        } catch {
          /* ignore */
        }
      }
    }

    // Remove oldest inactive log files if total directory size still exceeds cap
    if (totalBytes > maxTotalBytes) {
      const oldestFirst = listDirLogFiles(logDir)
        .filter((f) => !f.active)
        .sort((a, b) => a.mtimeMs - b.mtimeMs);
      for (const item of oldestFirst) {
        if (totalBytes <= maxTotalBytes) break;
        try {
          fs.unlinkSync(item.path);
          totalBytes = Math.max(0, totalBytes - item.size);
        } catch {
          /* ignore */
        }
      }
    }
  } catch {
    /* ignore */
  }
}

function openLogFile(reason?: string): void {
  if (!logDir) return;
  ensureDir(logDir);
  currentLogFile = path.join(logDir, `main-${dateStamp()}.log`);
  try {
    currentBytes = fs.existsSync(currentLogFile) ? fs.statSync(currentLogFile).size : 0;
  } catch {
    currentBytes = 0;
  }
  enforceRetention();
  if (reason && config.enabled && !pausedByLimit) {
    writeRawLine('INFO', `[app-log] log opened (${reason})`);
  }
}

function rotateIfNeeded(): void {
  if (!currentLogFile) {
    openLogFile('reopen');
    return;
  }
  const maxFileBytes = config.maxFileSizeMB * 1024 * 1024;
  if (currentBytes >= maxFileBytes) {
    if (!config.autoOverwrite) {
      const files = listDirLogFiles(logDir);
      const totalBytes = files.reduce((sum, f) => sum + f.size, 0);
      if (
        files.filter((f) => f.kind === 'main').length >= config.maxFiles ||
        totalBytes >= config.maxTotalSizeMB * 1024 * 1024
      ) {
        pausedByLimit = true;
        return;
      }
    }
    openLogFile('rotate');
  }
}

function formatArg(a: unknown): string {
  if (a === null) return 'null';
  if (a === undefined) return 'undefined';
  if (typeof a === 'string') return a;
  if (a instanceof Error) return a.stack || `${a.name}: ${a.message}`;
  if (typeof a === 'object') {
    try {
      return JSON.stringify(a);
    } catch {
      return String(a);
    }
  }
  return String(a);
}

function writeRawLine(level: string, text: string): void {
  if (!logDir || !currentLogFile) return;
  try {
    const ts = new Date().toISOString();
    const safe = redactText(text).replace(/\r\n/g, '\n');
    const line = `[${ts}] [${level}] ${safe}\n`;
    fs.appendFileSync(currentLogFile, line, 'utf8');
    currentBytes += Buffer.byteLength(line);
  } catch {
    /* never break logging callers */
  }
}

function shouldLog(level: unknown): boolean {
  if (!config.enabled || pausedByLimit) return false;
  const rank = LEVEL_RANK[String(level || 'info').toLowerCase()] ?? LEVEL_RANK.info;
  const minRank = LEVEL_RANK[config.level] ?? LEVEL_RANK.info;
  return rank >= minRank;
}

function writeLine(level: string, args: unknown[]): void {
  if (!logDir || !shouldLog(level)) return;
  try {
    rotateIfNeeded();
    if (pausedByLimit) return;
    let msg = '';
    try {
      msg = args.map(formatArg).join(' ');
    } catch {
      msg = '[unformattable]';
    }
    writeRawLine(String(level).toUpperCase(), msg);
    if (currentBytes >= config.maxFileSizeMB * 1024 * 1024) {
      enforceRetention();
    }
  } catch {
    /* never break logging callers */
  }
}

function appendClientLog(entry: ClientLogEntry = {}): AppendClientLogResult {
  if (!logDir || !config.enabled || !config.captureRenderer || pausedByLimit) {
    return { ok: true, skipped: true };
  }
  const now = Date.now();
  if (now - clientWriteWindowStart > 1000) {
    clientWriteWindowStart = now;
    clientWriteCount = 0;
  }
  if (++clientWriteCount > 120) return { ok: true, throttled: true };

  const level = String(entry.level || 'error').toLowerCase();
  if (!shouldLog(level)) return { ok: true, filtered: true };
  const source = String(entry.source || 'renderer')
    .slice(0, 40)
    .replace(/[^\w.-]/g, '_');
  const message = String(entry.message || '').slice(0, 4000);
  const stack = entry.stack ? `\n${String(entry.stack).slice(0, 4000)}` : '';
  const dedupKey = `${level}:${message.trim().slice(0, 300)}`;
  if (!stack && dedupKey === lastClientKey && now - lastClientAt < 250) {
    return { ok: true, deduplicated: true };
  }
  lastClientKey = dedupKey;
  lastClientAt = now;
  const loc = entry.url
    ? ` (${String(entry.url).slice(0, 200)}${entry.line ? `:${entry.line}` : ''})`
    : '';
  writeLine(level.toUpperCase(), [`[${source}] ${message}${loc}${stack}`]);
  return { ok: true };
}

function install(): void {
  if (installed) return;
  installed = true;
  const saved: Originals = {
    log: console.log.bind(console),
    info: console.info.bind(console),
    warn: console.warn.bind(console),
    error: console.error.bind(console),
    debug: console.debug.bind(console),
  };
  originals = saved;
  console.log = (...a: unknown[]) => {
    saved.log(...a);
    writeLine('INFO', a);
  };
  console.info = (...a: unknown[]) => {
    saved.info(...a);
    writeLine('INFO', a);
  };
  console.warn = (...a: unknown[]) => {
    saved.warn(...a);
    writeLine('WARN', a);
  };
  console.error = (...a: unknown[]) => {
    saved.error(...a);
    writeLine('ERROR', a);
  };
  console.debug = (...a: unknown[]) => {
    saved.debug(...a);
    writeLine('DEBUG', a);
  };
}

function initLogging(options: LoggingInitOptions = {}): void {
  const baseDir =
    options.logDir || (options.app ? path.join(options.app.getPath('userData'), 'logs') : '');
  if (!baseDir) return;
  defaultLogDir = path.resolve(baseDir);
  config = normalizeLoggingConfig(options.config || {});
  pausedByLimit = false;
  logDir = config.dir || defaultLogDir;
  crashDir = options.crashDir || path.join(path.dirname(defaultLogDir), 'data', 'crash');
  ensureDir(logDir);
  ensureDir(crashDir);
  install();
  openLogFile('boot');
  writeLine('INFO', [
    '[app-log] logging initialized',
    `pid=${process.pid}`,
    `platform=${process.platform}`,
    `electron=${process.versions.electron || '-'}`,
  ]);
}

function configure(nextRaw: unknown = {}): LoggingStatus {
  const prevDir = logDir;
  config = normalizeLoggingConfig({
    ...config,
    ...(nextRaw && typeof nextRaw === 'object' ? (nextRaw as Record<string, unknown>) : {}),
  });
  const targetDir = config.dir || defaultLogDir;
  if (targetDir && targetDir !== prevDir) {
    ensureDir(targetDir);
    logDir = targetDir;
    pausedByLimit = false;
    openLogFile('reconfigure-dir');
  } else {
    enforceRetention();
  }
  return getStatus();
}

function currentLogPath(): string {
  return currentLogFile;
}

function getConfig(): LoggingConfig {
  return { ...config };
}

function getDefaultLogDir(): string {
  return defaultLogDir;
}

function isPausedByLimit(): boolean {
  return pausedByLimit;
}

function getStatus(): LoggingStatus {
  const files = listDirLogFiles(logDir);
  const totalBytes = files.reduce((sum, f) => sum + f.size, 0);
  return {
    config: { ...config },
    effectiveDir: logDir,
    defaultDir: defaultLogDir,
    currentLogFile,
    totalBytes,
    fileCount: files.length,
    pausedByLimit,
    files,
  };
}

function readTail({
  file = '',
  lines = 250,
  level = 'all',
  search = '',
}: ReadTailOptions = {}): ReadTailResult {
  const n = Math.max(1, Math.min(2000, Number(lines) || 250));
  const wantedLevel = String(level || 'all').toLowerCase();
  const minRank =
    wantedLevel !== 'all' && Object.hasOwn(LEVEL_RANK, wantedLevel) ? LEVEL_RANK[wantedLevel] : 0;
  const query = String(search || '')
    .trim()
    .toLowerCase();

  let targetPaths: string[] = [];
  if (file) {
    const safeName = path.basename(String(file));
    const resolved = path.join(logDir, safeName);
    if (path.dirname(resolved) === logDir && fs.existsSync(resolved)) {
      targetPaths = [resolved];
    }
  } else {
    targetPaths = listDirLogFiles(logDir)
      .filter((f) => f.kind === 'main')
      .slice(0, 3)
      .reverse()
      .map((f) => f.path);
  }

  const out: string[] = [];
  for (const filePath of targetPaths) {
    let text = '';
    try {
      const st = fs.statSync(filePath);
      const maxRead = 2 * 1024 * 1024;
      if (st.size > maxRead) {
        const fd = fs.openSync(filePath, 'r');
        try {
          const buf = Buffer.alloc(maxRead);
          const bytes = fs.readSync(fd, buf, 0, maxRead, st.size - maxRead);
          text = buf.slice(0, bytes).toString('utf8');
        } finally {
          fs.closeSync(fd);
        }
      } else {
        text = fs.readFileSync(filePath, 'utf8');
      }
    } catch {
      continue;
    }
    for (const rawLine of text.split('\n')) {
      if (!rawLine) continue;
      if (minRank > 0) {
        const m = /^\[[^\]]+\]\s+\[(DEBUG|INFO|WARN|ERROR)\]/i.exec(rawLine);
        const lineRank = m ? LEVEL_RANK[m[1].toLowerCase()] || LEVEL_RANK.info : LEVEL_RANK.info;
        if (lineRank < minRank) continue;
      }
      if (query && !rawLine.toLowerCase().includes(query)) continue;
      out.push(rawLine);
    }
  }
  return {
    lines: out.slice(-n),
    totalMatched: out.length,
    file: file ? path.basename(String(file)) : path.basename(currentLogFile || ''),
  };
}

function tailLines(count: number = 400): string {
  return readTail({ lines: count }).lines.join('\n');
}

function clearLogs({ keepActive = true }: { keepActive?: boolean } = {}): {
  removedFiles: number;
  freedBytes: number;
} {
  if (!logDir) return { removedFiles: 0, freedBytes: 0 };
  let removedFiles = 0;
  let freedBytes = 0;
  for (const item of listDirLogFiles(logDir)) {
    if (item.active && keepActive) continue;
    try {
      fs.unlinkSync(item.path);
      removedFiles++;
      freedBytes += item.size;
    } catch {
      /* ignore */
    }
  }
  if (currentLogFile && fs.existsSync(currentLogFile)) {
    try {
      const prevSize = fs.statSync(currentLogFile).size;
      fs.truncateSync(currentLogFile, 0);
      freedBytes += prevSize;
      currentBytes = 0;
      writeRawLine('INFO', '[app-log] logs cleared by user');
    } catch {
      /* ignore */
    }
  }
  pausedByLimit = false;
  return { removedFiles, freedBytes };
}

function buildExportPayload({
  file = '',
  maxBytes = 8 * 1024 * 1024,
}: { file?: string; maxBytes?: number } = {}): { filename: string; content: string } {
  const header = [
    '=== Could I Be Your Partner Diagnostic Logs ===',
    `Exported At: ${new Date().toISOString()}`,
    `Platform: ${process.platform} (${os.release()}) / ${process.arch}`,
    `Node: ${process.versions.node} | Electron: ${process.versions.electron || '-'}`,
    `Log Dir: ${logDir}`,
    `Config: ${JSON.stringify({ ...config, dir: config.dir || '(default)' })}`,
    '',
  ].join('\n');

  const chunks = [header];
  let budget = Math.max(64 * 1024, maxBytes - Buffer.byteLength(header));
  const files = file
    ? listDirLogFiles(logDir).filter((f) => f.name === path.basename(String(file)))
    : listDirLogFiles(logDir).slice(0, 10);

  for (const item of files) {
    if (budget <= 0) break;
    chunks.push(`\n----- FILE: ${item.name} (${item.size} bytes) -----\n`);
    try {
      let content = '';
      if (item.size > budget) {
        const fd = fs.openSync(item.path, 'r');
        try {
          const buf = Buffer.alloc(budget);
          const bytes = fs.readSync(fd, buf, 0, budget, item.size - budget);
          content = '[...truncated older lines...]\n' + buf.slice(0, bytes).toString('utf8');
        } finally {
          fs.closeSync(fd);
        }
      } else {
        content = fs.readFileSync(item.path, 'utf8');
      }
      const safe = redactText(content);
      chunks.push(safe);
      budget -= Buffer.byteLength(safe);
    } catch (err) {
      chunks.push(`[Failed to read ${item.name}: ${(err as { message?: unknown }).message}]\n`);
    }
  }

  const crashes = readCrashRecords(0);
  if (crashes.length) {
    chunks.push('\n----- RECENT CRASH RECORDS -----\n');
    chunks.push(redactText(JSON.stringify(crashes.slice(-10), null, 2)) + '\n');
  }

  return {
    filename: `cibyp-logs-${dateStamp()}.log`,
    content: chunks.join(''),
  };
}

function writeCrashRecord(record: CrashRecordInput = {}): CrashRecord {
  const entry: CrashRecord = {
    ts: Date.now(),
    source: (record.source || 'unknown') as string,
    message: (record.message || '') as string,
    stack: (record.stack || '') as string,
    extra: record.extra || null,
  };
  try {
    ensureDir(crashDir);
    const file = path.join(crashDir, 'crashes.json');
    let list: CrashRecord[];
    try {
      const parsed: unknown = JSON.parse(fs.readFileSync(file, 'utf8'));
      list = Array.isArray(parsed) ? (parsed as CrashRecord[]) : [];
    } catch {
      list = [];
    }
    list.push(entry);
    if (list.length > MAX_CRASH_RECORDS) list = list.slice(-MAX_CRASH_RECORDS);
    fs.writeFileSync(file, JSON.stringify(list, null, 2), 'utf8');
    fs.writeFileSync(
      path.join(crashDir, 'last-crash.json'),
      JSON.stringify(entry, null, 2),
      'utf8',
    );
  } catch {
    /* ignore */
  }
  writeLine('ERROR', [`[crash] ${entry.source}: ${entry.message}`]);
  return entry;
}

function readCrashRecords(sinceMs: number = 0): CrashRecord[] {
  try {
    const file = path.join(crashDir, 'crashes.json');
    const list: unknown = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!Array.isArray(list)) return [];
    return (list as unknown[]).filter((r): r is CrashRecord => {
      if (!r) return false;
      const ts = (r as { ts?: unknown }).ts;
      return typeof ts === 'number' && ts > sinceMs;
    });
  } catch {
    return [];
  }
}

function clearCrashRecords(): void {
  try {
    fs.writeFileSync(path.join(crashDir, 'crashes.json'), '[]', 'utf8');
    try {
      fs.unlinkSync(path.join(crashDir, 'last-crash.json'));
    } catch {
      /* ignore */
    }
  } catch {
    /* ignore */
  }
}

function listDumpFiles(dumpDir: string): DumpFileInfo[] {
  const out: DumpFileInfo[] = [];
  const dirs: string[] = [];
  for (const dir of [dumpDir, crashDir]) {
    if (dir && !dirs.includes(dir)) dirs.push(dir);
  }
  for (const dir of dirs) {
    let names: string[] = [];
    try {
      names = fs.readdirSync(dir);
    } catch {
      continue;
    }
    for (const name of names) {
      if (!/\.(dmp|dump|heapsnapshot)$/i.test(name)) continue;
      const full = path.join(dir, name);
      try {
        const st = fs.statSync(full);
        if (st.isFile()) out.push({ path: full, size: st.size, mtimeMs: st.mtimeMs });
      } catch {
        /* ignore */
      }
    }
  }
  out.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return out;
}

function getLogDir(): string {
  return logDir;
}
function getCrashDir(): string {
  return crashDir;
}
function flush(): void {
  /* appendFileSync flushes synchronously */
}
const listLogFiles = (): LogFileInfo[] => listDirLogFiles(logDir);

export {
  DEFAULT_LOGGING_CONFIG,
  normalizeLoggingConfig,
  redactText,
  initLogging,
  configure,
  getConfig,
  getDefaultLogDir,
  getStatus,
  isPausedByLimit,
  listLogFiles,
  readTail,
  clearLogs,
  buildExportPayload,
  appendClientLog,
  currentLogPath,
  tailLines,
  writeCrashRecord,
  readCrashRecords,
  clearCrashRecords,
  listDumpFiles,
  getLogDir,
  getCrashDir,
  flush,
};
