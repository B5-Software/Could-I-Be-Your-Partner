/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
const path = require('node:path') as typeof import('node:path');
const { pathToFileURL } = require('node:url') as typeof import('node:url');
const { Lsp } = require('@deepseek-ai/dsh-lsp');
interface LspRange {
  start: { line: number; column: number };
  end: { line: number; column: number };
}
interface LspItem {
  contents?: unknown[];
  uri?: unknown;
  range?: LspRange;
  [key: string]: unknown;
}
interface LanguageResult {
  ok?: boolean;
  error?: string;
  items?: LspItem[];
}
interface LanguageRequest {
  operation: string;
  filePath?: string;
  position: { line: number; character: number };
  workspaceRoot: string;
}
interface LanguageOptions {
  invoke?: (
    channel: string,
    payload: Record<string, unknown>,
    workspaceRoot: string,
  ) => Promise<LanguageResult>;
}
function range(value: LspRange | null | undefined) {
  return (
    value && {
      start: { line: value.start.line - 1, character: value.start.column - 1 },
      end: { line: value.end.line - 1, character: value.end.column - 1 },
    }
  );
}
class CibypLanguage extends Lsp {
  declare options: LanguageOptions;
  constructor(ctx: unknown, options: LanguageOptions) {
    super(ctx);
    this.options = options;
  }
  async query(request: LanguageRequest, signal?: AbortSignal) {
    try {
      return await super.query(request, signal);
    } catch (error) {
      if ((error as { code?: unknown }).code !== 'LSP_UNAVAILABLE' || !this.options.invoke)
        throw error;
    }
    signal?.throwIfAborted();
    const actions: Record<string, string | undefined> = {
      goToDefinition: 'definition',
      findReferences: 'references',
      goToImplementation: 'implementation',
      hover: 'hover',
    };
    const action = actions[request.operation];
    if (!action) throw new Error('Unsupported language operation');
    const result = await this.options.invoke!(
      'codeoss:language',
      {
        action,
        path: request.filePath,
        line: request.position.line + 1,
        column: request.position.character + 1,
      },
      request.workspaceRoot,
    );
    signal?.throwIfAborted();
    if (result.ok === false) throw new Error(result.error);
    const items = result.items || [];
    return action === 'hover'
      ? {
          kind: 'hover',
          hover: items.length
            ? {
                contents: items.flatMap((item) => item.contents || []).join('\n\n'),
                ...(items[0].range ? { range: range(items[0].range) } : {}),
              }
            : null,
        }
      : {
          kind: 'locations',
          locations: items.map((item) => ({ uri: item.uri, range: range(item.range) })),
          resolvedWorkspaceUri: pathToFileURL(path.resolve(request.workspaceRoot)).href,
        };
  }
}
export = { CibypLanguage };
