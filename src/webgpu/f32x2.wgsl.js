// Double-single (Float32x2) arithmetic for WebGPU.
// In webgpu is all operations fused so precise add11/sub11/mul11/div11 needed.

import { HW_FMA, SW_FMA, resolveFma } from './fma.wgsl.js';
import { expansionMath } from './math.wgsl.js';

const HEAD_F32X2 = /* wgsl */ `
fn add11(a: f32, b: f32) -> f32 { let u = bitcast<u32>(a + b); return bitcast<f32>(select(u, 0u, u == 0x80000000u)); }
fn sub11(a: f32, b: f32) -> f32 { let u = bitcast<u32>(a - b); return bitcast<f32>(select(u, 0u, u == 0x80000000u)); }
fn mul11(a: f32, b: f32) -> f32 { let u = bitcast<u32>(a * b); return bitcast<f32>(select(u, 0u, u == 0x80000000u)); }
fn div11(a: f32, b: f32) -> f32 { let u = bitcast<u32>(a / b); return bitcast<f32>(select(u, 0u, u == 0x80000000u)); }

fn fastTwoSum(a: f32, b: f32) -> vec2f {
  let s = add11(a, b);
  return vec2f(s, sub11(b, sub11(s, a)));
}

fn twoSum(a: f32, b: f32) -> vec2f {
  let s = add11(a, b);
  let b1 = sub11(s, a);
  return vec2f(s, add11(sub11(b, b1), sub11(a, sub11(s, b1))));
}
`;

const BODY_F32X2 = /* wgsl */ `
fn add22(X: vec2f, Y: vec2f) -> vec2f {
  let ab = twoSum(X[0], Y[0]);
  let cd = twoSum(X[1], Y[1]);
  let ac = fastTwoSum(ab[0], cd[0]);
  return fastTwoSum(ac[0], add11(add11(ab[1], cd[1]), ac[1]));
}

fn sub22(X: vec2f, Y: vec2f) -> vec2f {
  return add22(X, -Y);
}

fn mul22(X: vec2f, Y: vec2f) -> vec2f {
  let p00 = twoProd(X[0], Y[0]);
  return fastTwoSum(p00[0], add11(p00[1], add11(mul11(X[0], Y[1]), mul11(X[1], Y[0]))));
}

fn div22(X: vec2f, Y: vec2f) -> vec2f {
  let q1 = div11(X[0], Y[0]);
  let p = twoProd(q1, Y[0]);
  let r0 = sub11(sub11(X[0], p[0]), p[1]);
  let r1 = sub11(X[1], mul11(q1, Y[1]));
  let q2 = div11(add11(r0, r1), Y[0]);
  return twoSum(q1, q2);
}
` + expansionMath(2);

const PRELUDE_HW = HEAD_F32X2 + HW_FMA + BODY_F32X2;
const PRELUDE_SW = HEAD_F32X2 + SW_FMA + BODY_F32X2;

export function wgslF32x2(options) {
  return resolveFma(options) ? PRELUDE_HW : PRELUDE_SW;
}
