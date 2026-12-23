/**
 * Fast binary limb-aligned BigInt fixed-point arithmetic library.
 *
 * Represents real values as `bn * 2^-bits` using native V8 BigInt (exact 64-bit
 * limb alignment for zero intra-limb shifting on `>> B`).
 *
 * Shares an identical API with `Double` / `Triple` / `Quad`:
 *   - Conversion and query methods return a value.
 *   - Static arithmetic kernels require `out` and return `void`.
 *   - Instance methods mutate `this` and return `this`.
 *   - Deep-zoom utilities (`frexp`, `log10Abs`, `negLog10Abs`, `deltaDivScale`,
 *     `bitsForDigits`, `binToNumber`, `csqrAdd`, significant-digit rounding) are
 *     built directly in.
 */

function mixedBackends(op: string): never {
  throw new TypeError(`${op}: mixed backends`);
}

function isFixedValue(x: any): boolean {
  return x != null && typeof x.bn === 'bigint' && typeof x.bits === 'number';
}

type float = number;
type int = number;

export interface FrexpParts {
  m: float;
  e: int;
}

export interface DoubleLike {
  hi: float;
  lo: float;
}

export interface TripleLike {
  x0: float;
  x1: float;
  x2: float;
}

export interface QuadLike {
  x0: float;
  x1: float;
  x2: float;
  x3: float;
}

const LOG2_10: float = Math.LOG2E * Math.LN10; // 3.321928094887362
const LOG10_2: float = Math.LOG10E * Math.LN2; // 0.3010299956639812
const GUARD_BITS: int = 16;
const DEFAULT_BITS: int = 64;
const INV_2_64: float = 2 ** -64;
const TWO_52: float = 2 ** 52;
const TWO_54: float = 2 ** 54;
const _frexpTmp: FrexpParts = { m: 0, e: 0 };

// Exact powers 2^-k for 0 <= k <= 1022 (normal IEEE-754 float64 range).
const INV_POW2 = new Float64Array(1023);
for (let i = 0; i <= 1022; i++) INV_POW2[i] = 2 ** -i;
const INV_POW2_960: float = INV_POW2[960];

// Bisection tables for zero-allocation bitLength(mag) (grown lazily on demand).
const _blBits: int[] = [];
const _blShift: bigint[] = [];
const _blPow: bigint[] = [];
let _blLen: int = 0;

// Reusable IEEE-754 bit-extraction buffer (zero per-call allocation).
const _f64Buf = new Float64Array(1);
const _u32Buf = new Uint32Array(_f64Buf.buffer);

// Fast array + Map caches for BigInt shifts and powers of two (zero alloc in hot loops).
const _shiftArr: bigint[] = new Array(4096);
const _shiftMap = new Map<int, bigint>();
const _drop64Arr: bigint[] = new Array(4096);
const _drop64Map = new Map<int, bigint>();
const _pow2Arr: bigint[] = new Array(4096);
const _pow2Map = new Map<int, bigint>();

export function shiftBig(n: int): bigint {
  if (n >= 0 && n < 4096) {
    let s = _shiftArr[n];
    if (s === undefined) {
      s = BigInt(n);
      _shiftArr[n] = s;
    }
    return s;
  }
  let s = _shiftMap.get(n);
  if (s === undefined) {
    s = BigInt(n);
    _shiftMap.set(n, s);
  }
  return s;
}

function drop64Big(bits: int): bigint {
  if (bits >= 64 && bits < 4096) {
    let s = _drop64Arr[bits];
    if (s === undefined) {
      s = BigInt(bits - 64);
      _drop64Arr[bits] = s;
    }
    return s;
  }
  let s = _drop64Map.get(bits);
  if (s === undefined) {
    s = BigInt(bits - 64);
    _drop64Map.set(bits, s);
  }
  return s;
}

function pow2Big(n: int): bigint {
  if (n <= 0) return 1n;
  if (n < 4096) {
    let p = _pow2Arr[n];
    if (p === undefined) {
      p = 1n << shiftBig(n);
      _pow2Arr[n] = p;
    }
    return p;
  }
  let p = _pow2Map.get(n);
  if (p === undefined) {
    p = 1n << shiftBig(n);
    if (_pow2Map.size < 512) _pow2Map.set(n, p);
  }
  return p;
}

// Memoized powers of 10n (flat array for 0..1023, Map beyond).
const _pow10Arr: bigint[] = new Array(1024);
_pow10Arr[0] = 1n;
_pow10Arr[1] = 10n;
_pow10Arr[2] = 100n;
_pow10Arr[4] = 10000n;
_pow10Arr[8] = 100000000n;
_pow10Arr[16] = 10000000000000000n;
const _pow10Cache = new Map<int, bigint>();

export function pow10(n: int): bigint {
  if (n <= 0) return 1n;
  if (n < 1024) {
    let v = _pow10Arr[n];
    if (v !== undefined) return v;
    const half = pow10(n >>> 1);
    v = (n & 1) ? half * half * 10n : half * half;
    _pow10Arr[n] = v;
    return v;
  }
  let v = _pow10Cache.get(n);
  if (v !== undefined) return v;
  const half = pow10(n >>> 1);
  v = (n & 1) ? half * half * 10n : half * half;
  if (_pow10Cache.size < 2048) _pow10Cache.set(n, v);
  return v;
}

interface InvPow10Entry {
  invR: bigint;
  sh: bigint;
  half: bigint;
}

const _invPow10ByBits = new Map<int, InvPow10Entry[]>();
let _invLastBits: int = -1;
let _invLastArr: InvPow10Entry[] | undefined = undefined;

function invPow10(fracDigits: int, bits: int): InvPow10Entry {
  let arr: InvPow10Entry[] | undefined;
  if (bits === _invLastBits) {
    arr = _invLastArr;
  } else {
    arr = _invPow10ByBits.get(bits);
    if (arr === undefined) {
      if (_invPow10ByBits.size >= 32) {
        const first = _invPow10ByBits.keys().next().value;
        if (first !== undefined) _invPow10ByBits.delete(first);
      }
      arr = [];
      _invPow10ByBits.set(bits, arr);
    }
    _invLastBits = bits;
    _invLastArr = arr;
  }
  let hit = arr![fracDigits];
  if (hit !== undefined) return hit;
  const bk = Math.ceil(fracDigits * LOG2_10);
  const shift = bk + 32;
  const sh = shiftBig(shift);
  const invR = (1n << shiftBig(bits + shift)) / pow10(fracDigits);
  hit = {
    invR,
    sh,
    half: 1n << shiftBig(shift - 1),
  };
  if (fracDigits < 4096) arr![fracDigits] = hit;
  return hit;
}

function mulInvPow10(fracBig: bigint, fracDigits: int, bits: int): bigint {
  const e = invPow10(fracDigits, bits);
  return (fracBig * e.invR + e.half) >> e.sh;
}

/**
 * Fast plain-decimal parse directly into `dst` (or allocating a new Fixed if `dst === null`).
 * Handles `±int.frac`, `±int`, `±.frac`, `±int.` without regex or string concatenation.
 * Returns `null` for scientific notation, invalid syntax, or huge integer parts (handled by general parser).
 */
function tryParseFixedPlain(s: string, bits: int, dst: Fixed | null): Fixed | null {
  const n = s.length;
  if (n === 0) return null;
  let i = 0;
  const c0 = s.charCodeAt(0);
  const neg = c0 === 45;
  if (neg || c0 === 43) i = 1;
  if (i >= n) return null;

  const dot = s.indexOf('.', i);
  const intEnd = dot >= 0 ? dot : n;
  const intLen = intEnd - i;
  const fracStart = dot >= 0 ? dot + 1 : n;
  const fracLen = n - fracStart;
  if (intLen === 0 && fracLen === 0) return null;

  // Fast split path: fixed target precision + small integer part (<= 12 digits).
  if (bits > 0 && intLen <= 12) {
    let intVal = 0;
    let intSig = 0;
    for (let j = i; j < intEnd; j++) {
      const d = s.charCodeAt(j) - 48;
      if (d < 0 || d > 9) return null;
      intVal = intVal * 10 + d;
      if (intSig > 0 || d !== 0) intSig++;
    }
    const sh = dst !== null ? dst.sh : shiftBig(bits);
    let mag: bigint;
    let sig: int;
    if (fracLen === 0) {
      if (intVal === 0) {
        if (dst !== null) { dst.bn = 0n; dst.sig = 0; return dst; }
        return new Fixed(0n, bits, 0);
      }
      mag = BigInt(intVal) << sh;
      sig = intSig;
    } else {
      // Skip leading zeros in fractional part so slice[0] is in '1'..'9'.
      let q = fracStart;
      while (q < n && s.charCodeAt(q) === 48) q++;
      if (q === n) {
        if (intVal === 0) {
          if (dst !== null) { dst.bn = 0n; dst.sig = 0; return dst; }
          return new Fixed(0n, bits, 0);
        }
        mag = BigInt(intVal) << sh;
        sig = intSig + fracLen;
      } else {
        const fc = s.charCodeAt(q);
        const lc = s.charCodeAt(n - 1);
        if (fc < 49 || fc > 57 || lc < 48 || lc > 57) return null;
        let fracBig: bigint;
        try {
          fracBig = BigInt(s.slice(q));
        } catch {
          return null;
        }
        mag = fracLen <= bits
          ? mulInvPow10(fracBig, fracLen, bits)
          : divRoundHalfEven(fracBig << sh, pow10(fracLen));
        if (intVal !== 0) mag += BigInt(intVal) << sh;
        sig = intSig > 0 ? intSig + fracLen : n - q;
      }
    }
    const bn = neg ? -mag : mag;
    if (dst !== null) { dst.bn = bn; dst.sig = sig; return dst; }
    return new Fixed(bn, bits, sig);
  }
  return null;
}

/** Exact bit length of a non-negative BigInt (`0n -> 0`, `1n -> 1`, `2n -> 2`). */
export function bitLength(mag: bigint): int {
  if (mag === 0n) return 0;
  if (mag < 0n) mag = -mag;
  let k = 0;
  while (true) {
    if (k === _blLen) {
      const b = 32 << _blLen;
      const sb = BigInt(b);
      _blBits.push(b);
      _blShift.push(sb);
      _blPow.push(1n << sb);
      _blLen++;
    }
    if (mag < _blPow[k]) break;
    k++;
  }
  if (k === 0) return 32 - Math.clz32(Number(mag));
  k--;
  let i = _blBits[k];
  let a = mag >> _blShift[k];
  while (k--) {
    const b = a >> _blShift[k];
    if (b) {
      i += _blBits[k];
      a = b;
    }
  }
  return i + 32 - Math.clz32(Number(a));
}

/** Scale `m * 2^exp` into IEEE-754 float64 without intermediate underflow/overflow. */
function ldexp(m: float, exp: int): float {
  if (m === 0 || exp === 0) return m;
  if (exp > 1023) {
    if (exp > 2098) return m > 0 ? Infinity : -Infinity;
    const h = exp >> 1;
    return m * (2 ** h) * (2 ** (exp - h));
  }
  if (exp < -1022) {
    if (exp < -2098) return 0;
    const h = exp >> 1;
    return m * (2 ** h) * (2 ** (exp - h));
  }
  return m * (2 ** exp);
}

/**
 * Signed right-shift by `shift > 0` bits with round-half-to-even.
 */
const _halfBitArr: bigint[] = new Array(4096);
const _stickyMaskArr: bigint[] = new Array(4096);
const _fracMaskArr: bigint[] = new Array(4096);

function halfBitBig(shift: int): bigint {
  if (shift > 0 && shift < 4096) {
    let s = _halfBitArr[shift];
    if (s === undefined) {
      s = 1n << shiftBig(shift - 1);
      _halfBitArr[shift] = s;
    }
    return s;
  }
  return 1n << shiftBig(shift - 1);
}

function stickyMaskBig(shift: int): bigint {
  if (shift > 0 && shift < 4096) {
    let s = _stickyMaskArr[shift];
    if (s === undefined) {
      s = halfBitBig(shift) - 1n;
      _stickyMaskArr[shift] = s;
    }
    return s;
  }
  return halfBitBig(shift) - 1n;
}

function fracMaskBig(bits: int): bigint {
  let s = _fracMaskArr[bits];
  if (s === undefined) {
    s = (1n << shiftBig(bits)) - 1n;
    _fracMaskArr[bits] = s;
  }
  return s;
}

export function shiftRightRoundHalfEven(k: bigint, shift: int): bigint {
  if (shift <= 0) return shift === 0 ? k : k << shiftBig(-shift);
  if (k === 0n) return 0n;
  const neg = k < 0n;
  const mag = neg ? -k : k;
  let r = mag >> shiftBig(shift);
  const roundBit = mag & halfBitBig(shift);
  if (roundBit !== 0n) {
    const sticky = mag & stickyMaskBig(shift);
    if (sticky !== 0n || (r & 1n) === 1n) r += 1n;
  }
  return neg ? -r : r;
}

/**
 * Signed integer division `num / den` (`den > 0n`) with round-half-to-even.
 */
export function divRoundHalfEven(num: bigint, den: bigint): bigint {
  if (num === 0n) return 0n;
  if (den < 0n) {
    num = -num;
    den = -den;
  }
  const neg = num < 0n;
  const mag = neg ? -num : num;
  const q = mag / den;
  const rem = mag - q * den;
  const twice = rem << 1n;
  let r = q;
  if (twice > den || (twice === den && (q & 1n) === 1n)) r = q + 1n;
  return neg ? -r : r;
}

/**
 * Exact integer square root `floor(sqrt(n))` for `n >= 0n`, seeded from float64
 * for ~53 bits of initial accuracy (converges in <= 6 Newton steps even at 3500 bits).
 */
function isqrt(n: bigint): bigint {
  if (n <= 0n) return 0n;
  if (n < 4n) return 1n;
  const bl = bitLength(n);
  let x: bigint;
  if (bl <= 53) {
    x = BigInt(Math.floor(Math.sqrt(Number(n))));
  } else {
    // Take top ~52 bits, ensure even shift so sqrt(top * 2^(2k)) = sqrt(top) * 2^k.
    const rawShift = bl - 52;
    const shift = (rawShift & 1) ? rawShift - 1 : rawShift;
    const top = Number(n >> shiftBig(shift));
    const s = Math.floor(Math.sqrt(top));
    x = BigInt(s) << shiftBig(shift >>> 1);
    if (x === 0n) x = 1n;
  }
  // Newton refinement: x_{k+1} = floor((x_k + floor(n / x_k)) / 2).
  let prev = 0n;
  while (true) {
    const y = (x + n / x) >> 1n;
    if (y === x || y === prev) return x < y ? x : y;
    prev = x;
    x = y;
  }
}

/**
 * Exact IEEE-754 float64 -> fixed-point `BigInt` (`roundHalfEven(x * 2^bits)`).
 * Zero decimal string round-trips; handles subnormals and full float64 range.
 */
function f64ToFixedBigInt(x: float, bits: int): bigint {
  if (x === 0 || !Number.isFinite(x)) return 0n;
  _f64Buf[0] = x;
  const lo = _u32Buf[0];
  const hi = _u32Buf[1];
  const neg = (hi >>> 31) !== 0;
  const expBits = (hi >>> 20) & 0x7ff;
  const mantHi = hi & 0xfffff;
  let mant: bigint;
  let exp: int;
  if (expBits === 0) {
    // Subnormal: value = mant * 2^-1074
    mant = (BigInt(mantHi) << 32n) | BigInt(lo);
    exp = -1074;
  } else {
    // Normal: value = (2^52 + mant) * 2^(expBits - 1075)
    mant = (BigInt(mantHi | 0x100000) << 32n) | BigInt(lo);
    exp = expBits - 1075;
  }
  const shift = exp + bits;
  const mag = shift >= 0
    ? mant << shiftBig(shift)
    : shiftRightRoundHalfEven(mant, -shift);
  return neg ? -mag : mag;
}

/** Minimum 64-bit aligned fractional bits needed to represent finite float64 `x` exactly. */
function minBitsForFloat64(x: float): int {
  if (x === 0 || !Number.isFinite(x)) return DEFAULT_BITS;
  _f64Buf[0] = x;
  const expBits = (_u32Buf[1] >>> 20) & 0x7ff;
  const exp = expBits === 0 ? -1074 : expBits - 1075;
  if (exp >= -DEFAULT_BITS) return DEFAULT_BITS;
  return ((-exp) + 63) & ~63;
}

/**
 * Fast conversion of signed binary fixed-point `bn * 2^-bits` to IEEE-754 float64.
 * Fast paths avoid `.toString(16)` / `bitLength`:
 *   - For `0 <= bits <= 1022` (up to ~300 digits), `Number(bn) * 2^-bits` is exact
 *     in a single native V8 BigInt->float64 conversion with zero shifts or allocs.
 *   - For `bits > 1022`, uses a single 64-bit limb-aligned right shift (`bits - 64`
 *     for normal magnitudes, `bits - 960` for small magnitudes down to `~2^-908`).
 */
export function binToNumber(bn: bigint, bits: int, drop64?: bigint): float {
  if (bn === 0n) return 0;
  if (bits >= 0 && bits <= 1022) {
    const v = Number(bn);
    if (Number.isFinite(v)) return v * INV_POW2[bits];
  }
  if (bits >= 64) {
    const d = drop64 !== undefined ? drop64 : drop64Big(bits);
    const top = Number(bn >> d);
    const absTop = top < 0 ? -top : top;
    if (absTop >= TWO_52 && Number.isFinite(absTop)) {
      return top * INV_2_64;
    }
    if (bits > 1022 && absTop < TWO_52) {
      const mid = Number(bn >> shiftBig(bits - 960));
      const absMid = mid < 0 ? -mid : mid;
      if (absMid >= TWO_52 && Number.isFinite(absMid)) {
        return mid * INV_POW2_960;
      }
    }
  }
  const neg = bn < 0n;
  const mag = neg ? -bn : bn;
  const bl = bitLength(mag);
  const shift = bl - 54;
  let mant: float;
  if (shift > 0) {
    mant = Number(mag >> shiftBig(shift));
  } else if (shift < 0) {
    mant = Number(mag) * (2 ** -shift);
  } else {
    mant = Number(mag);
  }
  const v = ldexp(mant, shift - bits);
  return neg ? -v : v;
}

/**
 * Significant-bit mantissa budget for `digits` decimal significant digits
 * (with 16 guard bits so rounding artifacts vanish).
 */
function mantissaBitsForDigits(digits: int): int {
  const d = Math.max(2, digits | 0);
  return Math.ceil(d * LOG2_10) + GUARD_BITS;
}

/**
 * Fast mantissa-bounded constructor for rounded camera/view arithmetic.
 * Avoids `bitLength()` / `.toString(16)` on the 99% common path via cached `pow2Big`
 * bounds while always preserving at least `mantissaBitsForDigits(d)` bits (16+ guard bits).
 */
function makeRounded(bn: bigint, bits: int, digits: int): Fixed {
  const d = Math.max(2, digits | 0);
  if (bn === 0n) return new Fixed(0n, DEFAULT_BITS, d);
  const targetBits = mantissaBitsForDigits(d);
  const mag = bn < 0n ? -bn : bn;
  // Fast path 1: already within targetBits + 16 slack -> zero bitLength, zero shift!
  if (mag < pow2Big(targetBits + 16)) {
    return new Fixed(bn, bits, d);
  }
  // Fast path 2: normal-range product (|val| >= 2^-8) with excess fractional bits -> single shift!
  const dropFast = bits - targetBits - 8;
  if (dropFast > 0 && mag >= pow2Big(bits - 8)) {
    return new Fixed(bn >> shiftBig(dropFast), targetBits + 8, d);
  }
  // General path (ultra-deep |val| < 2^-8 or huge |val|): exact bitLength trim.
  const bl = bitLength(mag);
  if (bl > targetBits && bits > 0) {
    const drop = Math.min(bl - targetBits, bits);
    return new Fixed(bn >> shiftBig(drop), bits - drop, d);
  }
  return new Fixed(bn, bits, d);
}

// Fast BigInt -> decimal string conversion (divide-and-conquer base 10^15).
// V8's native `BigInt.prototype.toString(10)` runs O(n^2) multi-limb divisions
// (~2,650 ns at 100 digits, ~134,000 ns at 500 digits). Splitting recursively at
// 10^(d/2) down to <= 30 digits and extracting 15-digit chunks via f64 runs in
// ~400 ns at 100 digits (6.5x faster) and ~3,500 ns at 500 digits (38x faster).
const _TEN15_N = 1000000000000000n;
const _PAD15 = '000000000000000';

function padWidth(x: number, w: int): string {
  const s = '' + x;
  return s.length < w ? _PAD15.slice(15 - (w - s.length)) + s : s;
}

function decExact(v: bigint, d: int): string {
  if (d <= 15) return padWidth(Number(v), d);
  if (d <= 30) {
    const hi = v / _TEN15_N;
    const lo = v - hi * _TEN15_N;
    return padWidth(Number(hi), d - 15) + padWidth(Number(lo), 15);
  }
  const half = d >>> 1;
  const p = pow10(half);
  const hi = v / p;
  const lo = v - hi * p;
  return decExact(hi, d - half) + decExact(lo, half);
}

function bigIntToDecimal(v: bigint, d: int): string {
  if (d <= 15) return '' + Number(v);
  if (d <= 30) {
    const hi = v / _TEN15_N;
    const lo = v - hi * _TEN15_N;
    return hi === 0n ? ('' + Number(lo)) : ('' + Number(hi) + padWidth(Number(lo), 15));
  }
  const half = d >>> 1;
  const p = pow10(half);
  const hi = v / p;
  const lo = v - hi * p;
  if (hi === 0n) return bigIntToDecimal(lo, half);
  return bigIntToDecimal(hi, d - half) + decExact(lo, half);
}

function computeScaledDigits(mag: bigint, bits: int, d: int, e10: int): bigint {
  const p = d - 1 - e10;
  if (p >= 0) return shiftRightRoundHalfEven(mag * pow10(p), bits);
  return divRoundHalfEven(mag, pow10(-p) << shiftBig(bits));
}

function finishFormat(neg: boolean, exp10: int, scaled: bigint, d: int, forceScientific: boolean, keepTrailingZeros: boolean): string {
  let rawDigits = bigIntToDecimal(scaled, d);
  if (keepTrailingZeros) {
    if (rawDigits.length < d) rawDigits += '0'.repeat(d - rawDigits.length);
  } else {
    let end = rawDigits.length;
    while (end > 1 && rawDigits.charCodeAt(end - 1) === 48) end--;
    if (end < rawDigits.length) rawDigits = rawDigits.slice(0, end);
  }
  const sign = neg ? '-' : '';

  if (forceScientific || exp10 < -300 || exp10 >= 300) {
    const mant = rawDigits.length > 1 ? `${rawDigits[0]}.${rawDigits.slice(1)}` : rawDigits;
    return `${sign}${mant}e${exp10}`;
  }

  const dotPos = exp10 + 1;
  if (dotPos <= 0) return `${sign}0.${'0'.repeat(-dotPos)}${rawDigits}`;
  if (dotPos >= rawDigits.length) return `${sign}${rawDigits}${'0'.repeat(dotPos - rawDigits.length)}`;
  return `${sign}${rawDigits.slice(0, dotPos)}.${rawDigits.slice(dotPos)}`;
}

const _POW10_NUM = [
  1, 10, 100, 1000, 10000, 100000, 1000000, 10000000, 100000000,
  1000000000, 10000000000, 100000000000, 1000000000000,
  10000000000000, 100000000000000, 1000000000000000,
];
const _fmtChunks: number[] = new Array(16);

/**
 * Division-free base-10^15 formatter for `mag * 2^-bits` when `d <= 220` and
 * `10^-15 <= |x| < 10^15`. Extracts 15-digit chunks via single-limb `frac *= 10^15n`
 * and checks exact remainder `frac` against `2^(bits-1)` for round-half-even.
 * Returns `null` on carry-out or out-of-range inputs so `formatFixed` falls back.
 */
function tryFormatFixedFast(
  neg: boolean,
  mag: bigint,
  bits: int,
  d: int,
  keepTrailingZeros: boolean,
): string | null {
  const sh = shiftBig(bits);
  const mask = fracMaskBig(bits);
  const half = halfBitBig(bits);
  const intBig = mag >> sh;

  let prefix: string;
  let frac: bigint;
  let moreDigits: int;
  let hasDotPrefix: boolean;

  if (intBig > 0n) {
    if (intBig >= _TEN15_N) return null;
    const ipStr = '' + Number(intBig);
    const ipLen = ipStr.length;
    if (d <= ipLen) return null;
    prefix = (neg ? '-' : '') + ipStr;
    frac = mag & mask;
    moreDigits = d - ipLen;
    hasDotPrefix = false;
  } else {
    // 0 < |x| < 1: extract first 15 fractional digits to locate leading zeros.
    frac = mag * _TEN15_N;
    const q0 = Number(frac >> sh);
    if (q0 === 0) return null;
    frac &= mask;
    const q0Str = '' + q0;
    const have = q0Str.length;
    if (d <= have) return null;
    const leadZeros = 15 - have;
    prefix = (neg ? '-0.' : '0.') + (leadZeros > 0 ? _PAD15.slice(15 - leadZeros) : '') + q0Str;
    moreDigits = d - have;
    hasDotPrefix = true;
  }

  const nChunks = Math.floor(moreDigits / 15);
  const rem = moreDigits - nChunks * 15;
  for (let i = 0; i < nChunks; i++) {
    frac *= _TEN15_N;
    _fmtChunks[i] = Number(frac >> sh);
    frac &= mask;
  }

  let last = 0;
  if (rem > 0) {
    frac *= pow10(rem);
    last = Number(frac >> sh);
    frac &= mask;
    if (frac > half || (frac === half && (last & 1) === 1)) {
      last += 1;
      if (last >= _POW10_NUM[rem]) return null;
    }
  } else {
    last = _fmtChunks[nChunks - 1];
    if (frac > half || (frac === half && (last & 1) === 1)) {
      last += 1;
      if (last >= 1000000000000000) return null;
      _fmtChunks[nChunks - 1] = last;
    }
  }

  let fracStr = '';
  for (let i = 0; i < nChunks; i++) {
    fracStr += padWidth(_fmtChunks[i], 15);
  }
  if (rem > 0) fracStr += padWidth(last, rem);

  if (keepTrailingZeros) {
    return hasDotPrefix ? prefix + fracStr : prefix + '.' + fracStr;
  }
  let end = fracStr.length;
  while (end > 0 && fracStr.charCodeAt(end - 1) === 48) end--;
  if (end === 0) {
    if (!hasDotPrefix) return prefix;
    let pe = prefix.length;
    while (pe > 1 && prefix.charCodeAt(pe - 1) === 48) pe--;
    return pe < prefix.length ? prefix.slice(0, pe) : prefix;
  }
  const trimmed = end < fracStr.length ? fracStr.slice(0, end) : fracStr;
  return hasDotPrefix ? prefix + trimmed : prefix + '.' + trimmed;
}

/** Format `bn * 2^-bits` to decimal or scientific string with `sig` significant digits. */
export function formatFixed(bn: bigint, bits: int, sig: int, forceScientific: boolean, keepTrailingZeros: boolean = false): string {
  if (bn === 0n) return '0';
  const neg = bn < 0n;
  const mag = neg ? -bn : bn;
  const d = Math.max(1, sig | 0);

  if (!forceScientific && d <= 220 && bits > 0 && bits < 4096) {
    const fast = tryFormatFixedFast(neg, mag, bits, d, keepTrailingZeros);
    if (fast !== null) return fast;
  }

  const hiBound = pow10(d);
  const loBound = pow10(d - 1);

  // Cheap float estimate first. If the scaled digits already sit in the
  // requested window, skip the hex bit-length scan.
  const approx = binToNumber(bn, bits);
  if (approx !== 0 && Number.isFinite(approx)) {
    let exp10 = Math.floor(Math.log10(Math.abs(approx)));
    let scaled = computeScaledDigits(mag, bits, d, exp10);
    if (scaled >= loBound && scaled < hiBound) {
      return finishFormat(neg, exp10, scaled, d, forceScientific, keepTrailingZeros);
    }
  }

  const bl = bitLength(mag);
  let exp10 = Math.floor((bl - 1 - bits) * LOG10_2);
  let scaled = computeScaledDigits(mag, bits, d, exp10);
  if (scaled >= hiBound) {
    exp10 += 1;
    scaled = computeScaledDigits(mag, bits, d, exp10);
    if (scaled >= hiBound) {
      exp10 += 1;
      scaled = loBound;
    }
  } else if (scaled < loBound) {
    exp10 -= 1;
    scaled = computeScaledDigits(mag, bits, d, exp10);
    if (scaled >= hiBound) {
      exp10 += 1;
      scaled = loBound;
    }
  }

  return finishFormat(neg, exp10, scaled, d, forceScientific, keepTrailingZeros);
}

// ============================================================================
// Fixed class — identical API to Double
// ============================================================================

export class Fixed {
  bn: bigint;
  bits: int;
  sh: bigint;
  sig: int;

  /** Monomorphic constructor: `value = bn * 2^-bits`. */
  constructor(bn: bigint = 0n, bits: int = DEFAULT_BITS, sig: int = 0) {
    this.bn = bn;
    this.bits = bits;
    this.sh = shiftBig(bits);
    this.sig = sig;
  }

  /** Mutate this Fixed in place (zero allocation). */
  set(bn: bigint, bits: int = this.bits, sig: int = 0): Fixed {
    this.bn = bn;
    if (bits !== this.bits) {
      this.bits = bits;
      this.sh = shiftBig(bits);
    }
    this.sig = sig;
    return this;
  }

  /** Copy value from another Fixed in place (zero allocation). */
  copy(X: Fixed): Fixed {
    if (!(X instanceof Fixed) || X.bits !== this.bits) mixedBackends('copy');
    this.bn = X.bn;
    this.sig = X.sig;
    return this;
  }

  clone(): Fixed {
    return new Fixed(this.bn, this.bits, this.sig);
  }

  from(v: any): this {
    const bits = this.bits;
    if (typeof v === 'string') {
      const s = (v.length > 0 && v.charCodeAt(0) > 32 && v.charCodeAt(v.length - 1) > 32) ? v : v.trim();
      if (tryParseFixedPlain(s, bits, this) !== null) return this;
      const parsed = Fixed.fromString(s, bits);
      this.bn = parsed.bn;
      this.sig = parsed.sig;
      if (parsed.bits !== bits) {
        this.bits = parsed.bits;
        this.sh = parsed.sh;
        this.rescale(bits);
      }
      return this;
    }
    if (v instanceof Fixed) {
      this.bn = v.bn;
      this.sig = v.sig;
      if (v.bits !== bits) {
        this.bits = v.bits;
        this.sh = v.sh;
        this.rescale(bits);
      }
      return this;
    }
    const parsed = Fixed.from(v);
    this.bn = parsed.bn;
    this.sig = parsed.sig;
    if (parsed.bits !== bits) {
      this.bits = parsed.bits;
      this.sh = parsed.sh;
      this.rescale(bits);
    }
    return this;
  }

  /** Rescale this Fixed in place to `targetBits` fractional bits (round-half-even when shrinking). */
  rescale(targetBits: int): Fixed {
    const diff = targetBits - this.bits;
    if (diff > 0) {
      this.bn = this.bn << shiftBig(diff);
      this.bits = targetBits;
      this.sh = shiftBig(targetBits);
    } else if (diff < 0) {
      this.bn = shiftRightRoundHalfEven(this.bn, -diff);
      this.bits = targetBits;
      this.sh = shiftBig(targetBits);
    }
    return this;
  }

  // ---- Static precision & limb helpers ------------------------------------

  static get LOG2_10(): float { return LOG2_10; }
  static get LOG10_2(): float { return LOG10_2; }
  static get GUARD_BITS(): int { return GUARD_BITS; }
  static get DEFAULT_BITS(): int { return DEFAULT_BITS; }

  /** Fractional bits for `digits` decimal digits (`align64=true` aligns to 64-bit V8 BigInt limbs). */
  static bitsForDigits(digits: int, align64: boolean = true): int {
    const raw = Math.ceil(Math.max(2, digits | 0) * LOG2_10) + GUARD_BITS;
    return align64 ? (raw + 63) & ~63 : raw;
  }

  /** Approximate reliable decimal digits for `bits` fractional bits (excluding guard bits). */
  static digitsForBits(bits: int): int {
    return Math.max(1, Math.floor(Math.max(1, bits - GUARD_BITS) * LOG10_2));
  }

  /** Cached `BigInt(bits)` shift exponent (zero allocation in hot loops). */
  static shiftFor(bits: int): bigint {
    return shiftBig(bits);
  }

  /** Cached `BigInt(bits - 64)` shift exponent for fast 64-bit top-limb conversion. */
  static drop64For(bits: int): bigint {
    return drop64Big(bits);
  }

  /** Exact bit length of `|mag|`. */
  static bitLength(mag: bigint): int {
    return bitLength(mag);
  }

  /** Fast signed fixed-point `bn * 2^-bits` -> IEEE-754 float64. */
  static binToNumber(bn: bigint, bits: int, drop64?: bigint): float {
    return binToNumber(bn, bits, drop64);
  }

  /** Signed right-shift with round-half-to-even. */
  static shiftRightRoundHalfEven(k: bigint, shift: int): bigint {
    return shiftRightRoundHalfEven(k, shift);
  }

  /** Signed BigInt division with round-half-to-even. */
  static divRoundHalfEven(num: bigint, den: bigint): bigint {
    return divRoundHalfEven(num, den);
  }

  // ---- Static factories ---------------------------------------------------

  static clone(X: Fixed): Fixed {
    return new Fixed(X.bn, X.bits, X.sig);
  }

  /** Exact IEEE-754 float64 -> Fixed (no decimal string round-trip). */
  static fromNumber(x: float): Fixed {
    if (x === 0 || !Number.isFinite(x)) {
      return new Fixed(0n, DEFAULT_BITS, 0);
    }
    const b = minBitsForFloat64(x);
    return new Fixed(f64ToFixedBigInt(x, b), b, 16);
  }

  /** Exact integer `BigInt` -> Fixed (`n * 2^bits`). */
  static fromBigInt(n: bigint, bits: int = DEFAULT_BITS): Fixed {
    return new Fixed(n << shiftBig(bits), bits, 0);
  }

  /** Wrap raw scaled fixed-point `bn * 2^-bits`. */
  static fromBigIntFixed(bn: bigint, bits: int, sig: int = 0): Fixed {
    return new Fixed(bn, bits, sig);
  }

  /**
   * Parse decimal or scientific string (`-0.7436...`, `2.667e-1000`, `.5`, etc.)
   * into exact round-half-even binary fixed-point. Auto-selects `bits` when
   * omitted so ultra-deep values like `2.667e-1000` never underflow.
   */
  static fromString(str: string, bits: int = 0): Fixed {
    const s = (str.length > 0 && str.charCodeAt(0) > 32 && str.charCodeAt(str.length - 1) > 32) ? str : str.trim();
    const fast = tryParseFixedPlain(s, bits, null);
    if (fast !== null) return fast;
    const n = s.length;
    if (n === 0) throw new Error(`Fixed.fromString: invalid number "${str}"`);
    let i = 0;
    let c = s.charCodeAt(0);
    let neg = false;
    if (c === 45) { neg = true; i = 1; }
    else if (c === 43) i = 1;
    if (i >= n) throw new Error(`Fixed.fromString: invalid number "${str}"`);

    let dot = -1;
    let expPos = -1;
    let seenDigit = false;
    for (let j = i; j < n; j++) {
      c = s.charCodeAt(j);
      if (c >= 48 && c <= 57) {
        seenDigit = true;
      } else if (c === 46 && dot < 0 && expPos < 0) {
        dot = j;
      } else if ((c === 101 || c === 69) && seenDigit && expPos < 0) {
        expPos = j;
        break;
      } else {
        throw new Error(`Fixed.fromString: invalid number "${str}"`);
      }
    }
    if (!seenDigit) throw new Error(`Fixed.fromString: invalid number "${str}"`);

    const intStart = i;
    const intEnd = dot >= 0 ? dot : (expPos >= 0 ? expPos : n);
    const fracStart = dot >= 0 ? dot + 1 : intEnd;
    const fracEnd = expPos >= 0 ? expPos : n;
    const intPart = s.slice(intStart, intEnd);
    const fracPart = s.slice(fracStart, fracEnd);

    let exp10 = 0;
    if (expPos >= 0) {
      let k = expPos + 1;
      if (k >= n) throw new Error(`Fixed.fromString: invalid number "${str}"`);
      let expNeg = false;
      c = s.charCodeAt(k);
      if (c === 45) { expNeg = true; k++; }
      else if (c === 43) k++;
      if (k >= n) throw new Error(`Fixed.fromString: invalid number "${str}"`);
      let expVal = 0;
      for (; k < n; k++) {
        c = s.charCodeAt(k);
        if (c < 48 || c > 57) throw new Error(`Fixed.fromString: invalid number "${str}"`);
        expVal = expVal * 10 + (c - 48);
      }
      exp10 = expNeg ? -expVal : expVal;
    }

    let rawDigits = fracPart.length === 0 ? intPart : (intPart.length === 0 ? fracPart : intPart + fracPart);
    let z = 0;
    while (z < rawDigits.length && rawDigits.charCodeAt(z) === 48) z++;
    if (z === rawDigits.length) {
      return new Fixed(0n, bits > 0 ? bits : DEFAULT_BITS, 0);
    }
    if (z > 0) rawDigits = rawDigits.slice(z);

    const inputSig = rawDigits.length;
    const decExp = exp10 - fracPart.length;
    const mag10 = decExp + inputSig - 1; // floor(log10(|val|))

    const minSig = Math.max(inputSig, 18);
    const need = Math.ceil((minSig - mag10) * LOG2_10) + GUARD_BITS;
    const b = bits > 0 ? bits : (need <= DEFAULT_BITS ? DEFAULT_BITS : (need + 63) & ~63);

    const decInt = BigInt(rawDigits);
    let mag: bigint;
    if (decExp >= 0) {
      mag = (decInt * pow10(decExp)) << shiftBig(b);
    } else {
      mag = divRoundHalfEven(decInt << shiftBig(b), pow10(-decExp));
    }

    return new Fixed(neg ? -mag : mag, b, inputSig);
  }

  /** Exact 106-bit conversion from a `Double` (`{ hi, lo }`) without string round-trips. */
  static fromDouble(d: any, bits?: int): Fixed {
    let b: int;
    if (bits !== undefined) {
      b = bits;
    } else {
      const bHi = minBitsForFloat64(d.hi);
      const bLo = d.lo !== 0 ? minBitsForFloat64(d.lo) : DEFAULT_BITS;
      b = Math.max(128, bHi, bLo);
    }
    const bn = f64ToFixedBigInt(d.hi, b) + f64ToFixedBigInt(d.lo, b);
    return new Fixed(bn, b, 0);
  }

  /** Exact 159-bit conversion from a `Triple` (`{ x0, x1, x2 }`) without string round-trips. */
  static fromTriple(t: any, bits?: int): Fixed {
    let b: int;
    if (bits !== undefined) {
      b = bits;
    } else {
      b = Math.max(
        192,
        minBitsForFloat64(t.x0),
        t.x1 !== 0 ? minBitsForFloat64(t.x1) : DEFAULT_BITS,
        t.x2 !== 0 ? minBitsForFloat64(t.x2) : DEFAULT_BITS,
      );
    }
    const bn = f64ToFixedBigInt(t.x0, b)
      + f64ToFixedBigInt(t.x1, b)
      + f64ToFixedBigInt(t.x2, b);
    return new Fixed(bn, b, 0);
  }

  /** Exact 212-bit conversion from a `Quad` (`{ x0, x1, x2, x3 }`) without string round-trips. */
  static fromQuad(q: any, bits?: int): Fixed {
    let b: int;
    if (bits !== undefined) {
      b = bits;
    } else {
      b = Math.max(
        256,
        minBitsForFloat64(q.x0),
        q.x1 !== 0 ? minBitsForFloat64(q.x1) : DEFAULT_BITS,
        q.x2 !== 0 ? minBitsForFloat64(q.x2) : DEFAULT_BITS,
        q.x3 !== 0 ? minBitsForFloat64(q.x3) : DEFAULT_BITS,
      );
    }
    const bn = f64ToFixedBigInt(q.x0, b)
      + f64ToFixedBigInt(q.x1, b)
      + f64ToFixedBigInt(q.x2, b)
      + f64ToFixedBigInt(q.x3, b);
    return new Fixed(bn, b, 0);
  }

  /** Coerce `bigint | Quad | Triple | Double | Fixed | number | string` into a `Fixed`. */
  static from(v: any): Fixed {
    if (typeof v === 'number') return Fixed.fromNumber(v);
    if (typeof v === 'string') return Fixed.fromString(v);
    if (typeof v === 'bigint') return Fixed.fromBigInt(v);
    if (v instanceof Fixed) return Fixed.clone(v);
    if (v && typeof v.x0 === 'number' && typeof v.x1 === 'number' && typeof v.x2 === 'number' && typeof v.x3 === 'number') {
      return Fixed.fromQuad(v);
    }
    if (v && typeof v.x0 === 'number' && typeof v.x1 === 'number' && typeof v.x2 === 'number') {
      return Fixed.fromTriple(v);
    }
    if (v && typeof v.hi === 'number' && typeof v.lo === 'number') {
      return Fixed.fromDouble(v);
    }
    if (v && typeof v.x === 'number' && typeof v.hi !== 'number' && typeof v.x0 !== 'number' && typeof v.bn !== 'bigint') {
      return Fixed.fromNumber(v.x);
    }
    if (v && typeof v.bn === 'bigint' && typeof v.bits === 'number') {
      return Fixed.fromBigIntFixed(v.bn, v.bits, v.sig || 0);
    }
    return Fixed.fromString(String(v));
  }

  // ---- Constants ----------------------------------------------------------

  static get Zero(): Fixed { return new Fixed(0n, DEFAULT_BITS, 0); }
  static get One(): Fixed { return new Fixed(1n << 64n, DEFAULT_BITS, 1); }

  // ---- Conversions & deep-zoom utilities ----------------------------------

  /** Fast IEEE-754 float64 value. */
  toNumber(): float {
    return binToNumber(this.bn, this.bits);
  }

  /** Rescaled signed fixed-point `BigInt` (`roundHalfEven(this * 2^targetBits)`). */
  toBigIntFixed(targetBits: int): bigint {
    const diff = targetBits - this.bits;
    if (diff === 0) return this.bn;
    if (diff > 0) return this.bn << shiftBig(diff);
    return shiftRightRoundHalfEven(this.bn, -diff);
  }

  /** Exact 106-bit `{ hi, lo }` pair (compatible with `Double.fromParts` / `Double.fromFixed`). */
  toDouble(): DoubleLike {
    const hi = binToNumber(this.bn, this.bits);
    if (hi === 0 || !Number.isFinite(hi)) return { hi, lo: 0 };
    const rem = this.bn - f64ToFixedBigInt(hi, this.bits);
    const lo = binToNumber(rem, this.bits);
    return { hi, lo };
  }

  /** Exact 159-bit `{ x0, x1, x2 }` triple (compatible with `Triple.fromParts` / `Triple.fromFixed`). */
  toTriple(): TripleLike {
    const x0 = binToNumber(this.bn, this.bits);
    if (x0 === 0 || !Number.isFinite(x0)) return { x0, x1: 0, x2: 0 };
    let rem = this.bn - f64ToFixedBigInt(x0, this.bits);
    const x1 = binToNumber(rem, this.bits);
    if (x1 === 0 || !Number.isFinite(x1)) return { x0, x1, x2: 0 };
    rem -= f64ToFixedBigInt(x1, this.bits);
    const x2 = binToNumber(rem, this.bits);
    return { x0, x1, x2 };
  }

  /** Exact 212-bit `{ x0, x1, x2, x3 }` quad (compatible with `Quad.fromParts` / `Quad.fromFixed`). */
  toQuad(): QuadLike {
    const x0 = binToNumber(this.bn, this.bits);
    if (x0 === 0 || !Number.isFinite(x0)) return { x0, x1: 0, x2: 0, x3: 0 };
    let rem = this.bn - f64ToFixedBigInt(x0, this.bits);
    const x1 = binToNumber(rem, this.bits);
    if (x1 === 0 || !Number.isFinite(x1)) return { x0, x1, x2: 0, x3: 0 };
    rem -= f64ToFixedBigInt(x1, this.bits);
    const x2 = binToNumber(rem, this.bits);
    if (x2 === 0 || !Number.isFinite(x2)) return { x0, x1, x2, x3: 0 };
    rem -= f64ToFixedBigInt(x2, this.bits);
    const x3 = binToNumber(rem, this.bits);
    return { x0, x1, x2, x3 };
  }

  /**
   * Binary floating decomposition `{ m, e }` with `|m| in [0.5, 1)` and
   * `this ~= m * 2^e`. Works down to `1e-10000+` where float64 flushes to 0.
   */
  frexp(out: FrexpParts): FrexpParts {
    if (this.bn === 0n) {
      out.m = 0;
      out.e = 0;
      return out;
    }
    const neg = this.bn < 0n;
    const mag = neg ? -this.bn : this.bn;
    const bl = bitLength(mag);
    const shift = bl - 54;
    let m: float;
    if (shift > 0) {
      m = Number(mag >> shiftBig(shift)) / TWO_54;
    } else if (shift < 0) {
      m = Number(mag) / (2 ** bl);
    } else {
      m = Number(mag) / TWO_54;
    }
    let e = bl - this.bits;
    if (m >= 1) {
      m *= 0.5;
      e += 1;
    }
    out.m = neg ? -m : m;
    out.e = e;
    return out;
  }

  /** `log10(|this|)` in O(1) via `frexp()` (works at arbitrary depth). */
  log10Abs(): float {
    if (this.bn === 0n) return -Infinity;
    this.frexp(_frexpTmp);
    return (Math.log2(Math.abs(_frexpTmp.m)) + _frexpTmp.e) * LOG10_2;
  }

  /** `-log10(|this|)` snapped to nearest integer within `1e-9` (null if zero). */
  negLog10Abs(): float | null {
    if (this.bn === 0n) return null;
    const v = -this.log10Abs();
    const nearest = Math.round(v);
    return Math.abs(v - nearest) < 1e-9 ? nearest : v;
  }

  /** Format as decimal string (switches to scientific outside `10^-300..10^300`). */
  toString(digits?: int): string {
    if (this.bn === 0n) return '0';
    const sig = digits !== undefined
      ? digits
      : (this.sig > 0 ? this.sig : Fixed.digitsForBits(this.bits));
    return formatFixed(this.bn, this.bits, sig, false, digits !== undefined);
  }

  /** Format in scientific notation with `digits` significant digits. */
  toScientific(digits?: int): string {
    if (this.bn === 0n) return '0';
    const sig = digits !== undefined
      ? digits
      : (this.sig > 0 ? this.sig : Fixed.digitsForBits(this.bits));
    return formatFixed(this.bn, this.bits, sig, true, digits !== undefined);
  }

  /** Format in exponential notation (`precision` digits after the leading digit). */
  toExponential(precision?: int): string {
    return this.toScientific(precision !== undefined ? precision + 1 : undefined);
  }

  /**
   * Exact `(a - b) / (scaleM * 2^scaleE)` as float64 without intermediate
   * underflow even when `|a - b| ~ 1e-1000`.
   */
  static deltaDivScale(a: Fixed, b: Fixed, scaleM: float, scaleE: int): float {
    let diffBn: bigint;
    let diffBits: int;
    if (a.bits === b.bits) {
      diffBn = a.bn - b.bn;
      diffBits = a.bits;
    } else if (a.bits > b.bits) {
      diffBn = a.bn - (b.bn << shiftBig(a.bits - b.bits));
      diffBits = a.bits;
    } else {
      diffBn = (a.bn << shiftBig(b.bits - a.bits)) - b.bn;
      diffBits = b.bits;
    }
    if (diffBn === 0n) return 0;
    const neg = diffBn < 0n;
    const mag = neg ? -diffBn : diffBn;
    const bl = bitLength(mag);
    const shift = bl - 54;
    let dm: float;
    if (shift > 0) {
      dm = Number(mag >> shiftBig(shift)) / TWO_54;
    } else if (shift < 0) {
      dm = Number(mag) / (2 ** bl);
    } else {
      dm = Number(mag) / TWO_54;
    }
    let de = bl - diffBits;
    if (dm >= 1) {
      dm *= 0.5;
      de += 1;
    }
    const q = (neg ? -dm : dm) / scaleM;
    return ldexp(q, de - scaleE);
  }

  // ---- Static arithmetic (required `out`, return void) --------------------

  static isZero(X: Fixed): boolean {
    return X.bn === 0n;
  }

  static abs(X: Fixed, out: Fixed): void {
    out.bn = X.bn < 0n ? -X.bn : X.bn;
    if (out.bits !== X.bits) { out.bits = X.bits; out.sh = X.sh; }
    out.sig = X.sig;
  }

  static sign(X: Fixed): int {
    return X.bn < 0n ? -1 : (X.bn > 0n ? 1 : 0);
  }

  static max(X: Fixed, Y: Fixed, out: Fixed): void {
    const src = Fixed.cmp(X, Y) >= 0 ? X : Y;
    if (out !== src) out.copy(src);
  }

  static min(X: Fixed, Y: Fixed, out: Fixed): void {
    const src = Fixed.cmp(X, Y) <= 0 ? X : Y;
    if (out !== src) out.copy(src);
  }

  static neg(X: Fixed, out: Fixed): void {
    out.bn = -X.bn;
    if (out.bits !== X.bits) { out.bits = X.bits; out.sh = X.sh; }
    out.sig = X.sig;
  }

  static add(X: Fixed, Y: Fixed, out: Fixed): void {
    const xBits = X.bits;
    const yBits = Y.bits;
    if (xBits === yBits) {
      out.bn = X.bn + Y.bn;
      if (out.bits !== xBits) { out.bits = xBits; out.sh = X.sh; }
    } else if (xBits > yBits) {
      out.bn = X.bn + (Y.bn << shiftBig(xBits - yBits));
      if (out.bits !== xBits) { out.bits = xBits; out.sh = X.sh; }
    } else {
      out.bn = (X.bn << shiftBig(yBits - xBits)) + Y.bn;
      if (out.bits !== yBits) { out.bits = yBits; out.sh = Y.sh; }
    }
    out.sig = 0;
  }

  static sub(X: Fixed, Y: Fixed, out: Fixed): void {
    const xBits = X.bits;
    const yBits = Y.bits;
    if (xBits === yBits) {
      out.bn = X.bn - Y.bn;
      if (out.bits !== xBits) { out.bits = xBits; out.sh = X.sh; }
    } else if (xBits > yBits) {
      out.bn = X.bn - (Y.bn << shiftBig(xBits - yBits));
      if (out.bits !== xBits) { out.bits = xBits; out.sh = X.sh; }
    } else {
      out.bn = (X.bn << shiftBig(yBits - xBits)) - Y.bn;
      if (out.bits !== yBits) { out.bits = yBits; out.sh = Y.sh; }
    }
    out.sig = 0;
  }

  static mul(X: Fixed, Y: Fixed, out: Fixed): void {
    out.bn = (X.bn * Y.bn) >> Y.sh;
    if (out.bits !== X.bits) { out.bits = X.bits; out.sh = X.sh; }
    out.sig = 0;
  }

  static div(X: Fixed, Y: Fixed, out: Fixed): void {
    const yBn = Y.bn;
    if (yBn === 0n) throw new RangeError('Fixed.div: division by zero');
    out.bn = (X.bn << Y.sh) / yBn;
    if (out.bits !== X.bits) { out.bits = X.bits; out.sh = X.sh; }
    out.sig = 0;
  }

  static addNumber(X: Fixed, f: float, out: Fixed): void {
    const bits = X.bits;
    out.bn = f !== 0 ? X.bn + f64ToFixedBigInt(f, bits) : X.bn;
    if (out.bits !== bits) { out.bits = bits; out.sh = X.sh; }
    out.sig = 0;
  }

  static subNumber(X: Fixed, f: float, out: Fixed): void {
    const bits = X.bits;
    out.bn = f !== 0 ? X.bn - f64ToFixedBigInt(f, bits) : X.bn;
    if (out.bits !== bits) { out.bits = bits; out.sh = X.sh; }
    out.sig = 0;
  }

  static mulNumber(X: Fixed, f: float, out: Fixed): void {
    const xBn = X.bn, bits = X.bits;
    if (f === 0 || xBn === 0n) {
      out.bn = 0n;
    } else if (f === 1) {
      out.bn = xBn;
    } else if (f === -1) {
      out.bn = -xBn;
    } else if (f === 2) {
      out.bn = xBn << 1n;
    } else if (f === 0.5) {
      out.bn = xBn >> 1n;
    } else {
      _f64Buf[0] = f;
      const lo = _u32Buf[0];
      const hi = _u32Buf[1];
      const neg = (hi >>> 31) !== 0;
      const expBits = (hi >>> 20) & 0x7ff;
      const mantHi = hi & 0xfffff;
      const mant = expBits === 0
        ? (BigInt(mantHi) << 32n) | BigInt(lo)
        : (BigInt(mantHi | 0x100000) << 32n) | BigInt(lo);
      const exp = expBits === 0 ? -1074 : expBits - 1075;
      const prod = xBn * (neg ? -mant : mant);
      out.bn = exp >= 0 ? prod << shiftBig(exp) : prod >> shiftBig(-exp);
    }
    if (out.bits !== bits) { out.bits = bits; out.sh = X.sh; }
    out.sig = 0;
  }

  static divNumber(X: Fixed, f: float, out: Fixed): void {
    if (f === 0) throw new RangeError('Fixed.divNumber: division by zero');
    const xBn = X.bn, bits = X.bits;
    if (xBn === 0n || f === 1) {
      out.bn = xBn;
    } else if (f === -1) {
      out.bn = -xBn;
    } else if (f === 2) {
      out.bn = xBn >> 1n;
    } else {
      const yBits = minBitsForFloat64(f);
      const yBn = f64ToFixedBigInt(f, yBits);
      out.bn = divRoundHalfEven(xBn << shiftBig(yBits), yBn);
    }
    if (out.bits !== bits) { out.bits = bits; out.sh = X.sh; }
    out.sig = 0;
  }

  static sqr(X: Fixed, out: Fixed): void {
    const xBn = X.bn;
    out.bn = (xBn * xBn) >> X.sh;
    if (out.bits !== X.bits) { out.bits = X.bits; out.sh = X.sh; }
    out.sig = 0;
  }

  static inv(X: Fixed, out: Fixed): void {
    if (X.bn === 0n) throw new RangeError('Fixed.inv: division by zero');
    const xBn = X.bn, bits = X.bits;
    out.bn = divRoundHalfEven(1n << shiftBig(bits << 1), xBn);
    if (out.bits !== bits) { out.bits = bits; out.sh = X.sh; }
    out.sig = 0;
  }

  static sqrt(X: Fixed, out: Fixed): void {
    if (X.bn < 0n) throw new RangeError('Fixed.sqrt: negative input');
    const xBn = X.bn;
    out.bn = xBn === 0n ? 0n : isqrt(xBn << X.sh);
    if (out.bits !== X.bits) { out.bits = X.bits; out.sh = X.sh; }
    out.sig = 0;
  }

  /**
   * Fused Mandelbrot step using cached squares and product:
   *   `x = xx - yy + cx`, `y = 2*xy + cy`,
   *   `xx = x^2`, `yy = y^2`, `xy = x*y`.
   * Assumes all arguments share `x.bits` (hot orbit path).
   */
  static csqrAdd(x: Fixed, y: Fixed, xx: Fixed, yy: Fixed, xy: Fixed, cx: Fixed, cy: Fixed): void {
    const s = x.sh;
    const u = xx.bn - yy.bn + cx.bn;
    const uv = xy.bn;
    const v = uv + uv + cy.bn;
    x.bn = u;
    y.bn = v;
    xx.bn = (u * u) >> s;
    yy.bn = (v * v) >> s;
    xy.bn = (u * v) >> s;
  }

  // ---- Floating-style significant-digit ops ----

  /** Round `X` to `digits` significant decimal digits (fast binary mantissa trim). */
  static roundToDigits(X: Fixed, digits?: int): Fixed {
    const d = digits !== undefined ? digits : (X.sig > 0 ? X.sig : Fixed.digitsForBits(X.bits));
    return makeRounded(X.bn, X.bits, d);
  }

  /** Exact decimal significant-digit rounding (canonical for cache keys & URLs). */
  static trimToDigits(X: Fixed, digits: int): Fixed {
    const d = Math.max(2, digits | 0);
    if (X.bn === 0n) return new Fixed(0n, DEFAULT_BITS, d);
    return Fixed.fromString(formatFixed(X.bn, X.bits, d, false));
  }

  // ---- Static comparisons (exact mirror of Double) ------------------------

  static cmp(X: Fixed, Y: Fixed): int {
    if (X.bits === Y.bits) {
      return X.bn < Y.bn ? -1 : X.bn > Y.bn ? 1 : 0;
    }
    if (X.bits > Y.bits) {
      const yb = Y.bn << shiftBig(X.bits - Y.bits);
      return X.bn < yb ? -1 : X.bn > yb ? 1 : 0;
    }
    const xb = X.bn << shiftBig(Y.bits - X.bits);
    return xb < Y.bn ? -1 : xb > Y.bn ? 1 : 0;
  }

  static eq(X: Fixed, Y: Fixed): boolean { return Fixed.cmp(X, Y) === 0; }
  static ne(X: Fixed, Y: Fixed): boolean { return Fixed.cmp(X, Y) !== 0; }
  static gt(X: Fixed, Y: Fixed): boolean { return Fixed.cmp(X, Y) > 0; }
  static lt(X: Fixed, Y: Fixed): boolean { return Fixed.cmp(X, Y) < 0; }
  static ge(X: Fixed, Y: Fixed): boolean { return Fixed.cmp(X, Y) >= 0; }
  static le(X: Fixed, Y: Fixed): boolean { return Fixed.cmp(X, Y) <= 0; }

  // ---- Instance methods (mutate `this` and return `this`) -----------------

  isZero(): boolean { return this.bn === 0n; }
  add(y: Fixed): this {
    if (!(y instanceof Fixed) || y.bits !== this.bits) mixedBackends('add');
    this.bn += y.bn;
    this.sig = 0;
    return this;
  }
  sub(y: Fixed): this {
    if (!(y instanceof Fixed) || y.bits !== this.bits) mixedBackends('sub');
    this.bn -= y.bn;
    this.sig = 0;
    return this;
  }
  mul(y: Fixed): this {
    if (!(y instanceof Fixed) || y.bits !== this.bits) mixedBackends('mul');
    this.bn = (this.bn * y.bn) >> this.sh;
    this.sig = 0;
    return this;
  }
  div(y: Fixed): this {
    if (!(y instanceof Fixed) || y.bits !== this.bits) mixedBackends('div');
    const yBn = y.bn;
    if (yBn === 0n) throw new RangeError('Fixed.div: division by zero');
    this.bn = (this.bn << this.sh) / yBn;
    this.sig = 0;
    return this;
  }
  addFrom(v: any): this { Fixed.add(this, Fixed.from(v), this); return this; }
  subFrom(v: any): this { Fixed.sub(this, Fixed.from(v), this); return this; }
  mulFrom(v: any): this { Fixed.mul(this, Fixed.from(v), this); return this; }
  divFrom(v: any): this { Fixed.div(this, Fixed.from(v), this); return this; }
  addNumber(f: float): this { Fixed.addNumber(this, f, this); return this; }
  subNumber(f: float): this { Fixed.subNumber(this, f, this); return this; }
  mulNumber(f: float): this { Fixed.mulNumber(this, f, this); return this; }
  divNumber(f: float): this { Fixed.divNumber(this, f, this); return this; }
  abs(): this { if (this.bn < 0n) this.bn = -this.bn; return this; }
  sign(): int { return this.bn < 0n ? -1 : (this.bn > 0n ? 1 : 0); }
  max(y: Fixed): this {
    if (!(y instanceof Fixed) || y.bits !== this.bits) mixedBackends('max');
    if (y.bn > this.bn) { this.bn = y.bn; this.sig = y.sig; }
    return this;
  }
  min(y: Fixed): this {
    if (!(y instanceof Fixed) || y.bits !== this.bits) mixedBackends('min');
    if (y.bn < this.bn) { this.bn = y.bn; this.sig = y.sig; }
    return this;
  }
  neg(): this { this.bn = -this.bn; return this; }
  inv(): this { Fixed.inv(this, this); return this; }
  sqr(): this { const b = this.bn; this.bn = (b * b) >> this.sh; this.sig = 0; return this; }
  sqrt(): this { Fixed.sqrt(this, this); return this; }

  cmp(y: Fixed): int {
    if (!(y instanceof Fixed) || y.bits !== this.bits) mixedBackends('cmp');
    return this.bn < y.bn ? -1 : this.bn > y.bn ? 1 : 0;
  }
  eq(y: Fixed): boolean { return Fixed.eq(this, y); }
  ne(y: Fixed): boolean { return Fixed.ne(this, y); }
  gt(y: Fixed): boolean { return Fixed.gt(this, y); }
  lt(y: Fixed): boolean { return Fixed.lt(this, y); }
  ge(y: Fixed): boolean { return Fixed.ge(this, y); }
  le(y: Fixed): boolean { return Fixed.le(this, y); }
}

export default Fixed;
