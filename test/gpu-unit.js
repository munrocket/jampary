import { fixedPrelude } from '../src/webgpu/fixed.js';
import { GUARD_BITCAST_XOR, GUARD_SELECT } from '../src/webgpu/fma.wgsl.js';
import { initWebGPU, hasHardwareFma, hasFloatExpansion, wgslPrelude } from '../src/webgpu/jampary.js';
import { test } from './zora.js';
import { fmaMode } from './scripts/fma-badge.js';
import { MPFR_OP, loadMpfrOracle } from './scripts/wasm-loader.js';

const _f32Buf = new Float32Array(1);
const _u32Buf = new Uint32Array(_f32Buf.buffer);

function f32(word) {
  _u32Buf[0] = word >>> 0;
  return _f32Buf[0];
}

function f32Bits(x) {
  _f32Buf[0] = x;
  return _u32Buf[0];
}

function i32(word) {
  return word | 0;
}

function normZeroBits(word) {
  const u = word >>> 0;
  return u === 0x80000000 ? 0 : u;
}

function hex32(word) {
  return '0x' + (word >>> 0).toString(16).padStart(8, '0');
}

function refTwoSum(a, b) {
  const fa = Math.fround(a);
  const fb = Math.fround(b);
  const s = Math.fround(fa + fb);
  const b1 = Math.fround(s - fa);
  const e = Math.fround(Math.fround(fb - b1) + Math.fround(fa - Math.fround(s - b1)));
  return [normZeroBits(f32Bits(s)), normZeroBits(f32Bits(e))];
}

function refFastTwoSum(a, b) {
  const fa = Math.fround(a);
  const fb = Math.fround(b);
  const s = Math.fround(fa + fb);
  const e = Math.fround(fb - Math.fround(s - fa));
  return [normZeroBits(f32Bits(s)), normZeroBits(f32Bits(e))];
}

function refTwoProd(a, b) {
  const fa = Math.fround(a);
  const fb = Math.fround(b);
  const p = fa * fb;
  const hi = Math.fround(p);
  const lo = Math.fround(p - hi);
  return [normZeroBits(f32Bits(hi)), normZeroBits(f32Bits(lo))];
}

function refDekkerSplit(a) {
  const fa = Math.fround(a);
  const t = Math.fround(4097.0 * fa);
  const ah = Math.fround(t + Math.fround(fa - t));
  const al = Math.fround(fa - ah);
  return [normZeroBits(f32Bits(ah)), normZeroBits(f32Bits(al))];
}

function near(got, expected) {
  const scale = Math.max(1, Math.abs(expected));
  return Math.abs(got - expected) <= scale * 1e-5;
}

function yieldTick() {
  return new Promise(resolve => setTimeout(resolve, 0));
}

const ARITH_CODE = {
  add: 0,
  sub: 1,
  mul: 2,
  div: 3,
  abs: 4,
  neg: 5,
  max: 6,
  min: 7,
  inv: 8,
  sqr: 9,
  sign: 10,
  fma111: 11,
  twoSum: 12,
  fastTwoSum: 13,
  twoProd: 14,
};

const ENTRY_POINTS = ['ep_arith', 'ep_sqrt', 'ep_sin', 'ep_cos', 'ep_exp', 'ep_log', 'ep_pow'];

function entryForOp(op) {
  if (op === 'sqrt') return 'ep_sqrt';
  if (op === 'sin') return 'ep_sin';
  if (op === 'cos') return 'ep_cos';
  if (op === 'exp') return 'ep_exp';
  if (op === 'log') return 'ep_log';
  if (op === 'pow') return 'ep_pow';
  return 'ep_arith';
}

const PRELUDE_OPS = [
  { op: 'sin', args: [1.25] },
  { op: 'cos', args: [0.75] },
  { op: 'exp', args: [0.75] },
  { op: 'log', args: [1.25] },
  { op: 'sqrt', args: [1.25] },
  { op: 'sqr', args: [0.75] },
  { op: 'pow', args: [1.25, 0.75] },
  { op: 'add', args: [1.25, 0.75] },
  { op: 'sub', args: [0.75, 1.25] },
  { op: 'abs', args: [-1.25] },
];

const PRELUDE_EXPECT = Math.abs(
  Math.sin(1.25) + Math.cos(0.75) + (Math.exp(0.75) - Math.log(1.25)) +
  Math.sqrt(1.25) + 0.75 * 0.75 + Math.pow(1.25, 0.75)
) + 2.0 - 0.5 + 1.25;

const MPFR_MATH_OPS = [
  // Basic arithmetic
  { name: 'add(1024, 0.0009765625)', op: 'add', mpfrId: MPFR_OP.add, args: ['1024', '0.0009765625'] },
  { name: 'add(-3.75, 1.125)', op: 'add', mpfrId: MPFR_OP.add, args: ['-3.75', '1.125'] },
  { name: 'sub(1024, 0.0009765625)', op: 'sub', mpfrId: MPFR_OP.sub, args: ['1024', '0.0009765625'] },
  { name: 'sub(1.125, 3.75)', op: 'sub', mpfrId: MPFR_OP.sub, args: ['1.125', '3.75'] },
  { name: 'mul(1.375, 2.875)', op: 'mul', mpfrId: MPFR_OP.mul, args: ['1.375', '2.875'] },
  { name: 'mul(-3.625, 7.125)', op: 'mul', mpfrId: MPFR_OP.mul, args: ['-3.625', '7.125'] },
  { name: 'div(1, 7)', op: 'div', mpfrId: MPFR_OP.div, args: ['1', '7'] },
  { name: 'div(1, 3)', op: 'div', mpfrId: MPFR_OP.div, args: ['1', '3'] },
  { name: 'div(22, 7)', op: 'div', mpfrId: MPFR_OP.div, args: ['22', '7'] },
  { name: 'div(-355, 113)', op: 'div', mpfrId: MPFR_OP.div, args: ['-355', '113'] },
  { name: 'div(1.375, 2.875)', op: 'div', mpfrId: MPFR_OP.div, args: ['1.375', '2.875'] },
  { name: 'inv(7)', op: 'inv', mpfrId: MPFR_OP.inv, args: ['7'] },
  { name: 'inv(3)', op: 'inv', mpfrId: MPFR_OP.inv, args: ['3'] },
  { name: 'inv(-11)', op: 'inv', mpfrId: MPFR_OP.inv, args: ['-11'] },
  { name: 'inv(1.375)', op: 'inv', mpfrId: MPFR_OP.inv, args: ['1.375'] },
  { name: 'sqr(-1.375)', op: 'sqr', mpfrId: MPFR_OP.sqr, args: ['-1.375'] },
  { name: 'sqr(3.140625)', op: 'sqr', mpfrId: MPFR_OP.sqr, args: ['3.140625'] },
  { name: 'sqr(1+2^-23)', op: 'sqr', mpfrId: MPFR_OP.sqr, args: ['1.00000011920928955078125'] },
  { name: 'sqr(fl(4/3))', op: 'sqr', mpfrId: MPFR_OP.sqr, args: ['1.33333337306976318359375'] },
  { name: 'sqr(fl(pi))', op: 'sqr', mpfrId: MPFR_OP.sqr, args: ['3.1415927410125732421875'] },
  // sqrt
  { name: 'sqrt(2.25)', op: 'sqrt', mpfrId: MPFR_OP.sqrt, args: ['2.25'] },
  { name: 'sqrt(2)', op: 'sqrt', mpfrId: MPFR_OP.sqrt, args: ['2'] },
  { name: 'sqrt(3)', op: 'sqrt', mpfrId: MPFR_OP.sqrt, args: ['3'] },
  { name: 'sqrt(5)', op: 'sqrt', mpfrId: MPFR_OP.sqrt, args: ['5'] },
  { name: 'sqrt(0.5)', op: 'sqrt', mpfrId: MPFR_OP.sqrt, args: ['0.5'] },
  { name: 'sqrt(0.375)', op: 'sqrt', mpfrId: MPFR_OP.sqrt, args: ['0.375'] },
  { name: 'sqrt(0.0078125)', op: 'sqrt', mpfrId: MPFR_OP.sqrt, args: ['0.0078125'] },
  { name: 'sqrt(1.0009765625)', op: 'sqrt', mpfrId: MPFR_OP.sqrt, args: ['1.0009765625'] },
  { name: 'sqrt(1000)', op: 'sqrt', mpfrId: MPFR_OP.sqrt, args: ['1000'] },
  { name: 'sqrt(123456)', op: 'sqrt', mpfrId: MPFR_OP.sqrt, args: ['123456'] },
  // sin
  { name: 'sin(0.0009765625)', op: 'sin', mpfrId: MPFR_OP.sin, args: ['0.0009765625'] },
  { name: 'sin(0.25)', op: 'sin', mpfrId: MPFR_OP.sin, args: ['0.25'] },
  { name: 'sin(0.75)', op: 'sin', mpfrId: MPFR_OP.sin, args: ['0.75'] },
  { name: 'sin(1.25)', op: 'sin', mpfrId: MPFR_OP.sin, args: ['1.25'] },
  { name: 'sin(1.5625)', op: 'sin', mpfrId: MPFR_OP.sin, args: ['1.5625'] },
  { name: 'sin(2.5)', op: 'sin', mpfrId: MPFR_OP.sin, args: ['2.5'] },
  { name: 'sin(-4.125)', op: 'sin', mpfrId: MPFR_OP.sin, args: ['-4.125'] },
  { name: 'sin(5.5)', op: 'sin', mpfrId: MPFR_OP.sin, args: ['5.5'] },
  { name: 'sin(10)', op: 'sin', mpfrId: MPFR_OP.sin, args: ['10'] },
  { name: 'sin(-11.25)', op: 'sin', mpfrId: MPFR_OP.sin, args: ['-11.25'] },
  { name: 'sin(17.5)', op: 'sin', mpfrId: MPFR_OP.sin, args: ['17.5'] },
  // cos
  { name: 'cos(0.0009765625)', op: 'cos', mpfrId: MPFR_OP.cos, args: ['0.0009765625'] },
  { name: 'cos(0.25)', op: 'cos', mpfrId: MPFR_OP.cos, args: ['0.25'] },
  { name: 'cos(0.75)', op: 'cos', mpfrId: MPFR_OP.cos, args: ['0.75'] },
  { name: 'cos(1.25)', op: 'cos', mpfrId: MPFR_OP.cos, args: ['1.25'] },
  { name: 'cos(2.5)', op: 'cos', mpfrId: MPFR_OP.cos, args: ['2.5'] },
  { name: 'cos(3.125)', op: 'cos', mpfrId: MPFR_OP.cos, args: ['3.125'] },
  { name: 'cos(-4.125)', op: 'cos', mpfrId: MPFR_OP.cos, args: ['-4.125'] },
  { name: 'cos(5.5)', op: 'cos', mpfrId: MPFR_OP.cos, args: ['5.5'] },
  { name: 'cos(10)', op: 'cos', mpfrId: MPFR_OP.cos, args: ['10'] },
  { name: 'cos(-11.25)', op: 'cos', mpfrId: MPFR_OP.cos, args: ['-11.25'] },
  { name: 'cos(22.75)', op: 'cos', mpfrId: MPFR_OP.cos, args: ['22.75'] },
  // exp
  { name: 'exp(0.0009765625)', op: 'exp', mpfrId: MPFR_OP.exp, args: ['0.0009765625'] },
  { name: 'exp(-0.0009765625)', op: 'exp', mpfrId: MPFR_OP.exp, args: ['-0.0009765625'] },
  { name: 'exp(0.25)', op: 'exp', mpfrId: MPFR_OP.exp, args: ['0.25'] },
  { name: 'exp(0.625)', op: 'exp', mpfrId: MPFR_OP.exp, args: ['0.625'] },
  { name: 'exp(1)', op: 'exp', mpfrId: MPFR_OP.exp, args: ['1'] },
  { name: 'exp(-1)', op: 'exp', mpfrId: MPFR_OP.exp, args: ['-1'] },
  { name: 'exp(-1.75)', op: 'exp', mpfrId: MPFR_OP.exp, args: ['-1.75'] },
  { name: 'exp(3.5)', op: 'exp', mpfrId: MPFR_OP.exp, args: ['3.5'] },
  { name: 'exp(-5.25)', op: 'exp', mpfrId: MPFR_OP.exp, args: ['-5.25'] },
  { name: 'exp(10)', op: 'exp', mpfrId: MPFR_OP.exp, args: ['10'] },
  { name: 'exp(-10)', op: 'exp', mpfrId: MPFR_OP.exp, args: ['-10'] },
  { name: 'exp(25.5)', op: 'exp', mpfrId: MPFR_OP.exp, args: ['25.5'] },
  { name: 'exp(-25.5)', op: 'exp', mpfrId: MPFR_OP.exp, args: ['-25.5'] },
  // log
  { name: 'log(1.000244140625)', op: 'log', mpfrId: MPFR_OP.log, args: ['1.000244140625'] },
  { name: 'log(0.999755859375)', op: 'log', mpfrId: MPFR_OP.log, args: ['0.999755859375'] },
  { name: 'log(0.75)', op: 'log', mpfrId: MPFR_OP.log, args: ['0.75'] },
  { name: 'log(0.6875)', op: 'log', mpfrId: MPFR_OP.log, args: ['0.6875'] },
  { name: 'log(0.375)', op: 'log', mpfrId: MPFR_OP.log, args: ['0.375'] },
  { name: 'log(0.0625)', op: 'log', mpfrId: MPFR_OP.log, args: ['0.0625'] },
  { name: 'log(0.0009765625)', op: 'log', mpfrId: MPFR_OP.log, args: ['0.0009765625'] },
  { name: 'log(2)', op: 'log', mpfrId: MPFR_OP.log, args: ['2'] },
  { name: 'log(3)', op: 'log', mpfrId: MPFR_OP.log, args: ['3'] },
  { name: 'log(5.75)', op: 'log', mpfrId: MPFR_OP.log, args: ['5.75'] },
  { name: 'log(10)', op: 'log', mpfrId: MPFR_OP.log, args: ['10'] },
  { name: 'log(100)', op: 'log', mpfrId: MPFR_OP.log, args: ['100'] },
  { name: 'log(10000)', op: 'log', mpfrId: MPFR_OP.log, args: ['10000'] },
  // pow
  { name: 'pow(2.5, 1.375)', op: 'pow', mpfrId: MPFR_OP.pow, args: ['2.5', '1.375'] },
  { name: 'pow(2.5, -0.75)', op: 'pow', mpfrId: MPFR_OP.pow, args: ['2.5', '-0.75'] },
  { name: 'pow(-1.375, 7)', op: 'pow', mpfrId: MPFR_OP.pow, args: ['-1.375', '7'] },
  { name: 'pow(-1.375, 6)', op: 'pow', mpfrId: MPFR_OP.pow, args: ['-1.375', '6'] },
  { name: 'pow(-1.375, -5)', op: 'pow', mpfrId: MPFR_OP.pow, args: ['-1.375', '-5'] },
  { name: 'pow(2, 0.5)', op: 'pow', mpfrId: MPFR_OP.pow, args: ['2', '0.5'] },
  { name: 'pow(3, 0.25)', op: 'pow', mpfrId: MPFR_OP.pow, args: ['3', '0.25'] },
  { name: 'pow(0.375, 2.25)', op: 'pow', mpfrId: MPFR_OP.pow, args: ['0.375', '2.25'] },
  { name: 'pow(0.375, -1.5)', op: 'pow', mpfrId: MPFR_OP.pow, args: ['0.375', '-1.5'] },
  { name: 'pow(1.0009765625, 10.5)', op: 'pow', mpfrId: MPFR_OP.pow, args: ['1.0009765625', '10.5'] },
  { name: 'pow(10, 2.5)', op: 'pow', mpfrId: MPFR_OP.pow, args: ['10', '2.5'] },
  { name: 'pow(7, -3)', op: 'pow', mpfrId: MPFR_OP.pow, args: ['7', '-3'] },
  { name: 'pow(1.25, 15)', op: 'pow', mpfrId: MPFR_OP.pow, args: ['1.25', '15'] },
  { name: 'pow(5.5, 0.125)', op: 'pow', mpfrId: MPFR_OP.pow, args: ['5.5', '0.125'] },
];

function fmaResidualCase(a, b, label) {
  const fa = Math.fround(a);
  const fb = Math.fround(b);
  const p = fa * fb;
  const hi = Math.fround(p);
  const lo = Math.fround(p - hi);
  return {
    op: 'fma111',
    rawArgs: [f32Bits(fa), f32Bits(fb), f32Bits(-hi)],
    expect: normZeroBits(f32Bits(lo)),
    name: label,
  };
}

const FMA_EDGE_CASES = [
  { op: 'fma111', rawArgs: [0x3f800001, 0x3f800001, 0xbf800002], expect: 0x28800000, name: 'fma111 (1+2^-23)^2 residual == 2^-46' },
  { op: 'fma111', rawArgs: [0x3f800801, 0x3f800801, 0xbf801003], expect: 0xb37fbffc, name: 'fma111 round-up negative residual' },
  { op: 'fma111', rawArgs: [0x3f800400, 0x3f7ff800, 0xbf800000], expect: 0xb2800000, name: 'fma111 (1+2^-13)(1-2^-13) - 1 == -2^-26' },
  { op: 'fma111', rawArgs: [f32Bits(1 + Math.pow(2, -23)), f32Bits(1 - Math.pow(2, -23)), f32Bits(-1)], expect: normZeroBits(f32Bits(-Math.pow(2, -46))), name: 'fma111 (1+2^-23)(1-2^-23) - 1 == -2^-46' },
  { op: 'fma111', rawArgs: [f32Bits(1 + Math.pow(2, -12)), f32Bits(1 - Math.pow(2, -12)), f32Bits(-1)], expect: normZeroBits(f32Bits(-Math.pow(2, -24))), name: 'fma111 (1+2^-12)(1-2^-12) - 1 == -2^-24' },
  { op: 'fma111', rawArgs: [f32Bits(1 + Math.pow(2, -11)), f32Bits(1 - Math.pow(2, -11)), f32Bits(-1)], expect: normZeroBits(f32Bits(-Math.pow(2, -22))), name: 'fma111 (1+2^-11)(1-2^-11) - 1 == -2^-22' },
  { op: 'fma111', rawArgs: [f32Bits(-(1 + Math.pow(2, -23))), f32Bits(1 + Math.pow(2, -23)), f32Bits(Math.fround((1 + Math.pow(2, -23)) * (1 + Math.pow(2, -23))))], expect: normZeroBits(f32Bits(-Math.pow(2, -46))), name: 'fma111 -(1+2^-23)^2 + fl == -2^-46' },
  fmaResidualCase(Math.PI, Math.E, 'fma111 pi*e - fl(pi*e) residual'),
  fmaResidualCase(1 / 3, 1 / 7, 'fma111 (1/3)*(1/7) residual'),
  fmaResidualCase(-Math.SQRT2, Math.LN2, 'fma111 -sqrt(2)*ln(2) residual'),
  fmaResidualCase(Math.sqrt(3), Math.sqrt(5), 'fma111 sqrt(3)*sqrt(5) residual'),
  fmaResidualCase(-1.3750001, -2.7182817, 'fma111 neg * neg residual'),
  fmaResidualCase(1.3750001, -2.7182817, 'fma111 pos * neg residual'),
  fmaResidualCase(123456.789, 0.00012345679, 'fma111 mixed scales residual'),
  fmaResidualCase(1e15, 1e-15, 'fma111 1e15 * 1e-15 residual'),
  fmaResidualCase(Math.pow(2, 50) * (1 + Math.pow(2, -23)), Math.pow(2, -50) * (1 + Math.pow(2, -23)), 'fma111 2^50 * 2^-50 scaled residual'),
  fmaResidualCase(Math.pow(2, -20) * (1 + Math.pow(2, -23)), Math.pow(2, -20) * (1 + Math.pow(2, -23)), 'fma111 2^-20 * 2^-20 small residual'),
  { op: 'fma111', rawArgs: [f32Bits(Math.pow(2, 30) * (1 + Math.pow(2, -13))), f32Bits(Math.pow(2, 30) * (1 - Math.pow(2, -13))), f32Bits(-Math.pow(2, 60))], expect: normZeroBits(f32Bits(-Math.pow(2, 34))), name: 'fma111 2^30*(1+2^-13)*2^30*(1-2^-13) - 2^60 == -2^34' },
  { op: 'fma111', rawArgs: [f32Bits(3.5), f32Bits(-2.25), f32Bits(10.0)], expect: normZeroBits(f32Bits(2.125)), name: 'fma111 3.5*(-2.25) + 10 == 2.125' },
  { op: 'fma111', rawArgs: [f32Bits(1.5), f32Bits(2.25), f32Bits(-3.375)], expect: 0, name: 'fma111 exact cancellation to 0' },
  { op: 'fma111', rawArgs: [f32Bits(0), f32Bits(Math.PI), f32Bits(2.5)], expect: normZeroBits(f32Bits(2.5)), name: 'fma111 0*pi + 2.5 == 2.5' },
  { op: 'fma111', rawArgs: [f32Bits(Math.PI), f32Bits(0), f32Bits(-2.5)], expect: normZeroBits(f32Bits(-2.5)), name: 'fma111 pi*0 + (-2.5) == -2.5' },
  { op: 'fma111', rawArgs: [f32Bits(1.375), f32Bits(2.625), f32Bits(0)], expect: normZeroBits(f32Bits(Math.fround(1.375 * 2.625))), name: 'fma111 a*b + 0 == fl(a*b)' },
  { op: 'fma111', rawArgs: [f32Bits(0), f32Bits(0), f32Bits(0)], expect: 0, name: 'fma111 0*0 + 0 == 0' },
];

const DEKKER_SPLIT_CASES = [
  1.0,
  1.0 + Math.pow(2, -23),
  1.0 + Math.pow(2, -12) + Math.pow(2, -23),
  Math.PI,
  -Math.E,
  1 / 3,
  -1 / 7,
  123456.789,
  0.00012345679,
  Math.pow(2, 50) * (1 + Math.pow(2, -23)),
  Math.pow(2, -50) * (1 + Math.pow(2, -23)),
  0.0,
].map(v => {
  const fv = Math.fround(v);
  return { rawArgs: [f32Bits(fv)], expect: refDekkerSplit(fv), value: fv, name: `dekkerSplit(${fv})` };
});

function twoSumCase(a, b, label) {
  const fa = Math.fround(a);
  const fb = Math.fround(b);
  return { op: 'twoSum', rawArgs: [f32Bits(fa), f32Bits(fb)], expect: refTwoSum(fa, fb), name: label };
}

function fastTwoSumCase(a, b, label) {
  const fa = Math.fround(a);
  const fb = Math.fround(b);
  return { op: 'fastTwoSum', rawArgs: [f32Bits(fa), f32Bits(fb)], expect: refFastTwoSum(fa, fb), name: label };
}

function twoProdCase(a, b, label) {
  const fa = Math.fround(a);
  const fb = Math.fround(b);
  return { op: 'twoProd', rawArgs: [f32Bits(fa), f32Bits(fb)], expect: refTwoProd(fa, fb), name: label };
}

const EFT_CASES = [
  // twoSum
  twoSumCase(1.0, Math.pow(2, -24), 'twoSum(1, 2^-24) preserves lost low bit'),
  twoSumCase(Math.pow(2, -24), 1.0, 'twoSum(2^-24, 1) reversed order'),
  twoSumCase(1.0, Math.pow(2, -23) + Math.pow(2, -24), 'twoSum(1, 3*2^-24) round-up negative error'),
  twoSumCase(1.0, 1e-20, 'twoSum(1, 1e-20) large exponent gap'),
  twoSumCase(1e-20, 1.0, 'twoSum(1e-20, 1) large gap reversed'),
  twoSumCase(Math.PI, Math.E, 'twoSum(pi, e) dense mantissas'),
  twoSumCase(Math.PI, -Math.E, 'twoSum(pi, -e) opposite signs'),
  twoSumCase(-1e10, 1e-5, 'twoSum(-1e10, 1e-5) negative large + small'),
  twoSumCase(1.0, -Math.fround(1.0 - Math.pow(2, -23)), 'twoSum Sterbenz cancellation'),
  twoSumCase(1.0, -1.0, 'twoSum(1, -1) exact zero'),
  twoSumCase(0.0, 3.25, 'twoSum(0, 3.25) zero lhs'),
  // fastTwoSum (|a| >= |b|)
  fastTwoSumCase(1.0, Math.pow(2, -24), 'fastTwoSum(1, 2^-24)'),
  fastTwoSumCase(1.0, Math.pow(2, -23) + Math.pow(2, -24), 'fastTwoSum(1, 3*2^-24) negative error'),
  fastTwoSumCase(1.0, 1e-20, 'fastTwoSum(1, 1e-20) large gap'),
  fastTwoSumCase(Math.PI, Math.E, 'fastTwoSum(pi, e)'),
  fastTwoSumCase(-Math.PI, Math.E, 'fastTwoSum(-pi, e)'),
  fastTwoSumCase(1.0, -1.0, 'fastTwoSum(1, -1) exact zero'),
  // twoProd
  twoProdCase(1.0 + Math.pow(2, -23), 1.0 + Math.pow(2, -23), 'twoProd (1+2^-23)^2 residual == 2^-46'),
  twoProdCase(1.0 + Math.pow(2, -12) + Math.pow(2, -23), 1.0 + Math.pow(2, -12) + Math.pow(2, -23), 'twoProd round-up negative residual'),
  twoProdCase(1.0 + Math.pow(2, -13), 1.0 - Math.pow(2, -13), 'twoProd (1+2^-13)(1-2^-13) residual == -2^-26'),
  twoProdCase(Math.PI, Math.E, 'twoProd(pi, e)'),
  twoProdCase(1 / 3, 1 / 7, 'twoProd(1/3, 1/7)'),
  twoProdCase(-Math.SQRT2, Math.LN2, 'twoProd(-sqrt(2), ln(2))'),
  twoProdCase(-1.3750001, -2.7182817, 'twoProd neg * neg'),
  twoProdCase(123456.789, 0.00012345679, 'twoProd mixed scales'),
  twoProdCase(1.5, 2.25, 'twoProd(1.5, 2.25) exact product'),
  twoProdCase(3.0, 0.0, 'twoProd(3, 0) zero'),
  twoProdCase(Math.pow(2, 50) * (1 + Math.pow(2, -23)), Math.pow(2, -50) * (1 + Math.pow(2, -23)), 'twoProd large * small scale'),
];

function commonArithCases(id) {
  return [
    { name: id + ' add -5+2', op: 'add', args: [-5, 2], expect: -3 },
    { name: id + ' add 7+(-7)', op: 'add', args: [7, -7], expect: 0 },
    { name: id + ' sub 1-4', op: 'sub', args: [1, 4], expect: -3 },
    { name: id + ' sub 5-5', op: 'sub', args: [5, 5], expect: 0 },
    { name: id + ' mul -2.5*3', op: 'mul', args: [-2.5, 3], expect: -7.5 },
    { name: id + ' mul -2*-3.5', op: 'mul', args: [-2, -3.5], expect: 7 },
    { name: id + ' mul 5*0', op: 'mul', args: [5, 0], expect: 0 },
    { name: id + ' div -9/4', op: 'div', args: [-9, 4], expect: -2.25 },
    { name: id + ' div 0/5', op: 'div', args: [0, 5], expect: 0 },
    { name: id + ' sign(-4)', op: 'sign', args: [-4], expect: -1, kind: 'i32' },
    { name: id + ' sign(0)', op: 'sign', args: [0], expect: 0, kind: 'i32' },
    { name: id + ' sign(4)', op: 'sign', args: [4], expect: 1, kind: 'i32' },
    { name: id + ' abs(-3)', op: 'abs', args: [-3], expect: 3 },
    { name: id + ' abs(3)', op: 'abs', args: [3], expect: 3 },
    { name: id + ' abs(0)', op: 'abs', args: [0], expect: 0 },
    { name: id + ' neg(-7)', op: 'neg', args: [-7], expect: 7 },
    { name: id + ' neg(7)', op: 'neg', args: [7], expect: -7 },
    { name: id + ' neg(0)', op: 'neg', args: [0], expect: 0 },
    { name: id + ' max(-2, 5)', op: 'max', args: [-2, 5], expect: 5 },
    { name: id + ' max(-8, -3)', op: 'max', args: [-8, -3], expect: -3 },
    { name: id + ' min(-2, 5)', op: 'min', args: [-2, 5], expect: -2 },
    { name: id + ' min(-8, -3)', op: 'min', args: [-8, -3], expect: -8 },
    { name: id + ' inv(4)', op: 'inv', args: [4], expect: 0.25 },
    { name: id + ' inv(-4)', op: 'inv', args: [-4], expect: -0.25 },
    { name: id + ' inv(0.125)', op: 'inv', args: [0.125], expect: 8 },
  ];
}

function commonMathCases(id) {
  return [
    { name: id + ' sqr(-3.5)', op: 'sqr', args: [-3.5], expect: 12.25 },
    { name: id + ' sqr(0)', op: 'sqr', args: [0], expect: 0 },
    { name: id + ' sqrt(0)', op: 'sqrt', args: [0], expect: 0 },
    { name: id + ' sqrt(1)', op: 'sqrt', args: [1], expect: 1 },
    { name: id + ' sqrt(2)', op: 'sqrt', args: [2], expect: Math.SQRT2 },
    { name: id + ' sqrt(0.25)', op: 'sqrt', args: [0.25], expect: 0.5 },
    { name: id + ' sqrt(100)', op: 'sqrt', args: [100], expect: 10 },
    { name: id + ' sin(0)', op: 'sin', args: [0], expect: 0 },
    { name: id + ' sin(1)', op: 'sin', args: [1], expect: Math.sin(1) },
    { name: id + ' sin(-1)', op: 'sin', args: [-1], expect: Math.sin(-1) },
    { name: id + ' sin(3)', op: 'sin', args: [3], expect: Math.sin(3) },
    { name: id + ' sin(100)', op: 'sin', args: [100], expect: Math.sin(100) },
    { name: id + ' cos(0)', op: 'cos', args: [0], expect: 1 },
    { name: id + ' cos(1)', op: 'cos', args: [1], expect: Math.cos(1) },
    { name: id + ' cos(-1)', op: 'cos', args: [-1], expect: Math.cos(-1) },
    { name: id + ' cos(3)', op: 'cos', args: [3], expect: Math.cos(3) },
    { name: id + ' cos(100)', op: 'cos', args: [100], expect: Math.cos(100) },
    { name: id + ' exp(0)', op: 'exp', args: [0], expect: 1 },
    { name: id + ' exp(1)', op: 'exp', args: [1], expect: Math.E },
    { name: id + ' exp(-1)', op: 'exp', args: [-1], expect: Math.exp(-1) },
    { name: id + ' exp(5)', op: 'exp', args: [5], expect: Math.exp(5) },
    { name: id + ' exp(-5)', op: 'exp', args: [-5], expect: Math.exp(-5) },
    { name: id + ' log(1)', op: 'log', args: [1], expect: 0 },
    { name: id + ' log(2)', op: 'log', args: [2], expect: Math.LN2 },
    { name: id + ' log(0.5)', op: 'log', args: [0.5], expect: -Math.LN2 },
    { name: id + ' log(10)', op: 'log', args: [10], expect: Math.LN10 },
    { name: id + ' pow(2, 0)', op: 'pow', args: [2, 0], expect: 1 },
    { name: id + ' pow(1, 3.5)', op: 'pow', args: [1, 3.5], expect: 1 },
    { name: id + ' pow(0, 3)', op: 'pow', args: [0, 3], expect: 0 },
    { name: id + ' pow(2, 0.5)', op: 'pow', args: [2, 0.5], expect: Math.SQRT2 },
    { name: id + ' pow(9, 0.5)', op: 'pow', args: [9, 0.5], expect: 3 },
    { name: id + ' pow(-1.5, 3)', op: 'pow', args: [-1.5, 3], expect: -3.375 },
    { name: id + ' pow(-2, 4)', op: 'pow', args: [-2, 4], expect: 16 },
    { name: id + ' pow(2, -3)', op: 'pow', args: [2, -3], expect: 0.125 },
    { name: id + ' pow(3, 4)', op: 'pow', args: [3, 4], expect: 81 },
    { name: id + ' pow(2.5, 1.5)', op: 'pow', args: [2.5, 1.5], expect: Math.pow(2.5, 1.5) },
  ];
}

// Passes 2..6: f32, f32x2, f32x3, f32x4, fixed (Pass 1 is fma init).
const TIER_PASSES = [
  {
    id: 'f32',
    kind: 'real',
    limbs: 1,
    minDigits: 6.2,
    places: 12,
    preludeLabel: 'wgslPrelude(1) Real math',
    lib: () => wgslPrelude(1),
    arith: [
      { name: 'f32 add11 1+2', op: 'add', args: [1, 2], expect: 3 },
      { name: 'f32 sub11 3-1', op: 'sub', args: [3, 1], expect: 2 },
      { name: 'f32 mul11 1.5*4', op: 'mul', args: [1.5, 4], expect: 6 },
      { name: 'f32 div11 1/4', op: 'div', args: [1, 4], expect: 0.25 },
      ...commonArithCases('f32'),
    ],
    math: commonMathCases('f32'),
    fmaEdges: FMA_EDGE_CASES,
    eftCases: [],
  },
  {
    id: 'f32x2',
    kind: 'real',
    limbs: 2,
    minDigits: 12.5,
    places: 20,
    preludeLabel: 'wgslPrelude(2) Real math',
    lib: () => wgslPrelude(2),
    arith: [
      { name: 'f32x2 add22', op: 'add', args: [1.5, 2.5], expect: 4 },
      { name: 'f32x2 sub22', op: 'sub', args: [3, 1], expect: 2 },
      { name: 'f32x2 mul22', op: 'mul', args: [1.5, 4], expect: 6 },
      { name: 'f32x2 div22', op: 'div', args: [1, 4], expect: 0.25 },
      ...commonArithCases('f32x2'),
    ],
    math: commonMathCases('f32x2'),
    fmaEdges: FMA_EDGE_CASES,
    eftCases: EFT_CASES,
  },
  {
    id: 'f32x3',
    kind: 'real',
    limbs: 3,
    minDigits: 19.5,
    places: 28,
    preludeLabel: 'wgslPrelude(3) Real math',
    lib: () => wgslPrelude(3),
    arith: [
      { name: 'f32x3 add33', op: 'add', args: [1.5, 2.5], expect: 4 },
      { name: 'f32x3 sub33', op: 'sub', args: [3, 1], expect: 2 },
      { name: 'f32x3 mul33', op: 'mul', args: [1.5, 4], expect: 6 },
      { name: 'f32x3 div33', op: 'div', args: [1, 4], expect: 0.25 },
      ...commonArithCases('f32x3'),
    ],
    math: commonMathCases('f32x3'),
    fmaEdges: FMA_EDGE_CASES,
    eftCases: EFT_CASES,
  },
  {
    id: 'f32x4',
    kind: 'real',
    limbs: 4,
    minDigits: 26.0,
    places: 36,
    preludeLabel: 'wgslPrelude(4) Real math',
    lib: () => wgslPrelude(4),
    arith: [
      { name: 'f32x4 add44', op: 'add', args: [1.5, 2.5], expect: 4 },
      { name: 'f32x4 sub44', op: 'sub', args: [3, 1], expect: 2 },
      { name: 'f32x4 mul44', op: 'mul', args: [1.5, 4], expect: 6 },
      { name: 'f32x4 div44', op: 'div', args: [1, 4], expect: 0.25 },
      ...commonArithCases('f32x4'),
    ],
    math: commonMathCases('f32x4'),
    fmaEdges: FMA_EDGE_CASES,
    eftCases: EFT_CASES,
  },
  {
    id: 'fixed',
    kind: 'fixed',
    limbs: 4,
    minDigits: 32.0,
    places: 46,
    preludeLabel: 'fixedPrelude(4) Real math',
    lib: () => fixedPrelude(4),
    arith: [
      { name: 'fixed add 1.5+2.5', op: 'add', args: [1.5, 2.5], expect: 4 },
      { name: 'fixed sub 3-1', op: 'sub', args: [3, 1], expect: 2 },
      { name: 'fixed mul 1.5*4', op: 'mul', args: [1.5, 4], expect: 6 },
      { name: 'fixed div 1/4', op: 'div', args: [1, 4], expect: 0.25 },
      { name: 'fixed drops a scale finer than the limb width', op: 'add', args: [1e20, 1e-20], expect: 1e20 },
      ...commonArithCases('fixed'),
    ],
    math: commonMathCases('fixed'),
    fmaEdges: [],
    eftCases: [],
  },
];

// High-precision multi-limb conversion to exact decimal string for MPFR comparison.
function divRoundEven(num, den) {
  if (den === 1n) return num;
  const q = num / den;
  const r = num % den;
  const twice = r << 1n;
  if (twice > den || (twice === den && (q & 1n) === 1n)) return q + 1n;
  return q;
}

function cmpPow10(S, shift, e) {
  const p2 = shift - e;
  if (e >= 0) {
    let lhs = S;
    let rhs = 5n ** BigInt(e);
    if (p2 >= 0) lhs <<= BigInt(p2);
    else rhs <<= BigInt(-p2);
    return lhs < rhs ? -1 : lhs > rhs ? 1 : 0;
  }
  let lhs = S * (5n ** BigInt(-e));
  if (p2 >= 0) {
    lhs <<= BigInt(p2);
    return lhs < 1n ? -1 : lhs > 1n ? 1 : 0;
  }
  const den = 1n << BigInt(-p2);
  return lhs < den ? -1 : lhs > den ? 1 : 0;
}

function floorLog10Bin(S, shift) {
  const approx = Math.floor((shift + S.toString(2).length - 1) * Math.LN2 * Math.LOG10E);
  let lo = approx - 2;
  let hi = approx + 2;
  while (cmpPow10(S, shift, hi) >= 0) hi++;
  while (cmpPow10(S, shift, lo) < 0) lo--;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (cmpPow10(S, shift, mid) >= 0) lo = mid;
    else hi = mid;
  }
  return lo;
}

function binToDecimal(sign, S, shift, places) {
  if (sign === 0 || S === 0n) return '0';
  let exp10 = floorLog10Bin(S, shift);
  const e = (places - 1) - exp10;
  const num = S * (5n ** BigInt(e >= 0 ? e : 0));
  const den5 = e < 0 ? (5n ** BigInt(-e)) : 1n;
  const p2 = shift + e;
  let q;
  if (p2 >= 0) q = divRoundEven(num << BigInt(p2), den5);
  else q = divRoundEven(num, den5 << BigInt(-p2));
  const limit = 10n ** BigInt(places);
  if (q >= limit) {
    q /= 10n;
    exp10++;
  }
  const qs = q.toString().padStart(places, '0');
  const frac = qs.slice(1).replace(/0+$/, '');
  const body = frac ? qs[0] + '.' + frac : qs[0];
  return (sign < 0 ? '-' : '') + body + 'e' + exp10;
}

function f32ExactParts(word) {
  const u = word >>> 0;
  const sign = (u >>> 31) ? -1 : 1;
  const exp = (u >>> 23) & 0xff;
  const frac = u & 0x7fffff;
  if (exp === 0 && frac === 0) return { sign: 0, mant: 0n, shift: 0 };
  if (exp === 255) return { sign: 0, mant: 0n, shift: 0, special: frac ? 'NaN' : (sign < 0 ? '-Infinity' : 'Infinity') };
  if (exp === 0) return { sign, mant: BigInt(frac), shift: -149 };
  return { sign, mant: BigInt(frac | 0x800000), shift: exp - 150 };
}

function expansionWordsToDecimal(words, offset, limbs, places) {
  let minShift = Infinity;
  const parts = [];
  for (let i = 0; i < limbs; i++) {
    const p = f32ExactParts(words[offset + i]);
    if (p.special) return p.special;
    if (p.sign !== 0) {
      parts.push(p);
      if (p.shift < minShift) minShift = p.shift;
    }
  }
  if (!parts.length) return '0';
  let acc = 0n;
  for (const p of parts) {
    const v = p.mant << BigInt(p.shift - minShift);
    acc += p.sign < 0 ? -v : v;
  }
  if (acc === 0n) return '0';
  const sign = acc < 0n ? -1 : 1;
  return binToDecimal(sign, acc < 0n ? -acc : acc, minShift, places);
}

function fixedWordsToDecimal(words, offset, limbs, places) {
  const sign = i32(words[offset]);
  if (sign === 0) return '0';
  const exp = i32(words[offset + 1]);
  let S = 0n;
  for (let i = limbs - 1; i >= 0; i--) {
    S = (S << 32n) + BigInt(words[offset + 2 + i] >>> 0);
  }
  return binToDecimal(sign, S, exp - limbs * 32, places);
}

// Pass 1: single page-wide WebGPU initialization + FMA capability probe.
let gpuPromise = null;
let initCalls = 0;
function getGpu() {
  if (!gpuPromise) {
    gpuPromise = (async () => {
      await yieldTick();
      if (typeof navigator === 'undefined' || !navigator.gpu) return null;
      const adapter = await navigator.gpu.requestAdapter();
      if (!adapter) return null;
      const device = await adapter.requestDevice();
      const lost = device.lost.then(info => {
        throw new Error('GPU device lost: ' + (info && info.message ? info.message : 'unknown'));
      });
      lost.catch(() => {});
      initCalls++;
      await Promise.race([initWebGPU(device), lost]);
      return device;
    })();
  }
  return gpuPromise;
}

/** Resolve the page-wide WebGPU device and probe FMA once; null when WebGPU is unavailable. */
export function initGpuTests() {
  return getGpu();
}

let oraclePromise = null;
function getOracle() {
  if (!oraclePromise) oraclePromise = loadMpfrOracle();
  return oraclePromise;
}

// Zora starts top-level async tests concurrently; serialize all 6 passes so
// only one shader module compiles and executes on the GPU at a time.
let passQueue = Promise.resolve();
function enqueuePass(fn) {
  const next = passQueue.then(fn, fn);
  passQueue = next.catch(() => {});
  return next;
}

async function createPipeline(device, module, entryPoint) {
  const desc = { layout: 'auto', compute: { module, entryPoint } };
  if (typeof device.createComputePipelineAsync === 'function') {
    return device.createComputePipelineAsync(desc);
  }
  return device.createComputePipeline(desc);
}

function effectiveKind(tier) {
  return tier.kind === 'real' && tier.limbs >= 2 && !hasFloatExpansion() ? 'fixed' : tier.kind;
}

function tierStride(tier) {
  return effectiveKind(tier) === 'fixed' ? tier.limbs + 3 : tier.limbs;
}

// Separate entry points keep Tint's SingleEntryPoint pruning intact so DXC
// never inlines and unrolls sin + cos + exp + log + pow into one huge kernel.
function buildTierWgsl(tier) {
  const libCode = tier.lib();
  const kind = effectiveKind(tier);
  const zeroVal = kind === 'fixed' ? 'fixedZero()' : 'fromF32(0.0)';
  let storeBody;
  if (kind === 'fixed') {
    storeBody = [
      `  outw[base] = bitcast<u32>(toF32(v));`,
      `  outw[base + 1u] = bitcast<u32>(v.sign);`,
      `  outw[base + 2u] = bitcast<u32>(v.exp);`,
      `  for (var l = 0u; l < ${tier.limbs}u; l++) { outw[base + 3u + l] = v.d[l]; }`,
    ].join('\n');
  } else if (tier.limbs === 1) {
    storeBody = `  outw[base] = bitcast<u32>(v.v);`;
  } else {
    storeBody = `  for (var l = 0u; l < ${tier.limbs}u; l++) { outw[base + l] = bitcast<u32>(v.v[l]); }`;
  }
  const fmaGuard = kind === 'real'
    ? `\n  if (code == 11u) { outw[base] = bitcast<u32>(fma111(bitcast<f32>(inw[off + 1u]), bitcast<f32>(inw[off + 2u]), bitcast<f32>(inw[off + 3u]))); return; }`
    : '';
  const eftGuard = kind === 'real' && tier.limbs >= 2
    ? [
        `\n  if (code == 12u) { let r = twoSum(bitcast<f32>(inw[off + 1u]), bitcast<f32>(inw[off + 2u])); outw[base] = bitcast<u32>(r[0]); outw[base + 1u] = bitcast<u32>(r[1]); return; }`,
        `\n  if (code == 13u) { let r = fastTwoSum(bitcast<f32>(inw[off + 1u]), bitcast<f32>(inw[off + 2u])); outw[base] = bitcast<u32>(r[0]); outw[base + 1u] = bitcast<u32>(r[1]); return; }`,
        `\n  if (code == 14u) { let r = twoProd(bitcast<f32>(inw[off + 1u]), bitcast<f32>(inw[off + 2u])); outw[base] = bitcast<u32>(r[0]); outw[base + 1u] = bitcast<u32>(r[1]); return; }`,
      ].join('')
    : '';

  return `${libCode}
@group(0) @binding(0) var<storage, read> inw: array<u32>;
@group(0) @binding(1) var<storage, read_write> outw: array<u32>;

fn storeResult(base: u32, v: Real) {
${storeBody}
}

@compute @workgroup_size(1)
fn ep_arith(@builtin(global_invocation_id) gid: vec3u) {
  let off = gid.x * 4u;
  let hdr = inw[off];
  let base = hdr & 0xfffffu;
  let code = hdr >> 20u;${fmaGuard}${eftGuard}
  let a = fromF32(bitcast<f32>(inw[off + 1u]));
  let b = fromF32(bitcast<f32>(inw[off + 2u]));
  if (code == 10u) { outw[base] = bitcast<u32>(sign(a)); return; }
  var v: Real = ${zeroVal};
  switch (code) {
    case 0u: { v = add(a, b); }
    case 1u: { v = sub(a, b); }
    case 2u: { v = mul(a, b); }
    case 3u: { v = div(a, b); }
    case 4u: { v = abs(a); }
    case 5u: { v = neg(a); }
    case 6u: { v = max(a, b); }
    case 7u: { v = min(a, b); }
    case 8u: { v = inv(a); }
    case 9u: { v = sqr(a); }
    default: {}
  }
  storeResult(base, v);
}

@compute @workgroup_size(1)
fn ep_sqrt(@builtin(global_invocation_id) gid: vec3u) {
  let off = gid.x * 4u;
  storeResult(inw[off] & 0xfffffu, sqrt(fromF32(bitcast<f32>(inw[off + 1u]))));
}

@compute @workgroup_size(1)
fn ep_sin(@builtin(global_invocation_id) gid: vec3u) {
  let off = gid.x * 4u;
  storeResult(inw[off] & 0xfffffu, sin(fromF32(bitcast<f32>(inw[off + 1u]))));
}

@compute @workgroup_size(1)
fn ep_cos(@builtin(global_invocation_id) gid: vec3u) {
  let off = gid.x * 4u;
  storeResult(inw[off] & 0xfffffu, cos(fromF32(bitcast<f32>(inw[off + 1u]))));
}

@compute @workgroup_size(1)
fn ep_exp(@builtin(global_invocation_id) gid: vec3u) {
  let off = gid.x * 4u;
  storeResult(inw[off] & 0xfffffu, exp(fromF32(bitcast<f32>(inw[off + 1u]))));
}

@compute @workgroup_size(1)
fn ep_log(@builtin(global_invocation_id) gid: vec3u) {
  let off = gid.x * 4u;
  storeResult(inw[off] & 0xfffffu, log(fromF32(bitcast<f32>(inw[off + 1u]))));
}

@compute @workgroup_size(1)
fn ep_pow(@builtin(global_invocation_id) gid: vec3u) {
  let off = gid.x * 4u;
  let a = fromF32(bitcast<f32>(inw[off + 1u]));
  let b = fromF32(bitcast<f32>(inw[off + 2u]));
  storeResult(inw[off] & 0xfffffu, pow(a, b));
}
`;
}

async function executeTierPass(device, tier) {
  const lost = device.lost.then(info => {
    throw new Error('GPU device lost: ' + (info && info.message ? info.message : 'unknown'));
  });
  lost.catch(() => {});

  const stride = tierStride(tier);
  const groups = new Map(ENTRY_POINTS.map(ep => [ep, []]));
  const callIndex = new Map();
  let nextOutWord = 0;

  function addCall(c) {
    const ep = entryForOp(c.op);
    const code = ARITH_CODE[c.op] !== undefined ? ARITH_CODE[c.op] : 0;
    const aBits = c.rawArgs ? (c.rawArgs[0] >>> 0) : f32Bits(Number(c.args[0]));
    const bBits = c.rawArgs ? ((c.rawArgs[1] || 0) >>> 0) : (c.args.length > 1 ? f32Bits(Number(c.args[1])) : 0);
    const cBits = c.rawArgs ? ((c.rawArgs[2] || 0) >>> 0) : (c.args.length > 2 ? f32Bits(Number(c.args[2])) : 0);
    const key = `${ep}|${code}|${aBits}|${bBits}|${cBits}`;
    let outBase = callIndex.get(key);
    if (outBase === undefined) {
      outBase = nextOutWord;
      nextOutWord += stride;
      callIndex.set(key, outBase);
      groups.get(ep).push({ outBase, code, aBits, bBits, cBits });
    }
    return outBase;
  }

  const kind = effectiveKind(tier);
  const handles = {
    fmaEdges: kind === 'real' ? tier.fmaEdges.map(addCall) : [],
    eftCases: kind === 'real' ? tier.eftCases.map(addCall) : [],
    arith: tier.arith.map(addCall),
    math: tier.math.map(addCall),
    prelude: PRELUDE_OPS.map(addCall),
    mpfr: MPFR_MATH_OPS.map(addCall),
  };

  await yieldTick();
  const module = device.createShaderModule({ code: buildTierWgsl(tier) });
  if (typeof module.getCompilationInfo === 'function') {
    const info = await Promise.race([module.getCompilationInfo(), lost]);
    const errors = info.messages.filter(m => m.type === 'error');
    if (errors.length) {
      throw new Error(`[${tier.id}] ` + errors.map(e => e.lineNum + ':' + e.message).join('\n'));
    }
  }

  // Compile entry points one by one so Dawn never spawns concurrent DXC threads.
  const active = [];
  for (const ep of ENTRY_POINTS) {
    const records = groups.get(ep);
    if (!records.length) continue;
    await yieldTick();
    const pipeline = await Promise.race([createPipeline(device, module, ep), lost]);
    active.push({ ep, records, pipeline });
  }

  const alignBytes = Math.max(16, (device.limits && device.limits.minStorageBufferOffsetAlignment) || 256);
  const alignRecords = Math.ceil(alignBytes / 16);
  let totalRecords = 0;
  for (const item of active) {
    item.recordStart = totalRecords;
    item.recordSpan = Math.ceil(item.records.length / alignRecords) * alignRecords;
    totalRecords += item.recordSpan;
  }

  const packedIn = new Uint32Array(Math.max(4, totalRecords * 4));
  for (const item of active) {
    const baseWord = item.recordStart * 4;
    for (let i = 0; i < item.records.length; i++) {
      const rec = item.records[i];
      const o = baseWord + i * 4;
      packedIn[o] = (rec.outBase & 0xfffff) | ((rec.code & 0xfff) << 20);
      packedIn[o + 1] = rec.aBits;
      packedIn[o + 2] = rec.bBits;
      packedIn[o + 3] = rec.cBits;
    }
  }

  const outBytes = Math.max(4, nextOutWord) * 4;
  let inBuf = null;
  let outBuf = null;
  let readBuf = null;
  try {
    inBuf = device.createBuffer({
      size: packedIn.byteLength,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    outBuf = device.createBuffer({
      size: outBytes,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC,
    });
    readBuf = device.createBuffer({
      size: outBytes,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
    });
    device.queue.writeBuffer(inBuf, 0, packedIn);

    const enc = device.createCommandEncoder();
    const pass = enc.beginComputePass();
    for (const item of active) {
      const bind = device.createBindGroup({
        layout: item.pipeline.getBindGroupLayout(0),
        entries: [
          {
            binding: 0,
            resource: {
              buffer: inBuf,
              offset: item.recordStart * 16,
              size: item.records.length * 16,
            },
          },
          { binding: 1, resource: { buffer: outBuf } },
        ],
      });
      pass.setPipeline(item.pipeline);
      pass.setBindGroup(0, bind);
      pass.dispatchWorkgroups(item.records.length);
    }
    pass.end();
    enc.copyBufferToBuffer(outBuf, 0, readBuf, 0, outBytes);
    device.queue.submit([enc.finish()]);

    await Promise.race([readBuf.mapAsync(GPUMapMode.READ), lost]);
    const words = new Uint32Array(readBuf.getMappedRange().slice(0));
    readBuf.unmap();
    return { words, handles };
  } finally {
    if (inBuf) inBuf.destroy();
    if (outBuf) outBuf.destroy();
    if (readBuf) readBuf.destroy();
  }
}

function assertCase(t, c, got) {
  const ok = c.kind === 'i32' ? got === c.expect : near(got, c.expect);
  if (ok) t.ok(true, c.name);
  else t.equal(`got ${got}`, `expected ${c.expect}`, c.name);
}

const TWO_PROD_SELF_CASES = [
  { rawArgs: [0x3f800001], expect: [0x3f800002, 0x28800000], name: 'twoProd(x, x) same-SSA (1+2^-23)^2' },
  { rawArgs: [0x3f800801], expect: [0x3f801003, 0xb37fbffc], name: 'twoProd(x, x) same-SSA (1+2^-12+2^-23)^2' },
  { rawArgs: [f32Bits(Math.PI)], expect: refTwoProd(Math.PI, Math.PI), name: 'twoProd(x, x) same-SSA fl(pi)^2' },
  { rawArgs: [f32Bits(1 / 3)], expect: refTwoProd(1 / 3, 1 / 3), name: 'twoProd(x, x) same-SSA fl(1/3)^2' },
];

const MUL22_SELF_CASES = [
  { rawArgs: [0x3f800001], expect: [0x3f800002, 0x28800000], name: 'mul22(vx, vx) same-SSA (1+2^-23)^2' },
  { rawArgs: [0x3f800801], expect: [0x3f801003, 0xb37fbffc], name: 'mul22(vx, vx) same-SSA (1+2^-12+2^-23)^2' },
];

const MUL22_SCALE_CASES = [
  { rawArgs: [0x3fe48000], expect: [0x3e36cccd, 0xb14ccccd], name: 'mul22(constScale, 1.78515625)' },
];

async function runFmaBackendCheck(t, device, useHwFma, guard) {
  const tag = `${useHwFma ? 'hw_fma' : 'sw_fma'}:${guard}`;
  const twoProdCases = EFT_CASES.filter(c => c.op === 'twoProd');
  const splitCases = useHwFma ? [] : DEKKER_SPLIT_CASES;
  const total = FMA_EDGE_CASES.length + twoProdCases.length + TWO_PROD_SELF_CASES.length
    + MUL22_SELF_CASES.length + MUL22_SCALE_CASES.length + splitCases.length;

  const packedIn = new Uint32Array(total * 4);
  let idx = 0;
  for (const c of FMA_EDGE_CASES) {
    const o = idx * 4;
    packedIn[o] = (idx * 2) | (0 << 20);
    packedIn[o + 1] = c.rawArgs[0] >>> 0;
    packedIn[o + 2] = c.rawArgs[1] >>> 0;
    packedIn[o + 3] = c.rawArgs[2] >>> 0;
    idx++;
  }
  for (const c of twoProdCases) {
    const o = idx * 4;
    packedIn[o] = (idx * 2) | (1 << 20);
    packedIn[o + 1] = c.rawArgs[0] >>> 0;
    packedIn[o + 2] = c.rawArgs[1] >>> 0;
    packedIn[o + 3] = 0;
    idx++;
  }
  for (const c of TWO_PROD_SELF_CASES) {
    const o = idx * 4;
    packedIn[o] = (idx * 2) | (3 << 20);
    packedIn[o + 1] = c.rawArgs[0] >>> 0;
    packedIn[o + 2] = 0;
    packedIn[o + 3] = 0;
    idx++;
  }
  for (const c of MUL22_SELF_CASES) {
    const o = idx * 4;
    packedIn[o] = (idx * 2) | (4 << 20);
    packedIn[o + 1] = c.rawArgs[0] >>> 0;
    packedIn[o + 2] = 0;
    packedIn[o + 3] = 0;
    idx++;
  }
  for (const c of MUL22_SCALE_CASES) {
    const o = idx * 4;
    packedIn[o] = (idx * 2) | (5 << 20);
    packedIn[o + 1] = c.rawArgs[0] >>> 0;
    packedIn[o + 2] = 0;
    packedIn[o + 3] = 0;
    idx++;
  }
  for (const c of splitCases) {
    const o = idx * 4;
    packedIn[o] = (idx * 2) | (2 << 20);
    packedIn[o + 1] = c.rawArgs[0] >>> 0;
    packedIn[o + 2] = 0;
    packedIn[o + 3] = 0;
    idx++;
  }

  const splitBranch = useHwFma
    ? ''
    : `\n  if (code == 2u) { let r = dekkerSplit(bitcast<f32>(inw[off + 1u])); outw[base] = bitcast<u32>(r[0]); outw[base + 1u] = bitcast<u32>(r[1]); return; }`;
  const code = `${wgslPrelude(2, { fma: useHwFma, guard })}
@group(0) @binding(0) var<storage, read> inw: array<u32>;
@group(0) @binding(1) var<storage, read_write> outw: array<u32>;

@compute @workgroup_size(1)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  let off = gid.x * 4u;
  let hdr = inw[off];
  let base = hdr & 0xfffffu;
  let code = hdr >> 20u;
  if (code == 0u) {
    outw[base] = bitcast<u32>(fma111(bitcast<f32>(inw[off + 1u]), bitcast<f32>(inw[off + 2u]), bitcast<f32>(inw[off + 3u])));
    return;
  }
  if (code == 1u) {
    let r = twoProd(bitcast<f32>(inw[off + 1u]), bitcast<f32>(inw[off + 2u]));
    outw[base] = bitcast<u32>(r[0]);
    outw[base + 1u] = bitcast<u32>(r[1]);
    return;
  }
  if (code == 3u) {
    let x = bitcast<f32>(inw[off + 1u]);
    let r = twoProd(x, x);
    outw[base] = bitcast<u32>(r[0]);
    outw[base + 1u] = bitcast<u32>(r[1]);
    return;
  }
  if (code == 4u) {
    let x = bitcast<f32>(inw[off + 1u]);
    let vx = vec2f(x, 0.0);
    let r = mul22(vx, vx);
    outw[base] = bitcast<u32>(r[0]);
    outw[base + 1u] = bitcast<u32>(r[1]);
    return;
  }
  if (code == 5u) {
    let scale = vec2f(0.1, -1.4901161193847656e-9);
    let r = mul22(scale, vec2f(bitcast<f32>(inw[off + 1u]), 0.0));
    outw[base] = bitcast<u32>(r[0]);
    outw[base + 1u] = bitcast<u32>(r[1]);
    return;
  }${splitBranch}
}`;

  const lost = device.lost.then(info => {
    throw new Error(`GPU device lost: ${info.message || info.reason}`);
  });
  const module = device.createShaderModule({ code });
  if (typeof module.getCompilationInfo === 'function') {
    const info = await Promise.race([module.getCompilationInfo(), lost]);
    const errors = info.messages.filter(m => m.type === 'error');
    if (errors.length) {
      throw new Error(`[${tag}] ` + errors.map(e => e.lineNum + ':' + e.message).join('\n'));
    }
  }
  const pipeline = await Promise.race([createPipeline(device, module, 'main'), lost]);
  const outBytes = total * 2 * 4;
  let inBuf = null;
  let outBuf = null;
  let readBuf = null;
  let words;
  try {
    inBuf = device.createBuffer({ size: packedIn.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    outBuf = device.createBuffer({ size: outBytes, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
    readBuf = device.createBuffer({ size: outBytes, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
    device.queue.writeBuffer(inBuf, 0, packedIn);
    const bind = device.createBindGroup({
      layout: pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: inBuf } },
        { binding: 1, resource: { buffer: outBuf } },
      ],
    });
    const enc = device.createCommandEncoder();
    const pass = enc.beginComputePass();
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, bind);
    pass.dispatchWorkgroups(total);
    pass.end();
    enc.copyBufferToBuffer(outBuf, 0, readBuf, 0, outBytes);
    device.queue.submit([enc.finish()]);
    await Promise.race([readBuf.mapAsync(GPUMapMode.READ), lost]);
    words = new Uint32Array(readBuf.getMappedRange().slice(0));
    readBuf.unmap();
  } finally {
    if (inBuf) inBuf.destroy();
    if (outBuf) outBuf.destroy();
    if (readBuf) readBuf.destroy();
  }

  let outIdx = 0;
  for (const edge of FMA_EDGE_CASES) {
    const got = normZeroBits(words[outIdx * 2]);
    const label = `${tag} ${edge.name}`;
    if (got === edge.expect) t.ok(true, label);
    else t.equal(hex32(got), hex32(edge.expect), label);
    outIdx++;
  }
  for (const c of twoProdCases) {
    const gotHi = normZeroBits(words[outIdx * 2]);
    const gotLo = normZeroBits(words[outIdx * 2 + 1]);
    const [expHi, expLo] = c.expect;
    const label = `${tag} ${c.name}`;
    if (gotHi === expHi && gotLo === expLo) t.ok(true, label);
    else t.equal(`(${hex32(gotHi)}, ${hex32(gotLo)})`, `(${hex32(expHi)}, ${hex32(expLo)})`, label);
    outIdx++;
  }
  for (const c of [...TWO_PROD_SELF_CASES, ...MUL22_SELF_CASES, ...MUL22_SCALE_CASES]) {
    const gotHi = normZeroBits(words[outIdx * 2]);
    const gotLo = normZeroBits(words[outIdx * 2 + 1]);
    const [expHi, expLo] = c.expect;
    const label = `${tag} ${c.name}`;
    if (gotHi === expHi && gotLo === expLo) t.ok(true, label);
    else t.equal(`(${hex32(gotHi)}, ${hex32(gotLo)})`, `(${hex32(expHi)}, ${hex32(expLo)})`, label);
    outIdx++;
  }
  for (const c of splitCases) {
    const gotHi = normZeroBits(words[outIdx * 2]);
    const gotLo = normZeroBits(words[outIdx * 2 + 1]);
    const [expHi, expLo] = c.expect;
    const recon = f32(gotHi) + f32(gotLo);
    const label = `${tag} ${c.name}`;
    if (gotHi === expHi && gotLo === expLo && recon === c.value) t.ok(true, label);
    else t.equal(`(${hex32(gotHi)}, ${hex32(gotLo)}, sum=${recon})`, `(${hex32(expHi)}, ${hex32(expLo)}, sum=${c.value})`, label);
    outIdx++;
  }
}

async function runFmaInitPass(t, device) {
  t.equal(initCalls, 1, 'initWebGPU probe runs once per page');
  t.equal(typeof hasHardwareFma(), 'boolean', 'hasHardwareFma() returns boolean');
  t.equal(typeof hasFloatExpansion(), 'boolean', 'hasFloatExpansion() returns boolean');
  t.equal(fmaMode(), hasHardwareFma() ? 'hw_fma' : 'sw_fma', 'page reports ' + fmaMode());

  for (const limbs of [1, 2, 3, 4]) {
    const sw = wgslPrelude(limbs, { fma: false });
    t.equal(/\bfma\s*\(/.test(sw), false, `wgslPrelude(${limbs}, { fma: false }) emits no hardware fma()`);
    const hw = wgslPrelude(limbs, { fma: true });
    t.equal(/\bfma\s*\(/.test(hw), true, `wgslPrelude(${limbs}, { fma: true }) uses hardware fma()`);
  }
  t.ok(wgslPrelude(2, { guard: GUARD_SELECT }).includes('select(s, -s, s == 0.0)'), 'guard: select emits select_zero');
  t.ok(wgslPrelude(2, { guard: GUARD_BITCAST_XOR }).includes('u ^ 0x80000000u'), 'guard: bitcast_xor emits xor guard');
  t.equal(wgslPrelude(5), fixedPrelude(5), 'wgslPrelude(5) delegates to fixedPrelude(5)');

  // Always exercise both guards on software FMA (dekkerSplit + software twoProd + software fma111).
  await runFmaBackendCheck(t, device, false, GUARD_SELECT);
  await runFmaBackendCheck(t, device, false, GUARD_BITCAST_XOR);
  // Also exercise both guards on hardware FMA when the GPU supports single-rounded fma().
  if (hasHardwareFma()) {
    await runFmaBackendCheck(t, device, true, GUARD_SELECT);
    await runFmaBackendCheck(t, device, true, GUARD_BITCAST_XOR);
  }
}

async function runTierSuite(t, device, tier) {
  let mpfr;
  let res;
  try {
    [mpfr, res] = await Promise.all([getOracle(), executeTierPass(device, tier)]);
  } catch (err) {
    const msg = String(err && err.message ? err.message : err);
    for (const c of tier.fmaEdges) t.equal(msg, 'shader compiles and runs', `${tier.id} ${c.name}`);
    for (const c of tier.eftCases) t.equal(msg, 'shader compiles and runs', `${tier.id} ${c.name}`);
    for (const c of tier.arith) t.equal(msg, 'shader compiles and runs', c.name);
    for (const c of tier.math) t.equal(msg, 'shader compiles and runs', c.name);
    t.equal(msg, 'shader compiles and runs', tier.preludeLabel);
    for (const op of MPFR_MATH_OPS) t.equal(msg, 'shader compiles and runs', `${tier.id} MPFR ${op.name}`);
    return;
  }

  const { words, handles } = res;
  const kind = effectiveKind(tier);

  for (let i = 0; i < handles.fmaEdges.length; i++) {
    const edge = tier.fmaEdges[i];
    const got = normZeroBits(words[handles.fmaEdges[i]]);
    const label = `${tier.id} ${edge.name}`;
    if (got === edge.expect) t.ok(true, label);
    else t.equal(hex32(got), hex32(edge.expect), label);
  }
  for (let i = 0; i < handles.eftCases.length; i++) {
    const c = tier.eftCases[i];
    const base = handles.eftCases[i];
    const gotHi = normZeroBits(words[base]);
    const gotLo = normZeroBits(words[base + 1]);
    const [expHi, expLo] = c.expect;
    const label = `${tier.id} ${c.name}`;
    if (gotHi === expHi && gotLo === expLo) {
      t.ok(true, label);
    } else {
      t.equal(`(${hex32(gotHi)}, ${hex32(gotLo)})`, `(${hex32(expHi)}, ${hex32(expLo)})`, label);
    }
  }
  for (let i = 0; i < tier.arith.length; i++) {
    const c = tier.arith[i];
    const w = words[handles.arith[i]];
    assertCase(t, c, c.kind === 'i32' ? i32(w) : f32(w));
  }
  for (let i = 0; i < tier.math.length; i++) {
    const c = tier.math[i];
    assertCase(t, c, f32(words[handles.math[i]]));
  }

  const pv = handles.prelude.map(base => f32(words[base]));
  const preludeGot = Math.abs(pv[0] + pv[1] + (pv[2] - pv[3]) + pv[4] + pv[5] + pv[6]) + pv[7] + pv[8] + pv[9];
  assertCase(t, { name: tier.preludeLabel, expect: PRELUDE_EXPECT }, preludeGot);

  for (let i = 0; i < MPFR_MATH_OPS.length; i++) {
    const op = MPFR_MATH_OPS[i];
    const base = handles.mpfr[i];
    const gotStr = kind === 'fixed'
      ? fixedWordsToDecimal(words, base + 1, tier.limbs, tier.places)
      : expansionWordsToDecimal(words, base, tier.limbs, tier.places);
    const chk = mpfr.check(op.mpfrId, op.args, gotStr, Math.max(tier.places, 48));
    const label = `${tier.id} MPFR ${op.name}`;
    if (chk.accDigits >= tier.minDigits) {
      t.ok(true, `${label} (${chk.accDigits.toFixed(2)}d)`);
    } else {
      t.equal(`${gotStr} (${chk.accDigits.toFixed(2)}d)`, `${chk.ref} (>=${tier.minDigits}d)`, label);
    }
  }
}

// 6 sequential GPU passes: 1) fma init, 2) f32, 3) f32x2, 4) f32x3, 5) f32x4, 6) fixed.
const WGSL_PASSES = [
  { name: 'WGSL pass 1/6: fma init', run: (t, device) => runFmaInitPass(t, device) },
  ...TIER_PASSES.map((tier, idx) => ({
    name: `WGSL pass ${idx + 2}/6: ${tier.id}`,
    run: (t, device) => runTierSuite(t, device, tier),
  })),
];

// Only registered when this module is loaded, i.e. by test/unit.html. The Node
// runner (test/unit.js) never imports it, so CI stays CPU-only.
const gpuAvailable = typeof navigator !== 'undefined' && Boolean(navigator.gpu);

for (const pass of WGSL_PASSES) {
  if (!gpuAvailable) {
    test.skip(pass.name, () => {});
    continue;
  }
  test(pass.name, t => enqueuePass(async () => {
    const device = await getGpu();
    if (!device) return t.ok(true, 'WebGPU adapter unavailable');
    await pass.run(t, device);
  }));
}
