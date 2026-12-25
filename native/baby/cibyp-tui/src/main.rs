// SPDX-License-Identifier: GPL-3.0-or-later
//! Pure-Rust lightweight TUI (`cibyp-tui-rs`) connecting to EITHER the Rust baby
//! backend OR the full Node backend via /api/rpc + /api/events + backend.json.
use cibyp_protocol::client::BackendClient;
use cibyp_protocol::discovery::read_backend;
use serde_json::{Value, json};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use tokio::io::{AsyncBufReadExt, BufReader};

struct Cli {
    user_data: PathBuf,
    mode: String,
    url: String,
    token: String,
}

fn parse_cli() -> Cli {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let mut user_data = std::env::var("CIBYP_USER_DATA")
        .ok()
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(default_user_data);
    let mut mode = "chat".to_owned();
    let mut url = String::new();
    let mut token = String::new();
    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--user-data" if i + 1 < args.len() => {
                i += 1;
                user_data = PathBuf::from(&args[i]);
            }
            "--mode" if i + 1 < args.len() => {
                i += 1;
                mode = args[i].clone();
            }
            "--url" if i + 1 < args.len() => {
                i += 1;
                url = args[i].clone();
            }
            "--token" if i + 1 < args.len() => {
                i += 1;
                token = args[i].clone();
            }
            arg if arg.starts_with("--mode=") => mode = arg["--mode=".len()..].to_owned(),
            _ => {}
        }
        i += 1;
    }
    Cli {
        user_data,
        mode,
        url,
        token,
    }
}

fn default_user_data() -> PathBuf {
    #[cfg(windows)]
    {
        if let Ok(app) = std::env::var("APPDATA") {
            let p = PathBuf::from(app).join("could-i-be-your-partner");
            if p.exists() {
                return p;
            }
        }
        PathBuf::from(std::env::var("LOCALAPPDATA").unwrap_or_else(|_| ".".into())).join("CIBYP")
    }
    #[cfg(not(windows))]
    {
        PathBuf::from(std::env::var("HOME").unwrap_or_else(|_| ".".into()))
            .join(".config")
            .join("could-i-be-your-partner")
    }
}

async fn connect_client(cli: &Cli) -> Result<(BackendClient, Value), String> {
    let client = if !cli.url.is_empty() {
        BackendClient::new(&cli.url, &cli.token)?
    } else if let Some((c, _)) = BackendClient::from_discovery(&cli.user_data) {
        c
    } else {
        return Err(format!(
            "No running CIBYP backend discovered for {}. Start the backend first.",
            cli.user_data.display()
        ));
    };
    let snap = client.snapshot(false).await?;
    Ok((client, snap))
}

async fn wait_for_reconnected_backend(user_data: &Path, prev_url: &str, prev_tok: &str) -> Option<(BackendClient, Value)> {
    let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(18);
    while tokio::time::Instant::now() < deadline {
        if let Some(disc) = read_backend(user_data)
            && (disc.url != prev_url || disc.token != prev_tok)
            && let Ok(c) = BackendClient::new(&disc.url, &disc.token)
            && let Ok(snap) = c.snapshot(false).await
        {
            return Some((c, snap));
        }
        tokio::time::sleep(std::time::Duration::from_millis(250)).await;
    }
    None
}

fn is_supported(features: &Value, key: &str) -> bool {
    features
        .get(key)
        .and_then(Value::as_bool)
        .unwrap_or(true)
}

#[tokio::main]
async fn main() {
    let cli = parse_cli();
    let (mut client, mut snap) = match connect_client(&cli).await {
        Ok(pair) => pair,
        Err(e) => {
            eprintln!("[cibyp-tui-rs] {e}");
            std::process::exit(1);
        }
    };

    let mut engine = snap
        .get("backendEngine")
        .and_then(Value::as_str)
        .unwrap_or("node")
        .to_owned();
    let mut features = snap.get("features").cloned().unwrap_or_else(|| json!({}));

    let session = client
        .rpc("createSession", vec![json!({"mode": cli.mode})])
        .await
        .unwrap_or_else(|_| json!({"key": "rs:default"}));
    let mut active_key = session
        .get("key")
        .and_then(Value::as_str)
        .unwrap_or("rs:default")
        .to_owned();
    let mut mode = cli.mode.clone();

    println!("\x1b[1;36mCIBYP Pure-Rust TUI\x1b[0m  [engine: {}]  [mode: {}]", engine.to_uppercase(), mode);
    println!("Commands: /mode <chat|code|babe>  /backend <node|rust> [--force]  /history  /devices  /approve  /deny  /stop  /quit");
    print_prompt(&engine, &mode);

    let seq = snap.get("sequence").and_then(Value::as_u64).unwrap_or(0);
    let mut events = match client.subscribe_events(seq).await {
        Ok(rx) => rx,
        Err(e) => {
            eprintln!("[cibyp-tui-rs] event stream error: {e}");
            std::process::exit(1);
        }
    };

    let mut stdin_lines = BufReader::new(tokio::io::stdin()).lines();

    loop {
        tokio::select! {
            ev = events.recv() => {
                let Some(frame) = ev else {
                    if let Some((new_c, new_s)) = wait_for_reconnected_backend(&cli.user_data, &client.url, &client.token).await {
                        client = new_c;
                        snap = new_s;
                        engine = snap.get("backendEngine").and_then(Value::as_str).unwrap_or("node").to_owned();
                        features = snap.get("features").cloned().unwrap_or_else(|| json!({}));
                        let new_seq = snap.get("sequence").and_then(Value::as_u64).unwrap_or(0);
                        if let Ok(rx) = client.subscribe_events(new_seq).await {
                            events = rx;
                        }
                        if let Ok(sess) = client.rpc("createSession", vec![json!({"mode": mode})]).await
                            && let Some(k) = sess.get("key").and_then(Value::as_str)
                        {
                            active_key = k.to_owned();
                        }
                        println!("\n\x1b[32m[reconnected -> {} backend]\x1b[0m", engine.to_uppercase());
                        print_prompt(&engine, &mode);
                        continue;
                    }
                    println!("\n[disconnected]");
                    break;
                };
                if frame.get("channel").and_then(Value::as_str) == Some("backend:switching") {
                    let to = frame.pointer("/payload/to").and_then(Value::as_str).unwrap_or("?");
                    println!("\n\x1b[33m[switching backend -> {}...]\x1b[0m", to.to_uppercase());
                    continue;
                }
                if frame.get("channel").and_then(Value::as_str) == Some("agent:session-event") {
                    let p = frame.get("payload").unwrap_or(&Value::Null);
                    if p.get("key").and_then(Value::as_str) != Some(active_key.as_str()) {
                        continue;
                    }
                    match p.get("type").and_then(Value::as_str).unwrap_or("") {
                        "stream" => {
                            if let Some(chunk) = p.get("chunk").and_then(Value::as_str) {
                                print!("{chunk}");
                                let _ = io::stdout().flush();
                            }
                        }
                        "tool-call" => {
                            let name = p.get("name").and_then(Value::as_str).unwrap_or("tool");
                            let st = p.get("status").and_then(Value::as_str).unwrap_or("");
                            println!("\n\x1b[2m[tool {name}: {st}]\x1b[0m");
                        }
                        "interaction" => {
                            let name = p.pointer("/interaction/toolName").and_then(Value::as_str).unwrap_or("tool");
                            println!("\n\x1b[33m[approval required for {name}] Type /approve or /deny\x1b[0m");
                            print_prompt(&engine, &mode);
                        }
                        "error" => {
                            let err = p.get("error").and_then(Value::as_str).unwrap_or("Error");
                            println!("\n\x1b[31m[error] {err}\x1b[0m");
                        }
                        "stream-end" => {
                            println!();
                            print_prompt(&engine, &mode);
                        }
                        _ => {}
                    }
                }
            }
            line = stdin_lines.next_line() => {
                let Ok(Some(raw)) = line else {
                    break;
                };
                let input = raw.trim();
                if input.is_empty() {
                    print_prompt(&engine, &mode);
                    continue;
                }
                if input == "/quit" || input == "/exit" {
                    break;
                }
                if input == "/help" {
                    println!("Commands: /mode <chat|code|babe>, /backend [node|rust] [--force], /history, /devices, /approve, /deny, /stop, /quit");
                    print_prompt(&engine, &mode);
                    continue;
                }
                if input == "/approve" || input == "/deny" {
                    let allow = input == "/approve";
                    let _ = client.rpc("respond", vec![json!(active_key), json!({"approved": allow})]).await;
                    continue;
                }
                if input == "/stop" {
                    let _ = client.rpc("stop", vec![json!(active_key)]).await;
                    print_prompt(&engine, &mode);
                    continue;
                }
                if input == "/wallet" || input == "/quant" || input == "/vmdesk" || input == "/super" {
                    let feat = match input {
                        "/wallet" => "wallet",
                        "/quant" => "quant",
                        "/vmdesk" => "vm",
                        _ => "superAgent",
                    };
                    if !is_supported(&features, feat) {
                        println!("\x1b[33mFeature '{feat}' requires the full Node backend. Run: /backend node\x1b[0m");
                    } else {
                        println!("Feature '{feat}' is available in the full Node TUI (run `cibyp-tui --full`).");
                    }
                    print_prompt(&engine, &mode);
                    continue;
                }
                if let Some(rest) = input.strip_prefix("/mode") {
                    let next = rest.trim();
                    if matches!(next, "chat" | "code" | "babe") {
                        mode = next.to_owned();
                        if let Ok(sess) = client.rpc("createSession", vec![json!({"mode": mode})]).await
                            && let Some(k) = sess.get("key").and_then(Value::as_str)
                        {
                            active_key = k.to_owned();
                        }
                        println!("Switched mode -> {mode}");
                    } else {
                        println!("Usage: /mode chat | code | babe");
                    }
                    print_prompt(&engine, &mode);
                    continue;
                }
                if let Some(rest) = input.strip_prefix("/backend") {
                    let parts: Vec<&str> = rest.split_whitespace().collect();
                    let force = parts.iter().any(|&p| p == "--force" || p == "-f");
                    let target = parts.iter().copied().find(|p| !p.starts_with('-'));
                    match target {
                        None => println!("Active backend engine: {} (run `/backend node` or `/backend rust`)", engine.to_uppercase()),
                        Some(eng) => {
                            match client.switch_engine(eng, force).await {
                                Ok(v) => println!("Switch response: {v}"),
                                Err(e) => println!("\x1b[31mSwitch failed: {e}\x1b[0m"),
                            }
                        }
                    }
                    print_prompt(&engine, &mode);
                    continue;
                }
                if input == "/history" {
                    match client.rpc("listHistory", vec![json!(mode)]).await {
                        Ok(val) => {
                            for row in val.as_array().into_iter().flatten().take(15) {
                                println!(
                                    "  {}  {}",
                                    row.get("id").and_then(Value::as_str).unwrap_or(""),
                                    row.get("title").and_then(Value::as_str).unwrap_or("")
                                );
                            }
                        }
                        Err(e) => println!("History error: {e}"),
                    }
                    print_prompt(&engine, &mode);
                    continue;
                }
                if input == "/devices" {
                    match client.rpc("ipc:invoke", vec![json!("remote:invoke"), json!("device.list"), json!({})]).await {
                        Ok(v) => println!("{v}"),
                        Err(e) => println!("Devices error: {e}"),
                    }
                    print_prompt(&engine, &mode);
                    continue;
                }

                if let Err(e) = client.rpc("sendMessage", vec![json!(active_key), json!(input)]).await {
                    println!("\x1b[31mSend failed: {e}\x1b[0m");
                    print_prompt(&engine, &mode);
                }
            }
        }
    }
}

fn print_prompt(engine: &str, mode: &str) {
    print!("\x1b[36m[{}:{mode}]>\x1b[0m ", engine.to_uppercase());
    let _ = io::stdout().flush();
}
