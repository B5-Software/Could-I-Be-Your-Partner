/* SPDX-License-Identifier: GPL-3.0-or-later; Copyright (c) 2026 B5-Software */
'use strict';

import type {
  AlgebraModule,
  AstNode,
  CalculusModule,
  ComplexLike,
  FormatModule,
  LinearRegressionResult,
  LinearSystemResult,
  NumericMatrix,
  ParserModule,
  Poly,
  RationalLike,
  RationalMatrix,
  RationalModule,
  RrefResult,
  SolveResult,
  StatsSummary,
  VecNode,
} from './types.cjs';

const { Rational, Complex, bigGcd } = require('./rational.cjs') as RationalModule;
const { numNode, symNode, addNode, mulNode, powNode, vecNode } =
  require('./parser.cjs') as ParserModule;
const { isExactNum, freeVars, simplify, expand, toPoly, polyDivMod, polyEval, subs } =
  require('./algebra.cjs') as AlgebraModule;
const { evaluateReal, erfApprox } = require('./format.cjs') as FormatModule;
const { diff } = require('./calculus.cjs') as CalculusModule;

// ---- Polynomial Complex Roots (Aberth-Ehrlich) ----
function polyRootsNumeric(coeffsAsc: number[]): ComplexLike[] {
  const n = coeffsAsc.length - 1;
  if (n <= 0) return [];
  const lead = coeffsAsc[n];
  const a = coeffsAsc.map((c) => c / lead);
  if (n === 1) return [new Complex(-a[0], 0)];
  if (n === 2) {
    const disc = a[1] * a[1] - 4 * a[0];
    if (disc >= 0) {
      const s = Math.sqrt(disc);
      return [new Complex((-a[1] - s) / 2, 0), new Complex((-a[1] + s) / 2, 0)];
    }
    const s = Math.sqrt(-disc);
    return [new Complex(-a[1] / 2, -s / 2), new Complex(-a[1] / 2, s / 2)];
  }
  // Cauchy radius bound
  let maxCoeff = 0;
  for (let i = 0; i < n; i++) maxCoeff = Math.max(maxCoeff, Math.abs(a[i]));
  const radius = 1 + maxCoeff;
  const roots: ComplexLike[] = [];
  for (let k = 0; k < n; k++) {
    const angle = (2 * Math.PI * k) / n + 0.123456;
    roots.push(new Complex(radius * Math.cos(angle), radius * Math.sin(angle)));
  }
  const evalPAndD = (z: ComplexLike): { p: ComplexLike; dp: ComplexLike } => {
    let p = new Complex(a[n], 0);
    let dp = new Complex(0, 0);
    for (let i = n - 1; i >= 0; i--) {
      dp = dp.mul(z).add(p);
      p = p.mul(z).add(new Complex(a[i], 0));
    }
    return { p, dp };
  };
  for (let iter = 0; iter < 150; iter++) {
    let maxStep = 0;
    for (let k = 0; k < n; k++) {
      const z = roots[k];
      const { p, dp } = evalPAndD(z);
      if (p.abs() < 1e-15) continue;
      if (dp.abs() < 1e-18) continue;
      const newton = p.div(dp);
      let sum = new Complex(0, 0);
      for (let j = 0; j < n; j++) {
        if (j === k) continue;
        const diffZ = z.sub(roots[j]);
        if (diffZ.abs() > 1e-18) sum = sum.add(new Complex(1, 0).div(diffZ));
      }
      const denom = new Complex(1, 0).sub(newton.mul(sum));
      const delta = denom.abs() > 1e-18 ? newton.div(denom) : newton;
      roots[k] = z.sub(delta);
      maxStep = Math.max(maxStep, delta.abs());
    }
    if (maxStep < 1e-13) break;
  }
  return roots.map((r) => (Math.abs(r.im) < 1e-9 ? new Complex(r.re, 0) : r));
}

function exactQuadraticRoots(c0: RationalLike, c1: RationalLike, c2: RationalLike): AstNode[] {
  // c2*x^2 + c1*x + c0 = 0
  const disc = c1.mul(c1).sub(new Rational(4n, 1n).mul(c2).mul(c0));
  const twoA = new Rational(2n, 1n).mul(c2);
  if (disc.isZero()) {
    return [numNode(c1.neg().div(twoA))];
  }
  const sqrtDisc = simplify(powNode(numNode(disc), numNode(new Rational(1n, 2n))));
  const negB = numNode(c1.neg());
  const inv2A = numNode(twoA.inv());
  return [
    simplify(mulNode([addNode([negB, mulNode([numNode(-1n), sqrtDisc])]), inv2A])),
    simplify(mulNode([addNode([negB, sqrtDisc]), inv2A])),
  ];
}

function divisorsSmall(n: bigint): bigint[] {
  n = n < 0n ? -n : n;
  if (n === 0n) return [1n];
  if (n > 500000n) return [1n, n];
  const out: bigint[] = [];
  for (let d = 1n; d * d <= n; d++) {
    if (n % d === 0n) {
      out.push(d);
      if (d * d !== n) out.push(n / d);
    }
  }
  return out;
}

// Brent / bisection + Newton numerical root finder across an interval
function nsolve(
  exprNode: AstNode,
  varName = 'x',
  range: [number, number] = [-50, 50],
  scope: Record<string, number> = {},
): number[] {
  const f = (x: number): number => evaluateReal(exprNode, { ...scope, [varName]: x });
  const dfNode = diff(exprNode, varName, 1);
  const df = (x: number): number => evaluateReal(dfNode, { ...scope, [varName]: x });
  const [lo, hi] = range;
  const samples = 400;
  const dx = (hi - lo) / samples;
  const roots: number[] = [];
  const pushRoot = (r: number): void => {
    if (!Number.isFinite(r)) return;
    if (Math.abs(f(r)) > 1e-5) return;
    if (roots.some((e) => Math.abs(e - r) < 1e-6)) return;
    roots.push(Math.abs(r) < 1e-12 ? 0 : r);
  };
  const refineBracket = (a: number, b: number): number => {
    let fa = f(a);
    let fb = f(b);
    if (Math.abs(fa) < 1e-13) return a;
    if (Math.abs(fb) < 1e-13) return b;
    for (let i = 0; i < 64; i++) {
      const m = 0.5 * (a + b);
      const fm = f(m);
      if (!Number.isFinite(fm)) break;
      if (Math.abs(fm) < 1e-13 || Math.abs(b - a) < 1e-13) return m;
      if ((fa < 0 && fm < 0) || (fa > 0 && fm > 0)) {
        a = m;
        fa = fm;
      } else {
        b = m;
        fb = fm;
      }
    }
    let x = 0.5 * (a + b);
    for (let i = 0; i < 8; i++) {
      const fx = f(x);
      const dfx = df(x);
      if (!Number.isFinite(dfx) || Math.abs(dfx) < 1e-14) break;
      x -= fx / dfx;
    }
    return x;
  };
  let prevX = lo;
  let prevY = f(prevX);
  for (let i = 1; i <= samples; i++) {
    const x = lo + i * dx;
    const y = f(x);
    if (Number.isFinite(y) && Math.abs(y) < 1e-10) pushRoot(x);
    else if (Number.isFinite(prevY) && Number.isFinite(y) && prevY * y < 0) {
      pushRoot(refineBracket(prevX, x));
    }
    prevX = x;
    prevY = y;
  }
  return roots.sort((a, b) => a - b);
}

function solve(node: AstNode, varName?: string, scope: Record<string, number> = {}): SolveResult {
  const expr =
    node.type === 'eq'
      ? simplify(addNode([node.left, mulNode([numNode(-1n), node.right])]))
      : simplify(node);
  const vars = [...freeVars(expr)];
  const v = varName || vars[0] || 'x';

  // Exact polynomial path
  const poly = toPoly(expr, v);
  if (poly) {
    if (!poly.length) return { variable: v, solutions: [], infinite: true, method: 'identity' };
    if (poly.length === 1) return { variable: v, solutions: [], method: 'no-solution' };
    if (poly.length === 2) {
      const root = poly[0].neg().div(poly[1]);
      return {
        variable: v,
        solutions: [numNode(root)],
        numeric: [root.toNumber()],
        method: 'linear-exact',
      };
    }
    if (poly.length === 3) {
      const sols = exactQuadraticRoots(poly[0], poly[1], poly[2]);
      const nums = polyRootsNumeric(poly.map((c) => c.toNumber()));
      return { variable: v, solutions: sols, numeric: nums, method: 'quadratic-exact' };
    }
    // Higher-degree: deflate rational roots first, then quadratic exact or Aberth-Ehrlich
    let cur: Poly = [...poly];
    const exactRoots: AstNode[] = [];
    while (cur.length > 1 && cur[0].isZero()) {
      exactRoots.push(numNode(0n));
      cur.shift();
    }
    let found = true;
    while (found && cur.length > 3) {
      found = false;
      let lcmDen = 1n;
      for (const c of cur) lcmDen = (lcmDen / bigGcd(lcmDen, c.d)) * c.d;
      const ints = cur.map((c) => c.n * (lcmDen / c.d));
      const pDivs = divisorsSmall(ints[0]);
      const qDivs = divisorsSmall(ints[ints.length - 1]);
      outer: for (const p of pDivs) {
        for (const q of qDivs) {
          if (bigGcd(p, q) !== 1n) continue;
          for (const sgn of [1n, -1n]) {
            const r = new Rational(sgn * p, q);
            if (polyEval(cur, r).isZero()) {
              exactRoots.push(numNode(r));
              cur = polyDivMod(cur, [r.neg(), Rational.ONE]).q;
              found = true;
              break outer;
            }
          }
        }
      }
    }
    if (cur.length === 2) {
      exactRoots.push(numNode(cur[0].neg().div(cur[1])));
      return {
        variable: v,
        solutions: exactRoots,
        numeric: exactRoots.map((n) => evaluateReal(n, scope)),
        method: 'polynomial-exact',
      };
    }
    if (cur.length === 3) {
      const quad = exactQuadraticRoots(cur[0], cur[1], cur[2]);
      const all = [...exactRoots, ...quad];
      return {
        variable: v,
        solutions: all,
        numeric: polyRootsNumeric(poly.map((c) => c.toNumber())),
        method: 'polynomial-exact',
      };
    }
    const remComplex = polyRootsNumeric(cur.map((c) => c.toNumber()));
    const allNodes: AstNode[] = [
      ...exactRoots,
      ...remComplex.map((c) =>
        c.isReal()
          ? numNode(c.re)
          : simplify(addNode([numNode(c.re), mulNode([numNode(c.im), symNode('i')])])),
      ),
    ];
    return {
      variable: v,
      solutions: allNodes,
      numeric: polyRootsNumeric(poly.map((c) => c.toNumber())),
      method: 'polynomial-aberth',
    };
  }

  // Numerical fallback for transcendental equations
  const numRoots = nsolve(expr, v, [-50, 50], scope);
  return {
    variable: v,
    solutions: numRoots.map((r) => numNode(r)),
    numeric: numRoots,
    method: 'numeric-brent',
  };
}

// ---- Exact Linear Algebra over Rational (with numeric fallback) ----
function extractMatrixRational(node: AstNode | null | undefined): RationalMatrix | null {
  if (!node || node.type !== 'vec' || !node.items.length) return null;
  const items = node.items;
  if (!items.every((r): r is VecNode => r.type === 'vec')) return null;
  const rows = items as VecNode[];
  const cols = rows[0].items.length;
  if (!cols || rows.some((r) => r.items.length !== cols)) return null;
  const mat: RationalMatrix = [];
  for (const row of rows) {
    const r: RationalLike[] = [];
    for (const cell of row.items) {
      const s = simplify(cell);
      if (isExactNum(s)) r.push(s.value);
      else {
        const nv = evaluateReal(s);
        if (!Number.isFinite(nv)) return null;
        r.push(Rational.from(nv));
      }
    }
    mat.push(r);
  }
  return mat;
}

function matrixToNode(mat: NumericMatrix): VecNode {
  return vecNode(
    mat.map((row) => vecNode(row.map((c) => (c instanceof Rational ? numNode(c) : numNode(c))))),
  );
}

function matTranspose(A: RationalMatrix): RationalMatrix {
  const m = A.length;
  const n = A[0].length;
  return Array.from({ length: n }, (_, j) => Array.from({ length: m }, (_, i) => A[i][j]));
}

function matMul(A: RationalMatrix, B: RationalMatrix): RationalMatrix {
  if (A[0].length !== B.length)
    throw new Error('Incompatible matrix dimensions for multiplication');
  const m = A.length;
  const kLen = B.length;
  const n = B[0].length;
  return Array.from({ length: m }, (_, i) =>
    Array.from({ length: n }, (_, j) => {
      let sum: RationalLike = Rational.ZERO;
      for (let k = 0; k < kLen; k++) sum = sum.add(A[i][k].mul(B[k][j]));
      return sum;
    }),
  );
}

function matRref(A: RationalMatrix): RrefResult {
  const m = A.length;
  const n = A[0].length;
  const M: RationalMatrix = A.map((row) => [...row]);
  let lead = 0;
  const pivots: Array<[number, number]> = [];
  let detSign = 1n;
  let detScale: RationalLike = Rational.ONE;
  for (let r = 0; r < m && lead < n; r++) {
    let i = r;
    while (i < m && M[i][lead].isZero()) i++;
    if (i === m) {
      lead++;
      r--;
      continue;
    }
    if (i !== r) {
      [M[i], M[r]] = [M[r], M[i]];
      detSign = -detSign;
    }
    const piv = M[r][lead];
    detScale = detScale.mul(piv);
    for (let j = 0; j < n; j++) M[r][j] = M[r][j].div(piv);
    for (let k = 0; k < m; k++) {
      if (k === r || M[k][lead].isZero()) continue;
      const factor = M[k][lead];
      for (let j = 0; j < n; j++) M[k][j] = M[k][j].sub(factor.mul(M[r][j]));
    }
    pivots.push([r, lead]);
    lead++;
  }
  const det: RationalLike | null =
    m === n
      ? pivots.length === n
        ? detScale.mul(new Rational(detSign, 1n))
        : Rational.ZERO
      : null;
  return { rref: M, pivots, rank: pivots.length, det };
}

function matDet(A: RationalMatrix): RationalLike {
  if (A.length !== A[0].length) throw new Error('Determinant requires a square matrix');
  return matRref(A).det!;
}

function matTrace(A: RationalMatrix): RationalLike {
  if (A.length !== A[0].length) throw new Error('Trace requires a square matrix');
  let s: RationalLike = Rational.ZERO;
  for (let i = 0; i < A.length; i++) s = s.add(A[i][i]);
  return s;
}

function matInv(A: RationalMatrix): RationalMatrix {
  const n = A.length;
  if (n !== A[0].length) throw new Error('Inverse requires a square matrix');
  const aug: RationalMatrix = A.map((row, i) => [
    ...row,
    ...Array.from({ length: n }, (_, j) => (i === j ? Rational.ONE : Rational.ZERO)),
  ]);
  const { rref, rank } = matRref(aug);
  if (rank < n) throw new Error('Matrix is singular (not invertible)');
  return rref.map((row) => row.slice(n));
}

function matLU(A: RationalMatrix): { L: RationalMatrix; U: RationalMatrix } {
  const n = A.length;
  if (n !== A[0].length) throw new Error('LU decomposition requires a square matrix');
  const L: RationalMatrix = Array.from({ length: n }, (_, i) =>
    Array.from({ length: n }, (_, j) => (i === j ? Rational.ONE : Rational.ZERO)),
  );
  const U: RationalMatrix = Array.from({ length: n }, () =>
    Array.from({ length: n }, () => Rational.ZERO),
  );
  for (let i = 0; i < n; i++) {
    for (let k = i; k < n; k++) {
      let sum: RationalLike = Rational.ZERO;
      for (let j = 0; j < i; j++) sum = sum.add(L[i][j].mul(U[j][k]));
      U[i][k] = A[i][k].sub(sum);
    }
    for (let k = i + 1; k < n; k++) {
      if (U[i][i].isZero()) throw new Error('Zero pivot encountered in LU decomposition');
      let sum: RationalLike = Rational.ZERO;
      for (let j = 0; j < i; j++) sum = sum.add(L[k][j].mul(U[j][i]));
      L[k][i] = A[k][i].sub(sum).div(U[i][i]);
    }
  }
  return { L, U };
}

function matQRFloat(A: NumericMatrix): { Q: number[][]; R: number[][] } {
  const m = A.length;
  const n = A[0].length;
  const M = A.map((r) => r.map((c) => (c instanceof Rational ? c.toNumber() : Number(c))));
  const Q: number[][] = Array.from({ length: m }, () => Array<number>(n).fill(0));
  const R: number[][] = Array.from({ length: n }, () => Array<number>(n).fill(0));
  for (let j = 0; j < n; j++) {
    const v = Array.from({ length: m }, (_, i) => M[i][j]);
    for (let i = 0; i < j; i++) {
      let dot = 0;
      for (let k = 0; k < m; k++) dot += Q[k][i] * v[k];
      R[i][j] = dot;
      for (let k = 0; k < m; k++) v[k] -= dot * Q[k][i];
    }
    let norm = 0;
    for (let k = 0; k < m; k++) norm += v[k] * v[k];
    norm = Math.sqrt(norm);
    R[j][j] = norm;
    if (norm > 1e-14) {
      for (let k = 0; k < m; k++) Q[k][j] = v[k] / norm;
    }
  }
  return { Q, R };
}

function matEigenvalues(A: RationalMatrix): AstNode[] {
  const n = A.length;
  if (n !== A[0].length) throw new Error('Eigenvalues require a square matrix');
  if (n === 1) return [numNode(A[0][0])];
  if (n === 2) {
    // Characteristic polynomial: lambda^2 - trace*lambda + det = 0
    const tr = A[0][0].add(A[1][1]);
    const det = A[0][0].mul(A[1][1]).sub(A[0][1].mul(A[1][0]));
    return exactQuadraticRoots(det, tr.neg(), Rational.ONE);
  }
  // QR iteration with Rayleigh shift for general n x n real matrices
  let H = A.map((r) => r.map((c) => c.toNumber()));
  for (let iter = 0; iter < 250; iter++) {
    const mu = H[n - 1][n - 1];
    for (let i = 0; i < n; i++) H[i][i] -= mu;
    const { Q, R } = matQRFloat(H);
    const next: number[][] = Array.from({ length: n }, () => Array<number>(n).fill(0));
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) {
        let s = 0;
        for (let k = 0; k < n; k++) s += R[i][k] * Q[k][j];
        next[i][j] = s;
      }
      next[i][i] += mu;
    }
    H = next;
  }
  const eigs: AstNode[] = [];
  for (let i = 0; i < n; i++) {
    if (i < n - 1 && Math.abs(H[i + 1][i]) > 1e-6) {
      // 2x2 Schur block -> complex conjugate pair
      const a = H[i][i],
        b = H[i][i + 1],
        c = H[i + 1][i],
        d = H[i + 1][i + 1];
      const tr = a + d;
      const det = a * d - b * c;
      const disc = tr * tr - 4 * det;
      if (disc < 0) {
        const re = tr / 2;
        const im = Math.sqrt(-disc) / 2;
        eigs.push(simplify(addNode([numNode(re), mulNode([numNode(im), symNode('i')])])));
        eigs.push(simplify(addNode([numNode(re), mulNode([numNode(-im), symNode('i')])])));
      } else {
        const s = Math.sqrt(disc);
        eigs.push(numNode((tr + s) / 2), numNode((tr - s) / 2));
      }
      i++;
    } else {
      eigs.push(numNode(Math.abs(H[i][i]) < 1e-11 ? 0 : H[i][i]));
    }
  }
  return eigs;
}

function solveLinearSystem(eqNodes: AstNode[], varNames?: string[] | null): LinearSystemResult {
  const vars =
    varNames && varNames.length
      ? varNames
      : [...new Set(eqNodes.flatMap((eq) => [...freeVars(eq)]))];
  const m = eqNodes.length;
  const n = vars.length;
  const aug: RationalMatrix = [];
  for (const eq of eqNodes) {
    const expr =
      eq.type === 'eq' ? expand(addNode([eq.left, mulNode([numNode(-1n), eq.right])])) : expand(eq);
    // Extract linear coefficients via derivatives + constant term
    const row: RationalLike[] = [];
    for (const v of vars) {
      const cNode = simplify(diff(expr, v, 1));
      if (!isExactNum(cNode)) throw new Error('System is not linear with exact coefficients');
      row.push(cNode.value);
    }
    const zeroMap: Record<string, AstNode> = Object.fromEntries(
      vars.map((v): [string, AstNode] => [v, numNode(0n)]),
    );
    const constNode = simplify(subs(expr, zeroMap));
    if (!isExactNum(constNode)) throw new Error('Non-constant residual in linear system');
    row.push(constNode.value.neg());
    aug.push(row);
  }
  const { rref, pivots } = matRref(aug);
  // Check inconsistency: row [0, ..., 0 | nonzero]
  for (let r = 0; r < m; r++) {
    const allZero = rref[r].slice(0, n).every((c) => c.isZero());
    if (allZero && !rref[r][n].isZero()) {
      return { ok: true, status: 'inconsistent', solutions: null, vars };
    }
  }
  const pivotCols = new Set(pivots.map(([, col]) => col));
  const solution: Record<string, AstNode> = {};
  for (let c = 0; c < n; c++) {
    if (!pivotCols.has(c)) {
      solution[vars[c]] = symNode(vars[c]); // free variable
    }
  }
  for (const [r, c] of pivots) {
    const terms: AstNode[] = [numNode(rref[r][n])];
    for (let j = c + 1; j < n; j++) {
      if (!rref[r][j].isZero()) {
        terms.push(mulNode([numNode(rref[r][j].neg()), symNode(vars[j])]));
      }
    }
    solution[vars[c]] = simplify(addNode(terms));
  }
  return {
    ok: true,
    status: pivots.length === n ? 'unique' : 'parametric',
    solution,
    vars,
    rref,
  };
}

// ---- Statistics ----
function statsSummary(arr: number[]): StatsSummary {
  const nums: number[] = arr.map(Number).filter(Number.isFinite);
  if (!nums.length) throw new Error('Empty numeric dataset');
  const sorted = [...nums].sort((a, b) => a - b);
  const n = nums.length;
  const mean = nums.reduce((a, b) => a + b, 0) / n;
  const mid = Math.floor(n / 2);
  const median = n % 2 === 1 ? sorted[mid] : 0.5 * (sorted[mid - 1] + sorted[mid]);
  const variance = nums.reduce((acc, x) => acc + (x - mean) ** 2, 0) / n;
  return {
    n,
    mean,
    median,
    variance,
    std: Math.sqrt(variance),
    min: sorted[0],
    max: sorted[n - 1],
  };
}

function linearRegression(xs: number[], ys: number[]): LinearRegressionResult {
  if (xs.length !== ys.length || xs.length < 2)
    throw new Error('linreg requires equal-length arrays with >= 2 points');
  const n = xs.length;
  const mx = xs.reduce((a, b) => a + b, 0) / n;
  const my = ys.reduce((a, b) => a + b, 0) / n;
  let num = 0,
    denX = 0,
    denY = 0;
  for (let i = 0; i < n; i++) {
    const dx = xs[i] - mx;
    const dy = ys[i] - my;
    num += dx * dy;
    denX += dx * dx;
    denY += dy * dy;
  }
  const slope = denX === 0 ? 0 : num / denX;
  const intercept = my - slope * mx;
  const r = denX === 0 || denY === 0 ? 0 : num / Math.sqrt(denX * denY);
  return { slope, intercept, r, r2: r * r };
}

function normalPdf(x: number, mu = 0, sigma = 1): number {
  const z = (x - mu) / sigma;
  return Math.exp(-0.5 * z * z) / (sigma * Math.sqrt(2 * Math.PI));
}

function normalCdf(x: number, mu = 0, sigma = 1): number {
  return 0.5 * (1 + erfApprox((x - mu) / (sigma * Math.SQRT2)));
}

module.exports = {
  solve,
  nsolve,
  polyRootsNumeric,
  solveLinearSystem,
  extractMatrixRational,
  matrixToNode,
  matTranspose,
  matMul,
  matRref,
  matDet,
  matTrace,
  matInv,
  matLU,
  matQRFloat,
  matEigenvalues,
  statsSummary,
  linearRegression,
  normalPdf,
  normalCdf,
};
