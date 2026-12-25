/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 * Copyright (c) 2026 B5-Software
 *
 * This file is part of Could I Be Your Partner.
 *
 * 可选运行时组件按需下载管理器（支持中国大陆高速镜像加速与自动故障转移）：
 *   - codeoss   : Code-OSS 完整桌面 IDE（未安装时自动使用内置主题同步 Lite 编辑器）
 *   - ffmpeg    : FFmpeg + FFprobe 音视频处理工具（npmmirror 中国高速 CDN）
 *   - ocr       : 离线 OCR 模型包（PaddleOCR PP-OCRv4 + Tesseract 中英模型，hf-mirror 加速）
 *   - tor       : Tor 隐私网络与洋葱远程访问运行时（SHA-256 校验 + 镜像回退）
 *   - ui-fonts  : 中文字体扩展包（思源黑体 / 思源宋体 / 霞鹜文楷，OFL 自由字体）
 */

'use strict';
const { t: _t } = require('../../shared/i18n.cjs') as {
  t: (key: string, params?: Record<string, unknown>) => string;
};
interface CancelledError extends Error {
  cancelled: boolean;
}
function _cancelledError(): CancelledError {
  const e = new Error(_t('main.service.rt.cancelled')) as CancelledError;
  e.cancelled = true;
  return e;
}

const fs: typeof import('node:fs') = require('node:fs');
const fsp: typeof import('node:fs/promises') = require('node:fs/promises');
const path: typeof import('node:path') = require('node:path');
const { APP_ROOT } = require('../../shared/repo-paths') as { APP_ROOT: string };
const crypto: typeof import('node:crypto') = require('node:crypto');
const { once, EventEmitter } = require('node:events') as typeof import('node:events');
const { spawnSync } = require('node:child_process') as typeof import('node:child_process');
const { pathToFileURL } = require('node:url') as typeof import('node:url');

const GH_CN_MIRRORS = [
  'https://ghfast.top/',
  'https://gh-proxy.com/',
  'https://mirror.ghproxy.com/',
];

const NPM_CN_REGISTRY = 'https://registry.npmmirror.com';
const NPM_OFFICIAL_REGISTRY = 'https://registry.npmjs.org';

const HF_CN_ENDPOINT = 'https://hf-mirror.com';
const HF_OFFICIAL_ENDPOINT = 'https://huggingface.co';

const TOR_CN_MIRRORS = [
  'https://mirrors.tuna.tsinghua.edu.cn/torproject',
  'https://mirror.oldsql.cc/tor',
];

const FETCH_TIMEOUT_MS = 10 * 60 * 1000;

interface FontAsset {
  id: string;
  family: string;
  file: string;
  minBytes: number;
  url: string;
}
interface OcrFileAsset {
  subdir: string;
  name: string;
  minBytes: number;
  kind: string;
  hfPath?: string;
  ghUrl: string;
}
interface ComponentCatalogItem {
  id: string;
  readonly label: string;
  readonly desc: string;
  readonly size: string;
  kind: string;
  readonly mirrorNote: string;
}
interface RuntimeSettings {
  resources?: { mirror?: string };
  [key: string]: unknown;
}
interface AppLike {
  isPackaged?: boolean;
  getPath(name: string): string;
}
interface Aria2Status {
  status?: string;
  totalLength?: string | number;
  completedLength?: string | number;
}
interface Aria2ManagerLike {
  isAlive?: () => boolean;
  addUri?: (uris: string[], options?: Record<string, string>) => Promise<string | null | undefined>;
  tellStatus?: (gid: string) => Promise<Aria2Status | null | undefined>;
  cancel?: (gid: string, force?: boolean) => Promise<unknown>;
}
interface DownloadJob {
  cancelled: boolean;
  controller: AbortController | null;
  gid: string | null;
}
interface DownloadProgress {
  received: number;
  total: number;
  host: string;
}
type DownloadProgressCallback = (progress: DownloadProgress, detail?: string) => void;
interface RuntimeComponentsOptions {
  app?: AppLike;
  getSettings?: () => RuntimeSettings;
  userDataPath?: string;
  aria2Manager?: Aria2ManagerLike | null;
  fetchImpl?: typeof fetch | null;
  platform?: string;
  arch?: string;
  onInstalled?: ((id: string, meta: { installed?: boolean; deleted?: boolean }) => void) | null;
}
interface SourceIntegrityApi {
  sha256File(filePath: string): string;
  timingSafeHexEqual(a: unknown, b: unknown): boolean;
  assertNoSymlinksOrReparsePoints(filePath: string, baseDir: string): void;
  verifyRuntimeExecutable(
    filePath: string,
    options: { expectedSha256?: string; trustedBaseDir: string },
  ): { ok: boolean; path?: string };
}

const CJK_UI_FONTS: FontAsset[] = [
  {
    id: 'noto-sans-sc',
    family: 'Noto Sans SC',
    file: 'NotoSansSC[wght].ttf',
    minBytes: 5 * 1024 * 1024,
    url: 'https://raw.githubusercontent.com/google/fonts/main/ofl/notosanssc/NotoSansSC%5Bwght%5D.ttf',
  },
  {
    id: 'noto-serif-sc',
    family: 'Noto Serif SC',
    file: 'NotoSerifSC[wght].ttf',
    minBytes: 5 * 1024 * 1024,
    url: 'https://raw.githubusercontent.com/google/fonts/main/ofl/notoserifsc/NotoSerifSC%5Bwght%5D.ttf',
  },
  {
    id: 'lxgw-wenkai',
    family: 'LXGW WenKai',
    file: 'LXGWWenKai-Regular.ttf',
    minBytes: 5 * 1024 * 1024,
    url: 'https://github.com/lxgw/LxgwWenKai/releases/download/v1.522/LXGWWenKai-Regular.ttf',
  },
];

const OCR_FILES: OcrFileAsset[] = [
  {
    subdir: 'paddle',
    name: 'ch_PP-OCRv4_det_infer.onnx',
    minBytes: 1024 * 1024,
    kind: 'hf-or-gh',
    hfPath: 'deepghs/paddleocr/resolve/main/ch_PP-OCRv4_det_infer/model.onnx',
    ghUrl:
      'https://raw.githubusercontent.com/jingsongliujing/OnnxOCR/main/models/ch_PP-OCRv4_det_infer.onnx',
  },
  {
    subdir: 'paddle',
    name: 'ch_PP-OCRv4_rec_infer.onnx',
    minBytes: 1024 * 1024,
    kind: 'hf-or-gh',
    hfPath: 'deepghs/paddleocr/resolve/main/ch_PP-OCRv4_rec_infer/model.onnx',
    ghUrl:
      'https://raw.githubusercontent.com/jingsongliujing/OnnxOCR/main/models/ch_PP-OCRv4_rec_infer.onnx',
  },
  {
    subdir: 'paddle',
    name: 'ppocr_keys_v1.txt',
    minBytes: 10 * 1024,
    kind: 'gh',
    ghUrl:
      'https://raw.githubusercontent.com/PaddlePaddle/PaddleOCR/main/ppocr/utils/ppocr_keys_v1.txt',
  },
  {
    subdir: 'tessdata',
    name: 'chi_sim.traineddata',
    minBytes: 1024 * 1024,
    kind: 'gh',
    ghUrl: 'https://github.com/tesseract-ocr/tessdata_fast/raw/main/chi_sim.traineddata',
  },
  {
    subdir: 'tessdata',
    name: 'eng.traineddata',
    minBytes: 1024 * 1024,
    kind: 'gh',
    ghUrl: 'https://github.com/tesseract-ocr/tessdata_fast/raw/main/eng.traineddata',
  },
];

const FFMPEG_NPM_MAP: Record<string, { ffmpeg: string; ffprobe: string }> = {
  'win32-x64': { ffmpeg: '@ffmpeg-installer/win32-x64', ffprobe: '@ffprobe-installer/win32-x64' },
  'win32-arm64': { ffmpeg: '@ffmpeg-installer/win32-x64', ffprobe: '@ffprobe-installer/win32-x64' },
  'darwin-arm64': {
    ffmpeg: '@ffmpeg-installer/darwin-arm64',
    ffprobe: '@ffprobe-installer/darwin-arm64',
  },
  'darwin-x64': {
    ffmpeg: '@ffmpeg-installer/darwin-x64',
    ffprobe: '@ffprobe-installer/darwin-x64',
  },
  'linux-x64': { ffmpeg: '@ffmpeg-installer/linux-x64', ffprobe: '@ffprobe-installer/linux-x64' },
  'linux-arm64': {
    ffmpeg: '@ffmpeg-installer/linux-arm64',
    ffprobe: '@ffprobe-installer/linux-arm64',
  },
};

const COMPONENT_CATALOG: ComponentCatalogItem[] = [
  {
    id: 'node',
    get label() {
      return _t('main.service.rt.comp.node.label');
    },
    get desc() {
      return _t('main.service.rt.comp.node.desc');
    },
    get size() {
      return _t('main.service.rt.comp.node.size');
    },
    kind: 'runtime',
    get mirrorNote() {
      return _t('main.service.rt.comp.node.mirror');
    },
  },
  {
    id: 'electron',
    get label() {
      return _t('main.service.rt.comp.electron.label');
    },
    get desc() {
      return _t('main.service.rt.comp.electron.desc');
    },
    get size() {
      return _t('main.service.rt.comp.electron.size');
    },
    kind: 'runtime',
    get mirrorNote() {
      return _t('main.service.rt.comp.electron.mirror');
    },
  },
  {
    id: 'codeoss',
    get label() {
      return _t('main.service.rt.comp.codeoss.label');
    },
    get desc() {
      return _t('main.service.rt.comp.codeoss.desc');
    },
    get size() {
      return _t('main.service.rt.comp.codeoss.size');
    },
    kind: 'ide',
    get mirrorNote() {
      return _t('main.service.rt.comp.codeoss.mirror');
    },
  },
  {
    id: 'ffmpeg',
    get label() {
      return _t('main.service.rt.comp.ffmpeg.label');
    },
    get desc() {
      return _t('main.service.rt.comp.ffmpeg.desc');
    },
    get size() {
      return _t('main.service.rt.comp.ffmpeg.size');
    },
    kind: 'media',
    get mirrorNote() {
      return _t('main.service.rt.comp.ffmpeg.mirror');
    },
  },
  {
    id: 'ocr',
    get label() {
      return _t('main.service.rt.comp.ocr.label');
    },
    get desc() {
      return _t('main.service.rt.comp.ocr.desc');
    },
    get size() {
      return _t('main.service.rt.comp.ocr.size');
    },
    kind: 'vision',
    get mirrorNote() {
      return _t('main.service.rt.comp.ocr.mirror');
    },
  },
  {
    id: 'tor',
    get label() {
      return _t('main.service.rt.comp.tor.label');
    },
    get desc() {
      return _t('main.service.rt.comp.tor.desc');
    },
    get size() {
      return _t('main.service.rt.comp.tor.size');
    },
    kind: 'network',
    get mirrorNote() {
      return _t('main.service.rt.comp.tor.mirror');
    },
  },
  {
    id: 'ui-fonts',
    get label() {
      return _t('main.service.rt.comp.uifonts.label');
    },
    get desc() {
      return _t('main.service.rt.comp.uifonts.desc');
    },
    get size() {
      return _t('main.service.rt.comp.uifonts.size');
    },
    kind: 'appearance',
    get mirrorNote() {
      return _t('main.service.rt.comp.uifonts.mirror');
    },
  },
];

function resourcePlatformName(platform: string = process.platform) {
  return platform === 'win32' ? 'win' : platform === 'darwin' ? 'mac' : platform;
}

function buildGithubCandidateUrls(upstreamUrl: string, mirror = 'cn'): string[] {
  if (mirror === 'official') return [upstreamUrl];
  return [...GH_CN_MIRRORS.map((prefix) => `${prefix}${upstreamUrl}`), upstreamUrl];
}

function buildHfCandidateUrls(
  hfPath: string,
  ghFallbackUrl?: string | null,
  mirror = 'cn',
): string[] {
  const cnHf = `${HF_CN_ENDPOINT}/${hfPath}`;
  const officialHf = `${HF_OFFICIAL_ENDPOINT}/${hfPath}`;
  if (mirror === 'official') {
    return ghFallbackUrl ? [officialHf, ghFallbackUrl] : [officialHf];
  }
  const list = [cnHf];
  if (ghFallbackUrl) {
    list.push(...GH_CN_MIRRORS.map((prefix) => `${prefix}${ghFallbackUrl}`));
  }
  list.push(officialHf);
  if (ghFallbackUrl) list.push(ghFallbackUrl);
  return [...new Set(list)];
}

function buildTorCandidateUrls(assetUrl: string, mirror = 'cn'): string[] {
  const url = new URL(assetUrl);
  const archiveUrl = 'https://archive.torproject.org/tor-package-archive' + url.pathname;
  if (mirror === 'official') {
    return [url.href, archiveUrl];
  }
  return [...TOR_CN_MIRRORS.map((base) => `${base}${url.pathname}`), url.href, archiveUrl];
}

function buildNpmRegistries(mirror = 'cn'): string[] {
  return mirror === 'official'
    ? [NPM_OFFICIAL_REGISTRY, NPM_CN_REGISTRY]
    : [NPM_CN_REGISTRY, NPM_OFFICIAL_REGISTRY];
}

function dirSizeSync(dir: string): number {
  let total = 0;
  try {
    const stack = [dir];
    while (stack.length) {
      const cur = stack.pop()!;
      for (const entry of fs.readdirSync(cur, { withFileTypes: true })) {
        const full = path.join(cur, entry.name);
        if (entry.isDirectory()) stack.push(full);
        else if (entry.isFile()) {
          try {
            total += fs.statSync(full).size;
          } catch {
            /* ignore */
          }
        }
      }
    }
  } catch {
    /* ignore */
  }
  return total;
}

async function sha256File(filePath: string): Promise<string> {
  const hash = crypto.createHash('sha256');
  for await (const chunk of fs.createReadStream(filePath)) {
    hash.update(chunk);
  }
  return hash.digest('hex');
}

function checkedChild(parent: string, target: string): string {
  const absolute = path.resolve(target);
  const relative = path.relative(path.resolve(parent), absolute);
  if (
    !relative ||
    relative === '..' ||
    relative.startsWith('..' + path.sep) ||
    path.isAbsolute(relative)
  ) {
    throw new Error('Unsafe component path');
  }
  return absolute;
}

function findCodeOSSAppDir(directory: string, depth = 0): string | null {
  if (depth > 5) return null;
  if (
    fs.existsSync(path.join(directory, 'out/main.js')) &&
    fs.existsSync(path.join(directory, 'product.json'))
  ) {
    return directory;
  }
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const found = findCodeOSSAppDir(path.join(directory, entry.name), depth + 1);
    if (found) return found;
  }
  return null;
}

function projectRootDir(): string {
  return APP_ROOT;
}

function resolveExtensionSource(): string {
  const candidates: string[] = [];
  if ((process as NodeJS.Process & { resourcesPath?: string }).resourcesPath) {
    candidates.push(
      path.join(
        (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath!,
        'app.asar.unpacked',
        'integrations/codeoss/extension',
      ),
    );
    candidates.push(
      path.join(
        (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath!,
        'app.asar',
        'integrations/codeoss/extension',
      ),
    );
  }
  candidates.push(path.join(projectRootDir(), 'integrations/codeoss/extension'));
  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, 'dist/extension.cjs'))) return dir;
  }
  return candidates[candidates.length - 1];
}

class RuntimeComponentsManager extends EventEmitter {
  declare app?: AppLike;
  declare getSettings: () => RuntimeSettings;
  declare _userDataPath: string;
  declare aria2Manager: Aria2ManagerLike | null;
  declare fetchImpl: typeof fetch;
  declare platform: string;
  declare arch: string;
  declare onInstalled:
    ((id: string, meta: { installed?: boolean; deleted?: boolean }) => void) | null;
  declare _jobs: Map<string, DownloadJob>;

  constructor({
    app,
    getSettings,
    userDataPath,
    aria2Manager = null,
    fetchImpl = null,
    platform = process.platform,
    arch = process.arch,
    onInstalled = null,
  }: RuntimeComponentsOptions) {
    super();
    this.app = app;
    this.getSettings = getSettings || (() => ({}));
    this._userDataPath = userDataPath || '';
    this.aria2Manager = aria2Manager;
    this.fetchImpl = fetchImpl || globalThis.fetch;
    this.platform = platform;
    this.arch = arch;
    this.onInstalled = onInstalled;
    this._jobs = new Map(); // id -> { cancelled, controller, gid }
  }

  get userDataDir(): string {
    if (this._userDataPath) return this._userDataPath;
    return this.app!.getPath('userData');
  }

  get componentsDir(): string {
    return path.join(this.userDataDir, 'components');
  }

  get mirror(): string {
    const s = this.getSettings();
    return (s.resources && s.resources.mirror) === 'official' ? 'official' : 'cn';
  }

  componentDir(id: string) {
    return path.join(this.componentsDir, id);
  }

  codeossDir() {
    return path.join(
      this.componentDir('codeoss'),
      `${resourcePlatformName(this.platform)}-${this.arch}`,
      'app',
    );
  }

  ffmpegDir() {
    return this.componentDir('ffmpeg');
  }

  ocrDir() {
    return this.componentDir('ocr');
  }

  torDir() {
    return this.componentDir('tor');
  }

  uiFontsDir() {
    return this.componentDir('ui-fonts');
  }

  isInstalled(id: string): { installed: boolean; dir: string; source: string } {
    if (id === 'codeoss') {
      const lock = require('../../../integrations/codeoss/runtime-lock.json');
      const candidates = [{ dir: this.codeossDir(), source: 'managed' }];
      if (
        this.app?.isPackaged &&
        (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath
      ) {
        candidates.push({
          dir: path.join(
            (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath!,
            'codeoss/app',
          ),
          source: 'bundled',
        });
      }
      if (!this.app?.isPackaged) {
        candidates.push({
          dir: path.join(
            projectRootDir(),
            'assets/codeoss',
            `${resourcePlatformName(this.platform)}-${this.arch}`,
            'app',
          ),
          source: 'dev-assets',
        });
      }
      for (const { dir, source } of candidates) {
        try {
          const marker = JSON.parse(fs.readFileSync(path.join(dir, 'cibyp-runtime.json'), 'utf8'));
          if (marker.commit === lock.commit && fs.existsSync(path.join(dir, 'out/main.js'))) {
            return { installed: true, dir, source };
          }
        } catch {
          /* try next */
        }
      }
      return { installed: false, dir: this.codeossDir(), source: 'none' };
    }
    if (id === 'ffmpeg') {
      const ext = this.platform === 'win32' ? '.exe' : '';
      const dir = this.ffmpegDir();
      const ffmpeg = path.join(dir, `ffmpeg${ext}`);
      const ffprobe = path.join(dir, `ffprobe${ext}`);
      if (fs.existsSync(ffmpeg) && fs.existsSync(ffprobe)) {
        return { installed: true, dir, source: 'managed' };
      }
      return { installed: false, dir, source: 'none' };
    }
    if (id === 'ocr') {
      const dir = this.ocrDir();
      const allManaged = OCR_FILES.every((f) => {
        const p = path.join(dir, f.subdir, f.name);
        try {
          return fs.existsSync(p) && fs.statSync(p).size >= f.minBytes;
        } catch {
          return false;
        }
      });
      if (allManaged) return { installed: true, dir, source: 'managed' };
      // Check dev/bundled assets/ocr-paddle + assets/ocr
      if (!this.app?.isPackaged) {
        const root = projectRootDir();
        const devPaddle = path.join(root, 'assets/ocr-paddle/ch_PP-OCRv4_det_infer.onnx');
        const devTess = path.join(root, 'assets/ocr/chi_sim.traineddata');
        if (fs.existsSync(devPaddle) && fs.existsSync(devTess)) {
          return {
            installed: true,
            dir: path.join(root, 'assets/ocr-paddle'),
            source: 'dev-assets',
          };
        }
      }
      return { installed: false, dir, source: 'none' };
    }
    if (id === 'tor') {
      const lock = require('../../../integrations/tor/runtime-lock.json');
      const asset = lock.targets[`${this.platform}-${this.arch}`];
      const binName = this.platform === 'win32' ? 'tor.exe' : 'tor';
      const dir = this.torDir();
      try {
        const ready = fs.readFileSync(path.join(dir, '.cibyp-ready'), 'utf8').trim();
        if (asset && ready === asset.sha256 && fs.existsSync(path.join(dir, 'tor', binName))) {
          return { installed: true, dir, source: 'managed' };
        }
      } catch {
        /* ignore */
      }
      if ((process as NodeJS.Process & { resourcesPath?: string }).resourcesPath) {
        const bundled = path.join(
          (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath!,
          'tor',
        );
        if (fs.existsSync(path.join(bundled, 'tor', binName))) {
          return { installed: true, dir: bundled, source: 'bundled' };
        }
      }
      return { installed: false, dir, source: 'none' };
    }
    if (id === 'node' || id === 'electron') {
      const resolved = resolveVerifiedManagedRuntime(
        this.componentsDir,
        id,
        this.platform,
        this.arch,
      );
      if (resolved) return { installed: true, dir: path.dirname(resolved), source: 'managed' };
      const bundled =
        id === 'node' && (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath
          ? path.join(
              (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath!,
              'node',
              this.platform === 'win32' ? 'node.exe' : 'node',
            )
          : '';
      if (bundled && fs.existsSync(bundled)) {
        return { installed: true, dir: path.dirname(bundled), source: 'bundled' };
      }
      return { installed: false, dir: this.componentDir(id), source: 'none' };
    }
    if (id === 'ui-fonts') {
      const dir = this.uiFontsDir();
      const allManaged = CJK_UI_FONTS.every((f) => {
        const p = path.join(dir, f.file);
        try {
          return fs.existsSync(p) && fs.statSync(p).size >= f.minBytes;
        } catch {
          return false;
        }
      });
      if (allManaged) return { installed: true, dir, source: 'managed' };
      if (!this.app?.isPackaged) {
        const devDir = path.join(projectRootDir(), 'assets/ui-fonts');
        const allDev = CJK_UI_FONTS.every((f) => fs.existsSync(path.join(devDir, f.file)));
        if (allDev) return { installed: true, dir: devDir, source: 'dev-assets' };
      } else if (
        (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath ||
        process.env.CIBYP_PACKAGED_RESOURCES
      ) {
        const bundled = path.join(
          process.env.CIBYP_PACKAGED_RESOURCES ||
            (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath!,
          'app.asar.unpacked/assets/ui-fonts',
        );
        if (CJK_UI_FONTS.every((f) => fs.existsSync(path.join(bundled, f.file))))
          return { installed: true, dir: bundled, source: 'bundled' };
      }
      return { installed: false, dir, source: 'none' };
    }
    return { installed: false, dir: '', source: 'none' };
  }

  getInstalledFontFaces(): Array<{ id: string; family: string; url: string }> {
    const dir = this.uiFontsDir();
    const faces: Array<{ id: string; family: string; url: string }> = [];
    for (const font of CJK_UI_FONTS) {
      const filePath = path.join(dir, font.file);
      try {
        if (fs.existsSync(filePath) && fs.statSync(filePath).size >= font.minBytes) {
          faces.push({
            id: font.id,
            family: font.family,
            url: pathToFileURL(filePath).href,
          });
        }
      } catch {
        /* ignore */
      }
    }
    return faces;
  }

  status() {
    return {
      dir: this.componentsDir,
      mirror: this.mirror,
      aria2: !!(this.aria2Manager && this.aria2Manager.isAlive && this.aria2Manager.isAlive()),
      components: COMPONENT_CATALOG.map((item) => {
        const info = this.isInstalled(item.id);
        const running = this._jobs.get(item.id);
        return {
          ...item,
          installed: info.installed,
          source: info.source,
          dir: info.dir,
          bytes:
            info.installed && (info.source === 'managed' || info.source === 'dev-assets')
              ? dirSizeSync(info.source === 'managed' ? this.componentDir(item.id) : info.dir)
              : 0,
          downloading: !!running && !running.cancelled,
        };
      }),
    };
  }

  isDownloading(id: string) {
    const job = this._jobs.get(id);
    return !!(job && !job.cancelled);
  }

  cancel(id: string) {
    const job = this._jobs.get(id);
    if (!job) return { ok: false, error: _t('main.service.rt.noActiveDownload') };
    job.cancelled = true;
    try {
      if (job.controller) job.controller.abort();
    } catch {
      /* ignore */
    }
    if (job.gid && this.aria2Manager?.cancel) {
      Promise.resolve().then(() => this.aria2Manager!.cancel!(job.gid!, true).catch(() => {}));
    }
    return { ok: true };
  }

  async deleteComponent(id: string) {
    if (!COMPONENT_CATALOG.some((c) => c.id === id)) {
      return { ok: false, error: _t('main.service.rt.unknownComponent', { id }) };
    }
    if (this.isDownloading(id)) {
      return { ok: false, error: _t('main.service.rt.busyCancelFirst') };
    }
    const dir = this.componentDir(id);
    if (fs.existsSync(dir)) {
      await fsp.rm(dir, { recursive: true, force: true });
    }
    if (!this.app?.isPackaged) {
      const root = projectRootDir();
      if (id === 'codeoss') {
        const devDir = path.join(
          root,
          'assets/codeoss',
          `${resourcePlatformName(this.platform)}-${this.arch}`,
        );
        if (fs.existsSync(devDir)) await fsp.rm(devDir, { recursive: true, force: true });
      } else if (id === 'ocr') {
        for (const sub of ['assets/ocr', 'assets/ocr-paddle']) {
          const p = path.join(root, sub);
          if (fs.existsSync(p)) await fsp.rm(p, { recursive: true, force: true });
        }
      } else if (id === 'ui-fonts') {
        for (const f of CJK_UI_FONTS) {
          await fsp.rm(path.join(root, 'assets/ui-fonts', f.file), { force: true }).catch(() => {});
        }
      }
    }
    this.emit('deleted', { componentId: id });
    try {
      this.onInstalled?.(id, { deleted: true });
    } catch {
      /* ignore */
    }
    return { ok: true };
  }

  _progress(payload: Record<string, unknown>) {
    this.emit('progress', payload);
  }

  async _downloadToFile(
    urls: string[],
    destPath: string,
    job: DownloadJob,
    onProgress: DownloadProgressCallback | null | undefined,
    { minBytes = 1024 }: { minBytes?: number } = {},
  ): Promise<string> {
    await fsp.mkdir(path.dirname(destPath), { recursive: true });
    const partPath = destPath + '.part';
    let lastErr = new Error(_t('main.service.rt.noSource'));

    for (let i = 0; i < urls.length; i++) {
      if (job.cancelled) throw _cancelledError();
      const url = urls[i];
      const hostLabel = (() => {
        try {
          return new URL(url).host;
        } catch {
          return url.slice(0, 32);
        }
      })();
      try {
        // Use aria2 multi-connection acceleration for large files when available
        if (
          this.aria2Manager?.isAlive?.() &&
          typeof this.aria2Manager.addUri === 'function' &&
          typeof this.aria2Manager.tellStatus === 'function'
        ) {
          const okAria = await this._tryAria2Download(
            url,
            destPath,
            job,
            hostLabel,
            onProgress,
            minBytes,
          );
          if (okAria) return destPath;
        }
        const controller = new AbortController();
        job.controller = controller;
        const timer = setTimeout(
          () => controller.abort(new Error(_t('main.service.rt.timeout'))),
          FETCH_TIMEOUT_MS,
        );
        try {
          const res = await this.fetchImpl(url, {
            signal: controller.signal,
            redirect: 'follow',
            headers: { 'User-Agent': 'CIBYP-ComponentManager/1.0' },
          });
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          const contentType = String(res.headers?.get?.('content-type') || '').toLowerCase();
          if (contentType.includes('text/html') && !destPath.endsWith('.html')) {
            throw new Error(_t('main.service.rt.mirrorHtml', { host: hostLabel }));
          }
          const total = Number(res.headers?.get?.('content-length') || 0);
          const ws = fs.createWriteStream(partPath);
          let received = 0;
          let lastEmit = 0;
          try {
            if (!res.body || typeof res.body.getReader !== 'function') {
              const buf = Buffer.from(await res.arrayBuffer());
              received = buf.length;
              ws.end(buf);
              await once(ws, 'finish');
            } else {
              const reader = res.body.getReader();
              while (true) {
                if (job.cancelled) {
                  try {
                    await reader.cancel();
                  } catch {
                    /* ignore */
                  }
                  throw _cancelledError();
                }
                const { done, value } = await reader.read();
                if (done) break;
                const buf = Buffer.from(value!);
                received += buf.length;
                if (!ws.write(buf)) await once(ws, 'drain');
                const now = Date.now();
                if (now - lastEmit >= 200) {
                  lastEmit = now;
                  onProgress?.({ received, total, host: hostLabel });
                }
              }
              ws.end();
              await once(ws, 'finish');
            }
          } catch (streamErr) {
            ws.destroy();
            await fsp.rm(partPath, { force: true }).catch(() => {});
            throw streamErr;
          }
          if (received < minBytes) {
            await fsp.rm(partPath, { force: true }).catch(() => {});
            throw new Error(_t('main.service.rt.fileTooSmall', { bytes: received }));
          }
          onProgress?.({ received, total: total || received, host: hostLabel });
          await fsp.rename(partPath, destPath);
          return destPath;
        } finally {
          clearTimeout(timer);
          if (job.controller === controller) job.controller = null;
        }
      } catch (err) {
        await fsp.rm(partPath, { force: true }).catch(() => {});
        if (job.cancelled || (err as { cancelled?: boolean }).cancelled) throw _cancelledError();
        lastErr = new Error(`${hostLabel}: ${(err as { message?: string }).message}`);
      }
    }
    throw lastErr;
  }

  async _tryAria2Download(
    url: string,
    destPath: string,
    job: DownloadJob,
    hostLabel: string,
    onProgress: DownloadProgressCallback | null | undefined,
    minBytes: number,
  ): Promise<boolean> {
    try {
      await fsp.rm(destPath, { force: true }).catch(() => {});
      await fsp.rm(destPath + '.aria2', { force: true }).catch(() => {});
      const gid = await this.aria2Manager!.addUri!([url], {
        dir: path.dirname(destPath),
        out: path.basename(destPath),
        split: '8',
        'max-connection-per-server': '8',
        'min-split-size': '1M',
      });
      if (!gid) return false;
      job.gid = gid;
      try {
        while (true) {
          if (job.cancelled) {
            await this.aria2Manager!.cancel!(gid, true).catch(() => {});
            throw _cancelledError();
          }
          const st = await this.aria2Manager!.tellStatus!(gid);
          const status = st?.status;
          const total = Number(st?.totalLength || 0);
          const received = Number(st?.completedLength || 0);
          onProgress?.({ received, total, host: hostLabel });
          if (status === 'complete') {
            const size = fs.existsSync(destPath) ? fs.statSync(destPath).size : 0;
            if (size >= minBytes) return true;
            await fsp.rm(destPath, { force: true }).catch(() => {});
            return false;
          }
          if (status === 'error' || status === 'removed') {
            await fsp.rm(destPath, { force: true }).catch(() => {});
            await fsp.rm(destPath + '.aria2', { force: true }).catch(() => {});
            return false;
          }
          await new Promise<void>((r) => setTimeout(r, 400));
        }
      } finally {
        if (job.gid === gid) job.gid = null;
      }
    } catch (e) {
      if ((e as { cancelled?: boolean }).cancelled) throw e;
      return false;
    }
  }

  async download(id: string) {
    if (!COMPONENT_CATALOG.some((c) => c.id === id)) {
      return { ok: false, error: _t('main.service.rt.unknownComponent', { id }) };
    }
    if (this.isDownloading(id)) {
      return { ok: false, error: _t('main.service.rt.alreadyDownloading') };
    }
    const job: DownloadJob = { cancelled: false, controller: null, gid: null };
    this._jobs.set(id, job);
    this._progress({
      componentId: id,
      phase: 'starting',
      percent: 0,
      detail: _t('main.service.rt.preparing'),
    });
    try {
      if (id === 'node') await this._installNodeRuntime(job);
      else if (id === 'electron') await this._installElectronRuntime(job);
      else if (id === 'codeoss') await this._installCodeOSS(job);
      else if (id === 'ffmpeg') await this._installFfmpeg(job);
      else if (id === 'ocr') await this._installOcr(job);
      else if (id === 'tor') await this._installTor(job);
      else if (id === 'ui-fonts') await this._installUiFonts(job);

      if (job.cancelled) return { ok: false, error: _t('main.service.rt.cancelled') };
      this._progress({
        componentId: id,
        phase: 'done',
        percent: 100,
        detail: _t('main.service.rt.installDone'),
      });
      this.emit('done', { componentId: id });
      try {
        this.onInstalled?.(id, { installed: true });
      } catch {
        /* ignore */
      }
      return { ok: true };
    } catch (err) {
      const message =
        err && (err as { message?: string }).message
          ? (err as { message?: string }).message
          : String(err);
      this._progress({ componentId: id, phase: 'error', percent: 0, detail: message });
      this.emit('error', { componentId: id, error: message });
      return { ok: false, error: message };
    } finally {
      this._jobs.delete(id);
    }
  }

  async _installNodeRuntime(job: DownloadJob) {
    const lock = require('../../../build/cli/node-runtime.json');
    const key = `${this.platform}-${this.arch}`;
    const target = lock.targets[key];
    if (!target || !target.sha256) throw new Error(`Unsupported Node runtime target: ${key}`);
    const urls =
      this.mirror === 'official'
        ? [`https://nodejs.org/dist/v${lock.version}/${target.file}`]
        : [
            `https://npmmirror.com/mirrors/node/v${lock.version}/${target.file}`,
            `https://nodejs.org/dist/v${lock.version}/${target.file}`,
          ];
    await this._installVerifiedArchiveRuntime('node', lock.version, key, target, urls, job);
  }

  async _installElectronRuntime(job: DownloadJob) {
    const lock = require('../../../build/cli/electron-runtime.json');
    const key = `${this.platform}-${this.arch}`;
    const target = lock.targets[key];
    if (!target || !target.sha256) throw new Error(`Unsupported Electron runtime target: ${key}`);
    const urls =
      this.mirror === 'official'
        ? [`https://github.com/electron/electron/releases/download/v${lock.version}/${target.file}`]
        : [
            `https://npmmirror.com/mirrors/electron/v${lock.version}/${target.file}`,
            `https://github.com/electron/electron/releases/download/v${lock.version}/${target.file}`,
          ];
    await this._installVerifiedArchiveRuntime('electron', lock.version, key, target, urls, job);
  }

  async _installVerifiedArchiveRuntime(
    kind: string,
    version: string,
    targetKey: string,
    target: { file: string; sha256: string; executable?: string },
    urls: string[],
    job: DownloadJob,
  ) {
    const integrity = require('../../../scripts/lib/source-integrity.cjs');
    const base = this.componentDir(kind);
    await fsp.mkdir(base, { recursive: true, mode: 0o700 });
    const staging = path.join(base, `.staging-${process.pid}-${Date.now()}`);
    await fsp.mkdir(staging, { recursive: true, mode: 0o700 });
    const archivePath = path.join(staging, target.file);
    try {
      await this._downloadToFile(
        urls,
        archivePath,
        job,
        (pct, detail) =>
          this._progress({ componentId: kind, phase: 'downloading', percent: pct, detail }),
        { minBytes: 5 * 1024 * 1024 },
      );
      this._progress({ componentId: kind, phase: 'verifying', percent: 85, detail: 'SHA-256...' });
      const actualSha = integrity.sha256File(archivePath);
      if (!integrity.timingSafeHexEqual(actualSha, target.sha256)) {
        throw new Error(`${kind} archive SHA-256 verification failed`);
      }
      const extractDir = path.join(staging, 'extracted');
      await fsp.mkdir(extractDir, { recursive: true });
      if (target.file.endsWith('.tar.gz')) {
        const res = spawnSync('tar', ['-xzf', archivePath, '-C', extractDir], {
          windowsHide: true,
        });
        if (res.status !== 0) throw new Error(`Failed extracting ${target.file}`);
      } else {
        const AdmZip = require('adm-zip');
        const zip = new AdmZip(archivePath);
        for (const entry of zip.getEntries()) {
          const entryDest = path.resolve(extractDir, entry.entryName);
          const rel = path.relative(extractDir, entryDest);
          if (rel.startsWith('..') || path.isAbsolute(rel)) {
            throw new Error(`Unsafe zip entry rejected: ${entry.entryName}`);
          }
        }
        zip.extractAllTo(extractDir, true);
      }
      const finalStage = path.join(staging, 'final');
      let relExe;
      let relNpmCli: string | null = null;
      if (kind === 'node') {
        const prefix = target.file.replace(/\.(zip|tar\.gz)$/, '');
        const extractedRoot = path.join(extractDir, prefix);
        relExe = this.platform === 'win32' ? 'node.exe' : 'bin/node';
        const srcBin = path.join(extractedRoot, relExe);
        if (!fs.existsSync(srcBin)) throw new Error(`Missing ${relExe} in Node archive`);
        await fsp.rename(extractedRoot, finalStage);
        if (this.platform !== 'win32') await fsp.chmod(path.join(finalStage, relExe), 0o755);
        const npmCand =
          this.platform === 'win32'
            ? 'node_modules/npm/bin/npm-cli.js'
            : 'lib/node_modules/npm/bin/npm-cli.js';
        if (fs.existsSync(path.join(finalStage, npmCand))) relNpmCli = npmCand;
      } else {
        await fsp.rename(extractDir, finalStage);
        relExe = target.executable || (this.platform === 'win32' ? 'electron.exe' : 'electron');
      }
      const exePath = path.join(finalStage, relExe);
      const binSha = integrity.sha256File(exePath);
      await fsp.writeFile(
        path.join(finalStage, 'runtime.json'),
        JSON.stringify(
          {
            kind,
            version,
            target: targetKey,
            executable: relExe,
            npmCli: relNpmCli,
            archiveSha256: target.sha256,
            binarySha256: binSha,
            installedAt: Date.now(),
          },
          null,
          2,
        ) + '\n',
        { mode: 0o600 },
      );
      const destDir = path.join(base, version);
      if (fs.existsSync(destDir)) await fsp.rm(destDir, { recursive: true, force: true });
      await fsp.rename(finalStage, destDir);
    } finally {
      await fsp.rm(staging, { recursive: true, force: true }).catch(() => {});
    }
  }

  async _installCodeOSS(job: DownloadJob) {
    const lock = require('../../../integrations/codeoss/runtime-lock.json');
    const {
      patchDesktopMain,
      patchDesktopWorkbench,
    } = require('../../../scripts/lib/codeoss-patches.cjs');
    const {
      materializeCodeOSSDependencies,
      pruneCodeOSSBloat,
    } = require('../../../scripts/lib/codeoss-runtime.cjs');

    const key = `${this.platform}-${this.arch}`;
    const asset = lock.desktop[key];
    if (!asset) throw new Error(_t('main.service.rt.unsupportedCodeoss', { key }));

    const baseDir = this.componentDir('codeoss');
    const destination = this.codeossDir();
    const cacheDir = path.join(baseDir, '.cache');
    await fsp.mkdir(cacheDir, { recursive: true });
    const archiveName = path.basename(new URL(asset.url).pathname);
    const archivePath = path.join(cacheDir, archiveName);

    const needDownload =
      !fs.existsSync(archivePath) || (await sha256File(archivePath)) !== asset.sha256;
    if (needDownload) {
      const candidates = buildGithubCandidateUrls(asset.url, this.mirror);
      await this._downloadToFile(
        candidates,
        archivePath,
        job,
        ({ received, total, host }) => {
          const pct = total > 0 ? Math.min(82, Math.round((received / total) * 82)) : 10;
          this._progress({
            componentId: 'codeoss',
            phase: 'downloading',
            percent: pct,
            received,
            total,
            detail: _t('main.service.rt.downloadingFrom', { host }),
          });
        },
        { minBytes: 50 * 1024 * 1024 },
      );
      this._progress({
        componentId: 'codeoss',
        phase: 'verifying',
        percent: 84,
        detail: _t('main.service.rt.sha256Full'),
      });
      const actualHash = await sha256File(archivePath);
      if (actualHash !== asset.sha256) {
        await fsp.rm(archivePath, { force: true }).catch(() => {});
        throw new Error(_t('main.service.rt.codeossShaFail'));
      }
    }

    if (job.cancelled) throw _cancelledError();
    this._progress({
      componentId: 'codeoss',
      phase: 'extracting',
      percent: 88,
      detail: _t('main.service.rt.extractingDedup'),
    });

    const staging = checkedChild(
      baseDir,
      destination + `.staging-${process.pid}-${crypto.randomBytes(4).toString('hex')}`,
    );
    const backup = checkedChild(baseDir, staging + '.previous');
    await fsp.mkdir(staging, { recursive: true });
    try {
      if (archivePath.endsWith('.zip')) {
        const zip = new (require('adm-zip'))(archivePath);
        const prefix =
          this.platform === 'darwin' ? 'VSCodium.app/Contents/Resources/app/' : 'resources/app/';
        for (const entry of zip.getEntries()) {
          if (job.cancelled) throw _cancelledError();
          if (!entry.entryName.startsWith(prefix) || entry.isDirectory) continue;
          const relative = entry.entryName.slice(prefix.length);
          const target = checkedChild(staging, path.resolve(staging, relative));
          await fsp.mkdir(path.dirname(target), { recursive: true });
          await fsp.writeFile(target, entry.getData());
          if (this.platform !== 'win32') {
            await fsp.chmod(target, (entry.header.attr >>> 16) & 0o777 || 0o644);
          }
        }
      } else {
        const extracted = path.join(cacheDir, 'extracted-' + process.pid);
        await fsp.rm(extracted, { recursive: true, force: true }).catch(() => {});
        await fsp.mkdir(extracted, { recursive: true });
        try {
          const result = spawnSync('tar', ['-xzf', archivePath, '-C', extracted], {
            windowsHide: true,
          });
          if (result.error || result.status !== 0) {
            throw result.error || new Error(_t('main.service.rt.tarFailed'));
          }
          const appRoot = findCodeOSSAppDir(extracted);
          if (!appRoot) throw new Error(_t('main.service.rt.missingAppPayload'));
          await fsp.cp(appRoot, staging, { recursive: true, dereference: false });
        } finally {
          await fsp.rm(extracted, { recursive: true, force: true }).catch(() => {});
        }
      }

      this._progress({
        componentId: 'codeoss',
        phase: 'configuring',
        percent: 93,
        detail: _t('main.service.rt.applyingBridge'),
      });
      materializeCodeOSSDependencies(staging, { pruneArchive: true });
      pruneCodeOSSBloat(staging);

      const productFile = path.join(staging, 'product.json');
      const product = JSON.parse(await fsp.readFile(productFile, 'utf8'));
      if (product.commit !== lock.commit) throw new Error(_t('main.service.rt.commitMismatch'));
      Object.assign(product, {
        nameShort: 'CIBYP Code',
        nameLong: 'CIBYP Code',
        applicationName: 'cibyp-code',
        dataFolderName: '.cibyp-code',
        sharedDataFolderName: '.cibyp-code-shared',
        win32AppUserModelId: 'org.b5-software.cibyp',
        urlProtocol: 'cibyp-code',
        enableTelemetry: false,
        updateUrl: undefined,
        extensionEnabledApiProposals: {
          ...product.extensionEnabledApiProposals,
          'cibyp.workbench': ['resolvers', 'extensionsAny'],
        },
      });
      const mainFile = path.join(staging, 'out/main.js');
      await fsp.writeFile(mainFile, patchDesktopMain(await fsp.readFile(mainFile, 'utf8')));
      const workbenchFile = path.join(staging, 'out/vs/workbench/workbench.desktop.main.js');
      await fsp.writeFile(
        workbenchFile,
        patchDesktopWorkbench(await fsp.readFile(workbenchFile, 'utf8')),
      );
      product.checksums['vs/workbench/workbench.desktop.main.js'] = crypto
        .createHash('sha256')
        .update(await fsp.readFile(workbenchFile))
        .digest('base64')
        .replace(/=+$/, '');
      await fsp.writeFile(productFile, JSON.stringify(product, null, 2) + '\n');

      // Copy pre-built CIBYP workbench bridge extension (no esbuild needed at runtime)
      const extSrc = resolveExtensionSource();
      const extDest = checkedChild(staging, path.join(staging, 'extensions/cibyp-workbench'));
      await fsp.rm(extDest, { recursive: true, force: true });
      await fsp.cp(extSrc, extDest, { recursive: true });
      if (!fs.existsSync(path.join(extDest, 'dist/extension.cjs'))) {
        throw new Error(_t('main.service.rt.missingExtBridge'));
      }

      await fsp.writeFile(
        path.join(staging, 'cibyp-runtime.json'),
        JSON.stringify(
          {
            version: lock.version,
            commit: lock.commit,
            platform: this.platform,
            arch: this.arch,
            sha256: asset.sha256,
            managed: true,
          },
          null,
          2,
        ) + '\n',
      );

      await fsp.mkdir(path.dirname(destination), { recursive: true });
      if (fs.existsSync(destination)) {
        await fsp.rename(checkedChild(baseDir, destination), backup);
      }
      try {
        await fsp.rename(staging, checkedChild(baseDir, destination));
      } catch (swapErr) {
        if (fs.existsSync(backup)) await fsp.rename(backup, destination);
        throw swapErr;
      }
      if (fs.existsSync(backup)) {
        await fsp.rm(backup, { recursive: true, force: true }).catch(() => {});
      }
      // Clean downloaded archive to save ~240 MB disk space
      await fsp.rm(cacheDir, { recursive: true, force: true }).catch(() => {});
    } finally {
      if (fs.existsSync(staging)) {
        await fsp.rm(staging, { recursive: true, force: true }).catch(() => {});
      }
    }
  }

  async _fetchNpmTarballMeta(pkgName: string, registries: string[], job: DownloadJob) {
    let lastErr: unknown = new Error(_t('main.service.rt.npmMetaFail'));
    for (const reg of registries) {
      if (job.cancelled) throw _cancelledError();
      const controller = new AbortController();
      job.controller = controller;
      const timer = setTimeout(
        () => controller.abort(new Error(_t('main.service.rt.npmMetaTimeout'))),
        25000,
      );
      try {
        const res = await this.fetchImpl(`${reg}/${pkgName}/latest`, {
          signal: controller.signal,
          headers: { Accept: 'application/json', 'User-Agent': 'CIBYP-ComponentManager/1.0' },
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const json = (await res.json()) as {
          dist?: { tarball?: string; shasum?: string };
          version?: string;
        };
        if (json?.dist?.tarball) {
          return {
            tarball: json.dist.tarball,
            shasum: json.dist.shasum || '',
            version: json.version || '',
            registry: reg,
          };
        }
      } catch (e) {
        lastErr = e;
      } finally {
        clearTimeout(timer);
        if (job.controller === controller) job.controller = null;
      }
    }
    throw lastErr;
  }

  async _installFfmpeg(job: DownloadJob) {
    const key = `${this.platform}-${this.arch}`;
    const pkgs = FFMPEG_NPM_MAP[key];
    if (!pkgs) throw new Error(_t('main.service.rt.unsupportedFfmpeg', { key }));
    const dir = this.ffmpegDir();
    await fsp.mkdir(dir, { recursive: true });
    const registries = buildNpmRegistries(this.mirror);
    const ext = this.platform === 'win32' ? '.exe' : '';
    const tar = require('tar');

    const targets = [
      { kind: 'ffmpeg', pkg: pkgs.ffmpeg, basePct: 0, span: 55 },
      { kind: 'ffprobe', pkg: pkgs.ffprobe, basePct: 55, span: 45 },
    ];
    for (const t of targets) {
      if (job.cancelled) throw _cancelledError();
      this._progress({
        componentId: 'ffmpeg',
        phase: 'downloading',
        percent: t.basePct + 2,
        detail: _t('main.service.rt.resolvingMirror', { kind: t.kind }),
      });
      const meta = await this._fetchNpmTarballMeta(t.pkg, registries, job);
      const tgzPath = path.join(dir, `${t.kind}.tgz`);
      // Build tarball candidate list (primary registry tarball + fallback)
      const tarballCandidates = [meta.tarball];
      if (meta.registry === NPM_CN_REGISTRY) {
        const officialUrl = meta.tarball.replace(/^https:\/\/[^/]+/, NPM_OFFICIAL_REGISTRY);
        if (officialUrl !== meta.tarball) tarballCandidates.push(officialUrl);
      }
      await this._downloadToFile(
        tarballCandidates,
        tgzPath,
        job,
        ({ received, total, host }) => {
          const frac = total > 0 ? received / total : 0.3;
          this._progress({
            componentId: 'ffmpeg',
            phase: 'downloading',
            percent: Math.min(t.basePct + t.span - 5, Math.round(t.basePct + frac * (t.span - 5))),
            received,
            total,
            detail: _t('main.service.rt.downloadingKind', { kind: t.kind, host }),
          });
        },
        { minBytes: 1024 * 1024 },
      );
      const extractTmp = path.join(dir, `.extract-${t.kind}-${process.pid}`);
      await fsp.rm(extractTmp, { recursive: true, force: true }).catch(() => {});
      await fsp.mkdir(extractTmp, { recursive: true });
      try {
        await tar.x({
          file: tgzPath,
          cwd: extractTmp,
          filter: (name: string) => !path.isAbsolute(name) && !name.split(/[\\/]/).includes('..'),
        });
        const binName = `${t.kind}${ext}`;
        const extractedBin = path.join(extractTmp, 'package', binName);
        if (!fs.existsSync(extractedBin)) {
          throw new Error(_t('main.service.rt.binMissing', { bin: binName }));
        }
        const finalBin = path.join(dir, binName);
        await fsp.rm(finalBin, { force: true }).catch(() => {});
        await fsp.rename(extractedBin, finalBin);
        if (this.platform !== 'win32') await fsp.chmod(finalBin, 0o755);
      } finally {
        await fsp.rm(tgzPath, { force: true }).catch(() => {});
        await fsp.rm(extractTmp, { recursive: true, force: true }).catch(() => {});
      }
    }
  }

  async _installOcr(job: DownloadJob) {
    const dir = this.ocrDir();
    await fsp.mkdir(dir, { recursive: true });
    for (let i = 0; i < OCR_FILES.length; i++) {
      if (job.cancelled) throw _cancelledError();
      const item = OCR_FILES[i];
      const dest = path.join(dir, item.subdir, item.name);
      if (fs.existsSync(dest) && fs.statSync(dest).size >= item.minBytes) continue;
      const basePct = Math.round((i / OCR_FILES.length) * 100);
      const span = Math.round(100 / OCR_FILES.length);
      const candidates =
        item.kind === 'hf-or-gh'
          ? buildHfCandidateUrls(item.hfPath!, item.ghUrl, this.mirror)
          : buildGithubCandidateUrls(item.ghUrl, this.mirror);
      await this._downloadToFile(
        candidates,
        dest,
        job,
        ({ received, total, host }) => {
          const frac = total > 0 ? received / total : 0.3;
          this._progress({
            componentId: 'ocr',
            phase: 'downloading',
            percent: Math.min(99, Math.round(basePct + frac * span)),
            received,
            total,
            detail: _t('main.service.rt.downloadingItem', { name: item.name, host }),
          });
        },
        { minBytes: item.minBytes },
      );
    }
  }

  async _installTor(job: DownloadJob) {
    const lock = require('../../../integrations/tor/runtime-lock.json');
    const key = `${this.platform}-${this.arch}`;
    const asset = lock.targets[key];
    if (!asset) throw new Error(_t('main.service.rt.unsupportedTor', { key }));
    const dir = this.torDir();
    await fsp.mkdir(dir, { recursive: true });
    const archivePath = path.join(dir, 'bundle.tar.gz');
    const candidates = buildTorCandidateUrls(asset.url, this.mirror);
    try {
      await this._downloadToFile(
        candidates,
        archivePath,
        job,
        ({ received, total, host }) => {
          const pct = total > 0 ? Math.min(88, Math.round((received / total) * 88)) : 15;
          this._progress({
            componentId: 'tor',
            phase: 'downloading',
            percent: pct,
            received,
            total,
            detail: _t('main.service.rt.downloadingTor', { host }),
          });
        },
        { minBytes: 5 * 1024 * 1024 },
      );
      this._progress({
        componentId: 'tor',
        phase: 'verifying',
        percent: 90,
        detail: _t('main.service.rt.sha256Short'),
      });
      const actualHash = await sha256File(archivePath);
      if (actualHash !== asset.sha256) {
        throw new Error(_t('main.service.rt.torShaFail'));
      }
      this._progress({
        componentId: 'tor',
        phase: 'extracting',
        percent: 94,
        detail: _t('main.service.rt.extractingTor'),
      });
      await require('tar').x({
        file: archivePath,
        cwd: dir,
        filter: (name: string) => !path.isAbsolute(name) && !name.split(/[\\/]/).includes('..'),
      });
      const binName = this.platform === 'win32' ? 'tor.exe' : 'tor';
      const binary = path.join(dir, 'tor', binName);
      if (!fs.existsSync(binary)) throw new Error(_t('main.service.rt.torBinMissing'));
      if (this.platform !== 'win32') await fsp.chmod(binary, 0o755);
      // Prune unused tor-gencert (~5.9 MB)
      await fsp
        .rm(path.join(dir, 'tor', this.platform === 'win32' ? 'tor-gencert.exe' : 'tor-gencert'), {
          force: true,
        })
        .catch(() => {});
      await fsp.writeFile(path.join(dir, '.cibyp-ready'), asset.sha256);
    } finally {
      await fsp.rm(archivePath, { force: true }).catch(() => {});
    }
  }

  async _installUiFonts(job: DownloadJob) {
    const dir = this.uiFontsDir();
    await fsp.mkdir(dir, { recursive: true });
    for (let i = 0; i < CJK_UI_FONTS.length; i++) {
      if (job.cancelled) throw _cancelledError();
      const font = CJK_UI_FONTS[i];
      const dest = path.join(dir, font.file);
      if (fs.existsSync(dest) && fs.statSync(dest).size >= font.minBytes) continue;
      const basePct = Math.round((i / CJK_UI_FONTS.length) * 100);
      const span = Math.round(100 / CJK_UI_FONTS.length);
      const candidates = buildGithubCandidateUrls(font.url, this.mirror);
      await this._downloadToFile(
        candidates,
        dest,
        job,
        ({ received, total, host }) => {
          const frac = total > 0 ? received / total : 0.3;
          this._progress({
            componentId: 'ui-fonts',
            phase: 'downloading',
            percent: Math.min(99, Math.round(basePct + frac * span)),
            received,
            total,
            detail: _t('main.service.rt.downloadingItem', { name: font.family, host }),
          });
        },
        { minBytes: font.minBytes },
      );
    }
  }
}

function resolveVerifiedManagedRuntime(
  componentsDir: string,
  kind: string,
  platform: string = process.platform,
  arch: string = process.arch,
) {
  try {
    const lockFile =
      kind === 'node'
        ? '../../../build/cli/node-runtime.json'
        : '../../../build/cli/electron-runtime.json';
    const lock = require(lockFile);
    const key = `${platform}-${arch}`;
    const target = lock.targets?.[key];
    if (!target || !lock.version) return null;
    const base = path.join(componentsDir, kind);
    const installDir = path.join(base, lock.version);
    const markerPath = path.join(installDir, 'runtime.json');
    if (!fs.existsSync(markerPath)) return null;
    const integrity = require('../../../scripts/lib/source-integrity.cjs') as SourceIntegrityApi;
    integrity.assertNoSymlinksOrReparsePoints(markerPath, base);
    const marker = JSON.parse(fs.readFileSync(markerPath, 'utf8'));
    if (marker.version !== lock.version) return null;
    if (target.sha256 && !integrity.timingSafeHexEqual(marker.archiveSha256, target.sha256)) {
      return null;
    }
    const relExe =
      marker.executable ||
      target.executable ||
      (kind === 'node'
        ? platform === 'win32'
          ? 'node.exe'
          : 'node'
        : platform === 'win32'
          ? 'electron.exe'
          : 'electron');
    const binPath = path.join(installDir, relExe);
    const check = integrity.verifyRuntimeExecutable(binPath, {
      expectedSha256: marker.binarySha256,
      trustedBaseDir: base,
    });
    return check.ok ? check.path : null;
  } catch {
    return null;
  }
}

module.exports = {
  RuntimeComponentsManager,
  COMPONENT_CATALOG,
  resolveVerifiedManagedRuntime,
  CJK_UI_FONTS,
  OCR_FILES,
  FFMPEG_NPM_MAP,
  buildGithubCandidateUrls,
  buildHfCandidateUrls,
  buildTorCandidateUrls,
  buildNpmRegistries,
};
