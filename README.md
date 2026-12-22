## JAMPARY: JAvascript Multiple Precision Arithmetic libraRY

Modern multiple-precision arithmetic in JavaScript/WGSL across any precision range.

Most arbitrary-precision libraries use one representation for everything, which makes precision <56 digits slow. JAMPARY puts five backends behind one `Real` API. You pick precision at construction: native `float64` up to 15 digits, floating-point expansions (`F64x2`, `F64x3`, `F64x4`) up to 56 digits, and limb-aligned binary (`Fixed`) with `BigInt` for unbounded precision.

Use it whenever you need fast numeric computation across changing or wide precision ranges: fractal rendering, scientific computing, numerical solvers. Don't use it for money calculations.

```mermaid
flowchart LR
  api["Jampary.setPrecision / from"] --> tier["auto tier"]
  tier --> f64["F64 · 15 digits"]
  tier --> f64x2["F64x2 · 26 digits"]
  tier --> f64x3["F64x3 · 41 digits"]
  tier --> f64x4["F64x4 · 56 digits"]
  tier --> fixed["Fixed · unbounded"]
  f64 --> same["identical backend API"]
  f64x2 --> same
  f64x3 --> same
  f64x4 --> same
  fixed --> same
```

## Demos

Open the [live demos hub](https://munrocket.github.io/jampary/test/index.html) or jump straight to a page:

- [Pi calculator](https://munrocket.github.io/jampary/test/pi.html) — Chudnovsky series against other libraries, with a max digit count on each row
- [Pi infinity](https://munrocket.github.io/jampary/test/pi-infinity.html) — live π stream; Jampary climbs F64x2 → F64x3 → F64x4 → Fixed, with selectable libraries
- [Mandelbrot](https://munrocket.github.io/jampary/test/mandelbrot.html) — split test and deep-zoom Mandelbrot render benchmark; Jampary uses fused `csqrAdd`
- [Ops benchmark](https://munrocket.github.io/jampary/test/benchmark.html) — `+`, `-`, `*`, `/`, string ↔ Real, `sin`, `cos`, `exp`, and `log` across digit counts (15, 26, 41, 56, 63, 100, 200...); missing APIs show `-`
- [WGSL accuracy test](https://munrocket.github.io/jampary/test/webgpu.html) — `f32` / `f32x2` / `f32x3` / `f32x4` / `fixed` GPU Jampary vs CPU Jampary
- [Unit tests](https://munrocket.github.io/jampary/test/unit.html) — browser test suite runner

## Ops benchmark result

| library | add (+) | sub (-) | mul (*) | div (/) | str->arb | arb->str | sin | exp |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Jampary | 21.70 | 15.26 | 23.47 | 91.88 | 351.0 | 293.7 | 1093 | 1442 |
| GmpWasm | 24.55 | 21.43 | 84.22 | 160.8 | 451.2 | 586.8 | 2858 | 2547 |
| FixedPoint | 22.23 | 26.42 | 130.2 | 131.1 | 188.4 | 242.4 | - | - |
| LibbfWasm | 36.79 | 41.48 | 72.79 | 148.1 | 1200 | 1367 | 5676 | 7645 |
| NaviaryBigDecimal | 22.85 | 27.06 | 113.6 | 239.0 | 610.4 | 17.88 | - | 22763 |
| BigFloat32 | 52.26 | 43.68 | 398.1 | n/a | 573.6 | 2221 | - | - |
| DashuWasm | 242.4 | 228.9 | 289.3 | 317.0 | 100798 | 458824 | 22941 | 22467 |
| YaffleBigDecimal | 389.9 | 408.9 | 451.2 | 915.5 | 239.1 | 267.8 | - | - |
| BigNumberJs | 142.9 | 141.3 | 1373 | 3856 | 380.1 | 301.9 | - | - |
| SrknzlBigDecimal | 659.2 | 762.9 | 681.8 | 735.0 | 321.7 | 437.8 | - | - |
| DecimalJs | 310.4 | 329.7 | 1798 | 4907 | 524.5 | 470.8 | 320843 | 130043 |
| BigJs | 290.1 | 275.5 | 4181 | 46893 | 371.9 | 690.6 | - | - |

## Install

```bash
npm install jampary
```

## Usage

ES modules / TypeScript:

```js
import { Real, add, clone } from 'jampary';

const sum = Real(40);
const x = Real.from('1.4142135623730950488016887242096980785696', 40);
const y = Real.from('1.7320508075688772935274463415058723669428', 40);
sum.copy(x).add(y);
console.log(sum.toString(40));
```

Browser (CDN):

```html
<script src="https://unpkg.com/jampary/dist/jampary.js"></script>
<script>
  const Real = Jampary.Real;
  const x = Real.from('3.14159265358979323846264338327950288419716939937510', 50);
  const y = Real.clone(x).mul(Real.from('2', 50));
  console.log(y.toString(50));
</script>
```

`spec` is a digit count or a backend name: `'f64' | 'f64x2' | 'f64x3' | 'f64x4' | 'fixed'`.

```js
const a = Real(50);             // F64x4 zero
const one = Real.One(50);       // F64x4 one
a.from('1.34');                 // mutates a, same backend

x.add(y);                       // mutates x
out.copy(x).add(y);             // hot loop, instance
Real.add(x, y, out);            // hot loop, dest last
const z = Real.clone(x);        // same backend as x
```

Optional transcendentals:

```js
import { sin, exp } from 'jampary/math';

const y = sin(x);               // allocates
sin(x, out);                    // dest last
```

## Mutation

Instance methods **mutate the receiver** and return `this`. Free `add(a, b)` allocates and leaves inputs unchanged.

```js
const a = Real.from('2', 40);
const b = Real.from('3', 40);

a.add(b);                    // a is now 5; b is unchanged
const sum = clone(a).add(b); // a stays 5
const fresh = add(a, b);     // allocates; a and b unchanged
```

`out.copy(x.sqr()).add(y)` is the wrong hot-loop style: `sqr()` mutates `x`. Use `out.copy(x).sqr().add(y)`.

`Real.from('hello', 40)` and other invalid numeric strings throw.

Full documentation: [docs/](docs/README.md). Fast loops: [docs/performance.md](docs/performance.md).

Force a backend when you already know the precision class:

```js
import { Real } from 'jampary';

const q = Real.from('1.0000000000000000000000000000000000000001', 'f64x4');
```

## WebGPU

The GPU code uses the same architecture as the CPU library: `f32`, `f32x2`, `f32x3`, `f32x4`, and `fixed`, behind one `Real` type. WGSL cannot switch backends at runtime, so each accuracy needs its prelude inlined at the top of the shader. `wgslPrelude(limbs)` returns that chunk, and changing accuracy recompiles the shader with the matching prelude.

```js
const code = wgslPrelude(2) + shader; // f32x2
device.createShaderModule({ code });
```

```wgsl
fn step(z: Real, c: Real) -> Real {
  return add(mul(z, z), c);
}
```

The [WGSL accuracy test](test/webgpu.html) does that recompile for each grade. How to load a prelude is in [docs/webgpu.md](docs/webgpu.md).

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
6. J.-M. Muller, N. Brisebarre, F. de Dinechin, C.-P. Jeannerod, V. Lefèvre et al.,
   *Handbook of Floating-Point Arithmetic*, Chapter 14.1.2, 2010.
7. Mioara Joldes, Jean-Michel Muller, Valentina Popescu, Warwick Tucker *CAMPARY: Cuda Multiple Precision Arithmetic Library and Applications*
   [[url](https://www.researchgate.net/publication/304919146_CAMPARY_Cuda_Multiple_Precision_Arithmetic_Library_and_Applications)]
8. Tomonori Kouya *Construction and Performance Evaluation of an Arbitrary-Precision Floating-Point Arithmetic Environment on CUDA* 2026 [[url](https://arxiv.org/abs/2608.00085)]

## License

MIT. See [LICENSE](LICENSE).
