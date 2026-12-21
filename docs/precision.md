# Precision and modes

## Backends

| Mode | Type | Width | Safe digits |
| --- | --- | --- | --- |
| `'number'` | `Single` | 53-bit `float64` | 15 |
| `'double'` | `Double` | 106-bit double-double | 26 |
| `'triple'` | `Triple` | 159-bit triple-double | 41 |
| `'quad'` | `Quad` | 212-bit quad-double | 56 |
| `'fixed'` | `Fixed` | binary `BigInt` | unbounded |

`'auto'` (default) selects the backend from `setPrecision(digits)`:

- `<= 15` → `Single`
- `<= 26` → `Double`
- `<= 41` → `Triple`
- `<= 56` → `Quad`
- `> 56` → `Fixed`

Default precision is 16, so a fresh import starts on `Double`.

## Setting precision

```js
import { setMode, setPrecision, getPrecision, backendTierFor } from 'jampary';

setMode('auto');
setPrecision(40);          // Triple
console.log(getPrecision());
console.log(backendTierFor(40)); // 'triple'

setMode('quad');           // force Quad regardless of digit budget
```

`createFloat(mode, digits?)` returns an isolated handle with the same ops bound to one backend. Use it when two parts of a program need different modes.

## Rounding

- Instance methods and static kernels keep working precision.
- Free functions `add`, `sub`, `mul`, `div`, `exp`, `log`, `pow`, `sin`, and `cos` round to the current digit budget.
- Pass an explicit rounding argument as a digit count or a `{ digits, bits }` object from `rounding(digits)`.

`toString()` with no argument prints a compact form. `toString(digits)` prints that many significant digits.

## Parsing

`from`, `float`, and each backend `fromString` accept decimal and scientific strings (`1.25`, `.5`, `1.25e-3`, `+42`).

Invalid strings such as `'hello'` or `''` throw `Error` (`invalid number "..."`). Expansion backends still accept the IEEE spellings `NaN`, `Infinity`, and `-Infinity`. `Fixed` has no NaN/Infinity encoding, so those strings throw there.

`from(v)` always returns a new object. `float(v)` may return the same object when `v` is already the active backend type.

## Transcendental range

`exp`, `log`, `pow`, `sin`, and `cos` use range reduction plus series or Newton iteration.

- `log(x)` requires `x > 0`. Expansion backends return NaN for non-positive input; `Fixed` throws.
- `pow(x, y)` uses integer powering when `y` is an integer. A negative base with a non-integer exponent is NaN on expansion backends and throws on `Fixed`.
- `sin` / `cos` reduce modulo `2π`. Very large arguments lose digits because reduction needs extra π precision.

## What not to use it for

Do not use JAMPARY for money. Binary backends and expansion arithmetic are built for scientific precision, not decimal currency rounding.
