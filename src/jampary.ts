type float = number;
type int = number;
let max = Math.max;
let abs = Math.abs;
let sqrt = Math.sqrt;

export type Vec = Array<float>;

// Veltkamp splitter: 2^27 + 1 for binary64 (Dekker product)
const splitter: float = 134217729.;
let EE: float; // rounding error from the last EFT

/* === Error-free transforms (round-to-nearest) === */

// Fast2Sum: fl(a+b) and err(a+b). Requires |a| >= |b|.
function quickSum(a: float, b: float): float {
  let s = a + b;
  EE = b - (s - a);
  return s;
}

// 2Sum: fl(a+b) and err(a+b). No ordering assumption.
function twoSum(a: float, b: float): float {
  let s = a + b;
  let t = s - b;
  EE = (a - t) + (b - (s - t));
  return s;
}

// Dekker product / 2Mult: fl(a*b) and err(a*b).
// Association matches CAMPARY's fma_d_rn_cpu / classic Dekker.
function twoProd(a: float, b: float): float {
  let p = a * b;
  let t = splitter * a;
  let ah = t + (a - t), al = a - ah;
  t = splitter * b;
  let bh = t + (b - t), bl = b - bh;
  // ((ah*bh - p) + ah*bl + al*bh) + al*bl  — order matters for exact recovery
  EE = ((ah * bh - p) + ah * bl + al * bh) + al * bl;
  return p;
}

/* === Distillation / renormalization (paper Algorithms 3, 6–8) === */

// Merge two magnitude-descending expansions (Algorithm 4 helper).
function vecMerge(A: Vec, Al: int, Ar: int, B: Vec, Bl: int, Br: int): Vec {
  let len = Ar - Al + Br - Bl;
  let R = new Array<float>(len);
  let i = Al, j = Bl, k = 0;
  while (k < len) {
    if (i < Ar && j < Br) {
      R[k++] = (abs(A[i]) > abs(B[j])) ? A[i++] : B[j++];
    } else {
      R[k++] = (i < Ar) ? A[i++] : B[j++];
    }
  }
  return R;
}

function vecMergeNeg(A: Vec, Al: int, Ar: int, B: Vec, Bl: int, Br: int): Vec {
  let len = Ar - Al + Br - Bl;
  let R = new Array<float>(len);
  let i = Al, j = Bl, k = 0;
  while (k < len) {
    if (i < Ar && j < Br) {
      R[k++] = (abs(A[i]) > abs(B[j])) ? A[i++] : -B[j++];
    } else {
      R[k++] = (i < Ar) ? A[i++] : -B[j++];
    }
  }
  return R;
}

// Concatenate without reordering (Algorithm 5 feeds VecSum this way).
function vecConcat(A: Vec, Al: int, Ar: int, B: Vec, Bl: int, Br: int): Vec {
  let R = new Array<float>(Ar - Al + Br - Bl);
  let k = 0;
  for (let i = Al; i < Ar; ++i) R[k++] = A[i];
  for (let i = Bl; i < Br; ++i) R[k++] = B[i];
  return R;
}

// Algorithm 3 — VecSum (chained 2Sum; do not use Fast2Sum here).
function vecSum(A: Vec): Vec {
  let n = A.length;
  let E = new Array<float>(n);
  let s = A[n - 1];
  for (let i = n - 2; i >= 0; --i) {
    s = twoSum(A[i], s);
    E[i + 1] = EE;
  }
  E[0] = s;
  return E;
}

// Algorithm 7 — VecSumErrBranch. Fast2Sum is valid on S-nonoverlapping input.
function vecSumErrBranch(E: Vec, outSize: int): Vec {
  let F = new Array<float>(outSize);
  let e = E[0];
  let j = 0;
  for (let i = 1; i < E.length && j < outSize; ++i) {
    F[j] = quickSum(e, E[i]);
    e = EE;
    if (e != 0.) {
      ++j;
    } else {
      e = F[j];
    }
  }
  if (e != 0. && j < outSize) {
    F[j++] = e;
  }
  for (let i = j; i < outSize; ++i) F[i] = 0.;
  return F;
}

// Algorithm 8 — VecSumErr on F[begin .. end] inclusive (end is last index).
function vecSumErr(F: Vec, begin: int, end: int): void {
  let e = F[begin];
  for (let i = begin; i < end; ++i) {
    F[i] = quickSum(e, F[i + 1]);
    e = EE;
  }
  F[end] = e;
}

// Algorithm 6 — Renormalize to `outSize` terms.
// Keeps an extra guard component (m+1) so the last kept term rounds correctly.
function renormalize(A: Vec, outSize: int): Vec {
  let m = outSize;
  let E = vecSum(A);
  // Request m+1 terms; trailing zero if the input is too short.
  let F = vecSumErrBranch(E, m + 1);

  // m-1 passes of VecSumErr over F[i .. m]
  for (let i = 0; i < m - 1; ++i) {
    vecSumErr(F, i, m);
  }

  // Drop the guard term.
  let R = new Array<float>(m);
  for (let i = 0; i < m; ++i) R[i] = F[i];
  return R;
}

/* === Expansion arithmetic (paper Algorithms 4, 5, 9) === */

function padTo(A: Vec, d: int): Vec {
  if (A.length >= d) return A;
  let R = new Array<float>(d);
  let n = A.length;
  for (let i = 0; i < n; ++i) R[i] = A[i];
  for (let i = n; i < d; ++i) R[i] = 0.;
  return R;
}

// Algorithm 4 (rounded)
export function add(A: Vec, B: Vec): Vec {
  let n = max(A.length, B.length);
  return renormalize(vecMerge(A, 0, A.length, B, 0, B.length), n);
}

// Negated Algorithm 4 (rounded)
export function sub(A: Vec, B: Vec): Vec {
  let n = max(A.length, B.length);
  return renormalize(vecMergeNeg(A, 0, A.length, B, 0, B.length), n);
}

// Algorithm 5 (rounded): k most significant components of A·B
export function mul(A: Vec, B: Vec): Vec {
  let n = A.length, m = B.length, d = max(n, m);
  A = padTo(A, d);
  B = padTo(B, d);

  let R = new Array<float>(d + 1);
  let P = new Array<float>(d + 1);
  let E2 = new Array<float>(d + 1);
  let E: Vec;
  let S: Vec;

  R[0] = twoProd(A[0], B[0]);
  E = [EE];
  R[d] = 0.;

  for (let k = 1; k < d; ++k) {
    for (let i = 0; i <= k; ++i) {
      P[i] = twoProd(A[i], B[k - i]);
      E2[i] = EE;
    }
    // VecSum(p[0:k], e[0:k²-1]) — concatenate, then distill with 2Sum
    S = vecSum(vecConcat(P, 0, k + 1, E, 0, E.length));
    R[k] = S[0];
    // e ← remaining VecSum terms ‖ product errors
    E = vecConcat(S, 1, S.length, E2, 0, k + 1);
  }

  // Cheap O(ε^d) correction (no EFT; errors are not reused)
  for (let i = 1; i < d; ++i) R[d] += A[i] * B[d - i];
  for (let i = 0; i < E.length; ++i) R[d] += E[i];

  return renormalize(R, d);
}

// Algorithm 9 (rounded) — Priest long division
export function div(A: Vec, B: Vec): Vec {
  let n = A.length, m = B.length, d = max(n, m);
  B = padTo(B, d);

  let R = padTo(A, d);
  let Q = new Array<float>(d);
  let T: Vec;

  Q[0] = A[0] / B[0];
  for (let i = 1; i < d; ++i) {
    T = mul([Q[i - 1]], B);
    R = renormalize(sub(R, T), d);
    Q[i] = R[0] / B[0];
  }
  return renormalize(Q, d);
}

// // Algorithm 10 — Newton reciprocal (not tested)
// export function div10(A: Vec, B: Vec): Vec {
//   let X: Array<float> = [1. / B[0]];
//   for (let i = 0; i < 4; ++i) {
//     X = mul(X, sub([2.], mul(X, B)));
//   }
//   return mul(A, X);
// }

// // Algorithm 11 — reciprocal square root (not tested)
// export function rsqrt(A: Vec): Vec {
//   let X: Array<float> = [1. / sqrt(A[0])];
//   for (let i = 0; i < 4; ++i) {
//     X = mul(div(X, [2.]), sub([3.], mul(X, mul(X, A))));
//   }
//   return X;
// }

export function mandelbrot(maxIteration: int, width: float, height: float, i: float, j: float,
    x0: float, y0: float, dx: float, dy: float): int {
  let iteration: int = 0;
  let x: Array<float> = [0., 0., 0., 0.]; let y: Array<float> = [0., 0., 0., 0.];
  let xx: Array<float> = [0., 0., 0., 0.]; let xy: Array<float> = [0., 0., 0., 0.]; let yy: Array<float> = [0., 0., 0., 0.];
  let tx: Array<float> = [x0, 0., 0., 0.]; let ty: Array<float> = [y0, 0., 0., 0.];
  let tdx: Array<float> = [dx, 0., 0., 0.]; let tdy: Array<float> = [dy, 0., 0., 0.];
  let I: Array<float> = [2. * i, 0., 0., 0.]; let J: Array<float> = [2. * j, 0., 0., 0.];
  let W: Array<float> = [width, 0., 0., 0.]; let H: Array<float> = [height, 0., 0., 0.];
  let cx: Array<float> = add(sub(tx, tdx), div(mul(tdx, I), W));
  let cy: Array<float> = sub(add(ty, tdy), div(mul(tdy, J), H));
  while (iteration++ < maxIteration && add(xx, yy)[0] < 4.) {
    x = add(sub(xx, yy), cx);
    y = add(add(xy, xy), cy);
    xx = mul(x, x);
    yy = mul(y, y);
    xy = mul(x, y);
  }
  return iteration;
}
