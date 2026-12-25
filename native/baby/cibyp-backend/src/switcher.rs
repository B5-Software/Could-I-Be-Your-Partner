// SPDX-License-Identifier: GPL-3.0-or-later
//! Seamless Node <-> Rust engine switcher for Desktop Owner and CIBYP-Mini.
use crate::runtime_resources::{
    ensure_node_deps_hydrated, install_runtime_component, resolve_verified_component_binary,
};
use cibyp_baby_core::agent::AgentRuntime;
use cibyp_baby_core::proxy::ProxyConfig;
use cibyp_protocol::capabilities::{features_json, normalize_engine};
use cibyp_protocol::discovery::{SwitchSessionToken, SwitchWebInfo, write_switch_session_with_hot};
use cibyp_protocol::disk::{atomic_write_json, read_json_or};
use cibyp_protocol::integrity::{
    apply_verified_node_deps_env, is_sealed_build, resolve_verified_node_deps,
    sanitize_command_env, verify_runtime_binary, verify_source_tree,
};
use serde_json::{Value, json};
use std::fs::OpenOptions;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::Arc;

#[derive(Clone, Debug)]
pub struct SwitchContext {
    pub is_mini: bool,
    pub user_data: PathBuf,
    pub repo_root: PathBuf,
    pub web_running: bool,
    pub web_host: String,
    pub web_port: u16,
}

fn find_verified_node_executable(user_data: &Path, repo_root: &Path) -> Result<PathBuf, String> {
    let sealed = is_sealed_build();
    // 1. Prefer verified on-demand Node runtime resource installed in <userData>/components/node/<ver>/
    if let Ok(Some(verified)) = resolve_verified_component_binary(user_data, repo_root, "node") {
        return Ok(verified);
    }
    // 2. Allow CIBYP_NODE_BIN override ONLY in unsealed dev builds (never in sealed release installs!)
    if !sealed
        && let Ok(env_node) = std::env::var("CIBYP_NODE_BIN")
        && !env_node.is_empty()
    {
        return Ok(PathBuf::from(env_node));
    }
    // 3. Check bundled adjacent node executable (only if offline bundle was explicitly built)
    if let Ok(exe) = std::env::current_exe()
        && let Some(dir) = exe.parent()
    {
        for rel in ["node.exe", "../node/node.exe", "node", "../node/node"] {
            let p = dir.join(rel);
            if p.is_file() {
                let marker = p.parent().map(|d| d.join("runtime.json"));
                let expected_sha = marker
                    .and_then(|m| std::fs::read_to_string(m).ok())
                    .and_then(|s| serde_json::from_str::<Value>(&s).ok())
                    .and_then(|v| v.get("binarySha256").and_then(Value::as_str).map(str::to_owned))
                    .unwrap_or_default();
                if sealed && expected_sha.len() != 64 {
                    continue;
                }
                let base = p.parent().unwrap_or(dir);
                return verify_runtime_binary(&p, &expected_sha, base);
            }
        }
    }
    if sealed {
        return Err(
            "NODE_RUNTIME_NOT_INSTALLED: Node.js runtime resource is not installed yet. Download it from Settings -> Runtime Components first."
                .into(),
        );
    }
    #[cfg(windows)]
    {
        let arch = if cfg!(target_arch = "aarch64") {
            "arm64"
        } else {
            "x64"
        };
        let local = repo_root
            .join("assets")
            .join("node")
            .join(format!("win-{arch}"))
            .join("node.exe");
        if local.is_file() {
            return Ok(local);
        }
        Ok(PathBuf::from("node.exe"))
    }
    #[cfg(not(windows))]
    {
        let _ = repo_root;
        Ok(PathBuf::from("node"))
    }
}

pub async fn perform_rust_to_node_switch(
    ctx: &SwitchContext,
    runtime: &Arc<AgentRuntime>,
    target_raw: &str,
    force: bool,
    web_sessions: Vec<SwitchSessionToken>,
    trigger_shutdown: Arc<dyn Fn(i32) + Send + Sync>,
) -> Value {
    let Some(target) = normalize_engine(target_raw) else {
        return json!({"ok": false, "code": "INVALID_ENGINE", "error": format!("Unsupported engine: {target_raw}")});
    };
    if target == "rust" {
        return json!({
            "ok": true,
            "switched": false,
            "engine": "rust",
            "features": features_json("rust")
        });
    }

    let s_lang = runtime.get_settings().await;
    let zh = s_lang["language"].as_str().unwrap_or("zh-CN") == "zh-CN";

    // 0. Hard security gate: verify source tree integrity AND verified Node runtime BEFORE switching!
    if !ctx.is_mini
        && let Err(_e) = verify_source_tree(&ctx.repo_root, None)
    {
        return json!({
            "ok": false,
            "code": "INTEGRITY_VIOLATION",
            "error": if zh {
                "检测到程序文件完整性校验未通过，为保护系统安全已阻止启动 Node 后端。请重新安装应用后再试。"
            } else {
                "Program source integrity verification failed, so switching to the Node backend was blocked for safety. Please reinstall the application and try again."
            }
        });
    }
    let node_bin = match find_verified_node_executable(&ctx.user_data, &ctx.repo_root) {
        Ok(b) => b,
        Err(e) => {
            if e.starts_with("NODE_RUNTIME_NOT_INSTALLED") {
                return json!({
                    "ok": false,
                    "code": "NODE_RUNTIME_NOT_INSTALLED",
                    "error": if zh {
                        "尚未安装完整 Node.js 运行环境。请先前往「设置 → 资源下载」下载并安装 Node.js，再切换至完整 Node 后端。"
                    } else {
                        "The Node.js runtime is not installed yet. Open Settings -> Resources to install Node.js, then switch to the full Node backend."
                    }
                });
            }
            return json!({
                "ok": false,
                "code": "INTEGRITY_VIOLATION",
                "error": if zh {
                    "检测到已安装的 Node.js 运行时校验未通过，请前往「设置 → 资源下载」重新下载安装后再试。"
                } else {
                    "The installed Node.js runtime failed integrity verification. Please reinstall it from Settings -> Resources and try again."
                }
            });
        }
    };
    let node_deps_dir = if ctx.is_mini {
        resolve_verified_node_deps(&ctx.user_data, &ctx.repo_root).ok().flatten()
    } else {
        match resolve_verified_node_deps(&ctx.user_data, &ctx.repo_root) {
            Ok(Some(dir)) => Some(dir),
            Ok(None) => {
                return json!({
                    "ok": false,
                    "code": "NODE_DEPS_NOT_INSTALLED",
                    "error": if zh {
                        "Node.js 生产依赖尚未安装完成。请前往「设置 → 资源下载」点击 Node.js 旁的「补齐依赖」，等待初始化完成后再切换至完整 Node 后端。"
                    } else {
                        "Node.js runtime dependencies are not set up yet. Open Settings -> Resources and click Complete Setup next to Node.js, then switch again."
                    }
                });
            }
            Err(_e) => {
                return json!({
                    "ok": false,
                    "code": "INTEGRITY_VIOLATION",
                    "error": if zh {
                        "Node.js 运行时依赖校验未通过，请前往「设置 → 资源下载」重新安装 Node.js 运行环境后再试。"
                    } else {
                        "Node.js runtime dependencies failed integrity verification. Please reinstall Node.js from Settings -> Resources and try again."
                    }
                });
            }
        }
    };

    let busy = runtime.has_busy_sessions().await;
    if busy > 0 && !force {
        return json!({
            "ok": false,
            "code": "RESOURCE_BUSY",
            "busyCount": busy,
            "error": if zh {
                format!("当前有 {busy} 个任务正在运行，请等待完成或确认强制中断后再切换后端。")
            } else {
                format!("{busy} active task(s) are still running; confirm interrupting them to switch backends.")
            }
        });
    }
    if force && busy > 0 {
        runtime.stop_all().await;
    }

    // Persist preference first.
    if ctx.is_mini {
        let mini_cfg_path = ctx.user_data.join("mini.json");
        let mut cfg = read_json_or(&mini_cfg_path, json!({}));
        cfg["engine"] = json!("node");
        if let Err(e) = atomic_write_json(&mini_cfg_path, &cfg) {
            return json!({"ok": false, "code": "SWITCH_FAILED", "error": e});
        }
    } else if let Err(e) = runtime
        .save_settings(&json!({ "runtime": { "backendEngine": "node" } }))
        .await
    {
        return json!({"ok": false, "code": "SWITCH_FAILED", "error": e});
    }

    // Export live sessions (preserving frozen systemPrompt, workingContext v2, realBasis, and
    // optional resumeToolCall for KV prompt-cache preservation!) + WebUI cookies for seamless handoff.
    if !ctx.is_mini {
        let hot_sessions = runtime.export_hot_sessions().await;
        if ctx.web_running || !web_sessions.is_empty() || !hot_sessions.is_empty() {
            let _ = write_switch_session_with_hot(
                &ctx.user_data,
                web_sessions,
                if ctx.web_running {
                    Some(SwitchWebInfo {
                        running: true,
                        host: ctx.web_host.clone(),
                        port: ctx.web_port,
                    })
                } else {
                    None
                },
                hot_sessions,
            );
        }
    }

    runtime
        .publish(
            "backend:switching",
            json!({
                "from": "rust",
                "to": "node",
                "pid": std::process::id(),
                "preserveWeb": ctx.web_running,
                "ts": cibyp_protocol::discovery::now_ms()
            }),
        )
        .await;

    // Under systemd / external supervisor for Mini, exit with code 75 to trigger clean restart.
    if ctx.is_mini && std::env::var("CIBYP_MINI_SUPERVISED").as_deref() == Ok("1") {
        let sd = Arc::clone(&trigger_shutdown);
        tokio::spawn(async move {
            tokio::time::sleep(std::time::Duration::from_millis(120)).await;
            sd(75);
        });
        return json!({
            "ok": true,
            "switched": true,
            "switching": true,
            "from": "rust",
            "to": "node",
            "engine": "node",
            "supervisedRestart": true,
            "features": features_json("node")
        });
    }

    // Spawn detached Node replacement waiting on our PID with sanitized env (anti-hijack).
    let mut cmd = Command::new(&node_bin);
    sanitize_command_env(&mut cmd, is_sealed_build());
    if let Some(ref nm_dir) = node_deps_dir {
        apply_verified_node_deps_env(&mut cmd, &ctx.repo_root, nm_dir);
    }
    if let Some(parent) = ctx.repo_root.parent()
        && ctx.repo_root.file_name().and_then(|s| s.to_str()) == Some("app")
        && (parent.file_name().and_then(|s| s.to_str()) == Some("resources")
            || parent.join("aria2").is_dir()
            || parent.join("cibyp-backend-rs.exe").is_file()
            || parent.join("cibyp-backend-rs").is_file())
    {
        cmd.env("CIBYP_PACKAGED_RESOURCES", parent);
    }
    if ctx.is_mini {
        let cli_entry = ctx.repo_root.join("bin").join("cibyp-mini.cjs");
        cmd.arg(cli_entry)
            .arg("serve")
            .arg("--engine")
            .arg("node")
            .arg("--data-dir")
            .arg(&ctx.user_data)
            .arg("--wait-pid")
            .arg(std::process::id().to_string());
    } else {
        let entry = ctx.repo_root.join("src").join("tui").join("node-entry.js");
        cmd.arg("--optimize-for-size")
            .arg("--no-sparkplug")
            .arg(entry)
            .arg("--headless")
            .arg("--backend-owner")
            .arg("--wait-pid")
            .arg(std::process::id().to_string())
            .env("CIBYP_USER_DATA", &ctx.user_data);
        if ctx.web_running {
            cmd.arg("--web");
        }
    }
    let stderr_stdio = open_switch_stderr_log(&ctx.user_data);
    cmd.env_remove("ELECTRON_RUN_AS_NODE")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(stderr_stdio);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000 | 0x00000008); // CREATE_NO_WINDOW | DETACHED_PROCESS
    }
    if let Err(e) = cmd.spawn() {
        return json!({
            "ok": false,
            "code": "SWITCH_FAILED",
            "error": format!("Failed to spawn Node backend ({}): {e}", node_bin.display())
        });
    }

    let sd = Arc::clone(&trigger_shutdown);
    tokio::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_millis(120)).await;
        sd(0);
    });

    json!({
        "ok": true,
        "switched": true,
        "switching": true,
        "from": "rust",
        "to": "node",
        "engine": "node",
        "features": features_json("node")
    })
}

fn open_switch_stderr_log(user_data: &Path) -> Stdio {
    let logs_dir = user_data.join("logs");
    let _ = std::fs::create_dir_all(&logs_dir);
    let log_path = logs_dir.join("node-switch-stderr.log");
    if let Ok(meta) = std::fs::metadata(&log_path)
        && meta.len() > 512 * 1024
    {
        let _ = std::fs::remove_file(&log_path);
    }
    match OpenOptions::new().create(true).append(true).open(&log_path) {
        Ok(file) => Stdio::from(file),
        Err(_) => Stdio::null(),
    }
}

/// Ensures the verified Node.js runtime AND its verified `node-deps` are installed
/// (downloading/hydrating with live progress events if missing in a slim release)
/// and performs a prompt-cache-preserving hot handoff switch to Node.
pub async fn ensure_node_installed_and_switch(
    ctx: &SwitchContext,
    runtime: &Arc<AgentRuntime>,
    web_sessions: Vec<SwitchSessionToken>,
    trigger_shutdown: Arc<dyn Fn(i32) + Send + Sync>,
) -> Value {
    let s = runtime.get_settings().await;
    let zh = s["language"].as_str().unwrap_or("zh-CN") == "zh-CN";
    let mirror = s
        .pointer("/resources/mirror")
        .and_then(Value::as_str)
        .unwrap_or("cn");
    let proxy = ProxyConfig::from_settings(&s);

    if let Err(err) = find_verified_node_executable(&ctx.user_data, &ctx.repo_root) {
        if err.starts_with("NODE_RUNTIME_NOT_INSTALLED")
            && let Err(dl_err) = install_runtime_component(
                &ctx.user_data,
                &ctx.repo_root,
                "node",
                mirror,
                &proxy,
                Some(runtime),
            )
            .await
        {
            return json!({
                "ok": false,
                "code": "RUNTIME_DOWNLOAD_FAILED",
                "error": if zh {
                    format!("下载或安装 Node.js 运行环境失败，请检查网络连接或切换下载镜像后重试（{dl_err}）")
                } else {
                    format!("Failed to download or install Node.js runtime ({dl_err})")
                }
            });
        }
    } else if !ctx.is_mini
        && matches!(
            resolve_verified_node_deps(&ctx.user_data, &ctx.repo_root),
            Ok(None)
        )
        && let Err(dep_err) =
            ensure_node_deps_hydrated(&ctx.user_data, &ctx.repo_root, mirror, &proxy, Some(runtime))
                .await
    {
        return json!({
            "ok": false,
            "code": "RUNTIME_DOWNLOAD_FAILED",
            "error": if zh {
                format!("初始化 Node.js 生产依赖失败，请检查网络或切换镜像源后重试（{dep_err}）")
            } else {
                format!("Failed to initialize Node.js dependencies ({dep_err})")
            }
        });
    }
    perform_rust_to_node_switch(ctx, runtime, "node", true, web_sessions, trigger_shutdown).await
}
