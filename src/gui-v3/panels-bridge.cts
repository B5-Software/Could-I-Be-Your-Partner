/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
const { t: __i18nT } = require('../shared/i18n.cjs');

// Pure-Node V3 bridge for desktop tool host, @mentions/#topics, CAS, Canvas,
// Spreadsheet, Babe relationship memories, Tarot, Code search/changes/Code-OSS,
// Chat meta, History export, Voice STT/TTS, Onboarding, and Pending recovery.
// Zero Electron imports; zero secret leakage.

const path = require('node:path');
const fs = require('node:fs/promises');
const os = require('node:os');

function safeStr(v: unknown, max = 500): string {
  return String(v ?? '').slice(0, max);
}

interface PanelsState {
  invites: Map<string, any>;
  canvas: { svg: string; count: number; objects: any[] };
  sheet: { sheet: string; cells: string[][] };
  componentProgress: Map<string, any>;
  lastResourcesRefresh: number;
}

function createPanelsState(): PanelsState {
  return {
    invites: new Map(),
    canvas: { svg: '', count: 0, objects: [] },
    sheet: {
      sheet: 'Sheet1',
      cells: Array.from({ length: 24 }, () => Array(10).fill('') as string[]),
    },
    componentProgress: new Map(),
    lastResourcesRefresh: 0,
  };
}

function formatTriggerSummary(t: any): string {
  if (!t || typeof t !== 'object') return '';
  if (t.type === 'cron')
    return __i18nT('v3.bridgeFmt.175e30ac', { p0: t.cron || t.schedule || '' });
  if (t.type === 'interval')
    return __i18nT('v3.bridgeFmt.3ad93d80', { p0: t.intervalMinutes || t.minutes || '?' });
  if (t.type === 'notification') return __i18nT('v3.bridgeFmt.59a4e4e7', { p0: t.app || '' });
  if (t.type === 'http') return __i18nT('v3.bridgeFmt.ef5bc6fd', { p0: t.event || t.path || '' });
  return String(t.type || '');
}

type Ipc = (channel: string, ...args: any[]) => Promise<any>;

async function clearAutoMemories(ipc: Ipc) {
  const snap: any = await ipc('automatic-memory:list', '').catch(() => ({
    items: [],
    revision: 0,
  }));
  const items: any[] = Array.isArray(snap?.items) ? snap.items : Array.isArray(snap) ? snap : [];
  let revision = Number(snap?.revision || 0);
  let removed = 0;
  for (const it of items) {
    if (!it?.id) continue;
    const r = await ipc('automatic-memory:remove', { id: it.id, revision }).catch(() => null);
    if (r?.ok !== false) {
      removed++;
      revision = Number(r?.revision ?? revision + 1);
    }
  }
  return { ok: true, removed };
}

async function handlePanelsOp(op: string, msg: Record<string, any>, ctx: Record<string, any>) {
  const { call, write, getKey, getMode, getWorkspace, emitView, reloadBabe } = ctx;
  const panelsState: PanelsState = ctx.panelsState || createPanelsState();
  const ipc: Ipc = (channel, ...args) => call('ipc:invoke', channel, ...args);
  const key = getKey();
  const mode = getMode();

  if (op.startsWith('cas_'))
    return require('./cas.cjs').handleCas(op, msg, ipc, write, panelsState, getWorkspace?.());
  switch (op) {
    case 'game_response':
      finishGame(panelsState, msg);
      return true;
    case 'chat_meta_load': {
      const [budget, noTarot, settings] = await Promise.all([
        ipc('budget:getStatus').catch(() => null),
        ipc('app:is-no-tarot-build').catch(() => false),
        call('getSettings').catch(() => ({})),
      ]);
      const daily = budget?.daily || budget || {};
      const cost = Number(daily.costUSD ?? daily.usedUSD ?? 0);
      const limit = Number(daily.limitUSD ?? settings?.budget?.dailyLimitUSD ?? 0);
      const budgetSummary =
        limit > 0 ? `$${cost.toFixed(4)} / $${limit.toFixed(2)}` : `$${cost.toFixed(4)}`;
      write({
        type: 'chat_meta',
        budgetSummary,
        noTarotBuild: !!noTarot,
        tarotVisible: !noTarot && settings?.chat?.showTarot !== false,
        autoOptimizeTools: !!settings?.autoOptimizeToolSelection,
      });
      return true;
    }

    case 'mentions_search': {
      const kind = String(msg.kind || 'all');
      const query = String(msg.query || '').toLowerCase();
      const ws = String(msg.workspace || getWorkspace() || '');
      const items: any[] = [];
      const push = (k: string, id: any, label: any, detail: any) => {
        if (items.length >= 24) return;
        if (
          query &&
          !String(label).toLowerCase().includes(query) &&
          !String(detail).toLowerCase().includes(query)
        )
          return;
        items.push({
          kind: k,
          id: safeStr(id, 200),
          label: safeStr(label, 80),
          detail: safeStr(detail, 60),
        });
      };
      if (kind === 'topic') {
        const hist = await call('listHistory', mode || 'chat', ws || undefined).catch(() => []);
        const counts = new Map<any, number>();
        for (const h of hist || []) {
          for (const t of Array.isArray(h.topics) ? h.topics : []) {
            counts.set(t, (counts.get(t) || 0) + 1);
          }
        }
        for (const [topic, cnt] of counts.entries())
          push('topic', topic, `#${topic}`, __i18nT('v3.bridgeFmt.a31ffc93', { p0: cnt }));
      } else {
        if (kind === 'all' || kind === 'file') {
          if (ws) {
            const tree = await ipc('workspace:getFileTree', 2).catch(() => null);
            const walk = (nodes: any) => {
              for (const n of Array.isArray(nodes) ? nodes : []) {
                if (!n) continue;
                if (n.isDir || n.isDirectory || n.type === 'directory') walk(n.children);
                else
                  push(
                    'file',
                    n.path || n.name,
                    n.name || path.basename(n.path || ''),
                    __i18nT('v3.cat.file'),
                  );
              }
            };
            walk(tree?.entries || tree?.items || tree?.tree || tree);
          }
        }
        if (kind === 'all' || kind === 'skill') {
          const sk = await ipc('skills:list').catch(() => []);
          for (const s of sk?.skills || (Array.isArray(sk) ? sk : [])) {
            push('skill', s.id || s.name, s.name || s.id, __i18nT('v3.cat.skill'));
          }
        }
        if (kind === 'all' || kind === 'knowledge') {
          const kn = await ipc('knowledge:search', query).catch(() => []);
          for (const k of kn?.items || kn?.results || (Array.isArray(kn) ? kn : [])) {
            push(
              'knowledge',
              k.id,
              k.title || __i18nT('v3.bridge.8cacb5b9'),
              __i18nT('v3.nav.knowledge'),
            );
          }
        }
        if (kind === 'all' || kind === 'tool') {
          const mcp = await ipc('mcp:listTools').catch(() => null);
          for (const t of mcp?.tools || []) {
            push('tool', t.name, t.name, __i18nT('v3.bridge.1a7bd961'));
          }
        }
        if (kind === 'all' || kind === 'context') {
          push(
            'context',
            'workspace',
            __i18nT('v3.bridge.8ea79fb9'),
            ws ? path.basename(ws) : __i18nT('v3.ui.53e2db70'),
          );
          push(
            'context',
            'selection',
            __i18nT('v3.bridge.06ce2b57'),
            __i18nT('v3.bridge.6bb632bd'),
          );
        }
      }
      write({ type: 'mentions_data', items });
      return true;
    }

    case 'reoptimize_tools': {
      if (key) await call('agentAction', key, 'reoptimizeTools', []).catch(() => {});
      write({ type: 'note', key, text: __i18nT('v3.bridge.be421e8f') });
      return true;
    }

    case 'babe_memory_edit': {
      const res = await ipc('babe-relationship:edit', {
        revision: Number(msg.revision || 0),
        id: msg.id,
        content: String(msg.content || ''),
      }).catch((e) => ({ ok: false, error: e.message }));
      if (res?.conflict) write({ type: 'error', text: __i18nT('v3.bridge.7ced883a') });
      else if (res?.ok === false)
        write({ type: 'error', text: safeStr(res.error || __i18nT('v3.bridge.4a45c13f')) });
      else {
        write({ type: 'note', key, text: __i18nT('v3.bridge.4465e833') });
        if (reloadBabe) await reloadBabe();
      }
      return true;
    }

    case 'babe_memory_delete': {
      const res = await ipc('babe-relationship:edit', {
        revision: Number(msg.revision || 0),
        id: msg.id,
        remove: true,
      }).catch((e) => ({ ok: false, error: e.message }));
      if (res?.conflict) write({ type: 'error', text: __i18nT('v3.bridge.7ced883a') });
      else if (res?.ok === false)
        write({ type: 'error', text: safeStr(res.error || __i18nT('v3.bridge.81b07f4f')) });
      else {
        write({ type: 'note', key, text: __i18nT('v3.bridge.0c2d62ed') });
        if (reloadBabe) await reloadBabe();
      }
      return true;
    }

    case 'babe_reset': {
      const res = await ipc('babe-relationship:edit', {
        revision: Number(msg.revision || 0),
        reset: true,
      }).catch((e) => ({ ok: false, error: e.message }));
      if (res?.conflict) write({ type: 'error', text: __i18nT('v3.bridge.7ced883a') });
      else if (res?.ok === false)
        write({ type: 'error', text: safeStr(res.error || __i18nT('v3.bridge.1fbdfe7d')) });
      else {
        write({ type: 'note', key, text: __i18nT('v3.bridge.6dec1a72') });
        if (reloadBabe) await reloadBabe();
      }
      return true;
    }

    case 'canvas_load': {
      write({
        type: 'canvas_state',
        svg: safeStr(panelsState.canvas.svg || '', 120_000),
        count: Number(panelsState.canvas.count || panelsState.canvas.objects.length || 0),
      });
      return true;
    }

    case 'canvas_clear': {
      panelsState.canvas = { svg: '', count: 0, objects: [] };
      write({ type: 'canvas_state', svg: '', count: 0 });
      return true;
    }

    case 'spreadsheet_load': {
      write({
        type: 'spreadsheet_state',
        sheet: safeStr(panelsState.sheet.sheet || 'Sheet1', 64),
        cells: panelsState.sheet.cells
          .slice(0, 64)
          .map((r) => (Array.isArray(r) ? r.slice(0, 26).map((c) => safeStr(c, 80)) : [])),
      });
      return true;
    }

    case 'spreadsheet_set': {
      const row = Math.max(0, Math.min(63, Number(msg.row || 0)));
      const col = Math.max(0, Math.min(25, Number(msg.col || 0)));
      while (panelsState.sheet.cells.length <= row)
        panelsState.sheet.cells.push(Array(10).fill(''));
      while (panelsState.sheet.cells[row].length <= col) panelsState.sheet.cells[row].push('');
      panelsState.sheet.cells[row][col] = String(msg.value ?? '');
      return handlePanelsOp('spreadsheet_load', msg, ctx);
    }

    case 'spreadsheet_import': {
      const res = await ipc('spreadsheet:importFile', String(msg.path || '')).catch((e) => ({
        ok: false,
        error: e.message,
      }));
      if (res?.ok === false)
        write({ type: 'error', text: safeStr(res.error || __i18nT('v3.bridge.e53f0901')) });
      else {
        const rows = Array.isArray(res?.cells)
          ? res.cells
          : Array.isArray(res?.rows)
            ? res.rows
            : null;
        if (rows) {
          panelsState.sheet.cells = rows
            .slice(0, 64)
            .map((r: any) =>
              Array.isArray(r) ? r.slice(0, 26).map((c: any) => safeStr(c, 80)) : [],
            );
        }
        if (res?.sheetName) panelsState.sheet.sheet = safeStr(res.sheetName, 64);
        write({ type: 'note', key, text: __i18nT('v3.bridge.9d447a9e') });
        await handlePanelsOp('spreadsheet_load', msg, ctx);
      }
      return true;
    }

    case 'spreadsheet_export': {
      const res = await ipc(
        'spreadsheet:exportFile',
        String(msg.path || ''),
        panelsState.sheet.cells,
        panelsState.sheet.sheet || 'Sheet1',
      ).catch((e) => ({ ok: false, error: e.message }));
      if (res?.ok === false)
        write({ type: 'error', text: safeStr(res.error || __i18nT('v3.bridge.2ea48e6a')) });
      else write({ type: 'note', key, text: __i18nT('v3.bridge.e710f5a8') });
      return true;
    }

    case 'codeoss_status': {
      const [ver, st] = await Promise.all([
        ipc('codeoss:status').catch(() => null),
        ipc('resources:components:status').catch(() => null),
      ]);
      const comp = (st?.components || []).find((c: any) =>
        /code.?oss/i.test(String(c.id || c.name || '')),
      );
      write({
        type: 'codeoss_status',
        installed: !!(ver?.installed || comp?.installed),
        downloading: !!comp?.downloading,
        status: safeStr(
          ver?.vscodeVersion ||
            ver?.version ||
            comp?.status ||
            (comp?.installed ? __i18nT('v3.perms.ready') : __i18nT('v3.bridge.6f7dc945')),
        ),
      });
      return true;
    }

    case 'codeoss_install': {
      const opName = msg.cancel ? 'resources:components:cancel' : 'resources:components:download';
      write({ type: 'codeoss_status', downloading: !msg.cancel, installed: false });
      const response = await ipc(opName, 'codeoss').catch((e) => ({ ok: false, error: e.message }));
      if (response?.ok === false) write({ type: 'error', key, text: response.error });
      return handlePanelsOp('codeoss_status', msg, ctx);
    }

    case 'history_export': {
      const res = await ipc(
        'history:get',
        msg.mode || mode,
        msg.id,
        msg.workspace || undefined,
      ).catch(() => null);
      const hist = res?.conversation || res;
      if (!hist) {
        write({ type: 'error', text: __i18nT('v3.bridge.2170eafa') });
        return true;
      }
      const ext = msg.format === 'json' ? 'json' : 'md';
      const content =
        ext === 'json'
          ? JSON.stringify(hist, null, 2)
          : `# ${hist.title || __i18nT('v3.bridge.8d104761')}\n\n` +
            (hist.messages || [])
              .map(
                (m: any) =>
                  `## ${m.role}\n\n${typeof m.content === 'string' ? m.content : JSON.stringify(m.content)}`,
              )
              .join('\n\n---\n\n');
      const dir = path.join(os.homedir(), 'Downloads');
      await fs.mkdir(dir, { recursive: true }).catch(() => {});
      const outFile = path.join(
        dir,
        `cibyp-${String(msg.id || 'chat').replace(/[^a-zA-Z0-9_-]/g, '_')}.${ext}`,
      );
      await fs.writeFile(outFile, content, 'utf8');
      write({ type: 'note', key, text: __i18nT('v3.bridgeFmt.03674297', { p0: outFile }) });
      return true;
    }

    case 'memory_clear_auto': {
      const res = await clearAutoMemories(ipc);
      write({ type: 'note', key, text: __i18nT('v3.bridgeFmt.134d5aea', { p0: res.removed }) });
      return false; // Let bridge reload memory_load afterwards
    }

    case 'ds_approval_respond': {
      await ipc('ds:approvalRespond', { id: msg.id, decision: msg.decision }).catch(() => {});
      return true;
    }

    case 'voice_stt_start': {
      await ipc('voice:stt:start').catch((e) => write({ type: 'error', text: safeStr(e.message) }));
      return true;
    }

    case 'voice_stt_stop': {
      const res = await ipc('voice:stt:stop').catch(() => null);
      write({ type: 'stt_final', text: safeStr(res?.text || res?.transcript || '', 4000) });
      return true;
    }

    case 'tts_speak': {
      await ipc('voice:tts:speak', String(msg.text || '')).catch(() => {});
      return true;
    }

    case 'onboarding_save': {
      const patch: Record<string, any> = { onboardingCompleted: true };
      if (!msg.skip) {
        if (msg.aiName)
          patch.aiPersona = {
            name: String(msg.aiName),
            personality: String(msg.aiPersonality || ''),
          };
        if (msg.userName) patch.userProfile = { name: String(msg.userName) };
        if (msg.model && msg.apiUrl) {
          patch.llm = {
            provider: String(msg.provider || 'openai-compat'),
            apiUrl: String(msg.apiUrl),
            model: String(msg.model),
            ...(msg.apiKey ? { apiKey: String(msg.apiKey) } : {}),
          };
        }
      }
      await ipc('settings:set', patch).catch(() => {});
      write({ type: 'settings_dirty' });
      if (emitView) await emitView();
      return true;
    }

    case 'pending_recovery_action': {
      if (msg.action === 'clear') {
        await ipc('agent:clear-pending-session').catch(() => {});
        write({ type: 'note', key, text: __i18nT('v3.bridge.cfa6ee3b') });
      } else {
        const pending = await ipc('agent:get-pending-session').catch(() => null);
        const items = Array.isArray(pending?.items)
          ? pending.items
          : Array.isArray(pending)
            ? pending
            : pending?.id
              ? [pending]
              : [];
        if (items[0]?.id) {
          await call('openHistory', key, items[0].id).catch(() => {});
          if (emitView) await emitView();
        }
        await ipc('agent:clear-pending-session').catch(() => {});
      }
      return true;
    }

    case 'tray_prefs_save': {
      const patch: Record<string, any> = {};
      if (typeof msg.trayEnabled === 'boolean') patch.trayEnabled = msg.trayEnabled;
      if (msg.closeToTray) patch.closeToTray = String(msg.closeToTray);
      await ipc('settings:set', patch).catch(() => {});
      write({ type: 'tray_prefs', ...patch });
      return true;
    }

    default:
      return false;
  }
}

const gameDefaults: Record<string, number> = {
  flyingFlower: 2,
  sanguosha: 3,
  undercover: 4,
  idiom: 3,
  guessCharacter: 1,
};

function inviteGame(
  st: PanelsState,
  write: (value: Record<string, any>) => void,
  payload: Record<string, any>,
  args: any,
) {
  const [game, message, suggested] = Array.isArray(args)
    ? args
    : [args.game, args.message, args.suggestedAgents];
  if (!Object.hasOwn(gameDefaults, game))
    return { ok: false, error: __i18nT('agent.toolReturn.unknown_game', { game }) };
  const id = String(payload.id ?? require('node:crypto').randomUUID());
  const agentCount = Math.max(1, Math.min(5, Math.trunc(Number(suggested)) || gameDefaults[game]));
  const prompt = {
    type: 'game_invite',
    key: payload.key || '',
    id,
    name: game.toLowerCase(),
    agentCount,
    text: safeStr(
      message ||
        __i18nT('v3.bridgeFmt.be7ac546', { p0: __i18nT('game.' + game.toLowerCase() + '.title') }),
    ),
  };
  return new Promise((resolve) => {
    const timer = setTimeout(() => finishGame(st, { id }, true), 599000);
    timer.unref?.();
    st.invites.set(id, { prompt, resolve, timer, write });
    if (st.invites.size === 1) write(prompt);
  });
}

function finishGame(st: PanelsState, msg: Record<string, any>, cancelled = false) {
  const id = String(msg.id);
  const invite = st.invites.get(id);
  if (!invite) return;
  const first = st.invites.keys().next().value === id;
  if (!first && !cancelled) return;
  st.invites.delete(id);
  clearTimeout(invite.timer);
  const accepted = !cancelled && msg.accepted === true;
  const agentCount = accepted
    ? Math.max(1, Math.min(5, Math.trunc(Number(msg.agentCount)) || invite.prompt.agentCount))
    : 0;
  const launched = accepted && msg.launched === true;
  invite.resolve(
    accepted && !launched
      ? { ok: false, error: __i18nT('agent.toolReturn.game_window_unavailable') }
      : { ok: true, accepted, agentCount, launched },
  );
  if (first) {
    if (cancelled) invite.write({ type: 'game_cancelled', id });
    const next = st.invites.values().next().value;
    if (next) next.write(next.prompt);
  }
}

function cancelGames(st: PanelsState, key?: string) {
  for (const { prompt } of [...st.invites.values()].reverse()) {
    if (!key || prompt.key === key) finishGame(st, prompt, true);
  }
}

function handleDesktopToolCall(
  payload: any,
  write: (value: Record<string, any>) => void,
  panelsState: PanelsState | null = null,
) {
  const st = panelsState || createPanelsState();
  const name =
    payload?.group && payload.method
      ? payload.group + '.' + payload.method
      : String(payload?.name || payload?.tool || '');
  const args = payload?.args || {};
  if (name.startsWith('canvas.')) {
    if (name === 'canvas.clear') {
      st.canvas = { svg: '', count: 0, objects: [] };
    } else if (typeof args.svg === 'string') {
      st.canvas.svg = safeStr(args.svg, 120_000);
      st.canvas.count = Number(args.count || st.canvas.count + 1);
    } else if (args.object || args.shape) {
      st.canvas.objects.push(args.object || args.shape);
      st.canvas.count = st.canvas.objects.length;
    }
    write({ type: 'canvas_state', open: true, svg: st.canvas.svg, count: st.canvas.count });
    return { ok: true, count: st.canvas.count };
  }
  if (name.startsWith('spreadsheet.')) {
    if (args.sheet) st.sheet.sheet = safeStr(args.sheet, 64);
    if (Array.isArray(args.cells)) {
      st.sheet.cells = args.cells
        .slice(0, 64)
        .map((r: any) => (Array.isArray(r) ? r.slice(0, 26).map((c: any) => safeStr(c, 80)) : []));
    } else if (Number.isInteger(args.row) && Number.isInteger(args.col)) {
      const rr = Math.max(0, Math.min(63, args.row));
      const cc = Math.max(0, Math.min(25, args.col));
      while (st.sheet.cells.length <= rr) st.sheet.cells.push(Array(10).fill(''));
      while (st.sheet.cells[rr].length <= cc) st.sheet.cells[rr].push('');
      st.sheet.cells[rr][cc] = safeStr(args.value ?? '', 80);
    }
    write({ type: 'spreadsheet_state', open: true, sheet: st.sheet.sheet, cells: st.sheet.cells });
    return { ok: true, sheet: st.sheet.sheet };
  }
  if (name === 'game.invite') return inviteGame(st, write, payload, args);
  if (name === 'appearance.describe') {
    return { ok: true, mode: 'pure-rust-v3' };
  }
  return { ok: false, error: `Unsupported toolCall: ${name}` };
}

module.exports = {
  createPanelsState,
  clearAutoMemories,
  handlePanelsOp,
  handleDesktopToolCall,
  cancelGames,
  formatTriggerSummary,
};
