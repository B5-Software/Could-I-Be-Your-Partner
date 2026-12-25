// SPDX-License-Identifier: GPL-3.0-or-later
//! Interactive persistent terminal sessions for the Rust backend.
//! - Windows: Real Win32 ConPTY (`CreatePseudoConsole` / `ResizePseudoConsole` / `ClosePseudoConsole`)
//!   with `CREATE_NO_WINDOW` (zero popup console windows, full VT100/ANSI colors, real-time echo,
//!   Tab completion, arrow keys, Ctrl+C, and dynamic resize).
//! - Unix: Interactive shell sessions with streaming stdout/stderr.
use cibyp_baby_core::agent::AgentRuntime;
use cibyp_baby_core::proxy::ProxyConfig;
use cibyp_protocol::logging;
use serde_json::{Value, json};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use tokio::sync::Mutex;

const HISTORY_MAX_BYTES: usize = 128 * 1024;

#[cfg(windows)]
mod conpty {
    use std::collections::BTreeMap;
    use std::ffi::c_void;
    use std::os::windows::ffi::OsStrExt;
    use std::path::Path;
    use std::ptr::{null, null_mut};
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::{Arc, Mutex};
    use windows_sys::Win32::Foundation::{CloseHandle, HANDLE, INVALID_HANDLE_VALUE, S_OK};
    use windows_sys::Win32::System::Console::{
        COORD, ClosePseudoConsole, CreatePseudoConsole, HPCON, ResizePseudoConsole,
    };
    use windows_sys::Win32::System::Threading::{
        CREATE_UNICODE_ENVIRONMENT, CreateProcessW, DeleteProcThreadAttributeList,
        EXTENDED_STARTUPINFO_PRESENT, GetExitCodeProcess, INFINITE,
        InitializeProcThreadAttributeList, LPPROC_THREAD_ATTRIBUTE_LIST, PROCESS_INFORMATION,
        STARTF_USESTDHANDLES, STARTUPINFOEXW, TerminateProcess, UpdateProcThreadAttribute,
        WaitForSingleObject,
    };

    const PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE: usize = 0x0002_0016;

    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn CreatePipe(
            hreadpipe: *mut HANDLE,
            hwritepipe: *mut HANDLE,
            lppipeattributes: *const c_void,
            nsize: u32,
        ) -> i32;
        fn ReadFile(
            hfile: HANDLE,
            lpbuffer: *mut u8,
            nnumberofbytestoread: u32,
            lpnumberofbytesread: *mut u32,
            lpoverlapped: *mut c_void,
        ) -> i32;
        fn WriteFile(
            hfile: HANDLE,
            lpbuffer: *const u8,
            nnumberofbytestowrite: u32,
            lpnumberofbyteswritten: *mut u32,
            lpoverlapped: *mut c_void,
        ) -> i32;
    }

    fn to_wide_nul(s: &str) -> Vec<u16> {
        std::ffi::OsStr::new(s)
            .encode_wide()
            .chain(std::iter::once(0))
            .collect()
    }

    fn build_env_block(extra: &[(&str, String)]) -> Vec<u16> {
        let mut map: BTreeMap<String, (String, String)> = BTreeMap::new();
        for (k, v) in std::env::vars() {
            map.insert(k.to_ascii_uppercase(), (k, v));
        }
        map.insert("TERM".into(), ("TERM".into(), "xterm-256color".into()));
        map.insert("COLORTERM".into(), ("COLORTERM".into(), "truecolor".into()));
        for (k, v) in extra {
            map.insert(k.to_ascii_uppercase(), ((*k).to_owned(), v.clone()));
        }
        let mut block = Vec::new();
        for (_, (k, v)) in map {
            let entry = format!("{k}={v}");
            block.extend(std::ffi::OsStr::new(&entry).encode_wide());
            block.push(0);
        }
        block.push(0);
        block
    }

    struct RawHandles {
        hpc: HPCON,
        in_write: HANDLE,
        process: HANDLE,
    }

    // Win32 handles are safe to transfer and synchronize behind a Mutex.
    unsafe impl Send for RawHandles {}

    pub struct PtySession {
        handles: Arc<Mutex<Option<RawHandles>>>,
        exited: Arc<AtomicBool>,
    }

    impl PtySession {
        pub fn spawn(
            command_line: &str,
            cwd: &str,
            cols: u16,
            rows: u16,
            env_extra: &[(&str, String)],
            on_data: impl Fn(String) + Send + 'static,
            on_exit: impl Fn(i32) + Send + 'static,
        ) -> Result<Self, String> {
            unsafe {
                let mut in_read: HANDLE = null_mut();
                let mut in_write: HANDLE = null_mut();
                let mut out_read: HANDLE = null_mut();
                let mut out_write: HANDLE = null_mut();

                if CreatePipe(&mut in_read, &mut in_write, null(), 0) == 0 {
                    return Err("CreatePipe (stdin) failed".into());
                }
                if CreatePipe(&mut out_read, &mut out_write, null(), 0) == 0 {
                    CloseHandle(in_read);
                    CloseHandle(in_write);
                    return Err("CreatePipe (stdout) failed".into());
                }

                let mut hpc: HPCON = 0;
                let size = COORD {
                    X: cols.clamp(20, 400) as i16,
                    Y: rows.clamp(5, 160) as i16,
                };
                let hr = CreatePseudoConsole(size, in_read, out_write, 0, &mut hpc);
                if hr != S_OK {
                    CloseHandle(in_read);
                    CloseHandle(in_write);
                    CloseHandle(out_read);
                    CloseHandle(out_write);
                    return Err(format!("CreatePseudoConsole failed (HRESULT=0x{hr:08x})"));
                }

                let mut attr_size: usize = 0;
                InitializeProcThreadAttributeList(null_mut(), 1, 0, &mut attr_size);
                let words = attr_size.div_ceil(std::mem::size_of::<usize>()).max(1);
                let mut attr_buf = vec![0usize; words];
                let attr_list = attr_buf.as_mut_ptr() as LPPROC_THREAD_ATTRIBUTE_LIST;
                if InitializeProcThreadAttributeList(attr_list, 1, 0, &mut attr_size) == 0 {
                    ClosePseudoConsole(hpc);
                    CloseHandle(in_read);
                    CloseHandle(in_write);
                    CloseHandle(out_read);
                    CloseHandle(out_write);
                    return Err("InitializeProcThreadAttributeList failed".into());
                }

                // Per Microsoft ConPTY spec: lpValue IS the HPCON value itself (not &hpc).
                if UpdateProcThreadAttribute(
                    attr_list,
                    0,
                    PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE,
                    hpc as *const c_void,
                    std::mem::size_of::<HPCON>(),
                    null_mut(),
                    null_mut(),
                ) == 0
                {
                    DeleteProcThreadAttributeList(attr_list);
                    ClosePseudoConsole(hpc);
                    CloseHandle(in_read);
                    CloseHandle(in_write);
                    CloseHandle(out_read);
                    CloseHandle(out_write);
                    return Err("UpdateProcThreadAttribute(PSEUDOCONSOLE) failed".into());
                }

                let mut si: STARTUPINFOEXW = std::mem::zeroed();
                si.StartupInfo.cb = std::mem::size_of::<STARTUPINFOEXW>() as u32;
                // Clear inherited stdio handles (which may be NUL or redirected pipes when
                // cibyp-backend-rs runs detached) so the child binds stdin/stdout/stderr to ConPTY.
                si.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
                si.StartupInfo.hStdInput = null_mut();
                si.StartupInfo.hStdOutput = null_mut();
                si.StartupInfo.hStdError = null_mut();
                si.lpAttributeList = attr_list;

                let mut cmd_w = to_wide_nul(command_line);
                let cwd_w = if !cwd.is_empty() && Path::new(cwd).is_dir() {
                    Some(to_wide_nul(cwd))
                } else {
                    None
                };
                let mut env_w = build_env_block(env_extra);
                let mut pi: PROCESS_INFORMATION = std::mem::zeroed();

                // Note: ConPTY is already headless (`conhost --headless`); do NOT pass
                // CREATE_NO_WINDOW with PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE.
                let ok = CreateProcessW(
                    null(),
                    cmd_w.as_mut_ptr(),
                    null(),
                    null(),
                    0,
                    EXTENDED_STARTUPINFO_PRESENT | CREATE_UNICODE_ENVIRONMENT,
                    env_w.as_mut_ptr() as *const c_void,
                    cwd_w.as_ref().map_or(null(), |v| v.as_ptr()),
                    &si.StartupInfo,
                    &mut pi,
                );

                DeleteProcThreadAttributeList(attr_list);
                // Parent closes child-side pipe ends immediately after CreateProcessW.
                CloseHandle(in_read);
                CloseHandle(out_write);

                if ok == 0 {
                    ClosePseudoConsole(hpc);
                    CloseHandle(in_write);
                    CloseHandle(out_read);
                    return Err(format!(
                        "CreateProcessW failed: {}",
                        std::io::Error::last_os_error()
                    ));
                }
                CloseHandle(pi.hThread);

                let handles = Arc::new(Mutex::new(Some(RawHandles {
                    hpc,
                    in_write,
                    process: pi.hProcess,
                })));
                let exited = Arc::new(AtomicBool::new(false));

                // Blocking reader thread for PTY VT100 output
                let out_read_usize = out_read as usize;
                std::thread::Builder::new()
                    .name("cibyp-conpty-read".into())
                    .spawn(move || {
                        let h = out_read_usize as HANDLE;
                        let mut buf = [0u8; 4096];
                        let mut utf8_carry: Vec<u8> = Vec::new();
                        loop {
                            let mut read_n: u32 = 0;
                            let ok = ReadFile(
                                h,
                                buf.as_mut_ptr(),
                                buf.len() as u32,
                                &mut read_n,
                                null_mut(),
                            );
                            if ok == 0 || read_n == 0 {
                                break;
                            }
                            utf8_carry.extend_from_slice(&buf[..read_n as usize]);
                            match std::str::from_utf8(&utf8_carry) {
                                Ok(s) => {
                                    if !s.is_empty() {
                                        on_data(s.to_owned());
                                    }
                                    utf8_carry.clear();
                                }
                                Err(err) => {
                                    let valid_up_to = err.valid_up_to();
                                    if valid_up_to > 0 {
                                        let s = String::from_utf8_lossy(&utf8_carry[..valid_up_to])
                                            .into_owned();
                                        on_data(s);
                                        utf8_carry.drain(..valid_up_to);
                                    }
                                    if err.error_len().is_some() {
                                        let s = String::from_utf8_lossy(&utf8_carry).into_owned();
                                        on_data(s);
                                        utf8_carry.clear();
                                    }
                                }
                            }
                        }
                        if !utf8_carry.is_empty() {
                            on_data(String::from_utf8_lossy(&utf8_carry).into_owned());
                        }
                        CloseHandle(h);
                    })
                    .ok();

                // Process exit monitor thread
                let handles_wait = Arc::clone(&handles);
                let exited_wait = Arc::clone(&exited);
                let proc_usize = pi.hProcess as usize;
                std::thread::Builder::new()
                    .name("cibyp-conpty-wait".into())
                    .spawn(move || {
                        let h_proc = proc_usize as HANDLE;
                        WaitForSingleObject(h_proc, INFINITE);
                        let mut code: u32 = 0;
                        GetExitCodeProcess(h_proc, &mut code);
                        exited_wait.store(true, Ordering::SeqCst);
                        if let Ok(mut guard) = handles_wait.lock()
                            && let Some(raw) = guard.take()
                        {
                            ClosePseudoConsole(raw.hpc);
                            CloseHandle(raw.in_write);
                            CloseHandle(raw.process);
                        }
                        on_exit(code as i32);
                    })
                    .ok();

                Ok(Self { handles, exited })
            }
        }

        pub fn is_alive(&self) -> bool {
            !self.exited.load(Ordering::SeqCst)
        }

        pub fn write(&self, data: &[u8]) -> Result<(), String> {
            let guard = self.handles.lock().map_err(|_| "Terminal lock poisoned")?;
            let Some(raw) = guard.as_ref() else {
                return Err("Terminal has exited".into());
            };
            if raw.in_write.is_null() || raw.in_write == INVALID_HANDLE_VALUE {
                return Err("Terminal stdin closed".into());
            }
            let mut offset = 0usize;
            while offset < data.len() {
                let mut written: u32 = 0;
                let ok = unsafe {
                    WriteFile(
                        raw.in_write,
                        data[offset..].as_ptr(),
                        (data.len() - offset) as u32,
                        &mut written,
                        null_mut(),
                    )
                };
                if ok == 0 || written == 0 {
                    return Err(format!(
                        "WriteFile failed: {}",
                        std::io::Error::last_os_error()
                    ));
                }
                offset += written as usize;
            }
            Ok(())
        }

        pub fn resize(&self, cols: u16, rows: u16) -> Result<(), String> {
            let guard = self.handles.lock().map_err(|_| "Terminal lock poisoned")?;
            let Some(raw) = guard.as_ref() else {
                return Ok(());
            };
            let size = COORD {
                X: cols.clamp(20, 400) as i16,
                Y: rows.clamp(5, 160) as i16,
            };
            let hr = unsafe { ResizePseudoConsole(raw.hpc, size) };
            if hr != S_OK {
                return Err(format!("ResizePseudoConsole failed (0x{hr:08x})"));
            }
            Ok(())
        }

        pub fn kill(&self) {
            self.exited.store(true, Ordering::SeqCst);
            if let Ok(mut guard) = self.handles.lock()
                && let Some(raw) = guard.take()
            {
                unsafe {
                    TerminateProcess(raw.process, 0);
                    ClosePseudoConsole(raw.hpc);
                    CloseHandle(raw.in_write);
                    CloseHandle(raw.process);
                }
            }
        }
    }

    impl Drop for PtySession {
        fn drop(&mut self) {
            self.kill();
        }
    }
}

struct TermSession {
    id: u64,
    cwd: String,
    shell_name: String,
    last_command: String,
    history: Arc<Mutex<String>>,
    end_offset: Arc<AtomicU64>,
    exited: Arc<AtomicBool>,
    #[cfg(windows)]
    pty: conpty::PtySession,
    #[cfg(not(windows))]
    stdin: Option<tokio::process::ChildStdin>,
    #[cfg(not(windows))]
    child: tokio::process::Child,
}

pub struct TerminalManager {
    next_id: AtomicU64,
    sessions: Arc<Mutex<HashMap<u64, TermSession>>>,
}

impl TerminalManager {
    pub fn new() -> Arc<Self> {
        Arc::new(Self {
            next_id: AtomicU64::new(1),
            sessions: Arc::new(Mutex::new(HashMap::new())),
        })
    }

    #[cfg(windows)]
    fn resolve_shell_cmdline(settings: &Value) -> (String, String) {
        let custom = settings
            .pointer("/terminal/customShellPath")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty() && PathBuf::from(s).is_file());
        let pref = settings
            .pointer("/terminal/shell")
            .and_then(Value::as_str)
            .unwrap_or("auto")
            .to_ascii_lowercase();
        if pref == "custom"
            && let Some(p) = custom
        {
            return (format!("\"{p}\""), "Custom Shell".into());
        }
        if pref == "cmd" {
            return ("cmd.exe".into(), "Command Prompt".into());
        }
        if pref == "powershell" {
            return ("powershell.exe -NoLogo".into(), "PowerShell".into());
        }
        if let Ok(path_var) = std::env::var("PATH") {
            for dir in std::env::split_paths(&path_var) {
                let pwsh = dir.join("pwsh.exe");
                if pwsh.is_file() {
                    return (format!("\"{}\" -NoLogo", pwsh.display()), "PowerShell 7".into());
                }
            }
        }
        ("powershell.exe -NoLogo".into(), "PowerShell".into())
    }

    pub async fn create(
        &self,
        cwd_raw: &str,
        runtime: &Arc<AgentRuntime>,
    ) -> Result<Value, String> {
        let cwd = if !cwd_raw.trim().is_empty() && PathBuf::from(cwd_raw.trim()).is_dir() {
            cwd_raw.trim().to_owned()
        } else {
            std::env::current_dir()
                .unwrap_or_else(|_| PathBuf::from("."))
                .to_string_lossy()
                .into_owned()
        };
        let settings = runtime.get_settings().await;
        let proxy = ProxyConfig::from_settings(&settings);
        let env_extra = proxy.env_overrides();
        let id = self.next_id.fetch_add(1, Ordering::SeqCst);
        let history = Arc::new(Mutex::new(String::new()));
        let end_offset = Arc::new(AtomicU64::new(0));
        let exited = Arc::new(AtomicBool::new(false));

        #[cfg(windows)]
        let (shell_name, session) = {
            let (cmdline, shell_name) = Self::resolve_shell_cmdline(&settings);
            logging::info(
                "terminal",
                format!("spawning ConPTY #{id} ({shell_name}) in {cwd}"),
            );
            let rt_handle = tokio::runtime::Handle::current();
            let rt_data = Arc::clone(runtime);
            let hist_data = Arc::clone(&history);
            let off_data = Arc::clone(&end_offset);
            let rt_exit = Arc::clone(runtime);
            let exited_flag = Arc::clone(&exited);

            let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel::<String>();
            let rt_pump = Arc::clone(&rt_data);
            tokio::spawn(async move {
                while let Some(chunk) = rx.recv().await {
                    let char_len = chunk.chars().count() as u64;
                    let prev = off_data.fetch_add(char_len, Ordering::SeqCst);
                    {
                        let mut h = hist_data.lock().await;
                        h.push_str(&chunk);
                        if h.len() > HISTORY_MAX_BYTES {
                            let cut = h.len() - HISTORY_MAX_BYTES;
                            let safe = h.ceil_char_boundary(cut);
                            h.drain(..safe);
                        }
                    }
                    rt_pump
                        .publish(
                            "terminal:data",
                            json!({
                                "id": id,
                                "data": chunk,
                                "offset": prev,
                                "endOffset": prev + char_len
                            }),
                        )
                        .await;
                }
            });

            let pty = conpty::PtySession::spawn(
                &cmdline,
                &cwd,
                100,
                28,
                &env_extra,
                move |chunk| {
                    let _ = tx.send(chunk);
                },
                move |code| {
                    exited_flag.store(true, Ordering::SeqCst);
                    let rt_inner = Arc::clone(&rt_exit);
                    rt_handle.spawn(async move {
                        rt_inner
                            .publish("terminal:exit", json!({"id": id, "exitCode": code}))
                            .await;
                    });
                },
            )?;

            let session = TermSession {
                id,
                cwd: cwd.clone(),
                shell_name: shell_name.clone(),
                last_command: format!("{shell_name} #{id}"),
                history,
                end_offset,
                exited,
                pty,
            };
            (shell_name, session)
        };

        #[cfg(not(windows))]
        let (shell_name, session) = {
            use std::process::Stdio;
            use tokio::io::AsyncReadExt;
            let sh = std::env::var("SHELL").unwrap_or_else(|_| "/bin/bash".into());
            let shell_name = std::path::Path::new(&sh)
                .file_name()
                .and_then(|s| s.to_str())
                .unwrap_or("sh")
                .to_owned();
            logging::info(
                "terminal",
                format!("spawning shell #{id} ({shell_name}) cwd={cwd}"),
            );
            let mut cmd = tokio::process::Command::new(&sh);
            cmd.arg("-i")
                .current_dir(&cwd)
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .stderr(Stdio::piped());
            for (k, v) in &env_extra {
                cmd.env(k, v);
            }
            let mut child = cmd
                .spawn()
                .map_err(|e| format!("Failed spawning shell: {e}"))?;
            let stdin = child.stdin.take();
            let stdout = child.stdout.take();
            let stderr = child.stderr.take();
            let spawn_reader = |mut reader: Box<dyn tokio::io::AsyncRead + Unpin + Send>,
                                hist: Arc<Mutex<String>>,
                                off: Arc<AtomicU64>,
                                rt: Arc<AgentRuntime>,
                                tid: u64| {
                tokio::spawn(async move {
                    let mut buf = [0u8; 4096];
                    loop {
                        match reader.read(&mut buf).await {
                            Ok(0) | Err(_) => break,
                            Ok(n) => {
                                let chunk = String::from_utf8_lossy(&buf[..n]).into_owned();
                                let char_len = chunk.chars().count() as u64;
                                let prev = off.fetch_add(char_len, Ordering::SeqCst);
                                {
                                    let mut h = hist.lock().await;
                                    h.push_str(&chunk);
                                    if h.len() > HISTORY_MAX_BYTES {
                                        let cut = h.len() - HISTORY_MAX_BYTES;
                                        let safe = h.ceil_char_boundary(cut);
                                        h.drain(..safe);
                                    }
                                }
                                rt.publish(
                                    "terminal:data",
                                    json!({
                                        "id": tid,
                                        "data": chunk,
                                        "offset": prev,
                                        "endOffset": prev + char_len
                                    }),
                                )
                                .await;
                            }
                        }
                    }
                });
            };
            if let Some(out) = stdout {
                spawn_reader(
                    Box::new(out),
                    Arc::clone(&history),
                    Arc::clone(&end_offset),
                    Arc::clone(runtime),
                    id,
                );
            }
            if let Some(err) = stderr {
                spawn_reader(
                    Box::new(err),
                    Arc::clone(&history),
                    Arc::clone(&end_offset),
                    Arc::clone(runtime),
                    id,
                );
            }
            let session = TermSession {
                id,
                cwd: cwd.clone(),
                shell_name: shell_name.clone(),
                last_command: format!("{shell_name} #{id}"),
                history,
                end_offset,
                exited,
                stdin,
                child,
            };
            (shell_name, session)
        };

        self.sessions.lock().await.insert(id, session);
        runtime
            .publish(
                "terminal:created",
                json!({"id": id, "cwd": cwd, "shellName": shell_name}),
            )
            .await;
        Ok(json!({"ok": true, "terminalId": id, "id": id, "cwd": cwd, "shellName": shell_name}))
    }

    pub async fn list(&self) -> Value {
        let mut map = self.sessions.lock().await;
        let mut dead = Vec::new();
        let mut items = Vec::new();
        for (id, s) in map.iter_mut() {
            #[cfg(windows)]
            let alive = s.pty.is_alive() && !s.exited.load(Ordering::SeqCst);
            #[cfg(not(windows))]
            let alive =
                s.child.try_wait().ok().flatten().is_none() && !s.exited.load(Ordering::SeqCst);
            if !alive {
                dead.push(*id);
                continue;
            }
            items.push(json!({
                "id": s.id,
                "cwd": s.cwd,
                "shellName": s.shell_name,
                "lastCommand": s.last_command,
            }));
        }
        for id in dead {
            map.remove(&id);
        }
        items.sort_by_key(|v| v["id"].as_u64().unwrap_or(0));
        json!({"ok": true, "terminals": items})
    }

    pub async fn get_history(&self, id: u64) -> Value {
        let (hist, off) = {
            let map = self.sessions.lock().await;
            let Some(s) = map.get(&id) else {
                return json!({"ok": false, "error": "Terminal not found"});
            };
            (Arc::clone(&s.history), Arc::clone(&s.end_offset))
        };
        let text = hist.lock().await.clone();
        json!({"ok": true, "history": text, "endOffset": off.load(Ordering::SeqCst)})
    }

    pub async fn write(&self, id: u64, data: &str) -> Result<Value, String> {
        let mut map = self.sessions.lock().await;
        let s = map.get_mut(&id).ok_or("Terminal not found")?;
        #[cfg(windows)]
        {
            s.pty.write(data.as_bytes())?;
        }
        #[cfg(not(windows))]
        {
            use tokio::io::AsyncWriteExt;
            if let Some(ref mut stdin) = s.stdin {
                stdin
                    .write_all(data.as_bytes())
                    .await
                    .map_err(|e| e.to_string())?;
                let _ = stdin.flush().await;
            }
        }
        let trimmed = data.trim();
        if trimmed.len() >= 2 && trimmed.len() <= 80 && !trimmed.starts_with('\x1b') {
            s.last_command = trimmed.to_owned();
        }
        Ok(json!({"ok": true}))
    }

    pub async fn resize(&self, id: u64, cols: u16, rows: u16) -> Value {
        let map = self.sessions.lock().await;
        let Some(s) = map.get(&id) else {
            return json!({"ok": false});
        };
        #[cfg(windows)]
        {
            match s.pty.resize(cols, rows) {
                Ok(()) => json!({"ok": true}),
                Err(e) => json!({"ok": false, "error": e}),
            }
        }
        #[cfg(not(windows))]
        {
            let _ = (s, cols, rows);
            json!({"ok": true})
        }
    }

    pub async fn run(&self, id: u64, command: &str) -> Result<Value, String> {
        let line = if command.ends_with('\r') || command.ends_with('\n') {
            command.to_owned()
        } else {
            format!("{command}\r")
        };
        self.write(id, &line).await?;
        tokio::time::sleep(std::time::Duration::from_millis(350)).await;
        let h = self.get_history(id).await;
        Ok(json!({"ok": true, "output": h["history"]}))
    }

    pub async fn kill(&self, id: u64, runtime: &Arc<AgentRuntime>) -> Value {
        if let Some(mut s) = self.sessions.lock().await.remove(&id) {
            #[cfg(windows)]
            {
                let _ = &mut s;
                s.pty.kill();
            }
            #[cfg(not(windows))]
            {
                s.exited.store(true, Ordering::SeqCst);
                let _ = s.child.kill().await;
            }
            runtime
                .publish("terminal:exit", json!({"id": id, "exitCode": 0}))
                .await;
            return json!({"ok": true});
        }
        json!({"ok": false})
    }
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;
    use cibyp_protocol::disk::DataPaths;

    #[tokio::test]
    async fn conpty_spawns_echoes_and_resizes_interactively() {
        let dir = std::env::temp_dir().join(format!("cibyp-conpty-test-{}", uuid::Uuid::new_v4()));
        let rt = AgentRuntime::new(DataPaths::for_desktop(dir.clone())).unwrap();
        let mgr = TerminalManager::new();
        let created = mgr
            .create(&dir.to_string_lossy(), &rt)
            .await
            .expect("ConPTY create should succeed");
        let id = created["id"].as_u64().unwrap();
        assert_eq!(mgr.resize(id, 110, 32).await["ok"], true);
        // Wait briefly for shell prompt initialization before sending command
        tokio::time::sleep(std::time::Duration::from_millis(400)).await;
        mgr.write(id, "echo CONPTY_INTERACTIVE_OK\r").await.unwrap();
        let mut last_hist = String::new();
        let mut found = false;
        for _ in 0..40 {
            tokio::time::sleep(std::time::Duration::from_millis(120)).await;
            let hist = mgr.get_history(id).await;
            last_hist = hist["history"].as_str().unwrap_or("").to_owned();
            if last_hist.contains("CONPTY_INTERACTIVE_OK") {
                found = true;
                break;
            }
        }
        assert!(
            found,
            "ConPTY should output interactive command result; got: {last_hist:?}"
        );
        assert_eq!(mgr.kill(id, &rt).await["ok"], true);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
