/**
 * Zero-allocation IEEE-754 expansion arithmetic.
 *   - `F64`   (53-bit,  1 × f64, ~15.9 decimal digits, safe orbit <= 15d)
 *   - `F64x2` (106-bit, 2 × f64, ~31.9 decimal digits, safe orbit <= 26d)
 *   - `F64x3` (159-bit, 3 × f64, ~47.8 decimal digits, safe orbit <= 41d)
 *   - `F64x4` (212-bit, 4 × f64, ~63.8 decimal digits, safe orbit <= 56d)
 *
 * Shared helpers and `F64` live here. `F64x2`, `F64x3`, and `F64x4`
 * import them. Static kernels write into `out`. Instance methods mutate
 * `this` and return it. `twoSum` / `twoProd` / `oneSqr` keep the exact
 * pair in module temps `HI` / `LO` and copy it into `out`.
 *
 * References:
 *   [1] Joldes, Muller, Popescu — Tight and rigorous error bounds for basic
 *       building blocks of double-word arithmetic (ACM TOMS 2017).
 *   [2] Lauter — Basic Building Blocks for a Triple-Double Intermediate Format
 *       (INRIA RR-5702, 2005).
 *   [3] Hida, Li, Bailey — Algorithms for Quad-Double Precision Floating Point
 *       Arithmetic (ARITH-15, 2001).
 *   [4] David K. Zhang, Alex Aiken — High-Performance Branch-Free Algorithms
 *       for Extended-Precision Floating-Point Arithmetic (SC25, 2025).
 *
 * Keep in mind that in JavaScript no fma operation is available.
 */

import { divRoundHalfEven, formatFixed, pow10 } from './fixed';

type float = number;
type int = number;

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

export function mixedBackends(op: string): never {
  throw new TypeError(`${op}: mixed backends`);
}

/** Shape checks so values stay usable across the core and math bundles. */
export function isFixedValue(x: any): boolean {
  return x != null && typeof x.bn === 'bigint' && typeof x.bits === 'number';
}

export function isF64x4Value(x: any): boolean {
  return x != null && typeof x.x3 === 'number';
}

export function isF64x3Value(x: any): boolean {
  return x != null && typeof x.x2 === 'number' && typeof x.x3 !== 'number';
}

export function isF64x2Value(x: any): boolean {
  return x != null && typeof x.hi === 'number' && typeof x.lo === 'number';
}

export function isF64Value(x: any): boolean {
  return x != null && typeof x.x === 'number' && typeof x.hi !== 'number' && typeof x.x0 !== 'number' && typeof x.bn !== 'bigint';
}

/** Shape of a binary fixed-point value (`value = bn * 2^-bits`, e.g. `Fixed`). */
export interface  FixedLike {
  bn: bigint;
  bits: number;
}

/** Veltkamp splitter for IEEE-754 binary64: 2^27 + 1 = 134217729. */
export const SPLITTER: float = 134217729.0;
export const LN2_DECIMAL = '0.693147180559945309417232121458176568075500134360255254120680009493393621969694715605863326996418687542';
const LOG10_2: float = Math.LOG10E * Math.LN2;

/** Scratch views for exact IEEE-754 binary64 bit extraction during BigInt conversions. */
const _f64Buf = new ArrayBuffer(8);
const _f64View = new Float64Array(_f64Buf);
const _u32View = new Uint32Array(_f64Buf);
const _isLittleEndian = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;
const _hiWordIdx = _isLittleEndian ? 1 : 0;
const _loWordIdx = 1 - _hiWordIdx;

/** Zero-alloc scratch for internal `log10Abs()` calls. */
const _frexpTmp = { m: 0.0, e: 0 };

const _hexLeadBits: Record<string, int> = {
  '0': 0, '1': 1, '2': 2, '3': 2, '4': 3, '5': 3, '6': 3, '7': 3,
  '8': 4, '9': 4, a: 4, b: 4, c: 4, d: 4, e: 4, f: 4,
};

function bigIntBitLength(mag: bigint): int {
  if (mag === 0n) return 0;
  const hex = mag.toString(16);
  return ((hex.length - 1) << 2) + _hexLeadBits[hex[0]];
}

export function bigIntFixedToF64(value: bigint, fracBits: int): float {
  if (value === 0n) return 0.0;
  const neg = value < 0n;
  const mag = neg ? -value : value;
  const bl = bigIntBitLength(mag);
  const drop = bl > 53 ? bl - 53 : 0;
  const sig = drop > 0 ? mag >> BigInt(drop) : mag;
  const exp = drop - fracBits;
  let scaled: float;
  if (exp >= -1000 && exp <= 1000) {
    scaled = Number(sig) * Math.pow(2, exp);
  } else {
    const half = exp >> 1;
    scaled = Number(sig) * Math.pow(2, half) * Math.pow(2, exp - half);
  }
  return neg ? -scaled : scaled;
}

/** Zero-alloc scratch outputs for `f64ToBigIntParts`. */
export let _f64Mant: bigint = 0n;
export let _f64Divex: int = 0;

export function f64ToBigIntParts(v: float): boolean {
  if (!Number.isFinite(v) || v === 0.0) return false;
  _f64View[0] = v;
  const hi32 = _u32View[_hiWordIdx];
  const lo32 = _u32View[_loWordIdx];
  const expBits = (hi32 >>> 20) & 0x7ff;
  const sign = (hi32 >>> 31) ? -1n : 1n;
  if (expBits === 0) {
    _f64Mant = sign * ((BigInt(hi32 & 0xfffff) << 32n) | BigInt(lo32));
    _f64Divex = 1074;
    return true;
  }
  const exp = expBits - 1023;
  _f64Mant = sign * ((BigInt((hi32 & 0xfffff) | 0x100000) << 32n) | BigInt(lo32));
  _f64Divex = 52 - exp;
  return true;
}

export function frexpScalar(v: float, out: { m: float; e: int }): { m: float; e: int } {
  if (v === 0.0 || !Number.isFinite(v)) {
    out.m = 0.0;
    out.e = 0;
    return out;
  }
  const neg = v < 0.0;
  const a = neg ? -v : v;
  let e = Math.floor(Math.log2(a)) + 1;
  let m = a * Math.pow(2.0, -e);
  if (m >= 1.0) { m *= 0.5; e += 1; }
  else if (m < 0.5) { m *= 2.0; e -= 1; }
  out.m = neg ? -m : m;
  out.e = e;
  return out;
}

export function log10AbsScalar(v: float): float {
  const a = Math.abs(v);
  if (!(a > 0.0)) return -Infinity;
  frexpScalar(a, _frexpTmp);
  return (Math.log2(_frexpTmp.m) + _frexpTmp.e) * LOG10_2;
}

export function negLog10AbsScalar(v: float): float | null {
  const lg = -log10AbsScalar(v);
  if (!Number.isFinite(lg)) return null;
  const nearest = Math.round(lg);
  return Math.abs(lg - nearest) < 1e-9 ? nearest : lg;
}

/** Convert 2..4 f64 limbs to exact scaled BigInt `(bn, bits)` for formatting. */
export function limbsToExactBigInt(x0: float, x1: float, x2: float, x3: float): { bn: bigint; bits: int } {
  const m0 = f64ToBigIntParts(x0) ? _f64Mant : 0n, d0 = _f64Divex;
  const m1 = f64ToBigIntParts(x1) ? _f64Mant : 0n, d1 = _f64Divex;
  const m2 = f64ToBigIntParts(x2) ? _f64Mant : 0n, d2 = _f64Divex;
  const m3 = f64ToBigIntParts(x3) ? _f64Mant : 0n, d3 = _f64Divex;
  let bits = m0 !== 0n ? d0 : 0;
  if (m1 !== 0n && d1 > bits) bits = d1;
  if (m2 !== 0n && d2 > bits) bits = d2;
  if (m3 !== 0n && d3 > bits) bits = d3;
  if (bits < 0) bits = 0;
  let bn = 0n;
  if (m0 !== 0n) bn += bits > d0 ? (m0 << BigInt(bits - d0)) : m0;
  if (m1 !== 0n) bn += bits > d1 ? (m1 << BigInt(bits - d1)) : m1;
  if (m2 !== 0n) bn += bits > d2 ? (m2 << BigInt(bits - d2)) : m2;
  if (m3 !== 0n) bn += bits > d3 ? (m3 << BigInt(bits - d3)) : m3;
  return { bn, bits };
}

/** Parse decimal/scientific string to exact scaled BigInt `(bn, bits)` with >= `precDigits` decimal digits. */
export function parseDecimalToBigIntFixed(str: string, precDigits: int): { kind: int; sign: int; bn: bigint; bits: int } {
  const s = str.trim();
  const m = /^([+-]?)(?:(\d+)(?:\.(\d*))?|\.(\d+))(?:[eE]([+-]?\d+))?$/.exec(s);
  if (!m) {
    if (s.includes('Infinity')) return { kind: 2, sign: s[0] === '-' ? -1 : 1, bn: 0n, bits: 0 };
    return { kind: 3, sign: 1, bn: 0n, bits: 0 };
  }
  const neg = m[1] === '-';
  const sign = neg ? -1 : 1;
  const intPart = m[2] || '';
  const fracPart = m[3] || m[4] || '';
  const exp10 = m[5] ? parseInt(m[5], 10) : 0;
  const rawDigits = (intPart + fracPart).replace(/^0+/, '');
  if (!rawDigits) return { kind: 1, sign, bn: 0n, bits: 0 };

  const decExp = exp10 - fracPart.length;
  const mag10 = decExp + rawDigits.length - 1;
  if (mag10 < -308) return { kind: 1, sign, bn: 0n, bits: 0 };
  if (mag10 > 308) return { kind: 2, sign, bn: 0n, bits: 0 };

  const bits = Math.max(64, Math.ceil((precDigits - mag10) * 3.321928094887362) + 16);
  const decInt = BigInt(rawDigits);
  let mag: bigint;
  if (decExp >= 0) {
    mag = (decInt * pow10(decExp)) << BigInt(bits);
  } else {
    mag = divRoundHalfEven(decInt << BigInt(bits), pow10(-decExp));
  }
  return { kind: 0, sign, bn: neg ? -mag : mag, bits };
}

/* Precomputed double powers of ten and zero-regex expansion I/O helpers. */

export const P10_HI = new Float64Array(617);
export const P10_LO = new Float64Array(617);
export const _scanChunks = new Float64Array(8);
export let _scanChunkCount = 0;
export let _scanNeg = false;
export let _scanSig = 0;
export let _scanMag10 = 0;
export let _scanLastLen = 0;

export function scanPlainDecimal(s: string, maxSig: int): int {
  _scanChunkCount = 0;
  _scanNeg = false;
  _scanSig = 0;
  _scanMag10 = 0;
  _scanLastLen = 0;
  const n = s.length;
  if (n === 0) return 3;
  let i = 0;
  let c = s.charCodeAt(0);
  if (c === 45) { _scanNeg = true; i = 1; }
  else if (c === 43) i = 1;
  let seenDigit = false;
  let seenDot = false;
  let leading = true;
  let intDigits = 0;
  let firstSig = -1;
  let digitCount = 0;
  let chunk = 0;
  let chunkLen = 0;
  for (; i < n; i++) {
    c = s.charCodeAt(i);
    if (c >= 48 && c <= 57) {
      seenDigit = true;
      const d = c - 48;
      if (!seenDot) intDigits++;
      if (leading && d === 0) {
        digitCount++;
        continue;
      }
      if (leading) {
        leading = false;
        firstSig = digitCount;
      }
      digitCount++;
      _scanSig++;
      if (_scanSig > maxSig) return 2;
      chunk = chunk * 10 + d;
      chunkLen++;
      if (chunkLen === 15) {
        _scanChunks[_scanChunkCount++] = chunk;
        chunk = 0;
        chunkLen = 0;
      }
    } else if (c === 46 && !seenDot) {
      seenDot = true;
    } else {
      return 2;
    }
  }
  if (!seenDigit) return 3;
  if (leading) return 1;
  if (chunkLen > 0) {
    _scanChunks[_scanChunkCount++] = chunk;
    _scanLastLen = chunkLen;
  } else {
    _scanLastLen = 15;
  }
  const dotPos = intDigits;
  _scanMag10 = firstSig < dotPos ? (dotPos - firstSig - 1) : -(firstSig - dotPos + 1);
  return 0;
}

export function assembleDecimal(neg: boolean, exp10: int, raw: string, d: int, forceScientific: boolean, keepTrailingZeros: boolean): string {
  const trimmed = keepTrailingZeros
    ? (raw.length < d ? raw + '0'.repeat(d - raw.length) : raw)
    : (raw.replace(/0+$/, '') || '0');
  const sign = neg ? '-' : '';
  if (forceScientific || exp10 < -300 || exp10 >= 300) {
    const mant = trimmed.length > 1 ? `${trimmed[0]}.${trimmed.slice(1)}` : trimmed;
    return `${sign}${mant}e${exp10}`;
  }
  const dotPos = exp10 + 1;
  if (dotPos <= 0) return `${sign}0.${'0'.repeat(-dotPos)}${trimmed}`;
  if (dotPos >= trimmed.length) return `${sign}${trimmed}${'0'.repeat(dotPos - trimmed.length)}`;
  return `${sign}${trimmed.slice(0, dotPos)}.${trimmed.slice(dotPos)}`;
}

export function needsTrim(s: string): boolean {
  const n = s.length;
  if (n === 0) return false;
  const a = s.charCodeAt(0);
  const b = s.charCodeAt(n - 1);
  return a <= 32 || b <= 32;
}

export function cmpDoublePow10(hi: float, lo: float, e: int): int {
  const idx = 308 + e;
  const pHi = P10_HI[idx];
  const pLo = P10_LO[idx];
  if (hi > pHi) return 1;
  if (hi < pHi) return -1;
  if (lo > pLo) return 1;
  if (lo < pLo) return -1;
  return 0;
}

export function floorLog10Double(hi: float, lo: float): int {
  let e = Math.floor(Math.log10(hi));
  if (e < -308) e = -308;
  if (e > 308) e = 308;
  if (cmpDoublePow10(hi, lo, e) < 0) e--;
  else if (e < 308 && cmpDoublePow10(hi, lo, e + 1) >= 0) e++;
  return e;
}

export function formatLimbsExact(x0: float, x1: float, x2: float, x3: float, d: int, forceScientific: boolean, keepTrailingZeros: boolean): string {
  let { bn, bits } = limbsToExactBigInt(x0, x1, x2, x3);
  if (bits > 0) {
    const aligned = (bits + 63) & ~63;
    if (aligned !== bits) {
      bn <<= BigInt(aligned - bits);
      bits = aligned;
    }
  }
  return formatFixed(bn, bits, d, forceScientific, keepTrailingZeros);
}

export function padDigits(n: int, width: int): string {
  const s = String(n);
  return s.length < width ? '0'.repeat(width - s.length) + s : s;
}

export function extractFloor(hi: float, lo: float): float {
  let ip = Math.floor(hi);
  const frac = (hi - ip) + lo;
  if (frac < 0.0) ip -= 1;
  else if (frac >= 1.0) ip += 1;
  return ip;
}

export function applyDigitCarry(raw: string, d: int, exp10: int): { raw: string; exp10: int } {
  const digits = raw.split('');
  for (let i = digits.length - 1; i >= 0; i--) {
    if (digits[i] !== '9') {
      digits[i] = String.fromCharCode(digits[i].charCodeAt(0) + 1);
      return { raw: digits.join(''), exp10 };
    }
    digits[i] = '0';
  }
  return { raw: '1' + '0'.repeat(d - 1), exp10: exp10 + 1 };
}

export function roundHalfEvenDigit(ip: float, frac: float): { value: float; tie: boolean } {
  const dist = frac - 0.5;
  if (dist > -1e-4 && dist < 1e-4) return { value: ip, tie: true };
  if (frac > 0.5 || (frac === 0.5 && (ip % 2) !== 0)) return { value: ip + 1, tie: false };
  return { value: ip, tie: false };
}

/* Standalone Error-Free Transformations. Exact pair is left in HI / LO and copied to `out`. */
let HI: float = 0.0, LO: float = 0.0;

/** Knuth / Moller TwoSum (Algorithm 2 from [1]): exact a + b = HI + LO. */
export function twoSum(a: float, b: float, out: { hi: float; lo: float }): void {
  const s = a + b;
  const b1 = s - a;
  HI = s;
  LO = (b - b1) + (a - (s - b1));
  out.hi = HI;
  out.lo = LO;
}

/** Dekker TwoProd (Algorithm 4.7 from [2]): exact a * b = HI + LO. */
export function twoProd(a: float, b: float, out: { hi: float; lo: float }): void {
  let t = SPLITTER * a;
  const ah = t + (a - t), al = a - ah;
  t = SPLITTER * b;
  const bh = t + (b - t), bl = b - bh;
  t = a * b;
  HI = t;
  LO = ((ah * bh - t) + ah * bl + al * bh) + al * bl;
  out.hi = HI;
  out.lo = LO;
}

/** Specialized Dekker OneSqr: exact a * a = HI + LO (1 split instead of 2). */
export function oneSqr(a: float, out: { hi: float; lo: float }): void {
  let t = SPLITTER * a;
  const ah = t + (a - t), al = a - ah;
  t = a * a;
  const hl = al * ah;
  HI = t;
  LO = ((ah * ah - t) + hl + hl) + al * al;
  out.hi = HI;
  out.lo = LO;
}

// ============================================================================
// F64 — IEEE-754 binary64 (1 × f64, ~15.9 digits, safe orbit <= 15d)
// ============================================================================

export class F64 {
  /** Safe decimal digit budget for native float64 work. */
  static get MAX_ORBIT_DIGITS(): int { return 15; }
  /** Full decimal precision (~53 bits * log10(2)). */
  static get DIGITS(): int { return 15; }

  x: float;

  constructor(x: float = 0.0) {
    this.x = x;
  }

  set(x: float): this {
    this.x = x;
    return this;
  }

  copy(X: F64): this {
    if (!isF64Value(X)) mixedBackends('copy');
    this.x = X.x;
    return this;
  }

  clone(): F64 {
    return new F64(this.x);
  }

  from(v: any): this {
    if (typeof v === 'number') {
      this.x = v;
      return this;
    }
    if (v instanceof F64) return this.copy(v);
    return this.copy(F64.from(v));
  }

  static clone(X: F64): F64 {
    return new F64(X.x);
  }

  static fromNumber(x: float): F64 {
    return new F64(x);
  }

  static fromString(s: string): F64 {
    const special = parseSpecialFloat(s);
    if (special !== null) return new F64(special);
    if (!isDecimalString(s)) invalidNumber('F64.fromString', s);
    return new F64(Number(s.trim()));
  }

  static from(v: any): F64 {
    if (typeof v === 'number') return new F64(v);
    if (typeof v === 'string') return F64.fromString(v);
    if (typeof v === 'bigint') return new F64(Number(v));
    if (v instanceof F64) return F64.clone(v);
    if (v && typeof v.bn === 'bigint' && typeof v.bits === 'number') {
      return new F64(bigIntFixedToF64(v.bn, v.bits));
    }
    if (v && typeof v.x === 'number' && typeof v.hi !== 'number' && typeof v.x0 !== 'number') {
      return new F64(v.x);
    }
    if (v && typeof v.hi === 'number' && typeof v.lo === 'number') {
      return new F64(v.hi + v.lo);
    }
    if (v && typeof v.x0 === 'number') return new F64(v.x0);
    return F64.fromString(String(v));
  }

  toNumber(): float { return this.x; }

  toBigIntFixed(bits: int): bigint {
    if (!f64ToBigIntParts(this.x)) return 0n;
    const delta = bits - _f64Divex;
    return delta === 0 ? _f64Mant : (delta > 0 ? (_f64Mant << BigInt(delta)) : (_f64Mant >> BigInt(-delta)));
  }

  frexp(out: { m: float; e: int }): { m: float; e: int } {
    return frexpScalar(this.x, out);
  }

  log10Abs(): float { return log10AbsScalar(this.x); }
  negLog10Abs(): float | null { return negLog10AbsScalar(this.x); }

  toScientific(digits?: int): string {
    const d = digits !== undefined ? Math.max(1, digits | 0) : 15;
    return this.x.toExponential(Math.max(0, d - 1));
  }

  toExponential(precision?: int): string {
    return precision !== undefined ? this.x.toExponential(precision) : this.x.toExponential();
  }

  toString(digits?: int): string {
    if (digits !== undefined) return this.x.toPrecision(Math.max(1, digits | 0));
    return String(this.x);
  }

  static roundToDigits(X: F64, _digits?: int): F64 { return F64.clone(X); }

  static trimToDigits(X: F64, digits: int): F64 {
    if (X.x === 0.0) return new F64(0.0);
    return F64.fromString(X.toString(Math.max(2, Math.min(15, digits | 0))));
  }

  static deltaDivScale(a: F64, b: F64, scaleM: float, scaleE: int): float {
    const d = a.x - b.x;
    if (d === 0.0) return 0.0;
    return (d / scaleM) * Math.pow(2, -scaleE);
  }

  static isZero(X: F64): boolean { return X.x === 0.0; }
  static cmp(X: F64, Y: F64): int { return X.x < Y.x ? -1 : (X.x > Y.x ? 1 : 0); }
  static eq(X: F64, Y: F64): boolean { return X.x === Y.x; }
  static ne(X: F64, Y: F64): boolean { return X.x !== Y.x; }
  static gt(X: F64, Y: F64): boolean { return X.x > Y.x; }
  static lt(X: F64, Y: F64): boolean { return X.x < Y.x; }
  static ge(X: F64, Y: F64): boolean { return X.x >= Y.x; }
  static le(X: F64, Y: F64): boolean { return X.x <= Y.x; }

  static add(X: F64, Y: F64, out: F64): void { out.x = X.x + Y.x; }
  static sub(X: F64, Y: F64, out: F64): void { out.x = X.x - Y.x; }
  static mul(X: F64, Y: F64, out: F64): void { out.x = X.x * Y.x; }
  static div(X: F64, Y: F64, out: F64): void { out.x = X.x / Y.x; }
  static addNumber(X: F64, f: float, out: F64): void { out.x = X.x + f; }
  static subNumber(X: F64, f: float, out: F64): void { out.x = X.x - f; }
  static mulNumber(X: F64, f: float, out: F64): void { out.x = X.x * f; }
  static divNumber(X: F64, f: float, out: F64): void { out.x = X.x / f; }
  static abs(X: F64, out: F64): void { out.x = Math.abs(X.x); }
  static sign(X: F64): int { return X.x > 0.0 ? 1 : (X.x < 0.0 ? -1 : 0); }
  static max(X: F64, Y: F64, out: F64): void {
    if (Number.isNaN(X.x) || Number.isNaN(Y.x)) { out.x = NaN; return; }
    out.x = X.x >= Y.x ? X.x : Y.x;
  }
  static min(X: F64, Y: F64, out: F64): void {
    if (Number.isNaN(X.x) || Number.isNaN(Y.x)) { out.x = NaN; return; }
    out.x = X.x <= Y.x ? X.x : Y.x;
  }
  static neg(X: F64, out: F64): void { out.x = -X.x; }
  static inv(X: F64, out: F64): void { out.x = 1.0 / X.x; }
  static sqr(X: F64, out: F64): void { out.x = X.x * X.x; }
  static sqrt(X: F64, out: F64): void { out.x = Math.sqrt(X.x); }

  static csqrAdd(x: F64, y: F64, xx: F64, yy: F64, xy: F64, cx: F64, cy: F64): void {
    let u = x.x, v = y.x, uu = xx.x, vv = yy.x, uv = xy.x;
    u = uu - vv + cx.x;
    v = uv + uv + cy.x;
    uu = u * u;
    vv = v * v;
    uv = u * v;
    x.x = u; y.x = v;
    xx.x = uu; yy.x = vv; xy.x = uv;
  }

  static get Zero(): F64 { return _S_ZERO; }
  static get One(): F64 { return _S_ONE; }
  static get Pi(): F64 { return _S_PI; }
  static get E(): F64 { return _S_E; }
  static get Log2(): F64 { return _S_LOG2; }

  isZero(): boolean { return this.x === 0.0; }
  add(y: F64): this {
    if (!isF64Value(y)) mixedBackends('add');
    this.x += y.x;
    return this;
  }
  sub(y: F64): this {
    if (!isF64Value(y)) mixedBackends('sub');
    this.x -= y.x;
    return this;
  }
  mul(y: F64): this {
    if (!isF64Value(y)) mixedBackends('mul');
    this.x *= y.x;
    return this;
  }
  div(y: F64): this {
    if (!isF64Value(y)) mixedBackends('div');
    this.x /= y.x;
    return this;
  }
  addFrom(v: any): this { this.x += F64.from(v).x; return this; }
  subFrom(v: any): this { this.x -= F64.from(v).x; return this; }
  mulFrom(v: any): this { this.x *= F64.from(v).x; return this; }
  divFrom(v: any): this { this.x /= F64.from(v).x; return this; }
  addNumber(f: float): this { this.x += f; return this; }
  subNumber(f: float): this { this.x -= f; return this; }
  mulNumber(f: float): this { this.x *= f; return this; }
  divNumber(f: float): this { this.x /= f; return this; }
  abs(): this { this.x = Math.abs(this.x); return this; }
  sign(): int { return F64.sign(this); }
  max(y: F64): this {
    if (!isF64Value(y)) mixedBackends('max');
    F64.max(this, y, this);
    return this;
  }
  min(y: F64): this {
    if (!isF64Value(y)) mixedBackends('min');
    F64.min(this, y, this);
    return this;
  }
  neg(): this { this.x = -this.x; return this; }
  inv(): this { this.x = 1.0 / this.x; return this; }
  sqr(): this { this.x *= this.x; return this; }
  sqrt(): this { this.x = Math.sqrt(this.x); return this; }
  cmp(y: F64): int {
    if (!isF64Value(y)) mixedBackends('cmp');
    return F64.cmp(this, y);
  }
  eq(y: F64): boolean { return this.x === y.x; }
  ne(y: F64): boolean { return this.x !== y.x; }
  gt(y: F64): boolean { return this.x > y.x; }
  lt(y: F64): boolean { return this.x < y.x; }
  ge(y: F64): boolean { return this.x >= y.x; }
  le(y: F64): boolean { return this.x <= y.x; }
}

const _S_ZERO = Object.freeze(new F64(0.0));
const _S_ONE = Object.freeze(new F64(1.0));
const _S_PI = Object.freeze(new F64(Math.PI));
const _S_E = Object.freeze(new F64(Math.E));
const _S_LOG2 = Object.freeze(new F64(Math.LN2));

export function scalePow2(x: float, k: int): float {
  if (x === 0.0 || k === 0 || !Number.isFinite(x)) return x;
  let v = x;
  let e = k;
  while (e > 1000) { v *= 2 ** 1000; e -= 1000; }
  while (e < -1000) { v *= 2 ** -1000; e += 1000; }
  return v * (2 ** e);
}

export function asSafeIntFromNumber(n: float): int | null {
  if (!Number.isFinite(n) || !Number.isInteger(n) || Math.abs(n) > Number.MAX_SAFE_INTEGER) return null;
  return n;
}
