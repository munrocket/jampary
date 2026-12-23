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

const START_DIGITS = 16;
const STEP_DIGITS = 8;
const GUARD_DIGITS = 8;
const FIXED_GUARD_DIGITS = 16;
const C3_OVER_24 = '10939058860032000';
const LINEAR = 545140134;
const LINEAR0 = 13591409;
const TIER_LABEL = {
  f64: 'F64',
  f64x2: 'F64x2',
  f64x3: 'F64x3',
  f64x4: 'F64x4',
  fixed: 'Fixed'
};

const grades = window.JamparyGrades;

let running = false;
let timer = 0;
let startedAt = 0;
let digits = START_DIGITS;
let libraryName = 'Jampary';

function now() {
  return (typeof performance !== 'undefined') ? performance.now() : Date.now();
}

function termCount(digitCount) {
  return Math.ceil(digitCount / 14) + 2;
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

function formatPi(text, digitCount) {
  let s = expandSci(String(text).trim());
  if (s[0] === '+') s = s.slice(1);
  const dot = s.indexOf('.');
  const intPart = (dot === -1 ? s : s.slice(0, dot)).replace(/^0+(?=\d)/, '') || '0';
  let frac = dot === -1 ? '' : s.slice(dot + 1).replace(/[^\d].*$/, '');
  if (frac.length < digitCount) frac += '0'.repeat(digitCount - frac.length);
  return intPart + '.' + frac.slice(0, digitCount);
}

function chudnovsky(ops, digitCount) {
  const terms = termCount(digitCount);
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

function jamparyChudnovsky(digitCount, spec) {
  const Real = Jampary.Real;
  const terms = termCount(digitCount);
  const sum = Real.from('0', spec);
  const m = Real.from('1', spec);
  const l = Real.from(String(LINEAR0), spec);
  const x = Real.from('1', spec);
  const c = Real.from(C3_OVER_24, spec);
  const linear = Real.from(String(LINEAR), spec);
  const term = Real(spec);
  const tmp = Real(spec);
  const num = Real(spec);
  const den = Real(spec);
  for (let k = 0; k < terms; k++) {
    term.copy(m).mul(l).div(x);
    if (k === 0) sum.copy(term);
    else if (k & 1) sum.sub(term);
    else sum.add(term);
    const kk = k + 1;
    num.from(String((6 * kk - 5) * (2 * kk - 1) * (6 * kk - 1)));
    den.from(String(kk * kk * kk));
    tmp.copy(m).mul(num).div(den);
    m.copy(tmp);
    l.add(linear);
    x.mul(c);
  }
  const s = Real.from('10005', spec);
  s.sqrt();
  const scale = Real.from('426880', spec);
  const pi = Real(spec);
  pi.copy(scale).mul(s).div(sum);
  return pi;
}

function jamparyBackendName(sample) {
  if (sample && typeof sample.bn === 'bigint') return 'Fixed';
  if (sample && typeof sample.x3 === 'number') return 'F64x4';
  if (sample && typeof sample.x2 === 'number') return 'F64x3';
  if (sample && typeof sample.hi === 'number') return 'F64x2';
  return 'F64';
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
    toString(v, digits) { return formatPi(v.toFixed(digits + FIXED_GUARD_DIGITS), digits); }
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
    toString(v, digits) { return formatPi(v.toFixed(digits + FIXED_GUARD_DIGITS), digits); }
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
    toString(v, digits) { return formatPi(v.toFixed(digits + FIXED_GUARD_DIGITS), digits); }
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
    toString(v, digits) { return formatPi(v.toFixed(digits + FIXED_GUARD_DIGITS, 'half-even'), digits); }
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
    toString(v, digits) { return formatPi(v.toFixed(digits + FIXED_GUARD_DIGITS), digits); }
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
  { name: 'BigFloat32', unsupported: true }
];

function libraryByName(name) {
  return LIBRARIES.find(lib => lib.name === name) || LIBRARIES[0];
}

function guardForJampary(digitCount) {
  const work = digitCount + GUARD_DIGITS;
  if (work <= 26) return GUARD_DIGITS;
  if (work <= 41) return GUARD_DIGITS;
  if (work <= 56) return GUARD_DIGITS;
  return FIXED_GUARD_DIGITS;
}

function computeStep(digitCount) {
  if (libraryName === 'Jampary') {
    const guard = guardForJampary(digitCount);
    const work = digitCount + guard;
    const spec = work <= 15 ? 16 : work;
    const value = jamparyChudnovsky(work, spec);
    return {
      text: formatPi(value.toString(digitCount + FIXED_GUARD_DIGITS), digitCount),
      work,
      backend: jamparyBackendName(value)
    };
  }

  const lib = libraryByName(libraryName);
  const work = digitCount + FIXED_GUARD_DIGITS;
  if (lib.wasmKey) {
    const raw = runWasmPi(wasmModules[lib.wasmKey], digitCount, FIXED_GUARD_DIGITS);
    return {
      text: formatPi(raw, digitCount),
      work,
      backend: libraryName
    };
  }
  const ops = lib.setup(work);
  const value = chudnovsky(ops, work);
  return {
    text: ops.toString(value, digitCount),
    work,
    backend: libraryName
  };
}

function setStats(digitCount, precision, backend, elapsedMs) {
  document.getElementById('digit-count').textContent = String(digitCount);
  document.getElementById('precision').textContent = String(precision);
  document.getElementById('backend').textContent = backend;
  document.getElementById('elapsed').textContent = (elapsedMs / 1000).toFixed(2) + ' s';
  const speed = elapsedMs > 0 ? (digitCount / (elapsedMs / 1000)) : 0;
  document.getElementById('speed').textContent = speed.toFixed(1);
}

function startDigitsFor(name) {
  const max = grades.maxDigits(name === 'Jampary' ? 'Jampary' : name);
  return Math.min(START_DIGITS, Number.isFinite(max) ? max : START_DIGITS);
}

function step() {
  if (!running) return;
  const max = grades.maxDigits(libraryName === 'Jampary' ? 'Jampary Fixed' : libraryName);
  const useDigits = Number.isFinite(max) ? Math.min(digits, max) : digits;
  const result = computeStep(useDigits);
  document.getElementById('pi-output').textContent = result.text;
  setStats(useDigits, result.work, result.backend, now() - startedAt);
  if (Number.isFinite(max) && useDigits >= max) {
    stop();
    return;
  }
  digits = useDigits + STEP_DIGITS;
  const delay = (libraryName === 'Jampary' && result.backend !== 'Fixed') ? 80 : 0;
  timer = setTimeout(step, delay);
}

function start() {
  if (running) return;
  running = true;
  digits = startDigitsFor(libraryName);
  startedAt = now();
  document.getElementById('start').disabled = true;
  document.getElementById('stop').disabled = false;
  document.getElementById('pi-output').textContent = '';
  setStats(0, 0, '—', 0);
  timer = setTimeout(step, 0);
}

function stop() {
  running = false;
  if (timer) {
    clearTimeout(timer);
    timer = 0;
  }
  document.getElementById('start').disabled = false;
  document.getElementById('stop').disabled = true;
}

function fillLibraries() {
  const select = document.getElementById('library');
  for (const lib of LIBRARIES) {
    const opt = document.createElement('option');
    opt.value = lib.name;
    if (lib.unsupported) {
      opt.textContent = lib.name + ' (n/a)';
      opt.disabled = true;
    } else {
      opt.textContent = lib.name + ' (' + grades.gradeLabel(lib.name === 'Jampary' ? 'Jampary' : lib.name) + ')';
    }
    select.appendChild(opt);
  }
  select.value = 'Jampary';
  select.addEventListener('change', () => {
    stop();
    libraryName = select.value;
  });
}

const startBtn = document.getElementById('start');
startBtn.disabled = true;
startBtn.addEventListener('click', start);
document.getElementById('stop').addEventListener('click', stop);
fillLibraries();
loadAllWasm()
  .then((mods) => {
    wasmModules = mods;
    startBtn.disabled = false;
  })
  .catch((err) => {
    document.getElementById('pi-output').textContent = 'Failed to load WASM: ' + (err && err.message ? err.message : err);
  });
