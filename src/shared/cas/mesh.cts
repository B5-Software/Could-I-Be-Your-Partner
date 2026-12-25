/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';

import type { FormatModule, ParserModule, CasSceneObject, Viewport2d } from './types.cjs';

const { parse } = require('./parser.cjs') as ParserModule;
const { evaluateReal } = require('./format.cjs') as FormatModule;

const lerp = (a: number[], b: number[], t: number): number[] => a.map((v, i) => v + (b[i] - v) * t);
function sample3d(
  obj: CasSceneObject,
  viewport: Viewport2d,
  variables: Record<string, number> = {},
): number[][][] {
  const scope: Record<string, number> = { ...variables };
  const { xMin, xMax, yMin, yMax } = viewport;
  const span = Math.max(xMax - xMin, yMax - yMin);
  const faces: number[][][] = [];
  const emit = (...vertices: number[][]): void => {
    if (
      vertices.every((p) => p.every(Number.isFinite)) &&
      vertices.every((p) => p.every((v, i) => Math.abs(v - vertices[0][i]) < span * 4))
    )
      faces.push(vertices);
  };
  if (obj.points) {
    if (obj.kind === 'point3d') emit(obj.points as number[]);
    else if (obj.kind === 'polygon3d') emit(...(obj.points as number[][]));
    else {
      const polyline = obj.points as number[][];
      const [a, b] = polyline;
      if (['line3d', 'ray3d'].includes(obj.kind)) {
        const length = Math.hypot(...a.map((v, i) => v - b[i])) || 1;
        const scale = (span * 1.6) / length;
        emit(obj.kind === 'line3d' ? lerp(a, b, -scale) : a, lerp(a, b, scale));
      } else for (let i = 1; i < polyline.length; i++) emit(polyline[i - 1], polyline[i]);
    }
    return faces;
  }
  const coords = obj.exprX ? [obj.exprX, obj.exprY, obj.exprZ].map(parse) : null;
  const at = (): number[] => coords!.map((node) => evaluateReal(node, scope));
  if (obj.kind === 'curve3d') {
    let last: number[] | undefined;
    for (let i = 0; i <= 400; i++) {
      scope[obj.varName || 't'] = obj.tMin! + ((obj.tMax! - obj.tMin!) * i) / 400;
      const p = at();
      if (last && Math.hypot(...last.map((v, j) => p[j] - v)) < span * 0.6) emit(last, p);
      last = p;
    }
    return faces;
  }
  const ast = coords ? null : parse(obj.expr);
  if (obj.kind === 'implicit3d') {
    // Split each voxel consistently along its main diagonal, then interpolate
    // the zero set on tetrahedron edges. Two layers suffice for the entire grid.
    const n = 24;
    const tetra = [
      [0, 1, 3, 7],
      [0, 3, 2, 7],
      [0, 2, 6, 7],
      [0, 6, 4, 7],
      [0, 4, 5, 7],
      [0, 5, 1, 7],
    ];
    type GridNode = { point: number[]; v: number };
    let previous: GridNode[][] | undefined;
    for (let k = 0; k <= n; k++) {
      const layer: GridNode[][] = [];
      for (let j = 0; j <= n; j++) {
        const row: GridNode[] = [];
        layer.push(row);
        for (let i = 0; i <= n; i++) {
          scope.x = xMin + ((xMax - xMin) * i) / n;
          scope.y = yMin + ((yMax - yMin) * j) / n;
          scope.z = span * (k / n - 0.5);
          row.push({ point: [scope.x, scope.y, scope.z], v: evaluateReal(ast, scope) });
          if (!k || !i || !j) continue;
          const cube: GridNode[] = [
            previous![j - 1][i - 1],
            previous![j - 1][i],
            previous![j][i - 1],
            previous![j][i],
            layer[j - 1][i - 1],
            layer[j - 1][i],
            row[i - 1],
            row[i],
          ];
          if (
            !cube.every((c) => Number.isFinite(c.v)) ||
            cube.every((c) => c.v >= 0) ||
            cube.every((c) => c.v < 0)
          )
            continue;
          for (const t of tetra) {
            const a: GridNode[] = [],
              b: GridNode[] = [];
            for (const index of t) (cube[index].v < 0 ? a : b).push(cube[index]);
            if (!a.length || !b.length) continue;
            const vertices: number[][] = [];
            for (const p of a)
              for (const q of b) vertices.push(lerp(p.point, q.point, p.v / (p.v - q.v)));
            if (vertices.length === 4) [vertices[2], vertices[3]] = [vertices[3], vertices[2]];
            emit(...vertices);
          }
        }
      }
      previous = layer;
    }
    return faces;
  }
  const n = 36;
  let prev: number[][] | undefined;
  for (let i = 0; i <= n; i++) {
    const row: number[][] = [];
    for (let j = 0; j <= n; j++) {
      let p: number[];
      if (coords) {
        scope[obj.uName || 'u'] = obj.uMin! + ((obj.uMax! - obj.uMin!) * i) / n;
        scope[obj.vName || 'v'] = obj.vMin! + ((obj.vMax! - obj.vMin!) * j) / n;
        p = at();
      } else {
        scope.x = xMin + ((xMax - xMin) * i) / n;
        scope.y = yMin + ((yMax - yMin) * j) / n;
        p = [scope.x, scope.y, evaluateReal(ast, scope)];
      }
      row.push(p);
      if (i && j) emit(prev![j - 1], prev![j], p, row[j - 1]);
    }
    prev = row;
  }
  return faces;
}
module.exports = { sample3d };
