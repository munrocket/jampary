import { BigDecimal as YaffleBigDecimal } from 'https://unpkg.com/@yaffle/bigdecimal';
import { Big as BigDecimalJs, MC } from 'https://cdn.jsdelivr.net/npm/bigdecimal.js/lib/bigdecimal.mjs';
import {
  setDefaultPrecision as naviarySetPrecision,
  fromBigInt as naviaryFromBigInt,
  add as naviaryAdd,
  subtract as naviarySub,
  multiply as naviaryMul,
  divide as naviaryDiv,
  toNumber as naviaryToNumber
} from 'https://cdn.jsdelivr.net/npm/@naviary/bigdecimal/dist/index.js';
import { FixedPoint as Fixed } from 'https://cdn.jsdelivr.net/npm/fixed-point@0.8.0/build/fixed-point.js';
import { Double as DoubleJs } from 'https://cdn.jsdelivr.net/npm/double.js/dist/double.esm.js';

const DECIMAL_PLACES = 63;
const PRECISION_BITS = Math.ceil(DECIMAL_PLACES * Math.LOG2E * Math.LN10);
const POOL_SIZE = 64;
const POOL_MASK = POOL_SIZE - 1;
const PAIR_OFFSET = 17;
const BENCH_STRIDE = 128;
const TARGET_MS = 250;
const OPS = [
  { key: 'add', label: 'add (+)', chartId: 'chart-add', wasmId: 0 },
  { key: 'sub', label: 'sub (-)', chartId: 'chart-sub', wasmId: 1 },
  { key: 'mul', label: 'mul (*)', chartId: 'chart-mul', wasmId: 2 },
  { key: 'div', label: 'div (/)', chartId: 'chart-div', wasmId: 3 },
  { key: 'parse', label: 'str->arb', chartId: 'chart-parse', wasmId: 4 }
];

const bigDecimalMc = MC(DECIMAL_PLACES);
const yaffleRounding = {
  maximumSignificantDigits: DECIMAL_PLACES,
  roundingMode: 'half-even'
};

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
    const offset = ptr + i * BENCH_STRIDE;
    mem.set(bytes, offset);
    mem[offset + bytes.length] = 0;
  }
  exports.bench_init(strings.length, DECIMAL_PLACES);
}

function parseNaviaryFromDecimalString(str) {
  const neg = str[0] === '-';
  const clean = neg || str[0] === '+' ? str.slice(1) : str;
  const dot = clean.indexOf('.');
  if (dot === -1) {
    return naviaryFromBigInt(BigInt(str));
  }
  const fracLen = clean.length - dot - 1;
  const intDigits = clean.slice(0, dot) + clean.slice(dot + 1);
  const num = BigInt((neg ? '-' : '') + intDigits);
  const den = 10n ** BigInt(fracLen);
  return naviaryDiv(naviaryFromBigInt(num), naviaryFromBigInt(den));
}

function measureBatch(runBatch) {
  // Warmup
  runBatch(64);
  // Calibrate batch size to take ~15-30ms per probe, then accumulate >= TARGET_MS
  let batch = 64;
  while (batch < 1 << 24) {
    const t0 = performance.now();
    runBatch(batch);
    const dt = performance.now() - t0;
    if (dt >= 20) {
      batch = Math.max(64, Math.min(1 << 24, Math.round(batch * (40 / Math.max(dt, 1)))));
      break;
    }
    batch *= 4;
  }

  let totalOps = 0;
  const start = performance.now();
  let elapsed = 0;
  do {
    runBatch(batch);
    totalOps += batch;
    elapsed = performance.now() - start;
  } while (elapsed < TARGET_MS);

  return (elapsed * 1e6) / totalOps; // ns/op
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

function makeWasmAdapter(name, exports, strings) {
  initWasmBench(exports, strings);
  return {
    name,
    check(op) {
      return exports.bench_op(op.wasmId, 1);
    },
    run(op) {
      const id = op.wasmId;
      return measureBatch((iters) => {
        benchSink = exports.bench_op(id, iters);
      });
    }
  };
}

function buildLibraries(strings, wasm) {
  const libs = [];

  // 1. Jampary
  {
    const J = Jampary;
    const pool = strings.map(s => J.from(s));
    libs.push({
      name: 'Jampary',
      pool,
      ops: {
        add: makeJsPoolRunner(pool, (a, b) => J.add(a, b)),
        sub: makeJsPoolRunner(pool, (a, b) => J.sub(a, b)),
        mul: makeJsPoolRunner(pool, (a, b) => J.mul(a, b)),
        div: makeJsPoolRunner(pool, (a, b) => J.div(a, b)),
        parse: makeJsParseRunner(strings, s => J.from(s))
      },
      toNumber: v => J.toNumber(v)
    });
  }

  // 2. FixedPoint (local src/fixed.ts)
  {
    const F = FixedPoint.Fixed;
    const bits = F.bitsForDigits(DECIMAL_PLACES);
    const pool = strings.map(s => F.fromString(s).rescale(bits));
    const out = F.fromNumber(0).rescale(bits);
    libs.push({
      name: 'FixedPoint',
      pool,
      ops: {
        add: makeJsPoolRunner(pool, (a, b) => { F.add(a, b, out); return out; }),
        sub: makeJsPoolRunner(pool, (a, b) => { F.sub(a, b, out); return out; }),
        mul: makeJsPoolRunner(pool, (a, b) => { F.mul(a, b, out); return out; }),
        div: makeJsPoolRunner(pool, (a, b) => { F.div(a, b, out); return out; }),
        parse: makeJsParseRunner(strings, s => F.fromString(s))
      },
      toNumber: v => v.toNumber()
    });
  }

  // 3. FloatingPoint (local src/float.ts Quad)
  {
    const Q = Floating.Quad;
    const pool = strings.map(s => Q.fromString(s));
    const out = Q.fromNumber(0);
    libs.push({
      name: 'FloatingPoint',
      pool,
      ops: {
        add: makeJsPoolRunner(pool, (a, b) => { Q.add(a, b, out); return out; }),
        sub: makeJsPoolRunner(pool, (a, b) => { Q.sub(a, b, out); return out; }),
        mul: makeJsPoolRunner(pool, (a, b) => { Q.mul(a, b, out); return out; }),
        div: makeJsPoolRunner(pool, (a, b) => { Q.div(a, b, out); return out; }),
        parse: makeJsParseRunner(strings, s => Q.fromString(s))
      },
      toNumber: v => v.toNumber()
    });
  }

  // 4. DoubleJs (~31 decimal digits / 106-bit)
  {
    const D = DoubleJs;
    const pool = strings.map(s => D.fromString(s));
    const out = new D(0);
    libs.push({
      name: 'DoubleJs',
      pool,
      ops: {
        add: makeJsPoolRunner(pool, (a, b) => { out.hi = a.hi; out.lo = a.lo; return D.add22(out, b); }),
        sub: makeJsPoolRunner(pool, (a, b) => { out.hi = a.hi; out.lo = a.lo; return D.sub22(out, b); }),
        mul: makeJsPoolRunner(pool, (a, b) => { out.hi = a.hi; out.lo = a.lo; return D.mul22(out, b); }),
        div: makeJsPoolRunner(pool, (a, b) => { out.hi = a.hi; out.lo = a.lo; return D.div22(out, b); }),
        parse: makeJsParseRunner(strings, s => D.fromString(s))
      },
      toNumber: v => v.toNumber()
    });
  }

  // 5. DecimalJs
  {
    const pool = strings.map(s => new Decimal(s));
    libs.push({
      name: 'DecimalJs',
      pool,
      ops: {
        add: makeJsPoolRunner(pool, (a, b) => a.add(b)),
        sub: makeJsPoolRunner(pool, (a, b) => a.sub(b)),
        mul: makeJsPoolRunner(pool, (a, b) => a.mul(b)),
        div: makeJsPoolRunner(pool, (a, b) => a.div(b)),
        parse: makeJsParseRunner(strings, s => new Decimal(s))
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
        parse: makeJsParseRunner(strings, s => new BigNumber(s))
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
        parse: makeJsParseRunner(strings, s => new Big(s))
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
        parse: makeJsParseRunner(strings, s => new BF(s))
      },
      toNumber: v => v.valueOf()
    });
  }

  // 9. YaffleBigDecimal
  {
    const BD = YaffleBigDecimal;
    const pool = strings.map(s => BD.BigDecimal(s));
    libs.push({
      name: 'YaffleBigDecimal',
      pool,
      ops: {
        add: makeJsPoolRunner(pool, (a, b) => BD.add(a, b, yaffleRounding)),
        sub: makeJsPoolRunner(pool, (a, b) => BD.subtract(a, b, yaffleRounding)),
        mul: makeJsPoolRunner(pool, (a, b) => BD.multiply(a, b, yaffleRounding)),
        div: makeJsPoolRunner(pool, (a, b) => BD.divide(a, b, yaffleRounding)),
        parse: makeJsParseRunner(strings, s => BD.BigDecimal(s))
      },
      toNumber: v => parseFloat(v.toString())
    });
  }

  // 10. Fixed (fixed-point@0.8.0)
  {
    const pool = strings.map(s => new Fixed(s));
    libs.push({
      name: 'Fixed',
      pool,
      ops: {
        add: makeJsPoolRunner(pool, (a, b) => a.add(b)),
        sub: makeJsPoolRunner(pool, (a, b) => a.sub(b)),
        mul: makeJsPoolRunner(pool, (a, b) => a.mul(b)),
        div: makeJsPoolRunner(pool, (a, b) => a.div(b)),
        parse: makeJsParseRunner(strings, s => new Fixed(s))
      },
      toNumber: v => parseFloat(v.toString())
    });
  }

  // 11. SrknzlBigDecimal (bigdecimal.js)
  {
    const BD = BigDecimalJs;
    const mc = bigDecimalMc;
    const pool = strings.map(s => BD(s));
    libs.push({
      name: 'SrknzlBigDecimal',
      pool,
      ops: {
        add: makeJsPoolRunner(pool, (a, b) => a.add(b, mc)),
        sub: makeJsPoolRunner(pool, (a, b) => a.subtract(b, mc)),
        mul: makeJsPoolRunner(pool, (a, b) => a.multiply(b, mc)),
        div: makeJsPoolRunner(pool, (a, b) => a.divideWithMathContext(b, mc)),
        parse: makeJsParseRunner(strings, s => BD(s))
      },
      toNumber: v => parseFloat(v.toString())
    });
  }

  // 12. NaviaryBigDecimal (@naviary/bigdecimal — no native fromString)
  {
    const pool = strings.map(parseNaviaryFromDecimalString);
    libs.push({
      name: 'NaviaryBigDecimal',
      pool,
      ops: {
        add: makeJsPoolRunner(pool, (a, b) => naviaryAdd(a, b)),
        sub: makeJsPoolRunner(pool, (a, b) => naviarySub(a, b)),
        mul: makeJsPoolRunner(pool, (a, b) => naviaryMul(a, b)),
        div: makeJsPoolRunner(pool, (a, b) => naviaryDiv(a, b)),
        parse: null
      },
      toNumber: v => naviaryToNumber(v)
    });
  }

  // Wrap JS adapters in uniform interface
  const adapters = libs.map(lib => ({
    name: lib.name,
    check(op) {
      const fn = lib.ops[op.key];
      if (!fn) return null;
      return lib.toNumber(fn(1));
    },
    run(op) {
      const fn = lib.ops[op.key];
      if (!fn) return null;
      return measureBatch(fn);
    }
  }));

  // 13-15. WASM adapters
  adapters.push(makeWasmAdapter('GmpWasm', wasm.mpfr, strings));
  adapters.push(makeWasmAdapter('LibbfWasm', wasm.libbf, strings));
  adapters.push(makeWasmAdapter('DashuWasm', wasm.dashu, strings));

  return adapters;
}

function verifyCorrectness(adapters, strings) {
  const a0 = parseFloat(strings[0]);
  const b0 = parseFloat(strings[PAIR_OFFSET]);
  const expected = {
    add: a0 + b0,
    sub: a0 - b0,
    mul: a0 * b0,
    div: a0 / b0,
    parse: a0
  };
  const warnings = [];
  for (const lib of adapters) {
    for (const op of OPS) {
      const got = lib.check(op);
      if (got === null) continue;
      const exp = expected[op.key];
      const relErr = Math.abs(got - exp) / Math.max(1e-12, Math.abs(exp));
      if (!Number.isFinite(got) || relErr > 1e-10) {
        warnings.push(`${lib.name}.${op.key}: got ${got}, expected ~${exp}`);
      }
    }
  }
  if (warnings.length) {
    console.warn('Sanity check warnings:', warnings);
  }
}

function formatNs(v) {
  if (v === null || v === undefined) return 'n/a';
  if (v >= 1000) return v.toFixed(0);
  if (v >= 100) return v.toFixed(1);
  return v.toFixed(2);
}

function geomMean(row) {
  const vals = OPS.map(op => row.results[op.key]).filter(v => v !== null && v > 0);
  if (!vals.length) return Infinity;
  const logSum = vals.reduce((acc, v) => acc + Math.log(v), 0);
  return Math.exp(logSum / vals.length);
}

function showTextResults(rows) {
  const sorted = [...rows].sort((a, b) => geomMean(a) - geomMean(b));
  const nameWidth = Math.max(7, ...sorted.map(r => r.name.length));
  const colW = 11;
  const header = 'library'.padEnd(nameWidth) +
    OPS.map(op => op.label.padStart(colW)).join('') +
    'geomean'.padStart(colW);
  const sep = '-'.repeat(header.length);
  const lines = [
    header,
    sep,
    ...sorted.map(r =>
      r.name.padEnd(nameWidth) +
      OPS.map(op => formatNs(r.results[op.key]).padStart(colW)).join('') +
      formatNs(geomMean(r)).padStart(colW)
    ),
    '',
    'Units: ns/op (lower is faster). Precision: 63 decimal digits (DoubleJs: ~31 digits).'
  ];
  const el = document.getElementById('bench-results');
  el.textContent = lines.join('\n');
  el.style.display = 'block';
}

function drawCharts(rows) {
  document.getElementById('charts-grid').style.display = 'grid';
  google.charts.load('current', { packages: ['bar'] });
  google.charts.setOnLoadCallback(() => {
    for (const op of OPS) {
      const items = rows
        .filter(r => r.results[op.key] !== null)
        .map(r => [r.name, Number(r.results[op.key].toFixed(2))])
        .sort((a, b) => a[1] - b[1]);
      const data = google.visualization.arrayToDataTable([['Library', 'ns/op'], ...items]);
      const options = {
        bars: 'horizontal',
        legend: { position: 'none' },
        hAxis: { title: 'ns/op (lower is faster)' }
      };
      const chart = new google.charts.Bar(document.getElementById(op.chartId));
      chart.draw(data, google.charts.Bar.convertOptions(options));
    }
  });
}

async function main() {
  const titleEl = document.getElementById('title');

  // Set equal precision and rounding across all libraries
  Big.DP = DECIMAL_PLACES;
  Decimal.set({ precision: DECIMAL_PLACES, rounding: Decimal.ROUND_DOWN });
  BigNumber.set({ DECIMAL_PLACES, ROUNDING_MODE: 1 });
  Fixed.setPrecision(DECIMAL_PLACES);
  Fixed.setRounding('trunc');
  naviarySetPrecision(PRECISION_BITS);
  Jampary.setPrecision(DECIMAL_PLACES);

  const [mpfr, libbf, dashu] = await Promise.all([
    loadWasm('mpfr.wasm'),
    loadWasm('libbf.wasm'),
    loadWasm('dashu.wasm', { wasi: false })
  ]);

  const strings = makeDeterministicStrings(POOL_SIZE, DECIMAL_PLACES);
  const adapters = buildLibraries(strings, { mpfr, libbf, dashu });
  verifyCorrectness(adapters, strings);

  const rows = [];
  for (let i = 0; i < adapters.length; i++) {
    const lib = adapters[i];
    titleEl.textContent = `Benchmarking ${lib.name} (${i + 1}/${adapters.length})...`;
    await new Promise(resolve => setTimeout(resolve, 0));

    const results = {};
    for (const op of OPS) {
      results[op.key] = lib.run(op);
    }
    rows.push({ name: lib.name, results });
    showTextResults(rows);
  }

  titleEl.textContent = 'Ops & String Conversion Benchmark (63 digits)';
  drawCharts(rows);
}

const runMain = () => main().catch(err => {
  console.error(err);
  const el = document.getElementById('title');
  if (el) el.textContent = 'Benchmark error: ' + err.message;
});

if (document.readyState === 'complete') {
  runMain();
} else {
  window.addEventListener('load', runMain);
}
