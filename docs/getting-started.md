# Getting started

## Install

```bash
npm install jampary
```

The package ships ESM (`dist/jampary.esm.js`), a browser IIFE (`dist/jampary.js`), and TypeScript declarations (`dist/jampary.d.ts`).

## First program

```js
import { setMode, setPrecision, from, clone, add, exp, log } from 'jampary';

setMode('auto');
setPrecision(40);

const a = from('1.4142135623730950488016887242096980785696');
const b = from('1.7320508075688772935274463415058723669428');

// Instance methods mutate. Clone first if you still need `a`.
const sum = clone(a).add(b);
console.log(sum.toString(40));

// Free functions allocate a new value and round to the current digit budget.
console.log(add(a, b).toString(40));
console.log(exp(1).toString(40));
console.log(log(2).toString(40));
```

## Browser

```html
<script src="https://unpkg.com/jampary/dist/jampary.js"></script>
<script>
  Jampary.setMode('fixed');
  Jampary.setPrecision(50);
  const x = Jampary.from('3.14159265358979323846264338327950288419716939937510');
  const y = Jampary.clone(x).mul(Jampary.from('2'));
  console.log(y.toString(50));
</script>
```

## Develop

```bash
npm install
npm run build
npm test
```

`npm test` runs the Node unit suite in `test/unit.js`. Browser demos live under `test/`.

For hot loops, reuse objects and mutate them. See [Fastest code](performance.md).
