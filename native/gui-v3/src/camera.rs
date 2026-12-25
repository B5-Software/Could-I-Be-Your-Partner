// SPDX-License-Identifier: GPL-3.0-or-later
//! Pure-Rust webcam capture using dynamically loaded Windows Media Foundation COM.
//! Zero extra Cargo dependencies and graceful error fallback when MF is unavailable.
use crate::i18n::tr;
use crate::paint::wide;
use std::{
    ffi::c_void,
    fs::File,
    io::BufWriter,
    path::{Path, PathBuf},
    ptr::null_mut,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
    thread::{self, JoinHandle},
    time::{Duration, Instant},
};
use windows_sys::Win32::{
    Foundation::*,
    System::LibraryLoader::{GetProcAddress, LoadLibraryW},
    UI::WindowsAndMessaging::PostMessageW,
};

#[derive(Clone)]
pub struct CameraFrame {
    pub width: u32,
    pub height: u32,
    /// Top-down 32-bit BGRA pixels with alpha = 255.
    pub bgra: Vec<u8>,
}

#[derive(Default)]
struct CameraShared {
    devices: Vec<String>,
    status: String,
    frame: Option<Arc<CameraFrame>>,
}

pub struct CameraSession {
    stop: Arc<AtomicBool>,
    shared: Arc<Mutex<CameraShared>>,
    worker: Option<JoinHandle<()>>,
}

impl CameraSession {
    pub fn start(hwnd: HWND, wake_msg: u32, device_index: usize) -> Self {
        let stop = Arc::new(AtomicBool::new(false));
        let shared = Arc::new(Mutex::new(CameraShared {
            status: tr("ui.camera.starting").to_owned(),
            ..Default::default()
        }));
        let hwnd_val = hwnd as isize;
        let stop_bg = stop.clone();
        let shared_bg = shared.clone();
        let worker = thread::Builder::new()
            .name("cibyp-camera".into())
            .spawn(move || {
                camera_thread(hwnd_val, wake_msg, device_index, stop_bg, shared_bg);
            })
            .ok();
        Self { stop, shared, worker }
    }

    pub fn snapshot(&self) -> (Vec<String>, String, Option<Arc<CameraFrame>>) {
        let guard = self.shared.lock().unwrap_or_else(|e| e.into_inner());
        (guard.devices.clone(), guard.status.clone(), guard.frame.clone())
    }
}

impl Drop for CameraSession {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Release);
        if let Some(worker) = self.worker.take() {
            let _ = worker.join();
        }
    }
}

pub fn save_frame_jpeg(frame: &CameraFrame, dest: &Path) -> Option<PathBuf> {
    if frame.width == 0 || frame.height == 0 {
        return None;
    }
    let count = (frame.width as usize).checked_mul(frame.height as usize)?;
    if frame.bgra.len() < count.checked_mul(4)? {
        return None;
    }
    if let Some(parent) = dest.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let mut rgb = Vec::with_capacity(count * 3);
    for px in frame.bgra[..count * 4].as_chunks::<4>().0 {
        rgb.push(px[2]);
        rgb.push(px[1]);
        rgb.push(px[0]);
    }
    let file = File::create(dest).ok()?;
    let writer = BufWriter::new(file);
    let mut enc = image::codecs::jpeg::JpegEncoder::new_with_quality(writer, 92);
    enc.encode(&rgb, frame.width, frame.height, image::ExtendedColorType::Rgb8)
        .ok()?;
    Some(dest.to_path_buf())
}

#[repr(C)]
#[derive(Clone, Copy)]
struct Guid {
    data1: u32,
    data2: u16,
    data3: u16,
    data4: [u8; 8],
}

const MF_VERSION: u32 = 0x0002_0070;
const MF_SOURCE_READER_FIRST_VIDEO_STREAM: u32 = 0xffff_fffc;
const COINIT_MULTITHREADED: u32 = 0x0;
const MF_STARTUP_NOSOCKET: u32 = 0x1;

// Verified against Windows SDK 10.0.26100.0 (mfidl.h, mfapi.h, mfreadwrite.h).
const MF_DEVSOURCE_ATTRIBUTE_SOURCE_TYPE: Guid = Guid {
    data1: 0xc60ac5fe,
    data2: 0x252a,
    data3: 0x478f,
    data4: [0xa0, 0xef, 0xbc, 0x8f, 0xa5, 0xf7, 0xca, 0xd3],
};
const MF_DEVSOURCE_ATTRIBUTE_SOURCE_TYPE_VIDCAP_GUID: Guid = Guid {
    data1: 0x8ac3587a,
    data2: 0x4ae7,
    data3: 0x42d8,
    data4: [0x99, 0xe0, 0x0a, 0x60, 0x13, 0xee, 0xf9, 0x0f],
};
const MF_DEVSOURCE_ATTRIBUTE_FRIENDLY_NAME: Guid = Guid {
    data1: 0x60d0e559,
    data2: 0x52f8,
    data3: 0x4fa2,
    data4: [0xbb, 0xce, 0xac, 0xdb, 0x34, 0xa8, 0xec, 0x01],
};
const MF_SOURCE_READER_ENABLE_VIDEO_PROCESSING: Guid = Guid {
    data1: 0xfb394f3d,
    data2: 0xccf1,
    data3: 0x42ee,
    data4: [0xbb, 0xb3, 0xf9, 0xb8, 0x45, 0xd5, 0x68, 0x1d],
};
const IID_IMF_MEDIA_SOURCE: Guid = Guid {
    data1: 0x279a808d,
    data2: 0xaec7,
    data3: 0x40c8,
    data4: [0x9c, 0x6b, 0xa6, 0xb4, 0x92, 0xc7, 0x8a, 0x66],
};
const MF_MT_MAJOR_TYPE: Guid = Guid {
    data1: 0x48eba18e,
    data2: 0xf8c9,
    data3: 0x4687,
    data4: [0xbf, 0x11, 0x0a, 0x74, 0xc9, 0xf9, 0x6a, 0x8f],
};
const MF_MT_SUBTYPE: Guid = Guid {
    data1: 0xf7e34c9a,
    data2: 0x42e8,
    data3: 0x4714,
    data4: [0xb7, 0x4b, 0xcb, 0x29, 0xd7, 0x2c, 0x35, 0xe5],
};
const MF_MT_FRAME_SIZE: Guid = Guid {
    data1: 0x1652c33d,
    data2: 0xd6b2,
    data3: 0x4012,
    data4: [0xb8, 0x34, 0x72, 0x03, 0x08, 0x49, 0xa3, 0x7d],
};
const MF_MT_DEFAULT_STRIDE: Guid = Guid {
    data1: 0x644b4e48,
    data2: 0x1e02,
    data3: 0x4516,
    data4: [0xb0, 0xeb, 0xc0, 0x1c, 0xa9, 0xd4, 0x9a, 0xc6],
};
const MF_MEDIA_TYPE_VIDEO: Guid = Guid {
    data1: 0x73646976,
    data2: 0x0000,
    data3: 0x0010,
    data4: [0x80, 0x00, 0x00, 0xaa, 0x00, 0x38, 0x9b, 0x71],
};
const MF_VIDEO_FORMAT_RGB32: Guid = Guid {
    data1: 0x00000016,
    data2: 0x0000,
    data3: 0x0010,
    data4: [0x80, 0x00, 0x00, 0xaa, 0x00, 0x38, 0x9b, 0x71],
};

#[repr(C)]
struct ComObj {
    vtbl: *const *const c_void,
}

type ReleaseFn = unsafe extern "system" fn(*mut ComObj) -> u32;
type GetUint32Fn = unsafe extern "system" fn(*mut ComObj, *const Guid, *mut u32) -> i32;
type GetUint64Fn = unsafe extern "system" fn(*mut ComObj, *const Guid, *mut u64) -> i32;
type GetAllocStrFn = unsafe extern "system" fn(*mut ComObj, *const Guid, *mut *mut u16, *mut u32) -> i32;
type SetUint32Fn = unsafe extern "system" fn(*mut ComObj, *const Guid, u32) -> i32;
type SetGuidFn = unsafe extern "system" fn(*mut ComObj, *const Guid, *const Guid) -> i32;
type ActivateObjFn = unsafe extern "system" fn(*mut ComObj, *const Guid, *mut *mut ComObj) -> i32;
type ShutdownObjFn = unsafe extern "system" fn(*mut ComObj) -> i32;
type BufferLockFn = unsafe extern "system" fn(*mut ComObj, *mut *mut u8, *mut u32, *mut u32) -> i32;
type BufferUnlockFn = unsafe extern "system" fn(*mut ComObj) -> i32;
type SampleToBufFn = unsafe extern "system" fn(*mut ComObj, *mut *mut ComObj) -> i32;
type ReaderGetMediaTypeFn = unsafe extern "system" fn(*mut ComObj, u32, *mut *mut ComObj) -> i32;
type ReaderSetMediaTypeFn = unsafe extern "system" fn(*mut ComObj, u32, *mut u32, *mut ComObj) -> i32;
type ReaderReadSampleFn = unsafe extern "system" fn(
    *mut ComObj,
    u32,
    u32,
    *mut u32,
    *mut u32,
    *mut i64,
    *mut *mut ComObj,
) -> i32;

type CoInitExFn = unsafe extern "system" fn(*mut c_void, u32) -> i32;
type CoUninitFn = unsafe extern "system" fn();
type CoTaskMemFreeFn = unsafe extern "system" fn(*mut c_void);
type MfStartupFn = unsafe extern "system" fn(u32, u32) -> i32;
type MfShutdownFn = unsafe extern "system" fn() -> i32;
type MfCreateAttrsFn = unsafe extern "system" fn(*mut *mut ComObj, u32) -> i32;
type MfCreateMediaTypeFn = unsafe extern "system" fn(*mut *mut ComObj) -> i32;
type MfEnumDevicesFn = unsafe extern "system" fn(*mut ComObj, *mut *mut *mut ComObj, *mut u32) -> i32;
type MfCreateReaderFn = unsafe extern "system" fn(*mut ComObj, *mut ComObj, *mut *mut ComObj) -> i32;

struct DynLib(HMODULE);

impl DynLib {
    fn load(name: &str) -> Option<Self> {
        let h = unsafe { LoadLibraryW(wide(name).as_ptr()) };
        (!h.is_null()).then_some(Self(h))
    }

    unsafe fn sym<T>(&self, name: &[u8]) -> Option<T> {
        let p = unsafe { GetProcAddress(self.0, name.as_ptr()) }?;
        Some(unsafe { std::mem::transmute_copy(&p) })
    }
}

impl Drop for DynLib {
    fn drop(&mut self) {
        unsafe {
            FreeLibrary(self.0);
        }
    }
}

struct ComPtr(*mut ComObj);

impl ComPtr {
    fn null() -> Self {
        Self(null_mut())
    }

    fn is_null(&self) -> bool {
        self.0.is_null()
    }

    fn as_ptr(&self) -> *mut ComObj {
        self.0
    }

    fn as_mut_ptr(&mut self) -> *mut *mut ComObj {
        &mut self.0
    }

    unsafe fn slot<T: Copy>(&self, idx: usize) -> T {
        unsafe { std::mem::transmute_copy(&*(*self.0).vtbl.add(idx)) }
    }
}

impl Drop for ComPtr {
    fn drop(&mut self) {
        if !self.0.is_null() {
            unsafe {
                let release: ReleaseFn = self.slot(2);
                release(self.0);
            }
            self.0 = null_mut();
        }
    }
}

fn post_update(hwnd_val: isize, wake_msg: u32) {
    unsafe {
        PostMessageW(hwnd_val as HWND, wake_msg, 0, 0);
    }
}

fn set_status(shared: &Arc<Mutex<CameraShared>>, status: &str, hwnd_val: isize, wake_msg: u32) {
    {
        let mut g = shared.lock().unwrap_or_else(|e| e.into_inner());
        g.status = status.to_owned();
    }
    post_update(hwnd_val, wake_msg);
}

fn read_friendly_name(act: &ComPtr, free_mem: CoTaskMemFreeFn, fallback_idx: usize) -> String {
    let mut raw: *mut u16 = null_mut();
    let mut len: u32 = 0;
    let hr = unsafe {
        let f: GetAllocStrFn = act.slot(13);
        f(act.as_ptr(), &MF_DEVSOURCE_ATTRIBUTE_FRIENDLY_NAME, &mut raw, &mut len)
    };
    if hr >= 0 && !raw.is_null() {
        let slice = unsafe { std::slice::from_raw_parts(raw, len as usize) };
        let name = String::from_utf16_lossy(slice);
        unsafe {
            free_mem(raw.cast());
        }
        if !name.trim().is_empty() {
            return name;
        }
    }
    format!("{} {}", tr("ui.camera.device"), fallback_idx + 1)
}

fn normalize_rgb32_to_bgra(src: &[u8], width: u32, height: u32, stride: i32) -> Option<Vec<u8>> {
    let w = width as usize;
    let h = height as usize;
    if w == 0 || h == 0 || w > 4096 || h > 4096 {
        return None;
    }
    let abs_stride = stride.unsigned_abs() as usize;
    let row_bytes = w.checked_mul(4)?;
    if abs_stride < row_bytes {
        return None;
    }
    let needed = abs_stride.checked_mul(h)?;
    if src.len() < needed {
        return None;
    }
    let mut out = vec![255u8; row_bytes.checked_mul(h)?];
    let top_down = stride >= 0;
    for y in 0..h {
        let sy = if top_down { y } else { h - 1 - y };
        let src_row = &src[sy * abs_stride..sy * abs_stride + row_bytes];
        let dst_row = &mut out[y * row_bytes..(y + 1) * row_bytes];
        dst_row.copy_from_slice(src_row);
        for px in dst_row.as_chunks_mut::<4>().0 {
            px[3] = 255;
        }
    }
    Some(out)
}

fn camera_thread(
    hwnd_val: isize,
    wake_msg: u32,
    device_index: usize,
    stop: Arc<AtomicBool>,
    shared: Arc<Mutex<CameraShared>>,
) {
    let (Some(ole32), Some(mfplat), Some(mf), Some(mfreadwrite)) = (
        DynLib::load("ole32.dll"),
        DynLib::load("mfplat.dll"),
        DynLib::load("mf.dll"),
        DynLib::load("mfreadwrite.dll"),
    ) else {
        set_status(&shared, tr("ui.camera.missing"), hwnd_val, wake_msg);
        return;
    };
    let (
        Some(co_init),
        Some(co_uninit),
        Some(co_free),
        Some(mf_startup),
        Some(mf_shutdown),
        Some(mf_create_attrs),
        Some(mf_create_media_type),
        Some(mf_enum_devices),
        Some(mf_create_reader),
    ) = (unsafe {
        (
            ole32.sym::<CoInitExFn>(b"CoInitializeEx\0"),
            ole32.sym::<CoUninitFn>(b"CoUninitialize\0"),
            ole32.sym::<CoTaskMemFreeFn>(b"CoTaskMemFree\0"),
            mfplat.sym::<MfStartupFn>(b"MFStartup\0"),
            mfplat.sym::<MfShutdownFn>(b"MFShutdown\0"),
            mfplat.sym::<MfCreateAttrsFn>(b"MFCreateAttributes\0"),
            mfplat.sym::<MfCreateMediaTypeFn>(b"MFCreateMediaType\0"),
            mf.sym::<MfEnumDevicesFn>(b"MFEnumDeviceSources\0"),
            mfreadwrite.sym::<MfCreateReaderFn>(b"MFCreateSourceReaderFromMediaSource\0"),
        )
    })
    else {
        set_status(&shared, tr("ui.camera.missing"), hwnd_val, wake_msg);
        return;
    };

    let co_hr = unsafe { co_init(null_mut(), COINIT_MULTITHREADED) };
    let co_owned = co_hr >= 0;
    struct ComGuard(bool, CoUninitFn);
    impl Drop for ComGuard {
        fn drop(&mut self) {
            if self.0 {
                unsafe { (self.1)() };
            }
        }
    }
    let _com_guard = ComGuard(co_owned, co_uninit);

    let mf_hr = unsafe { mf_startup(MF_VERSION, MF_STARTUP_NOSOCKET) };
    if mf_hr < 0 {
        set_status(&shared, tr("v3.ui.b2dbff3e"), hwnd_val, wake_msg);
        return;
    }
    struct MfGuard(MfShutdownFn);
    impl Drop for MfGuard {
        fn drop(&mut self) {
            unsafe {
                (self.0)();
            }
        }
    }
    let _mf_guard = MfGuard(mf_shutdown);

    let mut attrs = ComPtr::null();
    if unsafe { mf_create_attrs(attrs.as_mut_ptr(), 1) } < 0 || attrs.is_null() {
        set_status(&shared, tr("v3.ui.b2dbff3e"), hwnd_val, wake_msg);
        return;
    }
    let set_guid_hr = unsafe {
        let f: SetGuidFn = attrs.slot(24);
        f(
            attrs.as_ptr(),
            &MF_DEVSOURCE_ATTRIBUTE_SOURCE_TYPE,
            &MF_DEVSOURCE_ATTRIBUTE_SOURCE_TYPE_VIDCAP_GUID,
        )
    };
    if set_guid_hr < 0 {
        set_status(&shared, tr("v3.ui.b2dbff3e"), hwnd_val, wake_msg);
        return;
    }

    let mut raw_list: *mut *mut ComObj = null_mut();
    let mut count: u32 = 0;
    let enum_hr = unsafe { mf_enum_devices(attrs.as_ptr(), &mut raw_list, &mut count) };
    if enum_hr < 0 || raw_list.is_null() || count == 0 {
        if !raw_list.is_null() {
            unsafe {
                co_free(raw_list.cast());
            }
        }
        set_status(&shared, tr("ui.camera.missing"), hwnd_val, wake_msg);
        return;
    }

    let mut activates = Vec::with_capacity(count as usize);
    let mut names = Vec::with_capacity(count as usize);
    for i in 0..count as usize {
        let ptr = unsafe { *raw_list.add(i) };
        if !ptr.is_null() {
            let act = ComPtr(ptr);
            names.push(read_friendly_name(&act, co_free, i));
            activates.push(act);
        }
    }
    unsafe {
        co_free(raw_list.cast());
    }
    if activates.is_empty() {
        set_status(&shared, tr("ui.camera.missing"), hwnd_val, wake_msg);
        return;
    }
    {
        let mut g = shared.lock().unwrap_or_else(|e| e.into_inner());
        g.devices = names;
    }
    if stop.load(Ordering::Acquire) {
        return;
    }

    let chosen = &activates[device_index % activates.len()];
    let mut source = ComPtr::null();
    let act_hr = unsafe {
        let f: ActivateObjFn = chosen.slot(33);
        f(chosen.as_ptr(), &IID_IMF_MEDIA_SOURCE, source.as_mut_ptr())
    };
    if act_hr < 0 || source.is_null() {
        set_status(
            &shared,
            tr("v3.ui.67ff772a"),
            hwnd_val,
            wake_msg,
        );
        return;
    }

    let mut reader_attrs = ComPtr::null();
    if unsafe { mf_create_attrs(reader_attrs.as_mut_ptr(), 1) } >= 0 && !reader_attrs.is_null() {
        unsafe {
            let f: SetUint32Fn = reader_attrs.slot(21);
            let _ = f(reader_attrs.as_ptr(), &MF_SOURCE_READER_ENABLE_VIDEO_PROCESSING, 1);
        }
    }

    let mut reader = ComPtr::null();
    let reader_hr = unsafe {
        mf_create_reader(source.as_ptr(), reader_attrs.as_ptr(), reader.as_mut_ptr())
    };
    if reader_hr < 0 || reader.is_null() {
        unsafe {
            let shutdown: ShutdownObjFn = chosen.slot(34);
            let _ = shutdown(chosen.as_ptr());
        }
        set_status(&shared, tr("v3.ui.b2dbff3e"), hwnd_val, wake_msg);
        return;
    }

    let mut want_type = ComPtr::null();
    if unsafe { mf_create_media_type(want_type.as_mut_ptr()) } >= 0 && !want_type.is_null() {
        unsafe {
            let set_guid: SetGuidFn = want_type.slot(24);
            let _ = set_guid(want_type.as_ptr(), &MF_MT_MAJOR_TYPE, &MF_MEDIA_TYPE_VIDEO);
            let _ = set_guid(want_type.as_ptr(), &MF_MT_SUBTYPE, &MF_VIDEO_FORMAT_RGB32);
            let set_mt: ReaderSetMediaTypeFn = reader.slot(7);
            let _ = set_mt(reader.as_ptr(), MF_SOURCE_READER_FIRST_VIDEO_STREAM, null_mut(), want_type.as_ptr());
        }
    }

    let mut cur_type = ComPtr::null();
    let get_hr = unsafe {
        let f: ReaderGetMediaTypeFn = reader.slot(6);
        f(reader.as_ptr(), MF_SOURCE_READER_FIRST_VIDEO_STREAM, cur_type.as_mut_ptr())
    };
    if get_hr < 0 || cur_type.is_null() {
        unsafe {
            let shutdown: ShutdownObjFn = chosen.slot(34);
            let _ = shutdown(chosen.as_ptr());
        }
        set_status(&shared, tr("v3.ui.b2dbff3e"), hwnd_val, wake_msg);
        return;
    }

    let mut frame_size: u64 = 0;
    let fs_hr = unsafe {
        let f: GetUint64Fn = cur_type.slot(8);
        f(cur_type.as_ptr(), &MF_MT_FRAME_SIZE, &mut frame_size)
    };
    let width = (frame_size >> 32) as u32;
    let height = (frame_size & 0xffff_ffff) as u32;
    if fs_hr < 0 || width == 0 || height == 0 {
        unsafe {
            let shutdown: ShutdownObjFn = chosen.slot(34);
            let _ = shutdown(chosen.as_ptr());
        }
        set_status(&shared, tr("v3.ui.b2dbff3e"), hwnd_val, wake_msg);
        return;
    }

    let mut raw_stride: u32 = width.saturating_mul(4);
    let _ = unsafe {
        let f: GetUint32Fn = cur_type.slot(7);
        f(cur_type.as_ptr(), &MF_MT_DEFAULT_STRIDE, &mut raw_stride)
    };
    let stride = raw_stride as i32;

    set_status(&shared, "", hwnd_val, wake_msg);
    let mut last_post = Instant::now() - Duration::from_millis(100);
    while !stop.load(Ordering::Acquire) {
        let mut actual_stream: u32 = 0;
        let mut flags: u32 = 0;
        let mut timestamp: i64 = 0;
        let mut sample = ComPtr::null();
        let hr = unsafe {
            let read_sample: ReaderReadSampleFn = reader.slot(9);
            read_sample(
                reader.as_ptr(),
                MF_SOURCE_READER_FIRST_VIDEO_STREAM,
                0,
                &mut actual_stream,
                &mut flags,
                &mut timestamp,
                sample.as_mut_ptr(),
            )
        };
        if hr < 0 {
            if !stop.load(Ordering::Acquire) {
                set_status(&shared, tr("v3.ui.167ebf93"), hwnd_val, wake_msg);
            }
            break;
        }
        if sample.is_null() {
            thread::sleep(Duration::from_millis(15));
            continue;
        }
        let mut buf = ComPtr::null();
        let buf_hr = unsafe {
            let to_buf: SampleToBufFn = sample.slot(41);
            to_buf(sample.as_ptr(), buf.as_mut_ptr())
        };
        if buf_hr >= 0 && !buf.is_null() {
            let mut data_ptr: *mut u8 = null_mut();
            let mut max_len: u32 = 0;
            let mut cur_len: u32 = 0;
            let lock_hr = unsafe {
                let lock: BufferLockFn = buf.slot(3);
                lock(buf.as_ptr(), &mut data_ptr, &mut max_len, &mut cur_len)
            };
            if lock_hr >= 0 && !data_ptr.is_null() && cur_len > 0 {
                let raw = unsafe { std::slice::from_raw_parts(data_ptr, cur_len as usize) };
                if let Some(bgra) = normalize_rgb32_to_bgra(raw, width, height, stride) {
                    let frame = Arc::new(CameraFrame { width, height, bgra });
                    {
                        let mut g = shared.lock().unwrap_or_else(|e| e.into_inner());
                        g.frame = Some(frame);
                        g.status.clear();
                    }
                    if last_post.elapsed() >= Duration::from_millis(40) {
                        last_post = Instant::now();
                        post_update(hwnd_val, wake_msg);
                    }
                }
                unsafe {
                    let unlock: BufferUnlockFn = buf.slot(4);
                    let _ = unlock(buf.as_ptr());
                }
            }
        }
        drop(buf);
        drop(sample);
    }

    drop(cur_type);
    drop(want_type);
    drop(reader);
    drop(reader_attrs);
    drop(source);
    unsafe {
        let shutdown: ShutdownObjFn = chosen.slot(34);
        let _ = shutdown(chosen.as_ptr());
    }
}
