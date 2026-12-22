var Jampary = (function (exports) {
  'use strict';

  const LOG2_10 = Math.LOG2E * Math.LN10;
  const LOG10_2 = Math.LOG10E * Math.LN2;
  const GUARD_BITS = 16;
  const DEFAULT_BITS = 64;
  const INV_2_64 = 2 ** -64;
  const TWO_52 = 2 ** 52;
  const TWO_54 = 2 ** 54;
  const _frexpTmp = { m: 0, e: 0 };
  const INV_POW2 = new Float64Array(1023);
  for (let i = 0; i <= 1022; i++)
      INV_POW2[i] = 2 ** -i;
  const INV_POW2_960 = INV_POW2[960];
  const _blBits = [];
  const _blShift = [];
  const _blPow = [];
  let _blLen = 0;
  const _f64Buf = new Float64Array(1);
  const _u32Buf = new Uint32Array(_f64Buf.buffer);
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
      if (_pow10Cache.size < 2048)
          _pow10Cache.set(n, v);
      return v;
  }
  const _invPow10Cache = new Map();
  function invPow10(fracDigits, bits) {
      const key = bits * 65536 + fracDigits;
      let hit = _invPow10Cache.get(key);
      if (hit !== undefined)
          return hit;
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
          if (first !== undefined)
              _invPow10Cache.delete(first);
      }
      _invPow10Cache.set(key, hit);
      return hit;
  }
  function mulInvPow10(decInt, fracDigits, bits) {
      const { invR, shift, mask, half } = invPow10(fracDigits, bits);
      const prod = decInt * invR;
      let mag = prod >> shiftBig(shift);
      const rem = prod & mask;
      if (rem > half || (rem === half && (mag & 1n) === 1n))
          mag += 1n;
      return mag;
  }
  const PLAIN_DECIMAL = /^[+-]?(?:\d+\.?\d*|\.\d+)$/;
  const SCI_DECIMAL = /^[+-]?(?:\d+\.?\d*|\.\d+)[eE][+-]?\d+$/;
  function tryParseFixedPlain(s, bits) {
      const plain = PLAIN_DECIMAL.test(s);
      if (!plain && !SCI_DECIMAL.test(s))
          return null;
      const n = s.length;
      let i = 0;
      const c0 = s.charCodeAt(0);
      const neg = c0 === 45;
      if (neg || c0 === 43)
          i = 1;
      let expPos = -1;
      if (!plain) {
          expPos = s.indexOf('e', i);
          if (expPos < 0)
              expPos = s.indexOf('E', i);
      }
      const bodyEnd = expPos >= 0 ? expPos : n;
      const dot = s.indexOf('.', i);
      const intStart = i;
      const intEnd = dot < 0 || dot > bodyEnd ? bodyEnd : dot;
      const fracStart = dot < 0 || dot > bodyEnd ? bodyEnd : dot + 1;
      const fracLen = bodyEnd - fracStart;
      const intLen = intEnd - intStart;
      let p = intStart;
      while (p < intEnd && s.charCodeAt(p) === 48)
          p++;
      let raw;
      if (p < intEnd) {
          raw = fracStart < bodyEnd ? s.slice(p, intEnd) + s.slice(fracStart, bodyEnd) : s.slice(p, intEnd);
      }
      else {
          let q = fracStart;
          while (q < bodyEnd && s.charCodeAt(q) === 48)
              q++;
          if (q >= bodyEnd)
              return new Fixed(0n, bits > 0 ? bits : DEFAULT_BITS, 0);
          raw = s.slice(q, bodyEnd);
      }
      let exp10 = 0;
      if (expPos >= 0) {
          let k = expPos + 1;
          let expNeg = false;
          const ec = s.charCodeAt(k);
          if (ec === 45) {
              expNeg = true;
              k++;
          }
          else if (ec === 43)
              k++;
          for (; k < n; k++)
              exp10 = exp10 * 10 + (s.charCodeAt(k) - 48);
          if (expNeg)
              exp10 = -exp10;
      }
      const inputSig = raw.length;
      const decExp = exp10 - fracLen;
      const mag10 = decExp + inputSig - 1;
      const minSig = Math.max(inputSig, 18);
      const need = Math.ceil((minSig - mag10) * LOG2_10) + GUARD_BITS;
      const b = bits > 0 ? bits : (need <= DEFAULT_BITS ? DEFAULT_BITS : (need + 63) & ~63);
      const decInt = BigInt(raw);
      let mag;
      if (decExp >= 0) {
          mag = (decExp === 0 ? decInt : decInt * pow10(decExp)) << shiftBig(b);
      }
      else if (expPos < 0 && bits > 0 && intLen <= 9) {
          mag = mulInvPow10(decInt, -decExp, b);
      }
      else {
          mag = divRoundHalfEven(decInt << shiftBig(b), pow10(-decExp));
      }
      return new Fixed(neg ? -mag : mag, b, inputSig);
  }
  function bitLength(mag) {
      if (mag === 0n)
          return 0;
      if (mag < 0n)
          mag = -mag;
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
          if (mag < _blPow[k])
              break;
          k++;
      }
      if (k === 0)
          return 32 - Math.clz32(Number(mag));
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
  const _halfBitArr = new Array(4096);
  const _stickyMaskArr = new Array(4096);
  function halfBitBig(shift) {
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
  function stickyMaskBig(shift) {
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
  function shiftRightRoundHalfEven(k, shift) {
      if (shift <= 0)
          return shift === 0 ? k : k << shiftBig(-shift);
      if (k === 0n)
          return 0n;
      const neg = k < 0n;
      const mag = neg ? -k : k;
      let r = mag >> shiftBig(shift);
      const roundBit = mag & halfBitBig(shift);
      if (roundBit !== 0n) {
          const sticky = mag & stickyMaskBig(shift);
          if (sticky !== 0n || (r & 1n) === 1n)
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
      if (bits >= 0 && bits <= 1022) {
          const v = Number(bn);
          if (Number.isFinite(v))
              return v * INV_POW2[bits];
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
  function computeScaledDigits(mag, bits, d, e10) {
      const p = d - 1 - e10;
      if (p >= 0)
          return shiftRightRoundHalfEven(mag * pow10(p), bits);
      return divRoundHalfEven(mag, pow10(-p) << shiftBig(bits));
  }
  function finishFormat(neg, exp10, scaled, d, forceScientific, keepTrailingZeros) {
      let rawDigits = scaled.toString();
      if (keepTrailingZeros && rawDigits.length < d)
          rawDigits += '0'.repeat(d - rawDigits.length);
      else if (!keepTrailingZeros)
          rawDigits = rawDigits.replace(/0+$/, '') || '0';
      const sign = neg ? '-' : '';
      if (forceScientific || exp10 < -300 || exp10 >= 300) {
          const mant = rawDigits.length > 1 ? `${rawDigits[0]}.${rawDigits.slice(1)}` : rawDigits;
          return `${sign}${mant}e${exp10}`;
      }
      const dotPos = exp10 + 1;
      if (dotPos <= 0)
          return `${sign}0.${'0'.repeat(-dotPos)}${rawDigits}`;
      if (dotPos >= rawDigits.length)
          return `${sign}${rawDigits}${'0'.repeat(dotPos - rawDigits.length)}`;
      return `${sign}${rawDigits.slice(0, dotPos)}.${rawDigits.slice(dotPos)}`;
  }
  function formatFixed(bn, bits, sig, forceScientific, keepTrailingZeros = false) {
      if (bn === 0n)
          return '0';
      const neg = bn < 0n;
      const mag = neg ? -bn : bn;
      const d = Math.max(1, sig | 0);
      const hiBound = pow10(d);
      const loBound = pow10(d - 1);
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
      }
      else if (scaled < loBound) {
          exp10 -= 1;
          scaled = computeScaledDigits(mag, bits, d, exp10);
          if (scaled >= hiBound) {
              exp10 += 1;
              scaled = loBound;
          }
      }
      return finishFormat(neg, exp10, scaled, d, forceScientific, keepTrailingZeros);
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
      static fromString(str, bits = 0) {
          const s = (str.length > 0 && str.charCodeAt(0) > 32 && str.charCodeAt(str.length - 1) > 32) ? str : str.trim();
          const fast = tryParseFixedPlain(s, bits);
          if (fast !== null)
              return fast;
          const n = s.length;
          if (n === 0)
              throw new Error(`Fixed.fromString: invalid number "${str}"`);
          let i = 0;
          let c = s.charCodeAt(0);
          let neg = false;
          if (c === 45) {
              neg = true;
              i = 1;
          }
          else if (c === 43)
              i = 1;
          if (i >= n)
              throw new Error(`Fixed.fromString: invalid number "${str}"`);
          let dot = -1;
          let expPos = -1;
          let seenDigit = false;
          for (let j = i; j < n; j++) {
              c = s.charCodeAt(j);
              if (c >= 48 && c <= 57) {
                  seenDigit = true;
              }
              else if (c === 46 && dot < 0 && expPos < 0) {
                  dot = j;
              }
              else if ((c === 101 || c === 69) && seenDigit && expPos < 0) {
                  expPos = j;
                  break;
              }
              else {
                  throw new Error(`Fixed.fromString: invalid number "${str}"`);
              }
          }
          if (!seenDigit)
              throw new Error(`Fixed.fromString: invalid number "${str}"`);
          const intStart = i;
          const intEnd = dot >= 0 ? dot : (expPos >= 0 ? expPos : n);
          const fracStart = dot >= 0 ? dot + 1 : intEnd;
          const fracEnd = expPos >= 0 ? expPos : n;
          const intPart = s.slice(intStart, intEnd);
          const fracPart = s.slice(fracStart, fracEnd);
          let exp10 = 0;
          if (expPos >= 0) {
              let k = expPos + 1;
              if (k >= n)
                  throw new Error(`Fixed.fromString: invalid number "${str}"`);
              let expNeg = false;
              c = s.charCodeAt(k);
              if (c === 45) {
                  expNeg = true;
                  k++;
              }
              else if (c === 43)
                  k++;
              if (k >= n)
                  throw new Error(`Fixed.fromString: invalid number "${str}"`);
              let expVal = 0;
              for (; k < n; k++) {
                  c = s.charCodeAt(k);
                  if (c < 48 || c > 57)
                      throw new Error(`Fixed.fromString: invalid number "${str}"`);
                  expVal = expVal * 10 + (c - 48);
              }
              exp10 = expNeg ? -expVal : expVal;
          }
          let rawDigits = fracPart.length === 0 ? intPart : (intPart.length === 0 ? fracPart : intPart + fracPart);
          let z = 0;
          while (z < rawDigits.length && rawDigits.charCodeAt(z) === 48)
              z++;
          if (z === rawDigits.length) {
              return new Fixed(0n, bits > 0 ? bits : DEFAULT_BITS, 0);
          }
          if (z > 0)
              rawDigits = rawDigits.slice(z);
          const inputSig = rawDigits.length;
          const decExp = exp10 - fracPart.length;
          const mag10 = decExp + inputSig - 1;
          const minSig = Math.max(inputSig, 18);
          const need = Math.ceil((minSig - mag10) * LOG2_10) + GUARD_BITS;
          const b = bits > 0 ? bits : (need <= DEFAULT_BITS ? DEFAULT_BITS : (need + 63) & ~63);
          const decInt = BigInt(rawDigits);
          let mag;
          if (decExp >= 0) {
              mag = (decInt * pow10(decExp)) << shiftBig(b);
          }
          else if (expPos < 0 && bits > 0 && intPart.length <= 9) {
              mag = mulInvPow10(decInt, -decExp, b);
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
          if (typeof v === 'number')
              return Fixed.fromNumber(v);
          if (typeof v === 'string')
              return Fixed.fromString(v);
          if (typeof v === 'bigint')
              return Fixed.fromBigInt(v);
          if (v instanceof Fixed)
              return Fixed.clone(v);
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
      static sign(X) {
          return X.bn < 0n ? -1 : (X.bn > 0n ? 1 : 0);
      }
      static max(X, Y, out) {
          const src = Fixed.cmp(X, Y) >= 0 ? X : Y;
          if (out !== src)
              out.copy(src);
      }
      static min(X, Y, out) {
          const src = Fixed.cmp(X, Y) <= 0 ? X : Y;
          if (out !== src)
              out.copy(src);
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
          out.bn = (xBn << shiftBig(yBits)) / yBn;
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
      static exp(X, out) {
          const xBn = X.bn, bits = X.bits;
          out.bn = fixedExpBn(xBn, bits);
          out.bits = bits;
          out.sig = 0;
      }
      static log(X, out) {
          const xBn = X.bn, bits = X.bits;
          out.bn = fixedLogBn(xBn, bits);
          out.bits = bits;
          out.sig = 0;
      }
      static sin(X, out) {
          const xBn = X.bn, bits = X.bits;
          out.bn = fixedTrigBn(xBn, bits, false);
          out.bits = bits;
          out.sig = 0;
      }
      static cos(X, out) {
          const xBn = X.bn, bits = X.bits;
          out.bn = fixedTrigBn(xBn, bits, true);
          out.bits = bits;
          out.sig = 0;
      }
      static pow(X, Y, out) {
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
              if (yBn < 0n)
                  throw new RangeError('Fixed.pow: division by zero');
              out.bn = 0n;
              out.bits = outBits;
              out.sig = 0;
              return;
          }
          const mask = (1n << shiftBig(bits)) - 1n;
          if ((yBn & mask) === 0n) {
              const nBig = yBn >> shiftBig(bits);
              if (nBig >= -9007199254740991n && nBig <= 9007199254740991n) {
                  const work = bits + 64;
                  const sw = shiftBig(work);
                  let n = Number(nBig);
                  const negExp = n < 0;
                  if (negExp)
                      n = -n;
                  let base = xBn << 64n;
                  let res = 1n << sw;
                  while (n > 0) {
                      if (n & 1)
                          res = (res * base) >> sw;
                      n = Math.floor(n / 2);
                      if (n > 0)
                          base = (base * base) >> sw;
                  }
                  if (negExp)
                      res = divRoundHalfEven(1n << shiftBig(work << 1), res);
                  out.bn = shiftRightRoundHalfEven(res, work - outBits);
                  out.bits = outBits;
                  out.sig = 0;
                  return;
              }
          }
          if (xBn < 0n)
              throw new RangeError('Fixed.pow: negative base with non-integer exponent');
          const work = bits + 64;
          const lg = fixedLogBn(xBn << 64n, work);
          const prod = ((yBn << 64n) * lg) >> shiftBig(work);
          const res = fixedExpBn(prod, work);
          out.bn = shiftRightRoundHalfEven(res, work - outBits);
          out.bits = outBits;
          out.sig = 0;
      }
      static csqrAdd(zx, zy, cx, cy) {
          const bits = zx.bits;
          const s = shiftBig(bits);
          const rx = zx.bn;
          const ry = zy.bn;
          zx.bn = (((rx - ry) * (rx + ry)) >> s) + cx.bn;
          if (bits > 0) {
              zy.bn = ((rx * ry) >> shiftBig(bits - 1)) + cy.bn;
          }
          else {
              const xy = (rx * ry) >> s;
              zy.bn = xy + xy + cy.bn;
          }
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
      sign() { return Fixed.sign(this); }
      max(y) { Fixed.max(this, y, this); return this; }
      min(y) { Fixed.min(this, y, this); return this; }
      neg() { Fixed.neg(this, this); return this; }
      inv() { Fixed.inv(this, this); return this; }
      sqr() { Fixed.sqr(this, this); return this; }
      sqrt() { Fixed.sqrt(this, this); return this; }
      exp() { Fixed.exp(this, this); return this; }
      log() { Fixed.log(this, this); return this; }
      sin() { Fixed.sin(this, this); return this; }
      cos() { Fixed.cos(this, this); return this; }
      pow(y) { Fixed.pow(this, y, this); return this; }
      cmp(y) { return Fixed.cmp(this, y); }
      eq(y) { return Fixed.eq(this, y); }
      ne(y) { return Fixed.ne(this, y); }
      gt(y) { return Fixed.gt(this, y); }
      lt(y) { return Fixed.lt(this, y); }
      ge(y) { return Fixed.ge(this, y); }
      le(y) { return Fixed.le(this, y); }
  }
  const INV_LN2 = Math.LOG2E;
  const INV_HALF_PI = 2.0 / Math.PI;
  const TRANS_CACHE_MAX = 16;
  function cacheSet(map, key, val) {
      if (map.size >= TRANS_CACHE_MAX) {
          const oldest = map.keys().next().value;
          if (oldest !== undefined)
              map.delete(oldest);
      }
      map.set(key, val);
  }
  const _ln2BnCache = new Map();
  const _piBnCache = new Map();
  const _halfPiBnCache = new Map();
  function atanInvBn(n, bits) {
      const nn = BigInt(n);
      const n2 = nn * nn;
      let term = (1n << shiftBig(bits)) / nn;
      let sum = term;
      let k = 1n;
      while (true) {
          term = term / n2;
          if (term === 0n)
              break;
          const q = term / (2n * k + 1n);
          if (q === 0n)
              break;
          if (k & 1n)
              sum -= q;
          else
              sum += q;
          k += 1n;
      }
      return sum;
  }
  function getLn2Bn(bits) {
      let v = _ln2BnCache.get(bits);
      if (v !== undefined)
          return v;
      const w = bits + 16;
      let term = (1n << shiftBig(w)) / 3n;
      let sum = term;
      let k = 1n;
      while (true) {
          term = term / 9n;
          if (term === 0n)
              break;
          const q = term / (2n * k + 1n);
          if (q === 0n)
              break;
          sum += q;
          k += 1n;
      }
      v = ((sum << 1n) + (1n << 15n)) >> 16n;
      cacheSet(_ln2BnCache, bits, v);
      return v;
  }
  function getPiBn(bits) {
      let v = _piBnCache.get(bits);
      if (v !== undefined)
          return v;
      const w = bits + 16;
      const raw = (atanInvBn(5, w) << 4n) - (atanInvBn(239, w) << 2n);
      v = (raw + (1n << 15n)) >> 16n;
      cacheSet(_piBnCache, bits, v);
      cacheSet(_halfPiBnCache, bits, (v + 1n) >> 1n);
      return v;
  }
  function getHalfPiBn(bits) {
      let v = _halfPiBnCache.get(bits);
      if (v === undefined) {
          getPiBn(bits);
          v = _halfPiBnCache.get(bits);
      }
      return v;
  }
  const _expTableCache = new Map();
  function buildInvFact(w, minShift) {
      const arr = [];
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
          if (k * minShift + logFact >= w + 12)
              break;
          k++;
      }
      return arr;
  }
  function evalExpHornerRaw(u, w, invF) {
      const sw = shiftBig(w);
      const K = invF.length - 1;
      let s = invF[K];
      for (let k = K - 1; k >= 0; k--) {
          s = ((s * u) >> sw) + invF[k];
      }
      return s;
  }
  function getExpTable(w) {
      let tbl = _expTableCache.get(w);
      if (tbl !== undefined)
          return tbl;
      const g = 16;
      const wg = w + g;
      const swg = shiftBig(wg);
      const oneG = 1n << swg;
      const oneW = 1n << shiftBig(w);
      const half = 1n << shiftBig(g - 1);
      const sg = shiftBig(g);
      const invFg = buildInvFact(wg, 16);
      const e16 = evalExpHornerRaw(oneG >> 16n, wg, invFg);
      const buildNibble = (step) => {
          const raw = new Array(16);
          const out = new Array(16);
          raw[0] = oneG;
          out[0] = oneW;
          raw[1] = step;
          out[1] = (step + half) >> sg;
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
      let drops = null;
      if (w >= 256) {
          const K = invF.length - 1;
          drops = new Int32Array(K + 1);
          const maxDrop = Math.max(0, (w - 64) & ~63);
          for (let k = 0; k <= K; k++) {
              const d = Math.min(maxDrop, Math.max(0, (k * 17 - 24) & ~63));
              drops[k] = d;
              if (d > 0)
                  invF[k] = invF[k] >> shiftBig(d);
          }
      }
      tbl = { t0: b0.out, t1: b1.out, t2: b2.out, t3: b3.out, invF, drops };
      cacheSet(_expTableCache, w, tbl);
      return tbl;
  }
  function evalExpHorner(u, w, tbl) {
      const invF = tbl.invF;
      const K = invF.length - 1;
      if (u === 0n)
          return 1n << shiftBig(w);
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
          }
          else {
              s = ((s * u) >> sw) + invF[k];
          }
      }
      return s;
  }
  function fixedExpBn(xBn, bits) {
      if (xBn === 0n)
          return 1n << shiftBig(bits);
      const w = bits < 128 ? bits + 32 : bits;
      const xw = w === bits ? xBn : (xBn << shiftBig(w - bits));
      const ln2 = getLn2Bn(w);
      const xf = binToNumber(xw, w);
      let m;
      let r;
      if (Math.abs(xf) < 1e13) {
          m = Math.floor(xf * INV_LN2);
          r = m === 0 ? xw : xw - BigInt(m) * ln2;
          while (r < 0n) {
              r += ln2;
              m -= 1;
          }
          while (r >= ln2) {
              r -= ln2;
              m += 1;
          }
      }
      else {
          let q = xw / ln2;
          r = xw - q * ln2;
          if (r < 0n) {
              r += ln2;
              q -= 1n;
          }
          if (q < BigInt(-(w + 16)))
              return 0n;
          m = Number(q);
      }
      if (m < -(w + 16))
          return 0n;
      const tbl = getExpTable(w);
      const sw = shiftBig(w);
      const shift16 = shiftBig(w - 16);
      const idx = Number((r + (1n << shiftBig(w - 17))) >> shift16);
      const u = r - (BigInt(idx) << shift16);
      let sum = evalExpHorner(u, w, tbl);
      const i3 = idx & 15;
      const i2 = (idx >> 4) & 15;
      const i1 = (idx >> 8) & 15;
      const i0 = (idx >> 12) & 15;
      if (i3 !== 0)
          sum = (sum * tbl.t3[i3]) >> sw;
      if (i2 !== 0)
          sum = (sum * tbl.t2[i2]) >> sw;
      if (i1 !== 0)
          sum = (sum * tbl.t1[i1]) >> sw;
      if (i0 !== 0)
          sum = (sum * tbl.t0[i0]) >> sw;
      const res = m >= 0 ? (sum << shiftBig(m)) : (sum >> shiftBig(-m));
      return w === bits ? res : shiftRightRoundHalfEven(res, w - bits);
  }
  const _trigTableCache = new Map();
  function buildTrigInv(w, minShift) {
      const one = 1n << shiftBig(w + 16);
      const half = 1n << 15n;
      const invEven = [];
      const invOdd = [];
      let fact = 1n;
      let logFact = 0;
      let k = 0;
      while (true) {
          if (k > 0) {
              fact *= BigInt(2 * k - 1);
              logFact += Math.log2(2 * k - 1);
              fact *= BigInt(2 * k);
              logFact += Math.log2(2 * k);
          }
          invEven.push(((one / fact) + half) >> 16n);
          const fOdd = fact * BigInt(2 * k + 1);
          invOdd.push(((one / fOdd) + half) >> 16n);
          if (2 * k * minShift + logFact >= w + 12)
              break;
          k++;
      }
      return { invEven, invOdd };
  }
  function evalSinCosRaw(u, w, invEven, invOdd) {
      const sw = shiftBig(w);
      const one = 1n << sw;
      if (u === 0n)
          return { s: 0n, c: one };
      const u2 = (u * u) >> sw;
      if (u2 === 0n)
          return { s: u, c: one };
      const K = invEven.length - 1;
      let c = invEven[K];
      let s = invOdd[K];
      for (let k = K - 1; k >= 0; k--) {
          c = invEven[k] - ((c * u2) >> sw);
          s = invOdd[k] - ((s * u2) >> sw);
      }
      return { s: (s * u) >> sw, c };
  }
  function getTrigTable(w) {
      let tbl = _trigTableCache.get(w);
      if (tbl !== undefined)
          return tbl;
      const g = 16;
      const wg = w + g;
      const swg = shiftBig(wg);
      const oneG = 1n << swg;
      const oneW = 1n << shiftBig(w);
      const half = 1n << shiftBig(g - 1);
      const sg = shiftBig(g);
      const lvlBits = w <= 512 ? 7 : 6;
      const totBits = lvlBits * 2;
      const fineCount = 1 << lvlBits;
      const coarseCount = lvlBits === 7 ? 102 : 52;
      const invG = buildTrigInv(wg, totBits);
      const stepFine = evalSinCosRaw(oneG >> shiftBig(totBits), wg, invG.invEven, invG.invOdd);
      const buildLevel = (s1, c1, count) => {
          const rS = new Array(count);
          const rC = new Array(count);
          const S = new Array(count);
          const C = new Array(count);
          rS[0] = 0n;
          rC[0] = oneG;
          S[0] = 0n;
          C[0] = oneW;
          rS[1] = s1;
          rC[1] = c1;
          S[1] = (s1 + half) >> sg;
          C[1] = (c1 + half) >> sg;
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
      let drops = null;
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
  function fixedTrigBn(xBn, bits, wantCos) {
      if (xBn === 0n)
          return wantCos ? (1n << shiftBig(bits)) : 0n;
      const w = bits < 128 ? bits + 32 : bits;
      const xw = w === bits ? xBn : (xBn << shiftBig(w - bits));
      const halfPi = getHalfPiBn(w);
      const quarterPi = halfPi >> 1n;
      const xf = binToNumber(xw, w);
      let quad;
      let r;
      if (Math.abs(xf) < 1e13) {
          let q = Math.round(xf * INV_HALF_PI);
          r = q === 0 ? xw : xw - BigInt(q) * halfPi;
          while (r > quarterPi) {
              r -= halfPi;
              q += 1;
          }
          while (r < -quarterPi) {
              r += halfPi;
              q -= 1;
          }
          quad = ((q % 4) + 4) & 3;
      }
      else {
          let q = divRoundHalfEven(xw, halfPi);
          r = xw - q * halfPi;
          while (r > quarterPi) {
              r -= halfPi;
              q += 1n;
          }
          while (r < -quarterPi) {
              r += halfPi;
              q -= 1n;
          }
          quad = Number(q & 3n);
      }
      const neg = r < 0n;
      const ar = neg ? -r : r;
      const eff = wantCos ? ((quad + 1) & 3) : quad;
      const needCos = (eff & 1) !== 0;
      let flipSign = (eff & 2) !== 0;
      if (!needCos && neg)
          flipSign = !flipSign;
      const tbl = getTrigTable(w);
      const sw = shiftBig(w);
      const lb = tbl.lvlBits;
      const totBits = lb << 1;
      const shiftT = shiftBig(w - totBits);
      const idx = Number((ar + (1n << shiftBig(w - totBits - 1))) >> shiftT);
      const u = ar - (BigInt(idx) << shiftT);
      const j0 = idx >> lb;
      const j1 = idx & ((1 << lb) - 1);
      let sa;
      let ca;
      if (j0 === 0) {
          sa = tbl.S1[j1];
          ca = tbl.C1[j1];
      }
      else if (j1 === 0) {
          sa = tbl.S0[j0];
          ca = tbl.C0[j0];
      }
      else {
          const s0 = tbl.S0[j0], c0 = tbl.C0[j0], s1 = tbl.S1[j1], c1 = tbl.C1[j1];
          const p1 = c0 * c1;
          const p2 = s0 * s1;
          sa = ((c0 + s0) * (c1 + s1) - p1 - p2) >> sw;
          ca = (p1 - p2) >> sw;
      }
      let su;
      let cu;
      if (u === 0n) {
          su = 0n;
          cu = 1n << sw;
      }
      else {
          const u2 = (u * u) >> sw;
          if (u2 === 0n) {
              su = u;
              cu = 1n << sw;
          }
          else {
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
              }
              else {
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
                      }
                      else {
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
  const _logTableCache = new Map();
  function artanhExactBn(u, w) {
      const sw = shiftBig(w);
      const u2 = (u * u) >> sw;
      let term = u;
      let sum = u;
      for (let k = 1;; k++) {
          term = (term * u2) >> sw;
          if (term === 0n)
              break;
          const q = term / BigInt(2 * k + 1);
          if (q === 0n)
              break;
          sum += q;
      }
      return sum << 1n;
  }
  function getLogTable(w) {
      let tbl = _logTableCache.get(w);
      if (tbl !== undefined)
          return tbl;
      const g = 16;
      const wg = w + g;
      const swg = shiftBig(wg);
      const oneG = 1n << swg;
      const half = 1n << shiftBig(g - 1);
      const sg = shiftBig(g);
      const buildLevel = (base) => {
          const inv = new Array(33);
          const ln = new Array(33);
          const bBig = BigInt(base);
          const twoB = base << 1;
          for (let j = 0; j <= 32; j++) {
              inv[j] = (((bBig << swg) / BigInt(base + j)) + half) >> sg;
              if (j === 0) {
                  ln[j] = 0n;
              }
              else {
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
      const invOdd = new Array(K + 1);
      for (let k = 0; k <= K; k++) {
          invOdd[k] = (((oneG / BigInt(2 * k + 1)) + half) >> sg);
      }
      let drops = null;
      if (w >= 256) {
          drops = new Int32Array(K + 1);
          const maxDrop = Math.max(0, (w - 64) & ~63);
          for (let k = 0; k <= K; k++) {
              const d = Math.min(maxDrop, Math.max(0, (k * 34 - 24) & ~63));
              drops[k] = d;
              if (d > 0)
                  invOdd[k] = invOdd[k] >> shiftBig(d);
          }
      }
      tbl = { inv0: l0.inv, ln0: l0.ln, inv1: l1.inv, ln1: l1.ln, inv2: l2.inv, ln2: l2.ln, invOdd, drops };
      cacheSet(_logTableCache, w, tbl);
      return tbl;
  }
  function fixedLogBn(xBn, bits) {
      if (xBn <= 0n)
          throw new RangeError('Fixed.log: non-positive input');
      const w = bits < 128 ? bits + 32 : bits;
      const sw = shiftBig(w);
      const one = 1n << sw;
      if (xBn === (1n << shiftBig(bits)))
          return 0n;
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
      let res;
      if (diff === 0n) {
          res = accLn;
      }
      else {
          const u = (diff << sw) / (m + one);
          const u2 = (u * u) >> sw;
          const invOdd = tbl.invOdd;
          const K = invOdd.length - 1;
          const drops = tbl.drops;
          let s;
          if (drops === null) {
              s = invOdd[K];
              for (let k = K - 1; k >= 0; k--) {
                  s = ((s * u2) >> sw) + invOdd[k];
              }
          }
          else {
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
                  }
                  else {
                      s = ((s * u2) >> sw) + invOdd[k];
                  }
              }
          }
          res = accLn + (((s * u) >> sw) << 1n);
      }
      if (e !== 0)
          res += BigInt(e) * getLn2Bn(w);
      return w === bits ? res : shiftRightRoundHalfEven(res, w - bits);
  }

  const INV_LN2$1 = Math.LOG2E;
  const INV_HALF_PI$1 = 2.0 / Math.PI;
  const _opsCache = new WeakMap();
  function getOpsCache(ops, X) {
      let c = _opsCache.get(ops);
      if (c !== undefined)
          return c;
      const bits = ops.precisionBits(X);
      const one = ops.one();
      const expS = bits <= 106 ? 6 : 8;
      const expMinBits = expS + 1;
      const expInvF = [];
      const kTmp = ops.alloc();
      let cur = ops.alloc();
      ops.copy(one, cur);
      let logFact = 0;
      for (let k = 1;; k++) {
          if (k > 1) {
              ops.setNumber(kTmp, k);
              ops.div(cur, kTmp, cur);
              logFact += Math.log2(k);
          }
          const entry = ops.alloc();
          ops.copy(cur, entry);
          expInvF.push(entry);
          if (k * expMinBits + logFact >= bits + 12)
              break;
      }
      const cosS = bits <= 106 ? 5 : 6;
      const cosMinBits = 2 * cosS;
      const cosInvEven = [];
      ops.copy(one, cur);
      logFact = 0;
      for (let k = 1;; k++) {
          ops.setNumber(kTmp, (2 * k - 1) * (2 * k));
          ops.div(cur, kTmp, cur);
          logFact += Math.log2((2 * k - 1) * (2 * k));
          const entry = ops.alloc();
          ops.copy(cur, entry);
          cosInvEven.push(entry);
          if (k * cosMinBits + logFact >= bits + 12)
              break;
      }
      const sinM = bits <= 106 ? 3 : 4;
      const pow3 = Math.pow(3, sinM);
      const invPow3 = ops.alloc();
      ops.setNumber(kTmp, pow3);
      ops.div(one, kTmp, invPow3);
      const sinMinBits = Math.floor(sinM * 3.1699);
      const sinInvOdd = [];
      ops.copy(one, cur);
      logFact = 0;
      for (let k = 0;; k++) {
          if (k > 0) {
              ops.setNumber(kTmp, (2 * k) * (2 * k + 1));
              ops.div(cur, kTmp, cur);
              logFact += Math.log2((2 * k) * (2 * k + 1));
          }
          const entry = ops.alloc();
          ops.copy(cur, entry);
          sinInvOdd.push(entry);
          if (k * sinMinBits + logFact >= bits + 12)
              break;
      }
      const halfPi = ops.alloc();
      ops.mulPow2(ops.pi(), -1, halfPi);
      const quarterPi = ops.alloc();
      ops.mulPow2(ops.pi(), -2, quarterPi);
      const twoThirds = ops.alloc();
      ops.setNumber(kTmp, 3);
      ops.div(one, kTmp, twoThirds);
      ops.mulPow2(twoThirds, 1, twoThirds);
      c = {
          bits,
          expS, expInvF,
          cosS, cosInvEven,
          sinM, invPow3, sinInvOdd,
          halfPi, quarterPi, twoThirds,
          t0: ops.alloc(), t1: ops.alloc(), t2: ops.alloc(), t3: ops.alloc(), t4: ops.alloc(),
      };
      _opsCache.set(ops, c);
      return c;
  }
  function realExp(ops, X, out) {
      if (ops.isNaN(X)) {
          ops.setNaN(out);
          return;
      }
      if (!ops.isFinite(X)) {
          if (ops.isNeg(X))
              ops.setNumber(out, 0);
          else
              ops.setInf(out, 1);
          return;
      }
      if (ops.isZero(X)) {
          ops.copy(ops.one(), out);
          return;
      }
      const xf = ops.toNumber(X);
      if (xf > 710.0) {
          ops.setInf(out, 1);
          return;
      }
      if (xf < -750.0) {
          ops.setNumber(out, 0);
          return;
      }
      const c = getOpsCache(ops, X);
      const r = c.t0;
      const u = c.t1;
      const sum = c.t2;
      const tmp = c.t3;
      const n = Math.round(xf * INV_LN2$1);
      if (n !== 0) {
          ops.mulNumber(ops.log2(), n, tmp);
          ops.sub(X, tmp, r);
      }
      else {
          ops.copy(X, r);
      }
      const s = c.expS;
      ops.mulPow2(r, -s, u);
      const invF = c.expInvF;
      const K = invF.length - 1;
      ops.copy(invF[K], sum);
      for (let k = K - 1; k >= 0; k--) {
          ops.mul(sum, u, sum);
          ops.add(sum, invF[k], sum);
      }
      ops.mul(sum, u, sum);
      for (let i = 0; i < s; i++) {
          ops.sqr(sum, tmp);
          ops.mulPow2(sum, 1, sum);
          ops.add(sum, tmp, sum);
      }
      ops.add(sum, ops.one(), sum);
      ops.mulPow2(sum, n, out);
  }
  function realLog(ops, X, out) {
      if (ops.isNaN(X)) {
          ops.setNaN(out);
          return;
      }
      if (ops.isZero(X) || ops.isNeg(X)) {
          ops.onNegativeLog();
          if (ops.isZero(X))
              ops.setInf(out, -1);
          else
              ops.setNaN(out);
          return;
      }
      if (!ops.isFinite(X)) {
          ops.setInf(out, 1);
          return;
      }
      const c = getOpsCache(ops, X);
      const xCopy = ops.alloc();
      ops.copy(X, xCopy);
      const y = ops.alloc();
      const ey = ops.alloc();
      const num = ops.alloc();
      const den = ops.alloc();
      const r = ops.alloc();
      const r2 = ops.alloc();
      const xf = ops.toNumber(xCopy);
      let seed;
      if (Math.abs(xf - 1.0) < 1e-6) {
          ops.sub(xCopy, ops.one(), num);
          seed = Math.log1p(ops.toNumber(num));
      }
      else {
          seed = Math.log(xf);
      }
      ops.setNumber(y, Number.isFinite(seed) ? seed : 0.0);
      const maxSteps = c.bits <= 240 ? 2 : Math.ceil(Math.log(c.bits / 50) / Math.log(5)) + 1;
      for (let i = 0; i < maxSteps; i++) {
          realExp(ops, y, ey);
          ops.sub(xCopy, ey, num);
          ops.add(xCopy, ey, den);
          ops.div(num, den, r);
          const rf = Math.abs(ops.toNumber(r));
          ops.mulPow2(r, 1, num);
          if (rf > 1e-22) {
              ops.sqr(r, r2);
              ops.mul(r2, r, r2);
              ops.mul(r2, c.twoThirds, r2);
              ops.add(num, r2, num);
          }
          ops.add(y, num, y);
          if (c.bits <= 220 && rf < 1e-14)
              break;
          if (rf === 0.0)
              break;
      }
      ops.copy(y, out);
  }
  function integerPow(ops, base, exp, out) {
      let n = exp;
      const result = ops.alloc();
      const b = ops.alloc();
      ops.copy(ops.one(), result);
      ops.copy(base, b);
      if (n < 0)
          n = -n;
      while (n > 0) {
          if (n & 1)
              ops.mul(result, b, result);
          n = Math.floor(n / 2);
          if (n > 0)
              ops.sqr(b, b);
      }
      if (exp < 0)
          ops.div(ops.one(), result, out);
      else
          ops.copy(result, out);
  }
  function realPow(ops, X, Y, out) {
      if (ops.isNaN(X) || ops.isNaN(Y)) {
          ops.setNaN(out);
          return;
      }
      if (ops.isZero(Y)) {
          ops.copy(ops.one(), out);
          return;
      }
      if (ops.isZero(X)) {
          if (ops.isNeg(Y))
              ops.setInf(out, 1);
          else
              ops.setNumber(out, 0);
          return;
      }
      const yInt = ops.asSafeInt(Y);
      if (yInt !== null) {
          integerPow(ops, X, yInt, out);
          return;
      }
      if (ops.isNeg(X)) {
          ops.onNegativePow();
          ops.setNaN(out);
          return;
      }
      const lg = ops.alloc();
      const prod = ops.alloc();
      realLog(ops, X, lg);
      ops.mul(Y, lg, prod);
      realExp(ops, prod, out);
  }
  function evalCosReduced(ops, c, r, out) {
      const u = c.t1;
      const u2 = c.t2;
      const v = c.t3;
      const tmp = c.t4;
      ops.mulPow2(r, -c.cosS, u);
      ops.sqr(u, u2);
      const invE = c.cosInvEven;
      const K = invE.length - 1;
      ops.copy(invE[K], v);
      for (let k = K - 1; k >= 0; k--) {
          ops.mul(v, u2, v);
          ops.sub(invE[k], v, v);
      }
      ops.mul(v, u2, v);
      for (let i = 0; i < c.cosS; i++) {
          ops.sqr(v, tmp);
          ops.mulPow2(tmp, 1, tmp);
          ops.mulPow2(v, 2, v);
          ops.sub(v, tmp, v);
      }
      ops.sub(ops.one(), v, out);
  }
  function evalSinReduced(ops, c, r, out) {
      const u = c.t1;
      const u2 = c.t2;
      const s = c.t3;
      const tmp = c.t4;
      ops.mul(r, c.invPow3, u);
      ops.sqr(u, u2);
      const invO = c.sinInvOdd;
      const K = invO.length - 1;
      ops.copy(invO[K], s);
      for (let k = K - 1; k >= 0; k--) {
          ops.mul(s, u2, s);
          ops.sub(invO[k], s, s);
      }
      ops.mul(s, u, s);
      for (let i = 0; i < c.sinM; i++) {
          ops.sqr(s, tmp);
          ops.mul(tmp, s, tmp);
          ops.mulPow2(tmp, 2, tmp);
          ops.mulNumber(s, 3.0, s);
          ops.sub(s, tmp, s);
      }
      ops.copy(s, out);
  }
  function trigCore(ops, X, out, wantCos) {
      if (ops.isNaN(X) || !ops.isFinite(X)) {
          ops.setNaN(out);
          return;
      }
      if (ops.isZero(X)) {
          if (wantCos)
              ops.copy(ops.one(), out);
          else
              ops.setNumber(out, 0);
          return;
      }
      const c = getOpsCache(ops, X);
      const r = c.t0;
      const tmp = c.t4;
      const xf = ops.toNumber(X);
      let q;
      if (Math.abs(xf) < 1e13) {
          q = Math.round(xf * INV_HALF_PI$1);
      }
      else {
          ops.div(X, c.halfPi, tmp);
          q = ops.roundToInt(tmp);
      }
      if (q !== 0) {
          ops.mulNumber(c.halfPi, q, tmp);
          ops.sub(X, tmp, r);
      }
      else {
          ops.copy(X, r);
      }
      while (ops.cmp(r, c.quarterPi) > 0) {
          ops.sub(r, c.halfPi, r);
          q += 1;
      }
      ops.neg(c.quarterPi, tmp);
      while (ops.cmp(r, tmp) < 0) {
          ops.add(r, c.halfPi, r);
          q -= 1;
      }
      const quad = ((q % 4) + 4) & 3;
      const eff = wantCos ? ((quad + 1) & 3) : quad;
      if ((eff & 1) !== 0) {
          evalCosReduced(ops, c, r, out);
      }
      else {
          evalSinReduced(ops, c, r, out);
      }
      if ((eff & 2) !== 0)
          ops.neg(out, out);
  }
  function realSin(ops, X, out) {
      trigCore(ops, X, out, false);
  }
  function realCos(ops, X, out) {
      trigCore(ops, X, out, true);
  }
  function parseSpecialFloat(s) {
      const t = s.trim();
      if (t === 'NaN' || t === '+NaN' || t === '-NaN')
          return NaN;
      if (t === 'Infinity' || t === '+Infinity')
          return Infinity;
      if (t === '-Infinity')
          return -Infinity;
      return null;
  }
  const DECIMAL_RE = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;
  function isDecimalString(s) {
      return DECIMAL_RE.test(s.trim());
  }
  function invalidNumber(kind, str) {
      throw new Error(`${kind}: invalid number "${str}"`);
  }

  const SPLITTER = 134217729.0;
  const LN2_DECIMAL = '0.693147180559945309417232121458176568075500134360255254120680009493393621969694715605863326996418687542';
  const LOG10_2$1 = Math.LOG10E * Math.LN2;
  const _f64Buf$1 = new ArrayBuffer(8);
  const _f64View = new Float64Array(_f64Buf$1);
  const _u32View = new Uint32Array(_f64Buf$1);
  const _isLittleEndian = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;
  const _hiWordIdx = _isLittleEndian ? 1 : 0;
  const _loWordIdx = 1 - _hiWordIdx;
  const _frexpTmp$1 = { m: 0.0, e: 0 };
  const _hexLeadBits = {
      '0': 0, '1': 1, '2': 2, '3': 2, '4': 3, '5': 3, '6': 3, '7': 3,
      '8': 4, '9': 4, a: 4, b: 4, c: 4, d: 4, e: 4, f: 4,
  };
  function bigIntBitLength(mag) {
      if (mag === 0n)
          return 0;
      const hex = mag.toString(16);
      return ((hex.length - 1) << 2) + _hexLeadBits[hex[0]];
  }
  function bigIntFixedToF64(value, fracBits) {
      if (value === 0n)
          return 0.0;
      const neg = value < 0n;
      const mag = neg ? -value : value;
      const bl = bigIntBitLength(mag);
      const drop = bl > 53 ? bl - 53 : 0;
      const sig = drop > 0 ? mag >> BigInt(drop) : mag;
      const exp = drop - fracBits;
      let scaled;
      if (exp >= -1000 && exp <= 1000) {
          scaled = Number(sig) * Math.pow(2, exp);
      }
      else {
          const half = exp >> 1;
          scaled = Number(sig) * Math.pow(2, half) * Math.pow(2, exp - half);
      }
      return neg ? -scaled : scaled;
  }
  let _f64Mant = 0n;
  let _f64Divex = 0;
  function f64ToBigIntParts(v) {
      if (!Number.isFinite(v) || v === 0.0)
          return false;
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
  function frexpScalar(v, out) {
      if (v === 0.0 || !Number.isFinite(v)) {
          out.m = 0.0;
          out.e = 0;
          return out;
      }
      const neg = v < 0.0;
      const a = neg ? -v : v;
      let e = Math.floor(Math.log2(a)) + 1;
      let m = a * Math.pow(2.0, -e);
      if (m >= 1.0) {
          m *= 0.5;
          e += 1;
      }
      else if (m < 0.5) {
          m *= 2.0;
          e -= 1;
      }
      out.m = neg ? -m : m;
      out.e = e;
      return out;
  }
  function log10AbsScalar(v) {
      const a = Math.abs(v);
      if (!(a > 0.0))
          return -Infinity;
      frexpScalar(a, _frexpTmp$1);
      return (Math.log2(_frexpTmp$1.m) + _frexpTmp$1.e) * LOG10_2$1;
  }
  function negLog10AbsScalar(v) {
      const lg = -log10AbsScalar(v);
      if (!Number.isFinite(lg))
          return null;
      const nearest = Math.round(lg);
      return Math.abs(lg - nearest) < 1e-9 ? nearest : lg;
  }
  function limbsToExactBigInt(x0, x1, x2, x3) {
      const m0 = f64ToBigIntParts(x0) ? _f64Mant : 0n, d0 = _f64Divex;
      const m1 = f64ToBigIntParts(x1) ? _f64Mant : 0n, d1 = _f64Divex;
      const m2 = f64ToBigIntParts(x2) ? _f64Mant : 0n, d2 = _f64Divex;
      const m3 = f64ToBigIntParts(x3) ? _f64Mant : 0n, d3 = _f64Divex;
      let bits = m0 !== 0n ? d0 : 0;
      if (m1 !== 0n && d1 > bits)
          bits = d1;
      if (m2 !== 0n && d2 > bits)
          bits = d2;
      if (m3 !== 0n && d3 > bits)
          bits = d3;
      if (bits < 0)
          bits = 0;
      let bn = 0n;
      if (m0 !== 0n)
          bn += bits > d0 ? (m0 << BigInt(bits - d0)) : m0;
      if (m1 !== 0n)
          bn += bits > d1 ? (m1 << BigInt(bits - d1)) : m1;
      if (m2 !== 0n)
          bn += bits > d2 ? (m2 << BigInt(bits - d2)) : m2;
      if (m3 !== 0n)
          bn += bits > d3 ? (m3 << BigInt(bits - d3)) : m3;
      return { bn, bits };
  }
  function parseDecimalToBigIntFixed(str, precDigits) {
      const s = str.trim();
      const m = /^([+-]?)(?:(\d+)(?:\.(\d*))?|\.(\d+))(?:[eE]([+-]?\d+))?$/.exec(s);
      if (!m) {
          if (s.includes('Infinity'))
              return { kind: 2, sign: s[0] === '-' ? -1 : 1, bn: 0n, bits: 0 };
          return { kind: 3, sign: 1, bn: 0n, bits: 0 };
      }
      const neg = m[1] === '-';
      const sign = neg ? -1 : 1;
      const intPart = m[2] || '';
      const fracPart = m[3] || m[4] || '';
      const exp10 = m[5] ? parseInt(m[5], 10) : 0;
      const rawDigits = (intPart + fracPart).replace(/^0+/, '');
      if (!rawDigits)
          return { kind: 1, sign, bn: 0n, bits: 0 };
      const decExp = exp10 - fracPart.length;
      const mag10 = decExp + rawDigits.length - 1;
      if (mag10 < -308)
          return { kind: 1, sign, bn: 0n, bits: 0 };
      if (mag10 > 308)
          return { kind: 2, sign, bn: 0n, bits: 0 };
      const bits = Math.max(64, Math.ceil((precDigits - mag10) * 3.321928094887362) + 16);
      const decInt = BigInt(rawDigits);
      let mag;
      if (decExp >= 0) {
          mag = (decInt * pow10(decExp)) << BigInt(bits);
      }
      else {
          mag = divRoundHalfEven(decInt << BigInt(bits), pow10(-decExp));
      }
      return { kind: 0, sign, bn: neg ? -mag : mag, bits };
  }
  const P10_HI = new Float64Array(617);
  const P10_LO = new Float64Array(617);
  const _scanChunks = new Float64Array(8);
  let _scanChunkCount = 0;
  let _scanNeg = false;
  let _scanSig = 0;
  let _scanMag10 = 0;
  let _scanLastLen = 0;
  function scanPlainDecimal(s, maxSig) {
      _scanChunkCount = 0;
      _scanNeg = false;
      _scanSig = 0;
      _scanMag10 = 0;
      _scanLastLen = 0;
      const n = s.length;
      if (n === 0)
          return 3;
      let i = 0;
      let c = s.charCodeAt(0);
      if (c === 45) {
          _scanNeg = true;
          i = 1;
      }
      else if (c === 43)
          i = 1;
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
              if (!seenDot)
                  intDigits++;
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
              if (_scanSig > maxSig)
                  return 2;
              chunk = chunk * 10 + d;
              chunkLen++;
              if (chunkLen === 15) {
                  _scanChunks[_scanChunkCount++] = chunk;
                  chunk = 0;
                  chunkLen = 0;
              }
          }
          else if (c === 46 && !seenDot) {
              seenDot = true;
          }
          else {
              return 2;
          }
      }
      if (!seenDigit)
          return 3;
      if (leading)
          return 1;
      if (chunkLen > 0) {
          _scanChunks[_scanChunkCount++] = chunk;
          _scanLastLen = chunkLen;
      }
      else {
          _scanLastLen = 15;
      }
      const dotPos = intDigits;
      _scanMag10 = firstSig < dotPos ? (dotPos - firstSig - 1) : -(firstSig - dotPos + 1);
      return 0;
  }
  function assembleDecimal(neg, exp10, raw, d, forceScientific, keepTrailingZeros) {
      const trimmed = keepTrailingZeros
          ? (raw.length < d ? raw + '0'.repeat(d - raw.length) : raw)
          : (raw.replace(/0+$/, '') || '0');
      const sign = neg ? '-' : '';
      if (forceScientific || exp10 < -300 || exp10 >= 300) {
          const mant = trimmed.length > 1 ? `${trimmed[0]}.${trimmed.slice(1)}` : trimmed;
          return `${sign}${mant}e${exp10}`;
      }
      const dotPos = exp10 + 1;
      if (dotPos <= 0)
          return `${sign}0.${'0'.repeat(-dotPos)}${trimmed}`;
      if (dotPos >= trimmed.length)
          return `${sign}${trimmed}${'0'.repeat(dotPos - trimmed.length)}`;
      return `${sign}${trimmed.slice(0, dotPos)}.${trimmed.slice(dotPos)}`;
  }
  function needsTrim(s) {
      const n = s.length;
      if (n === 0)
          return false;
      const a = s.charCodeAt(0);
      const b = s.charCodeAt(n - 1);
      return a <= 32 || b <= 32;
  }
  function cmpDoublePow10(hi, lo, e) {
      const idx = 308 + e;
      const pHi = P10_HI[idx];
      const pLo = P10_LO[idx];
      if (hi > pHi)
          return 1;
      if (hi < pHi)
          return -1;
      if (lo > pLo)
          return 1;
      if (lo < pLo)
          return -1;
      return 0;
  }
  function floorLog10Double(hi, lo) {
      let e = Math.floor(Math.log10(hi));
      if (e < -308)
          e = -308;
      if (e > 308)
          e = 308;
      if (cmpDoublePow10(hi, lo, e) < 0)
          e--;
      else if (e < 308 && cmpDoublePow10(hi, lo, e + 1) >= 0)
          e++;
      return e;
  }
  function formatLimbsExact(x0, x1, x2, x3, d, forceScientific, keepTrailingZeros) {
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
  function padDigits(n, width) {
      const s = String(n);
      return s.length < width ? '0'.repeat(width - s.length) + s : s;
  }
  function extractFloor(hi, lo) {
      let ip = Math.floor(hi);
      const frac = (hi - ip) + lo;
      if (frac < 0.0)
          ip -= 1;
      else if (frac >= 1.0)
          ip += 1;
      return ip;
  }
  function applyDigitCarry(raw, d, exp10) {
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
  function roundHalfEvenDigit(ip, frac) {
      const dist = frac - 0.5;
      if (dist > -1e-4 && dist < 1e-4)
          return { value: ip, tie: true };
      if (frac > 0.5 || (frac === 0.5 && (ip % 2) !== 0))
          return { value: ip + 1, tie: false };
      return { value: ip, tie: false };
  }
  let HI = 0.0, LO = 0.0;
  function twoSum(a, b, out) {
      const s = a + b;
      const b1 = s - a;
      HI = s;
      LO = (b - b1) + (a - (s - b1));
      out.hi = HI;
      out.lo = LO;
  }
  function twoProd(a, b, out) {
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
  function oneSqr(a, out) {
      let t = SPLITTER * a;
      const ah = t + (a - t), al = a - ah;
      t = a * a;
      const hl = al * ah;
      HI = t;
      LO = ((ah * ah - t) + hl + hl) + al * al;
      out.hi = HI;
      out.lo = LO;
  }
  class F64 {
      constructor(x = 0.0) {
          this.x = x;
      }
      static get MAX_ORBIT_DIGITS() { return 15; }
      static get DIGITS() { return 15; }
      set(x) {
          this.x = x;
          return this;
      }
      copy(X) {
          this.x = X.x;
          return this;
      }
      static clone(X) {
          return new F64(X.x);
      }
      static fromNumber(x) {
          return new F64(x);
      }
      static fromString(s) {
          const special = parseSpecialFloat(s);
          if (special !== null)
              return new F64(special);
          if (!isDecimalString(s))
              invalidNumber('F64.fromString', s);
          return new F64(Number(s.trim()));
      }
      static from(v) {
          if (typeof v === 'number')
              return new F64(v);
          if (typeof v === 'string')
              return F64.fromString(v);
          if (typeof v === 'bigint')
              return new F64(Number(v));
          if (v instanceof F64)
              return F64.clone(v);
          if (v && typeof v.bn === 'bigint' && typeof v.bits === 'number') {
              return new F64(bigIntFixedToF64(v.bn, v.bits));
          }
          if (v && typeof v.x === 'number' && typeof v.hi !== 'number' && typeof v.x0 !== 'number') {
              return new F64(v.x);
          }
          if (v && typeof v.hi === 'number' && typeof v.lo === 'number') {
              return new F64(v.hi + v.lo);
          }
          if (v && typeof v.x0 === 'number')
              return new F64(v.x0);
          return F64.fromString(String(v));
      }
      toNumber() { return this.x; }
      toBigIntFixed(bits) {
          if (!f64ToBigIntParts(this.x))
              return 0n;
          const delta = bits - _f64Divex;
          return delta === 0 ? _f64Mant : (delta > 0 ? (_f64Mant << BigInt(delta)) : (_f64Mant >> BigInt(-delta)));
      }
      frexp(out) {
          return frexpScalar(this.x, out);
      }
      log10Abs() { return log10AbsScalar(this.x); }
      negLog10Abs() { return negLog10AbsScalar(this.x); }
      toScientific(digits) {
          const d = digits !== undefined ? Math.max(1, digits | 0) : 15;
          return this.x.toExponential(Math.max(0, d - 1));
      }
      toExponential(precision) {
          return precision !== undefined ? this.x.toExponential(precision) : this.x.toExponential();
      }
      toString(digits) {
          if (digits !== undefined)
              return this.x.toPrecision(Math.max(1, digits | 0));
          return String(this.x);
      }
      static roundToDigits(X, _digits) { return F64.clone(X); }
      static trimToDigits(X, digits) {
          if (X.x === 0.0)
              return new F64(0.0);
          return F64.fromString(X.toString(Math.max(2, Math.min(15, digits | 0))));
      }
      static deltaDivScale(a, b, scaleM, scaleE) {
          const d = a.x - b.x;
          if (d === 0.0)
              return 0.0;
          return (d / scaleM) * Math.pow(2, -scaleE);
      }
      static isZero(X) { return X.x === 0.0; }
      static cmp(X, Y) { return X.x < Y.x ? -1 : (X.x > Y.x ? 1 : 0); }
      static eq(X, Y) { return X.x === Y.x; }
      static ne(X, Y) { return X.x !== Y.x; }
      static gt(X, Y) { return X.x > Y.x; }
      static lt(X, Y) { return X.x < Y.x; }
      static ge(X, Y) { return X.x >= Y.x; }
      static le(X, Y) { return X.x <= Y.x; }
      static add(X, Y, out) { out.x = X.x + Y.x; }
      static sub(X, Y, out) { out.x = X.x - Y.x; }
      static mul(X, Y, out) { out.x = X.x * Y.x; }
      static div(X, Y, out) { out.x = X.x / Y.x; }
      static addNumber(X, f, out) { out.x = X.x + f; }
      static subNumber(X, f, out) { out.x = X.x - f; }
      static mulNumber(X, f, out) { out.x = X.x * f; }
      static divNumber(X, f, out) { out.x = X.x / f; }
      static abs(X, out) { out.x = Math.abs(X.x); }
      static sign(X) { return X.x > 0.0 ? 1 : (X.x < 0.0 ? -1 : 0); }
      static max(X, Y, out) {
          if (Number.isNaN(X.x) || Number.isNaN(Y.x)) {
              out.x = NaN;
              return;
          }
          out.x = X.x >= Y.x ? X.x : Y.x;
      }
      static min(X, Y, out) {
          if (Number.isNaN(X.x) || Number.isNaN(Y.x)) {
              out.x = NaN;
              return;
          }
          out.x = X.x <= Y.x ? X.x : Y.x;
      }
      static neg(X, out) { out.x = -X.x; }
      static inv(X, out) { out.x = 1.0 / X.x; }
      static sqr(X, out) { out.x = X.x * X.x; }
      static sqrt(X, out) { out.x = Math.sqrt(X.x); }
      static exp(X, out) { out.x = Math.exp(X.x); }
      static log(X, out) { out.x = Math.log(X.x); }
      static sin(X, out) { out.x = Math.sin(X.x); }
      static cos(X, out) { out.x = Math.cos(X.x); }
      static pow(X, Y, out) { out.x = Math.pow(X.x, Y.x); }
      static csqrAdd(zx, zy, cx, cy) {
          const x = zx.x, y = zy.x;
          zx.x = x * x - y * y + cx.x;
          zy.x = 2.0 * x * y + cy.x;
      }
      static get Zero() { return _S_ZERO; }
      static get One() { return _S_ONE; }
      static get Pi() { return _S_PI; }
      static get E() { return _S_E; }
      static get Log2() { return _S_LOG2; }
      isZero() { return this.x === 0.0; }
      add(y) { this.x += y.x; return this; }
      sub(y) { this.x -= y.x; return this; }
      mul(y) { this.x *= y.x; return this; }
      div(y) { this.x /= y.x; return this; }
      addFrom(v) { this.x += F64.from(v).x; return this; }
      subFrom(v) { this.x -= F64.from(v).x; return this; }
      mulFrom(v) { this.x *= F64.from(v).x; return this; }
      divFrom(v) { this.x /= F64.from(v).x; return this; }
      addNumber(f) { this.x += f; return this; }
      subNumber(f) { this.x -= f; return this; }
      mulNumber(f) { this.x *= f; return this; }
      divNumber(f) { this.x /= f; return this; }
      abs() { this.x = Math.abs(this.x); return this; }
      sign() { return F64.sign(this); }
      max(y) { F64.max(this, y, this); return this; }
      min(y) { F64.min(this, y, this); return this; }
      neg() { this.x = -this.x; return this; }
      inv() { this.x = 1.0 / this.x; return this; }
      sqr() { this.x *= this.x; return this; }
      sqrt() { this.x = Math.sqrt(this.x); return this; }
      exp() { this.x = Math.exp(this.x); return this; }
      log() { this.x = Math.log(this.x); return this; }
      sin() { this.x = Math.sin(this.x); return this; }
      cos() { this.x = Math.cos(this.x); return this; }
      pow(y) { this.x = Math.pow(this.x, y.x); return this; }
      cmp(y) { return F64.cmp(this, y); }
      eq(y) { return this.x === y.x; }
      ne(y) { return this.x !== y.x; }
      gt(y) { return this.x > y.x; }
      lt(y) { return this.x < y.x; }
      ge(y) { return this.x >= y.x; }
      le(y) { return this.x <= y.x; }
  }
  const _S_ZERO = Object.freeze(new F64(0.0));
  const _S_ONE = Object.freeze(new F64(1.0));
  const _S_PI = Object.freeze(new F64(Math.PI));
  const _S_E = Object.freeze(new F64(Math.E));
  const _S_LOG2 = Object.freeze(new F64(Math.LN2));
  function scalePow2(x, k) {
      if (x === 0.0 || k === 0 || !Number.isFinite(x))
          return x;
      let v = x;
      let e = k;
      while (e > 1000) {
          v *= 2 ** 1000;
          e -= 1000;
      }
      while (e < -1000) {
          v *= 2 ** -1000;
          e += 1000;
      }
      return v * (2 ** e);
  }
  function asSafeIntFromNumber(n) {
      if (!Number.isFinite(n) || !Number.isInteger(n) || Math.abs(n) > Number.MAX_SAFE_INTEGER)
          return null;
      return n;
  }

  function doubleMulPow10(X, e, out) {
      if (e === 0) {
          out.copy(X);
          return;
      }
      const idx = 308 + e;
      _p10D.hi = P10_HI[idx];
      _p10D.lo = P10_LO[idx];
      F64x2.mul(X, _p10D, out);
  }
  function combineDoubleChunks(out) {
      const n = _scanChunkCount;
      out.set(_scanChunks[0], 0.0);
      for (let i = 1; i < n; i++) {
          const len = i === n - 1 ? _scanLastLen : 15;
          F64x2.mulNumber(out, P10_HI[308 + len], out);
          F64x2.addNumber(out, _scanChunks[i], out);
      }
      const scale = _scanMag10 - _scanSig + 1;
      if (scale !== 0)
          doubleMulPow10(out, scale, out);
      if (_scanNeg)
          F64x2.neg(out, out);
  }
  function tryParseDoublePlain(s) {
      const kind = scanPlainDecimal(s, 32);
      if (kind === 2)
          return null;
      const out = new F64x2();
      if (kind === 1)
          return out.set(_scanNeg ? -0.0 : 0.0, 0.0);
      if (kind === 3)
          invalidNumber('F64x2.fromString', s);
      if (_scanMag10 < -308)
          return out.set(_scanNeg ? -0.0 : 0.0, 0.0);
      if (_scanMag10 > 308) {
          const inf = _scanNeg ? -Infinity : Infinity;
          return out.set(inf, inf);
      }
      const scale = _scanMag10 - _scanSig + 1;
      if (scale < -308 || scale > 308)
          return null;
      combineDoubleChunks(out);
      return out;
  }
  function formatDoubleFast(X, d, forceScientific, keepTrailingZeros) {
      if (d > 29)
          return null;
      const hi = X.hi;
      if (hi === 0.0 || !Number.isFinite(hi))
          return null;
      const neg = hi < 0.0;
      _fmtD.hi = neg ? -hi : hi;
      _fmtD.lo = neg ? -X.lo : X.lo;
      let exp10 = floorLog10Double(_fmtD.hi, _fmtD.lo);
      if (exp10 < -290 || exp10 > 290)
          return null;
      const lead = d < 15 ? d : 15;
      doubleMulPow10(_fmtD, (lead - 1) - exp10, _fmtD);
      if (cmpDoublePow10(_fmtD.hi, _fmtD.lo, lead) >= 0) {
          F64x2.mulNumber(_fmtD, 0.1, _fmtD);
          exp10++;
      }
      else if (cmpDoublePow10(_fmtD.hi, _fmtD.lo, lead - 1) < 0) {
          F64x2.mulNumber(_fmtD, 10, _fmtD);
          exp10--;
      }
      let raw = '';
      let left = d;
      while (left > 0) {
          const width = left < 15 ? left : 15;
          if (raw.length > 0)
              F64x2.mulNumber(_fmtD, P10_HI[308 + width], _fmtD);
          let ip = extractFloor(_fmtD.hi, _fmtD.lo);
          F64x2.subNumber(_fmtD, ip, _fmtD);
          left -= width;
          if (left === 0) {
              const frac = _fmtD.hi + _fmtD.lo;
              const rounded = roundHalfEvenDigit(ip, frac);
              if (rounded.tie)
                  return null;
              ip = rounded.value;
              if (ip >= P10_HI[308 + width]) {
                  const carried = applyDigitCarry(raw + '9'.repeat(width), d, exp10);
                  raw = carried.raw;
                  exp10 = carried.exp10;
              }
              else {
                  raw += padDigits(ip, width);
              }
          }
          else {
              raw += padDigits(ip, width);
          }
      }
      return assembleDecimal(neg, exp10, raw, d, forceScientific, keepTrailingZeros);
  }
  class F64x2 {
      constructor(hi = 0.0, lo = 0.0) {
          this.hi = hi;
          this.lo = lo;
      }
      static get MAX_ORBIT_DIGITS() { return 26; }
      static get DIGITS() { return 31; }
      set(hi, lo = 0.0) {
          this.hi = hi;
          this.lo = lo;
          return this;
      }
      copy(X) {
          this.hi = X.hi;
          this.lo = X.lo;
          return this;
      }
      static clone(X) {
          return new F64x2(X.hi, X.lo);
      }
      static fromNumber(x) {
          return new F64x2(x, 0.0);
      }
      static fromParts(hi, lo, out) {
          const s = hi + lo;
          const e = lo - (s - hi);
          return out.set(s, e);
      }
      static fromSum(a, b, out) {
          twoSum(a, b, out);
          return out;
      }
      static fromMul(a, b, out) {
          twoProd(a, b, out);
          return out;
      }
      static fromSqr(a, out) {
          oneSqr(a, out);
          return out;
      }
      static fromBigIntFixed(bn, bits, out) {
          const dst = out;
          if (bn === 0n)
              return dst.set(0.0, 0.0);
          const hi = bigIntFixedToF64(bn, bits);
          if (!Number.isFinite(hi) || hi === 0.0)
              return dst.set(hi, 0.0);
          if (!f64ToBigIntParts(hi))
              return dst.set(hi, 0.0);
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
      static fromFixed(v, out) {
          F64x2.fromInto(v, out);
          return out;
      }
      static fromInto(v, out) {
          if (typeof v === 'number')
              return out.set(v, 0.0);
          if (typeof v === 'string') {
              const parsed = F64x2.fromString(v);
              return out.copy(parsed);
          }
          if (typeof v === 'bigint')
              return F64x2.fromBigIntFixed(v, 0, out);
          if (v instanceof F64x2)
              return out.copy(v);
          if (v instanceof F64)
              return out.set(v.x, 0.0);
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
      static from(v) {
          const out = new F64x2();
          F64x2.fromInto(v, out);
          return out;
      }
      static fromString(s) {
          const trimmed = needsTrim(s) ? s.trim() : s;
          const special = parseSpecialFloat(trimmed);
          if (special !== null) {
              const dst = new F64x2();
              return Number.isNaN(special) ? dst.set(NaN, NaN) : dst.set(special, 0.0);
          }
          const fast = tryParseDoublePlain(trimmed);
          if (fast !== null)
              return fast;
          if (!isDecimalString(trimmed))
              invalidNumber('F64x2.fromString', s);
          const dst = new F64x2();
          s = trimmed;
          const first = s[0];
          const isPositive = first !== '-';
          if (first === '+' || first === '-')
              s = s.slice(1);
          if (s.includes('Infinity')) {
              const inf = isPositive ? Infinity : -Infinity;
              return dst.set(inf, inf);
          }
          const rex = /^(\d*\.?\d+)(?:[eE]([-+]?\d+))?$/.exec(s);
          if (!rex)
              invalidNumber('F64x2.fromString', trimmed);
          const digits = rex[1].replace('.', '');
          const exp = rex[2] !== undefined ? parseInt(rex[2], 10) : 0;
          let dotId = rex[0].indexOf('.');
          if (dotId === -1)
              dotId = digits.length;
          if (exp + dotId - 1 < -308)
              return dst.set(isPositive ? 0.0 : -0.0, 0.0);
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
          if (!isPositive)
              F64x2.neg(dst, dst);
          return dst;
      }
      toNumber() {
          return this.hi + this.lo;
      }
      toParts(out) {
          out[0] = this.hi;
          out[1] = this.lo;
          return out;
      }
      toBigIntFixed(bits) {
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
      frexp(out) {
          return frexpScalar(this.hi + this.lo, out);
      }
      log10Abs() {
          return log10AbsScalar(this.hi + this.lo);
      }
      negLog10Abs() {
          return negLog10AbsScalar(this.hi + this.lo);
      }
      static deltaDivScale(a, b, scaleM, scaleE) {
          const dh = a.hi - b.hi;
          const d = dh + (a.lo - b.lo);
          if (d === 0.0)
              return 0.0;
          return (d / scaleM) * Math.pow(2, -scaleE);
      }
      privateFormat(digits, forceScientific) {
          if (Number.isNaN(this.hi))
              return 'NaN';
          if (!Number.isFinite(this.hi))
              return this.hi > 0 ? 'Infinity' : '-Infinity';
          if (this.hi === 0.0 && this.lo === 0.0)
              return '0';
          const d = digits !== undefined ? Math.max(1, Math.min(34, digits | 0)) : (this.lo === 0.0 ? 16 : 31);
          const fast = formatDoubleFast(this, d, forceScientific, digits !== undefined);
          if (fast !== null)
              return fast;
          return formatLimbsExact(this.hi, this.lo, 0.0, 0.0, d, forceScientific, digits !== undefined);
      }
      toScientific(digits) {
          return this.privateFormat(digits, true);
      }
      toExponential(precision) {
          return this.privateFormat(precision !== undefined ? precision + 1 : undefined, true);
      }
      toString(digits) {
          return this.privateFormat(digits, false);
      }
      static roundToDigits(X, _digits) {
          return F64x2.clone(X);
      }
      static trimToDigits(X, digits) {
          if (X.hi === 0.0 && X.lo === 0.0)
              return new F64x2(0.0, 0.0);
          return F64x2.fromString(X.toString(Math.max(2, Math.min(31, digits | 0))));
      }
      static add(X, Y, out) {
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
      static sub(X, Y, out) {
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
      static fastAdd(X, Y, out) {
          const xh = X.hi, yh = Y.hi;
          const sh = xh + yh;
          const sb = sh - xh;
          const sl = ((yh - sb) + (xh - (sh - sb))) + (X.lo + Y.lo);
          const rh = sh + sl;
          out.hi = rh;
          out.lo = sl - (rh - sh);
      }
      static fastSub(X, Y, out) {
          const xh = X.hi, nyh = -Y.hi;
          const sh = xh + nyh;
          const sb = sh - xh;
          const sl = ((nyh - sb) + (xh - (sh - sb))) + (X.lo - Y.lo);
          const rh = sh + sl;
          out.hi = rh;
          out.lo = sl - (rh - sh);
      }
      static mul(X, Y, out) {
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
      static div(X, Y, out) {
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
      static addNumber(X, f, out) {
          const xh = X.hi;
          const sh = xh + f;
          const sb = sh - xh;
          const sl = ((f - sb) + (xh - (sh - sb))) + X.lo;
          const rh = sh + sl;
          out.hi = rh;
          out.lo = sl - (rh - sh);
      }
      static subNumber(X, f, out) {
          const xh = X.hi, nf = -f;
          const sh = xh + nf;
          const sb = sh - xh;
          const sl = ((nf - sb) + (xh - (sh - sb))) + X.lo;
          const rh = sh + sl;
          out.hi = rh;
          out.lo = sl - (rh - sh);
      }
      static mulNumber(X, f, out) {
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
      static divNumber(X, f, out) {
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
      static abs(X, out) {
          if (X.hi < 0.0) {
              out.hi = -X.hi;
              out.lo = -X.lo;
          }
          else if (out !== X) {
              out.hi = X.hi;
              out.lo = X.lo;
          }
      }
      static sign(X) {
          if (X.hi > 0.0 || (X.hi === 0.0 && X.lo > 0.0))
              return 1;
          if (X.hi < 0.0 || (X.hi === 0.0 && X.lo < 0.0))
              return -1;
          return 0;
      }
      static max(X, Y, out) {
          if (Number.isNaN(X.hi) || Number.isNaN(Y.hi)) {
              out.set(NaN, NaN);
              return;
          }
          const src = F64x2.cmp(X, Y) >= 0 ? X : Y;
          if (out !== src) {
              out.hi = src.hi;
              out.lo = src.lo;
          }
      }
      static min(X, Y, out) {
          if (Number.isNaN(X.hi) || Number.isNaN(Y.hi)) {
              out.set(NaN, NaN);
              return;
          }
          const src = F64x2.cmp(X, Y) <= 0 ? X : Y;
          if (out !== src) {
              out.hi = src.hi;
              out.lo = src.lo;
          }
      }
      static neg(X, out) {
          out.hi = -X.hi;
          out.lo = -X.lo;
      }
      static inv(X, out) {
          const xh = X.hi;
          const s = 1.0 / xh;
          F64x2.mulNumber(X, s, _invTmp);
          const zl = (1.0 - _invTmp.hi - _invTmp.lo) / xh;
          const rh = s + zl;
          out.hi = rh;
          out.lo = zl - (rh - s);
      }
      static sqr(X, out) {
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
      static sqrt(X, out) {
          const xh = X.hi, xl = X.lo;
          if (xh === 0.0 && xl === 0.0) {
              out.set(0.0, 0.0);
              return;
          }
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
      static exp(X, out) { realExp(doubleOps, X, out); }
      static log(X, out) { realLog(doubleOps, X, out); }
      static sin(X, out) { realSin(doubleOps, X, out); }
      static cos(X, out) { realCos(doubleOps, X, out); }
      static pow(X, Y, out) { realPow(doubleOps, X, Y, out); }
      static csqrAdd(zx, zy, cx, cy) {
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
          sh = nxh + cx.hi;
          sb = sh - nxh;
          sl = ((cx.hi - sb) + (nxh - (sh - sb))) + (nxl + cx.lo);
          nxh = sh + sl;
          nxl = sl - (nxh - sh);
          sh = xyh + cy.hi;
          sb = sh - xyh;
          sl = ((cy.hi - sb) + (xyh - (sh - sb))) + (xyl + cy.lo);
          const nyh = sh + sl, nyl = sl - (nyh - sh);
          zx.hi = nxh;
          zx.lo = nxl;
          zy.hi = nyh;
          zy.lo = nyl;
      }
      static isZero(X) { return X.hi === 0.0 && X.lo === 0.0; }
      static cmp(X, Y) {
          if (X.hi !== Y.hi)
              return X.hi < Y.hi ? -1 : 1;
          if (X.lo !== Y.lo)
              return X.lo < Y.lo ? -1 : 1;
          return 0;
      }
      static eq(X, Y) { return X.hi === Y.hi && X.lo === Y.lo; }
      static ne(X, Y) { return X.hi !== Y.hi || X.lo !== Y.lo; }
      static gt(X, Y) { return X.hi > Y.hi || (X.hi === Y.hi && X.lo > Y.lo); }
      static lt(X, Y) { return X.hi < Y.hi || (X.hi === Y.hi && X.lo < Y.lo); }
      static ge(X, Y) { return X.hi > Y.hi || (X.hi === Y.hi && X.lo >= Y.lo); }
      static le(X, Y) { return X.hi < Y.hi || (X.hi === Y.hi && X.lo <= Y.lo); }
      static get Zero() { return _D_ZERO; }
      static get One() { return _D_ONE; }
      static get Pi() { return _D_PI; }
      static get E() { return _D_E; }
      static get Log2() {
          if (_D_LOG2 === undefined)
              _D_LOG2 = Object.freeze(F64x2.fromString(LN2_DECIMAL));
          return _D_LOG2;
      }
      isZero() { return this.hi === 0.0 && this.lo === 0.0; }
      add(other) { F64x2.add(this, other, this); return this; }
      sub(other) { F64x2.sub(this, other, this); return this; }
      mul(other) { F64x2.mul(this, other, this); return this; }
      div(other) { F64x2.div(this, other, this); return this; }
      addFrom(v) { F64x2.add(this, F64x2.from(v), this); return this; }
      subFrom(v) { F64x2.sub(this, F64x2.from(v), this); return this; }
      mulFrom(v) { F64x2.mul(this, F64x2.from(v), this); return this; }
      divFrom(v) { F64x2.div(this, F64x2.from(v), this); return this; }
      addNumber(f) { F64x2.addNumber(this, f, this); return this; }
      subNumber(f) { F64x2.subNumber(this, f, this); return this; }
      mulNumber(f) { F64x2.mulNumber(this, f, this); return this; }
      divNumber(f) { F64x2.divNumber(this, f, this); return this; }
      cmp(other) { return F64x2.cmp(this, other); }
      eq(other) { return this.cmp(other) === 0; }
      ne(other) { return this.cmp(other) !== 0; }
      gt(other) { return this.cmp(other) > 0; }
      lt(other) { return this.cmp(other) < 0; }
      ge(other) { return this.cmp(other) >= 0; }
      le(other) { return this.cmp(other) <= 0; }
      abs() { F64x2.abs(this, this); return this; }
      sign() { return F64x2.sign(this); }
      max(y) { F64x2.max(this, y, this); return this; }
      min(y) { F64x2.min(this, y, this); return this; }
      neg() { F64x2.neg(this, this); return this; }
      inv() { F64x2.inv(this, this); return this; }
      sqr() { F64x2.sqr(this, this); return this; }
      sqrt() { F64x2.sqrt(this, this); return this; }
      exp() { F64x2.exp(this, this); return this; }
      log() { F64x2.log(this, this); return this; }
      sin() { F64x2.sin(this, this); return this; }
      cos() { F64x2.cos(this, this); return this; }
      pow(y) { F64x2.pow(this, y, this); return this; }
  }
  const _D_ZERO = Object.freeze(new F64x2(0.0, 0.0));
  const _D_ONE = Object.freeze(new F64x2(1.0, 0.0));
  const _D_PI = Object.freeze(new F64x2(3.141592653589793, 1.2246467991473532e-16));
  const _D_E = Object.freeze(new F64x2(2.718281828459045, 1.4456468917292502e-16));
  let _D_LOG2;
  const _invTmp = new F64x2();
  const _powBase = new F64x2();
  const _powAcc = new F64x2();
  const _strTmp = new F64x2();
  function setDoublePow10(out, n) {
      if (n === 0) {
          out.set(1.0, 0.0);
          return;
      }
      const negative = n < 0;
      let e = negative ? -n : n;
      _powBase.set(10.0, 0.0);
      out.set(1.0, 0.0);
      while (e > 0) {
          if ((e & 1) !== 0)
              F64x2.mul(out, _powBase, out);
          e = Math.floor(e / 2);
          if (e > 0)
              F64x2.sqr(_powBase, _powBase);
      }
      if (negative) {
          _powAcc.set(1.0, 0.0);
          F64x2.div(_powAcc, out, out);
      }
  }
  let _p10D;
  let _fmtD;
  function initPow10() {
      _p10D = new F64x2();
      _fmtD = new F64x2();
      const dTmp = new F64x2(1.0, 0.0);
      const dBase = new F64x2(10.0, 0.0);
      const dOne = new F64x2(1.0, 0.0);
      const dInv = new F64x2();
      P10_HI[308] = 1.0;
      P10_LO[308] = 0.0;
      for (let e = 1; e <= 308; e++) {
          F64x2.mul(dTmp, dBase, dTmp);
          P10_HI[308 + e] = dTmp.hi;
          P10_LO[308 + e] = dTmp.lo;
          F64x2.div(dOne, dTmp, dInv);
          P10_HI[308 - e] = dInv.hi;
          P10_LO[308 - e] = dInv.lo;
      }
  }
  initPow10();
  const doubleOps = {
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
          if (n === null)
              return null;
          return F64x2.cmp(x, F64x2.fromNumber(n)) === 0 ? n : null;
      },
      onNegativeLog: () => { },
      onNegativePow: () => { },
  };

  const T10S_0 = new Float64Array(16);
  const T10S_1 = new Float64Array(16);
  const T10S_2 = new Float64Array(16);
  const T10SI_0 = new Float64Array(16);
  const T10SI_1 = new Float64Array(16);
  const T10SI_2 = new Float64Array(16);
  const T10B_0 = new Float64Array(39);
  const T10B_1 = new Float64Array(39);
  const T10B_2 = new Float64Array(39);
  let _fmtT;
  let _powT;
  function tripleMulPow10(X, e, out) {
      if (e === 0) {
          out.copy(X);
          return;
      }
      const neg = e < 0;
      const n = neg ? -e : e;
      const k = (n / 16) | 0;
      const r = n - k * 16;
      if (r !== 0) {
          if (neg) {
              _powT.x0 = T10SI_0[r];
              _powT.x1 = T10SI_1[r];
              _powT.x2 = T10SI_2[r];
          }
          else {
              _powT.x0 = T10S_0[r];
              _powT.x1 = T10S_1[r];
              _powT.x2 = T10S_2[r];
          }
          F64x3.mul(X, _powT, out);
      }
      else {
          out.copy(X);
      }
      if (k !== 0) {
          const idx = 19 + (neg ? -k : k);
          _powT.x0 = T10B_0[idx];
          _powT.x1 = T10B_1[idx];
          _powT.x2 = T10B_2[idx];
          F64x3.mul(out, _powT, out);
      }
  }
  function combineTripleChunks(out) {
      const n = _scanChunkCount;
      out.set(_scanChunks[0], 0.0, 0.0);
      for (let i = 1; i < n; i++) {
          const len = i === n - 1 ? _scanLastLen : 15;
          F64x3.mulNumber(out, P10_HI[308 + len], out);
          F64x3.addNumber(out, _scanChunks[i], out);
      }
      const scale = _scanMag10 - _scanSig + 1;
      if (scale !== 0)
          tripleMulPow10(out, scale, out);
      if (_scanNeg)
          F64x3.neg(out, out);
  }
  function tryParseTriplePlain(s) {
      const kind = scanPlainDecimal(s, 48);
      if (kind === 2)
          return null;
      const out = new F64x3();
      if (kind === 1)
          return out.set(_scanNeg ? -0.0 : 0.0, 0.0, 0.0);
      if (kind === 3)
          invalidNumber('F64x3.fromString', s);
      if (_scanMag10 < -308)
          return out.set(_scanNeg ? -0.0 : 0.0, 0.0, 0.0);
      if (_scanMag10 > 308)
          return out.set(_scanNeg ? -Infinity : Infinity, 0.0, 0.0);
      const scale = _scanMag10 - _scanSig + 1;
      if (scale < -304 || scale > 304)
          return null;
      combineTripleChunks(out);
      return out;
  }
  function formatTripleFast(X, d, forceScientific, keepTrailingZeros) {
      if (d > 45)
          return null;
      const hi = X.x0;
      if (hi === 0.0 || !Number.isFinite(hi))
          return null;
      const neg = hi < 0.0;
      if (neg)
          F64x3.neg(X, _fmtT);
      else
          _fmtT.copy(X);
      let exp10 = floorLog10Double(_fmtT.x0, _fmtT.x1);
      if (exp10 < -290 || exp10 > 290)
          return null;
      const lead = d < 15 ? d : 15;
      tripleMulPow10(_fmtT, (lead - 1) - exp10, _fmtT);
      if (cmpDoublePow10(_fmtT.x0, _fmtT.x1, lead) >= 0) {
          F64x3.mulNumber(_fmtT, 0.1, _fmtT);
          exp10++;
      }
      else if (cmpDoublePow10(_fmtT.x0, _fmtT.x1, lead - 1) < 0) {
          F64x3.mulNumber(_fmtT, 10, _fmtT);
          exp10--;
      }
      let raw = '';
      let left = d;
      while (left > 0) {
          const width = left < 15 ? left : 15;
          if (raw.length > 0)
              F64x3.mulNumber(_fmtT, P10_HI[308 + width], _fmtT);
          let ip = extractFloor(_fmtT.x0, _fmtT.x1);
          F64x3.subNumber(_fmtT, ip, _fmtT);
          left -= width;
          if (left === 0) {
              const frac = _fmtT.x0 + _fmtT.x1 + _fmtT.x2;
              const rounded = roundHalfEvenDigit(ip, frac);
              if (rounded.tie)
                  return null;
              ip = rounded.value;
              if (ip >= P10_HI[308 + width]) {
                  const carried = applyDigitCarry(raw + '9'.repeat(width), d, exp10);
                  raw = carried.raw;
                  exp10 = carried.exp10;
              }
              else {
                  raw += padDigits(ip, width);
              }
          }
          else {
              raw += padDigits(ip, width);
          }
      }
      return assembleDecimal(neg, exp10, raw, d, forceScientific, keepTrailingZeros);
  }
  function tdRenorm4(c0, c1, c2, c3, out) {
      const s = c2 + c3, e3 = c3 - (s - c2);
      const t = c1 + s, e2 = s - (t - c1);
      const b0 = c0 + t, e1 = t - (b0 - c0);
      const r0 = b0 + e1, d1 = e1 - (r0 - b0);
      const r1 = d1 + e2, d2 = e2 - (r1 - d1);
      out.x0 = r0;
      out.x1 = r1;
      out.x2 = d2 + e3;
      return out;
  }
  function add33(a0, a1, a2, b0, b1, b2, out) {
      let s0 = a0 + b0, v = s0 - a0, t0 = (b0 - v) + (a0 - (s0 - v));
      let s1 = a1 + b1;
      v = s1 - a1;
      const t1 = (b1 - v) + (a1 - (s1 - v));
      const s2 = a2 + b2;
      v = s2 - a2;
      const t2 = (b2 - v) + (a2 - (s2 - v));
      let r = s1 + t0;
      v = r - s1;
      t0 = (t0 - v) + (s1 - (r - v));
      s1 = r;
      r = s2 + t0;
      v = r - s2;
      const u1 = (t0 - v) + (s2 - (r - v));
      const r2 = r + t1;
      v = r2 - r;
      const u2 = (t1 - v) + (r - (r2 - v));
      return tdRenorm4(s0, s1, r2, u1 + u2 + t2, out);
  }
  function mul33(a0, a1, a2, b0, b1, b2, out) {
      let t;
      t = SPLITTER * a0;
      const a0h = t + (a0 - t), a0l = a0 - a0h;
      t = SPLITTER * a1;
      const a1h = t + (a1 - t), a1l = a1 - a1h;
      t = SPLITTER * b0;
      const b0h = t + (b0 - t), b0l = b0 - b0h;
      t = SPLITTER * b1;
      const b1h = t + (b1 - t), b1l = b1 - b1h;
      const p0 = a0 * b0, q0 = ((a0h * b0h - p0) + a0h * b0l + a0l * b0h) + a0l * b0l;
      const p1 = a0 * b1, q1 = ((a0h * b1h - p1) + a0h * b1l + a0l * b1h) + a0l * b1l;
      const p2 = a1 * b0, q2 = ((a1h * b0h - p2) + a1h * b0l + a1l * b0h) + a1l * b0l;
      let r = p1 + p2, v = r - p1;
      const u1 = (p2 - v) + (p1 - (r - v));
      const s1 = r + q0;
      v = s1 - r;
      const u2 = (q0 - v) + (r - (s1 - v));
      const mtail = q1 + q2 + (a0 * b2 + a1 * b1 + a2 * b0);
      r = u1 + u2;
      v = r - u1;
      let e2 = (u2 - v) + (u1 - (r - v));
      const s2 = r + mtail;
      v = s2 - r;
      e2 += (mtail - v) + (r - (s2 - v));
      return tdRenorm4(p0, s1, s2, e2, out);
  }
  function tdSqr(a0, a1, a2, out) {
      let t;
      t = SPLITTER * a0;
      const a0h = t + (a0 - t), a0l = a0 - a0h;
      t = SPLITTER * a1;
      const a1h = t + (a1 - t), a1l = a1 - a1h;
      const p0 = a0 * a0, hl0 = a0h * a0l, q0 = ((a0h * a0h - p0) + hl0 + hl0) + a0l * a0l;
      const a02 = 2.0 * a0, a02h = 2.0 * a0h, a02l = 2.0 * a0l;
      const p1 = a02 * a1, q1 = ((a02h * a1h - p1) + a02h * a1l + a02l * a1h) + a02l * a1l;
      const s1 = p1 + q0;
      let v = s1 - p1;
      const e1 = (q0 - v) + (p1 - (s1 - v));
      const r = e1 + q1;
      v = r - e1;
      let e2 = (q1 - v) + (e1 - (r - v));
      const t2 = a02 * a2 + a1 * a1;
      const s2 = r + t2;
      v = s2 - r;
      e2 += (t2 - v) + (r - (s2 - v));
      return tdRenorm4(p0, s1, s2, e2, out);
  }
  function tdMul1(a0, a1, a2, b, out) {
      let t;
      t = SPLITTER * b;
      const bh = t + (b - t), bl = b - bh;
      t = SPLITTER * a0;
      const a0h = t + (a0 - t), a0l = a0 - a0h;
      t = SPLITTER * a1;
      const a1h = t + (a1 - t), a1l = a1 - a1h;
      const p0 = a0 * b, q0 = ((a0h * bh - p0) + a0h * bl + a0l * bh) + a0l * bl;
      const p1 = a1 * b, q1 = ((a1h * bh - p1) + a1h * bl + a1l * bh) + a1l * bl;
      const p2 = a2 * b;
      const s1 = p1 + q0;
      let v = s1 - p1;
      const e1 = (q0 - v) + (p1 - (s1 - v));
      const r = p2 + q1;
      v = r - p2;
      let e2 = (q1 - v) + (p2 - (r - v));
      const s2 = r + e1;
      v = s2 - r;
      e2 += (e1 - v) + (r - (s2 - v));
      return tdRenorm4(p0, s1, s2, e2, out);
  }
  function tdMul2(a0, a1, a2, b0, b1, out) {
      return mul33(a0, a1, a2, b0, b1, 0.0, out);
  }
  class F64x3 {
      constructor(x0 = 0.0, x1 = 0.0, x2 = 0.0) {
          this.x0 = x0;
          this.x1 = x1;
          this.x2 = x2;
      }
      static get MAX_ORBIT_DIGITS() { return 41; }
      static get DIGITS() { return 47; }
      set(x0, x1 = 0.0, x2 = 0.0) {
          this.x0 = x0;
          this.x1 = x1;
          this.x2 = x2;
          return this;
      }
      copy(X) {
          this.x0 = X.x0;
          this.x1 = X.x1;
          this.x2 = X.x2;
          return this;
      }
      static get Zero() { return _T_ZERO; }
      static get One() { return _T_ONE; }
      static get Pi() { return _T_PI; }
      static get E() { return _T_E; }
      static get Log2() {
          if (_T_LOG2 === undefined)
              _T_LOG2 = Object.freeze(F64x3.fromString(LN2_DECIMAL));
          return _T_LOG2;
      }
      static clone(X) {
          return new F64x3(X.x0, X.x1, X.x2);
      }
      static fromNumber(x) {
          return new F64x3(x, 0.0, 0.0);
      }
      static fromDouble(d, out) {
          return out.set(d.hi, d.lo, 0.0);
      }
      static fromParts(x0, x1, x2, out) {
          return tdRenorm4(x0, x1, x2, 0.0, out);
      }
      static fromBigIntFixed(bn, bits, out) {
          const dst = out;
          if (bn === 0n)
              return dst.set(0.0, 0.0, 0.0);
          let rem = bn;
          let curBits = bits;
          const extractLimb = () => {
              if (rem === 0n)
                  return 0.0;
              const limb = bigIntFixedToF64(rem, curBits);
              if (limb === 0.0 || !Number.isFinite(limb))
                  return limb;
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
          if (!Number.isFinite(x0) || x0 === 0.0)
              return dst.set(x0, 0.0, 0.0);
          const x1 = extractLimb();
          const x2 = rem === 0n ? 0.0 : bigIntFixedToF64(rem, curBits);
          return tdRenorm4(x0, x1, x2, 0.0, dst);
      }
      static fromFixed(v, out) {
          F64x3.fromInto(v, out);
          return out;
      }
      static fromInto(v, out) {
          if (typeof v === 'number')
              return out.set(v, 0.0, 0.0);
          if (typeof v === 'string') {
              const parsed = F64x3.fromString(v);
              return out.copy(parsed);
          }
          if (typeof v === 'bigint')
              return F64x3.fromBigIntFixed(v, 0, out);
          if (v instanceof F64x3)
              return out.copy(v);
          if (v instanceof F64x2)
              return F64x3.fromDouble(v, out);
          if (v instanceof F64)
              return out.set(v.x, 0.0, 0.0);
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
      static fromString(str) {
          const trimmed = needsTrim(str) ? str.trim() : str;
          const special = parseSpecialFloat(trimmed);
          if (special !== null) {
              const dst = new F64x3();
              return Number.isNaN(special) ? dst.set(NaN, NaN, NaN) : dst.set(special, 0.0, 0.0);
          }
          const fast = tryParseTriplePlain(trimmed);
          if (fast !== null)
              return fast;
          if (!isDecimalString(trimmed))
              invalidNumber('F64x3.fromString', str);
          const dst = new F64x3();
          const parsed = parseDecimalToBigIntFixed(str, 58);
          if (parsed.kind === 1)
              return dst.set(parsed.sign < 0 ? -0.0 : 0.0, 0.0, 0.0);
          if (parsed.kind === 2)
              return dst.set(parsed.sign < 0 ? -Infinity : Infinity, 0.0, 0.0);
          if (parsed.kind === 3) {
              const special = parseSpecialFloat(str);
              if (special !== null)
                  return dst.set(special, special === special ? 0.0 : NaN, 0.0);
              invalidNumber('F64x3.fromString', str);
          }
          F64x3.fromBigIntFixed(parsed.bn, parsed.bits, dst);
          return dst;
      }
      static from(v) {
          const out = new F64x3();
          F64x3.fromInto(v, out);
          return out;
      }
      toNumber() {
          return this.x0;
      }
      toParts(out) {
          out[0] = this.x0;
          out[1] = this.x1;
          out[2] = this.x2;
          return out;
      }
      toBigIntFixed(bits) {
          const addLimb = (val) => {
              if (val === 0.0 || !f64ToBigIntParts(val))
                  return 0n;
              const delta = bits - _f64Divex;
              return delta === 0 ? _f64Mant : (delta > 0 ? (_f64Mant << BigInt(delta)) : (_f64Mant >> BigInt(-delta)));
          };
          return addLimb(this.x0) + addLimb(this.x1) + addLimb(this.x2);
      }
      frexp(out) {
          return frexpScalar(this.x0, out);
      }
      log10Abs() {
          return log10AbsScalar(this.x0);
      }
      negLog10Abs() {
          return negLog10AbsScalar(this.x0);
      }
      static deltaDivScale(a, b, scaleM, scaleE) {
          add33(a.x0, a.x1, a.x2, -b.x0, -b.x1, -b.x2, _tt1);
          const d = _tt1.x0;
          if (d === 0.0)
              return 0.0;
          return (d / scaleM) * Math.pow(2, -scaleE);
      }
      privateFormat(digits, forceScientific) {
          if (Number.isNaN(this.x0))
              return 'NaN';
          if (!Number.isFinite(this.x0))
              return this.x0 > 0 ? 'Infinity' : '-Infinity';
          if (this.x0 === 0.0 && this.x1 === 0.0 && this.x2 === 0.0)
              return '0';
          const d = digits !== undefined
              ? Math.max(1, Math.min(48, digits | 0))
              : (this.x1 === 0.0 && this.x2 === 0.0 ? 16 : 47);
          const fast = formatTripleFast(this, d, forceScientific, digits !== undefined);
          if (fast !== null)
              return fast;
          return formatLimbsExact(this.x0, this.x1, this.x2, 0.0, d, forceScientific, digits !== undefined);
      }
      toScientific(digits) { return this.privateFormat(digits, true); }
      toExponential(precision) { return this.privateFormat(precision !== undefined ? precision + 1 : undefined, true); }
      toString(digits) { return this.privateFormat(digits, false); }
      static roundToDigits(X, _digits) { return F64x3.clone(X); }
      static trimToDigits(X, digits) {
          if (X.x0 === 0.0 && X.x1 === 0.0 && X.x2 === 0.0)
              return new F64x3(0.0, 0.0, 0.0);
          return F64x3.fromString(X.toString(Math.max(2, Math.min(47, digits | 0))));
      }
      static isZero(X) {
          return X.x0 === 0.0 && X.x1 === 0.0 && X.x2 === 0.0;
      }
      static abs(X, out) {
          if (X.x0 < 0.0) {
              out.x0 = -X.x0;
              out.x1 = -X.x1;
              out.x2 = -X.x2;
          }
          else if (out !== X) {
              out.copy(X);
          }
      }
      static sign(X) {
          if (X.x0 > 0.0)
              return 1;
          if (X.x0 < 0.0)
              return -1;
          if (X.x1 > 0.0 || (X.x1 === 0.0 && X.x2 > 0.0))
              return 1;
          if (X.x1 < 0.0 || (X.x1 === 0.0 && X.x2 < 0.0))
              return -1;
          return 0;
      }
      static max(X, Y, out) {
          if (Number.isNaN(X.x0) || Number.isNaN(Y.x0)) {
              out.set(NaN, NaN, NaN);
              return;
          }
          const src = F64x3.cmp(X, Y) >= 0 ? X : Y;
          if (out !== src)
              out.copy(src);
      }
      static min(X, Y, out) {
          if (Number.isNaN(X.x0) || Number.isNaN(Y.x0)) {
              out.set(NaN, NaN, NaN);
              return;
          }
          const src = F64x3.cmp(X, Y) <= 0 ? X : Y;
          if (out !== src)
              out.copy(src);
      }
      static neg(X, out) {
          out.x0 = -X.x0;
          out.x1 = -X.x1;
          out.x2 = -X.x2;
      }
      static add(X, Y, out) {
          add33(X.x0, X.x1, X.x2, Y.x0, Y.x1, Y.x2, out);
      }
      static sub(X, Y, out) {
          add33(X.x0, X.x1, X.x2, -Y.x0, -Y.x1, -Y.x2, out);
      }
      static mul(X, Y, out) {
          mul33(X.x0, X.x1, X.x2, Y.x0, Y.x1, Y.x2, out);
      }
      static div(X, Y, out) {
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
          _ddInvA.hi = b0;
          _ddInvA.lo = b1;
          F64x2.inv(_ddInvA, _ddInvB);
          const r0 = _ddInvB.hi, r1 = _ddInvB.lo;
          tdMul2(b0, b1, b2, r0, r1, _tt1);
          const e0 = (1.0 - _tt1.x0) - _tt1.x1 - _tt1.x2;
          tdRenorm4(r0, r1, r0 * e0, 0.0, _tt2);
          mul33(a0, a1, a2, _tt2.x0, _tt2.x1, _tt2.x2, out);
      }
      static addNumber(X, f, out) {
          add33(X.x0, X.x1, X.x2, f, 0.0, 0.0, out);
      }
      static subNumber(X, f, out) {
          add33(X.x0, X.x1, X.x2, -f, 0.0, 0.0, out);
      }
      static mulNumber(X, f, out) {
          tdMul1(X.x0, X.x1, X.x2, f, out);
      }
      static divNumber(X, f, out) {
          _tt3.set(f, 0.0, 0.0);
          F64x3.div(X, _tt3, out);
      }
      static sqr(X, out) {
          tdSqr(X.x0, X.x1, X.x2, out);
      }
      static inv(X, out) {
          _tt3.copy(X);
          _tt4.set(1.0, 0.0, 0.0);
          F64x3.div(_tt4, _tt3, out);
      }
      static sqrt(X, out) {
          if (X.x0 === 0.0) {
              out.set(0.0, 0.0, 0.0);
              return;
          }
          if (X.x0 < 0.0) {
              out.set(NaN, NaN, NaN);
              return;
          }
          _tSqrtA.copy(X);
          out.set(Math.sqrt(X.x0), 0.0, 0.0);
          for (let i = 0; i < 2; i++) {
              F64x3.div(_tSqrtA, out, _tSqrtT);
              F64x3.add(out, _tSqrtT, out);
              out.x0 *= 0.5;
              out.x1 *= 0.5;
              out.x2 *= 0.5;
          }
      }
      static exp(X, out) { realExp(tripleOps, X, out); }
      static log(X, out) { realLog(tripleOps, X, out); }
      static sin(X, out) { realSin(tripleOps, X, out); }
      static cos(X, out) { realCos(tripleOps, X, out); }
      static pow(X, Y, out) { realPow(tripleOps, X, Y, out); }
      static csqrAdd(zx, zy, cx, cy) {
          const x0 = zx.x0, x1 = zx.x1, x2 = zx.x2;
          const y0 = zy.x0, y1 = zy.x1, y2 = zy.x2;
          let t, v, r, r2, s, b0, d1, d2, e1, e2, e3;
          t = SPLITTER * x0;
          const x0h = t + (x0 - t), x0l = x0 - x0h;
          t = SPLITTER * x1;
          const x1h = t + (x1 - t), x1l = x1 - x1h;
          t = SPLITTER * y0;
          const y0h = t + (y0 - t), y0l = y0 - y0h;
          t = SPLITTER * y1;
          const y1h = t + (y1 - t), y1l = y1 - y1h;
          const xp0 = x0 * x0, xhl = x0h * x0l, xq0 = ((x0h * x0h - xp0) + xhl + xhl) + x0l * x0l;
          const x02 = 2.0 * x0, x02h = 2.0 * x0h, x02l = 2.0 * x0l;
          const xp1 = x02 * x1, xq1 = ((x02h * x1h - xp1) + x02h * x1l + x02l * x1h) + x02l * x1l;
          const xs1 = xp1 + xq0;
          v = xs1 - xp1;
          const xe1 = (xq0 - v) + (xp1 - (xs1 - v));
          const xs2 = xe1 + xq1 + x02 * x2 + x1 * x1;
          s = xs1 + xs2;
          e2 = xs2 - (s - xs1);
          const xx0 = xp0 + s;
          e1 = s - (xx0 - xp0);
          const xx1 = e1 + e2, xx2 = e2 - (xx1 - e1);
          const yp0 = y0 * y0, yhl = y0h * y0l, yq0 = ((y0h * y0h - yp0) + yhl + yhl) + y0l * y0l;
          const y02 = 2.0 * y0, y02h = 2.0 * y0h, y02l = 2.0 * y0l;
          const yp1 = y02 * y1, yq1 = ((y02h * y1h - yp1) + y02h * y1l + y02l * y1h) + y02l * y1l;
          const ys1 = yp1 + yq0;
          v = ys1 - yp1;
          const ye1 = (yq0 - v) + (yp1 - (ys1 - v));
          const ys2 = ye1 + yq1 + y02 * y2 + y1 * y1;
          s = ys1 + ys2;
          e2 = ys2 - (s - ys1);
          const yy0 = yp0 + s;
          e1 = s - (yy0 - yp0);
          const yy1 = e1 + e2, yy2 = e2 - (yy1 - e1);
          const mp0 = x0 * y0, mq0 = ((x0h * y0h - mp0) + x0h * y0l + x0l * y0h) + x0l * y0l;
          const mp1 = x0 * y1, mq1 = ((x0h * y1h - mp1) + x0h * y1l + x0l * y1h) + x0l * y1l;
          const mp2 = x1 * y0, mq2 = ((x1h * y0h - mp2) + x1h * y0l + x1l * y0h) + x1l * y0l;
          r = mp1 + mp2;
          v = r - mp1;
          const mu1 = (mp2 - v) + (mp1 - (r - v));
          const ms1 = r + mq0;
          v = ms1 - r;
          const mu2 = (mq0 - v) + (r - (ms1 - v));
          const ms2 = mu1 + mu2 + mq1 + mq2 + (x0 * y2 + x1 * y1 + x2 * y0);
          s = ms1 + ms2;
          e2 = ms2 - (s - ms1);
          const m0 = mp0 + s;
          e1 = s - (m0 - mp0);
          const m1 = e1 + e2, m2 = e2 - (m1 - e1);
          const xy0 = 2.0 * m0, xy1 = 2.0 * m1, xy2 = 2.0 * m2;
          let s0 = xx0 - yy0;
          v = s0 - xx0;
          let t0 = (-yy0 - v) + (xx0 - (s0 - v));
          let s1 = xx1 - yy1;
          v = s1 - xx1;
          let t1 = (-yy1 - v) + (xx1 - (s1 - v));
          let s2 = xx2 - yy2;
          v = s2 - xx2;
          let t2 = (-yy2 - v) + (xx2 - (s2 - v));
          r = s1 + t0;
          v = r - s1;
          t0 = (t0 - v) + (s1 - (r - v));
          s1 = r;
          r = s2 + t0;
          v = r - s2;
          let u1 = (t0 - v) + (s2 - (r - v));
          r2 = r + t1;
          v = r2 - r;
          let u2 = (t1 - v) + (r - (r2 - v));
          let c3 = u1 + u2 + t2;
          s = r2 + c3;
          e3 = c3 - (s - r2);
          t = s1 + s;
          e2 = s - (t - s1);
          b0 = s0 + t;
          e1 = t - (b0 - s0);
          const dx0 = b0 + e1;
          d1 = e1 - (dx0 - b0);
          const dx1 = d1 + e2;
          d2 = e2 - (dx1 - d1);
          const dx2 = d2 + e3;
          s0 = dx0 + cx.x0;
          v = s0 - dx0;
          t0 = (cx.x0 - v) + (dx0 - (s0 - v));
          s1 = dx1 + cx.x1;
          v = s1 - dx1;
          t1 = (cx.x1 - v) + (dx1 - (s1 - v));
          s2 = dx2 + cx.x2;
          v = s2 - dx2;
          t2 = (cx.x2 - v) + (dx2 - (s2 - v));
          r = s1 + t0;
          v = r - s1;
          t0 = (t0 - v) + (s1 - (r - v));
          s1 = r;
          r = s2 + t0;
          v = r - s2;
          u1 = (t0 - v) + (s2 - (r - v));
          r2 = r + t1;
          v = r2 - r;
          u2 = (t1 - v) + (r - (r2 - v));
          c3 = u1 + u2 + t2;
          s = r2 + c3;
          e3 = c3 - (s - r2);
          t = s1 + s;
          e2 = s - (t - s1);
          b0 = s0 + t;
          e1 = t - (b0 - s0);
          zx.x0 = b0 + e1;
          d1 = e1 - (zx.x0 - b0);
          zx.x1 = d1 + e2;
          d2 = e2 - (zx.x1 - d1);
          zx.x2 = d2 + e3;
          s0 = xy0 + cy.x0;
          v = s0 - xy0;
          t0 = (cy.x0 - v) + (xy0 - (s0 - v));
          s1 = xy1 + cy.x1;
          v = s1 - xy1;
          t1 = (cy.x1 - v) + (xy1 - (s1 - v));
          s2 = xy2 + cy.x2;
          v = s2 - xy2;
          t2 = (cy.x2 - v) + (xy2 - (s2 - v));
          r = s1 + t0;
          v = r - s1;
          t0 = (t0 - v) + (s1 - (r - v));
          s1 = r;
          r = s2 + t0;
          v = r - s2;
          u1 = (t0 - v) + (s2 - (r - v));
          r2 = r + t1;
          v = r2 - r;
          u2 = (t1 - v) + (r - (r2 - v));
          c3 = u1 + u2 + t2;
          s = r2 + c3;
          e3 = c3 - (s - r2);
          t = s1 + s;
          e2 = s - (t - s1);
          b0 = s0 + t;
          e1 = t - (b0 - s0);
          zy.x0 = b0 + e1;
          d1 = e1 - (zy.x0 - b0);
          zy.x1 = d1 + e2;
          d2 = e2 - (zy.x1 - d1);
          zy.x2 = d2 + e3;
      }
      static cmp(X, Y) {
          if (X.x0 !== Y.x0)
              return X.x0 < Y.x0 ? -1 : 1;
          if (X.x1 !== Y.x1)
              return X.x1 < Y.x1 ? -1 : 1;
          return X.x2 < Y.x2 ? -1 : (X.x2 > Y.x2 ? 1 : 0);
      }
      static eq(X, Y) { return X.x0 === Y.x0 && X.x1 === Y.x1 && X.x2 === Y.x2; }
      static ne(X, Y) { return !F64x3.eq(X, Y); }
      static gt(X, Y) { return F64x3.cmp(X, Y) > 0; }
      static lt(X, Y) { return F64x3.cmp(X, Y) < 0; }
      static ge(X, Y) { return F64x3.cmp(X, Y) >= 0; }
      static le(X, Y) { return F64x3.cmp(X, Y) <= 0; }
      isZero() { return F64x3.isZero(this); }
      add(y) { F64x3.add(this, y, this); return this; }
      sub(y) { F64x3.sub(this, y, this); return this; }
      mul(y) { F64x3.mul(this, y, this); return this; }
      div(y) { F64x3.div(this, y, this); return this; }
      addFrom(v) { F64x3.add(this, F64x3.from(v), this); return this; }
      subFrom(v) { F64x3.sub(this, F64x3.from(v), this); return this; }
      mulFrom(v) { F64x3.mul(this, F64x3.from(v), this); return this; }
      divFrom(v) { F64x3.div(this, F64x3.from(v), this); return this; }
      addNumber(f) { F64x3.addNumber(this, f, this); return this; }
      subNumber(f) { F64x3.subNumber(this, f, this); return this; }
      mulNumber(f) { F64x3.mulNumber(this, f, this); return this; }
      divNumber(f) { F64x3.divNumber(this, f, this); return this; }
      abs() { F64x3.abs(this, this); return this; }
      sign() { return F64x3.sign(this); }
      max(y) { F64x3.max(this, y, this); return this; }
      min(y) { F64x3.min(this, y, this); return this; }
      neg() { F64x3.neg(this, this); return this; }
      inv() { F64x3.inv(this, this); return this; }
      sqr() { F64x3.sqr(this, this); return this; }
      sqrt() { F64x3.sqrt(this, this); return this; }
      exp() { F64x3.exp(this, this); return this; }
      log() { F64x3.log(this, this); return this; }
      sin() { F64x3.sin(this, this); return this; }
      cos() { F64x3.cos(this, this); return this; }
      pow(y) { F64x3.pow(this, y, this); return this; }
      cmp(y) { return F64x3.cmp(this, y); }
      eq(y) { return F64x3.eq(this, y); }
      ne(y) { return F64x3.ne(this, y); }
      gt(y) { return F64x3.gt(this, y); }
      lt(y) { return F64x3.lt(this, y); }
      ge(y) { return F64x3.ge(this, y); }
      le(y) { return F64x3.le(this, y); }
  }
  const _T_ZERO = Object.freeze(new F64x3(0.0, 0.0, 0.0));
  const _T_ONE = Object.freeze(new F64x3(1.0, 0.0, 0.0));
  const _T_PI = Object.freeze(new F64x3(3.141592653589793, 1.2246467991473532e-16, -2.9947698097183397e-33));
  const _T_E = Object.freeze(new F64x3(2.718281828459045, 1.4456468917292502e-16, -2.1277171080381768e-33));
  let _T_LOG2;
  const _ddInvA = new F64x2();
  const _ddInvB = new F64x2();
  const _tt1 = new F64x3();
  const _tt2 = new F64x3();
  const _tt3 = new F64x3();
  const _tt4 = new F64x3();
  const _tSqrtA = new F64x3();
  const _tSqrtT = new F64x3();
  function storeTriple(dst0, dst1, dst2, i, X) {
      dst0[i] = X.x0;
      dst1[i] = X.x1;
      dst2[i] = X.x2;
  }
  function initPow10$1() {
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
      tBlock.x0 = T10S_0[15];
      tBlock.x1 = T10S_1[15];
      tBlock.x2 = T10S_2[15];
      F64x3.mul(tBlock, tBase, tBlock);
      const tPow = new F64x3(1.0, 0.0, 0.0);
      storeTriple(T10B_0, T10B_1, T10B_2, 19, tPow);
      for (let k = 1; k <= 19; k++) {
          F64x3.mul(tPow, tBlock, tPow);
          storeTriple(T10B_0, T10B_1, T10B_2, 19 + k, tPow);
          F64x3.div(tOne, tPow, tInv);
          storeTriple(T10B_0, T10B_1, T10B_2, 19 - k, tInv);
      }
  }
  initPow10$1();
  const tripleOps = {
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
          out.x0 = scalePow2(a.x0, k);
          out.x1 = scalePow2(a.x1, k);
          out.x2 = scalePow2(a.x2, k);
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
          if (n === null)
              return null;
          return F64x3.cmp(x, F64x3.fromNumber(n)) === 0 ? n : null;
      },
      onNegativeLog: () => { },
      onNegativePow: () => { },
  };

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
  let _fmtQ;
  let _powQ;
  function quadMulPow10(X, e, out) {
      if (e === 0) {
          out.copy(X);
          return;
      }
      const neg = e < 0;
      const n = neg ? -e : e;
      const k = (n / 16) | 0;
      const r = n - k * 16;
      if (r !== 0) {
          if (neg) {
              _powQ.x0 = Q10SI_0[r];
              _powQ.x1 = Q10SI_1[r];
              _powQ.x2 = Q10SI_2[r];
              _powQ.x3 = Q10SI_3[r];
          }
          else {
              _powQ.x0 = Q10S_0[r];
              _powQ.x1 = Q10S_1[r];
              _powQ.x2 = Q10S_2[r];
              _powQ.x3 = Q10S_3[r];
          }
          F64x4.mul(X, _powQ, out);
      }
      else {
          out.copy(X);
      }
      if (k !== 0) {
          const idx = 19 + (neg ? -k : k);
          _powQ.x0 = Q10B_0[idx];
          _powQ.x1 = Q10B_1[idx];
          _powQ.x2 = Q10B_2[idx];
          _powQ.x3 = Q10B_3[idx];
          F64x4.mul(out, _powQ, out);
      }
  }
  function combineQuadChunks(out) {
      const n = _scanChunkCount;
      out.set(_scanChunks[0], 0.0, 0.0, 0.0);
      for (let i = 1; i < n; i++) {
          const len = i === n - 1 ? _scanLastLen : 15;
          F64x4.mulNumber(out, P10_HI[308 + len], out);
          F64x4.addNumber(out, _scanChunks[i], out);
      }
      const scale = _scanMag10 - _scanSig + 1;
      if (scale !== 0)
          quadMulPow10(out, scale, out);
      if (_scanNeg)
          F64x4.neg(out, out);
  }
  function tryParseQuadPlain(s) {
      const kind = scanPlainDecimal(s, 64);
      if (kind === 2)
          return null;
      const out = new F64x4();
      if (kind === 1)
          return out.set(_scanNeg ? -0.0 : 0.0, 0.0, 0.0, 0.0);
      if (kind === 3)
          invalidNumber('F64x4.fromString', s);
      if (_scanMag10 < -308)
          return out.set(_scanNeg ? -0.0 : 0.0, 0.0, 0.0, 0.0);
      if (_scanMag10 > 308)
          return out.set(_scanNeg ? -Infinity : Infinity, 0.0, 0.0, 0.0);
      const scale = _scanMag10 - _scanSig + 1;
      if (scale < -304 || scale > 304)
          return null;
      combineQuadChunks(out);
      return out;
  }
  function formatQuadFast(X, d, forceScientific, keepTrailingZeros) {
      if (d > 60)
          return null;
      const hi = X.x0;
      if (hi === 0.0 || !Number.isFinite(hi))
          return null;
      const neg = hi < 0.0;
      if (neg)
          F64x4.neg(X, _fmtQ);
      else
          _fmtQ.copy(X);
      let exp10 = floorLog10Double(_fmtQ.x0, _fmtQ.x1);
      if (exp10 < -290 || exp10 > 290)
          return null;
      const lead = d < 15 ? d : 15;
      quadMulPow10(_fmtQ, (lead - 1) - exp10, _fmtQ);
      if (cmpDoublePow10(_fmtQ.x0, _fmtQ.x1, lead) >= 0) {
          F64x4.mulNumber(_fmtQ, 0.1, _fmtQ);
          exp10++;
      }
      else if (cmpDoublePow10(_fmtQ.x0, _fmtQ.x1, lead - 1) < 0) {
          F64x4.mulNumber(_fmtQ, 10, _fmtQ);
          exp10--;
      }
      let raw = '';
      let left = d;
      while (left > 0) {
          const width = left < 15 ? left : 15;
          if (raw.length > 0)
              F64x4.mulNumber(_fmtQ, P10_HI[308 + width], _fmtQ);
          let ip = extractFloor(_fmtQ.x0, _fmtQ.x1);
          F64x4.subNumber(_fmtQ, ip, _fmtQ);
          left -= width;
          if (left === 0) {
              const frac = _fmtQ.x0 + _fmtQ.x1 + _fmtQ.x2;
              const rounded = roundHalfEvenDigit(ip, frac);
              if (rounded.tie)
                  return null;
              ip = rounded.value;
              if (ip >= P10_HI[308 + width]) {
                  const carried = applyDigitCarry(raw + '9'.repeat(width), d, exp10);
                  raw = carried.raw;
                  exp10 = carried.exp10;
              }
              else {
                  raw += padDigits(ip, width);
              }
          }
          else {
              raw += padDigits(ip, width);
          }
      }
      return assembleDecimal(neg, exp10, raw, d, forceScientific, keepTrailingZeros);
  }
  function qdRenorm5(c0, c1, c2, c3, c4, out) {
      const s = c3 + c4, e4 = c4 - (s - c3);
      const t = c2 + s, e3 = s - (t - c2);
      const u = c1 + t, e2 = t - (u - c1);
      const b0 = c0 + u, e1 = u - (b0 - c0);
      const r0 = b0 + e1, d1 = e1 - (r0 - b0);
      const r1 = d1 + e2, d2 = e2 - (r1 - d1);
      const r2 = d2 + e3, d3 = e3 - (r2 - d2);
      out.x0 = r0;
      out.x1 = r1;
      out.x2 = r2;
      out.x3 = d3 + e4;
      return out;
  }
  function add44(a0, a1, a2, a3, b0, b1, b2, b3, out) {
      let s0 = a0 + b0, v = s0 - a0, t0 = (b0 - v) + (a0 - (s0 - v));
      let s1 = a1 + b1;
      v = s1 - a1;
      let t1 = (b1 - v) + (a1 - (s1 - v));
      let s2 = a2 + b2;
      v = s2 - a2;
      let t2 = (b2 - v) + (a2 - (s2 - v));
      let s3 = a3 + b3;
      v = s3 - a3;
      const t3 = (b3 - v) + (a3 - (s3 - v));
      let r = s1 + t0;
      v = r - s1;
      t0 = (t0 - v) + (s1 - (r - v));
      s1 = r;
      r = s2 + t0;
      v = r - s2;
      let u1 = (t0 - v) + (s2 - (r - v));
      let r2 = r + t1;
      v = r2 - r;
      let u2 = (t1 - v) + (r - (r2 - v));
      s2 = r2;
      r = u1 + u2;
      v = r - u1;
      t1 = (u2 - v) + (u1 - (r - v));
      t0 = r;
      r = s3 + t0;
      v = r - s3;
      u1 = (t0 - v) + (s3 - (r - v));
      r2 = r + t2;
      v = r2 - r;
      u2 = (t2 - v) + (r - (r2 - v));
      s3 = r2;
      t0 = u1 + u2 + t1 + t3;
      return qdRenorm5(s0, s1, s2, s3, t0, out);
  }
  function mul44(a0, a1, a2, a3, b0, b1, b2, b3, out) {
      let t;
      t = SPLITTER * a0;
      const a0h = t + (a0 - t), a0l = a0 - a0h;
      t = SPLITTER * a1;
      const a1h = t + (a1 - t), a1l = a1 - a1h;
      t = SPLITTER * a2;
      const a2h = t + (a2 - t), a2l = a2 - a2h;
      t = SPLITTER * b0;
      const b0h = t + (b0 - t), b0l = b0 - b0h;
      t = SPLITTER * b1;
      const b1h = t + (b1 - t), b1l = b1 - b1h;
      t = SPLITTER * b2;
      const b2h = t + (b2 - t), b2l = b2 - b2h;
      const p0 = a0 * b0;
      let q0 = ((a0h * b0h - p0) + a0h * b0l + a0l * b0h) + a0l * b0l;
      let p1 = a0 * b1;
      let q1 = ((a0h * b1h - p1) + a0h * b1l + a0l * b1h) + a0l * b1l;
      let p2 = a1 * b0;
      let q2 = ((a1h * b0h - p2) + a1h * b0l + a1l * b0h) + a1l * b0l;
      let p3 = a0 * b2;
      const q3 = ((a0h * b2h - p3) + a0h * b2l + a0l * b2h) + a0l * b2l;
      let p4 = a1 * b1;
      const q4 = ((a1h * b1h - p4) + a1h * b1l + a1l * b1h) + a1l * b1l;
      let p5 = a2 * b0;
      const q5 = ((a2h * b0h - p5) + a2h * b0l + a2l * b0h) + a2l * b0l;
      let r = p1 + p2, v = r - p1, u1 = (p2 - v) + (p1 - (r - v));
      let r2 = r + q0;
      v = r2 - r;
      let u2 = (q0 - v) + (r - (r2 - v));
      p1 = r2;
      r = u1 + u2;
      v = r - u1;
      q0 = (u2 - v) + (u1 - (r - v));
      p2 = r;
      r = p3 + p4;
      v = r - p3;
      u1 = (p4 - v) + (p3 - (r - v));
      r2 = r + p5;
      v = r2 - r;
      u2 = (p5 - v) + (r - (r2 - v));
      p5 = r2;
      r = u1 + u2;
      v = r - u1;
      p4 = (u2 - v) + (u1 - (r - v));
      p3 = r;
      r = p2 + p5;
      v = r - p2;
      u1 = (p5 - v) + (p2 - (r - v));
      r2 = r + q1;
      v = r2 - r;
      u2 = (q1 - v) + (r - (r2 - v));
      p2 = r2;
      r = u1 + u2;
      v = r - u1;
      q1 = (u2 - v) + (u1 - (r - v));
      p5 = r;
      r = p2 + q2;
      v = r - p2;
      q2 = (q2 - v) + (p2 - (r - v));
      p2 = r;
      let s3 = p3 + p5;
      v = s3 - p3;
      let e3 = (p5 - v) + (p3 - (s3 - v));
      r = s3 + q0;
      v = r - s3;
      e3 += (q0 - v) + (s3 - (r - v));
      s3 = r;
      r = s3 + q2;
      v = r - s3;
      e3 += (q2 - v) + (s3 - (r - v));
      s3 = r;
      const tail = a0 * b3 + a1 * b2 + a2 * b1 + a3 * b0 + q1 + q3 + q4 + q5 + p4 + e3;
      return qdRenorm5(p0, p1, p2, s3, tail, out);
  }
  function qdSqr(a0, a1, a2, a3, out) {
      let t;
      t = SPLITTER * a0;
      const a0h = t + (a0 - t), a0l = a0 - a0h;
      t = SPLITTER * a1;
      const a1h = t + (a1 - t), a1l = a1 - a1h;
      t = SPLITTER * a2;
      const a2h = t + (a2 - t), a2l = a2 - a2h;
      const p0 = a0 * a0, hl0 = a0h * a0l;
      let q0 = ((a0h * a0h - p0) + hl0 + hl0) + a0l * a0l;
      const a02 = 2.0 * a0, a02h = 2.0 * a0h, a02l = 2.0 * a0l;
      let p1 = a02 * a1, q1 = ((a02h * a1h - p1) + a02h * a1l + a02l * a1h) + a02l * a1l;
      let p2 = a02 * a2, q2 = ((a02h * a2h - p2) + a02h * a2l + a02l * a2h) + a02l * a2l;
      let p3 = a1 * a1;
      const hl1 = a1h * a1l;
      const q3 = ((a1h * a1h - p3) + hl1 + hl1) + a1l * a1l;
      let r = p1 + q0, v = r - p1;
      q0 = (q0 - v) + (p1 - (r - v));
      p1 = r;
      r = p2 + p3;
      v = r - p2;
      const u1 = (p3 - v) + (p2 - (r - v));
      const r2 = r + q0;
      v = r2 - r;
      const u2 = (q0 - v) + (r - (r2 - v));
      p2 = r2;
      r = u1 + u2;
      v = r - u1;
      q0 = (u2 - v) + (u1 - (r - v));
      p3 = r;
      r = p2 + q1;
      v = r - p2;
      q1 = (q1 - v) + (p2 - (r - v));
      p2 = r;
      const s3 = p3 + q1;
      v = s3 - p3;
      const e3 = (q1 - v) + (p3 - (s3 - v));
      const tail = 2.0 * (a0 * a3 + a1 * a2) + q0 + q2 + q3 + e3;
      return qdRenorm5(p0, p1, p2, s3, tail, out);
  }
  function qdMul1(a0, a1, a2, a3, b, out) {
      let t;
      t = SPLITTER * b;
      const bh = t + (b - t), bl = b - bh;
      t = SPLITTER * a0;
      const a0h = t + (a0 - t), a0l = a0 - a0h;
      t = SPLITTER * a1;
      const a1h = t + (a1 - t), a1l = a1 - a1h;
      t = SPLITTER * a2;
      const a2h = t + (a2 - t), a2l = a2 - a2h;
      const p0 = a0 * b, q0 = ((a0h * bh - p0) + a0h * bl + a0l * bh) + a0l * bl;
      let p1 = a1 * b, q1 = ((a1h * bh - p1) + a1h * bl + a1l * bh) + a1l * bl;
      let p2 = a2 * b, q2 = ((a2h * bh - p2) + a2h * bl + a2l * bh) + a2l * bl;
      const p3 = a3 * b;
      let s1 = p1 + q0, v = s1 - p1, e1 = (q0 - v) + (p1 - (s1 - v));
      let s2 = p2 + q1;
      v = s2 - p2;
      let e2 = (q1 - v) + (p2 - (s2 - v));
      let r = s2 + e1;
      v = r - s2;
      e1 = (e1 - v) + (s2 - (r - v));
      s2 = r;
      const s3 = p3 + q2 + e1 + e2;
      return qdRenorm5(p0, s1, s2, s3, 0.0, out);
  }
  function qdMul2(a0, a1, a2, a3, b0, b1, out) {
      return mul44(a0, a1, a2, a3, b0, b1, 0.0, 0.0, out);
  }
  class F64x4 {
      constructor(x0 = 0.0, x1 = 0.0, x2 = 0.0, x3 = 0.0) {
          this.x0 = x0;
          this.x1 = x1;
          this.x2 = x2;
          this.x3 = x3;
      }
      static get MAX_ORBIT_DIGITS() { return 56; }
      static get DIGITS() { return 63; }
      set(x0, x1 = 0.0, x2 = 0.0, x3 = 0.0) {
          this.x0 = x0;
          this.x1 = x1;
          this.x2 = x2;
          this.x3 = x3;
          return this;
      }
      copy(X) {
          this.x0 = X.x0;
          this.x1 = X.x1;
          this.x2 = X.x2;
          this.x3 = X.x3;
          return this;
      }
      static get Zero() { return _Q_ZERO; }
      static get One() { return _Q_ONE; }
      static get Pi() { return _Q_PI; }
      static get E() { return _Q_E; }
      static get Log2() {
          if (_Q_LOG2 === undefined)
              _Q_LOG2 = Object.freeze(F64x4.fromString(LN2_DECIMAL));
          return _Q_LOG2;
      }
      static clone(X) {
          return new F64x4(X.x0, X.x1, X.x2, X.x3);
      }
      static fromNumber(x) {
          return new F64x4(x, 0.0, 0.0, 0.0);
      }
      static fromDouble(d, out) {
          return out.set(d.hi, d.lo, 0.0, 0.0);
      }
      static fromTriple(t, out) {
          return out.set(t.x0, t.x1, t.x2, 0.0);
      }
      static fromParts(x0, x1, x2, x3, out) {
          return qdRenorm5(x0, x1, x2, x3, 0.0, out);
      }
      static fromBigIntFixed(bn, bits, out) {
          const dst = out;
          if (bn === 0n)
              return dst.set(0.0, 0.0, 0.0, 0.0);
          let rem = bn;
          let curBits = bits;
          const extractLimb = () => {
              if (rem === 0n)
                  return 0.0;
              const limb = bigIntFixedToF64(rem, curBits);
              if (limb === 0.0 || !Number.isFinite(limb))
                  return limb;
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
          if (!Number.isFinite(x0) || x0 === 0.0)
              return dst.set(x0, 0.0, 0.0, 0.0);
          const x1 = extractLimb();
          const x2 = extractLimb();
          const x3 = rem === 0n ? 0.0 : bigIntFixedToF64(rem, curBits);
          return qdRenorm5(x0, x1, x2, x3, 0.0, dst);
      }
      static fromFixed(v, out) {
          F64x4.fromInto(v, out);
          return out;
      }
      static fromInto(v, out) {
          if (typeof v === 'number')
              return out.set(v, 0.0, 0.0, 0.0);
          if (typeof v === 'string') {
              const parsed = F64x4.fromString(v);
              return out.copy(parsed);
          }
          if (typeof v === 'bigint')
              return F64x4.fromBigIntFixed(v, 0, out);
          if (v instanceof F64x4)
              return out.copy(v);
          if (v instanceof F64x3)
              return F64x4.fromTriple(v, out);
          if (v instanceof F64x2)
              return F64x4.fromDouble(v, out);
          if (v instanceof F64)
              return out.set(v.x, 0.0, 0.0, 0.0);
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
      static fromString(str) {
          const trimmed = needsTrim(str) ? str.trim() : str;
          const special = parseSpecialFloat(trimmed);
          if (special !== null) {
              const dst = new F64x4();
              return Number.isNaN(special) ? dst.set(NaN, NaN, NaN, NaN) : dst.set(special, 0.0, 0.0, 0.0);
          }
          const fast = tryParseQuadPlain(trimmed);
          if (fast !== null)
              return fast;
          if (!isDecimalString(trimmed))
              invalidNumber('F64x4.fromString', str);
          const dst = new F64x4();
          const parsed = parseDecimalToBigIntFixed(str, 74);
          if (parsed.kind === 1)
              return dst.set(parsed.sign < 0 ? -0.0 : 0.0, 0.0, 0.0, 0.0);
          if (parsed.kind === 2)
              return dst.set(parsed.sign < 0 ? -Infinity : Infinity, 0.0, 0.0, 0.0);
          if (parsed.kind === 3) {
              const special = parseSpecialFloat(str);
              if (special !== null)
                  return dst.set(special, special === special ? 0.0 : NaN, 0.0, 0.0);
              invalidNumber('F64x4.fromString', str);
          }
          F64x4.fromBigIntFixed(parsed.bn, parsed.bits, dst);
          return dst;
      }
      static from(v) {
          const out = new F64x4();
          F64x4.fromInto(v, out);
          return out;
      }
      toNumber() {
          return this.x0;
      }
      toParts(out) {
          out[0] = this.x0;
          out[1] = this.x1;
          out[2] = this.x2;
          out[3] = this.x3;
          return out;
      }
      toBigIntFixed(bits) {
          const addLimb = (val) => {
              if (val === 0.0 || !f64ToBigIntParts(val))
                  return 0n;
              const delta = bits - _f64Divex;
              return delta === 0 ? _f64Mant : (delta > 0 ? (_f64Mant << BigInt(delta)) : (_f64Mant >> BigInt(-delta)));
          };
          return addLimb(this.x0) + addLimb(this.x1) + addLimb(this.x2) + addLimb(this.x3);
      }
      frexp(out) {
          return frexpScalar(this.x0, out);
      }
      log10Abs() {
          return log10AbsScalar(this.x0);
      }
      negLog10Abs() {
          return negLog10AbsScalar(this.x0);
      }
      static deltaDivScale(a, b, scaleM, scaleE) {
          add44(a.x0, a.x1, a.x2, a.x3, -b.x0, -b.x1, -b.x2, -b.x3, _qt1);
          const d = _qt1.x0;
          if (d === 0.0)
              return 0.0;
          return (d / scaleM) * Math.pow(2, -scaleE);
      }
      privateFormat(digits, forceScientific) {
          if (Number.isNaN(this.x0))
              return 'NaN';
          if (!Number.isFinite(this.x0))
              return this.x0 > 0 ? 'Infinity' : '-Infinity';
          if (this.x0 === 0.0 && this.x1 === 0.0 && this.x2 === 0.0 && this.x3 === 0.0)
              return '0';
          const d = digits !== undefined
              ? Math.max(1, Math.min(64, digits | 0))
              : (this.x1 === 0.0 && this.x2 === 0.0 && this.x3 === 0.0 ? 16 : 63);
          const fast = formatQuadFast(this, d, forceScientific, digits !== undefined);
          if (fast !== null)
              return fast;
          return formatLimbsExact(this.x0, this.x1, this.x2, this.x3, d, forceScientific, digits !== undefined);
      }
      toScientific(digits) { return this.privateFormat(digits, true); }
      toExponential(precision) { return this.privateFormat(precision !== undefined ? precision + 1 : undefined, true); }
      toString(digits) { return this.privateFormat(digits, false); }
      static roundToDigits(X, _digits) { return F64x4.clone(X); }
      static trimToDigits(X, digits) {
          if (X.x0 === 0.0 && X.x1 === 0.0 && X.x2 === 0.0 && X.x3 === 0.0)
              return new F64x4(0.0, 0.0, 0.0, 0.0);
          return F64x4.fromString(X.toString(Math.max(2, Math.min(63, digits | 0))));
      }
      static isZero(X) {
          return X.x0 === 0.0 && X.x1 === 0.0 && X.x2 === 0.0 && X.x3 === 0.0;
      }
      static abs(X, out) {
          if (X.x0 < 0.0) {
              out.x0 = -X.x0;
              out.x1 = -X.x1;
              out.x2 = -X.x2;
              out.x3 = -X.x3;
          }
          else if (out !== X) {
              out.copy(X);
          }
      }
      static sign(X) {
          if (X.x0 > 0.0)
              return 1;
          if (X.x0 < 0.0)
              return -1;
          if (X.x1 > 0.0)
              return 1;
          if (X.x1 < 0.0)
              return -1;
          if (X.x2 > 0.0)
              return 1;
          if (X.x2 < 0.0)
              return -1;
          if (X.x3 > 0.0)
              return 1;
          if (X.x3 < 0.0)
              return -1;
          return 0;
      }
      static max(X, Y, out) {
          if (Number.isNaN(X.x0) || Number.isNaN(Y.x0)) {
              out.set(NaN, NaN, NaN, NaN);
              return;
          }
          const src = F64x4.cmp(X, Y) >= 0 ? X : Y;
          if (out !== src)
              out.copy(src);
      }
      static min(X, Y, out) {
          if (Number.isNaN(X.x0) || Number.isNaN(Y.x0)) {
              out.set(NaN, NaN, NaN, NaN);
              return;
          }
          const src = F64x4.cmp(X, Y) <= 0 ? X : Y;
          if (out !== src)
              out.copy(src);
      }
      static neg(X, out) {
          out.x0 = -X.x0;
          out.x1 = -X.x1;
          out.x2 = -X.x2;
          out.x3 = -X.x3;
      }
      static add(X, Y, out) {
          add44(X.x0, X.x1, X.x2, X.x3, Y.x0, Y.x1, Y.x2, Y.x3, out);
      }
      static sub(X, Y, out) {
          add44(X.x0, X.x1, X.x2, X.x3, -Y.x0, -Y.x1, -Y.x2, -Y.x3, out);
      }
      static mul(X, Y, out) {
          mul44(X.x0, X.x1, X.x2, X.x3, Y.x0, Y.x1, Y.x2, Y.x3, out);
      }
      static div(X, Y, out) {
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
          _ddInvA$1.hi = b0;
          _ddInvA$1.lo = b1;
          F64x2.inv(_ddInvA$1, _ddInvB$1);
          const r0 = _ddInvB$1.hi, r1 = _ddInvB$1.lo;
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
          _ddInvA$1.hi = s2;
          _ddInvA$1.lo = e2;
          F64x2.mul(_ddInvB$1, _ddInvA$1, _ddInvC);
          qdRenorm5(r0, r1, _ddInvC.hi, _ddInvC.lo, 0.0, _qt2);
          mul44(a0, a1, a2, a3, _qt2.x0, _qt2.x1, _qt2.x2, _qt2.x3, out);
      }
      static addNumber(X, f, out) {
          add44(X.x0, X.x1, X.x2, X.x3, f, 0.0, 0.0, 0.0, out);
      }
      static subNumber(X, f, out) {
          add44(X.x0, X.x1, X.x2, X.x3, -f, 0.0, 0.0, 0.0, out);
      }
      static mulNumber(X, f, out) {
          qdMul1(X.x0, X.x1, X.x2, X.x3, f, out);
      }
      static divNumber(X, f, out) {
          _qt3.set(f, 0.0, 0.0, 0.0);
          F64x4.div(X, _qt3, out);
      }
      static sqr(X, out) {
          qdSqr(X.x0, X.x1, X.x2, X.x3, out);
      }
      static inv(X, out) {
          _qt3.copy(X);
          _qt4.set(1.0, 0.0, 0.0, 0.0);
          F64x4.div(_qt4, _qt3, out);
      }
      static sqrt(X, out) {
          if (X.x0 === 0.0) {
              out.set(0.0, 0.0, 0.0, 0.0);
              return;
          }
          if (X.x0 < 0.0) {
              out.set(NaN, NaN, NaN, NaN);
              return;
          }
          _qSqrtA.copy(X);
          out.set(Math.sqrt(X.x0), 0.0, 0.0, 0.0);
          for (let i = 0; i < 3; i++) {
              F64x4.div(_qSqrtA, out, _qSqrtT);
              F64x4.add(out, _qSqrtT, out);
              out.x0 *= 0.5;
              out.x1 *= 0.5;
              out.x2 *= 0.5;
              out.x3 *= 0.5;
          }
      }
      static exp(X, out) { realExp(quadOps, X, out); }
      static log(X, out) { realLog(quadOps, X, out); }
      static sin(X, out) { realSin(quadOps, X, out); }
      static cos(X, out) { realCos(quadOps, X, out); }
      static pow(X, Y, out) { realPow(quadOps, X, Y, out); }
      static csqrAdd(zx, zy, cx, cy) {
          const x0 = zx.x0, x1 = zx.x1, x2 = zx.x2, x3 = zx.x3;
          const y0 = zy.x0, y1 = zy.x1, y2 = zy.x2, y3 = zy.x3;
          qdSqr(x0, x1, x2, x3, _qt1);
          qdSqr(y0, y1, y2, y3, _qt2);
          mul44(x0, x1, x2, x3, y0, y1, y2, y3, _qt3);
          add44(_qt1.x0, _qt1.x1, _qt1.x2, _qt1.x3, -_qt2.x0, -_qt2.x1, -_qt2.x2, -_qt2.x3, _qt1);
          add44(_qt1.x0, _qt1.x1, _qt1.x2, _qt1.x3, cx.x0, cx.x1, cx.x2, cx.x3, zx);
          add44(2.0 * _qt3.x0, 2.0 * _qt3.x1, 2.0 * _qt3.x2, 2.0 * _qt3.x3, cy.x0, cy.x1, cy.x2, cy.x3, zy);
      }
      static cmp(X, Y) {
          if (X.x0 !== Y.x0)
              return X.x0 < Y.x0 ? -1 : 1;
          if (X.x1 !== Y.x1)
              return X.x1 < Y.x1 ? -1 : 1;
          if (X.x2 !== Y.x2)
              return X.x2 < Y.x2 ? -1 : 1;
          return X.x3 < Y.x3 ? -1 : (X.x3 > Y.x3 ? 1 : 0);
      }
      static eq(X, Y) { return X.x0 === Y.x0 && X.x1 === Y.x1 && X.x2 === Y.x2 && X.x3 === Y.x3; }
      static ne(X, Y) { return !F64x4.eq(X, Y); }
      static gt(X, Y) { return F64x4.cmp(X, Y) > 0; }
      static lt(X, Y) { return F64x4.cmp(X, Y) < 0; }
      static ge(X, Y) { return F64x4.cmp(X, Y) >= 0; }
      static le(X, Y) { return F64x4.cmp(X, Y) <= 0; }
      isZero() { return F64x4.isZero(this); }
      add(y) { F64x4.add(this, y, this); return this; }
      sub(y) { F64x4.sub(this, y, this); return this; }
      mul(y) { F64x4.mul(this, y, this); return this; }
      div(y) { F64x4.div(this, y, this); return this; }
      addFrom(v) { F64x4.add(this, F64x4.from(v), this); return this; }
      subFrom(v) { F64x4.sub(this, F64x4.from(v), this); return this; }
      mulFrom(v) { F64x4.mul(this, F64x4.from(v), this); return this; }
      divFrom(v) { F64x4.div(this, F64x4.from(v), this); return this; }
      addNumber(f) { F64x4.addNumber(this, f, this); return this; }
      subNumber(f) { F64x4.subNumber(this, f, this); return this; }
      mulNumber(f) { F64x4.mulNumber(this, f, this); return this; }
      divNumber(f) { F64x4.divNumber(this, f, this); return this; }
      abs() { F64x4.abs(this, this); return this; }
      sign() { return F64x4.sign(this); }
      max(y) { F64x4.max(this, y, this); return this; }
      min(y) { F64x4.min(this, y, this); return this; }
      neg() { F64x4.neg(this, this); return this; }
      inv() { F64x4.inv(this, this); return this; }
      sqr() { F64x4.sqr(this, this); return this; }
      sqrt() { F64x4.sqrt(this, this); return this; }
      exp() { F64x4.exp(this, this); return this; }
      log() { F64x4.log(this, this); return this; }
      sin() { F64x4.sin(this, this); return this; }
      cos() { F64x4.cos(this, this); return this; }
      pow(y) { F64x4.pow(this, y, this); return this; }
      cmp(y) { return F64x4.cmp(this, y); }
      eq(y) { return F64x4.eq(this, y); }
      ne(y) { return F64x4.ne(this, y); }
      gt(y) { return F64x4.gt(this, y); }
      lt(y) { return F64x4.lt(this, y); }
      ge(y) { return F64x4.ge(this, y); }
      le(y) { return F64x4.le(this, y); }
  }
  const _Q_ZERO = Object.freeze(new F64x4(0.0, 0.0, 0.0, 0.0));
  const _Q_ONE = Object.freeze(new F64x4(1.0, 0.0, 0.0, 0.0));
  const _Q_PI = Object.freeze(new F64x4(3.141592653589793, 1.2246467991473532e-16, -2.9947698097183397e-33, 1.1124542208633655e-49));
  const _Q_E = Object.freeze(new F64x4(2.718281828459045, 1.4456468917292502e-16, -2.1277171080381768e-33, 1.5156301598412191e-49));
  let _Q_LOG2;
  const _ddInvA$1 = new F64x2();
  const _ddInvB$1 = new F64x2();
  const _ddInvC = new F64x2();
  const _qt1 = new F64x4();
  const _qt2 = new F64x4();
  const _qt3 = new F64x4();
  const _qt4 = new F64x4();
  const _qSqrtA = new F64x4();
  const _qSqrtT = new F64x4();
  function storeQuad(dst0, dst1, dst2, dst3, i, X) {
      dst0[i] = X.x0;
      dst1[i] = X.x1;
      dst2[i] = X.x2;
      dst3[i] = X.x3;
  }
  function initPow10$2() {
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
      qBlock.x0 = Q10S_0[15];
      qBlock.x1 = Q10S_1[15];
      qBlock.x2 = Q10S_2[15];
      qBlock.x3 = Q10S_3[15];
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
  initPow10$2();
  const quadOps = {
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
          out.x0 = scalePow2(a.x0, k);
          out.x1 = scalePow2(a.x1, k);
          out.x2 = scalePow2(a.x2, k);
          out.x3 = scalePow2(a.x3, k);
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
          if (n === null)
              return null;
          return F64x4.cmp(x, F64x4.fromNumber(n)) === 0 ? n : null;
      },
      onNegativeLog: () => { },
      onNegativePow: () => { },
  };

  const NUM_MAX_DIGITS = F64.MAX_ORBIT_DIGITS;
  const DD_MAX_DIGITS = F64x2.MAX_ORBIT_DIGITS;
  const TD_MAX_DIGITS = F64x3.MAX_ORBIT_DIGITS;
  const QD_MAX_DIGITS = F64x4.MAX_ORBIT_DIGITS;
  function roundingDigits(r) {
      return r === undefined ? _precision : (typeof r === 'number' ? r : r.digits);
  }
  function fpWorkingBits() {
      return _fpBits;
  }
  function fpAlign(x) {
      const bits = fpWorkingBits();
      if (x.bits !== bits)
          x.rescale(bits);
      return x;
  }
  function fpFrom(v) {
      if (v instanceof Fixed)
          return fpAlign(v.bits === fpWorkingBits() ? v : Fixed.clone(v));
      if (typeof v === 'number') {
          if (!Number.isFinite(v))
              throw new Error(`Invalid number: ${v}`);
          return fpAlign(Fixed.fromNumber(v));
      }
      return fpAlign(Fixed.from(v));
  }
  function fpRoundResult(x, r) {
      if (r === undefined && x.bits === fpWorkingBits())
          return x;
      return Fixed.roundToDigits(x, roundingDigits(r));
  }
  function fpAlignedPair(a, b) {
      if (!(a instanceof Fixed) || !(b instanceof Fixed))
          return null;
      const bits = fpWorkingBits();
      if (a.bits !== bits || b.bits !== bits)
          return null;
      return { x: a, y: b };
  }
  function fpAdd(a, b, r) {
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
  function fpSub(a, b, r) {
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
  function fpMul(a, b, r) {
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
  function fpDiv(a, b, r) {
      if (r === undefined && a instanceof Fixed && b instanceof Fixed && a.bits === _fpBits && b.bits === _fpBits) {
          if (b.bn === 0n)
              throw new RangeError('Fixed.div: division by zero');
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
  function fpCmp(a, b) {
      return Fixed.cmp(a instanceof Fixed ? a : fpFrom(a), b instanceof Fixed ? b : fpFrom(b));
  }
  function fpTrim(v, digits) {
      return Fixed.trimToDigits(v instanceof Fixed ? v : fpFrom(v), digits);
  }
  function fpDeltaDivScale(a, b, scaleM, scaleE) {
      return Fixed.deltaDivScale(a instanceof Fixed ? a : fpFrom(a), b instanceof Fixed ? b : fpFrom(b), scaleM, scaleE);
  }
  function fpCsqrAdd(zx, zy, cx, cy) {
      const x = zx, y = zy;
      if (x.bits === _fpBits) {
          const rx = x.bn, ry = y.bn;
          x.bn = (((rx - ry) * (rx + ry)) >> _fpShift) + cx.bn;
          y.bn = ((rx * ry) >> _fpShiftM1) + cy.bn;
          return;
      }
      Fixed.csqrAdd(x, y, cx, cy);
  }
  function fpAddInPlace(X, Y, out) {
      const x = X, y = Y;
      const dst = (out !== undefined ? out : x);
      if (x.bits === y.bits) {
          dst.bn = x.bn + y.bn;
          dst.bits = x.bits;
          dst.sig = 0;
          return dst;
      }
      Fixed.add(x, y, dst);
      return dst;
  }
  function fpSubInPlace(X, Y, out) {
      const x = X, y = Y;
      const dst = (out !== undefined ? out : x);
      if (x.bits === y.bits) {
          dst.bn = x.bn - y.bn;
          dst.bits = x.bits;
          dst.sig = 0;
          return dst;
      }
      Fixed.sub(x, y, dst);
      return dst;
  }
  function fpMulInPlace(X, Y, out) {
      const x = X, y = Y;
      const dst = (out !== undefined ? out : x);
      if (y.bits === _fpBits) {
          dst.bn = (x.bn * y.bn) >> _fpShift;
          dst.bits = x.bits;
          dst.sig = 0;
          return dst;
      }
      Fixed.mul(x, y, dst);
      return dst;
  }
  function fpSqrInPlace(X, out) {
      const x = X;
      const dst = (out !== undefined ? out : x);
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
  function fpClone(X, out) {
      return out !== undefined ? out.copy(X) : Fixed.clone(X);
  }
  function fpToNumber(a) {
      if (a instanceof Fixed)
          return binToNumber(a.bn, a.bits, a.bits === _fpBits ? _fpDrop64 : undefined);
      if (typeof a === 'number')
          return a;
      return genericToNumber(a);
  }
  function numFrom(v) {
      if (v instanceof F64)
          return v;
      if (typeof v === 'number') {
          if (!Number.isFinite(v))
              throw new Error(`Invalid number: ${v}`);
          return new F64(v);
      }
      return F64.from(v);
  }
  function numClone(X, out) {
      if (out instanceof F64)
          return out.copy(X);
      return F64.clone(X);
  }
  function add11(a, b) {
      const x = a instanceof F64 ? a : numFrom(a);
      const y = b instanceof F64 ? b : numFrom(b);
      return new F64(x.x + y.x);
  }
  function sub11(a, b) {
      const x = a instanceof F64 ? a : numFrom(a);
      const y = b instanceof F64 ? b : numFrom(b);
      return new F64(x.x - y.x);
  }
  function mul11(a, b) {
      const x = a instanceof F64 ? a : numFrom(a);
      const y = b instanceof F64 ? b : numFrom(b);
      return new F64(x.x * y.x);
  }
  function div11(a, b) {
      const x = a instanceof F64 ? a : numFrom(a);
      const y = b instanceof F64 ? b : numFrom(b);
      return new F64(x.x / y.x);
  }
  function numCmp(a, b) {
      return F64.cmp(a instanceof F64 ? a : numFrom(a), b instanceof F64 ? b : numFrom(b));
  }
  function numTrim(v, digits) {
      return F64.trimToDigits(v instanceof F64 ? v : numFrom(v), digits);
  }
  function numDeltaDivScale(a, b, scaleM, scaleE) {
      return F64.deltaDivScale(a instanceof F64 ? a : numFrom(a), b instanceof F64 ? b : numFrom(b), scaleM, scaleE);
  }
  function numCsqrAdd(zx, zy, cx, cy) {
      F64.csqrAdd(zx, zy, cx, cy);
  }
  function numAddInPlace(X, Y, out) {
      const dst = (out !== undefined ? out : X);
      F64.add(X, Y, dst);
      return dst;
  }
  function numSubInPlace(X, Y, out) {
      const dst = (out !== undefined ? out : X);
      F64.sub(X, Y, dst);
      return dst;
  }
  function numMulInPlace(X, Y, out) {
      const dst = (out !== undefined ? out : X);
      F64.mul(X, Y, dst);
      return dst;
  }
  function numSqrInPlace(X, out) {
      const dst = (out !== undefined ? out : X);
      F64.sqr(X, dst);
      return dst;
  }
  function ddFrom(v) {
      if (v instanceof F64x2)
          return v;
      if (typeof v === 'number') {
          if (!Number.isFinite(v))
              throw new Error(`Invalid number: ${v}`);
          return new F64x2(v, 0.0);
      }
      return F64x2.from(v);
  }
  function ddClone(X, out) {
      if (out instanceof F64x2)
          return out.copy(X);
      return F64x2.clone(X);
  }
  function add22(a, b) {
      const out = new F64x2();
      F64x2.add(a instanceof F64x2 ? a : ddFrom(a), b instanceof F64x2 ? b : ddFrom(b), out);
      return out;
  }
  function sub22(a, b) {
      const out = new F64x2();
      F64x2.sub(a instanceof F64x2 ? a : ddFrom(a), b instanceof F64x2 ? b : ddFrom(b), out);
      return out;
  }
  function mul22(a, b) {
      const out = new F64x2();
      F64x2.mul(a instanceof F64x2 ? a : ddFrom(a), b instanceof F64x2 ? b : ddFrom(b), out);
      return out;
  }
  function div22(a, b) {
      const out = new F64x2();
      F64x2.div(a instanceof F64x2 ? a : ddFrom(a), b instanceof F64x2 ? b : ddFrom(b), out);
      return out;
  }
  function ddCmp(a, b) {
      return F64x2.cmp(a instanceof F64x2 ? a : ddFrom(a), b instanceof F64x2 ? b : ddFrom(b));
  }
  function ddTrim(v, digits) {
      return F64x2.trimToDigits(v instanceof F64x2 ? v : ddFrom(v), digits);
  }
  function ddDeltaDivScale(a, b, scaleM, scaleE) {
      return F64x2.deltaDivScale(a instanceof F64x2 ? a : ddFrom(a), b instanceof F64x2 ? b : ddFrom(b), scaleM, scaleE);
  }
  function ddCsqrAdd(zx, zy, cx, cy) {
      F64x2.csqrAdd(zx, zy, cx, cy);
  }
  function ddAddInPlace(X, Y, out) {
      const dst = (out !== undefined ? out : X);
      F64x2.add(X, Y, dst);
      return dst;
  }
  function ddSubInPlace(X, Y, out) {
      const dst = (out !== undefined ? out : X);
      F64x2.sub(X, Y, dst);
      return dst;
  }
  function ddMulInPlace(X, Y, out) {
      const dst = (out !== undefined ? out : X);
      F64x2.mul(X, Y, dst);
      return dst;
  }
  function ddSqrInPlace(X, out) {
      const dst = (out !== undefined ? out : X);
      F64x2.sqr(X, dst);
      return dst;
  }
  function tdFrom(v) {
      if (v instanceof F64x3)
          return v;
      if (typeof v === 'number') {
          if (!Number.isFinite(v))
              throw new Error(`Invalid number: ${v}`);
          return new F64x3(v, 0.0, 0.0);
      }
      return F64x3.from(v);
  }
  function tdClone(X, out) {
      if (out instanceof F64x3)
          return out.copy(X);
      return F64x3.clone(X);
  }
  function add33$1(a, b) {
      const out = new F64x3();
      F64x3.add(a instanceof F64x3 ? a : tdFrom(a), b instanceof F64x3 ? b : tdFrom(b), out);
      return out;
  }
  function sub33(a, b) {
      const out = new F64x3();
      F64x3.sub(a instanceof F64x3 ? a : tdFrom(a), b instanceof F64x3 ? b : tdFrom(b), out);
      return out;
  }
  function mul33$1(a, b) {
      const out = new F64x3();
      F64x3.mul(a instanceof F64x3 ? a : tdFrom(a), b instanceof F64x3 ? b : tdFrom(b), out);
      return out;
  }
  function div33(a, b) {
      const out = new F64x3();
      F64x3.div(a instanceof F64x3 ? a : tdFrom(a), b instanceof F64x3 ? b : tdFrom(b), out);
      return out;
  }
  function tdCmpOp(a, b) {
      return F64x3.cmp(a instanceof F64x3 ? a : tdFrom(a), b instanceof F64x3 ? b : tdFrom(b));
  }
  function tdTrim(v, digits) {
      return F64x3.trimToDigits(v instanceof F64x3 ? v : tdFrom(v), digits);
  }
  function tdDeltaDivScale(a, b, scaleM, scaleE) {
      return F64x3.deltaDivScale(a instanceof F64x3 ? a : tdFrom(a), b instanceof F64x3 ? b : tdFrom(b), scaleM, scaleE);
  }
  function tdCsqrAdd(zx, zy, cx, cy) {
      F64x3.csqrAdd(zx, zy, cx, cy);
  }
  function tdAddInPlace(X, Y, out) {
      const dst = (out !== undefined ? out : X);
      F64x3.add(X, Y, dst);
      return dst;
  }
  function tdSubInPlace(X, Y, out) {
      const dst = (out !== undefined ? out : X);
      F64x3.sub(X, Y, dst);
      return dst;
  }
  function tdMulInPlace(X, Y, out) {
      const dst = (out !== undefined ? out : X);
      F64x3.mul(X, Y, dst);
      return dst;
  }
  function tdSqrInPlace(X, out) {
      const dst = (out !== undefined ? out : X);
      F64x3.sqr(X, dst);
      return dst;
  }
  function qdFrom(v) {
      if (v instanceof F64x4)
          return v;
      if (typeof v === 'number') {
          if (!Number.isFinite(v))
              throw new Error(`Invalid number: ${v}`);
          return new F64x4(v, 0.0, 0.0, 0.0);
      }
      return F64x4.from(v);
  }
  function qdClone(X, out) {
      if (out instanceof F64x4)
          return out.copy(X);
      return F64x4.clone(X);
  }
  function add44$1(a, b) {
      const out = new F64x4();
      F64x4.add(a instanceof F64x4 ? a : qdFrom(a), b instanceof F64x4 ? b : qdFrom(b), out);
      return out;
  }
  function sub44(a, b) {
      const out = new F64x4();
      F64x4.sub(a instanceof F64x4 ? a : qdFrom(a), b instanceof F64x4 ? b : qdFrom(b), out);
      return out;
  }
  function mul44$1(a, b) {
      const out = new F64x4();
      F64x4.mul(a instanceof F64x4 ? a : qdFrom(a), b instanceof F64x4 ? b : qdFrom(b), out);
      return out;
  }
  function div44(a, b) {
      const out = new F64x4();
      F64x4.div(a instanceof F64x4 ? a : qdFrom(a), b instanceof F64x4 ? b : qdFrom(b), out);
      return out;
  }
  function qdCmpOp(a, b) {
      return F64x4.cmp(a instanceof F64x4 ? a : qdFrom(a), b instanceof F64x4 ? b : qdFrom(b));
  }
  function qdTrim(v, digits) {
      return F64x4.trimToDigits(v instanceof F64x4 ? v : qdFrom(v), digits);
  }
  function qdDeltaDivScale(a, b, scaleM, scaleE) {
      return F64x4.deltaDivScale(a instanceof F64x4 ? a : qdFrom(a), b instanceof F64x4 ? b : qdFrom(b), scaleM, scaleE);
  }
  function qdCsqrAdd(zx, zy, cx, cy) {
      F64x4.csqrAdd(zx, zy, cx, cy);
  }
  function qdAddInPlace(X, Y, out) {
      const dst = (out !== undefined ? out : X);
      F64x4.add(X, Y, dst);
      return dst;
  }
  function qdSubInPlace(X, Y, out) {
      const dst = (out !== undefined ? out : X);
      F64x4.sub(X, Y, dst);
      return dst;
  }
  function qdMulInPlace(X, Y, out) {
      const dst = (out !== undefined ? out : X);
      F64x4.mul(X, Y, dst);
      return dst;
  }
  function qdSqrInPlace(X, out) {
      const dst = (out !== undefined ? out : X);
      F64x4.sqr(X, dst);
      return dst;
  }
  function numExp(a) {
      const out = new F64();
      F64.exp(a instanceof F64 ? a : numFrom(a), out);
      return out;
  }
  function numLog(a) {
      const out = new F64();
      F64.log(a instanceof F64 ? a : numFrom(a), out);
      return out;
  }
  function numSin(a) {
      const out = new F64();
      F64.sin(a instanceof F64 ? a : numFrom(a), out);
      return out;
  }
  function numCos(a) {
      const out = new F64();
      F64.cos(a instanceof F64 ? a : numFrom(a), out);
      return out;
  }
  function numPow(a, b) {
      const out = new F64();
      F64.pow(a instanceof F64 ? a : numFrom(a), b instanceof F64 ? b : numFrom(b), out);
      return out;
  }
  function ddExp(a) {
      const out = new F64x2();
      F64x2.exp(a instanceof F64x2 ? a : ddFrom(a), out);
      return out;
  }
  function ddLog(a) {
      const out = new F64x2();
      F64x2.log(a instanceof F64x2 ? a : ddFrom(a), out);
      return out;
  }
  function ddSin(a) {
      const out = new F64x2();
      F64x2.sin(a instanceof F64x2 ? a : ddFrom(a), out);
      return out;
  }
  function ddCos(a) {
      const out = new F64x2();
      F64x2.cos(a instanceof F64x2 ? a : ddFrom(a), out);
      return out;
  }
  function ddPow(a, b) {
      const out = new F64x2();
      F64x2.pow(a instanceof F64x2 ? a : ddFrom(a), b instanceof F64x2 ? b : ddFrom(b), out);
      return out;
  }
  function tdExp(a) {
      const out = new F64x3();
      F64x3.exp(a instanceof F64x3 ? a : tdFrom(a), out);
      return out;
  }
  function tdLog(a) {
      const out = new F64x3();
      F64x3.log(a instanceof F64x3 ? a : tdFrom(a), out);
      return out;
  }
  function tdSin(a) {
      const out = new F64x3();
      F64x3.sin(a instanceof F64x3 ? a : tdFrom(a), out);
      return out;
  }
  function tdCos(a) {
      const out = new F64x3();
      F64x3.cos(a instanceof F64x3 ? a : tdFrom(a), out);
      return out;
  }
  function tdPow(a, b) {
      const out = new F64x3();
      F64x3.pow(a instanceof F64x3 ? a : tdFrom(a), b instanceof F64x3 ? b : tdFrom(b), out);
      return out;
  }
  function qdExp(a) {
      const out = new F64x4();
      F64x4.exp(a instanceof F64x4 ? a : qdFrom(a), out);
      return out;
  }
  function qdLog(a) {
      const out = new F64x4();
      F64x4.log(a instanceof F64x4 ? a : qdFrom(a), out);
      return out;
  }
  function qdSin(a) {
      const out = new F64x4();
      F64x4.sin(a instanceof F64x4 ? a : qdFrom(a), out);
      return out;
  }
  function qdCos(a) {
      const out = new F64x4();
      F64x4.cos(a instanceof F64x4 ? a : qdFrom(a), out);
      return out;
  }
  function qdPow(a, b) {
      const out = new F64x4();
      F64x4.pow(a instanceof F64x4 ? a : qdFrom(a), b instanceof F64x4 ? b : qdFrom(b), out);
      return out;
  }
  function fpExp(a, r) {
      if (r === undefined && a instanceof Fixed && a.bits === _fpBits) {
          const out = new Fixed(0n, _fpBits, 0);
          Fixed.exp(a, out);
          return out;
      }
      const out = new Fixed(0n, fpWorkingBits());
      Fixed.exp(fpFrom(a), out);
      return fpRoundResult(out, r);
  }
  function fpLog(a, r) {
      if (r === undefined && a instanceof Fixed && a.bits === _fpBits) {
          const out = new Fixed(0n, _fpBits, 0);
          Fixed.log(a, out);
          return out;
      }
      const out = new Fixed(0n, fpWorkingBits());
      Fixed.log(fpFrom(a), out);
      return fpRoundResult(out, r);
  }
  function fpSin(a, r) {
      if (r === undefined && a instanceof Fixed && a.bits === _fpBits) {
          const out = new Fixed(0n, _fpBits, 0);
          Fixed.sin(a, out);
          return out;
      }
      const out = new Fixed(0n, fpWorkingBits());
      Fixed.sin(fpFrom(a), out);
      return fpRoundResult(out, r);
  }
  function fpCos(a, r) {
      if (r === undefined && a instanceof Fixed && a.bits === _fpBits) {
          const out = new Fixed(0n, _fpBits, 0);
          Fixed.cos(a, out);
          return out;
      }
      const out = new Fixed(0n, fpWorkingBits());
      Fixed.cos(fpFrom(a), out);
      return fpRoundResult(out, r);
  }
  function fpPow(a, b, r) {
      const out = new Fixed(0n, fpWorkingBits());
      Fixed.pow(fpFrom(a), fpFrom(b), out);
      return fpRoundResult(out, r);
  }
  let _mode = 'auto';
  let _precision = 16;
  let _fpBits = Fixed.bitsForDigits(16, true);
  let _fpShift = BigInt(_fpBits);
  let _fpShiftM1 = BigInt(_fpBits - 1);
  let _fpDrop64 = BigInt(_fpBits - 64);
  function genericToNumber(a) {
      if (typeof a === 'number')
          return a;
      if (a instanceof F64 || a instanceof F64x2 || a instanceof F64x3 || a instanceof F64x4 || a instanceof Fixed)
          return a.toNumber();
      return exports.float(a).toNumber();
  }
  function numToNumber(a) {
      if (a instanceof F64)
          return a.x;
      if (typeof a === 'number')
          return a;
      return genericToNumber(a);
  }
  function ddToNumber(a) {
      if (a instanceof F64x2)
          return a.hi;
      if (typeof a === 'number')
          return a;
      return genericToNumber(a);
  }
  function tdToNumber(a) {
      if (a instanceof F64x3)
          return a.x0;
      if (typeof a === 'number')
          return a;
      return genericToNumber(a);
  }
  function qdToNumber(a) {
      if (a instanceof F64x4)
          return a.x0;
      if (typeof a === 'number')
          return a;
      return genericToNumber(a);
  }
  exports.ZERO = F64x2.Zero;
  exports.ONE = F64x2.One;
  exports.float = ddFrom;
  exports.from = ddFromNew;
  exports.add = fpAdd;
  exports.sub = fpSub;
  exports.mul = fpMul;
  exports.div = fpDiv;
  exports.exp = fpExp;
  exports.log = fpLog;
  exports.sin = fpSin;
  exports.cos = fpCos;
  exports.pow = fpPow;
  exports.cmp = fpCmp;
  exports.trimToDigits = fpTrim;
  exports.deltaDivScale = fpDeltaDivScale;
  exports.csqrAdd = fpCsqrAdd;
  exports.addInPlace = fpAddInPlace;
  exports.subInPlace = fpSubInPlace;
  exports.mulInPlace = fpMulInPlace;
  exports.sqrInPlace = fpSqrInPlace;
  exports.clone = fpClone;
  exports.toNumber = ddToNumber;
  function normalizeMode(mode) {
      return (mode === 'f64' || mode === 'f64x2' || mode === 'f64x3' || mode === 'f64x4'
          || mode === 'fixed' || mode === 'auto') ? mode : _mode;
  }
  function getMode() {
      return _mode;
  }
  function getPrecision() {
      return _precision;
  }
  function setPrecision(digits) {
      _precision = Math.max(2, digits | 0);
      _fpBits = Fixed.bitsForDigits(_precision, true);
      _fpShift = BigInt(_fpBits);
      _fpShiftM1 = BigInt(_fpBits - 1);
      _fpDrop64 = BigInt(_fpBits - 64);
      if (_mode === 'auto')
          applyBackendTier(backendTierFor(_precision, 'auto'));
      return _precision;
  }
  function numFromNew(v) {
      if (typeof v === 'string')
          return F64.fromString(v);
      if (typeof v === 'number')
          return new F64(v);
      return F64.from(v);
  }
  function ddFromNew(v) {
      if (typeof v === 'string')
          return F64x2.fromString(v);
      if (typeof v === 'number')
          return new F64x2(v, 0.0);
      return F64x2.from(v);
  }
  function tdFromNew(v) {
      if (typeof v === 'string')
          return F64x3.fromString(v);
      if (typeof v === 'number')
          return new F64x3(v, 0.0, 0.0);
      return F64x3.from(v);
  }
  function qdFromNew(v) {
      if (typeof v === 'string')
          return F64x4.fromString(v);
      if (typeof v === 'number')
          return new F64x4(v, 0.0, 0.0, 0.0);
      return F64x4.from(v);
  }
  function fpFromNew(v) {
      if (typeof v === 'string')
          return Fixed.fromString(v, _fpBits);
      return fpAlign(Fixed.from(v));
  }
  function applyBackendTier(tier) {
      if (tier === 'f64') {
          exports.ZERO = F64.Zero;
          exports.ONE = F64.One;
          exports.float = numFrom;
          exports.from = numFromNew;
          exports.add = add11;
          exports.sub = sub11;
          exports.mul = mul11;
          exports.div = div11;
          exports.cmp = numCmp;
          exports.exp = numExp;
          exports.log = numLog;
          exports.sin = numSin;
          exports.cos = numCos;
          exports.pow = numPow;
          exports.trimToDigits = numTrim;
          exports.deltaDivScale = numDeltaDivScale;
          exports.csqrAdd = numCsqrAdd;
          exports.addInPlace = numAddInPlace;
          exports.subInPlace = numSubInPlace;
          exports.mulInPlace = numMulInPlace;
          exports.sqrInPlace = numSqrInPlace;
          exports.clone = numClone;
          exports.toNumber = numToNumber;
      }
      else if (tier === 'f64x2') {
          exports.ZERO = F64x2.Zero;
          exports.ONE = F64x2.One;
          exports.float = ddFrom;
          exports.from = ddFromNew;
          exports.add = add22;
          exports.sub = sub22;
          exports.mul = mul22;
          exports.div = div22;
          exports.cmp = ddCmp;
          exports.exp = ddExp;
          exports.log = ddLog;
          exports.sin = ddSin;
          exports.cos = ddCos;
          exports.pow = ddPow;
          exports.trimToDigits = ddTrim;
          exports.deltaDivScale = ddDeltaDivScale;
          exports.csqrAdd = ddCsqrAdd;
          exports.addInPlace = ddAddInPlace;
          exports.subInPlace = ddSubInPlace;
          exports.mulInPlace = ddMulInPlace;
          exports.sqrInPlace = ddSqrInPlace;
          exports.clone = ddClone;
          exports.toNumber = ddToNumber;
      }
      else if (tier === 'f64x3') {
          exports.ZERO = F64x3.Zero;
          exports.ONE = F64x3.One;
          exports.float = tdFrom;
          exports.from = tdFromNew;
          exports.add = add33$1;
          exports.sub = sub33;
          exports.mul = mul33$1;
          exports.div = div33;
          exports.cmp = tdCmpOp;
          exports.exp = tdExp;
          exports.log = tdLog;
          exports.sin = tdSin;
          exports.cos = tdCos;
          exports.pow = tdPow;
          exports.trimToDigits = tdTrim;
          exports.deltaDivScale = tdDeltaDivScale;
          exports.csqrAdd = tdCsqrAdd;
          exports.addInPlace = tdAddInPlace;
          exports.subInPlace = tdSubInPlace;
          exports.mulInPlace = tdMulInPlace;
          exports.sqrInPlace = tdSqrInPlace;
          exports.clone = tdClone;
          exports.toNumber = tdToNumber;
      }
      else if (tier === 'f64x4') {
          exports.ZERO = F64x4.Zero;
          exports.ONE = F64x4.One;
          exports.float = qdFrom;
          exports.from = qdFromNew;
          exports.add = add44$1;
          exports.sub = sub44;
          exports.mul = mul44$1;
          exports.div = div44;
          exports.cmp = qdCmpOp;
          exports.exp = qdExp;
          exports.log = qdLog;
          exports.sin = qdSin;
          exports.cos = qdCos;
          exports.pow = qdPow;
          exports.trimToDigits = qdTrim;
          exports.deltaDivScale = qdDeltaDivScale;
          exports.csqrAdd = qdCsqrAdd;
          exports.addInPlace = qdAddInPlace;
          exports.subInPlace = qdSubInPlace;
          exports.mulInPlace = qdMulInPlace;
          exports.sqrInPlace = qdSqrInPlace;
          exports.clone = qdClone;
          exports.toNumber = qdToNumber;
      }
      else {
          exports.ZERO = Fixed.Zero;
          exports.ONE = Fixed.One;
          exports.float = fpFrom;
          exports.from = fpFromNew;
          exports.add = fpAdd;
          exports.sub = fpSub;
          exports.mul = fpMul;
          exports.div = fpDiv;
          exports.cmp = fpCmp;
          exports.exp = fpExp;
          exports.log = fpLog;
          exports.sin = fpSin;
          exports.cos = fpCos;
          exports.pow = fpPow;
          exports.trimToDigits = fpTrim;
          exports.deltaDivScale = fpDeltaDivScale;
          exports.csqrAdd = fpCsqrAdd;
          exports.addInPlace = fpAddInPlace;
          exports.subInPlace = fpSubInPlace;
          exports.mulInPlace = fpMulInPlace;
          exports.sqrInPlace = fpSqrInPlace;
          exports.clone = fpClone;
          exports.toNumber = fpToNumber;
      }
  }
  function setMode(mode) {
      if (mode !== 'auto' && mode !== 'f64' && mode !== 'f64x2' && mode !== 'f64x3' && mode !== 'f64x4' && mode !== 'fixed') {
          throw new Error(`Invalid float mode: ${mode} (expected 'auto' | 'f64' | 'f64x2' | 'f64x3' | 'f64x4' | 'fixed')`);
      }
      _mode = mode;
      applyBackendTier(mode === 'auto' ? backendTierFor(_precision, 'auto') : mode);
      return _mode;
  }
  function backendTierFor(digits, mode) {
      const m = normalizeMode(mode);
      if (m === 'f64' || m === 'f64x2' || m === 'f64x3' || m === 'f64x4' || m === 'fixed')
          return m;
      if (digits <= NUM_MAX_DIGITS)
          return 'f64';
      if (digits <= DD_MAX_DIGITS)
          return 'f64x2';
      if (digits <= TD_MAX_DIGITS)
          return 'f64x3';
      if (digits <= QD_MAX_DIGITS)
          return 'f64x4';
      return 'fixed';
  }
  function useNumberFor(digits, mode) {
      return backendTierFor(digits, mode) === 'f64';
  }
  function useDoubleFor(digits, mode) {
      return backendTierFor(digits, mode) === 'f64x2';
  }
  function useTripleFor(digits, mode) {
      return backendTierFor(digits, mode) === 'f64x3';
  }
  function useQuadFor(digits, mode) {
      return backendTierFor(digits, mode) === 'f64x4';
  }
  function backendFor(mode) {
      const m = normalizeMode(mode);
      const tier = m === 'auto' ? backendTierFor(_precision, 'auto') : m;
      if (tier === 'f64')
          return F64;
      if (tier === 'f64x2')
          return F64x2;
      if (tier === 'f64x3')
          return F64x3;
      if (tier === 'f64x4')
          return F64x4;
      return Fixed;
  }
  function createFloat(mode = 'auto', digits) {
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
              scalar: (v) => F64.clone(numFrom(v)),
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
              scalar: (v) => F64x2.clone(ddFrom(v)),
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
              scalar: (v) => F64x3.clone(tdFrom(v)),
              float: tdFrom, add: add33$1, sub: sub33, mul: mul33$1, div: div33, cmp: tdCmpOp,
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
              scalar: (v) => F64x4.clone(qdFrom(v)),
              float: qdFrom, add: add44$1, sub: sub44, mul: mul44$1, div: div44, cmp: qdCmpOp,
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
          scalar: (v) => {
              const x = Fixed.from(v);
              if (x.bits !== bits)
                  x.rescale(bits);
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
  function rounding(digits) {
      const d = Math.max(2, digits | 0);
      return { digits: d, bits: Fixed.bitsForDigits(d, false) };
  }
  function negLog10Abs(hx) {
      return exports.float(hx).negLog10Abs();
  }
  function frexp(v, out) {
      const dst = out !== undefined ? out : { m: 0, e: 0 };
      const x = (v instanceof F64 || v instanceof F64x2 || v instanceof F64x3 || v instanceof F64x4 || v instanceof Fixed) ? v : exports.float(v);
      return x.frexp(dst);
  }
  applyBackendTier(backendTierFor(_precision, 'auto'));

  exports.DD_MAX_DIGITS = DD_MAX_DIGITS;
  exports.F64 = F64;
  exports.F64x2 = F64x2;
  exports.F64x3 = F64x3;
  exports.F64x4 = F64x4;
  exports.Fixed = Fixed;
  exports.NUM_MAX_DIGITS = NUM_MAX_DIGITS;
  exports.QD_MAX_DIGITS = QD_MAX_DIGITS;
  exports.TD_MAX_DIGITS = TD_MAX_DIGITS;
  exports.backendFor = backendFor;
  exports.backendTierFor = backendTierFor;
  exports.createFloat = createFloat;
  exports.frexp = frexp;
  exports.getMode = getMode;
  exports.getPrecision = getPrecision;
  exports.negLog10Abs = negLog10Abs;
  exports.rounding = rounding;
  exports.setMode = setMode;
  exports.setPrecision = setPrecision;
  exports.useDoubleFor = useDoubleFor;
  exports.useNumberFor = useNumberFor;
  exports.useQuadFor = useQuadFor;
  exports.useTripleFor = useTripleFor;

  return exports;

}({}));
