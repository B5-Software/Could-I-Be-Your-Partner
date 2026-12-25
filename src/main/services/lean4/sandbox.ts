/* SPDX-License-Identifier: GPL-3.0-or-later; Copyright (c) 2026 B5-Software */
'use strict';

const path: typeof import('node:path') = require('node:path');

// Strip Lean 4 line comments (-- ...), nested block comments (/- ... -/), and string literals
// so static security checks never false-positive on comments or proof descriptions.
function stripLeanCommentsAndStrings(code: unknown): string {
  const s = String(code || '');
  let out = '';
  let i = 0;
  let blockDepth = 0;
  let inString = false;
  while (i < s.length) {
    if (inString) {
      if (s[i] === '\\' && i + 1 < s.length) {
        i += 2;
        continue;
      }
      if (s[i] === '"') {
        inString = false;
        out += '""';
      }
      i++;
      continue;
    }
    if (blockDepth > 0) {
      if (s[i] === '/' && s[i + 1] === '-') {
        blockDepth++;
        i += 2;
      } else if (s[i] === '-' && s[i + 1] === '/') {
        blockDepth--;
        i += 2;
      } else {
        if (s[i] === '\n') out += '\n';
        i++;
      }
      continue;
    }
    if (s[i] === '-' && s[i + 1] === '-') {
      while (i < s.length && s[i] !== '\n') i++;
      continue;
    }
    if (s[i] === '/' && s[i + 1] === '-') {
      blockDepth = 1;
      i += 2;
      continue;
    }
    if (s[i] === '"') {
      inString = true;
      i++;
      continue;
    }
    out += s[i++];
  }
  return out;
}

interface ForbiddenRule {
  id: string;
  pattern: RegExp;
  reason: string;
}

interface SafetyViolation {
  id: string;
  reason: string;
}

interface SafetyResult {
  safe: boolean;
  violations: SafetyViolation[];
  hasSorry: boolean;
}

interface SandboxRunnerLike {
  detectBackend?: () => { available?: unknown; backend?: string } | null | undefined;
  confine?: (
    argv: string[],
    options: { mode: string; workspaceRoot: string },
  ) => { argv?: string[]; confined?: unknown } | null | undefined;
}

interface ConfineOptions {
  sandbox?: boolean;
  scratchDir?: string;
  sandboxRunner?: SandboxRunnerLike | null;
}

interface ConfineResult {
  argv: string[];
  confined: boolean;
  backend: string;
}

const SANDBOX_FORBIDDEN_RULES: ForbiddenRule[] = [
  {
    id: 'ffi-extern',
    pattern: /@\[[^\]]*\b(?:extern|implemented_by|init|builtin_init)\b/i,
    reason: 'FFI / extern / init attributes are blocked in Lean 4 sandbox mode',
  },
  {
    id: 'unsafe-keyword',
    pattern: /\bunsafe\b/,
    reason: '`unsafe` definitions are blocked in Lean 4 sandbox mode',
  },
  {
    id: 'io-process',
    pattern: /\bIO\.Process\b|\bIO\.FS\b|\bSystem\.FilePath\b|\bIO\.appPath\b|\bIO\.getEnv\b/,
    reason: 'Filesystem and process IO APIs are blocked in Lean 4 sandbox mode',
  },
  {
    id: 'meta-io-escape',
    pattern: /\bliftIO\b|\brun_cmd\b|\b#eval\s+.*IO\b/,
    reason: 'Arbitrary meta-level IO execution is blocked in Lean 4 sandbox mode',
  },
  {
    id: 'path-traversal-import',
    pattern: /^\s*import\s+.*\.\./m,
    reason: 'Parent-path imports are blocked in Lean 4 sandbox mode',
  },
];

function analyzeLeanSafety(
  code: unknown,
  { sandbox = true }: { sandbox?: boolean } = {},
): SafetyResult {
  const cleaned = stripLeanCommentsAndStrings(code);
  const violations: SafetyViolation[] = [];
  if (sandbox) {
    for (const rule of SANDBOX_FORBIDDEN_RULES) {
      if (rule.pattern.test(cleaned)) {
        violations.push({ id: rule.id, reason: rule.reason });
      }
    }
  }
  const hasSorry = /\b(?:sorry|admit)\b/.test(cleaned);
  return {
    safe: violations.length === 0,
    violations,
    hasSorry,
  };
}

function buildSandboxedEnv(
  toolchainBinDir: string,
  scratchDir: string,
): Record<string, string | undefined> {
  const sep = process.platform === 'win32' ? ';' : ':';
  const basePath =
    process.platform === 'win32'
      ? [
          toolchainBinDir,
          process.env.SystemRoot
            ? path.join(process.env.SystemRoot, 'System32')
            : 'C:\\Windows\\System32',
        ]
          .filter(Boolean)
          .join(sep)
      : [toolchainBinDir, '/usr/bin', '/bin'].filter(Boolean).join(sep);

  const env: Record<string, string | undefined> = {
    PATH: basePath,
    HOME: scratchDir,
    TMPDIR: scratchDir,
    TEMP: scratchDir,
    TMP: scratchDir,
    LANG: 'C.UTF-8',
    LC_ALL: 'C.UTF-8',
    LEAN_ABORT_ON_PANIC: '1',
  };
  if (process.platform === 'win32') {
    env.USERPROFILE = scratchDir;
    if (process.env.SystemRoot) env.SystemRoot = process.env.SystemRoot;
    if (process.env.COMSPEC) env.COMSPEC = process.env.COMSPEC;
  }
  return env;
}

function confineLeanCommand(
  argv: string[],
  { sandbox = true, scratchDir, sandboxRunner = null }: ConfineOptions = {},
): ConfineResult {
  if (!sandbox || !sandboxRunner || !scratchDir) {
    return { argv, confined: false, backend: 'isolated-env' };
  }
  try {
    const info =
      typeof sandboxRunner.detectBackend === 'function' ? sandboxRunner.detectBackend() : null;
    if (!info || !info.available) {
      return { argv, confined: false, backend: 'isolated-env' };
    }
    const wrapped = sandboxRunner.confine!(argv, {
      mode: 'workspace-write',
      workspaceRoot: scratchDir,
    });
    if (wrapped?.argv?.length) {
      return {
        argv: wrapped.argv,
        confined: !!wrapped.confined,
        backend: info.backend || 'os-sandbox',
      };
    }
  } catch {
    /* Graceful fallback to isolated env + Lean --trust=0 + memory/heartbeat limits + static guard */
  }
  return { argv, confined: false, backend: 'isolated-env' };
}

export = {
  stripLeanCommentsAndStrings,
  analyzeLeanSafety,
  buildSandboxedEnv,
  confineLeanCommand,
};
