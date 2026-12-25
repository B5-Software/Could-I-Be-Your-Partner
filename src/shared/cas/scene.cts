/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';

// World-space geometry, shared by the native panel and headless SVG export.
import type {
  CasSceneObject,
  FormatModule,
  ParserModule,
  PlotsModule,
  Viewport2d,
} from './types.cjs';

const { parse } = require('./parser.cjs') as ParserModule;
const { evaluateReal } = require('./format.cjs') as FormatModule;
const { features } = require('./plots.cjs') as PlotsModule;
const TAU = 2 * Math.PI;
const finite = (p: number[]): boolean => p.length === 2 && p.every(Number.isFinite);

function contours(
  fn: (x: number, y: number) => number,
  { xMin, xMax, yMin, yMax }: Viewport2d,
  n = 128,
): number[][][] {
  const lines: number[][][] = [];
  const dx = (xMax - xMin) / n;
  const dy = (yMax - yMin) / n;
  const rows = [new Float64Array(n + 1), new Float64Array(n + 1)];
  for (let j = 0; j <= n; j++) {
    const bottom = rows[(j + 1) % 2];
    const top = rows[j % 2];
    const y = yMin + j * dy;
    for (let i = 0; i <= n; i++) {
      const x = xMin + i * dx;
      top[i] = fn(x, y);
      if (!i || !j) continue;
      const a = bottom[i - 1],
        b = bottom[i],
        c = top[i],
        d = top[i - 1];
      const mask = Number(a < 0) + 2 * Number(b < 0) + 4 * Number(c < 0) + 8 * Number(d < 0);
      if (!mask || mask === 15 || ![a, b, c, d].every(Number.isFinite)) continue;
      // Marching squares, resolve saddle cells at their centre.
      const points: number[][] = [];
      if (a < 0 !== b < 0) points.push([x - dx + (dx * a) / (a - b), y - dy]);
      if (b < 0 !== c < 0) points.push([x, y - dy + (dy * b) / (b - c)]);
      if (c < 0 !== d < 0) points.push([x - dx + (dx * d) / (d - c), y]);
      if (d < 0 !== a < 0) points.push([x - dx, y - dy + (dy * a) / (a - d)]);
      if (points.length === 4) {
        if (fn(x - dx / 2, y - dy / 2) < 0 !== a < 0) points.unshift(points.pop()!);
        lines.push(points.splice(2));
      }
      lines.push(points);
    }
  }
  return lines;
}

function sample2d(
  obj: CasSceneObject,
  viewport: Viewport2d,
  variables: Record<string, number> = {},
): { paths: number[][][]; markers: number[][] } {
  const { xMin, xMax, yMin, yMax } = viewport;
  const width = xMax - xMin,
    height = yMax - yMin;
  const scope: Record<string, number> = { ...variables };
  const paths: number[][][] = [],
    markers: number[][] = [];
  const result: { paths: number[][][]; markers: number[][] } = { paths, markers };
  const { kind, points: pts } = obj;
  const curve = (start: number, end: number, at: (t: number) => number[], n = 576): void => {
    if (!(end > start)) return;
    let segment: number[][] = [];
    function flush(): void {
      if (segment.length > 1) paths.push(segment);
      segment = [];
    }
    for (let i = 0; i <= n; i++) {
      const t = start + ((end - start) * i) / n;
      const p = at(t);
      if (!finite(p)) {
        flush();
        continue;
      }
      const q = segment.at(-1);
      if (q && (Math.abs(p[1] - q[1]) > height * 0.66 || Math.abs(p[0] - q[0]) > width * 0.66)) {
        // Don't connect across poles, but keep steep linear segments.
        const mid = at(t - (end - start) / (2 * n));
        if (
          !finite(mid) ||
          Math.abs(2 * mid[1] - p[1] - q[1]) > height * 0.4 ||
          Math.abs(2 * mid[0] - p[0] - q[0]) > width * 0.4
        )
          flush();
      }
      segment.push(p);
    }
    flush();
  };
  if (kind === 'point') {
    if (finite(pts as number[])) markers.push(pts as number[]);
  } else if (kind === 'circle') {
    const [cx, cy] = obj.center!;
    curve(0, TAU, (t) => [cx + obj.radius! * Math.cos(t), cy + obj.radius! * Math.sin(t)], 192);
  } else if (Array.isArray(pts)) {
    const polyPts = pts as number[][];
    if ((kind === 'line' || kind === 'ray') && polyPts.length === 2) {
      const [a, b] = polyPts;
      const dx = b[0] - a[0],
        dy = b[1] - a[1];
      const factor =
        Math.hypot(
          Math.max(Math.abs(xMin - a[0]), Math.abs(xMax - a[0])),
          Math.max(Math.abs(yMin - a[1]), Math.abs(yMax - a[1])),
        ) / (Math.hypot(dx, dy) || 1);
      paths.push([
        kind === 'ray' ? a : [a[0] - factor * dx, a[1] - factor * dy],
        [a[0] + factor * dx, a[1] + factor * dy],
      ]);
    } else if (polyPts.every(finite)) {
      paths.push(kind === 'polygon' ? [...polyPts, polyPts[0]] : polyPts);
    }
  } else if (kind === 'parametric2d') {
    const ax = parse(obj.exprX),
      ay = parse(obj.exprY);
    curve(obj.tMin!, obj.tMax!, (t) => {
      scope[obj.varName || 't'] = t;
      return [evaluateReal(ax, scope), evaluateReal(ay, scope)];
    });
  } else {
    const ast = parse(obj.expr);
    const fn = (x: number): number => {
      scope[obj.varName || 'x'] = x;
      return evaluateReal(ast, scope);
    };
    if (kind === 'implicit2d') {
      result.paths = contours((x, y) => {
        scope.y = y;
        return fn(x);
      }, viewport);
    } else if (kind === 'polar') {
      curve(obj.tMin!, obj.tMax!, (t) => {
        scope.t = scope.theta = t;
        const r = fn(t);
        return [r * Math.cos(t), r * Math.sin(t)];
      });
    } else if (kind === 'tangent') {
      const x = obj.x0!,
        h = Math.max(1, Math.abs(x)) * 1e-6;
      const y = fn(x),
        slope = (fn(x + h) - fn(x - h)) / (2 * h);
      if (finite([y, slope])) {
        paths.push([xMin, xMax].map((v) => [v, y + slope * (v - x)]));
        markers.push([x, y]);
      }
    } else {
      const a = obj.a ?? xMin,
        b = obj.b ?? xMax;
      const start = Math.max(xMin, Math.min(a, b));
      const end = Math.min(xMax, Math.max(a, b));
      curve(start, end, (x) => [x, fn(x)]);
      if (kind === 'integral') {
        for (const segment of paths) {
          segment.unshift([segment[0][0], 0]);
          segment.push([segment.at(-1)![0], 0]);
        }
      } else if (kind === 'function2d') {
        for (const p of features(fn, start, end, 256)) {
          if (yMin <= p.y && p.y <= yMax) markers.push([p.x, p.y]);
        }
      }
    }
  }
  return result;
}

module.exports = { sample2d };
