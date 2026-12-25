// SPDX-License-Identifier: GPL-3.0-or-later
//! Native pure-Rust RIME-style Chinese / English / German IME engine for GUI V3.
//!
//! Reads the paged binary index (`assets/ime/ime-dict-zh.idx`, with fallback to
//! `ime-dict-zh.json.gz`), `ime-dict-en.js`, and `ime-dict-de.js`, and shares the
//! exact `v3-ime-userdb.json` UserDB format with the Node bridge so typing runs
//! synchronously in-process with sub-millisecond latency and zero Node memory cost.

use crate::ui_types::{KeyboardCandidates, KeyboardConfig};
use flate2::read::{DeflateDecoder, GzDecoder};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, HashMap, HashSet, VecDeque},
    fs::{self, File},
    io::{Read, Seek, SeekFrom},
    path::{Path, PathBuf},
};

const MAX_NODES: usize = 128;
const MAX_EDGES: usize = 4096;
const PAGE_CACHE_LIMIT: usize = 12;
const USERDB_MAX_CODES: usize = 3000;
const USERDB_MAX_BIGRAMS: usize = 1500;
const USERDB_DECAY_LAMBDA: f64 = 0.0025;

// Common Chinese bigram priors (Unicode-escaped to satisfy zero literal Han in non-test Rust).
const COMMON_BIGRAMS: &[&str] = &[
    "\u{6211}|\u{60f3}", "\u{6211}|\u{8981}", "\u{6211}|\u{662f}", "\u{6211}|\u{5728}",
    "\u{6211}|\u{4eec}", "\u{6211}|\u{7684}", "\u{6211}|\u{4f1a}", "\u{6211}|\u{80fd}",
    "\u{6211}|\u{4e0d}", "\u{6211}|\u{4e5f}", "\u{6211}|\u{5c31}", "\u{6211}|\u{53bb}",
    "\u{4f60}|\u{597d}", "\u{4f60}|\u{662f}", "\u{4f60}|\u{7684}", "\u{4f60}|\u{4eec}",
    "\u{4f60}|\u{80fd}", "\u{4f60}|\u{8981}", "\u{4f60}|\u{770b}", "\u{4f60}|\u{8bf4}",
    "\u{4ed6}|\u{4eec}", "\u{5979}|\u{4eec}", "\u{5b83}|\u{4eec}", "\u{8fd9}|\u{4e2a}",
    "\u{90a3}|\u{4e2a}", "\u{4e00}|\u{4e2a}", "\u{4e0d}|\u{662f}", "\u{53ef}|\u{4ee5}",
    "\u{4e0d}|\u{80fd}", "\u{6ca1}|\u{6709}", "\u{5df2}|\u{7ecf}",
    "\u{4eca}\u{5929}|\u{5929}\u{6c14}", "\u{5929}\u{6c14}|\u{771f}\u{597d}",
    "\u{6211}\u{60f3}|\u{53bb}", "\u{6211}\u{60f3}|\u{5403}",
    "\u{60f3}\u{53bb}|\u{516c}\u{56ed}", "\u{60f3}\u{5403}|\u{5348}\u{996d}",
    "\u{4eba}\u{5de5}|\u{667a}\u{80fd}", "\u{8f93}\u{5165}|\u{6cd5}",
    "\u{5de5}\u{4f5c}|\u{533a}", "\u{4ee3}\u{7801}|\u{5ba1}\u{67e5}",
    "\u{81ea}\u{52a8}|\u{5316}",
];

const FUZZY_INITIAL_PAIRS: &[(&str, &str)] = &[
    ("zh", "z"),
    ("ch", "c"),
    ("sh", "s"),
    ("n", "l"),
    ("f", "h"),
    ("r", "l"),
];

const FUZZY_FINAL_PAIRS: &[(&str, &str)] = &[
    ("ang", "an"),
    ("eng", "en"),
    ("ing", "in"),
    ("iang", "ian"),
    ("uang", "uan"),
];

fn zh_punct(ch: char) -> Option<&'static str> {
    match ch {
        ',' => Some("\u{ff0c}"),
        '.' => Some("\u{3002}"),
        '?' => Some("\u{ff1f}"),
        '!' => Some("\u{ff01}"),
        ';' => Some("\u{ff1b}"),
        ':' => Some("\u{ff1a}"),
        '(' => Some("\u{ff08}"),
        ')' => Some("\u{ff09}"),
        '[' => Some("\u{3010}"),
        ']' => Some("\u{3011}"),
        '<' => Some("\u{300a}"),
        '>' => Some("\u{300b}"),
        '\\' => Some("\u{3001}"),
        '^' => Some("\u{2026}\u{2026}"),
        '_' => Some("\u{2014}\u{2014}"),
        _ => None,
    }
}

fn de_upper(ch: char) -> Option<&'static str> {
    match ch {
        '\u{00e4}' => Some("\u{00c4}"),
        '\u{00f6}' => Some("\u{00d6}"),
        '\u{00fc}' => Some("\u{00dc}"),
        '\u{00df}' => Some("\u{1e9e}"),
        _ => None,
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Schema {
    Quanpin,
    Xiaohe,
    Zrm,
    Ms,
}

impl Schema {
    fn from_str(s: &str) -> Self {
        match s {
            "xiaohe" => Self::Xiaohe,
            "zrm" => Self::Zrm,
            "ms" => Self::Ms,
            _ => Self::Quanpin,
        }
    }

    fn initial_map(self, c: char) -> Option<&'static str> {
        match self {
            Self::Quanpin => None,
            Self::Xiaohe | Self::Zrm | Self::Ms => match c {
                'u' => Some("sh"),
                'i' => Some("ch"),
                'v' => Some("zh"),
                _ => None,
            },
        }
    }

    fn finals(self, c: char) -> &'static [&'static str] {
        match self {
            Self::Quanpin => &[],
            Self::Xiaohe => match c {
                'q' => &["iu"], 'w' => &["ei"], 'e' => &["e"], 'r' => &["uan"],
                't' => &["ue", "ve"], 'y' => &["un"], 'u' => &["u"], 'i' => &["i"],
                'o' => &["uo", "o"], 'p' => &["ie"], 'a' => &["a"], 's' => &["iong", "ong"],
                'd' => &["ai"], 'f' => &["en"], 'g' => &["eng"], 'h' => &["ang"],
                'j' => &["an"], 'k' => &["uai", "ing"], 'l' => &["uang", "iang"],
                'z' => &["ou"], 'x' => &["ia", "ua"], 'c' => &["ao"], 'v' => &["ui", "v"],
                'b' => &["in"], 'n' => &["iao"], 'm' => &["ian"],
                _ => &[],
            },
            Self::Zrm => match c {
                'q' => &["iu"], 'w' => &["ia", "ua"], 'e' => &["e"], 'r' => &["uan", "er"],
                't' => &["ue", "ve"], 'y' => &["uai", "ing"], 'u' => &["u"], 'i' => &["i"],
                'o' => &["uo", "o"], 'p' => &["un"], 'a' => &["a"], 's' => &["iong", "ong"],
                'd' => &["uang", "iang"], 'f' => &["en"], 'g' => &["eng"], 'h' => &["ang"],
                'j' => &["an"], 'k' => &["ao"], 'l' => &["ai"], 'z' => &["ei"],
                'x' => &["ie"], 'c' => &["iao"], 'v' => &["ui", "v"], 'b' => &["ou"],
                'n' => &["in"], 'm' => &["ian"],
                _ => &[],
            },
            Self::Ms => match c {
                'q' => &["iu"], 'w' => &["ia", "ua"], 'e' => &["e"], 'r' => &["uan", "er"],
                't' => &["ue"], 'y' => &["uai", "v"], 'u' => &["u"], 'i' => &["i"],
                'o' => &["uo", "o"], 'p' => &["un"], 'a' => &["a"], 's' => &["iong", "ong"],
                'd' => &["uang", "iang"], 'f' => &["en"], 'g' => &["eng"], 'h' => &["ang"],
                'j' => &["an"], 'k' => &["ao"], 'l' => &["ai"], 'z' => &["ei"],
                'x' => &["ie"], 'c' => &["iao"], 'v' => &["ui", "ve"], 'b' => &["ou"],
                'n' => &["in"], 'm' => &["ian"],
                _ => &[],
            },
        }
    }

    fn zero_initial(self, pair: &str) -> Option<&'static str> {
        match self {
            Self::Quanpin => None,
            Self::Xiaohe | Self::Zrm => match pair {
                "aa" => Some("a"), "ai" => Some("ai"), "an" => Some("an"), "ah" => Some("ang"),
                "ao" => Some("ao"), "ee" => Some("e"), "ei" => Some("ei"), "en" => Some("en"),
                "eg" => Some("eng"), "er" => Some("er"), "oo" => Some("o"), "ou" => Some("ou"),
                _ => None,
            },
            Self::Ms => match pair {
                "oa" => Some("a"), "ol" => Some("ai"), "oj" => Some("an"), "oh" => Some("ang"),
                "ok" => Some("ao"), "oe" => Some("e"), "oz" => Some("ei"), "of" => Some("en"),
                "og" => Some("eng"), "or" => Some("er"), "oo" => Some("o"), "ob" => Some("ou"),
                _ => None,
            },
        }
    }
}

/* =========================================================================
 * 1. Paged Binary Index Reader (CIBYPIME v1) + Gzip Fallback
 * ========================================================================= */

type WordList = Vec<(String, f64)>;

#[derive(Deserialize)]
struct IndexDirectory {
    v: u32,
    #[serde(rename = "sourceSize")]
    source_size: Option<u64>,
    syll: Vec<String>,
    chars: HashMap<String, WordList>,
    words: Vec<(String, u64, u64)>,
    abbr: Vec<(String, u64, u64)>,
}

#[derive(Deserialize)]
struct FullGzDict {
    syll: Vec<String>,
    chars: HashMap<String, WordList>,
    words: HashMap<String, WordList>,
    abbr: HashMap<String, WordList>,
    #[serde(default)]
    codes: Vec<String>,
}

struct PageCache {
    entries: HashMap<u64, BTreeMap<String, WordList>>,
    order: VecDeque<u64>,
}

impl PageCache {
    fn new() -> Self {
        Self {
            entries: HashMap::new(),
            order: VecDeque::new(),
        }
    }

    fn get(&mut self, offset: u64) -> Option<&BTreeMap<String, WordList>> {
        if self.entries.contains_key(&offset) {
            if let Some(pos) = self.order.iter().position(|&o| o == offset) {
                self.order.remove(pos);
                self.order.push_back(offset);
            }
            self.entries.get(&offset)
        } else {
            None
        }
    }

    fn insert(&mut self, offset: u64, page: BTreeMap<String, WordList>) -> &BTreeMap<String, WordList> {
        if !self.entries.contains_key(&offset) {
            while self.order.len() >= PAGE_CACHE_LIMIT {
                if let Some(old) = self.order.pop_front() {
                    self.entries.remove(&old);
                }
            }
            self.order.push_back(offset);
        }
        self.entries.entry(offset).or_insert(page)
    }
}

enum ZhStorage {
    Paged {
        file: File,
        words_pages: Vec<(String, u64, u64)>,
        abbr_pages: Vec<(String, u64, u64)>,
        cache: PageCache,
    },
    InMemory {
        words: HashMap<String, WordList>,
        abbr: HashMap<String, WordList>,
        codes: Vec<String>,
    },
}

struct ZhDict {
    syll: Vec<String>,
    chars: HashMap<String, WordList>,
    storage: ZhStorage,
}

fn floor_page(pages: &[(String, u64, u64)], key: &str) -> usize {
    let mut lo = 0usize;
    let mut hi = pages.len();
    while lo < hi {
        let mid = (lo + hi) >> 1;
        if pages[mid].0.as_str() <= key {
            lo = mid + 1;
        } else {
            hi = mid;
        }
    }
    lo.saturating_sub(1)
}

fn read_exact_at(file: &mut File, offset: u64, len: u64) -> Result<Vec<u8>, String> {
    if len == 0 || len > 4 * 1024 * 1024 {
        return Err("Invalid dictionary page".into());
    }
    file.seek(SeekFrom::Start(offset))
        .map_err(|e| e.to_string())?;
    let mut buf = vec![0u8; len as usize];
    file.read_exact(&mut buf).map_err(|e| e.to_string())?;
    Ok(buf)
}

impl ZhDict {
    fn open_paged(idx_path: &Path, expected_source_size: Option<u64>) -> Result<Self, String> {
        let mut file = File::open(idx_path).map_err(|e| e.to_string())?;
        let mut header = [0u8; 16];
        file.read_exact(&mut header).map_err(|e| e.to_string())?;
        if &header[0..8] != b"CIBYPIME" {
            return Err("Invalid IME index".into());
        }
        let dir_off = u32::from_le_bytes([header[8], header[9], header[10], header[11]]) as u64;
        let dir_len = u32::from_le_bytes([header[12], header[13], header[14], header[15]]) as u64;
        let dir_bytes = read_exact_at(&mut file, dir_off, dir_len)?;
        let dir: IndexDirectory =
            serde_json::from_slice(&dir_bytes).map_err(|e| e.to_string())?;
        if dir.v != 1 {
            return Err("Unsupported IME index version".into());
        }
        if let (Some(want), Some(have)) = (expected_source_size, dir.source_size)
            && want != have
        {
            return Err("Outdated IME index".into());
        }
        Ok(Self {
            syll: dir.syll,
            chars: dir.chars,
            storage: ZhStorage::Paged {
                file,
                words_pages: dir.words,
                abbr_pages: dir.abbr,
                cache: PageCache::new(),
            },
        })
    }

    fn open_gz(gz_path: &Path) -> Result<Self, String> {
        let file = File::open(gz_path).map_err(|e| e.to_string())?;
        let mut decoder = GzDecoder::new(file);
        let mut raw = Vec::new();
        decoder.read_to_end(&mut raw).map_err(|e| e.to_string())?;
        let mut full: FullGzDict = serde_json::from_slice(&raw).map_err(|e| e.to_string())?;
        if full.codes.is_empty() {
            full.codes = full.words.keys().cloned().collect();
            full.codes.sort();
        }
        Ok(Self {
            syll: full.syll,
            chars: full.chars,
            storage: ZhStorage::InMemory {
                words: full.words,
                abbr: full.abbr,
                codes: full.codes,
            },
        })
    }

    fn load_page<'a>(
        file: &mut File,
        cache: &'a mut PageCache,
        offset: u64,
        len: u64,
    ) -> Option<&'a BTreeMap<String, WordList>> {
        if cache.entries.contains_key(&offset) {
            return cache.get(offset);
        }
        let compressed = read_exact_at(file, offset, len).ok()?;
        let mut decoder = DeflateDecoder::new(&compressed[..]);
        let mut inflated = Vec::new();
        decoder.read_to_end(&mut inflated).ok()?;
        let rows: Vec<(String, WordList)> = serde_json::from_slice(&inflated).ok()?;
        let map: BTreeMap<String, WordList> = rows.into_iter().collect();
        Some(cache.insert(offset, map))
    }

    fn lookup_words(&mut self, code: &str) -> Option<WordList> {
        match &mut self.storage {
            ZhStorage::Paged {
                file,
                words_pages,
                cache,
                ..
            } => {
                if words_pages.is_empty() || code < words_pages[0].0.as_str() {
                    return None;
                }
                let idx = floor_page(words_pages, code);
                let (_, off, len) = words_pages[idx];
                Self::load_page(file, cache, off, len)?
                    .get(code)
                    .cloned()
            }
            ZhStorage::InMemory { words, .. } => words.get(code).cloned(),
        }
    }

    fn lookup_abbr(&mut self, code: &str) -> Option<WordList> {
        match &mut self.storage {
            ZhStorage::Paged {
                file,
                abbr_pages,
                cache,
                ..
            } => {
                if abbr_pages.is_empty() || code < abbr_pages[0].0.as_str() {
                    return None;
                }
                let idx = floor_page(abbr_pages, code);
                let (_, off, len) = abbr_pages[idx];
                Self::load_page(file, cache, off, len)?
                    .get(code)
                    .cloned()
            }
            ZhStorage::InMemory { abbr, .. } => abbr.get(code).cloned(),
        }
    }

    fn prefix_word_entries(&mut self, prefix: &str, limit: usize) -> Vec<(String, WordList)> {
        let mut out = Vec::new();
        match &mut self.storage {
            ZhStorage::Paged {
                file,
                words_pages,
                cache,
                ..
            } => {
                if words_pages.is_empty() {
                    return out;
                }
                let start_page = floor_page(words_pages, prefix);
                for page_idx in start_page..words_pages.len() {
                    let (_, off, len) = words_pages[page_idx];
                    let Some(map) = Self::load_page(file, cache, off, len) else {
                        break;
                    };
                    for (k, v) in map.range(prefix.to_owned()..) {
                        if !k.starts_with(prefix) {
                            return out;
                        }
                        out.push((k.clone(), v.clone()));
                        if out.len() >= limit {
                            return out;
                        }
                    }
                }
            }
            ZhStorage::InMemory { words, codes, .. } => {
                let start = codes.partition_point(|k| k.as_str() < prefix);
                for k in &codes[start..] {
                    if !k.starts_with(prefix) {
                        break;
                    }
                    if let Some(v) = words.get(k) {
                        out.push((k.clone(), v.clone()));
                        if out.len() >= limit {
                            break;
                        }
                    }
                }
            }
        }
        out
    }
}

/* =========================================================================
 * 2. RIME UserDB (Compatible with data/v3-ime-userdb.json)
 * ========================================================================= */

#[derive(Default, Clone, Serialize, Deserialize)]
struct UserRec {
    #[serde(default)]
    c: u32,
    #[serde(default)]
    t: u64,
}

#[derive(Serialize, Deserialize)]
struct UserDbFile {
    #[serde(default = "default_tick")]
    tick: u64,
    #[serde(default)]
    entries: HashMap<String, HashMap<String, UserRec>>,
    #[serde(default)]
    bigrams: HashMap<String, UserRec>,
}

fn default_tick() -> u64 {
    1
}

impl Default for UserDbFile {
    fn default() -> Self {
        Self {
            tick: 1,
            entries: HashMap::new(),
            bigrams: HashMap::new(),
        }
    }
}

struct RimeUserDb {
    path: Option<PathBuf>,
    data: UserDbFile,
    loaded: bool,
    common_bigrams: HashSet<&'static str>,
}

impl RimeUserDb {
    fn new(path: Option<PathBuf>) -> Self {
        Self {
            path,
            data: UserDbFile::default(),
            loaded: false,
            common_bigrams: COMMON_BIGRAMS.iter().copied().collect(),
        }
    }

    fn set_path(&mut self, path: Option<PathBuf>) {
        if self.path != path {
            self.path = path;
            self.data = UserDbFile::default();
            self.loaded = false;
        }
    }

    fn load(&mut self) {
        if self.loaded {
            return;
        }
        self.loaded = true;
        let Some(path) = &self.path else {
            return;
        };
        if let Ok(raw) = fs::read_to_string(path)
            && let Ok(mut parsed) = serde_json::from_str::<UserDbFile>(&raw)
        {
            if parsed.tick == 0 {
                parsed.tick = 1;
            }
            self.data = parsed;
        }
    }

    fn save(&self) {
        let Some(path) = &self.path else {
            return;
        };
        if let Some(parent) = path.parent() {
            let _ = fs::create_dir_all(parent);
        }
        if let Ok(json) = serde_json::to_string(&self.data) {
            let tmp = path.with_extension(format!("json.{}.tmp", std::process::id()));
            if fs::write(&tmp, json).is_ok() {
                let _ = fs::rename(&tmp, path);
            }
        }
    }

    fn record(&mut self, code: &str, word: &str, prev_word: &str) {
        if code.is_empty() || word.is_empty() {
            return;
        }
        self.load();
        let norm: String = code
            .chars()
            .filter(|c| c.is_ascii_alphabetic())
            .map(|c| c.to_ascii_lowercase())
            .collect();
        if norm.is_empty() {
            return;
        }
        self.data.tick = self.data.tick.saturating_add(1);
        let tick = self.data.tick;
        let bucket = self.data.entries.entry(norm).or_default();
        let rec = bucket.entry(word.to_owned()).or_insert(UserRec { c: 0, t: tick });
        rec.c = (rec.c + 1).min(10000);
        rec.t = tick;

        if !prev_word.is_empty()
            && prev_word.chars().count() <= 6
            && word.chars().count() <= 6
        {
            let bg_key = format!("{prev_word}|{word}");
            let bg = self
                .data
                .bigrams
                .entry(bg_key)
                .or_insert(UserRec { c: 0, t: tick });
            bg.c = (bg.c + 1).min(5000);
            bg.t = tick;
        }
        self.prune();
        self.save();
    }

    fn lookup(&mut self, code: &str) -> Vec<(String, f64)> {
        self.load();
        let Some(bucket) = self.data.entries.get(code) else {
            return Vec::new();
        };
        let tick = self.data.tick;
        let mut out = Vec::new();
        for (word, rec) in bucket {
            let age = tick.saturating_sub(rec.t) as f64;
            let eff = (rec.c.max(1) as f64) * (-USERDB_DECAY_LAMBDA * age).exp();
            if eff > 0.05 {
                out.push((word.clone(), eff));
            }
        }
        out.sort_by(|a, b| b.1.total_cmp(&a.1));
        out
    }

    fn bigram_bonus(&mut self, prev: &str, next: &str) -> f64 {
        if prev.is_empty() || next.is_empty() {
            return 0.0;
        }
        let key = format!("{prev}|{next}");
        let mut bonus = if self.common_bigrams.contains(key.as_str()) {
            1.35
        } else {
            0.0
        };
        self.load();
        if let Some(rec) = self.data.bigrams.get(&key) {
            let age = self.data.tick.saturating_sub(rec.t) as f64;
            let eff = (rec.c.max(1) as f64) * (-USERDB_DECAY_LAMBDA * age).exp();
            bonus += (eff.ln_1p() * 1.4).min(3.5);
        }
        bonus
    }

    fn forget(&mut self, code: &str, word: &str) {
        self.load();
        if !code.is_empty() {
            if let Some(bucket) = self.data.entries.get_mut(code) {
                bucket.remove(word);
                if bucket.is_empty() {
                    self.data.entries.remove(code);
                }
            }
        } else if !word.is_empty() {
            self.data.entries.retain(|_, bucket| {
                bucket.remove(word);
                !bucket.is_empty()
            });
        }
        self.save();
    }

    fn clear(&mut self) {
        self.data = UserDbFile::default();
        self.loaded = true;
        if let Some(path) = &self.path {
            let _ = fs::remove_file(path);
        }
    }

    fn size(&mut self) -> usize {
        self.load();
        self.data.entries.values().map(|b| b.len()).sum()
    }

    fn prune(&mut self) {
        if self.data.entries.len() > USERDB_MAX_CODES {
            let mut keys: Vec<(String, u64)> = self
                .data
                .entries
                .iter()
                .map(|(k, b)| (k.clone(), b.values().map(|r| r.t).max().unwrap_or(0)))
                .collect();
            keys.sort_by_key(|(_, t)| *t);
            let remove_n = keys.len() - USERDB_MAX_CODES;
            for (k, _) in keys.into_iter().take(remove_n) {
                self.data.entries.remove(&k);
            }
        }
        if self.data.bigrams.len() > USERDB_MAX_BIGRAMS {
            let mut keys: Vec<(String, u64)> = self
                .data
                .bigrams
                .iter()
                .map(|(k, r)| (k.clone(), r.t))
                .collect();
            keys.sort_by_key(|(_, t)| *t);
            let remove_n = keys.len() - USERDB_MAX_BIGRAMS;
            for (k, _) in keys.into_iter().take(remove_n) {
                self.data.bigrams.remove(&k);
            }
        }
    }
}

/* =========================================================================
 * 3. SyllableGraph, Word Lattice, Native Viterbi DP & A* K-Best
 * ========================================================================= */

#[derive(Clone)]
struct SyllEdge {
    end: usize,
    syll: String,
    raw: String,
    penalty: f64,
    is_abbrev: bool,
    is_prefix: bool,
    is_fuzzy: bool,
}

struct SyllableGraph {
    len: usize,
    chars: String,
    barriers: HashSet<usize>,
    raw_pos_of: Vec<usize>,
    edges: Vec<Vec<SyllEdge>>,
    cleaned_len: usize,
}

#[derive(Clone)]
struct LatticeEdge {
    from: usize,
    to: usize,
    word: String,
    score: f64,
    code: String,
    sylls: Vec<String>,
    raw_parts: Vec<String>,
    kind: &'static str,
}

#[derive(Clone)]
struct Candidate {
    word: String,
    code: String,
    consumed_raw: usize,
    kind: &'static str,
    segments: Vec<(String, String)>,
    preedit: Option<String>,
}

fn normalize_corrector(raw: &str) -> String {
    let mut s = raw.to_owned();
    if s.ends_with("gn") || s.ends_with("mg") {
        let keep = s.len() - 2;
        s.truncate(keep);
        s.push_str("ng");
    }
    s.replace("iou", "iu")
        .replace("uei", "ui")
        .replace("uen", "un")
}

struct Engine {
    zh: Option<ZhDict>,
    syll_set: HashSet<String>,
    syll_by_initial: HashMap<String, Vec<String>>,
    syll_by_prefix: HashMap<String, Vec<String>>,
    char_to_sylls: HashMap<char, HashSet<String>>,
    fuzzy_map: HashMap<String, Vec<(String, f64)>>,
    total_char_weight: f64,
    total_word_weight: f64,
    en: Option<Vec<(String, String)>>,
    de: Option<Vec<(String, String)>>,
    schema: Schema,
    fuzzy_pinyin: bool,
    user_dict: bool,
    auto_correct: bool,
    user_db: RimeUserDb,
    last_committed_word: String,
}

impl Engine {
    fn new(user_db_path: Option<PathBuf>) -> Self {
        Self {
            zh: None,
            syll_set: HashSet::new(),
            syll_by_initial: HashMap::new(),
            syll_by_prefix: HashMap::new(),
            char_to_sylls: HashMap::new(),
            fuzzy_map: HashMap::new(),
            total_char_weight: 5e8,
            total_word_weight: 3e7,
            en: None,
            de: None,
            schema: Schema::Quanpin,
            fuzzy_pinyin: true,
            user_dict: true,
            auto_correct: true,
            user_db: RimeUserDb::new(user_db_path),
            last_committed_word: String::new(),
        }
    }

    fn release_dictionaries(&mut self) {
        self.zh = None;
        self.en = None;
        self.de = None;
        self.syll_set.clear();
        self.syll_by_initial.clear();
        self.syll_by_prefix.clear();
        self.char_to_sylls.clear();
        self.fuzzy_map.clear();
        self.last_committed_word.clear();
    }

    fn init_zh(&mut self, dict: ZhDict) {
        self.syll_set = dict.syll.iter().cloned().collect();
        let mut char_sum = 0.0f64;
        let mut char_to_sylls: HashMap<char, HashSet<String>> = HashMap::new();
        for (syll, list) in &dict.chars {
            for (word, wt) in list {
                char_sum += wt.max(1.0);
                if let Some(ch) = word.chars().next() {
                    char_to_sylls.entry(ch).or_default().insert(syll.clone());
                }
            }
        }
        self.char_to_sylls = char_to_sylls;
        self.total_char_weight = char_sum.max(1e7);

        let mut by_init: HashMap<String, Vec<String>> = HashMap::new();
        let mut by_pref: HashMap<String, Vec<String>> = HashMap::new();
        for s in &dict.syll {
            let init = if s.starts_with("zh") || s.starts_with("ch") || s.starts_with("sh") {
                &s[..2]
            } else {
                &s[..1]
            };
            by_init.entry(init.to_owned()).or_default().push(s.clone());
            if init.len() == 2 {
                by_init
                    .entry(s[..1].to_owned())
                    .or_default()
                    .push(s.clone());
            }
            for len in 1..=s.len() {
                by_pref
                    .entry(s[..len].to_owned())
                    .or_default()
                    .push(s.clone());
            }
        }
        let top_weight = |s: &str| -> f64 {
            dict.chars
                .get(s)
                .and_then(|v| v.first())
                .map(|(_, w)| *w)
                .unwrap_or(1.0)
        };
        for list in by_init.values_mut() {
            list.sort_by(|a, b| top_weight(b).total_cmp(&top_weight(a)));
        }
        for list in by_pref.values_mut() {
            list.sort_by(|a, b| top_weight(b).total_cmp(&top_weight(a)));
        }
        self.syll_by_initial = by_init;
        self.syll_by_prefix = by_pref;

        // Precompute fuzzy alternatives for all ~414 syllables.
        let mut fuzzy_map: HashMap<String, Vec<(String, f64)>> = HashMap::new();
        for s in &dict.syll {
            let mut single: HashSet<String> = HashSet::new();
            let mut double: HashSet<String> = HashSet::new();
            let is_retroflex = s.starts_with("zh") || s.starts_with("ch") || s.starts_with("sh");
            for &(a, b) in FUZZY_INITIAL_PAIRS {
                if s.starts_with(a) && (a.len() == 2 || !is_retroflex) {
                    let cand = format!("{b}{}", &s[a.len()..]);
                    if self.syll_set.contains(&cand) && cand != *s {
                        single.insert(cand);
                    }
                } else if s.starts_with(b) && (b.len() == 2 || !is_retroflex) {
                    let cand = format!("{a}{}", &s[b.len()..]);
                    if self.syll_set.contains(&cand) && cand != *s {
                        single.insert(cand);
                    }
                }
            }
            for &(a, b) in FUZZY_FINAL_PAIRS {
                if let Some(stem) = s.strip_suffix(a) {
                    let cand = format!("{stem}{b}");
                    if self.syll_set.contains(&cand) && cand != *s {
                        single.insert(cand);
                    }
                } else if let Some(stem) = s.strip_suffix(b) {
                    let cand = format!("{stem}{a}");
                    if self.syll_set.contains(&cand) && cand != *s {
                        single.insert(cand);
                    }
                }
            }
            for cur in &single {
                for &(a, b) in FUZZY_FINAL_PAIRS {
                    if let Some(stem) = cur.strip_suffix(a) {
                        let cand = format!("{stem}{b}");
                        if self.syll_set.contains(&cand) && cand != *s && !single.contains(&cand) {
                            double.insert(cand);
                        }
                    } else if let Some(stem) = cur.strip_suffix(b) {
                        let cand = format!("{stem}{a}");
                        if self.syll_set.contains(&cand) && cand != *s && !single.contains(&cand) {
                            double.insert(cand);
                        }
                    }
                }
            }
            let mut list = Vec::new();
            for fz in single {
                list.push((fz, -2.6));
            }
            for fz in double {
                list.push((fz, -4.2));
            }
            if !list.is_empty() {
                fuzzy_map.insert(s.clone(), list);
            }
        }
        self.fuzzy_map = fuzzy_map;
        self.zh = Some(dict);
    }

    fn init_latin_js(path: &Path) -> Result<Vec<(String, String)>, String> {
        let src = fs::read_to_string(path).map_err(|e| e.to_string())?;
        let start = src.find('[').ok_or("Invalid Latin dictionary")?;
        let end = src.rfind(']').ok_or("Invalid Latin dictionary")?;
        let words: Vec<String> =
            serde_json::from_str(&src[start..=end]).map_err(|e| e.to_string())?;
        Ok(words
            .into_iter()
            .map(|w| {
                let lower = w.to_lowercase();
                (w, lower)
            })
            .collect())
    }

    fn predict_latin(list: Option<&Vec<(String, String)>>, prefix: &str, limit: usize) -> Vec<String> {
        let Some(words) = list else {
            return Vec::new();
        };
        if prefix.is_empty() {
            return Vec::new();
        }
        let q = prefix.to_lowercase();
        let mut out = Vec::new();
        for (word, lower) in words {
            if lower.starts_with(&q) {
                out.push(word.clone());
                if out.len() >= limit {
                    break;
                }
            }
        }
        out
    }

    fn decode_shuangpin_pair(&self, c1: char, c2: char) -> Vec<String> {
        let pair = format!("{c1}{c2}");
        let mut results = Vec::new();
        if let Some(zi) = self.schema.zero_initial(&pair)
            && self.syll_set.contains(zi)
        {
            results.push(zi.to_owned());
        }
        let init_buf;
        let init = if let Some(mapped) = self.schema.initial_map(c1) {
            mapped
        } else {
            init_buf = c1.to_string();
            init_buf.as_str()
        };
        for &f in self.schema.finals(c2) {
            let mut cand = format!("{init}{f}");
            if matches!(init, "j" | "q" | "x" | "y") {
                if f == "v" {
                    cand = format!("{init}u");
                } else if f == "ve" {
                    cand = format!("{init}ue");
                }
            }
            if self.syll_set.contains(&cand) && !results.contains(&cand) {
                results.push(cand);
            }
            if matches!(init, "n" | "l") && f == "ue" {
                let alt = format!("{init}ve");
                if self.syll_set.contains(&alt) && !results.contains(&alt) {
                    results.push(alt);
                }
            }
        }
        results
    }

    fn build_syllable_graph(&self, raw_input: &str) -> SyllableGraph {
        let mut cleaned = String::with_capacity(raw_input.len());
        for c in raw_input.chars() {
            let lc = c.to_ascii_lowercase();
            if lc == '\u{00fc}' || c == '\u{00dc}' {
                cleaned.push('v');
            } else if lc.is_ascii_lowercase() || lc == '\'' {
                cleaned.push(lc);
            }
        }

        let mut chars = String::with_capacity(cleaned.len());
        let mut barriers = HashSet::new();
        let mut raw_pos_of = vec![0usize];
        for (idx, ch) in cleaned.bytes().enumerate() {
            if ch == b'\'' {
                if !chars.is_empty() {
                    barriers.insert(chars.len());
                }
            } else {
                chars.push(ch as char);
                raw_pos_of.push(idx + 1);
            }
        }

        let n = chars.len().min(MAX_NODES - 1);
        let active = &chars[..n];
        let mut edges: Vec<Vec<SyllEdge>> = vec![Vec::new(); n + 1];

        let add_edge = |edges: &mut [Vec<SyllEdge>],
                        u: usize,
                        v: usize,
                        syll: String,
                        penalty: f64,
                        is_abbrev: bool,
                        is_prefix: bool,
                        is_fuzzy: bool| {
            let arr = &mut edges[u];
            if let Some(existing) = arr.iter_mut().find(|e| e.end == v && e.syll == syll) {
                if penalty > existing.penalty {
                    existing.penalty = penalty;
                    existing.is_abbrev = is_abbrev;
                    existing.is_prefix = is_prefix;
                    existing.is_fuzzy = is_fuzzy;
                }
                return;
            }
            arr.push(SyllEdge {
                end: v,
                syll,
                raw: active[u..v].to_owned(),
                penalty,
                is_abbrev,
                is_prefix,
                is_fuzzy,
            });
        };

        let crosses_barrier = |u: usize, v: usize| -> bool {
            ((u + 1)..v).any(|k| barriers.contains(&k))
        };

        if self.schema != Schema::Quanpin {
            let bytes = active.as_bytes();
            for i in 0..n {
                if i + 2 <= n && !crosses_barrier(i, i + 2) {
                    let decoded =
                        self.decode_shuangpin_pair(bytes[i] as char, bytes[i + 1] as char);
                    for s in decoded {
                        add_edge(&mut edges, i, i + 2, s.clone(), 0.0, false, false, false);
                        if self.fuzzy_pinyin
                            && let Some(fzs) = self.fuzzy_map.get(&s)
                        {
                            for (fz, fp) in fzs {
                                add_edge(&mut edges, i, i + 2, fz.clone(), *fp, false, false, true);
                            }
                        }
                    }
                }
                if i + 1 == n || barriers.contains(&(i + 1)) {
                    let c = bytes[i] as char;
                    let init = self
                        .schema
                        .initial_map(c)
                        .map(str::to_owned)
                        .unwrap_or_else(|| c.to_string());
                    let fallback_key = c.to_string();
                    let matches = self
                        .syll_by_initial
                        .get(&init)
                        .or_else(|| self.syll_by_prefix.get(&fallback_key));
                    if let Some(list) = matches {
                        for (k, s) in list.iter().take(6).enumerate() {
                            add_edge(
                                &mut edges,
                                i,
                                i + 1,
                                s.clone(),
                                -0.45 - (k as f64) * 0.08,
                                false,
                                true,
                                false,
                            );
                        }
                    }
                }
            }
            return SyllableGraph {
                len: n,
                chars: active.to_owned(),
                barriers,
                raw_pos_of,
                edges,
                cleaned_len: cleaned.len(),
            };
        }

        // Quanpin mode
        let bytes = active.as_bytes();
        for i in 0..n {
            let mut has_full_from_i = false;
            let max_len = 6.min(n - i);
            for l in (1..=max_len).rev() {
                if crosses_barrier(i, i + l) {
                    continue;
                }
                let sub = &active[i..i + l];
                if self.syll_set.contains(sub) {
                    has_full_from_i = true;
                    add_edge(&mut edges, i, i + l, sub.to_owned(), 0.0, false, false, false);
                    if self.fuzzy_pinyin
                        && let Some(fzs) = self.fuzzy_map.get(sub)
                    {
                        for (fz, fp) in fzs {
                            add_edge(&mut edges, i, i + l, fz.clone(), *fp, false, false, true);
                        }
                    }
                } else if self.auto_correct && l >= 3 {
                    let fixed = normalize_corrector(sub);
                    if fixed != sub && self.syll_set.contains(&fixed) {
                        has_full_from_i = true;
                        add_edge(&mut edges, i, i + l, fixed, -1.6, false, false, true);
                    }
                }
            }

            let is_ng_coda_g = bytes[i] == b'g'
                && i > 0
                && bytes[i - 1] == b'n'
                && !barriers.contains(&i)
                && (i + 1 == n || barriers.contains(&(i + 1)));

            for l in (1..=5.min(n - i)).rev() {
                let end = i + l;
                if end != n && !barriers.contains(&end) {
                    continue;
                }
                if crosses_barrier(i, end) || (l == 1 && is_ng_coda_g) {
                    continue;
                }
                let sub = &active[i..end];
                if self.syll_set.contains(sub) {
                    continue;
                }
                if let Some(pref_sylls) = self.syll_by_prefix.get(sub) {
                    let limit = if l == 1 { 4 } else { 6 };
                    for (k, s) in pref_sylls.iter().take(limit).enumerate() {
                        add_edge(
                            &mut edges,
                            i,
                            end,
                            s.clone(),
                            -0.4 - (k as f64) * 0.06,
                            false,
                            true,
                            false,
                        );
                    }
                }
            }

            let ch = bytes[i] as char;
            if !matches!(ch, 'a' | 'e' | 'o') && !is_ng_coda_g {
                if i + 2 <= n && !crosses_barrier(i, i + 2) {
                    let two = &active[i..i + 2];
                    let next2 = bytes.get(i + 2).copied().unwrap_or(0) as char;
                    let can_abbrev2 = i + 2 == n
                        || barriers.contains(&(i + 2))
                        || !matches!(next2, 'a' | 'e' | 'i' | 'o' | 'u' | 'v');
                    if matches!(two, "zh" | "ch" | "sh")
                        && can_abbrev2
                        && let Some(list) = self.syll_by_initial.get(two)
                    {
                        for (k, s) in list.iter().take(4).enumerate() {
                            add_edge(
                                &mut edges,
                                i,
                                i + 2,
                                s.clone(),
                                -2.6 - (k as f64) * 0.1,
                                true,
                                false,
                                false,
                            );
                        }
                    }
                }
                let next1 = bytes.get(i + 1).copied().unwrap_or(0) as char;
                let can_abbrev1 = i + 1 == n
                    || barriers.contains(&(i + 1))
                    || !matches!(next1, 'a' | 'e' | 'i' | 'o' | 'u' | 'v');
                if can_abbrev1 && (!has_full_from_i || n <= 10) {
                    let key = ch.to_string();
                    if let Some(list) = self.syll_by_initial.get(&key) {
                        for (k, s) in list.iter().take(3).enumerate() {
                            add_edge(
                                &mut edges,
                                i,
                                i + 1,
                                s.clone(),
                                -3.6 - (k as f64) * 0.12,
                                true,
                                false,
                                false,
                            );
                        }
                    }
                }
            }
        }

        SyllableGraph {
            len: n,
            chars: active.to_owned(),
            barriers,
            raw_pos_of,
            edges,
            cleaned_len: cleaned.len(),
        }
    }

    fn char_matches_syll(&self, ch: char, syll: &str) -> bool {
        let Some(set) = self.char_to_sylls.get(&ch) else {
            return true;
        };
        if set.contains(syll) {
            return true;
        }
        if self.fuzzy_pinyin
            && let Some(fzs) = self.fuzzy_map.get(syll)
        {
            for (fz, _) in fzs {
                if set.contains(fz) {
                    return true;
                }
            }
        }
        false
    }

    fn word_matches_sylls(&self, word: &str, sylls: &[String], strict_barrier: bool) -> bool {
        let chars: Vec<char> = word.chars().collect();
        if chars.len() != sylls.len() {
            return false;
        }
        if strict_barrier {
            for (ch, sy) in chars.iter().zip(sylls.iter()) {
                if !self.char_matches_syll(*ch, sy) {
                    return false;
                }
            }
        }
        true
    }

    fn score_char(&self, weight: f64, penalty: f64) -> f64 {
        ((weight + 1.0) / self.total_char_weight).ln() - 1.2 + penalty
    }

    fn score_word(&self, weight: f64, len: usize, penalty: f64) -> f64 {
        ((weight + 1.0) / self.total_word_weight).ln() + ((len - 1) as f64) * 0.45 - 1.55 + penalty
    }

    fn build_word_lattice(&mut self, graph: &SyllableGraph) -> Vec<LatticeEdge> {
        let n = graph.len;
        let use_user_db = self.user_dict;
        let has_barriers = !graph.barriers.is_empty();
        let last_committed = self.last_committed_word.clone();
        let mut lattice: Vec<LatticeEdge> = Vec::new();
        let mut seen: HashSet<(usize, usize, String)> = HashSet::new();

        let push_edge = |lattice: &mut Vec<LatticeEdge>,
                         seen: &mut HashSet<(usize, usize, String)>,
                         edge: LatticeEdge| {
            if lattice.len() >= MAX_EDGES {
                return;
            }
            let key = (edge.from, edge.to, edge.word.clone());
            if seen.insert(key) {
                lattice.push(edge);
            }
        };

        struct Span {
            v: usize,
            code: String,
            sylls: Vec<String>,
            raw_parts: Vec<String>,
            penalty: f64,
            is_abbrev: bool,
            is_prefix: bool,
            crossed_barrier: bool,
        }

        fn dfs(
            graph: &SyllableGraph,
            node: usize,
            sylls: &mut Vec<String>,
            raw_parts: &mut Vec<String>,
            code: &mut String,
            penalty: f64,
            is_abbrev: bool,
            is_prefix: bool,
            crossed_barrier: bool,
            out_map: &mut HashMap<(usize, String, usize), Span>,
        ) {
            let k = sylls.len();
            if k >= 1 {
                let key = (node, code.clone(), k);
                let replace = match out_map.get(&key) {
                    Some(prev) => penalty > prev.penalty,
                    None => true,
                };
                if replace {
                    out_map.insert(
                        key,
                        Span {
                            v: node,
                            code: code.clone(),
                            sylls: sylls.clone(),
                            raw_parts: raw_parts.clone(),
                            penalty,
                            is_abbrev,
                            is_prefix,
                            crossed_barrier,
                        },
                    );
                }
            }
            if k >= 6 || node >= graph.len {
                return;
            }
            let branch_cap = if k == 0 {
                10
            } else if k <= 2 {
                6
            } else {
                4
            };
            let mut used = 0usize;
            for e in &graph.edges[node] {
                if used >= branch_cap {
                    break;
                }
                if e.is_abbrev && graph.len > 10 && k >= 3 {
                    continue;
                }
                if e.is_fuzzy && k >= 4 {
                    continue;
                }
                used += 1;
                let prev_len = code.len();
                code.push_str(&e.syll);
                sylls.push(e.syll.clone());
                raw_parts.push(e.raw.clone());
                dfs(
                    graph,
                    e.end,
                    sylls,
                    raw_parts,
                    code,
                    penalty + e.penalty,
                    is_abbrev || e.is_abbrev,
                    is_prefix || e.is_prefix,
                    crossed_barrier || graph.barriers.contains(&node),
                    out_map,
                );
                sylls.pop();
                raw_parts.pop();
                code.truncate(prev_len);
            }
        }

        for u in 0..n {
            let mut span_map: HashMap<(usize, String, usize), Span> = HashMap::new();
            let mut sylls = Vec::with_capacity(6);
            let mut raw_parts = Vec::with_capacity(6);
            let mut code = String::with_capacity(32);
            dfs(
                graph,
                u,
                &mut sylls,
                &mut raw_parts,
                &mut code,
                0.0,
                false,
                false,
                false,
                &mut span_map,
            );

            for span in span_map.into_values() {
                let k = span.sylls.len();
                let strict = has_barriers && span.crossed_barrier;

                // 1. UserDB
                if use_user_db {
                    let u_hits = self.user_db.lookup(&span.code);
                    for (word, eff) in u_hits.into_iter().take(4) {
                        if word.chars().count() != k {
                            continue;
                        }
                        if !self.word_matches_sylls(&word, &span.sylls, strict) {
                            continue;
                        }
                        let u_score = -1.6
                            + (eff.ln_1p() * 1.65).min(5.2)
                            + ((k - 1) as f64) * 0.5
                            + span.penalty;
                        push_edge(
                            &mut lattice,
                            &mut seen,
                            LatticeEdge {
                                from: u,
                                to: span.v,
                                word,
                                score: u_score,
                                code: span.code.clone(),
                                sylls: span.sylls.clone(),
                                raw_parts: span.raw_parts.clone(),
                                kind: "user",
                            },
                        );
                    }
                }

                // 2. Single char
                if k == 1 {
                    let char_list = self
                        .zh
                        .as_ref()
                        .and_then(|d| d.chars.get(&span.code))
                        .cloned();
                    if let Some(list) = char_list {
                        let cap = if u == 0 { 12 } else { 4 };
                        for (ch, wt) in list.into_iter().take(cap) {
                            let bg = if u == 0 {
                                self.user_db.bigram_bonus(&last_committed, &ch)
                            } else {
                                0.0
                            };
                            let sc = self.score_char(wt, span.penalty) + bg;
                            push_edge(
                                &mut lattice,
                                &mut seen,
                                LatticeEdge {
                                    from: u,
                                    to: span.v,
                                    word: ch,
                                    score: sc,
                                    code: span.code.clone(),
                                    sylls: span.sylls.clone(),
                                    raw_parts: span.raw_parts.clone(),
                                    kind: if span.is_prefix { "prefix" } else { "char" },
                                },
                            );
                        }
                    }
                } else {
                    // 3. Multi-syllable word
                    let w_list = self.zh.as_mut().and_then(|d| d.lookup_words(&span.code));
                    if let Some(list) = w_list {
                        let cap = if u == 0 { 12 } else { 4 };
                        let mut added = 0usize;
                        for (word, wt) in list {
                            if added >= cap {
                                break;
                            }
                            if !self.word_matches_sylls(&word, &span.sylls, strict) {
                                continue;
                            }
                            let bg = if u == 0 {
                                self.user_db.bigram_bonus(&last_committed, &word)
                            } else {
                                0.0
                            };
                            let sc = self.score_word(wt, k, span.penalty) + bg;
                            push_edge(
                                &mut lattice,
                                &mut seen,
                                LatticeEdge {
                                    from: u,
                                    to: span.v,
                                    word,
                                    score: sc,
                                    code: span.code.clone(),
                                    sylls: span.sylls.clone(),
                                    raw_parts: span.raw_parts.clone(),
                                    kind: if span.is_abbrev { "abbr" } else { "exact" },
                                },
                            );
                            added += 1;
                        }
                    }
                }
            }

            // 4. Direct abbreviation lookup
            if self.schema == Schema::Quanpin {
                let max_abbr = 6.min(n - u);
                for l in 2..=max_abbr {
                    if ((u + 1)..(u + l)).any(|p| graph.barriers.contains(&p)) {
                        continue;
                    }
                    let ab = &graph.chars[u..u + l];
                    let a_list = self.zh.as_mut().and_then(|d| d.lookup_abbr(ab));
                    if let Some(list) = a_list {
                        let ab_penalty = if self.syll_set.contains(ab) { -3.4 } else { -1.5 };
                        let cap = if u == 0 { 8 } else { 2 };
                        let sylls_vec: Vec<String> = ab.chars().map(|c| c.to_string()).collect();
                        for (word, wt) in list.into_iter().take(cap) {
                            if word.chars().count() != l {
                                continue;
                            }
                            let sc = self.score_word(wt, l, ab_penalty);
                            push_edge(
                                &mut lattice,
                                &mut seen,
                                LatticeEdge {
                                    from: u,
                                    to: u + l,
                                    word,
                                    score: sc,
                                    code: ab.to_owned(),
                                    sylls: sylls_vec.clone(),
                                    raw_parts: sylls_vec.clone(),
                                    kind: "abbr",
                                },
                            );
                        }
                    }
                }
            }
        }

        lattice.sort_by(|a, b| a.from.cmp(&b.from).then_with(|| b.score.total_cmp(&a.score)));
        lattice
    }

    fn run_viterbi(n: usize, edges: &[LatticeEdge]) -> (f64, Vec<isize>, Vec<f64>) {
        let mut dp = vec![-1e30f64; n + 1];
        let mut prev = vec![-1isize; n + 1];
        let mut bw = vec![-1e30f64; n + 1];
        dp[0] = 0.0;
        for (i, e) in edges.iter().enumerate() {
            if dp[e.from] > -1e29 {
                let cand = dp[e.from] + e.score;
                if cand > dp[e.to] {
                    dp[e.to] = cand;
                    prev[e.to] = i as isize;
                }
            }
        }
        bw[n] = 0.0;
        for e in edges.iter().rev() {
            if bw[e.to] > -1e29 {
                let cand = bw[e.to] + e.score;
                if cand > bw[e.from] {
                    bw[e.from] = cand;
                }
            }
        }
        (dp[n], prev, bw)
    }

    fn extract_k_best(
        &mut self,
        n: usize,
        edges: &[LatticeEdge],
        best: f64,
        dp_prev: &[isize],
        bw: &[f64],
        k_limit: usize,
    ) -> Vec<(String, String, Vec<String>, Vec<String>, f64, &'static str, Vec<(String, String)>)> {
        if best <= -1e29 {
            return Vec::new();
        }
        let mut adj: Vec<Vec<usize>> = vec![Vec::new(); n + 1];
        for (i, e) in edges.iter().enumerate() {
            adj[e.from].push(i);
        }

        let mut sentences = Vec::new();
        let mut seen_text = HashSet::new();

        // Trace Viterbi best path first.
        let mut path_edges: Vec<&LatticeEdge> = Vec::new();
        let mut cur = n;
        while cur > 0 {
            let ei = dp_prev[cur];
            if ei < 0 {
                break;
            }
            let e = &edges[ei as usize];
            path_edges.push(e);
            cur = e.from;
        }
        if cur == 0 && !path_edges.is_empty() {
            path_edges.reverse();
            let text: String = path_edges.iter().map(|e| e.word.as_str()).collect();
            let sylls: Vec<String> = path_edges.iter().flat_map(|e| e.sylls.clone()).collect();
            let raw_parts: Vec<String> =
                path_edges.iter().flat_map(|e| e.raw_parts.clone()).collect();
            let code: String = sylls.concat();
            let mut bg_total = 0.0;
            for i in 1..path_edges.len() {
                bg_total += self
                    .user_db
                    .bigram_bonus(&path_edges[i - 1].word, &path_edges[i].word);
            }
            let kind = if path_edges.len() == 1 {
                path_edges[0].kind
            } else {
                "sentence"
            };
            let segments: Vec<(String, String)> = path_edges
                .iter()
                .map(|e| (e.word.clone(), e.code.clone()))
                .collect();
            seen_text.insert(text.clone());
            sentences.push((text, code, sylls, raw_parts, best + bg_total, kind, segments));
        }

        if k_limit <= 1 {
            return sentences;
        }

        struct AStarNode {
            node: usize,
            g: f64,
            f: f64,
            words: Vec<String>,
            sylls: Vec<String>,
            raw_parts: Vec<String>,
            segments: Vec<(String, String)>,
            last_word: String,
        }

        let mut open = vec![AStarNode {
            node: 0,
            g: 0.0,
            f: bw[0],
            words: Vec::new(),
            sylls: Vec::new(),
            raw_parts: Vec::new(),
            segments: Vec::new(),
            last_word: self.last_committed_word.clone(),
        }];

        let mut pops = 0usize;
        let max_pops = (k_limit * 60).min(260);
        while !open.is_empty() && sentences.len() < k_limit && pops < max_pops {
            pops += 1;
            let mut best_idx = 0usize;
            for i in 1..open.len() {
                if open[i].f > open[best_idx].f {
                    best_idx = i;
                }
            }
            let st = open.swap_remove(best_idx);
            if st.node == n {
                let text: String = st.words.concat();
                if seen_text.insert(text.clone()) {
                    let code = st.sylls.concat();
                    let kind = if st.words.len() == 1 { "word" } else { "sentence" };
                    sentences.push((text, code, st.sylls, st.raw_parts, st.g, kind, st.segments));
                }
                continue;
            }
            for &ei in adj[st.node].iter().take(10) {
                let e = &edges[ei];
                let h = bw[e.to];
                if h <= -1e29 {
                    continue;
                }
                let bg = if !st.words.is_empty() {
                    self.user_db.bigram_bonus(&st.last_word, &e.word)
                } else {
                    0.0
                };
                let g_next = st.g + e.score + bg;
                let mut words = st.words.clone();
                words.push(e.word.clone());
                let mut sylls = st.sylls.clone();
                sylls.extend(e.sylls.iter().cloned());
                let mut raw_parts = st.raw_parts.clone();
                raw_parts.extend(e.raw_parts.iter().cloned());
                let mut segments = st.segments.clone();
                segments.push((e.word.clone(), e.code.clone()));
                open.push(AStarNode {
                    node: e.to,
                    g: g_next,
                    f: g_next + h,
                    words,
                    sylls,
                    raw_parts,
                    segments,
                    last_word: e.word.clone(),
                });
            }
            if open.len() > 180 {
                open.sort_by(|a, b| b.f.total_cmp(&a.f));
                open.truncate(120);
            }
        }

        sentences.sort_by(|a, b| b.4.total_cmp(&a.4));
        sentences
    }

    fn format_preedit(&self, raw_input: &str, best_raw_parts: Option<&[String]>) -> String {
        let cleaned: String = raw_input
            .chars()
            .map(|c| {
                let lc = c.to_ascii_lowercase();
                if lc == '\u{00fc}' || c == '\u{00dc}' {
                    'v'
                } else {
                    lc
                }
            })
            .collect();
        if cleaned.is_empty() {
            return String::new();
        }
        if self.schema != Schema::Quanpin {
            let letters: Vec<char> = cleaned.chars().filter(|&c| c != '\'').collect();
            let mut parts = Vec::new();
            let mut i = 0;
            while i < letters.len() {
                let end = (i + 2).min(letters.len());
                parts.push(letters[i..end].iter().collect::<String>());
                i += 2;
            }
            return parts.join(" ");
        }
        if let Some(parts) = best_raw_parts
            && !parts.is_empty()
        {
            return parts.join("'").replace('v', "\u{00fc}");
        }
        cleaned.replace('v', "\u{00fc}")
    }

    fn get_candidates(&mut self, input: &str, limit: usize) -> Vec<Candidate> {
        let limit = limit.clamp(1, 80);
        if self.zh.is_none() {
            return Vec::new();
        }
        let raw = input.trim();
        if raw.is_empty() {
            return Vec::new();
        }

        let graph = self.build_syllable_graph(raw);
        if graph.len == 0 {
            return Vec::new();
        }
        let n = graph.len;
        let lattice = self.build_word_lattice(&graph);
        let mut results: Vec<Candidate> = Vec::new();
        let mut seen_word: HashSet<String> = HashSet::new();

        let raw_end = |char_len: usize| -> usize {
            graph
                .raw_pos_of
                .get(char_len.min(n))
                .copied()
                .filter(|&p| p > 0)
                .unwrap_or(graph.cleaned_len)
        };

        fn push_cand(
            results: &mut Vec<Candidate>,
            seen_word: &mut HashSet<String>,
            item: Candidate,
        ) {
            if item.word.is_empty() || !seen_word.insert(item.word.clone()) {
                return;
            }
            results.push(item);
        }

        // 1. Viterbi + A* K-Best whole sentences
        let mut best_raw_parts: Option<Vec<String>> = None;
        if !lattice.is_empty() {
            let (best, dp_prev, bw) = Self::run_viterbi(n, &lattice);
            let k_best = self.extract_k_best(n, &lattice, best, &dp_prev, &bw, if n >= 4 { 4 } else { 3 });
            if let Some(first) = k_best.first() {
                best_raw_parts = Some(if !first.3.is_empty() {
                    first.3.clone()
                } else {
                    first.2.clone()
                });
            }
            for (word, code, sylls, raw_parts, _score, kind, segments) in k_best {
                let parts_ref = if !raw_parts.is_empty() { &raw_parts } else { &sylls };
                let preedit = self.format_preedit(raw, Some(parts_ref));
                push_cand(
                    &mut results,
                    &mut seen_word,
                    Candidate {
                        word,
                        code,
                        consumed_raw: raw_end(n),
                        kind,
                        segments,
                        preedit: Some(preedit),
                    },
                );
            }
        }

        // 2. Full-span matches from 0..n
        let mut full_span: Vec<&LatticeEdge> =
            lattice.iter().filter(|e| e.from == 0 && e.to == n).collect();
        full_span.sort_by(|a, b| b.score.total_cmp(&a.score));
        for e in full_span {
            if results.len() >= limit {
                break;
            }
            push_cand(
                &mut results,
                &mut seen_word,
                Candidate {
                    word: e.word.clone(),
                    code: e.code.clone(),
                    consumed_raw: raw_end(e.to),
                    kind: e.kind,
                    segments: Vec::new(),
                    preedit: None,
                },
            );
        }

        // 3. Dictionary prefix completion
        if results.len() < limit && self.schema == Schema::Quanpin && graph.barriers.is_empty() {
            let entries = self
                .zh
                .as_mut()
                .map(|d| d.prefix_word_entries(&graph.chars, 40))
                .unwrap_or_default();
            let mut pref_hits: Vec<(String, String, f64)> = Vec::new();
            for (code, list) in entries {
                for (word, wt) in list.into_iter().take(3) {
                    pref_hits.push((word, code.clone(), wt));
                }
            }
            pref_hits.sort_by(|a, b| b.2.total_cmp(&a.2));
            for (word, code, _) in pref_hits {
                if results.len() >= limit {
                    break;
                }
                push_cand(
                    &mut results,
                    &mut seen_word,
                    Candidate {
                        word,
                        code,
                        consumed_raw: raw_end(n),
                        kind: "prefix",
                        segments: Vec::new(),
                        preedit: None,
                    },
                );
            }
        }

        // 4. Partial-span RIME segment candidates (longest prefix first)
        let mut partial: Vec<&LatticeEdge> =
            lattice.iter().filter(|e| e.from == 0 && e.to < n).collect();
        partial.sort_by(|a, b| b.to.cmp(&a.to).then_with(|| b.score.total_cmp(&a.score)));
        for e in partial {
            if results.len() >= limit {
                break;
            }
            push_cand(
                &mut results,
                &mut seen_word,
                Candidate {
                    word: e.word.clone(),
                    code: e.code.clone(),
                    consumed_raw: raw_end(e.to),
                    kind: e.kind,
                    segments: Vec::new(),
                    preedit: None,
                },
            );
        }

        // 5. First-syllable single characters for paging / rare chars
        if results.len() < limit {
            let exact_full: Vec<&SyllEdge> = graph.edges[0]
                .iter()
                .filter(|e| e.end == n && !e.is_abbrev && !e.is_prefix && !e.is_fuzzy)
                .collect();
            let non_abbrev: Vec<&SyllEdge> = if !exact_full.is_empty() {
                exact_full
            } else {
                let na: Vec<&SyllEdge> =
                    graph.edges[0].iter().filter(|e| !e.is_abbrev).collect();
                if !na.is_empty() {
                    na
                } else {
                    graph.edges[0].iter().collect()
                }
            };
            let mut first_edges = non_abbrev;
            first_edges.sort_by(|a, b| {
                b.penalty
                    .total_cmp(&a.penalty)
                    .then_with(|| b.end.cmp(&a.end))
            });
            let mut seen_syll = HashSet::new();
            for se in first_edges {
                if !seen_syll.insert(se.syll.clone()) {
                    continue;
                }
                let char_list = self
                    .zh
                    .as_ref()
                    .and_then(|d| d.chars.get(&se.syll))
                    .cloned()
                    .unwrap_or_default();
                for (ch, _) in char_list {
                    if results.len() >= limit {
                        break;
                    }
                    push_cand(
                        &mut results,
                        &mut seen_word,
                        Candidate {
                            word: ch,
                            code: se.syll.clone(),
                            consumed_raw: raw_end(se.end),
                            kind: "char",
                            segments: Vec::new(),
                            preedit: None,
                        },
                    );
                }
            }
        }

        // 6. Mixed English fallback
        if results.len() < limit && self.en.is_some() && graph.chars.len() >= 3 && graph.barriers.is_empty() {
            for ew in Self::predict_latin(self.en.as_ref(), &graph.chars, 2) {
                if results.len() >= limit {
                    break;
                }
                push_cand(
                    &mut results,
                    &mut seen_word,
                    Candidate {
                        word: ew,
                        code: graph.chars.clone(),
                        consumed_raw: raw_end(n),
                        kind: "english",
                        segments: Vec::new(),
                        preedit: None,
                    },
                );
            }
        }

        let preedit = self.format_preedit(raw, best_raw_parts.as_deref());
        if let Some(first) = results.first_mut()
            && first.preedit.is_none()
        {
            first.preedit = Some(preedit);
        }
        results.truncate(limit);
        results
    }

    fn record_commit(&mut self, code: &str, word: &str, segments: &[(String, String)]) {
        if !self.user_dict {
            return;
        }
        let clean = word.trim();
        if clean.is_empty() {
            return;
        }
        let prev = self.last_committed_word.clone();
        if !code.is_empty() && clean.chars().count() <= 8 {
            self.user_db.record(code, clean, &prev);
        }
        if segments.len() > 1 {
            let mut cur_prev = prev;
            for (seg_word, seg_code) in segments {
                if !seg_code.is_empty() && !seg_word.is_empty() {
                    self.user_db.record(seg_code, seg_word, &cur_prev);
                    cur_prev = seg_word.clone();
                }
            }
        }
        self.last_committed_word = clean.to_owned();
    }
}

/* =========================================================================
 * 4. NativeIme Session Controller (Drop-in replacement for keyboard.cjs)
 * ========================================================================= */

#[derive(Clone)]
struct ConfirmedSegment {
    word: String,
    raw: String,
    code: String,
}

pub struct ImeOutcome {
    pub text: String,
    pub erase: bool,
    pub prefix: String,
    pub candidates: KeyboardCandidates,
}

pub struct NativeIme {
    asset_roots: Vec<PathBuf>,
    engine: Engine,
    mode: String,
    shift: bool,
    buffer: String,
    confirmed: Vec<ConfirmedSegment>,
    all_candidates: Vec<Candidate>,
    page: usize,
    selected: usize,
    max_candidates: usize,
    just_confirmed: bool,
    open_double_quote: bool,
    open_single_quote: bool,
    target_token: u64,
}

impl NativeIme {
    pub fn new(profile_dir: Option<&Path>, asset_roots: Vec<PathBuf>) -> Self {
        let user_db_path = profile_dir.map(|p| p.join("data").join("v3-ime-userdb.json"));
        Self {
            asset_roots,
            engine: Engine::new(user_db_path),
            mode: "zh".into(),
            shift: false,
            buffer: String::new(),
            confirmed: Vec::new(),
            all_candidates: Vec::new(),
            page: 0,
            selected: 0,
            max_candidates: 9,
            just_confirmed: false,
            open_double_quote: false,
            open_single_quote: false,
            target_token: u64::MAX,
        }
    }

    pub fn configure(&mut self, config: &KeyboardConfig) {
        self.engine.schema = Schema::from_str(&config.schema);
        self.engine.fuzzy_pinyin = config.fuzzy_pinyin;
        self.engine.user_dict = config.user_dict;
        self.max_candidates = (config.candidate_count as usize).clamp(3, 15);
    }

    pub fn set_user_db_path(&mut self, path: PathBuf) {
        self.engine.user_db.set_path(Some(path));
    }

    pub fn user_word_count(&mut self) -> usize {
        self.engine.user_db.size()
    }

    pub fn clear_db(&mut self) -> usize {
        self.engine.user_db.clear();
        self.engine.last_committed_word.clear();
        self.reset_composition();
        0
    }

    pub fn release(&mut self) {
        self.reset_composition();
        self.engine.release_dictionaries();
        self.target_token = u64::MAX;
    }

    fn reset_composition(&mut self) {
        self.buffer.clear();
        self.confirmed.clear();
        self.all_candidates.clear();
        self.page = 0;
        self.selected = 0;
        self.just_confirmed = false;
    }

    fn find_asset(&self, name: &str) -> Option<PathBuf> {
        for root in &self.asset_roots {
            let p = root.join("assets").join("ime").join(name);
            if p.is_file() {
                return Some(p);
            }
        }
        None
    }

    fn ensure_loaded(&mut self, mode: &str) -> Result<(), String> {
        match mode {
            "zh" => {
                if self.engine.zh.is_some() {
                    return Ok(());
                }
                let gz = self.find_asset("ime-dict-zh.json.gz");
                let idx = self.find_asset("ime-dict-zh.idx");
                let expected_size = gz.as_ref().and_then(|p| fs::metadata(p).ok()).map(|m| m.len());
                if let Some(idx_path) = idx
                    && let Ok(dict) = ZhDict::open_paged(&idx_path, expected_size)
                {
                    self.engine.init_zh(dict);
                    return Ok(());
                }
                if let Some(gz_path) = gz {
                    let dict = ZhDict::open_gz(&gz_path)?;
                    self.engine.init_zh(dict);
                    return Ok(());
                }
                Err("Missing Chinese IME dictionary".into())
            }
            "en" => {
                if self.engine.en.is_some() {
                    return Ok(());
                }
                let p = self
                    .find_asset("ime-dict-en.js")
                    .ok_or_else(|| "Missing English IME dictionary".to_owned())?;
                self.engine.en = Some(Engine::init_latin_js(&p)?);
                Ok(())
            }
            "de" => {
                if self.engine.de.is_some() {
                    return Ok(());
                }
                let p = self
                    .find_asset("ime-dict-de.js")
                    .ok_or_else(|| "Missing German IME dictionary".to_owned())?;
                self.engine.de = Some(Engine::init_latin_js(&p)?);
                Ok(())
            }
            _ => Ok(()),
        }
    }

    fn has_composition(&self) -> bool {
        !self.buffer.is_empty() || !self.confirmed.is_empty()
    }

    fn confirmed_text(&self) -> String {
        self.confirmed.iter().map(|s| s.word.as_str()).collect()
    }

    fn total_pages(&self) -> usize {
        if self.all_candidates.is_empty() {
            0
        } else {
            self.all_candidates.len().div_ceil(self.max_candidates)
        }
    }

    fn current_page_slice(&self) -> &[Candidate] {
        let total = self.total_pages();
        if total == 0 {
            return &[];
        }
        let page = self.page.min(total - 1);
        let start = page * self.max_candidates;
        let end = (start + self.max_candidates).min(self.all_candidates.len());
        &self.all_candidates[start..end]
    }

    fn clamp_page(&mut self) {
        let total = self.total_pages();
        if total == 0 {
            self.page = 0;
            self.selected = 0;
            return;
        }
        if self.page >= total {
            self.page = total - 1;
        }
        let len = self.current_page_slice().len();
        if self.selected >= len {
            self.selected = 0;
        }
    }

    fn refresh_zh(&mut self) {
        if self.mode != "zh" {
            return;
        }
        let limit = (self.max_candidates * 6).max(45);
        self.all_candidates = if self.engine.zh.is_some() && !self.buffer.is_empty() {
            self.engine.get_candidates(&self.buffer, limit)
        } else {
            Vec::new()
        };
        self.page = 0;
        self.selected = 0;
        self.clamp_page();
    }

    fn refresh_latin(&mut self) {
        if self.mode == "zh" {
            return;
        }
        let limit = self.max_candidates * 6;
        let preds = match self.mode.as_str() {
            "en" => Engine::predict_latin(self.engine.en.as_ref(), &self.buffer, limit),
            "de" => Engine::predict_latin(self.engine.de.as_ref(), &self.buffer, limit),
            _ => Vec::new(),
        };
        self.all_candidates = preds
            .into_iter()
            .map(|word| Candidate {
                word,
                code: self.buffer.clone(),
                consumed_raw: self.buffer.len(),
                kind: "predict",
                segments: Vec::new(),
                preedit: None,
            })
            .collect();
        self.page = 0;
        self.selected = 0;
        self.clamp_page();
    }

    fn letter_for_insert(&mut self, key: char) -> String {
        if self.mode == "zh" && !self.shift {
            if key == '"' {
                self.open_double_quote = !self.open_double_quote;
                return if self.open_double_quote {
                    "\u{201c}".into()
                } else {
                    "\u{201d}".into()
                };
            }
            if key == '\'' {
                self.open_single_quote = !self.open_single_quote;
                return if self.open_single_quote {
                    "\u{2018}".into()
                } else {
                    "\u{2019}".into()
                };
            }
            if let Some(p) = zh_punct(key) {
                return p.into();
            }
        }
        if self.shift {
            if let Some(up) = de_upper(key) {
                return up.into();
            }
            return key.to_uppercase().collect();
        }
        key.to_lowercase().collect()
    }

    fn type_letter(&mut self, key: char) -> bool {
        if self.mode == "zh" && self.shift && !self.has_composition() {
            return false;
        }
        if self.mode == "zh" && key == '\'' {
            if !self.buffer.is_empty() && !self.buffer.ends_with('\'') {
                self.buffer.push('\'');
                self.just_confirmed = false;
                self.refresh_zh();
                return true;
            }
            return false;
        }
        if !key.is_ascii_alphabetic() && key != '\u{00fc}' && key != '\u{00dc}' {
            return false;
        }
        if self.mode == "zh" {
            let c = if key == '\u{00fc}' || key == '\u{00dc}' {
                'v'
            } else {
                key.to_ascii_lowercase()
            };
            self.buffer.push(c);
            self.just_confirmed = false;
            self.refresh_zh();
            return true;
        }
        false
    }

    fn backspace_composition(&mut self) {
        if self.mode == "zh" {
            if self.just_confirmed
                && let Some(last) = self.confirmed.pop()
            {
                self.buffer = format!("{}{}", last.raw, self.buffer);
                self.just_confirmed = false;
                self.refresh_zh();
                return;
            }
            if !self.buffer.is_empty() {
                self.buffer.pop();
                if self.buffer.is_empty()
                    && let Some(last) = self.confirmed.pop()
                {
                    self.buffer = last.raw;
                }
                self.refresh_zh();
                return;
            }
            if let Some(last) = self.confirmed.pop() {
                self.buffer = last.raw;
                self.refresh_zh();
            }
            return;
        }
        if !self.buffer.is_empty() {
            self.buffer.pop();
            self.refresh_latin();
        }
    }

    fn commit_selected(&mut self, idx: usize) -> Option<String> {
        if self.mode != "zh" {
            return None;
        }
        let cand = self.current_page_slice().get(idx)?.clone();
        let consumed = cand.consumed_raw.min(self.buffer.len());
        if consumed > 0 && consumed < self.buffer.len() {
            let taken = self.buffer[..consumed].to_owned();
            let rest = self.buffer[consumed..].trim_start_matches('\'').to_owned();
            if !rest.is_empty() {
                let code = if cand.code.is_empty() {
                    taken.replace('\'', "")
                } else {
                    cand.code.clone()
                };
                self.confirmed.push(ConfirmedSegment {
                    word: cand.word,
                    raw: taken,
                    code,
                });
                self.buffer = rest;
                self.just_confirmed = true;
                self.refresh_zh();
                return None;
            }
        }

        let mut segments: Vec<(String, String)> = self
            .confirmed
            .iter()
            .map(|s| (s.word.clone(), s.code.clone()))
            .collect();
        if cand.segments.len() > 1 {
            segments.extend(cand.segments.iter().cloned());
        } else {
            let seg_code = if cand.code.is_empty() {
                self.buffer.replace('\'', "")
            } else {
                cand.code.clone()
            };
            segments.push((cand.word.clone(), seg_code));
        }

        let full_word = format!("{}{}", self.confirmed_text(), cand.word);
        let full_code: String = segments.iter().map(|(_, c)| c.as_str()).collect();
        if cand.kind != "english" {
            self.engine.record_commit(&full_code, &full_word, &segments);
        }
        self.reset_composition();
        Some(full_word)
    }

    fn commit_buffer(&mut self) -> String {
        if self.mode != "zh" || !self.has_composition() {
            return String::new();
        }
        let out = format!("{}{}", self.confirmed_text(), self.buffer);
        self.reset_composition();
        out
    }

    fn snapshot_candidates(&mut self) -> KeyboardCandidates {
        let confirmed = self.confirmed_text();
        let display_buf = if self.mode == "zh" && !self.buffer.is_empty() {
            self.buffer.replace('v', "\u{00fc}")
        } else {
            self.buffer.clone()
        };
        let active_preedit = if self.mode == "zh" && !self.buffer.is_empty() {
            self.all_candidates
                .first()
                .and_then(|c| c.preedit.clone())
                .unwrap_or(display_buf)
        } else {
            display_buf
        };
        let preedit = if !confirmed.is_empty() {
            if !active_preedit.is_empty() {
                format!("{confirmed} {active_preedit}")
            } else {
                confirmed
            }
        } else {
            active_preedit
        };
        let pages = self.total_pages();
        let words: Vec<String> = self
            .current_page_slice()
            .iter()
            .map(|c| c.word.clone())
            .collect();
        let count = self.engine.user_db.size();
        KeyboardCandidates {
            page: self.page,
            pages,
            preedit,
            words,
            selected: self.selected,
            prev: self.page > 0,
            next: self.page + 1 < pages,
            count,
        }
    }

    pub fn apply(
        &mut self,
        action: &str,
        mode: &str,
        config: &KeyboardConfig,
        token: u64,
        key: char,
        shift: bool,
        index: usize,
        latin_prefix: &str,
    ) -> Result<ImeOutcome, String> {
        let norm_mode = match mode {
            "en" | "de" | "zh" => mode,
            _ => match config.mode.as_str() {
                "en" | "de" => config.mode.as_str(),
                _ => "zh",
            },
        };
        let next_schema = Schema::from_str(&config.schema);
        if self.target_token != token || self.mode != norm_mode || self.engine.schema != next_schema {
            self.target_token = token;
            self.mode = norm_mode.to_owned();
            self.reset_composition();
        }
        self.configure(config);
        self.shift = shift;

        if action == "key"
            && norm_mode == "zh"
            && (key.is_ascii_alphabetic() || key == '\u{00fc}' || key == '\u{00dc}')
            && !self.shift
        {
            self.ensure_loaded("zh")?;
        }
        if action == "prefix" && norm_mode != "zh" {
            self.ensure_loaded(norm_mode)?;
        }

        let mut text = String::new();
        let mut erase = false;
        let mut prefix = String::new();

        let choose = |this: &mut Self, n: usize, prefix_out: &mut String| -> String {
            if this.mode == "zh" {
                if !this.current_page_slice().is_empty() {
                    this.commit_selected(n).unwrap_or_default()
                } else {
                    this.commit_buffer()
                }
            } else {
                *prefix_out = this.buffer.clone();
                let word = this
                    .current_page_slice()
                    .get(n)
                    .map(|c| c.word.clone())
                    .unwrap_or_else(|| prefix_out.clone());
                this.reset_composition();
                word
            }
        };

        match action {
            "key" => {
                let page_len = self.current_page_slice().len();
                if !self.buffer.is_empty()
                    && let Some(digit) = key.to_digit(10)
                    && (1..=9).contains(&digit)
                    && (digit as usize) <= page_len
                {
                    text = choose(self, (digit - 1) as usize, &mut prefix);
                } else if self.mode != "zh" || !self.type_letter(key) {
                    text = self.letter_for_insert(key);
                }
            }
            "prefix" => {
                if self.mode != "zh" {
                    let chars: Vec<char> = latin_prefix.chars().collect();
                    let keep = chars.len().saturating_sub(64);
                    self.buffer = chars[keep..].iter().collect();
                    self.refresh_latin();
                }
            }
            "backspace" => {
                if self.mode == "zh" && self.has_composition() {
                    self.backspace_composition();
                } else {
                    erase = true;
                }
            }
            "space" | "enter" => {
                if self.mode == "zh" && self.has_composition() {
                    text = if self.shift && action == "enter" {
                        self.commit_buffer()
                    } else {
                        let sel = self.selected;
                        choose(self, sel, &mut prefix)
                    };
                } else {
                    if self.mode != "zh" && !self.buffer.is_empty() {
                        let sel = self.selected;
                        text = choose(self, sel, &mut prefix);
                    }
                    text.push(if action == "space" { ' ' } else { '\n' });
                }
            }
            "choose" => {
                text = choose(self, index, &mut prefix);
            }
            "forget" => {
                if self.mode == "zh"
                    && let Some(cand) = self.current_page_slice().get(index).cloned()
                {
                    self.engine.user_db.forget(&cand.code, &cand.word);
                    self.refresh_zh();
                }
            }
            "previous" => {
                if self.page > 0 {
                    self.page -= 1;
                    self.selected = 0;
                    self.clamp_page();
                }
            }
            "next" => {
                if self.page + 1 < self.total_pages() {
                    self.page += 1;
                    self.selected = 0;
                    self.clamp_page();
                }
            }
            "clear" | "reset" => {
                self.reset_composition();
            }
            _ => {}
        }

        let candidates = self.snapshot_candidates();
        Ok(ImeOutcome {
            text,
            erase,
            prefix,
            candidates,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn repo_root() -> PathBuf {
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../..")
    }

    #[test]
    fn native_ime_composes_chinese_sentences_barriers_abbrevs_and_shuangpin() {
        let root = repo_root();
        if !root.join("assets/ime/ime-dict-zh.idx").is_file() {
            return;
        }
        let tmp = std::env::temp_dir().join(format!("cibyp-rust-ime-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&tmp);
        let mut ime = NativeIme::new(Some(&tmp), vec![root]);
        let cfg = KeyboardConfig::default();

        // 1. "nihao" -> "你好"
        let mut last = None;
        for ch in "nihao".chars() {
            last = Some(ime.apply("key", "zh", &cfg, 1, ch, false, 0, "").unwrap());
        }
        let out = last.unwrap();
        assert_eq!(out.candidates.words.first().map(String::as_str), Some("你好"));
        let committed = ime.apply("choose", "zh", &cfg, 1, ' ', false, 0, "").unwrap();
        assert_eq!(committed.text, "你好");
        assert!(ime.user_word_count() >= 1);
        assert!(tmp.join("data/v3-ime-userdb.json").is_file());

        // 2. Whole-sentence Viterbi composition: "jintiantianqizhenhao" -> "今天天气真好"
        let mut sent = None;
        for ch in "jintiantianqizhenhao".chars() {
            sent = Some(ime.apply("key", "zh", &cfg, 2, ch, false, 0, "").unwrap());
        }
        assert_eq!(
            sent.unwrap().candidates.words.first().map(String::as_str),
            Some("今天天气真好")
        );

        // 3. Apostrophe barrier: "xi'an" -> "西安"
        let mut xian = None;
        for ch in "xi'an".chars() {
            xian = Some(ime.apply("key", "zh", &cfg, 3, ch, false, 0, "").unwrap());
        }
        assert!(
            xian.unwrap().candidates.words.iter().take(3).any(|w| w == "西安"),
            "xi'an should yield 西安"
        );

        // 4. Abbreviations: "zg" -> "中国", "jttq" -> "今天天气", "nh" contains "你好"
        let mut zg = None;
        for ch in "zg".chars() {
            zg = Some(ime.apply("key", "zh", &cfg, 4, ch, false, 0, "").unwrap());
        }
        assert_eq!(zg.unwrap().candidates.words.first().map(String::as_str), Some("中国"));

        let mut jttq = None;
        for ch in "jttq".chars() {
            jttq = Some(ime.apply("key", "zh", &cfg, 41, ch, false, 0, "").unwrap());
        }
        assert_eq!(jttq.unwrap().candidates.words.first().map(String::as_str), Some("今天天气"));

        let mut abbr = None;
        for ch in "nh".chars() {
            abbr = Some(ime.apply("key", "zh", &cfg, 42, ch, false, 0, "").unwrap());
        }
        assert!(abbr.unwrap().candidates.words.iter().take(9).any(|w| w == "你好"));

        // 4b. Long multi-clause sentence (37 chars)
        let t0 = std::time::Instant::now();
        let mut long_sent = None;
        for ch in "jintiantianqizhenhaowoxiangqugongyuan".chars() {
            long_sent = Some(ime.apply("key", "zh", &cfg, 43, ch, false, 0, "").unwrap());
        }
        let elapsed_us = t0.elapsed().as_micros();
        assert_eq!(
            long_sent.unwrap().candidates.words.first().map(String::as_str),
            Some("今天天气真好我想去公园")
        );
        eprintln!("[rust-ime] 37-keystroke incremental sentence decode: {elapsed_us} us");

        // 5. Shuangpin (xiaohe): "nihc" -> "你好" (ni + hc -> ni + hao)
        let mut sp_cfg = cfg.clone();
        sp_cfg.schema = "xiaohe".into();
        let mut sp = None;
        for ch in "nihc".chars() {
            sp = Some(ime.apply("key", "zh", &sp_cfg, 5, ch, false, 0, "").unwrap());
        }
        assert_eq!(sp.unwrap().candidates.words.first().map(String::as_str), Some("你好"));

        // 6. English & German prefix prediction
        let en = ime.apply("prefix", "en", &cfg, 6, ' ', false, 0, "hel").unwrap();
        assert_eq!(en.candidates.preedit, "hel");
        assert!(en.candidates.words.iter().any(|w| w.eq_ignore_ascii_case("hello") || w.to_lowercase().starts_with("hel")));

        let de = ime.apply("prefix", "de", &cfg, 7, ' ', false, 0, "ha").unwrap();
        assert_eq!(de.candidates.preedit, "ha");
        assert!(!de.candidates.words.is_empty());

        // 7. Release & clear DB
        ime.clear_db();
        assert_eq!(ime.user_word_count(), 0);
        ime.release();
        let _ = fs::remove_dir_all(&tmp);
    }
}
