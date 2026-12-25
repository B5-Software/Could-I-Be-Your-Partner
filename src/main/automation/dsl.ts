/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 * Copyright (c) 2026 B5-Software
 *
 * 自动化任务 DSL：图灵完备的提示词构造语言（词法 → 语法 → 解释执行）。
 *
 * - 完全沙箱化：AST 解释器，不暴露 require/process/fs 等宿主能力；
 *   唯一的 I/O 面是宿主注入的 async fetch() 与环境读取 hook。
 * - 执行保护：最大步数 / 调用深度 / 墙钟超时，防死循环。
 * - 语法贴近 JS 子集：let / if / while / for / fn / return / 数组 / 对象 /
 *   字符串插值 / await fetch()。
 */

'use strict';

const MAX_STEPS = 200000;
const MAX_DEPTH = 120;

class DslError extends Error {
  constructor(message: string, line?: number | null) {
    super(line != null ? `[DSL 行 ${line}] ${message}` : message);
    this.name = 'DslError';
  }
}

interface Token {
  type: string;
  value: unknown;
  line: number;
}

interface StringPart {
  kind: 'text' | 'expr';
  value: string;
}

interface ProgramNode {
  type: 'program';
  body: AstNode[];
}
interface LiteralNode {
  type: 'literal';
  value: unknown;
}
interface StringNode {
  type: 'string';
  value: string | { parts: StringPart[] };
}
interface IdentNode {
  type: 'ident';
  name: string;
}
interface ArrayNode {
  type: 'array';
  items: AstNode[];
}
interface ObjectEntry {
  key: string;
  value: AstNode;
}
interface ObjectNode {
  type: 'object';
  entries: ObjectEntry[];
}
interface BinaryNode {
  type: 'binary';
  op: string;
  left: AstNode;
  right: AstNode;
}
interface UnaryNode {
  type: 'unary';
  op: string;
  expr: AstNode;
}
interface TernaryNode {
  type: 'ternary';
  cond: AstNode;
  a: AstNode;
  b: AstNode;
}
interface MemberNode {
  type: 'member';
  obj: AstNode;
  prop?: string;
  key?: AstNode;
}
interface CallNode {
  type: 'call';
  callee: AstNode;
  args: AstNode[];
}
interface AwaitNode {
  type: 'await';
  expr: AstNode;
}
interface BlockNode {
  type: 'block';
  body: AstNode[];
}
interface LetNode {
  type: 'let';
  name: string;
  value: AstNode;
}
interface AssignNode {
  type: 'assign';
  target: AstNode;
  value: AstNode;
  op?: string;
}
interface IfNode {
  type: 'if';
  test: AstNode;
  cons: AstNode;
  alt: AstNode | null;
}
interface WhileNode {
  type: 'while';
  test: AstNode;
  body: AstNode;
}
interface ForNode {
  type: 'for';
  init: AstNode | null;
  test: AstNode;
  update: AstNode | null;
  body: AstNode;
}
interface FnNode {
  type: 'fn';
  name: string;
  params: string[];
  body: BlockNode;
}
interface ReturnNode {
  type: 'return';
  value: AstNode;
  line: number;
}
interface BreakNode {
  type: 'break';
}
interface ContinueNode {
  type: 'continue';
}
interface ExprNode {
  type: 'expr';
  expr: AstNode;
}

type AstNode =
  | ProgramNode
  | LiteralNode
  | StringNode
  | IdentNode
  | ArrayNode
  | ObjectNode
  | BinaryNode
  | UnaryNode
  | TernaryNode
  | MemberNode
  | CallNode
  | AwaitNode
  | BlockNode
  | LetNode
  | AssignNode
  | IfNode
  | WhileNode
  | ForNode
  | FnNode
  | ReturnNode
  | BreakNode
  | ContinueNode
  | ExprNode;

interface DslHost {
  getEnv?: (name: string) => string | undefined;
  fetch?: (url: unknown, options?: unknown) => unknown;
}

interface DslLimits {
  timeoutMs?: number;
  maxSteps?: number;
}

// ---------- 词法 ----------
function tokenize(src: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  const n = src.length;
  let line = 1;
  const push = (type: string, value: unknown, ln: number = line): void => {
    tokens.push({ type, value, line: ln });
  };
  while (i < n) {
    const ch = src[i];
    if (ch === '\n') {
      line++;
      i++;
      continue;
    }
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (ch === '/' && src[i + 1] === '/') {
      while (i < n && src[i] !== '\n') i++;
      continue;
    }
    if (ch === '/' && src[i + 1] === '*') {
      const start = line;
      i += 2;
      while (i < n && !(src[i] === '*' && src[i + 1] === '/')) {
        if (src[i] === '\n') line++;
        i++;
      }
      i += 2;
      continue;
    }
    if (/[0-9]/.test(ch) || (ch === '.' && /[0-9]/.test(src[i + 1] || ''))) {
      let s = '';
      while (i < n && /[0-9_]/.test(src[i])) s += src[i++];
      if (src[i] === '.') {
        s += src[i++];
        while (i < n && /[0-9_]/.test(src[i])) s += src[i++];
      }
      if (src[i] === 'e' || src[i] === 'E') {
        s += src[i++];
        if (src[i] === '+' || src[i] === '-') s += src[i++];
        while (i < n && /[0-9]/.test(src[i])) s += src[i++];
      }
      push('number', parseFloat(s.replace(/_/g, '')));
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      const quote = ch;
      const ln = line;
      let s = '';
      i++;
      const parts: StringPart[] = [];
      while (i < n && src[i] !== quote) {
        if (src[i] === '\\') {
          const esc = src[i + 1];
          s += esc === 'n' ? '\n' : esc === 't' ? '\t' : esc === 'r' ? '\r' : esc;
          i += 2;
          continue;
        }
        if (src[i] === '$' && src[i + 1] === '{') {
          if (s) parts.push({ kind: 'text', value: s });
          s = '';
          i += 2;
          const start = i;
          let depth = 1;
          while (i < n && depth > 0) {
            if (src[i] === '{') depth++;
            else if (src[i] === '}') depth--;
            if (depth > 0) i++;
          }
          parts.push({ kind: 'expr', value: src.slice(start, i) });
          i++; // skip closing }
          continue;
        }
        s += src[i++];
      }
      if (s || !parts.length) parts.push({ kind: 'text', value: s });
      if (src[i] !== quote) throw new DslError('字符串未闭合', ln);
      i++;
      push(
        'string',
        parts.length === 1 && parts[0].kind === 'text' ? parts[0].value : { parts },
        ln,
      );
      continue;
    }
    if (/[A-Za-z_$]/.test(ch)) {
      let s = '';
      while (i < n && /[A-Za-z0-9_$]/.test(src[i])) s += src[i++];
      const kw = [
        'let',
        'if',
        'else',
        'while',
        'for',
        'fn',
        'return',
        'true',
        'false',
        'null',
        'break',
        'continue',
        'await',
      ].includes(s);
      push(kw ? s : 'ident', s);
      continue;
    }
    const two = src.slice(i, i + 2);
    if (['==', '!=', '<=', '>=', '&&', '||', '??', '+=', '-=', '=>'].includes(two)) {
      push(two, two);
      i += 2;
      continue;
    }
    if ('+-*/%<>=!?.,(){}[],;:'.includes(ch)) {
      push(ch, ch);
      i++;
      continue;
    }
    throw new DslError(`无法识别的字符 "${ch}"`, line);
  }
  push('eof', null);
  return tokens;
}

// ---------- 语法（Pratt + 语句）----------
class Parser {
  tokens: Token[];
  pos: number;

  constructor(src: string) {
    this.tokens = tokenize(src);
    this.pos = 0;
  }
  peek(k = 0): Token {
    return this.tokens[this.pos + k];
  }
  next(): Token {
    return this.tokens[this.pos++];
  }
  expect(type: string): Token {
    const t = this.next();
    if (t.type !== type) throw new DslError(`期望 "${type}"，得到 "${t.value ?? t.type}"`, t.line);
    return t;
  }
  match(...types: string[]): Token | null {
    if (types.includes(this.peek().type)) return this.next();
    return null;
  }

  parse(): ProgramNode {
    const body: AstNode[] = [];
    while (this.peek().type !== 'eof') body.push(this.statement());
    return { type: 'program', body };
  }

  statement(): AstNode {
    const t = this.peek();
    if (t.type === 'let') {
      const s = this.letStmt();
      this.match(';');
      return s;
    }
    if (t.type === 'if') return this.ifStmt();
    if (t.type === 'while') return this.whileStmt();
    if (t.type === 'for') return this.forStmt();
    if (t.type === 'fn') return this.fnDecl();
    if (t.type === 'return') return this.returnStmt();
    if (t.type === 'break') {
      this.next();
      this.match(';');
      return { type: 'break' };
    }
    if (t.type === 'continue') {
      this.next();
      this.match(';');
      return { type: 'continue' };
    }
    if (t.type === '{') return this.block();
    const stmt = this.assignOrExpr();
    this.match(';');
    return stmt;
  }

  block(): BlockNode {
    this.expect('{');
    const body: AstNode[] = [];
    while (this.peek().type !== '}' && this.peek().type !== 'eof') body.push(this.statement());
    this.expect('}');
    return { type: 'block', body };
  }

  letStmt(): LetNode {
    const t = this.next();
    const name = this.expect('ident').value as string;
    if (!this.match('=')) throw new DslError('let 需要初始化', t.line);
    const value = this.expression();
    return { type: 'let', name, value };
  }

  assignOrExpr(): AstNode {
    const target = this.expression();
    if (this.match('=', '+=', '-=')) {
      const op = this.tokens[this.pos - 1].type;
      const value = this.expression();
      return op === '=' ? { type: 'assign', target, value } : { type: 'assign', target, op, value };
    }
    return { type: 'expr', expr: target };
  }

  ifStmt(): IfNode {
    this.next();
    this.expect('(');
    const test = this.expression();
    this.expect(')');
    const cons = this.statement();
    const alt = this.match('else') ? this.statement() : null;
    return { type: 'if', test, cons, alt };
  }

  whileStmt(): WhileNode {
    this.next();
    this.expect('(');
    const test = this.expression();
    this.expect(')');
    const body = this.statement();
    return { type: 'while', test, body };
  }

  forStmt(): ForNode {
    this.next();
    this.expect('(');
    const init: AstNode | null =
      this.peek().type === ';'
        ? null
        : this.peek().type === 'let'
          ? this.letStmt()
          : this.statement();
    this.expect(';');
    const test: AstNode =
      this.peek().type === ';' ? { type: 'literal', value: true } : this.expression();
    this.expect(';');
    const update: AstNode | null = this.peek().type === ')' ? null : this.assignOrExpr();
    this.expect(')');
    const body = this.statement();
    return { type: 'for', init, test, update, body };
  }

  fnDecl(): FnNode {
    this.next();
    const name = this.expect('ident').value as string;
    this.expect('(');
    const params: string[] = [];
    if (this.peek().type !== ')') {
      do {
        params.push(this.expect('ident').value as string);
      } while (this.match(','));
    }
    this.expect(')');
    const body = this.block();
    return { type: 'fn', name, params, body };
  }

  returnStmt(): ReturnNode {
    const t = this.next();
    const value: AstNode =
      this.peek().type === ';' || this.peek().type === '}'
        ? { type: 'literal', value: null }
        : this.expression();
    this.match(';');
    return { type: 'return', value, line: t.line };
  }

  expression(): AstNode {
    return this.ternary();
  }

  ternary(): AstNode {
    const cond = this.binary(0);
    if (this.match('?')) {
      const a = this.expression();
      this.expect(':');
      const b = this.expression();
      return { type: 'ternary', cond, a, b };
    }
    return cond;
  }

  binary(minPrec: number): AstNode {
    const PREC: Record<string, number> = {
      '||': 1,
      '??': 1,
      '&&': 2,
      '==': 3,
      '!=': 3,
      '<': 4,
      '<=': 4,
      '>': 4,
      '>=': 4,
      '+': 5,
      '-': 5,
      '*': 6,
      '/': 6,
      '%': 6,
    };
    let left = this.unary();
    while (true) {
      const op = this.peek().type;
      if (!(op in PREC) || PREC[op] <= minPrec) break;
      this.next();
      const right = this.binary(PREC[op]);
      left = { type: 'binary', op, left, right };
    }
    return left;
  }

  unary(): AstNode {
    if (this.match('!', '-')) {
      const op = this.tokens[this.pos - 1].type;
      return { type: 'unary', op, expr: this.unary() };
    }
    if (this.match('await')) {
      return { type: 'await', expr: this.unary() };
    }
    return this.postfix();
  }

  postfix(): AstNode {
    let node = this.primary();
    while (true) {
      if (this.match('(')) {
        const args: AstNode[] = [];
        if (this.peek().type !== ')') {
          do {
            args.push(this.expression());
          } while (this.match(','));
        }
        this.expect(')');
        node = { type: 'call', callee: node, args };
      } else if (this.match('.')) {
        node = { type: 'member', obj: node, prop: this.expect('ident').value as string };
      } else if (this.match('[')) {
        const key = this.expression();
        this.expect(']');
        node = { type: 'member', obj: node, key };
      } else break;
    }
    return node;
  }

  primary(): AstNode {
    const t = this.next();
    if (t.type === 'number') return { type: 'literal', value: t.value };
    if (t.type === 'string') return { type: 'string', value: t.value as StringNode['value'] };
    if (t.type === 'true') return { type: 'literal', value: true };
    if (t.type === 'false') return { type: 'literal', value: false };
    if (t.type === 'null') return { type: 'literal', value: null };
    if (t.type === 'ident') return { type: 'ident', name: t.value as string };
    if (t.type === '(') {
      const e = this.expression();
      this.expect(')');
      return e;
    }
    if (t.type === '[') {
      const items: AstNode[] = [];
      if (this.peek().type !== ']') {
        do {
          items.push(this.expression());
        } while (this.match(','));
      }
      this.expect(']');
      return { type: 'array', items };
    }
    if (t.type === '{') {
      const entries: ObjectEntry[] = [];
      while (this.peek().type !== '}') {
        let key: string;
        const k = this.next();
        if (k.type === 'ident') key = k.value as string;
        else if (k.type === 'string' && typeof k.value === 'string') key = k.value;
        else throw new DslError('对象键必须是标识符或字符串', k.line);
        this.expect(':');
        entries.push({ key, value: this.expression() });
        if (!this.match(',')) break;
      }
      this.expect('}');
      return { type: 'object', entries };
    }
    throw new DslError(`意外的 token "${t.value ?? t.type}"`, t.line);
  }
}

// ---------- 标准库 ----------
function stdlib(host: DslHost): Record<string, unknown> {
  const api: Record<string, unknown> = {
    str: {
      len: (s: unknown) => String(s).length,
      upper: (s: unknown) => String(s).toUpperCase(),
      lower: (s: unknown) => String(s).toLowerCase(),
      trim: (s: unknown) => String(s).trim(),
      replace: (s: unknown, a: unknown, b: unknown) =>
        String(s)
          .split(a as string)
          .join(b as string),
      split: (s: unknown, sep: unknown) => String(s).split(sep as string),
      join: (arr: unknown, sep: unknown) => (arr as unknown[]).map(String).join(sep as string),
      substr: (s: unknown, start: unknown, len: unknown) =>
        String(s).substr(start as number, len as number | undefined),
      slice: (s: unknown, a: unknown, b: unknown) =>
        String(s).slice(a as number | undefined, b as number | undefined),
      contains: (s: unknown, sub: unknown) => String(s).includes(sub as string),
      startsWith: (s: unknown, p: unknown) => String(s).startsWith(p as string),
      endsWith: (s: unknown, p: unknown) => String(s).endsWith(p as string),
      repeat: (s: unknown, n: unknown) => String(s).repeat(Math.max(0, (n as number) | 0)),
    },
    arr: {
      len: (a: unknown) => (a as unknown[]).length,
      push: (a: unknown, v: unknown) => {
        (a as unknown[]).push(v);
        return a;
      },
      pop: (a: unknown) => (a as unknown[]).pop(),
      shift: (a: unknown) => (a as unknown[]).shift(),
      unshift: (a: unknown, v: unknown) => {
        (a as unknown[]).unshift(v);
        return a;
      },
      join: (a: unknown, sep: unknown) => (a as unknown[]).map(String).join(sep as string),
      slice: (a: unknown, s: unknown, e: unknown) =>
        (a as unknown[]).slice(s as number | undefined, e as number | undefined),
      reverse: (a: unknown) => (a as unknown[]).slice().reverse(),
      sort: (a: unknown) =>
        (a as unknown[])
          .slice()
          .sort((x: unknown, y: unknown) =>
            (x as string) < (y as string) ? -1 : (x as string) > (y as string) ? 1 : 0,
          ),
      includes: (a: unknown, v: unknown) => (a as unknown[]).includes(v),
      indexOf: (a: unknown, v: unknown) => (a as unknown[]).indexOf(v),
    },
    num: {
      abs: Math.abs,
      round: Math.round,
      floor: Math.floor,
      ceil: Math.ceil,
      min: (...xs: number[]) => Math.min(...xs),
      max: (...xs: number[]) => Math.max(...xs),
      toFixed: (x: unknown, d: unknown) => Number(x).toFixed(d as number),
    },
    math: {
      pow: Math.pow,
      sqrt: Math.sqrt,
      log: Math.log,
      exp: Math.exp,
      random: Math.random,
      floor: Math.floor,
      ceil: Math.ceil,
      round: Math.round,
    },
    time: {
      now: () => Date.now(),
      format: (ts: unknown, pattern: unknown) => formatTime(ts, pattern),
    },
    json: {
      parse: (s: unknown) => JSON.parse(s as string),
      stringify: (v: unknown, space: unknown) =>
        JSON.stringify(v, null, space === undefined ? 0 : (space as string | number)),
    },
    text: {
      base64Encode: (s: unknown) => Buffer.from(String(s), 'utf8').toString('base64'),
      base64Decode: (s: unknown) => Buffer.from(String(s), 'base64').toString('utf8'),
      urlEncode: (s: unknown) => encodeURIComponent(String(s)),
      urlDecode: (s: unknown) => decodeURIComponent(String(s)),
      capitalize: (s: unknown) => {
        const t = String(s);
        return t ? t[0].toUpperCase() + t.slice(1) : t;
      },
    },
    uuid: {
      v4: () =>
        `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}-${Math.random().toString(36).slice(2, 6)}-${Math.random().toString(36).slice(2, 6)}-${Math.random().toString(36).slice(2, 10)}`,
    },
    env: {
      get: (name: unknown) => (host.getEnv ? host.getEnv(String(name)) : undefined),
      has: (name: unknown) => (host.getEnv ? host.getEnv(String(name)) !== undefined : false),
    },
    fetch: (url: unknown, options?: unknown) =>
      host.fetch ? host.fetch(url, options) : Promise.reject(new Error('fetch 未注入')),
    keys: (o: unknown) => Object.keys((o || {}) as object),
    values: (o: unknown) => Object.values((o || {}) as Record<string, unknown>),
    typeOf: (v: unknown) => (v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v),
    toNumber: (v: unknown) => Number(v),
    toString: (v: unknown) => String(v),
  };
  return api;
}

function formatTime(ts: unknown, pattern: unknown): string {
  const d = new Date(ts === undefined ? Date.now() : (ts as string | number));
  const pad = (x: number | string): string => String(x).padStart(2, '0');
  const map: Record<string, string | number> = {
    YYYY: d.getFullYear(),
    MM: pad(d.getMonth() + 1),
    DD: pad(d.getDate()),
    HH: pad(d.getHours()),
    mm: pad(d.getMinutes()),
    ss: pad(d.getSeconds()),
  };
  if (!pattern) return d.toISOString();
  return String(pattern).replace(/YYYY|MM|DD|HH|mm|ss/g, (m: string) => String(map[m]));
}

// ---------- 解释器 ----------
class ReturnSignal {
  value: unknown;
  constructor(value: unknown) {
    this.value = value;
  }
}
class BreakSignal {}
class ContinueSignal {}

interface DslEnvScope {
  vars: Map<string, unknown>;
  fns: Map<string, unknown>;
  parent: DslEnvScope | null;
  global: DslEnvScope | null;
}

function evaluateProgram(
  ast: ProgramNode,
  trigger: unknown,
  host: DslHost,
  limits: DslLimits = {},
): Promise<string> {
  const env: DslEnvScope = { vars: new Map(), fns: new Map(), parent: null, global: null };
  const api = stdlib(host);
  let steps = 0;
  const deadline = Date.now() + (limits.timeoutMs || 10000);
  const maxSteps = limits.maxSteps || MAX_STEPS;

  const tick = (): void => {
    steps++;
    if (steps > maxSteps) throw new DslError('超出最大执行步数（疑似死循环）');
    if ((steps & 0x3ff) === 0 && Date.now() > deadline) throw new DslError('执行超时');
  };

  const childEnv = (parent: DslEnvScope): DslEnvScope => ({
    vars: new Map(),
    fns: parent.fns,
    parent,
    global: parent.global || parent,
  });

  function lookup(envScope: DslEnvScope, name: string): unknown {
    if (envScope.vars.has(name)) return envScope.vars.get(name);
    if (envScope.fns && envScope.fns.has(name)) return envScope.fns.get(name);
    if (envScope.parent) return lookup(envScope.parent, name);
    if (Object.prototype.hasOwnProperty.call(api, name)) return api[name];
    throw new DslError(`未定义的变量 "${name}"`);
  }

  function setVar(envScope: DslEnvScope, name: string, value: unknown): void {
    let s: DslEnvScope | null = envScope;
    while (s) {
      if (s.vars.has(name)) {
        s.vars.set(name, value);
        return;
      }
      s = s.parent;
    }
    envScope.vars.set(name, value);
  }

  async function evalNode(node: AstNode, envScope: DslEnvScope, depth: number): Promise<unknown> {
    if (depth > MAX_DEPTH) throw new DslError('递归过深');
    tick();
    switch (node.type) {
      case 'literal':
        return node.value;
      case 'string':
        if (typeof node.value === 'string') return node.value;
        return (
          await Promise.all(
            node.value.parts.map(async (p) =>
              p.kind === 'text'
                ? p.value
                : stringify(await evalNode(parseExpr(p.value), envScope, depth + 1)),
            ),
          )
        ).join('');
      case 'ident':
        return lookup(envScope, node.name);
      case 'array':
        return await Promise.all(node.items.map((it) => evalNode(it, envScope, depth + 1)));
      case 'object': {
        const out: Record<string, unknown> = {};
        for (const e of node.entries) out[e.key] = await evalNode(e.value, envScope, depth + 1);
        return out;
      }
      case 'binary': {
        const a = await evalNode(node.left, envScope, depth + 1);
        const b = await evalNode(node.right, envScope, depth + 1);
        switch (node.op) {
          case '+':
            return (a as string) + (b as string);
          case '-':
            return (a as number) - (b as number);
          case '*':
            return (a as number) * (b as number);
          case '/':
            return (a as number) / (b as number);
          case '%':
            return (a as number) % (b as number);
          case '==':
            return a === b;
          case '!=':
            return a !== b;
          case '<':
            return (a as string) < (b as string);
          case '<=':
            return (a as string) <= (b as string);
          case '>':
            return (a as string) > (b as string);
          case '>=':
            return (a as string) >= (b as string);
          case '&&':
            return truthy(a) ? b : a;
          case '||':
            return truthy(a) ? a : b;
          case '??':
            return a == null ? b : a;
        }
        break;
      }
      case 'unary': {
        const v = await evalNode(node.expr, envScope, depth + 1);
        return node.op === '!' ? !truthy(v) : -(v as number);
      }
      case 'ternary': {
        const c = await evalNode(node.cond, envScope, depth + 1);
        return evalNode(truthy(c) ? node.a : node.b, envScope, depth + 1);
      }
      case 'member': {
        const obj = await evalNode(node.obj, envScope, depth + 1);
        if (obj == null) throw new DslError('对 null 取值');
        if (node.key !== undefined) {
          const k = await evalNode(node.key, envScope, depth + 1);
          return (obj as Record<string, unknown>)[k as string];
        }
        return (obj as Record<string, unknown>)[node.prop as string];
      }
      case 'call': {
        const callee = await evalNode(node.callee, envScope, depth + 1);
        if (typeof callee !== 'function') throw new DslError('尝试调用非函数');
        const args = await Promise.all(node.args.map((a) => evalNode(a, envScope, depth + 1)));
        return await (callee as (...args: unknown[]) => unknown)(...args);
      }
      case 'await': {
        const v = await evalNode(node.expr, envScope, depth + 1);
        return v && typeof (v as { then?: unknown }).then === 'function'
          ? await (v as PromiseLike<unknown>)
          : v;
      }
      case 'block':
        return await execBody(node.body, childEnv(envScope), depth + 1);
      case 'let': {
        const v = await evalNode(node.value, envScope, depth + 1);
        envScope.vars.set(node.name, v);
        return v;
      }
      case 'assign': {
        const value = await evalNode(node.value, envScope, depth + 1);
        if (node.op) {
          const targetNode = node.target;
          const target =
            targetNode.type === 'ident'
              ? envScope.vars.get(targetNode.name)
              : await evalNode(targetNode, envScope, depth + 1);
          const combined =
            node.op === '+='
              ? (target as string) + (value as string)
              : (target as number) - (value as number);
          if (targetNode.type === 'ident') setVar(envScope, targetNode.name, combined);
          else {
            const member = targetNode as MemberNode;
            const obj = await evalNode(member.obj, envScope, depth + 1);
            (obj as Record<string, unknown>)[
              (member.prop ??
                (await evalNode(member.key as AstNode, envScope, depth + 1))) as string
            ] = combined;
          }
          return combined;
        }
        const targetNode = node.target;
        if (targetNode.type === 'ident') setVar(envScope, targetNode.name, value);
        else {
          const member = targetNode as MemberNode;
          const obj = await evalNode(member.obj, envScope, depth + 1);
          (obj as Record<string, unknown>)[
            (member.prop ?? (await evalNode(member.key as AstNode, envScope, depth + 1))) as string
          ] = value;
        }
        return value;
      }
      case 'if': {
        const c = await evalNode(node.test, envScope, depth + 1);
        return truthy(c)
          ? evalNode(node.cons, envScope, depth + 1)
          : node.alt
            ? evalNode(node.alt, envScope, depth + 1)
            : null;
      }
      case 'while': {
        let last: unknown = null;
        while (truthy(await evalNode(node.test, envScope, depth + 1))) {
          tick();
          try {
            last = await evalNode(node.body, childEnv(envScope), depth + 1);
          } catch (e) {
            if (e instanceof BreakSignal) break;
            if (!(e instanceof ContinueSignal)) throw e;
          }
        }
        return last;
      }
      case 'for': {
        const loopEnv = childEnv(envScope);
        let last: unknown = null;
        if (node.init) await evalNode(node.init, loopEnv, depth + 1);
        while (truthy(await evalNode(node.test, loopEnv, depth + 1))) {
          tick();
          try {
            last = await evalNode(node.body, childEnv(loopEnv), depth + 1);
          } catch (e) {
            if (e instanceof BreakSignal) break;
            if (!(e instanceof ContinueSignal)) throw e;
          }
          if (node.update) await evalNode(node.update, loopEnv, depth + 1);
        }
        return last;
      }
      case 'fn': {
        const fnNode = node;
        const fn = async (...args: unknown[]) => {
          const fnEnv = childEnv(env);
          fnNode.params.forEach((p, idx) => fnEnv.vars.set(p, args[idx]));
          try {
            return await execBody(fnNode.body.body, fnEnv, depth + 1);
          } catch (e) {
            if (e instanceof ReturnSignal) return e.value;
            throw e;
          }
        };
        envScope.fns.set(fnNode.name, fn);
        return fn;
      }
      case 'return': {
        const v = await evalNode(node.value, envScope, depth + 1);
        throw new ReturnSignal(v);
      }
      case 'break':
        throw new BreakSignal();
      case 'continue':
        throw new ContinueSignal();
      case 'expr':
        return await evalNode(node.expr, envScope, depth + 1);
      default: {
        const unknownNode = node as { type?: unknown };
        throw new DslError(`未知节点 ${unknownNode.type}`);
      }
    }
  }

  async function execBody(body: AstNode[], envScope: DslEnvScope, depth: number): Promise<unknown> {
    let last: unknown = null;
    for (const stmt of body) {
      last = await evalNode(stmt, envScope, depth);
    }
    return last;
  }

  async function run(): Promise<string> {
    env.vars.set('trigger', trigger || {});
    env.vars.set('args', (trigger && (trigger as { params?: unknown }).params) || {});
    let result: unknown;
    try {
      result = await execBody(ast.body, env, 0);
    } catch (e) {
      if (e instanceof ReturnSignal) result = e.value;
      else throw e;
    }
    return stringify(result);
  }

  return run();
}

function parseExpr(src: string): AstNode {
  return new Parser(src).expression();
}

function truthy(v: unknown): boolean {
  return !!v;
}
function stringify(v: unknown): string {
  if (v === null || v === undefined) return '';
  if (typeof v === 'string') return v;
  if (typeof v === 'object') {
    try {
      return JSON.stringify(v) as string;
    } catch {
      return String(v);
    }
  }
  return String(v);
}

/**
 * 编译并执行一段 DSL。
 * @param {string} source
 * @param {object} trigger { kind, params, time, taskId }
 * @param {object} host { getEnv(name), fetch(url, options) }
 * @returns {Promise<string>} 渲染后的提示词
 */
async function runDsl(source: unknown, trigger: unknown, host?: DslHost | null): Promise<string> {
  if (!source || !String(source).trim()) return '';
  const ast = new Parser(String(source)).parse();
  return await evaluateProgram(ast, trigger, host || {});
}

export { runDsl, tokenize, Parser, DslError, parseExpr };
