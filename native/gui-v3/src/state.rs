// SPDX-License-Identifier: GPL-3.0-or-later
//! Strongly-typed state for the 100% pure-Rust native GUI V3.
use crate::paint::{Ink, R, parse_hex_color};
use serde::Deserialize;
use std::collections::HashMap;

pub const OCCLUDE_INPUT: u8 = 1;
pub const OCCLUDE_INLINE: u8 = 2;
pub const OCCLUDE_FIND: u8 = 4;
pub const OCCLUDE_RECORD: u8 = 8;
pub const OCCLUDE_ALL: u8 = 0x0f;

#[derive(Clone, Copy, PartialEq, Eq, Debug, Default)]
pub enum Page {
    #[default]
    Chat,
    Code,
    Babe,
    SuperAgent,
    Quant,
    Tools,
    Skills,
    Knowledge,
    Memory,
    Automation,
    History,
    Settings,
    About,
}

impl Page {
    pub fn for_mode(mode: &str) -> Self {
        match mode { "code" => Self::Code, "babe" => Self::Babe, _ => Self::Chat }
    }

    pub fn mode(self) -> Option<&'static str> {
        match self {
            Self::Chat => Some("chat"),
            Self::Babe => Some("babe"),
            Self::Code => Some("code"),
            _ => None,
        }
    }
}

#[derive(Clone, Copy, PartialEq, Eq, Debug, Default)]
pub enum Drawer {
    #[default]
    None,
    Todo,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug, Default)]
pub enum Modal {
    #[default]
    None,
    Terminal,
    Downloads,
    AddDownload,
    MessageManager,
    Remote,
    Palette,
    TaskManager,
    ResourceMonitor,
    SettingsAssistant,
    ToolsGroup,
    AvatarStudio,
    RecordEditor,
    Attachments,
    Windows,
    Form,
    Interaction,
    QuickDelete,
    ContextMenu,
    Tarot,
    ImagePreview,
    SubAgent,
    Camera,
    Onboarding,
    PendingRecovery,
    CloseToTray,
    QuantSub,
    QuickOpen,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug, Default)]
pub enum Popover {
    #[default]
    None,
    Approval,
    Reasoning,
    Model,
}

#[derive(Clone, PartialEq, Eq, Debug)]
pub enum InlineTarget {
    Setting(String, bool),
    SettingsSearch,
    SettingsAssistant,
    TodoAdd,
    KnowledgeAdd,
    KnowledgeSearch,
    MemorySearch,
    RecordTags,
    HistorySearch,
    HistoryTitle(String),
    HistoryTopics(String),
    SuperSearch,
    SuperConfig(&'static str),
    #[allow(dead_code)]
    MemoryAdd,
    RemoteUrl,
    RemotePassword,
    RemoteTotp,
    AddDlUrl,
    AddDlFilename,
    AddDlDir,
    MsgMgrFilter,
    ChatSearch,
    #[allow(dead_code)]
    CodeCmd,
    FormField(usize),
    SessionTitle,
    TodoEdit(String),
    SectionSearch(String),
    ViewerSearch,
    CasExpr,
    CasPlot2d,
    CasPlot3d,
    CasSlider,
    SsFormula,
    CodeSearch,
    CodeFilter,
    QuickOpenQuery,
    HistoryTopicFilter,
    QuantOrderQty,
    QuantOrderPrice,
    QuantChatInput,
    QuantRisk(String),
    BabeMemoryEdit(String),
    AvatarPrompt,
    AvatarName,
    AvatarRename(String),
    QuestionCustom(usize),
}

#[derive(Deserialize, Clone, Default)]
#[serde(default)]
pub struct Item {
    pub id: String,
    pub title: String,
    pub live: bool,
    pub busy: bool,
    pub temp: bool,
}

#[derive(Deserialize, Clone, Default)]
#[serde(default)]
pub struct HistoryRow {
    pub id: String,
    pub status: String,
    #[serde(rename = "workingMs")]
    pub working_ms: u64,
    pub title: String,
    #[serde(rename = "updatedAt")]
    pub updated_at: String,
    pub count: usize,
    pub topics: Vec<String>,
    pub workspace: String,
}

#[derive(Deserialize, Clone, Default)]
#[serde(default)]
pub struct CodeEntry {
    pub name: String,
    pub path: String,
    #[serde(rename = "isDir")]
    pub is_dir: bool,
}

#[derive(Deserialize, Clone, Default)]
#[serde(default)]
pub struct SuperTask {
    pub id: String,
    pub title: String,
    pub status: String,
    pub summary: String,
    pub attempts: usize,
    pub tokens: usize,
    pub generation: u64,
    #[serde(rename = "updatedAt")]
    pub updated_at: u64,
    pub mode: String,
}

#[derive(Deserialize, Clone, Default)]
#[serde(default)]
pub struct SuperDelivery {
    pub id: String,
    pub summary: String,
    pub status: String,
    pub read: bool,
    #[serde(rename = "taskId")]
    pub task_id: String,
}

#[derive(Deserialize, Clone, Default)]
#[serde(default)]
pub struct QuantProject {
    pub id: String,
    pub name: String,
    pub symbol: String,
    pub venue: String,
    pub cash: String,
    pub position: String,
    pub fees: String,
}

#[derive(Deserialize, Clone, Default)]
#[serde(default)]
pub struct ToolItem {
    pub name: String,
    pub desc: String,
    pub category: String,
    #[serde(rename = "pluginName")]
    pub plugin_name: String,
    #[serde(rename = "sensitive")]
    pub sensitive: bool,
    pub enabled: bool,
    pub locked: bool,
    #[serde(rename = "compatTier")]
    pub compat_tier: String,
    pub optimized: bool,
}

#[derive(Deserialize, Clone, Default)]
#[serde(default)]
pub struct SkillItem {
    pub id: String,
    pub name: String,
    pub desc: String,
    pub enabled: bool,
    pub bundled: bool,
    pub overrides_bundled: bool,
    pub scripts_count: usize,
    pub kind: String,
}

#[derive(Deserialize, Clone, Default)]
#[serde(default)]
pub struct KnowledgeItem {
    pub id: String,
    pub title: String,
    pub content: String,
}

#[derive(Deserialize, Clone, Default)]
#[serde(default)]
pub struct MemoryItem {
    pub id: String,
    pub content: String,
    pub tags: String,
    pub kind: String,
    pub truncated: bool,
}

#[derive(Deserialize, Clone, Default)]
#[serde(default)]
pub struct AutomationItem {
    pub id: String,
    pub name: String,
    pub trigger: String,
    #[serde(rename = "triggerSummary")]
    pub trigger_summary: String,
    #[serde(rename = "deliveryMode")]
    pub delivery_mode: String,
    pub enabled: bool,
    #[serde(rename = "lastRun")]
    pub last_run: String,
    #[serde(rename = "runCount")]
    pub run_count: usize,
    #[serde(rename = "lastError")]
    pub last_error: String,
}

#[derive(Deserialize, Clone, Default)]
#[serde(default)]
pub struct TodoItem {
    pub id: String,
    pub text: String,
    pub done: bool,
}

#[derive(Deserialize, Clone, Default)]
#[serde(default)]
pub struct TerminalItem {
    pub id: String,
    pub title: String,
    pub cwd: String,
    pub shell: String,
}

#[derive(Deserialize, Clone, Default)]
#[serde(default)]
pub struct DownloadItem {
    pub id: String,
    pub name: String,
    pub status: String,
    pub progress: f32,
    pub completed: u64,
    pub total: u64,
    pub speed: u64,
    pub error: String,
}

#[derive(Deserialize, Clone, Default)]
#[serde(default)]
pub struct ReasoningVariant {
    pub id: String,
    pub label: String,
}

#[derive(Deserialize, Clone, Default)]
#[serde(default)]
pub struct ModelEntry {
    pub id: String,
    pub label: String,
    pub model: String,
    pub provider: String,
    pub default: bool,
}

#[derive(Deserialize, Clone, Default)]
#[serde(default)]
pub struct ManagedMsg {
    pub id: String,
    pub role: String,
    pub content: String,
    pub excluded: bool,
}

#[derive(Deserialize, Clone, Default)]
#[serde(default)]
pub struct SettingCategory {
    pub id: String,
    pub summary: String,
    pub label: String,
    pub help: String,
    pub keywords: String,
}

#[derive(Deserialize, Clone, Default)]
#[serde(default)]
pub struct SettingOption {
    pub value: String,
    pub label: String,
}

#[derive(Deserialize, Clone, Default)]
#[serde(default)]
pub struct SettingField {
    pub path: String,
    pub label: String,
    pub category: String,
    pub kind: String,
    pub secret: bool,
    pub value: String,
    pub options: Vec<SettingOption>,
    pub section: String,
    pub intro: String,
    #[serde(rename = "introSpacing")]
    pub intro_spacing: i32,
    pub toggle: String,
    pub width: i32,
    pub rows: i32,
    pub help: String,
    pub placeholder: String,
    pub multiline: bool,
    pub step: f64,
    pub unit: String,
    pub min: Option<f64>,
    pub max: Option<f64>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SettingSlider {
    pub path: String,
    pub x: i32,
    pub width: i32,
    // Store hundredths so dragging a fractional range never accumulates drift.
    pub min: i32,
    pub max: i32,
    pub step: i32,
}

impl SettingSlider {
    pub fn value_at(&self, x: i32) -> f64 {
        let fraction = ((x - self.x) as f64 / self.width.max(1) as f64).clamp(0., 1.);
        let steps = (fraction * (self.max - self.min) as f64 / self.step as f64).round() as i32;
        (self.min + steps * self.step).min(self.max) as f64 / 100.
    }
}

#[derive(Deserialize, Clone, Default)]
#[serde(default)]
pub struct SettingsRow {
    pub label: String,
    pub detail: String,
    pub action: String,
    pub target: String,
    pub button: String,
}

#[derive(Default)]
pub struct SettingsSection {
    pub rows: Vec<SettingsRow>,
    pub loading: bool,
    pub error: String,
}

#[derive(Deserialize, Clone, Default, PartialEq, Eq)]
#[serde(default)]
pub struct AttachmentItem {
    pub name: String,
    pub path: String,
    pub size: u64,
    #[serde(rename = "isImage")]
    pub is_image: bool,
}

#[derive(Deserialize, Default)]
#[serde(default)]
pub struct Entry {
    pub id: String,
    pub editable: bool,
    pub role: String,
    pub text: String,
    pub detail: String,
    #[serde(rename = "hasDetail")]
    pub has_detail: bool,
    pub reasoning: String,
    pub time: String,
    #[serde(rename = "toolName", alias = "tool_name")]
    pub tool_name: String,
    #[serde(rename = "toolStatus")]
    pub tool_status: String,
    pub excluded: bool,
    pub images: Vec<String>,
    pub files: Vec<String>,
    pub attachments: Vec<AttachmentItem>,
    pub sub_agent: Option<serde_json::Value>,
    #[serde(skip)]
    pub pane: Thought,
    #[serde(skip)]
    pub measured: Option<(i32, i32, i32, i32, i32, bool)>,
}

#[derive(Deserialize)]
pub struct Prompt {
    pub id: String,
    pub kind: String,
    pub detail: String,
}

#[derive(Deserialize, Default)]
#[serde(default)]
pub struct Frame {
    #[serde(rename = "type")]
    pub kind: String,
    pub key: String,
    pub mode: String,
    pub model: String,
    pub title: String,
    pub file: String,
    pub text: String,
    pub reasoning: String,
    pub workspace: String,
    #[serde(rename = "approvalDefault")]
    pub approval_default: String,
    #[serde(rename = "approvalOverride")]
    pub approval_override: Option<String>,
    pub effort: String,
    pub tarot: String,
    #[serde(rename = "contextUsed")]
    pub context_used: usize,
    #[serde(rename = "contextMax")]
    pub context_max: usize,
    pub stats: Option<crate::ui_types::SessionStats>,
    pub messages: Vec<Entry>,
    pub temp: bool,
    pub busy: bool,
    pub online: bool,
    pub shared: Option<bool>,
    pub remote: String,
    pub info: String,
    pub prompt: Option<Prompt>,
    pub items: serde_json::Value,
    // Babe
    pub name: String,
    pub persona: String,
    pub stage: String,
    pub mood: String,
    pub affection: f32,
    pub trust: f32,
    pub familiarity: f32,
    // Code
    pub root: String,
    // Both code_tree and session_models use entries, with different item schemas.
    pub entries: serde_json::Value,
    pub path: String,
    pub content: String,
    pub output: String,
    pub error: String,
    // SuperAgent
    pub paused: bool,
    pub pending: usize,
    #[serde(rename = "maxConcurrency")]
    pub max_concurrency: usize,
    pub counts: serde_json::Value,
    pub config: serde_json::Value,
    pub tasks: Vec<SuperTask>,
    pub deliveries: Vec<SuperDelivery>,
    // Quant
    pub projects: Vec<QuantProject>,
    #[serde(rename = "selectedId")]
    pub selected_id: String,
    #[serde(rename = "riskStatus")]
    pub risk_status: String,
    #[serde(rename = "walletStatus")]
    pub wallet_status: String,
    // Tools
    #[serde(rename = "autoOptimize")]
    pub auto_optimize: bool,
    #[serde(rename = "items_tools")]
    pub tools_unused: Vec<ToolItem>,
    // Shared generic payloads decoded dynamically via raw value where shapes overlap:
    pub url: String,
    pub page: String,
    pub query: String,
    pub location: String,
    pub accent: String,
    #[serde(rename = "accentColor")]
    pub accent_color: String,
    #[serde(rename = "bgColor")]
    pub bg_color: String,
    #[serde(rename = "themeMode")]
    pub theme_mode: String,
    #[serde(rename = "contentWidth")]
    pub content_width: Option<i32>,
    pub density: String,
    #[serde(rename = "focusOutlines")]
    pub focus_outlines: Option<bool>,
    #[serde(rename = "aiName")]
    pub ai_name: String,
    #[serde(rename = "codeWorkspace")]
    pub code_workspace: String,
    pub animations: Option<bool>,
    #[serde(rename = "modalAnimations")]
    pub modal_animations: Option<bool>,
    // Terminal streaming
    pub id: String,
    pub data: String,
    pub history: String,
    #[serde(rename = "endOffset")]
    pub end_offset: usize,
    #[serde(rename = "exitCode")]
    pub exit_code: i32,
    // Downloads
    #[serde(rename = "aria2Ready")]
    pub aria2_ready: bool,
    #[serde(rename = "aria2Port")]
    pub aria2_port: u16,
    #[serde(rename = "globalSpeed")]
    pub global_speed: u64,
    // Session models & reasoning
    pub selected: String,
    #[serde(rename = "defaultEffort")]
    pub default_effort: String,
    pub variants: Vec<ReasoningVariant>,
    pub runtime: String,
    pub version: String,
    #[serde(rename = "builtinsCount")]
    pub builtins_count: usize,
    pub dark: Option<bool>,
    #[serde(rename = "remoteUrl")]
    pub remote_url: String,
    pub categories: Vec<SettingCategory>,
    pub fields: Vec<SettingField>,
    pub manual: Vec<MemoryItem>,
    pub auto: Vec<MemoryItem>,
    #[allow(dead_code)]
    #[serde(flatten)]
    pub extra: HashMap<String, serde_json::Value>,
}

#[allow(dead_code, clippy::enum_variant_names)]
#[derive(Clone, PartialEq, Eq, Debug)]
pub enum Action {
    New,
    Temp,
    Fold,
    Search,
    Palette,
    PaletteActivate(usize),
    CompactNow,
    PaletteRun(usize),
    MoreNav,
    Nav(Page),
    QuitApp,
    Mode(String),
    Pick(usize),
    CloseSession(usize),
    WorkspacePick,
    Theme,
    Accent(Ink),
    Min,
    Max,
    Close,
    Model,
    Choose(usize),
    File,
    Remove,
    RemoveFile(usize),
    Camera,
    Send,
    Stop,
    Down,
    CopySelection,
    QuoteSelection,
    SelectAllText,
    Copy(usize),
    ThoughtToggle(usize),
    JumpMessage(usize),
    RequestPage(i32),
    ToolDetail(usize),
    Idea(usize),
    Prompt,
    Clear,
    ClearChat,
    Retry,
    ToggleDrawer(Drawer),
    OpenModal(Modal),
    CloseModal,
    Noop,
    OpenReasoningPopover,
    OpenModelPicker,
    OpenApproval,
    SetApproval(Option<String>),
    ClosePopover,
    SetEffort(String),
    ResetEffort,
    SliderDown,
    SelectModelEntry(String),
    ManageModelPool,
    ToggleInspector,
    InspectorTab(u8),
    ToggleChatSearch,
    ChatSearchPrev,
    ChatSearchNext,
    #[allow(dead_code)]
    ToggleReasoning,
    OpenSurface(String),
    OpenCodeOSS,
    OpenWorkspaceFolder,
    ToggleRemoteDialog,
    OpenOsk,
    OskKey(&'static str, char),
    OskCandidate(usize),
    OskDrag(bool),
    // Chrome / Session context / Mentions / Slash / Media / Dock / Interactions
    SessionMenu(usize, i32, i32),
    SessionMenuAction(usize, &'static str),
    MessageMenu(usize, i32, i32),
    QuickDeleteOpen(usize, bool),
    QuickDeleteScopeToggle,
    QuickDeleteConfirm,
    ContextMenuRun(Box<Action>),
    CopyRaw(String),
    QuoteMessage(usize),
    SpeakMessage(usize),
    RemoveQuote(usize),
    RemoveMention(usize),
    RemoveExcludedTopic(usize),
    MentionTab(&'static str),
    MentionPick(usize),
    TopicExclude(usize),
    SlashPick(usize),
    VoiceMicToggle,
    ReoptimizeTools,
    ExitTempChat,
    ToggleToolGroup(usize),
    OpenTarot,
    TarotDraw,
    TarotFlip(usize),
    OpenImagePreview(String),
    ImageAction(&'static str),
    OpenSubAgent(usize),
    SavePresentedFile(String),
    CameraCapture(&'static str),
    DockOpen(crate::ui_types::DockPanel),
    DockMinimize,
    DockClose,
    CasTab(u8),
    CasEval,
    CasQuick(String),
    CasPlot(u8, String),
    CasCopy(String),
    CasClear,
    CasToggleSteps(String),
    CasZoom(i32),
    CasResetView,
    CasDelete(String),
    CasStyle(String, String, String),
    CasFile(&'static str),
    CasGraph,
    CasSlider(usize),
    CasAddSlider,
    CasRemoveSlider(String),
    CanvasClear,
    CanvasExport,
    SsSelect(usize, usize),
    SsImport,
    SsExport,
    InteractionCancel,
    InteractionRespond(String),
    QuestionToggle(usize, String),
    GameAiDelta(i8),
    FormSubmit,
    FormSecondary(String),
    FormToggle(usize),
    FormSelect(usize, String),
    FormCopy(usize),
    FormBrowse(usize, bool),
    SectionTab(String, String),
    SectionRowSelect(String, String),
    OnboardingField(&'static str),
    OnboardingProvider(String),
    OnboardingAction(&'static str),
    PendingRecoveryAction(&'static str),
    TrayCloseDecision(&'static str),
    // Babe
    BabeActivity(&'static str),
    BabeRelToggle,
    BabeProactive,
    BabeMemorySave(String),
    CancelInline,
    BabeMemoryDelete(String),
    BabeResetRel,
    // Code
    CodeRefresh,
    CodePick(usize),
    CodeUp,
    CodeEdit,
    CodeRun,
    CodeAiToggle,
    CodeImmersiveToggle,
    CodeIncludeToggle,
    CodeRailTab(u8),
    CodeNewFile,
    CodeNewFolder,
    CodeTabSelect(usize),
    CodeTabClose(usize),
    CodeOpenPath(String),
    CodeSearchRun,
    CodeChangeView(String),
    CodeChangeAction(String, &'static str),
    CodeChangesToggle,
    CodeQuickOpen,
    CodeInstallCodeOSS,
    // SuperAgent
    SuperTogglePause,
    SuperStop(String),
    SuperRetry(String),
    SuperMarkRead(String),
    SuperInspectorToggle,
    SuperInspectorTab(u8),
    SuperFilter(&'static str),
    SuperSortToggle,
    SuperNewTask,
    SuperSelect(String),
    SuperPage(i32),
    SuperMode,
    SuperWorkspace,
    SuperDelete(String),
    SuperRetryEvent(String),
    SuperRespond(bool),
    SuperTemplate(&'static str),
    SuperConfigToggle(u8),
    SuperSourceToggle(&'static str),
    SuperSaveConfig,
    // Quant
    QuantSelect(usize),
    QuantNew,
    QuantRefresh,
    QuantVenue(String),
    QuantSubTab(u8),
    QuantOpenSub(&'static str),
    QuantLayoutToggle,
    QuantFullscreenToggle,
    QuantInterval(u32),
    QuantZoom(i32),
    QuantPaperToggle,
    QuantStrategy(&'static str),
    QuantBacktestRun,
    QuantExportRun(String),
    QuantOrderSide(&'static str),
    QuantOrderType(&'static str),
    QuantOrderSubmit,
    QuantOrderCancelAll,
    QuantOrderCancel(String),
    QuantRiskSave,
    QuantChatSend,
    QuantChatStop,
    QuantChatAutonomousToggle,
    QuantChatPrompt(&'static str),
    QuantImportDataset,
    QuantResearchOpen(String),
    QuantSettingsOpen,
    QuantOpenWallet,
    // Tools
    ToolMode(&'static str),
    ToolAutoToggle,
    ToolToggle(String, bool),
    ToolGroup(String),
    ToolCategoryToggle(String, bool),
    ToolGroupToggle(bool),
    ToolsRefresh,
    ToolRevoke(&'static str),
    // Skills
    SkillDelete(String),
    SkillImport,
    SkillOpen(String, bool),
    // Knowledge
    KnowledgeDelete(String),
    KnowledgeImport,
    KnowledgeDetails(String),
    KnowledgeNew,
    KnowledgeEdit(String),
    // Memory
    MemoryTab(bool),
    MemoryDelete(String, bool),
    MemoryAdd,
    MemoryEdit(String, bool),
    MemoryClearAuto,
    MemoryRefresh,
    RecordSave,
    // Automation
    AutoToggle(String, bool),
    AutoRun(String),
    AutoDelete(String),
    AutoOpen(String),
    AutoCopyId(String),
    // History
    HistoryMode(&'static str),
    HistoryView(&'static str),
    HistoryField(&'static str),
    HistoryPage(i32),
    HistoryTopicPick(String),
    HistoryOpen(String),
    HistoryOpenFolder(String),
    HistoryExport(String, &'static str),
    HistoryDelete(String),
    // Drawers
    TodoFilter(&'static str),
    TodoClearDone,
    TodoToggle(String),
    TodoDelete(String),
    TodoEditStart(String, String),
    TerminalMake,
    TerminalKill(String),
    TerminalSelect(String),
    // Downloads
    DownloadRefresh,
    DownloadClearDone,
    DownloadAction(String, &'static str),
    DownloadAddSubmit,
    // Message Manager
    MsgMgrToggle(String),
    MsgMgrSelectFiltered,
    MsgMgrClearSelection,
    MsgMgrRefresh,
    MsgMgrScopeToggle,
    MsgMgrDelete,
    // Settings & Inline Input
    SettingCategory(String),
    TerminalSettingsTarget,
    TerminalShellCheck,
    TerminalShellPick,
    NotificationTest,
    AvatarLegacy,
    AvatarStudio(String),
    AvatarSelect(bool),
    AvatarCommand(&'static str, String),
    SettingToggle(String, bool),
    SettingOption(String, String),
    SettingSliderDown(SettingSlider),
    SettingSelect(String),
    ToggleProvider(String),
    SettingEditText(String),
    SettingClear(String),
    SettingBgColor(Ink),
    PickColor { background: bool },
    SettingScheme(Ink, Ink),
    SettingThemeMode(&'static str),
    SettingsSearch,
    SettingsClearSearch,
    SettingsScroll(bool, i32),
    SettingsRefresh,
    SettingsSectionLoad(String),
    SettingsSectionAction(String, String, String),
    SettingsAssistantSend,
    SettingsAssistantStop,
    MonitorPause,
    MonitorSort(usize),
    MonitorStat(usize),
    MonitorPosition,
    MonitorPeriod,
    SwitchBackendEngine(&'static str),
    ForceHotSwitch(String),
    DismissSettingNote,
    InlineFocus(InlineTarget, String),
    RemoteDisconnect,
    RemoteConnectSubmit,
    RefreshMetrics,
}

#[derive(Default)]
pub struct Draft {
    pub text: String,
    pub files: Vec<String>,
}

#[derive(Default)]
pub struct RecordEditor {
    pub title: String,
    pub id: String,
    pub kind: &'static str,
    pub content: String,
    pub tags: String,
    pub rect: R,
    pub readonly: bool,
    pub saving: bool,
    pub revision: u64,
    pub original: String,
}

#[allow(dead_code)]
#[derive(Default)]
pub struct Thought {
    pub open: bool,
    pub manual: bool,
    pub starts: Vec<usize>,
    pub anchor: Option<(usize, i32)>,
    pub rect: R,
    pub painted: usize,
    pub body_cache: Option<(i32, i32, usize, i32)>,
    pub overflows: bool,
}

#[allow(dead_code)]
impl Entry {
    pub fn index_thought(&mut self) {
        let blocks = &mut self.pane.starts;
        let mut start = blocks.pop().unwrap_or(0);
        while start < self.reasoning.len() {
            blocks.push(start);
            let mut end = (start + 1536).min(self.reasoning.len());
            while !self.reasoning.is_char_boundary(end) {
                end -= 1
            }
            if end < self.reasoning.len()
                && let Some(split) = self.reasoning[start..end].rfind('\n').filter(|p| *p > 800)
            {
                end = start + split + 1
            }
            start = end;
        }
    }
    pub fn block(&self, i: usize) -> &str {
        &self.reasoning[self.pane.starts[i]
            ..self
                .pane
                .starts
                .get(i + 1)
                .copied()
                .unwrap_or(self.reasoning.len())]
    }
}

pub struct State {
    pub page: Page,
    pub keyboard: Box<crate::ui_types::KeyboardState>,
    pub pending_mode: Option<Page>,
    pub drawer: Drawer,
    pub mode: String,
    pub more_nav_open: bool,
    pub narrow_open: bool,
    pub key: String,
    pub model: String,
    pub title: String,
    pub workspace: String,
    pub effort: String,
    pub tarot: String,
    pub context_used: usize,
    pub context_max: usize,
    pub busy: bool,
    pub temp: bool,
    pub online: bool,
    pub shared: bool,
    pub remote_url: String,
    pub msgs: Vec<Entry>,
    pub prompt: Option<Prompt>,
    pub sessions: Vec<Item>,
    pub models: Vec<Item>,
    pub drafts: HashMap<String, Draft>,
    pub note: String,
    pub info: String,
    pub dark: bool,
    pub accent: Ink,
    pub bg_color: Ink,
    pub theme_mode: String,
    pub font_family: String,
    pub latin_font: String,
    pub font_dir: String,
    pub content_width: i32,
    pub density: String,
    pub focus_outlines: bool,
    pub animations: bool,
    pub modal_animations: bool,
    pub ai_name: String,
    pub runtime_label: String,
    pub app_version: String,
    pub builtins_count: usize,
    pub inspector_open: bool,
    pub inspector_tab: u8,
    pub chat_search_open: bool,
    pub chat_search_query: String,
    pub chat_search_matches: Vec<usize>,
    pub chat_search_idx: usize,
    pub reasoning_open: bool,
    pub modal: Modal,
    pub approval_default: String,
    pub approval_override: Option<String>,
    pub popover: Popover,
    pub anim: crate::anim::Anim,
    pub cmd_selected: usize,
    pub session_variants: Vec<ReasoningVariant>,
    pub session_model_entries: Vec<ModelEntry>,
    pub selected_model_id: String,
    pub default_effort: String,
    pub slider_track: R,
    pub slider_dragging: bool,
    pub slider_drag_val: f32,
    pub show_remote_dialog: bool,
    pub collapsed: bool,
    pub choosing: bool,
    pub searching: bool,
    pub palette_open: bool,
    pub filter: String,
    pub list_offset: usize,
    pub list_scroll: i32,
    pub list_max: i32,
    pub page_scroll: i32,
    pub modal_scroll: i32,
    pub modal_scroll_max: i32,
    pub palette_reveal: bool,
    pub model_offset: usize,
    pub anchor: Option<(usize, i32)>,
    pub draft: Draft,
    pub draft_file_sizes: HashMap<String, u64>,
    pub hits: Vec<(R, Action)>,
    pub overlay_rects: Vec<(R, u8)>,
    pub hover: Option<Action>,
    pub lines: i32,
    pub focused: bool,
    pub input: R,
    pub search: R,
    pub inline_rect: R,
    pub edit_bgs: [Ink; 4],
    pub inline_target: Option<InlineTarget>,
    pub inline_value: String,
    pub chat: R,
    pub sidebar: i32,
    pub mouse: (i32, i32),
    pub drawn: usize,
    pub sending: bool,
    pub offline: bool,
    pub preview: bool,
    // Babe
    pub babe_name: String,
    pub avatars: Box<crate::ui_types::AvatarState>,
    pub babe_stage: String,
    pub babe_mood: String,
    pub babe_affection: f32,
    pub babe_trust: f32,
    pub babe_familiarity: f32,
    pub babe_rel_open: bool,
    // Code
    pub code_root: String,
    pub code_dir: String,
    pub code_tree_scroll: i32,
    pub code_tree_rect: R,
    pub code_file_rect: R,
    pub code_file_readonly: bool,
    pub code_entries: Vec<CodeEntry>,
    pub code_file_path: String,
    pub code_file_content: String,
    pub code_output: String,
    pub code_cmd_draft: String,
    pub code_ai_open: bool,
    pub code_immersive: bool,
    pub code_include_editor: bool,
    // SuperAgent
    pub super_paused: bool,
    pub super_pending: usize,
    pub super_max_concurrency: usize,
    pub super_counts: [usize; 6],
    pub super_inspector_open: bool,
    pub super_inspector_tab: u8,
    pub super_filter: &'static str,
    pub super_sort: &'static str,
    pub super_enabled: bool,
    pub super_independent: bool,
    pub super_observe: bool,
    pub super_max_turns: i32,
    pub super_max_tokens: i32,
    pub super_sources: Vec<String>,
    pub super_tasks: Vec<SuperTask>,
    pub super_deliveries: Vec<SuperDelivery>,
    pub super_events: Vec<SuperDelivery>,
    pub super_selected: String,
    pub super_query: String,
    pub super_offset: usize,
    pub super_mode: String,
    pub super_workspace: String,
    pub super_detail_rows: Vec<Entry>,
    pub super_detail_summary: String,
    pub super_detail_prompt: Option<Prompt>,
    pub super_detail_revision: u64,
    pub super_router_model: String,
    pub super_worker_model: String,
    pub super_rules: String,
    pub super_config_dirty: bool,
    pub super_detail_rect: R,
    pub super_detail_scroll: i32,
    pub super_inspector_rect: R,
    pub super_inspector_scroll: i32,
    // Quant
    pub quant_projects: Vec<QuantProject>,
    pub quant_selected: usize,
    pub quant_risk: String,
    pub quant_wallet: String,
    pub quant_candles: Vec<(f64, f64, f64, f64)>,
    pub quant_quote: String,
    pub quant_market_status: String,
    pub quant_venues: Vec<String>,
    // Tools
    pub tools_mode: &'static str,
    pub tool_auto_optimize: bool,
    pub tools: Vec<ToolItem>,
    pub tool_group: String,
    pub tool_auth: [bool; 2],
    pub tool_permissions: String,
    // Skills
    pub skills: Vec<SkillItem>,
    pub skills_loading: bool,
    // Knowledge
    pub knowledge: Vec<KnowledgeItem>,
    pub knowledge_query: String,
    // Memory
    pub memory_auto_tab: bool,
    pub memory_manual: Vec<MemoryItem>,
    pub memory_auto: Vec<MemoryItem>,
    pub memory_query: String,
    pub memory_revision: u64,
    pub record: RecordEditor,
    // Automation
    pub automations: Vec<AutomationItem>,
    // History
    pub history_mode: &'static str,
    pub history_view: &'static str,
    pub history_rows: Vec<HistoryRow>,
    pub history_query: String,
    // Drawers
    pub todo_filter: &'static str,
    pub todo_viewport: R,
    pub todo_scroll: i32,
    pub todo_max: i32,
    pub todos: Vec<TodoItem>,
    pub terminals: Vec<TerminalItem>,
    pub terminal_selected: String,
    pub terminal_vm: Option<bool>,
    pub shell_status: String,
    pub terminal_output: String,
    pub term_screens: HashMap<String, crate::term::TermScreen>,
    pub term_viewport: R,
    pub term_cols: usize,
    pub term_rows: usize,
    pub downloads: Vec<DownloadItem>,
    pub aria2_ready: bool,
    pub aria2_port: u16,
    pub dl_global_speed: u64,
    pub add_dl_url: String,
    pub add_dl_filename: String,
    pub add_dl_dir: String,
    // Message manager
    pub mm_items: Vec<ManagedMsg>,
    pub mm_selected: Vec<String>,
    pub mm_scope: &'static str,
    pub mm_filter: String,
    pub mm_summary: String,
    pub mm_loading: bool,
    pub mm_revision: u64,
    pub mm_ready: bool,
    pub mm_saving: bool,
    pub mm_warning: String,
    // Settings
    pub setting_categories: Vec<SettingCategory>,
    pub expanded_providers: std::collections::HashSet<String>,
    pub setting_fields: Vec<SettingField>,
    pub setting_drag: Option<SettingSlider>,
    pub setting_cat: String,
    pub setting_query: String,
    pub setting_rail_scroll: i32,
    pub setting_content_scroll: i32,
    pub setting_rail_max: i32,
    pub setting_content_max: i32,
    pub setting_rail_rect: R,
    pub setting_content_rect: R,
    pub setting_loading: bool,
    pub setting_sections: HashMap<String, SettingsSection>,
    pub settings_assistant_rows: Vec<Entry>,
    pub settings_assistant_busy: bool,
    pub settings_assistant_target: String,
    pub remote_input_url: String,
    pub remote_input_pw: String,
    pub remote_input_totp: String,
    // About live metrics
    pub codeoss_version: String,
    pub metrics_json: serde_json::Value,
    pub owner_pid: Option<u32>,
    pub backend_engine: String,
    pub backend_rust_available: bool,
    pub backend_features: HashMap<String, bool>,
    pub setting_switch_busy: Option<(String, usize)>,
    pub note_is_error: bool,
    pub monitor: crate::desktop_metrics::Monitor,
    pub monitor_frozen: Option<Box<crate::desktop_metrics::Monitor>>,
    pub monitor_sort: usize,
    pub monitor_desc: bool,
    pub monitor_scroll: i32,
    pub monitor_stats: [bool; 4],
    pub monitor_position: usize,
    pub monitor_period: u32,
    pub monitor_fps: Option<f64>,
    // Queue of surfaces requested by backend/Agent
    pub pending_surface: Option<(String, String, String)>,
    // Extended V2-parity sub-states (boxed to keep State small on stack)
    pub form: Box<crate::ui_types::FormDialog>,
    pub rich_sections: HashMap<String, crate::ui_types::RichSection>,
    pub interaction: Box<crate::ui_types::InteractionState>,
    pub quick_delete: Box<crate::ui_types::QuickDeleteState>,
    pub context_menu: Box<crate::ui_types::ContextMenuState>,
    pub dock: Box<crate::ui_types::DockState>,
    pub chat_ext: Box<crate::ui_types::ChatExtState>,
    pub code_ext: Box<crate::ui_types::CodeExtState>,
    pub quant_ext: Box<crate::ui_types::QuantExtState>,
    pub onboarding: Box<crate::ui_types::OnboardingState>,
    pub media: Box<crate::ui_types::MediaModalState>,
    pub pending_recovery: Vec<crate::ui_types::PendingSessionItem>,
    pub history_ext: Box<crate::ui_types::HistoryExtState>,
    pub automation_server: crate::ui_types::AutomationServerStatus,
    pub tools_ext: Box<crate::ui_types::ToolsExtState>,
    pub memory_ext: Box<crate::ui_types::MemoryExtState>,
    pub sidebar_dragging: bool,
    pub close_to_tray_pref: String,
    pub tray_enabled: bool,
    pub tray_prefs_known: bool,
    pub owner_tray: bool,
    pub camera: Box<crate::ui_types::CameraState>,
}

impl Default for State {
    fn default() -> Self {
        Self::new()
    }
}

impl State {
    pub fn approval_policy(&self) -> &str {
        self.approval_override.as_deref().unwrap_or(&self.approval_default)
    }

    pub fn effort_ratio(&self) -> f32 {
        if self.session_variants.len() < 2 {
            return 0.0;
        }
        let idx = self
            .session_variants
            .iter()
            .position(|v| v.id == self.effort)
            .unwrap_or(0);
        idx as f32 / (self.session_variants.len() - 1) as f32
    }

    pub fn effort_label_at(&self, t: f32) -> &str {
        if self.session_variants.is_empty() {
            return if self.effort.is_empty() { "off" } else { &self.effort };
        }
        let n = self.session_variants.len();
        let idx = ((t.clamp(0.0, 1.0) * (n - 1) as f32).round() as usize).min(n - 1);
        &self.session_variants[idx].id
    }

    pub fn set_input(&mut self, rect: R, bg: Ink) {
        self.input = rect;
        self.edit_bgs[0] = bg;
    }

    pub fn set_search(&mut self, rect: R, bg: Ink) {
        self.search = rect;
        self.edit_bgs[1] = bg;
    }

    pub fn set_inline(&mut self, rect: R, bg: Ink) {
        self.inline_rect = rect;
        self.edit_bgs[2] = bg;
    }

    pub fn feature_supported(&self, key: &str) -> bool {
        self.backend_features.get(key).copied().unwrap_or(true)
    }

    pub fn set_record_rect(&mut self, rect: R, bg: Ink) {
        self.record.rect = rect;
        self.edit_bgs[3] = bg;
    }

    pub fn new() -> Self {
        Self {
            page: Page::Chat,
            keyboard: Box::default(),
            pending_mode: None,
            drawer: Drawer::None,
            mode: "chat".into(),
            more_nav_open: false,
            narrow_open: false,
            key: String::new(),
            model: String::new(),
            title: crate::i18n::tr("ui.frontend.new").into(),
            workspace: String::new(),
            effort: String::new(),
            tarot: String::new(),
            context_used: 0,
            context_max: 0,
            busy: false,
            temp: false,
            online: false,
            shared: false,
            remote_url: String::new(),
            msgs: Vec::new(),
            prompt: None,
            sessions: Vec::new(),
            models: Vec::new(),
            drafts: HashMap::new(),
            note: String::new(),
            info: String::new(),
            dark: false,
            accent: 0x3d4148,
            bg_color: 0xf7f8fa,
            theme_mode: "light".into(),
            font_family: "Microsoft YaHei".into(),
            latin_font: "Segoe UI".into(),
            font_dir: String::new(),
            content_width: 1280,
            density: "compact".into(),
            focus_outlines: true,
            animations: true,
            modal_animations: true,
            ai_name: "Partner".into(),
            runtime_label: crate::i18n::tr("ui.frontend.host").into(),
            app_version: "1.10.0-alpha.11".into(),
            builtins_count: 0,
            inspector_open: false,
            inspector_tab: 0,
            chat_search_open: false,
            chat_search_query: String::new(),
            chat_search_matches: Vec::new(),
            chat_search_idx: 0,
            reasoning_open: false,
            modal: Modal::None,
            approval_default: "ask".into(),
            approval_override: None,
            popover: Popover::None,
            anim: crate::anim::Anim::new(),
            cmd_selected: 0,
            session_variants: Vec::new(),
            session_model_entries: Vec::new(),
            selected_model_id: String::new(),
            default_effort: "off".into(),
            slider_track: R::default(),
            slider_dragging: false,
            slider_drag_val: 0.0,
            show_remote_dialog: false,
            collapsed: false,
            choosing: false,
            searching: false,
            palette_open: false,
            filter: String::new(),
            list_offset: 0,
            list_scroll: 0,
            list_max: 0,
            page_scroll: 0,
            modal_scroll: 0,
            modal_scroll_max: 0,
            palette_reveal: false,
            model_offset: 0,
            anchor: None,
            draft: Draft::default(),
            draft_file_sizes: HashMap::new(),
            hits: Vec::new(),
            overlay_rects: Vec::new(),
            hover: None,
            lines: 1,
            focused: false,
            input: R::default(),
            search: R::default(),
            inline_rect: R::default(),
            edit_bgs: [0xffffff; 4],
            inline_target: None,
            inline_value: String::new(),
            chat: R::default(),
            sidebar: 264,
            mouse: (-1, -1),
            drawn: 0,
            sending: false,
            offline: false,
            preview: false,
            babe_name: "Babe".into(),
            avatars: Box::default(),
            babe_stage: crate::i18n::tr("v3.babe.defaultStage").into(),
            babe_mood: crate::i18n::tr("v3.babe.defaultMood").into(),
            babe_affection: 30.0,
            babe_trust: 20.0,
            babe_familiarity: 15.0,
            babe_rel_open: false,
            code_root: String::new(),
            code_dir: String::new(),
            code_tree_scroll: 0,
            code_tree_rect: R::default(),
            code_file_rect: R::default(),
            code_file_readonly: false,
            code_entries: Vec::new(),
            code_file_path: String::new(),
            code_file_content: String::new(),
            code_output: String::new(),
            code_cmd_draft: String::new(),
            code_ai_open: true,
            code_immersive: false,
            code_include_editor: true,
            super_paused: false,
            super_pending: 0,
            super_max_concurrency: 2,
            super_counts: [0; 6],
            super_inspector_open: true,
            super_inspector_tab: 0,
            super_filter: "all",
            super_sort: "priority",
            super_enabled: true,
            super_independent: true,
            super_observe: false,
            super_max_turns: 12,
            super_max_tokens: 100000,
            super_sources: vec!["github".into(), "automation".into(), "notification".into()],
            super_tasks: Vec::new(),
            super_deliveries: Vec::new(),
            super_events: Vec::new(),
            super_selected: String::new(),
            super_query: String::new(),
            super_offset: 0,
            super_mode: "chat".into(),
            super_workspace: String::new(),
            super_detail_rows: Vec::new(),
            super_detail_summary: String::new(),
            super_detail_prompt: None,
            super_detail_revision: 0,
            super_router_model: String::new(),
            super_worker_model: String::new(),
            super_rules: String::new(),
            super_config_dirty: false,
            super_detail_rect: R::default(),
            super_detail_scroll: 0,
            super_inspector_rect: R::default(),
            super_inspector_scroll: 0,
            quant_projects: Vec::new(),
            quant_selected: 0,
            quant_risk: "paper".into(),
            quant_wallet: crate::i18n::tr("v3.quant.uninitialized").into(),
            quant_candles: Vec::new(),
            quant_quote: String::new(),
            quant_market_status: String::new(),
            quant_venues: Vec::new(),
            tools_mode: "chat",
            tool_auto_optimize: true,
            tools: Vec::new(),
            tool_group: String::new(),
            tool_auth: [false; 2],
            tool_permissions: String::new(),
            skills: Vec::new(),
            skills_loading: false,
            knowledge: Vec::new(),
            knowledge_query: String::new(),
            memory_auto_tab: false,
            memory_manual: Vec::new(),
            memory_auto: Vec::new(),
            memory_query: String::new(),
            memory_revision: 0,
            record: RecordEditor::default(),
            automations: Vec::new(),
            history_mode: "chat",
            history_view: "all",
            history_rows: Vec::new(),
            history_query: String::new(),
            todo_filter: "all",
            todo_viewport: R::default(),
            todo_scroll: 0,
            todo_max: 0,
            todos: Vec::new(),
            terminals: Vec::new(),
            terminal_selected: String::new(),
            terminal_vm: None,
            shell_status: String::new(),
            terminal_output: String::new(),
            term_screens: HashMap::new(),
            term_viewport: R::default(),
            term_cols: 100,
            term_rows: 26,
            downloads: Vec::new(),
            aria2_ready: false,
            aria2_port: 0,
            dl_global_speed: 0,
            add_dl_url: String::new(),
            add_dl_filename: String::new(),
            add_dl_dir: String::new(),
            mm_items: Vec::new(),
            mm_selected: Vec::new(),
            mm_scope: "both",
            mm_filter: String::new(),
            mm_summary: String::new(),
            mm_loading: false,
            mm_revision: 0,
            mm_ready: false,
            mm_saving: false,
            mm_warning: String::new(),
            setting_categories: Vec::new(),
            expanded_providers: std::collections::HashSet::new(),
            setting_fields: Vec::new(),
            setting_drag: None,
            setting_cat: "overview".into(),
            setting_query: String::new(),
            setting_rail_scroll: 0,
            setting_content_scroll: 0,
            setting_rail_max: 0,
            setting_content_max: 0,
            setting_rail_rect: R::default(),
            setting_content_rect: R::default(),
            setting_loading: false,
            setting_sections: HashMap::new(),
            settings_assistant_rows: Vec::new(),
            settings_assistant_busy: false,
            settings_assistant_target: String::new(),
            remote_input_url: String::new(),
            remote_input_pw: String::new(),
            remote_input_totp: String::new(),
            codeoss_version: String::new(),
            metrics_json: serde_json::Value::Null,
            owner_pid: None,
            backend_engine: "node".into(),
            backend_rust_available: false,
            backend_features: HashMap::new(),
            setting_switch_busy: None,
            note_is_error: false,
            monitor: Default::default(),
            monitor_frozen: None,
            monitor_sort: 3,
            monitor_desc: true,
            monitor_scroll: 0,
            monitor_stats: [false; 4],
            monitor_position: 0,
            monitor_period: 1,
            monitor_fps: None,
            pending_surface: None,
            form: Box::default(),
            rich_sections: HashMap::new(),
            interaction: Box::default(),
            quick_delete: Box::default(),
            context_menu: Box::default(),
            dock: Box::new(crate::ui_types::DockState {
                cas: crate::ui_types::CasPanel { bounds: crate::ui_types::CAS_BOUNDS, space: crate::ui_types::CAS_SPACE, ..Default::default() },
                ..Default::default()
            }),
            chat_ext: Box::new(crate::ui_types::ChatExtState {
                tarot_visible: true,
                ..Default::default()
            }),
            code_ext: Box::new(crate::ui_types::CodeExtState {
                changes_open: true,
                ai_width: 396,
                ..Default::default()
            }),
            quant_ext: Box::new(crate::ui_types::QuantExtState {
                interval: 300,
                intervals: vec![60, 300, 900, 3600, 21600, 86400],
                strategy: "sma-cross",
                fast: "9".into(),
                slow: "21".into(),
                fee_bps: "10".into(),
                slippage_bps: "5".into(),
                order_side: "buy",
                order_type: "market",
                order_qty: "0.01".into(),
                ..Default::default()
            }),
            onboarding: Box::new(crate::ui_types::OnboardingState {
                provider: "openai-compat".into(),
                ..Default::default()
            }),
            media: Box::new(crate::ui_types::MediaModalState {
                zoom: 1.0,
                ..Default::default()
            }),
            pending_recovery: Vec::new(),
            history_ext: Box::new(crate::ui_types::HistoryExtState {
                field: "title",
                ..Default::default()
            }),
            automation_server: Default::default(),
            tools_ext: Box::default(),
            memory_ext: Box::default(),
            sidebar_dragging: false,
            close_to_tray_pref: "never".into(),
            tray_enabled: false,
            tray_prefs_known: false,
            owner_tray: false,
            camera: Box::default(),
        }
    }

    pub fn fixture(chat: bool) -> Self {
        let mut s = Self {
            preview: true,
            online: true,
            key: "preview".into(),
            model: "DeepSeek V3.2".into(),
            ..Self::new()
        };
        for (idx, title) in [
            "v3.preview.s0",
            "v3.preview.s1",
            "v3.preview.s2",
            "v3.preview.s3",
            "v3.preview.s4",
            "v3.preview.s5",
        ]
        .iter()
        .enumerate()
        {
            s.sessions.push(Item {
                title: crate::i18n::tr(title).to_string(),
                id: idx.to_string(),
                ..Default::default()
            })
        }
        if chat {
            s.chat_ext.request_indices.push(0);
            s.title = s.sessions[0].title.clone();
            s.key = "0".into();
            for (role, t) in [
                ("user", crate::i18n::tr("v3.preview.msgUser")),
                ("assistant", crate::i18n::tr("v3.preview.msgAssistant")),
            ] {
                s.msgs.push(Entry {
                    role: role.into(),
                    text: t.into(),
                    ..Default::default()
                })
            }
        }
        s
    }

    pub fn draft_file_size(&mut self, path: &str) -> u64 {
        if let Some(&sz) = self.draft_file_sizes.get(path) {
            return sz;
        }
        let sz = std::fs::metadata(path).map(|m| m.len()).unwrap_or(0);
        if self.draft_file_sizes.len() > 64 {
            self.draft_file_sizes.clear();
        }
        self.draft_file_sizes.insert(path.to_owned(), sz);
        sz
    }

    pub fn showing_overlay(&self) -> bool {
        self.modal != Modal::None || self.popover != Popover::None
            || self.anim.closing_modal.is_some() || self.anim.closing_popover.is_some()
    }

    pub fn over_transcript(&self, x: i32, y: i32) -> bool {
        matches!(self.page, Page::Chat | Page::Code | Page::Babe)
            && !self.showing_overlay() && self.chat.hit(x, y)
            && !(self.keyboard.visible && self.keyboard.area.hit(x,y))
            && !self.overlay_rects.iter().any(|(area, _)| area.hit(x,y))
    }

    pub fn message_at(&self, x: i32, y: i32) -> Option<usize> {
        if !self.over_transcript(x, y) { return None; }
        self.chat_ext.msg_rects.iter().rev().find_map(|(b, i)| b.hit(x, y).then_some(*i))
    }

    pub fn bound_modal_scroll(&mut self, content: i32, viewport: i32) {
        self.modal_scroll_max = (content - viewport).max(0);
        self.modal_scroll = self.modal_scroll.clamp(0, self.modal_scroll_max);
    }

    pub fn hit(&self, x: i32, y: i32) -> Option<Action> {
        self.hits
            .iter()
            .rev()
            .find_map(|(b, a)| b.hit(x, y).then(|| a.clone()))
    }

    pub fn visible_sessions(&self) -> Vec<usize> {
        let filter = self.filter.to_lowercase();
        self.sessions
            .iter()
            .enumerate()
            .filter_map(|(i, s)| {
                (filter.is_empty() || s.title.to_lowercase().contains(&filter)).then_some(i)
            })
            .collect()
    }

    pub fn apply(&mut self, mut f: Frame) {
        let current = f.key == self.key;
        if f.kind.starts_with("msg_manager_") && (!current || f.extra.get("revision").and_then(serde_json::Value::as_u64) != Some(self.mm_revision)) {
            return;
        }
        if let Some(stats) = &mut f.stats && stats.ticking {
            // Elapsed since the backend sample, independent of remote clock skew.
            stats.measured_at = Some(std::time::Instant::now());
        }
        if matches!(f.kind.as_str(), "settings_data" | "models" | "fonts_changed") {
            if let Some(font) = f.extra.get("fontFace").and_then(|v| v.as_str()) { self.font_family = font.into(); }
            if let Some(font) = f.extra.get("latinFont").and_then(|v| v.as_str()) { self.latin_font = font.into(); }
        }
        if let Some(dir) = f.extra.get("fontDir").and_then(|v| v.as_str()) {
            self.font_dir = dir.to_owned();
        }
        match f.kind.as_str() {
            "ui_locale" => {
                crate::i18n::apply(f.extra.get("language").and_then(|v| v.as_str()).unwrap_or_default());
                self.rich_sections.clear();
            }
            "backend_capabilities" => {
                self.setting_switch_busy = None;
                if let Some(eng) = f.extra.get("engine").and_then(|v| v.as_str()) {
                    self.backend_engine = eng.to_owned();
                }
                if let Some(avail) = f.extra.get("availableEngines").and_then(|v| v.as_object()) {
                    self.backend_rust_available = avail.get("rust").and_then(|v| v.as_bool()).unwrap_or(false);
                }
                if let Some(feats) = f.extra.get("features").and_then(|v| v.as_object()) {
                    self.backend_features.clear();
                    for (k, v) in feats {
                        if let Some(b) = v.as_bool() {
                            self.backend_features.insert(k.clone(), b);
                        }
                    }
                }
            }
            "backend_switch_busy" => {
                let target = f.extra.get("target").and_then(|v| v.as_str()).unwrap_or("node").to_owned();
                let count = f.extra.get("busyCount").and_then(|v| v.as_u64()).unwrap_or(1) as usize;
                self.setting_switch_busy = Some((target, count));
                self.note = crate::i18n::tf("backend.engine.busyHotSwitch", &[("count", &count.to_string())]);
                self.note_is_error = true;
            }
            "connection" => {
                self.online = f.online;
                self.offline = !f.online;
                if let Some(pid) = f.extra.get("ownerPid").and_then(|v| v.as_u64()) {
                    self.owner_pid = u32::try_from(pid).ok();
                } else if !f.online {
                    self.owner_pid = None;
                }
                if !f.online && self.pending_mode.take() == Some(self.page) {
                    self.page = Page::for_mode(&self.mode);
                }
                if let Some(s) = f.shared {
                    self.shared = s
                }
                if !f.remote.is_empty() || !f.online {
                    self.remote_url = f.remote;
                }
            }
            "sidebar" => {
                if let Ok(list) = serde_json::from_value::<Vec<Item>>(f.items.clone()) {
                    self.sessions = list;
                }
            }
            "open_surface" => {
                if !f.page.is_empty() {
                    self.pending_surface = Some((f.page, f.query, f.url));
                }
            }
            "mode_error" => {
                if self.pending_mode == Some(self.page) { self.page = Page::for_mode(&self.mode); }
                self.pending_mode = None;
                self.note = f.text;
                self.note_is_error = true;
            }
            "view" => {
                if !f.mode.is_empty() {
                    self.mode = f.mode;
                    if self.pending_mode == Some(Page::for_mode(&self.mode)) {
                        self.pending_mode = None;
                    }
                }
                if !current {
                    let old = std::mem::replace(&mut self.key, f.key);
                    if !old.is_empty() {
                        let d = std::mem::take(&mut self.draft);
                        if !d.text.is_empty() || !d.files.is_empty() {
                            self.drafts.insert(old, d);
                        }
                        self.draft = self.drafts.remove(&self.key).unwrap_or_default();
                    }
                    self.chat_ext.selection = Default::default();
                    self.chat_ext.msg_rects.clear();
                    self.anchor = None;
                    self.chat_ext.request_offset = 0;
                    self.chat_ext.request_active = None;
                    self.chat_ext.request_selected = None;
                    self.choosing = false;
                    self.models.clear();
                    self.selected_model_id.clear();
                    self.session_variants.clear();
                    self.default_effort.clear();
                    if f.effort.is_empty() {
                        self.effort.clear();
                    }
                    self.model_offset = 0;
                    self.note.clear();
                    self.sending = false;
                } else {
                    if self.chat_ext.selection.active() && (f.messages.len() < self.msgs.len()
                        || f.messages.iter().zip(&self.msgs).any(|(new, old)| {
                            (!new.id.is_empty() && !old.id.is_empty() && new.id != old.id)
                                || !new.text.starts_with(&old.text) || !new.reasoning.starts_with(&old.reasoning)
                        })) {
                        self.chat_ext.selection = Default::default();
                    }
                    for (new, old) in f.messages.iter_mut().zip(&mut self.msgs) {
                        if (new.id == old.id || old.id.is_empty() || new.id.is_empty() || old.role == "stream")
                            && (new.role == old.role
                            || (old.role == "stream" && new.role == "assistant"))
                            && new.reasoning.starts_with(&old.reasoning)
                        {
                            if new.text == old.text
                                && new.reasoning == old.reasoning
                                && new.role == old.role
                                && new.tool_name == old.tool_name
                                && new.tool_status == old.tool_status
                                && new.has_detail == old.has_detail
                                && new.images == old.images
                                && new.attachments == old.attachments
                                && new.files.is_empty() == old.files.is_empty()
                                && new.sub_agent.is_some() == old.sub_agent.is_some()
                                && new.excluded == old.excluded
                                && (new.time.is_empty() || !old.time.is_empty())
                            {
                                new.measured = old.measured
                            }
                            if new.time.is_empty() && !old.time.is_empty() {
                                new.time = old.time.clone();
                            }
                            new.pane = std::mem::take(&mut old.pane);
                        }
                    }
                    if self.anchor.is_some_and(|(i, _)| i >= f.messages.len()) {
                        self.anchor = None;
                    }
                }
                self.title = f.title;
                if !current || !f.model.is_empty() {
                    self.model = f.model;
                }
                self.workspace = f.workspace;
                self.approval_default = if f.approval_default.is_empty() { "ask".into() } else { f.approval_default };
                self.approval_override = f.approval_override;
                if !f.effort.is_empty() {
                    self.effort = f.effort;
                    if !self.slider_dragging && !self.session_variants.is_empty() {
                        self.anim.effort_pos = self.effort_ratio();
                    }
                }
                self.tarot = f.tarot;
                self.context_used = f.context_used;
                self.context_max = f.context_max;
                self.chat_ext.stats = f.stats.unwrap_or_default();
                self.chat_ext.minimal = f.extra.get("minimal").and_then(|v| v.as_bool()).unwrap_or(false);
                self.temp = f.temp;
                self.busy = f.busy;
                self.info = f.info;
                let stamp = local_hhmm();
                self.chat_ext.request_indices.clear();
                for (index, m) in f.messages.iter_mut().enumerate() {
                    if m.role == "user" { self.chat_ext.request_indices.push(index); }
                    if (m.role == "user" || m.role == "assistant") && m.time.is_empty() {
                        m.time = stamp.clone();
                    }
                    if !m.pane.manual {
                        let next_open = m.role == "stream" && m.text.is_empty();
                        if m.pane.open != next_open {
                            m.pane.open = next_open;
                            m.measured = None;
                        }
                    }
                }
                if current && f.messages.len() < self.msgs.len() {
                    self.anchor = None;
                    self.chat_ext.request_active = None;
                    self.chat_ext.request_selected = None;
                    self.chat_ext.msg_rects.clear();
                }
                self.msgs = f.messages;
                self.prompt = f.prompt;
            }
            "models" if current => {
                self.chat_ext.mic_ready = f.extra.get("micReady").and_then(|v| v.as_bool()).unwrap_or(false);
                if let Ok(list) = serde_json::from_value::<Vec<Item>>(f.items.clone()) {
                    self.models = list;
                }
                if !f.model.is_empty() {
                    self.model = f.model
                }
                if !f.ai_name.is_empty() {
                    self.ai_name = f.ai_name;
                }
                if !f.runtime.is_empty() {
                    self.runtime_label = f.runtime;
                }
                if let Some(cw) = f.content_width {
                    self.content_width = cw.clamp(720, 1920);
                }
                if !f.density.is_empty() {
                    self.density = f.density;
                }
                if let Some(fo) = f.focus_outlines {
                    self.focus_outlines = fo;
                }
                if !f.theme_mode.is_empty() {
                    self.theme_mode = f.theme_mode;
                    self.dark = self.theme_mode == "dark" || (self.theme_mode == "system" && crate::paint::system_dark());
                }
                if let Some(bg) = parse_hex_color(&f.bg_color) {
                    self.bg_color = bg;
                }
                if let Some(ac) = parse_hex_color(&f.accent_color) {
                    self.accent = ac;
                }
                if self.code_root.is_empty() && !f.code_workspace.is_empty() {
                    self.code_root = f.code_workspace;
                }
                if let Some(a) = f.animations {
                    self.animations = a;
                }
                if let Some(ma) = f.modal_animations {
                    self.modal_animations = ma;
                }
                if let Some(en) = f.extra.get("trayEnabled").and_then(|v| v.as_bool()) {
                    self.tray_enabled = en;
                }
                if let Some(ct) = f.extra.get("closeToTray").and_then(|v| v.as_str()) {
                    self.close_to_tray_pref = ct.into();
                }
                self.model_offset = 0;
            }
            "interrupted" if current => {
                self.busy = false;
                self.sending = false;
                self.prompt = None;
                let stats = &mut self.chat_ext.stats;
                stats.working_ms = stats.working_time();
                stats.run_ms = stats.run_time();
                stats.measured_at = None;
                stats.ticking = false;
                if let Some(entry) = self.sessions.iter_mut().find(|e| e.id == self.key) {
                    entry.busy = false;
                }
            }
            "accepted" if current => self.sending = false,
            "rejected" if current => {
                self.sending = false;
                if self.draft.text.is_empty() {
                    self.draft.text = f.text
                }
                if self.draft.files.is_empty() {
                    self.draft.files = serde_json::from_value(f.extra.get("files").cloned().unwrap_or_default()).unwrap_or_default();
                    if self.draft.files.is_empty() && !f.file.is_empty() { self.draft.files.push(f.file); }
                }
            }
            "delta" if current => {
                let last = if self.msgs.last().is_some_and(|m| m.role == "stream") {
                    self.msgs.last_mut().unwrap()
                } else {
                    self.msgs.push(Entry {
                        role: "stream".into(),
                        ..Default::default()
                    });
                    self.msgs.last_mut().unwrap()
                };
                last.text.push_str(&f.text);
                last.reasoning.push_str(&f.reasoning);
                last.measured = None;
                if !last.pane.manual {
                    last.pane.open = !last.reasoning.is_empty() && last.text.is_empty()
                }
            }
            "draft" if current => self.draft.text = f.text,
            "note" | "error" => {
                self.note = f.text;
                self.note_is_error = f.kind == "error";
                if f.kind == "error" { self.setting_loading = false; self.record.saving = false; if self.modal == Modal::SettingsAssistant { self.settings_assistant_busy = false; } }
            }
            "tool_detail_data" => {
                if self.modal == Modal::RecordEditor && self.record.kind == "tool_detail" && self.record.id == f.id {
                    self.record.content = if f.text.is_empty() { crate::i18n::tr("v3.ui.140f8144").into() } else { f.text };
                }
            }
            "ime_config" => {
                if let Ok(config) = serde_json::from_value(f.config) { self.keyboard.configure(config); }
            }
            "ime_status" => {
                self.keyboard.count = f.extra.get("count").and_then(|v| v.as_u64()).unwrap_or_default() as usize;
            }
            "ime_error" => self.keyboard.error = f.text,
            "avatar_data" => {
                if let Some(raw) = f.extra.remove("profiles")
                    && let Ok(profiles) = serde_json::from_value(raw) {
                    self.avatars.profiles = profiles;
                }
            }
            "avatar_library" => {
                if f.extra.get("replace").and_then(|v| v.as_bool()) == Some(true) {
                    self.avatars.frames.clear();
                } else {
                    self.avatars.frames.retain(|a| a.group != "preset");
                }
                if let Some(raw) = f.extra.remove("assets")
                    && let Ok(assets) = serde_json::from_value::<Vec<crate::ui_types::AvatarAsset>>(raw) {
                    self.avatars.frames.extend(assets);
                }
                self.avatars.presets = serde_json::from_value(f.extra.remove("presets").unwrap_or_default()).unwrap_or_default();
                self.avatars.local = f.extra.get("local").and_then(|v| v.as_bool()).unwrap_or(false);
                self.avatars.error.clear();
            }
            "avatar_preview" if self.modal == Modal::AvatarStudio
                && f.extra.get("token").and_then(|v| v.as_u64()) == Some(self.avatars.request) => {
                if let Some(raw) = f.extra.remove("preview")
                    && let Ok(preview) = serde_json::from_value::<crate::ui_types::AvatarAsset>(raw) {
                    self.avatars.name = preview.name.clone();
                    self.avatars.draft = Some(preview);
                }
            }
            "avatar_result" if f.extra.get("token").and_then(|v| v.as_u64()) == Some(self.avatars.request) => {
                self.avatars.busy = false;
                self.avatars.error = f.error;
                if self.avatars.error.is_empty() && f.extra.get("action").and_then(|v| v.as_str()) == Some("save") {
                    self.avatars.draft = None;
                    self.avatars.name.clear();
                }
            }
            "babe_data" => {
                self.chat_ext.babe_unavailable = f.extra.get("unavailable").and_then(|v| v.as_bool()).unwrap_or(false);
                self.chat_ext.babe_paused = f.paused;
                self.chat_ext.babe_hide_metrics = f.extra.get("hideMetrics").and_then(|v| v.as_bool()).unwrap_or(false);
                if !f.name.is_empty() {
                    self.babe_name = f.name;
                }
                self.babe_stage = f.stage;
                self.babe_mood = f.mood;
                self.babe_affection = f.affection;
                self.babe_trust = f.trust;
                self.babe_familiarity = f.familiarity;
                if let Some(rev) = f.extra.get("revision").and_then(|v| v.as_u64()) {
                    self.chat_ext.babe_revision = rev;
                }
                if let Some(days) = f.extra.get("daysTogether").and_then(|v| v.as_u64()) {
                    self.chat_ext.babe_days = days as u32;
                }
                if let Some(hint) = f.extra.get("nextStageHint").and_then(|v| v.as_str()) {
                    self.chat_ext.babe_next_hint = hint.into();
                }
                if let Some(ms) = f.extra.get("milestones")
                    && let Ok(list) = serde_json::from_value(ms.clone())
                {
                    self.chat_ext.babe_milestones = list;
                }
                if let Some(mems) = f.extra.get("memories")
                    && let Ok(list) = serde_json::from_value(mems.clone())
                {
                    self.chat_ext.babe_memories = list;
                }
            }
            "code_tree" if current => {
                if f.extra.get("resetRoot").and_then(|v| v.as_bool()) == Some(true) {
                    self.code_root = f.root.clone();
                    self.code_tree_scroll = 0;
                    self.code_file_path.clear();
                    self.code_file_content.clear();
                }
                if !f.root.is_empty() {
                    if self.code_root.is_empty() { self.code_root = f.root.clone(); }
                    self.code_dir = f.root;
                }
                self.code_entries = serde_json::from_value(f.entries).unwrap_or_default();
            }
            "code_file" => {
                self.code_file_path = f.path;
                self.code_file_readonly = !f.error.is_empty() || f.extra.get("truncated").and_then(|v| v.as_bool()).unwrap_or(false);
                self.code_file_content = if f.error.is_empty() { f.content } else { f.error };
            }
            "code_output" => {
                self.code_output = f.output;
            }
            "super_data" => {
                self.super_paused = f.paused;
                self.super_pending = f.pending;
                if !self.super_config_dirty && f.max_concurrency > 0 {
                    self.super_max_concurrency = f.max_concurrency;
                }
                if f.counts.is_object() {
                    let g = |k: &str| f.counts[k].as_u64().unwrap_or(0) as usize;
                    let total = f.tasks.len().max(g("all"));
                    self.super_counts = [
                        total,
                        g("needs_attention"),
                        g("running"),
                        g("queued"),
                        g("completed"),
                        g("stopped"),
                    ];
                }
                if !self.super_config_dirty && f.config.is_object() {
                    if let Some(v) = f.config["enabled"].as_bool() {
                        self.super_enabled = v;
                    }
                    if let Some(v) = f.config["independentCheck"].as_bool() {
                        self.super_independent = v;
                    }
                    if let Some(v) = f.config["proactiveObserve"].as_bool() {
                        self.super_observe = v;
                    }
                    if let Some(v) = f.config["maxTurns"].as_i64() {
                        self.super_max_turns = v as i32;
                    }
                    if let Some(v) = f.config["maxTokens"].as_i64() {
                        self.super_max_tokens = v as i32;
                    }
                    if let Some(arr) = f.config["allowedSources"].as_array() {
                        self.super_sources = arr
                            .iter()
                            .filter_map(|v| v.as_str().map(str::to_owned))
                            .collect();
                    }
                    self.super_router_model = f.config["coordinatorModel"].as_str().unwrap_or("").into();
                    self.super_worker_model = f.config["workerModel"].as_str().unwrap_or("").into();
                    self.super_rules = f.config["observePolicy"].as_str().unwrap_or("").into();
                }
                self.super_tasks = f.tasks;
                self.super_deliveries = f.deliveries;
                self.super_events = serde_json::from_value(f.extra.get("events").cloned().unwrap_or_default()).unwrap_or_default();
            }
            "super_detail" if self.super_selected == f.id => {
                self.super_detail_rows = serde_json::from_value(f.items).unwrap_or_default();
                self.super_detail_summary = f.text;
                self.super_detail_prompt = f.prompt;
                self.super_detail_revision = f.extra.get("revision").and_then(|v| v.as_u64()).unwrap_or(0);
            }
            "about_data" => {
                if !f.version.is_empty() {
                    self.app_version = f.version;
                }
                if f.builtins_count > 0 {
                    self.builtins_count = f.builtins_count;
                }
                if let Some(cv) = f.extra.get("codeossVersion").and_then(|v| v.as_str()) {
                    self.codeoss_version = cv.into();
                }
            }
            "quant_data" => {
                self.quant_projects = f.projects;
                self.quant_risk = f.risk_status;
                self.quant_wallet = f.wallet_status;
                self.quant_candles = serde_json::from_value(f.extra.get("candles").cloned().unwrap_or_default()).unwrap_or_default();
                self.quant_quote = f.extra.get("quote").and_then(|v| v.as_str()).unwrap_or("").into();
                self.quant_market_status = f.extra.get("marketStatus").and_then(|v| v.as_str()).unwrap_or("").into();
                self.quant_venues = serde_json::from_value(f.extra.get("venues").cloned().unwrap_or_default()).unwrap_or_default();
                if let Some(idx) = self.quant_projects.iter().position(|p| p.id == f.selected_id) {
                    self.quant_selected = idx;
                }
            }
            "tools_data" => {
                if let Some(categories) = f.extra.remove("toolCategories") {
                    self.tools_ext.categories = serde_json::from_value(categories).unwrap_or_default();
                }
                self.tool_auto_optimize = f.auto_optimize;
                if let Some(auth) = f.extra.get("auth").and_then(|v| v.as_array()) { for (i, granted) in auth.iter().take(2).enumerate() { self.tool_auth[i] = granted.as_bool().unwrap_or(false); } }
                if let Some(perms) = f.extra.get("permissions").filter(|v| !v.is_null()) {
                    self.tool_permissions = crate::i18n::tf("v3.fmt.230e25b1", &[("p0", if perms["ready"].as_bool() == Some(true) { crate::i18n::tr("v3.perms.ready") } else { crate::i18n::tr("v3.perms.check") }), ("p1", perms["accessibility"].as_str().unwrap_or(crate::i18n::tr("v3.perms.unknown"))), ("p2", perms["screen"].as_str().unwrap_or(crate::i18n::tr("v3.perms.unknown")))]);
                }
                if let Some(toks) = f.extra.get("schemaTokens").and_then(|v| v.as_u64()) {
                    self.tools_ext.schema_tokens = toks as usize;
                }
                if let Some(mc) = f.extra.get("mcpCount").and_then(|v| v.as_u64()) {
                    self.tools_ext.mcp_count = mc as usize;
                }
                if let Some(opt) = f.extra.get("optimizationSummary").and_then(|v| v.as_str()) {
                    self.tools_ext.optimization_summary = opt.into();
                }
                if let Ok(list) = serde_json::from_value::<Vec<ToolItem>>(f.items.clone()) {
                    self.tools = list;
                }
            }
            "skills_data" => {
                self.skills_loading = false;
                if let Ok(list) = serde_json::from_value::<Vec<SkillItem>>(f.items.clone()) {
                    self.skills = list;
                }
            }
            "knowledge_data" => {
                if let Ok(list) = serde_json::from_value::<Vec<KnowledgeItem>>(f.items.clone()) {
                    self.knowledge = list;
                }
            }
            "memory_data" => {
                self.memory_manual = f.manual;
                self.memory_auto = f.auto;
                self.memory_revision = f.extra.get("revision").and_then(|v| v.as_u64()).unwrap_or(0);
                self.memory_ext.busy = f.extra.get("busy").and_then(|v| v.as_bool()).unwrap_or(false);
                self.memory_ext.error = f.extra.get("autoError").and_then(|v| v.as_str()).unwrap_or("").into();
            }
            "automation_data" => {
                if let Ok(list) = serde_json::from_value::<Vec<AutomationItem>>(f.items.clone()) {
                    self.automations = list;
                }
                if let Some(srv) = f.extra.get("server")
                    && let Ok(parsed) = serde_json::from_value(srv.clone())
                {
                    self.automation_server = parsed;
                }
            }
            "history_data" => {
                self.history_ext.topic_counts = f.extra.remove("topicCounts")
                    .and_then(|data| serde_json::from_value(data).ok()).unwrap_or_default();
                if let Ok(list) = serde_json::from_value::<Vec<HistoryRow>>(f.items.clone()) {
                    self.history_rows = list;
                }
                if let Some(tot) = f.extra.get("total").and_then(|v| v.as_u64()) {
                    self.history_ext.total = tot as usize;
                }
                if let Some(hm) = f.extra.get("hasMore").and_then(|v| v.as_bool()) {
                    self.history_ext.has_more = hm;
                }
                if let Some(sn) = f.extra.get("snippets")
                    && let Ok(map) = serde_json::from_value(sn.clone())
                {
                    self.history_ext.snippets = map;
                }
            }
            "todo_data" => {
                if let Ok(list) = serde_json::from_value::<Vec<TodoItem>>(f.items.clone()) {
                    self.todos = list;
                }
            }
            "terminal_data" => {
                if let Ok(list) = serde_json::from_value::<Vec<TerminalItem>>(f.items.clone()) {
                    let keep: std::collections::HashSet<String> =
                        list.iter().map(|t| t.id.clone()).collect();
                    self.term_screens.retain(|k, _| keep.contains(k));
                    for t in &list {
                        self.term_screens
                            .entry(t.id.clone())
                            .or_insert_with(|| crate::term::TermScreen::new(self.term_cols, self.term_rows));
                    }
                    if self.terminal_selected.is_empty() || !keep.contains(&self.terminal_selected) {
                        self.terminal_selected = list.first().map(|t| t.id.clone()).unwrap_or_default();
                    }
                    self.terminals = list;
                }
                if !f.output.is_empty() {
                    self.terminal_output = f.output;
                }
            }
            "terminal_created" => {
                if !f.id.is_empty() {
                    self.term_screens
                        .entry(f.id.clone())
                        .or_insert_with(|| crate::term::TermScreen::new(self.term_cols, self.term_rows));
                    self.terminal_selected = f.id;
                }
            }
            "terminal_history" => {
                let scr = self
                    .term_screens
                    .entry(f.id.clone())
                    .or_insert_with(|| crate::term::TermScreen::new(self.term_cols, self.term_rows));
                if scr.end_offset == 0 && !f.history.is_empty() {
                    scr.feed(&f.history);
                    scr.end_offset = f.end_offset;
                }
            }
            "terminal_chunk" => {
                let scr = self
                    .term_screens
                    .entry(f.id.clone())
                    .or_insert_with(|| crate::term::TermScreen::new(self.term_cols, self.term_rows));
                if f.end_offset > 0 {
                    if f.end_offset > scr.end_offset {
                        let skip = scr.end_offset.saturating_sub(f.end_offset.saturating_sub(f.data.chars().count()));
                        let slice: String = f.data.chars().skip(skip).collect();
                        scr.feed(&slice);
                        scr.end_offset = f.end_offset;
                    }
                } else {
                    scr.feed(&f.data);
                }
            }
            "terminal_exit" => {
                if let Some(scr) = self.term_screens.get_mut(&f.id) {
                    scr.exited = true;
                    scr.exit_code = Some(f.exit_code);
                }
            }
            "downloads_data" => {
                self.aria2_ready = f.aria2_ready;
                self.aria2_port = f.aria2_port;
                self.dl_global_speed = f.global_speed;
                if let Ok(list) = serde_json::from_value::<Vec<DownloadItem>>(f.items.clone()) {
                    self.downloads = list;
                }
            }
            "session_models" if current => {
                self.busy = f.busy;
                self.selected_model_id = f.selected;
                self.model = f.model;
                if !f.effort.is_empty() {
                    self.effort = f.effort;
                }
                if !f.default_effort.is_empty() {
                    self.default_effort = f.default_effort;
                }
                self.session_variants = f.variants;
                if let Ok(list) = serde_json::from_value::<Vec<ModelEntry>>(f.entries) {
                    self.session_model_entries = list;
                }
                if !self.slider_dragging {
                    self.anim.effort_pos = self.effort_ratio();
                }
            }
            "msg_manager_data" if current => {
                self.mm_loading = false;
                if let Ok(list) = serde_json::from_value::<Vec<ManagedMsg>>(f.items.clone()) {
                    let valid: std::collections::HashSet<&str> =
                        list.iter().map(|m| m.id.as_str()).collect();
                    self.mm_selected.retain(|id| valid.contains(id.as_str()));
                    self.mm_items = list;
                }
            }
            "msg_manager_preview" if current => {
                self.mm_summary = f.text;
                self.mm_warning = f.extra.get("warning").and_then(|v| v.as_str()).unwrap_or_default().to_string();
                if self.modal == Modal::QuickDelete {
                    self.quick_delete.ids = serde_json::from_value(f.extra.remove("ids").unwrap_or_default()).unwrap_or_default();
                    self.mm_ready = !self.quick_delete.ids.is_empty();
                } else {
                    self.mm_ready = !self.mm_selected.is_empty();
                }
            }
            "msg_manager_error" if current => {
                self.mm_saving = false;
                self.mm_ready = false;
                self.mm_loading = false;
                self.mm_warning = f.text;
                self.mm_summary.clear();
            }
            "terminal_shell" => {
                if self.terminal_vm.unwrap_or(false) == (f.location == "vm") {
                    self.shell_status = if f.error.is_empty() { f.text } else { f.error };
                }
            }
            "settings_data" => {
                self.terminal_vm.get_or_insert(f.location == "vm");
                self.setting_loading = false;
                if let Some(enabled) = f.extra.get("trayEnabled").and_then(|v| v.as_bool()) { self.tray_enabled = enabled; }
                if let Some(pref) = f.extra.get("closeToTray").and_then(|v| v.as_str()) { self.close_to_tray_pref = pref.into(); }
                self.setting_categories = f.categories;
                self.setting_fields = f.fields;
                if let Some(field) = self.setting_fields.iter().find(|f| f.path == "animations") { self.animations = field.value == "true"; }
                if let Some(field) = self.setting_fields.iter().find(|f| f.path == "modalAnimations") { self.modal_animations = field.value == "true"; }
                if let Some(field) = self.setting_fields.iter().find(|f| f.path == "closeToTray")
                    && !field.value.is_empty()
                {
                    self.close_to_tray_pref = field.value.clone();
                }
                if let Some(c) = parse_hex_color(&f.accent) {
                    self.accent = c;
                }
                if let Some(bg) = parse_hex_color(&f.bg_color) {
                    self.bg_color = bg;
                }
                if !f.theme_mode.is_empty() {
                    self.theme_mode = f.theme_mode;
                }
                if let Some(cw) = f.content_width {
                    self.content_width = cw.clamp(720, 1920);
                }
                if !f.density.is_empty() {
                    self.density = f.density;
                }
                if let Some(fo) = f.focus_outlines {
                    self.focus_outlines = fo;
                }
                if let Some(d) = f.dark {
                    self.dark = if self.theme_mode == "system" { crate::paint::system_dark() } else { d };
                }
                self.remote_url = f.remote_url;
                if !self.setting_categories.is_empty()
                    && !self
                        .setting_categories
                        .iter()
                        .any(|c| c.id == self.setting_cat)
                {
                    self.setting_cat = self.setting_categories[0].id.clone();
                }
            }
            "settings_section_data" => {
                if let Some(category) = f.extra.get("category").and_then(|v| v.as_str()) {
                    self.setting_sections.insert(category.into(), SettingsSection {
                        rows: serde_json::from_value(f.items).unwrap_or_default(),
                        loading: false,
                        error: f.error,
                    });
                }
            }
            "settings_assistant_data" if self.modal == Modal::SettingsAssistant => {
                self.settings_assistant_busy = f.busy;
                self.settings_assistant_rows = serde_json::from_value(f.items).unwrap_or_default();
            }
            "settings_assistant_target" if self.modal == Modal::SettingsAssistant => {
                self.settings_assistant_target = f.extra.get("category").and_then(|v| v.as_str()).unwrap_or("").into();
            }
            "rich_section" => {
                let raw = f.extra.get("section").cloned().unwrap_or_else(|| {
                    serde_json::Value::Object(f.extra.clone().into_iter().collect())
                });
                if let Ok(sec) = serde_json::from_value::<crate::ui_types::RichSection>(raw) {
                    let cat = sec.category.clone();
                    if cat.starts_with("quant:") {
                        self.quant_ext.sub_section = sec;
                    } else if !cat.is_empty() {
                        self.rich_sections.insert(cat, sec);
                    }
                }
            }
            "form_open" => {
                let raw = f.extra.get("form").cloned().unwrap_or_else(|| {
                    serde_json::Value::Object(f.extra.clone().into_iter().collect())
                });
                if let Ok(form) = serde_json::from_value::<crate::ui_types::FormDialog>(raw) {
                    *self.form = form;
                    self.form.open = true;
                }
            }
            "form_result" => {
                self.form.busy = false;
                if let Some(err) = f.extra.get("error").and_then(|v| v.as_str()).filter(|s| !s.is_empty()) {
                    self.form.error = err.into();
                } else {
                    self.form.error.clear();
                    if let Some(st) = f.extra.get("status").and_then(|v| v.as_str()) {
                        self.form.status = st.into();
                    }
                    if f.extra.get("close").and_then(|v| v.as_bool()) == Some(true) {
                        self.form.open = false;
                    }
                }
            }
            "session_stats" if self.chat_ext.preview_target == f.key => {
                if let Some(stats) = f.stats && stats.id == f.key {
                    if current {
                        self.context_used = stats.used + stats.reserve;
                        self.context_max = stats.max;
                        self.chat_ext.stats = stats;
                    } else {
                        self.chat_ext.preview_stats = stats;
                    }
                }
            }
            "chat_meta" => {
                if let Some(bs) = f.extra.get("budgetSummary").and_then(|v| v.as_str()) {
                    self.chat_ext.budget_summary = bs.into();
                }
                if let Some(nt) = f.extra.get("noTarotBuild").and_then(|v| v.as_bool()) {
                    self.chat_ext.no_tarot_build = nt;
                }
                if let Some(tv) = f.extra.get("tarotVisible").and_then(|v| v.as_bool()) {
                    self.chat_ext.tarot_visible = tv;
                }
                if let Some(ao) = f.extra.get("autoOptimizeTools").and_then(|v| v.as_bool()) {
                    self.chat_ext.auto_optimize_tools = ao;
                }
                if let Some(comp) = f.extra.get("compactionStatus").and_then(|v| v.as_str()) {
                    self.chat_ext.compaction_status = comp.into();
                }
                if let Some(cards) = f.extra.get("tarotCards")
                    && let Ok(list) = serde_json::from_value(cards.clone())
                {
                    self.chat_ext.tarot_cards = list;
                }
            }
            "mentions_data" => {
                if let Ok(list) = serde_json::from_value::<Vec<crate::ui_types::MentionItem>>(f.items.clone()) {
                    self.chat_ext.popover_items = list;
                    self.chat_ext.popover_idx = 0;
                }
            }
            "cas_state" => {
                use crate::ui_types::{CasScene, DockPanel};
                let cas = &mut self.dock.cas;
                let raw = f.extra.remove("scene");
                let action = f.extra.get("action").and_then(|v| v.as_str()).unwrap_or_default();
                cas.error = f.error;
                cas.saved = f.path;
                if let Some(raw) = raw {
                    match serde_json::from_value::<CasScene>(raw) {
                        Ok(scene) => {
                            if matches!(action, "eval" | "plot" | "load" | "clear") {
                                cas.scroll = 0;
                                cas.confirm_clear = false;
                            }
                            if cas.drag.is_none() {
                                cas.bounds = scene.bounds;
                                cas.space = scene.space;
                            }
                            cas.expanded.retain(|id| scene.history.iter().any(|e| e.id == *id));
                            cas.scene = std::rc::Rc::new(scene);
                            cas.stamp = cas.stamp.wrapping_add(1);
                        }
                        Err(err) => { cas.error = err.to_string(); }
                    }
                }
                if f.extra.get("openPanel").and_then(|v| v.as_bool()) == Some(true) {
                    self.dock.active = DockPanel::Cas;
                    self.dock.minimized.retain(|p| *p != DockPanel::Cas);
                    self.anim.closing_dock = None;
                }
                if let Some(tab) = f.extra.get("tab").and_then(|v| v.as_str()) {
                    cas.tab = match tab { "3d" => 2, "2d" => 1, _ => 0 };
                    cas.scroll = 0;
                }
            }
            "canvas_state" => {
                if let Some(svg) = f.extra.get("svg").and_then(|v| v.as_str()) {
                    self.dock.canvas_svg = svg.into();
                }
                if let Some(cnt) = f.extra.get("count").and_then(|v| v.as_u64()) {
                    self.dock.canvas_count = cnt as usize;
                }
                if f.extra.get("open").and_then(|v| v.as_bool()) == Some(true) {
                    self.dock.active = crate::ui_types::DockPanel::Canvas;
                }
            }
            "spreadsheet_state" => {
                if let Some(sh) = f.extra.get("sheet").and_then(|v| v.as_str()) {
                    self.dock.ss_sheet = sh.into();
                }
                if let Some(cells) = f.extra.get("cells")
                    && let Ok(grid) = serde_json::from_value(cells.clone())
                {
                    self.dock.ss_cells = grid;
                }
                if f.extra.get("open").and_then(|v| v.as_bool()) == Some(true) {
                    self.dock.active = crate::ui_types::DockPanel::Spreadsheet;
                }
            }
            "updates_state" => {
                let phase = f.extra.get("phase").and_then(|v| v.as_str()).unwrap_or("");
                self.chat_ext.update_ready = phase == "ready";
                if let Some(v) = f.extra.get("version").and_then(|v| v.as_str()) {
                    self.chat_ext.update_version = v.into();
                }
            }
            "code_changes" => {
                if let Ok(list) = serde_json::from_value::<Vec<crate::ui_types::CodeChangeItem>>(f.items.clone()) {
                    self.code_ext.changes = list;
                }
            }
            "code_search_results" => {
                if let Ok(list) = serde_json::from_value::<Vec<crate::ui_types::CodeSearchHit>>(f.items.clone()) {
                    self.code_ext.search_hits = list;
                }
            }
            "code_quick_results" => {
                if let Ok(list) = serde_json::from_value::<Vec<String>>(f.items.clone()) {
                    self.code_ext.quick_results = list;
                }
            }
            "codeoss_status" => {
                self.code_ext.codeoss_installed = f.extra.get("installed").and_then(|v| v.as_bool()).unwrap_or(false);
                self.code_ext.codeoss_downloading = f.extra.get("downloading").and_then(|v| v.as_bool()).unwrap_or(false);
                self.code_ext.codeoss_status = f.extra.get("status").and_then(|v| v.as_str()).unwrap_or("").into();
            }
            "quant_detail" => {
                if let Some(eq) = f.extra.get("equity").and_then(|v| v.as_str()) { self.quant_ext.equity = eq.into(); }
                if let Some(pr) = f.extra.get("paperRunning").and_then(|v| v.as_bool()) { self.quant_ext.paper_running = pr; }
                if let Some(hl) = f.extra.get("health").and_then(|v| v.as_str()) { self.quant_ext.health = hl.into(); }
                if let Some(ua) = f.extra.get("updatedAt").and_then(|v| v.as_str()) { self.quant_ext.updated_at = ua.into(); }
                if let Some(prod) = f.extra.get("product").and_then(|v| v.as_str()) { self.quant_ext.product = prod.into(); }
                if let Some(ven) = f.extra.get("venue").and_then(|v| v.as_str()) { self.quant_ext.venue = ven.into(); }
                if let Some(iv) = f.extra.get("interval").and_then(|v| v.as_u64()) { self.quant_ext.interval = iv as u32; }
                if let Some(vs) = f.extra.get("volumes") && let Ok(v) = serde_json::from_value(vs.clone()) { self.quant_ext.volumes = v; }
                if let Some(rs) = f.extra.get("runs") && let Ok(v) = serde_json::from_value(rs.clone()) { self.quant_ext.runs = v; }
                if let Some(os) = f.extra.get("orders") && let Ok(v) = serde_json::from_value(os.clone()) { self.quant_ext.orders = v; }
                if let Some(rs) = f.extra.get("research") && let Ok(v) = serde_json::from_value(rs.clone()) { self.quant_ext.research = v; }
                if let Some(au) = f.extra.get("audit") && let Ok(v) = serde_json::from_value(au.clone()) { self.quant_ext.audit = au.as_array().map(|_| v).unwrap_or_default(); }
                if let Some(bs) = f.extra.get("bids") && let Ok(v) = serde_json::from_value(bs.clone()) { self.quant_ext.bids = v; }
                if let Some(ak) = f.extra.get("asks") && let Ok(v) = serde_json::from_value(ak.clone()) { self.quant_ext.asks = v; }
                if let Some(cm) = f.extra.get("chatMessages") && let Ok(v) = serde_json::from_value(cm.clone()) { self.quant_ext.chat_messages = v; }
                if let Some(cb) = f.extra.get("chatBusy").and_then(|v| v.as_bool()) { self.quant_ext.chat_busy = cb; }
                if let Some(rk) = f.extra.get("risk") {
                    if let Some(v) = rk["maxOrder"].as_str() { self.quant_ext.max_order = v.into(); }
                    if let Some(v) = rk["maxExposure"].as_str() { self.quant_ext.max_exposure = v.into(); }
                    if let Some(v) = rk["maxPosition"].as_str() { self.quant_ext.max_position = v.into(); }
                    if let Some(v) = rk["feeBps"].as_str() { self.quant_ext.risk_fee_bps = v.into(); }
                    if let Some(v) = rk["slippageBps"].as_str() { self.quant_ext.risk_slippage_bps = v.into(); }
                }
            }
            "onboarding_status" => {
                if !self.preview && f.extra.get("completed").and_then(|v| v.as_bool()) == Some(false) {
                    self.onboarding.step = 0;
                    if let Some(p) = f.extra.get("provider").and_then(|v| v.as_str()) { self.onboarding.provider = p.into(); }
                }
            }
            "pending_recovery" => {
                if let Ok(list) = serde_json::from_value::<Vec<crate::ui_types::PendingSessionItem>>(f.items.clone()) {
                    self.pending_recovery = list;
                }
            }
            "tray_prefs" => {
                self.tray_prefs_known = true;
                if let Some(en) = f.extra.get("trayEnabled").and_then(|v| v.as_bool()) { self.tray_enabled = en; }
                if let Some(ct) = f.extra.get("closeToTray").and_then(|v| v.as_str()) { self.close_to_tray_pref = ct.into(); }
                if let Some(ot) = f.extra.get("ownerTray").and_then(|v| v.as_bool()) { self.owner_tray = ot; }
            }
            "stt_final" => {
                if !f.text.is_empty() {
                    if !self.draft.text.is_empty() { self.draft.text.push(' '); }
                    self.draft.text.push_str(&f.text);
                }
                self.chat_ext.stt_recording = false;
            }
            _ => (),
        }
    }
}

fn local_hhmm() -> String {
    unsafe extern "system" {
        fn GetLocalTime(lp_system_time: *mut [u16; 8]);
    }
    let mut st = [0u16; 8];
    unsafe {
        GetLocalTime(&mut st);
    }
    format!("{:02}:{:02}", st[4], st[5])
}
