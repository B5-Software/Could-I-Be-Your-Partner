/* SPDX-License-Identifier: GPL-3.0-or-later; Copyright (c) 2026 B5-Software */

import { t } from './i18n';
import { motionEnabled } from './surfaces';

export interface TarotCardData {
  id?: number;
  cardIndex?: number;
  name?: string;
  nameEn?: string;
  arcana?: string;
  isReversed?: boolean;
  orientation?: string;
  meaningOfUpright?: string;
  meaningOfReversed?: string;
  entropySource?: string;
  icon?: string;
  position?: {
    name?: string;
    nameEn?: string;
    description?: string;
  };
}

export interface TarotSpreadPayload {
  spread?: {
    id?: string;
    name?: string;
    nameEn?: string;
    description?: string;
    cardCount?: number;
  };
  cards?: TarotCardData[];
}

export interface NormalizedTarotCard {
  id: number | null;
  name: string;
  nameEn: string;
  isReversed: boolean;
  meaning: string;
  meaningOfUpright: string;
  meaningOfReversed: string;
  entropySource: string;
  icon: string;
  positionName: string;
  positionNameEn: string;
  positionDesc: string;
  artworkSrc: string;
}

export interface NormalizedTarotDraw {
  title: string;
  titleEn: string;
  subtitle: string;
  entropySource: string;
  cards: NormalizedTarotCard[];
}

export interface LocalTarot3DGateInput {
  protocol: string;
  remoteConnected: boolean;
  noTarotBuild: boolean;
  tarotVisible: boolean;
  motionAllowed: boolean;
  hidden?: boolean;
}

export interface Tarot3DControllerOptions {
  getMountRoot: () => HTMLElement | null;
  getHeaderTarget?: () => HTMLElement | null;
  getLanguage?: () => string;
  isRemoteConnected: () => boolean;
  isTarotVisible: () => boolean;
}

interface Palette {
  primary: string;
  secondary: string;
  glow: string;
  rgb: string;
  badgeClass: string;
}

interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  alpha: number;
  life: number;
  maxLife: number;
  color: string;
  twinklePhase: number;
}

interface Shockwave {
  x: number;
  y: number;
  radius: number;
  maxRadius: number;
  alpha: number;
  color: string;
}

interface AmbientStar {
  x: number;
  y: number;
  z: number;
  size: number;
  phase: number;
  speed: number;
}

export function shouldRunLocalTarot3D(input: LocalTarot3DGateInput): boolean {
  return (
    input.protocol === 'file:' &&
    !input.remoteConnected &&
    !input.noTarotBuild &&
    input.tarotVisible &&
    input.motionAllowed &&
    !input.hidden
  );
}

export function resolveTarotArtworkSrc(card: TarotCardData): string {
  const raw = card.id ?? card.cardIndex;
  const num = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isInteger(num) || num < 0 || num >= 78) return '';
  return '../assets/tarot/' + String(num).padStart(2, '0') + '.webp';
}

export function normalizeTarotCard(card: TarotCardData): NormalizedTarotCard {
  const rawId = card.id ?? card.cardIndex;
  const parsedId = typeof rawId === 'number' ? rawId : Number(rawId);
  const id = Number.isInteger(parsedId) && parsedId >= 0 && parsedId < 78 ? parsedId : null;
  const isReversed = Boolean(card.isReversed || card.orientation === 'reversed');
  const meaningOfUpright = String(card.meaningOfUpright || '');
  const meaningOfReversed = String(card.meaningOfReversed || '');
  return {
    id,
    name: String(card.name || card.nameEn || 'Tarot'),
    nameEn: String(card.nameEn || card.name || 'Tarot'),
    isReversed,
    meaning: isReversed ? meaningOfReversed : meaningOfUpright,
    meaningOfUpright,
    meaningOfReversed,
    entropySource: String(card.entropySource || 'CSPRNG'),
    icon: sanitizeIconClass(card.icon),
    positionName: String(card.position?.name || ''),
    positionNameEn: String(card.position?.nameEn || card.position?.name || ''),
    positionDesc: String(card.position?.description || ''),
    artworkSrc: id !== null ? '../assets/tarot/' + String(id).padStart(2, '0') + '.webp' : '',
  };
}

export function normalizeTarotDraw(
  input: TarotCardData | TarotSpreadPayload | null | undefined,
): NormalizedTarotDraw | null {
  if (!input || typeof input !== 'object') return null;
  if ('cards' in input && Array.isArray(input.cards) && input.cards.length > 0) {
    const cards = input.cards.map(normalizeTarotCard);
    const spread = input.spread || {};
    return {
      title: String(spread.name || t('core.tarotdraw3d.3bd3d8bc')),
      titleEn: String(spread.nameEn || spread.name || 'Tarot Spread'),
      subtitle: String(spread.description || ''),
      entropySource: cards[0]?.entropySource || 'CSPRNG',
      cards,
    };
  }
  const single = input as TarotCardData;
  if (single.id === undefined && single.cardIndex === undefined && !single.name && !single.nameEn) {
    return null;
  }
  const card = normalizeTarotCard(single);
  return {
    title: t('ui.tui.tarot'),
    titleEn: 'Card of Destiny',
    subtitle: '',
    entropySource: card.entropySource,
    cards: [card],
  };
}

function sanitizeIconClass(icon: unknown): string {
  const value = String(icon || '').trim();
  return /^fa-[a-z0-9-]+$/i.test(value) ? value : 'fa-star';
}

function escapeHtml(value: string): string {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function getEntropyPalette(entropySource: string): Palette {
  const upper = String(entropySource || '').toUpperCase();
  if (upper.startsWith('TRNG')) {
    return {
      primary: '#38bdf8',
      secondary: '#fbbf24',
      glow: 'rgba(56, 189, 248, 0.55)',
      rgb: '56, 189, 248',
      badgeClass: 'is-trng',
    };
  }
  if (upper.includes('POOL')) {
    return {
      primary: '#c084fc',
      secondary: '#f59e0b',
      glow: 'rgba(192, 132, 252, 0.52)',
      rgb: '192, 132, 252',
      badgeClass: 'is-pool',
    };
  }
  return {
    primary: '#f59e0b',
    secondary: '#fde68a',
    glow: 'rgba(245, 158, 11, 0.5)',
    rgb: '245, 158, 11',
    badgeClass: 'is-csprng',
  };
}

interface TarotCopy {
  fateTitle: string;
  upright: string;
  reversed: string;
  shuffling: string;
  hintInteractive: string;
  hintInspect: string;
  dismiss: string;
  close: string;
  flipTip: string;
  trngTag: string;
  poolTag: string;
  csprngTag: string;
}

function getCopy(lang: string): TarotCopy {
  const lower = String(lang || 'zh-CN').toLowerCase();
  if (lower.startsWith('en')) {
    return {
      fateTitle: 'Card of Destiny',
      upright: 'Upright',
      reversed: 'Reversed',
      shuffling: 'Aligning Arcana…',
      hintInteractive: 'Move cursor to tilt · Click card to flip · Click backdrop to keep in chat',
      hintInspect: 'Move cursor to tilt · Click card to flip · Press Esc or click outside to close',
      dismiss: 'Keep in Chat',
      close: 'Close',
      flipTip: 'Click to inspect in 3D',
      trngTag: 'TRNG · Hardware Entropy',
      poolTag: 'Entropy Pool · Mixed',
      csprngTag: 'CSPRNG · Astral Draw',
    };
  }
  if (lower.startsWith('de')) {
    return {
      fateTitle: 'Schicksalskarte',
      upright: 'Aufrecht',
      reversed: 'Umgekehrt',
      shuffling: 'Arkana werden gemischt…',
      hintInteractive: 'Zum Neigen bewegen · Karte anklicken zum Wenden · Klick zum Ablegen',
      hintInspect: 'Zum Neigen bewegen · Karte anklicken zum Wenden · Esc zum Schließen',
      dismiss: 'Im Chat ablegen',
      close: 'Schließen',
      flipTip: 'Für 3D-Ansicht klicken',
      trngTag: 'TRNG · Hardware-Entropie',
      poolTag: 'Entropie-Pool',
      csprngTag: 'CSPRNG · Ziehung',
    };
  }
  return {
    fateTitle: t('ui.tui.tarot'),
    upright: t('panel.entropyObservatory.tarotUpright'),
    reversed: t('panel.entropyObservatory.tarotReversed'),
    shuffling: t('core.tarotdraw3d.3ce37bef'),
    hintInteractive: t('core.tarotdraw3d.a19cfdd5'),
    hintInspect: t('core.tarotdraw3d.13b1a685'),
    dismiss: t('core.tarotdraw3d.1e37c70f'),
    close: t('ui.common.close'),
    flipTip: t('core.tarotdraw3d.69240009'),
    trngTag: t('core.tarotdraw3d.ca8cf5cc'),
    poolTag: t('core.tarotdraw3d.39847e16'),
    csprngTag: t('core.tarotdraw3d.0cfb92d7'),
  };
}

function formatEntropyLabel(source: string, copy: TarotCopy): string {
  const upper = String(source || '').toUpperCase();
  if (upper.startsWith('TRNG')) return copy.trngTag;
  if (upper.includes('POOL')) return copy.poolTag;
  return copy.csprngTag;
}

let cardBackSvgCounter = 0;

export function buildCardBackSvg(): string {
  const uid = ++cardBackSvgCounter;
  const bgId = `t3d-bg-${uid}`;
  const goldId = `t3d-gold-${uid}`;
  return `<svg class="tarot3d-back-svg" viewBox="0 0 200 300" aria-hidden="true" focusable="false">
    <defs>
      <radialGradient id="${bgId}" cx="50%" cy="46%" r="68%">
        <stop offset="0%" stop-color="#241b4b"/>
        <stop offset="55%" stop-color="#120e29"/>
        <stop offset="100%" stop-color="#070614"/>
      </radialGradient>
      <linearGradient id="${goldId}" x1="0%" y1="0%" x2="100%" y2="100%">
        <stop offset="0%" stop-color="#fef3c7"/>
        <stop offset="45%" stop-color="#f59e0b"/>
        <stop offset="100%" stop-color="#b45309"/>
      </linearGradient>
    </defs>
    <rect x="0" y="0" width="200" height="300" rx="12" fill="url(#${bgId})"/>
    <rect x="8" y="8" width="184" height="284" rx="8" fill="none" stroke="url(#${goldId})" stroke-width="1.35" opacity="0.88"/>
    <rect x="14" y="14" width="172" height="272" rx="5" fill="none" stroke="url(#${goldId})" stroke-width="0.65" stroke-dasharray="3 3" opacity="0.6"/>
    <g stroke="url(#${goldId})" fill="none" opacity="0.34" stroke-width="0.6">
      <line x1="100" y1="22" x2="100" y2="278"/>
      <line x1="22" y1="150" x2="178" y2="150"/>
      <polygon points="100,32 164,150 100,268 36,150"/>
      <polygon points="100,56 146,150 100,244 54,150"/>
    </g>
    <g transform="translate(100 150)">
      <circle r="60" fill="none" stroke="url(#${goldId})" stroke-width="1.1" opacity="0.72"/>
      <circle r="52" fill="none" stroke="url(#${goldId})" stroke-width="0.65" stroke-dasharray="2 4" opacity="0.6"/>
      <circle r="34" fill="none" stroke="url(#${goldId})" stroke-width="0.9" opacity="0.75"/>
      <polygon points="0,-48 9,-13 44,0 9,13 0,48 -9,13 -44,0 -9,-13" fill="url(#${goldId})" opacity="0.22"/>
      <polygon points="0,-48 9,-13 44,0 9,13 0,48 -9,13 -44,0 -9,-13" fill="none" stroke="url(#${goldId})" stroke-width="1.15" opacity="0.92"/>
      <polygon points="0,-32 6,-8 28,0 6,8 0,32 -6,8 -28,0 -6,-8" transform="rotate(45)" fill="none" stroke="url(#${goldId})" stroke-width="0.9" opacity="0.78"/>
      <circle r="7" fill="url(#${goldId})" opacity="0.92"/>
      <circle r="3" fill="#0d0a1f"/>
    </g>
    <g fill="url(#${goldId})" opacity="0.88">
      <path d="M100 32 a10 10 0 1 0 0 20 a7.5 7.5 0 1 1 0 -20z"/>
      <path d="M100 268 a10 10 0 1 0 0 -20 a7.5 7.5 0 1 1 0 20z"/>
      <circle cx="24" cy="24" r="2.2"/>
      <circle cx="176" cy="24" r="2.2"/>
      <circle cx="24" cy="276" r="2.2"/>
      <circle cx="176" cy="276" r="2.2"/>
    </g>
  </svg>`;
}

class AstrolabeCanvas {
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D | null;
  private readonly palette: Palette;
  private readonly compact: boolean;
  private rafId: number | null = null;
  private width = 0;
  private height = 0;
  private startTime = performance.now();
  private particles: Particle[] = [];
  private shockwaves: Shockwave[] = [];
  private stars: AmbientStar[] = [];
  private disposed = false;

  constructor(canvas: HTMLCanvasElement, palette: Palette, compact = false) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.palette = palette;
    this.compact = compact;
    this.resize();
    this.seedStars();
    this.loop();
  }

  resize(): void {
    if (this.disposed) return;
    const rect = this.canvas.getBoundingClientRect();
    const w = Math.max(1, Math.round(rect.width));
    const h = Math.max(1, Math.round(rect.height));
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.width = w;
    this.height = h;
    this.canvas.width = Math.round(w * dpr);
    this.canvas.height = Math.round(h * dpr);
    if (this.ctx) {
      this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
  }

  private seedStars(): void {
    const count = this.compact ? 26 : 64;
    this.stars = [];
    for (let i = 0; i < count; i++) {
      this.stars.push({
        x: Math.random(),
        y: Math.random(),
        z: 0.35 + Math.random() * 0.65,
        size: 0.7 + Math.random() * 1.7,
        phase: Math.random() * Math.PI * 2,
        speed: 0.8 + Math.random() * 1.8,
      });
    }
  }

  burstAtClient(clientX: number, clientY: number, accentColor?: string): void {
    if (this.disposed) return;
    const rect = this.canvas.getBoundingClientRect();
    const x = clientX - rect.left;
    const y = clientY - rect.top;
    this.burstAtLocal(x, y, accentColor);
  }

  burstAtLocal(x: number, y: number, accentColor?: string): void {
    if (this.disposed) return;
    const mainColor = accentColor || this.palette.primary;
    this.shockwaves.push({
      x,
      y,
      radius: 10,
      maxRadius: this.compact ? 115 : 220,
      alpha: 0.88,
      color: mainColor,
    });
    const count = this.compact ? 22 : 38;
    for (let i = 0; i < count; i++) {
      const angle = (Math.PI * 2 * i) / count + (Math.random() - 0.5) * 0.25;
      const speed = (this.compact ? 1.4 : 2.1) + Math.random() * (this.compact ? 3.2 : 5.2);
      this.particles.push({
        x,
        y,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed - 0.35,
        size: 1.4 + Math.random() * 2.8,
        alpha: 1,
        life: 0,
        maxLife: 34 + Math.random() * 34,
        color: i % 3 === 0 ? this.palette.secondary : mainColor,
        twinklePhase: Math.random() * Math.PI * 2,
      });
    }
  }

  private loop = (): void => {
    if (this.disposed) return;
    this.draw((performance.now() - this.startTime) / 1000);
    this.rafId = requestAnimationFrame(this.loop);
  };

  private draw(t: number): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const w = this.width;
    const h = this.height;
    ctx.clearRect(0, 0, w, h);

    const cx = w * 0.5;
    const cy = h * (this.compact ? 0.44 : 0.48);
    const minDim = Math.min(w, h);

    // 1. Subtle radial nebula aura
    const auraRadius = minDim * (this.compact ? 0.55 : 0.46);
    const grad = ctx.createRadialGradient(cx, cy, 4, cx, cy, auraRadius);
    grad.addColorStop(0, `rgba(${this.palette.rgb}, ${this.compact ? 0.24 : 0.2})`);
    grad.addColorStop(0.5, `rgba(${this.palette.rgb}, 0.06)`);
    grad.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);

    // 2. Drifting depth stars
    for (const s of this.stars) {
      const sx = ((s.x + t * 0.008 * s.z) % 1) * w;
      const sy = ((s.y - t * 0.004 * s.z + 1) % 1) * h;
      const twinkle = 0.35 + 0.65 * (0.5 + 0.5 * Math.sin(t * s.speed + s.phase));
      ctx.fillStyle = `rgba(255, 248, 224, ${(twinkle * s.z * 0.75).toFixed(3)})`;
      ctx.beginPath();
      ctx.arc(sx, sy, s.size * s.z, 0, Math.PI * 2);
      ctx.fill();
    }

    // 3. 3D tilted rotating celestial astrolabe rings
    const baseR = minDim * (this.compact ? 0.36 : 0.34);
    this.drawTiltedRing(ctx, cx, cy, baseR, 0.58, t * 0.38, this.palette.primary, 0.36, 36);
    this.drawTiltedRing(
      ctx,
      cx,
      cy,
      baseR * 0.78,
      -0.44,
      -t * 0.54,
      this.palette.secondary,
      0.28,
      24,
    );
    if (!this.compact) {
      this.drawTiltedRing(
        ctx,
        cx,
        cy,
        baseR * 1.18,
        0.72,
        t * 0.21,
        this.palette.primary,
        0.18,
        48,
      );
    }

    // 4. Expanding shockwaves
    for (let i = this.shockwaves.length - 1; i >= 0; i--) {
      const sw = this.shockwaves[i];
      if (!sw) continue;
      sw.radius += (sw.maxRadius - sw.radius) * 0.11 + 1.8;
      sw.alpha *= 0.91;
      if (sw.alpha < 0.02 || sw.radius >= sw.maxRadius) {
        this.shockwaves.splice(i, 1);
        continue;
      }
      ctx.save();
      ctx.strokeStyle = sw.color;
      ctx.globalAlpha = sw.alpha;
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.arc(sw.x, sw.y, sw.radius, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    // 5. Gold/cyan stardust spark bursts
    for (let i = this.particles.length - 1; i >= 0; i--) {
      const p = this.particles[i];
      if (!p) continue;
      p.life += 1;
      p.x += p.vx;
      p.y += p.vy;
      p.vx *= 0.955;
      p.vy = p.vy * 0.955 + 0.03;
      const ratio = 1 - p.life / p.maxLife;
      if (ratio <= 0) {
        this.particles.splice(i, 1);
        continue;
      }
      const shimmer = 0.6 + 0.4 * Math.sin(p.life * 0.45 + p.twinklePhase);
      ctx.save();
      ctx.globalAlpha = Math.max(0, ratio * shimmer);
      ctx.fillStyle = p.color;
      ctx.shadowColor = p.color;
      ctx.shadowBlur = 8;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.size * (0.45 + 0.55 * ratio), 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
  }

  private drawTiltedRing(
    ctx: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    radius: number,
    tiltX: number,
    rotZ: number,
    color: string,
    alpha: number,
    ticks: number,
  ): void {
    const cosT = Math.cos(tiltX);
    const scaleY = Math.max(0.24, Math.abs(cosT));
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(rotZ * 0.25);
    ctx.scale(1, scaleY);
    ctx.strokeStyle = color;
    ctx.globalAlpha = alpha;
    ctx.lineWidth = 1.25;
    ctx.beginPath();
    ctx.arc(0, 0, radius, 0, Math.PI * 2);
    ctx.stroke();

    // Orbiting cardinal nodes & zodiac ticks
    for (let i = 0; i < ticks; i++) {
      const a = (Math.PI * 2 * i) / ticks + rotZ;
      const isMajor = i % 6 === 0;
      const inner = radius - (isMajor ? 9 : 4);
      ctx.beginPath();
      ctx.moveTo(Math.cos(a) * inner, Math.sin(a) * inner);
      ctx.lineTo(Math.cos(a) * radius, Math.sin(a) * radius);
      ctx.stroke();
      if (isMajor) {
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.arc(Math.cos(a) * radius, Math.sin(a) * radius, 2.4, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.restore();
  }

  dispose(): void {
    this.disposed = true;
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this.particles = [];
    this.shockwaves = [];
  }
}

function bindInteractiveTilt(
  cardEl: HTMLElement,
  tiltTarget: HTMLElement,
  maxTilt = 14,
): () => void {
  let active = false;
  const onMove = (e: PointerEvent): void => {
    const rect = cardEl.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const nx = (e.clientX - rect.left) / rect.width - 0.5;
    const ny = (e.clientY - rect.top) / rect.height - 0.5;
    const rx = (-ny * maxTilt * 2).toFixed(2);
    const ry = (nx * maxTilt * 2).toFixed(2);
    const gx = ((nx + 0.5) * 100).toFixed(1) + '%';
    const gy = ((ny + 0.5) * 100).toFixed(1) + '%';
    tiltTarget.style.setProperty('--t3d-rx', `${rx}deg`);
    tiltTarget.style.setProperty('--t3d-ry', `${ry}deg`);
    tiltTarget.style.setProperty('--t3d-gx', gx);
    tiltTarget.style.setProperty('--t3d-gy', gy);
    if (!active) {
      active = true;
      cardEl.classList.add('is-tilting');
    }
  };
  const onLeave = (): void => {
    active = false;
    cardEl.classList.remove('is-tilting');
    tiltTarget.style.setProperty('--t3d-rx', '0deg');
    tiltTarget.style.setProperty('--t3d-ry', '0deg');
    tiltTarget.style.setProperty('--t3d-gx', '50%');
    tiltTarget.style.setProperty('--t3d-gy', '35%');
  };
  cardEl.addEventListener('pointermove', onMove);
  cardEl.addEventListener('pointerleave', onLeave);
  cardEl.addEventListener('pointercancel', onLeave);
  return () => {
    cardEl.removeEventListener('pointermove', onMove);
    cardEl.removeEventListener('pointerleave', onLeave);
    cardEl.removeEventListener('pointercancel', onLeave);
  };
}

export class TarotDraw3DController {
  private readonly options: Tarot3DControllerOptions;
  private activeStageCleanup: (() => void) | null = null;
  private activeFateCleanup: (() => void) | null = null;

  constructor(options: Tarot3DControllerOptions) {
    this.options = options;
  }

  isEnabled(): boolean {
    const win = window as unknown as { NO_TAROT_BUILD?: boolean };
    const noTarotBuild =
      win.NO_TAROT_BUILD === true || document.body.classList.contains('no-tarot');
    return shouldRunLocalTarot3D({
      protocol: window.location.protocol,
      remoteConnected: Boolean(this.options.isRemoteConnected()),
      noTarotBuild,
      tarotVisible: Boolean(this.options.isTarotVisible()),
      motionAllowed: motionEnabled(),
      hidden: document.visibilityState === 'hidden',
    });
  }

  dismissAll(): void {
    this.activeStageCleanup?.();
    this.activeStageCleanup = null;
    this.activeFateCleanup?.();
    this.activeFateCleanup = null;
  }

  /**
   * Non-blocking floating 3D Fate Card summon for automatic session tarot draw.
   * Flips smoothly in 3D with a miniature astrolabe & stardust burst, lets the user
   * hover or click to open full 3D inspection, and glides up toward #agent-tarot.
   */
  playFateCardDraw(cardInput: TarotCardData): boolean {
    if (!this.isEnabled()) return false;
    const normalized = normalizeTarotDraw(cardInput);
    const card = normalized?.cards[0];
    if (!card) return false;
    const root = this.options.getMountRoot();
    if (!root) return false;

    this.activeFateCleanup?.();
    this.activeFateCleanup = null;

    const lang = this.options.getLanguage?.() || 'zh-CN';
    const isZh = lang.toLowerCase().startsWith('zh');
    const copy = getCopy(lang);
    const palette = getEntropyPalette(card.entropySource);
    const displayName = isZh ? card.name : card.nameEn;
    const subName = isZh && card.nameEn !== card.name ? card.nameEn : '';
    const orientText = card.isReversed ? copy.reversed : copy.upright;

    const host = document.createElement('div');
    host.className = 'tarot3d-fate-float';
    host.setAttribute('role', 'status');
    host.setAttribute('aria-live', 'polite');
    host.style.setProperty('--t3d-accent', palette.primary);
    host.style.setProperty('--t3d-accent-rgb', palette.rgb);
    host.style.setProperty('--t3d-secondary', palette.secondary);

    host.innerHTML = `
      <canvas class="tarot3d-fate-canvas" aria-hidden="true"></canvas>
      <div class="tarot3d-fate-shell" tabindex="0" role="button" title="${escapeHtml(copy.flipTip)}">
        <div class="tarot3d-fate-card-scene">
          <div class="tarot3d-card-tilt">
            <div class="tarot3d-card-flipper is-facedown">
              <div class="tarot3d-face tarot3d-face-back">${buildCardBackSvg()}</div>
              <div class="tarot3d-face tarot3d-face-front${card.isReversed ? ' is-reversed' : ''}">
                ${
                  card.artworkSrc
                    ? `<img class="tarot3d-artwork" src="${escapeHtml(card.artworkSrc)}" alt="${escapeHtml(displayName)}" decoding="async">`
                    : `<div class="tarot3d-artwork-fallback"><i class="fa-solid ${escapeHtml(card.icon)}"></i></div>`
                }
                <div class="tarot3d-foil"></div>
                <div class="tarot3d-front-frame"></div>
              </div>
            </div>
          </div>
        </div>
        <div class="tarot3d-fate-meta">
          <div class="tarot3d-fate-kicker">
            <span>${escapeHtml(copy.fateTitle)}</span>
            <span class="tarot3d-entropy-pill ${palette.badgeClass}">${escapeHtml(formatEntropyLabel(card.entropySource, copy))}</span>
          </div>
          <div class="tarot3d-fate-title">
            <strong>${escapeHtml(displayName)}</strong>
            <span class="tarot3d-orient-pill${card.isReversed ? ' is-reversed' : ''}">${escapeHtml(orientText)}</span>
          </div>
          ${subName ? `<div class="tarot3d-fate-en">${escapeHtml(subName)}</div>` : ''}
          ${card.meaning ? `<div class="tarot3d-fate-meaning">${escapeHtml(card.meaning)}</div>` : ''}
        </div>
        <button type="button" class="tarot3d-fate-close" aria-label="${escapeHtml(copy.close)}">&times;</button>
      </div>
    `;

    root.appendChild(host);

    const canvasEl = host.querySelector<HTMLCanvasElement>('.tarot3d-fate-canvas');
    const shell = host.querySelector<HTMLElement>('.tarot3d-fate-shell');
    const tiltEl = host.querySelector<HTMLElement>('.tarot3d-card-tilt');
    const flipper = host.querySelector<HTMLElement>('.tarot3d-card-flipper');
    const closeBtn = host.querySelector<HTMLButtonElement>('.tarot3d-fate-close');

    const astrolabe = canvasEl ? new AstrolabeCanvas(canvasEl, palette, true) : null;
    const timers: number[] = [];
    let hovered = false;
    let dismissed = false;
    let dismissTimer: number | null = null;

    const untilt = shell && tiltEl ? bindInteractiveTilt(shell, tiltEl, 12) : () => {};

    const cleanup = (): void => {
      if (dismissed) return;
      dismissed = true;
      timers.forEach((id) => window.clearTimeout(id));
      if (dismissTimer !== null) window.clearTimeout(dismissTimer);
      untilt();
      astrolabe?.dispose();
      host.remove();
      if (this.activeFateCleanup === cleanup) this.activeFateCleanup = null;
    };

    const glideOut = (): void => {
      if (dismissed) return;
      if (dismissTimer !== null) {
        window.clearTimeout(dismissTimer);
        dismissTimer = null;
      }
      host.classList.add('is-leaving');
      const headerChip = this.options.getHeaderTarget?.();
      if (headerChip) {
        headerChip.classList.remove('tarot3d-chip-pulse');
        void headerChip.offsetWidth;
        headerChip.classList.add('tarot3d-chip-pulse');
      }
      timers.push(window.setTimeout(cleanup, 460));
    };

    const scheduleAutoDismiss = (delayMs: number): void => {
      if (dismissTimer !== null) window.clearTimeout(dismissTimer);
      dismissTimer = window.setTimeout(() => {
        if (!hovered) glideOut();
      }, delayMs);
    };

    if (shell) {
      shell.addEventListener('pointerenter', () => {
        hovered = true;
        if (dismissTimer !== null) {
          window.clearTimeout(dismissTimer);
          dismissTimer = null;
        }
      });
      shell.addEventListener('pointerleave', () => {
        hovered = false;
        scheduleAutoDismiss(1800);
      });
      shell.addEventListener('click', (e) => {
        if ((e.target as HTMLElement | null)?.closest('.tarot3d-fate-close')) return;
        cleanup();
        this.inspectCards(cardInput);
      });
      shell.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          cleanup();
          this.inspectCards(cardInput);
        }
      });
    }
    closeBtn?.addEventListener('click', (e) => {
      e.stopPropagation();
      glideOut();
    });

    // Entrance -> 3D flip -> apex burst -> auto glide-out
    requestAnimationFrame(() => {
      if (dismissed) return;
      host.classList.add('is-visible');
      timers.push(
        window.setTimeout(() => {
          if (dismissed) return;
          flipper?.classList.remove('is-facedown');
          flipper?.classList.add('is-revealed');
          timers.push(
            window.setTimeout(() => {
              if (dismissed || !astrolabe || !flipper) return;
              const r = flipper.getBoundingClientRect();
              astrolabe.burstAtClient(
                r.left + r.width * 0.5,
                r.top + r.height * 0.5,
                card.isReversed ? '#f472b6' : palette.primary,
              );
            }, 220),
          );
        }, 360),
      );
      scheduleAutoDismiss(4200);
    });

    this.activeFateCleanup = cleanup;
    return true;
  }

  /**
   * Full cinematic 3D Tarot Spread Draw Ritual inside #page-chat
   * (for explicit getTarot tool calls — single card or multi-card spreads).
   */
  playSpreadDraw(tarotInput: TarotCardData | TarotSpreadPayload): boolean {
    return this.openStage(tarotInput, { ritual: true });
  }

  /**
   * Interactive 3D inspection stage (skips shuffle, no auto-dismiss).
   * Used when clicking a tarot card in chat or clicking the #agent-tarot header badge.
   */
  inspectCards(tarotInput: TarotCardData | TarotSpreadPayload): boolean {
    return this.openStage(tarotInput, { ritual: false });
  }

  private openStage(
    tarotInput: TarotCardData | TarotSpreadPayload,
    mode: { ritual: boolean },
  ): boolean {
    if (!this.isEnabled()) return false;
    const draw = normalizeTarotDraw(tarotInput);
    if (!draw || draw.cards.length === 0) return false;
    const root = this.options.getMountRoot();
    if (!root) return false;

    this.dismissAll();

    const lang = this.options.getLanguage?.() || 'zh-CN';
    const isZh = lang.toLowerCase().startsWith('zh');
    const copy = getCopy(lang);
    const palette = getEntropyPalette(draw.entropySource);
    const title = isZh ? draw.title : draw.titleEn;
    const cardCount = draw.cards.length;
    const densityClass =
      cardCount === 1
        ? 'is-single'
        : cardCount <= 3
          ? 'is-trio'
          : cardCount <= 5
            ? 'is-medium'
            : 'is-grand';

    const stage = document.createElement('div');
    stage.className = `tarot3d-stage ${densityClass}${mode.ritual ? ' is-ritual' : ' is-inspect'}`;
    stage.setAttribute('role', 'dialog');
    stage.setAttribute('aria-modal', 'false');
    stage.setAttribute('aria-label', title);
    stage.style.setProperty('--t3d-accent', palette.primary);
    stage.style.setProperty('--t3d-accent-rgb', palette.rgb);
    stage.style.setProperty('--t3d-secondary', palette.secondary);

    const shuffleFanHtml = mode.ritual
      ? `<div class="tarot3d-shuffle-fan" aria-hidden="true">${Array.from({ length: 7 }, (_, i) => {
          const offset = i - 3;
          return `<div class="tarot3d-fan-card" style="--fan-i:${i};--fan-off:${offset}">${buildCardBackSvg()}</div>`;
        }).join('')}</div>`
      : '';

    const cardsHtml = draw.cards
      .map((c, idx) => {
        const displayName = isZh ? c.name : c.nameEn;
        const subName = isZh && c.nameEn !== c.name ? c.nameEn : '';
        const orientText = c.isReversed ? copy.reversed : copy.upright;
        const posLabel = isZh ? c.positionName : c.positionNameEn;
        const arcOffset = idx - (cardCount - 1) / 2;
        const arcAngle = cardCount <= 5 ? arcOffset * 3.6 : 0;
        const arcLift = cardCount <= 5 ? Math.abs(arcOffset) * 8 : 0;
        return `
          <div class="tarot3d-slot${mode.ritual ? ' is-pending' : ' is-settled'}" data-card-index="${idx}" style="--slot-angle:${arcAngle.toFixed(2)}deg;--slot-lift:${arcLift.toFixed(1)}px">
            ${posLabel ? `<div class="tarot3d-slot-pos">${escapeHtml(posLabel)}</div>` : ''}
            <div class="tarot3d-card-shell" tabindex="0" role="button" aria-label="${escapeHtml(`${displayName} (${orientText})`)}">
              <div class="tarot3d-card-tilt">
                <div class="tarot3d-card-flipper${mode.ritual ? ' is-facedown' : ' is-revealed'}">
                  <div class="tarot3d-face tarot3d-face-back">${buildCardBackSvg()}</div>
                  <div class="tarot3d-face tarot3d-face-front${c.isReversed ? ' is-reversed' : ''}">
                    ${
                      c.artworkSrc
                        ? `<img class="tarot3d-artwork" src="${escapeHtml(c.artworkSrc)}" alt="${escapeHtml(displayName)}" decoding="async">`
                        : `<div class="tarot3d-artwork-fallback"><i class="fa-solid ${escapeHtml(c.icon)}"></i></div>`
                    }
                    <div class="tarot3d-foil"></div>
                    <div class="tarot3d-front-frame"></div>
                  </div>
                </div>
              </div>
            </div>
            <div class="tarot3d-slot-caption">
              <div class="tarot3d-slot-name">
                <span>${escapeHtml(displayName)}</span>
                <span class="tarot3d-orient-pill${c.isReversed ? ' is-reversed' : ''}">${escapeHtml(orientText)}</span>
              </div>
              ${subName ? `<div class="tarot3d-slot-en">${escapeHtml(subName)}</div>` : ''}
              ${c.meaning ? `<div class="tarot3d-slot-meaning">${escapeHtml(c.meaning)}</div>` : ''}
            </div>
          </div>
        `;
      })
      .join('');

    stage.innerHTML = `
      <canvas class="tarot3d-canvas" aria-hidden="true"></canvas>
      <div class="tarot3d-backdrop"></div>
      <div class="tarot3d-content">
        <header class="tarot3d-header">
          <div class="tarot3d-title-wrap">
            <span class="tarot3d-entropy-pill ${palette.badgeClass}">${escapeHtml(formatEntropyLabel(draw.entropySource, copy))}</span>
            <h3 class="tarot3d-title">${escapeHtml(title)}</h3>
            ${draw.subtitle ? `<p class="tarot3d-subtitle">${escapeHtml(draw.subtitle)}</p>` : ''}
          </div>
          <button type="button" class="tarot3d-dismiss-btn">${escapeHtml(mode.ritual ? copy.dismiss : copy.close)}</button>
        </header>
        <div class="tarot3d-arena">
          ${shuffleFanHtml}
          <div class="tarot3d-cards-grid">${cardsHtml}</div>
        </div>
        <footer class="tarot3d-footer">
          <div class="tarot3d-hint">${escapeHtml(mode.ritual ? copy.shuffling : copy.hintInspect)}</div>
          ${mode.ritual ? '<div class="tarot3d-progress"><div class="tarot3d-progress-bar"></div></div>' : ''}
        </footer>
      </div>
    `;

    root.appendChild(stage);

    const canvasEl = stage.querySelector<HTMLCanvasElement>('.tarot3d-canvas');
    const astrolabe = canvasEl ? new AstrolabeCanvas(canvasEl, palette, false) : null;
    const timers: number[] = [];
    const cleanups: Array<() => void> = [];
    let closed = false;
    let hovered = false;
    let autoDismissTimer: number | null = null;

    const resizeObserver =
      typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => astrolabe?.resize()) : null;
    if (resizeObserver) resizeObserver.observe(stage);

    const cleanup = (): void => {
      if (closed) return;
      closed = true;
      timers.forEach((id) => window.clearTimeout(id));
      if (autoDismissTimer !== null) window.clearTimeout(autoDismissTimer);
      cleanups.forEach((fn) => fn());
      resizeObserver?.disconnect();
      astrolabe?.dispose();
      document.removeEventListener('keydown', onKeyDown);
      stage.remove();
      if (this.activeStageCleanup === cleanup) this.activeStageCleanup = null;
    };

    const closeGracefully = (): void => {
      if (closed) return;
      if (autoDismissTimer !== null) {
        window.clearTimeout(autoDismissTimer);
        autoDismissTimer = null;
      }
      stage.classList.add('is-leaving');
      timers.push(window.setTimeout(cleanup, 360));
    };

    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.preventDefault();
        closeGracefully();
      }
    };
    document.addEventListener('keydown', onKeyDown);

    // Backdrop & button close
    stage.querySelector('.tarot3d-backdrop')?.addEventListener('click', closeGracefully);
    stage.querySelector('.tarot3d-dismiss-btn')?.addEventListener('click', closeGracefully);
    stage.querySelector('.tarot3d-content')?.addEventListener('click', (e) => {
      if (
        e.target === e.currentTarget ||
        (e.target as HTMLElement | null)?.classList.contains('tarot3d-arena') ||
        (e.target as HTMLElement | null)?.classList.contains('tarot3d-cards-grid')
      ) {
        closeGracefully();
      }
    });

    // Interactive tilt + click-to-flip on every card
    const slots = Array.from(stage.querySelectorAll<HTMLElement>('.tarot3d-slot'));
    const arena = stage.querySelector<HTMLElement>('.tarot3d-cards-grid');
    const progressBar = stage.querySelector<HTMLElement>('.tarot3d-progress-bar');

    const startAutoDismiss = (ms: number): void => {
      if (!mode.ritual || closed) return;
      if (autoDismissTimer !== null) window.clearTimeout(autoDismissTimer);
      if (progressBar) {
        progressBar.style.transition = 'none';
        progressBar.style.transform = 'scaleX(1)';
        void progressBar.offsetWidth;
        progressBar.style.transition = `transform ${ms}ms linear`;
        progressBar.style.transform = 'scaleX(0)';
      }
      autoDismissTimer = window.setTimeout(() => {
        if (!hovered) closeGracefully();
      }, ms);
    };

    const pauseAutoDismiss = (): void => {
      if (!mode.ritual) return;
      hovered = true;
      if (autoDismissTimer !== null) {
        window.clearTimeout(autoDismissTimer);
        autoDismissTimer = null;
      }
      if (progressBar) {
        const computed = getComputedStyle(progressBar).transform;
        progressBar.style.transition = 'none';
        progressBar.style.transform = computed;
      }
    };

    const resumeAutoDismiss = (): void => {
      if (!mode.ritual || closed) return;
      hovered = false;
      startAutoDismiss(2200);
    };

    if (arena && mode.ritual) {
      arena.addEventListener('pointerenter', pauseAutoDismiss);
      arena.addEventListener('pointerleave', resumeAutoDismiss);
    }

    slots.forEach((slot, idx) => {
      const cardShell = slot.querySelector<HTMLElement>('.tarot3d-card-shell');
      const tiltEl = slot.querySelector<HTMLElement>('.tarot3d-card-tilt');
      const flipper = slot.querySelector<HTMLElement>('.tarot3d-card-flipper');
      if (!cardShell || !tiltEl || !flipper) return;
      cleanups.push(bindInteractiveTilt(cardShell, tiltEl, cardCount > 5 ? 12 : 16));
      const toggleFlip = (): void => {
        const flippedBack = flipper.classList.toggle('is-facedown');
        flipper.classList.toggle('is-revealed', !flippedBack);
        if (!flippedBack && astrolabe) {
          const rect = cardShell.getBoundingClientRect();
          const c = draw.cards[idx];
          astrolabe.burstAtClient(
            rect.left + rect.width * 0.5,
            rect.top + rect.height * 0.5,
            c?.isReversed ? '#f472b6' : palette.primary,
          );
        }
      };
      cardShell.addEventListener('click', (e) => {
        e.stopPropagation();
        toggleFlip();
      });
      cardShell.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          toggleFlip();
        }
      });
    });

    // Choreography
    requestAnimationFrame(() => {
      if (closed) return;
      stage.classList.add('is-visible');

      if (!mode.ritual) {
        // Immediate gentle burst in inspect mode
        timers.push(
          window.setTimeout(() => {
            if (closed || !astrolabe) return;
            const rect = stage.getBoundingClientRect();
            astrolabe.burstAtLocal(rect.width * 0.5, rect.height * 0.46, palette.primary);
          }, 120),
        );
        return;
      }

      const fanEl = stage.querySelector<HTMLElement>('.tarot3d-shuffle-fan');
      const hintEl = stage.querySelector<HTMLElement>('.tarot3d-hint');

      // Step 1: Fan open & riffle
      timers.push(
        window.setTimeout(() => {
          if (closed) return;
          fanEl?.classList.add('is-fanned');
        }, 40),
      );
      timers.push(
        window.setTimeout(() => {
          if (closed) return;
          fanEl?.classList.add('is-converging');
          if (astrolabe) {
            const rect = stage.getBoundingClientRect();
            astrolabe.burstAtLocal(rect.width * 0.5, rect.height * 0.48, palette.secondary);
          }
        }, 560),
      );

      // Step 2: Deal cards into 3D arc & staggered flip reveal
      const stagger = cardCount > 5 ? 115 : 175;
      const dealStart = 720;

      timers.push(
        window.setTimeout(() => {
          if (closed) return;
          fanEl?.classList.add('is-gone');
          if (hintEl) hintEl.textContent = copy.hintInteractive;
          slots.forEach((slot, idx) => {
            timers.push(
              window.setTimeout(() => {
                if (closed) return;
                slot.classList.remove('is-pending');
                slot.classList.add('is-dealt');
                const flipper = slot.querySelector<HTMLElement>('.tarot3d-card-flipper');
                timers.push(
                  window.setTimeout(() => {
                    if (closed || !flipper) return;
                    flipper.classList.remove('is-facedown');
                    flipper.classList.add('is-revealed');
                    slot.classList.add('is-settled');
                    timers.push(
                      window.setTimeout(() => {
                        if (closed || !astrolabe) return;
                        const rect = flipper.getBoundingClientRect();
                        const card = draw.cards[idx];
                        astrolabe.burstAtClient(
                          rect.left + rect.width * 0.5,
                          rect.top + rect.height * 0.5,
                          card?.isReversed ? '#f472b6' : palette.primary,
                        );
                      }, 220),
                    );
                  }, 210),
                );
              }, idx * stagger),
            );
          });
        }, dealStart),
      );

      const revealCompleteMs = dealStart + cardCount * stagger + 680;
      const holdMs = cardCount === 1 ? 3200 : Math.min(5400, 3200 + cardCount * 380);
      timers.push(
        window.setTimeout(() => {
          if (!closed && !hovered) startAutoDismiss(holdMs);
        }, revealCompleteMs),
      );
    });

    this.activeStageCleanup = cleanup;
    return true;
  }

  /**
   * Enhances tarot cards inside a chat bubble with local-only 3D flip-in entrance,
   * live hover 3D parallax + holographic glare, and click-to-inspect in the 3D stage.
   * No-op in WebUI / Remote mode.
   */
  enhanceChatSpread(
    container: HTMLElement,
    tarotInput: TarotCardData | TarotSpreadPayload,
    options?: { animateEntrance?: boolean },
  ): boolean {
    if (!this.isEnabled()) return false;
    const draw = normalizeTarotDraw(tarotInput);
    if (!draw || draw.cards.length === 0) return false;
    const lang = this.options.getLanguage?.() || 'zh-CN';
    const copy = getCopy(lang);
    const palette = getEntropyPalette(draw.entropySource);

    const cardEls = Array.from(container.querySelectorAll<HTMLElement>('.tarot-spread-card'));
    if (cardEls.length === 0) return false;

    container.classList.add('tarot3d-chat-enhanced');
    container.style.setProperty('--t3d-accent', palette.primary);
    container.style.setProperty('--t3d-accent-rgb', palette.rgb);

    const animate = options?.animateEntrance !== false;

    cardEls.forEach((cardEl, idx) => {
      const cardData = draw.cards[idx];
      if (!cardData) return;
      cardEl.classList.add('tarot3d-chat-card');
      cardEl.title = copy.flipTip;

      const artBox = cardEl.querySelector<HTMLElement>('.card-artwork');
      if (artBox && !artBox.querySelector('.tarot3d-inline-flipper')) {
        const img = artBox.querySelector('img');
        const imgHtml = img
          ? img.outerHTML
          : `<div class="tarot3d-artwork-fallback"><i class="fa-solid ${escapeHtml(cardData.icon)}"></i></div>`;
        artBox.classList.add('tarot3d-inline-scene');
        artBox.innerHTML = `
          <div class="tarot3d-inline-flipper${animate ? ' is-facedown' : ' is-revealed'}">
            <div class="tarot3d-face tarot3d-face-back">${buildCardBackSvg()}</div>
            <div class="tarot3d-face tarot3d-face-front${cardData.isReversed ? ' is-reversed' : ''}">
              ${imgHtml}
              <div class="tarot3d-foil"></div>
            </div>
          </div>
        `;
        const flipper = artBox.querySelector<HTMLElement>('.tarot3d-inline-flipper');
        if (animate && flipper) {
          window.setTimeout(
            () => {
              flipper.classList.remove('is-facedown');
              flipper.classList.add('is-revealed');
            },
            180 + idx * 140,
          );
        }
      }

      bindInteractiveTilt(cardEl, cardEl, 10);
      cardEl.addEventListener('click', () => {
        if (!this.isEnabled()) return;
        this.inspectCards({
          spread: {
            name: cardData.positionName || draw.title,
            nameEn: cardData.positionNameEn || draw.titleEn,
            description: cardData.positionDesc || draw.subtitle,
            cardCount: 1,
          },
          cards: [
            {
              id: cardData.id ?? undefined,
              name: cardData.name,
              nameEn: cardData.nameEn,
              isReversed: cardData.isReversed,
              meaningOfUpright: cardData.meaningOfUpright,
              meaningOfReversed: cardData.meaningOfReversed,
              entropySource: cardData.entropySource,
              icon: cardData.icon,
              position: cardData.positionName
                ? {
                    name: cardData.positionName,
                    nameEn: cardData.positionNameEn,
                    description: cardData.positionDesc,
                  }
                : undefined,
            },
          ],
        });
      });
    });

    return true;
  }
}
