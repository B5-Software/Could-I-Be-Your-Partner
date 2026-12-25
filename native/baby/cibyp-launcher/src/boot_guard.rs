// SPDX-License-Identifier: GPL-3.0-or-later
//! Boot Guard state machine and deterministic launch/fallback planner.
use cibyp_protocol::discovery::now_ms;
use cibyp_protocol::disk::{atomic_write_json, read_json_or};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::path::{Path, PathBuf};

pub const HEALTHY_UPTIME_MS: u64 = 5_000;
pub const RECOVERY_FAILURE_THRESHOLD: u32 = 2;

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BootGuardState {
    pub schema: u32,
    pub consecutive_failures: u32,
    pub last_attempt_ms: u64,
    pub last_exit_code: Option<i32>,
    pub last_duration_ms: u64,
    pub last_target_frontend: String,
    pub last_target_engine: String,
    pub last_error: String,
    pub safe_mode_active: bool,
}

impl BootGuardState {
    pub fn fresh() -> Self {
        Self {
            schema: 1,
            ..Self::default()
        }
    }

    pub fn path(user_data: &Path) -> PathBuf {
        user_data.join("data").join(".boot-guard.json")
    }

    pub fn load(user_data: &Path) -> Self {
        let p = Self::path(user_data);
        let Ok(raw) = std::fs::read_to_string(&p) else {
            return Self::fresh();
        };
        serde_json::from_str::<Self>(&raw).unwrap_or_else(|_| Self::fresh())
    }

    pub fn save(&self, user_data: &Path) -> Result<(), String> {
        let p = Self::path(user_data);
        let val = serde_json::to_value(self).map_err(|e| e.to_string())?;
        atomic_write_json(&p, &val)
    }

    pub fn record_attempt(&mut self, frontend: &str, engine: &str, safe_mode: bool) {
        self.schema = 1;
        self.last_attempt_ms = now_ms();
        self.last_target_frontend = frontend.to_owned();
        self.last_target_engine = engine.to_owned();
        self.safe_mode_active = safe_mode;
    }

    pub fn record_outcome(&mut self, exit_code: i32, duration_ms: u64, err_tail: String) {
        self.last_exit_code = Some(exit_code);
        self.last_duration_ms = duration_ms;
        if exit_code == 0 || duration_ms >= HEALTHY_UPTIME_MS {
            self.consecutive_failures = 0;
            self.last_error.clear();
        } else {
            self.consecutive_failures = self.consecutive_failures.saturating_add(1);
            self.last_error = if err_tail.trim().is_empty() {
                format!("Process exited early (code={exit_code}, uptime={duration_ms}ms)")
            } else {
                err_tail
            };
        }
    }

    pub fn reset_failures(&mut self) {
        self.consecutive_failures = 0;
        self.last_error.clear();
        self.last_exit_code = None;
    }
}

#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AvailableCapabilities {
    pub has_gui_v3: bool,
    pub has_rust_backend: bool,
    pub has_rust_tui: bool,
    pub has_verified_node: bool,
    pub has_verified_node_deps: bool,
    pub has_verified_electron: bool,
    pub integrity_ok: bool,
    pub integrity_error: String,
    pub sealed: bool,
}

#[derive(Clone, Debug, Default)]
pub struct LaunchRequest {
    pub cli_frontend: Option<String>,
    pub cli_engine: Option<String>,
    pub force_recovery: bool,
    pub shift_held: bool,
    pub safe_mode: bool,
    pub tui_mode: bool,
    pub code_mode: bool,
    pub web_mode: bool,
    pub is_tty: bool,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LaunchPlan {
    pub open_recovery: bool,
    pub recovery_reason: String,
    pub frontend: String, // "v3" | "v2" | "v1" | "tui" | "web" | "web-desktop"
    pub engine: String,   // "rust" | "node"
    pub safe_mode: bool,
    pub fallback_applied: bool,
    pub fallback_reason: String,
}

pub fn read_user_preferences(user_data: &Path) -> (String, String) {
    let settings = read_json_or(&user_data.join("data").join("settings.json"), json!({}));
    let raw_fe = settings
        .pointer("/appearance/frontend")
        .or_else(|| settings.pointer("/ui/frontend"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    let frontend = match raw_fe.as_str() {
        "v1" | "v2" | "v3" | "tui" => raw_fe,
        _ => {
            if cfg!(windows) {
                "v3".to_owned()
            } else {
                "tui".to_owned()
            }
        }
    };
    let raw_eng = settings
        .pointer("/runtime/backendEngine")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    let engine = match raw_eng.as_str() {
        "node" | "nodejs" | "full" => "node".to_owned(),
        "rust" | "rs" | "baby" => "rust".to_owned(),
        _ => "rust".to_owned(),
    };
    (frontend, engine)
}

pub fn decide_launch_plan(
    req: &LaunchRequest,
    guard: &BootGuardState,
    caps: &AvailableCapabilities,
    pref_frontend: &str,
    pref_engine: &str,
) -> LaunchPlan {
    if req.force_recovery {
        return LaunchPlan {
            open_recovery: true,
            recovery_reason: "Requested via --recovery flag".into(),
            frontend: safe_frontend(caps, req.is_tty),
            engine: "rust".into(),
            safe_mode: true,
            fallback_applied: false,
            fallback_reason: String::new(),
        };
    }

    if req.shift_held && !req.safe_mode && !req.tui_mode && !req.code_mode && !req.web_mode {
        return LaunchPlan {
            open_recovery: true,
            recovery_reason: "Shift key held during startup".into(),
            frontend: safe_frontend(caps, req.is_tty),
            engine: "rust".into(),
            safe_mode: true,
            fallback_applied: false,
            fallback_reason: String::new(),
        };
    }

    if req.safe_mode {
        return LaunchPlan {
            open_recovery: false,
            recovery_reason: String::new(),
            frontend: if req.tui_mode || req.code_mode {
                "tui".into()
            } else if req.web_mode {
                "web".into()
            } else {
                safe_frontend(caps, req.is_tty)
            },
            engine: "rust".into(),
            safe_mode: true,
            fallback_applied: false,
            fallback_reason: String::new(),
        };
    }

    if guard.consecutive_failures >= RECOVERY_FAILURE_THRESHOLD
        && !req.tui_mode
        && !req.code_mode
        && !req.web_mode
    {
        return LaunchPlan {
            open_recovery: true,
            recovery_reason: format!(
                "Detected {} consecutive startup crashes (last error: {})",
                guard.consecutive_failures,
                if guard.last_error.is_empty() {
                    "unknown"
                } else {
                    &guard.last_error
                }
            ),
            frontend: safe_frontend(caps, req.is_tty),
            engine: "rust".into(),
            safe_mode: true,
            fallback_applied: true,
            fallback_reason: "Escalated to Recovery after repeated fast crashes".into(),
        };
    }

    let mut desired_fe = if req.tui_mode || req.code_mode {
        "tui".to_owned()
    } else if req.web_mode {
        "web".to_owned()
    } else if let Some(ref cli_fe) = req.cli_frontend {
        cli_fe.to_ascii_lowercase()
    } else {
        pref_frontend.to_ascii_lowercase()
    };

    let mut desired_eng = req
        .cli_engine
        .as_deref()
        .unwrap_or(pref_engine)
        .to_ascii_lowercase();
    if desired_eng != "node" {
        desired_eng = "rust".to_owned();
    }

    let mut reasons: Vec<String> = Vec::new();
    let node_ready = caps.has_verified_node && caps.has_verified_node_deps && caps.integrity_ok;
    let electron_ready =
        caps.has_verified_electron && caps.has_verified_node_deps && caps.integrity_ok;

    // 1. Engine fallback: Node -> Rust when integrity fails, Node/deps missing, or after a crash.
    if desired_eng == "node" {
        if !caps.integrity_ok && caps.has_rust_backend {
            desired_eng = "rust".into();
            reasons.push(format!(
                "Node integrity check failed ({}); falling back to Rust backend",
                caps.integrity_error
            ));
        } else if !node_ready && caps.has_rust_backend {
            desired_eng = "rust".into();
            reasons.push("Node runtime or verified dependencies not installed; using Rust backend".into());
        } else if guard.consecutive_failures >= 1
            && guard.last_target_engine == "node"
            && caps.has_rust_backend
        {
            desired_eng = "rust".into();
            reasons.push("Previous Node startup crashed; falling back to Rust backend".into());
        }
    }

    // 2. Frontend fallback: Electron V1/V2 -> V3 (Windows) or WebUI/TUI (macOS/Linux) when unavailable/crashed.
    if matches!(desired_fe.as_str(), "v1" | "v2") {
        let prev_electron_crash = guard.consecutive_failures >= 1
            && matches!(guard.last_target_frontend.as_str(), "v1" | "v2");
        if !electron_ready || prev_electron_crash {
            let next = safe_frontend(caps, req.is_tty);
            reasons.push(if prev_electron_crash {
                format!("Previous Electron ({desired_fe}) startup crashed; falling back to {next}")
            } else {
                format!("Electron runtime not installed or unverified; falling back to {next}")
            });
            desired_fe = next;
        }
    } else if desired_fe == "v3" && !caps.has_gui_v3 {
        let next = if electron_ready {
            "v2".to_owned()
        } else {
            safe_frontend(caps, req.is_tty)
        };
        reasons.push(format!("Native GUI V3 binary not present; using {next}"));
        desired_fe = next;
    } else if desired_fe == "tui" && !req.tui_mode && !req.code_mode && !req.is_tty && caps.has_rust_backend {
        // Double-clicked from Finder / Applications / Linux .desktop without an attached terminal:
        // launch the pure-Rust desktop WebUI and open it in the system browser instead of silently exiting.
        desired_fe = "web-desktop".to_owned();
        reasons.push("No interactive terminal attached; launching pure-Rust desktop WebUI".into());
    }

    // 3. If sealed source tree integrity failed and user explicitly asked for Node+Electron with no Rust fallback, open Recovery.
    if !caps.integrity_ok && !caps.has_rust_backend {
        return LaunchPlan {
            open_recovery: true,
            recovery_reason: format!("Integrity check failed: {}", caps.integrity_error),
            frontend: desired_fe,
            engine: desired_eng,
            safe_mode: true,
            fallback_applied: true,
            fallback_reason: reasons.join("; "),
        };
    }

    LaunchPlan {
        open_recovery: false,
        recovery_reason: String::new(),
        frontend: desired_fe,
        engine: desired_eng,
        safe_mode: false,
        fallback_applied: !reasons.is_empty(),
        fallback_reason: reasons.join("; "),
    }
}

fn safe_frontend(caps: &AvailableCapabilities, is_tty: bool) -> String {
    if caps.has_gui_v3 {
        "v3".to_owned()
    } else if !is_tty && caps.has_rust_backend {
        "web-desktop".to_owned()
    } else {
        "tui".to_owned()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn full_rust_caps() -> AvailableCapabilities {
        AvailableCapabilities {
            has_gui_v3: true,
            has_rust_backend: true,
            has_rust_tui: true,
            has_verified_node: false,
            has_verified_node_deps: false,
            has_verified_electron: false,
            integrity_ok: true,
            integrity_error: String::new(),
            sealed: true,
        }
    }

    #[test]
    fn missing_node_and_electron_gracefully_fall_back_to_rust_v3() {
        let req = LaunchRequest::default();
        let guard = BootGuardState::fresh();
        let plan = decide_launch_plan(&req, &guard, &full_rust_caps(), "v2", "node");
        assert!(!plan.open_recovery);
        assert_eq!(plan.frontend, "v3");
        assert_eq!(plan.engine, "rust");
        assert!(plan.fallback_applied);
    }

    #[test]
    fn repeated_fast_crashes_escalate_to_recovery() {
        let req = LaunchRequest::default();
        let mut guard = BootGuardState::fresh();
        guard.record_attempt("v2", "node", false);
        guard.record_outcome(1, 300, "MODULE_NOT_FOUND".into());
        assert_eq!(guard.consecutive_failures, 1);

        // First crash triggers automatic fallback rather than Recovery.
        let mut caps = full_rust_caps();
        caps.has_verified_node = true;
        caps.has_verified_node_deps = true;
        caps.has_verified_electron = true;
        let first = decide_launch_plan(&req, &guard, &caps, "v2", "node");
        assert!(!first.open_recovery);
        assert_eq!(first.engine, "rust");
        assert_eq!(first.frontend, "v3");

        // Second consecutive fast crash opens Recovery.
        guard.record_outcome(1, 400, "crash again".into());
        assert_eq!(guard.consecutive_failures, 2);
        let second = decide_launch_plan(&req, &guard, &caps, "v3", "rust");
        assert!(second.open_recovery);
        assert!(second.recovery_reason.contains("2 consecutive startup crashes"));
    }

    #[test]
    fn healthy_uptime_resets_failure_counter() {
        let mut guard = BootGuardState::fresh();
        guard.record_outcome(1, 200, "boom".into());
        assert_eq!(guard.consecutive_failures, 1);
        guard.record_outcome(1, HEALTHY_UPTIME_MS + 100, String::new());
        assert_eq!(guard.consecutive_failures, 0);
        assert!(guard.last_error.is_empty());
    }

    #[test]
    fn shift_key_or_recovery_flag_opens_recovery_immediately() {
        let guard = BootGuardState::fresh();
        let shift_req = LaunchRequest {
            shift_held: true,
            ..LaunchRequest::default()
        };
        assert!(decide_launch_plan(&shift_req, &guard, &full_rust_caps(), "v3", "rust").open_recovery);
        let flag_req = LaunchRequest {
            force_recovery: true,
            ..LaunchRequest::default()
        };
        assert!(decide_launch_plan(&flag_req, &guard, &full_rust_caps(), "v3", "rust").open_recovery);
    }

    #[test]
    fn mac_or_linux_without_gui_v3_uses_tui_in_tty_and_web_desktop_from_gui() {
        let mut caps = full_rust_caps();
        caps.has_gui_v3 = false;
        let tty_req = LaunchRequest {
            is_tty: true,
            ..LaunchRequest::default()
        };
        let tty_plan = decide_launch_plan(&tty_req, &BootGuardState::fresh(), &caps, "v2", "node");
        assert!(!tty_plan.open_recovery);
        assert_eq!(tty_plan.frontend, "tui");
        assert_eq!(tty_plan.engine, "rust");

        let gui_req = LaunchRequest {
            is_tty: false,
            ..LaunchRequest::default()
        };
        let gui_plan = decide_launch_plan(&gui_req, &BootGuardState::fresh(), &caps, "v2", "node");
        assert!(!gui_plan.open_recovery);
        assert_eq!(gui_plan.frontend, "web-desktop");
        assert_eq!(gui_plan.engine, "rust");
    }
}
