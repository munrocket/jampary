# Fastest code

JAMPARY is fast when a hot loop reuses objects, stays on one backend, and calls mutating kernels. Allocation and string conversion belong outside that loop.

## Pick the smallest backend that fits

| Digits you need | Mode | Why |
| --- | --- | --- |
| ≤ 15 | `'f64'` | native `float64` |
| ≤ 26 | `'f64x2'` | two `float64` limbs |
| ≤ 41 | `'f64x3'` | three limbs |
| ≤ 56 | `'f64x4'` | four limbs |
| > 56 | `'fixed'` | `BigInt` limbs |

```js
import { setMode, setPrecision, from } from 'jampary';

setMode('f64x2');
setPrecision(26);
```

`'auto'` is convenient. A known digit budget is faster to reason about: force the matching mode once, then keep every value on that class.

`Fixed` is the right tool past 56 digits. Using it at 20 digits pays `BigInt` cost for work `F64x2` already covers.

## Three speeds of arithmetic

From slowest / safest to fastest / hottest:

1. **Free functions** — `add(a, b)` allocate a new value and convert strings or numbers on the way in. Fine for setup and application code.
2. **Instance methods** — `x.add(y)` mutate `x` and allocate nothing. This is the usual fast path.
3. **Static kernels and in-place helpers** — `F64x2.add(x, y, out)`, `addInPlace(x, y)`, `csqrAdd(zx, zy, cx, cy)` write into existing objects. Use these in inner loops. Inside the library that `F64x2` kernel is `add22`; `F64` is `add11`, `F64x3` is `add33`, and `F64x4` is `add44`.

```js
// Allocates every call. Fine for setup and application code.
const sum = add(a, b);

// Mutates `acc`. Fast for ordinary loops.
acc.add(term);

// Same kernel, explicit destination. Fastest when you already own the buffers.
addInPlace(acc, term);
F64x2.add(acc, term, acc);
```

## Read kernels as reverse Polish notation

A kernel lists the inputs first and the destination last. That is reverse Polish notation: operands, then the operation, then where the result is written.

```js
F64x2.add(x, y, out);     // x y +  → out
F64x2.mul(out, scale, out); // out scale *  → out
F64x2.sqr(z, zz);         // z² → zz
```

Read `F64x2.add(x, y, out)` as “take `x` and `y`, add them, store in `out`.” The destination is part of the call, so a long expression becomes a straight list of stores:

```js
// (a * b + c) / d  →  t
F64x2.mul(a, b, t);
F64x2.add(t, c, t);
F64x2.div(t, d, t);
```

In-place helpers follow the same order. `addInPlace(x, y, out)` writes `x + y` into `out`. Omit `out` to write back into `x`.

See [Mutation](mutation.md) for the exact rules.

## Reuse objects in the loop

Create the working values once. Reset them with `clone(src, dst)` instead of `from()` on every iteration.

```js
import { setMode, from, clone, float, csqrAdd, toNumber } from 'jampary';

setMode('f64x2');

const cx = from(cxDecimal);
const cy = from(cyDecimal);
const zx = float(0);
const zy = float(0);
const zero = float(0);

for (let pixel = 0; pixel < n; pixel++) {
  clone(zero, zx);
  clone(zero, zy);
  let iter = 0;
  while (iter < maxIter) {
    const x = toNumber(zx);
    const y = toNumber(zy);
    if (x * x + y * y > 4) break;
    csqrAdd(zx, zy, cx, cy);
    iter++;
  }
}
```

`csqrAdd` is the fused Mandelbrot step `z = z² + c`. It mutates `zx` and `zy` and is cheaper than separate square, multiply, and add.

## Keep conversion out of the inner loop

- Parse decimals with `from('…')` once.
- Prefer `float(v)` when `v` is already the active backend type: it can reuse the same object. `from(v)` always allocates.
- When one operand is a native `number`, use `addNumber` / `mulNumber` or `x.mulNumber(2)` instead of wrapping that number every time.
- Escape tests and pixel math can use `toNumber()`. `toString()` is for output.

## Stay on one class

Instance methods and kernels expect the same backend. Convert with `from()` after `setMode()`, then keep those objects. Mixing `F64x2` and `F64x3` in `x.add(y)` is outside the fast path.

`createFloat('f64x4', 50)` binds one backend without changing the process-wide mode. Its `F.add(a, b)` still allocates. Hot loops on a handle should use `F.addInPlace` and `F.csqrAdd`.

## What to leave for setup

Do these once, before the loop:

- `setMode` / `setPrecision`
- `from` of constants, camera corners, and series coefficients
- allocation of accumulators and scratch values

Inside the loop, mutate those objects. Clone only when a later step still needs the old value.

## Checklist

- Smallest backend that holds the digits
- One mode for the whole loop
- Preallocated objects, reused every iteration
- Instance methods, `*InPlace`, kernels, or `csqrAdd`
- `toNumber` for cheap tests, `toString` after the work is done
