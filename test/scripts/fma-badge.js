// Shared display of the GPU FMA path used by the WGSL preludes:
//   hw_fma    - single-rounded hardware `fma()` (twoProd uses fma, cheapest)
//   sw_fma    - Dekker split + twoSum software fma111 (no hardware fma on this GPU)
//   no webgpu - CPU tests only, WGSL suites are skipped.

import { hasHardwareFma } from '../../src/webgpu/jampary.js';

export const FMA_LABEL = {
  hw: 'hw_fma',
  sw: 'sw_fma',
  none: 'no webgpu',
};

const FMA_STATE = {
  hw: 'pass',
  sw: 'warn',
  none: 'skip',
};

/** `hw_fma` when the probe saw single-rounded hardware fma, else `sw_fma`. */
export function fmaMode() {
  return hasHardwareFma() ? FMA_LABEL.hw : FMA_LABEL.sw;
}

export function setFmaBadge(mode) {
  const el = document.getElementById('fma-mode');
  if (!el) return;
  el.textContent = mode;
  el.className = 'badge ' + (FMA_STATE[mode] || 'skip');
}
