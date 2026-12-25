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
    pub value: String,
    pub sub: String,
    pub color: String,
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
    pub kind: String, // ""|"bars"|"rings"|"stacked"|"activity"|"observatory"|"qr"
    pub title: String,
    pub unit: String,
    pub labels: Vec<String>,
    pub hints: Vec<String>,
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
}

#[derive(Default, Debug)]
pub struct AvatarBitmap {
    pub png: Vec<u8>,
    pub key: String,
}

impl<'de> serde::Deserialize<'de> for AvatarBitmap {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        use base64::{Engine, engine::general_purpose::STANDARD};
        use std::hash::{DefaultHasher, Hash, Hasher};
        let encoded = String::deserialize(deserializer)?;
        if encoded.len() > 256 * 1024 { return Ok(Self::default()); }
        let png = STANDARD.decode(encoded).unwrap_or_default();
        let mut hash = DefaultHasher::new();
        png.hash(&mut hash);
        Ok(Self { key: format!("avatar-{:016x}", hash.finish()), png })
    }
}

#[derive(Deserialize, Default, Debug)]
#[serde(default)]
pub struct AvatarAsset {
    pub id: String,
    pub name: String,
    pub group: String,
    pub kind: String,
    pub png: AvatarBitmap,
    pub x: f32,
    pub y: f32,
    pub size: f32,
}

#[derive(Deserialize, Default, Debug)]
#[serde(default)]
pub struct AvatarProfile {
    pub photo: AvatarAsset,
    pub frame: AvatarAsset,
}

#[derive(Default)]
pub struct AvatarState {
    pub request: u64,
    pub profiles: std::collections::HashMap<String, AvatarProfile>,
    pub frames: Vec<AvatarAsset>,
    pub presets: Vec<AvatarAsset>,
    pub draft: Option<AvatarAsset>,
    pub role: String,
    pub prompt: String,
    pub name: String,
    pub error: String,
    pub legacy: bool,
    pub grid_rect: R,
    pub grid_scroll: i32,
    pub grid_max: i32,
    pub is_frame: bool,
    pub busy: bool,
    pub local: bool,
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
    pub subtitle: String,
    pub locations: Vec<RichRow>,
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

#[derive(Deserialize, Default, Debug)]
#[serde(default)]
pub struct CasObject {
    pub id: String,
    pub label: String,
    pub kind: String,
    pub color: String,
    pub error: String,
    pub visible: bool,
    pub dashed: bool,
    pub width: f32,
    pub alpha: f32,
    pub paths: Vec<Vec<[f64; 2]>>,
    pub markers: Vec<[f64; 2]>,
    #[serde(deserialize_with = "decode_mesh")]
    pub mesh: Vec<Vec<[f32; 3]>>,
}

fn decode_mesh<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Vec<Vec<[f32; 3]>>, D::Error> {
    use base64::{Engine, engine::general_purpose::STANDARD};
    use serde::de::Error;
    let bytes = STANDARD.decode(String::deserialize(d)?).map_err(D::Error::custom)?;
    let mut input = &bytes[..];
    let mut faces = Vec::new();
    while !input.is_empty() {
        let (word, rest) = input.split_first_chunk::<4>().ok_or_else(|| D::Error::custom("CAS mesh header"))?;
        input=rest;
        let n = u32::from_le_bytes(*word) as usize;
        if n == 0 || n > input.len()/12 { return Err(D::Error::custom("CAS mesh size")); }
        let mut face = Vec::with_capacity(n);
        for p in input[..12*n].as_chunks::<12>().0 {
            let f = |i| f32::from_le_bytes([p[i],p[i+1],p[i+2],p[i+3]]);
            face.push([f(0),f(4),f(8)]);
        }
        if face.iter().flatten().all(|v| v.is_finite()) { faces.push(face); }
        input = &input[12*n..];
    }
    Ok(faces)
}

#[derive(Deserialize, serde::Serialize, Clone, Default, Debug)]
#[serde(default)]
pub struct CasSlider {
    pub name: String,
    pub min: f64,
    pub max: f64,
    pub value: f64,
    pub step: f64,
}

#[derive(Deserialize, Default, Debug)]
#[serde(default)]
pub struct CasEntry {
    pub id: String,
    pub input: String,
    pub exact: String,
    pub latex: String,
    pub numeric: String,
    pub steps: Vec<String>,
}

pub const CAS_BOUNDS: [f64; 4] = [-10., 10., -6.5, 6.5];
pub const CAS_SPACE: [f64; 7] = [-5., 5., -5., 5., 0.65, 0.55, 1.];

#[derive(Deserialize, Default, Debug)]
#[serde(default)]
pub struct CasScene {
    pub history: Vec<CasEntry>,
    pub objects: Vec<CasObject>,
    pub variables: Vec<String>,
    pub sliders: Vec<CasSlider>,
    pub bounds: [f64; 4],
    pub space: [f64; 7],
}

#[derive(Clone, Debug)]
pub enum CasDrag {
    Graph(i32, i32),
    Slider(CasSlider, R),
}

#[derive(Default)]
pub struct CasPanel {
    pub scene: std::rc::Rc<CasScene>,
    pub tab: u8,
    pub inputs: [String; 3],
    pub expanded: std::collections::HashSet<String>,
    pub error: String,
    pub saved: String,
    pub scroll: i32,
    pub limit: i32,
    pub viewport: R,
    pub plot: R,
    pub bounds: [f64; 4],
    pub space: [f64; 7],
    pub drag: Option<CasDrag>,
    pub stamp: u64,
    pub confirm_clear: bool,
    pub slider_editor: bool,
}

impl CasPanel {
    pub fn coords(&self, x: i32, y: i32) -> [f64;2] {
        let [a,b,c,d] = self.bounds;
        [a + (b-a) * f64::from(x-self.plot.x) / f64::from(self.plot.w.max(1)),
         d - (d-c) * f64::from(y-self.plot.y) / f64::from(self.plot.h.max(1))]
    }

    pub fn zoom(&mut self, factor: f64, x: i32, y: i32) {
        if self.tab == 2 {
            self.space[6] = (self.space[6] / factor).clamp(0.1, 20.);
        } else {
            let [a,b,c,d] = self.bounds;
            let [mx,my] = self.coords(x,y);
            if (1e-7..=1e8).contains(&((b-a)*factor)) && (1e-7..=1e8).contains(&((d-c)*factor)) {
                self.bounds = [mx+(a-mx)*factor,mx+(b-mx)*factor,my+(c-my)*factor,my+(d-my)*factor];
            }
        }
    }
}

#[derive(Default)]
pub struct DockState {
    pub active: DockPanel,
    pub minimized: Vec<DockPanel>,
    pub cas: CasPanel,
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
    pub run_ms: u64,
    pub ticking: bool,
    #[serde(skip)]
    pub measured_at: Option<std::time::Instant>,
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
    pub models: Vec<(String, String)>,
}

impl SessionStats {
    pub fn working_time(&self) -> u64 {
        self.working_ms.saturating_add(
            self.measured_at.map_or(0, |stamp| stamp.elapsed().as_millis() as u64),
        )
    }

    pub fn run_time(&self) -> u64 {
        self.run_ms.saturating_add(
            self.measured_at.map_or(0, |stamp| stamp.elapsed().as_millis() as u64),
        )
    }

    pub fn clock_text(&self, full: bool) -> String {
        let secs = if full { self.working_time() } else { self.run_time() } / 1000;
        if full || secs >= 3600 {
            format!("{:02}:{:02}:{:02}", secs / 3600, secs / 60 % 60, secs % 60)
        } else {
            format!("{:02}:{:02}", secs / 60, secs % 60)
        }
    }
}

#[derive(Default)]
pub struct ChatExtState {
    pub selection: crate::paint::TextSelection,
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
    pub hovered_tab: R,
    pub msg_rects: Vec<(R, usize)>,
    pub hovered_msg: Option<usize>,
    pub stt_recording: bool,
    pub mic_ready: bool,
    pub minimal: bool,
    pub code_copy_hits: Vec<(R, String)>,
    pub babe_unavailable: bool,
    pub babe_paused: bool,
    pub babe_hide_metrics: bool,
    pub babe_revision: u64,
    pub babe_days: u32,
    pub babe_next_hint: String,
    pub babe_milestones: Vec<BabeMilestone>,
    pub babe_memories: Vec<BabeMemory>,
    pub update_ready: bool,
    pub update_version: String,
    pub expanded_tool_groups: Vec<usize>,
    pub request_indices: Vec<usize>,
    pub request_rail: R,
    pub request_offset: usize,
    pub request_wheel: i32,
    pub request_active: Option<usize>,
    pub request_selected: Option<usize>,
    pub visible_messages: std::ops::Range<usize>,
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
    pub topic_counts: Vec<(String, usize)>,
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
    pub categories: std::collections::HashMap<String, String>,
    pub schema_tokens: usize,
    pub mcp_count: usize,
    pub optimization_summary: String,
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

#[derive(Clone, Deserialize, Debug, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct KeyboardConfig {
    pub enabled: bool,
    pub mode: String,
    pub schema: String,
    pub opacity: f32,
    pub candidate_count: u8,
    pub fuzzy_pinyin: bool,
    pub user_dict: bool,
}
impl Default for KeyboardConfig {
    fn default() -> Self {
        Self { enabled: false, mode: "zh".into(), schema: "quanpin".into(), opacity: 1.,
            candidate_count: 9, fuzzy_pinyin: true, user_dict: true }
    }
}

#[derive(Default, Deserialize)]
#[serde(default)]
pub struct KeyboardCandidates {
    pub page: usize,
    pub pages: usize,
    pub preedit: String,
    pub words: Vec<String>,
    pub selected: usize,
    pub prev: bool,
    pub next: bool,
    pub count: usize,
}

#[derive(Default)]
pub struct KeyboardState {
    pub config: KeyboardConfig,
    pub configured: bool,
    pub visible: bool,
    pub mode: String,
    pub shift: bool,
    pub pad: u8,
    pub area: R,
    pub drag: Option<(bool, R, i32, i32)>,
    pub token: u64,
    pub editor: usize,
    pub candidates: KeyboardCandidates,
    pub count: usize,
    pub error: String,
}

#[derive(Default)]
pub struct CameraState {
    pub devices: Vec<String>,
    pub device_index: usize,
    pub status: String,
    pub frame: Option<std::sync::Arc<crate::camera::CameraFrame>>,
    pub captured: Option<std::sync::Arc<crate::camera::CameraFrame>>,
}

impl KeyboardState {
    pub fn reset(&mut self) {
        self.token = self.token.wrapping_add(1);
        self.candidates = KeyboardCandidates::default();
        self.error.clear();
    }
    pub fn configure(&mut self, config: KeyboardConfig) {
        if !self.configured || self.config.enabled != config.enabled {
            self.visible = config.enabled;
            self.mode = config.mode.clone();
            self.configured = true;
        }
        if self.config != config {
            if config.mode != self.config.mode {
                self.mode = config.mode.clone();
                self.shift = false;
                self.pad = 0;
            }
            self.reset();
        }
        self.config = config;
    }
    pub fn position(&mut self, width: i32, height: i32) {
        let b = &mut self.area;
        if b.w == 0 {
            *b = crate::paint::r(width - 576, height - 316, 560, 300);
        }
        b.w = b.w.max(300).min(width.max(1));
        b.h = b.h.max(220).min((height - 38).max(1));
        b.x = b.x.clamp(0, (width - b.w).max(0));
        b.y = b.y.clamp(38, (height - b.h).max(38));
    }
}
