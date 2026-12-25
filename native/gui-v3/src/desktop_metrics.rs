// SPDX-License-Identifier: GPL-3.0-or-later
//! Lightweight on-demand process memory sampling for the pure-Rust V3 shell.
use serde_json::{Value, json};
use std::{collections::{HashMap, HashSet, VecDeque}, time::Instant};
use windows_sys::Win32::{
    Foundation::*,
    System::{Diagnostics::ToolHelp::*, SystemInformation::*, ProcessStatus::*, Threading::*},
};

#[derive(Clone, Debug)]
pub struct ProcessRow {
    pub pid: u32,
    pub name: String,
    pub cpu: Option<f64>,
    pub private: Option<f64>,
    pub peak: Option<f64>,
}

#[derive(Clone, Default)]
pub struct Monitor {
    previous: HashMap<u32, (u64, u64)>,
    last: Option<Instant>,
    pub processes: Vec<ProcessRow>,
    pub cpu: Option<f64>,
    pub private: f64,
    pub history: VecDeque<(Option<f64>, f64)>,
    pub system_memory: Option<(f64, f64)>,
    pub system_cpu: Option<f64>,
    system_previous: Option<(u64, u64)>,
}

fn ticks(t: FILETIME) -> u64 {
    (u64::from(t.dwHighDateTime) << 32) | u64::from(t.dwLowDateTime)
}

fn process_tree(roots: &[u32]) -> Option<Vec<(u32, String)>> {
    unsafe {
        let snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if snapshot == INVALID_HANDLE_VALUE {
            return None;
        }
        let mut entry = PROCESSENTRY32W { dwSize: size_of::<PROCESSENTRY32W>() as u32, ..Default::default() };
        let mut all = Vec::new();
        let mut ok = Process32FirstW(snapshot, &mut entry);
        while ok != 0 {
            let end = entry.szExeFile.iter().position(|&c| c == 0).unwrap_or(entry.szExeFile.len());
            all.push((entry.th32ProcessID, entry.th32ParentProcessID, String::from_utf16_lossy(&entry.szExeFile[..end])));
            ok = Process32NextW(snapshot, &mut entry);
        }
        CloseHandle(snapshot);
        let mut included: HashSet<u32> = roots.iter().copied().filter(|&pid| pid != 0).collect();
        loop {
            let before = included.len();
            for &(pid, parent, _) in &all {
                if included.contains(&parent) { included.insert(pid); }
            }
            if included.len() == before { break; }
        }
        Some(all.into_iter().filter_map(|(pid, _, name)| included.contains(&pid).then_some((pid, name))).collect())
    }
}

impl Monitor {
    pub fn sample(&mut self, roots: &[u32]) {
        let Some(tree) = process_tree(roots) else { return; };
        let now = Instant::now();
        let dt = self.last.map(|last| now.duration_since(last).as_secs_f64());
        let cores = std::thread::available_parallelism().map_or(1, |count| count.get()) as f64;
        let mut next = HashMap::new();
        let mut rows = Vec::with_capacity(tree.len());
        for (pid, name) in tree {
            let mut row = ProcessRow { pid, name, cpu: None, private: None, peak: None };
            unsafe {
                let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
                if !handle.is_null() {
                    let mut mem = PROCESS_MEMORY_COUNTERS_EX { cb: size_of::<PROCESS_MEMORY_COUNTERS_EX>() as u32, ..Default::default() };
                    if GetProcessMemoryInfo(handle, (&mut mem as *mut PROCESS_MEMORY_COUNTERS_EX).cast(), mem.cb) != 0 {
                        row.private = Some(mem.PrivateUsage as f64 / 1_048_576.0);
                        row.peak = Some(mem.PeakWorkingSetSize as f64 / 1_048_576.0);
                    }
                    let (mut created, mut exited, mut kernel, mut user) = (FILETIME::default(), FILETIME::default(), FILETIME::default(), FILETIME::default());
                    if GetProcessTimes(handle, &mut created, &mut exited, &mut kernel, &mut user) != 0 {
                        let identity = ticks(created);
                        let total = ticks(kernel) + ticks(user);
                        if let (Some(&(old_identity, old_total)), Some(seconds)) = (self.previous.get(&pid), dt)
                            && old_identity == identity && total >= old_total && seconds > 0.0 {
                            row.cpu = Some(((total - old_total) as f64 / 10_000_000.0 / seconds / cores * 100.0).clamp(0.0, 100.0));
                        }
                        next.insert(pid, (identity, total));
                    }
                    CloseHandle(handle);
                }
            }
            rows.push(row);
        }
        self.last = Some(now);
        self.previous = next;
        self.cpu = rows.iter().any(|r| r.cpu.is_some()).then(|| rows.iter().filter_map(|r| r.cpu).sum());
        self.private = rows.iter().filter_map(|r| r.private).sum();
        self.processes = rows;
        self.history.push_back((self.cpu, self.private));
        if self.history.len() > 60 { self.history.pop_front(); }
        unsafe {
            let mut memory = MEMORYSTATUSEX { dwLength: size_of::<MEMORYSTATUSEX>() as u32, ..Default::default() };
            self.system_memory = (GlobalMemoryStatusEx(&mut memory) != 0).then(|| ((memory.ullTotalPhys - memory.ullAvailPhys) as f64 / 1_073_741_824.0, memory.ullTotalPhys as f64 / 1_073_741_824.0));
            let (mut idle, mut kernel, mut user) = (FILETIME::default(), FILETIME::default(), FILETIME::default());
            if GetSystemTimes(&mut idle, &mut kernel, &mut user) != 0 {
                let idle = ticks(idle);
                let total = ticks(kernel) + ticks(user);
                if let Some((old_idle, old_total)) = self.system_previous && total > old_total && idle >= old_idle {
                    self.system_cpu = Some((100.0 * (1.0 - (idle - old_idle) as f64 / (total - old_total) as f64)).clamp(0.0, 100.0));
                }
                self.system_previous = Some((idle, total));
            }
        }
    }

    pub fn reset_baseline(&mut self) {
        self.previous.clear();
        self.last = None;
        self.system_previous = None;
        self.system_cpu = None;
    }
}

pub fn process_memory_mib(pid: u32) -> Option<(f64, f64)> {
    unsafe {
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if handle.is_null() {
            return None;
        }
        let mut mem = PROCESS_MEMORY_COUNTERS_EX {
            cb: size_of::<PROCESS_MEMORY_COUNTERS_EX>() as _,
            ..Default::default()
        };
        let ok = GetProcessMemoryInfo(
            handle,
            (&mut mem as *mut PROCESS_MEMORY_COUNTERS_EX).cast(),
            mem.cb,
        ) != 0;
        CloseHandle(handle);
        ok.then_some((
            mem.PrivateUsage as f64 / 1_048_576.0,
            mem.WorkingSetSize as f64 / 1_048_576.0,
        ))
    }
}

pub fn sample_shell(node_pid: Option<u32>) -> Value {
    let rust_pid = std::process::id();
    let (rust_priv, rust_ws) = process_memory_mib(rust_pid).unwrap_or((0.0, 0.0));
    let (node_priv, node_ws) = node_pid
        .and_then(process_memory_mib)
        .unwrap_or((0.0, 0.0));
    let gdi = unsafe { GetGuiResources(GetCurrentProcess(), 0) };
    json!({
        "rustPid": rust_pid,
        "rustPrivateMiB": (rust_priv * 10.0).round() / 10.0,
        "rustWorkingSetMiB": (rust_ws * 10.0).round() / 10.0,
        "nodePid": node_pid,
        "nodePrivateMiB": (node_priv * 10.0).round() / 10.0,
        "nodeWorkingSetMiB": (node_ws * 10.0).round() / 10.0,
        "gdiObjects": gdi,
    })
}
