/* SPDX-License-Identifier: GPL-3.0-or-later; Copyright (c) 2026 B5-Software */
'use strict';

import type {
  AlgebraModule,
  AstNode,
  ComplexLike,
  ExactNumNode,
  RationalModule,
  VecNode,
} from './types.cjs';

const { Rational, Complex } = require('./rational.cjs') as RationalModule;
const { isExactNum } = require('./algebra.cjs') as AlgebraModule;

const PREC = {
  assign: 5,
  rel: 10,
  add: 20,
  mul: 30,
  unary: 35,
  pow: 40,
  atom: 50,
};

function fmtFloat(n: number): string {
  if (!Number.isFinite(n)) return n > 0 ? 'inf' : n < 0 ? '-inf' : 'NaN';
  if (Math.abs(n) < 1e-14) return '0';
  return Number(n.toPrecision(12)).toString();
}

function toAscii(node: AstNode | null | undefined, parentPrec = 0): string {
  if (!node) return '';
  if (node.type === 'num') {
    const s = node.exact ? node.value.toString() : fmtFloat(node.value);
    const wrap = parentPrec > PREC.mul && s.includes('/');
    return wrap ? `(${s})` : s;
  }
  if (node.type === 'sym') return node.name;
  if (node.type === 'vec') return `[${node.items.map((x) => toAscii(x, 0)).join(', ')}]`;
  if (node.type === 'eq')
    return `${toAscii(node.left, PREC.rel)} = ${toAscii(node.right, PREC.rel)}`;
  if (node.type === 'ineq')
    return `${toAscii(node.left, PREC.rel)} ${node.op} ${toAscii(node.right, PREC.rel)}`;
  if (node.type === 'assign')
    return `${toAscii(node.target, PREC.assign)} := ${toAscii(node.value, PREC.assign)}`;
  if (node.type === 'fn') return `${node.name}(${node.args.map((a) => toAscii(a, 0)).join(', ')})`;

  if (node.type === 'add') {
    let out = '';
    for (let i = 0; i < node.args.length; i++) {
      const term = node.args[i];
      let neg = false;
      let display = term;
      if (isExactNum(term) && term.value.isNeg()) {
        neg = true;
        display = { type: 'num', value: term.value.neg(), exact: true };
      } else if (term.type === 'num' && !term.exact && term.value < 0) {
        neg = true;
        display = { type: 'num', value: -term.value, exact: false };
      } else if (term.type === 'mul' && isExactNum(term.args[0]) && term.args[0].value.isNeg()) {
        neg = true;
        const posFirst = term.args[0].value.neg();
        const rest = term.args.slice(1);
        display = posFirst.isOne()
          ? rest.length === 1
            ? rest[0]
            : { type: 'mul', args: rest }
          : { type: 'mul', args: [{ type: 'num', value: posFirst, exact: true }, ...rest] };
      }
      const str = toAscii(display, PREC.add);
      if (i === 0) out += neg ? `-${str}` : str;
      else out += neg ? ` - ${str}` : ` + ${str}`;
    }
    return parentPrec > PREC.add ? `(${out})` : out;
  }

  if (node.type === 'mul') {
    let sign = '';
    const numParts: AstNode[] = [];
    const denParts: AstNode[] = [];
    for (const f of node.args) {
      if (isExactNum(f)) {
        let r = f.value;
        if (r.isNeg()) {
          sign = sign === '-' ? '' : '-';
          r = r.neg();
        }
        if (r.n !== 1n) numParts.push({ type: 'num', value: new Rational(r.n, 1n), exact: true });
        if (r.d !== 1n) denParts.push({ type: 'num', value: new Rational(r.d, 1n), exact: true });
      } else if (f.type === 'pow' && isExactNum(f.exp) && f.exp.value.isNeg()) {
        const posExp = f.exp.value.neg();
        denParts.push(
          posExp.isOne()
            ? f.base
            : { type: 'pow', base: f.base, exp: { type: 'num', value: posExp, exact: true } },
        );
      } else {
        numParts.push(f);
      }
    }
    const joinFactors = (arr: AstNode[]): string =>
      arr.length ? arr.map((x) => toAscii(x, PREC.mul)).join('*') : '1';
    let s = joinFactors(numParts);
    if (denParts.length) {
      const d = joinFactors(denParts);
      s = `${numParts.length > 1 ? `(${s})` : s}/${denParts.length > 1 ? `(${d})` : d}`;
    }
    s = sign + s;
    return parentPrec > PREC.mul ? `(${s})` : s;
  }

  if (node.type === 'pow') {
    if (isExactNum(node.exp) && node.exp.value.equals(new Rational(1n, 2n))) {
      return `sqrt(${toAscii(node.base, 0)})`;
    }
    const b = toAscii(node.base, PREC.pow + 1);
    const e = toAscii(node.exp, PREC.pow);
    const s = `${b}^${e}`;
    return parentPrec > PREC.pow ? `(${s})` : s;
  }
  return '';
}

const LATEX_SYM: Record<string, string> = {
  pi: '\\pi',
  inf: '\\infty',
  alpha: '\\alpha',
  beta: '\\beta',
  gamma: '\\gamma',
  delta: '\\delta',
  theta: '\\theta',
  lambda: '\\lambda',
  mu: '\\mu',
  sigma: '\\sigma',
  omega: '\\omega',
  phi: '\\phi',
};

const LATEX_FN = new Set<string>([
  'sin',
  'cos',
  'tan',
  'cot',
  'sec',
  'csc',
  'sinh',
  'cosh',
  'tanh',
  'ln',
  'log',
  'exp',
  'det',
  'min',
  'max',
]);

function toLatex(node: AstNode | null | undefined, parentPrec = 0): string {
  if (!node) return '';
  if (node.type === 'num') {
    const s = node.exact ? node.value.toLatex() : fmtFloat(node.value);
    return parentPrec > PREC.mul && node.exact && !node.value.isInt() ? `\\left(${s}\\right)` : s;
  }
  if (node.type === 'sym') return LATEX_SYM[node.name] || node.name;
  if (node.type === 'vec') {
    const items = node.items;
    if (items.length && items.every((row): row is VecNode => row.type === 'vec')) {
      const rows = items
        .map((row) => row.items.map((x) => toLatex(x, 0)).join(' & '))
        .join(' \\\\ ');
      return `\\begin{bmatrix} ${rows} \\end{bmatrix}`;
    }
    return `\\left[${node.items.map((x) => toLatex(x, 0)).join(', ')}\\right]`;
  }
  if (node.type === 'eq')
    return `${toLatex(node.left, PREC.rel)} = ${toLatex(node.right, PREC.rel)}`;
  if (node.type === 'ineq') {
    const opMap: Record<string, string> = { '<': '<', '>': '>', '<=': '\\le', '>=': '\\ge' };
    return `${toLatex(node.left, PREC.rel)} ${opMap[node.op] || node.op} ${toLatex(node.right, PREC.rel)}`;
  }
  if (node.type === 'assign') return `${toLatex(node.target, 0)} := ${toLatex(node.value, 0)}`;
  if (node.type === 'fn') {
    if (node.name === 'sqrt' && node.args.length === 1)
      return `\\sqrt{${toLatex(node.args[0], 0)}}`;
    if (node.name === 'abs' && node.args.length === 1)
      return `\\left|${toLatex(node.args[0], 0)}\\right|`;
    if (node.name === 'factorial' && node.args.length === 1)
      return `${toLatex(node.args[0], PREC.pow)}!`;
    const fn = LATEX_FN.has(node.name) ? `\\${node.name}` : `\\operatorname{${node.name}}`;
    return `${fn}\\left(${node.args.map((a) => toLatex(a, 0)).join(', ')}\\right)`;
  }

  if (node.type === 'add') {
    let out = '';
    for (let i = 0; i < node.args.length; i++) {
      const term = node.args[i];
      let neg = false;
      let display = term;
      if (isExactNum(term) && term.value.isNeg()) {
        neg = true;
        display = { type: 'num', value: term.value.neg(), exact: true };
      } else if (term.type === 'num' && !term.exact && term.value < 0) {
        neg = true;
        display = { type: 'num', value: -term.value, exact: false };
      } else if (term.type === 'mul' && isExactNum(term.args[0]) && term.args[0].value.isNeg()) {
        neg = true;
        const posFirst = term.args[0].value.neg();
        const rest = term.args.slice(1);
        display = posFirst.isOne()
          ? rest.length === 1
            ? rest[0]
            : { type: 'mul', args: rest }
          : { type: 'mul', args: [{ type: 'num', value: posFirst, exact: true }, ...rest] };
      }
      const str = toLatex(display, PREC.add);
      if (i === 0) out += neg ? `-${str}` : str;
      else out += neg ? ` - ${str}` : ` + ${str}`;
    }
    return parentPrec > PREC.add ? `\\left(${out}\\right)` : out;
  }

  if (node.type === 'mul') {
    let sign = '';
    const numParts: AstNode[] = [];
    const denParts: AstNode[] = [];
    for (const f of node.args) {
      if (isExactNum(f)) {
        let r = f.value;
        if (r.isNeg()) {
          sign = sign === '-' ? '' : '-';
          r = r.neg();
        }
        if (r.n !== 1n) numParts.push({ type: 'num', value: new Rational(r.n, 1n), exact: true });
        if (r.d !== 1n) denParts.push({ type: 'num', value: new Rational(r.d, 1n), exact: true });
      } else if (f.type === 'pow' && isExactNum(f.exp) && f.exp.value.isNeg()) {
        const posExp = f.exp.value.neg();
        denParts.push(
          posExp.isOne()
            ? f.base
            : { type: 'pow', base: f.base, exp: { type: 'num', value: posExp, exact: true } },
        );
      } else {
        numParts.push(f);
      }
    }
    const renderProd = (arr: AstNode[]): string => {
      if (!arr.length) return '1';
      let res = '';
      for (let i = 0; i < arr.length; i++) {
        const cur = arr[i];
        const s = toLatex(cur, PREC.mul);
        if (i > 0) {
          const prev = arr[i - 1];
          const needsDot =
            cur.type === 'num' ||
            (prev.type === 'num' && cur.type === 'pow' && cur.base.type === 'num');
          res += needsDot ? ' \\cdot ' : ' ';
        }
        res += s;
      }
      return res;
    };
    const body = denParts.length
      ? `\\frac{${renderProd(numParts)}}{${renderProd(denParts)}}`
      : renderProd(numParts);
    const s = sign + body;
    return parentPrec > PREC.mul ? `\\left(${s}\\right)` : s;
  }

  if (node.type === 'pow') {
    if (isExactNum(node.exp) && node.exp.value.equals(new Rational(1n, 2n))) {
      return `\\sqrt{${toLatex(node.base, 0)}}`;
    }
    const b = toLatex(node.base, PREC.pow + 1);
    const e = toLatex(node.exp, 0);
    const s = `${b}^{${e}}`;
    return parentPrec > PREC.pow ? `\\left(${s}\\right)` : s;
  }
  return '';
}

function erfApprox(x: number): number {
  const sign = x < 0 ? -1 : 1;
  x = Math.abs(x);
  const t = 1 / (1 + 0.3275911 * x);
  const y =
    1 -
    ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) *
      t *
      Math.exp(-x * x);
  return sign * y;
}

// Fast real-valued numeric evaluator for 60fps 2D/3D Canvas plotting & numerical methods
function evaluateReal(
  node: AstNode | null | undefined,
  scope: Record<string, unknown> = {},
): number {
  if (!node) return NaN;
  if (node.type === 'ineq' || node.type === 'eq') {
    const a = evaluateReal(node.left, scope),
      b = evaluateReal(node.right, scope);
    if (!Number.isFinite(a) || !Number.isFinite(b)) return NaN;
    const op = (node as { op?: string }).op;
    const comparisons: Record<string, boolean> = {
      '>': a > b,
      '<': a < b,
      '>=': a >= b,
      '<=': a <= b,
      '!=': a !== b,
    };
    return Number((op !== undefined ? comparisons[op] : undefined) ?? a === b);
  }
  if (node.type === 'num') return node.exact ? node.value.toNumber() : node.value;
  if (node.type === 'sym') {
    if (node.name === 'pi') return Math.PI;
    if (node.name === 'e') return Math.E;
    if (node.name === 'inf') return Infinity;
    if (Object.hasOwn(scope, node.name)) return Number(scope[node.name]);
    return NaN;
  }
  if (node.type === 'add') {
    let s = 0;
    for (const a of node.args) s += evaluateReal(a, scope);
    return s;
  }
  if (node.type === 'mul') {
    let p = 1;
    for (const a of node.args) p *= evaluateReal(a, scope);
    return p;
  }
  if (node.type === 'pow') {
    const b = evaluateReal(node.base, scope);
    const e = evaluateReal(node.exp, scope);
    if (b < 0 && Number.isFinite(e) && !Number.isInteger(e)) {
      // Handle real odd roots like x^(1/3)
      const inv = Math.round(1 / e);
      if (Math.abs(1 / inv - e) < 1e-10 && inv % 2 !== 0) {
        return -Math.pow(-b, e);
      }
    }
    return Math.pow(b, e);
  }
  if (node.type === 'fn') {
    if (node.name === 'if') {
      const cond = evaluateReal(node.args[0], scope);
      return Number.isNaN(cond) ? NaN : evaluateReal(node.args[cond ? 1 : 2], scope);
    }
    const a = node.args.map((x) => evaluateReal(x, scope));
    const x = a[0];
    switch (node.name) {
      case 'sin':
        return Math.sin(x);
      case 'cos':
        return Math.cos(x);
      case 'tan':
        return Math.tan(x);
      case 'cot':
        return 1 / Math.tan(x);
      case 'sec':
        return 1 / Math.cos(x);
      case 'csc':
        return 1 / Math.sin(x);
      case 'asin':
        return Math.asin(x);
      case 'acos':
        return Math.acos(x);
      case 'atan':
        return Math.atan(x);
      case 'sinh':
        return Math.sinh(x);
      case 'cosh':
        return Math.cosh(x);
      case 'tanh':
        return Math.tanh(x);
      case 'asinh':
        return Math.asinh(x);
      case 'acosh':
        return Math.acosh(x);
      case 'atanh':
        return Math.atanh(x);
      case 'exp':
        return Math.exp(x);
      case 'ln':
        return Math.log(x);
      case 'log':
        return a.length === 2 ? Math.log(x) / Math.log(a[1]) : Math.log(x);
      case 'log10':
        return Math.log10(x);
      case 'log2':
        return Math.log2(x);
      case 'sqrt':
        return Math.sqrt(x);
      case 'cbrt':
        return Math.cbrt(x);
      case 'abs':
        return Math.abs(x);
      case 'sign':
        return Math.sign(x);
      case 'mod':
        return ((x % a[1]) + a[1]) % a[1];
      case 'atan2':
        return Math.atan2(x, a[1]);
      case 'nroot':
        return x < 0 && Math.abs(a[1] % 2) === 1 ? -Math.pow(-x, 1 / a[1]) : Math.pow(x, 1 / a[1]);
      case 'floor':
        return Math.floor(x);
      case 'ceil':
        return Math.ceil(x);
      case 'round':
        return Math.round(x);
      case 'erf':
        return erfApprox(x);
      case 'min':
        return Math.min(...a);
      case 'max':
        return Math.max(...a);
      case 'factorial': {
        if (x < 0 || !Number.isInteger(x) || x > 170) return NaN;
        let r = 1;
        for (let k = 2; k <= x; k++) r *= k;
        return r;
      }
      default:
        return NaN;
    }
  }
  return NaN;
}

function evaluateComplex(
  node: AstNode | null | undefined,
  scope: Record<string, unknown> = {},
): ComplexLike {
  if (!node) return new Complex(NaN, NaN);
  if (node.type === 'num') return new Complex(node.exact ? node.value.toNumber() : node.value, 0);
  if (node.type === 'sym') {
    if (node.name === 'pi') return new Complex(Math.PI, 0);
    if (node.name === 'e') return new Complex(Math.E, 0);
    if (node.name === 'i') return new Complex(0, 1);
    if (Object.hasOwn(scope, node.name)) return Complex.from(scope[node.name]);
    return new Complex(NaN, NaN);
  }
  if (node.type === 'add')
    return node.args.reduce<ComplexLike>(
      (acc, a) => acc.add(evaluateComplex(a, scope)),
      new Complex(0, 0),
    );
  if (node.type === 'mul')
    return node.args.reduce<ComplexLike>(
      (acc, a) => acc.mul(evaluateComplex(a, scope)),
      new Complex(1, 0),
    );
  if (node.type === 'pow')
    return evaluateComplex(node.base, scope).pow(evaluateComplex(node.exp, scope));
  if (node.type === 'fn') {
    const z = evaluateComplex(node.args[0], scope);
    switch (node.name) {
      case 'sin':
        return z.sin();
      case 'cos':
        return z.cos();
      case 'tan':
        return z.tan();
      case 'exp':
        return z.exp();
      case 'ln':
      case 'log':
        return z.log();
      case 'sqrt':
        return z.sqrt();
      case 'abs':
        return new Complex(z.abs(), 0);
      case 're':
        return new Complex(z.re, 0);
      case 'im':
        return new Complex(z.im, 0);
      case 'conj':
        return z.conj();
      case 'arg':
        return new Complex(z.arg(), 0);
      default:
        return new Complex(evaluateReal(node, scope), 0);
    }
  }
  return new Complex(NaN, NaN);
}

module.exports = {
  toAscii,
  toLatex,
  fmtFloat,
  erfApprox,
  evaluateReal,
  evaluateComplex,
};
