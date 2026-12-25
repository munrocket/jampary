// Hardware FMA detection and conditional `fma111` / `twoProd` WGSL building blocks.
// WGSL does not guarantee that `fma(a, b, c)` is single-rounded; some mobile/driver
// backends lower it to unfused `a * b + c`, collapsing `fma(a, b, -(a * b))` to 0.
// `initWebGPU(device)` probes the GPU ALU once and selects hardware `fma` or Dekker split.

export const F32_FMA_HW = /* wgsl */ `
fn fma111(a: f32, b: f32, c: f32) -> f32 {
  return fma(a, b, c);
}
`;

export const HW_FMA = F32_FMA_HW + /* wgsl */ `
fn twoProd(a: f32, b: f32) -> vec2f {
  let ab = mul11(a, b);
  return vec2f(ab, fma111(a, b, -ab));
}
`;

export const TWO_SUM_WGSL = /* wgsl */ `
fn twoSum(a: f32, b: f32) -> vec2f {
  let s = add11(a, b);
  let b1 = sub11(s, a);
  return vec2f(s, add11(sub11(b, b1), sub11(a, sub11(s, b1))));
}
`;

export const SW_FMA = /* wgsl */ `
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

export const F32_FMA_SW = TWO_SUM_WGSL + SW_FMA;

// Runtime buffer inputs prevent WGSL frontend constant folding from masking broken GPU FMA:
//   0: (1 + 2^-23)^2 - fl((1 + 2^-23)^2)                 -> +2^-46       (0x28800000), unfused -> 0
//   1: (1 + 2^-12 + 2^-23)^2 - fl((1 + 2^-12 + 2^-23)^2) -> -5.954642e-8 (0xb37fbffc), unfused -> 0
//   2: (1 + 2^-13) * (1 - 2^-13) - 1.0                   -> -2^-26       (0xb2800000), unfused -> 0
const FMA_PROBE_INPUTS = new Uint32Array([
  0x3f800001, 0x3f800001, 0xbf800002,
  0x3f800801, 0x3f800801, 0xbf801003,
  0x3f800400, 0x3f7ff800, 0xbf800000,
]);

const FMA_PROBE_EXPECTED = new Uint32Array([
  0x28800000,
  0xb37fbffc,
  0xb2800000,
]);

const FMA_PROBE_WGSL = /* wgsl */ `
@group(0) @binding(0) var<storage, read> inw: array<u32>;
@group(0) @binding(1) var<storage, read_write> outw: array<u32>;

@compute @workgroup_size(1)
fn main() {
  for (var i = 0u; i < 3u; i++) {
    let base = i * 3u;
    let a = bitcast<f32>(inw[base]);
    let b = bitcast<f32>(inw[base + 1u]);
    let c = bitcast<f32>(inw[base + 2u]);
    outw[i] = bitcast<u32>(fma(a, b, c));
  }
}
`;

const deviceCache = new WeakMap();
let hardwareFma = false;

async function probeDeviceFma(device) {
  let inBuf = null;
  let outBuf = null;
  let readBuf = null;
  try {
    const module = device.createShaderModule({ code: FMA_PROBE_WGSL });
    if (typeof module.getCompilationInfo === 'function') {
      const info = await module.getCompilationInfo();
      if (info.messages.some(m => m.type === 'error')) return false;
    }
    const pipeline = typeof device.createComputePipelineAsync === 'function'
      ? await device.createComputePipelineAsync({
          layout: 'auto',
          compute: { module, entryPoint: 'main' }
        })
      : device.createComputePipeline({
          layout: 'auto',
          compute: { module, entryPoint: 'main' }
        });
    inBuf = device.createBuffer({
      size: FMA_PROBE_INPUTS.byteLength,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST
    });
    outBuf = device.createBuffer({
      size: 16,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC
    });
    readBuf = device.createBuffer({
      size: 16,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ
    });
    device.queue.writeBuffer(inBuf, 0, FMA_PROBE_INPUTS);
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
    enc.copyBufferToBuffer(outBuf, 0, readBuf, 0, 16);
    device.queue.submit([enc.finish()]);
    await device.queue.onSubmittedWorkDone();
    await readBuf.mapAsync(GPUMapMode.READ);
    const got = new Uint32Array(readBuf.getMappedRange().slice(0, 12));
    readBuf.unmap();
    for (let i = 0; i < FMA_PROBE_EXPECTED.length; i++) {
      if (got[i] !== FMA_PROBE_EXPECTED[i]) return false;
    }
    return true;
  } catch (_) {
    return false;
  } finally {
    if (inBuf) inBuf.destroy();
    if (outBuf) outBuf.destroy();
    if (readBuf) readBuf.destroy();
  }
}

export async function initWebGPU(device) {
  if (!device) {
    hardwareFma = false;
    return false;
  }
  let pending = deviceCache.get(device);
  if (!pending) {
    pending = probeDeviceFma(device);
    deviceCache.set(device, pending);
  }
  hardwareFma = await pending;
  return hardwareFma;
}

export function hasHardwareFma() {
  return hardwareFma;
}

export function resolveFma(options) {
  if (typeof options === 'boolean') return options;
  if (options && typeof options === 'object' && typeof options.fma === 'boolean') {
    return options.fma;
  }
  return hardwareFma;
}
