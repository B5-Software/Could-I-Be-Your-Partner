// SPDX-License-Identifier: GPL-3.0-or-later
//! Kernel-owned exclusive loopback instance lock, 100% isomorphic with
//! src/main/core/instance-lock.js so Node and Rust backends share one mutex.
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::oneshot;

const PKG_NAME: &str = "could-i-be-your-partner";
const PRODUCT_NAME: &str = "could i be your partner";

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct LockOwner {
    pub identity: String,
    pub mode: String,
    pub pid: u32,
}

pub struct InstanceLock {
    pub owner: LockOwner,
    pub port: u16,
    shutdown_tx: Option<oneshot::Sender<()>>,
}

impl InstanceLock {
    pub fn release(&mut self) {
        if let Some(tx) = self.shutdown_tx.take() {
            let _ = tx.send(());
        }
    }
}

impl Drop for InstanceLock {
    fn drop(&mut self) {
        self.release();
    }
}

/// Computes the exact same SHA-256 hex identity as src/main/core/instance-lock.js.
pub fn instance_identity(user_data: &Path) -> String {
    let resolved = if let Ok(canon) = std::fs::canonicalize(user_data) {
        strip_win_verbatim(&canon)
    } else if user_data.is_absolute() {
        user_data.to_path_buf()
    } else {
        std::env::current_dir()
            .unwrap_or_else(|_| PathBuf::from("."))
            .join(user_data)
    };
    let mut normalized = resolved;
    if let Some(base) = normalized.file_name().and_then(|s| s.to_str()) {
        let lower = base.to_ascii_lowercase();
        if (lower == PKG_NAME || lower == PRODUCT_NAME)
            && let Some(parent) = normalized.parent()
        {
            normalized = parent.join(PKG_NAME);
        }
    }
    let raw = normalized.to_string_lossy();
    #[cfg(windows)]
    let s = raw.to_ascii_lowercase();
    #[cfg(not(windows))]
    let s = raw.into_owned();
    let mut hasher = Sha256::new();
    hasher.update(s.as_bytes());
    hex::encode(hasher.finalize())
}

fn strip_win_verbatim(p: &Path) -> PathBuf {
    let s = p.to_string_lossy();
    if let Some(stripped) = s.strip_prefix(r"\\?\UNC\") {
        PathBuf::from(format!(r"\\{stripped}"))
    } else if let Some(stripped) = s.strip_prefix(r"\\?\") {
        PathBuf::from(stripped)
    } else {
        p.to_path_buf()
    }
}

pub fn lock_port_for_identity(identity: &str) -> u16 {
    let prefix = u32::from_str_radix(&identity[..8.min(identity.len())], 16).unwrap_or(0);
    (20000 + (prefix % 10000)) as u16
}

async fn read_existing_owner(port: u16, expected_identity: &str) -> Option<LockOwner> {
    let mut stream = tokio::time::timeout(
        std::time::Duration::from_millis(1000),
        TcpStream::connect(("127.0.0.1", port)),
    )
    .await
    .ok()?
    .ok()?;
    let mut buf = Vec::with_capacity(256);
    let mut chunk = [0u8; 256];
    let _ = tokio::time::timeout(std::time::Duration::from_millis(1000), async {
        loop {
            match stream.read(&mut chunk).await {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    buf.extend_from_slice(&chunk[..n]);
                    if buf.contains(&b'\n') || buf.len() > 1024 {
                        break;
                    }
                }
            }
        }
    })
    .await;
    let line = std::str::from_utf8(&buf).ok()?.trim();
    let owner: LockOwner = serde_json::from_str(line).ok()?;
    if owner.identity == expected_identity {
        Some(owner)
    } else {
        None
    }
}

pub enum LockAcquireResult {
    Acquired(InstanceLock),
    AlreadyOwned(LockOwner),
}

pub async fn acquire_instance_lock(
    user_data: &Path,
    mode: &str,
) -> Result<LockAcquireResult, String> {
    let identity = instance_identity(user_data);
    let port = lock_port_for_identity(&identity);
    let owner = LockOwner {
        identity: identity.clone(),
        mode: mode.to_owned(),
        pid: std::process::id(),
    };
    match TcpListener::bind(("127.0.0.1", port)).await {
        Ok(listener) => {
            let (tx, mut rx) = oneshot::channel::<()>();
            let line = format!(
                "{}\n",
                serde_json::to_string(&owner).map_err(|e| e.to_string())?
            );
            tokio::spawn(async move {
                loop {
                    tokio::select! {
                        _ = &mut rx => break,
                        res = listener.accept() => {
                            if let Ok((mut stream, _)) = res {
                                let payload = line.clone();
                                tokio::spawn(async move {
                                    let _ = stream.write_all(payload.as_bytes()).await;
                                    let _ = stream.shutdown().await;
                                });
                            } else {
                                break;
                            }
                        }
                    }
                }
            });
            Ok(LockAcquireResult::Acquired(InstanceLock {
                owner,
                port,
                shutdown_tx: Some(tx),
            }))
        }
        Err(err) if err.kind() == std::io::ErrorKind::AddrInUse => {
            if let Some(existing) = read_existing_owner(port, &identity).await {
                Ok(LockAcquireResult::AlreadyOwned(existing))
            } else {
                Err(format!(
                    "Instance lock endpoint is occupied by another process (port {port})"
                ))
            }
        }
        Err(err) => Err(err.to_string()),
    }
}
