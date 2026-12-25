/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';

const fs = require('node:fs') as typeof import('node:fs');
const path = require('node:path') as typeof import('node:path');
const { pathToFileURL } = require('node:url') as typeof import('node:url');

interface VmRuntime {
  location?: string;
  vm: { workspaceMount?: string; [key: string]: unknown };
  [key: string]: unknown;
}

interface VmServiceLike {
  runtime: VmRuntime;
  emergencyHost?: boolean;
  instance?: { state?: string; [key: string]: unknown } | null;
  start(): Promise<unknown>;
  mountExternalDir(
    directory: string,
    options: { preserveGit: boolean },
  ): Promise<{ ok: true; vmRoot: string } | { ok: false; error?: string }>;
  [key: string]: unknown;
}

type ResolveVmPathResult =
  | { ok: true; vm: string; mapped?: string; error?: string }
  | { ok: false; vm?: string; mapped?: string; error?: string };

interface VmFsLike {
  resolveVmPath(raw: string): ResolveVmPathResult;
  toHost(raw: string): string | null;
}

interface VmFsConstructor {
  new (opts: { vmService: VmServiceLike }): VmFsLike;
}

const { VmFs } = require('../vm/vm-fs') as { VmFs: VmFsConstructor };

interface WorkspaceTarget {
  location: 'vm' | 'host';
  path: string;
  originalPath?: string | null;
  hostPath?: string | null;
  uri: string;
}

/** Shared Code-OSS / headless workspace mapping, including external Git projects. */
async function resolveWorkspaceTarget(
  vm: VmServiceLike,
  directory?: string | null,
  { local = false, allowLazy = false }: { local?: boolean; allowLazy?: boolean } = {},
): Promise<WorkspaceTarget> {
  const location = vm.runtime.location === 'vm' && !vm.emergencyHost ? 'vm' : 'host';
  if (location === 'vm') {
    if (vm.instance?.state !== 'ready') await vm.start();
    const io = new VmFs({ vmService: vm });
    let mapped = io.resolveVmPath(directory || vm.runtime.vm.workspaceMount || '/workspace');
    if (local && directory && mapped.mapped === 'vm') mapped = { ok: false };
    if (!mapped.ok && directory) {
      const mounted = await vm.mountExternalDir(directory, { preserveGit: true });
      if (!mounted.ok) throw new Error(mounted.error);
      mapped = { ok: true, vm: mounted.vmRoot };
    }
    if (!mapped.ok) throw new Error(mapped.error);
    const uri = `vscode-remote://cibyp-vm+default${mapped.vm.split('/').map(encodeURIComponent).join('/')}`;
    const hostPath = local ? path.resolve(directory as string) : io.toHost(mapped.vm);
    return { location, path: mapped.vm, originalPath: directory, hostPath, uri };
  }
  if (!directory) return { location, path: '', uri: '' };
  const absolute = path.resolve(directory);
  try {
    if (!fs.statSync(absolute).isDirectory()) throw new Error('Workspace must be a directory');
  } catch (error) {
    const err = error as { code?: string } | null | undefined;
    if (!(allowLazy && err && err.code === 'ENOENT')) throw error;
  }
  return {
    location,
    path: absolute,
    originalPath: directory,
    hostPath: absolute,
    uri: pathToFileURL(absolute).href,
  };
}

export { resolveWorkspaceTarget };
