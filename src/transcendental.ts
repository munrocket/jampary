/**
 * Shared exp / log / pow / sin / cos kernels for expansion backends (F64x2 / F64x3 / F64x4).
 * F64 uses native Math.*; Fixed uses dedicated BigInt kernels in fixed.ts.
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
export function realExp<T>(ops: RealOps<T>, X: T, out: T): void {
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
export function realLog<T>(ops: RealOps<T>, X: T, out: T): void {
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

export function realSin<T>(ops: RealOps<T>, X: T, out: T): void {
  trigCore(ops, X, out, false);
}

export function realCos<T>(ops: RealOps<T>, X: T, out: T): void {
  trigCore(ops, X, out, true);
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
