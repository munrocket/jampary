# API

Import from `'jampary'`. Browser global: `Jampary`. Optional math: `'jampary/math'` / `JamparyMath`.

## Construction

| Function | Description |
| --- | --- |
| `Real(spec)` | Allocate a zero of the chosen backend |
| `Real.One(spec)` | Allocate a one of the chosen backend |
| `Real.from(v, spec)` | Allocate and convert `v` |
| `x.from(v)` | Parse or convert `v` into existing `x`; keeps `x`’s backend |
| `Real.clone(x)` / `clone(x)` / `x.clone()` | New object, same backend as `x` |
| `dst.copy(src)` | Write `src` into existing `dst`; same backend required |
| `backendTierFor(digits)` | `'f64' \| 'f64x2' \| 'f64x3' \| 'f64x4' \| 'fixed'` |

`spec` is a digit count or a backend name: `'f64' | 'f64x2' | 'f64x3' | 'f64x4' | 'fixed'`.

```js
const x = Real.from('1.5', 40);
const y = Real.from('2', 'f64x3');
const out = Real(40);
const one = Real.One(40);
const f = Real('fixed');
const a = Real(50);
a.from('1.34');
```

Invalid strings throw. See [Precision](precision.md).

## Arithmetic

Free functions allocate and leave inputs unchanged:

- `add(a, b)`, `sub`, `mul`, `div`
- `sqrt(a)`, `abs`, `neg`, `inv`, `sqr`
- `cmp(a, b)` → `-1 | 0 | 1`

Instance methods mutate and return `this`. See [Mutation](mutation.md) and [Fastest code](performance.md).

Dest-last kernels write `out`, allocate nothing, and return `out`:

- `Real.add(a, b, out)`, `Real.sub`, `Real.mul`, `Real.div`
- `Real.sqrt(a, out)`, `Real.abs`, `Real.neg`, `Real.inv`, `Real.sqr`

```js
const sum = add(x, y);          // allocates
x.add(y);                       // mutates x
out.copy(x).add(y);             // hot loop
Real.add(x, y, out);            // dest last
```

`add(a, b)` takes existing `Real` values. Strings and numbers go through `Real.from(..., spec)` or `x.from(...)` first.

Mixed backends throw. Convert with `Real.from(value, digits)` or `Real.from(value, 'f64x3')`.

## Hot-loop helpers

- `csqrAdd(zx, zy, cx, cy)` — Mandelbrot step; mutates `zx` and `zy`

## Optional math

```js
import { Real } from 'jampary';
import { sin, cos, log, exp, pow } from 'jampary/math';

const x = Real.from('0.5', 40);
const out = Real(40);

const y = sin(x);     // allocates
sin(x, out);          // dest last
```

- `sin(a)` / `cos(a)` / `log(a)` / `exp(a)` / `pow(a, b)` allocate
- `sin(a, out)` and friends write `out`
- same-backend checks; mixed types throw

Core `jampary` does not export `sin` / `cos` / `log` / `exp` / `pow`.

## Types

- `RealSpec`, `BackendTier`, `RealValue`, `RealInput`

## WebGPU `Real`

The GPU library lives next to the CPU one. Every shader value is a `Real`. Expansions store the limbs in `v`. Fixed precision stores a sign, a bit exponent, and `u32` limbs.

| Limbs | Module | Kernel names | `Real.v` |
| --- | --- | --- | --- |
| 1 | `webgpu/f32.wgsl.js` | `add11` `sub11` `mul11` `div11` `abs11` `sign11` `neg11` `max11` `min11` `inv11` | `f32` |
| 2 | `webgpu/f32x2.wgsl.js` | `add22` `sub22` `mul22` `div22` `abs22` `sign22` `neg22` `max22` `min22` `inv22` | `vec2f` |
| 3 | `webgpu/f32x3.wgsl.js` | `add33` `sub33` `mul33` `div33` `abs33` `sign33` `neg33` `max33` `min33` `inv33` | `vec3f` |
| 4 | `webgpu/f32x4.wgsl.js` | `add44` `sub44` `mul44` `div44` `abs44` `sign44` `neg44` `max44` `min44` `inv44` | `vec4f` |
| > 4 | `webgpu/fixed.js` | `add` `sub` `mul` `div` `abs` `sign` `neg` `max` `min` `inv` on `Real` | — |

`sign` returns `i32` (`-1`, `0`, or `1`). `webgpu/jampary.js` wraps the first four as `struct Real { v }` with `add`, `sub`, `mul`, `div`, `abs`, `neg`, `max`, `min`, `inv`, `sign`, `fromF32`, and `toF32`. `wgslPrelude(n)` returns that wrapper for `n <= 4` and `fixedPrelude(n)` otherwise. Limb count for a digit budget is `ceil(digits * log2(10) / 32)`, at least 1.

```js
import { wgslPrelude } from './webgpu/jampary.js';

const lib = wgslPrelude(2);
```

```wgsl
struct Real { v: vec2f }
fn add(a: Real, b: Real) -> Real { return Real(add22(a.v, b.v)); }

// z = z² + c, component kernels, destination is the assigned variable
let xx = add22(zx, zx);
let yy = add22(zy, zy);
let xy = add22(zx, zy);
zx = add22(sub22(xx, yy), cx);
zy = add22(add22(xy, xy), cy);
```

How to prepend a prelude and call these functions is in [WGSL](webgpu.md). `fromF32` cannot carry a magnitude below the `f32` range, so an expansion snippet widens a deep-zoom scale such as `3.333e-157` before upload. A fixed snippet stores that POI as `u32` limbs (`sign`, `exp`, little-endian `d[]`) and copies the limbs the current digit count uses. One `f32` significand is 24 bits, so `k` limbs support `floor(k × 24 × log10(2))` decimal digits. The [WGSL accuracy test](../test/webgpu.html) compares `f32`, `f32x2`, `f32x3`, `f32x4`, and `fixed` on one canvas. The snippet pane is the shader fragment you can edit and apply.
