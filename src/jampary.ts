/**
 * JAMPARY public API.
 *
 * Precision is chosen at construction:
 *   Real(spec) / Real.One(spec) / Real.from(v, spec)
 * where `spec` is a digit count or a backend name
 * `'f64' | 'f64x2' | 'f64x3' | 'f64x4' | 'fixed'`.
 *
 * Digit ladder:
 *   <=15 F64, <=26 F64x2, <=41 F64x3, <=56 F64x4, >56 Fixed.
 *
 * Arithmetic conventions:
 *   add(a, b)              allocates
 *   a.add(b)               mutates a
 *   out.copy(a).add(b)     hot loop, instance
 *   Real.add(a, b, out)    hot loop, dest last
 *
 * Mixed backends throw. Transcendentals and `Real.Pi` / `Real.E` / `Real.Ln2`
 * live in the optional `jampary/math` module.
 */
import { F64 } from './f64';
import { F64x2 } from './f64x2';
import { F64x3 } from './f64x3';
import { F64x4 } from './f64x4';
import { Fixed } from './fixed';

type float = number;
type int = number;

/** Digit count or explicit backend name. */
export type RealSpec = int | BackendTier;

/** Concrete CPU precision tier. */
export type BackendTier = 'f64' | 'f64x2' | 'f64x3' | 'f64x4' | 'fixed';

/** Binary split `x = m * 2^e` with `|m|` in `[0.5, 1)`, or zero. */
export interface FrexpParts {
  m: float;
  e: int;
}

/**
 * High-precision scalar produced by `Real(spec)`.
 *
 * Instance methods mutate the receiver and return `this`.
 * Mixed backends throw at runtime.
 */
export interface Real {
  copy(src: Real): this;
  clone(): Real;
  from(v: RealInput): this;

  toNumber(): float;
  toString(digits?: int): string;
  toScientific(digits?: int): string;
  toExponential(precision?: int): string;
  toBigIntFixed(bits: int): bigint;

  frexp(out: FrexpParts): FrexpParts;
  log10Abs(): float;
  negLog10Abs(): float | null;

  isZero(): boolean;
  sign(): int;

  add(y: Real): this;
  sub(y: Real): this;
  mul(y: Real): this;
  div(y: Real): this;
  addNumber(f: float): this;
  subNumber(f: float): this;
  mulNumber(f: float): this;
  divNumber(f: float): this;

  abs(): this;
  neg(): this;
  inv(): this;
  sqr(): this;
  sqrt(): this;
  max(y: Real): this;
  min(y: Real): this;

  cmp(y: Real): int;
  eq(y: Real): boolean;
  ne(y: Real): boolean;
  gt(y: Real): boolean;
  lt(y: Real): boolean;
  ge(y: Real): boolean;
  le(y: Real): boolean;
}

/** Any high-precision scalar produced by `Real`. Alias of the `Real` interface. */
export type RealValue = Real;

/** Values accepted by `Real.from` and instance `from`. */
export type RealInput = Real | float | string | bigint;

function mixedBackends(op: string): never {
  throw new TypeError(`${op}: mixed backends`);
}

/** Runtime backend object behind the public `Real` interface. */
type BackendReal = F64 | F64x2 | F64x3 | F64x4 | Fixed;

function asBackend(x: Real): BackendReal {
  return x as BackendReal;
}

export const NUM_MAX_DIGITS = F64.MAX_ORBIT_DIGITS;
export const DD_MAX_DIGITS = F64x2.MAX_ORBIT_DIGITS;
export const TD_MAX_DIGITS = F64x3.MAX_ORBIT_DIGITS;
export const QD_MAX_DIGITS = F64x4.MAX_ORBIT_DIGITS;

function isBackendName(spec: RealSpec): spec is BackendTier {
  return spec === 'f64' || spec === 'f64x2' || spec === 'f64x3' || spec === 'f64x4' || spec === 'fixed';
}

/** Backend selected by a digit count. */
export function backendTierFor(digits: int): BackendTier {
  const d = Math.max(2, digits | 0);
  if (d <= 15) return 'f64';
  if (d <= 26) return 'f64x2';
  if (d <= 41) return 'f64x3';
  if (d <= 56) return 'f64x4';
  return 'fixed';
}

function resolveTier(spec: RealSpec): BackendTier {
  if (typeof spec === 'number') return backendTierFor(spec);
  if (isBackendName(spec)) return spec;
  throw new TypeError(`Real: invalid spec ${String(spec)}`);
}

function fixedBitsFor(spec: RealSpec): int {
  if (spec === 'fixed') return Fixed.DEFAULT_BITS;
  if (typeof spec === 'number') return Fixed.bitsForDigits(Math.max(2, spec | 0), false);
  return Fixed.DEFAULT_BITS;
}

function alloc(spec: RealSpec): Real {
  const tier = resolveTier(spec);
  if (tier === 'f64') return new F64();
  if (tier === 'f64x2') return new F64x2();
  if (tier === 'f64x3') return new F64x3();
  if (tier === 'f64x4') return new F64x4();
  return new Fixed(0n, fixedBitsFor(spec), 0);
}

export function tierOf(x: Real): BackendTier {
  const v = asBackend(x);
  if (v instanceof F64) return 'f64';
  if (v instanceof F64x2) return 'f64x2';
  if (v instanceof F64x3) return 'f64x3';
  if (v instanceof F64x4) return 'f64x4';
  if (v instanceof Fixed) return 'fixed';
  throw new TypeError('expected a Real value');
}

export function assertSameBackend(a: Real, b: Real, op: string): void {
  if (tierOf(a) !== tierOf(b)) mixedBackends(op);
  const left = asBackend(a);
  const right = asBackend(b);
  if (left instanceof Fixed && right instanceof Fixed && left.bits !== right.bits) mixedBackends(op);
}

function RealCtor(spec: RealSpec): Real {
  return alloc(spec);
}

export interface RealConstructor {
  (spec: RealSpec): Real;
  from(v: RealInput, spec: RealSpec): Real;
  One(spec: RealSpec): Real;
  Pi(spec: RealSpec): Real;
  E(spec: RealSpec): Real;
  Ln2(spec: RealSpec): Real;
  clone(x: Real): Real;
  add(a: Real, b: Real, out: Real): Real;
  sub(a: Real, b: Real, out: Real): Real;
  mul(a: Real, b: Real, out: Real): Real;
  div(a: Real, b: Real, out: Real): Real;
  sqrt(a: Real, out: Real): Real;
  abs(a: Real, out: Real): Real;
  neg(a: Real, out: Real): Real;
  inv(a: Real, out: Real): Real;
  sqr(a: Real, out: Real): Real;
}

function realFrom(v: RealInput, spec: RealSpec): Real {
  const out = asBackend(alloc(spec));
  if (out instanceof F64) out.from(v);
  else if (out instanceof F64x2) out.from(v);
  else if (out instanceof F64x3) out.from(v);
  else if (out instanceof F64x4) out.from(v);
  else (out as Fixed).from(v);
  return out;
}

function realOne(spec: RealSpec): Real {
  return realFrom(1, spec);
}

function destAdd(a: Real, b: Real, out: Real): Real {
  if (a instanceof Fixed) {
    if (!(b instanceof Fixed) || !(out instanceof Fixed) || a.bits !== b.bits || a.bits !== out.bits) mixedBackends('add');
    out.bn = a.bn + b.bn;
    out.sig = 0;
    return out;
  }
  if (a instanceof F64) {
    if (!(b instanceof F64) || !(out instanceof F64)) mixedBackends('add');
    out.x = a.x + b.x;
    return out;
  }
  if (a instanceof F64x2) {
    if (!(b instanceof F64x2) || !(out instanceof F64x2)) mixedBackends('add');
    F64x2.add(a, b, out);
    return out;
  }
  if (a instanceof F64x3) {
    if (!(b instanceof F64x3) || !(out instanceof F64x3)) mixedBackends('add');
    F64x3.add(a, b, out);
    return out;
  }
  if (a instanceof F64x4) {
    if (!(b instanceof F64x4) || !(out instanceof F64x4)) mixedBackends('add');
    F64x4.add(a, b, out);
    return out;
  }
  throw new TypeError('expected a Real value');
}

function destSub(a: Real, b: Real, out: Real): Real {
  if (a instanceof Fixed) {
    if (!(b instanceof Fixed) || !(out instanceof Fixed) || a.bits !== b.bits || a.bits !== out.bits) mixedBackends('sub');
    out.bn = a.bn - b.bn;
    out.sig = 0;
    return out;
  }
  if (a instanceof F64) {
    if (!(b instanceof F64) || !(out instanceof F64)) mixedBackends('sub');
    out.x = a.x - b.x;
    return out;
  }
  if (a instanceof F64x2) {
    if (!(b instanceof F64x2) || !(out instanceof F64x2)) mixedBackends('sub');
    F64x2.sub(a, b, out);
    return out;
  }
  if (a instanceof F64x3) {
    if (!(b instanceof F64x3) || !(out instanceof F64x3)) mixedBackends('sub');
    F64x3.sub(a, b, out);
    return out;
  }
  if (a instanceof F64x4) {
    if (!(b instanceof F64x4) || !(out instanceof F64x4)) mixedBackends('sub');
    F64x4.sub(a, b, out);
    return out;
  }
  throw new TypeError('expected a Real value');
}

function destMul(a: Real, b: Real, out: Real): Real {
  if (a instanceof Fixed) {
    if (!(b instanceof Fixed) || !(out instanceof Fixed) || a.bits !== b.bits || a.bits !== out.bits) mixedBackends('mul');
    out.bn = (a.bn * b.bn) >> a.sh;
    out.sig = 0;
    return out;
  }
  if (a instanceof F64) {
    if (!(b instanceof F64) || !(out instanceof F64)) mixedBackends('mul');
    out.x = a.x * b.x;
    return out;
  }
  if (a instanceof F64x2) {
    if (!(b instanceof F64x2) || !(out instanceof F64x2)) mixedBackends('mul');
    F64x2.mul(a, b, out);
    return out;
  }
  if (a instanceof F64x3) {
    if (!(b instanceof F64x3) || !(out instanceof F64x3)) mixedBackends('mul');
    F64x3.mul(a, b, out);
    return out;
  }
  if (a instanceof F64x4) {
    if (!(b instanceof F64x4) || !(out instanceof F64x4)) mixedBackends('mul');
    F64x4.mul(a, b, out);
    return out;
  }
  throw new TypeError('expected a Real value');
}

function destDiv(a: Real, b: Real, out: Real): Real {
  if (a instanceof Fixed) {
    if (!(b instanceof Fixed) || !(out instanceof Fixed) || a.bits !== b.bits || a.bits !== out.bits) mixedBackends('div');
    const yBn = b.bn;
    if (yBn === 0n) throw new RangeError('Fixed.div: division by zero');
    out.bn = (a.bn << a.sh) / yBn;
    out.sig = 0;
    return out;
  }
  if (a instanceof F64) {
    if (!(b instanceof F64) || !(out instanceof F64)) mixedBackends('div');
    out.x = a.x / b.x;
    return out;
  }
  if (a instanceof F64x2) {
    if (!(b instanceof F64x2) || !(out instanceof F64x2)) mixedBackends('div');
    F64x2.div(a, b, out);
    return out;
  }
  if (a instanceof F64x3) {
    if (!(b instanceof F64x3) || !(out instanceof F64x3)) mixedBackends('div');
    F64x3.div(a, b, out);
    return out;
  }
  if (a instanceof F64x4) {
    if (!(b instanceof F64x4) || !(out instanceof F64x4)) mixedBackends('div');
    F64x4.div(a, b, out);
    return out;
  }
  throw new TypeError('expected a Real value');
}

function destUn(
  op: 'sqrt' | 'abs' | 'neg' | 'inv' | 'sqr',
  a: Real,
  out: Real,
): Real {
  if (a instanceof Fixed) {
    if (!(out instanceof Fixed) || a.bits !== out.bits) mixedBackends(op);
    Fixed[op](a, out);
    return out;
  }
  if (a instanceof F64) {
    if (!(out instanceof F64)) mixedBackends(op);
    F64[op](a, out);
    return out;
  }
  if (a instanceof F64x2) {
    if (!(out instanceof F64x2)) mixedBackends(op);
    F64x2[op](a, out);
    return out;
  }
  if (a instanceof F64x3) {
    if (!(out instanceof F64x3)) mixedBackends(op);
    F64x3[op](a, out);
    return out;
  }
  if (a instanceof F64x4) {
    if (!(out instanceof F64x4)) mixedBackends(op);
    F64x4[op](a, out);
    return out;
  }
  throw new TypeError('expected a Real value');
}

/** Allocate a copy of `x` on the same backend. */
export function clone(x: Real): Real {
  return asBackend(x).clone();
}

const RealFn = RealCtor as RealConstructor;
RealFn.from = realFrom;
RealFn.One = realOne;
RealFn.clone = clone;
RealFn.add = destAdd;
RealFn.sub = destSub;
RealFn.mul = destMul;
RealFn.div = destDiv;
RealFn.sqrt = (a, out) => destUn('sqrt', a, out);
RealFn.abs = (a, out) => destUn('abs', a, out);
RealFn.neg = (a, out) => destUn('neg', a, out);
RealFn.inv = (a, out) => destUn('inv', a, out);
RealFn.sqr = (a, out) => destUn('sqr', a, out);

/** Allocate a zero of the chosen backend. */
export const Real: RealConstructor = RealFn;

function allocUn(op: 'sqrt' | 'abs' | 'neg' | 'inv' | 'sqr', a: Real): Real {
  const out = clone(a);
  return destUn(op, a, out);
}

/** Allocate `a + b`. Inputs stay unchanged. */
export function add(a: Real, b: Real): Real {
  return destAdd(a, b, clone(a));
}

/** Allocate `a - b`. Inputs stay unchanged. */
export function sub(a: Real, b: Real): Real {
  return destSub(a, b, clone(a));
}

/** Allocate `a * b`. Inputs stay unchanged. */
export function mul(a: Real, b: Real): Real {
  return destMul(a, b, clone(a));
}

/** Allocate `a / b`. Inputs stay unchanged. */
export function div(a: Real, b: Real): Real {
  return destDiv(a, b, clone(a));
}

/** Allocate `sqrt(a)`. Input stays unchanged. */
export function sqrt(a: Real): Real {
  return allocUn('sqrt', a);
}

/** Allocate `|a|`. Input stays unchanged. */
export function abs(a: Real): Real {
  return allocUn('abs', a);
}

/** Allocate `-a`. Input stays unchanged. */
export function neg(a: Real): Real {
  return allocUn('neg', a);
}

/** Allocate `1 / a`. Input stays unchanged. */
export function inv(a: Real): Real {
  return allocUn('inv', a);
}

/** Allocate `a * a`. Input stays unchanged. */
export function sqr(a: Real): Real {
  return allocUn('sqr', a);
}

/** Compare two same-backend values. Returns `-1 | 0 | 1`. */
export function cmp(a: Real, b: Real): int {
  assertSameBackend(a, b, 'cmp');
  return asBackend(a).cmp(asBackend(b) as any);
}

/** Fused Mandelbrot step `(x, y) <- (x + i y)^2 + (cx + i cy)`. Mutates `zx` and `zy`. */
export function csqrAdd(spec: RealSpec): (zx: Real, zy: Real, xx: Real, yy: Real, xy: Real, cx: Real, cy: Real) => void {
  const tier = resolveTier(spec);
  if (tier === 'f64') return (x, y, xx, yy, xy, cx, cy) => F64.csqrAdd(x as F64, y as F64, xx as F64, yy as F64, xy as F64, cx as F64, cy as F64);
  if (tier === 'f64x2') return (x, y, xx, yy, xy, cx, cy) => F64x2.csqrAdd(x as F64x2, y as F64x2, xx as F64x2, yy as F64x2, xy as F64x2, cx as F64x2, cy as F64x2);
  if (tier === 'f64x3') return (x, y, xx, yy, xy, cx, cy) => F64x3.csqrAdd(x as F64x3, y as F64x3, xx as F64x3, yy as F64x3, xy as F64x3, cx as F64x3, cy as F64x3);
  if (tier === 'f64x4') return (x, y, xx, yy, xy, cx, cy) => F64x4.csqrAdd(x as F64x4, y as F64x4, xx as F64x4, yy as F64x4, xy as F64x4, cx as F64x4, cy as F64x4);
  return (x, y, xx, yy, xy, cx, cy) => Fixed.csqrAdd(x as Fixed, y as Fixed, xx as Fixed, yy as Fixed, xy as Fixed, cx as Fixed, cy as Fixed);
}