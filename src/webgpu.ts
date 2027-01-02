// Public entry point for jampary/webgpu and the standalone JamparyWebGPU script.
import {
  initWebGPU as _initWebGPU,
  hasHardwareFma as _hasHardwareFma,
  hasFloatExpansion as _hasFloatExpansion,
  wgslPrelude as _wgslPrelude,
} from './webgpu/jampary.js';
import {
  GUARD_SELECT as _GUARD_SELECT,
  GUARD_BITCAST_XOR as _GUARD_BITCAST_XOR,
} from './webgpu/fma.wgsl.js';
import { wgslF32 as _wgslF32 } from './webgpu/f32.wgsl.js';
import { wgslF32x2 as _wgslF32x2 } from './webgpu/f32x2.wgsl.js';
import { wgslF32x3 as _wgslF32x3 } from './webgpu/f32x3.wgsl.js';
import { wgslF32x4 as _wgslF32x4 } from './webgpu/f32x4.wgsl.js';
import { fixedPrelude as _fixedPrelude } from './webgpu/fixed.js';

export const GUARD_SELECT = _GUARD_SELECT;
export const GUARD_BITCAST_XOR = _GUARD_BITCAST_XOR;

export type WgslGuard = typeof GUARD_SELECT | typeof GUARD_BITCAST_XOR;

/** Override the probed guard or FMA mode. A boolean sets only the FMA mode. */
export type WgslOptions = boolean | {
  readonly fma?: boolean;
  readonly guard?: WgslGuard;
};

export interface FixedPreludeOptions {
  readonly math?: boolean;
}

export function initWebGPU(device?: GPUDevice | null): Promise<boolean> {
  return _initWebGPU(device);
}

export function hasHardwareFma(): boolean {
  return _hasHardwareFma();
}

export function hasFloatExpansion(): boolean {
  return _hasFloatExpansion();
}

export function wgslPrelude(limbs: number, options?: WgslOptions): string {
  return _wgslPrelude(limbs, options);
}

export function wgslF32(options?: WgslOptions): string {
  return _wgslF32(options);
}

export function wgslF32x2(options?: WgslOptions): string {
  return _wgslF32x2(options);
}

export function wgslF32x3(options?: WgslOptions): string {
  return _wgslF32x3(options);
}

export function wgslF32x4(options?: WgslOptions): string {
  return _wgslF32x4(options);
}

export function fixedPrelude(limbs: number, options?: FixedPreludeOptions): string {
  return _fixedPrelude(limbs, options);
}
