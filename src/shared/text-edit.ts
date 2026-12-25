/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';

declare function i18nToolReturn(
  key: string,
  fallback: string,
  params?: Record<string, unknown>,
): string;

(function () {
  interface BlockMatch {
    ambiguous?: boolean;
    start?: number;
    end?: number;
    replacement?: string;
  }
  interface TextEditResult {
    ok: boolean;
    error?: string;
    content?: string;
    count?: number;
    adjustedIndent?: boolean;
  }
  const lf = (text: string): string => text.replace(/\r\n?/g, '\n');
  const indent = (line: string): string => line.match(/^[ \t]*/)![0];

  // Only rebase an entire block with identical relative indentation. Never
  // collapse whitespace inside a line or guess among multiple candidate blocks.
  function blockMatch(source: string, oldText: string, newText: string): BlockMatch | null {
    const wanted = oldText.split('\n');
    const finalBreak = oldText.endsWith('\n');
    if (finalBreak) wanted.pop();
    if (!wanted[0]?.trim()) return null;
    const from = indent(wanted[0]);
    if (wanted.some((line) => line && !line.startsWith(from))) return null;
    const lines = source.split('\n');
    let offset = 0,
      match: BlockMatch | null = null;
    for (let i = 0; i + wanted.length <= lines.length; i++) {
      const start = offset;
      offset += (lines[i] as string).length + 1;
      if (finalBreak && i + wanted.length === lines.length) break;
      if ((lines[i] as string).trimStart() !== wanted[0].slice(from.length)) continue;
      const to = indent(lines[i] as string);
      if (!wanted.every((s, j) => lines[i + j] === (s ? to + s.slice(from.length) : ''))) continue;
      if (match) return { ambiguous: true };
      const replacement = newText
        .split('\n')
        .map((line) => {
          if (!line) return '';
          if (line.startsWith(from)) return to + line.slice(from.length);
          return line;
        })
        .join('\n');
      const end =
        start + oldText.length + wanted.filter(Boolean).length * (to.length - from.length);
      match = { start, end, replacement };
    }
    return match;
  }

  function replace(
    content: unknown,
    oldString: unknown,
    newString: unknown,
    replaceAll = false,
    eol = '',
  ): TextEditResult {
    if (
      typeof content !== 'string' ||
      typeof oldString !== 'string' ||
      !oldString ||
      typeof newString !== 'string'
    )
      return { ok: false, error: 'old_string 必须是非空字符串，new_string 必须是字符串' };
    const source = lf(content),
      needle = lf(oldString),
      replacement = lf(newString);
    let start = source.indexOf(needle);
    const fallback = start < 0 ? blockMatch(source, needle, replacement) : null;
    if (fallback?.ambiguous)
      return { ok: false, error: '调整行首缩进后匹配到多个代码块，请提供更长的上下文' };
    if (start < 0 && !fallback)
      return {
        ok: false,
        error:
          typeof i18nToolReturn === 'function'
            ? i18nToolReturn(
                'old_string_not_found',
                'old_string 未匹配。已兼容不同换行和整段缩进，请重新读取文件并核对正文',
              )
            : 'old_string 未匹配。已兼容不同换行和整段缩进，请重新读取文件并核对正文',
      };
    if (!replaceAll && !fallback) {
      let matches = 1;
      for (
        let pos = source.indexOf(needle, start + 1);
        pos >= 0;
        pos = source.indexOf(needle, pos + 1)
      )
        matches++;
      if (matches > 1) {
        const message = `old_string 匹配到 ${matches} 处，请提供更长的上下文，或确认需要全部替换后使用 replace_all=true`;
        return {
          ok: false,
          error:
            typeof i18nToolReturn === 'function'
              ? i18nToolReturn('old_string_multiple', message, { count: matches })
              : message,
        };
      }
    }

    // Advance on the original string as well, so edits in mixed-EOL files never
    // normalize unrelated lines. String concatenation keeps $&, $1 etc. literal.
    let raw = 0,
      normalized = 0,
      cursor = 0,
      count = 0;
    function rawOffset(pos: number): number {
      if (source === content) return pos;
      while (normalized < pos) {
        if ((content as string)[raw] === '\r' && (content as string)[raw + 1] === '\n') raw++;
        raw++;
        normalized++;
      }
      return raw;
    }
    const defaultBreak =
      content.match(/\r\n?|\n/)?.[0] || (eol === 'crlf' ? '\r\n' : eol === 'cr' ? '\r' : '\n');
    let output = '';
    if (fallback) start = fallback.start as number;
    while (start >= 0) {
      const fallbackEnd = fallback ? fallback.end : undefined;
      const fallbackReplacement = fallback ? fallback.replacement : undefined;
      const end = fallbackEnd !== undefined ? fallbackEnd : start + needle.length;
      const a = rawOffset(start),
        b = rawOffset(end);
      const lineBreak = content.slice(a, b).match(/\r\n?|\n/)?.[0] || defaultBreak;
      const inserted = fallbackReplacement !== undefined ? fallbackReplacement : replacement;
      output += content.slice(cursor, a) + inserted.replace(/\n/g, lineBreak);
      cursor = b;
      count++;
      if (!replaceAll || fallback) break;
      start = source.indexOf(needle, end);
    }
    return {
      ok: true,
      content: output + content.slice(cursor),
      count,
      adjustedIndent: !!fallback,
    };
  }

  const api = { replace };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  const maybeWindow = (globalThis as unknown as { window?: Record<string, unknown> }).window;
  if (maybeWindow) maybeWindow.CibypTextEdit = api;
})();
