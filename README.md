## JAMPARY: JAvascript Multiple Precision Arithmetic libraRY

Fast multiple-precision arithmetic in JavaScript/WGSL across any precision range.

Most arbitrary-precision libraries use one representation for everything, which makes moderate precision slow. JAMPARY puts five backends behind one API and automatically picks the fastest tier for your digit budget — native `float64` up to 15 digits, floating-point expansions (`Double`, `Triple`, `Quad`) up to 56 digits, and limb-aligned binary (`Fixed`) for unbounded precision.

Use it whenever you need fast numeric computation across changing or wide precision ranges: scientific computing, numerical solvers, fractal/deep-zoom rendering (`csqrAdd`, `frexp` included), or high-digit math where paying `BigInt` overhead at low precision is wasteful. Don't use it for money calculations.

| Mode | Type | Width | Safe digits |
| --- | --- | --- | --- |
| `'number'` | `Single` | 53-bit `float64` | 15 |
| `'double'` | `Double` | 106-bit double-double | 26 |
| `'triple'` | `Triple` | 159-bit triple-double | 41 |
| `'quad'` | `Quad` | 212-bit quad-double | 56 |
| `'fixed'` | `Fixed` | binary `BigInt` | unbounded |

`'auto'` (the default) selects the backend from `setPrecision(digits)`: 15 → `Single`, 26 → `Double`, 41 → `Triple`, 56 → `Quad`, then `Fixed`.

## Demos

Open the [live demos hub](https://munrocket.github.io/jampary/test/index.html) or jump straight to a page:

- [Pi calculator](https://munrocket.github.io/jampary/test/pi.html) — Chudnovsky series against other libraries, with a max digit count on each row
- [Pi infinity](https://munrocket.github.io/jampary/test/pi-infinity.html) — live π stream; Jampary climbs Double → Triple → Quad → Fixed, with selectable libraries
- [Mandelbrot benchmark](https://munrocket.github.io/jampary/test/mandelbrot.html) — split test and deep-zoom Mandelbrot render benchmark; Jampary uses fused `csqrAdd`
- [Ops & parse benchmark](https://munrocket.github.io/jampary/test/benchmark.html) — `+`, `-`, `*`, `/`, `string <-> arb`, `sin`, `cos`, `exp`, and `log` across digit counts (15, 26, 41, 56, 63, 100, 200...); missing APIs show `-`
- [Unit tests](https://munrocket.github.io/jampary/test/unit.html) — browser test suite runner

library	| add (+)	| sub (-)	| mul (*)	| div (/)	| str->arb | arb->str | ops geomean |	conv geomean
---
Jampary | 26.95 | 31.59 | 125.4 | 257.5 | 545.4 | 907.5 | 72.42 | 703.5
NaviaryBigDecimal | 25.09 | 28.74 | 162.3 | 454.5 | 1087 | 19.62 | 85.40 | 146.0
FixedPoint | 28.92 | 27.59 | 288.5 | 279.5 | 338.1 | 597.3 | 89.56 | 449.4
GmpWasm | 31.85 | 24.44 | 259.4 | 434.6 | 1033 | 1282 | 96.79 | 1151
LibbfWasm | 49.06 | 52.05 | 181.1 | 464.6 | 2459 | 3091 | 121.1 | 2757
BigFloat32 | 101.7 | 65.57 | 1811 | n/a | 2174 | 7352 | 229.4 | 3998
DashuWasm | 255.6 | 245.9 | 380.1 | 508.9 | 270833 | 1677083 | 332.1 | 673951
YaffleBigDecimal | 456.1 | 474.3 | 726.3 | 1225 | 414.9 | 644.4 | 662.4 | 517.1
SrknzlBigDecimal | 696.9 | 820.3 | 969.6 | 1033 | 603.6 | 827.2 | 869.9 | 706.6
BigNumberJs | 127.4 | 147.5 | 6906 | 11727 | 855.9 | 339.7 | 1111 | 539.2
DecimalJs | 217.0 | 210.6 | 10779 | 16477 | 1047 | 714.3 | 1688 | 864.6
BigJs | 597.4 | 532.2 | 23311 | 254973 | 771.1 | 472.6 | 6593 | 603.7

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

Static kernels such as `Double.add(x, y, out)` write into `out`. In-place use is `Double.add(x, y, x)`.

`from('hello')` and other invalid numeric strings throw on every backend.

Full documentation: [docs/](docs/README.md).

Force a backend when you already know the precision class:

```js
import { setMode, from } from 'jampary';

setMode('quad');
const q = from('1.0000000000000000000000000000000000000001');
```

## Limits

- There is no FMA / `Math.fma` path; expansion kernels use Dekker splitting and error-free transforms.
- This README does not claim a speed win over every BigInt decimal library. Run the benchmarks on your target precision and workload.

## Develop

```bash
npm install
npm run build
npm test
```

See [docs/](docs/README.md) for the API, mutation rules, and precision model.

## 2do

- [x] Five-tier ladder: `number` / Double / Triple / Quad / Fixed
- [x] Pi / mandelbrot / ops testing page
- [x] Further arithmetic and parse performance work
- [ ] Publish the current sources to npm
- [ ] Add WebGPU library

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
