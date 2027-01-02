var JamparyMandel = (function (exports, jampary) {
    'use strict';

    function mixedBackends$1(op) {
        throw new TypeError(`${op}: mixed backends`);
    }
    const LOG2_10 = Math.LOG2E * Math.LN10;
    const LOG10_2$1 = Math.LOG10E * Math.LN2;
    const GUARD_BITS = 16;
    const DEFAULT_BITS = 64;
    const INV_2_64 = 2 ** -64;
    const TWO_52 = 2 ** 52;
    const TWO_54 = 2 ** 54;
    const _frexpTmp$1 = { m: 0, e: 0 };
    const INV_POW2 = new Float64Array(1023);
    for (let i = 0; i <= 1022; i++)
        INV_POW2[i] = 2 ** -i;
    const INV_POW2_960 = INV_POW2[960];
    const _blBits = [];
    const _blShift = [];
    const _blPow = [];
    let _blLen = 0;
    const _f64Buf$1 = new Float64Array(1);
    const _u32Buf = new Uint32Array(_f64Buf$1.buffer);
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
    const _invPow10ByBits = new Map();
    let _invLastBits = -1;
    let _invLastArr = undefined;
    function invPow10(fracDigits, bits) {
        let arr;
        if (bits === _invLastBits) {
            arr = _invLastArr;
        }
        else {
            arr = _invPow10ByBits.get(bits);
            if (arr === undefined) {
                if (_invPow10ByBits.size >= 32) {
                    const first = _invPow10ByBits.keys().next().value;
                    if (first !== undefined)
                        _invPow10ByBits.delete(first);
                }
                arr = [];
                _invPow10ByBits.set(bits, arr);
            }
            _invLastBits = bits;
            _invLastArr = arr;
        }
        let hit = arr[fracDigits];
        if (hit !== undefined)
            return hit;
        const bk = Math.ceil(fracDigits * LOG2_10);
        const shift = bk + 32;
        const sh = shiftBig(shift);
        const invR = (1n << shiftBig(bits + shift)) / pow10(fracDigits);
        hit = {
            invR,
            sh,
            half: 1n << shiftBig(shift - 1),
        };
        if (fracDigits < 4096)
            arr[fracDigits] = hit;
        return hit;
    }
    function mulInvPow10(fracBig, fracDigits, bits) {
        const e = invPow10(fracDigits, bits);
        return (fracBig * e.invR + e.half) >> e.sh;
    }
    function tryParseFixedPlain(s, bits, dst) {
        const n = s.length;
        if (n === 0)
            return null;
        let i = 0;
        const c0 = s.charCodeAt(0);
        const neg = c0 === 45;
        if (neg || c0 === 43)
            i = 1;
        if (i >= n)
            return null;
        const dot = s.indexOf('.', i);
        const intEnd = dot >= 0 ? dot : n;
        const intLen = intEnd - i;
        const fracStart = dot >= 0 ? dot + 1 : n;
        const fracLen = n - fracStart;
        if (intLen === 0 && fracLen === 0)
            return null;
        if (bits > 0 && intLen <= 12) {
            let intVal = 0;
            let intSig = 0;
            for (let j = i; j < intEnd; j++) {
                const d = s.charCodeAt(j) - 48;
                if (d < 0 || d > 9)
                    return null;
                intVal = intVal * 10 + d;
                if (intSig > 0 || d !== 0)
                    intSig++;
            }
            const sh = dst !== null ? dst.sh : shiftBig(bits);
            let mag;
            let sig;
            if (fracLen === 0) {
                if (intVal === 0) {
                    if (dst !== null) {
                        dst.bn = 0n;
                        dst.sig = 0;
                        return dst;
                    }
                    return new Fixed(0n, bits, 0);
                }
                mag = BigInt(intVal) << sh;
                sig = intSig;
            }
            else {
                let q = fracStart;
                while (q < n && s.charCodeAt(q) === 48)
                    q++;
                if (q === n) {
                    if (intVal === 0) {
                        if (dst !== null) {
                            dst.bn = 0n;
                            dst.sig = 0;
                            return dst;
                        }
                        return new Fixed(0n, bits, 0);
                    }
                    mag = BigInt(intVal) << sh;
                    sig = intSig + fracLen;
                }
                else {
                    const fc = s.charCodeAt(q);
                    const lc = s.charCodeAt(n - 1);
                    if (fc < 49 || fc > 57 || lc < 48 || lc > 57)
                        return null;
                    let fracBig;
                    try {
                        fracBig = BigInt(s.slice(q));
                    }
                    catch {
                        return null;
                    }
                    mag = fracLen <= bits
                        ? mulInvPow10(fracBig, fracLen, bits)
                        : divRoundHalfEven(fracBig << sh, pow10(fracLen));
                    if (intVal !== 0)
                        mag += BigInt(intVal) << sh;
                    sig = intSig > 0 ? intSig + fracLen : n - q;
                }
            }
            const bn = neg ? -mag : mag;
            if (dst !== null) {
                dst.bn = bn;
                dst.sig = sig;
                return dst;
            }
            return new Fixed(bn, bits, sig);
        }
        return null;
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
        _f64Buf$1[0] = x;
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
        _f64Buf$1[0] = x;
        const expBits = (_u32Buf[1] >>> 20) & 0x7ff;
        const exp = expBits === 0 ? -1074 : expBits - 1075;
        if (exp >= -DEFAULT_BITS)
            return DEFAULT_BITS;
        return ((-exp) + 63) & -64;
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
    class Fixed {
        bn;
        bits;
        sh;
        sig;
        constructor(bn = 0n, bits = DEFAULT_BITS, sig = 0) {
            this.bn = bn;
            this.bits = bits;
            this.sh = shiftBig(bits);
            this.sig = sig;
        }
        set(bn, bits = this.bits, sig = 0) {
            this.bn = bn;
            if (bits !== this.bits) {
                this.bits = bits;
                this.sh = shiftBig(bits);
            }
            this.sig = sig;
            return this;
        }
        copy(X) {
            if (!(X instanceof Fixed) || X.bits !== this.bits)
                mixedBackends$1('copy');
            this.bn = X.bn;
            this.sig = X.sig;
            return this;
        }
        clone() {
            return new Fixed(this.bn, this.bits, this.sig);
        }
        from(v) {
            const bits = this.bits;
            if (typeof v === 'string') {
                const s = (v.length > 0 && v.charCodeAt(0) > 32 && v.charCodeAt(v.length - 1) > 32) ? v : v.trim();
                if (tryParseFixedPlain(s, bits, this) !== null)
                    return this;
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
        rescale(targetBits) {
            const diff = targetBits - this.bits;
            if (diff > 0) {
                this.bn = this.bn << shiftBig(diff);
                this.bits = targetBits;
                this.sh = shiftBig(targetBits);
            }
            else if (diff < 0) {
                this.bn = shiftRightRoundHalfEven(this.bn, -diff);
                this.bits = targetBits;
                this.sh = shiftBig(targetBits);
            }
            return this;
        }
        static get LOG2_10() { return LOG2_10; }
        static get LOG10_2() { return LOG10_2$1; }
        static get GUARD_BITS() { return GUARD_BITS; }
        static get DEFAULT_BITS() { return DEFAULT_BITS; }
        static bitsForDigits(digits, align64 = true) {
            const raw = Math.ceil(Math.max(2, digits | 0) * LOG2_10) + GUARD_BITS;
            return align64 ? (raw + 63) & -64 : raw;
        }
        static digitsForBits(bits) {
            return Math.max(1, Math.floor(Math.max(1, bits - GUARD_BITS) * LOG10_2$1));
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
            const fast = tryParseFixedPlain(s, bits, null);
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
            const b = bits > 0 ? bits : (need <= DEFAULT_BITS ? DEFAULT_BITS : (need + 63) & -64);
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
            this.frexp(_frexpTmp$1);
            return (Math.log2(Math.abs(_frexpTmp$1.m)) + _frexpTmp$1.e) * LOG10_2$1;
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
            if (out.bits !== X.bits) {
                out.bits = X.bits;
                out.sh = X.sh;
            }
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
            if (out.bits !== X.bits) {
                out.bits = X.bits;
                out.sh = X.sh;
            }
            out.sig = X.sig;
        }
        static add(X, Y, out) {
            const xBits = X.bits;
            const yBits = Y.bits;
            if (xBits === yBits) {
                out.bn = X.bn + Y.bn;
                if (out.bits !== xBits) {
                    out.bits = xBits;
                    out.sh = X.sh;
                }
            }
            else if (xBits > yBits) {
                out.bn = X.bn + (Y.bn << shiftBig(xBits - yBits));
                if (out.bits !== xBits) {
                    out.bits = xBits;
                    out.sh = X.sh;
                }
            }
            else {
                out.bn = (X.bn << shiftBig(yBits - xBits)) + Y.bn;
                if (out.bits !== yBits) {
                    out.bits = yBits;
                    out.sh = Y.sh;
                }
            }
            out.sig = 0;
        }
        static sub(X, Y, out) {
            const xBits = X.bits;
            const yBits = Y.bits;
            if (xBits === yBits) {
                out.bn = X.bn - Y.bn;
                if (out.bits !== xBits) {
                    out.bits = xBits;
                    out.sh = X.sh;
                }
            }
            else if (xBits > yBits) {
                out.bn = X.bn - (Y.bn << shiftBig(xBits - yBits));
                if (out.bits !== xBits) {
                    out.bits = xBits;
                    out.sh = X.sh;
                }
            }
            else {
                out.bn = (X.bn << shiftBig(yBits - xBits)) - Y.bn;
                if (out.bits !== yBits) {
                    out.bits = yBits;
                    out.sh = Y.sh;
                }
            }
            out.sig = 0;
        }
        static mul(X, Y, out) {
            out.bn = (X.bn * Y.bn) >> Y.sh;
            if (out.bits !== X.bits) {
                out.bits = X.bits;
                out.sh = X.sh;
            }
            out.sig = 0;
        }
        static div(X, Y, out) {
            const yBn = Y.bn;
            if (yBn === 0n)
                throw new RangeError('Fixed.div: division by zero');
            out.bn = (X.bn << Y.sh) / yBn;
            if (out.bits !== X.bits) {
                out.bits = X.bits;
                out.sh = X.sh;
            }
            out.sig = 0;
        }
        static addNumber(X, f, out) {
            const bits = X.bits;
            out.bn = f !== 0 ? X.bn + f64ToFixedBigInt(f, bits) : X.bn;
            if (out.bits !== bits) {
                out.bits = bits;
                out.sh = X.sh;
            }
            out.sig = 0;
        }
        static subNumber(X, f, out) {
            const bits = X.bits;
            out.bn = f !== 0 ? X.bn - f64ToFixedBigInt(f, bits) : X.bn;
            if (out.bits !== bits) {
                out.bits = bits;
                out.sh = X.sh;
            }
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
                _f64Buf$1[0] = f;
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
            if (out.bits !== bits) {
                out.bits = bits;
                out.sh = X.sh;
            }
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
            if (out.bits !== bits) {
                out.bits = bits;
                out.sh = X.sh;
            }
            out.sig = 0;
        }
        static sqr(X, out) {
            const xBn = X.bn;
            out.bn = (xBn * xBn) >> X.sh;
            if (out.bits !== X.bits) {
                out.bits = X.bits;
                out.sh = X.sh;
            }
            out.sig = 0;
        }
        static inv(X, out) {
            if (X.bn === 0n)
                throw new RangeError('Fixed.inv: division by zero');
            const xBn = X.bn, bits = X.bits;
            out.bn = divRoundHalfEven(1n << shiftBig(bits << 1), xBn);
            if (out.bits !== bits) {
                out.bits = bits;
                out.sh = X.sh;
            }
            out.sig = 0;
        }
        static sqrt(X, out) {
            if (X.bn < 0n)
                throw new RangeError('Fixed.sqrt: negative input');
            const xBn = X.bn;
            out.bn = xBn === 0n ? 0n : isqrt(xBn << X.sh);
            if (out.bits !== X.bits) {
                out.bits = X.bits;
                out.sh = X.sh;
            }
            out.sig = 0;
        }
        static csqrAdd(x, y, xx, yy, xy, cx, cy) {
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
        add(y) {
            if (!(y instanceof Fixed) || y.bits !== this.bits)
                mixedBackends$1('add');
            this.bn += y.bn;
            this.sig = 0;
            return this;
        }
        sub(y) {
            if (!(y instanceof Fixed) || y.bits !== this.bits)
                mixedBackends$1('sub');
            this.bn -= y.bn;
            this.sig = 0;
            return this;
        }
        mul(y) {
            if (!(y instanceof Fixed) || y.bits !== this.bits)
                mixedBackends$1('mul');
            this.bn = (this.bn * y.bn) >> this.sh;
            this.sig = 0;
            return this;
        }
        div(y) {
            if (!(y instanceof Fixed) || y.bits !== this.bits)
                mixedBackends$1('div');
            const yBn = y.bn;
            if (yBn === 0n)
                throw new RangeError('Fixed.div: division by zero');
            this.bn = (this.bn << this.sh) / yBn;
            this.sig = 0;
            return this;
        }
        addFrom(v) { Fixed.add(this, Fixed.from(v), this); return this; }
        subFrom(v) { Fixed.sub(this, Fixed.from(v), this); return this; }
        mulFrom(v) { Fixed.mul(this, Fixed.from(v), this); return this; }
        divFrom(v) { Fixed.div(this, Fixed.from(v), this); return this; }
        addNumber(f) { Fixed.addNumber(this, f, this); return this; }
        subNumber(f) { Fixed.subNumber(this, f, this); return this; }
        mulNumber(f) { Fixed.mulNumber(this, f, this); return this; }
        divNumber(f) { Fixed.divNumber(this, f, this); return this; }
        abs() { if (this.bn < 0n)
            this.bn = -this.bn; return this; }
        sign() { return this.bn < 0n ? -1 : (this.bn > 0n ? 1 : 0); }
        max(y) {
            if (!(y instanceof Fixed) || y.bits !== this.bits)
                mixedBackends$1('max');
            if (y.bn > this.bn) {
                this.bn = y.bn;
                this.sig = y.sig;
            }
            return this;
        }
        min(y) {
            if (!(y instanceof Fixed) || y.bits !== this.bits)
                mixedBackends$1('min');
            if (y.bn < this.bn) {
                this.bn = y.bn;
                this.sig = y.sig;
            }
            return this;
        }
        neg() { this.bn = -this.bn; return this; }
        inv() { Fixed.inv(this, this); return this; }
        sqr() { const b = this.bn; this.bn = (b * b) >> this.sh; this.sig = 0; return this; }
        sqrt() { Fixed.sqrt(this, this); return this; }
        cmp(y) {
            if (!(y instanceof Fixed) || y.bits !== this.bits)
                mixedBackends$1('cmp');
            return this.bn < y.bn ? -1 : this.bn > y.bn ? 1 : 0;
        }
        eq(y) { return Fixed.eq(this, y); }
        ne(y) { return Fixed.ne(this, y); }
        gt(y) { return Fixed.gt(this, y); }
        lt(y) { return Fixed.lt(this, y); }
        ge(y) { return Fixed.ge(this, y); }
        le(y) { return Fixed.le(this, y); }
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
    function mixedBackends(op) {
        throw new TypeError(`${op}: mixed backends`);
    }
    function isFixedValue(x) {
        return x != null && typeof x.bn === 'bigint' && typeof x.bits === 'number';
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
                mixedBackends('copy');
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
                mixedBackends('add');
            this.x += y.x;
            return this;
        }
        sub(y) {
            if (!isF64Value(y))
                mixedBackends('sub');
            this.x -= y.x;
            return this;
        }
        mul(y) {
            if (!isF64Value(y))
                mixedBackends('mul');
            this.x *= y.x;
            return this;
        }
        div(y) {
            if (!isF64Value(y))
                mixedBackends('div');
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
                mixedBackends('max');
            F64.max(this, y, this);
            return this;
        }
        min(y) {
            if (!isF64Value(y))
                mixedBackends('min');
            F64.min(this, y, this);
            return this;
        }
        neg() { this.x = -this.x; return this; }
        inv() { this.x = 1.0 / this.x; return this; }
        sqr() { this.x *= this.x; return this; }
        sqrt() { this.x = Math.sqrt(this.x); return this; }
        cmp(y) {
            if (!isF64Value(y))
                mixedBackends('cmp');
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
                mixedBackends('copy');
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
                mixedBackends('add');
            F64x2.add(this, other, this);
            return this;
        }
        sub(other) {
            if (!isF64x2Value(other))
                mixedBackends('sub');
            F64x2.sub(this, other, this);
            return this;
        }
        mul(other) {
            if (!isF64x2Value(other))
                mixedBackends('mul');
            F64x2.mul(this, other, this);
            return this;
        }
        div(other) {
            if (!isF64x2Value(other))
                mixedBackends('div');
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
                mixedBackends('cmp');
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
                mixedBackends('max');
            F64x2.max(this, y, this);
            return this;
        }
        min(y) {
            if (!isF64x2Value(y))
                mixedBackends('min');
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
                mixedBackends('copy');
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
                mixedBackends('add');
            F64x3.add(this, y, this);
            return this;
        }
        sub(y) {
            if (!isF64x3Value(y))
                mixedBackends('sub');
            F64x3.sub(this, y, this);
            return this;
        }
        mul(y) {
            if (!isF64x3Value(y))
                mixedBackends('mul');
            F64x3.mul(this, y, this);
            return this;
        }
        div(y) {
            if (!isF64x3Value(y))
                mixedBackends('div');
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
                mixedBackends('max');
            F64x3.max(this, y, this);
            return this;
        }
        min(y) {
            if (!isF64x3Value(y))
                mixedBackends('min');
            F64x3.min(this, y, this);
            return this;
        }
        neg() { F64x3.neg(this, this); return this; }
        inv() { F64x3.inv(this, this); return this; }
        sqr() { F64x3.sqr(this, this); return this; }
        sqrt() { F64x3.sqrt(this, this); return this; }
        cmp(y) {
            if (!isF64x3Value(y))
                mixedBackends('cmp');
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
                mixedBackends('copy');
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
                mixedBackends('add');
            F64x4.add(this, y, this);
            return this;
        }
        sub(y) {
            if (!isF64x4Value(y))
                mixedBackends('sub');
            F64x4.sub(this, y, this);
            return this;
        }
        mul(y) {
            if (!isF64x4Value(y))
                mixedBackends('mul');
            F64x4.mul(this, y, this);
            return this;
        }
        div(y) {
            if (!isF64x4Value(y))
                mixedBackends('div');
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
                mixedBackends('max');
            F64x4.max(this, y, this);
            return this;
        }
        min(y) {
            if (!isF64x4Value(y))
                mixedBackends('min');
            F64x4.min(this, y, this);
            return this;
        }
        neg() { F64x4.neg(this, this); return this; }
        inv() { F64x4.inv(this, this); return this; }
        sqr() { F64x4.sqr(this, this); return this; }
        sqrt() { F64x4.sqrt(this, this); return this; }
        cmp(y) {
            if (!isF64x4Value(y))
                mixedBackends('cmp');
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

    const LIMB_BITS = 23;
    const BASE = 8388608;
    const INV = 1 / BASE;
    const BASE_BI = 1n << 23n;
    const HALF_BI = 1n << 22n;
    const MASK_BI = BASE_BI - 1n;
    const LIMBS16_MAX_DIGITS = Fixed.digitsForBits(15 * LIMB_BITS);
    const INV_2_80 = 2 ** -80;
    function isBackendName(spec) {
        return spec === 'f64' || spec === 'f64x2' || spec === 'f64x3' || spec === 'f64x4' || spec === 'fixed';
    }
    function resolveTier(spec) {
        if (typeof spec === 'number')
            return jampary.backendTierFor(spec);
        if (isBackendName(spec))
            return spec;
        throw new TypeError(`mandel: invalid spec ${String(spec)}`);
    }
    function inferTier(x) {
        if (isFixedValue(x))
            return 'fixed';
        if (isF64x4Value(x))
            return 'f64x4';
        if (isF64x3Value(x))
            return 'f64x3';
        if (isF64x2Value(x))
            return 'f64x2';
        if (isF64Value(x))
            return 'f64';
        throw new TypeError('expected a Real value');
    }
    function csqrAdd(spec) {
        const tier = resolveTier(spec);
        if (tier === 'f64')
            return (x, y, xx, yy, xy, cx, cy) => F64.csqrAdd(x, y, xx, yy, xy, cx, cy);
        if (tier === 'f64x2')
            return (x, y, xx, yy, xy, cx, cy) => F64x2.csqrAdd(x, y, xx, yy, xy, cx, cy);
        if (tier === 'f64x3')
            return (x, y, xx, yy, xy, cx, cy) => F64x3.csqrAdd(x, y, xx, yy, xy, cx, cy);
        if (tier === 'f64x4')
            return (x, y, xx, yy, xy, cx, cy) => F64x4.csqrAdd(x, y, xx, yy, xy, cx, cy);
        return (x, y, xx, yy, xy, cx, cy) => Fixed.csqrAdd(x, y, xx, yy, xy, cx, cy);
    }
    function syncSquares(zx, zy, xx, yy, xy) {
        if (xx)
            jampary.Real.mul(zx, zx, xx);
        if (yy)
            jampary.Real.mul(zy, zy, yy);
        if (xy)
            jampary.Real.mul(zx, zy, xy);
    }
    function bigIntToLimbs23(bn, K) {
        const out = new Array(K);
        let v = bn;
        for (let i = K - 1; i >= 1; i--) {
            let r = v & MASK_BI;
            if (r >= HALF_BI)
                r -= BASE_BI;
            out[i] = Number(r);
            v = (v - r) >> 23n;
        }
        out[0] = Number(v);
        return out;
    }
    function limbs23ToBigInt(arr, K) {
        let v = BigInt(arr[0]);
        for (let i = 1; i < K; i++) {
            v = (v << 23n) + BigInt(arr[i]);
        }
        return v;
    }
    function stepLimbs23InPlace(x, y, cx, cy, K) {
        const a = new Array(K);
        const b = new Array(K);
        for (let i = 0; i < K; i++) {
            a[i] = x[i] + y[i];
            b[i] = x[i] - y[i];
        }
        const p = new Array(K);
        const q = new Array(K);
        for (let k = K - 1; k >= 0; k--) {
            let sp = cx[k];
            let sq = 0;
            for (let j = 0; j <= k; j++) {
                sp += a[j] * b[k - j];
                sq += x[j] * y[k - j];
            }
            p[k] = sp;
            q[k] = 2 * sq + cy[k];
        }
        for (let k = K - 1; k >= 1; k--) {
            const cp = Math.trunc(p[k] * INV);
            p[k] -= cp * BASE;
            p[k - 1] += cp;
            const cq = Math.trunc(q[k] * INV);
            q[k] -= cq * BASE;
            q[k - 1] += cq;
        }
        for (let i = 0; i < K; i++) {
            x[i] = p[i];
            y[i] = q[i];
        }
    }
    function syncBigIntToReal(real, bn, fracBits) {
        const r = real;
        const diff = fracBits - r.bits;
        if (diff === 0)
            r.bn = bn;
        else if (diff > 0)
            r.bn = bn >> BigInt(diff);
        else
            r.bn = bn << BigInt(-diff);
        r.sig = 0;
    }
    function syncLimbsToReals(zx, zy, xArr, yArr, K, fracBits, xx, yy, xy) {
        syncBigIntToReal(zx, limbs23ToBigInt(xArr, K), fracBits);
        syncBigIntToReal(zy, limbs23ToBigInt(yArr, K), fracBits);
        syncSquares(zx, zy, xx, yy, xy);
    }
    function bigIntToF64Exact(bn, bits) {
        if (bn === 0n)
            return 0;
        const neg = bn < 0n;
        const mag = neg ? -bn : bn;
        const bl = mag.toString(2).length;
        const sh = bl - 54;
        let m;
        if (sh > 0)
            m = Number(mag >> BigInt(sh));
        else if (sh < 0)
            m = Number(mag) * (2 ** -sh);
        else
            m = Number(mag);
        const exp = sh - bits;
        let val;
        if (exp >= -1022 && exp <= 1023) {
            val = m * (2 ** exp);
        }
        else {
            const half = exp >> 1;
            val = m * (2 ** half) * (2 ** (exp - half));
        }
        return neg ? -val : val;
    }
    function runOrbitF64(cx, cy, zx, zy, Zxa, Zya, start, maxIters, escapeR2, tinyR2, onTiny, shouldAbort, xx, yy, xy) {
        const cxv = cx.x;
        const cyv = cy.x;
        let x = zx.x;
        let y = zy.x;
        const floorR2 = onTiny && tinyR2 > 0 ? tinyR2 : 0;
        const lastIdx = maxIters - 1;
        let i = start;
        let M = start;
        let escaped = false;
        let aborted = false;
        while (i < maxIters) {
            if (shouldAbort && shouldAbort()) {
                aborted = true;
                break;
            }
            const chunkEnd = Math.min(lastIdx, i + 4096);
            for (; i < chunkEnd; i++) {
                const x2 = x * x;
                const y2 = y * y;
                const z2 = x2 + y2;
                if (!(z2 >= floorR2 && z2 < escapeR2))
                    break;
                Zxa[i] = x;
                Zya[i] = y;
                const nx = x2 - y2 + cxv;
                y = 2 * x * y + cyv;
                x = nx;
            }
            M = i;
            if (i < chunkEnd || i === lastIdx) {
                Zxa[i] = x;
                Zya[i] = y;
                const x2 = x * x;
                const y2 = y * y;
                const z2 = x2 + y2;
                if (onTiny && floorR2 > 0 && z2 < floorR2 && (x !== 0 || y !== 0)) {
                    zx.x = x;
                    zy.x = y;
                    onTiny(i, zx, zy);
                }
                M = i + 1;
                const nx = x2 - y2 + cxv;
                y = 2 * x * y + cyv;
                x = nx;
                if (!(z2 < escapeR2)) {
                    escaped = true;
                    break;
                }
                if (i === lastIdx)
                    break;
                i++;
            }
        }
        zx.x = x;
        zy.x = y;
        syncSquares(zx, zy, xx, yy, xy);
        return { M, escaped, aborted };
    }
    function runOrbitLimbs16(cx, cy, zx, zy, Zxa, Zya, start, maxIters, escapeR2, tinyR2, onTiny, shouldAbort, xx, yy, xy) {
        const K = 16;
        const fracBits = 15 * LIMB_BITS;
        const cxL = bigIntToLimbs23(cx.toBigIntFixed(fracBits), K);
        const cyL = bigIntToLimbs23(cy.toBigIntFixed(fracBits), K);
        const zxL = bigIntToLimbs23(zx.toBigIntFixed(fracBits), K);
        const zyL = bigIntToLimbs23(zy.toBigIntFixed(fracBits), K);
        const cx0 = cxL[0], cx1 = cxL[1], cx2 = cxL[2], cx3 = cxL[3];
        const cx4 = cxL[4], cx5 = cxL[5], cx6 = cxL[6], cx7 = cxL[7];
        const cx8 = cxL[8], cx9 = cxL[9], cx10 = cxL[10], cx11 = cxL[11];
        const cx12 = cxL[12], cx13 = cxL[13], cx14 = cxL[14], cx15 = cxL[15];
        const cy0 = cyL[0], cy1 = cyL[1], cy2 = cyL[2], cy3 = cyL[3];
        const cy4 = cyL[4], cy5 = cyL[5], cy6 = cyL[6], cy7 = cyL[7];
        const cy8 = cyL[8], cy9 = cyL[9], cy10 = cyL[10], cy11 = cyL[11];
        const cy12 = cyL[12], cy13 = cyL[13], cy14 = cyL[14], cy15 = cyL[15];
        let x0 = zxL[0], x1 = zxL[1], x2 = zxL[2], x3 = zxL[3];
        let x4 = zxL[4], x5 = zxL[5], x6 = zxL[6], x7 = zxL[7];
        let x8 = zxL[8], x9 = zxL[9], x10 = zxL[10], x11 = zxL[11];
        let x12 = zxL[12], x13 = zxL[13], x14 = zxL[14], x15 = zxL[15];
        let y0 = zyL[0], y1 = zyL[1], y2 = zyL[2], y3 = zyL[3];
        let y4 = zyL[4], y5 = zyL[5], y6 = zyL[6], y7 = zyL[7];
        let y8 = zyL[8], y9 = zyL[9], y10 = zyL[10], y11 = zyL[11];
        let y12 = zyL[12], y13 = zyL[13], y14 = zyL[14], y15 = zyL[15];
        const floorR2 = onTiny && tinyR2 > 0 ? tinyR2 : 0;
        const fastFloorR2 = Math.max(floorR2, 1e-6);
        const lastIdx = maxIters - 1;
        let i = start;
        let M = start;
        let escaped = false;
        let aborted = false;
        while (i < maxIters) {
            if (shouldAbort && shouldAbort()) {
                aborted = true;
                break;
            }
            const chunkEnd = Math.min(lastIdx, i + 4096);
            for (; i < chunkEnd; i++) {
                const zxh = x0 + (x1 + (x2 + x3 * INV) * INV) * INV;
                const zyh = y0 + (y1 + (y2 + y3 * INV) * INV) * INV;
                const z2 = zxh * zxh + zyh * zyh;
                if (!(z2 >= fastFloorR2 && z2 < escapeR2))
                    break;
                Zxa[i] = zxh;
                Zya[i] = zyh;
                const a0 = x0 + y0, b0 = x0 - y0;
                const a1 = x1 + y1, b1 = x1 - y1;
                const a2 = x2 + y2, b2 = x2 - y2;
                const a3 = x3 + y3, b3 = x3 - y3;
                const a4 = x4 + y4, b4 = x4 - y4;
                const a5 = x5 + y5, b5 = x5 - y5;
                const a6 = x6 + y6, b6 = x6 - y6;
                const a7 = x7 + y7, b7 = x7 - y7;
                const a8 = x8 + y8, b8 = x8 - y8;
                const a9 = x9 + y9, b9 = x9 - y9;
                const a10 = x10 + y10, b10 = x10 - y10;
                const a11 = x11 + y11, b11 = x11 - y11;
                const a12 = x12 + y12, b12 = x12 - y12;
                const a13 = x13 + y13, b13 = x13 - y13;
                const a14 = x14 + y14, b14 = x14 - y14;
                const a15 = x15 + y15, b15 = x15 - y15;
                let p15 = a0 * b15 + a1 * b14 + a2 * b13 + a3 * b12 + a4 * b11 + a5 * b10 + a6 * b9 + a7 * b8 + a8 * b7 + a9 * b6 + a10 * b5 + a11 * b4 + a12 * b3 + a13 * b2 + a14 * b1 + a15 * b0 + cx15;
                let p14 = a0 * b14 + a1 * b13 + a2 * b12 + a3 * b11 + a4 * b10 + a5 * b9 + a6 * b8 + a7 * b7 + a8 * b6 + a9 * b5 + a10 * b4 + a11 * b3 + a12 * b2 + a13 * b1 + a14 * b0 + cx14;
                let p13 = a0 * b13 + a1 * b12 + a2 * b11 + a3 * b10 + a4 * b9 + a5 * b8 + a6 * b7 + a7 * b6 + a8 * b5 + a9 * b4 + a10 * b3 + a11 * b2 + a12 * b1 + a13 * b0 + cx13;
                let p12 = a0 * b12 + a1 * b11 + a2 * b10 + a3 * b9 + a4 * b8 + a5 * b7 + a6 * b6 + a7 * b5 + a8 * b4 + a9 * b3 + a10 * b2 + a11 * b1 + a12 * b0 + cx12;
                let p11 = a0 * b11 + a1 * b10 + a2 * b9 + a3 * b8 + a4 * b7 + a5 * b6 + a6 * b5 + a7 * b4 + a8 * b3 + a9 * b2 + a10 * b1 + a11 * b0 + cx11;
                let p10 = a0 * b10 + a1 * b9 + a2 * b8 + a3 * b7 + a4 * b6 + a5 * b5 + a6 * b4 + a7 * b3 + a8 * b2 + a9 * b1 + a10 * b0 + cx10;
                let p9 = a0 * b9 + a1 * b8 + a2 * b7 + a3 * b6 + a4 * b5 + a5 * b4 + a6 * b3 + a7 * b2 + a8 * b1 + a9 * b0 + cx9;
                let p8 = a0 * b8 + a1 * b7 + a2 * b6 + a3 * b5 + a4 * b4 + a5 * b3 + a6 * b2 + a7 * b1 + a8 * b0 + cx8;
                let p7 = a0 * b7 + a1 * b6 + a2 * b5 + a3 * b4 + a4 * b3 + a5 * b2 + a6 * b1 + a7 * b0 + cx7;
                let p6 = a0 * b6 + a1 * b5 + a2 * b4 + a3 * b3 + a4 * b2 + a5 * b1 + a6 * b0 + cx6;
                let p5 = a0 * b5 + a1 * b4 + a2 * b3 + a3 * b2 + a4 * b1 + a5 * b0 + cx5;
                let p4 = a0 * b4 + a1 * b3 + a2 * b2 + a3 * b1 + a4 * b0 + cx4;
                let p3 = a0 * b3 + a1 * b2 + a2 * b1 + a3 * b0 + cx3;
                let p2 = a0 * b2 + a1 * b1 + a2 * b0 + cx2;
                let p1 = a0 * b1 + a1 * b0 + cx1;
                let p0 = a0 * b0 + cx0;
                let q15 = 2 * (x0 * y15 + x1 * y14 + x2 * y13 + x3 * y12 + x4 * y11 + x5 * y10 + x6 * y9 + x7 * y8 + x8 * y7 + x9 * y6 + x10 * y5 + x11 * y4 + x12 * y3 + x13 * y2 + x14 * y1 + x15 * y0) + cy15;
                let q14 = 2 * (x0 * y14 + x1 * y13 + x2 * y12 + x3 * y11 + x4 * y10 + x5 * y9 + x6 * y8 + x7 * y7 + x8 * y6 + x9 * y5 + x10 * y4 + x11 * y3 + x12 * y2 + x13 * y1 + x14 * y0) + cy14;
                let q13 = 2 * (x0 * y13 + x1 * y12 + x2 * y11 + x3 * y10 + x4 * y9 + x5 * y8 + x6 * y7 + x7 * y6 + x8 * y5 + x9 * y4 + x10 * y3 + x11 * y2 + x12 * y1 + x13 * y0) + cy13;
                let q12 = 2 * (x0 * y12 + x1 * y11 + x2 * y10 + x3 * y9 + x4 * y8 + x5 * y7 + x6 * y6 + x7 * y5 + x8 * y4 + x9 * y3 + x10 * y2 + x11 * y1 + x12 * y0) + cy12;
                let q11 = 2 * (x0 * y11 + x1 * y10 + x2 * y9 + x3 * y8 + x4 * y7 + x5 * y6 + x6 * y5 + x7 * y4 + x8 * y3 + x9 * y2 + x10 * y1 + x11 * y0) + cy11;
                let q10 = 2 * (x0 * y10 + x1 * y9 + x2 * y8 + x3 * y7 + x4 * y6 + x5 * y5 + x6 * y4 + x7 * y3 + x8 * y2 + x9 * y1 + x10 * y0) + cy10;
                let q9 = 2 * (x0 * y9 + x1 * y8 + x2 * y7 + x3 * y6 + x4 * y5 + x5 * y4 + x6 * y3 + x7 * y2 + x8 * y1 + x9 * y0) + cy9;
                let q8 = 2 * (x0 * y8 + x1 * y7 + x2 * y6 + x3 * y5 + x4 * y4 + x5 * y3 + x6 * y2 + x7 * y1 + x8 * y0) + cy8;
                let q7 = 2 * (x0 * y7 + x1 * y6 + x2 * y5 + x3 * y4 + x4 * y3 + x5 * y2 + x6 * y1 + x7 * y0) + cy7;
                let q6 = 2 * (x0 * y6 + x1 * y5 + x2 * y4 + x3 * y3 + x4 * y2 + x5 * y1 + x6 * y0) + cy6;
                let q5 = 2 * (x0 * y5 + x1 * y4 + x2 * y3 + x3 * y2 + x4 * y1 + x5 * y0) + cy5;
                let q4 = 2 * (x0 * y4 + x1 * y3 + x2 * y2 + x3 * y1 + x4 * y0) + cy4;
                let q3 = 2 * (x0 * y3 + x1 * y2 + x2 * y1 + x3 * y0) + cy3;
                let q2 = 2 * (x0 * y2 + x1 * y1 + x2 * y0) + cy2;
                let q1 = 2 * (x0 * y1 + x1 * y0) + cy1;
                let q0 = 2 * (x0 * y0) + cy0;
                let c;
                c = Math.trunc(p15 * INV);
                x15 = p15 - c * BASE;
                p14 += c;
                c = Math.trunc(p14 * INV);
                x14 = p14 - c * BASE;
                p13 += c;
                c = Math.trunc(p13 * INV);
                x13 = p13 - c * BASE;
                p12 += c;
                c = Math.trunc(p12 * INV);
                x12 = p12 - c * BASE;
                p11 += c;
                c = Math.trunc(p11 * INV);
                x11 = p11 - c * BASE;
                p10 += c;
                c = Math.trunc(p10 * INV);
                x10 = p10 - c * BASE;
                p9 += c;
                c = Math.trunc(p9 * INV);
                x9 = p9 - c * BASE;
                p8 += c;
                c = Math.trunc(p8 * INV);
                x8 = p8 - c * BASE;
                p7 += c;
                c = Math.trunc(p7 * INV);
                x7 = p7 - c * BASE;
                p6 += c;
                c = Math.trunc(p6 * INV);
                x6 = p6 - c * BASE;
                p5 += c;
                c = Math.trunc(p5 * INV);
                x5 = p5 - c * BASE;
                p4 += c;
                c = Math.trunc(p4 * INV);
                x4 = p4 - c * BASE;
                p3 += c;
                c = Math.trunc(p3 * INV);
                x3 = p3 - c * BASE;
                p2 += c;
                c = Math.trunc(p2 * INV);
                x2 = p2 - c * BASE;
                p1 += c;
                c = Math.trunc(p1 * INV);
                x1 = p1 - c * BASE;
                x0 = p0 + c;
                c = Math.trunc(q15 * INV);
                y15 = q15 - c * BASE;
                q14 += c;
                c = Math.trunc(q14 * INV);
                y14 = q14 - c * BASE;
                q13 += c;
                c = Math.trunc(q13 * INV);
                y13 = q13 - c * BASE;
                q12 += c;
                c = Math.trunc(q12 * INV);
                y12 = q12 - c * BASE;
                q11 += c;
                c = Math.trunc(q11 * INV);
                y11 = q11 - c * BASE;
                q10 += c;
                c = Math.trunc(q10 * INV);
                y10 = q10 - c * BASE;
                q9 += c;
                c = Math.trunc(q9 * INV);
                y9 = q9 - c * BASE;
                q8 += c;
                c = Math.trunc(q8 * INV);
                y8 = q8 - c * BASE;
                q7 += c;
                c = Math.trunc(q7 * INV);
                y7 = q7 - c * BASE;
                q6 += c;
                c = Math.trunc(q6 * INV);
                y6 = q6 - c * BASE;
                q5 += c;
                c = Math.trunc(q5 * INV);
                y5 = q5 - c * BASE;
                q4 += c;
                c = Math.trunc(q4 * INV);
                y4 = q4 - c * BASE;
                q3 += c;
                c = Math.trunc(q3 * INV);
                y3 = q3 - c * BASE;
                q2 += c;
                c = Math.trunc(q2 * INV);
                y2 = q2 - c * BASE;
                q1 += c;
                c = Math.trunc(q1 * INV);
                y1 = q1 - c * BASE;
                y0 = q0 + c;
            }
            M = i;
            if (i < chunkEnd || i === lastIdx) {
                const xa = [x0, x1, x2, x3, x4, x5, x6, x7, x8, x9, x10, x11, x12, x13, x14, x15];
                const ya = [y0, y1, y2, y3, y4, y5, y6, y7, y8, y9, y10, y11, y12, y13, y14, y15];
                let zxh = x0 + (x1 + (x2 + x3 * INV) * INV) * INV;
                let zyh = y0 + (y1 + (y2 + y3 * INV) * INV) * INV;
                if (zxh > -0.01 && zxh < 1e-2) {
                    const bx = limbs23ToBigInt(xa, K);
                    zxh = bx === 0n ? 0 : bigIntToF64Exact(bx, fracBits);
                }
                if (zyh > -0.01 && zyh < 1e-2) {
                    const by = limbs23ToBigInt(ya, K);
                    zyh = by === 0n ? 0 : bigIntToF64Exact(by, fracBits);
                }
                const z2 = zxh * zxh + zyh * zyh;
                if (onTiny && floorR2 > 0 && z2 < floorR2) {
                    const bx = limbs23ToBigInt(xa, K);
                    const by = limbs23ToBigInt(ya, K);
                    if (bx !== 0n || by !== 0n) {
                        syncBigIntToReal(zx, bx, fracBits);
                        syncBigIntToReal(zy, by, fracBits);
                        onTiny(i, zx, zy);
                    }
                }
                Zxa[i] = zxh;
                Zya[i] = zyh;
                M = i + 1;
                stepLimbs23InPlace(xa, ya, cxL, cyL, K);
                x0 = xa[0];
                x1 = xa[1];
                x2 = xa[2];
                x3 = xa[3];
                x4 = xa[4];
                x5 = xa[5];
                x6 = xa[6];
                x7 = xa[7];
                x8 = xa[8];
                x9 = xa[9];
                x10 = xa[10];
                x11 = xa[11];
                x12 = xa[12];
                x13 = xa[13];
                x14 = xa[14];
                x15 = xa[15];
                y0 = ya[0];
                y1 = ya[1];
                y2 = ya[2];
                y3 = ya[3];
                y4 = ya[4];
                y5 = ya[5];
                y6 = ya[6];
                y7 = ya[7];
                y8 = ya[8];
                y9 = ya[9];
                y10 = ya[10];
                y11 = ya[11];
                y12 = ya[12];
                y13 = ya[13];
                y14 = ya[14];
                y15 = ya[15];
                if (!(z2 < escapeR2)) {
                    escaped = true;
                    break;
                }
                if (i === lastIdx)
                    break;
                i++;
            }
        }
        syncLimbsToReals(zx, zy, [x0, x1, x2, x3, x4, x5, x6, x7, x8, x9, x10, x11, x12, x13, x14, x15], [y0, y1, y2, y3, y4, y5, y6, y7, y8, y9, y10, y11, y12, y13, y14, y15], K, fracBits, xx, yy, xy);
        return { M, escaped, aborted };
    }
    function runOrbitBigInt2Mul(cx, cy, zx, zy, Zxa, Zya, start, maxIters, escapeR2, tinyR2, onTiny, shouldAbort, xx, yy, xy) {
        const cxf = cx;
        const cyf = cy;
        const zxf = zx;
        const zyf = zy;
        const bits = cxf.bits;
        const s = BigInt(bits);
        const s1 = s - 1n;
        const cxb = cxf.bn;
        const cyb = cyf.bn;
        let u = zxf.bn;
        let v = zyf.bn;
        const fastScale = bits <= 1000;
        const invPow = fastScale ? (2 ** (-bits)) : 0;
        const drop = fastScale ? 0n : BigInt(bits - 80);
        let M = start;
        let escaped = false;
        let aborted = false;
        for (let i = start; i < maxIters; i++) {
            if (shouldAbort && (i & 4095) === 0 && shouldAbort()) {
                aborted = true;
                break;
            }
            let zxh;
            let zyh;
            if (fastScale) {
                zxh = Number(u) * invPow;
                zyh = Number(v) * invPow;
            }
            else {
                zxh = Number(u >> drop) * INV_2_80;
                zyh = Number(v >> drop) * INV_2_80;
                if (zxh > -1e-6 && zxh < 1e-6 && u !== 0n)
                    zxh = bigIntToF64Exact(u, bits);
                if (zyh > -1e-6 && zyh < 1e-6 && v !== 0n)
                    zyh = bigIntToF64Exact(v, bits);
            }
            Zxa[i] = zxh;
            Zya[i] = zyh;
            const z2 = zxh * zxh + zyh * zyh;
            if (onTiny && tinyR2 > 0 && z2 < tinyR2 && (u !== 0n || v !== 0n)) {
                zxf.bn = u;
                zyf.bn = v;
                zxf.sig = 0;
                zyf.sig = 0;
                onTiny(i, zx, zy);
            }
            M = i + 1;
            const nu = (((u + v) * (u - v)) >> s) + cxb;
            v = ((u * v) >> s1) + cyb;
            u = nu;
            if (!(z2 < escapeR2)) {
                escaped = true;
                break;
            }
        }
        zxf.bn = u;
        zyf.bn = v;
        zxf.sig = 0;
        zyf.sig = 0;
        syncSquares(zx, zy, xx, yy, xy);
        return { M, escaped, aborted };
    }
    function runOrbitGeneric(tier, cx, cy, zx, zy, Zxa, Zya, start, maxIters, escapeR2, tinyR2, onTiny, shouldAbort, xx, yy, xy) {
        const step = csqrAdd(tier);
        const sxx = xx || jampary.Real(tier);
        const syy = yy || jampary.Real(tier);
        const sxy = xy || jampary.Real(tier);
        jampary.Real.mul(zx, zx, sxx);
        jampary.Real.mul(zy, zy, syy);
        jampary.Real.mul(zx, zy, sxy);
        let M = start;
        let escaped = false;
        let aborted = false;
        for (let i = start; i < maxIters; i++) {
            if (shouldAbort && (i & 4095) === 0 && shouldAbort()) {
                aborted = true;
                break;
            }
            const zxh = zx.toNumber();
            const zyh = zy.toNumber();
            Zxa[i] = zxh;
            Zya[i] = zyh;
            const z2 = zxh * zxh + zyh * zyh;
            if (onTiny && tinyR2 > 0 && z2 < tinyR2 && !(zx.isZero() && zy.isZero())) {
                onTiny(i, zx, zy);
            }
            M = i + 1;
            if (zxh > 1e100 || zxh < -1e100 || zyh > 1e100 || zyh < -1e100) {
                zx.from(zxh * zxh - zyh * zyh + cx.toNumber());
                zy.from(2 * zxh * zyh + cy.toNumber());
                jampary.Real.mul(zx, zx, sxx);
                jampary.Real.mul(zy, zy, syy);
                jampary.Real.mul(zx, zy, sxy);
            }
            else {
                step(zx, zy, sxx, syy, sxy, cx, cy);
            }
            if (!(z2 < escapeR2)) {
                escaped = true;
                break;
            }
        }
        syncSquares(zx, zy, xx, yy, xy);
        return { M, escaped, aborted };
    }
    function mandelOrbit(opts) {
        const { cx, cy, zx, zy, Zxa, Zya, start = 0, maxIters, escapeR2 = 65536, tinyR2 = 0, onTiny, shouldAbort, xx, yy, xy, } = opts;
        if (start >= maxIters) {
            return { M: start, escaped: false, aborted: false };
        }
        const tier = opts.spec !== undefined ? resolveTier(opts.spec) : inferTier(cx);
        if (tier === 'f64' && isF64Value(cx) && isF64Value(zx) && escapeR2 <= 1e100) {
            return runOrbitF64(cx, cy, zx, zy, Zxa, Zya, start, maxIters, escapeR2, tinyR2, onTiny, shouldAbort, xx, yy, xy);
        }
        if (tier === 'fixed' && isFixedValue(cx) && isFixedValue(zx) && escapeR2 <= 65536) {
            const digits = typeof opts.spec === 'number'
                ? Math.max(2, opts.spec | 0)
                : Fixed.digitsForBits(cx.bits);
            if (digits <= LIMBS16_MAX_DIGITS) {
                return runOrbitLimbs16(cx, cy, zx, zy, Zxa, Zya, start, maxIters, escapeR2, tinyR2, onTiny, shouldAbort, xx, yy, xy);
            }
        }
        if (tier === 'fixed' && isFixedValue(cx) && isFixedValue(zx) && escapeR2 <= 1e100) {
            return runOrbitBigInt2Mul(cx, cy, zx, zy, Zxa, Zya, start, maxIters, escapeR2, tinyR2, onTiny, shouldAbort, xx, yy, xy);
        }
        return runOrbitGeneric(tier, cx, cy, zx, zy, Zxa, Zya, start, maxIters, escapeR2, tinyR2, onTiny, shouldAbort, xx, yy, xy);
    }
    function mandelNewtonEval(cx, cy, period, out, shouldAbort) {
        if (isFixedValue(cx) && isFixedValue(cy)) {
            const cxf = cx;
            const cyf = cy;
            const bits = cxf.bits;
            const s = BigInt(bits);
            const s1 = s - 1n;
            const cxb = cxf.bn;
            const cyb = cyf.bn;
            const fastScale = bits <= 1000;
            const invPow = fastScale ? (2 ** (-bits)) : 0;
            const drop = fastScale ? 0n : BigInt(bits - 80);
            let u = 0n;
            let v = 0n;
            let zxh = 0;
            let zyh = 0;
            let dzx = 0;
            let dzy = 0;
            let dzExp = 0;
            for (let i = 0; i < period; i++) {
                if (shouldAbort && (i & 4095) === 0 && shouldAbort())
                    return false;
                const add1 = dzExp === 0 ? 1 : (dzExp < 1000 ? Math.pow(2, -dzExp) : 0);
                const ndzx = 2 * (zxh * dzx - zyh * dzy) + add1;
                const ndzy = 2 * (zxh * dzy + zyh * dzx);
                dzx = ndzx;
                dzy = ndzy;
                if (dzx > 1e100 || dzx < -1e100 || dzy > 1e100 || dzy < -1e100) {
                    dzx *= 4.9090934652977266e-91;
                    dzy *= 4.9090934652977266e-91;
                    dzExp += 300;
                }
                const nu = (((u + v) * (u - v)) >> s) + cxb;
                v = ((u * v) >> s1) + cyb;
                u = nu;
                if (fastScale) {
                    zxh = Number(u) * invPow;
                    zyh = Number(v) * invPow;
                }
                else {
                    zxh = Number(u >> drop) * INV_2_80;
                    zyh = Number(v >> drop) * INV_2_80;
                    if (zxh > -1e-6 && zxh < 1e-6 && u !== 0n)
                        zxh = bigIntToF64Exact(u, bits);
                    if (zyh > -1e-6 && zyh < 1e-6 && v !== 0n)
                        zyh = bigIntToF64Exact(v, bits);
                }
                if (!(zxh * zxh + zyh * zyh < 256))
                    return false;
            }
            out[0] = zxh;
            out[1] = zyh;
            out[2] = dzx;
            out[3] = dzy;
            out[4] = dzExp;
            return true;
        }
        const tier = inferTier(cx);
        const step = csqrAdd(tier);
        const zx = jampary.Real.from(0, tier);
        const zy = jampary.Real.from(0, tier);
        const xx = jampary.Real(tier);
        const yy = jampary.Real(tier);
        const xy = jampary.Real(tier);
        let dzx = 0;
        let dzy = 0;
        let dzExp = 0;
        for (let i = 0; i < period; i++) {
            if (shouldAbort && (i & 4095) === 0 && shouldAbort())
                return false;
            const zxh = zx.toNumber();
            const zyh = zy.toNumber();
            const add1 = dzExp === 0 ? 1 : (dzExp < 1000 ? Math.pow(2, -dzExp) : 0);
            const ndzx = 2 * (zxh * dzx - zyh * dzy) + add1;
            const ndzy = 2 * (zxh * dzy + zyh * dzx);
            dzx = ndzx;
            dzy = ndzy;
            if (dzx > 1e100 || dzx < -1e100 || dzy > 1e100 || dzy < -1e100) {
                dzx *= 4.9090934652977266e-91;
                dzy *= 4.9090934652977266e-91;
                dzExp += 300;
            }
            step(zx, zy, xx, yy, xy, cx, cy);
            const nx = zx.toNumber();
            const ny = zy.toNumber();
            if (!(nx * nx + ny * ny < 256))
                return false;
        }
        out[0] = zx.toNumber();
        out[1] = zy.toNumber();
        out[2] = dzx;
        out[3] = dzy;
        out[4] = dzExp;
        return true;
    }

    exports.csqrAdd = csqrAdd;
    exports.mandelNewtonEval = mandelNewtonEval;
    exports.mandelOrbit = mandelOrbit;

    return exports;

})({}, Jampary);
