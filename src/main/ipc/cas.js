/* SPDX-License-Identifier: GPL-3.0-or-later; Copyright (c) 2026 B5-Software */
'use strict';

const { CasSession, parse, evaluateReal, plotStatements } = require('../../shared/cas');

const CAS_GUIDE = {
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

function renderHeadlessSvg(session, width = 800, height = 520) {
  const { xMin, xMax, yMin, yMax } = session.viewport2d;
  const sx = (x) => ((x - xMin) / (xMax - xMin)) * width;
  const sy = (y) => height - ((y - yMin) / (yMax - yMin)) * height;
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

  for (const obj of session.objects) {
    if (!obj.visible) continue;
    const stroke = obj.color || '#e5488b';
    const dash = obj.dashed ? ' stroke-dasharray="6,4"' : '';
    if (obj.kind === 'function2d' && obj.expr) {
      try {
        const ast = parse(obj.expr);
        const pts = [];
        let seg = [];
        const steps = 400;
        for (let i = 0; i <= steps; i++) {
          const x = xMin + (i / steps) * (xMax - xMin);
          const y = evaluateReal(ast, { ...scope, [obj.varName || 'x']: x });
          if (Number.isFinite(y) && y >= yMin - 50 && y <= yMax + 50) {
            const px = sx(x);
            const py = sy(y);
            if (seg.length && Math.abs(py - seg[seg.length - 1][1]) > height * 0.7) {
              if (seg.length > 1) pts.push(seg);
              seg = [];
            }
            seg.push([px, py]);
          } else if (seg.length) {
            if (seg.length > 1) pts.push(seg);
            seg = [];
          }
        }
        if (seg.length > 1) pts.push(seg);
        for (const s of pts) {
          const d = s
            .map(([px, py], idx) => `${idx === 0 ? 'M' : 'L'}${px.toFixed(1)},${py.toFixed(1)}`)
            .join(' ');
          lines.push(
            `<path d="${d}" fill="none" stroke="${stroke}" stroke-width="${obj.lineWidth || 2.2}"${dash}/>`,
          );
        }
      } catch {
        /* skip unparseable */
      }
    } else if (obj.kind === 'point' && Array.isArray(obj.points) && obj.points.length >= 2) {
      const cx = sx(obj.points[0]);
      const cy = sy(obj.points[1]);
      lines.push(`<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="4.5" fill="${stroke}"/>`);
    } else if (
      obj.kind === 'circle' &&
      Array.isArray(obj.center) &&
      Number.isFinite(Number(obj.radius))
    ) {
      const cx = sx(obj.center[0]);
      const cy = sy(obj.center[1]);
      const rx = (Number(obj.radius) / (xMax - xMin)) * width;
      const ry = (Number(obj.radius) / (yMax - yMin)) * height;
      lines.push(
        `<ellipse cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" rx="${rx.toFixed(1)}" ry="${ry.toFixed(1)}" fill="none" stroke="${stroke}" stroke-width="${obj.lineWidth || 2}"${dash}/>`,
      );
    } else if (
      (obj.kind === 'segment' || obj.kind === 'polygon') &&
      Array.isArray(obj.points) &&
      obj.points.length >= 2
    ) {
      const coords = obj.points
        .map(([x, y]) => `${sx(x).toFixed(1)},${sy(y).toFixed(1)}`)
        .join(' ');
      if (obj.kind === 'polygon') {
        lines.push(
          `<polygon points="${coords}" fill="${stroke}" fill-opacity="${obj.fillAlpha ?? 0.18}" stroke="${stroke}" stroke-width="${obj.lineWidth || 2}"${dash}/>`,
        );
      } else {
        lines.push(
          `<polyline points="${coords}" fill="none" stroke="${stroke}" stroke-width="${obj.lineWidth || 2}"${dash}/>`,
        );
      }
    }
  }
  lines.push('</svg>');
  return lines.join('\n');
}

module.exports = function registerCasIpc({
  ipcMain,
  getMainWindow = () => null,
  publishEvent = () => {},
  fs,
  path,
  imagesDir = '',
  getVmService = () => null,
  ensureWorkspaceDir = null,
}) {
  const session = new CasSession();
  const toolFiles = fs ? require('../vm/tool-files').createToolFiles({ fs, getVmService }) : null;

  const notify = (action, extra = {}) => {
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

  ipcMain.handle('cas:eval', async (_, expression, options = {}) => {
    const res = session.evaluate(expression, options);
    if (res.ok && options.openPanel) notify('eval', { openPanel: true, tab: 'notebook' });
    else if (res.ok) notify('eval');
    return res;
  });

  ipcMain.handle('cas:plot', async (_, spec = {}) => {
    const before = {
      ...session.snapshot(),
      objects: session.objects.slice(),
      sliders: session.sliders.slice(),
      history: session.history.slice(),
    };
    try {
      const added = [];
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
      return { ok: false, error: error.message };
    }
  });

  ipcMain.handle('cas:slider', async (_, slider = {}) => {
    try {
      const entry = session.setSlider(slider);
      notify('slider');
      return { ok: true, slider: entry };
    } catch (error) {
      return { ok: false, error: error.message };
    }
  });

  ipcMain.handle('cas:scene', async (_, action = 'get', payload = {}) => {
    try {
      if (action === 'get' || action === 'status') {
        return { ok: true, snapshot: session.snapshot() };
      }
      if (action === 'open') {
        notify('open', { openPanel: true, tab: payload.tab || 'notebook' });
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
        session.clearScene();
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
      return { ok: false, error: error.message };
    }
  });

  ipcMain.handle('cas:save', async (_, workspacePath, fileName) => {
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
      return { ok: false, error: error.message };
    }
  });

  ipcMain.handle('cas:load', async (_, filePath) => {
    try {
      if (!toolFiles) return { ok: false, error: 'Filesystem unavailable' };
      const raw = await toolFiles.read(filePath, 'utf8');
      const data = JSON.parse(raw);
      const snap = session.loadSnapshot(data);
      notify('load', { openPanel: true });
      return { ok: true, snapshot: snap };
    } catch (error) {
      return { ok: false, error: error.message };
    }
  });

  ipcMain.handle('cas:export', async (_, workspacePath, options = {}) => {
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
      return { ok: false, error: error.message };
    }
  });

  ipcMain.handle('cas:guide', (_, category) => {
    if (category && Object.hasOwn(CAS_GUIDE, category)) {
      return { ok: true, category, guide: CAS_GUIDE[category] };
    }
    return { ok: true, categories: Object.keys(CAS_GUIDE), guide: CAS_GUIDE };
  });

  return { session };
};
