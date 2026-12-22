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
#define BENCH_STRIDE 1024
#define PI_BUF_SIZE 36000

static unsigned char pixel_buf[MAX_W * MAX_H * 4];
static char bench_str_buf[BENCH_N * BENCH_STRIDE];
static char pi_str_buf[PI_BUF_SIZE];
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

__attribute__((export_name("pi_buf")))
char *pi_buf(void) { return pi_str_buf; }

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
static bf_t bench_zy, bench_t1, bench_t2;
static int bench_ready;
static int bench_count;
static int bench_digits;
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
    bf_init(&ctx, &bench_zy);
    bf_init(&ctx, &bench_t1);
    bf_init(&ctx, &bench_t2);
    bench_ready = 1;
  }
  if (count > BENCH_N) count = BENCH_N;
  bench_count = count;
  bench_digits = decimal_places;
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
    } else if (op_id == 4) {
      bf_atof(&bench_out, &bench_str_buf[i * BENCH_STRIDE], 0, 10, prec, flags);
    } else if (op_id == 5) {
      size_t len = 0;
      char *text = bf_ftoa(&len, &bench_pool[i], 10, bench_digits, BF_FTOA_FORMAT_FRAC | BF_RNDN);
      sink += text ? (long)len + (long)text[0] : 0;
      free(text);
      bf_set(&bench_out, &bench_pool[i]);
    } else if (op_id == 6) {
      bf_sin(&bench_out, &bench_pool[i], prec, flags);
    } else if (op_id == 7) {
      bf_cos(&bench_out, &bench_pool[i], prec, flags);
    } else if (op_id == 8) {
      bf_exp(&bench_out, &bench_pool[i], prec, flags);
    } else if (op_id == 9) {
      bf_log(&bench_out, &bench_pool[i], prec, flags);
    } else if (op_id == 10) {
      bf_pow(&bench_out, &bench_pool[i], &bench_pool[j], prec, flags);
    } else {
      bf_set(&bench_out, &bench_pool[i]);
    }
    sink += (long)bench_out.expn + (bench_out.len ? (long)bench_out.tab[0] : 0);
  }
  bench_sink = sink;
  double res = 0.0;
  bf_get_float64(&bench_out, &res, BF_RNDN);
  return res;
}

__attribute__((export_name("chudnovsky_pi")))
int chudnovsky_pi(int digits, int guard) {
  if (!ctx_ready) {
    bf_context_init(&ctx, bf_realloc_fn, 0);
    ctx_ready = 1;
  }
  if (digits < 1) digits = 1;
  if (digits > PI_BUF_SIZE - 64) digits = PI_BUF_SIZE - 64;
  int work = digits + guard;
  limb_t prec = (limb_t)prec_bits(work) + 16;
  bf_flags_t flags = BF_RNDN;
  int terms = (digits + 13) / 14 + 2;

  bf_t sum, m, l, xv, c, term, t1, den, pi;
  bf_init(&ctx, &sum); bf_init(&ctx, &m); bf_init(&ctx, &l);
  bf_init(&ctx, &xv); bf_init(&ctx, &c); bf_init(&ctx, &term);
  bf_init(&ctx, &t1); bf_init(&ctx, &den); bf_init(&ctx, &pi);

  bf_set_zero(&sum, 0);
  bf_set_ui(&m, 1);
  bf_set_ui(&l, 13591409ULL);
  bf_set_ui(&xv, 1);
  bf_set_ui(&c, 10939058860032000ULL);

  for (int k = 0; k < terms; k++) {
    bf_mul(&t1, &m, &l, prec, flags);
    bf_div(&term, &t1, &xv, prec, flags);
    if (k == 0) {
      bf_set(&sum, &term);
    } else if (k & 1) {
      bf_sub(&t1, &sum, &term, prec, flags);
      bf_set(&sum, &t1);
    } else {
      bf_add(&t1, &sum, &term, prec, flags);
      bf_set(&sum, &t1);
    }
    uint64_t kk = (uint64_t)(k + 1);
    uint64_t num = (6 * kk - 5) * (2 * kk - 1) * (6 * kk - 1);
    bf_mul_ui(&t1, &m, num, prec, flags);
    bf_set_ui(&den, kk * kk * kk);
    bf_div(&m, &t1, &den, prec, flags);
    bf_add_si(&t1, &l, 545140134LL, prec, flags);
    bf_set(&l, &t1);
    bf_mul(&t1, &xv, &c, prec, flags);
    bf_set(&xv, &t1);
  }

  bf_set_ui(&t1, 10005ULL);
  bf_sqrt(&term, &t1, prec, flags);
  bf_mul_ui(&t1, &term, 426880ULL, prec, flags);
  bf_div(&pi, &t1, &sum, prec, flags);

  size_t len = 0;
  char *text = bf_ftoa(&len, &pi, 10, (size_t)(digits + 16), BF_FTOA_FORMAT_FRAC | BF_RNDN);
  int out_len = 0;
  if (text) {
    out_len = (int)len;
    if (out_len > PI_BUF_SIZE - 1) out_len = PI_BUF_SIZE - 1;
    for (int i = 0; i < out_len; i++) pi_str_buf[i] = text[i];
    pi_str_buf[out_len] = 0;
    free(text);
  } else {
    pi_str_buf[0] = 0;
  }

  bf_delete(&sum); bf_delete(&m); bf_delete(&l);
  bf_delete(&xv); bf_delete(&c); bf_delete(&term);
  bf_delete(&t1); bf_delete(&den); bf_delete(&pi);
  return out_len;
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
static mpfr_t bench_zy, bench_t1, bench_t2;
static int bench_ready;
static int bench_count;
static int bench_digits;
static mpfr_prec_t bench_prec;

__attribute__((export_name("bench_init")))
void bench_init(int count, int decimal_places) {
  mpfr_prec_t prec = (mpfr_prec_t)prec_bits(decimal_places);
  if (!bench_ready) {
    for (int i = 0; i < BENCH_N; i++) mpfr_init2(bench_pool[i], prec);
    mpfr_init2(bench_out, prec);
    mpfr_init2(bench_zy, prec);
    mpfr_init2(bench_t1, prec);
    mpfr_init2(bench_t2, prec);
    bench_ready = 1;
    bench_prec = prec;
  } else if (bench_prec != prec) {
    for (int i = 0; i < BENCH_N; i++) mpfr_set_prec(bench_pool[i], prec);
    mpfr_set_prec(bench_out, prec);
    mpfr_set_prec(bench_zy, prec);
    mpfr_set_prec(bench_t1, prec);
    mpfr_set_prec(bench_t2, prec);
    bench_prec = prec;
  }
  if (count > BENCH_N) count = BENCH_N;
  bench_count = count;
  bench_digits = decimal_places;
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
    } else if (op_id == 4) {
      mpfr_set_str(bench_out, &bench_str_buf[i * BENCH_STRIDE], 10, MPFR_RNDN);
    } else if (op_id == 5) {
      mpfr_exp_t exp = 0;
      char *text = mpfr_get_str(0, &exp, 10, (size_t)bench_digits, bench_pool[i], MPFR_RNDN);
      sink += text ? (long)text[0] + (long)exp : 0;
      mpfr_free_str(text);
      mpfr_set(bench_out, bench_pool[i], MPFR_RNDN);
    } else if (op_id == 6) {
      mpfr_sin(bench_out, bench_pool[i], MPFR_RNDN);
    } else if (op_id == 7) {
      mpfr_cos(bench_out, bench_pool[i], MPFR_RNDN);
    } else if (op_id == 8) {
      mpfr_exp(bench_out, bench_pool[i], MPFR_RNDN);
    } else if (op_id == 9) {
      mpfr_log(bench_out, bench_pool[i], MPFR_RNDN);
    } else if (op_id == 10) {
      mpfr_pow(bench_out, bench_pool[i], bench_pool[j], MPFR_RNDN);
    } else {
      mpfr_set(bench_out, bench_pool[i], MPFR_RNDN);
    }
    sink += (long)bench_out->_mpfr_exp;
  }
  bench_sink = sink;
  return mpfr_get_d(bench_out, MPFR_RNDN);
}

__attribute__((export_name("chudnovsky_pi")))
int chudnovsky_pi(int digits, int guard) {
  if (digits < 1) digits = 1;
  if (digits > PI_BUF_SIZE - 64) digits = PI_BUF_SIZE - 64;
  int work = digits + guard;
  mpfr_prec_t prec = (mpfr_prec_t)prec_bits(work) + 16;
  int terms = (digits + 13) / 14 + 2;

  mpfr_t sum, m, l, xv, c, term, t1, pi;
  mpfr_inits2(prec, sum, m, l, xv, c, term, t1, pi, (mpfr_ptr)0);

  mpfr_set_ui(sum, 0, MPFR_RNDN);
  mpfr_set_ui(m, 1, MPFR_RNDN);
  mpfr_set_ui(l, 13591409UL, MPFR_RNDN);
  mpfr_set_ui(xv, 1, MPFR_RNDN);
  mpfr_set_str(c, "10939058860032000", 10, MPFR_RNDN);

  for (int k = 0; k < terms; k++) {
    mpfr_mul(t1, m, l, MPFR_RNDN);
    mpfr_div(term, t1, xv, MPFR_RNDN);
    if (k == 0) {
      mpfr_set(sum, term, MPFR_RNDN);
    } else if (k & 1) {
      mpfr_sub(sum, sum, term, MPFR_RNDN);
    } else {
      mpfr_add(sum, sum, term, MPFR_RNDN);
    }
    unsigned long kk = (unsigned long)(k + 1);
    mpfr_mul_ui(m, m, 6 * kk - 5, MPFR_RNDN);
    mpfr_mul_ui(m, m, 2 * kk - 1, MPFR_RNDN);
    mpfr_mul_ui(m, m, 6 * kk - 1, MPFR_RNDN);
    mpfr_div_ui(m, m, kk, MPFR_RNDN);
    mpfr_div_ui(m, m, kk, MPFR_RNDN);
    mpfr_div_ui(m, m, kk, MPFR_RNDN);
    mpfr_add_ui(l, l, 545140134UL, MPFR_RNDN);
    mpfr_mul(xv, xv, c, MPFR_RNDN);
  }

  mpfr_sqrt_ui(t1, 10005UL, MPFR_RNDN);
  mpfr_mul_ui(t1, t1, 426880UL, MPFR_RNDN);
  mpfr_div(pi, t1, sum, MPFR_RNDN);

  mpfr_exp_t exp = 0;
  int req = digits + 16;
  char *text = mpfr_get_str(0, &exp, 10, (size_t)req, pi, MPFR_RNDN);
  int out_len = 0;
  if (text && exp == 1) {
    pi_str_buf[0] = text[0];
    pi_str_buf[1] = '.';
    out_len = 2;
    for (int i = 1; text[i] && out_len < PI_BUF_SIZE - 1; i++) {
      pi_str_buf[out_len++] = text[i];
    }
    pi_str_buf[out_len] = 0;
  } else {
    pi_str_buf[0] = 0;
  }
  if (text) mpfr_free_str(text);

  mpfr_clears(sum, m, l, xv, c, term, t1, pi, (mpfr_ptr)0);
  return out_len;
}

#endif
