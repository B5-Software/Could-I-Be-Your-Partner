/* SPDX-License-Identifier: GPL-3.0-or-later; Copyright (c) 2026 B5-Software */

/**
 * Shared application settings types.
 * All interfaces intentionally allow unknown extra fields to preserve forward/backward
 * compatibility with user-created settings.json files.
 */

export interface LlmPoolEntry {
  id?: string;
  name?: string;
  provider?: string;
  baseUrl?: string;
  apiKey?: string;
  model?: string;
  models?: string[];
  enabled?: boolean;
  weight?: number;
  contextWindow?: number;
  [key: string]: unknown;
}

export interface ThemeSettings {
  frontend?: 'v1' | 'v2' | 'v3' | string;
  mode?: 'light' | 'dark' | 'system' | string;
  accentColor?: string;
  fontScale?: number;
  customCss?: string;
  customCssEnabled?: boolean;
  [key: string]: unknown;
}

export interface ApprovalSettings {
  mode?: 'ask' | 'auto' | 'deny' | string;
  tools?: Record<string, string>;
  allowTools?: string[];
  denyTools?: string[];
  [key: string]: unknown;
}

export interface RuntimeSettings {
  backendEngine?: 'node' | 'rust' | string;
  port?: number;
  host?: string;
  [key: string]: unknown;
}

export interface McpServerConfig {
  name?: string;
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  url?: string;
  enabled?: boolean;
  transport?: string;
  [key: string]: unknown;
}

export interface BabeSettings {
  enabled?: boolean;
  model?: string;
  persona?: string;
  memoryEnabled?: boolean;
  [key: string]: unknown;
}

export interface AppSettings {
  language?: string;
  theme?: ThemeSettings;
  approvals?: ApprovalSettings;
  runtime?: RuntimeSettings;
  llmPool?: LlmPoolEntry[];
  mcpServers?: McpServerConfig[];
  babe?: BabeSettings;
  [key: string]: unknown;
}
