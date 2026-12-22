import {
  realCos, realExp, realLog, realPow, realSin,
  parseSpecialFloat, isDecimalString, invalidNumber, RealOps,
} from './transcendental';
import {
  F64, SPLITTER, LN2_DECIMAL, P10_HI, P10_LO,
  _scanChunks, _scanChunkCount, _scanNeg, _scanSig, _scanMag10, _scanLastLen,
  _f64Mant, _f64Divex, f64ToBigIntParts,
  bigIntFixedToF64, frexpScalar, log10AbsScalar, negLog10AbsScalar,
  scanPlainDecimal, assembleDecimal, needsTrim, cmpDoublePow10, floorLog10Double,
  twoSum, twoProd, oneSqr,
  formatLimbsExact, padDigits, extractFloor, applyDigitCarry, roundHalfEvenDigit,
  scalePow2, asSafeIntFromNumber,
} from './f64';

type float = number;
type int = number;

function doubleMulPow10(X: F64x2, e: int, out: F64x2): void {
  if (e === 0) { out.copy(X); return; }
  const idx = 308 + e;
  _p10D.hi = P10_HI[idx];
  _p10D.lo = P10_LO[idx];
  F64x2.mul(X, _p10D, out);
}

function combineDoubleChunks(out: F64x2): void {
  const n = _scanChunkCount;
  out.set(_scanChunks[0], 0.0);
  for (let i = 1; i < n; i++) {
    const len = i === n - 1 ? _scanLastLen : 15;
    F64x2.mulNumber(out, P10_HI[308 + len], out);
    F64x2.addNumber(out, _scanChunks[i], out);
  }
  const scale = _scanMag10 - _scanSig + 1;
  if (scale !== 0) doubleMulPow10(out, scale, out);
  if (_scanNeg) F64x2.neg(out, out);
}

function tryParseDoublePlain(s: string): F64x2 | null {
  const kind = scanPlainDecimal(s, 32);
  if (kind === 2) return null;
  const out = new F64x2();
  if (kind === 1) return out.set(_scanNeg ? -0.0 : 0.0, 0.0);
  if (kind === 3) invalidNumber('F64x2.fromString', s);
  if (_scanMag10 < -308) return out.set(_scanNeg ? -0.0 : 0.0, 0.0);
  if (_scanMag10 > 308) {
    const inf = _scanNeg ? -Infinity : Infinity;
    return out.set(inf, inf);
  }
  const scale = _scanMag10 - _scanSig + 1;
  if (scale < -308 || scale > 308) return null;
  combineDoubleChunks(out);
  return out;
}

function formatDoubleFast(X: F64x2, d: int, forceScientific: boolean, keepTrailingZeros: boolean): string | null {
  if (d > 29) return null;
  const hi = X.hi;
  if (hi === 0.0 || !Number.isFinite(hi)) return null;
  const neg = hi < 0.0;
  _fmtD.hi = neg ? -hi : hi;
  _fmtD.lo = neg ? -X.lo : X.lo;
  let exp10 = floorLog10Double(_fmtD.hi, _fmtD.lo);
  if (exp10 < -290 || exp10 > 290) return null;
  const lead = d < 15 ? d : 15;
  doubleMulPow10(_fmtD, (lead - 1) - exp10, _fmtD);
  if (cmpDoublePow10(_fmtD.hi, _fmtD.lo, lead) >= 0) { F64x2.mulNumber(_fmtD, 0.1, _fmtD); exp10++; }
  else if (cmpDoublePow10(_fmtD.hi, _fmtD.lo, lead - 1) < 0) { F64x2.mulNumber(_fmtD, 10, _fmtD); exp10--; }
  let raw = '';
  let left = d;
  while (left > 0) {
    const width = left < 15 ? left : 15;
    if (raw.length > 0) F64x2.mulNumber(_fmtD, P10_HI[308 + width], _fmtD);
    let ip = extractFloor(_fmtD.hi, _fmtD.lo);
    F64x2.subNumber(_fmtD, ip, _fmtD);
    left -= width;
    if (left === 0) {
      const frac = _fmtD.hi + _fmtD.lo;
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
// F64x2 — Zero-allocation 106-bit IEEE-754 double-double (2 × f64, ~31.9 digits)
// ============================================================================

export class F64x2 {
  /** Safe decimal digit budget for Mandelbrot reference orbits (leaves >= 20 guard bits). */
  static get MAX_ORBIT_DIGITS(): int { return 26; }
  /** Full decimal precision (~106 bits * log10(2)). */
  static get DIGITS(): int { return 31; }

  hi: float;
  lo: float;

  /** Monomorphic constructor: `new F64x2(hi = 0, lo = 0)`. */
  constructor(hi: float = 0.0, lo: float = 0.0) {
    this.hi = hi;
    this.lo = lo;
  }

  /* In-place mutators (zero-allocation helpers) */

  set(hi: float, lo: float = 0.0): this {
    this.hi = hi;
    this.lo = lo;
    return this;
  }

  copy(X: F64x2): this {
    this.hi = X.hi;
    this.lo = X.lo;
    return this;
  }

  /* Static factories & conversions (return a new value) */

  static clone(X: F64x2): F64x2 {
    return new F64x2(X.hi, X.lo);
  }

  static fromNumber(x: float): F64x2 {
    return new F64x2(x, 0.0);
  }

  static fromParts(hi: float, lo: float, out: F64x2): F64x2 {
    const s = hi + lo;
    const e = lo - (s - hi);
    return out.set(s, e);
  }

  static fromSum(a: float, b: float, out: F64x2): F64x2 {
    twoSum(a, b, out);
    return out;
  }

  static fromMul(a: float, b: float, out: F64x2): F64x2 {
    twoProd(a, b, out);
    return out;
  }

  static fromSqr(a: float, out: F64x2): F64x2 {
    oneSqr(a, out);
    return out;
  }

  /** Exact binary conversion from fixed-point BigInt (`bn * 2^-bits`) to 106-bit F64x2. */
  static fromBigIntFixed(bn: bigint, bits: int, out: F64x2): F64x2 {
    const dst = out;
    if (bn === 0n) return dst.set(0.0, 0.0);
    const hi = bigIntFixedToF64(bn, bits);
    if (!Number.isFinite(hi) || hi === 0.0) return dst.set(hi, 0.0);
    if (!f64ToBigIntParts(hi)) return dst.set(hi, 0.0);
    const hiMant = _f64Mant;
    const hiDivex = _f64Divex;
    const maxDivex = bits > hiDivex ? bits : hiDivex;
    const vScaled = maxDivex > bits ? (bn << BigInt(maxDivex - bits)) : bn;
    const hiScaled = maxDivex > hiDivex ? (hiMant << BigInt(maxDivex - hiDivex)) : hiMant;
    const diff = vScaled - hiScaled;
    const lo = diff === 0n ? 0.0 : bigIntFixedToF64(diff, maxDivex);
    const s = hi + lo;
    return dst.set(s, lo - (s - hi));
  }

  /** Direct conversion from `Fixed` (`{ bn, bits }`), `F64x2`, `F64x3`, `F64x4`, `number`, or `string`. */
  static fromFixed(v: any, out: F64x2): F64x2 {
    F64x2.fromInto(v, out);
    return out;
  }

  /** Write `from(v)` into `out` (internal zero-alloc helper). */
  static fromInto(v: any, out: F64x2): F64x2 {
    if (typeof v === 'number') return out.set(v, 0.0);
    if (typeof v === 'string') {
      const parsed = F64x2.fromString(v);
      return out.copy(parsed);
    }
    if (typeof v === 'bigint') return F64x2.fromBigIntFixed(v, 0, out);
    if (v instanceof F64x2) return out.copy(v);
    if (v instanceof F64) return out.set(v.x, 0.0);
    if (v && typeof v.bn === 'bigint' && typeof v.bits === 'number') {
      return F64x2.fromBigIntFixed(v.bn, v.bits, out);
    }
    if (v && typeof v.hi === 'number' && typeof v.lo === 'number') {
      return F64x2.fromParts(v.hi, v.lo, out);
    }
    if (v && typeof v.x0 === 'number' && typeof v.x1 === 'number') {
      return F64x2.fromParts(v.x0, v.x1, out);
    }
    const parsed = F64x2.fromString(String(v));
    return out.copy(parsed);
  }

  /** Coerce `bigint | F64x4 | F64x3 | F64x2 | Fixed | number | string` into a `F64x2`. */
  static from(v: any): F64x2 {
    const out = new F64x2();
    F64x2.fromInto(v, out);
    return out;
  }

  /** Parse decimal / scientific string into a 106-bit F64x2 (up to ~31.9 digits). */
  static fromString(s: string): F64x2 {
    const trimmed = needsTrim(s) ? s.trim() : s;
    const special = parseSpecialFloat(trimmed);
    if (special !== null) {
      const dst = new F64x2();
      return Number.isNaN(special) ? dst.set(NaN, NaN) : dst.set(special, 0.0);
    }
    const fast = tryParseDoublePlain(trimmed);
    if (fast !== null) return fast;
    if (!isDecimalString(trimmed)) invalidNumber('F64x2.fromString', s);
    const dst = new F64x2();
    s = trimmed;
    const first = s[0];
    const isPositive = first !== '-';
    if (first === '+' || first === '-') s = s.slice(1);
    if (s.includes('Infinity')) {
      const inf = isPositive ? Infinity : -Infinity;
      return dst.set(inf, inf);
    }
    const rex = /^(\d*\.?\d+)(?:[eE]([-+]?\d+))?$/.exec(s);
    if (!rex) invalidNumber('F64x2.fromString', trimmed);

    const digits = rex[1].replace('.', '');
    const exp = rex[2] !== undefined ? parseInt(rex[2], 10) : 0;
    let dotId = rex[0].indexOf('.');
    if (dotId === -1) dotId = digits.length;
    if (exp + dotId - 1 < -308) return dst.set(isPositive ? 0.0 : -0.0, 0.0);
    if (exp + dotId - 1 > 308) {
      const inf = isPositive ? Infinity : -Infinity;
      return dst.set(inf, inf);
    }

    dst.set(0.0, 0.0);
    for (let i = 0; i < digits.length; i += 15) {
      const nextDigs = digits.slice(i, i + 15);
      setDoublePow10(_strTmp, exp + dotId - i - nextDigs.length);
      F64x2.mulNumber(_strTmp, parseInt(nextDigs, 10), _strTmp);
      F64x2.add(dst, _strTmp, dst);
    }
    if (!isPositive) F64x2.neg(dst, dst);
    return dst;
  }

  /* Conversions out & deep-zoom utilities */

  toNumber(): float {
    return this.hi + this.lo;
  }

  toParts(out: float[]): float[] {
    out[0] = this.hi;
    out[1] = this.lo;
    return out;
  }

  /** Convert this 106-bit F64x2 to binary fixed-point BigInt (`round(this * 2^bits)`). */
  toBigIntFixed(bits: int): bigint {
    let acc = 0n;
    if (f64ToBigIntParts(this.hi)) {
      const delta = bits - _f64Divex;
      acc += delta === 0 ? _f64Mant : (delta > 0 ? (_f64Mant << BigInt(delta)) : (_f64Mant >> BigInt(-delta)));
    }
    if (f64ToBigIntParts(this.lo)) {
      const delta = bits - _f64Divex;
      acc += delta === 0 ? _f64Mant : (delta > 0 ? (_f64Mant << BigInt(delta)) : (_f64Mant >> BigInt(-delta)));
    }
    return acc;
  }

  /** Split `this = m * 2^e` with `|m| in [0.5, 1)`. */
  frexp(out: { m: float; e: int }): { m: float; e: int } {
    return frexpScalar(this.hi + this.lo, out);
  }

  /** Base-10 logarithm of `|this|` (zero allocation, returns `-Infinity` for 0). */
  log10Abs(): float {
    return log10AbsScalar(this.hi + this.lo);
  }

  /** `-log10(|this|)` snapped to nearest integer when within `1e-9` (zero allocation, null if zero). */
  negLog10Abs(): float | null {
    return negLog10AbsScalar(this.hi + this.lo);
  }

  /** Exact `(a - b) / (scaleM * 2^scaleE)` as f64 without catastrophic cancellation (zero allocation). */
  static deltaDivScale(a: F64x2, b: F64x2, scaleM: float, scaleE: int): float {
    const dh = a.hi - b.hi;
    const d = dh + (a.lo - b.lo);
    if (d === 0.0) return 0.0;
    return (d / scaleM) * Math.pow(2, -scaleE);
  }

  /** Exact round-half-even decimal/scientific formatter matching `Fixed`. */
  privateFormat(digits: int | undefined, forceScientific: boolean): string {
    if (Number.isNaN(this.hi)) return 'NaN';
    if (!Number.isFinite(this.hi)) return this.hi > 0 ? 'Infinity' : '-Infinity';
    if (this.hi === 0.0 && this.lo === 0.0) return '0';
    const d = digits !== undefined ? Math.max(1, Math.min(34, digits | 0)) : (this.lo === 0.0 ? 16 : 31);
    const fast = formatDoubleFast(this, d, forceScientific, digits !== undefined);
    if (fast !== null) return fast;
    return formatLimbsExact(this.hi, this.lo, 0.0, 0.0, d, forceScientific, digits !== undefined);
  }

  toScientific(digits?: int): string {
    return this.privateFormat(digits, true);
  }

  toExponential(precision?: int): string {
    return this.privateFormat(precision !== undefined ? precision + 1 : undefined, true);
  }

  toString(digits?: int): string {
    return this.privateFormat(digits, false);
  }

  /* Significant-digit rounded ops (exact mirror of Fixed protocol) */

  static roundToDigits(X: F64x2, _digits?: int): F64x2 {
    return F64x2.clone(X);
  }

  static trimToDigits(X: F64x2, digits: int): F64x2 {
    if (X.hi === 0.0 && X.lo === 0.0) return new F64x2(0.0, 0.0);
    return F64x2.fromString(X.toString(Math.max(2, Math.min(31, digits | 0))));
  }

  /* Zero-allocation static arithmetic (required `out`, return void) */

  /** AccurateDWPlusDW (Algorithm 6 from [1]): out <- X + Y. */
  static add(X: F64x2, Y: F64x2, out: F64x2): void {
    const xh = X.hi, xl = X.lo, yh = Y.hi, yl = Y.lo;
    const sh = xh + yh;
    const sb = sh - xh;
    const sl = (yh - sb) + (xh - (sh - sb));
    const eh = xl + yl;
    const eb = eh - xl;
    const el = (yl - eb) + (xl - (eh - eb));
    let c = sl + eh;
    const vh = sh + c;
    const vl = c - (vh - sh);
    c = vl + el;
    const rh = vh + c;
    out.hi = rh;
    out.lo = c - (rh - vh);
  }

  /** AccurateDWPlusDW with negated Y: out <- X - Y. */
  static sub(X: F64x2, Y: F64x2, out: F64x2): void {
    const xh = X.hi, xl = X.lo, yh = -Y.hi, yl = -Y.lo;
    const sh = xh + yh;
    const sb = sh - xh;
    const sl = (yh - sb) + (xh - (sh - sb));
    const eh = xl + yl;
    const eb = eh - xl;
    const el = (yl - eb) + (xl - (eh - eb));
    let c = sl + eh;
    const vh = sh + c;
    const vl = c - (vh - sh);
    c = vl + el;
    const rh = vh + c;
    out.hi = rh;
    out.lo = c - (rh - vh);
  }

  /** SloppyDWPlusDW (Algorithm 5 from [1], 11 FLOPs, rel err <= 3*u^2): out <- X + Y. */
  static fastAdd(X: F64x2, Y: F64x2, out: F64x2): void {
    const xh = X.hi, yh = Y.hi;
    const sh = xh + yh;
    const sb = sh - xh;
    const sl = ((yh - sb) + (xh - (sh - sb))) + (X.lo + Y.lo);
    const rh = sh + sl;
    out.hi = rh;
    out.lo = sl - (rh - sh);
  }

  /** SloppyDWPlusDW with negated Y: out <- X - Y. */
  static fastSub(X: F64x2, Y: F64x2, out: F64x2): void {
    const xh = X.hi, nyh = -Y.hi;
    const sh = xh + nyh;
    const sb = sh - xh;
    const sl = ((nyh - sb) + (xh - (sh - sb))) + (X.lo - Y.lo);
    const rh = sh + sl;
    out.hi = rh;
    out.lo = sl - (rh - sh);
  }

  /** DWTimesDW1 (Algorithm 10 from [1]): out <- X * Y. */
  static mul(X: F64x2, Y: F64x2, out: F64x2): void {
    const xh = X.hi, xl = X.lo, yh = Y.hi, yl = Y.lo;
    let t = SPLITTER * xh;
    const ah = t + (xh - t), al = xh - ah;
    t = SPLITTER * yh;
    const bh = t + (yh - t), bl = yh - bh;
    const ph = xh * yh;
    const pl = (((ah * bh - ph) + ah * bl + al * bh) + al * bl) + (xh * yl + xl * yh);
    const rh = ph + pl;
    out.hi = rh;
    out.lo = pl - (rh - ph);
  }

  /** Dekker division (div2 from [3]): out <- X / Y. */
  static div(X: F64x2, Y: F64x2, out: F64x2): void {
    const xh = X.hi, xl = X.lo, yh = Y.hi, yl = Y.lo;
    const s = xh / yh;
    let t = SPLITTER * s;
    const ah = t + (s - t), al = s - ah;
    t = SPLITTER * yh;
    const bh = t + (yh - t), bl = yh - bh;
    const th = s * yh;
    const tl = ((ah * bh - th) + ah * bl + al * bh) + al * bl;
    const e = ((((xh - th) - tl) + xl) - s * yl) / yh;
    const rh = s + e;
    out.hi = rh;
    out.lo = e - (rh - s);
  }

  /** DWPlusFP (Algorithm 4 from [1]): out <- X + f. */
  static addNumber(X: F64x2, f: float, out: F64x2): void {
    const xh = X.hi;
    const sh = xh + f;
    const sb = sh - xh;
    const sl = ((f - sb) + (xh - (sh - sb))) + X.lo;
    const rh = sh + sl;
    out.hi = rh;
    out.lo = sl - (rh - sh);
  }

  /** DWPlusFP with negated f: out <- X - f. */
  static subNumber(X: F64x2, f: float, out: F64x2): void {
    const xh = X.hi, nf = -f;
    const sh = xh + nf;
    const sb = sh - xh;
    const sl = ((nf - sb) + (xh - (sh - sb))) + X.lo;
    const rh = sh + sl;
    out.hi = rh;
    out.lo = sl - (rh - sh);
  }

  /** DWTimesFP1 (Algorithm 7 from [1]): out <- X * f. */
  static mulNumber(X: F64x2, f: float, out: F64x2): void {
    const xh = X.hi;
    let t = SPLITTER * xh;
    const ah = t + (xh - t), al = xh - ah;
    t = SPLITTER * f;
    const bh = t + (f - t), bl = f - bh;
    const ch = xh * f;
    const cLo = ((ah * bh - ch) + ah * bl + al * bh) + al * bl;
    let cl = X.lo * f;
    const th = ch + cl;
    const tl = cl - (th - ch);
    cl = tl + cLo;
    const rh = th + cl;
    out.hi = rh;
    out.lo = cl - (rh - th);
  }

  /** DWDivFP1 (Algorithm 13 from [1]): out <- X / f. */
  static divNumber(X: F64x2, f: float, out: F64x2): void {
    const xh = X.hi, xl = X.lo;
    const th = xh / f;
    let t = SPLITTER * th;
    const ah = t + (th - t), al = th - ah;
    t = SPLITTER * f;
    const bh = t + (f - t), bl = f - bh;
    const ph = th * f;
    const pl = ((ah * bh - ph) + ah * bl + al * bh) + al * bl;
    const dh = xh - ph;
    const db = dh - xh;
    const dl = (-ph - db) + (xh - (dh - db));
    const tl = (dh + (dl + (xl - pl))) / f;
    const rh = th + tl;
    out.hi = rh;
    out.lo = tl - (rh - th);
  }

  /** Unary ops (required `out`, zero allocations). */
  static abs(X: F64x2, out: F64x2): void {
    if (X.hi < 0.0) { out.hi = -X.hi; out.lo = -X.lo; }
    else if (out !== X) { out.hi = X.hi; out.lo = X.lo; }
  }

  static sign(X: F64x2): int {
    if (X.hi > 0.0 || (X.hi === 0.0 && X.lo > 0.0)) return 1;
    if (X.hi < 0.0 || (X.hi === 0.0 && X.lo < 0.0)) return -1;
    return 0;
  }

  static max(X: F64x2, Y: F64x2, out: F64x2): void {
    if (Number.isNaN(X.hi) || Number.isNaN(Y.hi)) { out.set(NaN, NaN); return; }
    const src = F64x2.cmp(X, Y) >= 0 ? X : Y;
    if (out !== src) { out.hi = src.hi; out.lo = src.lo; }
  }

  static min(X: F64x2, Y: F64x2, out: F64x2): void {
    if (Number.isNaN(X.hi) || Number.isNaN(Y.hi)) { out.set(NaN, NaN); return; }
    const src = F64x2.cmp(X, Y) <= 0 ? X : Y;
    if (out !== src) { out.hi = src.hi; out.lo = src.lo; }
  }

  static neg(X: F64x2, out: F64x2): void {
    out.hi = -X.hi;
    out.lo = -X.lo;
  }

  static inv(X: F64x2, out: F64x2): void {
    const xh = X.hi;
    const s = 1.0 / xh;
    F64x2.mulNumber(X, s, _invTmp);
    const zl = (1.0 - _invTmp.hi - _invTmp.lo) / xh;
    const rh = s + zl;
    out.hi = rh;
    out.lo = zl - (rh - s);
  }

  /** Specialized square out <- X^2 (1 Veltkamp split, zero allocations). */
  static sqr(X: F64x2, out: F64x2): void {
    const xh = X.hi;
    const t = SPLITTER * xh;
    const ah = t + (xh - t), al = xh - ah;
    const ph = xh * xh;
    const hl = al * ah;
    const c = xh * X.lo;
    const pl = (((ah * ah - ph) + hl + hl) + al * al) + (c + c);
    const rh = ph + pl;
    out.hi = rh;
    out.lo = pl - (rh - ph);
  }

  static sqrt(X: F64x2, out: F64x2): void {
    const xh = X.hi, xl = X.lo;
    if (xh === 0.0 && xl === 0.0) { out.set(0.0, 0.0); return; }
    const s = Math.sqrt(xh);
    const t = SPLITTER * s;
    const ah = t + (s - t), al = s - ah;
    const th = s * s;
    const hl = al * ah;
    const tl = ((ah * ah - th) + hl + hl) + al * al;
    const e = (xh - th - tl + xl) * 0.5 / s;
    const rh = s + e;
    out.hi = rh;
    out.lo = e - (rh - s);
  }

  static exp(X: F64x2, out: F64x2): void { realExp(doubleOps, X, out); }
  static log(X: F64x2, out: F64x2): void { realLog(doubleOps, X, out); }
  static sin(X: F64x2, out: F64x2): void { realSin(doubleOps, X, out); }
  static cos(X: F64x2, out: F64x2): void { realCos(doubleOps, X, out); }
  static pow(X: F64x2, Y: F64x2, out: F64x2): void { realPow(doubleOps, X, Y, out); }

  /**
   * Fused zero-allocation 106-bit complex Mandelbrot step:
   *   (zx + i*zy) <- (zx + i*zy)^2 + (cx + i*cy)
   * Splits zx.hi and zy.hi once each (2 Veltkamp splits instead of 4) and keeps
   * all intermediate EFT values in scalar registers.
   */
  static csqrAdd(zx: F64x2, zy: F64x2, cx: F64x2, cy: F64x2): void {
    const xh = zx.hi, xl = zx.lo, yh = zy.hi, yl = zy.lo;
    let t = SPLITTER * xh;
    const axh = t + (xh - t), axl = xh - axh;
    t = SPLITTER * yh;
    const ayh = t + (yh - t), ayl = yh - ayh;

    const x2h = xh * xh;
    const xhl = axl * axh;
    const x2l = (((axh * axh - x2h) + xhl + xhl) + axl * axl) + 2.0 * xh * xl;
    const xxh = x2h + x2l, xxl = x2l - (xxh - x2h);

    const y2h = yh * yh;
    const yhl = ayl * ayh;
    const y2l = (((ayh * ayh - y2h) + yhl + yhl) + ayl * ayl) + 2.0 * yh * yl;
    const yyh = y2h + y2l, yyl = y2l - (yyh - y2h);

    const xyh0 = xh * yh;
    const xyl0 = (((axh * ayh - xyh0) + axh * ayl + axl * ayh) + axl * ayl) + (xh * yl + xl * yh);
    const xyth = xyh0 + xyl0;
    const xyh = xyth * 2.0, xyl = (xyl0 - (xyth - xyh0)) * 2.0;

    let sh = xxh - yyh, sb = sh - xxh;
    let sl = ((-yyh - sb) + (xxh - (sh - sb))) + (xxl - yyl);
    let nxh = sh + sl, nxl = sl - (nxh - sh);
    sh = nxh + cx.hi; sb = sh - nxh;
    sl = ((cx.hi - sb) + (nxh - (sh - sb))) + (nxl + cx.lo);
    nxh = sh + sl; nxl = sl - (nxh - sh);

    sh = xyh + cy.hi; sb = sh - xyh;
    sl = ((cy.hi - sb) + (xyh - (sh - sb))) + (xyl + cy.lo);
    const nyh = sh + sl, nyl = sl - (nyh - sh);

    zx.hi = nxh; zx.lo = nxl;
    zy.hi = nyh; zy.lo = nyl;
  }

  /* Comparisons (identical signature on F64x2, F64x3, F64x4, Fixed) */

  static isZero(X: F64x2): boolean { return X.hi === 0.0 && X.lo === 0.0; }
  static cmp(X: F64x2, Y: F64x2): int {
    if (X.hi !== Y.hi) return X.hi < Y.hi ? -1 : 1;
    if (X.lo !== Y.lo) return X.lo < Y.lo ? -1 : 1;
    return 0;
  }
  static eq(X: F64x2, Y: F64x2): boolean { return X.hi === Y.hi && X.lo === Y.lo; }
  static ne(X: F64x2, Y: F64x2): boolean { return X.hi !== Y.hi || X.lo !== Y.lo; }
  static gt(X: F64x2, Y: F64x2): boolean { return X.hi > Y.hi || (X.hi === Y.hi && X.lo > Y.lo); }
  static lt(X: F64x2, Y: F64x2): boolean { return X.hi < Y.hi || (X.hi === Y.hi && X.lo < Y.lo); }
  static ge(X: F64x2, Y: F64x2): boolean { return X.hi > Y.hi || (X.hi === Y.hi && X.lo >= Y.lo); }
  static le(X: F64x2, Y: F64x2): boolean { return X.hi < Y.hi || (X.hi === Y.hi && X.lo <= Y.lo); }

  /* Frozen zero-allocation singleton constants */

  static get Zero(): F64x2 { return _D_ZERO; }
  static get One(): F64x2 { return _D_ONE; }
  static get Pi(): F64x2 { return _D_PI; }
  static get E(): F64x2 { return _D_E; }
  static get Log2(): F64x2 {
    if (_D_LOG2 === undefined) _D_LOG2 = Object.freeze(F64x2.fromString(LN2_DECIMAL));
    return _D_LOG2;
  }

  /* Instance wrappers (in-place; kernels snapshot inputs before writing `this`) */

  isZero(): boolean { return this.hi === 0.0 && this.lo === 0.0; }
  add(other: F64x2): this { F64x2.add(this, other, this); return this; }
  sub(other: F64x2): this { F64x2.sub(this, other, this); return this; }
  mul(other: F64x2): this { F64x2.mul(this, other, this); return this; }
  div(other: F64x2): this { F64x2.div(this, other, this); return this; }
  addFrom(v: any): this { F64x2.add(this, F64x2.from(v), this); return this; }
  subFrom(v: any): this { F64x2.sub(this, F64x2.from(v), this); return this; }
  mulFrom(v: any): this { F64x2.mul(this, F64x2.from(v), this); return this; }
  divFrom(v: any): this { F64x2.div(this, F64x2.from(v), this); return this; }
  addNumber(f: float): this { F64x2.addNumber(this, f, this); return this; }
  subNumber(f: float): this { F64x2.subNumber(this, f, this); return this; }
  mulNumber(f: float): this { F64x2.mulNumber(this, f, this); return this; }
  divNumber(f: float): this { F64x2.divNumber(this, f, this); return this; }
  cmp(other: F64x2): int { return F64x2.cmp(this, other); }
  eq(other: F64x2): boolean { return this.cmp(other) === 0; }
  ne(other: F64x2): boolean { return this.cmp(other) !== 0; }
  gt(other: F64x2): boolean { return this.cmp(other) > 0; }
  lt(other: F64x2): boolean { return this.cmp(other) < 0; }
  ge(other: F64x2): boolean { return this.cmp(other) >= 0; }
  le(other: F64x2): boolean { return this.cmp(other) <= 0; }
  abs(): this { F64x2.abs(this, this); return this; }
  sign(): int { return F64x2.sign(this); }
  max(y: F64x2): this { F64x2.max(this, y, this); return this; }
  min(y: F64x2): this { F64x2.min(this, y, this); return this; }
  neg(): this { F64x2.neg(this, this); return this; }
  inv(): this { F64x2.inv(this, this); return this; }
  sqr(): this { F64x2.sqr(this, this); return this; }
  sqrt(): this { F64x2.sqrt(this, this); return this; }
  exp(): this { F64x2.exp(this, this); return this; }
  log(): this { F64x2.log(this, this); return this; }
  sin(): this { F64x2.sin(this, this); return this; }
  cos(): this { F64x2.cos(this, this); return this; }
  pow(y: F64x2): this { F64x2.pow(this, y, this); return this; }
}

/** Frozen zero-allocation singleton F64x2 constants. */
const _D_ZERO = Object.freeze(new F64x2(0.0, 0.0));
const _D_ONE = Object.freeze(new F64x2(1.0, 0.0));
const _D_PI = Object.freeze(new F64x2(3.141592653589793, 1.2246467991473532e-16));
const _D_E = Object.freeze(new F64x2(2.718281828459045, 1.4456468917292502e-16));
let _D_LOG2: F64x2 | undefined;

/** Preallocated scratch Doubles for `inv` and string parsing. */
const _invTmp = new F64x2();
const _powBase = new F64x2();
const _powAcc = new F64x2();
const _strTmp = new F64x2();
const _ddInvA = new F64x2();
const _ddInvB = new F64x2();
const _ddInvC = new F64x2();

/** Write `10^n` into `out` using mul/sqr/div only. */
function setDoublePow10(out: F64x2, n: int): void {
  if (n === 0) { out.set(1.0, 0.0); return; }
  const negative = n < 0;
  let e = negative ? -n : n;
  _powBase.set(10.0, 0.0);
  out.set(1.0, 0.0);
  while (e > 0) {
    if ((e & 1) !== 0) F64x2.mul(out, _powBase, out);
    e = Math.floor(e / 2);
    if (e > 0) F64x2.sqr(_powBase, _powBase);
  }
  if (negative) {
    _powAcc.set(1.0, 0.0);
    F64x2.div(_powAcc, out, out);
  }
}

let _p10D: F64x2;
let _fmtD: F64x2;

function initPow10(): void {
  _p10D = new F64x2();
  _fmtD = new F64x2();
  const dTmp = new F64x2(1.0, 0.0);
  const dBase = new F64x2(10.0, 0.0);
  const dOne = new F64x2(1.0, 0.0);
  const dInv = new F64x2();
  P10_HI[308] = 1.0; P10_LO[308] = 0.0;
  for (let e = 1; e <= 308; e++) {
    F64x2.mul(dTmp, dBase, dTmp);
    P10_HI[308 + e] = dTmp.hi; P10_LO[308 + e] = dTmp.lo;
    F64x2.div(dOne, dTmp, dInv);
    P10_HI[308 - e] = dInv.hi; P10_LO[308 - e] = dInv.lo;
  }
}

initPow10();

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
