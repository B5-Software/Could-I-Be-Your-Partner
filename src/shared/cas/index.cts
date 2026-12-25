/* SPDX-License-Identifier: GPL-3.0-or-later; Copyright (c) 2026 B5-Software */
'use strict';

import type {
  AddObjectSpec,
  AlgebraModule,
  AssignNode,
  AstNode,
  CalculusModule,
  CasEvalResult,
  CasSceneObject,
  CasSlider,
  CasSnapshot,
  CasUserFunction,
  EvalNodeResult,
  EvaluateOptions,
  FormatModule,
  FnNode,
  ParserModule,
  RationalModule,
  SliderInput,
  SolverModule,
  SymNode,
  Viewport2d,
  Viewport3d,
} from './types.cjs';

const {
  Rational,
  Complex,
  bigGcd,
  bigLcm,
  egcd,
  modPow,
  modInv,
  isPrime,
  primeFactors,
  eulerPhi,
  factorial,
  binomial,
  fibonacci,
  crt,
} = require('./rational.cjs') as RationalModule;
const { parse, numNode, symNode, addNode, mulNode, vecNode } =
  require('./parser.cjs') as ParserModule;
const { isExactNum, freeVars, subs, simplify, expand, factor, together } =
  require('./algebra.cjs') as AlgebraModule;
const { toAscii, toLatex, evaluateReal, evaluateComplex, fmtFloat } =
  require('./format.cjs') as FormatModule;
const {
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
} = require('./calculus.cjs') as CalculusModule;
const {
  solve,
  nsolve,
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
} = require('./solver.cjs') as SolverModule;

const PALETTE = [
  '#e5488b',
  '#3b82f6',
  '#10b981',
  '#f59e0b',
  '#8b5cf6',
  '#06b6d4',
  '#ef4444',
  '#84cc16',
];

const CAS_AST_TYPES = new Set<string>([
  'num',
  'sym',
  'add',
  'mul',
  'pow',
  'fn',
  'eq',
  'ineq',
  'vec',
  'assign',
]);
const CAS_NUMERIC_CONSTANTS = new Set<string>(['pi', 'e', 'i', 'inf']);
const CAS_OPERATION_ALIASES: Record<string, string> = {
  evalf: 'n',
  numeric: 'n',
  float: 'n',
};
const CAS_SUPPORTED_OPERATIONS = new Set<string>([
  'simplify',
  'expand',
  'factor',
  'together',
  'subs',
  'n',
  'float',
  'eval',
  'diff',
  'grad',
  'jacobian',
  'hessian',
  'integrate',
  'nintegrate',
  'series',
  'limit',
  'odesolve',
  'solve',
  'roots',
  'nsolve',
  'solvesystem',
  'linsolve',
  'det',
  'trace',
  'rank',
  'rref',
  'inv',
  'transpose',
  'lu',
  'qr',
  'eigenvalues',
  'dot',
  'cross',
  'norm',
  'gcd',
  'lcm',
  'egcd',
  'isprime',
  'factorint',
  'phi',
  'modpow',
  'modinv',
  'crt',
  'factorial',
  'binomial',
  'ncr',
  'npr',
  'fibonacci',
  'mean',
  'median',
  'variance',
  'std',
  'linreg',
  'normalpdf',
  'normalcdf',
]);

const nodeName = (node: AstNode): string => (node as SymNode).name;

function toJsonSafeCasValue(value: unknown, depth = 0): unknown {
  if (depth > 20 || value === undefined || value === null) return value ?? null;
  if (typeof value === 'bigint') {
    const asNum = Number(value);
    return Number.isSafeInteger(asNum) && BigInt(asNum) === value ? asNum : value.toString();
  }
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === 'string' || typeof value === 'boolean') return value;
  if (value instanceof Rational) return value.toString();
  if (value instanceof Complex) {
    if (!Number.isFinite(value.re) || !Number.isFinite(value.im)) return null;
    return value.isReal() ? value.re : value.toString();
  }
  if (Array.isArray(value)) {
    return (value as unknown[]).map((item) => toJsonSafeCasValue(item, depth + 1));
  }
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>;
    if (typeof record.type === 'string' && CAS_AST_TYPES.has(record.type)) {
      return toAscii(value as AstNode);
    }
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(record)) {
      if (v === undefined || typeof v === 'function') continue;
      out[k] = toJsonSafeCasValue(v, depth + 1);
    }
    return out;
  }
  return String(value);
}

function hasUnboundFreeVars(ast: AstNode, scope: Record<string, unknown>): boolean {
  for (const name of freeVars(ast)) {
    if (!CAS_NUMERIC_CONSTANTS.has(name) && !Object.hasOwn(scope, name)) return true;
  }
  return false;
}

function buildOperationExpression(raw: string, options: EvaluateOptions = {}): string {
  const rawOp = typeof options.operation === 'string' ? options.operation.trim().toLowerCase() : '';
  if (!rawOp) return raw;
  const op = CAS_OPERATION_ALIASES[rawOp] || rawOp;
  if (!CAS_SUPPORTED_OPERATIONS.has(op)) return raw;
  // Avoid double-wrapping if expression already starts with op(...)
  if (new RegExp(`^${op}\\s*\\(`, 'i').test(raw)) return raw;
  const v =
    typeof options.variable === 'string' && options.variable.trim() ? options.variable.trim() : '';
  if (op === 'diff') {
    const parts = [raw];
    if (v) parts.push(v);
    if (options.order != null) {
      if (!v) parts.push('x');
      parts.push(String(options.order));
    }
    return `diff(${parts.join(', ')})`;
  }
  if (op === 'integrate' || op === 'nintegrate') {
    const parts = [raw, v || 'x'];
    if (options.lower != null && options.upper != null) {
      parts.push(String(options.lower), String(options.upper));
    }
    return `${op}(${parts.join(', ')})`;
  }
  if (op === 'limit') {
    return `limit(${raw}, ${v || 'x'}, ${options.lower ?? 0})`;
  }
  if (op === 'series') {
    return `series(${raw}, ${v || 'x'}, ${options.lower ?? 0}, ${options.order ?? 5})`;
  }
  if (
    (op === 'factor' || op === 'together' || op === 'solve' || op === 'roots' || op === 'nsolve') &&
    v
  ) {
    return `${op}(${raw}, ${v})`;
  }
  return `${op}(${raw})`;
}

class CasSession {
  vars: Map<string, AstNode>;
  funcs: Map<string, CasUserFunction>;
  history: CasEvalResult[];
  objects: CasSceneObject[];
  sliders: CasSlider[];
  viewport2d: Viewport2d;
  viewport3d: Viewport3d;
  _objSeq: number;

  constructor() {
    this.vars = new Map(); // name -> AST node
    this.funcs = new Map(); // name -> { params: string[], body: AST node }
    this.history = []; // Notebook entries
    this.objects = []; // 2D/3D plot & geometry objects
    this.sliders = []; // Parameter sliders { name, value, min, max, step }
    this.viewport2d = { xMin: -10, xMax: 10, yMin: -6.5, yMax: 6.5 };
    this.viewport3d = { xMin: -5, xMax: 5, yMin: -5, yMax: 5, yaw: 0.65, pitch: 0.55 };
    this._objSeq = 0;
  }

  getNumericScope(): Record<string, number> {
    const scope: Record<string, number> = {};
    for (const sl of this.sliders) scope[sl.name] = sl.value;
    for (const [k, node] of this.vars.entries()) {
      const v = evaluateReal(node, scope);
      if (Number.isFinite(v)) scope[k] = v;
    }
    return scope;
  }

  expandUserDefs(node: AstNode, depth = 0): AstNode {
    if (!node || depth > 12) return node;
    if (node.type === 'sym' && this.vars.has(node.name)) {
      return this.expandUserDefs(this.vars.get(node.name)!, depth + 1);
    }
    if (node.type === 'fn' && this.funcs.has(node.name)) {
      const fn = this.funcs.get(node.name)!;
      if (fn.params.length === node.args.length) {
        const map: Record<string, AstNode> = {};
        for (let i = 0; i < fn.params.length; i++) {
          map[fn.params[i]] = this.expandUserDefs(node.args[i], depth + 1);
        }
        return this.expandUserDefs(subs(fn.body, map), depth + 1);
      }
    }
    if (node.type === 'add')
      return addNode(node.args.map((a) => this.expandUserDefs(a, depth + 1)));
    if (node.type === 'mul')
      return mulNode(node.args.map((a) => this.expandUserDefs(a, depth + 1)));
    if (node.type === 'pow')
      return {
        type: 'pow',
        base: this.expandUserDefs(node.base, depth + 1),
        exp: this.expandUserDefs(node.exp, depth + 1),
      };
    if (node.type === 'fn') {
      // Do not substitute bound variable in diff/integrate/limit/solve/series
      const bindIdx = (
        { diff: 1, integrate: 1, limit: 1, series: 1, solve: 1, nsolve: 1 } as Record<
          string,
          number | undefined
        >
      )[node.name];
      return {
        type: 'fn',
        name: node.name,
        args: node.args.map((a, idx) => (idx === bindIdx ? a : this.expandUserDefs(a, depth + 1))),
      };
    }
    if (node.type === 'eq')
      return {
        type: 'eq',
        left: this.expandUserDefs(node.left, depth + 1),
        right: this.expandUserDefs(node.right, depth + 1),
      };
    if (node.type === 'vec')
      return vecNode(node.items.map((a) => this.expandUserDefs(a, depth + 1)));
    return node;
  }

  evaluate(input: unknown, options: EvaluateOptions = {}): CasEvalResult {
    const rawInput = String(input || '').trim();
    if (!rawInput) return { ok: false, error: 'Empty expression' };
    const raw = buildOperationExpression(rawInput, options);
    const steps: string[] = [];
    try {
      const ast = parse(raw);
      let result: EvalNodeResult;
      if (ast.type === 'assign') {
        result = this._handleAssign(ast, steps);
      } else {
        const expanded = this.expandUserDefs(ast);
        result = this._evalNode(expanded, steps);
      }
      const entry: CasEvalResult = {
        id: 'cas_' + Date.now().toString(36) + '_' + (this.history.length + 1),
        input: raw,
        ok: true,
        exact: result.exact,
        latex: result.latex,
        numeric: result.numeric === undefined ? null : toJsonSafeCasValue(result.numeric),
        steps,
        kind: result.kind || 'expr',
        data: result.data ? toJsonSafeCasValue(result.data) : null,
        ts: Date.now(),
      };
      if (options.record !== false) {
        this.history.push(entry);
        if (this.history.length > 200) this.history.shift();
      }
      return entry;
    } catch (error) {
      const err = error as { message?: string };
      return {
        ok: false,
        input: raw,
        error: err.message || String(error),
        steps,
      };
    }
  }

  _handleAssign(ast: AssignNode, steps: string[]): EvalNodeResult {
    if (ast.target.type === 'sym') {
      const name = ast.target.name;
      const val = this._evalNode(this.expandUserDefs(ast.value), steps);
      const valAst = val.ast || parse(val.exact);
      this.vars.set(name, valAst);
      steps.push(`Defined variable ${name} := ${toAscii(valAst)}`);
      return {
        ast: valAst,
        exact: `${name} := ${toAscii(valAst)}`,
        latex: `${name} := ${toLatex(valAst)}`,
        numeric: val.numeric,
        kind: 'assign',
      };
    }
    if (ast.target.type === 'fn') {
      const fnTarget = ast.target;
      if (fnTarget.args.every((a): a is SymNode => a.type === 'sym')) {
        const name = fnTarget.name;
        const params = (fnTarget.args as SymNode[]).map((a) => a.name);
        const body = simplify(ast.value);
        this.funcs.set(name, { params, body });
        steps.push(`Defined function ${name}(${params.join(', ')}) := ${toAscii(body)}`);
        return {
          ast: body,
          exact: `${name}(${params.join(', ')}) := ${toAscii(body)}`,
          latex: `${name}(${params.join(', ')}) := ${toLatex(body)}`,
          kind: 'function-def',
        };
      }
    }
    throw new Error('Invalid assignment target');
  }

  _evalNode(node: AstNode, steps: string[]): EvalNodeResult {
    if (node.type === 'fn') {
      const cmd = this._evalCommand(node, steps);
      if (cmd) return cmd;
    }
    // Matrix multiplication if multiplying two matrices
    if (node.type === 'mul' && node.args.length === 2) {
      const mA = extractMatrixRational(node.args[0]);
      const mB = extractMatrixRational(node.args[1]);
      if (mA && mB) {
        const prod = matrixToNode(matMul(mA, mB));
        steps.push('Matrix multiplication');
        return { ast: prod, exact: toAscii(prod), latex: toLatex(prod), kind: 'matrix' };
      }
    }
    const simp = simplify(node);
    const scope = this.getNumericScope();
    let numeric: number | string | null = null;
    if (
      simp.type !== 'vec' &&
      simp.type !== 'eq' &&
      simp.type !== 'ineq' &&
      !hasUnboundFreeVars(simp, scope)
    ) {
      const rv = evaluateReal(simp, scope);
      if (Number.isFinite(rv)) {
        numeric = rv;
      } else {
        const cv = evaluateComplex(simp, scope);
        if (Number.isFinite(cv.re) && Number.isFinite(cv.im)) {
          numeric = cv.isReal() ? cv.re : cv.toString();
        }
      }
    }
    return {
      ast: simp,
      exact: toAscii(simp),
      latex: toLatex(simp),
      numeric,
      kind: simp.type === 'eq' ? 'equation' : simp.type === 'vec' ? 'vector' : 'expr',
    };
  }

  _evalCommand(node: FnNode, steps: string[]): EvalNodeResult | null {
    const name = node.name;
    const args = node.args;
    const scope = this.getNumericScope();
    const wrapAst = (
      ast: AstNode,
      kind = 'expr',
      extra: Record<string, unknown> = {},
    ): EvalNodeResult => {
      const rv =
        ast.type === 'vec' ||
        ast.type === 'eq' ||
        ast.type === 'ineq' ||
        hasUnboundFreeVars(ast, scope)
          ? null
          : evaluateReal(ast, scope);
      return {
        ast,
        exact: toAscii(ast),
        latex: toLatex(ast),
        numeric: typeof rv === 'number' && Number.isFinite(rv) ? rv : null,
        kind,
        ...extra,
      };
    };
    const asNumList = (arg: AstNode): number[] => {
      const s = simplify(arg);
      if (s.type !== 'vec') throw new Error(`${name} expects a list [...]`);
      return s.items.map((x) => {
        const v = evaluateReal(x, scope);
        if (!Number.isFinite(v)) throw new Error(`${name} requires numeric list entries`);
        return v;
      });
    };
    const asBigInt = (arg: AstNode): bigint => {
      const s = simplify(arg);
      if (isExactNum(s) && s.value.isInt()) return s.value.n;
      const v = evaluateReal(s, scope);
      if (Number.isInteger(v)) return BigInt(v);
      throw new Error(`${name} requires an integer argument`);
    };

    switch (name) {
      case 'simplify': {
        const out = simplify(args[0]);
        steps.push(`simplify(${toAscii(args[0])}) = ${toAscii(out)}`);
        return wrapAst(out);
      }
      case 'expand': {
        const out = expand(args[0]);
        steps.push(`expand(${toAscii(args[0])}) = ${toAscii(out)}`);
        return wrapAst(out);
      }
      case 'factor': {
        const arg1 = args[1];
        const v = arg1?.type === 'sym' ? arg1.name : undefined;
        const out = factor(args[0], v);
        steps.push(`factor(${toAscii(args[0])}) = ${toAscii(out)}`);
        return wrapAst(out);
      }
      case 'together': {
        const arg1 = args[1];
        const v = arg1?.type === 'sym' ? arg1.name : undefined;
        const out = together(args[0], v);
        steps.push(`together(${toAscii(args[0])}) = ${toAscii(out)}`);
        return wrapAst(out);
      }
      case 'subs': {
        // subs(expr, x = val) or subs(expr, x, val)
        let target = args[0];
        const arg1 = args[1];
        if (args.length === 2 && arg1.type === 'eq' && arg1.left.type === 'sym') {
          target = subs(target, { [arg1.left.name]: arg1.right });
        } else if (args.length >= 3 && arg1.type === 'sym') {
          target = subs(target, { [arg1.name]: args[2] });
        } else {
          throw new Error('subs expects subs(expr, x = val) or subs(expr, x, val)');
        }
        return wrapAst(simplify(target));
      }
      case 'n':
      case 'float':
      case 'eval': {
        const c = evaluateComplex(args[0], scope);
        if (!Number.isFinite(c.re) || !Number.isFinite(c.im)) {
          throw new Error('Expression contains unbound variables for numeric evaluation');
        }
        if (c.isReal()) {
          return {
            ast: numNode(c.re),
            exact: fmtFloat(c.re),
            latex: fmtFloat(c.re),
            numeric: c.re,
            kind: 'numeric',
          };
        }
        const s = c.toString();
        return { ast: simplify(args[0]), exact: s, latex: s, numeric: s, kind: 'complex' };
      }
      case 'diff': {
        if (args.length === 2 && args[1].type === 'num') args.splice(1, 0, symNode('x'));
        const arg1 = args[1];
        const v = arg1?.type === 'sym' ? arg1.name : [...freeVars(args[0])][0] || 'x';
        const order = args[2] ? Number(asBigInt(args[2])) : 1;
        const out = diff(args[0], v, order);
        steps.push(
          `d${order > 1 ? '^' + order : ''}/d${v}${order > 1 ? '^' + order : ''}(${toAscii(args[0])}) = ${toAscii(out)}`,
        );
        return wrapAst(out, 'calculus');
      }
      case 'grad': {
        const arg1 = args[1];
        const vars = arg1?.type === 'vec' ? arg1.items.map(nodeName) : [...freeVars(args[0])];
        const out = grad(args[0], vars);
        steps.push(`grad(${toAscii(args[0])}, [${vars.join(', ')}])`);
        return wrapAst(out, 'vector');
      }
      case 'jacobian': {
        const arg0 = args[0];
        const arg1 = args[1];
        if (arg0?.type !== 'vec' || arg1?.type !== 'vec')
          throw new Error('jacobian([f1, f2], [x, y])');
        const out = jacobian(arg0.items, arg1.items.map(nodeName));
        return wrapAst(out, 'matrix');
      }
      case 'hessian': {
        const arg1 = args[1];
        const vars = arg1?.type === 'vec' ? arg1.items.map(nodeName) : [...freeVars(args[0])];
        const out = hessian(args[0], vars);
        return wrapAst(out, 'matrix');
      }
      case 'integrate': {
        if (args.length === 3) args.splice(1, 0, symNode('x'));
        const arg1 = args[1];
        const v = arg1?.type === 'sym' ? arg1.name : [...freeVars(args[0])][0] || 'x';
        if (args.length >= 4) {
          const def = definiteIntegrate(args[0], v, args[2], args[3], scope);
          if (!def) throw new Error('Unable to evaluate definite integral');
          steps.push(`Definite integral via ${def.method}`);
          if (def.antiderivative) steps.push(`Antiderivative: ${toAscii(def.antiderivative)}`);
          return {
            ast: def.exact,
            exact: toAscii(def.exact),
            latex: toLatex(def.exact),
            numeric: def.numeric,
            kind: 'calculus',
            data: { method: def.method },
          };
        }
        const anti = integrate(args[0], v);
        if (!anti)
          throw new Error(
            'No closed-form elementary antiderivative found (use definite bounds for numerical quadrature)',
          );
        steps.push(`∫ (${toAscii(args[0])}) d${v} = ${toAscii(anti)} + C`);
        return {
          ast: anti,
          exact: `${toAscii(anti)} + C`,
          latex: `${toLatex(anti)} + C`,
          numeric: null,
          kind: 'calculus',
        };
      }
      case 'nintegrate': {
        if (args.length < 4) throw new Error('nintegrate(expr, x, a, b)');
        const v = nodeName(args[1]);
        const a = evaluateReal(args[2], scope);
        const b = evaluateReal(args[3], scope);
        const val = nintegrate((x) => evaluateReal(args[0], { ...scope, [v]: x }), a, b);
        steps.push(`Gauss-Kronrod 15-point adaptive quadrature on [${a}, ${b}]`);
        return {
          ast: numNode(val),
          exact: fmtFloat(val),
          latex: fmtFloat(val),
          numeric: val,
          kind: 'numeric',
        };
      }
      case 'series': {
        const arg1 = args[1];
        const v = arg1?.type === 'sym' ? arg1.name : [...freeVars(args[0])][0] || 'x';
        const center = args[2] || numNode(0n);
        const order = args[3] ? Number(asBigInt(args[3])) : 5;
        const out = taylorSeries(args[0], v, center, order);
        steps.push(`Taylor series around ${v} = ${toAscii(center)} up to order ${order}`);
        return wrapAst(out, 'calculus');
      }
      case 'limit': {
        const arg1 = args[1];
        const v = arg1?.type === 'sym' ? arg1.name : [...freeVars(args[0])][0] || 'x';
        const target = args[2] || numNode(0n);
        const arg3 = args[3];
        const dir =
          arg3?.type === 'sym'
            ? arg3.name === 'plus'
              ? '+'
              : arg3.name === 'minus'
                ? '-'
                : 'both'
            : 'both';
        const res = limit(args[0], v, target, dir, scope);
        steps.push(`limit(${toAscii(args[0])}, ${v} -> ${toAscii(target)}) via ${res.method}`);
        return {
          ast: res.exact,
          exact: toAscii(res.exact),
          latex: toLatex(res.exact),
          numeric: Number.isFinite(res.numeric) ? res.numeric : null,
          kind: 'calculus',
          data: { method: res.method },
        };
      }
      case 'sum':
      case 'prod': {
        const arg1 = args[1];
        if (args.length < 4 || arg1.type !== 'sym') throw new Error(`${name}(expr, k, start, end)`);
        const kVar = nodeName(arg1);
        const lo = Number(asBigInt(args[2]));
        const hi = Number(asBigInt(args[3]));
        if (hi - lo > 50000) throw new Error(`${name} range too large (max 50000)`);
        let acc: AstNode = name === 'sum' ? numNode(0n) : numNode(1n);
        if (hi - lo <= 100) {
          const items: AstNode[] = [];
          for (let k = lo; k <= hi; k++)
            items.push(simplify(subs(args[0], { [kVar]: numNode(BigInt(k)) })));
          acc = simplify(name === 'sum' ? addNode(items) : mulNode(items));
          return wrapAst(acc);
        }
        let numAcc = name === 'sum' ? 0 : 1;
        for (let k = lo; k <= hi; k++) {
          const v = evaluateReal(args[0], { ...scope, [kVar]: k });
          if (name === 'sum') numAcc += v;
          else numAcc *= v;
        }
        return {
          ast: numNode(numAcc),
          exact: fmtFloat(numAcc),
          latex: fmtFloat(numAcc),
          numeric: numAcc,
          kind: 'numeric',
        };
      }
      case 'odesolve': {
        // odesolve(rhs, x, y, x0, y0, xEnd, steps?)
        if (args.length < 6) throw new Error('odesolve(rhs, x, y, x0, y0, xEnd, steps?)');
        const yVar = nodeName(args[2]);
        const res = odeSolveRK4(
          args[0],
          nodeName(args[1]),
          yVar,
          evaluateReal(args[3], scope),
          evaluateReal(args[4], scope),
          evaluateReal(args[5], scope),
          args[6] ? evaluateReal(args[6], scope) : 200,
          scope,
        );
        steps.push(`RK4 numerical ODE integration (${res.points.length} points)`);
        return {
          ast: numNode(res.finalY),
          exact: `${yVar}(${fmtFloat(res.finalX)}) ≈ ${fmtFloat(res.finalY)}`,
          latex: `${yVar}(${fmtFloat(res.finalX)}) \\approx ${fmtFloat(res.finalY)}`,
          numeric: res.finalY,
          kind: 'ode',
          data: res,
        };
      }
      case 'solve':
      case 'roots': {
        const arg0 = args[0];
        if (arg0?.type === 'vec') {
          const arg1 = args[1];
          const vars = arg1?.type === 'vec' ? arg1.items.map(nodeName) : null;
          const sys = solveLinearSystem(arg0.items, vars);
          const cleanSys = {
            status: sys.status,
            variables: sys.variables || vars || [],
            solution: sys.solution
              ? Object.fromEntries(
                  Object.entries(sys.solution).map(([k, val]): [string, string] => [
                    k,
                    toAscii(val),
                  ]),
                )
              : null,
            solutionLatex: sys.solution
              ? Object.fromEntries(
                  Object.entries(sys.solution).map(([k, val]): [string, string] => [
                    k,
                    toLatex(val),
                  ]),
                )
              : null,
          };
          if (sys.status === 'inconsistent') {
            return {
              ast: vecNode([]),
              exact: 'No solution',
              latex: '\\varnothing',
              numeric: null,
              kind: 'solution',
              data: cleanSys,
            };
          }
          const pairs = Object.entries(sys.solution).map(([k, val]) => `${k} = ${toAscii(val)}`);
          const latexPairs = Object.entries(sys.solution).map(
            ([k, val]) => `${k} = ${toLatex(val)}`,
          );
          steps.push(`Gauss-Jordan RREF (${sys.status})`);
          return {
            ast: vecNode(Object.values(sys.solution)),
            exact: `{ ${pairs.join(', ')} }`,
            latex: `\\left\\{ ${latexPairs.join(',\\; ')} \\right\\}`,
            numeric: Object.fromEntries(
              Object.entries(sys.solution).map(([k, val]): [string, number] => [
                k,
                evaluateReal(val, scope),
              ]),
            ),
            kind: 'solution',
            data: cleanSys,
          };
        }
        const arg1 = args[1];
        const v = arg1?.type === 'sym' ? arg1.name : undefined;
        const res = solve(args[0], v, scope);
        const numericRoots =
          res.numeric?.map((c) =>
            typeof c === 'number'
              ? c
              : c && typeof c.isReal === 'function'
                ? c.isReal()
                  ? c.re
                  : c.toString()
                : c,
          ) || null;
        const cleanSolveData = {
          variable: res.variable,
          method: res.method,
          infinite: !!res.infinite,
          solutions: (res.solutions || []).map((s) => toAscii(s)),
          solutionsLatex: (res.solutions || []).map((s) => toLatex(s)),
          numeric: numericRoots,
        };
        steps.push(`solve for ${res.variable} via ${res.method}`);
        if (res.infinite) {
          return {
            ast: symNode(res.variable),
            exact: `All ${res.variable} (identity)`,
            latex: `\\forall ${res.variable} \\in \\mathbb{R}`,
            kind: 'solution',
            data: cleanSolveData,
          };
        }
        if (!res.solutions.length) {
          return {
            ast: vecNode([]),
            exact: 'No solution',
            latex: '\\varnothing',
            kind: 'solution',
            data: cleanSolveData,
          };
        }
        const vec = vecNode(res.solutions);
        return {
          ast: vec,
          exact: `${res.variable} = ${toAscii(vec)}`,
          latex: `${res.variable} \\in \\left\\{ ${res.solutions.map((s) => toLatex(s)).join(',\\; ')} \\right\\}`,
          numeric: numericRoots,
          kind: 'solution',
          data: cleanSolveData,
        };
      }
      case 'solvesystem':
      case 'linsolve': {
        const arg0 = args[0];
        if (arg0?.type !== 'vec') throw new Error('solveSystem([eq1, eq2, ...], [x, y, ...])');
        const arg1 = args[1];
        const vars = arg1?.type === 'vec' ? arg1.items.map(nodeName) : null;
        const sys = solveLinearSystem(arg0.items, vars);
        const cleanSys = {
          status: sys.status,
          variables: sys.variables || vars || [],
          solution: sys.solution
            ? Object.fromEntries(
                Object.entries(sys.solution).map(([k, val]): [string, string] => [k, toAscii(val)]),
              )
            : null,
          solutionLatex: sys.solution
            ? Object.fromEntries(
                Object.entries(sys.solution).map(([k, val]): [string, string] => [k, toLatex(val)]),
              )
            : null,
        };
        if (sys.status === 'inconsistent') {
          return {
            ast: vecNode([]),
            exact: 'No solution',
            latex: '\\varnothing',
            kind: 'solution',
            data: cleanSys,
          };
        }
        const pairs = Object.entries(sys.solution).map(([k, val]) => `${k} = ${toAscii(val)}`);
        const latexPairs = Object.entries(sys.solution).map(([k, val]) => `${k} = ${toLatex(val)}`);
        return {
          ast: vecNode(Object.values(sys.solution)),
          exact: `{ ${pairs.join(', ')} }`,
          latex: `\\left\\{ ${latexPairs.join(',\\; ')} \\right\\}`,
          numeric: Object.fromEntries(
            Object.entries(sys.solution).map(([k, val]): [string, number] => [
              k,
              evaluateReal(val, scope),
            ]),
          ),
          kind: 'solution',
          data: cleanSys,
        };
      }
      case 'nsolve': {
        const arg0 = args[0];
        const arg1 = args[1];
        const v = arg1?.type === 'sym' ? arg1.name : [...freeVars(arg0)][0] || 'x';
        const lo = args[2] ? evaluateReal(args[2], scope) : -50;
        const hi = args[3] ? evaluateReal(args[3], scope) : 50;
        const eq =
          arg0.type === 'eq' ? addNode([arg0.left, mulNode([numNode(-1n), arg0.right])]) : arg0;
        const roots = nsolve(eq, v, [lo, hi], scope);
        const vec = vecNode(roots.map((r) => numNode(r)));
        return {
          ast: vec,
          exact: toAscii(vec),
          latex: toLatex(vec),
          numeric: roots,
          kind: 'solution',
        };
      }
      // ---- Matrix & Linear Algebra ----
      case 'matrix':
        return wrapAst(args[0], 'matrix');
      case 'det': {
        const M = extractMatrixRational(args[0]);
        if (!M) throw new Error('det expects a numeric matrix [[...],[...]]');
        return wrapAst(numNode(matDet(M)));
      }
      case 'trace': {
        const M = extractMatrixRational(args[0]);
        if (!M) throw new Error('trace expects a square matrix');
        return wrapAst(numNode(matTrace(M)));
      }
      case 'rank': {
        const M = extractMatrixRational(args[0]);
        if (!M) throw new Error('rank expects a matrix');
        return wrapAst(numNode(BigInt(matRref(M).rank)));
      }
      case 'rref': {
        const M = extractMatrixRational(args[0]);
        if (!M) throw new Error('rref expects a matrix');
        return wrapAst(matrixToNode(matRref(M).rref), 'matrix');
      }
      case 'inv': {
        const M = extractMatrixRational(args[0]);
        if (!M) throw new Error('inv expects a square matrix');
        return wrapAst(matrixToNode(matInv(M)), 'matrix');
      }
      case 'transpose': {
        const M = extractMatrixRational(args[0]);
        if (!M) throw new Error('transpose expects a matrix');
        return wrapAst(matrixToNode(matTranspose(M)), 'matrix');
      }
      case 'lu': {
        const M = extractMatrixRational(args[0]);
        if (!M) throw new Error('lu expects a square matrix');
        const { L, U } = matLU(M);
        const Lnode = matrixToNode(L);
        const Unode = matrixToNode(U);
        return {
          ast: vecNode([Lnode, Unode]),
          exact: `L = ${toAscii(Lnode)}, U = ${toAscii(Unode)}`,
          latex: `L = ${toLatex(Lnode)},\\quad U = ${toLatex(Unode)}`,
          kind: 'matrix',
        };
      }
      case 'qr': {
        const M = extractMatrixRational(args[0]);
        if (!M) throw new Error('qr expects a matrix');
        const { Q, R } = matQRFloat(M);
        const Qnode = matrixToNode(Q);
        const Rnode = matrixToNode(R);
        return {
          ast: vecNode([Qnode, Rnode]),
          exact: `Q = ${toAscii(Qnode)}, R = ${toAscii(Rnode)}`,
          latex: `Q = ${toLatex(Qnode)},\\quad R = ${toLatex(Rnode)}`,
          kind: 'matrix',
        };
      }
      case 'eigenvalues': {
        const M = extractMatrixRational(args[0]);
        if (!M) throw new Error('eigenvalues expects a square matrix');
        const eigs = vecNode(matEigenvalues(M));
        return wrapAst(eigs, 'vector');
      }
      case 'dot': {
        const a = asNumList(args[0]);
        const b = asNumList(args[1]);
        if (a.length !== b.length) throw new Error('dot requires equal-length vectors');
        const v = a.reduce((s, x, i) => s + x * b[i], 0);
        return wrapAst(numNode(v));
      }
      case 'cross': {
        const a = asNumList(args[0]);
        const b = asNumList(args[1]);
        if (a.length !== 3 || b.length !== 3) throw new Error('cross requires 3D vectors');
        const res = vecNode([
          numNode(a[1] * b[2] - a[2] * b[1]),
          numNode(a[2] * b[0] - a[0] * b[2]),
          numNode(a[0] * b[1] - a[1] * b[0]),
        ]);
        return wrapAst(res, 'vector');
      }
      case 'norm': {
        const a = asNumList(args[0]);
        const p = args[1] ? evaluateReal(args[1], scope) : 2;
        const val = Math.pow(
          a.reduce((s, x) => s + Math.pow(Math.abs(x), p), 0),
          1 / p,
        );
        return wrapAst(numNode(val));
      }
      // ---- Number Theory & Combinatorics ----
      case 'gcd':
        return wrapAst(numNode(args.map(asBigInt).reduce(bigGcd)));
      case 'lcm':
        return wrapAst(numNode(args.map(asBigInt).reduce(bigLcm)));
      case 'egcd': {
        const r = egcd(asBigInt(args[0]), asBigInt(args[1]));
        const vec = vecNode([numNode(r.gcd), numNode(r.x), numNode(r.y)]);
        return wrapAst(vec, 'vector');
      }
      case 'isprime': {
        const ok = isPrime(asBigInt(args[0]));
        return {
          ast: symNode(ok ? 'true' : 'false'),
          exact: String(ok),
          latex: ok ? '\\text{true}' : '\\text{false}',
          numeric: ok ? 1 : 0,
          kind: 'bool',
        };
      }
      case 'factorint': {
        const pf = primeFactors(asBigInt(args[0]));
        if (!pf.length) return wrapAst(numNode(asBigInt(args[0])));
        const str = pf.map(([p, e]) => (e === 1 ? p.toString() : `${p}^${e}`)).join(' * ');
        const lat = pf.map(([p, e]) => (e === 1 ? p.toString() : `${p}^{${e}}`)).join(' \\cdot ');
        return {
          ast: parse(str),
          exact: str,
          latex: lat,
          numeric: Number(asBigInt(args[0])),
          kind: 'factorint',
        };
      }
      case 'phi':
        return wrapAst(numNode(eulerPhi(asBigInt(args[0]))));
      case 'modpow':
        return wrapAst(numNode(modPow(asBigInt(args[0]), asBigInt(args[1]), asBigInt(args[2]))));
      case 'modinv':
        return wrapAst(numNode(modInv(asBigInt(args[0]), asBigInt(args[1]))));
      case 'crt': {
        const r = crt(asNumList(args[0]).map(BigInt), asNumList(args[1]).map(BigInt));
        return {
          ast: numNode(r.remainder),
          exact: `${r.remainder} (mod ${r.modulus})`,
          latex: `${r.remainder} \\pmod{${r.modulus}}`,
          numeric: Number(r.remainder),
          kind: 'number-theory',
        };
      }
      case 'factorial':
        return wrapAst(numNode(factorial(Number(asBigInt(args[0])))));
      case 'binomial':
      case 'ncr':
        return wrapAst(numNode(binomial(Number(asBigInt(args[0])), Number(asBigInt(args[1])))));
      case 'npr': {
        const n = Number(asBigInt(args[0]));
        const k = Number(asBigInt(args[1]));
        return wrapAst(numNode(binomial(n, k) * factorial(k)));
      }
      case 'fibonacci':
        return wrapAst(numNode(fibonacci(Number(asBigInt(args[0])))));
      // ---- Statistics ----
      case 'mean':
        return wrapAst(numNode(statsSummary(asNumList(args[0])).mean));
      case 'median':
        return wrapAst(numNode(statsSummary(asNumList(args[0])).median));
      case 'variance':
        return wrapAst(numNode(statsSummary(asNumList(args[0])).variance));
      case 'std':
        return wrapAst(numNode(statsSummary(asNumList(args[0])).std));
      case 'linreg': {
        const reg = linearRegression(asNumList(args[0]), asNumList(args[1]));
        const line = simplify(
          addNode([mulNode([numNode(reg.slope), symNode('x')]), numNode(reg.intercept)]),
        );
        return {
          ast: line,
          exact: `y = ${toAscii(line)} (R² = ${reg.r2.toFixed(6)})`,
          latex: `y = ${toLatex(line)}\\quad (R^2 = ${reg.r2.toFixed(6)})`,
          numeric: reg.r2,
          kind: 'stats',
          data: reg,
        };
      }
      case 'normalpdf': {
        const v = normalPdf(
          evaluateReal(args[0], scope),
          args[1] ? evaluateReal(args[1], scope) : 0,
          args[2] ? evaluateReal(args[2], scope) : 1,
        );
        return wrapAst(numNode(v));
      }
      case 'normalcdf': {
        const v = normalCdf(
          evaluateReal(args[0], scope),
          args[1] ? evaluateReal(args[1], scope) : 0,
          args[2] ? evaluateReal(args[2], scope) : 1,
        );
        return wrapAst(numNode(v));
      }
      default:
        return null;
    }
  }

  // ---- Interactive 2D/3D Plotting & Euclidean Geometry Scene Store ----
  addObject(spec: AddObjectSpec): CasSceneObject {
    let id = spec.id;
    if (!id) {
      do {
        id = `obj_${++this._objSeq}`;
      } while (this.objects.some((o) => o.id === id));
    }
    const existingIdx = this.objects.findIndex((o) => o.id === id);
    const color =
      spec.color ||
      PALETTE[(existingIdx >= 0 ? existingIdx : this.objects.length) % PALETTE.length];
    const KIND_ALIASES: Record<string, string> = {
      explicit: 'function2d',
      function: 'function2d',
      curve: 'function2d',
      implicit: 'implicit2d',
      parametric: 'parametric2d',
      polar2d: 'polar',
      surface: 'surface3d',
    };
    const rawKind = String(spec.kind || 'function2d').trim();
    const objId: string = id!;
    const obj: CasSceneObject = {
      id: objId,
      kind: KIND_ALIASES[rawKind] || rawKind, // function2d | parametric2d | polar | implicit2d | surface3d | curve3d | point | segment | line | circle | polygon | vector | integral | tangent
      label: spec.label || spec.expr || objId,
      expr: spec.expr || '',
      exprX: spec.exprX || '',
      exprY: spec.exprY || '',
      exprZ: spec.exprZ || '',
      varName: spec.varName || (['parametric2d', 'curve3d'].includes(rawKind) ? 't' : 'x'),
      ...(spec.exprZ && ['surface', 'surface3d'].includes(rawKind)
        ? {
            uName: spec.uName || 'u',
            vName: spec.vName || 'v',
            uMin: spec.uMin ?? 0,
            uMax: spec.uMax ?? 2 * Math.PI,
            vMin: spec.vMin ?? 0,
            vMax: spec.vMax ?? 2 * Math.PI,
          }
        : {}),
      tMin: spec.tMin ?? 0,
      tMax: spec.tMax ?? Math.PI * 2,
      a: spec.a ?? null,
      b: spec.b ?? null,
      x0: spec.x0 ?? null,
      points: spec.points || null,
      center: spec.center || null,
      radius: spec.radius ?? null,
      color,
      visible: spec.visible !== false,
      dashed: spec.dashed === true,
      lineWidth: Number(spec.lineWidth) || 2.2,
      fillAlpha: spec.fillAlpha ?? 0.18,
    };
    // Validate expressions parse cleanly up front
    for (const field of ['expr', 'exprX', 'exprY', 'exprZ'] as const) {
      if (obj[field]) parse(obj[field]);
    }
    if (existingIdx >= 0) this.objects[existingIdx] = obj;
    else this.objects.push(obj);
    return obj;
  }

  setSlider({ name, value = 1, min = -10, max = 10, step = 0.1 }: SliderInput): CasSlider {
    const key = String(name || '').trim();
    if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(key)) throw new Error('Invalid slider variable name');
    const idx = this.sliders.findIndex((s) => s.name === key);
    const entry: CasSlider = {
      name: key,
      value: Number(value),
      min: Number(min),
      max: Number(max),
      step: Math.max(1e-6, Number(step) || 0.1),
    };
    if (
      ![entry.min, entry.max, entry.value, entry.step].every(Number.isFinite) ||
      !(entry.max > entry.min)
    )
      throw Error('Invalid slider bounds');
    entry.value = Math.min(entry.max, Math.max(entry.min, entry.value));
    if (idx >= 0) this.sliders[idx] = entry;
    else this.sliders.push(entry);
    return entry;
  }

  deleteObject(id: string): boolean {
    const before = this.objects.length;
    this.objects = this.objects.filter((o) => o.id !== id && o.label !== id);
    return this.objects.length < before;
  }

  clearScene(): void {
    this.objects = [];
    this.sliders = [];
  }

  snapshot(): CasSnapshot {
    return {
      vars: Object.fromEntries(
        [...this.vars.entries()].map(([k, v]): [string, string] => [k, toAscii(v)]),
      ),
      funcs: Object.fromEntries(
        [...this.funcs.entries()].map(([k, v]): [string, { params: string[]; body: string }] => [
          k,
          { params: v.params, body: toAscii(v.body) },
        ]),
      ),
      history: this.history.slice(-80),
      objects: this.objects,
      sliders: this.sliders,
      viewport2d: this.viewport2d,
      viewport3d: this.viewport3d,
    };
  }

  loadSnapshot(data: unknown): CasSnapshot {
    if (!data || typeof data !== 'object') throw new Error('Invalid CIBYP-CAS document');
    const doc = data as Record<string, unknown>;
    const rawObjects = doc.objects;
    const rawSliders = doc.sliders;
    const rawHistory = doc.history;
    const rawVars = doc.vars;
    const rawFuncs = doc.funcs;
    if (
      !['history', 'objects', 'sliders', 'vars', 'funcs', 'viewport2d', 'viewport3d'].some((k) =>
        Object.hasOwn(doc, k),
      ) ||
      ['objects', 'sliders', 'history'].some(
        (k) =>
          k in doc &&
          (!Array.isArray(doc[k]) ||
            (doc[k] as unknown[]).some((item) => !item || typeof item !== 'object')),
      ) ||
      (Array.isArray(rawObjects) ? rawObjects : []).some((item) => {
        const record = item as Record<string, unknown>;
        return typeof record.kind !== 'string' || !record.id;
      })
    )
      throw Error('Invalid CIBYP-CAS document');
    this.vars.clear();
    this.funcs.clear();
    for (const [k, expr] of Object.entries((rawVars || {}) as Record<string, unknown>)) {
      this.vars.set(k, parse(expr));
    }
    for (const [k, def] of Object.entries((rawFuncs || {}) as Record<string, unknown>)) {
      const definition = def as { params?: string[]; body?: unknown };
      this.funcs.set(k, { params: definition.params || ['x'], body: parse(definition.body) });
    }
    this.history = Array.isArray(rawHistory) ? (rawHistory as CasEvalResult[]).slice(-200) : [];
    this.objects = Array.isArray(rawObjects) ? (rawObjects as CasSceneObject[]) : [];
    this.sliders = [];
    for (const slider of (rawSliders || []) as SliderInput[]) this.setSlider(slider);
    if (doc.viewport2d)
      this.viewport2d = { ...this.viewport2d, ...(doc.viewport2d as Partial<Viewport2d>) };
    if (doc.viewport3d)
      this.viewport3d = { ...this.viewport3d, ...(doc.viewport3d as Partial<Viewport3d>) };
    return this.snapshot();
  }
}

module.exports = {
  ...require('./plots.cjs'),
  ...require('./mesh.cjs'),
  CasSession,
  Rational,
  parse,
  simplify,
  expand,
  factor,
  together,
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
  solve,
  nsolve,
  solveLinearSystem,
  toAscii,
  toLatex,
  evaluateReal,
  evaluateComplex,
};
