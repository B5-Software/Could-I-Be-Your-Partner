/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
const { createHash } = require('node:crypto') as typeof import('node:crypto');
const { SessionQueryEngine } = require('@deepseek-ai/dsh-session-query');
interface PageRequest {
  limit?: number;
  cursor?: string;
  [key: string]: unknown;
}
interface SessionQueryHitRecord {
  text: string;
  [key: string]: unknown;
}
interface SessionQueryRecord {
  id?: string;
  header?: { id?: string };
  sessionId?: string;
  [key: string]: unknown;
}
interface SearchEventsRequest extends PageRequest {
  sessionId: string;
  query?: unknown;
  filters?: unknown;
}
interface SearchSessionsRequest extends PageRequest {
  query?: unknown;
  sessionFilters?: unknown;
  eventFilters?: unknown;
}
function page(items: unknown[], request: PageRequest) {
  if (request.limit !== undefined && (!Number.isSafeInteger(request.limit) || request.limit < 1))
    throw new TypeError('Invalid search page size');
  const size = Math.min(100, Math.max(1, request.limit ?? 20));
  const generation = createHash('sha256')
    .update(JSON.stringify({ ...request, cursor: undefined, items }))
    .digest('hex');
  let offset = 0;
  if (request.cursor) {
    const cursor = JSON.parse(Buffer.from(request.cursor, 'base64url').toString()) as {
      generation?: unknown;
      offset: number;
    };
    if (
      cursor.generation !== generation ||
      !Number.isSafeInteger(cursor.offset) ||
      cursor.offset < 0
    )
      throw Object.assign(new Error('Search results changed; start a new search'), {
        code: 'SESSION_QUERY_STALE_CURSOR',
      });
    offset = cursor.offset;
  }
  return {
    items: items.slice(offset, offset + size),
    ...(offset + size < items.length
      ? {
          nextCursor: Buffer.from(JSON.stringify({ generation, offset: offset + size })).toString(
            'base64url',
          ),
        }
      : {}),
  };
}
class CibypSessionQuery extends SessionQueryEngine {
  async hits(id: unknown, query: unknown, filters: unknown, signal?: AbortSignal) {
    signal?.throwIfAborted();
    const documents = (await this.filterEvents(id, [
      ...((filters as unknown[]) || []),
      { kind: 'text', text: String(query || '') },
    ])) as SessionQueryHitRecord[];
    return documents.map(({ text, ...record }) => {
      const at = text.toLocaleLowerCase().indexOf(String(query).toLocaleLowerCase());
      return { ...record, snippet: text.slice(Math.max(0, at - 80), Math.max(0, at - 80) + 320) };
    });
  }
  async searchEvents(request: SearchEventsRequest, exec: { signal?: AbortSignal } = {}) {
    const hits = await this.hits(request.sessionId, request.query, request.filters, exec.signal);
    const observation = await this.observeSession(request.sessionId, { signal: exec.signal });
    try {
      return { ...page(hits, request), session: structuredClone(observation.header) };
    } finally {
      observation[Symbol.dispose]();
    }
  }
  async searchSessions(request: SearchSessionsRequest, exec: { signal?: AbortSignal } = {}) {
    const sessions = (await this.filterSessions(
        (request.sessionFilters as unknown[]) || [],
        exec.signal,
      )) as SessionQueryRecord[],
      items: Array<Record<string, unknown>> = [];
    for (const record of sessions) {
      exec.signal?.throwIfAborted();
      const hits = await this.hits(
        record.id || record.header?.id || record.sessionId,
        request.query,
        request.eventFilters,
        exec.signal,
      );
      if (hits.length) items.push({ ...record, bestMatch: hits[0] });
    }
    return page(items, request);
  }
}
export = { CibypSessionQuery };
