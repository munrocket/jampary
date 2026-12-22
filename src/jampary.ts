/**
 * Unified CPU high-precision float module (mirror of GPU `float.wgsl.js`).
 *
 * Unifies a 5-tier CPU precision ladder behind one API with zero-branch ES
 * live-binding dispatch switched only when `setMode(mode)` runs:
 *   - `'auto'`   (default):
 *       - `digits <= 15` → `F64`     (53-bit IEEE float64, 1 × f64)
 *       - `digits <= 26` → `F64x2`     (106-bit IEEE double-double, 2 × f64)
 *       - `digits <= 41` → `F64x3`     (159-bit IEEE triple-double, 3 × f64)
 *       - `digits <= 56` → `F64x4`       (212-bit IEEE quad-double,   4 × f64)
 *       - `digits >  56` → `Fixed`      (64-bit limb-aligned binary `BigInt`)
 *   - `'f64'`: force 53-bit `F64`.
 *   - `'f64x2'`: force 106-bit `F64x2`.
 *   - `'f64x3'`: force 159-bit `F64x3`.
 *   - `'f64x4'`:   force 212-bit `F64x4`.
 *   - `'fixed'`:  force binary `Fixed`.
 *
 * Exports:
 *   - Rounded ops: `add`, `sub`, `mul`, `div`, `exp`, `log`, `pow`, `sin`, `cos`, `cmp`,
 *     `trimToDigits`, `frexp`, `deltaDivScale`, `negLog10Abs`.
 *   - Zero-alloc in-place hot-loop ops: `csqrAdd`, `addInPlace`, `subInPlace`,
 *     `mulInPlace`, `sqrInPlace`, `clone`.
 *   - `createFloat(mode, digits?)`: isolated pre-bound handle (supports `'auto'`
 *     with `digits` to pick `F64` vs `F64x2` vs `F64x3` vs `F64x4` vs `Fixed`).
 */
import { F64 } from './f64';
import { F64x2 } from './f64x2';
import { F64x3 } from './f64x3';
import { F64x4 } from './f64x4';
import { Fixed, FrexpParts, binToNumber } from './fixed';

export { F64, F64x2, F64x3, F64x4, Fixed, FrexpParts };

type float = number;
type int = number;

/** CPU float mode, including `'auto'` tier selection by digit budget. */
export type FloatMode = 'auto' | 'f64' | 'f64x2' | 'f64x3' | 'f64x4' | 'fixed';

/** Concrete CPU precision tier (never `'auto'`). */
export type BackendTier = 'f64' | 'f64x2' | 'f64x3' | 'f64x4' | 'fixed';

/** Any high-precision scalar produced by the unified API. */
export type FloatValue = F64 | F64x2 | F64x3 | F64x4 | Fixed;

/** Values accepted by `float` and the rounded arithmetic ops. */
export type FloatInput =
  | FloatValue
  | float
  | string
  | bigint;

/** Digit/bit budget returned by `rounding(digits)`. */
export interface Rounding {
  digits: int;
  bits: int;
}

/** Rounding argument for camera/view `add`/`sub`/`mul`/`div`. */
export type RoundingArg = int | Rounding;

/** Scalar class used by a precision tier. */
export type FloatBackend = typeof F64 | typeof F64x2 | typeof F64x3 | typeof F64x4 | typeof Fixed;

export type FloatFrom = (v: FloatInput) => FloatValue;
export type FloatBinOp = (a: FloatInput, b: FloatInput, r?: RoundingArg) => FloatValue;
export type FloatUnOp = (a: FloatInput, r?: RoundingArg) => FloatValue;
export type FloatCmp = (a: FloatInput, b: FloatInput) => int;
export type FloatTrim = (v: FloatInput, digits: int) => FloatValue;
export type FloatDelta = (a: FloatInput, b: FloatInput, scaleM: float, scaleE: int) => float;
export type FloatCsqrAdd = (zx: FloatValue, zy: FloatValue, cx: FloatValue, cy: FloatValue) => void;
export type FloatInPlaceBin = (X: FloatValue, Y: FloatValue, out?: FloatValue) => FloatValue;
export type FloatInPlaceUn = (X: FloatValue, out?: FloatValue) => FloatValue;
export type FloatClone = (X: FloatValue, out?: FloatValue) => FloatValue;
export type FloatToNumber = (a: FloatInput) => float;

/** Isolated pre-bound float handle returned by `createFloat`. */
export interface FloatHandle<
  T extends FloatValue = FloatValue,
  M extends BackendTier = BackendTier,
  B extends FloatBackend = FloatBackend,
> {
  mode: M;
  Backend: B;
  bits: int;
  ZERO: T;
  ONE: T;
  zero: () => T;
  scalar: (v: FloatInput) => T;
  float: (v: FloatInput) => T;
  add: (a: FloatInput, b: FloatInput, r?: RoundingArg) => T;
  sub: (a: FloatInput, b: FloatInput, r?: RoundingArg) => T;
  mul: (a: FloatInput, b: FloatInput, r?: RoundingArg) => T;
  div: (a: FloatInput, b: FloatInput, r?: RoundingArg) => T;
  exp: (a: FloatInput, r?: RoundingArg) => T;
  log: (a: FloatInput, r?: RoundingArg) => T;
  sin: (a: FloatInput, r?: RoundingArg) => T;
  cos: (a: FloatInput, r?: RoundingArg) => T;
  pow: (a: FloatInput, b: FloatInput, r?: RoundingArg) => T;
  cmp: (a: FloatInput, b: FloatInput) => int;
  csqrAdd: (zx: T, zy: T, cx: T, cy: T) => void;
  addInPlace: (X: T, Y: T, out?: T) => T;
  subInPlace: (X: T, Y: T, out?: T) => T;
  mulInPlace: (X: T, Y: T, out?: T) => T;
  sqrInPlace: (X: T, out?: T) => T;
  clone: (X: T, out?: T) => T;
  trimToDigits: (v: FloatInput, digits: int) => T;
  deltaDivScale: (a: FloatInput, b: FloatInput, scaleM: float, scaleE: int) => float;
  frexp: (v: FloatInput, out?: FrexpParts) => FrexpParts;
  toNumber: (a: FloatInput) => float;
  rounding: (digits: int) => Rounding;
  negLog10Abs: (hx: FloatInput) => float | null;
}

export const NUM_MAX_DIGITS = F64.MAX_ORBIT_DIGITS;
export const DD_MAX_DIGITS = F64x2.MAX_ORBIT_DIGITS;
export const TD_MAX_DIGITS = F64x3.MAX_ORBIT_DIGITS;
export const QD_MAX_DIGITS = F64x4.MAX_ORBIT_DIGITS;

function roundingDigits(r: RoundingArg | undefined): int {
  return r === undefined ? _precision : (typeof r === 'number' ? r : r.digits);
}

// ---- Fast monomorphic Fixed ops (zero mode checks) -------------------

function fpWorkingBits(): int {
  return _fpBits;
}

function fpAlign(x: Fixed): Fixed {
  const bits = fpWorkingBits();
  if (x.bits !== bits) x.rescale(bits);
  return x;
}

function fpFrom(v: FloatInput): Fixed {
  if (v instanceof Fixed) return fpAlign(v.bits === fpWorkingBits() ? v : Fixed.clone(v));
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) throw new Error(`Invalid number: ${v}`);
    return fpAlign(Fixed.fromNumber(v));
  }
  return fpAlign(Fixed.from(v));
}

function fpRoundResult(x: Fixed, r?: RoundingArg): Fixed {
  if (r === undefined && x.bits === fpWorkingBits()) return x;
  return Fixed.roundToDigits(x, roundingDigits(r));
}

function fpAlignedPair(a: FloatInput, b: FloatInput): { x: Fixed; y: Fixed } | null {
  if (!(a instanceof Fixed) || !(b instanceof Fixed)) return null;
  const bits = fpWorkingBits();
  if (a.bits !== bits || b.bits !== bits) return null;
  return { x: a, y: b };
}

function fpAdd(a: FloatInput, b: FloatInput, r?: RoundingArg): Fixed {
  if (r === undefined && a instanceof Fixed && b instanceof Fixed && a.bits === _fpBits && b.bits === _fpBits) {
    return new Fixed(a.bn + b.bn, _fpBits, 0);
  }
  const aligned = fpAlignedPair(a, b);
  if (aligned !== null) {
    const out = new Fixed(0n, aligned.x.bits, 0);
    Fixed.add(aligned.x, aligned.y, out);
    return fpRoundResult(out, r);
  }
  const x = Fixed.clone(fpFrom(a));
  Fixed.add(x, fpFrom(b), x);
  return fpRoundResult(x, r);
}

function fpSub(a: FloatInput, b: FloatInput, r?: RoundingArg): Fixed {
  if (r === undefined && a instanceof Fixed && b instanceof Fixed && a.bits === _fpBits && b.bits === _fpBits) {
    return new Fixed(a.bn - b.bn, _fpBits, 0);
  }
  const aligned = fpAlignedPair(a, b);
  if (aligned !== null) {
    const out = new Fixed(0n, aligned.x.bits, 0);
    Fixed.sub(aligned.x, aligned.y, out);
    return fpRoundResult(out, r);
  }
  const x = Fixed.clone(fpFrom(a));
  Fixed.sub(x, fpFrom(b), x);
  return fpRoundResult(x, r);
}

function fpMul(a: FloatInput, b: FloatInput, r?: RoundingArg): Fixed {
  if (r === undefined && a instanceof Fixed && b instanceof Fixed && a.bits === _fpBits && b.bits === _fpBits) {
    return new Fixed((a.bn * b.bn) >> _fpShift, _fpBits, 0);
  }
  const aligned = fpAlignedPair(a, b);
  if (aligned !== null) {
    const out = new Fixed(0n, aligned.x.bits, 0);
    Fixed.mul(aligned.x, aligned.y, out);
    return fpRoundResult(out, r);
  }
  const x = Fixed.clone(fpFrom(a));
  Fixed.mul(x, fpFrom(b), x);
  return fpRoundResult(x, r);
}

function fpDiv(a: FloatInput, b: FloatInput, r?: RoundingArg): Fixed {
  if (r === undefined && a instanceof Fixed && b instanceof Fixed && a.bits === _fpBits && b.bits === _fpBits) {
    if (b.bn === 0n) throw new RangeError('Fixed.div: division by zero');
    return new Fixed((a.bn << _fpShift) / b.bn, _fpBits, 0);
  }
  const aligned = fpAlignedPair(a, b);
  if (aligned !== null) {
    const out = new Fixed(0n, aligned.x.bits, 0);
    Fixed.div(aligned.x, aligned.y, out);
    return fpRoundResult(out, r);
  }
  const x = Fixed.clone(fpFrom(a));
  Fixed.div(x, fpFrom(b), x);
  return fpRoundResult(x, r);
}

function fpCmp(a: FloatInput, b: FloatInput): int {
  return Fixed.cmp(
    a instanceof Fixed ? a : fpFrom(a),
    b instanceof Fixed ? b : fpFrom(b),
  );
}

function fpTrim(v: FloatInput, digits: int): Fixed {
  return Fixed.trimToDigits(v instanceof Fixed ? v : fpFrom(v), digits);
}

function fpDeltaDivScale(a: FloatInput, b: FloatInput, scaleM: float, scaleE: int): float {
  return Fixed.deltaDivScale(
    a instanceof Fixed ? a : fpFrom(a),
    b instanceof Fixed ? b : fpFrom(b),
    scaleM,
    scaleE,
  );
}

function fpCsqrAdd(zx: FloatValue, zy: FloatValue, cx: FloatValue, cy: FloatValue): void {
  const x = zx as Fixed, y = zy as Fixed;
  if (x.bits === _fpBits) {
    const rx = x.bn, ry = y.bn;
    x.bn = (((rx - ry) * (rx + ry)) >> _fpShift) + (cx as Fixed).bn;
    y.bn = ((rx * ry) >> _fpShiftM1) + (cy as Fixed).bn;
    return;
  }
  Fixed.csqrAdd(x, y, cx as Fixed, cy as Fixed);
}

function fpAddInPlace(X: FloatValue, Y: FloatValue, out?: FloatValue): FloatValue {
  const x = X as Fixed, y = Y as Fixed;
  const dst = (out !== undefined ? out : x) as Fixed;
  if (x.bits === y.bits) {
    dst.bn = x.bn + y.bn;
    dst.bits = x.bits;
    dst.sig = 0;
    return dst;
  }
  Fixed.add(x, y, dst);
  return dst;
}

function fpSubInPlace(X: FloatValue, Y: FloatValue, out?: FloatValue): FloatValue {
  const x = X as Fixed, y = Y as Fixed;
  const dst = (out !== undefined ? out : x) as Fixed;
  if (x.bits === y.bits) {
    dst.bn = x.bn - y.bn;
    dst.bits = x.bits;
    dst.sig = 0;
    return dst;
  }
  Fixed.sub(x, y, dst);
  return dst;
}

function fpMulInPlace(X: FloatValue, Y: FloatValue, out?: FloatValue): FloatValue {
  const x = X as Fixed, y = Y as Fixed;
  const dst = (out !== undefined ? out : x) as Fixed;
  if (y.bits === _fpBits) {
    dst.bn = (x.bn * y.bn) >> _fpShift;
    dst.bits = x.bits;
    dst.sig = 0;
    return dst;
  }
  Fixed.mul(x, y, dst);
  return dst;
}

function fpSqrInPlace(X: FloatValue, out?: FloatValue): FloatValue {
  const x = X as Fixed;
  const dst = (out !== undefined ? out : x) as Fixed;
  if (x.bits === _fpBits) {
    const xBn = x.bn;
    dst.bn = (xBn * xBn) >> _fpShift;
    dst.bits = _fpBits;
    dst.sig = 0;
    return dst;
  }
  Fixed.sqr(x, dst);
  return dst;
}

function fpClone(X: FloatValue, out?: FloatValue): FloatValue {
  return out !== undefined ? (out as Fixed).copy(X as Fixed) : Fixed.clone(X as Fixed);
}

function fpToNumber(a: FloatInput): float {
  if (a instanceof Fixed) return binToNumber(a.bn, a.bits, a.bits === _fpBits ? _fpDrop64 : undefined);
  if (typeof a === 'number') return a;
  return genericToNumber(a);
}

// ---- Fast monomorphic F64 ops (53-bit, zero mode checks) ---------------

function numFrom(v: FloatInput): F64 {
  if (v instanceof F64) return v;
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) throw new Error(`Invalid number: ${v}`);
    return new F64(v);
  }
  return F64.from(v);
}

function numClone(X: FloatValue, out?: FloatValue): FloatValue {
  if (out instanceof F64) return out.copy(X as F64);
  return F64.clone(X as F64);
}

function add11(a: FloatInput, b: FloatInput): F64 {
  const x = a instanceof F64 ? a : numFrom(a);
  const y = b instanceof F64 ? b : numFrom(b);
  return new F64(x.x + y.x);
}

function sub11(a: FloatInput, b: FloatInput): F64 {
  const x = a instanceof F64 ? a : numFrom(a);
  const y = b instanceof F64 ? b : numFrom(b);
  return new F64(x.x - y.x);
}

function mul11(a: FloatInput, b: FloatInput): F64 {
  const x = a instanceof F64 ? a : numFrom(a);
  const y = b instanceof F64 ? b : numFrom(b);
  return new F64(x.x * y.x);
}

function div11(a: FloatInput, b: FloatInput): F64 {
  const x = a instanceof F64 ? a : numFrom(a);
  const y = b instanceof F64 ? b : numFrom(b);
  return new F64(x.x / y.x);
}

function numCmp(a: FloatInput, b: FloatInput): int {
  return F64.cmp(a instanceof F64 ? a : numFrom(a), b instanceof F64 ? b : numFrom(b));
}

function numTrim(v: FloatInput, digits: int): F64 {
  return F64.trimToDigits(v instanceof F64 ? v : numFrom(v), digits);
}

function numDeltaDivScale(a: FloatInput, b: FloatInput, scaleM: float, scaleE: int): float {
  return F64.deltaDivScale(a instanceof F64 ? a : numFrom(a), b instanceof F64 ? b : numFrom(b), scaleM, scaleE);
}

function numCsqrAdd(zx: FloatValue, zy: FloatValue, cx: FloatValue, cy: FloatValue): void {
  F64.csqrAdd(zx as F64, zy as F64, cx as F64, cy as F64);
}

function numAddInPlace(X: FloatValue, Y: FloatValue, out?: FloatValue): FloatValue {
  const dst = (out !== undefined ? out : X) as F64;
  F64.add(X as F64, Y as F64, dst);
  return dst;
}

function numSubInPlace(X: FloatValue, Y: FloatValue, out?: FloatValue): FloatValue {
  const dst = (out !== undefined ? out : X) as F64;
  F64.sub(X as F64, Y as F64, dst);
  return dst;
}

function numMulInPlace(X: FloatValue, Y: FloatValue, out?: FloatValue): FloatValue {
  const dst = (out !== undefined ? out : X) as F64;
  F64.mul(X as F64, Y as F64, dst);
  return dst;
}

function numSqrInPlace(X: FloatValue, out?: FloatValue): FloatValue {
  const dst = (out !== undefined ? out : X) as F64;
  F64.sqr(X as F64, dst);
  return dst;
}

// ---- Fast monomorphic F64x2 ops (106-bit, zero mode checks) --------------

function ddFrom(v: FloatInput): F64x2 {
  if (v instanceof F64x2) return v;
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) throw new Error(`Invalid number: ${v}`);
    return new F64x2(v, 0.0);
  }
  return F64x2.from(v);
}

function ddClone(X: FloatValue, out?: FloatValue): FloatValue {
  if (out instanceof F64x2) return out.copy(X as F64x2);
  return F64x2.clone(X as F64x2);
}

function add22(a: FloatInput, b: FloatInput): F64x2 {
  const out = new F64x2();
  F64x2.add(a instanceof F64x2 ? a : ddFrom(a), b instanceof F64x2 ? b : ddFrom(b), out);
  return out;
}

function sub22(a: FloatInput, b: FloatInput): F64x2 {
  const out = new F64x2();
  F64x2.sub(a instanceof F64x2 ? a : ddFrom(a), b instanceof F64x2 ? b : ddFrom(b), out);
  return out;
}

function mul22(a: FloatInput, b: FloatInput): F64x2 {
  const out = new F64x2();
  F64x2.mul(a instanceof F64x2 ? a : ddFrom(a), b instanceof F64x2 ? b : ddFrom(b), out);
  return out;
}

function div22(a: FloatInput, b: FloatInput): F64x2 {
  const out = new F64x2();
  F64x2.div(a instanceof F64x2 ? a : ddFrom(a), b instanceof F64x2 ? b : ddFrom(b), out);
  return out;
}

function ddCmp(a: FloatInput, b: FloatInput): int {
  return F64x2.cmp(a instanceof F64x2 ? a : ddFrom(a), b instanceof F64x2 ? b : ddFrom(b));
}

function ddTrim(v: FloatInput, digits: int): F64x2 {
  return F64x2.trimToDigits(v instanceof F64x2 ? v : ddFrom(v), digits);
}

function ddDeltaDivScale(a: FloatInput, b: FloatInput, scaleM: float, scaleE: int): float {
  return F64x2.deltaDivScale(a instanceof F64x2 ? a : ddFrom(a), b instanceof F64x2 ? b : ddFrom(b), scaleM, scaleE);
}

function ddCsqrAdd(zx: FloatValue, zy: FloatValue, cx: FloatValue, cy: FloatValue): void {
  F64x2.csqrAdd(zx as F64x2, zy as F64x2, cx as F64x2, cy as F64x2);
}

function ddAddInPlace(X: FloatValue, Y: FloatValue, out?: FloatValue): FloatValue {
  const dst = (out !== undefined ? out : X) as F64x2;
  F64x2.add(X as F64x2, Y as F64x2, dst);
  return dst;
}

function ddSubInPlace(X: FloatValue, Y: FloatValue, out?: FloatValue): FloatValue {
  const dst = (out !== undefined ? out : X) as F64x2;
  F64x2.sub(X as F64x2, Y as F64x2, dst);
  return dst;
}

function ddMulInPlace(X: FloatValue, Y: FloatValue, out?: FloatValue): FloatValue {
  const dst = (out !== undefined ? out : X) as F64x2;
  F64x2.mul(X as F64x2, Y as F64x2, dst);
  return dst;
}

function ddSqrInPlace(X: FloatValue, out?: FloatValue): FloatValue {
  const dst = (out !== undefined ? out : X) as F64x2;
  F64x2.sqr(X as F64x2, dst);
  return dst;
}

// ---- Fast monomorphic F64x3 ops (159-bit, zero mode checks) --------------

function tdFrom(v: FloatInput): F64x3 {
  if (v instanceof F64x3) return v;
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) throw new Error(`Invalid number: ${v}`);
    return new F64x3(v, 0.0, 0.0);
  }
  return F64x3.from(v);
}

function tdClone(X: FloatValue, out?: FloatValue): FloatValue {
  if (out instanceof F64x3) return out.copy(X as F64x3);
  return F64x3.clone(X as F64x3);
}

function add33(a: FloatInput, b: FloatInput): F64x3 {
  const out = new F64x3();
  F64x3.add(a instanceof F64x3 ? a : tdFrom(a), b instanceof F64x3 ? b : tdFrom(b), out);
  return out;
}

function sub33(a: FloatInput, b: FloatInput): F64x3 {
  const out = new F64x3();
  F64x3.sub(a instanceof F64x3 ? a : tdFrom(a), b instanceof F64x3 ? b : tdFrom(b), out);
  return out;
}

function mul33(a: FloatInput, b: FloatInput): F64x3 {
  const out = new F64x3();
  F64x3.mul(a instanceof F64x3 ? a : tdFrom(a), b instanceof F64x3 ? b : tdFrom(b), out);
  return out;
}

function div33(a: FloatInput, b: FloatInput): F64x3 {
  const out = new F64x3();
  F64x3.div(a instanceof F64x3 ? a : tdFrom(a), b instanceof F64x3 ? b : tdFrom(b), out);
  return out;
}

function tdCmpOp(a: FloatInput, b: FloatInput): int {
  return F64x3.cmp(a instanceof F64x3 ? a : tdFrom(a), b instanceof F64x3 ? b : tdFrom(b));
}

function tdTrim(v: FloatInput, digits: int): F64x3 {
  return F64x3.trimToDigits(v instanceof F64x3 ? v : tdFrom(v), digits);
}

function tdDeltaDivScale(a: FloatInput, b: FloatInput, scaleM: float, scaleE: int): float {
  return F64x3.deltaDivScale(a instanceof F64x3 ? a : tdFrom(a), b instanceof F64x3 ? b : tdFrom(b), scaleM, scaleE);
}

function tdCsqrAdd(zx: FloatValue, zy: FloatValue, cx: FloatValue, cy: FloatValue): void {
  F64x3.csqrAdd(zx as F64x3, zy as F64x3, cx as F64x3, cy as F64x3);
}

function tdAddInPlace(X: FloatValue, Y: FloatValue, out?: FloatValue): FloatValue {
  const dst = (out !== undefined ? out : X) as F64x3;
  F64x3.add(X as F64x3, Y as F64x3, dst);
  return dst;
}

function tdSubInPlace(X: FloatValue, Y: FloatValue, out?: FloatValue): FloatValue {
  const dst = (out !== undefined ? out : X) as F64x3;
  F64x3.sub(X as F64x3, Y as F64x3, dst);
  return dst;
}

function tdMulInPlace(X: FloatValue, Y: FloatValue, out?: FloatValue): FloatValue {
  const dst = (out !== undefined ? out : X) as F64x3;
  F64x3.mul(X as F64x3, Y as F64x3, dst);
  return dst;
}

function tdSqrInPlace(X: FloatValue, out?: FloatValue): FloatValue {
  const dst = (out !== undefined ? out : X) as F64x3;
  F64x3.sqr(X as F64x3, dst);
  return dst;
}

// ---- Fast monomorphic F64x4 ops (212-bit, zero mode checks) ----------------

function qdFrom(v: FloatInput): F64x4 {
  if (v instanceof F64x4) return v;
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) throw new Error(`Invalid number: ${v}`);
    return new F64x4(v, 0.0, 0.0, 0.0);
  }
  return F64x4.from(v);
}

function qdClone(X: FloatValue, out?: FloatValue): FloatValue {
  if (out instanceof F64x4) return out.copy(X as F64x4);
  return F64x4.clone(X as F64x4);
}

function add44(a: FloatInput, b: FloatInput): F64x4 {
  const out = new F64x4();
  F64x4.add(a instanceof F64x4 ? a : qdFrom(a), b instanceof F64x4 ? b : qdFrom(b), out);
  return out;
}

function sub44(a: FloatInput, b: FloatInput): F64x4 {
  const out = new F64x4();
  F64x4.sub(a instanceof F64x4 ? a : qdFrom(a), b instanceof F64x4 ? b : qdFrom(b), out);
  return out;
}

function mul44(a: FloatInput, b: FloatInput): F64x4 {
  const out = new F64x4();
  F64x4.mul(a instanceof F64x4 ? a : qdFrom(a), b instanceof F64x4 ? b : qdFrom(b), out);
  return out;
}

function div44(a: FloatInput, b: FloatInput): F64x4 {
  const out = new F64x4();
  F64x4.div(a instanceof F64x4 ? a : qdFrom(a), b instanceof F64x4 ? b : qdFrom(b), out);
  return out;
}

function qdCmpOp(a: FloatInput, b: FloatInput): int {
  return F64x4.cmp(a instanceof F64x4 ? a : qdFrom(a), b instanceof F64x4 ? b : qdFrom(b));
}

function qdTrim(v: FloatInput, digits: int): F64x4 {
  return F64x4.trimToDigits(v instanceof F64x4 ? v : qdFrom(v), digits);
}

function qdDeltaDivScale(a: FloatInput, b: FloatInput, scaleM: float, scaleE: int): float {
  return F64x4.deltaDivScale(a instanceof F64x4 ? a : qdFrom(a), b instanceof F64x4 ? b : qdFrom(b), scaleM, scaleE);
}

function qdCsqrAdd(zx: FloatValue, zy: FloatValue, cx: FloatValue, cy: FloatValue): void {
  F64x4.csqrAdd(zx as F64x4, zy as F64x4, cx as F64x4, cy as F64x4);
}

function qdAddInPlace(X: FloatValue, Y: FloatValue, out?: FloatValue): FloatValue {
  const dst = (out !== undefined ? out : X) as F64x4;
  F64x4.add(X as F64x4, Y as F64x4, dst);
  return dst;
}

function qdSubInPlace(X: FloatValue, Y: FloatValue, out?: FloatValue): FloatValue {
  const dst = (out !== undefined ? out : X) as F64x4;
  F64x4.sub(X as F64x4, Y as F64x4, dst);
  return dst;
}

function qdMulInPlace(X: FloatValue, Y: FloatValue, out?: FloatValue): FloatValue {
  const dst = (out !== undefined ? out : X) as F64x4;
  F64x4.mul(X as F64x4, Y as F64x4, dst);
  return dst;
}

function qdSqrInPlace(X: FloatValue, out?: FloatValue): FloatValue {
  const dst = (out !== undefined ? out : X) as F64x4;
  F64x4.sqr(X as F64x4, dst);
  return dst;
}

function numExp(a: FloatInput): F64 {
  const out = new F64();
  F64.exp(a instanceof F64 ? a : numFrom(a), out);
  return out;
}
function numLog(a: FloatInput): F64 {
  const out = new F64();
  F64.log(a instanceof F64 ? a : numFrom(a), out);
  return out;
}
function numSin(a: FloatInput): F64 {
  const out = new F64();
  F64.sin(a instanceof F64 ? a : numFrom(a), out);
  return out;
}
function numCos(a: FloatInput): F64 {
  const out = new F64();
  F64.cos(a instanceof F64 ? a : numFrom(a), out);
  return out;
}
function numPow(a: FloatInput, b: FloatInput): F64 {
  const out = new F64();
  F64.pow(a instanceof F64 ? a : numFrom(a), b instanceof F64 ? b : numFrom(b), out);
  return out;
}

function ddExp(a: FloatInput): F64x2 {
  const out = new F64x2();
  F64x2.exp(a instanceof F64x2 ? a : ddFrom(a), out);
  return out;
}
function ddLog(a: FloatInput): F64x2 {
  const out = new F64x2();
  F64x2.log(a instanceof F64x2 ? a : ddFrom(a), out);
  return out;
}
function ddSin(a: FloatInput): F64x2 {
  const out = new F64x2();
  F64x2.sin(a instanceof F64x2 ? a : ddFrom(a), out);
  return out;
}
function ddCos(a: FloatInput): F64x2 {
  const out = new F64x2();
  F64x2.cos(a instanceof F64x2 ? a : ddFrom(a), out);
  return out;
}
function ddPow(a: FloatInput, b: FloatInput): F64x2 {
  const out = new F64x2();
  F64x2.pow(a instanceof F64x2 ? a : ddFrom(a), b instanceof F64x2 ? b : ddFrom(b), out);
  return out;
}

function tdExp(a: FloatInput): F64x3 {
  const out = new F64x3();
  F64x3.exp(a instanceof F64x3 ? a : tdFrom(a), out);
  return out;
}
function tdLog(a: FloatInput): F64x3 {
  const out = new F64x3();
  F64x3.log(a instanceof F64x3 ? a : tdFrom(a), out);
  return out;
}
function tdSin(a: FloatInput): F64x3 {
  const out = new F64x3();
  F64x3.sin(a instanceof F64x3 ? a : tdFrom(a), out);
  return out;
}
function tdCos(a: FloatInput): F64x3 {
  const out = new F64x3();
  F64x3.cos(a instanceof F64x3 ? a : tdFrom(a), out);
  return out;
}
function tdPow(a: FloatInput, b: FloatInput): F64x3 {
  const out = new F64x3();
  F64x3.pow(a instanceof F64x3 ? a : tdFrom(a), b instanceof F64x3 ? b : tdFrom(b), out);
  return out;
}

function qdExp(a: FloatInput): F64x4 {
  const out = new F64x4();
  F64x4.exp(a instanceof F64x4 ? a : qdFrom(a), out);
  return out;
}
function qdLog(a: FloatInput): F64x4 {
  const out = new F64x4();
  F64x4.log(a instanceof F64x4 ? a : qdFrom(a), out);
  return out;
}
function qdSin(a: FloatInput): F64x4 {
  const out = new F64x4();
  F64x4.sin(a instanceof F64x4 ? a : qdFrom(a), out);
  return out;
}
function qdCos(a: FloatInput): F64x4 {
  const out = new F64x4();
  F64x4.cos(a instanceof F64x4 ? a : qdFrom(a), out);
  return out;
}
function qdPow(a: FloatInput, b: FloatInput): F64x4 {
  const out = new F64x4();
  F64x4.pow(a instanceof F64x4 ? a : qdFrom(a), b instanceof F64x4 ? b : qdFrom(b), out);
  return out;
}

function fpExp(a: FloatInput, r?: RoundingArg): Fixed {
  if (r === undefined && a instanceof Fixed && a.bits === _fpBits) {
    const out = new Fixed(0n, _fpBits, 0);
    Fixed.exp(a, out);
    return out;
  }
  const out = new Fixed(0n, fpWorkingBits());
  Fixed.exp(fpFrom(a), out);
  return fpRoundResult(out, r);
}
function fpLog(a: FloatInput, r?: RoundingArg): Fixed {
  if (r === undefined && a instanceof Fixed && a.bits === _fpBits) {
    const out = new Fixed(0n, _fpBits, 0);
    Fixed.log(a, out);
    return out;
  }
  const out = new Fixed(0n, fpWorkingBits());
  Fixed.log(fpFrom(a), out);
  return fpRoundResult(out, r);
}
function fpSin(a: FloatInput, r?: RoundingArg): Fixed {
  if (r === undefined && a instanceof Fixed && a.bits === _fpBits) {
    const out = new Fixed(0n, _fpBits, 0);
    Fixed.sin(a, out);
    return out;
  }
  const out = new Fixed(0n, fpWorkingBits());
  Fixed.sin(fpFrom(a), out);
  return fpRoundResult(out, r);
}
function fpCos(a: FloatInput, r?: RoundingArg): Fixed {
  if (r === undefined && a instanceof Fixed && a.bits === _fpBits) {
    const out = new Fixed(0n, _fpBits, 0);
    Fixed.cos(a, out);
    return out;
  }
  const out = new Fixed(0n, fpWorkingBits());
  Fixed.cos(fpFrom(a), out);
  return fpRoundResult(out, r);
}
function fpPow(a: FloatInput, b: FloatInput, r?: RoundingArg): Fixed {
  const out = new Fixed(0n, fpWorkingBits());
  Fixed.pow(fpFrom(a), fpFrom(b), out);
  return fpRoundResult(out, r);
}

// ---- Mode state & swappable zero-branch live-binding exports --------------

let _mode: FloatMode = 'auto';
let _precision: int = 16;
let _fpBits: int = Fixed.bitsForDigits(16, true);
let _fpShift: bigint = BigInt(_fpBits);
let _fpShiftM1: bigint = BigInt(_fpBits - 1);
let _fpDrop64: bigint = BigInt(_fpBits - 64);

function genericToNumber(a: FloatInput): float {
  if (typeof a === 'number') return a;
  if (a instanceof F64 || a instanceof F64x2 || a instanceof F64x3 || a instanceof F64x4 || a instanceof Fixed) return a.toNumber();
  return float(a).toNumber();
}

function numToNumber(a: FloatInput): float {
  if (a instanceof F64) return a.x;
  if (typeof a === 'number') return a;
  return genericToNumber(a);
}

function ddToNumber(a: FloatInput): float {
  if (a instanceof F64x2) return a.hi;
  if (typeof a === 'number') return a;
  return genericToNumber(a);
}

function tdToNumber(a: FloatInput): float {
  if (a instanceof F64x3) return a.x0;
  if (typeof a === 'number') return a;
  return genericToNumber(a);
}

function qdToNumber(a: FloatInput): float {
  if (a instanceof F64x4) return a.x0;
  if (typeof a === 'number') return a;
  return genericToNumber(a);
}

export let ZERO: FloatValue = F64x2.Zero;
export let ONE: FloatValue = F64x2.One;

export let float: FloatFrom = ddFrom;
export let from: FloatFrom = ddFromNew;
export let add: FloatBinOp = fpAdd;
export let sub: FloatBinOp = fpSub;
export let mul: FloatBinOp = fpMul;
export let div: FloatBinOp = fpDiv;
export let exp: FloatUnOp = fpExp;
export let log: FloatUnOp = fpLog;
export let sin: FloatUnOp = fpSin;
export let cos: FloatUnOp = fpCos;
export let pow: FloatBinOp = fpPow;
export let cmp: FloatCmp = fpCmp;
export let trimToDigits: FloatTrim = fpTrim;
export let deltaDivScale: FloatDelta = fpDeltaDivScale;

/** Direct zero-alloc in-place hot-loop bindings (swapped with `setMode`). */
export let csqrAdd: FloatCsqrAdd = fpCsqrAdd;
export let addInPlace: FloatInPlaceBin = fpAddInPlace;
export let subInPlace: FloatInPlaceBin = fpSubInPlace;
export let mulInPlace: FloatInPlaceBin = fpMulInPlace;
export let sqrInPlace: FloatInPlaceUn = fpSqrInPlace;
export let clone: FloatClone = fpClone;
export let toNumber: FloatToNumber = ddToNumber;

function normalizeMode(mode?: FloatMode | string): FloatMode {
  return (
    mode === 'f64' || mode === 'f64x2' || mode === 'f64x3' || mode === 'f64x4'
    || mode === 'fixed' || mode === 'auto'
  ) ? mode : _mode;
}

/** Active default CPU float mode (`'auto' | 'f64' | 'f64x2' | 'f64x3' | 'f64x4' | 'fixed'`). */
export function getMode(): FloatMode {
  return _mode;
}

/** Active max decimal precision used by `'auto'` backend selection. */
export function getPrecision(): int {
  return _precision;
}

/**
 * Store the max digit budget and switch the live backend with `backendTierFor`.
 * `setPrecision(15)` yields F64; `setPrecision(20)` yields F64x2; `setPrecision(63)` yields Fixed.
 */
export function setPrecision(digits: int): int {
  _precision = Math.max(2, digits | 0);
  _fpBits = Fixed.bitsForDigits(_precision, true);
  _fpShift = BigInt(_fpBits);
  _fpShiftM1 = BigInt(_fpBits - 1);
  _fpDrop64 = BigInt(_fpBits - 64);
  if (_mode === 'auto') applyBackendTier(backendTierFor(_precision, 'auto'));
  return _precision;
}

function numFromNew(v: FloatInput): F64 {
  if (typeof v === 'string') return F64.fromString(v);
  if (typeof v === 'number') return new F64(v);
  return F64.from(v);
}
function ddFromNew(v: FloatInput): F64x2 {
  if (typeof v === 'string') return F64x2.fromString(v);
  if (typeof v === 'number') return new F64x2(v, 0.0);
  return F64x2.from(v);
}
function tdFromNew(v: FloatInput): F64x3 {
  if (typeof v === 'string') return F64x3.fromString(v);
  if (typeof v === 'number') return new F64x3(v, 0.0, 0.0);
  return F64x3.from(v);
}
function qdFromNew(v: FloatInput): F64x4 {
  if (typeof v === 'string') return F64x4.fromString(v);
  if (typeof v === 'number') return new F64x4(v, 0.0, 0.0, 0.0);
  return F64x4.from(v);
}
function fpFromNew(v: FloatInput): Fixed {
  if (typeof v === 'string') return Fixed.fromString(v, _fpBits);
  return fpAlign(Fixed.from(v));
}

function applyBackendTier(tier: BackendTier): void {
  if (tier === 'f64') {
    ZERO = F64.Zero; ONE = F64.One;
    float = numFrom; from = numFromNew;
    add = add11; sub = sub11; mul = mul11; div = div11; cmp = numCmp;
    exp = numExp; log = numLog; sin = numSin; cos = numCos; pow = numPow;
    trimToDigits = numTrim;
    deltaDivScale = numDeltaDivScale;
    csqrAdd = numCsqrAdd;
    addInPlace = numAddInPlace; subInPlace = numSubInPlace;
    mulInPlace = numMulInPlace; sqrInPlace = numSqrInPlace;
    clone = numClone;
    toNumber = numToNumber;
  } else if (tier === 'f64x2') {
    ZERO = F64x2.Zero; ONE = F64x2.One;
    float = ddFrom; from = ddFromNew;
    add = add22; sub = sub22; mul = mul22; div = div22; cmp = ddCmp;
    exp = ddExp; log = ddLog; sin = ddSin; cos = ddCos; pow = ddPow;
    trimToDigits = ddTrim;
    deltaDivScale = ddDeltaDivScale;
    csqrAdd = ddCsqrAdd;
    addInPlace = ddAddInPlace; subInPlace = ddSubInPlace;
    mulInPlace = ddMulInPlace; sqrInPlace = ddSqrInPlace;
    clone = ddClone;
    toNumber = ddToNumber;
  } else if (tier === 'f64x3') {
    ZERO = F64x3.Zero; ONE = F64x3.One;
    float = tdFrom; from = tdFromNew;
    add = add33; sub = sub33; mul = mul33; div = div33; cmp = tdCmpOp;
    exp = tdExp; log = tdLog; sin = tdSin; cos = tdCos; pow = tdPow;
    trimToDigits = tdTrim;
    deltaDivScale = tdDeltaDivScale;
    csqrAdd = tdCsqrAdd;
    addInPlace = tdAddInPlace; subInPlace = tdSubInPlace;
    mulInPlace = tdMulInPlace; sqrInPlace = tdSqrInPlace;
    clone = tdClone;
    toNumber = tdToNumber;
  } else if (tier === 'f64x4') {
    ZERO = F64x4.Zero; ONE = F64x4.One;
    float = qdFrom; from = qdFromNew;
    add = add44; sub = sub44; mul = mul44; div = div44; cmp = qdCmpOp;
    exp = qdExp; log = qdLog; sin = qdSin; cos = qdCos; pow = qdPow;
    trimToDigits = qdTrim;
    deltaDivScale = qdDeltaDivScale;
    csqrAdd = qdCsqrAdd;
    addInPlace = qdAddInPlace; subInPlace = qdSubInPlace;
    mulInPlace = qdMulInPlace; sqrInPlace = qdSqrInPlace;
    clone = qdClone;
    toNumber = qdToNumber;
  } else {
    ZERO = Fixed.Zero; ONE = Fixed.One;
    float = fpFrom; from = fpFromNew;
    add = fpAdd; sub = fpSub; mul = fpMul; div = fpDiv; cmp = fpCmp;
    exp = fpExp; log = fpLog; sin = fpSin; cos = fpCos; pow = fpPow;
    trimToDigits = fpTrim;
    deltaDivScale = fpDeltaDivScale;
    csqrAdd = fpCsqrAdd;
    addInPlace = fpAddInPlace; subInPlace = fpSubInPlace;
    mulInPlace = fpMulInPlace; sqrInPlace = fpSqrInPlace;
    clone = fpClone;
    toNumber = fpToNumber;
  }
}

/** Switch global CPU float mode (`'auto' | 'f64' | 'f64x2' | 'f64x3' | 'f64x4' | 'fixed'`) with zero-branch dispatch. */
export function setMode(mode: FloatMode): FloatMode {
  if (mode !== 'auto' && mode !== 'f64' && mode !== 'f64x2' && mode !== 'f64x3' && mode !== 'f64x4' && mode !== 'fixed') {
    throw new Error(`Invalid float mode: ${mode} (expected 'auto' | 'f64' | 'f64x2' | 'f64x3' | 'f64x4' | 'fixed')`);
  }
  _mode = mode;
  applyBackendTier(mode === 'auto' ? backendTierFor(_precision, 'auto') : mode);
  return _mode;
}

/**
 * Resolve the CPU precision tier (`'f64' | 'f64x2' | 'f64x3' | 'f64x4' | 'fixed'`) for `digits` and `mode`.
 * In `'auto'`: `<= 15` → `'f64'` (53b), `<= 26` → `'f64x2'` (106b), `<= 41` → `'f64x3'` (159b), `<= 56` → `'f64x4'` (212b), `> 56` → `'fixed'`.
 */
export function backendTierFor(digits: int, mode?: FloatMode): BackendTier {
  const m = normalizeMode(mode);
  if (m === 'f64' || m === 'f64x2' || m === 'f64x3' || m === 'f64x4' || m === 'fixed') return m;
  if (digits <= NUM_MAX_DIGITS) return 'f64';
  if (digits <= DD_MAX_DIGITS) return 'f64x2';
  if (digits <= TD_MAX_DIGITS) return 'f64x3';
  if (digits <= QD_MAX_DIGITS) return 'f64x4';
  return 'fixed';
}

/** True when an orbit / Newton / loop at `digits` should use 53-bit `F64`. */
export function useNumberFor(digits: int, mode?: FloatMode): boolean {
  return backendTierFor(digits, mode) === 'f64';
}

/** True when an orbit / Newton / loop at `digits` should use 106-bit `F64x2`. */
export function useDoubleFor(digits: int, mode?: FloatMode): boolean {
  return backendTierFor(digits, mode) === 'f64x2';
}

/** True when an orbit / Newton / loop at `digits` should use 159-bit `F64x3`. */
export function useTripleFor(digits: int, mode?: FloatMode): boolean {
  return backendTierFor(digits, mode) === 'f64x3';
}

/** True when an orbit / Newton / loop at `digits` should use 212-bit `F64x4`. */
export function useQuadFor(digits: int, mode?: FloatMode): boolean {
  return backendTierFor(digits, mode) === 'f64x4';
}

/** Return the active scalar class (`F64`, `F64x2`, `F64x3`, `F64x4`, or `Fixed`) for `mode`. */
export function backendFor(mode: 'f64'): typeof F64;
export function backendFor(mode: 'f64x2'): typeof F64x2;
export function backendFor(mode: 'f64x3'): typeof F64x3;
export function backendFor(mode: 'f64x4'): typeof F64x4;
export function backendFor(mode: 'fixed'): typeof Fixed;
export function backendFor(mode: 'auto'): FloatBackend;
export function backendFor(mode?: FloatMode): FloatBackend;
export function backendFor(mode?: FloatMode): FloatBackend {
  const m = normalizeMode(mode);
  const tier = m === 'auto' ? backendTierFor(_precision, 'auto') : m;
  if (tier === 'f64') return F64;
  if (tier === 'f64x2') return F64x2;
  if (tier === 'f64x3') return F64x3;
  if (tier === 'f64x4') return F64x4;
  return Fixed;
}

/**
 * Create an isolated pre-bound float handle (`'auto' | 'f64' | 'f64x2' | 'f64x3' | 'f64x4' | 'fixed'`)
 * with direct zero-alloc hot-loop methods (`csqrAdd`, `scalar`, `zero`, `*InPlace`).
 * When `mode === 'auto'` and `digits` is given, picks `F64` (`<= 15`), `F64x2` (`<= 26`), `F64x3`
 * (`<= 41`), `F64x4` (`<= 56`), or 64-bit limb-aligned `Fixed` (`> 56`).
 */
export function createFloat(mode: 'f64', digits?: int): FloatHandle<F64, 'f64', typeof F64>;
export function createFloat(mode: 'f64x2', digits?: int): FloatHandle<F64x2, 'f64x2', typeof F64x2>;
export function createFloat(mode: 'f64x3', digits?: int): FloatHandle<F64x3, 'f64x3', typeof F64x3>;
export function createFloat(mode: 'f64x4', digits?: int): FloatHandle<F64x4, 'f64x4', typeof F64x4>;
export function createFloat(mode: 'fixed', digits?: int): FloatHandle<Fixed, 'fixed', typeof Fixed>;
export function createFloat(mode?: FloatMode, digits?: int): FloatHandle;
export function createFloat(mode: FloatMode = 'auto', digits?: int):
  | FloatHandle<F64, 'f64', typeof F64>
  | FloatHandle<F64x2, 'f64x2', typeof F64x2>
  | FloatHandle<F64x3, 'f64x3', typeof F64x3>
  | FloatHandle<F64x4, 'f64x4', typeof F64x4>
  | FloatHandle<Fixed, 'fixed', typeof Fixed>
  | FloatHandle {
  const tier = digits !== undefined
    ? backendTierFor(digits, mode)
    : (normalizeMode(mode) === 'auto' ? 'fixed' : normalizeMode(mode));
  if (tier === 'f64') {
    return {
      mode: 'f64',
      Backend: F64,
      bits: 53,
      ZERO: F64.Zero, ONE: F64.One,
      zero: () => new F64(0.0),
      scalar: (v: FloatInput) => F64.clone(numFrom(v)),
      float: numFrom, add: add11, sub: sub11, mul: mul11, div: div11, cmp: numCmp,
      exp: numExp, log: numLog, sin: numSin, cos: numCos, pow: numPow,
      csqrAdd: numCsqrAdd,
      addInPlace: numAddInPlace, subInPlace: numSubInPlace,
      mulInPlace: numMulInPlace, sqrInPlace: numSqrInPlace,
      clone: numClone,
      trimToDigits: numTrim, deltaDivScale: numDeltaDivScale,
      frexp, toNumber: numToNumber, rounding, negLog10Abs,
    };
  }
  if (tier === 'f64x2') {
    return {
      mode: 'f64x2',
      Backend: F64x2,
      bits: 106,
      ZERO: F64x2.Zero, ONE: F64x2.One,
      zero: () => new F64x2(0.0, 0.0),
      scalar: (v: FloatInput) => F64x2.clone(ddFrom(v)),
      float: ddFrom, add: add22, sub: sub22, mul: mul22, div: div22, cmp: ddCmp,
      exp: ddExp, log: ddLog, sin: ddSin, cos: ddCos, pow: ddPow,
      csqrAdd: ddCsqrAdd,
      addInPlace: ddAddInPlace, subInPlace: ddSubInPlace,
      mulInPlace: ddMulInPlace, sqrInPlace: ddSqrInPlace,
      clone: ddClone,
      trimToDigits: ddTrim, deltaDivScale: ddDeltaDivScale,
      frexp, toNumber: ddToNumber, rounding, negLog10Abs,
    };
  }
  if (tier === 'f64x3') {
    return {
      mode: 'f64x3',
      Backend: F64x3,
      bits: 159,
      ZERO: F64x3.Zero, ONE: F64x3.One,
      zero: () => new F64x3(0.0, 0.0, 0.0),
      scalar: (v: FloatInput) => F64x3.clone(tdFrom(v)),
      float: tdFrom, add: add33, sub: sub33, mul: mul33, div: div33, cmp: tdCmpOp,
      exp: tdExp, log: tdLog, sin: tdSin, cos: tdCos, pow: tdPow,
      csqrAdd: tdCsqrAdd,
      addInPlace: tdAddInPlace, subInPlace: tdSubInPlace,
      mulInPlace: tdMulInPlace, sqrInPlace: tdSqrInPlace,
      clone: tdClone,
      trimToDigits: tdTrim, deltaDivScale: tdDeltaDivScale,
      frexp, toNumber: tdToNumber, rounding, negLog10Abs,
    };
  }
  if (tier === 'f64x4') {
    return {
      mode: 'f64x4',
      Backend: F64x4,
      bits: 212,
      ZERO: F64x4.Zero, ONE: F64x4.One,
      zero: () => new F64x4(0.0, 0.0, 0.0, 0.0),
      scalar: (v: FloatInput) => F64x4.clone(qdFrom(v)),
      float: qdFrom, add: add44, sub: sub44, mul: mul44, div: div44, cmp: qdCmpOp,
      exp: qdExp, log: qdLog, sin: qdSin, cos: qdCos, pow: qdPow,
      csqrAdd: qdCsqrAdd,
      addInPlace: qdAddInPlace, subInPlace: qdSubInPlace,
      mulInPlace: qdMulInPlace, sqrInPlace: qdSqrInPlace,
      clone: qdClone,
      trimToDigits: qdTrim, deltaDivScale: qdDeltaDivScale,
      frexp, toNumber: qdToNumber, rounding, negLog10Abs,
    };
  }
  const bits = digits !== undefined ? Fixed.bitsForDigits(digits, true) : Fixed.DEFAULT_BITS;
  return {
    mode: 'fixed',
    Backend: Fixed,
    bits,
    ZERO: Fixed.Zero, ONE: Fixed.One,
    zero: () => new Fixed(0n, bits),
    scalar: (v: FloatInput) => {
      const x = Fixed.from(v);
      if (x.bits !== bits) x.rescale(bits);
      return x;
    },
    float: fpFrom, add: fpAdd, sub: fpSub, mul: fpMul, div: fpDiv, cmp: fpCmp,
    exp: fpExp, log: fpLog, sin: fpSin, cos: fpCos, pow: fpPow,
    csqrAdd: fpCsqrAdd,
    addInPlace: fpAddInPlace, subInPlace: fpSubInPlace,
    mulInPlace: fpMulInPlace, sqrInPlace: fpSqrInPlace,
    clone: fpClone,
    trimToDigits: fpTrim, deltaDivScale: fpDeltaDivScale,
    frexp, toNumber: fpToNumber, rounding, negLog10Abs,
  };
}

export function rounding(digits: int): Rounding {
  const d = Math.max(2, digits | 0);
  return { digits: d, bits: Fixed.bitsForDigits(d, false) };
}

/** −log10(|hx|) for scale heuristics (arbitrary-depth safe). Returns null if zero. */
export function negLog10Abs(hx: FloatInput): float | null {
  return float(hx).negLog10Abs();
}

/** x = m · 2^e with m ∈ [0.5, 1) (works below f64 range). Zero → { m: 0, e: 0 }. */
export function frexp(v: FloatInput, out?: FrexpParts): FrexpParts {
  const dst = out !== undefined ? out : { m: 0, e: 0 };
  const x = (v instanceof F64 || v instanceof F64x2 || v instanceof F64x3 || v instanceof F64x4 || v instanceof Fixed) ? v : float(v);
  return x.frexp(dst);
}

applyBackendTier(backendTierFor(_precision, 'auto'));
