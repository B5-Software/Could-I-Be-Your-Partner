/* SPDX-License-Identifier: GPL-3.0-or-later; Copyright (c) 2026 B5-Software */
'use strict';
const { t: _t } = require('../../shared/i18n.cjs');

const { dataPath } = require('../core/data-path') as {
  dataPath: (directory: string, id: unknown, suffix?: string) => string;
};

interface IpcMainLike {
  handle(channel: string, listener: (...args: any[]) => any): unknown;
}

interface ErrorLike {
  message: string;
  code?: string;
  stack?: string;
}

interface DialogResult {
  canceled: boolean;
  filePaths: string[];
}

interface DialogLike {
  showOpenDialog(win: unknown, options: Record<string, any>): Promise<DialogResult>;
}

interface AppLike {
  getPath(name: string): string;
}

interface VmPathTarget {
  ok: boolean;
  vm: string;
  error?: string;
  [key: string]: any;
}

interface VmFsLike {
  resolveVmPath(path: unknown): VmPathTarget;
  toHost(path: string): string | null | undefined;
  exists(path: unknown): Promise<boolean>;
  makeDirectory(path: unknown): Promise<{ ok?: boolean; error?: string } | undefined>;
  mountRoot(): string;
  mappingRoots(): Array<[string, string]>;
  mapVmTarget(path: unknown): VmPathTarget;
  listDirectory(dir: string): Promise<{ ok: boolean; error?: string; entries: any[] }>;
  [key: string]: any;
}

interface VmFsModule {
  VmFs: new (options: { vmService: unknown }) => VmFsLike;
}

interface WorkspaceLifecycleLike {
  [key: string]: any;
}

interface WorkspaceLifecycleModule {
  WorkspaceLifecycle: new (options: Record<string, any>) => WorkspaceLifecycleLike;
}

interface FileTreeNode {
  name: string;
  path: string;
  vmPath?: string;
  type: string;
  children?: FileTreeNode[];
}

interface DirentLike {
  name: string;
  isDirectory(): boolean;
}

interface RegisterWorkspacesIpcOptions {
  ipcMain: IpcMainLike;
  dialog: DialogLike;
  getMainWindow: () => unknown;
  path: typeof import('node:path');
  app: AppLike;
  fs: typeof import('node:fs');
  getSettings: () => Record<string, any>;
  vmService: Record<string, any>;
  workspacesBaseDir: string;
  getWorkspacesBaseDir?: (() => string) | null;
  scheduleSettingsPersist: () => unknown;
  shell?: unknown;
  persistSettings: () => unknown;
  flushPendingHistorySaves: () => unknown;
  _historyIndexFile: (kind: string, histDir: string) => string;
  _getHistoryIndex: (
    histDir: string,
    indexFile: string,
    meta: (id: string, data: Record<string, any>, filePath: string) => any,
  ) => Record<string, any>;
  _rehydrateHistoryImages: (transcript: any, file: string) => any;
  saveJSON: (file: string, data: unknown, pretty?: boolean) => unknown;
  _externalizeHistoryImages: (data: any) => any;
  queueHistorySave: (key: string, file: string, data: unknown, options: unknown) => unknown;
  _putHistoryIndexEntry: (indexFile: string, id: unknown, meta: any) => unknown;
  _removeHistoryIndexEntry: (indexFile: string, id: unknown) => unknown;
  _deleteHistoryImages: (id: unknown) => unknown;
  hasDesktop?: () => unknown;
  openDirectory?: (directory: string) => unknown;
  activeWorkspaces?: () => string[];
  busyWorkspaces?: () => string[];
  lifecycleFile?: string | null;
  historyDirectories?: string[] | null;
}

function registerWorkspacesIpc({
  ipcMain,
  dialog,
  getMainWindow,
  path,
  app,
  fs,
  getSettings,
  vmService,
  workspacesBaseDir,
  getWorkspacesBaseDir,
  scheduleSettingsPersist,
  shell,
  persistSettings,
  flushPendingHistorySaves,
  _historyIndexFile,
  _getHistoryIndex,
  _rehydrateHistoryImages,
  saveJSON,
  _externalizeHistoryImages,
  queueHistorySave,
  _putHistoryIndexEntry,
  _removeHistoryIndexEntry,
  _deleteHistoryImages,
  hasDesktop = () => require('../core/graphical-environment').hasGraphicalEnvironment(),
  openDirectory = (directory: string) =>
    require('../services/open-directory').openDirectory(directory),
  activeWorkspaces = () => [],
  busyWorkspaces = () => [],
  lifecycleFile,
  historyDirectories,
}: RegisterWorkspacesIpcOptions) {
  const currentWorkspacesBaseDir = () =>
    path.resolve(
      typeof getWorkspacesBaseDir === 'function' ? getWorkspacesBaseDir() : workspacesBaseDir,
    );
  const { WorkspaceLifecycle } =
    require('../services/workspace-lifecycle') as WorkspaceLifecycleModule;
  const workspaceLifecycle = new WorkspaceLifecycle({
    root: currentWorkspacesBaseDir(),
    file:
      lifecycleFile || (app ? path.join(app.getPath('userData'), 'data', 'workspaces.json') : null),
    vmService,
    activePaths: activeWorkspaces,
    busyPaths: busyWorkspaces,
  });
  const startupCleanup = (async () => {
    const data = app ? path.join(app.getPath('userData'), 'data') : null;
    if (historyDirectories || data)
      await workspaceLifecycle.adoptLegacy(
        historyDirectories ||
          ['history', 'babe-history', 'code-history'].map((name) => path.join(data!, name)),
      );
    await workspaceLifecycle.cleanup();
  })().catch((error: ErrorLike) => console.warn('[workspaces] cleanup:', error.message));
  let vmCleaned = false;
  for (const [channel, action] of [
    ['workspace:inspect', 'inspect'],
    ['workspace:rename', 'rename'],
    ['workspace:retain', 'retain'],
  ]) {
    ipcMain.handle(channel, async (_, ...args) => {
      try {
        const result = await workspaceLifecycle[action](...args);
        if (
          (result?.method === 'initial-rename' || result?.method === 'direct-rename') &&
          result.path &&
          result.path !== args[0]
        ) {
          let changed = false;
          if (getSettings().workspace?.lastWorkspace === args[0]) {
            getSettings().workspace.lastWorkspace = result.path;
            changed = true;
          }
          if (getSettings().codeMode?.lastWorkspace === args[0]) {
            getSettings().codeMode.lastWorkspace = result.path;
            changed = true;
          }
          if (changed) scheduleSettingsPersist();
        }
        return result;
      } catch (error) {
        return { ok: false, error: (error as ErrorLike).message };
      }
    });
  }
  ipcMain.handle('workspace:resolve', async (_, directory, options: Record<string, any> = {}) => {
    try {
      await startupCleanup;
      let created = false;
      const inVm = require('../vm/tool-location').isVmOperation(() => vmService);
      if (!directory) {
        const id = require('node:crypto').randomBytes(8).toString('hex');
        if (inVm) {
          const mount = vmService.runtime?.vm?.workspaceMount || '/workspace';
          directory = mount.replace(/\/+$/, '') + '/' + id;
          options = { local: false, allowLazy: true };
        } else {
          directory = path.join(currentWorkspacesBaseDir(), id);
          options = { local: true, allowLazy: true };
        }
        created = true;
      } else if (
        options.allowLazy === undefined &&
        (workspaceLifecycle.record(directory) || workspaceLifecycle.isOwnedHostPath(directory))
      ) {
        options = { ...options, allowLazy: true };
      }
      const target = await require('../services/workspace-target').resolveWorkspaceTarget(
        vmService,
        directory,
        options,
      );
      if (target.location === 'vm' && !created && !options.allowLazy) {
        await vmService.prepareTerminalDirectory(target.hostPath || target.path);
      }
      if (created)
        workspaceLifecycle.register(target.path, target.location, target.hostPath, {
          materialized: false,
        });
      return { ok: true, ...target, materialized: !created };
    } catch (error) {
      return { ok: false, error: (error as ErrorLike).message };
    }
  });

  // Host directory navigation is an explicit frontend picker, never an Agent file tool.
  ipcMain.handle('workspace:listLocalDirectories', async (_, directory) => {
    try {
      const selected = path.resolve(directory || app.getPath('documents'));
      const entries = await fs.promises.readdir(selected, { withFileTypes: true });
      return {
        ok: true,
        path: selected,
        parent: path.dirname(selected),
        home: require('node:os').homedir(),
        directories: entries
          .filter((entry) => entry.isDirectory())
          .map((entry) => ({
            name: entry.name,
            path: path.join(selected, entry.name),
          }))
          .sort((a, b) => a.name.localeCompare(b.name)),
        roots:
          process.platform === 'win32'
            ? 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'
                .split('')
                .map((letter) => letter + ':\\')
                .filter((root) => fs.existsSync(root))
            : ['/'],
      };
    } catch (error) {
      return { ok: false, error: (error as ErrorLike).message };
    }
  });

  ipcMain.handle('workspace:sync', async (_, directory, hostPath) => {
    try {
      if (!require('../vm/tool-location').isVmOperation(() => vmService))
        return { ok: true, skipped: 'host' };
      const io = new (require('../vm/vm-fs') as VmFsModule).VmFs({ vmService });
      const target = io.resolveVmPath(directory);
      if (!target.ok) return target;
      const hostRoot = hostPath || io.toHost(target.vm);
      if (!hostRoot) return { ok: false, error: 'Workspace has no local mirror' };
      if (vmService.externalPair(target.vm)) {
        return await vmService.pullExternalDir(target.vm, {
          force: true,
        });
      }
      if (
        vmService.runtime.workspaceMode === 'shared' &&
        require('../vm/vm-paths').isUnder(vmService.workspaceRoot, hostRoot)
      ) {
        return await vmService.syncWorkspace({ direction: 'pull', reason: 'code-turn' });
      }
      // A per-directory pull also supports an explicit export in isolated mode.
      const mapping = io
        .mappingRoots()
        .sort((a, b) => b[1].length - a[1].length)
        .find(
          ([host, vm]) =>
            require('../vm/vm-paths').isUnder(host, hostRoot) &&
            (target.vm === vm || target.vm.startsWith(vm + '/')),
        );
      const sync = mapping
        ? vmService.workspacePair(...mapping)
        : vmService.workspacePair(hostRoot, target.vm);
      return await sync.sync({ direction: 'pull', reason: 'workspace-export' });
    } catch (error) {
      return { ok: false, error: (error as ErrorLike).message };
    }
  });

  // ---- IPC: Workspace (Agent Working Directory) ----
  ipcMain.handle('firmware:export', async () => {
    try {
      const result = await dialog.showOpenDialog(getMainWindow(), {
        title: _t('main.ipc.ws.selectExportDir'),
        properties: ['openDirectory', 'createDirectory'],
      });
      if (result.canceled || !result.filePaths.length)
        return { ok: false, error: _t('main.ipc.ws.cancelled') };
      const { FirmwareService } = require('../services/firmware');
      const archive = await new FirmwareService().request('sources');
      const filename = archive.name.replace(/\.zip$/, '-' + Date.now() + '.zip');
      const destination = path.join(result.filePaths[0], filename);
      fs.writeFileSync(destination, Buffer.from(archive.base64, 'base64'), { flag: 'wx' });
      return { ok: true, path: destination };
    } catch (e) {
      return { ok: false, error: (e as ErrorLike).message };
    }
  });

  // ---- IPC: Workspace (Agent Working Directory) ----
  ipcMain.handle('workspace:create', async (_, options: Record<string, any> = {}) => {
    await startupCleanup;
    const inVm = require('../vm/tool-location').isVmOperation(() => vmService);
    if (inVm) {
      try {
        if (!vmService.instance || vmService.instance.state !== 'ready') await vmService.start();
        if (!vmCleaned) {
          vmCleaned = true;
          await workspaceLifecycle.cleanup();
        }
        const { VmFs } = require('../vm/vm-fs') as VmFsModule;
        const io = new VmFs({ vmService });
        const last = getSettings().workspace?.lastWorkspace;
        if (options.reuse === true && last && (await io.exists(last)))
          return { ok: true, path: last, reused: true, location: 'vm' };
        const name = Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6);
        const directory = io.mountRoot() + '/' + name;
        // 惰性创建：仅分配并登记路径，实际读写/执行命令/打开目录时再物化实体目录
        workspaceLifecycle.register(directory, 'vm', null, { materialized: false });
        getSettings().workspace = { ...getSettings().workspace, lastWorkspace: directory };
        scheduleSettingsPersist();
        return {
          ok: true,
          path: directory,
          createdInVm: true,
          location: 'vm',
          materialized: false,
        };
      } catch (error) {
        return { ok: false, location: 'vm', error: (error as ErrorLike).message };
      }
    }
    const vmWorkspaceExists = async (hostPath: string) => {
      // VM 模式：宿主机存在不代表 VM 里有（Agent 实际工作在 VM 内）
      try {
        const { VmFs } = require('../vm/vm-fs') as VmFsModule;
        return await new VmFs({ vmService }).exists(hostPath);
      } catch {
        return false;
      }
    };
    try {
      // 复用最近一次工作区，避免每次启动都新建目录（历史上已堆积大量空目录）
      // 注意：VM 模式下必须确认"VM 内也有该目录"，否则会一直复用一个 VM 里并不存在的旧目录
      // 复用仅在调用方显式要求时发生（历史遗留的"堆空目录"担忧由调用方决定；
      // 渲染层新会话传 fresh:true，恢复会话则由历史自带 workspacePath，不再调用本接口）
      if (options && options.reuse === true) {
        const last = getSettings().workspace?.lastWorkspace;
        if (last && fs.existsSync(last) && (!inVm || (await vmWorkspaceExists(last))))
          return { ok: true, path: last, reused: true };
        let latest = '';
        let latestMtime = -1;
        try {
          const baseDir = currentWorkspacesBaseDir();
          for (const entry of fs.readdirSync(baseDir, {
            withFileTypes: true,
          })) {
            if (!entry.isDirectory()) continue;
            if (entry.name.startsWith('.')) continue; // 跳过 .cibyp-conflicts 等非会话目录
            try {
              const m = fs.statSync(path.join(baseDir, entry.name)).mtimeMs;
              if (m > latestMtime) {
                latestMtime = m;
                latest = path.join(baseDir, entry.name);
              }
            } catch {
              /* ignore */
            }
          }
        } catch {
          /* ignore */
        }
        if (latest) {
          getSettings().workspace = {
            ...(getSettings().workspace || {}),
            lastWorkspace: latest,
          };
          scheduleSettingsPersist();
          return { ok: true, path: latest, reused: true };
        }
      }
    } catch {
      /* fall through to create */
    }
    const ts = Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6);
    const dir = path.join(currentWorkspacesBaseDir(), ts);
    // 惰性创建：默认不落盘建空目录，仅在写入文件、启动 Shell/终端或显式打开工作目录时物化
    workspaceLifecycle.register(dir, 'host', null, { materialized: false });
    getSettings().workspace = {
      ...(getSettings().workspace || {}),
      lastWorkspace: dir,
    };
    scheduleSettingsPersist();
    return { ok: true, path: dir, createdInVm: inVm, materialized: false };
  });

  ipcMain.handle('workspace:getBase', () =>
    require('../vm/tool-location').isVmOperation(() => vmService)
      ? vmService.runtime.vm.workspaceMount || '/workspace'
      : currentWorkspacesBaseDir(),
  );

  async function openWorkspaceDirectory(_: unknown, directory?: string | null) {
    try {
      if (!(await hasDesktop()))
        return { ok: false, code: 'NO_DESKTOP', error: 'No usable graphical desktop is available' };
      const baseDir = currentWorkspacesBaseDir();
      let local = directory || baseDir;
      const record = workspaceLifecycle.record(local);
      if (record && record.location === 'vm') local = record.displayPath || record.actual;
      if (require('../vm/tool-location').isVmOperation(() => vmService)) {
        const io = new (require('../vm/vm-fs') as VmFsModule).VmFs({ vmService });
        const target = io.resolveVmPath(local);
        if (!target.ok) return target;
        local = vmService.toHostPath(target.vm);
        if (!local)
          return {
            ok: false,
            error: 'VM workspace has no host mirror. Export it with the VM file manager first.',
          };
        // File manifests omit empty directories. An empty VM workspace still
        // needs its own local mirror before opening the host file manager.
        let exists = await io.exists(target.vm);
        if (!exists && (record || workspaceLifecycle.record(target.vm))) {
          const mk = await io.makeDirectory(target.vm);
          exists = !!mk?.ok;
        }
        if (!exists) return { ok: false, error: 'The VM workspace no longer exists' };
        const external = vmService.externalPair(target.vm);
        const mapping = io
          .mappingRoots()
          .sort((a, b) => b[1].length - a[1].length)
          .find(([, vm]) => target.vm === vm || target.vm.startsWith(vm + '/'));
        if (!external && !mapping)
          return { ok: false, error: 'Workspace has no synchronized host mapping' };
        await fs.promises.mkdir(local, { recursive: true });
        const result = external
          ? await vmService.pullExternalDir(target.vm, { force: true })
          : await vmService
              .workspacePair(...mapping!)
              .sync({ direction: 'pull', reason: 'cwd-export' });
        if (!result.ok) return result;
      }
      if (record?.location === 'host') local = record.displayPath || record.actual;
      if (!fs.existsSync(local)) {
        if (local === baseDir) {
          fs.mkdirSync(local, { recursive: true });
        } else {
          workspaceLifecycle.ensureMaterializedSync(local);
        }
      }
      return await openDirectory(local);
    } catch (error) {
      return { ok: false, error: (error as ErrorLike).message };
    }
  }
  ipcMain.handle('workspace:cwd', openWorkspaceDirectory);
  // A VM process alone does not create a visible window. Export/sync the mapped
  // directory and use the same checked host file-manager path as /cwd.
  ipcMain.handle('workspace:openInExplorer', openWorkspaceDirectory);

  ipcMain.handle('workspace:getFileTree', async (_, dirPath) => {
    try {
      if ((getSettings().runtime || {}).location === 'vm' && !vmService.emergencyHost) {
        const { VmFs } = require('../vm/vm-fs') as VmFsModule;
        const io = new VmFs({ vmService });
        const target = io.resolveVmPath(dirPath);
        if (!target.ok) return target;
        let nodes: FileTreeNode[] = [];
        try {
          nodes = await generateVmFileTree(io, target.vm, 0, 3);
        } catch (treeErr) {
          if (workspaceLifecycle.record(dirPath) || workspaceLifecycle.record(target.vm)) {
            return { ok: true, tree: '', source: 'vm' };
          }
          throw treeErr;
        }
        const render = (items: FileTreeNode[], prefix = ''): string =>
          items
            .map((node, index) => {
              const last = index === items.length - 1;
              return (
                prefix +
                (last ? '└── ' : '├── ') +
                node.name +
                (node.type === 'directory' ? '/\n' : '\n') +
                render(node.children || [], prefix + (last ? '    ' : '│   '))
              );
            })
            .join('');
        return { ok: true, tree: render(nodes), source: 'vm' };
      }
      const tree = await generateFileTree(dirPath, '', 0, 3); // 最多3层
      return { ok: true, tree };
    } catch (e) {
      return { ok: false, error: (e as ErrorLike).message };
    }
  });

  const TREE_SKIP_DIRS = new Set([
    'node_modules',
    '.git',
    '.hg',
    '.svn',
    'dist',
    'build',
    '.next',
    '.cache',
    '__pycache__',
    '.venv',
    'venv',
  ]);

  async function generateFileTree(
    dir: string,
    prefix: string,
    depth: number,
    maxDepth: number,
    budget: { left: number } = { left: 160 },
  ): Promise<string> {
    if (depth >= maxDepth || budget.left <= 0) return '';
    try {
      const entries = (await fs.promises.readdir(dir, { withFileTypes: true })).filter(
        (e) => !(e.isDirectory() && TREE_SKIP_DIRS.has(e.name)),
      );
      let result = '';
      for (let i = 0; i < entries.length; i++) {
        if (budget.left <= 0) {
          result += prefix + '└── …\n';
          break;
        }
        budget.left--;
        const entry = entries[i];
        const isLast = i === entries.length - 1;
        const connector = isLast ? '└── ' : '├── ';
        const newPrefix = prefix + (isLast ? '    ' : '│   ');
        result += prefix + connector + entry.name + (entry.isDirectory() ? '/\n' : '\n');
        if (entry.isDirectory() && depth < maxDepth - 1) {
          result += await generateFileTree(
            path.join(dir, entry.name),
            newPrefix,
            depth + 1,
            maxDepth,
            budget,
          );
        }
      }
      return result;
    } catch {
      return '';
    }
  }

  // Structured file tree for Code mode UI (returns array of {name, path, type, children?})
  function generateFileTreeStructured(
    dir: string,
    depth: number,
    maxDepth: number,
  ): FileTreeNode[] {
    if (depth >= maxDepth) return [];
    const result: FileTreeNode[] = [];
    let entries: DirentLike[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return result;
    }
    // Skip hidden/node_modules/.git folders
    entries = entries.filter(
      (e) => !e.name.startsWith('.') && e.name !== 'node_modules' && e.name !== '.git',
    );
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      const node: FileTreeNode = {
        name: entry.name,
        path: fullPath,
        type: entry.isDirectory() ? 'directory' : 'file',
      };
      if (entry.isDirectory() && depth < maxDepth - 1) {
        node.children = generateFileTreeStructured(fullPath, depth + 1, maxDepth);
      }
      result.push(node);
    }
    return result;
  }

  // VM 模式文件树：直接读虚拟机（Monaco 保存只写 VM，宿主镜像可能是旧的）
  // node.path 返回宿主镜像路径（渲染层后续 fs:* 调用按映射自动作用于 VM）
  async function generateVmFileTree(
    vmFs: VmFsLike,
    vmDir: string,
    depth: number,
    maxDepth: number,
  ): Promise<FileTreeNode[]> {
    const out: FileTreeNode[] = [];
    if (depth >= maxDepth) return out;
    const r = await vmFs.listDirectory(vmDir);
    if (!r.ok) throw new Error(r.error);
    if (!Array.isArray(r.entries)) throw new Error(_t('main.ipc.ws.invalidVmList'));
    const entries = r.entries.filter(
      (e) =>
        e && e.name && !e.name.startsWith('.') && e.name !== 'node_modules' && e.name !== '.git',
    );
    for (const entry of entries) {
      const vmPath = vmDir.replace(/\/+$/, '') + '/' + entry.name;
      const node: FileTreeNode = {
        name: entry.name,
        path: vmFs.toHost(vmPath) || vmPath,
        vmPath,
        type: entry.isDirectory ? 'directory' : 'file',
      };
      if (entry.isDirectory && depth < maxDepth - 1) {
        node.children = await generateVmFileTree(vmFs, vmPath, depth + 1, maxDepth);
      }
      out.push(node);
    }
    return out;
  }

  // ---- IPC: Code Mode (workspace + per-workspace history) ----
  // Code mode history is stored per-workspace to prevent cross-contamination.
  function getCodeHistoryDir(
    workspacePath: string | null | undefined,
    create = false,
  ): string | null {
    if (!workspacePath) return null;
    // Store history inside the workspace itself in a .cibyp-code-history folder
    const histDir = require('../vm/tool-location').isVmOperation(() => vmService)
      ? path.join(
          app.getPath('userData'),
          'data',
          'code-history',
          require('node:crypto').createHash('sha256').update(workspacePath).digest('hex'),
        )
      : path.join(workspacePath, '.cibyp-code-history');
    if (create) {
      try {
        fs.mkdirSync(histDir, { recursive: true });
      } catch {
        /* ignore */
      }
    }
    return histDir;
  }
  ipcMain.handle('code:listHistoryRoots', async () => {
    const known = [
      ...new Set(
        [
          getSettings().codeMode?.lastWorkspace,
          ...activeWorkspaces(),
          ...Object.keys(workspaceLifecycle.records),
        ].filter(Boolean),
      ),
    ];
    const found = [];
    for (const workspace of known) {
      const directory = getCodeHistoryDir(workspace, false);
      try {
        if ((await fs.promises.stat(directory!)).isDirectory()) found.push(workspace);
      } catch {
        /* History may have been moved or deleted. */
      }
    }
    return found;
  });

  ipcMain.handle('code:openWorkspace', async () => {
    const result = await dialog.showOpenDialog(getMainWindow(), {
      properties: ['openDirectory'],
      title: _t('main.ipc.ws.pickCodeFolder'),
    });
    if (result.canceled || !result.filePaths.length) return { ok: false, canceled: true };
    // Selection only: Code-OSS resolves/imports and persists after accepting the switch.
    return { ok: true, path: result.filePaths[0] };
  });

  ipcMain.handle('code:getLastWorkspace', () => getSettings().codeMode?.lastWorkspace || null);

  ipcMain.handle('code:setLastWorkspace', (_, wsPath) => {
    if (!wsPath || typeof wsPath !== 'string') return { ok: false };
    getSettings().codeMode = getSettings().codeMode || {};
    getSettings().codeMode.lastWorkspace = wsPath;
    persistSettings();
    return { ok: true };
  });

  function _codeHistoryMeta(id: string, data: Record<string, any>, filePath: string) {
    let ts = Number(data.ts);
    if (!isFinite(ts) || ts <= 0) {
      try {
        ts = fs.statSync(filePath).mtimeMs;
      } catch {
        ts = 0;
      }
    }
    return {
      id,
      title: data.title || _t('main.ipc.ws.untitled'),
      ts,
      messageCount: (data.messages || []).length,
      mode: data.mode || 'code',
      status: data.status || 'idle',
      lastError: data.lastError || null,
      usage: data.usage || null,
      workingMs: Number(data.workingMs) || 0,
    };
  }

  ipcMain.handle('code:listHistory', (_, workspacePath) => {
    const histDir = getCodeHistoryDir(workspacePath, false);
    if (!histDir) return { ok: false, error: 'no workspace' };
    try {
      flushPendingHistorySaves();
      if (!fs.existsSync(histDir)) return { ok: true, history: [] };
      const indexFile = _historyIndexFile('code', histDir);
      const entries = _getHistoryIndex(histDir, indexFile, _codeHistoryMeta);
      const files = Object.values(entries)
        .filter(Boolean)
        .sort((a, b) => b.ts - a.ts);
      return { ok: true, history: files };
    } catch (e) {
      return { ok: false, error: (e as ErrorLike).message };
    }
  });

  ipcMain.handle('code:loadHistory', async (_, workspacePath, id) => {
    const histDir = getCodeHistoryDir(workspacePath, false);
    if (!histDir) return { ok: false, error: 'no workspace' };
    try {
      flushPendingHistorySaves();
      const file = dataPath(histDir, id, '.json');
      const transcript = JSON.parse(fs.readFileSync(file, 'utf-8'));
      const data = _rehydrateHistoryImages(transcript, file);
      // 运行位置护栏：会话属于另一种模式时，必须先完成一次成功的双向同步，否则拒绝加载（避免工作目录错乱）
      const cur =
        (getSettings().runtime && getSettings().runtime.location) === 'vm' ? 'vm' : 'host';
      const own = data && data.__runtimeLocation;
      if (own && own !== cur) {
        const sync = await vmService
          .syncWorkspace({ direction: 'both', reason: 'cross-mode-history' })
          .catch((e: unknown) => ({ ok: false, error: (e as ErrorLike).message }));
        if (!sync || !sync.ok) {
          return {
            ok: false,
            locationMismatch: true,
            ownLocation: own,
            error: _t('main.ipc.ws.syncRequired', {
              loc: _t(own === 'vm' ? 'main.ipc.ws.locVm' : 'main.ipc.ws.locHost'),
              error: (sync && sync.error) || _t('main.ipc.ws.unknownReason'),
            }),
          };
        }
        data.__runtimeLocation = cur;
        try {
          // Keep the context reference and externalized image paths on disk.
          saveJSON(file, { ...transcript, __runtimeLocation: cur }, false);
        } catch {
          /* ignore */
        }
      }
      return { ok: true, data };
    } catch (e) {
      return { ok: false, error: (e as ErrorLike).message };
    }
  });

  ipcMain.handle('code:saveHistory', (_, workspacePath, id, data, options) => {
    const histDir = getCodeHistoryDir(workspacePath, true);
    if (!histDir) return { ok: false, error: 'no workspace' };
    try {
      if (data && typeof data === 'object') {
        // 记录创建时的运行位置（主机/虚拟机），供跨模式继续会话时做同步护栏
        data.__runtimeLocation =
          (getSettings().runtime && getSettings().runtime.location) === 'vm' ? 'vm' : 'host';
        data = _externalizeHistoryImages(data);
      }
      queueHistorySave('code:' + id, dataPath(histDir, id, '.json'), data, options);
      if (data && typeof data === 'object') {
        _putHistoryIndexEntry(
          _historyIndexFile('code', histDir),
          id,
          _codeHistoryMeta(id, data, dataPath(histDir, id, '.json')),
        );
      }
      return { ok: true, queued: true };
    } catch (e) {
      return { ok: false, error: (e as ErrorLike).message };
    }
  });

  ipcMain.handle('code:deleteHistory', (_, workspacePath, id) => {
    const histDir = getCodeHistoryDir(workspacePath, false);
    if (!histDir) return { ok: false, error: 'no workspace' };
    try {
      flushPendingHistorySaves();
      require('../services/history-context').remove(fs, dataPath(histDir, id, '.json'));
      _removeHistoryIndexEntry(_historyIndexFile('code', histDir), id);
      _deleteHistoryImages(id);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e as ErrorLike).message };
    }
  });

  ipcMain.handle('code:workingTree', async (_, directory, file) => {
    if (require('../vm/tool-location').isVmOperation(() => vmService))
      return { ok: true, changes: [] };
    const roots = [getSettings()?.codeMode?.lastWorkspace, ...activeWorkspaces()].filter(
      (p) => typeof p === 'string' && p,
    );
    if (!directory || !roots.some((root) => path.relative(root, directory) === ''))
      return { ok: true, changes: [] };
    return require('../services/code-working-tree').workingTree(directory, file);
  });

  ipcMain.handle('code:getFileTree', async (_, dirPath) => {
    try {
      const inVm = (getSettings().runtime || {}).location === 'vm' && !vmService.emergencyHost;
      if (inVm) {
        const s = String(dirPath || '');
        // 外部挂载：先把 VM 内的新改动拉回宿主镜像（资源管理器/ESLint 读宿主镜像）
        if (!vmService.isVmPath(s)) {
          await vmService.pullExternalDir(s).catch(() => {});
        }
        const { VmFs } = require('../vm/vm-fs') as VmFsModule;
        const vmFs = new VmFs({ vmService });
        const t = vmFs.mapVmTarget(s);
        if (t.ok) {
          try {
            const tree = await generateVmFileTree(vmFs, t.vm, 0, 4);
            return { ok: true, tree, source: 'vm' };
          } catch (treeErr) {
            if (workspaceLifecycle.record(s) || workspaceLifecycle.record(t.vm)) {
              return { ok: true, tree: [], source: 'vm' };
            }
            throw treeErr;
          }
        }
        return { ok: false, error: t.error, source: 'vm' };
      }
      const tree = generateFileTreeStructured(dirPath, 0, 4); // 4 levels for code mode UI
      return { ok: true, tree };
    } catch (e) {
      return { ok: false, error: (e as ErrorLike).message };
    }
  });

  return {
    getCodeHistoryDir,
    workspaceLifecycle,
    ensureWorkspaceMaterializedSync: (dirPath: string) =>
      workspaceLifecycle.ensureMaterializedSync(dirPath),
    ensureWorkspaceMaterialized: (dirPath: string) =>
      workspaceLifecycle.ensureMaterialized(dirPath),
    isLazyWorkspace: (dirPath: string) =>
      !!(workspaceLifecycle.record(dirPath) || workspaceLifecycle.isOwnedHostPath(dirPath)),
  };
}

export = registerWorkspacesIpc;
