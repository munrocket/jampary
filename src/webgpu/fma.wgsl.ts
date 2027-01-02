// Hardware FMA detection, anti-contraction guards, and runtime EFT qualification.
// WGSL does not guarantee that `fma(a, b, c)` is single-rounded or that compilers
// preserve intermediate rounding without FMA contraction / no-signed-zeros folding.
// `initWebGPU(device)` probes candidate guards and HW/SW FMA on the GPU once and
// selects the first passing configuration, or falls back to `fixedPrelude`.

export const GUARD_SELECT = 'select';
export const GUARD_BITCAST_XOR = 'bitcast_xor';

export type WgslGuard = typeof GUARD_SELECT | typeof GUARD_BITCAST_XOR;

/** Override the probed guard or FMA mode. A boolean sets only the FMA mode. */
export type WgslOptions = boolean | {
  readonly fma?: boolean;
  readonly guard?: WgslGuard;
};

interface ProbeCandidate {
  readonly fma: boolean;
  readonly guard: WgslGuard;
}

interface DeviceCaps extends ProbeCandidate {
  readonly eft: boolean;
}

function normalizeGuard(guard: WgslGuard): WgslGuard {
  return guard === GUARD_BITCAST_XOR ? GUARD_BITCAST_XOR : GUARD_SELECT;
}

export function guardCore(guard: WgslGuard): string {
  if (normalizeGuard(guard) === GUARD_BITCAST_XOR) {
    return /* wgsl */ `
// Integer-domain zero-sign fence: blocks GPU fast-math reassociation and contraction.
fn add11(a: f32, b: f32) -> f32 { let u = bitcast<u32>(a + b); return bitcast<f32>(select(u, u ^ 0x80000000u, (u & 0x7fffffffu) == 0u)); }
fn sub11(a: f32, b: f32) -> f32 { let u = bitcast<u32>(a - b); return bitcast<f32>(select(u, u ^ 0x80000000u, (u & 0x7fffffffu) == 0u)); }
fn mul11(a: f32, b: f32) -> f32 { let u = bitcast<u32>(a * b); return bitcast<f32>(select(u, u ^ 0x80000000u, (u & 0x7fffffffu) == 0u)); }
fn div11(a: f32, b: f32) -> f32 { let u = bitcast<u32>(a / b); return bitcast<f32>(select(u, u ^ 0x80000000u, (u & 0x7fffffffu) == 0u)); }
`;
  }
  return /* wgsl */ `
// Signed-zero fence: blocks GPU fast-math reassociation and contraction (do not simplify).
fn add11(a: f32, b: f32) -> f32 { let s = a + b; return select(s, -s, s == 0.0); }
fn sub11(a: f32, b: f32) -> f32 { let s = a - b; return select(s, -s, s == 0.0); }
fn mul11(a: f32, b: f32) -> f32 { let s = a * b; return select(s, -s, s == 0.0); }
fn div11(a: f32, b: f32) -> f32 { let s = a / b; return select(s, -s, s == 0.0); }
`;
}

export const FAST_TWO_SUM_WGSL: string = /* wgsl */ `
fn fastTwoSum(a: f32, b: f32) -> vec2f {
  let s = add11(a, b);
  return vec2f(s, sub11(b, sub11(s, a)));
}
`;

export const TWO_SUM_WGSL: string = /* wgsl */ `
fn twoSum(a: f32, b: f32) -> vec2f {
  let s = add11(a, b);
  let b1 = sub11(s, a);
  return vec2f(s, add11(sub11(b, b1), sub11(a, sub11(s, b1))));
}
`;

export const F32_FMA_HW: string = /* wgsl */ `
fn fma111(a: f32, b: f32, c: f32) -> f32 {
  return fma(a, b, c);
}
`;

export function hwFmaBlock(guard: WgslGuard): string {
  const fmaGuard = normalizeGuard(guard) === GUARD_BITCAST_XOR
    ? `let u = bitcast<u32>(fma(a, b, c));
  return bitcast<f32>(select(u, u ^ 0x80000000u, (u & 0x7fffffffu) == 0u));`
    : `let s = fma(a, b, c);
  return select(s, -s, s == 0.0);`;
  return /* wgsl */ `
fn fma111(a: f32, b: f32, c: f32) -> f32 {
  ${fmaGuard}
}

fn twoProd(a: f32, b: f32) -> vec2f {
  let ab = mul11(a, b);
  return vec2f(ab, fma111(a, b, -ab));
}
`;
}

export const HW_FMA: string = hwFmaBlock(GUARD_SELECT);

export const SW_FMA: string = /* wgsl */ `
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

export const F32_FMA_SW: string = TWO_SUM_WGSL + SW_FMA;

// Test hardware FMA before the software fallback, in guard preference order.
const PROBE_CANDIDATES: readonly ProbeCandidate[] = [
  { fma: true, guard: GUARD_SELECT },
  { fma: true, guard: GUARD_BITCAST_XOR },
  { fma: false, guard: GUARD_SELECT },
  { fma: false, guard: GUARD_BITCAST_XOR },
];

// Runtime buffer inputs prevent WGSL frontend constant folding from masking broken ops:
//   0..4:  twoSum inputs (1.0, 2^-25, -2^-26, -1.0, -2^-25)
//   5..8:  twoProd(x, y) inputs (1 + 2^-13, 1 - 2^-13, 3.0, fl(1/3))
//   9..10: same-SSA twoProd(x, x) inputs (1 + 2^-23, 1 + 2^-12 + 2^-23)
//   11:    composed mul22 input (1.78515625)
const PROBE_INPUTS = new Uint32Array([
  0x3f800000, 0x33000000, 0xb2800000, 0xbf800000,
  0xb3000000, 0x3f800400, 0x3f7ff800, 0x40400000,
  0x3eaaaaab, 0x3f800001, 0x3f800801, 0x3fe48000,
]);

// Expected 17 output words per candidate:
//   0..1:   twoSum(1.0, 2^-25)
//   2..3:   twoSum(1.0_const, -2^-26)
//   4..5:   twoSum(abs(-1.0), abs(-2^-25))
//   6..7:   twoProd(1 + 2^-13, 1 - 2^-13)
//   8..9:   twoProd(3.0, fl(1/3))
//   10:     fma111(-3.0, fl(1/3), 1.0)
//   11:     twoProd(x0, x0).y  (same-SSA x0 = 1 + 2^-23)
//   12:     twoProd(x1, x1).y  (same-SSA x1 = 1 + 2^-12 + 2^-23)
//   13..14: mul22(vec2f(0.1, -1.4901161193847656e-9), vec2f(1.78515625, 0.0))
//   15..16: mul22(vx, vx)      (same-SSA vx = vec2f(1 + 2^-23, 0.0))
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

function prefixWgslSymbols(code: string, prefix: string): string {
  return code
    .replace(/\bconst SPLITTER: f32 = 4097\.0;\s*/, '')
    .replace(/\b(add11|sub11|mul11|div11|fastTwoSum|twoSum|dekkerSplit|twoProd|fma111|mul22)\b/g, `${prefix}$1`);
}

function buildCandidateWgsl(idx: number, cand: ProbeCandidate): string {
  const p = `c${idx}_`;
  const fmaPart = cand.fma ? hwFmaBlock(cand.guard) : SW_FMA;
  const mul22Part = /* wgsl */ `
fn mul22(X: vec2f, Y: vec2f) -> vec2f {
  let p00 = twoProd(X[0], Y[0]);
  return fastTwoSum(p00[0], add11(p00[1], add11(mul11(X[0], Y[1]), mul11(X[1], Y[0]))));
}
`;
  const helpers = prefixWgslSymbols(
    guardCore(cand.guard) + FAST_TWO_SUM_WGSL + TWO_SUM_WGSL + fmaPart + mul22Part,
    p
  );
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

// Each candidate lives in its own entry point so backends compile them in isolation
// (no cross-candidate CSE/GVN) and initWebGPU stops on the first passing candidate.
export const PROBE_WGSL: string = /* wgsl */ `
const SPLITTER: f32 = 4097.0;

@group(0) @binding(0) var<storage, read> inw: array<u32>;
@group(0) @binding(1) var<storage, read_write> outw: array<u32>;

${PROBE_CANDIDATES.map((cand, idx) => buildCandidateWgsl(idx, cand)).join('\n')}
`;

const DEFAULT_CAPS: DeviceCaps = { fma: false, guard: GUARD_SELECT, eft: true };
const deviceCache = new WeakMap<GPUDevice, Promise<DeviceCaps>>();
let gpuCaps = { ...DEFAULT_CAPS };

async function probeDeviceCaps(device: GPUDevice): Promise<DeviceCaps> {
  let inBuf: GPUBuffer | null = null;
  let outBuf: GPUBuffer | null = null;
  let readBuf: GPUBuffer | null = null;
  try {
    const module = device.createShaderModule({ code: PROBE_WGSL });
    if (typeof module.getCompilationInfo === 'function') {
      const info = await module.getCompilationInfo();
      if (info.messages.some(m => m.type === 'error')) {
        return { fma: false, guard: GUARD_SELECT, eft: false };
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
      const desc: GPUComputePipelineDescriptor = { layout: 'auto', compute: { module, entryPoint: `probe_${c}` } };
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
    return { fma: false, guard: GUARD_SELECT, eft: false };
  } catch (_) {
    return { fma: false, guard: GUARD_SELECT, eft: false };
  } finally {
    if (inBuf) inBuf.destroy();
    if (outBuf) outBuf.destroy();
    if (readBuf) readBuf.destroy();
  }
}

/**
 * Probe a device once and select its arithmetic for subsequent prelude calls.
 * Returns true when the probe selects hardware FMA. Omit the device to reset.
 */
export async function initWebGPU(device?: GPUDevice | null): Promise<boolean> {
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

export function hasHardwareFma(): boolean {
  return gpuCaps.fma;
}

export function hasFloatExpansion(): boolean {
  return gpuCaps.eft;
}

export function resolveFma(options?: WgslOptions): boolean {
  if (typeof options === 'boolean') return options;
  if (options && typeof options === 'object' && typeof options.fma === 'boolean') {
    return options.fma;
  }
  return gpuCaps.fma;
}

export function resolveGuard(options?: WgslOptions): WgslGuard {
  if (options && typeof options === 'object' && typeof options.guard === 'string') {
    return normalizeGuard(options.guard);
  }
  return gpuCaps.guard;
}
