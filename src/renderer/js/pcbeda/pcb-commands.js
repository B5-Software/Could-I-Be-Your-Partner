const _pcbCommandsT = (k, p) => (typeof window !== 'undefined' && typeof window.t === 'function' ? window.t(k, p) : typeof globalThis !== 'undefined' && typeof globalThis.t === 'function' ? globalThis.t(k, p) : typeof require === 'function' ? require('../../../shared/i18n.cjs').t(k, p) : k);
// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 B5-Software
// CIBYP-PCB-EDA - command DSL executor + window.pcb* bridge for main-process/agent driving
(function (global) {
  'use strict';

  const Geo = global.PCBGeo;
  const Model = global.PCBModel;
  const Doc = Model.Doc;
  const fpLib = () => global.PCBFootprints;
  const symLib = () => global.PCBSymbols;
  const Editor = () => global.PCBEditor;
  // i18n helper (aliased as tr to avoid collision with local var `t` = parsed tokens)
  const tr = (typeof global.t === 'function') ? global.t : (k, fb) => fb;

  function parseCmd(line) {
    // tokenize honoring "quoted strings"
    const tokens = [];
    let cur = '', inQ = false;
    for (const ch of String(line)) {
      if (ch === '"') { inQ = !inQ; continue; }
      if (/\s/.test(ch) && !inQ) {
        if (cur) { tokens.push(cur); cur = ''; }
      } else cur += ch;
    }
    if (cur) tokens.push(cur);
    return tokens;
  }

  function parsePt(s) {
    // 严格校验：旧正则接受 "." / "1..2"，parseFloat 出 NaN 并直达 Gerber/DRC（非法几何）
    const m = /^(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)$/.exec(String(s || '').trim());
    if (!m) throw new Error(_pcbCommandsT('js.pcbcommands.7cd8e53f') + s);
    const x = Number(m[1]), y = Number(m[2]);
    if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error(_pcbCommandsT('js.pcbcommands.be21830e') + s);
    return { x, y };
  }

  function ok(data) { return Object.assign({ ok: true }, data || {}); }
  function fail(msg) { return { ok: false, error: msg }; }

  // ---------------------------------------------------------------------------
  // schematic -> pcb synchronization
  // ---------------------------------------------------------------------------
  // 估算封装焊盘包围盒半尺寸（含旋转后范围，用于板内放置校验）
  function _fpHalfSize(fpLib, fpName, params) {
    let hx = 3, hy = 3; // 保守默认（R_0805 约 2×1.25mm）
    try {
      const fp = fpLib.generate(fpName || 'R_0805', params || {});
      if (fp && fp.pads && fp.pads.length) {
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        for (const p of fp.pads) {
          const hw = p.w / 2, hh = p.h / 2;
          minX = Math.min(minX, p.x - hw); maxX = Math.max(maxX, p.x + hw);
          minY = Math.min(minY, p.y - hh); maxY = Math.max(maxY, p.y + hh);
        }
        if (isFinite(minX)) { hx = Math.max((maxX - minX) / 2, 1); hy = Math.max((maxY - minY) / 2, 1); }
      }
    } catch { /* 用保守默认 */ }
    return { hx, hy };
  }

  // 板框内接安全矩形：outline 自身 bbox 向内缩 margin，
  // 而不是 boardBBox（它含焊盘/走线，会扩大边界导致元件出框）
  function _boardSafeArea(board) {
    const M = 4; // 板边安全距离（与 autorouter margin 一致）
    let minX, minY, maxX, maxY;
    if (board.outline.pts && board.outline.pts.length >= 3) {
      minX = maxX = board.outline.pts[0].x;
      minY = maxY = board.outline.pts[0].y;
      for (const p of board.outline.pts) {
        if (p.x < minX) minX = p.x; if (p.x > maxX) maxX = p.x;
        if (p.y < minY) minY = p.y; if (p.y > maxY) maxY = p.y;
      }
    } else {
      return { minX: 0, minY: 0, maxX: 100, maxY: 80, w: 100, h: 80 };
    }
    return { minX: minX + M, minY: minY + M, maxX: maxX - M, maxY: maxY - M, w: maxX - minX, h: maxY - minY };
  }

  // 校验候选点是否在 outline 多边形内（含 45° 斜边的多边形）
  function _pointInsideOutline(board, x, y, halfX, halfY) {
    const pts = board.outline.pts;
    if (!pts || pts.length < 3) return true;
    // 四角都需在 outline 内（保守：整个封装包围盒在板内）
    const corners = [
      [x - halfX, y - halfY], [x + halfX, y - halfY],
      [x + halfX, y + halfY], [x - halfX, y + halfY]
    ];
    for (const [cx, cy] of corners) {
      if (!Geo.pointInPolygon(cx, cy, pts)) return false;
    }
    return true;
  }

  function syncFromSchematic(sheetIdx, boardIdx) {
    const sheet = Doc.sheet(sheetIdx);
    const board = Doc.board(boardIdx);
    Model.Sheet.annotate(sheet);
    const pinNets = Model.Sheet.resolveNets(sheet, symLib());
    let created = 0, updated = 0;
    // 用 outline 内接安全区域排布，避免元件放到板框之外
    const area = _boardSafeArea(board);
    const stepX = 12, stepY = 12;
    let cx = area.minX, cy = area.minY;
    const placed = new Set(); // 已占用的候选点（避免元件重叠）
    for (const sym of sheet.symbols) {
      let comp = board.components.find(c => c.ref === sym.ref);
      const fpName = fpLib().has(sym.footprint) ? sym.footprint : (global.PCBIO ? (global.PCBIO.guessFootprint(sym.footprint, fpLib()) || 'R_0805') : 'R_0805');
      if (!comp) {
        // 找到 outline 内的放置点：逐列扫描，越界换行，全部越界则退回安全区起点
        const { hx, hy } = _fpHalfSize(fpLib(), fpName, sym.fpParams);
        let placedPt = null;
        let guard = 0;
        while (!placedPt && guard < 10000) {
          guard++;
          const key = cx.toFixed(2) + ',' + cy.toFixed(2);
          if (!placed.has(key) && _pointInsideOutline(board, cx, cy, hx, hy)) {
            placed.add(key);
            placedPt = { x: cx, y: cy };
          } else {
            cx += stepX;
            if (cx > area.maxX - stepX / 2) { cx = area.minX; cy += stepY; }
            if (cy > area.maxY) {
              // 整个区域放不下：回退到安全区中心（尽量靠内）
              placedPt = { x: area.minX + (area.maxX - area.minX) / 2, y: area.minY + (area.maxY - area.minY) / 2 };
            }
          }
        }
        if (!placedPt) placedPt = { x: area.minX, y: area.minY };
        comp = Model.Board.addComponent(board, {
          ref: sym.ref, value: sym.value || '', footprint: fpName,
          params: sym.fpParams || {}, x: placedPt.x, y: placedPt.y, rot: 0, side: 'F'
        });
        cx += stepX;
        if (cx > area.maxX - stepX / 2) { cx = area.minX; cy += stepY; }
        created++;
      } else {
        if (sym.value !== undefined) comp.value = sym.value;
        if (fpName && comp.footprint !== fpName) { comp.footprint = fpName; comp.params = sym.fpParams || {}; }
        updated++;
      }
    }
    // 只清理本次网表涉及元件的 padNets：此前清空全部元件，
    // 会把原理图中不存在的元件（安装孔/测试点）的手工网络一起抹掉。
    const syncedRefs = new Set(pinNets.map((pn) => pn.ref));
    for (const comp of board.components) if (syncedRefs.has(comp.ref)) comp.padNets = {};
    for (const pn of pinNets) {
      Model.Board.setPadNet(board, pn.ref, pn.num, pn.net);
    }
    Doc.touch();
    return { created, updated, nets: new Set(pinNets.map(p => p.net)).size };
  }

  // ---------------------------------------------------------------------------
  // executor
  // ---------------------------------------------------------------------------
  // ---------------------------------------------------------------------------
  // 实时 DRC 增量索引（模块级状态）
  // Agent 工具调用 / 命令执行后自动追加 drcDelta
  // ---------------------------------------------------------------------------
  let liveDrcEnabled = true;       // 默认开启实时 DRC
  let drcIndex = null;             // 懒创建
  let lastDelta = null;            // 最近一次增量结果 {added,removed,summary}
  let pendingChangedIds = null;    // 命令执行期间累积的变更 ID（用于增量 DRC）

  function ensureDrcIndex() {
    if (!drcIndex && global.PCBDrcIndex) drcIndex = global.PCBDrcIndex.create();
    return drcIndex;
  }

  // 根据命令+参数+返回值推导 changedIds
  // 返回 null 表示该命令不影响 PCB DRC（如 view/layer/help/sch 等）
  function deriveChangedIds(cmd, args, result) {
    switch (cmd) {
      case 'comp':
        if (args[0] === 'add') return ['comp:' + args[2]];
        if (args[0] === 'net') {
          // 焊盘网络变更：需重算元件自身 + 旧/新网络的 ratsnest
          const ids = ['comp:' + args[1]];
          if (result && result.newNet) ids.push('net:' + result.newNet);
          if (result && result.oldNet && result.oldNet !== result.newNet) ids.push('net:' + result.oldNet);
          return ids;
        }
        if (['move', 'rot', 'side', 'value', 'flip'].includes(args[0])) return ['comp:' + args[1]];
        if (args[0] === 'del') return ['board'];
        if (args[0] === 'list' || args[0] === 'pads') return null;
        return ['board'];
      case 'trace': return ['trace:' + (result && result.id || 'last')];
      case 'via': return ['via:' + (result && result.id || 'last')];
      case 'zone': return ['board']; // 铺铜不参与 DRC 直接检查，保守全量
      case 'silk': return ['silk:' + (result && result.id || 'last')];
      case 'clear': return ['board'];
      case 'del': return ['board'];
      case 'autoroute': return ['board'];
      case 'rules': return args[0] === 'set' ? ['rules'] : null;
      case 'stackup': return ['board'];
      case 'new': return ['board'];
      case 'board': return ['board'];
      case 'undo': case 'redo': return ['board'];
      case 'view': case 'layer': case 'fit': case 'mode': case 'footprints':
      case 'symbols': case 'info': case 'state': case 'help': case 'erc':
      case 'drc': return null;
      case 'sch': return null; // 原理图阶段不影响 PCB DRC
      default: return null;
    }
  }

  // 执行命令后追加 DRC 增量
  function attachDrcDelta(cmd, args, result) {
    if (!result || !result.ok) return result;
    if (!liveDrcEnabled) return result;
    if (!Editor() || Editor().mode !== 'pcb') return result;
    const idx = ensureDrcIndex();
    if (!idx) return result;
    const changedIds = deriveChangedIds(cmd, args, result);
    if (!changedIds) return result;
    try {
      const drcRes = idx.runIncremental(Doc.board(), fpLib(), changedIds);
      Editor().drcMarkers = drcRes.all;
      Editor().refresh();
      lastDelta = {
        added: drcRes.added.slice(0, 50),
        removed: drcRes.removed.slice(0, 50),
        summary: drcRes.summary
      };
      result.drcDelta = lastDelta;
    } catch (e) {
      // 静默失败：不能让 DRC 错误阻塞命令
      result.drcDeltaError = e.message;
    }
    return result;
  }

  const Executor = {
    execute(line) {
      const t = parseCmd(line);
      if (!t.length) return fail(tr('eda.cmd.err.empty', _pcbCommandsT('eda.cmd.err.empty')));
      const cmd = t[0].toLowerCase();
      const args = t.slice(1);
      let result;
      try {
        result = this._dispatch(cmd, args);
      } catch (e) {
        return fail(e.message);
      }
      // async 命令（如 autoroute --async）返回 Promise：直接透传，由调用方 await
      if (result && typeof result.then === 'function') {
        return result.then((r) => {
          if (liveDrcEnabled && r && r.ok) return attachDrcDelta(cmd, args, r);
          return r;
        }).catch((e) => fail(e.message));
      }
      // 实时 DRC：追加 drcDelta
      if (liveDrcEnabled && result && result.ok) {
        result = attachDrcDelta(cmd, args, result);
      }
      return result;
    },

    _dispatch(cmd, args) {
      switch (cmd) {
        case 'help': return ok({ help: getHelpText() });
        case 'new': {
          Doc.reset(args[0] || 'Untitled', parseFloat(args[1]) || 100, parseFloat(args[2]) || 80, parseInt(args[3], 10) || 2);
          this._ui();
          return ok({ name: Doc.project.name });
        }
        case 'board': return this._board(args);
        case 'rules': return this._rules(args);
        case 'stackup': return this._stackup(args);
        case 'comp': return this._comp(args);
        case 'net': return this._net(args);
        case 'trace': return this._trace(args);
        case 'via': return this._via(args);
        case 'zone': return this._zone(args);
        case 'silk': return this._silk(args);
        case 'sch': return this._sch(args);
        case 'layer': return this._layer(args);
        case 'view': return this._view(args);
        case 'flow': return ok({ flow: getDesignFlowGuide() });
        case 'drc': return this._drc(args);
        case 'erc': {
          const errs = global.PcbErc.run(Doc.sheet(), symLib());
          if (Editor()) { Editor().ercMarkers = errs; Editor().refresh(); }
          return ok({ count: errs.length, errors: errs.slice(0, 200) });
        }
        case 'autoroute': return this._autoroute(args);
        case 'clear': {
          if (!args.length) {
            return ok({
              usage: tr('eda.cmd.clear.usage', _pcbCommandsT('eda.cmd.clear.usage')),
              options: [
                tr('eda.cmd.clear.routes', _pcbCommandsT('eda.cmd.clear.routes')),
                tr('eda.cmd.clear.traces', _pcbCommandsT('eda.cmd.clear.traces')),
                tr('eda.cmd.clear.silk', _pcbCommandsT('eda.cmd.clear.silk')),
                tr('eda.cmd.clear.zones', _pcbCommandsT('eda.cmd.clear.zones')),
                tr('eda.cmd.clear.all', _pcbCommandsT('eda.cmd.clear.all')),
                tr('eda.cmd.clear.tip', _pcbCommandsT('eda.cmd.clear.tip'))
              ]
            });
          }
          const sub = args[0].toLowerCase();
          if (sub === 'routes' || sub === 'traces') {
            Doc.snapshot();
            const b = Doc.board();
            const net = args[1];
            const nT = b.traces.length, nV = b.vias.length;
            b.traces = net ? b.traces.filter(t => t.net !== net) : [];
            b.vias = net ? b.vias.filter(v => v.net !== net) : [];
            Doc.touch(); this._ui();
            return ok({ removedTraces: net ? nT - b.traces.length : nT, removedVias: net ? nV - b.vias.length : nV });
          }
          if (sub === 'silk') {
            Doc.snapshot();
            const b = Doc.board();
            const n = b.silkscreen.length;
            b.silkscreen = [];
            Doc.touch(); this._ui();
            return ok({ removedSilks: n });
          }
          if (sub === 'zones') {
            Doc.snapshot();
            const b = Doc.board();
            const n = b.zones.length;
            b.zones = [];
            Doc.touch(); this._ui();
            return ok({ removedZones: n });
          }
          if (sub === 'all') {
            Doc.snapshot();
            const b = Doc.board();
            b.components = []; b.traces = []; b.vias = []; b.zones = []; b.silkscreen = []; b.keepouts = [];
            Doc.touch(); this._ui();
            return ok({});
          }
          return fail(tr('eda.cmd.err.clearUnknown', _pcbCommandsT('eda.cmd.err.clearUnknown'), { arg: args[0] }));
        }
        case 'del': {
          Doc.snapshot();
          const b = Doc.board();
          const id = args[1];
          const lists = { trace: b.traces, via: b.vias, zone: b.zones, silk: b.silkscreen };
          const arr = lists[args[0]];
          if (!arr) { Doc._undo.pop(); return fail(tr('eda.cmd.usage.del', _pcbCommandsT('eda.cmd.usage.del'))); }
          if (id === 'last') {
            if (!arr.length) { Doc._undo.pop(); return fail(tr('eda.cmd.err.noDelObj', _pcbCommandsT('eda.cmd.err.noDelObj'))); }
            const removed = arr.pop();
            Doc.touch(); this._ui();
            return ok({ removed: removed.id });
          }
          const i = arr.findIndex(o => o.id === id);
          if (i < 0) { Doc._undo.pop(); return fail(tr('eda.cmd.err.objNotFound', _pcbCommandsT('eda.cmd.err.objNotFound'), { id })); }
          arr.splice(i, 1);
          Doc.touch(); this._ui();
          return ok({});
        }
        case 'info':
        case 'state': return this._state();
        case 'mode': {
          if (Editor() && ['sch', 'pcb', '3d'].includes(args[0])) Editor().setMode(args[0]);
          return ok({ mode: args[0] });
        }
        case 'footprints': return ok({ footprints: fpLib().list() });
        case 'symbols': return ok({ symbols: symLib().list() });
        case 'fit': if (Editor()) Editor().fitView(); return ok({});
        case 'undo': return ok({ done: Doc.undo() });
        case 'redo': return ok({ done: Doc.redo() });
        default: return fail(tr('eda.cmd.err.unknown', _pcbCommandsT('eda.cmd.err.unknown'), { cmd }));
      }
    },

    _ui() {
      const E = Editor();
      if (E) { E.refresh(); E.panel(); }
    },

    _board(args) {
      const b = Doc.board();
      const sub = (args[0] || '').toLowerCase();
      if (sub === 'size') {
        Doc.snapshot();
        const w = parseFloat(args[1]) || 100, h = parseFloat(args[2]) || 80;
        b.outline = { pts: [{ x: 0, y: 0 }, { x: w, y: 0 }, { x: w, y: h }, { x: 0, y: h }], closed: true };
        Doc.touch(); this._ui();
        return ok({ width: w, height: h });
      }
      if (sub === 'outline') {
        const pts = args.slice(1).map(parsePt).filter(Boolean);
        if (pts.length < 3) return fail(tr('eda.cmd.err.need3VertsBoard', _pcbCommandsT('eda.cmd.err.need3VertsBoard')));
        Doc.snapshot();
        b.outline = { pts, closed: true };
        Doc.touch(); this._ui();
        return ok({ points: pts.length });
      }
      if (sub === 'name') {
        b.name = args.slice(1).join(' ') || b.name;
        Doc.touch();
        return ok({ name: b.name });
      }
      return fail(tr('eda.cmd.usage.board', _pcbCommandsT('eda.cmd.usage.board')));
    },

    _rules(args) {
      const b = Doc.board();
      if (args[0] === 'list' || !args.length) return ok({ rules: b.designRules });
      if (args[0] === 'set') {
        const key = args[1], val = parseFloat(args[2]);
        if (!(key in b.designRules)) return fail(tr('eda.cmd.err.unknownRule', _pcbCommandsT('eda.cmd.err.unknownRule'), { key }));
        if (isNaN(val)) return fail(tr('eda.cmd.err.ruleNotNum', _pcbCommandsT('eda.cmd.err.ruleNotNum')));
        Doc.snapshot();
        b.designRules[key] = val;
        Doc.touch();
        return ok({ rules: b.designRules });
      }
      return fail(tr('eda.cmd.usage.rules', _pcbCommandsT('eda.cmd.usage.rules')));
    },

    _stackup(args) {
      const b = Doc.board();
      if (args[0] === 'layers') {
        const n = parseInt(args[1], 10);
        if (!n || n < 1 || n > 16) return fail(tr('eda.cmd.err.layerRange', _pcbCommandsT('eda.cmd.err.layerRange')));
        Doc.snapshot();
        b.stackup = Model.defaultStackup(n);
        Doc.touch(); this._ui();
        return ok({ layers: n });
      }
      if (args[0] === 'thickness') {
        const t = parseFloat(args[1]);
        if (!t) return fail(tr('eda.cmd.usage.stackupThickness', _pcbCommandsT('eda.cmd.usage.stackupThickness')));
        Doc.snapshot();
        b.stackup.boardThickness = t;
        Doc.touch();
        return ok({ thickness: t });
      }
      return ok({ stackup: b.stackup });
    },

    _comp(args) {
      const b = Doc.board();
      const sub = (args[0] || '').toLowerCase();
      if (sub === 'add') {
        // comp add <footprint> <ref> <x> <y> [rot] [side] [k=v ...]
        const fp = args[1];
        if (!fpLib().has(fp)) return fail(tr('eda.cmd.err.unknownFp', _pcbCommandsT('eda.cmd.err.unknownFp'), { fp }));
        const ref = args[2];
        if (!ref) return fail(tr('eda.cmd.err.needRef', _pcbCommandsT('eda.cmd.err.needRef')));
        if (b.components.some(c => c.ref === ref)) return fail(tr('eda.cmd.err.refExists', _pcbCommandsT('eda.cmd.err.refExists'), { ref }));
        const x = parseFloat(args[3]) || 0, y = parseFloat(args[4]) || 0;
        const rot = parseFloat(args[5]) || 0;
        const side = (args[6] || 'F').toUpperCase().startsWith('B') ? 'B' : 'F';
        const params = {};
        for (const kv of args.slice(7)) {
          const m = /^(\w+)=([\w.\-#]+)$/.exec(kv);
          if (m) params[m[1]] = isNaN(Number(m[2])) ? m[2] : Number(m[2]);
        }
        Doc.snapshot();
        const c = Model.Board.addComponent(b, { ref, footprint: fp, params, x, y, rot, side });
        Doc.touch(); this._ui();
        // 返回完整 pad 全局坐标（让 Agent 立即知道每个 pad 的位置，便于布线）
        const pads = Model.Board.allPads(b, fpLib()).filter(p => p.ref === ref)
          .map(p => ({ num: p.num, x: p.x, y: p.y, w: p.w, h: p.h, net: p.net || '', side: p.side }));
        return ok({ id: c.id, ref, x, y, rot, side, pads });
      }
      if (sub === 'move') {
        const c = Model.Board.findComponent(b, args[1]);
        if (!c) return fail(tr('eda.cmd.err.compNotFound', _pcbCommandsT('eda.cmd.err.compNotFound'), { ref: args[1] }));
        Doc.snapshot();
        c.x = parseFloat(args[2]) || 0; c.y = parseFloat(args[3]) || 0;
        Doc.touch(); this._ui();
        return ok({});
      }
      if (sub === 'rot') {
        const c = Model.Board.findComponent(b, args[1]);
        if (!c) return fail(tr('eda.cmd.err.compNotFound', _pcbCommandsT('eda.cmd.err.compNotFound'), { ref: args[1] }));
        Doc.snapshot();
        c.rot = ((parseFloat(args[2]) || 0) + 360) % 360;
        Doc.touch(); this._ui();
        return ok({});
      }
      if (sub === 'side') {
        const c = Model.Board.findComponent(b, args[1]);
        if (!c) return fail(tr('eda.cmd.err.compNotFound', _pcbCommandsT('eda.cmd.err.compNotFound'), { ref: args[1] }));
        Doc.snapshot();
        c.side = (args[2] || 'F').toUpperCase().startsWith('B') ? 'B' : 'F';
        Doc.touch(); this._ui();
        return ok({ ref: c.ref, side: c.side });
      }
      if (sub === 'flip') {
        // 翻转元件到另一面（F↔B，KiCad/Altium 的 F 快捷键）
        const c = Model.Board.findComponent(b, args[1]);
        if (!c) return fail(tr('eda.cmd.err.compNotFound', _pcbCommandsT('eda.cmd.err.compNotFound'), { ref: args[1] }));
        Doc.snapshot();
        const newSide = Model.Board.flipComponentSide(b, args[1]);
        Doc.touch(); this._ui();
        return ok({ ref: c.ref, side: newSide });
      }
      if (sub === 'value') {
        const c = Model.Board.findComponent(b, args[1]);
        if (!c) return fail(tr('eda.cmd.err.compNotFound', _pcbCommandsT('eda.cmd.err.compNotFound'), { ref: args[1] }));
        Doc.snapshot();
        c.value = args.slice(2).join(' ');
        Doc.touch(); this._ui();
        return ok({});
      }
      if (sub === 'del') {
        Doc.snapshot();
        if (!Model.Board.deleteComponent(b, args[1])) { Doc._undo.pop(); return fail(tr('eda.cmd.err.compNotFound', _pcbCommandsT('eda.cmd.err.compNotFound'), { ref: args[1] })); }
        Doc.touch(); this._ui();
        return ok({});
      }
      if (sub === 'list') {
        // 返回每个 component 的中心坐标 + 所有 pad 全局坐标（含 rot/side 变换后）
        // Agent 据此可直接画 trace 而无需查阅封装库定义
        const allPads = Model.Board.allPads(b, fpLib());
        return ok({
          components: b.components.map(c => {
            const pads = allPads.filter(p => p.ref === c.ref)
              .map(p => ({ num: p.num, x: p.x, y: p.y, w: p.w, h: p.h, net: p.net || '', side: p.side }));
            return {
              ref: c.ref, value: c.value, footprint: c.footprint,
              x: c.x, y: c.y, rot: c.rot, side: c.side, pads
            };
          })
        });
      }
      if (sub === 'pads') {
        // comp pads <ref> — 返回指定 component 的所有 pad 全局坐标
        const ref = args[1];
        if (!ref) return fail(tr('eda.cmd.usage.compPads', _pcbCommandsT('eda.cmd.usage.compPads')));
        const c = Model.Board.findComponent(b, ref);
        if (!c) return fail(tr('eda.cmd.err.compNotFound', _pcbCommandsT('eda.cmd.err.compNotFound'), { ref }));
        const pads = Model.Board.allPads(b, fpLib()).filter(p => p.ref === ref)
          .map(p => ({ num: p.num, x: p.x, y: p.y, w: p.w, h: p.h, drill: p.drill, net: p.net || '', side: p.side }));
        return ok({ ref, x: c.x, y: c.y, rot: c.rot, side: c.side, pads });
      }
      if (sub === 'net') {
        // comp net <ref> <pad> <net>
        const c = Model.Board.findComponent(b, args[1]);
        const oldNet = (c && c.padNets) ? (c.padNets[String(args[2])] || '') : '';
        if (!Model.Board.setPadNet(b, args[1], args[2], args[3] || '')) return fail(tr('eda.cmd.err.compNotFound', _pcbCommandsT('eda.cmd.err.compNotFound'), { ref: args[1] }));
        Doc.touch(); this._ui();
        // 返回 oldNet/newNet 供增量 DRC 推导变更网络（ratsnest 需重算新旧网络）
        return ok({ ref: args[1], pad: args[2], oldNet: oldNet, newNet: args[3] || '' });
      }
      return fail(tr('eda.cmd.usage.comp', _pcbCommandsT('eda.cmd.usage.comp')));
    },

    _net(args) {
      const b = Doc.board();
      if (args[0] === 'list') return ok({ nets: Model.Board.netNames(b, fpLib()) });
      if (args[0] === 'rename') {
        const oldN = args[1], newN = args[2];
        if (!oldN || !newN) return fail(tr('eda.cmd.usage.netRename', _pcbCommandsT('eda.cmd.usage.netRename')));
        Doc.snapshot();
        for (const c of b.components) {
          for (const k of Object.keys(c.padNets || {})) if (c.padNets[k] === oldN) c.padNets[k] = newN;
        }
        for (const t of b.traces) if (t.net === oldN) t.net = newN;
        for (const v of b.vias) if (v.net === oldN) v.net = newN;
        for (const z of b.zones) if (z.net === oldN) z.net = newN;
        Doc.touch(); this._ui();
        return ok({});
      }
      return fail(tr('eda.cmd.usage.net', _pcbCommandsT('eda.cmd.usage.net')));
    },

    _trace(args) {
      // trace <net> <layer> <width> x1,y1 x2,y2 ...
      const net = args[0] || '';
      const layer = args[1] || 'F.Cu';
      if (!Model.Board.copperLayerIds(Doc.board()).includes(layer)) return fail(tr('eda.cmd.err.unknownCopper', _pcbCommandsT('eda.cmd.err.unknownCopper'), { layer }));
      const width = parseFloat(args[2]) || Doc.board().designRules.defaultTraceWidth;
      const pts = args.slice(3).map(parsePt).filter(Boolean);
      if (pts.length < 2) return fail(tr('eda.cmd.err.need2PtsTrace', _pcbCommandsT('eda.cmd.err.need2PtsTrace')));
      Doc.snapshot();
      const t = Model.Board.addTrace(Doc.board(), { net, layer, width, pts });
      Doc.touch(); this._ui();
      return ok({ id: t.id });
    },

    _via(args) {
      // via <net> <x> <y> [drill] [diameter]
      const net = args[0] || '';
      const x = parseFloat(args[1]), y = parseFloat(args[2]);
      if (isNaN(x) || isNaN(y)) return fail(tr('eda.cmd.usage.via', _pcbCommandsT('eda.cmd.usage.via')));
      const b = Doc.board();
      Doc.snapshot();
      const v = Model.Board.addVia(b, {
        net, x, y,
        drill: parseFloat(args[3]) || b.designRules.defaultViaDrill,
        diameter: parseFloat(args[4]) || b.designRules.defaultViaDiameter
      });
      Doc.touch(); this._ui();
      return ok({ id: v.id });
    },

    _zone(args) {
      // zone <net> <layer> x1,y1 x2,y2 ... [--clearance n] [--thermal n]
      const net = args[0] || '';
      const layer = args[1] || 'F.Cu';
      const rest = args.slice(2);
      const pts = [];
      let clearance, thermal;
      for (let i = 0; i < rest.length; i++) {
        if (rest[i] === '--clearance') { clearance = parseFloat(rest[++i]); continue; }
        if (rest[i] === '--thermal') { thermal = parseFloat(rest[++i]); continue; }
        const p = parsePt(rest[i]);
        if (p) pts.push(p);
      }
      if (pts.length < 3) return fail(tr('eda.cmd.err.need3Verts', _pcbCommandsT('eda.cmd.err.need3Verts')));
      const b = Doc.board();
      Doc.snapshot();
      const z = Model.Board.addZone(b, {
        net, layer, pts,
        clearance: isNaN(clearance) ? b.designRules.zoneClearance : clearance,
        thermalWidth: isNaN(thermal) ? b.designRules.zoneThermalWidth : thermal
      });
      Doc.touch(); this._ui();
      return ok({ id: z.id });
    },

    _silk(args) {
      const b = Doc.board();
      const side = 'F';
      const sub = (args[0] || '').toLowerCase();
      Doc.snapshot();
      if (sub === 'line') {
        const a = parsePt(args[1]), c = parsePt(args[2]);
        if (!a || !c) { Doc._undo.pop(); return fail(tr('eda.cmd.usage.silkLine', _pcbCommandsT('eda.cmd.usage.silkLine'))); }
        Model.Board.addSilk(b, { side: (args[3] || 'F').toUpperCase().startsWith('B') ? 'B' : 'F', kind: 'line', pts: [a, c], width: 0.15 });
      } else if (sub === 'rect') {
        const a = parsePt(args[1]), c = parsePt(args[2]);
        if (!a || !c) { Doc._undo.pop(); return fail(tr('eda.cmd.usage.silkRect', _pcbCommandsT('eda.cmd.usage.silkRect'))); }
        Model.Board.addSilk(b, { side: (args[3] || 'F').toUpperCase().startsWith('B') ? 'B' : 'F', kind: 'rect', x: a.x, y: a.y, w: c.x - a.x, h: c.y - a.y });
      } else if (sub === 'circle') {
        const a = parsePt(args[1]), r = parseFloat(args[2]);
        if (!a || !r) { Doc._undo.pop(); return fail(tr('eda.cmd.usage.silkCircle', _pcbCommandsT('eda.cmd.usage.silkCircle'))); }
        Model.Board.addSilk(b, { side: (args[3] || 'F').toUpperCase().startsWith('B') ? 'B' : 'F', kind: 'circle', x: a.x, y: a.y, r });
      } else if (sub === 'text') {
        const a = parsePt(args[args.length - 1]);
        const text = args.slice(1, args.length - 1).join(' ');
        if (!a || !text) { Doc._undo.pop(); return fail(tr('eda.cmd.usage.silkText', _pcbCommandsT('eda.cmd.usage.silkText'))); }
        Model.Board.addSilk(b, { side, kind: 'text', x: a.x, y: a.y, text, size: 1.2, rot: 0 });
      } else {
        Doc._undo.pop();
        return fail(tr('eda.cmd.usage.silk', _pcbCommandsT('eda.cmd.usage.silk')));
      }
      Doc.touch(); this._ui();
      return ok({});
    },

    _sch(args) {
      const s = Doc.sheet();
      const sub = (args[0] || '').toLowerCase();
      if (sub === 'sym') {
        // sch sym <lib> <x> <y> [rot] [--ref R1] [--value 10k] [--fp R_0805]
        const lib = args[1];
        if (!symLib().has(lib)) return fail(tr('eda.cmd.err.unknownSym', _pcbCommandsT('eda.cmd.err.unknownSym'), { lib }));
        const x = parseFloat(args[2]) || 0, y = parseFloat(args[3]) || 0;
        const rot = parseFloat(args[4]) || 0;
        let ref = null, value = '', fp = null, symParams = null;
        for (let i = 5; i < args.length; i++) {
          if (args[i] === '--ref') ref = args[++i];
          else if (args[i] === '--value') value = args[++i];
          else if (args[i] === '--fp') fp = args[++i];
          else if (args[i] === '--pins') symParams = { pins: parseInt(args[++i], 10) || 4 };
          else if (args[i] === '--left' || args[i] === '--right') {
            symParams = symParams || {};
            symParams[args[i].slice(2)] = args[++i].split(',').map(z => z.trim()).filter(Boolean);
          }
        }
        Doc.snapshot();
        if (!ref) {
          let n = 1;
          const prefix = (symLib().get(lib, symParams) || {}).refPrefix || 'U';
          const used = new Set(s.symbols.map(z => z.ref));
          while (used.has(prefix + n)) n++;
          ref = prefix + n;
        }
        const sym = {
          id: Model.nextId('sym'), lib, ref, value,
          footprint: fp || symLib().defaultFootprint(lib, symParams),
          symParams, x, y, rot, mirror: false, fields: {}
        };
        s.symbols.push(sym);
        Doc.touch(); this._ui();
        // 返回完整 pin 全局坐标（让 Agent 立即知道每个 pin 的位置，便于连线）
        const pins = Model.Sheet.symbolPins(s, symLib()).filter(p => p.ref === ref)
          .map(p => ({ num: p.num, name: p.name, x: p.x, y: p.y }));
        return ok({ id: sym.id, ref, x, y, rot, pins });
      }
      if (sub === 'wire') {
        const pts = args.slice(1).map(parsePt).filter(Boolean);
        if (pts.length < 2) return fail(tr('eda.cmd.err.need2Pts', _pcbCommandsT('eda.cmd.err.need2Pts')));
        Doc.snapshot();
        s.wires.push({ id: Model.nextId('w'), pts });
        Doc.touch(); this._ui();
        return ok({});
      }
      if (sub === 'label') {
        const p = parsePt(args[args.length - 1]);
        const text = args.slice(1, args.length - 1).join(' ');
        if (!p || !text) return fail(tr('eda.cmd.usage.schLabel', _pcbCommandsT('eda.cmd.usage.schLabel')));
        Doc.snapshot();
        s.labels.push({ id: Model.nextId('lb'), x: p.x, y: p.y, text, rot: 0 });
        Doc.touch(); this._ui();
        return ok({});
      }
      if (sub === 'power') {
        const ptype = args[1] || 'GND';
        const p = parsePt(args[2]);
        if (!p) return fail(tr('eda.cmd.usage.schPower', _pcbCommandsT('eda.cmd.usage.schPower')));
        Doc.snapshot();
        s.powerSymbols.push({ id: Model.nextId('pw'), x: p.x, y: p.y, ptype, rot: 0 });
        Doc.touch(); this._ui();
        return ok({});
      }
      if (sub === 'junction') {
        const p = parsePt(args[1]);
        if (!p) return fail(tr('eda.cmd.usage.schJunction', _pcbCommandsT('eda.cmd.usage.schJunction')));
        Doc.snapshot();
        s.junctions.push({ id: Model.nextId('jn'), x: p.x, y: p.y });
        Doc.touch(); this._ui();
        return ok({});
      }
      if (sub === 'noconnect') {
        const p = parsePt(args[1]);
        if (!p) return fail(tr('eda.cmd.usage.schNoconnect', _pcbCommandsT('eda.cmd.usage.schNoconnect')));
        Doc.snapshot();
        s.noConnects.push({ id: Model.nextId('nc'), x: p.x, y: p.y });
        Doc.touch(); this._ui();
        return ok({});
      }
      if (sub === 'value') {
        const sym = s.symbols.find(z => z.ref === args[1]);
        if (!sym) return fail(tr('eda.cmd.err.symNotFound', _pcbCommandsT('eda.cmd.err.symNotFound'), { ref: args[1] }));
        Doc.snapshot();
        sym.value = args.slice(2).join(' ');
        Doc.touch(); this._ui();
        return ok({});
      }
      if (sub === 'fp') {
        const sym = s.symbols.find(z => z.ref === args[1]);
        if (!sym) return fail(tr('eda.cmd.err.symNotFound', _pcbCommandsT('eda.cmd.err.symNotFound'), { ref: args[1] }));
        if (!fpLib().has(args[2])) return fail(tr('eda.cmd.err.unknownFpShort', _pcbCommandsT('eda.cmd.err.unknownFpShort'), { fp: args[2] }));
        Doc.snapshot();
        sym.footprint = args[2];
        Doc.touch(); this._ui();
        return ok({});
      }
      if (sub === 'del') {
        const i = s.symbols.findIndex(z => z.ref === args[1]);
        if (i < 0) return fail(tr('eda.cmd.err.symNotFound', _pcbCommandsT('eda.cmd.err.symNotFound'), { ref: args[1] }));
        Doc.snapshot();
        s.symbols.splice(i, 1);
        Doc.touch(); this._ui();
        return ok({});
      }
      if (sub === 'annotate') {
        Doc.snapshot();
        const n = Model.Sheet.annotate(s);
        Doc.touch(); this._ui();
        return ok({ annotated: n });
      }
      if (sub === 'list') {
        // 返回每个 symbol 的中心坐标 + 所有 pin 全局坐标（含 mirror/rot 变换后）
        // Agent 据此可直接画 wire 而无需查阅符号库定义
        const allPins = Model.Sheet.symbolPins(s, symLib());
        return ok({
          symbols: s.symbols.map(z => {
            const pins = allPins.filter(p => p.ref === z.ref)
              .map(p => ({ num: p.num, name: p.name, x: p.x, y: p.y }));
            return {
              ref: z.ref, lib: z.lib, value: z.value, footprint: z.footprint,
              x: z.x, y: z.y, rot: z.rot || 0, mirror: !!z.mirror, pins
            };
          })
        });
      }
      if (sub === 'pins') {
        // sch pins <ref> — 返回指定 symbol 的所有 pin 全局坐标
        const ref = args[1];
        if (!ref) return fail(tr('eda.cmd.usage.schPins', _pcbCommandsT('eda.cmd.usage.schPins')));
        const sym = s.symbols.find(z => z.ref === ref);
        if (!sym) return fail(tr('eda.cmd.err.symNotFound', _pcbCommandsT('eda.cmd.err.symNotFound'), { ref }));
        const pins = Model.Sheet.symbolPins(s, symLib()).filter(p => p.ref === ref)
          .map(p => ({ num: p.num, name: p.name, x: p.x, y: p.y }));
        return ok({ ref, x: sym.x, y: sym.y, rot: sym.rot || 0, mirror: !!sym.mirror, pins });
      }
      if (sub === 'nets') {
        return ok({ pinNets: Model.Sheet.resolveNets(s, symLib()) });
      }
      if (sub === 'sync') {
        Doc.snapshot();
        const r = syncFromSchematic();
        this._ui();
        return ok(r);
      }
      return fail(tr('eda.cmd.usage.sch', _pcbCommandsT('eda.cmd.usage.sch')));
    },

    _state() {
      const b = Doc.board();
      const s = Doc.sheet();
      return ok({
        project: Doc.project.name,
        modified: Doc.modified,
        filePath: Doc.filePath,
        board: Model.Board.stats(b, fpLib()),
        // Bug 11 修复：增加 bbox 使 Agent 能获取与 comp list 一致的坐标基准
        bbox: Model.Board.boardBBox(b, fpLib()),
        schematic: { symbols: s.symbols.length, wires: s.wires.length, labels: s.labels.length },
        sheets: Doc.project.schematics.length,
        boards: Doc.project.boards.length,
        layers: Model.Board.copperLayerIds(b),
        designRules: b.designRules,
        stackup: b.stackup,
        outline: b.outline,
        view: (Editor() && global.PCBRender) ? (global.PCBRender.viewFromBottom ? 'bottom' : 'top') : 'top',
        liveDrc: liveDrcEnabled
      });
    },

    // 视图方向：top|bottom|toggle（工业标准 KiCad/Altium V+B）
    _view(args) {
      const E = Editor();
      if (!E || !global.PCBRender) return fail(tr('eda.cmd.err.viewUnavailable', _pcbCommandsT('eda.cmd.err.viewUnavailable')));
      const side = (args[0] || 'toggle').toLowerCase();
      if (!['top', 'bottom', 'toggle'].includes(side)) return fail(tr('eda.cmd.usage.view', _pcbCommandsT('eda.cmd.usage.view')));
      const newSide = E.setView(side);
      return ok({ view: newSide });
    },

    // 层管理：list / vis <id> on|off / active <id>
    _layer(args) {
      const E = Editor();
      const b = Doc.board();
      const sub = (args[0] || 'list').toLowerCase();
      if (sub === 'list') {
        const layerIds = Model.Board.copperLayerIds(b);
        return ok({
          copperLayers: layerIds.map(id => ({ id, visible: (E ? E.layerVisibility[id] : undefined) !== false, color: global.PCBRender ? global.PCBRender.layerColor(id) : '#888' })),
          silkVisible: E ? E.layerVisibility['silk'] !== false : true,
          activeLayer: E ? E.activeLayer : 'F.Cu'
        });
      }
      if (sub === 'vis' || sub === 'visible') {
        const layerId = args[1];
        if (!layerId) return fail(tr('eda.cmd.usage.layerVis', _pcbCommandsT('eda.cmd.usage.layerVis')));
        const on = (args[2] || '').toLowerCase() !== 'off';
        if (E) {
          E.layerVisibility[layerId] = on;
          E.refresh(); E.panel();
        }
        return ok({ layer: layerId, visible: on });
      }
      if (sub === 'active') {
        const layerId = args[1];
        if (!layerId) return fail(tr('eda.cmd.usage.layerActive', _pcbCommandsT('eda.cmd.usage.layerActive')));
        if (!Model.Board.copperLayerIds(b).includes(layerId)) return fail(tr('eda.cmd.err.unknownCopper', _pcbCommandsT('eda.cmd.err.unknownCopper'), { layer: layerId }));
        if (E) { E.activeLayer = layerId; E.refresh(); E.panel(); }
        return ok({ activeLayer: layerId });
      }
      return fail(tr('eda.cmd.usage.layer', _pcbCommandsT('eda.cmd.usage.layer')));
    },

    // DRC：默认全量；支持 inc [changedIds...] 增量；reset 清空快照
    _drc(args) {
      const E = Editor();
      const sub = (args[0] || 'run').toLowerCase();
      if (sub === 'reset') {
        if (drcIndex) drcIndex.clear();
        lastDelta = null;
        return ok({ reset: true });
      }
      if (sub === 'live') {
        // drc live on|off|status — 切换实时 DRC 开关
        const op = (args[1] || 'status').toLowerCase();
        if (op === 'on') liveDrcEnabled = true;
        else if (op === 'off') {
          liveDrcEnabled = false;
          drcIndex = null; lastDelta = null;
          if (E) E.drcMarkers = [];
        }
        return ok({ liveDrc: liveDrcEnabled });
      }
      if (sub === 'inc' || sub === 'incremental') {
        // drc inc [comp:R1] [trace:tr_abc] ...
        const changedIds = args.slice(1);
        const idx = ensureDrcIndex();
        if (!idx) return fail(tr('eda.cmd.err.drcIndexUnavailable', _pcbCommandsT('eda.cmd.err.drcIndexUnavailable')));
        const drcRes = idx.runIncremental(Doc.board(), fpLib(), changedIds);
        if (E) { E.drcMarkers = drcRes.all; E.refresh(); }
        lastDelta = { added: drcRes.added.slice(0, 50), removed: drcRes.removed.slice(0, 50), summary: drcRes.summary };
        return ok({ count: drcRes.all.length, added: drcRes.added.length, removed: drcRes.removed.length, summary: drcRes.summary, errors: drcRes.all.slice(0, 200), drcDelta: lastDelta });
      }
      // 默认全量（同时重置快照）
      const idx = ensureDrcIndex();
      let drcRes;
      if (idx) {
        drcRes = idx.run(Doc.board(), fpLib());
        if (E) { E.drcMarkers = drcRes.all; E.refresh(); }
        lastDelta = { added: drcRes.added.slice(0, 50), removed: drcRes.removed.slice(0, 50), summary: drcRes.summary };
      } else {
        const errs = global.PCBDrc.run(Doc.board(), fpLib());
        if (E) { E.drcMarkers = errs; E.refresh(); }
        drcRes = { all: errs, added: errs, removed: [], summary: { errors: errs.filter(e => e.severity === 'error').length, warnings: errs.filter(e => e.severity !== 'error').length, total: errs.length } };
      }
      return ok({ count: drcRes.all.length, summary: drcRes.summary, errors: drcRes.all.slice(0, 200), drcDelta: lastDelta });
    },

    // autoroute [net1,net2,...] [--preferLayers F.Cu,B.Cu] [--no-diagonal] [--ripup n] [--width w] [--clearance c] [--grid g]
    // autoroute single <net> <x1,y1> <x2,y2> [options] — 单网络点对点布线
    // 异步（async）命令：内部可能 await 分片让出，由 Executor.execute 透传 Promise
    async _autoroute(args) {
      const b = Doc.board();
      // ---- single 子命令：单网络点对点布线 ----
      if (args[0] === 'single') {
        const net = args[1];
        const fromPt = parsePt(args[2]);
        const toPt = parsePt(args[3]);
        if (!net || !fromPt || !toPt) return fail(tr('eda.cmd.usage.autorouteSingle', _pcbCommandsT('eda.cmd.usage.autorouteSingle')));
        const opts = { preferLayers: null, allowDiagonal: true };
        for (let i = 4; i < args.length; i++) {
          const a = args[i];
          if (a === '--preferLayers') { opts.preferLayers = (args[++i] || '').split(',').map(s => s.trim()).filter(Boolean); continue; }
          if (a === '--no-diagonal') { opts.allowDiagonal = false; continue; }
          if (a === '--width') { opts.traceWidth = parseFloat(args[++i]) || 0; continue; }
          if (a === '--clearance') { opts.clearance = parseFloat(args[++i]) || 0; continue; }
          if (a === '--grid') { opts.gridSize = parseFloat(args[++i]) || 0; continue; }
        }
        if (!global.PCBAutorouter || !global.PCBAutorouter.routeSingle) return fail(tr('eda.cmd.err.autorouterUnavailable', _pcbCommandsT('eda.cmd.err.autorouterUnavailable')));
        Doc.snapshot();
        const r = global.PCBAutorouter.routeSingle(b, fpLib(), net, fromPt, toPt, opts);
        if (r.ok) {
          for (const tr of (r.traces || [])) Model.Board.addTrace(b, tr);
          for (const v of (r.vias || [])) Model.Board.addVia(b, v);
          Doc.touch();
          this._ui();
        }
        return r.ok ? ok({ net, traces: (r.traces || []).length, vias: (r.vias || []).length, routed: r.routed || 1, failed: 0 }) : r;
      }
      // ---- 默认全板布线 ----
      const opts = { onlyNets: null, preferLayers: null, allowDiagonal: true, maxRipRerouteIter: 3 };
      let useAsync = false;
      const rest = [];
      for (let i = 0; i < args.length; i++) {
        const a = args[i];
        if (a === '--async') { useAsync = true; continue; }
        if (a === '--preferLayers') { opts.preferLayers = (args[++i] || '').split(',').map(s => s.trim()).filter(Boolean); continue; }
        if (a === '--no-diagonal') { opts.allowDiagonal = false; continue; }
        if (a === '--ripup') { opts.maxRipRerouteIter = parseInt(args[++i], 10) || 3; continue; }
        if (a === '--width') { opts.traceWidth = parseFloat(args[++i]) || 0; continue; }
        if (a === '--clearance') { opts.clearance = parseFloat(args[++i]) || 0; continue; }
        if (a === '--grid') { opts.gridSize = parseFloat(args[++i]) || 0; continue; }
        rest.push(a);
      }
      if (rest.length && rest[0]) opts.onlyNets = rest[0].split(',').map(s => s.trim()).filter(Boolean);
      const AR = global.PCBAutorouter;
      if (!AR) return fail(tr('eda.cmd.err.autorouterUnavailable', _pcbCommandsT('eda.cmd.err.autorouterUnavailable')));
      // 优先异步分片（UI 不冻结）；无异步能力则退回同步
      const runRoute = async () => {
        if (useAsync && AR.autorouteAsync) {
          return AR.autorouteAsync(b, fpLib(), opts);
        }
        return AR.autoroute(b, fpLib(), opts);
      };
      // 布线前快照：异步布线过程中会写板（writesBoard），必须能整体回滚 ——
      // 原实现快照在布线完成后才执行，导致布线无法撤销。
      Doc.snapshot();
      const res = await runRoute();
      if (res.ok) {
        // autorouteAsync 已边布边写板；只有未写板的实现才在这里写。
        if (!res.writesBoard) {
          for (const tr of res.traces) Model.Board.addTrace(b, tr);
          for (const v of res.vias) Model.Board.addVia(b, v);
        }
      }
      return res.ok ? ok({ routed: res.routed, failed: res.failed, failedNets: res.failedNets, traces: res.traces.length, vias: res.vias.length, gridSize: res.gridSize, layerCount: res.layerCount, iter: res.iter || opts.maxRipRerouteIter, async: !!res.asyncSharded }) : res;
    }
  };

  // 设计流程指引（IPC-2221 标准流程 + 双面板扩展）
  function getDesignFlowGuide() {
    return {
      title: tr('eda.flow.title', _pcbCommandsT('eda.flow.title')),
      standard: 'IPC-2221 / IPC-2152',
      steps: [
        { phase: 1, name: tr('eda.flow.phase1', _pcbCommandsT('eda.flow.phase1')), cmds: [_pcbCommandsT('js.pcbcommands.c5a3ce3b'), 'board size <w> <h>', 'stackup layers 2', 'rules list'] },
        { phase: 2, name: tr('eda.flow.phase2', _pcbCommandsT('eda.flow.phase2')), cmds: ['sch sym <lib> <x> <y> --ref <R1>', 'sch wire x1,y1 x2,y2', 'sch label "NET" x,y', 'sch power GND x,y', 'sch annotate', 'erc'] },
        { phase: 3, name: tr('eda.flow.phase3', _pcbCommandsT('eda.flow.phase3')), cmds: ['sch sync'] },
        { phase: 4, name: tr('eda.flow.phase4', _pcbCommandsT('eda.flow.phase4')), cmds: ['comp list', 'comp move <ref> <x> <y>', 'comp rot <ref> <deg>', 'comp side <ref> F|B', 'comp flip <ref>', 'view toggle'] },
        { phase: 5, name: tr('eda.flow.phase5', _pcbCommandsT('eda.flow.phase5')), cmds: ['rules set minClearance 0.2', 'rules set minTraceWidth 0.2', 'rules set minViaDrill 0.3'] },
        { phase: 6, name: tr('eda.flow.phase6', _pcbCommandsT('eda.flow.phase6')), cmds: ['trace <net> <layer> <width> x,y ...', 'via <net> <x> <y>', 'autoroute --preferLayers F.Cu,B.Cu --ripup 3'] },
        { phase: 7, name: tr('eda.flow.phase7', _pcbCommandsT('eda.flow.phase7')), cmds: ['zone GND F.Cu x,y ... --clearance 0.5', 'zone GND B.Cu x,y ... --clearance 0.5', 'silk text "R1" x,y'] },
        { phase: 8, name: tr('eda.flow.phase8', _pcbCommandsT('eda.flow.phase8')), cmds: ['drc', 'drc inc comp:R1', 'drc reset'] },
        { phase: 9, name: tr('eda.flow.phase9', _pcbCommandsT('eda.btn.export')), cmds: ['export gerber', 'export pnp', 'export bom'] },
        { phase: 10, name: tr('eda.flow.phase10', _pcbCommandsT('cad.btn.save')), cmds: ['save <path>'] }
      ],
      tips: [
        tr('eda.flow.tip1', _pcbCommandsT('eda.flow.tip1')),
        tr('eda.flow.tip2', _pcbCommandsT('eda.flow.tip2')),
        tr('eda.flow.tip3', _pcbCommandsT('eda.flow.tip3')),
        tr('eda.flow.tip4', _pcbCommandsT('eda.flow.tip4'))
      ],
      shortcuts: [
        tr('eda.flow.shortcut1', _pcbCommandsT('eda.flow.shortcut1')),
        tr('eda.flow.shortcut2', _pcbCommandsT('eda.flow.shortcut2')),
        tr('eda.flow.shortcut3', _pcbCommandsT('eda.flow.shortcut3')),
        tr('eda.flow.shortcut4', _pcbCommandsT('eda.flow.shortcut4'))
      ]
    };
  }

  function getHelpText() {
    return [
      tr('eda.help.header', _pcbCommandsT('eda.help.header')),
      tr('eda.help.new', _pcbCommandsT('eda.help.new')),
      tr('eda.help.board', _pcbCommandsT('eda.help.board')),
      tr('eda.help.rules', _pcbCommandsT('eda.help.rules')),
      tr('eda.help.stackup', _pcbCommandsT('eda.help.stackup')),
      tr('eda.help.compAdd', _pcbCommandsT('eda.help.compAdd')),
      tr('eda.help.compOps', _pcbCommandsT('eda.help.compOps')),
      tr('eda.help.net', _pcbCommandsT('eda.help.net')),
      tr('eda.help.trace', _pcbCommandsT('eda.help.trace')),
      tr('eda.help.via', _pcbCommandsT('eda.help.via')),
      tr('eda.help.zone', _pcbCommandsT('eda.help.zone')),
      tr('eda.help.silk', _pcbCommandsT('eda.help.silk')),
      tr('eda.help.schSym', _pcbCommandsT('eda.help.schSym')),
      tr('eda.help.schOps', 'sch wire|label|power|junction|noconnect|value|fp|del|annotate|list|pins|nets|sync'),
      tr('eda.help.view', _pcbCommandsT('eda.help.view')),
      tr('eda.help.layer', _pcbCommandsT('eda.help.layer')),
      tr('eda.help.drc', _pcbCommandsT('eda.help.drc')),
      tr('eda.help.autoroute', 'autoroute [net1,net2] [--preferLayers F.Cu,B.Cu] [--no-diagonal] [--ripup n] [--width w] [--clearance c]'),
      tr('eda.help.clear', 'clear routes [net] | clear silk | clear zones | clear all'),
      tr('eda.help.misc', 'mode sch|pcb|3d / fit / undo / redo / state / flow / help')
    ].join('\n');
  }

  // ---------------------------------------------------------------------------
  // window.pcb* bridge (called by main process via executeJavaScript)
  // ---------------------------------------------------------------------------
  function ensureReady() { return typeof global.PCBEditor !== 'undefined'; }

  global.pcbExecuteCommand = async function (cmd) {
    const r = Executor.execute(cmd);
    return (r && typeof r.then === 'function') ? r : Promise.resolve(r);
  };
  global.pcbExecuteCommands = async function (cmds) {
    const results = [];
    for (const c of (Array.isArray(cmds) ? cmds : [])) {
      const r = Executor.execute(c);
      results.push((r && typeof r.then === 'function') ? await r : r);
    }
    return { ok: true, results };
  };
  global.pcbGetState = function () { return Executor._state(); };
  global.pcbGetProjectJSON = function () { return { ok: true, data: Doc.toSingleFileJSON() }; };
  global.pcbGetMultiFiles = function (baseName) { return { ok: true, data: Doc.toMultiFiles(baseName) }; };
  global.pcbLoadProjectJSON = function (data) {
    const r = Doc.loadJSON(data);
    if (r.ok && Editor()) { Editor().selection.clear(); Editor().refresh(); Editor().panel(); }
    return r;
  };
  global.pcbLoadMultiFiles = function (manifest, fileContents) {
    const r = Doc.loadMultiFiles(manifest, fileContents || {});
    if (r.ok && Editor()) { Editor().selection.clear(); Editor().refresh(); Editor().panel(); }
    return r;
  };
  global.pcbGetGerberFiles = function (baseName, options) {
    try {
      const files = global.PCBGerber.exportAll(Doc.board(), fpLib(), baseName || Doc.project.name || 'pcb', options || {});
      return { ok: true, files };
    } catch (e) { return fail(e.message); }
  };
  global.pcbGetSVGString = function (target) {
    try {
      if (target === 'sch') return { ok: true, svg: global.PCBSchRender.exportSVG(Doc.sheet(), symLib()) };
      return { ok: true, svg: global.PCBRender.exportSVG(Doc.board(), fpLib()) };
    } catch (e) { return fail(e.message); }
  };
  global.pcbGetPNGDataUrl = function (target, width) {
    try {
      if (target === '3d') {
        global.PCB3D.setBoard(Doc.board(), fpLib());
        return { ok: true, dataUrl: global.PCB3D.exportPNG(width || 1600) };
      }
      if (target === 'sch') {
        // render sch svg into canvas via image? simpler: rasterize current sch canvas
        const R = global.PCBSchRender;
        return { ok: true, dataUrl: R.canvas ? R.canvas.toDataURL('image/png') : '' };
      }
      return { ok: true, dataUrl: global.PCBRender.exportPNG(Doc.board(), fpLib(), width || 1920) };
    } catch (e) { return fail(e.message); }
  };
  global.pcbGet3DOBJ = function (name) {
    try {
      return { ok: true, data: global.PCB3D.exportOBJ(Doc.board(), fpLib(), name || 'pcb') };
    } catch (e) { return fail(e.message); }
  };
  global.pcbGetAuxExport = function (kind) {
    try {
      const G = global.PCBGerber;
      if (kind === 'pnp') return { ok: true, content: G.emitPnP(Doc.board()) };
      if (kind === 'bom') return { ok: true, content: G.emitBOM(Doc.board()) };
      return fail(tr('eda.cmd.err.unknownAuxExport', _pcbCommandsT('eda.cmd.err.unknownAuxExport'), { kind }));
    } catch (e) { return fail(e.message); }
  };
  global.pcbGetKicadPcb = function () {
    try {
      return { ok: true, content: global.PCBIO.exportKicadPcb(Doc.board(), fpLib()) };
    } catch (e) { return fail(e.message); }
  };
  global.pcbGetNetlist = function (format) {
    try {
      if (format === 'kicad') return { ok: true, content: global.PCBIO.exportKiCadNetlist(Doc.board()) };
      const pads = Model.Board.allPads(Doc.board(), fpLib());
      const lines = ['Ref,Pad,Net'];
      for (const p of pads) lines.push(p.ref + ',' + p.num + ',' + (p.net || ''));
      return { ok: true, content: lines.join('\n') + '\n' };
    } catch (e) { return fail(e.message); }
  };
  global.pcbImportData = function (fileName, content) {
    try {
      const r = global.PCBIO.detectAndImport(fileName, content, fpLib());
      if (!r.ok) return r;
      if (r.type === 'kicad_pcb') {
        Doc.project.boards[Doc.project.activeBoard] = r.board;
        Doc.touch();
        if (Editor()) { Editor().selection.clear(); Editor().refresh(); Editor().panel(); }
        return ok({ type: r.type, components: r.board.components.length, traces: r.board.traces.length });
      }
      if (r.type === 'kicad_netlist' || r.type === 'csv_netlist') {
        Doc.snapshot();
        const ar = global.PCBIO.applyNetlist(Doc.board(), r.netlist, fpLib());
        Doc.touch(); this._ui && this._ui();
        if (Editor()) { Editor().refresh(); Editor().panel(); }
        return ok(Object.assign({ type: r.type }, ar));
      }
      if (r.type === 'json') {
        return global.pcbLoadProjectJSON(r.data);
      }
      return fail(tr('eda.cmd.err.unsupportedImport', _pcbCommandsT('eda.cmd.err.unsupportedImport'), { type: r.type }));
    } catch (e) { return fail(e.message); }
  };
  global.pcbListFootprints = function () { return ok({ footprints: fpLib().list() }); };
  global.pcbListSymbols = function () { return ok({ symbols: symLib().list() }); };
  global.pcbSyncSchematic = function () {
    Doc.snapshot();
    const r = syncFromSchematic();
    if (Editor()) { Editor().refresh(); Editor().panel(); }
    return ok(r);
  };
  global.pcbSetModified = function (m) { Doc.modified = !!m; return ok({}); };

  // ---- 实时 DRC / 设计流程 双面板支持 ----
  global.pcbSetLiveDrc = function (on) {
    liveDrcEnabled = (on === undefined) ? !liveDrcEnabled : !!on;
    if (!liveDrcEnabled) {
      // 关闭时清除已有索引（避免下次开启时拿到陈旧快照）
      drcIndex = null;
      lastDelta = null;
      if (Editor()) Editor().drcMarkers = [];
    }
    return ok({ liveDrc: liveDrcEnabled });
  };
  global.pcbGetLiveDrc = function () { return ok({ liveDrc: liveDrcEnabled }); };
  global.pcbGetDesignFlowGuide = function () { return ok({ flow: getDesignFlowGuide() }); };
  global.pcbGetDrcDelta = function () { return ok({ delta: lastDelta }); };
  global.pcbClearDrcIndex = function () {
    drcIndex = null; lastDelta = null;
    if (Editor()) Editor().drcMarkers = [];
    return ok({});
  };
  // 翻面视图/翻转元件 - Agent 工具用
  global.pcbSetView = function (side) {
    const E = Editor();
    if (!E || !global.PCBRender) return fail(tr('eda.cmd.err.viewUnavailable', _pcbCommandsT('eda.cmd.err.viewUnavailable')));
    if (!['top', 'bottom', 'toggle'].includes(side)) return fail(tr('eda.cmd.usage.pcbSetView', _pcbCommandsT('eda.cmd.usage.pcbSetView')));
    const newSide = E.setView(side);
    return ok({ view: newSide });
  };
  global.pcbGetView = function () {
    if (!global.PCBRender) return fail(tr('eda.cmd.err.viewUnavailable', _pcbCommandsT('eda.cmd.err.viewUnavailable')));
    return ok({ view: global.PCBRender.viewFromBottom ? 'bottom' : 'top' });
  };
  global.pcbFlipComponent = function (ref) {
    const b = Doc.board();
    const c = Model.Board.findComponent(b, ref);
    if (!c) return fail(tr('eda.cmd.err.compNotFound', _pcbCommandsT('eda.cmd.err.compNotFound'), { ref }));
    Doc.snapshot();
    const newSide = Model.Board.flipComponentSide(b, ref);
    Doc.touch();
    if (Editor()) { Editor().refresh(); Editor().panel(); }
    return ok({ ref: c.ref, side: newSide });
  };
  global.pcbSetComponentSide = function (ref, side) {
    if (!['F', 'B'].includes(side)) return fail(tr('eda.cmd.err.sideMustBeFB', _pcbCommandsT('eda.cmd.err.sideMustBeFB')));
    const b = Doc.board();
    const c = Model.Board.findComponent(b, ref);
    if (!c) return fail(tr('eda.cmd.err.compNotFound', _pcbCommandsT('eda.cmd.err.compNotFound'), { ref }));
    Doc.snapshot();
    Model.Board.setComponentSide(b, ref, side);
    Doc.touch();
    if (Editor()) { Editor().refresh(); Editor().panel(); }
    return ok({ ref: c.ref, side });
  };
  // 自动布线 - Agent 工具直接调用
  global.pcbAutoroute = async function (options) {
    // 默认异步分片布线（不阻塞 UI）；数组参数可显式传 ['--sync'] 要求同步
    let args = ['--async'];
    if (Array.isArray(options)) {
      // 用户显式传了参数：若含 --async/--sync 按其指示，否则默认异步
      args = options.length ? options.slice() : ['--async'];
      if (!args.includes('--async') && !args.includes('--sync')) args.push('--async');
      if (args.includes('--sync')) args = args.filter(a => a !== '--sync');
    } else if (options && typeof options === 'object') {
      args = ['--async', '--grid', options.gridSize || 0.225];
    }
    return Executor._autoroute(args);
  };
  global.pcbRouteSingle = function (netName, fromPt, toPt, options) {
    if (!global.PCBAutorouter || !global.PCBAutorouter.routeSingle) return fail(tr('eda.cmd.err.autorouterUnavailable', _pcbCommandsT('eda.cmd.err.autorouterUnavailable')));
    Doc.snapshot();
    const r = global.PCBAutorouter.routeSingle(Doc.board(), fpLib(), netName, fromPt, toPt, options || {});
    if (r.ok) {
      for (const tr of (r.traces || [])) Model.Board.addTrace(Doc.board(), tr);
      for (const v of (r.vias || [])) Model.Board.addVia(Doc.board(), v);
      Doc.touch();
      if (Editor()) { Editor().refresh(); Editor().panel(); }
    }
    return r;
  };
  global.pcbClearRoutes = function (net) {
    Doc.snapshot();
    const b = Doc.board();
    const nT = b.traces.length, nV = b.vias.length;
    b.traces = net ? b.traces.filter(t => t.net !== net) : [];
    b.vias = net ? b.vias.filter(v => v.net !== net) : [];
    Doc.touch();
    if (Editor()) { Editor().refresh(); Editor().panel(); }
    return ok({ removedTraces: net ? nT - b.traces.length : nT, removedVias: net ? nV - b.vias.length : nV });
  };
  // 层可见性 - Agent 工具用
  global.pcbSetLayerVisibility = function (layerId, visible) {
    const E = Editor();
    if (!E) return fail(tr('eda.cmd.err.editorNotInit', _pcbCommandsT('eda.cmd.err.editorNotInit')));
    if (!E.layerVisibility) E.layerVisibility = {};
    E.layerVisibility[layerId] = !!visible;
    E.refresh();
    return ok({ layer: layerId, visible: E.layerVisibility[layerId] });
  };
  global.pcbGetLayerVisibility = function () {
    const E = Editor();
    if (!E) return fail(tr('eda.cmd.err.editorNotInit', _pcbCommandsT('eda.cmd.err.editorNotInit')));
    return ok({ visibility: E.layerVisibility || {}, active: E.activeLayer || 'F.Cu' });
  };
  global.pcbSetActiveLayer = function (layerId) {
    const E = Editor();
    if (!E) return fail(tr('eda.cmd.err.editorNotInit', _pcbCommandsT('eda.cmd.err.editorNotInit')));
    E.activeLayer = layerId;
    E.refresh();
    return ok({ active: E.activeLayer });
  };
  // Undo/Redo - Agent 工具用
  global.pcbUndo = function () {
    const r = Doc.undo();
    if (Editor()) { Editor().refresh(); Editor().panel(); }
    return ok({ done: r });
  };
  global.pcbRedo = function () {
    const r = Doc.redo();
    if (Editor()) { Editor().refresh(); Editor().panel(); }
    return ok({ done: r });
  };
  // 增量 DRC - Agent 工具用
  global.pcbRunDrcIncremental = function (changedIds) {
    const idx = ensureDrcIndex();
    if (!idx) return fail(tr('eda.cmd.err.drcIndexUnavailable', _pcbCommandsT('eda.cmd.err.drcIndexUnavailable')));
    const drcRes = idx.runIncremental(Doc.board(), fpLib(), changedIds, undefined);
    if (Editor()) { Editor().drcMarkers = drcRes.all; Editor().refresh(); }
    lastDelta = { added: drcRes.added.slice(0, 50), removed: drcRes.removed.slice(0, 50), summary: drcRes.summary };
    return ok({ all: drcRes.all.slice(0, 200), added: drcRes.added.slice(0, 50), removed: drcRes.removed.slice(0, 50), summary: drcRes.summary, totalCount: drcRes.all.length });
  };
  global.pcbRunDrc = function () {
    const idx = ensureDrcIndex();
    if (!idx) return fail(tr('eda.cmd.err.drcIndexUnavailable', _pcbCommandsT('eda.cmd.err.drcIndexUnavailable')));
    const drcRes = idx.run(Doc.board(), fpLib(), undefined);
    if (Editor()) { Editor().drcMarkers = drcRes.all; Editor().refresh(); }
    lastDelta = { added: drcRes.added.slice(0, 50), removed: drcRes.removed.slice(0, 50), summary: drcRes.summary };
    return ok({ all: drcRes.all.slice(0, 200), summary: drcRes.summary, totalCount: drcRes.all.length });
  };
  global.pcbRunErc = function () {
    const errs = global.PcbErc.run(Doc.sheet(), symLib());
    if (Editor()) { Editor().ercMarkers = errs; Editor().refresh(); }
    return ok({ count: errs.length, errors: errs.slice(0, 200) });
  };

  global.PCBCommands = { Executor, syncFromSchematic, getHelpText, getDesignFlowGuide };
})(typeof window !== 'undefined' ? window : globalThis);
