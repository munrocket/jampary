var Jampary = (function (exports) {
  'use strict';

  let max = Math.max;
  let abs = Math.abs;
  const splitter = 134217729.;
  let EE;
  function quickSum(a, b) {
      let s = a + b;
      EE = b - (s - a);
      return s;
  }
  function twoSum(a, b) {
      let s = a + b;
      let t = s - b;
      EE = (a - t) + (b - (s - t));
      return s;
  }
  function twoProd(a, b) {
      let p = a * b;
      let t = splitter * a;
      let ah = t + (a - t), al = a - ah;
      t = splitter * b;
      let bh = t + (b - t), bl = b - bh;
      EE = ((ah * bh - p) + ah * bl + al * bh) + al * bl;
      return p;
  }
  function vecMerge(A, Al, Ar, B, Bl, Br) {
      let len = Ar - Al + Br - Bl;
      let R = new Array(len);
      let i = Al, j = Bl, k = 0;
      while (k < len) {
          if (i < Ar && j < Br) {
              R[k++] = (abs(A[i]) > abs(B[j])) ? A[i++] : B[j++];
          }
          else {
              R[k++] = (i < Ar) ? A[i++] : B[j++];
          }
      }
      return R;
  }
  function vecMergeNeg(A, Al, Ar, B, Bl, Br) {
      let len = Ar - Al + Br - Bl;
      let R = new Array(len);
      let i = Al, j = Bl, k = 0;
      while (k < len) {
          if (i < Ar && j < Br) {
              R[k++] = (abs(A[i]) > abs(B[j])) ? A[i++] : -B[j++];
          }
          else {
              R[k++] = (i < Ar) ? A[i++] : -B[j++];
          }
      }
      return R;
  }
  function vecConcat(A, Al, Ar, B, Bl, Br) {
      let R = new Array(Ar - Al + Br - Bl);
      let k = 0;
      for (let i = Al; i < Ar; ++i)
          R[k++] = A[i];
      for (let i = Bl; i < Br; ++i)
          R[k++] = B[i];
      return R;
  }
  function vecSum(A) {
      let n = A.length;
      let E = new Array(n);
      let s = A[n - 1];
      for (let i = n - 2; i >= 0; --i) {
          s = twoSum(A[i], s);
          E[i + 1] = EE;
      }
      E[0] = s;
      return E;
  }
  function vecSumErrBranch(E, outSize) {
      let F = new Array(outSize);
      let e = E[0];
      let j = 0;
      for (let i = 1; i < E.length && j < outSize; ++i) {
          F[j] = quickSum(e, E[i]);
          e = EE;
          if (e != 0.) {
              ++j;
          }
          else {
              e = F[j];
          }
      }
      if (e != 0. && j < outSize) {
          F[j++] = e;
      }
      for (let i = j; i < outSize; ++i)
          F[i] = 0.;
      return F;
  }
  function vecSumErr(F, begin, end) {
      let e = F[begin];
      for (let i = begin; i < end; ++i) {
          F[i] = quickSum(e, F[i + 1]);
          e = EE;
      }
      F[end] = e;
  }
  function renormalize(A, outSize) {
      let m = outSize;
      let E = vecSum(A);
      let F = vecSumErrBranch(E, m + 1);
      for (let i = 0; i < m - 1; ++i) {
          vecSumErr(F, i, m);
      }
      let R = new Array(m);
      for (let i = 0; i < m; ++i)
          R[i] = F[i];
      return R;
  }
  function padTo(A, d) {
      if (A.length >= d)
          return A;
      let R = new Array(d);
      let n = A.length;
      for (let i = 0; i < n; ++i)
          R[i] = A[i];
      for (let i = n; i < d; ++i)
          R[i] = 0.;
      return R;
  }
  function add(A, B) {
      let n = max(A.length, B.length);
      return renormalize(vecMerge(A, 0, A.length, B, 0, B.length), n);
  }
  function sub(A, B) {
      let n = max(A.length, B.length);
      return renormalize(vecMergeNeg(A, 0, A.length, B, 0, B.length), n);
  }
  function mul(A, B) {
      let n = A.length, m = B.length, d = max(n, m);
      A = padTo(A, d);
      B = padTo(B, d);
      let R = new Array(d + 1);
      let P = new Array(d + 1);
      let E2 = new Array(d + 1);
      let E;
      let S;
      R[0] = twoProd(A[0], B[0]);
      E = [EE];
      R[d] = 0.;
      for (let k = 1; k < d; ++k) {
          for (let i = 0; i <= k; ++i) {
              P[i] = twoProd(A[i], B[k - i]);
              E2[i] = EE;
          }
          S = vecSum(vecConcat(P, 0, k + 1, E, 0, E.length));
          R[k] = S[0];
          E = vecConcat(S, 1, S.length, E2, 0, k + 1);
      }
      for (let i = 1; i < d; ++i)
          R[d] += A[i] * B[d - i];
      for (let i = 0; i < E.length; ++i)
          R[d] += E[i];
      return renormalize(R, d);
  }
  function div(A, B) {
      let n = A.length, m = B.length, d = max(n, m);
      B = padTo(B, d);
      let R = padTo(A, d);
      let Q = new Array(d);
      let T;
      Q[0] = A[0] / B[0];
      for (let i = 1; i < d; ++i) {
          T = mul([Q[i - 1]], B);
          R = renormalize(sub(R, T), d);
          Q[i] = R[0] / B[0];
      }
      return renormalize(Q, d);
  }
  function mandelbrot(maxIteration, width, height, i, j, x0, y0, dx, dy) {
      let iteration = 0;
      let x = [0., 0., 0., 0.];
      let y = [0., 0., 0., 0.];
      let xx = [0., 0., 0., 0.];
      let xy = [0., 0., 0., 0.];
      let yy = [0., 0., 0., 0.];
      let tx = [x0, 0., 0., 0.];
      let ty = [y0, 0., 0., 0.];
      let tdx = [dx, 0., 0., 0.];
      let tdy = [dy, 0., 0., 0.];
      let I = [2. * i, 0., 0., 0.];
      let J = [2. * j, 0., 0., 0.];
      let W = [width, 0., 0., 0.];
      let H = [height, 0., 0., 0.];
      let cx = add(sub(tx, tdx), div(mul(tdx, I), W));
      let cy = sub(add(ty, tdy), div(mul(tdy, J), H));
      while (iteration++ < maxIteration && add(xx, yy)[0] < 4.) {
          x = add(sub(xx, yy), cx);
          y = add(add(xy, xy), cy);
          xx = mul(x, x);
          yy = mul(y, y);
          xy = mul(x, y);
      }
      return iteration;
  }

  exports.add = add;
  exports.div = div;
  exports.mandelbrot = mandelbrot;
  exports.mul = mul;
  exports.sub = sub;

  return exports;

}({}));
