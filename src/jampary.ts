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
 * Mixed backends throw. Transcendentals live in the optional `jampary/math` module.
 */
import { F64 } from './f64';
import { F64x2 } from './f64x2';
import { F64x3 } from './f64x3';
import { F64x4 } from './f64x4';
import { Fixed } from './fixed';
import { mixedBackends } from './parse';

type float = number;
type int = number;

/** Digit count or explicit backend name. */
export type RealSpec = int | BackendTier;

/** Concrete CPU precision tier. */
export type BackendTier = 'f64' | 'f64x2' | 'f64x3' | 'f64x4' | 'fixed';

/** Any high-precision scalar produced by `Real`. */
export type RealValue = F64 | F64x2 | F64x3 | F64x4 | Fixed;

/** Values accepted by `Real.from` and instance `from`. */
export type RealInput = RealValue | float | string | bigint;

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
  if (typeof spec === 'number') return Fixed.bitsForDigits(Math.max(2, spec | 0), true);
  return Fixed.DEFAULT_BITS;
}

function alloc(spec: RealSpec): RealValue {
  const tier = resolveTier(spec);
  if (tier === 'f64') return new F64();
  if (tier === 'f64x2') return new F64x2();
  if (tier === 'f64x3') return new F64x3();
  if (tier === 'f64x4') return new F64x4();
  return new Fixed(0n, fixedBitsFor(spec), 0);
}

export function tierOf(x: RealValue): BackendTier {
  if (x instanceof F64) return 'f64';
  if (x instanceof F64x2) return 'f64x2';
  if (x instanceof F64x3) return 'f64x3';
  if (x instanceof F64x4) return 'f64x4';
  if (x instanceof Fixed) return 'fixed';
  throw new TypeError('expected a Real value');
}

export function assertSameBackend(a: RealValue, b: RealValue, op: string): void {
  if (tierOf(a) !== tierOf(b)) mixedBackends(op);
  if (a instanceof Fixed && b instanceof Fixed && a.bits !== b.bits) mixedBackends(op);
}

function RealCtor(spec: RealSpec): RealValue {
  return alloc(spec);
}

export interface RealConstructor {
  (spec: RealSpec): RealValue;
  from(v: RealInput, spec: RealSpec): RealValue;
  One(spec: RealSpec): RealValue;
  clone(x: RealValue): RealValue;
  add(a: RealValue, b: RealValue, out: RealValue): RealValue;
  sub(a: RealValue, b: RealValue, out: RealValue): RealValue;
  mul(a: RealValue, b: RealValue, out: RealValue): RealValue;
  div(a: RealValue, b: RealValue, out: RealValue): RealValue;
  sqrt(a: RealValue, out: RealValue): RealValue;
  abs(a: RealValue, out: RealValue): RealValue;
  neg(a: RealValue, out: RealValue): RealValue;
  inv(a: RealValue, out: RealValue): RealValue;
  sqr(a: RealValue, out: RealValue): RealValue;
}

function realFrom(v: RealInput, spec: RealSpec): RealValue {
  const out = alloc(spec);
  if (out instanceof F64) out.from(v);
  else if (out instanceof F64x2) out.from(v);
  else if (out instanceof F64x3) out.from(v);
  else if (out instanceof F64x4) out.from(v);
  else (out as Fixed).from(v);
  return out;
}

function realOne(spec: RealSpec): RealValue {
  return realFrom(1, spec);
}

function destBin(
  op: 'add' | 'sub' | 'mul' | 'div',
  a: RealValue,
  b: RealValue,
  out: RealValue,
): RealValue {
  assertSameBackend(a, b, op);
  assertSameBackend(a, out, op);
  if (a instanceof F64) {
    F64[op](a, b as F64, out as F64);
  } else if (a instanceof F64x2) {
    F64x2[op](a, b as F64x2, out as F64x2);
  } else if (a instanceof F64x3) {
    F64x3[op](a, b as F64x3, out as F64x3);
  } else if (a instanceof F64x4) {
    F64x4[op](a, b as F64x4, out as F64x4);
  } else {
    Fixed[op](a as Fixed, b as Fixed, out as Fixed);
  }
  return out;
}

function destUn(
  op: 'sqrt' | 'abs' | 'neg' | 'inv' | 'sqr',
  a: RealValue,
  out: RealValue,
): RealValue {
  assertSameBackend(a, out, op);
  if (a instanceof F64) {
    F64[op](a, out as F64);
  } else if (a instanceof F64x2) {
    F64x2[op](a, out as F64x2);
  } else if (a instanceof F64x3) {
    F64x3[op](a, out as F64x3);
  } else if (a instanceof F64x4) {
    F64x4[op](a, out as F64x4);
  } else {
    Fixed[op](a as Fixed, out as Fixed);
  }
  return out;
}

/** Allocate a copy of `x` on the same backend. */
export function clone(x: RealValue): RealValue {
  if (x instanceof F64) return x.clone();
  if (x instanceof F64x2) return x.clone();
  if (x instanceof F64x3) return x.clone();
  if (x instanceof F64x4) return x.clone();
  return (x as Fixed).clone();
}

const RealFn = RealCtor as RealConstructor;
RealFn.from = realFrom;
RealFn.One = realOne;
RealFn.clone = clone;
RealFn.add = (a, b, out) => destBin('add', a, b, out);
RealFn.sub = (a, b, out) => destBin('sub', a, b, out);
RealFn.mul = (a, b, out) => destBin('mul', a, b, out);
RealFn.div = (a, b, out) => destBin('div', a, b, out);
RealFn.sqrt = (a, out) => destUn('sqrt', a, out);
RealFn.abs = (a, out) => destUn('abs', a, out);
RealFn.neg = (a, out) => destUn('neg', a, out);
RealFn.inv = (a, out) => destUn('inv', a, out);
RealFn.sqr = (a, out) => destUn('sqr', a, out);

/** Allocate a zero of the chosen backend. */
export const Real: RealConstructor = RealFn;

function allocBin(op: 'add' | 'sub' | 'mul' | 'div', a: RealValue, b: RealValue): RealValue {
  const out = clone(a);
  return destBin(op, a, b, out);
}

function allocUn(op: 'sqrt' | 'abs' | 'neg' | 'inv' | 'sqr', a: RealValue): RealValue {
  const out = clone(a);
  return destUn(op, a, out);
}

/** Allocate `a + b`. Inputs stay unchanged. */
export function add(a: RealValue, b: RealValue): RealValue {
  return allocBin('add', a, b);
}

/** Allocate `a - b`. Inputs stay unchanged. */
export function sub(a: RealValue, b: RealValue): RealValue {
  return allocBin('sub', a, b);
}

/** Allocate `a * b`. Inputs stay unchanged. */
export function mul(a: RealValue, b: RealValue): RealValue {
  return allocBin('mul', a, b);
}

/** Allocate `a / b`. Inputs stay unchanged. */
export function div(a: RealValue, b: RealValue): RealValue {
  return allocBin('div', a, b);
}

/** Allocate `sqrt(a)`. Input stays unchanged. */
export function sqrt(a: RealValue): RealValue {
  return allocUn('sqrt', a);
}

/** Allocate `|a|`. Input stays unchanged. */
export function abs(a: RealValue): RealValue {
  return allocUn('abs', a);
}

/** Allocate `-a`. Input stays unchanged. */
export function neg(a: RealValue): RealValue {
  return allocUn('neg', a);
}

/** Allocate `1 / a`. Input stays unchanged. */
export function inv(a: RealValue): RealValue {
  return allocUn('inv', a);
}

/** Allocate `a * a`. Input stays unchanged. */
export function sqr(a: RealValue): RealValue {
  return allocUn('sqr', a);
}

/** Compare two same-backend values. Returns `-1 | 0 | 1`. */
export function cmp(a: RealValue, b: RealValue): int {
  assertSameBackend(a, b, 'cmp');
  if (a instanceof F64) return a.cmp(b as F64);
  if (a instanceof F64x2) return a.cmp(b as F64x2);
  if (a instanceof F64x3) return a.cmp(b as F64x3);
  if (a instanceof F64x4) return a.cmp(b as F64x4);
  return (a as Fixed).cmp(b as Fixed);
}

/** Fused Mandelbrot step `(zx, zy) <- (zx + i zy)^2 + (cx + i cy)`. Mutates `zx` and `zy`. */
export function csqrAdd(zx: RealValue, zy: RealValue, cx: RealValue, cy: RealValue): void {
  assertSameBackend(zx, zy, 'csqrAdd');
  assertSameBackend(zx, cx, 'csqrAdd');
  assertSameBackend(zx, cy, 'csqrAdd');
  if (zx instanceof F64) {
    F64.csqrAdd(zx, zy as F64, cx as F64, cy as F64);
  } else if (zx instanceof F64x2) {
    F64x2.csqrAdd(zx, zy as F64x2, cx as F64x2, cy as F64x2);
  } else if (zx instanceof F64x3) {
    F64x3.csqrAdd(zx, zy as F64x3, cx as F64x3, cy as F64x3);
  } else if (zx instanceof F64x4) {
    F64x4.csqrAdd(zx, zy as F64x4, cx as F64x4, cy as F64x4);
  } else {
    Fixed.csqrAdd(zx as Fixed, zy as Fixed, cx as Fixed, cy as Fixed);
  }
}
