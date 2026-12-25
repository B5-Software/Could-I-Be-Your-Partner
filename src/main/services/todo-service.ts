/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';

const fs: typeof import('node:fs/promises') = require('node:fs/promises');
const path: typeof import('node:path') = require('node:path');
const { saveJSON } = require('../core/json-store') as {
  saveJSON: (file: string, data: unknown, pretty?: boolean) => void;
};

interface TodoItem {
  id: number;
  text: string;
  done: boolean;
}
interface TodoState {
  schemaVersion: number;
  revision: number;
  counter: number;
  items: TodoItem[];
}
interface LegacyConversation {
  todoItems?: Array<{ text?: unknown; done?: unknown } | null | undefined>;
}
interface TodoOperation {
  action?: string;
  text?: string;
  id?: unknown;
  [key: string]: unknown;
}
interface TodoMutationArgs extends TodoOperation {
  operations?: TodoOperation[];
}
interface TodoApplyResult {
  ok: boolean;
  action?: string;
  error?: string;
  id?: number;
  text?: string;
  done?: boolean;
  [key: string]: unknown;
}
interface TodoServiceOptions {
  file: string;
  historyDirectories?: string[];
  changed?: (state: TodoState) => void;
}

class TodoService {
  declare file: string;
  declare changed: (state: TodoState) => void;
  declare state: TodoState;
  declare ready: Promise<void>;
  declare queue: Promise<unknown>;

  constructor({ file, historyDirectories = [], changed = () => {} }: TodoServiceOptions) {
    this.file = file;
    this.changed = changed;
    this.state = { schemaVersion: 1, revision: 0, counter: 0, items: [] };
    this.ready = this.initialize(historyDirectories);
    this.ready.catch(() => {}); // IPC reports initialization failures without unhandled rejections.
    this.queue = this.ready;
  }
  async initialize(directories: string[]) {
    let stored: unknown;
    try {
      stored = JSON.parse(await fs.readFile(this.file, 'utf8'));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
        throw new Error('Unable to read persistent todos: ' + (error as Error).message);
    }
    if (stored !== undefined) {
      const migrated = this.normalizeStoredState(stored);
      if (!migrated) throw new Error('Invalid persistent todo file');
      this.state = migrated.state;
      if (migrated.changed) {
        saveJSON(this.file, this.state);
      }
      return;
    }
    // Import old conversation snapshots exactly once. Later history restores and
    // conversation deletion must never resurrect or remove global todos.
    const seen = new Map<string, TodoItem>();
    for (const directory of directories) {
      let files: string[];
      try {
        files = await fs.readdir(directory);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue;
        throw error;
      }
      for (const file of files.filter((name) => name.endsWith('.json')).sort()) {
        let conversation: LegacyConversation | null | undefined;
        try {
          conversation = JSON.parse(await fs.readFile(path.join(directory, file), 'utf8'));
        } catch {
          console.warn('[todos] Skipping an unreadable legacy history file:', file);
          continue;
        }
        for (const item of Array.isArray(conversation?.todoItems) ? conversation.todoItems : []) {
          if (!item || typeof item.text !== 'string' || !item.text.trim()) continue;
          const text = item.text.trim();
          const previous = seen.get(text);
          if (previous) previous.done = previous.done && item.done === true;
          else seen.set(text, { id: ++this.state.counter, text, done: item.done === true });
        }
      }
    }
    this.state.items = [...seen.values()];
    saveJSON(this.file, this.state);
  }
  normalizeStoredState(stored: unknown): { state: TodoState; changed: boolean } | null {
    if (!stored || typeof stored !== 'object') return null;
    const isLegacyArray = Array.isArray(stored);
    const obj = isLegacyArray ? null : (stored as Record<string, unknown>);
    if (!isLegacyArray) {
      if (obj!.schemaVersion !== undefined && obj!.schemaVersion !== 1) return null;
      if (!Array.isArray(obj!.items)) return null;
    }
    const rawItems: unknown[] = isLegacyArray ? (stored as unknown[]) : (obj!.items as unknown[]);
    // Reject arrays/objects that do not look like todo items at all.
    if (
      rawItems.length > 0 &&
      !rawItems.some(
        (item) =>
          item &&
          typeof item === 'object' &&
          (typeof (item as Record<string, unknown>).text === 'string' ||
            typeof (item as Record<string, unknown>).title === 'string'),
      )
    ) {
      return null;
    }
    const parsePositiveInt = (value: unknown): number | null => {
      if (typeof value === 'number') {
        return Number.isSafeInteger(value) && value >= 1 ? value : null;
      }
      if (typeof value === 'string' && /^\s*\d+\s*$/.test(value)) {
        const n = Number(value.trim());
        return Number.isSafeInteger(n) && n >= 1 ? n : null;
      }
      return null;
    };

    let revision =
      obj && Number.isSafeInteger(obj.revision) && (obj.revision as number) >= 0
        ? (obj.revision as number)
        : 0;
    let counter =
      obj && Number.isSafeInteger(obj.counter) && (obj.counter as number) >= 0
        ? (obj.counter as number)
        : 0;
    let changed =
      isLegacyArray ||
      obj!.schemaVersion !== 1 ||
      !Number.isSafeInteger(obj!.revision) ||
      (obj!.revision as number) < 0 ||
      !Number.isSafeInteger(obj!.counter) ||
      (obj!.counter as number) < 0;

    for (const rawItem of rawItems) {
      if (!rawItem || typeof rawItem !== 'object') continue;
      const n = parsePositiveInt((rawItem as Record<string, unknown>).id);
      if (n !== null && n > counter) counter = n;
    }

    const seenIds = new Set<number>();
    const items: TodoItem[] = [];
    for (const rawItem of rawItems) {
      if (!rawItem || typeof rawItem !== 'object') {
        changed = true;
        continue;
      }
      const rec = rawItem as Record<string, unknown>;
      const rawText =
        typeof rec.text === 'string' ? rec.text : typeof rec.title === 'string' ? rec.title : '';
      const text = rawText.trim();
      if (!text) {
        changed = true;
        continue;
      }
      const done =
        typeof rec.done === 'boolean'
          ? rec.done
          : typeof rec.completed === 'boolean'
            ? rec.completed
            : false;
      const parsedId = parsePositiveInt(rec.id);
      let id: number;
      if (parsedId !== null && !seenIds.has(parsedId)) {
        id = parsedId;
        if (typeof rec.id !== 'number') changed = true;
      } else {
        counter += 1;
        id = counter;
        changed = true;
      }
      seenIds.add(id);
      if (
        typeof rec.text !== 'string' ||
        rec.text !== text ||
        typeof rec.done !== 'boolean' ||
        Object.keys(rec).some((k) => k !== 'id' && k !== 'text' && k !== 'done')
      ) {
        changed = true;
      }
      items.push({ id, text, done });
    }

    const maxCounter = items.reduce((max, item) => Math.max(max, item.id), counter);
    if (changed) revision += 1;
    return {
      state: {
        schemaVersion: 1,
        revision,
        counter: maxCounter,
        items,
      },
      changed,
    };
  }
  async get() {
    await this.ready;
    await this.queue;
    return structuredClone(this.state);
  }
  mutate(args: TodoMutationArgs = {}) {
    const operation = this.queue.then(async () => {
      await this.ready;
      if (args.action === 'list') return { ok: true, items: this.state.items, state: this.state };
      const operations = Array.isArray(args.operations) ? args.operations : [args];
      if (!operations.length || operations.length > 200)
        return { ok: false, error: 'Provide between 1 and 200 todo operations.' };
      const state = structuredClone(this.state);
      const results = operations.map((op) => this.apply(state, op));
      if (results.some((result) => result.ok)) {
        state.revision++;
        // Publish only after the atomic disk commit succeeds.
        saveJSON(this.file, state);
        this.state = state;
        try {
          this.changed(structuredClone(state));
        } catch (error) {
          console.warn('[todos] State broadcast failed:', (error as Error).message);
        }
      }
      const result =
        results.length === 1
          ? results[0]
          : {
              ok: results.every((item) => item.ok),
              count: results.length,
              succeeded: results.filter((item) => item.ok).length,
              results,
              added: results
                .filter((item) => item.ok && item.action === 'add')
                .map((item) => item.id),
            };
      return { ...result, items: this.state.items, state: this.state };
    });
    this.queue = operation.then(
      () => undefined,
      () => undefined,
    );
    return operation.catch((error) => ({ ok: false, error: (error as Error).message }));
  }
  apply(state: TodoState, op: TodoOperation): TodoApplyResult {
    const action = op?.action;
    if (action === 'add' || action === 'update') {
      if (typeof op.text !== 'string' || !op.text.trim() || op.text.length > 4000)
        return { ok: false, action, error: 'Todo text must contain 1 to 4000 characters.' };
    }
    if (action === 'add') {
      const item = { id: ++state.counter, text: op.text!.trim(), done: false };
      state.items.push(item);
      return { ok: true, action, ...item };
    }
    const id = Number(op?.id);
    const item = state.items.find((item) => item.id === id);
    if (!item)
      return {
        ok: false,
        action,
        id,
        error: 'Todo not found. Refresh the list and use its current ID.',
      };
    if (action === 'remove') state.items = state.items.filter((item) => item.id !== id);
    else if (action === 'toggle') item.done = !item.done;
    else if (action === 'update') item.text = op.text!.trim();
    else return { ok: false, action, error: 'Unknown todo action.' };
    return { ok: true, action, ...item };
  }
}
export { TodoService };
