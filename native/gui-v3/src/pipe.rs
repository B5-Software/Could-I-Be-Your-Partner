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

impl Pipe {
    pub fn connect(window: HWND, session: &str, index_only: bool, log_dir: Option<&Path>) -> std::io::Result<Self> {
        let destination = window as usize;
        let root = assets::root()?;
        let node = assets::find_node(&root);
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
