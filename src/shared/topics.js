/* SPDX-License-Identifier: GPL-3.0-or-later; Copyright (c) 2026 B5-Software */
'use strict';

const MAX_TOPIC_LEN = 40;
const HEX_COLOR_RE = /^[0-9a-fA-F]{3,8}$/;
const PURE_NUMBER_RE = /^\d+$/;
const INVALID_CHARS_RE = /[\x00-\x1f#.,，。；;、!?！？()（）【】[\]「」'"`<>\s]/g;

/**
 * Normalize a single topic tag (without leading `#`).
 * Rejects empty values, pure numbers, hex color codes, and overly long strings.
 * @param {string} raw
 * @returns {string}
 */
function normalizeTopic(raw) {
  if (typeof raw !== 'string') return '';
  let s = raw.trim().replace(/^[#＃]+/, '').trim();
  if (!s) return '';
  s = s.replace(/\s+/g, '-').replace(INVALID_CHARS_RE, '');
  if (!s || s.length > MAX_TOPIC_LEN) return '';
  if (PURE_NUMBER_RE.test(s)) return '';
  // Ignore common CSS hex color codes like #fff, #ff00aa, #1a2b3c4d
  if (
    HEX_COLOR_RE.test(s) &&
    (s.length === 3 || s.length === 4 || s.length === 6 || s.length === 8)
  ) {
    return '';
  }
  return s;
}

/**
 * Extract `#topic` tags from freeform message text.
 * Ignores fenced code blocks, inline code, URLs, markdown headings (`## ...`),
 * hex color literals, and pure numeric references (`#123`).
 * @param {string} text
 * @returns {string[]}
 */
function extractTopicsFromText(text) {
  if (typeof text !== 'string' || !text.includes('#')) return [];
  const cleaned = text
    .replace(/@"(?:\\[^\n\r]|[^"\\\n\r])*"/g, ' ')
    // Strip fenced code blocks
    .replace(/```[\s\S]*?```/g, ' ')
    // Strip inline code spans
    .replace(/`[^`\n]*`/g, ' ')
    // Strip URLs (so https://example.com#anchor is not treated as a topic)
    .replace(/https?:\/\/\S+/gi, ' ');

  const out = [];
  const seen = new Set();
  // Match a single `#` at start-of-string or after delimiter (never `##` heading)
  const re =
    /(^|[\s,，。；;、()（）【】[\]「」:])#(?!#)([^\s#.,，。；;、!?！？()（）【】[\]「」'"`<>]{1,40})/g;
  let m;
  while ((m = re.exec(cleaned)) !== null) {
    const topic = normalizeTopic(m[2]);
    if (!topic) continue;
    const key = topic.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(topic);
  }
  return out;
}

/**
 * Merge topic arrays with case-insensitive deduplication, preserving order.
 * @param {...(string[]|null|undefined)} lists
 * @returns {string[]}
 */
function mergeTopics(...lists) {
  const out = [];
  const seen = new Set();
  for (const list of lists) {
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      const normalized = normalizeTopic(item);
      if (!normalized) continue;
      const key = normalized.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(normalized);
    }
  }
  return out;
}

/**
 * Extract all topics belonging to a conversation payload (explicit + title + user messages),
 * respecting any user-excluded topics.
 * @param {object} conversation
 * @returns {string[]}
 */
function extractConversationTopics(conversation) {
  if (!conversation || typeof conversation !== 'object') return [];
  const explicit = Array.isArray(conversation.topics) ? conversation.topics : [];
  if (conversation.topicsManual === true) {
    return mergeTopics(explicit);
  }
  const excluded = new Set(
    (Array.isArray(conversation.excludedTopics) ? conversation.excludedTopics : [])
      .map((t) => normalizeTopic(t).toLowerCase())
      .filter(Boolean),
  );
  const discovered = [];
  const plainInTitle = new Set();
  const messages = Array.isArray(conversation.messages) ? conversation.messages : [];
  for (const msg of messages) {
    if (!msg || msg.role !== 'user') continue;
    const plain = mergeTopics(msg.metadata?.excludedTopics).map(t => t.toLowerCase());
    for (const name of plain) plainInTitle.add(name);
    const add = text => discovered.push(...extractTopicsFromText(text).filter(t => !plain.includes(t.toLowerCase())));
    if (typeof msg.metadata?.displayContent === 'string') {
      add(msg.metadata.displayContent);
    } else if (typeof msg.content === 'string') {
      add(msg.content);
    } else if (Array.isArray(msg.content)) {
      for (const part of msg.content) {
        if (part && typeof part.text === 'string') {
          add(part.text);
        }
      }
    }
  }
  // Generated titles can repeat an external hashtag. The index already has the
  // resolved tags, so don't rediscover excluded names in a metadata-only listing.
  const title = !('topicsManual' in conversation) || Array.isArray(conversation.messages)
    ? extractTopicsFromText(conversation.title).filter(t => !plainInTitle.has(t.toLowerCase()))
    : [];
  return mergeTopics(explicit, title, discovered).filter((t) => !excluded.has(t.toLowerCase()));
}

/**
 * Group history index entries by `#topic` for the History Topics Collection view.
 * @param {Array<object>} histories
 * @returns {{ topics: Array<{ topic: string, count: number, latestAt: number, items: Array<object> }>, taggedCount: number, untaggedCount: number }}
 */
function buildTopicIndex(histories) {
  const list = Array.isArray(histories) ? histories : [];
  const map = new Map();
  let taggedCount = 0;
  let untaggedCount = 0;

  for (const h of list) {
    if (!h) continue;
    const topics = extractConversationTopics(h);
    if (!topics.length) {
      untaggedCount++;
      continue;
    }
    taggedCount++;
    const tsRaw = h.updatedAt || h.timestamp || h.createdAt || 0;
    const ts = typeof tsRaw === 'number' ? tsRaw : Date.parse(String(tsRaw)) || 0;
    for (const topic of topics) {
      const key = topic.toLowerCase();
      let bucket = map.get(key);
      if (!bucket) {
        bucket = { topic, count: 0, latestAt: 0, items: [] };
        map.set(key, bucket);
      }
      bucket.count++;
      if (ts > bucket.latestAt) bucket.latestAt = ts;
      bucket.items.push(h);
    }
  }

  const topics = [...map.values()].sort((a, b) => {
    if (b.count !== a.count) return b.count - a.count;
    if (b.latestAt !== a.latestAt) return b.latestAt - a.latestAt;
    return a.topic.localeCompare(b.topic, 'zh-CN');
  });

  return { topics, taggedCount, untaggedCount };
}

/**
 * Filter history list by topic (optional) and text query (matches title or topics).
 * @param {Array<object>} histories
 * @param {string|null} topic
 * @param {string} [query]
 * @returns {Array<object>}
 */
function filterHistoriesByTopic(histories, topic, query = '', taggedOnly = false) {
  const list = Array.isArray(histories) ? histories : [];
  const targetKey = topic ? normalizeTopic(topic).toLowerCase() : '';
  const q = String(query || '')
    .trim()
    .replace(/^[#＃]+\s*/, '')
    .toLowerCase();
  return list.filter((h) => {
    if (!h) return false;
    const topics = extractConversationTopics(h);
    if (taggedOnly && !topics.length) return false;
    if (targetKey && !topics.some((t) => t.toLowerCase() === targetKey)) return false;
    if (!q) return true;
    if (
      String(h.title || '')
        .toLowerCase()
        .includes(q)
    )
      return true;
    return topics.some((t) => t.toLowerCase().includes(q));
  });
}

/**
 * Parse ASCII file tree output from `workspace:getFileTree` into relative paths.
 * Works identically for Host and VM workspaces.
 * @param {string} treeText
 * @param {number} [limit=300]
 * @returns {Array<{ path: string, name: string, isDir: boolean }>}
 */
function parseWorkspaceTreePaths(treeText, limit = 300) {
  if (typeof treeText !== 'string' || !treeText.trim()) return [];
  const lines = treeText.split(/\r?\n/);
  const stack = [];
  const results = [];

  for (const rawLine of lines) {
    if (!rawLine || !rawLine.trim()) continue;
    const match = /^((?:│   |    )*)(?:├── |└── )(.+)$/.exec(rawLine);
    if (!match) continue;
    const depth = Math.floor(match[1].length / 4);
    let label = match[2].trim();
    if (!label || label.startsWith('...')) continue;
    const isDir = label.endsWith('/');
    if (isDir) label = label.slice(0, -1);
    if (!label) continue;
    stack.length = depth;
    stack[depth] = label;
    const relPath = stack.join('/');
    results.push({ path: relPath, name: label, isDir });
    if (results.length >= limit) break;
  }

  return results;
}

module.exports = {
  normalizeTopic,
  extractTopicsFromText,
  mergeTopics,
  extractConversationTopics,
  buildTopicIndex,
  filterHistoriesByTopic,
  parseWorkspaceTreePaths,
};
