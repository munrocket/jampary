var JamparyWebGPU = (function (exports) {
  'use strict';

  const GUARD_SELECT$1 = 'select';
  const GUARD_BITCAST_XOR$1 = 'bitcast_xor';
  function normalizeGuard(guard) {
      return guard === GUARD_BITCAST_XOR$1 ? GUARD_BITCAST_XOR$1 : GUARD_SELECT$1;
  }
  function guardCore(guard) {
      if (normalizeGuard(guard) === GUARD_BITCAST_XOR$1) {
          return `
// Integer-domain zero-sign fence: blocks GPU fast-math reassociation and contraction.
fn add11(a: f32, b: f32) -> f32 { let u = bitcast<u32>(a + b); return bitcast<f32>(select(u, u ^ 0x80000000u, (u & 0x7fffffffu) == 0u)); }
fn sub11(a: f32, b: f32) -> f32 { let u = bitcast<u32>(a - b); return bitcast<f32>(select(u, u ^ 0x80000000u, (u & 0x7fffffffu) == 0u)); }
fn mul11(a: f32, b: f32) -> f32 { let u = bitcast<u32>(a * b); return bitcast<f32>(select(u, u ^ 0x80000000u, (u & 0x7fffffffu) == 0u)); }
fn div11(a: f32, b: f32) -> f32 { let u = bitcast<u32>(a / b); return bitcast<f32>(select(u, u ^ 0x80000000u, (u & 0x7fffffffu) == 0u)); }
`;
      }
      return `
// Signed-zero fence: blocks GPU fast-math reassociation and contraction (do not simplify).
fn add11(a: f32, b: f32) -> f32 { let s = a + b; return select(s, -s, s == 0.0); }
fn sub11(a: f32, b: f32) -> f32 { let s = a - b; return select(s, -s, s == 0.0); }
fn mul11(a: f32, b: f32) -> f32 { let s = a * b; return select(s, -s, s == 0.0); }
fn div11(a: f32, b: f32) -> f32 { let s = a / b; return select(s, -s, s == 0.0); }
`;
  }
  const FAST_TWO_SUM_WGSL = `
fn fastTwoSum(a: f32, b: f32) -> vec2f {
  let s = add11(a, b);
  return vec2f(s, sub11(b, sub11(s, a)));
}
`;
  const TWO_SUM_WGSL = `
fn twoSum(a: f32, b: f32) -> vec2f {
  let s = add11(a, b);
  let b1 = sub11(s, a);
  return vec2f(s, add11(sub11(b, b1), sub11(a, sub11(s, b1))));
}
`;
  const F32_FMA_HW = `
fn fma111(a: f32, b: f32, c: f32) -> f32 {
  return fma(a, b, c);
}
`;
  function hwFmaBlock(guard) {
      const fmaGuard = normalizeGuard(guard) === GUARD_BITCAST_XOR$1
          ? `let u = bitcast<u32>(fma(a, b, c));
  return bitcast<f32>(select(u, u ^ 0x80000000u, (u & 0x7fffffffu) == 0u));`
          : `let s = fma(a, b, c);
  return select(s, -s, s == 0.0);`;
      return `
fn fma111(a: f32, b: f32, c: f32) -> f32 {
  ${fmaGuard}
}

fn twoProd(a: f32, b: f32) -> vec2f {
  let ab = mul11(a, b);
  return vec2f(ab, fma111(a, b, -ab));
}
`;
  }
  const SW_FMA = `
const SPLITTER: f32 = 4097.0;

fn dekkerSplit(a: f32) -> vec2f {
  let t = mul11(SPLITTER, a);
  let ah = add11(t, sub11(a, t));
  return vec2f(ah, sub11(a, ah));
}

fn twoProd(a: f32, b: f32) -> vec2f {
  let ab = mul11(a, b);
  let sa = dekkerSplit(a);
  let sb = dekkerSplit(b);
  let e1 = sub11(mul11(sa[0], sb[0]), ab);
  let e2 = add11(e1, mul11(sa[0], sb[1]));
  let e3 = add11(e2, mul11(sa[1], sb[0]));
  return vec2f(ab, add11(e3, mul11(sa[1], sb[1])));
}

fn fma111(a: f32, b: f32, c: f32) -> f32 {
  let p = twoProd(a, b);
  let s = twoSum(p[0], c);
  return add11(s[0], add11(p[1], s[1]));
}
`;
  const F32_FMA_SW = TWO_SUM_WGSL + SW_FMA;
  const PROBE_CANDIDATES = [
      { fma: true, guard: GUARD_SELECT$1 },
      { fma: true, guard: GUARD_BITCAST_XOR$1 },
      { fma: false, guard: GUARD_SELECT$1 },
      { fma: false, guard: GUARD_BITCAST_XOR$1 },
  ];
  const PROBE_INPUTS = new Uint32Array([
      0x3f800000, 0x33000000, 0xb2800000, 0xbf800000,
      0xb3000000, 0x3f800400, 0x3f7ff800, 0x40400000,
      0x3eaaaaab, 0x3f800001, 0x3f800801, 0x3fe48000,
  ]);
  const PROBE_EXPECTED = new Uint32Array([
      0x3f800000, 0x33000000,
      0x3f800000, 0xb2800000,
      0x3f800000, 0x33000000,
      0x3f800000, 0xb2800000,
      0x3f800000, 0x33000000,
      0xb3000000,
      0x28800000,
      0xb37fbffc,
      0x3e36cccd, 0xb14ccccd,
      0x3f800002, 0x28800000,
  ]);
  const PROBE_STRIDE = PROBE_EXPECTED.length;
  function prefixWgslSymbols(code, prefix) {
      return code
          .replace(/\bconst SPLITTER: f32 = 4097\.0;\s*/, '')
          .replace(/\b(add11|sub11|mul11|div11|fastTwoSum|twoSum|dekkerSplit|twoProd|fma111|mul22)\b/g, `${prefix}$1`);
  }
  function buildCandidateWgsl(idx, cand) {
      const p = `c${idx}_`;
      const fmaPart = cand.fma ? hwFmaBlock(cand.guard) : SW_FMA;
      const mul22Part = `
fn mul22(X: vec2f, Y: vec2f) -> vec2f {
  let p00 = twoProd(X[0], Y[0]);
  return fastTwoSum(p00[0], add11(p00[1], add11(mul11(X[0], Y[1]), mul11(X[1], Y[0]))));
}
`;
      const helpers = prefixWgslSymbols(guardCore(cand.guard) + FAST_TWO_SUM_WGSL + TWO_SUM_WGSL + fmaPart + mul22Part, p);
      return `${helpers}
@compute @workgroup_size(1)
fn probe_${idx}() {
  let a0 = bitcast<f32>(inw[0u]);
  let b0 = bitcast<f32>(inw[1u]);
  let b1 = bitcast<f32>(inw[2u]);
  let na = bitcast<f32>(inw[3u]);
  let nb = bitcast<f32>(inw[4u]);
  let p0 = bitcast<f32>(inw[5u]);
  let p1 = bitcast<f32>(inw[6u]);
  let pa = bitcast<f32>(inw[7u]);
  let pb = bitcast<f32>(inw[8u]);
  let x0 = bitcast<f32>(inw[9u]);
  let x1 = bitcast<f32>(inw[10u]);
  let src = bitcast<f32>(inw[11u]);

  let ts0 = ${p}twoSum(a0, b0);
  outw[0u] = bitcast<u32>(ts0[0]);
  outw[1u] = bitcast<u32>(ts0[1]);

  let ts1 = ${p}twoSum(1.0, b1);
  outw[2u] = bitcast<u32>(ts1[0]);
  outw[3u] = bitcast<u32>(ts1[1]);

  let ts2 = ${p}twoSum(abs(na), abs(nb));
  outw[4u] = bitcast<u32>(ts2[0]);
  outw[5u] = bitcast<u32>(ts2[1]);

  let tp0 = ${p}twoProd(p0, p1);
  outw[6u] = bitcast<u32>(tp0[0]);
  outw[7u] = bitcast<u32>(tp0[1]);

  let tp1 = ${p}twoProd(pa, pb);
  outw[8u] = bitcast<u32>(tp1[0]);
  outw[9u] = bitcast<u32>(tp1[1]);

  outw[10u] = bitcast<u32>(${p}fma111(-pa, pb, a0));
  outw[11u] = bitcast<u32>(${p}twoProd(x0, x0)[1]);
  outw[12u] = bitcast<u32>(${p}twoProd(x1, x1)[1]);

  let scale = vec2f(0.1, -1.4901161193847656e-9);
  let m0 = ${p}mul22(scale, vec2f(src, 0.0));
  outw[13u] = bitcast<u32>(m0[0]);
  outw[14u] = bitcast<u32>(m0[1]);

  let vx = vec2f(x0, 0.0);
  let m1 = ${p}mul22(vx, vx);
  outw[15u] = bitcast<u32>(m1[0]);
  outw[16u] = bitcast<u32>(m1[1]);
}
`;
  }
  const PROBE_WGSL = `
const SPLITTER: f32 = 4097.0;

@group(0) @binding(0) var<storage, read> inw: array<u32>;
@group(0) @binding(1) var<storage, read_write> outw: array<u32>;

${PROBE_CANDIDATES.map((cand, idx) => buildCandidateWgsl(idx, cand)).join('\n')}
`;
  const DEFAULT_CAPS = { fma: false, guard: GUARD_SELECT$1, eft: true };
  const deviceCache = new WeakMap();
  let gpuCaps = { ...DEFAULT_CAPS };
  async function probeDeviceCaps(device) {
      let inBuf = null;
      let outBuf = null;
      let readBuf = null;
      try {
          const module = device.createShaderModule({ code: PROBE_WGSL });
          if (typeof module.getCompilationInfo === 'function') {
              const info = await module.getCompilationInfo();
              if (info.messages.some(m => m.type === 'error')) {
                  return { fma: false, guard: GUARD_SELECT$1, eft: false };
              }
          }
          const outBytes = PROBE_STRIDE * 4;
          inBuf = device.createBuffer({
              size: PROBE_INPUTS.byteLength,
              usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST
          });
          outBuf = device.createBuffer({
              size: outBytes,
              usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC
          });
          readBuf = device.createBuffer({
              size: outBytes,
              usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ
          });
          device.queue.writeBuffer(inBuf, 0, PROBE_INPUTS);
          for (let c = 0; c < PROBE_CANDIDATES.length; c++) {
              const desc = { layout: 'auto', compute: { module, entryPoint: `probe_${c}` } };
              const pipeline = typeof device.createComputePipelineAsync === 'function'
                  ? await device.createComputePipelineAsync(desc)
                  : device.createComputePipeline(desc);
              const bind = device.createBindGroup({
                  layout: pipeline.getBindGroupLayout(0),
                  entries: [
                      { binding: 0, resource: { buffer: inBuf } },
                      { binding: 1, resource: { buffer: outBuf } }
                  ]
              });
              const enc = device.createCommandEncoder();
              const pass = enc.beginComputePass();
              pass.setPipeline(pipeline);
              pass.setBindGroup(0, bind);
              pass.dispatchWorkgroups(1);
              pass.end();
              enc.copyBufferToBuffer(outBuf, 0, readBuf, 0, outBytes);
              device.queue.submit([enc.finish()]);
              await device.queue.onSubmittedWorkDone();
              await readBuf.mapAsync(GPUMapMode.READ);
              const got = new Uint32Array(readBuf.getMappedRange().slice(0, outBytes));
              readBuf.unmap();
              let ok = true;
              for (let i = 0; i < PROBE_STRIDE; i++) {
                  if (got[i] !== PROBE_EXPECTED[i]) {
                      ok = false;
                      break;
                  }
              }
              if (ok) {
                  const cand = PROBE_CANDIDATES[c];
                  return { fma: cand.fma, guard: cand.guard, eft: true };
              }
          }
          return { fma: false, guard: GUARD_SELECT$1, eft: false };
      }
      catch (_) {
          return { fma: false, guard: GUARD_SELECT$1, eft: false };
      }
      finally {
          if (inBuf)
              inBuf.destroy();
          if (outBuf)
              outBuf.destroy();
          if (readBuf)
              readBuf.destroy();
      }
  }
  async function initWebGPU$1(device) {
      if (!device) {
          gpuCaps = { ...DEFAULT_CAPS };
          return false;
      }
      let pending = deviceCache.get(device);
      if (!pending) {
          pending = probeDeviceCaps(device);
          deviceCache.set(device, pending);
      }
      gpuCaps = await pending;
      return gpuCaps.fma;
  }
  function hasHardwareFma$1() {
      return gpuCaps.fma;
  }
  function hasFloatExpansion$1() {
      return gpuCaps.eft;
  }
  function resolveFma(options) {
      if (typeof options === 'boolean')
          return options;
      if (options && typeof options === 'object' && typeof options.fma === 'boolean') {
          return options.fma;
      }
      return gpuCaps.fma;
  }
  function resolveGuard(options) {
      if (options && typeof options === 'object' && typeof options.guard === 'string') {
          return normalizeGuard(options.guard);
      }
      return gpuCaps.guard;
  }

  const _f32Buf = new Float32Array(1);
  const _u32Buf = new Uint32Array(_f32Buf.buffer);
  function bitLength(mag) {
      if (mag <= 0n)
          return 0;
      return mag.toString(2).length;
  }
  function divRoundEven(num, den) {
      const q = num / den;
      const r = num % den;
      const twice = r << 1n;
      if (twice > den || (twice === den && (q & 1n) === 1n))
          return q + 1n;
      return q;
  }
  function shiftRightRoundEven(v, shift) {
      if (shift <= 0)
          return v << BigInt(-shift);
      const neg = v < 0n;
      const mag = neg ? -v : v;
      const s = BigInt(shift);
      const q = mag >> s;
      const half = 1n << (s - 1n);
      const rem = mag & ((1n << s) - 1n);
      const rounded = (rem > half || (rem === half && (q & 1n) === 1n)) ? (q + 1n) : q;
      return neg ? -rounded : rounded;
  }
  function f32Lit(x) {
      const v = Math.fround(x);
      if (!Number.isFinite(v) || v === 0)
          return '0.0';
      let s = String(v);
      if (!/[.eE]/.test(s))
          s += '.0';
      return s;
  }
  function u32Lit(v) {
      return '0x' + (v >>> 0).toString(16).padStart(8, '0') + 'u';
  }
  function f32ToScaledBigInt(x, fracBits) {
      _f32Buf[0] = x;
      const bits = _u32Buf[0];
      const neg = (bits >>> 31) !== 0;
      const exp = (bits >>> 23) & 0xff;
      const frac = bits & 0x7fffff;
      if (exp === 0 && frac === 0)
          return 0n;
      let mant;
      let e;
      if (exp === 0) {
          mant = BigInt(frac);
          e = -149;
      }
      else {
          mant = BigInt(frac | 0x800000);
          e = exp - 150;
      }
      const shift = fracBits + e;
      const mag = shift >= 0 ? (mant << BigInt(shift)) : (mant >> BigInt(-shift));
      return neg ? -mag : mag;
  }
  function scaledBigIntToF32(bn, fracBits) {
      if (bn === 0n)
          return 0;
      const neg = bn < 0n;
      const mag = neg ? -bn : bn;
      const bl = bitLength(mag);
      const take = 53;
      const shift = bl - take;
      const top = shift >= 0 ? Number(mag >> BigInt(shift)) : Number(mag << BigInt(-shift));
      const val = top * Math.pow(2, shift - fracBits);
      return Math.fround(neg ? -val : val);
  }
  function atanInvBn(n, bits) {
      const nn = BigInt(n);
      const n2 = nn * nn;
      let term = (1n << BigInt(bits)) / nn;
      let sum = term;
      for (let k = 1n;; k += 1n) {
          term = term / n2;
          if (term === 0n)
              break;
          const q = term / (2n * k + 1n);
          if (q === 0n)
              break;
          if (k & 1n)
              sum -= q;
          else
              sum += q;
      }
      return sum;
  }
  function piBn(bits) {
      const w = bits + 24;
      const raw = (atanInvBn(5, w) << 4n) - (atanInvBn(239, w) << 2n);
      return shiftRightRoundEven(raw, 24);
  }
  function ln2Bn(bits) {
      const w = bits + 24;
      let term = (1n << BigInt(w)) / 3n;
      let sum = term;
      for (let k = 1n;; k += 1n) {
          term = term / 9n;
          if (term === 0n)
              break;
          const q = term / (2n * k + 1n);
          if (q === 0n)
              break;
          sum += q;
      }
      return shiftRightRoundEven(sum << 1n, 24);
  }
  function ratioBn(num, den, bits) {
      return divRoundEven(BigInt(num) << BigInt(bits), BigInt(den));
  }
  function bnToExpansion(bn, fracBits, limbs) {
      let rem = bn;
      const parts = [];
      for (let i = 0; i < limbs; i++) {
          const hi = scaledBigIntToF32(rem, fracBits);
          parts.push(hi);
          rem -= f32ToScaledBigInt(hi, fracBits);
      }
      return parts;
  }
  function vecLit(limbs, parts) {
      return `vec${limbs}f(${parts.map(f32Lit).join(', ')})`;
  }
  function bnToFixedWgsl(bn, fracBits, limbs) {
      if (bn === 0n)
          return 'fixedZero()';
      const sign = bn < 0n ? -1 : 1;
      const mag = bn < 0n ? -bn : bn;
      const bl = bitLength(mag);
      let exp = bl - fracBits;
      const width = limbs * 32;
      const shift = width - bl;
      let S = shift >= 0 ? (mag << BigInt(shift)) : shiftRightRoundEven(mag, -shift);
      const limit = 1n << BigInt(width);
      if (S >= limit) {
          S >>= 1n;
          exp += 1;
      }
      const d = [];
      let x = S;
      for (let i = 0; i < limbs; i++) {
          d.push(u32Lit(Number(x & 0xffffffffn)));
          x >>= 32n;
      }
      return `Real(${sign}, ${exp}, array<u32, ${limbs}>(${d.join(', ')}))`;
  }
  function maskF32Mantissa(x, keepBits) {
      _f32Buf[0] = x;
      const shift = 24 - keepBits;
      const mask = shift > 0 ? (~((1 << shift) - 1)) >>> 0 : 0xffffffff;
      _u32Buf[0] = (_u32Buf[0] & mask) >>> 0;
      return _f32Buf[0];
  }
  function splitCodyWaite(bn, fracBits, keepBits, count) {
      let rem = bn;
      const parts = [];
      for (let i = 0; i < count; i++) {
          const raw = scaledBigIntToF32(rem, fracBits);
          const piece = i + 1 < count ? maskF32Mantissa(raw, keepBits) : raw;
          parts.push(piece);
          rem -= f32ToScaledBigInt(piece, fracBits);
      }
      return parts;
  }
  function f32Math() {
      const fracBits = 128;
      const ln2Parts = splitCodyWaite(ln2Bn(fracBits), fracBits, 16, 2);
      const halfPiParts = splitCodyWaite(piBn(fracBits) >> 1n, fracBits, 12, 4);
      return `
fn cmp11(a: f32, b: f32) -> i32 {
  if (a < b) { return -1; }
  if (a > b) { return 1; }
  return 0;
}

fn neg11(a: f32) -> f32 { return -a; }

fn abs11(a: f32) -> f32 {
  return bitcast<f32>(bitcast<u32>(a) & 0x7fffffffu);
}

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

fn sqr11(a: f32) -> f32 { return mul11(a, a); }

fn nanF32_11() -> f32 { var u = 0x7fc00000u; return bitcast<f32>(u); }
fn infF32_11(neg: bool) -> f32 { var u = select(0x7f800000u, 0xff800000u, neg); return bitcast<f32>(u); }

fn sqrt11(a: f32) -> f32 {
  if (a != a || a < 0.0) { return nanF32_11(); }
  if (a == 0.0) { return 0.0; }
  if (bitcast<u32>(a) == 0x7f800000u) { return a; }
  let fr = frexp(a);
  var m = fr.fract;
  var e = fr.exp;
  if ((e & 1) != 0) {
    m = m * 2.0;
    e = e - 1;
  }
  var y = m * inverseSqrt(m);
  y = 0.5 * (y + m / y);
  return ldexp(y, e / 2);
}

fn exp11(a: f32) -> f32 {
  if (a != a) { return a; }
  if (a > 88.72283935546875) { return infF32_11(false); }
  if (a < -103.97208404541016) { return 0.0; }
  if (a == 0.0) { return 1.0; }
  let k = round(a * 1.4426950408889634);
  let ln2_0 = ${f32Lit(ln2Parts[0])};
  let ln2_1 = ${f32Lit(ln2Parts[1])};
  let r = fma111(-k, ln2_1, fma111(-k, ln2_0, a));
  var y = 1.984126984126984e-4;
  y = fma111(y, r, 1.388888888888889e-3);
  y = fma111(y, r, 8.333333333333333e-3);
  y = fma111(y, r, 4.1666666666666664e-2);
  y = fma111(y, r, 1.6666666666666666e-1);
  y = fma111(y, r, 0.5);
  y = fma111(y, r, 1.0);
  y = fma111(y, r, 1.0);
  let ki = i32(k);
  let k1 = ki / 2;
  let k2 = ki - k1;
  return ldexp(ldexp(y, k1), k2);
}

fn log11(a: f32) -> f32 {
  if (a != a || a < 0.0) { return nanF32_11(); }
  if (a == 0.0) { return infF32_11(true); }
  if (bitcast<u32>(a) == 0x7f800000u) { return a; }
  let fr = frexp(a);
  var m = fr.fract;
  var e = fr.exp;
  if (m < 0.7071067811865476) {
    m = m * 2.0;
    e = e - 1;
  }
  let u = (m - 1.0) / (m + 1.0);
  let u2 = u * u;
  var s = 1.0 / 9.0;
  s = fma111(s, u2, 1.0 / 7.0);
  s = fma111(s, u2, 1.0 / 5.0);
  s = fma111(s, u2, 1.0 / 3.0);
  s = fma111(s, u2, 1.0);
  let lnm = 2.0 * u * s;
  let ef = f32(e);
  let ln2_0 = ${f32Lit(ln2Parts[0])};
  let ln2_1 = ${f32Lit(ln2Parts[1])};
  return fma111(ef, ln2_0, fma111(ef, ln2_1, lnm));
}

fn trigCore11(a: f32, wantCos: bool) -> f32 {
  if (a != a || (bitcast<u32>(a) & 0x7f800000u) == 0x7f800000u) {
    return nanF32_11();
  }
  if (a == 0.0) { return select(0.0, 1.0, wantCos); }
  let q = round(a * 0.6366197723675814);
  let c0 = ${f32Lit(halfPiParts[0])};
  let c1 = ${f32Lit(halfPiParts[1])};
  let c2 = ${f32Lit(halfPiParts[2])};
  let c3 = ${f32Lit(halfPiParts[3])};
  var r = fma111(-q, c0, a);
  r = fma111(-q, c1, r);
  r = fma111(-q, c2, r);
  r = fma111(-q, c3, r);
  let quad = i32(q) & 3;
  let eff = select(quad, (quad + 1) & 3, wantCos);
  let r2 = r * r;
  var res: f32;
  if ((eff & 1) != 0) {
    var c = -1.0 / 3628800.0;
    c = fma111(c, r2, 1.0 / 40320.0);
    c = fma111(c, r2, -1.0 / 720.0);
    c = fma111(c, r2, 1.0 / 24.0);
    c = fma111(c, r2, -0.5);
    res = fma111(c, r2, 1.0);
  } else {
    var s = 1.0 / 362880.0;
    s = fma111(s, r2, -1.0 / 5040.0);
    s = fma111(s, r2, 1.0 / 120.0);
    s = fma111(s, r2, -1.0 / 6.0);
    res = fma111(s * r2, r, r);
  }
  if ((eff & 2) != 0) { res = -res; }
  return res;
}

fn sin11(a: f32) -> f32 { return trigCore11(a, false); }
fn cos11(a: f32) -> f32 { return trigCore11(a, true); }

fn pow11(a: f32, b: f32) -> f32 {
  if (b == 0.0) { return 1.0; }
  if (a != a || b != b) { return nanF32_11(); }
  if (a == 1.0) { return 1.0; }
  if (b == trunc(b) && abs11(b) < 16777216.0) {
    let negExp = b < 0.0;
    var n = u32(abs11(b));
    var base = a;
    var res = 1.0;
    loop {
      if (n == 0u) { break; }
      if ((n & 1u) != 0u) { res = res * base; }
      n = n >> 1u;
      if (n > 0u) { base = base * base; }
    }
    return select(res, 1.0 / res, negExp);
  }
  if (a == 0.0) {
    return select(0.0, infF32_11(false), b < 0.0);
  }
  if (a < 0.0) { return nanF32_11(); }
  return exp11(mul11(b, log11(a)));
}
`;
  }
  function zeros(n) {
      return `vec${n}f(${Array(n).fill('0.0').join(', ')})`;
  }
  function scalarVec(n, expr) {
      const parts = [expr];
      for (let i = 1; i < n; i++)
          parts.push('0.0');
      return `vec${n}f(${parts.join(', ')})`;
  }
  function one(n) {
      return scalarVec(n, '1.0');
  }
  function nanVec(n, tag) {
      return `vec${n}f(${Array(n).fill(`nanF32_${tag}()`).join(', ')})`;
  }
  function infVec(n, tag, neg = false) {
      return scalarVec(n, `infF32_${tag}(${neg ? 'true' : 'false'})`);
  }
  function scalePow2(n, v, kExpr) {
      return `ldexp(${v}, vec${n}i(${kExpr}))`;
  }
  function expansionMath(limbs) {
      const n = Number(limbs);
      if (n === 1)
          return f32Math();
      if (!Number.isInteger(n) || n < 2 || n > 4) {
          throw new Error('expansionMath: limbs must be 1, 2, 3, or 4');
      }
      const tag = `${n}${n}`;
      const V = `vec${n}f`;
      const fracBits = 160;
      const targetBits = n * 24 + 12;
      const piVal = piBn(fracBits);
      const halfPiLit = vecLit(n, bnToExpansion(piVal >> 1n, fracBits, n));
      const quarterPiLit = vecLit(n, bnToExpansion(piVal >> 2n, fracBits, n));
      const ln2Lit = vecLit(n, bnToExpansion(ln2Bn(fracBits), fracBits, n));
      const twoThirdsLit = vecLit(n, bnToExpansion(ratioBn(2, 3, fracBits), fracBits, n));
      const expS = n === 4 ? 6 : 5;
      const expInvF = [];
      let fact = 1n;
      let logFact = 0;
      for (let k = 1;; k++) {
          if (k > 1) {
              fact *= BigInt(k);
              logFact += Math.log2(k);
          }
          expInvF.push(vecLit(n, bnToExpansion(ratioBn(1, fact, fracBits), fracBits, n)));
          if (k * (expS + 1) + logFact >= targetBits)
              break;
      }
      const cosS = n === 2 ? 4 : 5;
      const cosInvEven = [];
      fact = 1n;
      logFact = 0;
      for (let k = 1;; k++) {
          const f2 = (2 * k - 1) * (2 * k);
          fact *= BigInt(f2);
          logFact += Math.log2(f2);
          cosInvEven.push(vecLit(n, bnToExpansion(ratioBn(1, fact, fracBits), fracBits, n)));
          if (k * (2 * cosS) + logFact >= targetBits)
              break;
      }
      const sinM = n === 2 ? 2 : (n === 3 ? 3 : 4);
      const invPow3Lit = vecLit(n, bnToExpansion(ratioBn(1, 3 ** sinM, fracBits), fracBits, n));
      const sinInvOdd = [];
      fact = 1n;
      logFact = 0;
      const sinMinBits = Math.floor(sinM * 3.1699);
      for (let k = 0;; k++) {
          if (k > 0) {
              const f2 = (2 * k) * (2 * k + 1);
              fact *= BigInt(f2);
              logFact += Math.log2(f2);
          }
          sinInvOdd.push(vecLit(n, bnToExpansion(ratioBn(1, fact, fracBits), fracBits, n)));
          if (k * sinMinBits + logFact >= targetBits)
              break;
      }
      const sqrtIters = n <= 3 ? 2 : 3;
      const logIters = n === 2 ? 2 : 2;
      bnToExpansion(ln2Bn(fracBits), fracBits, 2);
      let cmpBody = '';
      for (let i = 0; i < n; i++) {
          cmpBody += `  if (a[${i}] < b[${i}]) { return -1; }\n`;
          cmpBody += `  if (a[${i}] > b[${i}]) { return 1; }\n`;
      }
      const expHorner = [];
      expHorner.push(`  var y = ${expInvF[expInvF.length - 1]};`);
      for (let k = expInvF.length - 2; k >= 0; k--) {
          expHorner.push(`  y = add${tag}(mul${tag}(y, u), ${expInvF[k]});`);
      }
      expHorner.push(`  y = mul${tag}(y, u);`);
      const cosHorner = [];
      cosHorner.push(`  var v = ${cosInvEven[cosInvEven.length - 1]};`);
      for (let k = cosInvEven.length - 2; k >= 0; k--) {
          cosHorner.push(`  v = sub${tag}(${cosInvEven[k]}, mul${tag}(v, u2));`);
      }
      cosHorner.push(`  v = mul${tag}(v, u2);`);
      const sinHorner = [];
      sinHorner.push(`  var s = ${sinInvOdd[sinInvOdd.length - 1]};`);
      for (let k = sinInvOdd.length - 2; k >= 0; k--) {
          sinHorner.push(`  s = sub${tag}(${sinInvOdd[k]}, mul${tag}(s, u2));`);
      }
      sinHorner.push(`  s = mul${tag}(s, u);`);
      let largeTrigLines = '';
      for (let i = 0; i < n; i++) {
          largeTrigLines += `    let q${i} = round(qv[${i}]);\n`;
          largeTrigLines += `    if (q${i} != 0.0) {\n`;
          largeTrigLines += `      r = sub${tag}(r, mul${tag}(halfPi, ${scalarVec(n, `q${i}`)}));\n`;
          largeTrigLines += `      if (bitcast<f32>(bitcast<u32>(q${i}) & 0x7fffffffu) < 33554432.0) { qi = qi + (i32(q${i}) & 3); }\n`;
          largeTrigLines += `    }\n`;
      }
      let zeroLowerLimbs = '';
      for (let i = 1; i < n; i++) {
          zeroLowerLimbs += ` && b[${i}] == 0.0`;
      }
      return `
fn cmp${tag}(a: ${V}, b: ${V}) -> i32 {
${cmpBody}  return 0;
}

fn neg${tag}(a: ${V}) -> ${V} { return -a; }

fn sign${tag}(a: ${V}) -> i32 {
  return cmp${tag}(a, ${zeros(n)});
}

fn abs${tag}(a: ${V}) -> ${V} {
  if (sign${tag}(a) < 0) { return neg${tag}(a); }
  return a;
}

fn max${tag}(a: ${V}, b: ${V}) -> ${V} {
  if (a[0] != a[0]) { return a; }
  if (b[0] != b[0]) { return b; }
  if (cmp${tag}(a, b) >= 0) { return a; }
  return b;
}

fn min${tag}(a: ${V}, b: ${V}) -> ${V} {
  if (a[0] != a[0]) { return a; }
  if (b[0] != b[0]) { return b; }
  if (cmp${tag}(a, b) <= 0) { return a; }
  return b;
}

fn inv${tag}(a: ${V}) -> ${V} {
  return div${tag}(${one(n)}, a);
}

fn sqr${tag}(a: ${V}) -> ${V} {
  return mul${tag}(a, a);
}

fn nanF32_${tag}() -> f32 { var u = 0x7fc00000u; return bitcast<f32>(u); }
fn infF32_${tag}(neg: bool) -> f32 { var u = select(0x7f800000u, 0xff800000u, neg); return bitcast<f32>(u); }

fn sqrt${tag}(a: ${V}) -> ${V} {
  if (a[0] != a[0] || sign${tag}(a) < 0) { return ${nanVec(n, tag)}; }
  if (sign${tag}(a) == 0) { return ${zeros(n)}; }
  if (bitcast<u32>(a[0]) == 0x7f800000u) { return a; }
  let fr = frexp(a[0]);
  var k = fr.exp - (fr.exp & 1);
  let scaled = ${scalePow2(n, 'a', '-k')};
  var r0 = inverseSqrt(scaled[0]);
  r0 = mul11(0.5, mul11(r0, sub11(3.0, mul11(scaled[0], mul11(r0, r0)))));
  var r = ${scalarVec(n, 'r0')};
  for (var i = 0; i < ${sqrtIters}; i++) {
    let err = sub${tag}(${one(n)}, mul${tag}(scaled, mul${tag}(r, r)));
    r = add${tag}(r, ${scalePow2(n, `mul${tag}(r, err)`, '-1')});
  }
  let y = mul${tag}(scaled, r);
  return ${scalePow2(n, 'y', 'k / 2')};
}

fn exp${tag}(a: ${V}) -> ${V} {
  if (a[0] != a[0]) { return ${nanVec(n, tag)}; }
  if (a[0] > 88.72283935546875) { return ${infVec(n, tag, false)}; }
  if (a[0] < -103.97208404541016) { return ${zeros(n)}; }
  if (sign${tag}(a) == 0) { return ${one(n)}; }
  let ln2 = ${ln2Lit};
  let k = round(mul11(a[0], 1.4426950408889634));
  var r = a;
  if (k != 0.0) {
    r = sub${tag}(a, mul${tag}(ln2, ${scalarVec(n, 'k')}));
  }
  let u = ${scalePow2(n, 'r', `${-expS}`)};
${expHorner.join('\n')}
  for (var i = 0; i < ${expS}; i++) {
    y = add${tag}(${scalePow2(n, 'y', '1')}, mul${tag}(y, y));
  }
  y = add${tag}(y, ${one(n)});
  let ki = i32(k);
  let k1 = ki / 2;
  let k2 = ki - k1;
  return ${scalePow2(n, scalePow2(n, 'y', 'k1'), 'k2')};
}

fn logSeed${tag}(m: f32) -> f32 {
  let u = div11(sub11(m, 1.0), add11(m, 1.0));
  let u2 = mul11(u, u);
  var s = div11(1.0, 9.0);
  s = add11(mul11(s, u2), div11(1.0, 7.0));
  s = add11(mul11(s, u2), div11(1.0, 5.0));
  s = add11(mul11(s, u2), div11(1.0, 3.0));
  s = add11(mul11(s, u2), 1.0);
  return mul11(mul11(2.0, u), s);
}

fn log${tag}(a: ${V}) -> ${V} {
  if (a[0] != a[0] || sign${tag}(a) < 0) { return ${nanVec(n, tag)}; }
  if (sign${tag}(a) == 0) { return ${infVec(n, tag, true)}; }
  if (bitcast<u32>(a[0]) == 0x7f800000u) { return a; }
  let fr = frexp(a[0]);
  var e = fr.exp;
  var m = ${scalePow2(n, 'a', '-e')};
  if (m[0] < 0.7071067811865476) {
    m = ${scalePow2(n, 'm', '1')};
    e = e - 1;
  }
  let d = sub${tag}(m, ${one(n)});
  var y: ${V};
  if (bitcast<f32>(bitcast<u32>(d[0]) & 0x7fffffffu) < 1e-3) {
    y = ${scalarVec(n, 'mul11(d[0], sub11(1.0, mul11(0.5, d[0])))')};
  } else {
    y = ${scalarVec(n, `logSeed${tag}(m[0])`)};
  }
  let twoThirds = ${twoThirdsLit};
  for (var i = 0; i < ${logIters}; i++) {
    let ey = exp${tag}(y);
    let num = sub${tag}(m, ey);
    if (sign${tag}(num) == 0) { break; }
    let r = div${tag}(num, add${tag}(m, ey));
    let r3 = mul${tag}(mul${tag}(r, r), r);
    y = add${tag}(y, add${tag}(${scalePow2(n, 'r', '1')}, mul${tag}(twoThirds, r3)));
  }
  if (e != 0) {
    let ln2 = ${ln2Lit};
    y = add${tag}(y, mul${tag}(ln2, ${scalarVec(n, 'f32(e)')}));
  }
  return y;
}

fn cosReduced${tag}(r: ${V}) -> ${V} {
  let u = ${scalePow2(n, 'r', `${-cosS}`)};
  let u2 = mul${tag}(u, u);
${cosHorner.join('\n')}
  for (var i = 0; i < ${cosS}; i++) {
    v = sub${tag}(${scalePow2(n, 'v', '2')}, ${scalePow2(n, `mul${tag}(v, v)`, '1')});
  }
  return sub${tag}(${one(n)}, v);
}

fn sinReduced${tag}(r: ${V}) -> ${V} {
  let u = mul${tag}(r, ${invPow3Lit});
  let u2 = mul${tag}(u, u);
${sinHorner.join('\n')}
  let three = ${scalarVec(n, '3.0')};
  for (var i = 0; i < ${sinM}; i++) {
    let s3 = mul${tag}(mul${tag}(s, s), s);
    s = sub${tag}(mul${tag}(three, s), ${scalePow2(n, 's3', '2')});
  }
  return s;
}

fn trigCore${tag}(a: ${V}, wantCos: bool) -> ${V} {
  if (a[0] != a[0] || (bitcast<u32>(a[0]) & 0x7f800000u) == 0x7f800000u) {
    return ${nanVec(n, tag)};
  }
  if (sign${tag}(a) == 0) { return select(${zeros(n)}, ${one(n)}, wantCos); }
  let halfPi = ${halfPiLit};
  let quarterPi = ${quarterPiLit};
  var r = a;
  var qi = 0i;
  if (bitcast<f32>(bitcast<u32>(a[0]) & 0x7fffffffu) < 8388608.0) {
    let q = round(mul11(a[0], 0.6366197723675814));
    qi = i32(q);
    if (q != 0.0) {
      r = sub${tag}(a, mul${tag}(halfPi, ${scalarVec(n, 'q')}));
    }
  } else {
    let qv = div${tag}(a, halfPi);
${largeTrigLines}  }
  for (var adj = 0; adj < 2; adj++) {
    if (cmp${tag}(r, quarterPi) > 0) {
      r = sub${tag}(r, halfPi);
      qi = qi + 1;
    } else if (cmp${tag}(r, neg${tag}(quarterPi)) < 0) {
      r = add${tag}(r, halfPi);
      qi = qi - 1;
    }
  }
  let quad = qi & 3;
  let eff = select(quad, (quad + 1) & 3, wantCos);
  var res: ${V};
  if ((eff & 1) != 0) {
    res = cosReduced${tag}(r);
  } else {
    res = sinReduced${tag}(r);
  }
  if ((eff & 2) != 0) { res = neg${tag}(res); }
  return res;
}

fn sin${tag}(a: ${V}) -> ${V} { return trigCore${tag}(a, false); }
fn cos${tag}(a: ${V}) -> ${V} { return trigCore${tag}(a, true); }

fn pow${tag}(a: ${V}, b: ${V}) -> ${V} {
  if (sign${tag}(b) == 0) { return ${one(n)}; }
  if (a[0] != a[0] || b[0] != b[0]) { return ${nanVec(n, tag)}; }
  if (cmp${tag}(a, ${one(n)}) == 0) { return ${one(n)}; }
  let bAbs = bitcast<f32>(bitcast<u32>(b[0]) & 0x7fffffffu);
  if (b[0] == trunc(b[0]) && bAbs < 16777216.0${zeroLowerLimbs}) {
    let negExp = b[0] < 0.0;
    var k = u32(bAbs);
    var base = a;
    var res = ${one(n)};
    loop {
      if (k == 0u) { break; }
      if ((k & 1u) != 0u) { res = mul${tag}(res, base); }
      k = k >> 1u;
      if (k > 0u) { base = mul${tag}(base, base); }
    }
    if (negExp) { return inv${tag}(res); }
    return res;
  }
  if (sign${tag}(a) == 0) {
    if (sign${tag}(b) < 0) { return ${infVec(n, tag, false)}; }
    return ${zeros(n)};
  }
  if (sign${tag}(a) < 0) { return ${nanVec(n, tag)}; }
  return exp${tag}(mul${tag}(b, log${tag}(a)));
}
`;
  }
  function fixedMath(limbs) {
      const n = Number(limbs);
      if (!Number.isInteger(n) || n < 1) {
          throw new Error('fixedMath: limb count must be a positive integer');
      }
      const width = n * 32;
      const fracBits = width + 48;
      const piVal = piBn(fracBits);
      const piExpr = bnToFixedWgsl(piVal, fracBits, n);
      const halfPiExpr = bnToFixedWgsl(piVal >> 1n, fracBits, n);
      const quarterPiExpr = bnToFixedWgsl(piVal >> 2n, fracBits, n);
      const ln2Val = ln2Bn(fracBits);
      const ln2Expr = bnToFixedWgsl(ln2Val, fracBits, n);
      const halfLn2Expr = bnToFixedWgsl(ln2Val >> 1n, fracBits, n);
      const twoThirdsExpr = bnToFixedWgsl(ratioBn(2, 3, fracBits), fracBits, n);
      let sqrtIters = 1;
      for (let correct = 22; correct < width + 8; correct *= 2)
          sqrtIters++;
      const expS = width <= 128 ? 6 : (width <= 512 ? 8 : 10);
      let expMaxK = 2;
      for (let logF = 0;; expMaxK++) {
          logF += Math.log2(expMaxK);
          if (expMaxK * (expS + 1) + logF >= width + 24)
              break;
      }
      let logIters = 1;
      for (let correct = 22; correct < width + 8; correct *= 5)
          logIters++;
      const cosS = width <= 128 ? 5 : (width <= 512 ? 6 : 7);
      let cosMaxK = 1;
      for (let logF = 0;; cosMaxK++) {
          logF += Math.log2((2 * cosMaxK - 1) * (2 * cosMaxK));
          if (cosMaxK * (2 * cosS) + logF >= width + 24)
              break;
      }
      const sinM = width <= 128 ? 3 : (width <= 512 ? 4 : 5);
      const sinPow3 = 3 ** sinM;
      let sinMaxK = 1;
      for (let logF = 0;; sinMaxK++) {
          logF += Math.log2((2 * sinMaxK) * (2 * sinMaxK + 1));
          if (sinMaxK * Math.floor(sinM * 3.1699) + logF >= width + 24)
              break;
      }
      return `
fn fixedCmp(a: Real, b: Real) -> i32 {
  if (a.sign == 0 && b.sign == 0) { return 0; }
  if (a.sign != b.sign) { return select(-1, 1, a.sign > b.sign); }
  let c = fixedCmpAbs(a, b);
  if (a.sign < 0) { return -c; }
  return c;
}

fn neg(a: Real) -> Real {
  var r = a;
  r.sign = -r.sign;
  return r;
}

fn abs(a: Real) -> Real {
  var r = a;
  if (r.sign < 0) { r.sign = 1; }
  return r;
}

fn sign(a: Real) -> i32 { return a.sign; }

fn max(a: Real, b: Real) -> Real {
  if (fixedCmp(a, b) >= 0) { return a; }
  return b;
}

fn min(a: Real, b: Real) -> Real {
  if (fixedCmp(a, b) <= 0) { return a; }
  return b;
}

fn inv(a: Real) -> Real { return fixedInv(a); }

fn fixedFromI32(v: i32) -> Real {
  if (v == 0) { return fixedZero(); }
  var r = fixedZero();
  var mag: u32;
  if (v < 0) {
    r.sign = -1;
    mag = u32(-(v + 1)) + 1u;
  } else {
    r.sign = 1;
    mag = u32(v);
  }
  r.d[${n - 1}u] = mag;
  r.exp = 32;
  fixedNorm(&r);
  return r;
}

fn fixedDivU32(a: Real, k: u32) -> Real {
  if (a.sign == 0 || k == 0u) { return fixedZero(); }
  if (k == 1u) { return a; }
  var q = array<u32, ${n}>();
  var rem = 0u;
  for (var i = ${n - 1}i; i >= 0i; i--) {
    let cur = a.d[u32(i)];
    let vhi = (rem << 16u) | (cur >> 16u);
    let qhi = vhi / k;
    rem = vhi - qhi * k;
    let vlo = (rem << 16u) | (cur & 0xffffu);
    let qlo = vlo / k;
    rem = vlo - qlo * k;
    q[u32(i)] = (qhi << 16u) | qlo;
  }
  let ehi = rem << 16u;
  let eqhi = ehi / k;
  rem = ehi - eqhi * k;
  let elo = rem << 16u;
  let eqlo = elo / k;
  let qExtra = (eqhi << 16u) | eqlo;
  var r = Real(a.sign, a.exp, q);
  let z = countLeadingZeros(r.d[${n - 1}u]);
  if (z > 0u && z < 32u) {
    fixedShlBits(&r.d, z);
    r.d[0u] = r.d[0u] | (qExtra >> (32u - z));
    r.exp -= i32(z);
  } else if (z == 32u) {
    fixedNorm(&r);
  }
  return r;
}

fn fixedPi() -> Real { return ${piExpr}; }
fn fixedHalfPi() -> Real { return ${halfPiExpr}; }
fn fixedQuarterPi() -> Real { return ${quarterPiExpr}; }
fn fixedLn2() -> Real { return ${ln2Expr}; }
fn fixedHalfLn2() -> Real { return ${halfLn2Expr}; }
fn fixedTwoThirds() -> Real { return ${twoThirdsExpr}; }

fn sqrt(a: Real) -> Real {
  if (a.sign <= 0) { return fixedZero(); }
  var e = a.exp;
  var m = a;
  m.exp = 0;
  if ((e & 1) != 0) {
    m.exp = 1;
    e = e - 1;
  }
  var r = fromF32(inverseSqrt(toF32(m)));
  let three = fromF32(3.0);
  for (var i = 0; i < ${sqrtIters}; i++) {
    let mr2 = mul(m, fixedSqr(r));
    r = mul(r, sub(three, mr2));
    if (r.sign != 0) { r.exp -= 1; }
  }
  var res = mul(m, r);
  if (res.sign != 0) { res.exp += e / 2; }
  return res;
}

fn exp(a: Real) -> Real {
  let one = fromF32(1.0);
  if (a.sign == 0) { return one; }
  if (a.exp > 28) {
    if (a.sign < 0) { return fixedZero(); }
    return one;
  }
  let ln2 = fixedLn2();
  let halfLn2 = fixedHalfLn2();
  var k = i32(round(toF32(a) * 1.4426950408889634));
  var r = a;
  if (k != 0) {
    r = sub(a, mul(ln2, fixedFromI32(k)));
  }
  for (var adj = 0; adj < 2; adj++) {
    if (fixedCmp(r, halfLn2) > 0) {
      r = sub(r, ln2);
      k = k + 1;
    } else if (fixedCmp(r, neg(halfLn2)) < 0) {
      r = add(r, ln2);
      k = k - 1;
    }
  }
  var u = r;
  if (u.sign != 0) { u.exp -= ${expS}; }
  var term = u;
  var y = u;
  for (var j = 2u; j <= ${expMaxK}u; j++) {
    term = fixedDivU32(mul(term, u), j);
    y = add(y, term);
    if (term.sign == 0 || term.exp < y.exp - ${width + 4}) { break; }
  }
  for (var i = 0; i < ${expS}; i++) {
    let y2 = fixedSqr(y);
    var twoY = y;
    if (twoY.sign != 0) { twoY.exp += 1; }
    y = add(twoY, y2);
  }
  y = add(y, one);
  if (y.sign != 0) { y.exp += k; }
  return y;
}

fn fixedLogSeed(m: f32) -> f32 {
  let u = (m - 1.0) / (m + 1.0);
  let u2 = u * u;
  var s = 1.0 / 9.0;
  s = s * u2 + 1.0 / 7.0;
  s = s * u2 + 1.0 / 5.0;
  s = s * u2 + 1.0 / 3.0;
  s = s * u2 + 1.0;
  return 2.0 * u * s;
}

fn log(a: Real) -> Real {
  if (a.sign <= 0) { return fixedZero(); }
  let one = fromF32(1.0);
  var e = a.exp;
  var m = a;
  m.exp = 0;
  if (toF32(m) < 0.7071067811865476) {
    m.exp = 1;
    e = e - 1;
  }
  let d = sub(m, one);
  var y: Real;
  if (d.sign == 0) {
    y = fixedZero();
  } else {
    if (d.exp < -10) {
      var d2 = fixedSqr(d);
      if (d2.sign != 0) { d2.exp -= 1; }
      y = sub(d, d2);
    } else {
      y = fromF32(fixedLogSeed(toF32(m)));
    }
    let twoThirds = fixedTwoThirds();
    for (var i = 0; i < ${logIters}; i++) {
      let ey = exp(y);
      let num = sub(m, ey);
      if (num.sign == 0) { break; }
      let r = div(num, add(m, ey));
      var step = r;
      if (step.sign != 0) { step.exp += 1; }
      if (r.sign != 0 && r.exp > -${width}) {
        let r3 = mul(fixedSqr(r), r);
        step = add(step, mul(twoThirds, r3));
      }
      y = add(y, step);
      if (r.sign == 0 || r.exp <= -${width}) { break; }
    }
  }
  if (e != 0) {
    y = add(y, mul(fixedLn2(), fixedFromI32(e)));
  }
  return y;
}

fn fixedCosReduced(r: Real) -> Real {
  let one = fromF32(1.0);
  if (r.sign == 0) { return one; }
  var u = r;
  u.exp -= ${cosS};
  let u2 = fixedSqr(u);
  var term = u2;
  if (term.sign != 0) { term.exp -= 1; }
  var v = term;
  for (var k = 2u; k <= ${cosMaxK}u; k++) {
    term = neg(fixedDivU32(mul(term, u2), (2u * k - 1u) * (2u * k)));
    v = add(v, term);
    if (term.sign == 0 || term.exp < v.exp - ${width + 4}) { break; }
  }
  for (var i = 0; i < ${cosS}; i++) {
    var v4 = v;
    if (v4.sign != 0) { v4.exp += 2; }
    var v2 = fixedSqr(v);
    if (v2.sign != 0) { v2.exp += 1; }
    v = sub(v4, v2);
  }
  return sub(one, v);
}

fn fixedSinReduced(r: Real) -> Real {
  if (r.sign == 0) { return fixedZero(); }
  let u = fixedDivU32(r, ${sinPow3}u);
  let u2 = fixedSqr(u);
  var term = u;
  var s = u;
  for (var k = 1u; k <= ${sinMaxK}u; k++) {
    term = neg(fixedDivU32(mul(term, u2), (2u * k) * (2u * k + 1u)));
    s = add(s, term);
    if (term.sign == 0 || term.exp < s.exp - ${width + 4}) { break; }
  }
  let three = fromF32(3.0);
  for (var i = 0; i < ${sinM}; i++) {
    var s3 = mul(fixedSqr(s), s);
    if (s3.sign != 0) { s3.exp += 2; }
    s = sub(mul(three, s), s3);
  }
  return s;
}

struct FixedRoundedInt {
  val: Real,
  quad: i32,
}

fn fixedRoundToInt(x: Real) -> FixedRoundedInt {
  if (x.sign == 0 || x.exp < 0) { return FixedRoundedInt(fixedZero(), 0); }
  if (x.exp == 0) {
    var one = fromF32(1.0);
    one.sign = x.sign;
    return FixedRoundedInt(one, x.sign & 3);
  }
  if (x.exp >= ${width}) {
    var q = 0i;
    if (x.exp == ${width}) { q = i32(x.d[0u] & 3u); }
    else if (x.exp == ${width + 1}) { q = i32((x.d[0u] & 1u) << 1u); }
    if (x.sign < 0) { q = -q; }
    return FixedRoundedInt(x, q & 3);
  }
  let fracBits = u32(${width} - x.exp);
  let halfIdx = fracBits - 1u;
  let roundUp = ((x.d[halfIdx >> 5u] >> (halfIdx & 31u)) & 1u) == 1u;
  var q = x;
  let limb = fracBits >> 5u;
  let rem = fracBits & 31u;
  for (var i = 0u; i < limb; i++) { q.d[i] = 0u; }
  if (rem > 0u) {
    q.d[limb] = q.d[limb] & (~((1u << rem) - 1u));
  }
  if (roundUp) {
    var cy = 1u << rem;
    var carry = 0u;
    let s0 = q.d[limb] + cy;
    carry = select(0u, 1u, s0 < q.d[limb]);
    q.d[limb] = s0;
    for (var i = limb + 1u; i < ${n}u; i++) {
      if (carry == 0u) { break; }
      let si = q.d[i] + 1u;
      carry = select(0u, 1u, si == 0u);
      q.d[i] = si;
    }
    if (carry != 0u) {
      for (var i = 0u; i < ${n}u; i++) { q.d[i] = 0u; }
      q.d[${n - 1}u] = 0x80000000u;
      q.exp += 1;
    }
  }
  let fb = u32(${width} - q.exp);
  var mod4 = 0u;
  if (fb < ${width}u) {
    let l0 = fb >> 5u;
    let b0 = fb & 31u;
    mod4 = (q.d[l0] >> b0) & 1u;
    if (fb + 1u < ${width}u) {
      let l1 = (fb + 1u) >> 5u;
      let b1 = (fb + 1u) & 31u;
      mod4 = mod4 | (((q.d[l1] >> b1) & 1u) << 1u);
    }
  }
  var qi = i32(mod4);
  if (q.sign < 0) { qi = -qi; }
  return FixedRoundedInt(q, qi & 3);
}

fn fixedTrigCore(a: Real, wantCos: bool) -> Real {
  if (a.sign == 0) {
    if (wantCos) { return fromF32(1.0); }
    return fixedZero();
  }
  let halfPi = fixedHalfPi();
  let quarterPi = fixedQuarterPi();
  var r = a;
  var quad = 0i;
  if (a.exp < 24) {
    var qi = i32(round(toF32(a) * 0.6366197723675814));
    if (qi != 0) {
      r = sub(a, mul(halfPi, fixedFromI32(qi)));
    }
    quad = qi & 3;
  } else {
    let qInfo = fixedRoundToInt(div(a, halfPi));
    r = sub(a, mul(qInfo.val, halfPi));
    quad = qInfo.quad;
  }
  for (var adj = 0; adj < 2; adj++) {
    if (fixedCmp(r, quarterPi) > 0) {
      r = sub(r, halfPi);
      quad = (quad + 1) & 3;
    } else if (fixedCmp(r, neg(quarterPi)) < 0) {
      r = add(r, halfPi);
      quad = (quad - 1) & 3;
    }
  }
  let eff = select(quad, (quad + 1) & 3, wantCos);
  var res: Real;
  if ((eff & 1) != 0) {
    res = fixedCosReduced(r);
  } else {
    res = fixedSinReduced(r);
  }
  if ((eff & 2) != 0) { res = neg(res); }
  return res;
}

fn sin(a: Real) -> Real { return fixedTrigCore(a, false); }
fn cos(a: Real) -> Real { return fixedTrigCore(a, true); }

fn pow(a: Real, b: Real) -> Real {
  let one = fromF32(1.0);
  if (b.sign == 0) { return one; }
  if (fixedCmp(a, one) == 0) { return one; }
  if (b.exp >= 1 && b.exp <= 30) {
    let shift = 32u - u32(b.exp);
    var isInt = (b.d[${n - 1}u] & ((1u << shift) - 1u)) == 0u;
    for (var i = 0u; i < ${n - 1}u; i++) {
      if (b.d[i] != 0u) { isInt = false; }
    }
    if (isInt) {
      var k = b.d[${n - 1}u] >> shift;
      var base = a;
      var res = one;
      loop {
        if (k == 0u) { break; }
        if ((k & 1u) != 0u) { res = mul(res, base); }
        k = k >> 1u;
        if (k > 0u) { base = fixedSqr(base); }
      }
      if (b.sign < 0) { return inv(res); }
      return res;
    }
  }
  if (a.sign <= 0) { return fixedZero(); }
  return exp(mul(b, log(a)));
}
`;
  }

  const CORE_F32_HW = `
fn add11(a: f32, b: f32) -> f32 { return a + b; }
fn sub11(a: f32, b: f32) -> f32 { return a - b; }
fn mul11(a: f32, b: f32) -> f32 { return a * b; }
fn div11(a: f32, b: f32) -> f32 { return a / b; }
`;
  const MATH_F32 = expansionMath(1);
  const PRELUDE_HW = CORE_F32_HW + F32_FMA_HW + MATH_F32;
  const PRELUDES_SW = {
      [GUARD_SELECT$1]: guardCore(GUARD_SELECT$1) + F32_FMA_SW + MATH_F32,
      [GUARD_BITCAST_XOR$1]: guardCore(GUARD_BITCAST_XOR$1) + F32_FMA_SW + MATH_F32,
  };
  function wgslF32$1(options) {
      return resolveFma(options) ? PRELUDE_HW : PRELUDES_SW[resolveGuard(options)];
  }

  const BODY_F32X2 = `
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
  function buildPreludes$2(guard) {
      const head = guardCore(guard) + FAST_TWO_SUM_WGSL + TWO_SUM_WGSL;
      return {
          hw: head + hwFmaBlock(guard) + BODY_F32X2,
          sw: head + SW_FMA + BODY_F32X2,
      };
  }
  const PRELUDES$2 = {
      [GUARD_SELECT$1]: buildPreludes$2(GUARD_SELECT$1),
      [GUARD_BITCAST_XOR$1]: buildPreludes$2(GUARD_BITCAST_XOR$1),
  };
  function wgslF32x2$1(options) {
      const entry = PRELUDES$2[resolveGuard(options)];
      return resolveFma(options) ? entry.hw : entry.sw;
  }

  const BODY_F32X3 = `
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
  function buildPreludes$1(guard) {
      const head = guardCore(guard) + FAST_TWO_SUM_WGSL + TWO_SUM_WGSL;
      return {
          hw: head + hwFmaBlock(guard) + BODY_F32X3,
          sw: head + SW_FMA + BODY_F32X3,
      };
  }
  const PRELUDES$1 = {
      [GUARD_SELECT$1]: buildPreludes$1(GUARD_SELECT$1),
      [GUARD_BITCAST_XOR$1]: buildPreludes$1(GUARD_BITCAST_XOR$1),
  };
  function wgslF32x3$1(options) {
      const entry = PRELUDES$1[resolveGuard(options)];
      return resolveFma(options) ? entry.hw : entry.sw;
  }

  const BODY_F32X4 = `
fn add44(X: vec4f, Y: vec4f) -> vec4f {
  var t = twoSum(X[0], Y[0]);
  var a = t[0];
  var b = t[1];
  t = twoSum(X[1], Y[1]);
  var c = t[0];
  var d = t[1];
  t = twoSum(X[2], Y[2]);
  var e = t[0];
  var f = t[1];
  t = twoSum(X[3], Y[3]);
  var g = t[0];
  var h = t[1];
  t = fastTwoSum(a, c);
  a = t[0];
  c = t[1];
  b = add11(b, h);
  t = twoSum(d, e);
  d = t[0];
  e = t[1];
  t = twoSum(f, g);
  f = t[0];
  g = t[1];
  t = twoSum(b, g);
  b = t[0];
  g = t[1];
  t = fastTwoSum(c, d);
  c = t[0];
  d = t[1];
  t = twoSum(e, f);
  e = t[0];
  f = t[1];
  t = fastTwoSum(a, c);
  a = t[0];
  c = t[1];
  t = fastTwoSum(d, e);
  d = t[0];
  e = t[1];
  t = twoSum(b, d);
  b = t[0];
  d = t[1];
  t = fastTwoSum(c, g);
  c = t[0];
  g = t[1];
  e = add11(e, f);
  t = twoSum(b, c);
  b = t[0];
  c = t[1];
  t = twoSum(d, e);
  d = t[0];
  e = t[1];
  t = fastTwoSum(a, b);
  a = t[0];
  b = t[1];
  t = twoSum(c, d);
  c = t[0];
  d = t[1];
  e = add11(e, g);
  t = fastTwoSum(b, c);
  b = t[0];
  c = t[1];
  t = twoSum(d, e);
  d = t[0];
  e = t[1];
  t = fastTwoSum(a, b);
  a = t[0];
  b = t[1];
  t = fastTwoSum(c, d);
  c = t[0];
  d = t[1];
  t = fastTwoSum(b, c);
  b = t[0];
  c = t[1];
  d = add11(d, e);
  t = fastTwoSum(a, b);
  a = t[0];
  b = t[1];
  t = fastTwoSum(c, d);
  c = t[0];
  d = t[1];
  t = fastTwoSum(b, c);
  b = t[0];
  c = t[1];
  t = fastTwoSum(c, d);
  return vec4f(a, b, t[0], t[1]);
}

fn sub44(X: vec4f, Y: vec4f) -> vec4f {
  return add44(X, -Y);
}

fn mul44(X: vec4f, Y: vec4f) -> vec4f {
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
  s = twoSum(e01, t[1]);
  e01 = s[0];
  var e10 = s[1];
  t = twoProd(X[0], Y[2]);
  var p02 = t[0];
  var e02 = t[1];
  t = twoProd(X[2], Y[0]);
  s = twoSum(p02, t[0]);
  p02 = s[0];
  var p20 = s[1];
  e02 = add11(e02, t[1]);
  var p03 = add11(mul11(X[0], Y[3]), mul11(X[3], Y[0]));
  var p12 = add11(mul11(X[1], Y[2]), mul11(X[2], Y[1]));
  s = twoSum(e00, p01);
  e00 = s[0];
  p01 = s[1];
  t = twoProd(X[1], Y[1]);
  s = twoSum(e01, t[0]);
  e01 = s[0];
  var p11 = s[1];
  e10 = add11(e10, e02);
  p20 = add11(p20, t[1]);
  p03 = add11(p03, p12);
  t = fastTwoSum(p00, e00);
  p00 = t[0];
  e00 = t[1];
  t = fastTwoSum(p01, p10);
  p01 = t[0];
  p10 = t[1];
  s = twoSum(e01, p02);
  e01 = s[0];
  p02 = s[1];
  e10 = add11(e10, p03);
  p11 = add11(p11, p20);
  s = twoSum(p01, e01);
  p01 = s[0];
  e01 = s[1];
  p10 = add11(p10, p11);
  e10 = add11(e10, p02);
  p10 = add11(p10, e01);
  s = twoSum(p01, p10);
  p01 = s[0];
  p10 = s[1];
  s = twoSum(e00, p01);
  e00 = s[0];
  p01 = s[1];
  p10 = add11(p10, e10);
  t = fastTwoSum(p00, e00);
  p00 = t[0];
  e00 = t[1];
  s = twoSum(p01, p10);
  p01 = s[0];
  p10 = s[1];
  s = twoSum(e00, p01);
  e00 = s[0];
  p01 = s[1];
  t = fastTwoSum(p00, e00);
  p00 = t[0];
  e00 = t[1];
  t = fastTwoSum(p01, p10);
  p01 = t[0];
  p10 = t[1];
  t = fastTwoSum(e00, p01);
  e00 = t[0];
  p01 = t[1];
  t = fastTwoSum(p00, e00);
  p00 = t[0];
  e00 = t[1];
  t = fastTwoSum(p01, p10);
  p01 = t[0];
  p10 = t[1];
  t = fastTwoSum(e00, p01);
  e00 = t[0];
  p01 = t[1];
  t = fastTwoSum(p01, p10);
  return vec4f(p00, e00, t[0], t[1]);
}

fn div22(X: vec2f, Y: vec2f) -> vec2f {
  let q1 = div11(X[0], Y[0]);
  let p = twoProd(q1, Y[0]);
  let r0 = sub11(sub11(X[0], p[0]), p[1]);
  let r1 = sub11(X[1], mul11(q1, Y[1]));
  let q2 = div11(add11(r0, r1), Y[0]);
  return twoSum(q1, q2);
}

fn div44(X: vec4f, Y: vec4f) -> vec4f {
  let u2 = div22(X.xy, Y.xy);
  let U = vec4f(u2, 0., 0.);
  let R = sub44(X, mul44(Y, U));
  let r2 = select(R.yz, R.xy, R[0] != 0.0);
  let corr = div22(r2, Y.xy);
  let U1 = add44(U, vec4f(corr, 0., 0.));
  let R2 = sub44(X, mul44(Y, U1));
  let rLead = select(R2[1], R2[0], R2[0] != 0.0);
  return add44(U1, vec4f(div11(rLead, Y[0]), 0., 0., 0.));
}
` + expansionMath(4);
  function buildPreludes(guard) {
      const head = guardCore(guard) + FAST_TWO_SUM_WGSL + TWO_SUM_WGSL;
      return {
          hw: head + hwFmaBlock(guard) + BODY_F32X4,
          sw: head + SW_FMA + BODY_F32X4,
      };
  }
  const PRELUDES = {
      [GUARD_SELECT$1]: buildPreludes(GUARD_SELECT$1),
      [GUARD_BITCAST_XOR$1]: buildPreludes(GUARD_BITCAST_XOR$1),
  };
  function wgslF32x4$1(options) {
      const entry = PRELUDES[resolveGuard(options)];
      return resolveFma(options) ? entry.hw : entry.sw;
  }

  const UNROLL_MAX = 20;
  const F32_U11_MAX = 320;
  function u11Params(k) {
      const b = 11;
      const B = 1 << b;
      const mask = B - 1;
      const M = Math.ceil((32 * k) / b);
      const Kstart = Math.max(0, Math.floor((32 * k - 1 - Math.ceil(Math.log2(M + 1))) / b) - 1);
      const outBitsStart = 32 * k - 1;
      const Kout = Math.floor(outBitsStart / b);
      const skipBits = outBitsStart - Kout * b;
      const Kmax = Math.min(2 * M - 2, Math.floor((64 * k - 1) / b));
      const needCarryDigit = (Kmax + 1) * b < 64 * k;
      return { b, B, mask, M, Kstart, Kout, skipBits, Kmax, needCarryDigit };
  }
  function newtonSchedule(n, targetBits) {
      const steps = [];
      let correct = n >= 2 ? 40 : 20;
      while (correct < targetBits) {
          const nextCorrect = correct * 2 - 1;
          const k = Math.min(n, Math.ceil((nextCorrect + 16) / 32));
          const kHalf = Math.min(n, Math.ceil((correct + 16) / 32));
          steps.push({ k, kHalf });
          correct = nextCorrect;
      }
      return { steps, finalCorrect: correct };
  }
  function emitShlBits(n) {
      if (n === 1) {
          return `fn fixedShlBits(dp: ptr<function, array<u32, 1>>, k: u32) {
  if (k == 0u) { return; }
  (*dp)[0u] = (*dp)[0u] << k;
}`;
      }
      if (n <= UNROLL_MAX) {
          const lines = [
              `fn fixedShlBits(dp: ptr<function, array<u32, ${n}>>, k: u32) {`,
              '  if (k == 0u) { return; }',
              '  let down = 32u - k;',
          ];
          for (let i = n - 1; i >= 1; i--) {
              lines.push(`  (*dp)[${i}u] = ((*dp)[${i}u] << k) | ((*dp)[${i - 1}u] >> down);`);
          }
          lines.push('  (*dp)[0u] = (*dp)[0u] << k;');
          lines.push('}');
          return lines.join('\n');
      }
      return `fn fixedShlBits(dp: ptr<function, array<u32, ${n}>>, k: u32) {
  if (k == 0u) { return; }
  let down = 32u - k;
  var prev = 0u;
  for (var i = 0u; i < ${n}u; i++) {
    let cur = (*dp)[i];
    (*dp)[i] = (cur << k) | prev;
    prev = cur >> down;
  }
}`;
  }
  function emitShlLimbs(n) {
      if (n === 1) {
          return `fn fixedShlLimbs(dp: ptr<function, array<u32, 1>>, limbs: u32) {
  if (limbs > 0u) { (*dp)[0u] = 0u; }
}`;
      }
      if (n <= UNROLL_MAX) {
          const zeroAll = Array.from({ length: n }, (_, i) => `(*dp)[${i}u] = 0u;`).join(' ');
          const lines = [
              `fn fixedShlLimbs(dp: ptr<function, array<u32, ${n}>>, limbs: u32) {`,
              '  if (limbs == 0u) { return; }',
              `  if (limbs >= ${n}u) { ${zeroAll} return; }`,
          ];
          for (let step = 1; step < n; step <<= 1) {
              const assigns = [];
              for (let i = n - 1; i >= step; i--)
                  assigns.push(`(*dp)[${i}u] = (*dp)[${i - step}u];`);
              for (let i = step - 1; i >= 0; i--)
                  assigns.push(`(*dp)[${i}u] = 0u;`);
              lines.push(`  if ((limbs & ${step}u) != 0u) { ${assigns.join(' ')} }`);
          }
          lines.push('}');
          return lines.join('\n');
      }
      return `fn fixedShlLimbs(dp: ptr<function, array<u32, ${n}>>, limbs: u32) {
  if (limbs == 0u) { return; }
  for (var i = ${n - 1}i; i >= 0i; i--) {
    let ui = u32(i);
    if (ui >= limbs) { (*dp)[ui] = (*dp)[ui - limbs]; }
    else { (*dp)[ui] = 0u; }
  }
}`;
  }
  function emitNorm(n) {
      if (n <= UNROLL_MAX) {
          const lines = ['fn fixedNorm(a: ptr<function, Real>) {', '  var limbShift = 0u;'];
          for (let i = n - 1; i >= 0; i--) {
              const kw = i === n - 1 ? 'if' : '} else if';
              lines.push(`  ${kw} ((*a).d[${i}u] != 0u) { limbShift = ${n - 1 - i}u;`);
          }
          lines.push('  } else {');
          lines.push('    (*a).sign = 0;');
          lines.push('    (*a).exp = 0;');
          lines.push('    return;');
          lines.push('  }');
          lines.push('  if (limbShift > 0u) {');
          lines.push('    fixedShlLimbs(&(*a).d, limbShift);');
          lines.push('    (*a).exp -= i32(limbShift) * 32i;');
          lines.push('  }');
          lines.push(`  let z = countLeadingZeros((*a).d[${n - 1}u]);`);
          lines.push('  if (z > 0u && z < 32u) {');
          lines.push('    fixedShlBits(&(*a).d, z);');
          lines.push('    (*a).exp -= i32(z);');
          lines.push('  }');
          lines.push('}');
          return lines.join('\n');
      }
      return `fn fixedNorm(a: ptr<function, Real>) {
  var top = -1i;
  for (var i = ${n - 1}i; i >= 0i; i--) {
    if ((*a).d[u32(i)] != 0u) { top = i; break; }
  }
  if (top < 0i) {
    (*a).sign = 0;
    (*a).exp = 0;
    return;
  }
  let limbShift = ${n - 1}i - top;
  if (limbShift > 0i) {
    fixedShlLimbs(&(*a).d, u32(limbShift));
    (*a).exp -= limbShift * 32i;
  }
  let z = countLeadingZeros((*a).d[${n - 1}u]);
  if (z > 0u && z < 32u) {
    fixedShlBits(&(*a).d, z);
    (*a).exp -= i32(z);
  }
}`;
  }
  function emitCmpAbs(n) {
      if (n <= UNROLL_MAX) {
          const lines = [
              'fn fixedCmpAbs(a: Real, b: Real) -> i32 {',
              '  if (a.sign == 0 && b.sign == 0) { return 0; }',
              '  if (a.sign == 0) { return -1; }',
              '  if (b.sign == 0) { return 1; }',
              '  if (a.exp != b.exp) { return select(-1, 1, a.exp > b.exp); }',
          ];
          for (let i = n - 1; i >= 0; i--) {
              lines.push(`  if (a.d[${i}u] != b.d[${i}u]) { return select(-1, 1, a.d[${i}u] > b.d[${i}u]); }`);
          }
          lines.push('  return 0;');
          lines.push('}');
          return lines.join('\n');
      }
      return `fn fixedCmpAbs(a: Real, b: Real) -> i32 {
  if (a.sign == 0 && b.sign == 0) { return 0; }
  if (a.sign == 0) { return -1; }
  if (b.sign == 0) { return 1; }
  if (a.exp != b.exp) { return select(-1, 1, a.exp > b.exp); }
  for (var i = ${n - 1}i; i >= 0i; i--) {
    let ua = a.d[u32(i)];
    let ub = b.d[u32(i)];
    if (ua != ub) { return select(-1, 1, ua > ub); }
  }
  return 0;
}`;
  }
  function emitAccumStep(ul, vl, outExpr, isSub, firstLimb, indent) {
      const op = isSub ? '-' : '+';
      const cmp = isSub ? '>' : '<';
      if (firstLimb) {
          return [
              `${indent}let rl = ${ul} ${op} ${vl};`,
              `${indent}cy = select(0u, 1u, rl ${cmp} ${ul});`,
              `${indent}${outExpr} = rl;`,
          ];
      }
      return [
          `${indent}let sl = ${ul} ${op} ${vl};`,
          `${indent}let c1 = select(0u, 1u, sl ${cmp} ${ul});`,
          `${indent}let rl = sl ${op} cy;`,
          `${indent}let c2 = select(0u, 1u, rl ${cmp} sl);`,
          `${indent}${outExpr} = rl;`,
          `${indent}cy = c1 | c2;`,
      ];
  }
  function emitAddSubEdiff0(n, isSub, indent) {
      const op = isSub ? '-' : '+';
      const cmp = isSub ? '>' : '<';
      const lines = [];
      if (n <= UNROLL_MAX) {
          for (let i = 0; i < n; i++) {
              lines.push(`${indent}{`);
              lines.push(`${indent}  let ul = r.d[${i}u];`);
              lines.push(...emitAccumStep('ul', `lo.d[${i}u]`, `r.d[${i}u]`, isSub, i === 0, indent + '  '));
              lines.push(`${indent}}`);
          }
      }
      else {
          lines.push(`${indent}for (var i = 0u; i < ${n}u; i++) {`);
          lines.push(`${indent}  let ul = r.d[i];`);
          lines.push(`${indent}  let sl = ul ${op} lo.d[i];`);
          lines.push(`${indent}  let c1 = select(0u, 1u, sl ${cmp} ul);`);
          lines.push(`${indent}  let rl = sl ${op} cy;`);
          lines.push(`${indent}  let c2 = select(0u, 1u, rl ${cmp} sl);`);
          lines.push(`${indent}  r.d[i] = rl;`);
          lines.push(`${indent}  cy = c1 | c2;`);
          lines.push(`${indent}}`);
      }
      return lines.join('\n');
  }
  function emitAddSubEdiffPos(n, isSub, indent) {
      const op = isSub ? '-' : '+';
      const cmp = isSub ? '>' : '<';
      const lines = [];
      if (n <= UNROLL_MAX) {
          if (n === 1) {
              lines.push(`${indent}{`);
              lines.push(`${indent}  let ul = r.d[0u];`);
              lines.push(`${indent}  let vl = lo.d[0u] >> ediff;`);
              lines.push(...emitAccumStep('ul', 'vl', 'r.d[0u]', isSub, true, indent + '  '));
              lines.push(`${indent}}`);
              return lines.join('\n');
          }
          lines.push(`${indent}let limb = ediff >> 5u;`);
          lines.push(`${indent}let rem = ediff & 31u;`);
          for (let i = 0; i < n; i++)
              lines.push(`${indent}var l_${i} = lo.d[${i}u];`);
          lines.push(`${indent}if (limb > 0u) {`);
          for (let step = 1; step < n; step <<= 1) {
              const assigns = [];
              for (let i = 0; i < n - step; i++)
                  assigns.push(`l_${i} = l_${i + step};`);
              for (let i = n - step; i < n; i++)
                  assigns.push(`l_${i} = 0u;`);
              lines.push(`${indent}  if ((limb & ${step}u) != 0u) { ${assigns.join(' ')} }`);
          }
          lines.push(`${indent}}`);
          lines.push(`${indent}if (rem > 0u) {`);
          lines.push(`${indent}  let up = 32u - rem;`);
          for (let i = 0; i < n - 1; i++) {
              lines.push(`${indent}  l_${i} = (l_${i} >> rem) | (l_${i + 1} << up);`);
          }
          lines.push(`${indent}  l_${n - 1} = l_${n - 1} >> rem;`);
          lines.push(`${indent}}`);
          for (let i = 0; i < n; i++) {
              lines.push(`${indent}{`);
              lines.push(`${indent}  let ul = r.d[${i}u];`);
              lines.push(...emitAccumStep('ul', `l_${i}`, `r.d[${i}u]`, isSub, i === 0, indent + '  '));
              lines.push(`${indent}}`);
          }
          return lines.join('\n');
      }
      lines.push(`${indent}if (ediff < 32u) {`);
      lines.push(`${indent}  let up = 32u - ediff;`);
      lines.push(`${indent}  for (var i = 0u; i < ${n}u; i++) {`);
      lines.push(`${indent}    let ul = r.d[i];`);
      lines.push(`${indent}    var vl = lo.d[i] >> ediff;`);
      lines.push(`${indent}    if (i + 1u < ${n}u) { vl = vl | (lo.d[i + 1u] << up); }`);
      lines.push(`${indent}    let sl = ul ${op} vl;`);
      lines.push(`${indent}    let c1 = select(0u, 1u, sl ${cmp} ul);`);
      lines.push(`${indent}    let rl = sl ${op} cy;`);
      lines.push(`${indent}    let c2 = select(0u, 1u, rl ${cmp} sl);`);
      lines.push(`${indent}    r.d[i] = rl;`);
      lines.push(`${indent}    cy = c1 | c2;`);
      lines.push(`${indent}  }`);
      lines.push(`${indent}} else {`);
      lines.push(`${indent}  let limb = ediff >> 5u;`);
      lines.push(`${indent}  let rem = ediff & 31u;`);
      lines.push(`${indent}  let up = 32u - rem;`);
      lines.push(`${indent}  for (var i = 0u; i < ${n}u; i++) {`);
      lines.push(`${indent}    let j = i + limb;`);
      lines.push(`${indent}    var vl = 0u;`);
      lines.push(`${indent}    if (j < ${n}u) {`);
      lines.push(`${indent}      if (rem == 0u) {`);
      lines.push(`${indent}        vl = lo.d[j];`);
      lines.push(`${indent}      } else {`);
      lines.push(`${indent}        vl = lo.d[j] >> rem;`);
      lines.push(`${indent}        if (j + 1u < ${n}u) { vl = vl | (lo.d[j + 1u] << up); }`);
      lines.push(`${indent}      }`);
      lines.push(`${indent}    }`);
      lines.push(`${indent}    let ul = r.d[i];`);
      lines.push(`${indent}    let sl = ul ${op} vl;`);
      lines.push(`${indent}    let c1 = select(0u, 1u, sl ${cmp} ul);`);
      lines.push(`${indent}    let rl = sl ${op} cy;`);
      lines.push(`${indent}    let c2 = select(0u, 1u, rl ${cmp} sl);`);
      lines.push(`${indent}    r.d[i] = rl;`);
      lines.push(`${indent}    cy = c1 | c2;`);
      lines.push(`${indent}  }`);
      lines.push(`${indent}}`);
      return lines.join('\n');
  }
  function emitShr1WithCarry(n) {
      if (n === 1) {
          return '    r.d[0u] = (r.d[0u] >> 1u) | 0x80000000u;';
      }
      if (n <= UNROLL_MAX) {
          const lines = [];
          for (let i = 0; i < n - 1; i++) {
              lines.push(`    r.d[${i}u] = (r.d[${i}u] >> 1u) | (r.d[${i + 1}u] << 31u);`);
          }
          lines.push(`    r.d[${n - 1}u] = (r.d[${n - 1}u] >> 1u) | 0x80000000u;`);
          return lines.join('\n');
      }
      return `    var nextBit = 1u;
    for (var i = ${n - 1}i; i >= 0i; i--) {
      let cur = r.d[u32(i)];
      r.d[u32(i)] = (cur >> 1u) | (nextBit << 31u);
      nextBit = cur & 1u;
    }`;
  }
  function emitShl1WithGuardBit(n, off, guardExpr) {
      const k = n - off;
      if (k === 1) {
          return `      r.d[${off}u] = (r.d[${off}u] << 1u) | ${guardExpr};`;
      }
      if (k <= UNROLL_MAX) {
          const lines = [];
          for (let i = n - 1; i >= off + 1; i--) {
              lines.push(`      r.d[${i}u] = (r.d[${i}u] << 1u) | (r.d[${i - 1}u] >> 31u);`);
          }
          lines.push(`      r.d[${off}u] = (r.d[${off}u] << 1u) | ${guardExpr};`);
          return lines.join('\n');
      }
      return `      var prev = ${guardExpr};
      for (var i = ${off}u; i < ${n}u; i++) {
        let cur = r.d[i];
        r.d[i] = (cur << 1u) | prev;
        prev = cur >> 31u;
      }`;
  }
  function emitToF32Sticky(n) {
      if (n === 1)
          return '';
      if (n <= UNROLL_MAX) {
          const loChecksZ0 = Array.from({ length: n - 1 }, (_, i) => `a.d[${i}u]`).join(' | ');
          const loChecksZp = n > 2
              ? `    if ((${Array.from({ length: n - 2 }, (_, i) => `a.d[${i}u]`).join(' | ')}) != 0u) { sticky = true; }\n`
              : '';
          return `  if (z > 0u) {
    let prev = a.d[${n - 2}u];
    head = head | (prev >> (32u - z));
    if ((prev & ((1u << z) - 1u)) != 0u) { sticky = true; }
${loChecksZp}  } else {
    if ((${loChecksZ0}) != 0u) { sticky = true; }
  }`;
      }
      return `  if (z > 0u) {
    let prev = a.d[${n - 2}u];
    head = head | (prev >> (32u - z));
    if ((prev & ((1u << z) - 1u)) != 0u) { sticky = true; }
    for (var i = 0u; i < ${n - 2}u; i++) {
      if (a.d[i] != 0u) { sticky = true; }
    }
  } else {
    for (var i = 0u; i < ${n - 1}u; i++) {
      if (a.d[i] != 0u) { sticky = true; }
    }
  }`;
  }
  function emitDot4SumU32(pairs) {
      if (pairs.length === 0)
          return '0u';
      const chunks = [];
      for (let idx = 0; idx < pairs.length; idx += 4) {
          const slice = pairs.slice(idx, idx + 4);
          if (slice.length === 4) {
              chunks.push(`u32(dot(vec4f(${slice.map(p => p[0]).join(', ')}), vec4f(${slice.map(p => p[1]).join(', ')})))`);
          }
          else if (slice.length === 3) {
              chunks.push(`u32(dot(vec3f(${slice.map(p => p[0]).join(', ')}), vec3f(${slice.map(p => p[1]).join(', ')})))`);
          }
          else if (slice.length === 2) {
              chunks.push(`u32(dot(vec2f(${slice.map(p => p[0]).join(', ')}), vec2f(${slice.map(p => p[1]).join(', ')})))`);
          }
          else {
              chunks.push(`u32(${slice[0][0]} * ${slice[0][1]})`);
          }
      }
      return chunks.join(' + ');
  }
  function emitU11Mul(n, k, isSqr) {
      const off = n - k;
      const fnHead = isSqr
          ? 'fn fixedSqr(a: Real) -> Real {'
          : (k === n ? 'fn mul(a: Real, b: Real) -> Real {' : `fn fixedMulTop${k}(a: Real, b: Real) -> Real {`);
      const zeroGuard = isSqr
          ? 'if (a.sign == 0) { return fixedZero(); }'
          : 'if (a.sign == 0 || b.sign == 0) { return fixedZero(); }';
      const signExpr = isSqr ? '1' : 'a.sign * b.sign';
      const expExpr = isSqr ? 'a.exp + a.exp' : 'a.exp + b.exp';
      if (k === 1) {
          const body = isSqr
              ? `  let a0 = a.d[${off}u] & 0xffffu;
  let a1 = a.d[${off}u] >> 16u;
  let p00 = a0 * a0;
  let p01 = a0 * a1;
  let p11 = a1 * a1;
  var s0 = p00 & 0xffffu;
  var s1 = (p00 >> 16u) + ((p01 & 0xffffu) << 1u);
  var s2 = ((p01 >> 16u) << 1u) + (p11 & 0xffffu);
  var s3 = p11 >> 16u;`
              : `  let a0 = a.d[${off}u] & 0xffffu;
  let a1 = a.d[${off}u] >> 16u;
  let b0 = b.d[${off}u] & 0xffffu;
  let b1 = b.d[${off}u] >> 16u;
  let p00 = a0 * b0;
  let p01 = a0 * b1;
  let p10 = a1 * b0;
  let p11 = a1 * b1;
  var s0 = p00 & 0xffffu;
  var s1 = (p00 >> 16u) + (p01 & 0xffffu) + (p10 & 0xffffu);
  var s2 = (p01 >> 16u) + (p10 >> 16u) + (p11 & 0xffffu);
  var s3 = p11 >> 16u;`;
          return `${fnHead}
  ${zeroGuard}
${body}
  let w0 = s0 & 0xffffu; s1 += s0 >> 16u;
  let w1 = s1 & 0xffffu; s2 += s1 >> 16u;
  let c0 = s2 & 0xffffu; s3 += s2 >> 16u;
  let c1 = s3 & 0xffffu;
  let guard = w0 | (w1 << 16u);
  var r = fixedZero();
  r.d[${off}u] = c0 | (c1 << 16u);
  r.sign = ${signExpr};
  r.exp = ${expExpr};
  if ((r.d[${n - 1}u] & 0x80000000u) == 0u) {
    if ((r.d[${n - 1}u] & 0x40000000u) != 0u) {
      r.d[${off}u] = (r.d[${off}u] << 1u) | (guard >> 31u);
      r.exp -= 1;
    } else {
      fixedNorm(&r);
    }
  }
  return r;
}`;
      }
      if (k > F32_U11_MAX) {
          return emitU32CombaFallback(n, k, isSqr);
      }
      const { b, mask, M, Kstart, Kout, skipBits, Kmax, needCarryDigit } = u11Params(k);
      if (k <= UNROLL_MAX) {
          const lines = [fnHead, `  ${zeroGuard}`];
          const emitUnpack = (srcName, prefix) => {
              for (let m = 0; m < M; m++) {
                  const bit = m * b;
                  const w = bit >>> 5;
                  const s = bit & 31;
                  let expr;
                  if (s + b <= 32) {
                      expr = s === 0
                          ? `(${srcName}.d[${off + w}u] & ${mask}u)`
                          : `((${srcName}.d[${off + w}u] >> ${s}u) & ${mask}u)`;
                  }
                  else if (w + 1 < k) {
                      expr = `(((${srcName}.d[${off + w}u] >> ${s}u) | (${srcName}.d[${off + w + 1}u] << ${32 - s}u)) & ${mask}u)`;
                  }
                  else {
                      expr = `(${srcName}.d[${off + w}u] >> ${s}u)`;
                  }
                  lines.push(`  let ${prefix}_${m} = f32(${expr});`);
              }
          };
          emitUnpack('a', 'a');
          if (!isSqr)
              emitUnpack('b', 'b');
          const emitExtract = (bitPos, bitLen) => {
              let rel = bitPos - Kout * b;
              let dIdx = Math.floor(rel / b);
              let bitInD = rel - dIdx * b;
              const parts = [];
              let filled = 0;
              while (filled < bitLen) {
                  const take = Math.min(b - bitInD, bitLen - filled);
                  const takeMask = take === 32 ? null : ((1 << take) - 1);
                  let chunk = bitInD === 0 ? `d_${dIdx}` : `(d_${dIdx} >> ${bitInD}u)`;
                  if (takeMask !== null && bitInD + take < b) {
                      chunk = `(${chunk} & ${takeMask}u)`;
                  }
                  if (filled > 0) {
                      chunk = `(${chunk} << ${filled}u)`;
                  }
                  parts.push(chunk);
                  filled += take;
                  dIdx++;
                  bitInD = 0;
              }
              return parts.join(' | ');
          };
          const wordsAtDigit = new Map();
          for (let w = 0; w < k; w++) {
              const lastBit = 32 * k + 32 * w + 31;
              const lastD = Math.floor((lastBit - Kout * b) / b);
              const words = wordsAtDigit.get(lastD);
              if (words)
                  words.push(w);
              else
                  wordsAtDigit.set(lastD, [w]);
          }
          lines.push('  var r = fixedZero();');
          lines.push('  var carry = 0u;');
          lines.push('  var guardBit = 0u;');
          const flushDigit = (dIdx) => {
              if (dIdx === 0) {
                  lines.push(`  guardBit = ${emitExtract(32 * k - 1, 1)};`);
              }
              const ws = wordsAtDigit.get(dIdx);
              if (ws) {
                  for (const w of ws) {
                      lines.push(`  r.d[${off + w}u] = ${emitExtract(32 * k + 32 * w, 32)};`);
                  }
              }
          };
          for (let K = Kstart; K <= Kmax; K++) {
              const iMin = Math.max(0, K - (M - 1));
              const iMax = Math.min(K, M - 1);
              let colExpr;
              if (isSqr) {
                  const iHalf = K >>> 1;
                  const offPairs = [];
                  let diagExpr = null;
                  for (let i = iMin; i <= iHalf; i++) {
                      const j = K - i;
                      if (i < j)
                          offPairs.push([`a_${i}`, `a_${j}`]);
                      else
                          diagExpr = `u32(a_${i} * a_${i})`;
                  }
                  const parts = [];
                  if (offPairs.length > 0)
                      parts.push(`((${emitDot4SumU32(offPairs)}) << 1u)`);
                  if (diagExpr !== null)
                      parts.push(diagExpr);
                  colExpr = parts.length > 0 ? parts.join(' + ') : '0u';
              }
              else {
                  const pairs = [];
                  for (let i = iMin; i <= iMax; i++) {
                      pairs.push([`a_${i}`, `b_${K - i}`]);
                  }
                  colExpr = emitDot4SumU32(pairs);
              }
              if (K < Kout) {
                  lines.push(`  carry = (${colExpr} + carry) >> ${b}u;`);
              }
              else {
                  const dIdx = K - Kout;
                  if (K === Kmax && !needCarryDigit) {
                      lines.push(`  let d_${dIdx} = (${colExpr} + carry) & ${mask}u;`);
                  }
                  else {
                      lines.push(`  let s_${dIdx} = ${colExpr} + carry; let d_${dIdx} = s_${dIdx} & ${mask}u; carry = s_${dIdx} >> ${b}u;`);
                  }
                  flushDigit(dIdx);
              }
          }
          if (needCarryDigit) {
              const lastD = Kmax + 1 - Kout;
              lines.push(`  let d_${lastD} = carry;`);
              flushDigit(lastD);
          }
          lines.push(`  r.sign = ${signExpr};`);
          lines.push(`  r.exp = ${expExpr};`);
          lines.push(`  if ((r.d[${n - 1}u] & 0x80000000u) == 0u) {`);
          lines.push(`    if ((r.d[${n - 1}u] & 0x40000000u) != 0u) {`);
          lines.push(emitShl1WithGuardBit(n, off, 'guardBit'));
          lines.push('      r.exp -= 1;');
          lines.push('    } else {');
          lines.push('      fixedNorm(&r);');
          lines.push('    }');
          lines.push('  }');
          lines.push('  return r;');
          lines.push('}');
          return lines.join('\n');
      }
      const remFirst = b - skipBits - 1;
      const emitPushDigit = (kVar, colExpr, indent) => {
          const firstStream = remFirst > 0
              ? `${indent}    guardBit = (d >> ${skipBits}u) & 1u;\n${indent}    bitBuf = d >> ${skipBits + 1}u;\n${indent}    bitCnt = ${remFirst}u;`
              : `${indent}    guardBit = (d >> ${skipBits}u) & 1u;`;
          return `${indent}  let v = ${colExpr} + carry;
${indent}  let d = v & ${mask}u;
${indent}  carry = v >> ${b}u;
${indent}  if (${kVar} == ${Kout}u) {
${firstStream}
${indent}  } else if (${kVar} > ${Kout}u) {
${indent}    bitBuf = bitBuf | (d << bitCnt);
${indent}    let nextCnt = bitCnt + ${b}u;
${indent}    if (nextCnt >= 32u) {
${indent}      if (outW < ${n}u) { r.d[outW] = bitBuf; outW += 1u; }
${indent}      let over = nextCnt - 32u;
${indent}      bitBuf = select(0u, d >> (${b}u - over), over > 0u);
${indent}      bitCnt = over;
${indent}    } else {
${indent}      bitCnt = nextCnt;
${indent}    }
${indent}  }`;
      };
      if (isSqr) {
          return `${fnHead}
  ${zeroGuard}
  var af = array<f32, ${M}>();
  for (var m = 0u; m < ${M}u; m++) {
    let bit = m * ${b}u;
    let w = bit >> 5u;
    let s = bit & 31u;
    var raw = a.d[${off}u + w] >> s;
    if (s + ${b}u > 32u && w + 1u < ${k}u) {
      raw = raw | (a.d[${off}u + w + 1u] << (32u - s));
    }
    af[m] = f32(raw & ${mask}u);
  }
  var r = fixedZero();
  var carry = 0u;
  var bitBuf = 0u;
  var bitCnt = 0u;
  var outW = ${off}u;
  var guardBit = 0u;
  for (var K = ${Kstart}u; K <= ${Kmax}u; K++) {
    let iMin = select(0u, K - ${M - 1}u, K >= ${M}u);
    let iHalf = K >> 1u;
    var offSum = 0u;
    var i = iMin;
    var j = K - iMin;
    for (; i + 6u < j; i += 4u) {
      let va = vec4f(af[i], af[i + 1u], af[i + 2u], af[i + 3u]);
      let vb = vec4f(af[j], af[j - 1u], af[j - 2u], af[j - 3u]);
      offSum += u32(dot(va, vb));
      j -= 4u;
    }
    var tail = 0.0;
    for (; i < j; i++) {
      tail = fma(af[i], af[j], tail);
      j -= 1u;
    }
    var colSum = (offSum + u32(tail)) << 1u;
    if ((K & 1u) == 0u) {
      let ah = af[iHalf];
      colSum += u32(ah * ah);
    }
${emitPushDigit('K', 'colSum', '  ')}
  }
  if (outW < ${n}u) {
    r.d[outW] = bitBuf | (carry << bitCnt);
  }
  r.sign = 1;
  r.exp = a.exp + a.exp;
  if ((r.d[${n - 1}u] & 0x80000000u) == 0u) {
    if ((r.d[${n - 1}u] & 0x40000000u) != 0u) {
${emitShl1WithGuardBit(n, off, 'guardBit')}
      r.exp -= 1;
    } else {
      fixedNorm(&r);
    }
  }
  return r;
}`;
      }
      const BR_PAD = 6;
      const brLen = BR_PAD + 2 * M - Kstart + 6;
      return `${fnHead}
  ${zeroGuard}
  var af = array<f32, ${M + 4}>();
  var br = array<f32, ${brLen}>();
  for (var m = 0u; m < ${M}u; m++) {
    let bit = m * ${b}u;
    let w = bit >> 5u;
    let s = bit & 31u;
    var rawA = a.d[${off}u + w] >> s;
    var rawB = b.d[${off}u + w] >> s;
    if (s + ${b}u > 32u && w + 1u < ${k}u) {
      let up = 32u - s;
      rawA = rawA | (a.d[${off}u + w + 1u] << up);
      rawB = rawB | (b.d[${off}u + w + 1u] << up);
    }
    af[m] = f32(rawA & ${mask}u);
    br[${BR_PAD + M - 1}u - m] = f32(rawB & ${mask}u);
  }
  var r = fixedZero();
  var carry = 0u;
  var bitBuf = 0u;
  var bitCnt = 0u;
  var outW = ${off}u;
  var guardBit = 0u;
  for (var K = ${Kstart}u; K <= ${Kmax}u; K += 4u) {
    let iMin = select(0u, K - ${M - 1}u, K >= ${M}u);
    let kPlus3 = K + 3u;
    let iMax3 = select(${M - 1}u, kPlus3, kPlus3 < ${M - 1}u);
    var c0 = 0u;
    var c1 = 0u;
    var c2 = 0u;
    var c3 = 0u;
    var j = ${BR_PAD + M - 1}u - (K - iMin);
    for (var i = iMin; i <= iMax3; i += 4u) {
      let va = vec4f(af[i], af[i + 1u], af[i + 2u], af[i + 3u]);
      let bm3 = br[j - 3u];
      let bm2 = br[j - 2u];
      let bm1 = br[j - 1u];
      let b0 = br[j];
      let b1 = br[j + 1u];
      let b2 = br[j + 2u];
      let b3 = br[j + 3u];
      c0 += u32(dot(va, vec4f(b0, b1, b2, b3)));
      c1 += u32(dot(va, vec4f(bm1, b0, b1, b2)));
      c2 += u32(dot(va, vec4f(bm2, bm1, b0, b1)));
      c3 += u32(dot(va, vec4f(bm3, bm2, bm1, b0)));
      j += 4u;
    }
    {
${emitPushDigit('K', 'c0', '    ')}
    }
    if (K + 1u <= ${Kmax}u) {
      let K1 = K + 1u;
${emitPushDigit('K1', 'c1', '    ')}
    }
    if (K + 2u <= ${Kmax}u) {
      let K2 = K + 2u;
${emitPushDigit('K2', 'c2', '    ')}
    }
    if (K + 3u <= ${Kmax}u) {
      let K3 = K + 3u;
${emitPushDigit('K3', 'c3', '    ')}
    }
  }
  if (outW < ${n}u) {
    r.d[outW] = bitBuf | (carry << bitCnt);
  }
  r.sign = ${signExpr};
  r.exp = ${expExpr};
  if ((r.d[${n - 1}u] & 0x80000000u) == 0u) {
    if ((r.d[${n - 1}u] & 0x40000000u) != 0u) {
${emitShl1WithGuardBit(n, off, 'guardBit')}
      r.exp -= 1;
    } else {
      fixedNorm(&r);
    }
  }
  return r;
}`;
  }
  function emitU32CombaFallback(n, k, isSqr) {
      const off = n - k;
      const fnHead = isSqr
          ? 'fn fixedSqr(a: Real) -> Real {'
          : (k === n ? 'fn mul(a: Real, b: Real) -> Real {' : `fn fixedMulTop${k}(a: Real, b: Real) -> Real {`);
      const zeroGuard = isSqr
          ? 'if (a.sign == 0) { return fixedZero(); }'
          : 'if (a.sign == 0 || b.sign == 0) { return fixedZero(); }';
      const signExpr = isSqr ? '1' : 'a.sign * b.sign';
      const expExpr = isSqr ? 'a.exp + a.exp' : 'a.exp + b.exp';
      const inner = isSqr
          ? `    let iHalf = K >> 1u;
    for (var i = iMin; i <= iHalf; i++) {
      let j = K - i;
      let av = a.d[${off}u + i];
      let a0 = av & 0xffffu; let a1 = av >> 16u;
      if (i < j) {
        let bv = a.d[${off}u + j];
        let b0 = bv & 0xffffu; let b1 = bv >> 16u;
        let p00 = a0 * b0; let p01 = a0 * b1; let p10 = a1 * b0; let p11 = a1 * b1;
        s0 += (p00 & 0xffffu) << 1u;
        s1 += ((p00 >> 16u) + (p01 & 0xffffu) + (p10 & 0xffffu)) << 1u;
        s2 += ((p01 >> 16u) + (p10 >> 16u) + (p11 & 0xffffu)) << 1u;
        s3 += (p11 >> 16u) << 1u;
      } else {
        let p00 = a0 * a0; let p01 = a0 * a1; let p11 = a1 * a1;
        s0 += p00 & 0xffffu;
        s1 += (p00 >> 16u) + ((p01 & 0xffffu) << 1u);
        s2 += ((p01 >> 16u) << 1u) + (p11 & 0xffffu);
        s3 += p11 >> 16u;
      }
    }`
          : `    let iMax = select(${k - 1}u, K, K < ${k - 1}u);
    for (var i = iMin; i <= iMax; i++) {
      let av = a.d[${off}u + i];
      let bv = b.d[${off}u + K - i];
      let a0 = av & 0xffffu; let a1 = av >> 16u;
      let b0 = bv & 0xffffu; let b1 = bv >> 16u;
      let p00 = a0 * b0; let p01 = a0 * b1; let p10 = a1 * b0; let p11 = a1 * b1;
      s0 += p00 & 0xffffu;
      s1 += (p00 >> 16u) + (p01 & 0xffffu) + (p10 & 0xffffu);
      s2 += (p01 >> 16u) + (p10 >> 16u) + (p11 & 0xffffu);
      s3 += p11 >> 16u;
    }`;
      return `${fnHead}
  ${zeroGuard}
  var r = fixedZero();
  var c0 = 0u; var c1 = 0u; var c2 = 0u; var guard = 0u;
  for (var K = ${k - 1}u; K <= ${2 * k - 2}u; K++) {
    let iMin = select(0u, K - ${k - 1}u, K >= ${k}u);
    var s0 = c0; var s1 = c1; var s2 = c2; var s3 = 0u;
${inner}
    let w0 = s0 & 0xffffu; s1 += s0 >> 16u;
    let w1 = s1 & 0xffffu; s2 += s1 >> 16u;
    c0 = s2 & 0xffffu; s3 += s2 >> 16u;
    c1 = s3 & 0xffffu; c2 = s3 >> 16u;
    let word = w0 | (w1 << 16u);
    if (K == ${k - 1}u) { guard = word; }
    else { r.d[${off}u + K - ${k}u] = word; }
  }
  r.d[${n - 1}u] = c0 | (c1 << 16u);
  r.sign = ${signExpr};
  r.exp = ${expExpr};
  if ((r.d[${n - 1}u] & 0x80000000u) == 0u) {
    if ((r.d[${n - 1}u] & 0x40000000u) != 0u) {
${emitShl1WithGuardBit(n, off, '(guard >> 31u)')}
      r.exp -= 1;
    } else {
      fixedNorm(&r);
    }
  }
  return r;
}`;
  }
  function mulCall(n, a, b, k) {
      return k >= n ? `mul(${a}, ${b})` : `fixedMulTop${k}(${a}, ${b})`;
  }
  function emitInvSeed(n) {
      if (n === 1) {
          return `fn fixedInvSeed(ay: Real) -> Real {
  var r = fromF32(1.0 / f32(ay.d[0u]));
  r.exp = r.exp + (32 - ay.exp);
  return r;
}`;
      }
      return `fn fixedInvSeed(ay: Real) -> Real {
  let dTop = ay.d[${n - 1}u];
  let dNext = ay.d[${n - 2}u];
  let h32 = dTop >> 8u;
  let l32 = ((dTop & 0xffu) << 16u) | (dNext >> 16u);
  let yHi = f32(h32) * 5.960464477539063e-8;
  let yLo = f32(l32) * 3.552713678800501e-15;
  let qRaw = 1.0 / yHi;
  let yh0 = f32(h32 & 0xfff000u) * 5.960464477539063e-8;
  let yh1 = f32(h32 & 0x000fffu) * 5.960464477539063e-8;
  let qi = u32(qRaw * 4194304.0);
  let qh = f32(qi & 0xfff000u) * 2.384185791015625e-7;
  let ql = f32(qi & 0x000fffu) * 2.384185791015625e-7;
  let q = qh + ql;
  let r0 = 1.0 - yh0 * qh;
  let r1 = r0 - yh0 * ql;
  let r2 = r1 - yh1 * qh;
  let r3 = r2 - yh1 * ql;
  let rem = r3 - yLo * q;
  let corr = rem * q;
  var r = add(fromF32(q), fromF32(corr));
  r.exp -= ay.exp;
  return r;
}`;
  }
  function emitInvAndDiv(n) {
      const width = n * 32;
      const invSched = newtonSchedule(n, width);
      const halfTarget = Math.ceil(width / 2) + 8;
      const divSched = n <= 2 ? null : newtonSchedule(n, halfTarget);
      const kHalfDiv = divSched ? Math.min(n, Math.ceil((divSched.finalCorrect + 16) / 32)) : n;
      const partialKs = new Set();
      for (const { k, kHalf } of invSched.steps) {
          if (k < n)
              partialKs.add(k);
          if (kHalf < n)
              partialKs.add(kHalf);
      }
      if (divSched) {
          for (const { k, kHalf } of divSched.steps) {
              if (k < n)
                  partialKs.add(k);
              if (kHalf < n)
                  partialKs.add(kHalf);
          }
          if (kHalfDiv < n)
              partialKs.add(kHalfDiv);
      }
      const partialFns = [...partialKs]
          .sort((a, b) => a - b)
          .map(k => emitU11Mul(n, k, false))
          .join('\n\n');
      const invLines = invSched.steps.map(({ k, kHalf }) => `  r = add(r, ${mulCall(n, 'r', `sub(one, ${mulCall(n, 'ay', 'r', k)})`, kHalf)});`);
      let divFn;
      if (!divSched) {
          divFn = `fn div(a: Real, b: Real) -> Real {
  if (a.sign == 0 || b.sign == 0) { return fixedZero(); }
  return mul(a, fixedInv(b));
}`;
      }
      else {
          const divSteps = divSched.steps.map(({ k, kHalf }) => `  r = add(r, ${mulCall(n, 'r', `sub(one, ${mulCall(n, 'ab', 'r', k)})`, kHalf)});`);
          divFn = `fn div(a: Real, b: Real) -> Real {
  if (a.sign == 0 || b.sign == 0) { return fixedZero(); }
  var ab = b;
  ab.sign = 1;
  var r = fixedInvSeed(ab);
  let one = fromF32(1.0);
${divSteps.join('\n')}
  var aa = a;
  aa.sign = 1;
  let q0 = ${mulCall(n, 'aa', 'r', kHalfDiv)};
  let rem = sub(aa, mul(ab, q0));
  var q = add(q0, ${mulCall(n, 'r', 'rem', kHalfDiv)});
  q.sign = a.sign * b.sign;
  return q;
}`;
      }
      return `${partialFns ? partialFns + '\n\n' : ''}${emitInvSeed(n)}

fn fixedInv(y: Real) -> Real {
  if (y.sign == 0) { return fixedZero(); }
  var ay = y;
  ay.sign = 1;
  var r = fixedInvSeed(ay);
  let one = fromF32(1.0);
${invLines.join('\n')}
  r.sign = y.sign;
  return r;
}

${divFn}`;
  }
  function fixedPrelude$1(limbs, options) {
      const n = Number(limbs);
      if (!Number.isInteger(n) || n < 1) {
          throw new Error('fixedPrelude: limb count must be a positive integer');
      }
      const width = n * 32;
      const includeMath = !options || options.math !== false;
      const core = `
struct Real {
  sign: i32,
  exp: i32,
  d: array<u32, ${n}>,
}

fn fixedZero() -> Real {
  return Real(0, 0, array<u32, ${n}>());
}

${emitShlBits(n)}

${emitShlLimbs(n)}

${emitNorm(n)}

${emitCmpAbs(n)}

fn fixedAddAbs(a: Real, b: Real) -> Real {
  var hi = a;
  var lo = b;
  if (a.exp < b.exp) {
    hi = b;
    lo = a;
  }
  var r = hi;
  let ediff = u32(hi.exp - lo.exp);
  if (ediff >= ${width}u) {
    r.sign = 1;
    return r;
  }
  var cy = 0u;
  if (ediff == 0u) {
${emitAddSubEdiff0(n, false, '    ')}
  } else {
${emitAddSubEdiffPos(n, false, '    ')}
  }
  if (cy != 0u) {
${emitShr1WithCarry(n)}
    r.exp += 1;
  }
  r.sign = 1;
  return r;
}

fn fixedSubAbs(a: Real, b: Real) -> Real {
  var hi = a;
  var lo = b;
  var neg = false;
  var r: Real;
  var cy = 0u;
  if (a.exp == b.exp) {
    let cmp = fixedCmpAbs(a, b);
    if (cmp == 0) { return fixedZero(); }
    if (cmp < 0) {
      hi = b;
      lo = a;
      neg = true;
    }
    r = hi;
${emitAddSubEdiff0(n, true, '    ')}
  } else {
    if (a.exp < b.exp) {
      hi = b;
      lo = a;
      neg = true;
    }
    r = hi;
    let ediff = u32(hi.exp - lo.exp);
    if (ediff >= ${width}u) {
      r.sign = select(1, -1, neg);
      return r;
    }
${emitAddSubEdiffPos(n, true, '    ')}
  }
  r.sign = select(1, -1, neg);
  let top = r.d[${n - 1}u];
  if ((top & 0x80000000u) == 0u) {
    if (top != 0u) {
      let z = countLeadingZeros(top);
      fixedShlBits(&r.d, z);
      r.exp -= i32(z);
    } else {
      fixedNorm(&r);
    }
  }
  return r;
}

fn fromF32(x: f32) -> Real {
  if (x == 0.0) { return fixedZero(); }
  let bits = bitcast<u32>(x);
  let neg = (bits >> 31u) == 1u;
  let raw = (bits >> 23u) & 0xffu;
  let frac = bits & 0x7fffffu;
  if (raw == 255u || (raw == 0u && frac == 0u)) { return fixedZero(); }
  var r = fixedZero();
  if (raw == 0u) {
    r.d[${n - 1}u] = frac << 8u;
    r.exp = -125;
    r.sign = select(1, -1, neg);
    fixedNorm(&r);
    return r;
  }
  r.d[${n - 1}u] = (frac | 0x800000u) << 8u;
  r.exp = i32(raw) - 126;
  r.sign = select(1, -1, neg);
  return r;
}

fn toF32(a: Real) -> f32 {
  if (a.sign == 0) { return 0.0; }
  let top = a.d[${n - 1}u];
  if (top == 0u) { return 0.0; }
  let z = countLeadingZeros(top);
  var head = top << z;
  var sticky = false;
${emitToF32Sticky(n)}
  if ((head & 0x7fu) != 0u) { sticky = true; }
  let roundBit = (head >> 7u) & 1u;
  var mant = head >> 8u;
  if (roundBit == 1u && (sticky || (mant & 1u) == 1u)) { mant = mant + 1u; }
  var e = a.exp - i32(z) - 24;
  if (mant >= 0x1000000u) {
    mant = 0x800000u;
    e = e + 1;
  }
  if (e <= -150) { return select(0.0, -0.0, a.sign < 0); }
  if (e >= 105) {
    return bitcast<f32>(select(0x7f7fffffu, 0xff7fffffu, a.sign < 0));
  }
  let raw = u32(e + 150);
  let frac = mant & 0x7fffffu;
  let out = select(0u, 0x80000000u, a.sign < 0) | (raw << 23u) | frac;
  return bitcast<f32>(out);
}

fn add(a: Real, b: Real) -> Real {
  if (a.sign == 0) { return b; }
  if (b.sign == 0) { return a; }
  if (a.sign == b.sign) {
    var r = fixedAddAbs(a, b);
    r.sign = a.sign;
    return r;
  }
  var r = fixedSubAbs(a, b);
  r.sign = a.sign * r.sign;
  return r;
}

fn sub(a: Real, b: Real) -> Real {
  if (b.sign == 0) { return a; }
  var nb = b;
  nb.sign = -b.sign;
  return add(a, nb);
}

${emitU11Mul(n, n, false)}

${emitU11Mul(n, n, true)}

fn sqr(a: Real) -> Real { return fixedSqr(a); }

${emitInvAndDiv(n)}
`;
      return includeMath ? core + fixedMath(n) : core;
  }

  const expansion = {
      1: { src: wgslF32$1, vec: 'f32', tag: '11', from: 'x', to: 'a.v' },
      2: { src: wgslF32x2$1, vec: 'vec2f', tag: '22', from: 'vec2f(x, 0.0)', to: 'a.v[0]' },
      3: { src: wgslF32x3$1, vec: 'vec3f', tag: '33', from: 'vec3f(x, 0.0, 0.0)', to: 'a.v[0]' },
      4: { src: wgslF32x4$1, vec: 'vec4f', tag: '44', from: 'vec4f(x, 0.0, 0.0, 0.0)', to: 'a.v[0]' }
  };
  function expansionPrelude(limbs, options) {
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
  function wgslPrelude$1(limbs, options) {
      const n = Number(limbs);
      if (!Number.isInteger(n) || n < 1) {
          throw new Error('wgslPrelude: limb count must be a positive integer');
      }
      const hasExplicitOverride = typeof options === 'boolean' || (options && typeof options === 'object' &&
          (typeof options.fma === 'boolean' || typeof options.guard === 'string'));
      if (n >= 2 && n <= 4 && !hasFloatExpansion$1() && !hasExplicitOverride) {
          return fixedPrelude$1(n);
      }
      if (n === 1 || n === 2 || n === 3 || n === 4)
          return expansionPrelude(n, options);
      return fixedPrelude$1(n);
  }

  const GUARD_SELECT = GUARD_SELECT$1;
  const GUARD_BITCAST_XOR = GUARD_BITCAST_XOR$1;
  function initWebGPU(device) {
      return initWebGPU$1(device);
  }
  function hasHardwareFma() {
      return hasHardwareFma$1();
  }
  function hasFloatExpansion() {
      return hasFloatExpansion$1();
  }
  function wgslPrelude(limbs, options) {
      return wgslPrelude$1(limbs, options);
  }
  function wgslF32(options) {
      return wgslF32$1(options);
  }
  function wgslF32x2(options) {
      return wgslF32x2$1(options);
  }
  function wgslF32x3(options) {
      return wgslF32x3$1(options);
  }
  function wgslF32x4(options) {
      return wgslF32x4$1(options);
  }
  function fixedPrelude(limbs, options) {
      return fixedPrelude$1(limbs, options);
  }

  exports.GUARD_BITCAST_XOR = GUARD_BITCAST_XOR;
  exports.GUARD_SELECT = GUARD_SELECT;
  exports.fixedPrelude = fixedPrelude;
  exports.hasFloatExpansion = hasFloatExpansion;
  exports.hasHardwareFma = hasHardwareFma;
  exports.initWebGPU = initWebGPU;
  exports.wgslF32 = wgslF32;
  exports.wgslF32x2 = wgslF32x2;
  exports.wgslF32x3 = wgslF32x3;
  exports.wgslF32x4 = wgslF32x4;
  exports.wgslPrelude = wgslPrelude;

  return exports;

})({});
