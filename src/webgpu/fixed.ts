// Fixed-precision limb arithmetic for WebGPU.
//
// External layout (ABI):
//   struct Real { sign: i32, exp: i32, d: array<u32, N> }
//   value = sign * S * 2^(exp - N*32), S = sum d[i] * 2^(32*i), d[0] LSB.
//   Normalized so bit 31 of d[N-1] is set (or sign == 0 for zero).
//
// GPU architecture:
//   1. Zero-spill SROA for N <= 20 (fixed-30 N=4, fixed-50 N=6, fixed-100 N=11,
//      fixed-157 N=17, up to 640-bit):
//      Every function (add, sub, mul, sqr, cmp, norm, shl, toF32) uses 100%
//      compile-time constant limb indices — zero dynamic array indexing anywhere,
//      so Tint/Metal/DXC promotes the entire Real struct into hardware registers.
//   2. Unsigned 11-bit exact FP32 dot4 convolution (mul, fixedSqr, fixedMulTopK):
//      Each u32 limb unpacks in parallel (zero carry chain) into unsigned 11-bit
//      digits in [0, 2047] stored in f32. Four products sum to at most
//      4 * 2047^2 = 16,760,836 < 2^24 = 16,777,216 — 100% bit-exact in f32
//      and immune to FP contraction, with unsigned u32 carry collapse (safe up to
//      M = 1024 digits = 11,264 bits).
//      - k <= 20: 100% unrolled zero-array dot4 with inline r.d[w] repacking
//        (keeps peak live carry digits <= 3 to minimize register pressure).
//      - k > 20: 4-column zero-padded register-blocked dot4 convolution (~3x fewer
//        local-memory loads, zero tail loop) + zero-buffer streaming bit-packer.
//   3. Division: FMA-free 41+ bit reciprocal seed + adaptive-width residual Newton
//      + Karp-Markstein refinement.

import { fixedMath } from './math.wgsl.js';

const UNROLL_MAX = 20;
const F32_U11_MAX = 320; // M <= 931 <= 1024 -> u32 column sum never overflows

function u11Params(k: number) {
  const b = 11;
  const B = 1 << b; // 2048
  const mask = B - 1; // 2047
  const M = Math.ceil((32 * k) / b);
  const Kstart = Math.max(0, Math.floor((32 * k - 1 - Math.ceil(Math.log2(M + 1))) / b) - 1);
  const outBitsStart = 32 * k - 1;
  const Kout = Math.floor(outBitsStart / b);
  const skipBits = outBitsStart - Kout * b;
  const Kmax = Math.min(2 * M - 2, Math.floor((64 * k - 1) / b));
  const needCarryDigit = (Kmax + 1) * b < 64 * k;
  return { b, B, mask, M, Kstart, Kout, skipBits, Kmax, needCarryDigit };
}

function newtonSchedule(n: number, targetBits: number) {
  const steps: { k: number; kHalf: number }[] = [];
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

function emitShlBits(n: number): string {
  if (n === 1) {
    return /* wgsl */ `fn fixedShlBits(dp: ptr<function, array<u32, 1>>, k: u32) {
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
  return /* wgsl */ `fn fixedShlBits(dp: ptr<function, array<u32, ${n}>>, k: u32) {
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

function emitShlLimbs(n: number): string {
  if (n === 1) {
    return /* wgsl */ `fn fixedShlLimbs(dp: ptr<function, array<u32, 1>>, limbs: u32) {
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
      for (let i = n - 1; i >= step; i--) assigns.push(`(*dp)[${i}u] = (*dp)[${i - step}u];`);
      for (let i = step - 1; i >= 0; i--) assigns.push(`(*dp)[${i}u] = 0u;`);
      lines.push(`  if ((limbs & ${step}u) != 0u) { ${assigns.join(' ')} }`);
    }
    lines.push('}');
    return lines.join('\n');
  }
  return /* wgsl */ `fn fixedShlLimbs(dp: ptr<function, array<u32, ${n}>>, limbs: u32) {
  if (limbs == 0u) { return; }
  for (var i = ${n - 1}i; i >= 0i; i--) {
    let ui = u32(i);
    if (ui >= limbs) { (*dp)[ui] = (*dp)[ui - limbs]; }
    else { (*dp)[ui] = 0u; }
  }
}`;
}

function emitNorm(n: number): string {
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
  return /* wgsl */ `fn fixedNorm(a: ptr<function, Real>) {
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

function emitCmpAbs(n: number): string {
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
  return /* wgsl */ `fn fixedCmpAbs(a: Real, b: Real) -> i32 {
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

function emitAccumStep(
  ul: string, vl: string, outExpr: string, isSub: boolean, firstLimb: boolean, indent: string,
): string[] {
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

function emitAddSubEdiff0(n: number, isSub: boolean, indent: string): string {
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
  } else {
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

// Zero-spill constant-indexed shifted add/sub for n <= UNROLL_MAX, looped for n > UNROLL_MAX.
function emitAddSubEdiffPos(n: number, isSub: boolean, indent: string): string {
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
    for (let i = 0; i < n; i++) lines.push(`${indent}var l_${i} = lo.d[${i}u];`);
    lines.push(`${indent}if (limb > 0u) {`);
    for (let step = 1; step < n; step <<= 1) {
      const assigns = [];
      for (let i = 0; i < n - step; i++) assigns.push(`l_${i} = l_${i + step};`);
      for (let i = n - step; i < n; i++) assigns.push(`l_${i} = 0u;`);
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

  // Looped fused shift+add/sub for n > UNROLL_MAX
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

function emitShr1WithCarry(n: number): string {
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
  return /* wgsl */ `    var nextBit = 1u;
    for (var i = ${n - 1}i; i >= 0i; i--) {
      let cur = r.d[u32(i)];
      r.d[u32(i)] = (cur >> 1u) | (nextBit << 31u);
      nextBit = cur & 1u;
    }`;
}

function emitShl1WithGuardBit(n: number, off: number, guardExpr: string): string {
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
  return /* wgsl */ `      var prev = ${guardExpr};
      for (var i = ${off}u; i < ${n}u; i++) {
        let cur = r.d[i];
        r.d[i] = (cur << 1u) | prev;
        prev = cur >> 31u;
      }`;
}

function emitToF32Sticky(n: number): string {
  if (n === 1) return '';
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

// Emit exact unsigned u32 sum of dot4/dot3/dot2/mul chunks (each <= 4*2047^2 < 2^24).
function emitDot4SumU32(pairs: readonly [string, string][]): string {
  if (pairs.length === 0) return '0u';
  const chunks = [];
  for (let idx = 0; idx < pairs.length; idx += 4) {
    const slice = pairs.slice(idx, idx + 4);
    if (slice.length === 4) {
      chunks.push(`u32(dot(vec4f(${slice.map(p => p[0]).join(', ')}), vec4f(${slice.map(p => p[1]).join(', ')})))`);
    } else if (slice.length === 3) {
      chunks.push(`u32(dot(vec3f(${slice.map(p => p[0]).join(', ')}), vec3f(${slice.map(p => p[1]).join(', ')})))`);
    } else if (slice.length === 2) {
      chunks.push(`u32(dot(vec2f(${slice.map(p => p[0]).join(', ')}), vec2f(${slice.map(p => p[1]).join(', ')})))`);
    } else {
      chunks.push(`u32(${slice[0][0]} * ${slice[0][1]})`);
    }
  }
  return chunks.join(' + ');
}

function emitU11Mul(n: number, k: number, isSqr: boolean): string {
  const off = n - k;
  const fnHead = isSqr
    ? 'fn fixedSqr(a: Real) -> Real {'
    : (k === n ? 'fn mul(a: Real, b: Real) -> Real {' : `fn fixedMulTop${k}(a: Real, b: Real) -> Real {`);
  const zeroGuard = isSqr
    ? 'if (a.sign == 0) { return fixedZero(); }'
    : 'if (a.sign == 0 || b.sign == 0) { return fixedZero(); }';
  const signExpr = isSqr ? '1' : 'a.sign * b.sign';
  const expExpr = isSqr ? 'a.exp + a.exp' : 'a.exp + b.exp';

  // k == 1: single 32x32 -> 64 product in u32.
  if (k === 1) {
    const body = isSqr
      ? /* wgsl */ `  let a0 = a.d[${off}u] & 0xffffu;
  let a1 = a.d[${off}u] >> 16u;
  let p00 = a0 * a0;
  let p01 = a0 * a1;
  let p11 = a1 * a1;
  var s0 = p00 & 0xffffu;
  var s1 = (p00 >> 16u) + ((p01 & 0xffffu) << 1u);
  var s2 = ((p01 >> 16u) << 1u) + (p11 & 0xffffu);
  var s3 = p11 >> 16u;`
      : /* wgsl */ `  let a0 = a.d[${off}u] & 0xffffu;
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
    return /* wgsl */ `${fnHead}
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

  // Path 1: 100% unrolled zero-array parallel-unpack dot4 FP32 convolution for k <= 20,
  // with inline r.d[w] repacking so at most 3 carry digits d_i are live at once.
  if (k <= UNROLL_MAX) {
    const lines = [fnHead, `  ${zeroGuard}`];

    const emitUnpack = (srcName: string, prefix: string) => {
      for (let m = 0; m < M; m++) {
        const bit = m * b;
        const w = bit >>> 5;
        const s = bit & 31;
        let expr;
        if (s + b <= 32) {
          expr = s === 0
            ? `(${srcName}.d[${off + w}u] & ${mask}u)`
            : `((${srcName}.d[${off + w}u] >> ${s}u) & ${mask}u)`;
        } else if (w + 1 < k) {
          expr = `(((${srcName}.d[${off + w}u] >> ${s}u) | (${srcName}.d[${off + w + 1}u] << ${32 - s}u)) & ${mask}u)`;
        } else {
          expr = `(${srcName}.d[${off + w}u] >> ${s}u)`;
        }
        lines.push(`  let ${prefix}_${m} = f32(${expr});`);
      }
    };

    emitUnpack('a', 'a');
    if (!isSqr) emitUnpack('b', 'b');

    const emitExtract = (bitPos: number, bitLen: number) => {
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

    // Map each dIdx -> list of output words w whose highest bit lands in d_{dIdx}.
    const wordsAtDigit = new Map<number, number[]>();
    for (let w = 0; w < k; w++) {
      const lastBit = 32 * k + 32 * w + 31;
      const lastD = Math.floor((lastBit - Kout * b) / b);
      const words = wordsAtDigit.get(lastD);
      if (words) words.push(w);
      else wordsAtDigit.set(lastD, [w]);
    }

    lines.push('  var r = fixedZero();');
    lines.push('  var carry = 0u;');
    lines.push('  var guardBit = 0u;');
    const flushDigit = (dIdx: number) => {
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
        const offPairs: [string, string][] = [];
        let diagExpr = null;
        for (let i = iMin; i <= iHalf; i++) {
          const j = K - i;
          if (i < j) offPairs.push([`a_${i}`, `a_${j}`]);
          else diagExpr = `u32(a_${i} * a_${i})`;
        }
        const parts = [];
        if (offPairs.length > 0) parts.push(`((${emitDot4SumU32(offPairs)}) << 1u)`);
        if (diagExpr !== null) parts.push(diagExpr);
        colExpr = parts.length > 0 ? parts.join(' + ') : '0u';
      } else {
        const pairs: [string, string][] = [];
        for (let i = iMin; i <= iMax; i++) {
          pairs.push([`a_${i}`, `b_${K - i}`]);
        }
        colExpr = emitDot4SumU32(pairs);
      }

      if (K < Kout) {
        lines.push(`  carry = (${colExpr} + carry) >> ${b}u;`);
      } else {
        const dIdx = K - Kout;
        if (K === Kmax && !needCarryDigit) {
          lines.push(`  let d_${dIdx} = (${colExpr} + carry) & ${mask}u;`);
        } else {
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

  // Path 2: Large widths (k > 8):
  // - mul / fixedMulTopK: 4-column zero-padded register-blocked dot4 convolution (~3x fewer loads)
  // - fixedSqr: symmetric unsigned 11-bit dot4 loop (half the pairs, half the array footprint)
  const remFirst = b - skipBits - 1;
  const emitPushDigit = (kVar: string, colExpr: string, indent: string) => {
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
    return /* wgsl */ `${fnHead}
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

  // 4-column zero-padded register-blocked dot4 convolution for mul / fixedMulTopK (k > 8)
  const BR_PAD = 6;
  const brLen = BR_PAD + 2 * M - Kstart + 6;
  return /* wgsl */ `${fnHead}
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

function emitU32CombaFallback(n: number, k: number, isSqr: boolean): string {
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
    ? /* wgsl */ `    let iHalf = K >> 1u;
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
    : /* wgsl */ `    let iMax = select(${k - 1}u, K, K < ${k - 1}u);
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

  return /* wgsl */ `${fnHead}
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

function mulCall(n: number, a: string, b: string, k: number): string {
  return k >= n ? `mul(${a}, ${b})` : `fixedMulTop${k}(${a}, ${b})`;
}

// FMA-free 41+ bit reciprocal seed (works even with 2.5 ULP 1/x and unfused fma).
function emitInvSeed(n: number): string {
  if (n === 1) {
    return /* wgsl */ `fn fixedInvSeed(ay: Real) -> Real {
  var r = fromF32(1.0 / f32(ay.d[0u]));
  r.exp = r.exp + (32 - ay.exp);
  return r;
}`;
  }
  return /* wgsl */ `fn fixedInvSeed(ay: Real) -> Real {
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

function emitInvAndDiv(n: number): string {
  const width = n * 32;
  const invSched = newtonSchedule(n, width);
  const halfTarget = Math.ceil(width / 2) + 8;
  const divSched = n <= 2 ? null : newtonSchedule(n, halfTarget);
  const kHalfDiv = divSched ? Math.min(n, Math.ceil((divSched.finalCorrect + 16) / 32)) : n;

  const partialKs = new Set<number>();
  for (const { k, kHalf } of invSched.steps) {
    if (k < n) partialKs.add(k);
    if (kHalf < n) partialKs.add(kHalf);
  }
  if (divSched) {
    for (const { k, kHalf } of divSched.steps) {
      if (k < n) partialKs.add(k);
      if (kHalf < n) partialKs.add(kHalf);
    }
    if (kHalfDiv < n) partialKs.add(kHalfDiv);
  }

  const partialFns = [...partialKs]
    .sort((a, b) => a - b)
    .map(k => emitU11Mul(n, k, false))
    .join('\n\n');

  const invLines = invSched.steps.map(({ k, kHalf }) =>
    `  r = add(r, ${mulCall(n, 'r', `sub(one, ${mulCall(n, 'ay', 'r', k)})`, kHalf)});`
  );

  let divFn;
  if (!divSched) {
    divFn = /* wgsl */ `fn div(a: Real, b: Real) -> Real {
  if (a.sign == 0 || b.sign == 0) { return fixedZero(); }
  return mul(a, fixedInv(b));
}`;
  } else {
    const divSteps = divSched.steps.map(({ k, kHalf }) =>
      `  r = add(r, ${mulCall(n, 'r', `sub(one, ${mulCall(n, 'ab', 'r', k)})`, kHalf)});`
    );
    divFn = /* wgsl */ `fn div(a: Real, b: Real) -> Real {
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

export interface FixedPreludeOptions {
  /** Set to false to omit the additional math functions. */
  readonly math?: boolean;
}

export function fixedPrelude(limbs: number, options?: FixedPreludeOptions): string {
  const n = Number(limbs);
  if (!Number.isInteger(n) || n < 1) {
    throw new Error('fixedPrelude: limb count must be a positive integer');
  }
  const width = n * 32;
  const includeMath = !options || options.math !== false;

  const core = /* wgsl */ `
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
