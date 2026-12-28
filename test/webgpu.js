import { wgslF32 } from '../src/webgpu/f32.wgsl.js';
import { wgslF32x2 } from '../src/webgpu/f32x2.wgsl.js';
import { wgslF32x3 } from '../src/webgpu/f32x3.wgsl.js';
import { wgslF32x4 } from '../src/webgpu/f32x4.wgsl.js';
import { fixedPrelude } from '../src/webgpu/fixed.js';
import { initWebGPU, hasHardwareFma } from '../src/webgpu/jampary.js';
import { setFmaBadge, fmaMode, FMA_LABEL } from './scripts/fma-badge.js';

const POI = {
  x: '-1.99996619445037030418434688506350579675531241540724851511761922944801584242342684381376129778868913812287046406560949864353810575744772166485672496092803920095725',
  y: '3.00138243679093832407249730397759249873468311907733352701742572801204749756148235811856472992884140755192241865049781816254790165146970932922277356467553911261128e-34',
  scale: '3.333e-157'
};

const F32_SIG_BITS = 24;

function supportedDigits(limbs) {
  return Math.floor(limbs * F32_SIG_BITS * Math.LN2 * Math.LOG10E);
}

function expansionTier(limbs, vec, op, lib, cpuMode, cpuDigits, scale) {
  return {
    kind: 'expansion',
    limbs,
    vec,
    add: 'add' + op,
    sub: 'sub' + op,
    mul: 'mul' + op,
    lib,
    cpuMode,
    cpuDigits,
    scale,
    digits: supportedDigits(limbs)
  };
}

const EXPANSION = {
  f32: expansionTier(1, 'f32', '11', wgslF32, 'f64', 15, 1e-5),
  f32x2: expansionTier(2, 'vec2f', '22', wgslF32x2, 'f64x2', 26, 1e-12),
  f32x3: expansionTier(3, 'vec3f', '33', wgslF32x3, 'f64x3', 41, 1e-16),
  f32x4: expansionTier(4, 'vec4f', '44', wgslF32x4, 'f64x4', 56, 1e-17)
};

const BASE = 256;

function gridSide() {
  if (tierName !== 'fixed') return BASE;
  if (fixedGrade >= 100) return BASE / 4;
  if (fixedGrade >= 50) return BASE / 2;
  return BASE;
}

function applyCanvas(side) {
  ui.view.width = side;
  ui.view.height = side;
  ui.view.style.width = '100%';
  ui.view.style.maxWidth = side + 'px';
  ui.view.style.height = 'auto';
  ui.view.style.aspectRatio = '1 / 1';
  ui.stage.style.width = '100%';
  ui.stage.style.maxWidth = side + 'px';
  ui.stage.style.flexBasis = 'auto';
}

const ui = {
  status: document.getElementById('status'),
  snippet: document.getElementById('snippet'),
  meta: document.getElementById('meta'),
  smoke: document.getElementById('smoke-result'),
  view: document.getElementById('view'),
  stage: document.querySelector('.stage'),
  apply: document.getElementById('apply'),
  smokeBtn: document.getElementById('smoke'),
  buttons: {
    f32: document.getElementById('f32'),
    f32x2: document.getElementById('f32x2'),
    f32x3: document.getElementById('f32x3'),
    f32x4: document.getElementById('f32x4'),
    'fixed-30': document.getElementById('fixed-30'),
    'fixed-50': document.getElementById('fixed-50'),
    'fixed-100': document.getElementById('fixed-100'),
    'fixed-157': document.getElementById('fixed-157')
  }
};

const FIXED_GRADES = [30, 50, 100, 157];
let fixedGrade = 30;

applyCanvas(BASE);

let gpu = null;
let tierName = 'f32x2';
let view = null;
let lastIters = null;

function setStatus(text) {
  ui.status.textContent = text;
}

function fixedDigits() {
  return fixedGrade;
}

function fixedLimbs(digits) {
  return Math.max(1, Math.ceil(digits * Math.log2(10) / 32));
}

function tierOf(name) {
  if (name !== 'fixed') return EXPANSION[name];
  const digits = fixedDigits();
  const limbs = fixedLimbs(digits);
  return {
    kind: 'fixed',
    limbs,
    digits,
    stored: POI_PACK.x.d.length,
    lib: opts => fixedPrelude(limbs, opts),
    cpuMode: 'fixed',
    cpuDigits: digits,
    scale: Number(POI.scale)
  };
}

function parseDecimal(str) {
  let s = String(str).trim();
  let sign = 1;
  if (s[0] === '-') { sign = -1; s = s.slice(1); }
  else if (s[0] === '+') s = s.slice(1);
  let exp10 = 0;
  const e = s.search(/[eE]/);
  if (e !== -1) {
    exp10 = Number(s.slice(e + 1));
    s = s.slice(0, e);
  }
  const dot = s.indexOf('.');
  if (dot !== -1) {
    exp10 -= s.length - dot - 1;
    s = s.slice(0, dot) + s.slice(dot + 1);
  }
  s = s.replace(/^0+/, '');
  if (!s) return { sign: 0, mag: 0n, exp10: 0, digits: 0 };
  return { sign, mag: BigInt(s), exp10, digits: s.length };
}

function divRoundEven(num, den) {
  if (den === 1n) return num;
  const q = num / den;
  const r = num % den;
  const twice = r * 2n;
  if (twice > den || (twice === den && (q & 1n) === 1n)) return q + 1n;
  return q;
}

function decimalToLimbs(str, n) {
  const { sign, mag, exp10 } = parseDecimal(str);
  const zero = { sign: 0, exp: 0, d: Array(n).fill(0) };
  if (sign === 0 || mag === 0n) return zero;
  let num;
  let den;
  if (exp10 >= 0) {
    num = mag * (10n ** BigInt(exp10));
    den = 1n;
  } else {
    num = mag;
    den = 10n ** BigInt(-exp10);
  }
  const cmpPow2 = (e) => {
    if (e >= 0) {
      const p = den << BigInt(e);
      return num < p ? -1 : num > p ? 1 : 0;
    }
    const p = num << BigInt(-e);
    return p < den ? -1 : p > den ? 1 : 0;
  };
  let lo = mag.toString(2).length - den.toString(2).length - 2;
  let hi = lo + 4;
  while (cmpPow2(hi) >= 0) hi++;
  while (cmpPow2(lo) < 0) lo--;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (cmpPow2(mid) >= 0) lo = mid;
    else hi = mid;
  }
  let exponent = lo + 1;
  const width = n * 32;
  const shift = width - exponent;
  let S = shift >= 0
    ? divRoundEven(num << BigInt(shift), den)
    : divRoundEven(num, den << BigInt(-shift));
  const limit = 1n << BigInt(width);
  if (S === limit) {
    S >>= 1n;
    exponent++;
  }
  const d = [];
  let x = S;
  for (let i = 0; i < n; i++) {
    d.push(Number(x & 0xffffffffn));
    x >>= 32n;
  }
  return { sign, exp: exponent, d };
}

function storeLimbs(str) {
  const digits = parseDecimal(str).digits;
  const n = Math.max(1, Math.ceil(digits * Math.log2(10) / 32) + 1);
  return decimalToLimbs(str, n);
}

function takeLimbs(src, n) {
  const full = src.d.length;
  const d = Array(n).fill(0);
  if (!src.sign) return { sign: 0, exp: 0, d };
  const count = Math.min(n, full);
  for (let k = 0; k < count; k++) d[n - 1 - k] = src.d[full - 1 - k];
  let exp = src.exp;
  if (full > n) {
    const next = src.d[full - n - 1] >>> 0;
    let sticky = false;
    for (let i = 0; i < full - n - 1; i++) if (src.d[i]) sticky = true;
    const roundUp = next > 0x80000000 || (next === 0x80000000 && (sticky || (d[0] & 1) === 1));
    if (roundUp) {
      let cy = 1;
      for (let i = 0; i < n && cy; i++) {
        const sum = d[i] + cy;
        d[i] = sum >>> 0;
        cy = sum >= 0x100000000 ? 1 : 0;
      }
      if (cy) {
        for (let i = 0; i < n; i++) d[i] = 0;
        d[n - 1] = 0x80000000;
        exp++;
      }
    }
  }
  return { sign: src.sign, exp, d };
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

function floorLog10Limbs(S, shift) {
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

function limbsToDecimal(pack) {
  if (!pack.sign) return '0';
  let S = 0n;
  for (let i = pack.d.length - 1; i >= 0; i--) S = (S << 32n) + BigInt(pack.d[i] >>> 0);
  const shift = pack.exp - pack.d.length * 32;
  const places = Math.max(8, Math.ceil(pack.d.length * 32 * Math.LN2 * Math.LOG10E) + 2);
  let exp10 = floorLog10Limbs(S, shift);
  const e = (places - 1) - exp10;
  let num = S * (5n ** BigInt(e));
  const p2 = shift + e;
  let q = p2 >= 0 ? num << BigInt(p2) : divRoundEven(num, 1n << BigInt(-p2));
  const limit = 10n ** BigInt(places);
  if (q >= limit) {
    q /= 10n;
    exp10++;
  }
  const qs = q.toString().padStart(places, '0');
  const frac = qs.slice(1).replace(/0+$/, '');
  const body = frac ? qs[0] + '.' + frac : qs[0];
  return (pack.sign < 0 ? '-' : '') + body + 'e' + exp10;
}

const POI_PACK = {
  x: storeLimbs(POI.x),
  y: storeLimbs(POI.y),
  scale: storeLimbs(POI.scale)
};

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
  const Real = window.Jampary.Real;
  const spec = 220;
  let rest = Real.from(str, spec);
  const limbs = [];
  const hiR = Real(spec);
  const next = Real(spec);
  for (let i = 0; i < n; i++) {
    const hi = Math.fround(rest.toNumber());
    limbs.push(hi);
    hiR.from(hi);
    next.copy(rest).sub(hiR);
    rest = next.clone();
  }
  return limbs;
}

function maxIterFor(scale) {
  const z = Math.log10(1 / scale);
  return Math.min(2048, Math.max(256, Math.round(8 * z * z)));
}

function fixedMaxIter(digits, scale) {
  if (digits === 100) return 10000;
  if (digits === 157) return 50100;
  return maxIterFor(scale);
}

function zeroVec(n) {
  return Array.from({ length: n }, () => '0.0').join(', ');
}

function splat(tier, component) {
  if (tier.limbs === 1) return component;
  return tier.vec + '(' + component + ', ' + zeroVec(tier.limbs - 1) + ')';
}

function buildExpansionSnippet(name, tier) {
  const scale = tier.scale;
  const maxIter = maxIterFor(scale);
  const x = splitF32(POI.x, tier.limbs);
  const y = splitF32(POI.y, tier.limbs);
  const scaleLimbs = splitF32(String(scale), tier.limbs);
  const bits = tier.limbs * F32_SIG_BITS;
  const exact = (bits * Math.LN2 * Math.LOG10E).toFixed(2);
  const lit = (limbs) => tier.limbs === 1 ? f32lit(limbs[0]) : vecLit(tier.vec, limbs);
  const snippet = [
    '// ' + name + ': ' + tier.limbs + ' × ' + F32_SIG_BITS + '-bit f32 significand = ' + bits + ' bits ≈ ' + exact + ' decimal digits.',
    '// Supported digits: ' + tier.digits + '.',
    '// Source POI scale ' + POI.scale + ' underflows f32, so this view uses scale ' + scale + '.',
    'const MAX_ITER: u32 = ' + maxIter + 'u;',
    'const POI_X: ' + tier.vec + ' = ' + lit(x) + ';',
    'const POI_Y: ' + tier.vec + ' = ' + lit(y) + ';',
    'const POI_SCALE: ' + tier.vec + ' = ' + lit(scaleLimbs) + ';',
    '',
    'fn pixelC(gid: vec2u, size: vec2u) -> array<' + tier.vec + ', 2> {',
    '  let u = (f32(gid.x) + 0.5) * 2.0 / f32(size.x) - 1.0;',
    '  let v = 1.0 - (f32(gid.y) + 0.5) * 2.0 / f32(size.y);',
    '  let cx = ' + tier.add + '(POI_X, ' + tier.mul + '(POI_SCALE, ' + splat(tier, 'u') + '));',
    '  let cy = ' + tier.add + '(POI_Y, ' + tier.mul + '(POI_SCALE, ' + splat(tier, 'v') + '));',
    '  return array<' + tier.vec + ', 2>(cx, cy);',
    '}',
    ''
  ].join('\n');
  return { snippet, scale, maxIter, x, y };
}

function u32Lit(v) {
  return '0x' + (v >>> 0).toString(16).padStart(8, '0') + 'u';
}

function limbLines(d) {
  const parts = d.map(u32Lit);
  const rows = [];
  for (let i = 0; i < parts.length; i += 6) rows.push(parts.slice(i, i + 6));
  return rows.map((row, i) => '  ' + row.join(', ') + (i + 1 < rows.length ? ',' : '')).join('\n');
}

function emitPack(name, pack) {
  const n = pack.d.length;
  return [
    'const ' + name + '_SIGN: i32 = ' + pack.sign + ';',
    'const ' + name + '_EXP: i32 = ' + pack.exp + ';',
    'const ' + name + '_D: array<u32, ' + n + '> = array<u32, ' + n + '>(',
    limbLines(pack.d),
    ');'
  ].join('\n');
}

function emitTake(fnName, packName, pack, n) {
  const full = pack.d.length;
  const count = Math.min(n, full);
  const lines = [
    'fn ' + fnName + '() -> Real {',
    '  var r = fixedZero();',
    '  r.sign = ' + packName + '_SIGN;',
    '  r.exp = ' + packName + '_EXP;'
  ];
  if (!pack.sign) {
    lines.push('  return r;', '}');
    return lines.join('\n');
  }
  lines.push('  for (var k = 0u; k < ' + count + 'u; k++) {');
  lines.push('    r.d[' + (n - 1) + 'u - k] = ' + packName + '_D[' + (full - 1) + 'u - k];');
  lines.push('  }');
  if (full > n) {
    const nextIndex = full - n - 1;
    lines.push('  let next = ' + packName + '_D[' + nextIndex + 'u];');
    if (nextIndex > 0) {
      lines.push('  var sticky = false;');
      lines.push('  for (var s = 0u; s < ' + nextIndex + 'u; s++) {');
      lines.push('    if (' + packName + '_D[s] != 0u) { sticky = true; }');
      lines.push('  }');
    } else {
      lines.push('  let sticky = false;');
    }
    lines.push('  let roundUp = next > 0x80000000u || (next == 0x80000000u && (sticky || (r.d[0u] & 1u) == 1u));');
    lines.push('  if (roundUp) {');
    lines.push('    var cy = 1u;');
    lines.push('    for (var j = 0u; j < ' + n + 'u; j++) {');
    lines.push('      let sum = r.d[j] + cy;');
    lines.push('      cy = select(0u, 1u, sum < r.d[j]);');
    lines.push('      r.d[j] = sum;');
    lines.push('      if (cy == 0u) { break; }');
    lines.push('    }');
    lines.push('    if (cy == 1u) {');
    lines.push('      for (var z = 0u; z < ' + n + 'u; z++) { r.d[z] = 0u; }');
    lines.push('      r.d[' + (n - 1) + 'u] = 0x80000000u;');
    lines.push('      r.exp = r.exp + 1i;');
    lines.push('    }');
    lines.push('  }');
  }
  lines.push('  return r;', '}');
  return lines.join('\n');
}

function pow2Limbs(exp2, n) {
  const d = Array(n).fill(0);
  d[n - 1] = 0x80000000;
  return { sign: 1, exp: exp2 + 1, d };
}

function fixedViewScale(tier) {
  const xPack = takeLimbs(POI_PACK.x, tier.limbs);
  const sPack = takeLimbs(POI_PACK.scale, tier.limbs);
  const width = tier.limbs * 32;
  const fits = sPack.sign !== 0 && Math.abs(xPack.exp - sPack.exp) < width;
  if (fits) return { scale: Number(POI.scale), pack: POI_PACK.scale, widened: false };
  const exp2 = xPack.exp - width + 32;
  return { scale: Math.pow(2, exp2), pack: pow2Limbs(exp2, tier.limbs), widened: true };
}

function buildFixedSnippet(tier) {
  const viewScale = fixedViewScale(tier);
  const scale = viewScale.scale;
  const maxIter = fixedMaxIter(tier.digits, scale);
  const storedDigits = parseDecimal(POI.x).digits;
  const snippet = [
    '// fixed POI at ' + storedDigits + ' decimal digits, stored as ' + POI_PACK.x.d.length + ' u32 limbs.',
    '// value = sign * S * 2^(exp - N*32), S = sum d[i] * 2^(32*i), d[0] least significant.',
    '// This shader uses the top ' + tier.limbs + ' limbs (' + tier.digits + ' requested digits).',
    viewScale.widened
      ? '// Source scale ' + POI.scale + ' is finer than ' + tier.limbs + ' u32 limbs, so the view uses the bottom limb.'
      : '// Source scale fits in these limbs.',
    '// scale ' + scale.toExponential(16),
    'const MAX_ITER: u32 = ' + maxIter + 'u;',
    emitPack('POI_X', POI_PACK.x),
    emitPack('POI_Y', POI_PACK.y),
    emitPack('POI_SCALE', viewScale.pack),
    '',
    'struct Pair { x: Real, y: Real }',
    '',
    emitTake('poiX', 'POI_X', POI_PACK.x, tier.limbs),
    '',
    emitTake('poiY', 'POI_Y', POI_PACK.y, tier.limbs),
    '',
    emitTake('poiScale', 'POI_SCALE', viewScale.pack, tier.limbs),
    '',
    'fn pixelC(gid: vec2u, size: vec2u) -> Pair {',
    '  let u = (f32(gid.x) + 0.5) * 2.0 / f32(size.x) - 1.0;',
    '  let v = 1.0 - (f32(gid.y) + 0.5) * 2.0 / f32(size.y);',
    '  let cx = add(poiX(), mul(poiScale(), fromF32(u)));',
    '  let cy = add(poiY(), mul(poiScale(), fromF32(v)));',
    '  return Pair(cx, cy);',
    '}',
    ''
  ].join('\n');
  return { snippet, scale, maxIter, x: POI_PACK.x, y: POI_PACK.y };
}

function buildSnippet(name) {
  const tier = tierOf(name);
  if (tier.kind === 'fixed') return buildFixedSnippet(tier);
  return buildExpansionSnippet(name, tier);
}

function kernelSource(name) {
  const t = tierOf(name);
  if (t.kind === 'fixed') {
    return `
@group(0) @binding(0) var<storage, read_write> outIters: array<u32>;
@group(0) @binding(1) var<uniform> params: vec4u;

@compute @workgroup_size(64, 1)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  let size = params.xy;
  let py = gid.y + params.z;
  if (gid.x >= size.x || py >= size.y) { return; }
  let c = pixelC(vec2u(gid.x, py), size);
  var zx = fixedZero();
  var zy = fixedZero();
  var iter = 0u;
  loop {
    if (iter >= MAX_ITER) { break; }
    let xx = mul(zx, zx);
    let yy = mul(zy, zy);
    if (toF32(add(xx, yy)) > 4.0) { break; }
    let xy = mul(zx, zy);
    zx = add(sub(xx, yy), c.x);
    zy = add(add(xy, xy), c.y);
    iter = iter + 1u;
  }
  outIters[py * size.x + gid.x] = iter;
}
`;
  }
  const z = t.limbs === 1 ? '0.0' : t.vec + '(' + zeroVec(t.limbs) + ')';
  const head = t.limbs === 1 ? '' : '[0]';
  return `
@group(0) @binding(0) var<storage, read_write> outIters: array<u32>;
@group(0) @binding(1) var<uniform> params: vec4u;

@compute @workgroup_size(64, 1)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  let size = params.xy;
  let py = gid.y + params.z;
  if (gid.x >= size.x || py >= size.y) { return; }
  let c = pixelC(vec2u(gid.x, py), size);
  var zx = ${z};
  var zy = ${z};
  var iter = 0u;
  loop {
    if (iter >= MAX_ITER) { break; }
    let xx = ${t.mul}(zx, zx);
    let yy = ${t.mul}(zy, zy);
    if (xx${head} + yy${head} > 4.0) { break; }
    let xy = ${t.mul}(zx, zy);
    zx = ${t.add}(${t.sub}(xx, yy), c[0]);
    zy = ${t.add}(${t.add}(xy, xy), c[1]);
    iter = iter + 1u;
  }
  outIters[py * size.x + gid.x] = iter;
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
  const side = ui.view.width;
  const img = ctx.createImageData(side, side);
  const range = escapeRange(iters, maxIter);
  for (let i = 0; i < side * side; i++) {
    const rgb = shade(iters[i], maxIter, range, 'gpu');
    const o = i * 4;
    img.data[o] = rgb[0];
    img.data[o + 1] = rgb[1];
    img.data[o + 2] = rgb[2];
    img.data[o + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
}

function drawSplit(gpuIters, cpuIters, maxIter) {
  const ctx = ui.view.getContext('2d');
  const side = ui.view.width;
  const img = ctx.createImageData(side, side);
  const rangeGpu = escapeRange(gpuIters, maxIter);
  const rangeCpu = escapeRange(cpuIters, maxIter);
  const range = {
    minEsc: Math.min(rangeGpu.minEsc, rangeCpu.minEsc),
    maxEsc: Math.max(rangeGpu.maxEsc, rangeCpu.maxEsc),
    span: 1
  };
  range.span = Math.max(1, range.maxEsc - range.minEsc);
  for (let j = 0; j < side; j++) {
    for (let i = 0; i < side; i++) {
      const gpuSide = i > j;
      let rgb;
      if (gpuSide) {
        rgb = shade(gpuIters[j * side + i], maxIter, range, 'gpu');
      } else {
        rgb = shade(cpuIters[j * side + i], maxIter, range, 'cpu');
      }
      const o = (j * side + i) * 4;
      img.data[o] = rgb[0];
      img.data[o + 1] = rgb[1];
      img.data[o + 2] = rgb[2];
      img.data[o + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(side, side);
  ctx.strokeStyle = '#fff';
  ctx.lineWidth = 1;
  ctx.stroke();
  const big = side >= 200;
  ctx.font = 'bold ' + (big ? 16 : 12) + 'px Open Sans';
  ctx.fillStyle = '#fff';
  ctx.fillText(big ? 'GPU Jampary' : 'GPU', big ? side - 128 : side - 34, big ? 22 : 16);
  ctx.fillText(big ? 'CPU Jampary' : 'CPU', 6, side - 8);
}

async function initGpu() {
  if (!navigator.gpu) throw new Error('WebGPU is not available in this browser');
  const adapter = await navigator.gpu.requestAdapter();
  if (!adapter) throw new Error('No WebGPU adapter');
  const device = await adapter.requestDevice();
  device.lost.then(info => setStatus('GPU device lost: ' + info.message));
  await initWebGPU(device);
  setFmaBadge(fmaMode());
  return device;
}

function parseMaxIter(snippet, fallback) {
  const m = snippet.match(/const\s+MAX_ITER\s*:\s*u32\s*=\s*(\d+)u/);
  return m ? Number(m[1]) : fallback;
}

function parseScale(snippet, fallback) {
  const noted = snippet.match(/\/\/\s*scale\s+([0-9.eE+-]+)/);
  if (noted) return Number(noted[1]);
  const vec = snippet.match(/const\s+POI_SCALE\s*:\s*vec[234]f\s*=\s*vec[234]f\(([^,\)]+)/);
  if (vec) return Number(vec[1]);
  const scalar = snippet.match(/const\s+POI_SCALE\s*:\s*f32\s*=\s*([^;]+);/);
  if (scalar) return Number(scalar[1]);
  return fallback;
}

const SNIPPET_MATH_RE = /\b(?:abs|sign|cmp|neg|max|min|inv|sqr|sqrt|sin|cos|exp|log|pow)(?:11|22|33|44)?\s*\(/;
const pipelineCache = new Map();
let renderSeq = 0;

function stripHeightFor(tier, height, maxIter) {
  if (tier.kind === 'fixed') {
    if (tier.limbs >= 15 || maxIter >= 20000) return Math.min(height, 2);
    if (tier.limbs >= 10 || maxIter >= 5000) return Math.min(height, 8);
    if (tier.limbs >= 6) return Math.min(height, 16);
    return Math.min(height, 32);
  }
  if (!hasHardwareFma() && tier.limbs >= 4) return Math.min(height, 32);
  if (!hasHardwareFma() && tier.limbs >= 3) return Math.min(height, 64);
  return height;
}

async function getKernelPipeline(device, code, lost) {
  let p = pipelineCache.get(code);
  if (!p) {
    p = (async () => {
      const module = device.createShaderModule({ code });
      if (typeof module.getCompilationInfo === 'function') {
        const info = await Promise.race([module.getCompilationInfo(), lost]);
        const errors = info.messages.filter(m => m.type === 'error');
        if (errors.length) {
          throw new Error(errors.map(e => e.lineNum + ':' + e.linePos + ' ' + e.message).join('\n'));
        }
      }
      if (typeof device.createComputePipelineAsync === 'function') {
        return Promise.race([
          device.createComputePipelineAsync({ layout: 'auto', compute: { module, entryPoint: 'main' } }),
          lost
        ]);
      }
      return device.createComputePipeline({ layout: 'auto', compute: { module, entryPoint: 'main' } });
    })();
    p.catch(() => pipelineCache.delete(code));
    pipelineCache.set(code, p);
  }
  return p;
}

async function renderGpu(name, snippet, width, height, maxIter, seq) {
  const device = gpu;
  const lost = device.lost.then(info => {
    throw new Error('GPU device lost: ' + (info && info.message ? info.message : 'unknown'));
  });
  lost.catch(() => {});

  const tier = tierOf(name);
  const needMath = SNIPPET_MATH_RE.test(snippet);
  const lib = typeof tier.lib === 'function' ? tier.lib({ math: needMath }) : tier.lib;
  const code = lib + '\n' + snippet + '\n' + kernelSource(name);
  const pipeline = await getKernelPipeline(device, code, lost);
  if (seq !== renderSeq) return null;

  const count = width * height;
  const stripH = stripHeightFor(tier, height, maxIter);
  let outBuf = null;
  let readBuf = null;
  let uniform = null;
  try {
    outBuf = device.createBuffer({
      size: count * 4,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC
    });
    readBuf = device.createBuffer({
      size: count * 4,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ
    });
    uniform = device.createBuffer({
      size: 16,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
    });
    const bind = device.createBindGroup({
      layout: pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: outBuf } },
        { binding: 1, resource: { buffer: uniform } }
      ]
    });
    const wgX = Math.ceil(width / 64);
    for (let y0 = 0; y0 < height; y0 += stripH) {
      if (seq !== renderSeq) return null;
      const rows = Math.min(stripH, height - y0);
      device.queue.writeBuffer(uniform, 0, new Uint32Array([width, height, y0, rows]));
      const enc = device.createCommandEncoder();
      const pass = enc.beginComputePass();
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, bind);
      pass.dispatchWorkgroups(wgX, rows);
      pass.end();
      if (y0 + rows >= height) {
        enc.copyBufferToBuffer(outBuf, 0, readBuf, 0, count * 4);
      }
      device.queue.submit([enc.finish()]);
      if (y0 + rows < height) {
        await Promise.race([device.queue.onSubmittedWorkDone(), lost]);
      }
    }
    await Promise.race([readBuf.mapAsync(GPUMapMode.READ), lost]);
    const iters = new Uint32Array(readBuf.getMappedRange().slice(0));
    readBuf.unmap();
    return iters;
  } finally {
    if (outBuf) outBuf.destroy();
    if (readBuf) readBuf.destroy();
    if (uniform) uniform.destroy();
  }
}

function cpuMandelbrot(name, width, height, maxIter, scale) {
  const J = window.Jampary;
  const Real = J.Real;
  const tier = tierOf(name);
  let spec;
  let cx0;
  let cy0;
  let scaleJ;
  if (tier.kind === 'fixed') {
    spec = Math.max(tier.digits, Math.ceil(tier.limbs * 32 * Math.LN2 * Math.LOG10E) + 4);
    cx0 = Real.from(limbsToDecimal(takeLimbs(POI_PACK.x, tier.limbs)), spec);
    cy0 = Real.from(limbsToDecimal(takeLimbs(POI_PACK.y, tier.limbs)), spec);
    scaleJ = Real.from(limbsToDecimal(takeLimbs(fixedViewScale(tier).pack, tier.limbs)), spec);
  } else {
    const px = Real.from(POI.x, 220);
    const py = Real.from(POI.y, 220);
    const sc = Real.from(String(scale), 220);
    spec = tier.cpuMode;
    cx0 = Real.from(px.toString(tier.cpuDigits + 8), spec);
    cy0 = Real.from(py.toString(tier.cpuDigits + 8), spec);
    scaleJ = Real.from(sc.toString(tier.cpuDigits + 8), spec);
  }
  const iters = new Uint32Array(width * height);
  const csqrAdd = JamparyMandel.csqrAdd(spec);
  const cy = Real(spec);
  const cx = Real(spec);
  const zx = Real(spec);
  const zy = Real(spec);
  const xx = Real(spec);
  const yy = Real(spec);
  const xy = Real(spec);
  const tmp = Real(spec);
  const vv = Real(spec);
  const uu = Real(spec);
  for (let j = 0; j < height; j++) {
    const v = 1 - (2 * (j + 0.5)) / height;
    vv.from(v);
    tmp.copy(scaleJ).mul(vv);
    cy.copy(cy0).add(tmp);
    for (let i = 0; i < width; i++) {
      const u = (2 * (i + 0.5)) / width - 1;
      uu.from(u);
      tmp.copy(scaleJ).mul(uu);
      cx.copy(cx0).add(tmp);
      zx.from('0');
      zy.from('0');
      xx.from('0');
      yy.from('0');
      xy.from('0');
      let iter = 0;
      while (iter < maxIter) {
        const fx = zx.toNumber();
        const fy = zy.toNumber();
        if (fx * fx + fy * fy > 4) break;
        csqrAdd(zx, zy, xx, yy, xy, cx, cy);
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
  const active = tierName === 'fixed' ? 'fixed-' + fixedGrade : tierName;
  for (const name of Object.keys(ui.buttons)) {
    ui.buttons[name].classList.toggle('active', name === active);
  }
}

function metaText(name, scale, maxIter) {
  const tier = tierOf(name);
  if (tier.kind === 'fixed') {
    const used = takeLimbs(POI_PACK.x, tier.limbs);
    const scalePack = takeLimbs(POI_PACK.scale, tier.limbs);
    const fits = scalePack.sign !== 0 && Math.abs(used.exp - scalePack.exp) < tier.limbs * 32;
    return tier.digits + ' digits · ' + tier.limbs + ' limbs · ' +
      scale.toExponential(3) + (fits ? '' : ' widened') + ' · ' + maxIter + ' iter';
  }
  return tier.digits + ' digits · ' + fmaMode() + ' · ' +
    scale.toExponential(3) + ' · ' + maxIter + ' iter';
}

async function showTier(name, snippetOverride) {
  const seq = ++renderSeq;
  tierName = name;
  markButtons();
  view = buildSnippet(name);
  const snippet = snippetOverride != null ? snippetOverride : view.snippet;
  ui.snippet.value = snippet;
  const maxIter = parseMaxIter(snippet, view.maxIter);
  const scale = parseScale(snippet, view.scale);
  view.scale = scale;
  view.maxIter = maxIter;
  ui.meta.textContent = metaText(name, scale, maxIter);
  const side = gridSide();
  applyCanvas(side);
  setStatus('Rendering ' + name + ' on GPU (' + side + '×' + side + ')...');
  ui.smoke.textContent = '';
  const t0 = performance.now();
  const iters = await renderGpu(name, snippet, side, side, maxIter, seq);
  if (!iters || seq !== renderSeq) return;
  lastIters = iters;
  drawGpu(lastIters, maxIter);
  setStatus(name + ' GPU frame ' + (performance.now() - t0).toFixed(1) + ' ms · ' + side + '×' + side);
}

async function runSmoke() {
  if (!lastIters || !view) return;
  ui.smokeBtn.disabled = true;
  const side = ui.view.width;
  setStatus('CPU test ' + side + '×' + side + '...');
  await new Promise(r => setTimeout(r, 0));
  const snippet = ui.snippet.value;
  const maxIter = parseMaxIter(snippet, view.maxIter);
  const scale = parseScale(snippet, view.scale);
  const t0 = performance.now();
  const cpuIters = cpuMandelbrot(tierName, side, side, maxIter, scale);
  const cpuMs = performance.now() - t0;
  drawSplit(lastIters, cpuIters, maxIter);
  const stats = compareIters(lastIters, cpuIters, maxIter);
  const cpuTime = 'CPU ' + cpuMs.toFixed(0) + ' ms';
  ui.smoke.textContent =
    cpuTime + ' · exact ' + stats.exact + '/' + stats.total +
    ' · near ' + stats.near +
    ' · mismatch ' + stats.mismatch;
  setStatus(cpuTime + ' · ' + side + '×' + side);
  ui.smokeBtn.disabled = false;
}

function fail(err) {
  setStatus(String(err && err.message ? err.message : err));
  setFmaBadge(gpu ? fmaMode() : FMA_LABEL.none);
}

async function boot() {
  try {
    gpu = await initGpu();
    ui.smokeBtn.disabled = false;
    ui.apply.disabled = false;
    for (const name of Object.keys(ui.buttons)) ui.buttons[name].disabled = false;
    await showTier('f32x2');
  } catch (err) {
    fail(err);
  }
}

for (const name of Object.keys(EXPANSION)) {
  ui.buttons[name].textContent = EXPANSION[name].digits + ' | ' + name;
}
for (const grade of FIXED_GRADES) {
  ui.buttons['fixed-' + grade].textContent = grade + ' | fixed';
}

for (const name of Object.keys(ui.buttons)) {
  ui.buttons[name].addEventListener('click', () => {
    if (name.indexOf('fixed-') === 0) {
      fixedGrade = Number(name.slice(6));
      showTier('fixed').catch(fail);
      return;
    }
    showTier(name).catch(fail);
  });
}

ui.apply.addEventListener('click', () => {
  showTier(tierName, ui.snippet.value).catch(fail);
});

ui.smokeBtn.addEventListener('click', () => {
  runSmoke().catch(err => {
    fail(err);
    ui.smokeBtn.disabled = false;
  });
});

boot();
