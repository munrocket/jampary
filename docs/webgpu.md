# WGSL

The GPU code lives in `webgpu/` as JavaScript strings. Import one, put it at the top of your shader, and call the functions. WGSL has no overloading, so each limb width has its own names.

## Load a prelude

`initWebGPU(device)` probes the GPU once to check whether WGSL `fma` is truly single-rounded in hardware; if not, preludes switch `twoProd` to Dekker splitting (`SPLITTER = 4097.0`) and `fma111` to software FMA (`twoProd` + `twoSum`).

`wgslPrelude(limbs)` returns the whole library for that width: the kernels, `struct Real`, and `add` / `sub` / `mul` / `div` / `abs` / `neg` / `max` / `min` / `inv` / `sqr` / `sqrt` / `sin` / `cos` / `exp` / `log` / `pow` / `sign` / `fromF32` / `toF32`.

```js
import { initWebGPU, wgslPrelude } from './webgpu/jampary.js';

await initWebGPU(device);
const code = wgslPrelude(2) + `
fn step(z: Real, c: Real) -> Real {
  return add(mul(z, z), c);
}
`;
device.createShaderModule({ code });
```

| Limbs | Call | `Real` storage | Decimal digits |
| --- | --- | --- | --- |
| 1 | `wgslPrelude(1)` | `v: f32` | 7 |
| 2 | `wgslPrelude(2)` | `v: vec2f` | 14 |
| 3 | `wgslPrelude(3)` | `v: vec3f` | 21 |
| 4 | `wgslPrelude(4)` | `v: vec4f` | 28 |
| n > 4 | `wgslPrelude(n)` | `sign`, `exp`, `d: array<u32, n>` | `floor(n × 32 × log10(2))` |

One `f32` significand is 24 bits, so an expansion of `k` limbs supports `floor(k × 24 × log10(2))` decimal digits. Fixed limb count for a digit budget is `ceil(digits × log2(10) / 32)`, at least 1.

You can also import a single file and call the numbered kernels yourself: `wgslF32()`, `wgslF32x2()`, `wgslF32x3()`, `wgslF32x4()` from `webgpu/*.wgsl.js`, or `fixedPrelude(n)` from `webgpu/fixed.js`. Pass `{ fma: false }` (or `{ fma: true }`) to force the Dekker software or hardware FMA prelude explicitly.

## Call the functions

Functions return a new value. Assign the result. A `Real` argument is a copy.

```wgsl
var z = fromF32(0.0);
let c = fromF32(0.25);
z = add(mul(z, z), c);
let s = sign(z);          // i32: -1, 0, or 1
let head = toF32(z);      // f32 head, the high limb
```

`inv(x)` is the reciprocal. `abs`, `neg`, `max`, and `min` follow the CPU kernels: the high limb decides the sign, and a NaN in that limb stays a NaN.

The numbered names are the same operations without the `Real` wrapper. Use them in a tight loop. The suffix is the limb count twice: `add22` is add on two limbs, `mul44` is mul on four.

```wgsl
let xx = add22(zx, zx);
let yy = add22(zy, zy);
let xy = add22(zx, zy);
zx = add22(sub22(xx, yy), cx);
zy = add22(add22(xy, xy), cy);
```

| Width | Names |
| --- | --- |
| `f32` | `add11` `sub11` `mul11` `div11` `abs11` `sign11` `neg11` `max11` `min11` `inv11` `sqr11` `sqrt11` `sin11` `cos11` `exp11` `log11` `pow11` |
| `vec2f` | `add22` … `pow22` |
| `vec3f` | `add33` … `pow33` |
| `vec4f` | `add44` … `pow44` |
| fixed `Real` | `add` `sub` `mul` `div` `abs` `sign` `neg` `max` `min` `inv` `sqr` `sqrt` `sin` `cos` `exp` `log` `pow` |

`sign11` … `sign44` and fixed `sign` return `i32`.

## Fixed values

For more than 4 limbs the prelude is `fixedPrelude`. A value is

```text
sign * S * 2^(exp - N*32)
S = sum d[i] * 2^(32*i)
```

`d[0]` is the least significant limb. Results are normalized so the top bit of `d[N-1]` is set. `fixedZero()` is the zero value. Build the limb count from the digits you need, then prepend that prelude:

```js
const digits = 100;
const limbs = Math.max(1, Math.ceil(digits * Math.log2(10) / 32));
const code = wgslPrelude(limbs) + shader;
```

## What `fromF32` can hold

`fromF32` writes one `f32`. An expansion cannot represent a magnitude below the `f32` range (about `1e-38`). Widen a deep-zoom scale on the CPU and upload the widened value. A fixed shader can store the full scale as `u32` limbs and copy the top `N` limbs the current digit count uses.

The [unit tests](../test/unit.html) cover every prelude tier against GNU MPFR. The [WGSL accuracy test](../test/webgpu.html) does both. Its snippet pane is the fragment between the prelude and the orbit loop: edit it and apply. The same page runs a CPU compare at the grid size of the selected grade.
