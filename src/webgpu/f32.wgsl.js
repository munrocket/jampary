// Single-precision (Float32) arithmetic for WebGPU.
// It's ok to fuse add11/sub11/mul11/div11 here.

import { F32_FMA_HW, F32_FMA_SW, resolveFma } from './fma.wgsl.js';
import { expansionMath } from './math.wgsl.js';

const CORE_F32_HW = /* wgsl */ `
fn add11(a: f32, b: f32) -> f32 { return a + b; }
fn sub11(a: f32, b: f32) -> f32 { return a - b; }
fn mul11(a: f32, b: f32) -> f32 { return a * b; }
fn div11(a: f32, b: f32) -> f32 { return a / b; }
`;

const CORE_F32_SW = /* wgsl */ `
fn add11(a: f32, b: f32) -> f32 { let u = bitcast<u32>(a + b); return bitcast<f32>(select(u, 0u, u == 0x80000000u)); }
fn sub11(a: f32, b: f32) -> f32 { let u = bitcast<u32>(a - b); return bitcast<f32>(select(u, 0u, u == 0x80000000u)); }
fn mul11(a: f32, b: f32) -> f32 { let u = bitcast<u32>(a * b); return bitcast<f32>(select(u, 0u, u == 0x80000000u)); }
fn div11(a: f32, b: f32) -> f32 { let u = bitcast<u32>(a / b); return bitcast<f32>(select(u, 0u, u == 0x80000000u)); }
`;

const MATH_F32 = expansionMath(1);
const PRELUDE_HW = CORE_F32_HW + F32_FMA_HW + MATH_F32;
const PRELUDE_SW = CORE_F32_SW + F32_FMA_SW + MATH_F32;

export function wgslF32(options) {
  return resolveFma(options) ? PRELUDE_HW : PRELUDE_SW;
}
