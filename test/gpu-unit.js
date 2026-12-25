import { wgslF32 } from '../src/webgpu/f32.wgsl.js';
import { wgslF32x2 } from '../src/webgpu/f32x2.wgsl.js';
import { wgslF32x3 } from '../src/webgpu/f32x3.wgsl.js';
import { wgslF32x4 } from '../src/webgpu/f32x4.wgsl.js';
import { fixedPrelude } from '../src/webgpu/fixed.js';
import { initWebGPU, hasHardwareFma, wgslPrelude } from '../src/webgpu/jampary.js';
import { test } from './zora.js';
import { fmaMode } from './scripts/fma-badge.js';
import { MPFR_OP, loadMpfrOracle } from './scripts/wasm-loader.js';

function f32(word) {
  return new Float32Array(new Uint32Array([word >>> 0]).buffer)[0];
}

function i32(word) {
  return word | 0;
}

function f32Lit(x) {
  const s = String(x);
  return /[.eE]/.test(s) ? s : s + '.0';
}

function near(got, expected) {
  const scale = Math.max(1, Math.abs(expected));
  return Math.abs(got - expected) <= scale * 1e-5;
}

function shader(lib, body) {
  return lib + `
@group(0) @binding(0) var<storage, read_write> outw: array<u32>;
@compute @workgroup_size(1)
fn main() {
${body}
}
`;
}

const BACKENDS = [
  { id: 'f32', lib: wgslF32, op: name => name + '11', lit: f32Lit, head: expr => expr },
  { id: 'f32x2', lib: wgslF32x2, op: name => name + '22', lit: x => `vec2f(${f32Lit(x)}, 0.0)`, head: expr => `(${expr}).x` },
  { id: 'f32x3', lib: wgslF32x3, op: name => name + '33', lit: x => `vec3f(${f32Lit(x)}, 0.0, 0.0)`, head: expr => `(${expr}).x` },
  { id: 'f32x4', lib: wgslF32x4, op: name => name + '44', lit: x => `vec4f(${f32Lit(x)}, 0.0, 0.0, 0.0)`, head: expr => `(${expr}).x` },
  { id: 'fixed', lib: fixedPrelude(2), op: name => name, lit: x => `fromF32(${f32Lit(x)})`, head: expr => `toF32(${expr})` }
];

const ARITH_CASES = [
  { name: 'f32 add11 1+2', lib: wgslF32, body: '  outw[0] = bitcast<u32>(add11(1.0, 2.0));', expect: 3 },
  { name: 'f32 sub11 3-1', lib: wgslF32, body: '  outw[0] = bitcast<u32>(sub11(3.0, 1.0));', expect: 2 },
  { name: 'f32 mul11 1.5*4', lib: wgslF32, body: '  outw[0] = bitcast<u32>(mul11(1.5, 4.0));', expect: 6 },
  { name: 'f32 div11 1/4', lib: wgslF32, body: '  outw[0] = bitcast<u32>(div11(1.0, 4.0));', expect: 0.25 },
  { name: 'f32x2 add22', lib: wgslF32x2, body: '  outw[0] = bitcast<u32>(add22(vec2f(1.5, 0.0), vec2f(2.5, 0.0)).x);', expect: 4 },
  { name: 'f32x2 sub22', lib: wgslF32x2, body: '  outw[0] = bitcast<u32>(sub22(vec2f(3.0, 0.0), vec2f(1.0, 0.0)).x);', expect: 2 },
  { name: 'f32x2 mul22', lib: wgslF32x2, body: '  outw[0] = bitcast<u32>(mul22(vec2f(1.5, 0.0), vec2f(4.0, 0.0)).x);', expect: 6 },
  { name: 'f32x2 div22', lib: wgslF32x2, body: '  outw[0] = bitcast<u32>(div22(vec2f(1.0, 0.0), vec2f(4.0, 0.0)).x);', expect: 0.25 },
  { name: 'f32x3 add33', lib: wgslF32x3, body: '  outw[0] = bitcast<u32>(add33(vec3f(1.5, 0.0, 0.0), vec3f(2.5, 0.0, 0.0)).x);', expect: 4 },
  { name: 'f32x3 mul33', lib: wgslF32x3, body: '  outw[0] = bitcast<u32>(mul33(vec3f(1.5, 0.0, 0.0), vec3f(4.0, 0.0, 0.0)).x);', expect: 6 },
  { name: 'f32x3 div33', lib: wgslF32x3, body: '  outw[0] = bitcast<u32>(div33(vec3f(1.0, 0.0, 0.0), vec3f(4.0, 0.0, 0.0)).x);', expect: 0.25 },
  { name: 'f32x4 add44', lib: wgslF32x4, body: '  outw[0] = bitcast<u32>(add44(vec4f(1.5, 0.0, 0.0, 0.0), vec4f(2.5, 0.0, 0.0, 0.0)).x);', expect: 4 },
  { name: 'f32x4 mul44', lib: wgslF32x4, body: '  outw[0] = bitcast<u32>(mul44(vec4f(1.5, 0.0, 0.0, 0.0), vec4f(4.0, 0.0, 0.0, 0.0)).x);', expect: 6 },
  { name: 'f32x4 div44', lib: wgslF32x4, body: '  outw[0] = bitcast<u32>(div44(vec4f(1.0, 0.0, 0.0, 0.0), vec4f(4.0, 0.0, 0.0, 0.0)).x);', expect: 0.25 },
  { name: 'fixed add 1.5+2.5', lib: fixedPrelude(2), body: '  outw[0] = bitcast<u32>(toF32(add(fromF32(1.5), fromF32(2.5))));', expect: 4 },
  { name: 'fixed sub 3-1', lib: fixedPrelude(2), body: '  outw[0] = bitcast<u32>(toF32(sub(fromF32(3.0), fromF32(1.0))));', expect: 2 },
  { name: 'fixed mul 1.5*4', lib: fixedPrelude(2), body: '  outw[0] = bitcast<u32>(toF32(mul(fromF32(1.5), fromF32(4.0))));', expect: 6 },
  { name: 'fixed div 1/4', lib: fixedPrelude(2), body: '  outw[0] = bitcast<u32>(toF32(div(fromF32(1.0), fromF32(4.0))));', expect: 0.25 },
  { name: 'fixed drops a scale finer than the limb width', lib: fixedPrelude(2), body: '  outw[0] = bitcast<u32>(toF32(add(fromF32(2.0), fromF32(1e-20))));', expect: 2 }
];

const MATH_CASES = [];

for (const b of BACKENDS) {
  const call = (name, ...args) => `${b.op(name)}(${args.map(b.lit).join(', ')})`;
  const store = (expr, kind) => {
    const value = kind === 'i32' ? expr : b.head(expr);
    return `  outw[0] = bitcast<u32>(${value});`;
  };
  ARITH_CASES.push(
    { name: b.id + ' sign(-4)', lib: b.lib, body: store(call('sign', -4), 'i32'), expect: -1, kind: 'i32' },
    { name: b.id + ' sign(0)', lib: b.lib, body: store(call('sign', 0), 'i32'), expect: 0, kind: 'i32' },
    { name: b.id + ' sign(4)', lib: b.lib, body: store(call('sign', 4), 'i32'), expect: 1, kind: 'i32' },
    { name: b.id + ' abs(-3)', lib: b.lib, body: store(call('abs', -3)), expect: 3 },
    { name: b.id + ' neg(-7)', lib: b.lib, body: store(call('neg', -7)), expect: 7 },
    { name: b.id + ' max(-2, 5)', lib: b.lib, body: store(call('max', -2, 5)), expect: 5 },
    { name: b.id + ' min(-2, 5)', lib: b.lib, body: store(call('min', -2, 5)), expect: -2 },
    { name: b.id + ' inv(4)', lib: b.lib, body: store(call('inv', 4)), expect: 0.25 }
  );
  MATH_CASES.push(
    { name: b.id + ' sqr(-3.5)', lib: b.lib, body: store(call('sqr', -3.5)), expect: 12.25 },
    { name: b.id + ' sqrt(2)', lib: b.lib, body: store(call('sqrt', 2)), expect: Math.SQRT2 },
    { name: b.id + ' sin(1)', lib: b.lib, body: store(call('sin', 1)), expect: Math.sin(1) },
    { name: b.id + ' cos(1)', lib: b.lib, body: store(call('cos', 1)), expect: Math.cos(1) },
    { name: b.id + ' exp(1)', lib: b.lib, body: store(call('exp', 1)), expect: Math.E },
    { name: b.id + ' log(2)', lib: b.lib, body: store(call('log', 2)), expect: Math.LN2 },
    { name: b.id + ' pow(2, 0.5)', lib: b.lib, body: store(call('pow', 2, 0.5)), expect: Math.SQRT2 },
    { name: b.id + ' pow(-1.5, 3)', lib: b.lib, body: store(call('pow', -1.5, 3)), expect: -3.375 },
    { name: b.id + ' pow(2, -3)', lib: b.lib, body: store(call('pow', 2, -3)), expect: 0.125 }
  );
}

// Verify uniform wgslPrelude(limbs) compiles and runs every math op without builtin shadowing errors.
const PRELUDE_CASES = [];
for (const limbs of [1, 2, 3, 4, 5]) {
  const lib = () => wgslPrelude(limbs);
  const body = [
    '  let a = fromF32(1.25);',
    '  let b = fromF32(0.75);',
    '  let r = add(sin(a), cos(b));',
    '  let r2 = add(r, sub(exp(b), log(a)));',
    '  let r3 = add(r2, add(sqrt(a), add(sqr(b), pow(a, b))));',
    '  outw[0] = bitcast<u32>(toF32(abs(r3)));'
  ].join('\n');
  const expect = Math.abs(
    Math.sin(1.25) + Math.cos(0.75) + (Math.exp(0.75) - Math.log(1.25)) +
    Math.sqrt(1.25) + 0.75 * 0.75 + Math.pow(1.25, 0.75)
  );
  PRELUDE_CASES.push({ name: `wgslPrelude(${limbs}) Real math`, lib, body, expect });
}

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

const MPFR_MATH_OPS = [
  { name: 'sqr(-1.375)', mpfrId: MPFR_OP.sqr, args: ['-1.375'], expr: op => `${op('sqr')}(ARG0)` },
  { name: 'sqrt(2.25)', mpfrId: MPFR_OP.sqrt, args: ['2.25'], expr: op => `${op('sqrt')}(ARG0)` },
  { name: 'sqrt(3)', mpfrId: MPFR_OP.sqrt, args: ['3'], expr: op => `${op('sqrt')}(ARG0)` },
  { name: 'sin(1.25)', mpfrId: MPFR_OP.sin, args: ['1.25'], expr: op => `${op('sin')}(ARG0)` },
  { name: 'sin(-4.125)', mpfrId: MPFR_OP.sin, args: ['-4.125'], expr: op => `${op('sin')}(ARG0)` },
  { name: 'cos(1.25)', mpfrId: MPFR_OP.cos, args: ['1.25'], expr: op => `${op('cos')}(ARG0)` },
  { name: 'cos(22.75)', mpfrId: MPFR_OP.cos, args: ['22.75'], expr: op => `${op('cos')}(ARG0)` },
  { name: 'exp(0.625)', mpfrId: MPFR_OP.exp, args: ['0.625'], expr: op => `${op('exp')}(ARG0)` },
  { name: 'exp(-1.75)', mpfrId: MPFR_OP.exp, args: ['-1.75'], expr: op => `${op('exp')}(ARG0)` },
  { name: 'log(0.375)', mpfrId: MPFR_OP.log, args: ['0.375'], expr: op => `${op('log')}(ARG0)` },
  { name: 'log(5.75)', mpfrId: MPFR_OP.log, args: ['5.75'], expr: op => `${op('log')}(ARG0)` },
  { name: 'pow(2.5, 1.375)', mpfrId: MPFR_OP.pow, args: ['2.5', '1.375'], expr: op => `${op('pow')}(ARG0, ARG1)` },
  { name: 'pow(2.5, -0.75)', mpfrId: MPFR_OP.pow, args: ['2.5', '-0.75'], expr: op => `${op('pow')}(ARG0, ARG1)` },
  { name: 'pow(-1.375, 7)', mpfrId: MPFR_OP.pow, args: ['-1.375', '7'], expr: op => `${op('pow')}(ARG0, ARG1)` },
];

const MPFR_TIERS = [
  { id: 'f32', kind: 'exp', limbs: 1, lib: wgslF32, op: s => s + '11', lit: f32Lit, minDigits: 6.2, places: 12 },
  { id: 'f32x2', kind: 'exp', limbs: 2, lib: wgslF32x2, op: s => s + '22', lit: x => `vec2f(${f32Lit(x)}, 0.0)`, minDigits: 12.5, places: 20 },
  { id: 'f32x3', kind: 'exp', limbs: 3, lib: wgslF32x3, op: s => s + '33', lit: x => `vec3f(${f32Lit(x)}, 0.0, 0.0)`, minDigits: 19.5, places: 28 },
  { id: 'f32x4', kind: 'exp', limbs: 4, lib: wgslF32x4, op: s => s + '44', lit: x => `vec4f(${f32Lit(x)}, 0.0, 0.0, 0.0)`, minDigits: 26.0, places: 36 },
  { id: 'fixed(2)', kind: 'fixed', limbs: 2, lib: fixedPrelude(2), op: s => s, lit: x => `fromF32(${f32Lit(x)})`, minDigits: 17.0, places: 26 },
  { id: 'fixed(4)', kind: 'fixed', limbs: 4, lib: fixedPrelude(4), op: s => s, lit: x => `fromF32(${f32Lit(x)})`, minDigits: 35.5, places: 46 },
];

function resolveLib(lib) {
  return typeof lib === 'function' ? lib() : lib;
}

let gpuPromise = null;
let initCalls = 0;
function getGpu() {
  if (!gpuPromise) {
    gpuPromise = (async () => {
      if (typeof navigator === 'undefined' || !navigator.gpu) return null;
      const adapter = await navigator.gpu.requestAdapter();
      if (!adapter) return null;
      const device = await adapter.requestDevice();
      initCalls++;
      await initWebGPU(device);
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

async function readWords(device, code, wordCount = 4) {
  const module = device.createShaderModule({ code });
  const info = await module.getCompilationInfo();
  const errors = info.messages.filter(m => m.type === 'error');
  if (errors.length) throw new Error(errors.map(e => e.lineNum + ':' + e.message).join('\n'));
  const pipeline = device.createComputePipeline({
    layout: 'auto',
    compute: { module, entryPoint: 'main' }
  });
  const byteSize = Math.max(16, wordCount * 4);
  const outBuf = device.createBuffer({ size: byteSize, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
  const readBuf = device.createBuffer({ size: byteSize, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
  const bind = device.createBindGroup({
    layout: pipeline.getBindGroupLayout(0),
    entries: [{ binding: 0, resource: { buffer: outBuf } }]
  });
  const enc = device.createCommandEncoder();
  const pass = enc.beginComputePass();
  pass.setPipeline(pipeline);
  pass.setBindGroup(0, bind);
  pass.dispatchWorkgroups(1);
  pass.end();
  enc.copyBufferToBuffer(outBuf, 0, readBuf, 0, byteSize);
  device.queue.submit([enc.finish()]);
  await device.queue.onSubmittedWorkDone();
  await readBuf.mapAsync(GPUMapMode.READ);
  const words = new Uint32Array(readBuf.getMappedRange().slice(0));
  readBuf.unmap();
  outBuf.destroy();
  readBuf.destroy();
  return words;
}

function assertCase(t, c, got) {
  const ok = c.kind === 'i32' ? got === c.expect : near(got, c.expect);
  if (ok) t.ok(true, c.name);
  else t.equal(`got ${got}`, `expected ${c.expect}`, c.name);
}

async function runCases(t, device, cases) {
  const groups = new Map();
  for (const c of cases) {
    const lib = resolveLib(c.lib);
    let list = groups.get(lib);
    if (!list) { list = []; groups.set(lib, list); }
    list.push(c);
  }
  for (const [lib, list] of groups.entries()) {
    const body = list.map((c, i) => `  {\n${c.body.replace(/outw\[0\]/g, `outw[${i}]`)}\n  }`).join('\n');
    let words;
    try {
      words = await readWords(device, shader(lib, body), list.length);
    } catch (err) {
      const msg = String(err && err.message ? err.message : err);
      for (const c of list) t.equal(msg, 'shader compiles and runs', c.name);
      continue;
    }
    for (let i = 0; i < list.length; i++) {
      const c = list[i];
      assertCase(t, c, c.kind === 'i32' ? i32(words[i]) : f32(words[i]));
    }
  }
}

async function runMpfrTier(t, device, tier) {
  const mpfr = await getOracle();
  const stride = tier.kind === 'fixed' ? (tier.limbs + 2) : tier.limbs;
  const lines = [];
  for (let idx = 0; idx < MPFR_MATH_OPS.length; idx++) {
    const op = MPFR_MATH_OPS[idx];
    let call = op.expr(tier.op);
    call = call.replace('ARG0', tier.lit(op.args[0]));
    if (op.args.length > 1) call = call.replace('ARG1', tier.lit(op.args[1]));
    const base = idx * stride;
    lines.push(`  {`);
    lines.push(`    let v = ${call};`);
    if (tier.kind === 'fixed') {
      lines.push(`    outw[${base}] = bitcast<u32>(v.sign);`);
      lines.push(`    outw[${base + 1}] = bitcast<u32>(v.exp);`);
      for (let l = 0; l < tier.limbs; l++) {
        lines.push(`    outw[${base + 2 + l}] = v.d[${l}u];`);
      }
    } else if (tier.limbs === 1) {
      lines.push(`    outw[${base}] = bitcast<u32>(v);`);
    } else {
      for (let l = 0; l < tier.limbs; l++) {
        lines.push(`    outw[${base + l}] = bitcast<u32>(v[${l}]);`);
      }
    }
    lines.push(`  }`);
  }
  const wordCount = MPFR_MATH_OPS.length * stride;
  let words;
  try {
    words = await readWords(device, shader(resolveLib(tier.lib), lines.join('\n')), wordCount);
  } catch (err) {
    const msg = String(err && err.message ? err.message : err);
    for (const op of MPFR_MATH_OPS) t.equal(msg, 'shader compiles and runs', op.name);
    return;
  }
  for (let idx = 0; idx < MPFR_MATH_OPS.length; idx++) {
    const op = MPFR_MATH_OPS[idx];
    const base = idx * stride;
    const gotStr = tier.kind === 'fixed'
      ? fixedWordsToDecimal(words, base, tier.limbs, tier.places)
      : expansionWordsToDecimal(words, base, tier.limbs, tier.places);
    const chk = mpfr.check(op.mpfrId, op.args, gotStr, Math.max(tier.places, 48));
    if (chk.accDigits >= tier.minDigits) {
      t.ok(true, `${op.name} (${chk.accDigits.toFixed(2)}d)`);
    } else {
      t.equal(
        `${gotStr} (${chk.accDigits.toFixed(2)}d)`,
        `${chk.ref} (>=${tier.minDigits}d)`,
        op.name,
      );
    }
  }
}

async function runDekkerFallbackSuite(t, device) {
  t.equal(initCalls, 1, 'initWebGPU probe runs once per page');
  t.equal(typeof hasHardwareFma(), 'boolean', 'hasHardwareFma() returns boolean');
  t.equal(fmaMode(), hasHardwareFma() ? 'hw_fma' : 'sw_fma', 'page reports ' + fmaMode());

  for (const limbs of [1, 2, 3, 4]) {
    const sw = wgslPrelude(limbs, { fma: false });
    t.equal(/\bfma\s*\(/.test(sw), false, `wgslPrelude(${limbs}, { fma: false }) emits no hardware fma()`);
    const hw = wgslPrelude(limbs, { fma: true });
    t.equal(/\bfma\s*\(/.test(hw), true, `wgslPrelude(${limbs}, { fma: true }) uses hardware fma()`);
  }

  // Verify Dekker software `fma111` + `twoProd` on exact single-rounding edge cases
  // where unfused `a * b + c` collapses to 0, plus full multi-limb division/transcendental precision.
  const sw2 = wgslF32x2({ fma: false });
  const edgeBody = [
    '  outw[0] = bitcast<u32>(fma111(bitcast<f32>(0x3f800001u), bitcast<f32>(0x3f800001u), bitcast<f32>(0xbf800002u)));',
    '  outw[1] = bitcast<u32>(fma111(bitcast<f32>(0x3f800801u), bitcast<f32>(0x3f800801u), bitcast<f32>(0xbf801003u)));',
    '  outw[2] = bitcast<u32>(fma111(bitcast<f32>(0x3f800400u), bitcast<f32>(0x3f7ff800u), bitcast<f32>(0xbf800000u)));',
  ].join('\n');
  const edgeWords = await readWords(device, shader(sw2, edgeBody), 3);
  t.equal(edgeWords[0], 0x28800000, 'software fma111 (1+2^-23)^2 residual == 2^-46');
  t.equal(edgeWords[1], 0xb37fbffc, 'software fma111 round-up negative residual');
  t.equal(edgeWords[2], 0xb2800000, 'software fma111 (1+2^-13)(1-2^-13) - 1 == -2^-26');

  const mpfr = await getOracle();
  const swTiers = [
    { id: 'f32x2 (dekker)', limbs: 2, lib: () => wgslF32x2({ fma: false }), tag: '22', vec: x => `vec2f(${x}, 0.0)`, minDigits: 12.5, places: 20 },
    { id: 'f32x3 (dekker)', limbs: 3, lib: () => wgslF32x3({ fma: false }), tag: '33', vec: x => `vec3f(${x}, 0.0, 0.0)`, minDigits: 19.5, places: 28 },
    { id: 'f32x4 (dekker)', limbs: 4, lib: () => wgslF32x4({ fma: false }), tag: '44', vec: x => `vec4f(${x}, 0.0, 0.0, 0.0)`, minDigits: 26.0, places: 36 },
  ];
  const ops = [
    { label: 'div(1, 7)', mpfrId: MPFR_OP.div, args: ['1', '7'], call: tier => `div${tier.tag}(${tier.vec('1.0')}, ${tier.vec('7.0')})` },
    { label: 'sin(1.25)', mpfrId: MPFR_OP.sin, args: ['1.25'], call: tier => `sin${tier.tag}(${tier.vec('1.25')})` },
    { label: 'exp(0.625)', mpfrId: MPFR_OP.exp, args: ['0.625'], call: tier => `exp${tier.tag}(${tier.vec('0.625')})` },
    { label: 'log(5.75)', mpfrId: MPFR_OP.log, args: ['5.75'], call: tier => `log${tier.tag}(${tier.vec('5.75')})` },
  ];
  for (const tier of swTiers) {
    const lines = [];
    for (let idx = 0; idx < ops.length; idx++) {
      const base = idx * tier.limbs;
      lines.push('  {');
      lines.push(`    let v = ${ops[idx].call(tier)};`);
      for (let l = 0; l < tier.limbs; l++) {
        lines.push(`    outw[${base + l}] = bitcast<u32>(v[${l}]);`);
      }
      lines.push('  }');
    }
    const words = await readWords(device, shader(tier.lib(), lines.join('\n')), ops.length * tier.limbs);
    for (let idx = 0; idx < ops.length; idx++) {
      const gotStr = expansionWordsToDecimal(words, idx * tier.limbs, tier.limbs, tier.places);
      const chk = mpfr.check(ops[idx].mpfrId, ops[idx].args, gotStr, Math.max(tier.places, 48));
      if (chk.accDigits >= tier.minDigits) {
        t.ok(true, `${tier.id} ${ops[idx].label} (${chk.accDigits.toFixed(2)}d)`);
      } else {
        t.equal(`${gotStr} (${chk.accDigits.toFixed(2)}d)`, `${chk.ref} (>=${tier.minDigits}d)`, `${tier.id} ${ops[idx].label}`);
      }
    }
  }
}

const WGSL_SUITES = [
  { name: 'WGSL FMA init & Dekker software fallback', run: (t, device) => runDekkerFallbackSuite(t, device) },
  { name: 'WGSL smoke: arithmetic kernels across all tiers', run: (t, device) => runCases(t, device, ARITH_CASES) },
  { name: 'WGSL smoke: math kernels (sqr, sqrt, sin, cos, exp, log, pow) across all tiers', run: (t, device) => runCases(t, device, MATH_CASES) },
  { name: 'WGSL smoke: wgslPrelude(limbs) Real math compiles and runs', run: (t, device) => runCases(t, device, PRELUDE_CASES) },
  ...MPFR_TIERS.map(tier => ({
    name: `WGSL MPFR smoke: math precision on ${tier.id}`,
    run: (t, device) => runMpfrTier(t, device, tier),
  })),
];

// Only registered when this module is loaded, i.e. by test/unit.html. The Node
// runner (test/unit.js) never imports it, so CI stays CPU-only.
const gpuAvailable = typeof navigator !== 'undefined' && Boolean(navigator.gpu);

for (const suite of WGSL_SUITES) {
  if (!gpuAvailable) {
    test.skip(suite.name, () => {});
    continue;
  }
  test(suite.name, async t => {
    const device = await getGpu();
    if (!device) return t.ok(true, 'WebGPU adapter unavailable');
    await suite.run(t, device);
  });
}
