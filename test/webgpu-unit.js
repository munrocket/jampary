import { wgslF32 } from '../src/webgpu/f32.wgsl.js';
import { wgslF32x2 } from '../src/webgpu/f32x2.wgsl.js';
import { wgslF32x3 } from '../src/webgpu/f32x3.wgsl.js';
import { wgslF32x4 } from '../src/webgpu/f32x4.wgsl.js';
import { fixedPrelude } from '../src/webgpu/fixed.js';

const statusEl = document.getElementById('status');
const rowsEl = document.getElementById('rows');
const runBtn = document.getElementById('run');

function f32(word) {
  return new Float32Array(new Uint32Array([word >>> 0]).buffer)[0];
}

function near(got, expected) {
  const scale = Math.max(1, Math.abs(expected));
  return Math.abs(got - expected) <= scale * 1e-5;
}

function i32(word) {
  return word | 0;
}

function f32Lit(x) {
  const s = String(x);
  return /[.eE]/.test(s) ? s : s + '.0';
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

const CASES = [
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

const UNARY = [
  { id: 'f32', lib: wgslF32, op: name => name + '11', lit: f32Lit, head: expr => expr },
  { id: 'f32x2', lib: wgslF32x2, op: name => name + '22', lit: x => `vec2f(${f32Lit(x)}, 0.0)`, head: expr => `(${expr}).x` },
  { id: 'f32x3', lib: wgslF32x3, op: name => name + '33', lit: x => `vec3f(${f32Lit(x)}, 0.0, 0.0)`, head: expr => `(${expr}).x` },
  { id: 'f32x4', lib: wgslF32x4, op: name => name + '44', lit: x => `vec4f(${f32Lit(x)}, 0.0, 0.0, 0.0)`, head: expr => `(${expr}).x` },
  { id: 'fixed', lib: fixedPrelude(2), op: name => name, lit: x => `fromF32(${f32Lit(x)})`, head: expr => `toF32(${expr})` }
];

for (const b of UNARY) {
  const call = (name, ...args) => `${b.op(name)}(${args.map(b.lit).join(', ')})`;
  const store = (expr, kind) => {
    const value = kind === 'i32' ? expr : b.head(expr);
    return `  outw[0] = bitcast<u32>(${value});`;
  };
  CASES.push(
    { name: b.id + ' sign(-4)', lib: b.lib, body: store(call('sign', -4), 'i32'), expect: -1, kind: 'i32' },
    { name: b.id + ' sign(0)', lib: b.lib, body: store(call('sign', 0), 'i32'), expect: 0, kind: 'i32' },
    { name: b.id + ' sign(4)', lib: b.lib, body: store(call('sign', 4), 'i32'), expect: 1, kind: 'i32' },
    { name: b.id + ' abs(-3)', lib: b.lib, body: store(call('abs', -3)), expect: 3 },
    { name: b.id + ' neg(-7)', lib: b.lib, body: store(call('neg', -7)), expect: 7 },
    { name: b.id + ' max(-2, 5)', lib: b.lib, body: store(call('max', -2, 5)), expect: 5 },
    { name: b.id + ' min(-2, 5)', lib: b.lib, body: store(call('min', -2, 5)), expect: -2 },
    { name: b.id + ' inv(4)', lib: b.lib, body: store(call('inv', 4)), expect: 0.25 }
  );
}

async function readWords(device, code) {
  const module = device.createShaderModule({ code });
  const info = await module.getCompilationInfo();
  const errors = info.messages.filter(m => m.type === 'error');
  if (errors.length) throw new Error(errors.map(e => e.lineNum + ':' + e.message).join('\n'));
  const pipeline = device.createComputePipeline({
    layout: 'auto',
    compute: { module, entryPoint: 'main' }
  });
  const outBuf = device.createBuffer({ size: 16, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
  const readBuf = device.createBuffer({ size: 16, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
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
  enc.copyBufferToBuffer(outBuf, 0, readBuf, 0, 16);
  device.queue.submit([enc.finish()]);
  await device.queue.onSubmittedWorkDone();
  await readBuf.mapAsync(GPUMapMode.READ);
  const words = new Uint32Array(readBuf.getMappedRange().slice(0));
  readBuf.unmap();
  outBuf.destroy();
  readBuf.destroy();
  return words;
}

function addRow(name, ok, detail) {
  const tr = document.createElement('tr');
  tr.innerHTML = '<td></td><td class="' + (ok ? 'pass' : 'fail') + '"></td>';
  tr.children[0].textContent = name;
  tr.children[1].textContent = ok ? 'pass' : detail;
  rowsEl.appendChild(tr);
}

async function runAll() {
  if (runBtn) runBtn.disabled = true;
  if (rowsEl) rowsEl.textContent = '';
  if (statusEl) statusEl.textContent = 'Running...';
  if (!navigator.gpu) {
    if (statusEl) statusEl.textContent = 'WebGPU is not available in this browser';
    if (runBtn) runBtn.disabled = false;
    return;
  }
  const adapter = await navigator.gpu.requestAdapter();
  if (!adapter) {
    if (statusEl) statusEl.textContent = 'No WebGPU adapter';
    if (runBtn) runBtn.disabled = false;
    return;
  }
  const device = await adapter.requestDevice();
  device.lost.then(info => {
    statusEl.textContent = 'GPU device lost: ' + info.message;
  });
  let passed = 0;
  for (const test of CASES) {
    try {
      const words = await readWords(device, shader(test.lib, test.body));
      const got = test.kind === 'i32' ? i32(words[0]) : f32(words[0]);
      const ok = test.kind === 'i32' ? got === test.expect : near(got, test.expect);
      if (ok) passed++;
      addRow(test.name, ok, 'got ' + got + ', expected ' + test.expect);
    } catch (err) {
      addRow(test.name, false, String(err && err.message ? err.message : err));
    }
  }
  if (statusEl) statusEl.textContent = passed + '/' + CASES.length + ' passed';
  if (runBtn) runBtn.disabled = false;
}

if (runBtn) {
  runBtn.addEventListener('click', () => {
    runAll().catch(err => {
      if (statusEl) statusEl.textContent = String(err && err.message ? err.message : err);
      runBtn.disabled = false;
    });
  });
}

runAll().catch(err => {
  if (statusEl) statusEl.textContent = String(err && err.message ? err.message : err);
  if (runBtn) runBtn.disabled = false;
});
