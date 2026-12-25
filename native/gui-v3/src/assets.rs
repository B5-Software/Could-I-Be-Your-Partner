// SPDX-License-Identifier: GPL-3.0-or-later
//! Private asset serving for on-demand raw COM WebView2 child windows.
//! Zero wry/Tauri dependencies, zero HTTP listener, strict path allowlist.
use std::{
    fs,
    path::{Path, PathBuf},
};

pub const SURFACES: &[&str] = &[
    "skill-editor",
    "automation-editor",
    "sanguosha",
    "flyingflower",
    "undercover",
    "idiom",
    "guesscharacter",
    "cipypcad",
    "pcbeda",
    "vm-file-manager",
    "vm-desktop",
    "voice-bar",
    "voice-capture",
];

pub struct AssetResponse {
    pub status: u16,
    pub mime: &'static str,
    pub cache_control: &'static str,
    pub body: Vec<u8>,
}

pub fn is_surface(page: &str) -> bool {
    SURFACES.contains(&page)
}

pub fn surface_url(page: &str, query: &str) -> Option<String> {
    if !is_surface(page)
        || query.len() > 1024
        || query.contains(['\r', '\n', '\0', '#'])
    {
        return None;
    }
    if query.is_empty() {
        Some(format!(
            "https://cibyp.localhost/src/renderer/pages/{page}.html"
        ))
    } else {
        Some(format!(
            "https://cibyp.localhost/src/renderer/pages/{page}.html?{query}"
        ))
    }
}

pub fn trusted_surface(page: &str, url: &str) -> bool {
    if !is_surface(page) {
        return false;
    }
    let clean = url
        .split('#')
        .next()
        .unwrap_or_default()
        .split('?')
        .next()
        .unwrap_or_default();
    clean == format!("https://cibyp.localhost/src/renderer/pages/{page}.html")
}

pub fn trusted_codeoss(url: &str, allowed_origin: &str) -> bool {
    !allowed_origin.is_empty()
        && url::Url::parse(url).is_ok_and(|u| {
            u.scheme() == "http"
                && u.host_str() == Some("127.0.0.1")
                && u.origin().ascii_serialization() == allowed_origin
        })
}

pub fn strip_verbatim_prefix(path: &Path) -> PathBuf {
    let s = path.to_string_lossy();
    if let Some(rest) = s.strip_prefix(r"\\?\UNC\") {
        PathBuf::from(format!(r"\\{rest}"))
    } else if let Some(rest) = s.strip_prefix(r"\\?\") {
        PathBuf::from(rest)
    } else {
        path.to_path_buf()
    }
}

pub fn root() -> std::io::Result<PathBuf> {
    let exe = std::env::current_exe()?;
    let exe_dir = exe.parent().unwrap();
    let candidates = [
        exe_dir.join("resources").join("app"),
        exe_dir.join("app"),
        exe_dir.join("../app.asar.unpacked"),
        exe_dir.join("../app"),
    ];
    let root = candidates
        .into_iter()
        .find(|cand| cand.join("src/gui-v3/bridge.cjs").is_file())
        .unwrap_or_else(|| PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../.."));
    root.canonicalize()
}

pub fn packaged_resources_dir(root: &Path) -> Option<PathBuf> {
    let exe = std::env::current_exe().ok()?;
    let exe_dir = exe.parent()?;
    let clean_root = strip_verbatim_prefix(root);
    let slim_app = exe_dir.join("resources").join("app");
    if let Ok(c) = slim_app.canonicalize()
        && strip_verbatim_prefix(&c) == clean_root
    {
        return Some(strip_verbatim_prefix(&exe_dir.join("resources")));
    }
    let direct_app = exe_dir.join("app");
    if let Ok(c) = direct_app.canonicalize()
        && strip_verbatim_prefix(&c) == clean_root
    {
        return Some(strip_verbatim_prefix(exe_dir));
    }
    let unpacked = exe_dir.join("../app.asar.unpacked");
    if let Ok(c) = unpacked.canonicalize()
        && strip_verbatim_prefix(&c) == clean_root
        && let Some(res_dir) = exe_dir.parent()
    {
        return Some(strip_verbatim_prefix(res_dir));
    }
    None
}

pub fn resolve_user_data_dir() -> PathBuf {
    if let Some(ud) = std::env::var_os("CIBYP_USER_DATA")
        && !ud.is_empty()
    {
        return PathBuf::from(ud);
    }
    if let Some(appdata) = std::env::var_os("APPDATA") {
        let primary = PathBuf::from(&appdata).join("could-i-be-your-partner");
        let ptr_file = primary.join(".cibyp-data-dir.json");
        if let Ok(raw) = fs::read_to_string(&ptr_file)
            && let Ok(v) = serde_json::from_str::<serde_json::Value>(&raw)
            && let Some(dir) = v
                .get("dir")
                .or_else(|| v.get("userDataDir"))
                .and_then(|x| x.as_str())
            && !dir.is_empty()
        {
            return PathBuf::from(dir);
        }
        let alt = PathBuf::from(&appdata).join("Could I Be Your Partner");
        for cand in [&primary, &alt] {
            if cand.join("data").join("settings.json").is_file() || cand.join("settings.json").is_file() {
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
    PathBuf::from(std::env::var_os("LOCALAPPDATA").unwrap_or_default()).join("CIBYP")
}

fn sha256_bytes_hex(data: &[u8]) -> String {
    const K: [u32; 64] = [
        0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4,
        0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe,
        0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f,
        0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7,
        0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc,
        0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
        0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116,
        0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
        0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7,
        0xc67178f2,
    ];
    let mut h: [u32; 8] = [
        0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab,
        0x5be0cd19,
    ];
    let bit_len = (data.len() as u64) * 8;
    let mut padded = data.to_vec();
    padded.push(0x80);
    while (padded.len() % 64) != 56 {
        padded.push(0);
    }
    padded.extend_from_slice(&bit_len.to_be_bytes());
    for chunk in padded.chunks_exact(64) {
        let mut w = [0u32; 64];
        for (i, b) in chunk.chunks_exact(4).enumerate() {
            w[i] = u32::from_be_bytes([b[0], b[1], b[2], b[3]]);
        }
        for i in 16..64 {
            let s0 = w[i - 15].rotate_right(7) ^ w[i - 15].rotate_right(18) ^ (w[i - 15] >> 3);
            let s1 = w[i - 2].rotate_right(17) ^ w[i - 2].rotate_right(19) ^ (w[i - 2] >> 10);
            w[i] = w[i - 16].wrapping_add(s0).wrapping_add(w[i - 7]).wrapping_add(s1);
        }
        let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut hh] = h;
        for i in 0..64 {
            let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
            let ch = (e & f) ^ ((!e) & g);
            let t1 = hh.wrapping_add(s1).wrapping_add(ch).wrapping_add(K[i]).wrapping_add(w[i]);
            let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
            let maj = (a & b) ^ (a & c) ^ (b & c);
            let t2 = s0.wrapping_add(maj);
            hh = g;
            g = f;
            f = e;
            e = d.wrapping_add(t1);
            d = c;
            c = b;
            b = a;
            a = t1.wrapping_add(t2);
        }
        for (slot, val) in h.iter_mut().zip([a, b, c, d, e, f, g, hh]) {
            *slot = slot.wrapping_add(val);
        }
    }
    let mut out = String::with_capacity(64);
    for word in h {
        use std::fmt::Write;
        let _ = write!(&mut out, "{word:08x}");
    }
    out
}

pub fn find_verified_node_deps(root: &std::path::Path) -> Option<std::path::PathBuf> {
    let local_nm = root.join("node_modules");
    if local_nm.is_dir() {
        return Some(local_nm);
    }
    let lock_bytes = fs::read(root.join("package-lock.json")).ok()?;
    let lock_sha = sha256_bytes_hex(&lock_bytes);
    let slot = &lock_sha[..16];
    let user_data = resolve_user_data_dir();
    let base = user_data.join("components").join("node-deps");
    let dir = base.join(slot);
    let marker_path = dir.join("deps.json");
    let nm_dir = dir.join("node_modules");
    if !marker_path.is_file() || !nm_dir.is_dir() {
        return None;
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x0400;
        for p in [&base, &dir, &marker_path, &nm_dir] {
            let meta = fs::symlink_metadata(p).ok()?;
            if meta.file_type().is_symlink()
                || (meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT) != 0
            {
                return None;
            }
        }
    }
    let marker: serde_json::Value =
        serde_json::from_str(&fs::read_to_string(&marker_path).ok()?).ok()?;
    let recorded = marker
        .get("packageLockSha256")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    if recorded.eq_ignore_ascii_case(&lock_sha) {
        Some(nm_dir)
    } else {
        None
    }
}

pub fn find_verified_managed_node(root: &std::path::Path) -> Option<std::path::PathBuf> {
    let lock_raw = fs::read_to_string(root.join("build/cli/node-runtime.json")).ok()?;
    let lock: serde_json::Value = serde_json::from_str(&lock_raw).ok()?;
    let version = lock.get("version")?.as_str()?;
    let user_data = resolve_user_data_dir();
    let base = user_data.join("components").join("node");
    let dir = base.join(version);
    let bin = dir.join("node.exe");
    let marker_path = dir.join("runtime.json");
    if !bin.is_file() || !marker_path.is_file() {
        return None;
    }
    // Reject symlinks & Windows NTFS reparse points / junctions on trusted component paths.
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x0400;
        for p in [&base, &dir, &bin, &marker_path] {
            let meta = fs::symlink_metadata(p).ok()?;
            if meta.file_type().is_symlink() || (meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT) != 0 {
                return None;
            }
        }
    }
    Some(bin)
}

pub fn find_node(root: &std::path::Path) -> std::ffi::OsString {
    if let Some(managed) = find_verified_managed_node(root) {
        return managed.into_os_string();
    }
    if let Ok(exe) = std::env::current_exe()
        && let Some(exe_dir) = exe.parent()
    {
        let local = exe_dir.join("node.exe");
        if local.is_file() {
            return local.into_os_string();
        }
        let parent = exe_dir.join("../node/node.exe");
        if parent.is_file() {
            return parent.into_os_string();
        }
    }
    // Development runs should exercise the same runtime as the installer.
    let arch = if cfg!(target_arch = "aarch64") { "arm64" } else { "x64" };
    let project = root.join(format!("assets/node/win-{arch}/node.exe"));
    if project.is_file() {
        return project.into_os_string();
    }
    if option_env!("CIBYP_INTEGRITY_ROOT_SHA256").is_some() {
        return std::ffi::OsString::new();
    }
    std::env::var_os("npm_node_execpath").unwrap_or_else(|| "node.exe".into())
}

fn asset_path(path: &str) -> Option<String> {
    let path = percent_encoding::percent_decode_str(path.strip_prefix('/')?)
        .decode_utf8()
        .ok()?;
    if path.contains(['\\', ':', '\0'])
        || path
            .split('/')
            .any(|part| part.is_empty() || part.starts_with('.') || part.ends_with(['.', ' ']))
    {
        return None;
    }
    let allowed = [
        "src/renderer/",
        "src/shared/",
        "src/agent/",
        "src/data/",
        "assets/fonts/",
        "assets/ui-fonts/",
        "assets/webfonts/",
        "assets/icons/",
        "assets/ime/",
        "assets/lib/three/",
        "node_modules/katex/dist/",
        "node_modules/@xterm/xterm/",
        "node_modules/@xterm/addon-fit/",
        "node_modules/monaco-editor/min/",
        "node_modules/@novnc/novnc/core/",
        "node_modules/@novnc/novnc/vendor/",
        "src/preload/generated/v3-",
        "src/preload/generated/browser-child-dialog.js",
    ];
    if !allowed.iter().any(|prefix| path.starts_with(prefix))
        || path.ends_with(".map")
        || path.ends_with(".node")
    {
        return None;
    }
    Some(path.into_owned())
}

fn document(root: &Path, path: &Path) -> Option<Vec<u8>> {
    let page = path.file_stem()?.to_str()?;
    if !is_surface(page) {
        return None;
    }
    let preload = format!("src/preload/generated/v3-{page}-preload.js");
    if !root.join(&preload).is_file() {
        return None;
    }
    let mut html = fs::read_to_string(path).ok()?;
    let mut head = format!("<head><script src=\"/{preload}\"></script>");
    if matches!(page, "voice-bar" | "voice-capture" | "vm-desktop") {
        return Some(html.replacen("<head>", &head, 1).into_bytes());
    }
    head.push_str("<script defer src=\"/src/preload/generated/browser-child-dialog.js\"></script><link rel=\"stylesheet\" href=\"/src/renderer/css/components.css\"><script src=\"/src/renderer/js/vm-file-dialog.js\"></script>");
    let index = fs::read_to_string(root.join("src/renderer/pages/index.html")).ok()?;
    if let Some(begin) = index.find("<template id=\"vm-file-dialog-template\">")
        && let Some(end) = index[begin..].find("</template>")
    {
        html = html.replacen(
            "</body>",
            &format!("{}</body>", &index[begin..begin + end + 11]),
            1,
        );
    }
    Some(html.replacen("<head>", &head, 1).into_bytes())
}

pub fn serve(root: &Path, uri_path: &str, method: &str) -> AssetResponse {
    if !matches!(method, "GET" | "HEAD") {
        return AssetResponse {
            status: 405,
            mime: "text/plain; charset=utf-8",
            cache_control: "no-store",
            body: Vec::new(),
        };
    }
    let Some(rel) = asset_path(uri_path) else {
        return AssetResponse {
            status: 404,
            mime: "text/plain; charset=utf-8",
            cache_control: "no-store",
            body: Vec::new(),
        };
    };
    let (allowed_base, candidate) = if let Some(nm_rel) = rel.strip_prefix("node_modules/")
        && !root.join(&rel).is_file()
        && let Some(nm_dir) = find_verified_node_deps(root)
    {
        let base = nm_dir.canonicalize().ok().unwrap_or(nm_dir);
        let target = base.join(nm_rel);
        (base, target)
    } else {
        (root.to_path_buf(), root.join(&rel))
    };
    let Ok(path) = candidate.canonicalize() else {
        return AssetResponse {
            status: 404,
            mime: "text/plain; charset=utf-8",
            cache_control: "no-store",
            body: Vec::new(),
        };
    };
    if !path.is_file() || !path.starts_with(&allowed_base) {
        return AssetResponse {
            status: 404,
            mime: "text/plain; charset=utf-8",
            cache_control: "no-store",
            body: Vec::new(),
        };
    }
    let is_page = rel.starts_with("src/renderer/pages/") && rel.ends_with(".html");
    let body = if is_page {
        document(root, &path)
    } else {
        fs::read(&path).ok()
    };
    let Some(body) = body else {
        return AssetResponse {
            status: 404,
            mime: "text/plain; charset=utf-8",
            cache_control: "no-store",
            body: Vec::new(),
        };
    };
    let mime = if rel.ends_with(".js") || rel.ends_with(".mjs") {
        "text/javascript; charset=utf-8"
    } else if rel.ends_with(".html") {
        "text/html; charset=utf-8"
    } else {
        mime_guess::from_path(path)
            .first_raw()
            .unwrap_or("application/octet-stream")
    };
    AssetResponse {
        status: 200,
        mime,
        cache_control: if is_page { "no-store" } else { "no-cache" },
        body: if method == "HEAD" { Vec::new() } else { body },
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_approved_surface_assets() {
        assert!(is_surface("skill-editor"));
        assert!(is_surface("voice-capture"));
        assert!(!is_surface("index"));
        assert!(!is_surface("../main"));
        assert_eq!(
            surface_url("skill-editor", "id=abc&readonly=1").as_deref(),
            Some("https://cibyp.localhost/src/renderer/pages/skill-editor.html?id=abc&readonly=1")
        );
        assert!(surface_url("skill-editor", "a=1#frag").is_none());
        assert!(surface_url("skill-editor", "a=1\n").is_none());
        assert!(surface_url("unknown", "").is_none());
        assert!(trusted_surface(
            "skill-editor",
            "https://cibyp.localhost/src/renderer/pages/skill-editor.html?id=foo#bar"
        ));
        assert!(!trusted_surface(
            "skill-editor",
            "https://cibyp.localhost/src/renderer/pages/idiom.html"
        ));
        assert!(trusted_codeoss(
            "http://127.0.0.1:43210/codeoss/?folder=/a",
            "http://127.0.0.1:43210"
        ));
        assert!(!trusted_codeoss(
            "http://127.0.0.1:9999/codeoss/",
            "http://127.0.0.1:43210"
        ));
        for bad in [
            "/src/main/main.js",
            "/src/preload/generated/preload.js",
            "/src/renderer/%2e%2e/main/main.js",
            "/src/renderer/a%5Cb",
            "/src/renderer/C:/data",
            "/src/renderer/css/theme.css:other",
            "/src/renderer/.hidden",
            "/src/renderer/foo.node",
            "/node_modules/electron/index.js",
        ] {
            assert!(asset_path(bad).is_none(), "{bad}");
        }
        assert!(asset_path("/src/renderer/css/components.css").is_some());
        assert!(asset_path("/assets/fonts/a%20b.woff2").is_some());
        assert!(asset_path("/assets/ime/ime-dict-en.js").is_some());
    }
}
