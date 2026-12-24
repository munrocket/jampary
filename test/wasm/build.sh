#!/bin/bash
# Rebuild WASM Mandelbrot modules from test/third_party libraries,
# linked against wasi-libc and compiler-rt.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")" && pwd)"
REPO="$(cd "$ROOT/../.." && pwd)"
THIRD="$REPO/test/third_party"
CLANG="${CLANG:-/opt/homebrew/opt/llvm/bin/clang}"
BUILD="${BUILD:-$ROOT/.build}"
JOBS="${JOBS:-$(sysctl -n hw.ncpu 2>/dev/null || echo 4)}"

if [ ! -f "$THIRD/libbf/libbf.c" ] || [ ! -f "$THIRD/gmp/configure.ac" ] || [ ! -f "$THIRD/mpfr/src/mpfr.h" ] \
   || [ ! -f "$THIRD/dashu/float/Cargo.toml" ]; then
  echo "Initialize submodules first: git submodule update --init --recursive" >&2
  exit 1
fi

export PATH="/opt/homebrew/opt/libtool/libexec/gnubin:/opt/homebrew/bin:/opt/homebrew/opt/llvm/bin:$PATH"

# dashu-float Mandelbrot (Rust -> wasm32-unknown-unknown)
(
  cd "$ROOT/dashu"
  # Keep artifacts next to the crate (ignore inherited CARGO_TARGET_DIR).
  unset CARGO_TARGET_DIR
  export CARGO_TARGET_DIR="$ROOT/dashu/target"
  cargo build --release --target wasm32-unknown-unknown
  cp "$CARGO_TARGET_DIR/wasm32-unknown-unknown/release/dashu_mandelbrot.wasm" "$ROOT/dashu.wasm"
)
echo "built $ROOT/dashu.wasm"

rm -rf "$BUILD"
mkdir -p "$BUILD"

WASI_CFLAGS="-O3 -D_WASI_EMULATED_SIGNAL -D_WASI_EMULATED_PROCESS_CLOCKS -D_WASI_EMULATED_GETPID -D_WASI_EMULATED_MMAN"
CC=("$CLANG" --target=wasm32-wasip1 -O3 -D_WASI_EMULATED_SIGNAL -D_WASI_EMULATED_PROCESS_CLOCKS -D_WASI_EMULATED_GETPID -D_WASI_EMULATED_MMAN)
LINK=("$CLANG" --target=wasm32-wasip1 -O3 -mexec-model=reactor
      -Wl,--export=mandelbrot -Wl,--export=pixels
      -Wl,--export=str_buf -Wl,--export=bench_init -Wl,--export=bench_op
      -Wl,--export=pi_buf -Wl,--export=chudnovsky_pi
      -Wl,--export=eval_buf -Wl,--export=smoke_eval -Wl,--export=smoke_check
      -Wl,--export-memory
      -lm -lwasi-emulated-signal -lwasi-emulated-process-clocks
      -lwasi-emulated-getpid -lwasi-emulated-mman)

"${CC[@]}" -I"$THIRD/libbf" -c "$THIRD/libbf/libbf.c" -o "$BUILD/libbf.o"
"${CC[@]}" -I"$THIRD/libbf" -c "$THIRD/libbf/cutils.c" -o "$BUILD/cutils.o"
"${CC[@]}" -DUSE_LIBBF -I"$THIRD/libbf" -c "$ROOT/mandelbrot.c" -o "$BUILD/mandelbrot_libbf.o"
"${LINK[@]}" "$BUILD/libbf.o" "$BUILD/cutils.o" "$BUILD/mandelbrot_libbf.o" -o "$ROOT/libbf.wasm"
echo "built $ROOT/libbf.wasm"

cat > "$BUILD/wasi-cc" << EOF
#!/bin/sh
exec "$CLANG" --target=wasm32-wasip1 "\$@"
EOF
chmod +x "$BUILD/wasi-cc"

GMP="$BUILD/gmp"
mkdir -p "$GMP"
rsync -a --exclude .git "$THIRD/gmp/" "$GMP/"
(
  cd "$GMP"
  chmod +x config.sub config.guess 2>/dev/null || true
  autoreconf -fi -I . >/dev/null
  chmod +x config.sub config.guess configfsf.sub configfsf.guess 2>/dev/null || true
  CC="$BUILD/wasi-cc" \
  CFLAGS="$WASI_CFLAGS" \
  LIBS="-lwasi-emulated-signal -lwasi-emulated-process-clocks -lwasi-emulated-getpid -lwasi-emulated-mman -lm" \
  AR=/opt/homebrew/opt/llvm/bin/llvm-ar \
  RANLIB=/opt/homebrew/opt/llvm/bin/llvm-ranlib \
  NM=/opt/homebrew/opt/llvm/bin/llvm-nm \
  ./configure --host=wasm32-wasi --disable-assembly --disable-shared --enable-static \
    --prefix="$BUILD/gmp-prefix" >/dev/null
  make fac_table.h sieve_table.h fib_table.h mp_bases.h trialdivtab.h \
    mpn/fib_table.c mpn/mp_bases.c mpn/perfsqr.h mpn/jacobitab.h >/dev/null
  for dir in mpn mpz mpq mpf printf scanf rand; do
    make -C "$dir" -j"$JOBS" >/dev/null
  done
  make -j"$JOBS" libgmp.la >/dev/null
  make install MAKEINFO=true >/dev/null
)

MPFR="$BUILD/mpfr"
mkdir -p "$MPFR"
rsync -a --exclude .git "$THIRD/mpfr/" "$MPFR/"
(
  cd "$MPFR"
  ./autogen.sh >/dev/null
  CC="$BUILD/wasi-cc" \
  CFLAGS="$WASI_CFLAGS" \
  LIBS="-lwasi-emulated-signal -lwasi-emulated-process-clocks -lwasi-emulated-getpid -lwasi-emulated-mman -lm" \
  AR=/opt/homebrew/opt/llvm/bin/llvm-ar \
  RANLIB=/opt/homebrew/opt/llvm/bin/llvm-ranlib \
  ./configure --host=wasm32-wasi --disable-shared --enable-static \
    --with-gmp="$BUILD/gmp-prefix" --prefix="$BUILD/mpfr-prefix" >/dev/null
  make -j"$JOBS" MAKEINFO=true >/dev/null
  make install MAKEINFO=true >/dev/null
)

"${CC[@]}" -I"$BUILD/gmp-prefix/include" -I"$BUILD/mpfr-prefix/include" \
  -c "$ROOT/mandelbrot.c" -o "$BUILD/mandelbrot_mpfr.o"
"${LINK[@]}" "$BUILD/mandelbrot_mpfr.o" \
  "$BUILD/mpfr-prefix/lib/libmpfr.a" "$BUILD/gmp-prefix/lib/libgmp.a" \
  -o "$ROOT/mpfr.wasm"
echo "built $ROOT/mpfr.wasm"
