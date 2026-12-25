/* SPDX-License-Identifier: GPL-3.0-or-later; Copyright (c) 2026 B5-Software */
import { t as i18nT } from './i18n';
import { parse, evaluateReal, diff, features, sample3d } from '../../shared/cas';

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
  private targets: { x: number; y: number; label: string }[] = [];
  private meshes = new WeakMap<
    CasSceneObject,
    { key: string; faces: ReturnType<typeof sample3d> }
  >();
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
      else this.render();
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
          <button type="button" class="cas-tab ${t === 'notebook' ? 'active' : ''}" data-cas-tab="notebook"><i class="fa-solid fa-superscript"></i> ${i18nT('core.caspanel.8c2ad509')}</button>
          <button type="button" class="cas-tab ${t === '2d' ? 'active' : ''}" data-cas-tab="2d"><i class="fa-solid fa-chart-line"></i> 2D ${i18nT('core.caspanel.7ee2aef0')}</button>
          <button type="button" class="cas-tab ${t === '3d' ? 'active' : ''}" data-cas-tab="3d"><i class="fa-solid fa-cube"></i> 3D ${i18nT('core.caspanel.dd5e7bd9')}</button>
          <div class="cas-tabs-spacer"></div>
          <button type="button" class="btn-icon cas-tool-btn" data-cas-clear title="${i18nT('cad.btn.clearConsole')}"><i class="fa-solid fa-trash-can"></i></button>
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
      [i18nT('core.caspanel.559b3cec'), 'diff(sin(x^2), x)'],
      [i18nT('core.caspanel.b3e2659e'), 'integrate(x*exp(x), x)'],
      [i18nT('core.caspanel.c9fc06f2'), 'solve(x^3 - 6x^2 + 11x - 6 = 0, x)'],
      [i18nT('core.caspanel.eb6a71d7'), 'factor(x^4 - 1)'],
      [i18nT('core.caspanel.0c010c02'), 'limit(sin(x)/x, x, 0)'],
      [i18nT('core.caspanel.c719b98a'), 'series(cos(x), x, 0, 6)'],
      [i18nT('core.caspanel.f1a2f6df'), 'eigenvalues([[4, 1], [2, 3]])'],
    ];
    const items = [...this.snapshot.history].reverse();
    stage.innerHTML = `
      <div class="cas-notebook">
        <form class="cas-input-bar" data-cas-eval-form>
          <input type="text" name="expr" placeholder="${i18nT('core.caspanel.18086ca7')} CAS ${i18nT('core.caspanel.35fdbcb9')} diff(x^3, x) / solve(x^2-5x+6=0, x)" autocomplete="off" spellcheck="false">
          <button type="submit" class="btn-primary">${i18nT('core.caspanel.compute')}</button>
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
                          <button type="button" class="cas-mini-btn" data-cas-plot2d="${esc(h.exact || h.input)}" title="${i18nT('core.caspanel.88c92847')} 2D">2D</button>
                          <button type="button" class="cas-mini-btn" data-cas-plot3d="${esc(h.exact || h.input)}" title="${i18nT('core.caspanel.88c92847')} 3D">3D</button>
                        </div>
                      </div>
                      ${
                        h.ok
                          ? `<div class="cas-entry-out">${renderKatexHtml(h.latex || '', h.exact || '')}</div>
                             ${h.numeric != null && typeof h.numeric !== 'object' ? `<div class="cas-entry-num">≈ ${esc(h.numeric)}</div>` : ''}
                             ${h.steps?.length ? `<details class="cas-steps"><summary>${i18nT('core.caspanel.13826d30')} (${h.steps.length})</summary><ul>${h.steps.map((s) => `<li>${esc(s)}</li>`).join('')}</ul></details>` : ''}`
                          : `<div class="cas-entry-err">${esc(h.error || 'Error')}</div>`
                      }
                    </article>`,
                  )
                  .join('')
              : i18nT('core.caspanel.c52af723')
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

  private attachPlotForm(form: HTMLFormElement, view: '2d' | '3d') {
    const input = form.elements.namedItem('expr') as HTMLInputElement;
    input.placeholder =
      view === '2d'
        ? 'f(x) = x² − 4; A = (2, 1); Circle(A, 2)'
        : 'z = sin(x y); Sphere((0,0,0), 2)';
    input.title = i18nT('core.caspanel.d23cd342');
    input.oninput = () => input.setCustomValidity('');
    form.onsubmit = async (e) => {
      e.preventDefault();
      const expr = input.value.trim();
      if (!expr) return;
      try {
        const result = await this.api.casPlot?.({ expr, view, openPanel: true });
        if (!result?.ok) throw Error(result?.error || i18nT('v3.bridge.75b86280'));
        input.value = '';
      } catch (error) {
        input.setCustomValidity(String(error));
        input.reportValidity();
      }
    };
  }
  private render2dView(stage: HTMLElement): void {
    const objs = this.snapshot.objects.filter((o) => !o.kind.endsWith('3d'));
    stage.innerHTML = `
      <div class="cas-graph-view">
        <form class="cas-input-bar" data-cas-plot2d-form>
          <input type="text" name="expr" placeholder="${i18nT('v3.bridge.94191ce2')} 2D ${i18nT('core.caspanel.dda69d49')} sin(x) / x^2 - 2 / x^2 + y^2 = 9" autocomplete="off" spellcheck="false">
          <button type="submit" class="btn-primary">${i18nT('v3.ui.f1930bc3')}</button>
          <button type="button" class="btn-secondary" data-cas-reset2d title="${i18nT('core.caspanel.89c9eeaf')}"><i class="fa-solid fa-crosshairs"></i></button>
        </form>
        <div class="cas-canvas-wrap">
          <canvas class="cas-canvas" data-cas-canvas2d></canvas>
          <span class="cas-coord-pill" data-cas-coord>${esc(this.hoverCoord || i18nT('core.caspanel.28fe750b'))}</span>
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
    this.attachPlotForm(form, '2d');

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
        const near = this.targets.find(
          (p) => Math.hypot(p.x - e.clientX + rect.left, p.y - e.clientY + rect.top) < 12,
        );
        cv.style.cursor = near ? 'pointer' : 'crosshair';
        this.hoverCoord = near?.label || `(${wx.toFixed(2)}, ${wy.toFixed(2)})`;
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
    const objs = this.snapshot.objects.filter((o) => o.kind.endsWith('3d'));
    stage.innerHTML = `
      <div class="cas-graph-view">
        <form class="cas-input-bar" data-cas-plot3d-form>
          <input type="text" name="expr" placeholder="${i18nT('v3.bridge.e8850440')} z = f(x, y)${i18nT('core.caspanel.62e74b3d')} sin(sqrt(x^2 + y^2))" autocomplete="off" spellcheck="false">
          <button type="submit" class="btn-primary">${i18nT('core.caspanel.a53f0bb5')}</button>
        </form>
        <div class="cas-canvas-wrap">
          <canvas class="cas-canvas" data-cas-canvas3d></canvas>
          <span class="cas-coord-pill">${i18nT('core.caspanel.ad9e9412')} 3D ${i18nT('core.caspanel.0ae89932')}</span>
        </div>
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
    this.canvas3d = stage.querySelector<HTMLCanvasElement>('[data-cas-canvas3d]');
    this.canvas2d = null;
    const form = stage.querySelector<HTMLFormElement>('[data-cas-plot3d-form]')!;
    this.attachPlotForm(form, '3d');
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

    // Use the same unit length on both axes so circles remain circular in a narrow panel.
    const bounds = this.snapshot.viewport2d;
    const cx = (bounds.xMin + bounds.xMax) / 2,
      cy = (bounds.yMin + bounds.yMax) / 2;
    const unit = Math.max((bounds.xMax - bounds.xMin) / w, (bounds.yMax - bounds.yMin) / h);
    if (!(unit > 0) || !Number.isFinite(unit)) return;
    const xMin = cx - (w * unit) / 2,
      xMax = cx + (w * unit) / 2,
      yMin = cy - (h * unit) / 2,
      yMax = cy + (h * unit) / 2;
    this.snapshot.viewport2d = { xMin, xMax, yMin, yMax };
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
    this.targets = [];
    for (const obj of this.snapshot.objects) {
      if (!obj.visible || obj.kind.endsWith('3d')) continue;
      ctx.save();
      ctx.strokeStyle = obj.color || '#e5488b';
      ctx.fillStyle = obj.color || '#e5488b';
      ctx.lineWidth = obj.lineWidth || 2.2;
      if (obj.dashed) ctx.setLineDash([6, 4]);
      try {
        if (obj.kind === 'function2d' && obj.expr) {
          const ast = parse(obj.expr);
          const v = obj.varName || 'x';
          const lo = Math.max(xMin, obj.a ?? xMin),
            hi = Math.min(xMax, obj.b ?? xMax);
          if (hi <= lo) {
            ctx.restore();
            continue;
          }
          const fn = (x: number) => evaluateReal(ast, { ...scope, [v]: x });
          ctx.beginPath();
          let started = false;
          let prevPy = 0;
          const samples = Math.min(900, Math.max(300, w * 2));
          for (let i = 0; i <= samples; i++) {
            const x = lo + (i / samples) * (hi - lo);
            const y = fn(x);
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
          for (const p of features(fn, lo, hi, samples)) {
            if (p.y < yMin || p.y > yMax) continue;
            const x = sx(p.x),
              y = sy(p.y);
            const format = (n: number) => String(+n.toFixed(6));
            this.targets.push({
              x,
              y,
              label: p.kind + ' (' + format(p.x) + ', ' + format(p.y) + ')',
            });
            ctx.beginPath();
            ctx.arc(x, y, 3.8, 0, 2 * Math.PI);
            ctx.stroke();
            ctx.save();
            ctx.fillStyle = bg;
            ctx.fill();
            ctx.restore();
          }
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
            const x = evaluateReal(ax, { ...scope, t, [obj.varName || 't']: t });
            const y = evaluateReal(ay, { ...scope, t, [obj.varName || 't']: t });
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
          ['segment', 'polygon', 'vector', 'line', 'ray', 'polyline'].includes(obj.kind) &&
          Array.isArray(obj.points)
        ) {
          let pts = obj.points as number[][];
          if ((obj.kind === 'line' || obj.kind === 'ray') && pts.length === 2) {
            const [a, b] = pts as [number[], number[]];
            const dx = b[0]! - a[0]!,
              dy = b[1]! - a[1]!;
            const factor =
              (2 *
                (Math.hypot(xMax - xMin, yMax - yMin) + Math.hypot(a[0]! - xMin, a[1]! - yMin))) /
              (Math.hypot(dx, dy) || 1);
            pts = [
              obj.kind === 'line' ? [a[0]! - dx * factor, a[1]! - dy * factor] : a,
              [a[0]! + dx * factor, a[1]! + dy * factor],
            ];
          }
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
    const key = JSON.stringify([vp.xMin, vp.xMax, vp.yMin, vp.yMax, scope]);
    type Projected = ReturnType<typeof project>;
    const paths: { points: Projected[]; depth: number; color: string; level: number }[] = [];
    const missing: string[] = [];
    for (const obj of this.snapshot.objects) {
      if (!obj.visible || !obj.kind.endsWith('3d')) continue;
      try {
        let mesh = this.meshes.get(obj);
        if (!mesh || mesh.key !== key) {
          mesh = { key, faces: sample3d(obj, vp, scope) };
          this.meshes.set(obj, mesh);
        }
        if (!mesh.faces.length) missing.push(obj.label);
        for (const face of mesh.faces) {
          const points = face.map((p) => project(...p));
          const depth = points.reduce((s, p) => s + p.depth, 0) / points.length;
          const level = face.reduce((s, p) => s + p[2], 0) / face.length;
          paths.push({ points, depth, color: obj.color, level });
        }
      } catch {
        missing.push(obj.label);
      }
    }
    // Project a cached world-space mesh and sort all objects together when rotating.
    paths.sort((a, b) => b.depth - a.depth);
    for (const { points, color, level } of paths) {
      const p = points[0]!;
      ctx.beginPath();
      ctx.moveTo(p.px, p.py);
      for (const q of points.slice(1)) ctx.lineTo(q.px, q.py);
      if (points.length === 1) ctx.arc(p.px, p.py, 5, 0, 2 * Math.PI);
      if (points.length !== 2) {
        ctx.closePath();
        ctx.fillStyle = color;
        ctx.globalAlpha = points.length === 1 ? 1 : 0.68 + 0.23 * Math.tanh(level);
        ctx.fill();
        ctx.globalAlpha = 1;
      }
      ctx.lineWidth = points.length === 2 ? 2.4 : 0.5;
      ctx.strokeStyle = points.length < 3 ? color : 'rgba(15,23,42,.25)';
      ctx.stroke();
    }
    if (!paths.length || missing.length) {
      ctx.fillStyle = style.getPropertyValue('--text-secondary').trim() || '#94a3b8';
      ctx.font = '13px sans-serif';
      ctx.fillText(
        missing.length
          ? i18nT('core.caspanel.3e24f860') + missing.join('、')
          : i18nT('core.caspanel.652e9356'),
        16,
        h - 22,
        w - 32,
      );
    }
  }
}
