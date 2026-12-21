import {BigFloat} from 'https://unpkg.com/@yaffle/bigdecimal';
import { Big as BigDecimalJs, MC } from 'https://cdn.jsdelivr.net/npm/bigdecimal.js/lib/bigdecimal.mjs';
import {
  setDefaultPrecision as naviarySetPrecision,
  fromNumber as naviaryFromNumber,
  add as naviaryAdd,
  subtract as naviarySub,
  multiply as naviaryMul,
  divide as naviaryDiv,
  compare as naviaryCompare
} from 'https://cdn.jsdelivr.net/npm/@naviary/bigdecimal/dist/index.js';
import { FixedPoint } from 'https://cdn.jsdelivr.net/npm/fixed-point@0.8.0/build/fixed-point.js';
import { Double as DoubleJs } from 'https://cdn.jsdelivr.net/npm/double.js/dist/double.esm.js';
/* initialization */

let DECIMAL_PLACES = 63;
let PRECISION_BITS = Math.ceil(DECIMAL_PLACES * Math.LOG2E * Math.LN10);
let bigDecimalMc = MC(DECIMAL_PLACES);
let yaffleRounding = {
  maximumFractionDigits: Math.ceil(DECIMAL_PLACES * Math.log2(10) * 2),
  roundingMode: 'floor'
};
let mpfrWasm;
let libbfWasm;
let dashuWasm;
let runToken = 0;
const BENCH_BUDGET_MS = 250;
const BENCH_SLOW_FRAME_MS = 200;
const SPLIT_JAMPARY_MAX_DIGITS = 100;

function nextFrame() {
  return new Promise(resolve => setTimeout(resolve, 0));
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

function renderWasm(exports, maxIter, target, buffer) {
  exports.mandelbrot(buffer.width, buffer.height, maxIter, target.x, target.y, target.dx, target.dy, DECIMAL_PLACES);
  const ptr = exports.pixels();
  buffer.data.set(new Uint8ClampedArray(exports.memory.buffer, ptr, buffer.width * buffer.height * 4));
}

function applyMandelbrotPrecision(digits) {
  DECIMAL_PLACES = digits;
  PRECISION_BITS = Math.ceil(DECIMAL_PLACES * Math.LOG2E * Math.LN10);
  bigDecimalMc = MC(DECIMAL_PLACES);
  yaffleRounding = {
    maximumFractionDigits: Math.ceil(DECIMAL_PLACES * Math.log2(10) * 2),
    roundingMode: 'floor'
  };
  Big.DP = DECIMAL_PLACES;
  Decimal.set({ precision: DECIMAL_PLACES, rounding: Decimal.ROUND_DOWN });
  BigNumber.set({ DECIMAL_PLACES, ROUNDING_MODE: 1 });
  FixedPoint.setPrecision(DECIMAL_PLACES);
  FixedPoint.setRounding('trunc');
  naviarySetPrecision(PRECISION_BITS);
  Jampary.setMode('auto');
  Jampary.setPrecision(DECIMAL_PLACES);
}

function renderDigitsButtons(active) {
  const bar = document.getElementById('digits-bar');
  bar.querySelectorAll('button[data-digits]').forEach(btn => btn.remove());
  window.JamparyGrades.OPS_GRADES.forEach(digits => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.dataset.digits = String(digits);
    btn.textContent = String(digits);
    btn.style.fontSize = '13px';
    btn.style.padding = '4px 10px';
    if (digits === active) {
      btn.style.background = '#111827';
      btn.style.color = '#fff';
    }
    btn.addEventListener('click', () => {
      if (digits === DECIMAL_PLACES) return;
      runToken++;
      applyMandelbrotPrecision(digits);
      renderDigitsButtons(digits);
      history.replaceState(null, '', '?digits=' + digits);
      document.getElementById('title').innerHTML = 'Ready to benchmark';
      document.getElementById('bench-results').style.display = 'none';
      document.getElementsByClassName('bench-popup')[0].style.display = 'none';
      document.getElementById('run').disabled = false;
    });
    bar.insertBefore(btn, document.getElementById('run'));
  });
}

function measureCalculator(calculator, maxIter, target, now) {
  const start = now();
  draw(calculator, maxIter, target);
  let end = now();
  let frames = 1;
  if (end - start >= BENCH_SLOW_FRAME_MS) {
    return end - start;
  }
  while (end < start + BENCH_BUDGET_MS) {
    draw(calculator, maxIter, target);
    frames++;
    end = now();
  }
  return (end - start) / frames;
}

async function runMandelbrotBenchmark(maxIter, target) {
  const token = ++runToken;
  const selectedDigits = DECIMAL_PLACES;
  document.getElementById('title').innerHTML = 'Benchmarking...';
  document.getElementById('run').disabled = true;
  document.getElementsByClassName('bench-popup')[0].style.display = 'block';
  await nextFrame();
  if (token !== runToken) return;

  const now = () => (typeof performance != 'undefined') ? performance.now() : Date.now();
  const calculators = [
    withDoubleJs, withJampary,
    withNaviaryBigDecimal, withFixedPoint,
    withGmpWasm, withLibbfWasm,
    withBigNumberJs, withYaffleBigDecimal, withSrknzlBigDecimal,
    withDecimalJs, withDashuWasm, withBigJs,
    withBigFloat32
  ];
  for (const calculator of calculators) {
    const libName = calculator.name.slice(4);
    calculator.digits = window.JamparyGrades.gradeLabel(libName);
    calculator.benchmark = window.JamparyGrades.supports(libName, selectedDigits) ? undefined : null;
  }
  showTextResults(calculators);

  for (let i = 0; i < calculators.length; i++) {
    if (token !== runToken) return;
    const calculator = calculators[i];
    const libName = calculator.name.slice(4);
    if (calculator.benchmark === null) {
      showTextResults(calculators);
      continue;
    }
    document.getElementById('title').innerHTML = 'Benchmarking ' + libName + ' (' + (i + 1) + '/' + calculators.length + ')...';
    await nextFrame();
    if (token !== runToken) return;
    calculator.benchmark = measureCalculator(calculator, maxIter, target, now);
    showTextResults(calculators);
  }

  if (token !== runToken) return;
  drawCharts(calculators);
  document.getElementById('title').innerHTML = 'Drawing split test...';
  await nextFrame();
  if (token !== runToken) return;

  const splitDigits = Math.min(selectedDigits, SPLIT_JAMPARY_MAX_DIGITS);
  if (splitDigits !== selectedDigits) applyMandelbrotPrecision(splitDigits);
  drawSplitTest(withJampary, withNumber, maxIter, target, splitDigits, selectedDigits);
  if (splitDigits !== selectedDigits) applyMandelbrotPrecision(selectedDigits);

  if (token !== runToken) return;
  document.getElementById('title').innerHTML = 'Split test and benchmark';
  document.getElementById('run').disabled = false;
}

window.onload = async function() {
  let maxIter = 10000;
  let target = { x: -1.7490863748149415, y: -1e-25, dx: 3e-15, dy: 2e-15};
  const requestedDigits = Number(new URLSearchParams(location.search).get('digits'));
  if (window.JamparyGrades.OPS_GRADES.indexOf(requestedDigits) !== -1) {
    DECIMAL_PLACES = requestedDigits;
  }
  renderDigitsButtons(DECIMAL_PLACES);
  applyMandelbrotPrecision(DECIMAL_PLACES);
  mpfrWasm = await loadWasm('mpfr.wasm');
  libbfWasm = await loadWasm('libbf.wasm');
  dashuWasm = await loadWasm('dashu.wasm', { wasi: false });

  document.getElementById('title').innerHTML = 'Ready to benchmark';
  const runBtn = document.getElementById('run');
  runBtn.disabled = false;
  runBtn.addEventListener('click', () => {
    runMandelbrotBenchmark(maxIter, target).catch(err => {
      console.error(err);
      document.getElementById('title').innerHTML = 'Benchmark error: ' + err.message;
      runBtn.disabled = false;
    });
  });
}

/* 
  different calculators — full-frame .render hoists target/constants once per image 
  we have two almost identical functions to measure performance more precisely
*/

function withJampary(maxIter, target, buffer, pixel) {
  let J = Jampary;
  let iter = 0;
  let x = J.float(0), y = J.float(0);
  let xx = J.float(0), yy = J.float(0), sum = J.float(0);
  let cx = J.add(J.sub(target.x, target.dx), J.div(J.mul(target.dx, 2 * pixel.i), buffer.width));
  let cy = J.sub(J.add(target.y, target.dy), J.div(J.mul(target.dy, 2 * pixel.j), buffer.height));
  while (iter < maxIter) {
    J.sqrInPlace(x, xx);
    J.sqrInPlace(y, yy);
    J.addInPlace(xx, yy, sum);
    if (J.toNumber(sum) >= 4) break;
    iter++;
    J.csqrAdd(x, y, cx, cy);
  }
  colorizer(maxIter, iter, buffer, pixel);
}
withJampary.render = function(maxIter, target, buffer) {
  const J = Jampary;
  const w = buffer.width, h = buffer.height;
  const tx0 = J.sub(target.x, target.dx), ty0 = J.add(target.y, target.dy);
  const x = J.float(0), y = J.float(0);
  const xx = J.float(0), yy = J.float(0), sum = J.float(0);
  const zero = J.float(0);
  let pixel = { id: 0 };
  for (let j = 0; j < h; j++) {
    const cy = J.sub(ty0, J.div(J.mul(target.dy, 2 * j), h));
    for (let i = 0; i < w; i++) {
      const cx = J.add(tx0, J.div(J.mul(target.dx, 2 * i), w));
      let iter = 0;
      J.clone(zero, x);
      J.clone(zero, y);
      while (iter < maxIter) {
        J.sqrInPlace(x, xx);
        J.sqrInPlace(y, yy);
        J.addInPlace(xx, yy, sum);
        if (J.toNumber(sum) >= 4) break;
        iter++;
        J.csqrAdd(x, y, cx, cy);
      }
      colorizer(maxIter, iter, buffer, pixel);
    }
  }
};

function withDoubleJs(maxIter, target, buffer, pixel) {
  const D = DoubleJs;
  const cx = new D(target.x), cy = new D(target.y);
  const tdx = new D(target.dx), tdy = new D(target.dy);
  D.sub22(cx, tdx);
  D.add22(cx, D.div21(D.mul21(D.clone(tdx), 2 * pixel.i), buffer.width));
  D.add22(cy, tdy);
  D.sub22(cy, D.div21(D.mul21(D.clone(tdy), 2 * pixel.j), buffer.height));
  const x = new D(0), y = new D(0);
  const xx = new D(0), xy = new D(0), yy = new D(0);
  let iter = 0;
  while (iter++ < maxIter && (xx.hi + yy.hi) < 4) {
    x.hi = xx.hi; x.lo = xx.lo;
    D.sub22(x, yy);
    D.add22(x, cx);
    y.hi = xy.hi; y.lo = xy.lo;
    D.add22(y, xy);
    D.add22(y, cy);
    xx.hi = x.hi; xx.lo = x.lo;
    D.sqr2(xx);
    yy.hi = y.hi; yy.lo = y.lo;
    D.sqr2(yy);
    xy.hi = x.hi; xy.lo = x.lo;
    D.mul22(xy, y);
  }
  colorizer(maxIter, iter - 1, buffer, pixel);
}
withDoubleJs.render = function(maxIter, target, buffer) {
  const D = DoubleJs;
  const w = buffer.width, h = buffer.height;
  const tx0 = D.sub22(new D(target.x), new D(target.dx));
  const ty0 = D.add22(new D(target.y), new D(target.dy));
  const tdx = new D(target.dx), tdy = new D(target.dy);
  const cx = new D(0), cy = new D(0), tmp = new D(0);
  const x = new D(0), y = new D(0);
  const xx = new D(0), xy = new D(0), yy = new D(0);
  const pixel = { id: 0 };
  for (let j = 0; j < h; j++) {
    tmp.hi = tdy.hi; tmp.lo = tdy.lo;
    D.mul21(tmp, 2 * j);
    D.div21(tmp, h);
    cy.hi = ty0.hi; cy.lo = ty0.lo;
    D.sub22(cy, tmp);
    for (let i = 0; i < w; i++) {
      tmp.hi = tdx.hi; tmp.lo = tdx.lo;
      D.mul21(tmp, 2 * i);
      D.div21(tmp, w);
      cx.hi = tx0.hi; cx.lo = tx0.lo;
      D.add22(cx, tmp);
      x.hi = 0; x.lo = 0;
      y.hi = 0; y.lo = 0;
      xx.hi = 0; xx.lo = 0;
      xy.hi = 0; xy.lo = 0;
      yy.hi = 0; yy.lo = 0;
      let iter = 0;
      while (iter++ < maxIter && (xx.hi + yy.hi) < 4) {
        x.hi = xx.hi; x.lo = xx.lo;
        D.sub22(x, yy);
        D.add22(x, cx);
        y.hi = xy.hi; y.lo = xy.lo;
        D.add22(y, xy);
        D.add22(y, cy);
        xx.hi = x.hi; xx.lo = x.lo;
        D.sqr2(xx);
        yy.hi = y.hi; yy.lo = y.lo;
        D.sqr2(yy);
        xy.hi = x.hi; xy.lo = x.lo;
        D.mul22(xy, y);
      }
      colorizer(maxIter, iter - 1, buffer, pixel);
    }
  }
};

function withNumber(maxIter, target, buffer, pixel) {
  let iter = 0;
  let x = 0, y = 0;
  let xx = 0, xy = 0, yy = 0;
  let cx = target.x - target.dx + 2 * target.dx * pixel.i / buffer.width;
  let cy = target.y + target.dy - 2 * target.dy * pixel.j / buffer.height;
  while (iter++ < maxIter && xx + yy < 4) {
    x = xx - yy + cx;
    y = xy + xy + cy;
    xx = x * x;
    yy = y * y;
    xy = x * y;
  }
  colorizer(maxIter, iter - 1, buffer, pixel)
}

function withDecimalJs(maxIter, target, buffer, pixel) {
  let iter = 0;
  let x = new Decimal(0), y = new Decimal(0);
  let xx = new Decimal(0), xy = new Decimal(0), yy = new Decimal(0);
  let tx = new Decimal(target.x), ty = new Decimal(target.y);
  let tdx = new Decimal(target.dx), tdy = new Decimal(target.dy);
  let cx = tx.sub(tdx).add(tdx.mul(2 * pixel.i).div(buffer.width));
  let cy = ty.add(tdy).sub(tdy.mul(2 * pixel.j).div(buffer.height));
  let four = new Decimal(4);
  while (iter++ < maxIter && xx.add(yy).lt(four)) {
    x = xx.sub(yy).add(cx);
    y = xy.add(xy).add(cy);
    xx = x.mul(x);
    yy = y.mul(y);
    xy = x.mul(y);
  }
  colorizer(maxIter, iter - 1, buffer, pixel);
}
withDecimalJs.render = function(maxIter, target, buffer) {
  const w = buffer.width, h = buffer.height;
  const tx = new Decimal(target.x), ty = new Decimal(target.y);
  const tdx = new Decimal(target.dx), tdy = new Decimal(target.dy);
  const tx0 = tx.sub(tdx), ty0 = ty.add(tdy);
  const four = new Decimal(4);
  const zero = new Decimal(0);
  let pixel = { id: 0 };
  for (let j = 0; j < h; j++) {
    const cy = ty0.sub(tdy.mul(2 * j).div(h));
    for (let i = 0; i < w; i++) {
      const cx = tx0.add(tdx.mul(2 * i).div(w));
      let iter = 0;
      let x = zero, y = zero;
      let xx = zero, xy = zero, yy = zero;
      while (iter++ < maxIter && xx.add(yy).lt(four)) {
        x = xx.sub(yy).add(cx);
        y = xy.add(xy).add(cy);
        xx = x.mul(x);
        yy = y.mul(y);
        xy = x.mul(y);
      }
      colorizer(maxIter, iter - 1, buffer, pixel);
    }
  }
};

function withBigNumberJs(maxIter, target, buffer, pixel) {
  let BN = BigNumber;
  let iter = 0;
  let x = new BN(0), y = new BN(0);
  let xx = new BN(0), xy = new BN(0), yy = new BN(0);
  let tx = new BN(target.x), ty = new BN(target.y);
  let tdx = new BN(target.dx), tdy = new BN(target.dy);
  let cx = tx.minus(tdx).plus(tdx.times(2 * pixel.i).div(buffer.width)).dp(DECIMAL_PLACES);
  let cy = ty.plus(tdy).minus(tdy.times(2 * pixel.j).div(buffer.height)).dp(DECIMAL_PLACES);
  let four = new BN(4);
  while (iter++ < maxIter && xx.plus(yy).lt(four)) {
    x = xx.minus(yy).plus(cx);
    y = xy.plus(xy).plus(cy);
    xx = x.times(x).dp(DECIMAL_PLACES);
    yy = y.times(y).dp(DECIMAL_PLACES);
    xy = x.times(y).dp(DECIMAL_PLACES);
  }
  colorizer(maxIter, iter - 1, buffer, pixel);
}
withBigNumberJs.render = function(maxIter, target, buffer) {
  const BN = BigNumber;
  const w = buffer.width, h = buffer.height;
  const tx = new BN(target.x), ty = new BN(target.y);
  const tdx = new BN(target.dx), tdy = new BN(target.dy);
  const tx0 = tx.minus(tdx), ty0 = ty.plus(tdy);
  const four = new BN(4);
  const zero = new BN(0);
  let pixel = { id: 0 };
  for (let j = 0; j < h; j++) {
    const cy = ty0.minus(tdy.times(2 * j).div(h)).dp(DECIMAL_PLACES);
    for (let i = 0; i < w; i++) {
      const cx = tx0.plus(tdx.times(2 * i).div(w)).dp(DECIMAL_PLACES);
      let iter = 0;
      let x = zero, y = zero;
      let xx = zero, xy = zero, yy = zero;
      while (iter++ < maxIter && xx.plus(yy).lt(four)) {
        x = xx.minus(yy).plus(cx);
        y = xy.plus(xy).plus(cy);
        xx = x.times(x).dp(DECIMAL_PLACES);
        yy = y.times(y).dp(DECIMAL_PLACES);
        xy = x.times(y).dp(DECIMAL_PLACES);
      }
      colorizer(maxIter, iter - 1, buffer, pixel);
    }
  }
};

function withBigJs(maxIter, target, buffer, pixel) {
  let iter = 0;
  let x = new Big(0), y = new Big(0);
  let xx = new Big(0), xy = new Big(0), yy = new Big(0);
  let tx = new Big(target.x), ty = new Big(target.y);
  let tdx = new Big(target.dx), tdy = new Big(target.dy);
  let cx = tx.sub(tdx).add(tdx.mul(2 * pixel.i).div(buffer.width)).round(DECIMAL_PLACES);
  let cy = ty.add(tdy).sub(tdy.mul(2 * pixel.j).div(buffer.height)).round(DECIMAL_PLACES);
  while (iter++ < maxIter && xx.add(yy).lt(4)) {
    x = xx.sub(yy).add(cx);
    y = xy.add(xy).add(cy);
    xx = x.mul(x).round(DECIMAL_PLACES);
    yy = y.mul(y).round(DECIMAL_PLACES);
    xy = x.mul(y).round(DECIMAL_PLACES);
  }
  colorizer(maxIter, iter - 1, buffer, pixel);
}
withBigJs.render = function(maxIter, target, buffer) {
  const w = buffer.width, h = buffer.height;
  const tx = new Big(target.x), ty = new Big(target.y);
  const tdx = new Big(target.dx), tdy = new Big(target.dy);
  const tx0 = tx.sub(tdx), ty0 = ty.add(tdy);
  let pixel = { id: 0 };
  for (let j = 0; j < h; j++) {
    const cy = ty0.sub(tdy.mul(2 * j).div(h)).round(DECIMAL_PLACES);
    for (let i = 0; i < w; i++) {
      const cx = tx0.add(tdx.mul(2 * i).div(w)).round(DECIMAL_PLACES);
      let iter = 0;
      let x = new Big(0), y = new Big(0);
      let xx = new Big(0), xy = new Big(0), yy = new Big(0);
      while (iter++ < maxIter && xx.add(yy).lt(4)) {
        x = xx.sub(yy).add(cx);
        y = xy.add(xy).add(cy);
        xx = x.mul(x).round(DECIMAL_PLACES);
        yy = y.mul(y).round(DECIMAL_PLACES);
        xy = x.mul(y).round(DECIMAL_PLACES);
      }
      colorizer(maxIter, iter - 1, buffer, pixel);
    }
  }
};

function fp(v) {
  if (v instanceof FixedPoint) return v;
  if (typeof v === 'number') {
    if (Number.isInteger(v)) return new FixedPoint(String(v));
    // Number.toFixed caps at 100 digits; FixedPoint.fromString pads the rest.
    return new FixedPoint(v.toFixed(Math.min(100, Math.max(FixedPoint._DP || 20, 20))));
  }
  return new FixedPoint(String(v));
}

function withFixedPoint(maxIter, target, buffer, pixel) {
  let iter = 0;
  let x = fp(0), y = fp(0);
  let xx = fp(0), xy = fp(0), yy = fp(0);
  let tx = fp(target.x), ty = fp(target.y);
  let tdx = fp(target.dx), tdy = fp(target.dy);
  let cx = tx.sub(tdx).add(tdx.mul(fp(2 * pixel.i)).div(fp(buffer.width)));
  let cy = ty.add(tdy).sub(tdy.mul(fp(2 * pixel.j)).div(fp(buffer.height)));
  let four = fp(4);
  while (iter++ < maxIter && xx.add(yy).lt(four)) {
    x = xx.sub(yy).add(cx);
    y = xy.add(xy).add(cy);
    xx = x.mul(x);
    yy = y.mul(y);
    xy = x.mul(y);
  }
  colorizer(maxIter, iter - 1, buffer, pixel);
}
withFixedPoint.render = function(maxIter, target, buffer) {
  const w = buffer.width, h = buffer.height;
  const tx = fp(target.x), ty = fp(target.y);
  const tdx = fp(target.dx), tdy = fp(target.dy);
  const tx0 = tx.sub(tdx), ty0 = ty.add(tdy);
  const four = fp(4);
  const zero = fp(0);
  let pixel = { id: 0 };
  for (let j = 0; j < h; j++) {
    const cy = ty0.sub(tdy.mul(fp(2 * j)).div(fp(h)));
    for (let i = 0; i < w; i++) {
      const cx = tx0.add(tdx.mul(fp(2 * i)).div(fp(w)));
      let iter = 0;
      let x = zero, y = zero;
      let xx = zero, xy = zero, yy = zero;
      while (iter++ < maxIter && xx.add(yy).lt(four)) {
        x = xx.sub(yy).add(cx);
        y = xy.add(xy).add(cy);
        xx = x.mul(x);
        yy = y.mul(y);
        xy = x.mul(y);
      }
      colorizer(maxIter, iter - 1, buffer, pixel);
    }
  }
};

function withBigFloat32(maxIter, target, buffer, pixel) {
  let BF = bigfloat.BigFloat32;
  let iter = 0;
  let x = new BF(0), y = new BF(0);
  let xx = new BF(0), xy = new BF(0), yy = new BF(0);
  let tx = new BF(target.x), ty = new BF(target.y);
  let tdx = new BF(target.dx), tdy = new BF(target.dy);
  let cx = tx.sub(tdx).add(tdx.mul(2 * pixel.i).mul(1/buffer.width)).round(DECIMAL_PLACES);
  let cy = ty.add(tdy).sub(tdy.mul(2 * pixel.j).mul(1/buffer.height)).round(DECIMAL_PLACES);
  let four = new BF(4);
  while (iter++ < maxIter && xx.add(yy).cmp(four) < 0) {
    x = xx.sub(yy).add(cx);
    y = xy.add(xy).add(cy);
    xx = x.mul(x).round(DECIMAL_PLACES);
    yy = y.mul(y).round(DECIMAL_PLACES);
    xy = x.mul(y).round(DECIMAL_PLACES);
  }
  colorizer(maxIter, iter - 1, buffer, pixel);
}
withBigFloat32.render = function(maxIter, target, buffer) {
  const BF = bigfloat.BigFloat32;
  const w = buffer.width, h = buffer.height;
  const invW = 1 / w, invH = 1 / h;
  const tx = new BF(target.x), ty = new BF(target.y);
  const tdx = new BF(target.dx), tdy = new BF(target.dy);
  const tx0 = tx.sub(tdx), ty0 = ty.add(tdy);
  const four = new BF(4);
  const zero = new BF(0);
  let pixel = { id: 0 };
  for (let j = 0; j < h; j++) {
    const cy = ty0.sub(tdy.mul(2 * j).mul(invH)).round(DECIMAL_PLACES);
    for (let i = 0; i < w; i++) {
      const cx = tx0.add(tdx.mul(2 * i).mul(invW)).round(DECIMAL_PLACES);
      let iter = 0;
      let x = zero, y = zero;
      let xx = zero, xy = zero, yy = zero;
      while (iter++ < maxIter && xx.add(yy).cmp(four) < 0) {
        x = xx.sub(yy).add(cx);
        y = xy.add(xy).add(cy);
        xx = x.mul(x).round(DECIMAL_PLACES);
        yy = y.mul(y).round(DECIMAL_PLACES);
        xy = x.mul(y).round(DECIMAL_PLACES);
      }
      colorizer(maxIter, iter - 1, buffer, pixel);
    }
  }
};

function withYaffleBigDecimal(maxIter, target, buffer, pixel) {
  const rounding = yaffleRounding;
  let iter = 0;
  let x = BigFloat.BigFloat(0), y = BigFloat.BigFloat(0);
  let xx = BigFloat.BigFloat(0), xy = BigFloat.BigFloat(0), yy = BigFloat.BigFloat(0);
  let tx = BigFloat.BigFloat(target.x), ty = BigFloat.BigFloat(target.y);
  let tdx = BigFloat.BigFloat(target.dx), tdy = BigFloat.BigFloat(target.dy);
  let cx = BigFloat.add(BigFloat.subtract(tx, tdx), BigFloat.divide(BigFloat.multiply(tdx, BigFloat.BigFloat(2 * pixel.i)), BigFloat.BigFloat(buffer.width), rounding));
  let cy = BigFloat.subtract(BigFloat.add(ty, tdy), BigFloat.divide(BigFloat.multiply(tdy, BigFloat.BigFloat(2 * pixel.j)), BigFloat.BigFloat(buffer.height), rounding));
  let four = BigFloat.BigFloat(4);
  while (iter++ < maxIter && BigFloat.lessThan(BigFloat.add(xx, yy), four)) {
    x = BigFloat.add(BigFloat.subtract(xx, yy), cx);
    y = BigFloat.add(BigFloat.add(xy, xy), cy);
    xx = BigFloat.multiply(x, x, rounding);
    yy = BigFloat.multiply(y, y, rounding);
    xy = BigFloat.multiply(x, y, rounding);
  }
  colorizer(maxIter, iter - 1, buffer, pixel);
}
withYaffleBigDecimal.render = function(maxIter, target, buffer) {
  const rounding = yaffleRounding;
  const BF = BigFloat;
  const w = buffer.width, h = buffer.height;
  const tx = BF.BigFloat(target.x), ty = BF.BigFloat(target.y);
  const tdx = BF.BigFloat(target.dx), tdy = BF.BigFloat(target.dy);
  const tx0 = BF.subtract(tx, tdx), ty0 = BF.add(ty, tdy);
  const W = BF.BigFloat(w), H = BF.BigFloat(h);
  const four = BF.BigFloat(4);
  const zero = BF.BigFloat(0);
  let pixel = { id: 0 };
  for (let j = 0; j < h; j++) {
    const cy = BF.subtract(ty0, BF.divide(BF.multiply(tdy, BF.BigFloat(2 * j)), H, rounding));
    for (let i = 0; i < w; i++) {
      const cx = BF.add(tx0, BF.divide(BF.multiply(tdx, BF.BigFloat(2 * i)), W, rounding));
      let iter = 0;
      let x = zero, y = zero;
      let xx = zero, xy = zero, yy = zero;
      while (iter++ < maxIter && BF.lessThan(BF.add(xx, yy), four)) {
        x = BF.add(BF.subtract(xx, yy), cx);
        y = BF.add(BF.add(xy, xy), cy);
        xx = BF.multiply(x, x, rounding);
        yy = BF.multiply(y, y, rounding);
        xy = BF.multiply(x, y, rounding);
      }
      colorizer(maxIter, iter - 1, buffer, pixel);
    }
  }
};

function withSrknzlBigDecimal(maxIter, target, buffer, pixel) {
  let BD = BigDecimalJs;
  let mc = bigDecimalMc;
  let iter = 0;
  let x = BD(0), y = BD(0);
  let xx = BD(0), xy = BD(0), yy = BD(0);
  let tx = BD(target.x), ty = BD(target.y);
  let tdx = BD(target.dx), tdy = BD(target.dy);
  let cx = tx.subtract(tdx).add(tdx.multiply(2 * pixel.i, mc).divideWithMathContext(buffer.width, mc));
  let cy = ty.add(tdy).subtract(tdy.multiply(2 * pixel.j, mc).divideWithMathContext(buffer.height, mc));
  let four = BD(4);
  while (iter++ < maxIter && xx.add(yy).compareTo(four) < 0) {
    x = xx.subtract(yy).add(cx);
    y = xy.add(xy).add(cy);
    xx = x.multiply(x, mc);
    yy = y.multiply(y, mc);
    xy = x.multiply(y, mc);
  }
  colorizer(maxIter, iter - 1, buffer, pixel);
}
withSrknzlBigDecimal.render = function(maxIter, target, buffer) {
  const BD = BigDecimalJs;
  const mc = bigDecimalMc;
  const w = buffer.width, h = buffer.height;
  const tx = BD(target.x), ty = BD(target.y);
  const tdx = BD(target.dx), tdy = BD(target.dy);
  const tx0 = tx.subtract(tdx), ty0 = ty.add(tdy);
  const four = BD(4);
  const zero = BD(0);
  let pixel = { id: 0 };
  for (let j = 0; j < h; j++) {
    const cy = ty0.subtract(tdy.multiply(2 * j, mc).divideWithMathContext(h, mc));
    for (let i = 0; i < w; i++) {
      const cx = tx0.add(tdx.multiply(2 * i, mc).divideWithMathContext(w, mc));
      let iter = 0;
      let x = zero, y = zero;
      let xx = zero, xy = zero, yy = zero;
      while (iter++ < maxIter && xx.add(yy).compareTo(four) < 0) {
        x = xx.subtract(yy).add(cx);
        y = xy.add(xy).add(cy);
        xx = x.multiply(x, mc);
        yy = y.multiply(y, mc);
        xy = x.multiply(y, mc);
      }
      colorizer(maxIter, iter - 1, buffer, pixel);
    }
  }
};

function withNaviaryBigDecimal(maxIter, target, buffer, pixel) {
  let iter = 0;
  let x = naviaryFromNumber(0), y = naviaryFromNumber(0);
  let xx = naviaryFromNumber(0), xy = naviaryFromNumber(0), yy = naviaryFromNumber(0);
  let tx = naviaryFromNumber(target.x), ty = naviaryFromNumber(target.y);
  let tdx = naviaryFromNumber(target.dx), tdy = naviaryFromNumber(target.dy);
  let cx = naviaryAdd(naviarySub(tx, tdx), naviaryDiv(naviaryMul(tdx, naviaryFromNumber(2 * pixel.i)), naviaryFromNumber(buffer.width)));
  let cy = naviarySub(naviaryAdd(ty, tdy), naviaryDiv(naviaryMul(tdy, naviaryFromNumber(2 * pixel.j)), naviaryFromNumber(buffer.height)));
  let four = naviaryFromNumber(4);
  while (iter++ < maxIter && naviaryCompare(naviaryAdd(xx, yy), four) < 0) {
    x = naviaryAdd(naviarySub(xx, yy), cx);
    y = naviaryAdd(naviaryAdd(xy, xy), cy);
    xx = naviaryMul(x, x);
    yy = naviaryMul(y, y);
    xy = naviaryMul(x, y);
  }
  colorizer(maxIter, iter - 1, buffer, pixel);
}
withNaviaryBigDecimal.render = function(maxIter, target, buffer) {
  const w = buffer.width, h = buffer.height;
  const tx = naviaryFromNumber(target.x), ty = naviaryFromNumber(target.y);
  const tdx = naviaryFromNumber(target.dx), tdy = naviaryFromNumber(target.dy);
  const tx0 = naviarySub(tx, tdx), ty0 = naviaryAdd(ty, tdy);
  const W = naviaryFromNumber(w), H = naviaryFromNumber(h);
  const four = naviaryFromNumber(4);
  const zero = naviaryFromNumber(0);
  let pixel = { id: 0 };
  for (let j = 0; j < h; j++) {
    const cy = naviarySub(ty0, naviaryDiv(naviaryMul(tdy, naviaryFromNumber(2 * j)), H));
    for (let i = 0; i < w; i++) {
      const cx = naviaryAdd(tx0, naviaryDiv(naviaryMul(tdx, naviaryFromNumber(2 * i)), W));
      let iter = 0;
      let x = zero, y = zero;
      let xx = zero, xy = zero, yy = zero;
      while (iter++ < maxIter && naviaryCompare(naviaryAdd(xx, yy), four) < 0) {
        x = naviaryAdd(naviarySub(xx, yy), cx);
        y = naviaryAdd(naviaryAdd(xy, xy), cy);
        xx = naviaryMul(x, x);
        yy = naviaryMul(y, y);
        xy = naviaryMul(x, y);
      }
      colorizer(maxIter, iter - 1, buffer, pixel);
    }
  }
};

function withGmpWasm() {}
withGmpWasm.render = function(maxIter, target, buffer) {
  renderWasm(mpfrWasm, maxIter, target, buffer);
};

function withLibbfWasm() {}
withLibbfWasm.render = function(maxIter, target, buffer) {
  renderWasm(libbfWasm, maxIter, target, buffer);
};

function withDashuWasm() {}
withDashuWasm.render = function(maxIter, target, buffer) {
  renderWasm(dashuWasm, maxIter, target, buffer);
};


/* mandelbrot drawing */

function colorizer(maxIter, iter, buffer, pixel) {
  const color = (iter == maxIter) ? 0 : 256 * (maxIter - (iter * 25) % maxIter) / maxIter;
  buffer.data[pixel.id++] = color;
  buffer.data[pixel.id++] = color;
  buffer.data[pixel.id++] = color;
  buffer.data[pixel.id++] = 255;
}

function mandelbrot(calculator, maxIter, target, buffer, pixel) {
  for (pixel.j = 0; pixel.j < buffer.height; pixel.j++) {
    for (pixel.i = 0; pixel.i < buffer.width; pixel.i++) {
      calculator(maxIter, target, buffer, pixel);
    }
  }
}

function mandelbrotSplitTest(calculator1, calculator2, maxIter, target, buffer, pixel) {
  for (pixel.j = 0; pixel.j < buffer.height; pixel.j++) {
    for (pixel.i = 0; pixel.i < buffer.width; pixel.i++) {
      if (pixel.i / buffer.width > pixel.j / buffer.height) {
        calculator1(maxIter, target, buffer, pixel);
      } else {
        calculator2(maxIter, target, buffer, pixel);
      }
    }
  }
}

function draw(calculator, maxIter, target) {
  let canvas = document.getElementById(calculator.name);
  let buffer = canvas.getContext('2d').createImageData(canvas.width, canvas.height);
  if (calculator.render) {
    calculator.render(maxIter, target, buffer);
  } else {
    let pixel = { i: 0, j: 0, id: 0 };
    mandelbrot(calculator, maxIter, target, buffer, pixel);
  }
  canvas.getContext('2d').putImageData(buffer, 0, 0);
}

function drawSplitTest(calc1, calc2, maxIter, target, splitDigits, selectedDigits) {
  let canvas = document.getElementById("split-test");
  let ctx = canvas.getContext('2d');
  let pixel = { i: 0, j: 0, id: 0 };
  let buffer = ctx.createImageData(canvas.width, canvas.height);
  mandelbrotSplitTest(calc1, calc2, maxIter, target, buffer, pixel);
  ctx.putImageData(buffer, 0, 0);
  ctx.beginPath();
  ctx.moveTo(0,0);
  ctx.lineTo(buffer.width, buffer.height);
  ctx.stroke();
  ctx.font = 'bold 14px Open Sans';
  ctx.fillStyle = '#FFF';
  const jamparyLabel = splitDigits != null && selectedDigits != null && splitDigits < selectedDigits
    ? calc1.name.slice(4) + ' ' + splitDigits + 'd'
    : calc1.name.slice(4);
  ctx.fillText(jamparyLabel, canvas.width - (jamparyLabel.length > 8 ? 108 : 63), 15);
  ctx.fillText(calc2.name.slice(4), 6, canvas.height - 8);
}

function showTextResults(calculators) {
  const rows = calculators.map(calc => ({
    name: calc.name.slice(4),
    digits: calc.digits || window.JamparyGrades.gradeLabel(calc.name.slice(4)),
    ms: calc.benchmark
  })).sort((a, b) => {
    const aDone = typeof a.ms === 'number';
    const bDone = typeof b.ms === 'number';
    if (aDone && bDone) return a.ms - b.ms;
    if (aDone) return -1;
    if (bDone) return 1;
    if (a.ms == null && b.ms != null) return 1;
    if (b.ms == null && a.ms != null) return -1;
    return 0;
  });
  const timed = rows.filter(row => typeof row.ms === 'number');
  const fastest = (timed[0] && timed[0].ms) || 1;
  const nameWidth = Math.max(7, ...rows.map(row => row.name.length));
  const lines = [
    'library'.padEnd(nameWidth) + '  digits   ms/frame   vs fastest',
    ...rows.map(row =>
      row.name.padEnd(nameWidth) +
      String(row.digits).padStart(7) +
      (row.ms == null ? '-'.padStart(11) : typeof row.ms !== 'number' ? '...'.padStart(11) : row.ms.toFixed(3).padStart(11)) +
      (row.ms == null ? '-'.padStart(10) : typeof row.ms !== 'number' ? '...'.padStart(10) : (row.ms / fastest).toFixed(2).padStart(10)) +
      (typeof row.ms === 'number' ? 'x' : '')
    )
  ];
  const el = document.getElementById('bench-results');
  el.textContent = lines.join('\n');
  el.style.display = 'block';
}

/* chart drawing */

function drawCharts(calculators) {
  google.charts.load('current', {'packages':['bar']});
  google.charts.setOnLoadCallback(drawChart);
  function drawChart() {
    let array = [['', 'ms']];
    calculators.forEach(calc => {
      if (typeof calc.benchmark === 'number') array.push([ calc.name.slice(4), calc.benchmark]);
    });
    let data = google.visualization.arrayToDataTable(array);
    let options = {
      //title: 'Mandelbrot benchmark (ms)',
      bars: 'horizontal'
    };
    let chart = new google.charts.Bar(document.getElementById('bar-chart'));
    chart.draw(data, google.charts.Bar.convertOptions(options));
  };
}
