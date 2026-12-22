/**
 * Optional transcendental module for JAMPARY.
 *
 * Same conventions as core arithmetic:
 *   sin(a)           allocates
 *   sin(a, out)      dest last, writes out
 *
 * Core `jampary` does not import this file.
 */
import { F64, scalePow2, asSafeIntFromNumber } from './f64';
import { F64x2 } from './f64x2';
import { F64x3 } from './f64x3';
import { F64x4 } from './f64x4';
import { Fixed, shiftBig, shiftRightRoundHalfEven, divRoundHalfEven } from './fixed';
import { mixedBackends } from './parse';
import { fixedExpBn, fixedLogBn, fixedTrigBn } from './fixed-math';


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
  const work = bits + 64;
  const lg = fixedLogBn(xBn << 64n, work);
  const prod = ((yBn << 64n) * lg) >> shiftBig(work);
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
export function sin(a: RealLike, out?: RealLike): RealLike {
  const dst = destOf(a, out);
  assertSame(a, dst, 'sin');
  applyUn('sin', a, dst);
  return dst;
}

/** Allocate `cos(a)`, or write into `out` when provided. */
export function cos(a: RealLike, out?: RealLike): RealLike {
  const dst = destOf(a, out);
  assertSame(a, dst, 'cos');
  applyUn('cos', a, dst);
  return dst;
}

/** Allocate `log(a)`, or write into `out` when provided. */
export function log(a: RealLike, out?: RealLike): RealLike {
  const dst = destOf(a, out);
  assertSame(a, dst, 'log');
  applyUn('log', a, dst);
  return dst;
}

/** Allocate `exp(a)`, or write into `out` when provided. */
export function exp(a: RealLike, out?: RealLike): RealLike {
  const dst = destOf(a, out);
  assertSame(a, dst, 'exp');
  applyUn('exp', a, dst);
  return dst;
}

/** Allocate `a^b`, or write into `out` when provided. */
export function pow(a: RealLike, b: RealLike, out?: RealLike): RealLike {
  const dst = destOf(a, out);
  assertSame(a, b, 'pow');
  assertSame(a, dst, 'pow');
  if (isF64(a)) {
    (dst as F64).x = Math.pow((a as F64).x, (b as F64).x);
  } else if (isF64x2(a)) {
    realPow(doubleOps, a as F64x2, b as F64x2, dst as F64x2);
  } else if (isF64x3(a)) {
    realPow(tripleOps, a as F64x3, b as F64x3, dst as F64x3);
  } else if (isF64x4(a)) {
    realPow(quadOps, a as F64x4, b as F64x4, dst as F64x4);
  } else {
    fixedPow(a as Fixed, b as Fixed, dst as Fixed);
  }
  return dst;
}
