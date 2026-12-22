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
import { F64x3 } from './f64x3';

type float = number;
type int = number;

const Q10S_0 = new Float64Array(16);
const Q10S_1 = new Float64Array(16);
const Q10S_2 = new Float64Array(16);
const Q10S_3 = new Float64Array(16);
const Q10SI_0 = new Float64Array(16);
const Q10SI_1 = new Float64Array(16);
const Q10SI_2 = new Float64Array(16);
const Q10SI_3 = new Float64Array(16);
const Q10B_0 = new Float64Array(39);
const Q10B_1 = new Float64Array(39);
const Q10B_2 = new Float64Array(39);
const Q10B_3 = new Float64Array(39);

let _fmtQ: F64x4;
let _powQ: F64x4;

function quadMulPow10(X: F64x4, e: int, out: F64x4): void {
  if (e === 0) { out.copy(X); return; }
  const neg = e < 0;
  const n = neg ? -e : e;
  const k = (n / 16) | 0;
  const r = n - k * 16;
  if (r !== 0) {
    if (neg) { _powQ.x0 = Q10SI_0[r]; _powQ.x1 = Q10SI_1[r]; _powQ.x2 = Q10SI_2[r]; _powQ.x3 = Q10SI_3[r]; }
    else { _powQ.x0 = Q10S_0[r]; _powQ.x1 = Q10S_1[r]; _powQ.x2 = Q10S_2[r]; _powQ.x3 = Q10S_3[r]; }
    F64x4.mul(X, _powQ, out);
  } else {
    out.copy(X);
  }
  if (k !== 0) {
    const idx = 19 + (neg ? -k : k);
    _powQ.x0 = Q10B_0[idx]; _powQ.x1 = Q10B_1[idx]; _powQ.x2 = Q10B_2[idx]; _powQ.x3 = Q10B_3[idx];
    F64x4.mul(out, _powQ, out);
  }
}

function combineQuadChunks(out: F64x4): void {
  const n = _scanChunkCount;
  out.set(_scanChunks[0], 0.0, 0.0, 0.0);
  for (let i = 1; i < n; i++) {
    const len = i === n - 1 ? _scanLastLen : 15;
    F64x4.mulNumber(out, P10_HI[308 + len], out);
    F64x4.addNumber(out, _scanChunks[i], out);
  }
  const scale = _scanMag10 - _scanSig + 1;
  if (scale !== 0) quadMulPow10(out, scale, out);
  if (_scanNeg) F64x4.neg(out, out);
}

function tryParseQuadPlain(s: string): F64x4 | null {
  const kind = scanPlainDecimal(s, 64);
  if (kind === 2) return null;
  const out = new F64x4();
  if (kind === 1) return out.set(_scanNeg ? -0.0 : 0.0, 0.0, 0.0, 0.0);
  if (kind === 3) invalidNumber('F64x4.fromString', s);
  if (_scanMag10 < -308) return out.set(_scanNeg ? -0.0 : 0.0, 0.0, 0.0, 0.0);
  if (_scanMag10 > 308) return out.set(_scanNeg ? -Infinity : Infinity, 0.0, 0.0, 0.0);
  const scale = _scanMag10 - _scanSig + 1;
  if (scale < -304 || scale > 304) return null;
  combineQuadChunks(out);
  return out;
}

function formatQuadFast(X: F64x4, d: int, forceScientific: boolean, keepTrailingZeros: boolean): string | null {
  if (d > 60) return null;
  const hi = X.x0;
  if (hi === 0.0 || !Number.isFinite(hi)) return null;
  const neg = hi < 0.0;
  if (neg) F64x4.neg(X, _fmtQ); else _fmtQ.copy(X);
  let exp10 = floorLog10Double(_fmtQ.x0, _fmtQ.x1);
  if (exp10 < -290 || exp10 > 290) return null;
  const lead = d < 15 ? d : 15;
  quadMulPow10(_fmtQ, (lead - 1) - exp10, _fmtQ);
  if (cmpDoublePow10(_fmtQ.x0, _fmtQ.x1, lead) >= 0) { F64x4.mulNumber(_fmtQ, 0.1, _fmtQ); exp10++; }
  else if (cmpDoublePow10(_fmtQ.x0, _fmtQ.x1, lead - 1) < 0) { F64x4.mulNumber(_fmtQ, 10, _fmtQ); exp10--; }
  let raw = '';
  let left = d;
  while (left > 0) {
    const width = left < 15 ? left : 15;
    if (raw.length > 0) F64x4.mulNumber(_fmtQ, P10_HI[308 + width], _fmtQ);
    let ip = extractFloor(_fmtQ.x0, _fmtQ.x1);
    F64x4.subNumber(_fmtQ, ip, _fmtQ);
    left -= width;
    if (left === 0) {
      const frac = _fmtQ.x0 + _fmtQ.x1 + _fmtQ.x2;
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
// F64x4 — Zero-allocation 212-bit IEEE-754 quad-double (4 × f64, ~63.8 digits)
// ============================================================================

/** Branchless 5 -> 4 QuickTwoSum renormalization (Hida–Li–Bailey). */
function qdRenorm5(c0: float, c1: float, c2: float, c3: float, c4: float, out: F64x4): F64x4 {
  const s = c3 + c4, e4 = c4 - (s - c3);
  const t = c2 + s,  e3 = s  - (t - c2);
  const u = c1 + t,  e2 = t  - (u - c1);
  const b0 = c0 + u, e1 = u  - (b0 - c0);
  const r0 = b0 + e1, d1 = e1 - (r0 - b0);
  const r1 = d1 + e2, d2 = e2 - (r1 - d1);
  const r2 = d2 + e3, d3 = e3 - (r2 - d2);
  out.x0 = r0;
  out.x1 = r1;
  out.x2 = r2;
  out.x3 = d3 + e4;
  return out;
}

/** Hida–Li–Bailey sloppy_add (~210+ bits exact, zero branches). */
function add44(a0: float, a1: float, a2: float, a3: float, b0: float, b1: float, b2: float, b3: float, out: F64x4): F64x4 {
  let s0 = a0 + b0, v = s0 - a0, t0 = (b0 - v) + (a0 - (s0 - v));
  let s1 = a1 + b1; v = s1 - a1; let t1 = (b1 - v) + (a1 - (s1 - v));
  let s2 = a2 + b2; v = s2 - a2; let t2 = (b2 - v) + (a2 - (s2 - v));
  let s3 = a3 + b3; v = s3 - a3; const t3 = (b3 - v) + (a3 - (s3 - v));

  let r = s1 + t0; v = r - s1; t0 = (t0 - v) + (s1 - (r - v)); s1 = r;

  r = s2 + t0; v = r - s2; let u1 = (t0 - v) + (s2 - (r - v));
  let r2 = r + t1; v = r2 - r; let u2 = (t1 - v) + (r - (r2 - v));
  s2 = r2;
  r = u1 + u2; v = r - u1; t1 = (u2 - v) + (u1 - (r - v)); t0 = r;

  r = s3 + t0; v = r - s3; u1 = (t0 - v) + (s3 - (r - v));
  r2 = r + t2; v = r2 - r; u2 = (t2 - v) + (r - (r2 - v));
  s3 = r2;
  t0 = u1 + u2 + t1 + t3;

  return qdRenorm5(s0, s1, s2, s3, t0, out);
}

/** Hida–Li–Bailey sloppy_mul (~210+ bits exact, 6 TwoProds + 4 muls, zero branches). */
function mul44(a0: float, a1: float, a2: float, a3: float, b0: float, b1: float, b2: float, b3: float, out: F64x4): F64x4 {
  let t: float;
  t = SPLITTER * a0; const a0h = t + (a0 - t), a0l = a0 - a0h;
  t = SPLITTER * a1; const a1h = t + (a1 - t), a1l = a1 - a1h;
  t = SPLITTER * a2; const a2h = t + (a2 - t), a2l = a2 - a2h;
  t = SPLITTER * b0; const b0h = t + (b0 - t), b0l = b0 - b0h;
  t = SPLITTER * b1; const b1h = t + (b1 - t), b1l = b1 - b1h;
  t = SPLITTER * b2; const b2h = t + (b2 - t), b2l = b2 - b2h;

  const p0 = a0 * b0; let q0 = ((a0h * b0h - p0) + a0h * b0l + a0l * b0h) + a0l * b0l;
  let p1 = a0 * b1; let q1 = ((a0h * b1h - p1) + a0h * b1l + a0l * b1h) + a0l * b1l;
  let p2 = a1 * b0; let q2 = ((a1h * b0h - p2) + a1h * b0l + a1l * b0h) + a1l * b0l;
  let p3 = a0 * b2; const q3 = ((a0h * b2h - p3) + a0h * b2l + a0l * b2h) + a0l * b2l;
  let p4 = a1 * b1; const q4 = ((a1h * b1h - p4) + a1h * b1l + a1l * b1h) + a1l * b1l;
  let p5 = a2 * b0; const q5 = ((a2h * b0h - p5) + a2h * b0l + a2l * b0h) + a2l * b0l;

  let r = p1 + p2, v = r - p1, u1 = (p2 - v) + (p1 - (r - v));
  let r2 = r + q0; v = r2 - r; let u2 = (q0 - v) + (r - (r2 - v));
  p1 = r2;
  r = u1 + u2; v = r - u1; q0 = (u2 - v) + (u1 - (r - v)); p2 = r;

  r = p3 + p4; v = r - p3; u1 = (p4 - v) + (p3 - (r - v));
  r2 = r + p5; v = r2 - r; u2 = (p5 - v) + (r - (r2 - v));
  p5 = r2;
  r = u1 + u2; v = r - u1; p4 = (u2 - v) + (u1 - (r - v)); p3 = r;

  r = p2 + p5; v = r - p2; u1 = (p5 - v) + (p2 - (r - v));
  r2 = r + q1; v = r2 - r; u2 = (q1 - v) + (r - (r2 - v));
  p2 = r2;
  r = u1 + u2; v = r - u1; q1 = (u2 - v) + (u1 - (r - v)); p5 = r;

  r = p2 + q2; v = r - p2; q2 = (q2 - v) + (p2 - (r - v)); p2 = r;

  let s3 = p3 + p5; v = s3 - p3; let e3 = (p5 - v) + (p3 - (s3 - v));
  r = s3 + q0; v = r - s3; e3 += (q0 - v) + (s3 - (r - v)); s3 = r;
  r = s3 + q2; v = r - s3; e3 += (q2 - v) + (s3 - (r - v)); s3 = r;
  const tail = a0 * b3 + a1 * b2 + a2 * b1 + a3 * b0 + q1 + q3 + q4 + q5 + p4 + e3;

  return qdRenorm5(p0, p1, p2, s3, tail, out);
}

/** Hida–Li–Bailey sqr (only 4 EFTs + 2 plain muls, zero branches). */
function qdSqr(a0: float, a1: float, a2: float, a3: float, out: F64x4): F64x4 {
  let t: float;
  t = SPLITTER * a0; const a0h = t + (a0 - t), a0l = a0 - a0h;
  t = SPLITTER * a1; const a1h = t + (a1 - t), a1l = a1 - a1h;
  t = SPLITTER * a2; const a2h = t + (a2 - t), a2l = a2 - a2h;

  const p0 = a0 * a0, hl0 = a0h * a0l; let q0 = ((a0h * a0h - p0) + hl0 + hl0) + a0l * a0l;
  const a02 = 2.0 * a0, a02h = 2.0 * a0h, a02l = 2.0 * a0l;
  let p1 = a02 * a1, q1 = ((a02h * a1h - p1) + a02h * a1l + a02l * a1h) + a02l * a1l;
  let p2 = a02 * a2, q2 = ((a02h * a2h - p2) + a02h * a2l + a02l * a2h) + a02l * a2l;
  let p3 = a1 * a1; const hl1 = a1h * a1l; const q3 = ((a1h * a1h - p3) + hl1 + hl1) + a1l * a1l;

  let r = p1 + q0, v = r - p1; q0 = (q0 - v) + (p1 - (r - v)); p1 = r;

  r = p2 + p3; v = r - p2; const u1 = (p3 - v) + (p2 - (r - v));
  const r2 = r + q0; v = r2 - r; const u2 = (q0 - v) + (r - (r2 - v));
  p2 = r2;
  r = u1 + u2; v = r - u1; q0 = (u2 - v) + (u1 - (r - v)); p3 = r;

  r = p2 + q1; v = r - p2; q1 = (q1 - v) + (p2 - (r - v)); p2 = r;

  const s3 = p3 + q1; v = s3 - p3; const e3 = (q1 - v) + (p3 - (s3 - v));
  const tail = 2.0 * (a0 * a3 + a1 * a2) + q0 + q2 + q3 + e3;
  return qdRenorm5(p0, p1, p2, s3, tail, out);
}

/** Exact F64x4 * scalar f64 (3 TwoProds + 1 mul). */
function qdMul1(a0: float, a1: float, a2: float, a3: float, b: float, out: F64x4): F64x4 {
  let t: float;
  t = SPLITTER * b;  const bh = t + (b - t), bl = b - bh;
  t = SPLITTER * a0; const a0h = t + (a0 - t), a0l = a0 - a0h;
  t = SPLITTER * a1; const a1h = t + (a1 - t), a1l = a1 - a1h;
  t = SPLITTER * a2; const a2h = t + (a2 - t), a2l = a2 - a2h;

  const p0 = a0 * b, q0 = ((a0h * bh - p0) + a0h * bl + a0l * bh) + a0l * bl;
  let p1 = a1 * b, q1 = ((a1h * bh - p1) + a1h * bl + a1l * bh) + a1l * bl;
  let p2 = a2 * b, q2 = ((a2h * bh - p2) + a2h * bl + a2l * bh) + a2l * bl;
  const p3 = a3 * b;

  let s1 = p1 + q0, v = s1 - p1, e1 = (q0 - v) + (p1 - (s1 - v));
  let s2 = p2 + q1; v = s2 - p2; let e2 = (q1 - v) + (p2 - (s2 - v));
  let r = s2 + e1; v = r - s2; e1 = (e1 - v) + (s2 - (r - v)); s2 = r;
  const s3 = p3 + q2 + e1 + e2;
  return qdRenorm5(p0, s1, s2, s3, 0.0, out);
}

/** F64x4 * F64x2-length `(b0, b1)` skipping zero tail limbs. */
function qdMul2(a0: float, a1: float, a2: float, a3: float, b0: float, b1: float, out: F64x4): F64x4 {
  return mul44(a0, a1, a2, a3, b0, b1, 0.0, 0.0, out);
}

export class F64x4 {
  /** Safe decimal digit budget for Mandelbrot reference orbits (212 bits ~ 63.8 digits, >= 24 guard bits). */
  static get MAX_ORBIT_DIGITS(): int { return 56; }
  /** Full decimal precision (~212 bits * log10(2)). */
  static get DIGITS(): int { return 63; }

  x0: float;
  x1: float;
  x2: float;
  x3: float;

  /** Monomorphic constructor: `new F64x4(x0 = 0, x1 = 0, x2 = 0, x3 = 0)`. */
  constructor(x0: float = 0.0, x1: float = 0.0, x2: float = 0.0, x3: float = 0.0) {
    this.x0 = x0;
    this.x1 = x1;
    this.x2 = x2;
    this.x3 = x3;
  }

  /* In-place mutators */

  set(x0: float, x1: float = 0.0, x2: float = 0.0, x3: float = 0.0): this {
    this.x0 = x0;
    this.x1 = x1;
    this.x2 = x2;
    this.x3 = x3;
    return this;
  }

  copy(X: F64x4): this {
    this.x0 = X.x0;
    this.x1 = X.x1;
    this.x2 = X.x2;
    this.x3 = X.x3;
    return this;
  }

  /* Frozen zero-allocation singleton constants */

  static get Zero(): F64x4 { return _Q_ZERO; }
  static get One(): F64x4 { return _Q_ONE; }
  static get Pi(): F64x4 { return _Q_PI; }
  static get E(): F64x4 { return _Q_E; }
  static get Log2(): F64x4 {
    if (_Q_LOG2 === undefined) _Q_LOG2 = Object.freeze(F64x4.fromString(LN2_DECIMAL));
    return _Q_LOG2;
  }

  /* Static factories & conversions (return a new value) */

  static clone(X: F64x4): F64x4 {
    return new F64x4(X.x0, X.x1, X.x2, X.x3);
  }

  static fromNumber(x: float): F64x4 {
    return new F64x4(x, 0.0, 0.0, 0.0);
  }

  static fromDouble(d: F64x2, out: F64x4): F64x4 {
    return out.set(d.hi, d.lo, 0.0, 0.0);
  }

  static fromTriple(t: F64x3, out: F64x4): F64x4 {
    return out.set(t.x0, t.x1, t.x2, 0.0);
  }

  static fromParts(x0: float, x1: float, x2: float, x3: float, out: F64x4): F64x4 {
    return qdRenorm5(x0, x1, x2, x3, 0.0, out);
  }

  /** Exact binary conversion from fixed-point BigInt (`bn * 2^-bits`) to 212-bit F64x4. */
  static fromBigIntFixed(bn: bigint, bits: int, out: F64x4): F64x4 {
    const dst = out;
    if (bn === 0n) return dst.set(0.0, 0.0, 0.0, 0.0);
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
    if (!Number.isFinite(x0) || x0 === 0.0) return dst.set(x0, 0.0, 0.0, 0.0);
    const x1 = extractLimb();
    const x2 = extractLimb();
    const x3 = rem === 0n ? 0.0 : bigIntFixedToF64(rem, curBits);
    return qdRenorm5(x0, x1, x2, x3, 0.0, dst);
  }

  static fromFixed(v: any, out: F64x4): F64x4 {
    F64x4.fromInto(v, out);
    return out;
  }

  /** Write `from(v)` into `out` (internal zero-alloc helper). */
  static fromInto(v: any, out: F64x4): F64x4 {
    if (typeof v === 'number') return out.set(v, 0.0, 0.0, 0.0);
    if (typeof v === 'string') {
      const parsed = F64x4.fromString(v);
      return out.copy(parsed);
    }
    if (typeof v === 'bigint') return F64x4.fromBigIntFixed(v, 0, out);
    if (v instanceof F64x4) return out.copy(v);
    if (v instanceof F64x3) return F64x4.fromTriple(v, out);
    if (v instanceof F64x2) return F64x4.fromDouble(v, out);
    if (v instanceof F64) return out.set(v.x, 0.0, 0.0, 0.0);
    if (v && typeof v.bn === 'bigint' && typeof v.bits === 'number') {
      return F64x4.fromBigIntFixed(v.bn, v.bits, out);
    }
    if (v && typeof v.hi === 'number' && typeof v.lo === 'number') {
      return F64x4.fromParts(v.hi, v.lo, 0.0, 0.0, out);
    }
    if (v && typeof v.x0 === 'number' && typeof v.x1 === 'number') {
      return F64x4.fromParts(v.x0, v.x1, v.x2 || 0.0, v.x3 || 0.0, out);
    }
    const parsed = F64x4.fromString(String(v));
    return out.copy(parsed);
  }

  /** Parse decimal / scientific string into exact 212-bit F64x4 (up to ~63.8 digits). */
  static fromString(str: string): F64x4 {
    const trimmed = needsTrim(str) ? str.trim() : str;
    const special = parseSpecialFloat(trimmed);
    if (special !== null) {
      const dst = new F64x4();
      return Number.isNaN(special) ? dst.set(NaN, NaN, NaN, NaN) : dst.set(special, 0.0, 0.0, 0.0);
    }
    const fast = tryParseQuadPlain(trimmed);
    if (fast !== null) return fast;
    if (!isDecimalString(trimmed)) invalidNumber('F64x4.fromString', str);
    const dst = new F64x4();
    const parsed = parseDecimalToBigIntFixed(str, 74);
    if (parsed.kind === 1) return dst.set(parsed.sign < 0 ? -0.0 : 0.0, 0.0, 0.0, 0.0);
    if (parsed.kind === 2) return dst.set(parsed.sign < 0 ? -Infinity : Infinity, 0.0, 0.0, 0.0);
    if (parsed.kind === 3) {
      const special = parseSpecialFloat(str);
      if (special !== null) return dst.set(special, special === special ? 0.0 : NaN, 0.0, 0.0);
      invalidNumber('F64x4.fromString', str);
    }
    F64x4.fromBigIntFixed(parsed.bn, parsed.bits, dst);
    return dst;
  }

  /** Coerce `bigint | F64x4 | F64x3 | F64x2 | Fixed | number | string` into a `F64x4`. */
  static from(v: any): F64x4 {
    const out = new F64x4();
    F64x4.fromInto(v, out);
    return out;
  }

  /* Conversions out & deep-zoom utilities */

  toNumber(): float {
    return this.x0;
  }

  toParts(out: float[]): float[] {
    out[0] = this.x0; out[1] = this.x1; out[2] = this.x2; out[3] = this.x3;
    return out;
  }

  /** Convert this 212-bit F64x4 to binary fixed-point BigInt (`round(this * 2^bits)`). */
  toBigIntFixed(bits: int): bigint {
    const addLimb = (val: float): bigint => {
      if (val === 0.0 || !f64ToBigIntParts(val)) return 0n;
      const delta = bits - _f64Divex;
      return delta === 0 ? _f64Mant : (delta > 0 ? (_f64Mant << BigInt(delta)) : (_f64Mant >> BigInt(-delta)));
    };
    return addLimb(this.x0) + addLimb(this.x1) + addLimb(this.x2) + addLimb(this.x3);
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

  static deltaDivScale(a: F64x4, b: F64x4, scaleM: float, scaleE: int): float {
    add44(a.x0, a.x1, a.x2, a.x3, -b.x0, -b.x1, -b.x2, -b.x3, _qt1);
    const d = _qt1.x0;
    if (d === 0.0) return 0.0;
    return (d / scaleM) * Math.pow(2, -scaleE);
  }

  privateFormat(digits: int | undefined, forceScientific: boolean): string {
    if (Number.isNaN(this.x0)) return 'NaN';
    if (!Number.isFinite(this.x0)) return this.x0 > 0 ? 'Infinity' : '-Infinity';
    if (this.x0 === 0.0 && this.x1 === 0.0 && this.x2 === 0.0 && this.x3 === 0.0) return '0';
    const d = digits !== undefined
      ? Math.max(1, Math.min(64, digits | 0))
      : (this.x1 === 0.0 && this.x2 === 0.0 && this.x3 === 0.0 ? 16 : 63);
    const fast = formatQuadFast(this, d, forceScientific, digits !== undefined);
    if (fast !== null) return fast;
    return formatLimbsExact(this.x0, this.x1, this.x2, this.x3, d, forceScientific, digits !== undefined);
  }

  toScientific(digits?: int): string { return this.privateFormat(digits, true); }
  toExponential(precision?: int): string { return this.privateFormat(precision !== undefined ? precision + 1 : undefined, true); }
  toString(digits?: int): string { return this.privateFormat(digits, false); }

  /* Significant-digit rounded ops */

  static roundToDigits(X: F64x4, _digits?: int): F64x4 { return F64x4.clone(X); }
  static trimToDigits(X: F64x4, digits: int): F64x4 {
    if (X.x0 === 0.0 && X.x1 === 0.0 && X.x2 === 0.0 && X.x3 === 0.0) return new F64x4(0.0, 0.0, 0.0, 0.0);
    return F64x4.fromString(X.toString(Math.max(2, Math.min(63, digits | 0))));
  }

  /* Zero-allocation static arithmetic (required `out`, return void) */

  static isZero(X: F64x4): boolean {
    return X.x0 === 0.0 && X.x1 === 0.0 && X.x2 === 0.0 && X.x3 === 0.0;
  }

  static abs(X: F64x4, out: F64x4): void {
    if (X.x0 < 0.0) { out.x0 = -X.x0; out.x1 = -X.x1; out.x2 = -X.x2; out.x3 = -X.x3; }
    else if (out !== X) { out.copy(X); }
  }

  static sign(X: F64x4): int {
    if (X.x0 > 0.0) return 1;
    if (X.x0 < 0.0) return -1;
    if (X.x1 > 0.0) return 1;
    if (X.x1 < 0.0) return -1;
    if (X.x2 > 0.0) return 1;
    if (X.x2 < 0.0) return -1;
    if (X.x3 > 0.0) return 1;
    if (X.x3 < 0.0) return -1;
    return 0;
  }

  static max(X: F64x4, Y: F64x4, out: F64x4): void {
    if (Number.isNaN(X.x0) || Number.isNaN(Y.x0)) { out.set(NaN, NaN, NaN, NaN); return; }
    const src = F64x4.cmp(X, Y) >= 0 ? X : Y;
    if (out !== src) out.copy(src);
  }

  static min(X: F64x4, Y: F64x4, out: F64x4): void {
    if (Number.isNaN(X.x0) || Number.isNaN(Y.x0)) { out.set(NaN, NaN, NaN, NaN); return; }
    const src = F64x4.cmp(X, Y) <= 0 ? X : Y;
    if (out !== src) out.copy(src);
  }

  static neg(X: F64x4, out: F64x4): void {
    out.x0 = -X.x0; out.x1 = -X.x1; out.x2 = -X.x2; out.x3 = -X.x3;
  }

  static add(X: F64x4, Y: F64x4, out: F64x4): void {
    add44(X.x0, X.x1, X.x2, X.x3, Y.x0, Y.x1, Y.x2, Y.x3, out);
  }

  static sub(X: F64x4, Y: F64x4, out: F64x4): void {
    add44(X.x0, X.x1, X.x2, X.x3, -Y.x0, -Y.x1, -Y.x2, -Y.x3, out);
  }

  static mul(X: F64x4, Y: F64x4, out: F64x4): void {
    mul44(X.x0, X.x1, X.x2, X.x3, Y.x0, Y.x1, Y.x2, Y.x3, out);
  }

  static div(X: F64x4, Y: F64x4, out: F64x4): void {
    const b0 = Y.x0, b1 = Y.x1, b2 = Y.x2, b3 = Y.x3;
    const a0 = X.x0, a1 = X.x1, a2 = X.x2, a3 = X.x3;
    if (b0 === 0.0 || !Number.isFinite(a0) || !Number.isFinite(b0)) {
      const q0 = a0 / b0;
      qdMul1(b0, b1, b2, b3, q0, _qt1);
      add44(a0, a1, a2, a3, -_qt1.x0, -_qt1.x1, -_qt1.x2, -_qt1.x3, _qt2);
      const q1 = _qt2.x0 / b0;
      qdMul1(b0, b1, b2, b3, q1, _qt1);
      add44(_qt2.x0, _qt2.x1, _qt2.x2, _qt2.x3, -_qt1.x0, -_qt1.x1, -_qt1.x2, -_qt1.x3, _qt2);
      const q2 = _qt2.x0 / b0;
      qdMul1(b0, b1, b2, b3, q2, _qt1);
      add44(_qt2.x0, _qt2.x1, _qt2.x2, _qt2.x3, -_qt1.x0, -_qt1.x1, -_qt1.x2, -_qt1.x3, _qt2);
      const q3 = _qt2.x0 / b0;
      qdMul1(b0, b1, b2, b3, q3, _qt1);
      add44(_qt2.x0, _qt2.x1, _qt2.x2, _qt2.x3, -_qt1.x0, -_qt1.x1, -_qt1.x2, -_qt1.x3, _qt2);
      const q4 = _qt2.x0 / b0;
      qdRenorm5(q0, q1, q2, q3, q4, out);
      return;
    }
    _ddInvA.hi = b0; _ddInvA.lo = b1;
    F64x2.inv(_ddInvA, _ddInvB);
    const r0 = _ddInvB.hi, r1 = _ddInvB.lo;
    qdMul2(b0, b1, b2, b3, r0, r1, _qt1);
    const d0 = 1.0 - _qt1.x0;
    const ny1 = -_qt1.x1;
    const s1 = d0 + ny1;
    const b1s = s1 - d0;
    const e1 = (ny1 - b1s) + (d0 - (s1 - b1s));
    const ny2 = -_qt1.x2;
    const s2 = s1 + ny2;
    const b2s = s2 - s1;
    const e2 = (ny2 - b2s) + (s1 - (s2 - b2s)) + e1 - _qt1.x3;
    _ddInvA.hi = s2; _ddInvA.lo = e2;
    F64x2.mul(_ddInvB, _ddInvA, _ddInvC);
    qdRenorm5(r0, r1, _ddInvC.hi, _ddInvC.lo, 0.0, _qt2);
    mul44(a0, a1, a2, a3, _qt2.x0, _qt2.x1, _qt2.x2, _qt2.x3, out);
  }

  static addNumber(X: F64x4, f: float, out: F64x4): void {
    add44(X.x0, X.x1, X.x2, X.x3, f, 0.0, 0.0, 0.0, out);
  }

  static subNumber(X: F64x4, f: float, out: F64x4): void {
    add44(X.x0, X.x1, X.x2, X.x3, -f, 0.0, 0.0, 0.0, out);
  }

  static mulNumber(X: F64x4, f: float, out: F64x4): void {
    qdMul1(X.x0, X.x1, X.x2, X.x3, f, out);
  }

  static divNumber(X: F64x4, f: float, out: F64x4): void {
    _qt3.set(f, 0.0, 0.0, 0.0);
    F64x4.div(X, _qt3, out);
  }

  static sqr(X: F64x4, out: F64x4): void {
    qdSqr(X.x0, X.x1, X.x2, X.x3, out);
  }

  static inv(X: F64x4, out: F64x4): void {
    _qt3.copy(X);
    _qt4.set(1.0, 0.0, 0.0, 0.0);
    F64x4.div(_qt4, _qt3, out);
  }

  /** 212-bit square root via float64 seed + 3 Newton refinements (53 -> 106 -> 212 bits). */
  static sqrt(X: F64x4, out: F64x4): void {
    if (X.x0 === 0.0) { out.set(0.0, 0.0, 0.0, 0.0); return; }
    if (X.x0 < 0.0) { out.set(NaN, NaN, NaN, NaN); return; }
    _qSqrtA.copy(X);
    out.set(Math.sqrt(X.x0), 0.0, 0.0, 0.0);
    for (let i = 0; i < 3; i++) {
      F64x4.div(_qSqrtA, out, _qSqrtT);
      F64x4.add(out, _qSqrtT, out);
      out.x0 *= 0.5; out.x1 *= 0.5; out.x2 *= 0.5; out.x3 *= 0.5;
    }
  }

  static exp(X: F64x4, out: F64x4): void { realExp(quadOps, X, out); }
  static log(X: F64x4, out: F64x4): void { realLog(quadOps, X, out); }
  static sin(X: F64x4, out: F64x4): void { realSin(quadOps, X, out); }
  static cos(X: F64x4, out: F64x4): void { realCos(quadOps, X, out); }
  static pow(X: F64x4, Y: F64x4, out: F64x4): void { realPow(quadOps, X, Y, out); }

  /**
   * Fused zero-allocation 212-bit Mandelbrot step `(zx, zy) = (zx + i*zy)^2 + (cx + i*cy)`.
   * Branchless Hida–Li–Bailey `sqr` + `mul` + `add` (14 EFTs total, 0 heap allocations).
   */
  static csqrAdd(zx: F64x4, zy: F64x4, cx: F64x4, cy: F64x4): void {
    const x0 = zx.x0, x1 = zx.x1, x2 = zx.x2, x3 = zx.x3;
    const y0 = zy.x0, y1 = zy.x1, y2 = zy.x2, y3 = zy.x3;
    qdSqr(x0, x1, x2, x3, _qt1);
    qdSqr(y0, y1, y2, y3, _qt2);
    mul44(x0, x1, x2, x3, y0, y1, y2, y3, _qt3);
    add44(_qt1.x0, _qt1.x1, _qt1.x2, _qt1.x3, -_qt2.x0, -_qt2.x1, -_qt2.x2, -_qt2.x3, _qt1);
    add44(_qt1.x0, _qt1.x1, _qt1.x2, _qt1.x3, cx.x0, cx.x1, cx.x2, cx.x3, zx);
    add44(2.0 * _qt3.x0, 2.0 * _qt3.x1, 2.0 * _qt3.x2, 2.0 * _qt3.x3, cy.x0, cy.x1, cy.x2, cy.x3, zy);
  }

  /* Static comparisons */

  static cmp(X: F64x4, Y: F64x4): int {
    if (X.x0 !== Y.x0) return X.x0 < Y.x0 ? -1 : 1;
    if (X.x1 !== Y.x1) return X.x1 < Y.x1 ? -1 : 1;
    if (X.x2 !== Y.x2) return X.x2 < Y.x2 ? -1 : 1;
    return X.x3 < Y.x3 ? -1 : (X.x3 > Y.x3 ? 1 : 0);
  }
  static eq(X: F64x4, Y: F64x4): boolean { return X.x0 === Y.x0 && X.x1 === Y.x1 && X.x2 === Y.x2 && X.x3 === Y.x3; }
  static ne(X: F64x4, Y: F64x4): boolean { return !F64x4.eq(X, Y); }
  static gt(X: F64x4, Y: F64x4): boolean { return F64x4.cmp(X, Y) > 0; }
  static lt(X: F64x4, Y: F64x4): boolean { return F64x4.cmp(X, Y) < 0; }
  static ge(X: F64x4, Y: F64x4): boolean { return F64x4.cmp(X, Y) >= 0; }
  static le(X: F64x4, Y: F64x4): boolean { return F64x4.cmp(X, Y) <= 0; }

  /* Instance wrappers (in-place; kernels snapshot inputs before writing `this`) */

  isZero(): boolean { return F64x4.isZero(this); }
  add(y: F64x4): this { F64x4.add(this, y, this); return this; }
  sub(y: F64x4): this { F64x4.sub(this, y, this); return this; }
  mul(y: F64x4): this { F64x4.mul(this, y, this); return this; }
  div(y: F64x4): this { F64x4.div(this, y, this); return this; }
  addFrom(v: any): this { F64x4.add(this, F64x4.from(v), this); return this; }
  subFrom(v: any): this { F64x4.sub(this, F64x4.from(v), this); return this; }
  mulFrom(v: any): this { F64x4.mul(this, F64x4.from(v), this); return this; }
  divFrom(v: any): this { F64x4.div(this, F64x4.from(v), this); return this; }
  addNumber(f: float): this { F64x4.addNumber(this, f, this); return this; }
  subNumber(f: float): this { F64x4.subNumber(this, f, this); return this; }
  mulNumber(f: float): this { F64x4.mulNumber(this, f, this); return this; }
  divNumber(f: float): this { F64x4.divNumber(this, f, this); return this; }
  abs(): this { F64x4.abs(this, this); return this; }
  sign(): int { return F64x4.sign(this); }
  max(y: F64x4): this { F64x4.max(this, y, this); return this; }
  min(y: F64x4): this { F64x4.min(this, y, this); return this; }
  neg(): this { F64x4.neg(this, this); return this; }
  inv(): this { F64x4.inv(this, this); return this; }
  sqr(): this { F64x4.sqr(this, this); return this; }
  sqrt(): this { F64x4.sqrt(this, this); return this; }
  exp(): this { F64x4.exp(this, this); return this; }
  log(): this { F64x4.log(this, this); return this; }
  sin(): this { F64x4.sin(this, this); return this; }
  cos(): this { F64x4.cos(this, this); return this; }
  pow(y: F64x4): this { F64x4.pow(this, y, this); return this; }
  cmp(y: F64x4): int { return F64x4.cmp(this, y); }
  eq(y: F64x4): boolean { return F64x4.eq(this, y); }
  ne(y: F64x4): boolean { return F64x4.ne(this, y); }
  gt(y: F64x4): boolean { return F64x4.gt(this, y); }
  lt(y: F64x4): boolean { return F64x4.lt(this, y); }
  ge(y: F64x4): boolean { return F64x4.ge(this, y); }
  le(y: F64x4): boolean { return F64x4.le(this, y); }
}

const _Q_ZERO = Object.freeze(new F64x4(0.0, 0.0, 0.0, 0.0));
const _Q_ONE = Object.freeze(new F64x4(1.0, 0.0, 0.0, 0.0));
const _Q_PI = Object.freeze(new F64x4(3.141592653589793, 1.2246467991473532e-16, -2.9947698097183397e-33, 1.1124542208633655e-49));
const _Q_E = Object.freeze(new F64x4(2.718281828459045, 1.4456468917292502e-16, -2.1277171080381768e-33, 1.5156301598412191e-49));
let _Q_LOG2: F64x4 | undefined;

const _ddInvA = new F64x2();
const _ddInvB = new F64x2();
const _ddInvC = new F64x2();
const _qt1 = new F64x4();
const _qt2 = new F64x4();
const _qt3 = new F64x4();
const _qt4 = new F64x4();
const _qSqrtA = new F64x4();
const _qSqrtT = new F64x4();

function storeQuad(dst0: Float64Array, dst1: Float64Array, dst2: Float64Array, dst3: Float64Array, i: int, X: F64x4): void {
  dst0[i] = X.x0; dst1[i] = X.x1; dst2[i] = X.x2; dst3[i] = X.x3;
}

function initPow10(): void {
  _fmtQ = new F64x4();
  _powQ = new F64x4();
  const qTmp = new F64x4(1.0, 0.0, 0.0, 0.0);
  const qBase = new F64x4(10.0, 0.0, 0.0, 0.0);
  const qOne = new F64x4(1.0, 0.0, 0.0, 0.0);
  const qInv = new F64x4();
  storeQuad(Q10S_0, Q10S_1, Q10S_2, Q10S_3, 0, qTmp);
  storeQuad(Q10SI_0, Q10SI_1, Q10SI_2, Q10SI_3, 0, qTmp);
  for (let e = 1; e <= 15; e++) {
    F64x4.mul(qTmp, qBase, qTmp);
    storeQuad(Q10S_0, Q10S_1, Q10S_2, Q10S_3, e, qTmp);
    F64x4.div(qOne, qTmp, qInv);
    storeQuad(Q10SI_0, Q10SI_1, Q10SI_2, Q10SI_3, e, qInv);
  }
  const qBlock = new F64x4();
  qBlock.x0 = Q10S_0[15]; qBlock.x1 = Q10S_1[15]; qBlock.x2 = Q10S_2[15]; qBlock.x3 = Q10S_3[15];
  F64x4.mul(qBlock, qBase, qBlock);
  const qPow = new F64x4(1.0, 0.0, 0.0, 0.0);
  storeQuad(Q10B_0, Q10B_1, Q10B_2, Q10B_3, 19, qPow);
  for (let k = 1; k <= 19; k++) {
    F64x4.mul(qPow, qBlock, qPow);
    storeQuad(Q10B_0, Q10B_1, Q10B_2, Q10B_3, 19 + k, qPow);
    F64x4.div(qOne, qPow, qInv);
    storeQuad(Q10B_0, Q10B_1, Q10B_2, Q10B_3, 19 - k, qInv);
  }
}

initPow10();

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
