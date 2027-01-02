// Public entry point for jampary/webgpu and the standalone JamparyWebGPU script.
export { initWebGPU, hasHardwareFma, hasFloatExpansion, wgslPrelude } from './webgpu/jampary.js';
export { GUARD_SELECT, GUARD_BITCAST_XOR } from './webgpu/fma.wgsl.js';
export type { WgslGuard, WgslOptions } from './webgpu/fma.wgsl.js';
export { wgslF32 } from './webgpu/f32.wgsl.js';
export { wgslF32x2 } from './webgpu/f32x2.wgsl.js';
export { wgslF32x3 } from './webgpu/f32x3.wgsl.js';
export { wgslF32x4 } from './webgpu/f32x4.wgsl.js';
export { fixedPrelude } from './webgpu/fixed.js';
export type { FixedPreludeOptions } from './webgpu/fixed.js';
