import { test } from '../node_modules/zora/dist/bundle/index.mjs';
import {
  Real, add, sub, mul, div, sqrt, clone, cmp, csqrAdd, backendTierFor,
} from '../dist/jampary.esm.js';
import * as core from '../dist/jampary.esm.js';
import { sin, cos, log, exp, pow } from '../dist/math.esm.js';
import * as mathPkg from '../dist/math.esm.js';

const SPECS = [
  { name: 'f64', spec: 'f64', digits: 15 },
  { name: 'f64x2', spec: 'f64x2', digits: 26 },
  { name: 'f64x3', spec: 'f64x3', digits: 41 },
  { name: 'f64x4', spec: 'f64x4', digits: 56 },
  { name: 'fixed', spec: 80, digits: 80 },
];

function near(a, b, eps = 1e-12) {
  return Math.abs(a - b) <= eps;
}

function backendName(x) {
  if (x && typeof x.bn === 'bigint') return 'fixed';
  if (x && typeof x.x3 === 'number') return 'f64x4';
  if (x && typeof x.x2 === 'number') return 'f64x3';
  if (x && typeof x.hi === 'number') return 'f64x2';
  return 'f64';
}

function throws(fn) {
  try {
    fn();
    return false;
  } catch (err) {
    return true;
  }
}

function throwsInvalid(fn) {
  try {
    fn();
    return false;
  } catch (err) {
    return /invalid number/.test(String(err && err.message));
  }
}

function digitPrefix(s, n) {
  return String(s).replace('.', '').replace('-', '').slice(0, n);
}

function transKeep(digits) {
  return Math.max(10, digits - 2);
}

function transClose(actual, expected, digits) {
  const scale = Math.max(1, Math.abs(expected));
  return Math.abs(actual - expected) <= scale * Math.pow(10, -(digits - 2));
}

test('package import exposes Real API without math', async t => {
  t.equal(typeof core.Real, 'function', 'jampary exports Real');
  t.equal(typeof core.add, 'function', 'jampary exports add');
  t.equal(typeof core.clone, 'function', 'jampary exports clone');
  t.equal(core.sin, undefined, 'core import does not export sin');
  t.equal(core.setPrecision, undefined, 'core import does not export setPrecision');
  t.equal(core.setMode, undefined, 'core import does not export setMode');
  t.equal(core.from, undefined, 'core import does not export from');
  t.equal(typeof mathPkg.sin, 'function', 'jampary/math exports sin');
  t.equal(typeof core.Real.Pi, 'function', 'jampary/math installs Real.Pi');
  t.equal(typeof core.Real.E, 'function', 'jampary/math installs Real.E');
  t.equal(typeof core.Real.Ln2, 'function', 'jampary/math installs Real.Ln2');
  if (typeof process !== 'undefined' && process.versions && process.versions.node) {
    const pkg = await import('jampary');
    const math = await import('jampary/math');
    t.equal(typeof pkg.Real, 'function', "import { Real } from 'jampary'");
    t.equal(typeof pkg.add, 'function', "import { add } from 'jampary'");
    t.equal(typeof pkg.clone, 'function', "import { clone } from 'jampary'");
    t.equal(pkg.sin, undefined, 'package core does not load math');
    t.equal(typeof math.sin, 'function', "import { sin } from 'jampary/math'");
    t.equal(typeof pkg.Real.Pi, 'function', "import 'jampary/math' installs Real.Pi");
    t.equal(typeof pkg.Real.E, 'function', "import 'jampary/math' installs Real.E");
    t.equal(typeof pkg.Real.Ln2, 'function', "import 'jampary/math' installs Real.Ln2");
  }
});

test('Real(spec) selects backend by digits and name', t => {
  t.equal(backendName(Real(15)), 'f64', 'Real(15) is f64');
  t.equal(backendName(Real(16)), 'f64x2', 'Real(16) is f64x2');
  t.equal(backendName(Real(26)), 'f64x2', 'Real(26) is f64x2');
  t.equal(backendName(Real(27)), 'f64x3', 'Real(27) is f64x3');
  t.equal(backendName(Real(41)), 'f64x3', 'Real(41) is f64x3');
  t.equal(backendName(Real(42)), 'f64x4', 'Real(42) is f64x4');
  t.equal(backendName(Real(56)), 'f64x4', 'Real(56) is f64x4');
  t.equal(backendName(Real(57)), 'fixed', 'Real(57) is fixed');
  t.equal(backendName(Real('f64')), 'f64', "Real('f64')");
  t.equal(backendName(Real('f64x2')), 'f64x2', "Real('f64x2')");
  t.equal(backendName(Real('f64x3')), 'f64x3', "Real('f64x3')");
  t.equal(backendName(Real('f64x4')), 'f64x4', "Real('f64x4')");
  t.equal(backendName(Real('fixed')), 'fixed', "Real('fixed')");
  t.equal(Real('fixed').bits, 64, "Real('fixed') uses 64-bit default");
  t.equal(backendTierFor(40), 'f64x3', 'backendTierFor(40)');
  t.ok(near(Real(40).toNumber(), 0), 'Real(spec) allocates zero');
});

test('Real.One allocates a mutable 1', t => {
  const x = Real.One(40);
  t.equal(backendName(x), 'f64x3', 'Real.One(40) is f64x3');
  t.ok(near(x.toNumber(), 1), 'Real.One(40) is 1');

  const y = Real.One('f64x2');
  t.equal(backendName(y), 'f64x2', "Real.One('f64x2')");
  t.ok(near(y.toNumber(), 1), "Real.One('f64x2') is 1");

  const f = Real.One('fixed');
  t.equal(backendName(f), 'fixed', "Real.One('fixed')");
  t.equal(f.bits, 64, "Real.One('fixed') uses 64-bit default");
  t.ok(near(f.toNumber(), 1), "Real.One('fixed') is 1");

  const a = Real.One(40);
  const b = Real.One(40);
  t.ok(a !== b, 'Real.One allocates a new object');
  a.add(b);
  t.ok(near(a.toNumber(), 2), 'Real.One result is mutable');
  t.ok(near(b.toNumber(), 1), 'mutating one Real.One leaves the other unchanged');
});

test('Real.from and instance from', t => {
  const x = Real.from('1.5', 40);
  t.equal(backendName(x), 'f64x3', "Real.from(..., 40) is f64x3");
  t.ok(near(x.toNumber(), 1.5), 'Real.from value');

  const y = Real.from('2', 'f64x3');
  t.equal(backendName(y), 'f64x3', "Real.from(..., 'f64x3')");
  t.ok(near(y.toNumber(), 2), 'named backend from');

  const q = Real.from('1.25', 'f64x2');
  t.equal(backendName(q), 'f64x2', "Real.from(..., 'f64x2')");

  const f = Real('fixed');
  t.equal(backendName(f), 'fixed', "Real('fixed')");

  const a = Real(50);
  t.equal(a.from('1.34'), a, 'instance from returns this');
  t.ok(near(a.toNumber(), 1.34), "Real(50).from('1.34')");
  t.equal(backendName(a), 'f64x4', 'instance from keeps backend');
});

test('clone keeps backend and leaves source unchanged', t => {
  for (const { name, spec } of SPECS) {
    const x = Real.from('1.25', spec);
    const a = clone(x);
    const b = x.clone();
    const c = Real.clone(x);
    t.ok(a !== x, `${name} clone(x) allocates`);
    t.ok(b !== x, `${name} x.clone() allocates`);
    t.ok(c !== x, `${name} Real.clone(x) allocates`);
    t.equal(backendName(a), backendName(x), `${name} clone(x) same backend`);
    t.equal(backendName(b), backendName(x), `${name} x.clone() same backend`);
    t.equal(backendName(c), backendName(x), `${name} Real.clone(x) same backend`);
    t.ok(near(a.toNumber(), 1.25), `${name} clone value`);
    t.ok(near(c.toNumber(), 1.25), `${name} Real.clone value`);
    t.ok(near(x.toNumber(), 1.25), `${name} clone leaves x unchanged`);
  }
});

test('copy reuses destination buffer', t => {
  const src = Real.from('3.5', 40);
  const dst = Real(40);
  t.equal(dst.copy(src), dst, 'copy returns this');
  t.ok(near(dst.toNumber(), 3.5), 'copy writes dst');
  t.ok(near(src.toNumber(), 3.5), 'copy leaves src unchanged');
});

test('mixed backends throw', t => {
  const a = Real.from('1', 'f64');
  const b = Real.from('1', 'f64x2');
  t.ok(throws(() => a.add(b)), 'instance add mixed throws');
  t.ok(throws(() => add(a, b)), 'free add mixed throws');
  t.ok(throws(() => a.copy(b)), 'copy mixed throws');
  t.ok(throws(() => Real.add(a, b, Real('f64'))), 'dest add mixed throws');
});

test('allocating add vs mutate vs dest', t => {
  const x = Real.from('1.5', 40);
  const y = Real.from('2', 40);
  const sum = add(x, y);
  t.ok(sum !== x && sum !== y, 'add(a, b) allocates');
  t.ok(near(sum.toNumber(), 3.5), 'allocating add value');
  t.ok(near(x.toNumber(), 1.5), 'allocating add leaves x');
  t.ok(near(y.toNumber(), 2), 'allocating add leaves y');

  const m = Real.from('1.5', 40);
  t.equal(m.add(y), m, 'instance add returns this');
  t.ok(near(m.toNumber(), 3.5), 'instance add mutates');

  const out = Real(40);
  t.equal(out.copy(x).add(y), out, 'copy/add chain returns out');
  t.ok(near(out.toNumber(), 3.5), 'out.copy(a).add(b)');
  t.ok(near(x.toNumber(), 1.5), 'hot copy/add leaves x');

  const dest = Real(40);
  t.equal(Real.add(x, y, dest), dest, 'Real.add returns out');
  t.ok(near(dest.toNumber(), 3.5), 'Real.add dest last');
});

test('x squared plus y', t => {
  const x = Real.from('3', 40);
  const y = Real.from('4', 40);
  const out = Real(40);
  out.copy(x).sqr().add(y);
  t.ok(near(out.toNumber(), 13), 'out.copy(x).sqr().add(y)');
  t.ok(near(x.toNumber(), 3), 'sqr on copy leaves x');
});

test('free unary ops allocate', t => {
  const x = Real.from('9', 40);
  const r = sqrt(x);
  t.ok(r !== x, 'sqrt allocates');
  t.ok(near(r.toNumber(), 3), 'sqrt value');
  t.ok(near(x.toNumber(), 9), 'sqrt leaves input');
  t.ok(near(sub(Real.from('5', 40), Real.from('2', 40)).toNumber(), 3), 'sub');
  t.ok(near(mul(Real.from('5', 40), Real.from('2', 40)).toNumber(), 10), 'mul');
  t.ok(near(div(Real.from('5', 40), Real.from('2', 40)).toNumber(), 2.5), 'div');
  t.equal(cmp(Real.from('1', 40), Real.from('2', 40)), -1, 'cmp');
});

test('instance methods mutate this and return this', t => {
  for (const { name, spec } of SPECS) {
    const x = Real.from('4', spec);
    const y = Real.from('1.5', spec);
    t.equal(x.add(y), x, `${name}#add returns this`);
    t.ok(near(x.toNumber(), 5.5), `${name}#add mutates this`);

    const b = Real.from('4', spec);
    t.equal(b.addNumber(1.5), b, `${name}#addNumber returns this`);
    t.ok(near(b.toNumber(), 5.5), `${name}#addNumber mutates this`);

    const c = Real.from('-3', spec);
    t.equal(c.abs(), c, `${name}#abs returns this`);
    t.ok(near(c.toNumber(), 3), `${name}#abs mutates this`);
  }
});

test('toString keeps trailing zeros when digits requested', t => {
  for (const { name, spec } of SPECS) {
    t.equal(Real.from('1.5', spec).toString(5), '1.5000', `${name} 1.5 -> 5 digits`);
    t.equal(Real.from('-1.5', spec).toString(5), '-1.5000', `${name} -1.5 -> 5 digits`);
    t.equal(Real.from('2', spec).toString(4), '2.000', `${name} 2 -> 4 digits`);
    t.equal(Real.from('0.25', spec).toString(5), '0.25000', `${name} 0.25 -> 5 digits`);
    t.equal(Real.from('1.5', spec).toString(), '1.5', `${name} 1.5 default trims trailing zeros`);
    t.equal(Real.from('2', spec).toString(), '2', `${name} 2 default trims trailing zeros`);
  }
});

test('parse/format round-trips', t => {
  const samples = [
    '3.5', '-3.5', '0.00', '0.0012300', '-0.00045', '.5', '5.', '+42',
    '1.25e-3', '-2.5E+2', '  2.5  ', '999.999',
  ];
  for (const { name, spec, digits } of SPECS) {
    for (const s of samples) {
      const v = Real.from(s, spec);
      const back = Real.from(v.toString(digits), spec);
      t.ok(Math.abs(v.toNumber() - back.toNumber()) <= 1e-12, `${name} round-trip ${JSON.stringify(s)}`);
    }
  }
  t.equal(Real.from('1.25', 'f64x2').toString(2), '1.2', 'F64x2 half-even 1.25 -> 2 digits');
  t.equal(Real.from('2.5', 'f64x2').toString(1), '2', 'F64x2 half-even 2.5 -> 1 digit');
});

test('invalid numeric strings throw', t => {
  for (const { name, spec } of SPECS) {
    t.ok(throwsInvalid(() => Real.from('hello', spec)), `${name} Real.from('hello') throws`);
    t.ok(throwsInvalid(() => Real(spec).from('hello')), `${name} instance from('hello') throws`);
    t.ok(throwsInvalid(() => Real.from('', spec)), `${name} Real.from('') throws`);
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
  const spec = digits;
  const terms = termCount(digits);
  const sum = Real.from('0', spec);
  const m = Real.from('1', spec);
  const l = Real.from('13591409', spec);
  const x = Real.from('1', spec);
  const c = Real.from('10939058860032000', spec);
  const term = Real(spec);
  const tmp = Real(spec);
  const num = Real(spec);
  const den = Real(spec);
  const linear = Real.from('545140134', spec);
  for (let k = 0; k < terms; k++) {
    term.copy(m).mul(l);
    term.div(x);
    if (k === 0) sum.copy(term);
    else if (k & 1) sum.sub(term);
    else sum.add(term);
    const kk = k + 1;
    num.from(String((6 * kk - 5) * (2 * kk - 1) * (6 * kk - 1)));
    den.from(String(kk * kk * kk));
    tmp.copy(m).mul(num).div(den);
    m.copy(tmp);
    l.add(linear);
    x.mul(c);
  }
  const s = Real.from('10005', spec);
  s.sqrt();
  return div(mul(Real.from('426880', spec), s), sum);
}

test('Chudnovsky Pi accuracy', t => {
  for (const digits of [20, 50, 100, 1000]) {
    const got = chudnovskyPi(digits).toString(digits).replace('.', '').slice(0, digits);
    t.equal(got, referencePi(digits), `Pi ${digits} digits`);
  }
});

const E_DIGITS = '2718281828459045235360287471352662497757247093699959574966967627724076630353547594571382178525166427427466391932003059921817413596';
const LN2_DIGITS = '0693147180559945309417232121458176568075500134360255254120680009493393621969694715605863326996418687542001481020570685733685520235';
const SIN1_DIGITS = '0841470984807896506652502321630298999622563060798371065672751709991910404391239668948639743543052695854349037907920674293259118920';
const COS1_DIGITS = '0540302305868139717400936607442976603732310420617922227670097255381100394774471764517951856087183089343571731160030089097860633760';
const SQRT2_DIGITS = '1414213562373095048801688724209698078569671875376948073176679737990732478462107038850387534327641572735013846230912297024924836055';

test('Real.Pi Real.E Real.Ln2 constants', t => {
  for (const digits of [15, 26, 41, 56, 80, 100]) {
    const keep = transKeep(digits);
    const pi = Real.Pi(digits);
    const e = Real.E(digits);
    const ln2 = Real.Ln2(digits);
    t.equal(backendName(pi), backendName(Real(digits)), `Real.Pi(${digits}) backend`);
    t.equal(backendName(e), backendName(Real(digits)), `Real.E(${digits}) backend`);
    t.equal(backendName(ln2), backendName(Real(digits)), `Real.Ln2(${digits}) backend`);
    t.equal(digitPrefix(pi.toString(digits), keep), referencePi(digits).slice(0, keep), `Real.Pi(${digits})`);
    t.equal(digitPrefix(e.toString(digits), keep), E_DIGITS.slice(0, keep), `Real.E(${digits})`);
    t.equal(digitPrefix(ln2.toString(digits), keep), LN2_DIGITS.slice(0, keep), `Real.Ln2(${digits})`);
  }

  t.equal(backendName(Real.Pi('f64x2')), 'f64x2', "Real.Pi('f64x2')");
  t.equal(backendName(Real.E('f64x4')), 'f64x4', "Real.E('f64x4')");
  t.equal(backendName(Real.Ln2('fixed')), 'fixed', "Real.Ln2('fixed')");
  t.equal(Real.Ln2('fixed').bits, 64, "Real.Ln2('fixed') uses 64-bit default");

  const a = Real.Pi(40);
  const b = Real.Pi(40);
  t.ok(a !== b, 'Real.Pi allocates a new object');
  a.add(b);
  t.ok(near(b.toNumber(), Math.PI, 1e-12), 'mutating one Real.Pi leaves the other unchanged');
});

test('sin cos log exp pow kernels', t => {
  for (const digits of [15, 26, 41, 56, 80]) {
    const keep = transKeep(digits);
    const one = Real.from('1', digits);
    const out = Real(digits);
    t.equal(digitPrefix(exp(one, out).toString(digits), keep), E_DIGITS.slice(0, keep), `exp(1) at ${digits}`);
    t.equal(digitPrefix(log(Real.from('2', digits), out).toString(digits), keep), LN2_DIGITS.slice(0, keep), `log(2) at ${digits}`);
    t.equal(digitPrefix(sin(one, out).toString(digits), keep), SIN1_DIGITS.slice(0, keep), `sin(1) at ${digits}`);
    t.equal(digitPrefix(cos(one, out).toString(digits), keep), COS1_DIGITS.slice(0, keep), `cos(1) at ${digits}`);
    t.equal(digitPrefix(pow(Real.from('2', digits), Real.from('0.5', digits), out).toString(digits), keep), SQRT2_DIGITS.slice(0, keep), `pow(2,0.5) at ${digits}`);

    t.ok(near(sin(Real.from('0', digits)).toNumber(), 0, 1e-12), `sin(0) at ${digits}`);
    t.ok(near(cos(Real.from('0', digits)).toNumber(), 1, 1e-12), `cos(0) at ${digits}`);
    t.ok(near(exp(Real.from('0', digits)).toNumber(), 1, 1e-12), `exp(0) at ${digits}`);
    t.ok(near(log(Real.from('1', digits)).toNumber(), 0, 1e-12), `log(1) at ${digits}`);
    t.ok(near(pow(Real.from('5', digits), Real.from('0', digits)).toNumber(), 1, 1e-12), `pow(x,0) at ${digits}`);
    t.ok(near(pow(Real.from('5', digits), Real.from('1', digits)).toNumber(), 5, 1e-12), `pow(x,1) at ${digits}`);
    t.ok(near(pow(Real.from('2', digits), Real.from('10', digits)).toNumber(), 1024, 1e-9), `pow(2,10) at ${digits}`);
    t.ok(near(pow(Real.from('2', digits), Real.from('-3', digits)).toNumber(), 0.125, 1e-12), `pow(2,-3) at ${digits}`);
  }
});

test('sin cos odd/even and argument reduction', t => {
  const angles = ['-0.2', '-0.5', '-1', '-2', '-3', '2', '3', '7', '-7'];
  for (const digits of [15, 26, 41, 56, 80]) {
    for (const angle of angles) {
      const x = Real.from(angle, digits);
      const s = sin(x);
      const c = cos(x);
      const n = Number(angle);
      t.ok(transClose(s.toNumber(), Math.sin(n), Math.min(digits, 15)), `sin(${angle}) at ${digits}`);
      t.ok(transClose(c.toNumber(), Math.cos(n), Math.min(digits, 15)), `cos(${angle}) at ${digits}`);
    }
    const sPos = sin(Real.from('1.25', digits));
    const sNeg = sin(Real.from('-1.25', digits));
    const cPos = cos(Real.from('1.25', digits));
    const cNeg = cos(Real.from('-1.25', digits));
    t.ok(near(sNeg.toNumber(), -sPos.toNumber(), 1e-12), `sin is odd at ${digits}`);
    t.ok(near(cNeg.toNumber(), cPos.toNumber(), 1e-12), `cos is even at ${digits}`);
    const sum = add(mul(sPos, sPos), mul(cPos, cPos));
    t.ok(near(sum.toNumber(), 1, 1e-12), `sin^2+cos^2 at ${digits}`);
  }
});

test('exp log pow identities and dest aliasing', t => {
  for (const digits of [15, 26, 41, 56, 80]) {
    const y = Real(digits);
    exp(Real.from('0.75', digits), y);
    log(y, y);
    t.ok(transClose(y.toNumber(), 0.75, Math.min(digits, 15)), `log(exp(0.75)) at ${digits}`);

    const alias = Real.from('1', digits);
    sin(alias, alias);
    t.ok(transClose(alias.toNumber(), Math.sin(1), Math.min(digits, 15)), `sin dest alias at ${digits}`);
  }
});

test('math dest form writes out and allocating form leaves input', t => {
  const x = Real.from('1', 40);
  const before = x.toString(20);
  const y = sin(x);
  t.ok(y !== x, 'sin(a) allocates');
  t.equal(x.toString(20), before, 'sin(a) leaves input');
  const out = Real(40);
  t.equal(sin(x, out), out, 'sin(a, out) returns out');
  t.ok(near(out.toNumber(), Math.sin(1), 1e-12), 'sin dest value');
});

test('csqrAdd across precisions', t => {
  for (const digits of [15, 26, 41, 56, 100]) {
    const step = csqrAdd(digits);
    const zx = Real.from('0.75', digits);
    const zy = Real.from('-0.5', digits);
    const xx = mul(zx, zx);
    const yy = mul(zy, zy);
    const xy = mul(zx, zy);
    const cx = Real.from('-1.25', digits);
    const cy = Real.from('0.25', digits);
    step(zx, zy, xx, yy, xy, cx, cy);
    t.ok(near(zx.toNumber(), -0.9375, 1e-14), `csqrAdd real at ${digits}d`);
    t.ok(near(zy.toNumber(), -0.5, 1e-14), `csqrAdd imag at ${digits}d`);
    t.ok(near(xx.toNumber(), 0.87890625, 1e-14), `csqrAdd xx at ${digits}d`);
    t.ok(near(yy.toNumber(), 0.25, 1e-14), `csqrAdd yy at ${digits}d`);
    t.ok(near(xy.toNumber(), 0.46875, 1e-14), `csqrAdd xy at ${digits}d`);
  }
});

test('high-precision transcendentals', t => {
  for (const digits of [100, 300]) {
    const keep = digits - 2;
    const oneStr = Real.from('1', digits).toString(keep);
    for (const s of ['0.37', '-2.718281828459045', '1000000.5']) {
      const x = Real.from(s, digits);
      const sv = sin(x);
      const cv = cos(x);
      const s2c2 = add(mul(sv, sv), mul(cv, cv));
      t.equal(s2c2.toString(keep), oneStr, `sin^2+cos^2=1 for ${s} at ${digits}d`);
    }
    const x = Real.from('0.5', digits);
    t.equal(log(exp(x)).toString(keep), x.toString(keep), `log(exp(0.5)) at ${digits}d`);
  }
});
