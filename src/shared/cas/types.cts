/* SPDX-License-Identifier: GPL-3.0-or-later; Copyright (c) 2026 B5-Software */
// Type-only module: shared structural types for the CAS implementation.
// It contains no runtime code; all imports from it use `import type`.

export type BigIntInput = bigint | number | string | boolean;
export type RationalCoercible = bigint | number | string;

export interface RationalLike {
  n: bigint;
  d: bigint;
  isZero(): boolean;
  isOne(): boolean;
  isNegOne(): boolean;
  isInt(): boolean;
  isNeg(): boolean;
  neg(): RationalLike;
  abs(): RationalLike;
  inv(): RationalLike;
  add(other: RationalInput): RationalLike;
  sub(other: RationalInput): RationalLike;
  mul(other: RationalInput): RationalLike;
  div(other: RationalInput): RationalLike;
  powInt(exp: number | bigint): RationalLike;
  cmp(other: RationalInput): number;
  equals(other: RationalInput): boolean;
  toNumber(): number;
  toString(): string;
  toLatex(): string;
}

export type RationalInput = RationalLike | RationalCoercible;

export interface RationalConstructor {
  new (num: RationalCoercible, den?: RationalCoercible): RationalLike;
  readonly ZERO: RationalLike;
  readonly ONE: RationalLike;
  readonly NEG_ONE: RationalLike;
  from(value: unknown): RationalLike;
  fromDecimalString(raw: unknown): RationalLike;
}

export type ComplexInput = ComplexLike | RationalLike | number;

export interface ComplexLike {
  re: number;
  im: number;
  add(o: ComplexInput): ComplexLike;
  sub(o: ComplexInput): ComplexLike;
  mul(o: ComplexInput): ComplexLike;
  div(o: ComplexInput): ComplexLike;
  neg(): ComplexLike;
  conj(): ComplexLike;
  abs(): number;
  arg(): number;
  exp(): ComplexLike;
  log(): ComplexLike;
  sqrt(): ComplexLike;
  pow(o: ComplexInput): ComplexLike;
  sin(): ComplexLike;
  cos(): ComplexLike;
  tan(): ComplexLike;
  isReal(eps?: number): boolean;
  toString(digits?: number): string;
}

export interface ComplexConstructor {
  new (re?: unknown, im?: unknown): ComplexLike;
  from(value: unknown): ComplexLike;
}

export interface ExactNumNode {
  type: 'num';
  value: RationalLike;
  exact: true;
}

export interface FloatNumNode {
  type: 'num';
  value: number;
  exact: false;
}

export type NumNode = ExactNumNode | FloatNumNode;
export type NumericNode = NumNode | SymNode;

export interface SymNode {
  type: 'sym';
  name: string;
}

export interface AddNode {
  type: 'add';
  args: AstNode[];
}

export interface MulNode {
  type: 'mul';
  args: AstNode[];
}

export interface PowNode {
  type: 'pow';
  base: AstNode;
  exp: AstNode;
}

export interface FnNode {
  type: 'fn';
  name: string;
  args: AstNode[];
}

export interface VecNode {
  type: 'vec';
  items: AstNode[];
}

export interface EqNode {
  type: 'eq';
  left: AstNode;
  right: AstNode;
}

export interface IneqNode {
  type: 'ineq';
  op: string;
  left: AstNode;
  right: AstNode;
}

export interface AssignNode {
  type: 'assign';
  target: AstNode;
  value: AstNode;
}

export type AstNode =
  | NumNode
  | SymNode
  | AddNode
  | MulNode
  | PowNode
  | FnNode
  | VecNode
  | EqNode
  | IneqNode
  | AssignNode;

export type Token =
  | { type: 'num'; value: string; pos: number }
  | { type: 'id'; value: string; pos: number }
  | { type: 'op'; value: string; pos: number; implicit?: boolean }
  | { type: 'prime'; value: number; pos: number };

export type Poly = RationalLike[];
export type RationalMatrix = RationalLike[][];
export type NumericMatrix = Array<Array<RationalLike | number>>;

export interface PolyDivResult {
  q: Poly;
  r: Poly;
}

export interface FractionParts {
  num: AstNode;
  den: AstNode;
}

export interface SplitCoeffResult {
  coeff: RationalLike;
  core: AstNode | null;
}

export interface FeaturePoint {
  x: number;
  y: number;
  kind: string;
}

export interface Viewport2d {
  xMin: number;
  xMax: number;
  yMin: number;
  yMax: number;
}

export interface Viewport3d extends Viewport2d {
  yaw: number;
  pitch: number;
}

export interface CasUserFunction {
  params: string[];
  body: AstNode;
}

export interface CasSlider {
  name: string;
  value: number;
  min: number;
  max: number;
  step: number;
}

export interface SliderInput {
  name?: unknown;
  value?: unknown;
  min?: unknown;
  max?: unknown;
  step?: unknown;
  [key: string]: unknown;
}

export interface AddObjectSpec {
  id?: string;
  kind?: string;
  label?: string;
  expr?: string;
  exprX?: string;
  exprY?: string;
  exprZ?: string;
  varName?: string;
  uName?: string;
  vName?: string;
  uMin?: number;
  uMax?: number;
  vMin?: number;
  vMax?: number;
  tMin?: number;
  tMax?: number;
  a?: number | null;
  b?: number | null;
  x0?: number | null;
  points?: number[] | number[][] | null;
  center?: number[] | null;
  radius?: number | null;
  color?: string;
  visible?: boolean;
  dashed?: boolean;
  lineWidth?: number;
  fillAlpha?: number;
  [key: string]: unknown;
}

export interface CasSceneObject extends AddObjectSpec {
  id: string;
  kind: string;
}

export interface EvaluateOptions {
  operation?: string;
  variable?: string;
  order?: string | number;
  lower?: string | number;
  upper?: string | number;
  record?: boolean;
  [key: string]: unknown;
}

export interface CasEvalResult {
  ok: boolean;
  id?: string;
  input?: string;
  error?: string;
  exact?: string;
  latex?: string;
  numeric?: unknown;
  steps?: string[];
  kind?: string;
  data?: unknown;
  ts?: number;
  ast?: AstNode;
  [key: string]: unknown;
}

export interface EvalNodeResult {
  ast?: AstNode;
  exact?: string;
  latex?: string;
  numeric?: unknown;
  kind?: string;
  data?: unknown;
  [key: string]: unknown;
}

export interface CasSnapshot {
  vars: Record<string, string>;
  funcs: Record<string, { params: string[]; body: string }>;
  history: CasEvalResult[];
  objects: CasSceneObject[];
  sliders: CasSlider[];
  viewport2d: Viewport2d;
  viewport3d: Viewport3d;
}

export interface CasSessionLike {
  objects: CasSceneObject[];
  sliders: CasSlider[];
  vars: Map<string, AstNode>;
  funcs: Map<string, CasUserFunction>;
  viewport2d: Viewport2d;
  viewport3d: Viewport3d;
  getNumericScope(): Record<string, number>;
  expandUserDefs(node: AstNode, depth?: number): AstNode;
  evaluate(input: unknown, options?: EvaluateOptions): CasEvalResult;
  addObject(spec: AddObjectSpec): CasSceneObject;
}

export interface GeometrySession {
  objects: CasSceneObject[];
  viewport2d: Viewport2d;
}

export interface GeometryContext {
  add(kind: string, fields?: AddObjectSpec): void;
  point(s: string): number[];
  num(text: string): number;
  session: GeometrySession;
  expression(s: string): string;
  features(fn: (x: number) => number, lo: number, hi: number, samples?: number): FeaturePoint[];
  ast(text: string): AstNode;
  evaluateReal(node: AstNode | null | undefined, scope?: Record<string, unknown>): number;
  scope: Record<string, unknown>;
  id: string | undefined;
}

export interface DefiniteIntegralResult {
  exact: AstNode;
  numeric: number | null;
  antiderivative?: AstNode;
  method: string;
}

export interface LimitResult {
  exact: AstNode;
  numeric: number;
  method: string;
  left?: number;
  right?: number;
}

export interface OdeResult {
  points: Array<{ x: number; y: number }>;
  finalX: number;
  finalY: number;
}

export interface SolveResult {
  variable: string;
  solutions: AstNode[];
  numeric?: Array<number | ComplexLike>;
  infinite?: boolean;
  method: string;
}

export type LinearSystemResult =
  | {
      ok: true;
      status: 'inconsistent';
      solutions: null;
      solution?: null;
      vars: string[];
      variables?: string[];
      rref?: RationalMatrix;
    }
  | {
      ok: true;
      status: 'unique' | 'parametric';
      solution: Record<string, AstNode>;
      solutions?: undefined;
      vars: string[];
      variables?: string[];
      rref: RationalMatrix;
    };

export interface RrefResult {
  rref: RationalMatrix;
  pivots: Array<[number, number]>;
  rank: number;
  det: RationalLike | null;
}

export interface StatsSummary {
  n: number;
  mean: number;
  median: number;
  variance: number;
  std: number;
  min: number;
  max: number;
}

export interface LinearRegressionResult {
  slope: number;
  intercept: number;
  r: number;
  r2: number;
}

export interface RationalModule {
  Rational: RationalConstructor;
  Complex: ComplexConstructor;
  bigAbs(n: bigint): bigint;
  bigGcd(a: BigIntInput, b: BigIntInput): bigint;
  bigLcm(a: BigIntInput, b: BigIntInput): bigint;
  egcd(a: BigIntInput, b: BigIntInput): { gcd: bigint; x: bigint; y: bigint };
  modPow(base: BigIntInput, exp: BigIntInput, mod: BigIntInput): bigint;
  modInv(a: BigIntInput, m: BigIntInput): bigint;
  isPrime(n: BigIntInput): boolean;
  primeFactors(n: BigIntInput): Array<[bigint, number]>;
  eulerPhi(n: BigIntInput): bigint;
  factorial(n: BigIntInput): bigint;
  binomial(n: BigIntInput, k: BigIntInput): bigint;
  fibonacci(n: BigIntInput): bigint;
  crt(remainders: BigIntInput[], moduli: BigIntInput[]): { remainder: bigint; modulus: bigint };
  integerSqrt(n: BigIntInput): bigint | null;
}

export interface ParserModule {
  parse(input: unknown): AstNode;
  tokenize(input: unknown): Token[];
  preprocessMathInput(raw: unknown): string;
  KNOWN_FUNCS: Set<string>;
  numNode(val: RationalLike | bigint | number): NumericNode;
  symNode(name: string): SymNode;
  addNode(args: AstNode[]): AddNode;
  mulNode(args: AstNode[]): MulNode;
  powNode(base: AstNode, exp: AstNode): PowNode;
  fnNode(name: string, args: AstNode[]): FnNode;
  vecNode(items: AstNode[]): VecNode;
}

export interface AlgebraModule {
  CONSTANTS: Set<string>;
  isExactNum(n: AstNode | null | undefined): n is ExactNumNode;
  isZeroNode(n: AstNode | null | undefined): boolean;
  isOneNode(n: AstNode | null | undefined): boolean;
  isIntNode(n: AstNode | null | undefined): n is ExactNumNode;
  freeVars(node: AstNode | null | undefined, out?: Set<string>): Set<string>;
  containsVar(node: AstNode, varName: string): boolean;
  subs(node: AstNode, map: Record<string, AstNode>): AstNode;
  astKey(node: AstNode | null | undefined): string;
  astEqual(a: AstNode | null | undefined, b: AstNode | null | undefined): boolean;
  splitCoeff(node: AstNode): SplitCoeffResult;
  simplify(node: AstNode): AstNode;
  expand(node: AstNode): AstNode;
  factor(node: AstNode, varName?: string): AstNode;
  together(node: AstNode, varName?: string): AstNode;
  splitFraction(node: AstNode): FractionParts;
  toPoly(node: AstNode, varName: string): Poly | null;
  fromPoly(p: Poly, varName: string): AstNode;
  polyTrim(p: Poly): Poly;
  polyAdd(a: Poly, b: Poly): Poly;
  polySub(a: Poly, b: Poly): Poly;
  polyMul(a: Poly, b: Poly): Poly;
  polyDivMod(a: Poly, b: Poly): PolyDivResult;
  polyGcd(a: Poly, b: Poly): Poly;
  polyEval(p: Poly, x: RationalInput): RationalLike;
  polyMonic(p: Poly): Poly;
}

export interface FormatModule {
  toAscii(node: AstNode | null | undefined, parentPrec?: number): string;
  toLatex(node: AstNode | null | undefined, parentPrec?: number): string;
  fmtFloat(n: number): string;
  erfApprox(x: number): number;
  evaluateReal(node: AstNode | null | undefined, scope?: Record<string, unknown>): number;
  evaluateComplex(node: AstNode | null | undefined, scope?: Record<string, unknown>): ComplexLike;
}

export interface CalculusModule {
  diff(node: AstNode, varName?: string, order?: number | string): AstNode;
  grad(node: AstNode, vars: string[]): VecNode;
  jacobian(exprs: AstNode[], vars: string[]): VecNode;
  hessian(node: AstNode, vars: string[]): VecNode;
  integrate(node: AstNode, varName?: string): AstNode | null;
  nintegrate(
    fn: (x: number) => number,
    a: number,
    b: number,
    tol?: number,
    maxDepth?: number,
  ): number;
  definiteIntegrate(
    node: AstNode,
    varName: string,
    lowerNode: AstNode,
    upperNode: AstNode,
    scope?: Record<string, number>,
  ): DefiniteIntegralResult | null;
  taylorSeries(
    node: AstNode,
    varName?: string,
    centerNode?: AstNode,
    order?: number | string,
  ): AstNode;
  limit(
    node: AstNode,
    varName?: string,
    targetNode?: AstNode,
    dir?: string,
    scope?: Record<string, number>,
  ): LimitResult;
  odeSolveRK4(
    rhsNode: AstNode,
    xVar: string,
    yVar: string,
    x0: number,
    y0: number,
    xEnd: number,
    steps?: number | string,
    scope?: Record<string, number>,
  ): OdeResult;
}

export interface SolverModule {
  solve(node: AstNode, varName?: string, scope?: Record<string, number>): SolveResult;
  nsolve(
    exprNode: AstNode,
    varName?: string,
    range?: [number, number],
    scope?: Record<string, number>,
  ): number[];
  polyRootsNumeric(coeffsAsc: number[]): ComplexLike[];
  solveLinearSystem(eqNodes: AstNode[], varNames?: string[] | null): LinearSystemResult;
  extractMatrixRational(node: AstNode | null | undefined): RationalMatrix | null;
  matrixToNode(mat: Array<Array<RationalLike | number>>): VecNode;
  matTranspose(A: RationalMatrix): RationalMatrix;
  matMul(A: RationalMatrix, B: RationalMatrix): RationalMatrix;
  matRref(A: RationalMatrix): RrefResult;
  matDet(A: RationalMatrix): RationalLike;
  matTrace(A: RationalMatrix): RationalLike;
  matInv(A: RationalMatrix): RationalMatrix;
  matLU(A: RationalMatrix): { L: RationalMatrix; U: RationalMatrix };
  matQRFloat(A: NumericMatrix): { Q: number[][]; R: number[][] };
  matEigenvalues(A: RationalMatrix): AstNode[];
  statsSummary(arr: number[]): StatsSummary;
  linearRegression(xs: number[], ys: number[]): LinearRegressionResult;
  normalPdf(x: number, mu?: number, sigma?: number): number;
  normalCdf(x: number, mu?: number, sigma?: number): number;
}

export interface PlotsModule {
  plotStatements(
    session: CasSessionLike,
    source: unknown,
    view?: string,
    style?: AddObjectSpec,
  ): CasSceneObject[];
  features(fn: (x: number) => number, lo: number, hi: number, samples?: number): FeaturePoint[];
}

export interface MeshModule {
  sample3d(
    obj: CasSceneObject,
    viewport: Viewport2d,
    variables?: Record<string, number>,
  ): number[][][];
}
