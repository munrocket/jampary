/**
 * Fixed BigInt transcendental kernels (exp / log / sin / cos / pow).
 * Loaded only by the optional jampary/math module.
 */
import {
  Fixed, shiftBig, binToNumber, shiftRightRoundHalfEven, divRoundHalfEven, bitLength,
} from './fixed';

type float = number;
type int = number;

// ============================================================================
// Fast BigInt transcendental kernels (exp / log / sin / cos)
// Zero-division Horner polynomials + small nibble reduction tables cached per w.
// ============================================================================

const INV_LN2: float = Math.LOG2E;
const INV_HALF_PI: float = 2.0 / Math.PI;
const TRANS_CACHE_MAX: int = 16;

function cacheSet<K, V>(map: Map<K, V>, key: K, val: V): void {
  if (map.size >= TRANS_CACHE_MAX) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
  map.set(key, val);
}

const _ln2BnCache = new Map<int, bigint>();
const _piBnCache = new Map<int, bigint>();
const _halfPiBnCache = new Map<int, bigint>();

function atanInvBn(n: int, bits: int): bigint {
  const nn = BigInt(n);
  const n2 = nn * nn;
  let term = (1n << shiftBig(bits)) / nn;
  let sum = term;
  let k = 1n;
  while (true) {
    term = term / n2;
    if (term === 0n) break;
    const q = term / (2n * k + 1n);
    if (q === 0n) break;
    if (k & 1n) sum -= q;
    else sum += q;
    k += 1n;
  }
  return sum;
}

function getLn2Bn(bits: int): bigint {
  let v = _ln2BnCache.get(bits);
  if (v !== undefined) return v;
  const w = bits + 16;
  let term = (1n << shiftBig(w)) / 3n;
  let sum = term;
  let k = 1n;
  while (true) {
    term = term / 9n;
    if (term === 0n) break;
    const q = term / (2n * k + 1n);
    if (q === 0n) break;
    sum += q;
    k += 1n;
  }
  v = ((sum << 1n) + (1n << 15n)) >> 16n;
  cacheSet(_ln2BnCache, bits, v);
  return v;
}

function getPiBn(bits: int): bigint {
  let v = _piBnCache.get(bits);
  if (v !== undefined) return v;
  const w = bits + 16;
  const raw = (atanInvBn(5, w) << 4n) - (atanInvBn(239, w) << 2n);
  v = (raw + (1n << 15n)) >> 16n;
  cacheSet(_piBnCache, bits, v);
  cacheSet(_halfPiBnCache, bits, (v + 1n) >> 1n);
  return v;
}

function getHalfPiBn(bits: int): bigint {
  let v = _halfPiBnCache.get(bits);
  if (v === undefined) {
    getPiBn(bits);
    v = _halfPiBnCache.get(bits)!;
  }
  return v;
}

interface ExpTable {
  t0: bigint[];
  t1: bigint[];
  t2: bigint[];
  t3: bigint[];
  invF: bigint[];
  drops: Int32Array | null;
}

const _expTableCache = new Map<int, ExpTable>();

function buildInvFact(w: int, minShift: int): bigint[] {
  const arr: bigint[] = [];
  const one = 1n << shiftBig(w + 16);
  const half = 1n << 15n;
  let fact = 1n;
  let logFact = 0;
  let k = 0;
  while (true) {
    if (k > 0) {
      fact *= BigInt(k);
      logFact += Math.log2(k);
    }
    arr.push(((one / fact) + half) >> 16n);
    if (k * minShift + logFact >= w + 12) break;
    k++;
  }
  return arr;
}

function evalExpHornerRaw(u: bigint, w: int, invF: bigint[]): bigint {
  const sw = shiftBig(w);
  const K = invF.length - 1;
  let s = invF[K];
  for (let k = K - 1; k >= 0; k--) {
    s = ((s * u) >> sw) + invF[k];
  }
  return s;
}

function getExpTable(w: int): ExpTable {
  let tbl = _expTableCache.get(w);
  if (tbl !== undefined) return tbl;
  const g = 16;
  const wg = w + g;
  const swg = shiftBig(wg);
  const oneG = 1n << swg;
  const oneW = 1n << shiftBig(w);
  const half = 1n << shiftBig(g - 1);
  const sg = shiftBig(g);
  const invFg = buildInvFact(wg, 16);
  const e16 = evalExpHornerRaw(oneG >> 16n, wg, invFg);

  const buildNibble = (step: bigint) => {
    const raw: bigint[] = new Array(16);
    const out: bigint[] = new Array(16);
    raw[0] = oneG; out[0] = oneW;
    raw[1] = step; out[1] = (step + half) >> sg;
    for (let j = 2; j < 16; j++) {
      raw[j] = (raw[j - 1] * step) >> swg;
      out[j] = (raw[j] + half) >> sg;
    }
    return { out, next: (raw[15] * step) >> swg };
  };
  const b3 = buildNibble(e16);
  const b2 = buildNibble(b3.next);
  const b1 = buildNibble(b2.next);
  const b0 = buildNibble(b1.next);

  const invF = buildInvFact(w, 17);
  let drops: Int32Array | null = null;
  if (w >= 256) {
    // Pre-shift coefficients for progressive-precision Horner.
    const K = invF.length - 1;
    drops = new Int32Array(K + 1);
    const maxDrop = Math.max(0, (w - 64) & ~63);
    for (let k = 0; k <= K; k++) {
      const d = Math.min(maxDrop, Math.max(0, (k * 17 - 24) & ~63));
      drops[k] = d;
      if (d > 0) invF[k] = invF[k] >> shiftBig(d);
    }
  }
  tbl = { t0: b0.out, t1: b1.out, t2: b2.out, t3: b3.out, invF, drops };
  cacheSet(_expTableCache, w, tbl);
  return tbl;
}

function evalExpHorner(u: bigint, w: int, tbl: ExpTable): bigint {
  const invF = tbl.invF;
  const K = invF.length - 1;
  if (u === 0n) return 1n << shiftBig(w);
  const sw = shiftBig(w);
  const drops = tbl.drops;
  if (drops === null) {
    let s = invF[K];
    for (let k = K - 1; k >= 0; k--) {
      s = ((s * u) >> sw) + invF[k];
    }
    return s;
  }
  let curDrop = drops[K];
  let uSh = curDrop > 0 ? (u >> shiftBig(curDrop)) : u;
  let shM = shiftBig(w - curDrop);
  let s = invF[K];
  for (let k = K - 1; k >= 0; k--) {
    const nextDrop = drops[k];
    if (curDrop > 0) {
      s = (s * uSh) >> shM;
      if (nextDrop < curDrop) {
        s <<= shiftBig(curDrop - nextDrop);
        curDrop = nextDrop;
        uSh = curDrop > 0 ? (u >> shiftBig(curDrop)) : u;
        shM = shiftBig(w - curDrop);
      }
      s += invF[k];
    } else {
      s = ((s * u) >> sw) + invF[k];
    }
  }
  return s;
}

export function fixedExpBn(xBn: bigint, bits: int): bigint {
  if (xBn === 0n) return 1n << shiftBig(bits);
  const w = bits < 128 ? bits + 32 : bits;
  const xw = w === bits ? xBn : (xBn << shiftBig(w - bits));
  const ln2 = getLn2Bn(w);
  const xf = binToNumber(xw, w);
  let m: int;
  let r: bigint;
  if (Math.abs(xf) < 1e13) {
    m = Math.floor(xf * INV_LN2);
    r = m === 0 ? xw : xw - BigInt(m) * ln2;
    while (r < 0n) { r += ln2; m -= 1; }
    while (r >= ln2) { r -= ln2; m += 1; }
  } else {
    let q = xw / ln2;
    r = xw - q * ln2;
    if (r < 0n) { r += ln2; q -= 1n; }
    if (q < BigInt(-(w + 16))) return 0n;
    m = Number(q);
  }
  if (m < -(w + 16)) return 0n;

  const tbl = getExpTable(w);
  const sw = shiftBig(w);
  const shift16 = shiftBig(w - 16);
  // Centered rounding: |u| <= 2^-17; since r < ln2 < 0.7, idx <= 45427 so i0 <= 11 < 16.
  const idx = Number((r + (1n << shiftBig(w - 17))) >> shift16);
  const u = r - (BigInt(idx) << shift16);
  let sum = evalExpHorner(u, w, tbl);
  const i3 = idx & 15;
  const i2 = (idx >> 4) & 15;
  const i1 = (idx >> 8) & 15;
  const i0 = (idx >> 12) & 15;
  if (i3 !== 0) sum = (sum * tbl.t3[i3]) >> sw;
  if (i2 !== 0) sum = (sum * tbl.t2[i2]) >> sw;
  if (i1 !== 0) sum = (sum * tbl.t1[i1]) >> sw;
  if (i0 !== 0) sum = (sum * tbl.t0[i0]) >> sw;
  const res = m >= 0 ? (sum << shiftBig(m)) : (sum >> shiftBig(-m));
  return w === bits ? res : shiftRightRoundHalfEven(res, w - bits);
}

interface TrigTable {
  lvlBits: int;       // 7 for w <= 512 (14-bit table), 6 for w > 512 (12-bit table)
  S0: bigint[];
  C0: bigint[];
  S1: bigint[];
  C1: bigint[];
  invEven: bigint[];
  invOdd: bigint[];
  drops: Int32Array | null;
}

const _trigTableCache = new Map<int, TrigTable>();

function buildTrigInv(w: int, minShift: int): { invEven: bigint[]; invOdd: bigint[] } {
  const one = 1n << shiftBig(w + 16);
  const half = 1n << 15n;
  const invEven: bigint[] = [];
  const invOdd: bigint[] = [];
  let fact = 1n;
  let logFact = 0;
  let k = 0;
  while (true) {
    if (k > 0) {
      fact *= BigInt(2 * k - 1); logFact += Math.log2(2 * k - 1);
      fact *= BigInt(2 * k);     logFact += Math.log2(2 * k);
    }
    invEven.push(((one / fact) + half) >> 16n);
    const fOdd = fact * BigInt(2 * k + 1);
    invOdd.push(((one / fOdd) + half) >> 16n);
    if (2 * k * minShift + logFact >= w + 12) break;
    k++;
  }
  return { invEven, invOdd };
}

function evalSinCosRaw(u: bigint, w: int, invEven: bigint[], invOdd: bigint[]): { s: bigint; c: bigint } {
  const sw = shiftBig(w);
  const one = 1n << sw;
  if (u === 0n) return { s: 0n, c: one };
  const u2 = (u * u) >> sw;
  if (u2 === 0n) return { s: u, c: one };
  const K = invEven.length - 1;
  let c = invEven[K];
  let s = invOdd[K];
  for (let k = K - 1; k >= 0; k--) {
    c = invEven[k] - ((c * u2) >> sw);
    s = invOdd[k] - ((s * u2) >> sw);
  }
  return { s: (s * u) >> sw, c };
}

function getTrigTable(w: int): TrigTable {
  let tbl = _trigTableCache.get(w);
  if (tbl !== undefined) return tbl;
  const g = 16;
  const wg = w + g;
  const swg = shiftBig(wg);
  const oneG = 1n << swg;
  const oneW = 1n << shiftBig(w);
  const half = 1n << shiftBig(g - 1);
  const sg = shiftBig(g);
  // 2-level table: 7+7 = 14-bit for w <= 512 (|u| <= 2^-15), 6+6 = 12-bit for w > 512 (|u| <= 2^-13).
  const lvlBits = w <= 512 ? 7 : 6;
  const totBits = lvlBits * 2;
  const fineCount = 1 << lvlBits;
  const coarseCount = lvlBits === 7 ? 102 : 52; // > ceil((pi/4) * 2^lvlBits)
  const invG = buildTrigInv(wg, totBits);
  const stepFine = evalSinCosRaw(oneG >> shiftBig(totBits), wg, invG.invEven, invG.invOdd);

  const buildLevel = (s1: bigint, c1: bigint, count: int) => {
    const rS: bigint[] = new Array(count);
    const rC: bigint[] = new Array(count);
    const S: bigint[] = new Array(count);
    const C: bigint[] = new Array(count);
    rS[0] = 0n; rC[0] = oneG; S[0] = 0n; C[0] = oneW;
    rS[1] = s1; rC[1] = c1;   S[1] = (s1 + half) >> sg; C[1] = (c1 + half) >> sg;
    for (let j = 2; j < count; j++) {
      rS[j] = (rS[j - 1] * c1 + rC[j - 1] * s1) >> swg;
      rC[j] = (rC[j - 1] * c1 - rS[j - 1] * s1) >> swg;
      S[j] = (rS[j] + half) >> sg;
      C[j] = (rC[j] + half) >> sg;
    }
    return {
      S, C,
      nextS: (rS[count - 1] * c1 + rC[count - 1] * s1) >> swg,
      nextC: (rC[count - 1] * c1 - rS[count - 1] * s1) >> swg,
    };
  };
  const b1 = buildLevel(stepFine.s, stepFine.c, fineCount);
  const b0 = buildLevel(b1.nextS, b1.nextC, coarseCount);

  const minShift = totBits + 1;
  const { invEven, invOdd } = buildTrigInv(w, minShift);
  let drops: Int32Array | null = null;
  if (w >= 256) {
    const K = invEven.length - 1;
    drops = new Int32Array(K + 1);
    const maxDrop = Math.max(0, (w - 64) & ~63);
    const stepBits = 2 * minShift;
    for (let k = 0; k <= K; k++) {
      const d = Math.min(maxDrop, Math.max(0, (k * stepBits - 24) & ~63));
      drops[k] = d;
      if (d > 0) {
        const sd = shiftBig(d);
        invEven[k] = invEven[k] >> sd;
        invOdd[k] = invOdd[k] >> sd;
      }
    }
  }
  tbl = { lvlBits, S0: b0.S, C0: b0.C, S1: b1.S, C1: b1.C, invEven, invOdd, drops };
  cacheSet(_trigTableCache, w, tbl);
  return tbl;
}

export function fixedTrigBn(xBn: bigint, bits: int, wantCos: boolean): bigint {
  if (xBn === 0n) return wantCos ? (1n << shiftBig(bits)) : 0n;
  const w = bits < 128 ? bits + 32 : bits;
  const xw = w === bits ? xBn : (xBn << shiftBig(w - bits));
  const halfPi = getHalfPiBn(w);
  const quarterPi = halfPi >> 1n;
  const xf = binToNumber(xw, w);
  let quad: int;
  let r: bigint;
  if (Math.abs(xf) < 1e13) {
    let q = Math.round(xf * INV_HALF_PI);
    r = q === 0 ? xw : xw - BigInt(q) * halfPi;
    while (r > quarterPi) { r -= halfPi; q += 1; }
    while (r < -quarterPi) { r += halfPi; q -= 1; }
    quad = ((q % 4) + 4) & 3;
  } else {
    let q = divRoundHalfEven(xw, halfPi);
    r = xw - q * halfPi;
    while (r > quarterPi) { r -= halfPi; q += 1n; }
    while (r < -quarterPi) { r += halfPi; q -= 1n; }
    quad = Number(q & 3n);
  }

  const neg = r < 0n;
  const ar = neg ? -r : r;
  const eff = wantCos ? ((quad + 1) & 3) : quad;
  const needCos = (eff & 1) !== 0;
  let flipSign = (eff & 2) !== 0;
  if (!needCos && neg) flipSign = !flipSign;

  const tbl = getTrigTable(w);
  const sw = shiftBig(w);
  const lb = tbl.lvlBits;
  const totBits = lb << 1;
  const shiftT = shiftBig(w - totBits);
  const idx = Number((ar + (1n << shiftBig(w - totBits - 1))) >> shiftT);
  const u = ar - (BigInt(idx) << shiftT);
  const j0 = idx >> lb;
  const j1 = idx & ((1 << lb) - 1);
  let sa: bigint;
  let ca: bigint;
  if (j0 === 0) {
    sa = tbl.S1[j1]; ca = tbl.C1[j1];
  } else if (j1 === 0) {
    sa = tbl.S0[j0]; ca = tbl.C0[j0];
  } else {
    // Gauss 3-mul complex multiply: (c0 + i*s0)(c1 + i*s1)
    const s0 = tbl.S0[j0], c0 = tbl.C0[j0], s1 = tbl.S1[j1], c1 = tbl.C1[j1];
    const p1 = c0 * c1;
    const p2 = s0 * s1;
    sa = ((c0 + s0) * (c1 + s1) - p1 - p2) >> sw;
    ca = (p1 - p2) >> sw;
  }

  // Inline simultaneous sin(u), cos(u) Horner (no object allocation).
  let su: bigint;
  let cu: bigint;
  if (u === 0n) {
    su = 0n; cu = 1n << sw;
  } else {
    const u2 = (u * u) >> sw;
    if (u2 === 0n) {
      su = u; cu = 1n << sw;
    } else {
      const invEven = tbl.invEven;
      const invOdd = tbl.invOdd;
      const K = invEven.length - 1;
      const drops = tbl.drops;
      if (drops === null) {
        let c = invEven[K];
        let s = invOdd[K];
        for (let k = K - 1; k >= 0; k--) {
          c = invEven[k] - ((c * u2) >> sw);
          s = invOdd[k] - ((s * u2) >> sw);
        }
        su = (s * u) >> sw;
        cu = c;
      } else {
        let curDrop = drops[K];
        let u2Sh = curDrop > 0 ? (u2 >> shiftBig(curDrop)) : u2;
        let shM = shiftBig(w - curDrop);
        let c = invEven[K];
        let s = invOdd[K];
        for (let k = K - 1; k >= 0; k--) {
          const nextDrop = drops[k];
          if (curDrop > 0) {
            let nc = (c * u2Sh) >> shM;
            let ns = (s * u2Sh) >> shM;
            if (nextDrop < curDrop) {
              const diff = shiftBig(curDrop - nextDrop);
              nc <<= diff;
              ns <<= diff;
              curDrop = nextDrop;
              u2Sh = curDrop > 0 ? (u2 >> shiftBig(curDrop)) : u2;
              shM = shiftBig(w - curDrop);
            }
            c = invEven[k] - nc;
            s = invOdd[k] - ns;
          } else {
            c = invEven[k] - ((c * u2) >> sw);
            s = invOdd[k] - ((s * u2) >> sw);
          }
        }
        su = (s * u) >> sw;
        cu = c;
      }
    }
  }
  const mag = needCos
    ? ((ca * cu - sa * su) >> sw)
    : ((sa * cu + ca * su) >> sw);
  const res = flipSign ? -mag : mag;
  return w === bits ? res : shiftRightRoundHalfEven(res, w - bits);
}

interface LogTable {
  inv0: bigint[];
  ln0: bigint[];
  inv1: bigint[];
  ln1: bigint[];
  inv2: bigint[];
  ln2: bigint[];
  invOdd: bigint[];
  drops: Int32Array | null;
}

const _logTableCache = new Map<int, LogTable>();

function artanhExactBn(u: bigint, w: int): bigint {
  const sw = shiftBig(w);
  const u2 = (u * u) >> sw;
  let term = u;
  let sum = u;
  for (let k = 1; ; k++) {
    term = (term * u2) >> sw;
    if (term === 0n) break;
    const q = term / BigInt(2 * k + 1);
    if (q === 0n) break;
    sum += q;
  }
  return sum << 1n;
}

function getLogTable(w: int): LogTable {
  let tbl = _logTableCache.get(w);
  if (tbl !== undefined) return tbl;
  const g = 16;
  const wg = w + g;
  const swg = shiftBig(wg);
  const oneG = 1n << swg;
  const half = 1n << shiftBig(g - 1);
  const sg = shiftBig(g);

  const buildLevel = (base: int) => {
    const inv: bigint[] = new Array(33);
    const ln: bigint[] = new Array(33);
    const bBig = BigInt(base);
    const twoB = base << 1;
    for (let j = 0; j <= 32; j++) {
      inv[j] = (((bBig << swg) / BigInt(base + j)) + half) >> sg;
      if (j === 0) {
        ln[j] = 0n;
      } else {
        const u = (BigInt(j) << swg) / BigInt(twoB + j);
        ln[j] = (artanhExactBn(u, wg) + half) >> sg;
      }
    }
    return { inv, ln };
  };
  const l0 = buildLevel(32);
  const l1 = buildLevel(1024);
  const l2 = buildLevel(32768);

  const K = Math.ceil((w + 12) / 34);
  const invOdd: bigint[] = new Array(K + 1);
  for (let k = 0; k <= K; k++) {
    invOdd[k] = (((oneG / BigInt(2 * k + 1)) + half) >> sg);
  }
  let drops: Int32Array | null = null;
  if (w >= 256) {
    drops = new Int32Array(K + 1);
    const maxDrop = Math.max(0, (w - 64) & ~63);
    for (let k = 0; k <= K; k++) {
      const d = Math.min(maxDrop, Math.max(0, (k * 34 - 24) & ~63));
      drops[k] = d;
      if (d > 0) invOdd[k] = invOdd[k] >> shiftBig(d);
    }
  }
  tbl = { inv0: l0.inv, ln0: l0.ln, inv1: l1.inv, ln1: l1.ln, inv2: l2.inv, ln2: l2.ln, invOdd, drops };
  cacheSet(_logTableCache, w, tbl);
  return tbl;
}

export function fixedLogBn(xBn: bigint, bits: int): bigint {
  if (xBn <= 0n) throw new RangeError('Fixed.log: non-positive input');
  const w = bits < 128 ? bits + 32 : bits;
  const sw = shiftBig(w);
  const one = 1n << sw;
  if (xBn === (1n << shiftBig(bits))) return 0n;

  const bl = bitLength(xBn);
  const e = bl - 1 - bits;
  const shiftM = w - (bl - 1);
  let m = shiftM >= 0 ? (xBn << shiftBig(shiftM)) : (xBn >> shiftBig(-shiftM));

  const tbl = getLogTable(w);
  let accLn = 0n;
  const j0 = Number((m - one) >> shiftBig(w - 5));
  if (j0 > 0) {
    m = (m * tbl.inv0[j0]) >> sw;
    accLn += tbl.ln0[j0];
  }
  const j1 = Number((m - one) >> shiftBig(w - 10));
  if (j1 > 0) {
    m = (m * tbl.inv1[j1]) >> sw;
    accLn += tbl.ln1[j1];
  }
  const j2 = Number(((m - one) + (1n << shiftBig(w - 16))) >> shiftBig(w - 15));
  if (j2 > 0) {
    m = (m * tbl.inv2[j2]) >> sw;
    accLn += tbl.ln2[j2];
  }

  const diff = m - one;
  let res: bigint;
  if (diff === 0n) {
    res = accLn;
  } else {
    const u = (diff << sw) / (m + one);
    const u2 = (u * u) >> sw;
    const invOdd = tbl.invOdd;
    const K = invOdd.length - 1;
    const drops = tbl.drops;
    let s: bigint;
    if (drops === null) {
      s = invOdd[K];
      for (let k = K - 1; k >= 0; k--) {
        s = ((s * u2) >> sw) + invOdd[k];
      }
    } else {
      let curDrop = drops[K];
      let u2Sh = curDrop > 0 ? (u2 >> shiftBig(curDrop)) : u2;
      let shM = shiftBig(w - curDrop);
      s = invOdd[K];
      for (let k = K - 1; k >= 0; k--) {
        const nextDrop = drops[k];
        if (curDrop > 0) {
          s = (s * u2Sh) >> shM;
          if (nextDrop < curDrop) {
            s <<= shiftBig(curDrop - nextDrop);
            curDrop = nextDrop;
            u2Sh = curDrop > 0 ? (u2 >> shiftBig(curDrop)) : u2;
            shM = shiftBig(w - curDrop);
          }
          s += invOdd[k];
        } else {
          s = ((s * u2) >> sw) + invOdd[k];
        }
      }
    }
    res = accLn + (((s * u) >> sw) << 1n);
  }
  if (e !== 0) res += BigInt(e) * getLn2Bn(w);
  return w === bits ? res : shiftRightRoundHalfEven(res, w - bits);
}

