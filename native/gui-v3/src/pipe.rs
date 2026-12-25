// SPDX-License-Identifier: GPL-3.0-or-later
//! Bounded duplex transport for the pure-Rust V3 main window.
//! Parsing, serialization and IO never run on the UI thread.
use crate::{assets, state::Frame};
use serde_json::Value;
use std::{
    fs::OpenOptions,
    io::{BufRead, BufReader, Write},
    os::windows::process::CommandExt,
    path::Path,
    process::{Command, Stdio},
    sync::mpsc::{Receiver, SyncSender, sync_channel},
    thread,
};
use windows_sys::Win32::{
    Foundation::HWND,
    UI::WindowsAndMessaging::{PostMessageW, WM_APP},
};

pub const EVENT: u32 = WM_APP + 1;

pub struct Pipe {
    pub input: Receiver<Frame>,
    output: Option<SyncSender<Value>>,
    writer_done: Receiver<()>,
    pub child: std::process::Child,
}

fn normalize_engine_str(raw: &str) -> Option<&'static str> {
    let lower = raw.trim().to_ascii_lowercase();
    if matches!(lower.as_str(), "rust" | "rs" | "baby") {
        Some("rust")
    } else if matches!(lower.as_str(), "node" | "nodejs" | "full") {
        Some("node")
    } else {
        None
    }
}

fn preferred_backend_engine(engine_override: Option<&str>) -> String {
    if let Some(ov) = engine_override.and_then(normalize_engine_str) {
        return ov.into();
    }
    if let Ok(env_eng) = std::env::var("CIBYP_BACKEND_ENGINE")
        && let Some(norm) = normalize_engine_str(&env_eng)
    {
        return norm.into();
    }
    let user_data = assets::resolve_user_data_dir();
    for cand in [
        user_data.join("data").join("settings.json"),
        user_data.join("settings.json"),
    ] {
        if let Ok(raw) = std::fs::read_to_string(&cand)
            && let Ok(parsed) = serde_json::from_str::<Value>(&raw)
            && let Some(eng) = parsed.pointer("/runtime/backendEngine").and_then(Value::as_str)
            && let Some(norm) = normalize_engine_str(eng)
        {
            return norm.into();
        }
    }
    "node".into()
}

fn is_regular_non_reparse_file(path: &Path) -> bool {
    let Ok(meta) = std::fs::symlink_metadata(path) else {
        return false;
    };
    if meta.file_type().is_symlink() || !meta.is_file() {
        return false;
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x0400;
        if (meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT) != 0 {
            return false;
        }
    }
    true
}

fn find_rust_backend_binary(root: &Path, sealed: bool) -> Option<std::path::PathBuf> {
    if !sealed
        && let Some(env_bin) = std::env::var_os("CIBYP_RUST_BACKEND_BIN")
    {
        let p = std::path::PathBuf::from(env_bin);
        if is_regular_non_reparse_file(&p) {
            return Some(p);
        }
    }
    let arch = if cfg!(target_arch = "aarch64") { "arm64" } else { "x64" };
    let exe = "cibyp-backend-rs.exe";
    let mut cands = Vec::new();
    if let Ok(cur) = std::env::current_exe()
        && let Some(dir) = cur.parent()
    {
        cands.push(dir.join(exe));
        cands.push(dir.join("../rust-core").join(exe));
    }
    if !sealed {
        cands.push(root.join("dist").join("rust-core").join(exe));
        cands.push(root.join("assets").join("rust-backend").join(format!("win-{arch}")).join(exe));
        cands.push(root.join("native").join("baby").join("target").join("release").join(exe));
        cands.push(root.join("native").join("baby").join("target").join("debug").join(exe));
    }
    cands.into_iter().find(|p| is_regular_non_reparse_file(p))
}

fn sanitize_node_env(cmd: &mut Command, sealed: bool) {
    for key in [
        "NODE_OPTIONS",
        "NODE_PATH",
        "NODE_REDIRECT_WARNINGS",
        "NODE_REPL_HISTORY",
        "NODE_EXTRA_CA_CERTS",
        "ELECTRON_RUN_AS_NODE",
        "LD_PRELOAD",
        "LD_LIBRARY_PATH",
        "DYLD_INSERT_LIBRARIES",
        "PYTHONPATH",
        "CIBYP_VERIFIED_NODE_MODULES",
    ] {
        cmd.env_remove(key);
    }
    if sealed {
        for key in ["CIBYP_NODE_BIN", "CIBYP_ELECTRON_EXECUTABLE", "CIBYP_RUST_BACKEND_BIN"] {
            cmd.env_remove(key);
        }
    }
}

fn build_rust_bridge_cmd(
    rs_bin: &Path,
    root: &Path,
    session: &str,
    sealed: bool,
    stderr: Stdio,
) -> Command {
    let mut c = Command::new(rs_bin);
    sanitize_node_env(&mut c, sealed);
    let ud = assets::resolve_user_data_dir();
    c.current_dir(root)
        .arg("--v3-bridge")
        .arg("--root")
        .arg(root)
        .arg("--user-data")
        .arg(&ud)
        .creation_flags(0x08000000)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(stderr);
    if !session.is_empty() {
        c.env("CIBYP_V3_SESSION", session);
    }
    c
}

fn open_bridge_stderr(log_dir: Option<&Path>) -> std::io::Result<Stdio> {
    let path = match log_dir {
        Some(profile) => profile.join("v3-backend.log"),
        None => {
            let logs = assets::resolve_user_data_dir().join("logs");
            let _ = std::fs::create_dir_all(&logs);
            let p = logs.join("v3-backend.log");
            if let Ok(meta) = std::fs::metadata(&p)
                && meta.len() > 512 * 1024
            {
                let _ = std::fs::remove_file(&p);
            }
            p
        }
    };
    match OpenOptions::new().create(true).append(true).open(path) {
        Ok(file) => Ok(Stdio::from(file)),
        Err(_) => Ok(Stdio::null()),
    }
}

impl Pipe {
    pub fn connect(
        window: HWND,
        session: &str,
        index_only: bool,
        log_dir: Option<&Path>,
        engine_override: Option<&str>,
    ) -> std::io::Result<Self> {
        let destination = window as usize;
        let root = assets::strip_verbatim_prefix(&assets::root()?);
        let stderr = open_bridge_stderr(log_dir)?;
        let sealed = option_env!("CIBYP_INTEGRITY_ROOT_SHA256").is_some();
        let node = assets::find_node(&root);
        let node_deps =
            assets::find_verified_node_deps(&root).map(|p| assets::strip_verbatim_prefix(&p));
        let node_available = !node.is_empty()
            && (is_regular_non_reparse_file(Path::new(&node)) || !sealed)
            && node_deps.is_some();
        let rs_bin = find_rust_backend_binary(&root, sealed);
        // The index-only reader belongs to Node. A Rust profile needs the live
        // bridge even in the hidden startup test, so it exercises the real handshake.
        let mut use_rust =
            preferred_backend_engine(engine_override) == "rust" || (!index_only && !node_available);
        if !use_rust && sealed && let Some(ref rs_check) = rs_bin {
            let mut check_cmd = Command::new(rs_check);
            sanitize_node_env(&mut check_cmd, true);
            check_cmd
                .arg("--verify-integrity")
                .arg("--root")
                .arg(&root)
                .arg("--verify-node")
                .arg(&node)
                .arg("--user-data")
                .arg(assets::resolve_user_data_dir())
                .creation_flags(0x08000000)
                .stdout(Stdio::null())
                .stderr(open_bridge_stderr(log_dir).unwrap_or_else(|_| Stdio::null()));
            let ok = check_cmd.status().is_ok_and(|s| s.success());
            if !ok {
                // Auto-fallback to sealed Rust bridge instead of hard-crashing V3 UI on Node tamper/missing runtime.
                if !index_only {
                    use_rust = true;
                } else {
                    return Err(std::io::Error::new(
                        std::io::ErrorKind::PermissionDenied,
                        "Installed Node source or runtime failed integrity verification; refusing to launch Node",
                    ));
                }
            }
        }
        let mut cmd = if use_rust
            && let Some(ref rs_bin) = rs_bin
        {
            build_rust_bridge_cmd(rs_bin, &root, session, sealed, stderr)
        } else {
            if sealed && rs_bin.is_none() {
                return Err(std::io::Error::new(
                    std::io::ErrorKind::PermissionDenied,
                    "Sealed install missing cibyp-backend-rs.exe verifier; refusing to launch Node",
                ));
            }
            let mut c = Command::new(&node);
            sanitize_node_env(&mut c, sealed);
            c.env("CIBYP_USER_DATA", assets::resolve_user_data_dir());
            if let Some(ref nm_dir) = node_deps
                && nm_dir != &root.join("node_modules")
            {
                c.env("NODE_PATH", nm_dir);
                c.env("CIBYP_VERIFIED_NODE_MODULES", nm_dir);
            }
            c.current_dir(&root)
                .arg("--optimize-for-size")
                .arg("--no-sparkplug")
                .arg("src/gui-v3/bridge.cjs")
                .arg(if !session.is_empty() {
                    session
                } else if index_only {
                    "--index"
                } else {
                    "--live"
                })
                .creation_flags(0x08000000)
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .stderr(stderr);
            c
        };
        if std::env::var_os("CIBYP_PACKAGED_RESOURCES").is_none()
            && let Some(res_dir) = assets::packaged_resources_dir(&root)
        {
            cmd.env("CIBYP_PACKAGED_RESOURCES", res_dir);
        }
        let mut child = match cmd.spawn() {
            Ok(ch) => ch,
            Err(err) if !use_rust && !index_only && rs_bin.is_some() => {
                // Automatic Node -> Rust fallback if Node spawn fails.
                let fallback_stderr = open_bridge_stderr(log_dir).unwrap_or_else(|_| Stdio::null());
                let mut fb = build_rust_bridge_cmd(
                    rs_bin.as_ref().unwrap(),
                    &root,
                    session,
                    sealed,
                    fallback_stderr,
                );
                fb.spawn().map_err(|_| err)?
            }
            Err(err) => return Err(err),
        };
        let (output, rx) = sync_channel::<Value>(64);
        let (tx, input) = sync_channel(128);
        let (done_tx, writer_done) = sync_channel::<()>(1);
        let out = child.stdout.take().unwrap();
        let writer = child.stdin.take().unwrap();
        let fallback_info = if !use_rust && !index_only {
            rs_bin.map(|p| (p, root.clone(), session.to_owned(), sealed, log_dir.map(Path::to_path_buf)))
        } else {
            None
        };
        let (fb_tx, fb_rx) = sync_channel::<std::process::ChildStdin>(1);
        thread::spawn(move || {
            let mut active_writer = Some(writer);
            for data in rx {
                if let Ok(new_writer) = fb_rx.try_recv() {
                    active_writer = Some(new_writer);
                }
                if let Some(ref mut w) = active_writer
                    && writeln!(w, "{data}").is_err()
                {
                    if let Ok(new_writer) = fb_rx.recv_timeout(std::time::Duration::from_millis(400)) {
                        active_writer = Some(new_writer);
                        if let Some(ref mut nw) = active_writer {
                            let _ = writeln!(nw, "{data}");
                        }
                    } else {
                        break;
                    }
                }
            }
            drop(active_writer);
            let _ = done_tx.send(());
        });
        thread::spawn(move || {
            let post = |frame| {
                tx.send(frame).is_ok()
                    && unsafe { PostMessageW(destination as HWND, EVENT, 0, 0) != 0 }
            };
            let mut got_any_frame = false;
            for line in BufReader::new(out).lines().map_while(Result::ok) {
                if let Ok(frame) = serde_json::from_str::<Frame>(&line)
                    && !frame.kind.is_empty()
                {
                    got_any_frame = true;
                    if !post(frame) {
                        return;
                    }
                }
            }
            // If Node bridge exited prematurely before emitting any frame (e.g. broken Node/deps),
            // seamlessly fail over to the pure-Rust V3 bridge in the same live window!
            if !got_any_frame
                && let Some((fb_bin, fb_root, fb_session, fb_sealed, fb_log_dir)) = fallback_info
            {
                let fb_stderr =
                    open_bridge_stderr(fb_log_dir.as_deref()).unwrap_or_else(|_| Stdio::null());
                let mut fb_cmd =
                    build_rust_bridge_cmd(&fb_bin, &fb_root, &fb_session, fb_sealed, fb_stderr);
                if let Ok(mut fb_child) = fb_cmd.spawn()
                    && let (Some(fb_out), Some(fb_in)) =
                        (fb_child.stdout.take(), fb_child.stdin.take())
                {
                    let _ = fb_tx.send(fb_in);
                    for line in BufReader::new(fb_out).lines().map_while(Result::ok) {
                        if let Ok(frame) = serde_json::from_str::<Frame>(&line)
                            && !frame.kind.is_empty()
                            && !post(frame)
                        {
                            let _ = fb_child.kill();
                            return;
                        }
                    }
                    let _ = fb_child.wait();
                }
            }
            let _ = post(Frame {
                kind: "closed".into(),
                ..Default::default()
            });
        });
        Ok(Self {
            input,
            output: Some(output),
            writer_done,
            child,
        })
    }

    pub fn send(&self, cmd: Value) -> bool {
        self.output.as_ref().is_some_and(|tx| tx.try_send(cmd).is_ok())
    }

    pub fn flush_and_close(mut self) {
        self.output.take();
        let _ = self.writer_done.recv_timeout(std::time::Duration::from_millis(250));
    }
}
