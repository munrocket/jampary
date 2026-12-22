// abs, sign, neg, max, min, inv for an f32 expansion of `limbs` components.
// sign looks at component 0 first, then the lower limbs, matching F64x2.sign.

function zeros(n) {
  return `vec${n}f(${Array(n).fill('0.0').join(', ')})`;
}

function one(n) {
  const parts = ['1.0'];
  for (let i = 1; i < n; i++) parts.push('0.0');
  return `vec${n}f(${parts.join(', ')})`;
}

export function expansionUnary(limbs) {
  const n = limbs;
  const tag = `${n}${n}`;
  const V = `vec${n}f`;
  let cmp = '';
  for (let i = 0; i < n; i++) {
    cmp += `  if (a[${i}] < b[${i}]) { return -1; }\n`;
    cmp += `  if (a[${i}] > b[${i}]) { return 1; }\n`;
  }
  return `
fn cmp${tag}(a: ${V}, b: ${V}) -> i32 {
${cmp}  return 0;
}

fn neg${tag}(a: ${V}) -> ${V} { return -a; }

fn sign${tag}(a: ${V}) -> i32 {
  return cmp${tag}(a, ${zeros(n)});
}

fn abs${tag}(a: ${V}) -> ${V} {
  if (sign${tag}(a) < 0) { return neg${tag}(a); }
  return a;
}

fn max${tag}(a: ${V}, b: ${V}) -> ${V} {
  if (a[0] != a[0]) { return a; }
  if (b[0] != b[0]) { return b; }
  if (cmp${tag}(a, b) >= 0) { return a; }
  return b;
}

fn min${tag}(a: ${V}, b: ${V}) -> ${V} {
  if (a[0] != a[0]) { return a; }
  if (b[0] != b[0]) { return b; }
  if (cmp${tag}(a, b) <= 0) { return a; }
  return b;
}

fn inv${tag}(a: ${V}) -> ${V} {
  return div${tag}(${one(n)}, a);
}
`;
}
