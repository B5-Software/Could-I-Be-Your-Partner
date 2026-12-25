// SPDX-License-Identifier: GPL-3.0-or-later
// Detection and installation must present the same options in both frontends.
(function (
  root: Record<string, unknown> & {
    document?: { documentElement?: { lang?: string } };
    t?: (key: string, params?: Record<string, unknown>) => string;
  },
) {
  'use strict';
  interface TranslateFn {
    (key: string, params?: Record<string, unknown>): string;
  }
  const nodeI18n = (() => {
    try {
      if (typeof module !== 'undefined' && module.exports) {
        return require('./i18n.cjs') as { t: TranslateFn };
      }
    } catch {
      /* browser classic script */
    }
    return null;
  })();
  const nodeT: TranslateFn | null = nodeI18n ? nodeI18n.t : null;
  const tx = (key: string, params?: Record<string, unknown>): string => {
    if (nodeT) return nodeT(key, params);
    if (typeof root.t === 'function') return root.t(key, params);
    return key;
  };
  const ENV_META = {
    python: {
      label: 'Python',
      icon: 'fa-brands fa-python',
      hintKey: 'panel.environment.pythonHint',
    },
    git: { label: 'Git', icon: 'fa-brands fa-git-alt', hintKey: 'panel.environment.gitHint' },
  } as const;
  type EnvKind = keyof typeof ENV_META;
  interface DetectedEnvironment {
    found?: boolean;
    version?: string;
    path?: string;
  }
  interface EnvironmentData {
    node?: DetectedEnvironment;
    npm?: DetectedEnvironment;
    bun?: DetectedEnvironment;
    lean?: DetectedEnvironment;
    lake?: DetectedEnvironment;
    [key: string]: unknown;
  }
  interface EnvironmentRow {
    kind: string;
    label: string;
    icon: string;
    hint: string;
    found: boolean;
    text: string | null;
    fullText?: string | null;
    path: string | null;
    choices: string[] | null;
    optional: boolean;
  }
  const RUNTIME_CHOICES = {
    node: {
      get label() {
        return tx('panel.environment.nodeLabel');
      },
      icon: 'fa-brands fa-node-js',
      get verify() {
        return tx('panel.environment.nodeVerify');
      },
      get hint() {
        return tx('panel.environment.nodeHint');
      },
    },
    bun: {
      label: 'Bun',
      icon: 'fa-solid fa-bolt',
      get verify() {
        return tx('panel.environment.bunVerify');
      },
      get hint() {
        return tx('panel.environment.bunHint');
      },
    },
  };
  const KIND_DESCRIPTIONS = {
    python: {
      name: 'Python',
      get detail() {
        return tx('panel.environment.pythonHint');
      },
      verify: 'python3 --version',
    },
    git: {
      name: 'Git',
      get detail() {
        return tx('panel.environment.gitHint');
      },
      verify: 'git --version',
    },
    node: {
      get name() {
        return tx('panel.environment.nodeLabel');
      },
      get detail() {
        return tx('panel.environment.nodeDetail');
      },
      get verify() {
        return tx('panel.environment.nodeVerify');
      },
    },
    bun: {
      name: 'Bun',
      get detail() {
        return tx('panel.environment.bunHint');
      },
      get verify() {
        return tx('panel.environment.bunVerify');
      },
    },
    runtime: {
      get name() {
        return tx('panel.environment.jsRuntimeName');
      },
      get detail() {
        return tx('panel.environment.jsRuntimeDetail');
      },
      get verify() {
        return tx('panel.environment.jsRuntimeVerify');
      },
    },
  };

  function buildEnvironmentRows(data: EnvironmentData = {}): EnvironmentRow[] {
    const d = data;
    const node = d.node || {};
    const npm = d.npm || {};
    const bun = d.bun || {};
    const rows: EnvironmentRow[] = (
      Object.entries(ENV_META) as Array<[EnvKind, (typeof ENV_META)[EnvKind]]>
    ).map(([kind, meta]) => {
      const item = (d[kind] || {}) as DetectedEnvironment;
      return {
        kind,
        label: meta.label,
        icon: meta.icon,
        hint: tx(meta.hintKey),
        found: !!item.found,
        text: item.version || null,
        path: item.path || null,
        choices: null,
        optional: false,
      };
    });
    const runtime: EnvironmentRow = node.found
      ? {
          kind: 'runtime',
          label: tx('panel.environment.nodeRuntime'),
          icon: 'fa-brands fa-node-js',
          hint: tx('panel.environment.runtimeChoiceHint'),
          found: true,
          text: `Node.js ${node.version || ''}${npm.found ? ` · npm ${npm.version}` : ''}`,
          path: node.path || null,
          choices: null,
          optional: false,
        }
      : bun.found
        ? {
            kind: 'runtime',
            label: tx('panel.environment.bunRuntime'),
            icon: 'fa-solid fa-bolt',
            hint: tx('panel.environment.runtimeChoiceHint'),
            found: true,
            text: `Bun ${bun.version || ''}`,
            path: bun.path || null,
            choices: null,
            optional: false,
          }
        : {
            kind: 'runtime',
            label: tx('panel.environment.jsRuntime'),
            icon: 'fa-brands fa-js',
            hint: tx('panel.environment.runtimeChoiceHint'),
            found: false,
            text: null,
            path: null,
            choices: ['node', 'bun'],
            optional: false,
          };
    rows.splice(1, 0, runtime);
    const lean = d.lean || {};
    const lake = d.lake || {};
    const rawLeanVer = String(lean.version || '').trim();
    const leanVerMatch = rawLeanVer.match(/\bversion\s+([^\s,)]+)/i);
    const shortLeanVer = leanVerMatch
      ? `v${leanVerMatch[1].replace(/^v/i, '')}`
      : rawLeanVer || tx('panel.environment.installed');
    const fullLeanText = lean.found
      ? `${rawLeanVer || tx('panel.environment.installed')}${lake.found ? ' · lake' : ''}`
      : null;
    rows.push({
      kind: 'lean4',
      label: 'Lean 4',
      icon: 'fa-solid fa-shield-halved',
      hint: tx('panel.environment.leanHint'),
      found: !!lean.found,
      text: lean.found ? `${shortLeanVer}${lake.found ? ' · lake' : ''}` : null,
      fullText: fullLeanText,
      path: lean.path || null,
      choices: null,
      optional: true,
    });
    return rows;
  }

  function buildInstallPrompt(kinds: string[]): string {
    const descs = kinds
      .filter((k) => Object.hasOwn(KIND_DESCRIPTIONS, k))
      .map(
        (k) =>
          (KIND_DESCRIPTIONS as Record<string, { name: string; detail: string; verify: string }>)[
            k
          ]!,
      );
    if (!descs.length) return '';
    const sep = root.document?.documentElement?.lang?.startsWith('zh') || !nodeT ? '、' : ', ';
    const names = descs.map((d) => d.name).join(sep);
    const verify = descs.map((d) => d.verify).join(sep);
    const lines = descs
      .map((d) => tx('panel.environment.installPromptLine', { name: d.name, detail: d.detail }))
      .join('\n');
    return tx('panel.environment.installPrompt', { names, lines, verify });
  }

  const panel = { buildEnvironmentRows, buildInstallPrompt, RUNTIME_CHOICES, KIND_DESCRIPTIONS };
  if (typeof module !== 'undefined' && module.exports) module.exports = panel;
  else root.EnvironmentPanel = panel;
})(globalThis as Record<string, unknown>);
