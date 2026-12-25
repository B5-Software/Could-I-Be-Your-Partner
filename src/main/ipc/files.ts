/* SPDX-License-Identifier: GPL-3.0-or-later; Copyright (c) 2026 B5-Software */
'use strict';
const { t: _t } = require('../../shared/i18n.cjs');

const { FileSearchService } = require('../services/file-search-service') as {
  FileSearchService: new (workerEntry?: string) => FileSearchServiceLike;
};
const { decodeEditableText } = require('../file-encoding') as {
  decodeEditableText: (buf: Buffer, encoding: string, eol: string) => DecodedEditableText;
};

type IpcListener = (...args: never[]) => unknown;

interface IpcMainLike {
  handle(channel: string, listener: IpcListener): unknown;
}

interface DecodedEditableText {
  ok: true;
  content: string;
  encoding: string;
  eol: string;
  bom?: boolean;
}

interface FileWriteOptions {
  expectedContent?: string;
  encoding?: string | null;
  eol?: string | null;
  preserveLineEndings?: boolean;
  bom?: boolean;
  exclusive?: boolean;
  [key: string]: unknown;
}

interface ConvertFileEncodingOptions {
  encoding?: unknown;
  eol?: unknown;
}

interface FileSearchServiceLike {
  localSearch(dirPath: string, pattern: string, options: Record<string, unknown>): Promise<unknown>;
  searchInFiles(
    paths: unknown,
    pattern: string,
    options: Record<string, unknown>,
  ): Promise<unknown>;
  dispose(): void;
}

interface FilesIpcSettings {
  agent?: { restrictDiskScan?: boolean; [key: string]: unknown };
  [key: string]: unknown;
}

interface FilesIpcDeps {
  ipcMain: IpcMainLike;
  fs: typeof import('node:fs');
  normalizeEncodingName: (name: unknown) => string;
  detectEolFromBuffer: (buf: Buffer) => string;
  detectFileEncoding: (filePath: string) => { encoding: string; eol: string; buf: Buffer };
  writeTextFileWithEncoding: (
    filePath: string,
    content: unknown,
    options?: FileWriteOptions | null,
  ) => { encoding: string; eol: string };
  path: typeof import('node:path');
  readTextWithEncoding: (filePath: string) => string;
  getSettings?: () => FilesIpcSettings;
  searchWorkerEntry?: string;
  isLazyWorkspace?: ((dirPath: string) => unknown) | null;
}

function registerFilesIpc({
  ipcMain,
  fs,
  normalizeEncodingName,
  detectEolFromBuffer,
  detectFileEncoding,
  writeTextFileWithEncoding,
  path,
  readTextWithEncoding,
  getSettings = () => ({}),
  searchWorkerEntry,
  isLazyWorkspace = null,
}: FilesIpcDeps) {
  const fileSearchService = new FileSearchService(searchWorkerEntry);
  // ---- IPC: File Operations ----
  ipcMain.handle('fs:readFile', (_, filePath: string, encoding?: string | null) => {
    try {
      if (encoding) {
        const buf = fs.readFileSync(filePath);
        const encName = normalizeEncodingName(encoding);
        return decodeEditableText(buf, encName, detectEolFromBuffer(buf));
      }
      // 自动检测编码 + 换行模式
      const info = detectFileEncoding(filePath);
      return decodeEditableText(info.buf, info.encoding, info.eol);
    } catch (e) {
      return { ok: false, error: (e as Error).message };
    }
  });
  ipcMain.handle(
    'fs:writeFile',
    (_, filePath: string, content: unknown, options: FileWriteOptions = {}) => {
      try {
        if (typeof options?.expectedContent === 'string') {
          const info = detectFileEncoding(filePath);
          const disk = decodeEditableText(info.buf, info.encoding, info.eol);
          if (
            disk.content !== options.expectedContent ||
            disk.encoding !== options.encoding ||
            !!disk.bom !== !!options.bom
          )
            return { ok: false, error: _t('v3.bridge.5356c4dc') };
        }
        const dir = path.dirname(filePath);
        if (dir && !fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
        const meta = writeTextFileWithEncoding(filePath, content, options);
        return { ok: true, encoding: meta.encoding, eol: meta.eol };
      } catch (e) {
        return { ok: false, error: (e as Error).message };
      }
    },
  );
  ipcMain.handle(
    'fs:createFile',
    (_, filePath: string, content: unknown, options: FileWriteOptions = {}) => {
      try {
        const dir = path.dirname(filePath);
        if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
        const meta = writeTextFileWithEncoding(filePath, content || '', options);
        return { ok: true, encoding: meta.encoding, eol: meta.eol };
      } catch (e) {
        return { ok: false, error: (e as Error).message };
      }
    },
  );
  // 获取文件编码与换行模式
  ipcMain.handle('fs:getFileInfo', (_, filePath?: string) => {
    try {
      if (!filePath || !fs.existsSync(filePath))
        return { ok: false, error: _t('main.ipc.files.notFound') };
      const stat = fs.statSync(filePath);
      const info = detectFileEncoding(filePath);
      return {
        ok: true,
        encoding: info.encoding,
        eol: info.eol,
        size: stat.size,
        exists: true,
      };
    } catch (e) {
      return { ok: false, error: (e as Error).message };
    }
  });
  ipcMain.handle('fs:presentableFile', async (_, filePath: string) => {
    try {
      const stat = await fs.promises.stat(filePath);
      if (!stat.isFile()) return { ok: false, error: 'A regular file is required' };
      return { ok: true, size: stat.size, location: 'host' };
    } catch (error) {
      return { ok: false, error: (error as Error).message };
    }
  });
  // 转换文件编码与换行模式（至少指定 encoding 或 eol 之一）
  ipcMain.handle(
    'fs:convertFileEncoding',
    (_, filePath: string, options: ConvertFileEncodingOptions = {}) => {
      try {
        if (!filePath || !fs.existsSync(filePath))
          return { ok: false, error: _t('main.ipc.files.notFound') };
        const encoding = options && options.encoding ? String(options.encoding) : '';
        const eol = options && options.eol ? String(options.eol).toLowerCase() : '';
        if (!encoding && !eol) return { ok: false, error: _t('main.ipc.files.needEncodingOrEol') };
        const info = detectFileEncoding(filePath);
        const iconv = require('iconv-lite');
        const content = iconv.decode(info.buf, info.encoding);
        const meta = writeTextFileWithEncoding(filePath, content, {
          encoding: encoding || info.encoding,
          eol: eol || info.eol,
        });
        return {
          ok: true,
          from: { encoding: info.encoding, eol: info.eol },
          to: { encoding: meta.encoding, eol: meta.eol },
        };
      } catch (e) {
        return { ok: false, error: (e as Error).message };
      }
    },
  );
  ipcMain.handle('fs:deleteFile', (_, filePath: string) => {
    try {
      fs.unlinkSync(filePath);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e as Error).message };
    }
  });
  ipcMain.handle('fs:moveFile', (_, src: string, dest: string, options: FileWriteOptions = {}) => {
    try {
      if (options?.exclusive && fs.existsSync(dest))
        return { ok: false, error: _t('v3.code.exists') };
      const dir = path.dirname(dest);
      if (dir && !fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      fs.renameSync(src, dest);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e as Error).message };
    }
  });
  ipcMain.handle('fs:copyFile', (_, src: string, dest: string) => {
    try {
      const dir = path.dirname(dest);
      if (dir && !fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      fs.copyFileSync(src, dest);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e as Error).message };
    }
  });
  ipcMain.handle('fs:listDirectory', (_, dirPath: string) => {
    try {
      const entries = fs.readdirSync(dirPath, { withFileTypes: true });
      return {
        ok: true,
        entries: entries.map((e) => ({
          name: e.name,
          isDirectory: e.isDirectory(),
          isFile: e.isFile(),
        })),
      };
    } catch (e) {
      if (
        e &&
        (e as { code?: string }).code === 'ENOENT' &&
        typeof isLazyWorkspace === 'function' &&
        isLazyWorkspace(dirPath)
      ) {
        return { ok: true, entries: [] };
      }
      return { ok: false, error: (e as Error).message };
    }
  });
  ipcMain.handle('fs:makeDirectory', (_, dirPath: string) => {
    try {
      fs.mkdirSync(dirPath, { recursive: true });
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e as Error).message };
    }
  });
  ipcMain.handle('fs:deleteDirectory', (_, dirPath: string) => {
    try {
      fs.rmSync(dirPath, { recursive: true, force: true });
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e as Error).message };
    }
  });
  ipcMain.handle(
    'fs:localSearch',
    async (_, dirPath: string, pattern: string, options: Record<string, unknown> = {}) => {
      const restrictDiskScan = getSettings()?.agent?.restrictDiskScan !== false;
      return fileSearchService.localSearch(dirPath, pattern, {
        ...options,
        restrictDiskScan,
      });
    },
  );

  // ---- IPC: searchInFiles (grep-style content search, isolated in child process) ----
  ipcMain.handle(
    'fs:searchInFiles',
    async (_, paths: unknown, pattern: string, options: Record<string, unknown> = {}) => {
      const restrictDiskScan = getSettings()?.agent?.restrictDiskScan !== false;
      return fileSearchService.searchInFiles(paths, pattern, {
        ...options,
        restrictDiskScan,
      });
    },
  );

  return {
    dispose: () => fileSearchService.dispose(),
  };
}
export = registerFilesIpc;
