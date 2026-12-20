// SPDX-License-Identifier: GPL-3.0-or-later
//! Shared strongly-typed view models for native V3 forms, rich sections,
//! interactive dialogs, dockable panels, Code/Quant extensions, and overlays.
use crate::paint::{Ink, R};
use serde::Deserialize;

#[derive(Clone, Copy, PartialEq, Eq, Debug, Default)]
pub enum DockPanel {
    #[default]
    None,
    Cas,
    Canvas,
    Spreadsheet,
}

#[derive(Deserialize, Clone, Default, Debug)]
#[serde(default)]
pub struct FormOption {
    pub value: String,
    pub label: String,
}

#[derive(Deserialize, Clone, Default, Debug)]
#[serde(default)]
pub struct FormField {
    pub name: String,
    pub label: String,
    pub kind: String, // text|password|number|textarea|json|select|bool|readonly|file|dir|info|qr
    pub value: String,
    pub placeholder: String,
    pub help: String,
    pub required: bool,
    pub secret: bool,
    pub options: Vec<FormOption>,
    pub qr_rows: Vec<String>,
}

#[derive(Deserialize, Clone, Default, Debug)]
#[serde(default)]
pub struct FormDialog {
    pub open: bool,
    pub id: String,
    pub category: String,
    pub action: String,
    pub title: String,
    pub subtitle: String,
    pub submit_label: String,
    pub secondary_label: String,
    pub secondary_action: String,
    pub danger: bool,
    pub busy: bool,
    pub error: String,
    pub status: String,
    pub scroll: i32,
    pub fields: Vec<FormField>,
    pub target: String,
}

#[derive(Deserialize, Clone, Default, Debug)]
#[serde(default)]
pub struct RichTab {
    pub id: String,
    pub label: String,
}

#[derive(Deserialize, Clone, Default, Debug)]
#[serde(default)]
pub struct RichKpi {
    pub label: String,
    pub value: String,
    pub sub: String,
    pub tone: String, // ""|"accent"|"green"|"warn"|"danger"
    pub progress: Option<f32>,
}

#[derive(Deserialize, Clone, Default, Debug)]
#[serde(default)]
pub struct RichButton {
    pub label: String,
    pub action: String,
    pub target: String,
    pub icon: String,
    pub primary: bool,
    pub danger: bool,
    pub confirm: String,
    pub disabled: bool,
    pub active: bool,
}

#[derive(Deserialize, Clone, Default, Debug)]
#[serde(default)]
pub struct RichRow {
    pub id: String,
    pub label: String,
    pub detail: String,
    pub badge: String,
    pub tone: String,
    pub progress: Option<f32>,
    pub toggle: Option<bool>,
    pub toggle_action: String,
    pub actions: Vec<RichButton>,
    pub selected: bool,
    pub image_key: String,
}

#[derive(Deserialize, Clone, Default, Debug)]
#[serde(default)]
pub struct RichSegment {
    pub label: String,
    pub value: f32,
    pub color: String,
}

#[derive(Deserialize, Clone, Default, Debug)]
#[serde(default)]
pub struct RichRing {
    pub title: String,
    pub sub: String,
    pub pct: f32,
    pub tone: String,
}

#[derive(Deserialize, Clone, Default, Debug)]
#[serde(default)]
pub struct RichChart {
    pub kind: String, // ""|"bars"|"rings"|"stacked"|"activity"|"observatory"|"qr"|"avatar_grid"
    pub title: String,
    pub unit: String,
    pub labels: Vec<String>,
    pub values: Vec<f64>,
    pub rings: Vec<RichRing>,
    pub segments: Vec<RichSegment>,
    pub qr_rows: Vec<String>,
    pub secret: String,
    pub bits_ratio: f32,
    pub shannon: f32,
    pub source: String,
    pub seed: u64,
    pub cells: Vec<RichSegment>,
    pub avatars: Vec<AvatarChoice>,
}

#[derive(Deserialize, Clone, Default, Debug)]
#[serde(default)]
pub struct AvatarChoice {
    pub id: String,
    pub label: String,
    pub group: String,
    pub active: bool,
    pub png_b64: String,
    pub svg: String,
}

#[derive(Deserialize, Clone, Default, Debug)]
#[serde(default)]
pub struct LogViewerState {
    pub files: Vec<String>,
    pub selected_file: String,
    pub level: String,
    pub search: String,
    pub lines: Vec<LogLine>,
    pub scroll: i32,
}

#[derive(Deserialize, Clone, Default, Debug)]
#[serde(default)]
pub struct LogLine {
    pub level: String,
    pub text: String,
}

#[derive(Deserialize, Clone, Default, Debug)]
#[serde(default)]
pub struct RichSection {
    pub category: String,
    pub title: String,
    pub active_tab: String,
    pub tabs: Vec<RichTab>,
    pub status: String,
    pub error: String,
    pub loading: bool,
    pub searchable: bool,
    pub query: String,
    pub kpis: Vec<RichKpi>,
    pub toolbar: Vec<RichButton>,
    pub chart: Option<RichChart>,
    pub rows: Vec<RichRow>,
    pub markdown: String,
    pub viewer: Option<LogViewerState>,
    pub has_more: bool,
    pub next_cursor: String,
    pub multi_select: bool,
    pub selected_ids: Vec<String>,
    pub format: String,
}

#[derive(Deserialize, Clone, Default, Debug)]
#[serde(default)]
pub struct QuestionOption {
    pub id: String,
    pub label: String,
}

#[derive(Deserialize, Clone, Default, Debug)]
#[serde(default)]
pub struct QuestionItem {
    pub id: String,
    pub prompt: String,
    pub multi: bool,
    pub options: Vec<QuestionOption>,
    pub selected: Vec<String>,
    pub custom: String,
}

#[derive(Clone, Default, Debug)]
pub struct InteractionState {
    pub source: String, // "session"|"superagent"|"quant"|"ds"|"game"
    pub task_id: String,
    pub id: String,
    pub revision: u64,
    pub kind: String, // "approval"|"tool-auth"|"ds-approval"|"questions"|"game-invite"
    pub title: String,
    pub detail: String,
    pub category: String,
    pub permissions_text: String,
    pub questions: Vec<QuestionItem>,
    pub game_name: String,
    pub game_ai_count: u8,
    pub scroll: i32,
}

#[derive(Clone, Default, Debug)]
pub struct QuickDeleteState {
    pub ids: Vec<String>,
    pub from_here: bool,
    pub all: bool,
    pub excerpt: String,
    pub summary: String,
    pub scope: &'static str, // "both"|"context"
    pub busy: bool,
}

#[derive(Clone, Debug)]
pub struct ContextMenuItem {
    pub label: String,
    pub action: crate::state::Action,
    pub danger: bool,
    pub separator_before: bool,
}

#[derive(Clone, Default, Debug)]
pub struct ContextMenuState {
    pub x: i32,
    pub y: i32,
    pub items: Vec<ContextMenuItem>,
}

#[derive(Deserialize, Clone, Default, Debug)]
#[serde(default)]
pub struct CasObject {
    pub id: String,
    pub kind: String,
    pub expr: String,
    pub color: String,
    pub points: Vec<(f64, f64)>,
}

#[derive(Deserialize, Clone, Default, Debug)]
#[serde(default)]
pub struct CasSlider {
    pub name: String,
    pub min: f64,
    pub max: f64,
    pub value: f64,
}

#[derive(Default)]
pub struct DockState {
    pub active: DockPanel,
    pub minimized: Vec<DockPanel>,
    pub cas_tab: u8, // 0=notebook, 1=2d, 2=3d
    pub cas_expr: String,
    pub cas_plot_expr: String,
    pub cas_output: String,
    pub cas_steps: String,
    pub cas_steps_open: bool,
    pub cas_objects: Vec<CasObject>,
    pub cas_sliders: Vec<CasSlider>,
    pub cas_x_bounds: (f64, f64),
    pub cas_y_bounds: (f64, f64),
    pub canvas_svg: String,
    pub canvas_count: usize,
    pub ss_sheet: String,
    pub ss_selected: (usize, usize),
    pub ss_formula: String,
    pub ss_cells: Vec<Vec<String>>,
    pub ss_scroll: (usize, usize),
}

#[derive(Deserialize, Clone, Default, Debug)]
#[serde(default)]
pub struct MentionItem {
    pub kind: String, // file|skill|knowledge|tool|context|topic
    pub id: String,
    pub label: String,
    pub detail: String,
}

#[derive(Deserialize, Clone, Default, Debug)]
#[serde(default)]
pub struct BabeMemory {
    pub id: String,
    pub kind: String,
    pub content: String,
    pub created_at: String,
}

#[derive(Deserialize, Clone, Default, Debug)]
#[serde(default)]
pub struct BabeMilestone {
    pub stage: String,
    pub date: String,
}

#[derive(Deserialize, Clone, Default, Debug)]
#[serde(default)]
pub struct TarotCardView {
    pub name: String,
    pub orientation: String,
    pub keywords: String,
    pub meaning: String,
    pub flipped: bool,
}

#[derive(Default, Deserialize)]
#[serde(default)]
pub struct SessionStats {
    pub id: String,
    pub status: String,
    pub elapsed: String,
    pub workspace: String,
    pub cost: String,
    pub working_ms: u64,
    pub session_cost: f64,
    pub used: usize,
    pub reserve: usize,
    pub max: usize,
    pub exact: bool,
    pub system: usize,
    pub tools: usize,
    pub chat: usize,
    pub tool: usize,
    pub summaries: usize,
    pub total: String,
    pub cache: String,
    pub rows: Vec<(String, String)>,
}

#[derive(Default)]
pub struct ChatExtState {
    pub stats: SessionStats,
    pub preview_stats: SessionStats,
    pub context_anchor: R,
    pub context_scroll: i32,
    pub preview_target: String,
    pub budget_summary: String,
    pub no_tarot_build: bool,
    pub tarot_visible: bool,
    pub tarot_cards: Vec<TarotCardView>,
    pub compaction_status: String,
    pub auto_optimize_tools: bool,
    pub quotes: Vec<String>,
    pub mentions: Vec<MentionItem>,
    pub excluded_topics: Vec<String>,
    pub popover_kind: &'static str, // ""|"mention"|"topic"|"slash"
    pub popover_tab: &'static str,
    pub popover_query: String,
    pub popover_items: Vec<MentionItem>,
    pub popover_idx: usize,
    pub hovered_session: Option<usize>,
    pub hovered_tab_y: i32,
    pub stt_recording: bool,
    pub code_copy_hits: Vec<(R, String)>,
    pub ai_avatar_png: Vec<u8>,
    pub babe_avatar_png: Vec<u8>,
    pub babe_revision: u64,
    pub babe_days: u32,
    pub babe_next_hint: String,
    pub babe_milestones: Vec<BabeMilestone>,
    pub babe_memories: Vec<BabeMemory>,
    pub update_ready: bool,
    pub update_version: String,
    pub expanded_tool_groups: Vec<usize>,
    pub jump_hover: Option<usize>,
    pub sub_agent_title: String,
    pub sub_agent_status: String,
    pub sub_agent_stats: String,
    pub sub_agent_log: String,
}

#[derive(Deserialize, Clone, Default, Debug)]
#[serde(default)]
pub struct CodeChangeItem {
    pub id: String,
    pub path: String,
    pub status: String,
    pub summary: String,
    pub diff: String,
}

#[derive(Deserialize, Clone, Default, Debug)]
#[serde(default)]
pub struct CodeSearchHit {
    pub path: String,
    pub line: usize,
    pub text: String,
}

#[derive(Clone, Default, Debug)]
pub struct CodeTab {
    pub path: String,
    pub name: String,
    pub content: String,
    pub original: String,
    pub dirty: bool,
    pub readonly: bool,
}

#[derive(Default)]
pub struct CodeExtState {
    pub rail_tab: u8, // 0=explorer, 1=search, 2=git/changes, 3=extensions
    pub filter: String,
    pub search_query: String,
    pub search_hits: Vec<CodeSearchHit>,
    pub quick_query: String,
    pub quick_results: Vec<String>,
    pub tabs: Vec<CodeTab>,
    pub changes: Vec<CodeChangeItem>,
    pub changes_open: bool,
    pub active_diff: String,
    pub active_diff_path: String,
    pub codeoss_installed: bool,
    pub codeoss_downloading: bool,
    pub codeoss_status: String,
    pub plugins_summary: Vec<String>,
    pub ai_width: i32,
}

#[derive(Deserialize, Clone, Default, Debug)]
#[serde(default)]
pub struct QuantOrderbookRow {
    pub price: String,
    pub size: String,
}

#[derive(Deserialize, Clone, Default, Debug)]
#[serde(default)]
pub struct QuantBacktestRun {
    pub id: String,
    pub strategy: String,
    pub return_pct: String,
    pub sharpe: String,
    pub drawdown: String,
    pub trades: usize,
    pub created_at: String,
    pub equity: Vec<f64>,
}

#[derive(Deserialize, Clone, Default, Debug)]
#[serde(default)]
pub struct QuantHistoryItem {
    pub id: String,
    pub title: String,
    pub detail: String,
    pub ts: String,
    pub status: String,
    pub cancellable: bool,
}

#[derive(Default)]
pub struct QuantExtState {
    pub sub_tab: u8, // 0=experiments, 1=orders, 2=research, 3=risk, 4=audit, 5=book
    pub layout_immersive: bool,
    pub chart_fullscreen: bool,
    pub interval: u32,
    pub intervals: Vec<u32>,
    pub volumes: Vec<f64>,
    pub zoom_count: usize,
    pub pan_offset: usize,
    pub paper_running: bool,
    pub equity: String,
    pub health: String,
    pub updated_at: String,
    pub product: String,
    pub venue: String,
    pub strategy: &'static str,
    pub fast: String,
    pub slow: String,
    pub fee_bps: String,
    pub slippage_bps: String,
    pub runs: Vec<QuantBacktestRun>,
    pub order_side: &'static str,
    pub order_type: &'static str,
    pub order_qty: String,
    pub order_price: String,
    pub orders: Vec<QuantHistoryItem>,
    pub research: Vec<QuantHistoryItem>,
    pub audit: Vec<QuantHistoryItem>,
    pub bids: Vec<QuantOrderbookRow>,
    pub asks: Vec<QuantOrderbookRow>,
    pub max_order: String,
    pub max_exposure: String,
    pub max_position: String,
    pub risk_fee_bps: String,
    pub risk_slippage_bps: String,
    pub chat_messages: Vec<crate::state::Entry>,
    pub chat_busy: bool,
    pub chat_autonomous: bool,
    pub chat_scroll: i32,
    pub chat_input_rect: R,
    pub chat_model: String,
    pub sub_modal: &'static str, // ""|"risk"|"native-paper"|"strategies"|"events"|"exchange"|"execution"
    pub sub_section: RichSection,
}

#[derive(Default)]
pub struct OnboardingState {
    pub step: u8, // 0=AI, 1=User, 2=LLM
    pub ai_name: String,
    pub ai_personality: String,
    pub user_name: String,
    pub provider: String,
    pub api_url: String,
    pub api_key: String,
    pub model: String,
    pub status: String,
}

#[derive(Default)]
pub struct MediaModalState {
    pub title: String,
    pub preview: Option<crate::media::Preview>,
    pub loading: bool,
    pub viewport: R,
    pub drag: Option<(i32, i32)>,
    pub zoom: f32,
    pub pan_x: f32,
    pub pan_y: f32,
}

#[derive(Deserialize, Clone, Default, Debug)]
#[serde(default)]
pub struct PendingSessionItem {
    pub id: String,
    pub title: String,
    pub mode: String,
    pub updated_at: String,
}

#[derive(Default)]
pub struct HistoryExtState {
    pub field: &'static str, // "title"|"content"
    pub page: usize,
    pub total: usize,
    pub has_more: bool,
    pub topic_filter: String,
    pub selected_topic: String,
    pub snippets: std::collections::HashMap<String, String>,
}

#[derive(Deserialize, Clone, Default, Debug)]
#[serde(default)]
pub struct AutomationServerStatus {
    pub running: bool,
    pub state: String,
    pub port: u16,
    pub url: String,
    pub insecure: bool,
    pub token_count: usize,
}

#[derive(Default)]
pub struct ToolsExtState {
    pub schema_tokens: usize,
    pub mcp_count: usize,
    pub optimization_summary: String,
    pub ds_categories: Vec<String>,
}

#[derive(Default)]
pub struct MemoryExtState {
    pub busy: bool,
    pub error: String,
    pub conflict_notice: String,
}

pub fn tone_color(tone: &str, c: crate::paint::Colors) -> Ink {
    match tone {
        "accent" => c.accent,
        "green" => c.green,
        "warn" => c.warn,
        "danger" => c.danger,
        _ => c.muted,
    }
}

pub fn parse_hex_or_accent(raw: &str, fallback: Ink) -> Ink {
    crate::paint::parse_hex_color(raw).unwrap_or(fallback)
}
