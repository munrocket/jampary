// Quad-single (Float32x4) arithmetic for WebGPU.
// In webgpu is all operations fused so precise add11/sub11/mul11/div11 needed.

import { HW_FMA, SW_FMA, resolveFma } from './fma.wgsl.js';
import { expansionMath } from './math.wgsl.js';

const HEAD_F32X4 = /* wgsl */ `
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

const BODY_F32X4 = /* wgsl */ `
fn add44(X: vec4f, Y: vec4f) -> vec4f {
  var t = twoSum(X[0], Y[0]);
  var a = t[0];
  var b = t[1];
  t = twoSum(X[1], Y[1]);
  var c = t[0];
  var d = t[1];
  t = twoSum(X[2], Y[2]);
  var e = t[0];
  var f = t[1];
  t = twoSum(X[3], Y[3]);
  var g = t[0];
  var h = t[1];
  t = fastTwoSum(a, c);
  a = t[0];
  c = t[1];
  b = add11(b, h);
  t = twoSum(d, e);
  d = t[0];
  e = t[1];
  t = twoSum(f, g);
  f = t[0];
  g = t[1];
  t = twoSum(b, g);
  b = t[0];
  g = t[1];
  t = fastTwoSum(c, d);
  c = t[0];
  d = t[1];
  t = twoSum(e, f);
  e = t[0];
  f = t[1];
  t = fastTwoSum(a, c);
  a = t[0];
  c = t[1];
  t = fastTwoSum(d, e);
  d = t[0];
  e = t[1];
  t = twoSum(b, d);
  b = t[0];
  d = t[1];
  t = fastTwoSum(c, g);
  c = t[0];
  g = t[1];
  e = add11(e, f);
  t = twoSum(b, c);
  b = t[0];
  c = t[1];
  t = twoSum(d, e);
  d = t[0];
  e = t[1];
  t = fastTwoSum(a, b);
  a = t[0];
  b = t[1];
  t = twoSum(c, d);
  c = t[0];
  d = t[1];
  e = add11(e, g);
  t = fastTwoSum(b, c);
  b = t[0];
  c = t[1];
  t = twoSum(d, e);
  d = t[0];
  e = t[1];
  t = fastTwoSum(a, b);
  a = t[0];
  b = t[1];
  t = fastTwoSum(c, d);
  c = t[0];
  d = t[1];
  t = fastTwoSum(b, c);
  b = t[0];
  c = t[1];
  d = add11(d, e);
  t = fastTwoSum(a, b);
  a = t[0];
  b = t[1];
  t = fastTwoSum(c, d);
  c = t[0];
  d = t[1];
  t = fastTwoSum(b, c);
  b = t[0];
  c = t[1];
  t = fastTwoSum(c, d);
  return vec4f(a, b, t[0], t[1]);
}

fn sub44(X: vec4f, Y: vec4f) -> vec4f {
  return add44(X, -Y);
}

fn mul44(X: vec4f, Y: vec4f) -> vec4f {
  var t = twoProd(X[0], Y[0]);
  var p00 = t[0];
  var e00 = t[1];
  t = twoProd(X[0], Y[1]);
  var p01 = t[0];
  var e01 = t[1];
  t = twoProd(X[1], Y[0]);
  var s = twoSum(p01, t[0]);
  p01 = s[0];
  var p10 = s[1];
  s = twoSum(e01, t[1]);
  e01 = s[0];
  var e10 = s[1];
  t = twoProd(X[0], Y[2]);
  var p02 = t[0];
  var e02 = t[1];
  t = twoProd(X[2], Y[0]);
  s = twoSum(p02, t[0]);
  p02 = s[0];
  var p20 = s[1];
  e02 = add11(e02, t[1]);
  var p03 = add11(mul11(X[0], Y[3]), mul11(X[3], Y[0]));
  var p12 = add11(mul11(X[1], Y[2]), mul11(X[2], Y[1]));
  s = twoSum(e00, p01);
  e00 = s[0];
  p01 = s[1];
  t = twoProd(X[1], Y[1]);
  s = twoSum(e01, t[0]);
  e01 = s[0];
  var p11 = s[1];
  e10 = add11(e10, e02);
  p20 = add11(p20, t[1]);
  p03 = add11(p03, p12);
  t = fastTwoSum(p00, e00);
  p00 = t[0];
  e00 = t[1];
  t = fastTwoSum(p01, p10);
  p01 = t[0];
  p10 = t[1];
  s = twoSum(e01, p02);
  e01 = s[0];
  p02 = s[1];
  e10 = add11(e10, p03);
  p11 = add11(p11, p20);
  s = twoSum(p01, e01);
  p01 = s[0];
  e01 = s[1];
  p10 = add11(p10, p11);
  e10 = add11(e10, p02);
  p10 = add11(p10, e01);
  s = twoSum(p01, p10);
  p01 = s[0];
  p10 = s[1];
  s = twoSum(e00, p01);
  e00 = s[0];
  p01 = s[1];
  p10 = add11(p10, e10);
  t = fastTwoSum(p00, e00);
  p00 = t[0];
  e00 = t[1];
  s = twoSum(p01, p10);
  p01 = s[0];
  p10 = s[1];
  s = twoSum(e00, p01);
  e00 = s[0];
  p01 = s[1];
  t = fastTwoSum(p00, e00);
  p00 = t[0];
  e00 = t[1];
  t = fastTwoSum(p01, p10);
  p01 = t[0];
  p10 = t[1];
  t = fastTwoSum(e00, p01);
  e00 = t[0];
  p01 = t[1];
  t = fastTwoSum(p00, e00);
  p00 = t[0];
  e00 = t[1];
  t = fastTwoSum(p01, p10);
  p01 = t[0];
  p10 = t[1];
  t = fastTwoSum(e00, p01);
  e00 = t[0];
  p01 = t[1];
  t = fastTwoSum(p01, p10);
  return vec4f(p00, e00, t[0], t[1]);
}

fn div22(X: vec2f, Y: vec2f) -> vec2f {
  let q1 = div11(X[0], Y[0]);
  let p = twoProd(q1, Y[0]);
  let r0 = sub11(sub11(X[0], p[0]), p[1]);
  let r1 = sub11(X[1], mul11(q1, Y[1]));
  let q2 = div11(add11(r0, r1), Y[0]);
  return twoSum(q1, q2);
}

fn div44(X: vec4f, Y: vec4f) -> vec4f {
  let u2 = div22(X.xy, Y.xy);
  let U = vec4f(u2, 0., 0.);
  let R = sub44(X, mul44(Y, U));
  let r2 = select(R.yz, R.xy, R[0] != 0.0);
  let corr = div22(r2, Y.xy);
  let U1 = add44(U, vec4f(corr, 0., 0.));
  let R2 = sub44(X, mul44(Y, U1));
  let rLead = select(R2[1], R2[0], R2[0] != 0.0);
  return add44(U1, vec4f(div11(rLead, Y[0]), 0., 0., 0.));
}
` + expansionMath(4);

const PRELUDE_HW = HEAD_F32X4 + HW_FMA + BODY_F32X4;
const PRELUDE_SW = HEAD_F32X4 + SW_FMA + BODY_F32X4;

export function wgslF32x4(options) {
  return resolveFma(options) ? PRELUDE_HW : PRELUDE_SW;
}
