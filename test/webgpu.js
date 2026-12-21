const POI = {
  x: '-1.99996619445037030418434688506350579675531241540724851511761922944801584242342684381376129778868913812287046406560949864353810575744772166485672496092803920095725',
  y: '3.00138243679093832407249730397759249873468311907733352701742572801204749756148235811856472992884140755192241865049781816254790165146970932922277356467553911261128e-34',
  scale: 3.333e-157
};

const TIERS = {
  double: {
    limbs: 2,
    file: '../webgpu/double.wgsl',
    vec: 'vec2f',
    add: 'add22',
    sub: 'sub22',
    mul: 'mul22',
    cpuMode: 'double',
    cpuDigits: 26,
    scale: 1e-12
  },
  triple: {
    limbs: 3,
    file: '../webgpu/triple.wgsl',
    vec: 'vec3f',
    add: 'add33',
    sub: 'sub33',
    mul: 'mul33',
    cpuMode: 'triple',
    cpuDigits: 41,
    scale: 1e-16
  },
  quad: {
    limbs: 4,
    file: '../webgpu/quad.wgsl',
    vec: 'vec4f',
    add: 'add44',
    sub: 'sub44',
    mul: 'mul44',
    cpuMode: 'quad',
    cpuDigits: 56,
    scale: 1e-17
  }
};

const WIDTH = 512;
const HEIGHT = 512;
const SMOKE = 64;

const ui = {
  status: document.getElementById('status'),
  snippet: document.getElementById('snippet'),
  meta: document.getElementById('meta'),
  smoke: document.getElementById('smoke-result'),
  view: document.getElementById('view'),
  apply: document.getElementById('apply'),
  smokeBtn: document.getElementById('smoke'),
  buttons: {
    double: document.getElementById('double'),
    triple: document.getElementById('triple'),
    quad: document.getElementById('quad')
  }
};

ui.view.width = WIDTH;
ui.view.height = HEIGHT;

let gpu = null;
let tierName = 'double';
let view = null;
let lastIters = null;
let libCache = {};

function setStatus(text) {
  ui.status.textContent = text;
}

function f32lit(x) {
  const v = Math.fround(x);
  if (!Number.isFinite(v)) return '0.0';
  if (Object.is(v, -0)) return '-0.0';
  let s = String(v);
  if (!/[.eE]/.test(s)) s += '.0';
  return s;
}

function vecLit(type, limbs) {
  return type + '(' + limbs.map(f32lit).join(', ') + ')';
}

function splitF32(str, n) {
  const J = window.Jampary;
  J.setMode('fixed');
  J.setPrecision(220);
  let rest = J.from(str);
  const limbs = [];
  for (let i = 0; i < n; i++) {
    const hi = Math.fround(J.toNumber(rest));
    limbs.push(hi);
    rest = J.clone(rest).sub(J.from(hi));
  }
  return limbs;
}

function maxIterFor(scale) {
  const z = Math.log10(1 / scale);
  return Math.min(2048, Math.max(256, Math.round(8 * z * z)));
}

function zeroVec(n) {
  return Array.from({ length: n }, () => '0.0').join(', ');
}

function buildSnippet(name) {
  const tier = TIERS[name];
  const scale = tier.scale;
  const maxIter = maxIterFor(scale);
  const x = splitF32(POI.x, tier.limbs);
  const y = splitF32(POI.y, tier.limbs);
  const scaleLimbs = splitF32(String(scale), tier.limbs);
  const snippet = [
    '// Adopt this POI snippet for ' + name + ' (Float32x' + tier.limbs + ').',
    '// Source POI scale ' + POI.scale + ' underflows f32, so this view uses a',
    '// zoom that this Float32 expansion can still resolve for this POI.',
    'const POI_X: ' + tier.vec + ' = ' + vecLit(tier.vec, x) + ';',
    'const POI_Y: ' + tier.vec + ' = ' + vecLit(tier.vec, y) + ';',
    'const POI_SCALE: ' + tier.vec + ' = ' + vecLit(tier.vec, scaleLimbs) + ';',
    'const MAX_ITER: u32 = ' + maxIter + 'u;',
    '',
    'fn pixelC(gid: vec2u, size: vec2u) -> array<' + tier.vec + ', 2> {',
    '  let u = div(mul(f32(gid.x) + 0.5, 2.0), f32(size.x)) - 1.0;',
    '  let v = 1.0 - div(mul(f32(gid.y) + 0.5, 2.0), f32(size.y));',
    '  let cx = ' + tier.add + '(POI_X, ' + tier.mul + '(POI_SCALE, ' + tier.vec + '(u, ' + zeroVec(tier.limbs - 1) + ')));',
    '  let cy = ' + tier.add + '(POI_Y, ' + tier.mul + '(POI_SCALE, ' + tier.vec + '(v, ' + zeroVec(tier.limbs - 1) + ')));',
    '  return array<' + tier.vec + ', 2>(cx, cy);',
    '}',
    ''
  ].join('\n');
  return { snippet, scale, maxIter, x, y };
}

function kernelSource(name) {
  const t = TIERS[name];
  const z = t.vec + '(' + zeroVec(t.limbs) + ')';
  return `
@group(0) @binding(0) var<storage, read_write> outIters: array<u32>;
@group(0) @binding(1) var<uniform> params: vec4u;

@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  let size = params.xy;
  if (gid.x >= size.x || gid.y >= size.y) { return; }
  let c = pixelC(gid.xy, size);
  var zx = ${z};
  var zy = ${z};
  var iter = 0u;
  loop {
    if (iter >= MAX_ITER) { break; }
    let xx = ${t.mul}(zx, zx);
    let yy = ${t.mul}(zy, zy);
    if (xx[0] + yy[0] > 4.0) { break; }
    let xy = ${t.mul}(zx, zy);
    zx = ${t.add}(${t.sub}(xx, yy), c[0]);
    zy = ${t.add}(${t.add}(xy, xy), c[1]);
    iter = iter + 1u;
  }
  outIters[gid.y * size.x + gid.x] = iter;
}
`;
}

function escapeRange(iters, maxIter) {
  let minEsc = maxIter;
  let maxEsc = 0;
  for (let i = 0; i < iters.length; i++) {
    const it = iters[i];
    if (it < maxIter) {
      if (it < minEsc) minEsc = it;
      if (it > maxEsc) maxEsc = it;
    }
  }
  return { minEsc, maxEsc, span: Math.max(1, maxEsc - minEsc) };
}

function shade(iter, maxIter, range, palette) {
  if (iter >= maxIter) {
    return palette === 'cpu' ? [42, 12, 4] : [4, 10, 28];
  }
  const linear = (iter - range.minEsc) / range.span;
  const t = Math.pow(Math.max(0, Math.min(1, linear)), palette === 'cpu' ? 0.55 : 0.42);
  if (palette === 'cpu') {
    return [
      Math.round(118 + 137 * t),
      Math.round(28 + 150 * t * t),
      Math.round(6 + 28 * t)
    ];
  }
  return [
    Math.round(8 + 36 * t),
    Math.round(48 + 172 * t),
    Math.round(118 + 137 * t)
  ];
}

function drawGpu(iters, maxIter) {
  const ctx = ui.view.getContext('2d');
  const img = ctx.createImageData(WIDTH, HEIGHT);
  const range = escapeRange(iters, maxIter);
  for (let i = 0; i < WIDTH * HEIGHT; i++) {
    const rgb = shade(iters[i], maxIter, range, 'gpu');
    const o = i * 4;
    img.data[o] = rgb[0];
    img.data[o + 1] = rgb[1];
    img.data[o + 2] = rgb[2];
    img.data[o + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
}

function drawSplit(gpuIters, cpuIters, cpuSize, maxIter) {
  const ctx = ui.view.getContext('2d');
  const img = ctx.createImageData(WIDTH, HEIGHT);
  const rangeGpu = escapeRange(gpuIters, maxIter);
  const rangeCpu = escapeRange(cpuIters, maxIter);
  const range = {
    minEsc: Math.min(rangeGpu.minEsc, rangeCpu.minEsc),
    maxEsc: Math.max(rangeGpu.maxEsc, rangeCpu.maxEsc),
    span: 1
  };
  range.span = Math.max(1, range.maxEsc - range.minEsc);
  for (let j = 0; j < HEIGHT; j++) {
    for (let i = 0; i < WIDTH; i++) {
      const gpuSide = i / WIDTH > j / HEIGHT;
      let rgb;
      if (gpuSide) {
        rgb = shade(gpuIters[j * WIDTH + i], maxIter, range, 'gpu');
      } else {
        const ci = Math.min(cpuSize - 1, Math.floor(i * cpuSize / WIDTH));
        const cj = Math.min(cpuSize - 1, Math.floor(j * cpuSize / HEIGHT));
        rgb = shade(cpuIters[cj * cpuSize + ci], maxIter, range, 'cpu');
      }
      const o = (j * WIDTH + i) * 4;
      img.data[o] = rgb[0];
      img.data[o + 1] = rgb[1];
      img.data[o + 2] = rgb[2];
      img.data[o + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(WIDTH, HEIGHT);
  ctx.strokeStyle = '#fff';
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.font = 'bold 16px Open Sans';
  ctx.fillStyle = '#fff';
  ctx.fillText('GPU Jampary', WIDTH - 128, 22);
  ctx.fillText('CPU Jampary', 10, HEIGHT - 12);
}

async function loadLib(name) {
  if (libCache[name]) return libCache[name];
  const res = await fetch(TIERS[name].file);
  if (!res.ok) throw new Error('Failed to load ' + TIERS[name].file);
  libCache[name] = await res.text();
  return libCache[name];
}

async function initGpu() {
  if (!navigator.gpu) throw new Error('WebGPU is not available in this browser');
  const adapter = await navigator.gpu.requestAdapter();
  if (!adapter) throw new Error('No WebGPU adapter');
  const device = await adapter.requestDevice();
  device.lost.then(info => setStatus('GPU device lost: ' + info.message));
  return device;
}

function parseMaxIter(snippet, fallback) {
  const m = snippet.match(/const\s+MAX_ITER\s*:\s*u32\s*=\s*(\d+)u/);
  return m ? Number(m[1]) : fallback;
}

function parseScale(snippet, fallback) {
  const m = snippet.match(/const\s+POI_SCALE\s*:\s*vec[234]f\s*=\s*vec[234]f\(([^,\)]+)/);
  return m ? Number(m[1]) : fallback;
}

async function renderGpu(name, snippet, width, height) {
  const device = gpu;
  const lib = await loadLib(name);
  const code = lib + '\n' + snippet + '\n' + kernelSource(name);
  const module = device.createShaderModule({ code });
  const info = await module.getCompilationInfo();
  const errors = info.messages.filter(m => m.type === 'error');
  if (errors.length) {
    throw new Error(errors.map(e => e.lineNum + ':' + e.linePos + ' ' + e.message).join('\n'));
  }
  const pipeline = device.createComputePipeline({
    layout: 'auto',
    compute: { module, entryPoint: 'main' }
  });
  const count = width * height;
  const outBuf = device.createBuffer({
    size: count * 4,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC
  });
  const readBuf = device.createBuffer({
    size: count * 4,
    usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ
  });
  const uniform = device.createBuffer({
    size: 16,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
  });
  device.queue.writeBuffer(uniform, 0, new Uint32Array([width, height, 0, 0]));
  const bind = device.createBindGroup({
    layout: pipeline.getBindGroupLayout(0),
    entries: [
      { binding: 0, resource: { buffer: outBuf } },
      { binding: 1, resource: { buffer: uniform } }
    ]
  });
  const enc = device.createCommandEncoder();
  const pass = enc.beginComputePass();
  pass.setPipeline(pipeline);
  pass.setBindGroup(0, bind);
  pass.dispatchWorkgroups(Math.ceil(width / 8), Math.ceil(height / 8));
  pass.end();
  enc.copyBufferToBuffer(outBuf, 0, readBuf, 0, count * 4);
  device.queue.submit([enc.finish()]);
  await readBuf.mapAsync(GPUMapMode.READ);
  const iters = new Uint32Array(readBuf.getMappedRange().slice(0));
  readBuf.unmap();
  outBuf.destroy();
  readBuf.destroy();
  uniform.destroy();
  return iters;
}

function cpuMandelbrot(name, width, height, maxIter, scale) {
  const J = window.Jampary;
  const tier = TIERS[name];
  J.setMode('fixed');
  J.setPrecision(220);
  const px = J.from(POI.x);
  const py = J.from(POI.y);
  const sc = J.from(String(scale));
  J.setMode(tier.cpuMode);
  J.setPrecision(tier.cpuDigits);
  const cx0 = J.from(px.toString(tier.cpuDigits + 8));
  const cy0 = J.from(py.toString(tier.cpuDigits + 8));
  const scaleJ = J.from(sc.toString(tier.cpuDigits + 8));
  const iters = new Uint32Array(width * height);
  for (let j = 0; j < height; j++) {
    const v = 1 - (2 * (j + 0.5)) / height;
    const cy = J.add(cy0, J.mul(scaleJ, v));
    for (let i = 0; i < width; i++) {
      const u = (2 * (i + 0.5)) / width - 1;
      const cx = J.add(cx0, J.mul(scaleJ, u));
      const zx = J.float(0);
      const zy = J.float(0);
      let iter = 0;
      while (iter < maxIter) {
        const fx = J.toNumber(zx);
        const fy = J.toNumber(zy);
        if (fx * fx + fy * fy > 4) break;
        J.csqrAdd(zx, zy, cx, cy);
        iter++;
      }
      iters[j * width + i] = iter;
    }
  }
  return iters;
}

function compareIters(gpuIters, cpuIters, maxIter) {
  let exact = 0;
  let near = 0;
  let mismatch = 0;
  let maxDiff = 0;
  for (let i = 0; i < gpuIters.length; i++) {
    const d = Math.abs(gpuIters[i] - cpuIters[i]);
    if (d > maxDiff) maxDiff = d;
    if (d === 0) exact++;
    else if (d <= 2 || gpuIters[i] >= maxIter && cpuIters[i] >= maxIter) near++;
    else mismatch++;
  }
  return { exact, near, mismatch, maxDiff, total: gpuIters.length };
}

function markButtons() {
  for (const name of Object.keys(ui.buttons)) {
    ui.buttons[name].classList.toggle('active', name === tierName);
  }
}

async function showTier(name, snippetOverride) {
  tierName = name;
  markButtons();
  view = buildSnippet(name);
  const snippet = snippetOverride != null ? snippetOverride : view.snippet;
  ui.snippet.value = snippet;
  const maxIter = parseMaxIter(snippet, view.maxIter);
  const scale = parseScale(snippet, view.scale);
  view.scale = scale;
  view.maxIter = maxIter;
  ui.meta.textContent =
    name + ' · scale ' + scale.toExponential(6) +
    ' · maxIter ' + maxIter +
    ' · Float32x' + TIERS[name].limbs;
  setStatus('Rendering ' + name + ' on GPU...');
  ui.smoke.textContent = '';
  const t0 = performance.now();
  lastIters = await renderGpu(name, snippet, WIDTH, HEIGHT);
  drawGpu(lastIters, maxIter);
  setStatus(name + ' GPU frame ' + (performance.now() - t0).toFixed(1) + ' ms');
}

async function runSmoke() {
  if (!lastIters || !view) return;
  ui.smokeBtn.disabled = true;
  setStatus('CPU smoke test vs GPU (' + SMOKE + '×' + SMOKE + ')...');
  await new Promise(r => setTimeout(r, 0));
  const snippet = ui.snippet.value;
  const maxIter = parseMaxIter(snippet, view.maxIter);
  const scale = parseScale(snippet, view.scale);
  const gpuSmall = await renderGpu(tierName, snippet, SMOKE, SMOKE);
  const t0 = performance.now();
  const cpuIters = cpuMandelbrot(tierName, SMOKE, SMOKE, maxIter, scale);
  const cpuMs = performance.now() - t0;
  drawSplit(lastIters, cpuIters, SMOKE, maxIter);
  const stats = compareIters(gpuSmall, cpuIters, maxIter);
  const pct = (100 * stats.exact / stats.total).toFixed(1);
  ui.smoke.textContent =
    'CPU Jampary ' + TIERS[tierName].cpuMode +
    ' vs GPU Float32x' + TIERS[tierName].limbs +
    ': exact ' + stats.exact + '/' + stats.total +
    ' (' + pct + '%), near ' + stats.near +
    ', mismatch ' + stats.mismatch +
    ', max Δiter ' + stats.maxDiff +
    ', CPU ' + cpuMs.toFixed(0) + ' ms. ' +
    'CPU is in coarse resolution (' + SMOKE + '×' + SMOKE + '). ' +
    'CPU expansions use f64 limbs, GPU uses f32 limbs, so a few boundary pixels can differ.';
  setStatus('Smoke test finished');
  ui.smokeBtn.disabled = false;
}

async function boot() {
  try {
    gpu = await initGpu();
    ui.smokeBtn.disabled = false;
    ui.apply.disabled = false;
    for (const name of Object.keys(ui.buttons)) ui.buttons[name].disabled = false;
    await showTier('double');
  } catch (err) {
    console.error(err);
    setStatus(String(err.message || err));
  }
}

for (const name of Object.keys(ui.buttons)) {
  ui.buttons[name].addEventListener('click', () => {
    showTier(name).catch(err => {
      console.error(err);
      setStatus(String(err.message || err));
    });
  });
}

ui.apply.addEventListener('click', () => {
  showTier(tierName, ui.snippet.value).catch(err => {
    console.error(err);
    setStatus(String(err.message || err));
  });
});

ui.smokeBtn.addEventListener('click', () => {
  runSmoke().catch(err => {
    console.error(err);
    setStatus(String(err.message || err));
    ui.smokeBtn.disabled = false;
  });
});

boot();
