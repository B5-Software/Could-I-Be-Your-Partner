// SPDX-License-Identifier: GPL-3.0-or-later
//! Token Usage Accounting & Budget Control aligned 1:1 with `src/main/services/budget.js`.
use crate::llm::TokenUsage;
use chrono::{Datelike, Duration, FixedOffset, Timelike, Utc};
use serde_json::{Value, json};
use std::collections::BTreeMap;

/// Maps IANA timezone strings commonly used in CIBYP settings to fixed offsets.
fn tz_offset(tz: &str) -> FixedOffset {
    match tz.trim() {
        "Asia/Shanghai" | "Asia/Hong_Kong" | "Asia/Taipei" | "Asia/Singapore" | "PRC" => {
            FixedOffset::east_opt(8 * 3600).unwrap()
        }
        "Asia/Tokyo" | "Asia/Seoul" => FixedOffset::east_opt(9 * 3600).unwrap(),
        "Europe/Berlin" | "Europe/Paris" | "CET" => FixedOffset::east_opt(3600).unwrap(),
        "America/New_York" => FixedOffset::west_opt(5 * 3600).unwrap(),
        "America/Los_Angeles" => FixedOffset::west_opt(8 * 3600).unwrap(),
        _ => FixedOffset::east_opt(0).unwrap(),
    }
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
            (format!("{:04}-{:02}-{:02}", start.year(), start.month(), start.day()), today)
        }
        "monthly" => {
            let mode = budget.get("monthMode").and_then(Value::as_str).unwrap_or("natural");
            if mode == "rolling" {
                let start = now.date_naive() - Duration::days(29);
                (format!("{:04}-{:02}-{:02}", start.year(), start.month(), start.day()), today)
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
}

pub fn compute_usage_cost(usage: &TokenUsage, model: &str, provider: &str, settings: &Value) -> UsageCost {
    if provider == "opencode-go" {
        return UsageCost::default();
    }
    let Some(price) = settings.pointer(&format!("/budget/models/{model}")) else {
        return UsageCost::default();
    };
    let in_per_m = price.get("inputPerM").and_then(Value::as_f64).unwrap_or(0.0).max(0.0);
    let out_per_m = price.get("outputPerM").and_then(Value::as_f64).unwrap_or(0.0).max(0.0);
    let cr_per_m = price
        .get("cacheReadPerM")
        .and_then(Value::as_f64)
        .unwrap_or(in_per_m * 0.1)
        .max(0.0);
    let cw_per_m = price
        .get("cacheWritePerM")
        .and_then(Value::as_f64)
        .unwrap_or(in_per_m * 1.25)
        .max(0.0);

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

    let cached = usage.cached_tokens.min(usage.prompt_tokens);
    let cache_creation = usage.cache_creation_tokens.min(usage.prompt_tokens.saturating_sub(cached));
    let uncached = usage.prompt_tokens.saturating_sub(cached).saturating_sub(cache_creation);

    let input_cost = (uncached as f64 / 1_000_000.0) * in_per_m * mul("inputMul");
    let cache_read_cost = (cached as f64 / 1_000_000.0) * cr_per_m * mul("cacheReadMul");
    let cache_write_cost = (cache_creation as f64 / 1_000_000.0) * cw_per_m * mul("cacheWriteMul");
    let output_cost = (usage.completion_tokens as f64 / 1_000_000.0) * out_per_m * mul("outputMul");
    UsageCost {
        cost_usd: input_cost + cache_read_cost + cache_write_cost + output_cost,
        input_cost,
        cache_read_cost,
        output_cost,
        cache_write_cost,
    }
}

/// Records real usage into `settings.llm.usageHistory[today]` and `dailyTokensUsed`,
/// returning a settings patch suitable for `AgentRuntime::save_settings`.
pub fn build_usage_record_patch(
    settings: &Value,
    usage: &TokenUsage,
    model: &str,
    provider: &str,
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
    let cost = compute_usage_cost(usage, model, provider, settings);

    let mut day = settings
        .pointer(&format!("/llm/usageHistory/{today}"))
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
                "cacheWriteCost": 0.0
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

    if !day["models"].is_object() {
        day["models"] = json!({});
    }
    let mkey = if model.is_empty() { "unknown" } else { model };
    let mut m_entry = day["models"]
        .get(mkey)
        .filter(|v| v.is_object())
        .cloned()
        .unwrap_or_else(|| json!({"total": 0, "prompt": 0, "completion": 0, "count": 0, "costUSD": 0.0}));
    add_u64(&mut m_entry, "total", tt);
    add_u64(&mut m_entry, "prompt", pt);
    add_u64(&mut m_entry, "completion", ct);
    add_u64(&mut m_entry, "count", 1);
    add_f64(&mut m_entry, "costUSD", cost.cost_usd);
    day["models"][mkey] = m_entry;

    if !day["hours"].is_object() {
        day["hours"] = json!({});
    }
    let mut h_entry = day["hours"]
        .get(&hour)
        .filter(|v| v.is_object())
        .cloned()
        .unwrap_or_else(|| json!({"total": 0, "prompt": 0, "completion": 0, "count": 0, "costUSD": 0.0}));
    add_u64(&mut h_entry, "total", tt);
    add_u64(&mut h_entry, "prompt", pt);
    add_u64(&mut h_entry, "completion", ct);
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

    Some(json!({
        "llm": {
            "dailyTokenDate": today,
            "dailyTokensUsed": next_used,
            "usageHistory": { (today): day }
        }
    }))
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

pub fn budget_get_status(settings: &Value) -> Value {
    let budget = &settings["budget"];
    let tz = budget.get("timezone").and_then(Value::as_str).unwrap_or("UTC");
    let today = today_key_tz(tz);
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
    json!({
        "ok": true,
        "daily": {
            "costUSD": d_agg["costUSD"],
            "limitUSD": budget.get("dailyLimitUSD").and_then(Value::as_f64).unwrap_or(0.0),
            "tokensUsed": tokens_used,
            "tokenLimit": token_limit,
            "imagesUsed": 0,
            "imageLimit": budget.get("dailyImageLimit").and_then(Value::as_u64).unwrap_or(0),
        },
        "weekly": {
            "costUSD": w_agg["costUSD"],
            "limitUSD": budget.get("weeklyLimitUSD").and_then(Value::as_f64).unwrap_or(0.0),
        },
        "monthly": {
            "costUSD": m_agg["costUSD"],
            "limitUSD": budget.get("monthlyLimitUSD").and_then(Value::as_f64).unwrap_or(0.0),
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
}
