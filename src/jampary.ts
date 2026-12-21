/**
 * Unified CPU high-precision float module (mirror of GPU `float.wgsl.js`).
 *
 * Unifies a 5-tier CPU precision ladder behind one API with zero-branch ES
 * live-binding dispatch switched only when `setMode(mode)` runs:
 *   - `'auto'`   (default):
 *       - `digits <= 15` → `Single`     (53-bit IEEE float64, 1 × f64)
 *       - `digits <= 26` → `Double`     (106-bit IEEE double-double, 2 × f64)
 *       - `digits <= 41` → `Triple`     (159-bit IEEE triple-double, 3 × f64)
 *       - `digits <= 56` → `Quad`       (212-bit IEEE quad-double,   4 × f64)
 *       - `digits >  56` → `Fixed`      (64-bit limb-aligned binary `BigInt`)
 *   - `'number'`: force 53-bit `Single` across orbits, Newton, loops, and view math.
 *   - `'double'`: force 106-bit `Double` across orbits, Newton, loops, and view math.
 *   - `'triple'`: force 159-bit `Triple` across orbits, Newton, loops, and view math.
 *   - `'quad'`:   force 212-bit `Quad` across orbits, Newton, loops, and view math.
 *   - `'fixed'`:  force binary `Fixed` across orbits, Newton, loops, and view math.
 *
 * Exports:
 *   - Rounded ops: `add`, `sub`, `mul`, `div`, `exp`, `log`, `pow`, `sin`, `cos`, `cmp`,
 *     `trimToDigits`, `frexp`, `deltaDivScale`, `negLog10Abs`.
 *   - Zero-alloc in-place hot-loop ops: `csqrAdd`, `addInPlace`, `subInPlace`,
 *     `mulInPlace`, `sqrInPlace`, `clone`.
 *   - `createFloat(mode, digits?)`: isolated pre-bound handle (supports `'auto'`
 *     with `digits` to pick `Single` vs `Double` vs `Triple` vs `Quad` vs `Fixed`).
 */
import { Single, Double, Triple, Quad } from './float';
import { Fixed, FrexpParts, binToNumber } from './fixed';

export { Single, Double, Triple, Quad, Fixed, FrexpParts };

type float = number;
type int = number;

/** CPU float mode, including `'auto'` tier selection by digit budget. */
export type FloatMode = 'auto' | 'number' | 'double' | 'triple' | 'quad' | 'fixed';

/** Concrete CPU precision tier (never `'auto'`). */
export type BackendTier = 'number' | 'double' | 'triple' | 'quad' | 'fixed';

/** Any high-precision scalar produced by the unified API. */
export type FloatValue = Single | Double | Triple | Quad | Fixed;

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
export type FloatBackend = typeof Single | typeof Double | typeof Triple | typeof Quad | typeof Fixed;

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

export const NUM_MAX_DIGITS = Single.MAX_ORBIT_DIGITS;
export const DD_MAX_DIGITS = Double.MAX_ORBIT_DIGITS;
export const TD_MAX_DIGITS = Triple.MAX_ORBIT_DIGITS;
export const QD_MAX_DIGITS = Quad.MAX_ORBIT_DIGITS;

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

// ---- Fast monomorphic Single ops (53-bit, zero mode checks) ---------------

function numFrom(v: FloatInput): Single {
  if (v instanceof Single) return v;
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) throw new Error(`Invalid number: ${v}`);
    return new Single(v);
  }
  return Single.from(v);
}

function numClone(X: FloatValue, out?: FloatValue): FloatValue {
  if (out instanceof Single) return out.copy(X as Single);
  return Single.clone(X as Single);
}

function numAdd(a: FloatInput, b: FloatInput): Single {
  const x = a instanceof Single ? a : numFrom(a);
  const y = b instanceof Single ? b : numFrom(b);
  return new Single(x.x + y.x);
}

function numSub(a: FloatInput, b: FloatInput): Single {
  const x = a instanceof Single ? a : numFrom(a);
  const y = b instanceof Single ? b : numFrom(b);
  return new Single(x.x - y.x);
}

function numMul(a: FloatInput, b: FloatInput): Single {
  const x = a instanceof Single ? a : numFrom(a);
  const y = b instanceof Single ? b : numFrom(b);
  return new Single(x.x * y.x);
}

function numDiv(a: FloatInput, b: FloatInput): Single {
  const x = a instanceof Single ? a : numFrom(a);
  const y = b instanceof Single ? b : numFrom(b);
  return new Single(x.x / y.x);
}

function numCmp(a: FloatInput, b: FloatInput): int {
  return Single.cmp(a instanceof Single ? a : numFrom(a), b instanceof Single ? b : numFrom(b));
}

function numTrim(v: FloatInput, digits: int): Single {
  return Single.trimToDigits(v instanceof Single ? v : numFrom(v), digits);
}

function numDeltaDivScale(a: FloatInput, b: FloatInput, scaleM: float, scaleE: int): float {
  return Single.deltaDivScale(a instanceof Single ? a : numFrom(a), b instanceof Single ? b : numFrom(b), scaleM, scaleE);
}

function numCsqrAdd(zx: FloatValue, zy: FloatValue, cx: FloatValue, cy: FloatValue): void {
  Single.csqrAdd(zx as Single, zy as Single, cx as Single, cy as Single);
}

function numAddInPlace(X: FloatValue, Y: FloatValue, out?: FloatValue): FloatValue {
  const dst = (out !== undefined ? out : X) as Single;
  Single.add(X as Single, Y as Single, dst);
  return dst;
}

function numSubInPlace(X: FloatValue, Y: FloatValue, out?: FloatValue): FloatValue {
  const dst = (out !== undefined ? out : X) as Single;
  Single.sub(X as Single, Y as Single, dst);
  return dst;
}

function numMulInPlace(X: FloatValue, Y: FloatValue, out?: FloatValue): FloatValue {
  const dst = (out !== undefined ? out : X) as Single;
  Single.mul(X as Single, Y as Single, dst);
  return dst;
}

function numSqrInPlace(X: FloatValue, out?: FloatValue): FloatValue {
  const dst = (out !== undefined ? out : X) as Single;
  Single.sqr(X as Single, dst);
  return dst;
}

// ---- Fast monomorphic Double ops (106-bit, zero mode checks) --------------

function ddFrom(v: FloatInput): Double {
  if (v instanceof Double) return v;
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) throw new Error(`Invalid number: ${v}`);
    return new Double(v, 0.0);
  }
  return Double.from(v);
}

function ddClone(X: FloatValue, out?: FloatValue): FloatValue {
  if (out instanceof Double) return out.copy(X as Double);
  return Double.clone(X as Double);
}

function ddAdd(a: FloatInput, b: FloatInput): Double {
  const out = new Double();
  Double.add(a instanceof Double ? a : ddFrom(a), b instanceof Double ? b : ddFrom(b), out);
  return out;
}

function ddSub(a: FloatInput, b: FloatInput): Double {
  const out = new Double();
  Double.sub(a instanceof Double ? a : ddFrom(a), b instanceof Double ? b : ddFrom(b), out);
  return out;
}

function ddMul(a: FloatInput, b: FloatInput): Double {
  const out = new Double();
  Double.mul(a instanceof Double ? a : ddFrom(a), b instanceof Double ? b : ddFrom(b), out);
  return out;
}

function ddDiv(a: FloatInput, b: FloatInput): Double {
  const out = new Double();
  Double.div(a instanceof Double ? a : ddFrom(a), b instanceof Double ? b : ddFrom(b), out);
  return out;
}

function ddCmp(a: FloatInput, b: FloatInput): int {
  return Double.cmp(a instanceof Double ? a : ddFrom(a), b instanceof Double ? b : ddFrom(b));
}

function ddTrim(v: FloatInput, digits: int): Double {
  return Double.trimToDigits(v instanceof Double ? v : ddFrom(v), digits);
}

function ddDeltaDivScale(a: FloatInput, b: FloatInput, scaleM: float, scaleE: int): float {
  return Double.deltaDivScale(a instanceof Double ? a : ddFrom(a), b instanceof Double ? b : ddFrom(b), scaleM, scaleE);
}

function ddCsqrAdd(zx: FloatValue, zy: FloatValue, cx: FloatValue, cy: FloatValue): void {
  Double.csqrAdd(zx as Double, zy as Double, cx as Double, cy as Double);
}

function ddAddInPlace(X: FloatValue, Y: FloatValue, out?: FloatValue): FloatValue {
  const dst = (out !== undefined ? out : X) as Double;
  Double.add(X as Double, Y as Double, dst);
  return dst;
}

function ddSubInPlace(X: FloatValue, Y: FloatValue, out?: FloatValue): FloatValue {
  const dst = (out !== undefined ? out : X) as Double;
  Double.sub(X as Double, Y as Double, dst);
  return dst;
}

function ddMulInPlace(X: FloatValue, Y: FloatValue, out?: FloatValue): FloatValue {
  const dst = (out !== undefined ? out : X) as Double;
  Double.mul(X as Double, Y as Double, dst);
  return dst;
}

function ddSqrInPlace(X: FloatValue, out?: FloatValue): FloatValue {
  const dst = (out !== undefined ? out : X) as Double;
  Double.sqr(X as Double, dst);
  return dst;
}

// ---- Fast monomorphic Triple ops (159-bit, zero mode checks) --------------

function tdFrom(v: FloatInput): Triple {
  if (v instanceof Triple) return v;
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) throw new Error(`Invalid number: ${v}`);
    return new Triple(v, 0.0, 0.0);
  }
  return Triple.from(v);
}

function tdClone(X: FloatValue, out?: FloatValue): FloatValue {
  if (out instanceof Triple) return out.copy(X as Triple);
  return Triple.clone(X as Triple);
}

function tdAddOp(a: FloatInput, b: FloatInput): Triple {
  const out = new Triple();
  Triple.add(a instanceof Triple ? a : tdFrom(a), b instanceof Triple ? b : tdFrom(b), out);
  return out;
}

function tdSubOp(a: FloatInput, b: FloatInput): Triple {
  const out = new Triple();
  Triple.sub(a instanceof Triple ? a : tdFrom(a), b instanceof Triple ? b : tdFrom(b), out);
  return out;
}

function tdMulOp(a: FloatInput, b: FloatInput): Triple {
  const out = new Triple();
  Triple.mul(a instanceof Triple ? a : tdFrom(a), b instanceof Triple ? b : tdFrom(b), out);
  return out;
}

function tdDivOp(a: FloatInput, b: FloatInput): Triple {
  const out = new Triple();
  Triple.div(a instanceof Triple ? a : tdFrom(a), b instanceof Triple ? b : tdFrom(b), out);
  return out;
}

function tdCmpOp(a: FloatInput, b: FloatInput): int {
  return Triple.cmp(a instanceof Triple ? a : tdFrom(a), b instanceof Triple ? b : tdFrom(b));
}

function tdTrim(v: FloatInput, digits: int): Triple {
  return Triple.trimToDigits(v instanceof Triple ? v : tdFrom(v), digits);
}

function tdDeltaDivScale(a: FloatInput, b: FloatInput, scaleM: float, scaleE: int): float {
  return Triple.deltaDivScale(a instanceof Triple ? a : tdFrom(a), b instanceof Triple ? b : tdFrom(b), scaleM, scaleE);
}

function tdCsqrAdd(zx: FloatValue, zy: FloatValue, cx: FloatValue, cy: FloatValue): void {
  Triple.csqrAdd(zx as Triple, zy as Triple, cx as Triple, cy as Triple);
}

function tdAddInPlace(X: FloatValue, Y: FloatValue, out?: FloatValue): FloatValue {
  const dst = (out !== undefined ? out : X) as Triple;
  Triple.add(X as Triple, Y as Triple, dst);
  return dst;
}

function tdSubInPlace(X: FloatValue, Y: FloatValue, out?: FloatValue): FloatValue {
  const dst = (out !== undefined ? out : X) as Triple;
  Triple.sub(X as Triple, Y as Triple, dst);
  return dst;
}

function tdMulInPlace(X: FloatValue, Y: FloatValue, out?: FloatValue): FloatValue {
  const dst = (out !== undefined ? out : X) as Triple;
  Triple.mul(X as Triple, Y as Triple, dst);
  return dst;
}

function tdSqrInPlace(X: FloatValue, out?: FloatValue): FloatValue {
  const dst = (out !== undefined ? out : X) as Triple;
  Triple.sqr(X as Triple, dst);
  return dst;
}

// ---- Fast monomorphic Quad ops (212-bit, zero mode checks) ----------------

function qdFrom(v: FloatInput): Quad {
  if (v instanceof Quad) return v;
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) throw new Error(`Invalid number: ${v}`);
    return new Quad(v, 0.0, 0.0, 0.0);
  }
  return Quad.from(v);
}

function qdClone(X: FloatValue, out?: FloatValue): FloatValue {
  if (out instanceof Quad) return out.copy(X as Quad);
  return Quad.clone(X as Quad);
}

function qdAddOp(a: FloatInput, b: FloatInput): Quad {
  const out = new Quad();
  Quad.add(a instanceof Quad ? a : qdFrom(a), b instanceof Quad ? b : qdFrom(b), out);
  return out;
}

function qdSubOp(a: FloatInput, b: FloatInput): Quad {
  const out = new Quad();
  Quad.sub(a instanceof Quad ? a : qdFrom(a), b instanceof Quad ? b : qdFrom(b), out);
  return out;
}

function qdMulOp(a: FloatInput, b: FloatInput): Quad {
  const out = new Quad();
  Quad.mul(a instanceof Quad ? a : qdFrom(a), b instanceof Quad ? b : qdFrom(b), out);
  return out;
}

function qdDivOp(a: FloatInput, b: FloatInput): Quad {
  const out = new Quad();
  Quad.div(a instanceof Quad ? a : qdFrom(a), b instanceof Quad ? b : qdFrom(b), out);
  return out;
}

function qdCmpOp(a: FloatInput, b: FloatInput): int {
  return Quad.cmp(a instanceof Quad ? a : qdFrom(a), b instanceof Quad ? b : qdFrom(b));
}

function qdTrim(v: FloatInput, digits: int): Quad {
  return Quad.trimToDigits(v instanceof Quad ? v : qdFrom(v), digits);
}

function qdDeltaDivScale(a: FloatInput, b: FloatInput, scaleM: float, scaleE: int): float {
  return Quad.deltaDivScale(a instanceof Quad ? a : qdFrom(a), b instanceof Quad ? b : qdFrom(b), scaleM, scaleE);
}

function qdCsqrAdd(zx: FloatValue, zy: FloatValue, cx: FloatValue, cy: FloatValue): void {
  Quad.csqrAdd(zx as Quad, zy as Quad, cx as Quad, cy as Quad);
}

function qdAddInPlace(X: FloatValue, Y: FloatValue, out?: FloatValue): FloatValue {
  const dst = (out !== undefined ? out : X) as Quad;
  Quad.add(X as Quad, Y as Quad, dst);
  return dst;
}

function qdSubInPlace(X: FloatValue, Y: FloatValue, out?: FloatValue): FloatValue {
  const dst = (out !== undefined ? out : X) as Quad;
  Quad.sub(X as Quad, Y as Quad, dst);
  return dst;
}

function qdMulInPlace(X: FloatValue, Y: FloatValue, out?: FloatValue): FloatValue {
  const dst = (out !== undefined ? out : X) as Quad;
  Quad.mul(X as Quad, Y as Quad, dst);
  return dst;
}

function qdSqrInPlace(X: FloatValue, out?: FloatValue): FloatValue {
  const dst = (out !== undefined ? out : X) as Quad;
  Quad.sqr(X as Quad, dst);
  return dst;
}

function numExp(a: FloatInput): Single {
  const out = new Single();
  Single.exp(a instanceof Single ? a : numFrom(a), out);
  return out;
}
function numLog(a: FloatInput): Single {
  const out = new Single();
  Single.log(a instanceof Single ? a : numFrom(a), out);
  return out;
}
function numSin(a: FloatInput): Single {
  const out = new Single();
  Single.sin(a instanceof Single ? a : numFrom(a), out);
  return out;
}
function numCos(a: FloatInput): Single {
  const out = new Single();
  Single.cos(a instanceof Single ? a : numFrom(a), out);
  return out;
}
function numPow(a: FloatInput, b: FloatInput): Single {
  const out = new Single();
  Single.pow(a instanceof Single ? a : numFrom(a), b instanceof Single ? b : numFrom(b), out);
  return out;
}

function ddExp(a: FloatInput): Double {
  const out = new Double();
  Double.exp(a instanceof Double ? a : ddFrom(a), out);
  return out;
}
function ddLog(a: FloatInput): Double {
  const out = new Double();
  Double.log(a instanceof Double ? a : ddFrom(a), out);
  return out;
}
function ddSin(a: FloatInput): Double {
  const out = new Double();
  Double.sin(a instanceof Double ? a : ddFrom(a), out);
  return out;
}
function ddCos(a: FloatInput): Double {
  const out = new Double();
  Double.cos(a instanceof Double ? a : ddFrom(a), out);
  return out;
}
function ddPow(a: FloatInput, b: FloatInput): Double {
  const out = new Double();
  Double.pow(a instanceof Double ? a : ddFrom(a), b instanceof Double ? b : ddFrom(b), out);
  return out;
}

function tdExp(a: FloatInput): Triple {
  const out = new Triple();
  Triple.exp(a instanceof Triple ? a : tdFrom(a), out);
  return out;
}
function tdLog(a: FloatInput): Triple {
  const out = new Triple();
  Triple.log(a instanceof Triple ? a : tdFrom(a), out);
  return out;
}
function tdSin(a: FloatInput): Triple {
  const out = new Triple();
  Triple.sin(a instanceof Triple ? a : tdFrom(a), out);
  return out;
}
function tdCos(a: FloatInput): Triple {
  const out = new Triple();
  Triple.cos(a instanceof Triple ? a : tdFrom(a), out);
  return out;
}
function tdPow(a: FloatInput, b: FloatInput): Triple {
  const out = new Triple();
  Triple.pow(a instanceof Triple ? a : tdFrom(a), b instanceof Triple ? b : tdFrom(b), out);
  return out;
}

function qdExp(a: FloatInput): Quad {
  const out = new Quad();
  Quad.exp(a instanceof Quad ? a : qdFrom(a), out);
  return out;
}
function qdLog(a: FloatInput): Quad {
  const out = new Quad();
  Quad.log(a instanceof Quad ? a : qdFrom(a), out);
  return out;
}
function qdSin(a: FloatInput): Quad {
  const out = new Quad();
  Quad.sin(a instanceof Quad ? a : qdFrom(a), out);
  return out;
}
function qdCos(a: FloatInput): Quad {
  const out = new Quad();
  Quad.cos(a instanceof Quad ? a : qdFrom(a), out);
  return out;
}
function qdPow(a: FloatInput, b: FloatInput): Quad {
  const out = new Quad();
  Quad.pow(a instanceof Quad ? a : qdFrom(a), b instanceof Quad ? b : qdFrom(b), out);
  return out;
}

function fpExp(a: FloatInput, r?: RoundingArg): Fixed {
  const out = new Fixed(0n, fpWorkingBits());
  Fixed.exp(fpFrom(a), out);
  return fpRoundResult(out, r);
}
function fpLog(a: FloatInput, r?: RoundingArg): Fixed {
  const out = new Fixed(0n, fpWorkingBits());
  Fixed.log(fpFrom(a), out);
  return fpRoundResult(out, r);
}
function fpSin(a: FloatInput, r?: RoundingArg): Fixed {
  const out = new Fixed(0n, fpWorkingBits());
  Fixed.sin(fpFrom(a), out);
  return fpRoundResult(out, r);
}
function fpCos(a: FloatInput, r?: RoundingArg): Fixed {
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
  if (a instanceof Single || a instanceof Double || a instanceof Triple || a instanceof Quad || a instanceof Fixed) return a.toNumber();
  return float(a).toNumber();
}

function numToNumber(a: FloatInput): float {
  if (a instanceof Single) return a.x;
  if (typeof a === 'number') return a;
  return genericToNumber(a);
}

function ddToNumber(a: FloatInput): float {
  if (a instanceof Double) return a.hi;
  if (typeof a === 'number') return a;
  return genericToNumber(a);
}

function tdToNumber(a: FloatInput): float {
  if (a instanceof Triple) return a.x0;
  if (typeof a === 'number') return a;
  return genericToNumber(a);
}

function qdToNumber(a: FloatInput): float {
  if (a instanceof Quad) return a.x0;
  if (typeof a === 'number') return a;
  return genericToNumber(a);
}

export let ZERO: FloatValue = Double.Zero;
export let ONE: FloatValue = Double.One;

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
    mode === 'number' || mode === 'double' || mode === 'triple' || mode === 'quad'
    || mode === 'fixed' || mode === 'auto'
  ) ? mode : _mode;
}

/** Active default CPU float mode (`'auto' | 'number' | 'double' | 'triple' | 'quad' | 'fixed'`). */
export function getMode(): FloatMode {
  return _mode;
}

/** Active max decimal precision used by `'auto'` backend selection. */
export function getPrecision(): int {
  return _precision;
}

/**
 * Store the max digit budget and switch the live backend with `backendTierFor`.
 * `setPrecision(15)` yields Single; `setPrecision(20)` yields Double; `setPrecision(63)` yields Fixed.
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

function numFromNew(v: FloatInput): Single {
  if (typeof v === 'string') return Single.fromString(v);
  if (typeof v === 'number') return new Single(v);
  return Single.from(v);
}
function ddFromNew(v: FloatInput): Double {
  if (typeof v === 'string') return Double.fromString(v);
  if (typeof v === 'number') return new Double(v, 0.0);
  return Double.from(v);
}
function tdFromNew(v: FloatInput): Triple {
  if (typeof v === 'string') return Triple.fromString(v);
  if (typeof v === 'number') return new Triple(v, 0.0, 0.0);
  return Triple.from(v);
}
function qdFromNew(v: FloatInput): Quad {
  if (typeof v === 'string') return Quad.fromString(v);
  if (typeof v === 'number') return new Quad(v, 0.0, 0.0, 0.0);
  return Quad.from(v);
}
function fpFromNew(v: FloatInput): Fixed {
  if (typeof v === 'string') return Fixed.fromString(v, _fpBits);
  return fpAlign(Fixed.from(v));
}

function applyBackendTier(tier: BackendTier): void {
  if (tier === 'number') {
    ZERO = Single.Zero; ONE = Single.One;
    float = numFrom; from = numFromNew;
    add = numAdd; sub = numSub; mul = numMul; div = numDiv; cmp = numCmp;
    exp = numExp; log = numLog; sin = numSin; cos = numCos; pow = numPow;
    trimToDigits = numTrim;
    deltaDivScale = numDeltaDivScale;
    csqrAdd = numCsqrAdd;
    addInPlace = numAddInPlace; subInPlace = numSubInPlace;
    mulInPlace = numMulInPlace; sqrInPlace = numSqrInPlace;
    clone = numClone;
    toNumber = numToNumber;
  } else if (tier === 'double') {
    ZERO = Double.Zero; ONE = Double.One;
    float = ddFrom; from = ddFromNew;
    add = ddAdd; sub = ddSub; mul = ddMul; div = ddDiv; cmp = ddCmp;
    exp = ddExp; log = ddLog; sin = ddSin; cos = ddCos; pow = ddPow;
    trimToDigits = ddTrim;
    deltaDivScale = ddDeltaDivScale;
    csqrAdd = ddCsqrAdd;
    addInPlace = ddAddInPlace; subInPlace = ddSubInPlace;
    mulInPlace = ddMulInPlace; sqrInPlace = ddSqrInPlace;
    clone = ddClone;
    toNumber = ddToNumber;
  } else if (tier === 'triple') {
    ZERO = Triple.Zero; ONE = Triple.One;
    float = tdFrom; from = tdFromNew;
    add = tdAddOp; sub = tdSubOp; mul = tdMulOp; div = tdDivOp; cmp = tdCmpOp;
    exp = tdExp; log = tdLog; sin = tdSin; cos = tdCos; pow = tdPow;
    trimToDigits = tdTrim;
    deltaDivScale = tdDeltaDivScale;
    csqrAdd = tdCsqrAdd;
    addInPlace = tdAddInPlace; subInPlace = tdSubInPlace;
    mulInPlace = tdMulInPlace; sqrInPlace = tdSqrInPlace;
    clone = tdClone;
    toNumber = tdToNumber;
  } else if (tier === 'quad') {
    ZERO = Quad.Zero; ONE = Quad.One;
    float = qdFrom; from = qdFromNew;
    add = qdAddOp; sub = qdSubOp; mul = qdMulOp; div = qdDivOp; cmp = qdCmpOp;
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

/** Switch global CPU float mode (`'auto' | 'number' | 'double' | 'triple' | 'quad' | 'fixed'`) with zero-branch dispatch. */
export function setMode(mode: FloatMode): FloatMode {
  if (mode !== 'auto' && mode !== 'number' && mode !== 'double' && mode !== 'triple' && mode !== 'quad' && mode !== 'fixed') {
    throw new Error(`Invalid float mode: ${mode} (expected 'auto' | 'number' | 'double' | 'triple' | 'quad' | 'fixed')`);
  }
  _mode = mode;
  applyBackendTier(mode === 'auto' ? backendTierFor(_precision, 'auto') : mode);
  return _mode;
}

/**
 * Resolve the CPU precision tier (`'number' | 'double' | 'triple' | 'quad' | 'fixed'`) for `digits` and `mode`.
 * In `'auto'`: `<= 15` → `'number'` (53b), `<= 26` → `'double'` (106b), `<= 41` → `'triple'` (159b), `<= 56` → `'quad'` (212b), `> 56` → `'fixed'`.
 */
export function backendTierFor(digits: int, mode?: FloatMode): BackendTier {
  const m = normalizeMode(mode);
  if (m === 'number' || m === 'double' || m === 'triple' || m === 'quad' || m === 'fixed') return m;
  if (digits <= NUM_MAX_DIGITS) return 'number';
  if (digits <= DD_MAX_DIGITS) return 'double';
  if (digits <= TD_MAX_DIGITS) return 'triple';
  if (digits <= QD_MAX_DIGITS) return 'quad';
  return 'fixed';
}

/** True when an orbit / Newton / loop at `digits` should use 53-bit `Single`. */
export function useNumberFor(digits: int, mode?: FloatMode): boolean {
  return backendTierFor(digits, mode) === 'number';
}

/** True when an orbit / Newton / loop at `digits` should use 106-bit `Double`. */
export function useDoubleFor(digits: int, mode?: FloatMode): boolean {
  return backendTierFor(digits, mode) === 'double';
}

/** True when an orbit / Newton / loop at `digits` should use 159-bit `Triple`. */
export function useTripleFor(digits: int, mode?: FloatMode): boolean {
  return backendTierFor(digits, mode) === 'triple';
}

/** True when an orbit / Newton / loop at `digits` should use 212-bit `Quad`. */
export function useQuadFor(digits: int, mode?: FloatMode): boolean {
  return backendTierFor(digits, mode) === 'quad';
}

/** Return the active scalar class (`Single`, `Double`, `Triple`, `Quad`, or `Fixed`) for `mode`. */
export function backendFor(mode: 'number'): typeof Single;
export function backendFor(mode: 'double'): typeof Double;
export function backendFor(mode: 'triple'): typeof Triple;
export function backendFor(mode: 'quad'): typeof Quad;
export function backendFor(mode: 'fixed'): typeof Fixed;
export function backendFor(mode: 'auto'): FloatBackend;
export function backendFor(mode?: FloatMode): FloatBackend;
export function backendFor(mode?: FloatMode): FloatBackend {
  const m = normalizeMode(mode);
  const tier = m === 'auto' ? backendTierFor(_precision, 'auto') : m;
  if (tier === 'number') return Single;
  if (tier === 'double') return Double;
  if (tier === 'triple') return Triple;
  if (tier === 'quad') return Quad;
  return Fixed;
}

/**
 * Create an isolated pre-bound float handle (`'auto' | 'number' | 'double' | 'triple' | 'quad' | 'fixed'`)
 * with direct zero-alloc hot-loop methods (`csqrAdd`, `scalar`, `zero`, `*InPlace`).
 * When `mode === 'auto'` and `digits` is given, picks `Single` (`<= 15`), `Double` (`<= 26`), `Triple`
 * (`<= 41`), `Quad` (`<= 56`), or 64-bit limb-aligned `Fixed` (`> 56`).
 */
export function createFloat(mode: 'number', digits?: int): FloatHandle<Single, 'number', typeof Single>;
export function createFloat(mode: 'double', digits?: int): FloatHandle<Double, 'double', typeof Double>;
export function createFloat(mode: 'triple', digits?: int): FloatHandle<Triple, 'triple', typeof Triple>;
export function createFloat(mode: 'quad', digits?: int): FloatHandle<Quad, 'quad', typeof Quad>;
export function createFloat(mode: 'fixed', digits?: int): FloatHandle<Fixed, 'fixed', typeof Fixed>;
export function createFloat(mode?: FloatMode, digits?: int): FloatHandle;
export function createFloat(mode: FloatMode = 'auto', digits?: int):
  | FloatHandle<Single, 'number', typeof Single>
  | FloatHandle<Double, 'double', typeof Double>
  | FloatHandle<Triple, 'triple', typeof Triple>
  | FloatHandle<Quad, 'quad', typeof Quad>
  | FloatHandle<Fixed, 'fixed', typeof Fixed>
  | FloatHandle {
  const tier = digits !== undefined
    ? backendTierFor(digits, mode)
    : (normalizeMode(mode) === 'auto' ? 'fixed' : normalizeMode(mode));
  if (tier === 'number') {
    return {
      mode: 'number',
      Backend: Single,
      bits: 53,
      ZERO: Single.Zero, ONE: Single.One,
      zero: () => new Single(0.0),
      scalar: (v: FloatInput) => Single.clone(numFrom(v)),
      float: numFrom, add: numAdd, sub: numSub, mul: numMul, div: numDiv, cmp: numCmp,
      exp: numExp, log: numLog, sin: numSin, cos: numCos, pow: numPow,
      csqrAdd: numCsqrAdd,
      addInPlace: numAddInPlace, subInPlace: numSubInPlace,
      mulInPlace: numMulInPlace, sqrInPlace: numSqrInPlace,
      clone: numClone,
      trimToDigits: numTrim, deltaDivScale: numDeltaDivScale,
      frexp, toNumber: numToNumber, rounding, negLog10Abs,
    };
  }
  if (tier === 'double') {
    return {
      mode: 'double',
      Backend: Double,
      bits: 106,
      ZERO: Double.Zero, ONE: Double.One,
      zero: () => new Double(0.0, 0.0),
      scalar: (v: FloatInput) => Double.clone(ddFrom(v)),
      float: ddFrom, add: ddAdd, sub: ddSub, mul: ddMul, div: ddDiv, cmp: ddCmp,
      exp: ddExp, log: ddLog, sin: ddSin, cos: ddCos, pow: ddPow,
      csqrAdd: ddCsqrAdd,
      addInPlace: ddAddInPlace, subInPlace: ddSubInPlace,
      mulInPlace: ddMulInPlace, sqrInPlace: ddSqrInPlace,
      clone: ddClone,
      trimToDigits: ddTrim, deltaDivScale: ddDeltaDivScale,
      frexp, toNumber: ddToNumber, rounding, negLog10Abs,
    };
  }
  if (tier === 'triple') {
    return {
      mode: 'triple',
      Backend: Triple,
      bits: 159,
      ZERO: Triple.Zero, ONE: Triple.One,
      zero: () => new Triple(0.0, 0.0, 0.0),
      scalar: (v: FloatInput) => Triple.clone(tdFrom(v)),
      float: tdFrom, add: tdAddOp, sub: tdSubOp, mul: tdMulOp, div: tdDivOp, cmp: tdCmpOp,
      exp: tdExp, log: tdLog, sin: tdSin, cos: tdCos, pow: tdPow,
      csqrAdd: tdCsqrAdd,
      addInPlace: tdAddInPlace, subInPlace: tdSubInPlace,
      mulInPlace: tdMulInPlace, sqrInPlace: tdSqrInPlace,
      clone: tdClone,
      trimToDigits: tdTrim, deltaDivScale: tdDeltaDivScale,
      frexp, toNumber: tdToNumber, rounding, negLog10Abs,
    };
  }
  if (tier === 'quad') {
    return {
      mode: 'quad',
      Backend: Quad,
      bits: 212,
      ZERO: Quad.Zero, ONE: Quad.One,
      zero: () => new Quad(0.0, 0.0, 0.0, 0.0),
      scalar: (v: FloatInput) => Quad.clone(qdFrom(v)),
      float: qdFrom, add: qdAddOp, sub: qdSubOp, mul: qdMulOp, div: qdDivOp, cmp: qdCmpOp,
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
  const x = (v instanceof Single || v instanceof Double || v instanceof Triple || v instanceof Quad || v instanceof Fixed) ? v : float(v);
  return x.frexp(dst);
}

applyBackendTier(backendTierFor(_precision, 'auto'));
