// Math and unary operations for WebGPU expansions (f32, f32x2, f32x3, f32x4) and fixed-point Real.
// Provides cmp, neg, sign, abs, max, min, inv, sqr, sqrt, sin, cos, exp, log, pow.
// Avoids calling WGSL builtins that `Real` shadows (abs, sign, max, min, sqrt, sin, cos, exp, log, pow).

const _f32Buf = new Float32Array(1);
const _u32Buf = new Uint32Array(_f32Buf.buffer);

function bitLength(mag: bigint): number {
  if (mag <= 0n) return 0;
  return mag.toString(2).length;
}

function divRoundEven(num: bigint, den: bigint): bigint {
  const q = num / den;
  const r = num % den;
  const twice = r << 1n;
  if (twice > den || (twice === den && (q & 1n) === 1n)) return q + 1n;
  return q;
}

function shiftRightRoundEven(v: bigint, shift: number): bigint {
  if (shift <= 0) return v << BigInt(-shift);
  const neg = v < 0n;
  const mag = neg ? -v : v;
  const s = BigInt(shift);
  const q = mag >> s;
  const half = 1n << (s - 1n);
  const rem = mag & ((1n << s) - 1n);
  const rounded = (rem > half || (rem === half && (q & 1n) === 1n)) ? (q + 1n) : q;
  return neg ? -rounded : rounded;
}

function f32Lit(x: number): string {
  const v = Math.fround(x);
  if (!Number.isFinite(v) || v === 0) return '0.0';
  let s = String(v);
  if (!/[.eE]/.test(s)) s += '.0';
  return s;
}

function u32Lit(v: number): string {
  return '0x' + (v >>> 0).toString(16).padStart(8, '0') + 'u';
}

function f32ToScaledBigInt(x: number, fracBits: number): bigint {
  _f32Buf[0] = x;
  const bits = _u32Buf[0];
  const neg = (bits >>> 31) !== 0;
  const exp = (bits >>> 23) & 0xff;
  const frac = bits & 0x7fffff;
  if (exp === 0 && frac === 0) return 0n;
  let mant;
  let e;
  if (exp === 0) {
    mant = BigInt(frac);
    e = -149;
  } else {
    mant = BigInt(frac | 0x800000);
    e = exp - 150;
  }
  const shift = fracBits + e;
  const mag = shift >= 0 ? (mant << BigInt(shift)) : (mant >> BigInt(-shift));
  return neg ? -mag : mag;
}

function scaledBigIntToF32(bn: bigint, fracBits: number): number {
  if (bn === 0n) return 0;
  const neg = bn < 0n;
  const mag = neg ? -bn : bn;
  const bl = bitLength(mag);
  const take = 53;
  const shift = bl - take;
  const top = shift >= 0 ? Number(mag >> BigInt(shift)) : Number(mag << BigInt(-shift));
  const val = top * Math.pow(2, shift - fracBits);
  return Math.fround(neg ? -val : val);
}

function atanInvBn(n: number, bits: number): bigint {
  const nn = BigInt(n);
  const n2 = nn * nn;
  let term = (1n << BigInt(bits)) / nn;
  let sum = term;
  for (let k = 1n; ; k += 1n) {
    term = term / n2;
    if (term === 0n) break;
    const q = term / (2n * k + 1n);
    if (q === 0n) break;
    if (k & 1n) sum -= q;
    else sum += q;
  }
  return sum;
}

function piBn(bits: number): bigint {
  const w = bits + 24;
  const raw = (atanInvBn(5, w) << 4n) - (atanInvBn(239, w) << 2n);
  return shiftRightRoundEven(raw, 24);
}

function ln2Bn(bits: number): bigint {
  const w = bits + 24;
  let term = (1n << BigInt(w)) / 3n;
  let sum = term;
  for (let k = 1n; ; k += 1n) {
    term = term / 9n;
    if (term === 0n) break;
    const q = term / (2n * k + 1n);
    if (q === 0n) break;
    sum += q;
  }
  return shiftRightRoundEven(sum << 1n, 24);
}

function ratioBn(num: number, den: number | bigint, bits: number): bigint {
  return divRoundEven(BigInt(num) << BigInt(bits), BigInt(den));
}

function bnToExpansion(bn: bigint, fracBits: number, limbs: number): number[] {
  let rem = bn;
  const parts = [];
  for (let i = 0; i < limbs; i++) {
    const hi = scaledBigIntToF32(rem, fracBits);
    parts.push(hi);
    rem -= f32ToScaledBigInt(hi, fracBits);
  }
  return parts;
}

function vecLit(limbs: number, parts: readonly number[]): string {
  return `vec${limbs}f(${parts.map(f32Lit).join(', ')})`;
}

function bnToFixedWgsl(bn: bigint, fracBits: number, limbs: number): string {
  if (bn === 0n) return 'fixedZero()';
  const sign = bn < 0n ? -1 : 1;
  const mag = bn < 0n ? -bn : bn;
  const bl = bitLength(mag);
  let exp = bl - fracBits;
  const width = limbs * 32;
  const shift = width - bl;
  let S = shift >= 0 ? (mag << BigInt(shift)) : shiftRightRoundEven(mag, -shift);
  const limit = 1n << BigInt(width);
  if (S >= limit) {
    S >>= 1n;
    exp += 1;
  }
  const d = [];
  let x = S;
  for (let i = 0; i < limbs; i++) {
    d.push(u32Lit(Number(x & 0xffffffffn)));
    x >>= 32n;
  }
  return `Real(${sign}, ${exp}, array<u32, ${limbs}>(${d.join(', ')}))`;
}

function maskF32Mantissa(x: number, keepBits: number): number {
  _f32Buf[0] = x;
  const shift = 24 - keepBits;
  const mask = shift > 0 ? (~((1 << shift) - 1)) >>> 0 : 0xffffffff;
  _u32Buf[0] = (_u32Buf[0] & mask) >>> 0;
  return _f32Buf[0];
}

function splitCodyWaite(bn: bigint, fracBits: number, keepBits: number, count: number): number[] {
  let rem = bn;
  const parts = [];
  for (let i = 0; i < count; i++) {
    const raw = scaledBigIntToF32(rem, fracBits);
    const piece = i + 1 < count ? maskF32Mantissa(raw, keepBits) : raw;
    parts.push(piece);
    rem -= f32ToScaledBigInt(piece, fracBits);
  }
  return parts;
}

function f32Math(): string {
  const fracBits = 128;
  const ln2Parts = splitCodyWaite(ln2Bn(fracBits), fracBits, 16, 2);
  const halfPiParts = splitCodyWaite(piBn(fracBits) >> 1n, fracBits, 12, 4);

  return /* wgsl */ `
fn cmp11(a: f32, b: f32) -> i32 {
  if (a < b) { return -1; }
  if (a > b) { return 1; }
  return 0;
}

fn neg11(a: f32) -> f32 { return -a; }

fn abs11(a: f32) -> f32 {
  return bitcast<f32>(bitcast<u32>(a) & 0x7fffffffu);
}

fn sign11(a: f32) -> i32 {
  if (a > 0.0) { return 1; }
  if (a < 0.0) { return -1; }
  return 0;
}

fn max11(a: f32, b: f32) -> f32 {
  if (a != a || b != b) { return a + b; }
  return select(b, a, a >= b);
}

fn min11(a: f32, b: f32) -> f32 {
  if (a != a || b != b) { return a + b; }
  return select(b, a, a <= b);
}

fn inv11(a: f32) -> f32 { return div11(1.0, a); }

fn sqr11(a: f32) -> f32 { return mul11(a, a); }

fn nanF32_11() -> f32 { var u = 0x7fc00000u; return bitcast<f32>(u); }
fn infF32_11(neg: bool) -> f32 { var u = select(0x7f800000u, 0xff800000u, neg); return bitcast<f32>(u); }

fn sqrt11(a: f32) -> f32 {
  if (a != a || a < 0.0) { return nanF32_11(); }
  if (a == 0.0) { return 0.0; }
  if (bitcast<u32>(a) == 0x7f800000u) { return a; }
  let fr = frexp(a);
  var m = fr.fract;
  var e = fr.exp;
  if ((e & 1) != 0) {
    m = m * 2.0;
    e = e - 1;
  }
  var y = m * inverseSqrt(m);
  y = 0.5 * (y + m / y);
  return ldexp(y, e / 2);
}

fn exp11(a: f32) -> f32 {
  if (a != a) { return a; }
  if (a > 88.72283935546875) { return infF32_11(false); }
  if (a < -103.97208404541016) { return 0.0; }
  if (a == 0.0) { return 1.0; }
  let k = round(a * 1.4426950408889634);
  let ln2_0 = ${f32Lit(ln2Parts[0])};
  let ln2_1 = ${f32Lit(ln2Parts[1])};
  let r = fma111(-k, ln2_1, fma111(-k, ln2_0, a));
  var y = 1.984126984126984e-4;
  y = fma111(y, r, 1.388888888888889e-3);
  y = fma111(y, r, 8.333333333333333e-3);
  y = fma111(y, r, 4.1666666666666664e-2);
  y = fma111(y, r, 1.6666666666666666e-1);
  y = fma111(y, r, 0.5);
  y = fma111(y, r, 1.0);
  y = fma111(y, r, 1.0);
  let ki = i32(k);
  let k1 = ki / 2;
  let k2 = ki - k1;
  return ldexp(ldexp(y, k1), k2);
}

fn log11(a: f32) -> f32 {
  if (a != a || a < 0.0) { return nanF32_11(); }
  if (a == 0.0) { return infF32_11(true); }
  if (bitcast<u32>(a) == 0x7f800000u) { return a; }
  let fr = frexp(a);
  var m = fr.fract;
  var e = fr.exp;
  if (m < 0.7071067811865476) {
    m = m * 2.0;
    e = e - 1;
  }
  let u = (m - 1.0) / (m + 1.0);
  let u2 = u * u;
  var s = 1.0 / 9.0;
  s = fma111(s, u2, 1.0 / 7.0);
  s = fma111(s, u2, 1.0 / 5.0);
  s = fma111(s, u2, 1.0 / 3.0);
  s = fma111(s, u2, 1.0);
  let lnm = 2.0 * u * s;
  let ef = f32(e);
  let ln2_0 = ${f32Lit(ln2Parts[0])};
  let ln2_1 = ${f32Lit(ln2Parts[1])};
  return fma111(ef, ln2_0, fma111(ef, ln2_1, lnm));
}

fn trigCore11(a: f32, wantCos: bool) -> f32 {
  if (a != a || (bitcast<u32>(a) & 0x7f800000u) == 0x7f800000u) {
    return nanF32_11();
  }
  if (a == 0.0) { return select(0.0, 1.0, wantCos); }
  let q = round(a * 0.6366197723675814);
  let c0 = ${f32Lit(halfPiParts[0])};
  let c1 = ${f32Lit(halfPiParts[1])};
  let c2 = ${f32Lit(halfPiParts[2])};
  let c3 = ${f32Lit(halfPiParts[3])};
  var r = fma111(-q, c0, a);
  r = fma111(-q, c1, r);
  r = fma111(-q, c2, r);
  r = fma111(-q, c3, r);
  let quad = i32(q) & 3;
  let eff = select(quad, (quad + 1) & 3, wantCos);
  let r2 = r * r;
  var res: f32;
  if ((eff & 1) != 0) {
    var c = -1.0 / 3628800.0;
    c = fma111(c, r2, 1.0 / 40320.0);
    c = fma111(c, r2, -1.0 / 720.0);
    c = fma111(c, r2, 1.0 / 24.0);
    c = fma111(c, r2, -0.5);
    res = fma111(c, r2, 1.0);
  } else {
    var s = 1.0 / 362880.0;
    s = fma111(s, r2, -1.0 / 5040.0);
    s = fma111(s, r2, 1.0 / 120.0);
    s = fma111(s, r2, -1.0 / 6.0);
    res = fma111(s * r2, r, r);
  }
  if ((eff & 2) != 0) { res = -res; }
  return res;
}

fn sin11(a: f32) -> f32 { return trigCore11(a, false); }
fn cos11(a: f32) -> f32 { return trigCore11(a, true); }

fn pow11(a: f32, b: f32) -> f32 {
  if (b == 0.0) { return 1.0; }
  if (a != a || b != b) { return nanF32_11(); }
  if (a == 1.0) { return 1.0; }
  if (b == trunc(b) && abs11(b) < 16777216.0) {
    let negExp = b < 0.0;
    var n = u32(abs11(b));
    var base = a;
    var res = 1.0;
    loop {
      if (n == 0u) { break; }
      if ((n & 1u) != 0u) { res = res * base; }
      n = n >> 1u;
      if (n > 0u) { base = base * base; }
    }
    return select(res, 1.0 / res, negExp);
  }
  if (a == 0.0) {
    return select(0.0, infF32_11(false), b < 0.0);
  }
  if (a < 0.0) { return nanF32_11(); }
  return exp11(mul11(b, log11(a)));
}
`;
}

function zeros(n: number): string {
  return `vec${n}f(${Array(n).fill('0.0').join(', ')})`;
}

function scalarVec(n: number, expr: string): string {
  const parts = [expr];
  for (let i = 1; i < n; i++) parts.push('0.0');
  return `vec${n}f(${parts.join(', ')})`;
}

function one(n: number): string {
  return scalarVec(n, '1.0');
}

function nanVec(n: number, tag: string): string {
  return `vec${n}f(${Array(n).fill(`nanF32_${tag}()`).join(', ')})`;
}

function infVec(n: number, tag: string, neg = false): string {
  return scalarVec(n, `infF32_${tag}(${neg ? 'true' : 'false'})`);
}

function scalePow2(n: number, v: string, kExpr: string): string {
  return `ldexp(${v}, vec${n}i(${kExpr}))`;
}

export function expansionMath(limbs: number): string {
  const n = Number(limbs);
  if (n === 1) return f32Math();
  if (!Number.isInteger(n) || n < 2 || n > 4) {
    throw new Error('expansionMath: limbs must be 1, 2, 3, or 4');
  }

  const tag = `${n}${n}`;
  const V = `vec${n}f`;
  const fracBits = 160;
  const targetBits = n * 24 + 12;

  const piVal = piBn(fracBits);
  const halfPiLit = vecLit(n, bnToExpansion(piVal >> 1n, fracBits, n));
  const quarterPiLit = vecLit(n, bnToExpansion(piVal >> 2n, fracBits, n));
  const ln2Lit = vecLit(n, bnToExpansion(ln2Bn(fracBits), fracBits, n));
  const twoThirdsLit = vecLit(n, bnToExpansion(ratioBn(2, 3, fracBits), fracBits, n));

  // exp(u) - 1 = u * sum_{k=1}^K u^{k-1}/k!, |u| <= ln2 / 2^(expS+1)
  const expS = n === 4 ? 6 : 5;
  const expInvF = [];
  let fact = 1n;
  let logFact = 0;
  for (let k = 1; ; k++) {
    if (k > 1) {
      fact *= BigInt(k);
      logFact += Math.log2(k);
    }
    expInvF.push(vecLit(n, bnToExpansion(ratioBn(1, fact, fracBits), fracBits, n)));
    if (k * (expS + 1) + logFact >= targetBits) break;
  }

  // 1 - cos(u) = u^2 * sum_{k=1}^K (-u^2)^{k-1} / (2k)!, |u| <= (pi/4) / 2^cosS
  const cosS = n === 2 ? 4 : 5;
  const cosInvEven = [];
  fact = 1n;
  logFact = 0;
  for (let k = 1; ; k++) {
    const f2 = (2 * k - 1) * (2 * k);
    fact *= BigInt(f2);
    logFact += Math.log2(f2);
    cosInvEven.push(vecLit(n, bnToExpansion(ratioBn(1, fact, fracBits), fracBits, n)));
    if (k * (2 * cosS) + logFact >= targetBits) break;
  }

  // sin(u) = u * sum_{k=0}^K (-u^2)^k / (2k+1)!, |u| <= (pi/4) / 3^sinM
  const sinM = n === 2 ? 2 : (n === 3 ? 3 : 4);
  const invPow3Lit = vecLit(n, bnToExpansion(ratioBn(1, 3 ** sinM, fracBits), fracBits, n));
  const sinInvOdd = [];
  fact = 1n;
  logFact = 0;
  const sinMinBits = Math.floor(sinM * 3.1699);
  for (let k = 0; ; k++) {
    if (k > 0) {
      const f2 = (2 * k) * (2 * k + 1);
      fact *= BigInt(f2);
      logFact += Math.log2(f2);
    }
    sinInvOdd.push(vecLit(n, bnToExpansion(ratioBn(1, fact, fracBits), fracBits, n)));
    if (k * sinMinBits + logFact >= targetBits) break;
  }

  const sqrtIters = n <= 3 ? 2 : 3;
  const logIters = n === 2 ? 2 : 2;
  const ln2F32 = bnToExpansion(ln2Bn(fracBits), fracBits, 2);

  let cmpBody = '';
  for (let i = 0; i < n; i++) {
    cmpBody += `  if (a[${i}] < b[${i}]) { return -1; }\n`;
    cmpBody += `  if (a[${i}] > b[${i}]) { return 1; }\n`;
  }

  const expHorner = [];
  expHorner.push(`  var y = ${expInvF[expInvF.length - 1]};`);
  for (let k = expInvF.length - 2; k >= 0; k--) {
    expHorner.push(`  y = add${tag}(mul${tag}(y, u), ${expInvF[k]});`);
  }
  expHorner.push(`  y = mul${tag}(y, u);`);

  const cosHorner = [];
  cosHorner.push(`  var v = ${cosInvEven[cosInvEven.length - 1]};`);
  for (let k = cosInvEven.length - 2; k >= 0; k--) {
    cosHorner.push(`  v = sub${tag}(${cosInvEven[k]}, mul${tag}(v, u2));`);
  }
  cosHorner.push(`  v = mul${tag}(v, u2);`);

  const sinHorner = [];
  sinHorner.push(`  var s = ${sinInvOdd[sinInvOdd.length - 1]};`);
  for (let k = sinInvOdd.length - 2; k >= 0; k--) {
    sinHorner.push(`  s = sub${tag}(${sinInvOdd[k]}, mul${tag}(s, u2));`);
  }
  sinHorner.push(`  s = mul${tag}(s, u);`);

  let largeTrigLines = '';
  for (let i = 0; i < n; i++) {
    largeTrigLines += `    let q${i} = round(qv[${i}]);\n`;
    largeTrigLines += `    if (q${i} != 0.0) {\n`;
    largeTrigLines += `      r = sub${tag}(r, mul${tag}(halfPi, ${scalarVec(n, `q${i}`)}));\n`;
    largeTrigLines += `      if (bitcast<f32>(bitcast<u32>(q${i}) & 0x7fffffffu) < 33554432.0) { qi = qi + (i32(q${i}) & 3); }\n`;
    largeTrigLines += `    }\n`;
  }

  let zeroLowerLimbs = '';
  for (let i = 1; i < n; i++) {
    zeroLowerLimbs += ` && b[${i}] == 0.0`;
  }

  return /* wgsl */ `
fn cmp${tag}(a: ${V}, b: ${V}) -> i32 {
${cmpBody}  return 0;
}

fn neg${tag}(a: ${V}) -> ${V} { return -a; }

fn sign${tag}(a: ${V}) -> i32 {
  return cmp${tag}(a, ${zeros(n)});
}

fn abs${tag}(a: ${V}) -> ${V} {
  if (sign${tag}(a) < 0) { return neg${tag}(a); }
  return a;
}

fn max${tag}(a: ${V}, b: ${V}) -> ${V} {
  if (a[0] != a[0]) { return a; }
  if (b[0] != b[0]) { return b; }
  if (cmp${tag}(a, b) >= 0) { return a; }
  return b;
}

fn min${tag}(a: ${V}, b: ${V}) -> ${V} {
  if (a[0] != a[0]) { return a; }
  if (b[0] != b[0]) { return b; }
  if (cmp${tag}(a, b) <= 0) { return a; }
  return b;
}

fn inv${tag}(a: ${V}) -> ${V} {
  return div${tag}(${one(n)}, a);
}

fn sqr${tag}(a: ${V}) -> ${V} {
  return mul${tag}(a, a);
}

fn nanF32_${tag}() -> f32 { var u = 0x7fc00000u; return bitcast<f32>(u); }
fn infF32_${tag}(neg: bool) -> f32 { var u = select(0x7f800000u, 0xff800000u, neg); return bitcast<f32>(u); }

fn sqrt${tag}(a: ${V}) -> ${V} {
  if (a[0] != a[0] || sign${tag}(a) < 0) { return ${nanVec(n, tag)}; }
  if (sign${tag}(a) == 0) { return ${zeros(n)}; }
  if (bitcast<u32>(a[0]) == 0x7f800000u) { return a; }
  let fr = frexp(a[0]);
  var k = fr.exp - (fr.exp & 1);
  let scaled = ${scalePow2(n, 'a', '-k')};
  var r0 = inverseSqrt(scaled[0]);
  r0 = mul11(0.5, mul11(r0, sub11(3.0, mul11(scaled[0], mul11(r0, r0)))));
  var r = ${scalarVec(n, 'r0')};
  for (var i = 0; i < ${sqrtIters}; i++) {
    let err = sub${tag}(${one(n)}, mul${tag}(scaled, mul${tag}(r, r)));
    r = add${tag}(r, ${scalePow2(n, `mul${tag}(r, err)`, '-1')});
  }
  let y = mul${tag}(scaled, r);
  return ${scalePow2(n, 'y', 'k / 2')};
}

fn exp${tag}(a: ${V}) -> ${V} {
  if (a[0] != a[0]) { return ${nanVec(n, tag)}; }
  if (a[0] > 88.72283935546875) { return ${infVec(n, tag, false)}; }
  if (a[0] < -103.97208404541016) { return ${zeros(n)}; }
  if (sign${tag}(a) == 0) { return ${one(n)}; }
  let ln2 = ${ln2Lit};
  let k = round(mul11(a[0], 1.4426950408889634));
  var r = a;
  if (k != 0.0) {
    r = sub${tag}(a, mul${tag}(ln2, ${scalarVec(n, 'k')}));
  }
  let u = ${scalePow2(n, 'r', `${-expS}`)};
${expHorner.join('\n')}
  for (var i = 0; i < ${expS}; i++) {
    y = add${tag}(${scalePow2(n, 'y', '1')}, mul${tag}(y, y));
  }
  y = add${tag}(y, ${one(n)});
  let ki = i32(k);
  let k1 = ki / 2;
  let k2 = ki - k1;
  return ${scalePow2(n, scalePow2(n, 'y', 'k1'), 'k2')};
}

fn logSeed${tag}(m: f32) -> f32 {
  let u = div11(sub11(m, 1.0), add11(m, 1.0));
  let u2 = mul11(u, u);
  var s = div11(1.0, 9.0);
  s = add11(mul11(s, u2), div11(1.0, 7.0));
  s = add11(mul11(s, u2), div11(1.0, 5.0));
  s = add11(mul11(s, u2), div11(1.0, 3.0));
  s = add11(mul11(s, u2), 1.0);
  return mul11(mul11(2.0, u), s);
}

fn log${tag}(a: ${V}) -> ${V} {
  if (a[0] != a[0] || sign${tag}(a) < 0) { return ${nanVec(n, tag)}; }
  if (sign${tag}(a) == 0) { return ${infVec(n, tag, true)}; }
  if (bitcast<u32>(a[0]) == 0x7f800000u) { return a; }
  let fr = frexp(a[0]);
  var e = fr.exp;
  var m = ${scalePow2(n, 'a', '-e')};
  if (m[0] < 0.7071067811865476) {
    m = ${scalePow2(n, 'm', '1')};
    e = e - 1;
  }
  let d = sub${tag}(m, ${one(n)});
  var y: ${V};
  if (bitcast<f32>(bitcast<u32>(d[0]) & 0x7fffffffu) < 1e-3) {
    y = ${scalarVec(n, 'mul11(d[0], sub11(1.0, mul11(0.5, d[0])))')};
  } else {
    y = ${scalarVec(n, `logSeed${tag}(m[0])`)};
  }
  let twoThirds = ${twoThirdsLit};
  for (var i = 0; i < ${logIters}; i++) {
    let ey = exp${tag}(y);
    let num = sub${tag}(m, ey);
    if (sign${tag}(num) == 0) { break; }
    let r = div${tag}(num, add${tag}(m, ey));
    let r3 = mul${tag}(mul${tag}(r, r), r);
    y = add${tag}(y, add${tag}(${scalePow2(n, 'r', '1')}, mul${tag}(twoThirds, r3)));
  }
  if (e != 0) {
    let ln2 = ${ln2Lit};
    y = add${tag}(y, mul${tag}(ln2, ${scalarVec(n, 'f32(e)')}));
  }
  return y;
}

fn cosReduced${tag}(r: ${V}) -> ${V} {
  let u = ${scalePow2(n, 'r', `${-cosS}`)};
  let u2 = mul${tag}(u, u);
${cosHorner.join('\n')}
  for (var i = 0; i < ${cosS}; i++) {
    v = sub${tag}(${scalePow2(n, 'v', '2')}, ${scalePow2(n, `mul${tag}(v, v)`, '1')});
  }
  return sub${tag}(${one(n)}, v);
}

fn sinReduced${tag}(r: ${V}) -> ${V} {
  let u = mul${tag}(r, ${invPow3Lit});
  let u2 = mul${tag}(u, u);
${sinHorner.join('\n')}
  let three = ${scalarVec(n, '3.0')};
  for (var i = 0; i < ${sinM}; i++) {
    let s3 = mul${tag}(mul${tag}(s, s), s);
    s = sub${tag}(mul${tag}(three, s), ${scalePow2(n, 's3', '2')});
  }
  return s;
}

fn trigCore${tag}(a: ${V}, wantCos: bool) -> ${V} {
  if (a[0] != a[0] || (bitcast<u32>(a[0]) & 0x7f800000u) == 0x7f800000u) {
    return ${nanVec(n, tag)};
  }
  if (sign${tag}(a) == 0) { return select(${zeros(n)}, ${one(n)}, wantCos); }
  let halfPi = ${halfPiLit};
  let quarterPi = ${quarterPiLit};
  var r = a;
  var qi = 0i;
  if (bitcast<f32>(bitcast<u32>(a[0]) & 0x7fffffffu) < 8388608.0) {
    let q = round(mul11(a[0], 0.6366197723675814));
    qi = i32(q);
    if (q != 0.0) {
      r = sub${tag}(a, mul${tag}(halfPi, ${scalarVec(n, 'q')}));
    }
  } else {
    let qv = div${tag}(a, halfPi);
${largeTrigLines}  }
  for (var adj = 0; adj < 2; adj++) {
    if (cmp${tag}(r, quarterPi) > 0) {
      r = sub${tag}(r, halfPi);
      qi = qi + 1;
    } else if (cmp${tag}(r, neg${tag}(quarterPi)) < 0) {
      r = add${tag}(r, halfPi);
      qi = qi - 1;
    }
  }
  let quad = qi & 3;
  let eff = select(quad, (quad + 1) & 3, wantCos);
  var res: ${V};
  if ((eff & 1) != 0) {
    res = cosReduced${tag}(r);
  } else {
    res = sinReduced${tag}(r);
  }
  if ((eff & 2) != 0) { res = neg${tag}(res); }
  return res;
}

fn sin${tag}(a: ${V}) -> ${V} { return trigCore${tag}(a, false); }
fn cos${tag}(a: ${V}) -> ${V} { return trigCore${tag}(a, true); }

fn pow${tag}(a: ${V}, b: ${V}) -> ${V} {
  if (sign${tag}(b) == 0) { return ${one(n)}; }
  if (a[0] != a[0] || b[0] != b[0]) { return ${nanVec(n, tag)}; }
  if (cmp${tag}(a, ${one(n)}) == 0) { return ${one(n)}; }
  let bAbs = bitcast<f32>(bitcast<u32>(b[0]) & 0x7fffffffu);
  if (b[0] == trunc(b[0]) && bAbs < 16777216.0${zeroLowerLimbs}) {
    let negExp = b[0] < 0.0;
    var k = u32(bAbs);
    var base = a;
    var res = ${one(n)};
    loop {
      if (k == 0u) { break; }
      if ((k & 1u) != 0u) { res = mul${tag}(res, base); }
      k = k >> 1u;
      if (k > 0u) { base = mul${tag}(base, base); }
    }
    if (negExp) { return inv${tag}(res); }
    return res;
  }
  if (sign${tag}(a) == 0) {
    if (sign${tag}(b) < 0) { return ${infVec(n, tag, false)}; }
    return ${zeros(n)};
  }
  if (sign${tag}(a) < 0) { return ${nanVec(n, tag)}; }
  return exp${tag}(mul${tag}(b, log${tag}(a)));
}
`;
}

export function fixedMath(limbs: number): string {
  const n = Number(limbs);
  if (!Number.isInteger(n) || n < 1) {
    throw new Error('fixedMath: limb count must be a positive integer');
  }

  const width = n * 32;
  const fracBits = width + 48;

  const piVal = piBn(fracBits);
  const piExpr = bnToFixedWgsl(piVal, fracBits, n);
  const halfPiExpr = bnToFixedWgsl(piVal >> 1n, fracBits, n);
  const quarterPiExpr = bnToFixedWgsl(piVal >> 2n, fracBits, n);
  const ln2Val = ln2Bn(fracBits);
  const ln2Expr = bnToFixedWgsl(ln2Val, fracBits, n);
  const halfLn2Expr = bnToFixedWgsl(ln2Val >> 1n, fracBits, n);
  const twoThirdsExpr = bnToFixedWgsl(ratioBn(2, 3, fracBits), fracBits, n);

  // Newton-Raphson iterations for 1/sqrt(m): 22 -> 44 -> 88 -> 176 -> ...
  let sqrtIters = 1;
  for (let correct = 22; correct < width + 8; correct *= 2) sqrtIters++;

  // Halving/tripling parameters and series caps for arbitrary limb width.
  const expS = width <= 128 ? 6 : (width <= 512 ? 8 : 10);
  let expMaxK = 2;
  for (let logF = 0; ; expMaxK++) {
    logF += Math.log2(expMaxK);
    if (expMaxK * (expS + 1) + logF >= width + 24) break;
  }

  // Quintic Halley iterations for log: 22 -> 110 -> 550 -> 2750 -> ...
  let logIters = 1;
  for (let correct = 22; correct < width + 8; correct *= 5) logIters++;

  const cosS = width <= 128 ? 5 : (width <= 512 ? 6 : 7);
  let cosMaxK = 1;
  for (let logF = 0; ; cosMaxK++) {
    logF += Math.log2((2 * cosMaxK - 1) * (2 * cosMaxK));
    if (cosMaxK * (2 * cosS) + logF >= width + 24) break;
  }

  const sinM = width <= 128 ? 3 : (width <= 512 ? 4 : 5);
  const sinPow3 = 3 ** sinM;
  let sinMaxK = 1;
  for (let logF = 0; ; sinMaxK++) {
    logF += Math.log2((2 * sinMaxK) * (2 * sinMaxK + 1));
    if (sinMaxK * Math.floor(sinM * 3.1699) + logF >= width + 24) break;
  }

  return /* wgsl */ `
fn fixedCmp(a: Real, b: Real) -> i32 {
  if (a.sign == 0 && b.sign == 0) { return 0; }
  if (a.sign != b.sign) { return select(-1, 1, a.sign > b.sign); }
  let c = fixedCmpAbs(a, b);
  if (a.sign < 0) { return -c; }
  return c;
}

fn neg(a: Real) -> Real {
  var r = a;
  r.sign = -r.sign;
  return r;
}

fn abs(a: Real) -> Real {
  var r = a;
  if (r.sign < 0) { r.sign = 1; }
  return r;
}

fn sign(a: Real) -> i32 { return a.sign; }

fn max(a: Real, b: Real) -> Real {
  if (fixedCmp(a, b) >= 0) { return a; }
  return b;
}

fn min(a: Real, b: Real) -> Real {
  if (fixedCmp(a, b) <= 0) { return a; }
  return b;
}

fn inv(a: Real) -> Real { return fixedInv(a); }

fn fixedFromI32(v: i32) -> Real {
  if (v == 0) { return fixedZero(); }
  var r = fixedZero();
  var mag: u32;
  if (v < 0) {
    r.sign = -1;
    mag = u32(-(v + 1)) + 1u;
  } else {
    r.sign = 1;
    mag = u32(v);
  }
  r.d[${n - 1}u] = mag;
  r.exp = 32;
  fixedNorm(&r);
  return r;
}

fn fixedDivU32(a: Real, k: u32) -> Real {
  if (a.sign == 0 || k == 0u) { return fixedZero(); }
  if (k == 1u) { return a; }
  var q = array<u32, ${n}>();
  var rem = 0u;
  for (var i = ${n - 1}i; i >= 0i; i--) {
    let cur = a.d[u32(i)];
    let vhi = (rem << 16u) | (cur >> 16u);
    let qhi = vhi / k;
    rem = vhi - qhi * k;
    let vlo = (rem << 16u) | (cur & 0xffffu);
    let qlo = vlo / k;
    rem = vlo - qlo * k;
    q[u32(i)] = (qhi << 16u) | qlo;
  }
  let ehi = rem << 16u;
  let eqhi = ehi / k;
  rem = ehi - eqhi * k;
  let elo = rem << 16u;
  let eqlo = elo / k;
  let qExtra = (eqhi << 16u) | eqlo;
  var r = Real(a.sign, a.exp, q);
  let z = countLeadingZeros(r.d[${n - 1}u]);
  if (z > 0u && z < 32u) {
    fixedShlBits(&r.d, z);
    r.d[0u] = r.d[0u] | (qExtra >> (32u - z));
    r.exp -= i32(z);
  } else if (z == 32u) {
    fixedNorm(&r);
  }
  return r;
}

fn fixedPi() -> Real { return ${piExpr}; }
fn fixedHalfPi() -> Real { return ${halfPiExpr}; }
fn fixedQuarterPi() -> Real { return ${quarterPiExpr}; }
fn fixedLn2() -> Real { return ${ln2Expr}; }
fn fixedHalfLn2() -> Real { return ${halfLn2Expr}; }
fn fixedTwoThirds() -> Real { return ${twoThirdsExpr}; }

fn sqrt(a: Real) -> Real {
  if (a.sign <= 0) { return fixedZero(); }
  var e = a.exp;
  var m = a;
  m.exp = 0;
  if ((e & 1) != 0) {
    m.exp = 1;
    e = e - 1;
  }
  var r = fromF32(inverseSqrt(toF32(m)));
  let three = fromF32(3.0);
  for (var i = 0; i < ${sqrtIters}; i++) {
    let mr2 = mul(m, fixedSqr(r));
    r = mul(r, sub(three, mr2));
    if (r.sign != 0) { r.exp -= 1; }
  }
  var res = mul(m, r);
  if (res.sign != 0) { res.exp += e / 2; }
  return res;
}

fn exp(a: Real) -> Real {
  let one = fromF32(1.0);
  if (a.sign == 0) { return one; }
  if (a.exp > 28) {
    if (a.sign < 0) { return fixedZero(); }
    return one;
  }
  let ln2 = fixedLn2();
  let halfLn2 = fixedHalfLn2();
  var k = i32(round(toF32(a) * 1.4426950408889634));
  var r = a;
  if (k != 0) {
    r = sub(a, mul(ln2, fixedFromI32(k)));
  }
  for (var adj = 0; adj < 2; adj++) {
    if (fixedCmp(r, halfLn2) > 0) {
      r = sub(r, ln2);
      k = k + 1;
    } else if (fixedCmp(r, neg(halfLn2)) < 0) {
      r = add(r, ln2);
      k = k - 1;
    }
  }
  var u = r;
  if (u.sign != 0) { u.exp -= ${expS}; }
  var term = u;
  var y = u;
  for (var j = 2u; j <= ${expMaxK}u; j++) {
    term = fixedDivU32(mul(term, u), j);
    y = add(y, term);
    if (term.sign == 0 || term.exp < y.exp - ${width + 4}) { break; }
  }
  for (var i = 0; i < ${expS}; i++) {
    let y2 = fixedSqr(y);
    var twoY = y;
    if (twoY.sign != 0) { twoY.exp += 1; }
    y = add(twoY, y2);
  }
  y = add(y, one);
  if (y.sign != 0) { y.exp += k; }
  return y;
}

fn fixedLogSeed(m: f32) -> f32 {
  let u = (m - 1.0) / (m + 1.0);
  let u2 = u * u;
  var s = 1.0 / 9.0;
  s = s * u2 + 1.0 / 7.0;
  s = s * u2 + 1.0 / 5.0;
  s = s * u2 + 1.0 / 3.0;
  s = s * u2 + 1.0;
  return 2.0 * u * s;
}

fn log(a: Real) -> Real {
  if (a.sign <= 0) { return fixedZero(); }
  let one = fromF32(1.0);
  var e = a.exp;
  var m = a;
  m.exp = 0;
  if (toF32(m) < 0.7071067811865476) {
    m.exp = 1;
    e = e - 1;
  }
  let d = sub(m, one);
  var y: Real;
  if (d.sign == 0) {
    y = fixedZero();
  } else {
    if (d.exp < -10) {
      var d2 = fixedSqr(d);
      if (d2.sign != 0) { d2.exp -= 1; }
      y = sub(d, d2);
    } else {
      y = fromF32(fixedLogSeed(toF32(m)));
    }
    let twoThirds = fixedTwoThirds();
    for (var i = 0; i < ${logIters}; i++) {
      let ey = exp(y);
      let num = sub(m, ey);
      if (num.sign == 0) { break; }
      let r = div(num, add(m, ey));
      var step = r;
      if (step.sign != 0) { step.exp += 1; }
      if (r.sign != 0 && r.exp > -${width}) {
        let r3 = mul(fixedSqr(r), r);
        step = add(step, mul(twoThirds, r3));
      }
      y = add(y, step);
      if (r.sign == 0 || r.exp <= -${width}) { break; }
    }
  }
  if (e != 0) {
    y = add(y, mul(fixedLn2(), fixedFromI32(e)));
  }
  return y;
}

fn fixedCosReduced(r: Real) -> Real {
  let one = fromF32(1.0);
  if (r.sign == 0) { return one; }
  var u = r;
  u.exp -= ${cosS};
  let u2 = fixedSqr(u);
  var term = u2;
  if (term.sign != 0) { term.exp -= 1; }
  var v = term;
  for (var k = 2u; k <= ${cosMaxK}u; k++) {
    term = neg(fixedDivU32(mul(term, u2), (2u * k - 1u) * (2u * k)));
    v = add(v, term);
    if (term.sign == 0 || term.exp < v.exp - ${width + 4}) { break; }
  }
  for (var i = 0; i < ${cosS}; i++) {
    var v4 = v;
    if (v4.sign != 0) { v4.exp += 2; }
    var v2 = fixedSqr(v);
    if (v2.sign != 0) { v2.exp += 1; }
    v = sub(v4, v2);
  }
  return sub(one, v);
}

fn fixedSinReduced(r: Real) -> Real {
  if (r.sign == 0) { return fixedZero(); }
  let u = fixedDivU32(r, ${sinPow3}u);
  let u2 = fixedSqr(u);
  var term = u;
  var s = u;
  for (var k = 1u; k <= ${sinMaxK}u; k++) {
    term = neg(fixedDivU32(mul(term, u2), (2u * k) * (2u * k + 1u)));
    s = add(s, term);
    if (term.sign == 0 || term.exp < s.exp - ${width + 4}) { break; }
  }
  let three = fromF32(3.0);
  for (var i = 0; i < ${sinM}; i++) {
    var s3 = mul(fixedSqr(s), s);
    if (s3.sign != 0) { s3.exp += 2; }
    s = sub(mul(three, s), s3);
  }
  return s;
}

struct FixedRoundedInt {
  val: Real,
  quad: i32,
}

fn fixedRoundToInt(x: Real) -> FixedRoundedInt {
  if (x.sign == 0 || x.exp < 0) { return FixedRoundedInt(fixedZero(), 0); }
  if (x.exp == 0) {
    var one = fromF32(1.0);
    one.sign = x.sign;
    return FixedRoundedInt(one, x.sign & 3);
  }
  if (x.exp >= ${width}) {
    var q = 0i;
    if (x.exp == ${width}) { q = i32(x.d[0u] & 3u); }
    else if (x.exp == ${width + 1}) { q = i32((x.d[0u] & 1u) << 1u); }
    if (x.sign < 0) { q = -q; }
    return FixedRoundedInt(x, q & 3);
  }
  let fracBits = u32(${width} - x.exp);
  let halfIdx = fracBits - 1u;
  let roundUp = ((x.d[halfIdx >> 5u] >> (halfIdx & 31u)) & 1u) == 1u;
  var q = x;
  let limb = fracBits >> 5u;
  let rem = fracBits & 31u;
  for (var i = 0u; i < limb; i++) { q.d[i] = 0u; }
  if (rem > 0u) {
    q.d[limb] = q.d[limb] & (~((1u << rem) - 1u));
  }
  if (roundUp) {
    var cy = 1u << rem;
    var carry = 0u;
    let s0 = q.d[limb] + cy;
    carry = select(0u, 1u, s0 < q.d[limb]);
    q.d[limb] = s0;
    for (var i = limb + 1u; i < ${n}u; i++) {
      if (carry == 0u) { break; }
      let si = q.d[i] + 1u;
      carry = select(0u, 1u, si == 0u);
      q.d[i] = si;
    }
    if (carry != 0u) {
      for (var i = 0u; i < ${n}u; i++) { q.d[i] = 0u; }
      q.d[${n - 1}u] = 0x80000000u;
      q.exp += 1;
    }
  }
  let fb = u32(${width} - q.exp);
  var mod4 = 0u;
  if (fb < ${width}u) {
    let l0 = fb >> 5u;
    let b0 = fb & 31u;
    mod4 = (q.d[l0] >> b0) & 1u;
    if (fb + 1u < ${width}u) {
      let l1 = (fb + 1u) >> 5u;
      let b1 = (fb + 1u) & 31u;
      mod4 = mod4 | (((q.d[l1] >> b1) & 1u) << 1u);
    }
  }
  var qi = i32(mod4);
  if (q.sign < 0) { qi = -qi; }
  return FixedRoundedInt(q, qi & 3);
}

fn fixedTrigCore(a: Real, wantCos: bool) -> Real {
  if (a.sign == 0) {
    if (wantCos) { return fromF32(1.0); }
    return fixedZero();
  }
  let halfPi = fixedHalfPi();
  let quarterPi = fixedQuarterPi();
  var r = a;
  var quad = 0i;
  if (a.exp < 24) {
    var qi = i32(round(toF32(a) * 0.6366197723675814));
    if (qi != 0) {
      r = sub(a, mul(halfPi, fixedFromI32(qi)));
    }
    quad = qi & 3;
  } else {
    let qInfo = fixedRoundToInt(div(a, halfPi));
    r = sub(a, mul(qInfo.val, halfPi));
    quad = qInfo.quad;
  }
  for (var adj = 0; adj < 2; adj++) {
    if (fixedCmp(r, quarterPi) > 0) {
      r = sub(r, halfPi);
      quad = (quad + 1) & 3;
    } else if (fixedCmp(r, neg(quarterPi)) < 0) {
      r = add(r, halfPi);
      quad = (quad - 1) & 3;
    }
  }
  let eff = select(quad, (quad + 1) & 3, wantCos);
  var res: Real;
  if ((eff & 1) != 0) {
    res = fixedCosReduced(r);
  } else {
    res = fixedSinReduced(r);
  }
  if ((eff & 2) != 0) { res = neg(res); }
  return res;
}

fn sin(a: Real) -> Real { return fixedTrigCore(a, false); }
fn cos(a: Real) -> Real { return fixedTrigCore(a, true); }

fn pow(a: Real, b: Real) -> Real {
  let one = fromF32(1.0);
  if (b.sign == 0) { return one; }
  if (fixedCmp(a, one) == 0) { return one; }
  if (b.exp >= 1 && b.exp <= 30) {
    let shift = 32u - u32(b.exp);
    var isInt = (b.d[${n - 1}u] & ((1u << shift) - 1u)) == 0u;
    for (var i = 0u; i < ${n - 1}u; i++) {
      if (b.d[i] != 0u) { isInt = false; }
    }
    if (isInt) {
      var k = b.d[${n - 1}u] >> shift;
      var base = a;
      var res = one;
      loop {
        if (k == 0u) { break; }
        if ((k & 1u) != 0u) { res = mul(res, base); }
        k = k >> 1u;
        if (k > 0u) { base = fixedSqr(base); }
      }
      if (b.sign < 0) { return inv(res); }
      return res;
    }
  }
  if (a.sign <= 0) { return fixedZero(); }
  return exp(mul(b, log(a)));
}
`;
}
