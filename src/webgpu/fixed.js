// Fixed-precision limb arithmetic for WebGPU.
// WGSL has no u64, so each limb is a u32 and a 32x32 product is a 16-bit split.
// exp is a bit exponent: value = sign * S * 2^(exp - N*32),
// S = sum d[i] * 2^(32*i), d[0] least significant.
// Results are shifted so the top bit of d[N-1] is set.

function newtonIters(limbs) {
  const bits = limbs * 32;
  let correct = 24;
  let iters = 0;
  while (correct < bits) {
    correct *= 2;
    iters++;
  }
  return Math.max(1, iters);
}

export function fixedPrelude(limbs) {
  const n = Number(limbs);
  if (!Number.isInteger(n) || n < 1) {
    throw new Error('fixedPrelude: limb count must be a positive integer');
  }
  const n2 = n * 2;
  const width = n * 32;
  const steps = [];
  for (let i = 0; i < newtonIters(n); i++) {
    steps.push('  r = mul(r, sub(two, mul(ay, r)));');
  }

  return /* wgsl */ `
struct Real {
  sign: i32,
  exp: i32,
  d: array<u32, ${n}>,
}

fn fixedZero() -> Real {
  return Real(0, 0, array<u32, ${n}>());
}

fn fixedUmul(u: u32, v: u32) -> vec2u {
  let a = u & 0xffffu;
  let b = u >> 16u;
  let c = v & 0xffffu;
  let d = v >> 16u;
  let ac = a * c;
  let ad = a * d;
  let bc = b * c;
  let bd = b * d;
  let mid = (ac >> 16u) + (ad & 0xffffu) + (bc & 0xffffu);
  let lo = (ac & 0xffffu) | ((mid & 0xffffu) << 16u);
  let hi = bd + (ad >> 16u) + (bc >> 16u) + (mid >> 16u);
  return vec2u(lo, hi);
}

fn fixedAdd3(a: u32, b: u32, c: u32) -> vec2u {
  let s0 = a + b;
  let c0 = select(0u, 1u, s0 < a);
  let s1 = s0 + c;
  let c1 = select(0u, 1u, s1 < s0);
  return vec2u(s1, c0 + c1);
}

fn fixedAddN(rp: ptr<function, array<u32, ${n}>>, vp: ptr<function, array<u32, ${n}>>) -> u32 {
  var cy = 0u;
  for (var i = 0u; i < ${n}u; i++) {
    let ul = (*rp)[i];
    let vl = (*vp)[i];
    let sl = ul + vl;
    let cy1 = select(0u, 1u, sl < ul);
    let rl = sl + cy;
    let cy2 = select(0u, 1u, rl < sl);
    (*rp)[i] = rl;
    cy = cy1 | cy2;
  }
  return cy;
}

fn fixedSubN(rp: ptr<function, array<u32, ${n}>>, vp: ptr<function, array<u32, ${n}>>) -> u32 {
  var cy = 0u;
  for (var i = 0u; i < ${n}u; i++) {
    let ul = (*rp)[i];
    let vl = (*vp)[i];
    let sl = ul - vl;
    let cy1 = select(0u, 1u, sl > ul);
    let rl = sl - cy;
    let cy2 = select(0u, 1u, rl > sl);
    (*rp)[i] = rl;
    cy = cy1 | cy2;
  }
  return cy;
}

fn fixedShrTo(dst: ptr<function, array<u32, ${n}>>, src: ptr<function, array<u32, ${n}>>, bits: u32) {
  for (var i = 0u; i < ${n}u; i++) { (*dst)[i] = 0u; }
  if (bits >= ${width}u) { return; }
  let limb = bits >> 5u;
  let rem = bits & 31u;
  if (rem == 0u) {
    for (var i = 0u; i < ${n}u - limb; i++) {
      (*dst)[i] = (*src)[i + limb];
    }
    return;
  }
  let up = 32u - rem;
  for (var i = 0u; i < ${n}u; i++) {
    let j = i + limb;
    if (j >= ${n}u) { break; }
    var v = (*src)[j] >> rem;
    if (j + 1u < ${n}u) { v = v | ((*src)[j + 1u] << up); }
    (*dst)[i] = v;
  }
}

fn fixedShlBits(dp: ptr<function, array<u32, ${n}>>, k: u32) {
  if (k == 0u) { return; }
  let down = 32u - k;
  var prev = 0u;
  for (var i = 0u; i < ${n}u; i++) {
    let cur = (*dp)[i];
    (*dp)[i] = (cur << k) | prev;
    prev = cur >> down;
  }
}

fn fixedShlLimbs(dp: ptr<function, array<u32, ${n}>>, limbs: u32) {
  if (limbs == 0u) { return; }
  for (var i = ${n - 1}i; i >= 0i; i--) {
    let ui = u32(i);
    if (ui >= limbs) { (*dp)[ui] = (*dp)[ui - limbs]; }
    else { (*dp)[ui] = 0u; }
  }
}

fn fixedNorm(a: ptr<function, Real>) {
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
}

fn fixedCmpAbs(a: Real, b: Real) -> i32 {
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
}

fn fixedAddAbs(a: Real, b: Real) -> Real {
  var hi = a;
  var lo = b;
  if (fixedCmpAbs(a, b) < 0) {
    hi = b;
    lo = a;
  }
  var r = hi;
  let ediff = hi.exp - lo.exp;
  if (ediff >= ${width}i) {
    r.sign = 1;
    return r;
  }
  var shifted = array<u32, ${n}>();
  fixedShrTo(&shifted, &lo.d, u32(ediff));
  let cy = fixedAddN(&r.d, &shifted);
  if (cy != 0u) {
    var nextBit = cy;
    for (var i = ${n - 1}i; i >= 0i; i--) {
      let cur = r.d[u32(i)];
      r.d[u32(i)] = (cur >> 1u) | (nextBit << 31u);
      nextBit = cur & 1u;
    }
    r.exp += 1;
  }
  r.sign = 1;
  fixedNorm(&r);
  return r;
}

fn fixedSubAbs(a: Real, b: Real) -> Real {
  if (fixedCmpAbs(a, b) == 0) { return fixedZero(); }
  var hi = a;
  var lo = b;
  var neg = false;
  if (fixedCmpAbs(a, b) < 0) {
    hi = b;
    lo = a;
    neg = true;
  }
  var r = hi;
  let ediff = hi.exp - lo.exp;
  if (ediff >= ${width}i) {
    r.sign = select(1, -1, neg);
    return r;
  }
  var shifted = array<u32, ${n}>();
  fixedShrTo(&shifted, &lo.d, u32(ediff));
  fixedSubN(&r.d, &shifted);
  r.sign = select(1, -1, neg);
  fixedNorm(&r);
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
${n === 1 ? '' : `  if (z > 0u) {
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
  }`}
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

fn mul(a: Real, b: Real) -> Real {
  if (a.sign == 0 || b.sign == 0) { return fixedZero(); }
  var prod = array<u32, ${n2}>();
  for (var j = 0u; j < ${n}u; j++) {
    let vl = b.d[j];
    if (vl == 0u) { continue; }
    var carry = 0u;
    var carryHi = 0u;
    for (var i = 0u; i < ${n}u; i++) {
      let p = fixedUmul(a.d[i], vl);
      let idx = i + j;
      let part = fixedAdd3(prod[idx], p.x, carry);
      prod[idx] = part.x;
      let py = p.y;
      let s = part.y + py;
      let h = select(0u, 1u, s < py);
      let s2 = s + carryHi;
      let h2 = select(0u, 1u, s2 < s);
      carry = s2;
      carryHi = h + h2;
    }
    var k = ${n}u + j;
    var c = carry;
    var ch = carryHi;
    loop {
      if ((c == 0u && ch == 0u) || k >= ${n2}u) { break; }
      let s = prod[k] + c;
      let hc = select(0u, 1u, s < prod[k]);
      prod[k] = s;
      c = ch + hc;
      ch = 0u;
      k++;
    }
  }
  var top = -1i;
  for (var i = ${n2 - 1}i; i >= 0i; i--) {
    if (prod[u32(i)] != 0u) { top = i; break; }
  }
  if (top < 0i) { return fixedZero(); }
  var r = fixedZero();
  let lowDiscard = top - ${n - 1}i;
  for (var i = 0u; i < ${n}u; i++) {
    let src = i32(i) + lowDiscard;
    if (src >= 0i && src < ${n2}i) { r.d[i] = prod[u32(src)]; }
  }
  r.sign = a.sign * b.sign;
  r.exp = a.exp + b.exp - 32i * (${n2 - 1}i - top);
  fixedNorm(&r);
  return r;
}

fn fixedInv(y: Real) -> Real {
  if (y.sign == 0) { return fixedZero(); }
  var ay = y;
  ay.sign = 1;
  var r = fromF32(1.0 / f32(ay.d[${n - 1}u]));
  r.exp = r.exp + (32 - ay.exp);
  let two = fromF32(2.0);
${steps.join('\n')}
  r.sign = y.sign;
  return r;
}

fn div(a: Real, b: Real) -> Real {
  if (a.sign == 0 || b.sign == 0) { return fixedZero(); }
  return mul(a, fixedInv(b));
}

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
`;
}
