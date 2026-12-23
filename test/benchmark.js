import { BigDecimal as YaffleBigDecimal } from 'https://unpkg.com/@yaffle/bigdecimal';
import { Big as BigDecimalJs, MC } from 'https://cdn.jsdelivr.net/npm/bigdecimal.js/lib/bigdecimal.mjs';
import {
  setDefaultPrecision as naviarySetPrecision,
  fromBigInt as naviaryFromBigInt,
  add as naviaryAdd,
  subtract as naviarySub,
  multiply as naviaryMul,
  divide as naviaryDiv,
  exp as naviaryExp,
  ln as naviaryLn,
  toNumber as naviaryToNumber,
  toApproximateString as naviaryToApproximateString
} from 'https://cdn.jsdelivr.net/npm/@naviary/bigdecimal/dist/index.js';
import { FixedPoint } from 'https://cdn.jsdelivr.net/npm/fixed-point@0.8.0/build/fixed-point.js';
let DECIMAL_PLACES = 26;
let PRECISION_BITS = Math.ceil(DECIMAL_PLACES * Math.LOG2E * Math.LN10);
const POOL_SIZE = 64;
const POOL_MASK = POOL_SIZE - 1;
const PAIR_OFFSET = 17;
const BENCH_STRIDE = 1024;
const TARGET_MS = 250;
const PROBE_MS = 20;
const ALL_OPS = [
  { key: 'add', label: 'add (+)', chartId: 'chart-add', wasmId: 0 },
  { key: 'sub', label: 'sub (-)', chartId: 'chart-sub', wasmId: 1 },
  { key: 'mul', label: 'mul (*)', chartId: 'chart-mul', wasmId: 2 },
  { key: 'div', label: 'div (/)', chartId: 'chart-div', wasmId: 3 },
  { key: 'parse', label: 'str->arb', chartId: 'chart-parse', wasmId: 4 },
  { key: 'format', label: 'arb->str', chartId: 'chart-format', wasmId: 5 },
  { key: 'sin', label: 'sin', chartId: 'chart-sin', wasmId: 6 },
  { key: 'cos', label: 'cos', chartId: 'chart-cos', wasmId: 7 },
  { key: 'exp', label: 'exp', chartId: 'chart-exp', wasmId: 8 },
  { key: 'log', label: 'log', chartId: 'chart-log', wasmId: 9 },
  { key: 'pow', label: 'pow', chartId: 'chart-pow', wasmId: 10 }
];
const OPS_KEYS = ['add', 'sub', 'mul', 'div'];
const ARITH_ONLY = new URLSearchParams(location.search).get('ops') === 'arith';
const OPS = ARITH_ONLY ? ALL_OPS.filter(op => OPS_KEYS.indexOf(op.key) !== -1) : ALL_OPS;
const MATH_KEYS = ['sin', 'cos', 'exp', 'log', 'pow'];

let bigDecimalMc = MC(DECIMAL_PLACES);
let yaffleRounding = {
  maximumSignificantDigits: DECIMAL_PLACES,
  roundingMode: 'down'
};

function applyPrecision(digits) {
  DECIMAL_PLACES = digits;
  PRECISION_BITS = Math.ceil(DECIMAL_PLACES * Math.LOG2E * Math.LN10);
  bigDecimalMc = MC(DECIMAL_PLACES);
  yaffleRounding = {
    maximumSignificantDigits: DECIMAL_PLACES,
    roundingMode: 'down'
  };
}

let benchSink = null;

function makeDeterministicStrings(count, digits) {
  let state = 0x9e3779b9;
  function nextU32() {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return (t ^ (t >>> 14)) >>> 0;
  }
  const strings = [];
  for (let i = 0; i < count; i++) {
    const sign = (i & 1) ? '-' : '';
    const intDigits = (i % 3) + 1; // 1..3 integer digits => magnitudes in [1, 1000) or [0.01, 1)
    let raw = String(1 + (nextU32() % 9));
    for (let d = 1; d < digits - 1; d++) {
      raw += String(nextU32() % 10);
    }
    raw += String(1 + (nextU32() % 9)); // non-zero trailing digit

    if (i % 4 === 0) {
      const zeros = (i >> 2) % 3; // 0.xxx, 0.0xxx, 0.00xxx
      strings.push(sign + '0.' + '0'.repeat(zeros) + raw);
    } else {
      strings.push(sign + raw.slice(0, intDigits) + '.' + raw.slice(intDigits));
    }
  }
  return strings;
}

// exp/log need a safe domain: |x| < 1 for exp, x > 0 for log.
function makeDomainStrings(count, digits, domain) {
  let state = domain === 'exp' ? 0x85ebca6b : 0xc2b2ae35;
  function nextU32() {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return (t ^ (t >>> 14)) >>> 0;
  }
  const strings = [];
  for (let i = 0; i < count; i++) {
    let raw = String(1 + (nextU32() % 9));
    for (let d = 1; d < digits - 1; d++) {
      raw += String(nextU32() % 10);
    }
    raw += String(1 + (nextU32() % 9));
    if (domain === 'exp') {
      const sign = (i & 1) ? '-' : '';
      strings.push(sign + '0.' + raw);
    } else {
      strings.push(String(1 + (i % 9)) + '.' + raw);
    }
  }
  return strings;
}

function wasmPoolKey(op) {
  if (op.key === 'exp') return 'exp';
  if (op.key === 'log' || op.key === 'pow') return 'log';
  return 'main';
}

function wasmStringsForOp(op, sets) {
  return sets[wasmPoolKey(op)];
}

function missingOpResult(op) {
  return MATH_KEYS.indexOf(op.key) !== -1 ? '-' : null;
}

function wasiImports(getMemory) {
  const view = () => new DataView(getMemory().buffer);
  const bytes = () => new Uint8Array(getMemory().buffer);
  return {
    args_sizes_get(argc, argvBufSize) {
      view().setUint32(argc, 0, true);
      view().setUint32(argvBufSize, 0, true);
      return 0;
    },
    args_get() { return 0; },
    environ_sizes_get(count, bufSize) {
      view().setUint32(count, 0, true);
      view().setUint32(bufSize, 0, true);
      return 0;
    },
    environ_get() { return 0; },
    clock_res_get(id, resOut) {
      view().setBigUint64(resOut, 1000000n, true);
      return 0;
    },
    clock_time_get(id, precision, timeOut) {
      view().setBigUint64(timeOut, BigInt(Date.now()) * 1000000n, true);
      return 0;
    },
    fd_close() { return 0; },
    fd_fdstat_get(fd, stat) {
      bytes().fill(0, stat, stat + 24);
      return 0;
    },
    fd_prestat_get() { return 8; },
    fd_prestat_dir_name() { return 8; },
    fd_read(fd, iovs, iovsLen, nread) {
      view().setUint32(nread, 0, true);
      return 0;
    },
    fd_seek(fd, offset, whence, newOffset) {
      view().setBigUint64(newOffset, 0n, true);
      return 0;
    },
    fd_write(fd, iovs, iovsLen, nwritten) {
      const dv = view();
      let written = 0;
      for (let i = 0; i < iovsLen; i++) {
        written += dv.getUint32(iovs + i * 8 + 4, true);
      }
      dv.setUint32(nwritten, written, true);
      return 0;
    },
    proc_exit(code) { throw new Error('WASI proc_exit ' + code); },
    random_get(buf, len) {
      const mem = bytes();
      for (let i = 0; i < len; i++) mem[buf + i] = (Math.random() * 256) | 0;
      return 0;
    },
    sched_yield() { return 0; }
  };
}

async function loadWasm(file, { wasi = true } = {}) {
  const res = await fetch(new URL('./wasm/' + file, import.meta.url));
  const bytes = await res.arrayBuffer();
  let memory;
  const imports = wasi ? { wasi_snapshot_preview1: wasiImports(() => memory) } : {};
  const { instance } = await WebAssembly.instantiate(bytes, imports);
  memory = instance.exports.memory;
  if (instance.exports._initialize) instance.exports._initialize();
  return instance.exports;
}

function initWasmBench(exports, strings) {
  const ptr = exports.str_buf();
  const mem = new Uint8Array(exports.memory.buffer);
  const enc = new TextEncoder();
  for (let i = 0; i < strings.length; i++) {
    const bytes = enc.encode(strings[i]);
    if (bytes.length + 1 > BENCH_STRIDE) {
      throw new Error('Benchmark string exceeds WASM stride: ' + bytes.length);
    }
    const offset = ptr + i * BENCH_STRIDE;
    mem.set(bytes, offset);
    mem[offset + bytes.length] = 0;
  }
  exports.bench_init(strings.length, DECIMAL_PLACES);
}

function parseNaviaryFromDecimalString(str) {
  const bits = PRECISION_BITS;
  const neg = str[0] === '-';
  const clean = neg || str[0] === '+' ? str.slice(1) : str;
  const dot = clean.indexOf('.');
  if (dot === -1) {
    return naviaryFromBigInt(BigInt(str), bits);
  }
  const fracLen = clean.length - dot - 1;
  const intDigits = clean.slice(0, dot) + clean.slice(dot + 1);
  const num = BigInt((neg ? '-' : '') + intDigits);
  const den = 10n ** BigInt(fracLen);
  return naviaryDiv(naviaryFromBigInt(num, bits), naviaryFromBigInt(den, bits), bits);
}

function nsPerOp(elapsedMs, ops) {
  return (elapsedMs * 1e6) / Math.max(1, ops);
}

function measureBatch(runBatch) {
  // warm up
  runBatch(64);
  // measure
  const start = performance.now();
  const deadline = start + TARGET_MS;

  let t0 = performance.now();
  runBatch(1);
  let lastMs = performance.now() - t0;
  if (lastMs >= TARGET_MS) return nsPerOp(lastMs, 1);

  let warmElapsed = lastMs;
  while (performance.now() < deadline && warmElapsed < PROBE_MS) {
    const batch = lastMs >= 1 ? 1 : Math.max(1, Math.min(64, Math.round(PROBE_MS / Math.max(lastMs, 1e-6))));
    t0 = performance.now();
    runBatch(batch);
    const dt = performance.now() - t0;
    lastMs = dt / batch;
    warmElapsed = performance.now() - start;
    if (dt >= TARGET_MS) return nsPerOp(dt, batch);
  }

  let batch = Math.max(1, Math.min(1 << 24, Math.round(PROBE_MS / Math.max(lastMs, 1e-6))));
  let totalOps = 0;
  let elapsed = 0;
  const measureStart = performance.now();
  do {
    if (performance.now() >= deadline && totalOps > 0) break;
    t0 = performance.now();
    runBatch(batch);
    const dt = performance.now() - t0;
    totalOps += batch;
    elapsed = performance.now() - measureStart;
    if (dt >= TARGET_MS) break;
  } while (elapsed < TARGET_MS && performance.now() < deadline);

  return nsPerOp(elapsed, totalOps);
}

function makeJsPoolRunner(pool, fn) {
  return (iters) => {
    let last;
    for (let k = 0; k < iters; k++) {
      last = fn(pool[k & POOL_MASK], pool[(k + PAIR_OFFSET) & POOL_MASK]);
    }
    benchSink = last;
    return last;
  };
}

function makeJsParseRunner(strings, parseFn) {
  return (iters) => {
    let last;
    for (let k = 0; k < iters; k++) {
      last = parseFn(strings[k & POOL_MASK]);
    }
    benchSink = last;
    return last;
  };
}

function makeJsFormatRunner(pool, formatFn) {
  return (iters) => {
    let last;
    for (let k = 0; k < iters; k++) {
      last = formatFn(pool[k & POOL_MASK]);
    }
    benchSink = last;
    return last;
  };
}

function makeJsUnaryRunner(pool, fn) {
  return (iters) => {
    let last;
    for (let k = 0; k < iters; k++) {
      last = fn(pool[k & POOL_MASK]);
    }
    benchSink = last;
    return last;
  };
}

function makeWasmAdapter(name, exports, sets) {
  let loadedKey = null;
  function ensurePool(op) {
    const key = wasmPoolKey(op);
    if (loadedKey === key) return;
    initWasmBench(exports, wasmStringsForOp(op, sets));
    loadedKey = key;
  }
  return {
    name,
    check(op) {
      ensurePool(op);
      return exports.bench_op(op.wasmId, 1);
    },
    run(op) {
      ensurePool(op);
      const id = op.wasmId;
      return measureBatch((iters) => {
        benchSink = exports.bench_op(id, iters);
      });
    }
  };
}

function buildLibraries(strings, wasm, expStrings, logStrings) {
  const libs = [];

  // 1. Jampary
  {
    const Real = Jampary.Real;
    const spec = DECIMAL_PLACES;
    const pool = strings.map(s => Real.from(s, spec));
    const expPool = expStrings.map(s => Real.from(s, spec));
    const logPool = logStrings.map(s => Real.from(s, spec));
    const out = Real(spec);
    const parsed = Real(spec);
    libs.push({
      name: 'Jampary',
      pool,
      ops: {
        add: makeJsPoolRunner(pool, (a, b) => out.copy(a).add(b)),
        sub: makeJsPoolRunner(pool, (a, b) => out.copy(a).sub(b)),
        mul: makeJsPoolRunner(pool, (a, b) => out.copy(a).mul(b)),
        div: makeJsPoolRunner(pool, (a, b) => out.copy(a).div(b)),
        parse: makeJsParseRunner(strings, s => parsed.from(s)),
        format: makeJsFormatRunner(pool, v => v.toString(DECIMAL_PLACES)),
        sin: makeJsUnaryRunner(pool, a => JamparyMath.sin(a, out)),
        cos: makeJsUnaryRunner(pool, a => JamparyMath.cos(a, out)),
        exp: makeJsUnaryRunner(expPool, a => JamparyMath.exp(a, out)),
        log: makeJsUnaryRunner(logPool, a => JamparyMath.log(a, out)),
        pow: makeJsPoolRunner(logPool, (a, b) => JamparyMath.pow(a, b, out))
      },
      toNumber: v => v.toNumber()
    });
  }

  // 5. DecimalJs
  {
    const pool = strings.map(s => new Decimal(s));
    const expPool = expStrings.map(s => new Decimal(s));
    const logPool = logStrings.map(s => new Decimal(s));
    libs.push({
      name: 'DecimalJs',
      pool,
      ops: {
        add: makeJsPoolRunner(pool, (a, b) => a.add(b)),
        sub: makeJsPoolRunner(pool, (a, b) => a.sub(b)),
        mul: makeJsPoolRunner(pool, (a, b) => a.mul(b)),
        div: makeJsPoolRunner(pool, (a, b) => a.div(b)),
        parse: makeJsParseRunner(strings, s => new Decimal(s)),
        format: makeJsFormatRunner(pool, v => v.toFixed(DECIMAL_PLACES)),
        sin: makeJsUnaryRunner(pool, a => a.sin()),
        cos: makeJsUnaryRunner(pool, a => a.cos()),
        exp: makeJsUnaryRunner(expPool, a => a.exp()),
        log: makeJsUnaryRunner(logPool, a => a.ln()),
        pow: makeJsPoolRunner(logPool, (a, b) => a.pow(b))
      },
      toNumber: v => v.toNumber()
    });
  }

  // 6. BigNumberJs
  {
    const pool = strings.map(s => new BigNumber(s));
    libs.push({
      name: 'BigNumberJs',
      pool,
      ops: {
        add: makeJsPoolRunner(pool, (a, b) => a.plus(b)),
        sub: makeJsPoolRunner(pool, (a, b) => a.minus(b)),
        mul: makeJsPoolRunner(pool, (a, b) => a.times(b).dp(DECIMAL_PLACES)),
        div: makeJsPoolRunner(pool, (a, b) => a.div(b).dp(DECIMAL_PLACES)),
        parse: makeJsParseRunner(strings, s => new BigNumber(s)),
        format: makeJsFormatRunner(pool, v => v.toFixed(DECIMAL_PLACES))
      },
      toNumber: v => v.toNumber()
    });
  }

  // 7. BigJs
  {
    const pool = strings.map(s => new Big(s));
    libs.push({
      name: 'BigJs',
      pool,
      ops: {
        add: makeJsPoolRunner(pool, (a, b) => a.add(b)),
        sub: makeJsPoolRunner(pool, (a, b) => a.sub(b)),
        mul: makeJsPoolRunner(pool, (a, b) => a.mul(b).round(DECIMAL_PLACES)),
        div: makeJsPoolRunner(pool, (a, b) => a.div(b).round(DECIMAL_PLACES)),
        parse: makeJsParseRunner(strings, s => new Big(s)),
        format: makeJsFormatRunner(pool, v => v.toFixed(DECIMAL_PLACES))
      },
      toNumber: v => v.toNumber()
    });
  }

  // 8. BigFloat32 (no div method in bigfloat)
  {
    const BF = bigfloat.BigFloat32;
    const pool = strings.map(s => new BF(s));
    libs.push({
      name: 'BigFloat32',
      pool,
      ops: {
        add: makeJsPoolRunner(pool, (a, b) => a.add(b)),
        sub: makeJsPoolRunner(pool, (a, b) => a.sub(b)),
        mul: makeJsPoolRunner(pool, (a, b) => a.mul(b).round(DECIMAL_PLACES)),
        div: null,
        parse: makeJsParseRunner(strings, s => new BF(s)),
        format: makeJsFormatRunner(pool, v => v.toString())
      },
      toNumber: v => v.valueOf()
    });
  }

  // 9. YaffleBigDecimal
  {
    const Real = YaffleBigDecimal;
    const pool = strings.map(s => Real.BigDecimal(s));
    libs.push({
      name: 'YaffleBigDecimal',
      pool,
      ops: {
        add: makeJsPoolRunner(pool, (a, b) => Real.add(a, b, yaffleRounding)),
        sub: makeJsPoolRunner(pool, (a, b) => Real.subtract(a, b, yaffleRounding)),
        mul: makeJsPoolRunner(pool, (a, b) => Real.multiply(a, b, yaffleRounding)),
        div: makeJsPoolRunner(pool, (a, b) => Real.divide(a, b, yaffleRounding)),
        parse: makeJsParseRunner(strings, s => Real.BigDecimal(s)),
        format: makeJsFormatRunner(pool, v => v.toString())
      },
      toNumber: v => parseFloat(v.toString())
    });
  }

  // 10. FixedPoint (fixed-point@0.8.0)
  {
    const pool = strings.map(s => new FixedPoint(s));
    libs.push({
      name: 'FixedPoint',
      pool,
      ops: {
        add: makeJsPoolRunner(pool, (a, b) => a.add(b)),
        sub: makeJsPoolRunner(pool, (a, b) => a.sub(b)),
        mul: makeJsPoolRunner(pool, (a, b) => a.mul(b)),
        div: makeJsPoolRunner(pool, (a, b) => a.div(b)),
        parse: makeJsParseRunner(strings, s => new FixedPoint(s)),
        format: makeJsFormatRunner(pool, v => v.toFixed())
      },
      toNumber: v => fixedPointToNumber(v)
    });
  }

  // 11. SrknzlBigDecimal (bigdecimal.js)
  {
    const Real = BigDecimalJs;
    const mc = bigDecimalMc;
    const pool = strings.map(s => Real(s));
    libs.push({
      name: 'SrknzlBigDecimal',
      pool,
      ops: {
        add: makeJsPoolRunner(pool, (a, b) => a.add(b, mc)),
        sub: makeJsPoolRunner(pool, (a, b) => a.subtract(b, mc)),
        mul: makeJsPoolRunner(pool, (a, b) => a.multiply(b, mc)),
        div: makeJsPoolRunner(pool, (a, b) => a.divideWithMathContext(b, mc)),
        parse: makeJsParseRunner(strings, s => Real(s)),
        format: makeJsFormatRunner(pool, v => v.toFixed(DECIMAL_PLACES))
      },
      toNumber: v => parseFloat(v.toString())
    });
  }

  // 12. NaviaryBigDecimal (@naviary/bigdecimal — no native fromString)
  {
    const pool = strings.map(parseNaviaryFromDecimalString);
    const expPool = expStrings.map(parseNaviaryFromDecimalString);
    const logPool = logStrings.map(parseNaviaryFromDecimalString);
    libs.push({
      name: 'NaviaryBigDecimal',
      pool,
      ops: {
        add: makeJsPoolRunner(pool, (a, b) => naviaryAdd(a, b)),
        sub: makeJsPoolRunner(pool, (a, b) => naviarySub(a, b)),
        mul: makeJsPoolRunner(pool, (a, b) => naviaryMul(a, b)),
        div: makeJsPoolRunner(pool, (a, b) => naviaryDiv(a, b)),
        parse: makeJsParseRunner(strings, parseNaviaryFromDecimalString),
        format: makeJsFormatRunner(pool, v => naviaryToApproximateString(v)),
        sin: null,
        cos: null,
        exp: makeJsUnaryRunner(expPool, a => naviaryExp(a, PRECISION_BITS)),
        log: makeJsUnaryRunner(logPool, a => naviaryLn(a))
      },
      toNumber: v => typeof v === 'number' ? v : naviaryToNumber(v)
    });
  }

  // Wrap JS adapters in uniform interface
  const adapters = libs.map(lib => ({
    name: lib.name,
    check(op) {
      const fn = lib.ops[op.key];
      if (!fn) return null;
      const got = fn(1);
      return op.key === 'format' ? parseCheckNumber(got) : lib.toNumber(got);
    },
    run(op) {
      const fn = lib.ops[op.key];
      if (!fn) return missingOpResult(op);
      return measureBatch(fn);
    }
  }));

  // 13-15. WASM adapters
  const wasmSets = { main: strings, exp: expStrings, log: logStrings };
  adapters.push(makeWasmAdapter('GmpWasm', wasm.mpfr, wasmSets));
  adapters.push(makeWasmAdapter('LibbfWasm', wasm.libbf, wasmSets));
  adapters.push(makeWasmAdapter('DashuWasm', wasm.dashu, wasmSets));

  const order = window.JamparyGrades.LIBRARY_ORDER;
  adapters.sort((a, b) => {
    const ia = order.indexOf(a.name);
    const ib = order.indexOf(b.name);
    return (ia === -1 ? 999 : ia) - (ib === -1 ? 999 : ib);
  });

  return adapters;
}

function parseCheckNumber(value) {
  if (typeof value === 'number') return value;
  const text = String(value).trim();
  if (/^[0-9]*\.[0-9]*-[0-9]/.test(text)) {
    // fixed-point@0.8.0 prints subunit negatives as "0.0-1394..." (minus inside the fraction).
    const repaired = '-' + text.replace('-', '').replace(/^0\.(\d)/, '0.0$1');
    const n = Number(repaired);
    if (Number.isFinite(n)) return n;
  }
  const n = Number(text);
  return Number.isFinite(n) ? n : parseFloat(text);
}

function fixedPointToNumber(v) {
  if (v && typeof v.bn === 'bigint') {
    const neg = v.bn < 0n;
    let digits = (neg ? -v.bn : v.bn).toString();
    const dp = DECIMAL_PLACES;
    if (digits.length <= dp) digits = '0.' + '0'.repeat(dp - digits.length) + digits;
    else digits = digits.slice(0, digits.length - dp) + '.' + digits.slice(digits.length - dp);
    const n = Number(digits);
    return neg ? -n : n;
  }
  return parseCheckNumber(v && v.toString ? v.toString() : v);
}

function expectedOps(strings, expStrings, logStrings) {
  const a0 = parseFloat(strings[0]);
  const b0 = parseFloat(strings[PAIR_OFFSET]);
  const exp0 = parseFloat(expStrings[0]);
  const log0 = parseFloat(logStrings[0]);
  return {
    add: a0 + b0,
    sub: a0 - b0,
    mul: a0 * b0,
    div: a0 / b0,
    parse: a0,
    format: a0,
    sin: Math.sin(a0),
    cos: Math.cos(a0),
    exp: Math.exp(exp0),
    log: Math.log(log0),
    pow: Math.pow(log0, parseFloat(logStrings[PAIR_OFFSET]))
  };
}

function opConverged(got, expected) {
  if (!Number.isFinite(got) || !Number.isFinite(expected)) return false;
  const scale = Math.max(1, Math.abs(expected), Math.abs(got));
  return Math.abs(got - expected) <= 1e-10 * scale;
}

function checkOp(lib, op, expected) {
  try {
    const got = lib.check(op);
    if (got === null) return null;
    if (!Number.isFinite(got)) return 'fail';
    if (expected && !opConverged(got, expected[op.key])) return 'fail';
    return got;
  } catch (err) {
    return 'fail';
  }
}

function runOp(lib, op, expected) {
  const t0 = performance.now();
  const checked = checkOp(lib, op, expected);
  const checkMs = performance.now() - t0;
  if (checked === null) return missingOpResult(op);
  if (checked === 'fail') return 'fail';
  try {
    // The correctness call already used this op's time cap.
    if (checkMs >= TARGET_MS) return checkMs * 1e6;
    const ns = lib.run(op);
    return Number.isFinite(ns) && ns > 0 ? ns : 'fail';
  } catch (err) {
    return 'fail';
  }
}

function formatNs(v) {
  if (v === '-' || v === 'fail') return v;
  if (v === null || v === undefined) return 'n/a';
  if (v >= 1000) return v.toFixed(0);
  if (v >= 100) return v.toFixed(1);
  return v.toFixed(2);
}

// `row.results` is keyed by `op.key`, not by the column label, so use the keys.
const CONV_KEYS = ['parse', 'format'];
const MATH_MEAN_KEYS = MATH_KEYS;

function geomMeanValues(vals) {
  const nums = vals.filter(v => typeof v === 'number' && v > 0);
  if (!nums.length) return Infinity;
  const logSum = nums.reduce((acc, v) => acc + Math.log(v), 0);
  return Math.exp(logSum / nums.length);
}

function geomMeanKeys(row, keys) {
  const raw = keys.map(k => row.results[k]);
  if (raw.every(v => v === '-')) return '-';
  if (raw.some(v => v === 'fail')) return 'fail';
  const mean = geomMeanValues(raw);
  return Number.isFinite(mean) ? mean : null;
}

function opsSortKey(row) {
  const v = geomMeanKeys(row, OPS_KEYS);
  return typeof v === 'number' ? v : Infinity;
}

function showTextResults(rows) {
  const sorted = [...rows].sort((a, b) => opsSortKey(a) - opsSortKey(b));
  const table = document.createElement('table');
  const thead = document.createElement('thead');
  const headRow = document.createElement('tr');
  const headers = [
    { text: 'library' },
    ...OPS.map(op => ({ text: op.label })),
    { text: 'ops mean', className: 'ops-mean' }
  ];
  if (!ARITH_ONLY) {
    headers.push(
      { text: 'conv mean', className: 'conv-mean' },
      { text: 'math mean', className: 'math-mean' }
    );
  }
  for (const h of headers) {
    const th = document.createElement('th');
    th.textContent = h.text;
    if (h.className) th.className = h.className;
    headRow.appendChild(th);
  }
  thead.appendChild(headRow);
  table.appendChild(thead);

  const tbody = document.createElement('tbody');
  for (const row of sorted) {
    const tr = document.createElement('tr');
    const cells = [
      { text: row.name },
      ...OPS.map(op => ({ text: formatNs(row.results[op.key]) })),
      { text: formatNs(geomMeanKeys(row, OPS_KEYS)), className: 'ops-mean' }
    ];
    if (!ARITH_ONLY) {
      cells.push(
        { text: formatNs(geomMeanKeys(row, CONV_KEYS)), className: 'conv-mean' },
        { text: formatNs(geomMeanKeys(row, MATH_MEAN_KEYS)), className: 'math-mean' }
      );
    }
    for (const cell of cells) {
      const td = document.createElement('td');
      td.textContent = cell.text;
      if (cell.className) td.className = cell.className;
      if (cell.text === 'fail') td.className = (td.className ? td.className + ' ' : '') + 'fail';
      tr.appendChild(td);
    }
    tbody.appendChild(tr);
  }
  table.appendChild(tbody);

  const foot = document.createElement('div');
  foot.className = 'bench-foot';
  foot.textContent = 'Units: ns/op (lower is faster). Digits: ' + DECIMAL_PLACES + '. Unsupported libraries show -. Non-convergent results show fail.';

  const el = document.getElementById('bench-results');
  el.replaceChildren(table, foot);
  el.style.display = 'block';
}

function drawBarChart(chartId, items) {
  const data = google.visualization.arrayToDataTable([['Library', 'ns/op'], ...items]);
  const options = {
    bars: 'horizontal',
    legend: { position: 'none' },
    hAxis: { title: 'ns/op (lower is faster)' }
  };
  const chart = new google.charts.Bar(document.getElementById(chartId));
  chart.draw(data, google.charts.Bar.convertOptions(options));
}

function drawCharts(rows) {
  document.getElementById('charts-grid').style.display = 'grid';
  google.charts.load('current', { packages: ['bar'] });
  google.charts.setOnLoadCallback(() => {
    const opsItems = rows
      .map(r => [r.name, geomMeanKeys(r, OPS_KEYS)])
      .filter(item => typeof item[1] === 'number')
      .map(item => [item[0], Number(item[1].toFixed(2))])
      .sort((a, b) => a[1] - b[1]);
    const convItems = rows
      .map(r => [r.name, geomMeanKeys(r, CONV_KEYS)])
      .filter(item => typeof item[1] === 'number')
      .map(item => [item[0], Number(item[1].toFixed(2))])
      .sort((a, b) => a[1] - b[1]);
    const mathItems = rows
      .map(r => [r.name, geomMeanKeys(r, MATH_MEAN_KEYS)])
      .filter(item => typeof item[1] === 'number')
      .map(item => [item[0], Number(item[1].toFixed(2))])
      .sort((a, b) => a[1] - b[1]);
    drawBarChart('chart-ops-mean', opsItems);
    if (!ARITH_ONLY) {
      drawBarChart('chart-conv-mean', convItems);
      drawBarChart('chart-math-mean', mathItems);
    }
    for (const op of OPS) {
      const items = rows
        .filter(r => typeof r.results[op.key] === 'number')
        .map(r => [r.name, Number(r.results[op.key].toFixed(2))])
        .sort((a, b) => a[1] - b[1]);
      drawBarChart(op.chartId, items);
    }
  });
}

let wasmModules = null;
let runToken = 0;

function renderDigitsButtons(active) {
  const bar = document.getElementById('digits-bar');
  const runBtn = document.getElementById('run');
  const digitsList = window.JamparyGrades.OPS_GRADES;
  bar.querySelectorAll('button[data-digits]').forEach(btn => btn.remove());
  for (const digits of digitsList) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.dataset.digits = String(digits);
    btn.textContent = window.JamparyGrades.digitsClassLabel(digits);
    if (digits === active) btn.className = 'active';
    btn.addEventListener('click', () => {
      if (digits === DECIMAL_PLACES) return;
      runToken++;
      applyPrecision(digits);
      renderDigitsButtons(digits);
      history.replaceState(null, '', '?digits=' + digits);
      document.getElementById('title').textContent = 'Ready to benchmark (' + digits + ' digits)';
      document.getElementById('bench-results').style.display = 'none';
      document.getElementById('charts-grid').style.display = 'none';
      if (wasmModules) runBtn.disabled = false;
    });
    bar.insertBefore(btn, runBtn);
  }
}

async function runBenchmark(digits) {
  const token = ++runToken;
  const titleEl = document.getElementById('title');
  const runBtn = document.getElementById('run');
  runBtn.disabled = true;
  applyPrecision(digits);
  renderDigitsButtons(digits);

  try {
    Big.DP = DECIMAL_PLACES;
    Big.RM = Big.roundDown;
    Decimal.set({ precision: DECIMAL_PLACES, rounding: Decimal.ROUND_DOWN });
    BigNumber.set({ DECIMAL_PLACES, ROUNDING_MODE: 1 });
    FixedPoint.setPrecision(DECIMAL_PLACES);
    FixedPoint.setRounding('trunc');
    naviarySetPrecision(PRECISION_BITS);

    if (!wasmModules) {
      const [mpfr, libbf, dashu] = await Promise.all([
        loadWasm('mpfr.wasm'),
        loadWasm('libbf.wasm'),
        loadWasm('dashu.wasm', { wasi: false })
      ]);
      wasmModules = { mpfr, libbf, dashu };
    }
    if (token !== runToken) return;

    const strings = makeDeterministicStrings(POOL_SIZE, DECIMAL_PLACES);
    const expStrings = makeDomainStrings(POOL_SIZE, DECIMAL_PLACES, 'exp');
    const logStrings = makeDomainStrings(POOL_SIZE, DECIMAL_PLACES, 'log');
    const adapters = buildLibraries(strings, wasmModules, expStrings, logStrings);
    const expected = expectedOps(strings, expStrings, logStrings);

    const rows = [];
    for (let i = 0; i < adapters.length; i++) {
      if (token !== runToken) return;
      const lib = adapters[i];
      titleEl.textContent = `Benchmarking ${lib.name} (${i + 1}/${adapters.length})...`;
      await new Promise(resolve => setTimeout(resolve, 0));

      const results = {};
      const supported = window.JamparyGrades.supports(lib.name, DECIMAL_PLACES);
      for (const op of OPS) {
        results[op.key] = supported ? runOp(lib, op, expected) : '-';
      }
      rows.push({ name: lib.name, results });
      showTextResults(rows);
    }

    if (token !== runToken) return;
    titleEl.textContent = 'Ops & String Conversion Benchmark (' + DECIMAL_PLACES + ' digits)';
    drawCharts(rows);
  } finally {
    if (token === runToken) runBtn.disabled = false;
  }
}

async function initPage() {
  const requested = Number(new URLSearchParams(location.search).get('digits'));
  if (window.JamparyGrades.OPS_GRADES.indexOf(requested) !== -1) {
    applyPrecision(requested);
  }
  renderDigitsButtons(DECIMAL_PLACES);

  const [mpfr, libbf, dashu] = await Promise.all([
    loadWasm('mpfr.wasm'),
    loadWasm('libbf.wasm'),
    loadWasm('dashu.wasm', { wasi: false })
  ]);
  wasmModules = { mpfr, libbf, dashu };

  const runBtn = document.getElementById('run');
  runBtn.disabled = false;
  runBtn.addEventListener('click', () => {
    runBenchmark(DECIMAL_PLACES).catch(err => {
      console.error(err);
      const el = document.getElementById('title');
      if (el) el.textContent = 'Benchmark error: ' + err.message;
    });
  });
  document.getElementById('title').textContent = 'Ready to benchmark (' + DECIMAL_PLACES + ' digits)';
}

const runMain = () => initPage().catch(err => {
  console.error(err);
  const el = document.getElementById('title');
  if (el) el.textContent = 'Benchmark error: ' + err.message;
});

if (document.readyState === 'complete') {
  runMain();
} else {
  window.addEventListener('load', runMain);
}
