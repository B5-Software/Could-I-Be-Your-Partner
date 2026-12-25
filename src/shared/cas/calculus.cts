/* SPDX-License-Identifier: GPL-3.0-or-later; Copyright (c) 2026 B5-Software */
'use strict';

import type {
  AlgebraModule,
  AstNode,
  DefiniteIntegralResult,
  FormatModule,
  LimitResult,
  OdeResult,
  ParserModule,
  RationalModule,
  VecNode,
} from './types.cjs';

const { Rational, factorial } = require('./rational.cjs') as RationalModule;
const { numNode, symNode, addNode, mulNode, powNode, fnNode, vecNode } =
  require('./parser.cjs') as ParserModule;
const {
  isExactNum,
  isZeroNode,
  isOneNode,
  isIntNode,
  containsVar,
  subs,
  simplify,
  expand,
  splitFraction,
  toPoly,
  fromPoly,
  polyDivMod,
} = require('./algebra.cjs') as AlgebraModule;
const { evaluateReal } = require('./format.cjs') as FormatModule;

function diffOnce(node: AstNode, v: string): AstNode {
  node = simplify(node);
  if (!containsVar(node, v)) return numNode(0n);
  if (node.type === 'sym') return node.name === v ? numNode(1n) : numNode(0n);
  if (node.type === 'vec') return vecNode(node.items.map((x) => diffOnce(x, v)));
  if (node.type === 'add') return simplify(addNode(node.args.map((a) => diffOnce(a, v))));
  if (node.type === 'mul') {
    const terms: AstNode[] = [];
    for (let i = 0; i < node.args.length; i++) {
      const di = diffOnce(node.args[i], v);
      if (isZeroNode(di)) continue;
      const prod = node.args.map((f, j) => (j === i ? di : f));
      terms.push(mulNode(prod));
    }
    return terms.length ? simplify(addNode(terms)) : numNode(0n);
  }
  if (node.type === 'pow') {
    const u = node.base;
    const w = node.exp;
    const uHas = containsVar(u, v);
    const wHas = containsVar(w, v);
    if (!wHas) {
      // d/dv(u^c) = c * u^(c-1) * u'
      const du = diffOnce(u, v);
      return simplify(mulNode([w, powNode(u, addNode([w, numNode(-1n)])), du]));
    }
    if (!uHas) {
      // d/dv(c^w) = c^w * ln(c) * w'
      const dw = diffOnce(w, v);
      const lnBase = u.type === 'sym' && u.name === 'e' ? numNode(1n) : fnNode('ln', [u]);
      return simplify(mulNode([powNode(u, w), lnBase, dw]));
    }
    // General logarithmic differentiation: u^w * (w'*ln(u) + w*u'/u)
    const du = diffOnce(u, v);
    const dw = diffOnce(w, v);
    return simplify(
      mulNode([
        powNode(u, w),
        addNode([mulNode([dw, fnNode('ln', [u])]), mulNode([w, du, powNode(u, numNode(-1n))])]),
      ]),
    );
  }
  if (node.type === 'fn' && node.args.length === 1) {
    const u = node.args[0];
    const du = diffOnce(u, v);
    if (isZeroNode(du)) return numNode(0n);
    const one = numNode(1n);
    const negOne = numNode(-1n);
    const half = numNode(new Rational(1n, 2n));
    let outer: AstNode;
    switch (node.name) {
      case 'sin':
        outer = fnNode('cos', [u]);
        break;
      case 'cos':
        outer = mulNode([negOne, fnNode('sin', [u])]);
        break;
      case 'tan':
        outer = powNode(fnNode('cos', [u]), numNode(-2n));
        break;
      case 'cot':
        outer = mulNode([negOne, powNode(fnNode('sin', [u]), numNode(-2n))]);
        break;
      case 'sec':
        outer = mulNode([fnNode('sec', [u]), fnNode('tan', [u])]);
        break;
      case 'csc':
        outer = mulNode([negOne, fnNode('csc', [u]), fnNode('cot', [u])]);
        break;
      case 'asin':
        outer = powNode(
          addNode([one, mulNode([negOne, powNode(u, numNode(2n))])]),
          numNode(new Rational(-1n, 2n)),
        );
        break;
      case 'acos':
        outer = mulNode([
          negOne,
          powNode(
            addNode([one, mulNode([negOne, powNode(u, numNode(2n))])]),
            numNode(new Rational(-1n, 2n)),
          ),
        ]);
        break;
      case 'atan':
        outer = powNode(addNode([one, powNode(u, numNode(2n))]), negOne);
        break;
      case 'sinh':
        outer = fnNode('cosh', [u]);
        break;
      case 'cosh':
        outer = fnNode('sinh', [u]);
        break;
      case 'tanh':
        outer = powNode(fnNode('cosh', [u]), numNode(-2n));
        break;
      case 'asinh':
        outer = powNode(addNode([powNode(u, numNode(2n)), one]), numNode(new Rational(-1n, 2n)));
        break;
      case 'acosh':
        outer = powNode(addNode([powNode(u, numNode(2n)), negOne]), numNode(new Rational(-1n, 2n)));
        break;
      case 'atanh':
        outer = powNode(addNode([one, mulNode([negOne, powNode(u, numNode(2n))])]), negOne);
        break;
      case 'exp':
        outer = fnNode('exp', [u]);
        break;
      case 'ln':
      case 'log':
        outer = powNode(u, negOne);
        break;
      case 'log10':
        outer = powNode(mulNode([u, fnNode('ln', [numNode(10n)])]), negOne);
        break;
      case 'log2':
        outer = powNode(mulNode([u, fnNode('ln', [numNode(2n)])]), negOne);
        break;
      case 'sqrt':
        outer = mulNode([half, powNode(u, numNode(new Rational(-1n, 2n)))]);
        break;
      case 'abs':
        outer = mulNode([u, powNode(fnNode('abs', [u]), negOne)]);
        break;
      case 'erf':
        outer = mulNode([
          numNode(2n),
          powNode(symNode('pi'), numNode(new Rational(-1n, 2n))),
          powNode(symNode('e'), mulNode([negOne, powNode(u, numNode(2n))])),
        ]);
        break;
      default:
        return fnNode('diff', [node, symNode(v)]);
    }
    return simplify(mulNode([outer, du]));
  }
  return fnNode('diff', [node, symNode(v)]);
}

function diff(node: AstNode, varName = 'x', order: number | string = 1): AstNode {
  const n = Math.max(0, Math.min(20, parseInt(String(order), 10) || 0));
  let cur = simplify(node);
  for (let i = 0; i < n; i++) cur = diffOnce(cur, varName);
  return cur;
}

function grad(node: AstNode, vars: string[]): VecNode {
  return vecNode(vars.map((v) => diff(node, v, 1)));
}

function jacobian(exprs: AstNode[], vars: string[]): VecNode {
  return vecNode(exprs.map((e) => vecNode(vars.map((v) => diff(e, v, 1)))));
}

function hessian(node: AstNode, vars: string[]): VecNode {
  return vecNode(vars.map((v1) => vecNode(vars.map((v2) => diff(diff(node, v1, 1), v2, 1)))));
}

// Match linear form a*v + b where a != 0 and a, b free of v
function matchLinear(node: AstNode, v: string): { a: AstNode; b: AstNode } | null {
  const d = diff(node, v, 1);
  if (containsVar(d, v) || isZeroNode(d)) return null;
  const b = simplify(subs(node, { [v]: numNode(0n) }));
  return { a: d, b };
}

function integrateElementary(node: AstNode, v: string, depth = 0): AstNode | null {
  if (depth > 8) return null;
  node = simplify(node);
  if (!containsVar(node, v)) return simplify(mulNode([node, symNode(v)]));
  if (node.type === 'sym' && node.name === v) {
    return simplify(mulNode([numNode(new Rational(1n, 2n)), powNode(symNode(v), numNode(2n))]));
  }
  if (node.type === 'add') {
    const parts: AstNode[] = [];
    for (const term of node.args) {
      const it = integrateElementary(term, v, depth + 1);
      if (!it) return null;
      parts.push(it);
    }
    return simplify(addNode(parts));
  }
  // Pull out constant factors
  if (node.type === 'mul') {
    const consts: AstNode[] = [];
    const vars: AstNode[] = [];
    for (const f of node.args) {
      if (containsVar(f, v)) vars.push(f);
      else consts.push(f);
    }
    if (consts.length && vars.length) {
      const inner = vars.length === 1 ? vars[0] : mulNode(vars);
      const res = integrateElementary(inner, v, depth + 1);
      if (res) return simplify(mulNode([...consts, res]));
    }
  }

  // Power rule: (a*v + b)^n
  if (node.type === 'pow') {
    const lin = matchLinear(node.base, v);
    if (lin && !containsVar(node.exp, v)) {
      if (isExactNum(node.exp) && node.exp.value.isNegOne()) {
        return simplify(
          mulNode([powNode(lin.a, numNode(-1n)), fnNode('ln', [fnNode('abs', [node.base])])]),
        );
      }
      const nPlus1 = simplify(addNode([node.exp, numNode(1n)]));
      return simplify(
        mulNode([powNode(mulNode([lin.a, nPlus1]), numNode(-1n)), powNode(node.base, nPlus1)]),
      );
    }
    // c^(a*v + b)
    if (!containsVar(node.base, v)) {
      const linExp = matchLinear(node.exp, v);
      if (linExp) {
        const lnBase =
          node.base.type === 'sym' && node.base.name === 'e'
            ? numNode(1n)
            : fnNode('ln', [node.base]);
        return simplify(mulNode([node, powNode(mulNode([linExp.a, lnBase]), numNode(-1n))]));
      }
    }
    // 1/(v^2 + a^2) -> (1/a)*atan(v/a)
    if (isExactNum(node.exp) && node.exp.value.isNegOne()) {
      const p = toPoly(node.base, v);
      if (p && p.length === 3 && p[1].isZero() && !p[0].isZero() && !p[2].isZero()) {
        const ratio = p[0].div(p[2]);
        if (!ratio.isNeg()) {
          const a = simplify(powNode(numNode(ratio), numNode(new Rational(1n, 2n))));
          return simplify(
            mulNode([
              powNode(mulNode([numNode(p[2]), a]), numNode(-1n)),
              fnNode('atan', [mulNode([symNode(v), powNode(a, numNode(-1n))])]),
            ]),
          );
        }
      }
    }
    // 1/sqrt(a^2 - v^2) -> asin(v/a)
    if (isExactNum(node.exp) && node.exp.value.equals(new Rational(-1n, 2n))) {
      const p = toPoly(node.base, v);
      if (
        p &&
        p.length === 3 &&
        p[1].isZero() &&
        p[2].isNegOne() &&
        !p[0].isNeg() &&
        !p[0].isZero()
      ) {
        const a = simplify(powNode(numNode(p[0]), numNode(new Rational(1n, 2n))));
        return simplify(fnNode('asin', [mulNode([symNode(v), powNode(a, numNode(-1n))])]));
      }
    }
    // sec^2(ax+b) = cos(ax+b)^(-2) -> tan(ax+b)/a ; sin(ax+b)^(-2) -> -cot(ax+b)/a
    if (
      isExactNum(node.exp) &&
      node.exp.value.equals(new Rational(-2n, 1n)) &&
      node.base.type === 'fn'
    ) {
      const linArg = matchLinear(node.base.args[0], v);
      if (linArg) {
        if (node.base.name === 'cos') {
          return simplify(
            mulNode([powNode(linArg.a, numNode(-1n)), fnNode('tan', [node.base.args[0]])]),
          );
        }
        if (node.base.name === 'sin') {
          return simplify(
            mulNode([
              numNode(-1n),
              powNode(linArg.a, numNode(-1n)),
              fnNode('cot', [node.base.args[0]]),
            ]),
          );
        }
      }
    }
  }

  // Elementary functions with linear inner argument f(a*v + b)
  if (node.type === 'fn' && node.args.length === 1) {
    const u = node.args[0];
    const lin = matchLinear(u, v);
    if (lin) {
      const invA = powNode(lin.a, numNode(-1n));
      switch (node.name) {
        case 'sin':
          return simplify(mulNode([numNode(-1n), invA, fnNode('cos', [u])]));
        case 'cos':
          return simplify(mulNode([invA, fnNode('sin', [u])]));
        case 'tan':
          return simplify(
            mulNode([numNode(-1n), invA, fnNode('ln', [fnNode('abs', [fnNode('cos', [u])])])]),
          );
        case 'cot':
          return simplify(mulNode([invA, fnNode('ln', [fnNode('abs', [fnNode('sin', [u])])])]));
        case 'sinh':
          return simplify(mulNode([invA, fnNode('cosh', [u])]));
        case 'cosh':
          return simplify(mulNode([invA, fnNode('sinh', [u])]));
        case 'tanh':
          return simplify(mulNode([invA, fnNode('ln', [fnNode('cosh', [u])])]));
        case 'exp':
          return simplify(mulNode([invA, fnNode('exp', [u])]));
        case 'ln':
        case 'log':
          return simplify(
            mulNode([invA, addNode([mulNode([u, fnNode('ln', [u])]), mulNode([numNode(-1n), u])])]),
          );
        default:
          break;
      }
    }
  }

  // Try expanding polynomials or products of sums first
  const expNode = expand(node);
  if (expNode.type === 'add') {
    const parts: AstNode[] = [];
    for (const term of expNode.args) {
      const it = integrateElementary(term, v, depth + 1);
      if (!it) {
        parts.length = 0;
        break;
      }
      parts.push(it);
    }
    if (parts.length) return simplify(addNode(parts));
  }

  // Polynomial rational division: P(v)/Q(v) -> polynomial quotient + remainder/Q(v)
  const { num, den } = splitFraction(node);
  if (!isOneNode(den)) {
    const pN = toPoly(num, v);
    const pD = toPoly(den, v);
    if (pN && pD && pD.length >= 2) {
      if (pN.length >= pD.length) {
        const { q, r } = polyDivMod(pN, pD);
        const qInt = integrateElementary(fromPoly(q, v), v, depth + 1);
        const rInt = r.length
          ? integrateElementary(
              mulNode([fromPoly(r, v), powNode(fromPoly(pD, v), numNode(-1n))]),
              v,
              depth + 1,
            )
          : numNode(0n);
        if (qInt && rInt) return simplify(addNode([qInt, rInt]));
      }
      // Check if numerator is c * Q'(v) -> c * ln|Q(v)|
      const dDen = diff(den, v, 1);
      const ratio = simplify(mulNode([num, powNode(dDen, numNode(-1n))]));
      if (!containsVar(ratio, v)) {
        return simplify(mulNode([ratio, fnNode('ln', [fnNode('abs', [den])])]));
      }
    }
  }

  // Integration by parts (LIATE) for v^n * (e^(av+b) | sin(av+b) | cos(av+b) | ln(v))
  if (node.type === 'mul' && node.args.length === 2) {
    const tryByParts = (uPart: AstNode, dvPart: AstNode): AstNode | null => {
      // u = v^n (n >= 1 small int) or ln(v)
      let isPolyU = false;
      if (uPart.type === 'sym' && uPart.name === v) isPolyU = true;
      else if (
        uPart.type === 'pow' &&
        uPart.base.type === 'sym' &&
        uPart.base.name === v &&
        isIntNode(uPart.exp) &&
        uPart.exp.value.n > 0n &&
        uPart.exp.value.n <= 5n
      )
        isPolyU = true;
      const isLogU =
        uPart.type === 'fn' &&
        (uPart.name === 'ln' || uPart.name === 'log') &&
        uPart.args[0]?.type === 'sym' &&
        uPart.args[0].name === v;
      if (!isPolyU && !isLogU) return null;
      const vAntideriv = integrateElementary(dvPart, v, depth + 1);
      if (!vAntideriv) return null;
      const du = diff(uPart, v, 1);
      const rem = integrateElementary(simplify(mulNode([vAntideriv, du])), v, depth + 1);
      if (!rem) return null;
      return simplify(addNode([mulNode([uPart, vAntideriv]), mulNode([numNode(-1n), rem])]));
    };
    const [f1, f2] = node.args;
    const bp1 = tryByParts(f1, f2);
    if (bp1) return bp1;
    const bp2 = tryByParts(f2, f1);
    if (bp2) return bp2;
  }

  // U-substitution heuristic: collect candidate inner subexpressions g(v)
  const candidates: AstNode[] = [];
  const collectSub = (n: AstNode | null | undefined): void => {
    if (!n || !containsVar(n, v)) return;
    if (n.type === 'fn' && n.args.length === 1 && containsVar(n.args[0], v)) {
      candidates.push(n.args[0]);
      candidates.push(n);
    } else if (n.type === 'pow') {
      if (containsVar(n.base, v)) candidates.push(n.base);
      if (containsVar(n.exp, v)) candidates.push(n.exp);
    }
    if (n.type === 'add' || n.type === 'mul' || n.type === 'fn') n.args.forEach(collectSub);
    if (n.type === 'pow') {
      collectSub(n.base);
      collectSub(n.exp);
    }
  };
  collectSub(node);
  const uSym = '__cas_u__';
  for (const g of candidates) {
    if (g.type === 'sym' && g.name === v) continue;
    const dg = diff(g, v, 1);
    if (isZeroNode(dg)) continue;
    const quotient = simplify(mulNode([node, powNode(dg, numNode(-1n))]));
    const replaced = replaceExactSubtree(quotient, g, symNode(uSym));
    if (!containsVar(replaced, v)) {
      const resU = integrateElementary(replaced, uSym, depth + 2);
      if (resU) return simplify(subs(resU, { [uSym]: g }));
    }
  }
  return null;
}

function replaceExactSubtree(node: AstNode, target: AstNode, replacement: AstNode): AstNode {
  const { astEqual } = require('./algebra.cjs') as AlgebraModule;
  if (astEqual(node, target)) return replacement;
  if (node.type === 'add')
    return addNode(node.args.map((a) => replaceExactSubtree(a, target, replacement)));
  if (node.type === 'mul')
    return mulNode(node.args.map((a) => replaceExactSubtree(a, target, replacement)));
  if (node.type === 'pow')
    return powNode(
      replaceExactSubtree(node.base, target, replacement),
      replaceExactSubtree(node.exp, target, replacement),
    );
  if (node.type === 'fn')
    return fnNode(
      node.name,
      node.args.map((a) => replaceExactSubtree(a, target, replacement)),
    );
  return node;
}

function integrate(node: AstNode, varName = 'x'): AstNode | null {
  return integrateElementary(node, varName, 0);
}

// 15-point Gauss-Kronrod adaptive quadrature
const GK_X = [
  0.0, 0.2077849550078985, 0.4058451513773972, 0.5860872354676911, 0.7415311855993945,
  0.8648644233597691, 0.9491079123427585, 0.9914553711208126,
];
const GK_WK = [
  0.2094821410847278, 0.2044329400752989, 0.1903505780647854, 0.1690047266392679,
  0.1406532597155259, 0.1047900103222502, 0.06309209262997855, 0.02293532201052922,
];
const GK_WG = [
  0.4179591836734694, 0, 0.3818300505051189, 0, 0.2797053914892767, 0, 0.1294849661688697, 0,
];

function nintegrate(
  fn: (x: number) => number,
  a: number,
  b: number,
  tol = 1e-10,
  maxDepth = 12,
): number {
  if (a === b) return 0;
  const sign = a > b ? -1 : 1;
  const lo = Math.min(a, b);
  const hi = Math.max(a, b);
  function step(l: number, r: number, eps: number, depth: number): number {
    const mid = 0.5 * (l + r);
    const half = 0.5 * (r - l);
    const f0 = fn(mid);
    let rk = GK_WK[0] * f0;
    let rg = GK_WG[0] * f0;
    for (let i = 1; i < GK_X.length; i++) {
      const dx = half * GK_X[i];
      const fSum = fn(mid - dx) + fn(mid + dx);
      rk += GK_WK[i] * fSum;
      if (GK_WG[i]) rg += GK_WG[i] * fSum;
    }
    rk *= half;
    rg *= half;
    const err = Math.abs(rk - rg);
    if (!Number.isFinite(rk)) return NaN;
    if (err <= eps || depth <= 0) return rk;
    return step(l, mid, eps * 0.5, depth - 1) + step(mid, r, eps * 0.5, depth - 1);
  }
  return sign * step(lo, hi, tol, maxDepth);
}

function definiteIntegrate(
  node: AstNode,
  varName: string,
  lowerNode: AstNode,
  upperNode: AstNode,
  scope: Record<string, number> = {},
): DefiniteIntegralResult | null {
  const anti = integrate(node, varName);
  const aVal = evaluateReal(lowerNode, scope);
  const bVal = evaluateReal(upperNode, scope);
  if (anti) {
    // Check that antiderivative evaluates cleanly at endpoints and midpoint
    const exactDiff = simplify(
      addNode([
        subs(anti, { [varName]: upperNode }),
        mulNode([numNode(-1n), subs(anti, { [varName]: lowerNode })]),
      ]),
    );
    const numExact = evaluateReal(exactDiff, scope);
    if (Number.isFinite(aVal) && Number.isFinite(bVal)) {
      const numCheck = nintegrate(
        (x) => evaluateReal(node, { ...scope, [varName]: x }),
        aVal,
        bVal,
        1e-7,
        10,
      );
      if (
        Number.isFinite(numExact) &&
        (!Number.isFinite(numCheck) ||
          Math.abs(numExact - numCheck) < 1e-4 * (1 + Math.abs(numCheck)))
      ) {
        return { exact: exactDiff, numeric: numExact, antiderivative: anti, method: 'symbolic' };
      }
      if (Number.isFinite(numCheck)) {
        return { exact: numNode(numCheck), numeric: numCheck, method: 'numeric-gk15' };
      }
    }
    return {
      exact: exactDiff,
      numeric: Number.isFinite(numExact) ? numExact : null,
      antiderivative: anti,
      method: 'symbolic',
    };
  }
  if (Number.isFinite(aVal) && Number.isFinite(bVal)) {
    const val = nintegrate((x) => evaluateReal(node, { ...scope, [varName]: x }), aVal, bVal);
    return { exact: numNode(val), numeric: val, method: 'numeric-gk15' };
  }
  return null;
}

function taylorSeries(
  node: AstNode,
  varName = 'x',
  centerNode: AstNode = numNode(0n),
  order: number | string = 5,
): AstNode {
  const n = Math.max(0, Math.min(12, parseInt(String(order), 10) || 5));
  const terms: AstNode[] = [];
  let deriv = simplify(node);
  const shift = isZeroNode(centerNode)
    ? symNode(varName)
    : simplify(addNode([symNode(varName), mulNode([numNode(-1n), centerNode])]));
  for (let k = 0; k <= n; k++) {
    const valAtCenter = simplify(subs(deriv, { [varName]: centerNode }));
    if (!isZeroNode(valAtCenter)) {
      const denom = new Rational(1n, factorial(k));
      const coeff = simplify(mulNode([valAtCenter, numNode(denom)]));
      if (k === 0) terms.push(coeff);
      else if (k === 1) terms.push(simplify(mulNode([coeff, shift])));
      else terms.push(simplify(mulNode([coeff, powNode(shift, numNode(BigInt(k)))])));
    }
    if (k < n) deriv = diff(deriv, varName, 1);
  }
  return terms.length ? simplify(addNode(terms)) : numNode(0n);
}

function limit(
  node: AstNode,
  varName = 'x',
  targetNode: AstNode = numNode(0n),
  dir = 'both',
  scope: Record<string, number> = {},
): LimitResult {
  node = simplify(node);
  let targetVal: number;
  if (targetNode.type === 'sym' && targetNode.name === 'inf') targetVal = Infinity;
  else if (targetNode.type === 'mul' && targetNode.args.length === 2) {
    const a0 = targetNode.args[0];
    const a1 = targetNode.args[1];
    if (a1.type === 'sym' && a1.name === 'inf' && isExactNum(a0) && a0.value.isNeg())
      targetVal = -Infinity;
    else targetVal = evaluateReal(targetNode, scope);
  } else targetVal = evaluateReal(targetNode, scope);

  // Finite target: direct substitution + L'Hopital
  if (Number.isFinite(targetVal)) {
    try {
      const direct = simplify(subs(node, { [varName]: targetNode }));
      const directNum = evaluateReal(direct, scope);
      if (Number.isFinite(directNum)) {
        return { exact: direct, numeric: directNum, method: 'direct' };
      }
    } catch {
      /* 0/0 or division by zero -> proceed to L'Hopital */
    }
    // Try L'Hopital on num / den
    let { num, den } = splitFraction(node);
    for (let round = 0; round < 6; round++) {
      const nv = evaluateReal(num, { ...scope, [varName]: targetVal });
      const dv = evaluateReal(den, { ...scope, [varName]: targetVal });
      if (Math.abs(nv) < 1e-12 && Math.abs(dv) < 1e-12) {
        num = diff(num, varName, 1);
        den = diff(den, varName, 1);
        try {
          const cand = simplify(mulNode([num, powNode(den, numNode(-1n))]));
          const val = simplify(subs(cand, { [varName]: targetNode }));
          const numVal = evaluateReal(val, scope);
          if (Number.isFinite(numVal)) {
            return { exact: val, numeric: numVal, method: `lhopital-${round + 1}` };
          }
        } catch {
          /* continue to next L'Hopital round */
        }
      } else {
        break;
      }
    }
    // Numeric directional approach
    const probe = (sign: number): number => {
      const hs = [1e-4, 1e-6, 1e-8];
      const vals = hs.map((h) => evaluateReal(node, { ...scope, [varName]: targetVal + sign * h }));
      return vals[vals.length - 1];
    };
    if (dir === '+') {
      const v = probe(1);
      return { exact: numNode(v), numeric: v, method: 'numeric-right' };
    }
    if (dir === '-') {
      const v = probe(-1);
      return { exact: numNode(v), numeric: v, method: 'numeric-left' };
    }
    const r = probe(1);
    const l = probe(-1);
    if (Number.isFinite(r) && Number.isFinite(l) && Math.abs(r - l) < 1e-4 * (1 + Math.abs(r))) {
      const avg = 0.5 * (r + l);
      return { exact: numNode(Math.abs(avg) < 1e-9 ? 0 : avg), numeric: avg, method: 'numeric' };
    }
    return { exact: symNode('undefined'), numeric: NaN, method: 'divergent', left: l, right: r };
  }

  // Target is +inf or -inf: rational degree dominance
  const { num, den } = splitFraction(node);
  const pN = toPoly(num, varName);
  const pD = toPoly(den, varName);
  if (pN && pD && pD.length) {
    const dN = pN.length - 1;
    const dD = pD.length - 1;
    if (dN < dD) return { exact: numNode(0n), numeric: 0, method: 'degree-dominance' };
    if (dN === dD) {
      const ratio = pN[dN].div(pD[dD]);
      return { exact: numNode(ratio), numeric: ratio.toNumber(), method: 'degree-dominance' };
    }
    const signRatio =
      pN[dN].div(pD[dD]).toNumber() * (targetVal < 0 && (dN - dD) % 2 !== 0 ? -1 : 1);
    return {
      exact: signRatio >= 0 ? symNode('inf') : mulNode([numNode(-1n), symNode('inf')]),
      numeric: signRatio >= 0 ? Infinity : -Infinity,
      method: 'degree-dominance',
    };
  }
  const big = targetVal > 0 ? 1e6 : -1e6;
  const val = evaluateReal(node, { ...scope, [varName]: big });
  return { exact: numNode(val), numeric: val, method: 'numeric-inf' };
}

// Classical RK4 ODE numerical solver: dy/dx = f(x, y), y(x0) = y0
function odeSolveRK4(
  rhsNode: AstNode,
  xVar: string,
  yVar: string,
  x0: number,
  y0: number,
  xEnd: number,
  steps: number | string = 200,
  scope: Record<string, number> = {},
): OdeResult {
  const n = Math.max(10, Math.min(5000, parseInt(String(steps), 10) || 200));
  const h = (xEnd - x0) / n;
  let x = x0;
  let y = y0;
  const points: Array<{ x: number; y: number }> = [{ x, y }];
  const f = (xv: number, yv: number): number =>
    evaluateReal(rhsNode, { ...scope, [xVar]: xv, [yVar]: yv });
  for (let i = 0; i < n; i++) {
    const k1 = f(x, y);
    const k2 = f(x + 0.5 * h, y + 0.5 * h * k1);
    const k3 = f(x + 0.5 * h, y + 0.5 * h * k2);
    const k4 = f(x + h, y + h * k3);
    y += (h / 6) * (k1 + 2 * k2 + 2 * k3 + k4);
    x += h;
    if (!Number.isFinite(y)) break;
    points.push({ x, y });
  }
  return { points, finalX: x, finalY: y };
}

module.exports = {
  diff,
  grad,
  jacobian,
  hessian,
  integrate,
  nintegrate,
  definiteIntegrate,
  taylorSeries,
  limit,
  odeSolveRK4,
};
