# Mutation

JAMPARY has three arithmetic styles.

## 1. Free functions allocate

```js
import { add, mul } from 'jampary';

const s = add(a, b);   // new value; a and b unchanged
const p = mul(a, b);
```

Free functions take existing `Real` values on the same backend. They allocate a result and do not mutate inputs.

## 2. Instance methods mutate

`add`, `sub`, `mul`, `div`, `sqrt`, `abs`, `neg`, `inv`, `sqr`, `max`, and `min` write into the receiver and return `this`. `sign()` returns `-1`, `0`, or `1` and leaves the receiver unchanged. `from(v)` writes into the receiver and keeps its backend.

```js
const a = Real.from('2', 40);
const b = Real.from('3', 40);
const same = a.add(b);

console.log(same === a); // true
console.log(a.toString()); // 5
console.log(b.toString()); // 3
```

To keep the original value, clone first:

```js
const sum = clone(a).add(b);
```

`Real.clone(x)`, `clone(x)`, and `x.clone()` allocate a new object of the same backend as `x`. Clone is for keeping a value, not for hot-loop reuse. Use `dst.copy(src)` to reuse a buffer.

Instance methods expect the same backend. Mixed backends throw. Convert with `Real.from(value, spec)`.

`addFrom`, `subFrom`, `mulFrom`, and `divFrom` accept numbers, strings, and other values, then mutate the receiver. `addNumber` and friends accept a native `number`.

## 3. Dest-last kernels write to `out`

```js
Real.add(x, y, out);     // out = x + y
out.copy(x).add(y);      // same result, instance chain
```

Read a dest-last call as reverse Polish notation: inputs first, destination last. These kernels exist for hot loops. They do not allocate. `out` may alias an input.

`out.copy(x.sqr()).add(y)` mutates `x`, because `sqr()` writes into its receiver. Use `out.copy(x).sqr().add(y)`.

## Optional math

`sin` / `cos` / `log` / `exp` / `pow` from `jampary/math` follow the same split: `sin(a)` allocates, `sin(a, out)` writes `out`.
