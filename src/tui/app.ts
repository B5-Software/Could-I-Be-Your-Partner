/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 * Copyright (c) 2026 B5-Software
 *
 * This file is part of Could I Be Your Partner.
 *
 * TUI 应用状态机：键事件 + Agent 运行时事件 → 视图状态。
 *
 * 本模块**不接触终端**（不读 stdin / 不写 stdout）：屏幕参数由调用方给，
 * 帧渲染交给 views.composeFrame，退出/响铃等副作用走 onQuit 回调。
 * 因此可以用脚本化键事件 + 字符串屏幕做完整自动化测试。
 */

'use strict';

const { LineEditor } = require('./editor.js') as {
  LineEditor: new (options?: { history?: string[] }) => EditorInstance;
};
const { extractTopicsFromText, extractConversationTopics, filterHistoriesByTopic } =
  require('../shared/topics') as {
    extractTopicsFromText: (text: string) => unknown;
    extractConversationTopics: (item: HistoryItem) => string[];
    filterHistoriesByTopic: (
      list: HistoryItem[],
      filter: unknown,
      topic: string,
      byTopic: boolean,
    ) => HistoryItem[];
  };
const { themeFromEnv, themeFromSettings } = require('./theme.js') as {
  themeFromEnv: () => Theme;
  themeFromSettings: (
    settings: SettingsState | null | undefined,
    env?: Record<string, string | undefined>,
    systemDark?: boolean | undefined,
  ) => Theme;
};
const {
  parseInput,
  suggestCommands,
  suggestArgs,
  expandCustomCommand,
  helpLines,
  loadCustomCommands,
  defaultCommandDirs,
} = require('./commands.js') as {
  parseInput: (
    text: string,
    options?: { customCommands?: Map<string, CustomCommand> },
  ) => ParsedInput;
  suggestCommands: (
    partial: string,
    options?: { customCommands?: Map<string, CustomCommand> },
  ) => CompletionItem[];
  suggestArgs: (
    name: string,
    argPrefix: string,
    context?: { modes?: string[]; models?: unknown[] },
  ) => CompletionItem[];
  expandCustomCommand: (command: CustomCommand, argText: string) => string;
  helpLines: (customCommands: Map<string, CustomCommand>) => string[];
  loadCustomCommands: (dirs: string[]) => Map<string, CustomCommand>;
  defaultCommandDirs: (options: {
    env?: Record<string, string | undefined>;
    workspace?: string;
  }) => string[];
};
const views = require('./views.js') as {
  composeFrame: (state: AppState, opts: { hints: string[]; inputHint?: string }) => Frame;
  summarizeArgs: (args: unknown, limit: number) => string;
  MODE_LABEL: Record<string, string>;
};
const { t, setLanguage, getLanguage, panel } = require('./text.js') as {
  t: (key: string, second?: unknown, third?: unknown) => string;
  setLanguage: (language: string) => unknown;
  getLanguage: () => string;
  panel: (domain: string, lang?: string) => Record<string, string>;
};
const { pointAt, selectedText } = require('./selection') as {
  pointAt: (
    transcript: Frame['transcript'],
    x: number,
    y: number,
    nearest?: boolean,
  ) => SelectionPoint | null;
  selectedText: (selection: SelectionState | null | undefined, lines: string[]) => string;
};
const { ConfigBrowser } = require('./config');
const { TranscriptSearch } = require('./transcript-search');
const { WalletBrowser } = require('./wallet');
const { QuantBrowser } = require('./quant');
const { SuperAgentBrowser } = require('./super-agent');

interface Theme {
  [key: string]: any;
}

interface KeyEvent {
  name: string;
  char: string;
  ctrl?: boolean;
  alt?: boolean;
  shift?: boolean;
  meta?: boolean;
  direction: string;
  button: string;
  press: boolean;
  motion?: boolean;
  x: number;
  y: number;
  [key: string]: any;
}

interface Attachment {
  name?: string;
  path?: string;
  isImage?: boolean;
  [key: string]: unknown;
}

interface CustomCommand {
  name: string;
  desc?: string;
  body?: string;
  agent?: string;
  group?: string;
  [key: string]: any;
}

interface ParsedInput {
  kind: string;
  text?: string;
  error?: string;
  name?: string;
  argText?: string;
  custom?: CustomCommand;
  [key: string]: any;
}

interface CompletionItem {
  label: string;
  value: string;
  description?: string;
  hint?: string;
  [key: string]: any;
}

interface CompletionState {
  kind: string;
  items: CompletionItem[];
  selected: number;
}

interface EditorUndoContext {
  text?: string;
  options?: Record<string, unknown>;
  [key: string]: unknown;
}

interface EditorInstance {
  value: string;
  cursor: number;
  history: string[];
  undoContext?: EditorUndoContext | null;
  readonly isEmpty: boolean;
  setValue(value: string): void;
  commit(): string;
  handleKey(key: KeyEvent | null | undefined): string;
  clear(): void;
  vertical(direction?: number): void;
}

interface SelectionPoint {
  line: number;
  column: number;
}

interface SelectionState {
  anchor: SelectionPoint;
  focus: SelectionPoint;
  dragging: boolean;
  moved: boolean;
  mouse: KeyEvent;
  [key: string]: any;
}

interface TodoItem {
  id: string;
  text?: string;
  done?: boolean;
  [key: string]: any;
}

interface HistoryMessage {
  role: string;
  name?: string;
  content?: string | Array<{ text?: string; [key: string]: any }>;
  reasoning?: string;
  reasoningKind?: string;
  attachments?: Attachment[];
  [key: string]: any;
}

interface HistoryItem {
  id: string;
  title?: string;
  date?: string;
  updatedAt?: string;
  ts?: number | string;
  conversationId?: string;
  [key: string]: any;
}

interface HistoryOptionTarget {
  id?: string;
  mode?: string;
  workspace?: string;
  title?: string;
  key?: string | null;
  [key: string]: any;
}

interface HistoryOption {
  label: string;
  value: string;
  target: HistoryOptionTarget;
  [key: string]: any;
}

interface LlmPoolEntry {
  id?: string;
  label?: string;
  provider?: string;
  model?: string;
  apiUrl?: string;
  apiKey?: string;
  contextLength?: number;
  vision?: boolean;
  effort?: string;
  intelligence?: number;
  priority?: number;
  enabled?: boolean;
  [key: string]: any;
}

interface SettingsLlm {
  model?: string;
  provider?: string;
  pool?: LlmPoolEntry[];
  activeEntryId?: string;
  [key: string]: any;
}

interface SettingsState {
  llm?: SettingsLlm;
  babe?: {
    initialAffection?: number;
    relationship?: { showMetrics?: boolean };
    [key: string]: any;
  };
  tui?: {
    thinkingExpanded?: boolean;
    mouse?: boolean;
    followGuiTheme?: boolean;
    animations?: boolean;
    [key: string]: any;
  };
  theme?: {
    mode?: string;
    accentColor?: string;
    backgroundColor?: string;
    [key: string]: any;
  };
  language?: string;
  tarotVisible?: boolean;
  [key: string]: any;
}

interface RelationshipMetrics {
  affection: number;
  [key: string]: number;
}

interface RelationshipInfo {
  metrics: RelationshipMetrics;
  daysTogether?: number;
  memories: Array<{ content: string; [key: string]: any }>;
  stage?: string;
  ok?: boolean;
  error?: string;
  [key: string]: any;
}

interface ClaudeModel {
  name: string;
  id: string;
  contextLength?: number;
  [key: string]: any;
}

interface ClaudeAccount {
  label: string;
  plan: string;
  id: string;
  [key: string]: any;
}

interface ClaudeStatus {
  ok?: boolean;
  error?: string;
  pending?: { url?: string; [key: string]: any } | null;
  activeId?: string;
  accounts: ClaudeAccount[];
  [key: string]: any;
}

interface ClaudeResult {
  ok?: boolean;
  error?: string;
  pending?: unknown;
  [key: string]: any;
}

interface ClaudeModelsResult extends ClaudeResult {
  models: ClaudeModel[];
}

interface RuntimeApi {
  onBabeRelationshipChanged?: (
    listener: (relationship: RelationshipInfo | null | undefined) => void,
  ) => () => void;
  onClaudeChanged?: (listener: (state: ClaudeStatus) => void) => () => void;
  babeRelationshipGet?: () =>
    Promise<RelationshipInfo | null | undefined> | RelationshipInfo | null | undefined;
  updatesInstall: () => Promise<{ ok?: boolean; error?: string; restartIssue?: string }>;
  updatesStatus: () => Promise<{ kind?: string; phase?: string; [key: string]: any }>;
  updatesStart: () => Promise<unknown>;
  detectEnvironment: () => Promise<unknown>;
  remoteCall: (
    method: string,
    params: Record<string, unknown>,
  ) => Promise<{ ok?: boolean; error?: string; result?: any }>;
  claudeStatus: () => Promise<ClaudeStatus>;
  claudeLogin: () => Promise<ClaudeResult>;
  claudeCode: (text: string) => Promise<ClaudeResult>;
  claudeCancel: () => Promise<ClaudeResult>;
  claudeLogout: (id: string | undefined) => Promise<ClaudeResult>;
  claudeModels: () => Promise<ClaudeModelsResult>;
  claudeSwitch: (id: unknown) => Promise<{ ok?: boolean; error?: string }>;
  setSettings: (settings: Record<string, unknown>) => Promise<unknown>;
  [key: string]: any;
}

interface UsageInfo {
  prompt?: number;
  completion?: number;
  total?: number;
  [key: string]: any;
}

interface UsageWindow {
  label?: string;
  period?: string;
  usedPercent?: number;
  resetsAt?: string | number;
  [key: string]: any;
}

interface SubscriptionUsageInfo {
  windows?: UsageWindow[];
  subscription?: unknown;
  equivalent?: unknown;
  mode?: string;
  [key: string]: any;
}

interface ContextInfo {
  used?: number;
  max?: number;
  reserve?: number;
  pct?: number;
  exact?: boolean;
  [key: string]: any;
}

interface CompactionInfo {
  phase?: string;
  finishedAt?: number;
  beforeTokens?: unknown;
  afterTokens?: unknown;
  [key: string]: any;
}

interface BootState {
  progress?: number;
  ready?: boolean;
  failed?: boolean;
  detail?: string;
  [key: string]: any;
}

interface UsageStats {
  prompt?: unknown;
  completion?: unknown;
  total?: unknown;
  [key: string]: any;
}

interface TodoResult {
  ok?: boolean;
  error?: string;
  minimalMode?: boolean;
  [key: string]: any;
}

interface GoalInfo {
  status?: string;
  objective?: unknown;
  turnsExecuted?: unknown;
  tokensUsed?: unknown;
  [key: string]: any;
}

interface SessionInfo {
  key: string;
  profile?: string | null;
  mode?: string;
  status?: string;
  busy?: boolean;
  title?: string;
  temporary?: boolean;
  minimalMode?: boolean;
  workspacePath?: string;
  hostWorkspacePath?: string;
  affection?: number | null;
  model?: string;
  conversationId?: string;
  [key: string]: any;
}

interface RuntimeStats {
  usage?: UsageInfo;
  context?: ContextInfo;
  compaction?: CompactionInfo | null;
  costUSD?: number;
  subscriptionUsage?: SubscriptionUsageInfo | null;
  relationship?: RelationshipInfo | null;
  affection?: number | null;
  [key: string]: any;
}

interface SessionDetails {
  messages?: HistoryMessage[];
  pendingInteraction?: RuntimeEvent | null;
  [key: string]: any;
}

interface ViewSession {
  mode: string;
  title?: string;
  conversationId?: string;
  workspacePath?: string;
  temporary?: boolean;
  minimalMode?: boolean;
  [key: string]: any;
}

interface ViewResult {
  session: ViewSession;
  messages: unknown[];
  llmOverride?: unknown;
  [key: string]: any;
}

interface OpenHistoryResult {
  ok?: boolean;
  error?: string;
  title?: string;
  minimalMode?: boolean;
  affection?: number | null;
  relationship?: RelationshipInfo | null;
  messages?: HistoryMessage[];
  [key: string]: any;
}

interface UndoResult {
  ok?: boolean;
  error?: string;
  text?: string;
  attachments?: Attachment[];
  quote?: unknown;
  excludedTopics?: unknown;
  [key: string]: any;
}

interface WorkspaceDirectoriesResult {
  ok?: boolean;
  error?: string;
  path: string;
  parent?: string;
  home?: string;
  roots?: string[];
  directories?: Array<{ name: string; path: string; [key: string]: any }>;
  [key: string]: any;
}

interface SessionModelsResult {
  entries?: Array<{
    id?: string;
    label?: string;
    model?: string;
    provider?: string;
    default?: boolean;
    [key: string]: any;
  }>;
  model?: string;
  selected?: string;
  busy?: boolean;
  effort?: string;
  variants?: Array<{ id: string; [key: string]: any }>;
  [key: string]: any;
}

interface TuiRuntime {
  api?: RuntimeApi;
  boot?: BootState;
  backendEngine?: string;
  availableEngines?: { node: boolean; rust: boolean; [key: string]: any };
  features?: Record<string, unknown> | null;
  onEvent(listener: (event: RuntimeEvent) => void): () => void;
  getSystemTheme?: () =>
    | Promise<{ shouldUseDarkColors?: boolean } | null | undefined>
    | { shouldUseDarkColors?: boolean }
    | null
    | undefined;
  getSettings: () => Promise<SettingsState>;
  setLanguage?: (language: string) => unknown;
  listSessions: () => SessionInfo[];
  getSession: (key: string | null | undefined) => SessionInfo | null | undefined;
  getTodos: () => Promise<TodoItem[]> | TodoItem[];
  toggleTodo: (id: unknown) => Promise<TodoResult>;
  createSession: (options: Record<string, unknown>) => Promise<unknown>;
  close: (key: string | null | undefined) => Promise<unknown>;
  prepareWorkspace?: (
    key: string,
    workspacePath: string | undefined,
    options: { local?: boolean },
  ) => Promise<
    { ok?: boolean; error?: string; workspacePath?: string; hostPath?: string } | null | undefined
  >;
  isFeatureSupported?: (feature: string) => boolean;
  switchBackendEngine?: (
    engine: string,
    options: { force: boolean },
  ) => Promise<{ ok?: boolean; error?: string } | null | undefined>;
  openVmDesktop?: () => Promise<{ ok?: boolean; error?: string } | null | undefined>;
  sendMessage: (
    key: string | null | undefined,
    text: string,
    attachments: Attachment[],
    ...rest: unknown[]
  ) => Promise<{ ok?: boolean; error?: string; workspacePath?: string } | null | undefined>;
  respond: (
    key: string | null | undefined,
    payload: unknown,
  ) => Promise<{ ok?: boolean; error?: string } | null | undefined>;
  getSessionDetails?: (key: string) => SessionDetails | null | undefined;
  getStats?: (key: string | null | undefined) => RuntimeStats | null | undefined;
  getView: (key: string | null | undefined) => Promise<ViewResult | null | undefined>;
  getSubscriptionUsage?: (
    key: string | null | undefined,
    options?: Record<string, unknown>,
  ) => Promise<SubscriptionUsageInfo | null | undefined> | SubscriptionUsageInfo | null | undefined;
  listLocalWorkspaceDirectories?: (
    directory: string | undefined,
  ) => Promise<WorkspaceDirectoriesResult | null | undefined>;
  syncWorkspace: (
    key: string | null | undefined,
  ) => Promise<{ ok?: boolean; error?: string } | null | undefined>;
  setWorkspace: (
    key: string | null | undefined,
    directory: string,
    options: unknown,
  ) => Promise<
    { ok?: boolean; error?: string; workspacePath?: string; hostPath?: string } | null | undefined
  >;
  deleteHistory: (
    mode: string,
    id: unknown,
    workspace: unknown,
  ) => Promise<{ ok?: boolean; error?: string } | null | undefined>;
  renameHistory: (
    mode: string,
    id: unknown,
    title: string,
    workspace: unknown,
  ) => Promise<{ ok?: boolean; error?: string } | null | undefined>;
  setTitle: (
    key: string,
    title: string,
  ) => Promise<{ ok?: boolean; error?: string } | null | undefined>;
  openHistory: (
    key: string | null | undefined,
    id: unknown,
  ) => Promise<OpenHistoryResult | null | undefined>;
  undo: (key: string | null | undefined) => Promise<UndoResult>;
  getSessionModels: (
    key: string | null | undefined,
    options?: unknown,
  ) => Promise<SessionModelsResult | null | undefined>;
  setSessionReasoning: (
    key: string | null | undefined,
    choice: string | null,
  ) => Promise<{ ok?: boolean; error?: string }>;
  setMinimalMode: (
    key: string | null | undefined,
    enabled: boolean,
  ) => Promise<TodoResult | null | undefined>;
  openCurrentDirectory: (
    key: string | null | undefined,
  ) => Promise<{ ok?: boolean; error?: string; code?: string; path?: string }>;
  listHistory: (
    mode: string,
    workspace: string | undefined,
  ) => Promise<HistoryItem[] | null | undefined>;
  goalCommand: (
    key: string | null | undefined,
    action: string,
    text: string,
  ) => Promise<GoalInfo | null | undefined>;
  stop: (key: string | null | undefined) => unknown;
  agentAction: (key: string | null | undefined, action: string, args?: unknown[]) => Promise<any>;
  selectSessionModel?: (
    key: string | null | undefined,
    id: unknown,
  ) => Promise<{ view?: { model?: string } | null } | null | undefined>;
  saveSettings?: (settings: Record<string, unknown>) => Promise<SettingsState>;
  configureSession?: (
    key: string | null | undefined,
    options: Record<string, unknown>,
  ) => Promise<unknown>;
  [key: string]: any;
}

interface PreferencesLike {
  load: () =>
    | Promise<{ thinkingExpanded?: boolean } | null | undefined>
    | { thinkingExpanded?: boolean }
    | null
    | undefined;
  save: (tui: Record<string, unknown>) => Promise<unknown> | unknown;
}

interface ModalOption {
  label?: string;
  value?: any;
  hint?: string;
  select?: any;
  description?: unknown;
  [key: string]: any;
}

interface UsageRow {
  label?: unknown;
  pct?: number;
  detail?: string;
  [key: string]: any;
}

interface ModalState {
  kind: string;
  colorKey?: string;
  title?: string;
  subtitle?: string;
  error?: string;
  body?: string;
  footer?: string;
  options?: ModalOption[];
  selected?: number;
  scrollOffset?: number;
  manualScroll?: boolean;
  inputMode?: boolean;
  masked?: boolean;
  busy?: boolean;
  editor?: EditorInstance;
  usageRows?: UsageRow[];
  entries?: LlmPoolEntry[];
  models?: ClaudeModel[];
  [key: string]: any;
}

interface ToastState {
  text?: string;
  type?: string;
  expiresAt?: number;
  retry?: {
    attempt?: number;
    status?: string | number;
    kind?: string;
    reason?: string;
    error?: string;
    [key: string]: any;
  } | null;
  retryAt?: number;
  [key: string]: any;
}

interface SearchState {
  active?: boolean;
  editor: EditorInstance;
  hint?: string;
  query?: string;
  [key: string]: any;
}

interface RuntimeEvent {
  type?: string;
  [key: string]: any;
}

interface FramePoint {
  column: number;
  index: number;
}

interface Frame {
  lines: string[];
  title?: string;
  palette?: { foreground?: any; background?: any };
  mouseEnabled?: boolean;
  hideCursor?: boolean;
  cursor?: { row: number; col: number };
  scroll?: { offset?: number; maxOffset?: number; totalLines?: number };
  transcript?: { lines: string[]; rowLines: Array<number | null> };
  hits?: {
    scrollBottom?: { row: number; from: number; to: number };
    modal: Array<{ row: number; index: number }>;
    completion: Array<{ row: number; index: number }>;
    input: Array<{ row: number; points: FramePoint[] }>;
    modalBounds?: { top: number; height: number };
  };
  toastBounds?: { top: number; left: number; width: number; height: number } | null;
  [key: string]: any;
}

interface SessionView {
  state: AppState;
  editor: EditorInstance;
  attachments: Attachment[];
  tools: Map<string, TuiMessage>;
  stream: TuiMessage | null;
  started: number;
}

interface TuiMessage {
  kind?: string;
  role?: string;
  name?: string;
  status?: string;
  [key: string]: any;
}

interface AppState {
  theme: Theme;
  width: number;
  height: number;
  mode: string;
  messages: TuiMessage[];
  modal: ModalState | null;
  running: boolean;
  blink: boolean;
  spinnerFrame: number;
  spinnerLabel: string;
  elapsedMs: number;
  scrollOffset: number;
  toast: ToastState | null;
  title: string;
  model: string;
  workspace: string;
  affection?: number | null;
  usage: UsageInfo | null;
  costUSD: number;
  context: ContextInfo | null;
  compaction: CompactionInfo | null;
  boot: BootState | null;
  thinkingExpanded: boolean;
  todos: TodoItem[];
  editorText: string;
  editorCursor: number;
  selection?: SelectionState | null;
  settings?: SettingsState;
  scrollLineCount?: number;
  completion?: CompletionState | null;
  search?: SearchState | null;
  hostWorkspace?: string;
  workspaceError?: string;
  minimalMode?: boolean;
  temporary?: boolean;
  relationship?: RelationshipInfo | null;
  subscriptionUsage?: SubscriptionUsageInfo | null;
  initialAffection?: number;
  now?: number;
  [key: string]: any;
}

interface ConfigBrowserLike {
  open(query?: string): Promise<unknown>;
  handle(key: unknown): boolean;
}

interface WalletBrowserLike {
  open(): Promise<unknown>;
  disposeSensitive(): void;
  changed(): Promise<unknown>;
  text(key: string): string;
  notify(text: string): void;
}

interface QuantBrowserLike {
  open(): Promise<unknown>;
  menu(
    title: string,
    options: Array<{ value: string; label: string }>,
    choose: (action: string) => Promise<unknown> | unknown,
    body?: string,
    back?: () => unknown,
  ): unknown;
}

interface SuperAgentBrowserLike {
  open(): Promise<unknown>;
}

interface SystemPanelsLike {
  openLogs(): Promise<unknown>;
  openAppData(): Promise<unknown>;
}

interface TranscriptSearchLike {
  open(): void;
  handle(key: KeyEvent | null | undefined): boolean;
  update(lines: string[], rowCount: number): void;
}

interface QuestionnaireLike {
  interaction?: RuntimeEvent | null;
  answers?: unknown[];
  error?: string;
  busy?: boolean;
  escape(modal: ModalState): ModalState | null;
  move(modal: ModalState, direction: number): ModalState;
  answerInput(modal: ModalState): unknown;
  choose(modal: ModalState, index: number): unknown;
  build(index: number): ModalState;
}

interface TuiAppOptions {
  runtime?: TuiRuntime;
  theme?: Theme;
  onQuit?: () => void;
  onCopy?: (text: string) => unknown;
  preferences?: PreferencesLike;
  clock?: () => number;
  history?: string[];
  width?: number;
  height?: number;
  env?: Record<string, string | undefined>;
}

interface StartOptions {
  mode?: string;
  workspacePath?: string;
  workspaceLocal?: boolean;
}

interface NewSessionOptions {
  temporary?: boolean;
  local?: boolean;
}

interface ModelPoolState {
  busy: boolean;
  selected: string;
  currentModel: string;
  currentProvider: string;
  effort: string;
  entries: LlmPoolEntry[];
}

const MODES: string[] = ['chat', 'babe', 'code'];
const isAgentRunning = (status: unknown): boolean => status === 'running' || status === 'working';

class TuiApp {
  declare runtime: TuiRuntime;
  declare theme: Theme;
  declare onQuit: () => void;
  declare onCopy: (text: string) => unknown;
  declare preferences: PreferencesLike | undefined;
  declare _thinkingExpanded: boolean;
  declare clock: () => number;
  declare editor: EditorInstance;
  declare attachments: Attachment[];
  declare env: Record<string, string | undefined>;
  declare customCommands: Map<string, CustomCommand>;
  declare _completionSelected: number;
  declare _completionDismissedText?: string | null;
  declare state: AppState;
  declare configBrowser: ConfigBrowserLike;
  declare walletBrowser: WalletBrowserLike;
  declare quantBrowser: QuantBrowserLike;
  declare superAgentBrowser: SuperAgentBrowserLike;
  declare systemPanels: SystemPanelsLike;
  declare transcriptSearch: TranscriptSearchLike;
  declare activeKey: string | null;
  declare quitArmedAt: number | null;
  declare _toolEntries: Map<string, TuiMessage>;
  declare _streamEntry: TuiMessage | null;
  declare _startedAt: number;
  declare _eventQueue: Promise<void>;
  declare _unsubscribe: (() => void) | null;
  declare _unsubscribeRelationship?: (() => void) | null;
  declare _unsubscribeClaude?: (() => void) | null;
  declare _pending: Promise<void>;
  declare _sessionViews: Map<string, SessionView>;
  declare _systemDark?: boolean;
  declare _claudeLoginUrl?: string;
  declare _disposed?: boolean;
  declare _mouseOption?: { modal: ModalState; index: number } | null;
  declare _mouseCompletion?: CompletionItem | null;
  declare _beforeTemporary?: string | null;

  constructor(options: TuiAppOptions = {}) {
    this.runtime = options.runtime as TuiRuntime;
    if (!this.runtime) throw new TypeError('TuiApp: runtime is required');
    this.theme = options.theme || themeFromEnv();
    this.onQuit = options.onQuit || (() => {});
    this.onCopy = options.onCopy || require('./clipboard').copyText;
    this.preferences = options.preferences;
    this._thinkingExpanded = true;
    this.clock = options.clock || (() => Date.now());
    this.editor = new LineEditor({ history: options.history || [] });
    this.attachments = [];
    this.env = options.env || (typeof process !== 'undefined' ? process.env : {});
    this.customCommands = new Map();
    this._completionSelected = 0;

    this.state = {
      theme: this.theme,
      width: options.width || 100,
      height: options.height || 30,
      mode: 'chat',
      messages: [],
      modal: null,
      running: false,
      blink: true,
      spinnerFrame: 0,
      spinnerLabel: t('ui.tui.spinnerThinking'),
      elapsedMs: 0,
      scrollOffset: 0,
      toast: null,
      title: '',
      model: '',
      workspace: '',
      affection: null,
      usage: null,
      costUSD: 0,
      context: null,
      compaction: null,
      boot: null, // VM 启动中：{ progress, detail }；就绪/失败后置 null
      thinkingExpanded: true, // TUI-only persisted /thinking preference
      todos: [],
      editorText: '',
      editorCursor: 0,
    };

    this.configBrowser = new ConfigBrowser(this);
    this.walletBrowser = new WalletBrowser(this);
    this.quantBrowser = new QuantBrowser(this);
    this.superAgentBrowser = new SuperAgentBrowser(this);
    this.systemPanels = new (require('./system-panels').SystemPanels)(this);
    this.transcriptSearch = new TranscriptSearch(this);
    this.activeKey = null;
    this.quitArmedAt = null;
    this._toolEntries = new Map(); // callId / seq → 工具条目
    this._streamEntry = null;
    this._startedAt = 0;
    this._eventQueue = Promise.resolve();
    this._unsubscribe = null;
    this._pending = Promise.resolve();
    this._sessionViews = new Map();
  }

  // ---------------------------------------------------------------- 生命周期函数

  /** 启动：建会话、订阅事件、渲染欢迎语 */
  async start(opts: StartOptions = {}) {
    const mode = MODES.includes(opts.mode as string) ? (opts.mode as string) : 'chat';
    this.state.mode = mode;
    this._unsubscribe = this.runtime.onEvent((event) => {
      if (event.type === 'wallet-changed') void this.walletBrowser.changed().catch(() => {});
      if (event.type === 'quant-exchange-changed' && this.state.modal?.exchangeEnv === event.env)
        void this.state.modal!.refreshExchange?.().catch(() => {});
      if (event.type === 'wallet-allowance-monitor')
        this.walletBrowser.notify(
          this.walletBrowser.text(
            event.reason === 'attention'
              ? 'portfolioMonitorAttentionNotice'
              : 'portfolioMonitorIncreaseNotice',
          ),
        );
      this._eventQueue = this._eventQueue
        .then(() => this.handleRuntimeEvent(event))
        .catch(() => {});
    });
    this._unsubscribeRelationship = this.runtime.api?.onBabeRelationshipChanged?.(
      (relationship) => {
        if (!relationship?.metrics) return;
        for (const state of new Set([
          this.state,
          ...[...this._sessionViews.values()].map((view) => view.state),
        ])) {
          if (state.mode === 'babe') {
            state.relationship = relationship;
            state.affection = Math.round(relationship.metrics.affection);
          }
        }
      },
    );
    this._unsubscribeClaude = this.runtime.api?.onClaudeChanged?.((state) => {
      if (state.pending?.url && this._claudeLoginUrl !== state.pending.url) {
        this._claudeLoginUrl = state.pending.url;
        this.pushEntry({ kind: 'notice', text: state.pending.url });
      }
      if (!state.pending && state.activeId)
        this.pushEntry({
          kind: 'notice',
          text: t('ui.tui.claudeReady'),
        });
      if (state.error) this.pushEntry({ kind: 'notice', text: state.error });
    });

    try {
      this._systemDark = (await this.runtime.getSystemTheme?.())?.shouldUseDarkColors;
      const settings = await this.runtime.getSettings();
      const model = settings && settings.llm ? settings.llm.model : '';
      this.state.model = model || '';
      if (settings && settings.babe && typeof settings.babe.initialAffection === 'number') {
        this.state.initialAffection = settings.babe.initialAffection;
      }
      this._applySettings(settings);
    } catch {
      /* 设置读取失败不阻塞启动 */
    }
    if (this._disposed) return this;
    if (this.preferences && !this.state.settings?.tui) {
      try {
        const saved = await this.preferences.load();
        this._thinkingExpanded = saved?.thinkingExpanded !== false;
        this.state.thinkingExpanded = this._thinkingExpanded;
      } catch {
        /* Default to showing complete reasoning. */
      }
    }
    if (this._disposed) return this;
    // Create the first view with the saved language, appearance and affection.
    const existing =
      !opts.workspacePath &&
      this.runtime
        .listSessions?.()
        .filter(
          (session) => session.mode === mode && (!session.profile || session.profile === 'default'),
        )
        .at(-1);
    if (existing) await this._switchSession(existing.key);
    else await this.newSession(mode, opts.workspacePath, { local: opts.workspaceLocal });
    if (typeof this.runtime.getTodos === 'function')
      this.state.todos = await this.runtime.getTodos();
    this.pushEntry({
      kind: 'notice',
      text: t('ui.tui.brand'),
    });
    this._reloadCustomCommands();
    return this;
  }

  /**
   * 沿用 GUI 的设置项：主题（dark/light/system）、强调色、界面语言。
   * CIBYP_TUI_THEME 显式指定时优先于设置。
   */
  _applySettings(settings: SettingsState | null | undefined) {
    if (!settings) return;
    this.theme = themeFromSettings(settings, this.env, this._systemDark);
    if (settings.tui) this._thinkingExpanded = settings.tui.thinkingExpanded !== false;
    this.state.thinkingExpanded = this._thinkingExpanded;
    this.state.theme = this.theme;
    for (const [key, view] of this._sessionViews) {
      view.state.settings = settings;
      view.state.theme = this.theme;
      view.state.thinkingExpanded = this._thinkingExpanded;
      view.state.tarotVisible = settings.tarotVisible !== false;
      view.state.model = this.runtime.getSession?.(key)?.model || settings.llm?.model || '';
    }
    this.state.settings = settings;
    this.state.tarotVisible = settings.tarotVisible !== false;
    this.state.model =
      this.runtime.getSession?.(this.activeKey)?.model || settings.llm?.model || '';
    // 界面语言：中文为源文（回退），en/de 走 i18n 词典（与 GUI 的 settings.language 一致）
    try {
      const language = settings.language || 'zh-CN';
      setLanguage(language);
      const globalI18n = globalThis as typeof globalThis & {
        i18nSetLanguage?: (language: string) => void;
      };
      if (typeof this.runtime.setLanguage === 'function') {
        this.runtime.setLanguage(language);
      } else if (typeof globalI18n.i18nSetLanguage === 'function') {
        globalI18n.i18nSetLanguage(language);
      }
    } catch {
      /* 语言设置失败不阻塞 */
    }
  }

  async refreshSettings() {
    this._systemDark = (await this.runtime.getSystemTheme?.())?.shouldUseDarkColors;
    this._applySettings(await this.runtime.getSettings());
    this._reloadCustomCommands();
  }

  /** 重载自定义命令（用户目录 + 工作区目录） */
  _reloadCustomCommands() {
    this.customCommands = loadCustomCommands(
      defaultCommandDirs({ env: this.env, workspace: this.state.workspace || undefined }),
    );
    return this.customCommands;
  }

  dispose() {
    this.walletBrowser.disposeSensitive();
    this._disposed = true;
    if (this._unsubscribe) this._unsubscribe();
    this._unsubscribeRelationship?.();
    this._unsubscribeClaude?.();
    this._unsubscribe = null;
    for (const key of this._sessionViews.keys()) this.runtime.stop(key);
  }

  /** 等待事件队列排空（测试用） */
  settled() {
    return this._eventQueue;
  }

  /** 设置 VM 启动进度（null = 清除，进主界面） */
  setBootStatus(boot: BootState | null | undefined) {
    this.state.boot = boot && typeof boot === 'object' ? boot : null;
    if (this.state.boot) this.state.scrollOffset = 0;
  }

  resize(width: number, height: number) {
    this.state.selection = null;
    this.state.width = width;
    this.state.height = height;
    this.state.scrollOffset = 0;
  }

  /** 动画时钟（spinner / 闪烁 / 计时） */
  tick() {
    for (const view of this._sessionViews.values()) {
      if ((view.state.toast?.expiresAt as number) <= this.clock()) view.state.toast = null;
    }
    this.state.spinnerFrame =
      this.state.settings?.animations === false ? 0 : (this.state.spinnerFrame + 1) % 12;
    this.state.blink = this.state.settings?.animations === false ? false : !this.state.blink;
    const selection = this.state.selection;
    if (selection?.dragging && selection.moved) {
      const transcript = this.frame().transcript;
      if (transcript?.rowLines.length) {
        const direction =
          selection.mouse.y <= 2 ? 2 : selection.mouse.y >= transcript.rowLines.length ? -2 : 0;
        if (direction) {
          this._scroll(direction);
          this._extendSelection(selection.mouse);
        }
      }
    }
    if (this.state.running && this._startedAt) {
      this.state.elapsedMs = this.clock() - this._startedAt;
    }
  }

  /** 渲染一帧 */
  frame() {
    this.state.now = this.clock();
    this.state.editorText = this.editor.value;
    this.state.editorCursor = this.editor.cursor;
    this.state.completion = this._computeCompletion();
    let frame = views.composeFrame(this.state, {
      hints: this._footerHints(),
      inputHint: this._inputHint(),
    });
    if (this.state.search) {
      const locate = this.state.search.locate;
      this.transcriptSearch.update(
        frame.transcript?.lines || [],
        frame.transcript?.rowLines.length || 10,
      );
      if (locate) {
        this.state.scrollLineCount = frame.scroll?.totalLines;
        frame = views.composeFrame(this.state, {
          hints: this._footerHints(),
          inputHint: this.state.search.hint,
        });
      }
    }
    this.state.scrollOffset = frame.scroll?.offset || 0;
    this.state.scrollLineCount = frame.scroll?.totalLines;
    frame.title = this.state.title;
    frame.palette = { foreground: this.theme.text, background: this.theme.background };
    frame.mouseEnabled = this.state.settings?.tui?.mouse !== false;
    return frame;
  }

  /** Bound navigation using the same wrapped lines and viewport as rendering. */
  _scroll(delta: number) {
    const { offset = 0, maxOffset = 0 } = this.frame().scroll || {};
    this.state.scrollOffset = Math.max(0, Math.min(maxOffset, offset + delta));
  }

  /** 输入框上方的补全面板（命令 / 参数） */
  _computeCompletion() {
    const text = this.editor.value;
    // Esc 关闭过面板：同一段文本不再弹出，直到文本变化
    if (this._completionDismissedText != null) {
      if (this._completionDismissedText === text) return null;
      this._completionDismissedText = null;
    }
    const trimmed = text.trimStart();
    if (!trimmed.startsWith('/')) return null;
    const hasSpace = /\s/.test(trimmed);
    if (!hasSpace) {
      const items = suggestCommands(trimmed, {
        customCommands: this.customCommands,
      });
      if (items.length === 0) return null;
      return {
        kind: 'command',
        items,
        selected: Math.min(this._completionSelected, items.length - 1),
      };
    }
    const spaceIndex = trimmed.search(/\s/);
    const name = trimmed.slice(1, spaceIndex).toLowerCase();
    const argPrefix = trimmed.slice(spaceIndex + 1);
    if (/\s/.test(argPrefix)) return null;
    const items = suggestArgs(name, argPrefix, {
      modes: MODES,
      models: this.state.settings?.llm?.pool || [],
    });
    if (items.length === 0) return null;
    return {
      kind: 'arg',
      items,
      selected: Math.min(this._completionSelected, items.length - 1),
    };
  }

  /** 补全面板按键；返回 true=已消费，'submit'=接受并执行 */
  _handleCompletionKey(key: KeyEvent | null | undefined): boolean | 'submit' {
    const completion = this.state.completion;
    if (!completion || !key) return false;
    const items = completion.items;
    if (key.name === 'escape') {
      this._completionSelected = 0;
      this.state.completion = null;
      this._completionDismissedText = this.editor.value;
      return true;
    }
    if (key.name === 'up' || (key.name === 'char' && key.ctrl && key.char === 'p')) {
      this._completionSelected = (completion.selected + items.length - 1) % items.length;
      return true;
    }
    if (key.name === 'down' || (key.name === 'char' && key.ctrl && key.char === 'n')) {
      this._completionSelected = (completion.selected + 1) % items.length;
      return true;
    }
    if (key.name === 'tab') {
      this._acceptCompletion(items[completion.selected]);
      return true;
    }
    if (key.name === 'enter' && !key.alt && completion.kind === 'command') {
      // 命令补全面板打开时回车 = 补全并执行选中命令
      this._acceptCompletion(items[completion.selected]);
      return 'submit';
    }
    return false;
  }

  /** 把选中的补全项写回输入框 */
  _acceptCompletion(item: CompletionItem | null | undefined) {
    if (!item) return;
    const text = this.editor.value;
    const trimmed = text.trimStart();
    const lead = text.length - trimmed.length;
    if (this.state.completion && this.state.completion.kind === 'arg') {
      const spaceIndex = trimmed.search(/\s/);
      const head = text.slice(0, lead + spaceIndex + 1);
      this.editor.setValue(head + item.value + ' ');
    } else {
      this.editor.setValue(item.value + (item.hint ? ' ' : ''));
    }
    this._completionSelected = 0;
    // 接受补全后对同一段文本不再弹出（避免刚补完又弹建议）
    this._completionDismissedText = this.editor.value;
  }

  // ---------------------------------------------------------------- 键事件

  /** @returns {Promise<boolean>} 是否消费了该按键 */
  async handleKey(key: KeyEvent | null | undefined): Promise<boolean> {
    const state = this.state;
    if (!(key?.ctrl && key.name === 'char' && ['c', 'd'].includes(key.char)))
      this.quitArmedAt = null;
    if (!this.state.toast?.expiresAt) this.state.toast = null;
    // 先刷新补全面板：面板必须与当前输入同步，
    // 否则文本变化后回车会"补全"成陈旧建议（吞掉已输入的参数）。
    this.state.completion = this._computeCompletion();
    try {
      return await this._dispatchKey(key);
    } catch (error) {
      state.messages.push({
        kind: 'system',
        text: (error as { message?: string }).message || String(error),
      });
      return true;
    } finally {
      this.state.completion = this._computeCompletion();
    }
  }

  async _dispatchKey(key: KeyEvent | null | undefined): Promise<boolean> {
    if (this.state.boot || !this.activeKey) {
      if (key?.name === 'escape' || (key?.ctrl && ['c', 'd'].includes(key.char))) this.onQuit();
      return true;
    }
    if (key?.name === 'mouse') return this._handleMouse(key!);
    if (key?.name === 'wheel') return this._handleWheel(key!);
    if (this.state.selection && key?.ctrl && key.char === 'c') {
      const text = selectedText(this.state.selection, this.frame().transcript?.lines || []);
      if (text) {
        try {
          await this.onCopy(text);
          this.state.toast = { text: t('ui.tui.copied') };
        } catch (error) {
          this.state.toast = {
            text: (error as { message?: string }).message || String(error),
          };
        }
        return true;
      }
    }
    if (this.state.selection && key?.name === 'escape') {
      this.state.selection = null;
      return true;
    }
    if (!['wheel', 'pageup', 'pagedown'].includes(key?.name as string)) this.state.selection = null;
    if (this.state.modal?.kind?.startsWith('config')) return this.configBrowser.handle(key);
    if (this.state.modal) return this._handleModalKey(key);
    if (key!.ctrl && key!.char === 'f') {
      this.transcriptSearch.open();
      return true;
    }
    if (this.transcriptSearch.handle(key)) return true;

    const completionResult = this._handleCompletionKey(key);
    if (completionResult === 'submit') {
      const text = this.editor.commit();
      this._completionSelected = 0;
      await this._submit(text);
      return true;
    }
    if (completionResult) return true;

    const global = await this._handleGlobalKey(key);
    if (global) return true;

    const result = this.editor.handleKey(key);
    if (result === 'submit') {
      const text = this.editor.commit();
      this._completionSelected = 0;
      await this._submit(text);
      return true;
    }
    return result === 'handled';
  }

  async _handleGlobalKey(key: KeyEvent | null | undefined): Promise<boolean> {
    if (!key) return false;
    if (key.name === 'wheel') {
      // 鼠标滚轮：滚动聊天记录（历史调阅只走 ↑↓/Ctrl+P/N，不再被滚轮触发）
      const step = key.ctrl ? Math.floor(this.state.height / 2) : 3;
      this._scroll(key.direction === 'up' ? step : -step);
      if (this.state.selection?.dragging) this._extendSelection(this.state.selection.mouse);
      return true;
    }
    if (key.name === 'escape') {
      if (this.state.running) {
        this._stop();
      } else if (!this.editor.isEmpty) {
        this.editor.clear();
      }
      return true;
    }
    if (key.name === 'char' && key.ctrl && key.char === 'c') {
      return this._armQuitOrStop();
    }
    if (key.name === 'char' && key.ctrl && key.char === 'd') {
      if (this.editor.isEmpty) return this._armQuitOrStop();
      return false; // 非空输入交给编辑器（删除）
    }
    if (key.name === 'char' && key.ctrl && key.char === 'l') {
      this.state.scrollOffset = 0;
      return true;
    }
    if (key.name === 'char' && key.ctrl && key.char === 't') {
      this._openTodoModal();
      return true;
    }
    if (key.name === 'char' && key.ctrl && key.char === 'r') {
      await this._openHistoryModal();
      return true;
    }
    if (key.name === 'tab' && key.shift) {
      const next = MODES[(MODES.indexOf(this.state.mode) + 1) % MODES.length];
      await this.newSession(next);
      return true;
    }
    if (key.name === 'pageup') {
      this._scroll(Math.floor(this.state.height / 2));
      return true;
    }
    if (key.name === 'pagedown') {
      this._scroll(-Math.floor(this.state.height / 2));
      return true;
    }
    return false;
  }

  async _handleMouse(key: KeyEvent): Promise<boolean> {
    if (this.state.settings?.tui?.mouse === false || key.shift) return true;
    if (key.button === 'right' && key.press && this.state.selection?.moved) {
      await this._copySelection();
      return true;
    }
    if (key.button !== 'left') return true;
    const frame = this.frame();
    const toast = frame.toastBounds;
    if (
      toast &&
      key.y > toast.top &&
      key.y <= toast.top + toast.height &&
      key.x > toast.left &&
      key.x <= toast.left + toast.width
    )
      return true;
    const bottom = frame.hits?.scrollBottom;
    if (
      bottom &&
      key.press &&
      !key.motion &&
      key.y === bottom.row &&
      key.x >= bottom.from &&
      key.x <= bottom.to
    ) {
      this.state.selection = null;
      this.state.scrollOffset = 0;
      return true;
    }
    const hit = frame.hits?.modal.find((item) => item.row === key.y);
    const modal = this.state.modal;
    if (modal && hit) {
      if (key.press && !key.motion) {
        modal.selected = hit.index;
        this._mouseOption = { modal, index: hit.index };
      } else if (!key.press) {
        const pressed = this._mouseOption;
        this._mouseOption = null;
        if (pressed?.modal === modal && pressed.index === hit.index && !modal.busy) {
          if (modal.kind.startsWith('config')) await this.configBrowser.handle({ name: 'enter' });
          else await this._chooseModalOption(hit.index);
        }
      }
      return true;
    }
    const input = frame.hits?.input.find((item) => item.row === key.y);
    if (input && key.press && !key.motion && key.x > 1 && key.x < this.state.width) {
      const editor = this.state.search?.active
        ? this.state.search.editor
        : modal?.inputMode
          ? modal.editor
          : !modal
            ? this.editor
            : null;
      if (editor) {
        const nearest = input.points.reduce((best, point) =>
          Math.abs(point.column - key.x) < Math.abs(best.column - key.x) ? point : best,
        );
        editor.cursor = nearest.index;
      }
      this.state.selection = null;
      this._mouseOption = null;
      return true;
    }
    const completion = frame.hits?.completion.find((item) => item.row === key.y);
    if (!modal && completion) {
      if (key.press && !key.motion) {
        this._completionSelected = completion.index;
        this._mouseCompletion = this.state.completion?.items[completion.index];
      } else if (!key.press) {
        const item = this.state.completion?.items[completion.index];
        // Complete on release, but leave execution to Enter so a misplaced
        // click cannot submit a destructive command.
        if (
          item?.value === this._mouseCompletion?.value &&
          item?.label === this._mouseCompletion?.label
        )
          this._acceptCompletion(item);
        this._mouseCompletion = null;
      }
      return true;
    }
    if (modal) {
      this._mouseOption = null;
      return true;
    }
    const selection = this.state.selection;
    if (!key.press) {
      if (selection?.dragging) {
        this._extendSelection(key);
        selection.dragging = false;
        if (selection.moved) await this._copySelection();
      }
      return true;
    }
    if (key.motion) {
      if (selection?.dragging) this._extendSelection(key);
      return true;
    }
    const anchor = pointAt(frame.transcript, key.x, key.y);
    this.state.selection = anchor
      ? { anchor, focus: anchor, dragging: true, moved: false, mouse: key }
      : null;
    return true;
  }

  async _handleWheel(key: KeyEvent): Promise<boolean> {
    if (
      this.state.settings?.tui?.mouse === false ||
      key.shift ||
      !['up', 'down'].includes(key.direction)
    )
      return true;
    const frame = this.frame();
    if (this.state.modal?.kind?.startsWith('config')) return this.configBrowser.handle(key);
    if (this.state.modal) return this._handleModalKey(key);
    if (frame.hits?.completion.some((hit) => hit.row === key.y)) {
      this._completionSelected = Math.max(
        0,
        Math.min(
          (this.state.completion?.items.length || 1) - 1,
          this._completionSelected + (key.direction === 'up' ? -1 : 1),
        ),
      );
      return true;
    }
    if (frame.hits?.input.some((hit) => hit.row === key.y)) {
      const editor = this.state.search?.active ? this.state.search.editor : this.editor;
      editor.vertical(key.direction === 'up' ? -1 : 1);
      return true;
    }
    if (!frame.transcript) return true;
    const maxRow = Math.max(frame.transcript.rowLines.length, frame.hits?.scrollBottom?.row || 0);
    if (key.y != null && (key.y < 1 || key.y > maxRow)) return true;
    return this._handleGlobalKey(key);
  }

  async _copySelection() {
    const text = selectedText(this.state.selection, this.frame().transcript?.lines || []);
    if (!text) return;
    try {
      await this.onCopy(text);
      this.state.toast = { text: t('ui.tui.copied') };
    } catch (error) {
      this.state.toast = { text: (error as { message?: string }).message };
    }
  }

  _extendSelection(mouse: KeyEvent) {
    const selection = this.state.selection;
    if (!selection) return;
    const focus = pointAt(this.frame().transcript, mouse.x, mouse.y, true);
    selection.mouse = mouse;
    if (focus) {
      selection.focus = focus;
      selection.moved ||=
        focus.line !== selection.anchor.line || focus.column !== selection.anchor.column;
    }
  }

  _armQuitOrStop() {
    if (this.state.running) {
      this._stop();
      return true;
    }
    const now = this.clock();
    if (this.quitArmedAt !== null && now - this.quitArmedAt < 3000) {
      this.onQuit();
      return true;
    }
    this.quitArmedAt = now;
    this.state.toast = { text: t('ui.tui.quitArm') };
    return true;
  }

  // ---------------------------------------------------------------- 模态

  async _handleModalKey(key: KeyEvent | null | undefined): Promise<boolean> {
    const modal = this.state.modal as ModalState;
    if (!key) return true;
    if (modal.kind === 'ask' && modal.questionnaire) {
      if (modal.busy) return true;
      const questionnaire = modal.questionnaire;
      if (key.name === 'char' && key.ctrl && ['c', 'd'].includes(key.char)) {
        this.state.modal = null;
        return this._armQuitOrStop();
      }
      if (key.name === 'escape') {
        this.state.modal = questionnaire.escape(modal);
        return true;
      }
      if (
        key.name === 'tab' ||
        ((!modal.inputMode || key.alt) && ['left', 'right'].includes(key.name))
      ) {
        this.state.modal = questionnaire.move(modal, key.name === 'left' || key.shift ? -1 : 1);
        return true;
      }
      if (modal.inputMode) {
        if (key.name === 'enter' && !key.alt && !key.shift)
          await this._applyQuestionAction(questionnaire.answerInput(modal), modal);
        else modal.editor!.handleKey(key);
        return true;
      }
      if (key.name === 'char' && !key.ctrl && !key.alt && key.char === ' ') {
        await this._chooseModalOption(modal.selected || 0);
        return true;
      }
    }
    if (
      ['pageup', 'pagedown'].includes(key.name) ||
      (key.name === 'wheel' && (modal.options?.length || 0) <= 1)
    ) {
      // Clamp before applying navigation, just like the message viewport.
      this.frame();
      if (modal.kind === 'ask') modal.manualScroll = true;
      modal.scrollOffset = Math.max(
        0,
        (modal.scrollOffset || 0) +
          (key.name === 'pageup' || key.direction === 'up' ? -1 : 1) *
            (key.name === 'wheel' ? 3 : Math.max(1, Math.floor(this.state.height / 2))),
      );
      if ((modal.options?.length || 0) > 1 && modal.kind !== 'ask') {
        const count = modal.options!.length;
        modal.selected = Math.max(
          0,
          Math.min(
            count - 1,
            (modal.selected || 0) +
              (key.name === 'pageup' ? -1 : 1) * Math.max(1, Math.floor(this.state.height / 2)),
          ),
        );
      }
      this.frame();
      return true;
    }
    if (key.name === 'escape') {
      this._cancelModal();
      return true;
    }
    if (key.name === 'char' && key.ctrl && ['c', 'd'].includes(key.char)) {
      this._cancelModal();
      return this._armQuitOrStop();
    }

    if (modal.inputMode) {
      // 问答的自由文本输入
      if (key.name === 'enter' && !key.alt) {
        if (modal.onSubmit) {
          await modal.onSubmit();
          return true;
        }
        const value = modal.editor!.value.trim();
        if (modal.kind === 'renameInput') {
          if (!value) {
            this.state.toast = { text: t('ui.tui.titleRequired') };
            return true;
          }
          const state = this.state;
          await this._renameSession(modal.target, value);
          if (state.modal === modal) state.modal = null;
        } else {
          this._answerQuestion(value, modal);
        }
        return true;
      }
      modal.editor!.handleKey(key);
      return true;
    }

    const options = modal.options || [];
    if (modal.kind === 'ask' && ['up', 'down', 'wheel'].includes(key.name))
      modal.manualScroll = false;
    const isChar = key.name === 'char';
    const plainChar = isChar && !key.ctrl && !key.alt;
    if (key.name === 'wheel') {
      // Wheel selection stops at the first and last option.
      if (key.direction === 'up') {
        modal.selected = Math.max(0, (modal.selected || 0) - 1);
      } else {
        modal.selected = Math.min(Math.max(0, options.length - 1), (modal.selected || 0) + 1);
      }
      return true;
    }
    if (
      key.name === 'up' ||
      (isChar && key.ctrl && key.char === 'p') ||
      (plainChar && key.char === 'k')
    ) {
      modal.selected =
        ((modal.selected as number) + options.length - 1) % Math.max(1, options.length);
      return true;
    }
    if (
      key.name === 'down' ||
      (isChar && key.ctrl && key.char === 'n') ||
      (plainChar && key.char === 'j')
    ) {
      modal.selected = ((modal.selected as number) + 1) % Math.max(1, options.length);
      return true;
    }
    if (key.name === 'enter' || (modal.kind === 'todo' && plainChar && key.char === ' ')) {
      await this._chooseModalOption(modal.selected);
      return true;
    }
    if (key.name === 'char' && !key.ctrl && !key.alt) {
      // 快捷键：模态自带 shortcuts 映射（审批 y/n/a 等），数字键序号速选
      const shortcut = modal.shortcuts && modal.shortcuts[key.char];
      if (shortcut != null) return this._chooseModalOption(shortcut) as unknown as boolean;
      if (/^[1-9]$/.test(key.char)) {
        const index = Number(key.char) - 1;
        if (index < options.length) return this._chooseModalOption(index) as unknown as boolean;
      }
    }
    return true;
  }

  async _chooseModalOption(index: number | undefined): Promise<void> {
    const modal = this.state.modal;
    if (!modal) return;
    const option = (modal.options || [])[index as number];
    if (!option) return;
    if (modal.onChoose) {
      modal.onDispose?.();
      this.state.modal = null;
      await modal.onChoose(option.value);
      return;
    }
    if (modal.kind === 'ask' && modal.questionnaire) {
      if (modal.busy) return;
      await this._applyQuestionAction(modal.questionnaire.choose(modal, index), modal);
      return;
    }
    if (modal.kind === 'todo' && option.value !== 'close') {
      if (modal.busy) return;
      modal.busy = true;
      try {
        const result = await this.runtime.toggleTodo(option.value);
        if (result?.ok === false) throw new Error(result.error || 'Todo update failed');
        this.state.todos = await this.runtime.getTodos();
        if (this.state.modal?.kind === 'todo') this._openTodoModal(option.value);
      } catch (error) {
        this.state.toast = {
          text: (error as { message?: string }).message || String(error),
          type: 'error',
          expiresAt: this.clock() + 6000,
        };
      } finally {
        modal.busy = false;
        if (this.state.modal?.kind === 'todo') this.state.modal.busy = false;
      }
      return;
    }
    this.state.modal = null;

    if (modal.kind === 'updateConfirm') {
      if (option.value) {
        const r = await this.runtime.api!.updatesInstall();
        if (!r.ok) {
          if (!r.restartIssue) throw new Error(r.error);
          const msgKey = 'panel.updateRestart.' + r.restartIssue;
          const msg = t(msgKey);
          this.state.toast = {
            text: msg !== msgKey ? msg : r.error,
            type: 'error',
            expiresAt: this.clock() + 6000,
          };
        }
      }
    } else if (modal.kind === 'approval') {
      this.runtime.respond(this.activeKey, option.value);
    } else if (modal.kind === 'toolAuth') {
      this.runtime.respond(this.activeKey, option.value);
    } else if (modal.kind === 'ask') {
      this._answerQuestion(option.value, modal);
    } else if (modal.kind === 'claudeAccount') {
      const result = await this.runtime.api!.claudeSwitch(option.value);
      if (result?.ok === false) throw new Error(result.error);
    } else if (modal.kind === 'claudeModel') {
      const model = modal.models!.find((m) => m.id === option.value) as ClaudeModel;
      const settings = await this.runtime.getSettings();
      const pool = settings.llm!.pool?.slice() || [];
      let entry = pool.find((e) => e.provider === 'claude-subscription' && e.model === model.id);
      if (!entry) {
        entry = {
          id: 'pool-' + require('node:crypto').randomUUID(),
          label: model.name,
          provider: 'claude-subscription',
          model: model.id,
          apiUrl: 'claude-sdk://subscription',
          apiKey: '',
          contextLength: model.contextLength || 200000,
          vision: true,
          effort: 'auto',
          intelligence: 80,
          priority: 0,
          enabled: true,
        };
        pool.push(entry);
      }
      await this.runtime.api!.setSettings({
        ...settings,
        llm: { ...settings.llm, ...entry, pool, activeEntryId: entry.id },
      });
      if (this.runtime.configureSession && !this.runtime.getSession(this.activeKey)?.busy)
        await this.runtime.configureSession!(this.activeKey, {
          llmOverride: {
            model: entry.model,
            provider: entry.provider,
            poolEntryId: entry.id,
            apiUrl: 'claude-sdk://subscription',
            apiKey: '',
            vision: entry.vision,
            reasoningEffort: entry.effort || 'auto',
            maxContextLength: entry.contextLength || 200000,
          },
        });
    } else if (modal.kind === 'modelPool') {
      const entry = (modal.entries || []).find((item) => item.id === option.value);
      if (entry) await this._selectPoolModel(entry);
    } else if (modal.kind === 'sessions') {
      await this._switchSession(option.value);
    } else if (modal.kind === 'mode') {
      await this.newSession(option.value);
    } else if (modal.kind === 'workspace') {
      if (option.select) await this._setWorkspace(option.value, { local: true });
      else await this._openWorkspaceModal(option.value);
    } else if (modal.kind === 'history') {
      await this._openHistory(option.value);
    } else if (modal.kind === 'historyDelete') {
      this.state.modal = {
        kind: 'deleteConfirm',
        colorKey: 'error',
        title: t('ui.tui.deleteConfirmTitle'),
        subtitle: option.label,
        body: t('ui.tui.deleteConfirmBody'),
        target: option.target,
        options: [
          { label: t('ui.tui.cancel'), value: false },
          { label: t('ui.tui.delete'), value: true },
        ],
        selected: 0,
      };
    } else if (modal.kind === 'deleteConfirm' && option.value) {
      const state = this.state;
      const target = modal.target;
      const result = await this.runtime.deleteHistory(target.mode, target.id, target.workspace);
      if (result?.ok === false) throw new Error(result.error || 'Delete failed');
      state.messages.push({
        kind: 'notice',
        text: t('ui.tui.historyDeletedTitle', { title: target.title }),
      });
    } else if (modal.kind === 'renameSelect') {
      const editor = new LineEditor();
      editor.setValue(option.target.title);
      this.state.modal = {
        kind: 'renameInput',
        colorKey: 'permission',
        title: t('ui.tui.renameTitle'),
        subtitle: option.label,
        target: option.target,
        inputMode: true,
        editor,
        footer: t('ui.tui.renameFooter'),
      };
    } else if (modal.kind === 'help' || modal.kind === 'todo') {
      // 纯展示：直接关闭
    }
  }

  _cancelModal() {
    const modal = this.state.modal;
    if (modal?.kind === 'ask' && modal.questionnaire) {
      this.state.modal = modal.questionnaire.escape(modal);
      return;
    }
    this.state.modal = null;
    if (!modal) return;
    modal.onDispose?.();
    if (modal.onCancel) {
      void Promise.resolve(modal.onCancel()).catch((error: unknown) => {
        this.state.toast = {
          type: 'error',
          text: (error as { message?: string }).message as string,
          expiresAt: this.clock() + 6000,
        };
      });
      return;
    }
    if (modal.kind === 'approval') {
      this.runtime.respond(this.activeKey, false);
    } else if (modal.kind === 'toolAuth') {
      this.runtime.respond(this.activeKey, 'deny');
    } else if (modal.kind === 'ask') {
      this.runtime.respond(this.activeKey, { answers: modal.answers || [] });
    }
  }

  _answerQuestion(answer: unknown, fromModal?: ModalState | null): void {
    const modal = fromModal || this.state.modal;
    if (!modal) return;
    const answers = (modal.answers || []).slice();
    answers[modal.questionIndex] = answer;
    const nextIndex = modal.questionIndex + 1;
    const questions = modal.questions || [];
    if (nextIndex < questions.length) {
      this.state.modal = this._buildAskModal(questions, nextIndex, answers);
      return;
    }
    this.state.modal = null;
    this.runtime.respond(this.activeKey, { answers });
  }

  _buildAskModal(
    questions: unknown[],
    index: number,
    answers: unknown[] | null | undefined,
    interaction?: RuntimeEvent | null,
  ): ModalState {
    const { Questionnaire } = require('./questionnaire');
    const questionnaire = new Questionnaire(questions, this.activeKey);
    questionnaire.interaction = interaction;
    if (answers) questionnaire.answers = questions.map((_question, i) => answers[i] || null);
    return questionnaire.build(index);
  }

  async _applyQuestionAction(
    action: ModalState & { submit?: boolean; answers?: unknown },
    previous: ModalState,
  ): Promise<void> {
    if (!action.submit) {
      this.state.modal = action;
      return;
    }
    previous.busy = true;
    try {
      const interaction = previous.questionnaire.interaction;
      const result = await this.runtime.respond(previous.sessionKey, {
        answers: action.answers,
        ...(interaction && { questionnaireId: interaction.id, revision: interaction.revision }),
      });
      if (result?.ok === false) throw new Error(result.error || t('ui.tui.askSendFailed'));
      if (this.state.modal === previous) this.state.modal = null;
    } catch (error) {
      previous.error = this._questionText((error as { message?: string }).message as string);
    } finally {
      previous.busy = false;
    }
  }

  _questionText(key: string): string {
    return panel('quantQuestionnaire')[key] || key;
  }

  _showResearchQuestion(event: RuntimeEvent): void {
    const existing =
      this.state.modal?.questionnaire?.interaction || this.state.modal?.researchQuestion;
    if (existing?.id === event.id && existing.payload.phase === event.payload.phase) return;
    if (event.payload.phase === 'resume') {
      this.quantBrowser.menu(
        this._questionText('resumeTitle'),
        ['resume', 'dismiss'].map((value) => ({ value, label: this._questionText(value) })),
        async (action) => {
          const result = await this.runtime.respond(event.key, {
            questionnaireId: event.id,
            revision: event.revision,
            action,
          });
          if (!result?.ok) {
            this._showResearchQuestion(event);
            if (this.state.modal)
              this.state.modal.error = this._questionText(result!.error as string);
          }
        },
        '',
        () => this._showResearchQuestion(event),
      );
      this.state.modal!.researchQuestion = event;
      return;
    }
    this.state.modal = this._buildAskModal(event.payload.questions, 0, null, event);
  }

  // ---------------------------------------------------------------- 运行时事件

  handleRuntimeEvent(event: RuntimeEvent): Promise<void> | void {
    if (!event || !event.type) return;
    if (event.type === 'settingsChanged') return this.refreshSettings();
    if (event.type === 'messages-deleted') {
      this._sessionViews.delete(event.key);
      if (event.key !== this.activeKey) return;
      const editor = this.editor,
        attachments = this.attachments;
      this._switchSession(this.activeKey, { reload: true })
        .then(() => {
          this.editor = editor;
          this.attachments = attachments;
        })
        .catch((error: unknown) => {
          this.state.toast = { text: (error as { message?: string }).message };
        });
      return;
    }
    if (event.type === 'reconnected') {
      const editor = this.editor,
        attachments = this.attachments;
      this._sessionViews.clear();
      this._switchSession(this.activeKey, { reload: true })
        .then(() => {
          this.editor = editor;
          this.attachments = attachments;
        })
        .catch((error: unknown) => {
          this.state.toast = { text: (error as { message?: string }).message };
        });
      return;
    }
    // 只处理属于当前会话的事件（多会话并存时避免互相串扰）
    if (
      event.key &&
      this.activeKey &&
      event.key !== this.activeKey &&
      event.type !== 'session-created'
    ) {
      if (this._sessionViews.has(event.key)) {
        const active = this.activeKey;
        this._saveView();
        this._restoreView(event.key);
        try {
          this.handleRuntimeEvent(event);
        } finally {
          this._saveView();
          this._restoreView(active);
        }
      }
      return;
    }
    switch (event.type) {
      case 'view-changed': {
        if (event.workspace) {
          this.state.workspace = event.workspace.workspacePath;
          this.state.hostWorkspace = event.workspace.hostPath || '';
          this.state.workspaceError = '';
          if (event.key === this.activeKey) this._reloadCustomCommands();
        }
        const updated = this.runtime.getSession?.(event.key || this.activeKey);
        if (updated?.model && (!event.key || event.key === this.activeKey)) {
          this.state.model = updated.model;
        }
        break;
      }
      case 'update': {
        const s = event.state || {};
        const text =
          s.phase === 'ready'
            ? s.kind === 'launcher'
              ? t('ui.update.launcherReady')
              : t('ui.update.ready')
            : s.phase === 'installing'
              ? t('ui.update.installing')
              : s.phase === 'current'
                ? t('ui.update.current')
                : s.phase === 'error'
                  ? t('ui.update.error') + s.error
                  : s.phase === 'downloading'
                    ? t('ui.update.downloading') +
                      (s.total ? ' ' + Math.round((s.downloaded / s.total) * 100) + '%' : '')
                    : t('ui.update.checking');
        this.state.toast = {
          text,
          expiresAt: this.clock() + (s.phase === 'ready' || s.phase === 'error' ? 30000 : 5000),
        };
        if (s.phase === 'ready' || s.phase === 'error') this.pushEntry({ kind: 'notice', text });
        break;
      }
      case 'notification': {
        const payload = event.payload || {};
        if (event.notificationType === 'toast') {
          const delay = Math.max(0, Number(payload.retry?.delayMs) || 0);
          const expiresAt =
            this.clock() +
            Math.max(1000, Number(payload.duration) || 5000, payload.retry ? delay + 2000 : 0);
          this.state.toast = {
            text: payload.message || '',
            type: payload.type,
            retry: payload.retry,
            retryAt: this.clock() + delay,
            expiresAt,
          };
        }
        break;
      }
      case 'message': {
        if (event.transient) {
          this.state.toast = {
            text: event.content?.message || String(event.content),
            type: 'error',
            expiresAt: this.clock() + 5000,
          };
          break;
        }
        if (event.role === 'user') {
          this.pushEntry({ kind: 'user', text: event.content, attachments: event.attachments });
          break;
        }
        if (this._streamEntry && event.role === 'assistant') {
          // 非流式兜底：流式条目已有内容时不重复
          if (!this._streamEntry.text) this._streamEntry.text = event.content;
          this._streamEntry.streaming = false;
          this._streamEntry = null;
          break;
        }
        this.pushEntry({
          kind: event.role === 'system' ? 'system' : 'assistant',
          text: event.content,
        });
        break;
      }
      case 'stream-start':
        this._streamEntry = { kind: 'assistant', text: '', reasoning: '', streaming: true };
        this.pushEntry(this._streamEntry);
        break;
      case 'stream-chunk': {
        if (this.state.toast?.retry) this.state.toast = null;
        // 推理与正文分通道：reasoning 进推理块，content 进正文
        const content = (event.data && event.data.content) || '';
        const reasoning = (event.data && event.data.reasoning) || '';
        if (this._streamEntry && (content || reasoning)) {
          if (content) this._streamEntry.text += content;
          if (event.data.reasoningKind) this._streamEntry.reasoningKind = event.data.reasoningKind;
          if (reasoning) {
            this._streamEntry.reasoning = (this._streamEntry.reasoning || '') + reasoning;
          }
        }
        break;
      }
      case 'stream-end': {
        const content = event.data && event.data.content;
        const reasoning = event.data && event.data.reasoning;
        if (this._streamEntry) {
          if (content && !this._streamEntry.text) this._streamEntry.text = content;
          if (reasoning) this._streamEntry.reasoning = reasoning;
          if (event.data?.reasoningKind) this._streamEntry.reasoningKind = event.data.reasoningKind;
          this._streamEntry.streaming = false;
          this._streamEntry = null;
        }
        break;
      }
      case 'assistant-reasoning': {
        // 非流式推理事件：挂到最近一条助手消息上；没有则建一条纯推理条目
        const reasoningText =
          typeof event.data === 'string'
            ? event.data
            : event.data && (event.data.text || event.data.reasoning);
        if (!reasoningText) break;
        // Non-streaming core events arrive BEFORE the matching assistant text.
        // Keep a new entry ready for that text instead of altering an old reply.
        if (!this._streamEntry) {
          this._streamEntry = {
            kind: 'assistant',
            text: '',
            reasoning: reasoningText,
            streaming: false,
          };
          this.pushEntry(this._streamEntry);
        } else this._streamEntry.reasoning = reasoningText;
        break;
      }
      case 'tool-call': {
        if (this._streamEntry && !this._streamEntry.streaming) this._streamEntry = null;
        const key = event.callId || event.name;
        if (event.status === 'running') {
          const entry = { kind: 'tool', name: event.name, args: event.args, status: 'running' };
          this._toolEntries.set(key, entry);
          this.pushEntry(entry);
        } else {
          const entry = this._toolEntries.get(key) || this._lastToolEntry(event.name);
          if (entry) {
            entry.status =
              event.status === 'done' ? 'done' : event.status === 'denied' ? 'denied' : 'error';
            entry.result = event.result;
          } else {
            this.pushEntry({
              kind: 'tool',
              name: event.name,
              status: 'done',
              result: event.result,
            });
          }
        }
        break;
      }
      case 'interaction': {
        if (event.kind === 'approval') {
          this._openApprovalModal(event.payload);
        } else if (event.kind === 'tool-auth') {
          this._openToolAuthModal(event.payload);
        } else if (event.kind === 'questions') {
          if (event.scope === 'quant-questionnaire') {
            this._showResearchQuestion(event);
            break;
          }
          const questions = (event.payload && event.payload.questions) || [];
          if (questions.length > 0) {
            this.state.modal = this._buildAskModal(
              questions,
              0,
              new Array(questions.length).fill(''),
            );
          } else {
            this.runtime.respond(this.activeKey, { answers: [] });
          }
        }
        break;
      }
      case 'interaction-resolved':
        if (event.scope === 'quant-questionnaire') {
          const current =
            this.state.modal?.questionnaire?.interaction || this.state.modal?.researchQuestion;
          if (current?.id === event.id && current.revision === event.revision)
            this.state.modal = null;
          break;
        }
        if (this.state.modal?.questionnaire?.interaction) break;
        if (this.state.modal && ['approval', 'toolAuth', 'ask'].includes(this.state.modal.kind)) {
          this.state.modal = null;
        }
        break;
      case 'status':
        this.state.running = isAgentRunning(event.status);
        if (this.state.running && !this._startedAt) this._startedAt = this.clock();
        if (!this.state.running) {
          if (this.state.toast?.retry) this.state.toast = null;
          if (this._streamEntry) this._streamEntry.streaming = false;
          this._streamEntry = null;
          for (const entry of this._toolEntries.values()) {
            if (entry.status === 'running') entry.status = 'denied';
          }
          this._startedAt = 0;
          this.state.elapsedMs = 0;
          this.state.spinnerLabel = t('ui.tui.spinnerThinking');
          // 兜底刷新统计（usage 事件是每轮结束推，这里确保状态栏最新）
          try {
            if (typeof this.runtime.getStats === 'function') {
              const stats = this.runtime.getStats(this.activeKey);
              if (stats) {
                this.state.usage = stats.usage || this.state.usage;
                this.state.context = stats.context || this.state.context;
                this.state.costUSD = typeof stats.costUSD === 'number' ? stats.costUSD : 0;
              }
            }
          } catch {
            /* 统计读取失败不影响状态切换 */
          }
        }
        break;
      case 'subscription-usage':
        this.state.subscriptionUsage = event.data;
        break;
      case 'relationship-change':
        if (event.data?.metrics) {
          this.state.relationship = event.data;
          this.state.affection = Math.round(event.data.metrics.affection);
        }
        break;
      case 'title':
        this.state.title = event.title || '';
        break;
      case 'affection-change': {
        this.state.affection = event.data ? event.data.value : event.value;
        const delta = event.data ? event.data.delta : event.delta;
        if (typeof delta === 'number' && delta !== 0) {
          this.state.toast = {
            text: t('ui.tui.affectionToast', {
              delta: (delta > 0 ? '+' : '') + delta,
              value: this.state.affection,
            }),
          };
        }
        break;
      }
      case 'tarot':
        this.pushEntry({ kind: 'tarot', card: event.data || event.card });
        break;
      case 'sub-agent-start':
        this.pushEntry({
          kind: 'subagent',
          task: (event.data && event.data.task) || '',
          status: 'running',
        });
        break;
      case 'sub-agent-done': {
        const entry = this._lastSubAgentEntry();
        if (entry) entry.status = 'done';
        break;
      }
      case 'present-file':
        this.pushEntry({
          kind: 'file',
          path: (event.data && (event.data.fullPath || event.data.path)) || '',
          title: (event.data && (event.data.title || event.data.filename)) || '',
        });
        break;
      case 'todo':
        this.state.todos = (event.data && event.data.items) || event.items || [];
        if (!event.key)
          for (const view of this._sessionViews.values()) view.state.todos = this.state.todos;
        if (this.state.modal?.kind === 'todo') this._openTodoModal();
        break;
      case 'minimal':
        this.state.minimalMode = event.minimalMode === true;
        break;
      case 'usage': {
        // 运行时每轮结束推送：{ usage, context:{used,max,reserve,pct,inputPct,exact}, costUSD }
        const usage = event.usage || (event.data && event.data.usage) || event.data || null;
        if (usage) this.state.usage = usage;
        const context =
          event.context ||
          (event.data && event.data.context) ||
          (event.data && event.data.max ? event.data : null);
        if (context) this.state.context = context;
        if (Object.hasOwn(event, 'compaction')) this.state.compaction = event.compaction;
        const cost = event.costUSD != null ? event.costUSD : event.data && event.data.costUSD;
        if (typeof cost === 'number') this.state.costUSD = cost;
        else if (cost === null) this.state.costUSD = 0;
        break;
      }
      case 'context-progress':
        this.state.context = event.data || null;
        break;
      case 'context-compaction':
        this.state.compaction = event.data;
        break;
      case 'optimize-tools-start':
        this.state.spinnerLabel = t('ui.tui.spinnerOptimizing');
        break;
      case 'optimize-tools-end':
        this.state.spinnerLabel = t('ui.tui.spinnerThinking');
        break;
      case 'session-created':
      case 'session-closed':
      default:
        break;
    }
    if (this.state.modal) this.state.scrollOffset = 0;
    this._saveView();
  }

  _saveView(): void {
    if (!this.activeKey) return;
    this._sessionViews.set(this.activeKey, {
      state: this.state,
      editor: this.editor,
      attachments: this.attachments,
      tools: this._toolEntries,
      stream: this._streamEntry,
      started: this._startedAt,
    });
  }

  _restoreView(key: string): void {
    const view = this._sessionViews.get(key);
    const { width, height } = this.state;
    this.activeKey = key;
    this.state = view!.state;
    this.state.theme = this.theme;
    this.state.thinkingExpanded = this._thinkingExpanded;
    this.state.width = width;
    this.state.height = height;
    this.editor = view!.editor;
    this.attachments = view!.attachments;
    this._toolEntries = view!.tools;
    this._streamEntry = view!.stream;
    this._startedAt = view!.started;
  }

  // ---------------------------------------------------------------- 会话 / 命令

  async newSession(
    mode: string,
    workspacePath?: string,
    options: NewSessionOptions = {},
  ): Promise<void> {
    this._saveView();
    this._completionSelected = 0;
    this._completionDismissedText = null;
    const key =
      'tui:' + mode + ':' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    // Workspace preparation commits the mapped path to the runtime. Do not seed
    // a Code Agent with an unvalidated host path when the execution target is VM.
    await this.runtime.createSession({
      key,
      mode,
      workspacePath: mode === 'code' && this.runtime.prepareWorkspace ? null : workspacePath,
      ...(options.temporary ? { temporary: true, ephemeral: true } : {}),
    });
    let hostWorkspace = '';
    let workspaceError = '';
    if (mode === 'code' && this.runtime.prepareWorkspace) {
      try {
        const result = await this.runtime.prepareWorkspace(key, workspacePath, {
          local: options.local ?? Boolean(workspacePath && !workspacePath.startsWith('/workspace')),
        });
        if (!result?.ok) throw new Error(result?.error || 'Workspace cannot be prepared');
        workspacePath = result.workspacePath;
        hostWorkspace = result.hostPath || '';
      } catch (error) {
        if (this.activeKey) {
          await this.runtime.close(key);
          throw error;
        }
        // The first session must remain interactive even when its workspace
        // fails. /workspace and /config can recover without restarting the TUI.
        workspacePath = '';
        workspaceError = (error as { message?: string }).message || String(error);
      }
    }
    if (this._disposed) {
      await this.runtime.close(key);
      return;
    }
    this.activeKey = key;
    this.state = {
      ...this.state,
      modal: null,
      running: false,
      toast: null,
      usage: null,
      context: null,
      compaction: null,
      costUSD: 0,
      elapsedMs: 0,
      selection: null,
      workspace: workspacePath || '',
      minimalMode: false,
      temporary: !!options.temporary,
      hostWorkspace,
      workspaceError,
    };
    this.editor = new LineEditor({ history: this.editor.history });
    this.attachments = [];
    this._toolEntries = new Map();
    this._startedAt = 0;
    this.state.mode = mode;
    this.state.title = '';
    this.state.affection =
      mode === 'babe'
        ? this.state.initialAffection != null
          ? this.state.initialAffection
          : 30
        : null;
    if (mode === 'babe') {
      const relationship = await this.runtime.api?.babeRelationshipGet?.();
      if (relationship?.ok) {
        this.state.relationship = relationship;
        this.state.affection = Math.round(relationship.metrics.affection);
      }
    }
    this.state.messages = [];
    this.pushEntry({ kind: 'brand' });
    this.state.scrollOffset = 0;
    this._toolEntries.clear();
    this._streamEntry = null;
    if (mode === 'code' && workspacePath) this.state.workspace = workspacePath;
    this.pushEntry({
      kind: 'notice',
      text:
        mode === 'babe'
          ? t('ui.tui.mode.babe', {
              value: this.state.affection ?? 0,
            })
          : mode === 'code'
            ? workspacePath
              ? t('ui.tui.mode.codeWorkspace', {
                  path: workspacePath,
                }) +
                (hostWorkspace && hostWorkspace !== workspacePath
                  ? '\n' + t('ui.tui.workspaceLocal', { path: hostWorkspace })
                  : '')
              : t('ui.tui.mode.code') + t('ui.tui.mode.codeNoWorkspace')
            : t('ui.tui.mode.chat'),
    });
    if (workspaceError) this.pushEntry({ kind: 'system', text: this._workspaceFailure() });
    this._reloadCustomCommands();
    this._saveView();
  }

  async _switchSession(
    key: string | null | undefined,
    { reload = false }: { reload?: boolean } = {},
  ): Promise<void> {
    const session = this.runtime.getSession(key);
    if (!session) return;
    this.walletBrowser.disposeSensitive();
    if (!reload) this._saveView();
    else this._sessionViews.delete(key!);
    this._completionSelected = 0;
    this._completionDismissedText = null;
    if (this._sessionViews.has(key!)) {
      const todos = this.state.todos;
      this._restoreView(key!);
      this.state.todos = todos;
      if (session.mode === 'babe') {
        const relationship = await this.runtime.api?.babeRelationshipGet?.();
        if (relationship?.ok) {
          this.state.relationship = relationship;
          this.state.affection = Math.round(relationship.metrics.affection);
        }
      }
      this._reloadCustomCommands();
      return;
    }
    this.activeKey = key!;
    this.state = {
      ...this.state,
      modal: null,
      running: isAgentRunning(session.status),
      usage: null,
      context: null,
      compaction: null,
      costUSD: 0,
      elapsedMs: 0,
      workspaceError: '',
    };
    this.editor = new LineEditor({ history: this.editor.history });
    this.attachments = [];
    this._toolEntries = new Map();
    this._streamEntry = null;
    this._startedAt = this.state.running ? this.clock() : 0;
    this.state.mode = session.mode || 'chat';
    this.state.minimalMode = session.minimalMode === true;
    this.state.temporary = session.temporary === true;
    this.state.title = session.title || '';
    this.state.workspace = session.workspacePath || '';
    this.state.hostWorkspace = session.hostWorkspacePath || '';
    this.state.affection = session.mode === 'babe' ? session.affection : null;
    this.state.messages = [];
    this.state.scrollOffset = 0;
    this.pushEntry({
      kind: 'notice',
      text: t('ui.tui.switchedToSession', { title: session.title || key }),
    });
    const details = this.runtime.getSessionDetails?.(key!);
    if (details) {
      for (const message of details.messages || []) this._appendHistoryMessage(message, this.state);
      if (details.pendingInteraction)
        this.handleRuntimeEvent({ type: 'interaction', key, ...details.pendingInteraction });
      const stats = this.runtime.getStats?.(key!);
      if (stats)
        Object.assign(this.state, {
          usage: stats.usage,
          context: stats.context,
          compaction: stats.compaction,
          costUSD: stats.costUSD,
          subscriptionUsage: stats.subscriptionUsage,
          relationship: stats.relationship,
          affection: stats.affection == null ? null : Math.round(stats.affection),
        });
    }
    this._reloadCustomCommands();
    this._saveView();
  }

  async _submit(text: string): Promise<void> {
    const restored = this.editor.undoContext;
    delete this.editor.undoContext;
    const parsed = parseInput(text, { customCommands: this.customCommands });
    if (parsed.kind === 'command') {
      if (parsed.error) {
        this.pushEntry({ kind: 'system', text: parsed.error });
        return;
      }
      if (parsed.custom) {
        // 自定义命令：正文即提示词，$ARGUMENTS / {{args}} 替换为参数
        const prompt = expandCustomCommand(parsed.custom, parsed.argText as string);
        if (parsed.custom.agent && parsed.custom.agent !== this.state.mode) {
          await this.newSession(parsed.custom.agent);
        }
        this.pushEntry({
          kind: 'notice',
          text: t('ui.tui.execCustom', { name: parsed.name }),
        });
        await this._send(prompt || t('ui.tui.emptyCommand'));
        return;
      }
      await this._runCommand(parsed.name as string, parsed.argText as string);
      return;
    }
    if ((!parsed.text || !parsed.text.trim()) && !this.attachments.length) return;
    await this._send(
      parsed.text || '',
      restored && restored.text === text ? restored.options : undefined,
    );
  }

  async _send(text: string, options?: Record<string, unknown>): Promise<void> {
    const state = this.state;
    const key = this.activeKey;
    if (state.mode === 'code' && state.workspaceError) {
      this.editor.setValue(text);
      this.pushEntry({ kind: 'system', text: this._workspaceFailure() });
      return;
    }
    const attachments = this.attachments.splice(0, this.attachments.length);
    state.scrollOffset = 0;
    this._startedAt = this.clock();
    state.running = true;
    this._saveView();
    try {
      const result = await this.runtime.sendMessage(
        key,
        text,
        attachments,
        ...(options ? [options] : []),
      );
      if (result?.ok === false) throw new Error(result.error || 'Request failed');
      if (result?.workspacePath) {
        state.workspace = result.workspacePath;
        if (this.activeKey === key) this._reloadCustomCommands();
      }
    } catch (error) {
      state.messages.push({
        kind: 'system',
        text:
          t('ui.tui.sendFailedPrefix') +
          (error && (error as { message?: string }).message
            ? (error as { message?: string }).message
            : String(error)),
      });
    } finally {
      // A terminal event can arrive while the send acknowledgement is in flight.
      await this._eventQueue;
      const status = this.runtime.getSession(key)?.status || 'idle';
      if (state.running && !isAgentRunning(status) && this._sessionViews.get(key!)?.state === state)
        this.handleRuntimeEvent({ type: 'status', key, status });
    }
  }

  _stop(): void {
    try {
      Promise.resolve(this.runtime.stop(this.activeKey)).catch(() => {});
    } catch {
      /* ignore */
    }
    this.handleRuntimeEvent({ type: 'status', key: this.activeKey, status: 'interrupted' });
    this.state.toast = { text: t('ui.tui.stopRequested') };
  }

  /** 打开 VM 桌面：VM 未启动先提示，图形栈启动中给进度 */
  async _openVmDesktop(): Promise<void> {
    if (!this.runtime || typeof this.runtime.openVmDesktop !== 'function') {
      this.pushEntry({
        kind: 'system',
        text: t('ui.tui.vmdeskFailed', {
          error: t('ui.tui.vmdeskNeedVm'),
        }),
      });
      return;
    }
    this.pushEntry({ kind: 'notice', text: t('ui.tui.vmdeskStarting') });
    try {
      const result = await this.runtime.openVmDesktop();
      if (result?.ok === false) throw new Error(result.error || 'VM graphics unavailable');
      this.pushEntry({ kind: 'notice', text: t('ui.tui.vmdeskOpened') });
    } catch (error) {
      this.pushEntry({
        kind: 'system',
        text: t('ui.tui.vmdeskFailed', {
          error: (error && (error as { message?: string }).message) || String(error),
        }),
      });
    }
  }

  async _runCommand(name: string, argText: string): Promise<void> {
    switch (name) {
      case 'help': {
        this.state.modal = {
          kind: 'help',
          colorKey: 'permission',
          title: t('ui.tui.helpTitle'),
          body: helpLines(this.customCommands).join('\n'),
          options: [{ label: t('ui.tui.helpClose'), value: 'close' }],
          selected: 0,
        };
        return;
      }
      case 'commands': {
        this._reloadCustomCommands();
        const list = [...this.customCommands.values()];
        this.pushEntry({
          kind: 'system',
          text:
            list.length === 0
              ? t('ui.tui.customCommandsHelp')
              : t('ui.tui.customCommandsHeader') +
                list.map((c) => '  /' + c.name + '  ' + c.desc).join('\n'),
        });
        return;
      }
      case 'mode': {
        const mode = String(argText || '')
          .trim()
          .toLowerCase();
        if (!mode) {
          // 无参数：弹出模式选择器（当前模式高亮）
          this.state.modal = {
            kind: 'mode',
            colorKey: 'permission',
            title: t('ui.tui.modeTitle'),
            options: [
              {
                label: t('ui.tui.modeOptionChatFull'),
                value: 'chat',
              },
              {
                label: t('ui.tui.modeOptionBabeFull'),
                value: 'babe',
              },
              {
                label: t('ui.tui.modeOptionCodeFull'),
                value: 'code',
              },
            ],
            selected: Math.max(0, MODES.indexOf(this.state.mode)),
            footer: t('ui.tui.modeFooter'),
          };
          return;
        }
        if (!MODES.includes(mode)) {
          this.pushEntry({
            kind: 'system',
            text: t('ui.tui.modeUsage'),
          });
          return;
        }
        await this.newSession(mode);
        return;
      }
      case 'new': {
        const mode = MODES.includes(argText.trim().toLowerCase())
          ? argText.trim().toLowerCase()
          : this.state.mode;
        await this.newSession(mode);
        return;
      }
      case 'temp': {
        const value = argText.trim().toLowerCase();
        const on = value === 'on' || (!value && !this.state.temporary);
        if (value && !['on', 'off'].includes(value)) throw Error('/temp [on|off]');
        if (on && !this.state.temporary) {
          this._beforeTemporary = this.activeKey;
          await this.newSession('chat', undefined, { temporary: true });
          this.pushEntry({
            kind: 'notice',
            text: t('ui.tui.tempStarted'),
          });
        } else if (!on && this.state.temporary) {
          if (this.runtime.getSession(this._beforeTemporary))
            await this._switchSession(this._beforeTemporary);
          else await this.newSession('chat');
        }
        return;
      }
      case 'plain': {
        if (argText.trim())
          await this._send(argText, { excludedTopics: extractTopicsFromText(argText) });
        return;
      }
      case 'variant': {
        const key = this.activeKey;
        const choice = argText.trim();
        if (!choice) {
          const current = await this.runtime.getSessionModels(key);
          this.pushEntry({
            kind: 'notice',
            text: t('ui.tui.variantStatus', {
              effort: current!.effort,
              variants: (current!.variants || []).map((v) => v.id).join(' / '),
            }),
          });
        } else {
          const changed = await this.runtime.setSessionReasoning(
            key,
            choice === 'auto' ? null : choice,
          );
          if (!changed.ok) throw Error(changed.error);
          this.pushEntry({
            kind: 'notice',
            text: t('ui.tui.variantSwitched', { choice }),
          });
        }
        return;
      }
      case 'doctor': {
        const result = await this.runtime.api!.detectEnvironment();
        this.pushEntry({ kind: 'notice', text: JSON.stringify(result, null, 2) });
        return;
      }
      case 'fork':
      case 'export': {
        const key = this.activeKey;
        const view = await this.runtime.getView(key);
        if (!view || this.activeKey !== key) return;
        const { mode, title, conversationId, workspacePath, temporary } = view.session;
        const data = { mode, id: conversationId, title, workspacePath, messages: view.messages };
        if (name === 'export') {
          const format = argText.trim() || 'md';
          if (!['md', 'json'].includes(format)) throw Error('/export [md|json]');
          const file = require('node:path').resolve('chat-' + Date.now() + '.' + format);
          const content =
            format === 'json'
              ? JSON.stringify(data, null, 2)
              : require('../main/services/conversation-archive').exportRows(
                  [{ mode, data }],
                  format,
                );
          await require('node:fs/promises').writeFile(file, content, { flag: 'wx', mode: 0o600 });
          this.pushEntry({ kind: 'notice', text: file });
          return;
        }
        if (mode === 'babe') throw Error(t('ui.tui.forkBabeUnsupported'));
        const n = Number(argText.trim());
        if (argText.trim() && (!Number.isInteger(n) || n < 1)) throw Error('/fork [N]');
        const branch = n
          ? require('../renderer/js/fork-utils').truncateToUserMessage(view.messages, n)
          : { truncated: view.messages };
        await this.newSession(mode, workspacePath, { temporary });
        const next = this.activeKey;
        await this.runtime.agentAction(next, 'loadFromHistory', [
          {
            ...data,
            schemaVersion: 2,
            id: require('node:crypto').randomUUID(),
            parentId: conversationId,
            title: (title || t('ui.tui.newSessionTitle')) + t('ui.tui.forkSuffix'),
            messages: branch.truncated,
            ts: Date.now(),
            minimal: view.session.minimalMode,
            llmOverride: view.llmOverride,
          },
        ]);
        await this._switchSession(next, { reload: true });
        if (branch.lastUserText) this.editor.setValue(branch.lastUserText);
        return;
      }
      case 'sessions': {
        const list = this.runtime
          .listSessions()
          .filter((s) => !s.profile || s.profile === 'default');
        if (!list || list.length === 0) {
          this.pushEntry({ kind: 'system', text: t('ui.tui.noOtherSessions') });
          return;
        }
        this.state.modal = {
          kind: 'sessions',
          colorKey: 'permission',
          title: t('ui.tui.sessionsTitle'),
          options: list.map((s) => ({
            label:
              (s.title || 'New') +
              (s.temporary ? t('ui.tui.temporaryTag') : '') +
              (s.key === this.activeKey ? ' · ' + t('ui.tui.currentSession') : '') +
              '  [' +
              (s.mode || 'chat') +
              (s.busy ? ' · ' + t('ui.tui.running') : '') +
              ']',
            value: s.key,
          })),
          selected: Math.max(
            0,
            list.findIndex((s) => s.key === this.activeKey),
          ),
        };
        return;
      }
      case 'topics': {
        await this._openHistoryModal('open', '#' + argText.trim().replace(/^#/, ''));
        return;
      }
      case 'history': {
        await this._openHistoryModal('open', argText.trim());
        return;
      }
      case 'open': {
        await this._openHistoryModal('open', argText.trim());
        return;
      }
      case 'rename': {
        const title = argText.trim();
        if (!title) {
          await this._openHistoryModal('rename');
          return;
        }
        await this._renameSession({ key: this.activeKey }, title);
        return;
      }
      case 'delete': {
        await this._openHistoryModal('delete', argText.trim());
        return;
      }
      case 'attach': {
        const filePath = argText.trim().replace(/^(["'])(.*)\1$/, '$2');
        if (!filePath) {
          this.pushEntry({
            kind: 'system',
            text: this.attachments.length
              ? t('ui.tui.pendingAttachmentsPrefix') +
                this.attachments.map((a) => a.path).join(', ')
              : t('ui.tui.attachUsage'),
          });
          return;
        }
        this.attachments.push({
          name: filePath.split(/[\\/]/).pop(),
          path: filePath,
          isImage: /\.(png|jpg|jpeg|gif|bmp|webp|svg)$/i.test(filePath),
        });
        this.pushEntry({
          kind: 'notice',
          text: t('ui.tui.attachedFilePrefix') + filePath + t('ui.tui.attachHint'),
        });
        return;
      }
      case 'config':
        await this.configBrowser.open(argText.trim());
        return;
      case 'logs':
        await this.systemPanels.openLogs();
        return;
      case 'appdata':
        await this.systemPanels.openAppData();
        return;
      case 'goal': {
        const text = argText.trim();
        const action = !text
          ? 'status'
          : ['status', 'pause', 'resume', 'clear'].includes(text)
            ? text
            : 'set';
        const key = this.activeKey;
        const goal = await this.runtime.goalCommand(key, action, action === 'set' ? text : '');
        this.pushEntry({
          kind: 'notice',
          text: goal
            ? `${goal.status} · ${goal.objective}\n${goal.turnsExecuted} turns · ${goal.tokensUsed} tokens`
            : t('ui.goal.none'),
        });
        return;
      }
      case 'quant': {
        if (this.runtime.isFeatureSupported && !this.runtime.isFeatureSupported('quant')) {
          this.pushEntry({
            role: 'system',
            text: `${t('backend.engine.unavailableTitle')}\n${t('backend.engine.unavailableBody', { feature: 'Quant' })}\n/backend node`,
          });
          return;
        }
        await this.quantBrowser.open();
        return;
      }
      case 'super': {
        if (this.runtime.isFeatureSupported && !this.runtime.isFeatureSupported('superAgent')) {
          this.pushEntry({
            role: 'system',
            text: `${t('backend.engine.unavailableTitle')}\n${t('backend.engine.unavailableBody', { feature: 'SuperAgent' })}\n/backend node`,
          });
          return;
        }
        await this.superAgentBrowser.open();
        return;
      }
      case 'wallet': {
        if (this.runtime.isFeatureSupported && !this.runtime.isFeatureSupported('wallet')) {
          this.pushEntry({
            role: 'system',
            text: `${t('backend.engine.unavailableTitle')}\n${t('backend.engine.unavailableBody', { feature: 'Wallet' })}\n/backend node`,
          });
          return;
        }
        await this.walletBrowser.open();
        return;
      }
      case 'backend': {
        const tokens = (argText || '').trim().split(/\s+/).filter(Boolean);
        const force = tokens.includes('--force') || tokens.includes('-f');
        const target = tokens.find((tok) => !tok.startsWith('-'));
        if (!target) {
          const cur = this.runtime.backendEngine || 'node';
          const avail = this.runtime.availableEngines || { node: true, rust: false };
          this.pushEntry({
            role: 'system',
            text:
              `${t('backend.engine.title')}: ${cur.toUpperCase()} ` +
              `(node=${avail.node ? 'ok' : 'no'}, rust=${avail.rust ? 'ok' : 'missing'})\n` +
              `Usage: /backend node | /backend rust [--force]`,
          });
          return;
        }
        if (typeof this.runtime.switchBackendEngine !== 'function') {
          this.pushEntry({ role: 'system', text: t('backend.engine.unavailableTitle') });
          return;
        }
        this.pushEntry({
          role: 'system',
          text: t('backend.engine.switching', { engine: target.toUpperCase() }),
        });
        const res = await this.runtime.switchBackendEngine(target, { force });
        if (res?.ok === false) {
          this.pushEntry({
            role: 'system',
            text: res.error || t('backend.engine.busyPrompt'),
          });
        }
        return;
      }
      case 'devices':
      case 'hardware': {
        const call = async (method: string, params: Record<string, unknown>) => {
          const reply = await this.runtime.api!.remoteCall(method, params);
          if (!reply?.ok) throw new Error(reply?.error || t('ui.remoteDevices.unavailable'));
          return reply.result;
        };
        const items = [];
        let offset = 0;
        if (name === 'devices' && argText.trim())
          items.push(await call('device.get', { deviceId: argText.trim() }));
        else
          do {
            const page = await call(name === 'devices' ? 'device.page' : 'tool.list', {
              offset,
              limit: 32,
            });
            items.push(...page.items);
            offset = page.nextOffset;
          } while (offset !== null && items.length < 4096);
        const text = items.length
          ? items
              .map((item) =>
                name === 'devices'
                  ? `${item.label || item.id} (${item.id}) · ${item.online ? t('ui.remoteDevices.online') : t('ui.remoteDevices.offline')}\n` +
                    (item.policy
                      ? Object.entries(item.policy?.tools || {})
                          .map(
                            ([tool, grant]) =>
                              `  ${tool} · ${(grant as { resources: string[] }).resources.join(', ')}`,
                          )
                          .join('\n')
                      : `${item.toolCount} · ${t('ui.remoteDevices.authorizedTools')} · /devices ${item.id}`)
                  : `${item.name} · ${item.description || ''}`,
              )
              .join('\n\n')
          : t('ui.remoteDevices.empty');
        this.state.messages.push({ role: 'system', text });
        return;
      }
      case 'update': {
        if (argText.trim() && argText.trim() !== 'install') throw new Error('/update [install]');
        if (argText.trim() === 'install') {
          const state = await this.runtime.api!.updatesStatus();
          this.state.modal = {
            kind: 'updateConfirm',
            title:
              state.kind === 'launcher' ? t('ui.update.launcherConfirm') : t('ui.update.confirm'),
            selected: 0,
            options: [
              { label: t('ui.update.later'), value: false },
              { label: t('ui.update.install'), value: true },
            ],
          };
        } else {
          await this.runtime.api!.updatesStart();
          this.state.toast = {
            text: t('ui.update.started'),
            expiresAt: this.clock() + 5000,
          };
        }
        return;
      }
      case 'cwd': {
        const result = await this.runtime.openCurrentDirectory(this.activeKey);
        if (!result.ok)
          throw new Error(result.code === 'NO_DESKTOP' ? t('ui.tui.noDesktop') : result.error);
        this.state.toast = { text: result.path };
        return;
      }
      case 'undo': {
        const key = this.activeKey,
          state = this.state,
          editor = this.editor;
        const result = await this.runtime.undo(key);
        if (!result.ok) throw new Error(result.error);
        await this.settled();
        const index = (
          state.messages as unknown as {
            findLastIndex(predicate: (entry: TuiMessage) => boolean): number;
          }
        ).findLastIndex((entry) => entry.kind === 'user');
        if (index >= 0) state.messages.splice(index);
        const view = this._sessionViews.get(key!);
        view?.tools.clear();
        if (view) view.stream = null;
        if (key === this.activeKey) {
          this._toolEntries.clear();
          this._streamEntry = null;
        }
        state.running = false;
        state.scrollOffset = 0;
        state.selection = null;
        state.search = null;
        state.modal = null;
        editor.setValue(result.text || '');
        if (result.attachments?.length && key === this.activeKey)
          this.attachments = result.attachments;
        if (result.quote || result.excludedTopics)
          editor.undoContext = {
            text: result.text,
            options: { quote: result.quote, excludedTopics: result.excludedTopics },
          };
        state.toast = {
          text: t('ui.tui.undone'),
        };
        return;
      }
      case 'workspace': {
        const target = argText.trim();
        if (!target) {
          await this._openWorkspaceModal(this.state.hostWorkspace || undefined);
          return;
        }
        if (target === 'sync') {
          const state = this.state;
          const result = await this.runtime.syncWorkspace(this.activeKey);
          if (result?.ok === false)
            throw new Error(result.error || 'Workspace synchronization failed');
          state.messages.push({
            kind: 'notice',
            text: t('ui.tui.workspaceSynced', {
              path: state.hostWorkspace || state.workspace,
            }),
          });
          return;
        }
        const directory = target.replace(/^(["'])(.*)\1$/, '$2');
        await this._setWorkspace(directory, { local: !directory.startsWith('/workspace') });
        return;
      }
      case 'todo': {
        this._openTodoModal();
        return;
      }
      case 'usage': {
        await this._openUsage();
        return;
      }
      case 'claude': {
        if (this.runtime.isFeatureSupported && !this.runtime.isFeatureSupported('claudeSdk')) {
          this.pushEntry({
            role: 'system',
            text: `${t('backend.engine.unavailableTitle')}\n${t('backend.engine.unavailableBody', { feature: 'Claude SDK' })}\n/backend node`,
          });
          return;
        }
        const [action, ...rest] = (argText || '').trim().split(/\s+/);
        if (action === 'code')
          this.editor.history = this.editor.history.filter(
            (line) => !/^\/claude\s+code\b/.test(line),
          );
        const api = this.runtime.api!;
        const state = await api.claudeStatus();
        if (state.ok === false) throw new Error(state.error);
        let result;
        if (action === 'login') result = await api.claudeLogin();
        else if (action === 'code') result = await api.claudeCode(rest.join(' '));
        else if (action === 'cancel') result = await api.claudeCancel();
        else if (action === 'logout') result = await api.claudeLogout(state.activeId);
        else if (action === 'model') {
          result = await api.claudeModels();
          if (result.ok)
            this.state.modal = {
              kind: 'claudeModel',
              title: 'Claude Pro / Max',
              body: t('ui.tui.claudeChooseModel'),
              models: result.models,
              options: result.models.map((m) => ({ label: m.name, value: m.id })),
              selected: 0,
            };
        } else {
          this.state.modal = {
            kind: 'claudeAccount',
            title: 'Claude Pro / Max',
            body:
              state.pending?.url || state.error || '/claude login · /claude model · /claude logout',
            options: state.accounts.map((a) => ({ label: a.label + ' · ' + a.plan, value: a.id })),
            selected: 0,
          };
        }
        if (result?.ok === false) throw new Error(result.error);
        if (result?.pending)
          this.pushEntry({
            kind: 'notice',
            text: t('ui.tui.claudeLoginPending'),
          });
        return;
      }
      case 'relationship': {
        const value = await this.runtime.api?.babeRelationshipGet?.();
        if (!value?.ok) throw new Error(t('ui.tui.relationshipUnavailable'));
        this.state.modal = {
          kind: 'relationship',
          title: t('ui.tui.relationshipTitle'),
          subtitle: t('ui.tui.relationshipStage.' + value.stage),
          body:
            t('ui.tui.relationshipMetrics', {
              ...Object.fromEntries(
                Object.entries(value.metrics).map(([k, v]) => [k, Math.round(v)]),
              ),
              days: value.daysTogether,
            }) +
            '\n\n' +
            (value.memories.length
              ? value.memories.map((m) => '• ' + m.content).join('\n')
              : t('ui.tui.relationshipEmpty')),
          options: [{ label: t('ui.tui.helpClose'), value: 'close' }],
          selected: 0,
        };
        return;
      }
      case 'model': {
        const state = await this._loadModelPoolState();
        if (!state.entries.length) {
          this.pushEntry({
            kind: 'system',
            text:
              t('ui.tui.modelLine', {
                model: state.currentModel || t('ui.tui.workspaceUnset'),
                provider: state.currentProvider ? ' @ ' + state.currentProvider : '',
              }) +
              '\n' +
              t('ui.tui.modelPoolEmpty'),
          });
          return;
        }
        const query = String(argText || '').trim();
        if (!query) {
          this._openModelPoolModal(state, state.entries);
          return;
        }
        const lower = query.toLowerCase();
        let matches = state.entries.filter(
          (entry) =>
            String(entry.id || '').toLowerCase() === lower ||
            String(entry.label || '').toLowerCase() === lower ||
            String(entry.model || '').toLowerCase() === lower,
        );
        if (!matches.length && /^\d+$/.test(query)) {
          const idx = Number(query) - 1;
          if (idx >= 0 && idx < state.entries.length) matches = [state.entries[idx]];
        }
        if (!matches.length) {
          matches = state.entries.filter((entry) =>
            [entry.label, entry.model, entry.provider, entry.id]
              .filter(Boolean)
              .join(' ')
              .toLowerCase()
              .includes(lower),
          );
        }
        if (matches.length === 1) {
          await this._selectPoolModel(matches[0]);
          return;
        }
        if (matches.length > 1) {
          this._openModelPoolModal(state, matches, query);
          return;
        }
        this.pushEntry({
          kind: 'system',
          text:
            t('ui.tui.modelNotFound', { query }) +
            '\n' +
            t('ui.tui.modelPool', {
              models: state.entries.map((entry) => entry.label || entry.model).join('、'),
            }),
        });
        return;
      }
      case 'status': {
        const session = (this.runtime.getSession(this.activeKey) || {}) as Partial<SessionInfo>;
        this.pushEntry({
          kind: 'system',
          text:
            t('ui.tui.statusLine', {
              key: session.key || this.activeKey,
              mode: this.state.mode,
              status: session.status || 'idle',
            }) +
            (this.state.workspace
              ? '\n' + t('ui.tui.statusWorkspace', { path: this.state.workspace })
              : ''),
        });
        return;
      }
      case 'clear': {
        if (argText.trim() === 'context') {
          await this.runtime.agentAction(this.activeKey, 'clearContextOnly');
          this.pushEntry({ kind: 'notice', text: t('ui.tui.contextCleared') });
          return;
        }
        this.state.messages = [];
        this.state.scrollOffset = 0;
        this._toolEntries.clear();
        this._streamEntry = null;
        this._saveView();
        return;
      }
      case 'stop': {
        this._stop();
        return;
      }
      case 'continue': {
        const text = argText.trim() || t('ui.tui.continueDefault');
        await this._send(text);
        return;
      }
      case 'compact': {
        if (typeof this.runtime.agentAction === 'function') {
          const result = await this.runtime.agentAction(this.activeKey, 'compactNow', [
            argText.trim(),
          ]);
          if (!result.result?.ok)
            this.state.toast = {
              text: result.result?.message || t('ui.compaction.error'),
              type: 'error',
              expiresAt: this.clock() + 7000,
            };
          return;
        }
        await this._send(t('ui.tui.compactHint'));
        return;
      }
      case 'quit': {
        this.onQuit();
        return;
      }
      case 'thinking': {
        this._thinkingExpanded = !this.state.thinkingExpanded;
        this.state.thinkingExpanded = this._thinkingExpanded;
        for (const view of this._sessionViews.values())
          view.state.thinkingExpanded = this._thinkingExpanded;
        this.state.scrollOffset = 0;
        try {
          await this._saveTuiPreferences({ thinkingExpanded: this._thinkingExpanded });
        } catch (error) {
          this.pushEntry({
            kind: 'system',
            text: (error as { message?: string }).message || String(error),
          });
        }
        this.pushEntry({
          kind: 'notice',
          text: this.state.thinkingExpanded
            ? t('ui.tui.thinkingExpanded')
            : t('ui.tui.thinkingCollapsed'),
        });
        return;
      }
      case 'minimal': {
        const value = argText.trim().toLowerCase();
        if (value && !['on', 'off', 'toggle'].includes(value)) {
          this.pushEntry({
            kind: 'system',
            text: t('ui.tui.minimalUsage'),
          });
          return;
        }
        if (this.state.running) {
          this.pushEntry({
            kind: 'notice',
            text: t('ui.tui.minimalBusy'),
          });
          return;
        }
        if (this.state.mode === 'babe') {
          this.pushEntry({
            kind: 'notice',
            text: t('ui.tui.minimalBabe'),
          });
          return;
        }
        const enabled = value === 'on' || (value !== 'off' && !this.state.minimalMode);
        const result = await this.runtime.setMinimalMode(this.activeKey, enabled);
        if (!result?.ok) {
          this.pushEntry({
            kind: 'system',
            text: result?.error || t('ui.tui.unknownError'),
          });
          return;
        }
        this.state.minimalMode = result.minimalMode;
        this.pushEntry({
          kind: 'notice',
          text: this.state.minimalMode ? t('ui.tui.minimalOn') : t('ui.tui.minimalOff'),
        });
        return;
      }
      case 'theme': {
        const value = argText.trim().toLowerCase();
        if (value && !['on', 'off', 'toggle'].includes(value)) {
          this.pushEntry({ kind: 'system', text: t('ui.tui.themeUsage') });
          return;
        }
        const followGuiTheme =
          value === 'on' || (value !== 'off' && this.state.settings?.tui?.followGuiTheme === false);
        await this._saveTuiPreferences({ followGuiTheme });
        this.pushEntry({
          kind: 'notice',
          text: followGuiTheme ? t('ui.tui.themeGui') : t('ui.tui.themeTerminal'),
        });
        return;
      }
      case 'mouse': {
        const value = argText.trim().toLowerCase();
        if (value && !['on', 'off', 'toggle'].includes(value)) {
          this.pushEntry({ kind: 'system', text: t('ui.tui.mouseUsage') });
          return;
        }
        const mouse =
          value === 'on' || (value !== 'off' && this.state.settings?.tui?.mouse === false);
        await this._saveTuiPreferences({ mouse });
        this.pushEntry({
          kind: 'notice',
          text: mouse ? t('ui.tui.mouseOn') : t('ui.tui.mouseOff'),
        });
        return;
      }
      case 'vmdesk': {
        if (this.runtime.isFeatureSupported && !this.runtime.isFeatureSupported('vm')) {
          this.pushEntry({
            role: 'system',
            text: `${t('backend.engine.unavailableTitle')}\n${t('backend.engine.unavailableBody', { feature: 'VM Desktop' })}\n/backend node`,
          });
          return;
        }
        await this._openVmDesktop();
        return;
      }
      default: {
        this.pushEntry({
          kind: 'system',
          text: t('ui.tui.unknownCommandPrefix') + name,
        });
      }
    }
  }

  async _setWorkspace(directory: string, options: unknown): Promise<void> {
    const state = this.state;
    const key = this.activeKey;
    const result = await this.runtime.setWorkspace(key, directory, options);
    if (result?.ok === false) throw new Error(result.error || 'Invalid workspace');
    state.workspace = result?.workspacePath || directory;
    state.hostWorkspace = result?.hostPath || '';
    state.workspaceError = '';
    if (this.activeKey === key) this._reloadCustomCommands();
    state.messages.push({
      kind: 'notice',
      text:
        t('ui.tui.workspaceSet', { path: state.workspace }) +
        (state.hostWorkspace && state.hostWorkspace !== state.workspace
          ? '\n' + t('ui.tui.workspaceLocal', { path: state.hostWorkspace })
          : ''),
    });
  }

  async _loadModelPoolState() {
    const settings = await this.runtime.getSettings().catch(() => this.state.settings || {});
    const llm = (settings && settings.llm) || {};
    const rawPool = Array.isArray(llm.pool) ? llm.pool : [];
    const rawById = new Map();
    for (const row of rawPool) {
      if (row && row.id) rawById.set(row.id, row);
    }
    let sessionModels = null;
    if (typeof this.runtime.getSessionModels === 'function' && this.activeKey) {
      sessionModels = await this.runtime.getSessionModels(this.activeKey).catch(() => null);
    }
    const baseEntries = Array.isArray(sessionModels?.entries)
      ? sessionModels.entries
      : rawPool
          .filter((entry) => entry && entry.model && entry.enabled !== false)
          .sort((a, b) => (Number(a.priority) || 0) - (Number(b.priority) || 0))
          .map((entry) => ({
            id: entry.id || entry.model,
            label: entry.label || entry.model,
            model: entry.model,
            provider: entry.provider || llm.provider || 'openai-compat',
            default: Boolean(entry.id && entry.id === llm.activeEntryId),
          }));
    const entries = baseEntries.map((entry) => {
      const raw = rawById.get(entry.id) || {};
      return {
        ...entry,
        label: entry.label || entry.model,
        provider: entry.provider || raw.provider || llm.provider || 'openai-compat',
        effort: raw.effort || '',
        vision: Boolean(raw.vision),
      };
    });
    const session = this.runtime.getSession?.(this.activeKey);
    const currentModel =
      sessionModels?.model || session?.model || this.state.model || llm.model || '';
    const selected = sessionModels?.selected || llm.activeEntryId || '';
    const currentEntry = entries.find((entry) => entry.id === selected);
    const currentProvider = currentEntry?.provider || llm.provider || '';
    const busy = Boolean(sessionModels?.busy || session?.busy || this.state.running);
    return {
      busy,
      selected,
      currentModel,
      currentProvider,
      effort: sessionModels?.effort || '',
      entries,
    };
  }

  _openModelPoolModal(state: ModelPoolState, entries: LlmPoolEntry[], filterQuery = ''): void {
    const selectedIdx = entries.findIndex(
      (entry) =>
        (state.selected && entry.id === state.selected) ||
        (!state.selected && entry.model === state.currentModel),
    );
    const extraParts = [];
    if (state.effort && state.effort !== 'off') extraParts.push('effort: ' + state.effort);
    if (state.busy) extraParts.push(t('ui.tui.modelPickerBusy'));
    if (filterQuery) extraParts.push('"' + filterQuery + '"');
    this.state.modal = {
      kind: 'modelPool',
      colorKey: 'permission',
      title: t('ui.tui.modelPickerTitle'),
      subtitle: t('ui.tui.modelPickerSubtitle', {
        model: state.currentModel || t('ui.tui.workspaceUnset'),
        extra: extraParts.length ? ' · ' + extraParts.join(' · ') : '',
      }),
      entries,
      busy: state.busy,
      options: entries.map((entry) => {
        const isCurrent =
          (state.selected && entry.id === state.selected) ||
          (!state.selected && entry.model === state.currentModel);
        const hintParts = [];
        if (entry.label && entry.label !== entry.model) hintParts.push(entry.model);
        if (entry.provider) hintParts.push(entry.provider);
        if (entry.effort && entry.effort !== 'off') hintParts.push('effort:' + entry.effort);
        if (entry.vision) hintParts.push('vision');
        if (entry.default) hintParts.push(t('ui.tui.modelDefaultTag'));
        if (isCurrent) hintParts.push(t('ui.tui.modelCurrentTag'));
        return {
          label: (isCurrent ? '● ' : '  ') + (entry.label || entry.model),
          hint: hintParts.join(' · '),
          value: entry.id,
        };
      }),
      selected: Math.max(0, selectedIdx),
      footer: t('ui.tui.modelPickerFooter'),
    };
  }

  async _selectPoolModel(entry: LlmPoolEntry | null | undefined): Promise<void> {
    if (!entry) return;
    if (this.runtime.getSession?.(this.activeKey)?.busy || this.state.running) {
      this.pushEntry({
        kind: 'system',
        text: t('ui.tui.modelSwitchBusy'),
      });
      return;
    }
    if (typeof this.runtime.selectSessionModel === 'function') {
      const res = await this.runtime.selectSessionModel(this.activeKey, entry.id);
      this.state.model = (res?.view?.model || entry.model) as string;
    } else {
      this.state.model = entry.model as string;
      if (typeof this.runtime.saveSettings === 'function') {
        await this.runtime.saveSettings({
          llm: {
            activeEntryId: entry.id,
            model: entry.model,
            provider: entry.provider || this.state.settings?.llm?.provider,
          },
        });
      }
    }
    this._saveView();
    const displayLabel =
      entry.label && entry.label !== entry.model ? `${entry.label} (${entry.model})` : entry.model;
    this.pushEntry({
      kind: 'notice',
      text: t('ui.tui.modelSwitched', { label: displayLabel }),
    });
  }

  async _openUsage(): Promise<void> {
    const key = this.activeKey;
    const stats = this.runtime.getStats?.(key) || {};
    const usage = stats.usage || this.state.usage || {};
    const context = stats.context || this.state.context;
    const modal: ModalState = {
      kind: 'usage',
      title: t('ui.tui.usageTitle'),
      body:
        t('ui.tui.usageLine', {
          prompt: usage.prompt || 0,
          completion: usage.completion || 0,
          total: usage.total || 0,
        }) +
        (context?.max
          ? '\n' +
            t('ui.tui.usageContext', {
              used: context.used || 0,
              max: context.max,
            })
          : ''),
      subtitle: t('ui.tui.usageLoading'),
      options: [{ label: t('ui.tui.helpClose'), value: 'close' }],
      selected: 0,
    };
    this.state.modal = modal;
    try {
      const data =
        (await this.runtime.getSubscriptionUsage?.(key, { force: true, includeWindows: true })) ||
        stats.subscriptionUsage ||
        this.state.subscriptionUsage;
      if (this.activeKey !== key || this.state.modal !== modal) return;
      const { formatUsage } = require('../shared/usage-indicator');
      const language = this.state.settings?.language || 'zh-CN';
      const indicator = data ? formatUsage(data, language) : null;
      modal.subtitle = indicator?.text || t('ui.tui.usageUnavailable');
      modal.usageRows = (data?.windows || []).map((window) => ({
        label:
          (window.label ? window.label + ' · ' : '') + t('ui.tui.usagePeriod.' + window.period),
        pct: window.usedPercent,
        detail: window.resetsAt
          ? t('ui.tui.usageReset', {
              time: new Date(window.resetsAt).toLocaleString(language),
            })
          : '',
      }));
      if (indicator?.title) modal.body += '\n' + indicator.title;
      if (!data?.subscription && Number.isFinite(stats.costUSD))
        modal.body +=
          '\n' +
          t('ui.tui.usageSessionCost', {
            cost: '$' + (stats.costUSD as number).toFixed(4),
          });
      if (data?.subscription && data.equivalent) {
        const estimate = formatUsage({ ...data, mode: 'api-equivalent' }, language);
        if (data.mode !== 'api-equivalent') modal.body += '\n' + estimate.text;
      }
    } catch {
      if (this.state.modal === modal) modal.subtitle = t('ui.tui.usageUnavailable');
    }
  }

  _workspaceFailure() {
    return t('ui.tui.workspaceFailed', { error: this.state.workspaceError });
  }

  async _openWorkspaceModal(directory: string | undefined): Promise<void> {
    const state = this.state;
    if (!this.runtime.listLocalWorkspaceDirectories) {
      this.pushEntry({ kind: 'system', text: t('ui.tui.workspaceUsage') });
      return;
    }
    const result = (await this.runtime.listLocalWorkspaceDirectories(
      directory,
    )) as WorkspaceDirectoriesResult;
    if (result?.ok === false) throw new Error(result.error || 'Directory cannot be read');
    if (state !== this.state) return;
    this.state.modal = {
      kind: 'workspace',
      colorKey: 'permission',
      title: t('ui.tui.workspacePickerTitle'),
      subtitle: result.path,
      options: [
        { label: t('ui.tui.useDirectory'), value: result.path, select: true },
        ...(result.parent !== result.path ? [{ label: '↑ ..', value: result.parent }] : []),
        ...[...new Set([result.home, ...(result.roots || [])])]
          .filter((entry) => entry && entry !== result.path)
          .map((entry) => ({ label: '↗ ' + entry, value: entry })),
        ...(result.directories || []).map((entry) => ({
          label: entry.name + '/',
          value: entry.path,
        })),
      ],
      selected: 0,
      footer: t('ui.tui.workspacePickerFooter'),
    };
  }

  async _openHistoryModal(action = 'open', query = ''): Promise<void> {
    const state = this.state;
    const mode = state.mode;
    const workspace = state.workspace || undefined;
    const live = (this.runtime.listSessions() || []).filter(
      (session) =>
        session.mode === mode &&
        (!session.profile || session.profile === 'default') &&
        (mode !== 'code' || session.workspacePath === workspace),
    );
    let list: HistoryItem[] = [];
    try {
      list = (await this.runtime.listHistory(mode, workspace)) || [];
    } catch (error) {
      state.messages.push({
        kind: 'system',
        text: t('ui.tui.historyReadFailed') + (error as { message?: string }).message,
      });
      if (action !== 'rename') return;
    }
    if (this.state !== state) return;
    const prefix = query.toLowerCase();
    const byTopic = prefix.startsWith('#');
    const options: HistoryOption[] = (
      byTopic ? filterHistoriesByTopic(list, null, prefix.slice(1), true) : list
    )
      .filter(
        (item) =>
          byTopic ||
          !prefix ||
          String(item.title || 'New')
            .toLowerCase()
            .includes(prefix) ||
          String(item.id).toLowerCase().includes(prefix) ||
          extractConversationTopics(item).some((t) => t.toLowerCase().includes(prefix)),
      )
      .map((item) => {
        const session = live.find((entry) => entry.conversationId === item.id);
        const title = item.title || 'New';
        const current = session?.key === this.activeKey;
        const date =
          item.date ||
          item.updatedAt ||
          (Number(item.ts) > 0 ? new Date(Number(item.ts)).toISOString() : '');
        return {
          label:
            title +
            (byTopic
              ? '  ' +
                extractConversationTopics(item)
                  .map((t) => '#' + t)
                  .join(' ')
              : '') +
            (current ? ' · ' + t('ui.tui.currentSession') : '') +
            (date ? '  · ' + String(date).slice(0, 10) : ''),
          value: item.id,
          target: {
            id: item.id,
            mode,
            workspace,
            title,
            ...(action === 'rename' && session ? { key: session.key } : {}),
          },
        };
      });
    if (action === 'rename') {
      const saved = new Set(options.map((option) => option.target.key).filter(Boolean));
      options.unshift(
        ...live
          .filter((session) => !saved.has(session.key))
          .map((session) => ({
            label:
              (session.title || 'New') +
              (session.key === this.activeKey ? ' · ' + t('ui.tui.currentSession') : ''),
            value: session.key,
            target: { key: session.key, title: session.title || '' },
          })),
      );
    }
    if (options.length === 0) {
      this.pushEntry({
        kind: 'system',
        text: prefix ? t('ui.tui.noMatchingSessions') : t('ui.tui.historyEmpty', { mode }),
      });
      return;
    }
    this.state.modal = {
      kind:
        action === 'delete' ? 'historyDelete' : action === 'rename' ? 'renameSelect' : 'history',
      colorKey: 'permission',
      title:
        action === 'delete'
          ? t('ui.tui.deletePickerTitle', { mode })
          : action === 'rename'
            ? t('ui.tui.renamePickerTitle', { mode })
            : t('ui.tui.historyTitle', { mode }),
      options,
      selected: 0,
    };
  }

  async _renameSession(target: HistoryOptionTarget, title: string): Promise<void> {
    const state = this.state;
    const result = target.key
      ? await this.runtime.setTitle(target.key, title)
      : await this.runtime.renameHistory(target.mode as string, target.id, title, target.workspace);
    if (result?.ok === false) throw new Error(result.error || 'Rename failed');
    const view =
      target.key === this.activeKey
        ? this.state
        : this._sessionViews.get(target.key as string)?.state;
    if (view) view.title = title;
    state.messages.push({
      kind: 'notice',
      text: t('ui.tui.renamed', { title }),
    });
  }

  async _openHistory(id: string): Promise<void> {
    if (this.state.temporary) await this.newSession('chat');
    const state = this.state;
    const key = this.activeKey;
    try {
      const loaded = await this.runtime.openHistory(key, id);
      if (loaded && loaded.ok === false) {
        state.messages.push({
          kind: 'system',
          text: t('ui.tui.openFailed') + (loaded.error || t('ui.tui.unknownError')),
        });
        return;
      }
      state.title = loaded?.title || '';
      state.minimalMode = loaded?.minimalMode === true;
      state.affection = loaded?.affection ?? state.affection;
      state.relationship = loaded?.relationship || state.relationship;
      state.messages = [];
      state.scrollOffset = 0;
      const view = this._sessionViews.get(key!);
      if (view) {
        view.tools.clear();
        view.stream = null;
      }
      if (this.activeKey === key) this._streamEntry = null;
      state.messages.push({
        kind: 'notice',
        text: t('ui.tui.historyOpened', {
          title: state.title || id,
        }),
      });
      for (const message of (loaded && loaded.messages) || []) {
        this._appendHistoryMessage(message, state);
      }
    } catch (error) {
      state.messages.push({
        kind: 'system',
        text:
          t('ui.tui.openFailed') +
          (error && (error as { message?: string }).message
            ? (error as { message?: string }).message
            : String(error)),
      });
    }
  }

  _appendHistoryMessage(message: HistoryMessage, state: AppState): void {
    if (message.role === 'tool')
      state.messages.push({
        kind: 'tool',
        name: message.name || 'tool',
        status: 'done',
        result: message.content,
      });
    else if (['user', 'assistant', 'system'].includes(message.role)) {
      const content = Array.isArray(message.content)
        ? message.content
            .map((part) => part.text || '')
            .filter(Boolean)
            .join('\n')
        : message.content;
      if (content || message.reasoning || message.attachments?.length)
        state.messages.push({
          kind: message.role,
          text: content || '',
          reasoning: message.reasoning || '',
          reasoningKind: message.reasoningKind,
          attachments: message.attachments || [],
        });
    }
  }

  _openApprovalModal(payload: RuntimeEvent | null | undefined): void {
    this.state.modal = {
      kind: 'approval',
      colorKey: 'permission',
      title: t('ui.tui.approvalTitle'),
      subtitle: (payload && payload.toolName) || t('ui.tui.unknownTool'),
      body: payload && payload.args ? views.summarizeArgs(payload.args, 200) : '',
      options: [
        { label: t('ui.tui.allowOnce'), value: true, hint: 'y' },
        { label: t('ui.tui.allowAlways'), value: 'allow-always', hint: 'a' },
        { label: t('ui.tui.deny'), value: false, hint: 'n' },
      ],
      shortcuts: { y: 0, a: 1, n: 2 },
      selected: 0,
      footer: t('ui.tui.approvalFooter'),
    };
  }

  _openToolAuthModal(payload: RuntimeEvent | null | undefined): void {
    this.state.modal = {
      kind: 'toolAuth',
      colorKey: 'permission',
      title: t('ui.tui.toolAuthTitle'),
      subtitle:
        ((payload && payload.toolName) || '') +
        (payload && payload.category ? '（' + payload.category + '）' : ''),
      body: t('ui.tui.toolAuthBody'),
      options: [
        { label: t('ui.tui.authAlways'), value: 'allow-always', hint: 'a' },
        { label: t('ui.tui.authOnce'), value: 'allow-once', hint: 'y' },
        { label: t('ui.tui.deny'), value: 'deny', hint: 'n' },
      ],
      shortcuts: { a: 0, y: 1, n: 2 },
      selected: 0,
      footer: t('ui.tui.toolAuthFooter'),
    };
  }

  async _saveTuiPreferences(patch: Record<string, unknown>): Promise<void> {
    if (typeof this.runtime.saveSettings === 'function') {
      const settings = await this.runtime.saveSettings({ tui: patch });
      this._applySettings(settings);
    } else {
      // Compatibility for embedded runtimes using the former preference store.
      const tui = { ...(this.state.settings?.tui || {}), ...patch };
      await this.preferences?.save(tui);
      this._applySettings({ ...this.state.settings, tui });
    }
  }

  _openTodoModal(selectedId?: unknown) {
    const todos = this.state.todos || [];
    const previous = this.state.modal?.kind === 'todo' ? this.state.modal : null;
    const scrollOffset = previous?.scrollOffset || 0;
    selectedId ??= previous?.options?.[previous.selected as number]?.value;
    this.state.modal = {
      kind: 'todo',
      scrollOffset,
      colorKey: 'planMode',
      title: t('ui.tui.todoTitle'),
      body: todos.length ? '' : t('ui.tui.todoEmpty'),
      options: todos.length
        ? todos.map((item, index) => ({
            label: (item.done ? '[x] ' : '[ ] ') + (index + 1) + '. ' + item.text,
            value: item.id,
          }))
        : [{ label: t('ui.tui.helpClose'), value: 'close' }],
      footer: todos.length ? t('ui.tui.todoNav') : '',
      selected: Math.max(
        0,
        selectedId == null ? 0 : todos.findIndex((item) => item.id === selectedId),
      ),
      busy: previous?.busy || false,
    };
  }

  // ---------------------------------------------------------------- 内部工具

  pushEntry(entry: TuiMessage): void {
    this.state.messages.push(entry);
  }

  _lastAssistantEntry(): TuiMessage | null {
    for (let i = this.state.messages.length - 1; i >= 0; i -= 1) {
      const entry = this.state.messages[i];
      if (entry.kind === 'assistant') return entry;
    }
    return null;
  }

  _lastToolEntry(name: string): TuiMessage | null {
    for (let i = this.state.messages.length - 1; i >= 0; i -= 1) {
      const entry = this.state.messages[i];
      if (entry.kind === 'tool' && entry.name === name) return entry;
    }
    return null;
  }

  _lastSubAgentEntry(): TuiMessage | null {
    for (let i = this.state.messages.length - 1; i >= 0; i -= 1) {
      const entry = this.state.messages[i];
      if (entry.kind === 'subagent') return entry;
    }
    return null;
  }

  _footerHints() {
    const hints = [];
    if (this.state.selection?.moved) hints.push(t('ui.tui.selectionHint'));
    else if (this.state.running) hints.push(t('ui.tui.escStop'));
    else hints.push(t('ui.tui.enterSend'));
    hints.push(t('ui.tui.hints'));
    if (this.attachments.length > 0)
      hints.push(t('ui.tui.attachmentCountTag', { count: this.attachments.length }));
    return hints;
  }

  _inputHint() {
    // 补全建议由输入框上方的补全面板呈现，这里只显示会话状态
    const modeLabel = views.MODE_LABEL[this.state.mode] || this.state.mode;
    if (this.state.running) return modeLabel + ' · ' + t('ui.tui.running');
    return modeLabel + (this.state.title ? ' · ' + this.state.title : '');
  }
}

export = { TuiApp, MODES };
