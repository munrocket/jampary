# API

Import from `'jampary'`. Browser global: `Jampary`.

## Mode and precision

| Function | Description |
| --- | --- |
| `setMode(mode)` | `'auto' \| 'f64' \| 'f64x2' \| 'f64x3' \| 'f64x4' \| 'fixed'` |
| `getMode()` | Current mode |
| `setPrecision(digits)` | Digit budget; in `'auto'` also switches backend |
| `getPrecision()` | Current digit budget |
| `backendTierFor(digits, mode?)` | Concrete tier name |
| `backendFor(mode?)` | Active class: `F64`, `F64x2`, `F64x3`, `F64x4`, or `Fixed` |
| `createFloat(mode?, digits?)` | Isolated handle with bound ops |
| `rounding(digits)` | `{ digits, bits }` |

## Conversion

| Function | Description |
| --- | --- |
| `from(v)` | New value on the active backend |
| `float(v)` | Convert; may alias if `v` is already the active type |
| `clone(x, out?)` | Copy |
| `toNumber(v)` | Native `number` approximation |
| `trimToDigits(v, digits)` | Round to significant decimal digits |

Invalid strings throw. See [Precision](precision.md).

## Arithmetic

Free functions allocate and round to the digit budget:

- `add(a, b, r?)`, `sub`, `mul`, `div`
- `exp(a, r?)`, `log(a, r?)`, `sin(a, r?)`, `cos(a, r?)`
- `pow(a, b, r?)`
- `cmp(a, b)` → `-1 | 0 | 1`

Instance methods mutate and keep working precision. See [Mutation](mutation.md) and [Fastest code](performance.md).

```js
const x = from('2');
x.sqrt();
clone(x).exp();
from('9').pow(from('0.5'));
```

## Hot-loop helpers

- `addInPlace`, `subInPlace`, `mulInPlace`, `sqrInPlace`
- `csqrAdd(zx, zy, cx, cy)` — Mandelbrot step
- `frexp(v, out?)`, `deltaDivScale`, `negLog10Abs`
- `ZERO`, `ONE`

## Backend classes

`F64`, `F64x2`, `F64x3`, `F64x4`, and `Fixed` share this shape:

**Returning static methods:** `clone`, `from`, `fromNumber`, `fromString`, `cmp`, `isZero`, `sign`, `roundToDigits`, `trimToDigits`, `deltaDivScale`

**Kernel static methods** (`out` required): `add`, `sub`, `mul`, `div`, `abs`, `neg`, `inv`, `sqr`, `sqrt`, `max`, `min`, `exp`, `log`, `sin`, `cos`, `pow`, `addNumber`, `subNumber`, `mulNumber`, `divNumber`, `csqrAdd`

**Instance methods** (mutate `this`): the same arithmetic names, plus `addFrom` / `*Number`, comparisons (`eq`, `lt`, …), `sign` (query, returns `-1 | 0 | 1`), `toNumber`, `toString`, `toScientific`, `toExponential`

Expansion backends also expose `Pi`, `E`, and `Log2`.

`Fixed.fromString(str, bits?)` can take an explicit fractional bit width.

## `createFloat` handle

```js
const F = createFloat('f64x4', 50);
const x = F.float('1.25');
console.log(F.exp(x).toString(40));
console.log(F.pow('2', '10').toString(20));
```

The handle includes `add`/`sub`/`mul`/`div`, `exp`/`log`/`sin`/`cos`/`pow`, in-place ops, `clone`, `cmp`, and conversion helpers. It does not change the process-wide mode.

## Types

- `FloatMode`, `BackendTier`, `FloatValue`, `FloatInput`
- `Rounding`, `RoundingArg`, `FloatHandle`, `FrexpParts`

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

How to prepend a prelude and call these functions is in [WGSL](wgsl.md). `fromF32` cannot carry a magnitude below the `f32` range, so an expansion snippet widens a deep-zoom scale such as `3.333e-157` before upload. A fixed snippet stores that POI as `u32` limbs (`sign`, `exp`, little-endian `d[]`) and copies the limbs the current digit count uses. One `f32` significand is 24 bits, so `k` limbs support `floor(k × 24 × log10(2))` decimal digits. The [WGSL accuracy test](../test/webgpu.html) compares `f32`, `f32x2`, `f32x3`, `f32x4`, and `fixed` on one canvas. The snippet pane is the shader fragment you can edit and apply.
