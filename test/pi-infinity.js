(function () {
  const START_DIGITS = 16;
  const STEP_DIGITS = 8;
  const GUARD_DIGITS = 8;
  const FIXED_GUARD_DIGITS = 16;
  const C3_OVER_24 = '10939058860032000';
  const LINEAR = 545140134;
  const LINEAR0 = 13591409;
  const TIER_LABEL = {
    double: 'Double',
    triple: 'Triple',
    quad: 'Quad',
    fixed: 'Fixed'
  };

  let running = false;
  let timer = 0;
  let startedAt = 0;
  let digits = START_DIGITS;

  function now() {
    return (typeof performance !== 'undefined') ? performance.now() : Date.now();
  }

  function termCount(digitCount) {
    return Math.ceil(digitCount / 14) + 2;
  }

  function formatPi(text, digitCount) {
    let s = String(text).trim();
    if (s[0] === '+') s = s.slice(1);
    const dot = s.indexOf('.');
    const intPart = (dot === -1 ? s : s.slice(0, dot)).replace(/^0+(?=\d)/, '') || '0';
    let frac = dot === -1 ? '' : s.slice(dot + 1).replace(/[^\d].*$/, '');
    if (frac.length < digitCount) frac += '0'.repeat(digitCount - frac.length);
    return intPart + '.' + frac.slice(0, digitCount);
  }

  function guardFor(tier) {
    return tier === 'fixed' ? FIXED_GUARD_DIGITS : GUARD_DIGITS;
  }

  function workDigits(digitCount, tier) {
    return digitCount + guardFor(tier);
  }

  /** Same thresholds as Jampary.backendTierFor, starting at Double. */
  function tierForWork(work) {
    if (work <= 26) return 'double';
    if (work <= 41) return 'triple';
    if (work <= 56) return 'quad';
    return 'fixed';
  }

  function tierForDigits(digitCount) {
    return tierForWork(digitCount + GUARD_DIGITS);
  }

  function chudnovsky(digitCount) {
    const tier = tierForDigits(digitCount);
    const guard = guardFor(tier);
    const work = workDigits(digitCount, tier);
    Jampary.setFloatMode(tier);
    Jampary.setPrecision(tier === 'fixed' ? Math.max(work, 57) : work);

    const from = (v) => Jampary.from(String(v));
    const add = (a, b) => Jampary.clone(a).add(b);
    const sub = (a, b) => Jampary.clone(a).sub(b);
    const mul = (a, b) => Jampary.clone(a).mul(b);
    const div = (a, b) => Jampary.clone(a).div(b);
    const sqrt = (a) => Jampary.clone(a).sqrt();

    const terms = termCount(work);
    let sum = from(0);
    let m = from(1);
    let l = from(LINEAR0);
    let x = from(1);
    const c = from(C3_OVER_24);
    for (let k = 0; k < terms; k++) {
      const term = div(mul(m, l), x);
      sum = (k === 0) ? term : ((k & 1) ? sub(sum, term) : add(sum, term));
      const kk = k + 1;
      const num = String((6 * kk - 5) * (2 * kk - 1) * (6 * kk - 1));
      const den = String(kk * kk * kk);
      m = div(mul(m, from(num)), from(den));
      l = add(l, from(LINEAR));
      x = mul(x, c);
    }
    const pi = div(mul(from(426880), sqrt(from(10005))), sum);
    return {
      text: formatPi(pi.toString(digitCount + guard), digitCount),
      tier,
      work
    };
  }

  function setStats(digitCount, precision, backend, elapsedMs) {
    document.getElementById('digit-count').textContent = String(digitCount);
    document.getElementById('precision').textContent = String(precision);
    document.getElementById('backend').textContent = backend;
    document.getElementById('elapsed').textContent = (elapsedMs / 1000).toFixed(2) + ' s';
    const speed = elapsedMs > 0 ? (digitCount / (elapsedMs / 1000)) : 0;
    document.getElementById('speed').textContent = speed.toFixed(1);
  }

  function step() {
    if (!running) return;
    const result = chudnovsky(digits);
    document.getElementById('pi-output').textContent = result.text;
    setStats(digits, result.work, TIER_LABEL[result.tier], now() - startedAt);
    digits += STEP_DIGITS;
    timer = setTimeout(step, result.tier === 'fixed' ? 0 : 80);
  }

  function start() {
    if (running) return;
    running = true;
    digits = START_DIGITS;
    startedAt = now();
    document.getElementById('start').disabled = true;
    document.getElementById('stop').disabled = false;
    document.getElementById('pi-output').textContent = '';
    setStats(0, 0, '—', 0);
    timer = setTimeout(step, 0);
  }

  function stop() {
    running = false;
    if (timer) {
      clearTimeout(timer);
      timer = 0;
    }
    document.getElementById('start').disabled = false;
    document.getElementById('stop').disabled = true;
  }

  document.getElementById('start').addEventListener('click', start);
  document.getElementById('stop').addEventListener('click', stop);
})();
