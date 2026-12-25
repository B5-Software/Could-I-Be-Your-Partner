/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';

import type {
  AddObjectSpec,
  AstNode,
  CalculusModule,
  CasSceneObject,
  CasSessionLike,
  FeaturePoint,
  FormatModule,
  GeometryContext,
  ParserModule,
} from './types.cjs';

const { parse } = require('./parser.cjs') as ParserModule;
const { evaluateReal, toAscii } = require('./format.cjs') as FormatModule;
const { diff } = require('./calculus.cjs') as CalculusModule;
const { geometry } = require('./geometry.cjs') as {
  geometry(command: string, args: string[], ctx: GeometryContext): boolean;
};

function split(input: string, delimiters = ','): string[] {
  const parts: string[] = [];
  let depth = 0,
    from = 0;
  for (let i = 0; i < input.length; i++) {
    const c = input[i];
    if ('([{'.includes(c)) depth++;
    if (')]}'.includes(c)) depth--;
    if (depth < 0) throw Error('括号不匹配');
    if (!depth && delimiters.includes(c)) {
      parts.push(input.slice(from, i).trim());
      from = i + 1;
    }
  }
  if (depth) throw Error('缺少右括号');
  parts.push(input.slice(from).trim());
  return parts;
}
function features(fn: (x: number) => number, lo: number, hi: number, n = 600): FeaturePoint[] {
  const out: FeaturePoint[] = [];
  if (!(hi > lo) || !Number.isFinite(hi - lo)) return out;
  const dx = (hi - lo) / n;
  const add = (x: number, y: number, kind: string): void => {
    if (!Number.isFinite(y) || out.length >= 200) return;
    const near = out.find((p) => Math.abs(p.x - x) < dx * 1e-4);
    if (near) {
      if (!near.kind.includes(kind)) near.kind += ' · ' + kind;
      return;
    }
    out.push({ x, y, kind });
  };
  let prev = NaN,
    y = fn(lo);
  for (let i = 0; i < n && out.length < 200; i++) {
    const x = lo + dx * i,
      next = fn(x + dx);
    if (y === 0 && (Math.abs(next) > 0 || Math.abs(prev) > 0)) add(x, 0, '零点');
    if (i === n - 1 && next === 0 && y !== 0) add(hi, 0, '零点');
    if (Number.isFinite(y) && Number.isFinite(next) && y * next < 0) {
      let a = x,
        b = x + dx;
      for (let k = 0; k < 44; k++) {
        const m = (a + b) / 2,
          f = fn(m);
        if (!Number.isFinite(f)) {
          a = NaN;
          break;
        }
        if (f * y > 0) a = m;
        else b = m;
      }
      const root = (a + b) / 2;
      if (
        Number.isFinite(root) &&
        Math.abs(fn(root)) <= 1e-7 * Math.max(1, Math.min(Math.abs(y), Math.abs(next)))
      )
        add(root, 0, '零点');
    }
    const sign = prev > y && next >= y ? 1 : prev < y && next <= y ? -1 : 0;
    if (sign && Number.isFinite(prev + y + next)) {
      let a = x - dx,
        b = x + dx;
      for (let k = 0; k < 44; k++) {
        const m = a + (b - a) / 3,
          p = b - (b - a) / 3;
        if (sign * fn(m) < sign * fn(p)) b = p;
        else a = m;
      }
      const t = (a + b) / 2,
        v = fn(t);
      const d = dx * 0.02;
      if (
        sign * (fn(t - d) - v) > 0 &&
        sign * (fn(t + d) - v) > 0 &&
        Math.abs(v) <= 10 * Math.max(1, Math.abs(prev), Math.abs(y), Math.abs(next))
      ) {
        add(t, v, sign === 1 ? '极小值' : '极大值');
        if (Math.abs(v) < 1e-9) add(t, 0, '零点');
      }
    }
    prev = y;
    y = next;
  }
  return out;
}

function plotStatements(
  session: CasSessionLike,
  source: unknown,
  view = '2d',
  style: AddObjectSpec = {},
): CasSceneObject[] {
  const statements = split(String(source), ';\n').filter(Boolean);
  if (!statements.length || statements.length > 128) throw Error('一次请输入 1 至 128 条绘图语句');
  const added: CasSceneObject[] = [];
  const scope = session.getNumericScope();
  const ast = (text: string): AstNode => session.expandUserDefs(parse(text));
  const num = (text: string): number => {
    const n = evaluateReal(ast(text), scope);
    if (!Number.isFinite(n)) throw Error('需要有限数值：' + text);
    return n;
  };
  function point(s: string): number[] {
    const p = session.objects.find((o) => o.id === s && /^point/.test(o.kind));
    if (p) return p.points as number[];
    if (!/^\(.*\)$/.test(s)) throw Error('未知点：' + s);
    const values = split(s.slice(1, -1)).map(num);
    if (values.length < 2 || values.length > 3) throw Error('点需要两个或三个坐标');
    return values;
  }
  function expression(s: string): string {
    let text = s;
    if (session.funcs.has(s)) text = s + '(' + session.funcs.get(s)!.params.join(',') + ')';
    if (session.funcs.size || session.vars.size) text = toAscii(ast(text));
    return text;
  }
  for (const raw of statements) {
    let text = raw,
      id = style.id;
    const definition = /^([A-Za-z_]\w*)\s*\(([\w,\s]+)\)\s*:?=\s*(.+)$/.exec(text);
    if (definition) {
      const [, name, params, body] = definition;
      const def = session.evaluate(name + '(' + params + ') := ' + body);
      if (!def.ok) throw Error(def.error);
      const axes = params.includes(',') ? 'x,y' : 'x';
      text = expression(name + '(' + axes + ')');
      if (axes === 'x,y') text = 'z=' + text;
      id = name;
    } else {
      const assign = /^([A-Za-z_]\w*)\s*(?::=|:|=)\s*(.+)$/.exec(text);
      if (assign && !['x', 'y', 'z'].includes(assign[1])) {
        id = assign[1];
        text = assign[2];
        if (!text.includes(',') && !/\b[xyz]\b/.test(text)) {
          const value = evaluateReal(ast(text), scope);
          if (Number.isFinite(value)) {
            const def = session.evaluate(id + ' := ' + text);
            if (!def.ok) throw Error(def.error);
            scope[id] = value;
            continue;
          }
        }
      }
    }
    const add = (kind: string, fields: AddObjectSpec = {}): void => {
      const spec: AddObjectSpec = { ...style, kind, label: style.label || raw, id, ...fields };
      for (const key of ['expr', 'exprX', 'exprY', 'exprZ'] as const) {
        const value = spec[key];
        if (value) spec[key] = expression(value);
      }
      added.push(session.addObject(spec));
    };
    const cmd = /^([A-Za-z\u4e00-\u9fff]+)\s*[(\[]([\s\S]*)[)\]]$/.exec(text);
    const args = cmd ? split(cmd[2]) : [];
    const aliases: Record<string, string> = {
      曲线: 'curve',
      曲面: 'surface',
      函数: 'function',
      球面: 'sphere',
      球: 'sphere',
      线段: 'segment',
      直线: 'line',
      多边形: 'polygon',
      向量: 'vector',
      圆: 'circle',
      中点: 'midpoint',
      平面: 'plane',
      零点: 'root',
      极值点: 'extremum',
      切线: 'tangent',
      积分: 'integral',
      导数: 'derivative',
      点: 'point',
      交点: 'intersect',
      垂线: 'perpendicularline',
      中垂线: 'perpendicularbisector',
      平行线: 'parallelline',
      椭圆: 'ellipse',
      双曲线: 'hyperbola',
      圆锥: 'cone',
      圆柱: 'cylinder',
      平移: 'translate',
      旋转: 'rotate',
      位似: 'dilate',
    };
    const command = cmd ? aliases[cmd[1]] || cmd[1].toLowerCase() : '';
    if (
      command &&
      geometry(command, args, {
        add,
        point,
        num,
        session,
        expression,
        features,
        ast,
        evaluateReal,
        scope,
        id,
      })
    )
      continue;
    if (
      (/^\(.*\)$/.test(text) && split(text.slice(1, -1)).length > 1) ||
      ['midpoint', 'point'].includes(command)
    ) {
      let p = point(
        command
          ? command === 'point' && args.length >= 2
            ? '(' + args.join(',') + ')'
            : args[0]
          : text,
      );
      if (command === 'midpoint') {
        const q = point(args[1]);
        p = p.map((v, i) => (v + q[i]) / 2);
      }
      add(p.length === 3 ? 'point3d' : 'point', { points: p });
      continue;
    }
    if (['segment', 'line', 'vector', 'polygon', 'polyline', 'ray'].includes(command)) {
      const pts = args.map(point);
      if (pts.length === 1 && command === 'vector') pts.unshift(pts[0].map(() => 0));
      if (pts.length < 2 || pts.some((p) => p.length !== pts[0].length))
        throw Error('请提供同维度的点');
      add(command + (pts[0].length === 3 ? '3d' : ''), { points: pts });
      continue;
    }
    if (['circle', 'sphere'].includes(command)) {
      const center = point(args[0]);
      const radius =
        /^\(/.test(args[1]) || session.objects.some((o) => o.id === args[1])
          ? Math.hypot(...point(args[1]).map((v, i) => v - center[i]))
          : num(args[1]);
      if (!(radius > 0)) throw Error('半径必须大于 0');
      if (command === 'circle') {
        add('circle', { center, radius });
        continue;
      }
      const [x, y, z = 0] = center;
      add('surface3d', {
        exprX: x + '+(' + radius + ')*cos(u)*cos(v)',
        exprY: y + '+(' + radius + ')*sin(u)*cos(v)',
        exprZ: z + '+(' + radius + ')*sin(v)',
        uMin: 0,
        uMax: 2 * Math.PI,
        vMin: -Math.PI / 2,
        vMax: Math.PI / 2,
      });
      continue;
    }
    if (command === 'plane' && args.length === 3) {
      const [a, b, c] = args.map(point);
      if ([a, b, c].some((p) => p.length !== 3)) throw Error('平面需要三个三维点');
      const v = a.map((n, i) => b[i] - n),
        w = a.map((n, i) => c[i] - n);
      const normal = v.map(
        (_, i) => v[(i + 1) % 3] * w[(i + 2) % 3] - v[(i + 2) % 3] * w[(i + 1) % 3],
      );
      if (!Math.hypot(...normal)) throw Error('三点共线');
      text = normal.map((n, i) => '(' + n + ')*(' + 'xyz'[i] + '-(' + a[i] + '))').join('+') + '=0';
    } else if (command === 'plane' || command === 'implicitcurve' || command === 'implicitsurface')
      text = args[0];
    if (command === 'curve') {
      const start = args.length - 3;
      if (![2, 3].includes(start)) throw Error('Curve(x(t), y(t), [z(t),] t, 起点, 终点)');
      add(start === 3 ? 'curve3d' : 'parametric2d', {
        exprX: args[0],
        exprY: args[1],
        exprZ: start === 3 ? args[2] : '',
        varName: args[start],
        tMin: num(args[start + 1]),
        tMax: num(args[start + 2]),
      });
      continue;
    }
    if (command === 'surface') {
      if (args.length === 2) {
        const fn = expression(args[0]);
        add('surface3d', {
          exprX: 'x',
          exprY: '(' + fn + ')*cos(v)',
          exprZ: '(' + fn + ')*sin(v)',
          uName: 'x',
          uMin: session.viewport3d.xMin,
          uMax: session.viewport3d.xMax,
          vMin: 0,
          vMax: num(args[1]),
        });
        continue;
      }
      if (args.length !== 9) throw Error('Surface(X, Y, Z, u, 起点, 终点, v, 起点, 终点)');
      add('surface3d', {
        exprX: args[0],
        exprY: args[1],
        exprZ: args[2],
        uName: args[3],
        uMin: num(args[4]),
        uMax: num(args[5]),
        vName: args[6],
        vMin: num(args[7]),
        vMax: num(args[8]),
      });
      continue;
    }
    if (['function', 'integral'].includes(command) && args.length === 3) {
      add(command === 'integral' ? 'integral' : 'function2d', {
        expr: args[0],
        a: num(args[1]),
        b: num(args[2]),
      });
      continue;
    }
    if (command === 'tangent') {
      add('tangent', { expr: args[1], x0: num(args[0]) });
      continue;
    }
    if (['root', 'roots', 'extremum'].includes(command)) {
      const f = ast(expression(args[0]));
      const { xMin, xMax } = session.viewport2d;
      const pts = features(
        (x) => evaluateReal(f, { ...scope, x }),
        args.length > 2 ? num(args[1]) : xMin,
        args.length > 2 ? num(args[2]) : xMax,
      );
      for (const p of pts.filter((p) => p.kind.includes(command === 'extremum' ? '极' : '零'))) {
        add('point', {
          points: [p.x, p.y],
          label: p.kind,
          id: id ? id + '_' + added.length : undefined,
        });
      }
      continue;
    }
    if (['derivative', 'diff'].includes(command)) {
      const order = args[1] && args[1] !== 'x' ? num(args[1]) : 1;
      if (!Number.isInteger(order) || order < 1 || order > 10) throw Error('阶数应为 1 到 10');
      text = toAscii(diff(ast(expression(args[0])), 'x', order));
    }
    const eq = /^(.+?)(?<![<>!])=(?!=)(.+)$/.exec(text);
    if (
      eq &&
      (!cmd?.[2]?.includes('=') || ['implicitcurve', 'implicitsurface', 'plane'].includes(command))
    ) {
      const left = eq[1].trim(),
        right = eq[2].trim();
      if (left === 'z') add('surface3d', { expr: right });
      else if (left === 'y' && view === '2d' && !/\bz\b/.test(right))
        add('function2d', { expr: right });
      else
        add(
          view === '3d' ||
            /\bz\b/.test(text) ||
            command === 'plane' ||
            command === 'implicitsurface'
            ? 'implicit3d'
            : 'implicit2d',
          { expr: '(' + left + ')-(' + right + ')' },
        );
    } else add(view === '3d' ? 'surface3d' : 'function2d', { expr: text });
  }
  return added;
}
module.exports = { plotStatements, features };
