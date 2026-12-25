// SPDX-License-Identifier: GPL-3.0-or-later
//! Multi-session AgentRuntime (Chat / Code / Babe) with tool loop, approvals,
//! hot-append steering, context compaction, history persistence, and external hardware tools.
use crate::llm::{
    LlmConfig, StreamDelta, model_entries, project_active_model, reasoning_variants_for_model,
    stream_completion,
};
use crate::mcp::McpManager;
use crate::proxy::ProxyConfig;
use crate::tools::{
    ToolContext, execute_native_tool, is_native_tool, needs_approval, tool_schemas,
};
use crate::workspaces::{self, Workspace};
use cibyp_protocol::discovery::now_ms;
use cibyp_protocol::disk::{
    DataPaths, add_auto_memory, babe_record_interaction, delete_history, list_history,
    load_auto_memories, load_babe_relationship, load_history, load_knowledge, load_memories,
    load_settings, load_skills, load_todos, save_history, save_settings_patch, timestamp_ms,
};
use cibyp_protocol::logging;
use serde_json::{Value, json};
use std::collections::{HashMap, VecDeque};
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
    pub busy: bool,
    pub status: String,
    pub pool_entry_id: Option<String>,
    pub reasoning_effort: Option<String>,
    pub approval_policy: Option<String>,
    pub messages: Vec<Value>,
    pub pending_hot: VecDeque<String>,
    pub pending_interaction: Option<PendingInteraction>,
    pub cancel_tx: Option<watch::Sender<bool>>,
    pub created_at: u64,
    pub updated_at: u64,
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

    fn view_json(&self, cfg: &LlmConfig, settings: &Value) -> Value {
        let pending = self.pending_interaction.as_ref().map(|p| {
            json!({
                "id": p.id,
                "kind": p.kind,
                "toolName": p.tool_name,
                "args": p.args,
            })
        });
        // Keep the flat Rust view for existing clients and expose the shared session contract.
        let mut view = self.summary_json(cfg);
        view["session"] = view.clone();
        view["messages"] = json!(self.messages);
        view["pendingInteraction"] = json!(pending);
        view["pendingHotMessages"] = json!(self.pending_hot);
        view["approvalDefault"] = json!(
            settings
                .pointer("/approval/defaultPolicy")
                .and_then(Value::as_str)
                .unwrap_or("ask")
        );
        view["approvalOverride"] = json!(self.approval_policy);
        view
    }
}

pub struct AgentRuntime {
    pub paths: DataPaths,
    pub settings: Mutex<Value>,
    pub sessions: Mutex<HashMap<String, SessionState>>,
    pub mcp: Arc<McpManager>,
    routing: Mutex<crate::opencode::Sessions>,
    external_tools: Mutex<Vec<ExternalToolSpec>>,
    external_invoker: Mutex<Option<ExternalToolInvoker>>,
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
        Ok(Arc::new(Self {
            routing: Mutex::new(crate::opencode::Sessions::load(
                paths.data_dir.join("opencode-sessions.json"),
            )),
            paths,
            settings: Mutex::new(settings),
            sessions: Mutex::new(HashMap::new()),
            mcp: Arc::new(McpManager::new()),
            external_tools: Mutex::new(Vec::new()),
            external_invoker: Mutex::new(None),
            seq: Mutex::new(0),
            replay: Mutex::new(VecDeque::with_capacity(256)),
            tx,
        }))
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
        let mut settings = self.settings.lock().await;
        let mut updated = save_settings_patch(&self.paths, patch)?;
        project_active_model(&mut updated);
        *settings = updated.clone();
        drop(settings);
        logging::reconfigure(&updated);
        logging::info("settings", "settings updated");
        self.publish("settings:changed", json!({})).await;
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
            busy: false,
            status: "idle".into(),
            pool_entry_id: None,
            reasoning_effort: None,
            approval_policy: None,
            messages: Vec::new(),
            pending_hot: VecDeque::new(),
            pending_interaction: None,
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
        let (mut view, cfg, workspace, settings_snap) = {
            let settings = self.settings.lock().await;
            let sessions = self.sessions.lock().await;
            let s = sessions.get(key)?;
            let cfg = LlmConfig::from_settings_with_effort(
                &settings,
                s.pool_entry_id.as_deref(),
                s.reasoning_effort.as_deref(),
            );
            (
                s.view_json(&cfg, &settings),
                cfg,
                s.workspace.path.clone(),
                settings.clone(),
            )
        };
        // Estimate the same request window as run_agent_loop, including an empty draft.
        let mode = view["mode"].as_str()?;
        let estimate = |text: &str| text.len().div_ceil(4);
        let system = estimate(&self.build_system_prompt(mode, &workspace, &settings_snap));
        let tools = estimate(&Value::Array(self.request_tools(mode).await).to_string());
        let (mut chat, mut tool) = (0, 0);
        for message in compact_messages(view["messages"].as_array()?, 40) {
            let tokens = estimate(&message.to_string());
            if message["role"] == "tool" {
                tool += tokens;
            } else {
                chat += tokens;
            }
        }
        view["stats"] = json!({
            "context": {
                "max": cfg.context_length, "used": system + tools + chat + tool,
                "reserve": u64::from(cfg.max_tokens).min(cfg.context_length), "exact": false,
                "detail": {"system": system, "tools": tools, "chat": chat, "tool": tool}
            }
        });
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
        let entries: Vec<_> = model_entries(llm).map(|e| json!({
            "id": e["id"], "model": e["model"],
            "label": e["label"].as_str().filter(|l| !l.is_empty()).or_else(|| e["model"].as_str()),
            "provider": e["provider"].as_str().unwrap_or("openai-compat"),
            "default": e["id"] == llm["activeEntryId"]
        })).collect();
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

    pub async fn set_session_approval(&self, key: &str, policy: Option<&str>) -> Result<Value, String> {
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
            s.messages.clear();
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
        let removed = {
            let mut sessions = self.sessions.lock().await;
            let s = sessions.get_mut(key).ok_or("Unknown session")?;
            if s.busy {
                return Ok(json!({"ok": false, "error": "Session is busy"}));
            }
            if s.messages.len() <= 12 {
                return Ok(json!({"ok": true, "message": "Context is already compact"}));
            }
            let keep_from = s.messages.len().saturating_sub(12);
            let dropped = &s.messages[..keep_from];
            let summary_lines: Vec<String> = dropped
                .iter()
                .filter(|m| matches!(m["role"].as_str(), Some("user" | "assistant")))
                .filter_map(|m| {
                    let role = m["role"].as_str()?;
                    let txt = m["content"].as_str().unwrap_or("").trim();
                    if txt.is_empty() {
                        return None;
                    }
                    let short: String = txt.chars().take(160).collect();
                    Some(format!("- {role}: {short}"))
                })
                .take(16)
                .collect();
            let tail = s.messages.split_off(keep_from);
            s.messages.clear();
            if !summary_lines.is_empty() {
                s.messages.push(json!({
                    "id": uuid::Uuid::new_v4().to_string(),
                    "role": "system",
                    "content": format!("[Compacted earlier context]\n{}", summary_lines.join("\n")),
                    "timestamp": now_ms(),
                }));
            }
            s.messages.extend(tail);
            s.updated_at = now_ms();
            keep_from
        };
        self.persist_session(key).await;
        self.publish(
            "agent:session-event",
            json!({"type": "view-changed", "key": key}),
        )
        .await;
        Ok(json!({"ok": true, "compacted": removed, "message": format!("Compacted {removed} earlier messages")}))
    }

    pub async fn get_message_edit_plan(
        &self,
        key: &str,
        ids: &[String],
        _scope: &str,
    ) -> Result<Value, String> {
        let sessions = self.sessions.lock().await;
        let s = sessions.get(key).ok_or("Unknown session")?;
        let id_set: std::collections::HashSet<&str> = ids.iter().map(String::as_str).collect();
        let selected = s
            .messages
            .iter()
            .filter(|m| m.get("id").and_then(Value::as_str).is_some_and(|i| id_set.contains(i)))
            .count();
        let first_idx = s
            .messages
            .iter()
            .position(|m| m.get("id").and_then(Value::as_str).is_some_and(|i| id_set.contains(i)))
            .unwrap_or(s.messages.len());
        Ok(json!({
            "selectedCount": selected,
            "affectedCount": selected,
            "rawContextCount": s.messages.len(),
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
        let id_set: std::collections::HashSet<&str> = ids.iter().map(String::as_str).collect();
        {
            let mut sessions = self.sessions.lock().await;
            let s = sessions.get_mut(key).ok_or("Unknown session")?;
            if s.busy {
                return Ok(json!({"ok": false, "error": "Stop the active task before editing messages"}));
            }
            if scope == "context" {
                for m in &mut s.messages {
                    if m.get("id").and_then(Value::as_str).is_some_and(|i| id_set.contains(i)) {
                        let cur = m.get("contextExcluded").and_then(Value::as_bool).unwrap_or(false);
                        m["contextExcluded"] = json!(!cur);
                    }
                }
            } else {
                s.messages.retain(|m| {
                    !m.get("id").and_then(Value::as_str).is_some_and(|i| id_set.contains(i))
                });
            }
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
            let mut sessions = self.sessions.lock().await;
            let session = sessions.get_mut(key).ok_or("Unknown session")?;
            if session.busy {
                return Err("Wait for the current task before switching models".into());
            }
            session.pool_entry_id = Some(id.to_owned());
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
        let now = now_ms();
        let state = SessionState {
            key: key.clone(),
            mode: mode.to_owned(),
            title,
            history_id: id.to_owned(),
            workspace,
            temporary: false,
            busy: false,
            status: "idle".into(),
            pool_entry_id: doc
                .pointer("/llmOverride/poolEntryId")
                .and_then(Value::as_str)
                .map(str::to_owned),
            reasoning_effort: doc
                .pointer("/llmOverride/reasoningEffort")
                .and_then(Value::as_str)
                .map(str::to_owned),
            approval_policy: None,
            messages: msgs,
            pending_hot: VecDeque::new(),
            pending_interaction: None,
            cancel_tx: None,
            created_at: timestamp_ms(&doc["createdAt"]).unwrap_or(now),
            updated_at: timestamp_ms(&doc["updatedAt"]).unwrap_or(now),
        };
        let cfg = LlmConfig::from_settings(&settings, state.pool_entry_id.as_deref());
        let summary = state.summary_json(&cfg);
        sessions.insert(key, state);
        Ok(summary)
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
        let trimmed = text.trim().to_owned();
        if trimmed.is_empty() {
            return Err("Message is empty".into());
        }
        let mut first_turn_title: Option<String> = None;
        let mut capture_text: Option<(String, String)> = None;
        {
            let mut settings = self.settings.lock().await;
            let mut sessions = self.sessions.lock().await;
            let s = sessions.get_mut(key).ok_or("Unknown session")?;
            if s.busy {
                // Hot-append steering while a run is active.
                s.pending_hot.push_back(trimmed);
                return Ok(json!({"ok": true, "queued": true, "key": key}));
            }
            if s.messages.is_empty() {
                s.title = trimmed.chars().take(36).collect();
                if !s.temporary {
                    s.workspace
                        .first_message(&self.paths, &mut settings, &s.title)?;
                }
                first_turn_title = Some(s.title.clone());
            }
            if !s.temporary {
                capture_text = Some((s.mode.clone(), trimmed.clone()));
            }
            s.busy = true;
            s.status = "running".into();
            let msg = json!({
                "id": uuid::Uuid::new_v4().to_string(),
                "role": "user",
                "content": trimmed,
                "timestamp": now_ms(),
            });
            s.messages.push(msg.clone());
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

    async fn request_tools(&self, mode: &str) -> Vec<Value> {
        let settings = self.get_settings().await;
        let mut tools = tool_schemas(mode);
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
        let max_turns = 12usize;
        let mut turn = 0usize;

        while turn < max_turns {
            turn += 1;
            let settings = self.get_settings().await;
            let (mode, workspace, pool_entry_id, reasoning_effort, approval_policy, cancel_rx, llm_messages) = {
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
                let sys = self.build_system_prompt(&s.mode, &s.workspace.path, &settings);
                let compacted = compact_messages(&s.messages, 40);
                let mut msgs = vec![json!({"role": "system", "content": sys})];
                msgs.extend(compacted);
                (
                    s.mode.clone(),
                    s.workspace.path.clone(),
                    s.pool_entry_id.clone(),
                    s.reasoning_effort.clone(),
                    s.approval_policy.clone(),
                    cancel_rx,
                    msgs,
                )
            };

            let mut cfg = LlmConfig::from_settings_with_effort(
                &settings,
                pool_entry_id.as_deref(),
                reasoning_effort.as_deref(),
            );
            cfg.bind_session(&mut *self.routing.lock().await, key);
            let tools = self.request_tools(&mode).await;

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

            // Append assistant turn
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
                    s.messages.push(assistant_msg.clone());
                    s.updated_at = now_ms();
                }
            }
            self.publish(
                "agent:session-event",
                json!({"type": "message", "key": key, "message": assistant_msg}),
            )
            .await;

            if resp.tool_calls.is_empty() {
                // Check hot-append queue before finishing.
                let next_hot = {
                    let mut sessions = self.sessions.lock().await;
                    sessions
                        .get_mut(key)
                        .and_then(|s| s.pending_hot.pop_front())
                };
                if let Some(hot_text) = next_hot {
                    let hot_msg = json!({
                        "id": uuid::Uuid::new_v4().to_string(),
                        "role": "user",
                        "content": hot_text,
                        "timestamp": now_ms(),
                    });
                    if let Some(s) = self.sessions.lock().await.get_mut(key) {
                        s.messages.push(hot_msg);
                    }
                    continue;
                }
                break;
            }

            // Execute requested tool calls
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

                let approved = if auto_approve || !needs_approval(&tc.name, &parsed_args, &policy) {
                    true
                } else {
                    self.request_approval(key, &tc.name, &parsed_args).await
                };

                let tool_result = if !approved {
                    json!({"ok": false, "error": "Tool execution denied by user"})
                } else if is_native_tool(&tc.name) {
                    let proxy_cfg = ProxyConfig::from_settings(&settings);
                    let ctx = ToolContext {
                        workspace: &workspace,
                        paths: &self.paths,
                        sandbox_mode: &sandbox_mode,
                        proxy: &proxy_cfg,
                    };
                    if !matches!(
                        tc.name.as_str(),
                        "webFetch" | "webSearch" | "todoList" | "memory" | "knowledge" | "skills"
                    ) && let Err(error) = self.prepare_workspace(key).await
                    {
                        json!({"ok":false,"error":error})
                    } else {
                        let out = execute_native_tool(&tc.name, &parsed_args, &ctx).await;
                        if tc.name == "todoList" {
                            self.publish("todo:state", json!({"items": load_todos(&self.paths)}))
                                .await;
                        }
                        out
                    }
                } else if tc.name.starts_with("mcp__") {
                    match self.mcp.call_tool(&tc.name, &parsed_args).await {
                        Ok(v) => json!({"ok": true, "result": v}),
                        Err(e) => json!({"ok": false, "error": e}),
                    }
                } else if let Some(invoker) = self.external_invoker.lock().await.clone() {
                    match invoker(tc.name.clone(), parsed_args.clone()).await {
                        Ok(v) => v,
                        Err(e) => json!({"ok": false, "error": e}),
                    }
                } else {
                    cibyp_protocol::capabilities::capability_unavailable_error(&tc.name)
                };

                self.publish(
                    "agent:session-event",
                    json!({
                        "type": "tool-call",
                        "key": key,
                        "id": tc.id,
                        "name": tc.name,
                        "status": "completed",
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
                    s.messages.push(tool_msg);
                }
            }
        }

        // Persist history & finish turn
        self.persist_session(key).await;
        {
            let mut sessions = self.sessions.lock().await;
            if let Some(s) = sessions.get_mut(key) {
                s.busy = false;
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

    async fn request_approval(&self, key: &str, tool_name: &str, args: &Value) -> bool {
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

    async fn persist_session(&self, key: &str) {
        let snapshot = {
            let sessions = self.sessions.lock().await;
            let Some(s) = sessions.get(key) else {
                return;
            };
            if s.temporary || s.messages.is_empty() {
                return;
            }
            (
                s.mode.clone(),
                s.history_id.clone(),
                json!({
                    "id": s.history_id,
                    "mode": s.mode,
                    "title": s.title,
                    "workspace": s.workspace.path,
                    "workspacePath": s.workspace.path,
                    "codeWorkspacePath": (s.mode == "code").then_some(&s.workspace.path),
                    "workspaceExplicit": s.workspace.explicit,
                    "workspaceName": s.workspace.name,
                    "messages": s.messages,
                    "llmOverride": s.pool_entry_id.as_ref().map(|id| json!({"poolEntryId": id})),
                    "createdAt": s.created_at,
                    "updatedAt": now_ms(),
                    "engine": "rust"
                }),
            )
        };
        // Retain Node history metadata when continuing an existing conversation.
        let (mode, id, changes) = snapshot;
        let mut document = load_history(&self.paths, &mode, &id).unwrap_or_else(|| json!({}));
        if let (Some(fields), Value::Object(changes)) = (document.as_object_mut(), changes) {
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

    fn build_system_prompt(&self, mode: &str, workspace: &Path, settings: &Value) -> String {
        let ai_name = settings
            .pointer("/aiPersona/name")
            .and_then(Value::as_str)
            .filter(|s| !s.trim().is_empty())
            .unwrap_or("Partner");
        let user_name = settings
            .pointer("/userProfile/name")
            .and_then(Value::as_str)
            .unwrap_or("");
        let mut prompt = match mode {
            "code" => format!(
                "You are {ai_name} (CIBYP Code Agent, Rust backend). Workspace: {}. Be concise, accurate, and use tools safely.",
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
                let stage = rel.get("stage").and_then(Value::as_str).unwrap_or("acquaintance");
                let mood = rel.get("mood").and_then(Value::as_str).unwrap_or("warm");
                let aff = rel.pointer("/metrics/affection").and_then(Value::as_f64).unwrap_or(35.0);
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
                    "You are {ai_name} (CIBYP Assistant, Rust backend). Workspace: {}. Be helpful, thorough, and concise.",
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

        // Inject explicit memories + automatic memories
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

        // Inject knowledge base titles
        let knowledge = load_knowledge(&self.paths);
        if !knowledge.is_empty() {
            prompt.push_str("\n\nKnowledge base notes (use `knowledge` tool to query full text):\n");
            for k in knowledge.iter().rev().take(8) {
                if let Some(t) = k.get("title").and_then(Value::as_str) {
                    prompt.push_str(&format!("- {t}\n"));
                }
            }
        }

        // Inject enabled local skills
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
    if triggers.iter().any(|t| lower.contains(t) || trimmed.contains(t)) {
        let _ = add_auto_memory(paths, trimmed, "preference");
    }
}

fn compact_messages(messages: &[Value], max_keep: usize) -> Vec<Value> {
    let filtered: Vec<&Value> = messages
        .iter()
        .filter(|m| m.get("contextExcluded").and_then(Value::as_bool) != Some(true))
        .collect();
    let start = filtered.len().saturating_sub(max_keep);
    filtered[start..]
        .iter()
        .map(|m| {
            let role = m.get("role").and_then(Value::as_str).unwrap_or("user");
            let mut obj = json!({
                "role": role,
                "content": m.get("content").cloned().unwrap_or_else(|| json!(""))
            });
            if let Some(tcs) = m.get("tool_calls") {
                obj["tool_calls"] = tcs.clone();
            }
            if let Some(tcid) = m.get("tool_call_id") {
                obj["tool_call_id"] = tcid.clone();
            }
            if let Some(name) = m.get("name") {
                obj["name"] = name.clone();
            }
            obj
        })
        .collect()
}
