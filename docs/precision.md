# Precision

## Backends

| Spec | Type | Width | Safe digits |
| --- | --- | --- | --- |
| `'f64'` | `F64` | 53-bit `float64` | 15 |
| `'f64x2'` | `F64x2` | 106-bit double-double | 26 |
| `'f64x3'` | `F64x3` | 159-bit triple-double | 41 |
| `'f64x4'` | `F64x4` | 212-bit quad-double | 56 |
| `'fixed'` | `Fixed` | binary `BigInt` | unbounded |

A digit count selects the backend:

- `<= 15` → `F64`
- `<= 26` → `F64x2`
- `<= 41` → `F64x3`
- `<= 56` → `F64x4`
- `> 56` → `Fixed`

A digit count above 56 selects `Fixed` and sizes bits from that digit budget. `Real('fixed')`, `Real.One('fixed')`, and `Real.from(v, 'fixed')` use the default width of 64 bits.

## Choosing precision

```js
import { Real, backendTierFor } from 'jampary';

const x = Real.from('1.25', 40);     // F64x3
const y = Real.from('1.25', 'f64x4');
console.log(backendTierFor(40));     // 'f64x3'
```

Each value keeps the backend chosen at construction. Mix backends only after an explicit conversion:

```js
const a = Real.from('1.25', 'f64x2');
const b = Real.from(a, 40);          // convert to F64x3
```

## Rounding

Instance methods, dest-last kernels, and free arithmetic keep the backend’s working precision. `toString()` with no argument prints a compact form. `toString(digits)` prints that many significant digits.

## Parsing

`Real.from(v, spec)` and `x.from(v)` accept decimal and scientific strings (`1.25`, `.5`, `1.25e-3`, `+42`), numbers, bigints, and other `Real` values.

Invalid strings such as `'hello'` or `''` throw `Error` (`invalid number "..."`). Expansion backends still accept the IEEE spellings `NaN`, `Infinity`, and `-Infinity`. `Fixed` has no NaN/Infinity encoding, so those strings throw there.

`Real.from(v, spec)` always returns a new object. `x.from(v)` mutates `x`.

## Transcendental range

`exp`, `log`, `pow`, `sin`, and `cos` live in `jampary/math`. They use range reduction plus series or Newton iteration.

- `log(x)` requires `x > 0`. Expansion backends return NaN for non-positive input; `Fixed` throws.
- `pow(x, y)` uses integer powering when `y` is an integer. A negative base with a non-integer exponent is NaN on expansion backends and throws on `Fixed`.
- `sin` / `cos` reduce modulo `2π`. Very large arguments lose digits because reduction needs extra π precision.

## What not to use it for

Do not use JAMPARY for money. Binary backends and expansion arithmetic are built for scientific precision, not decimal currency rounding.
