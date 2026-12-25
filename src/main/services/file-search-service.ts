/* SPDX-License-Identifier: GPL-3.0-or-later; Copyright (c) 2026 B5-Software */
'use strict';
const { t: _t } = require('../../shared/i18n.cjs') as {
  t: (key: string, params?: Record<string, unknown>) => string;
};

const { fork } = require('node:child_process') as typeof import('node:child_process');
import type { ChildProcess } from 'node:child_process';
const path: typeof import('node:path') = require('node:path');
const { isBroadScanPath, isBroadScanTarget, RESTRICT_SCAN_ERROR } =
  require('./file-search-worker') as {
    isBroadScanPath: (targetPath: unknown) => boolean;
    isBroadScanTarget: (directory: unknown) => boolean;
    RESTRICT_SCAN_ERROR: string;
  };

const WORKER_SCRIPT = path.join(__dirname, 'file-search-worker.js');

interface FileSearchOptions {
  engine?: string;
  timeoutMs?: number;
  restrictDiskScan?: boolean;
  [key: string]: unknown;
}
interface FileSearchResult {
  ok: boolean;
  error?: string;
  code?: string;
  blocked?: boolean;
  [key: string]: unknown;
}
interface LocalSearchArgs {
  dirPath: string;
  pattern: string;
  options: FileSearchOptions;
}
interface SearchInFilesArgs {
  paths: unknown;
  pattern: string;
  options: FileSearchOptions;
}
interface RipgrepModule {
  findRipgrepBinary(): string | null;
  runLocalSearchRg(
    bin: string,
    dirPath: string,
    pattern: string,
    options: FileSearchOptions,
    registerChild: (child: ChildProcess) => () => boolean,
  ): Promise<FileSearchResult>;
  runSearchInFilesRg(
    bin: string,
    paths: unknown,
    pattern: string,
    options: FileSearchOptions,
    registerChild: (child: ChildProcess) => () => boolean,
  ): Promise<FileSearchResult>;
}

/**
 * Isolated runner for fs:localSearch and fs:searchInFiles so heavy directory
 * traversals and content scans never stall Electron's main process or renderer.
 * Prefers ripgrep (rg) when available (avoiding Node worker fork overhead and
 * gaining SIMD multi-core scanning), transparently falling back to the Node
 * child worker for unsupported options (legacy encodings, JS-only regexes,
 * directory-inclusive localSearch, or environments without rg).
 */
class FileSearchService {
  declare workerEntry: string;
  declare pending: Map<number, (result: FileSearchResult) => void>;
  declare activeChildren: Set<ChildProcess>;
  declare seq: number;
  declare disposed: boolean;

  constructor(workerEntry: string = WORKER_SCRIPT) {
    this.workerEntry = workerEntry;
    this.pending = new Map();
    this.activeChildren = new Set();
    this.seq = 0;
    this.disposed = false;
  }

  _registerChild(child: ChildProcess) {
    this.activeChildren.add(child);
    return () => this.activeChildren.delete(child);
  }

  async _tryRipgrep(
    action: 'localSearch' | 'searchInFiles',
    args: LocalSearchArgs | SearchInFilesArgs,
    options: FileSearchOptions,
  ): Promise<FileSearchResult | null> {
    if (this.disposed) return { ok: false, error: _t('main.service.search.closed') };
    if (options?.engine === 'node') return null;
    const rg = require('./ripgrep-search') as RipgrepModule;
    const bin = rg.findRipgrepBinary();
    if (!bin) return null;
    if (this.pending.size >= 4) {
      return { ok: false, code: 'FILE_SEARCH_BUSY', error: _t('main.service.search.busy') };
    }
    const id = ++this.seq;
    let cancelled = false;
    let activeChild: ChildProcess | null = null;
    this.pending.set(id, () => {
      cancelled = true;
      if (activeChild && activeChild.exitCode === null && activeChild.signalCode === null) {
        try {
          activeChild.kill('SIGKILL');
        } catch {
          /* ignore */
        }
      }
    });
    const registerChild = (child: ChildProcess) => {
      activeChild = child;
      return this._registerChild(child);
    };
    try {
      const result =
        action === 'localSearch'
          ? await rg.runLocalSearchRg(
              bin,
              (args as LocalSearchArgs).dirPath,
              args.pattern,
              args.options,
              registerChild,
            )
          : await rg.runSearchInFilesRg(
              bin,
              (args as SearchInFilesArgs).paths,
              args.pattern,
              args.options,
              registerChild,
            );
      if (cancelled) return { ok: false, error: _t('main.service.search.closed') };
      return result;
    } finally {
      this.pending.delete(id);
    }
  }

  _runInWorker(action: string, args: unknown, timeoutMs?: number): Promise<FileSearchResult> {
    if (this.disposed)
      return Promise.resolve({ ok: false, error: _t('main.service.search.closed') });
    if (this.pending.size >= 4)
      return Promise.resolve({
        ok: false,
        code: 'FILE_SEARCH_BUSY',
        error: _t('main.service.search.busy'),
      });
    return new Promise((resolve) => {
      const worker = fork(this.workerEntry, ['--cibyp-file-search-worker'], {
        execArgv: [],
        stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
        windowsHide: true,
        env: process.versions.electron
          ? { ...process.env, ELECTRON_RUN_AS_NODE: '1' }
          : process.env,
      } as import('node:child_process').ForkOptions);
      const id = ++this.seq;
      const hardTimeout = Math.max(2000, Math.min(65000, Number(timeoutMs) || 20000)) + 2000;
      const finish = (result: FileSearchResult) => {
        if (!this.pending.delete(id)) return;
        clearTimeout(timer);
        if (worker.exitCode === null && worker.signalCode === null) worker.kill('SIGKILL');
        resolve(result);
      };
      const fail = (error: string) => finish({ ok: false, code: 'FILE_SEARCH_WORKER', error });
      const timer = setTimeout(
        () =>
          finish({
            ok: false,
            code: 'FILE_SEARCH_TIMEOUT',
            error: _t('main.service.search.timeout'),
          }),
        hardTimeout,
      );
      timer.unref?.();
      this.pending.set(id, finish);
      worker.once('exit', (code, signal) =>
        fail(_t('main.service.search.workerExit', { code: signal || code || 'closed' })),
      );
      worker.on('error', (error) =>
        fail(_t('main.service.search.workerError', { error: error.message })),
      );
      worker.on('message', (msg: { id?: number; result: FileSearchResult }) => {
        if (msg?.id === id) finish(msg.result);
      });
      try {
        worker.send({ id, action, args }, (error) => {
          if (error) fail(error.message);
        });
      } catch (err) {
        fail((err as Error).message);
      }
    });
  }

  async localSearch(
    dirPath: string,
    pattern: string,
    options: FileSearchOptions = {},
  ): Promise<FileSearchResult> {
    const restrictDiskScan = options.restrictDiskScan !== false;
    if (restrictDiskScan && isBroadScanTarget(dirPath)) {
      return { ok: false, blocked: true, error: RESTRICT_SCAN_ERROR };
    }
    const opts = { ...options, restrictDiskScan };
    const fast = await this._tryRipgrep('localSearch', { dirPath, pattern, options: opts }, opts);
    if (fast) return fast;
    return this._runInWorker(
      'localSearch',
      { dirPath, pattern, options: opts },
      options.timeoutMs || 15000,
    );
  }

  async searchInFiles(
    paths: unknown,
    pattern: string,
    options: FileSearchOptions = {},
  ): Promise<FileSearchResult> {
    const restrictDiskScan = options.restrictDiskScan !== false;
    if (restrictDiskScan && Array.isArray(paths)) {
      for (const p of paths) {
        if (typeof p === 'string' && isBroadScanTarget(p)) {
          return { ok: false, blocked: true, error: RESTRICT_SCAN_ERROR };
        }
      }
    }
    const opts = { ...options, restrictDiskScan };
    const fast = await this._tryRipgrep('searchInFiles', { paths, pattern, options: opts }, opts);
    if (fast) return fast;
    return this._runInWorker(
      'searchInFiles',
      { paths, pattern, options: opts },
      options.timeoutMs || 25000,
    );
  }

  dispose() {
    this.disposed = true;
    for (const finish of [...this.pending.values()]) {
      finish({ ok: false, error: _t('main.service.search.closed') });
    }
    this.pending.clear();
    for (const child of [...this.activeChildren]) {
      try {
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      } catch {
        /* ignore */
      }
    }
    this.activeChildren.clear();
  }
}

export { FileSearchService, isBroadScanPath, RESTRICT_SCAN_ERROR };
