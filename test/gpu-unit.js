import { fixedPrelude } from '../src/webgpu/fixed.js';
import { initWebGPU, hasHardwareFma, wgslPrelude } from '../src/webgpu/jampary.js';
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
  { name: 'div(1, 7)', op: 'div', mpfrId: MPFR_OP.div, args: ['1', '7'] },
  { name: 'inv(7)', op: 'inv', mpfrId: MPFR_OP.inv, args: ['7'] },
  { name: 'sqr(-1.375)', op: 'sqr', mpfrId: MPFR_OP.sqr, args: ['-1.375'] },
  { name: 'sqrt(2.25)', op: 'sqrt', mpfrId: MPFR_OP.sqrt, args: ['2.25'] },
  { name: 'sqrt(3)', op: 'sqrt', mpfrId: MPFR_OP.sqrt, args: ['3'] },
  { name: 'sin(1.25)', op: 'sin', mpfrId: MPFR_OP.sin, args: ['1.25'] },
  { name: 'sin(-4.125)', op: 'sin', mpfrId: MPFR_OP.sin, args: ['-4.125'] },
  { name: 'cos(1.25)', op: 'cos', mpfrId: MPFR_OP.cos, args: ['1.25'] },
  { name: 'cos(22.75)', op: 'cos', mpfrId: MPFR_OP.cos, args: ['22.75'] },
  { name: 'exp(0.625)', op: 'exp', mpfrId: MPFR_OP.exp, args: ['0.625'] },
  { name: 'exp(-1.75)', op: 'exp', mpfrId: MPFR_OP.exp, args: ['-1.75'] },
  { name: 'log(0.375)', op: 'log', mpfrId: MPFR_OP.log, args: ['0.375'] },
  { name: 'log(5.75)', op: 'log', mpfrId: MPFR_OP.log, args: ['5.75'] },
  { name: 'pow(2.5, 1.375)', op: 'pow', mpfrId: MPFR_OP.pow, args: ['2.5', '1.375'] },
  { name: 'pow(2.5, -0.75)', op: 'pow', mpfrId: MPFR_OP.pow, args: ['2.5', '-0.75'] },
  { name: 'pow(-1.375, 7)', op: 'pow', mpfrId: MPFR_OP.pow, args: ['-1.375', '7'] },
];

const FMA_EDGE_CASES = [
  { op: 'fma111', rawArgs: [0x3f800001, 0x3f800001, 0xbf800002], expect: 0x28800000, name: 'fma111 (1+2^-23)^2 residual == 2^-46' },
  { op: 'fma111', rawArgs: [0x3f800801, 0x3f800801, 0xbf801003], expect: 0xb37fbffc, name: 'fma111 round-up negative residual' },
  { op: 'fma111', rawArgs: [0x3f800400, 0x3f7ff800, 0xbf800000], expect: 0xb2800000, name: 'fma111 (1+2^-13)(1-2^-13) - 1 == -2^-26' },
];

function commonArithCases(id) {
  return [
    { name: id + ' sign(-4)', op: 'sign', args: [-4], expect: -1, kind: 'i32' },
    { name: id + ' sign(0)', op: 'sign', args: [0], expect: 0, kind: 'i32' },
    { name: id + ' sign(4)', op: 'sign', args: [4], expect: 1, kind: 'i32' },
    { name: id + ' abs(-3)', op: 'abs', args: [-3], expect: 3 },
    { name: id + ' neg(-7)', op: 'neg', args: [-7], expect: 7 },
    { name: id + ' max(-2, 5)', op: 'max', args: [-2, 5], expect: 5 },
    { name: id + ' min(-2, 5)', op: 'min', args: [-2, 5], expect: -2 },
    { name: id + ' inv(4)', op: 'inv', args: [4], expect: 0.25 },
  ];
}

function commonMathCases(id) {
  return [
    { name: id + ' sqr(-3.5)', op: 'sqr', args: [-3.5], expect: 12.25 },
    { name: id + ' sqrt(2)', op: 'sqrt', args: [2], expect: Math.SQRT2 },
    { name: id + ' sin(1)', op: 'sin', args: [1], expect: Math.sin(1) },
    { name: id + ' cos(1)', op: 'cos', args: [1], expect: Math.cos(1) },
    { name: id + ' exp(1)', op: 'exp', args: [1], expect: Math.E },
    { name: id + ' log(2)', op: 'log', args: [2], expect: Math.LN2 },
    { name: id + ' pow(2, 0.5)', op: 'pow', args: [2, 0.5], expect: Math.SQRT2 },
    { name: id + ' pow(-1.5, 3)', op: 'pow', args: [-1.5, 3], expect: -3.375 },
    { name: id + ' pow(2, -3)', op: 'pow', args: [2, -3], expect: 0.125 },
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
    fmaEdges: [],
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
    fmaEdges: [],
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
    fmaEdges: [],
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

function tierStride(tier) {
  return tier.kind === 'fixed' ? tier.limbs + 3 : tier.limbs;
}

// Separate entry points keep Tint's SingleEntryPoint pruning intact so DXC
// never inlines and unrolls sin + cos + exp + log + pow into one huge kernel.
function buildTierWgsl(tier) {
  const libCode = tier.lib();
  const zeroVal = tier.kind === 'fixed' ? 'fixedZero()' : 'fromF32(0.0)';
  let storeBody;
  if (tier.kind === 'fixed') {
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
  const fmaGuard = tier.kind === 'real'
    ? `\n  if (code == 11u) { outw[base] = bitcast<u32>(fma111(bitcast<f32>(inw[off + 1u]), bitcast<f32>(inw[off + 2u]), bitcast<f32>(inw[off + 3u]))); return; }`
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
  let code = hdr >> 20u;${fmaGuard}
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

  const handles = {
    fmaEdges: tier.fmaEdges.map(addCall),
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

async function runFmaInitPass(t, device) {
  t.equal(initCalls, 1, 'initWebGPU probe runs once per page');
  t.equal(typeof hasHardwareFma(), 'boolean', 'hasHardwareFma() returns boolean');
  t.equal(fmaMode(), hasHardwareFma() ? 'hw_fma' : 'sw_fma', 'page reports ' + fmaMode());

  for (const limbs of [1, 2, 3, 4]) {
    const sw = wgslPrelude(limbs, { fma: false });
    t.equal(/\bfma\s*\(/.test(sw), false, `wgslPrelude(${limbs}, { fma: false }) emits no hardware fma()`);
    const hw = wgslPrelude(limbs, { fma: true });
    t.equal(/\bfma\s*\(/.test(hw), true, `wgslPrelude(${limbs}, { fma: true }) uses hardware fma()`);
  }
  t.equal(wgslPrelude(5), fixedPrelude(5), 'wgslPrelude(5) delegates to fixedPrelude(5)');
}

async function runTierSuite(t, device, tier) {
  let mpfr;
  let res;
  try {
    [mpfr, res] = await Promise.all([getOracle(), executeTierPass(device, tier)]);
  } catch (err) {
    const msg = String(err && err.message ? err.message : err);
    for (const c of tier.fmaEdges) t.equal(msg, 'shader compiles and runs', c.name);
    for (const c of tier.arith) t.equal(msg, 'shader compiles and runs', c.name);
    for (const c of tier.math) t.equal(msg, 'shader compiles and runs', c.name);
    t.equal(msg, 'shader compiles and runs', tier.preludeLabel);
    for (const op of MPFR_MATH_OPS) t.equal(msg, 'shader compiles and runs', `${tier.id} MPFR ${op.name}`);
    return;
  }

  const { words, handles } = res;

  for (let i = 0; i < tier.fmaEdges.length; i++) {
    const edge = tier.fmaEdges[i];
    t.equal(words[handles.fmaEdges[i]], edge.expect, edge.name);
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
    const gotStr = tier.kind === 'fixed'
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
