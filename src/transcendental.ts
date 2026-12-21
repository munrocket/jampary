/**
 * Shared exp / log / pow / sin / cos kernels for expansion and Fixed backends.
 * Single uses native Math.*; this module is the multi-precision path.
 */

type float = number;
type int = number;

export interface RealOps<T> {
  alloc(): T;
  copy(src: T, dst: T): void;
  setNumber(dst: T, n: float): void;
  toNumber(x: T): float;
  add(a: T, b: T, out: T): void;
  sub(a: T, b: T, out: T): void;
  mul(a: T, b: T, out: T): void;
  div(a: T, b: T, out: T): void;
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
const PI = 3.141592653589793;

function seriesLimit(bits: int): int {
  return Math.max(12, Math.ceil(bits / 3) + 8);
}

function tinyThreshold(bits: int): float {
  return Math.pow(2, -Math.max(20, bits - 4));
}

function copyIfNeeded<T>(ops: RealOps<T>, src: T, dst: T): void {
  if (src !== dst) ops.copy(src, dst);
}

/** exp(x) via range reduction `x = n ln2 + r` and Taylor series on `r`. */
export function realExp<T>(ops: RealOps<T>, X: T, out: T): void {
  if (ops.isNaN(X)) { ops.setNaN(out); return; }
  if (!ops.isFinite(X)) {
    if (ops.isNeg(X)) ops.setNumber(out, 0);
    else ops.setInf(out, 1);
    return;
  }
  if (ops.isZero(X)) { ops.copy(ops.one(), out); return; }

  const bits = ops.precisionBits(X);
  const n = ops.roundToInt(divToTemp(ops, X, ops.log2()));
  const r = ops.alloc();
  const nLog2 = ops.alloc();
  ops.setNumber(nLog2, n);
  ops.mul(nLog2, ops.log2(), nLog2);
  ops.sub(X, nLog2, r);

  const sum = ops.alloc();
  const term = ops.alloc();
  const kVal = ops.alloc();
  ops.copy(ops.one(), sum);
  ops.copy(ops.one(), term);
  const maxK = seriesLimit(bits) + 12;
  const eps = tinyThreshold(bits);
  for (let k = 1; k <= maxK; k++) {
    ops.mul(term, r, term);
    ops.setNumber(kVal, k);
    ops.div(term, kVal, term);
    ops.add(sum, term, sum);
    if (Math.abs(ops.toNumber(term)) < eps && k > 6) break;
  }
  ops.mulPow2(sum, n, out);
}

function divToTemp<T>(ops: RealOps<T>, a: T, b: T): T {
  const q = ops.alloc();
  ops.div(a, b, q);
  return q;
}

/** Natural log. Non-positive inputs follow the backend sqrt convention. */
export function realLog<T>(ops: RealOps<T>, X: T, out: T): void {
  if (ops.isNaN(X)) { ops.setNaN(out); return; }
  if (ops.isZero(X) || ops.isNeg(X)) {
    ops.onNegativeLog();
    if (ops.isZero(X)) ops.setInf(out, -1);
    else ops.setNaN(out);
    return;
  }
  if (!ops.isFinite(X)) { ops.setInf(out, 1); return; }

  const bits = ops.precisionBits(X);
  const y = ops.alloc();
  const seed = Math.log(ops.toNumber(X));
  ops.setNumber(y, Number.isFinite(seed) ? seed : 0);

  // Newton: y <- y - 1 + x * exp(-y). Each step roughly doubles digits.
  const expNeg = ops.alloc();
  const prod = ops.alloc();
  const one = ops.one();
  const steps = bits <= 53 ? 1 : bits <= 106 ? 2 : bits <= 159 ? 3 : bits <= 212 ? 4 : Math.ceil(Math.log2(bits / 53)) + 2;
  for (let i = 0; i < steps; i++) {
    ops.neg(y, expNeg);
    realExp(ops, expNeg, expNeg);
    ops.mul(X, expNeg, prod);
    ops.sub(y, one, y);
    ops.add(y, prod, y);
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
    n >>= 1;
    if (n > 0) ops.mul(b, b, b);
  }
  if (exp < 0) ops.div(ops.one(), result, out);
  else ops.copy(result, out);
}

/** x^y. Integer exponents use binary powering; otherwise `exp(y log x)`. */
export function realPow<T>(ops: RealOps<T>, X: T, Y: T, out: T): void {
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

function reduceAngle<T>(ops: RealOps<T>, X: T, r: T): void {
  const twoPi = ops.alloc();
  ops.mulPow2(ops.pi(), 1, twoPi);
  const k = ops.roundToInt(divToTemp(ops, X, twoPi));
  const kTwoPi = ops.alloc();
  ops.setNumber(kTwoPi, k);
  ops.mul(kTwoPi, twoPi, kTwoPi);
  ops.sub(X, kTwoPi, r);

  // Fold into [-pi/2, pi/2] later via caller flags; keep r in [-pi, pi].
  const pi = ops.pi();
  if (ops.cmp(r, pi) > 0) ops.sub(r, twoPi, r);
  else {
    const negPi = ops.alloc();
    ops.neg(pi, negPi);
    if (ops.cmp(r, negPi) < 0) ops.add(r, twoPi, r);
  }
}

function taylorSinCos<T>(ops: RealOps<T>, r: T, sinOut: T, cosOut: T): void {
  const bits = ops.precisionBits(r);
  const x2 = ops.alloc();
  const termS = ops.alloc();
  const termC = ops.alloc();
  const kVal = ops.alloc();
  ops.mul(r, r, x2);
  ops.copy(r, termS);
  ops.copy(ops.one(), termC);
  ops.copy(r, sinOut);
  ops.copy(ops.one(), cosOut);
  const maxK = seriesLimit(bits) + 16;
  const eps = tinyThreshold(bits);
  for (let k = 1; k <= maxK; k++) {
    // cos term: multiply by -x^2 / ((2k-1)*2k)
    ops.mul(termC, x2, termC);
    ops.setNumber(kVal, (2 * k - 1) * (2 * k));
    ops.div(termC, kVal, termC);
    ops.neg(termC, termC);
    ops.add(cosOut, termC, cosOut);

    // sin term: multiply by -x^2 / (2k*(2k+1))
    ops.mul(termS, x2, termS);
    ops.setNumber(kVal, (2 * k) * (2 * k + 1));
    ops.div(termS, kVal, termS);
    ops.neg(termS, termS);
    ops.add(sinOut, termS, sinOut);

    if (Math.abs(ops.toNumber(termS)) < eps && Math.abs(ops.toNumber(termC)) < eps && k > 4) break;
  }
}

function sinCos<T>(ops: RealOps<T>, X: T, sinOut: T | null, cosOut: T | null): void {
  const dstSin = sinOut !== null ? sinOut : ops.alloc();
  const dstCos = cosOut !== null ? cosOut : ops.alloc();
  if (ops.isNaN(X) || !ops.isFinite(X)) {
    ops.setNaN(dstSin);
    ops.setNaN(dstCos);
    return;
  }
  if (ops.isZero(X)) {
    ops.setNumber(dstSin, 0);
    ops.copy(ops.one(), dstCos);
    return;
  }

  const r = ops.alloc();
  reduceAngle(ops, X, r);
  const neg = ops.isNeg(r);
  const x = ops.alloc();
  ops.abs(r, x);
  const pi = ops.pi();
  const halfPi = ops.alloc();
  ops.mulPow2(pi, -1, halfPi);
  let cosSign = 1;
  if (ops.cmp(x, halfPi) > 0) {
    ops.sub(pi, x, x);
    cosSign = -1;
  }
  const quarterPi = ops.alloc();
  ops.mulPow2(pi, -2, quarterPi);
  if (ops.cmp(x, quarterPi) > 0) {
    const u = ops.alloc();
    ops.sub(halfPi, x, u);
    const s = ops.alloc();
    const c = ops.alloc();
    taylorSinCos(ops, u, s, c);
    ops.copy(c, dstSin);
    ops.copy(s, dstCos);
  } else {
    taylorSinCos(ops, x, dstSin, dstCos);
  }
  if (cosSign < 0) ops.neg(dstCos, dstCos);
  if (neg) ops.neg(dstSin, dstSin);
}

export function realSin<T>(ops: RealOps<T>, X: T, out: T): void {
  sinCos(ops, X, out, null);
}

export function realCos<T>(ops: RealOps<T>, X: T, out: T): void {
  sinCos(ops, X, null, out);
}

export function parseSpecialFloat(s: string): float | null {
  const t = s.trim();
  if (t === 'NaN' || t === '+NaN' || t === '-NaN') return NaN;
  if (t === 'Infinity' || t === '+Infinity') return Infinity;
  if (t === '-Infinity') return -Infinity;
  return null;
}

const DECIMAL_RE = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;

export function isDecimalString(s: string): boolean {
  return DECIMAL_RE.test(s.trim());
}

export function invalidNumber(kind: string, str: string): never {
  throw new Error(`${kind}: invalid number "${str}"`);
}

export { LN2, PI, copyIfNeeded };
