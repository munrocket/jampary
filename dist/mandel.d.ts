import { Real, RealSpec } from './jampary';
declare type float = number;
declare type int = number;
export declare type CsqrAddStep = (zx: Real, zy: Real, xx: Real, yy: Real, xy: Real, cx: Real, cy: Real) => void;
export interface MandelOrbitOptions {
    cx: Real;
    cy: Real;
    zx: Real;
    zy: Real;
    Zxa: Float64Array;
    Zya: Float64Array;
    start?: int;
    maxIters: int;
    escapeR2?: float;
    tinyR2?: float;
    onTiny?: (iter: int, zx: Real, zy: Real) => void;
    shouldAbort?: () => boolean;
    xx?: Real;
    yy?: Real;
    xy?: Real;
    spec?: RealSpec;
}
export interface MandelOrbitResult {
    M: int;
    escaped: boolean;
    aborted: boolean;
}
export declare function csqrAdd(spec: RealSpec): CsqrAddStep;
export declare function mandelOrbit(opts: MandelOrbitOptions): MandelOrbitResult;
export declare function mandelNewtonEval(cx: Real, cy: Real, period: int, out: Float64Array, shouldAbort?: () => boolean): boolean;
export {};
