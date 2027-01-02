import { test } from './zora.js';
import {
  Real, add, sub, mul, div, sqrt, abs, neg, inv, sqr, clone, cmp, backendTierFor,
} from '../dist/jampary.esm.js';
import * as core from '../dist/jampary.esm.js';
import { csqrAdd, mandelOrbit, mandelNewtonEval } from '../dist/mandel.esm.js';
import { sin, cos, log, exp, pow } from '../dist/math.esm.js';
import * as mathPkg from '../dist/math.esm.js';
import * as webgpu from '../dist/webgpu.esm.js';
import { MPFR_OP, loadMpfrOracle } from './scripts/wasm-loader.js';

if (typeof process !== 'undefined' && process.versions && process.versions.node && typeof window === 'undefined') {
  const origLog = console.log;
  console.log = (...args) => {
    origLog(...args);
    if (args.length > 0 && /^(not ok\b|# not ok\b)/m.test(String(args[0]))) {
      process.exitCode = 1;
    }
  };
}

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

// ============================================================================
// MPFR WASM smoke tests across all operations and all accuracy levels
// ============================================================================

const MPFR_LEVELS = [
  { label: 'f64', spec: 'f64', tier: 'f64', digits: 15, minArith: 14.3, minMath: 13.5, scaled: 0 },
  { label: 'f64x2', spec: 'f64x2', tier: 'f64x2', digits: 26, minArith: 29.0, minMath: 27.0, scaled: 0 },
  { label: 'f64x3', spec: 'f64x3', tier: 'f64x3', digits: 41, minArith: 44.0, minMath: 42.0, scaled: 0 },
  { label: 'f64x4', spec: 'f64x4', tier: 'f64x4', digits: 56, minArith: 60.0, minMath: 57.0, scaled: 0 },
  { label: 'fixed', spec: 'fixed', tier: 'fixed', digits: 14, minArith: 17.0, minMath: 15.5, scaled: 1 },
  { label: '15d', spec: 15, tier: 'f64', digits: 15, minArith: 14.3, minMath: 13.5, scaled: 0 },
  { label: '26d', spec: 26, tier: 'f64x2', digits: 26, minArith: 29.0, minMath: 27.0, scaled: 0 },
  { label: '41d', spec: 41, tier: 'f64x3', digits: 41, minArith: 44.0, minMath: 42.0, scaled: 0 },
  { label: '56d', spec: 56, tier: 'f64x4', digits: 56, minArith: 60.0, minMath: 57.0, scaled: 0 },
  { label: '80d', spec: 80, tier: 'fixed', digits: 80, minArith: 82.0, minMath: 81.0, scaled: 1 },
  { label: '100d', spec: 100, tier: 'fixed', digits: 100, minArith: 102.0, minMath: 101.0, scaled: 1 },
  { label: '300d', spec: 300, tier: 'fixed', digits: 300, minArith: 302.0, minMath: 301.0, scaled: 1 },
  { label: '500d', spec: 500, tier: 'fixed', digits: 500, minArith: 502.0, minMath: 501.0, scaled: 1 },
  { label: '1000d', spec: 1000, tier: 'fixed', digits: 1000, minArith: 1002.0, minMath: 1001.0, scaled: 1 },
];

let _mpfrOraclePromise = null;
function getMpfrOracle() {
  if (!_mpfrOraclePromise) _mpfrOraclePromise = loadMpfrOracle();
  return _mpfrOraclePromise;
}

let _mpfrTurn = Promise.resolve();
function getMpfrTurn() {
  const next = _mpfrTurn.then(async () => {
    const mpfr = await getMpfrOracle();
    if (typeof window !== 'undefined') {
      await new Promise(resolve => setTimeout(resolve, 0));
    }
    return mpfr;
  });
  _mpfrTurn = next.catch(() => {});
  return next;
}

function denseFrac(seed, len) {
  let state = seed | 0;
  let out = '';
  for (let i = 0; i < len; i++) {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    const u = (t ^ (t >>> 14)) >>> 0;
    const d = (i === len - 1) ? (1 + (u % 9)) : (u % 10);
    out += String(d);
  }
  return out;
}

function denseNum(prefix, seed, level) {
  return `${prefix}${denseFrac(seed, Math.max(level.digits, 64) + 12)}`;
}

function realFullString(x, level) {
  if (level.tier === 'f64') return x.toScientific(20);
  if (level.tier === 'f64x2') return x.toScientific(34);
  if (level.tier === 'f64x3') return x.toScientific(48);
  if (level.tier === 'f64x4') return x.toScientific(64);
  return x.toScientific(level.digits + 8);
}

function assertMpfrStr(t, mpfr, opId, args, gotStr, level, minDigits, desc) {
  const workDigits = Math.max(level.digits, 64);
  const res = mpfr.check(opId, args, gotStr, workDigits, { scaled: level.scaled });
  if (res.accDigits >= minDigits) {
    t.ok(true, `[${level.label}] ${desc}`);
  } else {
    t.equal(
      `${res.got} (${res.accDigits.toFixed(2)}d)`,
      `${res.ref} (>=${minDigits}d)`,
      `[${level.label}] ${desc}`,
    );
  }
}

function assertMpfrReal(t, mpfr, opId, args, actualReal, level, minDigits, desc) {
  assertMpfrStr(t, mpfr, opId, args, realFullString(actualReal, level), level, minDigits, desc);
}

test('MPFR smoke: constants (One, Pi, E, Ln2) across all accuracy levels', async t => {
  const mpfr = await getMpfrTurn();
  for (const level of MPFR_LEVELS) {
    const one = Real.One(level.spec);
    const pi = Real.Pi(level.spec);
    const e = Real.E(level.spec);
    const ln2 = Real.Ln2(level.spec);
    t.equal(backendName(one), level.tier, `[${level.label}] Real.One backend`);
    assertMpfrReal(t, mpfr, MPFR_OP.constOne, [], one, level, level.minArith, 'Real.One');
    assertMpfrReal(t, mpfr, MPFR_OP.constPi, [], pi, level, level.minArith, 'Real.Pi');
    assertMpfrReal(t, mpfr, MPFR_OP.constE, [], e, level, level.minMath, 'Real.E');
    assertMpfrReal(t, mpfr, MPFR_OP.constLn2, [], ln2, level, level.minArith, 'Real.Ln2');
  }
});

test('MPFR smoke: parse, format, and conversions across all accuracy levels', async t => {
  const mpfr = await getMpfrTurn();
  for (const level of MPFR_LEVELS) {
    const posStr = denseNum('12.', 0x101, level);
    const negStr = denseNum('-0.37', 0x102, level);
    const sciStr = `${denseNum('4.', 0x103, level)}e-2`;

    const pos = Real.from(posStr, level.spec);
    const negVal = Real(level.spec).from(negStr);
    const sci = Real.from(sciStr, level.spec);

    assertMpfrReal(t, mpfr, MPFR_OP.parse, [posStr], pos, level, level.minArith, 'Real.from(pos)');
    assertMpfrReal(t, mpfr, MPFR_OP.parse, [negStr], negVal, level, level.minArith, 'instance.from(neg)');
    assertMpfrReal(t, mpfr, MPFR_OP.parse, [sciStr], sci, level, level.minArith, 'Real.from(scientific)');

    const fmtMin = level.digits - 1.2;
    assertMpfrStr(t, mpfr, MPFR_OP.parse, [posStr], pos.toString(level.digits), level, fmtMin, 'toString(digits)');
    assertMpfrStr(t, mpfr, MPFR_OP.parse, [negStr], negVal.toScientific(level.digits), level, fmtMin, 'toScientific(digits)');
    assertMpfrStr(t, mpfr, MPFR_OP.parse, [sciStr], sci.toExponential(level.digits - 1), level, fmtMin, 'toExponential(digits-1)');

    const refF64 = Number(mpfr.evalOp(MPFR_OP.toF64, [posStr], Math.max(level.digits, 64)));
    t.ok(Math.abs(pos.toNumber() - refF64) <= Math.abs(refF64) * 1e-15, `[${level.label}] toNumber vs MPFR`);

    const targetBits = level.tier === 'f64' ? 48
      : level.tier === 'f64x2' ? 96
      : level.tier === 'f64x3' ? 144
      : level.tier === 'f64x4' ? 192
      : Math.min(Math.max(64, level.digits * 3), 1024);
    const gotFixed = pos.toBigIntFixed(targetBits);
    const refFixed = BigInt(mpfr.evalOp(MPFR_OP.scale2ExpInt, [posStr, String(targetBits)], Math.max(level.digits, 320)));
    const fixedDiff = gotFixed >= refFixed ? (gotFixed - refFixed) : (refFixed - gotFixed);
    t.ok(fixedDiff <= 4n, `[${level.label}] toBigIntFixed(${targetBits}) vs MPFR (diff=${fixedDiff})`);

    const parts = { m: 0, e: 0 };
    negVal.frexp(parts);
    const refM = Number(mpfr.evalOp(MPFR_OP.frexpM, [negStr], Math.max(level.digits, 64)));
    const refE = Number(mpfr.evalOp(MPFR_OP.frexpE, [negStr], Math.max(level.digits, 64)));
    const gotVal = parts.m * Math.pow(2, parts.e);
    const refVal = refM * Math.pow(2, refE);
    t.ok(
      parts.e === refE && Math.abs(parts.m - refM) <= 1e-15 || Math.abs(gotVal - refVal) <= Math.abs(refVal) * 1e-15,
      `[${level.label}] frexp vs MPFR`,
    );

    const refLog10 = Number(mpfr.evalOp(MPFR_OP.log10Abs, [negStr], Math.max(level.digits, 64)));
    t.ok(Math.abs(negVal.log10Abs() - refLog10) <= 1e-13, `[${level.label}] log10Abs vs MPFR`);
    t.ok(Math.abs(negVal.negLog10Abs() - (-refLog10)) <= 1e-13, `[${level.label}] negLog10Abs vs MPFR`);
  }
});

test('MPFR smoke: binary and scalar arithmetic across all accuracy levels', async t => {
  const mpfr = await getMpfrTurn();
  const binOps = [
    { name: 'add', fn: add, dest: Real.add, mpfrId: MPFR_OP.add },
    { name: 'sub', fn: sub, dest: Real.sub, mpfrId: MPFR_OP.sub },
    { name: 'mul', fn: mul, dest: Real.mul, mpfrId: MPFR_OP.mul },
    { name: 'div', fn: div, dest: Real.div, mpfrId: MPFR_OP.div },
  ];

  for (const level of MPFR_LEVELS) {
    const aStr = denseNum('3.', 0x201, level);
    const bStr = denseNum('1.', 0x202, level);
    const cStr = denseNum('-2.', 0x203, level);

    const pairs = [
      { tag: 'pos,pos', lhs: aStr, rhs: bStr },
      { tag: 'pos,neg', lhs: aStr, rhs: cStr },
    ];

    for (const pair of pairs) {
      const a = Real.from(pair.lhs, level.spec);
      const b = Real.from(pair.rhs, level.spec);
      const aSnap = realFullString(a, level);
      const bSnap = realFullString(b, level);

      for (const op of binOps) {
        const allocOut = op.fn(a, b);
        const mutOut = a.clone()[op.name](b);
        const destOut = op.dest(a, b, Real(level.spec));

        t.equal(realFullString(a, level), aSnap, `[${level.label}] ${op.name}(${pair.tag}) keeps lhs`);
        t.equal(realFullString(b, level), bSnap, `[${level.label}] ${op.name}(${pair.tag}) keeps rhs`);
        t.equal(cmp(allocOut, mutOut), 0, `[${level.label}] ${op.name}(${pair.tag}) alloc == mutate`);
        t.equal(cmp(allocOut, destOut), 0, `[${level.label}] ${op.name}(${pair.tag}) alloc == dest`);
        assertMpfrReal(
          t, mpfr, op.mpfrId, [pair.lhs, pair.rhs], allocOut, level, level.minArith,
          `${op.name}(${pair.tag})`,
        );
      }

      const maxOut = a.clone().max(b);
      const minOut = a.clone().min(b);
      assertMpfrReal(t, mpfr, MPFR_OP.max, [pair.lhs, pair.rhs], maxOut, level, level.minArith, `max(${pair.tag})`);
      assertMpfrReal(t, mpfr, MPFR_OP.min, [pair.lhs, pair.rhs], minOut, level, level.minArith, `min(${pair.tag})`);
    }

    const base = Real.from(aStr, level.spec);
    const scalar = -1.618033988749895;
    const scalarStr = scalar.toExponential(20);
    assertMpfrReal(t, mpfr, MPFR_OP.addNumber, [aStr, scalarStr], base.clone().addNumber(scalar), level, level.minArith, 'addNumber');
    assertMpfrReal(t, mpfr, MPFR_OP.subNumber, [aStr, scalarStr], base.clone().subNumber(scalar), level, level.minArith, 'subNumber');
    assertMpfrReal(t, mpfr, MPFR_OP.mulNumber, [aStr, scalarStr], base.clone().mulNumber(scalar), level, level.minArith, 'mulNumber');
    assertMpfrReal(t, mpfr, MPFR_OP.divNumber, [aStr, scalarStr], base.clone().divNumber(scalar), level, level.minArith, 'divNumber');
  }
});

test('MPFR smoke: unary arithmetic (sqrt, sqr, inv, abs, neg) across all accuracy levels', async t => {
  const mpfr = await getMpfrTurn();
  const unOps = [
    { name: 'sqrt', fn: sqrt, dest: Real.sqrt, mpfrId: MPFR_OP.sqrt, positiveOnly: true },
    { name: 'sqr', fn: sqr, dest: Real.sqr, mpfrId: MPFR_OP.sqr, positiveOnly: false },
    { name: 'inv', fn: inv, dest: Real.inv, mpfrId: MPFR_OP.inv, positiveOnly: false },
    { name: 'abs', fn: abs, dest: Real.abs, mpfrId: MPFR_OP.abs, positiveOnly: false },
    { name: 'neg', fn: neg, dest: Real.neg, mpfrId: MPFR_OP.neg, positiveOnly: false },
  ];

  for (const level of MPFR_LEVELS) {
    const posGt1 = denseNum('7.', 0x301, level);
    const posLt1 = denseNum('0.29', 0x302, level);
    const negVal = denseNum('-2.', 0x303, level);

    for (const op of unOps) {
      const inputs = op.positiveOnly
        ? [{ tag: '>1', s: posGt1 }, { tag: '<1', s: posLt1 }]
        : [{ tag: 'pos', s: posGt1 }, { tag: 'neg', s: negVal }];

      for (const inp of inputs) {
        const x = Real.from(inp.s, level.spec);
        const snap = realFullString(x, level);
        const allocOut = op.fn(x);
        const mutOut = x.clone()[op.name]();
        const destOut = op.dest(x, Real(level.spec));

        t.equal(realFullString(x, level), snap, `[${level.label}] ${op.name}(${inp.tag}) keeps input`);
        t.equal(cmp(allocOut, mutOut), 0, `[${level.label}] ${op.name}(${inp.tag}) alloc == mutate`);
        t.equal(cmp(allocOut, destOut), 0, `[${level.label}] ${op.name}(${inp.tag}) alloc == dest`);
        assertMpfrReal(t, mpfr, op.mpfrId, [inp.s], allocOut, level, level.minArith, `${op.name}(${inp.tag})`);
      }
    }
  }
});

test('MPFR smoke: comparisons, sign, isZero, and csqrAdd across all accuracy levels', async t => {
  const mpfr = await getMpfrTurn();
  for (const level of MPFR_LEVELS) {
    const baseDigits = denseFrac(0x401, level.digits + 8);
    const bumpIdx = Math.max(1, level.digits - 3);
    const bumpedChar = baseDigits[bumpIdx] === '9' ? '8' : String(Number(baseDigits[bumpIdx]) + 1);
    const altDigits = baseDigits.slice(0, bumpIdx) + bumpedChar + baseDigits.slice(bumpIdx + 1);

    const sBase = `2.${baseDigits}`;
    const sAlt = `2.${altDigits}`;
    const sNeg = `-${sBase}`;

    for (const [lhsStr, rhsStr, tag] of [
      [sBase, sAlt, 'deep-diff'],
      [sAlt, sBase, 'deep-diff-rev'],
      [sBase, sBase, 'equal'],
      [sNeg, sBase, 'neg-vs-pos'],
    ]) {
      const lhs = Real.from(lhsStr, level.spec);
      const rhs = Real.from(rhsStr, level.spec);
      const refCmp = Number(mpfr.evalOp(MPFR_OP.cmp, [lhsStr, rhsStr], Math.max(level.digits, 64)));
      t.equal(cmp(lhs, rhs), refCmp, `[${level.label}] cmp(${tag}) vs MPFR`);
      t.equal(lhs.cmp(rhs), refCmp, `[${level.label}] instance.cmp(${tag}) vs MPFR`);
      t.equal(lhs.eq(rhs), refCmp === 0, `[${level.label}] eq(${tag})`);
      t.equal(lhs.ne(rhs), refCmp !== 0, `[${level.label}] ne(${tag})`);
      t.equal(lhs.lt(rhs), refCmp < 0, `[${level.label}] lt(${tag})`);
      t.equal(lhs.le(rhs), refCmp <= 0, `[${level.label}] le(${tag})`);
      t.equal(lhs.gt(rhs), refCmp > 0, `[${level.label}] gt(${tag})`);
      t.equal(lhs.ge(rhs), refCmp >= 0, `[${level.label}] ge(${tag})`);
    }

    for (const [valStr, tag] of [[sBase, 'pos'], ['0', 'zero'], [sNeg, 'neg']]) {
      const v = Real.from(valStr, level.spec);
      const refSgn = Number(mpfr.evalOp(MPFR_OP.sgn, [valStr], Math.max(level.digits, 64)));
      t.equal(v.sign(), refSgn, `[${level.label}] sign(${tag}) vs MPFR`);
      t.equal(v.isZero(), refSgn === 0, `[${level.label}] isZero(${tag}) vs MPFR`);
    }

    const zxStr = denseNum('0.63', 0x411, level);
    const zyStr = denseNum('-0.47', 0x412, level);
    const cxStr = denseNum('-0.74', 0x413, level);
    const cyStr = denseNum('0.18', 0x414, level);

    const step = csqrAdd(level.spec);
    const zx = Real.from(zxStr, level.spec);
    const zy = Real.from(zyStr, level.spec);
    const xx = mul(zx, zx);
    const yy = mul(zy, zy);
    const xy = mul(zx, zy);
    const cx = Real.from(cxStr, level.spec);
    const cy = Real.from(cyStr, level.spec);
    step(zx, zy, xx, yy, xy, cx, cy);

    const workDigits = Math.max(level.digits, 64);
    const refZx = mpfr.evalOp(MPFR_OP.csqrAddRe, [zxStr, zyStr, cxStr], workDigits);
    const refZy = mpfr.evalOp(MPFR_OP.csqrAddIm, [zxStr, zyStr, cyStr], workDigits);
    assertMpfrReal(t, mpfr, MPFR_OP.csqrAddRe, [zxStr, zyStr, cxStr], zx, level, level.minArith, 'csqrAdd zx');
    assertMpfrReal(t, mpfr, MPFR_OP.csqrAddIm, [zxStr, zyStr, cyStr], zy, level, level.minArith, 'csqrAdd zy');
    assertMpfrReal(t, mpfr, MPFR_OP.sqr, [refZx], xx, level, level.minArith - 0.5, 'csqrAdd xx');
    assertMpfrReal(t, mpfr, MPFR_OP.sqr, [refZy], yy, level, level.minArith - 0.5, 'csqrAdd yy');
    assertMpfrReal(t, mpfr, MPFR_OP.mul, [refZx, refZy], xy, level, level.minArith - 0.5, 'csqrAdd xy');
  }
});

test('MPFR smoke: transcendentals (sin, cos, exp, log, pow) across all accuracy levels', async t => {
  const mpfr = await getMpfrTurn();
  for (const level of MPFR_LEVELS) {
    const trigCases = [
      { tag: 'small', s: denseNum('0.37', 0x501, level) },
      { tag: 'quad1', s: denseNum('1.18', 0x502, level) },
      { tag: 'neg-multi', s: denseNum('-4.12', 0x503, level) },
      { tag: 'reduced', s: denseNum('22.78', 0x504, level) },
    ];
    for (const tc of trigCases) {
      const x = Real.from(tc.s, level.spec);
      const snap = realFullString(x, level);

      const sAlloc = sin(x);
      const sDest = sin(x, Real(level.spec));
      t.equal(realFullString(x, level), snap, `[${level.label}] sin(${tc.tag}) keeps input`);
      t.equal(cmp(sAlloc, sDest), 0, `[${level.label}] sin(${tc.tag}) alloc == dest`);
      assertMpfrReal(t, mpfr, MPFR_OP.sin, [tc.s], sAlloc, level, level.minMath, `sin(${tc.tag})`);

      const cAlloc = cos(x);
      const cDest = cos(x, Real(level.spec));
      t.equal(realFullString(x, level), snap, `[${level.label}] cos(${tc.tag}) keeps input`);
      t.equal(cmp(cAlloc, cDest), 0, `[${level.label}] cos(${tc.tag}) alloc == dest`);
      assertMpfrReal(t, mpfr, MPFR_OP.cos, [tc.s], cAlloc, level, level.minMath, `cos(${tc.tag})`);
    }

    const expCases = [
      { tag: 'frac', s: denseNum('0.63', 0x511, level) },
      { tag: 'pos', s: denseNum('3.41', 0x512, level) },
      { tag: 'neg', s: denseNum('-1.83', 0x513, level) },
    ];
    for (const ec of expCases) {
      const x = Real.from(ec.s, level.spec);
      const snap = realFullString(x, level);
      const eAlloc = exp(x);
      const eDest = exp(x, Real(level.spec));
      t.equal(realFullString(x, level), snap, `[${level.label}] exp(${ec.tag}) keeps input`);
      t.equal(cmp(eAlloc, eDest), 0, `[${level.label}] exp(${ec.tag}) alloc == dest`);
      assertMpfrReal(t, mpfr, MPFR_OP.exp, [ec.s], eAlloc, level, level.minMath, `exp(${ec.tag})`);
    }

    const logCases = [
      { tag: '<1', s: denseNum('0.41', 0x521, level) },
      { tag: '>1', s: denseNum('5.73', 0x522, level) },
      { tag: 'close1', s: denseNum('1.06', 0x523, level) },
    ];
    for (const lc of logCases) {
      const x = Real.from(lc.s, level.spec);
      const snap = realFullString(x, level);
      const lAlloc = log(x);
      const lDest = log(x, Real(level.spec));
      t.equal(realFullString(x, level), snap, `[${level.label}] log(${lc.tag}) keeps input`);
      t.equal(cmp(lAlloc, lDest), 0, `[${level.label}] log(${lc.tag}) alloc == dest`);
      assertMpfrReal(t, mpfr, MPFR_OP.log, [lc.s], lAlloc, level, level.minMath, `log(${lc.tag})`);
    }

    // Near-1 log1p seed path (|x - 1| < 1e-6; condition number ~2.6e6 eats ~6.4 float mantissa digits).
    const near1Str = denseNum('1.00000037', 0x524, level);
    const xNear1 = Real.from(near1Str, level.spec);
    const lNear1 = log(xNear1);
    const near1Min = level.scaled ? level.minMath : (level.minMath - 5.0);
    assertMpfrReal(t, mpfr, MPFR_OP.log, [near1Str], lNear1, level, near1Min, 'log(1+3.7e-7)');

    const powCases = [
      { tag: 'frac-pos', a: denseNum('2.', 0x531, level), b: denseNum('1.37', 0x532, level) },
      { tag: 'frac-neg', a: denseNum('2.', 0x533, level), b: denseNum('-0.73', 0x534, level) },
      { tag: 'int-pos-negbase', a: denseNum('-1.', 0x535, level), b: '7' },
      { tag: 'int-neg', a: denseNum('1.', 0x536, level), b: '-5' },
    ];
    for (const pc of powCases) {
      const a = Real.from(pc.a, level.spec);
      const b = Real.from(pc.b, level.spec);
      const aSnap = realFullString(a, level);
      const bSnap = realFullString(b, level);
      const pAlloc = pow(a, b);
      const pDest = pow(a, b, Real(level.spec));
      t.equal(realFullString(a, level), aSnap, `[${level.label}] pow(${pc.tag}) keeps base`);
      t.equal(realFullString(b, level), bSnap, `[${level.label}] pow(${pc.tag}) keeps exp`);
      t.equal(cmp(pAlloc, pDest), 0, `[${level.label}] pow(${pc.tag}) alloc == dest`);
      assertMpfrReal(t, mpfr, MPFR_OP.pow, [pc.a, pc.b], pAlloc, level, level.minMath, `pow(${pc.tag})`);
    }
  }
});

test('mandelOrbit matches csqrAdd across all RealSpec tiers and supports resume/tiny/abort', t => {
  // Use a non-escaping point near the boundary and an escaping point across all tiers.
  const cxStr = '-0.743643887037158704752191506114774';
  const cyStr = '0.131825904205311970493132056385139';
  const specs = [15, 26, 41, 56, 65, 90, 120];
  const maxIters = 140;

  for (const spec of specs) {
    const step = csqrAdd(spec);
    const rcx = Real.from(cxStr, spec);
    const rcy = Real.from(cyStr, spec);
    const rzx = Real.from(0, spec);
    const rzy = Real.from(0, spec);
    const rxx = Real.from(0, spec);
    const ryy = Real.from(0, spec);
    const rxy = Real.from(0, spec);
    const refZxa = new Float64Array(maxIters);
    const refZya = new Float64Array(maxIters);
    let refM = 0;
    for (let i = 0; i < maxIters; i++) {
      const zxh = rzx.toNumber();
      const zyh = rzy.toNumber();
      refZxa[i] = zxh;
      refZya[i] = zyh;
      refM = i + 1;
      step(rzx, rzy, rxx, ryy, rxy, rcx, rcy);
      if (zxh * zxh + zyh * zyh >= 65536) break;
    }

    const zx = Real.from(0, spec);
    const zy = Real.from(0, spec);
    const xx = Real.from(0, spec);
    const yy = Real.from(0, spec);
    const xy = Real.from(0, spec);
    const Zxa = new Float64Array(maxIters);
    const Zya = new Float64Array(maxIters);

    // Split into two chunks to verify start > 0 resume and zx/zy/xx/yy/xy syncing.
    const r1 = mandelOrbit({
      cx: rcx, cy: rcy, zx, zy, Zxa, Zya, start: 0, maxIters: 60, escapeR2: 65536, xx, yy, xy,
    });
    t.equal(r1.M, Math.min(refM, 60), `[spec=${spec}] chunk1 M`);
    t.equal(r1.aborted, false, `[spec=${spec}] chunk1 not aborted`);
    const r2 = mandelOrbit({
      cx: rcx, cy: rcy, zx, zy, Zxa, Zya, start: r1.M, maxIters, escapeR2: 65536, xx, yy, xy,
    });
    t.equal(r2.M, refM, `[spec=${spec}] total M matches`);
    t.equal(r2.escaped, false, `[spec=${spec}] non-escaping point`);

    let maxErr = 0;
    for (let i = 0; i < refM; i++) {
      const e = Math.hypot(Zxa[i] - refZxa[i], Zya[i] - refZya[i]);
      if (e > maxErr) maxErr = e;
    }
    const tol = spec <= 15 ? 1e-13 : 1e-14;
    t.ok(maxErr <= tol, `[spec=${spec}] orbit matches csqrAdd (maxErr=${maxErr})`);
    t.ok(Math.abs(zx.toNumber() - rzx.toNumber()) <= tol, `[spec=${spec}] final zx synced`);
    t.ok(Math.abs(zy.toNumber() - rzy.toNumber()) <= tol, `[spec=${spec}] final zy synced`);
    t.ok(Math.abs(xx.toNumber() - rzx.toNumber() ** 2) <= tol, `[spec=${spec}] final xx synced`);
    t.ok(Math.abs(yy.toNumber() - rzy.toNumber() ** 2) <= tol, `[spec=${spec}] final yy synced`);
    t.ok(Math.abs(xy.toNumber() - rzx.toNumber() * rzy.toNumber()) <= tol, `[spec=${spec}] final xy synced`);
  }

  // Escape & tiny callback test (period-2 point c = -1 visits z ~ 0 at even iters).
  for (const spec of [15, 56, 80, 120]) {
    const cx = Real.from('-1.0000000000000000000000000000000001', spec);
    const cy = Real.from('1e-25', spec);
    const zx = Real.from(0, spec);
    const zy = Real.from(0, spec);
    const Zxa = new Float64Array(20);
    const Zya = new Float64Array(20);
    const tinyHits = [];
    const res = mandelOrbit({
      cx, cy, zx, zy, Zxa, Zya,
      start: 0, maxIters: 20, escapeR2: 65536,
      tinyR2: 1e-22,
      onTiny: (iter, ozx, ozy) => {
        tinyHits.push({ iter, x: ozx.toNumber(), y: ozy.toNumber() });
      },
    });
    t.equal(res.M, 20, `[tiny spec=${spec}] ran 20 iters`);
    t.ok(tinyHits.length >= 1 && tinyHits[0].iter === 2, `[tiny spec=${spec}] caught iter 2 near 0`);
  }

  // Abort test on iteration 0.
  const aborted = mandelOrbit({
    cx: Real.from('-0.5', 80), cy: Real.from('0', 80),
    zx: Real.from(0, 80), zy: Real.from(0, 80),
    Zxa: new Float64Array(100), Zya: new Float64Array(100),
    maxIters: 100, shouldAbort: () => true,
  });
  t.equal(aborted.aborted, true, 'shouldAbort sets aborted flag');
  t.equal(aborted.M, 0, 'shouldAbort stops before step 0');

  // Escape test.
  const esc = mandelOrbit({
    cx: Real.from('2.0', 56), cy: Real.from('0.5', 56),
    zx: Real.from(0, 56), zy: Real.from(0, 56),
    Zxa: new Float64Array(32), Zya: new Float64Array(32),
    maxIters: 32, escapeR2: 65536,
  });
  t.equal(esc.escaped, true, 'escaping point reports escaped=true');
  t.ok(esc.M > 1 && esc.M < 10, `escaping point stops early (M=${esc.M})`);
});

test('mandelNewtonEval computes f_c^p(0) and derivative across tiers', t => {
  // Period-2 nucleus at c = -1: f_c^2(0) = 0, d/dc f_c^2(0) = 1 + 2*(-1)*1 = -1.
  for (const spec of [15, 26, 41, 56, 80, 120]) {
    const out = new Float64Array(5);
    const ok = mandelNewtonEval(Real.from(-1, spec), Real.from(0, spec), 2, out);
    t.equal(ok, true, `[spec=${spec}] period-2 nucleus converges inside bailout`);
    t.ok(near(out[0], 0, 1e-12) && near(out[1], 0, 1e-12), `[spec=${spec}] f_c^2(0) = 0`);
    const scale = Math.pow(2, out[4]);
    t.ok(near(out[2] * scale, -1, 1e-12) && near(out[3] * scale, 0, 1e-12), `[spec=${spec}] d/dc f_c^2(0) = -1`);
  }

  // Escaping point returns false.
  const escOut = new Float64Array(5);
  t.equal(mandelNewtonEval(Real.from(3, 80), Real.from(0, 80), 5, escOut), false, 'escaping c returns false');
});

test('webgpu package and standalone build', async t => {
  const kernels = ['wgslF32', 'wgslF32x2', 'wgslF32x3', 'wgslF32x4'];
  for (const [index, kernel] of kernels.entries()) {
    for (const guard of [webgpu.GUARD_SELECT, webgpu.GUARD_BITCAST_XOR]) {
      for (const fma of [true, false]) {
        const options = { guard, fma };
        const prelude = webgpu.wgslPrelude(index + 1, options);
        t.ok(prelude.startsWith(webgpu[kernel](options)), `${kernel} prelude prefix (${guard}, fma=${fma})`);
      }
    }
  }
  t.equal(webgpu.wgslPrelude(5), webgpu.fixedPrelude(5), 'wgslPrelude(5) delegates to fixedPrelude(5)');
  t.ok(webgpu.fixedPrelude(2, { math: false }).length < webgpu.fixedPrelude(2).length, 'fixedPrelude { math: false } omits math');
  t.ok(throws(() => webgpu.wgslPrelude(0)), 'wgslPrelude(0) throws');
  t.ok(throws(() => webgpu.fixedPrelude(1.5)), 'fixedPrelude(1.5) throws');

  if (typeof process !== 'undefined' && process.versions && process.versions.node && typeof window === 'undefined') {
    const [{ readFileSync }, { runInNewContext }, pkgWebgpu] = await Promise.all([
      import('node:fs'),
      import('node:vm'),
      import('jampary/webgpu'),
    ]);
    t.deepEqual(Object.keys(pkgWebgpu).sort(), Object.keys(webgpu).sort(), 'jampary/webgpu matches dist/webgpu.esm.js');
    const script = readFileSync(new URL('../dist/webgpu.js', import.meta.url), 'utf8');
    const browser = runInNewContext(script + '\nJamparyWebGPU');
    t.deepEqual(Object.keys(browser).sort(), Object.keys(webgpu).sort(), 'dist/webgpu.js exports match ESM');
    for (const [index, kernel] of kernels.entries()) {
      const options = { guard: webgpu.GUARD_BITCAST_XOR, fma: false };
      t.equal(webgpu.wgslPrelude(index + 1, options), browser.wgslPrelude(index + 1, options), `IIFE ${kernel} prelude matches`);
      t.equal(webgpu[kernel](options), browser[kernel](options), `IIFE ${kernel} matches`);
    }
    t.equal(webgpu.fixedPrelude(2, { math: false }), browser.fixedPrelude(2, { math: false }), 'IIFE fixedPrelude matches');
    for (const api of [webgpu, browser]) {
      t.equal(await api.initWebGPU(null), false, 'initWebGPU(null) returns false');
      t.equal(api.hasHardwareFma(), false, 'hasHardwareFma() defaults to false');
      t.equal(api.hasFloatExpansion(), true, 'hasFloatExpansion() defaults to true');
    }
  }
});

