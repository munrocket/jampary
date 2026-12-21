var Floating = (function (exports) {
  'use strict';

  const SPLITTER = 134217729.0;
  const LOG2_HI = 0.6931471805599453;
  const LOG2_LO = 2.319046813846299e-17;
  const LOG10_2 = Math.LOG10E * Math.LN2;
  const _f64Buf = new ArrayBuffer(8);
  const _f64View = new Float64Array(_f64Buf);
  const _u32View = new Uint32Array(_f64Buf);
  const _isLittleEndian = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;
  const _hiWordIdx = _isLittleEndian ? 1 : 0;
  const _loWordIdx = 1 - _hiWordIdx;
  const _frexpTmp = { m: 0.0, e: 0 };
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
      frexpScalar(a, _frexpTmp);
      return (Math.log2(_frexpTmp.m) + _frexpTmp.e) * LOG10_2;
  }
  function negLog10AbsScalar(v) {
      const lg = -log10AbsScalar(v);
      if (!Number.isFinite(lg))
          return null;
      const nearest = Math.round(lg);
      return Math.abs(lg - nearest) < 1e-9 ? nearest : lg;
  }
  function formatExactBigInt(bn, bits, d, forceScientific) {
      if (bn === 0n)
          return '0';
      const neg = bn < 0n;
      const mag = neg ? -bn : bn;
      const bl = bigIntBitLength(mag);
      let exp10 = Math.floor((bl - 1 - bits) * LOG10_2);
      const pow10 = (n) => 10n ** BigInt(n);
      const hiBound = pow10(d);
      const loBound = pow10(d - 1);
      const shiftHalfEven = (k, sh) => {
          if (sh <= 0)
              return sh === 0 ? k : (k << BigInt(-sh));
          const s = BigInt(sh);
          const q = k >> s;
          const half = 1n << BigInt(sh - 1);
          const rem = k & ((1n << s) - 1n);
          return (rem > half || (rem === half && (q & 1n) === 1n)) ? q + 1n : q;
      };
      const divHalfEven = (num, den) => {
          const q = num / den;
          const rem = num - q * den;
          const twice = rem << 1n;
          return (twice > den || (twice === den && (q & 1n) === 1n)) ? q + 1n : q;
      };
      const computeScaled = (e10) => {
          const p = d - 1 - e10;
          if (p >= 0)
              return shiftHalfEven(mag * pow10(p), bits);
          return divHalfEven(mag, pow10(-p) << BigInt(bits));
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
      const trimmed = scaled.toString().replace(/0+$/, '') || '0';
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
          mag = (decInt * (10n ** BigInt(decExp))) << BigInt(bits);
      }
      else {
          const den = 10n ** BigInt(-decExp);
          const num = decInt << BigInt(bits);
          const q = num / den;
          const rem = num - q * den;
          const twice = rem << 1n;
          mag = (twice > den || (twice === den && (q & 1n) === 1n)) ? q + 1n : q;
      }
      return { kind: 0, sign, bn: neg ? -mag : mag, bits };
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
  class Single {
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
          return new Single(X.x);
      }
      static fromNumber(x) {
          return new Single(x);
      }
      static fromString(s) {
          return new Single(Number(s));
      }
      static from(v) {
          if (typeof v === 'bigint')
              return new Single(Number(v));
          if (v instanceof Quad)
              return new Single(v.x0);
          if (v instanceof Triple)
              return new Single(v.x0);
          if (v instanceof Double)
              return new Single(v.hi + v.lo);
          if (v instanceof Single)
              return Single.clone(v);
          if (v && typeof v.bn === 'bigint' && typeof v.bits === 'number') {
              return new Single(bigIntFixedToF64(v.bn, v.bits));
          }
          if (typeof v === 'number')
              return new Single(v);
          if (typeof v === 'string')
              return Single.fromString(v);
          if (v && typeof v.x === 'number' && typeof v.hi !== 'number' && typeof v.x0 !== 'number') {
              return new Single(v.x);
          }
          if (v && typeof v.hi === 'number' && typeof v.lo === 'number') {
              return new Single(v.hi + v.lo);
          }
          if (v && typeof v.x0 === 'number')
              return new Single(v.x0);
          return Single.fromString(String(v));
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
      static roundToDigits(X, _digits) { return Single.clone(X); }
      static trimToDigits(X, digits) {
          if (X.x === 0.0)
              return new Single(0.0);
          return Single.fromString(X.toString(Math.max(2, Math.min(15, digits | 0))));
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
      static neg(X, out) { out.x = -X.x; }
      static inv(X, out) { out.x = 1.0 / X.x; }
      static sqr(X, out) { out.x = X.x * X.x; }
      static sqrt(X, out) { out.x = Math.sqrt(X.x); }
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
      addFrom(v) { this.x += Single.from(v).x; return this; }
      subFrom(v) { this.x -= Single.from(v).x; return this; }
      mulFrom(v) { this.x *= Single.from(v).x; return this; }
      divFrom(v) { this.x /= Single.from(v).x; return this; }
      addNumber(f) { this.x += f; return this; }
      subNumber(f) { this.x -= f; return this; }
      mulNumber(f) { this.x *= f; return this; }
      divNumber(f) { this.x /= f; return this; }
      abs() { this.x = Math.abs(this.x); return this; }
      neg() { this.x = -this.x; return this; }
      inv() { this.x = 1.0 / this.x; return this; }
      sqr() { this.x *= this.x; return this; }
      sqrt() { this.x = Math.sqrt(this.x); return this; }
      cmp(y) { return Single.cmp(this, y); }
      eq(y) { return this.x === y.x; }
      ne(y) { return this.x !== y.x; }
      gt(y) { return this.x > y.x; }
      lt(y) { return this.x < y.x; }
      ge(y) { return this.x >= y.x; }
      le(y) { return this.x <= y.x; }
  }
  const _S_ZERO = Object.freeze(new Single(0.0));
  const _S_ONE = Object.freeze(new Single(1.0));
  const _S_PI = Object.freeze(new Single(Math.PI));
  const _S_E = Object.freeze(new Single(Math.E));
  const _S_LOG2 = Object.freeze(new Single(Math.LN2));
  class Double {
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
          return new Double(X.hi, X.lo);
      }
      static fromNumber(x) {
          return new Double(x, 0.0);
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
          Double.fromInto(v, out);
          return out;
      }
      static fromInto(v, out) {
          if (typeof v === 'bigint')
              return Double.fromBigIntFixed(v, 0, out);
          if (v instanceof Quad)
              return Double.fromParts(v.x0, v.x1, out);
          if (v instanceof Triple)
              return Double.fromParts(v.x0, v.x1, out);
          if (v instanceof Double)
              return out.copy(v);
          if (v instanceof Single)
              return out.set(v.x, 0.0);
          if (v && typeof v.bn === 'bigint' && typeof v.bits === 'number') {
              return Double.fromBigIntFixed(v.bn, v.bits, out);
          }
          if (typeof v === 'number')
              return out.set(v, 0.0);
          if (typeof v === 'string') {
              const parsed = Double.fromString(v);
              return out.copy(parsed);
          }
          if (v && typeof v.hi === 'number' && typeof v.lo === 'number') {
              return Double.fromParts(v.hi, v.lo, out);
          }
          if (v && typeof v.x0 === 'number' && typeof v.x1 === 'number') {
              return Double.fromParts(v.x0, v.x1, out);
          }
          const parsed = Double.fromString(String(v));
          return out.copy(parsed);
      }
      static from(v) {
          const out = new Double();
          Double.fromInto(v, out);
          return out;
      }
      static fromString(s) {
          const dst = new Double();
          s = s.trim();
          const first = s[0];
          const isPositive = first !== '-';
          if (first === '+' || first === '-')
              s = s.slice(1);
          if (s.includes('Infinity')) {
              const inf = isPositive ? Infinity : -Infinity;
              return dst.set(inf, inf);
          }
          const rex = /^(\d*\.?\d+)(?:[eE]([-+]?\d+))?/.exec(s);
          if (!rex)
              return dst.set(NaN, NaN);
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
              Double.mulNumber(_strTmp, parseInt(nextDigs, 10), _strTmp);
              Double.add(dst, _strTmp, dst);
          }
          if (!isPositive)
              Double.neg(dst, dst);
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
          const { bn, bits } = limbsToExactBigInt(this.hi, this.lo, 0.0, 0.0);
          const d = digits !== undefined ? Math.max(1, Math.min(34, digits | 0)) : (this.lo === 0.0 ? 16 : 31);
          return formatExactBigInt(bn, bits, d, forceScientific);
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
          return Double.clone(X);
      }
      static trimToDigits(X, digits) {
          if (X.hi === 0.0 && X.lo === 0.0)
              return new Double(0.0, 0.0);
          return Double.fromString(X.toString(Math.max(2, Math.min(31, digits | 0))));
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
      static neg(X, out) {
          out.hi = -X.hi;
          out.lo = -X.lo;
      }
      static inv(X, out) {
          const xh = X.hi;
          const s = 1.0 / xh;
          Double.mulNumber(X, s, _invTmp);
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
      static get Log2() { return _D_LOG2; }
      isZero() { return this.hi === 0.0 && this.lo === 0.0; }
      add(other) { Double.add(this, other, this); return this; }
      sub(other) { Double.sub(this, other, this); return this; }
      mul(other) { Double.mul(this, other, this); return this; }
      div(other) { Double.div(this, other, this); return this; }
      addFrom(v) { Double.add(this, Double.from(v), this); return this; }
      subFrom(v) { Double.sub(this, Double.from(v), this); return this; }
      mulFrom(v) { Double.mul(this, Double.from(v), this); return this; }
      divFrom(v) { Double.div(this, Double.from(v), this); return this; }
      addNumber(f) { Double.addNumber(this, f, this); return this; }
      subNumber(f) { Double.subNumber(this, f, this); return this; }
      mulNumber(f) { Double.mulNumber(this, f, this); return this; }
      divNumber(f) { Double.divNumber(this, f, this); return this; }
      cmp(other) { return Double.cmp(this, other); }
      eq(other) { return this.cmp(other) === 0; }
      ne(other) { return this.cmp(other) !== 0; }
      gt(other) { return this.cmp(other) > 0; }
      lt(other) { return this.cmp(other) < 0; }
      ge(other) { return this.cmp(other) >= 0; }
      le(other) { return this.cmp(other) <= 0; }
      abs() { Double.abs(this, this); return this; }
      neg() { Double.neg(this, this); return this; }
      inv() { Double.inv(this, this); return this; }
      sqr() { Double.sqr(this, this); return this; }
      sqrt() { Double.sqrt(this, this); return this; }
  }
  const _D_ZERO = Object.freeze(new Double(0.0, 0.0));
  const _D_ONE = Object.freeze(new Double(1.0, 0.0));
  const _D_PI = Object.freeze(new Double(3.141592653589793, 1.2246467991473532e-16));
  const _D_E = Object.freeze(new Double(2.718281828459045, 1.4456468917292502e-16));
  const _D_LOG2 = Object.freeze(new Double(LOG2_HI, LOG2_LO));
  const _invTmp = new Double();
  const _powBase = new Double();
  const _powAcc = new Double();
  const _strTmp = new Double();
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
              Double.mul(out, _powBase, out);
          e = Math.floor(e / 2);
          if (e > 0)
              Double.sqr(_powBase, _powBase);
      }
      if (negative) {
          _powAcc.set(1.0, 0.0);
          Double.div(_powAcc, out, out);
      }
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
  function tdAdd(a0, a1, a2, b0, b1, b2, out) {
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
  function tdMul(a0, a1, a2, b0, b1, b2, out) {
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
  class Triple {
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
      static get Log2() { return _T_LOG2; }
      static clone(X) {
          return new Triple(X.x0, X.x1, X.x2);
      }
      static fromNumber(x) {
          return new Triple(x, 0.0, 0.0);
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
          Triple.fromInto(v, out);
          return out;
      }
      static fromInto(v, out) {
          if (typeof v === 'bigint')
              return Triple.fromBigIntFixed(v, 0, out);
          if (v instanceof Quad)
              return Triple.fromParts(v.x0, v.x1, v.x2, out);
          if (v instanceof Triple)
              return out.copy(v);
          if (v instanceof Double)
              return Triple.fromDouble(v, out);
          if (v instanceof Single)
              return out.set(v.x, 0.0, 0.0);
          if (v && typeof v.bn === 'bigint' && typeof v.bits === 'number') {
              return Triple.fromBigIntFixed(v.bn, v.bits, out);
          }
          if (typeof v === 'number')
              return out.set(v, 0.0, 0.0);
          if (typeof v === 'string') {
              const parsed = Triple.fromString(v);
              return out.copy(parsed);
          }
          if (v && typeof v.hi === 'number' && typeof v.lo === 'number') {
              return Triple.fromParts(v.hi, v.lo, 0.0, out);
          }
          if (v && typeof v.x0 === 'number' && typeof v.x1 === 'number' && typeof v.x2 === 'number') {
              return Triple.fromParts(v.x0, v.x1, v.x2, out);
          }
          const parsed = Triple.fromString(String(v));
          return out.copy(parsed);
      }
      static fromString(str) {
          const dst = new Triple();
          const parsed = parseDecimalToBigIntFixed(str, 58);
          if (parsed.kind === 1)
              return dst.set(parsed.sign < 0 ? -0.0 : 0.0, 0.0, 0.0);
          if (parsed.kind === 2)
              return dst.set(parsed.sign < 0 ? -Infinity : Infinity, 0.0, 0.0);
          if (parsed.kind === 3)
              return dst.set(NaN, NaN, NaN);
          Triple.fromBigIntFixed(parsed.bn, parsed.bits, dst);
          return dst;
      }
      static from(v) {
          const out = new Triple();
          Triple.fromInto(v, out);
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
          tdAdd(a.x0, a.x1, a.x2, -b.x0, -b.x1, -b.x2, _tt1);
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
          const { bn, bits } = limbsToExactBigInt(this.x0, this.x1, this.x2, 0.0);
          const d = digits !== undefined
              ? Math.max(1, Math.min(48, digits | 0))
              : (this.x1 === 0.0 && this.x2 === 0.0 ? 16 : 47);
          return formatExactBigInt(bn, bits, d, forceScientific);
      }
      toScientific(digits) { return this.privateFormat(digits, true); }
      toExponential(precision) { return this.privateFormat(precision !== undefined ? precision + 1 : undefined, true); }
      toString(digits) { return this.privateFormat(digits, false); }
      static roundToDigits(X, _digits) { return Triple.clone(X); }
      static trimToDigits(X, digits) {
          if (X.x0 === 0.0 && X.x1 === 0.0 && X.x2 === 0.0)
              return new Triple(0.0, 0.0, 0.0);
          return Triple.fromString(X.toString(Math.max(2, Math.min(47, digits | 0))));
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
      static neg(X, out) {
          out.x0 = -X.x0;
          out.x1 = -X.x1;
          out.x2 = -X.x2;
      }
      static add(X, Y, out) {
          tdAdd(X.x0, X.x1, X.x2, Y.x0, Y.x1, Y.x2, out);
      }
      static sub(X, Y, out) {
          tdAdd(X.x0, X.x1, X.x2, -Y.x0, -Y.x1, -Y.x2, out);
      }
      static mul(X, Y, out) {
          tdMul(X.x0, X.x1, X.x2, Y.x0, Y.x1, Y.x2, out);
      }
      static div(X, Y, out) {
          const b0 = Y.x0, b1 = Y.x1, b2 = Y.x2;
          const q0 = X.x0 / b0;
          tdMul1(b0, b1, b2, q0, _tt1);
          tdAdd(X.x0, X.x1, X.x2, -_tt1.x0, -_tt1.x1, -_tt1.x2, _tt2);
          const q1 = _tt2.x0 / b0;
          tdMul1(b0, b1, b2, q1, _tt1);
          tdAdd(_tt2.x0, _tt2.x1, _tt2.x2, -_tt1.x0, -_tt1.x1, -_tt1.x2, _tt2);
          const q2 = _tt2.x0 / b0;
          tdMul1(b0, b1, b2, q2, _tt1);
          tdAdd(_tt2.x0, _tt2.x1, _tt2.x2, -_tt1.x0, -_tt1.x1, -_tt1.x2, _tt2);
          const q3 = _tt2.x0 / b0;
          tdRenorm4(q0, q1, q2, q3, out);
      }
      static addNumber(X, f, out) {
          tdAdd(X.x0, X.x1, X.x2, f, 0.0, 0.0, out);
      }
      static subNumber(X, f, out) {
          tdAdd(X.x0, X.x1, X.x2, -f, 0.0, 0.0, out);
      }
      static mulNumber(X, f, out) {
          tdMul1(X.x0, X.x1, X.x2, f, out);
      }
      static divNumber(X, f, out) {
          _tt3.set(f, 0.0, 0.0);
          Triple.div(X, _tt3, out);
      }
      static sqr(X, out) {
          tdSqr(X.x0, X.x1, X.x2, out);
      }
      static inv(X, out) {
          _tt3.copy(X);
          _tt4.set(1.0, 0.0, 0.0);
          Triple.div(_tt4, _tt3, out);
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
              Triple.div(_tSqrtA, out, _tSqrtT);
              Triple.add(out, _tSqrtT, out);
              out.x0 *= 0.5;
              out.x1 *= 0.5;
              out.x2 *= 0.5;
          }
      }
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
      static ne(X, Y) { return !Triple.eq(X, Y); }
      static gt(X, Y) { return Triple.cmp(X, Y) > 0; }
      static lt(X, Y) { return Triple.cmp(X, Y) < 0; }
      static ge(X, Y) { return Triple.cmp(X, Y) >= 0; }
      static le(X, Y) { return Triple.cmp(X, Y) <= 0; }
      isZero() { return Triple.isZero(this); }
      add(y) { Triple.add(this, y, this); return this; }
      sub(y) { Triple.sub(this, y, this); return this; }
      mul(y) { Triple.mul(this, y, this); return this; }
      div(y) { Triple.div(this, y, this); return this; }
      addFrom(v) { Triple.add(this, Triple.from(v), this); return this; }
      subFrom(v) { Triple.sub(this, Triple.from(v), this); return this; }
      mulFrom(v) { Triple.mul(this, Triple.from(v), this); return this; }
      divFrom(v) { Triple.div(this, Triple.from(v), this); return this; }
      addNumber(f) { Triple.addNumber(this, f, this); return this; }
      subNumber(f) { Triple.subNumber(this, f, this); return this; }
      mulNumber(f) { Triple.mulNumber(this, f, this); return this; }
      divNumber(f) { Triple.divNumber(this, f, this); return this; }
      abs() { Triple.abs(this, this); return this; }
      neg() { Triple.neg(this, this); return this; }
      inv() { Triple.inv(this, this); return this; }
      sqr() { Triple.sqr(this, this); return this; }
      sqrt() { Triple.sqrt(this, this); return this; }
      cmp(y) { return Triple.cmp(this, y); }
      eq(y) { return Triple.eq(this, y); }
      ne(y) { return Triple.ne(this, y); }
      gt(y) { return Triple.gt(this, y); }
      lt(y) { return Triple.lt(this, y); }
      ge(y) { return Triple.ge(this, y); }
      le(y) { return Triple.le(this, y); }
  }
  const _T_ZERO = Object.freeze(new Triple(0.0, 0.0, 0.0));
  const _T_ONE = Object.freeze(new Triple(1.0, 0.0, 0.0));
  const _T_PI = Object.freeze(new Triple(3.141592653589793, 1.2246467991473532e-16, -2.9947698097183397e-33));
  const _T_E = Object.freeze(new Triple(2.718281828459045, 1.4456468917292502e-16, -2.1277171080381768e-33));
  const _T_LOG2 = Object.freeze(new Triple(LOG2_HI, LOG2_LO, 5.707708438416212e-34));
  const _tt1 = new Triple();
  const _tt2 = new Triple();
  const _tt3 = new Triple();
  const _tt4 = new Triple();
  const _tSqrtA = new Triple();
  const _tSqrtT = new Triple();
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
  function qdAdd(a0, a1, a2, a3, b0, b1, b2, b3, out) {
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
  function qdMul(a0, a1, a2, a3, b0, b1, b2, b3, out) {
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
  class Quad {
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
      static get Log2() { return _Q_LOG2; }
      static clone(X) {
          return new Quad(X.x0, X.x1, X.x2, X.x3);
      }
      static fromNumber(x) {
          return new Quad(x, 0.0, 0.0, 0.0);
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
          Quad.fromInto(v, out);
          return out;
      }
      static fromInto(v, out) {
          if (typeof v === 'bigint')
              return Quad.fromBigIntFixed(v, 0, out);
          if (v instanceof Quad)
              return out.copy(v);
          if (v instanceof Triple)
              return Quad.fromTriple(v, out);
          if (v instanceof Double)
              return Quad.fromDouble(v, out);
          if (v instanceof Single)
              return out.set(v.x, 0.0, 0.0, 0.0);
          if (v && typeof v.bn === 'bigint' && typeof v.bits === 'number') {
              return Quad.fromBigIntFixed(v.bn, v.bits, out);
          }
          if (typeof v === 'number')
              return out.set(v, 0.0, 0.0, 0.0);
          if (typeof v === 'string') {
              const parsed = Quad.fromString(v);
              return out.copy(parsed);
          }
          if (v && typeof v.hi === 'number' && typeof v.lo === 'number') {
              return Quad.fromParts(v.hi, v.lo, 0.0, 0.0, out);
          }
          if (v && typeof v.x0 === 'number' && typeof v.x1 === 'number') {
              return Quad.fromParts(v.x0, v.x1, v.x2 || 0.0, v.x3 || 0.0, out);
          }
          const parsed = Quad.fromString(String(v));
          return out.copy(parsed);
      }
      static fromString(str) {
          const dst = new Quad();
          const parsed = parseDecimalToBigIntFixed(str, 74);
          if (parsed.kind === 1)
              return dst.set(parsed.sign < 0 ? -0.0 : 0.0, 0.0, 0.0, 0.0);
          if (parsed.kind === 2)
              return dst.set(parsed.sign < 0 ? -Infinity : Infinity, 0.0, 0.0, 0.0);
          if (parsed.kind === 3)
              return dst.set(NaN, NaN, NaN, NaN);
          Quad.fromBigIntFixed(parsed.bn, parsed.bits, dst);
          return dst;
      }
      static from(v) {
          const out = new Quad();
          Quad.fromInto(v, out);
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
          qdAdd(a.x0, a.x1, a.x2, a.x3, -b.x0, -b.x1, -b.x2, -b.x3, _qt1);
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
          const { bn, bits } = limbsToExactBigInt(this.x0, this.x1, this.x2, this.x3);
          const d = digits !== undefined
              ? Math.max(1, Math.min(64, digits | 0))
              : (this.x1 === 0.0 && this.x2 === 0.0 && this.x3 === 0.0 ? 16 : 63);
          return formatExactBigInt(bn, bits, d, forceScientific);
      }
      toScientific(digits) { return this.privateFormat(digits, true); }
      toExponential(precision) { return this.privateFormat(precision !== undefined ? precision + 1 : undefined, true); }
      toString(digits) { return this.privateFormat(digits, false); }
      static roundToDigits(X, _digits) { return Quad.clone(X); }
      static trimToDigits(X, digits) {
          if (X.x0 === 0.0 && X.x1 === 0.0 && X.x2 === 0.0 && X.x3 === 0.0)
              return new Quad(0.0, 0.0, 0.0, 0.0);
          return Quad.fromString(X.toString(Math.max(2, Math.min(63, digits | 0))));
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
      static neg(X, out) {
          out.x0 = -X.x0;
          out.x1 = -X.x1;
          out.x2 = -X.x2;
          out.x3 = -X.x3;
      }
      static add(X, Y, out) {
          qdAdd(X.x0, X.x1, X.x2, X.x3, Y.x0, Y.x1, Y.x2, Y.x3, out);
      }
      static sub(X, Y, out) {
          qdAdd(X.x0, X.x1, X.x2, X.x3, -Y.x0, -Y.x1, -Y.x2, -Y.x3, out);
      }
      static mul(X, Y, out) {
          qdMul(X.x0, X.x1, X.x2, X.x3, Y.x0, Y.x1, Y.x2, Y.x3, out);
      }
      static div(X, Y, out) {
          const b0 = Y.x0, b1 = Y.x1, b2 = Y.x2, b3 = Y.x3;
          const q0 = X.x0 / b0;
          qdMul1(b0, b1, b2, b3, q0, _qt1);
          qdAdd(X.x0, X.x1, X.x2, X.x3, -_qt1.x0, -_qt1.x1, -_qt1.x2, -_qt1.x3, _qt2);
          const q1 = _qt2.x0 / b0;
          qdMul1(b0, b1, b2, b3, q1, _qt1);
          qdAdd(_qt2.x0, _qt2.x1, _qt2.x2, _qt2.x3, -_qt1.x0, -_qt1.x1, -_qt1.x2, -_qt1.x3, _qt2);
          const q2 = _qt2.x0 / b0;
          qdMul1(b0, b1, b2, b3, q2, _qt1);
          qdAdd(_qt2.x0, _qt2.x1, _qt2.x2, _qt2.x3, -_qt1.x0, -_qt1.x1, -_qt1.x2, -_qt1.x3, _qt2);
          const q3 = _qt2.x0 / b0;
          qdMul1(b0, b1, b2, b3, q3, _qt1);
          qdAdd(_qt2.x0, _qt2.x1, _qt2.x2, _qt2.x3, -_qt1.x0, -_qt1.x1, -_qt1.x2, -_qt1.x3, _qt2);
          const q4 = _qt2.x0 / b0;
          qdRenorm5(q0, q1, q2, q3, q4, out);
      }
      static addNumber(X, f, out) {
          qdAdd(X.x0, X.x1, X.x2, X.x3, f, 0.0, 0.0, 0.0, out);
      }
      static subNumber(X, f, out) {
          qdAdd(X.x0, X.x1, X.x2, X.x3, -f, 0.0, 0.0, 0.0, out);
      }
      static mulNumber(X, f, out) {
          qdMul1(X.x0, X.x1, X.x2, X.x3, f, out);
      }
      static divNumber(X, f, out) {
          _qt3.set(f, 0.0, 0.0, 0.0);
          Quad.div(X, _qt3, out);
      }
      static sqr(X, out) {
          qdSqr(X.x0, X.x1, X.x2, X.x3, out);
      }
      static inv(X, out) {
          _qt3.copy(X);
          _qt4.set(1.0, 0.0, 0.0, 0.0);
          Quad.div(_qt4, _qt3, out);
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
              Quad.div(_qSqrtA, out, _qSqrtT);
              Quad.add(out, _qSqrtT, out);
              out.x0 *= 0.5;
              out.x1 *= 0.5;
              out.x2 *= 0.5;
              out.x3 *= 0.5;
          }
      }
      static csqrAdd(zx, zy, cx, cy) {
          const x0 = zx.x0, x1 = zx.x1, x2 = zx.x2, x3 = zx.x3;
          const y0 = zy.x0, y1 = zy.x1, y2 = zy.x2, y3 = zy.x3;
          qdSqr(x0, x1, x2, x3, _qt1);
          qdSqr(y0, y1, y2, y3, _qt2);
          qdMul(x0, x1, x2, x3, y0, y1, y2, y3, _qt3);
          qdAdd(_qt1.x0, _qt1.x1, _qt1.x2, _qt1.x3, -_qt2.x0, -_qt2.x1, -_qt2.x2, -_qt2.x3, _qt1);
          qdAdd(_qt1.x0, _qt1.x1, _qt1.x2, _qt1.x3, cx.x0, cx.x1, cx.x2, cx.x3, zx);
          qdAdd(2.0 * _qt3.x0, 2.0 * _qt3.x1, 2.0 * _qt3.x2, 2.0 * _qt3.x3, cy.x0, cy.x1, cy.x2, cy.x3, zy);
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
      static ne(X, Y) { return !Quad.eq(X, Y); }
      static gt(X, Y) { return Quad.cmp(X, Y) > 0; }
      static lt(X, Y) { return Quad.cmp(X, Y) < 0; }
      static ge(X, Y) { return Quad.cmp(X, Y) >= 0; }
      static le(X, Y) { return Quad.cmp(X, Y) <= 0; }
      isZero() { return Quad.isZero(this); }
      add(y) { Quad.add(this, y, this); return this; }
      sub(y) { Quad.sub(this, y, this); return this; }
      mul(y) { Quad.mul(this, y, this); return this; }
      div(y) { Quad.div(this, y, this); return this; }
      addFrom(v) { Quad.add(this, Quad.from(v), this); return this; }
      subFrom(v) { Quad.sub(this, Quad.from(v), this); return this; }
      mulFrom(v) { Quad.mul(this, Quad.from(v), this); return this; }
      divFrom(v) { Quad.div(this, Quad.from(v), this); return this; }
      addNumber(f) { Quad.addNumber(this, f, this); return this; }
      subNumber(f) { Quad.subNumber(this, f, this); return this; }
      mulNumber(f) { Quad.mulNumber(this, f, this); return this; }
      divNumber(f) { Quad.divNumber(this, f, this); return this; }
      abs() { Quad.abs(this, this); return this; }
      neg() { Quad.neg(this, this); return this; }
      inv() { Quad.inv(this, this); return this; }
      sqr() { Quad.sqr(this, this); return this; }
      sqrt() { Quad.sqrt(this, this); return this; }
      cmp(y) { return Quad.cmp(this, y); }
      eq(y) { return Quad.eq(this, y); }
      ne(y) { return Quad.ne(this, y); }
      gt(y) { return Quad.gt(this, y); }
      lt(y) { return Quad.lt(this, y); }
      ge(y) { return Quad.ge(this, y); }
      le(y) { return Quad.le(this, y); }
  }
  const _Q_ZERO = Object.freeze(new Quad(0.0, 0.0, 0.0, 0.0));
  const _Q_ONE = Object.freeze(new Quad(1.0, 0.0, 0.0, 0.0));
  const _Q_PI = Object.freeze(new Quad(3.141592653589793, 1.2246467991473532e-16, -2.9947698097183397e-33, 1.1124542208633655e-49));
  const _Q_E = Object.freeze(new Quad(2.718281828459045, 1.4456468917292502e-16, -2.1277171080381768e-33, 1.5156301598412191e-49));
  const _Q_LOG2 = Object.freeze(new Quad(LOG2_HI, LOG2_LO, 5.707708438416212e-34, -3.5824322106018114e-50));
  const _qt1 = new Quad();
  const _qt2 = new Quad();
  const _qt3 = new Quad();
  const _qt4 = new Quad();
  const _qSqrtA = new Quad();
  const _qSqrtT = new Quad();

  exports.Double = Double;
  exports.Quad = Quad;
  exports.Single = Single;
  exports.Triple = Triple;
  exports.default = Double;
  exports.oneSqr = oneSqr;
  exports.twoProd = twoProd;
  exports.twoSum = twoSum;

  return exports;

}({}));
