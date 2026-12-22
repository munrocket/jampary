// Single-precision (Float32) arithmetic for WebGPU.
// It's ok to fuse add11/sub11/mul11/div11 here.

export const wgslF32 = /* wgsl */ `
fn add11(a: f32, b: f32) -> f32 { return a + b; }
fn sub11(a: f32, b: f32) -> f32 { return a - b; }
fn mul11(a: f32, b: f32) -> f32 { return a * b; }
fn div11(a: f32, b: f32) -> f32 { return a / b; }

fn neg11(a: f32) -> f32 { return -a; }
fn abs11(a: f32) -> f32 { return abs(a); }

fn sign11(a: f32) -> i32 {
  if (a > 0.0) { return 1; }
  if (a < 0.0) { return -1; }
  return 0;
}

fn max11(a: f32, b: f32) -> f32 {
  if (a != a || b != b) { return a + b; }
  return select(b, a, a >= b);
}

fn min11(a: f32, b: f32) -> f32 {
  if (a != a || b != b) { return a + b; }
  return select(b, a, a <= b);
}

fn inv11(a: f32) -> f32 { return div11(1.0, a); }
`;