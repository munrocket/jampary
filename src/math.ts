/**
 * Optional transcendental module for JAMPARY.
 *
 * Same conventions as core arithmetic:
 *   sin(a)           allocates
 *   sin(a, out)      dest last, writes out
 *
 * Core `jampary` does not import this file.
 *
 * Loading this module installs `Real.Pi(spec)`, `Real.E(spec)`, and `Real.Ln2(spec)`.
 */
import { F64, scalePow2, asSafeIntFromNumber } from './f64';
import { F64x2 } from './f64x2';
import { F64x3 } from './f64x3';
import { F64x4 } from './f64x4';
import {
  Fixed, shiftBig, binToNumber, shiftRightRoundHalfEven, divRoundHalfEven, bitLength,
} from './fixed';
import { Real, RealConstructor, RealSpec } from './jampary';

function mixedBackends(op: string): never {
  throw new TypeError(`${op}: mixed backends`);
}


type float = number;
type int = number;

interface RealOps<T> {
  alloc(): T;
  copy(src: T, dst: T): void;
  setNumber(dst: T, n: float): void;
  toNumber(x: T): float;
  add(a: T, b: T, out: T): void;
  sub(a: T, b: T, out: T): void;
  mul(a: T, b: T, out: T): void;
  div(a: T, b: T, out: T): void;
  sqr(a: T, out: T): void;
  mulNumber(a: T, f: float, out: T): void;
  divNumber(a: T, f: float, out: T): void;
  abs(a: T, out: T): void;
  neg(a: T, out: T): void;
  cmp(a: T, b: T): int;
  isZero(a: T): boolean;
  isNeg(a: T): boolean;
  isFinite(a: T): boolean;
  isNaN(a: T): boolean;
  mulPow2(a: T, k: int, out: T): void;
  log2(): T;
  pi(): T;
  one(): T;
  precisionBits(x: T): int;
  setNaN(out: T): void;
  setInf(out: T, sign: int): void;
  /** Round to nearest integer; used for argument reduction. */
  roundToInt(x: T): float;
  /** True when `x` is an integer that fits in a JS safe integer. */
  asSafeInt(x: T): int | null;
  onNegativeLog(): void;
  onNegativePow(): void;
}

const LN2 = 0.6931471805599453;
const INV_LN2 = Math.LOG2E;
const PI = 3.141592653589793;
const INV_HALF_PI = 2.0 / Math.PI;

interface OpsCache<T> {
  bits: int;
  expS: int;
  expInvF: T[];       // 1/k! for k = 1..K_exp
  cosS: int;
  cosInvEven: T[];    // 1/(2k)! for k = 1..K_cos
  sinM: int;
  invPow3: T;         // 1 / 3^sinM
  sinInvOdd: T[];     // 1/(2k+1)! for k = 0..K_sin
  halfPi: T;
  quarterPi: T;
  twoThirds: T;
  // Reusable scratch registers per ops tier (avoids per-call allocations).
  t0: T; t1: T; t2: T; t3: T; t4: T;
}

const _opsCache = new WeakMap<RealOps<any>, OpsCache<any>>();

function getOpsCache<T>(ops: RealOps<T>, X: T): OpsCache<T> {
  let c = _opsCache.get(ops) as OpsCache<T> | undefined;
  if (c !== undefined) return c;
  const bits = ops.precisionBits(X);
  const one = ops.one();

  // exp(u) - 1 = u * sum_{k=1}^K u^{k-1} / k!  with |u| <= ln2 / 2^(expS+1)
  const expS = bits <= 106 ? 6 : 8;
  const expMinBits = expS + 1;
  const expInvF: T[] = [];
  const kTmp = ops.alloc();
  let cur = ops.alloc();
  ops.copy(one, cur);
  let logFact = 0;
  for (let k = 1; ; k++) {
    if (k > 1) {
      ops.setNumber(kTmp, k);
      ops.div(cur, kTmp, cur);
      logFact += Math.log2(k);
    }
    const entry = ops.alloc();
    ops.copy(cur, entry);
    expInvF.push(entry);
    if (k * expMinBits + logFact >= bits + 12) break;
  }

  // 1 - cos(u) = u^2 * sum_{k=1}^K (-u^2)^{k-1} / (2k)!  with |u| <= (pi/4) / 2^cosS
  const cosS = bits <= 106 ? 5 : 6;
  const cosMinBits = 2 * cosS;
  const cosInvEven: T[] = [];
  ops.copy(one, cur);
  logFact = 0;
  for (let k = 1; ; k++) {
    ops.setNumber(kTmp, (2 * k - 1) * (2 * k));
    ops.div(cur, kTmp, cur);
    logFact += Math.log2((2 * k - 1) * (2 * k));
    const entry = ops.alloc();
    ops.copy(cur, entry);
    cosInvEven.push(entry);
    if (k * cosMinBits + logFact >= bits + 12) break;
  }

  // sin(u) = u * sum_{k=0}^K (-u^2)^k / (2k+1)!  with |u| <= (pi/4) / 3^sinM
  const sinM = bits <= 106 ? 3 : 4;
  const pow3 = Math.pow(3, sinM);
  const invPow3 = ops.alloc();
  ops.setNumber(kTmp, pow3);
  ops.div(one, kTmp, invPow3);
  const sinMinBits = Math.floor(sinM * 3.1699); // log2(9^sinM)
  const sinInvOdd: T[] = [];
  ops.copy(one, cur);
  logFact = 0;
  for (let k = 0; ; k++) {
    if (k > 0) {
      ops.setNumber(kTmp, (2 * k) * (2 * k + 1));
      ops.div(cur, kTmp, cur);
      logFact += Math.log2((2 * k) * (2 * k + 1));
    }
    const entry = ops.alloc();
    ops.copy(cur, entry);
    sinInvOdd.push(entry);
    if (k * sinMinBits + logFact >= bits + 12) break;
  }

  const halfPi = ops.alloc();
  ops.mulPow2(ops.pi(), -1, halfPi);
  const quarterPi = ops.alloc();
  ops.mulPow2(ops.pi(), -2, quarterPi);

  const twoThirds = ops.alloc();
  ops.setNumber(kTmp, 3);
  ops.div(one, kTmp, twoThirds);
  ops.mulPow2(twoThirds, 1, twoThirds);

  c = {
    bits,
    expS, expInvF,
    cosS, cosInvEven,
    sinM, invPow3, sinInvOdd,
    halfPi, quarterPi, twoThirds,
    t0: ops.alloc(), t1: ops.alloc(), t2: ops.alloc(), t3: ops.alloc(), t4: ops.alloc(),
  };
  _opsCache.set(ops, c);
  return c;
}

function copyIfNeeded<T>(ops: RealOps<T>, src: T, dst: T): void {
  if (src !== dst) ops.copy(src, dst);
}

/** exp(x) via range reduction `x = n ln2 + r`, halving `u = r * 2^-s`, zero-div Horner `expm1`, and `s` doublings `y <- 2y + y^2`. */
function realExp<T>(ops: RealOps<T>, X: T, out: T): void {
  if (ops.isNaN(X)) { ops.setNaN(out); return; }
  if (!ops.isFinite(X)) {
    if (ops.isNeg(X)) ops.setNumber(out, 0);
    else ops.setInf(out, 1);
    return;
  }
  if (ops.isZero(X)) { ops.copy(ops.one(), out); return; }

  const xf = ops.toNumber(X);
  if (xf > 710.0) { ops.setInf(out, 1); return; }
  if (xf < -750.0) { ops.setNumber(out, 0); return; }

  const c = getOpsCache(ops, X);
  const r = c.t0;
  const u = c.t1;
  const sum = c.t2;
  const tmp = c.t3;

  const n = Math.round(xf * INV_LN2);
  if (n !== 0) {
    ops.mulNumber(ops.log2(), n, tmp);
    ops.sub(X, tmp, r);
  } else {
    ops.copy(X, r);
  }

  // Halve r by expS bits so |u| <= 2^-(expS+1), evaluate y = expm1(u) via zero-div Horner.
  const s = c.expS;
  ops.mulPow2(r, -s, u);
  const invF = c.expInvF;
  const K = invF.length - 1;
  ops.copy(invF[K], sum);
  for (let k = K - 1; k >= 0; k--) {
    ops.mul(sum, u, sum);
    ops.add(sum, invF[k], sum);
  }
  ops.mul(sum, u, sum); // sum = expm1(u)

  // Double s times: expm1(2t) = 2*y + y^2 (preserves all bits without 1+y cancellation).
  for (let i = 0; i < s; i++) {
    ops.sqr(sum, tmp);
    ops.mulPow2(sum, 1, sum);
    ops.add(sum, tmp, sum);
  }
  ops.add(sum, ops.one(), sum);
  ops.mulPow2(sum, n, out);
}

/** Natural log via 53-bit seed + quintic Halley `r = (x - e^y)/(x + e^y)`, `y += 2r + (2/3)r^3`. */
function realLog<T>(ops: RealOps<T>, X: T, out: T): void {
  if (ops.isNaN(X)) { ops.setNaN(out); return; }
  if (ops.isZero(X) || ops.isNeg(X)) {
    ops.onNegativeLog();
    if (ops.isZero(X)) ops.setInf(out, -1);
    else ops.setNaN(out);
    return;
  }
  if (!ops.isFinite(X)) { ops.setInf(out, 1); return; }

  const c = getOpsCache(ops, X);
  // Keep own locals because realExp uses c.t0..c.t3.
  const xCopy = ops.alloc();
  ops.copy(X, xCopy);
  const y = ops.alloc();
  const ey = ops.alloc();
  const num = ops.alloc();
  const den = ops.alloc();
  const r = ops.alloc();
  const r2 = ops.alloc();

  const xf = ops.toNumber(xCopy);
  let seed: float;
  if (Math.abs(xf - 1.0) < 1e-6) {
    // Preserve full 53 significant bits near x = 1.
    ops.sub(xCopy, ops.one(), num);
    seed = Math.log1p(ops.toNumber(num));
  } else {
    seed = Math.log(xf);
  }
  ops.setNumber(y, Number.isFinite(seed) ? seed : 0.0);

  // Quintic step: 52 bits -> ~260 bits in 1 step (covers F64x2/F64x3/F64x4 in a single exp!).
  const maxSteps = c.bits <= 240 ? 2 : Math.ceil(Math.log(c.bits / 50) / Math.log(5)) + 1;
  for (let i = 0; i < maxSteps; i++) {
    realExp(ops, y, ey);
    ops.sub(xCopy, ey, num);
    ops.add(xCopy, ey, den);
    ops.div(num, den, r);
    const rf = Math.abs(ops.toNumber(r));
    // y += 2*r + (2/3)*r^3
    ops.mulPow2(r, 1, num);
    if (rf > 1e-22) {
      ops.sqr(r, r2);
      ops.mul(r2, r, r2);
      ops.mul(r2, c.twoThirds, r2);
      ops.add(num, r2, num);
    }
    ops.add(y, num, y);
    // If |r| < 2^-50 on step 0, quintic residual is < 2^-250 > 212 bits: done!
    if (c.bits <= 220 && rf < 1e-14) break;
    if (rf === 0.0) break;
  }
  ops.copy(y, out);
}

function integerPow<T>(ops: RealOps<T>, base: T, exp: int, out: T): void {
  let n = exp;
  const result = ops.alloc();
  const b = ops.alloc();
  ops.copy(ops.one(), result);
  ops.copy(base, b);
  if (n < 0) n = -n;
  while (n > 0) {
    if (n & 1) ops.mul(result, b, result);
    n = Math.floor(n / 2);
    if (n > 0) ops.sqr(b, b);
  }
  if (exp < 0) ops.div(ops.one(), result, out);
  else ops.copy(result, out);
}

/** x^y. Integer exponents use binary powering; otherwise `exp(y log x)`. */
function realPow<T>(ops: RealOps<T>, X: T, Y: T, out: T): void {
  if (ops.isNaN(X) || ops.isNaN(Y)) { ops.setNaN(out); return; }
  if (ops.isZero(Y)) { ops.copy(ops.one(), out); return; }
  if (ops.isZero(X)) {
    if (ops.isNeg(Y)) ops.setInf(out, 1);
    else ops.setNumber(out, 0);
    return;
  }

  const yInt = ops.asSafeInt(Y);
  if (yInt !== null) {
    integerPow(ops, X, yInt, out);
    return;
  }

  if (ops.isNeg(X)) {
    ops.onNegativePow();
    ops.setNaN(out);
    return;
  }

  const lg = ops.alloc();
  const prod = ops.alloc();
  realLog(ops, X, lg);
  ops.mul(Y, lg, prod);
  realExp(ops, prod, out);
}

function evalCosReduced<T>(ops: RealOps<T>, c: OpsCache<T>, r: T, out: T): void {
  const u = c.t1;
  const u2 = c.t2;
  const v = c.t3;
  const tmp = c.t4;

  // Halve by cosS bits, evaluate v = 1 - cos(u) = u^2 * sum_{k=1}^K (-u^2)^{k-1}/(2k)!.
  ops.mulPow2(r, -c.cosS, u);
  ops.sqr(u, u2);
  const invE = c.cosInvEven;
  const K = invE.length - 1;
  ops.copy(invE[K], v);
  for (let k = K - 1; k >= 0; k--) {
    ops.mul(v, u2, v);
    ops.sub(invE[k], v, v);
  }
  ops.mul(v, u2, v); // v = 1 - cos(u)

  // Double cosS times: v(2t) = 4v - 2v^2.
  for (let i = 0; i < c.cosS; i++) {
    ops.sqr(v, tmp);
    ops.mulPow2(tmp, 1, tmp);
    ops.mulPow2(v, 2, v);
    ops.sub(v, tmp, v);
  }
  ops.sub(ops.one(), v, out);
}

function evalSinReduced<T>(ops: RealOps<T>, c: OpsCache<T>, r: T, out: T): void {
  const u = c.t1;
  const u2 = c.t2;
  const s = c.t3;
  const tmp = c.t4;

  // Divide by 3^sinM, evaluate sin(u) = u * sum_{k=0}^K (-u^2)^k/(2k+1)!.
  ops.mul(r, c.invPow3, u);
  ops.sqr(u, u2);
  const invO = c.sinInvOdd;
  const K = invO.length - 1;
  ops.copy(invO[K], s);
  for (let k = K - 1; k >= 0; k--) {
    ops.mul(s, u2, s);
    ops.sub(invO[k], s, s);
  }
  ops.mul(s, u, s);

  // Triple sinM times: sin(3t) = 3s - 4s^3.
  for (let i = 0; i < c.sinM; i++) {
    ops.sqr(s, tmp);
    ops.mul(tmp, s, tmp);
    ops.mulPow2(tmp, 2, tmp);
    ops.mulNumber(s, 3.0, s);
    ops.sub(s, tmp, s);
  }
  ops.copy(s, out);
}

function trigCore<T>(ops: RealOps<T>, X: T, out: T, wantCos: boolean): void {
  if (ops.isNaN(X) || !ops.isFinite(X)) { ops.setNaN(out); return; }
  if (ops.isZero(X)) {
    if (wantCos) ops.copy(ops.one(), out);
    else ops.setNumber(out, 0);
    return;
  }

  const c = getOpsCache(ops, X);
  const r = c.t0;
  const tmp = c.t4;

  // Reduce modulo pi/2: x = q*(pi/2) + r with |r| <= pi/4.
  const xf = ops.toNumber(X);
  let q: float;
  if (Math.abs(xf) < 1e13) {
    q = Math.round(xf * INV_HALF_PI);
  } else {
    ops.div(X, c.halfPi, tmp);
    q = ops.roundToInt(tmp);
  }
  if (q !== 0) {
    ops.mulNumber(c.halfPi, q, tmp);
    ops.sub(X, tmp, r);
  } else {
    ops.copy(X, r);
  }
  // Fine adjustment in case xf rounding landed just outside [-pi/4, pi/4].
  while (ops.cmp(r, c.quarterPi) > 0) { ops.sub(r, c.halfPi, r); q += 1; }
  ops.neg(c.quarterPi, tmp);
  while (ops.cmp(r, tmp) < 0) { ops.add(r, c.halfPi, r); q -= 1; }

  const quad = ((q % 4) + 4) & 3;
  const eff = wantCos ? ((quad + 1) & 3) : quad;
  if ((eff & 1) !== 0) {
    evalCosReduced(ops, c, r, out);
  } else {
    evalSinReduced(ops, c, r, out);
  }
  if ((eff & 2) !== 0) ops.neg(out, out);
}

function realSin<T>(ops: RealOps<T>, X: T, out: T): void {
  trigCore(ops, X, out, false);
}

function realCos<T>(ops: RealOps<T>, X: T, out: T): void {
  trigCore(ops, X, out, true);
}
type RealLike = F64 | F64x2 | F64x3 | F64x4 | Fixed;

function asReal(x: Real): RealLike {
  return x as RealLike;
}

/** Shape checks so this module works with values created by the core bundle. */
function isFixed(x: RealLike): x is Fixed {
  return (x as Fixed).bn !== undefined && typeof (x as Fixed).bits === 'number';
}
function isF64x4(x: RealLike): x is F64x4 {
  return typeof (x as F64x4).x3 === 'number';
}
function isF64x3(x: RealLike): x is F64x3 {
  return typeof (x as F64x3).x2 === 'number' && typeof (x as F64x4).x3 !== 'number';
}
function isF64x2(x: RealLike): x is F64x2 {
  return typeof (x as F64x2).hi === 'number' && typeof (x as F64x2).lo === 'number';
}
function isF64(x: RealLike): x is F64 {
  return typeof (x as F64).x === 'number' && typeof (x as F64x2).hi !== 'number' && typeof (x as F64x3).x0 !== 'number' && !isFixed(x);
}

function backendKey(x: RealLike): string {
  if (isFixed(x)) return 'fixed:' + (x as Fixed).bits;
  if (isF64x4(x)) return 'f64x4';
  if (isF64x3(x)) return 'f64x3';
  if (isF64x2(x)) return 'f64x2';
  if (isF64(x)) return 'f64';
  throw new TypeError('expected a Real value');
}

const doubleOps: RealOps<F64x2> = {
  alloc: () => new F64x2(),
  copy: (src, dst) => { dst.copy(src); },
  setNumber: (dst, n) => { dst.set(n, 0.0); },
  toNumber: (x) => x.hi + x.lo,
  add: F64x2.add, sub: F64x2.sub, mul: F64x2.mul, div: F64x2.div,
  sqr: F64x2.sqr, mulNumber: F64x2.mulNumber, divNumber: F64x2.divNumber,
  abs: F64x2.abs, neg: F64x2.neg, cmp: F64x2.cmp, isZero: F64x2.isZero,
  isNeg: (x) => x.hi < 0.0 || (x.hi === 0.0 && x.lo < 0.0),
  isFinite: (x) => Number.isFinite(x.hi),
  isNaN: (x) => Number.isNaN(x.hi),
  mulPow2: (a, k, out) => { out.hi = scalePow2(a.hi, k); out.lo = scalePow2(a.lo, k); },
  log2: () => F64x2.Log2,
  pi: () => F64x2.Pi,
  one: () => F64x2.One,
  precisionBits: () => 106,
  setNaN: (out) => { out.set(NaN, NaN); },
  setInf: (out, sign) => { const v = sign < 0 ? -Infinity : Infinity; out.set(v, 0.0); },
  roundToInt: (x) => Math.round(x.hi + x.lo),
  asSafeInt: (x) => {
    const n = asSafeIntFromNumber(Math.round(x.hi + x.lo));
    if (n === null) return null;
    return F64x2.cmp(x, F64x2.fromNumber(n)) === 0 ? n : null;
  },
  onNegativeLog: () => {},
  onNegativePow: () => {},
};

const tripleOps: RealOps<F64x3> = {
  alloc: () => new F64x3(),
  copy: (src, dst) => { dst.copy(src); },
  setNumber: (dst, n) => { dst.set(n, 0.0, 0.0); },
  toNumber: (x) => x.x0,
  add: F64x3.add, sub: F64x3.sub, mul: F64x3.mul, div: F64x3.div,
  sqr: F64x3.sqr, mulNumber: F64x3.mulNumber, divNumber: F64x3.divNumber,
  abs: F64x3.abs, neg: F64x3.neg, cmp: F64x3.cmp, isZero: F64x3.isZero,
  isNeg: (x) => x.x0 < 0.0,
  isFinite: (x) => Number.isFinite(x.x0),
  isNaN: (x) => Number.isNaN(x.x0),
  mulPow2: (a, k, out) => {
    out.x0 = scalePow2(a.x0, k); out.x1 = scalePow2(a.x1, k); out.x2 = scalePow2(a.x2, k);
  },
  log2: () => F64x3.Log2,
  pi: () => F64x3.Pi,
  one: () => F64x3.One,
  precisionBits: () => 159,
  setNaN: (out) => { out.set(NaN, NaN, NaN); },
  setInf: (out, sign) => { out.set(sign < 0 ? -Infinity : Infinity, 0.0, 0.0); },
  roundToInt: (x) => Math.round(x.x0),
  asSafeInt: (x) => {
    const n = asSafeIntFromNumber(Math.round(x.x0));
    if (n === null) return null;
    return F64x3.cmp(x, F64x3.fromNumber(n)) === 0 ? n : null;
  },
  onNegativeLog: () => {},
  onNegativePow: () => {},
};

const quadOps: RealOps<F64x4> = {
  alloc: () => new F64x4(),
  copy: (src, dst) => { dst.copy(src); },
  setNumber: (dst, n) => { dst.set(n, 0.0, 0.0, 0.0); },
  toNumber: (x) => x.x0,
  add: F64x4.add, sub: F64x4.sub, mul: F64x4.mul, div: F64x4.div,
  sqr: F64x4.sqr, mulNumber: F64x4.mulNumber, divNumber: F64x4.divNumber,
  abs: F64x4.abs, neg: F64x4.neg, cmp: F64x4.cmp, isZero: F64x4.isZero,
  isNeg: (x) => x.x0 < 0.0,
  isFinite: (x) => Number.isFinite(x.x0),
  isNaN: (x) => Number.isNaN(x.x0),
  mulPow2: (a, k, out) => {
    out.x0 = scalePow2(a.x0, k); out.x1 = scalePow2(a.x1, k);
    out.x2 = scalePow2(a.x2, k); out.x3 = scalePow2(a.x3, k);
  },
  log2: () => F64x4.Log2,
  pi: () => F64x4.Pi,
  one: () => F64x4.One,
  precisionBits: () => 212,
  setNaN: (out) => { out.set(NaN, NaN, NaN, NaN); },
  setInf: (out, sign) => { out.set(sign < 0 ? -Infinity : Infinity, 0.0, 0.0, 0.0); },
  roundToInt: (x) => Math.round(x.x0),
  asSafeInt: (x) => {
    const n = asSafeIntFromNumber(Math.round(x.x0));
    if (n === null) return null;
    return F64x4.cmp(x, F64x4.fromNumber(n)) === 0 ? n : null;
  },
  onNegativeLog: () => {},
  onNegativePow: () => {},
};

function assertSame(a: RealLike, b: RealLike, op: string): void {
  if (isFixed(a)) {
    if (!isFixed(b) || a.bits !== b.bits) mixedBackends(op);
    return;
  }
  if (backendKey(a) !== backendKey(b)) mixedBackends(op);
}

function destOf(a: RealLike, out: RealLike | undefined): RealLike {
  if (out !== undefined) return out;
  if (isF64(a)) return (a as F64).clone();
  if (isF64x2(a)) return (a as F64x2).clone();
  if (isF64x3(a)) return (a as F64x3).clone();
  if (isF64x4(a)) return (a as F64x4).clone();
  return (a as Fixed).clone();
}

function fixedExp(X: Fixed, out: Fixed): void {
  out.bn = fixedExpBn(X.bn, X.bits);
  out.bits = X.bits;
  out.sig = 0;
}

function fixedLog(X: Fixed, out: Fixed): void {
  out.bn = fixedLogBn(X.bn, X.bits);
  out.bits = X.bits;
  out.sig = 0;
}

function fixedSin(X: Fixed, out: Fixed): void {
  out.bn = fixedTrigBn(X.bn, X.bits, false);
  out.bits = X.bits;
  out.sig = 0;
}

function fixedCos(X: Fixed, out: Fixed): void {
  out.bn = fixedTrigBn(X.bn, X.bits, true);
  out.bits = X.bits;
  out.sig = 0;
}

function fixedPow(X: Fixed, Y: Fixed, out: Fixed): void {
  const outBits = X.bits;
  const bits = Math.max(X.bits, Y.bits);
  const xBn = X.bits === bits ? X.bn : (X.bn << shiftBig(bits - X.bits));
  const yBn = Y.bits === bits ? Y.bn : (Y.bn << shiftBig(bits - Y.bits));
  if (yBn === 0n) {
    out.bn = 1n << shiftBig(outBits);
    out.bits = outBits;
    out.sig = 0;
    return;
  }
  if (xBn === 0n) {
    if (yBn < 0n) throw new RangeError('pow: division by zero');
    out.bn = 0n;
    out.bits = outBits;
    out.sig = 0;
    return;
  }
  const mask = (1n << shiftBig(bits)) - 1n;
  if ((yBn & mask) === 0n) {
    const nBig = yBn >> shiftBig(bits);
    if (nBig >= -9007199254740991n && nBig <= 9007199254740991n) {
      const work = bits + 64;
      const sw = shiftBig(work);
      let n = Number(nBig);
      const negExp = n < 0;
      if (negExp) n = -n;
      let base = xBn << 64n;
      let res = 1n << sw;
      while (n > 0) {
        if (n & 1) res = (res * base) >> sw;
        n = Math.floor(n / 2);
        if (n > 0) base = (base * base) >> sw;
      }
      if (negExp) res = divRoundHalfEven(1n << shiftBig(work << 1), res);
      out.bn = shiftRightRoundHalfEven(res, work - outBits);
      out.bits = outBits;
      out.sig = 0;
      return;
    }
  }
  if (xBn < 0n) throw new RangeError('pow: negative base with non-integer exponent');
  const yAbs = yBn < 0n ? -yBn : yBn;
  const yExtra = Math.max(0, bitLength(yAbs) - bits);
  const pad = Math.max(32, yExtra + 24);
  const work = bits + pad;
  const sp = shiftBig(pad);
  const lg = fixedLogBn(xBn << sp, work);
  const prod = ((yBn << sp) * lg) >> shiftBig(work);
  const res = fixedExpBn(prod, work);
  out.bn = shiftRightRoundHalfEven(res, work - outBits);
  out.bits = outBits;
  out.sig = 0;
}

function applyUn(op: 'sin' | 'cos' | 'log' | 'exp', a: RealLike, out: RealLike): void {
  if (isF64(a)) {
    const x = (a as F64).x;
    const dst = out as F64;
    if (op === 'sin') dst.x = Math.sin(x);
    else if (op === 'cos') dst.x = Math.cos(x);
    else if (op === 'log') dst.x = Math.log(x);
    else dst.x = Math.exp(x);
    return;
  }
  if (isF64x2(a)) {
    if (op === 'sin') realSin(doubleOps, a as F64x2, out as F64x2);
    else if (op === 'cos') realCos(doubleOps, a as F64x2, out as F64x2);
    else if (op === 'log') realLog(doubleOps, a as F64x2, out as F64x2);
    else realExp(doubleOps, a as F64x2, out as F64x2);
    return;
  }
  if (isF64x3(a)) {
    if (op === 'sin') realSin(tripleOps, a as F64x3, out as F64x3);
    else if (op === 'cos') realCos(tripleOps, a as F64x3, out as F64x3);
    else if (op === 'log') realLog(tripleOps, a as F64x3, out as F64x3);
    else realExp(tripleOps, a as F64x3, out as F64x3);
    return;
  }
  if (isF64x4(a)) {
    if (op === 'sin') realSin(quadOps, a as F64x4, out as F64x4);
    else if (op === 'cos') realCos(quadOps, a as F64x4, out as F64x4);
    else if (op === 'log') realLog(quadOps, a as F64x4, out as F64x4);
    else realExp(quadOps, a as F64x4, out as F64x4);
    return;
  }
  const x = a as Fixed;
  const dst = out as Fixed;
  if (op === 'sin') fixedSin(x, dst);
  else if (op === 'cos') fixedCos(x, dst);
  else if (op === 'log') fixedLog(x, dst);
  else fixedExp(x, dst);
}

/** Allocate `sin(a)`, or write into `out` when provided. */
export function sin(a: Real, out?: Real): Real {
  const src = asReal(a);
  const dst = destOf(src, out !== undefined ? asReal(out) : undefined);
  assertSame(src, dst, 'sin');
  applyUn('sin', src, dst);
  return dst;
}

/** Allocate `cos(a)`, or write into `out` when provided. */
export function cos(a: Real, out?: Real): Real {
  const src = asReal(a);
  const dst = destOf(src, out !== undefined ? asReal(out) : undefined);
  assertSame(src, dst, 'cos');
  applyUn('cos', src, dst);
  return dst;
}

/** Allocate `log(a)`, or write into `out` when provided. */
export function log(a: Real, out?: Real): Real {
  const src = asReal(a);
  const dst = destOf(src, out !== undefined ? asReal(out) : undefined);
  assertSame(src, dst, 'log');
  applyUn('log', src, dst);
  return dst;
}

/** Allocate `exp(a)`, or write into `out` when provided. */
export function exp(a: Real, out?: Real): Real {
  const src = asReal(a);
  const dst = destOf(src, out !== undefined ? asReal(out) : undefined);
  assertSame(src, dst, 'exp');
  applyUn('exp', src, dst);
  return dst;
}

/** Allocate `a^b`, or write into `out` when provided. */
export function pow(a: Real, b: Real, out?: Real): Real {
  const src = asReal(a);
  const expn = asReal(b);
  const dst = destOf(src, out !== undefined ? asReal(out) : undefined);
  assertSame(src, expn, 'pow');
  assertSame(src, dst, 'pow');
  if (isF64(src)) {
    (dst as F64).x = Math.pow((src as F64).x, (expn as F64).x);
  } else if (isF64x2(src)) {
    realPow(doubleOps, src as F64x2, expn as F64x2, dst as F64x2);
  } else if (isF64x3(src)) {
    realPow(tripleOps, src as F64x3, expn as F64x3, dst as F64x3);
  } else if (isF64x4(src)) {
    realPow(quadOps, src as F64x4, expn as F64x4, dst as F64x4);
  } else {
    fixedPow(src as Fixed, expn as Fixed, dst as Fixed);
  }
  return dst;
}

// ============================================================================
// Fixed BigInt transcendental kernels (exp / log / sin / cos)
// Zero-division Horner polynomials + small nibble reduction tables cached per w.
// ============================================================================

const TRANS_CACHE_MAX: int = 16;

function cacheSet<K, V>(map: Map<K, V>, key: K, val: V): void {
  if (map.size >= TRANS_CACHE_MAX) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
  map.set(key, val);
}

const _ln2BnCache = new Map<int, bigint>();
const _piBnCache = new Map<int, bigint>();
const _halfPiBnCache = new Map<int, bigint>();

function atanInvBn(n: int, bits: int): bigint {
  const nn = BigInt(n);
  const n2 = nn * nn;
  let term = (1n << shiftBig(bits)) / nn;
  let sum = term;
  let k = 1n;
  while (true) {
    term = term / n2;
    if (term === 0n) break;
    const q = term / (2n * k + 1n);
    if (q === 0n) break;
    if (k & 1n) sum -= q;
    else sum += q;
    k += 1n;
  }
  return sum;
}

function getLn2Bn(bits: int): bigint {
  let v = _ln2BnCache.get(bits);
  if (v !== undefined) return v;
  const w = bits + 16;
  let term = (1n << shiftBig(w)) / 3n;
  let sum = term;
  let k = 1n;
  while (true) {
    term = term / 9n;
    if (term === 0n) break;
    const q = term / (2n * k + 1n);
    if (q === 0n) break;
    sum += q;
    k += 1n;
  }
  v = ((sum << 1n) + (1n << 15n)) >> 16n;
  cacheSet(_ln2BnCache, bits, v);
  return v;
}

function getPiBn(bits: int): bigint {
  let v = _piBnCache.get(bits);
  if (v !== undefined) return v;
  const w = bits + 16;
  const raw = (atanInvBn(5, w) << 4n) - (atanInvBn(239, w) << 2n);
  v = (raw + (1n << 15n)) >> 16n;
  cacheSet(_piBnCache, bits, v);
  cacheSet(_halfPiBnCache, bits, (v + 1n) >> 1n);
  return v;
}

function getHalfPiBn(bits: int): bigint {
  let v = _halfPiBnCache.get(bits);
  if (v === undefined) {
    getPiBn(bits);
    v = _halfPiBnCache.get(bits)!;
  }
  return v;
}

interface ExpTable {
  twoLevel: boolean;
  t0: bigint[];
  t1: bigint[];
  t2: bigint[] | null;
  t3: bigint[] | null;
  invF: bigint[];
  drops: Int32Array | null;
}

const _expTableCache = new Map<int, ExpTable>();

function buildInvFact(w: int, minShift: int): bigint[] {
  const arr: bigint[] = [];
  const one = 1n << shiftBig(w + 16);
  const half = 1n << 15n;
  let fact = 1n;
  let logFact = 0;
  let k = 0;
  while (true) {
    if (k > 0) {
      fact *= BigInt(k);
      logFact += Math.log2(k);
    }
    arr.push(((one / fact) + half) >> 16n);
    if (k * minShift + logFact >= w + 12) break;
    k++;
  }
  return arr;
}

function evalExpHornerRaw(u: bigint, w: int, invF: bigint[]): bigint {
  const sw = shiftBig(w);
  const K = invF.length - 1;
  let s = invF[K];
  for (let k = K - 1; k >= 0; k--) {
    s = ((s * u) >> sw) + invF[k];
  }
  return s;
}

function getExpTable(w: int): ExpTable {
  let tbl = _expTableCache.get(w);
  if (tbl !== undefined) return tbl;
  const g = 16;
  const wg = w + g;
  const swg = shiftBig(wg);
  const oneG = 1n << swg;
  const oneW = 1n << shiftBig(w);
  const half = 1n << shiftBig(g - 1);
  const sg = shiftBig(g);
  const invFg = buildInvFact(wg, 16);
  const e16 = evalExpHornerRaw(oneG >> 16n, wg, invFg);

  const buildTable = (step: bigint, count: int) => {
    const raw: bigint[] = new Array(count);
    const out: bigint[] = new Array(count);
    raw[0] = oneG; out[0] = oneW;
    raw[1] = step; out[1] = (step + half) >> sg;
    for (let j = 2; j < count; j++) {
      raw[j] = (raw[j - 1] * step) >> swg;
      out[j] = (raw[j] + half) >> sg;
    }
    return { out, next: (raw[count - 1] * step) >> swg };
  };

  const twoLevel = w <= 512;
  let t0: bigint[], t1: bigint[], t2: bigint[] | null = null, t3: bigint[] | null = null;
  if (twoLevel) {
    // 2-level 8+8 table: 2 muls instead of 4. Since r < ln2 < 0.6932, i0 <= floor(0.6932 * 256) + 1 = 178.
    const b1 = buildTable(e16, 256);
    const b0 = buildTable(b1.next, 179);
    t0 = b0.out;
    t1 = b1.out;
  } else {
    const b3 = buildTable(e16, 16);
    const b2 = buildTable(b3.next, 16);
    const b1 = buildTable(b2.next, 16);
    const b0 = buildTable(b1.next, 16);
    t0 = b0.out;
    t1 = b1.out;
    t2 = b2.out;
    t3 = b3.out;
  }

  const invF = buildInvFact(w, 17);
  let drops: Int32Array | null = null;
  if (w >= 256) {
    // Pre-shift coefficients for progressive-precision Horner.
    const K = invF.length - 1;
    drops = new Int32Array(K + 1);
    const maxDrop = Math.max(0, (w - 64) & ~63);
    for (let k = 0; k <= K; k++) {
      const d = Math.min(maxDrop, Math.max(0, (k * 17 - 24) & ~63));
      drops[k] = d;
      if (d > 0) invF[k] = invF[k] >> shiftBig(d);
    }
  }
  tbl = { twoLevel, t0, t1, t2, t3, invF, drops };
  cacheSet(_expTableCache, w, tbl);
  return tbl;
}

function evalExpHorner(u: bigint, w: int, tbl: ExpTable): bigint {
  const invF = tbl.invF;
  const K = invF.length - 1;
  if (u === 0n) return 1n << shiftBig(w);
  const sw = shiftBig(w);
  const drops = tbl.drops;
  if (drops === null) {
    let s = invF[K];
    for (let k = K - 1; k >= 0; k--) {
      s = ((s * u) >> sw) + invF[k];
    }
    return s;
  }
  let curDrop = drops[K];
  let uSh = curDrop > 0 ? (u >> shiftBig(curDrop)) : u;
  let shM = shiftBig(w - curDrop);
  let s = invF[K];
  for (let k = K - 1; k >= 0; k--) {
    const nextDrop = drops[k];
    if (curDrop > 0) {
      s = (s * uSh) >> shM;
      if (nextDrop < curDrop) {
        s <<= shiftBig(curDrop - nextDrop);
        curDrop = nextDrop;
        uSh = curDrop > 0 ? (u >> shiftBig(curDrop)) : u;
        shM = shiftBig(w - curDrop);
      }
      s += invF[k];
    } else {
      s = ((s * u) >> sw) + invF[k];
    }
  }
  return s;
}

function fixedExpBn(xBn: bigint, bits: int): bigint {
  if (xBn === 0n) return 1n << shiftBig(bits);
  const w = bits < 128 ? bits + 32 : bits;
  const xw = w === bits ? xBn : (xBn << shiftBig(w - bits));
  const ln2 = getLn2Bn(w);
  const xf = binToNumber(xw, w);
  let m: int;
  let r: bigint;
  if (Math.abs(xf) < 1e13) {
    m = Math.floor(xf * INV_LN2);
    r = m === 0 ? xw : xw - BigInt(m) * ln2;
    while (r < 0n) { r += ln2; m -= 1; }
    while (r >= ln2) { r -= ln2; m += 1; }
  } else {
    let q = xw / ln2;
    r = xw - q * ln2;
    if (r < 0n) { r += ln2; q -= 1n; }
    if (q < BigInt(-(w + 16))) return 0n;
    m = Number(q);
  }
  if (m < -(w + 16)) return 0n;

  const tbl = getExpTable(w);
  const sw = shiftBig(w);
  const shift16 = shiftBig(w - 16);
  // Centered rounding: |u| <= 2^-17; since r < ln2 < 0.7, idx <= 45427.
  const idx = Number((r + (1n << shiftBig(w - 17))) >> shift16);
  const u = r - (BigInt(idx) << shift16);
  let sum = evalExpHorner(u, w, tbl);
  if (tbl.twoLevel) {
    const i1 = idx & 255;
    const i0 = idx >> 8;
    if (i1 !== 0) sum = (sum * tbl.t1[i1]) >> sw;
    if (i0 !== 0) sum = (sum * tbl.t0[i0]) >> sw;
  } else {
    const i3 = idx & 15;
    const i2 = (idx >> 4) & 15;
    const i1 = (idx >> 8) & 15;
    const i0 = (idx >> 12) & 15;
    if (i3 !== 0) sum = (sum * tbl.t3![i3]) >> sw;
    if (i2 !== 0) sum = (sum * tbl.t2![i2]) >> sw;
    if (i1 !== 0) sum = (sum * tbl.t1[i1]) >> sw;
    if (i0 !== 0) sum = (sum * tbl.t0[i0]) >> sw;
  }
  const res = m >= 0 ? (sum << shiftBig(m)) : (sum >> shiftBig(-m));
  return w === bits ? res : shiftRightRoundHalfEven(res, w - bits);
}

interface TrigTable {
  lvlBits: int;       // 7 for w <= 512 (14-bit table), 6 for w > 512 (12-bit table)
  S0: bigint[];
  C0: bigint[];
  S1: bigint[];
  C1: bigint[];
  invEven: bigint[];
  invOdd: bigint[];
  drops: Int32Array | null;
}

const _trigTableCache = new Map<int, TrigTable>();

function buildTrigInv(w: int, minShift: int): { invEven: bigint[]; invOdd: bigint[] } {
  const one = 1n << shiftBig(w + 16);
  const half = 1n << 15n;
  const invEven: bigint[] = [];
  const invOdd: bigint[] = [];
  let fact = 1n;
  let logFact = 0;
  let k = 0;
  while (true) {
    if (k > 0) {
      fact *= BigInt(2 * k - 1); logFact += Math.log2(2 * k - 1);
      fact *= BigInt(2 * k);     logFact += Math.log2(2 * k);
    }
    invEven.push(((one / fact) + half) >> 16n);
    const fOdd = fact * BigInt(2 * k + 1);
    invOdd.push(((one / fOdd) + half) >> 16n);
    if (2 * k * minShift + logFact >= w + 12) break;
    k++;
  }
  return { invEven, invOdd };
}

function evalSinCosRaw(u: bigint, w: int, invEven: bigint[], invOdd: bigint[]): { s: bigint; c: bigint } {
  const sw = shiftBig(w);
  const one = 1n << sw;
  if (u === 0n) return { s: 0n, c: one };
  const u2 = (u * u) >> sw;
  if (u2 === 0n) return { s: u, c: one };
  const K = invEven.length - 1;
  let c = invEven[K];
  let s = invOdd[K];
  for (let k = K - 1; k >= 0; k--) {
    c = invEven[k] - ((c * u2) >> sw);
    s = invOdd[k] - ((s * u2) >> sw);
  }
  return { s: (s * u) >> sw, c };
}

function getTrigTable(w: int): TrigTable {
  let tbl = _trigTableCache.get(w);
  if (tbl !== undefined) return tbl;
  const g = 16;
  const wg = w + g;
  const swg = shiftBig(wg);
  const oneG = 1n << swg;
  const oneW = 1n << shiftBig(w);
  const half = 1n << shiftBig(g - 1);
  const sg = shiftBig(g);
  // 2-level table: 8+8 = 16-bit for w <= 512 (|u| <= 2^-17), 6+6 = 12-bit for w > 512 (|u| <= 2^-13).
  const lvlBits = w <= 512 ? 8 : 6;
  const totBits = lvlBits * 2;
  const fineCount = 1 << lvlBits;
  const coarseCount = lvlBits === 8 ? 203 : 52; // > ceil((pi/4) * 2^lvlBits) + 1
  const invG = buildTrigInv(wg, totBits);
  const stepFine = evalSinCosRaw(oneG >> shiftBig(totBits), wg, invG.invEven, invG.invOdd);

  const buildLevel = (s1: bigint, c1: bigint, count: int) => {
    const rS: bigint[] = new Array(count);
    const rC: bigint[] = new Array(count);
    const S: bigint[] = new Array(count);
    const C: bigint[] = new Array(count);
    rS[0] = 0n; rC[0] = oneG; S[0] = 0n; C[0] = oneW;
    rS[1] = s1; rC[1] = c1;   S[1] = (s1 + half) >> sg; C[1] = (c1 + half) >> sg;
    for (let j = 2; j < count; j++) {
      rS[j] = (rS[j - 1] * c1 + rC[j - 1] * s1) >> swg;
      rC[j] = (rC[j - 1] * c1 - rS[j - 1] * s1) >> swg;
      S[j] = (rS[j] + half) >> sg;
      C[j] = (rC[j] + half) >> sg;
    }
    return {
      S, C,
      nextS: (rS[count - 1] * c1 + rC[count - 1] * s1) >> swg,
      nextC: (rC[count - 1] * c1 - rS[count - 1] * s1) >> swg,
    };
  };
  const b1 = buildLevel(stepFine.s, stepFine.c, fineCount);
  const b0 = buildLevel(b1.nextS, b1.nextC, coarseCount);

  const minShift = totBits + 1;
  const { invEven, invOdd } = buildTrigInv(w, minShift);
  let drops: Int32Array | null = null;
  if (w >= 256) {
    const K = invEven.length - 1;
    drops = new Int32Array(K + 1);
    const maxDrop = Math.max(0, (w - 64) & ~63);
    const stepBits = 2 * minShift;
    for (let k = 0; k <= K; k++) {
      const d = Math.min(maxDrop, Math.max(0, (k * stepBits - 24) & ~63));
      drops[k] = d;
      if (d > 0) {
        const sd = shiftBig(d);
        invEven[k] = invEven[k] >> sd;
        invOdd[k] = invOdd[k] >> sd;
      }
    }
  }
  tbl = { lvlBits, S0: b0.S, C0: b0.C, S1: b1.S, C1: b1.C, invEven, invOdd, drops };
  cacheSet(_trigTableCache, w, tbl);
  return tbl;
}

function fixedTrigBn(xBn: bigint, bits: int, wantCos: boolean): bigint {
  if (xBn === 0n) return wantCos ? (1n << shiftBig(bits)) : 0n;
  const w = bits < 128 ? bits + 32 : bits;
  const xw = w === bits ? xBn : (xBn << shiftBig(w - bits));
  const halfPi = getHalfPiBn(w);
  const quarterPi = halfPi >> 1n;
  const xf = binToNumber(xw, w);
  let quad: int;
  let r: bigint;
  if (Math.abs(xf) < 1e13) {
    let q = Math.round(xf * INV_HALF_PI);
    r = q === 0 ? xw : xw - BigInt(q) * halfPi;
    while (r > quarterPi) { r -= halfPi; q += 1; }
    while (r < -quarterPi) { r += halfPi; q -= 1; }
    quad = ((q % 4) + 4) & 3;
  } else {
    let q = divRoundHalfEven(xw, halfPi);
    r = xw - q * halfPi;
    while (r > quarterPi) { r -= halfPi; q += 1n; }
    while (r < -quarterPi) { r += halfPi; q -= 1n; }
    quad = Number(q & 3n);
  }

  const neg = r < 0n;
  const ar = neg ? -r : r;
  const eff = wantCos ? ((quad + 1) & 3) : quad;
  const needCos = (eff & 1) !== 0;
  let flipSign = (eff & 2) !== 0;
  if (!needCos && neg) flipSign = !flipSign;

  const tbl = getTrigTable(w);
  const sw = shiftBig(w);
  const lb = tbl.lvlBits;
  const totBits = lb << 1;
  const shiftT = shiftBig(w - totBits);
  const idx = Number((ar + (1n << shiftBig(w - totBits - 1))) >> shiftT);
  const u = ar - (BigInt(idx) << shiftT);
  const j0 = idx >> lb;
  const j1 = idx & ((1 << lb) - 1);
  let sa: bigint;
  let ca: bigint;
  if (j0 === 0) {
    sa = tbl.S1[j1]; ca = tbl.C1[j1];
  } else if (j1 === 0) {
    sa = tbl.S0[j0]; ca = tbl.C0[j0];
  } else {
    // Gauss 3-mul complex multiply: (c0 + i*s0)(c1 + i*s1)
    const s0 = tbl.S0[j0], c0 = tbl.C0[j0], s1 = tbl.S1[j1], c1 = tbl.C1[j1];
    const p1 = c0 * c1;
    const p2 = s0 * s1;
    sa = ((c0 + s0) * (c1 + s1) - p1 - p2) >> sw;
    ca = (p1 - p2) >> sw;
  }

  // Inline simultaneous sin(u), cos(u) Horner (no object allocation).
  let su: bigint;
  let cu: bigint;
  if (u === 0n) {
    su = 0n; cu = 1n << sw;
  } else {
    const u2 = (u * u) >> sw;
    if (u2 === 0n) {
      su = u; cu = 1n << sw;
    } else {
      const invEven = tbl.invEven;
      const invOdd = tbl.invOdd;
      const K = invEven.length - 1;
      const drops = tbl.drops;
      if (drops === null) {
        let c = invEven[K];
        let s = invOdd[K];
        for (let k = K - 1; k >= 0; k--) {
          c = invEven[k] - ((c * u2) >> sw);
          s = invOdd[k] - ((s * u2) >> sw);
        }
        su = (s * u) >> sw;
        cu = c;
      } else {
        let curDrop = drops[K];
        let u2Sh = curDrop > 0 ? (u2 >> shiftBig(curDrop)) : u2;
        let shM = shiftBig(w - curDrop);
        let c = invEven[K];
        let s = invOdd[K];
        for (let k = K - 1; k >= 0; k--) {
          const nextDrop = drops[k];
          if (curDrop > 0) {
            let nc = (c * u2Sh) >> shM;
            let ns = (s * u2Sh) >> shM;
            if (nextDrop < curDrop) {
              const diff = shiftBig(curDrop - nextDrop);
              nc <<= diff;
              ns <<= diff;
              curDrop = nextDrop;
              u2Sh = curDrop > 0 ? (u2 >> shiftBig(curDrop)) : u2;
              shM = shiftBig(w - curDrop);
            }
            c = invEven[k] - nc;
            s = invOdd[k] - ns;
          } else {
            c = invEven[k] - ((c * u2) >> sw);
            s = invOdd[k] - ((s * u2) >> sw);
          }
        }
        su = (s * u) >> sw;
        cu = c;
      }
    }
  }
  const mag = needCos
    ? ((ca * cu - sa * su) >> sw)
    : ((sa * cu + ca * su) >> sw);
  const res = flipSign ? -mag : mag;
  return w === bits ? res : shiftRightRoundHalfEven(res, w - bits);
}

interface LogTable {
  twoLevel: boolean;
  inv0: bigint[];
  ln0: bigint[];
  inv1: bigint[];
  ln1: bigint[];
  inv2: bigint[] | null;
  ln2: bigint[] | null;
  invOdd: bigint[];
  drops: Int32Array | null;
}

const _logTableCache = new Map<int, LogTable>();

function artanhExactBn(u: bigint, w: int): bigint {
  const sw = shiftBig(w);
  const u2 = (u * u) >> sw;
  let term = u;
  let sum = u;
  for (let k = 1; ; k++) {
    term = (term * u2) >> sw;
    if (term === 0n) break;
    const q = term / BigInt(2 * k + 1);
    if (q === 0n) break;
    sum += q;
  }
  return sum << 1n;
}

/** Exact `2 * artanh(1 / m)` at `wg` bits (fast integer division recurrence). */
function artanhRecipBn(m: bigint, swg: bigint): bigint {
  const m2 = m * m;
  let term = (1n << swg) / m;
  let sum = term;
  for (let k = 1; ; k++) {
    term = term / m2;
    if (term === 0n) break;
    const q = term / BigInt(2 * k + 1);
    if (q === 0n) break;
    sum += q;
  }
  return sum << 1n;
}

function getLogTable(w: int): LogTable {
  let tbl = _logTableCache.get(w);
  if (tbl !== undefined) return tbl;
  const twoLevel = w <= 512;
  const g = twoLevel ? 32 : 16;
  const wg = w + g;
  const swg = shiftBig(wg);
  const oneG = 1n << swg;
  const half = 1n << shiftBig(g - 1);
  const sg = shiftBig(g);

  if (twoLevel) {
    // 2-level 8+8 table: base 256 (0..255) and base 65536 (0..256).
    // Cuts runtime reduction from 3 full muls to 2 and gives |u| <= 2^-18 (u^2 <= 2^-36).
    // Built incrementally via ln((b+j)/(b+j-1)) = 2*artanh(1/(2(b+j)-1)).
    const buildIncr = (base: int, maxJ: int) => {
      const inv: bigint[] = new Array(maxJ + 1);
      const ln: bigint[] = new Array(maxJ + 1);
      const bBig = BigInt(base);
      let acc = 0n;
      inv[0] = 1n << shiftBig(w);
      ln[0] = 0n;
      for (let j = 1; j <= maxJ; j++) {
        inv[j] = (((bBig << swg) / BigInt(base + j)) + half) >> sg;
        acc += artanhRecipBn(BigInt(2 * (base + j) - 1), swg);
        ln[j] = (acc + half) >> sg;
      }
      return { inv, ln };
    };
    const l0 = buildIncr(256, 255);
    const l1 = buildIncr(65536, 256);

    const K = Math.ceil((w + 12) / 36);
    const invOdd: bigint[] = new Array(K + 1);
    for (let k = 0; k <= K; k++) {
      invOdd[k] = (((oneG / BigInt(2 * k + 1)) + half) >> sg);
    }
    let drops: Int32Array | null = null;
    if (w >= 256) {
      drops = new Int32Array(K + 1);
      const maxDrop = Math.max(0, (w - 64) & ~63);
      for (let k = 0; k <= K; k++) {
        const d = Math.min(maxDrop, Math.max(0, (k * 36 - 24) & ~63));
        drops[k] = d;
        if (d > 0) invOdd[k] = invOdd[k] >> shiftBig(d);
      }
    }
    tbl = { twoLevel: true, inv0: l0.inv, ln0: l0.ln, inv1: l1.inv, ln1: l1.ln, inv2: null, ln2: null, invOdd, drops };
    cacheSet(_logTableCache, w, tbl);
    return tbl;
  }

  const buildLevel = (base: int) => {
    const inv: bigint[] = new Array(33);
    const ln: bigint[] = new Array(33);
    const bBig = BigInt(base);
    const twoB = base << 1;
    for (let j = 0; j <= 32; j++) {
      inv[j] = (((bBig << swg) / BigInt(base + j)) + half) >> sg;
      if (j === 0) {
        ln[j] = 0n;
      } else {
        const u = (BigInt(j) << swg) / BigInt(twoB + j);
        ln[j] = (artanhExactBn(u, wg) + half) >> sg;
      }
    }
    return { inv, ln };
  };
  const l0 = buildLevel(32);
  const l1 = buildLevel(1024);
  const l2 = buildLevel(32768);

  const K = Math.ceil((w + 12) / 34);
  const invOdd: bigint[] = new Array(K + 1);
  for (let k = 0; k <= K; k++) {
    invOdd[k] = (((oneG / BigInt(2 * k + 1)) + half) >> sg);
  }
  let drops: Int32Array | null = null;
  if (w >= 256) {
    drops = new Int32Array(K + 1);
    const maxDrop = Math.max(0, (w - 64) & ~63);
    for (let k = 0; k <= K; k++) {
      const d = Math.min(maxDrop, Math.max(0, (k * 34 - 24) & ~63));
      drops[k] = d;
      if (d > 0) invOdd[k] = invOdd[k] >> shiftBig(d);
    }
  }
  tbl = { twoLevel: false, inv0: l0.inv, ln0: l0.ln, inv1: l1.inv, ln1: l1.ln, inv2: l2.inv, ln2: l2.ln, invOdd, drops };
  cacheSet(_logTableCache, w, tbl);
  return tbl;
}

function fixedLogBn(xBn: bigint, bits: int): bigint {
  if (xBn <= 0n) throw new RangeError('Fixed.log: non-positive input');
  const w = bits < 128 ? bits + 32 : bits;
  const sw = shiftBig(w);
  const one = 1n << sw;
  if (xBn === (1n << shiftBig(bits))) return 0n;

  const bl = bitLength(xBn);
  const e = bl - 1 - bits;
  const shiftM = w - (bl - 1);
  let m = shiftM >= 0 ? (xBn << shiftBig(shiftM)) : (xBn >> shiftBig(-shiftM));

  const tbl = getLogTable(w);
  let accLn = 0n;
  if (tbl.twoLevel) {
    const j0 = Number((m - one) >> shiftBig(w - 8));
    if (j0 > 0) {
      m = (m * tbl.inv0[j0]) >> sw;
      accLn += tbl.ln0[j0];
    }
    const j1 = Number(((m - one) + (1n << shiftBig(w - 17))) >> shiftBig(w - 16));
    if (j1 > 0) {
      m = (m * tbl.inv1[j1]) >> sw;
      accLn += tbl.ln1[j1];
    }
  } else {
    const j0 = Number((m - one) >> shiftBig(w - 5));
    if (j0 > 0) {
      m = (m * tbl.inv0[j0]) >> sw;
      accLn += tbl.ln0[j0];
    }
    const j1 = Number((m - one) >> shiftBig(w - 10));
    if (j1 > 0) {
      m = (m * tbl.inv1[j1]) >> sw;
      accLn += tbl.ln1[j1];
    }
    const j2 = Number(((m - one) + (1n << shiftBig(w - 16))) >> shiftBig(w - 15));
    if (j2 > 0) {
      m = (m * tbl.inv2![j2]) >> sw;
      accLn += tbl.ln2![j2];
    }
  }

  const diff = m - one;
  let res: bigint;
  if (diff === 0n) {
    res = accLn;
  } else {
    const u = (diff << sw) / (m + one);
    const u2 = (u * u) >> sw;
    const invOdd = tbl.invOdd;
    const K = invOdd.length - 1;
    const drops = tbl.drops;
    let s: bigint;
    if (drops === null) {
      s = invOdd[K];
      for (let k = K - 1; k >= 0; k--) {
        s = ((s * u2) >> sw) + invOdd[k];
      }
    } else {
      let curDrop = drops[K];
      let u2Sh = curDrop > 0 ? (u2 >> shiftBig(curDrop)) : u2;
      let shM = shiftBig(w - curDrop);
      s = invOdd[K];
      for (let k = K - 1; k >= 0; k--) {
        const nextDrop = drops[k];
        if (curDrop > 0) {
          s = (s * u2Sh) >> shM;
          if (nextDrop < curDrop) {
            s <<= shiftBig(curDrop - nextDrop);
            curDrop = nextDrop;
            u2Sh = curDrop > 0 ? (u2 >> shiftBig(curDrop)) : u2;
            shM = shiftBig(w - curDrop);
          }
          s += invOdd[k];
        } else {
          s = ((s * u2) >> sw) + invOdd[k];
        }
      }
    }
    res = accLn + (((s * u) >> sw) << 1n);
  }
  if (e !== 0) res += BigInt(e) * getLn2Bn(w);
  return w === bits ? res : shiftRightRoundHalfEven(res, w - bits);
}

type ConstKind = 'pi' | 'e' | 'ln2';

function copyConst(out: RealLike, kind: ConstKind): void {
  if (isF64(out)) {
    const src = kind === 'pi' ? F64.Pi : kind === 'e' ? F64.E : F64.Log2;
    (out as F64).copy(src);
    return;
  }
  if (isF64x2(out)) {
    const src = kind === 'pi' ? F64x2.Pi : kind === 'e' ? F64x2.E : F64x2.Log2;
    (out as F64x2).copy(src);
    return;
  }
  if (isF64x3(out)) {
    const src = kind === 'pi' ? F64x3.Pi : kind === 'e' ? F64x3.E : F64x3.Log2;
    (out as F64x3).copy(src);
    return;
  }
  if (isF64x4(out)) {
    const src = kind === 'pi' ? F64x4.Pi : kind === 'e' ? F64x4.E : F64x4.Log2;
    (out as F64x4).copy(src);
    return;
  }
  const dst = out as Fixed;
  if (kind === 'pi') dst.bn = getPiBn(dst.bits);
  else if (kind === 'ln2') dst.bn = getLn2Bn(dst.bits);
  else dst.bn = fixedExpBn(1n << shiftBig(dst.bits), dst.bits);
  dst.sig = 0;
}

function realConst(spec: RealSpec, kind: ConstKind): Real {
  const out = Real(spec);
  copyConst(asReal(out), kind);
  return out;
}

/** Allocate π at the precision selected by `spec`. */
function realPi(spec: RealSpec): Real {
  return realConst(spec, 'pi');
}

/** Allocate e at the precision selected by `spec`. */
function realE(spec: RealSpec): Real {
  return realConst(spec, 'e');
}

/** Allocate ln(2) at the precision selected by `spec`. */
function realLn2(spec: RealSpec): Real {
  return realConst(spec, 'ln2');
}

const RealMath = Real as RealConstructor;
RealMath.Pi = realPi;
RealMath.E = realE;
RealMath.Ln2 = realLn2;
