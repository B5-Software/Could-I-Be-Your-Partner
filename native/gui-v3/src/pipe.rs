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

fn preferred_backend_engine() -> String {
    if let Ok(env_eng) = std::env::var("CIBYP_BACKEND_ENGINE") {
        let lower = env_eng.trim().to_ascii_lowercase();
        if matches!(lower.as_str(), "rust" | "rs" | "baby") {
            return "rust".into();
        }
        if matches!(lower.as_str(), "node" | "nodejs" | "full") {
            return "node".into();
        }
    }
    let user_data = assets::resolve_user_data_dir();
    for cand in [
        user_data.join("data").join("settings.json"),
        user_data.join("settings.json"),
    ] {
        if let Ok(raw) = std::fs::read_to_string(&cand)
            && let Ok(parsed) = serde_json::from_str::<Value>(&raw)
            && let Some(eng) = parsed.pointer("/runtime/backendEngine").and_then(Value::as_str)
        {
            let lower = eng.trim().to_ascii_lowercase();
            if matches!(lower.as_str(), "rust" | "rs" | "baby") {
                return "rust".into();
            }
            return "node".into();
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
    ] {
        cmd.env_remove(key);
    }
    if sealed {
        for key in ["CIBYP_NODE_BIN", "CIBYP_ELECTRON_EXECUTABLE", "CIBYP_RUST_BACKEND_BIN"] {
            cmd.env_remove(key);
        }
    }
}

impl Pipe {
    pub fn connect(window: HWND, session: &str, index_only: bool, log_dir: Option<&Path>) -> std::io::Result<Self> {
        let destination = window as usize;
        let root = assets::root()?;
        let stderr = match log_dir {
            Some(profile) => Stdio::from(
                OpenOptions::new()
                    .create(true)
                    .append(true)
                    .open(profile.join("v3-backend.log"))?,
            ),
            None => Stdio::null(),
        };
        let sealed = option_env!("CIBYP_INTEGRITY_ROOT_SHA256").is_some();
        let node = assets::find_node(&root);
        let node_available = !node.is_empty() && (is_regular_non_reparse_file(Path::new(&node)) || !sealed);
        let rs_bin = find_rust_backend_binary(&root, sealed);
        // The index-only reader belongs to Node. A Rust profile needs the live
        // bridge even in the hidden startup test, so it exercises the real handshake.
        let use_rust = preferred_backend_engine() == "rust" || (!index_only && !node_available);
        let mut cmd = if use_rust
            && let Some(rs_bin) = rs_bin
        {
            let mut c = Command::new(rs_bin);
            sanitize_node_env(&mut c, sealed);
            let ud = assets::resolve_user_data_dir();
            c.current_dir(&root)
                .arg("--v3-bridge")
                .arg("--root")
                .arg(&root)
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
        } else {
            // In sealed slim installs, require Rust verifier to verify BOTH source integrity
            // AND the Node binary before spawning Node.
            if sealed {
                let rs_check = rs_bin.ok_or_else(|| {
                    std::io::Error::new(
                        std::io::ErrorKind::PermissionDenied,
                        "Sealed install missing cibyp-backend-rs.exe verifier; refusing to launch Node",
                    )
                })?;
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
                    .stderr(Stdio::null());
                let status = check_cmd.status()?;
                if !status.success() {
                    return Err(std::io::Error::new(
                        std::io::ErrorKind::PermissionDenied,
                        "Installed Node source or runtime failed integrity verification; refusing to launch Node",
                    ));
                }
            }
            let mut c = Command::new(node);
            sanitize_node_env(&mut c, sealed);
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
        if let Ok(exe) = std::env::current_exe()
            && let Some(exe_dir) = exe.parent()
            && let Ok(unpacked) = exe_dir.join("../app.asar.unpacked").canonicalize()
            && root == unpacked
            && std::env::var_os("CIBYP_PACKAGED_RESOURCES").is_none()
            && let Some(res_dir) = exe_dir.parent()
        {
            cmd.env("CIBYP_PACKAGED_RESOURCES", res_dir);
        }
        let mut child = cmd.spawn()?;
        let (output, rx) = sync_channel::<Value>(64);
        let (tx, input) = sync_channel(128);
        let (done_tx, writer_done) = sync_channel::<()>(1);
        let out = child.stdout.take().unwrap();
        let mut writer = child.stdin.take().unwrap();
        thread::spawn(move || {
            for data in rx {
                if writeln!(writer, "{data}").is_err() {
                    break;
                }
            }
            drop(writer);
            let _ = done_tx.send(());
        });
        thread::spawn(move || {
            let post = |frame| {
                tx.send(frame).is_ok()
                    && unsafe { PostMessageW(destination as HWND, EVENT, 0, 0) != 0 }
            };
            for line in BufReader::new(out).lines().map_while(Result::ok) {
                if let Ok(frame) = serde_json::from_str::<Frame>(&line)
                    && !frame.kind.is_empty()
                    && !post(frame)
                {
                    break;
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
