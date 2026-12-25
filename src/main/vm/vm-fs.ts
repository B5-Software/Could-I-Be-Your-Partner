/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 * Copyright (c) 2026 B5-Software
 *
 * This file is part of Could I Be Your Partner.
 *
 * VM 文件系统路由层：运行位置=虚拟机时，所有文件类工具操作都作用于虚拟机内的文件。
 *
 * 与 fs:* IPC 处理器的返回结构严格一致（调用方无感）：
 *   readFile / writeFile / createFile / getFileInfo / convertFileEncoding /
 *   deleteFile / moveFile / copyFile / listDirectory / makeDirectory / deleteDirectory /
 *   localSearch / searchInFiles / readFileBase64 / saveUploadedFile
 *
 * 路径约定：
 *   - 宿主路径（如 D:\...\Documents\Could-I-Be-Your-Partner\abc\a.py）→ VM 内 /workspace/abc/a.py
 *   - 已是 VM 路径（/workspace/... 等）→ 原样使用
 * 编码/换行语义复用宿主同款实现（file-encoding 的 detectEncodingName / detectEolFromBuffer /
 * normalizeEncodingName + iconv-lite），保证两个位置行为一致。
 */

'use strict';

const path = require('path') as typeof import('path');

const fileEncoding = require('../file-encoding') as typeof import('../file-encoding');

interface IconvModule {
  encodingExists(encoding: string): boolean;
  decode(buf: Buffer, encoding: string): string;
  encode(text: string, encoding: string, options?: { addBOM?: boolean }): Buffer;
}

interface VmSftpStat {
  size?: number;
  mtime?: number | null;
  mode?: number;
  isDirectory(): boolean;
  isFile(): boolean;
}

interface VmSftpDirEntry {
  filename: string;
  attrs?: {
    isDirectory?: () => boolean;
    isFile?: () => boolean;
  };
}

interface VmSftp {
  readFile(path: string): Promise<Buffer>;
  writeFile(path: string, data: Buffer, options?: { flag?: string }): Promise<unknown>;
  stat(path: string): Promise<VmSftpStat>;
  readdir(path: string): Promise<VmSftpDirEntry[]>;
  fastPut(hostPath: string, vmPath: string): Promise<unknown>;
}

interface VmExecResult {
  ok: boolean;
  stdout: string;
  stderr: string;
}

interface VmInstance {
  state?: string;
  sftp(): Promise<VmSftp>;
  exec(command: string, options?: { timeoutMs?: number }): Promise<VmExecResult>;
}

interface VmService {
  instance?: VmInstance | null;
  runtime: { vm: { workspaceMount?: string } };
  workspaceRoot?: string | null;
  extraHostRoots?: string[] | null;
  _externMounts?: Iterable<[string, string]> | null;
  toHostPath(path: string): string | null;
}

type ResolveVmPathResult =
  | { ok: true; vm: string; mapped: 'vm' | 'root'; error?: undefined }
  | { ok: false; error: string; vm?: undefined; mapped?: undefined };

interface VmFsOptions {
  vmService?: VmService;
  guestPaths?: boolean;
}

interface WriteFileOptions {
  encoding?: string | null;
  eol?: string | null;
  preserveLineEndings?: boolean;
  bom?: boolean;
  exclusive?: boolean;
  expectedContent?: string;
}

interface ConvertEncodingOptions {
  encoding?: string | null;
  eol?: string | null;
}

interface LocalSearchOptions {
  ignoreCase?: boolean;
  maxResults?: number;
  fileOnly?: boolean;
  dirOnly?: boolean;
  regex?: boolean;
  depth?: number;
  includeIgnored?: boolean;
  restrictDiskScan?: boolean;
}

interface SearchInFilesOptions {
  ignoreCase?: boolean;
  isRegex?: boolean;
  regex?: boolean;
  maxResults?: number;
  include?: string | null;
  exclude?: string | null;
  contextLines?: number;
  includeIgnored?: boolean;
  restrictDiskScan?: boolean;
}

interface VmSearchMatchItem {
  line: number;
  column: number;
  text: string;
  contextBefore: string[];
  contextAfter: string[];
}

interface VmPathModule {
  isUnder(root: unknown, p: unknown, options?: { caseInsensitive?: boolean }): boolean;
  relUnder(root: unknown, p: unknown): string | null;
  isVmPath(p: unknown, opts?: { mount?: string | null; vmRoots?: unknown }): boolean;
}

const B64_RE = /^[A-Za-z0-9+/=\s]+$/;

function shellQuote(s: unknown): string {
  return `'${String(s).replace(/'/g, `'\\''`)}'`;
}

class VmFs {
  declare vmService: VmService;
  declare guestPaths: boolean;

  /** @param {object} opts { vmService, guestPaths (explicit guest picker) } */
  constructor(opts: VmFsOptions = {}) {
    this.vmService = opts.vmService as VmService;
    this.guestPaths = opts.guestPaths === true;
  }

  // ---------------------------------------------------------------- 基础

  get instance(): VmInstance {
    const inst = this.vmService && this.vmService.instance;
    if (!inst || inst.state !== 'ready') {
      const e: Error & { code?: string } = new Error(
        '虚拟机未就绪（运行位置=虚拟机，但 VM 不可用）',
      );
      e.code = 'VM_NOT_READY';
      throw e;
    }
    return inst;
  }

  /**
   * 宿主路径 → VM 路径（严格映射）。
   * - 已是 VM 路径 → 原样返回
   * - 命中映射根（工作区根/额外宿主根/外部挂载）→ 映射后的 VM 路径
   * - 其余宿主路径 → 返回原路径（调用方负责报错；不要用它做写操作）
   */
  toVm(p: unknown): string {
    const s = String(p || '');
    if (!s) return s;
    if (this.isVmPath(s)) return s;
    const mapped = this.mapHostToVm(s);
    if (mapped) return mapped;
    return s;
  }

  /** 严格解析写/删目标：无法映射到 VM 时返回 { ok:false }（避免误写到 guest 根） */
  resolveVmPath(
    hostOrVmPath: unknown,
    { forWrite = false }: { forWrite?: boolean } = {},
  ): ResolveVmPathResult {
    const raw = String(hostOrVmPath || '');
    const s = raw.replace(/\\/g, '/');
    if (!s) return { ok: false, error: '路径为空' };
    if (this.guestPaths && (!raw.startsWith('/') || raw.startsWith('//') || raw.includes('\0'))) {
      return { ok: false, error: 'VM file picker requires an absolute guest path' };
    }
    if (!/^[A-Za-z]:|^[/\\]{2}/.test(raw) && this.isVmPath(s))
      return { ok: true, vm: path.posix.normalize(s), mapped: 'vm' };
    const mapped = this.mapHostToVm(s);
    if (mapped) {
      if (
        forWrite &&
        mapped ===
          ((this.vmService.runtime && this.vmService.runtime.vm.workspaceMount) || '/workspace')
      ) {
        return { ok: false, error: '目标是目录而不是文件: ' + s };
      }
      return { ok: true, vm: mapped, mapped: 'root' };
    }
    return { ok: false, error: '路径不在虚拟机映射范围内（该目录未挂载进虚拟机）: ' + s };
  }

  /** VM 路径 → 宿主路径（宿主镜像用；映射不到返回 null） */
  toHost(p: string): string | null {
    try {
      return this.vmService.toHostPath(p);
    } catch {
      return null;
    }
  }

  /** 该路径是否应按"VM 内路径"处理（统一判定，见 vm-paths.js） */
  isVmPath(p: unknown): boolean {
    const s = String(p || '');
    if (!s.startsWith('/')) return false;
    // An explicit guest picker must not reinterpret / or a guest home directory
    // as an identically named path on a POSIX host.
    if (this.guestPaths) return true;
    const paths = require('./vm-paths') as VmPathModule;
    // 1) 命中宿主映射根（工作区/额外宿主根/外部挂载）→ 必为宿主路径，
    //    即使文件尚不存在（POSIX 上新建文件不能落到"不存在就当 VM 路径"的兜底里）
    try {
      for (const [hostRoot] of this.mappingRoots()) {
        if (paths.isUnder(hostRoot, s)) return false;
      }
    } catch {
      /* ignore */
    }
    const mount =
      (this.vmService && this.vmService.runtime && this.vmService.runtime.vm.workspaceMount) ||
      '/workspace';
    const vmRoots: string[] = [];
    try {
      if (this.vmService && this.vmService._externMounts) {
        for (const [, v] of this.vmService._externMounts) vmRoots.push(v);
      }
    } catch {
      /* ignore */
    }
    return paths.isVmPath(s, { mount, vmRoots });
  }

  /**
   * 宿主根清单（用于宿主路径 → VM 路径映射）：工作区根 + 额外宿主根 + 外部挂载。
   * @returns {Array<[string, string]>} [[宿主根, VM 挂载点], ...]，宿主根已 resolve
   */
  mappingRoots(): Array<[string, string]> {
    const roots: Array<[string, string]> = [];
    try {
      const mount =
        (this.vmService.runtime && this.vmService.runtime.vm.workspaceMount) || '/workspace';
      const wsRoot = this.vmService.workspaceRoot;
      if (wsRoot) roots.push([path.resolve(wsRoot), mount]);
      for (const extra of this.vmService.extraHostRoots || []) {
        if (extra && path.resolve(extra) !== path.resolve(wsRoot as string)) {
          const root = path.resolve(extra);
          const identity = require('node:crypto')
            .createHash('sha256')
            .update(process.platform === 'win32' ? root.toLowerCase() : root)
            .digest('hex')
            .slice(0, 12);
          roots.push([root, mount + '/_external/_root-' + identity]);
        }
      }
      if (this.vmService._externMounts) {
        for (const [h, v] of this.vmService._externMounts) roots.push([path.resolve(h), v]);
      }
    } catch {
      /* ignore */
    }
    return roots.reverse().sort((a, b) => b[0].length - a[0].length);
  }

  /** 宿主路径 → VM 路径（仅映射，不做 IO）；未命中返回 null */
  mapHostToVm(p: unknown): string | null {
    const paths = require('./vm-paths') as VmPathModule;
    for (const [h, v] of this.mappingRoots()) {
      const rel = paths.relUnder(h, p);
      if (rel === null) continue;
      return rel ? `${v}/${rel}` : v;
    }
    return null;
  }

  async sftp(): Promise<VmSftp> {
    return this.instance.sftp();
  }

  async exec(cmd: string, timeoutMs = 60000): Promise<VmExecResult> {
    // 统一 UTF-8：guest 内 unzip/tar/grep 等在 C locale 下会把中文文件名写成乱码（实测踩坑）
    return this.instance.exec(`export LANG=C.UTF-8 LC_ALL=C.UTF-8; ${cmd}`, { timeoutMs });
  }

  // ---------------------------------------------------------------- 读

  async readBuffer(filePath: unknown): Promise<Buffer> {
    const sftp = await this.sftp();
    const target = this.resolveVmPath(filePath);
    if (!target.ok) throw new Error(target.error);
    return sftp.readFile(target.vm);
  }

  /**
   * 宿主路径 → VM 路径映射（仅命中已知根：工作区根/额外宿主根 + 外部挂载目录）。未命中返回 { ok:false }。
   * forWrite=true 时不允许把"根目录本身"当文件；forWrite=false（目录/读）时允许。
   */
  mapVmTarget(
    hostOrVmPath: unknown,
    { forWrite = false }: { forWrite?: boolean } = {},
  ): ResolveVmPathResult {
    return this.resolveVmPath(hostOrVmPath, { forWrite });
  }

  strictPath(raw: unknown, options?: { forWrite?: boolean }): string {
    const target = this.resolveVmPath(raw, options);
    if (!target.ok) throw new Error(target.error);
    return target.vm;
  }

  /** 配置的 VM 挂载点（默认 /workspace） */
  mountRoot(): string {
    return (
      (this.vmService && this.vmService.runtime && this.vmService.runtime.vm.workspaceMount) ||
      '/workspace'
    );
  }

  async writeBuffer(filePath: unknown, buf: Buffer): Promise<string> {
    const t = this.mapVmTarget(filePath, { forWrite: true });
    if (!t.ok) throw new Error(t.error + '；请在 Code 模式打开该工作区（会自动挂载进虚拟机）');
    const sftp = await this.sftp();
    await this.exec(`mkdir -p ${shellQuote(path.posix.dirname(t.vm))}`, 20000);
    await sftp.writeFile(t.vm, buf);
    return t.vm;
  }

  async exists(filePath: unknown): Promise<boolean> {
    const r = await this.exec(
      `test -e ${shellQuote(this.strictPath(filePath))} && echo yes || echo no`,
      20000,
    );
    return r.stdout.trim() === 'yes';
  }

  async stat(
    filePath: unknown,
  ): Promise<{
    size: number | undefined;
    isDirectory: boolean;
    isFile: boolean;
    mtimeMs: number;
    mode: number | undefined;
  } | null> {
    const vm = this.strictPath(filePath);
    const sftp = await this.sftp();
    try {
      const st = await sftp.stat(vm);
      return {
        size: st.size,
        isDirectory: st.isDirectory(),
        isFile: st.isFile(),
        mtimeMs: (st.mtime || 0) * 1000,
        mode: st.mode,
      };
    } catch {
      return null;
    }
  }

  /** fs:readFile 语义 */
  async readFile(
    filePath: unknown,
    encoding?: string | null,
  ): Promise<
    | { ok: true; content: string; encoding: string; eol: string; bom?: boolean }
    | { ok: false; error: string }
  > {
    try {
      const buf = await this.readBuffer(filePath);
      const enc = encoding
        ? fileEncoding.normalizeEncodingName(encoding)
        : fileEncoding.detectEncodingName(buf);
      return fileEncoding.decodeEditableText(buf, enc, fileEncoding.detectEolFromBuffer(buf));
    } catch (e) {
      return { ok: false, error: '虚拟机文件读取失败: ' + (e as Error).message };
    }
  }

  /** fs:readFileBase64 语义 */
  async readFileBase64(filePath: unknown) {
    try {
      const buf = await this.readBuffer(filePath);
      const ext = path.posix.extname(this.toVm(filePath)).toLowerCase();
      const mimeMap: Record<string, string> = {
        '.png': 'image/png',
        '.jpg': 'image/jpeg',
        '.jpeg': 'image/jpeg',
        '.gif': 'image/gif',
        '.webp': 'image/webp',
        '.bmp': 'image/bmp',
        '.svg': 'image/svg+xml',
      };
      const mime = mimeMap[ext] || 'application/octet-stream';
      return { ok: true, data: `data:${mime};base64,${buf.toString('base64')}`, mime };
    } catch (e) {
      return { ok: false, error: '虚拟机文件读取失败: ' + (e as Error).message };
    }
  }

  // ---------------------------------------------------------------- 写

  /**
   * 编码/换行处理：与宿主 writeTextFileWithEncoding 等价（缺省沿用 VM 内现有文件的编码/换行）。
   */
  async _encodeForWrite(
    filePath: unknown,
    content: unknown,
    options: WriteFileOptions = {},
  ): Promise<{ buf: Buffer; encoding: string; eol: string }> {
    const iconv = require('iconv-lite') as IconvModule;
    let encoding =
      options && options.encoding ? fileEncoding.normalizeEncodingName(options.encoding) : '';
    let eol = options && options.eol ? String(options.eol).toLowerCase() : '';
    if (!encoding || !eol) {
      try {
        const existing = await this.readBuffer(filePath);
        if (!encoding) encoding = fileEncoding.detectEncodingName(existing) || 'utf-8';
        if (!eol) eol = fileEncoding.detectEolFromBuffer(existing) || 'lf';
      } catch {
        /* 新文件 */
      }
    }
    if (!encoding) encoding = 'utf-8';
    if (!eol) eol = 'lf';
    let text = String(content == null ? '' : content);
    if (!options?.preserveLineEndings) {
      text = text.replace(/\r\n?|\n/g, eol === 'crlf' ? '\r\n' : eol === 'cr' ? '\r' : '\n');
    }
    const buf = iconv.encodingExists(encoding)
      ? iconv.encode(text, encoding, { addBOM: options?.bom === true })
      : Buffer.from(text, 'utf8');
    return { buf, encoding, eol };
  }

  /** fs:writeFile 语义 */
  async writeFile(filePath: unknown, content: unknown, options: WriteFileOptions = {}) {
    try {
      if (typeof options?.expectedContent === 'string') {
        const previous = await this.readFile(filePath);
        if (
          !previous?.ok ||
          previous.content !== options.expectedContent ||
          !!previous.bom !== !!options.bom
        )
          return { ok: false, error: require('../../shared/i18n.cjs').t('v3.bridge.5356c4dc') };
      }
      const { buf, encoding, eol } = await this._encodeForWrite(filePath, content, options);
      await this.writeBuffer(filePath, buf);
      return { ok: true, encoding, eol };
    } catch (e) {
      return { ok: false, error: '虚拟机文件写入失败: ' + (e as Error).message };
    }
  }

  /** fs:createFile 语义（自动建目录） */
  async createFile(filePath: unknown, content: unknown, options: WriteFileOptions = {}) {
    try {
      const vm = this.strictPath(filePath, { forWrite: true });
      await this.exec(`mkdir -p ${shellQuote(path.posix.dirname(vm))}`, 20000);
      if (options?.exclusive) {
        const { buf, encoding, eol } = await this._encodeForWrite(filePath, content || '', options);
        await (await this.sftp()).writeFile(vm, buf, { flag: 'wx' });
        return { ok: true, encoding, eol };
      }
      return await this.writeFile(filePath, content || '', options);
    } catch (e) {
      return { ok: false, error: '虚拟机文件创建失败: ' + (e as Error).message };
    }
  }

  /** fs:getFileInfo 语义 */
  async presentableFile(filePath: unknown) {
    try {
      const stat = await this.stat(filePath);
      if (!stat?.isFile) return { ok: false, error: 'A regular file is required' };
      return { ok: true, size: stat.size, location: 'vm' };
    } catch (error) {
      return { ok: false, error: (error as Error).message };
    }
  }

  async getFileInfo(filePath: unknown) {
    try {
      const buf = await this.readBuffer(filePath);
      const st = await this.stat(filePath);
      return {
        ok: true,
        encoding: fileEncoding.detectEncodingName(buf),
        eol: fileEncoding.detectEolFromBuffer(buf),
        size: st ? st.size : buf.length,
        exists: true,
      };
    } catch (e) {
      return { ok: false, error: '文件不存在（虚拟机内）: ' + (e as Error).message };
    }
  }

  /** fs:convertFileEncoding 语义（读 VM → 转码 → 写回 VM） */
  async convertFileEncoding(filePath: unknown, options: ConvertEncodingOptions = {}) {
    try {
      const encoding = options && options.encoding ? String(options.encoding) : '';
      const eol = options && options.eol ? String(options.eol).toLowerCase() : '';
      if (!encoding && !eol) return { ok: false, error: '至少需要指定 encoding 或 eol 之一' };
      const buf = await this.readBuffer(filePath);
      const from = {
        encoding: fileEncoding.detectEncodingName(buf),
        eol: fileEncoding.detectEolFromBuffer(buf),
      };
      const iconv = require('iconv-lite') as IconvModule;
      const content = iconv.decode(buf, from.encoding);
      const meta = await this._encodeForWrite(filePath, content, {
        encoding: encoding || from.encoding,
        eol: eol || from.eol,
      });
      await this.writeBuffer(filePath, meta.buf);
      return { ok: true, from, to: { encoding: meta.encoding, eol: meta.eol } };
    } catch (e) {
      return { ok: false, error: '虚拟机文件转码失败: ' + (e as Error).message };
    }
  }

  // ---------------------------------------------------------------- 目录与删除

  async deleteFile(filePath: unknown) {
    try {
      const t = this.resolveVmPath(filePath);
      if (!t.ok) throw new Error(t.error);
      const mount =
        (this.vmService.runtime && this.vmService.runtime.vm.workspaceMount) || '/workspace';
      if (t.vm === mount || t.vm === '/') throw new Error('拒绝删除挂载根目录: ' + t.vm);
      const r = await this.exec(`rm -f ${shellQuote(t.vm)}`);
      if (!r.ok) throw new Error(r.stderr || 'rm 失败');
      return { ok: true };
    } catch (e) {
      return { ok: false, error: '虚拟机删除失败: ' + (e as Error).message };
    }
  }

  async moveFile(src: unknown, dest: unknown, options: { exclusive?: boolean } = {}) {
    try {
      if (options.exclusive && (await this.exists(dest)))
        return { ok: false, error: require('../../shared/i18n.cjs').t('v3.code.exists') };
      const dst = this.resolveVmPath(dest, { forWrite: true });
      if (!dst.ok) throw new Error(dst.error);
      const srcVm = this.strictPath(src);
      const r = await this.exec(
        `mkdir -p ${shellQuote(path.posix.dirname(dst.vm))} && mv -f ${shellQuote(srcVm)} ${shellQuote(dst.vm)}`,
      );
      if (!r.ok) throw new Error(r.stderr || 'mv 失败');
      return { ok: true };
    } catch (e) {
      return { ok: false, error: '虚拟机移动失败: ' + (e as Error).message };
    }
  }

  async copyFile(src: unknown, dest: unknown) {
    try {
      const dst = this.resolveVmPath(dest, { forWrite: true });
      if (!dst.ok) throw new Error(dst.error);
      const srcVm = this.strictPath(src);
      const r = await this.exec(
        `mkdir -p ${shellQuote(path.posix.dirname(dst.vm))} && cp -f ${shellQuote(srcVm)} ${shellQuote(dst.vm)}`,
      );
      if (!r.ok) throw new Error(r.stderr || 'cp 失败');
      return { ok: true };
    } catch (e) {
      return { ok: false, error: '虚拟机复制失败: ' + (e as Error).message };
    }
  }

  async listDirectory(dirPath: unknown) {
    try {
      const vm = this.strictPath(dirPath);
      const sftp = await this.sftp();
      const list = await sftp.readdir(vm);
      return {
        ok: true,
        entries: list.map((it) => {
          const isDir =
            it.attrs && typeof it.attrs.isDirectory === 'function' ? it.attrs.isDirectory() : false;
          const isFile =
            it.attrs && typeof it.attrs.isFile === 'function' ? it.attrs.isFile() : !isDir;
          return { name: it.filename, isDirectory: !!isDir, isFile: !!isFile };
        }),
      };
    } catch (e) {
      return { ok: false, error: '虚拟机目录读取失败: ' + (e as Error).message };
    }
  }

  async makeDirectory(dirPath: unknown) {
    try {
      const t = this.mapVmTarget(dirPath);
      if (!t.ok) throw new Error(t.error);
      const vm = t.vm;
      const r = await this.exec(`mkdir -p ${shellQuote(vm)}`);
      if (!r.ok) throw new Error(r.stderr || 'mkdir 失败');
      return { ok: true };
    } catch (e) {
      return { ok: false, error: '虚拟机建目录失败: ' + (e as Error).message };
    }
  }

  async deleteDirectory(dirPath: unknown) {
    try {
      const t = this.mapVmTarget(dirPath);
      if (!t.ok) throw new Error(t.error);
      const mount =
        (this.vmService.runtime && this.vmService.runtime.vm.workspaceMount) || '/workspace';
      if (t.vm === mount || t.vm === '/') throw new Error('拒绝删除虚拟机根目录: ' + t.vm);
      const r = await this.exec(`rm -rf ${shellQuote(t.vm)}`);
      if (!r.ok) throw new Error(r.stderr || 'rm -rf 失败');
      return { ok: true };
    } catch (e) {
      return { ok: false, error: '虚拟机删目录失败: ' + (e as Error).message };
    }
  }

  // ---------------------------------------------------------------- 搜索

  _isBroadVmPath(vmPath: unknown): boolean {
    const clean = path.posix.normalize(String(vmPath || '/')).replace(/\/+$/, '') || '/';
    return (
      [
        '/',
        '/home',
        '/root',
        '/usr',
        '/etc',
        '/var',
        '/opt',
        '/proc',
        '/sys',
        '/dev',
        '/mnt',
        '/media',
        '/volumes',
      ].includes(clean) || /^\/home\/[^/]+$/.test(clean)
    );
  }

  /** fs:localSearch 语义（在 VM 内按文件名 glob/正则搜索，返回 VM 路径） */
  async localSearch(dirPath: unknown, pattern: unknown, options: LocalSearchOptions = {}) {
    try {
      if (typeof pattern !== 'string' || pattern.length > 4096)
        return { ok: false, error: 'Invalid file search pattern' };
      const {
        ignoreCase = true,
        maxResults = 200,
        fileOnly = false,
        dirOnly = false,
        regex = false,
        depth = -1,
        includeIgnored = false,
        restrictDiskScan = true,
      } = options;
      const globToRegex = (glob: string): string =>
        glob
          .replace(/[.+^${}()|[\]\\]/g, '\\$&')
          .replace(/\*/g, '.*')
          .replace(/\?/g, '.');
      let searchRegex: RegExp;
      try {
        searchRegex = regex
          ? new RegExp(pattern, ignoreCase ? 'i' : '')
          : new RegExp('^' + globToRegex(pattern) + '$', ignoreCase ? 'i' : '');
      } catch (e) {
        return {
          ok: false,
          error: `Invalid ${regex ? 'regex' : 'glob'} pattern: ${(e as Error).message}`,
        };
      }
      const vmDir = this.strictPath(dirPath);
      if (restrictDiskScan && this._isBroadVmPath(vmDir)) {
        return {
          ok: false,
          blocked: true,
          error:
            '已开启「禁止全盘扫描」：不允许直接对系统根目录或用户主目录执行递归搜索。请先用 listDirectory 查看目录结构，再搜索具体小目录。',
        };
      }
      const cap = Math.max(1, Math.min(2000, Math.floor(Number(maxResults)) || 200));
      const depthArg =
        Number.isSafeInteger(Number(depth)) && depth >= 0
          ? ' -maxdepth ' + (Number(depth) + 1)
          : '';
      const typeArg = fileOnly ? ' -type f' : dirOnly ? ' -type d' : '';
      const pruneArg = includeIgnored
        ? ''
        : ' \\( -name node_modules -o -name .git -o -name dist -o -name build -o -name .cache -o -name __pycache__ -o -name .venv \\) -prune -o';
      const nameFilter =
        !regex && pattern && !pattern.includes('/')
          ? ` ${ignoreCase ? '-iname' : '-name'} ${shellQuote(pattern)}`
          : '';
      // JS regular expressions execute in the guest process, including costly
      // patterns. The host only parses bounded matches received over SSH.
      const filter =
        ' | node -e ' +
        shellQuote(
          `const lines = require('node:readline').createInterface({ input: process.stdin });
        const pattern = new RegExp(process.argv[1], process.argv[2]);
        const limit = Number(process.argv[3]);
        let count = 0;
        lines.on('line', line => {
          if (count >= limit) return;
          const file = line.slice(line.indexOf('\\t') + 1);
          if (!pattern.test(file.slice(file.lastIndexOf('/') + 1))) return;
          count++;
          process.stdout.write(line + '\\n', () => {
            if (count === limit) process.exit(0);
          });
          if (count === limit) lines.pause();
        });`,
        ) +
        ' ' +
        shellQuote(searchRegex.source) +
        ' ' +
        shellQuote(searchRegex.flags) +
        ' ' +
        cap;
      const r = await this.exec(
        `find ${shellQuote(vmDir)} -mindepth 1${depthArg}${pruneArg}${typeArg}${nameFilter} -printf '%y\\t%p\\n' 2>/dev/null${filter} | head -n ${cap}`,
        60000,
      );
      if (!r.ok) return { ok: false, error: r.stderr || 'VM filename search failed' };
      const results: string[] = [];
      for (const line of r.stdout.split('\n')) {
        if (!line) continue;
        const [type, full] = line.split('\t');
        if (!full) continue;
        if (fileOnly && type !== 'f') continue;
        if (dirOnly && type !== 'd') continue;
        results.push(full);
        if (results.length >= cap) break;
      }
      return { ok: true, results, count: results.length, truncated: results.length >= cap };
    } catch (e) {
      return { ok: false, error: '虚拟机搜索失败: ' + (e as Error).message };
    }
  }

  /**
   * fs:searchInFiles 语义：在 VM 内用 grep -rIn 搜索内容，返回与宿主一致的结构。
   * 上下文行用 grep -C 获取（`-` 为上下文、`:` 为命中，`--` 为组分隔）。
   */
  async searchInFiles(paths: unknown, pattern: unknown, options: SearchInFilesOptions = {}) {
    try {
      if (!Array.isArray(paths) || paths.length === 0)
        return { ok: false, error: 'paths 参数必须是非空数组' };
      if (!pattern || typeof pattern !== 'string' || pattern.length > 4096)
        return { ok: false, error: 'pattern 参数必须是长度不超过 4096 的非空字符串' };
      const {
        ignoreCase = true,
        isRegex = undefined,
        regex = false,
        maxResults = 500,
        include = null,
        exclude = null,
        contextLines = 0,
        includeIgnored = false,
        restrictDiskScan = true,
      } = options;
      const useRegex = isRegex !== undefined ? Boolean(isRegex) : Boolean(regex);
      const vmPaths = paths.map((p) => this.strictPath(p));
      if (restrictDiskScan && vmPaths.some((p) => this._isBroadVmPath(p))) {
        return {
          ok: false,
          blocked: true,
          error:
            '已开启「禁止全盘扫描」：不允许直接对系统根目录或用户主目录执行递归搜索。请先用 listDirectory 查看目录结构，再搜索具体小目录。',
        };
      }
      const cap = Math.max(1, Math.min(2000, Math.floor(Number(maxResults)) || 500));
      const args = ['grep', '-rIn', '--binary-files=without-match'];
      if (!includeIgnored) {
        for (const d of [
          'node_modules',
          '.git',
          'dist',
          'build',
          '.cache',
          '__pycache__',
          '.venv',
        ]) {
          args.push(`--exclude-dir=${shellQuote(d)}`);
        }
      }
      if (ignoreCase) args.push('-i');
      if (useRegex) args.push('-E');
      else args.push('-F');
      if (contextLines > 0) args.push(`-C${Math.min(10, Number(contextLines))}`);
      if (include) {
        for (const g of String(include)
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)) {
          args.push(`--include=${shellQuote(g)}`);
        }
      }
      if (exclude) {
        for (const g of String(exclude)
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)) {
          args.push(`--exclude=${shellQuote(g)}`);
          args.push(`--exclude-dir=${shellQuote(g)}`);
        }
      }
      args.push('-e', shellQuote(pattern), ...vmPaths.map(shellQuote));
      const cmd = `LC_ALL=C ${args.join(' ')} 2>/dev/null | head -${cap * (contextLines > 0 ? 8 : 2)}`;
      const r = await this.exec(cmd, 60000);
      const files = new Map<string, VmSearchMatchItem[]>();
      let totalMatches = 0;
      let current: { file: string; item: VmSearchMatchItem } | null = null;
      const clip = (s: string, n = 500): string => (s.length > n ? s.slice(0, n) + '…' : s);
      for (const raw of r.stdout.split('\n')) {
        if (!raw) continue;
        if (raw === '--') {
          current = null;
          continue;
        }
        const m = /^([^:]+):(\d+):(.*)$/.exec(raw);
        const mc = /^([^-]+)-(\d+)-(.*)$/.exec(raw);
        if (m) {
          if (totalMatches >= cap) break;
          const file = m[1];
          if (!files.has(file)) files.set(file, []);
          const text = clip(m[3], 500);
          const idx = (() => {
            try {
              const re = useRegex
                ? new RegExp(pattern, ignoreCase ? 'i' : '')
                : new RegExp(pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), ignoreCase ? 'i' : '');
              const mm = re.exec(text);
              return mm ? mm.index : 0;
            } catch {
              return 0;
            }
          })();
          current = {
            file,
            item: {
              line: parseInt(m[2], 10),
              column: idx + 1,
              text,
              contextBefore: [],
              contextAfter: [],
            },
          };
          files.get(file)!.push(current.item);
          totalMatches++;
        } else if (mc && current && mc[1] === current.file) {
          const lineNo = parseInt(mc[2], 10);
          if (lineNo < current.item.line) current.item.contextBefore.push(clip(mc[3], 300));
          else current.item.contextAfter.push(clip(mc[3], 300));
        }
      }
      const matches = [...files.entries()].map(([file, list]) => ({ file, matches: list }));
      const truncated = totalMatches >= cap;
      return {
        ok: true,
        matches,
        results: matches,
        totalMatches,
        filesWithMatches: matches.length,
        truncated,
        message: `找到 ${totalMatches} 处匹配（${matches.length} 个文件）${truncated ? '（已截断）' : ''}`,
      };
    } catch (e) {
      return { ok: false, error: '虚拟机内容搜索失败: ' + (e as Error).message };
    }
  }

  // ---------------------------------------------------------------- 上传

  /** fs:saveUploadedFile 语义：上传文件落到 VM 工作区（/workspace/_uploads 或 /workspace/_images） */
  async saveUploadedFile(fileName: unknown, data: unknown) {
    try {
      const ext = path.posix.extname(String(fileName || '')).toLowerCase();
      const isImage = ['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.svg'].includes(ext);
      const dir = isImage ? '/workspace/_images' : '/workspace/_uploads';
      const target = `${dir}/${Date.now()}_${path.posix.basename(String(fileName || 'upload.bin').replace(/\\/g, '/'))}`;
      let buf: Buffer;
      if (Buffer.isBuffer(data)) buf = data;
      else if (data instanceof ArrayBuffer) buf = Buffer.from(data);
      else if (typeof data === 'string' && data.startsWith('data:'))
        buf = Buffer.from(data.split(',')[1] || '', 'base64');
      else if (typeof data === 'string' && B64_RE.test(data) && data.length > 64)
        buf = Buffer.from(data, 'base64');
      else buf = Buffer.from(String(data == null ? '' : data), 'utf8');
      await this.writeBuffer(target, buf);
      return { ok: true, path: target, isImage };
    } catch (e) {
      return { ok: false, error: '虚拟机保存上传文件失败: ' + (e as Error).message };
    }
  }

  /** 把宿主文件推到 VM 指定路径（返回 VM 路径） */
  async pushFromHost(hostPath: string, vmTargetPath: unknown) {
    const vm = this.strictPath(vmTargetPath);
    const sftp = await this.sftp();
    await this.exec(`mkdir -p ${shellQuote(path.posix.dirname(vm))}`, 20000);
    await sftp.fastPut(hostPath, vm);
    return vm;
  }
}

module.exports = { VmFs };
