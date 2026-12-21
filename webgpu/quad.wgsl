// MIT License. © 2026 munrocket
// Quad-single (Float32x4) arithmetic for WebGPU.
// In webgpu is all operations in fast-math so add/sub/mul/div needed.

fn add(a: f32, b: f32) -> f32 { return select(a, a + b, b != 0.); }
fn sub(a: f32, b: f32) -> f32 { return select(a, a - b, b != 0.); }
fn mul(a: f32, b: f32) -> f32 { return select(a, a * b, b != 1.); }
fn div(a: f32, b: f32) -> f32 { return select(a, a / b, b != 1.); }

fn fastTwoSum(a: f32, b: f32) -> vec2f {
  let s = add(a, b);
  return vec2f(s, sub(b, sub(s, a)));
}

fn twoSum(a: f32, b: f32) -> vec2f {
  let s = add(a, b);
  let b1 = sub(s, a);
  return vec2f(s, add(sub(b, b1), sub(a, sub(s, b1))));
}

fn twoProd(a: f32, b: f32) -> vec2f {
  let ab = mul(a, b);
  return vec2f(ab, fma(a, b, -ab));
}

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
  b = add(b, h);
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
  e = add(e, f);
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
  e = add(e, g);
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
  d = add(d, e);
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
  e02 = add(e02, t[1]);
  var p03 = add(mul(X[0], Y[3]), mul(X[3], Y[0]));
  var p12 = add(mul(X[1], Y[2]), mul(X[2], Y[1]));
  s = twoSum(e00, p01);
  e00 = s[0];
  p01 = s[1];
  t = twoProd(X[1], Y[1]);
  s = twoSum(e01, t[0]);
  e01 = s[0];
  var p11 = s[1];
  e10 = add(e10, e02);
  p20 = add(p20, t[1]);
  p03 = add(p03, p12);
  t = fastTwoSum(p00, e00);
  p00 = t[0];
  e00 = t[1];
  t = fastTwoSum(p01, p10);
  p01 = t[0];
  p10 = t[1];
  s = twoSum(e01, p02);
  e01 = s[0];
  p02 = s[1];
  e10 = add(e10, p03);
  p11 = add(p11, p20);
  s = twoSum(p01, e01);
  p01 = s[0];
  e01 = s[1];
  p10 = add(p10, p11);
  e10 = add(e10, p02);
  p10 = add(p10, e01);
  s = twoSum(p01, p10);
  p01 = s[0];
  p10 = s[1];
  s = twoSum(e00, p01);
  e00 = s[0];
  p01 = s[1];
  p10 = add(p10, e10);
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
  let w = div(1., Y[0]);
  let z = mul(X[0], w);
  let r = add(fma(-Y[0], z, X[0]), fma(-Y[1], z, X[1]));
  return fastTwoSum(z, mul(r, w));
}

fn div44(X: vec4f, Y: vec4f) -> vec4f {
  let u2 = div22(X.xy, Y.xy);
  let U = vec4f(u2, 0., 0.);
  let R = add44(X, -mul44(Y, U));
  let corr = div22(R.xy, Y.xy);
  return add44(U, vec4f(corr, 0., 0.));
}
