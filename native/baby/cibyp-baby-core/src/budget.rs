// SPDX-License-Identifier: GPL-3.0-or-later
//! Token Usage Accounting, Automatic `models.dev` Pricing, and Budget Control
//! aligned 1:1 with `src/shared/pricing.ts`, `src/main/services/model-pricing.ts`,
//! and `src/main/services/budget.ts`.
use crate::llm::TokenUsage;
use crate::proxy::ProxyConfig;
use chrono::{Datelike, Duration, FixedOffset, Timelike, Utc};
use cibyp_protocol::discovery::now_ms;
use cibyp_protocol::disk::{DataPaths, atomic_write_json};
use serde_json::{Map, Value, json};
use std::collections::{BTreeMap, HashMap};
use std::fs;
use std::path::PathBuf;
use std::sync::{OnceLock, RwLock};
use url::Url;

const MODELS_DEV_URL: &str = "https://models.dev/api.json";
const MODELS_DEV_TTL_MS: u64 = 24 * 60 * 60 * 1000;

#[derive(Clone, Debug, Default)]
pub struct ModelPrice {
    pub input: Option<f64>,
    pub output: Option<f64>,
    pub cache_read: Option<f64>,
    pub cache_write: Option<f64>,
}

#[derive(Default)]
struct PricingCatalog {
    loaded_from_disk: bool,
    fetched_at: Option<u64>,
    hosts: HashMap<String, Vec<String>>,
    prices: HashMap<String, HashMap<String, Option<ModelPrice>>>,
    model_count: usize,
}

static PRICING_CACHE: OnceLock<RwLock<PricingCatalog>> = OnceLock::new();

fn pricing_lock() -> &'static RwLock<PricingCatalog> {
    PRICING_CACHE.get_or_init(|| RwLock::new(PricingCatalog::default()))
}

fn models_dev_cache_file(paths: &DataPaths) -> PathBuf {
    paths.data_dir.join("models-dev.json")
}

type CompiledModelsDev = (
    HashMap<String, Vec<String>>,
    HashMap<String, HashMap<String, Option<ModelPrice>>>,
    usize,
);

fn compile_models_dev(data: &Value) -> CompiledModelsDev {
    let mut hosts: HashMap<String, Vec<String>> = HashMap::new();
    let mut prices: HashMap<String, HashMap<String, Option<ModelPrice>>> = HashMap::new();
    let mut model_count = 0usize;

    let Some(providers) = data.as_object() else {
        return (hosts, prices, 0);
    };
    for (prov_key, prov_val) in providers {
        if let Some(api) = prov_val.get("api").and_then(Value::as_str)
            && let Ok(parsed) = Url::parse(api)
            && let Some(host) = parsed.host_str()
        {
            hosts
                .entry(host.to_ascii_lowercase())
                .or_default()
                .push(prov_key.clone());
        }
        let Some(models_obj) = prov_val.get("models").and_then(Value::as_object) else {
            continue;
        };
        let mut table = HashMap::with_capacity(models_obj.len());
        for (model_id, m_val) in models_obj {
            if m_val.is_null() {
                continue;
            }
            let cost = m_val.get("cost").and_then(Value::as_object).map(|c| ModelPrice {
                input: c.get("input").and_then(Value::as_f64).filter(|v| v.is_finite()),
                output: c.get("output").and_then(Value::as_f64).filter(|v| v.is_finite()),
                cache_read: c.get("cache_read").and_then(Value::as_f64).filter(|v| v.is_finite()),
                cache_write: c.get("cache_write").and_then(Value::as_f64).filter(|v| v.is_finite()),
            });
            if cost.is_some() {
                model_count += 1;
            }
            table.insert(model_id.clone(), cost);
        }
        prices.insert(prov_key.clone(), table);
    }
    (hosts, prices, model_count)
}

pub fn ensure_pricing_loaded(paths: &DataPaths) {
    {
        if let Ok(guard) = pricing_lock().read()
            && guard.loaded_from_disk
        {
            return;
        }
    }
    let file = models_dev_cache_file(paths);
    let loaded = fs::read_to_string(&file)
        .ok()
        .and_then(|raw| serde_json::from_str::<Value>(raw.trim_start_matches('\u{feff}')).ok());
    if let Ok(mut guard) = pricing_lock().write() {
        guard.loaded_from_disk = true;
        if let Some(doc) = loaded {
            let (data_ref, ts) = if doc.get("data").is_some_and(Value::is_object) {
                (
                    &doc["data"],
                    doc.get("fetchedAt").and_then(Value::as_u64),
                )
            } else {
                (&doc, Some(now_ms()))
            };
            let (hosts, prices, count) = compile_models_dev(data_ref);
            if !prices.is_empty() {
                guard.hosts = hosts;
                guard.prices = prices;
                guard.model_count = count;
                guard.fetched_at = ts;
            }
        }
    }
}

pub fn pricing_cache_status(paths: &DataPaths) -> Value {
    ensure_pricing_loaded(paths);
    if let Ok(guard) = pricing_lock().read() {
        json!({
            "loaded": !guard.prices.is_empty(),
            "fetchedAt": guard.fetched_at,
            "modelCount": guard.model_count,
            "providerCount": guard.prices.len(),
        })
    } else {
        json!({"loaded": false, "fetchedAt": null, "modelCount": 0, "providerCount": 0})
    }
}

pub fn is_pricing_stale(paths: &DataPaths) -> bool {
    ensure_pricing_loaded(paths);
    if let Ok(guard) = pricing_lock().read() {
        let Some(ts) = guard.fetched_at else {
            return true;
        };
        guard.prices.is_empty() || now_ms().saturating_sub(ts) >= MODELS_DEV_TTL_MS
    } else {
        true
    }
}

pub async fn refresh_models_dev_pricing(paths: &DataPaths, settings: &Value) -> Result<Value, String> {
    let proxy = ProxyConfig::from_settings(settings);
    let builder = proxy.apply_to_builder(
        reqwest::Client::builder().timeout(std::time::Duration::from_secs(15)),
    )?;
    let client = builder.build().map_err(|e| e.to_string())?;
    let resp = client
        .get(MODELS_DEV_URL)
        .header("User-Agent", "cibyp/2.0")
        .send()
        .await
        .map_err(|e| format!("Failed to fetch models.dev pricing: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("models.dev returned HTTP {}", resp.status().as_u16()));
    }
    let data: Value = resp
        .json()
        .await
        .map_err(|e| format!("Invalid models.dev JSON: {e}"))?;
    let ts = now_ms();
    let (hosts, prices, count) = compile_models_dev(&data);
    if prices.is_empty() {
        return Err("models.dev returned an empty catalog".into());
    }
    let file = models_dev_cache_file(paths);
    let _ = atomic_write_json(&file, &json!({ "fetchedAt": ts, "data": data }));
    if let Ok(mut guard) = pricing_lock().write() {
        guard.loaded_from_disk = true;
        guard.hosts = hosts;
        guard.prices = prices;
        guard.model_count = count;
        guard.fetched_at = Some(ts);
    }
    Ok(pricing_cache_status(paths))
}

fn manual_override_to_price(ov: &Value) -> Option<Value> {
    let obj = ov.as_object()?;
    let mut out = Map::new();
    let in_m = obj
        .get("inputPerM")
        .and_then(Value::as_f64)
        .filter(|v| v.is_finite() && *v >= 0.0)
        .or_else(|| {
            obj.get("promptPerK")
                .and_then(Value::as_f64)
                .filter(|v| v.is_finite() && *v >= 0.0)
                .map(|v| v * 1000.0)
        });
    let out_m = obj
        .get("outputPerM")
        .and_then(Value::as_f64)
        .filter(|v| v.is_finite() && *v >= 0.0)
        .or_else(|| {
            obj.get("completionPerK")
                .and_then(Value::as_f64)
                .filter(|v| v.is_finite() && *v >= 0.0)
                .map(|v| v * 1000.0)
        });
    if let Some(v) = in_m {
        out.insert("inputPerM".into(), json!(v));
    }
    if let Some(v) = out_m {
        out.insert("outputPerM".into(), json!(v));
    }
    if let Some(v) = obj
        .get("cacheReadPerM")
        .and_then(Value::as_f64)
        .filter(|v| v.is_finite() && *v >= 0.0)
    {
        out.insert("cacheReadPerM".into(), json!(v));
    }
    if let Some(v) = obj
        .get("cacheWritePerM")
        .and_then(Value::as_f64)
        .filter(|v| v.is_finite() && *v >= 0.0)
    {
        out.insert("cacheWritePerM".into(), json!(v));
    }
    if let Some(b) = obj.get("hasCacheWrite").and_then(Value::as_bool) {
        out.insert("hasCacheWrite".into(), json!(b));
    }
    if out.is_empty() {
        None
    } else {
        Some(Value::Object(out))
    }
}

fn is_subscription_provider(provider: &str, billing_mode: Option<&str>) -> bool {
    if billing_mode == Some("subscription") {
        return true;
    }
    matches!(
        provider,
        "opencode-go" | "chatgpt-codex" | "claude-subscription"
    )
}

/// Resolves effective per-million-token pricing for `(model, provider, api_url)` following
/// Node's exact precedence: manual `settings.budget.models[model]` override -> `models.dev`
/// catalog by provider/host -> unknown.
pub fn resolve_model_pricing(
    paths: Option<&DataPaths>,
    model: &str,
    provider: &str,
    overrides: Option<&Value>,
    billing_mode: Option<&str>,
    api_url: Option<&str>,
) -> Value {
    if let Some(p) = paths {
        ensure_pricing_loaded(p);
    }
    let subscription = is_subscription_provider(provider, billing_mode);
    let effective_billing = if subscription { "subscription" } else { "api" };

    let mut fetched_at: Option<u64> = None;
    let mut catalog_cost: Option<ModelPrice> = None;

    if !model.is_empty()
        && let Ok(guard) = pricing_lock().read()
    {
        fetched_at = guard.fetched_at;
        let mut keys: Vec<String> = match provider {
            "opencode-zen" => vec!["opencode".into()],
            "opencode-go" => vec!["opencode-go".into()],
            "claude-subscription" => vec!["anthropic".into()],
            "chatgpt-codex" => vec!["openai".into()],
            _ => Vec::new(),
        };
        if keys.is_empty()
            && let Some(u) = api_url.filter(|s| !s.is_empty())
            && let Ok(parsed) = Url::parse(u)
            && let Some(host) = parsed.host_str()
            && let Some(mapped) = guard.hosts.get(&host.to_ascii_lowercase())
        {
            keys.extend(mapped.iter().cloned());
        }
        if keys.is_empty() && api_url.is_none_or(str::is_empty) {
            keys.push(if provider == "anthropic-compat" {
                "anthropic".into()
            } else {
                "openai".into()
            });
        }

        // Exact provider/host match first (matching Node model-pricing.ts)
        let mut explicit_hit = false;
        for key in &keys {
            if let Some(table) = guard.prices.get(key)
                && let Some(entry) = table.get(model)
            {
                catalog_cost = entry.clone();
                explicit_hit = true;
                break;
            }
        }
        // Fallback: check known canonical providers if custom gateway URL didn't map to models.dev host
        if !explicit_hit {
            let bare = model.rsplit('/').next().unwrap_or(model);
            for fallback_prov in ["deepseek", "openai", "anthropic", "google", "openrouter", "xai", "moonshotai", "zhipuai", "alibaba"] {
                if let Some(table) = guard.prices.get(fallback_prov)
                    && let Some(Some(entry)) = table.get(model).or_else(|| table.get(bare))
                {
                    catalog_cost = Some(entry.clone());
                    break;
                }
            }
        }
    }

    let mut price_map = Map::new();
    let mut source = "unknown";
    if let Some(c) = catalog_cost {
        if let Some(v) = c.input {
            price_map.insert("inputPerM".into(), json!(v));
        }
        if let Some(v) = c.output {
            price_map.insert("outputPerM".into(), json!(v));
        }
        if let Some(v) = c.cache_read {
            price_map.insert("cacheReadPerM".into(), json!(v));
        }
        if let Some(v) = c.cache_write {
            price_map.insert("cacheWritePerM".into(), json!(v));
            price_map.insert("hasCacheWrite".into(), json!(true));
        } else {
            price_map.insert("hasCacheWrite".into(), json!(false));
        }
        source = "models.dev";
    }

    if let Some(ov_val) = overrides.and_then(manual_override_to_price)
        && let Some(ov_obj) = ov_val.as_object()
    {
        for (k, v) in ov_obj {
            price_map.insert(k.clone(), v.clone());
        }
        if !price_map.contains_key("hasCacheWrite") {
            price_map.insert(
                "hasCacheWrite".into(),
                json!(price_map.contains_key("cacheWritePerM")),
            );
        }
        source = "override";
    }

    json!({
        "price": Value::Object(price_map),
        "source": source,
        "fetchedAt": fetched_at,
        "billingMode": effective_billing,
        "apiReference": subscription && source != "unknown",
    })
}

/// Maps all 16 IANA timezone strings offered in CIBYP Settings to offsets (with DST approximation
/// for US/EU zones based on UTC month).
fn tz_offset(tz: &str) -> FixedOffset {
    let now = Utc::now();
    let month = now.month();
    let is_northern_dst = (4..=10).contains(&month);
    let secs = match tz.trim() {
        "Asia/Shanghai" | "Asia/Hong_Kong" | "Asia/Taipei" | "Asia/Singapore" | "PRC" => 8 * 3600,
        "Asia/Tokyo" | "Asia/Seoul" => 9 * 3600,
        "Asia/Kolkata" | "Asia/Calcutta" => 5 * 3600 + 1800,
        "Asia/Dubai" => 4 * 3600,
        "Europe/Moscow" => 3 * 3600,
        "Europe/London" => if is_northern_dst { 3600 } else { 0 },
        "Europe/Berlin" | "Europe/Paris" | "CET" => if is_northern_dst { 2 * 3600 } else { 3600 },
        "America/New_York" => if is_northern_dst { -4 * 3600 } else { -5 * 3600 },
        "America/Chicago" => if is_northern_dst { -5 * 3600 } else { -6 * 3600 },
        "America/Los_Angeles" => if is_northern_dst { -7 * 3600 } else { -8 * 3600 },
        "America/Sao_Paulo" => -3 * 3600,
        _ => 0,
    };
    FixedOffset::east_opt(secs).unwrap_or_else(|| FixedOffset::east_opt(0).unwrap())
}

pub fn today_key_tz(tz: &str) -> String {
    let now = Utc::now().with_timezone(&tz_offset(tz));
    format!("{:04}-{:02}-{:02}", now.year(), now.month(), now.day())
}

pub fn current_hour_tz(tz: &str) -> u32 {
    Utc::now().with_timezone(&tz_offset(tz)).hour()
}

pub fn budget_period_keys(period: &str, budget: &Value) -> (String, String) {
    let tz = budget.get("timezone").and_then(Value::as_str).unwrap_or("UTC");
    let now = Utc::now().with_timezone(&tz_offset(tz));
    let today = format!("{:04}-{:02}-{:02}", now.year(), now.month(), now.day());
    match period {
        "weekly" => {
            let mode = budget.get("weekMode").and_then(Value::as_str).unwrap_or("natural");
            let start = if mode == "rolling" {
                now.date_naive() - Duration::days(6)
            } else {
                let offset = now.weekday().num_days_from_monday() as i64;
                now.date_naive() - Duration::days(offset)
            };
            (
                format!("{:04}-{:02}-{:02}", start.year(), start.month(), start.day()),
                today,
            )
        }
        "monthly" => {
            let mode = budget.get("monthMode").and_then(Value::as_str).unwrap_or("natural");
            if mode == "rolling" {
                let start = now.date_naive() - Duration::days(29);
                (
                    format!("{:04}-{:02}-{:02}", start.year(), start.month(), start.day()),
                    today,
                )
            } else {
                (format!("{:04}-{:02}-01", now.year(), now.month()), today)
            }
        }
        _ => (today.clone(), today),
    }
}

#[derive(Clone, Debug, Default)]
pub struct UsageCost {
    pub cost_usd: f64,
    pub input_cost: f64,
    pub cache_read_cost: f64,
    pub output_cost: f64,
    pub cache_write_cost: f64,
    pub subscription_equivalent_usd: f64,
}

fn peak_multipliers(settings: &Value) -> (bool, f64, f64, f64, f64) {
    let peak = &settings["budget"]["peakHours"];
    let tz = settings
        .pointer("/budget/timezone")
        .and_then(Value::as_str)
        .unwrap_or("UTC");
    let hour = current_hour_tz(tz);
    let in_peak = if peak.get("enabled").and_then(Value::as_bool) == Some(true) {
        let start = peak.get("start").and_then(Value::as_u64).unwrap_or(9) as u32;
        let end = peak.get("end").and_then(Value::as_u64).unwrap_or(18) as u32;
        if start <= end {
            hour >= start && hour < end
        } else {
            hour >= start || hour < end
        }
    } else {
        false
    };
    let mul = |k: &str| -> f64 {
        if in_peak {
            peak.get(k).and_then(Value::as_f64).unwrap_or(1.0).max(0.0)
        } else {
            1.0
        }
    };
    (
        in_peak,
        mul("inputMul"),
        mul("outputMul"),
        mul("cacheReadMul"),
        mul("cacheWriteMul"),
    )
}

pub fn compute_usage_cost_resolved(
    paths: Option<&DataPaths>,
    usage: &TokenUsage,
    model: &str,
    provider: &str,
    api_url: Option<&str>,
    billing_mode: Option<&str>,
    settings: &Value,
) -> UsageCost {
    let manual = settings
        .pointer("/budget/models")
        .and_then(Value::as_object)
        .and_then(|m| m.get(model));
    let resolved = resolve_model_pricing(paths, model, provider, manual, billing_mode, api_url);
    let price = &resolved["price"];
    if !price.is_object() || price.as_object().is_none_or(Map::is_empty) {
        return UsageCost::default();
    }
    let in_per_m = price.get("inputPerM").and_then(Value::as_f64).unwrap_or(0.0).max(0.0);
    let out_per_m = price.get("outputPerM").and_then(Value::as_f64).unwrap_or(0.0).max(0.0);
    let cr_per_m = price
        .get("cacheReadPerM")
        .and_then(Value::as_f64)
        .unwrap_or(in_per_m)
        .max(0.0);
    let has_cw = price
        .get("hasCacheWrite")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let cw_per_m = if has_cw {
        price
            .get("cacheWritePerM")
            .and_then(Value::as_f64)
            .unwrap_or(in_per_m * 1.25)
            .max(0.0)
    } else {
        0.0
    };

    let (_in_peak, in_mul, out_mul, cr_mul, cw_mul) = peak_multipliers(settings);
    let cached = usage.cached_tokens.min(usage.prompt_tokens);
    let cache_creation = if has_cw {
        usage
            .cache_creation_tokens
            .min(usage.prompt_tokens.saturating_sub(cached))
    } else {
        0
    };
    let uncached = usage
        .prompt_tokens
        .saturating_sub(cached)
        .saturating_sub(cache_creation);

    let input_cost = (uncached as f64 / 1_000_000.0) * in_per_m * in_mul;
    let cache_read_cost = (cached as f64 / 1_000_000.0) * cr_per_m * cr_mul;
    let cache_write_cost = if has_cw {
        (cache_creation as f64 / 1_000_000.0) * cw_per_m * cw_mul
    } else {
        0.0
    };
    let output_cost = (usage.completion_tokens as f64 / 1_000_000.0) * out_per_m * out_mul;
    let total = input_cost + cache_read_cost + cache_write_cost + output_cost;

    if resolved["billingMode"] == "subscription" {
        UsageCost {
            cost_usd: 0.0,
            input_cost: 0.0,
            cache_read_cost: 0.0,
            output_cost: 0.0,
            cache_write_cost: 0.0,
            subscription_equivalent_usd: total,
        }
    } else {
        UsageCost {
            cost_usd: total,
            input_cost,
            cache_read_cost,
            output_cost,
            cache_write_cost,
            subscription_equivalent_usd: 0.0,
        }
    }
}

pub fn compute_usage_cost(usage: &TokenUsage, model: &str, provider: &str, settings: &Value) -> UsageCost {
    let api_url = settings.pointer("/llm/apiUrl").and_then(Value::as_str);
    compute_usage_cost_resolved(None, usage, model, provider, api_url, None, settings)
}

/// Records real usage into `settings.llm.usageHistory[today]` (with 90-day pruning) and
/// `dailyTokensUsed`, returning a settings patch suitable for `AgentRuntime::save_settings`.
pub fn build_usage_record_patch_with_paths(
    paths: Option<&DataPaths>,
    settings: &Value,
    usage: &TokenUsage,
    model: &str,
    provider: &str,
    api_url: Option<&str>,
    billing_mode: Option<&str>,
) -> Option<Value> {
    let pt = usage.prompt_tokens;
    let ct = usage.completion_tokens;
    let tt = if usage.total_tokens > 0 { usage.total_tokens } else { pt + ct };
    if tt == 0 {
        return None;
    }
    let tz = settings
        .pointer("/budget/timezone")
        .and_then(Value::as_str)
        .unwrap_or("UTC");
    let today = today_key_tz(tz);
    let hour = current_hour_tz(tz).to_string();
    let cost = compute_usage_cost_resolved(paths, usage, model, provider, api_url, billing_mode, settings);

    let mut day = settings
        .pointer("/llm/usageHistory")
        .and_then(Value::as_object)
        .and_then(|h| h.get(&today))
        .filter(|v| v.is_object())
        .cloned()
        .unwrap_or_else(|| {
            json!({
                "totalTokens": 0,
                "promptTokens": 0,
                "completionTokens": 0,
                "requestCount": 0,
                "models": {},
                "hours": {},
                "cachedTokens": 0,
                "cacheCreationTokens": 0,
                "costUSD": 0.0,
                "inputCost": 0.0,
                "cacheReadCost": 0.0,
                "outputCost": 0.0,
                "cacheWriteCost": 0.0,
                "subscriptionEquivalent": 0.0
            })
        });

    let add_u64 = |obj: &mut Value, k: &str, delta: u64| {
        obj[k] = json!(obj[k].as_u64().unwrap_or(0).saturating_add(delta));
    };
    let add_f64 = |obj: &mut Value, k: &str, delta: f64| {
        obj[k] = json!(obj[k].as_f64().unwrap_or(0.0) + delta);
    };

    add_u64(&mut day, "totalTokens", tt);
    add_u64(&mut day, "promptTokens", pt);
    add_u64(&mut day, "completionTokens", ct);
    add_u64(&mut day, "requestCount", 1);
    add_u64(&mut day, "cachedTokens", usage.cached_tokens);
    add_u64(&mut day, "cacheCreationTokens", usage.cache_creation_tokens);
    add_f64(&mut day, "costUSD", cost.cost_usd);
    add_f64(&mut day, "inputCost", cost.input_cost);
    add_f64(&mut day, "cacheReadCost", cost.cache_read_cost);
    add_f64(&mut day, "outputCost", cost.output_cost);
    add_f64(&mut day, "cacheWriteCost", cost.cache_write_cost);
    if cost.subscription_equivalent_usd > 0.0 {
        add_f64(&mut day, "subscriptionEquivalent", cost.subscription_equivalent_usd);
    }

    if !day["models"].is_object() {
        day["models"] = json!({});
    }
    let mkey = if model.is_empty() { "unknown" } else { model };
    let mut m_entry = day["models"]
        .get(mkey)
        .filter(|v| v.is_object())
        .cloned()
        .unwrap_or_else(|| {
            json!({
                "total": 0,
                "prompt": 0,
                "completion": 0,
                "cached": 0,
                "cacheCreation": 0,
                "count": 0,
                "costUSD": 0.0,
                "inputCost": 0.0,
                "cacheReadCost": 0.0,
                "outputCost": 0.0,
                "cacheWriteCost": 0.0
            })
        });
    add_u64(&mut m_entry, "total", tt);
    add_u64(&mut m_entry, "prompt", pt);
    add_u64(&mut m_entry, "completion", ct);
    add_u64(&mut m_entry, "cached", usage.cached_tokens);
    add_u64(&mut m_entry, "cacheCreation", usage.cache_creation_tokens);
    add_u64(&mut m_entry, "count", 1);
    add_f64(&mut m_entry, "costUSD", cost.cost_usd);
    add_f64(&mut m_entry, "inputCost", cost.input_cost);
    add_f64(&mut m_entry, "cacheReadCost", cost.cache_read_cost);
    add_f64(&mut m_entry, "outputCost", cost.output_cost);
    add_f64(&mut m_entry, "cacheWriteCost", cost.cache_write_cost);
    day["models"][mkey] = m_entry;

    if !day["hours"].is_object() {
        day["hours"] = json!({});
    }
    let mut h_entry = day["hours"]
        .get(&hour)
        .filter(|v| v.is_object())
        .cloned()
        .unwrap_or_else(|| {
            json!({
                "total": 0,
                "prompt": 0,
                "completion": 0,
                "cached": 0,
                "cacheCreation": 0,
                "count": 0,
                "costUSD": 0.0
            })
        });
    add_u64(&mut h_entry, "total", tt);
    add_u64(&mut h_entry, "prompt", pt);
    add_u64(&mut h_entry, "completion", ct);
    add_u64(&mut h_entry, "cached", usage.cached_tokens);
    add_u64(&mut h_entry, "cacheCreation", usage.cache_creation_tokens);
    add_u64(&mut h_entry, "count", 1);
    add_f64(&mut h_entry, "costUSD", cost.cost_usd);
    day["hours"][&hour] = h_entry;

    let prev_date = settings
        .pointer("/llm/dailyTokenDate")
        .and_then(Value::as_str)
        .unwrap_or("");
    let prev_used = if prev_date == today {
        settings
            .pointer("/llm/dailyTokensUsed")
            .and_then(Value::as_u64)
            .unwrap_or(0)
    } else {
        0
    };
    let next_used = prev_used.saturating_add(tt);

    // Build pruned usageHistory map (keep most recent 90 days)
    let cutoff = Utc::now().with_timezone(&tz_offset(tz)).date_naive() - Duration::days(90);
    let cutoff_key = format!("{:04}-{:02}-{:02}", cutoff.year(), cutoff.month(), cutoff.day());
    let mut history_patch = Map::new();
    if let Some(existing) = settings.pointer("/llm/usageHistory").and_then(Value::as_object) {
        for (k, v) in existing {
            if k.as_str() >= cutoff_key.as_str() {
                history_patch.insert(k.clone(), v.clone());
            }
        }
    }
    history_patch.insert(today.clone(), day);

    Some(json!({
        "llm": {
            "dailyTokenDate": today,
            "dailyTokensUsed": next_used,
            "usageHistory": Value::Object(history_patch)
        }
    }))
}

pub fn build_usage_record_patch(
    settings: &Value,
    usage: &TokenUsage,
    model: &str,
    provider: &str,
) -> Option<Value> {
    let api_url = settings.pointer("/llm/apiUrl").and_then(Value::as_str);
    build_usage_record_patch_with_paths(None, settings, usage, model, provider, api_url, None)
}

pub fn reset_daily_usage_patch(settings: &Value) -> Value {
    let tz = settings
        .pointer("/budget/timezone")
        .and_then(Value::as_str)
        .unwrap_or("UTC");
    let today = today_key_tz(tz);
    json!({
        "llm": {
            "dailyTokenDate": today,
            "dailyTokensUsed": 0,
            "usageHistory": {
                (today): {
                    "totalTokens": 0,
                    "promptTokens": 0,
                    "completionTokens": 0,
                    "requestCount": 0,
                    "models": {},
                    "hours": {},
                    "cachedTokens": 0,
                    "cacheCreationTokens": 0,
                    "costUSD": 0.0,
                    "inputCost": 0.0,
                    "cacheReadCost": 0.0,
                    "outputCost": 0.0,
                    "cacheWriteCost": 0.0,
                    "subscriptionEquivalent": 0.0
                }
            }
        }
    })
}

pub fn aggregate_usage(settings: &Value, start_key: &str, end_key: &str) -> Value {
    let hist = settings.pointer("/llm/usageHistory").and_then(Value::as_object);
    let mut total_tokens = 0u64;
    let mut prompt_tokens = 0u64;
    let mut completion_tokens = 0u64;
    let mut cached_tokens = 0u64;
    let mut cache_creation_tokens = 0u64;
    let mut request_count = 0u64;
    let mut cost_usd = 0.0f64;
    let mut input_cost = 0.0f64;
    let mut cache_read_cost = 0.0f64;
    let mut output_cost = 0.0f64;
    let mut cache_write_cost = 0.0f64;
    let mut sub_equiv = 0.0f64;
    let mut models: BTreeMap<String, (u64, u64, f64)> = BTreeMap::new();
    let mut days: Vec<Value> = Vec::new();
    let mut hours_map: BTreeMap<u32, (u64, f64)> = BTreeMap::new();

    if let Some(map) = hist {
        let mut keys: Vec<&String> = map
            .keys()
            .filter(|k| k.as_str() >= start_key && k.as_str() <= end_key)
            .collect();
        keys.sort();
        for k in keys {
            let d = &map[k];
            let dt = d["totalTokens"].as_u64().unwrap_or(0);
            let dp = d["promptTokens"].as_u64().unwrap_or(0);
            let dc = d["completionTokens"].as_u64().unwrap_or(0);
            let dr = d["requestCount"].as_u64().unwrap_or(0);
            let dcost = d["costUSD"].as_f64().unwrap_or(0.0);
            total_tokens += dt;
            prompt_tokens += dp;
            completion_tokens += dc;
            cached_tokens += d["cachedTokens"].as_u64().unwrap_or(0);
            cache_creation_tokens += d["cacheCreationTokens"].as_u64().unwrap_or(0);
            request_count += dr;
            cost_usd += dcost;
            input_cost += d["inputCost"].as_f64().unwrap_or(0.0);
            cache_read_cost += d["cacheReadCost"].as_f64().unwrap_or(0.0);
            output_cost += d["outputCost"].as_f64().unwrap_or(0.0);
            cache_write_cost += d["cacheWriteCost"].as_f64().unwrap_or(0.0);
            sub_equiv += d["subscriptionEquivalent"].as_f64().unwrap_or(0.0);
            days.push(json!({"date": k, "total": dt, "costUSD": dcost}));
            if let Some(ms) = d.get("models").and_then(Value::as_object) {
                for (mk, mv) in ms {
                    let e = models.entry(mk.clone()).or_insert((0, 0, 0.0));
                    e.0 += mv["total"].as_u64().unwrap_or(0);
                    e.1 += mv["count"].as_u64().unwrap_or(0);
                    e.2 += mv["costUSD"].as_f64().unwrap_or(0.0);
                }
            }
            if start_key == end_key
                && let Some(hs) = d.get("hours").and_then(Value::as_object)
            {
                for (hk, hv) in hs {
                    if let Ok(h) = hk.parse::<u32>() {
                        let e = hours_map.entry(h).or_insert((0, 0.0));
                        e.0 += hv["total"].as_u64().unwrap_or(0);
                        e.1 += hv["costUSD"].as_f64().unwrap_or(0.0);
                    }
                }
            }
        }
    }

    let models_json: serde_json::Map<String, Value> = models
        .into_iter()
        .map(|(k, (tot, cnt, c))| (k, json!({"total": tot, "count": cnt, "costUSD": c})))
        .collect();
    let hours: Vec<Value> = (0..24u32)
        .map(|h| {
            let (t, c) = hours_map.get(&h).copied().unwrap_or((0, 0.0));
            json!({"hour": h, "total": t, "costUSD": c})
        })
        .collect();
    let is_hourly = start_key == end_key;
    json!({
        "ok": true,
        "startKey": start_key,
        "endKey": end_key,
        "isHourly": is_hourly,
        "totalTokens": total_tokens,
        "promptTokens": prompt_tokens,
        "completionTokens": completion_tokens,
        "cachedTokens": cached_tokens,
        "cacheCreationTokens": cache_creation_tokens,
        "requestCount": request_count,
        "costUSD": cost_usd,
        "inputCost": input_cost,
        "cacheReadCost": cache_read_cost,
        "outputCost": output_cost,
        "cacheWriteCost": cache_write_cost,
        "subscriptionEquivalent": sub_equiv,
        "models": Value::Object(models_json),
        "days": days,
        "hours": hours,
    })
}

pub fn usage_get_range(settings: &Value, period: &str) -> Value {
    let budget = &settings["budget"];
    let (s, e) = budget_period_keys(period, budget);
    aggregate_usage(settings, &s, &e)
}

pub fn check_budget_exceeded(settings: &Value) -> Value {
    let budget = &settings["budget"];
    if !budget.is_object() {
        return json!({"exceeded": false});
    }
    let tz = budget.get("timezone").and_then(Value::as_str).unwrap_or("UTC");
    let today = today_key_tz(tz);
    let token_limit = budget
        .get("dailyTokenLimit")
        .or_else(|| settings.pointer("/llm/dailyMaxTokens"))
        .and_then(Value::as_u64)
        .unwrap_or(0);
    let tokens_used = if settings.pointer("/llm/dailyTokenDate").and_then(Value::as_str) == Some(today.as_str()) {
        settings.pointer("/llm/dailyTokensUsed").and_then(Value::as_u64).unwrap_or(0)
    } else {
        0
    };
    if token_limit > 0 && tokens_used >= token_limit {
        return json!({
            "exceeded": true,
            "kind": "tokens",
            "period": "daily",
            "cost": tokens_used,
            "limit": token_limit,
            "level": "danger",
            "action": "stop"
        });
    }
    let warn_ratio = budget
        .get("warningThreshold")
        .and_then(Value::as_f64)
        .filter(|&w| w > 0.0 && w <= 1.0)
        .unwrap_or(0.8);
    let action = budget
        .get("overLimitAction")
        .and_then(Value::as_str)
        .unwrap_or("warn");

    let mut warning: Option<Value> = None;
    for (name, field) in [
        ("daily", "dailyLimitUSD"),
        ("weekly", "weeklyLimitUSD"),
        ("monthly", "monthlyLimitUSD"),
    ] {
        let limit = budget.get(field).and_then(Value::as_f64).unwrap_or(0.0);
        if limit <= 0.0 {
            continue;
        }
        let (s, e) = budget_period_keys(name, budget);
        let agg = aggregate_usage(settings, &s, &e);
        let cost = agg["costUSD"].as_f64().unwrap_or(0.0);
        if cost >= limit {
            return json!({
                "exceeded": true,
                "period": name,
                "cost": cost,
                "limit": limit,
                "level": "danger",
                "action": action
            });
        }
        if warning.is_none() && cost >= limit * warn_ratio {
            warning = Some(json!({
                "exceeded": false,
                "period": name,
                "cost": cost,
                "limit": limit,
                "level": "warn",
                "action": action
            }));
        }
    }
    warning.unwrap_or_else(|| json!({"exceeded": false}))
}

fn period_block(agg: &Value, limit: f64, warn_ratio: f64, start_key: &str, end_key: &str) -> Value {
    let cost = agg["costUSD"].as_f64().unwrap_or(0.0);
    let pct = if limit > 0.0 {
        ((cost / limit) * 100.0).min(999.0)
    } else {
        0.0
    };
    let level = if limit <= 0.0 {
        "none"
    } else if cost >= limit {
        "danger"
    } else if cost >= limit * warn_ratio {
        "warn"
    } else {
        "ok"
    };
    json!({
        "costUSD": cost,
        "limitUSD": limit,
        "pct": pct,
        "level": level,
        "inputCost": agg["inputCost"],
        "cacheReadCost": agg["cacheReadCost"],
        "outputCost": agg["outputCost"],
        "cacheWriteCost": agg["cacheWriteCost"],
        "subscriptionEquivalent": agg["subscriptionEquivalent"],
        "startKey": start_key,
        "endKey": end_key,
    })
}

pub fn budget_get_status(settings: &Value) -> Value {
    let budget = &settings["budget"];
    let tz = budget.get("timezone").and_then(Value::as_str).unwrap_or("UTC");
    let today = today_key_tz(tz);
    let warn_ratio = budget
        .get("warningThreshold")
        .and_then(Value::as_f64)
        .filter(|&w| w > 0.0 && w <= 1.0)
        .unwrap_or(0.8);
    let (ds, de) = budget_period_keys("daily", budget);
    let (ws, we) = budget_period_keys("weekly", budget);
    let (ms, me) = budget_period_keys("monthly", budget);
    let d_agg = aggregate_usage(settings, &ds, &de);
    let w_agg = aggregate_usage(settings, &ws, &we);
    let m_agg = aggregate_usage(settings, &ms, &me);
    let tokens_used = if settings.pointer("/llm/dailyTokenDate").and_then(Value::as_str) == Some(today.as_str()) {
        settings.pointer("/llm/dailyTokensUsed").and_then(Value::as_u64).unwrap_or(0)
    } else {
        d_agg["totalTokens"].as_u64().unwrap_or(0)
    };
    let token_limit = budget
        .get("dailyTokenLimit")
        .or_else(|| settings.pointer("/llm/dailyMaxTokens"))
        .and_then(Value::as_u64)
        .unwrap_or(0);
    let d_lim = budget.get("dailyLimitUSD").and_then(Value::as_f64).unwrap_or(0.0);
    let w_lim = budget.get("weeklyLimitUSD").and_then(Value::as_f64).unwrap_or(0.0);
    let m_lim = budget.get("monthlyLimitUSD").and_then(Value::as_f64).unwrap_or(0.0);
    let (in_peak, in_mul, out_mul, cr_mul, cw_mul) = peak_multipliers(settings);

    let mut daily = period_block(&d_agg, d_lim, warn_ratio, &ds, &de);
    daily["tokensUsed"] = json!(tokens_used);
    daily["tokenLimit"] = json!(token_limit);
    daily["imagesUsed"] = json!(0);
    daily["imageLimit"] = json!(
        settings
            .pointer("/imageGen/dailyMaxImages")
            .or_else(|| budget.get("dailyImageLimit"))
            .and_then(Value::as_u64)
            .unwrap_or(0)
    );

    json!({
        "ok": true,
        "daily": daily,
        "weekly": period_block(&w_agg, w_lim, warn_ratio, &ws, &we),
        "monthly": period_block(&m_agg, m_lim, warn_ratio, &ms, &me),
        "warningThreshold": warn_ratio,
        "peakHours": {
            "active": in_peak,
            "enabled": budget.pointer("/peakHours/enabled").and_then(Value::as_bool).unwrap_or(false),
            "inputMul": in_mul,
            "outputMul": out_mul,
            "cacheReadMul": cr_mul,
            "cacheWriteMul": cw_mul,
        },
        "check": check_budget_exceeded(settings),
    })
}

pub fn budget_summary_text(settings: &Value) -> String {
    let st = budget_get_status(settings);
    let d_cost = st.pointer("/daily/costUSD").and_then(Value::as_f64).unwrap_or(0.0);
    let d_lim = st.pointer("/daily/limitUSD").and_then(Value::as_f64).unwrap_or(0.0);
    let t_used = st.pointer("/daily/tokensUsed").and_then(Value::as_u64).unwrap_or(0);
    let t_lim = st.pointer("/daily/tokenLimit").and_then(Value::as_u64).unwrap_or(0);
    let mut parts = Vec::new();
    if d_lim > 0.0 {
        parts.push(format!("${d_cost:.2} / ${d_lim:.2}"));
    } else if d_cost > 0.0 {
        parts.push(format!("${d_cost:.4}"));
    }
    if t_lim > 0 {
        parts.push(format!("{t_used} / {t_lim} tok"));
    }
    parts.join(" · ")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn budget_checks_daily_token_and_usd_limits() {
        let today = today_key_tz("UTC");
        let settings = json!({
            "llm": {
                "dailyTokenDate": today,
                "dailyTokensUsed": 50000,
                "usageHistory": {
                    (today): { "totalTokens": 50000, "costUSD": 4.5 }
                }
            },
            "budget": {
                "timezone": "UTC",
                "dailyTokenLimit": 100000,
                "dailyLimitUSD": 5.0,
                "warningThreshold": 0.8,
                "overLimitAction": "stop"
            }
        });
        let c = check_budget_exceeded(&settings);
        assert_eq!(c["exceeded"], false);
        assert_eq!(c["level"], "warn");

        let mut over = settings.clone();
        over["llm"]["dailyTokensUsed"] = json!(100001);
        let c2 = check_budget_exceeded(&over);
        assert_eq!(c2["exceeded"], true);
        assert_eq!(c2["action"], "stop");
    }

    #[test]
    fn slash_model_id_and_has_cache_write_pricing_parity() {
        let settings = json!({
            "budget": {
                "timezone": "Asia/Kolkata",
                "models": {
                    "openai/gpt-4o": {
                        "inputPerM": 2.5,
                        "outputPerM": 10.0,
                        "cacheReadPerM": 1.25,
                        "hasCacheWrite": false
                    }
                }
            }
        });
        let usage = TokenUsage {
            prompt_tokens: 1_000_000,
            completion_tokens: 500_000,
            total_tokens: 1_500_000,
            cached_tokens: 400_000,
            cache_creation_tokens: 100_000,
        };
        let cost = compute_usage_cost(&usage, "openai/gpt-4o", "openai-compat", &settings);
        // uncached = 600k (since hasCacheWrite=false, cache_creation isn't billed at 1.25x!)
        // input = 0.6 * 2.5 = 1.50; cacheRead = 0.4 * 1.25 = 0.50; output = 0.5 * 10.0 = 5.00; cacheWrite = 0
        assert!((cost.cache_write_cost - 0.0).abs() < 1e-9);
        assert!((cost.cost_usd - 7.0).abs() < 1e-6);
    }
}
