declare type float = number;
declare type int = number;
export interface FixedLike {
    bn: bigint;
    bits: number;
}
export declare const SPLITTER: float;
export declare const LN2_DECIMAL = "0.693147180559945309417232121458176568075500134360255254120680009493393621969694715605863326996418687542";
export declare function bigIntFixedToF64(value: bigint, fracBits: int): float;
export declare let _f64Mant: bigint;
export declare let _f64Divex: int;
export declare function f64ToBigIntParts(v: float): boolean;
export declare function frexpScalar(v: float, out: {
    m: float;
    e: int;
}): {
    m: float;
    e: int;
};
export declare function log10AbsScalar(v: float): float;
export declare function negLog10AbsScalar(v: float): float | null;
export declare function limbsToExactBigInt(x0: float, x1: float, x2: float, x3: float): {
    bn: bigint;
    bits: int;
};
export declare function parseDecimalToBigIntFixed(str: string, precDigits: int): {
    kind: int;
    sign: int;
    bn: bigint;
    bits: int;
};
export declare const P10_HI: Float64Array;
export declare const P10_LO: Float64Array;
export declare const _scanChunks: Float64Array;
export declare let _scanChunkCount: number;
export declare let _scanNeg: boolean;
export declare let _scanSig: number;
export declare let _scanMag10: number;
export declare let _scanLastLen: number;
export declare function scanPlainDecimal(s: string, maxSig: int): int;
export declare function assembleDecimal(neg: boolean, exp10: int, raw: string, d: int, forceScientific: boolean, keepTrailingZeros: boolean): string;
export declare function needsTrim(s: string): boolean;
export declare function cmpDoublePow10(hi: float, lo: float, e: int): int;
export declare function floorLog10Double(hi: float, lo: float): int;
export declare function formatLimbsExact(x0: float, x1: float, x2: float, x3: float, d: int, forceScientific: boolean, keepTrailingZeros: boolean): string;
export declare function padDigits(n: int, width: int): string;
export declare function extractFloor(hi: float, lo: float): float;
export declare function applyDigitCarry(raw: string, d: int, exp10: int): {
    raw: string;
    exp10: int;
};
export declare function roundHalfEvenDigit(ip: float, frac: float): {
    value: float;
    tie: boolean;
};
export declare function twoSum(a: float, b: float, out: {
    hi: float;
    lo: float;
}): void;
export declare function twoProd(a: float, b: float, out: {
    hi: float;
    lo: float;
}): void;
export declare function oneSqr(a: float, out: {
    hi: float;
    lo: float;
}): void;
export declare class F64 {
    static get MAX_ORBIT_DIGITS(): int;
    static get DIGITS(): int;
    x: float;
    constructor(x?: float);
    set(x: float): this;
    copy(X: F64): this;
    clone(): F64;
    from(v: any): this;
    static clone(X: F64): F64;
    static fromNumber(x: float): F64;
    static fromString(s: string): F64;
    static from(v: any): F64;
    toNumber(): float;
    toBigIntFixed(bits: int): bigint;
    frexp(out: {
        m: float;
        e: int;
    }): {
        m: float;
        e: int;
    };
    log10Abs(): float;
    negLog10Abs(): float | null;
    toScientific(digits?: int): string;
    toExponential(precision?: int): string;
    toString(digits?: int): string;
    static roundToDigits(X: F64, _digits?: int): F64;
    static trimToDigits(X: F64, digits: int): F64;
    static deltaDivScale(a: F64, b: F64, scaleM: float, scaleE: int): float;
    static isZero(X: F64): boolean;
    static cmp(X: F64, Y: F64): int;
    static eq(X: F64, Y: F64): boolean;
    static ne(X: F64, Y: F64): boolean;
    static gt(X: F64, Y: F64): boolean;
    static lt(X: F64, Y: F64): boolean;
    static ge(X: F64, Y: F64): boolean;
    static le(X: F64, Y: F64): boolean;
    static add(X: F64, Y: F64, out: F64): void;
    static sub(X: F64, Y: F64, out: F64): void;
    static mul(X: F64, Y: F64, out: F64): void;
    static div(X: F64, Y: F64, out: F64): void;
    static addNumber(X: F64, f: float, out: F64): void;
    static subNumber(X: F64, f: float, out: F64): void;
    static mulNumber(X: F64, f: float, out: F64): void;
    static divNumber(X: F64, f: float, out: F64): void;
    static abs(X: F64, out: F64): void;
    static sign(X: F64): int;
    static max(X: F64, Y: F64, out: F64): void;
    static min(X: F64, Y: F64, out: F64): void;
    static neg(X: F64, out: F64): void;
    static inv(X: F64, out: F64): void;
    static sqr(X: F64, out: F64): void;
    static sqrt(X: F64, out: F64): void;
    static csqrAdd(zx: F64, zy: F64, cx: F64, cy: F64): void;
    static get Zero(): F64;
    static get One(): F64;
    static get Pi(): F64;
    static get E(): F64;
    static get Log2(): F64;
    isZero(): boolean;
    add(y: F64): this;
    sub(y: F64): this;
    mul(y: F64): this;
    div(y: F64): this;
    addFrom(v: any): this;
    subFrom(v: any): this;
    mulFrom(v: any): this;
    divFrom(v: any): this;
    addNumber(f: float): this;
    subNumber(f: float): this;
    mulNumber(f: float): this;
    divNumber(f: float): this;
    abs(): this;
    sign(): int;
    max(y: F64): this;
    min(y: F64): this;
    neg(): this;
    inv(): this;
    sqr(): this;
    sqrt(): this;
    cmp(y: F64): int;
    eq(y: F64): boolean;
    ne(y: F64): boolean;
    gt(y: F64): boolean;
    lt(y: F64): boolean;
    ge(y: F64): boolean;
    le(y: F64): boolean;
}
export declare function scalePow2(x: float, k: int): float;
export declare function asSafeIntFromNumber(n: float): int | null;
export {};
