// SPDX-License-Identifier: GPL-3.0-or-later
//! Routing IDs and on-disk cache shared with src/main/opencode-headers.js.
use cibyp_protocol::discovery::now_ms;
use cibyp_protocol::disk::{atomic_write_json, read_json_or};
use rand::Rng;
use regex::Regex;
use reqwest::{
    Url,
    header::{AUTHORIZATION, HeaderMap, HeaderValue, USER_AGENT},
};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    collections::VecDeque,
    path::PathBuf,
    sync::{LazyLock, Mutex},
};

const LIMIT: usize = 2000;
static SESSION: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^ses_[0-9a-f]{12}[0-9A-Za-z]{14}$").unwrap());
static VERSION: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?$").unwrap());

fn routing_id(session: bool) -> String {
    static CLOCK: Mutex<(u64, u64)> = Mutex::new((0, 0));
    let current = {
        let mut clock = CLOCK.lock().unwrap();
        let now = now_ms();
        if clock.0 != now {
            *clock = (now, 0);
        }
        clock.1 += 1;
        now * 4096 + clock.1
    };
    let stamp = (if session { !current } else { current }) & 0xffffffffffff;
    let prefix = if session { "ses" } else { "msg" };
    let suffix: String = rand::thread_rng()
        .sample_iter(rand::distributions::Alphanumeric)
        .take(14)
        .map(char::from)
        .collect();
    format!("{prefix}_{stamp:012x}{suffix}")
}

pub(crate) struct Sessions {
    file: PathBuf,
    ids: VecDeque<(String, String)>,
}

impl Sessions {
    pub fn load(file: PathBuf) -> Self {
        let mut ids = VecDeque::new();
        let entries = read_json_or(&file, Value::Null);
        for pair in entries.as_array().into_iter().flatten().rev().take(LIMIT) {
            if let (Some(hash), Some(id)) = (pair[0].as_str(), pair[1].as_str())
                && hash.len() == 64
                && hash.bytes().all(|b| b.is_ascii_hexdigit())
                && SESSION.is_match(id)
            {
                ids.push_front((hash.to_owned(), id.to_owned()));
            }
        }
        Self { file, ids }
    }

    pub fn resolve(&mut self, key: &str) -> String {
        let key = key.trim();
        if SESSION.is_match(key) {
            return key.to_owned();
        }
        let hash = hex::encode(Sha256::digest(if key.is_empty() { "default" } else { key }));
        if let Some((_, id)) = self.ids.iter().rev().find(|(k, _)| k == &hash) {
            return id.clone();
        }
        let id = routing_id(true);
        self.ids.push_back((hash, id.clone()));
        if self.ids.len() > LIMIT {
            self.ids.pop_front();
        }
        // Keep affinity in memory even if a read-only profile can't cache it.
        let _ = atomic_write_json(&self.file, &json!(self.ids));
        id
    }
}

pub fn is_gateway(url: &Url) -> bool {
    url.scheme() == "https"
        && url
            .host_str()
            .is_some_and(|h| h == "opencode.ai" || h.ends_with(".opencode.ai"))
}

pub fn add_headers(headers: &mut HeaderMap, url: &Url, version: &str, session: &str) {
    let version = if VERSION.is_match(version)
        && version
            .split('.')
            .next()
            .and_then(|v| v.parse::<u32>().ok())
            .is_some_and(|v| v >= 2)
    {
        version
    } else {
        "2.0.30"
    };
    headers.insert(
        USER_AGENT,
        format!("opencode/latest/{version}/cli").parse().unwrap(),
    );
    let id = HeaderValue::from_str(session).unwrap();
    for name in [
        "x-opencode-session",
        "x-opencode-session-id",
        "x-session-affinity",
        "x-session-id",
    ] {
        headers.insert(name, id.clone());
    }
    headers.insert("x-opencode-request", routing_id(false).parse().unwrap());
    headers.insert("x-opencode-client", HeaderValue::from_static("cli"));
    headers.insert("x-opencode-project", HeaderValue::from_static("global"));
    if !url.path().starts_with("/inference/") && !headers.contains_key(AUTHORIZATION) {
        headers.insert(AUTHORIZATION, HeaderValue::from_static("Bearer public"));
    }
}
