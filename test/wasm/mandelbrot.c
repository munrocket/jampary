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

static unsigned char pixel_buf[MAX_W * MAX_H * 4];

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

#ifdef USE_LIBBF

static bf_context_t ctx;
static int ctx_ready;

static void *bf_realloc_fn(void *opaque, void *ptr, size_t size) {
  (void)opaque;
  if (size == 0) {
    free(ptr);
    return 0;
  }
  return realloc(ptr, size);
}

__attribute__((export_name("mandelbrot")))
void mandelbrot(int width, int height, int maxIter,
                double txv, double tyv, double tdxv, double tdyv,
                int decimal_places) {
  if (!ctx_ready) {
    bf_context_init(&ctx, bf_realloc_fn, 0);
    ctx_ready = 1;
  }
  limb_t prec = (limb_t)prec_bits(decimal_places);
  bf_flags_t flags = BF_RNDN;
  bf_t x, y, xx, xy, yy, tx, ty, tdx, tdy, cx, cy, tmp, tmp2, sum, four;
  bf_init(&ctx, &x); bf_init(&ctx, &y);
  bf_init(&ctx, &xx); bf_init(&ctx, &xy); bf_init(&ctx, &yy);
  bf_init(&ctx, &tx); bf_init(&ctx, &ty);
  bf_init(&ctx, &tdx); bf_init(&ctx, &tdy);
  bf_init(&ctx, &cx); bf_init(&ctx, &cy);
  bf_init(&ctx, &tmp); bf_init(&ctx, &tmp2);
  bf_init(&ctx, &sum); bf_init(&ctx, &four);
  bf_set_ui(&four, 4);
  bf_set_float64(&tx, txv);
  bf_set_float64(&ty, tyv);
  bf_set_float64(&tdx, tdxv);
  bf_set_float64(&tdy, tdyv);

  int id = 0;
  for (int j = 0; j < height; j++) {
    for (int i = 0; i < width; i++) {
      bf_sub(&tmp, &tx, &tdx, prec, flags);
      bf_mul_ui(&tmp2, &tdx, (uint64_t)(2 * i), prec, flags);
      bf_set_ui(&x, (uint64_t)width);
      bf_div(&tmp2, &tmp2, &x, prec, flags);
      bf_add(&cx, &tmp, &tmp2, prec, flags);

      bf_add(&tmp, &ty, &tdy, prec, flags);
      bf_mul_ui(&tmp2, &tdy, (uint64_t)(2 * j), prec, flags);
      bf_set_ui(&y, (uint64_t)height);
      bf_div(&tmp2, &tmp2, &y, prec, flags);
      bf_sub(&cy, &tmp, &tmp2, prec, flags);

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

  bf_delete(&x); bf_delete(&y);
  bf_delete(&xx); bf_delete(&xy); bf_delete(&yy);
  bf_delete(&tx); bf_delete(&ty);
  bf_delete(&tdx); bf_delete(&tdy);
  bf_delete(&cx); bf_delete(&cy);
  bf_delete(&tmp); bf_delete(&tmp2);
  bf_delete(&sum); bf_delete(&four);
}

#else

__attribute__((export_name("mandelbrot")))
void mandelbrot(int width, int height, int maxIter,
                double txv, double tyv, double tdxv, double tdyv,
                int decimal_places) {
  mpfr_prec_t prec = (mpfr_prec_t)prec_bits(decimal_places);
  mpfr_t x, y, xx, xy, yy, tx, ty, tdx, tdy, cx, cy, tmp, tmp2, sum, four;
  mpfr_inits2(prec, x, y, xx, xy, yy, tx, ty, tdx, tdy, cx, cy, tmp, tmp2, sum, four, (mpfr_ptr)0);
  mpfr_set_ui(four, 4, MPFR_RNDN);
  mpfr_set_d(tx, txv, MPFR_RNDN);
  mpfr_set_d(ty, tyv, MPFR_RNDN);
  mpfr_set_d(tdx, tdxv, MPFR_RNDN);
  mpfr_set_d(tdy, tdyv, MPFR_RNDN);

  int id = 0;
  for (int j = 0; j < height; j++) {
    for (int i = 0; i < width; i++) {
      mpfr_sub(tmp, tx, tdx, MPFR_RNDN);
      mpfr_mul_ui(tmp2, tdx, (unsigned long)(2 * i), MPFR_RNDN);
      mpfr_div_ui(tmp2, tmp2, (unsigned long)width, MPFR_RNDN);
      mpfr_add(cx, tmp, tmp2, MPFR_RNDN);

      mpfr_add(tmp, ty, tdy, MPFR_RNDN);
      mpfr_mul_ui(tmp2, tdy, (unsigned long)(2 * j), MPFR_RNDN);
      mpfr_div_ui(tmp2, tmp2, (unsigned long)height, MPFR_RNDN);
      mpfr_sub(cy, tmp, tmp2, MPFR_RNDN);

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

  mpfr_clears(x, y, xx, xy, yy, tx, ty, tdx, tdy, cx, cy, tmp, tmp2, sum, four, (mpfr_ptr)0);
  mpfr_free_cache();
}

#endif
