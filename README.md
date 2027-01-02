## JAMPARY: JAvascript Multiple Precision Arithmetic libraRY

Fastest arbitrary-precision arithmetic in JavaScript/WGSL across any precision range.

Most arbitrary-precision libraries use one representation for everything, which makes precision less than 56 digits dramatically slow. JAMPARY puts five backends behind one `Real` API. You pick precision at construction: native `float64` up to 15 digits, floating-point expansions (`F64x2`, `F64x3`, `F64x4`) up to 56 digits, and limb-aligned binary (`Fixed`) with `BigInt` for unbounded precision. Also no one support GPU.

Use it whenever you need fast numeric computation across changing or wide precision ranges: fractal rendering, scientific computing, numerical solvers. Don't use it for money calculations, it's not focused on rounding yet.

```mermaid
flowchart LR
  api["Real constructor"]
  api --> f64["F64 · 15 digits"]
  api --> f64x2["F64x2 · 26 digits"]
  api --> f64x3["F64x3 · 41 digits"]
  api --> f64x4["F64x4 · 56 digits"]
  api --> fixed["Fixed · unbounded"]
  f64 --> same["identical backend API"]
  f64x2 --> same
  f64x3 --> same
  f64x4 --> same
  fixed --> same
```

## Demos

- [Ops benchmark](https://munrocket.github.io/jampary/#benchmark) — `+`, `-`, `*`, `/`, string ↔ Real, `sin`, `cos`, `exp`, `log`, and `pow` across digit counts (15, 26, 41, 56, 63, 100, 200...); missing APIs show `-`
- [Pi calculator](https://munrocket.github.io/jampary/#pi) — Chudnovsky series with exact digit count
- [Pi infinity](https://munrocket.github.io/jampary/#pi-infinity) — live π stream with selectable libraries
- [Mandelbrot](https://munrocket.github.io/jampary/#mandelbrot) — cpu Mandelbrot render benchmark; Jampary uses `jampary/mandel` (`csqrAdd`)
- [Unit tests](https://munrocket.github.io/jampary/#unit) — CPU suites plus WebGPU/WGSL suites (GPU half needs a browser with WebGPU)
- [WGSL accuracy test](https://munrocket.github.io/jampary/#webgpu) — `f32` / `f32x2` / `f32x3` / `f32x4` / `fixed` GPU Jampary vs CPU Jampary

## Mean */+/ ops benchmark in ns/op

| library | 15 digits | 26 digits | 41 digits | 56 digits | 100 digits | 300 digits | 500 digits |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Jampary | 5.59 | 7.19 | 18.22 | 31.76 | 50.08 | 113 | 212.3 |
| GmpWasm | 11.26 | 20.13 | 46.41 | 52.01 | 91 | 270 | 494.5 |
| FixedPoint | 21.33 | 32.33 | 39.87 | 43.09 | 65.07 | 165.3 | 310.3 |
| NaviaryBigDecimal | 25.86 | 34.45 | 39.59 | 45.33 | 57.88 | 134.5 | fail |
| LibbfWasm | 43.11 | 50.26 | 60.27 | 65.28 | 119.5 | 385.5 | 821.2 |
| BigFloat32 | 58.72 | 62.43 | 89.02 | 110.5 | 191.5 | 719.6 | 1474 |
| DashuWasm | 142 | 249.4 | 257.7 | 267.9 | 317.2 | 616.5 | 29515 |
| YaffleBigDecimal | 169.1 | 237.3 | 278.7 | 281.4 | 395.1 | 990.4 | 2397 |
| SrknzlBigDecimal | 213.6 | 234 | 266 | 271.2 | 376.8 | 999 | 2119 |
| BigNumberJs | 217.8 | 252.1 | 290.5 | 347.5 | 550.3 | 1716 | 3216 |
| DecimalJs | 359.1 | 420.9 | 530.5 | 655.9 | 1053 | 3520 | 6460 |
| BigJs | 554.2 | 1090 | 1931 | 2989 | 7063 | 38034 | 81012 |

## Install

```bash
npm install jampary
```

## Usage

The package is ESM-only. Node and bundlers load `dist/jampary.esm.js` through `import`. Browser pages load the IIFE `dist/jampary.js`.

```js
import { Real } from 'jampary';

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

Optional transcendentals:

```js
import { sin, exp } from 'jampary/math';

const y = sin(x);               // allocates
sin(x, out);                    // dest last
const pi = Real.Pi(40);         // also Real.E(spec), Real.Ln2(spec)
```

## Mutation

Instance methods **mutate the receiver** and return `this`. Free `add(a, b)` allocates and leaves inputs unchanged.

```js
out.copy(z).sqr().add(c)     // good style for hot-loop, out - mutated
out.copy(z.sqr()).add(c)     // `sqr()` mutates `z`
const sum = clone(a).add(b); // a stays 5, new object created
const fresh = add(a, b);     // allocates; a and b unchanged
```

Full documentation: [docs/](docs/README.md). Fast loops: [docs/performance.md](docs/performance.md).

## WebGPU

The GPU code uses the same architecture as the CPU library: `f32`, `f32x2`, `f32x3`, `f32x4`, and `fixed`, behind one `Real` type. WGSL cannot switch backends at runtime, so each accuracy needs its prelude inlined at the top of the shader. `wgslPrelude(limbs)` returns that chunk, and changing accuracy recompiles the shader with the matching prelude.

```js
import { initWebGPU, wgslPrelude } from 'jampary/webgpu';

await initWebGPU(device);
const code = wgslPrelude(2) + shader;
device.createShaderModule({ code });
```

```wgsl
fn step(z: Real, c: Real) -> Real {
  return add(mul(z, z), c);
}
```

For a plain script tag, load `dist/webgpu.js` and use `JamparyWebGPU`. Both builds work independently of the CPU library. See the [WebGPU guide](docs/webgpu.md) and the [WGSL accuracy test](test/webgpu.html).

## Develop

```bash
npm install
npm run build
npm test
```

See [docs/](docs/README.md) for mutation rules, precision model and how to write fast mutating loops.

## 2do

- [x] Five-tier ladder: `f64` / `f64x2` / `f64x3` / `f64x4` / `fixed`
- [x] Pi / mandelbrot / ops testing page
- [x] Further arithmetic and parse performance work
- [x] WebGPU `Real` library (`f32`, `f32x2`, `f32x3`, `f32x4`, `fixed`)
- [x] Publish the current sources to npm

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
