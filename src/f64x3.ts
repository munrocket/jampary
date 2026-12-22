import {
  realCos, realExp, realLog, realPow, realSin,
  parseSpecialFloat, isDecimalString, invalidNumber, RealOps,
} from './transcendental';
import {
  F64, SPLITTER, LN2_DECIMAL, P10_HI, P10_LO,
  _scanChunks, _scanChunkCount, _scanNeg, _scanSig, _scanMag10, _scanLastLen,
  _f64Mant, _f64Divex, f64ToBigIntParts,
  bigIntFixedToF64, parseDecimalToBigIntFixed, frexpScalar, log10AbsScalar, negLog10AbsScalar,
  scanPlainDecimal, assembleDecimal, needsTrim, cmpDoublePow10, floorLog10Double,
  formatLimbsExact, padDigits, extractFloor, applyDigitCarry, roundHalfEvenDigit,
  scalePow2, asSafeIntFromNumber,
} from './f64';
import { F64x2 } from './f64x2';

type float = number;
type int = number;

const T10S_0 = new Float64Array(16);
const T10S_1 = new Float64Array(16);
const T10S_2 = new Float64Array(16);
const T10SI_0 = new Float64Array(16);
const T10SI_1 = new Float64Array(16);
const T10SI_2 = new Float64Array(16);
const T10B_0 = new Float64Array(39);
const T10B_1 = new Float64Array(39);
const T10B_2 = new Float64Array(39);

let _fmtT: F64x3;
let _powT: F64x3;

function tripleMulPow10(X: F64x3, e: int, out: F64x3): void {
  if (e === 0) { out.copy(X); return; }
  const neg = e < 0;
  const n = neg ? -e : e;
  const k = (n / 16) | 0;
  const r = n - k * 16;
  if (r !== 0) {
    if (neg) { _powT.x0 = T10SI_0[r]; _powT.x1 = T10SI_1[r]; _powT.x2 = T10SI_2[r]; }
    else { _powT.x0 = T10S_0[r]; _powT.x1 = T10S_1[r]; _powT.x2 = T10S_2[r]; }
    F64x3.mul(X, _powT, out);
  } else {
    out.copy(X);
  }
  if (k !== 0) {
    const idx = 19 + (neg ? -k : k);
    _powT.x0 = T10B_0[idx]; _powT.x1 = T10B_1[idx]; _powT.x2 = T10B_2[idx];
    F64x3.mul(out, _powT, out);
  }
}

function combineTripleChunks(out: F64x3): void {
  const n = _scanChunkCount;
  out.set(_scanChunks[0], 0.0, 0.0);
  for (let i = 1; i < n; i++) {
    const len = i === n - 1 ? _scanLastLen : 15;
    F64x3.mulNumber(out, P10_HI[308 + len], out);
    F64x3.addNumber(out, _scanChunks[i], out);
  }
  const scale = _scanMag10 - _scanSig + 1;
  if (scale !== 0) tripleMulPow10(out, scale, out);
  if (_scanNeg) F64x3.neg(out, out);
}

function tryParseTriplePlain(s: string): F64x3 | null {
  const kind = scanPlainDecimal(s, 48);
  if (kind === 2) return null;
  const out = new F64x3();
  if (kind === 1) return out.set(_scanNeg ? -0.0 : 0.0, 0.0, 0.0);
  if (kind === 3) invalidNumber('F64x3.fromString', s);
  if (_scanMag10 < -308) return out.set(_scanNeg ? -0.0 : 0.0, 0.0, 0.0);
  if (_scanMag10 > 308) return out.set(_scanNeg ? -Infinity : Infinity, 0.0, 0.0);
  const scale = _scanMag10 - _scanSig + 1;
  if (scale < -304 || scale > 304) return null;
  combineTripleChunks(out);
  return out;
}

function formatTripleFast(X: F64x3, d: int, forceScientific: boolean, keepTrailingZeros: boolean): string | null {
  if (d > 45) return null;
  const hi = X.x0;
  if (hi === 0.0 || !Number.isFinite(hi)) return null;
  const neg = hi < 0.0;
  if (neg) F64x3.neg(X, _fmtT); else _fmtT.copy(X);
  let exp10 = floorLog10Double(_fmtT.x0, _fmtT.x1);
  if (exp10 < -290 || exp10 > 290) return null;
  const lead = d < 15 ? d : 15;
  tripleMulPow10(_fmtT, (lead - 1) - exp10, _fmtT);
  if (cmpDoublePow10(_fmtT.x0, _fmtT.x1, lead) >= 0) { F64x3.mulNumber(_fmtT, 0.1, _fmtT); exp10++; }
  else if (cmpDoublePow10(_fmtT.x0, _fmtT.x1, lead - 1) < 0) { F64x3.mulNumber(_fmtT, 10, _fmtT); exp10--; }
  let raw = '';
  let left = d;
  while (left > 0) {
    const width = left < 15 ? left : 15;
    if (raw.length > 0) F64x3.mulNumber(_fmtT, P10_HI[308 + width], _fmtT);
    let ip = extractFloor(_fmtT.x0, _fmtT.x1);
    F64x3.subNumber(_fmtT, ip, _fmtT);
    left -= width;
    if (left === 0) {
      const frac = _fmtT.x0 + _fmtT.x1 + _fmtT.x2;
      const rounded = roundHalfEvenDigit(ip, frac);
      if (rounded.tie) return null;
      ip = rounded.value;
      if (ip >= P10_HI[308 + width]) {
        const carried = applyDigitCarry(raw + '9'.repeat(width), d, exp10);
        raw = carried.raw;
        exp10 = carried.exp10;
      } else {
        raw += padDigits(ip, width);
      }
    } else {
      raw += padDigits(ip, width);
    }
  }
  return assembleDecimal(neg, exp10, raw, d, forceScientific, keepTrailingZeros);
}

// ============================================================================
// F64x3 — Zero-allocation 159-bit IEEE-754 triple-double (3 × f64, ~47.8 digits)
// ============================================================================

/** Branchless 4 -> 3 QuickTwoSum renormalization (Lauter / Hida–Li–Bailey). */
function tdRenorm4(c0: float, c1: float, c2: float, c3: float, out: F64x3): F64x3 {
  const s = c2 + c3, e3 = c3 - (s - c2);
  const t = c1 + s,  e2 = s  - (t - c1);
  const b0 = c0 + t, e1 = t  - (b0 - c0);
  const r0 = b0 + e1, d1 = e1 - (r0 - b0);
  const r1 = d1 + e2, d2 = e2 - (r1 - d1);
  out.x0 = r0;
  out.x1 = r1;
  out.x2 = d2 + e3;
  return out;
}

/** Branchless 159-bit F64x3 addition (~155+ bits exact). */
function add33(a0: float, a1: float, a2: float, b0: float, b1: float, b2: float, out: F64x3): F64x3 {
  let s0 = a0 + b0, v = s0 - a0, t0 = (b0 - v) + (a0 - (s0 - v));
  let s1 = a1 + b1; v = s1 - a1; const t1 = (b1 - v) + (a1 - (s1 - v));
  const s2 = a2 + b2; v = s2 - a2; const t2 = (b2 - v) + (a2 - (s2 - v));

  let r = s1 + t0; v = r - s1; t0 = (t0 - v) + (s1 - (r - v)); s1 = r;

  r = s2 + t0; v = r - s2; const u1 = (t0 - v) + (s2 - (r - v));
  const r2 = r + t1; v = r2 - r; const u2 = (t1 - v) + (r - (r2 - v));
  return tdRenorm4(s0, s1, r2, u1 + u2 + t2, out);
}

/** Branchless 159-bit F64x3 multiplication (3 TwoProds + 3 muls, 4 splits). */
function mul33(a0: float, a1: float, a2: float, b0: float, b1: float, b2: float, out: F64x3): F64x3 {
  let t: float;
  t = SPLITTER * a0; const a0h = t + (a0 - t), a0l = a0 - a0h;
  t = SPLITTER * a1; const a1h = t + (a1 - t), a1l = a1 - a1h;
  t = SPLITTER * b0; const b0h = t + (b0 - t), b0l = b0 - b0h;
  t = SPLITTER * b1; const b1h = t + (b1 - t), b1l = b1 - b1h;

  const p0 = a0 * b0, q0 = ((a0h * b0h - p0) + a0h * b0l + a0l * b0h) + a0l * b0l;
  const p1 = a0 * b1, q1 = ((a0h * b1h - p1) + a0h * b1l + a0l * b1h) + a0l * b1l;
  const p2 = a1 * b0, q2 = ((a1h * b0h - p2) + a1h * b0l + a1l * b0h) + a1l * b0l;

  let r = p1 + p2, v = r - p1; const u1 = (p2 - v) + (p1 - (r - v));
  const s1 = r + q0; v = s1 - r; const u2 = (q0 - v) + (r - (s1 - v));
  const mtail = q1 + q2 + (a0 * b2 + a1 * b1 + a2 * b0);
  r = u1 + u2; v = r - u1; let e2 = (u2 - v) + (u1 - (r - v));
  const s2 = r + mtail; v = s2 - r; e2 += (mtail - v) + (r - (s2 - v));
  return tdRenorm4(p0, s1, s2, e2, out);
}

/** Branchless 159-bit F64x3 squaring (2 TwoProds + 2 muls, 2 splits). */
function tdSqr(a0: float, a1: float, a2: float, out: F64x3): F64x3 {
  let t: float;
  t = SPLITTER * a0; const a0h = t + (a0 - t), a0l = a0 - a0h;
  t = SPLITTER * a1; const a1h = t + (a1 - t), a1l = a1 - a1h;

  const p0 = a0 * a0, hl0 = a0h * a0l, q0 = ((a0h * a0h - p0) + hl0 + hl0) + a0l * a0l;
  const a02 = 2.0 * a0, a02h = 2.0 * a0h, a02l = 2.0 * a0l;
  const p1 = a02 * a1, q1 = ((a02h * a1h - p1) + a02h * a1l + a02l * a1h) + a02l * a1l;

  const s1 = p1 + q0; let v = s1 - p1; const e1 = (q0 - v) + (p1 - (s1 - v));
  const r = e1 + q1; v = r - e1; let e2 = (q1 - v) + (e1 - (r - v));
  const t2 = a02 * a2 + a1 * a1;
  const s2 = r + t2; v = s2 - r; e2 += (t2 - v) + (r - (s2 - v));
  return tdRenorm4(p0, s1, s2, e2, out);
}

/** Exact F64x3 * scalar f64 (2 TwoProds + 1 mul). */
function tdMul1(a0: float, a1: float, a2: float, b: float, out: F64x3): F64x3 {
  let t: float;
  t = SPLITTER * b;  const bh = t + (b - t), bl = b - bh;
  t = SPLITTER * a0; const a0h = t + (a0 - t), a0l = a0 - a0h;
  t = SPLITTER * a1; const a1h = t + (a1 - t), a1l = a1 - a1h;

  const p0 = a0 * b, q0 = ((a0h * bh - p0) + a0h * bl + a0l * bh) + a0l * bl;
  const p1 = a1 * b, q1 = ((a1h * bh - p1) + a1h * bl + a1l * bh) + a1l * bl;
  const p2 = a2 * b;

  const s1 = p1 + q0; let v = s1 - p1; const e1 = (q0 - v) + (p1 - (s1 - v));
  const r = p2 + q1; v = r - p2; let e2 = (q1 - v) + (p2 - (r - v));
  const s2 = r + e1; v = s2 - r; e2 += (e1 - v) + (r - (s2 - v));
  return tdRenorm4(p0, s1, s2, e2, out);
}

/** F64x3 * F64x2-length `(b0, b1)` skipping a zero third limb. */
function tdMul2(a0: float, a1: float, a2: float, b0: float, b1: float, out: F64x3): F64x3 {
  return mul33(a0, a1, a2, b0, b1, 0.0, out);
}

export class F64x3 {
  /** Safe decimal digit budget for Mandelbrot reference orbits (159 bits ~ 47.8 digits, >= 22 guard bits). */
  static get MAX_ORBIT_DIGITS(): int { return 41; }
  /** Full decimal precision (~159 bits * log10(2)). */
  static get DIGITS(): int { return 47; }

  x0: float;
  x1: float;
  x2: float;

  /** Monomorphic constructor: `new F64x3(x0 = 0, x1 = 0, x2 = 0)`. */
  constructor(x0: float = 0.0, x1: float = 0.0, x2: float = 0.0) {
    this.x0 = x0;
    this.x1 = x1;
    this.x2 = x2;
  }

  /* In-place mutators */

  set(x0: float, x1: float = 0.0, x2: float = 0.0): this {
    this.x0 = x0;
    this.x1 = x1;
    this.x2 = x2;
    return this;
  }

  copy(X: F64x3): this {
    this.x0 = X.x0;
    this.x1 = X.x1;
    this.x2 = X.x2;
    return this;
  }

  /* Frozen zero-allocation singleton constants */

  static get Zero(): F64x3 { return _T_ZERO; }
  static get One(): F64x3 { return _T_ONE; }
  static get Pi(): F64x3 { return _T_PI; }
  static get E(): F64x3 { return _T_E; }
  static get Log2(): F64x3 {
    if (_T_LOG2 === undefined) _T_LOG2 = Object.freeze(F64x3.fromString(LN2_DECIMAL));
    return _T_LOG2;
  }

  /* Static factories & conversions (return a new value) */

  static clone(X: F64x3): F64x3 {
    return new F64x3(X.x0, X.x1, X.x2);
  }

  static fromNumber(x: float): F64x3 {
    return new F64x3(x, 0.0, 0.0);
  }

  static fromDouble(d: F64x2, out: F64x3): F64x3 {
    return out.set(d.hi, d.lo, 0.0);
  }

  static fromParts(x0: float, x1: float, x2: float, out: F64x3): F64x3 {
    return tdRenorm4(x0, x1, x2, 0.0, out);
  }

  /** Exact binary conversion from fixed-point BigInt (`bn * 2^-bits`) to 159-bit F64x3. */
  static fromBigIntFixed(bn: bigint, bits: int, out: F64x3): F64x3 {
    const dst = out;
    if (bn === 0n) return dst.set(0.0, 0.0, 0.0);
    let rem = bn;
    let curBits = bits;
    const extractLimb = (): float => {
      if (rem === 0n) return 0.0;
      const limb = bigIntFixedToF64(rem, curBits);
      if (limb === 0.0 || !Number.isFinite(limb)) return limb;
      if (f64ToBigIntParts(limb)) {
        const md = curBits > _f64Divex ? curBits : _f64Divex;
        const rScaled = md > curBits ? (rem << BigInt(md - curBits)) : rem;
        const lScaled = md > _f64Divex ? (_f64Mant << BigInt(md - _f64Divex)) : _f64Mant;
        rem = rScaled - lScaled;
        curBits = md;
      }
      return limb;
    };
    const x0 = extractLimb();
    if (!Number.isFinite(x0) || x0 === 0.0) return dst.set(x0, 0.0, 0.0);
    const x1 = extractLimb();
    const x2 = rem === 0n ? 0.0 : bigIntFixedToF64(rem, curBits);
    return tdRenorm4(x0, x1, x2, 0.0, dst);
  }

  static fromFixed(v: any, out: F64x3): F64x3 {
    F64x3.fromInto(v, out);
    return out;
  }

  /** Write `from(v)` into `out` (internal zero-alloc helper). */
  static fromInto(v: any, out: F64x3): F64x3 {
    if (typeof v === 'number') return out.set(v, 0.0, 0.0);
    if (typeof v === 'string') {
      const parsed = F64x3.fromString(v);
      return out.copy(parsed);
    }
    if (typeof v === 'bigint') return F64x3.fromBigIntFixed(v, 0, out);
    if (v instanceof F64x3) return out.copy(v);
    if (v instanceof F64x2) return F64x3.fromDouble(v, out);
    if (v instanceof F64) return out.set(v.x, 0.0, 0.0);
    if (v && typeof v.bn === 'bigint' && typeof v.bits === 'number') {
      return F64x3.fromBigIntFixed(v.bn, v.bits, out);
    }
    if (v && typeof v.hi === 'number' && typeof v.lo === 'number') {
      return F64x3.fromParts(v.hi, v.lo, 0.0, out);
    }
    if (v && typeof v.x0 === 'number' && typeof v.x1 === 'number' && typeof v.x2 === 'number') {
      return F64x3.fromParts(v.x0, v.x1, v.x2, out);
    }
    const parsed = F64x3.fromString(String(v));
    return out.copy(parsed);
  }

  /** Parse decimal / scientific string into exact 159-bit F64x3 (up to ~47.8 digits). */
  static fromString(str: string): F64x3 {
    const trimmed = needsTrim(str) ? str.trim() : str;
    const special = parseSpecialFloat(trimmed);
    if (special !== null) {
      const dst = new F64x3();
      return Number.isNaN(special) ? dst.set(NaN, NaN, NaN) : dst.set(special, 0.0, 0.0);
    }
    const fast = tryParseTriplePlain(trimmed);
    if (fast !== null) return fast;
    if (!isDecimalString(trimmed)) invalidNumber('F64x3.fromString', str);
    const dst = new F64x3();
    const parsed = parseDecimalToBigIntFixed(str, 58);
    if (parsed.kind === 1) return dst.set(parsed.sign < 0 ? -0.0 : 0.0, 0.0, 0.0);
    if (parsed.kind === 2) return dst.set(parsed.sign < 0 ? -Infinity : Infinity, 0.0, 0.0);
    if (parsed.kind === 3) {
      const special = parseSpecialFloat(str);
      if (special !== null) return dst.set(special, special === special ? 0.0 : NaN, 0.0);
      invalidNumber('F64x3.fromString', str);
    }
    F64x3.fromBigIntFixed(parsed.bn, parsed.bits, dst);
    return dst;
  }

  /** Coerce `bigint | F64x4 | F64x3 | F64x2 | Fixed | number | string` into a `F64x3`. */
  static from(v: any): F64x3 {
    const out = new F64x3();
    F64x3.fromInto(v, out);
    return out;
  }

  /* Conversions out & deep-zoom utilities */

  toNumber(): float {
    return this.x0;
  }

  toParts(out: float[]): float[] {
    out[0] = this.x0; out[1] = this.x1; out[2] = this.x2;
    return out;
  }

  /** Convert this 159-bit F64x3 to binary fixed-point BigInt (`round(this * 2^bits)`). */
  toBigIntFixed(bits: int): bigint {
    const addLimb = (val: float): bigint => {
      if (val === 0.0 || !f64ToBigIntParts(val)) return 0n;
      const delta = bits - _f64Divex;
      return delta === 0 ? _f64Mant : (delta > 0 ? (_f64Mant << BigInt(delta)) : (_f64Mant >> BigInt(-delta)));
    };
    return addLimb(this.x0) + addLimb(this.x1) + addLimb(this.x2);
  }

  frexp(out: { m: float; e: int }): { m: float; e: int } {
    return frexpScalar(this.x0, out);
  }

  log10Abs(): float {
    return log10AbsScalar(this.x0);
  }

  negLog10Abs(): float | null {
    return negLog10AbsScalar(this.x0);
  }

  static deltaDivScale(a: F64x3, b: F64x3, scaleM: float, scaleE: int): float {
    add33(a.x0, a.x1, a.x2, -b.x0, -b.x1, -b.x2, _tt1);
    const d = _tt1.x0;
    if (d === 0.0) return 0.0;
    return (d / scaleM) * Math.pow(2, -scaleE);
  }

  privateFormat(digits: int | undefined, forceScientific: boolean): string {
    if (Number.isNaN(this.x0)) return 'NaN';
    if (!Number.isFinite(this.x0)) return this.x0 > 0 ? 'Infinity' : '-Infinity';
    if (this.x0 === 0.0 && this.x1 === 0.0 && this.x2 === 0.0) return '0';
    const d = digits !== undefined
      ? Math.max(1, Math.min(48, digits | 0))
      : (this.x1 === 0.0 && this.x2 === 0.0 ? 16 : 47);
    const fast = formatTripleFast(this, d, forceScientific, digits !== undefined);
    if (fast !== null) return fast;
    return formatLimbsExact(this.x0, this.x1, this.x2, 0.0, d, forceScientific, digits !== undefined);
  }

  toScientific(digits?: int): string { return this.privateFormat(digits, true); }
  toExponential(precision?: int): string { return this.privateFormat(precision !== undefined ? precision + 1 : undefined, true); }
  toString(digits?: int): string { return this.privateFormat(digits, false); }

  /* Significant-digit rounded ops */

  static roundToDigits(X: F64x3, _digits?: int): F64x3 { return F64x3.clone(X); }
  static trimToDigits(X: F64x3, digits: int): F64x3 {
    if (X.x0 === 0.0 && X.x1 === 0.0 && X.x2 === 0.0) return new F64x3(0.0, 0.0, 0.0);
    return F64x3.fromString(X.toString(Math.max(2, Math.min(47, digits | 0))));
  }

  /* Zero-allocation static arithmetic (required `out`, return void) */

  static isZero(X: F64x3): boolean {
    return X.x0 === 0.0 && X.x1 === 0.0 && X.x2 === 0.0;
  }

  static abs(X: F64x3, out: F64x3): void {
    if (X.x0 < 0.0) { out.x0 = -X.x0; out.x1 = -X.x1; out.x2 = -X.x2; }
    else if (out !== X) { out.copy(X); }
  }

  static sign(X: F64x3): int {
    if (X.x0 > 0.0) return 1;
    if (X.x0 < 0.0) return -1;
    if (X.x1 > 0.0 || (X.x1 === 0.0 && X.x2 > 0.0)) return 1;
    if (X.x1 < 0.0 || (X.x1 === 0.0 && X.x2 < 0.0)) return -1;
    return 0;
  }

  static max(X: F64x3, Y: F64x3, out: F64x3): void {
    if (Number.isNaN(X.x0) || Number.isNaN(Y.x0)) { out.set(NaN, NaN, NaN); return; }
    const src = F64x3.cmp(X, Y) >= 0 ? X : Y;
    if (out !== src) out.copy(src);
  }

  static min(X: F64x3, Y: F64x3, out: F64x3): void {
    if (Number.isNaN(X.x0) || Number.isNaN(Y.x0)) { out.set(NaN, NaN, NaN); return; }
    const src = F64x3.cmp(X, Y) <= 0 ? X : Y;
    if (out !== src) out.copy(src);
  }

  static neg(X: F64x3, out: F64x3): void {
    out.x0 = -X.x0; out.x1 = -X.x1; out.x2 = -X.x2;
  }

  static add(X: F64x3, Y: F64x3, out: F64x3): void {
    add33(X.x0, X.x1, X.x2, Y.x0, Y.x1, Y.x2, out);
  }

  static sub(X: F64x3, Y: F64x3, out: F64x3): void {
    add33(X.x0, X.x1, X.x2, -Y.x0, -Y.x1, -Y.x2, out);
  }

  static mul(X: F64x3, Y: F64x3, out: F64x3): void {
    mul33(X.x0, X.x1, X.x2, Y.x0, Y.x1, Y.x2, out);
  }

  static div(X: F64x3, Y: F64x3, out: F64x3): void {
    const b0 = Y.x0, b1 = Y.x1, b2 = Y.x2;
    const a0 = X.x0, a1 = X.x1, a2 = X.x2;
    if (b0 === 0.0 || !Number.isFinite(a0) || !Number.isFinite(b0)) {
      const q0 = a0 / b0;
      tdMul1(b0, b1, b2, q0, _tt1);
      add33(a0, a1, a2, -_tt1.x0, -_tt1.x1, -_tt1.x2, _tt2);
      const q1 = _tt2.x0 / b0;
      tdMul1(b0, b1, b2, q1, _tt1);
      add33(_tt2.x0, _tt2.x1, _tt2.x2, -_tt1.x0, -_tt1.x1, -_tt1.x2, _tt2);
      const q2 = _tt2.x0 / b0;
      tdMul1(b0, b1, b2, q2, _tt1);
      add33(_tt2.x0, _tt2.x1, _tt2.x2, -_tt1.x0, -_tt1.x1, -_tt1.x2, _tt2);
      const q3 = _tt2.x0 / b0;
      tdRenorm4(q0, q1, q2, q3, out);
      return;
    }
    _ddInvA.hi = b0; _ddInvA.lo = b1;
    F64x2.inv(_ddInvA, _ddInvB);
    const r0 = _ddInvB.hi, r1 = _ddInvB.lo;
    tdMul2(b0, b1, b2, r0, r1, _tt1);
    const e0 = (1.0 - _tt1.x0) - _tt1.x1 - _tt1.x2;
    tdRenorm4(r0, r1, r0 * e0, 0.0, _tt2);
    mul33(a0, a1, a2, _tt2.x0, _tt2.x1, _tt2.x2, out);
  }

  static addNumber(X: F64x3, f: float, out: F64x3): void {
    add33(X.x0, X.x1, X.x2, f, 0.0, 0.0, out);
  }

  static subNumber(X: F64x3, f: float, out: F64x3): void {
    add33(X.x0, X.x1, X.x2, -f, 0.0, 0.0, out);
  }

  static mulNumber(X: F64x3, f: float, out: F64x3): void {
    tdMul1(X.x0, X.x1, X.x2, f, out);
  }

  static divNumber(X: F64x3, f: float, out: F64x3): void {
    _tt3.set(f, 0.0, 0.0);
    F64x3.div(X, _tt3, out);
  }

  static sqr(X: F64x3, out: F64x3): void {
    tdSqr(X.x0, X.x1, X.x2, out);
  }

  static inv(X: F64x3, out: F64x3): void {
    _tt3.copy(X);
    _tt4.set(1.0, 0.0, 0.0);
    F64x3.div(_tt4, _tt3, out);
  }

  /** 159-bit square root via float64 seed + 2 Newton refinements (53 -> 106 -> 159 bits). */
  static sqrt(X: F64x3, out: F64x3): void {
    if (X.x0 === 0.0) { out.set(0.0, 0.0, 0.0); return; }
    if (X.x0 < 0.0) { out.set(NaN, NaN, NaN); return; }
    _tSqrtA.copy(X);
    out.set(Math.sqrt(X.x0), 0.0, 0.0);
    for (let i = 0; i < 2; i++) {
      F64x3.div(_tSqrtA, out, _tSqrtT);
      F64x3.add(out, _tSqrtT, out);
      out.x0 *= 0.5; out.x1 *= 0.5; out.x2 *= 0.5;
    }
  }

  static exp(X: F64x3, out: F64x3): void { realExp(tripleOps, X, out); }
  static log(X: F64x3, out: F64x3): void { realLog(tripleOps, X, out); }
  static sin(X: F64x3, out: F64x3): void { realSin(tripleOps, X, out); }
  static cos(X: F64x3, out: F64x3): void { realCos(tripleOps, X, out); }
  static pow(X: F64x3, Y: F64x3, out: F64x3): void { realPow(tripleOps, X, Y, out); }

  /**
   * Fused zero-allocation register-only 159-bit Mandelbrot step:
   *   (zx + i*zy) <- (zx + i*zy)^2 + (cx + i*cy)
   * Pre-splits (x0, x1, y0, y1) once (4 splits total, 7 EFT products, 0 scratch object traffic).
   */
  static csqrAdd(zx: F64x3, zy: F64x3, cx: F64x3, cy: F64x3): void {
    const x0 = zx.x0, x1 = zx.x1, x2 = zx.x2;
    const y0 = zy.x0, y1 = zy.x1, y2 = zy.x2;
    let t: float, v: float, r: float, r2: float, s: float, b0: float, d1: float, d2: float, e1: float, e2: float, e3: float;

    t = SPLITTER * x0; const x0h = t + (x0 - t), x0l = x0 - x0h;
    t = SPLITTER * x1; const x1h = t + (x1 - t), x1l = x1 - x1h;
    t = SPLITTER * y0; const y0h = t + (y0 - t), y0l = y0 - y0h;
    t = SPLITTER * y1; const y1h = t + (y1 - t), y1l = y1 - y1h;

    // x^2 -> (xx0, xx1, xx2)
    const xp0 = x0 * x0, xhl = x0h * x0l, xq0 = ((x0h * x0h - xp0) + xhl + xhl) + x0l * x0l;
    const x02 = 2.0 * x0, x02h = 2.0 * x0h, x02l = 2.0 * x0l;
    const xp1 = x02 * x1, xq1 = ((x02h * x1h - xp1) + x02h * x1l + x02l * x1h) + x02l * x1l;
    const xs1 = xp1 + xq0; v = xs1 - xp1; const xe1 = (xq0 - v) + (xp1 - (xs1 - v));
    const xs2 = xe1 + xq1 + x02 * x2 + x1 * x1;
    s = xs1 + xs2; e2 = xs2 - (s - xs1);
    const xx0 = xp0 + s; e1 = s - (xx0 - xp0);
    const xx1 = e1 + e2, xx2 = e2 - (xx1 - e1);

    // y^2 -> (yy0, yy1, yy2)
    const yp0 = y0 * y0, yhl = y0h * y0l, yq0 = ((y0h * y0h - yp0) + yhl + yhl) + y0l * y0l;
    const y02 = 2.0 * y0, y02h = 2.0 * y0h, y02l = 2.0 * y0l;
    const yp1 = y02 * y1, yq1 = ((y02h * y1h - yp1) + y02h * y1l + y02l * y1h) + y02l * y1l;
    const ys1 = yp1 + yq0; v = ys1 - yp1; const ye1 = (yq0 - v) + (yp1 - (ys1 - v));
    const ys2 = ye1 + yq1 + y02 * y2 + y1 * y1;
    s = ys1 + ys2; e2 = ys2 - (s - ys1);
    const yy0 = yp0 + s; e1 = s - (yy0 - yp0);
    const yy1 = e1 + e2, yy2 = e2 - (yy1 - e1);

    // 2*x*y -> (xy0, xy1, xy2)
    const mp0 = x0 * y0, mq0 = ((x0h * y0h - mp0) + x0h * y0l + x0l * y0h) + x0l * y0l;
    const mp1 = x0 * y1, mq1 = ((x0h * y1h - mp1) + x0h * y1l + x0l * y1h) + x0l * y1l;
    const mp2 = x1 * y0, mq2 = ((x1h * y0h - mp2) + x1h * y0l + x1l * y0h) + x1l * y0l;
    r = mp1 + mp2; v = r - mp1; const mu1 = (mp2 - v) + (mp1 - (r - v));
    const ms1 = r + mq0; v = ms1 - r; const mu2 = (mq0 - v) + (r - (ms1 - v));
    const ms2 = mu1 + mu2 + mq1 + mq2 + (x0 * y2 + x1 * y1 + x2 * y0);
    s = ms1 + ms2; e2 = ms2 - (s - ms1);
    const m0 = mp0 + s; e1 = s - (m0 - mp0);
    const m1 = e1 + e2, m2 = e2 - (m1 - e1);
    const xy0 = 2.0 * m0, xy1 = 2.0 * m1, xy2 = 2.0 * m2;

    // dx = xx - yy
    let s0 = xx0 - yy0; v = s0 - xx0; let t0 = (-yy0 - v) + (xx0 - (s0 - v));
    let s1 = xx1 - yy1; v = s1 - xx1; let t1 = (-yy1 - v) + (xx1 - (s1 - v));
    let s2 = xx2 - yy2; v = s2 - xx2; let t2 = (-yy2 - v) + (xx2 - (s2 - v));
    r = s1 + t0; v = r - s1; t0 = (t0 - v) + (s1 - (r - v)); s1 = r;
    r = s2 + t0; v = r - s2; let u1 = (t0 - v) + (s2 - (r - v));
    r2 = r + t1; v = r2 - r; let u2 = (t1 - v) + (r - (r2 - v));
    let c3 = u1 + u2 + t2;
    s = r2 + c3; e3 = c3 - (s - r2);
    t = s1 + s; e2 = s - (t - s1);
    b0 = s0 + t; e1 = t - (b0 - s0);
    const dx0 = b0 + e1; d1 = e1 - (dx0 - b0);
    const dx1 = d1 + e2; d2 = e2 - (dx1 - d1);
    const dx2 = d2 + e3;

    // zx = dx + cx
    s0 = dx0 + cx.x0; v = s0 - dx0; t0 = (cx.x0 - v) + (dx0 - (s0 - v));
    s1 = dx1 + cx.x1; v = s1 - dx1; t1 = (cx.x1 - v) + (dx1 - (s1 - v));
    s2 = dx2 + cx.x2; v = s2 - dx2; t2 = (cx.x2 - v) + (dx2 - (s2 - v));
    r = s1 + t0; v = r - s1; t0 = (t0 - v) + (s1 - (r - v)); s1 = r;
    r = s2 + t0; v = r - s2; u1 = (t0 - v) + (s2 - (r - v));
    r2 = r + t1; v = r2 - r; u2 = (t1 - v) + (r - (r2 - v));
    c3 = u1 + u2 + t2;
    s = r2 + c3; e3 = c3 - (s - r2);
    t = s1 + s; e2 = s - (t - s1);
    b0 = s0 + t; e1 = t - (b0 - s0);
    zx.x0 = b0 + e1; d1 = e1 - (zx.x0 - b0);
    zx.x1 = d1 + e2; d2 = e2 - (zx.x1 - d1);
    zx.x2 = d2 + e3;

    // zy = xy + cy
    s0 = xy0 + cy.x0; v = s0 - xy0; t0 = (cy.x0 - v) + (xy0 - (s0 - v));
    s1 = xy1 + cy.x1; v = s1 - xy1; t1 = (cy.x1 - v) + (xy1 - (s1 - v));
    s2 = xy2 + cy.x2; v = s2 - xy2; t2 = (cy.x2 - v) + (xy2 - (s2 - v));
    r = s1 + t0; v = r - s1; t0 = (t0 - v) + (s1 - (r - v)); s1 = r;
    r = s2 + t0; v = r - s2; u1 = (t0 - v) + (s2 - (r - v));
    r2 = r + t1; v = r2 - r; u2 = (t1 - v) + (r - (r2 - v));
    c3 = u1 + u2 + t2;
    s = r2 + c3; e3 = c3 - (s - r2);
    t = s1 + s; e2 = s - (t - s1);
    b0 = s0 + t; e1 = t - (b0 - s0);
    zy.x0 = b0 + e1; d1 = e1 - (zy.x0 - b0);
    zy.x1 = d1 + e2; d2 = e2 - (zy.x1 - d1);
    zy.x2 = d2 + e3;
  }

  /* Static comparisons */

  static cmp(X: F64x3, Y: F64x3): int {
    if (X.x0 !== Y.x0) return X.x0 < Y.x0 ? -1 : 1;
    if (X.x1 !== Y.x1) return X.x1 < Y.x1 ? -1 : 1;
    return X.x2 < Y.x2 ? -1 : (X.x2 > Y.x2 ? 1 : 0);
  }
  static eq(X: F64x3, Y: F64x3): boolean { return X.x0 === Y.x0 && X.x1 === Y.x1 && X.x2 === Y.x2; }
  static ne(X: F64x3, Y: F64x3): boolean { return !F64x3.eq(X, Y); }
  static gt(X: F64x3, Y: F64x3): boolean { return F64x3.cmp(X, Y) > 0; }
  static lt(X: F64x3, Y: F64x3): boolean { return F64x3.cmp(X, Y) < 0; }
  static ge(X: F64x3, Y: F64x3): boolean { return F64x3.cmp(X, Y) >= 0; }
  static le(X: F64x3, Y: F64x3): boolean { return F64x3.cmp(X, Y) <= 0; }

  /* Instance wrappers (in-place; kernels snapshot inputs before writing `this`) */

  isZero(): boolean { return F64x3.isZero(this); }
  add(y: F64x3): this { F64x3.add(this, y, this); return this; }
  sub(y: F64x3): this { F64x3.sub(this, y, this); return this; }
  mul(y: F64x3): this { F64x3.mul(this, y, this); return this; }
  div(y: F64x3): this { F64x3.div(this, y, this); return this; }
  addFrom(v: any): this { F64x3.add(this, F64x3.from(v), this); return this; }
  subFrom(v: any): this { F64x3.sub(this, F64x3.from(v), this); return this; }
  mulFrom(v: any): this { F64x3.mul(this, F64x3.from(v), this); return this; }
  divFrom(v: any): this { F64x3.div(this, F64x3.from(v), this); return this; }
  addNumber(f: float): this { F64x3.addNumber(this, f, this); return this; }
  subNumber(f: float): this { F64x3.subNumber(this, f, this); return this; }
  mulNumber(f: float): this { F64x3.mulNumber(this, f, this); return this; }
  divNumber(f: float): this { F64x3.divNumber(this, f, this); return this; }
  abs(): this { F64x3.abs(this, this); return this; }
  sign(): int { return F64x3.sign(this); }
  max(y: F64x3): this { F64x3.max(this, y, this); return this; }
  min(y: F64x3): this { F64x3.min(this, y, this); return this; }
  neg(): this { F64x3.neg(this, this); return this; }
  inv(): this { F64x3.inv(this, this); return this; }
  sqr(): this { F64x3.sqr(this, this); return this; }
  sqrt(): this { F64x3.sqrt(this, this); return this; }
  exp(): this { F64x3.exp(this, this); return this; }
  log(): this { F64x3.log(this, this); return this; }
  sin(): this { F64x3.sin(this, this); return this; }
  cos(): this { F64x3.cos(this, this); return this; }
  pow(y: F64x3): this { F64x3.pow(this, y, this); return this; }
  cmp(y: F64x3): int { return F64x3.cmp(this, y); }
  eq(y: F64x3): boolean { return F64x3.eq(this, y); }
  ne(y: F64x3): boolean { return F64x3.ne(this, y); }
  gt(y: F64x3): boolean { return F64x3.gt(this, y); }
  lt(y: F64x3): boolean { return F64x3.lt(this, y); }
  ge(y: F64x3): boolean { return F64x3.ge(this, y); }
  le(y: F64x3): boolean { return F64x3.le(this, y); }
}

const _T_ZERO = Object.freeze(new F64x3(0.0, 0.0, 0.0));
const _T_ONE = Object.freeze(new F64x3(1.0, 0.0, 0.0));
const _T_PI = Object.freeze(new F64x3(3.141592653589793, 1.2246467991473532e-16, -2.9947698097183397e-33));
const _T_E = Object.freeze(new F64x3(2.718281828459045, 1.4456468917292502e-16, -2.1277171080381768e-33));
let _T_LOG2: F64x3 | undefined;

const _ddInvA = new F64x2();
const _ddInvB = new F64x2();
const _tt1 = new F64x3();
const _tt2 = new F64x3();
const _tt3 = new F64x3();
const _tt4 = new F64x3();
const _tSqrtA = new F64x3();
const _tSqrtT = new F64x3();

function storeTriple(dst0: Float64Array, dst1: Float64Array, dst2: Float64Array, i: int, X: F64x3): void {
  dst0[i] = X.x0; dst1[i] = X.x1; dst2[i] = X.x2;
}

function initPow10(): void {
  _fmtT = new F64x3();
  _powT = new F64x3();
  const tTmp = new F64x3(1.0, 0.0, 0.0);
  const tBase = new F64x3(10.0, 0.0, 0.0);
  const tOne = new F64x3(1.0, 0.0, 0.0);
  const tInv = new F64x3();
  storeTriple(T10S_0, T10S_1, T10S_2, 0, tTmp);
  storeTriple(T10SI_0, T10SI_1, T10SI_2, 0, tTmp);
  for (let e = 1; e <= 15; e++) {
    F64x3.mul(tTmp, tBase, tTmp);
    storeTriple(T10S_0, T10S_1, T10S_2, e, tTmp);
    F64x3.div(tOne, tTmp, tInv);
    storeTriple(T10SI_0, T10SI_1, T10SI_2, e, tInv);
  }
  const tBlock = new F64x3();
  tBlock.x0 = T10S_0[15]; tBlock.x1 = T10S_1[15]; tBlock.x2 = T10S_2[15];
  F64x3.mul(tBlock, tBase, tBlock); // 10^16
  const tPow = new F64x3(1.0, 0.0, 0.0);
  storeTriple(T10B_0, T10B_1, T10B_2, 19, tPow);
  for (let k = 1; k <= 19; k++) {
    F64x3.mul(tPow, tBlock, tPow);
    storeTriple(T10B_0, T10B_1, T10B_2, 19 + k, tPow);
    F64x3.div(tOne, tPow, tInv);
    storeTriple(T10B_0, T10B_1, T10B_2, 19 - k, tInv);
  }
}

initPow10();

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
