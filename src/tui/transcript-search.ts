/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
const { LineEditor } = require('./editor') as typeof import('./editor');
const { stripAnsi, visibleWidth, style } = require('./ansi') as typeof import('./ansi');
const { t } = require('./text') as typeof import('./text');

type LineEditorInstance = InstanceType<typeof LineEditor>;

interface SearchMatch {
  line: number;
  column: number;
  end: number;
}

interface SearchTheme {
  inverseText?: string | null;
  suggestion?: string | null;
}

interface SearchState {
  editor: LineEditorInstance;
  query: string;
  active: boolean;
  selected: number;
  matches: SearchMatch[];
  locate: boolean;
  hint?: string;
}

interface TranscriptSearchApp {
  state: {
    search?: SearchState | null;
    scrollOffset?: number;
    scrollLineCount?: number;
  };
}

function findMatches(lines: readonly unknown[], query?: string | null): SearchMatch[] {
  if (!query) return [];
  const matches: SearchMatch[] = [],
    needle = query.toLowerCase();
  lines.forEach((line, row) => {
    const plain = stripAnsi(line),
      text = plain.toLowerCase();
    for (
      let index = text.indexOf(needle);
      index >= 0;
      index = text.indexOf(needle, index + Math.max(1, needle.length))
    ) {
      matches.push({
        line: row,
        column: visibleWidth(plain.slice(0, index)),
        end: visibleWidth(plain.slice(0, index + query.length)),
      });
    }
  });
  return matches;
}
function highlightSearch(theme: unknown, line: string, query?: string | null): string {
  if (!query || !stripAnsi(line).toLowerCase().includes(query.toLowerCase())) return line;
  const palette = theme as SearchTheme;
  const plain = stripAnsi(line),
    lower = plain.toLowerCase(),
    needle = query.toLowerCase();
  let start = 0;
  const ranges: number[][] = [];
  for (let index = lower.indexOf(needle); index >= 0; index = lower.indexOf(needle, start)) {
    ranges.push([index, index + query.length]);
    start = index + query.length;
  }
  const emphasis = style('', {
    fg: palette.inverseText,
    bg: palette.suggestion,
    bold: true,
  }).replace(/\u001b\[0m$/, '');
  let out = '',
    position = 0,
    selected = false,
    styles: string[] = [];
  for (const token of line.match(/\u001b\[[\d;:]*m|[^\u001b]/gu) || []) {
    if (token.startsWith('\u001b')) {
      styles = /^\u001b\[(?:0)?m$/.test(token) ? [] : [...styles, token];
      out += token + (selected ? emphasis : '');
      continue;
    }
    const highlight = ranges.some(([begin, end]) => position >= begin && position < end);
    if (highlight !== selected) out += highlight ? emphasis : '\u001b[0m' + styles.join('');
    selected = highlight;
    out += token;
    position += token.length;
  }
  if (selected) out += '\u001b[0m' + styles.join('');
  return out;
}
class TranscriptSearch {
  declare app: TranscriptSearchApp;

  constructor(app: unknown) {
    this.app = app as TranscriptSearchApp;
  }
  open(): void {
    const editor = new LineEditor();
    editor.setValue(this.app.state.search?.query || '');
    this.app.state.search = {
      editor,
      query: editor.value,
      active: true,
      selected: 0,
      matches: [],
      locate: true,
    };
  }
  handle(key: unknown): boolean {
    const search = this.app.state.search;
    if (!search) return false;
    const event = key as { name?: string; shift?: boolean; ctrl?: boolean; char?: string };
    if (event.name === 'f3' || (search.active && event.name === 'enter')) {
      search.selected += event.shift ? -1 : 1;
      search.locate = true;
      return true;
    }
    if (!search.active) return false;
    if (event.name === 'escape' || (event.ctrl && event.char === 'c')) {
      search.active = false;
      return true;
    }
    search.editor.handleKey(key);
    search.query = search.editor.value;
    search.selected = 0;
    search.locate = true;
    return true;
  }
  update(lines: readonly unknown[], height: number): void {
    const search = this.app.state.search;
    if (!search) return;
    search.matches = findMatches(lines, search.query);
    search.selected = search.matches.length
      ? ((search.selected % search.matches.length) + search.matches.length) % search.matches.length
      : 0;
    if (search.locate && search.matches.length) {
      this.app.state.scrollOffset = Math.max(
        0,
        lines.length - search.matches[search.selected].line - Math.floor(height / 2),
      );
      this.app.state.scrollLineCount = lines.length;
    }
    search.locate = false;
    search.hint = t('ui.tui.searchHint', {
      index: search.matches.length ? search.selected + 1 : 0,
      count: search.matches.length,
    });
  }
}
export = { TranscriptSearch, findMatches, highlightSearch };
