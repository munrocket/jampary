export declare const GUARD_SELECT = "select";
export declare const GUARD_BITCAST_XOR = "bitcast_xor";
export declare type WgslGuard = typeof GUARD_SELECT | typeof GUARD_BITCAST_XOR;
export declare type WgslOptions = boolean | {
    readonly fma?: boolean;
    readonly guard?: WgslGuard;
};
export interface FixedPreludeOptions {
    readonly math?: boolean;
}
export declare function initWebGPU(device?: GPUDevice | null): Promise<boolean>;
export declare function hasHardwareFma(): boolean;
export declare function hasFloatExpansion(): boolean;
export declare function wgslPrelude(limbs: number, options?: WgslOptions): string;
export declare function wgslF32(options?: WgslOptions): string;
export declare function wgslF32x2(options?: WgslOptions): string;
export declare function wgslF32x3(options?: WgslOptions): string;
export declare function wgslF32x4(options?: WgslOptions): string;
export declare function fixedPrelude(limbs: number, options?: FixedPreludeOptions): string;
