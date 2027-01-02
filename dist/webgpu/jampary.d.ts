import { initWebGPU, hasHardwareFma, hasFloatExpansion } from './fma.wgsl.js';
import type { WgslOptions } from './fma.wgsl.js';
export { initWebGPU, hasHardwareFma, hasFloatExpansion };
export declare function wgslPrelude(limbs: number, options?: WgslOptions): string;
