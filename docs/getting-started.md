# Getting started

## Install

```bash
npm install jampary
```

The package is ESM-only. Node and bundlers load `dist/jampary.esm.js`. Browser pages load the IIFE `dist/jampary.js`. TypeScript declarations are `dist/jampary.d.ts`. Optional transcendentals ship as `dist/math.esm.js`.

## First program

```js
import { Real, add, clone } from 'jampary';

const a = Real.from('1.4142135623730950488016887242096980785696', 40);
const b = Real.from('1.7320508075688772935274463415058723669428', 40);

const sum = add(a, b);          // allocates; a and b stay unchanged
console.log(sum.toString(40));

a.add(b);                       // mutates a
console.log(clone(a).toString(40));
```

Optional transcendentals live in `jampary/math`:

```js
import { Real } from 'jampary';
import { sin, exp, log } from 'jampary/math';

const x = Real.from('0.5', 40);
console.log(sin(x).toString(40));
console.log(exp(x).toString(40));
console.log(log(Real.from('2', 40)).toString(40));
console.log(Real.Pi(40).toString(40));
```

## Browser

```html
<script src="https://unpkg.com/jampary/dist/jampary.js"></script>
<script>
  const Real = Jampary.Real;
  const x = Real.from('3.14159265358979323846264338327950288419716939937510', 50);
  const y = Real.clone(x).mul(Real.from('2', 50));
  console.log(y.toString(50));
</script>
```

Load `dist/math.js` as `JamparyMath` when you need `sin` / `cos` / `exp` / `log` / `pow`.

## Develop

Requires Node.js >= 22 for running the test suite.

```bash
npm install
npm run build
npm test
```

`npm test` runs the Node unit suite in `test/unit.js`. Browser demos live under `test/`.

For hot loops, reuse objects and mutate them. See [Fastest code](performance.md).
