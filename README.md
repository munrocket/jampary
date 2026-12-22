## JAMPARY: JAvascript Multiple Precision Arithmetic libraRY

Modern fast multiple-precision arithmetic in JavaScript/WGSL across any precision range.

Most arbitrary-precision libraries use one representation for everything, which makes moderate precision slow. JAMPARY puts five backends behind one API and automatically picks the fastest tier for your digit budget — native `float64` up to 15 digits, floating-point expansions (`F64x2`, `F64x3`, `F64x4`) up to 56 digits, and limb-aligned binary (`Fixed`) for unbounded precision.

Use it whenever you need fast numeric computation across changing or wide precision ranges: scientific computing, numerical solvers, fractal/deep-zoom rendering (`csqrAdd`, `frexp` included), or high-digit math where paying `BigInt` overhead at low precision is wasteful. Don't use it for money calculations.

| Mode | Type | Width | Safe digits |
| --- | --- | --- | --- |
| `'f64'` | `F64` | 53-bit `float64` | 15 |
| `'f64x2'` | `F64x2` | 106-bit double-double | 26 |
| `'f64x3'` | `F64x3` | 159-bit triple-double | 41 |
| `'f64x4'` | `F64x4` | 212-bit quad-double | 56 |
| `'fixed'` | `Fixed` | binary `BigInt` | unbounded |

`'auto'` (the default) selects the backend from `setPrecision(digits)`: 15 → `F64`, 26 → `F64x2`, 41 → `F64x3`, 56 → `F64x4`, then `Fixed`. `setMode('f64x2')` forces `F64x2`.

## Demos

Open the [live demos hub](https://munrocket.github.io/jampary/test/index.html) or jump straight to a page:

- [Pi calculator](https://munrocket.github.io/jampary/test/pi.html) — Chudnovsky series against other libraries, with a max digit count on each row
- [Pi infinity](https://munrocket.github.io/jampary/test/pi-infinity.html) — live π stream; Jampary climbs F64x2 → F64x3 → F64x4 → Fixed, with selectable libraries
- [Mandelbrot benchmark](https://munrocket.github.io/jampary/test/mandelbrot.html) — split test and deep-zoom Mandelbrot render benchmark; Jampary uses fused `csqrAdd`
- [Ops & parse benchmark](https://munrocket.github.io/jampary/test/benchmark.html) — `+`, `-`, `*`, `/`, string ↔ Real, `sin`, `cos`, `exp`, and `log` across digit counts (15, 26, 41, 56, 63, 100, 200...); missing APIs show `-`
- [WGSL accuracy test](https://munrocket.github.io/jampary/test/webgpu.html) — `f32` / `f32x2` / `f32x3` / `f32x4` / `fixed` Real shaders against CPU Jampary
- [Unit tests](https://munrocket.github.io/jampary/test/unit.html) — browser test suite runner

| library | add (+) | sub (-) | mul (*) | div (/) | str->arb | arb->str | sin | cos | exp | log |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Jampary | 21.70 | 15.26 | 23.47 | 91.88 | 351.0 | 293.7 | 1093 | 1064 | 1442 | 1764 |
| GmpWasm | 24.55 | 21.43 | 84.22 | 160.8 | 451.2 | 586.8 | 2858 | 2060 | 2547 | 4151 |
| FixedPoint | 22.23 | 26.42 | 130.2 | 131.1 | 188.4 | 242.4 | - | - | - | - |
| LibbfWasm | 36.79 | 41.48 | 72.79 | 148.1 | 1200 | 1367 | 5676 | 5756 | 7645 | 10071 |
| NaviaryBigDecimal | 22.85 | 27.06 | 113.6 | 239.0 | 610.4 | 17.88 | - | - | 22763 | 133.0 |
| BigFloat32 | 52.26 | 43.68 | 398.1 | n/a | 573.6 | 2221 | - | - | - | - |
| DashuWasm | 242.4 | 228.9 | 289.3 | 317.0 | 100798 | 458824 | 22941 | 22219 | 22467 | 37371 |
| YaffleBigDecimal | 389.9 | 408.9 | 451.2 | 915.5 | 239.1 | 267.8 | - | - | - | - |
| BigNumberJs | 142.9 | 141.3 | 1373 | 3856 | 380.1 | 301.9 | - | - | - | - |
| SrknzlBigDecimal | 659.2 | 762.9 | 681.8 | 735.0 | 321.7 | 437.8 | - | - | - | - |
| DecimalJs | 310.4 | 329.7 | 1798 | 4907 | 524.5 | 470.8 | 320843 | 338670 | 130043 | 163866 |
| BigJs | 290.1 | 275.5 | 4181 | 46893 | 371.9 | 690.6 | - | - | - | - |

## Install

```bash
npm install jampary
```

## Usage

ES modules / TypeScript:

```js
import { setPrecision, from, clone } from 'jampary';

setPrecision(40);

const a = from('1.4142135623730950488016887242096980785696');
const b = from('1.7320508075688772935274463415058723669428');
const sum = clone(a).add(b);  //clone to avoid mutation (three.js style)
console.log(sum.toString(40));
```

Browser (CDN):

```html
<script src="https://unpkg.com/jampary/dist/jampary.js"></script>
<script>
  const J = Jampary;
  J.setMode('fixed');
  J.setPrecision(50);

  const x = J.from('3.14159265358979323846264338327950288419716939937510');
  const y = J.clone(x).mul(J.from('2'));
  console.log(y.toString(50));
</script>
```

Instance methods (`add`, `sub`, `mul`, `div`, `sqrt`, `exp`, `log`, `pow`, `sin`, `cos`, `abs`, `sign`, `max`, `min`) keep the active backend’s full working precision. Free functions such as `add(a, b)` round to the current digit budget (16 by default).

## Mutation

Instance methods **mutate the receiver** and return `this`. The README example uses `clone(a).add(b)` so `a` stays unchanged.

```js
const a = from('2');
const b = from('3');

a.add(b);                 // a is now 5; b is unchanged
const sum = clone(a).add(b); // a stays 5

const fresh = add(a, b);  // free functions allocate a new value and do not mutate inputs
```

Static kernels such as `F64x2.add(x, y, out)` write into `out`. In-place use is `F64x2.add(x, y, x)`. The monomorphic dispatch inside the library is `add11` / `add22` / `add33` / `add44` (and the same pattern for `sub`, `mul`, and `div`).

`from('hello')` and other invalid numeric strings throw on every backend.

Full documentation: [docs/](docs/README.md). Fast loops: [docs/performance.md](docs/performance.md).

Force a backend when you already know the precision class:

```js
import { setMode, from } from 'jampary';

setMode('f64x4');
const q = from('1.0000000000000000000000000000000000000001');
```

## WebGPU

Shaders in `webgpu/` use one value type, `Real`. `f32.wgsl.js`, `f32x2.wgsl.js`, `f32x3.wgsl.js`, and `f32x4.wgsl.js` implement `add11`–`add44` (and `sub` / `mul` / `div`) on `f32` through `vec4f`. `webgpu/jampary.js` wraps those as `struct Real { v }` with `add`, `sub`, `mul`, `div`, `fromF32`, and `toF32`. `fixed.js` is the same four ops on a `u32`-limb `Real` once the limb count is above 4. `wgslPrelude(limbs)` picks the wrapper.

```wgsl
let xx = add22(zx, zx);
let yy = add22(zy, zy);
zx = add22(sub22(xx, yy), cx);
zy = add22(add22(xy, xy), cy);
```

The [WGSL accuracy test](test/webgpu.html) loads those modules. An `f32` significand is 24 bits, so `k` limbs support `floor(k × 24 × log10(2))` decimal digits (7, 14, 21, 28). The fixed control stores the POI as `u32` limbs and keeps `ceil(digits * log2(10) / 32)` of them. How to call the shaders is in [docs/wgsl.md](docs/wgsl.md). Kernel names are in [docs/api.md](docs/api.md).

## Limits

- There is no FMA / `Math.fma` path; expansion kernels use Dekker splitting and error-free transforms.
- This README does not claim a speed win over every BigInt decimal library. Run the benchmarks on your target precision and workload.

## Develop

```bash
npm install
npm run build
npm test
```

See [docs/](docs/README.md) for the API, mutation rules, precision model, WGSL usage, and how to write fast mutating loops.

## 2do

- [x] Five-tier ladder: `f64` / `F64x2` / `F64x3` / `F64x4` / `Fixed`
- [x] Pi / mandelbrot / ops testing page
- [x] Further arithmetic and parse performance work
- [x] WebGPU `Real` library (`f32`, `f32x2`, `f32x3`, `f32x4`, fixed limbs)
- [ ] Publish the current sources to npm

## References

1. Mioara Joldes, Jean-Michel Muller, Valentina Popescu,
   *Tight and rigorous error bounds for basic building blocks of double-word arithmetic*, ACM TOMS, 2017.
2. Christoph Lauter,
   *Basic Building Blocks for a Triple-Double Intermediate Format*, INRIA RR-5702, 2005.
   [[pdf](https://inria.hal.science/inria-00070307/document)]
3. Yozo Hida, Xiaoye S. Li, David H. Bailey,
   *Algorithms for Quad-Double Precision Floating Point Arithmetic*, ARITH-15, 2001.
   [[pdf](https://www.davidhbailey.com/dhbpapers/arith15.pdf)]
4. David K. Zhang, Alex Aiken,
   *High-Performance Branch-Free Algorithms for Extended-Precision Floating-Point Arithmetic*, SC25, 2025. [[url](https://github.com/dzhang314/MultiFloats.jl)]
5. Mioara Joldes, Olivier Marty, Jean-Michel Muller, Valentina Popescu,
   *Arithmetic algorithms for extended precision using floating-point expansions*, 2015.
   [[pdf](https://hal.archives-ouvertes.fr/hal-01111551v2/document)]
6. J.-M. Muller, Valentina Popescu, Ping Tak Peter Tang,
   *A new multiplication algorithm for extended precision using floating-point expansions*, 2016.
   [[pdf](http://perso.ens-lyon.fr/jean-michel.muller/Expansions_ARITH_23.pdf)]
7. J.-M. Muller, N. Brisebarre, F. de Dinechin, C.-P. Jeannerod, V. Lefèvre et al.,
   *Handbook of Floating-Point Arithmetic*, Chapter 14.1.2, 2010.
8. Mioara Joldes, Jean-Michel Muller, Valentina Popescu, Warwick Tucker *CAMPARY: Cuda Multiple Precision Arithmetic Library and Applications*
   [[url](https://www.researchgate.net/publication/304919146_CAMPARY_Cuda_Multiple_Precision_Arithmetic_Library_and_Applications)]
9. 

## License

MIT. See [LICENSE](LICENSE).
