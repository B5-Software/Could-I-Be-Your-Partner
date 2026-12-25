// SPDX-License-Identifier: GPL-3.0-or-later
//! Bounded JSONL pipe used by on-demand raw COM WebView2 child surface windows.
use crate::{assets, paint::wide};
use serde_json::{Value, json};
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

pub const WAKE: u32 = WM_APP + 31;

pub enum Frame {
    Surface(String, Vec<u16>),
    Host(Value),
    Closed,
}

pub struct Link {
    pub input: Receiver<Frame>,
    pub tx: SyncSender<String>,
}

pub fn wake(window: usize, event: u32) {
    unsafe {
        PostMessageW(window as HWND, event, 0, 0);
    }
}

impl Link {
    pub fn start_surface(
        hwnd: HWND,
        root: &Path,
        page: &str,
        test_dir: Option<&Path>,
    ) -> std::io::Result<Self> {
        let destination = hwnd as usize;
        let clean_root = assets::strip_verbatim_prefix(root);
        let node = assets::find_node(&clean_root);
        let node_deps =
            assets::find_verified_node_deps(&clean_root).map(|p| assets::strip_verbatim_prefix(&p));
        let log = match test_dir {
            Some(profile) => Stdio::from(
                OpenOptions::new()
                    .create(true)
                    .append(true)
                    .open(profile.join("v3-surface.log"))?,
            ),
            None => Stdio::null(),
        };
        let mut process = Command::new(node);
        process
            .current_dir(&clean_root)
            .arg("--optimize-for-size")
            .arg("--no-sparkplug")
            .arg("src/gui-v3/desktop.cjs")
            .arg("--surface")
            .arg(page)
            .env("CIBYP_USER_DATA", assets::resolve_user_data_dir())
            .env_remove("ELECTRON_RUN_AS_NODE")
            .env_remove("NODE_OPTIONS")
            .env_remove("NODE_PATH")
            .env_remove("CIBYP_VERIFIED_NODE_MODULES")
            .env_remove("CIBYP_V3_SESSION")
            .creation_flags(0x08000000)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(log);
        if let Some(ref nm_dir) = node_deps
            && nm_dir != &clean_root.join("node_modules")
        {
            process.env("NODE_PATH", nm_dir);
            process.env("CIBYP_VERIFIED_NODE_MODULES", nm_dir);
        }
        if std::env::var_os("CIBYP_PACKAGED_RESOURCES").is_none()
            && let Some(res_dir) = assets::packaged_resources_dir(&clean_root)
        {
            process.env("CIBYP_PACKAGED_RESOURCES", res_dir);
        }
        let mut child = process.spawn()?;
        let (tx, output) = sync_channel::<String>(128);
        let (incoming, input) = sync_channel(48);
        let out = child.stdout.take().unwrap();
        let mut writer = child.stdin.take().unwrap();
        thread::spawn(move || {
            for data in output {
                if writeln!(writer, "{data}").is_err() {
                    break;
                }
            }
        });
        thread::spawn(move || {
            for line in BufReader::new(out).lines().map_while(Result::ok) {
                let frame = if let Some(cmd) = line.strip_prefix('!') {
                    let Ok(data) = serde_json::from_str(cmd) else {
                        continue;
                    };
                    Frame::Host(data)
                } else if let Some((p, message)) =
                    line.strip_prefix('@').and_then(|s| s.split_once('|'))
                {
                    if p != "*" && !assets::is_surface(p) {
                        continue;
                    }
                    Frame::Surface(p.into(), wide(message))
                } else {
                    continue;
                };
                if incoming.send(frame).is_err() {
                    break;
                }
                wake(destination, WAKE);
            }
            if incoming.send(Frame::Closed).is_ok() {
                wake(destination, WAKE);
            }
            let _ = child.wait();
        });
        Ok(Self { input, tx })
    }

    pub fn reply(tx: &SyncSender<String>, request: &Value, result: Value) {
        let message = format!(
            "!{}",
            json!({"nativeId": request["nativeId"], "result": result})
        );
        let _ = tx.try_send(message);
    }

    pub fn notify_host(tx: &SyncSender<String>, event: Value) {
        let _ = tx.try_send(format!("!{event}"));
    }
}
