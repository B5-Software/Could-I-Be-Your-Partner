/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 * Copyright (c) 2026 B5-Software
 * This file is part of Could I Be Your Partner.
 *
 * RIME 正规架构离线输入法引擎（WebAssembly Viterbi DAG 核心 + 雾凇拼音 rime-ice 词库）：
 *   1. Speller & Algebra：全拼 + 双拼（小鹤/自然码/微软）+ 模糊音 + 纠错 + 撇号分词 (xi'an)
 *   2. SyllableGraph：完整音节有向无环图（全音节 / 模糊音节 / 尾音节前缀 / 声母简拼）
 *   3. ScriptTranslator + WASM Viterbi/A* K-Best：
 *      内嵌纯正 WebAssembly 1.0 字节码执行前向/后向 Viterbi 格点 DP，结合 A* N-Best 整句组词，
 *      无字数上限，支持长句整句输入与 RIME 风格逐段选词上屏。
 *   4. UserDB：本地持久化用户词典（频率 + 指数时间衰减 + 二元文法 Bigram 转移学习）。
 *   5. 英文/德文前缀预测（兼容既有 API）。
 */
(function (global) {
  'use strict';

  /* =========================================================================
   * 1. 内嵌纯正 WebAssembly 1.0 Viterbi DAG 内核（前向 DP + 后向 A* 启发式）
   * =========================================================================
   * 线性内存布局（2 页 = 128 KiB，零 GC 复用）：
   *   [0      .. 1023 ]  dpScore  : f64[128]  前向最优累计分数
   *   [1024   .. 1535 ]  dpPrev   : i32[128]  前向最优前驱边索引 (-1 表示不可达)
   *   [2048   .. 3071 ]  bwScore  : f64[128]  后向最优剩余分数 h(u)（供 A* K-Best 使用）
   *   [4096   .. 20479]  edgeFrom : i32[4096] 边起点
   *   [20480  .. 36863]  edgeTo   : i32[4096] 边终点
   *   [36864  .. 69631]  edgeW    : f64[4096] 边权重（对数概率）
   */
  const WASM_MAX_NODES = 128;
  const WASM_MAX_EDGES = 4096;
  const OFF_DP_SCORE = 0;
  const OFF_DP_PREV = 1024;
  const OFF_BW_SCORE = 2048;
  const OFF_EDGE_FROM = 4096;
  const OFF_EDGE_TO = 20480;
  const OFF_EDGE_W = 36864;

  function encodeUleb(n) {
    const out = [];
    let v = n >>> 0;
    do {
      let b = v & 0x7f;
      v >>>= 7;
      if (v !== 0) b |= 0x80;
      out.push(b);
    } while (v !== 0);
    return out;
  }

  function encodeSleb(n) {
    const out = [];
    let v = n | 0;
    let more = true;
    while (more) {
      let b = v & 0x7f;
      v >>= 7;
      if ((v === 0 && (b & 0x40) === 0) || (v === -1 && (b & 0x40) !== 0)) {
        more = false;
      } else {
        b |= 0x80;
      }
      out.push(b);
    }
    return out;
  }

  function encodeF64(val) {
    const buf = new ArrayBuffer(8);
    new DataView(buf).setFloat64(0, val, true);
    return Array.from(new Uint8Array(buf));
  }

  function encodeStr(s) {
    const bytes = [];
    for (let i = 0; i < s.length; i++) bytes.push(s.charCodeAt(i));
    return [...encodeUleb(bytes.length), ...bytes];
  }

  function encodeSection(id, payload) {
    return [id, ...encodeUleb(payload.length), ...payload];
  }

  function buildViterbiWasmBytes() {
    // WASM Opcodes
    const BLOCK = 0x02, LOOP = 0x03, IF = 0x04, END = 0x0b, BR = 0x0c, BR_IF = 0x0d;
    const LOCAL_GET = 0x20, LOCAL_SET = 0x21;
    const I32_LOAD = 0x28, F64_LOAD = 0x2b, I32_STORE = 0x36, F64_STORE = 0x39;
    const I32_CONST = 0x41, F64_CONST = 0x44;
    const I32_LT_S = 0x48, I32_GT_S = 0x4a, I32_GE_S = 0x4e;
    const F64_GT = 0x64;
    const I32_ADD = 0x6a, I32_SUB = 0x6b, I32_SHL = 0x74;
    const F64_ADD = 0xa0;
    const TYPE_I32 = 0x7f, TYPE_F64 = 0x7c, VOID = 0x40;

    const i32c = (v) => [I32_CONST, ...encodeSleb(v)];
    const f64c = (v) => [F64_CONST, ...encodeF64(v)];
    const get = (idx) => [LOCAL_GET, ...encodeUleb(idx)];
    const set = (idx) => [LOCAL_SET, ...encodeUleb(idx)];
    const loadI32 = (align = 2, off = 0) => [I32_LOAD, align, ...encodeUleb(off)];
    const loadF64 = (align = 3, off = 0) => [F64_LOAD, align, ...encodeUleb(off)];
    const storeI32 = (align = 2, off = 0) => [I32_STORE, align, ...encodeUleb(off)];
    const storeF64 = (align = 3, off = 0) => [F64_STORE, align, ...encodeUleb(off)];

    // Function 0: viterbi_dag(n: i32, m: i32) -> f64
    // Locals: 0=$n, 1=$m, 2=$i (i32), 3=$u (i32), 4=$v (i32), 5=$su (f64), 6=$cand (f64)
    const fnForwardBody = [
      // 2 local groups: 3 x i32, 2 x f64
      2, 3, TYPE_I32, 2, TYPE_F64,
      // dpScore[0] = 0.0; dpPrev[0] = -1
      ...i32c(OFF_DP_SCORE), ...f64c(0.0), ...storeF64(),
      ...i32c(OFF_DP_PREV), ...i32c(-1), ...storeI32(),
      // i = 1; while (i <= n) { dpScore[i] = -1e30; dpPrev[i] = -1; i++; }
      ...i32c(1), ...set(2),
      BLOCK, VOID,
        LOOP, VOID,
          ...get(2), ...get(0), I32_GT_S, BR_IF, 1,
          ...get(2), ...i32c(3), I32_SHL, ...f64c(-1e30), ...storeF64(3, OFF_DP_SCORE),
          ...get(2), ...i32c(2), I32_SHL, ...i32c(-1), ...storeI32(2, OFF_DP_PREV),
          ...get(2), ...i32c(1), I32_ADD, ...set(2),
          BR, 0,
        END,
      END,
      // i = 0; while (i < m) { relax edge i }
      ...i32c(0), ...set(2),
      BLOCK, VOID,
        LOOP, VOID,
          ...get(2), ...get(1), I32_GE_S, BR_IF, 1,
          // u = edgeFrom[i]
          ...get(2), ...i32c(2), I32_SHL, ...loadI32(2, OFF_EDGE_FROM), ...set(3),
          // su = dpScore[u]
          ...get(3), ...i32c(3), I32_SHL, ...loadF64(3, OFF_DP_SCORE), ...set(5),
          // if (su > -1e29)
          ...get(5), ...f64c(-1e29), F64_GT,
          IF, VOID,
            // v = edgeTo[i]
            ...get(2), ...i32c(2), I32_SHL, ...loadI32(2, OFF_EDGE_TO), ...set(4),
            // cand = su + edgeW[i]
            ...get(5),
            ...get(2), ...i32c(3), I32_SHL, ...loadF64(3, OFF_EDGE_W),
            F64_ADD, ...set(6),
            // if (cand > dpScore[v]) { dpScore[v] = cand; dpPrev[v] = i; }
            ...get(6),
            ...get(4), ...i32c(3), I32_SHL, ...loadF64(3, OFF_DP_SCORE),
            F64_GT,
            IF, VOID,
              ...get(4), ...i32c(3), I32_SHL, ...get(6), ...storeF64(3, OFF_DP_SCORE),
              ...get(4), ...i32c(2), I32_SHL, ...get(2), ...storeI32(2, OFF_DP_PREV),
            END,
          END,
          ...get(2), ...i32c(1), I32_ADD, ...set(2),
          BR, 0,
        END,
      END,
      // return dpScore[n]
      ...get(0), ...i32c(3), I32_SHL, ...loadF64(3, OFF_DP_SCORE),
      END,
    ];

    // Function 1: viterbi_backward(n: i32, m: i32) -> f64
    // Computes exact optimal suffix score bwScore[u] from u to n (edges sorted by u asc, iterate i = m-1..0)
    const fnBackwardBody = [
      2, 3, TYPE_I32, 2, TYPE_F64,
      // for i = 0..n-1: bwScore[i] = -1e30; bwScore[n] = 0.0
      ...i32c(0), ...set(2),
      BLOCK, VOID,
        LOOP, VOID,
          ...get(2), ...get(0), I32_GE_S, BR_IF, 1,
          ...get(2), ...i32c(3), I32_SHL, ...f64c(-1e30), ...storeF64(3, OFF_BW_SCORE),
          ...get(2), ...i32c(1), I32_ADD, ...set(2),
          BR, 0,
        END,
      END,
      ...get(0), ...i32c(3), I32_SHL, ...f64c(0.0), ...storeF64(3, OFF_BW_SCORE),
      // i = m - 1; while (i >= 0) { relax backward }
      ...get(1), ...i32c(1), I32_SUB, ...set(2),
      BLOCK, VOID,
        LOOP, VOID,
          ...get(2), ...i32c(0), I32_LT_S, BR_IF, 1,
          // v = edgeTo[i]
          ...get(2), ...i32c(2), I32_SHL, ...loadI32(2, OFF_EDGE_TO), ...set(4),
          // sv = bwScore[v] (stored in local 5)
          ...get(4), ...i32c(3), I32_SHL, ...loadF64(3, OFF_BW_SCORE), ...set(5),
          ...get(5), ...f64c(-1e29), F64_GT,
          IF, VOID,
            // u = edgeFrom[i]
            ...get(2), ...i32c(2), I32_SHL, ...loadI32(2, OFF_EDGE_FROM), ...set(3),
            // cand = sv + edgeW[i]
            ...get(5),
            ...get(2), ...i32c(3), I32_SHL, ...loadF64(3, OFF_EDGE_W),
            F64_ADD, ...set(6),
            ...get(6),
            ...get(3), ...i32c(3), I32_SHL, ...loadF64(3, OFF_BW_SCORE),
            F64_GT,
            IF, VOID,
              ...get(3), ...i32c(3), I32_SHL, ...get(6), ...storeF64(3, OFF_BW_SCORE),
            END,
          END,
          ...get(2), ...i32c(1), I32_SUB, ...set(2),
          BR, 0,
        END,
      END,
      // return bwScore[0]
      ...i32c(OFF_BW_SCORE), ...loadF64(),
      END,
    ];

    const typeSection = encodeSection(1, [
      1, // 1 type: (i32, i32) -> f64
      0x60, 2, TYPE_I32, TYPE_I32, 1, TYPE_F64,
    ]);
    const funcSection = encodeSection(3, [2, 0, 0]);
    const memSection = encodeSection(5, [1, 0x00, 2]); // 1 memory, min=2 pages (128 KiB)
    const exportSection = encodeSection(7, [
      3,
      ...encodeStr('memory'), 0x02, 0,
      ...encodeStr('viterbi_dag'), 0x00, 0,
      ...encodeStr('viterbi_backward'), 0x00, 1,
    ]);
    const codeSection = encodeSection(10, [
      2,
      ...encodeUleb(fnForwardBody.length), ...fnForwardBody,
      ...encodeUleb(fnBackwardBody.length), ...fnBackwardBody,
    ]);

    return new Uint8Array([
      0x00, 0x61, 0x73, 0x6d, // \0asm
      0x01, 0x00, 0x00, 0x00, // version 1
      ...typeSection,
      ...funcSection,
      ...memSection,
      ...exportSection,
      ...codeSection,
    ]);
  }

  function createWasmViterbiKernel() {
    try {
      if (typeof WebAssembly === 'undefined') return null;
      const bytes = buildViterbiWasmBytes();
      if (!WebAssembly.validate(bytes)) return null;
      const mod = new WebAssembly.Module(bytes);
      const inst = new WebAssembly.Instance(mod);
      const mem = inst.exports.memory.buffer;
      return {
        isWasm: true,
        dpScore: new Float64Array(mem, OFF_DP_SCORE, WASM_MAX_NODES),
        dpPrev: new Int32Array(mem, OFF_DP_PREV, WASM_MAX_NODES),
        bwScore: new Float64Array(mem, OFF_BW_SCORE, WASM_MAX_NODES),
        edgeFrom: new Int32Array(mem, OFF_EDGE_FROM, WASM_MAX_EDGES),
        edgeTo: new Int32Array(mem, OFF_EDGE_TO, WASM_MAX_EDGES),
        edgeW: new Float64Array(mem, OFF_EDGE_W, WASM_MAX_EDGES),
        viterbiDag: inst.exports.viterbi_dag,
        viterbiBackward: inst.exports.viterbi_backward,
      };
    } catch (_) {
      return null;
    }
  }

  /* =========================================================================
   * 2. RIME 双拼方案表（小鹤 / 自然码 / 微软双拼）与模糊音代数规则
   * ========================================================================= */
  const SHUANGPIN_SCHEMAS = {
    xiaohe: {
      name: '小鹤双拼',
      initials: { u: 'sh', i: 'ch', v: 'zh' },
      finals: {
        q: ['iu'], w: ['ei'], e: ['e'], r: ['uan'], t: ['ue', 've'],
        y: ['un'], u: ['u'], i: ['i'], o: ['uo', 'o'], p: ['ie'],
        a: ['a'], s: ['iong', 'ong'], d: ['ai'], f: ['en'], g: ['eng'],
        h: ['ang'], j: ['an'], k: ['uai', 'ing'], l: ['uang', 'iang'],
        z: ['ou'], x: ['ia', 'ua'], c: ['ao'], v: ['ui', 'v'],
        b: ['in'], n: ['iao'], m: ['ian'],
      },
      zeroInitial: {
        aa: 'a', ai: 'ai', an: 'an', ah: 'ang', ao: 'ao',
        ee: 'e', ei: 'ei', en: 'en', eg: 'eng', er: 'er',
        oo: 'o', ou: 'ou',
      },
    },
    zrm: {
      name: '自然码双拼',
      initials: { u: 'sh', i: 'ch', v: 'zh' },
      finals: {
        q: ['iu'], w: ['ia', 'ua'], e: ['e'], r: ['uan', 'er'], t: ['ue', 've'],
        y: ['uai', 'ing'], u: ['u'], i: ['i'], o: ['uo', 'o'], p: ['un'],
        a: ['a'], s: ['iong', 'ong'], d: ['uang', 'iang'], f: ['en'], g: ['eng'],
        h: ['ang'], j: ['an'], k: ['ao'], l: ['ai'],
        z: ['ei'], x: ['ie'], c: ['iao'], v: ['ui', 'v'],
        b: ['ou'], n: ['in'], m: ['ian'],
      },
      zeroInitial: {
        aa: 'a', ai: 'ai', an: 'an', ah: 'ang', ao: 'ao',
        ee: 'e', ei: 'ei', en: 'en', eg: 'eng', er: 'er',
        oo: 'o', ou: 'ou',
      },
    },
    ms: {
      name: '微软双拼',
      initials: { u: 'sh', i: 'ch', v: 'zh' },
      finals: {
        q: ['iu'], w: ['ia', 'ua'], e: ['e'], r: ['uan', 'er'], t: ['ue'],
        y: ['uai', 'v'], u: ['u'], i: ['i'], o: ['uo', 'o'], p: ['un'],
        a: ['a'], s: ['iong', 'ong'], d: ['uang', 'iang'], f: ['en'], g: ['eng'],
        h: ['ang'], j: ['an'], k: ['ao'], l: ['ai'],
        z: ['ei'], x: ['ie'], c: ['iao'], v: ['ui', 've'],
        b: ['ou'], n: ['in'], m: ['ian'],
      },
      zeroInitial: {
        oa: 'a', ol: 'ai', oj: 'an', oh: 'ang', ok: 'ao',
        oe: 'e', oz: 'ei', of: 'en', og: 'eng', or: 'er',
        oo: 'o', ob: 'ou',
      },
    },
  };

  // 模糊音等价映射（RIME rime_ice speller/algebra）
  const FUZZY_INITIAL_PAIRS = [
    ['zh', 'z'], ['ch', 'c'], ['sh', 's'],
    ['n', 'l'], ['f', 'h'], ['r', 'l'],
  ];
  const FUZZY_FINAL_PAIRS = [
    ['ang', 'an'], ['eng', 'en'], ['ing', 'in'],
    ['iang', 'ian'], ['uang', 'uan'],
  ];

  // 中文常见语素二元转移先验（极轻量无词库膨胀，提升长句连贯度）
  const COMMON_BIGRAMS = new Set([
    '我|想', '我|要', '我|是', '我|在', '我|们', '我|的', '我|会', '我|能', '我|不', '我|也', '我|就', '我|去',
    '你|好', '你|是', '你|的', '你|们', '你|能', '你|要', '你|看', '你|说',
    '他|们', '她|们', '它|们', '这|个', '那|个', '一|个', '不|是', '可|以', '不|能', '没|有', '已|经',
    '今天|天气', '天气|真好', '我想|去', '我想|吃', '想去|公园', '想吃|午饭',
    '人工|智能', '输入|法', '工作|区', '代码|审查', '自动|化',
  ]);

  /* =========================================================================
   * 3. RIME UserDB（持久化用户词频 + 指数衰减 + 二元转移学习）
   * ========================================================================= */
  const USERDB_STORAGE_KEY = 'cibyp-rime-userdb-v1';
  const USERDB_MAX_CODES = 3000;
  const USERDB_MAX_BIGRAMS = 1500;
  const USERDB_DECAY_LAMBDA = 0.0025; // RIME tick 衰减常数

  class RimeUserDb {
    constructor(storage) {
      this._storage = storage || null;
      this.tick = 1;
      this.entries = Object.create(null); // code -> { word: { c: commits, t: tick } }
      this.bigrams = Object.create(null); // "prev|next" -> { c: count, t: tick }
      this._loaded = false;
      this._saveTimer = null;
    }

    _getStorage() {
      return this._storage || (typeof localStorage !== 'undefined' ? localStorage : null);
    }

    load() {
      if (this._loaded) return;
      this._loaded = true;
      try {
        const store = this._getStorage();
        if (!store) return;
        const raw = store.getItem(USERDB_STORAGE_KEY);
        if (!raw) return;
        const data = JSON.parse(raw);
        if (data && typeof data === 'object') {
          this.tick = Math.max(1, Number(data.tick) || 1);
          if (data.entries && typeof data.entries === 'object') {
            this.entries = Object.assign(Object.create(null), data.entries);
          }
          if (data.bigrams && typeof data.bigrams === 'object') {
            this.bigrams = Object.assign(Object.create(null), data.bigrams);
          }
        }
      } catch (_) {
        /* 忽略损坏的本地缓存 */
      }
    }

    _scheduleSave() {
      if (!this._getStorage()) return;
      if (this._saveTimer) return;
      if (typeof setTimeout === 'function') {
        this._saveTimer = setTimeout(() => this.flush(), 120);
      } else {
        this._save();
      }
    }

    flush() {
      if (!this._saveTimer) return;
      clearTimeout(this._saveTimer);
      this._saveTimer = null;
      this._save();
    }

    _save() {
      try {
        const store = this._getStorage();
        if (!store) return;
        store.setItem(
          USERDB_STORAGE_KEY,
          JSON.stringify({ tick: this.tick, entries: this.entries, bigrams: this.bigrams }),
        );
      } catch (_) {
        /* 存储满时忽略 */
      }
    }

    record(code, word, prevWord) {
      if (!code || !word) return;
      this.load();
      const normCode = String(code).toLowerCase().replace(/[^a-z]/g, '');
      if (!normCode) return;
      this.tick += 1;
      if (!this.entries[normCode]) this.entries[normCode] = Object.create(null);
      const bucket = this.entries[normCode];
      const rec = bucket[word] || { c: 0, t: this.tick };
      rec.c = Math.min(10000, (rec.c || 0) + 1);
      rec.t = this.tick;
      bucket[word] = rec;

      if (prevWord && prevWord.length <= 6 && word.length <= 6) {
        const bgKey = prevWord + '|' + word;
        const bg = this.bigrams[bgKey] || { c: 0, t: this.tick };
        bg.c = Math.min(5000, (bg.c || 0) + 1);
        bg.t = this.tick;
        this.bigrams[bgKey] = bg;
      }

      this._prune();
      this._scheduleSave();
    }

    lookup(code) {
      this.load();
      const bucket = this.entries[code];
      if (!bucket) return null;
      const out = [];
      for (const word of Object.keys(bucket)) {
        const rec = bucket[word];
        const age = Math.max(0, this.tick - (rec.t || 0));
        const eff = (rec.c || 1) * Math.exp(-USERDB_DECAY_LAMBDA * age);
        if (eff > 0.05) out.push([word, eff, rec.c || 1]);
      }
      out.sort((a, b) => b[1] - a[1]);
      return out.length ? out : null;
    }

    bigramBonus(prevWord, nextWord) {
      if (!prevWord || !nextWord) return 0;
      let bonus = 0;
      const key = prevWord + '|' + nextWord;
      if (COMMON_BIGRAMS.has(key)) bonus += 1.35;
      this.load();
      const rec = this.bigrams[key];
      if (rec) {
        const age = Math.max(0, this.tick - (rec.t || 0));
        const eff = (rec.c || 1) * Math.exp(-USERDB_DECAY_LAMBDA * age);
        bonus += Math.min(3.5, Math.log1p(eff) * 1.4);
      }
      return bonus;
    }

    forget(code, word) {
      this.load();
      if (code && this.entries[code]) {
        delete this.entries[code][word];
        if (!Object.keys(this.entries[code]).length) delete this.entries[code];
      } else if (word) {
        for (const k of Object.keys(this.entries)) {
          if (this.entries[k][word]) {
            delete this.entries[k][word];
            if (!Object.keys(this.entries[k]).length) delete this.entries[k];
          }
        }
      }
      this._scheduleSave();
    }

    clear() {
      if (this._saveTimer) clearTimeout(this._saveTimer);
      this._saveTimer = null;
      this.tick = 1;
      this.entries = Object.create(null);
      this.bigrams = Object.create(null);
      this._loaded = true;
      try {
        const store = this._getStorage();
        if (store) store.removeItem(USERDB_STORAGE_KEY);
      } catch (_) {}
    }

    size() {
      this.load();
      let n = 0;
      for (const k of Object.keys(this.entries)) n += Object.keys(this.entries[k]).length;
      return n;
    }

    _prune() {
      const keys = Object.keys(this.entries);
      if (keys.length > USERDB_MAX_CODES) {
        keys.sort((a, b) => {
          const ta = Math.max(...Object.values(this.entries[a]).map((r) => r.t || 0));
          const tb = Math.max(...Object.values(this.entries[b]).map((r) => r.t || 0));
          return ta - tb;
        });
        for (let i = 0; i < keys.length - USERDB_MAX_CODES; i++) delete this.entries[keys[i]];
      }
      const bgKeys = Object.keys(this.bigrams);
      if (bgKeys.length > USERDB_MAX_BIGRAMS) {
        bgKeys.sort((a, b) => (this.bigrams[a].t || 0) - (this.bigrams[b].t || 0));
        for (let i = 0; i < bgKeys.length - USERDB_MAX_BIGRAMS; i++) delete this.bigrams[bgKeys[i]];
      }
    }
  }

  /* =========================================================================
   * 4. 二分查找与工具函数
   * ========================================================================= */
  function lowerBound(arr, target) {
    let lo = 0, hi = arr.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (arr[mid] < target) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  function hanziLength(s) {
    return Array.from(String(s || '')).length;
  }

  // 纠错：把常见手误拼写归一化（保留原串，生成补充边）
  function normalizeCorrector(raw) {
    return raw
      .replace(/v/g, 'v') // 词库已用 v/u 存储，保持
      .replace(/gn$/g, 'ng')
      .replace(/mg$/g, 'ng')
      .replace(/iou/g, 'iu')
      .replace(/uei/g, 'ui')
      .replace(/uen/g, 'un');
  }

  /* =========================================================================
   * 5. ImeEngine 核心类（RIME Speller + SyllableGraph + WASM Viterbi/A* + UserDB）
   * ========================================================================= */
  function ImeEngine(opts) {
    this.zh = null;
    this.syllSet = null;
    this.syllList = [];
    this.syllByInitial = Object.create(null);   // initial -> [syll, ...]
    this.syllByPrefix = Object.create(null);    // prefix -> [syll, ...]
    this.charToSylls = Object.create(null);     // hanzi -> Set(syll)
    this.fuzzyMap = Object.create(null);        // syll -> [fuzzySyll, ...]
    this.totalCharWeight = 5e8;
    this.totalWordWeight = 3e7;
    this.en = null;
    this.de = null;

    // RIME 配置项
    this.config = {
      schema: 'quanpin',   // 'quanpin' | 'xiaohe' | 'zrm' | 'ms'
      fuzzyPinyin: true,   // 模糊音开关
      userDict: true,      // UserDB 自学习词频开关
      autoCorrect: true,   // 常见拼写纠错
    };

    this.userDb = new RimeUserDb(opts && opts.storage);
    this.wasm = createWasmViterbiKernel();
    this._lastCommittedWord = '';
  }

  ImeEngine.prototype.isWasmActive = function () {
    return !!(this.wasm && this.wasm.isWasm);
  };

  ImeEngine.prototype.configure = function (opts) {
    if (!opts || typeof opts !== 'object') return;
    if (opts.schema && (opts.schema === 'quanpin' || SHUANGPIN_SCHEMAS[opts.schema])) {
      this.config.schema = opts.schema;
    }
    if (typeof opts.fuzzyPinyin === 'boolean') this.config.fuzzyPinyin = opts.fuzzyPinyin;
    if (typeof opts.userDict === 'boolean') this.config.userDict = opts.userDict;
    if (typeof opts.autoCorrect === 'boolean') this.config.autoCorrect = opts.autoCorrect;
  };

  ImeEngine.prototype.getConfig = function () {
    return Object.assign({}, this.config, {
      wasm: this.isWasmActive(),
      userWords: this.userDb.size(),
    });
  };

  ImeEngine.prototype.releaseDictionaries = function () {
    this.userDb.flush();
    this.zh?.close?.();
    this.zh = this.en = this.de = this._enLower = this._deLower = null;
    this.syllList = [];
    this.syllSet = null;
    this.syllByInitial = Object.create(null);
    this.syllByPrefix = Object.create(null);
    this.charToSylls = Object.create(null);
    this.fuzzyMap = Object.create(null);
    this.wasm = null;
    this._lastCommittedWord = '';
  };

  ImeEngine.prototype.initZh = function (dict) {
    if (!dict) return false;
    this.wasm ||= createWasmViterbiKernel();
    this.zh = dict;
    this.syllList = Array.isArray(dict.syll) ? dict.syll : [];
    this.syllSet = new Set(this.syllList);

    // 1. 统计精确语料总权重（用于标准化 log P(char) 与 log P(word)）
    let charSum = 0;
    const charToSylls = Object.create(null);
    const charsObj = dict.chars || {};
    for (const s of Object.keys(charsObj)) {
      const list = charsObj[s];
      if (!Array.isArray(list)) continue;
      for (let i = 0; i < list.length; i++) {
        const w = list[i][0];
        const wt = list[i][1] || 1;
        charSum += wt;
        if (!charToSylls[w]) charToSylls[w] = new Set();
        charToSylls[w].add(s);
      }
    }
    this.charToSylls = charToSylls;
    this.totalCharWeight = Math.max(charSum, 1e7);

    // 2. 构建音节前缀表与声母表（< 1ms，仅 414 个音节）
    const byInit = Object.create(null);
    const byPref = Object.create(null);
    for (const s of this.syllList) {
      const init = (s.startsWith('zh') || s.startsWith('ch') || s.startsWith('sh')) ? s.slice(0, 2) : s[0];
      if (!byInit[init]) byInit[init] = [];
      byInit[init].push(s);
      if (init.length === 2) {
        if (!byInit[s[0]]) byInit[s[0]] = [];
        byInit[s[0]].push(s);
      }
      for (let len = 1; len <= s.length; len++) {
        const p = s.slice(0, len);
        if (!byPref[p]) byPref[p] = [];
        byPref[p].push(s);
      }
    }
    // 按最常用单字权重排序每个前缀对应的音节，确保简拼/前缀补全优先出高频音节
    const syllTopWeight = (s) => {
      const list = charsObj[s];
      return (list && list[0]) ? list[0][1] : 1;
    };
    for (const k of Object.keys(byInit)) byInit[k].sort((a, b) => syllTopWeight(b) - syllTopWeight(a));
    for (const k of Object.keys(byPref)) byPref[k].sort((a, b) => syllTopWeight(b) - syllTopWeight(a));
    this.syllByInitial = byInit;
    this.syllByPrefix = byPref;

    // 3. 预计算 414 个音节的模糊音等价集合（区分单步模糊与双步模糊惩罚）
    const fuzzyMap = Object.create(null);
    for (const s of this.syllList) {
      const singleAlts = new Set();
      const doubleAlts = new Set();
      // 单步声母模糊
      for (const [a, b] of FUZZY_INITIAL_PAIRS) {
        if (s.startsWith(a) && (a.length === 2 || !/^[zcs]h/.test(s))) {
          const cand = b + s.slice(a.length);
          if (this.syllSet.has(cand) && cand !== s) singleAlts.add(cand);
        } else if (s.startsWith(b) && (b.length === 2 || !/^[zcs]h/.test(s))) {
          const cand = a + s.slice(b.length);
          if (this.syllSet.has(cand) && cand !== s) singleAlts.add(cand);
        }
      }
      // 单步韵母模糊
      for (const [a, b] of FUZZY_FINAL_PAIRS) {
        if (s.endsWith(a)) {
          const cand = s.slice(0, -a.length) + b;
          if (this.syllSet.has(cand) && cand !== s) singleAlts.add(cand);
        } else if (s.endsWith(b) && !s.endsWith(a)) {
          const cand = s.slice(0, -b.length) + a;
          if (this.syllSet.has(cand) && cand !== s) singleAlts.add(cand);
        }
      }
      // 双步（声母 + 韵母同时模糊，给更高惩罚）
      for (const cur of singleAlts) {
        for (const [a, b] of FUZZY_FINAL_PAIRS) {
          if (cur.endsWith(a)) {
            const cand = cur.slice(0, -a.length) + b;
            if (this.syllSet.has(cand) && cand !== s && !singleAlts.has(cand)) doubleAlts.add(cand);
          } else if (cur.endsWith(b) && !cur.endsWith(a)) {
            const cand = cur.slice(0, -b.length) + a;
            if (this.syllSet.has(cand) && cand !== s && !singleAlts.has(cand)) doubleAlts.add(cand);
          }
        }
      }
      const list = [];
      for (const fz of singleAlts) list.push([fz, -2.6]);
      for (const fz of doubleAlts) list.push([fz, -4.2]);
      if (list.length) fuzzyMap[s] = list;
    }
    this.fuzzyMap = fuzzyMap;
    return true;
  };

  ImeEngine.prototype._isSyllable = function (s) {
    return !!(this.syllSet && this.syllSet.has(String(s || '').toLowerCase()));
  };

  ImeEngine.prototype.initEn = function (words) {
    if (!Array.isArray(words)) return;
    this.en = words;
    this._enLower = words.map((w) => w.toLowerCase());
  };

  ImeEngine.prototype.initDe = function (words) {
    if (!Array.isArray(words)) return;
    this.de = words;
    this._deLower = words.map((w) => w.toLowerCase());
  };

  ImeEngine.prototype.hasZh = function () { return !!this.zh; };
  ImeEngine.prototype.hasEn = function () { return !!this.en; };
  ImeEngine.prototype.hasDe = function () { return !!this.de; };

  /* -------------------------------------------------------------------------
   * 双拼解码器（Speller Algebra）：把双拼编码串解为对应的全拼音节图
   * ------------------------------------------------------------------------- */
  ImeEngine.prototype._decodeShuangpinPair = function (c1, c2, schemaId) {
    const schema = SHUANGPIN_SCHEMAS[schemaId];
    if (!schema || !this.syllSet) return [];
    const pair = c1 + c2;
    const results = [];
    if (schema.zeroInitial[pair] && this.syllSet.has(schema.zeroInitial[pair])) {
      results.push(schema.zeroInitial[pair]);
    }
    const init = schema.initials[c1] || c1;
    const finals = schema.finals[c2] || [];
    for (const f of finals) {
      let cand = init + f;
      // 处理 j/q/x/y + v/ve -> u/ue 规范化
      if ((init === 'j' || init === 'q' || init === 'x' || init === 'y') && f === 'v') cand = init + 'u';
      if ((init === 'j' || init === 'q' || init === 'x' || init === 'y') && f === 've') cand = init + 'ue';
      if (this.syllSet.has(cand) && !results.includes(cand)) results.push(cand);
      // 兼容 n/l + v/ve
      if ((init === 'n' || init === 'l') && f === 'ue' && this.syllSet.has(init + 've') && !results.includes(init + 've')) {
        results.push(init + 've');
      }
    }
    return results;
  };

  /* -------------------------------------------------------------------------
   * RIME SyllableGraph 构建器（全拼 / 双拼 / 撇号分词 / 模糊音 / 简拼）
   * 返回 { len, rawClean, edges: Array<Array<SyllEdge>>, charMap }
   *   SyllEdge = { start, end, syll, raw, penalty, isAbbrev, isPrefix, isFuzzy }
   * ------------------------------------------------------------------------- */
  ImeEngine.prototype.buildSyllableGraph = function (rawInput, opts = {}) {
    const schema = opts.schema || this.config.schema || 'quanpin';
    const useFuzzy = opts.fuzzyPinyin !== undefined ? opts.fuzzyPinyin : this.config.fuzzyPinyin;
    const useCorrect = opts.autoCorrect !== undefined ? opts.autoCorrect : this.config.autoCorrect;

    // 保留 ' 作为显式分词屏障，过滤其余非法字符
    const cleaned = String(rawInput || '').toLowerCase().replace(/ü/g, 'v').replace(/[^a-z']/g, '');
    // 建立去撇号字符序列 + 显式分隔屏障集合（barriers[i] = true 表示位置 i 处有 '，禁止跨越）
    let chars = '';
    const barriers = new Set();
    const rawPosOf = [0]; // chars 索引 -> 原始 cleaned 索引
    for (let i = 0; i < cleaned.length; i++) {
      const ch = cleaned[i];
      if (ch === "'") {
        if (chars.length > 0) barriers.add(chars.length);
      } else {
        chars += ch;
        rawPosOf[chars.length] = i + 1;
      }
    }

    const N = Math.min(chars.length, WASM_MAX_NODES - 1);
    const activeChars = chars.slice(0, N);
    const edges = Array.from({ length: N + 1 }, () => []);

    const addEdge = (u, v, syll, penalty, flags) => {
      const arr = edges[u];
      // 去重：同一 (u, v, syll) 只保留惩罚最小的边
      for (let i = 0; i < arr.length; i++) {
        if (arr[i].end === v && arr[i].syll === syll) {
          if (penalty > arr[i].penalty) {
            arr[i].penalty = penalty;
            Object.assign(arr[i], flags);
          }
          return;
        }
      }
      arr.push({
        start: u,
        end: v,
        syll,
        raw: activeChars.slice(u, v),
        penalty,
        isAbbrev: !!flags.isAbbrev,
        isPrefix: !!flags.isPrefix,
        isFuzzy: !!flags.isFuzzy,
      });
    };

    const crossesBarrier = (u, v) => {
      for (let k = u + 1; k < v; k++) {
        if (barriers.has(k)) return true;
      }
      return false;
    };

    // 双拼模式：每 2 个按键对应一个音节（末尾允许单键声母前缀）
    if (schema !== 'quanpin' && SHUANGPIN_SCHEMAS[schema]) {
      const sp = SHUANGPIN_SCHEMAS[schema];
      for (let i = 0; i < N; i++) {
        // 仅在偶数偏移（或紧跟 ' 分隔符之后）起点解码，保持双拼节奏干净
        const segStart = i === 0 || barriers.has(i);
        if (!segStart && edges[i].length === 0) {
          // 如果前面不是合法双拼终点，仍允许偶数步进
        }
        if (i + 2 <= N && !crossesBarrier(i, i + 2)) {
          const decoded = this._decodeShuangpinPair(activeChars[i], activeChars[i + 1], schema);
          for (const s of decoded) {
            addEdge(i, i + 2, s, 0, {});
            if (useFuzzy && this.fuzzyMap[s]) {
              for (const [fz, fp] of this.fuzzyMap[s]) addEdge(i, i + 2, fz, fp, { isFuzzy: true });
            }
          }
        }
        // 末尾单键或分隔符前单键：按双拼声母展开候选音节
        if (i + 1 === N || barriers.has(i + 1)) {
          const c = activeChars[i];
          const init = sp.initials[c] || c;
          const matches = this.syllByInitial[init] || this.syllByPrefix[c] || [];
          const top = matches.slice(0, 6);
          for (let k = 0; k < top.length; k++) {
            addEdge(i, i + 1, top[k], -0.45 - k * 0.08, { isPrefix: true });
          }
        }
      }
      return { len: N, chars: activeChars, barriers, rawPosOf, edges, cleaned };
    }

    // 全拼模式：构建完整音节 DAG
    for (let i = 0; i < N; i++) {
      let hasFullFromI = false;
      const maxLen = Math.min(6, N - i);
      for (let L = maxLen; L >= 1; L--) {
        if (crossesBarrier(i, i + L)) continue;
        const sub = activeChars.slice(i, i + L);
        if (this.syllSet.has(sub)) {
          hasFullFromI = true;
          addEdge(i, i + L, sub, 0, {});
          if (useFuzzy && this.fuzzyMap[sub]) {
            for (const [fz, fp] of this.fuzzyMap[sub]) {
              addEdge(i, i + L, fz, fp, { isFuzzy: true });
            }
          }
        } else if (useCorrect && L >= 3) {
          const fixed = normalizeCorrector(sub);
          if (fixed !== sub && this.syllSet.has(fixed)) {
            hasFullFromI = true;
            addEdge(i, i + L, fixed, -1.6, { isFuzzy: true });
          }
        }
      }

      // 末尾或显式分隔符前的不完整音节前缀（如 "niha" 的 "ha"、"zho"、"x"）
      const isNgCodaG = activeChars[i] === 'g' && i > 0 && activeChars[i - 1] === 'n' && !barriers.has(i) && (i + 1 === N || barriers.has(i + 1));
      for (let L = Math.min(5, N - i); L >= 1; L--) {
        const end = i + L;
        if (end !== N && !barriers.has(end)) continue;
        if (crossesBarrier(i, end)) continue;
        if (L === 1 && isNgCodaG) continue;
        const sub = activeChars.slice(i, end);
        if (this.syllSet.has(sub)) continue;
        const prefSylls = this.syllByPrefix[sub];
        if (prefSylls && prefSylls.length) {
          const limit = L === 1 ? 4 : 6;
          for (let k = 0; k < Math.min(limit, prefSylls.length); k++) {
            addEdge(i, end, prefSylls[k], -0.4 - k * 0.06, { isPrefix: true });
          }
        }
      }

      // 声母简拼边（RIME abbrev：支持 zh/ch/sh 与单字母声母，如 nh / zgr / jttq / ni'h）
      const ch = activeChars[i];
      if (!/[aeo]/.test(ch) && !isNgCodaG) {
        // 卷舌声母 zh/ch/sh（仅在后接非韵母、分隔符或结尾时作为简拼边）
        if (i + 2 <= N && !crossesBarrier(i, i + 2)) {
          const two = activeChars.slice(i, i + 2);
          const next2 = i + 2 < N ? activeChars[i + 2] : '';
          const canAbbrev2 = i + 2 === N || barriers.has(i + 2) || !/[aeiouv]/.test(next2);
          if ((two === 'zh' || two === 'ch' || two === 'sh') && canAbbrev2) {
            const list = this.syllByInitial[two] || [];
            for (let k = 0; k < Math.min(4, list.length); k++) {
              addEdge(i, i + 2, list[k], -2.6 - k * 0.1, { isAbbrev: true });
            }
          }
        }
        // 单字母声母（仅在后接辅音、分隔符或结尾时才允许作为简拼边，避免把 xi 拆成 x(xian)+i）
        const next1 = i + 1 < N ? activeChars[i + 1] : '';
        const canAbbrev1 = i + 1 === N || barriers.has(i + 1) || !/[aeiouv]/.test(next1);
        if (canAbbrev1 && (!hasFullFromI || N <= 10)) {
          const list = this.syllByInitial[ch] || [];
          for (let k = 0; k < Math.min(3, list.length); k++) {
            addEdge(i, i + 1, list[k], -3.6 - k * 0.12, { isAbbrev: true });
          }
        }
      }
    }

    return { len: N, chars: activeChars, barriers, rawPosOf, edges, cleaned };
  };

  /* -------------------------------------------------------------------------
   * 兼容既有公共 API：segmentPinyin(input) -> 最优音节切分序列数组
   * ------------------------------------------------------------------------- */
  ImeEngine.prototype.segmentPinyin = function (input) {
    if (!this.syllSet) return [];
    const graph = this.buildSyllableGraph(input, { fuzzyPinyin: false });
    if (!graph.len) return [];
    // 提取得分最高的若干条完整音节路径
    const paths = [];
    const stack = [{ node: 0, sylls: [], score: 0 }];
    while (stack.length && paths.length < 16) {
      stack.sort((a, b) => b.score - a.score);
      const cur = stack.shift();
      if (cur.node === graph.len) {
        paths.push(cur.sylls);
        continue;
      }
      const out = graph.edges[cur.node];
      for (let i = 0; i < out.length; i++) {
        const e = out[i];
        if (e.isFuzzy) continue;
        // 更长完整音节优先，减少碎片
        const edgeScore = e.penalty + (e.end - e.start) * 0.6 - 1.0;
        stack.push({ node: e.end, sylls: cur.sylls.concat(e.syll), score: cur.score + edgeScore });
      }
      if (stack.length > 64) stack.length = 64;
    }
    return paths;
  };

  /* -------------------------------------------------------------------------
   * 词格构建器（RIME ScriptTranslator Word Lattice）：
   *   从 SyllableGraph 枚举跨 1..6 音节的词条边，计算标准化对数概率权重
   * ------------------------------------------------------------------------- */
  ImeEngine.prototype._charMatchesSyll = function (ch, syll) {
    const set = this.charToSylls[ch];
    if (!set) return true; // 生僻字或未收录单字不误杀
    if (set.has(syll)) return true;
    if (this.config.fuzzyPinyin && this.fuzzyMap[syll]) {
      for (const [fz] of this.fuzzyMap[syll]) {
        if (set.has(fz)) return true;
      }
    }
    return false;
  };

  ImeEngine.prototype._wordMatchesSylls = function (word, sylls, strictBarrier) {
    const chars = Array.from(word);
    if (chars.length !== sylls.length) return false;
    // 若无显式撇号且只有一个音节，不需要再校验；多音节带显式撇号时严格校验每个字读音
    if (strictBarrier) {
      for (let i = 0; i < chars.length; i++) {
        if (!this._charMatchesSyll(chars[i], sylls[i])) return false;
      }
    }
    return true;
  };

  ImeEngine.prototype._scoreChar = function (weight, penalty) {
    // 标准化单字 log-prob（语料总词频归一化）+ 单次切分惩罚
    return Math.log((weight + 1) / this.totalCharWeight) - 1.2 + penalty;
  };

  ImeEngine.prototype._scoreWord = function (weight, len, penalty) {
    // 标准化多字词 log-prob（rime-ice base/ext 总词频 ~ 3e7）+ 词长连贯奖励 - 单次切分惩罚
    return Math.log((weight + 1) / this.totalWordWeight) + (len - 1) * 0.45 - 1.55 + penalty;
  };

  ImeEngine.prototype._buildWordLattice = function (graph) {
    const N = graph.len;
    const wordsDict = this.zh.words || {};
    const charsDict = this.zh.chars || {};
    const abbrDict = this.zh.abbr || {};
    const useUserDb = this.config.userDict !== false;
    const hasExplicitBarriers = graph.barriers.size > 0;
    const latticeEdges = [];
    const seenEdge = new Set(); // "u|v|word"

    const pushLatticeEdge = (u, v, word, score, meta) => {
      if (latticeEdges.length >= WASM_MAX_EDGES) return;
      const key = u + '|' + v + '|' + word;
      if (seenEdge.has(key)) return;
      seenEdge.add(key);
      latticeEdges.push({
        from: u,
        to: v,
        word,
        score,
        code: meta.code,
        sylls: meta.sylls,
        rawParts: meta.rawParts || meta.sylls,
        weight: meta.weight || 0,
        type: meta.type || 'word',
        isUser: !!meta.isUser,
      });
    };

    // 对每个起点 u，沿 SyllableGraph DFS 枚举 1..6 个音节的组合路径
    for (let u = 0; u < N; u++) {
      const spanBestByCode = new Map(); // "v|code|k" -> { v, code, sylls, rawParts, penalty, isAbbrev, isPrefix, crossedBarrier }
      const dfs = (node, sylls, rawParts, code, penalty, isAbbrev, isPrefix, crossedBarrier) => {
        const k = sylls.length;
        if (k >= 1) {
          const spanKey = node + '|' + code + '|' + k;
          const prev = spanBestByCode.get(spanKey);
          if (!prev || penalty > prev.penalty) {
            spanBestByCode.set(spanKey, {
              v: node,
              code,
              sylls: sylls.slice(),
              rawParts: rawParts.slice(),
              penalty,
              isAbbrev,
              isPrefix,
              crossedBarrier,
            });
          }
        }
        if (k >= 6 || node >= N) return;
        const out = graph.edges[node];
        // 限制分支爆炸：优先精确全拼边，控制每层扩展上限
        const branchCap = k === 0 ? 10 : k <= 2 ? 6 : 4;
        let used = 0;
        for (let i = 0; i < out.length && used < branchCap; i++) {
          const e = out[i];
          // 简拼与普通音节允许混排，但避免多步纯简拼在长串上产生组合爆炸
          if (e.isAbbrev && N > 10 && k >= 3) continue;
          if (e.isFuzzy && k >= 4) continue;
          used++;
          dfs(
            e.end,
            sylls.concat(e.syll),
            rawParts.concat(e.raw),
            code + e.syll,
            penalty + e.penalty,
            isAbbrev || e.isAbbrev,
            isPrefix || e.isPrefix,
            crossedBarrier || graph.barriers.has(node),
          );
        }
      };

      dfs(u, [], [], '', 0, false, false, false);

      // 将命中的词条注入词格边
      for (const span of spanBestByCode.values()) {
        const k = span.sylls.length;
        const strict = hasExplicitBarriers && span.crossedBarrier;

        // 1. UserDB 优先注入（带指数时间衰减加权）
        if (useUserDb) {
          const uHits = this.userDb.lookup(span.code);
          if (uHits) {
            for (let i = 0; i < Math.min(4, uHits.length); i++) {
              const [word, eff] = uHits[i];
              if (hanziLength(word) !== k) continue;
              if (!this._wordMatchesSylls(word, span.sylls, strict)) continue;
              // 用户词条获得显著对数概率加成，保证常用自造词/首选词自动置顶
              const uScore = -1.6 + Math.min(5.2, Math.log1p(eff) * 1.65) + (k - 1) * 0.5 + span.penalty;
              pushLatticeEdge(u, span.v, word, uScore, {
                code: span.code,
                sylls: span.sylls,
                rawParts: span.rawParts,
                weight: Math.round(eff * 100000),
                type: 'user',
                isUser: true,
              });
            }
          }
        }

        // 2. 单音节：单字词库 chars[syll]
        if (k === 1) {
          const charList = charsDict[span.code];
          if (charList) {
            const cap = u === 0 ? 12 : 4;
            for (let i = 0; i < Math.min(cap, charList.length); i++) {
              const [ch, wt] = charList[i];
              const sc = this._scoreChar(wt, span.penalty) +
                (u === 0 ? this.userDb.bigramBonus(this._lastCommittedWord, ch) : 0);
              pushLatticeEdge(u, span.v, ch, sc, {
                code: span.code,
                sylls: span.sylls,
                rawParts: span.rawParts,
                weight: wt,
                type: span.isPrefix ? 'prefix' : 'char',
              });
            }
          }
        } else {
          // 3. 多音节：雾凇拼音词库 words[code]
          const wList = wordsDict[span.code];
          if (wList) {
            const cap = u === 0 ? 12 : 4;
            let added = 0;
            for (let i = 0; i < wList.length && added < cap; i++) {
              const [word, wt] = wList[i];
              if (!this._wordMatchesSylls(word, span.sylls, strict)) continue;
              const sc = this._scoreWord(wt, k, span.penalty) +
                (u === 0 ? this.userDb.bigramBonus(this._lastCommittedWord, word) : 0);
              pushLatticeEdge(u, span.v, word, sc, {
                code: span.code,
                sylls: span.sylls,
                rawParts: span.rawParts,
                weight: wt,
                type: span.isAbbrev ? 'abbr' : 'exact',
              });
              added++;
            }
          }
        }
      }

      // 4. 简拼直查 abbrDict（如 nh -> 你好, zgr -> 中国人, jttq -> 今天天气, rgzn -> 人工智能）
      if (this.config.schema === 'quanpin') {
        const maxAbbr = Math.min(6, N - u);
        for (let L = 2; L <= maxAbbr; L++) {
          let crossed = false;
          for (let p = u + 1; p < u + L; p++) {
            if (graph.barriers.has(p)) { crossed = true; break; }
          }
          if (crossed) continue;
          const ab = graph.chars.slice(u, u + L);
          const aList = abbrDict[ab];
          if (!aList) continue;
          // 只有当该片段并非完整音节词，或作为低优先级备选时引入
          const isSingleFullSyll = this.syllSet.has(ab);
          const abPenalty = isSingleFullSyll ? -3.4 : -1.5;
          const cap = u === 0 ? 8 : 2;
          for (let i = 0; i < Math.min(cap, aList.length); i++) {
            const [word, wt] = aList[i];
            if (hanziLength(word) !== L) continue;
            const sc = this._scoreWord(wt, L, abPenalty);
            pushLatticeEdge(u, u + L, word, sc, {
              code: ab,
              sylls: Array.from(ab),
              weight: wt,
              type: 'abbr',
            });
          }
        }
      }
    }

    // 按起点 u 升序排序（满足 WASM Viterbi 拓扑松弛前提）
    latticeEdges.sort((a, b) => a.from - b.from || b.score - a.score);
    return latticeEdges;
  };

  /* -------------------------------------------------------------------------
   * 执行 Viterbi 前向 + 后向求解（优先 WebAssembly 原生内存，异常时透明降级 JS）
   * ------------------------------------------------------------------------- */
  ImeEngine.prototype._runViterbi = function (N, edges) {
    const M = Math.min(edges.length, WASM_MAX_EDGES);
    if (this.wasm && N < WASM_MAX_NODES && M > 0) {
      const { edgeFrom, edgeTo, edgeW, dpScore, dpPrev, bwScore, viterbiDag, viterbiBackward } = this.wasm;
      for (let i = 0; i < M; i++) {
        edgeFrom[i] = edges[i].from;
        edgeTo[i] = edges[i].to;
        edgeW[i] = edges[i].score;
      }
      const best = viterbiDag(N, M);
      viterbiBackward(N, M);
      return {
        best,
        dpScore: dpScore.subarray(0, N + 1),
        dpPrev: dpPrev.subarray(0, N + 1),
        bwScore: bwScore.subarray(0, N + 1),
      };
    }

    // 数学完全等价的纯 JS 回退路径
    const dpScore = new Float64Array(N + 1).fill(-1e30);
    const dpPrev = new Int32Array(N + 1).fill(-1);
    const bwScore = new Float64Array(N + 1).fill(-1e30);
    dpScore[0] = 0;
    for (let i = 0; i < M; i++) {
      const e = edges[i];
      if (dpScore[e.from] > -1e29) {
        const cand = dpScore[e.from] + e.score;
        if (cand > dpScore[e.to]) {
          dpScore[e.to] = cand;
          dpPrev[e.to] = i;
        }
      }
    }
    bwScore[N] = 0;
    for (let i = M - 1; i >= 0; i--) {
      const e = edges[i];
      if (bwScore[e.to] > -1e29) {
        const cand = bwScore[e.to] + e.score;
        if (cand > bwScore[e.from]) bwScore[e.from] = cand;
      }
    }
    return { best: dpScore[N], dpScore, dpPrev, bwScore };
  };

  /* -------------------------------------------------------------------------
   * A* K-Best 整句解码（基于 WASM 后向精确启发式 bwScore[v] + Bigram 重打分）
   * ------------------------------------------------------------------------- */
  ImeEngine.prototype._extractKBestSentences = function (N, edges, viterbi, K) {
    if (viterbi.best <= -1e29) return [];

    // 构建邻接表 out[u] -> [edgeIndex, ...]
    const adj = Array.from({ length: N + 1 }, () => []);
    for (let i = 0; i < edges.length; i++) adj[edges[i].from].push(i);

    const sentences = [];
    const seenText = new Set();

    // 首先直接回溯 WASM 最优路径（与 A* 统一口径加上词间 Bigram 得分）
    const bestPathEdges = [];
    let cur = N;
    while (cur > 0) {
      const ei = viterbi.dpPrev[cur];
      if (ei < 0) break;
      bestPathEdges.push(edges[ei]);
      cur = edges[ei].from;
    }
    if (cur === 0 && bestPathEdges.length) {
      bestPathEdges.reverse();
      const text = bestPathEdges.map((e) => e.word).join('');
      const sylls = bestPathEdges.flatMap((e) => e.sylls);
      const rawParts = bestPathEdges.flatMap((e) => e.rawParts || e.sylls);
      let bigramTotal = 0;
      for (let i = 1; i < bestPathEdges.length; i++) {
        bigramTotal += this.userDb.bigramBonus(bestPathEdges[i - 1].word, bestPathEdges[i].word);
      }
      seenText.add(text);
      sentences.push({
        word: text,
        code: sylls.join(''),
        sylls,
        rawParts,
        consumed: N,
        score: viterbi.best + bigramTotal,
        weight: bestPathEdges.reduce((s, e) => s + (e.weight || 0), 0),
        type: bestPathEdges.length === 1 ? bestPathEdges[0].type : 'sentence',
        isUser: bestPathEdges.length === 1 && bestPathEdges[0].isUser,
        segments: bestPathEdges.map((e) => ({ word: e.word, code: e.code })),
      });
    }

    if (K <= 1) return sentences;

    // A* 优先队列提取第 2..K 条不同整句（带词间 Bigram 转移重打分）
    const open = [{
      node: 0,
      g: 0,
      f: viterbi.bwScore[0],
      words: [],
      sylls: [],
      segments: [],
      lastWord: this._lastCommittedWord || '',
    }];

    let pops = 0;
    const maxPops = Math.min(260, K * 60);
    while (open.length && sentences.length < K && pops < maxPops) {
      pops++;
      // 取 f 最高项
      let bestIdx = 0;
      for (let i = 1; i < open.length; i++) {
        if (open[i].f > open[bestIdx].f) bestIdx = i;
      }
      const st = open[bestIdx];
      open[bestIdx] = open[open.length - 1];
      open.pop();

      if (st.node === N) {
        const text = st.words.join('');
        if (!seenText.has(text)) {
          seenText.add(text);
          sentences.push({
            word: text,
            code: st.sylls.join(''),
            sylls: st.sylls,
            consumed: N,
            score: st.g,
            weight: 0,
            type: st.words.length === 1 ? 'word' : 'sentence',
            isUser: false,
            segments: st.segments,
          });
        }
        continue;
      }

      const outs = adj[st.node];
      const cap = Math.min(outs.length, 10);
      for (let i = 0; i < cap; i++) {
        const e = edges[outs[i]];
        const h = viterbi.bwScore[e.to];
        if (h <= -1e29) continue;
        const bg = st.words.length > 0 ? this.userDb.bigramBonus(st.lastWord, e.word) : 0;
        const gNext = st.g + e.score + bg;
        open.push({
          node: e.to,
          g: gNext,
          f: gNext + h,
          words: st.words.concat(e.word),
          sylls: st.sylls.concat(e.sylls),
          segments: st.segments.concat({ word: e.word, code: e.code }),
          lastWord: e.word,
        });
      }
      // 剪枝保持队列紧凑
      if (open.length > 180) {
        open.sort((a, b) => b.f - a.f);
        open.length = 120;
      }
    }

    // 若 Bigram 提升让某条句子分数超过原 #1，重新按总分排序
    sentences.sort((a, b) => b.score - a.score);
    return sentences;
  };

  /* -------------------------------------------------------------------------
   * 格式化预编辑区（RIME 风格音节分词展示，如 jin'tian'tian'qi）
   * ------------------------------------------------------------------------- */
  ImeEngine.prototype.formatPreedit = function (rawInput, bestSentence) {
    const cleaned = String(rawInput || '').toLowerCase().replace(/ü/g, 'v');
    if (!cleaned) return '';
    if (this.config.schema !== 'quanpin') {
      // 双拼：每两键空格分隔，清晰可读
      const cleanLetters = cleaned.replace(/'/g, '');
      const parts = [];
      for (let i = 0; i < cleanLetters.length; i += 2) {
        parts.push(cleanLetters.slice(i, i + 2));
      }
      return parts.join(' ');
    }
    if (bestSentence && Array.isArray(bestSentence.rawParts) && bestSentence.rawParts.length) {
      return bestSentence.rawParts.join("'").replace(/v/g, 'ü');
    }
    if (bestSentence && Array.isArray(bestSentence.sylls) && bestSentence.sylls.length) {
      return bestSentence.sylls.join("'").replace(/v/g, 'ü');
    }
    return cleaned.replace(/v/g, 'ü');
  };

  /* -------------------------------------------------------------------------
   * 中文候选主入口（完整 RIME 管线，支持长句、部分选词、翻页、双拼、模糊音）
   * ------------------------------------------------------------------------- */
  ImeEngine.prototype.getCandidates = function (input, opts) {
    opts = opts || {};
    const limit = Math.max(1, Math.min(80, opts.limit || 27));
    if (!this.zh) return [];
    const raw = String(input || '').trim();
    if (!raw) return [];

    const graph = this.buildSyllableGraph(raw, opts);
    if (!graph.len) return [];
    const N = graph.len;

    const lattice = this._buildWordLattice(graph);
    const results = [];
    const seenWord = new Set();

    const rawEnd = (charLen) => graph.rawPosOf[Math.min(charLen, N)] || graph.cleaned.length;

    const pushCand = (item) => {
      if (!item || !item.word) return;
      const dedupKey = item.word + '|' + item.consumedRaw;
      if (seenWord.has(dedupKey) || seenWord.has(item.word)) return;
      seenWord.add(dedupKey);
      seenWord.add(item.word);
      results.push(item);
    };

    // 1. WASM Viterbi + A* K-Best 整句候选（Top 3~4 句，自动覆盖全长输入）
    let bestSentence = null;
    if (lattice.length) {
      const vit = this._runViterbi(N, lattice);
      const kBest = this._extractKBestSentences(N, lattice, vit, N >= 4 ? 4 : 3);
      if (kBest.length) bestSentence = kBest[0];
      for (const s of kBest) {
        pushCand({
          word: s.word,
          weight: s.weight,
          score: s.score,
          type: s.type,
          code: s.code,
          sylls: s.sylls,
          consumed: N,
          consumedRaw: rawEnd(N),
          isUser: s.isUser,
          segments: s.segments,
          preedit: this.formatPreedit(raw, s),
        });
      }
    }

    // 2. 从位置 0 出发的全长匹配词条（精确词 / 简拼词 / 用户词）
    const fromZero = lattice.filter((e) => e.from === 0);
    const fullSpan = fromZero.filter((e) => e.to === N).sort((a, b) => b.score - a.score);
    for (const e of fullSpan) {
      if (results.length >= limit) break;
      pushCand({
        word: e.word,
        weight: e.weight,
        score: e.score,
        type: e.type,
        code: e.code,
        sylls: e.sylls,
        consumed: e.to,
        consumedRaw: rawEnd(e.to),
        isUser: e.isUser,
      });
    }

    // 3. 当无法整句覆盖到 N（例如末尾正在打一个不完整词前缀），做词库前缀补全
    if (results.length < limit && this.config.schema === 'quanpin' && !graph.barriers.size) {
      const q = graph.chars;
      const codes = this.zh.prefixCodes ? this.zh.prefixCodes(q, 40) : this.zh.codes || [];
      let idx = this.zh.prefixCodes ? 0 : lowerBound(codes, q);
      const prefHits = [];
      let scanned = 0;
      while (idx < codes.length && codes[idx].startsWith(q) && scanned < 40) {
        const list = this.zh.words[codes[idx]];
        if (list) {
          for (let j = 0; j < Math.min(3, list.length); j++) {
            prefHits.push({
              word: list[j][0],
              weight: list[j][1],
              code: codes[idx],
              consumed: N,
              consumedRaw: rawEnd(N),
              type: 'prefix',
            });
          }
        }
        idx++;
        scanned++;
      }
      prefHits.sort((a, b) => b.weight - a.weight);
      for (const p of prefHits) {
        if (results.length >= limit) break;
        pushCand(p);
      }
    }

    // 4. RIME 逐段选词候选：从位置 0 出发的较长前缀词条（长词 -> 短词 -> 首音节单字）
    //    让用户输入长句后若想改其中一段，可以直接选 2/3/4 字词，剩余拼音留在缓冲区继续组词！
    const partialSpan = fromZero
      .filter((e) => e.to < N)
      .sort((a, b) => {
        // 先按覆盖字符数降序（长词在前），同长度按得分降序
        if (b.to !== a.to) return b.to - a.to;
        return b.score - a.score;
      });
    for (const e of partialSpan) {
      if (results.length >= limit) break;
      pushCand({
        word: e.word,
        weight: e.weight,
        score: e.score,
        type: e.type,
        code: e.code,
        sylls: e.sylls,
        consumed: e.to,
        consumedRaw: rawEnd(e.to),
        isUser: e.isUser,
      });
    }

    // 5. 首音节完整单字补充（供选生僻字/多音字，支持翻页！）
    if (results.length < limit) {
      const exactFullSingle = graph.edges[0].filter((e) => e.end === N && !e.isAbbrev && !e.isPrefix && !e.isFuzzy);
      const nonAbbrevFirst = exactFullSingle.length
        ? exactFullSingle
        : graph.edges[0].filter((e) => !e.isAbbrev);
      const firstPool = nonAbbrevFirst.length ? nonAbbrevFirst : graph.edges[0];
      const firstEdges = firstPool.slice().sort((a, b) => b.penalty - a.penalty || (b.end - a.end));
      const seenSyll = new Set();
      for (const se of firstEdges) {
        if (seenSyll.has(se.syll)) continue;
        seenSyll.add(se.syll);
        const charList = (this.zh.chars && this.zh.chars[se.syll]) || [];
        for (let i = 0; i < charList.length && results.length < limit; i++) {
          pushCand({
            word: charList[i][0],
            weight: charList[i][1],
            score: this._scoreChar(charList[i][1], se.penalty),
            type: 'char',
            code: se.syll,
            sylls: [se.syll],
            consumed: se.end,
            consumedRaw: rawEnd(se.end),
          });
        }
      }
    }

    // 6. 中英混输兜底：当整串像英文单词时在靠后位置提供英文候选（雾凇拼音 melt_eng 体验）
    if (results.length < limit && this.en && graph.chars.length >= 3 && !graph.barriers.size) {
      const enHits = this.predictEn(graph.chars, 2);
      for (const ew of enHits) {
        if (results.length >= limit) break;
        pushCand({
          word: ew,
          weight: 1,
          score: -99,
          type: 'english',
          code: graph.chars,
          consumed: N,
          consumedRaw: rawEnd(N),
        });
      }
    }

    // 附带统一的 RIME 分词预编辑串到首个候选，供 OskIme 展示
    const preedit = this.formatPreedit(raw, bestSentence);
    if (results.length && !results[0].preedit) results[0].preedit = preedit;
    return results.slice(0, limit);
  };

  /* -------------------------------------------------------------------------
   * UserDB 学习接口（选词上屏时由 OskIme 自动调用）
   * ------------------------------------------------------------------------- */
  ImeEngine.prototype.recordCommit = function (code, word, segments) {
    if (this.config.userDict === false || !word) return;
    const cleanWord = String(word).trim();
    if (!cleanWord) return;
    // 记录整条提交词/整句（<= 8 字时自动习得整词，避免过长垃圾串污染词库）
    if (code && hanziLength(cleanWord) <= 8) {
      this.userDb.record(code, cleanWord, this._lastCommittedWord);
    }
    // 若由多个分段组成，同步学习各分段及其相邻 Bigram 转移
    if (Array.isArray(segments) && segments.length > 1) {
      let prev = this._lastCommittedWord;
      for (const seg of segments) {
        if (seg && seg.code && seg.word) {
          this.userDb.record(seg.code, seg.word, prev);
          prev = seg.word;
        }
      }
    }
    this._lastCommittedWord = cleanWord;
  };

  ImeEngine.prototype.forgetUserWord = function (code, word) {
    this.userDb.forget(code, word);
  };

  ImeEngine.prototype.clearUserDict = function () {
    this.userDb.clear();
    this._lastCommittedWord = '';
  };

  /* -------------------------------------------------------------------------
   * 英文 / 德文前缀预测（保持既有接口完全兼容）
   * ------------------------------------------------------------------------- */
  ImeEngine.prototype._predictLatin = function (words, lowers, prefix, limit) {
    if (!words || !prefix) return [];
    const q = String(prefix).toLowerCase();
    const out = [];
    for (let i = 0; i < lowers.length && out.length < limit; i++) {
      if (lowers[i].startsWith(q)) out.push(words[i]);
    }
    return out;
  };

  ImeEngine.prototype.predictEn = function (prefix, limit) {
    return this._predictLatin(this.en, this._enLower, prefix, limit || 9);
  };

  ImeEngine.prototype.predictDe = function (prefix, limit) {
    return this._predictLatin(this.de, this._deLower, prefix, limit || 9);
  };

  global.ImeEngine = ImeEngine;
  global.ImeEngineInstance = global.ImeEngineInstance || new ImeEngine();
})(typeof window !== 'undefined' ? window : globalThis);

if (typeof module !== 'undefined' && module.exports) {
  const g = typeof window !== 'undefined' ? window : globalThis;
  g.ImeEngine.ImeEngine = g.ImeEngine;
  g.ImeEngine.ImeEngineInstance = g.ImeEngineInstance;
  module.exports = g.ImeEngine;
}
