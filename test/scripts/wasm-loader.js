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

async function readWasmBytes(url) {
  if (typeof process !== 'undefined' && process.versions && process.versions.node) {
    const { readFile } = await import('node:fs/promises');
    return readFile(url);
  }
  const res = await fetch(url);
  return res.arrayBuffer();
}

export async function loadWasm(file, { wasi = true } = {}) {
  const bytes = await readWasmBytes(new URL('../wasm/' + file, import.meta.url));
  let memory;
  const imports = wasi ? { wasi_snapshot_preview1: wasiImports(() => memory) } : {};
  const { instance } = await WebAssembly.instantiate(bytes, imports);
  memory = instance.exports.memory;
  if (instance.exports._initialize) instance.exports._initialize();
  return instance.exports;
}

export async function loadAllWasm() {
  const [mpfr, libbf, dashu] = await Promise.all([
    loadWasm('mpfr.wasm'),
    loadWasm('libbf.wasm'),
    loadWasm('dashu.wasm', { wasi: false })
  ]);
  return { mpfr, libbf, dashu };
}

const textDecoder = new TextDecoder();
const textEncoder = new TextEncoder();
const EVAL_SLOT_SIZE = 8192;

export const MPFR_OP = Object.freeze({
  add: 0,
  sub: 1,
  mul: 2,
  div: 3,
  parse: 4,
  sqrt: 5,
  sin: 6,
  cos: 7,
  exp: 8,
  log: 9,
  pow: 10,
  sqr: 11,
  inv: 12,
  abs: 13,
  neg: 14,
  max: 15,
  min: 16,
  constOne: 17,
  constPi: 18,
  constE: 19,
  constLn2: 20,
  cmp: 21,
  sgn: 22,
  addNumber: 23,
  subNumber: 24,
  mulNumber: 25,
  divNumber: 26,
  frexpM: 27,
  frexpE: 28,
  log10Abs: 29,
  csqrAddRe: 30,
  csqrAddIm: 31,
  scale2ExpInt: 32,
  toF64: 33,
});

export function runWasmPi(exports, digits, guard) {
  const len = exports.chudnovsky_pi(digits, guard);
  const ptr = exports.pi_buf();
  return textDecoder.decode(new Uint8Array(exports.memory.buffer, ptr, len));
}

export async function loadMpfrOracle() {
  const exports = await loadWasm('mpfr.wasm');
  const base = exports.eval_buf();

  function writeSlot(slot, text) {
    const encoded = textEncoder.encode(String(text));
    if (encoded.length >= EVAL_SLOT_SIZE) {
      throw new RangeError(`MPFR slot overflow: ${encoded.length} >= ${EVAL_SLOT_SIZE}`);
    }
    const mem = new Uint8Array(exports.memory.buffer);
    const offset = base + slot * EVAL_SLOT_SIZE;
    mem.set(encoded, offset);
    mem[offset + encoded.length] = 0;
  }

  function evalOp(opId, args = [], digits = 56, guard = 48) {
    for (let i = 0; i < args.length && i < 3; i++) {
      if (args[i] !== undefined && args[i] !== null) writeSlot(i, args[i]);
    }
    const len = exports.smoke_eval(opId, digits + guard, digits + 12);
    if (len < 0) throw new Error(`MPFR smoke_eval failed (op=${opId})`);
    const offset = base + 4 * EVAL_SLOT_SIZE;
    return textDecoder.decode(new Uint8Array(exports.memory.buffer, offset, len));
  }

  function check(opId, args, gotStr, digits = 56, { scaled = 0, guard = 48 } = {}) {
    const ref = evalOp(opId, args, digits, guard);
    writeSlot(3, gotStr);
    const accDigits = exports.smoke_check(digits + guard, scaled ? 1 : 0);
    return { ref, got: String(gotStr), accDigits };
  }

  return { exports, evalOp, check };
}
