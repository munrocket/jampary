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

function shiftBig(n: int): bigint {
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

// Memoized powers of 10n (populated on demand via binary exponentiation).
const _pow10Cache = new Map<int, bigint>([
  [0, 1n],
  [1, 10n],
  [2, 100n],
  [4, 10000n],
  [8, 100000000n],
  [16, 10000000000000000n],
]);

export function pow10(n: int): bigint {
  if (n <= 0) return 1n;
  let v = _pow10Cache.get(n);
  if (v !== undefined) return v;
  const half = pow10(n >>> 1);
  v = (n & 1) ? half * half * 10n : half * half;
  if (_pow10Cache.size < 2048) _pow10Cache.set(n, v);
  return v;
}

interface InvPow10Entry {
  invR: bigint;
  shift: int;
  mask: bigint;
  half: bigint;
}

const _invPow10Cache = new Map<int, InvPow10Entry>();

function invPow10(fracDigits: int, bits: int): InvPow10Entry {
  const key = bits * 65536 + fracDigits;
  let hit = _invPow10Cache.get(key);
  if (hit !== undefined) return hit;
  const bk = Math.ceil(fracDigits * LOG2_10);
  const shift = bk + 64;
  const invR = (1n << shiftBig(bits + shift)) / pow10(fracDigits);
  hit = {
    invR,
    shift,
    mask: (1n << shiftBig(shift)) - 1n,
    half: 1n << shiftBig(shift - 1),
  };
  if (_invPow10Cache.size >= 2048) {
    const first = _invPow10Cache.keys().next().value;
    if (first !== undefined) _invPow10Cache.delete(first);
  }
  _invPow10Cache.set(key, hit);
  return hit;
}

function mulInvPow10(decInt: bigint, fracDigits: int, bits: int): bigint {
  const { invR, shift, mask, half } = invPow10(fracDigits, bits);
  const prod = decInt * invR;
  let mag = prod >> shiftBig(shift);
  const rem = prod & mask;
  if (rem > half || (rem === half && (mag & 1n) === 1n)) mag += 1n;
  return mag;
}

const PLAIN_DECIMAL = /^[+-]?(?:\d+\.?\d*|\.\d+)$/;
const SCI_DECIMAL = /^[+-]?(?:\d+\.?\d*|\.\d+)[eE][+-]?\d+$/;

/** Fast decimal parse (`-12.34`, `.5`, `5.`, `1.25e-3`); `null` if invalid. */
function tryParseFixedPlain(s: string, bits: int): Fixed | null {
  const plain = PLAIN_DECIMAL.test(s);
  if (!plain && !SCI_DECIMAL.test(s)) return null;
  const n = s.length;
  let i = 0;
  const c0 = s.charCodeAt(0);
  const neg = c0 === 45;
  if (neg || c0 === 43) i = 1;
  let expPos = -1;
  if (!plain) {
    expPos = s.indexOf('e', i);
    if (expPos < 0) expPos = s.indexOf('E', i);
  }
  const bodyEnd = expPos >= 0 ? expPos : n;
  const dot = s.indexOf('.', i);
  const intStart = i;
  const intEnd = dot < 0 || dot > bodyEnd ? bodyEnd : dot;
  const fracStart = dot < 0 || dot > bodyEnd ? bodyEnd : dot + 1;
  const fracLen = bodyEnd - fracStart;
  const intLen = intEnd - intStart;
  let p = intStart;
  while (p < intEnd && s.charCodeAt(p) === 48) p++;
  let raw: string;
  if (p < intEnd) {
    raw = fracStart < bodyEnd ? s.slice(p, intEnd) + s.slice(fracStart, bodyEnd) : s.slice(p, intEnd);
  } else {
    let q = fracStart;
    while (q < bodyEnd && s.charCodeAt(q) === 48) q++;
    if (q >= bodyEnd) return new Fixed(0n, bits > 0 ? bits : DEFAULT_BITS, 0);
    raw = s.slice(q, bodyEnd);
  }

  let exp10 = 0;
  if (expPos >= 0) {
    let k = expPos + 1;
    let expNeg = false;
    const ec = s.charCodeAt(k);
    if (ec === 45) { expNeg = true; k++; }
    else if (ec === 43) k++;
    for (; k < n; k++) exp10 = exp10 * 10 + (s.charCodeAt(k) - 48);
    if (expNeg) exp10 = -exp10;
  }

  const inputSig = raw.length;
  const decExp = exp10 - fracLen;
  const mag10 = decExp + inputSig - 1;
  const minSig = Math.max(inputSig, 18);
  const need = Math.ceil((minSig - mag10) * LOG2_10) + GUARD_BITS;
  const b = bits > 0 ? bits : (need <= DEFAULT_BITS ? DEFAULT_BITS : (need + 63) & ~63);
  const decInt = BigInt(raw);
  let mag: bigint;
  if (decExp >= 0) {
    mag = (decExp === 0 ? decInt : decInt * pow10(decExp)) << shiftBig(b);
  } else if (expPos < 0 && bits > 0 && intLen <= 9) {
    mag = mulInvPow10(decInt, -decExp, b);
  } else {
    mag = divRoundHalfEven(decInt << shiftBig(b), pow10(-decExp));
  }
  return new Fixed(neg ? -mag : mag, b, inputSig);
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

function computeScaledDigits(mag: bigint, bits: int, d: int, e10: int): bigint {
  const p = d - 1 - e10;
  if (p >= 0) return shiftRightRoundHalfEven(mag * pow10(p), bits);
  return divRoundHalfEven(mag, pow10(-p) << shiftBig(bits));
}

function finishFormat(neg: boolean, exp10: int, scaled: bigint, d: int, forceScientific: boolean, keepTrailingZeros: boolean): string {
  let rawDigits = scaled.toString();
  if (keepTrailingZeros && rawDigits.length < d) rawDigits += '0'.repeat(d - rawDigits.length);
  else if (!keepTrailingZeros) rawDigits = rawDigits.replace(/0+$/, '') || '0';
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

/** Format `bn * 2^-bits` to decimal or scientific string with `sig` significant digits. */
export function formatFixed(bn: bigint, bits: int, sig: int, forceScientific: boolean, keepTrailingZeros: boolean = false): string {
  if (bn === 0n) return '0';
  const neg = bn < 0n;
  const mag = neg ? -bn : bn;
  const d = Math.max(1, sig | 0);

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
  sig: int;

  /** Monomorphic constructor: `value = bn * 2^-bits`. */
  constructor(bn: bigint = 0n, bits: int = DEFAULT_BITS, sig: int = 0) {
    this.bn = bn;
    this.bits = bits;
    this.sig = sig;
  }

  /** Mutate this Fixed in place (zero allocation). */
  set(bn: bigint, bits: int = this.bits, sig: int = 0): Fixed {
    this.bn = bn;
    this.bits = bits;
    this.sig = sig;
    return this;
  }

  /** Copy value from another Fixed in place (zero allocation). */
  copy(X: Fixed): Fixed {
    this.bn = X.bn;
    this.bits = X.bits;
    this.sig = X.sig;
    return this;
  }

  /** Rescale this Fixed in place to `targetBits` fractional bits (round-half-even when shrinking). */
  rescale(targetBits: int): Fixed {
    const diff = targetBits - this.bits;
    if (diff > 0) {
      this.bn = this.bn << shiftBig(diff);
      this.bits = targetBits;
    } else if (diff < 0) {
      this.bn = shiftRightRoundHalfEven(this.bn, -diff);
      this.bits = targetBits;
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
    const fast = tryParseFixedPlain(s, bits);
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
    } else if (expPos < 0 && bits > 0 && intPart.length <= 9) {
      mag = mulInvPow10(decInt, -decExp, b);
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
    out.bits = X.bits;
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
    out.bits = X.bits;
    out.sig = X.sig;
  }

  static add(X: Fixed, Y: Fixed, out: Fixed): void {
    const xBn = X.bn, xBits = X.bits;
    const yBn = Y.bn, yBits = Y.bits;
    if (xBits === yBits) {
      out.bn = xBn + yBn;
      out.bits = xBits;
    } else if (xBits > yBits) {
      out.bn = xBn + (yBn << shiftBig(xBits - yBits));
      out.bits = xBits;
    } else {
      out.bn = (xBn << shiftBig(yBits - xBits)) + yBn;
      out.bits = yBits;
    }
    out.sig = 0;
  }

  static sub(X: Fixed, Y: Fixed, out: Fixed): void {
    const xBn = X.bn, xBits = X.bits;
    const yBn = Y.bn, yBits = Y.bits;
    if (xBits === yBits) {
      out.bn = xBn - yBn;
      out.bits = xBits;
    } else if (xBits > yBits) {
      out.bn = xBn - (yBn << shiftBig(xBits - yBits));
      out.bits = xBits;
    } else {
      out.bn = (xBn << shiftBig(yBits - xBits)) - yBn;
      out.bits = yBits;
    }
    out.sig = 0;
  }

  static mul(X: Fixed, Y: Fixed, out: Fixed): void {
    const xBn = X.bn, xBits = X.bits;
    const yBn = Y.bn, yBits = Y.bits;
    out.bn = (xBn * yBn) >> shiftBig(yBits);
    out.bits = xBits;
    out.sig = 0;
  }

  static div(X: Fixed, Y: Fixed, out: Fixed): void {
    if (Y.bn === 0n) throw new RangeError('Fixed.div: division by zero');
    const xBn = X.bn, xBits = X.bits;
    const yBn = Y.bn, yBits = Y.bits;
    out.bn = (xBn << shiftBig(yBits)) / yBn;
    out.bits = xBits;
    out.sig = 0;
  }

  static addNumber(X: Fixed, f: float, out: Fixed): void {
    const bits = X.bits;
    out.bn = f !== 0 ? X.bn + f64ToFixedBigInt(f, bits) : X.bn;
    out.bits = bits;
    out.sig = 0;
  }

  static subNumber(X: Fixed, f: float, out: Fixed): void {
    const bits = X.bits;
    out.bn = f !== 0 ? X.bn - f64ToFixedBigInt(f, bits) : X.bn;
    out.bits = bits;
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
    out.bits = bits;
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
    out.bits = bits;
    out.sig = 0;
  }

  static sqr(X: Fixed, out: Fixed): void {
    const xBn = X.bn, bits = X.bits;
    out.bn = (xBn * xBn) >> shiftBig(bits);
    out.bits = bits;
    out.sig = 0;
  }

  static inv(X: Fixed, out: Fixed): void {
    if (X.bn === 0n) throw new RangeError('Fixed.inv: division by zero');
    const xBn = X.bn, bits = X.bits;
    out.bn = divRoundHalfEven(1n << shiftBig(bits << 1), xBn);
    out.bits = bits;
    out.sig = 0;
  }

  static sqrt(X: Fixed, out: Fixed): void {
    if (X.bn < 0n) throw new RangeError('Fixed.sqrt: negative input');
    const xBn = X.bn, bits = X.bits;
    out.bn = xBn === 0n ? 0n : isqrt(xBn << shiftBig(bits));
    out.bits = bits;
    out.sig = 0;
  }

  static exp(X: Fixed, out: Fixed): void {
    const xBn = X.bn, bits = X.bits;
    out.bn = fixedExpBn(xBn, bits);
    out.bits = bits;
    out.sig = 0;
  }

  static log(X: Fixed, out: Fixed): void {
    const xBn = X.bn, bits = X.bits;
    out.bn = fixedLogBn(xBn, bits);
    out.bits = bits;
    out.sig = 0;
  }

  static sin(X: Fixed, out: Fixed): void {
    const xBn = X.bn, bits = X.bits;
    out.bn = fixedTrigBn(xBn, bits, false);
    out.bits = bits;
    out.sig = 0;
  }

  static cos(X: Fixed, out: Fixed): void {
    const xBn = X.bn, bits = X.bits;
    out.bn = fixedTrigBn(xBn, bits, true);
    out.bits = bits;
    out.sig = 0;
  }

  static pow(X: Fixed, Y: Fixed, out: Fixed): void {
    const outBits = X.bits;
    const bits = Math.max(X.bits, Y.bits);
    const xBn = X.bits === bits ? X.bn : (X.bn << shiftBig(bits - X.bits));
    const yBn = Y.bits === bits ? Y.bn : (Y.bn << shiftBig(bits - Y.bits));
    if (yBn === 0n) {
      out.bn = 1n << shiftBig(outBits);
      out.bits = outBits;
      out.sig = 0;
      return;
    }
    if (xBn === 0n) {
      if (yBn < 0n) throw new RangeError('Fixed.pow: division by zero');
      out.bn = 0n;
      out.bits = outBits;
      out.sig = 0;
      return;
    }
    // Exact integer exponent fast path (binary powering)
    const mask = (1n << shiftBig(bits)) - 1n;
    if ((yBn & mask) === 0n) {
      const nBig = yBn >> shiftBig(bits);
      if (nBig >= -9007199254740991n && nBig <= 9007199254740991n) {
        const work = bits + 64;
        const sw = shiftBig(work);
        let n = Number(nBig);
        const negExp = n < 0;
        if (negExp) n = -n;
        let base = xBn << 64n;
        let res = 1n << sw;
        while (n > 0) {
          if (n & 1) res = (res * base) >> sw;
          n = Math.floor(n / 2);
          if (n > 0) base = (base * base) >> sw;
        }
        if (negExp) res = divRoundHalfEven(1n << shiftBig(work << 1), res);
        out.bn = shiftRightRoundHalfEven(res, work - outBits);
        out.bits = outBits;
        out.sig = 0;
        return;
      }
    }
    if (xBn < 0n) throw new RangeError('Fixed.pow: negative base with non-integer exponent');
    const work = bits + 64;
    const lg = fixedLogBn(xBn << 64n, work);
    const prod = ((yBn << 64n) * lg) >> shiftBig(work);
    const res = fixedExpBn(prod, work);
    out.bn = shiftRightRoundHalfEven(res, work - outBits);
    out.bits = outBits;
    out.sig = 0;
  }

  /**
   * Fused Mandelbrot step `(zx, zy) = (zx + i*zy)^2 + (cx + i*cy)` in place.
   * Uses the 2-multiplication Karatsuba identity:
   *   `zx^2 - zy^2 = (zx - zy) * (zx + zy)`
   *   `2 * zx * zy = (zx * zy) >> (B - 1)`
   * Assumes `zx`, `zy`, `cx`, `cy` share `zx.bits` (hot orbit path).
   */
  static csqrAdd(zx: Fixed, zy: Fixed, cx: Fixed, cy: Fixed): void {
    const bits = zx.bits;
    const s = shiftBig(bits);
    const rx = zx.bn;
    const ry = zy.bn;
    zx.bn = (((rx - ry) * (rx + ry)) >> s) + cx.bn;
    if (bits > 0) {
      zy.bn = ((rx * ry) >> shiftBig(bits - 1)) + cy.bn;
    } else {
      const xy = (rx * ry) >> s;
      zy.bn = xy + xy + cy.bn;
    }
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
  add(y: Fixed): this { Fixed.add(this, y, this); return this; }
  sub(y: Fixed): this { Fixed.sub(this, y, this); return this; }
  mul(y: Fixed): this { Fixed.mul(this, y, this); return this; }
  div(y: Fixed): this { Fixed.div(this, y, this); return this; }
  addFrom(v: any): this { Fixed.add(this, Fixed.from(v), this); return this; }
  subFrom(v: any): this { Fixed.sub(this, Fixed.from(v), this); return this; }
  mulFrom(v: any): this { Fixed.mul(this, Fixed.from(v), this); return this; }
  divFrom(v: any): this { Fixed.div(this, Fixed.from(v), this); return this; }
  addNumber(f: float): this { Fixed.addNumber(this, f, this); return this; }
  subNumber(f: float): this { Fixed.subNumber(this, f, this); return this; }
  mulNumber(f: float): this { Fixed.mulNumber(this, f, this); return this; }
  divNumber(f: float): this { Fixed.divNumber(this, f, this); return this; }
  abs(): this { Fixed.abs(this, this); return this; }
  sign(): int { return Fixed.sign(this); }
  max(y: Fixed): this { Fixed.max(this, y, this); return this; }
  min(y: Fixed): this { Fixed.min(this, y, this); return this; }
  neg(): this { Fixed.neg(this, this); return this; }
  inv(): this { Fixed.inv(this, this); return this; }
  sqr(): this { Fixed.sqr(this, this); return this; }
  sqrt(): this { Fixed.sqrt(this, this); return this; }
  exp(): this { Fixed.exp(this, this); return this; }
  log(): this { Fixed.log(this, this); return this; }
  sin(): this { Fixed.sin(this, this); return this; }
  cos(): this { Fixed.cos(this, this); return this; }
  pow(y: Fixed): this { Fixed.pow(this, y, this); return this; }

  cmp(y: Fixed): int { return Fixed.cmp(this, y); }
  eq(y: Fixed): boolean { return Fixed.eq(this, y); }
  ne(y: Fixed): boolean { return Fixed.ne(this, y); }
  gt(y: Fixed): boolean { return Fixed.gt(this, y); }
  lt(y: Fixed): boolean { return Fixed.lt(this, y); }
  ge(y: Fixed): boolean { return Fixed.ge(this, y); }
  le(y: Fixed): boolean { return Fixed.le(this, y); }
}

// ============================================================================
// Fast BigInt transcendental kernels (exp / log / sin / cos)
// Zero-division Horner polynomials + small nibble reduction tables cached per w.
// ============================================================================

const INV_LN2: float = Math.LOG2E;
const INV_HALF_PI: float = 2.0 / Math.PI;
const TRANS_CACHE_MAX: int = 16;

function cacheSet<K, V>(map: Map<K, V>, key: K, val: V): void {
  if (map.size >= TRANS_CACHE_MAX) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
  map.set(key, val);
}

const _ln2BnCache = new Map<int, bigint>();
const _piBnCache = new Map<int, bigint>();
const _halfPiBnCache = new Map<int, bigint>();

function atanInvBn(n: int, bits: int): bigint {
  const nn = BigInt(n);
  const n2 = nn * nn;
  let term = (1n << shiftBig(bits)) / nn;
  let sum = term;
  let k = 1n;
  while (true) {
    term = term / n2;
    if (term === 0n) break;
    const q = term / (2n * k + 1n);
    if (q === 0n) break;
    if (k & 1n) sum -= q;
    else sum += q;
    k += 1n;
  }
  return sum;
}

function getLn2Bn(bits: int): bigint {
  let v = _ln2BnCache.get(bits);
  if (v !== undefined) return v;
  const w = bits + 16;
  let term = (1n << shiftBig(w)) / 3n;
  let sum = term;
  let k = 1n;
  while (true) {
    term = term / 9n;
    if (term === 0n) break;
    const q = term / (2n * k + 1n);
    if (q === 0n) break;
    sum += q;
    k += 1n;
  }
  v = ((sum << 1n) + (1n << 15n)) >> 16n;
  cacheSet(_ln2BnCache, bits, v);
  return v;
}

function getPiBn(bits: int): bigint {
  let v = _piBnCache.get(bits);
  if (v !== undefined) return v;
  const w = bits + 16;
  const raw = (atanInvBn(5, w) << 4n) - (atanInvBn(239, w) << 2n);
  v = (raw + (1n << 15n)) >> 16n;
  cacheSet(_piBnCache, bits, v);
  cacheSet(_halfPiBnCache, bits, (v + 1n) >> 1n);
  return v;
}

function getHalfPiBn(bits: int): bigint {
  let v = _halfPiBnCache.get(bits);
  if (v === undefined) {
    getPiBn(bits);
    v = _halfPiBnCache.get(bits)!;
  }
  return v;
}

interface ExpTable {
  t0: bigint[];
  t1: bigint[];
  t2: bigint[];
  t3: bigint[];
  invF: bigint[];
  drops: Int32Array | null;
}

const _expTableCache = new Map<int, ExpTable>();

function buildInvFact(w: int, minShift: int): bigint[] {
  const arr: bigint[] = [];
  const one = 1n << shiftBig(w + 16);
  const half = 1n << 15n;
  let fact = 1n;
  let logFact = 0;
  let k = 0;
  while (true) {
    if (k > 0) {
      fact *= BigInt(k);
      logFact += Math.log2(k);
    }
    arr.push(((one / fact) + half) >> 16n);
    if (k * minShift + logFact >= w + 12) break;
    k++;
  }
  return arr;
}

function evalExpHornerRaw(u: bigint, w: int, invF: bigint[]): bigint {
  const sw = shiftBig(w);
  const K = invF.length - 1;
  let s = invF[K];
  for (let k = K - 1; k >= 0; k--) {
    s = ((s * u) >> sw) + invF[k];
  }
  return s;
}

function getExpTable(w: int): ExpTable {
  let tbl = _expTableCache.get(w);
  if (tbl !== undefined) return tbl;
  const g = 16;
  const wg = w + g;
  const swg = shiftBig(wg);
  const oneG = 1n << swg;
  const oneW = 1n << shiftBig(w);
  const half = 1n << shiftBig(g - 1);
  const sg = shiftBig(g);
  const invFg = buildInvFact(wg, 16);
  const e16 = evalExpHornerRaw(oneG >> 16n, wg, invFg);

  const buildNibble = (step: bigint) => {
    const raw: bigint[] = new Array(16);
    const out: bigint[] = new Array(16);
    raw[0] = oneG; out[0] = oneW;
    raw[1] = step; out[1] = (step + half) >> sg;
    for (let j = 2; j < 16; j++) {
      raw[j] = (raw[j - 1] * step) >> swg;
      out[j] = (raw[j] + half) >> sg;
    }
    return { out, next: (raw[15] * step) >> swg };
  };
  const b3 = buildNibble(e16);
  const b2 = buildNibble(b3.next);
  const b1 = buildNibble(b2.next);
  const b0 = buildNibble(b1.next);

  const invF = buildInvFact(w, 17);
  let drops: Int32Array | null = null;
  if (w >= 256) {
    // Pre-shift coefficients for progressive-precision Horner.
    const K = invF.length - 1;
    drops = new Int32Array(K + 1);
    const maxDrop = Math.max(0, (w - 64) & ~63);
    for (let k = 0; k <= K; k++) {
      const d = Math.min(maxDrop, Math.max(0, (k * 17 - 24) & ~63));
      drops[k] = d;
      if (d > 0) invF[k] = invF[k] >> shiftBig(d);
    }
  }
  tbl = { t0: b0.out, t1: b1.out, t2: b2.out, t3: b3.out, invF, drops };
  cacheSet(_expTableCache, w, tbl);
  return tbl;
}

function evalExpHorner(u: bigint, w: int, tbl: ExpTable): bigint {
  const invF = tbl.invF;
  const K = invF.length - 1;
  if (u === 0n) return 1n << shiftBig(w);
  const sw = shiftBig(w);
  const drops = tbl.drops;
  if (drops === null) {
    let s = invF[K];
    for (let k = K - 1; k >= 0; k--) {
      s = ((s * u) >> sw) + invF[k];
    }
    return s;
  }
  let curDrop = drops[K];
  let uSh = curDrop > 0 ? (u >> shiftBig(curDrop)) : u;
  let shM = shiftBig(w - curDrop);
  let s = invF[K];
  for (let k = K - 1; k >= 0; k--) {
    const nextDrop = drops[k];
    if (curDrop > 0) {
      s = (s * uSh) >> shM;
      if (nextDrop < curDrop) {
        s <<= shiftBig(curDrop - nextDrop);
        curDrop = nextDrop;
        uSh = curDrop > 0 ? (u >> shiftBig(curDrop)) : u;
        shM = shiftBig(w - curDrop);
      }
      s += invF[k];
    } else {
      s = ((s * u) >> sw) + invF[k];
    }
  }
  return s;
}

function fixedExpBn(xBn: bigint, bits: int): bigint {
  if (xBn === 0n) return 1n << shiftBig(bits);
  const w = bits < 128 ? bits + 32 : bits;
  const xw = w === bits ? xBn : (xBn << shiftBig(w - bits));
  const ln2 = getLn2Bn(w);
  const xf = binToNumber(xw, w);
  let m: int;
  let r: bigint;
  if (Math.abs(xf) < 1e13) {
    m = Math.floor(xf * INV_LN2);
    r = m === 0 ? xw : xw - BigInt(m) * ln2;
    while (r < 0n) { r += ln2; m -= 1; }
    while (r >= ln2) { r -= ln2; m += 1; }
  } else {
    let q = xw / ln2;
    r = xw - q * ln2;
    if (r < 0n) { r += ln2; q -= 1n; }
    if (q < BigInt(-(w + 16))) return 0n;
    m = Number(q);
  }
  if (m < -(w + 16)) return 0n;

  const tbl = getExpTable(w);
  const sw = shiftBig(w);
  const shift16 = shiftBig(w - 16);
  // Centered rounding: |u| <= 2^-17; since r < ln2 < 0.7, idx <= 45427 so i0 <= 11 < 16.
  const idx = Number((r + (1n << shiftBig(w - 17))) >> shift16);
  const u = r - (BigInt(idx) << shift16);
  let sum = evalExpHorner(u, w, tbl);
  const i3 = idx & 15;
  const i2 = (idx >> 4) & 15;
  const i1 = (idx >> 8) & 15;
  const i0 = (idx >> 12) & 15;
  if (i3 !== 0) sum = (sum * tbl.t3[i3]) >> sw;
  if (i2 !== 0) sum = (sum * tbl.t2[i2]) >> sw;
  if (i1 !== 0) sum = (sum * tbl.t1[i1]) >> sw;
  if (i0 !== 0) sum = (sum * tbl.t0[i0]) >> sw;
  const res = m >= 0 ? (sum << shiftBig(m)) : (sum >> shiftBig(-m));
  return w === bits ? res : shiftRightRoundHalfEven(res, w - bits);
}

interface TrigTable {
  lvlBits: int;       // 7 for w <= 512 (14-bit table), 6 for w > 512 (12-bit table)
  S0: bigint[];
  C0: bigint[];
  S1: bigint[];
  C1: bigint[];
  invEven: bigint[];
  invOdd: bigint[];
  drops: Int32Array | null;
}

const _trigTableCache = new Map<int, TrigTable>();

function buildTrigInv(w: int, minShift: int): { invEven: bigint[]; invOdd: bigint[] } {
  const one = 1n << shiftBig(w + 16);
  const half = 1n << 15n;
  const invEven: bigint[] = [];
  const invOdd: bigint[] = [];
  let fact = 1n;
  let logFact = 0;
  let k = 0;
  while (true) {
    if (k > 0) {
      fact *= BigInt(2 * k - 1); logFact += Math.log2(2 * k - 1);
      fact *= BigInt(2 * k);     logFact += Math.log2(2 * k);
    }
    invEven.push(((one / fact) + half) >> 16n);
    const fOdd = fact * BigInt(2 * k + 1);
    invOdd.push(((one / fOdd) + half) >> 16n);
    if (2 * k * minShift + logFact >= w + 12) break;
    k++;
  }
  return { invEven, invOdd };
}

function evalSinCosRaw(u: bigint, w: int, invEven: bigint[], invOdd: bigint[]): { s: bigint; c: bigint } {
  const sw = shiftBig(w);
  const one = 1n << sw;
  if (u === 0n) return { s: 0n, c: one };
  const u2 = (u * u) >> sw;
  if (u2 === 0n) return { s: u, c: one };
  const K = invEven.length - 1;
  let c = invEven[K];
  let s = invOdd[K];
  for (let k = K - 1; k >= 0; k--) {
    c = invEven[k] - ((c * u2) >> sw);
    s = invOdd[k] - ((s * u2) >> sw);
  }
  return { s: (s * u) >> sw, c };
}

function getTrigTable(w: int): TrigTable {
  let tbl = _trigTableCache.get(w);
  if (tbl !== undefined) return tbl;
  const g = 16;
  const wg = w + g;
  const swg = shiftBig(wg);
  const oneG = 1n << swg;
  const oneW = 1n << shiftBig(w);
  const half = 1n << shiftBig(g - 1);
  const sg = shiftBig(g);
  // 2-level table: 7+7 = 14-bit for w <= 512 (|u| <= 2^-15), 6+6 = 12-bit for w > 512 (|u| <= 2^-13).
  const lvlBits = w <= 512 ? 7 : 6;
  const totBits = lvlBits * 2;
  const fineCount = 1 << lvlBits;
  const coarseCount = lvlBits === 7 ? 102 : 52; // > ceil((pi/4) * 2^lvlBits)
  const invG = buildTrigInv(wg, totBits);
  const stepFine = evalSinCosRaw(oneG >> shiftBig(totBits), wg, invG.invEven, invG.invOdd);

  const buildLevel = (s1: bigint, c1: bigint, count: int) => {
    const rS: bigint[] = new Array(count);
    const rC: bigint[] = new Array(count);
    const S: bigint[] = new Array(count);
    const C: bigint[] = new Array(count);
    rS[0] = 0n; rC[0] = oneG; S[0] = 0n; C[0] = oneW;
    rS[1] = s1; rC[1] = c1;   S[1] = (s1 + half) >> sg; C[1] = (c1 + half) >> sg;
    for (let j = 2; j < count; j++) {
      rS[j] = (rS[j - 1] * c1 + rC[j - 1] * s1) >> swg;
      rC[j] = (rC[j - 1] * c1 - rS[j - 1] * s1) >> swg;
      S[j] = (rS[j] + half) >> sg;
      C[j] = (rC[j] + half) >> sg;
    }
    return {
      S, C,
      nextS: (rS[count - 1] * c1 + rC[count - 1] * s1) >> swg,
      nextC: (rC[count - 1] * c1 - rS[count - 1] * s1) >> swg,
    };
  };
  const b1 = buildLevel(stepFine.s, stepFine.c, fineCount);
  const b0 = buildLevel(b1.nextS, b1.nextC, coarseCount);

  const minShift = totBits + 1;
  const { invEven, invOdd } = buildTrigInv(w, minShift);
  let drops: Int32Array | null = null;
  if (w >= 256) {
    const K = invEven.length - 1;
    drops = new Int32Array(K + 1);
    const maxDrop = Math.max(0, (w - 64) & ~63);
    const stepBits = 2 * minShift;
    for (let k = 0; k <= K; k++) {
      const d = Math.min(maxDrop, Math.max(0, (k * stepBits - 24) & ~63));
      drops[k] = d;
      if (d > 0) {
        const sd = shiftBig(d);
        invEven[k] = invEven[k] >> sd;
        invOdd[k] = invOdd[k] >> sd;
      }
    }
  }
  tbl = { lvlBits, S0: b0.S, C0: b0.C, S1: b1.S, C1: b1.C, invEven, invOdd, drops };
  cacheSet(_trigTableCache, w, tbl);
  return tbl;
}

function fixedTrigBn(xBn: bigint, bits: int, wantCos: boolean): bigint {
  if (xBn === 0n) return wantCos ? (1n << shiftBig(bits)) : 0n;
  const w = bits < 128 ? bits + 32 : bits;
  const xw = w === bits ? xBn : (xBn << shiftBig(w - bits));
  const halfPi = getHalfPiBn(w);
  const quarterPi = halfPi >> 1n;
  const xf = binToNumber(xw, w);
  let quad: int;
  let r: bigint;
  if (Math.abs(xf) < 1e13) {
    let q = Math.round(xf * INV_HALF_PI);
    r = q === 0 ? xw : xw - BigInt(q) * halfPi;
    while (r > quarterPi) { r -= halfPi; q += 1; }
    while (r < -quarterPi) { r += halfPi; q -= 1; }
    quad = ((q % 4) + 4) & 3;
  } else {
    let q = divRoundHalfEven(xw, halfPi);
    r = xw - q * halfPi;
    while (r > quarterPi) { r -= halfPi; q += 1n; }
    while (r < -quarterPi) { r += halfPi; q -= 1n; }
    quad = Number(q & 3n);
  }

  const neg = r < 0n;
  const ar = neg ? -r : r;
  const eff = wantCos ? ((quad + 1) & 3) : quad;
  const needCos = (eff & 1) !== 0;
  let flipSign = (eff & 2) !== 0;
  if (!needCos && neg) flipSign = !flipSign;

  const tbl = getTrigTable(w);
  const sw = shiftBig(w);
  const lb = tbl.lvlBits;
  const totBits = lb << 1;
  const shiftT = shiftBig(w - totBits);
  const idx = Number((ar + (1n << shiftBig(w - totBits - 1))) >> shiftT);
  const u = ar - (BigInt(idx) << shiftT);
  const j0 = idx >> lb;
  const j1 = idx & ((1 << lb) - 1);
  let sa: bigint;
  let ca: bigint;
  if (j0 === 0) {
    sa = tbl.S1[j1]; ca = tbl.C1[j1];
  } else if (j1 === 0) {
    sa = tbl.S0[j0]; ca = tbl.C0[j0];
  } else {
    // Gauss 3-mul complex multiply: (c0 + i*s0)(c1 + i*s1)
    const s0 = tbl.S0[j0], c0 = tbl.C0[j0], s1 = tbl.S1[j1], c1 = tbl.C1[j1];
    const p1 = c0 * c1;
    const p2 = s0 * s1;
    sa = ((c0 + s0) * (c1 + s1) - p1 - p2) >> sw;
    ca = (p1 - p2) >> sw;
  }

  // Inline simultaneous sin(u), cos(u) Horner (no object allocation).
  let su: bigint;
  let cu: bigint;
  if (u === 0n) {
    su = 0n; cu = 1n << sw;
  } else {
    const u2 = (u * u) >> sw;
    if (u2 === 0n) {
      su = u; cu = 1n << sw;
    } else {
      const invEven = tbl.invEven;
      const invOdd = tbl.invOdd;
      const K = invEven.length - 1;
      const drops = tbl.drops;
      if (drops === null) {
        let c = invEven[K];
        let s = invOdd[K];
        for (let k = K - 1; k >= 0; k--) {
          c = invEven[k] - ((c * u2) >> sw);
          s = invOdd[k] - ((s * u2) >> sw);
        }
        su = (s * u) >> sw;
        cu = c;
      } else {
        let curDrop = drops[K];
        let u2Sh = curDrop > 0 ? (u2 >> shiftBig(curDrop)) : u2;
        let shM = shiftBig(w - curDrop);
        let c = invEven[K];
        let s = invOdd[K];
        for (let k = K - 1; k >= 0; k--) {
          const nextDrop = drops[k];
          if (curDrop > 0) {
            let nc = (c * u2Sh) >> shM;
            let ns = (s * u2Sh) >> shM;
            if (nextDrop < curDrop) {
              const diff = shiftBig(curDrop - nextDrop);
              nc <<= diff;
              ns <<= diff;
              curDrop = nextDrop;
              u2Sh = curDrop > 0 ? (u2 >> shiftBig(curDrop)) : u2;
              shM = shiftBig(w - curDrop);
            }
            c = invEven[k] - nc;
            s = invOdd[k] - ns;
          } else {
            c = invEven[k] - ((c * u2) >> sw);
            s = invOdd[k] - ((s * u2) >> sw);
          }
        }
        su = (s * u) >> sw;
        cu = c;
      }
    }
  }
  const mag = needCos
    ? ((ca * cu - sa * su) >> sw)
    : ((sa * cu + ca * su) >> sw);
  const res = flipSign ? -mag : mag;
  return w === bits ? res : shiftRightRoundHalfEven(res, w - bits);
}

interface LogTable {
  inv0: bigint[];
  ln0: bigint[];
  inv1: bigint[];
  ln1: bigint[];
  inv2: bigint[];
  ln2: bigint[];
  invOdd: bigint[];
  drops: Int32Array | null;
}

const _logTableCache = new Map<int, LogTable>();

function artanhExactBn(u: bigint, w: int): bigint {
  const sw = shiftBig(w);
  const u2 = (u * u) >> sw;
  let term = u;
  let sum = u;
  for (let k = 1; ; k++) {
    term = (term * u2) >> sw;
    if (term === 0n) break;
    const q = term / BigInt(2 * k + 1);
    if (q === 0n) break;
    sum += q;
  }
  return sum << 1n;
}

function getLogTable(w: int): LogTable {
  let tbl = _logTableCache.get(w);
  if (tbl !== undefined) return tbl;
  const g = 16;
  const wg = w + g;
  const swg = shiftBig(wg);
  const oneG = 1n << swg;
  const half = 1n << shiftBig(g - 1);
  const sg = shiftBig(g);

  const buildLevel = (base: int) => {
    const inv: bigint[] = new Array(33);
    const ln: bigint[] = new Array(33);
    const bBig = BigInt(base);
    const twoB = base << 1;
    for (let j = 0; j <= 32; j++) {
      inv[j] = (((bBig << swg) / BigInt(base + j)) + half) >> sg;
      if (j === 0) {
        ln[j] = 0n;
      } else {
        const u = (BigInt(j) << swg) / BigInt(twoB + j);
        ln[j] = (artanhExactBn(u, wg) + half) >> sg;
      }
    }
    return { inv, ln };
  };
  const l0 = buildLevel(32);
  const l1 = buildLevel(1024);
  const l2 = buildLevel(32768);

  const K = Math.ceil((w + 12) / 34);
  const invOdd: bigint[] = new Array(K + 1);
  for (let k = 0; k <= K; k++) {
    invOdd[k] = (((oneG / BigInt(2 * k + 1)) + half) >> sg);
  }
  let drops: Int32Array | null = null;
  if (w >= 256) {
    drops = new Int32Array(K + 1);
    const maxDrop = Math.max(0, (w - 64) & ~63);
    for (let k = 0; k <= K; k++) {
      const d = Math.min(maxDrop, Math.max(0, (k * 34 - 24) & ~63));
      drops[k] = d;
      if (d > 0) invOdd[k] = invOdd[k] >> shiftBig(d);
    }
  }
  tbl = { inv0: l0.inv, ln0: l0.ln, inv1: l1.inv, ln1: l1.ln, inv2: l2.inv, ln2: l2.ln, invOdd, drops };
  cacheSet(_logTableCache, w, tbl);
  return tbl;
}

function fixedLogBn(xBn: bigint, bits: int): bigint {
  if (xBn <= 0n) throw new RangeError('Fixed.log: non-positive input');
  const w = bits < 128 ? bits + 32 : bits;
  const sw = shiftBig(w);
  const one = 1n << sw;
  if (xBn === (1n << shiftBig(bits))) return 0n;

  const bl = bitLength(xBn);
  const e = bl - 1 - bits;
  const shiftM = w - (bl - 1);
  let m = shiftM >= 0 ? (xBn << shiftBig(shiftM)) : (xBn >> shiftBig(-shiftM));

  const tbl = getLogTable(w);
  let accLn = 0n;
  const j0 = Number((m - one) >> shiftBig(w - 5));
  if (j0 > 0) {
    m = (m * tbl.inv0[j0]) >> sw;
    accLn += tbl.ln0[j0];
  }
  const j1 = Number((m - one) >> shiftBig(w - 10));
  if (j1 > 0) {
    m = (m * tbl.inv1[j1]) >> sw;
    accLn += tbl.ln1[j1];
  }
  const j2 = Number(((m - one) + (1n << shiftBig(w - 16))) >> shiftBig(w - 15));
  if (j2 > 0) {
    m = (m * tbl.inv2[j2]) >> sw;
    accLn += tbl.ln2[j2];
  }

  const diff = m - one;
  let res: bigint;
  if (diff === 0n) {
    res = accLn;
  } else {
    const u = (diff << sw) / (m + one);
    const u2 = (u * u) >> sw;
    const invOdd = tbl.invOdd;
    const K = invOdd.length - 1;
    const drops = tbl.drops;
    let s: bigint;
    if (drops === null) {
      s = invOdd[K];
      for (let k = K - 1; k >= 0; k--) {
        s = ((s * u2) >> sw) + invOdd[k];
      }
    } else {
      let curDrop = drops[K];
      let u2Sh = curDrop > 0 ? (u2 >> shiftBig(curDrop)) : u2;
      let shM = shiftBig(w - curDrop);
      s = invOdd[K];
      for (let k = K - 1; k >= 0; k--) {
        const nextDrop = drops[k];
        if (curDrop > 0) {
          s = (s * u2Sh) >> shM;
          if (nextDrop < curDrop) {
            s <<= shiftBig(curDrop - nextDrop);
            curDrop = nextDrop;
            u2Sh = curDrop > 0 ? (u2 >> shiftBig(curDrop)) : u2;
            shM = shiftBig(w - curDrop);
          }
          s += invOdd[k];
        } else {
          s = ((s * u2) >> sw) + invOdd[k];
        }
      }
    }
    res = accLn + (((s * u) >> sw) << 1n);
  }
  if (e !== 0) res += BigInt(e) * getLn2Bn(w);
  return w === bits ? res : shiftRightRoundHalfEven(res, w - bits);
}

export default Fixed;
