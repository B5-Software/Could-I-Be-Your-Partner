/* SPDX-License-Identifier: GPL-3.0-or-later; Copyright (c) 2026 B5-Software */
'use strict';

import type {
  BigIntInput,
  ComplexInput,
  ComplexLike,
  RationalCoercible,
  RationalInput,
  RationalLike,
} from './types.cjs';

function bigAbs(n: bigint): bigint {
  return n < 0n ? -n : n;
}

function bigGcd(a: BigIntInput, b: BigIntInput): bigint {
  let x = bigAbs(BigInt(a));
  let y = bigAbs(BigInt(b));
  while (y !== 0n) {
    const t = x % y;
    x = y;
    y = t;
  }
  return x;
}

function bigLcm(a: BigIntInput, b: BigIntInput): bigint {
  const x = bigAbs(BigInt(a));
  const y = bigAbs(BigInt(b));
  if (x === 0n || y === 0n) return 0n;
  return (x / bigGcd(x, y)) * y;
}

function egcd(a: BigIntInput, b: BigIntInput): { gcd: bigint; x: bigint; y: bigint } {
  let oldR = BigInt(a);
  let r = BigInt(b);
  let oldS = 1n;
  let s = 0n;
  let oldT = 0n;
  let t = 1n;
  while (r !== 0n) {
    const q = oldR / r;
    [oldR, r] = [r, oldR - q * r];
    [oldS, s] = [s, oldS - q * s];
    [oldT, t] = [t, oldT - q * t];
  }
  if (oldR < 0n) return { gcd: -oldR, x: -oldS, y: -oldT };
  return { gcd: oldR, x: oldS, y: oldT };
}

function modPow(base: BigIntInput, exp: BigIntInput, mod: BigIntInput): bigint {
  let b = ((BigInt(base) % BigInt(mod)) + BigInt(mod)) % BigInt(mod);
  let e = BigInt(exp);
  const m = BigInt(mod);
  if (m === 1n) return 0n;
  if (e < 0n) {
    b = modInv(b, m);
    e = -e;
  }
  let res = 1n;
  while (e > 0n) {
    if (e & 1n) res = (res * b) % m;
    b = (b * b) % m;
    e >>= 1n;
  }
  return res;
}

function modInv(a: BigIntInput, m: BigIntInput): bigint {
  const { gcd, x } = egcd(a, m);
  if (gcd !== 1n) throw new Error('Modular inverse does not exist');
  const mod = BigInt(m);
  return ((x % mod) + mod) % mod;
}

function isPrime(n: BigIntInput): boolean {
  const value = BigInt(n);
  if (value < 2n) return false;
  const small = [2n, 3n, 5n, 7n, 11n, 13n, 17n, 19n, 23n, 29n, 31n, 37n];
  for (const p of small) {
    if (value === p) return true;
    if (value % p === 0n) return false;
  }
  let d = value - 1n;
  let s = 0n;
  while ((d & 1n) === 0n) {
    d >>= 1n;
    s++;
  }
  for (const a of small) {
    if (a >= value) continue;
    let x = modPow(a, d, value);
    if (x === 1n || x === value - 1n) continue;
    let composite = true;
    for (let r = 1n; r < s; r++) {
      x = (x * x) % value;
      if (x === value - 1n) {
        composite = false;
        break;
      }
    }
    if (composite) return false;
  }
  return true;
}

function pollardRho(n: bigint): bigint {
  if ((n & 1n) === 0n) return 2n;
  for (let c = 1n; c < 64n; c++) {
    let x = 2n;
    let y = 2n;
    let d = 1n;
    const f = (v: bigint): bigint => (v * v + c) % n;
    let iter = 0;
    while (d === 1n && iter++ < 50000) {
      x = f(x);
      y = f(f(y));
      d = bigGcd(x > y ? x - y : y - x, n);
    }
    if (d > 1n && d < n) return d;
  }
  return n;
}

function primeFactors(n: BigIntInput): Array<[bigint, number]> {
  let value = bigAbs(BigInt(n));
  if (value < 2n) return [];
  const factors = new Map<bigint, number>();
  const add = (p: bigint): void => {
    factors.set(p, (factors.get(p) || 0) + 1);
  };
  for (let p = 2n; p * p <= value && p <= 1000n; p += p === 2n ? 1n : 2n) {
    while (value % p === 0n) {
      add(p);
      value /= p;
    }
  }
  const stack: bigint[] = value > 1n ? [value] : [];
  while (stack.length) {
    const cur = stack.pop()!;
    if (cur <= 1n) continue;
    if (isPrime(cur)) {
      add(cur);
      continue;
    }
    const d = pollardRho(cur);
    if (d === cur) {
      add(cur);
    } else {
      stack.push(d, cur / d);
    }
  }
  return [...factors.entries()].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
}

function eulerPhi(n: BigIntInput): bigint {
  const value = BigInt(n);
  if (value <= 0n) throw new Error('eulerPhi requires a positive integer');
  let result = value;
  for (const [p] of primeFactors(value)) {
    result = (result / p) * (p - 1n);
  }
  return result;
}

function factorial(n: BigIntInput): bigint {
  const k = Number(n);
  if (!Number.isInteger(k) || k < 0 || k > 5000) {
    throw new Error('factorial requires an integer between 0 and 5000');
  }
  let res = 1n;
  for (let i = 2n; i <= BigInt(k); i++) res *= i;
  return res;
}

function binomial(n: BigIntInput, k: BigIntInput): bigint {
  const ni = Number(n);
  const ki = Number(k);
  if (!Number.isInteger(ni) || !Number.isInteger(ki) || ni < 0 || ki < 0 || ki > ni) return 0n;
  const r = Math.min(ki, ni - ki);
  let res = 1n;
  for (let i = 1; i <= r; i++) {
    res = (res * BigInt(ni - r + i)) / BigInt(i);
  }
  return res;
}

function fibonacci(n: BigIntInput): bigint {
  const k = Number(n);
  if (!Number.isInteger(k) || k < 0 || k > 20000) {
    throw new Error('fibonacci requires an integer between 0 and 20000');
  }
  const fastDouble = (m: number): [bigint, bigint] => {
    if (m === 0) return [0n, 1n];
    const [a, b] = fastDouble(m >> 1);
    const c = a * (2n * b - a);
    const d = a * a + b * b;
    return (m & 1) === 0 ? [c, d] : [d, c + d];
  };
  return fastDouble(k)[0];
}

function crt(
  remainders: BigIntInput[],
  moduli: BigIntInput[],
): { remainder: bigint; modulus: bigint } {
  if (
    !Array.isArray(remainders) ||
    !Array.isArray(moduli) ||
    remainders.length !== moduli.length ||
    !remainders.length
  ) {
    throw new Error('crt requires equal-length non-empty arrays');
  }
  let r0 = BigInt(remainders[0]);
  let m0 = BigInt(moduli[0]);
  for (let i = 1; i < remainders.length; i++) {
    const r1 = BigInt(remainders[i]);
    const m1 = BigInt(moduli[i]);
    const { gcd, x } = egcd(m0, m1);
    if ((r1 - r0) % gcd !== 0n) throw new Error('No solution to congruence system');
    const lcm = (m0 / gcd) * m1;
    const step = (((r1 - r0) / gcd) * x) % (m1 / gcd);
    r0 = (((r0 + m0 * step) % lcm) + lcm) % lcm;
    m0 = lcm;
  }
  return { remainder: ((r0 % m0) + m0) % m0, modulus: m0 };
}

function integerSqrt(n: BigIntInput): bigint | null {
  const value = BigInt(n);
  if (value < 0n) return null;
  if (value < 2n) return value;
  let x = value;
  let y = (x + 1n) >> 1n;
  while (y < x) {
    x = y;
    y = (x + value / x) >> 1n;
  }
  return x * x === value ? x : null;
}

class Rational {
  static ZERO: Rational;
  static ONE: Rational;
  static NEG_ONE: Rational;
  n: bigint;
  d: bigint;

  constructor(num: RationalCoercible, den: RationalCoercible = 1n) {
    let n = BigInt(num);
    let d = BigInt(den);
    if (d === 0n) throw new Error('Division by zero');
    if (d < 0n) {
      n = -n;
      d = -d;
    }
    if (n === 0n) {
      this.n = 0n;
      this.d = 1n;
      return;
    }
    const g = bigGcd(n, d);
    this.n = n / g;
    this.d = d / g;
  }
  static from(value: unknown): Rational {
    if (value instanceof Rational) return value;
    if (typeof value === 'bigint') return new Rational(value, 1n);
    if (typeof value === 'number') {
      if (!Number.isFinite(value)) throw new Error('Non-finite number');
      if (Number.isInteger(value) && Number.isSafeInteger(value)) {
        return new Rational(BigInt(value), 1n);
      }
      return Rational.fromDecimalString(String(value));
    }
    if (typeof value === 'string') return Rational.fromDecimalString(value);
    throw new Error('Cannot convert value to Rational');
  }
  static fromDecimalString(raw: unknown): Rational {
    const s = String(raw).trim();
    if (/^[+-]?\d+\/\d+$/.test(s)) {
      const [a, b] = s.split('/');
      return new Rational(BigInt(a), BigInt(b));
    }
    const m = /^([+-]?)(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(s);
    if (!m) throw new Error(`Invalid numeric literal: ${raw}`);
    const sign = m[1] === '-' ? -1n : 1n;
    const intPart = m[2];
    const fracPart = m[3] || '';
    const exp = m[4] ? parseInt(m[4], 10) : 0;
    const digits = BigInt(intPart + fracPart);
    const shift = exp - fracPart.length;
    if (shift >= 0) {
      return new Rational(sign * digits * 10n ** BigInt(shift), 1n);
    }
    return new Rational(sign * digits, 10n ** BigInt(-shift));
  }
  isZero(): boolean {
    return this.n === 0n;
  }
  isOne(): boolean {
    return this.n === 1n && this.d === 1n;
  }
  isNegOne(): boolean {
    return this.n === -1n && this.d === 1n;
  }
  isInt(): boolean {
    return this.d === 1n;
  }
  isNeg(): boolean {
    return this.n < 0n;
  }
  neg(): Rational {
    return new Rational(-this.n, this.d);
  }
  abs(): Rational {
    return this.n < 0n ? this.neg() : this;
  }
  inv(): Rational {
    return new Rational(this.d, this.n);
  }
  add(other: RationalInput): Rational {
    const o = Rational.from(other);
    return new Rational(this.n * o.d + o.n * this.d, this.d * o.d);
  }
  sub(other: RationalInput): Rational {
    const o = Rational.from(other);
    return new Rational(this.n * o.d - o.n * this.d, this.d * o.d);
  }
  mul(other: RationalInput): Rational {
    const o = Rational.from(other);
    return new Rational(this.n * o.n, this.d * o.d);
  }
  div(other: RationalInput): Rational {
    const o = Rational.from(other);
    if (o.isZero()) throw new Error('Division by zero');
    return new Rational(this.n * o.d, this.d * o.n);
  }
  powInt(exp: number | bigint): Rational {
    const k = Number(exp);
    if (!Number.isInteger(k)) throw new Error('Expected integer exponent');
    if (k === 0) return Rational.ONE;
    if (k < 0) {
      if (this.isZero()) throw new Error('Division by zero');
      return new Rational(this.d ** BigInt(-k), this.n ** BigInt(-k));
    }
    return new Rational(this.n ** BigInt(k), this.d ** BigInt(k));
  }
  cmp(other: RationalInput): number {
    const o = Rational.from(other);
    const lhs = this.n * o.d;
    const rhs = o.n * this.d;
    return lhs < rhs ? -1 : lhs > rhs ? 1 : 0;
  }
  equals(other: RationalInput): boolean {
    return this.cmp(other) === 0;
  }
  toNumber(): number {
    if (this.d === 1n) return Number(this.n);
    // Avoid overflow when n and d are huge BigInts
    const ns = this.n.toString();
    const ds = this.d.toString();
    if (ns.length < 300 && ds.length < 300) {
      return Number(this.n) / Number(this.d);
    }
    const shift = 16;
    const scaled = (this.n * 10n ** BigInt(shift)) / this.d;
    return Number(scaled) / 1e16;
  }
  toString(): string {
    return this.d === 1n ? this.n.toString() : `${this.n}/${this.d}`;
  }
  toLatex(): string {
    if (this.d === 1n) return this.n.toString();
    if (this.n < 0n) return `-\\frac{${(-this.n).toString()}}{${this.d.toString()}}`;
    return `\\frac{${this.n.toString()}}{${this.d.toString()}}`;
  }
}

Rational.ZERO = new Rational(0n, 1n);
Rational.ONE = new Rational(1n, 1n);
Rational.NEG_ONE = new Rational(-1n, 1n);

class Complex {
  re: number;
  im: number;

  constructor(re?: unknown, im?: unknown) {
    this.re = re === undefined || re === null ? 0 : Number(re);
    this.im = im === undefined || im === null ? 0 : Number(im);
  }
  static from(v: unknown): Complex {
    if (v instanceof Complex) return v;
    if (v instanceof Rational) return new Complex(v.toNumber(), 0);
    return new Complex(Number(v), 0);
  }
  add(o: ComplexInput): Complex {
    o = Complex.from(o);
    return new Complex(this.re + o.re, this.im + o.im);
  }
  sub(o: ComplexInput): Complex {
    o = Complex.from(o);
    return new Complex(this.re - o.re, this.im - o.im);
  }
  mul(o: ComplexInput): Complex {
    o = Complex.from(o);
    return new Complex(this.re * o.re - this.im * o.im, this.re * o.im + this.im * o.re);
  }
  div(o: ComplexInput): Complex {
    o = Complex.from(o);
    const d = o.re * o.re + o.im * o.im;
    if (d === 0) return new Complex(NaN, NaN);
    return new Complex(
      (this.re * o.re + this.im * o.im) / d,
      (this.im * o.re - this.re * o.im) / d,
    );
  }
  neg(): Complex {
    return new Complex(-this.re, -this.im);
  }
  conj(): Complex {
    return new Complex(this.re, -this.im);
  }
  abs(): number {
    return Math.hypot(this.re, this.im);
  }
  arg(): number {
    return Math.atan2(this.im, this.re);
  }
  exp(): Complex {
    const e = Math.exp(this.re);
    return new Complex(e * Math.cos(this.im), e * Math.sin(this.im));
  }
  log(): Complex {
    return new Complex(Math.log(this.abs()), this.arg());
  }
  sqrt(): Complex {
    const r = this.abs();
    const re = Math.sqrt((r + this.re) / 2);
    const im = (this.im < 0 ? -1 : 1) * Math.sqrt(Math.max(0, (r - this.re) / 2));
    return new Complex(re, im);
  }
  pow(o: ComplexInput): Complex {
    o = Complex.from(o);
    if (this.re === 0 && this.im === 0) {
      return o.re === 0 && o.im === 0 ? new Complex(1, 0) : new Complex(0, 0);
    }
    return this.log().mul(o).exp();
  }
  sin(): Complex {
    return new Complex(
      Math.sin(this.re) * Math.cosh(this.im),
      Math.cos(this.re) * Math.sinh(this.im),
    );
  }
  cos(): Complex {
    return new Complex(
      Math.cos(this.re) * Math.cosh(this.im),
      -Math.sin(this.re) * Math.sinh(this.im),
    );
  }
  tan(): Complex {
    return this.sin().div(this.cos());
  }
  isReal(eps = 1e-11): boolean {
    return Math.abs(this.im) <= eps;
  }
  toString(digits = 10): string {
    const fmt = (x: number): string => {
      if (Math.abs(x) < 1e-12) return '0';
      return Number(x.toPrecision(digits)).toString();
    };
    if (this.isReal()) return fmt(this.re);
    const r = fmt(this.re);
    const i = fmt(Math.abs(this.im));
    const iPart = i === '1' ? 'i' : `${i}i`;
    if (r === '0') return this.im < 0 ? `-${iPart}` : iPart;
    return `${r} ${this.im < 0 ? '-' : '+'} ${iPart}`;
  }
}

module.exports = {
  Rational,
  Complex,
  bigAbs,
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
  integerSqrt,
};
