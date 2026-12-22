import { wgslF32 } from './f32.wgsl.js';
import { wgslF32x2 } from './f32x2.wgsl.js';
import { wgslF32x3 } from './f32x3.wgsl.js';
import { wgslF32x4 } from './f32x4.wgsl.js';
import { fixedPrelude } from './fixed.js';

const expansion = {
  1: { src: wgslF32, vec: 'f32', add: 'add11', sub: 'sub11', mul: 'mul11', div: 'div11', abs: 'abs11', sign: 'sign11', neg: 'neg11', max: 'max11', min: 'min11', inv: 'inv11', from: 'x', to: 'a.v' },
  2: { src: wgslF32x2, vec: 'vec2f', add: 'add22', sub: 'sub22', mul: 'mul22', div: 'div22', abs: 'abs22', sign: 'sign22', neg: 'neg22', max: 'max22', min: 'min22', inv: 'inv22', from: 'vec2f(x, 0.0)', to: 'a.v[0]' },
  3: { src: wgslF32x3, vec: 'vec3f', add: 'add33', sub: 'sub33', mul: 'mul33', div: 'div33', abs: 'abs33', sign: 'sign33', neg: 'neg33', max: 'max33', min: 'min33', inv: 'inv33', from: 'vec3f(x, 0.0, 0.0)', to: 'a.v[0]' },
  4: { src: wgslF32x4, vec: 'vec4f', add: 'add44', sub: 'sub44', mul: 'mul44', div: 'div44', abs: 'abs44', sign: 'sign44', neg: 'neg44', max: 'max44', min: 'min44', inv: 'inv44', from: 'vec4f(x, 0.0, 0.0, 0.0)', to: 'a.v[0]' }
};

function expansionPrelude(limbs) {
  const e = expansion[limbs];
  return `${e.src}
struct Real { v: ${e.vec} }
fn add(a: Real, b: Real) -> Real { return Real(${e.add}(a.v, b.v)); }
fn sub(a: Real, b: Real) -> Real { return Real(${e.sub}(a.v, b.v)); }
fn mul(a: Real, b: Real) -> Real { return Real(${e.mul}(a.v, b.v)); }
fn div(a: Real, b: Real) -> Real { return Real(${e.div}(a.v, b.v)); }
fn abs(a: Real) -> Real { return Real(${e.abs}(a.v)); }
fn sign(a: Real) -> i32 { return ${e.sign}(a.v); }
fn neg(a: Real) -> Real { return Real(${e.neg}(a.v)); }
fn max(a: Real, b: Real) -> Real { return Real(${e.max}(a.v, b.v)); }
fn min(a: Real, b: Real) -> Real { return Real(${e.min}(a.v, b.v)); }
fn inv(a: Real) -> Real { return Real(${e.inv}(a.v)); }
fn fromF32(x: f32) -> Real { return Real(${e.from}); }
fn toF32(a: Real) -> f32 { return ${e.to}; }
`;
}

export function wgslPrelude(limbs) {
  const n = Number(limbs);
  if (!Number.isInteger(n) || n < 1) {
    throw new Error('wgslPrelude: limb count must be a positive integer');
  }
  if (n <= 4) return expansionPrelude(n);
  return fixedPrelude(n);
}
