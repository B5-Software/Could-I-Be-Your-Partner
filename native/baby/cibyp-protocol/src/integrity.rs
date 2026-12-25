// SPDX-License-Identifier: GPL-3.0-or-later
//! Tamper-resistant source tree integrity verifier & launch-path hardening.
//! Prevents external malware from modifying installed Node source files,
//! planting rogue JS/native files, using symlinks/NTFS junctions to hijack
//! launch paths, or injecting NODE_OPTIONS / LD_PRELOAD / env overrides.
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use std::fs::{self, File};
use std::io::Read;
use std::path::{Component, Path, PathBuf};
use subtle::ConstantTimeEq;

/// Optional compile-time pinned SHA-256 root digest of `integrity-manifest.json`.
/// Set via `CIBYP_INTEGRITY_ROOT_SHA256` during slim/release packaging so that
/// modifying BOTH installed source files AND `integrity-manifest.json` on disk
/// is immediately detected and blocked by the Rust binary.
pub const PINNED_MANIFEST_ROOT_SHA256: Option<&'static str> =
    option_env!("CIBYP_INTEGRITY_ROOT_SHA256");

pub const INTEGRITY_MANIFEST_NAME: &str = "integrity-manifest.json";

const PROTECTED_DIRS: &[&str] = &[
    "src",
    "bin",
    "packages/remote",
    "packages/npm/lib",
    "packages/npm/bin",
    "scripts/lib",
    "build/backend",
    "build/packages",
    "build/integrations",
    "build/scripts/lib",
];

const SKIPPED_SUBDIRS: &[&str] = &["app-parts", "node_modules", ".git", "target", "build"];

const INJECTABLE_EXTS: &[&str] = &[
    "js", "cjs", "mjs", "node", "json", "exe", "dll", "so", "dylib", "ps1", "cmd", "bat", "sh",
];

pub const DANGEROUS_ENV_VARS: &[&str] = &[
    "NODE_OPTIONS",
    "NODE_PATH",
    "NODE_REDIRECT_WARNINGS",
    "NODE_REPL_HISTORY",
    "NODE_EXTRA_CA_CERTS",
    "ELECTRON_RUN_AS_NODE",
    "ELECTRON_NO_ATTACH_CONSOLE",
    "LD_PRELOAD",
    "LD_LIBRARY_PATH",
    "LD_AUDIT",
    "DYLD_INSERT_LIBRARIES",
    "DYLD_LIBRARY_PATH",
    "DYLD_FRAMEWORK_PATH",
    "PYTHONPATH",
    "PYTHONSTARTUP",
    "PERL5OPT",
    "RUBYOPT",
];

pub const SEALED_OVERRIDE_ENV_VARS: &[&str] = &[
    "CIBYP_NODE_BIN",
    "CIBYP_ELECTRON_EXECUTABLE",
    "CIBYP_RUST_BACKEND_BIN",
    "CIBYP_RG_PATH",
];

pub fn is_sealed_build() -> bool {
    PINNED_MANIFEST_ROOT_SHA256.is_some_and(|s| s.len() == 64)
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct IntegrityEntry {
    pub path: String,
    pub size: u64,
    pub sha256: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct IntegrityManifest {
    pub v: u32,
    pub algorithm: String,
    #[serde(default)]
    pub version: String,
    #[serde(rename = "protectedDirs", default)]
    pub protected_dirs: Vec<String>,
    #[serde(rename = "fileCount", default)]
    pub file_count: usize,
    #[serde(rename = "rootSha256")]
    pub root_sha256: String,
    pub entries: Vec<IntegrityEntry>,
}

#[derive(Clone, Debug, Serialize)]
pub struct IntegrityReport {
    pub ok: bool,
    pub sealed: bool,
    #[serde(rename = "fileCount")]
    pub file_count: usize,
    #[serde(rename = "rootSha256")]
    pub root_sha256: String,
}

pub fn sha256_file(path: &Path) -> Result<String, String> {
    let mut f = File::open(path).map_err(|e| format!("open {}: {e}", path.display()))?;
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 65536];
    loop {
        let n = f
            .read(&mut buf)
            .map_err(|e| format!("read {}: {e}", path.display()))?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Ok(hex::encode(hasher.finalize()))
}

pub fn sha256_str(text: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(text.as_bytes());
    hex::encode(hasher.finalize())
}

pub fn ct_hex_eq(a: &str, b: &str) -> bool {
    let x = a.trim().to_ascii_lowercase();
    let y = b.trim().to_ascii_lowercase();
    if x.len() != 64 || y.len() != 64 {
        return false;
    }
    let (Ok(bx), Ok(by)) = (hex::decode(&x), hex::decode(&y)) else {
        return false;
    };
    bx.len() == 32 && by.len() == 32 && bool::from(bx.ct_eq(&by))
}

fn is_reparse_or_symlink(path: &Path) -> Result<bool, String> {
    let meta = fs::symlink_metadata(path)
        .map_err(|e| format!("lstat {}: {e}", path.display()))?;
    if meta.file_type().is_symlink() {
        return Ok(true);
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x0400;
        if (meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT) != 0 {
            return Ok(true);
        }
    }
    Ok(false)
}

#[cfg(unix)]
fn check_unix_permissions(path: &Path) -> Result<(), String> {
    use std::os::unix::fs::MetadataExt;
    let meta = fs::symlink_metadata(path).map_err(|e| e.to_string())?;
    if (meta.mode() & 0o022) != 0 {
        return Err(format!(
            "Unsafe group/world-writable permissions on trusted path: {}",
            path.display()
        ));
    }
    Ok(())
}

/// Ensures `target` is strictly confined under `trusted_base` and contains ZERO
/// symlinks, Windows NTFS junctions/reparse points, or unsafe Unix write bits.
pub fn assert_no_reparse_or_symlink(target: &Path, trusted_base: &Path) -> Result<PathBuf, String> {
    let base_canon = fs::canonicalize(trusted_base)
        .map_err(|e| format!("trusted base {}: {e}", trusted_base.display()))?;
    let abs_target = if target.is_absolute() {
        target.to_path_buf()
    } else {
        trusted_base.join(target)
    };
    let rel = abs_target
        .strip_prefix(trusted_base)
        .or_else(|_| abs_target.strip_prefix(&base_canon))
        .map_err(|_| format!("Path '{}' escapes trusted root", target.display()))?;

    let mut cursor = base_canon.clone();
    for comp in rel.components() {
        match comp {
            Component::CurDir => continue,
            Component::Normal(part) => {
                cursor.push(part);
                if is_reparse_or_symlink(&cursor)? {
                    return Err(format!(
                        "Refusing symlink or NTFS reparse point in trusted path: {}",
                        cursor.display()
                    ));
                }
                #[cfg(unix)]
                check_unix_permissions(&cursor)?;
            }
            _ => {
                return Err(format!(
                    "Refusing parent/root traversal in trusted path: {}",
                    target.display()
                ));
            }
        }
    }
    Ok(cursor)
}

fn canonical_entries_payload(entries: &[IntegrityEntry]) -> String {
    let mut out = String::new();
    for (idx, e) in entries.iter().enumerate() {
        if idx > 0 {
            out.push('\n');
        }
        out.push_str(&e.path);
        out.push('\0');
        out.push_str(&e.size.to_string());
        out.push('\0');
        out.push_str(&e.sha256);
    }
    out
}

fn collect_protected_dir_files(
    app_root: &Path,
    rel_dir: &str,
    out: &mut Vec<String>,
) -> Result<(), String> {
    let abs = app_root.join(rel_dir);
    if !abs.exists() {
        return Ok(());
    }
    assert_no_reparse_or_symlink(&abs, app_root)?;
    let mut stack = vec![PathBuf::from(rel_dir)];
    while let Some(cur_rel) = stack.pop() {
        let cur_abs = app_root.join(&cur_rel);
        let rd = fs::read_dir(&cur_abs).map_err(|e| e.to_string())?;
        for ent in rd.flatten() {
            let name = ent.file_name();
            let name_str = name.to_string_lossy();
            let child_rel = cur_rel.join(&name);
            let child_abs = app_root.join(&child_rel);
            if is_reparse_or_symlink(&child_abs)? {
                return Err(format!(
                    "Refusing symlink/reparse point inside source tree: {}",
                    child_rel.display()
                ));
            }
            let meta = fs::symlink_metadata(&child_abs).map_err(|e| e.to_string())?;
            if meta.is_dir() {
                if SKIPPED_SUBDIRS.contains(&name_str.as_ref()) {
                    continue;
                }
                stack.push(child_rel);
            } else if meta.is_file() {
                let ext = child_rel
                    .extension()
                    .and_then(|s| s.to_str())
                    .map(|s| s.to_ascii_lowercase())
                    .unwrap_or_default();
                if matches!(ext.as_str(), "map" | "ts" | "cts" | "md") {
                    continue;
                }
                let posix = child_rel.to_string_lossy().replace('\\', "/");
                out.push(posix);
            }
        }
    }
    Ok(())
}

/// Verifies `integrity-manifest.json` and every protected file under `app_root`,
/// plus performs an anti-injection directory sweep blocking undeclared scripts/binaries.
pub fn verify_source_tree(
    app_root: &Path,
    expected_root_override: Option<&str>,
) -> Result<IntegrityReport, String> {
    // Compile-time binary seal ALWAYS takes precedence and cannot be downgraded at runtime.
    let pinned = PINNED_MANIFEST_ROOT_SHA256.or(expected_root_override);
    let manifest_path = app_root.join(INTEGRITY_MANIFEST_NAME);
    if !manifest_path.exists() {
        if pinned.is_some() {
            return Err("INTEGRITY_MANIFEST_MISSING: sealed build requires integrity-manifest.json".into());
        }
        return Ok(IntegrityReport {
            ok: true,
            sealed: false,
            file_count: 0,
            root_sha256: String::new(),
        });
    }

    assert_no_reparse_or_symlink(&manifest_path, app_root)?;
    let raw = fs::read_to_string(&manifest_path)
        .map_err(|e| format!("Failed reading integrity-manifest.json: {e}"))?;
    let manifest: IntegrityManifest = serde_json::from_str(&raw)
        .map_err(|e| format!("INTEGRITY_MANIFEST_INVALID: {e}"))?;
    if manifest.v != 1 || manifest.algorithm != "sha256" {
        return Err("INTEGRITY_MANIFEST_INVALID: unsupported manifest version or algorithm".into());
    }

    let computed_root = sha256_str(&canonical_entries_payload(&manifest.entries));
    if !ct_hex_eq(&computed_root, &manifest.root_sha256) {
        return Err("INTEGRITY_ROOT_MISMATCH: integrity manifest root digest mismatch".into());
    }
    if let Some(expected) = pinned
        && !ct_hex_eq(&computed_root, expected)
    {
        return Err("INTEGRITY_SEAL_MISMATCH: integrity manifest does not match binary-pinned seal".into());
    }

    let mut declared = HashSet::with_capacity(manifest.entries.len());
    for entry in &manifest.entries {
        if entry.path.contains("..") || Path::new(&entry.path).is_absolute() {
            return Err(format!("INTEGRITY_ENTRY_INVALID: {}", entry.path));
        }
        declared.insert(entry.path.clone());
        let abs = app_root.join(&entry.path);
        if !abs.exists() {
            return Err(format!("INTEGRITY_FILE_MISSING: {}", entry.path));
        }
        let verified_abs = assert_no_reparse_or_symlink(&abs, app_root)?;
        let meta = fs::symlink_metadata(&verified_abs).map_err(|e| e.to_string())?;
        if !meta.is_file() || meta.len() != entry.size {
            return Err(format!("INTEGRITY_SIZE_MISMATCH: {}", entry.path));
        }
        let actual = sha256_file(&verified_abs)?;
        if !ct_hex_eq(&actual, &entry.sha256) {
            return Err(format!("INTEGRITY_HASH_MISMATCH: {}", entry.path));
        }
    }

    // Anti-injection directory sweep
    let dirs: Vec<&str> = if manifest.protected_dirs.is_empty() {
        PROTECTED_DIRS.to_vec()
    } else {
        manifest.protected_dirs.iter().map(String::as_str).collect()
    };
    let mut present = Vec::new();
    for d in dirs {
        collect_protected_dir_files(app_root, d, &mut present)?;
    }
    for rel in present {
        let ext = Path::new(&rel)
            .extension()
            .and_then(|s| s.to_str())
            .map(|s| s.to_ascii_lowercase())
            .unwrap_or_default();
        if INJECTABLE_EXTS.contains(&ext.as_str()) && !declared.contains(&rel) {
            return Err(format!(
                "INTEGRITY_UNEXPECTED_FILE: untrusted injected file detected: {rel}"
            ));
        }
    }

    Ok(IntegrityReport {
        ok: true,
        sealed: pinned.is_some(),
        file_count: manifest.entries.len(),
        root_sha256: computed_root,
    })
}

/// Verifies a downloaded or bundled runtime binary (Node or Electron) strictly
/// before execution: checks confinement, zero symlinks/reparse points, and exact SHA-256.
pub fn verify_runtime_binary(
    bin_path: &Path,
    expected_sha256: &str,
    trusted_base: &Path,
) -> Result<PathBuf, String> {
    let verified = assert_no_reparse_or_symlink(bin_path, trusted_base)?;
    let meta = fs::symlink_metadata(&verified).map_err(|e| e.to_string())?;
    if !meta.is_file() {
        return Err(format!(
            "RUNTIME_INVALID: {} is not a regular file",
            verified.display()
        ));
    }
    if !expected_sha256.is_empty() {
        let actual = sha256_file(&verified)?;
        if !ct_hex_eq(&actual, expected_sha256) {
            return Err(format!(
                "RUNTIME_TAMPERED: binary SHA-256 mismatch for {}",
                verified.display()
            ));
        }
    }
    Ok(verified)
}

/// Strips dangerous dynamic-loader / Node / Electron injection env vars before spawning.
pub fn sanitize_command_env(cmd: &mut std::process::Command, sealed: bool) {
    for &k in DANGEROUS_ENV_VARS {
        cmd.env_remove(k);
    }
    cmd.env_remove("CIBYP_VERIFIED_NODE_MODULES");
    if sealed {
        for &k in SEALED_OVERRIDE_ENV_VARS {
            cmd.env_remove(k);
        }
    }
}

/// Resolves the active verified `node_modules` directory for Node/Electron execution.
/// - In dev / full builds where `<repo_root>/node_modules` exists, returns it directly.
/// - In slim builds (no bundled `node_modules`), verifies `<user_data>/components/node-deps/<lockSha16>/`
///   against `package-lock.json` SHA-256 with zero symlinks / NTFS reparse points.
pub fn resolve_verified_node_deps(
    user_data: &Path,
    repo_root: &Path,
) -> Result<Option<PathBuf>, String> {
    let local_nm = repo_root.join("node_modules");
    if local_nm.is_dir() && !is_reparse_or_symlink(&local_nm).unwrap_or(true) {
        return Ok(Some(local_nm));
    }
    let lock_path = repo_root.join("package-lock.json");
    if !lock_path.is_file() {
        return Ok(None);
    }
    let lock_sha = sha256_file(&lock_path)?;
    let slot = &lock_sha[..16.min(lock_sha.len())];
    let base = user_data.join("components").join("node-deps");
    let install_dir = base.join(slot);
    let marker_path = install_dir.join("deps.json");
    let nm_dir = install_dir.join("node_modules");
    if !marker_path.is_file() || !nm_dir.is_dir() {
        return Ok(None);
    }
    assert_no_reparse_or_symlink(&marker_path, &base)?;
    assert_no_reparse_or_symlink(&nm_dir, &base)?;
    let raw = fs::read_to_string(&marker_path)
        .map_err(|e| format!("Failed reading node-deps marker: {e}"))?;
    let marker: serde_json::Value = serde_json::from_str(&raw)
        .map_err(|e| format!("Invalid node-deps marker: {e}"))?;
    let recorded = marker
        .get("packageLockSha256")
        .and_then(serde_json::Value::as_str)
        .unwrap_or("");
    if !ct_hex_eq(recorded, &lock_sha) {
        return Err("NODE_DEPS_TAMPERED: packageLockSha256 mismatch".into());
    }
    Ok(Some(nm_dir))
}

/// Applies a verified external `node_modules` directory to a sanitized Node/Electron command.
/// Must be called ONLY AFTER `sanitize_command_env` and ONLY with a path returned by
/// `resolve_verified_node_deps`.
pub fn apply_verified_node_deps_env(
    cmd: &mut std::process::Command,
    repo_root: &Path,
    node_modules: &Path,
) {
    if node_modules != repo_root.join("node_modules") {
        cmd.env("NODE_PATH", node_modules);
        cmd.env("CIBYP_VERIFIED_NODE_MODULES", node_modules);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn integrity_verifier_detects_modification_and_injected_files() {
        let tmp = std::env::temp_dir().join(format!(
            "cibyp-rs-integrity-test-{}",
            uuid::Uuid::new_v4().simple()
        ));
        fs::create_dir_all(tmp.join("src")).unwrap();
        let entry_file = tmp.join("src/index.js");
        fs::write(&entry_file, b"console.log('ok');\n").unwrap();
        let hash = sha256_file(&entry_file).unwrap();
        let entries = vec![IntegrityEntry {
            path: "src/index.js".into(),
            size: 19,
            sha256: hash,
        }];
        let root_sha = sha256_str(&canonical_entries_payload(&entries));
        let manifest = IntegrityManifest {
            v: 1,
            algorithm: "sha256".into(),
            version: "1.0.0".into(),
            protected_dirs: vec!["src".into()],
            file_count: 1,
            root_sha256: root_sha.clone(),
            entries,
        };
        fs::write(
            tmp.join(INTEGRITY_MANIFEST_NAME),
            serde_json::to_string_pretty(&manifest).unwrap(),
        )
        .unwrap();

        // 1. Clean tree passes with pinned root
        let ok = verify_source_tree(&tmp, Some(&root_sha)).unwrap();
        assert!(ok.ok && ok.sealed && ok.file_count == 1);

        // 2. Injecting an extra JS file is blocked
        let evil = tmp.join("src/evil.js");
        fs::write(&evil, b"evil()").unwrap();
        let err = verify_source_tree(&tmp, Some(&root_sha)).unwrap_err();
        assert!(err.contains("INTEGRITY_UNEXPECTED_FILE"), "got: {err}");
        fs::remove_file(&evil).unwrap();

        // 3. Tampering with declared file is blocked
        fs::write(&entry_file, b"console.log('xx');\n").unwrap();
        let err = verify_source_tree(&tmp, Some(&root_sha)).unwrap_err();
        assert!(err.contains("INTEGRITY_HASH_MISMATCH"), "got: {err}");

        // 4. Tampering with BOTH file AND manifest is blocked by pinned seal!
        let bad_entries = vec![IntegrityEntry {
            path: "src/index.js".into(),
            size: 19,
            sha256: sha256_file(&entry_file).unwrap(),
        }];
        let bad_root = sha256_str(&canonical_entries_payload(&bad_entries));
        let bad_manifest = IntegrityManifest {
            v: 1,
            algorithm: "sha256".into(),
            version: "1.0.0".into(),
            protected_dirs: vec!["src".into()],
            file_count: 1,
            root_sha256: bad_root,
            entries: bad_entries,
        };
        fs::write(
            tmp.join(INTEGRITY_MANIFEST_NAME),
            serde_json::to_string_pretty(&bad_manifest).unwrap(),
        )
        .unwrap();
        let err = verify_source_tree(&tmp, Some(&root_sha)).unwrap_err();
        assert!(err.contains("INTEGRITY_SEAL_MISMATCH"), "got: {err}");

        let _ = fs::remove_dir_all(&tmp);
    }
}
