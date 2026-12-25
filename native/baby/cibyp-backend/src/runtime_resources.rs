// SPDX-License-Identifier: GPL-3.0-or-later
//! On-demand verified Node.js & Electron runtime resource manager in pure Rust.
//! Enables slim installs (which ship with Rust binaries + sealed Node source,
//! zero Node/Electron binaries) to download, SHA-256 verify against sealed
//! `build/cli/{node,electron}-runtime.json`, extract safely without Zip-Slip,
//! and verify binary integrity on every subsequent launch.
use cibyp_baby_core::llm::build_http_client_with_proxy;
use cibyp_baby_core::proxy::ProxyConfig;
use cibyp_protocol::logging;
use cibyp_protocol::integrity::{
    assert_no_reparse_or_symlink, ct_hex_eq, is_sealed_build, sha256_file, verify_runtime_binary,
    verify_source_tree,
};
use futures::StreamExt;
use serde_json::{Value, json};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};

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
    let raw = fs::read_to_string(&lock_path)
        .map_err(|e| format!("Failed reading {rel}: {e}"))?;
    serde_json::from_str(&raw).map_err(|e| format!("Invalid {rel}: {e}"))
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
            marker.get("archiveSha256").and_then(Value::as_str).unwrap_or(""),
            expected_archive_sha,
        )
    {
        return Err(format!("RUNTIME_TAMPERED: {kind} marker archiveSha256 mismatch"));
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
                .unwrap_or(if cfg!(windows) { "electron.exe" } else { "electron" })
        });
    let expected_bin_sha = marker
        .get("binarySha256")
        .and_then(Value::as_str)
        .unwrap_or("");
    if expected_bin_sha.len() != 64 {
        return Err(format!("RUNTIME_INVALID: {kind} runtime.json missing binarySha256"));
    }
    let bin_path = install_dir.join(rel_exe);
    let verified = verify_runtime_binary(&bin_path, expected_bin_sha, &base)?;
    Ok(Some(verified))
}

pub fn component_status_json(user_data: &Path, repo_root: &Path) -> Value {
    let node_bin = resolve_verified_component_binary(user_data, repo_root, "node");
    let electron_bin = resolve_verified_component_binary(user_data, repo_root, "electron");
    let node_lock = load_lockfile(repo_root, "node").ok();
    let electron_lock = load_lockfile(repo_root, "electron").ok();
    json!({
        "ok": true,
        "sealed": is_sealed_build(),
        "components": [
            {
                "id": "node",
                "version": node_lock.as_ref().and_then(|v| v.get("version")).and_then(Value::as_str).unwrap_or(""),
                "installed": node_bin.as_ref().is_ok_and(|o| o.is_some()),
                "path": node_bin.as_ref().ok().and_then(|o| o.as_ref()).map(|p| p.to_string_lossy().into_owned()).unwrap_or_default(),
                "error": node_bin.as_ref().err().cloned().unwrap_or_default(),
            },
            {
                "id": "electron",
                "version": electron_lock.as_ref().and_then(|v| v.get("version")).and_then(Value::as_str).unwrap_or(""),
                "installed": electron_bin.as_ref().is_ok_and(|o| o.is_some()),
                "path": electron_bin.as_ref().ok().and_then(|o| o.as_ref()).map(|p| p.to_string_lossy().into_owned()).unwrap_or_default(),
                "error": electron_bin.as_ref().err().cloned().unwrap_or_default(),
            }
        ]
    })
}

pub async fn install_runtime_component(
    user_data: &Path,
    repo_root: &Path,
    kind: &str,
    mirror: &str,
    proxy: &ProxyConfig,
) -> Result<Value, String> {
    // Always verify sealed source tree BEFORE trusting build/cli/*-runtime.json lockfiles!
    verify_source_tree(repo_root, None)?;
    logging::info("resources", format!("installing runtime component kind={kind} mirror={mirror}"));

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
    let staging = base.join(format!(".staging-{}-{}", std::process::id(), uuid::Uuid::new_v4().simple()));
    fs::create_dir_all(&staging).map_err(|e| e.to_string())?;
    let archive_path = staging.join(file_name);

    let client = build_http_client_with_proxy(300_000, proxy)?;
    let mut downloaded = false;
    let mut last_err = String::new();
    for url in &urls {
        match download_to_file(&client, url, &archive_path).await {
            Ok(()) => {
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
        return Err(format!("Failed to download verified {kind} {version}: {last_err}"));
    }

    let extract_dir = staging.join("extracted");
    fs::create_dir_all(&extract_dir).map_err(|e| e.to_string())?;
    if let Err(e) = extract_archive_safe(&archive_path, &extract_dir) {
        let _ = fs::remove_dir_all(&staging);
        return Err(e);
    }
    let _ = fs::remove_file(&archive_path);

    let dest_dir = base.join(version);
    let final_stage = staging.join("final");
    fs::create_dir_all(&final_stage).map_err(|e| e.to_string())?;

    let rel_exe = if kind == "node" {
        let prefix = file_name
            .strip_suffix(".zip")
            .or_else(|| file_name.strip_suffix(".tar.gz"))
            .unwrap_or(file_name);
        let bin_name = if cfg!(windows) { "node.exe" } else { "node" };
        let src_bin = if cfg!(windows) {
            extract_dir.join(prefix).join(bin_name)
        } else {
            extract_dir.join(prefix).join("bin").join(bin_name)
        };
        if !src_bin.is_file() {
            let _ = fs::remove_dir_all(&staging);
            return Err(format!("Extracted archive missing {bin_name}"));
        }
        fs::copy(&src_bin, final_stage.join(bin_name)).map_err(|e| e.to_string())?;
        let lic = extract_dir.join(prefix).join("LICENSE");
        if lic.is_file() {
            let _ = fs::copy(&lic, final_stage.join("LICENSE"));
        }
        bin_name.to_owned()
    } else {
        // Electron extracts directly into extract_dir
        let _ = fs::remove_dir_all(&final_stage);
        fs::rename(&extract_dir, &final_stage).map_err(|e| e.to_string())?;
        target
            .get("executable")
            .and_then(Value::as_str)
            .unwrap_or(if cfg!(windows) { "electron.exe" } else { "electron" })
            .to_owned()
    };

    let exe_in_stage = final_stage.join(&rel_exe);
    let bin_sha = sha256_file(&exe_in_stage)?;
    let marker = json!({
        "kind": kind,
        "version": version,
        "target": key,
        "executable": rel_exe,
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

    Ok(json!({
        "ok": true,
        "id": kind,
        "version": version,
        "path": dest_dir.join(&rel_exe).to_string_lossy(),
        "binarySha256": bin_sha
    }))
}

pub fn uninstall_runtime_component(user_data: &Path, kind: &str) -> Result<Value, String> {
    if !matches!(kind, "node" | "electron") {
        return Err(format!("Unsupported component: {kind}"));
    }
    let base = component_base(user_data, kind);
    if base.exists() {
        assert_no_reparse_or_symlink(&base, user_data)?;
        fs::remove_dir_all(&base).map_err(|e| e.to_string())?;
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
            urls.push(format!("https://npmmirror.com/mirrors/electron/v{version}/{file}"));
        }
        urls.push(format!(
            "https://github.com/electron/electron/releases/download/v{version}/{file}"
        ));
    }
    urls
}

async fn download_to_file(client: &reqwest::Client, url: &str, dest: &Path) -> Result<(), String> {
    let resp = client.get(url).send().await.map_err(|e| e.to_string())?;
    if !resp.status().is_success() {
        return Err(format!("HTTP {}", resp.status().as_u16()));
    }
    let mut file = fs::File::create(dest).map_err(|e| e.to_string())?;
    let mut stream = resp.bytes_stream();
    while let Some(chunk) = stream.next().await {
        let bytes = chunk.map_err(|e| e.to_string())?;
        file.write_all(&bytes).map_err(|e| e.to_string())?;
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
    // Post-extract symlink audit to prevent Zip-Slip / symlink planting inside downloaded archive.
    assert_no_reparse_or_symlink(out_dir, out_dir.parent().unwrap_or(out_dir))?;
    Ok(())
}
