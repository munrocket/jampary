# API

Import from `'jampary'`. Browser global: `Jampary`.

## Mode and precision

| Function | Description |
| --- | --- |
| `setMode(mode)` | `'auto' \| 'number' \| 'double' \| 'triple' \| 'quad' \| 'fixed'` |
| `getMode()` | Current mode |
| `setPrecision(digits)` | Digit budget; in `'auto'` also switches backend |
| `getPrecision()` | Current digit budget |
| `backendTierFor(digits, mode?)` | Concrete tier name |
| `backendFor(mode?)` | Active class: `Single`, `Double`, `Triple`, `Quad`, or `Fixed` |
| `createFloat(mode?, digits?)` | Isolated handle with bound ops |
| `rounding(digits)` | `{ digits, bits }` |

## Conversion

| Function | Description |
| --- | --- |
| `from(v)` | New value on the active backend |
| `float(v)` | Convert; may alias if `v` is already the active type |
| `clone(x, out?)` | Copy |
| `toNumber(v)` | Native `number` approximation |
| `trimToDigits(v, digits)` | Round to significant decimal digits |

Invalid strings throw. See [Precision](precision.md).

## Arithmetic

Free functions allocate and round to the digit budget:

- `add(a, b, r?)`, `sub`, `mul`, `div`
- `exp(a, r?)`, `log(a, r?)`, `sin(a, r?)`, `cos(a, r?)`
- `pow(a, b, r?)`
- `cmp(a, b)` → `-1 | 0 | 1`

Instance methods mutate and keep working precision. See [Mutation](mutation.md).

```js
const x = from('2');
x.sqrt();
clone(x).exp();
from('9').pow(from('0.5'));
```

## Hot-loop helpers

- `addInPlace`, `subInPlace`, `mulInPlace`, `sqrInPlace`
- `csqrAdd(zx, zy, cx, cy)` — Mandelbrot step
- `frexp(v, out?)`, `deltaDivScale`, `negLog10Abs`
- `ZERO`, `ONE`

## Backend classes

`Single`, `Double`, `Triple`, `Quad`, and `Fixed` share this shape:

**Returning static methods:** `clone`, `from`, `fromNumber`, `fromString`, `cmp`, `isZero`, `sign`, `roundToDigits`, `trimToDigits`, `deltaDivScale`

**Kernel static methods** (`out` required): `add`, `sub`, `mul`, `div`, `abs`, `neg`, `inv`, `sqr`, `sqrt`, `max`, `min`, `exp`, `log`, `sin`, `cos`, `pow`, `addNumber`, `subNumber`, `mulNumber`, `divNumber`, `csqrAdd`

**Instance methods** (mutate `this`): the same arithmetic names, plus `addFrom` / `*Number`, comparisons (`eq`, `lt`, …), `sign` (query, returns `-1 | 0 | 1`), `toNumber`, `toString`, `toScientific`, `toExponential`

Expansion backends also expose `Pi`, `E`, and `Log2`.

`Fixed.fromString(str, bits?)` can take an explicit fractional bit width.

## `createFloat` handle

```js
const F = createFloat('quad', 50);
const x = F.float('1.25');
console.log(F.exp(x).toString(40));
console.log(F.pow('2', '10').toString(20));
```

The handle includes `add`/`sub`/`mul`/`div`, `exp`/`log`/`sin`/`cos`/`pow`, in-place ops, `clone`, `cmp`, and conversion helpers. It does not change the process-wide mode.

## Types

- `FloatMode`, `BackendTier`, `FloatValue`, `FloatInput`
- `Rounding`, `RoundingArg`, `FloatHandle`, `FrexpParts`
