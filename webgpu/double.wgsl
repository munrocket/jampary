// MIT License. © 2026 munrocket
// Double-single (Float32x2) arithmetic for WebGPU.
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

fn add22(X: vec2f, Y: vec2f) -> vec2f {
  let ab = twoSum(X[0], Y[0]);
  let cd = twoSum(X[1], Y[1]);
  let ac = fastTwoSum(ab[0], cd[0]);
  return fastTwoSum(ac[0], add(add(ab[1], cd[1]), ac[1]));
}

fn sub22(X: vec2f, Y: vec2f) -> vec2f {
  return add22(X, -Y);
}

fn mul22(X: vec2f, Y: vec2f) -> vec2f {
  let p00 = twoProd(X[0], Y[0]);
  return fastTwoSum(p00[0], add(p00[1], add(mul(X[0], Y[1]), mul(X[1], Y[0]))));
}

fn div22(X: vec2f, Y: vec2f) -> vec2f {
  let w = div(1., Y[0]);
  let z = mul(X[0], w);
  let r = add(fma(-Y[0], z, X[0]), fma(-Y[1], z, X[1]));
  return fastTwoSum(z, mul(r, w));
}
