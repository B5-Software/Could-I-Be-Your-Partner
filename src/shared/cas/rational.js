/* SPDX-License-Identifier: GPL-3.0-or-later; Copyright (c) 2026 B5-Software */
'use strict';

function bigAbs(n) {
  return n < 0n ? -n : n;
}

function bigGcd(a, b) {
  a = bigAbs(BigInt(a));
  b = bigAbs(BigInt(b));
  while (b !== 0n) {
    const t = a % b;
    a = b;
    b = t;
  }
  return a;
}

function bigLcm(a, b) {
  a = bigAbs(BigInt(a));
  b = bigAbs(BigInt(b));
  if (a === 0n || b === 0n) return 0n;
  return (a / bigGcd(a, b)) * b;
}

function egcd(a, b) {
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

function modPow(base, exp, mod) {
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

function modInv(a, m) {
  const { gcd, x } = egcd(a, m);
  if (gcd !== 1n) throw new Error('Modular inverse does not exist');
  const mod = BigInt(m);
  return ((x % mod) + mod) % mod;
}

function isPrime(n) {
  n = BigInt(n);
  if (n < 2n) return false;
  const small = [2n, 3n, 5n, 7n, 11n, 13n, 17n, 19n, 23n, 29n, 31n, 37n];
  for (const p of small) {
    if (n === p) return true;
    if (n % p === 0n) return false;
  }
  let d = n - 1n;
  let s = 0n;
  while ((d & 1n) === 0n) {
    d >>= 1n;
    s++;
  }
  for (const a of small) {
    if (a >= n) continue;
    let x = modPow(a, d, n);
    if (x === 1n || x === n - 1n) continue;
    let composite = true;
    for (let r = 1n; r < s; r++) {
      x = (x * x) % n;
      if (x === n - 1n) {
        composite = false;
        break;
      }
    }
    if (composite) return false;
  }
  return true;
}

function pollardRho(n) {
  if ((n & 1n) === 0n) return 2n;
  for (let c = 1n; c < 64n; c++) {
    let x = 2n;
    let y = 2n;
    let d = 1n;
    const f = (v) => (v * v + c) % n;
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

function primeFactors(n) {
  n = bigAbs(BigInt(n));
  if (n < 2n) return [];
  const factors = new Map();
  const add = (p) => factors.set(p, (factors.get(p) || 0) + 1);
  for (let p = 2n; p * p <= n && p <= 1000n; p += p === 2n ? 1n : 2n) {
    while (n % p === 0n) {
      add(p);
      n /= p;
    }
  }
  const stack = n > 1n ? [n] : [];
  while (stack.length) {
    const cur = stack.pop();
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

function eulerPhi(n) {
  n = BigInt(n);
  if (n <= 0n) throw new Error('eulerPhi requires a positive integer');
  let result = n;
  for (const [p] of primeFactors(n)) {
    result = (result / p) * (p - 1n);
  }
  return result;
}

function factorial(n) {
  const k = Number(n);
  if (!Number.isInteger(k) || k < 0 || k > 5000) {
    throw new Error('factorial requires an integer between 0 and 5000');
  }
  let res = 1n;
  for (let i = 2n; i <= BigInt(k); i++) res *= i;
  return res;
}

function binomial(n, k) {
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

function fibonacci(n) {
  const k = Number(n);
  if (!Number.isInteger(k) || k < 0 || k > 20000) {
    throw new Error('fibonacci requires an integer between 0 and 20000');
  }
  const fastDouble = (m) => {
    if (m === 0) return [0n, 1n];
    const [a, b] = fastDouble(m >> 1);
    const c = a * (2n * b - a);
    const d = a * a + b * b;
    return (m & 1) === 0 ? [c, d] : [d, c + d];
  };
  return fastDouble(k)[0];
}

function crt(remainders, moduli) {
  if (!Array.isArray(remainders) || !Array.isArray(moduli) || remainders.length !== moduli.length || !remainders.length) {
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

function integerSqrt(n) {
  n = BigInt(n);
  if (n < 0n) return null;
  if (n < 2n) return n;
  let x = n;
  let y = (x + 1n) >> 1n;
  while (y < x) {
    x = y;
    y = (x + n / x) >> 1n;
  }
  return x * x === n ? x : null;
}

class Rational {
  constructor(num, den = 1n) {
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
  static from(value) {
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
  static fromDecimalString(raw) {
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
  isZero() { return this.n === 0n; }
  isOne() { return this.n === 1n && this.d === 1n; }
  isNegOne() { return this.n === -1n && this.d === 1n; }
  isInt() { return this.d === 1n; }
  isNeg() { return this.n < 0n; }
  neg() { return new Rational(-this.n, this.d); }
  abs() { return this.n < 0n ? this.neg() : this; }
  inv() { return new Rational(this.d, this.n); }
  add(other) {
    const o = Rational.from(other);
    return new Rational(this.n * o.d + o.n * this.d, this.d * o.d);
  }
  sub(other) {
    const o = Rational.from(other);
    return new Rational(this.n * o.d - o.n * this.d, this.d * o.d);
  }
  mul(other) {
    const o = Rational.from(other);
    return new Rational(this.n * o.n, this.d * o.d);
  }
  div(other) {
    const o = Rational.from(other);
    if (o.isZero()) throw new Error('Division by zero');
    return new Rational(this.n * o.d, this.d * o.n);
  }
  powInt(exp) {
    const k = Number(exp);
    if (!Number.isInteger(k)) throw new Error('Expected integer exponent');
    if (k === 0) return Rational.ONE;
    if (k < 0) {
      if (this.isZero()) throw new Error('Division by zero');
      return new Rational(this.d ** BigInt(-k), this.n ** BigInt(-k));
    }
    return new Rational(this.n ** BigInt(k), this.d ** BigInt(k));
  }
  cmp(other) {
    const o = Rational.from(other);
    const lhs = this.n * o.d;
    const rhs = o.n * this.d;
    return lhs < rhs ? -1 : lhs > rhs ? 1 : 0;
  }
  equals(other) {
    return this.cmp(other) === 0;
  }
  toNumber() {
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
  toString() {
    return this.d === 1n ? this.n.toString() : `${this.n}/${this.d}`;
  }
  toLatex() {
    if (this.d === 1n) return this.n.toString();
    if (this.n < 0n) return `-\\frac{${(-this.n).toString()}}{${this.d.toString()}}`;
    return `\\frac{${this.n.toString()}}{${this.d.toString()}}`;
  }
}

Rational.ZERO = new Rational(0n, 1n);
Rational.ONE = new Rational(1n, 1n);
Rational.NEG_ONE = new Rational(-1n, 1n);

class Complex {
  constructor(re, im = 0) {
    this.re = re === undefined || re === null ? 0 : Number(re);
    this.im = im === undefined || im === null ? 0 : Number(im);
  }
  static from(v) {
    if (v instanceof Complex) return v;
    if (v instanceof Rational) return new Complex(v.toNumber(), 0);
    return new Complex(Number(v), 0);
  }
  add(o) { o = Complex.from(o); return new Complex(this.re + o.re, this.im + o.im); }
  sub(o) { o = Complex.from(o); return new Complex(this.re - o.re, this.im - o.im); }
  mul(o) {
    o = Complex.from(o);
    return new Complex(this.re * o.re - this.im * o.im, this.re * o.im + this.im * o.re);
  }
  div(o) {
    o = Complex.from(o);
    const d = o.re * o.re + o.im * o.im;
    if (d === 0) return new Complex(NaN, NaN);
    return new Complex((this.re * o.re + this.im * o.im) / d, (this.im * o.re - this.re * o.im) / d);
  }
  neg() { return new Complex(-this.re, -this.im); }
  conj() { return new Complex(this.re, -this.im); }
  abs() { return Math.hypot(this.re, this.im); }
  arg() { return Math.atan2(this.im, this.re); }
  exp() {
    const e = Math.exp(this.re);
    return new Complex(e * Math.cos(this.im), e * Math.sin(this.im));
  }
  log() {
    return new Complex(Math.log(this.abs()), this.arg());
  }
  sqrt() {
    const r = this.abs();
    const re = Math.sqrt((r + this.re) / 2);
    const im = (this.im < 0 ? -1 : 1) * Math.sqrt(Math.max(0, (r - this.re) / 2));
    return new Complex(re, im);
  }
  pow(o) {
    o = Complex.from(o);
    if (this.re === 0 && this.im === 0) {
      return o.re === 0 && o.im === 0 ? new Complex(1, 0) : new Complex(0, 0);
    }
    return this.log().mul(o).exp();
  }
  sin() {
    return new Complex(Math.sin(this.re) * Math.cosh(this.im), Math.cos(this.re) * Math.sinh(this.im));
  }
  cos() {
    return new Complex(Math.cos(this.re) * Math.cosh(this.im), -Math.sin(this.re) * Math.sinh(this.im));
  }
  tan() { return this.sin().div(this.cos()); }
  isReal(eps = 1e-11) { return Math.abs(this.im) <= eps; }
  toString(digits = 10) {
    const fmt = (x) => {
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
