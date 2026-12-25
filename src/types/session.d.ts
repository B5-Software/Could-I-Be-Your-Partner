/* SPDX-License-Identifier: GPL-3.0-or-later; Copyright (c) 2026 B5-Software */

/** Shared session / conversation persistence types. */

export interface ToolCall {
  id?: string;
  name: string;
  arguments?: unknown;
  result?: unknown;
  status?: 'pending' | 'running' | 'done' | 'error' | string;
  error?: string;
  startedAt?: number;
  finishedAt?: number;
  [key: string]: unknown;
}

export interface ChatMessage {
  id?: string;
  role: 'system' | 'user' | 'assistant' | 'tool' | string;
  content?: string | unknown;
  name?: string;
  toolCallId?: string;
  toolCalls?: ToolCall[];
  timestamp?: number | string;
  [key: string]: unknown;
}

export interface PendingInteraction {
  id?: string;
  kind?: string;
  prompt?: string;
  options?: unknown[];
  createdAt?: number;
  [key: string]: unknown;
}

export interface ContextStats {
  tokens?: number;
  maxTokens?: number;
  messages?: number;
  compacted?: boolean;
  [key: string]: unknown;
}

export interface SessionSummary {
  id: string;
  title?: string;
  mode?: string;
  updatedAt?: string | number;
  createdAt?: string | number;
  topics?: string[];
  messageCount?: number;
  [key: string]: unknown;
}

export interface SessionEvent {
  type: string;
  timestamp?: number | string;
  payload?: unknown;
  [key: string]: unknown;
}

export interface SessionView extends SessionSummary {
  messages?: ChatMessage[];
  pendingInteractions?: PendingInteraction[];
  contextStats?: ContextStats;
  [key: string]: unknown;
}
