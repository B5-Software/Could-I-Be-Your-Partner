/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';

// Pure-Node V3 bridge for desktop tool host, @mentions/#topics, CAS, Canvas,
// Spreadsheet, Babe relationship memories, Tarot, Code search/changes/Code-OSS,
// Chat meta, History export, Voice STT/TTS, Onboarding, and Pending recovery.
// Zero Electron imports; zero secret leakage.

const path = require('node:path');
const fs = require('node:fs/promises');
const os = require('node:os');

function safeStr(v, max = 500) {
  return String(v ?? '').slice(0, max);
}

function createPanelsState() {
  return {
    canvas: { svg: '', count: 0, objects: [] },
    sheet: {
      sheet: 'Sheet1',
      cells: Array.from({ length: 24 }, () => Array(10).fill('')),
    },
  };
}

function sampleCasObjects(objects, xBounds = [-10, 10]) {
  let casMod = null;
  try {
    casMod = require('../shared/cas');
  } catch {
    casMod = null;
  }
  const [xMinRaw, xMaxRaw] = Array.isArray(xBounds) ? xBounds : [-10, 10];
  const xMin = Number.isFinite(Number(xMinRaw)) ? Number(xMinRaw) : -10;
  const xMax = Number.isFinite(Number(xMaxRaw)) && Number(xMaxRaw) > xMin ? Number(xMaxRaw) : xMin + 20;
  return (Array.isArray(objects) ? objects : []).slice(0, 20).map((o) => {
    const out = {
      id: safeStr(o.id || ''),
      kind: safeStr(o.kind || 'function2d'),
      expr: safeStr(o.expr || o.label || ''),
      color: safeStr(o.color || '#4f8cff'),
      points: [],
    };
    if (Array.isArray(o.points) && o.points.length && Array.isArray(o.points[0])) {
      out.points = o.points.slice(0, 200).map((pt) => [Number(pt[0]), Number(pt[1])]);
    } else if (out.kind === 'function2d' && out.expr && casMod?.parse && casMod?.evaluateReal) {
      try {
        const ast = casMod.parse(out.expr);
        const steps = 120;
        for (let i = 0; i <= steps; i++) {
          const x = xMin + (i / steps) * (xMax - xMin);
          const y = casMod.evaluateReal(ast, { [o.varName || 'x']: x });
          if (Number.isFinite(y)) out.points.push([x, y]);
        }
      } catch {
        // Leave points empty for symbolic expressions that cannot be sampled directly.
      }
    }
    return out;
  });
}

function formatTriggerSummary(t) {
  if (!t || typeof t !== 'object') return '';
  if (t.type === 'cron') return `定时 ${t.cron || t.schedule || ''}`;
  if (t.type === 'interval') return `每 ${t.intervalMinutes || t.minutes || '?'} 分钟`;
  if (t.type === 'notification') return `系统通知 ${t.app || ''}`;
  if (t.type === 'http') return `HTTP 信号 ${t.event || t.path || ''}`;
  return String(t.type || '');
}

async function clearAutoMemories(ipc) {
  const snap = await ipc('automatic-memory:list', '').catch(() => ({ items: [], revision: 0 }));
  const items = Array.isArray(snap?.items) ? snap.items : Array.isArray(snap) ? snap : [];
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

async function handlePanelsOp(op, msg, ctx) {
  const { call, write, getKey, getMode, getWorkspace, emitView, reloadBabe } = ctx;
  const panelsState = ctx.panelsState || createPanelsState();
  const ipc = (channel, ...args) => call('ipc:invoke', channel, ...args);
  const key = getKey();
  const mode = getMode();

  switch (op) {
    case 'chat_meta_load': {
      const [budget, noTarot, settings] = await Promise.all([
        ipc('budget:getStatus').catch(() => null),
        ipc('app:is-no-tarot-build').catch(() => false),
        call('getSettings').catch(() => ({})),
      ]);
      const daily = budget?.daily || budget || {};
      const cost = Number(daily.costUSD ?? daily.usedUSD ?? 0);
      const limit = Number(daily.limitUSD ?? settings?.budget?.dailyLimitUSD ?? 0);
      const budgetSummary = limit > 0 ? `$${cost.toFixed(4)} / $${limit.toFixed(2)}` : `$${cost.toFixed(4)}`;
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
      const items = [];
      const push = (k, id, label, detail) => {
        if (items.length >= 24) return;
        if (query && !String(label).toLowerCase().includes(query) && !String(detail).toLowerCase().includes(query)) return;
        items.push({ kind: k, id: safeStr(id, 200), label: safeStr(label, 80), detail: safeStr(detail, 60) });
      };
      if (kind === 'topic') {
        const hist = await call('listHistory', mode || 'chat', ws || undefined).catch(() => []);
        const counts = new Map();
        for (const h of hist || []) {
          for (const t of Array.isArray(h.topics) ? h.topics : []) {
            counts.set(t, (counts.get(t) || 0) + 1);
          }
        }
        for (const [topic, cnt] of counts.entries()) push('topic', topic, `#${topic}`, `${cnt} 次对话`);
      } else {
        if (kind === 'all' || kind === 'file') {
          if (ws) {
            const tree = await ipc('workspace:getFileTree', 2).catch(() => null);
            const walk = (nodes) => {
              for (const n of Array.isArray(nodes) ? nodes : []) {
                if (!n) continue;
                if (n.isDir || n.isDirectory || n.type === 'directory') walk(n.children);
                else push('file', n.path || n.name, n.name || path.basename(n.path || ''), '文件');
              }
            };
            walk(tree?.entries || tree?.items || tree?.tree || tree);
          }
        }
        if (kind === 'all' || kind === 'skill') {
          const sk = await ipc('skills:list').catch(() => []);
          for (const s of sk?.skills || (Array.isArray(sk) ? sk : [])) {
            push('skill', s.id || s.name, s.name || s.id, '技能');
          }
        }
        if (kind === 'all' || kind === 'knowledge') {
          const kn = await ipc('knowledge:search', query).catch(() => []);
          for (const k of kn?.items || kn?.results || (Array.isArray(kn) ? kn : [])) {
            push('knowledge', k.id, k.title || '知识条目', '知识库');
          }
        }
        if (kind === 'all' || kind === 'tool') {
          const mcp = await ipc('mcp:listTools').catch(() => null);
          for (const t of mcp?.tools || []) {
            push('tool', t.name, t.name, 'MCP 工具');
          }
        }
        if (kind === 'all' || kind === 'context') {
          push('context', 'workspace', '当前工作区', ws ? path.basename(ws) : '未选择');
          push('context', 'selection', '当前打开文件', '编辑器上下文');
        }
      }
      write({ type: 'mentions_data', items });
      return true;
    }

    case 'reoptimize_tools': {
      if (key) await call('agentAction', key, 'reoptimizeTools', []).catch(() => {});
      write({ type: 'note', key, text: '已触发工具重新优化' });
      return true;
    }

    case 'babe_memory_edit': {
      const res = await ipc('babe-relationship:edit', {
        revision: Number(msg.revision || 0),
        id: msg.id,
        content: String(msg.content || ''),
      }).catch((e) => ({ ok: false, error: e.message }));
      if (res?.conflict) write({ type: 'error', text: '关系状态已更新，请刷新后重试' });
      else if (res?.ok === false) write({ type: 'error', text: safeStr(res.error || '更新共同回忆失败') });
      else {
        write({ type: 'note', key, text: '已更新共同回忆' });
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
      if (res?.conflict) write({ type: 'error', text: '关系状态已更新，请刷新后重试' });
      else if (res?.ok === false) write({ type: 'error', text: safeStr(res.error || '删除共同回忆失败') });
      else {
        write({ type: 'note', key, text: '已删除共同回忆' });
        if (reloadBabe) await reloadBabe();
      }
      return true;
    }

    case 'babe_reset': {
      const res = await ipc('babe-relationship:edit', {
        revision: Number(msg.revision || 0),
        reset: true,
      }).catch((e) => ({ ok: false, error: e.message }));
      if (res?.conflict) write({ type: 'error', text: '关系状态已更新，请刷新后重试' });
      else if (res?.ok === false) write({ type: 'error', text: safeStr(res.error || '重置关系失败') });
      else {
        write({ type: 'note', key, text: 'Babe 关系状态已重置' });
        if (reloadBabe) await reloadBabe();
      }
      return true;
    }

    case 'cas_load': {
      const res = await ipc('cas:scene', 'get').catch(() => null);
      const snap = res?.snapshot || res || {};
      const vp = snap.viewport2d || {};
      const xBounds = [vp.xMin ?? -10, vp.xMax ?? 10];
      write({
        type: 'cas_state',
        output: safeStr(snap.output || '', 4000),
        steps: safeStr(Array.isArray(snap.history) ? snap.history.map((h) => `${h.input || ''} => ${h.output || ''}`).join('\n') : '', 4000),
        objects: sampleCasObjects(snap.objects, xBounds),
        sliders: Array.isArray(snap.sliders) ? snap.sliders.slice(0, 12) : [],
      });
      return true;
    }

    case 'cas_eval': {
      const res = await ipc('cas:eval', String(msg.expr || ''), {}).catch((e) => ({ ok: false, error: e.message }));
      write({
        type: 'cas_state',
        output: safeStr(res?.error || res?.result || res?.output || JSON.stringify(res || {}), 4000),
        steps: safeStr(Array.isArray(res?.steps) ? res.steps.join('\n') : res?.steps || '', 4000),
      });
      return true;
    }

    case 'cas_plot': {
      const xBounds = Array.isArray(msg.xBounds) ? msg.xBounds : [-10, 10];
      const yBounds = Array.isArray(msg.yBounds) ? msg.yBounds : [-10, 10];
      const res = await ipc('cas:plot', {
        expr: String(msg.expr || ''),
        view: Number(msg.dim) === 3 ? '3d' : '2d',
        viewport2d: { xMin: Number(xBounds[0]), xMax: Number(xBounds[1]), yMin: Number(yBounds[0]), yMax: Number(yBounds[1]) },
      }).catch((e) => ({ ok: false, error: e.message }));
      if (res?.ok === false) {
        write({ type: 'error', text: safeStr(res.error || '绘图失败') });
      } else {
        const objects = sampleCasObjects(res?.objects || [], xBounds);
        write({ type: 'cas_state', objects, output: safeStr(res?.output || `已绘制 ${msg.expr}`) });
      }
      return true;
    }

    case 'cas_clear': {
      await ipc('cas:scene', 'clear', { clearHistory: false }).catch(() => {});
      write({ type: 'cas_state', output: '', steps: '', objects: [], sliders: [] });
      return true;
    }

    case 'cas_delete': {
      await ipc('cas:scene', 'delete', { id: msg.id }).catch(() => {});
      return handlePanelsOp('cas_load', msg, ctx);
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
        cells: panelsState.sheet.cells.slice(0, 64).map((r) => (Array.isArray(r) ? r.slice(0, 26).map((c) => safeStr(c, 80)) : [])),
      });
      return true;
    }

    case 'spreadsheet_set': {
      const row = Math.max(0, Math.min(63, Number(msg.row || 0)));
      const col = Math.max(0, Math.min(25, Number(msg.col || 0)));
      while (panelsState.sheet.cells.length <= row) panelsState.sheet.cells.push(Array(10).fill(''));
      while (panelsState.sheet.cells[row].length <= col) panelsState.sheet.cells[row].push('');
      panelsState.sheet.cells[row][col] = String(msg.value ?? '');
      return handlePanelsOp('spreadsheet_load', msg, ctx);
    }

    case 'spreadsheet_import': {
      const res = await ipc('spreadsheet:importFile', String(msg.path || '')).catch((e) => ({ ok: false, error: e.message }));
      if (res?.ok === false) write({ type: 'error', text: safeStr(res.error || '导入表格失败') });
      else {
        const rows = Array.isArray(res?.cells) ? res.cells : Array.isArray(res?.rows) ? res.rows : null;
        if (rows) {
          panelsState.sheet.cells = rows.slice(0, 64).map((r) => (Array.isArray(r) ? r.slice(0, 26).map((c) => safeStr(c, 80)) : []));
        }
        if (res?.sheetName) panelsState.sheet.sheet = safeStr(res.sheetName, 64);
        write({ type: 'note', key, text: '表格已导入' });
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
      if (res?.ok === false) write({ type: 'error', text: safeStr(res.error || '导出表格失败') });
      else write({ type: 'note', key, text: '表格已导出' });
      return true;
    }

    case 'code_changes_load': {
      const res = await ipc('codeoss:changes', 'list').catch(() => null);
      const list = Array.isArray(res?.changes) ? res.changes : Array.isArray(res) ? res : [];
      write({
        type: 'code_changes',
        items: list.slice(0, 80).map((c) => ({
          id: safeStr(c.id || c.path),
          path: safeStr(c.path || ''),
          status: safeStr(c.status || 'modified'),
          summary: safeStr(c.summary || '', 120),
          diff: safeStr(c.diff || '', 30_000),
        })),
      });
      return true;
    }

    case 'code_change_action': {
      const res = await ipc('codeoss:changes', String(msg.action || 'list'), msg.id).catch((e) => ({ ok: false, error: e.message }));
      if (res?.ok === false) write({ type: 'error', text: safeStr(res.error || '操作失败') });
      return handlePanelsOp('code_changes_load', msg, ctx);
    }

    case 'code_search': {
      const ws = String(msg.workspace || getWorkspace() || '');
      const q = String(msg.query || '');
      const res = await ipc('fs:searchInFiles', ws, q).catch(() => null);
      const hits = Array.isArray(res?.results) ? res.results : Array.isArray(res?.hits) ? res.hits : Array.isArray(res) ? res : [];
      write({
        type: 'code_search_results',
        items: hits.slice(0, 120).map((h) => ({
          path: safeStr(h.path || h.file || ''),
          line: Number(h.line || 1),
          text: safeStr(h.text || h.preview || '', 180),
        })),
      });
      return true;
    }

    case 'code_quick_search': {
      const ws = String(msg.workspace || getWorkspace() || '');
      const q = String(msg.query || '');
      const res = await ipc('fs:localSearch', ws, q).catch(() => null);
      const items = Array.isArray(res?.files) ? res.files : Array.isArray(res?.items) ? res.items : Array.isArray(res) ? res : [];
      write({
        type: 'code_quick_results',
        items: items.slice(0, 40).map((f) => safeStr(typeof f === 'string' ? f : f.path || f.name)),
      });
      return true;
    }

    case 'codeoss_status': {
      const [ver, st] = await Promise.all([
        ipc('codeoss:version').catch(() => null),
        ipc('resources:components:status').catch(() => null),
      ]);
      const comp = (st?.components || []).find((c) => /code.?oss/i.test(String(c.id || c.name || '')));
      write({
        type: 'codeoss_status',
        installed: !!(ver?.installed || typeof ver === 'string' || ver?.version || comp?.installed),
        downloading: !!comp?.downloading,
        status: safeStr(typeof ver === 'string' ? ver : ver?.version || comp?.status || (comp?.installed ? '已就绪' : '未安装')),
      });
      return true;
    }

    case 'codeoss_install': {
      const opName = msg.cancel ? 'resources:components:cancel' : 'resources:components:download';
      await ipc(opName, 'codeoss').catch(() => {});
      return handlePanelsOp('codeoss_status', msg, ctx);
    }

    case 'history_export': {
      const res = await ipc('history:get', msg.mode || mode, msg.id, msg.workspace || undefined).catch(() => null);
      const hist = res?.conversation || res;
      if (!hist) {
        write({ type: 'error', text: '无法读取会话内容' });
        return true;
      }
      const ext = msg.format === 'json' ? 'json' : 'md';
      const content =
        ext === 'json'
          ? JSON.stringify(hist, null, 2)
          : `# ${hist.title || '对话记录'}\n\n` +
            (hist.messages || [])
              .map((m) => `## ${m.role}\n\n${typeof m.content === 'string' ? m.content : JSON.stringify(m.content)}`)
              .join('\n\n---\n\n');
      const dir = path.join(os.homedir(), 'Downloads');
      await fs.mkdir(dir, { recursive: true }).catch(() => {});
      const outFile = path.join(dir, `cibyp-${String(msg.id || 'chat').replace(/[^a-zA-Z0-9_-]/g, '_')}.${ext}`);
      await fs.writeFile(outFile, content, 'utf8');
      write({ type: 'note', key, text: `已导出到 ${outFile}` });
      return true;
    }

    case 'memory_clear_auto': {
      const res = await clearAutoMemories(ipc);
      write({ type: 'note', key, text: `已清空 ${res.removed} 条自动记忆` });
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
      const patch = { onboardingCompleted: true };
      if (!msg.skip) {
        if (msg.aiName) patch.aiPersona = { name: String(msg.aiName), personality: String(msg.aiPersonality || '') };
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
        write({ type: 'note', key, text: '已忽略未完成会话' });
      } else {
        const pending = await ipc('agent:get-pending-session').catch(() => null);
        const items = Array.isArray(pending?.items) ? pending.items : Array.isArray(pending) ? pending : pending?.id ? [pending] : [];
        if (items[0]?.id) {
          await call('openHistory', key, items[0].id).catch(() => {});
          if (emitView) await emitView();
        }
        await ipc('agent:clear-pending-session').catch(() => {});
      }
      return true;
    }

    case 'tray_prefs_save': {
      const patch = {};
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

function handleDesktopToolCall(payload, write, panelsState = null) {
  const st = panelsState || createPanelsState();
  const name = String(payload?.name || payload?.tool || '');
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
      st.sheet.cells = args.cells.slice(0, 64).map((r) => (Array.isArray(r) ? r.slice(0, 26).map((c) => safeStr(c, 80)) : []));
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
  if (name === 'game.invite') {
    write({
      type: 'game_invite',
      id: String(payload?.id || Date.now()),
      name: safeStr(args.game || 'sanguosha'),
      text: safeStr(args.message || `邀请你一起玩 ${args.game || '小游戏'}`),
    });
    return { ok: true };
  }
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
  formatTriggerSummary,
};
