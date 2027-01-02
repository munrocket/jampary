# Fastest code

JAMPARY is fast when a hot loop reuses objects, stays on one backend, and calls mutating kernels. Allocation and string conversion belong outside that loop.

## Pick the smallest backend that fits

| Digits you need | Spec | Why |
| --- | --- | --- |
| ≤ 15 | `15` or `'f64'` | native `float64` |
| ≤ 26 | `26` or `'f64x2'` | two `float64` limbs |
| ≤ 41 | `41` or `'f64x3'` | three limbs |
| ≤ 56 | `56` or `'f64x4'` | four limbs |
| > 56 | `80` or `'fixed'` | `BigInt` limbs |

```js
import { Real } from 'jampary';

const spec = 'f64x2';
const x = Real.from('1.25', spec);
```

`Fixed` is the right tool past 56 digits. Using it at 20 digits pays `BigInt` cost for work `F64x2` already covers.

## Three speeds of arithmetic

From slowest / safest to fastest / hottest:

1. **Free functions** — `add(a, b)` allocate a new value. Fine for setup and application code.
2. **Instance methods** — `x.add(y)` mutate `x` and allocate nothing. This is the usual fast path.
3. **Hot-loop forms** — `out.copy(a).add(b)` or `Real.add(a, b, out)` write into an existing buffer.

```js
const spec = 40;
const a = Real.from('1.25', spec);
const b = Real.from('2', spec);
const out = Real(spec);

const sum = add(a, b);       // allocates
a.add(b);                    // mutates a
out.copy(a).add(b);          // hot loop, instance
Real.add(a, b, out);         // hot loop, dest last
```

Demo inner loops use `out.copy(a).add(b)`.

## Reuse objects in the loop

Create the working values once. Reset them with `copy` or `from` instead of allocating on every iteration.

```js
import { Real } from 'jampary';
import { csqrAdd } from 'jampary/mandel';

const spec = 26;
let x = Real(spec), y = Real(spec);
let xx = Real(spec), yy = Real(spec), xy = Real(spec);
const four = Real.from(4, spec), zero = Real(spec);
const step = csqrAdd(spec);

for (let pixel = 0; pixel < n; pixel++) {
  x.copy(zero); y.copy(zero);
  xx.copy(zero); yy.copy(zero); xy.copy(zero);
  let iter = 0;
  while (iter++ < maxIter, xx.add(yy).lt(four)) {
    step(x, y, xx, yy, xy, cx, cy);
  }
  colorizer(maxIter, iter - 1, buffer, pixel);
}
```

`csqrAdd` is the fused Mandelbrot step `z = z² + c`. It mutates `zx` and `zy`.

`out.copy(x.sqr()).add(y)` mutates `x`. Write `out.copy(x).sqr().add(y)`.

## Keep conversion out of the inner loop

- Parse decimals with `Real.from('…', spec)` once.
- When one operand is a native `number`, use `addNumber` / `mulNumber` or `x.mulNumber(2)` instead of wrapping that number every time.
- Escape tests and pixel math can use `toNumber()`. `toString()` is for output.

## Stay on one class

Arithmetic expects the same backend. Convert with `Real.from(value, spec)`, then keep those objects. Mixing `F64x2` and `F64x3` throws.

## What to leave for setup

Do these once, before the loop:

- choose `spec`
- `Real.from` of constants, camera corners, and series coefficients
- allocation of accumulators and scratch values

Inside the loop, mutate those objects. Clone only when a later step still needs the old value.

## Checklist

- Smallest backend that holds the digits
- One spec for the whole loop
- Preallocated objects, reused every iteration
- `out.copy(a).add(b)`, `Real.add(a, b, out)`, instance methods, or `jampary/mandel` (`csqrAdd` / `mandelOrbit`)
- `toNumber` for cheap tests, `toString` after the work is done
