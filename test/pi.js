import { BigDecimal, BigFloat } from 'https://unpkg.com/@yaffle/bigdecimal/BigDecimal.js';
import addMath from 'https://unpkg.com/@yaffle/bigdecimal/BigDecimalMath.js';
import { Big as BigDecimalJs, MC } from 'https://cdn.jsdelivr.net/npm/bigdecimal.js/lib/bigdecimal.mjs';
import {
  setDefaultPrecision as naviarySetPrecision,
  fromBigInt as naviaryFromBigInt,
  add as naviaryAdd,
  subtract as naviarySub,
  multiply as naviaryMul,
  divide as naviaryDiv,
  sqrt as naviarySqrt,
  toApproximateString as naviaryToString
} from 'https://cdn.jsdelivr.net/npm/@naviary/bigdecimal/dist/index.js';
import { FixedPoint } from 'https://cdn.jsdelivr.net/npm/fixed-point@0.8.0/build/fixed-point.js';
import { loadAllWasm, runWasmPi } from './scripts/wasm-loader.js';

addMath(BigDecimal, 10);
addMath(BigFloat, 2);

let wasmModules = null;

const GUARD_DIGITS = 16;
const C3_OVER_24 = '10939058860032000';
const LINEAR = 545140134;
const LINEAR0 = 13591409;

function now() {
  return (typeof performance !== 'undefined') ? performance.now() : Date.now();
}

function termCount(digits) {
  return Math.ceil(digits / 14) + 2;
}

function expandSci(s) {
  const m = /^([+-]?)(\d+)(?:\.(\d*))?[eE]([+-]?\d+)$/.exec(s);
  if (!m) return s;
  const sign = m[1] === '-' ? '-' : '';
  const raw = m[2] + (m[3] || '');
  const pos = m[2].length + parseInt(m[4], 10);
  if (pos <= 0) return sign + '0.' + '0'.repeat(-pos) + raw;
  if (pos >= raw.length) return sign + raw + '0'.repeat(pos - raw.length);
  return sign + raw.slice(0, pos) + '.' + raw.slice(pos);
}

function formatPi(text, digits) {
  let s = expandSci(String(text).trim());
  if (s[0] === '+') s = s.slice(1);
  const neg = s[0] === '-';
  if (neg) s = s.slice(1);
  const dot = s.indexOf('.');
  const intPart = (dot === -1 ? s : s.slice(0, dot)).replace(/^0+(?=\d)/, '') || '0';
  let frac = dot === -1 ? '' : s.slice(dot + 1).replace(/[^\d].*$/, '');
  if (frac.length < digits) frac += '0'.repeat(digits - frac.length);
  return (neg ? '-' : '') + intPart + '.' + frac.slice(0, digits);
}

function digitsMatch(got, ref, digits) {
  const a = formatPi(got, digits);
  const b = formatPi(ref, digits);
  return a === b;
}

function isqrt(n) {
  if (n < 0n) throw new RangeError('isqrt: negative');
  if (n < 2n) return n;
  let x = n;
  let y = (x + 1n) >> 1n;
  while (y < x) {
    x = y;
    y = (x + n / x) >> 1n;
  }
  return x;
}

/** Independent BigInt Chudnovsky reference used only for the correctness check. */
function referencePi(digits) {
  const work = digits + GUARD_DIGITS;
  const scale = 10n ** BigInt(work);
  const terms = termCount(digits);
  let sum = 0n;
  let m = scale;
  let l = BigInt(LINEAR0);
  let x = 1n;
  const c = BigInt(C3_OVER_24);
  for (let k = 0; k < terms; k++) {
    const term = (m * l) / x;
    sum += (k & 1) ? -term : term;
    const kk = BigInt(k + 1);
    const num = (6n * kk - 5n) * (2n * kk - 1n) * (6n * kk - 1n);
    m = (m * num) / (kk * kk * kk);
    l += BigInt(LINEAR);
    x *= c;
  }
  const sqrtScaled = isqrt(10005n * scale * scale);
  const piScaled = (426880n * sqrtScaled * scale) / sum;
  const raw = piScaled.toString();
  const intPart = raw.slice(0, raw.length - work) || '0';
  const frac = raw.slice(raw.length - work).padStart(work, '0');
  return formatPi(intPart + '.' + frac, digits);
}

function chudnovsky(ops, digits) {
  const terms = termCount(digits);
  let sum = ops.from(0);
  let m = ops.from(1);
  let l = ops.from(LINEAR0);
  let x = ops.from(1);
  const c = ops.from(C3_OVER_24);
  for (let k = 0; k < terms; k++) {
    const term = ops.div(ops.mul(m, l), x);
    sum = (k === 0) ? term : ((k & 1) ? ops.sub(sum, term) : ops.add(sum, term));
    const kk = k + 1;
    const num = String((6 * kk - 5) * (2 * kk - 1) * (6 * kk - 1));
    const den = String(kk * kk * kk);
    m = ops.div(ops.mul(m, ops.from(num)), ops.from(den));
    l = ops.add(l, ops.from(LINEAR));
    x = ops.mul(x, c);
  }
  return ops.div(ops.mul(ops.from(426880), ops.sqrt(ops.from(10005))), sum);
}

function jamparyBackendName(sample) {
  if (sample && typeof sample.bn === 'bigint') return 'Fixed';
  if (sample && typeof sample.x3 === 'number') return 'F64x4';
  if (sample && typeof sample.x2 === 'number') return 'F64x3';
  if (sample && typeof sample.hi === 'number') return 'F64x2';
  return 'F64';
}

function jamparyChudnovsky(digits, work) {
  const Real = Jampary.Real;
  const spec = work;
  const terms = termCount(digits);
  const sum = Real(spec);
  const m = Real.from(1, spec);
  const l = Real.from(LINEAR0, spec);
  const x = Real.from(1, spec);
  const c = Real.from(C3_OVER_24, spec);
  const term = Real(spec);
  const numR = Real(spec);
  const denR = Real(spec);
  for (let k = 0; k < terms; k++) {
    term.copy(m).mul(l).div(x);
    if (k === 0) sum.copy(term);
    else if (k & 1) sum.sub(term);
    else sum.add(term);
    const kk = k + 1;
    const n1 = 6 * kk - 5;
    const n2 = 2 * kk - 1;
    const n3 = 6 * kk - 1;
    const den = kk * kk * kk;
    if (Number.isSafeInteger(n1) && Number.isSafeInteger(den) && n1 * n2 <= Number.MAX_SAFE_INTEGER / n3) {
      m.mulNumber(n1 * n2 * n3).divNumber(den);
    } else {
      numR.from((BigInt(n1) * BigInt(n2) * BigInt(n3)).toString());
      denR.from((BigInt(kk) * BigInt(kk) * BigInt(kk)).toString());
      m.mul(numR).div(denR);
    }
    l.addNumber(LINEAR);
    x.mul(c);
  }
  const s = Real.from(10005, spec);
  s.sqrt();
  const scale = Real.from(426880, spec);
  const pi = Real(spec);
  pi.copy(scale).mul(s).div(sum);
  return { value: pi, spec };
}

function decimalOps(work) {
  Decimal.set({ precision: work, rounding: Decimal.ROUND_HALF_EVEN });
  return {
    from(v) { return new Decimal(String(v)); },
    add(a, b) { return a.plus(b); },
    sub(a, b) { return a.minus(b); },
    mul(a, b) { return a.times(b); },
    div(a, b) { return a.div(b); },
    sqrt(a) { return a.sqrt(); },
    toString(v, digits) { return formatPi(v.toFixed(digits + GUARD_DIGITS), digits); }
  };
}

function bigNumberOps(work) {
  BigNumber.set({ DECIMAL_PLACES: work, ROUNDING_MODE: BigNumber.ROUND_HALF_EVEN });
  return {
    from(v) { return new BigNumber(String(v)); },
    add(a, b) { return a.plus(b); },
    sub(a, b) { return a.minus(b); },
    mul(a, b) { return a.times(b); },
    div(a, b) { return a.div(b); },
    sqrt(a) { return a.sqrt(); },
    toString(v, digits) { return formatPi(v.toFixed(digits + GUARD_DIGITS), digits); }
  };
}

function bigJsOps(work) {
  Big.DP = work;
  Big.RM = Big.roundHalfEven;
  return {
    from(v) { return new Big(String(v)); },
    add(a, b) { return a.plus(b); },
    sub(a, b) { return a.minus(b); },
    mul(a, b) { return a.times(b); },
    div(a, b) { return a.div(b); },
    sqrt(a) { return a.sqrt(); },
    toString(v, digits) { return formatPi(v.toFixed(digits + GUARD_DIGITS), digits); }
  };
}

function yaffleOps(work) {
  const bits = Math.ceil(work * Math.LOG2E * Math.LN10) + 16;
  const rounding = { maximumSignificantDigits: bits, roundingMode: 'half-even' };
  return {
    from(v) { return BigFloat(BigInt(String(v))); },
    add(a, b) { return BigFloat.add(a, b, rounding); },
    sub(a, b) { return BigFloat.subtract(a, b, rounding); },
    mul(a, b) { return BigFloat.multiply(a, b, rounding); },
    div(a, b) { return BigFloat.divide(a, b, rounding); },
    sqrt(a) { return BigFloat.sqrt(a, rounding); },
    toString(v, digits) { return formatPi(v.toFixed(digits + GUARD_DIGITS, 'half-even'), digits); }
  };
}

function bigDecimalJsOps(work) {
  const mc = MC(work);
  return {
    from(v) { return BigDecimalJs(String(v)); },
    add(a, b) { return a.add(b); },
    sub(a, b) { return a.subtract(b); },
    mul(a, b) { return a.multiply(b); },
    div(a, b) { return a.divideWithMathContext(b, mc); },
    sqrt(a) { return a.sqrt(mc); },
    toString(v, digits) { return formatPi(v.toFixed(digits + GUARD_DIGITS), digits); }
  };
}

function naviaryOps(work) {
  const bits = Math.ceil(work * Math.LOG2E * Math.LN10) + 8;
  naviarySetPrecision(bits);
  return {
    from(v) { return naviaryFromBigInt(BigInt(String(v)), bits); },
    add(a, b) { return naviaryAdd(a, b); },
    sub(a, b) { return naviarySub(a, b); },
    mul(a, b) { return naviaryMul(a, b); },
    div(a, b) { return naviaryDiv(a, b, bits); },
    sqrt(a) { return naviarySqrt(a, bits); },
    toString(v, digits) { return formatPi(naviaryToString(v), digits); }
  };
}

function fixedPointSqrt(x) {
  const two = new FixedPoint('2');
  const asNumber = Number(x.toString());
  let guess = new FixedPoint(Number.isFinite(asNumber) && asNumber > 0 ? String(Math.sqrt(asNumber)) : '1');
  for (let i = 0; i < 32; i++) {
    const next = guess.add(x.div(guess)).div(two);
    if (next.toString() === guess.toString()) return next;
    guess = next;
  }
  return guess;
}

function fixedPointOps(work) {
  FixedPoint.setPrecision(work);
  FixedPoint.setRounding('even');
  return {
    from(v) { return new FixedPoint(String(v)); },
    add(a, b) { return a.add(b); },
    sub(a, b) { return a.sub(b); },
    mul(a, b) { return a.mul(b); },
    div(a, b) { return a.div(b); },
    sqrt(a) { return fixedPointSqrt(a); },
    toString(v, digits) { return formatPi(v.toFixed(), digits); }
  };
}

const LIBRARIES = [
  { name: 'Jampary', setup: null },
  { name: 'NaviaryBigDecimal', setup: naviaryOps },
  { name: 'FixedPoint', setup: fixedPointOps },
  { name: 'GmpWasm', wasmKey: 'mpfr' },
  { name: 'LibbfWasm', wasmKey: 'libbf' },
  { name: 'BigNumberJs', setup: bigNumberOps },
  { name: 'YaffleBigDecimal', setup: yaffleOps },
  { name: 'SrknzlBigDecimal', setup: bigDecimalJsOps },
  { name: 'DecimalJs', setup: decimalOps },
  { name: 'DashuWasm', wasmKey: 'dashu' },
  { name: 'BigJs', setup: bigJsOps },
  { name: 'BigFloat32', unsupported: 'no div/sqrt' }
];

function yieldFrame() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

async function computeAll(digits) {
  const work = digits + GUARD_DIGITS;
  const status = document.getElementById('status');
  const output = document.getElementById('pi-output');
  const table = document.getElementById('results');
  const tbody = table.querySelector('tbody');
  tbody.innerHTML = '';
  table.hidden = false;
  output.textContent = '';

  status.textContent = 'Computing independent BigInt reference...';
  await yieldFrame();
  const reference = referencePi(digits);
  output.textContent = reference;

  let firstOk = null;
  const grades = window.JamparyGrades;
  for (const lib of LIBRARIES) {
    const row = document.createElement('tr');
    const nameCell = document.createElement('td');
    const gradeCell = document.createElement('td');
    const timeCell = document.createElement('td');
    const checkCell = document.createElement('td');
    const prefixCell = document.createElement('td');
    nameCell.textContent = lib.name;
    gradeCell.textContent = grades.gradeLabel(lib.name);
    if (lib.unsupported) {
      timeCell.textContent = '-';
      checkCell.textContent = 'n/a';
      prefixCell.textContent = lib.unsupported;
      row.appendChild(nameCell);
      row.appendChild(gradeCell);
      row.appendChild(timeCell);
      row.appendChild(checkCell);
      row.appendChild(prefixCell);
      tbody.appendChild(row);
      continue;
    }
    if (!grades.supports(lib.name, digits)) {
      timeCell.textContent = '-';
      checkCell.textContent = '-';
      prefixCell.textContent = '-';
      row.appendChild(nameCell);
      row.appendChild(gradeCell);
      row.appendChild(timeCell);
      row.appendChild(checkCell);
      row.appendChild(prefixCell);
      tbody.appendChild(row);
      continue;
    }
    status.textContent = 'Computing with ' + lib.name + '...';
    await yieldFrame();
    try {
      let elapsed;
      let text;
      if (lib.wasmKey) {
        const t0 = now();
        const raw = runWasmPi(wasmModules[lib.wasmKey], digits, GUARD_DIGITS);
        elapsed = now() - t0;
        text = formatPi(raw, digits);
      } else {
        if (lib.name === 'Jampary') {
          const t0 = now();
          const got = jamparyChudnovsky(digits, work);
          elapsed = now() - t0;
          nameCell.textContent = 'Jampary (' + jamparyBackendName(got.value) + ')';
          text = formatPi(got.value.toString(digits + GUARD_DIGITS), digits);
        } else {
          const ops = lib.setup(work, digits);
          const t0 = now();
          const value = chudnovsky(ops, digits);
          elapsed = now() - t0;
          text = ops.toString(value, digits);
        }
      }
      const ok = digitsMatch(text, reference, digits);
      timeCell.textContent = elapsed.toFixed(2) + ' ms';
      checkCell.textContent = ok ? 'pass' : 'fail';
      checkCell.className = ok ? 'ok' : 'bad';
      prefixCell.textContent = text.slice(0, 42);
      if (ok && firstOk == null) firstOk = text;
      if (!ok) output.textContent = reference;
    } catch (err) {
      timeCell.textContent = '—';
      checkCell.textContent = 'error';
      checkCell.className = 'bad';
      prefixCell.textContent = err && err.message ? err.message : String(err);
    }
    row.appendChild(nameCell);
    row.appendChild(gradeCell);
    row.appendChild(timeCell);
    row.appendChild(checkCell);
    row.appendChild(prefixCell);
    tbody.appendChild(row);
  }

  if (firstOk) output.textContent = firstOk;
  status.textContent = 'Finished ' + digits + ' decimal digits.';
}

function readDigits() {
  const input = document.getElementById('digits');
  const n = Math.floor(Number(input.value));
  if (!Number.isFinite(n)) return 100;
  return Math.max(10, Math.min(30000, n));
}

window.addEventListener('DOMContentLoaded', async () => {
  const title = document.getElementById('title');
  const button = document.getElementById('compute');
  const input = document.getElementById('digits');
  title.textContent = 'Loading WASM modules...';
  try {
    wasmModules = await loadAllWasm();
  } catch (err) {
    title.textContent = 'Failed to load WASM: ' + (err && err.message ? err.message : err);
    return;
  }
  title.textContent = 'Pi calculator';
  button.disabled = false;

  async function run() {
    const digits = readDigits();
    input.value = String(digits);
    button.disabled = true;
    try {
      await computeAll(digits);
    } finally {
      button.disabled = false;
    }
  }

  button.addEventListener('click', run);
  input.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter') run();
  });
});
