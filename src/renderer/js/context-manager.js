/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 * Copyright (c) 2026 B5-Software
 *
 * This file is part of Could I Be Your Partner.
 *
 * Context Window Intelligent Manager
 * Three-layer compaction strategy inspired by claude-code-ref:
 *   1. MicroCompact — clear stale tool results (no API call)
 *   2. Session摘要   — LLM-based semantic summary (one API call)
 *   3. Hard truncate — emergency fallback (drop oldest)
 * Token estimation ratios (heuristic; tuned for mixed CJK + code).
 */

const TOKENS_PER_CJK_CHAR = 1.5;
const TOKENS_PER_OTHER_CHAR = 0.4;
const MESSAGE_OVERHEAD_TOKENS = 4;

// MicroCompact config
const MICROCOMPACT_KEEP_LAST = 4; // keep the last N tool results intact
const MICROCOMPACT_TRUNCATE_TO = 120; // truncate old tool results to this length

// Summary config
const SUMMARY_KEEP_LAST_DEFAULT = 6;
const SUMMARY_MAX_TRANSCRIPT_CHARS = 12000; // cap transcript fed to summarizer
const SUMMARY_MAX_TOOL_RESULT_CHARS = 600; // each tool result in transcript

// Compaction watermark policy (借鉴 DeepSeek Harness compaction-basic，自研实现)
// - thresholdRatio：输入包络（system+tools+messages+输出预留）超过窗口该比例时触发压缩
// - retainRatio：最近保留尾巴占窗口比例（token 预算制，替代"最近 N 条"）
// - 实际值可由 settings.contextCompaction 覆盖
const COMPACT_THRESHOLD_RATIO = 0.80;
const COMPACT_RETAIN_RATIO = 0.16;
const COMPACT_RETAIN_MIN_TOKENS = 1024;

// 结构化摘要输出模板（八段式，借鉴 dsh compaction-basic，中文化）
const STRUCTURED_SUMMARY_TEMPLATE = [
  '## 主要请求与意图',
  '- （用户原始与演化的目标；措辞必须精确处请逐字引用）',
  '',
  '## 关键技术概念',
  '- （涉及的技术、框架、约定）',
  '',
  '## 文件与代码',
  '- （精确路径：为什么重要、关键改动或片段）',
  '',
  '## 错误与修复',
  '- （错误：如何解决，以及相关用户反馈）',
  '',
  '## 待办事项',
  '- （明确要求但尚未完成的工作）',
  '',
  '## 当前进度',
  '- （检查点时刻正在做什么）',
  '',
  '## 下一步',
  '- （与最近请求直接衔接的单个下一步动作，没有则写"(无)"）',
  '',
  '## 关键上下文',
  '- （决策与理由、约束、用户偏好、待确认问题、继续所需数据）'
].join('\n');

// 压缩 checkpooint 前言：让模型把摘要当作已确立背景，直接续作而非复述
const COMPACT_CHECKPOINT_PREAMBLE =
  '这是一条自动生成的上下文检查点，浓缩了此前一段对话以释放上下文空间。'
  + '请将其中内容视为已确立的背景，直接在此基础上继续工作，不要复述，也不要提及"摘要"本身。';

class ContextManager {
  constructor(maxTokens = 8192, options = {}) {
    // 宿主（可选）：提供 summarizeLLM 等能力；未注入时回退 window.api（渲染进程）
    this.host = options && options.host ? options.host : null;
    this.maxTokens = maxTokens;
    this.outputReserve = 0; // 输出预留：为模型生成回复保留的 token 空间
    // 上下文管理器与历史记录解耦（参考 claude-code-ref 的 transcript/context 边界设计）：
    //   - messages: 工作上下文（可被压缩/截断/清理），仅供 LLM 调用使用
    //   - historyMessages: 完整历史记录（transcript，append-only，永不破坏）
    //   两个数组共享消息对象引用，但上下文管理器的所有修改都采用
    //   "replace-not-mutate" 模式（替换数组元素而非原地修改字段），
    //   从而保证 historyMessages 中的原始消息对象永远不被破坏。
    this.messages = [];
    this.historyMessages = [];
    this.pinnedMessages = []; // Important messages that should not be removed
    this.systemPrompt = null;
    this._latestSystemPrompt = '';
    this._contextSources = new Map();
    this._transientSources = new Map(); // Recall is never persisted or summarized.
    this._goalRecall = new WeakMap();
    this._admittedSources = null;
    this._epochCheckpoint = -1;
    this.summaries = []; // Compressed history summaries
    this.compactBoundaries = []; // CompactBoundary tracking
    this._msgTokenCache = new WeakMap(); // 消息对象 -> token 估算值（避免重复全量正则扫描）
    // ---- 真实计量（Phase A1）----
    // 工具 schema 是输入包络的大头（270+ 工具 ≈ 数万 token），必须计入预算，
    // 否则 UI 圆环与压缩阈值系统性低估，API 先溢出而管理器无感知。
    this.toolSchemaTokens = 0;
    // 启发式估算与真实 tokenizer 存在偏差（尤其 CJK）。用 API 返回的
    // 真实 prompt_tokens 做滑动校准，把估算值往真实值拉齐。
    this.tokenCalibration = 1.0;
    // ---- API 真实基线（Tier0）----
    // 每次成功响应后用 provider 返回的 prompt_tokens 锚定真实占用；
    // 追加式对话下：真实占用 = 基线 + 基线之后新增消息的估算。
    // 压缩/剪枝/清空/换系统提示词会失效，下一次 API 响应自动重锚。
    this.realBasis = null; // { promptTokens, msgCount, envelopeHash, model, ts }
    // 压缩事务锁：{ id, start, end, inProgress }。内存 + 会话状态持久化，
    // 崩溃后孤儿锁可检测（借鉴 dsh compaction/start…end 括号）。
    this.compactionLock = null;
    this.compactionState = null;
    this.checkpointCount = 0;
    this.checkpointIndexes = new Set(); // messages 中 checkpoint 消息的下标（字节冻结）
    this.prunedIndexes = new Set(); // 已被 Tier0 剪枝的消息下标（不再二次改写，保证字节稳定）
  }

  /** LLM 能力门面：优先宿主（无头/测试），否则回退渲染进程的 window.api。 */
  get llmApi() {
    if (this.host && this.host.api) return this.host.api;
    return typeof window !== 'undefined' && window ? window.api : null;
  }

  setMaxTokens(max) {
    this.maxTokens = max;
  }

  // 设置输出预留（模型生成回复需要保留的空间），
  // 用于触发器和 lightTrim 判断：占用 = 当前输入 + 输出预留
  setOutputReserve(reserve) {
    this.outputReserve = Math.max(0, Number(reserve) || 0);
  }

  setSystemPrompt(prompt) {
    if (typeof prompt !== 'string') return; // unavailable observations retain the last value
    this._latestSystemPrompt = prompt;
    if (!this._admittedSources) this.systemPrompt = { role: 'system', content: prompt };
  }

  // Observe now; admit only between complete provider/tool turns. Empty strings revoke a source.
  setContextSource(name, content) {
    if (typeof content === 'string') this._contextSources.set(name, content);
  }

  setTransientContextSource(name, content) {
    if (typeof content !== 'string' || this._transientSources.get(name) === content) return;
    this._transientSources.set(name, content);
    this.invalidateRealBasis();
  }

  // Recall follows each admitted user turn, including turns outside Goal mode. Keep the provider-only
  // copy out of the transcript, checkpoint replay, undo and disk snapshots.
  setGoalRecall(_active, content, revision) {
    if (revision !== this._recallRevision) {
      if (this._hasGoalRecall) this.invalidateRealBasis();
      this._goalRecall = new WeakMap();
      this._hasGoalRecall = false;
      this._recallRevision = revision;
    }
    const turn = this.messages.findLast(m => this._isUserTurn(m));
    if (!turn || this._goalRecall.has(turn)) return;
    if (!content) { this._goalRecall.set(turn, turn); return; }
    const note = '【自动记忆 · 仅供参考，以本轮用户要求为准】\n' + content + '\n\n';
    const parts = Array.isArray(turn.content)
      ? [{ type: 'text', text: note }, ...turn.content] : note + turn.content;
    this._goalRecall.set(turn, { ...turn, content: parts });
    this._hasGoalRecall = true;
    if (this.realBasis?.msgCount > this.messages.indexOf(turn)) this.invalidateRealBasis();
  }

  getRequestSystemPrompt() {
    const extra = [...this._transientSources].filter(([, text]) => text)
      .map(([name, text]) => `【${name}】\n${text}`).join('\n\n');
    if (!extra) return this.systemPrompt;
    return { role: 'system', content: (this.systemPrompt?.content || '') + '\n\n' + extra };
  }

  resetContextSources() {
    this._contextSources.clear();
    this._admittedSources = null;
    this.invalidateRealBasis();
  }

  addRuntimeUpdate(content, source, changedSources) {
    // Keep the original history and tool result intact. Only annotate a fresh
    // result or user turn, never a prefix the model has already seen.
    const previous = this.messages.at(-1);
    const target = previous?.metadata?.inlineTo ??
      (previous?.role === 'tool' || this._isUserTurn(previous) ? previous.metadata?.messageId : null);
    const inlineTo = target && target !== this._presentedTail ? target : undefined;
    this.addMessage({
      role: 'user', content,
      metadata: { kind: 'context-update', source, at: Date.now(), ...(inlineTo && { inlineTo }), ...(changedSources && { changedSources }) },
    });
  }

  _appendForRequest(result, end, memory) {
    for (let i = 0; i < end; i++) {
      const m = this.messages[i];
      const target = m.metadata?.kind === 'context-update' && m.metadata.inlineTo;
      const previous = result.at(-1);
      if (target && previous?.metadata?.messageId === target) {
        const note = '\n\n' + m.content;
        const content = Array.isArray(previous.content)
          ? [...previous.content, { type: 'text', text: note }] : previous.content + note;
        result[result.length - 1] = { ...previous, content };
      } else {
        result.push(memory ? this._goalRecall.get(m) || m : m);
      }
    }
  }

  admitContextUpdates() {
    const current = new Map([['系统提示', this._latestSystemPrompt], ...this._contextSources]);
    if (!this._admittedSources || this._epochCheckpoint !== this.checkpointCount) {
      // A completed checkpoint starts a fresh epoch. Superseded runtime updates stay in
      // the durable transcript, but cannot override the current baseline in working context.
      const old = this.messages;
      const indexes = new Map();
      this.messages = old.filter((msg, index) => {
        if (msg.metadata?.kind === 'context-update') return false;
        indexes.set(index, indexes.size);
        return true;
      });
      const remap = (values) => [...values].filter(i => indexes.has(i)).map(i => indexes.get(i));
      this.pinnedMessages = remap(this.pinnedMessages);
      this.checkpointIndexes = new Set(remap(this.checkpointIndexes));
      this.prunedIndexes = new Set(remap(this.prunedIndexes));
      const sources = [...this._contextSources].filter(([, value]) => value)
        .map(([name, value]) => `【${name}】\n${value}`).join('\n\n');
      this.systemPrompt = { role: 'system', content: this._latestSystemPrompt + (sources ? '\n\n' + sources : '') };
      this._admittedSources = current;
      this._epochCheckpoint = this.checkpointCount;
      this.invalidateRealBasis();
      return true;
    }
    const changed = [...current].filter(([name, value]) => (this._admittedSources.get(name) || '') !== (value || ''));
    if (!changed.length) return false;
    this.addRuntimeUpdate(
      '【运行时状态变化，仅供参考，无需回应】同名状态以此为准。\n\n'
        + changed.map(([name, value]) => `【${name}】\n${value || '该来源已撤销，不再采用先前内容。'}`).join('\n\n'),
      'runtime', changed.map(([name]) => name),
    );
    this._admittedSources = current;
    return true;
  }

  // 由 agent 在每次计算工具 schema 后调用：把 tools 计入上下文预算。
  // 估算口径与工具页一致：JSON 字符串长度 / 4（每 token ≈ 4 字符）。
  setToolSchemaTokens(tokens) {
    this.toolSchemaTokens = Math.max(0, Number(tokens) || 0);
  }

  // 用 API 真实 usage 校准估算器。
  // actualPromptTokens: provider 返回的 prompt_tokens；estimatedTokens: 我方当次估算。
  // EWMA 平滑，防止单次异常扰动；clamp 到 [0.5, 2.0] 防失控。
  calibrateTokens(actualPromptTokens, estimatedTokens) {
    const actual = Number(actualPromptTokens);
    const estimated = Number(estimatedTokens);
    if (!Number.isFinite(actual) || !Number.isFinite(estimated) || actual <= 0 || estimated <= 0) return;
    const ratio = actual / estimated;
    if (ratio <= 0 || ratio > 4) return; // 明显异常样本丢弃
    const alpha = 0.25;
    const next = this.tokenCalibration * (1 - alpha) + ratio * alpha;
    this.tokenCalibration = Math.min(2.0, Math.max(0.5, next));
  }

  estimateTokens(text) {
    if (!text) return 0;
    const cjkCount = (text.match(/[\u4e00-\u9fff\u3400-\u4dbf]/g) || []).length;
    const otherCount = text.length - cjkCount;
    return Math.ceil(cjkCount * TOKENS_PER_CJK_CHAR + otherCount * TOKENS_PER_OTHER_CHAR);
  }

  estimateMessageTokens(msg) {
    let tokens = MESSAGE_OVERHEAD_TOKENS;
    tokens += this.estimateTokens(msg.role);
    if (typeof msg.content === 'string') {
      tokens += this.estimateTokens(msg.content);
    } else if (Array.isArray(msg.content)) {
      // 多模态 content 数组：文本部分正常估算，图片部分按固定 token 计（与 OpenAI vision 估算一致）
      for (const part of msg.content) {
        if (part.type === 'text') tokens += this.estimateTokens(part.text || '');
        else if (part.type === 'image_url') tokens += 765; // 图片 token 估算（detail:auto ≈ 765 tokens）
      }
    }
    if (msg.tool_calls) {
      tokens += this.estimateTokens(JSON.stringify(msg.tool_calls));
    }
    // 盲点修正：reasoning / name / tool_call_id 也会进入请求体
    if (msg.reasoning) tokens += this.estimateTokens(String(msg.reasoning));
    if (msg.reasoning_content) tokens += this.estimateTokens(String(msg.reasoning_content));
    if (msg.name) tokens += this.estimateTokens(String(msg.name));
    if (msg.tool_call_id) tokens += this.estimateTokens(String(msg.tool_call_id));
    // 未知模型安全余量：估算偏低会导致上下文溢出，宁可高估
    return Math.ceil(tokens * 1.0);
  }

  // 未乘校准因子的原始估算（供校准器使用；校准因子按 raw 与实际值之比更新）
  getRawTotalTokens() {
    let total = 0;
    const requestSystem = this.getRequestSystemPrompt();
    if (requestSystem) total += this.estimateMessageTokens(requestSystem);
    // 摘要在 getMessages() 中作为 system 消息前置，估算必须计入
    if (Array.isArray(this.summaries) && this.summaries.length) {
      total += this.estimateTokens(JSON.stringify(this.summaries));
    }
    for (const msg of this.messages) {
      total += this.estimateMessageTokens(this._goalRecall.get(msg) || msg);
    }
    // 工具 schema 计入预算；估算整体乘校准因子
    return total + this.toolSchemaTokens;
  }

  // 输入包络指纹：系统提示词/工具 schema/摘要长度变化会让真实基线失效
  _envelopeHash() {
    const summaryLen = Array.isArray(this.summaries) ? JSON.stringify(this.summaries).length : 0;
    const systemLen = String(this.getRequestSystemPrompt()?.content || '').length;
    return `${systemLen}|${this.toolSchemaTokens}|${summaryLen}|${this.checkpointCount || 0}`;
  }

  // 用 API 真实 prompt_tokens 锚定基线（Tier0：真实用量优先）
  setRealBasis(promptTokens, model) {
    const actual = Number(promptTokens);
    if (!Number.isFinite(actual) || actual <= 0 || actual > 100000000) return false;
    this.realBasis = {
      promptTokens: actual,
      msgCount: this.messages.length,
      envelopeHash: this._envelopeHash(),
      model: model || '',
      ts: Date.now()
    };
    return true;
  }

  invalidateRealBasis() {
    this.realBasis = null;
  }

  isRealBasisValid() {
    const basis = this.realBasis;
    return !!(basis && basis.envelopeHash === this._envelopeHash() && this.messages.length >= basis.msgCount);
  }

  getTotalTokens() {
    const basis = this.realBasis;
    if (basis && basis.envelopeHash === this._envelopeHash() && this.messages.length >= basis.msgCount) {
      let appended = 0;
      for (let i = basis.msgCount; i < this.messages.length; i++) {
        appended += this.estimateMessageTokens(this._goalRecall.get(this.messages[i]) || this.messages[i]);
      }
      return Math.ceil(basis.promptTokens + appended);
    }
    const raw = this.getRawTotalTokens();
    return Math.ceil(raw * this.tokenCalibration);
  }

  addMessage(msg) {
    msg = { ...msg, metadata: { ...msg.metadata, messageId: msg.metadata?.messageId || `msg-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}` } };
    // 同时追加到上下文与历史记录（共享引用）。
    // 历史记录不会被任何压缩/清理操作破坏（参见 lightTrim/microCompact/sanitize
    // 均采用 replace-not-mutate 模式）。
    this.messages.push(msg);
    this.historyMessages.push(msg);
    // 安全阀：仅对刚追加的"病态超大"单条工具结果做兜底截断（防单步溢出），
    // 常规压缩交给 step 边界的 Tier0 剪枝，不再每轮追加都全量扫描/破坏工作视图。
    this._emergencyTrimOne(msg);
  }

  /**
   * A v2 working snapshot owns its contents and ordering, including an empty
   * context. Only the v1 migration needs to look up transcript IDs. Old files
   * without any snapshot are imported once as an uncompressed conversation.
   */
  loadFromHistory(messages, workingState) {
    const transcript = Array.isArray(messages) ? messages.map(msg => ({
      ...msg,
      metadata: { ...msg.metadata, messageId: msg.metadata?.messageId || `msg-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}` },
    })) : [];
    let working;
    if (workingState != null) {
      if (![1, 2].includes(workingState.version ?? 1) || !Array.isArray(workingState.entries))
        throw new Error('INVALID_WORKING_CONTEXT');
      const legacy = workingState.version !== 2
        ? new Map(transcript.map(m => [m.metadata.messageId, m])) : null;
      working = workingState.entries.map(entry => {
        const message = legacy && entry?.historyId ? legacy.get(entry.historyId) : entry?.message;
        if (!message || typeof message.role !== 'string') throw new Error('INVALID_CONTEXT_MESSAGE');
        return message;
      });
    } else {
      working = transcript.filter(m => m.metadata.kind !== 'context-update' && m.metadata.contextExcluded !== true);
    }
    this.clear();
    this.historyMessages = transcript;
    this.messages = working;
    if (!workingState) return;
    const indices = list => Array.isArray(list)
      ? list.filter(i => Number.isInteger(i) && i >= 0 && i < this.messages.length) : [];
    this.summaries = Array.isArray(workingState.summaries) ? workingState.summaries.slice() : [];
    this.compactBoundaries = Array.isArray(workingState.boundaries) ? workingState.boundaries.slice() : [];
    this.checkpointCount = Number(workingState.checkpointCount) || 0;
    this.checkpointIndexes = new Set(this.messages.flatMap((m, i) => m.metadata?.kind === 'compaction-checkpoint' ? [i] : []));
    this.prunedIndexes = new Set(indices(workingState.prunedIndexes));
    this.pinnedMessages = indices(workingState.pinnedMessages);
    this.compactionState = ['queued', 'running'].includes(workingState.compaction?.phase) ? null : workingState.compaction || null;
    if (workingState.systemPrompt?.role === 'system' && typeof workingState.systemPrompt.content === 'string')
      this.systemPrompt = { ...workingState.systemPrompt };
    const sources = workingState.admittedSources;
    if (Array.isArray(sources)) {
      this._admittedSources = new Map(sources.filter(pair =>
        Array.isArray(pair) && typeof pair[0] === 'string' && typeof pair[1] === 'string'));
      this._contextSources = new Map(this._admittedSources);
      this._contextSources.delete('系统提示');
    }
    this._latestSystemPrompt = this._admittedSources?.get('系统提示') ?? this.systemPrompt?.content ?? '';
    this._epochCheckpoint = workingState.epochCheckpoint ?? this.checkpointCount;
    this._presentedTail = workingState.presentedTail;
    const plugin = workingState.pluginRuntime;
    if (Array.isArray(plugin?.notes)) {
      const anchors = new Set(this.messages.map(m => m.metadata?.messageId).filter(Boolean));
      this.pluginRuntime = {
        epoch: plugin.epoch, tail: plugin.tail,
        notes: plugin.notes.filter(n => anchors.has(n?.id) && typeof n.content === 'string' && typeof n.snapshot === 'string'),
      };
    }
    this.setToolSchemaTokens(workingState.toolSchemaTokens);
    const multiplier = Number(workingState.tokenCalibration);
    if (multiplier >= 0.5 && multiplier <= 2) this.tokenCalibration = multiplier;
    const basis = workingState.realBasis;
    if (Number.isInteger(basis?.msgCount) && basis.msgCount >= 0 && basis.msgCount <= this.messages.length &&
        Number.isFinite(basis.promptTokens) && basis.promptTokens > 0 && basis.promptTokens <= 100000000 &&
        basis.envelopeHash === this._envelopeHash()) this.realBasis = { ...basis };
  }

  exportWorkingState() {
    let pluginRuntime;
    if (this.pluginRuntime?.notes?.length) {
      const anchors = new Set(this.messages.map(m => m.metadata?.messageId).filter(Boolean));
      const notes = this.pluginRuntime.notes.filter(n => anchors.has(n.id));
      if (notes.length) pluginRuntime = { ...this.pluginRuntime, notes };
    }
    return {
      pluginRuntime,
      version: 2,
      // Immutable messages are shared in memory. Every persisted entry is complete.
      entries: this.messages.map(message => ({ message })),
      summaries: this.summaries.slice(), boundaries: this.compactBoundaries.slice(),
      checkpointCount: this.checkpointCount, epochCheckpoint: this._epochCheckpoint,
      prunedIndexes: [...this.prunedIndexes], pinnedMessages: this.pinnedMessages.slice(),
      systemPrompt: this.systemPrompt, admittedSources: this._admittedSources ? [...this._admittedSources] : null,
      presentedTail: this._presentedTail,
      toolSchemaTokens: this.toolSchemaTokens,
      tokenCalibration: this.tokenCalibration,
      // A provider-only recall or dossier cannot be restored from a disk snapshot.
      realBasis: !this._hasGoalRecall && this.isRealBasisValid() && ![...this._transientSources.values()].some(Boolean)
        ? { ...this.realBasis } : null,
      compaction: ['queued', 'running'].includes(this.compactionState?.phase) ? null : this.compactionState
    };
  }

  removeHistoryMessages(ids, { keepHistory = false } = {}) {
    const removed = new Set(ids);
    // Provider notes attached to a deleted tool/user must not become standalone user turns.
    for (const { metadata } of this.messages) {
      if (metadata?.kind === 'context-update' && metadata.inlineTo && removed.has(metadata.inlineTo))
        removed.add(metadata.messageId);
    }
    const inSummary = this.messages.some(m => m.metadata?.compactedIds?.some(id => removed.has(id)));
    this.historyMessages = keepHistory
      ? this.historyMessages.map(m => removed.has(m.metadata?.messageId) ? {...m, metadata: {...m.metadata, contextExcluded: true}} : m)
      : this.historyMessages.filter(m => !removed.has(m.metadata?.messageId));
    const old = this.messages, retained = [], positions = new Map();
    const readmit = new Set();
    let unknownUpdate = false;
    old.forEach((message, index) => {
      if (removed.has(message.metadata?.messageId)) {
        const meta = message.metadata;
        if (meta?.kind === 'context-update') {
          if (Array.isArray(meta.changedSources)) {
            for (const name of meta.changedSources) readmit.add(name);
          } else if (meta.source === 'runtime') {
            // Older updates have no key list. Re-announce at the next tail only.
            for (const name of this._admittedSources?.keys() || []) readmit.add(name);
          } else if (!meta.source) unknownUpdate = true;
        }
        return;
      }
      positions.set(index, retained.length); retained.push(message);
    });
    const remap = indices => new Set([...indices].filter(i => positions.has(i)).map(i => positions.get(i)));
    this.checkpointIndexes = remap(this.checkpointIndexes);
    this.prunedIndexes = remap(this.prunedIndexes);
    this.pinnedMessages = [...remap(this.pinnedMessages)];
    this.messages = retained;
    if (readmit.size && this._admittedSources) {
      this._admittedSources = new Map(this._admittedSources);
      for (const name of readmit) this._admittedSources.delete(name);
    } else if (unknownUpdate && !this.messages.some(m => m.metadata?.kind === 'context-update')) {
      this._admittedSources = null;
    }
    if (old.length !== retained.length) this.invalidateRealBasis();
    return { ok: true, removedFromSummary: false, retainedInSummary: inSummary };
  }

  /**
   * 获取完整历史记录（transcript），用于持久化保存。
   * 返回的是 historyMessages 的浅拷贝，调用方可安全序列化。
   */
  getHistoryMessages() {
    return this.historyMessages.slice();
  }

  addUserMessage(content, metadata) {
    this.addMessage({ role: 'user', content, ...(metadata ? { metadata } : {}) });
  }

  addAssistantMessage(content, toolCalls, reasoning, reasoningState) {
    const msg = { role: 'assistant', content: content || '' };
    if (toolCalls && toolCalls.length > 0) msg.tool_calls = toolCalls;
    if (reasoning) msg.reasoning = reasoning;
    if (reasoningState?.reasoningKind) msg.reasoningKind = reasoningState.reasoningKind;
    if (reasoningState?.providerReasoning) msg.providerReasoning = reasoningState.providerReasoning;
    this.addMessage(msg);
  }

  /**
   * 添加系统消息到上下文（用于保存错误提示、子代理摘要、审批决策等可见内容）
   * 系统消息不会被 LLM 直接读取（取决于 provider 实现），但会保存到历史记录中
   * 以便用户重新加载历史时能看到完整的对话上下文。
   */
  addSystemMessage(content, metadata) {
    const msg = { role: 'system', content };
    if (metadata && typeof metadata === 'object') {
      msg.metadata = metadata;
    }
    this.addMessage(msg);
  }

  addToolResult(toolCallId, name, result) {
    this.addMessage({ role: 'tool', tool_call_id: toolCallId, name, content: typeof result === 'string' ? result : JSON.stringify(result) });
  }

  /**
   * 添加多模态工具结果：文本 + 图片（OpenAI vision format content array）
   * 用于 readImageFile 等工具，将图片直接注入上下文而非返回 base64 字符串。
   */
  addMultimodalToolResult(toolCallId, name, textContent, imageUrl) {
    // OpenAI/Anthropic 规范：tool 消息 content 必须是字符串，
    // 多模态 image_url 只能放在 user 消息中。
    // 因此先添加 tool 消息（文字结果），再追加一条 user 消息（图片）。
    // 参考: https://platform.openai.com/docs/guides/vision
    this.addMessage({ role: 'tool', tool_call_id: toolCallId, name, content: textContent });
    this.addMessage({
      role: 'user',
      content: [
        { type: 'text', text: `[系统注入：${name} 工具返回的图片，请结合上文工具调用查看]` },
        { type: 'image_url', image_url: { url: imageUrl } }
      ]
    });
  }

  pinMessage(index) {
    if (index >= 0 && index < this.messages.length) {
      this.pinnedMessages.push(index);
    }
  }

  /**
   * 安全阀（O(1)）：截断刚追加的病态超大工具结果，防止单条消息撑爆上下文。
   * 常规压缩（Tier0 剪枝 / Tier1 摘要）在 step 边界由 _manageContext 负责。
   * replace-not-mutate：替换数组元素为克隆，保护 historyMessages 引用。
   */
  _emergencyTrimOne(msg) {
    if (!msg || msg.role !== 'tool') return;
    const CAP = 30000, HEAD = 8000;
    if (typeof msg.content === 'string' && msg.content.length > CAP) {
      const idx = this.messages.length - 1;
      this.messages[idx] = {
        ...msg,
        content: `[工具结果过大已兜底截断：原 ${msg.content.length} 字符]\n${msg.content.substring(0, HEAD)}\n...[已截断，详见对话历史]`
      };
      this.prunedIndexes.add(idx);
    }
  }

  /**
   * MicroCompact — clear stale tool results beyond a sliding window.
   * No API call. Replaces the old >70% "clear_tool_results" strategy.
   * Returns the count of cleared tool results.
   *
   * 采用 replace-not-mutate：替换 messages[idx] 为克隆对象，
   * 不修改原对象（保护 historyMessages 中的引用）。
   */
  microCompact(keepLast = MICROCOMPACT_KEEP_LAST) {
    this.invalidateRealBasis();
    let cleared = 0;
    const toolIndices = [];
    for (let i = 0; i < this.messages.length; i++) {
      if (this.messages[i].role === 'tool') toolIndices.push(i);
    }
    const cutoff = toolIndices.length - keepLast;
    for (let i = 0; i < toolIndices.length; i++) {
      if (i < cutoff) {
        const idx = toolIndices[i];
        if (this.pinnedMessages.includes(idx)) continue;
        const msg = this.messages[idx];
        if (typeof msg.content === 'string' && msg.content.length > MICROCOMPACT_TRUNCATE_TO) {
          // 替换为克隆，不修改原对象
          this.messages[idx] = { ...msg, content: '[旧工具结果已清理，详见对话历史]' };
          cleared++;
        } else if (Array.isArray(msg.content)) {
          // 多模态工具结果：清理为文本提示
          this.messages[idx] = { ...msg, content: '[旧工具结果已清理（含图片），详见对话历史]' };
          cleared++;
        }
      }
    }
    if (cleared > 0) {
      this.compactBoundaries.push({
        timestamp: Date.now(),
        type: 'micro',
        clearedToolResults: cleared
      });
    }
    return cleared;
  }

  /**
   * 工具调用/结果配对切点分析。
   * 返回 { safeAt: Set<number>, pending: Set<callId> }
   * safeAt 包含所有"可以在此处切开"的下标（messages[i] 作为尾巴首条）。
   * 规则：messages[i] 是 tool 消息时不可切（其配对 opener 会被割走）。
   */
  _analyzeToolPairing() {
    const safeAt = new Set(), pending = new Set();
    for (let i = 0; i < this.messages.length; i++) {
      const m = this.messages[i];
      if (!pending.size && m?.role !== 'tool' && !m?.metadata?.inlineTo) safeAt.add(i);
      if (m?.role === 'assistant' && Array.isArray(m.tool_calls)) {
        for (const tc of m.tool_calls) if (tc?.id) pending.add(tc.id);
      }
      if (m?.role === 'tool') pending.delete(m.tool_call_id);
    }
    return { safeAt, pending };
  }

  // A user-role checkpoint, tool image or Goal reminder isn't a new human turn.
  _isUserTurn(msg) {
    return msg?.role === 'user' && !['context-update', 'compaction-checkpoint', 'agent-message'].includes(msg.metadata?.kind)
      && (typeof msg.content === 'string' || typeof msg.metadata?.displayContent === 'string');
  }

  _hasNewContent(end, except = -1) {
    for (let i = 0; i < end; i++) {
      const m = this.messages[i];
      if (i !== except && m && !['compaction-checkpoint', 'context-update'].includes(m.metadata?.kind)
          && (m.tool_calls?.length || (typeof m.content === 'string' ? m.content.trim() : m.content))) return true;
    }
    return false;
  }

  // Keep a complete recent turn when possible. A previous checkpoint followed by
  // one very long turn must still make progress at a settled tool-batch boundary.
  findCompactRange(policy = this.resolvePolicy(), force = false) {
    const { safeAt, pending } = this._analyzeToolPairing();
    const n = this.messages.length;
    if (pending.size || n < 2) return null;
    const lastUser = this.messages.findLastIndex(m => this._isUserTurn(m));
    const pressure = this.getTotalTokens() + this.outputReserve >= policy.thresholdTokens;
    const sizes = this.messages.map(m => this.estimateMessageTokens(this._goalRecall.get(m) || m));
    const total = sizes.reduce((a, b) => a + b, 0);
    // A measured API count can disagree with our estimator. In particular a
    // single large tool response can otherwise put the entire history in the tail.
    const target = pressure
      ? Math.min(policy.retainTokens, Math.ceil(total * policy.retainRatio / policy.thresholdRatio))
      : policy.retainTokens;
    let tail = 0, cut = n;
    while (cut > 0 && tail < target) tail += sizes[--cut];
    while (cut > 0 && !safeAt.has(cut)) cut--;
    if (force && lastUser > 0 && safeAt.has(lastUser) && this._hasNewContent(lastUser)) {
      if (!cut || lastUser <= cut) return { start: 0, end: lastUser };
    }
    for (let i = cut; i > 0; i--) {
      if (safeAt.has(i) && this._isUserTurn(this.messages[i]) && this._hasNewContent(i)) return { start: 0, end: i };
    }
    // On a short manual request, keep at least the most recent complete step.
    if (!cut && force) cut = [...safeAt].at(-1) || 0;
    if (pressure || force || cut) {
      for (let i = cut + 1; i < n; i++) {
        if (safeAt.has(i) && this._isUserTurn(this.messages[i]) && this._hasNewContent(i)) return { start: 0, end: i };
      }
    }
    if (cut && cut < n && this._hasNewContent(cut, lastUser)) return { start: 0, end: cut };
    // A settled tool batch can itself be larger than the entire tail budget.
    // Only consume that final batch when it would otherwise block progress.
    if ((pressure || (force && total > COMPACT_RETAIN_MIN_TOKENS)) && lastUser >= 0 &&
        lastUser < n - 1 && this._hasNewContent(n, lastUser)) {
      return { start: 0, end: n };
    }
    return null;
  }

  findForcedCompactRange() {
    return this.findCompactRange(this.resolvePolicy(), true);
  }

  /**
   * Tier0 无模型剪枝：确定性截断"旧"的超大工具结果（不调 LLM）。
   * - 只处理保留尾巴之前的旧消息；已剪枝的（prunedIndexes）不再改写 → 字节稳定。
   * - 截断后若占用仍超阈值，由调用方决定是否进入 Tier1 摘要。
   * @returns {number} 剪枝条数
   */
  pruneOldToolResults(policy, capChars = 800, keepHeadChars = 400) {
    const p = policy || this.resolvePolicy();
    const n = this.messages.length;
    if (n === 0) return 0;

    // 旧区边界：按 retainTokens 的一半（剪枝比摘要更保守）
    let tailTokens = 0;
    let tailStart = n;
    for (let i = n - 1; i >= 0; i--) {
      tailTokens += this.estimateMessageTokens(this.messages[i]);
      tailStart = i;
      if (tailTokens >= Math.floor(p.retainTokens * 0.5)) break;
    }

    let pruned = 0;
    for (let i = 0; i < tailStart; i++) {
      if (this.prunedIndexes.has(i) || this.pinnedMessages.includes(i)) continue;
      const msg = this.messages[i];
      if (!msg || msg.role !== 'tool') continue;
      if (typeof msg.content !== 'string' || msg.content.length <= capChars) continue;
      const head = msg.content.substring(0, keepHeadChars);
      // replace-not-mutate：保护 historyMessages 里的原始引用
      this.messages[i] = {
        ...msg,
        content: `[工具结果已截断：原 ${msg.content.length} 字符]\n${head}\n...[已截断，详见对话历史]`
      };
      this.prunedIndexes.add(i);
      pruned++;
    }
    if (pruned) this.invalidateRealBasis();
    return pruned;
  }

  /**
   * Build a transcript string from a list of messages for the summarizer.
   */
  _buildTranscript(messages) {
    let totalChars = 0;
    const parts = [];
    for (const m of messages) {
      let line = '';
      if (m.role === 'user') {
        const c = typeof m.content === 'string' ? m.content : JSON.stringify(m.content || '');
        line = `用户: ${c}`;
      } else if (m.role === 'assistant') {
        const tools = m.tool_calls?.length
          ? ` [调用工具: ${m.tool_calls.map(t => t.function?.name).join(', ')}]`
          : '';
        line = `助手: ${m.content || ''}${tools}`;
      } else if (m.role === 'tool') {
        let c = '';
        if (typeof m.content === 'string') c = m.content;
        else if (Array.isArray(m.content)) {
          // 多模态工具结果：提取文本部分，忽略图片部分
          c = m.content.filter(p => p.type === 'text').map(p => p.text || '').join(' ');
          c = c + ' [含图片内容]';
        }
        const trimmed = c.length > SUMMARY_MAX_TOOL_RESULT_CHARS
          ? c.substring(0, SUMMARY_MAX_TOOL_RESULT_CHARS) + '...[截断]'
          : c;
        line = `工具${m.name ? '(' + m.name + ')' : ''}结果: ${trimmed}`;
      }
      if (line) {
        totalChars += line.length;
        if (totalChars > SUMMARY_MAX_TRANSCRIPT_CHARS) {
          parts.push('...[transcript truncated for summarizer]');
          break;
        }
        parts.push(line);
      }
    }
    return parts.join('\n\n');
  }

  /**
   * Mechanical fallback summary (no LLM). Used when LLM summary fails or is unavailable.
   */
  generateSummary(rounds) {
    let summary = '';
    for (const round of rounds) {
      for (const idx of round) {
        const msg = this.messages[idx];
        if (!msg) continue;
        if (msg.role === 'user') {
          const c = typeof msg.content === 'string' ? msg.content : (Array.isArray(msg.content) ? '[多模态内容]' : '');
          summary += `用户: ${c.substring(0, 100)}\n`;
        } else if (msg.role === 'assistant' && msg.content) {
          const c = typeof msg.content === 'string' ? msg.content : '';
          summary += `助手: ${c.substring(0, 100)}\n`;
        }
      }
    }
    return summary ? `[历史摘要]\n${summary}` : null;
  }

  cancelCompaction() {
    if (!this.compactionLock && this.compactionState?.phase !== 'queued') return;
    this.compactionLock = null;
    this._compactionInProgress = false;
    this.compactionState = null;
  }

  /**
   * LLM-based semantic summarization.
   * LLM 结构化语义摘要（重构版）。
   *
   * 与旧版的本质区别：
   * 1. 压缩对象是最老的 head 范围（token 预算 + tool 配对切点），而非"最近 N 条"。
   * 2. 摘要请求"会话回放"：system + 摘要块 + 被压缩区消息逐字节原样 + 末尾压缩指令，
   *    并携带当前 tools → 命中暖前缀缓存。
   * 3. 输出强制八段式 Markdown；只取 content。
   * 4. 摘要（含包装）必须短于源，否则重试；失败保留完整工作上下文。
   * 5. 成功后 checkpoint 替换 head 范围并字节冻结。
   *
   * @returns {Promise<{ok, message, summary?, fallback?, skipped?, checkpoint?}>}
   */
  async summarizeWithLLM(options = {}) {
    // Cancellation can invalidate this transaction while the provider is pending.
    // 事务锁：同一 ContextManager 内串行，防止并发摘要互相踩踏
    if (this._compactionInProgress) {
      return { ok: false, message: '已有压缩进行中', skipped: true };
    }
    this._compactionInProgress = true;
    const transaction = { id: `${Date.now()}-${Math.random().toString(36).slice(2)}`, inProgress: true };
    this.compactionLock = transaction;
    const beforeTokens = this.getTotalTokens();
    let summarizedCount = 0, retainedCount = this.messages.length;
    const report = (phase, extra = {}) => {
      if (this.compactionLock !== transaction) return;
      this.compactionState = {
        id: transaction.id, phase, source: options.source || 'manual', summarizedCount, retainedCount,
        beforeTokens, afterTokens: this.getTotalTokens(), startedAt: transaction.startedAt,
        ...extra
      };
      try { options.onProgress?.({ ...this.compactionState }); } catch { /* Display errors cannot affect a checkpoint. */ }
    };
    transaction.startedAt = Date.now();
    const finish = (result) => {
      report(result.skipped ? 'skipped' : result.ok ? 'done' : 'error', {
        message: result.message, fallback: !!result.fallback, finishedAt: Date.now()
      });
      return result;
    };
    try {
      const policy = this.resolvePolicy(options.policy);
      const range = this.findCompactRange(policy, !!options.force);
      if (!range) {
        return finish({ ok: true, message: this._analyzeToolPairing().pending.size
          ? '还有工具调用未结束，请稍后重试' : '没有可压缩的早期对话，已保留最近一轮', skipped: true });
      }
      const { start, end } = range;
      const head = this.messages.slice(start, end);
      // Preserve the active human request verbatim when splitting its tool loop.
      // Its ID stays out of the checkpoint so deletion and undo remain accurate.
      const lastUser = this.messages.findLastIndex(m => this._isUserTurn(m));
      const resume = lastUser >= start && lastUser < end ? this.messages[lastUser] : null;
      summarizedCount = end - start - (resume ? 1 : 0);
      retainedCount = this.messages.length - summarizedCount;
      // Appends are safe; a reset, undo, prune or another checkpoint invalidates this prefix.
      const prefix = this.messages.slice(0, end);
      const valid = () => this.compactionLock === transaction && prefix.every((m, i) => this.messages[i] === m);
      // Report once per attempt below, including retries.

      // 合并旧 checkpoint：若头部已含此前压缩检查点，提醒摘要器它们是既定背景
      const priorCheckpoints = [];
      for (const idx of this.checkpointIndexes) {
        if (idx >= start && idx < end && this.messages[idx]) {
          const c = this.messages[idx].content;
          if (typeof c === 'string') priorCheckpoints.push(c);
        }
      }
      const mergeNote = priorCheckpoints.length
        ? '\n\n注意：下文可能包含更早的 <compacted-summary> 检查点，它们代表已确立的背景。请将其内容合并进本检查点，不要丢，也不要重复展开细节。'
        : '';
      // /compact 命令可携带聚焦要求：优先保留相关细节
      const focusNote = (options.focus && String(options.focus).trim())
        ? `\n\n【本次压缩的聚焦要求（按此优先级保留细节）】\n${String(options.focus).trim()}`
        : '';

      const instruction = [
        '你现在作为本 AI 编码助手的压缩引擎工作。把上面的对话浓缩成一份结构化检查点，'
        + '让另一个模型能无损接续工作。',
        '',
        '严格按下面的 Markdown 结构输出：保留每个小节、按顺序。用精简的要点而非成段散文。'
        + '某节为空时写"(无)"——绝不省略任何小节。',
        '',
        STRUCTURED_SUMMARY_TEMPLATE,
        mergeNote,
        focusNote,
        '',
        '只输出检查点本体，不要任何前言、解释或代码围栏。'
      ].join('\n');

      const headTokens = head.reduce((sum, m) => m === resume ? sum : sum + this.estimateMessageTokens(m), 0);
      const maxRetries = Math.min(5, Math.max(0, Math.floor(Number(options.maxRetries ?? 1) || 0)));
      let summary = '';
      let lastError = null;

      for (let attempt = 0; attempt <= maxRetries; attempt++) {
        if (!valid()) return finish({ ok: false, skipped: true, message: '上下文已变更，已取消旧压缩结果' });
        report('running', { summarizedCount, attempt: attempt + 1 });
        let instructionForAttempt = instruction;
        if (attempt > 0) {
          instructionForAttempt += '\n\n（上一版过长。请压缩到原来一半以下，用最精简的要点，只保留接续任务所必需的事实。）';
        }
        const replayMessages = this.getReplayMessages(end, instructionForAttempt);
        let result;
        try {
          result = await this.llmApi.summarizeLLM(replayMessages, {
            ...(options.maxTokens != null && { max_tokens: options.maxTokens }),
            temperature: 0.3,
            sessionKey: options.sessionKey || null,
            tools: options.tools || null,
            purpose: 'compaction',
            minimalMode: !!options.minimalMode,
            opencodeTransport: options.opencodeTransport,
            autoOpencodeHeaders: options.autoOpencodeHeaders,
            // 会话级模型/变体覆盖：压缩与主请求同模型，复用暖前缀缓存
            model: options.model || null,
            poolEntryId: options.poolEntryId || null,
            contextLength: options.contextLength || null,
            reasoningEffort: options.reasoningEffort || null,
            provider: options.provider || null,
            apiUrl: options.apiUrl || null,
            apiKey: options.apiKey != null ? options.apiKey : null
          });
        } catch (e) {
          lastError = e;
          result = null;
        }
        if (!valid()) return finish({ ok: false, skipped: true, message: '上下文已变更，已取消旧压缩结果' });
        const finishReason = result?.data?.choices?.[0]?.finish_reason ?? result?.data?.stop_reason;
        if (finishReason === 'length' || finishReason === 'max_tokens' || result?.data?.status === 'incomplete') {
          lastError = new Error('摘要未生成完整，已保留原始上下文');
          continue;
        }
        const content = (result && result.ok && typeof result.content === 'string' ? result.content : '').trim();
        if (!content) {
          lastError = lastError || new Error(result && result.error ? result.error : '摘要内容为空');
          continue;
        }
        summary = content;
        // shrink 验证：摘要必须明显短于源（留 15% 余量防估算抖动）
        const summaryTokens = this.estimateTokens(summary);
        const wrappedTokens = this.estimateMessageTokens({ role: 'user', content: `${COMPACT_CHECKPOINT_PREAMBLE}\n\n<compacted-summary>\n${summary}\n</compacted-summary>` });
        if (summaryTokens < headTokens * 0.85 && wrappedTokens < headTokens) break;
        lastError = new Error('检查点未缩小上下文');
        summary = '';
      }

      if (!summary) {
        // A failed summary must retain the working context. Hard truncation is reserved
        // for an actual provider overflow, rather than silently discarding task details.
        return finish({ ok: false, message: 'LLM 摘要失败：' + (lastError ? lastError.message : '摘要为空'), fallback: false, error: lastError ? lastError.message : '摘要为空' });
      }

      const applied = this.applyCheckpoint(start, end, summary, { mechanical: false, resume });
      Object.assign(this.compactBoundaries.at(-1), { summarizedCount, headTokens, summaryTokens: this.estimateTokens(summary) });
      retainedCount = this.messages.length - 1;
      return finish({ ok: true, message: `已生成结构化检查点（压缩 ${summarizedCount} 条消息）`, summary, checkpoint: applied });
    } catch (error) {
      report('error', { message: error.message || String(error), finishedAt: Date.now() });
      throw error;
    } finally {
      // A late response from a discarded session must not release a newer lock.
      if (this.compactionLock === transaction) {
        this.compactionLock = null;
        this._compactionInProgress = false;
      }
    }
  }

  /**
   * 会话回放保留系统基线和早期工作消息，在末尾追加压缩指令。
   * 排除仅限当前请求的记忆，避免把临时召回信息写入持久化摘要。
   */
  getReplayMessages(end, instruction) {
    const result = [];
    if (this.systemPrompt) result.push(this.systemPrompt);
    if (this.summaries.length > 0) {
      result.push({
        role: 'system',
        content: '以下是之前对话的摘要:\n' + this.summaries.slice(-3).join('\n---\n')
      });
    }
    this._appendForRequest(result, end, false);
    result.push({ role: 'user', content: instruction });
    return result;
  }

  /**
   * checkpoint 替换：把 [start, end) 替换为一条 user 检查点消息。
   * 落定后字节冻结（checkpointIndexes 标记，后续压缩不再改写）。
   */
  applyCheckpoint(start, end, summaryText, meta = {}) {
    this.invalidateRealBasis();
    const text = String(summaryText || '').trim() || '[压缩检查点：早期对话内容]';
    const checkpointMsg = {
      role: 'user',
      content: `${COMPACT_CHECKPOINT_PREAMBLE}\n\n<compacted-summary>\n${text}\n</compacted-summary>`,
      metadata: {
        kind: 'compaction-checkpoint', mechanical: !!meta.mechanical, at: Date.now(),
        compactedIds: [...new Set(this.messages.slice(start, end).filter(m => m !== meta.resume).flatMap(m => m.metadata?.compactedIds || (m.metadata?.messageId ? [m.metadata.messageId] : [])))]
      }
    };
    const replacement = meta.resume ? [checkpointMsg, meta.resume] : [checkpointMsg];
    const count = end - start - (replacement.length - 1);
    const shift = indices => new Set([...indices].filter(i => i < start || i >= end || this.messages[i] === meta.resume)
      .map(i => i >= end ? i - (count - 1) : i < start ? i : start + 1));
    this.checkpointIndexes = shift(this.checkpointIndexes);
    this.checkpointIndexes.add(start);
    this.prunedIndexes = shift(this.prunedIndexes);
    const headPinned = this.pinnedMessages.some(i => i >= start && i < end && this.messages[i] !== meta.resume);
    this.pinnedMessages = [...shift(this.pinnedMessages)];
    if (headPinned) this.pinnedMessages.push(start);
    this.messages.splice(start, end - start, ...replacement);
    this.checkpointCount++;
    this.compactBoundaries.push({
      timestamp: Date.now(), type: 'checkpoint',
      start, end, count
    });
    return { start, end, count };
  }

  // manageContext tool handler — synchronous actions only.
  // For LLM-based summarization, use summarizeWithLLM() instead.
  manage(action, options = {}) {
    switch (action) {
      case 'prune': {
        const pruned = this.pruneOldToolResults(options.policy);
        return { ok: true, message: `已剪枝 ${pruned} 条旧工具结果` };
      }
      case 'summarize': {
        // Sync mechanical fallback (caller should prefer summarizeWithLLM)
        const range = this.findCompactRange(options.policy || this.resolvePolicy());
        if (!range) return { ok: true, message: '无可安全压缩范围' };
        const head = this.messages.slice(range.start, range.end);
        const summary = this.generateSummary([head.map((_, i) => range.start + i)]);
        if (summary) {
          this.applyCheckpoint(range.start, range.end, summary.replace(/^\[历史摘要\]\n?/, ''), { mechanical: true });
        }
        return { ok: true, message: '上下文已机械压缩（建议使用 LLM 结构化摘要）' };
      }
      case 'clear_old': {
        const policy = options.policy || this.resolvePolicy({ retainRatio: 0.08 });
        const removed = this.hardTruncate(policy);
        return { ok: true, message: removed > 0 ? `已安全截断 ${removed} 条旧消息` : '无需清理' };
      }
      case 'hard_truncate': {
        const removed = this.hardTruncate(options.policy || this.resolvePolicy());
        return { ok: true, message: `硬截断 ${removed} 条旧消息` };
      }
      case 'clear_tool_results': {
        // Delegate to microCompact for consistent behavior
        const cleared = this.microCompact();
        return { ok: true, message: `已清理${cleared}条旧工具结果` };
      }
      case 'micro_compact': {
        const cleared = this.microCompact(options.keepLast);
        return { ok: true, message: `MicroCompact: 清理${cleared}条旧工具结果` };
      }
      case 'keep_essential': {
        this.messages = this.messages.filter((msg, i) =>
          msg.role === 'user' || msg.role === 'system' ||
          (msg.role === 'assistant' && msg.content) ||
          i >= this.messages.length - 3
        );
        this.checkpointIndexes = new Set();
        this.prunedIndexes = new Set();
        return { ok: true, message: '已保留必要消息' };
      }
      case 'status': {
        return { ok: true, stats: this.getStats(), policy: this.resolvePolicy(options.policy) };
      }
      default:
        return { ok: false, message: '未知操作' };
    }
  }

  /**
   * 紧急硬截断（Tier2 局部）：把最老 head 替换为占位 checkpoint。
   * 切点仍对齐 tool 配对，避免孤儿 tool 结果。
   * @returns {number} 被替换的消息条数
   */
  hardTruncate(policy) {
    this.invalidateRealBasis();
    const range = this.findCompactRange(policy);
    if (!range) return 0;
    this.applyCheckpoint(range.start, range.end, '早期对话内容因上下文溢出被截断，详见对话历史。', { mechanical: true });
    return range.end - range.start;
  }

  // Get messages for API call
  getMessages() {
    const result = [];
    const requestSystem = this.getRequestSystemPrompt();
    if (requestSystem) result.push(requestSystem);

    // Add summaries as system context
    if (this.summaries.length > 0) {
      result.push({
        role: 'system',
        content: '以下是之前对话的摘要:\n' + this.summaries.slice(-3).join('\n---\n')
      });
    }

    this._appendForRequest(result, this.messages.length, true);
    this._presentedTail = result.at(-1)?.metadata?.messageId;
    return result;
  }

  // Get the timestamp of the last compact boundary (or 0 if none)
  getLastCompactTime() {
    if (this.compactBoundaries.length === 0) return 0;
    return this.compactBoundaries[this.compactBoundaries.length - 1].timestamp;
  }

  // Get current stats
  getStats() {
    const tokens = this.getTotalTokens();
    const maxTokens = this.maxTokens || 1;
    const usage = ((tokens / maxTokens) * 100).toFixed(1);
    // 含输出预留的占用：当前输入 + 输出预留，分母为完整上下文窗口
    const occupied = tokens + this.outputReserve;
    const usageWithReserve = Math.min(100, (occupied / maxTokens) * 100).toFixed(1);
    return {
      tokens,
      maxTokens,
      usage,
      outputReserve: this.outputReserve,
      occupied,
      usageWithReserve,
      totalMessages: this.messages.length,
      summaries: this.summaries.length + this.checkpointIndexes.size,
      compactions: this.compactBoundaries.length,
      toolSchemaTokens: this.toolSchemaTokens,
      tokenCalibration: Number(this.tokenCalibration.toFixed(3)),
      checkpoints: this.checkpointCount,
      compaction: this.compactionState,
      basis: this.isRealBasisValid() ? 'api' : 'estimate',
      exact: this.isRealBasisValid(),
      realPromptTokens: this.realBasis ? this.realBasis.promptTokens : null
    };
  }

  // UI / WebUI 镜像 / 会话悬停弹窗共用的上下文占用明细。
  // - used 优先用 API 真实基线（“API 实测 + 增量估算”），无基线时为校准后的估算
  // - exact/basis 标明数据来源，UI 据此决定是否加 ~ 前缀
  // - detail 按 used 等比缩放，保证各部分之和与总量一致
  getUsageBreakdown() {
    const stats = this.getStats();
    const estimateMsg = (m) => this.estimateMessageTokens(m);
    const requestSystem = this.getRequestSystemPrompt();
    const system = requestSystem ? estimateMsg(requestSystem) : 0;
    const tools = this.toolSchemaTokens || 0;
    let chat = 0;
    let tool = 0;
    let checkpoints = 0;
    for (const msg of this.messages) {
      if (!msg) continue;
      if (msg.role === 'tool') tool += estimateMsg(msg);
      else if (msg.metadata?.kind === 'compaction-checkpoint') checkpoints += estimateMsg(msg);
      else if (msg.role === 'user' || msg.role === 'assistant') chat += estimateMsg(this._goalRecall.get(msg) || msg);
    }
    const summaries = (this.summaries || []).reduce((acc, s) => acc + this.estimateTokens(String(s || '')) + 4, checkpoints);
    const rawSum = Math.max(1, system + tools + chat + tool + summaries);
    const used = stats.tokens;
    const scale = rawSum > 0 ? used / rawSum : 1;
    const detail = {
      system: Math.round(system * scale),
      tools: Math.round(tools * scale),
      chat: Math.round(chat * scale),
      tool: Math.round(tool * scale),
      summaries: Math.round(summaries * scale),
    };
    const max = stats.maxTokens;
    const reserve = this.outputReserve || 0;
    const totalUsed = used + reserve;
    return {
      ...stats,
      used,
      max,
      reserve,
      totalUsed,
      pct: max ? Math.min(100, (totalUsed / max) * 100) : 0,
      inputPct: max ? Math.min(100, (used / max) * 100) : 0,
      detail,
    };
  }

  /**
   * 解析压缩策略（水位线阈值 + 保留预算）。
   * @param {object} overrides settings.contextCompaction 覆盖项
   */
  resolvePolicy(overrides = {}) {
    const cfg = overrides && typeof overrides === 'object' ? overrides : {};
    const thresholdRatio = Number(cfg.thresholdRatio) > 0 && Number(cfg.thresholdRatio) < 1
      ? Number(cfg.thresholdRatio) : COMPACT_THRESHOLD_RATIO;
    const retainRatio = Number(cfg.retainRatio) > 0 && Number(cfg.retainRatio) < thresholdRatio
      ? Number(cfg.retainRatio) : COMPACT_RETAIN_RATIO;
    const retainTokens = Math.max(
      COMPACT_RETAIN_MIN_TOKENS,
      Math.floor((this.maxTokens || 8192) * retainRatio)
    );
    const thresholdTokens = Math.floor((this.maxTokens || 8192) * thresholdRatio);
    return { thresholdRatio, retainRatio, retainTokens, thresholdTokens };
  }

  clear() {
    this.pluginRuntime = null;
    this._presentedTail = undefined;
    this._epochCheckpoint = -1;
    this._hasGoalRecall = false;
    this._recallRevision = undefined;
    this.tokenCalibration = 1;
    this._goalRecall = new WeakMap();
    this._transientSources.clear();
    this._admittedSources = null;
    this._contextSources.clear();
    this.invalidateRealBasis();
    this.messages = [];
    this.historyMessages = [];
    this.pinnedMessages = [];
    this.summaries = [];
    this.compactBoundaries = [];
    this.checkpointIndexes = new Set();
    this.prunedIndexes = new Set();
    this.checkpointCount = 0;
    this.compactionLock = null;
    this.compactionState = null;
    this._compactionInProgress = false;
    this.toolSchemaTokens = 0;
  }

  /**
   * 只清工作上下文，保留历史 transcript（/clear 语义）：
   * 可见聊天记录与持久化历史不动，下一次请求从全新上下文开始。
   */
  clearWorkingContext() {
    this._contextSources.clear();
    this.systemPrompt = this._latestSystemPrompt ? { role: 'system', content: this._latestSystemPrompt } : null;
    this.pluginRuntime = null;
    this._presentedTail = undefined;
    this._epochCheckpoint = -1;
    this._hasGoalRecall = false;
    this._recallRevision = undefined;
    this.tokenCalibration = 1;
    this._goalRecall = new WeakMap();
    this._transientSources.clear();
    this._admittedSources = null;
    this.invalidateRealBasis();
    this.messages = [];
    this.pinnedMessages = [];
    this.summaries = [];
    this.compactBoundaries = [];
    this.checkpointIndexes = new Set();
    this.prunedIndexes = new Set();
    this.checkpointCount = 0;
    this.compactionLock = null;
    this.compactionState = null;
    this._compactionInProgress = false;
    this.toolSchemaTokens = 0;
  }

  /**
   * 清理上下文中可能导致 API 400（请求不合法）的损坏消息。
   * 常见损坏场景（中断 Agent 时产生）：
   *   1. 末尾是空 assistant 消息（content 为空字符串且无 tool_calls）
   *   2. assistant 的 tool_calls 缺少对应 tool 结果消息（tool_call_id 未匹配）
   *   3. tool 消息找不到对应 assistant.tool_calls（孤儿 tool 结果）
   *   4. 消息 content 为 null/undefined（应为字符串）
   *   5. 空字符串 content 的 user/assistant 消息
   *   6. tool_calls 中 arguments 为非字符串（应为 JSON 字符串）
   *
   * 本方法保持幂等：多次调用结果一致。不会删除用户消息和摘要。
   * 返回 { fixed: boolean, removedCount, details } 用于日志展示。
   */
  sanitize() {
    this.invalidateRealBasis();
    let removedCount = 0;
    const details = [];
    const before = this.messages.length;

    // 第一遍：规范化字段类型（不删除，仅修正非法值）
    // 采用 replace-not-mutate：替换 messages[i] 为克隆对象，
    // 不修改原对象（保护 historyMessages 中的引用）。
    for (let i = 0; i < this.messages.length; i++) {
      const msg = this.messages[i];
      let clone = null;
      // content 必须是字符串或合法数组；null/undefined → ''
      if (msg.content === null || msg.content === undefined) {
        clone = { ...msg, content: '' };
        details.push('修正空 content');
      }
      // tool_calls.arguments 必须是字符串；缺失 id/type 需补全
      if (Array.isArray(msg.tool_calls)) {
        let tcChanged = false;
        const newToolCalls = msg.tool_calls.map(tc => {
          if (!tc || !tc.function) return tc;
          let newTc = tc;
          let newFunc = tc.function;
          if (typeof newFunc.arguments !== 'string') {
            try { newFunc = { ...newFunc, arguments: JSON.stringify(newFunc.arguments ?? {}) }; }
            catch { newFunc = { ...newFunc, arguments: '{}' }; }
            newTc = { ...tc, function: newFunc };
            tcChanged = true;
            details.push('修正 tool_calls.arguments 类型');
          }
          if (!tc.id) { newTc = { ...newTc, id: 'call_' + Math.random().toString(36).slice(2, 10) }; tcChanged = true; }
          if (!tc.type) { newTc = { ...newTc, type: 'function' }; tcChanged = true; }
          return newTc;
        });
        if (tcChanged) {
          clone = clone ? { ...clone, tool_calls: newToolCalls } : { ...msg, tool_calls: newToolCalls };
        }
      }
      // tool 消息必须要有 tool_call_id
      if (msg.role === 'tool' && !msg.tool_call_id) {
        clone = clone ? { ...clone, tool_call_id: 'orphan_' + Math.random().toString(36).slice(2, 10) }
                      : { ...msg, tool_call_id: 'orphan_' + Math.random().toString(36).slice(2, 10) };
        details.push('补充 tool.tool_call_id');
      }
      if (clone) this.messages[i] = clone;
    }

    // 第二遍：从末尾向前删除「空尾消息」（中断时残留的空 assistant）
    // 只删除连续的尾部空 assistant（content='' 且无 tool_calls）
    while (this.messages.length > 0) {
      const last = this.messages[this.messages.length - 1];
      if (last.role === 'assistant' && (last.content === '' || last.content == null) &&
          (!last.tool_calls || last.tool_calls.length === 0)) {
        this.messages.pop();
        removedCount++;
        details.push('删除尾部空 assistant');
      } else {
        break;
      }
    }

    // 第三遍：循环修复 assistant.tool_calls 与 tool 消息的配对关系
    // 规则（严格，修复 "Messages with role 'tool' must be a response to a
    //       preceding message with 'tool_calls'" 错误）：
    //   1. 每个 tool 消息必须在其之前的某条 assistant.tool_calls 中找到 id（顺序检查！）
    //   2. 每个 assistant.tool_calls[i].id 必须在其之后有恰好一条 tool 消息对应
    //   3. 同一 tool_call_id 的 tool 消息只保留第一条（去重）
    //   4. assistant 的 tool_calls 部分缺失结果时，为缺失项补全占位 tool 结果
    //      （而不是删除整个 assistant，保留有效内容）
    const MAX_SANITIZER_PASSES = 10;
    for (let pass = 0; pass < MAX_SANITIZER_PASSES; pass++) {
      let changed = false;

      // 3a. 单次遍历：按顺序检查每条消息的合法性
      //     - tool 消息必须能在其之前的 assistant.tool_calls 中找到 id（顺序！）
      //     - 同一 tool_call_id 的 tool 消息去重
      //     - assistant 的 tool_calls 缺失后续 tool 结果时补全占位
      const seenToolCallIds = new Set();   // 所有 assistant.tool_calls 的 id（全局）
      const answeredToolCallIds = new Set(); // 已有 tool 消息回复的 id
      const newMessages = [];

      for (let i = 0; i < this.messages.length; i++) {
        const msg = this.messages[i];

        if (msg.role === 'assistant' && Array.isArray(msg.tool_calls) && msg.tool_calls.length > 0) {
          // 记录该 assistant 的 tool_call id
          for (const tc of msg.tool_calls) {
            seenToolCallIds.add(tc.id);
          }
          newMessages.push(msg);
          continue;
        }

        if (msg.role === 'tool') {
          // 顺序检查：tool 消息的 tool_call_id 必须在之前的 assistant 中出现过
          if (!seenToolCallIds.has(msg.tool_call_id)) {
            removedCount++;
            details.push('删除无前置 tool_calls 的 tool 消息（顺序错误/孤儿）');
            changed = true;
            continue;
          }
          // 去重：同一 tool_call_id 只保留第一条
          if (answeredToolCallIds.has(msg.tool_call_id)) {
            removedCount++;
            details.push('删除重复 tool 消息');
            changed = true;
            continue;
          }
          answeredToolCallIds.add(msg.tool_call_id);
          newMessages.push(msg);
          continue;
        }

        newMessages.push(msg);
      }
      this.messages = newMessages;

      // 3b. 检查每个 assistant 的 tool_calls 是否都有对应 tool 消息
      //     如果有缺失，为缺失项补全占位 tool 结果（保留 assistant 的文本内容）
      //     这比删除整个 assistant 更安全，不会丢失用户可见的 AI 回复
      for (let i = 0; i < this.messages.length; i++) {
        const msg = this.messages[i];
        if (msg.role !== 'assistant' || !Array.isArray(msg.tool_calls) || msg.tool_calls.length === 0) continue;

        const missingTcs = msg.tool_calls.filter(tc => !answeredToolCallIds.has(tc.id));
        if (missingTcs.length > 0) {
          // 在该 assistant 之后（下一条 assistant/user 之前）插入占位 tool 结果
          const placeholders = missingTcs.map(tc => ({
            role: 'tool',
            tool_call_id: tc.id,
            content: '[工具执行被中断，结果不可用]'
          }));
          // 找到插入位置：assistant 之后、下一个非 tool 消息之前
          let insertPos = i + 1;
          while (insertPos < this.messages.length && this.messages[insertPos].role === 'tool') {
            insertPos++;
          }
          this.messages.splice(insertPos, 0, ...placeholders);
          for (const tc of missingTcs) answeredToolCallIds.add(tc.id);
          removedCount += missingTcs.length; // 计入修复数（这里是补全而非删除）
          details.push(`为 ${missingTcs.length} 个缺失 tool_call 补全占位结果`);
          changed = true;
        }
      }

      // 3c. 删除末尾空 assistant（中断残留，或删除 tool_calls 后变空的 assistant）
      while (this.messages.length > 0) {
        const last = this.messages[this.messages.length - 1];
        if (last.role === 'assistant' && (last.content === '' || last.content == null) &&
            (!last.tool_calls || last.tool_calls.length === 0)) {
          this.messages.pop();
          removedCount++;
          details.push('删除尾部空 assistant');
          changed = true;
        } else {
          break;
        }
      }

      if (!changed) break;
    }

    // 第四遍：删除空 user/assistant 消息（content='' 且无 tool_calls，且不在末尾）
    this.messages = this.messages.filter((msg, i) => {
      if (i === this.messages.length - 1) return true; // 末尾已在前面处理
      if ((msg.role === 'user' || msg.role === 'assistant') &&
          (msg.content === '' || msg.content == null) &&
          (!msg.tool_calls || msg.tool_calls.length === 0)) {
        removedCount++;
        details.push(`删除中间空 ${msg.role} 消息`);
        return false;
      }
      return true;
    });

    // 重新规范化 pinnedMessages 索引（已删除元素，索引需要重算）
    // 简化处理：清空 pinnedMessages（影响很小，pin 主要用于防压缩）
    if (removedCount > 0) this.pinnedMessages = [];

    return {
      fixed: removedCount > 0 || details.length > 0,
      removedCount,
      details: details.slice(0, 20), // 限制日志长度
      beforeLength: before,
      afterLength: this.messages.length
    };
  }
}

// Expose for node tests; in renderer the class is consumed via globalThis
if (typeof module !== 'undefined' && module.exports) {
  module.exports = { ContextManager, TOKENS_PER_CJK_CHAR, TOKENS_PER_OTHER_CHAR };
}
