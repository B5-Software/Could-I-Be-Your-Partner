/* SPDX-License-Identifier: GPL-3.0-or-later; Copyright (c) 2026 B5-Software */

import { t } from './i18n';
type DirEntry = { name: string; isDirectory: boolean; isFile: boolean };

export type LiteEditorState = {
  path?: string;
  dirty?: boolean;
  selection?: { start: number; end: number; selected: boolean };
};

export type LiteEditorContext = LiteEditorState & {
  workspace?: { path: string; location?: string }[];
  content?: string;
  language?: string;
};

type ComponentProgress = {
  componentId?: string;
  phase?: string;
  percent?: number;
  detail?: string;
  error?: string;
};

type LiteAPI = {
  listDirectory(dir: string): Promise<{ ok: boolean; entries?: DirEntry[]; error?: string }>;
  readFile(
    filePath: string,
    encoding?: string,
  ): Promise<{ ok: boolean; content?: string; encoding?: string; eol?: string; error?: string }>;
  writeFile(
    filePath: string,
    content: string,
    opts?: { encoding?: string; eol?: string },
  ): Promise<{ ok: boolean; error?: string }>;
  createFile(filePath: string, content?: string): Promise<{ ok: boolean; error?: string }>;
  makeDirectory(dirPath: string): Promise<{ ok: boolean; error?: string }>;
  deleteFile(filePath: string): Promise<{ ok: boolean; error?: string }>;
  deleteDirectory(dirPath: string): Promise<{ ok: boolean; error?: string }>;
  moveFile(src: string, dest: string): Promise<{ ok: boolean; error?: string }>;
  localSearch(
    dirPath: string,
    pattern: string,
    options?: Record<string, unknown>,
  ): Promise<{ ok: boolean; results?: string[]; error?: string }>;
  searchInFiles(
    paths: string[],
    pattern: string,
    options?: Record<string, unknown>,
  ): Promise<{
    ok: boolean;
    matches?: {
      file: string;
      matches: { line: number; text: string; matchStart?: number; matchEnd?: number }[];
    }[];
    totalMatches?: number;
    message?: string;
    error?: string;
  }>;
  readFileBase64?(filePath: string): Promise<{ ok: boolean; data?: string; mimeType?: string }>;
  componentsDownload?(id: string): Promise<{ ok: boolean; error?: string }>;
  componentsCancel?(id: string): Promise<{ ok: boolean; error?: string }>;
  onComponentsProgress?(cb: (p: ComponentProgress) => void): () => void;
};

type OpenTab = {
  path: string;
  name: string;
  language: string;
  encoding: string;
  eol: string;
  dirty: boolean;
  binary: boolean;
  isImage: boolean;
  imageUrl?: string;
  savedContent: string;
  model: any;
  viewState?: any;
};

const EXT_LANG: Record<string, string> = {
  ts: 'typescript',
  tsx: 'typescript',
  mts: 'typescript',
  cts: 'typescript',
  js: 'javascript',
  jsx: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  json: 'json',
  jsonc: 'json',
  html: 'html',
  htm: 'html',
  vue: 'html',
  svelte: 'html',
  css: 'css',
  scss: 'scss',
  less: 'less',
  py: 'python',
  pyw: 'python',
  rs: 'rust',
  go: 'go',
  java: 'java',
  kt: 'kotlin',
  c: 'c',
  h: 'c',
  cpp: 'cpp',
  cc: 'cpp',
  cxx: 'cpp',
  hpp: 'cpp',
  cs: 'csharp',
  rb: 'ruby',
  php: 'php',
  swift: 'swift',
  sql: 'sql',
  sh: 'shell',
  bash: 'shell',
  zsh: 'shell',
  ps1: 'powershell',
  bat: 'bat',
  cmd: 'bat',
  yml: 'yaml',
  yaml: 'yaml',
  toml: 'ini',
  ini: 'ini',
  cfg: 'ini',
  conf: 'ini',
  env: 'ini',
  xml: 'xml',
  svg: 'xml',
  md: 'markdown',
  markdown: 'markdown',
  dockerfile: 'dockerfile',
  graphql: 'graphql',
  gql: 'graphql',
  lua: 'lua',
  r: 'r',
  dart: 'dart',
  lean: 'plaintext',
  txt: 'plaintext',
  log: 'plaintext',
};

const BINARY_EXTS = new Set([
  'png',
  'jpg',
  'jpeg',
  'gif',
  'webp',
  'bmp',
  'ico',
  'avif',
  'pdf',
  'zip',
  'tar',
  'gz',
  'bz2',
  'xz',
  '7z',
  'rar',
  'exe',
  'dll',
  'so',
  'dylib',
  'node',
  'wasm',
  'asar',
  'pak',
  'mp3',
  'wav',
  'flac',
  'ogg',
  'm4a',
  'mp4',
  'mkv',
  'mov',
  'webm',
  'ttf',
  'otf',
  'woff',
  'woff2',
  'db',
  'sqlite',
  'sqlite3',
  'bin',
]);

const IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'ico', 'avif']);

const DIMMED_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  'build',
  '.cache',
  'target',
  '__pycache__',
  '.venv',
  'out',
]);

let monacoLoadPromise: Promise<any> | null = null;

function ensureMonacoLoaded(): Promise<any> {
  const win = window as any;
  if (win.monaco?.editor) return Promise.resolve(win.monaco);
  if (monacoLoadPromise) return monacoLoadPromise;
  monacoLoadPromise = new Promise((resolve, reject) => {
    const setupRequire = () => {
      const amdRequire = win.require;
      if (typeof amdRequire !== 'function' || typeof amdRequire.config !== 'function') {
        reject(new Error(t('core.liteeditor.442fc82f')));
        return;
      }
      const vsBase = new URL('../../../node_modules/monaco-editor/min/vs', location.href).href;
      const workerMain = new URL(
        '../../../node_modules/monaco-editor/min/vs/base/worker/workerMain.js',
        location.href,
      ).href;
      win.MonacoEnvironment = {
        getWorkerUrl: () => {
          const blob = new Blob(
            [
              `self.MonacoEnvironment = { baseUrl: ${JSON.stringify(vsBase)} };`,
              `importScripts(${JSON.stringify(workerMain)});`,
            ],
            { type: 'application/javascript' },
          );
          return URL.createObjectURL(blob);
        },
      };
      amdRequire.config({ paths: { vs: '../../../node_modules/monaco-editor/min/vs' } });
      amdRequire(
        ['vs/editor/editor.main'],
        () => resolve(win.monaco),
        (err: unknown) => {
          monacoLoadPromise = null;
          reject(err);
        },
      );
    };

    if (typeof win.require === 'function' && typeof win.require.config === 'function') {
      setupRequire();
      return;
    }
    const script = document.createElement('script');
    script.src = '../../../node_modules/monaco-editor/min/vs/loader.js';
    script.onload = () => setupRequire();
    script.onerror = () => {
      monacoLoadPromise = null;
      reject(new Error(t('core.liteeditor.0cc26641')));
    };
    document.head.appendChild(script);
  });
  return monacoLoadPromise;
}

let colorCanvasCtx: CanvasRenderingContext2D | null = null;
function cssColorToHex(value: string, fallback: string): string {
  const raw = (value || '').trim();
  if (!raw) return fallback;
  if (/^#[0-9a-fA-F]{6}$/.test(raw)) return raw;
  if (/^#[0-9a-fA-F]{3}$/.test(raw)) {
    return `#${raw[1]}${raw[1]}${raw[2]}${raw[2]}${raw[3]}${raw[3]}`;
  }
  try {
    if (!colorCanvasCtx) {
      const canvas = document.createElement('canvas');
      canvas.width = 1;
      canvas.height = 1;
      colorCanvasCtx = canvas.getContext('2d');
    }
    if (!colorCanvasCtx) return fallback;
    colorCanvasCtx.clearRect(0, 0, 1, 1);
    colorCanvasCtx.fillStyle = fallback;
    colorCanvasCtx.fillStyle = raw;
    colorCanvasCtx.fillRect(0, 0, 1, 1);
    const data = colorCanvasCtx.getImageData(0, 0, 1, 1).data;
    const hex = (n: number) => n.toString(16).padStart(2, '0');
    return `#${hex(data[0] ?? 0)}${hex(data[1] ?? 0)}${hex(data[2] ?? 0)}`;
  } catch {
    return fallback;
  }
}

function withAlphaHex(hex: string, alpha: number): string {
  const base = cssColorToHex(hex, '#4f8cff').slice(0, 7);
  const a = Math.max(0, Math.min(255, Math.round(alpha * 255)))
    .toString(16)
    .padStart(2, '0');
  return `${base}${a}`;
}

function isDarkHex(hex: string): boolean {
  const clean = cssColorToHex(hex, '#ffffff').slice(1);
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return 0.299 * r + 0.587 * g + 0.114 * b < 140;
}

function escapeHtml(text: string): string {
  return String(text ?? '').replace(
    /[&<>"']/g,
    (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch] || ch,
  );
}

function splitName(filePath: string): string {
  return (
    String(filePath || '')
      .replace(/[\\/]+$/, '')
      .split(/[\\/]/)
      .pop() || filePath
  );
}

function extOf(name: string): string {
  const base = splitName(name).toLowerCase();
  if (base === 'dockerfile') return 'dockerfile';
  const dot = base.lastIndexOf('.');
  return dot > 0 ? base.slice(dot + 1) : '';
}

function inferLanguage(name: string): string {
  return EXT_LANG[extOf(name)] || 'plaintext';
}

function iconForFile(name: string): { icon: string; cls: string } {
  const ext = extOf(name);
  if (ext === 'ts' || ext === 'tsx' || ext === 'mts' || ext === 'cts')
    return { icon: 'fa-solid fa-file-code', cls: 'lite-ic-ts' };
  if (ext === 'js' || ext === 'jsx' || ext === 'mjs' || ext === 'cjs')
    return { icon: 'fa-brands fa-js', cls: 'lite-ic-js' };
  if (ext === 'py' || ext === 'pyw') return { icon: 'fa-brands fa-python', cls: 'lite-ic-py' };
  if (ext === 'rs') return { icon: 'fa-solid fa-gear', cls: 'lite-ic-rs' };
  if (ext === 'json' || ext === 'jsonc')
    return { icon: 'fa-solid fa-file-code', cls: 'lite-ic-json' };
  if (ext === 'css' || ext === 'scss' || ext === 'less')
    return { icon: 'fa-brands fa-css3-alt', cls: 'lite-ic-css' };
  if (ext === 'html' || ext === 'htm' || ext === 'vue' || ext === 'svelte')
    return { icon: 'fa-brands fa-html5', cls: 'lite-ic-html' };
  if (ext === 'md' || ext === 'markdown')
    return { icon: 'fa-solid fa-file-lines', cls: 'lite-ic-md' };
  if (ext === 'sh' || ext === 'bash' || ext === 'ps1' || ext === 'bat' || ext === 'cmd')
    return { icon: 'fa-solid fa-terminal', cls: 'lite-ic-sh' };
  if (IMAGE_EXTS.has(ext)) return { icon: 'fa-solid fa-image', cls: 'lite-ic-img' };
  return { icon: 'fa-regular fa-file', cls: '' };
}

function joinPath(base: string, child: string, location: string): string {
  const sep = location === 'vm' || (!base.includes('\\') && base.startsWith('/')) ? '/' : '\\';
  const cleanBase = base.replace(/[\\/]+$/, '');
  const cleanChild = child.replace(/^[\\/]+/, '');
  return cleanBase ? `${cleanBase}${sep}${cleanChild}` : cleanChild;
}

function parentPath(target: string): string {
  const clean = target.replace(/[\\/]+$/, '');
  const idx = Math.max(clean.lastIndexOf('/'), clean.lastIndexOf('\\'));
  return idx > 0 ? clean.slice(0, idx) : clean;
}

function relativeToWorkspace(filePath: string, workspace: string): string {
  const normFile = filePath.replace(/\\/g, '/');
  const normWs = workspace.replace(/\\/g, '/').replace(/\/+$/, '');
  if (normWs && normFile.toLowerCase().startsWith(normWs.toLowerCase() + '/')) {
    return normFile.slice(normWs.length + 1);
  }
  return normFile;
}

export class LiteCodeEditor {
  private root: HTMLElement;
  private mounted = false;
  private active = false;
  private workspacePath = '';
  private location = 'host';
  private sidebarMode: 'explorer' | 'search' = 'explorer';
  private sidebarCollapsed = false;
  private sidebarWidth = 248;
  private expandedDirs = new Set<string>();
  private dirCache = new Map<string, DirEntry[]>();
  private filterQuery = '';
  private tabs: OpenTab[] = [];
  private activeTabPath = '';
  private monaco: any = null;
  private editor: any = null;
  private wordWrap = false;
  private minimap = true;
  private quickOpenFiles: string[] = [];
  private quickOpenSelectedIdx = 0;
  private quickOpenVisible = false;
  private codeossDownloading = false;
  private codeossInstalled = false;
  private codeossPercent = 0;
  private codeossDetail = '';
  private themeObserver: MutationObserver | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private promptAction: ((value: string) => Promise<void>) | null = null;
  private stateListeners = new Set<(state: LiteEditorState) => void>();

  constructor(
    private api: LiteAPI,
    private viewport: HTMLElement,
    private opts: {
      onUpgradeCodeOSS?: () => void;
      onNotify?: (message: string, type?: 'info' | 'success' | 'error') => void;
    } = {},
  ) {
    this.root = document.createElement('div');
    this.root.className = 'lite-editor hidden';
    this.root.id = 'lite-code-editor';
    this.root.setAttribute('role', 'region');
    this.root.setAttribute('aria-label', t('core.liteeditor.0717cde6'));

    try {
      const savedW = Number(localStorage.getItem('cibyp.lite.sidebar.width'));
      if (Number.isFinite(savedW) && savedW >= 160 && savedW <= 480) this.sidebarWidth = savedW;
      this.wordWrap = localStorage.getItem('cibyp.lite.wordWrap') === 'true';
      this.minimap = localStorage.getItem('cibyp.lite.minimap') !== 'false';
    } catch {
      /* ignore */
    }
  }

  onEditorState(listener: (state: LiteEditorState) => void): () => void {
    this.stateListeners.add(listener);
    return () => this.stateListeners.delete(listener);
  }

  private emitEditorState(): void {
    const state = this.getEditorState();
    for (const listener of this.stateListeners) {
      try {
        listener(state);
      } catch {
        /* ignore */
      }
    }
  }

  isActive(): boolean {
    return this.active;
  }

  setCodeOSSReady(installed: boolean): void {
    this.codeossInstalled = installed;
    if (installed) this.codeossDownloading = false;
    this.renderUpgradeState();
  }

  private mount(): void {
    if (this.mounted) return;
    this.mounted = true;
    this.root.innerHTML = `
      <div class="lite-editor-body">
        <nav class="lite-rail" aria-label="${t('core.liteeditor.85cf17f2')}">
          <button class="lite-rail-btn active" data-lite-view="explorer" title="${t('core.liteeditor.9796bfb6')} (Ctrl+Shift+E)" aria-label="${t('core.liteeditor.9796bfb6')}"><i class="fa-solid fa-folder-tree"></i></button>
          <button class="lite-rail-btn" data-lite-view="search" title="${t('core.liteeditor.c3bc3dc5')} (Ctrl+Shift+F)" aria-label="${t('core.liteeditor.c3bc3dc5')}"><i class="fa-solid fa-magnifying-glass"></i></button>
          <button class="lite-rail-btn" data-lite-act="quickopen" title="${t('core.liteeditor.90f0373d')} (Ctrl+P)" aria-label="${t('core.liteeditor.90f0373d')}"><i class="fa-solid fa-bolt"></i></button>
          <span class="lite-rail-spacer"></span>
          <button class="lite-rail-btn" data-lite-act="toggle-sidebar" title="${t('core.liteeditor.5cee2f00')} (Ctrl+B)" aria-label="${t('core.liteeditor.0a44824c')}"><i class="fa-solid fa-table-columns"></i></button>
        </nav>

        <aside class="lite-sidebar" style="--lite-sidebar-width:${this.sidebarWidth}px">
          <div class="lite-explorer-pane" data-pane="explorer">
            <div class="lite-sidebar-header">
              <span class="lite-sidebar-title" data-role="ws-title">${t('ui.code.workspace')}</span>
              <div class="lite-sidebar-actions">
                <button class="lite-icon-btn" data-lite-act="new-file" title="${t('v3.bridge.d4526eb9')}" aria-label="${t('v3.bridge.d4526eb9')}"><i class="fa-solid fa-file-circle-plus"></i></button>
                <button class="lite-icon-btn" data-lite-act="new-folder" title="${t('ui.vmFiles.newFolder')}" aria-label="${t('ui.vmFiles.newFolder')}"><i class="fa-solid fa-folder-plus"></i></button>
                <button class="lite-icon-btn" data-lite-act="collapse-all" title="${t('core.liteeditor.734d3c4d')}" aria-label="${t('core.liteeditor.734d3c4d')}"><i class="fa-solid fa-angles-up"></i></button>
                <button class="lite-icon-btn" data-lite-act="refresh-tree" title="${t('core.liteeditor.5ce653f3')}" aria-label="${t('core.liteeditor.5ce653f3')}"><i class="fa-solid fa-rotate"></i></button>
              </div>
            </div>
            <div class="lite-inline-prompt hidden" data-role="inline-prompt">
              <span class="lite-inline-prompt-label" data-role="prompt-label"></span>
              <div class="lite-inline-prompt-row">
                <input class="lite-input" type="text" data-role="prompt-input" autocomplete="off" spellcheck="false" aria-label="${t('core.liteeditor.2640d30c')}" />
                <button class="lite-icon-btn" data-role="prompt-ok" title="${t('ui.common.confirm')}"><i class="fa-solid fa-check"></i></button>
                <button class="lite-icon-btn" data-role="prompt-cancel" title="${t('ui.camera.cancel')}"><i class="fa-solid fa-xmark"></i></button>
              </div>
            </div>
            <div class="lite-sidebar-filter">
              <input class="lite-input" type="text" data-role="tree-filter" placeholder="${t('core.liteeditor.d404269d')}" autocomplete="off" spellcheck="false" aria-label="${t('core.liteeditor.bd7d6707')}" />
            </div>
            <div class="lite-tree" data-role="tree"></div>
          </div>

          <div class="lite-search-pane hidden" data-pane="search">
            <div class="lite-sidebar-header">
              <span class="lite-sidebar-title">${t('core.liteeditor.c3bc3dc5')}</span>
              <div class="lite-sidebar-actions">
                <button class="lite-icon-btn" data-lite-act="clear-search" title="${t('core.liteeditor.0fe9f67f')}" aria-label="${t('core.liteeditor.0fe9f67f')}"><i class="fa-solid fa-eraser"></i></button>
              </div>
            </div>
            <div class="lite-search-controls">
              <div class="lite-search-input-row">
                <input class="lite-input" type="text" data-role="search-input" placeholder="${t('core.liteeditor.f7ab173c')} Enter ${t('core.liteeditor.c85d9132')}" autocomplete="off" spellcheck="false" aria-label="${t('core.liteeditor.3debd68d')}" />
                <button class="lite-icon-btn" data-lite-act="run-search" title="${t('core.liteeditor.8fdc065e')}" aria-label="${t('core.liteeditor.8fdc065e')}"><i class="fa-solid fa-magnifying-glass"></i></button>
              </div>
              <div class="lite-search-summary" data-role="search-summary"></div>
            </div>
            <div class="lite-search-results" data-role="search-results">
              <div class="lite-tree-empty">${t('core.liteeditor.091498fc')}</div>
            </div>
          </div>
          <div class="lite-sidebar-resizer" data-role="sidebar-resizer"></div>
        </aside>

        <div class="lite-main">
          <div class="lite-tabbar">
            <div class="lite-tabs-scroll" data-role="tabs" role="tablist"></div>
            <div class="lite-tabbar-actions">
              <button class="lite-icon-btn" data-lite-act="save" title="${t('core.liteeditor.94a9601f')} (Ctrl+S)" aria-label="${t('core.liteeditor.94a9601f')}"><i class="fa-solid fa-floppy-disk"></i></button>
              <button class="lite-icon-btn" data-lite-act="find" title="${t('core.liteeditor.cc489dea')} (Ctrl+F)" aria-label="${t('core.liteeditor.cc489dea')}"><i class="fa-solid fa-magnifying-glass"></i></button>
              <button class="lite-icon-btn ${this.wordWrap ? 'active' : ''}" data-lite-act="wrap" title="${t('core.liteeditor.8ad6b817')} (Alt+Z)" aria-label="${t('core.liteeditor.8ad6b817')}"><i class="fa-solid fa-bars-staggered"></i></button>
              <button class="lite-icon-btn ${this.minimap ? 'active' : ''}" data-lite-act="minimap" title="${t('core.liteeditor.86c5b62a')}" aria-label="${t('core.liteeditor.86c5b62a')}"><i class="fa-solid fa-map"></i></button>
              <button class="lite-icon-btn" data-lite-act="reload-file" title="${t('core.liteeditor.395a933e')}" aria-label="${t('core.liteeditor.395a933e')}"><i class="fa-solid fa-arrows-rotate"></i></button>
            </div>
          </div>

          <div class="lite-breadcrumbs hidden" data-role="breadcrumbs">
            <div class="lite-breadcrumb-path" data-role="breadcrumb-path"></div>
          </div>

          <div class="lite-stage">
            <div class="lite-welcome" data-role="welcome">
              <div class="lite-welcome-card">
                <div class="lite-welcome-hero">
                  <div class="lite-welcome-logo"><i class="fa-solid fa-code"></i></div>
                  <div>
                    <h2 class="lite-welcome-title">CIBYP Lite ${t('core.liteeditor.86362a82')}</h2>
                    <p class="lite-welcome-sub" data-role="welcome-ws">${t('core.liteeditor.0e813bcf')}</p>
                  </div>
                </div>
                <div class="lite-welcome-actions">
                  <button class="lite-welcome-action" data-lite-act="quickopen">
                    <i class="fa-solid fa-bolt"></i>
                    <strong>${t('core.liteeditor.90f0373d')}</strong>
                    <kbd>Ctrl+P</kbd>
                  </button>
                  <button class="lite-welcome-action" data-lite-act="open-search">
                    <i class="fa-solid fa-magnifying-glass"></i>
                    <strong>${t('core.liteeditor.6039e8f1')}</strong>
                    <kbd>Ctrl+Shift+F</kbd>
                  </button>
                  <button class="lite-welcome-action" data-lite-act="new-file">
                    <i class="fa-solid fa-file-circle-plus"></i>
                    <strong>${t('core.liteeditor.178cc75c')}</strong>
                    <kbd>${t('core.liteeditor.074b8e63')}</kbd>
                  </button>
                </div>
                <div class="lite-upgrade-card">
                  <div class="lite-upgrade-info">
                    <strong><i class="fa-solid fa-cubes"></i> ${t('core.liteeditor.96b1b891')} IDE？</strong>
                    <span data-role="welcome-upgrade-desc">${t('core.liteeditor.bc4a482b')} AI ${t('core.liteeditor.e20c044e')} Git ${t('core.liteeditor.7bdc8aa3')} Code-OSS。</span>
                  </div>
                  <button class="btn-primary btn-sm lite-upgrade-btn" data-lite-act="download-codeoss" data-role="welcome-upgrade-btn">
                    <i class="fa-solid fa-download"></i> ${t('core.liteeditor.9f1696b2')} Code-OSS
                  </button>
                </div>
              </div>
            </div>

            <div class="lite-binary-preview hidden" data-role="binary-preview"></div>
            <div class="lite-monaco-host hidden" data-role="monaco-host"></div>

            <div class="lite-quickopen hidden" data-role="quickopen" role="dialog" aria-label="${t('core.liteeditor.90f0373d')}">
              <div class="lite-quickopen-input-wrap">
                <i class="fa-solid fa-magnifying-glass"></i>
                <input class="lite-quickopen-input" type="text" data-role="quickopen-input" placeholder="${t('core.liteeditor.0d2a41fc')} (Esc ${t('ui.common.close')})" autocomplete="off" spellcheck="false" aria-label="${t('core.liteeditor.118fcc9b')}" />
              </div>
              <div class="lite-quickopen-list" data-role="quickopen-list"></div>
            </div>
          </div>
        </div>
      </div>

      <footer class="lite-statusbar">
        <div class="lite-status-left">
          <span class="lite-status-pill"><i class="fa-solid fa-feather-pointed"></i> CIBYP Lite</span>
          <span data-role="status-location">${t('ui.frontend.host')}</span>
          <span data-role="status-msg"></span>
        </div>
        <div class="lite-status-right">
          <span data-role="status-cursor"></span>
          <span data-role="status-encoding"></span>
          <span data-role="status-eol"></span>
          <span data-role="status-lang"></span>
          <span class="lite-status-progress hidden" data-role="status-progress">
            <span class="lite-status-progress-track"><i class="lite-status-progress-fill" data-role="status-progress-fill"></i></span>
            <span data-role="status-progress-text">0%</span>
          </span>
          <button class="lite-status-btn" data-lite-act="download-codeoss" data-role="status-upgrade-btn" title="${t('core.liteeditor.382de58d')} Code-OSS ${t('core.liteeditor.65fdeb92')} IDE">
            <i class="fa-solid fa-download"></i> ${t('core.liteeditor.2e8e7095')} Code-OSS
          </button>
        </div>
      </footer>
    `;

    this.viewport.append(this.root);
    this.bindEvents();
    this.bindObservers();
  }

  private q<T extends HTMLElement = HTMLElement>(selector: string): T | null {
    return this.root.querySelector<T>(selector);
  }

  private bindEvents(): void {
    // Activity rail clicks
    this.root.addEventListener('click', (e) => {
      const target = e.target as HTMLElement;
      const viewBtn = target.closest<HTMLElement>('[data-lite-view]');
      if (viewBtn) {
        const mode = viewBtn.dataset.liteView as 'explorer' | 'search';
        if (this.sidebarMode === mode && !this.sidebarCollapsed) {
          this.toggleSidebar(true);
        } else {
          this.sidebarMode = mode;
          this.toggleSidebar(false);
          this.syncSidebarView();
        }
        return;
      }

      const actBtn = target.closest<HTMLElement>('[data-lite-act]');
      if (actBtn) {
        const act = actBtn.dataset.liteAct;
        if (act === 'toggle-sidebar') this.toggleSidebar();
        else if (act === 'new-file') this.promptCreate('file', this.workspacePath);
        else if (act === 'new-folder') this.promptCreate('dir', this.workspacePath);
        else if (act === 'collapse-all') {
          this.expandedDirs.clear();
          if (this.workspacePath) this.expandedDirs.add(this.workspacePath);
          this.renderTree();
        } else if (act === 'refresh-tree') void this.refreshTree();
        else if (act === 'save') void this.saveActiveFile();
        else if (act === 'find') this.triggerFind();
        else if (act === 'wrap') this.toggleWordWrap();
        else if (act === 'minimap') this.toggleMinimap();
        else if (act === 'reload-file') void this.reloadActiveFile();
        else if (act === 'quickopen') void this.openQuickOpen();
        else if (act === 'open-search') {
          this.sidebarMode = 'search';
          this.toggleSidebar(false);
          this.syncSidebarView();
          this.q<HTMLInputElement>('[data-role="search-input"]')?.focus();
        } else if (act === 'run-search') void this.runWorkspaceSearch();
        else if (act === 'clear-search') {
          const inp = this.q<HTMLInputElement>('[data-role="search-input"]');
          if (inp) inp.value = '';
          const sum = this.q('[data-role="search-summary"]');
          if (sum) sum.textContent = '';
          const res = this.q('[data-role="search-results"]');
          if (res) res.innerHTML = t('core.liteeditor.5a65fc62');
        } else if (act === 'download-codeoss') {
          void this.handleUpgradeClick();
        }
      }
    });

    // Tree filter
    this.q<HTMLInputElement>('[data-role="tree-filter"]')?.addEventListener('input', (e) => {
      this.filterQuery = ((e.target as HTMLInputElement).value || '').trim().toLowerCase();
      this.renderTree();
    });

    // Workspace search Enter key
    this.q<HTMLInputElement>('[data-role="search-input"]')?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        void this.runWorkspaceSearch();
      }
    });

    // Inline prompt
    const promptInput = this.q<HTMLInputElement>('[data-role="prompt-input"]');
    const commitPrompt = async () => {
      const fn = this.promptAction;
      const val = (promptInput?.value || '').trim();
      this.hideInlinePrompt();
      if (fn && val) await fn(val);
    };
    this.q('[data-role="prompt-ok"]')?.addEventListener('click', () => void commitPrompt());
    this.q('[data-role="prompt-cancel"]')?.addEventListener('click', () => this.hideInlinePrompt());
    promptInput?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        void commitPrompt();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        this.hideInlinePrompt();
      }
    });

    // Quick Open input
    const qoInput = this.q<HTMLInputElement>('[data-role="quickopen-input"]');
    qoInput?.addEventListener('input', () => {
      this.quickOpenSelectedIdx = 0;
      this.renderQuickOpenList();
    });
    qoInput?.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        this.closeQuickOpen();
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        this.quickOpenSelectedIdx++;
        this.renderQuickOpenList();
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        this.quickOpenSelectedIdx = Math.max(0, this.quickOpenSelectedIdx - 1);
        this.renderQuickOpenList();
      } else if (e.key === 'Enter') {
        e.preventDefault();
        const selected = this.q<HTMLElement>('.lite-quickopen-item.selected');
        const targetPath = selected?.dataset.filePath;
        this.closeQuickOpen();
        if (targetPath) void this.openFile(targetPath);
      }
    });

    // Sidebar resizer drag
    const resizer = this.q<HTMLElement>('[data-role="sidebar-resizer"]');
    const sidebar = this.q<HTMLElement>('.lite-sidebar');
    if (resizer && sidebar) {
      resizer.addEventListener('pointerdown', (e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        resizer.setPointerCapture(e.pointerId);
        resizer.classList.add('dragging');
      });
      resizer.addEventListener('pointermove', (e) => {
        if (!resizer.hasPointerCapture(e.pointerId)) return;
        const left = sidebar.getBoundingClientRect().left;
        const next = Math.max(160, Math.min(480, Math.round(e.clientX - left)));
        this.sidebarWidth = next;
        sidebar.style.setProperty('--lite-sidebar-width', `${next}px`);
        this.editor?.layout();
      });
      const finishDrag = () => {
        resizer.classList.remove('dragging');
        try {
          localStorage.setItem('cibyp.lite.sidebar.width', String(this.sidebarWidth));
        } catch {
          /* ignore */
        }
      };
      resizer.addEventListener('lostpointercapture', finishDrag);
      resizer.addEventListener('pointerup', (e) => {
        if (resizer.hasPointerCapture(e.pointerId)) resizer.releasePointerCapture(e.pointerId);
      });
    }

    // Keyboard shortcuts when Lite Editor is active
    window.addEventListener('keydown', (e) => {
      if (!this.active || this.root.classList.contains('hidden')) return;
      const mod = e.ctrlKey || e.metaKey;
      if (mod && !e.shiftKey && e.key.toLowerCase() === 's') {
        e.preventDefault();
        void this.saveActiveFile();
      } else if (mod && !e.shiftKey && e.key.toLowerCase() === 'p') {
        e.preventDefault();
        void this.openQuickOpen();
      } else if (mod && e.shiftKey && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        this.sidebarMode = 'search';
        this.toggleSidebar(false);
        this.syncSidebarView();
        this.q<HTMLInputElement>('[data-role="search-input"]')?.focus();
      } else if (mod && !e.shiftKey && e.key.toLowerCase() === 'b') {
        const activeEl = document.activeElement;
        if (activeEl && this.root.contains(activeEl)) {
          e.preventDefault();
          this.toggleSidebar();
        }
      } else if (e.altKey && !mod && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        this.toggleWordWrap();
      } else if (e.key === 'Escape' && this.quickOpenVisible) {
        e.preventDefault();
        this.closeQuickOpen();
      }
    });

    // Listen to Code-OSS component download progress
    this.api.onComponentsProgress?.((p) => {
      if (!p || p.componentId !== 'codeoss') return;
      if (p.phase === 'done') {
        this.codeossDownloading = false;
        this.codeossInstalled = true;
        this.codeossPercent = 100;
        this.codeossDetail = t('v3.ui.4abdd57c');
        this.renderUpgradeState();
        this.notify(t('core.liteeditor.fc5ba599'), 'success');
      } else if (p.phase === 'error') {
        this.codeossDownloading = false;
        this.codeossDetail = '';
        this.renderUpgradeState();
      } else {
        this.codeossDownloading = true;
        this.codeossPercent = Math.max(0, Math.min(99, p.percent || 0));
        this.codeossDetail = p.detail || t('v3.ui.327d59b5');
        this.renderUpgradeState();
      }
    });
  }

  private bindObservers(): void {
    this.themeObserver = new MutationObserver(() => {
      if (this.monaco) this.applyMonacoTheme();
    });
    this.themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme', 'data-frontend', 'style', 'class'],
    });
    window.addEventListener('cibyp:appearance-changed', () => {
      if (this.monaco) setTimeout(() => this.applyMonacoTheme(), 30);
    });
    this.resizeObserver = new ResizeObserver(() => {
      if (this.active && this.editor) this.editor.layout();
    });
    this.resizeObserver.observe(this.root);
  }

  private notify(message: string, type: 'info' | 'success' | 'error' = 'info'): void {
    if (this.opts.onNotify) this.opts.onNotify(message, type);
    else if (typeof (window as any).showToast === 'function')
      (window as any).showToast(message, type, 3000);
  }

  private setStatusMessage(msg: string, clearAfterMs = 2400): void {
    const el = this.q('[data-role="status-msg"]');
    if (!el) return;
    el.textContent = msg;
    if (clearAfterMs > 0 && msg) {
      setTimeout(() => {
        if (el.textContent === msg) el.textContent = '';
      }, clearAfterMs);
    }
  }

  async activate(workspacePath: string, location = 'host'): Promise<void> {
    this.mount();
    this.active = true;
    this.root.classList.remove('hidden');
    const changed = workspacePath !== this.workspacePath || location !== this.location;
    this.workspacePath = workspacePath || '';
    this.location = location || 'host';

    const locEl = this.q('[data-role="status-location"]');
    if (locEl)
      locEl.textContent =
        this.location === 'vm' ? t('core.liteeditor.758d932b') : t('ui.frontend.host');
    const wsTitle = this.q('[data-role="ws-title"]');
    if (wsTitle)
      wsTitle.textContent = this.workspacePath
        ? splitName(this.workspacePath)
        : t('ui.code.noWorkspaceSelected');
    const welcomeWs = this.q('[data-role="welcome-ws"]');
    if (welcomeWs) {
      welcomeWs.textContent = this.workspacePath
        ? t('core.liteeditor.435be5ec', { p0: String(this.workspacePath) })
        : t('core.liteeditor.7c208ef0');
    }

    if (changed) {
      this.closeAllTabs();
      this.dirCache.clear();
      this.expandedDirs.clear();
      this.quickOpenFiles = [];
      if (this.workspacePath) {
        this.expandedDirs.add(this.workspacePath);
        await this.loadDirectory(this.workspacePath);
      }
      this.renderTree();
      this.renderTabs();
      this.syncStageVisibility();
    }
    this.renderUpgradeState();
    this.editor?.layout();
    this.emitEditorState();
  }

  deactivate(): void {
    this.active = false;
    if (this.mounted) this.root.classList.add('hidden');
  }

  private toggleSidebar(forceCollapsed?: boolean): void {
    this.sidebarCollapsed =
      typeof forceCollapsed === 'boolean' ? forceCollapsed : !this.sidebarCollapsed;
    this.q('.lite-sidebar')?.classList.toggle('collapsed', this.sidebarCollapsed);
    this.syncSidebarView();
    setTimeout(() => this.editor?.layout(), 30);
  }

  private syncSidebarView(): void {
    const exp = this.q('[data-pane="explorer"]');
    const src = this.q('[data-pane="search"]');
    exp?.classList.toggle('hidden', this.sidebarMode !== 'explorer');
    src?.classList.toggle('hidden', this.sidebarMode !== 'search');
    this.root.querySelectorAll<HTMLElement>('[data-lite-view]').forEach((btn) => {
      btn.classList.toggle(
        'active',
        !this.sidebarCollapsed && btn.dataset.liteView === this.sidebarMode,
      );
    });
  }

  private async loadDirectory(dirPath: string): Promise<DirEntry[]> {
    const res = await this.api.listDirectory(dirPath);
    if (!res?.ok || !Array.isArray(res.entries)) {
      this.dirCache.set(dirPath, []);
      return [];
    }
    const sorted = [...res.entries].sort((a, b) => {
      if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1 : 1;
      return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
    });
    this.dirCache.set(dirPath, sorted);
    return sorted;
  }

  async refreshTree(): Promise<void> {
    if (!this.workspacePath) return;
    const toRefresh = [...this.expandedDirs];
    if (!toRefresh.includes(this.workspacePath)) toRefresh.unshift(this.workspacePath);
    await Promise.all(toRefresh.map((d) => this.loadDirectory(d)));
    this.quickOpenFiles = [];
    this.renderTree();
  }

  private renderTree(): void {
    const host = this.q('[data-role="tree"]');
    if (!host) return;
    if (!this.workspacePath) {
      host.innerHTML = t('core.liteeditor.47513266');
      return;
    }
    const rootEntries = this.dirCache.get(this.workspacePath) || [];
    if (!rootEntries.length) {
      host.innerHTML = t('core.liteeditor.563092db');
      return;
    }
    const frag = document.createDocumentFragment();
    const renderLevel = (dirPath: string, depth: number) => {
      const entries = this.dirCache.get(dirPath) || [];
      for (const entry of entries) {
        const full = joinPath(dirPath, entry.name, this.location);
        const matchesFilter =
          !this.filterQuery || entry.name.toLowerCase().includes(this.filterQuery);
        const expanded = this.expandedDirs.has(full);
        if (!matchesFilter && !entry.isDirectory) continue;

        const row = document.createElement('div');
        row.className = 'lite-tree-row';
        if (full === this.activeTabPath) row.classList.add('active');
        if (entry.isDirectory && DIMMED_DIRS.has(entry.name)) row.classList.add('dimmed');
        row.style.paddingLeft = `${6 + depth * 14}px`;
        row.title = full;

        if (entry.isDirectory) {
          row.innerHTML = `
            <span class="lite-tree-chevron"><i class="fa-solid ${expanded ? 'fa-chevron-down' : 'fa-chevron-right'}"></i></span>
            <span class="lite-tree-icon lite-ic-dir"><i class="fa-solid ${expanded ? 'fa-folder-open' : 'fa-folder'}"></i></span>
            <span class="lite-tree-name">${escapeHtml(entry.name)}</span>
            <span class="lite-tree-row-actions">
              <button class="lite-icon-btn" data-row-act="new-file" title="${t('core.liteeditor.3f327814')}"><i class="fa-solid fa-plus"></i></button>
              <button class="lite-icon-btn" data-row-act="rename" title="${t('core.liteeditor.1cd80fd7')}"><i class="fa-solid fa-pen"></i></button>
              <button class="lite-icon-btn" data-row-act="delete" title="${t('core.liteeditor.82d483ec')}"><i class="fa-solid fa-trash"></i></button>
            </span>
          `;
        } else {
          const ic = iconForFile(entry.name);
          row.innerHTML = `
            <span class="lite-tree-chevron"></span>
            <span class="lite-tree-icon ${ic.cls}"><i class="${ic.icon}"></i></span>
            <span class="lite-tree-name">${escapeHtml(entry.name)}</span>
            <span class="lite-tree-row-actions">
              <button class="lite-icon-btn" data-row-act="rename" title="${t('core.liteeditor.1cd80fd7')}"><i class="fa-solid fa-pen"></i></button>
              <button class="lite-icon-btn" data-row-act="delete" title="${t('core.liteeditor.935cd54e')}"><i class="fa-solid fa-trash"></i></button>
            </span>
          `;
        }

        row.addEventListener('click', (ev) => {
          const actBtn = (ev.target as HTMLElement).closest<HTMLElement>('[data-row-act]');
          if (actBtn) {
            ev.stopPropagation();
            const act = actBtn.dataset.rowAct;
            if (act === 'new-file') this.promptCreate('file', full);
            else if (act === 'rename') this.promptRename(full, entry.name);
            else if (act === 'delete') void this.confirmDelete(full, entry.isDirectory);
            return;
          }
          if (entry.isDirectory) {
            if (this.expandedDirs.has(full)) {
              this.expandedDirs.delete(full);
              this.renderTree();
            } else {
              this.expandedDirs.add(full);
              void this.loadDirectory(full).then(() => this.renderTree());
            }
          } else {
            void this.openFile(full);
          }
        });
        frag.append(row);

        if (entry.isDirectory && expanded) {
          renderLevel(full, depth + 1);
        }
      }
    };

    renderLevel(this.workspacePath, 0);
    host.replaceChildren(frag);
  }

  private showInlinePrompt(
    label: string,
    initial: string,
    onCommit: (val: string) => Promise<void>,
  ): void {
    this.sidebarMode = 'explorer';
    this.toggleSidebar(false);
    this.syncSidebarView();
    const box = this.q('[data-role="inline-prompt"]');
    const lbl = this.q('[data-role="prompt-label"]');
    const inp = this.q<HTMLInputElement>('[data-role="prompt-input"]');
    if (!box || !lbl || !inp) return;
    lbl.textContent = label;
    inp.value = initial;
    this.promptAction = onCommit;
    box.classList.remove('hidden');
    inp.focus();
    inp.select();
  }

  private hideInlinePrompt(): void {
    this.promptAction = null;
    this.q('[data-role="inline-prompt"]')?.classList.add('hidden');
  }

  private promptCreate(kind: 'file' | 'dir', baseDir: string): void {
    const dir = baseDir || this.workspacePath;
    if (!dir) {
      this.notify(t('ui.status.openWorkspaceFirst'), 'info');
      return;
    }
    const rel = relativeToWorkspace(dir, this.workspacePath) || '.';
    this.showInlinePrompt(
      kind === 'file'
        ? t('core.liteeditor.ecb0822e', { p0: String(rel) })
        : t('core.liteeditor.890aa92a', { p0: String(rel) }),
      '',
      async (name) => {
        const target = joinPath(dir, name, this.location);
        const res =
          kind === 'file'
            ? await this.api.createFile(target, '')
            : await this.api.makeDirectory(target);
        if (!res?.ok) {
          this.notify(res?.error || t('core.liteeditor.deb39901'), 'error');
          return;
        }
        this.expandedDirs.add(dir);
        await this.refreshTree();
        if (kind === 'file') await this.openFile(target);
      },
    );
  }

  private promptRename(oldPath: string, oldName: string): void {
    this.showInlinePrompt(
      t('core.liteeditor.62a8838e', { p0: String(oldName) }),
      oldName,
      async (newName) => {
        if (newName === oldName) return;
        const dest = joinPath(parentPath(oldPath), newName, this.location);
        const res = await this.api.moveFile(oldPath, dest);
        if (!res?.ok) {
          this.notify(res?.error || t('core.liteeditor.1664ff60'), 'error');
          return;
        }
        const tab = this.tabs.find((t) => t.path === oldPath);
        if (tab) {
          tab.path = dest;
          tab.name = splitName(dest);
          tab.language = inferLanguage(tab.name);
          if (tab.model && this.monaco) {
            this.monaco.editor.setModelLanguage(tab.model, tab.language);
          }
          if (this.activeTabPath === oldPath) this.activeTabPath = dest;
        }
        await this.refreshTree();
        this.renderTabs();
        this.renderBreadcrumbs();
        this.emitEditorState();
      },
    );
  }

  private async confirmDelete(targetPath: string, isDir: boolean): Promise<void> {
    const label = t('core.liteeditor.bf51d9be', {
      p0: t(isDir ? 'core.liteeditor.kindDir' : 'core.liteeditor.kindFile'),
      p1: String(splitName(targetPath)),
    });
    const ok = (window as any).api?.confirmSensitive
      ? await (window as any).api.confirmSensitive(label)
      : window.confirm(label);
    if (!ok) return;
    const res = isDir
      ? await this.api.deleteDirectory(targetPath)
      : await this.api.deleteFile(targetPath);
    if (!res?.ok) {
      this.notify(res?.error || t('v3.bridge.72250c59'), 'error');
      return;
    }
    this.closeTab(targetPath, true);
    await this.refreshTree();
  }

  private async ensureMonaco(): Promise<void> {
    if (this.editor && this.monaco) return;
    const monaco = await ensureMonacoLoaded();
    this.monaco = monaco;
    this.applyMonacoTheme();
    const host = this.q('[data-role="monaco-host"]');
    if (!host) return;
    this.editor = monaco.editor.create(host, {
      value: '',
      language: 'plaintext',
      theme: 'cibyp-lite',
      automaticLayout: true,
      fontSize: 13.5,
      lineHeight: 22,
      fontFamily:
        "'JetBrains Mono', 'Cascadia Code', 'Fira Code', ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
      fontLigatures: true,
      tabSize: 2,
      insertSpaces: true,
      wordWrap: this.wordWrap ? 'on' : 'off',
      minimap: { enabled: this.minimap, renderCharacters: false, scale: 1 },
      smoothScrolling: true,
      cursorBlinking: 'smooth',
      cursorSmoothCaretAnimation: 'on',
      bracketPairColorization: { enabled: true },
      renderLineHighlight: 'all',
      scrollBeyondLastLine: false,
      padding: { top: 10, bottom: 16 },
      scrollbar: { verticalScrollbarSize: 10, horizontalScrollbarSize: 10 },
      guides: { indentation: true, bracketPairs: true },
    });

    this.editor.onDidChangeCursorSelection(() => {
      this.updateStatusBar();
      this.emitEditorState();
    });
  }

  private applyMonacoTheme(): void {
    if (!this.monaco) return;
    const styles = getComputedStyle(document.documentElement);
    const attrDark = document.documentElement.getAttribute('data-theme') === 'dark';
    const bg = cssColorToHex(
      styles.getPropertyValue('--bg-secondary'),
      attrDark ? '#1e1f33' : '#ffffff',
    );
    const isDark = isDarkHex(bg);
    const bgPrimary = cssColorToHex(
      styles.getPropertyValue('--bg-primary'),
      isDark ? '#161726' : '#f5f7fa',
    );
    const fg = cssColorToHex(
      styles.getPropertyValue('--text-primary'),
      isDark ? '#e8eaf4' : '#1a1a2e',
    );
    const fgMuted = cssColorToHex(
      styles.getPropertyValue('--text-secondary'),
      isDark ? '#98a0be' : '#5a5a7a',
    );
    const accent = cssColorToHex(
      styles.getPropertyValue('--accent'),
      isDark ? '#6c8cff' : '#4f8cff',
    );
    const border = cssColorToHex(
      styles.getPropertyValue('--border'),
      isDark ? '#323555' : '#e2e6ee',
    );

    this.monaco.editor.defineTheme('cibyp-lite', {
      base: isDark ? 'vs-dark' : 'vs',
      inherit: true,
      rules: [
        { token: '', foreground: fg.slice(1), background: bg.slice(1) },
        { token: 'comment', foreground: isDark ? '7b86a8' : '8492a6', fontStyle: 'italic' },
        { token: 'keyword', foreground: accent.slice(1), fontStyle: 'bold' },
        { token: 'string', foreground: isDark ? '89d99c' : '237d4b' },
        { token: 'number', foreground: isDark ? 'f7be6d' : 'b35c00' },
        { token: 'type', foreground: isDark ? '7fd4f5' : '0e7490' },
        { token: 'function', foreground: isDark ? 'a9b8ff' : '3758c9' },
        { token: 'variable', foreground: fg.slice(1) },
        { token: 'delimiter', foreground: fgMuted.slice(1) },
      ],
      colors: {
        'editor.background': bg,
        'editor.foreground': fg,
        'editorGutter.background': bg,
        'editorLineNumber.foreground': withAlphaHex(fgMuted, 0.72),
        'editorLineNumber.activeForeground': accent,
        'editorCursor.foreground': accent,
        'editor.selectionBackground': withAlphaHex(accent, isDark ? 0.28 : 0.2),
        'editor.inactiveSelectionBackground': withAlphaHex(accent, isDark ? 0.14 : 0.11),
        'editor.lineHighlightBackground': isDark ? '#ffffff08' : '#00000006',
        'editor.lineHighlightBorder': '#00000000',
        'editorIndentGuide.background1': withAlphaHex(fgMuted, 0.16),
        'editorIndentGuide.activeBackground1': withAlphaHex(accent, 0.42),
        'editorWidget.background': bgPrimary,
        'editorWidget.border': border,
        'editorSuggestWidget.background': bgPrimary,
        'editorSuggestWidget.border': border,
        'editorSuggestWidget.selectedBackground': withAlphaHex(accent, 0.18),
        'editorHoverWidget.background': bgPrimary,
        'editorHoverWidget.border': border,
        'minimap.background': bg,
        'scrollbarSlider.background': withAlphaHex(fgMuted, 0.2),
        'scrollbarSlider.hoverBackground': withAlphaHex(fgMuted, 0.34),
        'scrollbarSlider.activeBackground': withAlphaHex(accent, 0.48),
        'editorOverviewRuler.border': '#00000000',
        focusBorder: withAlphaHex(accent, 0.5),
      },
    });
    this.monaco.editor.setTheme('cibyp-lite');
  }

  async openFile(filePath: string, reveal?: { line: number; col?: number }): Promise<void> {
    const existing = this.tabs.find((t) => t.path === filePath);
    if (existing) {
      this.selectTab(existing.path, reveal);
      return;
    }

    const name = splitName(filePath);
    const ext = extOf(name);
    if (BINARY_EXTS.has(ext)) {
      let imageUrl = '';
      const isImage = IMAGE_EXTS.has(ext);
      if (isImage && this.api.readFileBase64) {
        try {
          const b64 = await this.api.readFileBase64(filePath);
          if (b64?.ok && b64.data) {
            imageUrl = `data:${b64.mimeType || 'image/' + ext};base64,${b64.data}`;
          }
        } catch {
          /* ignore */
        }
      }
      const tab: OpenTab = {
        path: filePath,
        name,
        language: 'binary',
        encoding: 'BINARY',
        eol: '-',
        dirty: false,
        binary: true,
        isImage,
        imageUrl,
        savedContent: '',
        model: null,
      };
      this.tabs.push(tab);
      this.selectTab(tab.path);
      return;
    }

    const res = await this.api.readFile(filePath);
    if (!res?.ok) {
      this.notify(t('core.liteeditor.97102a1a', { p0: String(res?.error || name) }), 'error');
      return;
    }

    await this.ensureMonaco();
    const content = String(res.content ?? '');
    const language = inferLanguage(name);
    const model = this.monaco.editor.createModel(content, language);
    const tab: OpenTab = {
      path: filePath,
      name,
      language,
      encoding: (res.encoding || 'utf-8').toUpperCase(),
      eol: (res.eol || 'lf').toUpperCase(),
      dirty: false,
      binary: false,
      isImage: false,
      savedContent: content,
      model,
    };
    model.onDidChangeContent(() => {
      const nextDirty = model.getValue() !== tab.savedContent;
      if (tab.dirty !== nextDirty) {
        tab.dirty = nextDirty;
        this.renderTabs();
        this.emitEditorState();
      }
    });
    this.tabs.push(tab);
    this.selectTab(tab.path, reveal);
  }

  private selectTab(filePath: string, reveal?: { line: number; col?: number }): void {
    const prev = this.tabs.find((t) => t.path === this.activeTabPath);
    if (prev && !prev.binary && this.editor) {
      prev.viewState = this.editor.saveViewState();
    }
    this.activeTabPath = filePath;
    const tab = this.tabs.find((t) => t.path === filePath);
    this.renderTabs();
    this.renderBreadcrumbs();
    this.renderTree();
    this.syncStageVisibility();

    if (tab && !tab.binary && this.editor && tab.model) {
      this.editor.setModel(tab.model);
      if (tab.viewState && !reveal) {
        this.editor.restoreViewState(tab.viewState);
      }
      if (reveal) {
        const line = Math.max(1, reveal.line);
        const col = Math.max(1, reveal.col || 1);
        this.editor.revealLineInCenter(line);
        this.editor.setPosition({ lineNumber: line, column: col });
      }
      this.editor.layout();
      this.editor.focus();
    } else if (tab && tab.binary) {
      this.renderBinaryPreview(tab);
    }
    this.updateStatusBar();
    this.emitEditorState();
  }

  private renderBinaryPreview(tab: OpenTab): void {
    const box = this.q('[data-role="binary-preview"]');
    if (!box) return;
    if (tab.isImage && tab.imageUrl) {
      box.innerHTML = `
        <img src="${escapeHtml(tab.imageUrl)}" alt="${escapeHtml(tab.name)}" />
        <div><strong>${escapeHtml(tab.name)}</strong></div>
      `;
    } else {
      box.innerHTML = `
        <i class="fa-solid fa-file-shield" style="font-size:32px;color:var(--accent)"></i>
        <div><strong>${escapeHtml(tab.name)}</strong></div>
        <div style="font-size:12px">${t('core.liteeditor.9b51c4c7')}</div>
      `;
    }
  }

  private closeTab(filePath: string, force = false): void {
    const idx = this.tabs.findIndex((t) => t.path === filePath);
    if (idx < 0) return;
    const tab = this.tabs[idx];
    if (!tab) return;
    if (
      tab.dirty &&
      !force &&
      !window.confirm(t('core.liteeditor.ced1491b', { p0: String(tab.name) }))
    ) {
      return;
    }
    try {
      tab.model?.dispose();
    } catch {
      /* ignore */
    }
    this.tabs.splice(idx, 1);
    if (this.activeTabPath === filePath) {
      const next = this.tabs[idx] || this.tabs[idx - 1];
      this.activeTabPath = next ? next.path : '';
      if (next) {
        this.selectTab(next.path);
        return;
      }
    }
    this.renderTabs();
    this.renderBreadcrumbs();
    this.syncStageVisibility();
    this.updateStatusBar();
    this.emitEditorState();
  }

  private closeAllTabs(): void {
    for (const tab of this.tabs) {
      try {
        tab.model?.dispose();
      } catch {
        /* ignore */
      }
    }
    this.tabs = [];
    this.activeTabPath = '';
  }

  private renderTabs(): void {
    const host = this.q('[data-role="tabs"]');
    if (!host) return;
    host.replaceChildren();
    for (const tab of this.tabs) {
      const el = document.createElement('div');
      el.className = 'lite-tab' + (tab.path === this.activeTabPath ? ' active' : '');
      el.setAttribute('role', 'tab');
      el.setAttribute('aria-selected', String(tab.path === this.activeTabPath));
      el.title = tab.path;
      const ic = iconForFile(tab.name);
      el.innerHTML = `
        <i class="${ic.icon} ${ic.cls}" style="font-size:11.5px;flex-shrink:0"></i>
        <span class="lite-tab-name">${escapeHtml(tab.name)}</span>
        ${tab.dirty ? t('core.liteeditor.e5bca930') : ''}
        <button class="lite-tab-close" title="${t('core.liteeditor.118f00fb')}" aria-label="${t('ui.common.close')} ${escapeHtml(tab.name)}"><i class="fa-solid fa-xmark"></i></button>
      `;
      el.addEventListener('click', (e) => {
        if ((e.target as HTMLElement).closest('.lite-tab-close')) {
          e.stopPropagation();
          this.closeTab(tab.path);
          return;
        }
        this.selectTab(tab.path);
      });
      el.addEventListener('auxclick', (e) => {
        if (e.button === 1) {
          e.preventDefault();
          this.closeTab(tab.path);
        }
      });
      host.append(el);
    }
    const saveBtn = this.q<HTMLButtonElement>('[data-lite-act="save"]');
    const activeTab = this.tabs.find((t) => t.path === this.activeTabPath);
    if (saveBtn) {
      saveBtn.classList.toggle('active', !!activeTab?.dirty);
    }
  }

  private renderBreadcrumbs(): void {
    const bar = this.q('[data-role="breadcrumbs"]');
    const pathEl = this.q('[data-role="breadcrumb-path"]');
    if (!bar || !pathEl) return;
    const tab = this.tabs.find((t) => t.path === this.activeTabPath);
    if (!tab) {
      bar.classList.add('hidden');
      return;
    }
    bar.classList.remove('hidden');
    const rel = relativeToWorkspace(tab.path, this.workspacePath);
    const parts = rel.split('/').filter(Boolean);
    pathEl.innerHTML = parts
      .map((part, idx) =>
        idx === parts.length - 1
          ? `<span class="lite-breadcrumb-file">${escapeHtml(part)}</span>`
          : `<span>${escapeHtml(part)}</span><i class="fa-solid fa-chevron-right lite-breadcrumb-sep"></i>`,
      )
      .join('');
  }

  private syncStageVisibility(): void {
    const tab = this.tabs.find((t) => t.path === this.activeTabPath);
    this.q('[data-role="welcome"]')?.classList.toggle('hidden', !!tab);
    this.q('[data-role="binary-preview"]')?.classList.toggle('hidden', !tab || !tab.binary);
    this.q('[data-role="monaco-host"]')?.classList.toggle('hidden', !tab || tab.binary);
  }

  async saveActiveFile(): Promise<boolean> {
    const tab = this.tabs.find((t) => t.path === this.activeTabPath);
    if (!tab || tab.binary || !tab.model) return false;
    const content = tab.model.getValue();
    const res = await this.api.writeFile(tab.path, content, {
      encoding: tab.encoding.toLowerCase(),
      eol: tab.eol.toLowerCase(),
    });
    if (!res?.ok) {
      this.notify(t('core.liteeditor.1a1cb2ff', { p0: String(res?.error || tab.name) }), 'error');
      return false;
    }
    tab.savedContent = content;
    tab.dirty = false;
    this.renderTabs();
    this.setStatusMessage(t('core.liteeditor.b92f90b2', { p0: String(tab.name) }));
    this.emitEditorState();
    return true;
  }

  async reloadActiveFile(): Promise<void> {
    const tab = this.tabs.find((t) => t.path === this.activeTabPath);
    if (!tab || tab.binary || !tab.model) return;
    if (tab.dirty && !window.confirm(t('core.liteeditor.5695a41b', { p0: String(tab.name) }))) {
      return;
    }
    const res = await this.api.readFile(tab.path);
    if (!res?.ok) {
      this.notify(t('core.liteeditor.c0e1ddfe', { p0: String(res?.error || tab.name) }), 'error');
      return;
    }
    const content = String(res.content ?? '');
    tab.savedContent = content;
    tab.dirty = false;
    tab.model.setValue(content);
    this.renderTabs();
    this.setStatusMessage(t('core.liteeditor.7d741869'));
    this.emitEditorState();
  }

  async refreshOpenTabsFromDisk(): Promise<void> {
    if (!this.active) return;
    for (const tab of this.tabs) {
      if (tab.binary || tab.dirty || !tab.model) continue;
      try {
        const res = await this.api.readFile(tab.path);
        if (res?.ok && typeof res.content === 'string' && res.content !== tab.savedContent) {
          tab.savedContent = res.content;
          tab.model.setValue(res.content);
        }
      } catch {
        /* ignore */
      }
    }
    await this.refreshTree();
  }

  private triggerFind(): void {
    if (!this.editor) return;
    this.editor.focus();
    this.editor.getAction('actions.find')?.run();
  }

  private toggleWordWrap(): void {
    this.wordWrap = !this.wordWrap;
    try {
      localStorage.setItem('cibyp.lite.wordWrap', String(this.wordWrap));
    } catch {
      /* ignore */
    }
    this.q('[data-lite-act="wrap"]')?.classList.toggle('active', this.wordWrap);
    this.editor?.updateOptions({ wordWrap: this.wordWrap ? 'on' : 'off' });
  }

  private toggleMinimap(): void {
    this.minimap = !this.minimap;
    try {
      localStorage.setItem('cibyp.lite.minimap', String(this.minimap));
    } catch {
      /* ignore */
    }
    this.q('[data-lite-act="minimap"]')?.classList.toggle('active', this.minimap);
    this.editor?.updateOptions({ minimap: { enabled: this.minimap } });
  }

  private async openQuickOpen(): Promise<void> {
    if (!this.workspacePath) {
      this.notify(t('ui.status.openWorkspaceFirst'), 'info');
      return;
    }
    const box = this.q('[data-role="quickopen"]');
    const inp = this.q<HTMLInputElement>('[data-role="quickopen-input"]');
    if (!box || !inp) return;
    this.quickOpenVisible = true;
    this.quickOpenSelectedIdx = 0;
    box.classList.remove('hidden');
    inp.value = '';
    inp.focus();

    if (!this.quickOpenFiles.length) {
      const list = this.q('[data-role="quickopen-list"]');
      if (list) list.innerHTML = t('core.liteeditor.0e76633e');
      const res = await this.api.localSearch(this.workspacePath, '*', {
        fileOnly: true,
        maxResults: 400,
      });
      this.quickOpenFiles = res?.ok && Array.isArray(res.results) ? res.results : [];
    }
    this.renderQuickOpenList();
  }

  private closeQuickOpen(): void {
    this.quickOpenVisible = false;
    this.q('[data-role="quickopen"]')?.classList.add('hidden');
  }

  private renderQuickOpenList(): void {
    const list = this.q('[data-role="quickopen-list"]');
    const inp = this.q<HTMLInputElement>('[data-role="quickopen-input"]');
    if (!list || !inp) return;
    const query = inp.value.trim().toLowerCase();
    const matches = this.quickOpenFiles
      .map((full) => {
        const rel = relativeToWorkspace(full, this.workspacePath);
        const name = splitName(full);
        return { full, rel, name };
      })
      .filter((item) => !query || item.rel.toLowerCase().includes(query))
      .slice(0, 40);

    if (!matches.length) {
      list.innerHTML = t('core.liteeditor.6440bdd3');
      return;
    }
    if (this.quickOpenSelectedIdx >= matches.length) this.quickOpenSelectedIdx = 0;

    list.replaceChildren();
    matches.forEach((item, idx) => {
      const btn = document.createElement('button');
      btn.className =
        'lite-quickopen-item' + (idx === this.quickOpenSelectedIdx ? ' selected' : '');
      btn.dataset.filePath = item.full;
      const ic = iconForFile(item.name);
      const dirLabel = item.rel.includes('/') ? item.rel.slice(0, item.rel.lastIndexOf('/')) : '';
      btn.innerHTML = `
        <i class="${ic.icon} ${ic.cls}" style="font-size:12px"></i>
        <span class="lite-quickopen-item-name">${escapeHtml(item.name)}</span>
        <span class="lite-quickopen-item-dir">${escapeHtml(dirLabel)}</span>
      `;
      btn.addEventListener('click', () => {
        this.closeQuickOpen();
        void this.openFile(item.full);
      });
      list.append(btn);
    });
  }

  private async runWorkspaceSearch(): Promise<void> {
    const inp = this.q<HTMLInputElement>('[data-role="search-input"]');
    const summary = this.q('[data-role="search-summary"]');
    const host = this.q('[data-role="search-results"]');
    if (!inp || !summary || !host) return;
    const query = inp.value.trim();
    if (!query || !this.workspacePath) return;
    summary.textContent = t('core.liteeditor.8a88cdc4');
    host.innerHTML = '';

    const res = await this.api.searchInFiles([this.workspacePath], query, {
      ignoreCase: true,
      maxResults: 120,
    });
    if (!res?.ok) {
      summary.textContent = res?.error || t('core.liteeditor.b9786d51');
      return;
    }
    const groups = res.matches || [];
    summary.textContent =
      res.message || t('core.liteeditor.bf4ef4ea', { p0: String(res.totalMatches || 0) });
    if (!groups.length) {
      host.innerHTML = t('core.liteeditor.eabfc099');
      return;
    }
    const frag = document.createDocumentFragment();
    for (const group of groups) {
      const box = document.createElement('div');
      box.className = 'lite-search-file-group';
      const rel = relativeToWorkspace(group.file, this.workspacePath);
      const ic = iconForFile(group.file);
      const header = document.createElement('div');
      header.className = 'lite-search-file-header';
      header.title = group.file;
      header.innerHTML = `<i class="${ic.icon} ${ic.cls}"></i><span>${escapeHtml(rel)}</span>`;
      box.append(header);

      for (const m of group.matches.slice(0, 20)) {
        const hit = document.createElement('button');
        hit.className = 'lite-search-hit';
        hit.innerHTML = `<span class="lite-search-line">${m.line}</span><span class="lite-search-snippet">${escapeHtml(m.text.trim())}</span>`;
        hit.addEventListener('click', () => {
          void this.openFile(group.file, { line: m.line, col: (m.matchStart || 0) + 1 });
        });
        box.append(hit);
      }
      frag.append(box);
    }
    host.replaceChildren(frag);
  }

  private updateStatusBar(): void {
    const tab = this.tabs.find((t) => t.path === this.activeTabPath);
    const cursorEl = this.q('[data-role="status-cursor"]');
    const encEl = this.q('[data-role="status-encoding"]');
    const eolEl = this.q('[data-role="status-eol"]');
    const langEl = this.q('[data-role="status-lang"]');

    if (!tab) {
      if (cursorEl) cursorEl.textContent = '';
      if (encEl) encEl.textContent = '';
      if (eolEl) eolEl.textContent = '';
      if (langEl) langEl.textContent = '';
      return;
    }
    if (encEl) encEl.textContent = tab.encoding;
    if (eolEl) eolEl.textContent = tab.eol;
    if (langEl) langEl.textContent = tab.language;
    if (cursorEl) {
      if (!tab.binary && this.editor) {
        const pos = this.editor.getPosition();
        const sel = this.editor.getSelection();
        const selChars = sel && !sel.isEmpty() ? tab.model?.getValueInRange(sel)?.length || 0 : 0;
        cursorEl.textContent = pos
          ? t('core.liteeditor.a3222de0', {
              p0: String(pos.lineNumber),
              p1: String(pos.column),
              p2: selChars ? t('core.liteeditor.selectedChars', { count: selChars }) : '',
            })
          : '';
      } else {
        cursorEl.textContent = '';
      }
    }
  }

  private renderUpgradeState(): void {
    const progWrap = this.q('[data-role="status-progress"]');
    const progFill = this.q<HTMLElement>('[data-role="status-progress-fill"]');
    const progText = this.q('[data-role="status-progress-text"]');
    const statusBtn = this.q<HTMLButtonElement>('[data-role="status-upgrade-btn"]');
    const welcomeBtn = this.q<HTMLButtonElement>('[data-role="welcome-upgrade-btn"]');
    const welcomeDesc = this.q('[data-role="welcome-upgrade-desc"]');

    if (this.codeossDownloading) {
      progWrap?.classList.remove('hidden');
      if (progFill) progFill.style.width = `${this.codeossPercent}%`;
      if (progText) progText.textContent = `${this.codeossPercent}%`;
      if (statusBtn) {
        statusBtn.classList.remove('ready');
        statusBtn.innerHTML = t('core.liteeditor.c9a7385e');
      }
      if (welcomeBtn) {
        welcomeBtn.innerHTML = `<i class="fa-solid fa-spinner fa-spin"></i> ${escapeHtml(this.codeossDetail || t('v3.ui.327d59b5'))} ${this.codeossPercent}%`;
      }
      return;
    }

    progWrap?.classList.add('hidden');
    if (this.codeossInstalled) {
      if (statusBtn) {
        statusBtn.classList.add('ready');
        statusBtn.innerHTML = t('core.liteeditor.19c7be88');
      }
      if (welcomeBtn) {
        welcomeBtn.innerHTML = t('core.liteeditor.c943e957');
      }
      if (welcomeDesc) {
        welcomeDesc.textContent = t('core.liteeditor.4200edd0');
      }
    } else {
      if (statusBtn) {
        statusBtn.classList.remove('ready');
        statusBtn.innerHTML = t('core.liteeditor.91fd1c31');
      }
      if (welcomeBtn) {
        welcomeBtn.innerHTML = t('core.liteeditor.c77fdaa9');
      }
    }
  }

  private async handleUpgradeClick(): Promise<void> {
    if (this.codeossInstalled) {
      this.opts.onUpgradeCodeOSS?.();
      return;
    }
    if (this.codeossDownloading) {
      await this.api.componentsCancel?.('codeoss');
      this.codeossDownloading = false;
      this.renderUpgradeState();
      return;
    }
    if (!this.api.componentsDownload) {
      this.notify(t('core.liteeditor.3f9eba3d'), 'info');
      return;
    }
    this.codeossDownloading = true;
    this.codeossPercent = 1;
    this.codeossDetail = t('core.liteeditor.434cd372');
    this.renderUpgradeState();
    const res = await this.api.componentsDownload('codeoss');
    if (!res?.ok && res?.error && res.error !== t('panel.quantEvent.qeCancelled')) {
      this.codeossDownloading = false;
      this.renderUpgradeState();
      this.notify(t('core.liteeditor.b2ad8e6d', { p0: String(res.error) }), 'error');
    }
  }

  getEditorState(): LiteEditorState {
    const tab = this.tabs.find((t) => t.path === this.activeTabPath);
    if (!tab) return {};
    let selection: { start: number; end: number; selected: boolean } | undefined;
    if (!tab.binary && this.editor) {
      const sel = this.editor.getSelection();
      if (sel) {
        selection = {
          start: sel.startLineNumber,
          end: sel.endLineNumber,
          selected: !sel.isEmpty(),
        };
      }
    }
    return { path: tab.path, dirty: tab.dirty, selection };
  }

  getEditorContext(): LiteEditorContext {
    const tab = this.tabs.find((t) => t.path === this.activeTabPath);
    const workspace = this.workspacePath
      ? [{ path: this.workspacePath, location: this.location }]
      : [];
    if (!tab || tab.binary || !tab.model) {
      return { workspace };
    }
    const sel = this.editor?.getSelection();
    const selectedText = sel && !sel.isEmpty() ? tab.model.getValueInRange(sel) : '';
    const fullText = tab.model.getValue();
    // Attach selected text if non-empty, otherwise up to 24 KB of active file
    const content = selectedText || fullText.slice(0, 24000);
    return {
      ...this.getEditorState(),
      language: tab.language,
      content,
      workspace,
    };
  }
}
