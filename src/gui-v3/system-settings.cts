/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
const { t: __i18nT, translate } = require('../shared/i18n.cjs') as {
  t: (key: string, second?: unknown, third?: unknown) => string;
  translate: (lang: unknown, key: string, second?: unknown, third?: unknown) => string;
};

type Call = (method: string, ...args: unknown[]) => Promise<any>;
interface AppDataExtra {
  language?: string;
  remote?: boolean;
  snapshot?: unknown;
  [key: string]: unknown;
}
interface AppDataCategory {
  id: string;
  bytes: number;
  files?: number;
  cleanable?: boolean;
  safety: string;
  color?: string;
  external?: boolean;
}
interface UiAction {
  label?: string;
  action?: string;
  target?: string;
  icon?: string;
  disabled?: boolean;
  primary?: boolean;
  danger?: boolean;
  confirm?: string;
}

// These panels have dedicated V2 label tables and backend contracts. Paths
// and file names are values, never translation keys or shell commands.
function translator(domain: string, language: unknown) {
  return (key: string, values: Record<string, unknown> = {}) =>
    translate(language, `panel.${domain}.${key}`, values);
}

function bytes(n: number) {
  if (!Number.isFinite(n)) return '—';
  n = Math.max(n, 0);
  if (n < 1024) return n + ' B';
  if (n < 1024 ** 2) return (n / 1024).toFixed(1) + ' KB';
  if (n < 1024 ** 3) return (n / 1024 ** 2).toFixed(2) + ' MB';
  return (n / 1024 ** 3).toFixed(2) + ' GB';
}

function checked<T>(res: T): T {
  const status = res as { ok?: boolean; error?: string } | null | undefined;
  if (!res || status?.ok === false) throw Error(status?.error || __i18nT('panel.superAgent.error'));
  return res;
}

function safeCategories(categories: AppDataCategory[]) {
  return categories.filter((c) => c.cleanable && c.safety === 'safe' && c.bytes > 0);
}

async function storage(call: Call, extra: AppDataExtra, snapshot?: unknown) {
  const t = translator('appData', extra.language);
  const data = checked(snapshot || (await call('appdata:request', 'inspect', {})));
  const categories: AppDataCategory[] = [...data.categories].sort((a, b) => b.bytes - a.bytes);
  const safeBytes = safeCategories(categories).reduce((n, c) => n + c.bytes, 0);
  const open = (label: string, id = ''): UiAction[] =>
    data.canOpenDir && !extra.remote
      ? [
          {
            label: t(label),
            action: 'data-open',
            target: id,
            icon: id && label === 'open' ? '' : 'folder-open',
          },
        ]
      : [];
  const locations = [false, true].map((workspace) => {
    const custom = workspace ? data.isCustomWorkspaces : data.isCustomLocation;
    const locked = !workspace && data.envOverride;
    const actions = open('openDir', workspace ? 'workspaces' : '');
    if (!workspace) {
      actions.push({
        label: t('quickClean') + (safeBytes ? ' (' + bytes(safeBytes) + ')' : ''),
        action: 'data-clean-safe',
        disabled: !safeBytes,
        icon: 'trash',
        primary: true,
        confirm: t('confirmCleanSafe'),
      });
    }
    const target = workspace ? 'workspaces' : 'data';
    actions.push({
      label: t(workspace ? 'moveWorkspaceLocation' : 'moveLocation'),
      action: 'data-move',
      icon: 'folder-symlink',
      target,
      disabled: locked || !!extra.remote,
    });
    if (custom && !locked)
      actions.push({
        label: t(workspace ? 'resetWorkspaceLocation' : 'resetLocation'),
        action: 'data-reset',
        target,
        disabled: !!extra.remote,
      });
    return {
      id: target,
      label: t(workspace ? 'workspaceLocation' : 'currentLocation'),
      detail: workspace
        ? bytes(data.workspacesBytes || 0) +
          ' · ' +
          t('filesCount', { count: data.workspacesFiles || 0 })
        : '',
      value: workspace ? data.workspacesDir : data.userDataDir,
      badge: t(locked ? 'badgeEnv' : custom ? 'badgeCustom' : 'badgeDefault'),
      tone: locked ? 'warn' : custom ? 'green' : '',
      actions,
    };
  });
  let status = '';
  const toolbar: UiAction[] = [{ label: t('refresh'), action: 'refresh', icon: 'refresh' }];
  if (data.pendingMigration) {
    status = t('pendingMoveBanner', data.pendingMigration);
    toolbar.push({ label: t('cancelMove'), action: 'data-cancel', disabled: !!extra.remote });
  } else if (data.lastMigration) {
    const last = data.lastMigration;
    status = last.ok
      ? t('lastMoveOk', {
          to: last.to,
          size: bytes(last.bytesCopied || 0),
          files: last.filesCopied || 0,
        })
      : t('lastMoveFail', { error: last.error });
  }
  return {
    category: 'app-data',
    title: t('title'),
    subtitle: t('subtitle'),
    toolbar,
    status,
    locations,
    kpis: (
      [
        ['totalUsed', data.totalAgentBytes],
        ['userDataUsed', data.userDataBytes],
        ['diskFree', data.diskFreeBytes],
      ] as Array<[string, number]>
    ).map(([key, n]) => ({ label: t(key), value: bytes(n) })),
    chart: {
      title: t('breakdownTitle'),
      kind: 'stacked',
      segments: categories
        .filter((c) => c.bytes > 0)
        .map((c) => ({
          label: (t('cat_' + c.id) || c.id) + '  ' + bytes(c.bytes),
          value: c.bytes,
          color: c.color,
        })),
    },
    rows: categories.map((c) => {
      const label = t('cat_' + c.id) || c.id;
      const actions = open('open', c.id);
      if (c.id === 'workspaces') {
        actions.push({
          label: t('moveActionShort'),
          action: 'data-move',
          target: c.id,
          disabled: !!extra.remote,
        });
      } else if (c.cleanable && ['safe', 'caution'].includes(c.safety)) {
        actions.push({
          label: t('clean'),
          action: 'data-clean',
          target: c.id,
          disabled: c.bytes <= 0,
          confirm: t(c.safety === 'safe' ? 'confirmCleanSafe' : 'confirmCleanCaution', {
            name: label,
            size: bytes(c.bytes),
          }),
        });
      } else {
        actions.push({ label: t('locked'), icon: 'lock', disabled: true });
      }
      return {
        id: c.id,
        label,
        detail: t('cat_' + c.id + '_desc'),
        value: bytes(c.bytes),
        sub: t('filesCount', { count: c.files }) + (c.external ? ' · ' + t('externalTag') : ''),
        badge: t(
          c.safety === 'safe'
            ? 'safetySafe'
            : c.safety === 'caution'
              ? 'safetyCaution'
              : 'safetyProtected',
        ),
        tone: c.safety,
        color: c.color,
        actions,
      };
    }),
  };
}

async function storageAction(call: Call, action: string, target: string, extra: AppDataExtra) {
  const t = translator('appData', extra.language);
  const request = async (op: string, input: Record<string, unknown> = {}) =>
    checked(await call('appdata:request', op, input));
  if (action === 'data-open' && !extra.remote) return request('openDir', { category: target });
  if (action === 'data-cancel' && !extra.remote) return request('cancelPendingMove');
  if (action === 'data-clean' || action === 'data-clean-safe') {
    const data = await request('inspect');
    const selected =
      action === 'data-clean-safe'
        ? safeCategories(data.categories)
        : data.categories.filter(
            (c: AppDataCategory) =>
              c.id === target &&
              c.cleanable &&
              ['safe', 'caution'].includes(c.safety) &&
              c.bytes > 0,
          );
    if (!selected.length) return { ok: true, message: t('nothingToClean'), snapshot: data };
    const result = await request('clean', {
      categories: selected.map((c: AppDataCategory) => c.id),
      confirmCaution: selected.some((c: AppDataCategory) => c.safety === 'caution'),
    });
    return {
      ...result,
      message: t('cleanedNotice', { size: bytes(result.freedBytes), files: result.removedFiles }),
    };
  }
  if (
    !extra.remote &&
    ['data-move', 'data-reset'].includes(action) &&
    ['workspaces', 'data'].includes(target)
  ) {
    const data = await request('inspect');
    const workspace = target === 'workspaces';
    const reset = action === 'data-reset';
    if (!workspace && data.envOverride) throw Error(t('envMoveBlocked'));
    return {
      __openForm: {
        category: 'app-data',
        action,
        target,
        title: t(
          workspace
            ? reset
              ? 'resetWorkspaceLocation'
              : 'moveWorkspaceTitle'
            : reset
              ? 'resetLocation'
              : 'moveTitle',
        ),
        submit_label: t(workspace ? 'moveWorkspaceConfirm' : 'moveConfirmStageOnly'),
        fields: [
          { kind: 'info', value: t(workspace ? 'moveWorkspaceWarning' : 'moveWarning') },
          {
            kind: 'readonly',
            label: t(workspace ? 'workspaceLocation' : 'currentLocation'),
            value: workspace ? data.workspacesDir : data.userDataDir,
          },
          {
            name: 'targetDir',
            label: t('moveTargetLabel'),
            kind: reset ? 'readonly' : 'dir',
            required: true,
            placeholder: t(workspace ? 'moveWorkspaceTargetPlaceholder' : 'moveTargetPlaceholder'),
            value: reset ? (workspace ? data.defaultWorkspacesDir : data.defaultUserDataDir) : '',
          },
          { name: 'removeSource', label: t('moveRemoveSource'), kind: 'bool', value: 'false' },
        ],
      },
    };
  }
  throw Error(__i18nT('agent.toolReturn.unknown_action'));
}

async function moveStorage(
  call: Call,
  action: string,
  target: string,
  values: Record<string, unknown>,
  extra: AppDataExtra,
) {
  if (
    extra.remote ||
    !['data-move', 'data-reset'].includes(action) ||
    !['workspaces', 'data'].includes(target)
  ) {
    throw Error(__i18nT('agent.toolReturn.unknown_action'));
  }
  const reset = action === 'data-reset';
  const workspace = target === 'workspaces';
  const method = workspace
    ? reset
      ? 'resetWorkspaceLocation'
      : 'moveWorkspaces'
    : reset
      ? 'resetLocation'
      : 'prepareMove';
  const targetDir = String(values.targetDir || '').trim();
  if (!reset && !targetDir) throw Error(__i18nT('v3.ui.32945d3e'));
  // The headless owner has no Electron relaunch implementation. Persist the
  // validated migration for startup and leave existing tasks running.
  const result = checked(
    await call('appdata:request', method, {
      ...(!reset && { targetDir }),
      removeSource: values.removeSource === 'true',
      restartNow: false,
    }),
  );
  const t = translator('appData', extra.language);
  return {
    ...result,
    message: workspace
      ? t('moveWorkspaceDone', {
          to: result.to,
          size: bytes(result.bytesCopied),
          files: result.filesCopied,
        })
      : t('moveStagedNotice', { to: result.pendingMigration?.to || targetDir }),
  };
}

module.exports = { storage, storageAction, moveStorage };
