// Triple-single (Float32x3) arithmetic for WebGPU.
// Expansion arithmetic needs guarded intermediate results when WGSL operations fuse.

import {
  FAST_TWO_SUM_WGSL, GUARD_BITCAST_XOR, GUARD_SELECT, SW_FMA, TWO_SUM_WGSL,
  guardCore, hwFmaBlock, resolveFma, resolveGuard,
} from './fma.wgsl.js';
import type { WgslGuard, WgslOptions } from './fma.wgsl.js';
import { expansionMath } from './math.wgsl.js';

const BODY_F32X3 = /* wgsl */ `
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
  b = add11(b, f);
  t = twoSum(d, e);
  d = t[0];
  e = t[1];
  t = fastTwoSum(a, d);
  a = t[0];
  d = t[1];
  t = twoSum(b, c);
  b = t[0];
  c = t[1];
  c = add11(c, e);
  t = twoSum(c, d);
  c = t[0];
  d = t[1];
  t = twoSum(b, c);
  b = t[0];
  c = t[1];
  t = fastTwoSum(a, b);
  a = t[0];
  b = t[1];
  c = add11(c, d);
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
  e01 = add11(e01, t[1]);
  var p02 = add11(mul11(X[0], Y[2]), mul11(X[2], Y[0]));
  s = twoSum(e00, p01);
  e00 = s[0];
  p01 = s[1];
  p02 = add11(p02, mul11(X[1], Y[1]));
  t = fastTwoSum(p00, e00);
  p00 = t[0];
  e00 = t[1];
  p01 = add11(p01, p10);
  e01 = add11(e01, p02);
  p01 = add11(p01, e01);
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
  let q1 = div11(X[0], Y[0]);
  let p = twoProd(q1, Y[0]);
  let r0 = sub11(sub11(X[0], p[0]), p[1]);
  let r1 = sub11(X[1], mul11(q1, Y[1]));
  let q2 = div11(add11(r0, r1), Y[0]);
  return twoSum(q1, q2);
}

fn div33(X: vec3f, Y: vec3f) -> vec3f {
  let u2 = div22(X.xy, Y.xy);
  let U = vec3f(u2, 0.);
  let R = sub33(X, mul33(Y, U));
  let r2 = select(R.yz, R.xy, R[0] != 0.0);
  let corr = div22(r2, Y.xy);
  return add33(U, vec3f(corr, 0.));
}
` + expansionMath(3);

function buildF32x3Preludes(guard: WgslGuard) {
  const head = guardCore(guard) + FAST_TWO_SUM_WGSL + TWO_SUM_WGSL;
  return {
    hw: head + hwFmaBlock(guard) + BODY_F32X3,
    sw: head + SW_FMA + BODY_F32X3,
  };
}

const F32X3_PRELUDES = {
  [GUARD_SELECT]: buildF32x3Preludes(GUARD_SELECT),
  [GUARD_BITCAST_XOR]: buildF32x3Preludes(GUARD_BITCAST_XOR),
};

export function wgslF32x3(options?: WgslOptions): string {
  const entry = F32X3_PRELUDES[resolveGuard(options)];
  return resolveFma(options) ? entry.hw : entry.sw;
}
