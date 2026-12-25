/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 * Copyright (c) 2026 B5-Software
 * This file is part of Could I Be Your Partner.
 *
 * RIME 风格 IME 管理器：
 *   - 维护逐段选词状态（confirmedSegments + active buffer）与分词预编辑（preedit）
 *   - 协调 RIME WASM ImeEngine 与 OSK 候选条、翻页（page/totalPages）
 *   - 支持撇号音节分隔（xi'an）、智能中文标点、UserDB 自学习与删词
 */
(function (global) {
  'use strict';

  // 德语变音符大写映射（ß 用正式大写 ẞ）
  const DE_UPPER = { 'ä': 'Ä', 'ö': 'Ö', 'ü': 'Ü', 'ß': 'ẞ' };

  // 中文全角标点映射（配对引号自动交替开闭）
  const ZH_PUNCT_MAP = {
    ',': '，',
    '.': '。',
    '?': '？',
    '!': '！',
    ';': '；',
    ':': '：',
    '(': '（',
    ')': '）',
    '[': '【',
    ']': '】',
    '<': '《',
    '>': '》',
    '\\': '、',
    '^': '……',
    '_': '——',
  };

  function OskIme(engine) {
    this._engine = engine || null;
    this.mode = 'zh';           // 'zh' | 'en' | 'de'
    this.shift = false;
    this.buffer = '';           // 当前未定稿拼音缓冲区（小写，可含 ' 分词符）
    this.confirmedSegments = []; // RIME 逐段已选定片段 [{ word, raw, code }]
    this.allCandidates = [];    // 引擎返回的全量候选（支持翻页）
    this.candidates = [];       // 当前页展示的候选
    this.page = 0;
    this.selected = 0;
    this.onChange = null;       // (state) => void
    this.maxCandidates = 9;
    this._justConfirmed = false;
    this._openDoubleQuote = false;
    this._openSingleQuote = false;
  }

  /* ---------- 状态 ---------- */

  OskIme.prototype.getConfirmedText = function () {
    return this.confirmedSegments.map((s) => s.word).join('');
  };

  OskIme.prototype.hasComposition = function () {
    return !!(this.buffer || this.confirmedSegments.length);
  };

  OskIme.prototype.getTotalPages = function () {
    if (!this.allCandidates.length) return 0;
    return Math.ceil(this.allCandidates.length / this.maxCandidates);
  };

  OskIme.prototype.getState = function () {
    const confirmed = this.getConfirmedText();
    const displayBuffer = this.mode === 'zh' && this.buffer
      ? this.buffer.replace(/v/g, 'ü')
      : this.buffer;
    let activePreedit = displayBuffer;
    if (this.mode === 'zh' && this.buffer) {
      activePreedit = (this.allCandidates[0] && this.allCandidates[0].preedit)
        ? this.allCandidates[0].preedit
        : displayBuffer;
    }
    const preedit = confirmed
      ? (activePreedit ? confirmed + ' ' + activePreedit : confirmed)
      : activePreedit;
    const totalPages = this.getTotalPages();
    const engine = this._engine || global.ImeEngineInstance;
    return {
      mode: this.mode,
      buffer: displayBuffer,
      preedit: preedit,
      rawBuffer: this.buffer,
      confirmedText: confirmed,
      activePreedit: activePreedit,
      candidates: this.candidates,
      selected: this.selected,
      page: this.page,
      totalPages: totalPages,
      hasPrevPage: this.page > 0,
      hasNextPage: this.page + 1 < totalPages,
      schema: engine && engine.config ? engine.config.schema : 'quanpin',
      wasmActive: !!(engine && typeof engine.isWasmActive === 'function' && engine.isWasmActive()),
    };
  };

  OskIme.prototype._emit = function () {
    if (this.onChange) this.onChange(this.getState());
  };

  OskIme.prototype.reset = function () {
    this.buffer = '';
    this.confirmedSegments = [];
    this.allCandidates = [];
    this.candidates = [];
    this.page = 0;
    this.selected = 0;
    this._justConfirmed = false;
    this._emit();
  };

  OskIme.prototype.clearBuffer = function () {
    this.reset();
  };

  OskIme.prototype.setMode = function (mode) {
    if (mode !== 'zh' && mode !== 'en' && mode !== 'de') mode = 'zh';
    this.mode = mode;
    this.reset();
  };

  OskIme.prototype.setMaxCandidates = function (n) {
    this.maxCandidates = Math.max(3, Math.min(15, n || 9));
    this._slicePage();
    this._emit();
  };

  OskIme.prototype._slicePage = function () {
    const totalPages = this.getTotalPages();
    if (totalPages === 0) {
      this.page = 0;
      this.candidates = [];
      this.selected = 0;
      return;
    }
    if (this.page >= totalPages) this.page = totalPages - 1;
    if (this.page < 0) this.page = 0;
    const start = this.page * this.maxCandidates;
    this.candidates = this.allCandidates.slice(start, start + this.maxCandidates);
    if (this.selected >= this.candidates.length) this.selected = 0;
  };

  /* ---------- 翻页 ---------- */

  OskIme.prototype.nextPage = function () {
    if (this.page + 1 >= this.getTotalPages()) return false;
    this.page += 1;
    this.selected = 0;
    this._slicePage();
    this._emit();
    return true;
  };

  OskIme.prototype.prevPage = function () {
    if (this.page <= 0) return false;
    this.page -= 1;
    this.selected = 0;
    this._slicePage();
    this._emit();
    return true;
  };

  /* ---------- 字母与分隔符输入 ---------- */

  // 处理一个按键（letter: 单字符）。返回 true 表示已消费（进入拼音缓冲）。
  OskIme.prototype.typeLetter = function (letter) {
    letter = String(letter || '');

    // 中文模式下按 Shift 开启临时英文直出（与 RIME Shift 行为一致）
    if (this.mode === 'zh' && this.shift && !this.hasComposition()) {
      return false;
    }

    // 撇号作为 RIME 音节分隔符（如 xi'an -> 西安）
    if (this.mode === 'zh' && letter === "'") {
      if (this.buffer && !this.buffer.endsWith("'")) {
        this.buffer += "'";
        this._justConfirmed = false;
        this._refreshZh();
        return true;
      }
      return false;
    }

    if (!/^[a-zA-Z]$/.test(letter) && letter !== 'ü' && letter !== 'Ü') return false;

    if (this.mode === 'zh') {
      let c = letter.toLowerCase();
      if (c === 'ü' || letter === 'Ü') c = 'v';
      if (!/^[a-z]$/.test(c)) return false;
      this.buffer += c;
      this._justConfirmed = false;
      this._refreshZh();
      return true;
    }
    return false; // en/de 模式：直接输出字母
  };

  // 返回在 en/de 或中文标点/临时英文模式下应插入的字符
  OskIme.prototype.letterForInsert = function (letter) {
    const s = String(letter || '');
    if (s.length !== 1) return s;
    if (this.mode === 'zh' && !this.shift) {
      if (s === '"') {
        this._openDoubleQuote = !this._openDoubleQuote;
        return this._openDoubleQuote ? '“' : '”';
      }
      if (s === "'") {
        this._openSingleQuote = !this._openSingleQuote;
        return this._openSingleQuote ? '‘' : '’';
      }
      if (ZH_PUNCT_MAP[s]) return ZH_PUNCT_MAP[s];
    }
    if (this.shift) return DE_UPPER[s] || s.toUpperCase();
    return s.toLowerCase();
  };

  OskIme.prototype._refreshZh = function () {
    if (this.mode !== 'zh') return;
    const engine = this._engine || global.ImeEngineInstance;
    const fetchLimit = Math.max(45, this.maxCandidates * 6);
    this.allCandidates = (engine && engine.hasZh() && this.buffer)
      ? engine.getCandidates(this.buffer, { limit: fetchLimit })
      : [];
    this.page = 0;
    this.selected = 0;
    this._slicePage();
    this._emit();
  };

  // en/de 模式：根据当前输入前缀刷新预测候选
  OskIme.prototype._refreshLatin = function () {
    if (this.mode === 'zh') return;
    const preds = this.predict(this.buffer, this.maxCandidates * 6);
    this.allCandidates = preds.map((w) => ({ word: w, weight: 0, type: 'predict', code: this.buffer }));
    this.page = 0;
    this.selected = 0;
    this._slicePage();
    this._emit();
  };

  // 供 OSK 同步 en/de 当前单词前缀并更新预测
  OskIme.prototype.setLatinBuffer = function (prefix) {
    if (this.mode === 'zh') return;
    this.buffer = String(prefix || '');
    this._refreshLatin();
  };

  /* ---------- RIME 退格（优先回退刚定稿分段，否则逐字母退格） ---------- */

  OskIme.prototype.backspace = function () {
    if (this.mode === 'zh') {
      if (this._justConfirmed && this.confirmedSegments.length) {
        const last = this.confirmedSegments.pop();
        this.buffer = last.raw + this.buffer;
        this._justConfirmed = false;
        this._refreshZh();
        return null;
      }
      if (this.buffer) {
        this.buffer = this.buffer.slice(0, -1);
        if (!this.buffer && this.confirmedSegments.length) {
          const last = this.confirmedSegments.pop();
          this.buffer = last.raw;
        }
        this._refreshZh();
        return null;
      }
      if (this.confirmedSegments.length) {
        const last = this.confirmedSegments.pop();
        this.buffer = last.raw;
        this._refreshZh();
        return null;
      }
      return null;
    }
    if (!this.buffer) return null;
    this.buffer = this.buffer.slice(0, -1);
    this._refreshLatin();
    return null;
  };

  OskIme.prototype.clearInput = function () {
    this.reset();
  };

  /* ---------- RIME 逐段选词与最终上屏 + UserDB 学习 ---------- */

  OskIme.prototype.commitSelected = function (idx) {
    if (this.mode !== 'zh') return null;
    const i = idx === undefined ? this.selected : idx;
    const cand = this.candidates[i];
    if (!cand) return null;

    const consumedRaw = typeof cand.consumedRaw === 'number'
      ? cand.consumedRaw
      : this.buffer.length;

    // 部分选词：仅消费前段音节，保留剩余缓冲区继续 RIME 组词！
    if (consumedRaw > 0 && consumedRaw < this.buffer.length) {
      const takenRaw = this.buffer.slice(0, consumedRaw);
      const restRaw = this.buffer.slice(consumedRaw).replace(/^'+/, '');
      if (restRaw.length > 0) {
        this.confirmedSegments.push({
          word: cand.word,
          raw: takenRaw,
          code: cand.code || takenRaw.replace(/'/g, ''),
        });
        this.buffer = restRaw;
        this._justConfirmed = true;
        this._refreshZh();
        return null; // 尚未完成整串，不立即注入输入框
      }
    }

    // 全部消费完毕：合并所有已选定分段 + 本次候选，提交并训练 UserDB
    const segments = this.confirmedSegments.map((s) => ({ word: s.word, code: s.code }));
    if (Array.isArray(cand.segments) && cand.segments.length > 1) {
      for (const s of cand.segments) segments.push({ word: s.word, code: s.code });
    } else {
      segments.push({ word: cand.word, code: cand.code || this.buffer.replace(/'/g, '') });
    }

    const fullWord = this.getConfirmedText() + cand.word;
    const fullCode = segments.map((s) => s.code || '').join('');
    const engine = this._engine || global.ImeEngineInstance;
    if (engine && typeof engine.recordCommit === 'function' && cand.type !== 'english') {
      engine.recordCommit(fullCode, fullWord, segments);
    }

    this.reset();
    return fullWord;
  };

  OskIme.prototype.forgetCandidate = function (idx) {
    if (this.mode !== 'zh') return false;
    const i = idx === undefined ? this.selected : idx;
    const cand = this.candidates[i];
    const engine = this._engine || global.ImeEngineInstance;
    if (!cand || !engine || typeof engine.forgetUserWord !== 'function') return false;
    engine.forgetUserWord(cand.code || '', cand.word);
    this._refreshZh();
    return true;
  };

  OskIme.prototype.select = function (idx) {
    if (this.mode !== 'zh') return;
    if (idx >= 0 && idx < this.candidates.length) {
      this.selected = idx;
      this._emit();
    }
  };

  OskIme.prototype.cycleNext = function () {
    if (this.mode !== 'zh' || !this.candidates.length) return;
    if (this.selected + 1 < this.candidates.length) {
      this.selected += 1;
      this._emit();
    } else if (!this.nextPage()) {
      this.selected = 0;
      this._emit();
    }
  };

  OskIme.prototype.cyclePrev = function () {
    if (this.mode !== 'zh' || !this.candidates.length) return;
    if (this.selected > 0) {
      this.selected -= 1;
      this._emit();
    } else if (this.prevPage()) {
      this.selected = Math.max(0, this.candidates.length - 1);
      this._emit();
    } else {
      this.selected = this.candidates.length - 1;
      this._emit();
    }
  };

  OskIme.prototype.commitBuffer = function () {
    if (this.mode !== 'zh' || !this.hasComposition()) return '';
    const out = this.getConfirmedText() + this.buffer;
    this.reset();
    return out;
  };

  /* ---------- 英文/德文预测补全 ---------- */

  OskIme.prototype.predict = function (prefix, limit = this.maxCandidates) {
    const engine = this._engine || global.ImeEngineInstance;
    if (this.mode === 'en') return engine.predictEn(prefix, limit);
    if (this.mode === 'de') return engine.predictDe(prefix, limit);
    return [];
  };

  global.OskIme = OskIme;
})(typeof window !== 'undefined' ? window : globalThis);

if (typeof module !== 'undefined' && module.exports) {
  module.exports = (typeof window !== 'undefined' ? window.OskIme : globalThis.OskIme);
}
