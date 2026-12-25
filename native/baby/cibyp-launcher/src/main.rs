// SPDX-License-Identifier: GPL-3.0-or-later
//! Native Rust Boot Guard + Recovery launcher (`cibyp` / `cibyp.exe`).
//! Orchestrates startup across V3 GUI, Electron V1/V2, Rust TUI, and WebUI with:
//! - Compile-time integrity seal (`CIBYP_INTEGRITY_ROOT_SHA256`)
//! - `.boot-guard.json` crash tracking and automatic safe fallback (Node -> Rust, Electron -> V3/TUI)
//! - Captured child stderr (`<userData>/logs/boot-stderr.log`)
//! - Native Recovery UI on `--recovery`, Shift-hold at launch, or repeated startup crashes
#![cfg_attr(all(windows, not(test)), windows_subsystem = "windows")]

mod boot_guard;
mod recovery;

use boot_guard::{
    AvailableCapabilities, BootGuardState, LaunchPlan, LaunchRequest, decide_launch_plan,
    read_user_preferences,
};
use cibyp_protocol::integrity::{
    apply_verified_node_deps_env, assert_no_reparse_or_symlink, ct_hex_eq, is_sealed_build,
    resolve_verified_node_deps, sanitize_command_env, verify_runtime_binary, verify_source_tree,
};
use recovery::{RecoveryAction, RecoveryContext, run_recovery_ui};
use serde_json::{Value, json};
use std::fs::{self, OpenOptions};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::Instant;

struct CliOptions {
    probe: bool,
    check: bool,
    version: bool,
    help: bool,
    recovery: bool,
    safe_mode: bool,
    tui: bool,
    code: bool,
    web: bool,
    frontend: Option<String>,
    engine: Option<String>,
    user_data: PathBuf,
    app_root: PathBuf,
    passthrough: Vec<String>,
}

fn parse_cli(args: &[String]) -> CliOptions {
    let mut probe = false;
    let mut check = false;
    let mut version = false;
    let mut help = false;
    let mut recovery = false;
    let mut safe_mode = false;
    let mut tui = false;
    let mut code = false;
    let mut web = false;
    let mut frontend = None;
    let mut engine = None;
    let mut user_data = std::env::var("CIBYP_USER_DATA")
        .ok()
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(default_user_data);
    let mut app_root = default_app_root();
    let mut passthrough = Vec::new();

    let mut i = 0;
    while i < args.len() {
        let a = args[i].as_str();
        if a == "--probe" {
            probe = true;
        } else if a == "--check" {
            check = true;
        } else if a == "--version" || a == "-v" {
            version = true;
        } else if a == "--help" || a == "-h" {
            help = true;
        } else if a == "--recovery" {
            recovery = true;
        } else if a == "--safe-mode" {
            safe_mode = true;
        } else if a == "--tui" {
            tui = true;
        } else if a == "--code" {
            code = true;
            tui = true;
        } else if a == "--web" || a == "--webui" {
            web = true;
        } else if let Some(val) = a.strip_prefix("--frontend=") {
            frontend = Some(val.to_owned());
        } else if a == "--frontend" && i + 1 < args.len() {
            i += 1;
            frontend = Some(args[i].clone());
        } else if let Some(val) = a.strip_prefix("--engine=") {
            engine = Some(val.to_owned());
        } else if a == "--engine" && i + 1 < args.len() {
            i += 1;
            engine = Some(args[i].clone());
        } else if let Some(val) = a.strip_prefix("--user-data=") {
            user_data = PathBuf::from(val);
        } else if (a == "--user-data" || a == "--data-dir") && i + 1 < args.len() {
            i += 1;
            user_data = PathBuf::from(&args[i]);
        } else if let Some(val) = a.strip_prefix("--root=") {
            app_root = PathBuf::from(val);
        } else if a == "--root" && i + 1 < args.len() {
            i += 1;
            app_root = PathBuf::from(&args[i]);
        } else {
            passthrough.push(args[i].clone());
        }
        i += 1;
    }

    CliOptions {
        probe,
        check,
        version,
        help,
        recovery,
        safe_mode,
        tui,
        code,
        web,
        frontend,
        engine,
        user_data,
        app_root,
        passthrough,
    }
}

fn default_user_data() -> PathBuf {
    #[cfg(windows)]
    {
        if let Ok(app) = std::env::var("APPDATA") {
            let primary = PathBuf::from(&app).join("could-i-be-your-partner");
            let ptr_file = primary.join(".cibyp-data-dir.json");
            if let Ok(raw) = fs::read_to_string(&ptr_file)
                && let Ok(v) = serde_json::from_str::<Value>(&raw)
                && let Some(dir) = v
                    .get("dir")
                    .or_else(|| v.get("userDataDir"))
                    .and_then(Value::as_str)
                && !dir.is_empty()
            {
                return PathBuf::from(dir);
            }
            let alt = PathBuf::from(&app).join("Could I Be Your Partner");
            for cand in [&primary, &alt] {
                if cand.join("data").join("settings.json").is_file()
                    || cand.join("settings.json").is_file()
                {
                    return cand.clone();
                }
            }
            if primary.exists() {
                return primary;
            }
            if alt.exists() {
                return alt;
            }
            return primary;
        }
        PathBuf::from(std::env::var("LOCALAPPDATA").unwrap_or_else(|_| ".".into())).join("CIBYP")
    }
    #[cfg(target_os = "macos")]
    {
        PathBuf::from(std::env::var("HOME").unwrap_or_else(|_| ".".into()))
            .join("Library")
            .join("Application Support")
            .join("could-i-be-your-partner")
    }
    #[cfg(all(not(windows), not(target_os = "macos")))]
    {
        PathBuf::from(std::env::var("HOME").unwrap_or_else(|_| ".".into()))
            .join(".config")
            .join("could-i-be-your-partner")
    }
}

fn default_app_root() -> PathBuf {
    if let Ok(exe) = std::env::current_exe()
        && let Some(dir) = exe.parent()
    {
        for rel in ["app", "../app.asar.unpacked", "../..", "../../.."] {
            let cand = dir.join(rel);
            if cand.join("integrity-manifest.json").is_file()
                || cand.join("package.json").is_file()
            {
                return cand.canonicalize().unwrap_or(cand);
            }
        }
    }
    std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."))
}

fn exe_dir() -> PathBuf {
    std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(Path::to_path_buf))
        .unwrap_or_else(|| PathBuf::from("."))
}

fn bin_name(base: &str) -> String {
    if cfg!(windows) {
        format!("{base}.exe")
    } else {
        base.to_owned()
    }
}

fn find_sibling_binary(base: &str, app_root: &Path, sealed: bool) -> Option<PathBuf> {
    let name = bin_name(base);
    let dir = exe_dir();
    let mut cands = vec![dir.join(&name)];
    if !sealed {
        cands.push(app_root.join("native/baby/target/release").join(&name));
        cands.push(app_root.join("native/baby/target/debug").join(&name));
        if base == "cibyp-gui" {
            cands.push(app_root.join("native/gui-v3/target/release").join(&name));
            cands.push(app_root.join("native/gui-v3/target/debug").join(&name));
        }
    }
    cands.into_iter().find(|p| p.is_file())
}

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

fn find_verified_managed_component(
    user_data: &Path,
    app_root: &Path,
    kind: &str,
) -> Option<PathBuf> {
    let lock_rel = if kind == "node" {
        "build/cli/node-runtime.json"
    } else {
        "build/cli/electron-runtime.json"
    };
    let lock_path = assert_no_reparse_or_symlink(&app_root.join(lock_rel), app_root).ok()?;
    let lock: Value = serde_json::from_str(&fs::read_to_string(lock_path).ok()?).ok()?;
    let version = lock.get("version")?.as_str()?;
    let key = target_key();
    let target = lock.pointer(&format!("/targets/{key}"))?;
    let expected_archive_sha = target.get("sha256").and_then(Value::as_str).unwrap_or("");
    let base = user_data.join("components").join(kind);
    let install_dir = base.join(version);
    let marker_path = install_dir.join("runtime.json");
    if !marker_path.is_file() {
        return None;
    }
    assert_no_reparse_or_symlink(&marker_path, &base).ok()?;
    let marker: Value = serde_json::from_str(&fs::read_to_string(marker_path).ok()?).ok()?;
    if marker.get("version").and_then(Value::as_str) != Some(version) {
        return None;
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
        return None;
    }
    let rel_exe = marker
        .get("executable")
        .and_then(Value::as_str)
        .or_else(|| target.get("executable").and_then(Value::as_str))
        .unwrap_or(if kind == "node" {
            if cfg!(windows) { "node.exe" } else { "bin/node" }
        } else if cfg!(windows) {
            "electron.exe"
        } else {
            "electron"
        });
    let bin_sha = marker.get("binarySha256").and_then(Value::as_str)?;
    if bin_sha.len() != 64 {
        return None;
    }
    verify_runtime_binary(&install_dir.join(rel_exe), bin_sha, &base).ok()
}

fn shift_key_held() -> bool {
    #[cfg(windows)]
    {
        use windows_sys::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState, VK_SHIFT};
        unsafe { (GetAsyncKeyState(VK_SHIFT as i32) as u16 & 0x8000) != 0 }
    }
    #[cfg(not(windows))]
    {
        false
    }
}

#[cfg(windows)]
fn attach_parent_console_if_needed() {
    use windows_sys::Win32::System::Console::{ATTACH_PARENT_PROCESS, AttachConsole};
    unsafe {
        let _ = AttachConsole(ATTACH_PARENT_PROCESS);
    }
}

fn probe_capabilities(user_data: &Path, app_root: &Path) -> (AvailableCapabilities, DiscoveredBins) {
    let sealed = is_sealed_build();
    let gui_v3 = find_sibling_binary("cibyp-gui", app_root, sealed);
    let rust_backend = find_sibling_binary("cibyp-backend-rs", app_root, sealed);
    let rust_tui = find_sibling_binary("cibyp-tui-rs", app_root, sealed);
    let node_bin = find_verified_managed_component(user_data, app_root, "node");
    let electron_bin = find_verified_managed_component(user_data, app_root, "electron");
    let node_deps = resolve_verified_node_deps(user_data, app_root).ok().flatten();
    let integrity = verify_source_tree(app_root, None);
    let (integrity_ok, integrity_error) = match integrity {
        Ok(_) => (true, String::new()),
        Err(e) => (false, e),
    };
    let caps = AvailableCapabilities {
        has_gui_v3: gui_v3.is_some(),
        has_rust_backend: rust_backend.is_some(),
        has_rust_tui: rust_tui.is_some(),
        has_verified_node: node_bin.is_some(),
        has_verified_node_deps: node_deps.is_some(),
        has_verified_electron: electron_bin.is_some(),
        integrity_ok,
        integrity_error,
        sealed,
    };
    let bins = DiscoveredBins {
        gui_v3,
        rust_backend,
        rust_tui,
        node_bin,
        electron_bin,
        node_deps,
    };
    (caps, bins)
}

struct DiscoveredBins {
    gui_v3: Option<PathBuf>,
    rust_backend: Option<PathBuf>,
    rust_tui: Option<PathBuf>,
    node_bin: Option<PathBuf>,
    electron_bin: Option<PathBuf>,
    node_deps: Option<PathBuf>,
}

fn open_boot_stderr_log(user_data: &Path) -> (Stdio, PathBuf) {
    let logs_dir = user_data.join("logs");
    let _ = fs::create_dir_all(&logs_dir);
    let log_path = logs_dir.join("boot-stderr.log");
    if let Ok(meta) = fs::metadata(&log_path)
        && meta.len() > 512 * 1024
    {
        let _ = fs::remove_file(&log_path);
    }
    let stdio = match OpenOptions::new().create(true).append(true).open(&log_path) {
        Ok(file) => Stdio::from(file),
        Err(_) => Stdio::null(),
    };
    (stdio, log_path)
}

fn read_error_tail(log_path: &Path) -> String {
    let Ok(raw) = fs::read_to_string(log_path) else {
        return String::new();
    };
    let lines: Vec<&str> = raw.lines().rev().take(6).collect();
    lines.into_iter().rev().collect::<Vec<_>>().join(" | ")
}

fn spawn_plan(
    plan: &LaunchPlan,
    cli: &CliOptions,
    bins: &DiscoveredBins,
) -> Result<(i32, u64, String), String> {
    let sealed = is_sealed_build();
    let interactive_tty = plan.frontend == "tui";
    let (stderr_stdio, stderr_log) = if interactive_tty {
        (Stdio::inherit(), cli.user_data.join("logs").join("boot-stderr.log"))
    } else {
        open_boot_stderr_log(&cli.user_data)
    };

    let mut cmd = match plan.frontend.as_str() {
        "v3" => {
            let gui = bins
                .gui_v3
                .as_ref()
                .ok_or("Missing cibyp-gui executable")?;
            let mut c = Command::new(gui);
            sanitize_command_env(&mut c, sealed);
            c.current_dir(&cli.app_root)
                .env("CIBYP_USER_DATA", &cli.user_data)
                .env("CIBYP_BACKEND_ENGINE", &plan.engine)
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(stderr_stdio);
            if plan.safe_mode {
                c.env("CIBYP_SAFE_MODE", "1");
            }
            for arg in &cli.passthrough {
                c.arg(arg);
            }
            c
        }
        "v1" | "v2" => {
            let electron = bins
                .electron_bin
                .as_ref()
                .ok_or("Missing verified Electron executable")?;
            let mut c = Command::new(electron);
            sanitize_command_env(&mut c, sealed);
            if let Some(ref nm) = bins.node_deps {
                apply_verified_node_deps_env(&mut c, &cli.app_root, nm);
            }
            c.current_dir(&cli.app_root)
                .arg(&cli.app_root)
                .arg(format!("--frontend={}", plan.frontend))
                .env("CIBYP_USER_DATA", &cli.user_data)
                .env("CIBYP_BACKEND_ENGINE", &plan.engine)
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(stderr_stdio);
            if plan.safe_mode {
                c.env("CIBYP_SAFE_MODE", "1");
            }
            for arg in &cli.passthrough {
                c.arg(arg);
            }
            c
        }
        "web" => {
            if plan.engine == "node"
                && let Some(ref node) = bins.node_bin
            {
                let mut c = Command::new(node);
                sanitize_command_env(&mut c, sealed);
                if let Some(ref nm) = bins.node_deps {
                    apply_verified_node_deps_env(&mut c, &cli.app_root, nm);
                }
                c.current_dir(&cli.app_root)
                    .arg("--optimize-for-size")
                    .arg("--no-sparkplug")
                    .arg(cli.app_root.join("src/tui/node-entry.js"))
                    .arg("--headless")
                    .arg("--backend-owner")
                    .arg("--web")
                    .env("CIBYP_USER_DATA", &cli.user_data)
                    .stdin(Stdio::inherit())
                    .stdout(Stdio::inherit())
                    .stderr(Stdio::inherit());
                for arg in &cli.passthrough {
                    c.arg(arg);
                }
                c
            } else {
                let backend = bins
                    .rust_backend
                    .as_ref()
                    .ok_or("Missing cibyp-backend-rs executable")?;
                let mut c = Command::new(backend);
                sanitize_command_env(&mut c, sealed);
                c.current_dir(&cli.app_root)
                    .arg("--desktop-owner")
                    .arg("--web")
                    .arg("--user-data")
                    .arg(&cli.user_data)
                    .arg("--root")
                    .arg(&cli.app_root)
                    .stdin(Stdio::inherit())
                    .stdout(Stdio::inherit())
                    .stderr(Stdio::inherit());
                for arg in &cli.passthrough {
                    c.arg(arg);
                }
                c
            }
        }
        _ => {
            // "tui"
            if plan.engine == "node"
                && let Some(ref node) = bins.node_bin
            {
                let mut c = Command::new(node);
                sanitize_command_env(&mut c, sealed);
                if let Some(ref nm) = bins.node_deps {
                    apply_verified_node_deps_env(&mut c, &cli.app_root, nm);
                }
                c.current_dir(&cli.app_root)
                    .arg("--optimize-for-size")
                    .arg("--no-sparkplug")
                    .arg(cli.app_root.join("src/tui/node-entry.js"))
                    .arg("--tui")
                    .env("CIBYP_USER_DATA", &cli.user_data)
                    .stdin(Stdio::inherit())
                    .stdout(Stdio::inherit())
                    .stderr(Stdio::inherit());
                if cli.code {
                    c.arg("--mode=code");
                }
                for arg in &cli.passthrough {
                    c.arg(arg);
                }
                c
            } else {
                let tui_bin = bins
                    .rust_tui
                    .as_ref()
                    .ok_or("Missing cibyp-tui-rs executable")?;
                let mut c = Command::new(tui_bin);
                sanitize_command_env(&mut c, sealed);
                c.env("CIBYP_USER_DATA", &cli.user_data)
                    .stdin(Stdio::inherit())
                    .stdout(Stdio::inherit())
                    .stderr(Stdio::inherit());
                if cli.code {
                    c.arg("--mode=code");
                }
                for arg in &cli.passthrough {
                    c.arg(arg);
                }
                c
            }
        }
    };

    let started = Instant::now();
    let status = cmd
        .status()
        .map_err(|e| format!("Failed launching {} ({}): {e}", plan.frontend, plan.engine))?;
    let duration_ms = started.elapsed().as_millis() as u64;
    let code = status.code().unwrap_or(1);
    let err_tail = if code != 0 && !interactive_tty {
        read_error_tail(&stderr_log)
    } else {
        String::new()
    };
    Ok((code, duration_ms, err_tail))
}

fn main() {
    let raw_args: Vec<String> = std::env::args().skip(1).collect();
    let cli = parse_cli(&raw_args);

    #[cfg(windows)]
    if cli.help || cli.version || cli.tui || cli.web {
        attach_parent_console_if_needed();
    }

    if cli.version {
        println!("{}", env!("CARGO_PKG_VERSION"));
        return;
    }

    if cli.help {
        println!(
            "Could I Be Your Partner Native Launcher v{}\n\n\
             Usage: cibyp [OPTIONS]\n\
               --recovery            Open Boot Guard & Recovery dialog\n\
               --safe-mode           Launch directly in Safe Mode (Rust + V3/TUI)\n\
               --frontend=v3|v2|v1|tui  Override target frontend\n\
               --engine=rust|node    Override target backend engine\n\
               --tui | --code        Launch terminal interface\n\
               --web                 Launch WebUI backend server\n\
               --probe               Print JSON capabilities and launch plan\n\
               --recovery --check    Run non-interactive recovery diagnostics",
            env!("CARGO_PKG_VERSION")
        );
        return;
    }

    let (caps, bins) = probe_capabilities(&cli.user_data, &cli.app_root);
    let mut guard = BootGuardState::load(&cli.user_data);
    let (pref_fe, pref_eng) = read_user_preferences(&cli.user_data);
    let req = LaunchRequest {
        cli_frontend: cli.frontend.clone(),
        cli_engine: cli.engine.clone(),
        force_recovery: cli.recovery,
        shift_held: !cli.probe && !cli.check && shift_key_held(),
        safe_mode: cli.safe_mode,
        tui_mode: cli.tui,
        code_mode: cli.code,
        web_mode: cli.web,
    };
    let mut plan = decide_launch_plan(&req, &guard, &caps, &pref_fe, &pref_eng);

    if cli.probe || (cli.recovery && cli.check) {
        println!(
            "{}",
            json!({
                "ok": true,
                "kind": "cibyp-launcher",
                "version": env!("CARGO_PKG_VERSION"),
                "sealed": caps.sealed,
                "appRoot": cli.app_root,
                "userData": cli.user_data,
                "capabilities": caps,
                "bootGuard": guard,
                "plan": plan,
            })
        );
        return;
    }

    if plan.open_recovery {
        let ctx = RecoveryContext {
            user_data: &cli.user_data,
            app_root: &cli.app_root,
            reason: &plan.recovery_reason,
            guard: &guard,
            caps: &caps,
        };
        match run_recovery_ui(&ctx) {
            RecoveryAction::SafeModeLaunch => {
                let (caps2, bins2) = probe_capabilities(&cli.user_data, &cli.app_root);
                let safe_req = LaunchRequest {
                    safe_mode: true,
                    ..LaunchRequest::default()
                };
                let guard2 = BootGuardState::load(&cli.user_data);
                let safe_plan = decide_launch_plan(&safe_req, &guard2, &caps2, "v3", "rust");
                let _ = spawn_plan(&safe_plan, &cli, &bins2);
                return;
            }
            RecoveryAction::RetryNormal => {
                let (caps2, _) = probe_capabilities(&cli.user_data, &cli.app_root);
                guard = BootGuardState::load(&cli.user_data);
                let (fe2, eng2) = read_user_preferences(&cli.user_data);
                let retry_req = LaunchRequest {
                    cli_frontend: cli.frontend.clone(),
                    cli_engine: cli.engine.clone(),
                    tui_mode: cli.tui,
                    code_mode: cli.code,
                    web_mode: cli.web,
                    ..LaunchRequest::default()
                };
                plan = decide_launch_plan(&retry_req, &guard, &caps2, &fe2, &eng2);
            }
            _ => return,
        }
    }

    guard.record_attempt(&plan.frontend, &plan.engine, plan.safe_mode);
    let _ = guard.save(&cli.user_data);

    match spawn_plan(&plan, &cli, &bins) {
        Ok((code, duration_ms, err_tail)) => {
            guard.record_outcome(code, duration_ms, err_tail);
            let _ = guard.save(&cli.user_data);
            if code != 0
                && duration_ms < boot_guard::HEALTHY_UPTIME_MS
                && !plan.safe_mode
                && !cli.tui
                && !cli.web
            {
                // Immediate safe fallback once before escalating to Recovery.
                let safe_req = LaunchRequest {
                    safe_mode: true,
                    ..LaunchRequest::default()
                };
                let safe_plan = decide_launch_plan(&safe_req, &guard, &caps, "v3", "rust");
                if (safe_plan.frontend != plan.frontend || safe_plan.engine != plan.engine)
                    && let Ok((fb_code, fb_dur, fb_err)) = spawn_plan(&safe_plan, &cli, &bins)
                {
                    guard.record_outcome(fb_code, fb_dur, fb_err);
                    let _ = guard.save(&cli.user_data);
                    if fb_code == 0 || fb_dur >= boot_guard::HEALTHY_UPTIME_MS {
                        return;
                    }
                }
                let reason = format!(
                    "Application crashed shortly after startup (code={code}, {}ms)",
                    duration_ms
                );
                let ctx = RecoveryContext {
                    user_data: &cli.user_data,
                    app_root: &cli.app_root,
                    reason: &reason,
                    guard: &guard,
                    caps: &caps,
                };
                if matches!(run_recovery_ui(&ctx), RecoveryAction::SafeModeLaunch) {
                    let _ = spawn_plan(&safe_plan, &cli, &bins);
                }
                std::process::exit(code);
            }
            if code != 0 {
                std::process::exit(code);
            }
        }
        Err(err) => {
            guard.record_outcome(1, 0, err.clone());
            let _ = guard.save(&cli.user_data);
            if !cli.tui && !cli.web {
                let ctx = RecoveryContext {
                    user_data: &cli.user_data,
                    app_root: &cli.app_root,
                    reason: &err,
                    guard: &guard,
                    caps: &caps,
                };
                let _ = run_recovery_ui(&ctx);
            } else {
                eprintln!("[cibyp] {err}");
            }
            std::process::exit(1);
        }
    }
}
