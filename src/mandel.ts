/**
 * High-speed Mandelbrot iteration and orbit kernels for JAMPARY.
 *
 * Follows JAMPARY's exact 5-tier `RealSpec` ladder:
 *   <=15  F64    (scalar hardware `f64` 3-op loop)
 *   <=26  F64x2  (106-bit double-double `csqrAdd`, EFT)
 *   <=41  F64x3  (159-bit triple-double `csqrAdd`, EFT)
 *   <=56  F64x4  (212-bit quad-double `csqrAdd`, EFT)
 *   >56   Fixed  (2-mul `(u+v)(u-v)` + `u*v` with `f64` bailout:
 *                 16-limb 345-bit `f64` fixed-point for <=99 digits, `BigInt` above)
 */

import { F64, isF64Value, isF64x2Value, isF64x3Value, isF64x4Value, isFixedValue } from './f64';
import { F64x2 } from './f64x2';
import { F64x3 } from './f64x3';
import { F64x4 } from './f64x4';
import { Fixed } from './fixed';
import { Real, RealSpec, BackendTier, backendTierFor } from './jampary';

type float = number;
type int = number;

export type CsqrAddStep = (
  zx: Real, zy: Real, xx: Real, yy: Real, xy: Real, cx: Real, cy: Real,
) => void;

export interface MandelOrbitOptions {
  cx: Real;
  cy: Real;
  zx: Real;
  zy: Real;
  Zxa: Float64Array;
  Zya: Float64Array;
  start?: int;
  maxIters: int;
  escapeR2?: float;
  tinyR2?: float;
  onTiny?: (iter: int, zx: Real, zy: Real) => void;
  shouldAbort?: () => boolean;
  xx?: Real;
  yy?: Real;
  xy?: Real;
  spec?: RealSpec;
}

export interface MandelOrbitResult {
  M: int;
  escaped: boolean;
  aborted: boolean;
}

const LIMB_BITS = 23;
const BASE = 8388608; // 2^23
const INV = 1 / BASE; // 2^-23 exact
const BASE_BI = 1n << 23n;
const HALF_BI = 1n << 22n;
const MASK_BI = BASE_BI - 1n;
const LIMBS16_MAX_DIGITS = Fixed.digitsForBits(15 * LIMB_BITS); // 99
const INV_2_80 = 2 ** -80;

function isBackendName(spec: RealSpec): spec is BackendTier {
  return spec === 'f64' || spec === 'f64x2' || spec === 'f64x3' || spec === 'f64x4' || spec === 'fixed';
}

function resolveTier(spec: RealSpec): BackendTier {
  if (typeof spec === 'number') return backendTierFor(spec);
  if (isBackendName(spec)) return spec;
  throw new TypeError(`mandel: invalid spec ${String(spec)}`);
}

function inferTier(x: Real): BackendTier {
  if (isFixedValue(x)) return 'fixed';
  if (isF64x4Value(x)) return 'f64x4';
  if (isF64x3Value(x)) return 'f64x3';
  if (isF64x2Value(x)) return 'f64x2';
  if (isF64Value(x)) return 'f64';
  throw new TypeError('expected a Real value');
}

/** Fused Mandelbrot step `(x, y) <- (x + i y)^2 + (cx + i cy)`. Mutates `zx` and `zy`. */
export function csqrAdd(spec: RealSpec): CsqrAddStep {
  const tier = resolveTier(spec);
  if (tier === 'f64') return (x, y, xx, yy, xy, cx, cy) => F64.csqrAdd(x as F64, y as F64, xx as F64, yy as F64, xy as F64, cx as F64, cy as F64);
  if (tier === 'f64x2') return (x, y, xx, yy, xy, cx, cy) => F64x2.csqrAdd(x as F64x2, y as F64x2, xx as F64x2, yy as F64x2, xy as F64x2, cx as F64x2, cy as F64x2);
  if (tier === 'f64x3') return (x, y, xx, yy, xy, cx, cy) => F64x3.csqrAdd(x as F64x3, y as F64x3, xx as F64x3, yy as F64x3, xy as F64x3, cx as F64x3, cy as F64x3);
  if (tier === 'f64x4') return (x, y, xx, yy, xy, cx, cy) => F64x4.csqrAdd(x as F64x4, y as F64x4, xx as F64x4, yy as F64x4, xy as F64x4, cx as F64x4, cy as F64x4);
  return (x, y, xx, yy, xy, cx, cy) => Fixed.csqrAdd(x as Fixed, y as Fixed, xx as Fixed, yy as Fixed, xy as Fixed, cx as Fixed, cy as Fixed);
}

function syncSquares(zx: Real, zy: Real, xx?: Real, yy?: Real, xy?: Real): void {
  if (xx) Real.mul(zx, zx, xx);
  if (yy) Real.mul(zy, zy, yy);
  if (xy) Real.mul(zx, zy, xy);
}

function bigIntToLimbs23(bn: bigint, K: int): float[] {
  const out: float[] = new Array(K);
  let v = bn;
  for (let i = K - 1; i >= 1; i--) {
    let r = v & MASK_BI;
    if (r >= HALF_BI) r -= BASE_BI;
    out[i] = Number(r);
    v = (v - r) >> 23n;
  }
  out[0] = Number(v);
  return out;
}

function limbs23ToBigInt(arr: float[], K: int): bigint {
  let v = BigInt(arr[0]);
  for (let i = 1; i < K; i++) {
    v = (v << 23n) + BigInt(arr[i]);
  }
  return v;
}

function stepLimbs23InPlace(x: float[], y: float[], cx: float[], cy: float[], K: int): void {
  const a: float[] = new Array(K);
  const b: float[] = new Array(K);
  for (let i = 0; i < K; i++) {
    a[i] = x[i] + y[i];
    b[i] = x[i] - y[i];
  }
  const p: float[] = new Array(K);
  const q: float[] = new Array(K);
  for (let k = K - 1; k >= 0; k--) {
    let sp = cx[k];
    let sq = 0;
    for (let j = 0; j <= k; j++) {
      sp += a[j] * b[k - j];
      sq += x[j] * y[k - j];
    }
    p[k] = sp;
    q[k] = 2 * sq + cy[k];
  }
  for (let k = K - 1; k >= 1; k--) {
    const cp = Math.trunc(p[k] * INV);
    p[k] -= cp * BASE;
    p[k - 1] += cp;
    const cq = Math.trunc(q[k] * INV);
    q[k] -= cq * BASE;
    q[k - 1] += cq;
  }
  for (let i = 0; i < K; i++) {
    x[i] = p[i];
    y[i] = q[i];
  }
}

function syncBigIntToReal(real: Real, bn: bigint, fracBits: int): void {
  const r = real as Fixed;
  const diff = fracBits - r.bits;
  if (diff === 0) r.bn = bn;
  else if (diff > 0) r.bn = bn >> BigInt(diff);
  else r.bn = bn << BigInt(-diff);
  r.sig = 0;
}

function syncLimbsToReals(
  zx: Real, zy: Real, xArr: float[], yArr: float[], K: int, fracBits: int,
  xx?: Real, yy?: Real, xy?: Real,
): void {
  syncBigIntToReal(zx, limbs23ToBigInt(xArr, K), fracBits);
  syncBigIntToReal(zy, limbs23ToBigInt(yArr, K), fracBits);
  syncSquares(zx, zy, xx, yy, xy);
}

function bigIntToF64Exact(bn: bigint, bits: int): float {
  if (bn === 0n) return 0;
  const neg = bn < 0n;
  const mag = neg ? -bn : bn;
  const bl = mag.toString(2).length;
  const sh = bl - 54;
  let m: float;
  if (sh > 0) m = Number(mag >> BigInt(sh));
  else if (sh < 0) m = Number(mag) * (2 ** -sh);
  else m = Number(mag);
  const exp = sh - bits;
  let val: float;
  if (exp >= -1022 && exp <= 1023) {
    val = m * (2 ** exp);
  } else {
    const half = exp >> 1;
    val = m * (2 ** half) * (2 ** (exp - half));
  }
  return neg ? -val : val;
}

function runOrbitF64(
  cx: Real, cy: Real, zx: Real, zy: Real,
  Zxa: Float64Array, Zya: Float64Array,
  start: int, maxIters: int, escapeR2: float,
  tinyR2: float, onTiny: ((iter: int, zx: Real, zy: Real) => void) | undefined,
  shouldAbort: (() => boolean) | undefined,
  xx?: Real, yy?: Real, xy?: Real,
): MandelOrbitResult {
  const cxv = (cx as F64).x;
  const cyv = (cy as F64).x;
  let x = (zx as F64).x;
  let y = (zy as F64).x;
  const floorR2 = onTiny && tinyR2 > 0 ? tinyR2 : 0;
  const lastIdx = maxIters - 1;
  let i = start;
  let M = start;
  let escaped = false;
  let aborted = false;

  while (i < maxIters) {
    if (shouldAbort && shouldAbort()) {
      aborted = true;
      break;
    }
    const chunkEnd = Math.min(lastIdx, i + 4096);
    for (; i < chunkEnd; i++) {
      const x2 = x * x;
      const y2 = y * y;
      const z2 = x2 + y2;
      if (!(z2 >= floorR2 && z2 < escapeR2)) break;
      Zxa[i] = x;
      Zya[i] = y;
      const nx = x2 - y2 + cxv;
      y = 2 * x * y + cyv;
      x = nx;
    }
    M = i;
    if (i < chunkEnd || i === lastIdx) {
      Zxa[i] = x;
      Zya[i] = y;
      const x2 = x * x;
      const y2 = y * y;
      const z2 = x2 + y2;
      if (onTiny && floorR2 > 0 && z2 < floorR2 && (x !== 0 || y !== 0)) {
        (zx as F64).x = x;
        (zy as F64).x = y;
        onTiny(i, zx, zy);
      }
      M = i + 1;
      const nx = x2 - y2 + cxv;
      y = 2 * x * y + cyv;
      x = nx;
      if (!(z2 < escapeR2)) {
        escaped = true;
        break;
      }
      if (i === lastIdx) break;
      i++;
    }
  }
  (zx as F64).x = x;
  (zy as F64).x = y;
  syncSquares(zx, zy, xx, yy, xy);
  return { M, escaped, aborted };
}

function runOrbitLimbs16(
  cx: Real, cy: Real, zx: Real, zy: Real,
  Zxa: Float64Array, Zya: Float64Array,
  start: int, maxIters: int, escapeR2: float,
  tinyR2: float, onTiny: ((iter: int, zx: Real, zy: Real) => void) | undefined,
  shouldAbort: (() => boolean) | undefined,
  xx?: Real, yy?: Real, xy?: Real,
): MandelOrbitResult {
  const K = 16;
  const fracBits = 15 * LIMB_BITS; // 345
  const cxL = bigIntToLimbs23(cx.toBigIntFixed(fracBits), K);
  const cyL = bigIntToLimbs23(cy.toBigIntFixed(fracBits), K);
  const zxL = bigIntToLimbs23(zx.toBigIntFixed(fracBits), K);
  const zyL = bigIntToLimbs23(zy.toBigIntFixed(fracBits), K);

  const cx0 = cxL[0], cx1 = cxL[1], cx2 = cxL[2], cx3 = cxL[3];
  const cx4 = cxL[4], cx5 = cxL[5], cx6 = cxL[6], cx7 = cxL[7];
  const cx8 = cxL[8], cx9 = cxL[9], cx10 = cxL[10], cx11 = cxL[11];
  const cx12 = cxL[12], cx13 = cxL[13], cx14 = cxL[14], cx15 = cxL[15];
  const cy0 = cyL[0], cy1 = cyL[1], cy2 = cyL[2], cy3 = cyL[3];
  const cy4 = cyL[4], cy5 = cyL[5], cy6 = cyL[6], cy7 = cyL[7];
  const cy8 = cyL[8], cy9 = cyL[9], cy10 = cyL[10], cy11 = cyL[11];
  const cy12 = cyL[12], cy13 = cyL[13], cy14 = cyL[14], cy15 = cyL[15];

  let x0 = zxL[0], x1 = zxL[1], x2 = zxL[2], x3 = zxL[3];
  let x4 = zxL[4], x5 = zxL[5], x6 = zxL[6], x7 = zxL[7];
  let x8 = zxL[8], x9 = zxL[9], x10 = zxL[10], x11 = zxL[11];
  let x12 = zxL[12], x13 = zxL[13], x14 = zxL[14], x15 = zxL[15];
  let y0 = zyL[0], y1 = zyL[1], y2 = zyL[2], y3 = zyL[3];
  let y4 = zyL[4], y5 = zyL[5], y6 = zyL[6], y7 = zyL[7];
  let y8 = zyL[8], y9 = zyL[9], y10 = zyL[10], y11 = zyL[11];
  let y12 = zyL[12], y13 = zyL[13], y14 = zyL[14], y15 = zyL[15];

  const floorR2 = onTiny && tinyR2 > 0 ? tinyR2 : 0;
  const fastFloorR2 = Math.max(floorR2, 1e-6);
  const lastIdx = maxIters - 1;
  let i = start;
  let M = start;
  let escaped = false;
  let aborted = false;

  while (i < maxIters) {
    if (shouldAbort && shouldAbort()) {
      aborted = true;
      break;
    }
    const chunkEnd = Math.min(lastIdx, i + 4096);
    for (; i < chunkEnd; i++) {
      const zxh = x0 + (x1 + (x2 + x3 * INV) * INV) * INV;
      const zyh = y0 + (y1 + (y2 + y3 * INV) * INV) * INV;
      const z2 = zxh * zxh + zyh * zyh;
      if (!(z2 >= fastFloorR2 && z2 < escapeR2)) break;
      Zxa[i] = zxh;
      Zya[i] = zyh;

      const a0 = x0 + y0, b0 = x0 - y0;
      const a1 = x1 + y1, b1 = x1 - y1;
      const a2 = x2 + y2, b2 = x2 - y2;
      const a3 = x3 + y3, b3 = x3 - y3;
      const a4 = x4 + y4, b4 = x4 - y4;
      const a5 = x5 + y5, b5 = x5 - y5;
      const a6 = x6 + y6, b6 = x6 - y6;
      const a7 = x7 + y7, b7 = x7 - y7;
      const a8 = x8 + y8, b8 = x8 - y8;
      const a9 = x9 + y9, b9 = x9 - y9;
      const a10 = x10 + y10, b10 = x10 - y10;
      const a11 = x11 + y11, b11 = x11 - y11;
      const a12 = x12 + y12, b12 = x12 - y12;
      const a13 = x13 + y13, b13 = x13 - y13;
      const a14 = x14 + y14, b14 = x14 - y14;
      const a15 = x15 + y15, b15 = x15 - y15;

      let p15 = a0 * b15 + a1 * b14 + a2 * b13 + a3 * b12 + a4 * b11 + a5 * b10 + a6 * b9 + a7 * b8 + a8 * b7 + a9 * b6 + a10 * b5 + a11 * b4 + a12 * b3 + a13 * b2 + a14 * b1 + a15 * b0 + cx15;
      let p14 = a0 * b14 + a1 * b13 + a2 * b12 + a3 * b11 + a4 * b10 + a5 * b9 + a6 * b8 + a7 * b7 + a8 * b6 + a9 * b5 + a10 * b4 + a11 * b3 + a12 * b2 + a13 * b1 + a14 * b0 + cx14;
      let p13 = a0 * b13 + a1 * b12 + a2 * b11 + a3 * b10 + a4 * b9 + a5 * b8 + a6 * b7 + a7 * b6 + a8 * b5 + a9 * b4 + a10 * b3 + a11 * b2 + a12 * b1 + a13 * b0 + cx13;
      let p12 = a0 * b12 + a1 * b11 + a2 * b10 + a3 * b9 + a4 * b8 + a5 * b7 + a6 * b6 + a7 * b5 + a8 * b4 + a9 * b3 + a10 * b2 + a11 * b1 + a12 * b0 + cx12;
      let p11 = a0 * b11 + a1 * b10 + a2 * b9 + a3 * b8 + a4 * b7 + a5 * b6 + a6 * b5 + a7 * b4 + a8 * b3 + a9 * b2 + a10 * b1 + a11 * b0 + cx11;
      let p10 = a0 * b10 + a1 * b9 + a2 * b8 + a3 * b7 + a4 * b6 + a5 * b5 + a6 * b4 + a7 * b3 + a8 * b2 + a9 * b1 + a10 * b0 + cx10;
      let p9 = a0 * b9 + a1 * b8 + a2 * b7 + a3 * b6 + a4 * b5 + a5 * b4 + a6 * b3 + a7 * b2 + a8 * b1 + a9 * b0 + cx9;
      let p8 = a0 * b8 + a1 * b7 + a2 * b6 + a3 * b5 + a4 * b4 + a5 * b3 + a6 * b2 + a7 * b1 + a8 * b0 + cx8;
      let p7 = a0 * b7 + a1 * b6 + a2 * b5 + a3 * b4 + a4 * b3 + a5 * b2 + a6 * b1 + a7 * b0 + cx7;
      let p6 = a0 * b6 + a1 * b5 + a2 * b4 + a3 * b3 + a4 * b2 + a5 * b1 + a6 * b0 + cx6;
      let p5 = a0 * b5 + a1 * b4 + a2 * b3 + a3 * b2 + a4 * b1 + a5 * b0 + cx5;
      let p4 = a0 * b4 + a1 * b3 + a2 * b2 + a3 * b1 + a4 * b0 + cx4;
      let p3 = a0 * b3 + a1 * b2 + a2 * b1 + a3 * b0 + cx3;
      let p2 = a0 * b2 + a1 * b1 + a2 * b0 + cx2;
      let p1 = a0 * b1 + a1 * b0 + cx1;
      let p0 = a0 * b0 + cx0;

      let q15 = 2 * (x0 * y15 + x1 * y14 + x2 * y13 + x3 * y12 + x4 * y11 + x5 * y10 + x6 * y9 + x7 * y8 + x8 * y7 + x9 * y6 + x10 * y5 + x11 * y4 + x12 * y3 + x13 * y2 + x14 * y1 + x15 * y0) + cy15;
      let q14 = 2 * (x0 * y14 + x1 * y13 + x2 * y12 + x3 * y11 + x4 * y10 + x5 * y9 + x6 * y8 + x7 * y7 + x8 * y6 + x9 * y5 + x10 * y4 + x11 * y3 + x12 * y2 + x13 * y1 + x14 * y0) + cy14;
      let q13 = 2 * (x0 * y13 + x1 * y12 + x2 * y11 + x3 * y10 + x4 * y9 + x5 * y8 + x6 * y7 + x7 * y6 + x8 * y5 + x9 * y4 + x10 * y3 + x11 * y2 + x12 * y1 + x13 * y0) + cy13;
      let q12 = 2 * (x0 * y12 + x1 * y11 + x2 * y10 + x3 * y9 + x4 * y8 + x5 * y7 + x6 * y6 + x7 * y5 + x8 * y4 + x9 * y3 + x10 * y2 + x11 * y1 + x12 * y0) + cy12;
      let q11 = 2 * (x0 * y11 + x1 * y10 + x2 * y9 + x3 * y8 + x4 * y7 + x5 * y6 + x6 * y5 + x7 * y4 + x8 * y3 + x9 * y2 + x10 * y1 + x11 * y0) + cy11;
      let q10 = 2 * (x0 * y10 + x1 * y9 + x2 * y8 + x3 * y7 + x4 * y6 + x5 * y5 + x6 * y4 + x7 * y3 + x8 * y2 + x9 * y1 + x10 * y0) + cy10;
      let q9 = 2 * (x0 * y9 + x1 * y8 + x2 * y7 + x3 * y6 + x4 * y5 + x5 * y4 + x6 * y3 + x7 * y2 + x8 * y1 + x9 * y0) + cy9;
      let q8 = 2 * (x0 * y8 + x1 * y7 + x2 * y6 + x3 * y5 + x4 * y4 + x5 * y3 + x6 * y2 + x7 * y1 + x8 * y0) + cy8;
      let q7 = 2 * (x0 * y7 + x1 * y6 + x2 * y5 + x3 * y4 + x4 * y3 + x5 * y2 + x6 * y1 + x7 * y0) + cy7;
      let q6 = 2 * (x0 * y6 + x1 * y5 + x2 * y4 + x3 * y3 + x4 * y2 + x5 * y1 + x6 * y0) + cy6;
      let q5 = 2 * (x0 * y5 + x1 * y4 + x2 * y3 + x3 * y2 + x4 * y1 + x5 * y0) + cy5;
      let q4 = 2 * (x0 * y4 + x1 * y3 + x2 * y2 + x3 * y1 + x4 * y0) + cy4;
      let q3 = 2 * (x0 * y3 + x1 * y2 + x2 * y1 + x3 * y0) + cy3;
      let q2 = 2 * (x0 * y2 + x1 * y1 + x2 * y0) + cy2;
      let q1 = 2 * (x0 * y1 + x1 * y0) + cy1;
      let q0 = 2 * (x0 * y0) + cy0;

      let c: float;
      c = Math.trunc(p15 * INV); x15 = p15 - c * BASE; p14 += c;
      c = Math.trunc(p14 * INV); x14 = p14 - c * BASE; p13 += c;
      c = Math.trunc(p13 * INV); x13 = p13 - c * BASE; p12 += c;
      c = Math.trunc(p12 * INV); x12 = p12 - c * BASE; p11 += c;
      c = Math.trunc(p11 * INV); x11 = p11 - c * BASE; p10 += c;
      c = Math.trunc(p10 * INV); x10 = p10 - c * BASE; p9 += c;
      c = Math.trunc(p9 * INV); x9 = p9 - c * BASE; p8 += c;
      c = Math.trunc(p8 * INV); x8 = p8 - c * BASE; p7 += c;
      c = Math.trunc(p7 * INV); x7 = p7 - c * BASE; p6 += c;
      c = Math.trunc(p6 * INV); x6 = p6 - c * BASE; p5 += c;
      c = Math.trunc(p5 * INV); x5 = p5 - c * BASE; p4 += c;
      c = Math.trunc(p4 * INV); x4 = p4 - c * BASE; p3 += c;
      c = Math.trunc(p3 * INV); x3 = p3 - c * BASE; p2 += c;
      c = Math.trunc(p2 * INV); x2 = p2 - c * BASE; p1 += c;
      c = Math.trunc(p1 * INV); x1 = p1 - c * BASE; x0 = p0 + c;

      c = Math.trunc(q15 * INV); y15 = q15 - c * BASE; q14 += c;
      c = Math.trunc(q14 * INV); y14 = q14 - c * BASE; q13 += c;
      c = Math.trunc(q13 * INV); y13 = q13 - c * BASE; q12 += c;
      c = Math.trunc(q12 * INV); y12 = q12 - c * BASE; q11 += c;
      c = Math.trunc(q11 * INV); y11 = q11 - c * BASE; q10 += c;
      c = Math.trunc(q10 * INV); y10 = q10 - c * BASE; q9 += c;
      c = Math.trunc(q9 * INV); y9 = q9 - c * BASE; q8 += c;
      c = Math.trunc(q8 * INV); y8 = q8 - c * BASE; q7 += c;
      c = Math.trunc(q7 * INV); y7 = q7 - c * BASE; q6 += c;
      c = Math.trunc(q6 * INV); y6 = q6 - c * BASE; q5 += c;
      c = Math.trunc(q5 * INV); y5 = q5 - c * BASE; q4 += c;
      c = Math.trunc(q4 * INV); y4 = q4 - c * BASE; q3 += c;
      c = Math.trunc(q3 * INV); y3 = q3 - c * BASE; q2 += c;
      c = Math.trunc(q2 * INV); y2 = q2 - c * BASE; q1 += c;
      c = Math.trunc(q1 * INV); y1 = q1 - c * BASE; y0 = q0 + c;
    }
    M = i;
    if (i < chunkEnd || i === lastIdx) {
      const xa = [x0, x1, x2, x3, x4, x5, x6, x7, x8, x9, x10, x11, x12, x13, x14, x15];
      const ya = [y0, y1, y2, y3, y4, y5, y6, y7, y8, y9, y10, y11, y12, y13, y14, y15];
      let zxh = x0 + (x1 + (x2 + x3 * INV) * INV) * INV;
      let zyh = y0 + (y1 + (y2 + y3 * INV) * INV) * INV;
      if (zxh > -1e-2 && zxh < 1e-2) {
        const bx = limbs23ToBigInt(xa, K);
        zxh = bx === 0n ? 0 : bigIntToF64Exact(bx, fracBits);
      }
      if (zyh > -1e-2 && zyh < 1e-2) {
        const by = limbs23ToBigInt(ya, K);
        zyh = by === 0n ? 0 : bigIntToF64Exact(by, fracBits);
      }
      const z2 = zxh * zxh + zyh * zyh;
      if (onTiny && floorR2 > 0 && z2 < floorR2) {
        const bx = limbs23ToBigInt(xa, K);
        const by = limbs23ToBigInt(ya, K);
        if (bx !== 0n || by !== 0n) {
          syncBigIntToReal(zx, bx, fracBits);
          syncBigIntToReal(zy, by, fracBits);
          onTiny(i, zx, zy);
        }
      }
      Zxa[i] = zxh;
      Zya[i] = zyh;
      M = i + 1;
      stepLimbs23InPlace(xa, ya, cxL, cyL, K);
      x0 = xa[0]; x1 = xa[1]; x2 = xa[2]; x3 = xa[3];
      x4 = xa[4]; x5 = xa[5]; x6 = xa[6]; x7 = xa[7];
      x8 = xa[8]; x9 = xa[9]; x10 = xa[10]; x11 = xa[11];
      x12 = xa[12]; x13 = xa[13]; x14 = xa[14]; x15 = xa[15];
      y0 = ya[0]; y1 = ya[1]; y2 = ya[2]; y3 = ya[3];
      y4 = ya[4]; y5 = ya[5]; y6 = ya[6]; y7 = ya[7];
      y8 = ya[8]; y9 = ya[9]; y10 = ya[10]; y11 = ya[11];
      y12 = ya[12]; y13 = ya[13]; y14 = ya[14]; y15 = ya[15];
      if (!(z2 < escapeR2)) {
        escaped = true;
        break;
      }
      if (i === lastIdx) break;
      i++;
    }
  }

  syncLimbsToReals(
    zx, zy,
    [x0, x1, x2, x3, x4, x5, x6, x7, x8, x9, x10, x11, x12, x13, x14, x15],
    [y0, y1, y2, y3, y4, y5, y6, y7, y8, y9, y10, y11, y12, y13, y14, y15],
    K, fracBits, xx, yy, xy,
  );
  return { M, escaped, aborted };
}

function runOrbitBigInt2Mul(
  cx: Real, cy: Real, zx: Real, zy: Real,
  Zxa: Float64Array, Zya: Float64Array,
  start: int, maxIters: int, escapeR2: float,
  tinyR2: float, onTiny: ((iter: int, zx: Real, zy: Real) => void) | undefined,
  shouldAbort: (() => boolean) | undefined,
  xx?: Real, yy?: Real, xy?: Real,
): MandelOrbitResult {
  const cxf = cx as Fixed;
  const cyf = cy as Fixed;
  const zxf = zx as Fixed;
  const zyf = zy as Fixed;
  const bits = cxf.bits;
  const s = BigInt(bits);
  const s1 = s - 1n;
  const cxb = cxf.bn;
  const cyb = cyf.bn;
  let u = zxf.bn;
  let v = zyf.bn;
  const fastScale = bits <= 1000;
  const invPow = fastScale ? (2 ** (-bits)) : 0;
  const drop = fastScale ? 0n : BigInt(bits - 80);

  let M = start;
  let escaped = false;
  let aborted = false;

  for (let i = start; i < maxIters; i++) {
    if (shouldAbort && (i & 4095) === 0 && shouldAbort()) {
      aborted = true;
      break;
    }
    let zxh: float;
    let zyh: float;
    if (fastScale) {
      zxh = Number(u) * invPow;
      zyh = Number(v) * invPow;
    } else {
      zxh = Number(u >> drop) * INV_2_80;
      zyh = Number(v >> drop) * INV_2_80;
      if (zxh > -1e-6 && zxh < 1e-6 && u !== 0n) zxh = bigIntToF64Exact(u, bits);
      if (zyh > -1e-6 && zyh < 1e-6 && v !== 0n) zyh = bigIntToF64Exact(v, bits);
    }
    Zxa[i] = zxh;
    Zya[i] = zyh;
    const z2 = zxh * zxh + zyh * zyh;
    if (onTiny && tinyR2 > 0 && z2 < tinyR2 && (u !== 0n || v !== 0n)) {
      zxf.bn = u;
      zyf.bn = v;
      zxf.sig = 0;
      zyf.sig = 0;
      onTiny(i, zx, zy);
    }
    M = i + 1;
    const nu = (((u + v) * (u - v)) >> s) + cxb;
    v = ((u * v) >> s1) + cyb;
    u = nu;
    if (!(z2 < escapeR2)) {
      escaped = true;
      break;
    }
  }

  zxf.bn = u;
  zyf.bn = v;
  zxf.sig = 0;
  zyf.sig = 0;
  syncSquares(zx, zy, xx, yy, xy);
  return { M, escaped, aborted };
}

function runOrbitGeneric(
  tier: RealSpec,
  cx: Real, cy: Real, zx: Real, zy: Real,
  Zxa: Float64Array, Zya: Float64Array,
  start: int, maxIters: int, escapeR2: float,
  tinyR2: float, onTiny: ((iter: int, zx: Real, zy: Real) => void) | undefined,
  shouldAbort: (() => boolean) | undefined,
  xx?: Real, yy?: Real, xy?: Real,
): MandelOrbitResult {
  const step = csqrAdd(tier);
  const sxx = xx || Real(tier);
  const syy = yy || Real(tier);
  const sxy = xy || Real(tier);
  Real.mul(zx, zx, sxx);
  Real.mul(zy, zy, syy);
  Real.mul(zx, zy, sxy);

  let M = start;
  let escaped = false;
  let aborted = false;

  for (let i = start; i < maxIters; i++) {
    if (shouldAbort && (i & 4095) === 0 && shouldAbort()) {
      aborted = true;
      break;
    }
    const zxh = zx.toNumber();
    const zyh = zy.toNumber();
    Zxa[i] = zxh;
    Zya[i] = zyh;
    const z2 = zxh * zxh + zyh * zyh;
    if (onTiny && tinyR2 > 0 && z2 < tinyR2 && !(zx.isZero() && zy.isZero())) {
      onTiny(i, zx, zy);
    }
    M = i + 1;
    if (zxh > 1e100 || zxh < -1e100 || zyh > 1e100 || zyh < -1e100) {
      zx.from(zxh * zxh - zyh * zyh + cx.toNumber());
      zy.from(2 * zxh * zyh + cy.toNumber());
      Real.mul(zx, zx, sxx);
      Real.mul(zy, zy, syy);
      Real.mul(zx, zy, sxy);
    } else {
      step(zx, zy, sxx, syy, sxy, cx, cy);
    }
    if (!(z2 < escapeR2)) {
      escaped = true;
      break;
    }
  }
  syncSquares(zx, zy, xx, yy, xy);
  return { M, escaped, aborted };
}

/**
 * High-speed Mandelbrot reference-orbit stepper across all JAMPARY `Real` backends.
 * Samples `Z_m` (`m = start..maxIters-1`) into `Zxa`/`Zya`, stops on `|Z|^2 >= escapeR2`
 * or `maxIters`, and leaves `zx`/`zy` (plus optional `xx`/`yy`/`xy`) synced on exit.
 */
export function mandelOrbit(opts: MandelOrbitOptions): MandelOrbitResult {
  const {
    cx, cy, zx, zy, Zxa, Zya,
    start = 0,
    maxIters,
    escapeR2 = 65536,
    tinyR2 = 0,
    onTiny,
    shouldAbort,
    xx, yy, xy,
  } = opts;

  if (start >= maxIters) {
    return { M: start, escaped: false, aborted: false };
  }

  const tier = opts.spec !== undefined ? resolveTier(opts.spec) : inferTier(cx);
  if (tier === 'f64' && isF64Value(cx) && isF64Value(zx) && escapeR2 <= 1e100) {
    return runOrbitF64(
      cx, cy, zx, zy, Zxa, Zya, start, maxIters, escapeR2, tinyR2, onTiny, shouldAbort, xx, yy, xy,
    );
  }
  if (tier === 'fixed' && isFixedValue(cx) && isFixedValue(zx) && escapeR2 <= 65536) {
    const digits = typeof opts.spec === 'number'
      ? Math.max(2, opts.spec | 0)
      : Fixed.digitsForBits((cx as Fixed).bits);
    if (digits <= LIMBS16_MAX_DIGITS) {
      return runOrbitLimbs16(
        cx, cy, zx, zy, Zxa, Zya, start, maxIters, escapeR2, tinyR2, onTiny, shouldAbort, xx, yy, xy,
      );
    }
  }
  if (tier === 'fixed' && isFixedValue(cx) && isFixedValue(zx) && escapeR2 <= 1e100) {
    return runOrbitBigInt2Mul(
      cx, cy, zx, zy, Zxa, Zya, start, maxIters, escapeR2, tinyR2, onTiny, shouldAbort, xx, yy, xy,
    );
  }

  return runOrbitGeneric(
    tier, cx, cy, zx, zy, Zxa, Zya, start, maxIters, escapeR2, tinyR2, onTiny, shouldAbort, xx, yy, xy,
  );
}

/**
 * Evaluate `f_c^p(0)` and its derivative `d/dc f_c^p(0)` for Newton–Raphson nucleus
 * refinement. Writes `[zx, zy, dzx, dzy, dzExp]` into `out` (`|dz| = hypot(dzx, dzy) * 2^dzExp`).
 * Returns `false` if aborted or if `|Z| >= 16` (`|Z|^2 >= 256`).
 */
export function mandelNewtonEval(
  cx: Real, cy: Real, period: int, out: Float64Array, shouldAbort?: () => boolean,
): boolean {
  if (isFixedValue(cx) && isFixedValue(cy)) {
    const cxf = cx as Fixed;
    const cyf = cy as Fixed;
    const bits = cxf.bits;
    const s = BigInt(bits);
    const s1 = s - 1n;
    const cxb = cxf.bn;
    const cyb = cyf.bn;
    const fastScale = bits <= 1000;
    const invPow = fastScale ? (2 ** (-bits)) : 0;
    const drop = fastScale ? 0n : BigInt(bits - 80);

    let u = 0n;
    let v = 0n;
    let zxh = 0;
    let zyh = 0;
    let dzx = 0;
    let dzy = 0;
    let dzExp = 0;

    for (let i = 0; i < period; i++) {
      if (shouldAbort && (i & 4095) === 0 && shouldAbort()) return false;
      const add1 = dzExp === 0 ? 1 : (dzExp < 1000 ? Math.pow(2, -dzExp) : 0);
      const ndzx = 2 * (zxh * dzx - zyh * dzy) + add1;
      const ndzy = 2 * (zxh * dzy + zyh * dzx);
      dzx = ndzx;
      dzy = ndzy;
      if (dzx > 1e100 || dzx < -1e100 || dzy > 1e100 || dzy < -1e100) {
        dzx *= 4.9090934652977266e-91; // 2^-300
        dzy *= 4.9090934652977266e-91;
        dzExp += 300;
      }
      const nu = (((u + v) * (u - v)) >> s) + cxb;
      v = ((u * v) >> s1) + cyb;
      u = nu;
      if (fastScale) {
        zxh = Number(u) * invPow;
        zyh = Number(v) * invPow;
      } else {
        zxh = Number(u >> drop) * INV_2_80;
        zyh = Number(v >> drop) * INV_2_80;
        if (zxh > -1e-6 && zxh < 1e-6 && u !== 0n) zxh = bigIntToF64Exact(u, bits);
        if (zyh > -1e-6 && zyh < 1e-6 && v !== 0n) zyh = bigIntToF64Exact(v, bits);
      }
      if (!(zxh * zxh + zyh * zyh < 256)) return false;
    }
    out[0] = zxh;
    out[1] = zyh;
    out[2] = dzx;
    out[3] = dzy;
    out[4] = dzExp;
    return true;
  }

  const tier = inferTier(cx);
  const step = csqrAdd(tier);
  const zx = Real.from(0, tier);
  const zy = Real.from(0, tier);
  const xx = Real(tier);
  const yy = Real(tier);
  const xy = Real(tier);
  let dzx = 0;
  let dzy = 0;
  let dzExp = 0;

  for (let i = 0; i < period; i++) {
    if (shouldAbort && (i & 4095) === 0 && shouldAbort()) return false;
    const zxh = zx.toNumber();
    const zyh = zy.toNumber();
    const add1 = dzExp === 0 ? 1 : (dzExp < 1000 ? Math.pow(2, -dzExp) : 0);
    const ndzx = 2 * (zxh * dzx - zyh * dzy) + add1;
    const ndzy = 2 * (zxh * dzy + zyh * dzx);
    dzx = ndzx;
    dzy = ndzy;
    if (dzx > 1e100 || dzx < -1e100 || dzy > 1e100 || dzy < -1e100) {
      dzx *= 4.9090934652977266e-91;
      dzy *= 4.9090934652977266e-91;
      dzExp += 300;
    }
    step(zx, zy, xx, yy, xy, cx, cy);
    const nx = zx.toNumber();
    const ny = zy.toNumber();
    if (!(nx * nx + ny * ny < 256)) return false;
  }
  out[0] = zx.toNumber();
  out[1] = zy.toNumber();
  out[2] = dzx;
  out[3] = dzy;
  out[4] = dzExp;
  return true;
}
