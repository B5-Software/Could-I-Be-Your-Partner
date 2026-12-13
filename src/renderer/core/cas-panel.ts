/* SPDX-License-Identifier: GPL-3.0-or-later; Copyright (c) 2026 B5-Software */
import { parse, evaluateReal, diff } from '../../shared/cas';

type CasHistoryEntry = {
  id: string;
  input: string;
  ok: boolean;
  exact?: string;
  latex?: string;
  numeric?: number | string | Record<string, number> | null;
  steps?: string[];
  error?: string;
  kind?: string;
};

type CasSceneObject = {
  id: string;
  kind: string;
  label: string;
  expr: string;
  exprX?: string;
  exprY?: string;
  exprZ?: string;
  varName?: string;
  tMin?: number;
  tMax?: number;
  a?: number | null;
  b?: number | null;
  x0?: number | null;
  points?: number[] | number[][] | null;
  center?: number[] | null;
  radius?: number | null;
  color: string;
  visible: boolean;
  dashed?: boolean;
  lineWidth?: number;
  fillAlpha?: number;
};

type CasSlider = {
  name: string;
  value: number;
  min: number;
  max: number;
  step: number;
};

type CasSnapshot = {
  vars: Record<string, string>;
  funcs: Record<string, { params: string[]; body: string }>;
  history: CasHistoryEntry[];
  objects: CasSceneObject[];
  sliders: CasSlider[];
  viewport2d: { xMin: number; xMax: number; yMin: number; yMax: number };
  viewport3d: {
    xMin: number;
    xMax: number;
    yMin: number;
    yMax: number;
    yaw: number;
    pitch: number;
  };
};

type CasTab = 'notebook' | '2d' | '3d';

type CasApi = {
  casEval?: (expr: string, opts?: Record<string, unknown>) => Promise<CasHistoryEntry>;
  casPlot?: (spec: Record<string, unknown>) => Promise<{ ok: boolean; error?: string }>;
  casSlider?: (slider: CasSlider) => Promise<{ ok: boolean }>;
  casScene?: (
    action: string,
    payload?: Record<string, unknown>,
  ) => Promise<{ ok: boolean; snapshot?: CasSnapshot; error?: string }>;
  onCasState?: (
    cb: (payload: {
      action: string;
      snapshot: CasSnapshot;
      openPanel?: boolean;
      tab?: CasTab;
    }) => void,
  ) => void;
};

const esc = (v: unknown) =>
  String(v ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!,
  );

function renderKatexHtml(latex: string, fallback: string): string {
  const katex = (
    window as unknown as { katex?: { renderToString: (s: string, o?: object) => string } }
  ).katex;
  if (katex && latex) {
    try {
      return katex.renderToString(latex, { throwOnError: false, displayMode: false });
    } catch {
      /* fallback */
    }
  }
  return `<code>${esc(fallback)}</code>`;
}

export class CasPanel {
  private readonly root = document.getElementById('cas-root');
  private readonly panel = document.getElementById('cas-panel');
  private activeTab: CasTab = 'notebook';
  private snapshot: CasSnapshot = {
    vars: {},
    funcs: {},
    history: [],
    objects: [],
    sliders: [],
    viewport2d: { xMin: -10, xMax: 10, yMin: -6.5, yMax: 6.5 },
    viewport3d: { xMin: -5, xMax: 5, yMin: -5, yMax: 5, yaw: 0.65, pitch: 0.55 },
  };
  private canvas2d: HTMLCanvasElement | null = null;
  private canvas3d: HTMLCanvasElement | null = null;
  private hoverCoord = '';
  private dragging = false;
  private dragStart = { x: 0, y: 0, vp2d: { ...this.snapshot.viewport2d }, yaw: 0.65, pitch: 0.55 };

  constructor(private readonly api: CasApi) {
    if (!this.root) return;
    document.getElementById('btn-close-cas')?.addEventListener('click', () => {
      const setOpen = (
        window as unknown as { setAppPanelOpen?: (id: string, open: boolean) => void }
      ).setAppPanelOpen;
      if (setOpen) setOpen('cas-panel', false);
      else this.panel?.classList.add('hidden');
    });
    this.api.onCasState?.((payload) => {
      if (payload?.snapshot) this.snapshot = payload.snapshot;
      if (payload?.tab) this.activeTab = payload.tab;
      if (payload?.openPanel) this.openPanel();
      this.render();
    });
    (window as unknown as { __casPanel?: CasPanel }).__casPanel = this;
    window.addEventListener('cibyp:appearance-changed', () => this.redrawCanvases());
    this.render();
    void this.syncFromBackend();
  }

  open(tab?: CasTab): void {
    this.openPanel(tab);
  }

  openPanel(tab?: CasTab): void {
    if (tab) this.activeTab = tab;
    const setOpen = (window as unknown as { setAppPanelOpen?: (id: string, open: boolean) => void })
      .setAppPanelOpen;
    if (setOpen) setOpen('cas-panel', true);
    else this.panel?.classList.remove('hidden');
    this.render();
    requestAnimationFrame(() => this.redrawCanvases());
  }

  async syncFromBackend(): Promise<void> {
    if (!this.api.casScene) return;
    try {
      const res = await this.api.casScene('get');
      if (res?.ok && res.snapshot) {
        this.snapshot = res.snapshot;
        this.render();
      }
    } catch {
      /* ignore */
    }
  }

  capturePngBase64(preferredView?: string): string | null {
    const view = preferredView || (this.activeTab === '3d' ? '3d' : '2d');
    if (view === '3d' && this.canvas3d) {
      this.draw3d();
      return this.canvas3d.toDataURL('image/png').replace(/^data:image\/png;base64,/, '');
    }
    if (this.canvas2d) {
      this.draw2d();
      return this.canvas2d.toDataURL('image/png').replace(/^data:image\/png;base64,/, '');
    }
    return null;
  }

  private getScope(): Record<string, number> {
    const scope: Record<string, number> = {};
    for (const sl of this.snapshot.sliders) scope[sl.name] = sl.value;
    for (const [k, expr] of Object.entries(this.snapshot.vars || {})) {
      try {
        const v = evaluateReal(parse(expr), scope);
        if (Number.isFinite(v)) scope[k] = v;
      } catch {
        /* ignore */
      }
    }
    return scope;
  }

  private render(): void {
    if (!this.root) return;
    const t = this.activeTab;
    this.root.innerHTML = `
      <div class="cas-shell">
        <div class="cas-tabs" role="tablist">
          <button type="button" class="cas-tab ${t === 'notebook' ? 'active' : ''}" data-cas-tab="notebook"><i class="fa-solid fa-superscript"></i> 计算纸</button>
          <button type="button" class="cas-tab ${t === '2d' ? 'active' : ''}" data-cas-tab="2d"><i class="fa-solid fa-chart-line"></i> 2D 绘图与几何</button>
          <button type="button" class="cas-tab ${t === '3d' ? 'active' : ''}" data-cas-tab="3d"><i class="fa-solid fa-cube"></i> 3D 曲面</button>
          <div class="cas-tabs-spacer"></div>
          <button type="button" class="btn-icon cas-tool-btn" data-cas-clear title="清空"><i class="fa-solid fa-trash-can"></i></button>
        </div>
        <div class="cas-stage" data-cas-stage></div>
      </div>
    `;
    this.root.querySelectorAll<HTMLButtonElement>('[data-cas-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.activeTab = (btn.dataset.casTab as CasTab) || 'notebook';
        this.render();
      });
    });
    this.root.querySelector('[data-cas-clear]')?.addEventListener('click', () => {
      void this.api.casScene?.('clear', { clearHistory: this.activeTab === 'notebook' });
    });

    const stage = this.root.querySelector<HTMLElement>('[data-cas-stage]')!;
    if (this.activeTab === 'notebook') this.renderNotebook(stage);
    else if (this.activeTab === '2d') this.render2dView(stage);
    else this.render3dView(stage);
  }

  private renderNotebook(stage: HTMLElement): void {
    const quick = [
      ['求导', 'diff(sin(x^2), x)'],
      ['积分', 'integrate(x*exp(x), x)'],
      ['解方程', 'solve(x^3 - 6x^2 + 11x - 6 = 0, x)'],
      ['因式分解', 'factor(x^4 - 1)'],
      ['极限', 'limit(sin(x)/x, x, 0)'],
      ['级数', 'series(cos(x), x, 0, 6)'],
      ['特征值', 'eigenvalues([[4, 1], [2, 3]])'],
    ];
    const items = [...this.snapshot.history].reverse();
    stage.innerHTML = `
      <div class="cas-notebook">
        <form class="cas-input-bar" data-cas-eval-form>
          <input type="text" name="expr" placeholder="输入数学表达式或 CAS 命令，如 diff(x^3, x) / solve(x^2-5x+6=0, x)" autocomplete="off" spellcheck="false">
          <button type="submit" class="btn-primary">计算</button>
        </form>
        <div class="cas-quick-bar">
          ${quick.map(([label, cmd]) => `<button type="button" class="cas-chip" data-cas-quick="${esc(cmd)}">${esc(label)}</button>`).join('')}
        </div>
        <div class="cas-history-list">
          ${
            items.length
              ? items
                  .map(
                    (h) => `<article class="cas-entry ${h.ok ? '' : 'is-error'}">
                      <div class="cas-entry-in">
                        <code>${esc(h.input)}</code>
                        <div class="cas-entry-actions">
                          <button type="button" class="cas-mini-btn" data-cas-plot2d="${esc(h.exact || h.input)}" title="绘入 2D">2D</button>
                          <button type="button" class="cas-mini-btn" data-cas-plot3d="${esc(h.exact || h.input)}" title="绘入 3D">3D</button>
                        </div>
                      </div>
                      ${
                        h.ok
                          ? `<div class="cas-entry-out">${renderKatexHtml(h.latex || '', h.exact || '')}</div>
                             ${h.numeric != null && typeof h.numeric !== 'object' ? `<div class="cas-entry-num">≈ ${esc(h.numeric)}</div>` : ''}
                             ${h.steps?.length ? `<details class="cas-steps"><summary>推导过程 (${h.steps.length})</summary><ul>${h.steps.map((s) => `<li>${esc(s)}</li>`).join('')}</ul></details>` : ''}`
                          : `<div class="cas-entry-err">${esc(h.error || 'Error')}</div>`
                      }
                    </article>`,
                  )
                  .join('')
              : '<p class="cas-empty">CIBYP-CAS 就绪。支持符号微积分、方程组、矩阵代数、数论统计与 2D/3D 绘图。</p>'
          }
        </div>
      </div>
    `;
    const form = stage.querySelector<HTMLFormElement>('[data-cas-eval-form]')!;
    const input = form.elements.namedItem('expr') as HTMLInputElement;
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const val = input.value.trim();
      if (!val) return;
      input.value = '';
      void this.api.casEval?.(val);
    });
    stage.querySelectorAll<HTMLButtonElement>('[data-cas-quick]').forEach((btn) => {
      btn.addEventListener('click', () => {
        input.value = btn.dataset.casQuick || '';
        input.focus();
      });
    });
    stage.querySelectorAll<HTMLButtonElement>('[data-cas-plot2d]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const expr = (btn.dataset.casPlot2d || '').replace(/\s*\+\s*C$/, '');
        void this.api.casPlot?.({ kind: 'function2d', expr, label: expr, openPanel: true });
      });
    });
    stage.querySelectorAll<HTMLButtonElement>('[data-cas-plot3d]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const expr = (btn.dataset.casPlot3d || '').replace(/\s*\+\s*C$/, '');
        void this.api.casPlot?.({
          kind: 'surface3d',
          expr,
          label: expr,
          openPanel: true,
          view: '3d',
        });
      });
    });
  }

  private render2dView(stage: HTMLElement): void {
    const objs = this.snapshot.objects.filter(
      (o) => o.kind !== 'surface3d' && o.kind !== 'curve3d',
    );
    stage.innerHTML = `
      <div class="cas-graph-view">
        <form class="cas-input-bar" data-cas-plot2d-form>
          <input type="text" name="expr" placeholder="添加 2D 函数或方程，如 sin(x) / x^2 - 2 / x^2 + y^2 = 9" autocomplete="off" spellcheck="false">
          <button type="submit" class="btn-primary">绘制</button>
          <button type="button" class="btn-secondary" data-cas-reset2d title="重置视图"><i class="fa-solid fa-crosshairs"></i></button>
        </form>
        <div class="cas-canvas-wrap">
          <canvas class="cas-canvas" data-cas-canvas2d></canvas>
          <span class="cas-coord-pill" data-cas-coord>${esc(this.hoverCoord || '拖拽平移 · 滚轮缩放')}</span>
        </div>
        ${
          this.snapshot.sliders.length
            ? `<div class="cas-sliders">${this.snapshot.sliders
                .map(
                  (sl) =>
                    `<label class="cas-slider-row"><span>${esc(sl.name)} = <b data-sl-val="${esc(sl.name)}">${sl.value}</b></span><input type="range" data-cas-slider="${esc(sl.name)}" min="${sl.min}" max="${sl.max}" step="${sl.step}" value="${sl.value}"></label>`,
                )
                .join('')}</div>`
            : ''
        }
        <div class="cas-object-list">
          ${objs
            .map(
              (o) =>
                `<div class="cas-obj-row"><i style="background:${esc(o.color)}"></i><span>${esc(o.label)}</span><button type="button" class="cas-mini-btn" data-cas-del="${esc(o.id)}">×</button></div>`,
            )
            .join('')}
        </div>
      </div>
    `;
    this.canvas2d = stage.querySelector<HTMLCanvasElement>('[data-cas-canvas2d]');
    this.canvas3d = null;

    const form = stage.querySelector<HTMLFormElement>('[data-cas-plot2d-form]')!;
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const inp = form.elements.namedItem('expr') as HTMLInputElement;
      const raw = inp.value.trim();
      if (!raw) return;
      inp.value = '';
      const isImplicit = raw.includes('=') && !/^\s*y\s*=/.test(raw);
      const expr = isImplicit ? raw.replace('=', '- (') + ')' : raw.replace(/^\s*y\s*=\s*/, '');
      void this.api.casPlot?.({
        kind: isImplicit ? 'implicit2d' : 'function2d',
        expr,
        label: raw,
        openPanel: true,
      });
    });

    stage.querySelector('[data-cas-reset2d]')?.addEventListener('click', () => {
      this.snapshot.viewport2d = { xMin: -10, xMax: 10, yMin: -6.5, yMax: 6.5 };
      this.draw2d();
    });

    stage.querySelectorAll<HTMLInputElement>('[data-cas-slider]').forEach((el) => {
      el.addEventListener('input', () => {
        const name = el.dataset.casSlider!;
        const val = Number(el.value);
        const sl = this.snapshot.sliders.find((s) => s.name === name);
        if (sl) sl.value = val;
        const lbl = stage.querySelector(`[data-sl-val="${name}"]`);
        if (lbl) lbl.textContent = String(val);
        this.draw2d();
      });
      el.addEventListener('change', () => {
        const sl = this.snapshot.sliders.find((s) => s.name === el.dataset.casSlider);
        if (sl) void this.api.casSlider?.(sl);
      });
    });

    stage.querySelectorAll<HTMLButtonElement>('[data-cas-del]').forEach((btn) => {
      btn.addEventListener(
        'click',
        () => void this.api.casScene?.('delete', { id: btn.dataset.casDel }),
      );
    });

    if (this.canvas2d) {
      const cv = this.canvas2d;
      const coordEl = stage.querySelector<HTMLElement>('[data-cas-coord]');
      cv.addEventListener('pointerdown', (e) => {
        this.dragging = true;
        this.dragStart = {
          x: e.clientX,
          y: e.clientY,
          vp2d: { ...this.snapshot.viewport2d },
          yaw: 0,
          pitch: 0,
        };
        cv.setPointerCapture(e.pointerId);
      });
      cv.addEventListener('pointermove', (e) => {
        const rect = cv.getBoundingClientRect();
        const vp = this.snapshot.viewport2d;
        const wx =
          vp.xMin + ((e.clientX - rect.left) / Math.max(1, rect.width)) * (vp.xMax - vp.xMin);
        const wy =
          vp.yMax - ((e.clientY - rect.top) / Math.max(1, rect.height)) * (vp.yMax - vp.yMin);
        this.hoverCoord = `(${wx.toFixed(2)}, ${wy.toFixed(2)})`;
        if (coordEl) coordEl.textContent = this.hoverCoord;
        if (!this.dragging) return;
        const dx =
          ((e.clientX - this.dragStart.x) / Math.max(1, rect.width)) *
          (this.dragStart.vp2d.xMax - this.dragStart.vp2d.xMin);
        const dy =
          ((e.clientY - this.dragStart.y) / Math.max(1, rect.height)) *
          (this.dragStart.vp2d.yMax - this.dragStart.vp2d.yMin);
        this.snapshot.viewport2d = {
          xMin: this.dragStart.vp2d.xMin - dx,
          xMax: this.dragStart.vp2d.xMax - dx,
          yMin: this.dragStart.vp2d.yMin + dy,
          yMax: this.dragStart.vp2d.yMax + dy,
        };
        this.draw2d();
      });
      cv.addEventListener('pointerup', () => {
        this.dragging = false;
      });
      cv.addEventListener(
        'wheel',
        (e) => {
          e.preventDefault();
          const factor = e.deltaY > 0 ? 1.12 : 0.89;
          const rect = cv.getBoundingClientRect();
          const vp = this.snapshot.viewport2d;
          const cx =
            vp.xMin + ((e.clientX - rect.left) / Math.max(1, rect.width)) * (vp.xMax - vp.xMin);
          const cy =
            vp.yMax - ((e.clientY - rect.top) / Math.max(1, rect.height)) * (vp.yMax - vp.yMin);
          this.snapshot.viewport2d = {
            xMin: cx + (vp.xMin - cx) * factor,
            xMax: cx + (vp.xMax - cx) * factor,
            yMin: cy + (vp.yMin - cy) * factor,
            yMax: cy + (vp.yMax - cy) * factor,
          };
          this.draw2d();
        },
        { passive: false },
      );
      requestAnimationFrame(() => this.draw2d());
    }
  }

  private render3dView(stage: HTMLElement): void {
    const objs = this.snapshot.objects.filter(
      (o) => o.kind === 'surface3d' || o.kind === 'curve3d',
    );
    stage.innerHTML = `
      <div class="cas-graph-view">
        <form class="cas-input-bar" data-cas-plot3d-form>
          <input type="text" name="expr" placeholder="输入 z = f(x, y)，如 sin(sqrt(x^2 + y^2))" autocomplete="off" spellcheck="false">
          <button type="submit" class="btn-primary">绘制曲面</button>
        </form>
        <div class="cas-canvas-wrap">
          <canvas class="cas-canvas" data-cas-canvas3d></canvas>
          <span class="cas-coord-pill">拖拽旋转 3D 视角 · 滚轮缩放</span>
        </div>
        <div class="cas-object-list">
          ${objs
            .map(
              (o) =>
                `<div class="cas-obj-row"><i style="background:${esc(o.color)}"></i><span>z = ${esc(o.label)}</span><button type="button" class="cas-mini-btn" data-cas-del="${esc(o.id)}">×</button></div>`,
            )
            .join('')}
        </div>
      </div>
    `;
    this.canvas3d = stage.querySelector<HTMLCanvasElement>('[data-cas-canvas3d]');
    this.canvas2d = null;
    const form = stage.querySelector<HTMLFormElement>('[data-cas-plot3d-form]')!;
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const inp = form.elements.namedItem('expr') as HTMLInputElement;
      const expr = inp.value.trim().replace(/^\s*z\s*=\s*/, '');
      if (!expr) return;
      inp.value = '';
      void this.api.casPlot?.({
        kind: 'surface3d',
        expr,
        label: expr,
        openPanel: true,
        view: '3d',
      });
    });
    stage.querySelectorAll<HTMLButtonElement>('[data-cas-del]').forEach((btn) => {
      btn.addEventListener(
        'click',
        () => void this.api.casScene?.('delete', { id: btn.dataset.casDel }),
      );
    });
    if (this.canvas3d) {
      const cv = this.canvas3d;
      cv.addEventListener('pointerdown', (e) => {
        this.dragging = true;
        this.dragStart = {
          x: e.clientX,
          y: e.clientY,
          vp2d: { ...this.snapshot.viewport2d },
          yaw: this.snapshot.viewport3d.yaw,
          pitch: this.snapshot.viewport3d.pitch,
        };
        cv.setPointerCapture(e.pointerId);
      });
      cv.addEventListener('pointermove', (e) => {
        if (!this.dragging) return;
        this.snapshot.viewport3d.yaw = this.dragStart.yaw + (e.clientX - this.dragStart.x) * 0.01;
        this.snapshot.viewport3d.pitch = Math.max(
          -1.4,
          Math.min(1.4, this.dragStart.pitch + (e.clientY - this.dragStart.y) * 0.01),
        );
        this.draw3d();
      });
      cv.addEventListener('pointerup', () => {
        this.dragging = false;
      });
      cv.addEventListener(
        'wheel',
        (e) => {
          e.preventDefault();
          const f = e.deltaY > 0 ? 1.12 : 0.89;
          const v = this.snapshot.viewport3d;
          v.xMin *= f;
          v.xMax *= f;
          v.yMin *= f;
          v.yMax *= f;
          this.draw3d();
        },
        { passive: false },
      );
      requestAnimationFrame(() => this.draw3d());
    }
  }

  redrawCanvases(): void {
    if (this.canvas2d) this.draw2d();
    if (this.canvas3d) this.draw3d();
  }

  private draw2d(): void {
    const cv = this.canvas2d;
    if (!cv) return;
    const rect = cv.getBoundingClientRect();
    const w = Math.max(320, Math.round(rect.width || 560));
    const h = Math.max(240, Math.round(rect.height || 380));
    const dpr = window.devicePixelRatio || 1;
    if (cv.width !== w * dpr || cv.height !== h * dpr) {
      cv.width = w * dpr;
      cv.height = h * dpr;
    }
    const ctx = cv.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const style = getComputedStyle(document.documentElement);
    const bg = style.getPropertyValue('--bg-primary').trim() || '#111319';
    const gridColor = style.getPropertyValue('--border').trim() || 'rgba(148,163,184,0.18)';
    const textColor = style.getPropertyValue('--text-secondary').trim() || '#94a3b8';
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);

    const { xMin, xMax, yMin, yMax } = this.snapshot.viewport2d;
    const sx = (x: number) => ((x - xMin) / (xMax - xMin)) * w;
    const sy = (y: number) => h - ((y - yMin) / (yMax - yMin)) * h;
    const niceStep = (span: number) => {
      const raw = span / 8;
      const mag = Math.pow(10, Math.floor(Math.log10(Math.max(1e-9, raw))));
      const norm = raw / mag;
      return (norm < 1.5 ? 1 : norm < 3.5 ? 2 : norm < 7.5 ? 5 : 10) * mag;
    };

    // Grid
    const stepX = niceStep(xMax - xMin);
    const stepY = niceStep(yMax - yMin);
    ctx.strokeStyle = gridColor;
    ctx.lineWidth = 1;
    ctx.font = '11px ui-monospace, monospace';
    ctx.fillStyle = textColor;
    for (let x = Math.ceil(xMin / stepX) * stepX; x <= xMax; x += stepX) {
      const px = sx(x);
      ctx.beginPath();
      ctx.moveTo(px, 0);
      ctx.lineTo(px, h);
      ctx.stroke();
      if (Math.abs(x) > 1e-9)
        ctx.fillText(
          Number(x.toPrecision(4)).toString(),
          px + 3,
          Math.min(h - 6, Math.max(12, sy(0) + 13)),
        );
    }
    for (let y = Math.ceil(yMin / stepY) * stepY; y <= yMax; y += stepY) {
      const py = sy(y);
      ctx.beginPath();
      ctx.moveTo(0, py);
      ctx.lineTo(w, py);
      ctx.stroke();
      if (Math.abs(y) > 1e-9)
        ctx.fillText(
          Number(y.toPrecision(4)).toString(),
          Math.min(w - 34, Math.max(4, sx(0) + 5)),
          py - 3,
        );
    }
    // Axes
    ctx.strokeStyle = textColor;
    ctx.lineWidth = 1.4;
    if (sy(0) >= 0 && sy(0) <= h) {
      ctx.beginPath();
      ctx.moveTo(0, sy(0));
      ctx.lineTo(w, sy(0));
      ctx.stroke();
    }
    if (sx(0) >= 0 && sx(0) <= w) {
      ctx.beginPath();
      ctx.moveTo(sx(0), 0);
      ctx.lineTo(sx(0), h);
      ctx.stroke();
    }

    const scope = this.getScope();
    for (const obj of this.snapshot.objects) {
      if (!obj.visible || obj.kind === 'surface3d' || obj.kind === 'curve3d') continue;
      ctx.save();
      ctx.strokeStyle = obj.color || '#e5488b';
      ctx.fillStyle = obj.color || '#e5488b';
      ctx.lineWidth = obj.lineWidth || 2.2;
      if (obj.dashed) ctx.setLineDash([6, 4]);
      try {
        if (obj.kind === 'function2d' && obj.expr) {
          const ast = parse(obj.expr);
          const v = obj.varName || 'x';
          ctx.beginPath();
          let started = false;
          let prevPy = 0;
          const samples = Math.min(900, Math.max(300, w * 2));
          for (let i = 0; i <= samples; i++) {
            const x = xMin + (i / samples) * (xMax - xMin);
            const y = evaluateReal(ast, { ...scope, [v]: x });
            const py = sy(y);
            if (!Number.isFinite(y) || Math.abs(py) > h * 8) {
              started = false;
              continue;
            }
            if (started && Math.abs(py - prevPy) > h * 0.75) started = false;
            if (!started) {
              ctx.moveTo(sx(x), py);
              started = true;
            } else ctx.lineTo(sx(x), py);
            prevPy = py;
          }
          ctx.stroke();
        } else if (obj.kind === 'integral' && obj.expr && obj.a != null && obj.b != null) {
          const ast = parse(obj.expr);
          const a = Math.min(obj.a, obj.b);
          const b = Math.max(obj.a, obj.b);
          ctx.beginPath();
          ctx.moveTo(sx(a), sy(0));
          for (let i = 0; i <= 160; i++) {
            const x = a + (i / 160) * (b - a);
            const y = evaluateReal(ast, { ...scope, x });
            if (Number.isFinite(y)) ctx.lineTo(sx(x), sy(y));
          }
          ctx.lineTo(sx(b), sy(0));
          ctx.closePath();
          ctx.globalAlpha = obj.fillAlpha ?? 0.22;
          ctx.fill();
          ctx.globalAlpha = 1;
          ctx.stroke();
        } else if (obj.kind === 'tangent' && obj.expr && obj.x0 != null) {
          const ast = parse(obj.expr);
          const dAst = diff(ast, 'x', 1);
          const y0 = evaluateReal(ast, { ...scope, x: obj.x0 });
          const slope = evaluateReal(dAst, { ...scope, x: obj.x0 });
          if (Number.isFinite(y0) && Number.isFinite(slope)) {
            ctx.beginPath();
            ctx.moveTo(sx(xMin), sy(y0 + slope * (xMin - obj.x0)));
            ctx.lineTo(sx(xMax), sy(y0 + slope * (xMax - obj.x0)));
            ctx.stroke();
            ctx.beginPath();
            ctx.arc(sx(obj.x0), sy(y0), 4.5, 0, Math.PI * 2);
            ctx.fill();
          }
        } else if (obj.kind === 'parametric2d' && obj.exprX && obj.exprY) {
          const ax = parse(obj.exprX),
            ay = parse(obj.exprY);
          const t0 = obj.tMin ?? 0,
            t1 = obj.tMax ?? Math.PI * 2;
          ctx.beginPath();
          let started = false;
          for (let i = 0; i <= 400; i++) {
            const t = t0 + (i / 400) * (t1 - t0);
            const x = evaluateReal(ax, { ...scope, t });
            const y = evaluateReal(ay, { ...scope, t });
            if (!Number.isFinite(x) || !Number.isFinite(y)) {
              started = false;
              continue;
            }
            if (!started) {
              ctx.moveTo(sx(x), sy(y));
              started = true;
            } else ctx.lineTo(sx(x), sy(y));
          }
          ctx.stroke();
        } else if (obj.kind === 'polar' && obj.expr) {
          const ar = parse(obj.expr);
          const t0 = obj.tMin ?? 0,
            t1 = obj.tMax ?? Math.PI * 2;
          ctx.beginPath();
          let started = false;
          for (let i = 0; i <= 400; i++) {
            const th = t0 + (i / 400) * (t1 - t0);
            const r = evaluateReal(ar, { ...scope, theta: th, t: th });
            if (!Number.isFinite(r)) {
              started = false;
              continue;
            }
            const x = r * Math.cos(th),
              y = r * Math.sin(th);
            if (!started) {
              ctx.moveTo(sx(x), sy(y));
              started = true;
            } else ctx.lineTo(sx(x), sy(y));
          }
          ctx.stroke();
        } else if (obj.kind === 'implicit2d' && obj.expr) {
          // Marching squares contour F(x, y) = 0
          const ast = parse(obj.expr);
          const nx = 96,
            ny = 72;
          const dx = (xMax - xMin) / nx,
            dy = (yMax - yMin) / ny;
          const grid: number[][] = [];
          for (let j = 0; j <= ny; j++) {
            const row: number[] = [];
            const y = yMin + j * dy;
            for (let i = 0; i <= nx; i++)
              row.push(evaluateReal(ast, { ...scope, x: xMin + i * dx, y }));
            grid.push(row);
          }
          ctx.beginPath();
          const interp = (a: number, b: number, va: number, vb: number) =>
            a + ((0 - va) / (vb - va)) * (b - a);
          for (let j = 0; j < ny; j++) {
            for (let i = 0; i < nx; i++) {
              const v00 = grid[j]![i]!,
                v10 = grid[j]![i + 1]!,
                v11 = grid[j + 1]![i + 1]!,
                v01 = grid[j + 1]![i]!;
              if (![v00, v10, v11, v01].every(Number.isFinite)) continue;
              const x0 = xMin + i * dx,
                x1 = x0 + dx,
                y0 = yMin + j * dy,
                y1 = y0 + dy;
              const pts: [number, number][] = [];
              if (v00 < 0 !== v10 < 0) pts.push([interp(x0, x1, v00, v10), y0]);
              if (v10 < 0 !== v11 < 0) pts.push([x1, interp(y0, y1, v10, v11)]);
              if (v01 < 0 !== v11 < 0) pts.push([interp(x0, x1, v01, v11), y1]);
              if (v00 < 0 !== v01 < 0) pts.push([x0, interp(y0, y1, v00, v01)]);
              if (pts.length >= 2) {
                ctx.moveTo(sx(pts[0]![0]), sy(pts[0]![1]));
                ctx.lineTo(sx(pts[1]![0]), sy(pts[1]![1]));
              }
            }
          }
          ctx.stroke();
        } else if (
          obj.kind === 'point' &&
          Array.isArray(obj.points) &&
          typeof obj.points[0] === 'number'
        ) {
          const [px, py] = obj.points as number[];
          ctx.beginPath();
          ctx.arc(sx(px!), sy(py!), 5, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillText(obj.label, sx(px!) + 7, sy(py!) - 6);
        } else if (obj.kind === 'circle' && Array.isArray(obj.center) && obj.radius != null) {
          const [cx, cy] = obj.center;
          const rx = (obj.radius / (xMax - xMin)) * w;
          const ry = (obj.radius / (yMax - yMin)) * h;
          ctx.beginPath();
          ctx.ellipse(sx(cx!), sy(cy!), Math.abs(rx), Math.abs(ry), 0, 0, Math.PI * 2);
          ctx.stroke();
        } else if (
          (obj.kind === 'segment' || obj.kind === 'polygon' || obj.kind === 'vector') &&
          Array.isArray(obj.points)
        ) {
          const pts = obj.points as number[][];
          if (pts.length >= 2) {
            ctx.beginPath();
            ctx.moveTo(sx(pts[0]![0]!), sy(pts[0]![1]!));
            for (let i = 1; i < pts.length; i++) ctx.lineTo(sx(pts[i]![0]!), sy(pts[i]![1]!));
            if (obj.kind === 'polygon') {
              ctx.closePath();
              ctx.globalAlpha = obj.fillAlpha ?? 0.18;
              ctx.fill();
              ctx.globalAlpha = 1;
            }
            ctx.stroke();
          }
        }
      } catch {
        /* ignore invalid object */
      }
      ctx.restore();
    }
  }

  private draw3d(): void {
    const cv = this.canvas3d;
    if (!cv) return;
    const rect = cv.getBoundingClientRect();
    const w = Math.max(320, Math.round(rect.width || 560));
    const h = Math.max(240, Math.round(rect.height || 380));
    const dpr = window.devicePixelRatio || 1;
    if (cv.width !== w * dpr || cv.height !== h * dpr) {
      cv.width = w * dpr;
      cv.height = h * dpr;
    }
    const ctx = cv.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const style = getComputedStyle(document.documentElement);
    ctx.fillStyle = style.getPropertyValue('--bg-primary').trim() || '#111319';
    ctx.fillRect(0, 0, w, h);

    const vp = this.snapshot.viewport3d;
    const cy = Math.cos(vp.yaw),
      sy = Math.sin(vp.yaw);
    const cp = Math.cos(vp.pitch),
      sp = Math.sin(vp.pitch);
    const scale = (Math.min(w, h) * 0.34) / Math.max(1, (vp.xMax - vp.xMin) * 0.5);
    const project = (x: number, y: number, z: number) => {
      const xr = x * cy - y * sy;
      const yr = x * sy + y * cy;
      const y2 = yr * cp - z * sp;
      const z2 = yr * sp + z * cp;
      return { px: w / 2 + xr * scale, py: h / 2 - z2 * scale, depth: y2 };
    };

    // Draw 3D coordinate axes
    const axisLen = (vp.xMax - vp.xMin) * 0.55;
    const o = project(0, 0, 0);
    for (const [end, color, name] of [
      [[axisLen, 0, 0], '#ef4444', 'X'],
      [[0, axisLen, 0], '#22c55e', 'Y'],
      [[0, 0, axisLen], '#3b82f6', 'Z'],
    ] as [[number, number, number], string, string][]) {
      const p = project(end[0], end[1], end[2]);
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(o.px, o.py);
      ctx.lineTo(p.px, p.py);
      ctx.stroke();
      ctx.fillStyle = color;
      ctx.font = '12px ui-monospace, monospace';
      ctx.fillText(name, p.px + 4, p.py);
    }

    const scope = this.getScope();
    const surfaces = this.snapshot.objects.filter(
      (obj) => obj.visible && obj.kind === 'surface3d' && obj.expr,
    );
    if (!surfaces.length) {
      ctx.fillStyle = style.getPropertyValue('--text-secondary').trim() || '#94a3b8';
      ctx.font = '13px sans-serif';
      ctx.fillText('输入二元函数 z = f(x, y) 即可实时绘制可旋转 3D 曲面', 24, h - 24);
      return;
    }

    for (const surf of surfaces) {
      try {
        const ast = parse(surf.expr);
        const n = 28;
        const pts: { x: number; y: number; z: number; px: number; py: number; depth: number }[][] =
          [];
        let zMin = Infinity,
          zMax = -Infinity;
        for (let i = 0; i <= n; i++) {
          const row = [];
          const x = vp.xMin + (i / n) * (vp.xMax - vp.xMin);
          for (let j = 0; j <= n; j++) {
            const y = vp.yMin + (j / n) * (vp.yMax - vp.yMin);
            const z = evaluateReal(ast, { ...scope, x, y });
            if (Number.isFinite(z)) {
              zMin = Math.min(zMin, z);
              zMax = Math.max(zMax, z);
            }
            const pr = project(x, y, Number.isFinite(z) ? z : 0);
            row.push({ x, y, z, ...pr });
          }
          pts.push(row);
        }
        const quads: { p: (typeof pts)[0]; depth: number; zAvg: number }[] = [];
        for (let i = 0; i < n; i++) {
          for (let j = 0; j < n; j++) {
            const p00 = pts[i]![j]!,
              p10 = pts[i + 1]![j]!,
              p11 = pts[i + 1]![j + 1]!,
              p01 = pts[i]![j + 1]!;
            if (![p00.z, p10.z, p11.z, p01.z].every(Number.isFinite)) continue;
            quads.push({
              p: [p00, p10, p11, p01],
              depth: (p00.depth + p10.depth + p11.depth + p01.depth) * 0.25,
              zAvg: (p00.z + p10.z + p11.z + p01.z) * 0.25,
            });
          }
        }
        quads.sort((a, b) => a.depth - b.depth);
        const zSpan = Math.max(1e-6, zMax - zMin);
        for (const q of quads) {
          const t = Math.max(0, Math.min(1, (q.zAvg - zMin) / zSpan));
          const hue = 240 - t * 210;
          ctx.fillStyle = `hsla(${hue.toFixed(0)}, 75%, 54%, 0.78)`;
          ctx.strokeStyle = 'rgba(15, 23, 42, 0.35)';
          ctx.lineWidth = 0.6;
          ctx.beginPath();
          ctx.moveTo(q.p[0]!.px, q.p[0]!.py);
          ctx.lineTo(q.p[1]!.px, q.p[1]!.py);
          ctx.lineTo(q.p[2]!.px, q.p[2]!.py);
          ctx.lineTo(q.p[3]!.px, q.p[3]!.py);
          ctx.closePath();
          ctx.fill();
          ctx.stroke();
        }
      } catch {
        /* ignore invalid surface */
      }
    }
  }
}
