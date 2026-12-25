/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
const fs = require('node:fs') as typeof import('node:fs');
const path = require('node:path') as typeof import('node:path');
const { createHash } = require('node:crypto') as typeof import('node:crypto');
interface ResearchResultRow {
  url?: unknown;
  [key: string]: unknown;
}
interface ResearchErrorItem {
  engine?: unknown;
  error?: string;
  httpStatus?: number | null;
}
interface ResearchResult {
  ok?: boolean;
  url?: unknown;
  results?: ResearchResultRow[];
  errors?: ResearchErrorItem[];
  content?: unknown;
  publishedAtReported?: unknown;
  untrusted?: boolean;
  offset?: number;
  truncated?: boolean;
  title?: unknown;
  query?: unknown;
  retrievedAt?: unknown;
  totalChars?: number;
  completeDocument?: boolean;
  excludedNonPublicUrls?: number;
  ref?: unknown;
  expiresInSeconds?: unknown;
  cached?: unknown;
  [key: string]: unknown;
}
interface ResearchSnapshot {
  content?: string;
  offset?: number;
  totalChars?: number;
  completeDocument?: boolean;
  [key: string]: unknown;
}
interface WebResearchInstance {
  search(input: Record<string, unknown>): Promise<ResearchResult>;
  read(input: Record<string, unknown>): Promise<ResearchResult>;
}
interface WebResearchModule {
  WebResearch: new (options: {
    getSettings: () => unknown;
    transport?: unknown;
    bingSearch: (query: string) => Promise<unknown>;
  }) => WebResearchInstance;
  bingHttpSearch: (query: string) => Promise<unknown>;
  publicNewsUrl: (value: unknown) => string;
}
interface ResearchEvidenceRow {
  evidenceId: string;
  kind?: unknown;
  title?: unknown;
  url?: unknown;
  retrievedAt?: unknown;
  publishedAtReported?: unknown;
  completeDocument?: unknown;
  sourceOffset?: unknown;
  [key: string]: unknown;
}
interface WorkspaceState {
  research?: ResearchEvidenceRow[];
  [key: string]: unknown;
}
interface ResearchService {
  directory: string;
  runtime?: { getSettings?: () => unknown };
  workspace(id: string, state?: unknown): WorkspaceState;
  writeResearch(file: string, value: unknown): void;
  mutate(fn: (state: unknown) => void): unknown;
  [key: string]: unknown;
}
interface ResearchInput {
  id: string;
  url?: unknown;
  ref?: unknown;
  evidenceId?: unknown;
  query?: unknown;
  offset?: number;
  maxChars?: number;
  numResults?: number;
  snippetChars?: number;
  [key: string]: unknown;
}
const { WebResearch, bingHttpSearch, publicNewsUrl } =
  require('../web-research') as WebResearchModule;
const digest = (value: unknown): string =>
  createHash('sha256')
    .update(JSON.stringify(value) as string)
    .digest('hex');

class QuantResearch {
  declare service: ResearchService;
  declare getSettings: () => unknown;
  declare settings: Record<string, unknown>;
  declare web: WebResearchInstance;
  constructor(
    service: ResearchService,
    {
      getSettings,
      transport,
      bingSearch = bingHttpSearch,
    }: {
      getSettings?: () => unknown;
      transport?: unknown;
      bingSearch?: (query: string) => Promise<unknown>;
    } = {},
  ) {
    this.service = service;
    this.getSettings = getSettings || (() => service.runtime?.getSettings?.() || {});
    this.settings = {};
    // Host-only HTTP: no VM, browser automation, wallet credentials or cookies.
    this.web = new WebResearch({ getSettings: () => this.settings, transport, bingSearch });
  }
  async request(action: string, input: ResearchInput): Promise<ResearchResult> {
    const service = this.service;
    service.workspace(input.id);
    if (
      action === 'read' &&
      ['url', 'ref', 'evidenceId'].filter((key) => Boolean(input[key])).length !== 1
    )
      throw new Error('NEWS_SOURCE_REQUIRED_OR_AMBIGUOUS');
    if (action === 'read' && input.evidenceId) return this.readEvidence(input);
    let result: ResearchResult;
    if (action === 'search') {
      if (
        !input.ref &&
        (typeof input.query !== 'string' || !input.query.trim() || input.query.length > 4000)
      )
        throw new Error('NEWS_QUERY_REQUIRED');
      const settings = (await this.getSettings()) as Record<string, unknown> | null | undefined;
      this.settings = { webResearch: settings?.webResearch || {} };
      result = await this.web.search({
        ...input,
        numResults: input.numResults ?? 6,
        snippetChars: input.snippetChars ?? 400,
      });
      const rows = result.results || [];
      result.results = rows.filter((row) => {
        try {
          publicNewsUrl(row.url);
          return true;
        } catch {
          return false;
        }
      });
      result.excludedNonPublicUrls = rows.length - result.results.length;
      if (result.excludedNonPublicUrls && result.content) delete result.content;
      // A provider error can echo its authentication details. Keep credentials
      // and raw transport errors out of both the model and research history.
      result.errors = (result.errors || []).map((item) => {
        const httpStatus = Number(/^HTTP (\d{3})$/.exec(item.error || '')?.[1]) || null;
        return {
          engine: item.engine,
          httpStatus,
          error:
            httpStatus === 429
              ? 'SEARCH_RATE_LIMITED'
              : [401, 403].includes(httpStatus!)
                ? 'SEARCH_AUTH_REQUIRED'
                : 'SEARCH_PROVIDER_UNAVAILABLE',
        };
      });
      if (result.ok && !result.results.length) result.ok = false;
    } else if (action === 'read') {
      if (!input.ref) publicNewsUrl(input.url);
      result = await this.web.read({
        ...input,
        format: 'markdown',
        publicOnly: true,
        maxChars: input.maxChars ?? 5000,
      });
      publicNewsUrl(result.url);
      result.publishedAtReported ??= null;
    } else throw new Error('UNKNOWN_RESEARCH_ACTION');
    result.untrusted = true;
    if (!result.ok) return result;
    const { ref: _ref, expiresInSeconds: _expiry, cached: _cached, ...snapshot } = result;
    snapshot.kind = action === 'search' ? 'search' : 'article';
    snapshot.completeDocument = action === 'read' && snapshot.offset === 0 && !snapshot.truncated;
    const evidenceId = digest(snapshot);
    const file = this.file(input.id, evidenceId);
    if (!fs.existsSync(file)) service.writeResearch(file, snapshot);
    await service.mutate((state) => {
      const workspace = service.workspace(input.id, state);
      workspace.research ||= [];
      if (!workspace.research.some((row) => row.evidenceId === evidenceId))
        workspace.research.push({
          evidenceId,
          kind: snapshot.kind,
          title: snapshot.title || snapshot.query || '',
          url: snapshot.url || null,
          retrievedAt: snapshot.retrievedAt,
          publishedAtReported: snapshot.publishedAtReported || null,
          completeDocument: snapshot.completeDocument,
          sourceOffset: snapshot.offset || 0,
        });
    });
    return { ...result, evidenceId, completeDocument: snapshot.completeDocument };
  }
  file(id: string, evidenceId: unknown): string {
    if (typeof evidenceId !== 'string' || !/^[a-f0-9]{64}$/.test(evidenceId))
      throw new Error('INVALID_EVIDENCE_ID');
    return path.join(this.service.directory, 'research', id, evidenceId + '.json');
  }
  readEvidence(input: ResearchInput) {
    const workspace = this.service.workspace(input.id);
    if (!workspace.research?.some((row) => row.evidenceId === input.evidenceId))
      throw new Error('EVIDENCE_NOT_FOUND');
    const snapshot = JSON.parse(
      fs.readFileSync(this.file(input.id, input.evidenceId), 'utf8'),
    ) as ResearchSnapshot;
    if (digest(snapshot) !== input.evidenceId) throw new Error('EVIDENCE_HASH_MISMATCH');
    const content = snapshot.content || '',
      offset = input.offset ?? 0,
      maxChars = input.maxChars ?? 5000;
    if (
      !Number.isSafeInteger(offset) ||
      offset < 0 ||
      !Number.isSafeInteger(maxChars) ||
      maxChars < 0 ||
      maxChars > 1000000
    )
      throw new Error('INVALID_PAGINATION');
    const end = maxChars === 0 ? content.length : Math.min(content.length, offset + maxChars);
    return {
      ...snapshot,
      evidenceId: input.evidenceId,
      archived: true,
      archiveCompleteDocument: snapshot.completeDocument,
      completeDocument: snapshot.completeDocument && offset === 0 && end === content.length,
      sourceOffset: snapshot.offset,
      sourceTotalChars: snapshot.totalChars,
      content: content.slice(offset, end),
      offset,
      totalChars: content.length,
      nextOffset: end < content.length ? end : null,
      truncated: end < content.length,
    };
  }
}
export { QuantResearch };
