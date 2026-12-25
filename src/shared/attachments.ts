/* SPDX-License-Identifier: GPL-3.0-or-later */
(function (root: Record<string, unknown>) {
  'use strict';
  interface AttachmentItem {
    name: string;
    path: string;
    type: string;
    size: number | null;
    isImage: boolean;
    hostPath?: unknown;
  }
  interface QuotePart {
    text: string;
    role: 'user' | 'assistant';
    time: string;
  }
  type RecordLike = Record<string, unknown>;

  function normalize(items: unknown): AttachmentItem[] {
    return (Array.isArray(items) ? items : []).filter(Boolean).map((raw) => {
      const item = raw as RecordLike;
      const nameParts = String(item.name || item.path || 'attachment').split(/[\\/]/);
      return {
        name: nameParts[nameParts.length - 1] as string,
        path: typeof item.path === 'string' ? item.path : '',
        type: typeof item.type === 'string' ? item.type : '',
        size:
          typeof item.size === 'number' && Number.isFinite(item.size) && item.size >= 0
            ? item.size
            : null,
        isImage: !!item.isImage,
        ...(item.hostPath ? { hostPath: item.hostPath } : {}),
      };
    });
  }
  function text(content: unknown): string {
    return Array.isArray(content)
      ? content
          .map((part) => ((part as { text?: unknown }).text as string | undefined) || '')
          .filter(Boolean)
          .join('\n')
      : String(content || '');
  }
  function presentation(message: unknown): { content: string; attachments: AttachmentItem[] } {
    const msg = (message || {}) as RecordLike;
    const metadata = (msg.metadata || {}) as RecordLike;
    if (Object.hasOwn(metadata, 'displayContent'))
      return {
        content: String(metadata.displayContent),
        attachments: normalize(metadata.attachments),
      };
    const raw = text(msg.content);
    const content = msg.role === 'user' ? raw.replace(/^【用户追加消息】/, '') : raw;
    if (msg.role !== 'user') return { content, attachments: normalize(msg.attachments) };
    // Recognize only the exact generated legacy suffix, never arbitrary user paths.
    const marker = content.search(
      /\n\n\[(?:文件附件|图片附件|附件): [^\n]+\]\n(?:⚠️ 精确文件路径|已转换文本路径)/,
    );
    if (marker < 0) return { content, attachments: normalize(msg.attachments) };
    const suffix = content.slice(marker);
    const attachments = [
      ...suffix.matchAll(
        /\[(?:文件附件|图片附件|附件): ([^\n]+)\]\n(?:⚠️ 精确文件路径（必须逐字使用，禁止修改任何字符）|已转换文本路径): ([^\n]+)/g,
      ),
    ].map((match) => ({
      name: match[1] as string,
      path: match[2] as string,
      isImage: (match[0] as string).startsWith('[图片附件:'),
    }));
    return attachments.length
      ? { content: content.slice(0, marker), attachments: normalize(attachments) }
      : { content, attachments: [] };
  }
  function quotePart(value: unknown): QuotePart | null {
    if (!value || typeof value !== 'object') return null;
    const record = value as RecordLike;
    if (typeof record.text !== 'string' || !record.text.trim()) return null;
    return {
      text: record.text,
      role: record.role === 'user' ? 'user' : 'assistant',
      time: typeof record.time === 'string' ? record.time.slice(0, 32) : '',
    };
  }
  function normalizeQuote(value: unknown): QuotePart[] | null {
    const quotes = (Array.isArray(value) ? value : [value])
      .map(quotePart)
      .filter(Boolean) as QuotePart[];
    return quotes.length ? quotes : null;
  }
  function withQuote(message: unknown, value: unknown): string {
    const quotes = normalizeQuote(value);
    if (!quotes) return message as string;
    const parts = quotes.map((quote) => {
      const author = quote.role === 'user' ? '用户' : 'AI';
      return `【引用${author}的消息】\n${quote.text}\n【引用结束】`;
    });
    return [...parts, message as string | null | undefined].filter(Boolean).join('\n\n');
  }
  function userMetadata(
    displayContent: unknown,
    attachments: unknown,
    value: unknown,
    excludedTopics: unknown,
  ): Record<string, unknown> | undefined {
    const quote = normalizeQuote(value);
    const plain = Array.isArray(excludedTopics)
      ? excludedTopics.filter((t): t is string => typeof t === 'string')
      : [];
    const list = attachments as unknown[];
    if (!list.length && !quote && !plain.length) return undefined;
    return {
      displayContent,
      attachments: normalize(list),
      ...(quote ? { quote } : {}),
      ...(plain.length ? { excludedTopics: plain } : {}),
    };
  }
  const api = { normalize, text, presentation, normalizeQuote, withQuote, userMetadata };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.AttachmentData = api;
})(
  typeof globalThis !== 'undefined'
    ? (globalThis as Record<string, unknown>)
    : (globalThis as Record<string, unknown>),
);
