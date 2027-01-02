import { wgslF32 } from './f32.wgsl.js';
import { wgslF32x2 } from './f32x2.wgsl.js';
import { wgslF32x3 } from './f32x3.wgsl.js';
import { wgslF32x4 } from './f32x4.wgsl.js';
import { fixedPrelude } from './fixed.js';
import { initWebGPU, hasHardwareFma, hasFloatExpansion } from './fma.wgsl.js';
import type { WgslOptions } from './fma.wgsl.js';

export { initWebGPU, hasHardwareFma, hasFloatExpansion };

const expansion = {
  1: { src: wgslF32, vec: 'f32', tag: '11', from: 'x', to: 'a.v' },
  2: { src: wgslF32x2, vec: 'vec2f', tag: '22', from: 'vec2f(x, 0.0)', to: 'a.v[0]' },
  3: { src: wgslF32x3, vec: 'vec3f', tag: '33', from: 'vec3f(x, 0.0, 0.0)', to: 'a.v[0]' },
  4: { src: wgslF32x4, vec: 'vec4f', tag: '44', from: 'vec4f(x, 0.0, 0.0, 0.0)', to: 'a.v[0]' }
};

function expansionPrelude(limbs: keyof typeof expansion, options?: WgslOptions): string {
  const e = expansion[limbs];
  const t = e.tag;
  return `${e.src(options)}
struct Real { v: ${e.vec} }
fn add(a: Real, b: Real) -> Real { return Real(add${t}(a.v, b.v)); }
fn sub(a: Real, b: Real) -> Real { return Real(sub${t}(a.v, b.v)); }
fn mul(a: Real, b: Real) -> Real { return Real(mul${t}(a.v, b.v)); }
fn div(a: Real, b: Real) -> Real { return Real(div${t}(a.v, b.v)); }
fn abs(a: Real) -> Real { return Real(abs${t}(a.v)); }
fn sign(a: Real) -> i32 { return sign${t}(a.v); }
fn neg(a: Real) -> Real { return Real(neg${t}(a.v)); }
fn max(a: Real, b: Real) -> Real { return Real(max${t}(a.v, b.v)); }
fn min(a: Real, b: Real) -> Real { return Real(min${t}(a.v, b.v)); }
fn inv(a: Real) -> Real { return Real(inv${t}(a.v)); }
fn sqr(a: Real) -> Real { return Real(sqr${t}(a.v)); }
fn sqrt(a: Real) -> Real { return Real(sqrt${t}(a.v)); }
fn sin(a: Real) -> Real { return Real(sin${t}(a.v)); }
fn cos(a: Real) -> Real { return Real(cos${t}(a.v)); }
fn exp(a: Real) -> Real { return Real(exp${t}(a.v)); }
fn log(a: Real) -> Real { return Real(log${t}(a.v)); }
fn pow(a: Real, b: Real) -> Real { return Real(pow${t}(a.v, b.v)); }
fn fromF32(x: f32) -> Real { return Real(${e.from}); }
fn toF32(a: Real) -> f32 { return ${e.to}; }
`;
}

/** Generate WGSL defining Real and its arithmetic for the requested limb count. */
export function wgslPrelude(limbs: number, options?: WgslOptions): string {
  const n = Number(limbs);
  if (!Number.isInteger(n) || n < 1) {
    throw new Error('wgslPrelude: limb count must be a positive integer');
  }
  const hasExplicitOverride = typeof options === 'boolean' || (
    options && typeof options === 'object' &&
    (typeof options.fma === 'boolean' || typeof options.guard === 'string')
  );
  if (n >= 2 && n <= 4 && !hasFloatExpansion() && !hasExplicitOverride) {
    return fixedPrelude(n);
  }
  if (n === 1 || n === 2 || n === 3 || n === 4) return expansionPrelude(n, options);
  return fixedPrelude(n);
}
