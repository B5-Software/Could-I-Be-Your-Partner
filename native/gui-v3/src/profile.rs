// SPDX-License-Identifier: GPL-3.0-or-later
//! Metrics for the isolated smoke test. Use only the two handles we own.
use crate::{pipe::Pipe, state::State};
use serde_json::{Value, json};
use std::os::windows::io::AsRawHandle;
use windows_sys::Win32::{
    Foundation::*,
    System::{ProcessStatus::*, Threading::*},
};
fn sample(handle: HANDLE) -> Value {
    unsafe {
        let mut mem = PROCESS_MEMORY_COUNTERS_EX {
            cb: size_of::<PROCESS_MEMORY_COUNTERS_EX>() as _,
            ..Default::default()
        };
        if GetProcessMemoryInfo(
            handle,
            (&mut mem as *mut PROCESS_MEMORY_COUNTERS_EX).cast(),
            mem.cb,
        ) == 0
        {
            return Value::Null;
        }
        let (mut created, mut exited, mut kernel, mut user) = (
            FILETIME::default(),
            FILETIME::default(),
            FILETIME::default(),
            FILETIME::default(),
        );
        let ticks = |t: FILETIME| ((t.dwHighDateTime as u64) << 32) + t.dwLowDateTime as u64;
        GetProcessTimes(handle, &mut created, &mut exited, &mut kernel, &mut user);
        json!({"workingSet":mem.WorkingSetSize,"private":mem.PrivateUsage,"cpuMicros":(ticks(kernel)+ticks(user))/10,"gdi":GetGuiResources(handle,0)})
    }
}
pub fn snapshot(pipe: Option<&Pipe>, s: &State) -> String {
    json!({
        "gui":sample(unsafe { GetCurrentProcess() }),
        "node":pipe.map(|p|sample(p.child.as_raw_handle())),
        "ready":s.online && !s.key.is_empty(),
        "shared":s.shared,
        "model":!s.model.is_empty(),
        "backend":s.backend_engine,
        "activeInSidebar":s.sessions.iter().any(|item|item.live && item.id == s.key),
        "modelSelected":s.session_model_entries.iter().any(|e| e.id == s.selected_model_id && e.model == s.model),
        "contextMax":s.chat_ext.stats.max,
        "settingsLoaded":!s.setting_loading && !s.setting_fields.is_empty(),
        "themeMode":s.theme_mode,
    }).to_string()
}
