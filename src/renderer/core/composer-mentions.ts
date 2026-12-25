/* SPDX-License-Identifier: GPL-3.0-or-later; Copyright (c) 2026 B5-Software */

import { t as i18nT } from './i18n';
import {
  buildTopicIndex,
  extractTopicsFromText,
  normalizeTopic,
  parseWorkspaceTreePaths,
} from '../../shared/topics';

export type ComposerTriggerKind = '@' | '#';
export type MentionCategory = 'all' | 'file' | 'skill' | 'knowledge' | 'tool' | 'context';

export interface ComposerTrigger {
  trigger: ComposerTriggerKind;
  query: string;
  start: number;
  end: number;
}

export interface MentionItem {
  id: string;
  kind: Exclude<MentionCategory, 'all'> | 'dir' | 'topic';
  category: Exclude<MentionCategory, 'all'> | 'topic';
  label: string;
  insertText: string;
  detail?: string;
  badge?: string;
  icon: string;
  payload?: Record<string, unknown>;
}

export interface ResolvedMentionBlock {
  item: MentionItem;
  content: string;
}

interface MentionHostApi {
  workspaceGetFileTree?: (dirPath: string) => Promise<{ ok?: boolean; tree?: string }>;
  readFile?: (
    filePath: string,
    encoding?: string,
  ) => Promise<{ ok?: boolean; content?: string; error?: string }>;
  listDirectory?: (dirPath: string) => Promise<{
    ok?: boolean;
    items?: Array<{ name: string; isDirectory?: boolean; type?: string }>;
  }>;
  listSkills?: () => Promise<
    Array<{ id?: string; name: string; description?: string; content?: string }>
  >;
  knowledgeSearch?: (
    q: string,
  ) => Promise<Array<{ id?: string; title?: string; content?: string }>>;
  historyList?: () => Promise<
    Array<{ id: string; title?: string; topics?: string[]; updatedAt?: string }>
  >;
  readClipboard?: () => Promise<string>;
}

interface AgentLike {
  workspacePath?: string | null;
  codeWorkspacePath?: string | null;
  cachedWorkspaceTree?: string | null;
  skillsCatalog?: Array<{ id?: string; name: string; description?: string }>;
  todoItems?: Array<{ id?: number | string; text: string; done?: boolean }>;
  topics?: string[];
  _pendingExplicitMentionsContext?: string;
  contextManager?: {
    setTransientContextSource?: (name: string, content: string) => void;
  };
}

interface ToolDefLike {
  name: string;
  description?: string;
  category?: string;
}

const MAX_FILE_CHARS = 10_000;
const MAX_TOTAL_MENTION_CHARS = 28_000;
const MAX_DIR_ENTRIES = 60;

const CATEGORY_TABS: Array<{ id: MentionCategory; label: string; icon: string }> = [
  { id: 'all', label: i18nT('panel.superAgent.all'), icon: 'fa-layer-group' },
  { id: 'file', label: i18nT('ui.attachments.file'), icon: 'fa-file-code' },
  { id: 'skill', label: i18nT('game.sanguosha.skill'), icon: 'fa-bolt' },
  { id: 'knowledge', label: i18nT('ui.sidebar.knowledge'), icon: 'fa-book' },
  { id: 'tool', label: i18nT('ui.sidebar.tools'), icon: 'fa-wrench' },
  { id: 'context', label: i18nT('ui.frontend.inspectorOverview'), icon: 'fa-compass' },
];

/**
 * Detect whether the cursor sits inside an active `@mention` or `#topic` trigger token.
 */
export function detectComposerTrigger(value: string, caret: number): ComposerTrigger | null {
  if (typeof value !== 'string' || caret <= 0 || caret > value.length) return null;
  const before = value.slice(0, caret);
  const quoted = /(?:^|[\s,，。；;、()（）【】[\]「」:])@"((?:\\[^\n\r]|[^"\\\n\r])*)$/.exec(
    before,
  );
  if (quoted) {
    return {
      trigger: '@',
      query: quoted[1]!.replace(/\\(["\\])/g, '$1'),
      start: caret - quoted[1]!.length - 2,
      end: caret + (value[caret] === '"' ? 1 : 0),
    };
  }
  // Find the nearest trigger without crossing whitespace or line breaks
  let i = caret - 1;
  while (i >= 0) {
    const ch = before[i];
    if (ch === '@' || ch === '#') {
      // Avoid `##` markdown headings or `@@`
      if (i > 0 && before[i - 1] === ch) return null;
      // Trigger must be at start of text or preceded by whitespace/opening delimiter
      const prev = i > 0 ? before[i - 1] : '';
      if (prev && !/[\s,，。；;、()（）【】[\]「」:]/.test(prev)) return null;
      const query = before.slice(i + 1);
      if (/\s/.test(query)) return null;
      return {
        trigger: ch,
        query,
        start: i,
        end: caret,
      };
    }
    if (/[\s\n\r]/.test(ch || '')) return null;
    i--;
  }
  return null;
}

/**
 * Filter and rank mention items by category and query string.
 */
export function filterMentionCandidates(
  items: MentionItem[],
  query: string,
  category: MentionCategory = 'all',
  limit = 40,
): MentionItem[] {
  const q = String(query || '')
    .trim()
    .toLowerCase();
  const filtered: Array<{ item: MentionItem; score: number }> = [];

  for (const item of items) {
    if (category !== 'all' && item.category !== category) continue;
    if (!q) {
      filtered.push({ item, score: 1 });
      continue;
    }
    const label = item.label.toLowerCase();
    const detail = (item.detail || '').toLowerCase();
    let score = 0;
    if (label === q) score = 100;
    else if (label.startsWith(q)) score = 80;
    else if (label.includes(q)) score = 60;
    else if (detail.includes(q)) score = 40;
    if (score > 0) filtered.push({ item, score });
  }

  filtered.sort((a, b) => b.score - a.score || a.item.label.localeCompare(b.item.label, 'zh-CN'));
  return filtered.slice(0, limit).map((x) => x.item);
}

/**
 * Format resolved mention blocks into a bounded, structured context string for the Agent.
 */
export function formatExplicitMentionsContext(blocks: ResolvedMentionBlock[]): string {
  if (!Array.isArray(blocks) || blocks.length === 0) return '';
  const intro = i18nT('core.composermentions.e7420ac4');
  const parts: string[] = [intro];
  let total = intro.length;

  for (const block of blocks) {
    const header = `\n\n[@${block.item.label}] (${block.item.kind}${block.item.detail ? ` · ${block.item.detail}` : ''})`;
    const remaining = MAX_TOTAL_MENTION_CHARS - total - header.length - 32;
    if (remaining <= 0) {
      parts.push(i18nT('core.composermentions.2f9ea513', { p0: String(block.item.label) }));
      continue;
    }
    const body =
      block.content.length > remaining
        ? i18nT('core.composermentions.5ffcb9e9', { p0: String(block.content.slice(0, remaining)) })
        : block.content;
    const chunk = `${header}\n${body}`;
    parts.push(chunk);
    total += chunk.length;
  }

  return parts.join('');
}

function escapeHtmlBasic(str: string): string {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Render safe HTML for user chat bubbles, highlighting `@mentions` and clickable `#topics`.
 */
export function formatUserRichTokensHtml(
  rawText: string,
  escapeFn: (s: string) => string = escapeHtmlBasic,
  excludedTopics: string[] = [],
): string {
  // Handle quoted labels before escaping or parsing topics inside a filename.
  const token = /(^|[\s,，。；;、()（）【】[\]「」:])@"((?:\\[^\n\r]|[^"\\\n\r])*)"/g;
  const parts: string[] = [];
  let from = 0;
  for (const match of rawText.matchAll(token)) {
    parts.push(
      formatPlainTokens(rawText.slice(from, match.index) + match[1], escapeFn, excludedTopics),
    );
    const label = match[2]!.replace(/\\(["\\])/g, '$1');
    parts.push('<span class="inline-mention-token">@' + escapeFn(label) + '</span>');
    from = (match.index ?? 0) + match[0].length;
  }
  return parts.join('') + formatPlainTokens(rawText.slice(from), escapeFn, excludedTopics);
}

export function formatMentionLabel(label: string): string {
  return /[\s"@,;，。；、!？?！()（）【】[\]「」'<>]/.test(label) ? JSON.stringify(label) : label;
}

function formatPlainTokens(
  text: string,
  escapeFn: (s: string) => string,
  excludedTopics: string[],
) {
  const escaped = escapeFn(text);
  // Highlight #topic tokens (skip HTML entities like &#39; by checking delimiter before #)
  const withTopics = escaped.replace(
    /(^|[\s,，。；;、()（）【】[\]「」:])#(?!#)([^\s#&;.,，。；;、!?！？()（）【】[\]「」'"`<>]{1,40})/g,
    (full, prefix: string, rawTopic: string) => {
      const normalized = normalizeTopic(rawTopic);
      if (!normalized || excludedTopics.some((t) => t.toLowerCase() === normalized.toLowerCase()))
        return full;
      const safeAttr = escapeHtmlBasic(normalized);
      return `${prefix}<button type="button" class="inline-topic-token" data-topic="${safeAttr}" title="${i18nT('core.composermentions.c9136008')} #${safeAttr}">#${escapeHtmlBasic(rawTopic)}</button>`;
    },
  );
  // Highlight @mention tokens (skip email addresses by requiring start or delimiter before @)
  return withTopics.replace(
    /(^|[\s,，。；;、()（）【】[\]「」:])@([^\s@,;，。；、!?！？()（）【】[\]「」'"`<>]{1,80})/g,
    (_full, prefix: string, label: string) =>
      `${prefix}<span class="inline-mention-token">@${label}</span>`,
  );
}

function joinPath(base: string, rel: string): string {
  if (!base) return rel;
  const sep = base.includes('\\') && !base.includes('/') ? '\\' : '/';
  const cleanBase = base.replace(/[\\/]+$/, '');
  const cleanRel = rel.replace(/^[\\/]+/, '').replace(/[\\/]+/g, sep);
  return `${cleanBase}${sep}${cleanRel}`;
}

export interface AttachComposerOptions {
  input: HTMLTextAreaElement;
  mode: 'chat' | 'code';
  getAgent: () => AgentLike | null;
  getWorkspacePath?: () => string | null;
  getTools?: () => ToolDefLike[];
}

interface AttachedComposerState {
  options: AttachComposerOptions;
  selectedMentions: MentionItem[];
  excludedTopics: string[];
  barEl: HTMLElement;
}

export class ComposerMentionsController {
  private readonly attached = new Map<HTMLTextAreaElement, AttachedComposerState>();
  private popoverEl: HTMLElement | null = null;
  private activeInput: HTMLTextAreaElement | null = null;
  private activeTrigger: ComposerTrigger | null = null;
  private activeCategory: MentionCategory = 'all';
  private renderedItems: MentionItem[] = [];
  private selectedIndex = 0;
  private cachedTopics: { ts: number; items: MentionItem[] } = { ts: 0, items: [] };
  private cachedFiles = new Map<string, { ts: number; items: MentionItem[] }>();
  private cachedKnowledge: { ts: number; items: MentionItem[] } = { ts: 0, items: [] };
  private cachedSkills: { ts: number; items: MentionItem[] } = { ts: 0, items: [] };
  private loadSeq = 0;

  private getApi(): MentionHostApi {
    return (window as unknown as { api?: MentionHostApi }).api || {};
  }

  public attach(options: AttachComposerOptions): void {
    const { input } = options;
    if (!input || this.attached.has(input)) return;

    const barEl = document.createElement('div');
    barEl.className = 'composer-mention-bar hidden';
    barEl.setAttribute('aria-label', i18nT('core.composermentions.1a1dfe7d'));
    const wrapper =
      input.closest('.input-wrapper') ||
      input.closest('.code-agent-composer') ||
      input.parentElement;
    if (wrapper) {
      if (input.closest('.input-wrapper')) {
        wrapper.parentElement?.insertBefore(barEl, wrapper);
      } else {
        input.parentElement?.insertBefore(barEl, input);
      }
    }

    const state: AttachedComposerState = {
      options,
      selectedMentions: [],
      excludedTopics: [],
      barEl,
    };
    this.attached.set(input, state);

    input.addEventListener('input', () => {
      if (state.excludedTopics.length) {
        const tokens = new Set(extractTopicsFromText(input.value).map((t) => t.toLowerCase()));
        const next = state.excludedTopics.filter((t) => tokens.has(t.toLowerCase()));
        if (next.length !== state.excludedTopics.length) {
          state.excludedTopics = next;
          this.renderMentionBar(state);
        }
      }
      void this.onInputChange(input);
    });
    input.addEventListener('click', () => {
      void this.onInputChange(input);
    });
    input.addEventListener('keydown', (e) => this.onKeyDown(input, e), true);
    input.addEventListener('blur', () => {
      setTimeout(() => {
        if (this.activeInput === input && !this.popoverEl?.matches(':hover')) {
          this.close();
        }
      }, 150);
    });
  }

  public clearSelection(input: HTMLTextAreaElement): void {
    this.setSelection(input, []);
  }

  public setSelection(
    input: HTMLTextAreaElement,
    items: MentionItem[],
    excludedTopics: string[] = [],
  ): void {
    const state = this.attached.get(input);
    if (!state) return;
    if (this.activeInput === input) this.close();
    state.selectedMentions = items.slice();
    state.excludedTopics = excludedTopics.slice();
    this.renderMentionBar(state);
  }

  public getExcludedTopics(input: HTMLTextAreaElement): string[] {
    return this.attached.get(input)?.excludedTopics.slice() || [];
  }

  public clearExcludedTopics(input: HTMLTextAreaElement): void {
    const state = this.attached.get(input);
    if (!state?.excludedTopics.length) return;
    state.excludedTopics = [];
    this.renderMentionBar(state);
  }

  private plainTopic(input: HTMLTextAreaElement, trigger: ComposerTrigger): string {
    if (trigger.trigger !== '#' || !trigger.query) return '';
    const token = input.value
      .slice(trigger.start)
      .split(/[\s,，。；;、!?！？()（）【】\[\]「」]/, 1)[0];
    return extractTopicsFromText(token || '')[0] || '';
  }

  private excludeTopic(input: HTMLTextAreaElement, topic: string): void {
    const state = this.attached.get(input);
    if (!state || !topic) return;
    state.excludedTopics.push(topic);
    this.renderMentionBar(state);
    this.close();
    input.focus({ preventScroll: true });
  }

  public getSelectedMentions(input: HTMLTextAreaElement): MentionItem[] {
    return this.attached.get(input)?.selectedMentions.slice() || [];
  }

  public invalidateTopicCache(): void {
    this.cachedTopics.ts = 0;
  }

  /**
   * Resolve currently selected `@` mentions into a structured context string,
   * then clear the mention chip bar for the next message.
   */
  public async consumeMentionsContext(
    input: HTMLTextAreaElement,
    messageText: string,
    agentOverride?: AgentLike | null,
  ): Promise<{ contextText: string; mentions: MentionItem[] }> {
    if (messageText.includes('#')) this.invalidateTopicCache();
    const state = this.attached.get(input);
    if (!state || state.selectedMentions.length === 0) {
      return { contextText: '', mentions: [] };
    }
    const chosen = state.selectedMentions.slice();
    state.selectedMentions = [];
    this.renderMentionBar(state);
    this.close();

    const ag = agentOverride || state.options.getAgent();
    const wsPath =
      state.options.getWorkspacePath?.() || ag?.codeWorkspacePath || ag?.workspacePath || '';
    const api = this.getApi();
    const blocks: ResolvedMentionBlock[] = [];

    for (const item of chosen) {
      try {
        if (item.kind === 'file') {
          const relPath = String(item.payload?.path || item.detail || item.label);
          const fullPath = wsPath ? joinPath(wsPath, relPath) : relPath;
          let content = i18nT('core.composermentions.9721a5a8', { p0: String(fullPath) });
          if (typeof api.readFile === 'function') {
            const res = await api.readFile(fullPath, 'utf-8').catch(() => null);
            if (res?.ok && typeof res.content === 'string') {
              const snippet =
                res.content.length > MAX_FILE_CHARS
                  ? i18nT('core.composermentions.46c890ea', {
                      p0: String(res.content.slice(0, MAX_FILE_CHARS)),
                    })
                  : res.content;
              content = i18nT('core.composermentions.dd42c3ff', {
                p0: String(fullPath),
                p1: String(snippet),
              });
            }
          }
          blocks.push({ item, content });
        } else if (item.kind === 'dir') {
          const relPath = String(item.payload?.path || item.detail || item.label);
          const fullPath = wsPath ? joinPath(wsPath, relPath) : relPath;
          let content = i18nT('core.composermentions.46450250', { p0: String(fullPath) });
          if (typeof api.listDirectory === 'function') {
            const res = await api.listDirectory(fullPath).catch(() => null);
            if (res?.ok && Array.isArray(res.items)) {
              const names = res.items
                .slice(0, MAX_DIR_ENTRIES)
                .map((it) => `${it.name}${it.isDirectory || it.type === 'directory' ? '/' : ''}`);
              content = i18nT('core.composermentions.43944d73', {
                p0: String(fullPath),
                p1: String(res.items.length),
                p2: String(names.join('\n')),
              });
            }
          }
          blocks.push({ item, content });
        } else if (item.kind === 'skill') {
          const desc = String(item.payload?.description || item.detail || '');
          const body = String(item.payload?.content || '').slice(0, 6000);
          blocks.push({
            item,
            content: i18nT('core.composermentions.23689437', {
              p0: String(item.label),
              p1: desc ? i18nT('core.composermentions.skillDescLine', { desc }) : '',
              p2: body
                ? i18nT('core.composermentions.skillBodySection', { body })
                : i18nT('core.composermentions.skillActivateHint'),
            }),
          });
        } else if (item.kind === 'knowledge') {
          const body = String(item.payload?.content || item.detail || '').slice(0, MAX_FILE_CHARS);
          blocks.push({
            item,
            content: body || i18nT('core.composermentions.c51bf122', { p0: String(item.label) }),
          });
        } else if (item.kind === 'tool') {
          const desc = String(item.payload?.description || item.detail || '');
          blocks.push({
            item,
            content: i18nT('core.composermentions.cdfb71b3', {
              p0: String(item.label),
              p1: String(desc ? `：${desc}` : ''),
            }),
          });
        } else if (item.kind === 'context') {
          const ctxKey = String(item.payload?.contextKey || '');
          if (ctxKey === 'workspace') {
            const tree = ag?.cachedWorkspaceTree || i18nT('core.composermentions.309e4101');
            blocks.push({
              item,
              content: i18nT('core.composermentions.4a1e10f3', {
                p0: String(wsPath || i18nT('core.composermentions.unspecified')),
                p1: String(String(tree).slice(0, 6000)),
              }),
            });
          } else if (ctxKey === 'todos') {
            const todos = Array.isArray(ag?.todoItems) ? ag.todoItems : [];
            const lines = todos.length
              ? todos.map((td) => `- [${td.done ? 'x' : ' '}] ${td.text}`).join('\n')
              : i18nT('core.composermentions.cb6a3534');
            blocks.push({ item, content: lines });
          } else if (ctxKey === 'clipboard') {
            let clip = '';
            try {
              clip = (await navigator.clipboard?.readText?.()) || '';
            } catch {
              clip = '';
            }
            blocks.push({
              item,
              content: clip ? clip.slice(0, 8000) : i18nT('core.composermentions.181d525c'),
            });
          }
        }
      } catch {
        blocks.push({
          item,
          content: i18nT('core.composermentions.504006e7', {
            p0: String(item.label),
            p1: String(item.detail ? ` (${item.detail})` : ''),
          }),
        });
      }
    }

    // Also retain a lightweight reference if user mentioned something but messageText was empty
    void messageText;
    return {
      contextText: formatExplicitMentionsContext(blocks),
      mentions: chosen,
    };
  }

  private ensurePopover(): HTMLElement {
    if (this.popoverEl && document.body.contains(this.popoverEl)) return this.popoverEl;
    const el = document.createElement('div');
    el.className = 'composer-mention-popover hidden';
    el.setAttribute('role', 'listbox');
    document.body.appendChild(el);
    this.popoverEl = el;
    return el;
  }

  private positionPopover(input: HTMLTextAreaElement): void {
    const pop = this.ensurePopover();
    const rect = (input.closest('.input-wrapper') || input).getBoundingClientRect();
    const width = Math.min(window.innerWidth - 16, 480, Math.max(280, rect.width));
    const left = Math.min(Math.max(8, rect.left), window.innerWidth - width - 8);
    pop.style.maxHeight = `${Math.min(340, Math.max(0, rect.top - 16))}px`;
    pop.style.left = `${left}px`;
    pop.style.width = `${width}px`;
    pop.style.bottom = `${Math.max(8, window.innerHeight - rect.top + 8)}px`;
    pop.style.top = 'auto';
  }

  public close(): void {
    this.activeInput = null;
    this.activeTrigger = null;
    this.renderedItems = [];
    this.selectedIndex = 0;
    if (this.popoverEl) {
      this.popoverEl.classList.add('hidden');
    }
  }

  private async onInputChange(input: HTMLTextAreaElement): Promise<void> {
    // Do not fight with slash command palette when input starts with `/`
    if (input.value.startsWith('/')) {
      this.close();
      return;
    }
    const caret = input.selectionStart ?? input.value.length;
    const trigger = detectComposerTrigger(input.value, caret);
    const current = trigger && this.plainTopic(input, trigger);
    if (
      !trigger ||
      (current &&
        this.attached
          .get(input)
          ?.excludedTopics.some((t) => t.toLowerCase() === current.toLowerCase()))
    ) {
      if (this.activeInput === input) this.close();
      return;
    }

    const switchingTrigger = this.activeTrigger?.trigger !== trigger.trigger;
    this.activeInput = input;
    this.activeTrigger = trigger;
    if (switchingTrigger) {
      this.activeCategory = 'all';
      this.selectedIndex = 0;
    }

    const seq = ++this.loadSeq;
    const items =
      trigger.trigger === '@'
        ? await this.loadAtItems(input, trigger.query)
        : await this.loadTopicItems(input, trigger.query);
    if (seq !== this.loadSeq || this.activeInput !== input) return;

    this.renderedItems = items;
    if (this.selectedIndex >= items.length) this.selectedIndex = 0;
    this.renderPopover(input, trigger, items);
  }

  private onKeyDown(input: HTMLTextAreaElement, e: KeyboardEvent): void {
    if (e.isComposing || e.keyCode === 229) return;
    if (
      this.activeInput !== input ||
      !this.popoverEl ||
      this.popoverEl.classList.contains('hidden')
    ) {
      return;
    }
    if (e.key === 'Enter' && e.altKey && this.activeTrigger?.trigger === '#') {
      e.preventDefault();
      e.stopImmediatePropagation();
      this.excludeTopic(input, this.plainTopic(input, this.activeTrigger));
      return;
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopImmediatePropagation();
      this.close();
      return;
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      e.stopImmediatePropagation();
      if (this.renderedItems.length) {
        this.selectedIndex = (this.selectedIndex + 1) % this.renderedItems.length;
        this.syncSelectedRow();
      }
      return;
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      e.stopImmediatePropagation();
      if (this.renderedItems.length) {
        this.selectedIndex =
          (this.selectedIndex - 1 + this.renderedItems.length) % this.renderedItems.length;
        this.syncSelectedRow();
      }
      return;
    }
    if ((e.key === 'Enter' && !e.shiftKey) || e.key === 'Tab') {
      if (this.renderedItems.length > 0) {
        e.preventDefault();
        e.stopImmediatePropagation();
        const item = this.renderedItems[this.selectedIndex] || this.renderedItems[0];
        if (item) this.applySelection(input, item);
      }
    }
  }

  private async loadAtItems(input: HTMLTextAreaElement, query: string): Promise<MentionItem[]> {
    const state = this.attached.get(input);
    if (!state) return [];
    const ag = state.options.getAgent();
    const wsPath =
      state.options.getWorkspacePath?.() || ag?.codeWorkspacePath || ag?.workspacePath || '';
    const api = this.getApi();
    const now = Date.now();
    const all: MentionItem[] = [];

    // 1. Context shortcuts (always instant)
    all.push(
      {
        id: 'ctx:workspace',
        kind: 'context',
        category: 'context',
        label: i18nT('v3.bridge.8ea79fb9'),
        insertText: i18nT('v3.bridge.8ea79fb9'),
        detail: wsPath || i18nT('core.composermentions.59be568d'),
        badge: i18nT('ui.frontend.inspectorOverview'),
        icon: 'fa-folder-tree',
        payload: { contextKey: 'workspace' },
      },
      {
        id: 'ctx:clipboard',
        kind: 'context',
        category: 'context',
        label: i18nT('core.composermentions.c4eb94d0'),
        insertText: i18nT('core.composermentions.c4eb94d0'),
        detail: i18nT('core.composermentions.858883de'),
        badge: i18nT('ui.frontend.inspectorOverview'),
        icon: 'fa-clipboard',
        payload: { contextKey: 'clipboard' },
      },
      {
        id: 'ctx:todos',
        kind: 'context',
        category: 'context',
        label: i18nT('core.composermentions.22097081'),
        insertText: i18nT('core.composermentions.22097081'),
        detail: i18nT('core.composermentions.3ee68b59', {
          p0: String((ag?.todoItems || []).length),
        }),
        badge: i18nT('ui.frontend.inspectorOverview'),
        icon: 'fa-list-check',
        payload: { contextKey: 'todos' },
      },
    );

    // 2. Workspace files & directories (cached 10s per workspace)
    if (wsPath) {
      let fileItems: MentionItem[] = [];
      const cached = this.cachedFiles.get(wsPath);
      if (cached && now - cached.ts < 10_000) {
        fileItems = cached.items;
      } else {
        let treeText = ag?.cachedWorkspaceTree || '';
        if (!treeText && typeof api.workspaceGetFileTree === 'function') {
          const res = await api.workspaceGetFileTree(wsPath).catch(() => null);
          if (res?.ok && typeof res.tree === 'string') treeText = res.tree;
        }
        fileItems = parseWorkspaceTreePaths(treeText, 250).map((entry) => ({
          id: `${entry.isDir ? 'dir' : 'file'}:${entry.path}`,
          kind: entry.isDir ? 'dir' : 'file',
          category: 'file',
          label: entry.name,
          insertText: entry.path,
          detail: entry.path,
          badge: entry.isDir
            ? i18nT('core.composermentions.41e5243e')
            : i18nT('ui.attachments.file'),
          icon: entry.isDir ? 'fa-folder' : 'fa-file-code',
          payload: { path: entry.path, isDir: entry.isDir },
        }));
        this.cachedFiles.set(wsPath, { ts: now, items: fileItems });
      }
      all.push(...fileItems);
    }

    // 3. Skills (cached 15s)
    if (now - this.cachedSkills.ts > 15_000) {
      let list: Array<{ id?: string; name: string; description?: string; content?: string }> = [];
      if (typeof api.listSkills === 'function') {
        const res = await api.listSkills().catch(() => null);
        if (Array.isArray(res)) list = res;
      }
      if (!list.length && Array.isArray(ag?.skillsCatalog)) {
        list = ag.skillsCatalog;
      }
      this.cachedSkills = {
        ts: now,
        items: list
          .filter((s) => s && s.name)
          .map((s) => ({
            id: `skill:${s.id || s.name}`,
            kind: 'skill' as const,
            category: 'skill' as const,
            label: s.name,
            insertText: s.name,
            detail: s.description || i18nT('core.composermentions.023b5ed3'),
            badge: i18nT('game.sanguosha.skill'),
            icon: 'fa-bolt',
            payload: { description: s.description || '', content: s.content || '' },
          })),
      };
    }
    all.push(...this.cachedSkills.items);

    // 4. Knowledge base docs (cached 15s)
    if (now - this.cachedKnowledge.ts > 15_000 && typeof api.knowledgeSearch === 'function') {
      const docs = await api.knowledgeSearch('').catch(() => []);
      this.cachedKnowledge = {
        ts: now,
        items: (Array.isArray(docs) ? docs : [])
          .filter((d) => d && (d.title || d.content))
          .slice(0, 120)
          .map((d, idx) => {
            const title = String(
              d.title || i18nT('core.composermentions.86434235', { p0: String(idx + 1) }),
            ).trim();
            return {
              id: `knowledge:${d.id || idx}`,
              kind: 'knowledge' as const,
              category: 'knowledge' as const,
              label: title,
              insertText: title,
              detail: String(d.content || '')
                .replace(/\s+/g, ' ')
                .slice(0, 80),
              badge: i18nT('ui.sidebar.knowledge'),
              icon: 'fa-book',
              payload: { content: String(d.content || '') },
            };
          }),
      };
    }
    all.push(...this.cachedKnowledge.items);

    // 5. Tools
    const tools = state.options.getTools?.() || [];
    for (const tool of tools) {
      if (!tool?.name) continue;
      all.push({
        id: `tool:${tool.name}`,
        kind: 'tool',
        category: 'tool',
        label: tool.name,
        insertText: tool.name,
        detail: String(tool.description || '').slice(0, 80),
        badge: tool.category || i18nT('ui.sidebar.tools'),
        icon: 'fa-wrench',
        payload: { description: String(tool.description || '') },
      });
    }

    return filterMentionCandidates(all, query, this.activeCategory, 36);
  }

  private async loadTopicItems(input: HTMLTextAreaElement, query: string): Promise<MentionItem[]> {
    const state = this.attached.get(input);
    const ag = state?.options.getAgent();
    const api = this.getApi();
    const now = Date.now();

    if (now - this.cachedTopics.ts > 8_000) {
      const histories =
        typeof api.historyList === 'function' ? await api.historyList().catch(() => []) : [];
      const index = buildTopicIndex(Array.isArray(histories) ? histories : []);
      const items: MentionItem[] = [];
      for (const bucket of index.topics) {
        items.push({
          id: `topic:${bucket.topic}`,
          kind: 'topic',
          category: 'topic',
          label: bucket.topic,
          insertText: bucket.topic,
          detail: i18nT('core.composermentions.a5919bd6', { p0: String(bucket.count) }),
          badge: `${bucket.count}`,
          icon: 'fa-hashtag',
        });
      }
      this.cachedTopics = { ts: now, items };
    }

    // Unsaved topics from temporary chats must not appear in another session.
    const items = [...this.cachedTopics.items];
    const seen = new Set(items.map((item) => item.label.toLowerCase()));
    for (const t of ag?.topics || []) {
      const norm = normalizeTopic(t);
      if (!norm || seen.has(norm.toLowerCase())) continue;
      seen.add(norm.toLowerCase());
      items.push({
        id: `topic:${norm}`,
        kind: 'topic',
        category: 'topic',
        label: norm,
        insertText: norm,
        detail: i18nT('core.composermentions.7666a00a'),
        badge: i18nT('ui.tui.currentSession'),
        icon: 'fa-hashtag',
      });
    }
    const q = String(query || '').trim();
    const qLower = q.toLowerCase();
    const matched = items.filter((item) => !qLower || item.label.toLowerCase().includes(qLower));
    const normalizedNew = normalizeTopic(q);
    const exactExists =
      normalizedNew &&
      items.some((item) => item.label.toLowerCase() === normalizedNew.toLowerCase());

    if (normalizedNew && !exactExists) {
      matched.unshift({
        id: `topic:new:${normalizedNew}`,
        kind: 'topic',
        category: 'topic',
        label: normalizedNew,
        insertText: normalizedNew,
        detail: i18nT('core.composermentions.c76e956e'),
        badge: i18nT('v3.ui.0cda8d1c'),
        icon: 'fa-plus',
      });
    }
    return matched.slice(0, 30);
  }

  private renderPopover(
    input: HTMLTextAreaElement,
    trigger: ComposerTrigger,
    items: MentionItem[],
  ): void {
    const pop = this.ensurePopover();
    this.positionPopover(input);

    const headerHtml =
      trigger.trigger === '@'
        ? `<div class="composer-mention-tabs">${CATEGORY_TABS.map(
            (tab) =>
              `<button type="button" class="composer-mention-tab${this.activeCategory === tab.id ? ' active' : ''}" data-cat="${tab.id}"><i class="fa-solid ${tab.icon}"></i>${tab.label}</button>`,
          ).join('')}</div>`
        : `<div class="composer-mention-header"><i class="fa-solid fa-hashtag"></i><span>${i18nT('core.composermentions.c08b0258')}</span>${
            this.plainTopic(input, trigger) ? i18nT('core.composermentions.4789e46d') : ''
          }</div>`;

    const listHtml = items.length
      ? items
          .map(
            (item, idx) => `
          <div class="composer-mention-item${idx === this.selectedIndex ? ' active' : ''}" data-idx="${idx}" role="option" aria-selected="${idx === this.selectedIndex}">
            <i class="fa-solid ${item.icon} composer-mention-item-icon"></i>
            <div class="composer-mention-item-main">
              <div class="composer-mention-item-label">${escapeHtmlBasic(trigger.trigger === '#' ? '#' + item.label : item.label)}</div>
              ${item.detail ? `<div class="composer-mention-item-detail">${escapeHtmlBasic(item.detail)}</div>` : ''}
            </div>
            ${item.badge ? `<span class="composer-mention-item-badge">${escapeHtmlBasic(item.badge)}</span>` : ''}
          </div>`,
          )
          .join('')
      : `<div class="composer-mention-empty">${
          trigger.trigger === '@'
            ? i18nT('core.composermentions.ef94820f')
            : i18nT('core.composermentions.426acc64')
        }</div>`;

    pop.innerHTML = `${headerHtml}<div class="composer-mention-list">${listHtml}</div><div class="composer-mention-footer"><span>${i18nT('core.composermentions.528869a0')}</span><span>Enter / Tab ${i18nT('core.composermentions.022bf328')}</span><span>Esc ${i18nT('ui.common.close')}</span></div>`;
    pop.classList.remove('hidden');
    const plain = pop.querySelector<HTMLButtonElement>('.topic-as-text');
    plain?.addEventListener('mousedown', (event) => event.preventDefault());
    plain?.addEventListener('click', () =>
      this.excludeTopic(input, this.plainTopic(input, trigger)),
    );

    pop.querySelectorAll<HTMLButtonElement>('.composer-mention-tab').forEach((btn) => {
      btn.addEventListener('mousedown', (e) => {
        e.preventDefault();
        this.activeCategory = (btn.dataset.cat as MentionCategory) || 'all';
        this.selectedIndex = 0;
        void this.onInputChange(input);
      });
    });

    pop.querySelectorAll<HTMLElement>('.composer-mention-item').forEach((row) => {
      row.addEventListener('mouseenter', () => {
        this.selectedIndex = Number(row.dataset.idx) || 0;
        this.syncSelectedRow();
      });
      row.addEventListener('mousedown', (e) => {
        e.preventDefault();
        const idx = Number(row.dataset.idx) || 0;
        const item = this.renderedItems[idx];
        if (item) this.applySelection(input, item);
      });
    });
  }

  private syncSelectedRow(): void {
    if (!this.popoverEl) return;
    this.popoverEl.querySelectorAll<HTMLElement>('.composer-mention-item').forEach((row, idx) => {
      const active = idx === this.selectedIndex;
      row.classList.toggle('active', active);
      row.setAttribute('aria-selected', String(active));
      if (active) row.scrollIntoView({ block: 'nearest' });
    });
  }

  private applySelection(input: HTMLTextAreaElement, item: MentionItem): void {
    const trigger = this.activeTrigger;
    const state = this.attached.get(input);
    if (!trigger || !state) return;

    const prefix = trigger.trigger;
    const inserted =
      prefix + (prefix === '@' ? formatMentionLabel(item.insertText) : item.insertText) + ' ';
    const nextValue =
      input.value.slice(0, trigger.start) + inserted + input.value.slice(trigger.end);
    const nextCaret = trigger.start + inserted.length;
    input.value = nextValue;
    try {
      input.setSelectionRange(nextCaret, nextCaret);
    } catch {
      /* ignore */
    }

    if (prefix === '@') {
      if (!state.selectedMentions.some((m) => m.id === item.id)) {
        state.selectedMentions.push(item);
        this.renderMentionBar(state);
      }
    } else if (prefix === '#') {
      this.invalidateTopicCache();
    }

    this.close();
    input.focus();
    input.dispatchEvent(new Event('input'));
  }

  private renderMentionBar(state: AttachedComposerState): void {
    const { barEl, selectedMentions, excludedTopics } = state;
    if (!selectedMentions.length && !excludedTopics.length) {
      barEl.innerHTML = '';
      barEl.classList.add('hidden');
      return;
    }
    barEl.classList.remove('hidden');
    barEl.innerHTML = selectedMentions
      .map(
        (m, idx) => `
      <span class="composer-mention-chip" title="${escapeHtmlBasic(m.detail || m.label)}">
        <i class="fa-solid ${m.icon}"></i>
        <span class="composer-mention-chip-label">@${escapeHtmlBasic(m.label)}</span>
        <button type="button" class="composer-mention-chip-remove" data-idx="${idx}" aria-label="${i18nT('core.composermentions.7213cf90')}"><i class="fa-solid fa-xmark"></i></button>
      </span>`,
      )
      .join('');
    excludedTopics.forEach((topic, index) => {
      const chip = document.createElement('span');
      chip.className = 'composer-mention-chip plain-topic-chip';
      chip.innerHTML = `<i class="fa-solid fa-font"></i><span class="composer-mention-chip-label">${i18nT('core.composermentions.1f5e634a')} #${escapeHtmlBasic(topic)}</span>
        <button type="button" title="${i18nT('core.composermentions.218c32fd')}" aria-label="${i18nT('core.composermentions.218c32fd')}" class="composer-mention-chip-remove"><i class="fa-solid fa-xmark"></i></button>`;
      chip.querySelector('button')?.addEventListener('click', () => {
        state.excludedTopics.splice(index, 1);
        this.renderMentionBar(state);
      });
      barEl.append(chip);
    });
    barEl
      .querySelectorAll<HTMLButtonElement>('.composer-mention-chip-remove[data-idx]')
      .forEach((btn) => {
        btn.addEventListener('click', () => {
          const idx = Number(btn.dataset.idx);
          if (!Number.isNaN(idx)) {
            state.selectedMentions.splice(idx, 1);
            this.renderMentionBar(state);
          }
        });
      });
  }
}
