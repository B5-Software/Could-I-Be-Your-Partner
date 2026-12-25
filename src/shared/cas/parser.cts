/* SPDX-License-Identifier: GPL-3.0-or-later; Copyright (c) 2026 B5-Software */
'use strict';

import type {
  AddNode,
  AstNode,
  ExactNumNode,
  FloatNumNode,
  FnNode,
  MulNode,
  NumericNode,
  PowNode,
  RationalLike,
  RationalModule,
  SymNode,
  Token,
  VecNode,
} from './types.cjs';

const { Rational } = require('./rational.cjs') as RationalModule;

// Preprocess common LaTeX & Unicode math notation into clean CAS input.
function preprocessMathInput(raw: unknown): string {
  let s = String(raw || '').trim();
  if (!s) return '';
  // GeoGebra uses brackets for commands as well as braces for lists.
  const brackets: boolean[] = [];
  s = s
    .replace(/[\[\]{}]/g, (ch: string, i: number, rawStr: string) => {
      if (ch === '[' || ch === '{') {
        const call = ch === '[' && /[a-zA-Z_]\s*$/.test(rawStr.slice(0, i));
        brackets.push(call);
        return call ? '(' : '[';
      }
      return brackets.pop() ? ')' : ']';
    })
    .replace(
      /([⁰¹²³⁴⁵⁶⁷⁸⁹]+)/g,
      (_, digits: string) => '^' + [...digits].map((c) => '⁰¹²³⁴⁵⁶⁷⁸⁹'.indexOf(c)).join(''),
    )
    .replace(/°/g, '*(pi/180)')
    .replace(/ℯ/g, 'e')
    .replace(/\b([xyztuv]{2,3})\b/g, (m) => m.split('').join('*'))
    .replace(/\b([xyztuv])\s*\(/g, '$1*(')
    .replace(/\|([^|\n]+)\|/g, 'abs($1)')
    .replace(/\b(sin|cos|tan|ln|sqrt|abs)\s+([a-zA-Z0-9_.]+)/g, '$1($2)');
  // Normalize Unicode operators & constants
  s = s
    .replace(/[\u2212\u2013\u2014]/g, '-')
    .replace(/[×·⋅]/g, '*')
    .replace(/÷/g, '/')
    .replace(/≤/g, '<=')
    .replace(/≥/g, '>=')
    .replace(/≠/g, '!=')
    .replace(/π(?=[a-zA-Z_(])/g, 'pi*')
    .replace(/π/g, 'pi')
    .replace(/\b(sin|cos|tan|sec|cot|csc)\s*\^(\d+)\s*\(([^()]*)\)/g, '($1($3))^$2')
    .replace(/∞/g, 'inf')
    .replace(/√\s*\(/g, 'sqrt(')
    .replace(/√\s*([a-zA-Z0-9_]+)/g, 'sqrt($1)')
    .replace(/\\left|\\right/g, '')
    .replace(/\\cdot|\\times/g, '*')
    .replace(/\\div/g, '/')
    .replace(/\\pi\b/g, 'pi')
    .replace(/\\infty\b/g, 'inf')
    .replace(/\\le\b/g, '<=')
    .replace(/\\ge\b/g, '>=')
    .replace(
      /\\(sin|cos|tan|cot|sec|csc|arcsin|arccos|arctan|sinh|cosh|tanh|ln|log|exp|sqrt|abs|det|lim)\b/g,
      '$1',
    );

  // Expand simple \frac{a}{b} and \sqrt{a} iteratively (bounded)
  for (let pass = 0; pass < 8; pass++) {
    const next = s
      .replace(/\\frac\{([^{}]+)\}\{([^{}]+)\}/g, '(($1)/($2))')
      .replace(/\\sqrt\{([^{}]+)\}/g, 'sqrt($1)');
    if (next === s) break;
    s = next;
  }
  // Support d/dx(expr) shorthand -> diff(expr, x)
  s = s.replace(/\bd\/d([a-zA-Z_][a-zA-Z0-9_]*)\s*\(/g, 'diff_prefix_$1(');
  return s;
}

const KNOWN_FUNCS = new Set<string>([
  'sin',
  'cos',
  'tan',
  'cot',
  'sec',
  'csc',
  'asin',
  'acos',
  'atan',
  'arcsin',
  'arccos',
  'arctan',
  'sinh',
  'cosh',
  'tanh',
  'asinh',
  'acosh',
  'atanh',
  'exp',
  'ln',
  'log',
  'log10',
  'log2',
  'sqrt',
  'cbrt',
  'abs',
  'sign',
  'floor',
  'ceil',
  'round',
  'erf',
  'simplify',
  'expand',
  'factor',
  'together',
  'apart',
  'subs',
  'eval',
  'n',
  'float',
  'diff',
  'derive',
  'derivative',
  'integrate',
  'int',
  'nintegrate',
  'limit',
  'lim',
  'series',
  'taylor',
  'grad',
  'jacobian',
  'hessian',
  'sum',
  'prod',
  'dsolve',
  'odesolve',
  'solve',
  'nsolve',
  'roots',
  'solvesystem',
  'linsolve',
  'matrix',
  'det',
  'inv',
  'inverse',
  'rref',
  'rank',
  'transpose',
  'trace',
  'dot',
  'cross',
  'norm',
  'eigenvalues',
  'eigenvectors',
  'lu',
  'qr',
  'cholesky',
  'gcd',
  'lcm',
  'egcd',
  'isprime',
  'factorint',
  'phi',
  'eulerphi',
  'modpow',
  'modinv',
  'crt',
  'factorial',
  'binomial',
  'ncr',
  'npr',
  'fib',
  'fibonacci',
  'mean',
  'median',
  'var',
  'variance',
  'std',
  'cov',
  'corr',
  'linreg',
  'polyfit',
  'normalpdf',
  'normalcdf',
  'min',
  'max',
  're',
  'im',
  'conj',
  'arg',
  'polar',
]);

function tokenize(input: unknown): Token[] {
  const s = preprocessMathInput(input);
  const tokens: Token[] = [];
  let i = 0;
  while (i < s.length) {
    const ch = s[i];
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    // Numbers (integers, decimals, scientific notation)
    if (/\d/.test(ch) || (ch === '.' && /\d/.test(s[i + 1] || ''))) {
      let j = i;
      while (j < s.length && /\d/.test(s[j])) j++;
      if (s[j] === '.' && /\d/.test(s[j + 1] || '')) {
        j++;
        while (j < s.length && /\d/.test(s[j])) j++;
      }
      if ((s[j] === 'e' || s[j] === 'E') && /[+-]?\d/.test(s.slice(j + 1, j + 3))) {
        j++;
        if (s[j] === '+' || s[j] === '-') j++;
        while (j < s.length && /\d/.test(s[j])) j++;
      }
      tokens.push({ type: 'num', value: s.slice(i, j), pos: i });
      i = j;
      continue;
    }
    // Identifiers
    if (/[a-zA-Z_]/.test(ch)) {
      let j = i;
      while (j < s.length && /[a-zA-Z0-9_]/.test(s[j])) j++;
      tokens.push({ type: 'id', value: s.slice(i, j), pos: i });
      i = j;
      continue;
    }
    // Two-char operators
    const two = s.slice(i, i + 2);
    if ([':=', '<=', '>=', '!=', '**', '=='].includes(two)) {
      tokens.push({ type: 'op', value: two === '**' ? '^' : two === '==' ? '=' : two, pos: i });
      i += 2;
      continue;
    }
    if ('+-*/^=<>(),[]{}!;'.includes(ch)) {
      tokens.push({ type: 'op', value: ch, pos: i });
      i++;
      continue;
    }
    if (ch === "'") {
      let primes = 0;
      while (s[i] === "'") {
        primes++;
        i++;
      }
      tokens.push({ type: 'prime', value: primes, pos: i - primes });
      continue;
    }
    throw new Error(`Unexpected character '${ch}' at position ${i}`);
  }
  return insertImplicitMul(tokens);
}

function insertImplicitMul(raw: Token[]): Token[] {
  const out: Token[] = [];
  for (let i = 0; i < raw.length; i++) {
    const prev = out[out.length - 1];
    const cur = raw[i];
    if (prev && shouldInsertMul(prev, cur, raw[i + 1])) {
      out.push({ type: 'op', value: '*', pos: cur.pos, implicit: true });
    }
    out.push(cur);
  }
  return out;
}

function shouldInsertMul(prev: Token, cur: Token, _next?: Token): boolean {
  const prevCanEndTerm =
    prev.type === 'num' ||
    prev.type === 'id' ||
    prev.type === 'prime' ||
    (prev.type === 'op' && (prev.value === ')' || prev.value === ']' || prev.value === '!'));
  if (!prevCanEndTerm) return false;
  // Function call: id followed by '(' is NOT implicit multiplication if id is a function or unknown f(x)
  // Wait: in math, `(x+1)(x-1)` -> mul, `2(x+1)` -> mul, `2x` -> mul, `x sin(x)` -> mul, `pi x` -> mul,
  // `sin(x)` -> NOT mul, `f(x)` -> NOT mul (function call)!
  if (prev.type === 'id' && cur.type === 'op' && cur.value === '(') {
    return false;
  }
  // Indexed vector? Don't multiply `id` + `[` unless needed; in CAS `[...]` after num/)/id
  if (prev.type === 'id' && cur.type === 'op' && cur.value === '[') return false;
  if (cur.type === 'num' && prev.type === 'op' && prev.value === ')') return true;
  if (cur.type === 'id') return true;
  if (cur.type === 'op' && cur.value === '(') return true;
  return false;
}

function numNode(val: RationalLike | bigint | number): NumericNode {
  if (val instanceof Rational) return { type: 'num', value: val, exact: true };
  if (typeof val === 'bigint') return { type: 'num', value: new Rational(val, 1n), exact: true };
  if (typeof val === 'number') {
    if (!Number.isFinite(val)) return { type: 'sym', name: val > 0 ? 'inf' : '-inf' };
    if (Number.isInteger(val) && Number.isSafeInteger(val)) {
      return { type: 'num', value: new Rational(BigInt(val), 1n), exact: true };
    }
    return { type: 'num', value: val, exact: false };
  }
  throw new Error('Invalid number node');
}

function symNode(name: string): SymNode {
  return { type: 'sym', name };
}
function addNode(args: AstNode[]): AddNode {
  return { type: 'add', args };
}
function mulNode(args: AstNode[]): MulNode {
  return { type: 'mul', args };
}
function powNode(base: AstNode, exp: AstNode): PowNode {
  return { type: 'pow', base, exp };
}
function fnNode(name: string, args: AstNode[]): FnNode {
  return { type: 'fn', name, args };
}
function vecNode(items: AstNode[]): VecNode {
  return { type: 'vec', items };
}

function parse(input: unknown): AstNode {
  const tokens = tokenize(input);
  if (!tokens.length) throw new Error('Empty expression');
  let pos = 0;
  const peek = (off = 0): Token | undefined => tokens[pos + off];
  const consume = (): Token => tokens[pos++];
  const expect = (val: string): Token => {
    const t = consume();
    if (!t || t.value !== val) {
      throw new Error(`Expected '${val}'${t ? `, got '${t.value}'` : ' at end of input'}`);
    }
    return t;
  };
  const isOp = (value: string): boolean => {
    const t = peek();
    return t?.type === 'op' && t.value === value;
  };

  function parseStatement(): AstNode {
    const left = parseRelation();
    if (isOp(':=')) {
      consume();
      const right = parseRelation();
      return { type: 'assign', target: left, value: right };
    }
    return left;
  }

  function parseRelation(): AstNode {
    const left = parseAdd();
    const t = peek();
    if (t && t.type === 'op' && ['=', '<', '<=', '>', '>='].includes(t.value)) {
      consume();
      const right = parseAdd();
      if (t.value === '=') return { type: 'eq', left, right };
      return { type: 'ineq', op: t.value, left, right };
    }
    return left;
  }

  function parseAdd(): AstNode {
    const terms = [parseMul()];
    while (isOp('+') || isOp('-')) {
      const op = consume().value;
      const rhs = parseMul();
      terms.push(op === '+' ? rhs : mulNode([numNode(Rational.NEG_ONE), rhs]));
    }
    return terms.length === 1 ? terms[0] : addNode(terms);
  }

  function parseMul(): AstNode {
    const factors = [parseUnary()];
    while (isOp('*') || isOp('/')) {
      const op = consume().value;
      const rhs = parseUnary();
      factors.push(op === '*' ? rhs : powNode(rhs, numNode(Rational.NEG_ONE)));
    }
    return factors.length === 1 ? factors[0] : mulNode(factors);
  }

  function parseUnary(): AstNode {
    if (isOp('+')) {
      consume();
      return parseUnary();
    }
    if (isOp('-')) {
      consume();
      const operand = parseUnary();
      if (operand.type === 'num') {
        return operand.exact ? numNode(operand.value.neg()) : numNode(-operand.value);
      }
      return mulNode([numNode(Rational.NEG_ONE), operand]);
    }
    return parsePow();
  }

  function parsePow(): AstNode {
    let base = parsePostfix();
    if (isOp('^')) {
      consume();
      const exp = parseUnary(); // Right-associative: 2^3^2 = 2^(3^2), -x^2 = -(x^2)
      base = powNode(base, exp);
    }
    return base;
  }

  function parsePostfix(): AstNode {
    let node = parsePrimary();
    while (isOp('!')) {
      consume();
      node = fnNode('factorial', [node]);
    }
    return node;
  }

  function parsePrimary(): AstNode {
    const t = peek();
    if (!t) throw new Error('Unexpected end of expression');
    if (t.type === 'num') {
      consume();
      // Exact Rational for decimals and integers when reasonably sized
      const hasExp = /[eE]/.test(t.value);
      if (!hasExp || Math.abs(parseInt(t.value.split(/[eE]/)[1], 10)) <= 12) {
        return numNode(Rational.fromDecimalString(t.value));
      }
      return numNode(Number(t.value));
    }
    if (t.type === 'id') {
      consume();
      const name = t.value;
      // Handle d/dx(expr) sugar
      if (name.startsWith('diff_prefix_') && isOp('(')) {
        const v = name.slice('diff_prefix_'.length);
        consume();
        const inner = parseRelation();
        expect(')');
        return fnNode('diff', [inner, symNode(v)]);
      }
      // Handle f'(x) prime derivative sugar
      let primeOrder = 0;
      if (peek()?.type === 'prime') {
        primeOrder = consume().value as number;
      }
      if (isOp('(')) {
        consume();
        const args: AstNode[] = [];
        if (!isOp(')')) {
          args.push(parseStatement());
          while (isOp(',')) {
            consume();
            args.push(parseStatement());
          }
        }
        expect(')');
        const normName = normalizeFnName(name);
        if (primeOrder > 0) {
          const baseCall = fnNode(normName, args);
          const first = args[0];
          const v = first?.type === 'sym' ? first : symNode('x');
          return fnNode('diff', [baseCall, v, numNode(BigInt(primeOrder))]);
        }
        return fnNode(normName, args);
      }
      if (primeOrder > 0) {
        return fnNode('diff', [symNode(name), symNode('x'), numNode(BigInt(primeOrder))]);
      }
      return symNode(name);
    }
    if (t.type === 'op' && t.value === '(') {
      consume();
      const expr = parseStatement();
      expect(')');
      return expr;
    }
    if (t.type === 'op' && t.value === '[') {
      consume();
      const items: AstNode[] = [];
      if (!isOp(']')) {
        items.push(parseStatement());
        while (isOp(',')) {
          consume();
          items.push(parseStatement());
        }
      }
      expect(']');
      return vecNode(items);
    }
    throw new Error(`Unexpected token '${t.value}' at position ${t.pos}`);
  }

  const ast = parseStatement();
  if (pos < tokens.length) {
    throw new Error(
      `Unexpected trailing token '${tokens[pos].value}' at position ${tokens[pos].pos}`,
    );
  }
  return ast;
}

function normalizeFnName(name: string): string {
  const lower = name.toLowerCase();
  const aliases: Record<string, string> = {
    integral: 'integrate',
    product: 'prod',
    determinant: 'det',
    invert: 'inv',
    reducedrowechelonform: 'rref',
    numeric: 'n',
    substitute: 'subs',
    if: 'if',
    sgn: 'sign',
    ceiling: 'ceil',
    nroot: 'nroot',
    logarithm: 'log',
    mod: 'mod',
    atan2: 'atan2',
    binomialcoefficient: 'binomial',
    isprime: 'isprime',
    factorize: 'factor',
    standarddeviation: 'std',
  };
  if (Object.hasOwn(aliases, lower)) return aliases[lower];
  if (lower === 'arcsin') return 'asin';
  if (lower === 'arccos') return 'acos';
  if (lower === 'arctan') return 'atan';
  if (lower === 'derive' || lower === 'derivative') return 'diff';
  if (lower === 'int') return 'integrate';
  if (lower === 'lim') return 'limit';
  if (lower === 'taylor') return 'series';
  if (lower === 'inverse') return 'inv';
  if (lower === 'var') return 'variance';
  if (lower === 'fib') return 'fibonacci';
  if (lower === 'eulerphi') return 'phi';
  if (KNOWN_FUNCS.has(lower)) return lower;
  return name;
}

module.exports = {
  parse,
  tokenize,
  preprocessMathInput,
  KNOWN_FUNCS,
  numNode,
  symNode,
  addNode,
  mulNode,
  powNode,
  fnNode,
  vecNode,
};
