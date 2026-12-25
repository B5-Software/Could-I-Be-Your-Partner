/* SPDX-License-Identifier: GPL-3.0-or-later; Copyright (c) 2026 B5-Software */
'use strict';

import type {
  AstNode,
  ExactNumNode,
  FractionParts,
  ParserModule,
  Poly,
  PolyDivResult,
  RationalLike,
  RationalModule,
  RationalInput,
  SplitCoeffResult,
} from './types.cjs';

const { Rational, bigGcd, primeFactors, integerSqrt } = require('./rational.cjs') as RationalModule;
const { numNode, symNode, addNode, mulNode, powNode, fnNode, vecNode } =
  require('./parser.cjs') as ParserModule;

const CONSTANTS = new Set<string>(['pi', 'e', 'i', 'inf']);

function isExactNum(n: AstNode | null | undefined): n is ExactNumNode {
  return Boolean(n && n.type === 'num' && n.exact && n.value instanceof Rational);
}

function isZeroNode(n: AstNode | null | undefined): boolean {
  return (isExactNum(n) && n.value.isZero()) || (n?.type === 'num' && !n.exact && n.value === 0);
}

function isOneNode(n: AstNode | null | undefined): boolean {
  return (isExactNum(n) && n.value.isOne()) || (n?.type === 'num' && !n.exact && n.value === 1);
}

function isIntNode(n: AstNode | null | undefined): n is ExactNumNode {
  return isExactNum(n) && n.value.isInt();
}

function freeVars(node: AstNode | null | undefined, out: Set<string> = new Set()): Set<string> {
  if (!node) return out;
  if (node.type === 'sym') {
    if (!CONSTANTS.has(node.name)) out.add(node.name);
  } else if (node.type === 'add' || node.type === 'mul' || node.type === 'fn') {
    for (const a of node.args) freeVars(a, out);
  } else if (node.type === 'pow') {
    freeVars(node.base, out);
    freeVars(node.exp, out);
  } else if (node.type === 'eq' || node.type === 'ineq') {
    freeVars(node.left, out);
    freeVars(node.right, out);
  } else if (node.type === 'vec') {
    for (const item of node.items) freeVars(item, out);
  }
  return out;
}

function containsVar(node: AstNode, varName: string): boolean {
  return freeVars(node).has(varName);
}

function subs(node: AstNode, map: Record<string, AstNode>): AstNode {
  if (!node) return node;
  if (node.type === 'sym') {
    return Object.hasOwn(map, node.name) ? map[node.name] : node;
  }
  if (node.type === 'add') return addNode(node.args.map((a) => subs(a, map)));
  if (node.type === 'mul') return mulNode(node.args.map((a) => subs(a, map)));
  if (node.type === 'pow') return powNode(subs(node.base, map), subs(node.exp, map));
  if (node.type === 'fn')
    return fnNode(
      node.name,
      node.args.map((a) => subs(a, map)),
    );
  if (node.type === 'eq')
    return { type: 'eq', left: subs(node.left, map), right: subs(node.right, map) };
  if (node.type === 'ineq')
    return { type: 'ineq', op: node.op, left: subs(node.left, map), right: subs(node.right, map) };
  if (node.type === 'vec') return vecNode(node.items.map((a) => subs(a, map)));
  return node;
}

function astKey(node: AstNode | null | undefined): string {
  if (!node) return '';
  if (node.type === 'num') return `N:${node.exact ? node.value.toString() : node.value}`;
  if (node.type === 'sym') return `S:${node.name}`;
  if (node.type === 'add') return `A(${node.args.map(astKey).join(',')})`;
  if (node.type === 'mul') return `M(${node.args.map(astKey).join(',')})`;
  if (node.type === 'pow') return `P(${astKey(node.base)},${astKey(node.exp)})`;
  if (node.type === 'fn') return `F:${node.name}(${node.args.map(astKey).join(',')})`;
  if (node.type === 'vec') return `V[${node.items.map(astKey).join(',')}]`;
  if (node.type === 'eq') return `E(${astKey(node.left)}=${astKey(node.right)})`;
  return JSON.stringify(node);
}

function astEqual(a: AstNode | null | undefined, b: AstNode | null | undefined): boolean {
  return astKey(a) === astKey(b);
}

function splitCoeff(node: AstNode): SplitCoeffResult {
  if (isExactNum(node)) return { coeff: node.value, core: null };
  if (node.type === 'mul') {
    let coeff: RationalLike = Rational.ONE;
    const rest: AstNode[] = [];
    for (const f of node.args) {
      if (isExactNum(f)) coeff = coeff.mul(f.value);
      else rest.push(f);
    }
    if (!rest.length) return { coeff, core: null };
    return { coeff, core: rest.length === 1 ? rest[0] : mulNode(rest) };
  }
  return { coeff: Rational.ONE, core: node };
}

function simplifyExactTrig(name: string, arg: AstNode): AstNode | null {
  // Check exact rational multiples of pi: k * pi
  let mult: RationalLike | null = null;
  if (isZeroNode(arg)) mult = Rational.ZERO;
  else if (arg.type === 'sym' && arg.name === 'pi') mult = Rational.ONE;
  else if (arg.type === 'mul' && arg.args.length === 2) {
    const [a, b] = arg.args;
    if (isExactNum(a) && b.type === 'sym' && b.name === 'pi') mult = a.value;
    else if (isExactNum(b) && a.type === 'sym' && a.name === 'pi') mult = b.value;
  }
  if (!mult) return null;
  // Reduce modulo 2
  const two = new Rational(2n, 1n);
  let k = mult;
  const q = k.n / (2n * k.d);
  k = k.sub(two.mul(new Rational(q, 1n)));
  if (k.isNeg()) k = k.add(two);
  const key = k.toString();
  const half = numNode(new Rational(1n, 2n));
  const sq2o2 = mulNode([half, powNode(numNode(2n), half)]);
  const sq3o2 = mulNode([half, powNode(numNode(3n), half)]);
  const sq3 = powNode(numNode(3n), half);
  const sq3o3 = mulNode([numNode(new Rational(1n, 3n)), sq3]);
  const neg = (x: AstNode): AstNode => simplify(mulNode([numNode(Rational.NEG_ONE), x]));
  const sinTable: Record<string, AstNode> = {
    '0': numNode(0n),
    '1/6': half,
    '1/4': sq2o2,
    '1/3': sq3o2,
    '1/2': numNode(1n),
    '2/3': sq3o2,
    '3/4': sq2o2,
    '5/6': half,
    '1': numNode(0n),
    '7/6': neg(half),
    '5/4': neg(sq2o2),
    '4/3': neg(sq3o2),
    '3/2': numNode(-1n),
    '5/3': neg(sq3o2),
    '7/4': neg(sq2o2),
    '11/6': neg(half),
  };
  const cosTable: Record<string, AstNode> = {
    '0': numNode(1n),
    '1/6': sq3o2,
    '1/4': sq2o2,
    '1/3': half,
    '1/2': numNode(0n),
    '2/3': neg(half),
    '3/4': neg(sq2o2),
    '5/6': neg(sq3o2),
    '1': numNode(-1n),
    '7/6': neg(sq3o2),
    '5/4': neg(sq2o2),
    '4/3': neg(half),
    '3/2': numNode(0n),
    '5/3': half,
    '7/4': sq2o2,
    '11/6': sq3o2,
  };
  const tanTable: Record<string, AstNode> = {
    '0': numNode(0n),
    '1/6': sq3o3,
    '1/4': numNode(1n),
    '1/3': sq3,
    '2/3': neg(sq3),
    '3/4': numNode(-1n),
    '5/6': neg(sq3o3),
    '1': numNode(0n),
    '7/6': sq3o3,
    '5/4': numNode(1n),
    '4/3': sq3,
    '5/3': neg(sq3),
    '7/4': numNode(-1n),
    '11/6': neg(sq3o3),
  };
  if (name === 'sin' && Object.hasOwn(sinTable, key)) return sinTable[key];
  if (name === 'cos' && Object.hasOwn(cosTable, key)) return cosTable[key];
  if (name === 'tan' && Object.hasOwn(tanTable, key)) return tanTable[key];
  return null;
}

function simplifySqrtRational(r: RationalLike): AstNode {
  if (r.isZero()) return numNode(0n);
  if (r.isNeg()) {
    return simplify(mulNode([simplifySqrtRational(r.neg()), symNode('i')]));
  }
  const factorSq = (n: bigint): { out: bigint; inside: bigint } => {
    if (n <= 1n) return { out: 1n, inside: n };
    const sr = integerSqrt(n);
    if (sr !== null) return { out: sr, inside: 1n };
    let out = 1n;
    let inside = 1n;
    for (const [p, e] of primeFactors(n)) {
      out *= p ** BigInt(Math.floor(e / 2));
      if (e % 2 === 1) inside *= p;
    }
    return { out, inside };
  };
  const numF = factorSq(r.n);
  const denF = factorSq(r.d);
  // Rationalize denominator: sqrt(a)/sqrt(b) = sqrt(a*b)/b
  const coeff = new Rational(numF.out, denF.out * denF.inside);
  const rad = numF.inside * denF.inside;
  if (rad === 1n) return numNode(coeff);
  const radNode = powNode(numNode(rad), numNode(new Rational(1n, 2n)));
  return coeff.isOne() ? radNode : mulNode([numNode(coeff), radNode]);
}

function simplify(node: AstNode): AstNode {
  if (!node) return node;
  if (node.type === 'num' || node.type === 'sym') return node;
  if (node.type === 'eq')
    return { type: 'eq', left: simplify(node.left), right: simplify(node.right) };
  if (node.type === 'ineq')
    return { type: 'ineq', op: node.op, left: simplify(node.left), right: simplify(node.right) };
  if (node.type === 'vec') return vecNode(node.items.map(simplify));

  if (node.type === 'fn') {
    const args = node.args.map(simplify);
    const name = node.name;
    const a0 = args[0];
    if (name === 'sqrt' && args.length === 1) {
      if (isExactNum(a0)) return simplifySqrtRational(a0.value);
      return simplify(powNode(a0, numNode(new Rational(1n, 2n))));
    }
    if (name === 'cbrt' && args.length === 1) {
      return simplify(powNode(a0, numNode(new Rational(1n, 3n))));
    }
    if (name === 'exp' && args.length === 1) {
      return simplify(powNode(symNode('e'), a0));
    }
    if (name === 'ln' && args.length === 1) {
      if (isOneNode(a0)) return numNode(0n);
      if (a0.type === 'sym' && a0.name === 'e') return numNode(1n);
      if (a0.type === 'pow' && a0.base.type === 'sym' && a0.base.name === 'e') return a0.exp;
      if (a0.type === 'fn' && a0.name === 'exp') return a0.args[0];
    }
    if (name === 'log' && args.length === 1) {
      if (isOneNode(a0)) return numNode(0n);
      if (a0.type === 'sym' && a0.name === 'e') return numNode(1n);
      return fnNode('ln', [a0]);
    }
    if (name === 'abs' && args.length === 1 && isExactNum(a0)) {
      return numNode(a0.value.abs());
    }
    if ((name === 'sin' || name === 'cos' || name === 'tan') && args.length === 1) {
      const exact = simplifyExactTrig(name, a0);
      if (exact) return exact;
      // Odd/even parity for negative leading coeff
      const sp = splitCoeff(a0);
      if (sp.coeff.isNeg()) {
        const posArg = simplify(mulNode([numNode(Rational.NEG_ONE), a0]));
        if (name === 'cos') return fnNode('cos', [posArg]);
        return simplify(mulNode([numNode(Rational.NEG_ONE), fnNode(name, [posArg])]));
      }
    }
    if (name === 'sinh' && isZeroNode(a0)) return numNode(0n);
    if (name === 'cosh' && isZeroNode(a0)) return numNode(1n);
    if (name === 'tanh' && isZeroNode(a0)) return numNode(0n);
    return fnNode(name, args);
  }

  if (node.type === 'pow') {
    const base = simplify(node.base);
    const exp = simplify(node.exp);
    if (isZeroNode(exp)) return numNode(1n);
    if (isOneNode(exp)) return base;
    if (isZeroNode(base) && isExactNum(exp) && !exp.value.isNeg()) return numNode(0n);
    if (isOneNode(base)) return numNode(1n);
    // e^(ln(u)) -> u
    if (base.type === 'sym' && base.name === 'e' && exp.type === 'fn' && exp.name === 'ln') {
      return exp.args[0];
    }
    // i^k simplification
    if (base.type === 'sym' && base.name === 'i' && isIntNode(exp)) {
      const mod = ((exp.value.n % 4n) + 4n) % 4n;
      if (mod === 0n) return numNode(1n);
      if (mod === 1n) return symNode('i');
      if (mod === 2n) return numNode(-1n);
      return mulNode([numNode(-1n), symNode('i')]);
    }
    // Exact rational base ^ exact integer exponent
    if (isExactNum(base) && isIntNode(exp)) {
      const k = Number(exp.value.n);
      if (Math.abs(k) <= 256) {
        return numNode(base.value.powInt(k));
      }
    }
    // Exact rational ^ 1/2
    if (isExactNum(base) && isExactNum(exp) && exp.value.equals(new Rational(1n, 2n))) {
      return simplifySqrtRational(base.value);
    }
    // (a^b)^c -> a^(b*c) when c is integer
    if (base.type === 'pow' && isIntNode(exp)) {
      return simplify(powNode(base.base, mulNode([base.exp, exp])));
    }
    // (a * b)^n -> a^n * b^n for integer n
    if (base.type === 'mul' && isIntNode(exp)) {
      return simplify(mulNode(base.args.map((f) => powNode(f, exp))));
    }
    return powNode(base, exp);
  }

  if (node.type === 'mul') {
    const flat: AstNode[] = [];
    for (const raw of node.args) {
      const f = simplify(raw);
      if (f.type === 'mul') flat.push(...f.args);
      else flat.push(f);
    }
    let coeff: RationalLike = Rational.ONE;
    let floatCoeff: number | null = null;
    const powers = new Map<string, { base: AstNode; exp: AstNode }>(); // baseKey -> { base, exp }
    for (const f of flat) {
      if (isExactNum(f)) {
        if (f.value.isZero()) return numNode(0n);
        coeff = coeff.mul(f.value);
        continue;
      }
      if (f.type === 'num' && !f.exact) {
        if (f.value === 0) return numNode(0n);
        floatCoeff = (floatCoeff ?? 1) * f.value;
        continue;
      }
      const b = f.type === 'pow' ? f.base : f;
      const e = f.type === 'pow' ? f.exp : numNode(1n);
      const key = astKey(b);
      if (powers.has(key)) {
        const entry = powers.get(key)!;
        entry.exp = simplify(addNode([entry.exp, e]));
      } else {
        powers.set(key, { base: b, exp: e });
      }
    }
    const factors: AstNode[] = [];
    if (floatCoeff !== null) {
      const merged = floatCoeff * coeff.toNumber();
      if (merged === 0) return numNode(0n);
      if (merged !== 1) factors.push(numNode(merged));
    } else if (!coeff.isOne()) {
      factors.push(numNode(coeff));
    }
    const sorted = [...powers.entries()].sort((a, b) => a[0].localeCompare(b[0]));
    for (const [, { base, exp }] of sorted) {
      if (isZeroNode(exp)) continue;
      if (isOneNode(exp)) factors.push(base);
      else factors.push(simplify(powNode(base, exp)));
    }
    if (!factors.length) return numNode(1n);
    if (factors.length === 1) return factors[0];
    // Re-collect if pow simplification produced exact numbers (e.g. i*i = -1)
    if (factors.filter(isExactNum).length > 1) return simplify(mulNode(factors));
    return mulNode(factors);
  }

  if (node.type === 'add') {
    const flat: AstNode[] = [];
    for (const raw of node.args) {
      const t = simplify(raw);
      if (t.type === 'add') flat.push(...t.args);
      else flat.push(t);
    }
    let constRat: RationalLike = Rational.ZERO;
    let constFloat: number | null = null;
    const terms = new Map<string, { core: AstNode; coeff: RationalLike }>(); // coreKey -> { core, coeff }
    for (const t of flat) {
      if (isExactNum(t)) {
        constRat = constRat.add(t.value);
        continue;
      }
      if (t.type === 'num' && !t.exact) {
        constFloat = (constFloat ?? 0) + t.value;
        continue;
      }
      const { coeff, core } = splitCoeff(t);
      if (!core) {
        constRat = constRat.add(coeff);
        continue;
      }
      const key = astKey(core);
      if (terms.has(key)) {
        terms.get(key)!.coeff = terms.get(key)!.coeff.add(coeff);
      } else {
        terms.set(key, { core, coeff });
      }
    }

    // Pythagorean identity reduction: c*sin(u)^2 + c*cos(u)^2 -> c
    const keys = [...terms.keys()];
    for (const k of keys) {
      const entry = terms.get(k);
      if (!entry || entry.coeff.isZero()) continue;
      if (
        entry.core.type === 'pow' &&
        isExactNum(entry.core.exp) &&
        entry.core.exp.value.equals(new Rational(2n, 1n)) &&
        entry.core.base.type === 'fn' &&
        entry.core.base.name === 'sin'
      ) {
        const u = entry.core.base.args[0];
        const cosSq = powNode(fnNode('cos', [u]), numNode(2n));
        const ck = astKey(cosSq);
        const cosEntry = terms.get(ck);
        if (cosEntry && cosEntry.coeff.equals(entry.coeff)) {
          constRat = constRat.add(entry.coeff);
          terms.delete(k);
          terms.delete(ck);
        }
      }
    }

    const termDegree = (n: AstNode | null | undefined): number => {
      if (!n) return 0;
      if (n.type === 'sym') return CONSTANTS.has(n.name) ? 0 : 1;
      if (n.type === 'pow' && isExactNum(n.exp)) return n.exp.value.toNumber();
      if (n.type === 'mul') return n.args.reduce((s, f) => s + termDegree(f), 0);
      return 0.5;
    };
    const out: AstNode[] = [];
    const sorted = [...terms.entries()].sort((a, b) => {
      const dd = termDegree(b[1].core) - termDegree(a[1].core);
      return dd !== 0 ? dd : a[0].localeCompare(b[0]);
    });
    for (const [, { core, coeff }] of sorted) {
      if (coeff.isZero()) continue;
      if (coeff.isOne()) out.push(core);
      else out.push(simplify(mulNode([numNode(coeff), core])));
    }
    if (constFloat !== null) {
      const merged = constFloat + constRat.toNumber();
      if (merged !== 0) out.push(numNode(merged));
    } else if (!constRat.isZero()) {
      out.push(numNode(constRat));
    }
    if (!out.length) return numNode(0n);
    if (out.length === 1) return out[0];
    return addNode(out);
  }

  return node;
}

function expand(node: AstNode): AstNode {
  if (!node) return node;
  if (node.type === 'add') return simplify(addNode(node.args.map(expand)));
  if (node.type === 'mul') {
    const factors = node.args.map(expand);
    let acc: AstNode[] = [numNode(1n)];
    for (const f of factors) {
      const rhsTerms = f.type === 'add' ? f.args : [f];
      const next: AstNode[] = [];
      for (const a of acc) {
        for (const b of rhsTerms) {
          next.push(simplify(mulNode([a, b])));
        }
      }
      acc = next;
    }
    return simplify(addNode(acc));
  }
  if (node.type === 'pow') {
    const base = expand(node.base);
    const exp = simplify(node.exp);
    if (base.type === 'add' && isIntNode(exp)) {
      const k = Number(exp.value.n);
      if (k >= 2 && k <= 16) {
        let cur: AstNode = base;
        for (let i = 1; i < k; i++) {
          const leftTerms = cur.type === 'add' ? cur.args : [cur];
          const rightTerms = base.type === 'add' ? base.args : [base];
          const next: AstNode[] = [];
          for (const a of leftTerms) {
            for (const b of rightTerms) {
              next.push(simplify(mulNode([a, b])));
            }
          }
          cur = simplify(addNode(next));
        }
        return cur;
      }
      if (k < 0 && k >= -10) {
        return powNode(expand(powNode(base, numNode(BigInt(-k)))), numNode(-1n));
      }
    }
    return simplify(powNode(base, exp));
  }
  if (node.type === 'fn') return simplify(fnNode(node.name, node.args.map(expand)));
  if (node.type === 'eq') return { type: 'eq', left: expand(node.left), right: expand(node.right) };
  return simplify(node);
}

// ---- Exact Univariate Polynomial Arithmetic over Rational ----
// Represented as ascending array of Rational coeffs: [c0, c1, ..., cn] with cn != 0 (or [] for 0)
function polyTrim(p: Poly): Poly {
  const out = [...p];
  while (out.length && out[out.length - 1].isZero()) out.pop();
  return out;
}

function polyAdd(a: Poly, b: Poly): Poly {
  const len = Math.max(a.length, b.length);
  const out: Poly = [];
  for (let i = 0; i < len; i++) {
    out.push((a[i] || Rational.ZERO).add(b[i] || Rational.ZERO));
  }
  return polyTrim(out);
}

function polySub(a: Poly, b: Poly): Poly {
  const len = Math.max(a.length, b.length);
  const out: Poly = [];
  for (let i = 0; i < len; i++) {
    out.push((a[i] || Rational.ZERO).sub(b[i] || Rational.ZERO));
  }
  return polyTrim(out);
}

function polyMul(a: Poly, b: Poly): Poly {
  if (!a.length || !b.length) return [];
  const out: Poly = Array.from({ length: a.length + b.length - 1 }, () => Rational.ZERO);
  for (let i = 0; i < a.length; i++) {
    for (let j = 0; j < b.length; j++) {
      out[i + j] = out[i + j].add(a[i].mul(b[j]));
    }
  }
  return polyTrim(out);
}

function polyDivMod(a: Poly, b: Poly): PolyDivResult {
  b = polyTrim(b);
  if (!b.length) throw new Error('Polynomial division by zero');
  let rem = polyTrim(a);
  const degB = b.length - 1;
  const leadB = b[degB];
  const q: Poly = Array.from({ length: Math.max(0, rem.length - degB) }, () => Rational.ZERO);
  while (rem.length > degB) {
    const shift = rem.length - 1 - degB;
    const factor = rem[rem.length - 1].div(leadB);
    q[shift] = factor;
    for (let i = 0; i <= degB; i++) {
      rem[shift + i] = rem[shift + i].sub(factor.mul(b[i]));
    }
    rem = polyTrim(rem);
  }
  return { q: polyTrim(q), r: rem };
}

function polyMonic(p: Poly): Poly {
  p = polyTrim(p);
  if (!p.length) return [];
  const lead = p[p.length - 1];
  return p.map((c) => c.div(lead));
}

function polyGcd(a: Poly, b: Poly): Poly {
  a = polyMonic(a);
  b = polyMonic(b);
  while (b.length) {
    const { r } = polyDivMod(a, b);
    a = b;
    b = polyMonic(r);
  }
  return a;
}

function polyEval(p: Poly, x: RationalInput): RationalLike {
  let acc: RationalLike = Rational.ZERO;
  for (let i = p.length - 1; i >= 0; i--) {
    acc = acc.mul(x).add(p[i]);
  }
  return acc;
}

function toPoly(node: AstNode, varName: string): Poly | null {
  node = expand(node);
  if (isExactNum(node)) return node.value.isZero() ? [] : [node.value];
  if (node.type === 'sym') {
    if (node.name === varName) return [Rational.ZERO, Rational.ONE];
    return null;
  }
  if (node.type === 'add') {
    let acc: Poly = [];
    for (const term of node.args) {
      const tp = toPoly(term, varName);
      if (!tp) return null;
      acc = polyAdd(acc, tp);
    }
    return acc;
  }
  if (node.type === 'mul') {
    let acc: Poly = [Rational.ONE];
    for (const f of node.args) {
      const fp = toPoly(f, varName);
      if (!fp) return null;
      acc = polyMul(acc, fp);
    }
    return acc;
  }
  if (node.type === 'pow') {
    if (!isIntNode(node.exp) || node.exp.value.isNeg()) return null;
    const k = Number(node.exp.value.n);
    if (k > 64) return null;
    const bp = toPoly(node.base, varName);
    if (!bp) return null;
    let acc: Poly = [Rational.ONE];
    for (let i = 0; i < k; i++) acc = polyMul(acc, bp);
    return acc;
  }
  return null;
}

function fromPoly(p: Poly, varName: string): AstNode {
  p = polyTrim(p);
  if (!p.length) return numNode(0n);
  const terms: AstNode[] = [];
  for (let i = p.length - 1; i >= 0; i--) {
    if (p[i].isZero()) continue;
    if (i === 0) {
      terms.push(numNode(p[i]));
    } else {
      const xPow = i === 1 ? symNode(varName) : powNode(symNode(varName), numNode(BigInt(i)));
      terms.push(p[i].isOne() ? xPow : mulNode([numNode(p[i]), xPow]));
    }
  }
  return terms.length === 1 ? terms[0] : addNode(terms);
}

function divisorsBig(n: bigint): bigint[] {
  n = n < 0n ? -n : n;
  if (n === 0n) return [1n];
  if (n > 1000000n) return [1n, n];
  const pf = primeFactors(n);
  let divs: bigint[] = [1n];
  for (const [p, e] of pf) {
    const next: bigint[] = [];
    let pk = 1n;
    for (let i = 0; i <= e; i++) {
      for (const d of divs) next.push(d * pk);
      pk *= p;
    }
    divs = next;
  }
  return divs;
}

interface FactorEntry {
  key: string;
  poly: Poly;
  mult: number;
}

function factorPolynomial(poly: Poly, varName: string): AstNode {
  poly = polyTrim(poly);
  if (!poly.length) return numNode(0n);
  if (poly.length <= 1) return numNode(poly[0]);

  // Clear denominators and extract integer content
  let lcmDen = 1n;
  for (const c of poly) lcmDen = (lcmDen / bigGcd(lcmDen, c.d)) * c.d;
  let intCoeffs = poly.map((c) => c.n * (lcmDen / c.d));
  let content = 0n;
  for (const c of intCoeffs) content = bigGcd(content, c);
  if (intCoeffs[intCoeffs.length - 1] < 0n) content = -content;
  intCoeffs = intCoeffs.map((c) => c / content);
  let cur: Poly = intCoeffs.map((c) => new Rational(c, 1n));
  const overallScalar = new Rational(content, lcmDen);

  const factors: FactorEntry[] = []; // Array<{ poly, mult }>
  const pushFactor = (fPoly: Poly): void => {
    const key = fPoly.map((c) => c.toString()).join(',');
    const existing = factors.find((x) => x.key === key);
    if (existing) existing.mult++;
    else factors.push({ key, poly: fPoly, mult: 1 });
  };

  // Factor out powers of x
  while (cur.length > 1 && cur[0].isZero()) {
    pushFactor([Rational.ZERO, Rational.ONE]);
    cur.shift();
  }

  // Rational root theorem deflation
  let found = true;
  while (found && cur.length > 2) {
    found = false;
    const c0 = cur[0].n;
    const cn = cur[cur.length - 1].n;
    const pDivs = divisorsBig(c0);
    const qDivs = divisorsBig(cn);
    outer: for (const p of pDivs) {
      for (const q of qDivs) {
        if (bigGcd(p, q) !== 1n) continue;
        for (const sign of [1n, -1n]) {
          const r = new Rational(sign * p, q);
          if (polyEval(cur, r).isZero()) {
            // Factor (q*x - sign*p)
            const lin: Poly = [new Rational(-sign * p, 1n), new Rational(q, 1n)];
            const { q: quot, r: rem } = polyDivMod(cur, lin);
            if (!rem.length) {
              pushFactor(lin);
              cur = quot;
              found = true;
              break outer;
            }
          }
        }
      }
    }
  }

  // Remaining factor
  if (cur.length > 1) {
    // Normalize remaining factor to integer content
    let l2 = 1n;
    for (const c of cur) l2 = (l2 / bigGcd(l2, c.d)) * c.d;
    cur = cur.map((c) => new Rational(c.n * (l2 / c.d), 1n));
    pushFactor(cur);
    const remScale = new Rational(1n, l2);
    const totalScalar = overallScalar.mul(remScale);
    return buildFactoredAst(totalScalar, factors, varName);
  }
  const remScalar = cur.length === 1 ? cur[0] : Rational.ONE;
  return buildFactoredAst(overallScalar.mul(remScalar), factors, varName);
}

function buildFactoredAst(scalar: RationalLike, factors: FactorEntry[], varName: string): AstNode {
  const parts: AstNode[] = [];
  if (!scalar.isOne()) parts.push(numNode(scalar));
  for (const { poly, mult } of factors) {
    const ast = fromPoly(poly, varName);
    parts.push(mult === 1 ? ast : powNode(ast, numNode(BigInt(mult))));
  }
  if (!parts.length) return numNode(1n);
  return parts.length === 1 ? parts[0] : mulNode(parts);
}

function factor(node: AstNode, varName?: string): AstNode {
  const vars = [...freeVars(node)];
  const v = varName || vars[0] || 'x';
  const poly = toPoly(node, v);
  if (poly && poly.length >= 2) {
    return factorPolynomial(poly, v);
  }
  return simplify(node);
}

// Split expression into numerator / denominator
function splitFraction(node: AstNode): FractionParts {
  node = simplify(node);
  if (node.type === 'pow' && isExactNum(node.exp) && node.exp.value.isNeg()) {
    return { num: numNode(1n), den: simplify(powNode(node.base, numNode(node.exp.value.neg()))) };
  }
  if (node.type === 'mul') {
    const numF: AstNode[] = [];
    const denF: AstNode[] = [];
    for (const f of node.args) {
      if (isExactNum(f) && !f.value.isInt()) {
        numF.push(numNode(f.value.n));
        denF.push(numNode(f.value.d));
      } else if (f.type === 'pow' && isExactNum(f.exp) && f.exp.value.isNeg()) {
        denF.push(simplify(powNode(f.base, numNode(f.exp.value.neg()))));
      } else {
        numF.push(f);
      }
    }
    return {
      num: numF.length ? simplify(mulNode(numF)) : numNode(1n),
      den: denF.length ? simplify(mulNode(denF)) : numNode(1n),
    };
  }
  if (isExactNum(node) && !node.value.isInt()) {
    return { num: numNode(node.value.n), den: numNode(node.value.d) };
  }
  return { num: node, den: numNode(1n) };
}

function together(node: AstNode, varName?: string): AstNode {
  node = simplify(node);
  if (node.type === 'add') {
    const fracs = node.args.map(splitFraction);
    let num = fracs[0].num;
    let den = fracs[0].den;
    for (let i = 1; i < fracs.length; i++) {
      num = expand(addNode([mulNode([num, fracs[i].den]), mulNode([fracs[i].num, den])]));
      den = expand(mulNode([den, fracs[i].den]));
    }
    return cancelRational(num, den, varName);
  }
  const { num, den } = splitFraction(node);
  return cancelRational(num, den, varName);
}

function cancelRational(num: AstNode, den: AstNode, varName?: string): AstNode {
  if (isOneNode(den)) return simplify(num);
  const vars = [...new Set([...freeVars(num), ...freeVars(den)])];
  const v = varName || vars[0];
  if (v) {
    const pN = toPoly(num, v);
    const pD = toPoly(den, v);
    if (pN && pD && pD.length) {
      const g = polyGcd(pN, pD);
      if (g.length > 1) {
        const qN = polyDivMod(pN, g).q;
        const qD = polyDivMod(pD, g).q;
        const nAst = fromPoly(qN, v);
        const dAst = fromPoly(qD, v);
        return isOneNode(dAst) ? nAst : simplify(mulNode([nAst, powNode(dAst, numNode(-1n))]));
      }
    }
  }
  return simplify(mulNode([num, powNode(den, numNode(-1n))]));
}

module.exports = {
  CONSTANTS,
  isExactNum,
  isZeroNode,
  isOneNode,
  isIntNode,
  freeVars,
  containsVar,
  subs,
  astKey,
  astEqual,
  splitCoeff,
  simplify,
  expand,
  factor,
  together,
  splitFraction,
  toPoly,
  fromPoly,
  polyTrim,
  polyAdd,
  polySub,
  polyMul,
  polyDivMod,
  polyGcd,
  polyEval,
  polyMonic,
};
