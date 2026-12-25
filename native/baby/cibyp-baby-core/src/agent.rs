// SPDX-License-Identifier: GPL-3.0-or-later
//! Multi-session AgentRuntime (Chat / Code / Babe) with full Node-aligned ContextManager,
//! real API usage exact indicator, budget control, multimodal attachments, searchable full
//! tool catalog (`toolSearch`), 30-second auto-deny Node-tool switch prompt across all
//! frontends, slash commands (`/minimal`, `/compact`, `/undo`, `/clear`, `/<skill>`), and
//! prompt-cache-preserving hot-handoff across Rust <-> Node backend switches.
use crate::budget::{
    build_usage_record_patch_with_paths, check_budget_exceeded, compute_usage_cost_resolved,
};
use crate::context::{ContextManager, TokenLimits, estimate_message_tokens, estimate_tokens, is_user_turn};
use crate::llm::{
    LlmConfig, StreamDelta, TokenUsage, model_entries, project_active_model,
    reasoning_variants_for_model, stream_completion,
};
use crate::mcp::McpManager;
use crate::proxy::ProxyConfig;
use crate::tools::{
    NodeToolCatalog, ToolContext, execute_native_tool, is_native_tool, needs_approval, tool_schemas,
};
use crate::workspaces::{self, Workspace};
use cibyp_protocol::discovery::now_ms;
use cibyp_protocol::disk::{
    DataPaths, add_auto_memory, babe_record_interaction, delete_history, list_history,
    load_auto_memories, load_babe_relationship, load_bundled_skills, load_history, load_knowledge,
    load_memories, load_settings, load_skills, load_todos, save_history, save_settings_patch,
    timestamp_ms,
};
use cibyp_protocol::logging;
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet, VecDeque};
use std::future::Future;
use std::path::{Path, PathBuf};
use std::pin::Pin;
use std::sync::Arc;
use tokio::sync::{Mutex, broadcast, oneshot, watch};

pub type ExternalToolInvoker = Arc<
    dyn Fn(String, Value) -> Pin<Box<dyn Future<Output = Result<Value, String>> + Send>>
        + Send
        + Sync,
>;

/// Invoked when a user approves switching from Rust to the full Node backend to run a
/// Node-only tool. Responsible for ensuring Node runtime is installed (auto-downloading with
/// progress if absent), exporting hot sessions, and performing the engine switch.
pub type NodeSwitchHandler = Arc<
    dyn Fn(String, String, Value) -> Pin<Box<dyn Future<Output = Result<Value, String>> + Send>>
        + Send
        + Sync,
>;

#[derive(Clone, Debug)]
pub struct ExternalToolSpec {
    pub name: String,
    pub description: String,
    pub parameters: Value,
    pub write: bool,
}

#[derive(Clone, Debug)]
pub struct EventPacket {
    pub sequence: u64,
    pub channel: String,
    pub payload: Value,
}

pub struct PendingInteraction {
    pub id: String,
    pub kind: String,
    pub tool_name: String,
    pub args: Value,
    pub responder: Option<oneshot::Sender<bool>>,
}

pub struct SessionState {
    pub key: String,
    pub mode: String,
    pub title: String,
    pub history_id: String,
    workspace: Workspace,
    pub temporary: bool,
    pub minimal_mode: bool,
    pub busy: bool,
    pub status: String,
    pub pool_entry_id: Option<String>,
    pub reasoning_effort: Option<String>,
    pub approval_policy: Option<String>,
    pub ctx: ContextManager,
    pub discovered_node_tools: Vec<String>,
    pub session_usage: TokenUsage,
    pub session_usage_by_model: HashMap<String, TokenUsage>,
    pub session_cost_usd: f64,
    pub working_ms: u64,
    pub run_started_at: Option<u64>,
    pub last_run_ms: u64,
    pub pending_hot: VecDeque<(String, Vec<Value>)>,
    pub pending_interaction: Option<PendingInteraction>,
    pub resume_tool_call: Option<Value>,
    pub cancel_tx: Option<watch::Sender<bool>>,
    pub created_at: u64,
    pub updated_at: u64,
}

fn parse_token_usage(val: Option<&Value>) -> TokenUsage {
    let Some(u) = val.filter(|v| v.is_object()) else {
        return TokenUsage::default();
    };
    TokenUsage {
        prompt_tokens: u
            .get("prompt")
            .or_else(|| u.get("promptTokens"))
            .and_then(Value::as_u64)
            .unwrap_or(0),
        completion_tokens: u
            .get("completion")
            .or_else(|| u.get("completionTokens"))
            .and_then(Value::as_u64)
            .unwrap_or(0),
        total_tokens: u
            .get("total")
            .or_else(|| u.get("totalTokens"))
            .and_then(Value::as_u64)
            .unwrap_or(0),
        cached_tokens: u
            .get("cached")
            .or_else(|| u.get("cachedTokens"))
            .and_then(Value::as_u64)
            .unwrap_or(0),
        cache_creation_tokens: u
            .get("cacheCreation")
            .or_else(|| u.get("cacheCreationTokens"))
            .and_then(Value::as_u64)
            .unwrap_or(0),
    }
}

fn parse_usage_by_model(val: Option<&Value>) -> HashMap<String, TokenUsage> {
    let mut out = HashMap::new();
    if let Some(map) = val.and_then(Value::as_object) {
        for (k, v) in map {
            let u = parse_token_usage(Some(v));
            if u.total_tokens > 0 || u.prompt_tokens > 0 || u.completion_tokens > 0 {
                out.insert(k.clone(), u);
            }
        }
    }
    out
}

impl SessionState {
    fn summary_json(&self, cfg: &LlmConfig) -> Value {
        json!({
            "key": self.key,
            "mode": self.mode,
            "title": self.title,
            "historyId": self.history_id,
            "workspace": self.workspace.path,
            "temporary": self.temporary,
            "minimalMode": self.minimal_mode,
            "busy": self.busy,
            "status": self.status,
            "model": cfg.model,
            "provider": cfg.provider,
            "poolEntryId": cfg.entry_id,
            "reasoningEffort": cfg.effort,
            "workspacePath": self.workspace.path,
            "codeWorkspacePath": (self.mode == "code").then_some(&self.workspace.path),
            "workspaceExplicit": self.workspace.explicit,
            "workspaceName": self.workspace.name,
            "conversationId": self.history_id,
            "createdAt": self.created_at,
            "updatedAt": self.updated_at,
        })
    }

    fn stats_json(&self) -> Value {
        let mut by_model = serde_json::Map::new();
        for (m, u) in &self.session_usage_by_model {
            by_model.insert(
                m.clone(),
                json!({
                    "promptTokens": u.prompt_tokens,
                    "completionTokens": u.completion_tokens,
                    "totalTokens": u.total_tokens,
                    "cachedTokens": u.cached_tokens,
                    "cacheCreationTokens": u.cache_creation_tokens,
                }),
            );
        }
        let context = self.ctx.get_usage_breakdown();
        json!({
            "usage": {
                "promptTokens": self.session_usage.prompt_tokens,
                "completionTokens": self.session_usage.completion_tokens,
                "totalTokens": self.session_usage.total_tokens,
                "cachedTokens": self.session_usage.cached_tokens,
                "cacheCreationTokens": self.session_usage.cache_creation_tokens,
            },
            "usageByModel": Value::Object(by_model),
            "context": context,
            "costUSD": self.session_cost_usd,
            "workingMs": self.working_ms,
            "runStartedAt": self.run_started_at,
            "lastRunMs": self.last_run_ms,
            "compaction": self.ctx.compaction_state,
        })
    }

    fn view_json(&self, cfg: &LlmConfig, settings: &Value) -> Value {
        let pending = self.pending_interaction.as_ref().map(|p| {
            json!({
                "id": p.id,
                "kind": p.kind,
                "toolName": p.tool_name,
                "args": p.args,
            })
        });
        let hot: Vec<Value> = self
            .pending_hot
            .iter()
            .map(|(text, atts)| json!({"text": text, "attachments": atts}))
            .collect();
        let mut view = self.summary_json(cfg);
        view["session"] = view.clone();
        view["messages"] = json!(self.ctx.history_messages);
        view["workingMessages"] = json!(self.ctx.messages);
        view["systemPrompt"] = self.ctx.system_prompt.clone().unwrap_or(Value::Null);
        if self.pool_entry_id.is_some() || self.reasoning_effort.is_some() {
            view["llmOverride"] = json!({
                "poolEntryId": self.pool_entry_id,
                "model": cfg.model,
                "reasoningEffort": self.reasoning_effort,
            });
        }
        view["pendingInteraction"] = json!(pending);
        view["pendingHotMessages"] = Value::Array(hot);
        view["minimalMode"] = json!(self.minimal_mode);
        view["approvalDefault"] = json!(
            settings
                .pointer("/approval/defaultPolicy")
                .and_then(Value::as_str)
                .unwrap_or("ask")
        );
        view["approvalOverride"] = json!(self.approval_policy);
        view["stats"] = self.stats_json();
        view
    }
}

pub struct AgentRuntime {
    pub paths: DataPaths,
    repo_root: Mutex<PathBuf>,
    node_catalog: Mutex<NodeToolCatalog>,
    pub settings: Mutex<Value>,
    pub sessions: Mutex<HashMap<String, SessionState>>,
    pub mcp: Arc<McpManager>,
    routing: Mutex<crate::opencode::Sessions>,
    external_tools: Mutex<Vec<ExternalToolSpec>>,
    external_invoker: Mutex<Option<ExternalToolInvoker>>,
    node_switch_handler: Mutex<Option<NodeSwitchHandler>>,
    seq: Mutex<u64>,
    replay: Mutex<VecDeque<EventPacket>>,
    tx: broadcast::Sender<EventPacket>,
}

impl AgentRuntime {
    pub fn new(paths: DataPaths) -> Result<Arc<Self>, String> {
        paths.ensure_dirs()?;
        let mut settings = load_settings(&paths);
        project_active_model(&mut settings);
        let (tx, _) = broadcast::channel(512);
        let default_root = std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."));
        let catalog = NodeToolCatalog::load(&default_root);
        Ok(Arc::new(Self {
            routing: Mutex::new(crate::opencode::Sessions::load(
                paths.data_dir.join("opencode-sessions.json"),
            )),
            repo_root: Mutex::new(default_root),
            node_catalog: Mutex::new(catalog),
            paths,
            settings: Mutex::new(settings),
            sessions: Mutex::new(HashMap::new()),
            mcp: Arc::new(McpManager::new()),
            external_tools: Mutex::new(Vec::new()),
            external_invoker: Mutex::new(None),
            node_switch_handler: Mutex::new(None),
            seq: Mutex::new(0),
            replay: Mutex::new(VecDeque::with_capacity(256)),
            tx,
        }))
    }

    pub async fn set_repo_root(&self, root: PathBuf) {
        let catalog = NodeToolCatalog::load(&root);
        *self.repo_root.lock().await = root;
        *self.node_catalog.lock().await = catalog;
    }

    pub async fn set_node_switch_handler(&self, handler: NodeSwitchHandler) {
        *self.node_switch_handler.lock().await = Some(handler);
    }

    pub async fn set_external_tools(
        &self,
        specs: Vec<ExternalToolSpec>,
        invoker: ExternalToolInvoker,
    ) {
        *self.external_tools.lock().await = specs;
        *self.external_invoker.lock().await = Some(invoker);
    }

    pub fn subscribe(&self) -> broadcast::Receiver<EventPacket> {
        self.tx.subscribe()
    }

    pub async fn current_sequence(&self) -> u64 {
        *self.seq.lock().await
    }

    pub async fn replay_after(&self, after: u64) -> Vec<EventPacket> {
        self.replay
            .lock()
            .await
            .iter()
            .filter(|e| e.sequence > after)
            .cloned()
            .collect()
    }

    pub async fn publish(&self, channel: &str, payload: Value) -> u64 {
        let sequence = {
            let mut s = self.seq.lock().await;
            *s += 1;
            *s
        };
        let pkt = EventPacket {
            sequence,
            channel: channel.to_owned(),
            payload,
        };
        {
            let mut buf = self.replay.lock().await;
            if buf.len() >= 1024 {
                buf.pop_front();
            }
            buf.push_back(pkt.clone());
        }
        let _ = self.tx.send(pkt);
        sequence
    }

    pub async fn get_settings(&self) -> Value {
        self.settings.lock().await.clone()
    }

    pub async fn save_settings(&self, patch: &Value) -> Result<Value, String> {
        self.save_settings_inner(patch, true).await
    }

    async fn save_settings_silent(&self, patch: &Value) -> Result<Value, String> {
        self.save_settings_inner(patch, false).await
    }

    async fn save_settings_inner(&self, patch: &Value, broadcast: bool) -> Result<Value, String> {
        let mut settings = self.settings.lock().await;
        let mut updated = save_settings_patch(&self.paths, patch)?;
        project_active_model(&mut updated);
        *settings = updated.clone();
        drop(settings);
        if broadcast {
            logging::reconfigure(&updated);
            logging::info("settings", "settings updated");
            self.publish("settings:changed", json!({})).await;
        }
        Ok(updated)
    }

    pub async fn create_session(&self, opts: &Value) -> Result<Value, String> {
        let mode = match opts.get("mode").and_then(Value::as_str).unwrap_or("chat") {
            "code" => "code",
            "babe" => "babe",
            _ => "chat",
        };
        let key = opts
            .get("key")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .map(str::to_owned)
            .unwrap_or_else(|| format!("rs:{}", uuid::Uuid::new_v4()));
        let mut settings = self.settings.lock().await;
        let mut sessions = self.sessions.lock().await;
        if let Some(existing) = sessions.get(&key) {
            return Ok(existing.summary_json(&LlmConfig::from_settings(
                &settings,
                existing.pool_entry_id.as_deref(),
            )));
        }
        let cfg = LlmConfig::from_settings(&settings, None);
        let limits = TokenLimits::resolve(&settings, None, None);
        let history_id = opts
            .get("historyId")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .map(str::to_owned)
            .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
        let workspace = Workspace::resolve(&self.paths, &mut settings, mode, opts, false)?;
        let temporary = opts
            .get("temporary")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        let now = now_ms();
        let state = SessionState {
            key: key.clone(),
            mode: mode.to_owned(),
            title: "New Chat".into(),
            history_id,
            workspace,
            temporary,
            minimal_mode: false,
            busy: false,
            status: "idle".into(),
            pool_entry_id: None,
            reasoning_effort: None,
            approval_policy: None,
            ctx: ContextManager::new(limits.context_tokens, limits.output_tokens),
            discovered_node_tools: Vec::new(),
            session_usage: TokenUsage::default(),
            session_usage_by_model: HashMap::new(),
            session_cost_usd: 0.0,
            working_ms: 0,
            run_started_at: None,
            last_run_ms: 0,
            pending_hot: VecDeque::new(),
            pending_interaction: None,
            resume_tool_call: None,
            cancel_tx: None,
            created_at: now,
            updated_at: now,
        };
        let summary = state.summary_json(&cfg);
        sessions.insert(key.clone(), state);
        drop(sessions);
        drop(settings);
        self.publish(
            "agent:session-event",
            json!({"type": "session-created", "key": key, "session": summary}),
        )
        .await;
        Ok(summary)
    }

    pub async fn workspace_base(&self) -> PathBuf {
        workspaces::base_dir(&self.paths, &*self.settings.lock().await)
    }

    pub async fn prepare_workspace(&self, key: &str) -> Result<Value, String> {
        let sessions = self.sessions.lock().await;
        let s = sessions.get(key).ok_or("Unknown session")?;
        s.workspace.materialize(&self.paths)?;
        Ok(json!({"ok":true,"workspacePath":s.workspace.path,"hostPath":s.workspace.path}))
    }

    pub async fn set_workspace(&self, key: &str, directory: &str) -> Result<Value, String> {
        let mut settings = self.settings.lock().await;
        let mut sessions = self.sessions.lock().await;
        let s = sessions.get_mut(key).ok_or("Unknown session")?;
        if s.busy {
            return Err("Stop the running task before changing workspace".into());
        }
        s.workspace = Workspace::select(
            &self.paths,
            &mut settings,
            &s.mode,
            PathBuf::from(directory.trim()),
        )?;
        if s.ctx.messages.is_empty() {
            s.ctx.system_prompt = None;
            s.ctx.invalidate_real_basis();
        }
        s.updated_at = now_ms();
        let result =
            json!({"ok":true,"workspacePath":s.workspace.path,"hostPath":s.workspace.path});
        drop(sessions);
        drop(settings);
        self.persist_session(key).await;
        self.publish(
            "agent:session-event",
            json!({"type":"view-changed","key":key,"workspace":result}),
        )
        .await;
        Ok(result)
    }

    pub async fn list_sessions(&self) -> Vec<Value> {
        let settings = self.settings.lock().await;
        let mut sessions = self
            .sessions
            .lock()
            .await
            .values()
            .map(|s| {
                s.summary_json(&LlmConfig::from_settings(
                    &settings,
                    s.pool_entry_id.as_deref(),
                ))
            })
            .collect::<Vec<_>>();
        sessions.sort_by_key(|s| s["updatedAt"].as_u64());
        sessions
    }

    pub async fn has_busy_sessions(&self) -> usize {
        self.sessions
            .lock()
            .await
            .values()
            .filter(|s| s.busy)
            .count()
    }

    pub async fn get_session(&self, key: &str) -> Option<Value> {
        let settings = self.settings.lock().await;
        let sessions = self.sessions.lock().await;
        let s = sessions.get(key)?;
        Some(s.summary_json(&LlmConfig::from_settings(
            &settings,
            s.pool_entry_id.as_deref(),
        )))
    }

    pub async fn get_view(&self, key: &str) -> Option<Value> {
        self.get_view_with_options(key, true).await
    }

    pub async fn get_view_with_options(&self, key: &str, include_working: bool) -> Option<Value> {
        let (
            mode,
            minimal,
            discovered,
            workspace,
            settings_snap,
            pool_entry_id,
            needs_sys,
            needs_tool_tokens,
        ) = {
            let settings = self.settings.lock().await;
            let sessions = self.sessions.lock().await;
            let s = sessions.get(key)?;
            (
                s.mode.clone(),
                s.minimal_mode,
                s.discovered_node_tools.clone(),
                s.workspace.path.clone(),
                settings.clone(),
                s.pool_entry_id.clone(),
                s.ctx.system_prompt.is_none(),
                !s.ctx.is_real_basis_valid() && s.ctx.tool_schema_tokens == 0,
            )
        };
        let tool_tokens = if needs_tool_tokens {
            let tools = self.request_tools(&mode, minimal, &discovered).await;
            Some((Value::Array(tools).to_string().len() / 4) as u64)
        } else {
            None
        };
        let limits = TokenLimits::resolve(&settings_snap, pool_entry_id.as_deref(), None);
        let sys_opt = if needs_sys {
            Some(self.build_system_prompt(&mode, minimal, &workspace, &settings_snap))
        } else {
            None
        };

        let mut sessions = self.sessions.lock().await;
        let s = sessions.get_mut(key)?;
        s.ctx.set_limits(&limits);
        if let Some(sys) = sys_opt {
            s.ctx.ensure_system_prompt(sys, false);
        }
        if let Some(tt) = tool_tokens {
            s.ctx.set_tool_schema_tokens(tt);
        }
        let cfg = LlmConfig::from_settings_with_effort(
            &settings_snap,
            s.pool_entry_id.as_deref(),
            s.reasoning_effort.as_deref(),
        );
        let mut view = s.view_json(&cfg, &settings_snap);
        if !include_working
            && let Some(obj) = view.as_object_mut()
        {
            obj.remove("workingMessages");
        }
        Some(view)
    }

    pub async fn session_models(&self, key: &str) -> Result<Value, String> {
        let settings = self.settings.lock().await;
        let sessions = self.sessions.lock().await;
        let s = sessions.get(key).ok_or("Unknown session")?;
        let base_cfg = LlmConfig::from_settings(&settings, s.pool_entry_id.as_deref());
        let cfg = LlmConfig::from_settings_with_effort(
            &settings,
            s.pool_entry_id.as_deref(),
            s.reasoning_effort.as_deref(),
        );
        let llm = &settings["llm"];
        let entries: Vec<_> = model_entries(llm)
            .map(|e| {
                json!({
                    "id": e["id"], "model": e["model"],
                    "label": e["label"].as_str().filter(|l| !l.is_empty()).or_else(|| e["model"].as_str()),
                    "provider": e["provider"].as_str().unwrap_or("openai-compat"),
                    "default": e["id"] == llm["activeEntryId"]
                })
            })
            .collect();
        let variants = reasoning_variants_for_model(&cfg.provider, &cfg.model);
        Ok(json!({
            "busy": s.busy,
            "selected": cfg.entry_id,
            "model": cfg.model,
            "effort": cfg.effort,
            "defaultEffort": base_cfg.effort,
            "variants": variants,
            "entries": entries
        }))
    }

    pub async fn set_session_reasoning(&self, key: &str, effort: &str) -> Result<Value, String> {
        let norm = effort.trim().to_ascii_lowercase();
        let clean = match norm.as_str() {
            "" | "default" => None,
            "off" | "none" => Some("off".to_owned()),
            "low" | "medium" | "high" | "xhigh" | "max" => Some(norm),
            _ => return Err(format!("Unsupported reasoning effort: {effort}")),
        };
        {
            let mut sessions = self.sessions.lock().await;
            let s = sessions.get_mut(key).ok_or("Unknown session")?;
            s.reasoning_effort = clean;
            s.updated_at = now_ms();
        }
        self.publish(
            "agent:session-event",
            json!({"type": "view-changed", "key": key}),
        )
        .await;
        Ok(json!({"ok": true, "view": self.get_view(key).await}))
    }

    pub async fn set_session_approval(
        &self,
        key: &str,
        policy: Option<&str>,
    ) -> Result<Value, String> {
        let clean = policy
            .map(str::trim)
            .filter(|s| !s.is_empty() && *s != "default")
            .map(str::to_owned);
        {
            let mut sessions = self.sessions.lock().await;
            let s = sessions.get_mut(key).ok_or("Unknown session")?;
            s.approval_policy = clean;
            s.updated_at = now_ms();
        }
        self.publish(
            "agent:session-event",
            json!({"type": "view-changed", "key": key}),
        )
        .await;
        Ok(json!({"ok": true, "view": self.get_view(key).await}))
    }

    pub async fn set_minimal_mode(&self, key: &str, enabled: bool) -> Result<Value, String> {
        {
            let mut sessions = self.sessions.lock().await;
            let s = sessions.get_mut(key).ok_or("Unknown session")?;
            if s.mode == "babe" {
                return Ok(json!({"ok": false, "error": "Minimal mode is unavailable in Babe mode"}));
            }
            if s.busy {
                return Ok(json!({"ok": false, "error": "Wait for the current task before toggling minimal mode"}));
            }
            if s.minimal_mode != enabled {
                s.minimal_mode = enabled;
                s.ctx.system_prompt = None;
                s.ctx.invalidate_real_basis();
                s.updated_at = now_ms();
            }
        }
        self.publish(
            "agent:session-event",
            json!({"type": "view-changed", "key": key}),
        )
        .await;
        Ok(json!({"ok": true, "minimal": enabled, "view": self.get_view(key).await}))
    }

    pub async fn undo_session(&self, key: &str) -> Result<Value, String> {
        let restored = {
            let mut sessions = self.sessions.lock().await;
            let s = sessions.get_mut(key).ok_or("Unknown session")?;
            if s.busy {
                return Ok(json!({"ok": false, "error": "Stop the current task before undoing"}));
            }
            let Some(last_user_idx) = s.ctx.history_messages.iter().rposition(is_user_turn) else {
                return Ok(json!({"ok": false, "error": "Nothing to undo"}));
            };
            let removed_msg = s.ctx.history_messages[last_user_idx].clone();
            let restored_text = removed_msg
                .pointer("/metadata/displayContent")
                .and_then(Value::as_str)
                .or_else(|| removed_msg.get("content").and_then(Value::as_str))
                .or_else(|| {
                    removed_msg
                        .get("content")
                        .and_then(Value::as_array)
                        .and_then(|arr| arr.iter().find_map(|p| p.get("text").and_then(Value::as_str)))
                })
                .unwrap_or("")
                .to_owned();
            let removed_ids: HashSet<String> = s.ctx.history_messages[last_user_idx..]
                .iter()
                .filter_map(|m| {
                    m.pointer("/metadata/messageId")
                        .and_then(Value::as_str)
                        .or_else(|| m.get("id").and_then(Value::as_str))
                        .map(str::to_owned)
                })
                .collect();
            s.ctx.history_messages.truncate(last_user_idx);
            s.ctx.messages.retain(|m| {
                let id = m
                    .pointer("/metadata/messageId")
                    .and_then(Value::as_str)
                    .or_else(|| m.get("id").and_then(Value::as_str))
                    .unwrap_or("");
                !removed_ids.contains(id)
            });
            s.ctx.invalidate_real_basis();
            s.updated_at = now_ms();
            restored_text
        };
        self.persist_session(key).await;
        self.publish(
            "agent:session-event",
            json!({"type": "view-changed", "key": key}),
        )
        .await;
        Ok(json!({"ok": true, "text": restored, "view": self.get_view(key).await}))
    }

    pub async fn rename_session_title(&self, key: &str, title: &str) -> Result<Value, String> {
        let clean = title.trim();
        if clean.is_empty() {
            return Err("Title is empty".into());
        }
        {
            let mut sessions = self.sessions.lock().await;
            let s = sessions.get_mut(key).ok_or("Unknown session")?;
            s.title = clean.chars().take(80).collect();
            s.updated_at = now_ms();
        }
        self.persist_session(key).await;
        self.publish(
            "agent:session-event",
            json!({"type": "view-changed", "key": key}),
        )
        .await;
        Ok(json!({"ok": true, "title": clean}))
    }

    pub async fn clear_session(&self, key: &str) -> Result<Value, String> {
        {
            let mut sessions = self.sessions.lock().await;
            let s = sessions.get_mut(key).ok_or("Unknown session")?;
            if s.busy {
                return Ok(json!({"ok": false, "error": "Session is busy"}));
            }
            s.ctx.clear_working_context();
            s.ctx.history_messages.clear();
            s.pending_hot.clear();
            s.updated_at = now_ms();
        }
        self.persist_session(key).await;
        self.publish(
            "agent:session-event",
            json!({"type": "view-changed", "key": key}),
        )
        .await;
        Ok(json!({"ok": true, "view": self.get_view(key).await}))
    }

    pub async fn compact_session(&self, key: &str) -> Result<Value, String> {
        self.compact_session_with_focus(key, "").await
    }

    /// Exact Tier 1 LLM structured semantic compaction matching `ContextManager.summarizeWithLLM()`.
    pub async fn compact_session_with_focus(&self, key: &str, focus: &str) -> Result<Value, String> {
        let settings = self.get_settings().await;
        let prep = {
            let sessions = self.sessions.lock().await;
            let s = sessions.get(key).ok_or("Unknown session")?;
            if s.busy {
                return Ok(json!({"ok": false, "error": "Session is busy"}));
            }
            let policy = s.ctx.resolve_policy(&settings);
            let Some((start, end)) = s.ctx.find_compact_range(&policy, true) else {
                return Ok(json!({"ok": true, "skipped": true, "message": "没有可压缩的早期对话，已保留最近一轮"}));
            };
            let last_user = s.ctx.messages.iter().rposition(is_user_turn);
            let resume = last_user
                .filter(|&lu| lu >= start && lu < end)
                .map(|lu| s.ctx.messages[lu].clone());
            let head_tokens: u64 = s.ctx.messages[start..end]
                .iter()
                .filter(|m| resume.as_ref().is_none_or(|r| *m != r))
                .map(estimate_message_tokens)
                .sum();
            let instr0 = s.ctx.build_compaction_instruction(start, end, focus, false);
            let instr1 = s.ctx.build_compaction_instruction(start, end, focus, true);
            let replay0 = s.ctx.get_replay_messages(end, &instr0);
            let replay1 = s.ctx.get_replay_messages(end, &instr1);
            let mut cfg = LlmConfig::from_settings_with_effort(
                &settings,
                s.pool_entry_id.as_deref(),
                s.reasoning_effort.as_deref(),
            );
            let limits = TokenLimits::resolve(&settings, s.pool_entry_id.as_deref(), None);
            if let Some(st) = limits.summary_tokens {
                cfg.max_tokens = st as u32;
            }
            cfg.temperature = Some(0.3);
            (
                start,
                end,
                resume,
                head_tokens,
                replay0,
                replay1,
                cfg,
                s.mode.clone(),
                s.minimal_mode,
                s.discovered_node_tools.clone(),
            )
        };

        let (start, end, resume, head_tokens, replay0, replay1, cfg, mode, minimal, discovered) = prep;
        let tools = self.request_tools(&mode, minimal, &discovered).await;
        let max_retries = settings
            .pointer("/contextCompaction/compactionRetries")
            .and_then(Value::as_u64)
            .unwrap_or(1)
            .min(3) as usize;

        let mut summary = String::new();
        let mut last_err = String::new();
        for attempt in 0..=max_retries {
            let replay = if attempt == 0 { &replay0 } else { &replay1 };
            let (_tx, rx) = watch::channel(false);
            match stream_completion(&cfg, replay, &tools, rx, |_| {}).await {
                Ok(resp) => {
                    let cand = resp.content.trim().to_owned();
                    if cand.is_empty() {
                        last_err = "摘要内容为空".into();
                        continue;
                    }
                    let sum_tok = estimate_tokens(&cand);
                    if sum_tok < ((head_tokens as f64 * 0.85) as u64).max(64) || attempt == max_retries {
                        summary = cand;
                        break;
                    }
                    last_err = "检查点未缩小上下文".into();
                }
                Err(e) => {
                    last_err = e;
                }
            }
        }

        if summary.is_empty() {
            return Ok(json!({
                "ok": false,
                "error": format!("LLM 摘要失败：{last_err}"),
                "message": format!("LLM 摘要失败：{last_err}")
            }));
        }

        let removed = {
            let mut sessions = self.sessions.lock().await;
            let s = sessions.get_mut(key).ok_or("Unknown session")?;
            let cnt = s.ctx.apply_checkpoint(start, end, &summary, false, resume);
            s.ctx.compaction_state = Some(json!({
                "phase": "done",
                "source": "manual",
                "summarizedCount": cnt,
                "finishedAt": now_ms()
            }));
            s.updated_at = now_ms();
            cnt
        };
        self.persist_session(key).await;
        self.publish(
            "agent:session-event",
            json!({"type": "view-changed", "key": key}),
        )
        .await;
        Ok(json!({
            "ok": true,
            "compacted": removed,
            "message": format!("已生成结构化检查点（压缩 {removed} 条消息）"),
            "view": self.get_view(key).await
        }))
    }

    pub async fn get_message_edit_plan(
        &self,
        key: &str,
        ids: &[String],
        _scope: &str,
    ) -> Result<Value, String> {
        let sessions = self.sessions.lock().await;
        let s = sessions.get(key).ok_or("Unknown session")?;
        let id_set: HashSet<&str> = ids.iter().map(String::as_str).collect();
        let match_id = |m: &Value| {
            m.get("id")
                .and_then(Value::as_str)
                .or_else(|| m.pointer("/metadata/messageId").and_then(Value::as_str))
                .is_some_and(|i| id_set.contains(i))
        };
        let selected = s.ctx.history_messages.iter().filter(|m| match_id(m)).count();
        let first_idx = s
            .ctx
            .history_messages
            .iter()
            .position(match_id)
            .unwrap_or(s.ctx.history_messages.len());
        Ok(json!({
            "selectedCount": selected,
            "affectedCount": selected,
            "rawContextCount": s.ctx.messages.len(),
            "preservedPrefixCount": first_idx,
            "retainedInSummary": false
        }))
    }

    pub async fn edit_messages(
        &self,
        key: &str,
        ids: &[String],
        scope: &str,
    ) -> Result<Value, String> {
        let id_set: HashSet<&str> = ids.iter().map(String::as_str).collect();
        let match_id = |m: &Value| {
            m.get("id")
                .and_then(Value::as_str)
                .or_else(|| m.pointer("/metadata/messageId").and_then(Value::as_str))
                .is_some_and(|i| id_set.contains(i))
        };
        {
            let mut sessions = self.sessions.lock().await;
            let s = sessions.get_mut(key).ok_or("Unknown session")?;
            if s.busy {
                return Ok(
                    json!({"ok": false, "error": "Stop the active task before editing messages"}),
                );
            }
            if scope == "context" {
                for m in &mut s.ctx.history_messages {
                    if match_id(m) {
                        let cur = m
                            .get("contextExcluded")
                            .or_else(|| m.pointer("/metadata/contextExcluded"))
                            .and_then(Value::as_bool)
                            .unwrap_or(false);
                        m["contextExcluded"] = json!(!cur);
                        if m.get("metadata").is_some_and(Value::is_object) {
                            m["metadata"]["contextExcluded"] = json!(!cur);
                        }
                    }
                }
                s.ctx.messages.retain(|m| !match_id(m));
            } else {
                s.ctx.history_messages.retain(|m| !match_id(m));
                s.ctx.messages.retain(|m| !match_id(m));
            }
            s.ctx.invalidate_real_basis();
            s.updated_at = now_ms();
        }
        self.persist_session(key).await;
        self.publish(
            "agent:session-event",
            json!({"type": "view-changed", "key": key}),
        )
        .await;
        Ok(json!({"ok": true, "view": self.get_view(key).await}))
    }

    pub async fn select_session_model(&self, key: &str, id: &str) -> Result<Value, String> {
        {
            let settings = self.settings.lock().await;
            if !model_entries(&settings["llm"]).any(|e| e["id"] == id) {
                return Err("Model unavailable in the model pool".into());
            }
            let limits = TokenLimits::resolve(&settings, Some(id), None);
            let mut sessions = self.sessions.lock().await;
            let session = sessions.get_mut(key).ok_or("Unknown session")?;
            if session.busy {
                return Err("Wait for the current task before switching models".into());
            }
            session.pool_entry_id = Some(id.to_owned());
            session.ctx.set_limits(&limits);
            session.ctx.invalidate_real_basis();
        }
        self.publish(
            "agent:session-event",
            json!({"type":"view-changed","key":key}),
        )
        .await;
        Ok(json!({"ok":true, "view":self.get_view(key).await}))
    }

    pub async fn close_session(&self, key: &str) -> bool {
        let removed = self.sessions.lock().await.remove(key);
        if let Some(mut s) = removed {
            if let Some(tx) = s.cancel_tx.take() {
                let _ = tx.send(true);
            }
            self.publish(
                "agent:session-event",
                json!({"type": "session-closed", "key": key}),
            )
            .await;
            true
        } else {
            false
        }
    }

    pub async fn stop_session(&self, key: &str) -> bool {
        let mut sessions = self.sessions.lock().await;
        let Some(s) = sessions.get_mut(key) else {
            return false;
        };
        if let Some(tx) = s.cancel_tx.take() {
            let _ = tx.send(true);
        }
        if let Some(mut pending) = s.pending_interaction.take()
            && let Some(resp) = pending.responder.take()
        {
            let _ = resp.send(false);
        }
        s.busy = false;
        s.status = "interrupted".into();
        s.run_started_at = None;
        drop(sessions);
        self.publish(
            "agent:session-event",
            json!({"type": "status", "key": key, "status": "interrupted"}),
        )
        .await;
        true
    }

    pub async fn stop_all(&self) {
        let keys: Vec<String> = self.sessions.lock().await.keys().cloned().collect();
        for k in keys {
            self.stop_session(&k).await;
        }
    }

    pub async fn respond_interaction(
        &self,
        key: &str,
        approved: bool,
        interaction_id: Option<&str>,
    ) -> Result<Value, String> {
        let mut sessions = self.sessions.lock().await;
        let s = sessions.get_mut(key).ok_or("Unknown session")?;
        if let Some(id) = interaction_id
            && s.pending_interaction.as_ref().is_none_or(|p| p.id != id)
        {
            return Err("Interaction has changed".into());
        }
        let Some(mut pending) = s.pending_interaction.take() else {
            return Ok(json!({"ok": false, "error": "No pending interaction"}));
        };
        if let Some(tx) = pending.responder.take() {
            let _ = tx.send(approved);
        }
        Ok(json!({"ok": true, "approved": approved}))
    }

    pub async fn open_history(&self, mode: &str, id: &str) -> Result<Value, String> {
        let doc = load_history(&self.paths, mode, id).ok_or("History not found")?;
        let key = format!("rs:hist:{mode}:{id}");
        let mut settings = self.settings.lock().await;
        let mut sessions = self.sessions.lock().await;
        if let Some(existing) = sessions.get(&key) {
            return Ok(existing.summary_json(&LlmConfig::from_settings(
                &settings,
                existing.pool_entry_id.as_deref(),
            )));
        }
        let msgs = doc
            .get("messages")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        let title = doc
            .get("title")
            .and_then(Value::as_str)
            .unwrap_or("History")
            .to_owned();
        let workspace = Workspace::resolve(&self.paths, &mut settings, mode, &doc, true)?;
        let pool_entry_id = doc
            .pointer("/llmOverride/poolEntryId")
            .and_then(Value::as_str)
            .map(str::to_owned);
        let limits = TokenLimits::resolve(&settings, pool_entry_id.as_deref(), None);
        let mut ctx = ContextManager::new(limits.context_tokens, limits.output_tokens);
        ctx.load_from_history(msgs, doc.get("workingContext"));
        let now = now_ms();
        let session_usage = parse_token_usage(doc.get("usage"));
        let session_usage_by_model = parse_usage_by_model(doc.get("usageByModel"));
        let cfg_m = LlmConfig::from_settings(&settings, pool_entry_id.as_deref());
        let mut session_cost_usd = 0.0f64;
        for (m, u) in &session_usage_by_model {
            session_cost_usd += compute_usage_cost_resolved(
                Some(&self.paths),
                u,
                m,
                &cfg_m.provider,
                Some(&cfg_m.api_url),
                None,
                &settings,
            )
            .cost_usd;
        }
        if session_cost_usd == 0.0 && session_usage.total_tokens > 0 {
            session_cost_usd = compute_usage_cost_resolved(
                Some(&self.paths),
                &session_usage,
                &cfg_m.model,
                &cfg_m.provider,
                Some(&cfg_m.api_url),
                None,
                &settings,
            )
            .cost_usd;
        }
        let state = SessionState {
            key: key.clone(),
            mode: mode.to_owned(),
            title,
            history_id: id.to_owned(),
            workspace,
            temporary: false,
            minimal_mode: doc
                .get("minimal")
                .or_else(|| doc.get("minimalMode"))
                .and_then(Value::as_bool)
                .unwrap_or(false),
            busy: false,
            status: "idle".into(),
            pool_entry_id,
            reasoning_effort: doc
                .pointer("/llmOverride/reasoningEffort")
                .and_then(Value::as_str)
                .map(str::to_owned),
            approval_policy: doc
                .get("approvalOverride")
                .or_else(|| doc.get("approvalPolicy"))
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty() && *s != "default")
                .map(str::to_owned),
            ctx,
            discovered_node_tools: Vec::new(),
            session_usage,
            session_usage_by_model,
            session_cost_usd,
            working_ms: doc.get("workingMs").and_then(Value::as_u64).unwrap_or(0),
            run_started_at: None,
            last_run_ms: doc.get("lastRunMs").and_then(Value::as_u64).unwrap_or(0),
            pending_hot: VecDeque::new(),
            pending_interaction: None,
            resume_tool_call: None,
            cancel_tx: None,
            created_at: timestamp_ms(&doc["createdAt"]).unwrap_or(now),
            updated_at: timestamp_ms(&doc["updatedAt"]).unwrap_or(now),
        };
        let cfg = LlmConfig::from_settings(&settings, state.pool_entry_id.as_deref());
        let summary = state.summary_json(&cfg);
        sessions.insert(key, state);
        Ok(summary)
    }

    /// Loads a persisted history document into an existing session in-place (used by V1/V2
    /// `Agent.prototype.loadFromHistory` via `agentAction(key, 'loadFromHistory', [conv])`).
    pub async fn load_session_from_history(&self, key: &str, conv: &Value) -> Result<Value, String> {
        let mode = {
            let sessions = self.sessions.lock().await;
            let s = sessions.get(key).ok_or("Unknown session")?;
            if s.busy {
                return Err("Wait for the current task before loading history".into());
            }
            s.mode.clone()
        };

        let doc = if let Some(id_str) = conv.as_str() {
            load_history(&self.paths, &mode, id_str)
                .ok_or_else(|| "History not found".to_owned())?
        } else if conv.is_object() {
            let mut merged = conv.clone();
            let has_messages = merged.get("messages").and_then(Value::as_array).is_some();
            let needs_ctx = merged.get("workingContext").is_none()
                && merged.get("contextRef").and_then(Value::as_str).is_some();
            if (!has_messages || needs_ctx)
                && let Some(id_str) = merged
                    .get("id")
                    .or_else(|| merged.get("historyId"))
                    .or_else(|| merged.get("conversationId"))
                    .and_then(Value::as_str)
            {
                let disk_doc = load_history(&self.paths, &mode, id_str).or_else(|| {
                    if mode == "code" {
                        let ws = merged
                            .get("workspacePath")
                            .or_else(|| merged.get("codeWorkspacePath"))
                            .or_else(|| merged.get("workspace"))
                            .and_then(Value::as_str)?;
                        cibyp_protocol::disk::load_history_in_dir(
                            &Path::new(ws).join(".cibyp-code-history"),
                            id_str,
                        )
                    } else {
                        None
                    }
                });
                if let Some(disk) = disk_doc {
                    if !has_messages {
                        merged = disk;
                    } else if needs_ctx
                        && let Some(wc) = disk.get("workingContext")
                        && let Some(obj) = merged.as_object_mut()
                    {
                        obj.remove("contextRef");
                        obj.insert("workingContext".into(), wc.clone());
                    }
                }
            }
            merged
        } else {
            return Err("Invalid conversation payload".into());
        };

        let msgs = doc
            .get("messages")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        let hist_id = doc
            .get("id")
            .or_else(|| doc.get("historyId"))
            .or_else(|| doc.get("conversationId"))
            .and_then(Value::as_str)
            .filter(|s| !s.trim().is_empty())
            .map(str::to_owned);
        let title = doc
            .get("title")
            .and_then(Value::as_str)
            .filter(|s| !s.trim().is_empty())
            .map(str::to_owned);
        let pool_entry_id = doc
            .pointer("/llmOverride/poolEntryId")
            .or_else(|| doc.get("poolEntryId"))
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .map(str::to_owned);
        let reasoning_effort = doc
            .pointer("/llmOverride/reasoningEffort")
            .or_else(|| doc.get("reasoningEffort"))
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .map(str::to_owned);
        let approval_policy = doc
            .get("approvalOverride")
            .or_else(|| doc.get("approvalPolicy"))
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty() && *s != "default")
            .map(str::to_owned);
        let minimal_mode = doc
            .get("minimal")
            .or_else(|| doc.get("minimalMode"))
            .and_then(Value::as_bool)
            .unwrap_or(false);
        let working_ms = doc.get("workingMs").and_then(Value::as_u64).unwrap_or(0);
        let last_run_ms = doc.get("lastRunMs").and_then(Value::as_u64).unwrap_or(0);
        let usage = parse_token_usage(doc.get("usage"));
        let usage_by_model = parse_usage_by_model(doc.get("usageByModel"));
        let has_ws_hint = doc
            .get("workspacePath")
            .or_else(|| doc.get("codeWorkspacePath"))
            .or_else(|| doc.get("workspace"))
            .and_then(Value::as_str)
            .is_some_and(|s| !s.trim().is_empty());

        {
            let mut settings = self.settings.lock().await;
            let limits = TokenLimits::resolve(&settings, pool_entry_id.as_deref(), None);
            let cfg_m = LlmConfig::from_settings(&settings, pool_entry_id.as_deref());
            let mut session_cost_usd = 0.0f64;
            for (m, u) in &usage_by_model {
                session_cost_usd += compute_usage_cost_resolved(
                    Some(&self.paths),
                    u,
                    m,
                    &cfg_m.provider,
                    Some(&cfg_m.api_url),
                    None,
                    &settings,
                )
                .cost_usd;
            }
            if session_cost_usd == 0.0 && usage.total_tokens > 0 {
                session_cost_usd = compute_usage_cost_resolved(
                    Some(&self.paths),
                    &usage,
                    &cfg_m.model,
                    &cfg_m.provider,
                    Some(&cfg_m.api_url),
                    None,
                    &settings,
                )
                .cost_usd;
            }
            let resolved_ws = if has_ws_hint {
                Workspace::resolve(&self.paths, &mut settings, &mode, &doc, true).ok()
            } else {
                None
            };
            let mut sessions = self.sessions.lock().await;
            let s = sessions.get_mut(key).ok_or("Unknown session")?;
            if s.busy {
                return Err("Wait for the current task before loading history".into());
            }
            if let Some(id) = hist_id {
                s.history_id = id;
            }
            if let Some(t) = title {
                s.title = t;
            }
            if let Some(ws) = resolved_ws {
                s.workspace = ws;
            }
            if let Some(ws_name) = doc
                .get("workspaceName")
                .and_then(Value::as_str)
                .filter(|n| !n.trim().is_empty())
            {
                s.workspace.name = ws_name.to_owned();
            }
            s.temporary = false;
            s.minimal_mode = minimal_mode;
            s.pool_entry_id = pool_entry_id;
            s.reasoning_effort = reasoning_effort;
            s.approval_policy = approval_policy;
            s.working_ms = working_ms;
            s.last_run_ms = last_run_ms;
            s.session_usage = usage;
            s.session_usage_by_model = usage_by_model;
            s.session_cost_usd = session_cost_usd;
            s.pending_hot.clear();
            s.status = match doc.get("status").and_then(Value::as_str).unwrap_or("idle") {
                "stopped" | "interrupted" | "error" | "crashed" | "done" => {
                    doc["status"].as_str().unwrap_or("idle").to_owned()
                }
                _ => "idle".to_owned(),
            };
            let now = now_ms();
            s.created_at = timestamp_ms(&doc["createdAt"]).unwrap_or(now);
            s.updated_at = timestamp_ms(&doc["updatedAt"])
                .or_else(|| doc.get("ts").and_then(Value::as_u64))
                .unwrap_or(now);
            let mut ctx = ContextManager::new(limits.context_tokens, limits.output_tokens);
            ctx.load_from_history(msgs, doc.get("workingContext"));
            s.ctx = ctx;
        }

        self.publish(
            "agent:session-event",
            json!({"type": "view-changed", "key": key}),
        )
        .await;
        self.get_view(key)
            .await
            .ok_or_else(|| "Unknown session".to_owned())
    }

    pub async fn persist_session_now(&self, key: &str) -> Result<Value, String> {
        self.persist_session(key).await;
        self.get_view(key)
            .await
            .ok_or_else(|| "Unknown session".to_owned())
    }

    pub async fn clear_session_context(&self, key: &str) -> Result<Value, String> {
        {
            let mut sessions = self.sessions.lock().await;
            let s = sessions.get_mut(key).ok_or("Unknown session")?;
            if s.busy {
                return Err("Session is busy".into());
            }
            s.ctx.clear_working_context();
            s.updated_at = now_ms();
        }
        self.persist_session(key).await;
        self.publish(
            "agent:session-event",
            json!({"type": "view-changed", "key": key}),
        )
        .await;
        self.get_view(key)
            .await
            .ok_or_else(|| "Unknown session".to_owned())
    }

    /// Exports all active live sessions (including exact frozen `systemPrompt`, `workingContext` v2,
    /// `realBasis`, and optional `resumeToolCall`) so the incoming Node backend hydrates them
    /// losslessly WITHOUT invalidating the LLM provider's KV prompt cache!
    pub async fn export_hot_sessions(&self) -> Vec<Value> {
        let keys: Vec<String> = self.sessions.lock().await.keys().cloned().collect();
        for k in &keys {
            self.persist_session(k).await;
        }
        let sessions = self.sessions.lock().await;
        let mut out = Vec::new();
        for s in sessions.values() {
            if s.ctx.history_messages.is_empty() && s.resume_tool_call.is_none() {
                continue;
            }
            out.push(json!({
                "key": s.key,
                "mode": s.mode,
                "title": s.title,
                "historyId": s.history_id,
                "workspacePath": s.workspace.path,
                "workspaceExplicit": s.workspace.explicit,
                "workspaceName": s.workspace.name,
                "temporary": s.temporary,
                "minimalMode": s.minimal_mode,
                "poolEntryId": s.pool_entry_id,
                "reasoningEffort": s.reasoning_effort,
                "approvalOverride": s.approval_policy,
                "approvalPolicy": s.approval_policy,
                "messages": s.ctx.history_messages,
                "workingContext": s.ctx.export_working_state(),
                "sessionUsage": s.session_usage,
                "sessionCostUSD": s.session_cost_usd,
                "workingMs": s.working_ms,
                "resumeToolCall": s.resume_tool_call,
                "createdAt": s.created_at,
                "updatedAt": s.updated_at,
            }));
        }
        out
    }

    /// Restores live sessions handed off from the Node backend during a Node -> Rust switch,
    /// preserving exact `systemPrompt`, `workingContext` v2, and `realBasis` for warm prompt cache!
    pub async fn import_hot_sessions(&self, snapshots: &[Value]) -> usize {
        if snapshots.is_empty() {
            return 0;
        }
        let mut settings = self.settings.lock().await;
        let mut sessions = self.sessions.lock().await;
        let mut count = 0usize;
        for snap in snapshots {
            let Some(key) = snap.get("key").and_then(Value::as_str).filter(|s| !s.is_empty()) else {
                continue;
            };
            let mode = match snap.get("mode").and_then(Value::as_str).unwrap_or("chat") {
                "code" => "code",
                "babe" => "babe",
                _ => "chat",
            };
            let Ok(workspace) = Workspace::resolve(&self.paths, &mut settings, mode, snap, true) else {
                continue;
            };
            let pool_entry_id = snap
                .get("poolEntryId")
                .or_else(|| snap.pointer("/llmOverride/poolEntryId"))
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
                .map(str::to_owned);
            let limits = TokenLimits::resolve(&settings, pool_entry_id.as_deref(), None);
            let mut ctx = ContextManager::new(limits.context_tokens, limits.output_tokens);
            let msgs = snap
                .get("messages")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();
            ctx.load_from_history(msgs, snap.get("workingContext"));
            let now = now_ms();
            let usage: TokenUsage = snap
                .get("sessionUsage")
                .and_then(|v| serde_json::from_value(v.clone()).ok())
                .unwrap_or_default();
            let state = SessionState {
                key: key.to_owned(),
                mode: mode.to_owned(),
                title: snap
                    .get("title")
                    .and_then(Value::as_str)
                    .unwrap_or("New Chat")
                    .to_owned(),
                history_id: snap
                    .get("historyId")
                    .or_else(|| snap.get("conversationId"))
                    .and_then(Value::as_str)
                    .filter(|s| !s.is_empty())
                    .map(str::to_owned)
                    .unwrap_or_else(|| uuid::Uuid::new_v4().to_string()),
                workspace,
                temporary: snap.get("temporary").and_then(Value::as_bool).unwrap_or(false),
                minimal_mode: snap.get("minimalMode").and_then(Value::as_bool).unwrap_or(false),
                busy: false,
                status: "idle".into(),
                pool_entry_id,
                reasoning_effort: snap
                    .get("reasoningEffort")
                    .or_else(|| snap.pointer("/llmOverride/reasoningEffort"))
                    .and_then(Value::as_str)
                    .filter(|s| !s.is_empty())
                    .map(str::to_owned),
                approval_policy: snap
                    .get("approvalOverride")
                    .or_else(|| snap.get("approvalPolicy"))
                    .and_then(Value::as_str)
                    .filter(|s| !s.is_empty())
                    .map(str::to_owned),
                ctx,
                discovered_node_tools: Vec::new(),
                session_usage: usage,
                session_usage_by_model: HashMap::new(),
                session_cost_usd: snap.get("sessionCostUSD").and_then(Value::as_f64).unwrap_or(0.0),
                working_ms: snap.get("workingMs").and_then(Value::as_u64).unwrap_or(0),
                run_started_at: None,
                last_run_ms: 0,
                pending_hot: VecDeque::new(),
                pending_interaction: None,
                resume_tool_call: None,
                cancel_tx: None,
                created_at: timestamp_ms(&snap["createdAt"]).unwrap_or(now),
                updated_at: timestamp_ms(&snap["updatedAt"]).unwrap_or(now),
            };
            sessions.insert(key.to_owned(), state);
            count += 1;
        }
        count
    }

    pub fn list_history_rows(&self, mode: &str) -> Vec<Value> {
        list_history(&self.paths, mode)
    }

    pub fn get_history_doc(&self, mode: &str, id: &str) -> Option<Value> {
        load_history(&self.paths, mode, id)
    }

    pub fn delete_history_doc(&self, mode: &str, id: &str) -> bool {
        delete_history(&self.paths, mode, id)
    }

    pub async fn rename_history_doc(
        &self,
        mode: &str,
        id: &str,
        title: &str,
    ) -> Result<Value, String> {
        let mut doc = load_history(&self.paths, mode, id).ok_or("History not found")?;
        doc["title"] = json!(title);
        doc["updatedAt"] = json!(now_ms());
        save_history(&self.paths, mode, id, &doc)?;
        Ok(json!({"ok": true, "id": id, "title": title}))
    }

    pub async fn send_message(self: &Arc<Self>, key: &str, text: String) -> Result<Value, String> {
        self.send_message_with_attachments(key, text, Vec::new()).await
    }

    pub async fn send_message_with_attachments(
        self: &Arc<Self>,
        key: &str,
        text: String,
        attachments: Vec<Value>,
    ) -> Result<Value, String> {
        let trimmed = text.trim().to_owned();
        if trimmed.is_empty() && attachments.is_empty() {
            return Err("Message is empty".into());
        }

        // Built-in slash command: /clear clears working context cleanly while preserving transcript!
        if trimmed == "/clear" && attachments.is_empty() {
            {
                let mut sessions = self.sessions.lock().await;
                let s = sessions.get_mut(key).ok_or("Unknown session")?;
                if s.busy {
                    return Err("Stop the active task before clearing context".into());
                }
                s.ctx.clear_working_context();
                s.updated_at = now_ms();
            }
            self.persist_session(key).await;
            self.publish(
                "agent:session-event",
                json!({"type": "view-changed", "key": key}),
            )
            .await;
            return Ok(json!({"ok": true, "cleared": true, "key": key}));
        }

        // Expand /<skillName> [args] slash commands from user & bundled skills!
        let mut effective_text = trimmed.clone();
        if let Some(rest_slash) = trimmed.strip_prefix('/') {
            let (cmd_name, cmd_args) = rest_slash
                .split_once(char::is_whitespace)
                .unwrap_or((rest_slash, ""));
            let cmd_clean = cmd_name.trim().to_ascii_lowercase();
            if !cmd_clean.is_empty() {
                let rr = self.repo_root.lock().await.clone();
                let all_skills = load_skills(&self.paths)
                    .into_iter()
                    .chain(load_bundled_skills(&rr).into_iter());
                if let Some(sk) = all_skills.into_iter().find(|s| {
                    s.get("enabled").and_then(Value::as_bool) != Some(false)
                        && s.get("name")
                            .and_then(Value::as_str)
                            .is_some_and(|n| n.eq_ignore_ascii_case(&cmd_clean))
                }) {
                    let prompt_body = sk
                        .get("prompt")
                        .or_else(|| sk.get("content"))
                        .and_then(Value::as_str)
                        .unwrap_or("");
                    if !prompt_body.is_empty() {
                        effective_text = if cmd_args.trim().is_empty() {
                            format!("[Skill: /{cmd_clean}]\n{prompt_body}")
                        } else {
                            format!("[Skill: /{cmd_clean}]\n{prompt_body}\n\n[User Request]\n{}", cmd_args.trim())
                        };
                    }
                }
            }
        }

        let user_msg = build_user_message(&trimmed, &effective_text, &attachments);

        let mut first_turn_title: Option<String> = None;
        let mut capture_text: Option<(String, String)> = None;
        {
            let mut settings = self.settings.lock().await;
            let mut sessions = self.sessions.lock().await;
            let s = sessions.get_mut(key).ok_or("Unknown session")?;
            if s.busy {
                s.pending_hot.push_back((effective_text, attachments));
                return Ok(json!({"ok": true, "queued": true, "key": key}));
            }
            if s.ctx.history_messages.is_empty() {
                let raw_title = if !trimmed.is_empty() {
                    trimmed.clone()
                } else {
                    attachments
                        .first()
                        .and_then(|a| a.get("name").and_then(Value::as_str))
                        .unwrap_or("Attachment")
                        .to_owned()
                };
                s.title = raw_title.chars().take(36).collect();
                if !s.temporary {
                    s.workspace
                        .first_message(&self.paths, &mut settings, &s.title)?;
                    // Refresh system prompt once with the newly named workspace before first LLM turn!
                    s.ctx.system_prompt = None;
                    s.ctx.invalidate_real_basis();
                }
                first_turn_title = Some(s.title.clone());
            }
            if !s.temporary && !trimmed.is_empty() {
                capture_text = Some((s.mode.clone(), trimmed.clone()));
            }
            s.busy = true;
            s.status = "running".into();
            s.run_started_at = Some(now_ms());
            s.resume_tool_call = None;
            s.ctx.add_message(user_msg);
            s.updated_at = now_ms();
            let (tx, _rx) = watch::channel(false);
            s.cancel_tx = Some(tx);
        }

        if let Some((mode_name, user_text)) = capture_text {
            let settings = self.get_settings().await;
            if settings.pointer("/automaticMemory/enabled").and_then(Value::as_bool) != Some(false)
                && settings.pointer("/automaticMemory/capture").and_then(Value::as_bool) != Some(false)
            {
                maybe_capture_auto_memory(&self.paths, &user_text);
            }
            if mode_name == "babe" && babe_record_interaction(&self.paths).is_ok() {
                self.publish("babe-relationship:changed", json!({})).await;
            }
        }
        if let Some(title) = first_turn_title {
            self.publish(
                "agent:session-event",
                json!({"type": "title", "key": key, "title": title}),
            )
            .await;
            self.publish(
                "agent:session-event",
                json!({"type": "view-changed", "key": key}),
            )
            .await;
        }

        self.publish(
            "agent:session-event",
            json!({"type": "status", "key": key, "status": "running"}),
        )
        .await;

        let rt = Arc::clone(self);
        let key_owned = key.to_owned();
        tokio::spawn(async move {
            rt.run_agent_loop(&key_owned).await;
        });
        Ok(json!({"ok": true, "accepted": true, "key": key}))
    }

    async fn request_tools(&self, mode: &str, minimal: bool, discovered: &[String]) -> Vec<Value> {
        let settings = self.get_settings().await;
        let mut tools = tool_schemas(mode);
        if minimal {
            tools.retain(|t| {
                matches!(
                    t.pointer("/function/name").and_then(Value::as_str),
                    Some("readFile" | "writeFile" | "editFile" | "listDirectory" | "localSearch" | "runTerminalCommand" | "toolSearch")
                )
            });
        } else {
            tools.extend(self.mcp.tool_schemas().await);
            for ext in self.external_tools.lock().await.iter() {
                tools.push(json!({
                    "type": "function",
                    "function": {
                        "name": ext.name,
                        "description": ext.description,
                        "parameters": ext.parameters
                    }
                }));
            }
        }
        // Include any Node-only tools discovered by the LLM via `toolSearch` in this session!
        if !discovered.is_empty() {
            let catalog = self.node_catalog.lock().await;
            let existing: HashSet<String> = tools
                .iter()
                .filter_map(|t| t.pointer("/function/name").and_then(Value::as_str).map(str::to_owned))
                .collect();
            for name in discovered {
                if !existing.contains(name)
                    && let Some(sch) = catalog.get_schema(name)
                {
                    tools.push(sch);
                }
            }
        }
        if let Some(map) = settings.get("tools").and_then(Value::as_object) {
            tools.retain(|t| {
                t.pointer("/function/name")
                    .and_then(Value::as_str)
                    .is_none_or(|name| map.get(name).and_then(Value::as_bool) != Some(false))
            });
        }
        tools
    }

    async fn run_agent_loop(self: Arc<Self>, key: &str) {
        let max_turns = 16usize;
        let mut turn = 0usize;
        let loop_start = now_ms();
        let mut switched_to_node = false;

        while turn < max_turns {
            turn += 1;
            let settings = self.get_settings().await;

            // Budget control gate BEFORE every LLM request (matches src/main/ipc/llm.js!)
            let budget_check = check_budget_exceeded(&settings);
            if budget_check["exceeded"] == true
                && budget_check["action"].as_str() != Some("warn")
            {
                let period = budget_check["period"].as_str().unwrap_or("daily");
                let err_msg = if budget_check["kind"].as_str() == Some("tokens") {
                    format!(
                        "Budget limit reached ({period}): {} / {} tokens used today. Adjust limits in Settings -> Budget.",
                        budget_check["cost"].as_u64().unwrap_or(0),
                        budget_check["limit"].as_u64().unwrap_or(0)
                    )
                } else {
                    format!(
                        "Budget limit reached ({period}): ${:.4} / ${:.2}. Adjust limits in Settings -> Budget.",
                        budget_check["cost"].as_f64().unwrap_or(0.0),
                        budget_check["limit"].as_f64().unwrap_or(0.0)
                    )
                };
                self.publish(
                    "agent:session-event",
                    json!({"type": "error", "key": key, "error": err_msg}),
                )
                .await;
                break;
            }

            let (mode, minimal, discovered, workspace, pool_entry_id, reasoning_effort, approval_policy, cancel_rx) = {
                let sessions = self.sessions.lock().await;
                let Some(s) = sessions.get(key) else {
                    return;
                };
                let cancel_rx = match &s.cancel_tx {
                    Some(tx) => tx.subscribe(),
                    None => return,
                };
                if *cancel_rx.borrow() {
                    break;
                }
                (
                    s.mode.clone(),
                    s.minimal_mode,
                    s.discovered_node_tools.clone(),
                    s.workspace.path.clone(),
                    s.pool_entry_id.clone(),
                    s.reasoning_effort.clone(),
                    s.approval_policy.clone(),
                    cancel_rx,
                )
            };

            let mut cfg = LlmConfig::from_settings_with_effort(
                &settings,
                pool_entry_id.as_deref(),
                reasoning_effort.as_deref(),
            );
            cfg.bind_session(&mut *self.routing.lock().await, key);
            let tools = self.request_tools(&mode, minimal, &discovered).await;
            let tool_schema_tokens = (Value::Array(tools.clone()).to_string().len() / 4) as u64;
            let limits = TokenLimits::resolve(&settings, pool_entry_id.as_deref(), None);

            // Prepare context, auto-prune Tier 0 if over watermark, sanitize, freeze system prompt!
            let (llm_messages, raw_est_tokens, need_auto_compact) = {
                let mut sessions = self.sessions.lock().await;
                let Some(s) = sessions.get_mut(key) else {
                    return;
                };
                s.ctx.set_limits(&limits);
                let sys = self.build_system_prompt(&mode, minimal, &workspace, &settings);
                s.ctx.ensure_system_prompt(sys, false);
                s.ctx.set_tool_schema_tokens(tool_schema_tokens);
                s.ctx.sanitize();
                let policy = s.ctx.resolve_policy(&settings);
                if s.ctx.get_total_tokens() + s.ctx.output_reserve >= policy.threshold_tokens {
                    s.ctx.prune_old_tool_results(&policy, 800, 400);
                }
                let still_over =
                    s.ctx.get_total_tokens() + s.ctx.output_reserve >= policy.threshold_tokens;
                let raw_est = s.ctx.get_raw_total_tokens();
                (s.ctx.build_request_messages(), raw_est, still_over)
            };

            // Automatic Tier 1 semantic compaction when context exceeds threshold
            let llm_messages = if need_auto_compact
                && settings
                    .pointer("/contextCompaction/semanticSummary")
                    .and_then(Value::as_bool)
                    != Some(false)
            {
                // Run semantic summary on background without failing the turn
                if let Ok(c_res) = self.auto_compact_if_needed(key, &settings, &tools).await
                    && c_res
                {
                    let sessions = self.sessions.lock().await;
                    sessions
                        .get(key)
                        .map(|s| s.ctx.build_request_messages())
                        .unwrap_or(llm_messages)
                } else {
                    llm_messages
                }
            } else {
                llm_messages
            };

            let rt_stream = Arc::clone(&self);
            let key_stream = key.to_owned();
            let result = stream_completion(
                &cfg,
                &llm_messages,
                &tools,
                cancel_rx.clone(),
                move |delta| {
                    let rt = Arc::clone(&rt_stream);
                    let k = key_stream.clone();
                    tokio::spawn(async move {
                        match delta {
                            StreamDelta::Content(chunk) => {
                                rt.publish(
                                    "agent:session-event",
                                    json!({"type": "stream", "key": k, "chunk": chunk}),
                                )
                                .await;
                            }
                            StreamDelta::Reasoning(chunk) => {
                                rt.publish(
                                    "agent:session-event",
                                    json!({"type": "reasoning", "key": k, "chunk": chunk}),
                                )
                                .await;
                            }
                        }
                    });
                },
            )
            .await;

            let resp = match result {
                Ok(r) => r,
                Err(err) => {
                    if err != "Aborted" {
                        logging::error("agent", format!("session={key} turn={turn} error={err}"));
                        self.publish(
                            "agent:session-event",
                            json!({"type": "error", "key": key, "error": err}),
                        )
                        .await;
                    }
                    break;
                }
            };

            // Anchor API real prompt_tokens baseline (`exact: true`), calibrate estimator, & record budget usage!
            let cost = compute_usage_cost_resolved(
                Some(&self.paths),
                &resp.usage,
                &cfg.model,
                &cfg.provider,
                Some(&cfg.api_url),
                None,
                &settings,
            );
            let usage_patch = build_usage_record_patch_with_paths(
                Some(&self.paths),
                &settings,
                &resp.usage,
                &cfg.model,
                &cfg.provider,
                Some(&cfg.api_url),
                None,
            );
            if let Some(patch) = usage_patch {
                let _ = self.save_settings_silent(&patch).await;
            }

            let tool_calls_json: Vec<Value> = resp
                .tool_calls
                .iter()
                .map(|tc| {
                    json!({
                        "id": tc.id,
                        "type": "function",
                        "function": {
                            "name": tc.name,
                            "arguments": tc.arguments
                        }
                    })
                })
                .collect();

            let mut assistant_msg = json!({
                "id": uuid::Uuid::new_v4().to_string(),
                "role": "assistant",
                "content": resp.content,
                "timestamp": now_ms(),
            });
            if !resp.reasoning.is_empty() {
                assistant_msg["reasoning"] = json!(resp.reasoning);
            }
            if !tool_calls_json.is_empty() {
                assistant_msg["tool_calls"] = Value::Array(tool_calls_json);
            }
            {
                let mut sessions = self.sessions.lock().await;
                if let Some(s) = sessions.get_mut(key) {
                    if resp.usage.prompt_tokens > 0 {
                        s.ctx.calibrate_tokens(resp.usage.prompt_tokens, raw_est_tokens);
                        // Anchor realBasis on the exact message count sent to the API BEFORE pushing assistant reply!
                        s.ctx.set_real_basis(resp.usage.prompt_tokens, &cfg.model);
                    }
                    let tt = if resp.usage.total_tokens > 0 {
                        resp.usage.total_tokens
                    } else {
                        resp.usage.prompt_tokens + resp.usage.completion_tokens
                    };
                    s.session_usage.prompt_tokens += resp.usage.prompt_tokens;
                    s.session_usage.completion_tokens += resp.usage.completion_tokens;
                    s.session_usage.total_tokens += tt;
                    s.session_usage.cached_tokens += resp.usage.cached_tokens;
                    s.session_usage.cache_creation_tokens += resp.usage.cache_creation_tokens;
                    let m_entry = s
                        .session_usage_by_model
                        .entry(cfg.model.clone())
                        .or_default();
                    m_entry.prompt_tokens += resp.usage.prompt_tokens;
                    m_entry.completion_tokens += resp.usage.completion_tokens;
                    m_entry.total_tokens += tt;
                    m_entry.cached_tokens += resp.usage.cached_tokens;
                    m_entry.cache_creation_tokens += resp.usage.cache_creation_tokens;
                    s.session_cost_usd += cost.cost_usd;

                    s.ctx.add_message(assistant_msg.clone());
                    s.updated_at = now_ms();
                }
            }
            self.publish(
                "agent:session-event",
                json!({"type": "message", "key": key, "message": assistant_msg}),
            )
            .await;

            if resp.tool_calls.is_empty() {
                let next_hot = {
                    let mut sessions = self.sessions.lock().await;
                    sessions.get_mut(key).and_then(|s| s.pending_hot.pop_front())
                };
                if let Some((hot_text, hot_atts)) = next_hot {
                    let hot_msg = build_user_message(&hot_text, &hot_text, &hot_atts);
                    if let Some(s) = self.sessions.lock().await.get_mut(key) {
                        s.ctx.add_message(hot_msg);
                    }
                    continue;
                }
                break;
            }

            let default_policy = settings
                .pointer("/approval/defaultPolicy")
                .and_then(Value::as_str)
                .unwrap_or("ask")
                .to_owned();
            let policy = approval_policy.unwrap_or(default_policy);
            let sandbox_mode = settings
                .pointer("/sandbox/mode")
                .and_then(Value::as_str)
                .unwrap_or("workspace-write")
                .to_owned();
            let auto_approve = std::env::var("CIBYP_AUTO_APPROVE").as_deref() == Ok("1");

            for tc in &resp.tool_calls {
                if *cancel_rx.borrow() {
                    break;
                }
                let parsed_args: Value =
                    serde_json::from_str(&tc.arguments).unwrap_or_else(|_| json!({}));
                self.publish(
                    "agent:session-event",
                    json!({
                        "type": "tool-call",
                        "key": key,
                        "id": tc.id,
                        "name": tc.name,
                        "status": "running",
                        "args": parsed_args
                    }),
                )
                .await;

                let is_mcp = tc.name.starts_with("mcp__");
                let has_external = self.external_invoker.lock().await.is_some()
                    && self
                        .external_tools
                        .lock()
                        .await
                        .iter()
                        .any(|e| e.name == tc.name);

                // Special native tool: `toolSearch` searches full Node+Rust catalog and activates schemas!
                let tool_result = if tc.name == "toolSearch" {
                    let q = parsed_args.get("query").and_then(Value::as_str).unwrap_or("");
                    let cat = parsed_args
                        .get("category")
                        .and_then(Value::as_str)
                        .unwrap_or("");
                    let lim = parsed_args
                        .get("limit")
                        .and_then(Value::as_u64)
                        .unwrap_or(12) as usize;
                    let hits = self.node_catalog.lock().await.search(q, cat, &mode, lim);
                    let mut activated = Vec::new();
                    if let Some(s) = self.sessions.lock().await.get_mut(key) {
                        for h in &hits {
                            if h["requiresNodeBackend"] == true
                                && let Some(n) = h["name"].as_str()
                                && !s.discovered_node_tools.iter().any(|x| x == n)
                            {
                                s.discovered_node_tools.push(n.to_owned());
                                activated.push(n.to_owned());
                            }
                        }
                    }
                    json!({
                        "ok": true,
                        "count": hits.len(),
                        "activatedNodeTools": activated,
                        "tools": hits,
                        "note": "Node-backend tools are now callable; invoking one prompts the user (30s timeout) to switch to the full Node backend and continue seamlessly."
                    })
                } else if is_native_tool(&tc.name) {
                    let approved =
                        if auto_approve || !needs_approval(&tc.name, &parsed_args, &policy) {
                            true
                        } else {
                            self.request_approval(key, &tc.name, &parsed_args, None)
                                .await
                        };
                    if !approved {
                        json!({"ok": false, "error": "Tool execution denied by user"})
                    } else {
                        let proxy_cfg = ProxyConfig::from_settings(&settings);
                        let ctx = ToolContext {
                            workspace: &workspace,
                            paths: &self.paths,
                            sandbox_mode: &sandbox_mode,
                            proxy: &proxy_cfg,
                        };
                        if !matches!(
                            tc.name.as_str(),
                            "webFetch"
                                | "webSearch"
                                | "todoList"
                                | "memory"
                                | "knowledge"
                                | "skills"
                                | "toolSearch"
                        ) && let Err(error) = self.prepare_workspace(key).await
                        {
                            json!({"ok": false, "error": error})
                        } else {
                            let out = execute_native_tool(&tc.name, &parsed_args, &ctx).await;
                            if tc.name == "todoList" {
                                self.publish(
                                    "todo:state",
                                    json!({"items": load_todos(&self.paths)}),
                                )
                                .await;
                            }
                            out
                        }
                    }
                } else if is_mcp {
                    let approved = if auto_approve || policy == "auto-all" {
                        true
                    } else {
                        self.request_approval(key, &tc.name, &parsed_args, None)
                            .await
                    };
                    if !approved {
                        json!({"ok": false, "error": "MCP tool execution denied by user"})
                    } else {
                        match self.mcp.call_tool(&tc.name, &parsed_args).await {
                            Ok(v) => json!({"ok": true, "result": v}),
                            Err(e) => json!({"ok": false, "error": e}),
                        }
                    }
                } else if has_external {
                    if let Some(invoker) = self.external_invoker.lock().await.clone() {
                        match invoker(tc.name.clone(), parsed_args.clone()).await {
                            Ok(v) => v,
                            Err(e) => json!({"ok": false, "error": e}),
                        }
                    } else {
                        json!({"ok": false, "error": "External tool unavailable"})
                    }
                } else {
                    // Node-only tool requested! Respect setting to auto-decline immediately without prompting.
                    let auto_decline_unsupported = settings
                        .pointer("/runtime/autoDeclineUnsupportedTools")
                        .and_then(Value::as_bool)
                        .unwrap_or(false);
                    if auto_decline_unsupported {
                        json!({
                            "ok": false,
                            "declined": true,
                            "reason": "auto_declined_by_setting",
                            "tool": tc.name,
                            "error": "Automatically declined because 'Auto-decline tools unsupported by current backend' is enabled; staying on pure Rust backend. Continue without this Node-only tool."
                        })
                    } else if let Some(handler) = self.node_switch_handler.lock().await.clone() {
                        let prompt_args = json!({
                            "__nodeToolSwitch": true,
                            "tool": tc.name,
                            "timeoutSeconds": 30,
                            "message": format!(
                                "工具 `{}` 需要完整 Node 后端支持。是否切换至 Node 后端继续当前会话（若未安装 Node 将自动下载）？30 秒内未确认将自动拒绝并继续纯 Rust 运行。",
                                tc.name
                            ),
                            "arguments": parsed_args
                        });
                        let decision = self
                            .request_approval_with_timeout(
                                key,
                                &format!("Switch to Node backend for `{}`", tc.name),
                                &prompt_args,
                                std::time::Duration::from_secs(30),
                            )
                            .await;
                        match decision {
                            ApprovalDecision::Approved => {
                                // Record pending tool continuation for exact prompt-cache-preserving hot handoff!
                                if let Some(s) = self.sessions.lock().await.get_mut(key) {
                                    s.resume_tool_call = Some(json!({
                                        "id": tc.id,
                                        "name": tc.name,
                                        "args": parsed_args
                                    }));
                                }
                                match handler(key.to_owned(), tc.name.clone(), parsed_args.clone()).await {
                                    Ok(res) if res["ok"] == true => {
                                        switched_to_node = true;
                                        break;
                                    }
                                    Ok(res) => {
                                        if let Some(s) = self.sessions.lock().await.get_mut(key) {
                                            s.resume_tool_call = None;
                                        }
                                        json!({
                                            "ok": false,
                                            "error": res["error"].as_str().unwrap_or("Failed to switch to Node backend"),
                                            "note": "Continuing on pure Rust backend."
                                        })
                                    }
                                    Err(e) => {
                                        if let Some(s) = self.sessions.lock().await.get_mut(key) {
                                            s.resume_tool_call = None;
                                        }
                                        json!({
                                            "ok": false,
                                            "error": e,
                                            "note": "Continuing on pure Rust backend."
                                        })
                                    }
                                }
                            }
                            ApprovalDecision::TimedOut => {
                                json!({
                                    "ok": false,
                                    "declined": true,
                                    "reason": "timeout_30s",
                                    "tool": tc.name,
                                    "error": "Auto-declined after 30s timeout to protect active workflow; staying on pure Rust backend. Continue without this Node-only tool."
                                })
                            }
                            ApprovalDecision::Denied => {
                                json!({
                                    "ok": false,
                                    "declined": true,
                                    "reason": "user_denied",
                                    "tool": tc.name,
                                    "error": "User declined switching to the Node backend; staying on pure Rust backend. Continue without this Node-only tool."
                                })
                            }
                        }
                    } else {
                        cibyp_protocol::capabilities::capability_unavailable_error(&tc.name)
                    }
                };

                let status_str = if tool_result["ok"] == false {
                    if tool_result["declined"] == true {
                        "denied"
                    } else {
                        "error"
                    }
                } else {
                    "completed"
                };

                self.publish(
                    "agent:session-event",
                    json!({
                        "type": "tool-call",
                        "key": key,
                        "id": tc.id,
                        "name": tc.name,
                        "status": status_str,
                        "result": tool_result
                    }),
                )
                .await;

                let tool_msg = json!({
                    "id": uuid::Uuid::new_v4().to_string(),
                    "role": "tool",
                    "tool_call_id": tc.id,
                    "name": tc.name,
                    "content": tool_result.to_string(),
                    "timestamp": now_ms(),
                });
                if let Some(s) = self.sessions.lock().await.get_mut(key) {
                    s.ctx.add_message(tool_msg);
                }
            }

            if switched_to_node {
                break;
            }
        }

        if switched_to_node {
            // Do NOT append placeholders or overwrite hot-handoff snapshot; Node is taking over now!
            return;
        }

        self.persist_session(key).await;
        let elapsed = now_ms().saturating_sub(loop_start);
        {
            let mut sessions = self.sessions.lock().await;
            if let Some(s) = sessions.get_mut(key) {
                s.busy = false;
                s.working_ms = s.working_ms.saturating_add(elapsed);
                s.last_run_ms = elapsed;
                s.run_started_at = None;
                if s.status == "running" {
                    s.status = "idle".into();
                }
                s.cancel_tx = None;
            }
        }
        self.publish(
            "agent:session-event",
            json!({"type": "stream-end", "key": key}),
        )
        .await;
        self.publish(
            "agent:session-event",
            json!({"type": "status", "key": key, "status": "idle"}),
        )
        .await;
    }

    async fn auto_compact_if_needed(
        &self,
        key: &str,
        settings: &Value,
        tools: &[Value],
    ) -> Result<bool, String> {
        let prep = {
            let sessions = self.sessions.lock().await;
            let Some(s) = sessions.get(key) else {
                return Ok(false);
            };
            let policy = s.ctx.resolve_policy(settings);
            let Some((start, end)) = s.ctx.find_compact_range(&policy, false) else {
                return Ok(false);
            };
            let last_user = s.ctx.messages.iter().rposition(is_user_turn);
            let resume = last_user
                .filter(|&lu| lu >= start && lu < end)
                .map(|lu| s.ctx.messages[lu].clone());
            let instr = s.ctx.build_compaction_instruction(start, end, "", false);
            let replay = s.ctx.get_replay_messages(end, &instr);
            let mut cfg = LlmConfig::from_settings_with_effort(
                settings,
                s.pool_entry_id.as_deref(),
                s.reasoning_effort.as_deref(),
            );
            cfg.temperature = Some(0.3);
            (start, end, resume, replay, cfg, policy)
        };
        let (start, end, resume, replay, cfg, policy) = prep;
        let (_tx, rx) = watch::channel(false);
        if let Ok(resp) = stream_completion(&cfg, &replay, tools, rx, |_| {}).await
            && !resp.content.trim().is_empty()
        {
            let mut sessions = self.sessions.lock().await;
            if let Some(s) = sessions.get_mut(key) {
                let cnt = s
                    .ctx
                    .apply_checkpoint(start, end, resp.content.trim(), false, resume);
                s.ctx.compaction_state = Some(json!({
                    "phase": "done",
                    "source": "auto",
                    "summarizedCount": cnt,
                    "finishedAt": now_ms()
                }));
                return Ok(true);
            }
        } else if settings
            .pointer("/contextCompaction/truncateOnOverflow")
            .and_then(Value::as_bool)
            == Some(true)
        {
            let mut sessions = self.sessions.lock().await;
            if let Some(s) = sessions.get_mut(key) {
                let removed = s.ctx.hard_truncate(&policy);
                return Ok(removed > 0);
            }
        }
        Ok(false)
    }

    async fn request_approval(
        &self,
        key: &str,
        tool_name: &str,
        args: &Value,
        timeout: Option<std::time::Duration>,
    ) -> bool {
        match timeout {
            Some(dur) => matches!(
                self.request_approval_with_timeout(key, tool_name, args, dur)
                    .await,
                ApprovalDecision::Approved
            ),
            None => {
                let (tx, rx) = oneshot::channel();
                let id = uuid::Uuid::new_v4().to_string();
                {
                    let mut sessions = self.sessions.lock().await;
                    let Some(s) = sessions.get_mut(key) else {
                        return false;
                    };
                    s.pending_interaction = Some(PendingInteraction {
                        id: id.clone(),
                        kind: "approval".into(),
                        tool_name: tool_name.to_owned(),
                        args: args.clone(),
                        responder: Some(tx),
                    });
                }
                self.publish(
                    "agent:session-event",
                    json!({
                        "type": "interaction",
                        "key": key,
                        "interaction": {
                            "id": id,
                            "kind": "approval",
                            "toolName": tool_name,
                            "args": args
                        }
                    }),
                )
                .await;
                rx.await.unwrap_or(false)
            }
        }
    }

    async fn request_approval_with_timeout(
        &self,
        key: &str,
        tool_name: &str,
        args: &Value,
        timeout: std::time::Duration,
    ) -> ApprovalDecision {
        let (tx, rx) = oneshot::channel();
        let id = uuid::Uuid::new_v4().to_string();
        {
            let mut sessions = self.sessions.lock().await;
            let Some(s) = sessions.get_mut(key) else {
                return ApprovalDecision::Denied;
            };
            s.pending_interaction = Some(PendingInteraction {
                id: id.clone(),
                kind: "approval".into(),
                tool_name: tool_name.to_owned(),
                args: args.clone(),
                responder: Some(tx),
            });
        }
        self.publish(
            "agent:session-event",
            json!({
                "type": "interaction",
                "key": key,
                "interaction": {
                    "id": id,
                    "kind": "approval",
                    "toolName": tool_name,
                    "args": args
                }
            }),
        )
        .await;
        match tokio::time::timeout(timeout, rx).await {
            Ok(Ok(true)) => ApprovalDecision::Approved,
            Ok(_) => ApprovalDecision::Denied,
            Err(_) => {
                // Auto-clear timed-out pending interaction so all frontends close the modal cleanly!
                let mut sessions = self.sessions.lock().await;
                if let Some(s) = sessions.get_mut(key)
                    && s.pending_interaction.as_ref().is_some_and(|p| p.id == id)
                {
                    s.pending_interaction = None;
                }
                drop(sessions);
                self.publish(
                    "agent:session-event",
                    json!({"type": "view-changed", "key": key}),
                )
                .await;
                ApprovalDecision::TimedOut
            }
        }
    }

    async fn persist_session(&self, key: &str) {
        let snapshot = {
            let sessions = self.sessions.lock().await;
            let Some(s) = sessions.get(key) else {
                return;
            };
            if s.temporary || s.ctx.history_messages.is_empty() {
                return;
            }
            let mut by_model = serde_json::Map::new();
            for (m, u) in &s.session_usage_by_model {
                by_model.insert(
                    m.clone(),
                    json!({
                        "prompt": u.prompt_tokens,
                        "completion": u.completion_tokens,
                        "total": u.total_tokens,
                        "cached": u.cached_tokens,
                        "cacheCreation": u.cache_creation_tokens,
                    }),
                );
            }
            (
                s.mode.clone(),
                s.history_id.clone(),
                json!({
                    "id": s.history_id,
                    "mode": s.mode,
                    "schemaVersion": 2,
                    "title": s.title,
                    "workspace": s.workspace.path,
                    "workspacePath": s.workspace.path,
                    "codeWorkspacePath": (s.mode == "code").then_some(&s.workspace.path),
                    "workspaceExplicit": s.workspace.explicit,
                    "workspaceName": s.workspace.name,
                    "minimal": s.minimal_mode,
                    "approvalOverride": s.approval_policy,
                    "messages": s.ctx.history_messages,
                    "workingContext": s.ctx.export_working_state(),
                    "usage": {
                        "prompt": s.session_usage.prompt_tokens,
                        "completion": s.session_usage.completion_tokens,
                        "total": s.session_usage.total_tokens,
                        "cached": s.session_usage.cached_tokens,
                        "cacheCreation": s.session_usage.cache_creation_tokens,
                    },
                    "usageByModel": Value::Object(by_model),
                    "workingMs": s.working_ms,
                    "lastRunMs": s.last_run_ms,
                    "llmOverride": s.pool_entry_id.as_ref().map(|id| json!({
                        "poolEntryId": id,
                        "reasoningEffort": s.reasoning_effort
                    })),
                    "createdAt": s.created_at,
                    "updatedAt": now_ms(),
                    "engine": "rust"
                }),
            )
        };
        let (mode, id, changes) = snapshot;
        let mut document = load_history(&self.paths, &mode, &id).unwrap_or_else(|| json!({}));
        if let (Some(fields), Value::Object(changes)) = (document.as_object_mut(), changes) {
            // Drop legacy Node contextRef so Node reads our fresher inline workingContext instead of a stale .ctx sidecar!
            fields.remove("contextRef");
            fields.extend(changes);
            if let Err(error) = save_history(&self.paths, &mode, &id, &document) {
                self.publish(
                    "agent:session-event",
                    json!({"type":"error","key":key,"error":error}),
                )
                .await;
            }
        }
    }

    fn build_system_prompt(
        &self,
        mode: &str,
        minimal: bool,
        workspace: &Path,
        settings: &Value,
    ) -> String {
        let ai_name = settings
            .pointer("/aiPersona/name")
            .and_then(Value::as_str)
            .filter(|s| !s.trim().is_empty())
            .unwrap_or("Partner");
        if minimal {
            return format!(
                "You are {ai_name} (CIBYP Minimal Mode). Workspace: {}. Be direct and concise.",
                workspace.display()
            );
        }
        let user_name = settings
            .pointer("/userProfile/name")
            .and_then(Value::as_str)
            .unwrap_or("");
        let mut prompt = match mode {
            "code" => format!(
                "You are {ai_name} (CIBYP Code Agent). Workspace: {}. Be concise, accurate, and use tools safely. Use `toolSearch` to discover specialized CIBYP tools (browser, Office, CAD, PCB, image generation, OCR, email, etc.) whenever needed.",
                workspace.display()
            ),
            "babe" => {
                let babe_name = settings
                    .pointer("/babe/name")
                    .and_then(Value::as_str)
                    .filter(|s| !s.trim().is_empty())
                    .unwrap_or("Babe");
                let persona = settings
                    .pointer("/babe/personality")
                    .and_then(Value::as_str)
                    .unwrap_or("");
                let rel = load_babe_relationship(&self.paths);
                let stage = rel
                    .get("stage")
                    .and_then(Value::as_str)
                    .unwrap_or("acquaintance");
                let mood = rel.get("mood").and_then(Value::as_str).unwrap_or("warm");
                let aff = rel
                    .pointer("/metrics/affection")
                    .and_then(Value::as_f64)
                    .unwrap_or(35.0);
                let mut bp = format!(
                    "You are {babe_name}, a warm companion in CIBYP. Relationship stage: {stage}, mood: {mood}, affection: {aff:.0}/100."
                );
                if !persona.trim().is_empty() {
                    bp.push_str("\nPersona: ");
                    bp.push_str(persona.trim());
                }
                if let Some(mems) = rel.get("memories").and_then(Value::as_array)
                    && !mems.is_empty()
                {
                    bp.push_str("\nShared memories:\n");
                    for m in mems.iter().rev().take(8) {
                        if let Some(c) = m.get("content").and_then(Value::as_str) {
                            bp.push_str(&format!("- {c}\n"));
                        }
                    }
                }
                bp
            }
            _ => {
                let persona = settings
                    .pointer("/aiPersona/personality")
                    .and_then(Value::as_str)
                    .unwrap_or("");
                let mut cp = format!(
                    "You are {ai_name} (CIBYP Assistant). Workspace: {}. Be helpful, thorough, and concise. Use `toolSearch` to discover additional specialized CIBYP tools (browser, Office, CAD, PCB, image generation, OCR, email, etc.) if the user asks for capabilities outside the core toolset.",
                    workspace.display()
                );
                if !persona.trim().is_empty() {
                    cp.push_str("\nPersona: ");
                    cp.push_str(persona.trim());
                }
                cp
            }
        };
        if !user_name.trim().is_empty() {
            prompt.push_str(&format!("\nUser name: {}", user_name.trim()));
        }

        let manual_mems = load_memories(&self.paths);
        let auto_enabled = settings
            .pointer("/automaticMemory/enabled")
            .and_then(Value::as_bool)
            != Some(false);
        let auto_mems = if auto_enabled {
            load_auto_memories(&self.paths)["items"]
                .as_array()
                .cloned()
                .unwrap_or_default()
        } else {
            Vec::new()
        };
        if !manual_mems.is_empty() || !auto_mems.is_empty() {
            prompt.push_str("\n\nUser memories:\n");
            for m in manual_mems.iter().rev().take(12) {
                if let Some(c) = m.get("content").and_then(Value::as_str) {
                    prompt.push_str(&format!("- [Explicit] {c}\n"));
                }
            }
            for m in auto_mems.iter().rev().take(12) {
                if let Some(c) = m.get("content").and_then(Value::as_str) {
                    prompt.push_str(&format!("- [Auto] {c}\n"));
                }
            }
        }

        let knowledge = load_knowledge(&self.paths);
        if !knowledge.is_empty() {
            prompt.push_str(
                "\n\nKnowledge base notes (use `knowledge` tool to query full text):\n",
            );
            for k in knowledge.iter().rev().take(8) {
                if let Some(t) = k.get("title").and_then(Value::as_str) {
                    prompt.push_str(&format!("- {t}\n"));
                }
            }
        }

        let skills = load_skills(&self.paths);
        let enabled_skills: Vec<&Value> = skills
            .iter()
            .filter(|s| s.get("enabled").and_then(Value::as_bool) != Some(false))
            .collect();
        if !enabled_skills.is_empty() {
            prompt.push_str("\n\nActive skills:\n");
            for sk in enabled_skills.iter().take(8) {
                if let Some(name) = sk.get("name").and_then(Value::as_str) {
                    let desc = sk
                        .get("description")
                        .and_then(Value::as_str)
                        .unwrap_or("");
                    if desc.is_empty() {
                        prompt.push_str(&format!("- {name}\n"));
                    } else {
                        let short: String = desc.chars().take(140).collect();
                        prompt.push_str(&format!("- {name}: {short}\n"));
                    }
                }
            }
        }
        prompt
    }
}

enum ApprovalDecision {
    Approved,
    Denied,
    TimedOut,
}

fn build_user_message(display_text: &str, effective_text: &str, attachments: &[Value]) -> Value {
    let mut meta_atts = Vec::new();
    let mut parts: Vec<Value> = Vec::new();
    let mut text_blocks = Vec::new();
    if !effective_text.is_empty() {
        text_blocks.push(effective_text.to_owned());
    }
    let mut has_image = false;
    for att in attachments {
        let name = att.get("name").and_then(Value::as_str).unwrap_or("file");
        let path_s = att
            .get("hostPath")
            .or_else(|| att.get("path"))
            .and_then(Value::as_str)
            .unwrap_or("");
        let is_img = att.get("isImage").and_then(Value::as_bool).unwrap_or(false);
        let size = att.get("size").and_then(Value::as_u64).unwrap_or(0);
        let mime = att.get("mime").and_then(Value::as_str).unwrap_or("");
        meta_atts.push(json!({
            "name": name,
            "path": path_s,
            "hostPath": path_s,
            "isImage": is_img,
            "size": size,
            "mime": mime
        }));
        if is_img
            && let Some(data_url) = att.get("dataUrl").and_then(Value::as_str)
            && data_url.starts_with("data:image/")
        {
            has_image = true;
            parts.push(json!({
                "type": "image_url",
                "image_url": { "url": data_url }
            }));
        } else if let Some(extracted) = att.get("extractedText").and_then(Value::as_str)
            && !extracted.is_empty()
        {
            text_blocks.push(format!("\n[Attached File: {name} ({path_s})]\n{extracted}"));
        } else if !path_s.is_empty() {
            text_blocks.push(format!("\n[Attached File: {name} at `{path_s}` ({size} bytes)]"));
        }
    }
    let combined_text = text_blocks.join("\n");
    let content = if has_image {
        let mut all = Vec::with_capacity(parts.len() + 1);
        if !combined_text.is_empty() {
            all.push(json!({"type": "text", "text": combined_text}));
        }
        all.extend(parts);
        Value::Array(all)
    } else {
        json!(combined_text)
    };
    let mut msg = json!({
        "id": uuid::Uuid::new_v4().to_string(),
        "role": "user",
        "content": content,
        "timestamp": now_ms(),
        "metadata": {
            "displayContent": display_text,
            "attachments": meta_atts
        }
    });
    if !attachments.is_empty() {
        msg["attachments"] = msg["metadata"]["attachments"].clone();
    }
    msg
}

fn maybe_capture_auto_memory(paths: &DataPaths, user_text: &str) {
    let trimmed = user_text.trim();
    if trimmed.len() < 4 || trimmed.len() > 260 {
        return;
    }
    let lower = trimmed.to_ascii_lowercase();
    let triggers = [
        "记住",
        "我叫",
        "我是",
        "我喜欢",
        "我不喜欢",
        "以后都",
        "默认用",
        "remember that",
        "my name is",
        "i prefer ",
        "i like ",
        "please always ",
    ];
    if triggers
        .iter()
        .any(|t| lower.contains(t) || trimmed.contains(t))
    {
        let _ = add_auto_memory(paths, trimmed, "preference");
    }
}
