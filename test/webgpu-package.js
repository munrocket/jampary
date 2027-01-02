// Exercise the public package export and the standalone script without a GPU.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import * as webgpu from 'jampary/webgpu';

const script = readFileSync(new URL('../dist/webgpu.js', import.meta.url), 'utf8');
const browser = runInNewContext(script + '\nJamparyWebGPU');
assert.deepEqual(Object.keys(browser).sort(), Object.keys(webgpu).sort());

const kernels = ['wgslF32', 'wgslF32x2', 'wgslF32x3', 'wgslF32x4'];
for (const [index, kernel] of kernels.entries()) {
  for (const guard of [webgpu.GUARD_SELECT, webgpu.GUARD_BITCAST_XOR]) {
    for (const fma of [true, false]) {
      const options = { guard, fma };
      const prelude = webgpu.wgslPrelude(index + 1, options);
      assert.equal(prelude, browser.wgslPrelude(index + 1, options));
      assert.equal(webgpu[kernel](options), browser[kernel](options));
      assert.ok(prelude.startsWith(webgpu[kernel](options)));
    }
  }
}

assert.equal(webgpu.wgslPrelude(5), browser.fixedPrelude(5));
assert.equal(webgpu.fixedPrelude(2, { math: false }), browser.fixedPrelude(2, { math: false }));
for (const api of [webgpu, browser]) {
  assert.throws(() => api.wgslPrelude(0), /positive integer/);
  assert.throws(() => api.fixedPrelude(1.5), /positive integer/);
  assert.equal(await api.initWebGPU(null), false);
  assert.equal(api.hasHardwareFma(), false);
  assert.equal(api.hasFloatExpansion(), true);
}
