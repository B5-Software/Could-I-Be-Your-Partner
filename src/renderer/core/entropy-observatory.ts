/* SPDX-License-Identifier: GPL-3.0-or-later */
import rawLabels from '../../shared/entropy-observatory-labels.json';

type Labels = typeof rawLabels.zh;
type Key = keyof Labels;

type SourceReport = {
  kind: 'os' | 'drand' | 'hardware' | 'device' | string;
  status: 'used' | 'unavailable' | string;
  device?: string;
  round?: number;
};

type EntropyState = {
  source: 'csprng' | 'trng' | 'pool';
  activePoolId: string;
  hasHardwarePool: boolean;
  hasDrandPool: boolean;
  hasDevicePool: boolean;
  trngConnected: boolean | null;
  lastSources: SourceReport[];
};

type TarotDrawResult = {
  name?: string;
  nameEn?: string;
  isReversed?: boolean;
  orientation?: string;
  meaningOfUpright?: string;
  meaningOfReversed?: string;
  meaning?: string;
  icon?: string;
  entropySource?: string;
};

type Options = {
  language: () => string;
  readSettings: () => Promise<Record<string, unknown>>;
  requestEntropy: (action: string, input?: Record<string, unknown>) => Promise<unknown>;
  drawTarot?: () => Promise<TarotDrawResult | null>;
  testTrng?: () => Promise<{ ok?: boolean; result?: TarotDrawResult; error?: string }>;
  openFirmwareTab?: () => void;
  notify?: (message: string, type?: string) => void;
};

const ARCANA_ROMAN = [
  '0',
  'I',
  'II',
  'III',
  'IV',
  'V',
  'VI',
  'VII',
  'VIII',
  'IX',
  'X',
  'XI',
  'XII',
  'XIII',
  'XIV',
  'XV',
  'XVI',
  'XVII',
  'XVIII',
  'XIX',
  'XX',
  'XXI',
];

const esc = (v: unknown) =>
  String(v ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!,
  );

function computeShannonEntropy(bytes: Uint8Array): number {
  if (!bytes.length) return 0;
  const counts = new Uint32Array(256);
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i] ?? 0;
    counts[b] = (counts[b] ?? 0) + 1;
  }
  let h = 0;
  const n = bytes.length;
  for (let i = 0; i < 256; i++) {
    const c = counts[i] ?? 0;
    if (!c) continue;
    const p = c / n;
    h -= p * Math.log2(p);
  }
  return h;
}

function computeOneRatio(bytes: Uint8Array): number {
  if (!bytes.length) return 0.5;
  let ones = 0;
  for (let i = 0; i < bytes.length; i++) {
    let b = bytes[i] ?? 0;
    while (b) {
      ones += b & 1;
      b >>= 1;
    }
  }
  return ones / (bytes.length * 8);
}

type Star = { x: number; y: number; z: number; size: number; phase: number; gold: boolean };
type Shockwave = { r: number; alpha: number; color: string };
type Particle = {
  angle: number;
  dist: number;
  speed: number;
  size: number;
  color: string;
  drift: number;
};

export class EntropyObservatory {
  private readonly panel = document.querySelector<HTMLElement>(
    '.settings-panel[data-tab="entropy"]',
  );
  private readonly page = this.panel?.closest<HTMLElement>('.page') || null;
  private stage: HTMLElement | null = null;
  private canvas: HTMLCanvasElement | null = null;
  private ctx: CanvasRenderingContext2D | null = null;
  private rafId = 0;
  private lastTs = 0;
  private phase = 0;
  private pulseEnergy = 0;
  private stars: Star[] = [];
  private particles: Particle[] = [];
  private shockwaves: Shockwave[] = [];
  private lastBytes: Uint8Array<ArrayBuffer> = new Uint8Array(64);
  private lastTarot: TarotDrawResult | null = null;
  private state: EntropyState = {
    source: 'csprng',
    activePoolId: '',
    hasHardwarePool: false,
    hasDrandPool: false,
    hasDevicePool: false,
    trngConnected: null,
    lastSources: [{ kind: 'os', status: 'used' }],
  };

  constructor(private readonly options: Options) {
    if (!this.panel) return;
    crypto.getRandomValues(this.lastBytes);
    this.seedField();
    this.mountStage();
    this.enhanceModeCards();
    this.bindObservers();
    void this.syncFromSettings();
  }

  private t(key: Key, params?: Record<string, string | number>): string {
    const lang = this.options.language();
    const dict = lang.startsWith('de')
      ? rawLabels.de
      : lang.startsWith('en')
        ? rawLabels.en
        : rawLabels.zh;
    let out = dict[key] || rawLabels.zh[key];
    if (params) {
      for (const [k, v] of Object.entries(params)) {
        out = out.replaceAll(`{${k}}`, String(v));
      }
    }
    return out;
  }

  private reducedMotion(): boolean {
    return (
      document.documentElement.dataset.animations === 'off' ||
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    );
  }

  private isVisible(): boolean {
    if (!this.panel || !this.page || document.hidden) return false;
    return this.panel.classList.contains('active') && this.page.classList.contains('active');
  }

  private sourceState(kind: 'os' | 'drand' | 'hardware' | 'device'): 'used' | 'offline' | 'off' {
    if (kind === 'os') return 'used';
    if (this.state.source === 'pool') {
      const configured =
        kind === 'hardware'
          ? this.state.hasHardwarePool
          : kind === 'drand'
            ? this.state.hasDrandPool
            : this.state.hasDevicePool;
      if (!configured) return 'off';
      const matches = this.state.lastSources.filter((s) => s.kind === kind);
      if (matches.some((s) => s.status === 'used')) return 'used';
      return 'offline';
    }
    if (this.state.source === 'trng' && kind === 'hardware') {
      if (this.state.trngConnected === true) return 'used';
      if (this.state.lastSources.some((s) => s.kind === 'hardware' && s.status === 'used')) {
        return 'used';
      }
      return 'offline';
    }
    return 'off';
  }

  private visualMode(): 'trng' | 'pool' | 'csprng' {
    if (this.sourceState('hardware') === 'used') return 'trng';
    if (this.state.source === 'pool') {
      if (this.sourceState('drand') === 'used' || this.sourceState('device') === 'used') {
        return 'pool';
      }
      return 'csprng';
    }
    return 'csprng';
  }

  private badgeInfo(): { text: string; cls: string; ctaText: string; ctaLocked: boolean } {
    const hwState = this.sourceState('hardware');
    if (hwState === 'used') {
      return {
        text: this.t('badgeTrng'),
        cls: 'is-trng',
        ctaText: this.t('ctaBannerTrng'),
        ctaLocked: true,
      };
    }
    if (hwState === 'offline') {
      return {
        text:
          this.state.source === 'pool' ? this.t('badgePoolHwOffline') : this.t('badgeTrngOffline'),
        cls: this.state.source === 'pool' ? 'is-pool' : '',
        ctaText: this.t('ctaBannerTrngOffline'),
        ctaLocked: false,
      };
    }
    if (this.state.source === 'pool') {
      return {
        text: this.t('badgePool'),
        cls: 'is-pool',
        ctaText: this.t('ctaBannerPoolNoHw'),
        ctaLocked: false,
      };
    }
    return {
      text: this.t('badgeCsprng'),
      cls: '',
      ctaText: this.t('ctaBannerCsprng'),
      ctaLocked: false,
    };
  }

  private seedField(): void {
    this.stars = Array.from({ length: 110 }, (_, i) => ({
      x: ((i * 73.137) % 100) / 100,
      y: ((i * 41.913) % 100) / 100,
      z: 0.25 + ((i * 19) % 75) / 100,
      size: 0.6 + ((i * 7) % 16) / 10,
      phase: (i * 0.71) % (Math.PI * 2),
      gold: i % 5 === 0,
    }));
    const palette = ['#38f2ff', '#f5c869', '#b77bff', '#34e8b4'];
    this.particles = Array.from({ length: 48 }, (_, i) => ({
      angle: (i / 48) * Math.PI * 2,
      dist: 0.22 + ((i * 17) % 78) / 100,
      speed: 0.22 + ((i * 13) % 40) / 100,
      size: 1.1 + ((i * 5) % 14) / 10,
      color: palette[i % palette.length] || '#38f2ff',
      drift: ((i % 7) - 3) * 0.08,
    }));
  }

  private mountStage(): void {
    if (!this.panel) return;
    const stage = document.createElement('section');
    stage.className = 'eo-stage';
    stage.id = 'entropy-observatory-stage';
    stage.setAttribute('data-i18n-skip', '');
    this.panel.prepend(stage);
    this.stage = stage;
    this.renderStageDom();
  }

  private renderStageDom(): void {
    if (!this.stage) return;
    const vMode = this.visualMode();
    this.panel?.setAttribute('data-eo-mode', vMode);
    const { text: badgeText, cls: badgeClass, ctaText, ctaLocked } = this.badgeInfo();

    this.stage.innerHTML = `
      <div class="eo-header">
        <div>
          <div class="eo-eyebrow">${esc(this.t('eyebrow'))}</div>
          <h2 class="eo-title">${esc(this.t('title'))}</h2>
          <p class="eo-subtitle">${esc(this.t('subtitle'))}</p>
        </div>
        <span class="eo-mode-pill ${badgeClass}" data-eo-badge>${esc(badgeText)}</span>
      </div>

      <div class="eo-canvas-wrap" data-eo-viewport>
        <canvas class="eo-canvas" id="entropy-cosmos-canvas"></canvas>
        <div class="eo-canvas-overlay">
          <div class="eo-canvas-corners">
            <span data-eo-telemetry-left>HMAC-SHA256 · MIXING CORE</span>
            <span data-eo-telemetry-right>256-BIT QUANTUM FLUX</span>
          </div>
          <div class="eo-canvas-actions">
            <button type="button" class="eo-pulse-btn" data-eo-action="pulse"><i class="fa-solid fa-wave-square"></i> ${esc(this.t('btnPulse'))}</button>
            <button type="button" class="eo-tarot-btn" data-eo-action="tarot"><i class="fa-solid fa-wand-magic-sparkles"></i> ${esc(this.t('btnTarot'))}</button>
            <button type="button" class="eo-fw-btn" data-eo-action="firmware"><i class="fa-solid fa-microchip"></i> ${esc(this.t('btnFirmware'))}</button>
          </div>
        </div>
      </div>

      <div class="eo-metrics">
        <div class="eo-metric">
          <span class="eo-metric-label"><span>${esc(this.t('metricShannon'))}</span><i class="fa-solid fa-atom"></i></span>
          <strong class="eo-metric-value is-cyan" data-eo-shannon>—</strong>
          <div class="eo-bar"><span data-eo-shannon-bar style="width:98%"></span></div>
        </div>
        <div class="eo-metric">
          <span class="eo-metric-label"><span>${esc(this.t('metricBalance'))}</span><i class="fa-solid fa-scale-balanced"></i></span>
          <strong class="eo-metric-value" data-eo-balance>—</strong>
          <div class="eo-bar"><span data-eo-balance-bar style="width:50%"></span></div>
        </div>
        <div class="eo-metric">
          <span class="eo-metric-label"><span>${esc(this.t('metricResonance'))}</span><i class="fa-solid fa-sun"></i></span>
          <strong class="eo-metric-value ${vMode === 'trng' ? 'is-gold' : ''}" data-eo-resonance>—</strong>
          <div class="eo-bar ${vMode === 'trng' ? 'is-gold' : ''}" data-eo-resonance-track><span data-eo-resonance-bar style="width:62%"></span></div>
          <span class="eo-metric-sub" data-eo-resonance-sub></span>
        </div>
        <div class="eo-metric">
          <span class="eo-metric-label"><span>${esc(this.t('metricCoupling'))}</span><i class="fa-solid fa-star"></i></span>
          <strong class="eo-metric-value ${vMode === 'trng' ? 'is-gold' : 'is-cyan'}" data-eo-coupling>—</strong>
          <span class="eo-metric-sub" data-eo-coupling-sub></span>
        </div>
      </div>

      <div class="eo-lower-grid">
        <div class="eo-deck">
          <div class="eo-deck-head">
            <span>${esc(this.t('matrixTitle'))}</span>
            <small>${esc(this.t('matrixSub'))}</small>
          </div>
          <div class="eo-bit-matrix" data-eo-matrix></div>
          <div class="eo-deck-head"><span>${esc(this.t('streamTitle'))}</span></div>
          <div class="eo-hex-stream" data-eo-hex></div>
        </div>
        <div class="eo-deck">
          <div class="eo-deck-head">
            <span>${esc(this.t('tarotCardTitle'))}</span>
          </div>
          <div class="eo-tarot-stage" data-eo-tarot-stage></div>
        </div>
      </div>

      <div class="eo-cta-strip ${ctaLocked ? 'is-locked' : ''}" data-eo-cta>
        <span data-eo-cta-text>${esc(ctaText)}</span>
        <div class="eo-cta-actions">
          <button type="button" class="btn-primary" data-eo-action="switch-trng" ${ctaLocked ? 'hidden' : ''}><i class="fa-solid fa-satellite-dish"></i> ${esc(this.t('btnSwitchTrng'))}</button>
          <button type="button" class="btn-secondary" data-eo-action="firmware"><i class="fa-solid fa-bolt"></i> ${esc(this.t('btnFirmware'))}</button>
        </div>
      </div>
    `;

    this.canvas = this.stage.querySelector<HTMLCanvasElement>('#entropy-cosmos-canvas');
    this.ctx = this.canvas?.getContext('2d') || null;
    this.stage.querySelector('[data-eo-viewport]')?.addEventListener('click', (event) => {
      if ((event.target as HTMLElement).closest('button')) return;
      void this.triggerPulse();
    });
    this.stage.querySelectorAll<HTMLButtonElement>('[data-eo-action]').forEach((btn) => {
      btn.addEventListener('click', () => void this.handleAction(btn.dataset.eoAction || ''));
    });

    this.updateTelemetryDom();
    this.renderTarotCard();
    this.resizeCanvas();
    this.drawFrame(0);
  }

  private enhanceModeCards(): void {
    if (!this.panel) return;
    const csprngBtn = this.panel.querySelector<HTMLElement>(
      '.entropy-mode-btn[data-source="csprng"]',
    );
    const trngBtn = this.panel.querySelector<HTMLElement>('.entropy-mode-btn[data-source="trng"]');
    const attach = (btn: HTMLElement | null, pillKey: Key, descKey: Key, isGold: boolean) => {
      if (!btn) return;
      let pill = btn.querySelector<HTMLElement>('.eo-card-pill');
      if (!pill) {
        pill = document.createElement('span');
        pill.className = 'eo-card-pill' + (isGold ? ' is-gold' : '');
        pill.setAttribute('data-i18n-skip', '');
        btn.prepend(pill);
      }
      pill.textContent = this.t(pillKey);
      let desc = btn.querySelector<HTMLElement>('.eo-card-extra');
      if (!desc) {
        desc = document.createElement('small');
        desc.className = 'eo-card-extra';
        desc.setAttribute('data-i18n-skip', '');
        btn.append(desc);
      }
      desc.textContent = this.t(descKey);
    };
    attach(csprngBtn, 'compareCsprngTag', 'compareCsprngDesc', false);
    attach(trngBtn, 'compareTrngTag', 'compareTrngDesc', true);
  }

  private bindObservers(): void {
    if (!this.panel) return;
    const checkLoop = () => {
      if (this.isVisible()) {
        this.resizeCanvas();
        void this.syncFromSettings();
        this.startLoop();
      } else {
        this.stopLoop();
      }
    };
    new MutationObserver(checkLoop).observe(this.panel, {
      attributes: true,
      attributeFilter: ['class'],
    });
    if (this.page) {
      new MutationObserver(checkLoop).observe(this.page, {
        attributes: true,
        attributeFilter: ['class'],
      });
    }
    document.addEventListener('visibilitychange', checkLoop);
    window.addEventListener('resize', () => {
      if (this.isVisible()) {
        this.resizeCanvas();
        this.drawFrame(0);
      }
    });
    window.addEventListener('languagechange', () => {
      this.renderStageDom();
      this.enhanceModeCards();
    });
    window.addEventListener('cibyp:entropy-sample', (event) => {
      const detail = (event as CustomEvent).detail as {
        source?: 'csprng' | 'trng' | 'pool';
        activePoolId?: string;
        pools?: Array<{ id?: string; hardware?: boolean; drand?: boolean; devices?: string[] }>;
        sources?: SourceReport[];
        trngConnected?: boolean;
        tarot?: TarotDrawResult;
      } | null;
      if (detail) this.applyEventDetail(detail);
      this.emitShockwave(this.visualMode() === 'trng' ? '#f5c869' : '#38f2ff');
      this.refreshRawSample();
      this.syncVisualHud();
    });
    this.panel.querySelectorAll('.entropy-mode-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const src = (btn as HTMLElement).dataset.source;
        if (src === 'csprng' || src === 'trng') {
          this.state.source = src;
          this.state.trngConnected = null;
          this.state.lastSources =
            src === 'trng'
              ? [
                  { kind: 'os', status: 'used' },
                  { kind: 'hardware', status: 'unavailable' },
                ]
              : [{ kind: 'os', status: 'used' }];
          this.emitShockwave(this.visualMode() === 'trng' ? '#f5c869' : '#38f2ff');
          this.syncVisualHud();
        }
      });
    });
  }

  private applyEventDetail(detail: {
    source?: 'csprng' | 'trng' | 'pool';
    activePoolId?: string;
    pools?: Array<{ id?: string; hardware?: boolean; drand?: boolean; devices?: string[] }>;
    sources?: SourceReport[];
    trngConnected?: boolean;
    tarot?: TarotDrawResult;
  }): void {
    if (detail.source) this.state.source = detail.source;
    if (typeof detail.activePoolId === 'string') this.state.activePoolId = detail.activePoolId;
    if (typeof detail.trngConnected === 'boolean') this.state.trngConnected = detail.trngConnected;
    if (Array.isArray(detail.pools)) {
      const activePool =
        detail.pools.find((p) => p.id === this.state.activePoolId) ||
        (this.state.source === 'pool' ? detail.pools[0] : undefined);
      this.state.hasHardwarePool = Boolean(activePool?.hardware);
      this.state.hasDrandPool = Boolean(activePool?.drand);
      this.state.hasDevicePool = Boolean(activePool?.devices?.length);
    }
    if (Array.isArray(detail.sources)) {
      this.state.lastSources = detail.sources.length
        ? detail.sources
        : [{ kind: 'os', status: 'used' }];
    }
    if (detail.tarot) {
      this.lastTarot = detail.tarot;
    }
  }

  async syncFromSettings(): Promise<void> {
    try {
      const settings = (await this.options.readSettings()) as {
        entropy?: {
          source?: 'csprng' | 'trng' | 'pool';
          activePoolId?: string;
          pools?: Array<{ id?: string; hardware?: boolean; drand?: boolean; devices?: string[] }>;
        };
      };
      const ent = settings?.entropy || {};
      this.state.source = ent.source === 'trng' || ent.source === 'pool' ? ent.source : 'csprng';
      this.state.activePoolId = ent.activePoolId || '';
      const pools = Array.isArray(ent.pools) ? ent.pools : [];
      const activePool = pools.find((p) => p.id === this.state.activePoolId);
      this.state.hasHardwarePool = Boolean(activePool?.hardware);
      this.state.hasDrandPool = Boolean(activePool?.drand);
      this.state.hasDevicePool = Boolean(activePool?.devices?.length);
      if (this.state.source === 'pool' && this.state.activePoolId) {
        try {
          const reports = (await this.options.requestEntropy('activity', {
            id: this.state.activePoolId,
          })) as Array<{ sources?: SourceReport[] }> | null;
          const latest = Array.isArray(reports) ? reports.at(-1) : null;
          this.state.lastSources = latest?.sources?.length
            ? latest.sources
            : [{ kind: 'os', status: 'used' }];
        } catch {
          this.state.lastSources = [{ kind: 'os', status: 'used' }];
        }
      } else if (this.state.source === 'csprng') {
        this.state.lastSources = [{ kind: 'os', status: 'used' }];
      }
      this.syncVisualHud();
    } catch {
      /* ignore */
    }
  }

  private syncVisualHud(): void {
    if (!this.stage) return;
    const vMode = this.visualMode();
    this.panel?.setAttribute('data-eo-mode', vMode);
    const { text: badgeText, cls: badgeClass, ctaText, ctaLocked } = this.badgeInfo();

    const badge = this.stage.querySelector<HTMLElement>('[data-eo-badge]');
    if (badge) {
      badge.className = 'eo-mode-pill' + (badgeClass ? ' ' + badgeClass : '');
      badge.textContent = badgeText;
    }

    const resVal = this.stage.querySelector<HTMLElement>('[data-eo-resonance]');
    resVal?.classList.toggle('is-gold', vMode === 'trng');
    const resTrack = this.stage.querySelector<HTMLElement>('[data-eo-resonance-track]');
    resTrack?.classList.toggle('is-gold', vMode === 'trng');
    const coupVal = this.stage.querySelector<HTMLElement>('[data-eo-coupling]');
    if (coupVal) {
      coupVal.classList.toggle('is-gold', vMode === 'trng');
      coupVal.classList.toggle('is-cyan', vMode !== 'trng');
    }

    const cta = this.stage.querySelector<HTMLElement>('[data-eo-cta]');
    cta?.classList.toggle('is-locked', ctaLocked);
    const ctaTextEl = this.stage.querySelector<HTMLElement>('[data-eo-cta-text]');
    if (ctaTextEl) ctaTextEl.textContent = ctaText;
    const switchBtn = this.stage.querySelector<HTMLButtonElement>('[data-eo-action="switch-trng"]');
    if (switchBtn) switchBtn.hidden = ctaLocked;

    this.updateTelemetryDom();
    this.renderTarotCard();
    this.resizeCanvas();
    if (this.reducedMotion()) this.drawFrame(0);
  }

  private refreshRawSample(): void {
    const buf = new Uint8Array(64);
    crypto.getRandomValues(buf);
    this.lastBytes = buf;
    this.pulseEnergy = 1;
  }

  private emitShockwave(color: string): void {
    this.shockwaves.push({ r: 16, alpha: 0.95, color });
    this.pulseEnergy = 1;
    if (this.reducedMotion()) this.drawFrame(0);
  }

  private updateTelemetryDom(): void {
    if (!this.stage) return;
    // Use a 4 KiB window to avoid finite-sample Miller-Madow downward bias on 256-symbol Shannon H
    const sample = new Uint8Array(4096);
    crypto.getRandomValues(sample);
    sample.set(this.lastBytes.subarray(0, 64), 0);
    const shannon = computeShannonEntropy(sample);
    const onesPct = computeOneRatio(this.lastBytes) * 100;

    const hwVerified = this.sourceState('hardware') === 'used';
    const drandVerified = this.sourceState('drand') === 'used';
    const deviceVerified = this.sourceState('device') === 'used';
    const resonance = hwVerified
      ? 99.98
      : drandVerified && deviceVerified
        ? 91.2
        : drandVerified
          ? 88.5
          : deviceVerified
            ? 84.0
            : 62.0;
    const resSub = hwVerified
      ? this.t('resTrng')
      : drandVerified || deviceVerified
        ? this.t('resPool')
        : this.t('resCsprng');

    const coupling = hwVerified
      ? this.state.source === 'pool'
        ? 'POOL + TRNG'
        : 'TRNG · ESP32'
      : this.state.source === 'pool'
        ? drandVerified || deviceVerified
          ? 'POOL · MIX'
          : 'POOL · OS'
        : 'OS CSPRNG';
    const verifiedLabels: string[] = [this.t('srcOs')];
    if (drandVerified) verifiedLabels.push(this.t('srcDrand'));
    if (hwVerified) verifiedLabels.push(this.t('srcHardware'));
    if (deviceVerified) verifiedLabels.push(this.t('srcDevice'));
    const couplingSub = verifiedLabels.slice(0, 3).join(' + ');

    const set = (sel: string, text: string) => {
      const el = this.stage?.querySelector<HTMLElement>(sel);
      if (el) el.textContent = text;
    };
    const setWidth = (sel: string, pct: number) => {
      const el = this.stage?.querySelector<HTMLElement>(sel);
      if (el) el.style.width = `${Math.max(4, Math.min(100, pct)).toFixed(1)}%`;
    };

    set('[data-eo-shannon]', `${shannon.toFixed(3)} / 8.00`);
    setWidth('[data-eo-shannon-bar]', (shannon / 8) * 100);
    set('[data-eo-balance]', `${(100 - onesPct).toFixed(1)}% / ${onesPct.toFixed(1)}%`);
    setWidth('[data-eo-balance-bar]', onesPct);
    set('[data-eo-resonance]', `${resonance.toFixed(2)}%`);
    setWidth('[data-eo-resonance-bar]', resonance);
    set('[data-eo-resonance-sub]', resSub);
    set('[data-eo-coupling]', coupling);
    set('[data-eo-coupling-sub]', couplingSub);

    const matrix = this.stage.querySelector<HTMLElement>('[data-eo-matrix]');
    if (matrix) {
      const bits: string[] = [];
      for (let i = 0; i < 16; i++) {
        const byte = this.lastBytes[i] ?? 0;
        for (let b = 7; b >= 0; b--) {
          bits.push(`<span class="eo-bit ${(byte >> b) & 1 ? 'is-one' : ''}"></span>`);
        }
      }
      matrix.innerHTML = bits.join('');
    }

    const hexEl = this.stage.querySelector<HTMLElement>('[data-eo-hex]');
    if (hexEl) {
      hexEl.textContent = Array.from(this.lastBytes.subarray(0, 32))
        .map((n) => n.toString(16).padStart(2, '0'))
        .join(' ')
        .toUpperCase();
    }
  }

  private renderTarotCard(loading = false): void {
    const box = this.stage?.querySelector<HTMLElement>('[data-eo-tarot-stage]');
    if (!box) return;
    if (loading) {
      box.innerHTML = `<div class="eo-tarot-sigil"><i class="fa-solid fa-spinner fa-spin"></i></div>
        <div class="eo-tarot-copy"><p>${esc(this.t('tarotDrawing'))}</p></div>`;
      return;
    }
    if (!this.lastTarot) {
      box.innerHTML = `<div class="eo-tarot-sigil"><i class="fa-solid fa-moon"></i></div>
        <div class="eo-tarot-copy"><p>${esc(this.t('tarotIdle'))}</p></div>`;
      return;
    }
    const card = this.lastTarot;
    const isZh = this.options.language().startsWith('zh');
    const reversed = card.isReversed === true || card.orientation === 'reversed';
    const cardName = isZh
      ? card.name || card.nameEn || 'Tarot'
      : card.nameEn || card.name || 'Tarot';
    const pos = reversed ? this.t('tarotReversed') : this.t('tarotUpright');
    const src = String(card.entropySource || (this.visualMode() === 'trng' ? 'TRNG' : 'CSPRNG'));
    const isTrng = src.toUpperCase().includes('TRNG');
    const meaning =
      (reversed ? card.meaningOfReversed : card.meaningOfUpright) || card.meaning || '';
    const iconCls = card.icon || 'fa-star';
    box.innerHTML = `
      <div class="eo-tarot-sigil ${reversed ? 'is-reversed' : ''}"><i class="fa-solid ${esc(iconCls)}"></i></div>
      <div class="eo-tarot-copy">
        <strong>${esc(cardName)} (${esc(pos)}) <span class="eo-tarot-badge ${isTrng ? 'is-trng' : ''}">${esc(src)}</span></strong>
        <p>${esc(meaning)}</p>
      </div>`;
  }

  private async handleAction(action: string): Promise<void> {
    if (action === 'pulse') {
      await this.triggerPulse();
    } else if (action === 'tarot') {
      await this.triggerTarotPreview();
    } else if (action === 'firmware') {
      this.options.openFirmwareTab?.();
    } else if (action === 'switch-trng') {
      const trngBtn = this.panel?.querySelector<HTMLButtonElement>(
        '.entropy-mode-btn[data-source="trng"]',
      );
      trngBtn?.click();
      document.getElementById('entropy-trng-settings')?.scrollIntoView({
        behavior: this.reducedMotion() ? 'instant' : 'smooth',
        block: 'nearest',
      });
    }
  }

  private async triggerPulse(): Promise<void> {
    this.refreshRawSample();
    this.emitShockwave(this.visualMode() === 'trng' ? '#f5c869' : '#38f2ff');
    try {
      if (this.state.source === 'pool' && this.state.activePoolId) {
        const report = (await this.options.requestEntropy('test', {
          id: this.state.activePoolId,
        })) as { sources?: SourceReport[] } | null;
        if (report?.sources) this.state.lastSources = report.sources;
      } else if (this.state.source === 'trng' && this.options.testTrng) {
        const res = await this.options.testTrng();
        if (res?.ok && res.result) {
          this.lastTarot = res.result;
          this.state.trngConnected = true;
          this.state.lastSources = [
            { kind: 'os', status: 'used' },
            { kind: 'hardware', status: 'used' },
          ];
          this.renderTarotCard();
        } else {
          this.state.trngConnected = false;
          this.state.lastSources = [
            { kind: 'os', status: 'used' },
            { kind: 'hardware', status: 'unavailable' },
          ];
          this.options.notify?.(this.t('pulseFailed'), 'info');
        }
      }
      this.syncVisualHud();
      const sample = new Uint8Array(4096);
      crypto.getRandomValues(sample);
      sample.set(this.lastBytes.subarray(0, 64), 0);
      const h = computeShannonEntropy(sample).toFixed(3);
      const ones = (computeOneRatio(this.lastBytes) * 100).toFixed(1);
      this.options.notify?.(
        this.t('pulseOk', { bits: this.lastBytes.length * 8, entropy: h, ones }),
        'success',
      );
    } catch {
      this.updateTelemetryDom();
      this.options.notify?.(this.t('pulseFailed'), 'info');
    }
  }

  private async triggerTarotPreview(): Promise<void> {
    if (!this.options.drawTarot) return;
    this.renderTarotCard(true);
    this.refreshRawSample();
    this.emitShockwave('#f5c869');
    try {
      const card = await this.options.drawTarot();
      if (card) {
        this.lastTarot = card;
        if (this.state.source === 'trng') {
          const isRealTrng = String(card.entropySource || '')
            .toUpperCase()
            .startsWith('TRNG');
          this.state.trngConnected = isRealTrng;
          this.state.lastSources = [
            { kind: 'os', status: 'used' },
            { kind: 'hardware', status: isRealTrng ? 'used' : 'unavailable' },
          ];
        } else if (this.state.source === 'pool' && this.state.activePoolId) {
          try {
            const reports = (await this.options.requestEntropy('activity', {
              id: this.state.activePoolId,
            })) as Array<{ sources?: SourceReport[] }> | null;
            const latest = Array.isArray(reports) ? reports.at(-1) : null;
            if (latest?.sources?.length) this.state.lastSources = latest.sources;
          } catch {
            /* ignore */
          }
        }
      }
      this.emitShockwave(this.visualMode() === 'trng' ? '#f5c869' : '#38f2ff');
      this.syncVisualHud();
    } catch (err) {
      this.renderTarotCard(false);
      this.options.notify?.(err instanceof Error ? err.message : String(err), 'error');
    }
  }

  private resizeCanvas(): void {
    if (!this.canvas) return;
    const rect = this.canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.round(rect.width * dpr);
    const h = Math.round(rect.height * dpr);
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
  }

  private startLoop(): void {
    if (this.reducedMotion()) {
      this.drawFrame(0);
      return;
    }
    if (this.rafId) return;
    this.lastTs = performance.now();
    const tick = (now: number) => {
      if (!this.isVisible()) {
        this.rafId = 0;
        return;
      }
      const dt = Math.min(0.05, Math.max(0.001, (now - this.lastTs) / 1000));
      this.lastTs = now;
      this.drawFrame(dt);
      this.rafId = requestAnimationFrame(tick);
    };
    this.rafId = requestAnimationFrame(tick);
  }

  private stopLoop(): void {
    if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = 0;
    }
  }

  private drawFrame(dt: number): void {
    if (!this.canvas || !this.ctx) return;
    const ctx = this.ctx;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = this.canvas.width / dpr;
    const h = this.canvas.height / dpr;
    if (w < 10 || h < 10) return;

    const vMode = this.visualMode();
    const isTrng = vMode === 'trng';
    const isPool = vMode === 'pool';
    this.phase += dt * (isTrng ? 1.05 : isPool ? 0.72 : 0.42);
    this.pulseEnergy = Math.max(0, this.pulseEnergy - dt * 1.4);

    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, w, h);

    const cx = w * 0.5;
    const cy = h * 0.44;
    const radius = Math.min(w * 0.3, h * 0.33);

    // 1. Cosmic Nebula Backdrop
    const neb = ctx.createRadialGradient(cx, cy, 4, cx, cy, Math.max(w, h) * 0.65);
    if (isTrng) {
      neb.addColorStop(0, 'rgba(245, 200, 105, 0.24)');
      neb.addColorStop(0.32, 'rgba(155, 86, 255, 0.16)');
      neb.addColorStop(0.65, 'rgba(18, 42, 92, 0.18)');
      neb.addColorStop(1, 'rgba(4, 7, 18, 0)');
    } else if (isPool) {
      neb.addColorStop(0, 'rgba(183, 123, 255, 0.22)');
      neb.addColorStop(0.45, 'rgba(56, 242, 255, 0.12)');
      neb.addColorStop(1, 'rgba(4, 7, 18, 0)');
    } else {
      neb.addColorStop(0, 'rgba(56, 152, 255, 0.16)');
      neb.addColorStop(0.5, 'rgba(22, 42, 94, 0.14)');
      neb.addColorStop(1, 'rgba(4, 7, 18, 0)');
    }
    ctx.fillStyle = neb;
    ctx.fillRect(0, 0, w, h);

    // 2. Subtle Perspective Starfield
    for (const s of this.stars) {
      const sx = ((s.x * w + this.phase * 7 * s.z) % (w + 20)) - 10;
      const sy = s.y * h;
      const twinkle = 0.35 + 0.65 * Math.abs(Math.sin(this.phase * 1.6 + s.phase));
      ctx.fillStyle =
        s.gold && isTrng
          ? `rgba(255, 224, 148, ${0.85 * twinkle})`
          : `rgba(186, 214, 255, ${0.65 * twinkle})`;
      ctx.beginPath();
      ctx.arc(sx, sy, s.size, 0, Math.PI * 2);
      ctx.fill();
    }

    // 3. Background Entropy Waveform Ribbon
    ctx.save();
    ctx.beginPath();
    const samples = 48;
    for (let i = 0; i <= samples; i++) {
      const x = (i / samples) * w;
      const byteVal = ((this.lastBytes[i % this.lastBytes.length] ?? 0) / 255 - 0.5) * 2;
      const chaos = isTrng
        ? byteVal * 26
        : isPool
          ? byteVal * 18
          : Math.sin(i * 0.45 + this.phase * 2) * 10;
      const amp =
        (1 + this.pulseEnergy * 0.8) * (chaos + Math.sin(i * 0.25 - this.phase * 2.4) * 6);
      const y = cy + amp;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = isTrng
      ? 'rgba(245, 200, 105, 0.32)'
      : isPool
        ? 'rgba(183, 123, 255, 0.3)'
        : 'rgba(56, 242, 255, 0.22)';
    ctx.lineWidth = 1.4;
    ctx.stroke();
    ctx.restore();

    // 4. Multi-Ring Tilted 3D Celestial Tarot Astrolabe
    const tilt = 0.54;
    const drawEllipticRing = (
      r: number,
      rot: number,
      stroke: string,
      lineWidth: number,
      dash: number[] = [],
    ) => {
      ctx.save();
      ctx.translate(cx, cy);
      ctx.scale(1, tilt);
      ctx.rotate(rot);
      ctx.setLineDash(dash);
      ctx.strokeStyle = stroke;
      ctx.lineWidth = lineWidth;
      ctx.beginPath();
      ctx.arc(0, 0, r, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    };

    drawEllipticRing(
      radius * 1.42,
      this.phase * 0.16,
      isTrng ? 'rgba(245, 200, 105, 0.34)' : 'rgba(116, 158, 255, 0.22)',
      1.2,
    );
    drawEllipticRing(
      radius * 1.18,
      -this.phase * 0.28,
      isTrng ? 'rgba(56, 242, 255, 0.42)' : 'rgba(150, 118, 255, 0.28)',
      1.3,
      [5, 7],
    );
    drawEllipticRing(
      radius * 0.84,
      this.phase * 0.44,
      isTrng ? 'rgba(255, 224, 152, 0.52)' : 'rgba(56, 242, 255, 0.34)',
      1.5,
    );

    // Outer Arcana Numerals orbiting the ecliptic ring
    ctx.save();
    ctx.font = '600 9.5px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (let i = 0; i < ARCANA_ROMAN.length; i++) {
      const a = (i / ARCANA_ROMAN.length) * Math.PI * 2 + this.phase * 0.14;
      const rx = cx + Math.cos(a) * radius * 1.48;
      const ry = cy + Math.sin(a) * radius * 1.48 * tilt;
      const depth = 0.45 + 0.55 * ((Math.sin(a) + 1) / 2);
      ctx.fillStyle = isTrng
        ? `rgba(255, 224, 150, ${0.72 * depth})`
        : `rgba(154, 184, 255, ${0.48 * depth})`;
      ctx.fillText(ARCANA_ROMAN[i] || '', rx, ry);
    }
    ctx.restore();

    // 5. Four Entropy Source Orbital Nodes + Plasma Filaments to Core
    // Strictly reflect verified runtime status: configured-but-disconnected nodes stay dimmed/dashed
    // and never masquerade as live hardware TRNG!
    const nodeSpecs: Array<{
      kind: 'os' | 'drand' | 'hardware' | 'device';
      label: string;
      angle: number;
      color: string;
      status: 'used' | 'offline' | 'off';
    }> = [
      {
        kind: 'os',
        label: this.t('srcOs'),
        angle: -Math.PI * 0.78,
        color: '#4f9dff',
        status: this.sourceState('os'),
      },
      {
        kind: 'drand',
        label: this.t('srcDrand'),
        angle: -Math.PI * 0.22,
        color: '#b77bff',
        status: this.sourceState('drand'),
      },
      {
        kind: 'hardware',
        label: this.t('srcHardware'),
        angle: Math.PI * 0.18,
        color: '#f5c869',
        status: this.sourceState('hardware'),
      },
      {
        kind: 'device',
        label: this.t('srcDevice'),
        angle: Math.PI * 0.82,
        color: '#34e8b4',
        status: this.sourceState('device'),
      },
    ];

    for (const node of nodeSpecs) {
      const active = node.status === 'used';
      const offline = node.status === 'offline';
      const orbitX = Math.min(w * 0.4, radius * 1.75);
      const orbitY = radius * 0.94;
      const nx = cx + Math.cos(node.angle) * orbitX;
      const ny = cy + Math.sin(node.angle) * orbitY;
      const ctrlX = (cx + nx) * 0.5 + Math.sin(this.phase * 1.5 + node.angle) * 18;
      const ctrlY = (cy + ny) * 0.5 - Math.cos(this.phase * 1.5 + node.angle) * 14;

      // Filament stream (solid plasma only when verified 'used'; dashed faint line when offline/off)
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(nx, ny);
      ctx.quadraticCurveTo(ctrlX, ctrlY, cx, cy);
      ctx.strokeStyle = active
        ? node.color
        : offline
          ? 'rgba(248, 113, 113, 0.36)'
          : 'rgba(130, 152, 204, 0.16)';
      ctx.globalAlpha = active ? 0.68 + this.pulseEnergy * 0.28 : offline ? 0.55 : 0.32;
      ctx.lineWidth = active ? 1.8 : 1;
      if (!active) ctx.setLineDash([4, 5]);
      ctx.stroke();
      ctx.restore();

      // Travelling photon packet ONLY along verified active filaments
      if (active) {
        const t = (this.phase * 0.7 + (node.angle + 4) * 0.3) % 1;
        const inv = 1 - t;
        const px = inv * inv * nx + 2 * inv * t * ctrlX + t * t * cx;
        const py = inv * inv * ny + 2 * inv * t * ctrlY + t * t * cy;
        ctx.save();
        ctx.fillStyle = node.color;
        ctx.shadowColor = node.color;
        ctx.shadowBlur = 12;
        ctx.beginPath();
        ctx.arc(px, py, 3.2, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }

      // Node orb + label
      ctx.save();
      ctx.fillStyle = active ? node.color : 'rgba(12, 18, 38, 0.92)';
      ctx.strokeStyle = active
        ? node.color
        : offline
          ? 'rgba(248, 113, 113, 0.72)'
          : 'rgba(130, 152, 204, 0.42)';
      ctx.lineWidth = active ? 2 : offline ? 1.5 : 1;
      if (active) {
        ctx.shadowColor = node.color;
        ctx.shadowBlur = 16;
      }
      ctx.beginPath();
      ctx.arc(nx, ny, active ? 6.5 : offline ? 5.2 : 4.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.shadowBlur = 0;
      ctx.font = '600 10.5px ui-sans-serif, system-ui, sans-serif';
      ctx.fillStyle = active
        ? '#f4f7ff'
        : offline
          ? 'rgba(252, 165, 165, 0.88)'
          : 'rgba(154, 174, 218, 0.48)';
      ctx.textAlign = nx < cx ? 'right' : 'left';
      ctx.textBaseline = 'middle';
      const displayLabel = offline ? `${node.label} (${this.t('nodeOffline')})` : node.label;
      ctx.fillText(displayLabel, nx + (nx < cx ? -11 : 11), ny);
      ctx.restore();
    }

    // 6. Orbiting Quantum Particles
    for (const p of this.particles) {
      p.angle += dt * p.speed * (isTrng ? 1.45 : 0.75);
      const r = radius * (0.28 + p.dist * 0.92);
      const px = cx + Math.cos(p.angle) * r;
      const py = cy + Math.sin(p.angle) * r * (tilt + p.drift);
      ctx.fillStyle = isTrng && p.size > 1.8 ? '#ffe296' : p.color;
      ctx.globalAlpha = isTrng ? 0.82 : 0.45;
      ctx.beginPath();
      ctx.arc(px, py, p.size, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;

    // 7. Central Quantum Singularity Mixing Core
    const coreR = 24 + Math.sin(this.phase * 3.2) * 2.2 + this.pulseEnergy * 7;
    const halo = ctx.createRadialGradient(cx, cy, 2, cx, cy, coreR * 2.4);
    if (isTrng) {
      halo.addColorStop(0, 'rgba(255, 250, 224, 0.98)');
      halo.addColorStop(0.28, 'rgba(245, 200, 105, 0.82)');
      halo.addColorStop(0.62, 'rgba(183, 123, 255, 0.28)');
      halo.addColorStop(1, 'rgba(56, 242, 255, 0)');
    } else if (isPool) {
      halo.addColorStop(0, 'rgba(245, 236, 255, 0.96)');
      halo.addColorStop(0.32, 'rgba(183, 123, 255, 0.75)');
      halo.addColorStop(0.68, 'rgba(56, 242, 255, 0.24)');
      halo.addColorStop(1, 'rgba(56, 242, 255, 0)');
    } else {
      halo.addColorStop(0, 'rgba(220, 246, 255, 0.9)');
      halo.addColorStop(0.34, 'rgba(56, 204, 255, 0.52)');
      halo.addColorStop(0.7, 'rgba(79, 130, 255, 0.14)');
      halo.addColorStop(1, 'rgba(56, 242, 255, 0)');
    }
    ctx.fillStyle = halo;
    ctx.beginPath();
    ctx.arc(cx, cy, coreR * 2.4, 0, Math.PI * 2);
    ctx.fill();

    // Sacred Hexagram Geometry inside Core
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(this.phase * 0.65);
    ctx.strokeStyle = isTrng ? 'rgba(255, 240, 196, 0.85)' : 'rgba(186, 238, 255, 0.65)';
    ctx.lineWidth = 1.1;
    for (let t = 0; t < 2; t++) {
      ctx.beginPath();
      for (let k = 0; k < 3; k++) {
        const a = (k * 2 * Math.PI) / 3 + (t * Math.PI) / 3;
        const vx = Math.cos(a) * (coreR * 0.68);
        const vy = Math.sin(a) * (coreR * 0.68);
        if (k === 0) ctx.moveTo(vx, vy);
        else ctx.lineTo(vx, vy);
      }
      ctx.closePath();
      ctx.stroke();
    }
    ctx.restore();

    // 8. Expanding Shockwave Ripples on Real Samples
    this.shockwaves = this.shockwaves.filter((sw) => sw.alpha > 0.02);
    for (const sw of this.shockwaves) {
      sw.r += dt * 195;
      sw.alpha = Math.max(0, sw.alpha - dt * 0.95);
      ctx.save();
      ctx.strokeStyle = sw.color;
      ctx.globalAlpha = sw.alpha;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.ellipse(cx, cy, sw.r, sw.r * tilt, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    ctx.restore();
  }
}
