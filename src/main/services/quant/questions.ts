/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
const fs = require('node:fs') as typeof import('node:fs');
const path = require('node:path') as typeof import('node:path');
const { randomUUID } = require('node:crypto') as typeof import('node:crypto');
const privacy = require('../../../renderer/js/privacy-filter') as {
  filterPrivacyInfo(value: string): string;
};

const TOOL = 'quant_ask_user';
const SCOPE = 'quant-questionnaire';
const questionId = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
const validCallId = (value: unknown): value is string =>
  typeof value === 'string' && /^[\w.:-]{1,200}$/.test(value);
function fail(code: string): never {
  throw Error(code);
}
const text = (value: unknown, max: number): string => {
  if (
    typeof value !== 'string' ||
    !value.trim() ||
    value.length > max ||
    /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(value)
  )
    fail('QUANT_QUESTIONNAIRE_INVALID');
  return value.trim();
};
interface QuestionInput {
  question?: unknown;
  options?: unknown;
  multiSelect?: unknown;
  custom?: unknown;
  [key: string]: unknown;
}
interface Question {
  question: string;
  options: string[];
  multiSelect: boolean;
  custom: boolean;
}
type NormalizedAnswer = string | string[];
type AnswerResult =
  | { ok: true; answers: NormalizedAnswer[]; authority: 'none' }
  | { ok: false; cancelled: true; answers: never[]; authority: 'none' };
interface ChatToolCall {
  id?: unknown;
  function?: { name?: unknown; [key: string]: unknown } | null;
  [key: string]: unknown;
}
interface ChatMessage {
  role?: unknown;
  tool_calls?: ChatToolCall[] | null;
  tool_call_id?: unknown;
  name?: unknown;
  content?: unknown;
  [key: string]: unknown;
}
interface QuestionnaireRecord {
  version: number;
  state: string;
  id: string;
  revision: number;
  callId: string;
  questions: Question[];
  conversationId: unknown;
  answers?: NormalizedAnswer[];
  [key: string]: unknown;
}
interface ResponseInput {
  questionnaireId?: unknown;
  revision?: unknown;
  action?: string;
  answers?: unknown;
  [key: string]: unknown;
}
interface AskInput {
  questions?: unknown;
  [key: string]: unknown;
}
interface HistoryAgent {
  contextManager?: {
    getHistoryMessages(): ChatMessage[] | null | undefined;
    [key: string]: unknown;
  } | null;
  saveToHistory(options: { strict: boolean }): Promise<unknown>;
  [key: string]: unknown;
}
interface QuantQuestionsService {
  directory: string;
  disposed?: boolean;
  workspace(id: string): { conversationId?: unknown; [key: string]: unknown };
  publish(event: Record<string, unknown>): unknown;
}
type QuestionView = {
  kind: 'questions';
  scope: string;
  id: string;
  revision: number;
  payload: {
    questions: Question[];
    phase: 'pending' | 'resume';
    recovered: boolean;
  };
};
type WriteAtomic = (file: string, value: unknown) => void;

function normalizeQuestions(input: unknown): Question[] {
  if (!Array.isArray(input) || !input.length || input.length > 4)
    fail('QUANT_QUESTIONNAIRE_INVALID');
  return (input as Array<QuestionInput | null | undefined>).map((item) => {
    const source = item as QuestionInput;
    const question = privacy.filterPrivacyInfo(text(source?.question, 360));
    const raw = source?.options ?? [];
    if (
      !Array.isArray(raw) ||
      raw.length > 6 ||
      (source.multiSelect === true && !raw.length) ||
      (source.custom === false && !raw.length)
    )
      fail('QUANT_QUESTIONNAIRE_INVALID');
    const options = (raw as unknown[]).map((label) => privacy.filterPrivacyInfo(text(label, 100)));
    if (new Set(options).size !== options.length) fail('QUANT_QUESTIONNAIRE_INVALID');
    return {
      question,
      options,
      multiSelect: source.multiSelect === true,
      custom: source.custom !== false,
    };
  });
}

function normalizeAnswers(questions: Question[], answers: unknown): NormalizedAnswer[] {
  if (!Array.isArray(answers) || (answers.length && answers.length !== questions.length))
    fail('QUANT_QUESTIONNAIRE_ANSWER');
  return (answers as unknown[]).map((answer, index) => {
    const row = questions[index];
    if (row.multiSelect !== Array.isArray(answer)) fail('QUANT_QUESTIONNAIRE_ANSWER');
    const values: unknown[] = row.multiSelect ? (answer as unknown[]) : [answer];
    if (!values.length || values.length > row.options.length + 1)
      fail('QUANT_QUESTIONNAIRE_ANSWER');
    let normalized: string[];
    try {
      normalized = values.map((value) => text(value, 600));
    } catch {
      fail('QUANT_QUESTIONNAIRE_ANSWER');
    }
    if (
      new Set(normalized).size !== normalized.length ||
      normalized.filter((value) => !row.options.includes(value)).length > Number(row.custom)
    )
      fail('QUANT_QUESTIONNAIRE_ANSWER');
    const protectedAnswers = normalized.map((value) => privacy.filterPrivacyInfo(value));
    return row.multiSelect ? protectedAnswers : protectedAnswers[0];
  });
}

function checkpoint(messages: readonly ChatMessage[], callId: string): 'call' | 'result' | null {
  const isCall = (message: ChatMessage | undefined): boolean =>
    message?.role === 'assistant' &&
    message.tool_calls?.length === 1 &&
    message.tool_calls[0]?.id === callId &&
    message.tool_calls[0]?.function?.name === TOOL;
  if (isCall(messages.at(-1))) return 'call';
  const tail = messages.at(-1);
  if (
    tail?.role === 'tool' &&
    tail.tool_call_id === callId &&
    tail.name === TOOL &&
    isCall(messages.at(-2))
  )
    return 'result';
  return null;
}

function answerResult(record: QuestionnaireRecord): AnswerResult {
  return record.answers!.length
    ? { ok: true, answers: record.answers!, authority: 'none' }
    : { ok: false, cancelled: true, answers: [], authority: 'none' };
}

class QuantQuestions {
  declare service: QuantQuestionsService;
  declare write: WriteAtomic;
  declare records: Map<string, QuestionnaireRecord | null>;
  declare waiters: Map<string, (result: AnswerResult) => void>;

  constructor(service: QuantQuestionsService, write: WriteAtomic) {
    this.service = service;
    this.write = write;
    this.records = new Map();
    this.waiters = new Map();
  }
  file(id: string): string {
    return path.join(this.service.directory, 'questionnaires', id + '.json');
  }
  record(id: string): QuestionnaireRecord | null {
    this.service.workspace(id);
    if (this.records.has(id)) return this.records.get(id) ?? null;
    let record: QuestionnaireRecord | null = null;
    try {
      const file = this.file(id);
      const info = fs.lstatSync(file);
      if (!info.isFile() || info.isSymbolicLink() || info.size > 65536)
        fail('QUANT_QUESTIONNAIRE_STORAGE');
      record = JSON.parse(fs.readFileSync(file, 'utf8')) as QuestionnaireRecord;
      if (
        record.version !== 1 ||
        record.revision !== 1 ||
        !questionId.test(record.id) ||
        !validCallId(record.callId) ||
        record.conversationId !== this.service.workspace(id).conversationId ||
        !['pending', 'settled', 'stopped'].includes(record.state) ||
        (record.state === 'settled' && !Array.isArray(record.answers))
      )
        fail('QUANT_QUESTIONNAIRE_STORAGE');
      record.questions = normalizeQuestions(record.questions);
    } catch (error) {
      if ((error as { code?: unknown }).code !== 'ENOENT') fail('QUANT_QUESTIONNAIRE_STORAGE');
    }
    this.records.set(id, record);
    return record;
  }
  save(id: string, record: QuestionnaireRecord): void {
    this.write(this.file(id), record);
    this.records.set(id, record);
  }
  view(id: string, messages: readonly ChatMessage[], busy: boolean): QuestionView | null {
    const record = this.record(id);
    if (!record || record.state === 'stopped') return null;
    const stage = checkpoint(messages, record.callId);
    if (!stage || (record.state === 'pending' && stage !== 'call')) return null;
    if (record.state === 'settled' && busy) return null;
    return {
      kind: 'questions',
      scope: SCOPE,
      id: record.id,
      revision: record.revision,
      payload: {
        questions: structuredClone(record.questions),
        phase: record.state === 'pending' ? 'pending' : 'resume',
        recovered: !this.waiters.has(id),
      },
    };
  }
  publish(id: string, type: string, view: QuestionView | { id: string; revision: number } | null) {
    try {
      this.service.publish({
        type,
        key: 'quant:' + id,
        kind: 'questions',
        scope: SCOPE,
        ...(view ?? {}),
      });
    } catch {
      // The persisted record remains available to attached frontends.
    }
  }
  async ask(
    id: string,
    input: AskInput,
    callId: unknown,
    agent: HistoryAgent,
    signal: AbortSignal,
  ): Promise<AnswerResult> {
    const questions = normalizeQuestions(input.questions);
    const history = () => agent.contextManager?.getHistoryMessages() || [];
    if (!validCallId(callId) || checkpoint(history(), callId) !== 'call')
      fail('QUANT_QUESTIONNAIRE_CALL_ALONE');
    const old = this.record(id);
    if (this.waiters.has(id) || (old?.state === 'pending' && old.callId === callId))
      fail('QUANT_QUESTIONNAIRE_PENDING');
    await agent.saveToHistory({ strict: true });
    signal.throwIfAborted();
    if (checkpoint(history(), callId) !== 'call' || this.waiters.has(id))
      fail('QUANT_QUESTIONNAIRE_STALE');
    const record: QuestionnaireRecord = {
      version: 1,
      state: 'pending',
      id: randomUUID(),
      revision: 1,
      callId,
      questions,
      conversationId: this.service.workspace(id).conversationId,
    };
    this.save(id, record);
    const pending = new Promise<AnswerResult>((resolve) => this.waiters.set(id, resolve));
    const cancel = () => {
      try {
        this.interrupt(id);
      } catch {
        /* Cancellation still releases the waiting loop. */
      }
    };
    signal.addEventListener('abort', cancel, { once: true });
    try {
      this.publish(id, 'interaction', this.view(id, history(), true));
      return await pending;
    } finally {
      signal.removeEventListener('abort', cancel);
    }
  }
  respond(id: string, response: ResponseInput, messages: readonly ChatMessage[], busy: boolean) {
    const record = this.record(id);
    if (
      !record ||
      response.questionnaireId !== record.id ||
      response.revision !== record.revision ||
      record.state === 'stopped'
    )
      fail('QUANT_QUESTIONNAIRE_STALE');
    const stage = checkpoint(messages, record.callId);
    if (response.action === 'resume') {
      if (busy || record.state !== 'settled' || !stage) fail('QUANT_QUESTIONNAIRE_STALE');
      const result = answerResult(record);
      if (stage === 'result' && messages.at(-1)!.content !== JSON.stringify(result))
        fail('QUANT_QUESTIONNAIRE_STALE');
      return { resume: { callId: record.callId, result, recorded: stage === 'result' } };
    }
    if (response.action === 'dismiss') {
      if (busy || record.state !== 'settled' || !stage) fail('QUANT_QUESTIONNAIRE_STALE');
      this.save(id, { ...record, state: 'stopped' });
      this.publish(id, 'interaction-resolved', { id: record.id, revision: record.revision });
      return { ok: true };
    }
    if (response.action !== undefined && response.action !== 'answer')
      fail('QUANT_QUESTIONNAIRE_INVALID');
    const answers = normalizeAnswers(record.questions, response.answers);
    if (record.state === 'settled') {
      if (JSON.stringify(record.answers) === JSON.stringify(answers))
        return { ok: true, duplicate: true };
      fail('QUANT_QUESTIONNAIRE_STALE');
    }
    if (stage !== 'call' || (busy && !this.waiters.has(id))) fail('QUANT_QUESTIONNAIRE_STALE');
    const settled: QuestionnaireRecord = { ...record, state: 'settled', answers };
    this.save(id, settled);
    const waiting = this.waiters.get(id);
    this.waiters.delete(id);
    waiting?.(answerResult(settled));
    this.publish(id, 'interaction-resolved', { id: record.id, revision: record.revision });
    if (!waiting) this.publish(id, 'interaction', this.view(id, messages, false));
    return { ok: true, resumeRequired: !waiting };
  }
  interrupt(id: string): void {
    const waiting = this.waiters.get(id);
    try {
      if (!this.service.disposed) {
        const record = this.record(id);
        if (record?.state === 'pending') {
          this.save(id, { ...record, state: 'stopped' });
          this.publish(id, 'interaction-resolved', { id: record.id, revision: record.revision });
        }
      }
    } finally {
      this.waiters.delete(id);
      waiting?.({ ok: false, cancelled: true, answers: [], authority: 'none' });
    }
  }
}

export = { QuantQuestions, TOOL, SCOPE, checkpoint };
