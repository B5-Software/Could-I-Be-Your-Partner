// SPDX-License-Identifier: GPL-3.0-or-later
//! Desktop host workspaces, shared with src/main/services/workspace-lifecycle.js.
//! All registry mutations are serialized by AgentRuntime's sessions lock.
use cibyp_protocol::discovery::now_ms;
use cibyp_protocol::disk::{DataPaths, atomic_write_json, deep_merge, save_settings_patch};
use rand::Rng;
use serde_json::{Map, Value, json};
use sha2::{Digest, Sha256};
use std::fs;
use std::path::{Path, PathBuf};
use unicode_normalization::UnicodeNormalization;

pub struct Workspace {
    pub path: PathBuf,
    pub explicit: bool,
    pub name: String,
    managed: bool,
}

fn path_field(value: &Value) -> Option<PathBuf> {
    value
        .as_str()
        .map(str::trim)
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
}

fn unlinked(path: &Path) -> bool {
    path.is_absolute()
        && !path
            .components()
            .any(|c| matches!(c, std::path::Component::ParentDir))
        && path.ancestors().all(|p| match fs::symlink_metadata(p) {
            Ok(meta) => {
                #[cfg(windows)]
                {
                    use std::os::windows::fs::MetadataExt;
                    // Junctions also redirect a path without being reported as a symlink.
                    const REPARSE_POINT: u32 = 0x400;
                    if meta.file_attributes() & REPARSE_POINT != 0 {
                        return false;
                    }
                }
                meta.is_dir() && !meta.is_symlink()
            }
            Err(e) => e.kind() == std::io::ErrorKind::NotFound,
        })
}

pub fn base_dir(paths: &DataPaths, settings: &Value) -> PathBuf {
    if !paths.mini
        && let Some(base) = path_field(&settings["workspace"]["baseDir"]).filter(|p| unlinked(p))
    {
        return base;
    }
    paths.workspaces_dir.clone()
}

fn remember(
    paths: &DataPaths,
    settings: &mut Value,
    section: &str,
    path: &Path,
) -> Result<(), String> {
    let patch = json!({(section): {"lastWorkspace": path}});
    save_settings_patch(paths, &patch)?;
    deep_merge(settings, &patch);
    Ok(())
}

fn base36(mut n: u64, width: usize) -> String {
    let mut s = Vec::new();
    while n > 0 || s.len() < width {
        s.push(char::from_digit((n % 36) as u32, 36).unwrap());
        n /= 36;
    }
    s.into_iter().rev().collect()
}

fn clean_name(title: &str) -> Option<String> {
    let clean: String = title
        .nfkc()
        .map(|c| {
            if c < ' ' || r#"<>:"/\|?*"#.contains(c) {
                '-'
            } else {
                c
            }
        })
        .collect();
    let clean = clean.split_whitespace().collect::<Vec<_>>().join("-");
    let name: String = clean
        .trim_matches(['.', ' ', '-'])
        .chars()
        .take(64)
        .collect();
    let stem = name.split('.').next()?.to_ascii_lowercase();
    if name.is_empty()
        || matches!(stem.as_str(), "con" | "prn" | "aux" | "nul")
        || matches!(
            stem.as_bytes(),
            [b'c', b'o', b'm', b'1'..=b'9'] | [b'l', b'p', b't', b'1'..=b'9']
        )
    {
        return None;
    }
    Some(name)
}

struct Registry {
    file: PathBuf,
    rows: Map<String, Value>,
}

impl Registry {
    fn read(paths: &DataPaths) -> Result<Self, String> {
        let file = paths.data_dir.join("workspaces.json");
        let rows = match fs::read_to_string(&file) {
            Ok(s) => serde_json::from_str(s.trim_start_matches('\u{feff}'))
                .map_err(|e| format!("Invalid workspaces.json: {e}"))?,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Map::new(),
            Err(e) => return Err(e.to_string()),
        };
        Ok(Self { file, rows })
    }

    fn save(self) -> Result<(), String> {
        atomic_write_json(&self.file, &Value::Object(self.rows))
    }

    fn available(&self, path: &Path) -> bool {
        let candidate = path.to_string_lossy();
        let same = |v: &str| {
            if cfg!(windows) {
                v.eq_ignore_ascii_case(&candidate)
                    || (!v.is_ascii() && v.to_lowercase() == candidate.to_lowercase())
            } else {
                v == candidate
            }
        };
        matches!(fs::symlink_metadata(path), Err(e) if e.kind() == std::io::ErrorKind::NotFound)
            && !self.rows.iter().any(|(key, row)| {
                same(key)
                    || ["path", "actual", "storage", "displayPath"]
                        .iter()
                        .any(|k| row[k].as_str().is_some_and(same))
            })
    }
}

impl Workspace {
    fn selected(path: PathBuf) -> Self {
        Self {
            path,
            explicit: true,
            name: String::new(),
            managed: false,
        }
    }

    pub fn select(
        paths: &DataPaths,
        settings: &mut Value,
        mode: &str,
        path: PathBuf,
    ) -> Result<Self, String> {
        if !path.is_absolute() || !path.is_dir() {
            return Err("Choose an existing project directory".into());
        }
        if mode == "code" && !paths.mini {
            remember(paths, settings, "codeMode", &path)?;
        }
        Ok(Self::selected(path))
    }

    pub fn resolve(
        paths: &DataPaths,
        settings: &mut Value,
        mode: &str,
        opts: &Value,
        history: bool,
    ) -> Result<Self, String> {
        let given = ["codeWorkspacePath", "workspacePath", "workspace"]
            .into_iter()
            .filter(|k| *k != "codeWorkspacePath" || mode == "code")
            .find_map(|k| path_field(&opts[k]));
        if paths.mini {
            let path = given.unwrap_or_else(|| paths.workspaces_dir.clone());
            fs::create_dir_all(&path).map_err(|e| e.to_string())?;
            return Ok(Self::selected(path));
        }
        let base = base_dir(paths, settings);
        // Old Rust chat histories pointed at the shared container itself.
        if let Some(path) = given.filter(|p| {
            !(history
                && opts["engine"] == "rust"
                && opts["workspaceExplicit"] != true
                && *p == paths.user_data.join("workspaces"))
        }) {
            if !path.is_absolute() {
                return Err("Workspace path must be absolute".into());
            }
            if history {
                let managed = path.parent() == Some(&base) && opts["workspaceExplicit"] != true;
                return Ok(Self {
                    path,
                    managed,
                    explicit: opts["workspaceExplicit"].as_bool().unwrap_or(!managed),
                    name: opts["workspaceName"]
                        .as_str()
                        .unwrap_or_default()
                        .to_owned(),
                });
            }
            return Self::select(paths, settings, mode, path);
        }
        if !history
            && mode == "code"
            && let Some(path) = path_field(&settings["codeMode"]["lastWorkspace"])
                .filter(|p| p.is_absolute() && p.is_dir())
        {
            return Ok(Self::selected(path));
        }
        if !unlinked(&base) {
            return Err("Workspace base directory is unavailable".into());
        }
        let mut registry = Registry::read(paths)?;
        let now = now_ms();
        let path = (0..16)
            .map(|_| {
                let suffix = rand::thread_rng().gen_range(0..36u64.pow(4));
                base.join(format!("{}_{}", base36(now, 1), base36(suffix, 4)))
            })
            .find(|p| registry.available(p))
            .ok_or("Failed to allocate workspace")?;
        registry.rows.insert(path.to_string_lossy().into_owned(), json!({
            "path": path, "actual": path, "storage": path, "vmPath": null, "hostPath": null,
            "location": "host", "materialized": false, "created": now, "hasChat": history, "name": ""
        }));
        registry.save()?;
        remember(paths, settings, "workspace", &path)?;
        Ok(Self {
            path,
            managed: true,
            explicit: false,
            name: String::new(),
        })
    }

    pub fn first_message(
        &mut self,
        paths: &DataPaths,
        settings: &mut Value,
        title: &str,
    ) -> Result<(), String> {
        if !self.managed || self.explicit {
            return Ok(());
        }
        let mut registry = Registry::read(paths)?;
        let old = self.path.to_string_lossy().into_owned();
        let Some(mut record) = registry.rows.remove(&old) else {
            return Ok(());
        };
        if record["location"] != "host"
            || record["hasChat"] == true
            || record["path"] != old
            || record["actual"] != old
        {
            return Ok(());
        }
        let mut target = self.path.clone();
        if record["name"] == ""
            && record["materialized"] == false
            && matches!(fs::symlink_metadata(&self.path), Err(e) if e.kind() == std::io::ErrorKind::NotFound)
            && let Some(name) = clean_name(title)
        {
            let suffix = hex::encode(Sha256::digest(old.as_bytes()));
            if let Some(dest) = [name.clone(), format!("{name}-{}", &suffix[..6])]
                .into_iter()
                .map(|n| self.path.with_file_name(n))
                .find(|p| registry.available(p))
            {
                target = dest;
                deep_merge(
                    &mut record,
                    &json!({
                        "path": target, "actual": target, "storage": target, "displayPath": target,
                        "name": name, "namedAt": now_ms()
                    }),
                );
            }
        }
        record["hasChat"] = json!(true);
        let name = record["name"].as_str().unwrap_or_default().to_owned();
        registry
            .rows
            .insert(target.to_string_lossy().into_owned(), record);
        registry.save()?;
        self.path = target;
        self.name = name;
        if settings["workspace"]["lastWorkspace"] == old && self.path != Path::new(&old) {
            remember(paths, settings, "workspace", &self.path)?;
        }
        Ok(())
    }

    pub fn materialize(&self, paths: &DataPaths) -> Result<(), String> {
        if !self.managed {
            return self
                .path
                .is_dir()
                .then_some(())
                .ok_or_else(|| "Selected project directory is unavailable".into());
        }
        if !unlinked(&self.path) {
            return Err("Unsafe workspace path".into());
        }
        if self.path.is_dir() {
            return Ok(());
        }
        let mut registry = Registry::read(paths)?;
        let record = registry.rows.get_mut(self.path.to_string_lossy().as_ref());
        if let Some(record) = record {
            if record["location"] != "host" {
                return Err("Workspace requires a different runtime".into());
            }
            record["materialized"] = json!(true);
        }
        fs::create_dir_all(&self.path).map_err(|e| e.to_string())?;
        registry.save()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn title_is_only_one_safe_directory_component() {
        for title in ["...", "./../", "CON.txt", "LPT9", "aux", "NUL", "COM1.log"] {
            assert_eq!(clean_name(title), None, "{title}");
        }
        assert_eq!(
            clean_name("..\u{ff0f} Hello   World:*? "),
            Some("Hello-World".into())
        );
        assert_eq!(clean_name("A/B\\C").as_deref(), Some("A-B-C"));
    }

    #[test]
    fn parallel_drafts_and_legacy_history_do_not_share_a_directory() {
        let root = std::env::temp_dir().join(format!("cibyp-workspaces-{}", uuid::Uuid::new_v4()));
        let paths = DataPaths::for_desktop(root.clone());
        let base = root.join("documents");
        let mut settings = json!({"workspace":{"baseDir":base}});
        let mut first =
            Workspace::resolve(&paths, &mut settings, "chat", &json!({}), false).unwrap();
        let mut second =
            Workspace::resolve(&paths, &mut settings, "babe", &json!({}), false).unwrap();
        assert_ne!(first.path, second.path);
        first
            .first_message(&paths, &mut settings, "Test title")
            .unwrap();
        assert_eq!(first.path, base.join("Test-title"));
        assert_eq!(settings["workspace"]["lastWorkspace"], json!(second.path));
        second
            .first_message(&paths, &mut settings, "Test title")
            .unwrap();
        assert_ne!(first.path, second.path);
        assert!(!first.path.exists() && !second.path.exists());
        let old = paths.user_data.join("workspaces");
        fs::create_dir_all(&old).unwrap();
        fs::write(old.join("keep.txt"), "original").unwrap();
        let restored = Workspace::resolve(
            &paths,
            &mut settings,
            "chat",
            &json!({"engine":"rust","workspace":old}),
            true,
        )
        .unwrap();
        assert_eq!(restored.path.parent(), Some(base.as_path()));
        assert_eq!(
            fs::read_to_string(old.join("keep.txt")).unwrap(),
            "original"
        );
        let mut manual = Workspace::select(&paths, &mut settings, "chat", old.clone()).unwrap();
        manual
            .first_message(&paths, &mut settings, "Do not rename")
            .unwrap();
        assert_eq!(manual.path, old);
        fs::remove_dir_all(root).unwrap();
    }
}
