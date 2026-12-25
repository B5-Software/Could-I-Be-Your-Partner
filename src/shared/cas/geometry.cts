/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';

import type { CasSceneObject, GeometryContext } from './types.cjs';

const sub = (a: number[], b: number[]): number[] => a.map((value, i) => value - b[i]);
const plus = (a: number[], b: number[], t = 1): number[] => a.map((value, i) => value + t * b[i]);
const length = (a: number[]): number => Math.hypot(...a);
const dot = (a: number[], b: number[]): number => a.reduce((sum, v, i) => sum + v * b[i], 0);
function unit(a: number[]): number[] {
  const size = length(a);
  if (!size) throw Error('方向向量长度不能为 0');
  return a.map((v) => v / size);
}
const perp = ([x, y]: number[]): number[] => [-y, x];
const cross = ([a, b, c]: number[], [x, y, z]: number[]): number[] => [
  b * z - c * y,
  c * x - a * z,
  a * y - b * x,
];

function geometry(
  command: string,
  args: string[],
  { add, point, num, session, expression, features, ast, evaluateReal, scope, id }: GeometryContext,
): boolean {
  const object = (ref: string): CasSceneObject | undefined =>
    session.objects.find((o) => o.id === ref);
  const asLine = (ref: string): [number[], number[]] | null => {
    const o = object(ref);
    if (!o || !['line', 'segment', 'ray', 'vector'].includes(o.kind)) return null;
    const [a, b] = o.points as number[][];
    return [a, unit(sub(b, a))];
  };
  const outputPoint = (p: number[], index?: number): void =>
    add(p.length === 3 ? 'point3d' : 'point', {
      points: p,
      ...(index != null
        ? {
            id: id ? id + '_' + index : undefined,
            label: '(' + p.map((v) => +v.toFixed(5)).join(', ') + ')',
          }
        : {}),
    });
  switch (command) {
    case 'cylinder':
    case 'cone': {
      const start = point(args[0]),
        end = point(args[1]),
        r = num(args[2]);
      if (start.length !== 3 || end.length !== 3 || !(r > 0))
        throw Error('请指定两个三维端点和正半径');
      const axis = sub(end, start),
        a = unit(axis);
      const b = unit(cross(a, Math.abs(a[2]) < 0.9 ? [0, 0, 1] : [0, 1, 0]));
      const c = cross(a, b);
      const coords = start.map(
        (v, i) =>
          '(' +
          v +
          ')+(' +
          axis[i] +
          ')*v+' +
          r +
          '*' +
          (command === 'cone' ? '(1-v)*' : '') +
          '((' +
          b[i] +
          ')*cos(u)+(' +
          c[i] +
          ')*sin(u))',
      );
      add('surface3d', {
        exprX: coords[0],
        exprY: coords[1],
        exprZ: coords[2],
        uMin: 0,
        uMax: Math.PI * 2,
        vMin: 0,
        vMax: 1,
      });
      break;
    }
    case 'ellipse':
    case 'hyperbola': {
      const a = point(args[0]),
        b = point(args[1]),
        semi = num(args[2]);
      const radial = (p: number[]): string => 'sqrt((x-(' + p[0] + '))^2+(y-(' + p[1] + '))^2)';
      const eq =
        command === 'ellipse'
          ? radial(a) + '+' + radial(b)
          : 'abs(' + radial(a) + '-' + radial(b) + ')';
      add('implicit2d', { expr: eq + '-' + 2 * semi });
      break;
    }
    case 'orthogonalline':
    case 'perpendicularline':
    case 'parallelline':
    case 'perpendicularbisector': {
      const bisect = command === 'perpendicularbisector';
      const a = point(args[0]),
        b = bisect ? point(args[1]) : null;
      const d = bisect ? sub(b!, a) : asLine(args[1])?.[1];
      if (!d || d.length !== 2) throw Error('请指定平面上的点与直线');
      const origin = bisect ? plus(a, d, 0.5) : a;
      add('line', { points: [origin, plus(origin, command === 'parallelline' ? d : perp(d))] });
      break;
    }
    case 'translate':
    case 'rotate':
    case 'dilate':
    case 'reflect': {
      const p = point(args[0]);
      if (command === 'translate') {
        const vector = object(args[1])?.points as number[][] | undefined;
        outputPoint(
          plus(p, vector && Array.isArray(vector[0]) ? sub(vector[1], vector[0]) : point(args[1])),
        );
      } else {
        const origin =
          command === 'reflect' ? point(args[1]) : args[2] ? point(args[2]) : p.map(() => 0);
        const value = command === 'reflect' ? -1 : num(args[1]),
          rel = sub(p, origin);
        outputPoint(
          command === 'rotate'
            ? plus(plus(origin, rel, Math.cos(value)), perp(rel), Math.sin(value))
            : plus(origin, rel, value),
        );
      }
      break;
    }
    case 'intersect': {
      const [a, b] = args.map(object);
      const l = asLine(args[0]),
        m = asLine(args[1]);
      let pts: number[][] = [];
      if (l && m) {
        const det = dot(l[1], perp(m[1]));
        if (Math.abs(det) > 1e-10) pts = [plus(l[0], l[1], dot(sub(m[0], l[0]), perp(m[1])) / det)];
      } else if (a?.kind === 'circle' && b?.kind === 'circle') {
        const diff = sub(b.center!, a.center!),
          d = length(diff);
        if (d > 0) {
          const t = (d * d + a.radius! * a.radius! - b.radius! * b.radius!) / (2 * d);
          const h = Math.sqrt(Math.max(0, a.radius! * a.radius! - t * t));
          const base = plus(a.center!, unit(diff), t);
          if (Math.abs(t) <= a.radius!)
            pts =
              h === 0
                ? [base]
                : [plus(base, perp(unit(diff)), h), plus(base, perp(unit(diff)), -h)];
        }
      } else if ((l || m) && (a?.kind === 'circle' || b?.kind === 'circle')) {
        const circle = (l ? b : a)!,
          [start, dir] = (l || m)!;
        const foot = plus(start, dir, dot(sub(circle.center!, start), dir));
        const distance = length(sub(foot, circle.center!));
        const h = Math.sqrt(circle.radius! ** 2 - distance ** 2);
        if (distance <= circle.radius!)
          pts = h === 0 ? [foot] : [plus(foot, dir, h), plus(foot, dir, -h)];
      } else {
        const functions = args.slice(0, 2).map((ref): ((x: number) => number) => {
          const line = asLine(ref);
          if (line && line[1][0] !== 0)
            return (x) => line[0][1] + ((x - line[0][0]) * line[1][1]) / line[1][0];
          const node = ast(expression(object(ref)?.expr || ref));
          return (x) => evaluateReal(node, { ...scope, x });
        });
        const { xMin, xMax } = session.viewport2d;
        pts = features(
          (x) => functions[0](x) - functions[1](x),
          args.length === 4 ? num(args[2]) : xMin,
          args.length === 4 ? num(args[3]) : xMax,
        )
          .filter((p) => p.kind.includes('零'))
          .map((p) => [p.x, functions[0](p.x)]);
      }
      if (!pts.length) throw Error('当前范围内未找到交点');
      if (args.length === 3) pts = pts.slice(num(args[2]) - 1, num(args[2]));
      if (pts.length === 1) outputPoint(pts[0]);
      else pts.forEach(outputPoint);
      break;
    }
    default:
      return false;
  }
  return true;
}
module.exports = { geometry };
