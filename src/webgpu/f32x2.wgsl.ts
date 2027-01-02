// Double-single (Float32x2) arithmetic for WebGPU.
// Expansion arithmetic needs guarded intermediate results when WGSL operations fuse.

import {
  FAST_TWO_SUM_WGSL, GUARD_BITCAST_XOR, GUARD_SELECT, SW_FMA, TWO_SUM_WGSL,
  guardCore, hwFmaBlock, resolveFma, resolveGuard,
} from './fma.wgsl.js';
import type { WgslGuard, WgslOptions } from './fma.wgsl.js';
import { expansionMath } from './math.wgsl.js';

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

function buildF32x2Preludes(guard: WgslGuard) {
  const head = guardCore(guard) + FAST_TWO_SUM_WGSL + TWO_SUM_WGSL;
  return {
    hw: head + hwFmaBlock(guard) + BODY_F32X2,
    sw: head + SW_FMA + BODY_F32X2,
  };
}

const F32X2_PRELUDES = {
  [GUARD_SELECT]: buildF32x2Preludes(GUARD_SELECT),
  [GUARD_BITCAST_XOR]: buildF32x2Preludes(GUARD_BITCAST_XOR),
};

export function wgslF32x2(options?: WgslOptions): string {
  const entry = F32X2_PRELUDES[resolveGuard(options)];
  return resolveFma(options) ? entry.hw : entry.sw;
}
