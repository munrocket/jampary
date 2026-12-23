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

export async function loadWasm(file, { wasi = true } = {}) {
  const res = await fetch(new URL('../wasm/' + file, import.meta.url));
  const bytes = await res.arrayBuffer();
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

export function runWasmPi(exports, digits, guard) {
  const len = exports.chudnovsky_pi(digits, guard);
  const ptr = exports.pi_buf();
  return textDecoder.decode(new Uint8Array(exports.memory.buffer, ptr, len));
}
