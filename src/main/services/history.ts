/* SPDX-License-Identifier: GPL-3.0-or-later; Copyright (c) 2026 B5-Software */
'use strict';
const { t: _t } = require('../../shared/i18n.cjs') as {
  t(key: string, second?: unknown, third?: unknown): string;
};

const { dataPath } = require('../core/data-path') as {
  dataPath(directory: string, id: unknown, suffix?: string): string;
};
const { extractConversationTopics, mergeTopics, normalizeTopic } =
  require('../../shared/topics') as {
    extractConversationTopics(conversation: unknown): string[];
    mergeTopics(...lists: unknown[]): string[];
    normalizeTopic(raw: unknown): string;
  };

type JsonRecord = Record<string, unknown>;

interface HistoryFs {
  mkdirSync(path: string, options?: { recursive?: boolean }): unknown;
  readdirSync(path: string): string[];
  readFileSync(path: string): Buffer;
  readFileSync(path: string, encoding: string): string;
  writeFileSync(path: string, data: Buffer, options?: unknown): void;
  existsSync(path: string): boolean;
  statSync(path: string): { size: number };
  copyFileSync(src: string, dest: string): void;
  rmSync(path: string, options?: { recursive?: boolean; force?: boolean }): void;
  lstatSync(path: string): { isFile(): boolean };
  promises: { readFile(path: string, encoding: string): Promise<string> };
}

interface PathModule {
  join(...parts: string[]): string;
  dirname(p: string): string;
  basename(p: string, ext?: string): string;
  extname(p: string): string;
}

interface HistorySettings {
  runtime?: { location?: string; [key: string]: unknown };
  performance?: { historyV2Migrated?: boolean; [key: string]: unknown };
  llm?: { preserveEncryptedReasoning?: boolean; [key: string]: unknown };
  codeMode?: { lastWorkspace?: string | null; [key: string]: unknown };
  [key: string]: unknown;
}

interface IpcMainLike {
  handle(channel: string, listener: (...args: never[]) => unknown): unknown;
}

interface HistoryServiceOptions {
  path: PathModule;
  imagesDir: string;
  dataDir: string;
  loadJSON: (file: string, fallback: unknown) => JsonRecord | null;
  getSettings: () => HistorySettings;
  fs: HistoryFs;
  saveJSON: (file: string, data: unknown, pretty?: boolean) => void;
  historyDir: string;
  babeHistoryDir: string;
  scheduleSettingsPersist: () => void;
  ipcMain: IpcMainLike;
  getCodeHistoryDir: (workspacePath: unknown) => string | null | undefined;
}

interface HistoryMeta {
  id: string;
  title: string;
  createdAt?: unknown;
  updatedAt?: unknown;
  messageCount: number;
  mode: string;
  status: string;
  lastError: unknown;
  usage: unknown;
  finishedAt: unknown;
  workingMs: number;
  topics: string[];
  topicsManual: boolean;
  runtimeLocation?: string;
  [key: string]: unknown;
}

type MetaBuilder = (
  id: string,
  data: JsonRecord,
  filePath: string,
) => HistoryMeta | null | undefined;

interface ConversationRecord {
  id?: unknown;
  messages?: unknown;
  workingContext?: { entries?: unknown[]; [key: string]: unknown } | null;
  [key: string]: unknown;
}

interface SearchSnippet {
  pre: string;
  hit: string;
  post: string;
}

interface SearchMatch {
  id: unknown;
  title: unknown;
  updatedAt: unknown;
  messageCount: number;
  workspacePath: unknown;
  affection: unknown;
  topics: string[];
  snippets: SearchSnippet[];
  snippetTotal: number;
}

interface SearchOptions {
  mode?: unknown;
  field?: unknown;
  query?: unknown;
  topic?: unknown;
  offset?: unknown;
  limit?: unknown;
  taggedOnly?: unknown;
  workspacePath?: unknown;
}

function createHistoryService({
  path,
  imagesDir,
  dataDir,
  loadJSON,
  getSettings,
  fs,
  saveJSON,
  historyDir,
  babeHistoryDir,
  scheduleSettingsPersist,
  ipcMain,
  getCodeHistoryDir,
}: HistoryServiceOptions) {
  // ---- IPC: Chat History ----
  // ---- 历史保存防抖队列 ----
  // agentLoop 每轮迭代都会全量保存历史（1~2 次），一次对话可达数十次。
  // 防抖合并：仅保留最后一次数据写盘（紧凑 JSON），大幅降低 JSON 序列化
  // 与磁盘 I/O 的峰值压力；退出前 flush 保证数据不丢失。
  // ---- History v2：图片外置 + 元数据索引 ----
  // 1) 会话消息里的 base64 图片（image_url part）落盘到 images/history/<id>/，历史 JSON 只存文件引用；
  //    恢复会话（用于上下文/LLM 请求）时再 rehydrate 回 data URL。
  // 2) 列表元数据维护在 *-index.json，history:list/code:listHistory 不再解析全部历史文件。
  const historyImagesDir = path.join(imagesDir, 'history');
  const HISTORY_INDEX_VERSION = 3;

  function _historyIndexFile(kind: string, dir: string): string {
    if (kind === 'chat') return path.join(dataDir, 'history-index.json');
    if (kind === 'babe') return path.join(dataDir, 'babe-history-index.json');
    return path.join(dir, 'index.json');
  }

  function _loadHistoryIndex(indexFile: string): Record<string, HistoryMeta> | null {
    const data = loadJSON(indexFile, null);
    if (
      data &&
      data.version === HISTORY_INDEX_VERSION &&
      data.entries &&
      typeof data.entries === 'object'
    ) {
      return data.entries as Record<string, HistoryMeta>;
    }
    return null;
  }

  function _saveHistoryIndex(
    indexFile: string,
    entries: Record<string, HistoryMeta> | null | undefined,
  ): void {
    // 统一记录运行位置：跨模式继续会话时做同步护栏（见 code:loadHistory）
    try {
      const loc =
        (getSettings().runtime && (getSettings().runtime as { location?: string }).location) ===
        'vm'
          ? 'vm'
          : 'host';
      if (entries && typeof entries === 'object') {
        for (const k of Object.keys(entries)) {
          if (entries[k] && typeof entries[k] === 'object') entries[k].runtimeLocation = loc;
        }
      }
    } catch {
      /* ignore */
    }

    try {
      fs.mkdirSync(path.dirname(indexFile), { recursive: true });
      saveJSON(indexFile, { version: HISTORY_INDEX_VERSION, entries }, false);
    } catch {
      /* ignore */
    }
  }

  function _historyJsonFiles(dir: string, indexFile: string | null): string[] {
    try {
      const indexName = indexFile ? path.basename(indexFile) : '';
      return fs.readdirSync(dir).filter((f) => f.endsWith('.json') && f !== indexName);
    } catch {
      return [];
    }
  }

  function _rebuildHistoryIndex(
    dir: string,
    indexFile: string,
    metaBuilder: MetaBuilder,
  ): Record<string, HistoryMeta> {
    const entries: Record<string, HistoryMeta> = {};
    for (const f of _historyJsonFiles(dir, indexFile)) {
      try {
        const filePath = path.join(dir, f);
        const data = JSON.parse(fs.readFileSync(filePath, 'utf8')) as JsonRecord;
        const meta = metaBuilder(f.replace(/\.json$/, ''), data, filePath);
        if (meta) entries[meta.id] = meta;
      } catch {
        /* 单个损坏文件跳过 */
      }
    }
    _saveHistoryIndex(indexFile, entries);
    return entries;
  }

  function _getHistoryIndex(
    dir: string,
    indexFile: string,
    metaBuilder: MetaBuilder,
  ): Record<string, HistoryMeta> {
    let entries = _loadHistoryIndex(indexFile);
    const fileCount = _historyJsonFiles(dir, indexFile).length;
    if (
      !entries ||
      Object.keys(entries).length !== fileCount ||
      (metaBuilder === _chatHistoryMeta &&
        Object.values(entries).some((entry) => !Array.isArray(entry?.topics)))
    ) {
      entries = _rebuildHistoryIndex(dir, indexFile, metaBuilder);
    }
    return entries;
  }

  function _putHistoryIndexEntry(indexFile: string, id: string, meta: HistoryMeta): void {
    const entries: Record<string, HistoryMeta> = _loadHistoryIndex(indexFile) || {};
    entries[id] = meta;
    _saveHistoryIndex(indexFile, entries);
  }

  function _removeHistoryIndexEntry(indexFile: string, id: string): void {
    const entries = _loadHistoryIndex(indexFile);
    if (!entries) return;
    delete entries[id];
    _saveHistoryIndex(indexFile, entries);
  }

  function _historyImageExt(mime: string): string {
    if (mime === 'image/jpeg') return 'jpg';
    if (mime === 'image/png') return 'png';
    if (mime === 'image/webp') return 'webp';
    if (mime === 'image/gif') return 'gif';
    return 'bin';
  }

  function _externalizeHistoryImages(conversation: unknown): unknown {
    if (!conversation || !Array.isArray((conversation as ConversationRecord).messages))
      return conversation;
    const conv = conversation as ConversationRecord;
    const dir = dataPath(historyImagesDir, String(conv.id || 'unknown'));
    const { createHash } = require('node:crypto') as typeof import('node:crypto');
    const { pathToFileURL } = require('node:url') as typeof import('node:url');
    const saved = new Map<string, { url: string; _cibypHistoryFile: boolean; mime: string }>();
    function externalize(msg: unknown): unknown {
      if (!Array.isArray((msg as { content?: unknown } | null | undefined)?.content)) return msg;
      const message = msg as { content: unknown[]; [key: string]: unknown };
      const content = message.content.map((part) => {
        const p = part as
          { image_url?: { url?: unknown; [key: string]: unknown } } | null | undefined;
        const url = p && p.image_url && p.image_url.url;
        if (typeof url !== 'string' || !url.startsWith('data:')) return part;
        try {
          let ref = saved.get(url);
          if (!ref) {
            const m = /^data:(image\/[^;,]+);base64,(.*)$/s.exec(url);
            if (!m) return part;
            const digest = createHash('sha256').update(url).digest('hex');
            const file = path.join(dir, 'img-' + digest + '.' + _historyImageExt(m[1]));
            fs.mkdirSync(dir, { recursive: true });
            if (!fs.existsSync(file)) fs.writeFileSync(file, Buffer.from(m[2], 'base64'));
            ref = { url: pathToFileURL(file).href, _cibypHistoryFile: true, mime: m[1] };
            saved.set(url, ref);
          }
          return { ...p, image_url: { ...(p!.image_url || {}), ...ref } };
        } catch {
          return part;
        }
      });
      return { ...message, content };
    }
    const snapshot: ConversationRecord = {
      ...conv,
      messages: (conv.messages as unknown[]).map(externalize),
    };
    if (Array.isArray(conv.workingContext?.entries))
      snapshot.workingContext = {
        ...conv.workingContext,
        entries: conv.workingContext!.entries.map((entry) => {
          const e = entry as { message?: unknown } | null | undefined;
          return e?.message ? { ...e, message: externalize(e.message) } : entry;
        }),
      };
    return snapshot;
  }

  function _rehydrateHistoryImages(conversation: unknown, file?: string | null): unknown {
    if (file) conversation = require('./history-context').load(fs, file, conversation);
    if (!conversation || !Array.isArray((conversation as ConversationRecord).messages))
      return conversation;
    const conv = conversation as ConversationRecord;
    const { fileURLToPath } = require('url') as typeof import('node:url');
    const dir = dataPath(historyImagesDir, String(conv.id || 'unknown'));
    for (const msg of [
      ...(conv.messages as unknown[]),
      ...((conv.workingContext?.entries || []) as unknown[])
        .map((entry) => (entry as { message?: unknown }).message)
        .filter(Boolean),
    ]) {
      const m = msg as { content?: unknown } | null | undefined;
      if (!Array.isArray(m && m.content)) continue;
      const message = msg as { content: unknown[]; [key: string]: unknown };
      for (const part of message.content) {
        const partRecord = part as {
          image_url?: { _cibypHistoryFile?: unknown; url?: unknown; mime?: unknown };
        } & Record<string, unknown>;
        const iu = partRecord && partRecord.image_url;
        if (!iu || !iu._cibypHistoryFile || typeof iu.url !== 'string') continue;
        try {
          let p = fileURLToPath(iu.url);
          if (path.dirname(p) !== dir) {
            const base = path.basename(p);
            const fallback = /^img-[a-f0-9]+\.[a-z0-9]+$/i.test(base) ? path.join(dir, base) : '';
            if (fallback && fs.existsSync(fallback) && fs.lstatSync(fallback).isFile())
              p = fallback;
            else continue;
          }
          if (!fs.existsSync(p) || !fs.lstatSync(p).isFile()) continue;
          const ext = path.extname(p).slice(1).toLowerCase();
          const mime =
            ext === 'jpg'
              ? 'image/jpeg'
              : ext === 'png'
                ? 'image/png'
                : ext === 'webp'
                  ? 'image/webp'
                  : ext === 'gif'
                    ? 'image/gif'
                    : 'application/octet-stream';
          partRecord.image_url = {
            url:
              'data:' +
              (typeof iu.mime === 'string' && /^image\/[\w.+-]+$/.test(iu.mime) ? iu.mime : mime) +
              ';base64,' +
              fs.readFileSync(p).toString('base64'),
          };
        } catch {
          /* ignore */
        }
      }
    }
    return conversation;
  }

  function _deleteHistoryImages(conversationId: unknown): void {
    try {
      fs.rmSync(dataPath(historyImagesDir, String(conversationId)), {
        recursive: true,
        force: true,
      });
    } catch {
      /* ignore */
    }
  }

  // 一次性迁移：把现存历史里的 base64 图片外置（备份原目录，只执行一次）
  async function migrateHistoryV2(): Promise<void> {
    if (getSettings().performance?.historyV2Migrated) return;
    try {
      const jobs = [
        { dir: historyDir, indexFile: _historyIndexFile('chat', historyDir) },
        {
          dir: babeHistoryDir,
          indexFile: _historyIndexFile('babe', babeHistoryDir),
        },
      ];
      // 迁移前整目录备份一次（只备份 >1MB 的文件以控制磁盘占用）
      const backupRoot = path.join(dataDir, 'history-v1-backup');
      try {
        fs.mkdirSync(backupRoot, { recursive: true });
      } catch {
        /* ignore */
      }
      let migrated = 0;
      for (const { dir, indexFile } of jobs) {
        const files = _historyJsonFiles(dir, indexFile);
        for (let i = 0; i < files.length; i++) {
          if (i % 5 === 0) await new Promise<void>((r) => setImmediate(r as () => void));
          const filePath = path.join(dir, files[i]);
          try {
            if (fs.statSync(filePath).size < 256 * 1024) continue;
            const raw = fs.readFileSync(filePath, 'utf8');
            if (!raw.includes('"data:')) continue;
            const data = _externalizeHistoryImages(JSON.parse(raw));
            try {
              fs.copyFileSync(filePath, path.join(backupRoot, path.basename(dir) + '-' + files[i]));
            } catch {
              /* ignore */
            }
            saveJSON(filePath, data, false);
            migrated++;
          } catch {
            /* 单个失败不影响其余 */
          }
        }
      }
      getSettings().performance = getSettings().performance || {};
      getSettings().performance!.historyV2Migrated = true;
      scheduleSettingsPersist();
      if (migrated > 0)
        console.log(`[history] v2 migration externalized images in ${migrated} file(s)`);
    } catch (e) {
      console.warn('[history] v2 migration failed:', e && (e as { message?: unknown }).message);
    }
  }

  const pendingHistorySaves = new Map<
    string,
    { timer: ReturnType<typeof setTimeout>; data: unknown }
  >(); // filePath -> { timer, data }
  const HISTORY_SAVE_DEBOUNCE_MS = 1200;

  function commitHistory(filePath: string, data: unknown): void {
    require('./history-context').commit(
      fs,
      filePath,
      data,
      getSettings().llm?.preserveEncryptedReasoning === true,
    );
  }

  function queueHistorySave(
    _key: string,
    filePath: string,
    data: unknown,
    options: { immediate?: unknown } = {},
  ): void {
    // File identity includes the Code workspace. Two projects may reuse an ID.
    const existing = pendingHistorySaves.get(filePath);
    if (options.immediate === true) {
      // A failed strict write must leave the previous pending save intact.
      commitHistory(filePath, data);
      if (existing) clearTimeout(existing.timer);
      pendingHistorySaves.delete(filePath);
      return;
    }
    if (existing) clearTimeout(existing.timer);
    const timer = setTimeout(() => {
      try {
        commitHistory(filePath, data);
        pendingHistorySaves.delete(filePath);
      } catch (e) {
        // Keep the last pending pair for the next flush.
        console.error('queueHistorySave write failed:', e);
      }
    }, HISTORY_SAVE_DEBOUNCE_MS);
    pendingHistorySaves.set(filePath, { timer, data });
  }

  function flushPendingHistorySaves(): void {
    for (const [filePath, { timer, data }] of pendingHistorySaves) {
      clearTimeout(timer);
      try {
        commitHistory(filePath, data);
        pendingHistorySaves.delete(filePath);
      } catch (e) {
        console.error('flushPendingHistorySaves write failed:', e);
      }
    }
  }

  function _chatHistoryMeta(id: string, data: JsonRecord): HistoryMeta {
    return {
      id: (data.id || id) as string,
      title: (data.title || _t('main.service.history.untitledConv')) as string,
      createdAt: data.createdAt,
      updatedAt: data.updatedAt,
      messageCount: Array.isArray(data.messages) ? data.messages.length : 0,
      mode: (data.mode || 'chat') as string,
      status: (data.status || 'idle') as string,
      lastError: data.lastError || null,
      usage: data.usage || null,
      finishedAt: data.finishedAt || null,
      workingMs: Number(data.workingMs) || 0,
      topics: extractConversationTopics(data),
      topicsManual: data.topicsManual === true,
    };
  }

  ipcMain.handle('history:list', () => {
    try {
      flushPendingHistorySaves();
      const indexFile = _historyIndexFile('chat', historyDir);
      const entries = _getHistoryIndex(historyDir, indexFile, _chatHistoryMeta);
      return Object.values(entries)
        .filter(Boolean)
        .sort((a, b) =>
          String(b.updatedAt || b.createdAt || '').localeCompare(
            String(a.updatedAt || a.createdAt || ''),
          ),
        );
    } catch {
      return [];
    }
  });

  // ---- 历史搜索（标题/内容）----
  // field='title' 只匹配标题；field='content' 扫描各会话消息内容并生成关键词上下文片段。
  // 按时间新→旧排序，offset/limit 分页返回，避免把全部历史内容一次灌给渲染器。
  function _extractHistorySearchText(msg: unknown): string {
    if (!msg) return '';
    const m = msg as { role?: unknown; name?: unknown; content?: unknown };
    if (m.role === 'tool') return `${m.name || ''} ${m.content || ''}`;
    if (typeof m.content === 'string') return m.content;
    if (Array.isArray(m.content)) {
      return m.content
        .map((p) => {
          const part = p as { text?: unknown } | null | undefined;
          return (part && part.text ? part.text : '') as string;
        })
        .join(' ');
    }
    return '';
  }

  function _makeSearchSnippet(text: string, idx: number, len: number, radius = 40): SearchSnippet {
    const start = Math.max(0, idx - radius);
    const end = Math.min(text.length, idx + len + radius);
    return {
      pre: (start > 0 ? '…' : '') + text.slice(start, idx),
      hit: text.slice(idx, idx + len),
      post: text.slice(idx + len, end) + (end < text.length ? '…' : ''),
    };
  }

  ipcMain.handle('history:search', async (_, opts: SearchOptions = {}) => {
    const mode = opts.mode || 'chat';
    const field = opts.field === 'content' ? 'content' : 'title';
    const query = String(opts.query || '')
      .trim()
      .toLowerCase();
    const topicFilter = opts.topic ? normalizeTopic(String(opts.topic)).toLowerCase() : '';
    const offset = Math.max(0, Number(opts.offset) || 0);
    const limit = Math.min(50, Math.max(1, Number(opts.limit) || 10));
    if (!query && !topicFilter) return { ok: true, total: 0, results: [], hasMore: false };

    let dir: string;
    if (mode === 'code') {
      const codeDir = getCodeHistoryDir(
        opts.workspacePath || getSettings().codeMode?.lastWorkspace || null,
      );
      if (!codeDir) return { ok: false, error: _t('main.service.history.noCodeWs') };
      dir = codeDir;
    } else if (mode === 'babe') {
      dir = babeHistoryDir;
    } else {
      dir = historyDir;
    }

    try {
      flushPendingHistorySaves();
      const matches: SearchMatch[] = [];
      // Chat title/topic searches can serve directly from the persisted metadata index
      // instead of reading and parsing every full conversation transcript from disk.
      if (mode === 'chat' && (field === 'title' || !query)) {
        const indexFile = _historyIndexFile('chat', historyDir);
        const entries = _getHistoryIndex(historyDir, indexFile, _chatHistoryMeta);
        const topicQuery = query ? query.replace(/^[#＃]+\s*/, '') : '';
        for (const entry of Object.values(entries)) {
          if (!entry) continue;
          const topics = Array.isArray(entry.topics) ? entry.topics : [];
          if (opts.taggedOnly === true && !topics.length) continue;
          if (topicFilter && !topics.some((t) => t.toLowerCase() === topicFilter)) continue;
          const title = entry.title || _t('main.service.history.untitled');
          if (query) {
            const titleMatch = String(title).toLowerCase().includes(query);
            const topicMatch = topics.some((t) => t.toLowerCase().includes(topicQuery));
            if (!titleMatch && !topicMatch) continue;
          }
          matches.push({
            id: entry.id,
            title,
            updatedAt: entry.updatedAt || null,
            messageCount: Number(entry.messageCount) || 0,
            workspacePath: null,
            affection: 0,
            topics,
            snippets: [],
            snippetTotal: 0,
          });
        }
        matches.sort((a, b) => {
          const ta =
            typeof a.updatedAt === 'number' ? a.updatedAt : Date.parse(a.updatedAt as string) || 0;
          const tb =
            typeof b.updatedAt === 'number' ? b.updatedAt : Date.parse(b.updatedAt as string) || 0;
          return tb - ta;
        });
        const total = matches.length;
        const results = matches.slice(offset, offset + limit);
        return { ok: true, total, hasMore: offset + limit < total, results };
      }
      const files = _historyJsonFiles(dir, mode === 'code' ? _historyIndexFile('code', dir) : null);
      const canRawPrefilter = field === 'content' && !!query && !/[\s"\\\r\n\t]/.test(query);
      const SNIPPET_CAP = 30;
      const MSG_SCAN_CAP = 800;
      const MSG_LEN_CAP = 30000;
      for (let fi = 0; fi < files.length; fi++) {
        // 定期让出事件循环，避免扫描大量历史时阻塞主进程
        if (fi % 8 === 0) await new Promise<void>((r) => setImmediate(r as () => void));
        try {
          const filePath = path.join(dir, files[fi]);
          const raw = await fs.promises.readFile(filePath, 'utf-8');
          if (canRawPrefilter && !raw.toLowerCase().includes(query) && !raw.includes('\\u')) {
            continue;
          }
          const data = JSON.parse(raw) as JsonRecord;
          const id = files[fi].replace(/\.json$/, '');
          const title = data.title || _t('main.service.history.untitled');
          const updatedAt = data.updatedAt || data.ts || null;
          const messages = Array.isArray(data.messages) ? data.messages : [];
          const topics = extractConversationTopics(data);
          if (opts.taggedOnly === true && !topics.length) continue;
          if (topicFilter && !topics.some((t) => t.toLowerCase() === topicFilter)) continue;
          if (!query) {
            matches.push({
              id,
              title,
              updatedAt,
              messageCount: messages.length,
              workspacePath: data.workspacePath || null,
              affection: data.affection ?? 0,
              topics,
              snippets: [],
              snippetTotal: 0,
            });
            continue;
          }
          if (field === 'title') {
            const titleMatch = String(title).toLowerCase().includes(query);
            const topicQuery = query.replace(/^[#＃]+\s*/, '');
            const topicMatch = topics.some((t) => t.toLowerCase().includes(topicQuery));
            if (!titleMatch && !topicMatch) continue;
            matches.push({
              id,
              title,
              updatedAt,
              messageCount: messages.length,
              workspacePath: data.workspacePath || null,
              affection: data.affection ?? 0,
              topics,
              snippets: [],
              snippetTotal: 0,
            });
          } else {
            const snippets: SearchSnippet[] = [];
            const scanLimit = Math.min(messages.length, MSG_SCAN_CAP);
            for (let mi = 0; mi < scanLimit && snippets.length < SNIPPET_CAP; mi++) {
              const text = _extractHistorySearchText(messages[mi]).slice(0, MSG_LEN_CAP);
              if (!text) continue;
              const lower = text.toLowerCase();
              let idx = 0;
              while (snippets.length < SNIPPET_CAP) {
                idx = lower.indexOf(query, idx);
                if (idx === -1) break;
                snippets.push(_makeSearchSnippet(text, idx, query.length));
                idx += Math.max(1, query.length);
              }
            }
            if (!snippets.length) continue;
            matches.push({
              id,
              title,
              updatedAt,
              messageCount: messages.length,
              workspacePath: data.workspacePath || null,
              affection: data.affection ?? 0,
              topics,
              snippets,
              snippetTotal: snippets.length,
            });
          }
        } catch {
          /* 单个历史文件损坏时跳过 */
        }
      }
      matches.sort((a, b) => {
        const ta =
          typeof a.updatedAt === 'number' ? a.updatedAt : Date.parse(a.updatedAt as string) || 0;
        const tb =
          typeof b.updatedAt === 'number' ? b.updatedAt : Date.parse(b.updatedAt as string) || 0;
        return tb - ta;
      });
      const total = matches.length;
      const results = matches.slice(offset, offset + limit);
      return { ok: true, total, hasMore: offset + limit < total, results };
    } catch (e) {
      return { ok: false, error: (e as { message?: unknown }).message };
    }
  });

  ipcMain.handle('history:get', (_, id: unknown) => {
    flushPendingHistorySaves();
    const p = dataPath(historyDir, id, '.json');
    return _rehydrateHistoryImages(loadJSON(p, null), p);
  });

  ipcMain.handle('history:save', (_, conversation: unknown, options?: { immediate?: unknown }) => {
    if (!conversation || !(conversation as { id?: unknown }).id)
      return { ok: false, error: 'invalid conversation' };
    const conv = conversation as ConversationRecord;
    conv.updatedAt = new Date().toISOString();
    if (!conv.createdAt) conv.createdAt = new Date().toISOString();
    const indexFile = _historyIndexFile('chat', historyDir);
    const entries =
      _loadHistoryIndex(indexFile) || _rebuildHistoryIndex(historyDir, indexFile, _chatHistoryMeta);
    const previous = entries[conv.id as string];
    // An open agent may still be saving a snapshot taken before history:setTopics.
    // Preserve the edited set and only discover tags in newly appended messages.
    if (previous?.topicsManual) {
      const messages = Array.isArray(conv.messages)
        ? conv.messages.slice(previous.messageCount)
        : [];
      conv.topics = mergeTopics(previous.topics, extractConversationTopics({ messages }));
      conv.topicsManual = true;
    }
    conversation = _externalizeHistoryImages(conversation);
    const saved = conversation as ConversationRecord;
    queueHistorySave(
      'history:' + (saved.id as string),
      dataPath(historyDir, saved.id, '.json'),
      saved,
      options,
    );
    entries[saved.id as string] = _chatHistoryMeta(saved.id as string, saved);
    _saveHistoryIndex(indexFile, entries);
    return { ok: true, queued: true };
  });

  ipcMain.handle('history:delete', (_, id: unknown) => {
    try {
      flushPendingHistorySaves();
      require('./history-context').remove(fs, dataPath(historyDir, id, '.json'));
      _removeHistoryIndexEntry(_historyIndexFile('chat', historyDir), id as string);
      _deleteHistoryImages(id);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e as { message?: unknown }).message };
    }
  });

  ipcMain.handle('history:rename', (_, id: unknown, title: unknown) => {
    flushPendingHistorySaves();
    const p = dataPath(historyDir, id, '.json');
    const data = loadJSON(p, null);
    if (data) {
      data.title = title;
      data.updatedAt = new Date().toISOString();
      saveJSON(p, data, false);
      _putHistoryIndexEntry(
        _historyIndexFile('chat', historyDir),
        id as string,
        _chatHistoryMeta(id as string, data),
      );
      return { ok: true };
    }
    return { ok: false };
  });

  ipcMain.handle('history:setTopics', (_, id: unknown, topics: unknown) => {
    flushPendingHistorySaves();
    const p = dataPath(historyDir, id, '.json');
    const data = loadJSON(p, null);
    if (!data) return { ok: false, error: _t('main.service.history.notFound') };
    const normalized = mergeTopics(Array.isArray(topics) ? topics : []);
    data.topics = normalized;
    data.topicsManual = true;
    data.updatedAt = new Date().toISOString();
    saveJSON(p, data, false);
    _putHistoryIndexEntry(
      _historyIndexFile('chat', historyDir),
      id as string,
      _chatHistoryMeta(id as string, data),
    );
    return { ok: true, topics: normalized };
  });

  return {
    _historyIndexFile,
    _getHistoryIndex,
    _putHistoryIndexEntry,
    _removeHistoryIndexEntry,
    _externalizeHistoryImages,
    _rehydrateHistoryImages,
    _deleteHistoryImages,
    migrateHistoryV2,
    queueHistorySave,
    flushPendingHistorySaves,
  };
}

export = createHistoryService;
