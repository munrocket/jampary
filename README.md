## JAMPARY: JAvascript Multiple Precision Arithmetic libraRY

One API covers five backends and switches them by digit budget:

| Mode | Type | Width | Safe digits |
| --- | --- | --- | --- |
| `'number'` | `Single` | 53-bit `float64` | 15 |
| `'double'` | `Double` | 106-bit double-double | 26 |
| `'triple'` | `Triple` | 159-bit triple-double | 41 |
| `'quad'` | `Quad` | 212-bit quad-double | 56 |
| `'fixed'` | `Fixed` | binary `BigInt` | unbounded |

`'auto'` (the default) picks the backend from `setPrecision(digits)`: 15 → `Single`, 26 → `Double`, 41 → `Triple`, 56 → `Quad`, then `Fixed`.

Use it when a project needs more than IEEE doubles, wants expansion arithmetic for modest precision, and still needs a BigInt path past 56 digits. Deep-zoom helpers (`csqrAdd`, `digitsForScale`, `frexp`) are built in.

## Install

```bash
npm install jampary
```

The published npm package is [jampary 0.0.2](https://www.npmjs.com/package/jampary). That tarball is older than this repository. Until a new publish, use the GitHub source:

```bash
git clone https://github.com/munrocket/jampary.git
cd jampary
npm install
npm run build
```

Then load `dist/jampary.js` in the browser, or import `dist/jamapry.esm.js`.

## Usage

Browser:

```html
<script src="dist/jampary.js"></script>
<script>
  Jampary.setFloatMode('auto');
  Jampary.setPrecision(40);

  const a = Jampary.from('1.4142135623730950488016887242096980785696');
  const b = Jampary.from('1.7320508075688772935274463415058723669428');
  const sum = Jampary.clone(a).add(b);
  console.log(sum.toString(40));
</script>
```

ES modules:

```js
import { setFloatMode, setPrecision, from, clone } from './dist/jamapry.esm.js';

setFloatMode('fixed');
setPrecision(50);

const x = from('3.14159265358979323846264338327950288419716939937510');
const y = clone(x).mul(from('2'));
console.log(y.toString(50));
```

Instance methods (`add`, `sub`, `mul`, `div`, `sqrt`) keep the active backend’s full working precision. Free functions such as `add(a, b)` round to the current digit budget (16 by default).

Force a backend when you already know the precision class:

```js
Jampary.setFloatMode('quad');
const q = Jampary.from('1.0000000000000000000000000000000000000001');
```

## Demos

- [Ops and parse benchmark](https://munrocket.github.io/jampary/test/benchmark.html) · local: [`test/benchmark.html`](test/benchmark.html)
- Mandelbrot benchmark: [`test/mandelbrot.html`](test/mandelbrot.html)
- Pi calculator: [`test/pi.html`](test/pi.html) — Chudnovsky series against other arbitrary-precision libraries
- Pi infinity: [`test/pi-infinity.html`](test/pi-infinity.html) — live π that climbs Double → Triple → Quad → Fixed

Serve the repo and open a demo:

```bash
npm run serve
```

Then visit `http://localhost:1234/test/pi-infinity.html`.

## Limits

- There is no FMA / `Math.fma` path; expansion kernels use Dekker splitting and error-free transforms.
- The npm tarball lags this tree. Build from GitHub for the current ladder, `Fixed` formatter, and π pages.
- Expansion `toString` still drops trailing zeros; request extra digits and truncate when a fixed width matters.
- This README does not claim a speed win over every BigInt decimal library. Run the local benchmarks on your workload.

## Develop

```bash
npm install
npm run build
npm test
npm run test:e2e
```

## 2do

- [x] Five-tier ladder: `number` / Double / Triple / Quad / Fixed
- [x] `'auto'` backend selection by digit budget
- [x] Pi calculator (`test/pi.html`)
- [x] Pi infinity (`test/pi-infinity.html`)
- [ ] Publish the current sources to npm
- [ ] Emit TypeScript declarations
- [ ] Keep trailing zeros in expansion `toString` when a digit count is requested
- [ ] Further arithmetic and parse performance work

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
   *High-Performance Branch-Free Algorithms for Extended-Precision Floating-Point Arithmetic*, SC25, 2025.
5. Donald E. Knuth, *The Art of Computer Programming*, Vol. 2; T. J. Dekker,
   error-free transforms (`twoSum`, `twoProd`) used by the expansion kernels.
6. Mioara Joldes, Olivier Marty, Jean-Michel Muller, Valentina Popescu,
   *Arithmetic algorithms for extended precision using floating-point expansions*, 2015.
   [[pdf](https://hal.archives-ouvertes.fr/hal-01111551v2/document)]
7. J.-M. Muller, Valentina Popescu, Ping Tak Peter Tang,
   *A new multiplication algorithm for extended precision using floating-point expansions*, 2016.
   [[pdf](http://perso.ens-lyon.fr/jean-michel.muller/Expansions_ARITH_23.pdf)]
8. J.-M. Muller, N. Brisebarre, F. de Dinechin, C.-P. Jeannerod, V. Lefèvre et al.,
   *Handbook of Floating-Point Arithmetic*, Chapter 14.1.2, 2010.
9. CAMPARY: multiple precision arithmetic routines for GPUs.
   [[code](https://homepages.laas.fr/mmjoldes/campary/)]

## License

MIT. See [LICENSE](LICENSE).
