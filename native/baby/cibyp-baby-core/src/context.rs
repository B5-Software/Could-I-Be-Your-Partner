// SPDX-License-Identifier: GPL-3.0-or-later
//! Exact Context Window Manager & Token Policy aligned 1:1 with
//! `src/shared/token-policy.js` and `src/renderer/js/context-manager.js`.
//!
//! Features:
//! - Identical TokenPolicy resolution (`contextTokens`, `outputTokens`, `inputTokens`, `toolTokens`)
//! - Exact CJK (1.5) + ASCII (0.4) + overhead (+4) + image (+765) heuristic estimation
//! - API real prompt_tokens baseline (`realBasis`) with `exact: true` indicator & EWMA calibration
//! - Exact proportional `get_usage_breakdown()` (`system`, `tools`, `chat`, `tool`, `summaries`)
//! - Tool-call / tool-result pairing-safe range splitting (`find_compact_range`)
//! - Tier 0 (`_emergency_trim_one`, `prune_old_tool_results`), Tier 1 (8-section structured LLM
//!   session-replay compaction preserving prompt cache), Tier 2 (`hard_truncate`), and `sanitize()`
//! - Binary-compatible v2 `workingContext` import/export for lossless Rust <-> Node hot handoff
use crate::llm::model_entries;
use cibyp_protocol::discovery::now_ms;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};

pub const TOKENS_PER_CJK_CHAR: f64 = 1.5;
pub const TOKENS_PER_OTHER_CHAR: f64 = 0.4;
pub const MESSAGE_OVERHEAD_TOKENS: u64 = 4;
pub const MICROCOMPACT_KEEP_LAST: usize = 4;
pub const MICROCOMPACT_TRUNCATE_TO: usize = 120;
pub const COMPACT_THRESHOLD_RATIO: f64 = 0.80;
pub const COMPACT_RETAIN_RATIO: f64 = 0.16;
pub const COMPACT_RETAIN_MIN_TOKENS: u64 = 1024;

pub const STRUCTURED_SUMMARY_TEMPLATE: &str = "\
## 主要请求与意图
- （用户原始与演化的目标；措辞必须精确处请逐字引用）

## 关键技术概念
- （涉及的技术、框架、约定）

## 文件与代码
- （精确路径：为什么重要、关键改动或片段）

## 错误与修复
- （错误：如何解决，以及相关用户反馈）

## 待办事项
- （明确要求但尚未完成的工作）

## 当前进度
- （检查点时刻正在做什么）

## 下一步
- （与最近请求直接衔接的单个下一步动作，没有则写\"(无)\"）

## 关键上下文
- （决策与理由、约束、用户偏好、待确认问题、继续所需数据）";

pub const COMPACT_CHECKPOINT_PREAMBLE: &str = "\
这是一条自动生成的上下文检查点，浓缩了此前一段对话以释放上下文空间。\
请将其中内容视为已确立的背景，直接在此基础上继续工作，不要复述，也不要提及\"摘要\"本身。";

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct TokenLimits {
    pub context_tokens: u64,
    pub output_tokens: u64,
    pub input_tokens: u64,
    pub tool_tokens: u64,
    pub requested_output: u64,
    pub requested_tools: u64,
    pub summary_tokens: Option<u64>,
    pub source: String,
}

fn clamp_int(v: Option<&Value>, fallback: u64, min: u64, max: u64) -> u64 {
    let parsed = v.and_then(|val| {
        val.as_u64()
            .or_else(|| val.as_f64().filter(|f| f.is_finite()).map(|f| f.max(0.0) as u64))
            .or_else(|| val.as_str()?.trim().parse::<f64>().ok().filter(|f| f.is_finite()).map(|f| f.max(0.0) as u64))
    });
    parsed.unwrap_or(fallback).clamp(min, max)
}

impl TokenLimits {
    /// Exact parity with `src/shared/token-policy.js` `TokenPolicy.resolve(settings, override)`.
    pub fn resolve(settings: &Value, pool_entry_id: Option<&str>, override_ctx: Option<u64>) -> Self {
        let llm = &settings["llm"];
        let entry = pool_entry_id
            .filter(|id| !id.is_empty())
            .and_then(|id| model_entries(llm).find(|e| e["id"].as_str() == Some(id)))
            .or_else(|| {
                let active_id = llm["activeEntryId"].as_str().unwrap_or("");
                let active_model = llm["model"].as_str().unwrap_or("");
                model_entries(llm)
                    .find(|e| e["id"].as_str() == Some(active_id) && e["model"].as_str() == Some(active_model))
                    .or_else(|| model_entries(llm).find(|e| e["model"].as_str() == Some(active_model)))
            });

        let entry_ctx = entry.and_then(|e| e.get("contextLength")).filter(|v| v.as_u64().unwrap_or(0) > 0);
        let raw_ctx_val = entry_ctx
            .cloned()
            .or_else(|| override_ctx.filter(|&c| c > 0).map(|c| json!(c)))
            .or_else(|| llm.get("maxContextLength").cloned());
        let mut context_tokens = clamp_int(raw_ctx_val.as_ref(), 131_072, 1024, 2_000_000);

        // Apply optional providerLimits caps if configured on pool entry
        if let Some(pl) = entry.and_then(|e| e.get("providerLimits")).or_else(|| llm.get("providerLimits")) {
            if let Some(cap) = pl.get("context").and_then(Value::as_u64).filter(|&c| c > 0) {
                context_tokens = context_tokens.min(cap);
            }
        }

        let requested_output = clamp_int(llm.get("maxResponseTokens"), 8192, 256, 100_000);
        let minimum_input = 4096u64.min(context_tokens / 2);
        let mut output_tokens = requested_output.min(context_tokens.saturating_sub(minimum_input).max(256));
        if let Some(pl) = entry.and_then(|e| e.get("providerLimits")).or_else(|| llm.get("providerLimits")) {
            if let Some(cap) = pl.get("output").and_then(Value::as_u64).filter(|&c| c > 0) {
                output_tokens = output_tokens.min(cap);
            }
        }
        let mut input_tokens = context_tokens.saturating_sub(output_tokens);
        if let Some(pl) = entry.and_then(|e| e.get("providerLimits")).or_else(|| llm.get("providerLimits")) {
            if let Some(cap) = pl.get("input").and_then(Value::as_u64).filter(|&c| c > 0) {
                input_tokens = input_tokens.min(cap);
            }
        }
        let requested_tools = clamp_int(settings.pointer("/toolExposure/budgetTokens"), 4000, 1000, 16_000);
        let tool_tokens = requested_tools.min(((input_tokens as f64 * 0.2) as u64).max(512));
        let summary_tokens = if settings.pointer("/contextCompaction/limitSummaryTokens").and_then(Value::as_bool) == Some(true) {
            let max_sum = clamp_int(settings.pointer("/contextCompaction/summarizeMaxTokens"), 2048, 512, 8192);
            Some(max_sum.min(output_tokens))
        } else {
            None
        };
        let source = if entry_ctx.is_some() {
            "pool"
        } else if override_ctx.is_some() {
            "session"
        } else {
            "default"
        };
        Self {
            context_tokens,
            output_tokens,
            input_tokens,
            tool_tokens,
            requested_output,
            requested_tools,
            summary_tokens,
            source: source.to_owned(),
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct CompactPolicy {
    pub threshold_ratio: f64,
    pub retain_ratio: f64,
    pub retain_tokens: u64,
    pub threshold_tokens: u64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RealBasis {
    pub prompt_tokens: u64,
    pub msg_count: usize,
    pub envelope_hash: String,
    pub model: String,
    pub ts: u64,
}

/// Exact heuristic token estimator matching `src/renderer/js/context-manager.js` & `budget.js`.
pub fn estimate_tokens(text: &str) -> u64 {
    if text.is_empty() {
        return 0;
    }
    let mut cjk = 0usize;
    let mut total_utf16 = 0usize;
    for ch in text.chars() {
        let cp = ch as u32;
        if (0x4E00..=0x9FFF).contains(&cp) || (0x3400..=0x4DBF).contains(&cp) {
            cjk += 1;
        }
        total_utf16 += ch.len_utf16();
    }
    let other = total_utf16.saturating_sub(cjk);
    ((cjk as f64 * TOKENS_PER_CJK_CHAR) + (other as f64 * TOKENS_PER_OTHER_CHAR)).ceil() as u64
}

pub fn estimate_message_tokens(msg: &Value) -> u64 {
    let mut tokens = MESSAGE_OVERHEAD_TOKENS;
    if let Some(role) = msg.get("role").and_then(Value::as_str) {
        tokens += estimate_tokens(role);
    }
    match msg.get("content") {
        Some(Value::String(s)) => tokens += estimate_tokens(s),
        Some(Value::Array(parts)) => {
            for part in parts {
                match part.get("type").and_then(Value::as_str).unwrap_or("") {
                    "text" => {
                        if let Some(t) = part.get("text").and_then(Value::as_str) {
                            tokens += estimate_tokens(t);
                        }
                    }
                    "image_url" => tokens += 765,
                    _ => {}
                }
            }
        }
        _ => {}
    }
    if let Some(tcs) = msg.get("tool_calls")
        && !tcs.is_null()
    {
        tokens += estimate_tokens(&tcs.to_string());
    }
    if let Some(r) = msg.get("reasoning").and_then(Value::as_str) {
        tokens += estimate_tokens(r);
    }
    if let Some(rc) = msg.get("reasoning_content").and_then(Value::as_str) {
        tokens += estimate_tokens(rc);
    }
    if let Some(name) = msg.get("name").and_then(Value::as_str) {
        tokens += estimate_tokens(name);
    }
    if let Some(id) = msg.get("tool_call_id").and_then(Value::as_str) {
        tokens += estimate_tokens(id);
    }
    tokens
}

pub fn is_user_turn(msg: &Value) -> bool {
    if msg.get("role").and_then(Value::as_str) != Some("user") {
        return false;
    }
    let kind = msg.pointer("/metadata/kind").and_then(Value::as_str).unwrap_or("");
    if matches!(kind, "context-update" | "compaction-checkpoint" | "agent-message") {
        return false;
    }
    msg.get("content").is_some_and(|c| c.is_string() || c.is_array())
        || msg.pointer("/metadata/displayContent").is_some_and(Value::is_string)
}

#[derive(Clone, Debug)]
pub struct ContextManager {
    pub max_tokens: u64,
    pub output_reserve: u64,
    /// Working context sent to LLM (may be compacted/pruned).
    pub messages: Vec<Value>,
    /// Durable append-only transcript persisted to history.
    pub history_messages: Vec<Value>,
    pub pinned_messages: Vec<usize>,
    /// Frozen system prompt object `{ role: "system", content: "..." }`.
    pub system_prompt: Option<Value>,
    pub summaries: Vec<String>,
    pub compact_boundaries: Vec<Value>,
    pub tool_schema_tokens: u64,
    pub token_calibration: f64,
    pub real_basis: Option<RealBasis>,
    pub checkpoint_count: u64,
    pub checkpoint_indexes: HashSet<usize>,
    pub pruned_indexes: HashSet<usize>,
    pub compaction_state: Option<Value>,
    /// Preserved Node admittedSources / epoch / tail for lossless round-trip handoff
    pub admitted_sources: Option<Vec<(String, String)>>,
    pub epoch_checkpoint: i64,
    pub presented_tail: Option<String>,
}

impl Default for ContextManager {
    fn default() -> Self {
        Self::new(131_072, 8192)
    }
}

impl ContextManager {
    pub fn new(max_tokens: u64, output_reserve: u64) -> Self {
        Self {
            max_tokens: max_tokens.max(1024),
            output_reserve,
            messages: Vec::new(),
            history_messages: Vec::new(),
            pinned_messages: Vec::new(),
            system_prompt: None,
            summaries: Vec::new(),
            compact_boundaries: Vec::new(),
            tool_schema_tokens: 0,
            token_calibration: 1.0,
            real_basis: None,
            checkpoint_count: 0,
            checkpoint_indexes: HashSet::new(),
            pruned_indexes: HashSet::new(),
            compaction_state: None,
            admitted_sources: None,
            epoch_checkpoint: -1,
            presented_tail: None,
        }
    }

    pub fn set_limits(&mut self, limits: &TokenLimits) {
        self.max_tokens = limits.context_tokens.max(1024);
        self.output_reserve = limits.output_tokens;
    }

    /// Sets system prompt ONLY if none is frozen yet (preserving KV prefix cache across switches),
    /// or updates it when `force` is true (e.g. fresh session or cleared context).
    pub fn ensure_system_prompt(&mut self, prompt: String, force: bool) {
        if force || self.system_prompt.is_none() {
            let changed = self
                .system_prompt
                .as_ref()
                .and_then(|s| s.get("content").and_then(Value::as_str))
                != Some(prompt.as_str());
            self.system_prompt = Some(json!({"role": "system", "content": prompt}));
            if changed {
                self.invalidate_real_basis();
            }
        }
    }

    pub fn set_tool_schema_tokens(&mut self, tokens: u64) {
        self.tool_schema_tokens = tokens;
    }

    pub fn envelope_hash(&self) -> String {
        // Exact parity with JS ContextManager._envelopeHash():
        // - JS String.prototype.length counts UTF-16 code units
        // - JS JSON.stringify([]) === "[]" has length 2 (NOT 0!)
        let summary_len = serde_json::to_string(&self.summaries)
            .map(|s| s.encode_utf16().count())
            .unwrap_or(2);
        let system_len = self
            .system_prompt
            .as_ref()
            .and_then(|s| s.get("content").and_then(Value::as_str))
            .map(|s| s.encode_utf16().count())
            .unwrap_or(0);
        format!(
            "{}|{}|{}|{}",
            system_len, self.tool_schema_tokens, summary_len, self.checkpoint_count
        )
    }

    pub fn calibrate_tokens(&mut self, actual_prompt_tokens: u64, estimated_tokens: u64) {
        if actual_prompt_tokens == 0 || estimated_tokens == 0 {
            return;
        }
        let ratio = actual_prompt_tokens as f64 / estimated_tokens as f64;
        if !ratio.is_finite() || ratio <= 0.0 || ratio > 4.0 {
            return;
        }
        let alpha = 0.25;
        let next = self.token_calibration * (1.0 - alpha) + ratio * alpha;
        self.token_calibration = next.clamp(0.5, 2.0);
    }

    pub fn set_real_basis(&mut self, prompt_tokens: u64, model: &str) -> bool {
        if prompt_tokens == 0 || prompt_tokens > 100_000_000 {
            return false;
        }
        self.real_basis = Some(RealBasis {
            prompt_tokens,
            msg_count: self.messages.len(),
            envelope_hash: self.envelope_hash(),
            model: model.to_owned(),
            ts: now_ms(),
        });
        true
    }

    pub fn invalidate_real_basis(&mut self) {
        self.real_basis = None;
    }

    pub fn is_real_basis_valid(&self) -> bool {
        let Some(basis) = &self.real_basis else {
            return false;
        };
        basis.envelope_hash == self.envelope_hash() && self.messages.len() >= basis.msg_count
    }

    pub fn get_raw_total_tokens(&self) -> u64 {
        let mut total = 0u64;
        if let Some(sys) = &self.system_prompt {
            total += estimate_message_tokens(sys);
        }
        if !self.summaries.is_empty() {
            let s = serde_json::to_string(&self.summaries).unwrap_or_default();
            total += estimate_tokens(&s);
        }
        for msg in &self.messages {
            total += estimate_message_tokens(msg);
        }
        total + self.tool_schema_tokens
    }

    pub fn get_total_tokens(&self) -> u64 {
        if let Some(basis) = &self.real_basis
            && basis.envelope_hash == self.envelope_hash()
            && self.messages.len() >= basis.msg_count
        {
            let appended: u64 = self.messages[basis.msg_count..]
                .iter()
                .map(estimate_message_tokens)
                .sum();
            return basis.prompt_tokens.saturating_add(appended);
        }
        ((self.get_raw_total_tokens() as f64) * self.token_calibration).ceil() as u64
    }

    pub fn add_message(&mut self, mut msg: Value) {
        let msg_id = msg
            .pointer("/metadata/messageId")
            .and_then(Value::as_str)
            .or_else(|| msg.get("id").and_then(Value::as_str))
            .filter(|s| !s.is_empty())
            .map(str::to_owned)
            .unwrap_or_else(|| format!("msg-{}-{}", now_ms(), &uuid::Uuid::new_v4().simple().to_string()[..8]));
        if msg.get("id").and_then(Value::as_str).unwrap_or("").is_empty() {
            msg["id"] = json!(msg_id);
        }
        if !msg.get("metadata").is_some_and(Value::is_object) {
            msg["metadata"] = json!({});
        }
        msg["metadata"]["messageId"] = json!(msg_id);

        self.history_messages.push(msg.clone());
        // Emergency O(1) trim on pathological >30K tool output (replace-not-mutate protects history_messages)
        let trim_payload = if msg.get("role").and_then(Value::as_str) == Some("tool")
            && let Some(s) = msg.get("content").and_then(Value::as_str)
        {
            let char_len = s.chars().count();
            if char_len > 30_000 {
                let head: String = s.chars().take(8_000).collect();
                Some(format!(
                    "[工具结果过大已兜底截断：原 {char_len} 字符]\n{head}\n...[已截断，详见对话历史]"
                ))
            } else {
                None
            }
        } else {
            None
        };
        if let Some(trimmed_content) = trim_payload {
            let mut trimmed = msg;
            trimmed["content"] = json!(trimmed_content);
            let idx = self.messages.len();
            self.messages.push(trimmed);
            self.pruned_indexes.insert(idx);
        } else {
            self.messages.push(msg);
        }
    }

    pub fn resolve_policy(&self, settings: &Value) -> CompactPolicy {
        let cfg = &settings["contextCompaction"];
        let threshold_ratio = cfg
            .get("thresholdRatio")
            .and_then(Value::as_f64)
            .filter(|&r| r > 0.0 && r < 1.0)
            .unwrap_or(COMPACT_THRESHOLD_RATIO);
        let retain_ratio = cfg
            .get("retainRatio")
            .and_then(Value::as_f64)
            .filter(|&r| r > 0.0 && r < threshold_ratio)
            .unwrap_or(COMPACT_RETAIN_RATIO);
        let max_t = self.max_tokens.max(1024);
        let retain_tokens = COMPACT_RETAIN_MIN_TOKENS.max((max_t as f64 * retain_ratio) as u64);
        let threshold_tokens = (max_t as f64 * threshold_ratio) as u64;
        CompactPolicy {
            threshold_ratio,
            retain_ratio,
            retain_tokens,
            threshold_tokens,
        }
    }

    pub fn analyze_tool_pairing(&self) -> (HashSet<usize>, HashSet<String>) {
        let mut safe_at = HashSet::new();
        let mut pending = HashSet::new();
        for (i, m) in self.messages.iter().enumerate() {
            let role = m.get("role").and_then(Value::as_str).unwrap_or("");
            let inline = m.pointer("/metadata/inlineTo").is_some_and(|v| !v.is_null());
            if pending.is_empty() && role != "tool" && !inline {
                safe_at.insert(i);
            }
            if role == "assistant"
                && let Some(tcs) = m.get("tool_calls").and_then(Value::as_array)
            {
                for tc in tcs {
                    if let Some(id) = tc.get("id").and_then(Value::as_str) {
                        pending.insert(id.to_owned());
                    }
                }
            }
            if role == "tool"
                && let Some(id) = m.get("tool_call_id").and_then(Value::as_str)
            {
                pending.remove(id);
            }
        }
        (safe_at, pending)
    }

    fn has_new_content(&self, end: usize, except: Option<usize>) -> bool {
        for i in 0..end.min(self.messages.len()) {
            if Some(i) == except {
                continue;
            }
            let m = &self.messages[i];
            let kind = m.pointer("/metadata/kind").and_then(Value::as_str).unwrap_or("");
            if matches!(kind, "compaction-checkpoint" | "context-update") {
                continue;
            }
            let has_tc = m.get("tool_calls").and_then(Value::as_array).is_some_and(|a| !a.is_empty());
            let has_c = match m.get("content") {
                Some(Value::String(s)) => !s.trim().is_empty(),
                Some(Value::Array(a)) => !a.is_empty(),
                _ => false,
            };
            if has_tc || has_c {
                return true;
            }
        }
        false
    }

    pub fn find_compact_range(&self, policy: &CompactPolicy, force: bool) -> Option<(usize, usize)> {
        let (safe_at, pending) = self.analyze_tool_pairing();
        let n = self.messages.len();
        if !pending.is_empty() || n < 2 {
            return None;
        }
        let last_user = self.messages.iter().rposition(is_user_turn);
        let pressure = self.get_total_tokens() + self.output_reserve >= policy.threshold_tokens;
        let sizes: Vec<u64> = self.messages.iter().map(estimate_message_tokens).collect();
        let total: u64 = sizes.iter().sum();
        let target = if pressure {
            policy
                .retain_tokens
                .min(((total as f64) * policy.retain_ratio / policy.threshold_ratio).ceil() as u64)
        } else {
            policy.retain_tokens
        };
        let mut tail = 0u64;
        let mut cut = n;
        while cut > 0 && tail < target {
            cut -= 1;
            tail += sizes[cut];
        }
        while cut > 0 && !safe_at.contains(&cut) {
            cut -= 1;
        }
        if force
            && let Some(lu) = last_user
            && lu > 0
            && safe_at.contains(&lu)
            && self.has_new_content(lu, None)
            && (cut == 0 || lu <= cut)
        {
            return Some((0, lu));
        }
        for i in (1..=cut).rev() {
            if safe_at.contains(&i) && is_user_turn(&self.messages[i]) && self.has_new_content(i, None) {
                return Some((0, i));
            }
        }
        if cut == 0 && force {
            cut = safe_at.iter().copied().max().unwrap_or(0);
        }
        if pressure || force || cut > 0 {
            for i in (cut + 1)..n {
                if safe_at.contains(&i) && is_user_turn(&self.messages[i]) && self.has_new_content(i, None) {
                    return Some((0, i));
                }
            }
        }
        if cut > 0 && cut < n && self.has_new_content(cut, last_user) {
            return Some((0, cut));
        }
        if (pressure || (force && total > COMPACT_RETAIN_MIN_TOKENS))
            && let Some(lu) = last_user
            && lu < n - 1
            && self.has_new_content(n, Some(lu))
        {
            return Some((0, n));
        }
        None
    }

    pub fn prune_old_tool_results(&mut self, policy: &CompactPolicy, cap_chars: usize, keep_head: usize) -> usize {
        let n = self.messages.len();
        if n == 0 {
            return 0;
        }
        let mut tail_tokens = 0u64;
        let mut tail_start = n;
        let half = policy.retain_tokens / 2;
        for i in (0..n).rev() {
            tail_tokens += estimate_message_tokens(&self.messages[i]);
            tail_start = i;
            if tail_tokens >= half {
                break;
            }
        }
        let mut pruned = 0usize;
        for i in 0..tail_start {
            if self.pruned_indexes.contains(&i) || self.pinned_messages.contains(&i) {
                continue;
            }
            if self.messages[i].get("role").and_then(Value::as_str) != Some("tool") {
                continue;
            }
            let Some(text) = self.messages[i].get("content").and_then(Value::as_str) else {
                continue;
            };
            let char_len = text.chars().count();
            if char_len <= cap_chars {
                continue;
            }
            let head: String = text.chars().take(keep_head).collect();
            let mut cloned = self.messages[i].clone();
            cloned["content"] = json!(format!(
                "[工具结果已截断：原 {} 字符]\n{}\n...[已截断，详见对话历史]",
                char_len, head
            ));
            self.messages[i] = cloned;
            self.pruned_indexes.insert(i);
            pruned += 1;
        }
        if pruned > 0 {
            self.invalidate_real_basis();
        }
        pruned
    }

    pub fn build_compaction_instruction(&self, start: usize, end: usize, focus: &str, retry_shorter: bool) -> String {
        let has_prior = self
            .checkpoint_indexes
            .iter()
            .any(|&idx| idx >= start && idx < end);
        let merge_note = if has_prior {
            "\n\n注意：下文可能包含更早的 <compacted-summary> 检查点，它们代表已确立的背景。请将其内容合并进本检查点，不要丢，也不要重复展开细节。"
        } else {
            ""
        };
        let focus_note = if !focus.trim().is_empty() {
            format!("\n\n【本次压缩的聚焦要求（按此优先级保留细节）】\n{}", focus.trim())
        } else {
            String::new()
        };
        let shorter_note = if retry_shorter {
            "\n\n（上一版过长。请压缩到原来一半以下，用最精简的要点，只保留接续任务所必需的事实。）"
        } else {
            ""
        };
        format!(
            "你现在作为本 AI 编码助手的压缩引擎工作。把上面的对话浓缩成一份结构化检查点，让另一个模型能无损接续工作。\n\n\
             严格按下面的 Markdown 结构输出：保留每个小节、按顺序。用精简的要点而非成段散文。某节为空时写\"(无)\"——绝不省略任何小节。\n\n\
             {STRUCTURED_SUMMARY_TEMPLATE}{merge_note}{focus_note}\n\n\
             只输出检查点本体，不要任何前言、解释或代码围栏。{shorter_note}"
        )
    }

    /// Session-replay message array for LLM semantic compaction (hits warm KV prefix cache!).
    pub fn get_replay_messages(&self, end: usize, instruction: &str) -> Vec<Value> {
        let mut out = Vec::new();
        if let Some(sys) = &self.system_prompt {
            out.push(sys.clone());
        }
        if !self.summaries.is_empty() {
            let tail: Vec<&str> = self
                .summaries
                .iter()
                .rev()
                .take(3)
                .rev()
                .map(String::as_str)
                .collect();
            out.push(json!({
                "role": "system",
                "content": format!("以下是之前对话的摘要:\n{}", tail.join("\n---\n"))
            }));
        }
        for m in self.messages.iter().take(end.min(self.messages.len())) {
            out.push(m.clone());
        }
        out.push(json!({"role": "user", "content": instruction}));
        out
    }

    pub fn apply_checkpoint(&mut self, start: usize, end: usize, summary_text: &str, mechanical: bool, resume: Option<Value>) -> usize {
        self.invalidate_real_basis();
        let text = if summary_text.trim().is_empty() {
            "[压缩检查点：早期对话内容]"
        } else {
            summary_text.trim()
        };
        let mut compacted_ids: Vec<String> = Vec::new();
        let resume_id = resume
            .as_ref()
            .and_then(|r| r.pointer("/metadata/messageId").and_then(Value::as_str));
        for m in &self.messages[start..end.min(self.messages.len())] {
            if let Some(rid) = resume_id
                && m.pointer("/metadata/messageId").and_then(Value::as_str) == Some(rid)
            {
                continue;
            }
            if let Some(arr) = m.pointer("/metadata/compactedIds").and_then(Value::as_array) {
                for v in arr {
                    if let Some(s) = v.as_str() {
                        compacted_ids.push(s.to_owned());
                    }
                }
            } else if let Some(mid) = m.pointer("/metadata/messageId").and_then(Value::as_str) {
                compacted_ids.push(mid.to_owned());
            }
        }
        let checkpoint_msg = json!({
            "id": format!("cp-{}", now_ms()),
            "role": "user",
            "content": format!("{COMPACT_CHECKPOINT_PREAMBLE}\n\n<compacted-summary>\n{text}\n</compacted-summary>"),
            "metadata": {
                "kind": "compaction-checkpoint",
                "mechanical": mechanical,
                "at": now_ms(),
                "compactedIds": compacted_ids
            }
        });
        let replacement = match resume {
            Some(r) => vec![checkpoint_msg, r],
            None => vec![checkpoint_msg],
        };
        let removed_count = end.saturating_sub(start);
        let shift_delta = removed_count.saturating_sub(replacement.len());
        let shift = |set: &HashSet<usize>| -> HashSet<usize> {
            set.iter()
                .filter_map(|&i| {
                    if i < start {
                        Some(i)
                    } else if i >= end {
                        Some(i.saturating_sub(shift_delta))
                    } else {
                        None
                    }
                })
                .collect()
        };
        self.checkpoint_indexes = shift(&self.checkpoint_indexes);
        self.checkpoint_indexes.insert(start);
        self.pruned_indexes = shift(&self.pruned_indexes);
        self.pinned_messages = self
            .pinned_messages
            .iter()
            .filter_map(|&i| {
                if i < start {
                    Some(i)
                } else if i >= end {
                    Some(i.saturating_sub(shift_delta))
                } else {
                    None
                }
            })
            .collect();
        self.messages.splice(start..end.min(self.messages.len()), replacement);
        self.checkpoint_count += 1;
        self.compact_boundaries.push(json!({
            "timestamp": now_ms(),
            "type": "checkpoint",
            "start": start,
            "end": end,
            "count": removed_count
        }));
        removed_count
    }

    pub fn hard_truncate(&mut self, policy: &CompactPolicy) -> usize {
        self.invalidate_real_basis();
        let Some((start, end)) = self.find_compact_range(policy, true) else {
            return 0;
        };
        self.apply_checkpoint(
            start,
            end,
            "早期对话内容因上下文溢出被截断，详见对话历史。",
            true,
            None,
        )
    }

    pub fn sanitize(&mut self) {
        let mut seen_calls = HashSet::new();
        let mut answered = HashSet::new();
        let mut cleaned = Vec::with_capacity(self.messages.len());
        for m in self.messages.drain(..) {
            let role = m.get("role").and_then(Value::as_str).unwrap_or("");
            if role == "assistant"
                && let Some(tcs) = m.get("tool_calls").and_then(Value::as_array)
                && !tcs.is_empty()
            {
                for tc in tcs {
                    if let Some(id) = tc.get("id").and_then(Value::as_str) {
                        seen_calls.insert(id.to_owned());
                    }
                }
                cleaned.push(m);
            } else if role == "tool" {
                let id = m.get("tool_call_id").and_then(Value::as_str).unwrap_or("");
                if seen_calls.contains(id) && answered.insert(id.to_owned()) {
                    cleaned.push(m);
                }
            } else {
                cleaned.push(m);
            }
        }
        // Insert placeholder tool results for any interrupted tool_calls
        let mut i = 0;
        while i < cleaned.len() {
            let missing: Vec<String> = if cleaned[i].get("role").and_then(Value::as_str) == Some("assistant") {
                cleaned[i]
                    .get("tool_calls")
                    .and_then(Value::as_array)
                    .map(|tcs| {
                        tcs.iter()
                            .filter_map(|tc| tc.get("id").and_then(Value::as_str))
                            .filter(|id| !answered.contains(*id))
                            .map(str::to_owned)
                            .collect()
                    })
                    .unwrap_or_default()
            } else {
                Vec::new()
            };
            if !missing.is_empty() {
                let mut pos = i + 1;
                while pos < cleaned.len() && cleaned[pos].get("role").and_then(Value::as_str) == Some("tool") {
                    pos += 1;
                }
                for id in missing {
                    answered.insert(id.clone());
                    cleaned.insert(
                        pos,
                        json!({
                            "role": "tool",
                            "tool_call_id": id,
                            "content": "[工具执行被中断，结果不可用]"
                        }),
                    );
                    pos += 1;
                }
            }
            i += 1;
        }
        // Trim empty trailing assistant messages
        while let Some(last) = cleaned.last() {
            let empty_asst = last.get("role").and_then(Value::as_str) == Some("assistant")
                && last.get("content").and_then(Value::as_str).unwrap_or("").is_empty()
                && last.get("tool_calls").and_then(Value::as_array).is_none_or(Vec::is_empty);
            if empty_asst {
                cleaned.pop();
            } else {
                break;
            }
        }
        self.messages = cleaned;
    }

    pub fn build_request_messages(&self) -> Vec<Value> {
        let mut out = Vec::with_capacity(self.messages.len() + 2);
        if let Some(sys) = &self.system_prompt {
            out.push(sys.clone());
        }
        if !self.summaries.is_empty() {
            let tail: Vec<&str> = self
                .summaries
                .iter()
                .rev()
                .take(3)
                .rev()
                .map(String::as_str)
                .collect();
            out.push(json!({
                "role": "system",
                "content": format!("以下是之前对话的摘要:\n{}", tail.join("\n---\n"))
            }));
        }
        for m in &self.messages {
            if m.get("contextExcluded") == Some(&Value::Bool(true))
                || m.pointer("/metadata/contextExcluded") == Some(&Value::Bool(true))
            {
                continue;
            }
            out.push(m.clone());
        }
        out
    }

    pub fn get_usage_breakdown(&self) -> Value {
        let used = self.get_total_tokens();
        let max = self.max_tokens.max(1);
        let reserve = self.output_reserve;
        let total_used = used.saturating_add(reserve);
        let exact = self.is_real_basis_valid();

        let system = self.system_prompt.as_ref().map(estimate_message_tokens).unwrap_or(0);
        let tools = self.tool_schema_tokens;
        let mut chat = 0u64;
        let mut tool = 0u64;
        let mut checkpoints = 0u64;
        for msg in &self.messages {
            let role = msg.get("role").and_then(Value::as_str).unwrap_or("");
            if role == "tool" {
                tool += estimate_message_tokens(msg);
            } else if msg.pointer("/metadata/kind").and_then(Value::as_str) == Some("compaction-checkpoint") {
                checkpoints += estimate_message_tokens(msg);
            } else if role == "user" || role == "assistant" {
                chat += estimate_message_tokens(msg);
            }
        }
        let summaries: u64 = self
            .summaries
            .iter()
            .map(|s| estimate_tokens(s) + 4)
            .sum::<u64>()
            + checkpoints;
        let raw_sum = (system + tools + chat + tool + summaries).max(1) as f64;
        let scale = used as f64 / raw_sum;
        let detail = json!({
            "system": (system as f64 * scale).round() as u64,
            "tools": (tools as f64 * scale).round() as u64,
            "chat": (chat as f64 * scale).round() as u64,
            "tool": (tool as f64 * scale).round() as u64,
            "summaries": (summaries as f64 * scale).round() as u64,
        });
        let pct = ((total_used as f64 / max as f64) * 100.0).min(100.0);
        let input_pct = ((used as f64 / max as f64) * 100.0).min(100.0);
        json!({
            "tokens": used,
            "used": used,
            "max": max,
            "maxTokens": max,
            "reserve": reserve,
            "outputReserve": reserve,
            "totalUsed": total_used,
            "occupied": total_used,
            "usage": format!("{input_pct:.1}"),
            "usageWithReserve": format!("{pct:.1}"),
            "pct": pct,
            "inputPct": input_pct,
            "exact": exact,
            "basis": if exact { "api" } else { "estimate" },
            "realPromptTokens": self.real_basis.as_ref().map(|b| b.prompt_tokens),
            "toolSchemaTokens": self.tool_schema_tokens,
            "tokenCalibration": (self.token_calibration * 1000.0).round() / 1000.0,
            "checkpoints": self.checkpoint_count,
            "totalMessages": self.messages.len(),
            "compaction": self.compaction_state,
            "detail": detail,
        })
    }

    pub fn clear_working_context(&mut self) {
        self.invalidate_real_basis();
        self.messages.clear();
        self.pinned_messages.clear();
        self.summaries.clear();
        self.compact_boundaries.clear();
        self.checkpoint_indexes.clear();
        self.pruned_indexes.clear();
        self.checkpoint_count = 0;
        self.compaction_state = None;
        self.token_calibration = 1.0;
    }

    /// Exports v2 `workingContext` snapshot matching `ContextManager.exportWorkingState()` 1:1.
    pub fn export_working_state(&self) -> Value {
        let entries: Vec<Value> = self
            .messages
            .iter()
            .map(|m| json!({"message": m}))
            .collect();
        let real_basis = if self.is_real_basis_valid() {
            serde_json::to_value(&self.real_basis).ok()
        } else {
            None
        };
        json!({
            "version": 2,
            "entries": entries,
            "summaries": self.summaries,
            "boundaries": self.compact_boundaries,
            "checkpointCount": self.checkpoint_count,
            "epochCheckpoint": self.epoch_checkpoint,
            "prunedIndexes": self.pruned_indexes.iter().copied().collect::<Vec<_>>(),
            "pinnedMessages": self.pinned_messages,
            "systemPrompt": self.system_prompt,
            "admittedSources": self.admitted_sources,
            "presentedTail": self.presented_tail,
            "toolSchemaTokens": self.tool_schema_tokens,
            "tokenCalibration": self.token_calibration,
            "realBasis": real_basis,
            "compaction": self.compaction_state,
        })
    }

    /// Restores transcript + v2 (or v1) `workingContext` from history or hot-handoff snapshot
    /// while preserving exact byte-identical `systemPrompt` and `realBasis` for KV prefix cache!
    pub fn load_from_history(&mut self, transcript: Vec<Value>, working_state: Option<&Value>) {
        self.history_messages = transcript.clone();
        self.summaries.clear();
        self.compact_boundaries.clear();
        self.checkpoint_indexes.clear();
        self.pruned_indexes.clear();
        self.pinned_messages.clear();
        self.real_basis = None;
        self.checkpoint_count = 0;

        let Some(ws) = working_state.filter(|v| v.is_object()) else {
            self.messages = transcript
                .into_iter()
                .filter(|m| {
                    m.pointer("/metadata/kind").and_then(Value::as_str) != Some("context-update")
                        && m.pointer("/metadata/contextExcluded") != Some(&Value::Bool(true))
                        && m.get("contextExcluded") != Some(&Value::Bool(true))
                })
                .collect();
            return;
        };

        let ver = ws.get("version").and_then(Value::as_u64).unwrap_or(1);
        let by_id: HashMap<String, Value> = if ver != 2 {
            transcript
                .iter()
                .filter_map(|m| {
                    let id = m
                        .pointer("/metadata/messageId")
                        .and_then(Value::as_str)
                        .or_else(|| m.get("id").and_then(Value::as_str))?;
                    Some((id.to_owned(), m.clone()))
                })
                .collect()
        } else {
            HashMap::new()
        };

        if let Some(entries) = ws.get("entries").and_then(Value::as_array) {
            self.messages = entries
                .iter()
                .filter_map(|entry| {
                    if ver != 2
                        && let Some(hid) = entry.get("historyId").and_then(Value::as_str)
                        && let Some(m) = by_id.get(hid)
                    {
                        return Some(m.clone());
                    }
                    entry.get("message").filter(|m| m.is_object()).cloned()
                })
                .collect();
        } else {
            self.messages = transcript;
        }

        self.summaries = ws
            .get("summaries")
            .and_then(Value::as_array)
            .map(|a| a.iter().filter_map(|v| v.as_str().map(str::to_owned)).collect())
            .unwrap_or_default();
        self.compact_boundaries = ws
            .get("boundaries")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        self.checkpoint_count = ws.get("checkpointCount").and_then(Value::as_u64).unwrap_or(0);
        self.epoch_checkpoint = ws
            .get("epochCheckpoint")
            .and_then(Value::as_i64)
            .unwrap_or(self.checkpoint_count as i64);
        for (i, m) in self.messages.iter().enumerate() {
            if m.pointer("/metadata/kind").and_then(Value::as_str) == Some("compaction-checkpoint") {
                self.checkpoint_indexes.insert(i);
            }
        }
        if let Some(arr) = ws.get("prunedIndexes").and_then(Value::as_array) {
            for v in arr {
                if let Some(idx) = v.as_u64().map(|n| n as usize)
                    && idx < self.messages.len()
                {
                    self.pruned_indexes.insert(idx);
                }
            }
        }
        if let Some(arr) = ws.get("pinnedMessages").and_then(Value::as_array) {
            for v in arr {
                if let Some(idx) = v.as_u64().map(|n| n as usize)
                    && idx < self.messages.len()
                {
                    self.pinned_messages.push(idx);
                }
            }
        }
        if let Some(sp) = ws.get("systemPrompt")
            && sp.get("role").and_then(Value::as_str) == Some("system")
            && sp.get("content").is_some_and(Value::is_string)
        {
            self.system_prompt = Some(sp.clone());
        }
        if let Some(arr) = ws.get("admittedSources").and_then(Value::as_array) {
            let pairs: Vec<(String, String)> = arr
                .iter()
                .filter_map(|p| {
                    let a = p.as_array()?;
                    Some((a.first()?.as_str()?.to_owned(), a.get(1)?.as_str()?.to_owned()))
                })
                .collect();
            if !pairs.is_empty() {
                self.admitted_sources = Some(pairs);
            }
        }
        self.presented_tail = ws.get("presentedTail").and_then(Value::as_str).map(str::to_owned);
        self.tool_schema_tokens = ws.get("toolSchemaTokens").and_then(Value::as_u64).unwrap_or(0);
        if let Some(cal) = ws.get("tokenCalibration").and_then(Value::as_f64)
            && (0.5..=2.0).contains(&cal)
        {
            self.token_calibration = cal;
        }
        if let Some(rb) = ws.get("realBasis")
            && let Ok(basis) = serde_json::from_value::<RealBasis>(rb.clone())
            && basis.msg_count <= self.messages.len()
            && basis.prompt_tokens > 0
            && basis.envelope_hash == self.envelope_hash()
        {
            self.real_basis = Some(basis);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn estimate_tokens_matches_node_cjk_and_ascii_formula() {
        assert_eq!(estimate_tokens("你好世界"), 6); // 4 * 1.5 = 6
        assert_eq!(estimate_tokens("hello"), 2); // ceil(5 * 0.4) = 2
        assert_eq!(estimate_tokens(""), 0);
    }

    #[test]
    fn real_basis_marks_exact_and_survives_v2_working_state_roundtrip() {
        let mut cm = ContextManager::new(131_072, 8192);
        cm.ensure_system_prompt("You are Furina.".into(), true);
        cm.set_tool_schema_tokens(2400);
        cm.add_message(json!({"role": "user", "content": "你好"}));
        cm.add_message(json!({"role": "assistant", "content": "你好呀"}));
        assert!(!cm.is_real_basis_valid());
        assert!(cm.set_real_basis(3210, "deepseek-chat"));
        assert!(cm.is_real_basis_valid());
        let bd = cm.get_usage_breakdown();
        assert_eq!(bd["exact"], true);
        assert_eq!(bd["used"], 3210);
        assert_eq!(bd["basis"], "api");

        // Round-trip v2 workingContext preserves systemPrompt & exact realBasis (KV prefix cache!)
        let exported = cm.export_working_state();
        let mut cm2 = ContextManager::new(131_072, 8192);
        cm2.load_from_history(cm.history_messages.clone(), Some(&exported));
        assert_eq!(cm2.system_prompt, cm.system_prompt);
        assert!(cm2.is_real_basis_valid());
        assert_eq!(cm2.get_total_tokens(), 3210);
    }

    #[test]
    fn envelope_hash_matches_node_utf16_and_empty_summaries() {
        let mut cm = ContextManager::new(1_000_000, 32_768);
        let prompt = "你是 Furina，中文系统提示词。";
        cm.ensure_system_prompt(prompt.into(), true);
        cm.set_tool_schema_tokens(1025);
        // JS: prompt.length (UTF-16 code units) | 1025 | JSON.stringify([]).length (2) | 0
        let expected_hash = format!("{}|1025|2|0", prompt.encode_utf16().count());
        assert_eq!(cm.envelope_hash(), expected_hash);

        let node_wc = json!({
            "version": 2,
            "entries": [
                {"message": {"role": "user", "content": "hi"}},
                {"message": {"role": "assistant", "content": "hello"}}
            ],
            "summaries": [],
            "checkpointCount": 0,
            "systemPrompt": {"role": "system", "content": prompt},
            "toolSchemaTokens": 1025,
            "realBasis": {
                "promptTokens": 10605,
                "msgCount": 2,
                "envelopeHash": expected_hash,
                "model": "deepseek-v4.1-flash",
                "ts": 1798200000000u64
            }
        });
        let mut cm_loaded = ContextManager::new(1_000_000, 32_768);
        cm_loaded.load_from_history(vec![], Some(&node_wc));
        assert!(cm_loaded.is_real_basis_valid());
        assert_eq!(cm_loaded.get_total_tokens(), 10605);
    }
}
