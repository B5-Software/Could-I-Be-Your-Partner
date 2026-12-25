// SPDX-License-Identifier: GPL-3.0-or-later
//! Minimal pure-Rust RFC 6455 WebSocket handshake & framing (zero external WS crates).
use base64::{Engine as _, engine::general_purpose::STANDARD as B64};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};

const WS_GUID: &str = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const MAX_FRAME_LEN: usize = 16 * 1024 * 1024;

/// Standard FIPS 180-4 SHA-1 used exclusively for RFC 6455 Sec-WebSocket-Accept.
pub fn sha1_digest(data: &[u8]) -> [u8; 20] {
    let mut h0: u32 = 0x67452301;
    let mut h1: u32 = 0xEFCDAB89;
    let mut h2: u32 = 0x98BADCFE;
    let mut h3: u32 = 0x10325476;
    let mut h4: u32 = 0xC3D2E1F0;

    let bit_len = (data.len() as u64) * 8;
    let mut msg = data.to_vec();
    msg.push(0x80);
    while (msg.len() % 64) != 56 {
        msg.push(0);
    }
    msg.extend_from_slice(&bit_len.to_be_bytes());

    for chunk in msg.as_chunks::<64>().0 {
        let mut w = [0u32; 80];
        for i in 0..16 {
            w[i] = u32::from_be_bytes([
                chunk[4 * i],
                chunk[4 * i + 1],
                chunk[4 * i + 2],
                chunk[4 * i + 3],
            ]);
        }
        for i in 16..80 {
            w[i] = (w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16]).rotate_left(1);
        }
        let (mut a, mut b, mut c, mut d, mut e) = (h0, h1, h2, h3, h4);
        for (i, &wi) in w.iter().enumerate() {
            let (f, k) = match i {
                0..=19 => ((b & c) | ((!b) & d), 0x5A827999u32),
                20..=39 => (b ^ c ^ d, 0x6ED9EBA1u32),
                40..=59 => ((b & c) | (b & d) | (c & d), 0x8F1BBCDCu32),
                _ => (b ^ c ^ d, 0xCA62C1D6u32),
            };
            let temp = a
                .rotate_left(5)
                .wrapping_add(f)
                .wrapping_add(e)
                .wrapping_add(k)
                .wrapping_add(wi);
            e = d;
            d = c;
            c = b.rotate_left(30);
            b = a;
            a = temp;
        }
        h0 = h0.wrapping_add(a);
        h1 = h1.wrapping_add(b);
        h2 = h2.wrapping_add(c);
        h3 = h3.wrapping_add(d);
        h4 = h4.wrapping_add(e);
    }
    let mut out = [0u8; 20];
    out[0..4].copy_from_slice(&h0.to_be_bytes());
    out[4..8].copy_from_slice(&h1.to_be_bytes());
    out[8..12].copy_from_slice(&h2.to_be_bytes());
    out[12..16].copy_from_slice(&h3.to_be_bytes());
    out[16..20].copy_from_slice(&h4.to_be_bytes());
    out
}

pub fn ws_accept_key(client_key: &str) -> String {
    let mut combined = String::with_capacity(client_key.len() + WS_GUID.len());
    combined.push_str(client_key.trim());
    combined.push_str(WS_GUID);
    B64.encode(sha1_digest(combined.as_bytes()))
}

#[derive(Debug, Clone)]
pub enum WsMessage {
    Text(String),
    Binary(Vec<u8>),
    Ping(Vec<u8>),
    Pong(Vec<u8>),
    Close(u16, String),
}

pub async fn read_ws_frame<R: AsyncRead + Unpin>(reader: &mut R) -> Result<Option<WsMessage>, String> {
    let mut head = [0u8; 2];
    match reader.read_exact(&mut head).await {
        Ok(_) => {}
        Err(e) if e.kind() == std::io::ErrorKind::UnexpectedEof => return Ok(None),
        Err(e) => return Err(e.to_string()),
    }
    let opcode = head[0] & 0x0f;
    let masked = (head[1] & 0x80) != 0;
    let len_byte = (head[1] & 0x7f) as u64;
    let payload_len = match len_byte {
        0..=125 => len_byte as usize,
        126 => {
            let mut ext = [0u8; 2];
            reader.read_exact(&mut ext).await.map_err(|e| e.to_string())?;
            u16::from_be_bytes(ext) as usize
        }
        _ => {
            let mut ext = [0u8; 8];
            reader.read_exact(&mut ext).await.map_err(|e| e.to_string())?;
            let full = u64::from_be_bytes(ext);
            if full > MAX_FRAME_LEN as u64 {
                return Err("WebSocket frame exceeds limit".into());
            }
            full as usize
        }
    };
    if payload_len > MAX_FRAME_LEN {
        return Err("WebSocket frame exceeds limit".into());
    }
    let mask = if masked {
        let mut m = [0u8; 4];
        reader.read_exact(&mut m).await.map_err(|e| e.to_string())?;
        Some(m)
    } else {
        None
    };
    let mut payload = vec![0u8; payload_len];
    if payload_len > 0 {
        reader
            .read_exact(&mut payload)
            .await
            .map_err(|e| e.to_string())?;
    }
    if let Some(m) = mask {
        for (i, b) in payload.iter_mut().enumerate() {
            *b ^= m[i & 3];
        }
    }
    let msg = match opcode {
        0x1 => WsMessage::Text(String::from_utf8(payload).map_err(|e| e.to_string())?),
        0x2 => WsMessage::Binary(payload),
        0x8 => {
            let code = if payload.len() >= 2 {
                u16::from_be_bytes([payload[0], payload[1]])
            } else {
                1000
            };
            let reason = if payload.len() > 2 {
                String::from_utf8_lossy(&payload[2..]).into_owned()
            } else {
                String::new()
            };
            WsMessage::Close(code, reason)
        }
        0x9 => WsMessage::Ping(payload),
        0xA => WsMessage::Pong(payload),
        _ => WsMessage::Binary(payload),
    };
    Ok(Some(msg))
}

pub async fn write_ws_frame<W: AsyncWrite + Unpin>(
    writer: &mut W,
    opcode: u8,
    payload: &[u8],
    mask_client: bool,
) -> Result<(), String> {
    let mut header = Vec::with_capacity(14);
    header.push(0x80 | (opcode & 0x0f));
    let mask_bit = if mask_client { 0x80 } else { 0 };
    if payload.len() <= 125 {
        header.push(mask_bit | (payload.len() as u8));
    } else if payload.len() <= 65535 {
        header.push(mask_bit | 126);
        header.extend_from_slice(&(payload.len() as u16).to_be_bytes());
    } else {
        header.push(mask_bit | 127);
        header.extend_from_slice(&(payload.len() as u64).to_be_bytes());
    }
    if mask_client {
        let mask: [u8; 4] = rand::random();
        header.extend_from_slice(&mask);
        writer.write_all(&header).await.map_err(|e| e.to_string())?;
        let mut masked = payload.to_vec();
        for (i, b) in masked.iter_mut().enumerate() {
            *b ^= mask[i & 3];
        }
        writer.write_all(&masked).await.map_err(|e| e.to_string())?;
    } else {
        writer.write_all(&header).await.map_err(|e| e.to_string())?;
        writer.write_all(payload).await.map_err(|e| e.to_string())?;
    }
    writer.flush().await.map_err(|e| e.to_string())
}

pub async fn write_ws_text<W: AsyncWrite + Unpin>(
    writer: &mut W,
    text: &str,
    mask_client: bool,
) -> Result<(), String> {
    write_ws_frame(writer, 0x1, text.as_bytes(), mask_client).await
}

pub async fn write_ws_close<W: AsyncWrite + Unpin>(
    writer: &mut W,
    code: u16,
    reason: &str,
    mask_client: bool,
) -> Result<(), String> {
    let mut buf = Vec::with_capacity(2 + reason.len());
    buf.extend_from_slice(&code.to_be_bytes());
    buf.extend_from_slice(reason.as_bytes());
    write_ws_frame(writer, 0x8, &buf, mask_client).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rfc6455_accept_key_matches_spec_vector() {
        assert_eq!(
            ws_accept_key("dGhlIHNhbXBsZSBub25jZQ=="),
            "s3pPLMBiTxaQ9kYGzzhZRbK+xOo="
        );
    }
}
