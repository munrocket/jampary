// Triple-single (Float32x3) arithmetic for WebGPU.
// Algorithms: MultiFloats.jl (MIT, David K. Zhang).
// Every +, -, *, / goes through add/sub/mul/div. twoProd uses native fma.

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

fn add33(X: vec3f, Y: vec3f) -> vec3f {
  var t = twoSum(X[0], Y[0]);
  var a = t[0];
  var b = t[1];
  t = twoSum(X[1], Y[1]);
  var c = t[0];
  var d = t[1];
  t = twoSum(X[2], Y[2]);
  var e = t[0];
  var f = t[1];
  t = fastTwoSum(a, c);
  a = t[0];
  c = t[1];
  b = add(b, f);
  t = twoSum(d, e);
  d = t[0];
  e = t[1];
  t = fastTwoSum(a, d);
  a = t[0];
  d = t[1];
  t = twoSum(b, c);
  b = t[0];
  c = t[1];
  c = add(c, e);
  t = twoSum(c, d);
  c = t[0];
  d = t[1];
  t = twoSum(b, c);
  b = t[0];
  c = t[1];
  t = fastTwoSum(a, b);
  a = t[0];
  b = t[1];
  c = add(c, d);
  t = fastTwoSum(b, c);
  b = t[0];
  c = t[1];
  t = fastTwoSum(a, b);
  a = t[0];
  b = t[1];
  t = fastTwoSum(b, c);
  return vec3f(a, t[0], t[1]);
}

fn sub33(X: vec3f, Y: vec3f) -> vec3f {
  return add33(X, -Y);
}

fn mul33(X: vec3f, Y: vec3f) -> vec3f {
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
  e01 = add(e01, t[1]);
  var p02 = add(mul(X[0], Y[2]), mul(X[2], Y[0]));
  s = twoSum(e00, p01);
  e00 = s[0];
  p01 = s[1];
  p02 = add(p02, mul(X[1], Y[1]));
  t = fastTwoSum(p00, e00);
  p00 = t[0];
  e00 = t[1];
  p01 = add(p01, p10);
  e01 = add(e01, p02);
  p01 = add(p01, e01);
  s = twoSum(e00, p01);
  e00 = s[0];
  p01 = s[1];
  t = fastTwoSum(p00, e00);
  p00 = t[0];
  e00 = t[1];
  t = fastTwoSum(e00, p01);
  e00 = t[0];
  p01 = t[1];
  t = fastTwoSum(p00, e00);
  return vec3f(t[0], t[1], p01);
}

fn div22(X: vec2f, Y: vec2f) -> vec2f {
  let w = div(1., Y[0]);
  let z = mul(X[0], w);
  let r = add(fma(-Y[0], z, X[0]), fma(-Y[1], z, X[1]));
  return fastTwoSum(z, mul(r, w));
}

fn div33(X: vec3f, Y: vec3f) -> vec3f {
  let u2 = div22(X.xy, Y.xy);
  let U = vec3f(u2, 0.);
  let R = add33(X, -mul33(Y, U));
  return add33(U, vec3f(div(R[0], Y[0]), 0., 0.));
}
