// SPDX-License-Identifier: GPL-3.0-or-later
use std::{
    collections::{BTreeMap, BTreeSet, HashMap},
    env, fs,
    path::{Path, PathBuf},
};

fn hex4(bytes: &[u8], i: &mut usize) -> u16 {
    let mut v = 0u16;
    for _ in 0..4 {
        let b = bytes[*i];
        *i += 1;
        let d = match b {
            b'0'..=b'9' => (b - b'0') as u16,
            b'a'..=b'f' => (b - b'a' + 10) as u16,
            b'A'..=b'F' => (b - b'A' + 10) as u16,
            _ => panic!("invalid unicode escape in locale JSON"),
        };
        v = (v << 4) | d;
    }
    v
}

fn skip_ws(bytes: &[u8], i: &mut usize) {
    while *i < bytes.len() && matches!(bytes[*i], b' ' | b'\n' | b'\r' | b'\t') {
        *i += 1;
    }
}

fn parse_json_str(bytes: &[u8], i: &mut usize) -> String {
    assert_eq!(bytes[*i], b'"', "expected string quote at offset {}", *i);
    *i += 1;
    let mut out = String::new();
    while *i < bytes.len() {
        let b = bytes[*i];
        *i += 1;
        if b == b'"' {
            return out;
        }
        if b == b'\\' {
            let e = bytes[*i];
            *i += 1;
            match e {
                b'"' => out.push('"'),
                b'\\' => out.push('\\'),
                b'/' => out.push('/'),
                b'b' => out.push('\u{0008}'),
                b'f' => out.push('\u{000c}'),
                b'n' => out.push('\n'),
                b'r' => out.push('\r'),
                b't' => out.push('\t'),
                b'u' => {
                    let u1 = hex4(bytes, i);
                    if (0xD800..=0xDBFF).contains(&u1) {
                        assert_eq!(bytes[*i], b'\\');
                        assert_eq!(bytes[*i + 1], b'u');
                        *i += 2;
                        let u2 = hex4(bytes, i);
                        let code =
                            0x10000 + (((u1 as u32 - 0xD800) << 10) | (u2 as u32 - 0xDC00));
                        out.push(char::from_u32(code).expect("valid surrogate pair"));
                    } else {
                        out.push(char::from_u32(u1 as u32).expect("valid unicode scalar"));
                    }
                }
                _ => panic!("unknown escape \\{} in locale JSON", e as char),
            }
        } else {
            let start = *i - 1;
            // Decode UTF-8 char boundary safely
            let ch_len = if b < 0x80 {
                1
            } else if b & 0xE0 == 0xC0 {
                2
            } else if b & 0xF0 == 0xE0 {
                3
            } else {
                4
            };
            *i = start + ch_len;
            let s = std::str::from_utf8(&bytes[start..*i]).expect("valid utf-8 in locale JSON");
            out.push_str(s);
        }
    }
    panic!("unterminated string in locale JSON");
}

fn parse_flat_json(src: &str) -> BTreeMap<String, String> {
    let bytes = src.as_bytes();
    let mut i = 0;
    // Skip optional UTF-8 BOM
    if bytes.starts_with(&[0xEF, 0xBB, 0xBF]) {
        i = 3;
    }
    skip_ws(bytes, &mut i);
    assert_eq!(bytes[i], b'{', "locale JSON must be an object");
    i += 1;
    let mut map = BTreeMap::new();
    loop {
        skip_ws(bytes, &mut i);
        if bytes[i] == b'}' {
            break;
        }
        let k = parse_json_str(bytes, &mut i);
        skip_ws(bytes, &mut i);
        assert_eq!(bytes[i], b':');
        i += 1;
        skip_ws(bytes, &mut i);
        let v = parse_json_str(bytes, &mut i);
        map.insert(k, v);
        skip_ws(bytes, &mut i);
        if bytes[i] == b',' {
            i += 1;
        } else {
            assert_eq!(bytes[i], b'}');
            break;
        }
    }
    map
}

fn has_han(s: &str) -> bool {
    s.chars().any(|c| ('\u{3400}'..='\u{9fff}').contains(&c))
}

fn collect_rs_keys(dir: &Path, out: &mut BTreeSet<String>) {
    let markers: &[&[u8]] = &[b"tr(\"", b"tf(\"", b"zh(\"", b"zh_eq("];
    for entry in fs::read_dir(dir).unwrap() {
        let p = entry.unwrap().path();
        if p.is_dir() {
            collect_rs_keys(&p, out);
        } else if p.extension().is_some_and(|e| e == "rs") {
            let src = fs::read_to_string(&p).unwrap();
            println!("cargo:rerun-if-changed={}", p.display());
            let bytes = src.as_bytes();
            let mut i = 0;
            while i < bytes.len() {
                if i + 1 < bytes.len() && bytes[i] == b'/' && bytes[i + 1] == b'/' {
                    while i < bytes.len() && bytes[i] != b'\n' {
                        i += 1;
                    }
                    continue;
                }
                let prev_ok =
                    i == 0 || (!bytes[i - 1].is_ascii_alphanumeric() && bytes[i - 1] != b'_');
                if prev_ok
                    && let Some(marker) = markers.iter().find(|m| bytes[i..].starts_with(m))
                {
                    let scan_end = (i + marker.len() + 32).min(bytes.len());
                    if let Some(rel_q) = bytes[i..scan_end].iter().position(|&b| b == b'"') {
                        let start = i + rel_q + 1;
                        if let Some(rel_end) = bytes[start..].iter().position(|&b| b == b'"')
                            && let Ok(key) = std::str::from_utf8(&bytes[start..start + rel_end])
                        {
                            if !key.is_empty()
                                && !key.contains('\\')
                                && !key.contains('\n')
                                && key.contains('.')
                            {
                                assert!(
                                    !has_han(key),
                                    "Non-ASCII Han key found in {}: {}",
                                    p.display(),
                                    key
                                );
                                out.insert(key.to_owned());
                            }
                            i = start + rel_end + 1;
                            continue;
                        }
                    }
                }
                i += 1;
            }
        }
    }
}

fn generate_locales(out: &Path) {
    let loc_dir = PathBuf::from("../../src/shared/locales");
    let mut dicts: HashMap<&str, BTreeMap<String, String>> = HashMap::new();
    for lang in ["zh-CN", "en", "de"] {
        let p = loc_dir.join(format!("{lang}.json"));
        println!("cargo:rerun-if-changed={}", p.display());
        let src = fs::read_to_string(&p)
            .unwrap_or_else(|e| panic!("Missing locale file {}: {e}", p.display()));
        dicts.insert(lang, parse_flat_json(&src));
    }
    let zh = &dicts["zh-CN"];
    let en = &dicts["en"];
    let de = &dicts["de"];
    assert_eq!(
        zh.keys().collect::<Vec<_>>(),
        en.keys().collect::<Vec<_>>(),
        "Locale key mismatch between zh-CN.json and en.json"
    );
    assert_eq!(
        zh.keys().collect::<Vec<_>>(),
        de.keys().collect::<Vec<_>>(),
        "Locale key mismatch between zh-CN.json and de.json"
    );

    let mut needed = BTreeSet::new();
    collect_rs_keys(Path::new("src"), &mut needed);
    let prefixes = [
        "v3.",
        "core.caspanel.",
        "ui.approval.",
        "ui.compaction.",
        "tray.",
        "common.",
        "tool.desc.",
        "tool.category.",
        "ui.frontend.",
        "ui.settingsHelp.",
        "ui.settingsOverview.",
        "ui.sidebar.",
        "ui.titlebar.",
        "ui.chat.",
        "ui.code.",
        "ui.babe.",
        "ui.modal.",
        "ui.remote.",
        "ui.language.",
        "ui.camera.",
        "ui.reasoning.",
        "panel.",
    ];
    let mut selected: BTreeSet<&String> = BTreeSet::new();
    for k in zh.keys() {
        if needed.contains(k) || prefixes.iter().any(|p| k.starts_with(p)) {
            selected.insert(k);
        }
    }

    let mut rs = String::from(
        "pub static LOCALES: &[(&str, &str, &str, &str)] = &[\n",
    );
    for k in selected {
        rs.push_str(&format!(
            "    ({:?}, {:?}, {:?}, {:?}),\n",
            k.as_str(),
            zh[k].as_str(),
            en[k].as_str(),
            de[k].as_str(),
        ));
    }
    rs.push_str("];\n");
    fs::write(out.join("locales.rs"), rs).unwrap();
}

fn main() {
    let icons = PathBuf::from("../../node_modules/@tabler/icons");
    let mut src = String::from("pub fn asset(name:&str) -> &'static str {match name {\n");
    let names = concat!(
        "layout-sidebar layout-sidebar-right layout-dashboard plus search message-circle messages message-dots message-plus message-2 ",
        "settings sun moon chevron-down chevron-right chevron-up arrow-up arrow-down arrow-up-right arrow-left arrow-right arrow-back-up ",
        "copy paperclip cpu x minus square squares check spy history bulb code pencil list-check list circle-dashed circle ",
        "square-rounded-plus adjustments-horizontal adjustments device-desktop cloud stack-2 refresh reload rotate rotate-clockwise restore ",
        "file-text file-code file-import file-export file-plus file-description files folder folder-open folder-plus folder-symlink dots ",
        "square-rounded heart sitemap chart-line chart-bar bolt briefcase-2 database brain info-circle terminal download cloud-download upload ",
        "trash trash-x wand wallet tools gauge math users toggle-right shield-half shield shield-check shield-lock activity external-link ",
        "player-play player-stop player-pause player-skip-forward player-track-next device-gamepad-2 geometry edit bell microphone ",
        "world lock lock-open key key-off sparkles star circle-check circle-x circle-minus alert-circle alert-triangle plug book filter ",
        "robot keyboard camera camera-plus photo photo-plus git-branch git-commit git-compare brand-git puzzle palette home user scale ",
        "arrows-minimize arrows-maximize arrows-sort archive typography language mail server network dice stethoscope bug hash diamond cat ",
        "app-window receipt coins eye eye-off chevron-left bookmark clipboard compass device-floppy help inbox link login logout ",
        "brand-python brand-nodejs brand-javascript tool ",
        "maximize minimize pin pinned qrcode scan send table tag test-pipe volume zoom-in zoom-out zoom-reset ban backspace eraser corner-down-left"
    );
    let unique: BTreeSet<&str> = names.split_whitespace().collect();
    for name in unique {
        let path = icons.join(format!("icons/outline/{name}.svg"));
        println!("cargo:rerun-if-changed={}", path.display());
        let svg = fs::read_to_string(&path)
            .unwrap_or_else(|_| panic!("Missing @tabler/icons outline SVG: {name}"));
        src.push_str(&format!("{name:?} => {svg:?},\n"));
    }
    src.push_str("_=>unreachable!(\"unknown icon {name}\")}}");
    let out = PathBuf::from(env::var_os("OUT_DIR").unwrap());
    fs::write(out.join("icons.rs"), src).unwrap();
    fs::copy(icons.join("LICENSE"), out.join("tabler-license.txt")).unwrap();
    generate_locales(&out);
}
