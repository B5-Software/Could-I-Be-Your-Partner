/* SPDX-License-Identifier: GPL-3.0-or-later */
(function (root: Record<string, unknown>) {
  'use strict';
  type JsonRecord = Record<string, unknown>;
  const text = (value: unknown): string => (typeof value === 'string' ? value : '');
  const join = (values: unknown[]): string =>
    values
      .filter((value): value is string => typeof value === 'string' && value.length > 0)
      .join('\n\n');
  const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
  function readable(full: string, summary: string): { reasoning: string; reasoningKind: string } {
    return {
      reasoning:
        join([full, summary && summary !== full ? summary : '']) ||
        (() => {
          // Keep join([full, summary]) semantics when both are empty.
          return '';
        })(),
      reasoningKind: full ? (summary && summary !== full ? 'mixed' : 'full') : 'summary',
    };
  }
  function responses(items?: unknown[]): Record<string, unknown> {
    const blocks = (items || []).filter(
      (item): item is JsonRecord =>
        !!item && typeof item === 'object' && (item as JsonRecord).type === 'reasoning',
    );
    const summary = join(
      blocks.map((item) =>
        join(
          (Array.isArray(item.summary) ? item.summary : [])
            .filter(
              (b: unknown) =>
                !!b &&
                typeof b === 'object' &&
                (!(b as JsonRecord).type || (b as JsonRecord).type === 'summary_text'),
            )
            .map((b) => text((b as JsonRecord).text)),
        ),
      ),
    );
    const full = join(
      blocks.map(
        (item) =>
          join(
            (Array.isArray(item.content) ? item.content : [])
              .filter(
                (b: unknown) =>
                  !!b && typeof b === 'object' && (b as JsonRecord).type === 'reasoning_text',
              )
              .map((b) => text((b as JsonRecord).text)),
          ) || text(item.text),
      ),
    );
    return {
      ...readable(full, summary),
      ...(blocks.length
        ? { providerReasoning: { transport: 'responses', items: clone(blocks) } }
        : {}),
    };
  }
  function anthropic(items?: unknown[], model?: string): Record<string, unknown> {
    const blocks = (items || []).filter(
      (item): item is JsonRecord =>
        !!item &&
        typeof item === 'object' &&
        ['thinking', 'redacted_thinking'].includes(String((item as JsonRecord).type)),
    );
    // .thinking is the provider's readable text (possibly summarized). The
    // signature and redacted .data are opaque protocol state, never UI text.
    return {
      reasoning: join(blocks.filter((b) => b.type === 'thinking').map((b) => text(b.thinking))),
      reasoningKind: /^claude-(?:opus|sonnet|haiku|fable|mythos)-(?:[4-9]|preview)/i.test(
        model || '',
      )
        ? 'summary'
        : 'provider',
      ...(blocks.length
        ? { providerReasoning: { transport: 'anthropic', items: clone(blocks) } }
        : {}),
    };
  }
  function openai(message?: JsonRecord): Record<string, unknown> {
    const details = Array.isArray(message?.reasoning_details)
      ? (message?.reasoning_details as unknown[])
      : [];
    const full =
      text(message?.reasoning_content) ||
      text(message?.reasoning) ||
      join(
        details
          .filter(
            (b): b is JsonRecord =>
              !!b && typeof b === 'object' && (b as JsonRecord).type === 'reasoning.text',
          )
          .map((b) => text(b.text)),
      );
    const summary =
      text(message?.reasoning_summary) ||
      join(
        details
          .filter(
            (b): b is JsonRecord =>
              !!b && typeof b === 'object' && (b as JsonRecord).type === 'reasoning.summary',
          )
          .map((b) => text(b.summary)),
      );
    return {
      ...readable(full, summary),
      ...(details.length
        ? { providerReasoning: { transport: 'openai', items: clone(details) } }
        : {}),
    };
  }
  function presentation(message?: JsonRecord): { reasoning: string; reasoningKind: string } {
    return {
      reasoning:
        text(message?.reasoning) ||
        text(message?.reasoning_content) ||
        text(message?.reasoning_summary),
      reasoningKind: (message?.reasoningKind as string) || 'provider',
    };
  }
  function label(kind: string, translate?: (key: string, fallback: string) => string): string {
    const summary = kind === 'summary';
    return translate
      ? translate(
          summary ? 'ui.reasoning.summary' : 'ui.reasoning.text',
          summary ? '推理摘要' : '推理内容',
        )
      : summary
        ? 'Reasoning summary'
        : 'Reasoning';
  }
  // Only the persisted/exported copy is stripped. The live protocol context
  // must retain signatures through a tool round even when retention is off.
  function retention(value: unknown, enabled: boolean): unknown {
    if (Array.isArray(value)) return value.map((item) => retention(item, enabled));
    if (!value || typeof value !== 'object') return value;
    const out: JsonRecord = {};
    for (const [key, item] of Object.entries(value as JsonRecord)) {
      if (['__proto__', 'constructor', 'prototype'].includes(key)) continue;
      if (
        !enabled &&
        ['providerReasoning', 'reasoning_details', 'encrypted_content', 'signature'].includes(key)
      )
        continue;
      if (!enabled && (value as JsonRecord).type === 'redacted_thinking' && key === 'data')
        continue;
      out[key] = retention(item, enabled);
    }
    return out;
  }
  function markdown(message?: JsonRecord): string {
    const display = presentation(message);
    const lines: string[] = display.reasoning
      ? ['### ' + label(display.reasoningKind), '', display.reasoning, '']
      : [];
    if (message?.providerReasoning) {
      const payload = JSON.stringify(message.providerReasoning, null, 2);
      const fences = (payload.match(/`+/g) || []).reduce((n, v) => Math.max(n, v.length + 1), 3);
      const fence = '`'.repeat(fences);
      lines.push(
        '<details><summary>Encrypted reasoning / opaque provider state</summary>',
        '',
        fence + 'json',
        payload,
        fence,
        '',
        '</details>',
        '',
      );
    }
    return lines.join('\n');
  }
  const api = { responses, anthropic, openai, presentation, label, retention, markdown };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.ReasoningData = api;
})(globalThis as Record<string, unknown>);
