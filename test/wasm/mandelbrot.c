#include <stdint.h>

#ifdef USE_LIBBF
#include "libbf.h"
#include <stdlib.h>
#else
#include "gmp.h"
#include "mpfr.h"
#endif

#define MAX_W 512
#define MAX_H 512
#define BENCH_N 64
#define BENCH_STRIDE 128

static unsigned char pixel_buf[MAX_W * MAX_H * 4];
static char bench_str_buf[BENCH_N * BENCH_STRIDE];
static volatile long bench_sink;

static int prec_bits(int decimal_places) {
  return (int)(decimal_places * 3.3219280948873626 + 0.999999);
}

static void colorize(int maxIter, int iter, int id) {
  int color = (iter == maxIter) ? 0 : (int)(256.0 * (maxIter - (iter * 25) % maxIter) / maxIter);
  if (color < 0) color = 0;
  if (color > 255) color = 255;
  pixel_buf[id] = pixel_buf[id + 1] = pixel_buf[id + 2] = (unsigned char)color;
  pixel_buf[id + 3] = 255;
}

__attribute__((export_name("pixels")))
unsigned char *pixels(void) { return pixel_buf; }

__attribute__((export_name("str_buf")))
char *str_buf(void) { return bench_str_buf; }

#ifdef USE_LIBBF

static bf_context_t ctx;
static int ctx_ready;
static bf_t x, y, xx, xy, yy, tx, ty, tdx, tdy, cx, cy, tmp, tmp2, sum, four, width_bf, height_bf;
static int vars_ready;

static void *bf_realloc_fn(void *opaque, void *ptr, size_t size) {
  (void)opaque;
  if (size == 0) {
    free(ptr);
    return 0;
  }
  return realloc(ptr, size);
}

static void ensure_vars(void) {
  if (vars_ready) return;
  bf_init(&ctx, &x); bf_init(&ctx, &y);
  bf_init(&ctx, &xx); bf_init(&ctx, &xy); bf_init(&ctx, &yy);
  bf_init(&ctx, &tx); bf_init(&ctx, &ty);
  bf_init(&ctx, &tdx); bf_init(&ctx, &tdy);
  bf_init(&ctx, &cx); bf_init(&ctx, &cy);
  bf_init(&ctx, &tmp); bf_init(&ctx, &tmp2);
  bf_init(&ctx, &sum); bf_init(&ctx, &four);
  bf_init(&ctx, &width_bf); bf_init(&ctx, &height_bf);
  vars_ready = 1;
}

__attribute__((export_name("mandelbrot")))
void mandelbrot(int width, int height, int maxIter,
                double txv, double tyv, double tdxv, double tdyv,
                int decimal_places) {
  if (!ctx_ready) {
    bf_context_init(&ctx, bf_realloc_fn, 0);
    ctx_ready = 1;
  }
  ensure_vars();
  limb_t prec = (limb_t)prec_bits(decimal_places);
  bf_flags_t flags = BF_RNDN;

  bf_set_ui(&four, 4);
  bf_set_float64(&tx, txv);
  bf_set_float64(&ty, tyv);
  bf_set_float64(&tdx, tdxv);
  bf_set_float64(&tdy, tdyv);
  bf_set_ui(&width_bf, (uint64_t)width);
  bf_set_ui(&height_bf, (uint64_t)height);

  /* tx0 = tx - tdx, ty0 = ty + tdy — reused for every pixel */
  bf_sub(&tmp, &tx, &tdx, prec, flags);
  bf_set(&tx, &tmp);
  bf_add(&tmp, &ty, &tdy, prec, flags);
  bf_set(&ty, &tmp);

  int id = 0;
  for (int j = 0; j < height; j++) {
    bf_mul_ui(&tmp2, &tdy, (uint64_t)(2 * j), prec, flags);
    bf_div(&tmp2, &tmp2, &height_bf, prec, flags);
    bf_sub(&cy, &ty, &tmp2, prec, flags);

    for (int i = 0; i < width; i++) {
      bf_mul_ui(&tmp2, &tdx, (uint64_t)(2 * i), prec, flags);
      bf_div(&tmp2, &tmp2, &width_bf, prec, flags);
      bf_add(&cx, &tx, &tmp2, prec, flags);

      bf_set_zero(&x, 0);
      bf_set_zero(&y, 0);
      bf_set_zero(&xx, 0);
      bf_set_zero(&xy, 0);
      bf_set_zero(&yy, 0);

      int iter = 0;
      for (;;) {
        bf_add(&sum, &xx, &yy, prec, flags);
        int inside = bf_cmp_lt(&sum, &four);
        if (!(iter++ < maxIter && inside)) break;
        bf_sub(&tmp, &xx, &yy, prec, flags);
        bf_add(&x, &tmp, &cx, prec, flags);
        bf_add(&tmp, &xy, &xy, prec, flags);
        bf_add(&y, &tmp, &cy, prec, flags);
        bf_mul(&xx, &x, &x, prec, flags);
        bf_mul(&yy, &y, &y, prec, flags);
        bf_mul(&xy, &x, &y, prec, flags);
      }
      colorize(maxIter, iter - 1, id);
      id += 4;
    }
  }
}

static bf_t bench_pool[BENCH_N];
static bf_t bench_out;
static int bench_ready;
static int bench_count;
static limb_t bench_prec;

__attribute__((export_name("bench_init")))
void bench_init(int count, int decimal_places) {
  if (!ctx_ready) {
    bf_context_init(&ctx, bf_realloc_fn, 0);
    ctx_ready = 1;
  }
  if (!bench_ready) {
    for (int i = 0; i < BENCH_N; i++) bf_init(&ctx, &bench_pool[i]);
    bf_init(&ctx, &bench_out);
    bench_ready = 1;
  }
  if (count > BENCH_N) count = BENCH_N;
  bench_count = count;
  bench_prec = (limb_t)prec_bits(decimal_places);
  for (int i = 0; i < count; i++) {
    bf_atof(&bench_pool[i], &bench_str_buf[i * BENCH_STRIDE], 0, 10, bench_prec, BF_RNDN);
  }
}

__attribute__((export_name("bench_op")))
double bench_op(int op_id, int iters) {
  limb_t prec = bench_prec;
  bf_flags_t flags = BF_RNDN;
  int mask = bench_count - 1;
  long sink = 0;
  for (int k = 0; k < iters; k++) {
    int i = k & mask;
    int j = (k + 17) & mask;
    if (op_id == 0) {
      bf_add(&bench_out, &bench_pool[i], &bench_pool[j], prec, flags);
    } else if (op_id == 1) {
      bf_sub(&bench_out, &bench_pool[i], &bench_pool[j], prec, flags);
    } else if (op_id == 2) {
      bf_mul(&bench_out, &bench_pool[i], &bench_pool[j], prec, flags);
    } else if (op_id == 3) {
      bf_div(&bench_out, &bench_pool[i], &bench_pool[j], prec, flags);
    } else {
      bf_atof(&bench_out, &bench_str_buf[i * BENCH_STRIDE], 0, 10, prec, flags);
    }
    sink += (long)bench_out.expn + (bench_out.len ? (long)bench_out.tab[0] : 0);
  }
  bench_sink = sink;
  double res = 0.0;
  bf_get_float64(&bench_out, &res, BF_RNDN);
  return res;
}

#else

static mpfr_t x, y, xx, xy, yy, tx, ty, tdx, tdy, cx, cy, tmp, tmp2, sum, four;
static mpfr_prec_t vars_prec;
static int vars_ready;

static void ensure_vars(mpfr_prec_t prec) {
  if (!vars_ready) {
    mpfr_inits2(prec, x, y, xx, xy, yy, tx, ty, tdx, tdy, cx, cy, tmp, tmp2, sum, four, (mpfr_ptr)0);
    vars_ready = 1;
    vars_prec = prec;
    return;
  }
  if (vars_prec == prec) return;
  mpfr_set_prec(x, prec); mpfr_set_prec(y, prec);
  mpfr_set_prec(xx, prec); mpfr_set_prec(xy, prec); mpfr_set_prec(yy, prec);
  mpfr_set_prec(tx, prec); mpfr_set_prec(ty, prec);
  mpfr_set_prec(tdx, prec); mpfr_set_prec(tdy, prec);
  mpfr_set_prec(cx, prec); mpfr_set_prec(cy, prec);
  mpfr_set_prec(tmp, prec); mpfr_set_prec(tmp2, prec);
  mpfr_set_prec(sum, prec); mpfr_set_prec(four, prec);
  vars_prec = prec;
}

__attribute__((export_name("mandelbrot")))
void mandelbrot(int width, int height, int maxIter,
                double txv, double tyv, double tdxv, double tdyv,
                int decimal_places) {
  mpfr_prec_t prec = (mpfr_prec_t)prec_bits(decimal_places);
  ensure_vars(prec);
  mpfr_set_ui(four, 4, MPFR_RNDN);
  mpfr_set_d(tx, txv, MPFR_RNDN);
  mpfr_set_d(ty, tyv, MPFR_RNDN);
  mpfr_set_d(tdx, tdxv, MPFR_RNDN);
  mpfr_set_d(tdy, tdyv, MPFR_RNDN);

  /* tx0 = tx - tdx, ty0 = ty + tdy */
  mpfr_sub(tmp, tx, tdx, MPFR_RNDN);
  mpfr_set(tx, tmp, MPFR_RNDN);
  mpfr_add(tmp, ty, tdy, MPFR_RNDN);
  mpfr_set(ty, tmp, MPFR_RNDN);

  int id = 0;
  for (int j = 0; j < height; j++) {
    mpfr_mul_ui(tmp2, tdy, (unsigned long)(2 * j), MPFR_RNDN);
    mpfr_div_ui(tmp2, tmp2, (unsigned long)height, MPFR_RNDN);
    mpfr_sub(cy, ty, tmp2, MPFR_RNDN);

    for (int i = 0; i < width; i++) {
      mpfr_mul_ui(tmp2, tdx, (unsigned long)(2 * i), MPFR_RNDN);
      mpfr_div_ui(tmp2, tmp2, (unsigned long)width, MPFR_RNDN);
      mpfr_add(cx, tx, tmp2, MPFR_RNDN);

      mpfr_set_ui(x, 0, MPFR_RNDN);
      mpfr_set_ui(y, 0, MPFR_RNDN);
      mpfr_set_ui(xx, 0, MPFR_RNDN);
      mpfr_set_ui(xy, 0, MPFR_RNDN);
      mpfr_set_ui(yy, 0, MPFR_RNDN);

      int iter = 0;
      for (;;) {
        mpfr_add(sum, xx, yy, MPFR_RNDN);
        int inside = mpfr_cmp(sum, four) < 0;
        if (!(iter++ < maxIter && inside)) break;
        mpfr_sub(tmp, xx, yy, MPFR_RNDN);
        mpfr_add(x, tmp, cx, MPFR_RNDN);
        mpfr_add(tmp, xy, xy, MPFR_RNDN);
        mpfr_add(y, tmp, cy, MPFR_RNDN);
        mpfr_mul(xx, x, x, MPFR_RNDN);
        mpfr_mul(yy, y, y, MPFR_RNDN);
        mpfr_mul(xy, x, y, MPFR_RNDN);
      }
      colorize(maxIter, iter - 1, id);
      id += 4;
    }
  }
}

static mpfr_t bench_pool[BENCH_N];
static mpfr_t bench_out;
static int bench_ready;
static int bench_count;
static mpfr_prec_t bench_prec;

__attribute__((export_name("bench_init")))
void bench_init(int count, int decimal_places) {
  mpfr_prec_t prec = (mpfr_prec_t)prec_bits(decimal_places);
  if (!bench_ready) {
    for (int i = 0; i < BENCH_N; i++) mpfr_init2(bench_pool[i], prec);
    mpfr_init2(bench_out, prec);
    bench_ready = 1;
    bench_prec = prec;
  } else if (bench_prec != prec) {
    for (int i = 0; i < BENCH_N; i++) mpfr_set_prec(bench_pool[i], prec);
    mpfr_set_prec(bench_out, prec);
    bench_prec = prec;
  }
  if (count > BENCH_N) count = BENCH_N;
  bench_count = count;
  for (int i = 0; i < count; i++) {
    mpfr_set_str(bench_pool[i], &bench_str_buf[i * BENCH_STRIDE], 10, MPFR_RNDN);
  }
}

__attribute__((export_name("bench_op")))
double bench_op(int op_id, int iters) {
  int mask = bench_count - 1;
  long sink = 0;
  for (int k = 0; k < iters; k++) {
    int i = k & mask;
    int j = (k + 17) & mask;
    if (op_id == 0) {
      mpfr_add(bench_out, bench_pool[i], bench_pool[j], MPFR_RNDN);
    } else if (op_id == 1) {
      mpfr_sub(bench_out, bench_pool[i], bench_pool[j], MPFR_RNDN);
    } else if (op_id == 2) {
      mpfr_mul(bench_out, bench_pool[i], bench_pool[j], MPFR_RNDN);
    } else if (op_id == 3) {
      mpfr_div(bench_out, bench_pool[i], bench_pool[j], MPFR_RNDN);
    } else {
      mpfr_set_str(bench_out, &bench_str_buf[i * BENCH_STRIDE], 10, MPFR_RNDN);
    }
    sink += (long)bench_out->_mpfr_exp;
  }
  bench_sink = sink;
  return mpfr_get_d(bench_out, MPFR_RNDN);
}

#endif
