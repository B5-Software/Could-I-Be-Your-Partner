// SPDX-License-Identifier: GPL-3.0-or-later
//! On-demand verified Node.js, Electron, and CJK UI Fonts runtime resource manager
//! with live download/verify/extract progress tracking & real-time event streaming.
use cibyp_baby_core::agent::AgentRuntime;
use cibyp_baby_core::llm::build_http_client_with_proxy;
use cibyp_baby_core::proxy::ProxyConfig;
use cibyp_protocol::integrity::{
    assert_no_reparse_or_symlink, ct_hex_eq, is_sealed_build, resolve_verified_node_deps,
    sanitize_command_env, sha256_file, verify_runtime_binary, verify_source_tree,
};
use cibyp_protocol::logging;
use futures::StreamExt;
use serde_json::{Value, json};
use std::collections::HashMap;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};

#[derive(Clone, Debug)]
pub struct ComponentProgress {
    pub phase: String, // "downloading" | "verifying" | "extracting" | "done" | "error"
    pub downloaded: u64,
    pub total: u64,
    pub speed_bps: u64,
    pub progress: f32, // 0.0..=1.0
    pub detail: String,
}

static PROGRESS_MAP: OnceLock<Mutex<HashMap<String, ComponentProgress>>> = OnceLock::new();

fn progress_map() -> &'static Mutex<HashMap<String, ComponentProgress>> {
    PROGRESS_MAP.get_or_init(|| Mutex::new(HashMap::new()))
}

pub fn get_active_progress(kind: &str) -> Option<ComponentProgress> {
    progress_map().lock().ok()?.get(kind).cloned()
}

async fn update_progress(
    kind: &str,
    prog: ComponentProgress,
    runtime: Option<&Arc<AgentRuntime>>,
) {
    if let Ok(mut map) = progress_map().lock() {
        if prog.phase == "done" || prog.phase == "error" {
            map.remove(kind);
        } else {
            map.insert(kind.to_owned(), prog.clone());
        }
    }
    if let Some(rt) = runtime {
        let payload = json!({
            "id": kind,
            "componentId": kind,
            "phase": prog.phase,
            "downloaded": prog.downloaded,
            "total": prog.total,
            "speedBps": prog.speed_bps,
            "progress": prog.progress,
            "detail": prog.detail
        });
        rt.publish("runtime-components:progress", payload.clone()).await;
        rt.publish("resources:components:progress", payload).await;
    }
}

const CJK_UI_FONTS: &[(&str, &str, u64)] = &[
    (
        "NotoSansSC[wght].ttf",
        "https://raw.githubusercontent.com/google/fonts/main/ofl/notosanssc/NotoSansSC%5Bwght%5D.ttf",
        5 * 1024 * 1024,
    ),
    (
        "NotoSerifSC[wght].ttf",
        "https://raw.githubusercontent.com/google/fonts/main/ofl/notoserifsc/NotoSerifSC%5Bwght%5D.ttf",
        5 * 1024 * 1024,
    ),
    (
        "LXGWWenKai-Regular.ttf",
        "https://github.com/lxgw/LxgwWenKai/releases/download/v1.522/LXGWWenKai-Regular.ttf",
        5 * 1024 * 1024,
    ),
];

const GH_CN_MIRRORS: &[&str] = &[
    "https://ghfast.top/",
    "https://gh-proxy.com/",
    "https://mirror.ghproxy.com/",
];

fn target_key() -> String {
    let os = match std::env::consts::OS {
        "windows" => "win32",
        "macos" => "darwin",
        other => other,
    };
    let arch = match std::env::consts::ARCH {
        "x86_64" => "x64",
        "aarch64" => "arm64",
        other => other,
    };
    format!("{os}-{arch}")
}

fn component_base(user_data: &Path, kind: &str) -> PathBuf {
    user_data.join("components").join(kind)
}

fn load_lockfile(repo_root: &Path, kind: &str) -> Result<Value, String> {
    let rel = match kind {
        "node" => "build/cli/node-runtime.json",
        "electron" => "build/cli/electron-runtime.json",
        _ => return Err(format!("Unsupported runtime resource: {kind}")),
    };
    let lock_path = assert_no_reparse_or_symlink(&repo_root.join(rel), repo_root)?;
    let raw =
        fs::read_to_string(&lock_path).map_err(|e| format!("Failed reading {rel}: {e}"))?;
    serde_json::from_str(&raw).map_err(|e| format!("Invalid {rel}: {e}"))
}

pub fn are_ui_fonts_installed(user_data: &Path) -> bool {
    let dir = component_base(user_data, "ui-fonts");
    CJK_UI_FONTS.iter().all(|&(file, _, min_bytes)| {
        dir.join(file)
            .metadata()
            .is_ok_and(|m| m.is_file() && m.len() >= min_bytes)
    })
}

/// Resolves and cryptographically verifies an installed runtime resource binary
/// (`node` or `electron`) under `<userData>/components/<kind>/<version>/`.
pub fn resolve_verified_component_binary(
    user_data: &Path,
    repo_root: &Path,
    kind: &str,
) -> Result<Option<PathBuf>, String> {
    let lock = load_lockfile(repo_root, kind)?;
    let version = lock.get("version").and_then(Value::as_str).unwrap_or("");
    let key = target_key();
    let target = lock
        .pointer(&format!("/targets/{key}"))
        .ok_or_else(|| format!("Unsupported platform target {key} for {kind}"))?;
    let expected_archive_sha = target.get("sha256").and_then(Value::as_str).unwrap_or("");
    let base = component_base(user_data, kind);
    let install_dir = base.join(version);
    let marker_path = install_dir.join("runtime.json");
    if !marker_path.is_file() {
        return Ok(None);
    }
    assert_no_reparse_or_symlink(&marker_path, &base)?;
    let marker: Value = serde_json::from_str(
        &fs::read_to_string(&marker_path).map_err(|e| e.to_string())?,
    )
    .map_err(|e| format!("Invalid {kind} runtime marker: {e}"))?;
    if marker.get("version").and_then(Value::as_str) != Some(version) {
        return Ok(None);
    }
    if !expected_archive_sha.is_empty()
        && !ct_hex_eq(
            marker
                .get("archiveSha256")
                .and_then(Value::as_str)
                .unwrap_or(""),
            expected_archive_sha,
        )
    {
        return Err(format!(
            "RUNTIME_TAMPERED: {kind} marker archiveSha256 mismatch"
        ));
    }
    let rel_exe = marker
        .get("executable")
        .and_then(Value::as_str)
        .unwrap_or(if kind == "node" {
            if cfg!(windows) { "node.exe" } else { "node" }
        } else {
            target
                .get("executable")
                .and_then(Value::as_str)
                .unwrap_or(if cfg!(windows) {
                    "electron.exe"
                } else {
                    "electron"
                })
        });
    let expected_bin_sha = marker
        .get("binarySha256")
        .and_then(Value::as_str)
        .unwrap_or("");
    if expected_bin_sha.len() != 64 {
        return Err(format!(
            "RUNTIME_INVALID: {kind} runtime.json missing binarySha256"
        ));
    }
    let bin_path = install_dir.join(rel_exe);
    let verified = verify_runtime_binary(&bin_path, expected_bin_sha, &base)?;
    Ok(Some(verified))
}

fn attach_live_progress(mut entry: Value, kind: &str) -> Value {
    if let Some(p) = get_active_progress(kind) {
        entry["downloading"] = json!(true);
        entry["phase"] = json!(p.phase);
        entry["progress"] = json!(p.progress);
        entry["downloaded"] = json!(p.downloaded);
        entry["total"] = json!(p.total);
        entry["speedBps"] = json!(p.speed_bps);
        entry["progressDetail"] = json!(p.detail);
    } else {
        entry["downloading"] = json!(false);
    }
    entry
}

pub fn component_status_json(user_data: &Path, repo_root: &Path) -> Value {
    let node_bin = resolve_verified_component_binary(user_data, repo_root, "node");
    let node_deps = resolve_verified_node_deps(user_data, repo_root);
    let node_deps_ready = node_deps.as_ref().is_ok_and(|o| o.is_some());
    let electron_bin = resolve_verified_component_binary(user_data, repo_root, "electron");
    let node_lock = load_lockfile(repo_root, "node").ok();
    let electron_lock = load_lockfile(repo_root, "electron").ok();
    let fonts_installed = are_ui_fonts_installed(user_data);
    let fonts_dir = component_base(user_data, "ui-fonts");
    json!({
        "ok": true,
        "sealed": is_sealed_build(),
        "components": [
            attach_live_progress(json!({
                "id": "node",
                "version": node_lock.as_ref().and_then(|v| v.get("version")).and_then(Value::as_str).unwrap_or(""),
                "installed": node_bin.as_ref().is_ok_and(|o| o.is_some()) && node_deps_ready,
                "binaryInstalled": node_bin.as_ref().is_ok_and(|o| o.is_some()),
                "depsInstalled": node_deps_ready,
                "path": node_bin.as_ref().ok().and_then(|o| o.as_ref()).map(|p| p.to_string_lossy().into_owned()).unwrap_or_default(),
                "error": node_bin.as_ref().err().or(node_deps.as_ref().err()).cloned().unwrap_or_default(),
            }), "node"),
            attach_live_progress(json!({
                "id": "electron",
                "version": electron_lock.as_ref().and_then(|v| v.get("version")).and_then(Value::as_str).unwrap_or(""),
                "installed": electron_bin.as_ref().is_ok_and(|o| o.is_some()),
                "path": electron_bin.as_ref().ok().and_then(|o| o.as_ref()).map(|p| p.to_string_lossy().into_owned()).unwrap_or_default(),
                "error": electron_bin.as_ref().err().cloned().unwrap_or_default(),
            }), "electron"),
            attach_live_progress(json!({
                "id": "ui-fonts",
                "version": "OFL",
                "installed": fonts_installed,
                "path": if fonts_installed { fonts_dir.to_string_lossy().into_owned() } else { String::new() },
                "error": "",
            }), "ui-fonts")
        ]
    })
}

pub async fn install_runtime_component(
    user_data: &Path,
    repo_root: &Path,
    kind: &str,
    mirror: &str,
    proxy: &ProxyConfig,
    runtime: Option<&Arc<AgentRuntime>>,
) -> Result<Value, String> {
    if kind == "ui-fonts" {
        return install_ui_fonts(user_data, mirror, proxy, runtime).await;
    }

    verify_source_tree(repo_root, None)?;
    logging::info(
        "resources",
        format!("installing runtime component kind={kind} mirror={mirror}"),
    );

    let lock = load_lockfile(repo_root, kind)?;
    let version = lock
        .get("version")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .ok_or("Missing version in runtime lockfile")?;
    let key = target_key();
    let target = lock
        .pointer(&format!("/targets/{key}"))
        .ok_or_else(|| format!("Unsupported target {key} for {kind}"))?;
    let file_name = target
        .get("file")
        .and_then(Value::as_str)
        .ok_or("Missing archive filename in lockfile")?;
    let expected_sha = target
        .get("sha256")
        .and_then(Value::as_str)
        .filter(|s| s.len() == 64)
        .ok_or("Missing pinned SHA-256 in lockfile")?;

    let urls = build_download_urls(kind, version, file_name, mirror);
    let base = component_base(user_data, kind);
    fs::create_dir_all(&base).map_err(|e| e.to_string())?;
    let staging = base.join(format!(
        ".staging-{}-{}",
        std::process::id(),
        uuid::Uuid::new_v4().simple()
    ));
    fs::create_dir_all(&staging).map_err(|e| e.to_string())?;
    let archive_path = staging.join(file_name);

    update_progress(
        kind,
        ComponentProgress {
            phase: "downloading".into(),
            downloaded: 0,
            total: 0,
            speed_bps: 0,
            progress: 0.01,
            detail: format!("Connecting ({kind} {version})..."),
        },
        runtime,
    )
    .await;

    let client = build_http_client_with_proxy(600_000, proxy)?;
    let mut downloaded = false;
    let mut last_err = String::new();
    for url in &urls {
        match download_to_file_with_progress(kind, &client, url, &archive_path, runtime).await {
            Ok(()) => {
                update_progress(
                    kind,
                    ComponentProgress {
                        phase: "verifying".into(),
                        downloaded: 0,
                        total: 0,
                        speed_bps: 0,
                        progress: if kind == "node" { 0.72 } else { 0.90 },
                        detail: "SHA-256...".into(),
                    },
                    runtime,
                )
                .await;
                let actual = sha256_file(&archive_path)?;
                if ct_hex_eq(&actual, expected_sha) {
                    downloaded = true;
                    break;
                }
                let _ = fs::remove_file(&archive_path);
                last_err = format!("SHA-256 mismatch from {url}");
            }
            Err(e) => {
                let _ = fs::remove_file(&archive_path);
                last_err = format!("{url}: {e}");
            }
        }
    }
    if !downloaded {
        let _ = fs::remove_dir_all(&staging);
        let err_msg = format!("Failed to download verified {kind} {version}: {last_err}");
        update_progress(
            kind,
            ComponentProgress {
                phase: "error".into(),
                downloaded: 0,
                total: 0,
                speed_bps: 0,
                progress: 0.0,
                detail: err_msg.clone(),
            },
            runtime,
        )
        .await;
        return Err(err_msg);
    }

    update_progress(
        kind,
        ComponentProgress {
            phase: "extracting".into(),
            downloaded: 0,
            total: 0,
            speed_bps: 0,
            progress: if kind == "node" { 0.78 } else { 0.94 },
            detail: "Extracting...".into(),
        },
        runtime,
    )
    .await;

    let extract_dir = staging.join("extracted");
    fs::create_dir_all(&extract_dir).map_err(|e| e.to_string())?;
    let archive_clone = archive_path.clone();
    let extract_clone = extract_dir.clone();
    let extract_res =
        tokio::task::spawn_blocking(move || extract_archive_safe(&archive_clone, &extract_clone))
            .await
            .map_err(|e| e.to_string())?;
    if let Err(e) = extract_res {
        let _ = fs::remove_dir_all(&staging);
        update_progress(
            kind,
            ComponentProgress {
                phase: "error".into(),
                downloaded: 0,
                total: 0,
                speed_bps: 0,
                progress: 0.0,
                detail: e.clone(),
            },
            runtime,
        )
        .await;
        return Err(e);
    }
    let _ = fs::remove_file(&archive_path);

    let dest_dir = base.join(version);
    let final_stage = staging.join("final");
    fs::create_dir_all(&final_stage).map_err(|e| e.to_string())?;

    let (rel_exe, rel_npm_cli) = if kind == "node" {
        let prefix = file_name
            .strip_suffix(".zip")
            .or_else(|| file_name.strip_suffix(".tar.gz"))
            .unwrap_or(file_name);
        let extracted_root = extract_dir.join(prefix);
        let rel_bin = if cfg!(windows) {
            "node.exe"
        } else {
            "bin/node"
        };
        let src_bin = extracted_root.join(rel_bin);
        if !src_bin.is_file() {
            let _ = fs::remove_dir_all(&staging);
            return Err(format!("Extracted archive missing {rel_bin}"));
        }
        // Keep the complete official Node.js distribution (node + bundled npm) so slim
        // installs can cryptographically hydrate `node-deps` via `npm ci --omit=dev --ignore-scripts`.
        let _ = fs::remove_dir_all(&final_stage);
        fs::rename(&extracted_root, &final_stage).map_err(|e| e.to_string())?;
        let npm_cli = if cfg!(windows) {
            "node_modules/npm/bin/npm-cli.js"
        } else {
            "lib/node_modules/npm/bin/npm-cli.js"
        };
        let npm_rel = if final_stage.join(npm_cli).is_file() {
            Some(npm_cli.to_owned())
        } else {
            None
        };
        (rel_bin.to_owned(), npm_rel)
    } else {
        let _ = fs::remove_dir_all(&final_stage);
        fs::rename(&extract_dir, &final_stage).map_err(|e| e.to_string())?;
        (
            target
                .get("executable")
                .and_then(Value::as_str)
                .unwrap_or(if cfg!(windows) {
                    "electron.exe"
                } else {
                    "electron"
                })
                .to_owned(),
            None,
        )
    };

    let exe_in_stage = final_stage.join(&rel_exe);
    let bin_sha = sha256_file(&exe_in_stage)?;
    let marker = json!({
        "kind": kind,
        "version": version,
        "target": key,
        "executable": rel_exe,
        "npmCli": rel_npm_cli,
        "archiveSha256": expected_sha,
        "binarySha256": bin_sha,
        "installedAt": cibyp_protocol::discovery::now_ms()
    });
    fs::write(
        final_stage.join("runtime.json"),
        serde_json::to_vec_pretty(&marker).map_err(|e| e.to_string())?,
    )
    .map_err(|e| e.to_string())?;

    if dest_dir.exists() {
        let _ = fs::remove_dir_all(&dest_dir);
    }
    fs::rename(&final_stage, &dest_dir).map_err(|e| {
        let _ = fs::remove_dir_all(&staging);
        e.to_string()
    })?;
    let _ = fs::remove_dir_all(&staging);

    // For slim installs (no bundled app/node_modules), immediately hydrate verified production
    // dependencies locked by app/package-lock.json so switching to Node never hits MODULE_NOT_FOUND.
    if kind == "node"
        && !repo_root.join("node_modules").is_dir()
        && let Err(err) = ensure_node_deps_hydrated(
            user_data,
            repo_root,
            mirror,
            proxy,
            runtime,
        )
        .await
    {
        update_progress(
            kind,
            ComponentProgress {
                phase: "error".into(),
                downloaded: 0,
                total: 0,
                speed_bps: 0,
                progress: 0.0,
                detail: err.clone(),
            },
            runtime,
        )
        .await;
        return Err(err);
    }

    update_progress(
        kind,
        ComponentProgress {
            phase: "done".into(),
            downloaded: 0,
            total: 0,
            speed_bps: 0,
            progress: 1.0,
            detail: format!("Installed {kind} {version}"),
        },
        runtime,
    )
    .await;

    Ok(json!({
        "ok": true,
        "id": kind,
        "version": version,
        "path": dest_dir.join(&rel_exe).to_string_lossy(),
        "binarySha256": bin_sha
    }))
}

fn find_managed_npm_cli(node_bin: &Path, user_data: &Path) -> Option<PathBuf> {
    let base = component_base(user_data, "node");
    let mut cands = Vec::new();
    if let Some(dir) = node_bin.parent() {
        cands.push(dir.join("node_modules").join("npm").join("bin").join("npm-cli.js"));
        if let Some(parent) = dir.parent() {
            cands.push(
                parent
                    .join("lib")
                    .join("node_modules")
                    .join("npm")
                    .join("bin")
                    .join("npm-cli.js"),
            );
            cands.push(
                parent
                    .join("node_modules")
                    .join("npm")
                    .join("bin")
                    .join("npm-cli.js"),
            );
        }
    }
    cands
        .into_iter()
        .find(|cand| cand.is_file() && assert_no_reparse_or_symlink(cand, &base).is_ok())
}

/// Cryptographically hydrates production `node_modules` for slim installs into
/// `<userData>/components/node-deps/<packageLockSha16>/node_modules` via the
/// verified managed Node + bundled `npm ci --omit=dev --ignore-scripts`.
pub async fn ensure_node_deps_hydrated(
    user_data: &Path,
    repo_root: &Path,
    mirror: &str,
    proxy: &ProxyConfig,
    runtime: Option<&Arc<AgentRuntime>>,
) -> Result<PathBuf, String> {
    if let Ok(Some(existing)) = resolve_verified_node_deps(user_data, repo_root) {
        return Ok(existing);
    }
    verify_source_tree(repo_root, None)?;
    let pkg_json = assert_no_reparse_or_symlink(&repo_root.join("package.json"), repo_root)?;
    let lock_json = assert_no_reparse_or_symlink(&repo_root.join("package-lock.json"), repo_root)?;
    let lock_sha = sha256_file(&lock_json)?;
    let slot = &lock_sha[..16.min(lock_sha.len())];

    let node_bin = resolve_verified_component_binary(user_data, repo_root, "node")?
        .ok_or_else(|| "NODE_RUNTIME_NOT_INSTALLED: Node runtime binary must be installed before hydrating dependencies".to_owned())?;
    let npm_cli = find_managed_npm_cli(&node_bin, user_data)
        .ok_or_else(|| "NODE_NPM_MISSING: Managed Node runtime is missing bundled npm; reinstall the Node component".to_owned())?;
    let node_lock = load_lockfile(repo_root, "node")?;
    let node_version = node_lock
        .get("version")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_owned();

    let base = component_base(user_data, "node-deps");
    fs::create_dir_all(&base).map_err(|e| e.to_string())?;
    let dest_dir = base.join(slot);
    let staging = base.join(format!(
        ".staging-{}-{}",
        std::process::id(),
        uuid::Uuid::new_v4().simple()
    ));
    let npm_cache = base.join(".npm-cache");
    fs::create_dir_all(&staging).map_err(|e| e.to_string())?;
    fs::create_dir_all(&npm_cache).map_err(|e| e.to_string())?;
    fs::copy(&pkg_json, staging.join("package.json")).map_err(|e| e.to_string())?;
    fs::copy(&lock_json, staging.join("package-lock.json")).map_err(|e| e.to_string())?;

    let registries: Vec<&str> = if mirror == "official" {
        vec!["https://registry.npmjs.org"]
    } else {
        vec!["https://registry.npmmirror.com", "https://registry.npmjs.org"]
    };

    update_progress(
        "node",
        ComponentProgress {
            phase: "hydrating".into(),
            downloaded: 0,
            total: 0,
            speed_bps: 0,
            progress: 0.82,
            detail: "npm ci (0s)".into(),
        },
        runtime,
    )
    .await;

    let mut hydrated = false;
    let mut last_err = String::new();
    let (http_proxy, https_proxy, _, _) = proxy.effective_summary();
    let (tick_stop_tx, mut tick_stop_rx) = tokio::sync::watch::channel(false);
    let tick_rt = runtime.cloned();
    let tick_task = tokio::spawn(async move {
        let started = tokio::time::Instant::now();
        let mut step = 0u32;
        loop {
            tokio::select! {
                _ = tick_stop_rx.changed() => break,
                _ = tokio::time::sleep(std::time::Duration::from_millis(1200)) => {
                    step = step.saturating_add(1);
                    let elapsed = started.elapsed().as_secs();
                    let prog = (0.83 + (step as f32) * 0.008).min(0.97);
                    update_progress(
                        "node",
                        ComponentProgress {
                            phase: "hydrating".into(),
                            downloaded: 0,
                            total: 0,
                            speed_bps: 0,
                            progress: prog,
                            detail: format!("{elapsed}s"),
                        },
                        tick_rt.as_ref(),
                    )
                    .await;
                }
            }
        }
    });

    for reg in registries {
        let staging_c = staging.clone();
        let node_c = node_bin.clone();
        let npm_c = npm_cli.clone();
        let cache_c = npm_cache.clone();
        let reg_s = reg.to_owned();
        let http_p = http_proxy.clone();
        let https_p = https_proxy.clone();
        let res = tokio::task::spawn_blocking(move || -> Result<(), String> {
            let mut cmd = std::process::Command::new(&node_c);
            sanitize_command_env(&mut cmd, is_sealed_build());
            cmd.current_dir(&staging_c)
                .arg(&npm_c)
                .args([
                    "ci",
                    "--omit=dev",
                    "--ignore-scripts",
                    "--no-audit",
                    "--no-fund",
                    "--prefer-offline",
                    "--loglevel=error",
                ])
                .arg(format!("--registry={reg_s}"))
                .env("npm_config_cache", &cache_c)
                .env("ONNXRUNTIME_NODE_INSTALL", "skip")
                .env("PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD", "1")
                .env("SHARP_IGNORE_GLOBAL_LIBVIPS", "1")
                .stdin(std::process::Stdio::null());
            if let Some(ref p) = http_p {
                cmd.env("HTTP_PROXY", p);
            }
            if let Some(ref p) = https_p {
                cmd.env("HTTPS_PROXY", p);
            }
            #[cfg(windows)]
            {
                use std::os::windows::process::CommandExt;
                cmd.creation_flags(0x08000000);
            }
            let out = cmd
                .output()
                .map_err(|e| format!("Failed invoking npm ci ({reg_s}): {e}"))?;
            if !out.status.success() {
                let stderr = String::from_utf8_lossy(&out.stderr);
                let tail: String = stderr.chars().take(400).collect();
                return Err(format!("npm ci failed ({reg_s}, status {}): {tail}", out.status));
            }
            Ok(())
        })
        .await
        .map_err(|e| e.to_string())?;
        match res {
            Ok(()) => {
                hydrated = true;
                break;
            }
            Err(e) => {
                logging::warn("resources", format!("node-deps hydration attempt failed: {e}"));
                last_err = e;
            }
        }
    }

    let _ = tick_stop_tx.send(true);
    let _ = tick_task.await;

    if !hydrated || !staging.join("node_modules").is_dir() {
        let _ = fs::remove_dir_all(&staging);
        return Err(format!(
            "Failed hydrating verified Node dependencies: {last_err}"
        ));
    }

    let marker = json!({
        "kind": "node-deps",
        "packageLockSha256": lock_sha,
        "nodeVersion": node_version,
        "installedAt": cibyp_protocol::discovery::now_ms()
    });
    fs::write(
        staging.join("deps.json"),
        serde_json::to_vec_pretty(&marker).map_err(|e| e.to_string())?,
    )
    .map_err(|e| e.to_string())?;

    if dest_dir.exists() {
        let _ = fs::remove_dir_all(&dest_dir);
    }
    fs::rename(&staging, &dest_dir).map_err(|e| {
        let _ = fs::remove_dir_all(&staging);
        e.to_string()
    })?;

    logging::info(
        "resources",
        format!("hydrated verified node-deps at {}", dest_dir.display()),
    );
    Ok(dest_dir.join("node_modules"))
}

async fn install_ui_fonts(
    user_data: &Path,
    mirror: &str,
    proxy: &ProxyConfig,
    runtime: Option<&Arc<AgentRuntime>>,
) -> Result<Value, String> {
    let dir = component_base(user_data, "ui-fonts");
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let client = build_http_client_with_proxy(600_000, proxy)?;
    let total_fonts = CJK_UI_FONTS.len();
    for (idx, &(file_name, raw_url, min_bytes)) in CJK_UI_FONTS.iter().enumerate() {
        let dest = dir.join(file_name);
        if dest
            .metadata()
            .is_ok_and(|m| m.is_file() && m.len() >= min_bytes)
        {
            continue;
        }
        let part = dest.with_extension("part");
        let mut urls = Vec::new();
        if mirror != "official" {
            for prefix in GH_CN_MIRRORS {
                urls.push(format!("{prefix}{raw_url}"));
            }
        }
        urls.push(raw_url.to_owned());

        let base_frac = idx as f32 / total_fonts as f32;
        let span = 1.0 / total_fonts as f32;
        update_progress(
            "ui-fonts",
            ComponentProgress {
                phase: "downloading".into(),
                downloaded: 0,
                total: 0,
                speed_bps: 0,
                progress: base_frac.max(0.02),
                detail: format!("({}/{}) {file_name}", idx + 1, total_fonts),
            },
            runtime,
        )
        .await;

        let mut ok = false;
        let mut last_err = String::new();
        for url in &urls {
            match download_font_file(
                &client,
                url,
                &part,
                file_name,
                idx,
                total_fonts,
                base_frac,
                span,
                runtime,
            )
            .await
            {
                Ok(bytes) if bytes >= min_bytes => {
                    let _ = fs::remove_file(&dest);
                    fs::rename(&part, &dest).map_err(|e| e.to_string())?;
                    ok = true;
                    break;
                }
                Ok(bytes) => {
                    let _ = fs::remove_file(&part);
                    last_err = format!("Downloaded font too small ({bytes} bytes)");
                }
                Err(e) => {
                    let _ = fs::remove_file(&part);
                    last_err = e;
                }
            }
        }
        if !ok {
            let err = format!("Failed downloading font {file_name}: {last_err}");
            update_progress(
                "ui-fonts",
                ComponentProgress {
                    phase: "error".into(),
                    downloaded: 0,
                    total: 0,
                    speed_bps: 0,
                    progress: 0.0,
                    detail: err.clone(),
                },
                runtime,
            )
            .await;
            return Err(err);
        }
    }
    update_progress(
        "ui-fonts",
        ComponentProgress {
            phase: "done".into(),
            downloaded: 0,
            total: 0,
            speed_bps: 0,
            progress: 1.0,
            detail: "CJK UI fonts installed".into(),
        },
        runtime,
    )
    .await;
    Ok(json!({"ok": true, "id": "ui-fonts", "path": dir}))
}

#[allow(clippy::too_many_arguments)]
async fn download_font_file(
    client: &reqwest::Client,
    url: &str,
    dest: &Path,
    file_name: &str,
    idx: usize,
    total_fonts: usize,
    base_frac: f32,
    span: f32,
    runtime: Option<&Arc<AgentRuntime>>,
) -> Result<u64, String> {
    let resp = client.get(url).send().await.map_err(|e| e.to_string())?;
    if !resp.status().is_success() {
        return Err(format!("HTTP {}", resp.status().as_u16()));
    }
    let total = resp.content_length().unwrap_or(0);
    let mut file = fs::File::create(dest).map_err(|e| e.to_string())?;
    let mut stream = resp.bytes_stream();
    let mut got = 0u64;
    let started = tokio::time::Instant::now();
    let mut last_emit = started;
    while let Some(chunk) = stream.next().await {
        let bytes = chunk.map_err(|e| e.to_string())?;
        file.write_all(&bytes).map_err(|e| e.to_string())?;
        got += bytes.len() as u64;
        if last_emit.elapsed() >= std::time::Duration::from_millis(250) {
            last_emit = tokio::time::Instant::now();
            let secs = started.elapsed().as_secs_f64().max(0.05);
            let speed = (got as f64 / secs) as u64;
            let frac = if total > 0 {
                (got as f32 / total as f32).clamp(0.0, 1.0)
            } else {
                0.5
            };
            update_progress(
                "ui-fonts",
                ComponentProgress {
                    phase: "downloading".into(),
                    downloaded: got,
                    total,
                    speed_bps: speed,
                    progress: (base_frac + frac * span).clamp(0.01, 0.99),
                    detail: format!(
                        "({}/{}) {} · {:.1} MB{}",
                        idx + 1,
                        total_fonts,
                        file_name,
                        got as f64 / 1_048_576.0,
                        if total > 0 {
                            format!(" / {:.1} MB", total as f64 / 1_048_576.0)
                        } else {
                            String::new()
                        }
                    ),
                },
                runtime,
            )
            .await;
        }
    }
    file.flush().map_err(|e| e.to_string())?;
    Ok(got)
}

pub fn uninstall_runtime_component(user_data: &Path, kind: &str) -> Result<Value, String> {
    if !matches!(kind, "node" | "electron" | "ui-fonts") {
        return Err(format!("Unsupported component: {kind}"));
    }
    let base = component_base(user_data, kind);
    if base.exists() {
        assert_no_reparse_or_symlink(&base, user_data)?;
        fs::remove_dir_all(&base).map_err(|e| e.to_string())?;
    }
    if kind == "node" {
        let deps_base = component_base(user_data, "node-deps");
        if deps_base.exists() {
            assert_no_reparse_or_symlink(&deps_base, user_data)?;
            let _ = fs::remove_dir_all(&deps_base);
        }
    }
    Ok(json!({ "ok": true, "id": kind }))
}

fn build_download_urls(kind: &str, version: &str, file: &str, mirror: &str) -> Vec<String> {
    let mut urls = Vec::new();
    if kind == "node" {
        if mirror != "official" {
            urls.push(format!("https://npmmirror.com/mirrors/node/v{version}/{file}"));
        }
        urls.push(format!("https://nodejs.org/dist/v{version}/{file}"));
    } else {
        if mirror != "official" {
            urls.push(format!(
                "https://npmmirror.com/mirrors/electron/v{version}/{file}"
            ));
        }
        urls.push(format!(
            "https://github.com/electron/electron/releases/download/v{version}/{file}"
        ));
    }
    urls
}

async fn download_to_file_with_progress(
    kind: &str,
    client: &reqwest::Client,
    url: &str,
    dest: &Path,
    runtime: Option<&Arc<AgentRuntime>>,
) -> Result<(), String> {
    let resp = client.get(url).send().await.map_err(|e| e.to_string())?;
    if !resp.status().is_success() {
        return Err(format!("HTTP {}", resp.status().as_u16()));
    }
    let total = resp.content_length().unwrap_or(0);
    let mut file = fs::File::create(dest).map_err(|e| e.to_string())?;
    let mut stream = resp.bytes_stream();
    let mut got = 0u64;
    let started = tokio::time::Instant::now();
    let mut last_emit = started;
    while let Some(chunk) = stream.next().await {
        let bytes = chunk.map_err(|e| e.to_string())?;
        file.write_all(&bytes).map_err(|e| e.to_string())?;
        got += bytes.len() as u64;
        if last_emit.elapsed() >= std::time::Duration::from_millis(200) {
            last_emit = tokio::time::Instant::now();
            let secs = started.elapsed().as_secs_f64().max(0.05);
            let speed = (got as f64 / secs) as u64;
            let dl_frac = if total > 0 {
                (got as f32 / total as f32).clamp(0.0, 1.0)
            } else {
                0.25
            };
            let pct_num = got
                .saturating_mul(100)
                .checked_div(total)
                .map_or(0, |p| p.min(100));
            let detail = if total > 0 {
                format!(
                    "{pct_num}% · {:.1} / {:.1} MB · {:.1} MB/s",
                    got as f64 / 1_048_576.0,
                    total as f64 / 1_048_576.0,
                    speed as f64 / 1_048_576.0
                )
            } else {
                format!(
                    "{:.1} MB · {:.1} MB/s",
                    got as f64 / 1_048_576.0,
                    speed as f64 / 1_048_576.0
                )
            };
            let scale = if kind == "node" { 0.68 } else { 0.88 };
            update_progress(
                kind,
                ComponentProgress {
                    phase: "downloading".into(),
                    downloaded: got,
                    total,
                    speed_bps: speed,
                    progress: (dl_frac * scale).max(0.02),
                    detail,
                },
                runtime,
            )
            .await;
        }
    }
    file.flush().map_err(|e| e.to_string())
}

fn extract_archive_safe(archive: &Path, out_dir: &Path) -> Result<(), String> {
    let name = archive.file_name().and_then(|s| s.to_str()).unwrap_or("");
    let mut cmd = if name.ends_with(".tar.gz") {
        let mut c = std::process::Command::new("tar");
        c.args(["-xzf"]).arg(archive).arg("-C").arg(out_dir);
        c
    } else if cfg!(windows) {
        let mut c = std::process::Command::new("tar.exe");
        c.args(["-xf"]).arg(archive).arg("-C").arg(out_dir);
        c
    } else {
        let mut c = std::process::Command::new("unzip");
        c.args(["-q", "-o"]).arg(archive).arg("-d").arg(out_dir);
        c
    };
    cmd.stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    let status = cmd
        .status()
        .map_err(|e| format!("Archive extraction failed: {e}"))?;
    if !status.success() {
        return Err(format!("Archive extraction failed with status {status}"));
    }
    assert_no_reparse_or_symlink(out_dir, out_dir.parent().unwrap_or(out_dir))?;
    Ok(())
}
