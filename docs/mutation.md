# Mutation

JAMPARY has three arithmetic styles. They do not share the same mutation or rounding rules.

## 1. Instance methods mutate

`add`, `sub`, `mul`, `div`, `sqrt`, `exp`, `log`, `sin`, `cos`, `pow`, `abs`, `neg`, `inv`, `sqr`, `max`, and `min` write into the receiver and return `this`. `sign()` returns `-1`, `0`, or `1` and leaves the receiver unchanged.

```js
const a = from('2');
const b = from('3');
const same = a.add(b);

console.log(same === a); // true
console.log(a.toString()); // 5
console.log(b.toString()); // 3
```

To keep the original value, clone first:

```js
const sum = clone(a).add(b);
```

Instance methods keep the backend’s full working precision. They do **not** round to `getPrecision()`.

Instance methods expect the same backend class. `triple.add(doubleValue)` is not a conversion API. Convert with `from()` after choosing the mode, or use a free function such as `add(tripleValue, doubleValue)`, which converts through the active backend.

`addFrom`, `subFrom`, `mulFrom`, and `divFrom` accept numbers, strings, and other values, then mutate the receiver. `addNumber` and friends accept a native `number`.

## 2. Free functions allocate

```js
import { add, mul, exp } from 'jampary';

const s = add(a, b);   // new value; a and b unchanged
const p = mul(a, b);
const e = exp(a);
```

Free functions:

- accept `FloatValue | number | string | bigint`
- convert inputs to the active backend
- round the result to the current digit budget (`setPrecision`, default 16)

They are the safer default for ordinary application code.

## 3. Static kernels write to `out`

```js
const out = new Double();
Double.add(x, y, out);   // out = x + y
Double.add(x, y, x);     // in-place
```

Kernels exist for hot loops. They do not allocate except inside the callee’s scratch space. `out` may alias an input.

In-place unified helpers (`addInPlace`, `mulInPlace`, `sqrInPlace`, `clone`) follow the same `out` convention.

## Constants

`ZERO`, `ONE`, and backend constants such as `Double.Pi` are frozen. Mutating them throws. Clone a constant before using an instance method:

```js
clone(ONE).add(from(2));
```

## Precision changes

`setPrecision()` and `setMode()` change the active backend for **new** values. Existing objects keep their original class. After a precision change, convert with `from()` before mixing values in instance methods.
