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

pub fn root() -> std::io::Result<PathBuf> {
    let exe = std::env::current_exe()?;
    let exe_dir = exe.parent().unwrap();
    let standalone = exe_dir.join("app");
    let unpacked = exe_dir.join("../app.asar.unpacked");
    let root = if standalone.join("src/gui-v3/bridge.cjs").is_file() {
        standalone
    } else if unpacked.join("src/gui-v3/bridge.cjs").is_file() {
        unpacked
    } else {
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../..")
    };
    root.canonicalize()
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
    let Ok(path) = root.join(&rel).canonicalize() else {
        return AssetResponse {
            status: 404,
            mime: "text/plain; charset=utf-8",
            cache_control: "no-store",
            body: Vec::new(),
        };
    };
    if !path.is_file() || !path.starts_with(root) {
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
