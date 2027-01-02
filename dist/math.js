var JamparyMath = (function (exports, jampary) {
    'use strict';

    const LOG10_2$1 = Math.LOG10E * Math.LN2;
    const INV_2_64 = 2 ** -64;
    const TWO_52 = 2 ** 52;
    const INV_POW2 = new Float64Array(1023);
    for (let i = 0; i <= 1022; i++)
        INV_POW2[i] = 2 ** -i;
    const INV_POW2_960 = INV_POW2[960];
    const _blBits = [];
    const _blShift = [];
    const _blPow = [];
    let _blLen = 0;
    const _f64Buf$1 = new Float64Array(1);
    new Uint32Array(_f64Buf$1.buffer);
    const _shiftArr = new Array(4096);
    const _shiftMap = new Map();
    const _drop64Arr = new Array(4096);
    const _drop64Map = new Map();
    new Array(4096);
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
    const _pow10Arr = new Array(1024);
    _pow10Arr[0] = 1n;
    _pow10Arr[1] = 10n;
    _pow10Arr[2] = 100n;
    _pow10Arr[4] = 10000n;
    _pow10Arr[8] = 100000000n;
    _pow10Arr[16] = 10000000000000000n;
    const _pow10Cache = new Map();
    function pow10(n) {
        if (n <= 0)
            return 1n;
        if (n < 1024) {
            let v = _pow10Arr[n];
            if (v !== undefined)
                return v;
            const half = pow10(n >>> 1);
            v = (n & 1) ? half * half * 10n : half * half;
            _pow10Arr[n] = v;
            return v;
        }
        let v = _pow10Cache.get(n);
        if (v !== undefined)
            return v;
        const half = pow10(n >>> 1);
        v = (n & 1) ? half * half * 10n : half * half;
        if (_pow10Cache.size < 2048)
            _pow10Cache.set(n, v);
        return v;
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
    const _fracMaskArr = new Array(4096);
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
    function fracMaskBig(bits) {
        let s = _fracMaskArr[bits];
        if (s === undefined) {
            s = (1n << shiftBig(bits)) - 1n;
            _fracMaskArr[bits] = s;
        }
        return s;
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
    function binToNumber(bn, bits, drop64) {
        if (bn === 0n)
            return 0;
        if (bits >= 0 && bits <= 1022) {
            const v = Number(bn);
            if (Number.isFinite(v))
                return v * INV_POW2[bits];
        }
        if (bits >= 64) {
            const d = drop64Big(bits);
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
    const _TEN15_N = 1000000000000000n;
    const _PAD15 = '000000000000000';
    function padWidth(x, w) {
        const s = '' + x;
        return s.length < w ? _PAD15.slice(15 - (w - s.length)) + s : s;
    }
    function decExact(v, d) {
        if (d <= 15)
            return padWidth(Number(v), d);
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
    function bigIntToDecimal(v, d) {
        if (d <= 15)
            return '' + Number(v);
        if (d <= 30) {
            const hi = v / _TEN15_N;
            const lo = v - hi * _TEN15_N;
            return hi === 0n ? ('' + Number(lo)) : ('' + Number(hi) + padWidth(Number(lo), 15));
        }
        const half = d >>> 1;
        const p = pow10(half);
        const hi = v / p;
        const lo = v - hi * p;
        if (hi === 0n)
            return bigIntToDecimal(lo, half);
        return bigIntToDecimal(hi, d - half) + decExact(lo, half);
    }
    function computeScaledDigits(mag, bits, d, e10) {
        const p = d - 1 - e10;
        if (p >= 0)
            return shiftRightRoundHalfEven(mag * pow10(p), bits);
        return divRoundHalfEven(mag, pow10(-p) << shiftBig(bits));
    }
    function finishFormat(neg, exp10, scaled, d, forceScientific, keepTrailingZeros) {
        let rawDigits = bigIntToDecimal(scaled, d);
        if (keepTrailingZeros) {
            if (rawDigits.length < d)
                rawDigits += '0'.repeat(d - rawDigits.length);
        }
        else {
            let end = rawDigits.length;
            while (end > 1 && rawDigits.charCodeAt(end - 1) === 48)
                end--;
            if (end < rawDigits.length)
                rawDigits = rawDigits.slice(0, end);
        }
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
    const _POW10_NUM = [
        1, 10, 100, 1000, 10000, 100000, 1000000, 10000000, 100000000,
        1000000000, 10000000000, 100000000000, 1000000000000,
        10000000000000, 100000000000000, 1000000000000000,
    ];
    const _fmtChunks = new Array(16);
    function tryFormatFixedFast(neg, mag, bits, d, keepTrailingZeros) {
        const sh = shiftBig(bits);
        const mask = fracMaskBig(bits);
        const half = halfBitBig(bits);
        const intBig = mag >> sh;
        let prefix;
        let frac;
        let moreDigits;
        let hasDotPrefix;
        if (intBig > 0n) {
            if (intBig >= _TEN15_N)
                return null;
            const ipStr = '' + Number(intBig);
            const ipLen = ipStr.length;
            if (d <= ipLen)
                return null;
            prefix = (neg ? '-' : '') + ipStr;
            frac = mag & mask;
            moreDigits = d - ipLen;
            hasDotPrefix = false;
        }
        else {
            frac = mag * _TEN15_N;
            const q0 = Number(frac >> sh);
            if (q0 === 0)
                return null;
            frac &= mask;
            const q0Str = '' + q0;
            const have = q0Str.length;
            if (d <= have)
                return null;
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
                if (last >= _POW10_NUM[rem])
                    return null;
            }
        }
        else {
            last = _fmtChunks[nChunks - 1];
            if (frac > half || (frac === half && (last & 1) === 1)) {
                last += 1;
                if (last >= 1000000000000000)
                    return null;
                _fmtChunks[nChunks - 1] = last;
            }
        }
        let fracStr = '';
        for (let i = 0; i < nChunks; i++) {
            fracStr += padWidth(_fmtChunks[i], 15);
        }
        if (rem > 0)
            fracStr += padWidth(last, rem);
        if (keepTrailingZeros) {
            return hasDotPrefix ? prefix + fracStr : prefix + '.' + fracStr;
        }
        let end = fracStr.length;
        while (end > 0 && fracStr.charCodeAt(end - 1) === 48)
            end--;
        if (end === 0) {
            if (!hasDotPrefix)
                return prefix;
            let pe = prefix.length;
            while (pe > 1 && prefix.charCodeAt(pe - 1) === 48)
                pe--;
            return pe < prefix.length ? prefix.slice(0, pe) : prefix;
        }
        const trimmed = end < fracStr.length ? fracStr.slice(0, end) : fracStr;
        return hasDotPrefix ? prefix + trimmed : prefix + '.' + trimmed;
    }
    function formatFixed(bn, bits, sig, forceScientific, keepTrailingZeros = false) {
        if (bn === 0n)
            return '0';
        const neg = bn < 0n;
        const mag = neg ? -bn : bn;
        const d = Math.max(1, sig | 0);
        if (!forceScientific && d <= 220 && bits > 0 && bits < 4096) {
            const fast = tryFormatFixedFast(neg, mag, bits, d, keepTrailingZeros);
            if (fast !== null)
                return fast;
        }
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
        let exp10 = Math.floor((bl - 1 - bits) * LOG10_2$1);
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
    function mixedBackends$1(op) {
        throw new TypeError(`${op}: mixed backends`);
    }
    function isF64x4Value(x) {
        return x != null && typeof x.x3 === 'number';
    }
    function isF64x3Value(x) {
        return x != null && typeof x.x2 === 'number' && typeof x.x3 !== 'number';
    }
    function isF64x2Value(x) {
        return x != null && typeof x.hi === 'number' && typeof x.lo === 'number';
    }
    function isF64Value(x) {
        return x != null && typeof x.x === 'number' && typeof x.hi !== 'number' && typeof x.x0 !== 'number' && typeof x.bn !== 'bigint';
    }
    const SPLITTER = 134217729.0;
    const LN2_DECIMAL = '0.693147180559945309417232121458176568075500134360255254120680009493393621969694715605863326996418687542';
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
        if (exp >= -1e3 && exp <= 1000) {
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
            const aligned = (bits + 63) & -64;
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
        static get MAX_ORBIT_DIGITS() { return 15; }
        static get DIGITS() { return 15; }
        x;
        constructor(x = 0.0) {
            this.x = x;
        }
        set(x) {
            this.x = x;
            return this;
        }
        copy(X) {
            if (!isF64Value(X))
                mixedBackends$1('copy');
            this.x = X.x;
            return this;
        }
        clone() {
            return new F64(this.x);
        }
        from(v) {
            if (typeof v === 'number') {
                this.x = v;
                return this;
            }
            if (v instanceof F64)
                return this.copy(v);
            return this.copy(F64.from(v));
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
        static csqrAdd(x, y, xx, yy, xy, cx, cy) {
            let u = x.x, v = y.x, uu = xx.x, vv = yy.x, uv = xy.x;
            u = uu - vv + cx.x;
            v = uv + uv + cy.x;
            uu = u * u;
            vv = v * v;
            uv = u * v;
            x.x = u;
            y.x = v;
            xx.x = uu;
            yy.x = vv;
            xy.x = uv;
        }
        static get Zero() { return _S_ZERO; }
        static get One() { return _S_ONE; }
        static get Pi() { return _S_PI; }
        static get E() { return _S_E; }
        static get Log2() { return _S_LOG2; }
        isZero() { return this.x === 0.0; }
        add(y) {
            if (!isF64Value(y))
                mixedBackends$1('add');
            this.x += y.x;
            return this;
        }
        sub(y) {
            if (!isF64Value(y))
                mixedBackends$1('sub');
            this.x -= y.x;
            return this;
        }
        mul(y) {
            if (!isF64Value(y))
                mixedBackends$1('mul');
            this.x *= y.x;
            return this;
        }
        div(y) {
            if (!isF64Value(y))
                mixedBackends$1('div');
            this.x /= y.x;
            return this;
        }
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
        max(y) {
            if (!isF64Value(y))
                mixedBackends$1('max');
            F64.max(this, y, this);
            return this;
        }
        min(y) {
            if (!isF64Value(y))
                mixedBackends$1('min');
            F64.min(this, y, this);
            return this;
        }
        neg() { this.x = -this.x; return this; }
        inv() { this.x = 1.0 / this.x; return this; }
        sqr() { this.x *= this.x; return this; }
        sqrt() { this.x = Math.sqrt(this.x); return this; }
        cmp(y) {
            if (!isF64Value(y))
                mixedBackends$1('cmp');
            return F64.cmp(this, y);
        }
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
        while (e < -1e3) {
            v *= 2 ** -1e3;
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
            return out.set(_scanNeg ? -0 : 0.0, 0.0);
        if (kind === 3)
            invalidNumber('F64x2.fromString', s);
        if (_scanMag10 < -308)
            return out.set(_scanNeg ? -0 : 0.0, 0.0);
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
        static get MAX_ORBIT_DIGITS() { return 26; }
        static get DIGITS() { return 31; }
        hi;
        lo;
        constructor(hi = 0.0, lo = 0.0) {
            this.hi = hi;
            this.lo = lo;
        }
        set(hi, lo = 0.0) {
            this.hi = hi;
            this.lo = lo;
            return this;
        }
        copy(X) {
            if (!isF64x2Value(X))
                mixedBackends$1('copy');
            this.hi = X.hi;
            this.lo = X.lo;
            return this;
        }
        clone() {
            return new F64x2(this.hi, this.lo);
        }
        from(v) {
            F64x2.fromInto(v, this);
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
                return dst.set(isPositive ? 0.0 : -0, 0.0);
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
        static csqrAdd(x, y, xx, yy, xy, cx, cy) {
            const oxxh = xx.hi, oxxl = xx.lo, oyyh = yy.hi, oyyl = yy.lo;
            let sh = oxxh - oyyh, sb = sh - oxxh;
            let sl = ((-oyyh - sb) + (oxxh - (sh - sb))) + (oxxl - oyyl);
            let nxh = sh + sl, nxl = sl - (nxh - sh);
            sh = nxh + cx.hi;
            sb = sh - nxh;
            sl = ((cx.hi - sb) + (nxh - (sh - sb))) + (nxl + cx.lo);
            nxh = sh + sl;
            nxl = sl - (nxh - sh);
            const xyh2 = 2.0 * xy.hi, xyl2 = 2.0 * xy.lo;
            sh = xyh2 + cy.hi;
            sb = sh - xyh2;
            sl = ((cy.hi - sb) + (xyh2 - (sh - sb))) + (xyl2 + cy.lo);
            const nyh = sh + sl, nyl = sl - (nyh - sh);
            let t = SPLITTER * nxh;
            const axh = t + (nxh - t), axl = nxh - axh;
            t = SPLITTER * nyh;
            const ayh = t + (nyh - t), ayl = nyh - ayh;
            const x2h = nxh * nxh;
            const xhl = axl * axh;
            const x2l = (((axh * axh - x2h) + xhl + xhl) + axl * axl) + 2.0 * nxh * nxl;
            const xxh = x2h + x2l, xxl = x2l - (xxh - x2h);
            const y2h = nyh * nyh;
            const yhl = ayl * ayh;
            const y2l = (((ayh * ayh - y2h) + yhl + yhl) + ayl * ayl) + 2.0 * nyh * nyl;
            const yyh = y2h + y2l, yyl = y2l - (yyh - y2h);
            const xyh0 = nxh * nyh;
            const xyl0 = (((axh * ayh - xyh0) + axh * ayl + axl * ayh) + axl * ayl) + (nxh * nyl + nxl * nyh);
            const xyth = xyh0 + xyl0;
            const xyh = xyth, xyl = xyl0 - (xyth - xyh0);
            x.hi = nxh;
            x.lo = nxl;
            y.hi = nyh;
            y.lo = nyl;
            xx.hi = xxh;
            xx.lo = xxl;
            yy.hi = yyh;
            yy.lo = yyl;
            xy.hi = xyh;
            xy.lo = xyl;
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
        add(other) {
            if (!isF64x2Value(other))
                mixedBackends$1('add');
            F64x2.add(this, other, this);
            return this;
        }
        sub(other) {
            if (!isF64x2Value(other))
                mixedBackends$1('sub');
            F64x2.sub(this, other, this);
            return this;
        }
        mul(other) {
            if (!isF64x2Value(other))
                mixedBackends$1('mul');
            F64x2.mul(this, other, this);
            return this;
        }
        div(other) {
            if (!isF64x2Value(other))
                mixedBackends$1('div');
            F64x2.div(this, other, this);
            return this;
        }
        addFrom(v) { F64x2.add(this, F64x2.from(v), this); return this; }
        subFrom(v) { F64x2.sub(this, F64x2.from(v), this); return this; }
        mulFrom(v) { F64x2.mul(this, F64x2.from(v), this); return this; }
        divFrom(v) { F64x2.div(this, F64x2.from(v), this); return this; }
        addNumber(f) { F64x2.addNumber(this, f, this); return this; }
        subNumber(f) { F64x2.subNumber(this, f, this); return this; }
        mulNumber(f) { F64x2.mulNumber(this, f, this); return this; }
        divNumber(f) { F64x2.divNumber(this, f, this); return this; }
        cmp(other) {
            if (!isF64x2Value(other))
                mixedBackends$1('cmp');
            return F64x2.cmp(this, other);
        }
        eq(other) { return this.cmp(other) === 0; }
        ne(other) { return this.cmp(other) !== 0; }
        gt(other) { return this.cmp(other) > 0; }
        lt(other) { return this.cmp(other) < 0; }
        ge(other) { return this.cmp(other) >= 0; }
        le(other) { return this.cmp(other) <= 0; }
        abs() { F64x2.abs(this, this); return this; }
        sign() { return F64x2.sign(this); }
        max(y) {
            if (!isF64x2Value(y))
                mixedBackends$1('max');
            F64x2.max(this, y, this);
            return this;
        }
        min(y) {
            if (!isF64x2Value(y))
                mixedBackends$1('min');
            F64x2.min(this, y, this);
            return this;
        }
        neg() { F64x2.neg(this, this); return this; }
        inv() { F64x2.inv(this, this); return this; }
        sqr() { F64x2.sqr(this, this); return this; }
        sqrt() { F64x2.sqrt(this, this); return this; }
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
    function initPow10$2() {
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
    initPow10$2();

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
            return out.set(_scanNeg ? -0 : 0.0, 0.0, 0.0);
        if (kind === 3)
            invalidNumber('F64x3.fromString', s);
        if (_scanMag10 < -308)
            return out.set(_scanNeg ? -0 : 0.0, 0.0, 0.0);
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
        static get MAX_ORBIT_DIGITS() { return 41; }
        static get DIGITS() { return 47; }
        x0;
        x1;
        x2;
        constructor(x0 = 0.0, x1 = 0.0, x2 = 0.0) {
            this.x0 = x0;
            this.x1 = x1;
            this.x2 = x2;
        }
        set(x0, x1 = 0.0, x2 = 0.0) {
            this.x0 = x0;
            this.x1 = x1;
            this.x2 = x2;
            return this;
        }
        copy(X) {
            if (!isF64x3Value(X))
                mixedBackends$1('copy');
            this.x0 = X.x0;
            this.x1 = X.x1;
            this.x2 = X.x2;
            return this;
        }
        clone() {
            return new F64x3(this.x0, this.x1, this.x2);
        }
        from(v) {
            F64x3.fromInto(v, this);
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
                return dst.set(parsed.sign < 0 ? -0 : 0.0, 0.0, 0.0);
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
            _ddInvA$1.hi = b0;
            _ddInvA$1.lo = b1;
            F64x2.inv(_ddInvA$1, _ddInvB$1);
            const r0 = _ddInvB$1.hi, r1 = _ddInvB$1.lo;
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
        static csqrAdd(x, y, xx, yy, xy, cx, cy) {
            let t, v, r, r2, s, b0, d1, d2, e1, e2, e3;
            let s0 = xx.x0 - yy.x0;
            v = s0 - xx.x0;
            let t0 = (-yy.x0 - v) + (xx.x0 - (s0 - v));
            let s1 = xx.x1 - yy.x1;
            v = s1 - xx.x1;
            let t1 = (-yy.x1 - v) + (xx.x1 - (s1 - v));
            let s2 = xx.x2 - yy.x2;
            v = s2 - xx.x2;
            let t2 = (-yy.x2 - v) + (xx.x2 - (s2 - v));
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
            const x0 = b0 + e1;
            d1 = e1 - (x0 - b0);
            const x1 = d1 + e2;
            d2 = e2 - (x1 - d1);
            const x2 = d2 + e3;
            const xy02 = 2.0 * xy.x0, xy12 = 2.0 * xy.x1, xy22 = 2.0 * xy.x2;
            s0 = xy02 + cy.x0;
            v = s0 - xy02;
            t0 = (cy.x0 - v) + (xy02 - (s0 - v));
            s1 = xy12 + cy.x1;
            v = s1 - xy12;
            t1 = (cy.x1 - v) + (xy12 - (s1 - v));
            s2 = xy22 + cy.x2;
            v = s2 - xy22;
            t2 = (cy.x2 - v) + (xy22 - (s2 - v));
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
            const y0 = b0 + e1;
            d1 = e1 - (y0 - b0);
            const y1 = d1 + e2;
            d2 = e2 - (y1 - d1);
            const y2 = d2 + e3;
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
            const xy0 = mp0 + s;
            e1 = s - (xy0 - mp0);
            const xy1 = e1 + e2, xy2 = e2 - (xy1 - e1);
            x.x0 = x0;
            x.x1 = x1;
            x.x2 = x2;
            y.x0 = y0;
            y.x1 = y1;
            y.x2 = y2;
            xx.x0 = xx0;
            xx.x1 = xx1;
            xx.x2 = xx2;
            yy.x0 = yy0;
            yy.x1 = yy1;
            yy.x2 = yy2;
            xy.x0 = xy0;
            xy.x1 = xy1;
            xy.x2 = xy2;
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
        add(y) {
            if (!isF64x3Value(y))
                mixedBackends$1('add');
            F64x3.add(this, y, this);
            return this;
        }
        sub(y) {
            if (!isF64x3Value(y))
                mixedBackends$1('sub');
            F64x3.sub(this, y, this);
            return this;
        }
        mul(y) {
            if (!isF64x3Value(y))
                mixedBackends$1('mul');
            F64x3.mul(this, y, this);
            return this;
        }
        div(y) {
            if (!isF64x3Value(y))
                mixedBackends$1('div');
            F64x3.div(this, y, this);
            return this;
        }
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
        max(y) {
            if (!isF64x3Value(y))
                mixedBackends$1('max');
            F64x3.max(this, y, this);
            return this;
        }
        min(y) {
            if (!isF64x3Value(y))
                mixedBackends$1('min');
            F64x3.min(this, y, this);
            return this;
        }
        neg() { F64x3.neg(this, this); return this; }
        inv() { F64x3.inv(this, this); return this; }
        sqr() { F64x3.sqr(this, this); return this; }
        sqrt() { F64x3.sqrt(this, this); return this; }
        cmp(y) {
            if (!isF64x3Value(y))
                mixedBackends$1('cmp');
            return F64x3.cmp(this, y);
        }
        eq(y) { return F64x3.eq(this, y); }
        ne(y) { return F64x3.ne(this, y); }
        gt(y) { return F64x3.gt(this, y); }
        lt(y) { return F64x3.lt(this, y); }
        ge(y) { return F64x3.ge(this, y); }
        le(y) { return F64x3.le(this, y); }
    }
    const _T_ZERO = Object.freeze(new F64x3(0.0, 0.0, 0.0));
    const _T_ONE = Object.freeze(new F64x3(1.0, 0.0, 0.0));
    const _T_PI = Object.freeze(new F64x3(3.141592653589793, 1.2246467991473532e-16, -29947698097183397e-49));
    const _T_E = Object.freeze(new F64x3(2.718281828459045, 1.4456468917292502e-16, -21277171080381768e-49));
    let _T_LOG2;
    const _ddInvA$1 = new F64x2();
    const _ddInvB$1 = new F64x2();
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
            return out.set(_scanNeg ? -0 : 0.0, 0.0, 0.0, 0.0);
        if (kind === 3)
            invalidNumber('F64x4.fromString', s);
        if (_scanMag10 < -308)
            return out.set(_scanNeg ? -0 : 0.0, 0.0, 0.0, 0.0);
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
        static get MAX_ORBIT_DIGITS() { return 56; }
        static get DIGITS() { return 63; }
        x0;
        x1;
        x2;
        x3;
        constructor(x0 = 0.0, x1 = 0.0, x2 = 0.0, x3 = 0.0) {
            this.x0 = x0;
            this.x1 = x1;
            this.x2 = x2;
            this.x3 = x3;
        }
        set(x0, x1 = 0.0, x2 = 0.0, x3 = 0.0) {
            this.x0 = x0;
            this.x1 = x1;
            this.x2 = x2;
            this.x3 = x3;
            return this;
        }
        copy(X) {
            if (!isF64x4Value(X))
                mixedBackends$1('copy');
            this.x0 = X.x0;
            this.x1 = X.x1;
            this.x2 = X.x2;
            this.x3 = X.x3;
            return this;
        }
        clone() {
            return new F64x4(this.x0, this.x1, this.x2, this.x3);
        }
        from(v) {
            F64x4.fromInto(v, this);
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
                return dst.set(parsed.sign < 0 ? -0 : 0.0, 0.0, 0.0, 0.0);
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
            _ddInvA.hi = b0;
            _ddInvA.lo = b1;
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
            _ddInvA.hi = s2;
            _ddInvA.lo = e2;
            F64x2.mul(_ddInvB, _ddInvA, _ddInvC);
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
        static csqrAdd(x, y, xx, yy, xy, cx, cy) {
            add44(xx.x0, xx.x1, xx.x2, xx.x3, -yy.x0, -yy.x1, -yy.x2, -yy.x3, _qt1);
            add44(_qt1.x0, _qt1.x1, _qt1.x2, _qt1.x3, cx.x0, cx.x1, cx.x2, cx.x3, x);
            add44(2.0 * xy.x0, 2.0 * xy.x1, 2.0 * xy.x2, 2.0 * xy.x3, cy.x0, cy.x1, cy.x2, cy.x3, y);
            const x0 = x.x0, x1 = x.x1, x2 = x.x2, x3 = x.x3;
            const y0 = y.x0, y1 = y.x1, y2 = y.x2, y3 = y.x3;
            qdSqr(x0, x1, x2, x3, xx);
            qdSqr(y0, y1, y2, y3, yy);
            mul44(x0, x1, x2, x3, y0, y1, y2, y3, xy);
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
        add(y) {
            if (!isF64x4Value(y))
                mixedBackends$1('add');
            F64x4.add(this, y, this);
            return this;
        }
        sub(y) {
            if (!isF64x4Value(y))
                mixedBackends$1('sub');
            F64x4.sub(this, y, this);
            return this;
        }
        mul(y) {
            if (!isF64x4Value(y))
                mixedBackends$1('mul');
            F64x4.mul(this, y, this);
            return this;
        }
        div(y) {
            if (!isF64x4Value(y))
                mixedBackends$1('div');
            F64x4.div(this, y, this);
            return this;
        }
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
        max(y) {
            if (!isF64x4Value(y))
                mixedBackends$1('max');
            F64x4.max(this, y, this);
            return this;
        }
        min(y) {
            if (!isF64x4Value(y))
                mixedBackends$1('min');
            F64x4.min(this, y, this);
            return this;
        }
        neg() { F64x4.neg(this, this); return this; }
        inv() { F64x4.inv(this, this); return this; }
        sqr() { F64x4.sqr(this, this); return this; }
        sqrt() { F64x4.sqrt(this, this); return this; }
        cmp(y) {
            if (!isF64x4Value(y))
                mixedBackends$1('cmp');
            return F64x4.cmp(this, y);
        }
        eq(y) { return F64x4.eq(this, y); }
        ne(y) { return F64x4.ne(this, y); }
        gt(y) { return F64x4.gt(this, y); }
        lt(y) { return F64x4.lt(this, y); }
        ge(y) { return F64x4.ge(this, y); }
        le(y) { return F64x4.le(this, y); }
    }
    const _Q_ZERO = Object.freeze(new F64x4(0.0, 0.0, 0.0, 0.0));
    const _Q_ONE = Object.freeze(new F64x4(1.0, 0.0, 0.0, 0.0));
    const _Q_PI = Object.freeze(new F64x4(3.141592653589793, 1.2246467991473532e-16, -29947698097183397e-49, 1.1124542208633655e-49));
    const _Q_E = Object.freeze(new F64x4(2.718281828459045, 1.4456468917292502e-16, -21277171080381768e-49, 1.5156301598412191e-49));
    let _Q_LOG2;
    const _ddInvA = new F64x2();
    const _ddInvB = new F64x2();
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
    function initPow10() {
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
    initPow10();

    function mixedBackends(op) {
        throw new TypeError(`${op}: mixed backends`);
    }
    const INV_LN2 = Math.LOG2E;
    const INV_HALF_PI = 2.0 / Math.PI;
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
        if (xf < -750) {
            ops.setNumber(out, 0);
            return;
        }
        const c = getOpsCache(ops, X);
        const r = c.t0;
        const u = c.t1;
        const sum = c.t2;
        const tmp = c.t3;
        const n = Math.round(xf * INV_LN2);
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
            q = Math.round(xf * INV_HALF_PI);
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
    function asReal(x) {
        return x;
    }
    function isFixed(x) {
        return x.bn !== undefined && typeof x.bits === 'number';
    }
    function isF64x4(x) {
        return typeof x.x3 === 'number';
    }
    function isF64x3(x) {
        return typeof x.x2 === 'number' && typeof x.x3 !== 'number';
    }
    function isF64x2(x) {
        return typeof x.hi === 'number' && typeof x.lo === 'number';
    }
    function isF64(x) {
        return typeof x.x === 'number' && typeof x.hi !== 'number' && typeof x.x0 !== 'number' && !isFixed(x);
    }
    function backendKey(x) {
        if (isFixed(x))
            return 'fixed:' + x.bits;
        if (isF64x4(x))
            return 'f64x4';
        if (isF64x3(x))
            return 'f64x3';
        if (isF64x2(x))
            return 'f64x2';
        if (isF64(x))
            return 'f64';
        throw new TypeError('expected a Real value');
    }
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
    function assertSame(a, b, op) {
        if (isFixed(a)) {
            if (!isFixed(b) || a.bits !== b.bits)
                mixedBackends(op);
            return;
        }
        if (backendKey(a) !== backendKey(b))
            mixedBackends(op);
    }
    function destOf(a, out) {
        if (out !== undefined)
            return out;
        if (isF64(a))
            return a.clone();
        if (isF64x2(a))
            return a.clone();
        if (isF64x3(a))
            return a.clone();
        if (isF64x4(a))
            return a.clone();
        return a.clone();
    }
    function fixedExp(X, out) {
        out.bn = fixedExpBn(X.bn, X.bits);
        out.bits = X.bits;
        out.sig = 0;
    }
    function fixedLog(X, out) {
        out.bn = fixedLogBn(X.bn, X.bits);
        out.bits = X.bits;
        out.sig = 0;
    }
    function fixedSin(X, out) {
        out.bn = fixedTrigBn(X.bn, X.bits, false);
        out.bits = X.bits;
        out.sig = 0;
    }
    function fixedCos(X, out) {
        out.bn = fixedTrigBn(X.bn, X.bits, true);
        out.bits = X.bits;
        out.sig = 0;
    }
    function fixedPow(X, Y, out) {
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
                throw new RangeError('pow: division by zero');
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
            throw new RangeError('pow: negative base with non-integer exponent');
        const yAbs = yBn < 0n ? -yBn : yBn;
        const yExtra = Math.max(0, bitLength(yAbs) - bits);
        const pad = Math.max(32, yExtra + 24);
        const work = bits + pad;
        const sp = shiftBig(pad);
        const lg = fixedLogBn(xBn << sp, work);
        const prod = ((yBn << sp) * lg) >> shiftBig(work);
        const res = fixedExpBn(prod, work);
        out.bn = shiftRightRoundHalfEven(res, work - outBits);
        out.bits = outBits;
        out.sig = 0;
    }
    function applyUn(op, a, out) {
        if (isF64(a)) {
            const x = a.x;
            const dst = out;
            if (op === 'sin')
                dst.x = Math.sin(x);
            else if (op === 'cos')
                dst.x = Math.cos(x);
            else if (op === 'log')
                dst.x = Math.log(x);
            else
                dst.x = Math.exp(x);
            return;
        }
        if (isF64x2(a)) {
            if (op === 'sin')
                realSin(doubleOps, a, out);
            else if (op === 'cos')
                realCos(doubleOps, a, out);
            else if (op === 'log')
                realLog(doubleOps, a, out);
            else
                realExp(doubleOps, a, out);
            return;
        }
        if (isF64x3(a)) {
            if (op === 'sin')
                realSin(tripleOps, a, out);
            else if (op === 'cos')
                realCos(tripleOps, a, out);
            else if (op === 'log')
                realLog(tripleOps, a, out);
            else
                realExp(tripleOps, a, out);
            return;
        }
        if (isF64x4(a)) {
            if (op === 'sin')
                realSin(quadOps, a, out);
            else if (op === 'cos')
                realCos(quadOps, a, out);
            else if (op === 'log')
                realLog(quadOps, a, out);
            else
                realExp(quadOps, a, out);
            return;
        }
        const x = a;
        const dst = out;
        if (op === 'sin')
            fixedSin(x, dst);
        else if (op === 'cos')
            fixedCos(x, dst);
        else if (op === 'log')
            fixedLog(x, dst);
        else
            fixedExp(x, dst);
    }
    function sin(a, out) {
        const src = asReal(a);
        const dst = destOf(src, out !== undefined ? asReal(out) : undefined);
        assertSame(src, dst, 'sin');
        applyUn('sin', src, dst);
        return dst;
    }
    function cos(a, out) {
        const src = asReal(a);
        const dst = destOf(src, out !== undefined ? asReal(out) : undefined);
        assertSame(src, dst, 'cos');
        applyUn('cos', src, dst);
        return dst;
    }
    function log(a, out) {
        const src = asReal(a);
        const dst = destOf(src, out !== undefined ? asReal(out) : undefined);
        assertSame(src, dst, 'log');
        applyUn('log', src, dst);
        return dst;
    }
    function exp(a, out) {
        const src = asReal(a);
        const dst = destOf(src, out !== undefined ? asReal(out) : undefined);
        assertSame(src, dst, 'exp');
        applyUn('exp', src, dst);
        return dst;
    }
    function pow(a, b, out) {
        const src = asReal(a);
        const expn = asReal(b);
        const dst = destOf(src, out !== undefined ? asReal(out) : undefined);
        assertSame(src, expn, 'pow');
        assertSame(src, dst, 'pow');
        if (isF64(src)) {
            dst.x = Math.pow(src.x, expn.x);
        }
        else if (isF64x2(src)) {
            realPow(doubleOps, src, expn, dst);
        }
        else if (isF64x3(src)) {
            realPow(tripleOps, src, expn, dst);
        }
        else if (isF64x4(src)) {
            realPow(quadOps, src, expn, dst);
        }
        else {
            fixedPow(src, expn, dst);
        }
        return dst;
    }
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
        const buildTable = (step, count) => {
            const raw = new Array(count);
            const out = new Array(count);
            raw[0] = oneG;
            out[0] = oneW;
            raw[1] = step;
            out[1] = (step + half) >> sg;
            for (let j = 2; j < count; j++) {
                raw[j] = (raw[j - 1] * step) >> swg;
                out[j] = (raw[j] + half) >> sg;
            }
            return { out, next: (raw[count - 1] * step) >> swg };
        };
        const twoLevel = w <= 512;
        let t0, t1, t2 = null, t3 = null;
        if (twoLevel) {
            const b1 = buildTable(e16, 256);
            const b0 = buildTable(b1.next, 179);
            t0 = b0.out;
            t1 = b1.out;
        }
        else {
            const b3 = buildTable(e16, 16);
            const b2 = buildTable(b3.next, 16);
            const b1 = buildTable(b2.next, 16);
            const b0 = buildTable(b1.next, 16);
            t0 = b0.out;
            t1 = b1.out;
            t2 = b2.out;
            t3 = b3.out;
        }
        const invF = buildInvFact(w, 17);
        let drops = null;
        if (w >= 256) {
            const K = invF.length - 1;
            drops = new Int32Array(K + 1);
            const maxDrop = Math.max(0, (w - 64) & -64);
            for (let k = 0; k <= K; k++) {
                const d = Math.min(maxDrop, Math.max(0, (k * 17 - 24) & -64));
                drops[k] = d;
                if (d > 0)
                    invF[k] = invF[k] >> shiftBig(d);
            }
        }
        tbl = { twoLevel, t0, t1, t2, t3, invF, drops };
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
        if (tbl.twoLevel) {
            const i1 = idx & 255;
            const i0 = idx >> 8;
            if (i1 !== 0)
                sum = (sum * tbl.t1[i1]) >> sw;
            if (i0 !== 0)
                sum = (sum * tbl.t0[i0]) >> sw;
        }
        else {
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
        }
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
        const lvlBits = w <= 512 ? 8 : 6;
        const totBits = lvlBits * 2;
        const fineCount = 1 << lvlBits;
        const coarseCount = lvlBits === 8 ? 203 : 52;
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
            const maxDrop = Math.max(0, (w - 64) & -64);
            const stepBits = 2 * minShift;
            for (let k = 0; k <= K; k++) {
                const d = Math.min(maxDrop, Math.max(0, (k * stepBits - 24) & -64));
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
    function artanhRecipBn(m, swg) {
        const m2 = m * m;
        let term = (1n << swg) / m;
        let sum = term;
        for (let k = 1;; k++) {
            term = term / m2;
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
        const twoLevel = w <= 512;
        const g = twoLevel ? 32 : 16;
        const wg = w + g;
        const swg = shiftBig(wg);
        const oneG = 1n << swg;
        const half = 1n << shiftBig(g - 1);
        const sg = shiftBig(g);
        if (twoLevel) {
            const buildIncr = (base, maxJ) => {
                const inv = new Array(maxJ + 1);
                const ln = new Array(maxJ + 1);
                const bBig = BigInt(base);
                let acc = 0n;
                inv[0] = 1n << shiftBig(w);
                ln[0] = 0n;
                for (let j = 1; j <= maxJ; j++) {
                    inv[j] = (((bBig << swg) / BigInt(base + j)) + half) >> sg;
                    acc += artanhRecipBn(BigInt(2 * (base + j) - 1), swg);
                    ln[j] = (acc + half) >> sg;
                }
                return { inv, ln };
            };
            const l0 = buildIncr(256, 255);
            const l1 = buildIncr(65536, 256);
            const K = Math.ceil((w + 12) / 36);
            const invOdd = new Array(K + 1);
            for (let k = 0; k <= K; k++) {
                invOdd[k] = (((oneG / BigInt(2 * k + 1)) + half) >> sg);
            }
            let drops = null;
            if (w >= 256) {
                drops = new Int32Array(K + 1);
                const maxDrop = Math.max(0, (w - 64) & -64);
                for (let k = 0; k <= K; k++) {
                    const d = Math.min(maxDrop, Math.max(0, (k * 36 - 24) & -64));
                    drops[k] = d;
                    if (d > 0)
                        invOdd[k] = invOdd[k] >> shiftBig(d);
                }
            }
            tbl = { twoLevel: true, inv0: l0.inv, ln0: l0.ln, inv1: l1.inv, ln1: l1.ln, inv2: null, ln2: null, invOdd, drops };
            cacheSet(_logTableCache, w, tbl);
            return tbl;
        }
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
            const maxDrop = Math.max(0, (w - 64) & -64);
            for (let k = 0; k <= K; k++) {
                const d = Math.min(maxDrop, Math.max(0, (k * 34 - 24) & -64));
                drops[k] = d;
                if (d > 0)
                    invOdd[k] = invOdd[k] >> shiftBig(d);
            }
        }
        tbl = { twoLevel: false, inv0: l0.inv, ln0: l0.ln, inv1: l1.inv, ln1: l1.ln, inv2: l2.inv, ln2: l2.ln, invOdd, drops };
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
        if (tbl.twoLevel) {
            const j0 = Number((m - one) >> shiftBig(w - 8));
            if (j0 > 0) {
                m = (m * tbl.inv0[j0]) >> sw;
                accLn += tbl.ln0[j0];
            }
            const j1 = Number(((m - one) + (1n << shiftBig(w - 17))) >> shiftBig(w - 16));
            if (j1 > 0) {
                m = (m * tbl.inv1[j1]) >> sw;
                accLn += tbl.ln1[j1];
            }
        }
        else {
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
    function copyConst(out, kind) {
        if (isF64(out)) {
            const src = kind === 'pi' ? F64.Pi : kind === 'e' ? F64.E : F64.Log2;
            out.copy(src);
            return;
        }
        if (isF64x2(out)) {
            const src = kind === 'pi' ? F64x2.Pi : kind === 'e' ? F64x2.E : F64x2.Log2;
            out.copy(src);
            return;
        }
        if (isF64x3(out)) {
            const src = kind === 'pi' ? F64x3.Pi : kind === 'e' ? F64x3.E : F64x3.Log2;
            out.copy(src);
            return;
        }
        if (isF64x4(out)) {
            const src = kind === 'pi' ? F64x4.Pi : kind === 'e' ? F64x4.E : F64x4.Log2;
            out.copy(src);
            return;
        }
        const dst = out;
        if (kind === 'pi')
            dst.bn = getPiBn(dst.bits);
        else if (kind === 'ln2')
            dst.bn = getLn2Bn(dst.bits);
        else
            dst.bn = fixedExpBn(1n << shiftBig(dst.bits), dst.bits);
        dst.sig = 0;
    }
    function realConst(spec, kind) {
        const out = jampary.Real(spec);
        copyConst(asReal(out), kind);
        return out;
    }
    function realPi(spec) {
        return realConst(spec, 'pi');
    }
    function realE(spec) {
        return realConst(spec, 'e');
    }
    function realLn2(spec) {
        return realConst(spec, 'ln2');
    }
    const RealMath = jampary.Real;
    RealMath.Pi = realPi;
    RealMath.E = realE;
    RealMath.Ln2 = realLn2;

    exports.cos = cos;
    exports.exp = exp;
    exports.log = log;
    exports.pow = pow;
    exports.sin = sin;

    return exports;

})({}, Jampary);
