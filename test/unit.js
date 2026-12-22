import { test } from '../node_modules/zora/dist/bundle/index.mjs';
import {
  F64, F64x2, F64x3, F64x4, Fixed,
  setPrecision, setMode, from, float, backendFor, getPrecision,
  add, sub, mul, div, exp, log, sin, cos, pow, toNumber, csqrAdd,
} from '../dist/jampary.esm.js';

const BACKENDS = [
  { name: 'F64', Ctor: F64 },
  { name: 'F64x2', Ctor: F64x2 },
  { name: 'F64x3', Ctor: F64x3 },
  { name: 'F64x4', Ctor: F64x4 },
  { name: 'Fixed', Ctor: Fixed },
];

const RETURNING = [
  'clone', 'fromNumber', 'fromString', 'from', 'cmp', 'isZero', 'sign',
  'roundToDigits', 'trimToDigits', 'deltaDivScale',
];
const VOID_OUT = [
  'add', 'sub', 'mul', 'div',
  'addNumber', 'subNumber', 'mulNumber', 'divNumber',
  'abs', 'neg', 'inv', 'sqr', 'sqrt',
  'max', 'min',
  'exp', 'log', 'sin', 'cos', 'pow',
];
const INSTANCE = [
  'add', 'sub', 'mul', 'div',
  'addFrom', 'subFrom', 'mulFrom', 'divFrom',
  'addNumber', 'subNumber', 'mulNumber', 'divNumber',
  'abs', 'neg', 'inv', 'sqr', 'sqrt',
  'sign', 'max', 'min',
  'exp', 'log', 'sin', 'cos', 'pow',
  'cmp', 'toNumber', 'toString', 'toScientific', 'toExponential',
  'frexp', 'log10Abs', 'negLog10Abs', 'toBigIntFixed', 'isZero',
];

function near(a, b, eps = 1e-12) {
  return Math.abs(a - b) <= eps;
}

test('shared static signatures', t => {
  for (const { name, Ctor } of BACKENDS) {
    for (const method of RETURNING) {
      t.equal(typeof Ctor[method], 'function', `${name}.${method} exists`);
    }
    t.equal(Ctor.clone.length, 1, `${name}.clone arity`);
    t.equal(Ctor.fromNumber.length, 1, `${name}.fromNumber arity`);
    t.equal(Ctor.fromString.length, 1, `${name}.fromString arity`);
    t.equal(Ctor.from.length, 1, `${name}.from arity`);
    t.equal(Ctor.cmp.length, 2, `${name}.cmp arity`);
    t.equal(Ctor.isZero.length, 1, `${name}.isZero arity`);
    t.equal(Ctor.sign.length, 1, `${name}.sign arity`);
    t.equal(Ctor.deltaDivScale.length, 4, `${name}.deltaDivScale arity`);

    for (const method of VOID_OUT) {
      t.equal(typeof Ctor[method], 'function', `${name}.${method} exists`);
    }
    t.equal(Ctor.add.length, 3, `${name}.add arity`);
    t.equal(Ctor.mul.length, 3, `${name}.mul arity`);
    t.equal(Ctor.addNumber.length, 3, `${name}.addNumber arity`);
    t.equal(Ctor.abs.length, 2, `${name}.abs arity`);
    t.equal(Ctor.max.length, 3, `${name}.max arity`);
    t.equal(Ctor.min.length, 3, `${name}.min arity`);
    t.equal(Ctor.sqr.length, 2, `${name}.sqr arity`);
    t.equal(Ctor.exp.length, 2, `${name}.exp arity`);
    t.equal(Ctor.pow.length, 3, `${name}.pow arity`);
    t.equal(typeof Ctor.csqrAdd, 'function', `${name}.csqrAdd exists`);
    t.equal(Ctor.csqrAdd.length, 4, `${name}.csqrAdd arity`);
  }
});

test('shared instance signatures', t => {
  for (const { name, Ctor } of BACKENDS) {
    const x = Ctor.fromNumber(1.25);
    for (const method of INSTANCE) {
      t.equal(typeof x[method], 'function', `${name}#${method} exists`);
    }
  }
});

test('returning conversion and query methods', t => {
  for (const { name, Ctor } of BACKENDS) {
    const x = Ctor.fromNumber(1.5);
    const cloned = Ctor.clone(x);
    t.ok(cloned !== x, `${name}.clone returns a new value`);
    t.ok(near(cloned.toNumber(), 1.5), `${name}.clone value`);

    const fromNum = Ctor.fromNumber(2.25);
    t.ok(fromNum instanceof Ctor, `${name}.fromNumber returns ${name}`);
    t.ok(near(fromNum.toNumber(), 2.25), `${name}.fromNumber value`);

    const fromStr = Ctor.fromString('3.5');
    t.ok(fromStr instanceof Ctor, `${name}.fromString returns ${name}`);
    t.ok(near(fromStr.toNumber(), 3.5), `${name}.fromString value`);

    const fromVal = Ctor.from(4.5);
    t.ok(fromVal instanceof Ctor, `${name}.from returns ${name}`);
    t.ok(near(fromVal.toNumber(), 4.5), `${name}.from number`);

    t.equal(Ctor.cmp(Ctor.fromNumber(1), Ctor.fromNumber(2)), -1, `${name}.cmp`);
    t.equal(Ctor.isZero(Ctor.fromNumber(0)), true, `${name}.isZero`);
    t.equal(Ctor.sign(Ctor.fromNumber(-4)), -1, `${name}.sign negative`);
    t.equal(Ctor.sign(Ctor.fromNumber(0)), 0, `${name}.sign zero`);
    t.equal(Ctor.sign(Ctor.fromNumber(4)), 1, `${name}.sign positive`);
    t.ok(Ctor.roundToDigits(x, 8) instanceof Ctor, `${name}.roundToDigits returns a value`);
    t.ok(Ctor.trimToDigits(x, 8) instanceof Ctor, `${name}.trimToDigits returns a value`);
    t.equal(typeof Ctor.deltaDivScale(Ctor.fromNumber(3), Ctor.fromNumber(1), 1, 0), 'number', `${name}.deltaDivScale`);
  }
});

test('void arithmetic kernels require out', t => {
  for (const { name, Ctor } of BACKENDS) {
    const x = Ctor.fromNumber(6);
    const y = Ctor.fromNumber(2);
    const out = Ctor.fromNumber(0);

    t.equal(Ctor.add(x, y, out), undefined, `${name}.add returns void`);
    t.ok(near(out.toNumber(), 8), `${name}.add writes out`);

    t.equal(Ctor.sub(x, y, out), undefined, `${name}.sub returns void`);
    t.ok(near(out.toNumber(), 4), `${name}.sub writes out`);

    t.equal(Ctor.mul(x, y, out), undefined, `${name}.mul returns void`);
    t.ok(near(out.toNumber(), 12), `${name}.mul writes out`);

    t.equal(Ctor.div(x, y, out), undefined, `${name}.div returns void`);
    t.ok(near(out.toNumber(), 3), `${name}.div writes out`);

    t.equal(Ctor.addNumber(x, 1.5, out), undefined, `${name}.addNumber returns void`);
    t.ok(near(out.toNumber(), 7.5), `${name}.addNumber writes out`);

    t.equal(Ctor.abs(Ctor.fromNumber(-3), out), undefined, `${name}.abs returns void`);
    t.ok(near(out.toNumber(), 3), `${name}.abs writes out`);

    t.equal(Ctor.max(Ctor.fromNumber(-2), Ctor.fromNumber(5), out), undefined, `${name}.max returns void`);
    t.ok(near(out.toNumber(), 5), `${name}.max writes out`);

    t.equal(Ctor.min(Ctor.fromNumber(-2), Ctor.fromNumber(5), out), undefined, `${name}.min returns void`);
    t.ok(near(out.toNumber(), -2), `${name}.min writes out`);

    t.equal(Ctor.sqr(Ctor.fromNumber(3), out), undefined, `${name}.sqr returns void`);
    t.ok(near(out.toNumber(), 9), `${name}.sqr writes out`);
  }
});

test('in-place static kernels are safe', t => {
  for (const { name, Ctor } of BACKENDS) {
    const x = Ctor.fromNumber(5);
    const y = Ctor.fromNumber(2);
    Ctor.add(x, y, x);
    t.ok(near(x.toNumber(), 7), `${name} add(x, y, x)`);

    const a = Ctor.fromNumber(9);
    Ctor.mul(a, a, a);
    t.ok(near(a.toNumber(), 81), `${name} mul(x, x, x)`);

    const b = Ctor.fromNumber(4);
    Ctor.addNumber(b, 1.25, b);
    t.ok(near(b.toNumber(), 5.25), `${name} addNumber(x, f, x)`);
  }
});

test('from(v) check order and same-type copy', t => {
  const q = F64x4.fromNumber(1.25);
  const tr = F64x3.fromNumber(1.25);
  const d = F64x2.fromNumber(1.25);
  const s = F64.fromNumber(1.25);
  const f = Fixed.fromNumber(1.25);

  for (const { name, Ctor } of BACKENDS) {
    const fromBig = Ctor.from(5n);
    t.ok(fromBig instanceof Ctor, `${name}.from bigint`);
    t.ok(near(fromBig.toNumber(), 5), `${name}.from bigint value`);

    t.ok(near(Ctor.from(q).toNumber(), 1.25), `${name}.from F64x4`);
    t.ok(near(Ctor.from(tr).toNumber(), 1.25), `${name}.from F64x3`);
    t.ok(near(Ctor.from(d).toNumber(), 1.25), `${name}.from F64x2`);
    t.ok(near(Ctor.from(s).toNumber(), 1.25), `${name}.from F64`);
    t.ok(near(Ctor.from(f).toNumber(), 1.25), `${name}.from Fixed`);
    t.ok(near(Ctor.from(1.25).toNumber(), 1.25), `${name}.from number`);
    t.ok(near(Ctor.from('1.25').toNumber(), 1.25), `${name}.from string`);

    const same = Ctor.fromNumber(2.5);
    const copy = Ctor.from(same);
    t.ok(copy !== same, `${name}.from same-type returns a copy`);
    t.ok(near(copy.toNumber(), 2.5), `${name}.from same-type value`);
  }
});

test('instance methods mutate this and return this', t => {
  for (const { name, Ctor } of BACKENDS) {
    const x = Ctor.fromNumber(4);
    const y = Ctor.fromNumber(1.5);
    t.equal(x.add(y), x, `${name}#add returns this`);
    t.ok(near(x.toNumber(), 5.5), `${name}#add mutates this`);

    const a = Ctor.fromNumber(4);
    t.equal(a.addFrom('1.5'), a, `${name}#addFrom returns this`);
    t.ok(near(a.toNumber(), 5.5), `${name}#addFrom mutates this`);

    const b = Ctor.fromNumber(4);
    t.equal(b.addNumber(1.5), b, `${name}#addNumber returns this`);
    t.ok(near(b.toNumber(), 5.5), `${name}#addNumber mutates this`);

    const c = Ctor.fromNumber(-3);
    t.equal(c.abs(), c, `${name}#abs returns this`);
    t.ok(near(c.toNumber(), 3), `${name}#abs mutates this`);

    const d = Ctor.fromNumber(-7);
    t.equal(d.sign(), -1, `${name}#sign negative`);
    t.ok(near(d.toNumber(), -7), `${name}#sign leaves this unchanged`);

    const e = Ctor.fromNumber(2);
    t.equal(e.max(Ctor.fromNumber(9)), e, `${name}#max returns this`);
    t.ok(near(e.toNumber(), 9), `${name}#max mutates this`);

    const f = Ctor.fromNumber(2);
    t.equal(f.min(Ctor.fromNumber(-4)), f, `${name}#min returns this`);
    t.ok(near(f.toNumber(), -4), `${name}#min mutates this`);
  }
});

test('abs sign max min kernels and aliasing', t => {
  for (const { name, Ctor } of BACKENDS) {
    const out = Ctor.fromNumber(0);
    Ctor.abs(Ctor.fromNumber(-1.5), out);
    t.ok(near(out.toNumber(), 1.5), `${name}.abs(-1.5)`);

    const same = Ctor.fromNumber(-8);
    Ctor.abs(same, same);
    t.ok(near(same.toNumber(), 8), `${name}.abs(x, x)`);

    t.equal(Ctor.sign(Ctor.fromNumber(-0.25)), -1, `${name}.sign(-0.25)`);
    t.equal(Ctor.fromNumber(0).sign(), 0, `${name}#sign(0)`);

    const hi = Ctor.fromNumber(3.5);
    const lo = Ctor.fromNumber(-1.25);
    Ctor.max(hi, lo, hi);
    t.ok(near(hi.toNumber(), 3.5), `${name}.max(x, y, x)`);
    Ctor.min(lo, hi, lo);
    t.ok(near(lo.toNumber(), -1.25), `${name}.min(x, y, x)`);

    const a = Ctor.fromNumber(1);
    const b = Ctor.fromNumber(1);
    Ctor.max(a, b, out);
    t.ok(near(out.toNumber(), 1), `${name}.max equal values`);
    Ctor.min(a, b, out);
    t.ok(near(out.toNumber(), 1), `${name}.min equal values`);
  }
});

test('Jampary setPrecision selects backend', t => {
  setMode('auto');
  setPrecision(15);
  t.equal(getPrecision(), 15, 'stores precision 15');
  t.equal(backendFor(), F64, 'setPrecision(15) yields F64');
  t.ok(from('1.25') instanceof F64, 'from() at 15 digits is F64');

  setPrecision(20);
  t.equal(getPrecision(), 20, 'stores precision 20');
  t.equal(backendFor(), F64x2, 'setPrecision(20) yields F64x2');
  t.ok(from('1.25') instanceof F64x2, 'from() at 20 digits is F64x2');

  setPrecision(63);
  t.equal(getPrecision(), 63, 'stores precision 63');
  t.equal(backendFor(), Fixed, 'setPrecision(63) yields Fixed');
  t.ok(from('1.25') instanceof Fixed, 'from() at 63 digits is Fixed');
});

test('Jampary from/add/addFrom/addNumber', t => {
  setMode('auto');
  setPrecision(15);
  const nx = from('1.25');
  const ny = from(0.75);
  t.ok(nx instanceof F64, 'number backend from()');
  t.equal(nx.add(ny), nx, 'F64 add returns this');
  t.ok(near(nx.toNumber(), 2), 'F64 add');
  nx.addFrom('0.5');
  t.ok(near(nx.toNumber(), 2.5), 'F64 addFrom');
  nx.addNumber(0.5);
  t.ok(near(nx.toNumber(), 3), 'F64 addNumber');

  setPrecision(20);
  const x = from('1.25');
  const y = from(0.75);
  t.equal(x.add(y), x, 'add returns this');
  t.ok(near(x.toNumber(), 2), 'add same backend');

  const a = from('1.25');
  t.equal(a.addFrom('0.75'), a, 'addFrom returns this');
  t.ok(near(a.toNumber(), 2), 'addFrom unknown input');

  const b = from('1.25');
  t.equal(b.addNumber(0.75), b, 'addNumber returns this');
  t.ok(near(b.toNumber(), 2), 'addNumber float');

  setPrecision(63);
  const fx = from('1.25');
  fx.add(from('0.75'));
  t.ok(fx instanceof Fixed, 'Fixed backend after setPrecision(63)');
  t.ok(near(fx.toNumber(), 2), 'Fixed add');
  fx.addFrom(0.5);
  t.ok(near(fx.toNumber(), 2.5), 'Fixed addFrom');
  fx.addNumber(0.5);
  t.ok(near(fx.toNumber(), 3), 'Fixed addNumber');
});

const abs = Math.abs;
const eps = 1e-50;
const piStr = '3.14159265358979323846264338327950288419716939937510';
const eStr = '2.71828182845904523536028747135266249775724709369995';
const pi2Str = '6.28318530717958647692528676655900576839433879875020';

function diffOf(expected, actual) {
  return abs(from(expected).sub(from(actual)).toNumber());
}

test('4-1 operations', t => {
  setPrecision(63);
  const pi = from(piStr);
  const e = from(eStr);
  const pi2 = from(pi2Str);
  const x = 10000 * (Math.random() - 0.5);

  t.ok(diffOf(0, from(piStr).sub(from(piStr))) < eps, 'diff');

  t.ok(diffOf(pi, from(piStr).add(from(x)).add(from(-x))) < eps, 'add41');
  t.ok(diffOf(pi, from(piStr).sub(from(x)).sub(from(-x))) < eps, 'sub41');
  t.ok(diffOf(pi2, from(piStr).mul(from(2))) < eps, 'mul41');
  t.ok(diffOf(pi, from(pi2Str).div(from(2))) < eps, 'div41');
  t.ok(diffOf(pi, from(piStr).sub(from(x)).add(from(x))) < eps, 'additive inverse');
  t.ok(diffOf(e, from(eStr).div(from(x)).mul(from(x))) < eps, 'multiplicative inverse');
});

test('1-4 operations', t => {
  setPrecision(63);
  const pi = from(piStr);
  const e = from(eStr);
  const pi2 = from(pi2Str);
  const x = 10000 * (Math.random() - 0.5);

  t.ok(diffOf(pi, from(-x).add(from(x)).add(from(piStr))) < eps, 'add14');
  t.ok(diffOf(pi, from(x).sub(from(x).sub(from(piStr)))) < eps, 'sub14');
  t.ok(diffOf(pi2, from(2).mul(from(piStr))) < eps, 'mul14');
  t.ok(diffOf(from(1).div(from(piStr)), from(2).div(from(pi2Str))) < eps, 'div14');
  t.ok(diffOf(from(piStr).mul(from(-1)), from(x).sub(from(x).add(from(piStr)))) < eps, 'additive inverse');
  t.ok(diffOf(e, from(x).mul(from(eStr).div(from(x)))) < eps, 'multiplicative inverse');
});

test('4-4 operations', t => {
  setPrecision(63);
  const pi = from(piStr);
  const e = from(eStr);
  const pi2 = from(pi2Str);

  t.ok(diffOf(pi2, from(piStr).add(from(piStr))) < eps, 'add');
  t.ok(diffOf(pi, from(pi2Str).sub(from(piStr))) < eps, 'sub');
  t.ok(diffOf(e, from(piStr).div(from(piStr).div(from(eStr)))) < eps, 'div');
  t.ok(diffOf(pi, from(piStr).add(from(eStr)).sub(from(eStr))) < eps, 'additive inverse');
  t.ok(diffOf(e, from(eStr).div(from(piStr)).mul(from(piStr))) < eps, 'multiplicative inverse');
});

test('toString keeps trailing zeros when digits requested', t => {
  for (const { name, Ctor } of BACKENDS) {
    t.equal(Ctor.fromNumber(1.5).toString(5), '1.5000', `${name} 1.5 -> 5 digits`);
    t.equal(Ctor.fromNumber(-1.5).toString(5), '-1.5000', `${name} -1.5 -> 5 digits`);
    t.equal(Ctor.fromNumber(2).toString(4), '2.000', `${name} 2 -> 4 digits`);
    t.equal(Ctor.fromNumber(0.25).toString(5), '0.25000', `${name} 0.25 -> 5 digits`);
    t.equal(Ctor.fromNumber(1.5).toString(), '1.5', `${name} 1.5 default trims trailing zeros`);
    t.equal(Ctor.fromNumber(2).toString(), '2', `${name} 2 default trims trailing zeros`);
  }
  for (const { name, Ctor } of [
    { name: 'F64x2', Ctor: F64x2 },
    { name: 'F64x3', Ctor: F64x3 },
    { name: 'F64x4', Ctor: F64x4 },
    { name: 'Fixed', Ctor: Fixed },
  ]) {
    t.equal(Ctor.fromString('1.5').toScientific(5), '1.5000e0', `${name} toScientific(5) keeps trailing zeros`);
    t.equal(Ctor.fromString('1.5').toExponential(4), '1.5000e0', `${name} toExponential(4) keeps trailing zeros`);
  }
});

test('expansion parse/format round-trips and scientific fallback', t => {
  const cases = [
    { Ctor: F64x2, digits: 26 },
    { Ctor: F64x3, digits: 41 },
    { Ctor: F64x4, digits: 56 },
  ];
  const samples = [
    '3.5', '-3.5', '0.00', '0.0012300', '-0.00045', '.5', '5.', '+42',
    '1.25e-3', '-2.5E+2', '  2.5  ', '999.999',
  ];
  for (const { Ctor, digits } of cases) {
    for (const s of samples) {
      const v = Ctor.fromString(s);
      const back = Ctor.fromString(v.toString(digits));
      t.ok(Math.abs(v.toNumber() - back.toNumber()) <= 1e-12, `${Ctor.name} round-trip ${JSON.stringify(s)}`);
    }
    t.equal(Ctor.fromString('-123.456').toString(digits)[0], '-', `${Ctor.name} keeps sign`);
    t.ok(Ctor.fromString('0.0012300').toString(digits).startsWith('0.00123'), `${Ctor.name} leading zeros`);
    t.equal(Ctor.fromString('1.25e-3').toNumber(), 0.00125, `${Ctor.name} scientific parse`);
  }

  const tie = F64x2.fromString('1.25');
  t.equal(tie.toString(2), '1.2', 'F64x2 half-even 1.25 -> 2 digits');
  t.equal(F64x2.fromString('2.5').toString(1), '2', 'F64x2 half-even 2.5 -> 1 digit');
  t.equal(F64x3.fromString('1.25').toString(2), '1.2', 'F64x3 half-even 1.25 -> 2 digits');
  t.equal(F64x4.fromString('2.5').toString(1), '2', 'F64x4 half-even 2.5 -> 1 digit');

  const nines = '9.999999999999999999999999';
  t.equal(F64x2.fromString(nines).toString(26), Fixed.fromString(nines, 256).toString(26), 'F64x2 format 9.999.. at 26 digits');
  t.equal(F64x3.fromString(nines).toString(41), Fixed.fromString(nines, 256).toString(41), 'F64x3 format 9.999.. at 41 digits');
  t.equal(F64x4.fromString(nines).toString(56), Fixed.fromString(nines, 256).toString(56), 'F64x4 format 9.999.. at 56 digits');
  t.equal(F64x2.fromString(nines).toString(26)[0], '9', 'F64x2 format does not emit a leading zero');
});

test('F64x3/F64x4 div matches high-precision Fixed and supports aliasing', t => {
  const bits = 512;
  const pairs = [
    ['3.14159265358979323846264338327950288419716', '2.71828182845904523536028747135266249775724', F64x3, 41],
    ['1.41421356237309504880168872420969807856967', '1.73205080756887729352744634150587236694280', F64x3, 41],
    ['3.14159265358979323846264338327950288419716939937510582', '2.71828182845904523536028747135266249775724709369995957', F64x4, 56],
    ['0.69314718055994530941723212145817656807550013436025525', '1.41421356237309504880168872420969807856967187537694807', F64x4, 56],
  ];
  for (const [as, bs, Ctor, digits] of pairs) {
    const a = Ctor.fromString(as);
    const b = Ctor.fromString(bs);
    const out = new Ctor();
    Ctor.div(a, b, out);
    const ref = Fixed.fromString(as, bits);
    const refB = Fixed.fromString(bs, bits);
    const q = new Fixed(0n, bits, 0);
    Fixed.div(ref, refB, q);
    t.equal(out.toString(digits), q.toString(digits), `${Ctor.name} div ${digits} digits vs Fixed`);

    const alias = Ctor.clone(a);
    Ctor.div(alias, b, alias);
    t.equal(alias.toString(digits), out.toString(digits), `${Ctor.name} div(x, y, x)`);

    const self = Ctor.clone(b);
    Ctor.div(self, self, self);
    t.equal(self.toString(8), Ctor.fromNumber(1).toString(8), `${Ctor.name} div(x, x, x)`);
  }
});

test('Fixed reciprocal parse matches exact division', t => {
  function exactMag(str, bits) {
    const s = str.trim();
    const neg = s[0] === '-';
    const body = (s[0] === '-' || s[0] === '+') ? s.slice(1) : s;
    const dot = body.indexOf('.');
    const intPart = dot === -1 ? body : body.slice(0, dot);
    const fracPart = dot === -1 ? '' : body.slice(dot + 1);
    const raw = (intPart + fracPart).replace(/^0+/, '') || '0';
    const mag = Fixed.divRoundHalfEven(BigInt(raw) << BigInt(bits), 10n ** BigInt(fracPart.length));
    return neg ? -mag : mag;
  }
  for (const digits of [63, 100, 200, 300]) {
    const bits = Fixed.bitsForDigits(digits, true);
    for (let i = 0; i < 12; i++) {
      let raw = String(1 + (i % 9));
      for (let d = 1; d < digits; d++) raw += String((i * 7 + d * 3) % 10);
      const s = ((i & 1) ? '-' : '') + raw.slice(0, 1 + (i % 3)) + '.' + raw.slice(1 + (i % 3));
      t.equal(Fixed.fromString(s, bits).bn, exactMag(s, bits), `Fixed parse ${digits}d sample ${i}`);
    }
    t.equal(Fixed.fromString('0.00', bits).bn, 0n, `Fixed parse zero ${digits}d`);
    t.equal(Fixed.fromString('1.25e-3', bits).toString(8), Fixed.fromString('0.00125', bits).toString(8), `Fixed scientific ${digits}d`);
  }
});

function termCount(digits) {
  return Math.ceil(digits / 14) + 2;
}

function isqrt(n) {
  if (n < 2n) return n;
  let x = n;
  let y = (x + 1n) >> 1n;
  while (y < x) {
    x = y;
    y = (x + n / x) >> 1n;
  }
  return x;
}

function referencePi(digits) {
  const work = digits + 16;
  const scale = 10n ** BigInt(work);
  const terms = termCount(digits);
  let sum = 0n;
  let m = scale;
  let l = 13591409n;
  let x = 1n;
  const c = 10939058860032000n;
  for (let k = 0; k < terms; k++) {
    const term = (m * l) / x;
    sum += (k & 1) ? -term : term;
    const kk = BigInt(k + 1);
    m = (m * (6n * kk - 5n) * (2n * kk - 1n) * (6n * kk - 1n)) / (kk * kk * kk);
    l += 545140134n;
    x *= c;
  }
  const piScaled = (426880n * isqrt(10005n * scale * scale) * scale) / sum;
  const raw = piScaled.toString();
  let head = raw.slice(0, digits);
  const next = raw.charCodeAt(digits) - 48;
  const restNonZero = /[1-9]/.test(raw.slice(digits + 1));
  if (next > 5 || (next === 5 && restNonZero) || (next === 5 && !restNonZero && ((head.charCodeAt(head.length - 1) - 48) & 1))) {
    head = String(BigInt(head) + 1n);
  }
  return head;
}

function chudnovskyPi(digits) {
  setMode('auto');
  setPrecision(digits);
  const terms = termCount(digits);
  let sum = from(0);
  let m = from(1);
  let l = from(13591409);
  let x = from(1);
  const c = from('10939058860032000');
  for (let k = 0; k < terms; k++) {
    const term = div(mul(m, l), x);
    sum = (k === 0) ? term : ((k & 1) ? sub(sum, term) : add(sum, term));
    const kk = k + 1;
    m = div(mul(m, from(String((6 * kk - 5) * (2 * kk - 1) * (6 * kk - 1)))), from(String(kk * kk * kk)));
    l = add(l, from(545140134));
    x = mul(x, c);
  }
  const sqrt = from(10005);
  sqrt.sqrt();
  return div(mul(from(426880), sqrt), sum);
}

test('Chudnovsky Pi accuracy', t => {
  for (const digits of [20, 50, 100, 1000]) {
    const got = chudnovskyPi(digits).toString(digits).replace('.', '').slice(0, digits);
    t.equal(got, referencePi(digits), `Pi ${digits} digits`);
  }
});

function throwsInvalid(fn) {
  try {
    fn();
    return false;
  } catch (err) {
    return /invalid number/.test(String(err && err.message));
  }
}

test('invalid numeric strings throw', t => {
  for (const { name, Ctor } of BACKENDS) {
    t.ok(throwsInvalid(() => Ctor.fromString('hello')), `${name}.fromString('hello') throws`);
    t.ok(throwsInvalid(() => Ctor.from('hello')), `${name}.from('hello') throws`);
    t.ok(throwsInvalid(() => Ctor.fromString('')), `${name}.fromString('') throws`);
  }
  for (const digits of [15, 20, 40, 50, 80]) {
    setMode('auto');
    setPrecision(digits);
    t.ok(throwsInvalid(() => from('hello')), `from('hello') throws at ${digits} digits`);
  }
});

function digitPrefix(s, n) {
  return String(s).replace('.', '').replace('-', '').slice(0, n);
}

const TRANS_BACKENDS = [
  { name: 'F64', Ctor: F64, digits: 15 },
  { name: 'F64x2', Ctor: F64x2, digits: 26 },
  { name: 'F64x3', Ctor: F64x3, digits: 41 },
  { name: 'F64x4', Ctor: F64x4, digits: 56 },
  { name: 'Fixed', Ctor: Fixed, digits: 80 },
];

const E_DIGITS = '2718281828459045235360287471352662497757247093699959574966967627724076630353547594571382178525166427427466391932003059921817413596';
const LN2_DIGITS = '0693147180559945309417232121458176568075500134360255254120680009493393621969694715605863326996418687542001481020570685733685520235';
const SIN1_DIGITS = '0841470984807896506652502321630298999622563060798371065672751709991910404391239668948639743543052695854349037907920674293259118920';
const COS1_DIGITS = '0540302305868139717400936607442976603732310420617922227670097255381100394774471764517951856087183089343571731160030089097860633760';
const SQRT2_DIGITS = '1414213562373095048801688724209698078569671875376948073176679737990732478462107038850387534327641572735013846230912297024924836055';
const PI_DIGITS = '3.141592653589793238462643383279502884197169399375105820974944592307816406286208998628034825342117068';

function transBits(digits) {
  return Fixed.bitsForDigits(digits, true);
}

function transFrom(Ctor, value, digits) {
  if (Ctor === Fixed) return Fixed.fromString(String(value), transBits(digits));
  return Ctor.fromString(String(value));
}

function transOut(Ctor, digits) {
  return Ctor === Fixed ? new Fixed(0n, transBits(digits), 0) : new Ctor();
}

function transKeep(digits) {
  return Math.max(10, digits - 2);
}

function transClose(actual, expected, digits) {
  const scale = Math.max(1, Math.abs(expected));
  return Math.abs(actual - expected) <= scale * Math.pow(10, -(digits - 2));
}

test('sin cos log exp pow kernels', t => {
  for (const { name, Ctor, digits } of TRANS_BACKENDS) {
    const keep = transKeep(digits);
    const x = transFrom(Ctor, '1', digits);
    const out = transOut(Ctor, digits);

    t.equal(Ctor.exp(x, out), undefined, `${name}.exp returns void`);
    t.equal(digitPrefix(out.toString(digits), keep), E_DIGITS.slice(0, keep), `${name}.exp(1)`);

    t.equal(Ctor.log(transFrom(Ctor, '2', digits), out), undefined, `${name}.log returns void`);
    t.equal(digitPrefix(out.toString(digits), keep), LN2_DIGITS.slice(0, keep), `${name}.log(2)`);

    t.equal(Ctor.sin(x, out), undefined, `${name}.sin returns void`);
    t.equal(digitPrefix(out.toString(digits), keep), SIN1_DIGITS.slice(0, keep), `${name}.sin(1)`);

    t.equal(Ctor.cos(x, out), undefined, `${name}.cos returns void`);
    t.equal(digitPrefix(out.toString(digits), keep), COS1_DIGITS.slice(0, keep), `${name}.cos(1)`);

    t.equal(Ctor.pow(transFrom(Ctor, '2', digits), transFrom(Ctor, '0.5', digits), out), undefined, `${name}.pow returns void`);
    t.equal(digitPrefix(out.toString(digits), keep), SQRT2_DIGITS.slice(0, keep), `${name}.pow(2,0.5)`);

    Ctor.sin(transFrom(Ctor, '0', digits), out);
    t.ok(near(out.toNumber(), 0, 1e-12), `${name}.sin(0)`);
    Ctor.cos(transFrom(Ctor, '0', digits), out);
    t.ok(near(out.toNumber(), 1, 1e-12), `${name}.cos(0)`);
    Ctor.exp(transFrom(Ctor, '0', digits), out);
    t.ok(near(out.toNumber(), 1, 1e-12), `${name}.exp(0)`);
    Ctor.log(transFrom(Ctor, '1', digits), out);
    t.ok(near(out.toNumber(), 0, 1e-12), `${name}.log(1)`);
    Ctor.pow(transFrom(Ctor, '5', digits), transFrom(Ctor, '0', digits), out);
    t.ok(near(out.toNumber(), 1, 1e-12), `${name}.pow(x,0)`);
    Ctor.pow(transFrom(Ctor, '5', digits), transFrom(Ctor, '1', digits), out);
    t.ok(near(out.toNumber(), 5, 1e-12), `${name}.pow(x,1)`);
    Ctor.pow(transFrom(Ctor, '2', digits), transFrom(Ctor, '10', digits), out);
    t.ok(near(out.toNumber(), 1024, 1e-9), `${name}.pow(2,10)`);
    Ctor.pow(transFrom(Ctor, '2', digits), transFrom(Ctor, '-3', digits), out);
    t.ok(near(out.toNumber(), 0.125, 1e-12), `${name}.pow(2,-3)`);
  }
});

test('sin cos odd/even and argument reduction', t => {
  const angles = ['-0.2', '-0.5', '-1', '-2', '-3', '2', '3', '7', '-7'];
  for (const { name, Ctor, digits } of TRANS_BACKENDS) {
    for (const angle of angles) {
      const x = transFrom(Ctor, angle, digits);
      const s = transOut(Ctor, digits);
      const c = transOut(Ctor, digits);
      Ctor.sin(x, s);
      Ctor.cos(x, c);
      const n = Number(angle);
      t.ok(transClose(s.toNumber(), Math.sin(n), Math.min(digits, 15)), `${name}.sin(${angle})`);
      t.ok(transClose(c.toNumber(), Math.cos(n), Math.min(digits, 15)), `${name}.cos(${angle})`);
    }

    const pos = transFrom(Ctor, '1.25', digits);
    const neg = transFrom(Ctor, '-1.25', digits);
    const sPos = transOut(Ctor, digits);
    const sNeg = transOut(Ctor, digits);
    const cPos = transOut(Ctor, digits);
    const cNeg = transOut(Ctor, digits);
    Ctor.sin(pos, sPos);
    Ctor.sin(neg, sNeg);
    Ctor.cos(pos, cPos);
    Ctor.cos(neg, cNeg);
    t.ok(near(sNeg.toNumber(), -sPos.toNumber(), 1e-12), `${name} sin is odd`);
    t.ok(near(cNeg.toNumber(), cPos.toNumber(), 1e-12), `${name} cos is even`);

    const s2 = Ctor.clone(sPos);
    const c2 = Ctor.clone(cPos);
    Ctor.mul(sPos, sPos, s2);
    Ctor.mul(cPos, cPos, c2);
    const sum = transOut(Ctor, digits);
    Ctor.add(s2, c2, sum);
    t.ok(near(sum.toNumber(), 1, 1e-12), `${name} sin^2+cos^2`);

    const pi = Ctor === Fixed ? transFrom(Fixed, PI_DIGITS, digits) : Ctor.Pi;
    const sPi = transOut(Ctor, digits);
    const cPi = transOut(Ctor, digits);
    Ctor.sin(pi, sPi);
    Ctor.cos(pi, cPi);
    t.ok(Math.abs(sPi.toNumber()) < Math.pow(10, -(Math.min(digits, 15) - 2)), `${name}.sin(pi)`);
    t.ok(near(cPi.toNumber(), -1, 1e-12), `${name}.cos(pi)`);
  }
});

test('exp log pow identities and aliasing', t => {
  for (const { name, Ctor, digits } of TRANS_BACKENDS) {
    const x = transFrom(Ctor, '0.75', digits);
    const y = transOut(Ctor, digits);
    Ctor.exp(x, y);
    Ctor.log(y, y);
    t.ok(transClose(y.toNumber(), 0.75, Math.min(digits, 15)), `${name} log(exp(0.75))`);

    const z = transFrom(Ctor, '3.5', digits);
    Ctor.log(z, y);
    Ctor.exp(y, y);
    t.ok(transClose(y.toNumber(), 3.5, Math.min(digits, 15)), `${name} exp(log(3.5))`);

    const alias = transFrom(Ctor, '1', digits);
    Ctor.sin(alias, alias);
    t.ok(transClose(alias.toNumber(), Math.sin(1), Math.min(digits, 15)), `${name} sin(x, x)`);

    const aliasCos = transFrom(Ctor, '1', digits);
    Ctor.cos(aliasCos, aliasCos);
    t.ok(transClose(aliasCos.toNumber(), Math.cos(1), Math.min(digits, 15)), `${name} cos(x, x)`);

    const aliasExp = transFrom(Ctor, '1', digits);
    Ctor.exp(aliasExp, aliasExp);
    t.equal(digitPrefix(aliasExp.toString(digits), transKeep(digits)), E_DIGITS.slice(0, transKeep(digits)), `${name} exp(x, x)`);

    const aliasLog = transFrom(Ctor, '2', digits);
    Ctor.log(aliasLog, aliasLog);
    t.equal(digitPrefix(aliasLog.toString(digits), transKeep(digits)), LN2_DIGITS.slice(0, transKeep(digits)), `${name} log(x, x)`);

    const base = transFrom(Ctor, '3', digits);
    Ctor.pow(base, transFrom(Ctor, '4', digits), base);
    t.ok(near(base.toNumber(), 81, 1e-9), `${name} pow(x, y, x)`);

    const inst = transFrom(Ctor, '1.25', digits);
    t.equal(inst.sin(), inst, `${name}#sin returns this`);
    t.ok(transClose(inst.toNumber(), Math.sin(1.25), Math.min(digits, 15)), `${name}#sin mutates this`);
    const instCos = transFrom(Ctor, '1.25', digits);
    t.equal(instCos.cos(), instCos, `${name}#cos returns this`);
    t.ok(transClose(instCos.toNumber(), Math.cos(1.25), Math.min(digits, 15)), `${name}#cos mutates this`);
    const instExp = transFrom(Ctor, '0.5', digits);
    t.equal(instExp.exp(), instExp, `${name}#exp returns this`);
    t.ok(transClose(instExp.toNumber(), Math.exp(0.5), Math.min(digits, 15)), `${name}#exp mutates this`);
    const instLog = transFrom(Ctor, '2', digits);
    t.equal(instLog.log(), instLog, `${name}#log returns this`);
    t.ok(transClose(instLog.toNumber(), Math.log(2), Math.min(digits, 15)), `${name}#log mutates this`);
    const instPow = transFrom(Ctor, '9', digits);
    t.equal(instPow.pow(transFrom(Ctor, '0.5', digits)), instPow, `${name}#pow returns this`);
    t.ok(near(instPow.toNumber(), 3, 1e-12), `${name}#pow mutates this`);
  }
});

test('expansion transcendentals match Fixed', t => {
  const samples = [
    { Ctor: F64x2, digits: 26 },
    { Ctor: F64x3, digits: 41 },
    { Ctor: F64x4, digits: 56 },
  ];
  const bits = 512;
  for (const { Ctor, digits } of samples) {
    for (const [fn, arg] of [['exp', '1'], ['log', '2'], ['sin', '1'], ['cos', '1'], ['sin', '-2'], ['cos', '-1']]) {
      const got = transOut(Ctor, digits);
      Ctor[fn](Ctor.fromString(arg), got);
      const ref = new Fixed(0n, bits, 0);
      Fixed[fn](Fixed.fromString(arg, bits), ref);
      t.equal(got.toString(digits), ref.toString(digits), `${Ctor.name}.${fn}(${arg}) vs Fixed`);
    }
    const got = transOut(Ctor, digits);
    Ctor.pow(Ctor.fromString('2'), Ctor.fromString('0.5'), got);
    const ref = new Fixed(0n, bits, 0);
    Fixed.pow(Fixed.fromString('2', bits), Fixed.fromString('0.5', bits), ref);
    t.equal(got.toString(digits), ref.toString(digits), `${Ctor.name}.pow(2,0.5) vs Fixed`);
  }
});

test('exp log pow sin cos', t => {
  for (const digits of [15, 26, 41, 56, 80, 120]) {
    setMode('auto');
    setPrecision(digits);
    const keep = transKeep(digits);
    t.equal(digitPrefix(exp(1).toString(digits), keep), E_DIGITS.slice(0, keep), `exp(1) at ${digits} digits`);
    t.equal(digitPrefix(log(2).toString(digits), keep), LN2_DIGITS.slice(0, keep), `log(2) at ${digits} digits`);
    t.equal(digitPrefix(sin(1).toString(digits), keep), SIN1_DIGITS.slice(0, keep), `sin(1) at ${digits} digits`);
    t.equal(digitPrefix(cos(1).toString(digits), keep), COS1_DIGITS.slice(0, keep), `cos(1) at ${digits} digits`);
    t.equal(digitPrefix(pow(2, '0.5').toString(digits), keep), SQRT2_DIGITS.slice(0, keep), `pow(2,0.5) at ${digits} digits`);
    t.ok(near(pow(2, 10).toNumber(), 1024, 1e-9), `pow(2,10) at ${digits} digits`);
    t.ok(near(pow(9, 0.5).toNumber(), 3, 1e-9), `pow(9,0.5) at ${digits} digits`);
    t.ok(near(sin(-1).toNumber(), -Math.sin(1), 1e-12), `sin(-1) at ${digits} digits`);
    t.ok(near(cos(-1).toNumber(), Math.cos(1), 1e-12), `cos(-1) at ${digits} digits`);
    t.ok(near(sin(0).toNumber(), 0, 1e-12), `sin(0) at ${digits} digits`);
    t.ok(near(cos(0).toNumber(), 1, 1e-12), `cos(0) at ${digits} digits`);
    t.ok(near(exp(0).toNumber(), 1, 1e-12), `exp(0) at ${digits} digits`);
    t.ok(near(log(1).toNumber(), 0, 1e-12), `log(1) at ${digits} digits`);
  }

  setPrecision(40);
  const x = from('1.25');
  const before = x.toString(20);
  const y = from('1.25');
  y.exp();
  t.equal(x.toString(20), before, 'instance exp does not mutate other values');
  t.ok(y !== x, 'instance exp returns receiver');
  t.ok(near(log(exp(from('0.5'))).toNumber(), 0.5, 1e-12), 'log(exp(0.5)) roundtrip');
});

test('binToNumber / toNumber fast paths and csqrAdd across precisions', t => {
  const values = [0, 1, -1, 1.5, -1.7490863748149415, 1e-15, -1e-25, 1e-200, -1e-300, 1e50, -1e200];
  for (const bits of [64, 384, 704, 1024, 1728, 3392]) {
    for (const v of values) {
      const f = Fixed.fromNumber(v).rescale(bits);
      const got = Fixed.binToNumber(f.bn, f.bits);
      if (v === 0) {
        t.equal(got, 0, `binToNumber(0, ${bits})`);
      } else {
        t.ok(near(got, v, 1e-14), `binToNumber(${v}, ${bits}) got ${got}`);
      }
    }
  }

  for (const digits of [15, 26, 41, 56, 100, 300, 500]) {
    setMode('auto');
    setPrecision(digits);
    const v = float(-1.7490863748149415);
    t.ok(near(toNumber(v), -1.7490863748149415, 1e-14), `toNumber active tier at ${digits}d`);
    t.ok(near(toNumber(-1e-25), -1e-25, 1e-14), `toNumber(number) at ${digits}d`);
    t.ok(near(toNumber(F64x2.fromNumber(3.25)), 3.25, 1e-14), `toNumber(F64x2) cross-tier at ${digits}d`);
    t.ok(near(toNumber(Fixed.fromNumber(-2.5).rescale(384)), -2.5, 1e-14), `toNumber(Fixed) cross-tier at ${digits}d`);

    const zx = float(0.75), zy = float(-0.5), cx = float(-1.25), cy = float(0.25);
    csqrAdd(zx, zy, cx, cy);
    // (0.75 - 0.5i)^2 + (-1.25 + 0.25i) = (0.5625 - 0.25 - 1.25) + (-0.75 + 0.25)i = -0.9375 - 0.5i
    t.ok(near(toNumber(zx), -0.9375, 1e-14), `csqrAdd real at ${digits}d`);
    t.ok(near(toNumber(zy), -0.5, 1e-14), `csqrAdd imag at ${digits}d`);
  }

  // Fixed.csqrAdd with bits = 0 (integer fixed-point edge case)
  const ix = new Fixed(3n, 0), iy = new Fixed(2n, 0), icx = new Fixed(1n, 0), icy = new Fixed(-4n, 0);
  Fixed.csqrAdd(ix, iy, icx, icy);
  t.equal(ix.bn, 6n, 'Fixed.csqrAdd bits=0 real (3^2 - 2^2 + 1 = 6)');
  t.equal(iy.bn, 8n, 'Fixed.csqrAdd bits=0 imag (2*3*2 - 4 = 8)');
});

test('high-precision transcendentals, edge cases, and aliasing', t => {
  // Identities at 100, 300, 500 digits (exercises direct & progressive Horner paths).
  for (const digits of [100, 300, 500]) {
    setMode('auto');
    setPrecision(digits);
    const keep = digits - 2;
    const oneStr = from('1').toString(keep);
    for (const s of ['0.37', '-2.718281828459045', '1000000.5']) {
      const x = from(s);
      const sv = sin(x);
      const cv = cos(x);
      const s2c2 = add(mul(sv, sv), mul(cv, cv));
      t.equal(s2c2.toString(keep), oneStr, `sin^2+cos^2=1 for ${s} at ${digits}d`);
    }
    for (const s of ['0.5', '-1.25', '10.123456789']) {
      const x = from(s);
      const rt = log(exp(x));
      t.equal(rt.toString(keep), x.toString(keep), `log(exp(${s})) at ${digits}d`);
    }
    for (const s of ['1.00000000000000000001', '0.99999999999999999999', '7.89']) {
      const x = from(s);
      const rt = exp(log(x));
      t.equal(rt.toString(keep), x.toString(keep), `exp(log(${s})) at ${digits}d`);
    }
  }

  // Small-bit Fixed (bits = 64 triggers w = bits + 32 guard path).
  for (const bits of [64, 128]) {
    const refBits = 384;
    const digits = bits === 64 ? 16 : 34;
    for (const [fn, arg] of [['sin', '1.23'], ['cos', '-2.34'], ['exp', '0.75'], ['log', '3.5']]) {
      const x = Fixed.fromString(arg, bits);
      const y = new Fixed(0n, bits);
      Fixed[fn](x, y);
      const ry = new Fixed(0n, refBits);
      Fixed[fn](Fixed.fromString(arg, refBits), ry);
      t.equal(y.toString(digits), ry.toString(digits), `Fixed(${bits}).${fn}(${arg})`);
    }
  }

  // In-place aliasing Backend.op(x, x) across expansion backends and Fixed.
  for (const [Ctor, digits] of [[F64x2, 26], [F64x3, 41], [F64x4, 56]]) {
    for (const [fn, arg] of [['sin', '1.5'], ['cos', '-2.5'], ['exp', '0.6'], ['log', '1.000001']]) {
      const a = Ctor.fromString(arg);
      const out = transOut(Ctor, digits);
      Ctor[fn](a, out);
      const aliased = Ctor.fromString(arg);
      Ctor[fn](aliased, aliased);
      t.equal(aliased.toString(digits), out.toString(digits), `${Ctor.name}.${fn} aliasing`);
    }
  }
  for (const [fn, arg] of [['sin', '1.5'], ['cos', '-2.5'], ['exp', '0.6'], ['log', '2.5']]) {
    const a = Fixed.fromString(arg, 384);
    const out = new Fixed(0n, 384);
    Fixed[fn](a, out);
    const aliased = Fixed.fromString(arg, 384);
    Fixed[fn](aliased, aliased);
    t.equal(aliased.bn, out.bn, `Fixed.${fn} aliasing`);
  }

  // Fixed.log throws on non-positive inputs.
  t.throws(() => Fixed.log(Fixed.fromString('0', 384), new Fixed(0n, 384)), 'Fixed.log(0) throws');
  t.throws(() => Fixed.log(Fixed.fromString('-1', 384), new Fixed(0n, 384)), 'Fixed.log(-1) throws');
});
