/* SPDX-License-Identifier: GPL-3.0-or-later; Copyright (c) 2026 B5-Software */

export interface TopicBucket<T = Record<string, unknown>> {
  topic: string;
  count: number;
  latestAt: number;
  items: T[];
}

export interface TopicIndexResult<T = Record<string, unknown>> {
  topics: Array<TopicBucket<T>>;
  taggedCount: number;
  untaggedCount: number;
}

export interface WorkspaceTreeEntry {
  path: string;
  name: string;
  isDir: boolean;
}

export function normalizeTopic(raw: string): string;
export function extractTopicsFromText(text: string): string[];
export function mergeTopics(...lists: Array<string[] | null | undefined>): string[];
export function extractConversationTopics(conversation: Record<string, unknown>): string[];
export function buildTopicIndex<T extends { title?: string; topics?: string[]; updatedAt?: string | number; timestamp?: string | number; createdAt?: string | number }>(
  histories: T[],
): TopicIndexResult<T>;
export function filterHistoriesByTopic<T extends { title?: string; topics?: string[] }>(
  histories: T[],
  topic: string | null,
  query?: string,
  taggedOnly?: boolean,
): T[];
export function parseWorkspaceTreePaths(treeText: string, limit?: number): WorkspaceTreeEntry[];
