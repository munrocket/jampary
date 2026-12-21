var FixedPoint = (function (exports) {
  'use strict';

  const LOG2_10 = Math.LOG2E * Math.LN10;
  const LOG10_2 = Math.LOG10E * Math.LN2;
  const GUARD_BITS = 16;
  const DEFAULT_BITS = 64;
  const INV_2_64 = 2 ** -64;
  const TWO_52 = 2 ** 52;
  const TWO_54 = 2 ** 54;
  const _frexpTmp = { m: 0, e: 0 };
  const _f64Buf = new Float64Array(1);
  const _u32Buf = new Uint32Array(_f64Buf.buffer);
  const HEX_LEAD = new Uint8Array(103);
  HEX_LEAD[49] = 1;
  HEX_LEAD[50] = 2;
  HEX_LEAD[51] = 2;
  HEX_LEAD[52] = 3;
  HEX_LEAD[53] = 3;
  HEX_LEAD[54] = 3;
  HEX_LEAD[55] = 3;
  HEX_LEAD[56] = 4;
  HEX_LEAD[57] = 4;
  HEX_LEAD[97] = 4;
  HEX_LEAD[98] = 4;
  HEX_LEAD[99] = 4;
  HEX_LEAD[100] = 4;
  HEX_LEAD[101] = 4;
  HEX_LEAD[102] = 4;
  const _shiftArr = new Array(4096);
  const _shiftMap = new Map();
  const _drop64Arr = new Array(4096);
  const _drop64Map = new Map();
  const _pow2Arr = new Array(4096);
  const _pow2Map = new Map();
  function shiftBig(n) {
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
  function drop64Big(bits) {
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
  function pow2Big(n) {
      if (n <= 0)
          return 1n;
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
          if (_pow2Map.size < 512)
              _pow2Map.set(n, p);
      }
      return p;
  }
  const _pow10Cache = new Map([
      [0, 1n],
      [1, 10n],
      [2, 100n],
      [4, 10000n],
      [8, 100000000n],
      [16, 10000000000000000n],
  ]);
  function pow10(n) {
      if (n <= 0)
          return 1n;
      let v = _pow10Cache.get(n);
      if (v !== undefined)
          return v;
      const half = pow10(n >>> 1);
      v = (n & 1) ? half * half * 10n : half * half;
      if (_pow10Cache.size < 256)
          _pow10Cache.set(n, v);
      return v;
  }
  function bitLength(mag) {
      if (mag === 0n)
          return 0;
      if (mag < 0n)
          mag = -mag;
      const hex = mag.toString(16);
      return ((hex.length - 1) << 2) + HEX_LEAD[hex.charCodeAt(0)];
  }
  function ldexp(m, exp) {
      if (m === 0 || exp === 0)
          return m;
      if (exp > 1023) {
          if (exp > 2098)
              return m > 0 ? Infinity : -Infinity;
          const h = exp >> 1;
          return m * (2 ** h) * (2 ** (exp - h));
      }
      if (exp < -1022) {
          if (exp < -2098)
              return 0;
          const h = exp >> 1;
          return m * (2 ** h) * (2 ** (exp - h));
      }
      return m * (2 ** exp);
  }
  function shiftRightRoundHalfEven(k, shift) {
      if (shift <= 0)
          return shift === 0 ? k : k << shiftBig(-shift);
      if (k === 0n)
          return 0n;
      const neg = k < 0n;
      const mag = neg ? -k : k;
      const s1 = shiftBig(shift - 1);
      const q2 = mag >> s1;
      let r = q2 >> 1n;
      if ((q2 & 1n) === 1n) {
          if ((q2 & 2n) === 2n || (q2 << s1) !== mag)
              r += 1n;
      }
      return neg ? -r : r;
  }
  function divRoundHalfEven(num, den) {
      if (num === 0n)
          return 0n;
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
      if (twice > den || (twice === den && (q & 1n) === 1n))
          r = q + 1n;
      return neg ? -r : r;
  }
  function isqrt(n) {
      if (n <= 0n)
          return 0n;
      if (n < 4n)
          return 1n;
      const bl = bitLength(n);
      let x;
      if (bl <= 53) {
          x = BigInt(Math.floor(Math.sqrt(Number(n))));
      }
      else {
          const rawShift = bl - 52;
          const shift = (rawShift & 1) ? rawShift - 1 : rawShift;
          const top = Number(n >> shiftBig(shift));
          const s = Math.floor(Math.sqrt(top));
          x = BigInt(s) << shiftBig(shift >>> 1);
          if (x === 0n)
              x = 1n;
      }
      let prev = 0n;
      while (true) {
          const y = (x + n / x) >> 1n;
          if (y === x || y === prev)
              return x < y ? x : y;
          prev = x;
          x = y;
      }
  }
  function f64ToFixedBigInt(x, bits) {
      if (x === 0 || !Number.isFinite(x))
          return 0n;
      _f64Buf[0] = x;
      const lo = _u32Buf[0];
      const hi = _u32Buf[1];
      const neg = (hi >>> 31) !== 0;
      const expBits = (hi >>> 20) & 0x7ff;
      const mantHi = hi & 0xfffff;
      let mant;
      let exp;
      if (expBits === 0) {
          mant = (BigInt(mantHi) << 32n) | BigInt(lo);
          exp = -1074;
      }
      else {
          mant = (BigInt(mantHi | 0x100000) << 32n) | BigInt(lo);
          exp = expBits - 1075;
      }
      const shift = exp + bits;
      const mag = shift >= 0
          ? mant << shiftBig(shift)
          : shiftRightRoundHalfEven(mant, -shift);
      return neg ? -mag : mag;
  }
  function minBitsForFloat64(x) {
      if (x === 0 || !Number.isFinite(x))
          return DEFAULT_BITS;
      _f64Buf[0] = x;
      const expBits = (_u32Buf[1] >>> 20) & 0x7ff;
      const exp = expBits === 0 ? -1074 : expBits - 1075;
      if (exp >= -DEFAULT_BITS)
          return DEFAULT_BITS;
      return ((-exp) + 63) & ~63;
  }
  function binToNumber(bn, bits, drop64) {
      if (bn === 0n)
          return 0;
      if (bits >= 64) {
          const d = drop64 !== undefined ? drop64 : drop64Big(bits);
          const top = Number(bn >> d);
          const absTop = top < 0 ? -top : top;
          if (absTop >= TWO_52 && Number.isFinite(absTop)) {
              return top * INV_2_64;
          }
      }
      const neg = bn < 0n;
      const mag = neg ? -bn : bn;
      const bl = bitLength(mag);
      const shift = bl - 54;
      let mant;
      if (shift > 0) {
          mant = Number(mag >> shiftBig(shift));
      }
      else if (shift < 0) {
          mant = Number(mag) * (2 ** -shift);
      }
      else {
          mant = Number(mag);
      }
      const v = ldexp(mant, shift - bits);
      return neg ? -v : v;
  }
  function mantissaBitsForDigits(digits) {
      const d = Math.max(2, digits | 0);
      return Math.ceil(d * LOG2_10) + GUARD_BITS;
  }
  function makeRounded(bn, bits, digits) {
      const d = Math.max(2, digits | 0);
      if (bn === 0n)
          return new Fixed(0n, DEFAULT_BITS, d);
      const targetBits = mantissaBitsForDigits(d);
      const mag = bn < 0n ? -bn : bn;
      if (mag < pow2Big(targetBits + 16)) {
          return new Fixed(bn, bits, d);
      }
      const dropFast = bits - targetBits - 8;
      if (dropFast > 0 && mag >= pow2Big(bits - 8)) {
          return new Fixed(bn >> shiftBig(dropFast), targetBits + 8, d);
      }
      const bl = bitLength(mag);
      if (bl > targetBits && bits > 0) {
          const drop = Math.min(bl - targetBits, bits);
          return new Fixed(bn >> shiftBig(drop), bits - drop, d);
      }
      return new Fixed(bn, bits, d);
  }
  function formatFixed(bn, bits, sig, forceScientific, keepTrailingZeros = false) {
      if (bn === 0n)
          return '0';
      const neg = bn < 0n;
      const mag = neg ? -bn : bn;
      const bl = bitLength(mag);
      const d = Math.max(1, sig | 0);
      let exp10 = Math.floor((bl - 1 - bits) * LOG10_2);
      const hiBound = pow10(d);
      const loBound = pow10(d - 1);
      const computeScaled = (e10) => {
          const p = d - 1 - e10;
          if (p >= 0) {
              return shiftRightRoundHalfEven(mag * pow10(p), bits);
          }
          return divRoundHalfEven(mag, pow10(-p) << shiftBig(bits));
      };
      let scaled = computeScaled(exp10);
      if (scaled >= hiBound) {
          exp10 += 1;
          scaled = computeScaled(exp10);
          if (scaled >= hiBound) {
              exp10 += 1;
              scaled = loBound;
          }
      }
      else if (scaled < loBound) {
          exp10 -= 1;
          scaled = computeScaled(exp10);
          if (scaled >= hiBound) {
              exp10 += 1;
              scaled = loBound;
          }
      }
      const rawDigits = scaled.toString();
      const trimmed = keepTrailingZeros
          ? (rawDigits.length < d ? rawDigits + '0'.repeat(d - rawDigits.length) : rawDigits)
          : (rawDigits.replace(/0+$/, '') || '0');
      const sign = neg ? '-' : '';
      if (forceScientific || exp10 < -300 || exp10 >= 300) {
          const mant = trimmed.length > 1 ? `${trimmed[0]}.${trimmed.slice(1)}` : trimmed;
          return `${sign}${mant}e${exp10}`;
      }
      const dotPos = exp10 + 1;
      if (dotPos <= 0) {
          return `${sign}0.${'0'.repeat(-dotPos)}${trimmed}`;
      }
      if (dotPos >= trimmed.length) {
          return `${sign}${trimmed}${'0'.repeat(dotPos - trimmed.length)}`;
      }
      return `${sign}${trimmed.slice(0, dotPos)}.${trimmed.slice(dotPos)}`;
  }
  class Fixed {
      constructor(bn = 0n, bits = DEFAULT_BITS, sig = 0) {
          this.bn = bn;
          this.bits = bits;
          this.sig = sig;
      }
      set(bn, bits = this.bits, sig = 0) {
          this.bn = bn;
          this.bits = bits;
          this.sig = sig;
          return this;
      }
      copy(X) {
          this.bn = X.bn;
          this.bits = X.bits;
          this.sig = X.sig;
          return this;
      }
      rescale(targetBits) {
          const diff = targetBits - this.bits;
          if (diff > 0) {
              this.bn = this.bn << shiftBig(diff);
              this.bits = targetBits;
          }
          else if (diff < 0) {
              this.bn = shiftRightRoundHalfEven(this.bn, -diff);
              this.bits = targetBits;
          }
          return this;
      }
      static get LOG2_10() { return LOG2_10; }
      static get LOG10_2() { return LOG10_2; }
      static get GUARD_BITS() { return GUARD_BITS; }
      static get DEFAULT_BITS() { return DEFAULT_BITS; }
      static bitsForDigits(digits, align64 = true) {
          const raw = Math.ceil(Math.max(2, digits | 0) * LOG2_10) + GUARD_BITS;
          return align64 ? (raw + 63) & ~63 : raw;
      }
      static digitsForBits(bits) {
          return Math.max(1, Math.floor(Math.max(1, bits - GUARD_BITS) * LOG10_2));
      }
      static shiftFor(bits) {
          return shiftBig(bits);
      }
      static drop64For(bits) {
          return drop64Big(bits);
      }
      static bitLength(mag) {
          return bitLength(mag);
      }
      static binToNumber(bn, bits, drop64) {
          return binToNumber(bn, bits, drop64);
      }
      static shiftRightRoundHalfEven(k, shift) {
          return shiftRightRoundHalfEven(k, shift);
      }
      static divRoundHalfEven(num, den) {
          return divRoundHalfEven(num, den);
      }
      static clone(X) {
          return new Fixed(X.bn, X.bits, X.sig);
      }
      static fromNumber(x) {
          if (x === 0 || !Number.isFinite(x)) {
              return new Fixed(0n, DEFAULT_BITS, 0);
          }
          const b = minBitsForFloat64(x);
          return new Fixed(f64ToFixedBigInt(x, b), b, 16);
      }
      static fromBigInt(n, bits = DEFAULT_BITS) {
          return new Fixed(n << shiftBig(bits), bits, 0);
      }
      static fromBigIntFixed(bn, bits, sig = 0) {
          return new Fixed(bn, bits, sig);
      }
      static fromString(str) {
          const s = str.trim();
          const m = /^([+-]?)(?:(\d+)(?:\.(\d*))?|\.(\d+))(?:[eE]([+-]?\d+))?$/.exec(s);
          if (!m) {
              throw new Error(`Fixed.fromString: invalid number "${str}"`);
          }
          const neg = m[1] === '-';
          const intPart = m[2] || '';
          const fracPart = m[3] || m[4] || '';
          const exp10 = m[5] ? parseInt(m[5], 10) : 0;
          const rawDigits = (intPart + fracPart).replace(/^0+/, '');
          if (!rawDigits) {
              return new Fixed(0n, DEFAULT_BITS, 0);
          }
          const inputSig = rawDigits.length;
          const decExp = exp10 - fracPart.length;
          const mag10 = decExp + inputSig - 1;
          const minSig = Math.max(inputSig, 18);
          const need = Math.ceil((minSig - mag10) * LOG2_10) + GUARD_BITS;
          const b = need <= DEFAULT_BITS ? DEFAULT_BITS : (need + 63) & ~63;
          const decInt = BigInt(rawDigits);
          let mag;
          if (decExp >= 0) {
              mag = (decInt * pow10(decExp)) << shiftBig(b);
          }
          else {
              mag = divRoundHalfEven(decInt << shiftBig(b), pow10(-decExp));
          }
          return new Fixed(neg ? -mag : mag, b, inputSig);
      }
      static fromDouble(d, bits) {
          let b;
          if (bits !== undefined) {
              b = bits;
          }
          else {
              const bHi = minBitsForFloat64(d.hi);
              const bLo = d.lo !== 0 ? minBitsForFloat64(d.lo) : DEFAULT_BITS;
              b = Math.max(128, bHi, bLo);
          }
          const bn = f64ToFixedBigInt(d.hi, b) + f64ToFixedBigInt(d.lo, b);
          return new Fixed(bn, b, 0);
      }
      static fromTriple(t, bits) {
          let b;
          if (bits !== undefined) {
              b = bits;
          }
          else {
              b = Math.max(192, minBitsForFloat64(t.x0), t.x1 !== 0 ? minBitsForFloat64(t.x1) : DEFAULT_BITS, t.x2 !== 0 ? minBitsForFloat64(t.x2) : DEFAULT_BITS);
          }
          const bn = f64ToFixedBigInt(t.x0, b)
              + f64ToFixedBigInt(t.x1, b)
              + f64ToFixedBigInt(t.x2, b);
          return new Fixed(bn, b, 0);
      }
      static fromQuad(q, bits) {
          let b;
          if (bits !== undefined) {
              b = bits;
          }
          else {
              b = Math.max(256, minBitsForFloat64(q.x0), q.x1 !== 0 ? minBitsForFloat64(q.x1) : DEFAULT_BITS, q.x2 !== 0 ? minBitsForFloat64(q.x2) : DEFAULT_BITS, q.x3 !== 0 ? minBitsForFloat64(q.x3) : DEFAULT_BITS);
          }
          const bn = f64ToFixedBigInt(q.x0, b)
              + f64ToFixedBigInt(q.x1, b)
              + f64ToFixedBigInt(q.x2, b)
              + f64ToFixedBigInt(q.x3, b);
          return new Fixed(bn, b, 0);
      }
      static from(v) {
          if (typeof v === 'bigint')
              return Fixed.fromBigInt(v);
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
          if (v instanceof Fixed)
              return Fixed.clone(v);
          if (typeof v === 'number')
              return Fixed.fromNumber(v);
          if (typeof v === 'string')
              return Fixed.fromString(v);
          if (v && typeof v.bn === 'bigint' && typeof v.bits === 'number') {
              return Fixed.fromBigIntFixed(v.bn, v.bits, v.sig || 0);
          }
          return Fixed.fromString(String(v));
      }
      static get Zero() { return new Fixed(0n, DEFAULT_BITS, 0); }
      static get One() { return new Fixed(1n << 64n, DEFAULT_BITS, 1); }
      toNumber() {
          return binToNumber(this.bn, this.bits);
      }
      toBigIntFixed(targetBits) {
          const diff = targetBits - this.bits;
          if (diff === 0)
              return this.bn;
          if (diff > 0)
              return this.bn << shiftBig(diff);
          return shiftRightRoundHalfEven(this.bn, -diff);
      }
      toDouble() {
          const hi = binToNumber(this.bn, this.bits);
          if (hi === 0 || !Number.isFinite(hi))
              return { hi, lo: 0 };
          const rem = this.bn - f64ToFixedBigInt(hi, this.bits);
          const lo = binToNumber(rem, this.bits);
          return { hi, lo };
      }
      toTriple() {
          const x0 = binToNumber(this.bn, this.bits);
          if (x0 === 0 || !Number.isFinite(x0))
              return { x0, x1: 0, x2: 0 };
          let rem = this.bn - f64ToFixedBigInt(x0, this.bits);
          const x1 = binToNumber(rem, this.bits);
          if (x1 === 0 || !Number.isFinite(x1))
              return { x0, x1, x2: 0 };
          rem -= f64ToFixedBigInt(x1, this.bits);
          const x2 = binToNumber(rem, this.bits);
          return { x0, x1, x2 };
      }
      toQuad() {
          const x0 = binToNumber(this.bn, this.bits);
          if (x0 === 0 || !Number.isFinite(x0))
              return { x0, x1: 0, x2: 0, x3: 0 };
          let rem = this.bn - f64ToFixedBigInt(x0, this.bits);
          const x1 = binToNumber(rem, this.bits);
          if (x1 === 0 || !Number.isFinite(x1))
              return { x0, x1, x2: 0, x3: 0 };
          rem -= f64ToFixedBigInt(x1, this.bits);
          const x2 = binToNumber(rem, this.bits);
          if (x2 === 0 || !Number.isFinite(x2))
              return { x0, x1, x2, x3: 0 };
          rem -= f64ToFixedBigInt(x2, this.bits);
          const x3 = binToNumber(rem, this.bits);
          return { x0, x1, x2, x3 };
      }
      frexp(out) {
          if (this.bn === 0n) {
              out.m = 0;
              out.e = 0;
              return out;
          }
          const neg = this.bn < 0n;
          const mag = neg ? -this.bn : this.bn;
          const bl = bitLength(mag);
          const shift = bl - 54;
          let m;
          if (shift > 0) {
              m = Number(mag >> shiftBig(shift)) / TWO_54;
          }
          else if (shift < 0) {
              m = Number(mag) / (2 ** bl);
          }
          else {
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
      log10Abs() {
          if (this.bn === 0n)
              return -Infinity;
          this.frexp(_frexpTmp);
          return (Math.log2(Math.abs(_frexpTmp.m)) + _frexpTmp.e) * LOG10_2;
      }
      negLog10Abs() {
          if (this.bn === 0n)
              return null;
          const v = -this.log10Abs();
          const nearest = Math.round(v);
          return Math.abs(v - nearest) < 1e-9 ? nearest : v;
      }
      toString(digits) {
          if (this.bn === 0n)
              return '0';
          const sig = digits !== undefined
              ? digits
              : (this.sig > 0 ? this.sig : Fixed.digitsForBits(this.bits));
          return formatFixed(this.bn, this.bits, sig, false, digits !== undefined);
      }
      toScientific(digits) {
          if (this.bn === 0n)
              return '0';
          const sig = digits !== undefined
              ? digits
              : (this.sig > 0 ? this.sig : Fixed.digitsForBits(this.bits));
          return formatFixed(this.bn, this.bits, sig, true, digits !== undefined);
      }
      toExponential(precision) {
          return this.toScientific(precision !== undefined ? precision + 1 : undefined);
      }
      static deltaDivScale(a, b, scaleM, scaleE) {
          let diffBn;
          let diffBits;
          if (a.bits === b.bits) {
              diffBn = a.bn - b.bn;
              diffBits = a.bits;
          }
          else if (a.bits > b.bits) {
              diffBn = a.bn - (b.bn << shiftBig(a.bits - b.bits));
              diffBits = a.bits;
          }
          else {
              diffBn = (a.bn << shiftBig(b.bits - a.bits)) - b.bn;
              diffBits = b.bits;
          }
          if (diffBn === 0n)
              return 0;
          const neg = diffBn < 0n;
          const mag = neg ? -diffBn : diffBn;
          const bl = bitLength(mag);
          const shift = bl - 54;
          let dm;
          if (shift > 0) {
              dm = Number(mag >> shiftBig(shift)) / TWO_54;
          }
          else if (shift < 0) {
              dm = Number(mag) / (2 ** bl);
          }
          else {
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
      static isZero(X) {
          return X.bn === 0n;
      }
      static abs(X, out) {
          out.bn = X.bn < 0n ? -X.bn : X.bn;
          out.bits = X.bits;
          out.sig = X.sig;
      }
      static neg(X, out) {
          out.bn = -X.bn;
          out.bits = X.bits;
          out.sig = X.sig;
      }
      static add(X, Y, out) {
          const xBn = X.bn, xBits = X.bits;
          const yBn = Y.bn, yBits = Y.bits;
          if (xBits === yBits) {
              out.bn = xBn + yBn;
              out.bits = xBits;
          }
          else if (xBits > yBits) {
              out.bn = xBn + (yBn << shiftBig(xBits - yBits));
              out.bits = xBits;
          }
          else {
              out.bn = (xBn << shiftBig(yBits - xBits)) + yBn;
              out.bits = yBits;
          }
          out.sig = 0;
      }
      static sub(X, Y, out) {
          const xBn = X.bn, xBits = X.bits;
          const yBn = Y.bn, yBits = Y.bits;
          if (xBits === yBits) {
              out.bn = xBn - yBn;
              out.bits = xBits;
          }
          else if (xBits > yBits) {
              out.bn = xBn - (yBn << shiftBig(xBits - yBits));
              out.bits = xBits;
          }
          else {
              out.bn = (xBn << shiftBig(yBits - xBits)) - yBn;
              out.bits = yBits;
          }
          out.sig = 0;
      }
      static mul(X, Y, out) {
          const xBn = X.bn, xBits = X.bits;
          const yBn = Y.bn, yBits = Y.bits;
          out.bn = (xBn * yBn) >> shiftBig(yBits);
          out.bits = xBits;
          out.sig = 0;
      }
      static div(X, Y, out) {
          if (Y.bn === 0n)
              throw new RangeError('Fixed.div: division by zero');
          const xBn = X.bn, xBits = X.bits;
          const yBn = Y.bn, yBits = Y.bits;
          out.bn = divRoundHalfEven(xBn << shiftBig(yBits), yBn);
          out.bits = xBits;
          out.sig = 0;
      }
      static addNumber(X, f, out) {
          const bits = X.bits;
          out.bn = f !== 0 ? X.bn + f64ToFixedBigInt(f, bits) : X.bn;
          out.bits = bits;
          out.sig = 0;
      }
      static subNumber(X, f, out) {
          const bits = X.bits;
          out.bn = f !== 0 ? X.bn - f64ToFixedBigInt(f, bits) : X.bn;
          out.bits = bits;
          out.sig = 0;
      }
      static mulNumber(X, f, out) {
          const xBn = X.bn, bits = X.bits;
          if (f === 0 || xBn === 0n) {
              out.bn = 0n;
          }
          else if (f === 1) {
              out.bn = xBn;
          }
          else if (f === -1) {
              out.bn = -xBn;
          }
          else if (f === 2) {
              out.bn = xBn << 1n;
          }
          else if (f === 0.5) {
              out.bn = xBn >> 1n;
          }
          else {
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
      static divNumber(X, f, out) {
          if (f === 0)
              throw new RangeError('Fixed.divNumber: division by zero');
          const xBn = X.bn, bits = X.bits;
          if (xBn === 0n || f === 1) {
              out.bn = xBn;
          }
          else if (f === -1) {
              out.bn = -xBn;
          }
          else if (f === 2) {
              out.bn = xBn >> 1n;
          }
          else {
              const yBits = minBitsForFloat64(f);
              const yBn = f64ToFixedBigInt(f, yBits);
              out.bn = divRoundHalfEven(xBn << shiftBig(yBits), yBn);
          }
          out.bits = bits;
          out.sig = 0;
      }
      static sqr(X, out) {
          const xBn = X.bn, bits = X.bits;
          out.bn = (xBn * xBn) >> shiftBig(bits);
          out.bits = bits;
          out.sig = 0;
      }
      static inv(X, out) {
          if (X.bn === 0n)
              throw new RangeError('Fixed.inv: division by zero');
          const xBn = X.bn, bits = X.bits;
          out.bn = divRoundHalfEven(1n << shiftBig(bits << 1), xBn);
          out.bits = bits;
          out.sig = 0;
      }
      static sqrt(X, out) {
          if (X.bn < 0n)
              throw new RangeError('Fixed.sqrt: negative input');
          const xBn = X.bn, bits = X.bits;
          out.bn = xBn === 0n ? 0n : isqrt(xBn << shiftBig(bits));
          out.bits = bits;
          out.sig = 0;
      }
      static csqrAdd(zx, zy, cx, cy) {
          const s = shiftBig(zx.bits);
          const rx = zx.bn;
          const ry = zy.bn;
          const nx = (((rx - ry) * (rx + ry)) >> s) + cx.bn;
          const xy = (rx * ry) >> s;
          zx.bn = nx;
          zy.bn = xy + xy + cy.bn;
      }
      static roundToDigits(X, digits) {
          const d = digits !== undefined ? digits : (X.sig > 0 ? X.sig : Fixed.digitsForBits(X.bits));
          return makeRounded(X.bn, X.bits, d);
      }
      static trimToDigits(X, digits) {
          const d = Math.max(2, digits | 0);
          if (X.bn === 0n)
              return new Fixed(0n, DEFAULT_BITS, d);
          return Fixed.fromString(formatFixed(X.bn, X.bits, d, false));
      }
      static cmp(X, Y) {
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
      static eq(X, Y) { return Fixed.cmp(X, Y) === 0; }
      static ne(X, Y) { return Fixed.cmp(X, Y) !== 0; }
      static gt(X, Y) { return Fixed.cmp(X, Y) > 0; }
      static lt(X, Y) { return Fixed.cmp(X, Y) < 0; }
      static ge(X, Y) { return Fixed.cmp(X, Y) >= 0; }
      static le(X, Y) { return Fixed.cmp(X, Y) <= 0; }
      isZero() { return this.bn === 0n; }
      add(y) { Fixed.add(this, y, this); return this; }
      sub(y) { Fixed.sub(this, y, this); return this; }
      mul(y) { Fixed.mul(this, y, this); return this; }
      div(y) { Fixed.div(this, y, this); return this; }
      addFrom(v) { Fixed.add(this, Fixed.from(v), this); return this; }
      subFrom(v) { Fixed.sub(this, Fixed.from(v), this); return this; }
      mulFrom(v) { Fixed.mul(this, Fixed.from(v), this); return this; }
      divFrom(v) { Fixed.div(this, Fixed.from(v), this); return this; }
      addNumber(f) { Fixed.addNumber(this, f, this); return this; }
      subNumber(f) { Fixed.subNumber(this, f, this); return this; }
      mulNumber(f) { Fixed.mulNumber(this, f, this); return this; }
      divNumber(f) { Fixed.divNumber(this, f, this); return this; }
      abs() { Fixed.abs(this, this); return this; }
      neg() { Fixed.neg(this, this); return this; }
      inv() { Fixed.inv(this, this); return this; }
      sqr() { Fixed.sqr(this, this); return this; }
      sqrt() { Fixed.sqrt(this, this); return this; }
      cmp(y) { return Fixed.cmp(this, y); }
      eq(y) { return Fixed.eq(this, y); }
      ne(y) { return Fixed.ne(this, y); }
      gt(y) { return Fixed.gt(this, y); }
      lt(y) { return Fixed.lt(this, y); }
      ge(y) { return Fixed.ge(this, y); }
      le(y) { return Fixed.le(this, y); }
  }

  exports.Fixed = Fixed;
  exports.binToNumber = binToNumber;
  exports.bitLength = bitLength;
  exports.default = Fixed;
  exports.divRoundHalfEven = divRoundHalfEven;
  exports.shiftRightRoundHalfEven = shiftRightRoundHalfEven;

  return exports;

}({}));
