// SPDX-License-Identifier: GPL-3.0-or-later
//! Unified proxy configuration & OS/env resolution matching `src/main/net-proxy.js`.
//! Supports `proxy.mode` (`none` | `system` | `manual`), `proxy.http`, `proxy.https`,
//! `proxy.bypass`, legacy `proxy.enabled`/`proxy.url`, HTTP/HTTPS/SOCKS5 proxies,
//! Windows registry system proxy detection, and connectivity testing.
use cibyp_protocol::logging;
use serde_json::{Value, json};
use std::time::{Duration, Instant};

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ProxyConfig {
    pub mode: String, // "none" | "system" | "manual"
    pub http: String,
    pub https: String,
    pub bypass: String,
}

impl Default for ProxyConfig {
    fn default() -> Self {
        Self {
            mode: "system".into(),
            http: String::new(),
            https: String::new(),
            bypass: "localhost,127.0.0.1,::1".into(),
        }
    }
}

pub fn normalize_proxy_url(raw: &str) -> Option<String> {
    let s = raw.trim();
    if s.is_empty() {
        return None;
    }
    let lower = s.to_ascii_lowercase();
    if lower.starts_with("http://")
        || lower.starts_with("https://")
        || lower.starts_with("socks4://")
        || lower.starts_with("socks5://")
        || lower.starts_with("socks5h://")
    {
        return Some(s.to_owned());
    }
    if lower.starts_with("socks://") {
        return Some(format!("socks5://{}", &s[8..]));
    }
    if lower.starts_with("socks") && !s.contains("://") {
        return Some(format!("socks5://{s}"));
    }
    Some(format!("http://{s}"))
}

fn normalize_bypass_csv(raw: &str) -> String {
    let mut parts: Vec<String> = Vec::new();
    for item in raw.split([',', ';', '\n']) {
        let t = item.trim();
        if t.is_empty() {
            continue;
        }
        if t.eq_ignore_ascii_case("<local>") {
            for loc in ["localhost", "127.0.0.1", "::1"] {
                if !parts.iter().any(|p| p == loc) {
                    parts.push(loc.to_owned());
                }
            }
        } else if !parts.iter().any(|p| p.eq_ignore_ascii_case(t)) {
            parts.push(t.to_owned());
        }
    }
    parts.join(",")
}

#[derive(Clone, Debug, Default)]
pub struct SystemProxyInfo {
    pub http: Option<String>,
    pub https: Option<String>,
    pub bypass: String,
    pub source: &'static str,
}

pub fn detect_system_proxy() -> SystemProxyInfo {
    let env_get = |k: &str| {
        std::env::var(k)
            .ok()
            .and_then(|v| normalize_proxy_url(&v))
    };
    let env_https = env_get("HTTPS_PROXY")
        .or_else(|| env_get("https_proxy"))
        .or_else(|| env_get("ALL_PROXY"))
        .or_else(|| env_get("all_proxy"));
    let env_http = env_get("HTTP_PROXY")
        .or_else(|| env_get("http_proxy"))
        .or_else(|| env_get("ALL_PROXY"))
        .or_else(|| env_get("all_proxy"));
    let env_no = std::env::var("NO_PROXY")
        .or_else(|_| std::env::var("no_proxy"))
        .unwrap_or_default();
    if env_http.is_some() || env_https.is_some() {
        return SystemProxyInfo {
            http: env_http,
            https: env_https,
            bypass: normalize_bypass_csv(&env_no),
            source: "env",
        };
    }

    #[cfg(windows)]
    {
        if let Some(win) = detect_windows_registry_proxy() {
            return win;
        }
    }

    SystemProxyInfo {
        http: None,
        https: None,
        bypass: normalize_bypass_csv(&env_no),
        source: "direct",
    }
}

#[cfg(windows)]
fn detect_windows_registry_proxy() -> Option<SystemProxyInfo> {
    use std::os::windows::process::CommandExt;
    use std::process::Command;

    let out = Command::new("reg.exe")
        .args([
            "query",
            r"HKCU\Software\Microsoft\Windows\CurrentVersion\Internet Settings",
        ])
        .creation_flags(0x08000000)
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&out.stdout);
    let mut enabled = false;
    let mut server = String::new();
    let mut override_str = String::new();
    for line in text.lines() {
        let parts: Vec<&str> = line.split_whitespace().collect();
        if parts.len() < 3 {
            continue;
        }
        match parts[0] {
            "ProxyEnable" => {
                enabled = parts[2] == "0x1" || parts[2] == "1";
            }
            "ProxyServer" => {
                server = parts[2..].join(" ");
            }
            "ProxyOverride" => {
                override_str = parts[2..].join(" ");
            }
            _ => {}
        }
    }
    if !enabled || server.trim().is_empty() {
        return None;
    }
    let mut http = None;
    let mut https = None;
    let mut socks = None;
    if server.contains('=') {
        for entry in server.split(';') {
            if let Some((k, v)) = entry.split_once('=') {
                match k.trim().to_ascii_lowercase().as_str() {
                    "http" => http = normalize_proxy_url(v),
                    "https" => https = normalize_proxy_url(v),
                    "socks" => {
                        let clean = v.trim();
                        if !clean.is_empty() {
                            socks = Some(if clean.contains("://") {
                                clean.to_owned()
                            } else {
                                format!("socks5://{clean}")
                            });
                        }
                    }
                    _ => {}
                }
            }
        }
    } else {
        let u = normalize_proxy_url(&server);
        http = u.clone();
        https = u;
    }
    if http.is_none() {
        http = socks.clone().or_else(|| https.clone());
    }
    if https.is_none() {
        https = socks.or_else(|| http.clone());
    }
    Some(SystemProxyInfo {
        http,
        https,
        bypass: normalize_bypass_csv(&override_str),
        source: "windows-registry",
    })
}

impl ProxyConfig {
    pub fn from_settings(settings: &Value) -> Self {
        let Some(p) = settings.get("proxy").filter(|v| v.is_object()) else {
            return Self::default();
        };
        let http_raw = p
            .get("http")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_owned();
        let https_raw = p
            .get("https")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_owned();
        let legacy_url = p
            .get("url")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_owned();
        let bypass = p
            .get("bypass")
            .and_then(Value::as_str)
            .unwrap_or("localhost,127.0.0.1,::1")
            .trim()
            .to_owned();

        let mode = if let Some(m) = p.get("mode").and_then(Value::as_str) {
            match m.trim().to_ascii_lowercase().as_str() {
                "none" | "direct" => "none".to_owned(),
                "manual" => "manual".to_owned(),
                _ => "system".to_owned(),
            }
        } else if p.get("enabled").and_then(Value::as_bool) == Some(true) && !legacy_url.is_empty()
        {
            "manual".to_owned()
        } else if p.get("enabled").and_then(Value::as_bool) == Some(false) {
            "none".to_owned()
        } else {
            "system".to_owned()
        };

        let http = if !http_raw.is_empty() {
            http_raw
        } else {
            legacy_url.clone()
        };
        let https = if !https_raw.is_empty() {
            https_raw
        } else {
            legacy_url
        };
        Self {
            mode,
            http,
            https,
            bypass,
        }
    }

    pub fn from_single_url(url: Option<&str>) -> Self {
        match url.and_then(normalize_proxy_url) {
            Some(u) => Self {
                mode: "manual".into(),
                http: u.clone(),
                https: u,
                bypass: "localhost,127.0.0.1,::1".into(),
            },
            None => Self::default(),
        }
    }

    pub fn effective_summary(&self) -> (Option<String>, Option<String>, String, &'static str) {
        match self.mode.as_str() {
            "none" => (None, None, String::new(), "direct"),
            "manual" => {
                let h = normalize_proxy_url(&self.http);
                let s = normalize_proxy_url(&self.https);
                let eff_h = h.clone().or_else(|| s.clone());
                let eff_s = s.or(h);
                let bypass = normalize_bypass_csv(&self.bypass);
                (eff_h, eff_s, bypass, "manual")
            }
            _ => {
                let sys = detect_system_proxy();
                let bypass = if !self.bypass.trim().is_empty() && sys.bypass.is_empty() {
                    normalize_bypass_csv(&self.bypass)
                } else {
                    sys.bypass
                };
                (sys.http, sys.https, bypass, sys.source)
            }
        }
    }

    pub fn effective_url(&self) -> Option<String> {
        let (h, s, _, _) = self.effective_summary();
        s.or(h)
    }

    pub fn apply_to_builder(
        &self,
        mut builder: reqwest::ClientBuilder,
    ) -> Result<reqwest::ClientBuilder, String> {
        // Clear implicit env proxy first so our explicit mode/bypass semantics are deterministic.
        builder = builder.no_proxy();
        let (http_opt, https_opt, bypass_csv, _) = self.effective_summary();
        let no_proxy = if bypass_csv.is_empty() {
            None
        } else {
            reqwest::NoProxy::from_string(&bypass_csv)
        };
        match (http_opt, https_opt) {
            (None, None) => Ok(builder),
            (Some(h), Some(s)) if h == s => {
                let mut p =
                    reqwest::Proxy::all(&h).map_err(|e| format!("Invalid proxy URL '{h}': {e}"))?;
                if let Some(np) = no_proxy {
                    p = p.no_proxy(Some(np));
                }
                Ok(builder.proxy(p))
            }
            (h_opt, s_opt) => {
                if let Some(h) = h_opt {
                    let mut p = reqwest::Proxy::http(&h)
                        .map_err(|e| format!("Invalid HTTP proxy URL '{h}': {e}"))?;
                    if let Some(np) = no_proxy.clone() {
                        p = p.no_proxy(Some(np));
                    }
                    builder = builder.proxy(p);
                }
                if let Some(s) = s_opt {
                    let mut p = reqwest::Proxy::https(&s)
                        .map_err(|e| format!("Invalid HTTPS proxy URL '{s}': {e}"))?;
                    if let Some(np) = no_proxy {
                        p = p.no_proxy(Some(np));
                    }
                    builder = builder.proxy(p);
                }
                Ok(builder)
            }
        }
    }

    pub fn env_overrides(&self) -> Vec<(&'static str, String)> {
        let (h, s, bypass, _) = self.effective_summary();
        let mut out = Vec::new();
        if let Some(u) = h {
            out.push(("HTTP_PROXY", u.clone()));
            out.push(("http_proxy", u));
        }
        if let Some(u) = s {
            out.push(("HTTPS_PROXY", u.clone()));
            out.push(("https_proxy", u));
        }
        if !bypass.is_empty() {
            out.push(("NO_PROXY", bypass.clone()));
            out.push(("no_proxy", bypass));
        }
        out
    }

    pub async fn test_connectivity(&self, url: &str) -> Value {
        let target = if url.trim().is_empty() {
            "https://api.deepseek.com"
        } else {
            url.trim()
        };
        let (h, s, bypass, source) = self.effective_summary();
        let started = Instant::now();
        let builder = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(10))
            .timeout(Duration::from_secs(12))
            .user_agent("CIBYP-Rust-Baby/0.1");
        let client = match self.apply_to_builder(builder).and_then(|b| {
            b.build().map_err(|e| e.to_string())
        }) {
            Ok(c) => c,
            Err(e) => {
                logging::warn("proxy", format!("connectivity test build failed: {e}"));
                return json!({
                    "ok": false,
                    "mode": self.mode,
                    "source": source,
                    "httpProxy": h.unwrap_or_default(),
                    "httpsProxy": s.unwrap_or_default(),
                    "bypass": bypass,
                    "error": e
                });
            }
        };
        match client.head(target).send().await {
            Ok(resp) => {
                let ms = started.elapsed().as_millis() as u64;
                let code = resp.status().as_u16();
                logging::info(
                    "proxy",
                    format!(
                        "connectivity test ok target={target} mode={} source={source} status={code} latency={ms}ms",
                        self.mode
                    ),
                );
                json!({
                    "ok": true,
                    "mode": self.mode,
                    "source": source,
                    "target": target,
                    "status": code,
                    "latencyMs": ms,
                    "httpProxy": h.unwrap_or_default(),
                    "httpsProxy": s.unwrap_or_default(),
                    "bypass": bypass
                })
            }
            Err(e) => {
                let ms = started.elapsed().as_millis() as u64;
                logging::warn(
                    "proxy",
                    format!(
                        "connectivity test failed target={target} mode={} source={source} latency={ms}ms err={e}",
                        self.mode
                    ),
                );
                json!({
                    "ok": false,
                    "mode": self.mode,
                    "source": source,
                    "target": target,
                    "latencyMs": ms,
                    "httpProxy": h.unwrap_or_default(),
                    "httpsProxy": s.unwrap_or_default(),
                    "bypass": bypass,
                    "error": e.to_string()
                })
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_manual_and_legacy_proxy_settings() {
        assert_eq!(
            normalize_proxy_url("127.0.0.1:7890").as_deref(),
            Some("http://127.0.0.1:7890")
        );
        assert_eq!(
            normalize_proxy_url("socks5://127.0.0.1:1080").as_deref(),
            Some("socks5://127.0.0.1:1080")
        );
        let cfg = ProxyConfig::from_settings(&json!({
            "proxy": {
                "mode": "manual",
                "http": "127.0.0.1:7890",
                "https": "socks5://127.0.0.1:7891",
                "bypass": "localhost;<local>;*.internal"
            }
        }));
        let (h, s, bypass, src) = cfg.effective_summary();
        assert_eq!(src, "manual");
        assert_eq!(h.as_deref(), Some("http://127.0.0.1:7890"));
        assert_eq!(s.as_deref(), Some("socks5://127.0.0.1:7891"));
        assert!(bypass.contains("127.0.0.1") && bypass.contains("*.internal"));

        let none = ProxyConfig::from_settings(&json!({"proxy": {"mode": "none", "http": "127.0.0.1:7890"}}));
        assert!(none.effective_url().is_none());
    }
}
