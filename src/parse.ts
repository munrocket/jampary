/**
 * Decimal / special-float parse helpers used by the arithmetic backends.
 * Kept out of the optional math module so core arithmetic does not load
 * transcendental kernels.
 */

type float = number;

export function parseSpecialFloat(s: string): float | null {
  const t = s.trim();
  if (t === 'NaN' || t === '+NaN' || t === '-NaN') return NaN;
  if (t === 'Infinity' || t === '+Infinity') return Infinity;
  if (t === '-Infinity') return -Infinity;
  return null;
}

const DECIMAL_RE = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;

export function isDecimalString(s: string): boolean {
  return DECIMAL_RE.test(s.trim());
}

export function invalidNumber(kind: string, str: string): never {
  throw new Error(`${kind}: invalid number "${str}"`);
}

export function mixedBackends(op: string): never {
  throw new TypeError(`${op}: mixed backends`);
}

/** Shape checks so values stay usable across the core and math bundles. */
export function isFixedValue(x: any): boolean {
  return x != null && typeof x.bn === 'bigint' && typeof x.bits === 'number';
}

export function isF64x4Value(x: any): boolean {
  return x != null && typeof x.x3 === 'number';
}

export function isF64x3Value(x: any): boolean {
  return x != null && typeof x.x2 === 'number' && typeof x.x3 !== 'number';
}

export function isF64x2Value(x: any): boolean {
  return x != null && typeof x.hi === 'number' && typeof x.lo === 'number';
}

export function isF64Value(x: any): boolean {
  return x != null && typeof x.x === 'number' && typeof x.hi !== 'number' && typeof x.x0 !== 'number' && typeof x.bn !== 'bigint';
}
