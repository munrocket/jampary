import { test } from '../node_modules/zora/dist/bundle/index.mjs';
import { setPrecision, from } from '../dist/jamapry.esm.js';

const abs = Math.abs;
const eps = 1e-50;
const piStr = '3.14159265358979323846264338327950288419716939937510';
const eStr = '2.71828182845904523536028747135266249775724709369995';
const pi2Str = '6.28318530717958647692528676655900576839433879875020';

setPrecision(63);

function diffOf(expected, actual) {
  return abs(from(expected).sub(from(actual)).toNumber());
}

test('4-1 operations', t => {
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
  const pi = from(piStr);
  const e = from(eStr);
  const pi2 = from(pi2Str);

  t.ok(diffOf(pi2, from(piStr).add(from(piStr))) < eps, 'add');
  t.ok(diffOf(pi, from(pi2Str).sub(from(piStr))) < eps, 'sub');
  t.ok(diffOf(e, from(piStr).div(from(piStr).div(from(eStr)))) < eps, 'div');
  t.ok(diffOf(pi, from(piStr).add(from(eStr)).sub(from(eStr))) < eps, 'additive inverse');
  t.ok(diffOf(e, from(eStr).div(from(piStr)).mul(from(piStr))) < eps, 'multiplicative inverse');
});
