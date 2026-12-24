// Single-precision (Float32) arithmetic for WebGPU.
// It's ok to fuse add11/sub11/mul11/div11 here.

import { expansionMath } from './math.wgsl.js';

export const wgslF32 = /* wgsl */ `
fn add11(a: f32, b: f32) -> f32 { return a + b; }
fn sub11(a: f32, b: f32) -> f32 { return a - b; }
fn mul11(a: f32, b: f32) -> f32 { return a * b; }
fn div11(a: f32, b: f32) -> f32 { return a / b; }
` + expansionMath(1);