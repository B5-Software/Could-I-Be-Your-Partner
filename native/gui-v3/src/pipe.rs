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
    output: SyncSender<Value>,
    pub child: std::process::Child,
}

impl Pipe {
    pub fn connect(window: HWND, session: &str, log_dir: Option<&Path>) -> std::io::Result<Self> {
        let destination = window as usize;
        let root = assets::root()?;
        let node = assets::find_node();
        let stderr = match log_dir {
            Some(profile) => Stdio::from(
                OpenOptions::new()
                    .create(true)
                    .append(true)
                    .open(profile.join("v3-backend.log"))?,
            ),
            None => Stdio::null(),
        };
        let mut cmd = Command::new(node);
        cmd.current_dir(&root)
            .arg("src/gui-v3/bridge.cjs")
            .arg(if session.is_empty() {
                "--index"
            } else {
                session
            })
            .env_remove("ELECTRON_RUN_AS_NODE")
            .creation_flags(0x08000000)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(stderr);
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
        let out = child.stdout.take().unwrap();
        let mut writer = child.stdin.take().unwrap();
        thread::spawn(move || {
            for data in rx {
                if writeln!(writer, "{data}").is_err() {
                    break;
                }
            }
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
            output,
            child,
        })
    }

    pub fn send(&self, cmd: Value) -> bool {
        self.output.try_send(cmd).is_ok()
    }
}
