// Single-precision (Float32) arithmetic for WebGPU.
// It's ok to fuse add11/sub11/mul11/div11 here.

import {
  F32_FMA_HW, F32_FMA_SW, GUARD_BITCAST_XOR, GUARD_SELECT,
  guardCore, resolveFma, resolveGuard,
} from './fma.wgsl.js';
import type { WgslOptions } from './fma.wgsl.js';
import { expansionMath } from './math.wgsl.js';

const CORE_F32_HW = /* wgsl */ `
fn add11(a: f32, b: f32) -> f32 { return a + b; }
fn sub11(a: f32, b: f32) -> f32 { return a - b; }
fn mul11(a: f32, b: f32) -> f32 { return a * b; }
fn div11(a: f32, b: f32) -> f32 { return a / b; }
`;

const MATH_F32 = expansionMath(1);
const PRELUDE_HW = CORE_F32_HW + F32_FMA_HW + MATH_F32;
const PRELUDES_SW = {
  [GUARD_SELECT]: guardCore(GUARD_SELECT) + F32_FMA_SW + MATH_F32,
  [GUARD_BITCAST_XOR]: guardCore(GUARD_BITCAST_XOR) + F32_FMA_SW + MATH_F32,
};

export function wgslF32(options?: WgslOptions): string {
  return resolveFma(options) ? PRELUDE_HW : PRELUDES_SW[resolveGuard(options)];
}
