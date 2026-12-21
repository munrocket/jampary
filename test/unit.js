import { test } from '../node_modules/zora/dist/bundle/index.mjs';
import {
  Single, Double, Triple, Quad, Fixed,
  setPrecision, setFloatMode, from, backendFor, getPrecision,
} from '../dist/jamapry.esm.js';

const BACKENDS = [
  { name: 'Single', Ctor: Single },
  { name: 'Double', Ctor: Double },
  { name: 'Triple', Ctor: Triple },
  { name: 'Quad', Ctor: Quad },
  { name: 'Fixed', Ctor: Fixed },
];

const RETURNING = [
  'clone', 'fromNumber', 'fromString', 'from', 'cmp', 'isZero',
  'roundToDigits', 'trimToDigits', 'deltaDivScale',
];
const VOID_OUT = [
  'add', 'sub', 'mul', 'div',
  'addNumber', 'subNumber', 'mulNumber', 'divNumber',
  'abs', 'neg', 'inv', 'sqr', 'sqrt',
];
const INSTANCE = [
  'add', 'sub', 'mul', 'div',
  'addFrom', 'subFrom', 'mulFrom', 'divFrom',
  'addNumber', 'subNumber', 'mulNumber', 'divNumber',
  'abs', 'neg', 'inv', 'sqr', 'sqrt',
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
    t.equal(Ctor.deltaDivScale.length, 4, `${name}.deltaDivScale arity`);

    for (const method of VOID_OUT) {
      t.equal(typeof Ctor[method], 'function', `${name}.${method} exists`);
    }
    t.equal(Ctor.add.length, 3, `${name}.add arity`);
    t.equal(Ctor.mul.length, 3, `${name}.mul arity`);
    t.equal(Ctor.addNumber.length, 3, `${name}.addNumber arity`);
    t.equal(Ctor.abs.length, 2, `${name}.abs arity`);
    t.equal(Ctor.sqr.length, 2, `${name}.sqr arity`);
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
  const q = Quad.fromNumber(1.25);
  const tr = Triple.fromNumber(1.25);
  const d = Double.fromNumber(1.25);
  const s = Single.fromNumber(1.25);
  const f = Fixed.fromNumber(1.25);

  for (const { name, Ctor } of BACKENDS) {
    const fromBig = Ctor.from(5n);
    t.ok(fromBig instanceof Ctor, `${name}.from bigint`);
    t.ok(near(fromBig.toNumber(), 5), `${name}.from bigint value`);

    t.ok(near(Ctor.from(q).toNumber(), 1.25), `${name}.from Quad`);
    t.ok(near(Ctor.from(tr).toNumber(), 1.25), `${name}.from Triple`);
    t.ok(near(Ctor.from(d).toNumber(), 1.25), `${name}.from Double`);
    t.ok(near(Ctor.from(s).toNumber(), 1.25), `${name}.from Single`);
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
  }
});

test('Jampary setPrecision selects backend', t => {
  setFloatMode('auto');
  setPrecision(15);
  t.equal(getPrecision(), 15, 'stores precision 15');
  t.equal(backendFor(), Single, 'setPrecision(15) yields Single');
  t.ok(from('1.25') instanceof Single, 'from() at 15 digits is Single');

  setPrecision(20);
  t.equal(getPrecision(), 20, 'stores precision 20');
  t.equal(backendFor(), Double, 'setPrecision(20) yields Double');
  t.ok(from('1.25') instanceof Double, 'from() at 20 digits is Double');

  setPrecision(63);
  t.equal(getPrecision(), 63, 'stores precision 63');
  t.equal(backendFor(), Fixed, 'setPrecision(63) yields Fixed');
  t.ok(from('1.25') instanceof Fixed, 'from() at 63 digits is Fixed');
});

test('Jampary from/add/addFrom/addNumber', t => {
  setFloatMode('auto');
  setPrecision(15);
  const nx = from('1.25');
  const ny = from(0.75);
  t.ok(nx instanceof Single, 'number backend from()');
  t.equal(nx.add(ny), nx, 'Single add returns this');
  t.ok(near(nx.toNumber(), 2), 'Single add');
  nx.addFrom('0.5');
  t.ok(near(nx.toNumber(), 2.5), 'Single addFrom');
  nx.addNumber(0.5);
  t.ok(near(nx.toNumber(), 3), 'Single addNumber');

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
