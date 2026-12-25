/* SPDX-License-Identifier: GPL-3.0-or-later */
(function (root) {
  'use strict';
  function normalize(items) {
    return (Array.isArray(items) ? items : []).filter(Boolean).map((item) => ({
      name: String(item.name || item.path || 'attachment')
        .split(/[\\/]/)
        .pop(),
      path: typeof item.path === 'string' ? item.path : '',
      type: typeof item.type === 'string' ? item.type : '',
      size: Number.isFinite(item.size) && item.size >= 0 ? item.size : null,
      isImage: !!item.isImage,
      ...(item.hostPath ? { hostPath: item.hostPath } : {}),
    }));
  }
  function text(content) {
    return Array.isArray(content)
      ? content
          .map((part) => part.text || '')
          .filter(Boolean)
          .join('\n')
      : String(content || '');
  }
  function presentation(message) {
    const metadata = message?.metadata || {};
    if (Object.hasOwn(metadata, 'displayContent'))
      return {
        content: String(metadata.displayContent),
        attachments: normalize(metadata.attachments),
      };
    const raw = text(message?.content);
    const content = message?.role === 'user' ? raw.replace(/^【用户追加消息】/, '') : raw;
    if (message?.role !== 'user') return { content, attachments: normalize(message?.attachments) };
    // Recognize only the exact generated legacy suffix, never arbitrary user paths.
    const marker = content.search(
      /\n\n\[(?:文件附件|图片附件|附件): [^\n]+\]\n(?:⚠️ 精确文件路径|已转换文本路径)/,
    );
    if (marker < 0) return { content, attachments: normalize(message?.attachments) };
    const suffix = content.slice(marker);
    const attachments = [
      ...suffix.matchAll(
        /\[(?:文件附件|图片附件|附件): ([^\n]+)\]\n(?:⚠️ 精确文件路径（必须逐字使用，禁止修改任何字符）|已转换文本路径): ([^\n]+)/g,
      ),
    ].map((match) => ({
      name: match[1],
      path: match[2],
      isImage: match[0].startsWith('[图片附件:'),
    }));
    return attachments.length
      ? { content: content.slice(0, marker), attachments: normalize(attachments) }
      : { content, attachments: [] };
  }
  function quotePart(value) {
    if (typeof value?.text !== 'string' || !value.text.trim()) return null;
    return {
      text: value.text,
      role: value.role === 'user' ? 'user' : 'assistant',
      time: typeof value.time === 'string' ? value.time.slice(0, 32) : '',
    };
  }
  function normalizeQuote(value) {
    const quotes = (Array.isArray(value) ? value : [value]).map(quotePart).filter(Boolean);
    return quotes.length ? quotes : null;
  }
  function withQuote(message, value) {
    const quotes = normalizeQuote(value);
    if (!quotes) return message;
    const parts = quotes.map(quote => {
      const author = quote.role === 'user' ? '用户' : 'AI';
      return `【引用${author}的消息】\n${quote.text}\n【引用结束】`;
    });
    return [...parts, message].filter(Boolean).join('\n\n');
  }
  function userMetadata(displayContent, attachments, value, excludedTopics) {
    const quote = normalizeQuote(value);
    const plain = Array.isArray(excludedTopics) ? excludedTopics.filter(t => typeof t === 'string') : [];
    if (!attachments.length && !quote && !plain.length) return undefined;
    return { displayContent, attachments: normalize(attachments), ...(quote ? { quote } : {}),
      ...(plain.length ? { excludedTopics: plain } : {}) };
  }
  const api = { normalize, text, presentation, normalizeQuote, withQuote, userMetadata };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.AttachmentData = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
