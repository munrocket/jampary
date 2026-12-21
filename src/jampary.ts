/**
 * Unified CPU high-precision float module (mirror of GPU `float.wgsl.js`).
 *
 * Unifies a 5-tier CPU precision ladder behind one API with zero-branch ES
 * live-binding dispatch switched only when `setFloatMode(mode)` runs:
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
 *   - Rounded ops: `add`, `sub`, `mul`, `div`, `cmp`,
 *     `trimToDigits`, `frexp`, `deltaDivScale`, `negLog10Abs`, `digitsForScale`.
 *   - Zero-alloc in-place hot-loop ops: `csqrAdd`, `addInPlace`, `subInPlace`,
 *     `mulInPlace`, `sqrInPlace`, `clone`.
 *   - `createFloat(mode, digits?)`: isolated pre-bound handle (supports `'auto'`
 *     with `digits` to pick `Single` vs `Double` vs `Triple` vs `Quad` vs `Fixed`).
 */
import { Single, Double, Triple, Quad } from './float';
import { Fixed, FrexpParts } from './fixed';

export { Single, Double, Triple, Quad, Fixed };

type float = number;
type int = number;

/** CPU float mode, including `'auto'` tier selection by digit budget. */
export type FloatMode = 'auto' | 'number' | 'double' | 'triple' | 'quad' | 'fixed';

/** Concrete CPU precision tier (never `'auto'`). */
export type BackendTier = 'number' | 'double' | 'triple' | 'quad' | 'fixed';

/** Any high-precision scalar produced by the unified API. */
export type FloatValue = Single | Double | Triple | Quad | Fixed;

/** Values accepted by `float` / `bd` and the rounded arithmetic ops. */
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

/** Options for `digitsForScale`. */
export interface DigitsForScaleOpts {
  pixels?: float;
}

/** Complex number with high-precision components. */
export interface Complex {
  x: FloatValue;
  y: FloatValue;
}

/** Scalar class used by a precision tier. */
export type FloatBackend = typeof Single | typeof Double | typeof Triple | typeof Quad | typeof Fixed;

type FloatFrom = (v: FloatInput) => FloatValue;
type FloatBinOp = (a: FloatInput, b: FloatInput, r?: RoundingArg) => FloatValue;
type FloatCmp = (a: FloatInput, b: FloatInput) => int;
type FloatTrim = (v: FloatInput, digits: int) => FloatValue;
type FloatDelta = (a: FloatInput, b: FloatInput, scaleM: float, scaleE: int) => float;
type FloatCsqrAdd = (zx: FloatValue, zy: FloatValue, cx: FloatValue, cy: FloatValue) => void;
type FloatInPlaceBin = (X: FloatValue, Y: FloatValue, out?: FloatValue) => FloatValue;
type FloatInPlaceUn = (X: FloatValue, out?: FloatValue) => FloatValue;
type FloatClone = (X: FloatValue, out?: FloatValue) => FloatValue;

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
  digitsForScale: (hx: FloatInput, opts?: DigitsForScaleOpts) => int;
}

export const NUM_MAX_DIGITS = Single.MAX_ORBIT_DIGITS;
export const DD_MAX_DIGITS = Double.MAX_ORBIT_DIGITS;
export const TD_MAX_DIGITS = Triple.MAX_ORBIT_DIGITS;
export const QD_MAX_DIGITS = Quad.MAX_ORBIT_DIGITS;

function roundingDigits(r: RoundingArg | undefined): int {
  return r === undefined ? 16 : (typeof r === 'number' ? r : r.digits);
}

// ---- Fast monomorphic Fixed ops (zero mode checks) -------------------

function fpWorkingBits(): int {
  return Fixed.bitsForDigits(_precision, true);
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

function fpAdd(a: FloatInput, b: FloatInput, r?: RoundingArg): Fixed {
  const x = Fixed.clone(fpFrom(a));
  Fixed.add(x, fpFrom(b), x);
  return Fixed.roundToDigits(x, roundingDigits(r));
}

function fpSub(a: FloatInput, b: FloatInput, r?: RoundingArg): Fixed {
  const x = Fixed.clone(fpFrom(a));
  Fixed.sub(x, fpFrom(b), x);
  return Fixed.roundToDigits(x, roundingDigits(r));
}

function fpMul(a: FloatInput, b: FloatInput, r?: RoundingArg): Fixed {
  const x = Fixed.clone(fpFrom(a));
  Fixed.mul(x, fpFrom(b), x);
  return Fixed.roundToDigits(x, roundingDigits(r));
}

function fpDiv(a: FloatInput, b: FloatInput, r?: RoundingArg): Fixed {
  const x = Fixed.clone(fpFrom(a));
  Fixed.div(x, fpFrom(b), x);
  return Fixed.roundToDigits(x, roundingDigits(r));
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
  Fixed.csqrAdd(zx as Fixed, zy as Fixed, cx as Fixed, cy as Fixed);
}

function fpAddInPlace(X: FloatValue, Y: FloatValue, out?: FloatValue): FloatValue {
  const dst = (out !== undefined ? out : X) as Fixed;
  Fixed.add(X as Fixed, Y as Fixed, dst);
  return dst;
}

function fpSubInPlace(X: FloatValue, Y: FloatValue, out?: FloatValue): FloatValue {
  const dst = (out !== undefined ? out : X) as Fixed;
  Fixed.sub(X as Fixed, Y as Fixed, dst);
  return dst;
}

function fpMulInPlace(X: FloatValue, Y: FloatValue, out?: FloatValue): FloatValue {
  const dst = (out !== undefined ? out : X) as Fixed;
  Fixed.mul(X as Fixed, Y as Fixed, dst);
  return dst;
}

function fpSqrInPlace(X: FloatValue, out?: FloatValue): FloatValue {
  const dst = (out !== undefined ? out : X) as Fixed;
  Fixed.sqr(X as Fixed, dst);
  return dst;
}

function fpClone(X: FloatValue, out?: FloatValue): FloatValue {
  return out !== undefined ? (out as Fixed).copy(X as Fixed) : Fixed.clone(X as Fixed);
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

function numCloneOf(a: FloatInput): Single {
  return a instanceof Single ? Single.clone(a) : numFrom(a);
}

function numClone(X: FloatValue, out?: FloatValue): FloatValue {
  if (out instanceof Single) return out.copy(X as Single);
  return Single.clone(X as Single);
}

function numAdd(a: FloatInput, b: FloatInput): Single {
  const out = numCloneOf(a);
  Single.add(out, b instanceof Single ? b : numFrom(b), out);
  return out;
}

function numSub(a: FloatInput, b: FloatInput): Single {
  const out = numCloneOf(a);
  Single.sub(out, b instanceof Single ? b : numFrom(b), out);
  return out;
}

function numMul(a: FloatInput, b: FloatInput): Single {
  const out = numCloneOf(a);
  Single.mul(out, b instanceof Single ? b : numFrom(b), out);
  return out;
}

function numDiv(a: FloatInput, b: FloatInput): Single {
  const out = numCloneOf(a);
  Single.div(out, b instanceof Single ? b : numFrom(b), out);
  return out;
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

function ddCloneOf(a: FloatInput): Double {
  return a instanceof Double ? Double.clone(a) : ddFrom(a);
}

function ddClone(X: FloatValue, out?: FloatValue): FloatValue {
  if (out instanceof Double) return out.copy(X as Double);
  return Double.clone(X as Double);
}

function ddAdd(a: FloatInput, b: FloatInput): Double {
  const out = ddCloneOf(a);
  Double.add(out, b instanceof Double ? b : ddFrom(b), out);
  return out;
}

function ddSub(a: FloatInput, b: FloatInput): Double {
  const out = ddCloneOf(a);
  Double.sub(out, b instanceof Double ? b : ddFrom(b), out);
  return out;
}

function ddMul(a: FloatInput, b: FloatInput): Double {
  const out = ddCloneOf(a);
  Double.mul(out, b instanceof Double ? b : ddFrom(b), out);
  return out;
}

function ddDiv(a: FloatInput, b: FloatInput): Double {
  const out = ddCloneOf(a);
  Double.div(out, b instanceof Double ? b : ddFrom(b), out);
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

function tdCloneOf(a: FloatInput): Triple {
  return a instanceof Triple ? Triple.clone(a) : tdFrom(a);
}

function tdClone(X: FloatValue, out?: FloatValue): FloatValue {
  if (out instanceof Triple) return out.copy(X as Triple);
  return Triple.clone(X as Triple);
}

function tdAddOp(a: FloatInput, b: FloatInput): Triple {
  const out = tdCloneOf(a);
  Triple.add(out, b instanceof Triple ? b : tdFrom(b), out);
  return out;
}

function tdSubOp(a: FloatInput, b: FloatInput): Triple {
  const out = tdCloneOf(a);
  Triple.sub(out, b instanceof Triple ? b : tdFrom(b), out);
  return out;
}

function tdMulOp(a: FloatInput, b: FloatInput): Triple {
  const out = tdCloneOf(a);
  Triple.mul(out, b instanceof Triple ? b : tdFrom(b), out);
  return out;
}

function tdDivOp(a: FloatInput, b: FloatInput): Triple {
  const out = tdCloneOf(a);
  Triple.div(out, b instanceof Triple ? b : tdFrom(b), out);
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

function qdCloneOf(a: FloatInput): Quad {
  return a instanceof Quad ? Quad.clone(a) : qdFrom(a);
}

function qdClone(X: FloatValue, out?: FloatValue): FloatValue {
  if (out instanceof Quad) return out.copy(X as Quad);
  return Quad.clone(X as Quad);
}

function qdAddOp(a: FloatInput, b: FloatInput): Quad {
  const out = qdCloneOf(a);
  Quad.add(out, b instanceof Quad ? b : qdFrom(b), out);
  return out;
}

function qdSubOp(a: FloatInput, b: FloatInput): Quad {
  const out = qdCloneOf(a);
  Quad.sub(out, b instanceof Quad ? b : qdFrom(b), out);
  return out;
}

function qdMulOp(a: FloatInput, b: FloatInput): Quad {
  const out = qdCloneOf(a);
  Quad.mul(out, b instanceof Quad ? b : qdFrom(b), out);
  return out;
}

function qdDivOp(a: FloatInput, b: FloatInput): Quad {
  const out = qdCloneOf(a);
  Quad.div(out, b instanceof Quad ? b : qdFrom(b), out);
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

// ---- Mode state & swappable zero-branch live-binding exports --------------

let _mode: FloatMode = 'auto';
let _precision: int = 16;

export let ZERO: FloatValue = Double.Zero;
export let ONE: FloatValue = Double.One;

export let float: FloatFrom = ddFrom;
export let bd: FloatFrom = ddFrom;
export let add: FloatBinOp = fpAdd;
export let sub: FloatBinOp = fpSub;
export let mul: FloatBinOp = fpMul;
export let div: FloatBinOp = fpDiv;
export let cmp: FloatCmp = fpCmp;
export let trimToDigits: FloatTrim = fpTrim;
export let deltaDivScale: FloatDelta = fpDeltaDivScale;
export let bdDeltaDivScale: FloatDelta = fpDeltaDivScale;

/** Direct zero-alloc in-place hot-loop bindings (swapped with `setFloatMode`). */
export let csqrAdd: FloatCsqrAdd = fpCsqrAdd;
export let addInPlace: FloatInPlaceBin = fpAddInPlace;
export let subInPlace: FloatInPlaceBin = fpSubInPlace;
export let mulInPlace: FloatInPlaceBin = fpMulInPlace;
export let sqrInPlace: FloatInPlaceUn = fpSqrInPlace;
export let clone: FloatClone = fpClone;

function normalizeMode(mode?: FloatMode | string): FloatMode {
  return (
    mode === 'number' || mode === 'double' || mode === 'triple' || mode === 'quad'
    || mode === 'fixed' || mode === 'auto'
  ) ? mode : _mode;
}

/** Active default CPU float mode (`'auto' | 'number' | 'double' | 'triple' | 'quad' | 'fixed'`). */
export function getFloatMode(): FloatMode {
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
  if (_mode === 'auto') applyBackendTier(backendTierFor(_precision, 'auto'));
  return _precision;
}

/** Convert `v` with the active backend and return a new value. */
export function from(v: FloatInput): FloatValue {
  if (_mode === 'number' || (_mode === 'auto' && backendTierFor(_precision) === 'number')) return Single.from(v);
  if (_mode === 'double' || (_mode === 'auto' && backendTierFor(_precision) === 'double')) return Double.from(v);
  if (_mode === 'triple' || (_mode === 'auto' && backendTierFor(_precision) === 'triple')) return Triple.from(v);
  if (_mode === 'quad' || (_mode === 'auto' && backendTierFor(_precision) === 'quad')) return Quad.from(v);
  return fpAlign(Fixed.from(v));
}

function applyBackendTier(tier: BackendTier): void {
  if (tier === 'number') {
    ZERO = Single.Zero; ONE = Single.One;
    float = numFrom; bd = numFrom;
    add = numAdd; sub = numSub; mul = numMul; div = numDiv; cmp = numCmp;
    trimToDigits = numTrim;
    deltaDivScale = numDeltaDivScale; bdDeltaDivScale = numDeltaDivScale;
    csqrAdd = numCsqrAdd;
    addInPlace = numAddInPlace; subInPlace = numSubInPlace;
    mulInPlace = numMulInPlace; sqrInPlace = numSqrInPlace;
    clone = numClone;
  } else if (tier === 'double') {
    ZERO = Double.Zero; ONE = Double.One;
    float = ddFrom; bd = ddFrom;
    add = ddAdd; sub = ddSub; mul = ddMul; div = ddDiv; cmp = ddCmp;
    trimToDigits = ddTrim;
    deltaDivScale = ddDeltaDivScale; bdDeltaDivScale = ddDeltaDivScale;
    csqrAdd = ddCsqrAdd;
    addInPlace = ddAddInPlace; subInPlace = ddSubInPlace;
    mulInPlace = ddMulInPlace; sqrInPlace = ddSqrInPlace;
    clone = ddClone;
  } else if (tier === 'triple') {
    ZERO = Triple.Zero; ONE = Triple.One;
    float = tdFrom; bd = tdFrom;
    add = tdAddOp; sub = tdSubOp; mul = tdMulOp; div = tdDivOp; cmp = tdCmpOp;
    trimToDigits = tdTrim;
    deltaDivScale = tdDeltaDivScale; bdDeltaDivScale = tdDeltaDivScale;
    csqrAdd = tdCsqrAdd;
    addInPlace = tdAddInPlace; subInPlace = tdSubInPlace;
    mulInPlace = tdMulInPlace; sqrInPlace = tdSqrInPlace;
    clone = tdClone;
  } else if (tier === 'quad') {
    ZERO = Quad.Zero; ONE = Quad.One;
    float = qdFrom; bd = qdFrom;
    add = qdAddOp; sub = qdSubOp; mul = qdMulOp; div = qdDivOp; cmp = qdCmpOp;
    trimToDigits = qdTrim;
    deltaDivScale = qdDeltaDivScale; bdDeltaDivScale = qdDeltaDivScale;
    csqrAdd = qdCsqrAdd;
    addInPlace = qdAddInPlace; subInPlace = qdSubInPlace;
    mulInPlace = qdMulInPlace; sqrInPlace = qdSqrInPlace;
    clone = qdClone;
  } else {
    ZERO = Fixed.Zero; ONE = Fixed.One;
    float = fpFrom; bd = fpFrom;
    add = fpAdd; sub = fpSub; mul = fpMul; div = fpDiv; cmp = fpCmp;
    trimToDigits = fpTrim;
    deltaDivScale = fpDeltaDivScale; bdDeltaDivScale = fpDeltaDivScale;
    csqrAdd = fpCsqrAdd;
    addInPlace = fpAddInPlace; subInPlace = fpSubInPlace;
    mulInPlace = fpMulInPlace; sqrInPlace = fpSqrInPlace;
    clone = fpClone;
  }
}

/** Switch global CPU float mode (`'auto' | 'number' | 'double' | 'triple' | 'quad' | 'fixed'`) with zero-branch dispatch. */
export function setFloatMode(mode: FloatMode): FloatMode {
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
      csqrAdd: numCsqrAdd,
      addInPlace: numAddInPlace, subInPlace: numSubInPlace,
      mulInPlace: numMulInPlace, sqrInPlace: numSqrInPlace,
      clone: numClone,
      trimToDigits: numTrim, deltaDivScale: numDeltaDivScale,
      frexp, toNumber, rounding, negLog10Abs, digitsForScale,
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
      csqrAdd: ddCsqrAdd,
      addInPlace: ddAddInPlace, subInPlace: ddSubInPlace,
      mulInPlace: ddMulInPlace, sqrInPlace: ddSqrInPlace,
      clone: ddClone,
      trimToDigits: ddTrim, deltaDivScale: ddDeltaDivScale,
      frexp, toNumber, rounding, negLog10Abs, digitsForScale,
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
      csqrAdd: tdCsqrAdd,
      addInPlace: tdAddInPlace, subInPlace: tdSubInPlace,
      mulInPlace: tdMulInPlace, sqrInPlace: tdSqrInPlace,
      clone: tdClone,
      trimToDigits: tdTrim, deltaDivScale: tdDeltaDivScale,
      frexp, toNumber, rounding, negLog10Abs, digitsForScale,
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
      csqrAdd: qdCsqrAdd,
      addInPlace: qdAddInPlace, subInPlace: qdSubInPlace,
      mulInPlace: qdMulInPlace, sqrInPlace: qdSqrInPlace,
      clone: qdClone,
      trimToDigits: qdTrim, deltaDivScale: qdDeltaDivScale,
      frexp, toNumber, rounding, negLog10Abs, digitsForScale,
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
    csqrAdd: fpCsqrAdd,
    addInPlace: fpAddInPlace, subInPlace: fpSubInPlace,
    mulInPlace: fpMulInPlace, sqrInPlace: fpSqrInPlace,
    clone: fpClone,
    trimToDigits: fpTrim, deltaDivScale: fpDeltaDivScale,
    frexp, toNumber, rounding, negLog10Abs, digitsForScale,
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

/**
 * Digits for the reference orbit from view half-width `hx` (URL `scale`).
 * View width is 2|hx|; pixel spacing ΔC = 2|hx|/P; guard K = 2.
 */
export function digitsForScale(hx: FloatInput, opts: DigitsForScaleOpts = {}): int {
  const P = Math.max(1, opts.pixels != null ? Number(opts.pixels) : 1024);
  const lg = negLog10Abs(hx);
  if (lg == null) return 64;
  const need = lg + Math.log10(P / 2) + 2;
  return Math.max(2, Math.ceil(need - 1e-12));
}

export function toNumber(a: FloatInput): float {
  if (typeof a === 'number') return a;
  if (a instanceof Single || a instanceof Double || a instanceof Triple || a instanceof Quad || a instanceof Fixed) return a.toNumber();
  return float(a).toNumber();
}

/** x = m · 2^e with m ∈ [0.5, 1) (works below f64 range). Zero → { m: 0, e: 0 }. */
export function frexp(v: FloatInput, out?: FrexpParts): FrexpParts {
  const dst = out !== undefined ? out : { m: 0, e: 0 };
  const x = (v instanceof Single || v instanceof Double || v instanceof Triple || v instanceof Quad || v instanceof Fixed) ? v : float(v);
  return x.frexp(dst);
}

applyBackendTier(backendTierFor(_precision, 'auto'));

export const bdFrexp = frexp;

/** Complex number with high-precision components. */
export function C(x: FloatInput, y: FloatInput = ZERO): Complex {
  return { x: float(x), y: float(y) };
}
