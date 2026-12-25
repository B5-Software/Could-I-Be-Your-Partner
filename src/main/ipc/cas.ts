/* SPDX-License-Identifier: GPL-3.0-or-later; Copyright (c) 2026 B5-Software */
'use strict';

interface IpcMainLike {
  handle(channel: string, listener: (...args: any[]) => any): unknown;
}

interface ErrorLike {
  message: string;
  code?: string;
  name?: string;
  stack?: string;
}

interface WindowLike {
  isDestroyed(): boolean;
  webContents: {
    send(channel: string, payload?: unknown): void;
    executeJavaScript(script: string): Promise<any>;
  };
}

interface NodeFsLike {
  existsSync(path: string): boolean;
}

interface ToolFilesLike {
  active(): boolean;
  join(...parts: string[]): string;
  write(path: string, data: string | Buffer, encoding?: string): Promise<unknown>;
  read(path: string, encoding: string): Promise<string>;
}

interface ToolFilesModule {
  createToolFiles(options: { fs: NodeFsLike; getVmService?: () => unknown }): ToolFilesLike;
}

interface CasObject {
  kind: string;
  color: string;
  visible?: boolean;
  dashed?: boolean;
  fillAlpha?: unknown;
  lineWidth?: unknown;
  id?: string;
  label?: string;
  [key: string]: any;
}

interface CasSlider {
  name?: string;
  [key: string]: any;
}

interface CasHistoryEntry {
  input: string;
  latex?: string;
  exact?: string;
}

interface CasSessionLike {
  viewport2d: {
    xMin: number;
    xMax: number;
    yMin: number;
    yMax: number;
    [key: string]: any;
  };
  viewport3d: Record<string, any>;
  objects: CasObject[];
  sliders: CasSlider[];
  history: CasHistoryEntry[];
  vars: { clear(): void };
  funcs: { clear(): void };
  evaluate(expression: unknown, options?: Record<string, any>): { ok: boolean; [key: string]: any };
  addObject(item: Record<string, any>): CasObject;
  setSlider(slider: Record<string, any>): CasSlider;
  deleteObject(id: unknown): unknown;
  snapshot(): Record<string, any>;
  loadSnapshot(data: unknown): void;
  clearScene(): void;
  getNumericScope(): Record<string, number>;
  [key: string]: any;
}

interface Sample2dResult {
  paths: Array<Array<[number, number]>>;
  markers: Array<[number, number]>;
}

interface RegisterCasIpcOptions {
  ipcMain: IpcMainLike;
  getMainWindow?: () => WindowLike | null | undefined;
  publishEvent?: (channel: string, payload: unknown) => unknown;
  fs: NodeFsLike;
  path: typeof import('node:path');
  imagesDir?: string;
  getVmService?: () => unknown;
  ensureWorkspaceDir?: ((dir: string) => unknown) | null;
}

const { CasSession, plotStatements } = require('../../shared/cas') as {
  CasSession: new () => CasSessionLike;
  plotStatements: (
    session: CasSessionLike,
    text: string,
    view?: unknown,
    style?: Record<string, any>,
  ) => CasObject[];
};

const CAS_GUIDE: Record<string, string> = {
  overview: [
    'CIBYP-CAS 是内建的符号与数值计算机代数系统，支持精确有理数、微积分、方程求解、矩阵线性代数、数论统计，以及交互式 2D 绘图/几何与 3D 曲面可视化。',
    '核心工具：casEval（通用表达式与命令）、casSolve（方程与方程组求解）、casCalculus（求导/积分/极限/级数/ODE）、casMatrix（行列式/逆/RREF/特征值/分解）、casPlot（2D/3D 绘图与几何对象及滑动条）、casScene（场景管理与保存加载）、casExport（导出 PNG/SVG/LaTeX/JSON）。',
  ].join('\n'),
  algebra:
    'simplify(expr), expand(expr), factor(poly), together(expr), subs(expr, x = val), a := 5, f(x) := x^2 + 1',
  calculus:
    'diff(expr, x[, order]), grad(expr, [x, y]), jacobian([f1, f2], [x, y]), hessian(expr, [x, y]), integrate(expr, x[, a, b]), nintegrate(expr, x, a, b), limit(expr, x, a[, plus|minus]), series(expr, x, x0, order), sum(expr, k, a, b), prod(expr, k, a, b), odesolve(rhs, x, y, x0, y0, xEnd[, steps])',
  solver: 'solve(eq, x), solve([eq1, eq2], [x, y]), nsolve(eq, x[, a, b]), roots(poly, x)',
  matrix:
    'det(M), inv(M), rref(M), rank(M), transpose(M), trace(M), lu(M), qr(M), eigenvalues(M), dot(u, v), cross(u, v), norm(v[, p])',
  numberTheory:
    'gcd(a, b), lcm(a, b), egcd(a, b), isprime(n), factorint(n), phi(n), modpow(a, e, m), modinv(a, m), crt([r1, r2], [m1, m2]), factorial(n), binomial(n, k), fibonacci(n)',
  statistics:
    'mean(list), median(list), variance(list), std(list), linreg(xs, ys), normalpdf(x[, mu, sigma]), normalcdf(x[, mu, sigma])',
  ggb: 'casPlot({expr:"f(x)=x²-4; Root(f); Extremum(f); A=(1,2); Circle(A,2)"})。3D 支持 z=、隐式方程、Curve、Surface、Sphere、Plane 等，参数可用 () 或 []，多条语句以分号或换行分隔。',
  plotting:
    'casPlot kinds: function2d (expr), parametric2d (exprX, exprY, tMin, tMax), polar (expr, tMin, tMax), implicit2d (expr = 0), integral (expr, a, b), tangent (expr, x0), surface3d (expr of x,y), curve3d (exprX, exprY, exprZ, tMin, tMax), point/segment/line/circle/polygon/vector',
};

function renderHeadlessSvg(session: CasSessionLike, width = 800, height = 520): string {
  const { xMin, xMax, yMin, yMax } = session.viewport2d;
  const sx = (x: number): number => ((x - xMin) / (xMax - xMin)) * width;
  const sy = (y: number): number => height - ((y - yMin) / (yMax - yMin)) * height;
  const scope = session.getNumericScope();
  const lines = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`,
    `<rect width="100%" height="100%" fill="#0f1117"/>`,
  ];
  // Grid & axes
  const x0 = sx(0);
  const y0 = sy(0);
  if (y0 >= 0 && y0 <= height)
    lines.push(
      `<line x1="0" y1="${y0.toFixed(1)}" x2="${width}" y2="${y0.toFixed(1)}" stroke="#475569" stroke-width="1.2"/>`,
    );
  if (x0 >= 0 && x0 <= width)
    lines.push(
      `<line x1="${x0.toFixed(1)}" y1="0" x2="${x0.toFixed(1)}" y2="${height}" stroke="#475569" stroke-width="1.2"/>`,
    );

  const { sample2d } = require('../../shared/cas/scene.cjs') as {
    sample2d(
      obj: CasObject,
      viewport: CasSessionLike['viewport2d'],
      scope: Record<string, number>,
    ): Sample2dResult;
  };
  for (const obj of session.objects) {
    if (obj.visible === false || obj.kind.endsWith('3d')) continue;
    const stroke = /^#[a-f0-9]{3,8}$/i.test(obj.color) ? obj.color : '#e5488b';
    const dash = obj.dashed ? ' stroke-dasharray="6,4"' : '';
    const opacity = Math.max(0, Math.min(1, Number(obj.fillAlpha ?? 0.18)));
    const sw = Math.max(0.5, Math.min(12, Number(obj.lineWidth) || 2.2));
    const fill = ['integral', 'polygon'].includes(obj.kind) ? stroke : 'none';
    const { paths, markers } = sample2d(obj, session.viewport2d, scope);
    for (const points of paths) {
      const d = points
        .map(([x, y], i) => (i ? 'L' : 'M') + sx(x).toFixed(2) + ',' + sy(y).toFixed(2))
        .join('');
      if (d)
        lines.push(
          `<path d="${d}" fill="${fill}" fill-opacity="${opacity}" stroke="${stroke}" stroke-width="${sw}"${dash}/>`,
        );
      if (obj.kind === 'vector' && points.length > 1) {
        const [x, y] = points.at(-1)!;
        const [ax, ay] = points.at(-2)!;
        const angle = Math.atan2(sy(y) - sy(ay), sx(x) - sx(ax));
        const wings = [angle - 0.42, angle + 0.42].map((a) => [
          sx(x) - 10 * Math.cos(a),
          sy(y) - 10 * Math.sin(a),
        ]);
        lines.push(
          `<path d="M${wings[0]}L${sx(x)},${sy(y)}L${wings[1]}" fill="none" stroke="${stroke}" stroke-width="${sw}"/>`,
        );
      }
    }
    for (const [x, y] of markers) {
      lines.push(
        `<circle cx="${sx(x).toFixed(2)}" cy="${sy(y).toFixed(2)}" r="${obj.kind === 'point' ? 4.5 : 2.6}" fill="${stroke}"/>`,
      );
    }
  }
  lines.push('</svg>');
  return lines.join('\n');
}

function registerCasIpc({
  ipcMain,
  getMainWindow = () => null,
  publishEvent = () => {},
  fs,
  path,
  imagesDir = '',
  getVmService = () => null,
  ensureWorkspaceDir = null,
}: RegisterCasIpcOptions) {
  const session: CasSessionLike = new CasSession();
  const toolFiles = fs
    ? (require('../vm/tool-files') as ToolFilesModule).createToolFiles({ fs, getVmService })
    : null;

  const notify = (action: string, extra: Record<string, any> = {}): void => {
    const payload = { action, snapshot: session.snapshot(), ...extra };
    try {
      publishEvent('cas:state', payload);
    } catch {
      /* ignore */
    }
    const win = getMainWindow();
    if (win && !win.isDestroyed()) {
      try {
        win.webContents.send('cas:state', payload);
      } catch {
        /* ignore */
      }
    }
  };

  ipcMain.handle('cas:eval', async (_, expression: string, options: Record<string, any> = {}) => {
    const res = session.evaluate(expression, options);
    if (res.ok && options.openPanel) notify('eval', { openPanel: true, tab: 'notebook' });
    else if (res.ok) notify('eval');
    return res;
  });

  ipcMain.handle('cas:plot', async (_, spec: Record<string, any> = {}) => {
    const before = {
      ...session.snapshot(),
      objects: session.objects.slice(),
      sliders: session.sliders.slice(),
      history: session.history.slice(),
    };
    try {
      const added: CasObject[] = [];
      const items = Array.isArray(spec.objects)
        ? spec.objects
        : spec.kind || spec.expr || spec.expression || spec.points || spec.center
          ? [spec]
          : [];
      for (const item of items) {
        const { expr, expression, kind, ...style } = item;
        const text = expr || expression;
        if (
          text &&
          (!kind ||
            ([
              'ggb',
              'explicit',
              'function',
              'function2d',
              'surface',
              'surface3d',
              'implicit',
              'implicit2d',
              'implicit3d',
            ].includes(kind) &&
              /[=;\n]|^\w+[\[(]/.test(text) &&
              !kind.startsWith('implicit')))
        ) {
          added.push(
            ...plotStatements(session, text, kind?.startsWith('surface') ? '3d' : spec.view, style),
          );
        } else {
          const formula =
            kind?.startsWith('implicit') && text?.includes('=')
              ? '(' + text.replace('=', ')-(') + ')'
              : text;
          added.push(session.addObject({ ...item, expr: formula }));
        }
      }
      if (Array.isArray(spec.sliders)) {
        for (const sl of spec.sliders) session.setSlider(sl);
      }
      if (spec.viewport2d && typeof spec.viewport2d === 'object') {
        session.viewport2d = { ...session.viewport2d, ...spec.viewport2d };
      }
      if (spec.viewport3d && typeof spec.viewport3d === 'object') {
        session.viewport3d = { ...session.viewport3d, ...spec.viewport3d };
      }
      const is3d =
        added.some((o) => o.kind.endsWith('3d')) || (!added.length && spec.view === '3d');
      notify('plot', { openPanel: spec.openPanel !== false, tab: is3d ? '3d' : '2d' });
      return {
        ok: true,
        objects: added,
        totalObjects: session.objects.length,
        view: is3d ? '3d' : '2d',
      };
    } catch (error) {
      session.loadSnapshot(before);
      return { ok: false, error: (error as ErrorLike).message };
    }
  });

  ipcMain.handle('cas:slider', async (_, slider: Record<string, any> = {}) => {
    try {
      const entry = session.setSlider(slider);
      notify('slider');
      return { ok: true, slider: entry };
    } catch (error) {
      return { ok: false, error: (error as ErrorLike).message };
    }
  });

  ipcMain.handle(
    'cas:scene',
    async (_, action: string = 'get', payload: Record<string, any> = {}) => {
      try {
        if (action === 'get' || action === 'status') {
          return { ok: true, snapshot: session.snapshot() };
        }
        if (action === 'open') {
          notify('open', { openPanel: true, tab: payload.tab || 'notebook' });
          return { ok: true, snapshot: session.snapshot() };
        }
        if (action === 'removeSlider') {
          session.sliders = session.sliders.filter((s) => s.name !== payload.name);
          notify(action);
          return { ok: true, snapshot: session.snapshot() };
        }
        if (action === 'delete') {
          const deleted = session.deleteObject(payload.id || payload.name);
          notify('delete');
          return { ok: true, deleted, snapshot: session.snapshot() };
        }
        if (action === 'style') {
          const target = session.objects.find((o) => o.id === payload.id || o.label === payload.id);
          if (!target) return { ok: false, error: 'Object not found' };
          for (const k of ['color', 'visible', 'dashed', 'lineWidth', 'label', 'fillAlpha']) {
            if (payload[k] !== undefined) target[k] = payload[k];
          }
          notify('style');
          return { ok: true, object: target };
        }
        if (action === 'viewport') {
          if (payload.viewport2d)
            session.viewport2d = { ...session.viewport2d, ...payload.viewport2d };
          if (payload.viewport3d)
            session.viewport3d = { ...session.viewport3d, ...payload.viewport3d };
          notify('viewport');
          return { ok: true, viewport2d: session.viewport2d, viewport3d: session.viewport3d };
        }
        if (action === 'clear') {
          if (!payload.keepScene) session.clearScene();
          if (payload.clearHistory) session.history = [];
          if (payload.clearVars) {
            session.vars.clear();
            session.funcs.clear();
          }
          notify('clear');
          return { ok: true, snapshot: session.snapshot() };
        }
        return { ok: false, error: `Unknown cas:scene action: ${action}` };
      } catch (error) {
        return { ok: false, error: (error as ErrorLike).message };
      }
    },
  );

  ipcMain.handle('cas:save', async (_, workspacePath: string, fileName?: unknown) => {
    try {
      if (!toolFiles) return { ok: false, error: 'Filesystem unavailable' };
      const safeName = String(fileName || `cibyp-cas-${Date.now()}.cas.json`).replace(
        /[^a-zA-Z0-9._\-\u4e00-\u9fa5]/g,
        '_',
      );
      const finalName = safeName.endsWith('.json') ? safeName : `${safeName}.cas.json`;
      if (workspacePath && !toolFiles.active() && !fs.existsSync(workspacePath)) {
        try {
          ensureWorkspaceDir?.(workspacePath);
        } catch {
          /* ignore */
        }
      }
      const dir = workspacePath || imagesDir || process.cwd();
      const filePath = toolFiles.join(dir, finalName);
      await toolFiles.write(
        filePath,
        JSON.stringify({ format: 'cibyp-cas', version: 1, ...session.snapshot() }, null, 2),
        'utf8',
      );
      return { ok: true, path: filePath, filename: finalName };
    } catch (error) {
      return { ok: false, error: (error as ErrorLike).message };
    }
  });

  ipcMain.handle('cas:load', async (_, filePath: string) => {
    try {
      if (!toolFiles) return { ok: false, error: 'Filesystem unavailable' };
      const raw = await toolFiles.read(filePath, 'utf8');
      const data = JSON.parse(raw);
      // Parse into a temporary session so malformed input cannot erase the open notebook.
      const candidate: CasSessionLike = new CasSession();
      candidate.loadSnapshot(data);
      Object.assign(session, candidate);
      const snap = session.snapshot();
      notify('load', { openPanel: true });
      return { ok: true, snapshot: snap };
    } catch (error) {
      return { ok: false, error: (error as ErrorLike).message };
    }
  });

  ipcMain.handle(
    'cas:export',
    async (_, workspacePath: string, options: Record<string, any> = {}) => {
      try {
        if (!toolFiles) return { ok: false, error: 'Filesystem unavailable' };
        const format = String(options.format || 'png').toLowerCase();
        if (workspacePath && !toolFiles.active() && !fs.existsSync(workspacePath)) {
          try {
            ensureWorkspaceDir?.(workspacePath);
          } catch {
            /* ignore */
          }
        }
        const dir = workspacePath || imagesDir || process.cwd();
        const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);

        if (format === 'latex' || format === 'tex') {
          const fname = options.fileName || `cibyp-cas-${stamp}.tex`;
          const filePath = toolFiles.join(dir, fname);
          const content = session.history
            .map((h) => `% ${h.input}\n\\[\n${h.latex || h.exact}\n\\]\n`)
            .join('\n');
          await toolFiles.write(filePath, content, 'utf8');
          return { ok: true, format: 'latex', path: filePath, filename: fname };
        }

        if (format === 'svg') {
          const fname = options.fileName || `cibyp-cas-${stamp}.svg`;
          const filePath = toolFiles.join(dir, fname);
          const svg = renderHeadlessSvg(session, options.width || 800, options.height || 520);
          await toolFiles.write(filePath, svg, 'utf8');
          return { ok: true, format: 'svg', path: filePath, filename: fname };
        }

        if (format === 'png') {
          const win = getMainWindow();
          if (win && !win.isDestroyed()) {
            const base64 = await win.webContents.executeJavaScript(
              `window.__casPanel?.capturePngBase64?.(${JSON.stringify(options.view || '')}) || null`,
            );
            if (base64) {
              const fname = options.fileName || `cibyp-cas-${stamp}.png`;
              const filePath = toolFiles.join(dir, fname);
              await toolFiles.write(filePath, Buffer.from(base64, 'base64'));
              return {
                ok: true,
                format: 'png',
                path: filePath,
                filename: fname,
                base64: options.inline ? base64 : undefined,
              };
            }
          }
          // Fallback to SVG if headless / no canvas rendered
          const fname = (options.fileName || `cibyp-cas-${stamp}`).replace(/\.png$/i, '') + '.svg';
          const filePath = toolFiles.join(dir, fname);
          const svg = renderHeadlessSvg(session, options.width || 800, options.height || 520);
          await toolFiles.write(filePath, svg, 'utf8');
          return {
            ok: true,
            format: 'svg',
            path: filePath,
            filename: fname,
            note: 'Headless fallback exported SVG',
          };
        }

        return { ok: false, error: `Unsupported export format: ${format}` };
      } catch (error) {
        return { ok: false, error: (error as ErrorLike).message };
      }
    },
  );

  ipcMain.handle('cas:guide', (_, category: string) => {
    if (category && Object.hasOwn(CAS_GUIDE, category)) {
      return { ok: true, category, guide: CAS_GUIDE[category] };
    }
    return { ok: true, categories: Object.keys(CAS_GUIDE), guide: CAS_GUIDE };
  });

  return { session };
}

export = registerCasIpc;
