/* ============================================================
   WhiskyBoss Everything — AI 實驗室：經典機器學習核心 (ai-ml)
   純邏輯、零外部相依、無 DOM，可在 Node vm 以 stub KOS 載入。
   涵蓋：資料前處理、資料集產生器、迴歸、分類、集成學習、
   分群、降維、評估指標、模型選擇、異常偵測、文字特徵。
   所有隨機性皆可由 seed 控制（種子 RNG），結果可重現。
   近似演算法（SVM 核方法、t-SNE、Isolation Forest 等）
   於註解中標示「示意」；其餘皆為教科書標準實作。
   ============================================================ */
var KOS = globalThis.KOS || (globalThis.KOS = {});
(function () {
  'use strict';
  KOS.ai = KOS.ai || {};

  var PI = Math.PI;
  var EPS = 1e-12;

  /* ==========================================================
     一、種子亂數產生器（Seeded RNG）
     ========================================================== */

  // mulberry32：32 位元快速 PRNG，週期約 2^32，品質足以教學使用。
  function mulberry32(seed) {
    var a = (seed >>> 0) || 1;
    return function () {
      a |= 0;
      a = (a + 0x6D2B79F5) | 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  // splitmix32：用於把任意種子打散，避免相鄰 seed 產生相關序列。
  function splitmix32(seed) {
    var a = seed >>> 0;
    return function () {
      a = (a + 0x9E3779B9) >>> 0;
      var z = a;
      z = Math.imul(z ^ (z >>> 16), 0x21F0AAAD);
      z = Math.imul(z ^ (z >>> 15), 0x735A2D97);
      return ((z ^ (z >>> 15)) >>> 0) / 4294967296;
    };
  }

  // 建立一個功能完整的 RNG 物件：均勻、常態、整數、洗牌、抽樣。
  function createRng(seed) {
    var next = mulberry32(seed === undefined ? 42 : seed);
    var spare = null;
    var rng = {};
    rng.next = next;
    rng.uniform = function (lo, hi) {
      if (lo === undefined) { lo = 0; hi = 1; }
      if (hi === undefined) { hi = lo; lo = 0; }
      return lo + next() * (hi - lo);
    };
    rng.int = function (lo, hi) {
      // 回傳 [lo, hi) 之間的整數；只給一個參數時為 [0, lo)。
      if (hi === undefined) { hi = lo; lo = 0; }
      return lo + Math.floor(next() * (hi - lo));
    };
    rng.gaussian = function (mean, std) {
      // Box-Muller 變換，一次產生兩個常態數，暫存其一。
      if (mean === undefined) mean = 0;
      if (std === undefined) std = 1;
      if (spare !== null) {
        var v = spare;
        spare = null;
        return mean + std * v;
      }
      var u = 0;
      var w = 0;
      do {
        u = next() * 2 - 1;
        w = next() * 2 - 1;
        var s = u * u + w * w;
      } while (s >= 1 || s === 0);
      var mul = Math.sqrt(-2 * Math.log(s) / s);
      spare = w * mul;
      return mean + std * (u * mul);
    };
    rng.choice = function (arr) {
      return arr[Math.floor(next() * arr.length)];
    };
    rng.shuffle = function (arr) {
      // Fisher-Yates 原地洗牌，回傳同一陣列方便串接。
      for (var i = arr.length - 1; i > 0; i--) {
        var j = Math.floor(next() * (i + 1));
        var t = arr[i];
        arr[i] = arr[j];
        arr[j] = t;
      }
      return arr;
    };
    rng.sample = function (arr, k, replace) {
      var out = [];
      var i;
      if (replace) {
        for (i = 0; i < k; i++) out.push(arr[Math.floor(next() * arr.length)]);
        return out;
      }
      var idx = range(arr.length);
      rng.shuffle(idx);
      for (i = 0; i < Math.min(k, arr.length); i++) out.push(arr[idx[i]]);
      return out;
    };
    rng.weightedChoice = function (items, weights) {
      var total = 0;
      var i;
      for (i = 0; i < weights.length; i++) total += weights[i];
      var r = next() * total;
      for (i = 0; i < items.length; i++) {
        r -= weights[i];
        if (r <= 0) return items[i];
      }
      return items[items.length - 1];
    };
    rng.permutation = function (n) {
      return rng.shuffle(range(n));
    };
    rng.derive = function () {
      // 由目前狀態衍生子 RNG（給集成學習的每棵樹獨立種子用）。
      return createRng(Math.floor(next() * 4294967296));
    };
    return rng;
  }

  function range(n) {
    var out = new Array(n);
    for (var i = 0; i < n; i++) out[i] = i;
    return out;
  }

  function zeros(n) {
    var out = new Array(n);
    for (var i = 0; i < n; i++) out[i] = 0;
    return out;
  }

  function ones(n) {
    var out = new Array(n);
    for (var i = 0; i < n; i++) out[i] = 1;
    return out;
  }

  function full(n, v) {
    var out = new Array(n);
    for (var i = 0; i < n; i++) out[i] = v;
    return out;
  }

  function zeros2(rows, cols) {
    var out = new Array(rows);
    for (var i = 0; i < rows; i++) out[i] = zeros(cols);
    return out;
  }

  function eye(n) {
    var out = zeros2(n, n);
    for (var i = 0; i < n; i++) out[i][i] = 1;
    return out;
  }

  function cloneVec(v) {
    return v.slice();
  }

  function cloneMat(X) {
    var out = new Array(X.length);
    for (var i = 0; i < X.length; i++) out[i] = X[i].slice();
    return out;
  }

  function deepCopyOpts(opts) {
    if (!opts || typeof opts !== 'object') return {};
    var out = {};
    for (var k in opts) {
      if (Object.prototype.hasOwnProperty.call(opts, k)) {
        var v = opts[k];
        out[k] = Array.isArray(v) ? v.slice() : v;
      }
    }
    return out;
  }

  /* ==========================================================
     二、線性代數工具
     ========================================================== */

  function dot(a, b) {
    var s = 0;
    for (var i = 0; i < a.length; i++) s += a[i] * b[i];
    return s;
  }

  function vecAdd(a, b) {
    var out = new Array(a.length);
    for (var i = 0; i < a.length; i++) out[i] = a[i] + b[i];
    return out;
  }

  function vecSub(a, b) {
    var out = new Array(a.length);
    for (var i = 0; i < a.length; i++) out[i] = a[i] - b[i];
    return out;
  }

  function vecScale(a, s) {
    var out = new Array(a.length);
    for (var i = 0; i < a.length; i++) out[i] = a[i] * s;
    return out;
  }

  function norm(a) {
    return Math.sqrt(dot(a, a));
  }

  function norm1(a) {
    var s = 0;
    for (var i = 0; i < a.length; i++) s += Math.abs(a[i]);
    return s;
  }

  function transpose(X) {
    if (!X.length) return [];
    var rows = X.length;
    var cols = X[0].length;
    var out = zeros2(cols, rows);
    for (var i = 0; i < rows; i++) {
      for (var j = 0; j < cols; j++) out[j][i] = X[i][j];
    }
    return out;
  }

  function matMul(A, B) {
    var n = A.length;
    var m = B[0].length;
    var p = B.length;
    var out = zeros2(n, m);
    for (var i = 0; i < n; i++) {
      var Ai = A[i];
      var Oi = out[i];
      for (var k = 0; k < p; k++) {
        var aik = Ai[k];
        if (aik === 0) continue;
        var Bk = B[k];
        for (var j = 0; j < m; j++) Oi[j] += aik * Bk[j];
      }
    }
    return out;
  }

  function matVec(A, x) {
    var out = new Array(A.length);
    for (var i = 0; i < A.length; i++) out[i] = dot(A[i], x);
    return out;
  }

  function vecMat(x, A) {
    var cols = A[0].length;
    var out = zeros(cols);
    for (var i = 0; i < A.length; i++) {
      var xi = x[i];
      if (xi === 0) continue;
      for (var j = 0; j < cols; j++) out[j] += xi * A[i][j];
    }
    return out;
  }

  // 解線性方程組 Ax = b：高斯消去 + 部分主元選擇。
  function solveLinear(Ain, bin) {
    var n = Ain.length;
    var A = cloneMat(Ain);
    var b = bin.slice();
    var i, j, k;
    for (i = 0; i < n; i++) {
      var pivot = i;
      var best = Math.abs(A[i][i]);
      for (k = i + 1; k < n; k++) {
        var v = Math.abs(A[k][i]);
        if (v > best) { best = v; pivot = k; }
      }
      if (best < EPS) throw new Error('矩陣奇異，無法求解（請加入正則化）');
      if (pivot !== i) {
        var tmp = A[i]; A[i] = A[pivot]; A[pivot] = tmp;
        var tb = b[i]; b[i] = b[pivot]; b[pivot] = tb;
      }
      for (k = i + 1; k < n; k++) {
        var factor = A[k][i] / A[i][i];
        if (factor === 0) continue;
        for (j = i; j < n; j++) A[k][j] -= factor * A[i][j];
        b[k] -= factor * b[i];
      }
    }
    var x = zeros(n);
    for (i = n - 1; i >= 0; i--) {
      var s = b[i];
      for (j = i + 1; j < n; j++) s -= A[i][j] * x[j];
      x[i] = s / A[i][i];
    }
    return x;
  }

  // 矩陣反矩陣：Gauss-Jordan 消去。
  function inverse(Ain) {
    var n = Ain.length;
    var A = cloneMat(Ain);
    var I = eye(n);
    var i, j, k;
    for (i = 0; i < n; i++) {
      var pivot = i;
      var best = Math.abs(A[i][i]);
      for (k = i + 1; k < n; k++) {
        var v = Math.abs(A[k][i]);
        if (v > best) { best = v; pivot = k; }
      }
      if (best < EPS) throw new Error('矩陣奇異，無法求反矩陣');
      if (pivot !== i) {
        var t1 = A[i]; A[i] = A[pivot]; A[pivot] = t1;
        var t2 = I[i]; I[i] = I[pivot]; I[pivot] = t2;
      }
      var div = A[i][i];
      for (j = 0; j < n; j++) { A[i][j] /= div; I[i][j] /= div; }
      for (k = 0; k < n; k++) {
        if (k === i) continue;
        var factor = A[k][i];
        if (factor === 0) continue;
        for (j = 0; j < n; j++) {
          A[k][j] -= factor * A[i][j];
          I[k][j] -= factor * I[i][j];
        }
      }
    }
    return I;
  }

  // 行列式：LU 形式消去，主元乘積乘上換列正負號。
  function determinant(Ain) {
    var n = Ain.length;
    var A = cloneMat(Ain);
    var det = 1;
    var i, j, k;
    for (i = 0; i < n; i++) {
      var pivot = i;
      var best = Math.abs(A[i][i]);
      for (k = i + 1; k < n; k++) {
        var v = Math.abs(A[k][i]);
        if (v > best) { best = v; pivot = k; }
      }
      if (best < EPS) return 0;
      if (pivot !== i) {
        var tmp = A[i]; A[i] = A[pivot]; A[pivot] = tmp;
        det = -det;
      }
      det *= A[i][i];
      for (k = i + 1; k < n; k++) {
        var factor = A[k][i] / A[i][i];
        for (j = i; j < n; j++) A[k][j] -= factor * A[i][j];
      }
    }
    return det;
  }

  // Cholesky 分解 A = L L^T（A 需對稱正定）；失敗回傳 null。
  function cholesky(A) {
    var n = A.length;
    var L = zeros2(n, n);
    for (var i = 0; i < n; i++) {
      for (var j = 0; j <= i; j++) {
        var s = A[i][j];
        for (var k = 0; k < j; k++) s -= L[i][k] * L[j][k];
        if (i === j) {
          if (s <= 0) return null;
          L[i][j] = Math.sqrt(s);
        } else {
          L[i][j] = s / L[j][j];
        }
      }
    }
    return L;
  }

  // 對稱矩陣特徵分解：Jacobi 旋轉法，回傳 {values, vectors}
  // vectors[j] 為第 j 個特徵值對應的特徵向量（已正規化）。
  function jacobiEigen(Ain, maxSweeps) {
    var n = Ain.length;
    var A = cloneMat(Ain);
    var V = eye(n);
    var sweeps = maxSweeps || 100;
    for (var sweep = 0; sweep < sweeps; sweep++) {
      var off = 0;
      var p, q, i;
      for (p = 0; p < n; p++) {
        for (q = p + 1; q < n; q++) off += A[p][q] * A[p][q];
      }
      if (off < 1e-24) break;
      for (p = 0; p < n - 1; p++) {
        for (q = p + 1; q < n; q++) {
          var apq = A[p][q];
          if (Math.abs(apq) < 1e-15) continue;
          var app = A[p][p];
          var aqq = A[q][q];
          var theta = 0.5 * Math.atan2(2 * apq, aqq - app);
          var c = Math.cos(theta);
          var s = Math.sin(theta);
          for (i = 0; i < n; i++) {
            var aip = A[i][p];
            var aiq = A[i][q];
            A[i][p] = c * aip - s * aiq;
            A[i][q] = s * aip + c * aiq;
          }
          for (i = 0; i < n; i++) {
            var api = A[p][i];
            var aqi = A[q][i];
            A[p][i] = c * api - s * aqi;
            A[q][i] = s * api + c * aqi;
          }
          for (i = 0; i < n; i++) {
            var vip = V[i][p];
            var viq = V[i][q];
            V[i][p] = c * vip - s * viq;
            V[i][q] = s * vip + c * viq;
          }
        }
      }
    }
    var values = new Array(n);
    var vectors = new Array(n);
    for (var j = 0; j < n; j++) {
      values[j] = A[j][j];
      var vec = new Array(n);
      for (var r = 0; r < n; r++) vec[r] = V[r][j];
      var nv = norm(vec) || 1;
      vectors[j] = vecScale(vec, 1 / nv);
    }
    // 依特徵值由大到小排序。
    var order = range(n).sort(function (a, b) { return values[b] - values[a]; });
    return {
      values: order.map(function (i) { return values[i]; }),
      vectors: order.map(function (i) { return vectors[i]; })
    };
  }

  // 冪迭代求最大特徵值/向量（對稱矩陣），附 Rayleigh 商。
  function powerIteration(A, opts) {
    opts = opts || {};
    var n = A.length;
    var rng = createRng(opts.seed === undefined ? 7 : opts.seed);
    var v = new Array(n);
    var i;
    for (i = 0; i < n; i++) v[i] = rng.gaussian();
    v = vecScale(v, 1 / (norm(v) || 1));
    var maxIter = opts.maxIter || 1000;
    var tol = opts.tol || 1e-10;
    var lambda = 0;
    for (var iter = 0; iter < maxIter; iter++) {
      var w = matVec(A, v);
      var nw = norm(w);
      if (nw < EPS) break;
      var vNext = vecScale(w, 1 / nw);
      var lambdaNext = dot(vNext, matVec(A, vNext));
      var diff = norm(vecSub(vNext, v));
      var diffFlip = norm(vecAdd(vNext, v));
      v = vNext;
      if (Math.abs(lambdaNext - lambda) < tol && Math.min(diff, diffFlip) < tol) {
        lambda = lambdaNext;
        break;
      }
      lambda = lambdaNext;
    }
    return { value: lambda, vector: v };
  }

  /* ==========================================================
     三、距離度量
     ========================================================== */

  function euclidean(a, b) {
    var s = 0;
    for (var i = 0; i < a.length; i++) {
      var d = a[i] - b[i];
      s += d * d;
    }
    return Math.sqrt(s);
  }

  function euclideanSq(a, b) {
    var s = 0;
    for (var i = 0; i < a.length; i++) {
      var d = a[i] - b[i];
      s += d * d;
    }
    return s;
  }

  function manhattan(a, b) {
    var s = 0;
    for (var i = 0; i < a.length; i++) s += Math.abs(a[i] - b[i]);
    return s;
  }

  function chebyshev(a, b) {
    var m = 0;
    for (var i = 0; i < a.length; i++) {
      var d = Math.abs(a[i] - b[i]);
      if (d > m) m = d;
    }
    return m;
  }

  function minkowski(a, b, p) {
    if (p === Infinity) return chebyshev(a, b);
    var s = 0;
    for (var i = 0; i < a.length; i++) s += Math.pow(Math.abs(a[i] - b[i]), p);
    return Math.pow(s, 1 / p);
  }

  function cosineSimilarity(a, b) {
    var na = norm(a);
    var nb = norm(b);
    if (na < EPS || nb < EPS) return 0;
    return dot(a, b) / (na * nb);
  }

  function cosineDistance(a, b) {
    return 1 - cosineSimilarity(a, b);
  }

  function hammingDistance(a, b) {
    var s = 0;
    for (var i = 0; i < a.length; i++) if (a[i] !== b[i]) s++;
    return s;
  }

  function distanceByName(name, p) {
    switch (name) {
      case 'manhattan': return manhattan;
      case 'chebyshev': return chebyshev;
      case 'cosine': return cosineDistance;
      case 'hamming': return hammingDistance;
      case 'minkowski': return function (a, b) { return minkowski(a, b, p || 3); };
      default: return euclidean;
    }
  }

  // 兩組點之間的完整距離矩陣。
  function pairwiseDistances(X, Y, metric) {
    var dist = typeof metric === 'function' ? metric : distanceByName(metric || 'euclidean');
    var B = Y || X;
    var out = zeros2(X.length, B.length);
    for (var i = 0; i < X.length; i++) {
      for (var j = 0; j < B.length; j++) {
        out[i][j] = (X === B && i === j) ? 0 : dist(X[i], B[j]);
      }
    }
    return out;
  }

  /* ==========================================================
     四、敘述統計
     ========================================================== */

  function mean(v) {
    var s = 0;
    for (var i = 0; i < v.length; i++) s += v[i];
    return v.length ? s / v.length : 0;
  }

  function variance(v, sample) {
    if (v.length < 2) return 0;
    var m = mean(v);
    var s = 0;
    for (var i = 0; i < v.length; i++) {
      var d = v[i] - m;
      s += d * d;
    }
    return s / (sample ? v.length - 1 : v.length);
  }

  function std(v, sample) {
    return Math.sqrt(variance(v, sample));
  }

  function median(v) {
    var s = v.slice().sort(function (a, b) { return a - b; });
    var n = s.length;
    if (!n) return 0;
    var mid = Math.floor(n / 2);
    return n % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
  }

  function quantile(v, q) {
    var s = v.slice().sort(function (a, b) { return a - b; });
    if (!s.length) return 0;
    var pos = q * (s.length - 1);
    var lo = Math.floor(pos);
    var hi = Math.ceil(pos);
    if (lo === hi) return s[lo];
    return s[lo] + (s[hi] - s[lo]) * (pos - lo);
  }

  function mode(v) {
    var counts = {};
    var best = v[0];
    var bestCount = 0;
    for (var i = 0; i < v.length; i++) {
      var k = String(v[i]);
      counts[k] = (counts[k] || 0) + 1;
      if (counts[k] > bestCount) {
        bestCount = counts[k];
        best = v[i];
      }
    }
    return best;
  }

  function skewness(v) {
    var m = mean(v);
    var s = std(v);
    if (s < EPS) return 0;
    var sum = 0;
    for (var i = 0; i < v.length; i++) sum += Math.pow((v[i] - m) / s, 3);
    return sum / v.length;
  }

  function kurtosis(v) {
    var m = mean(v);
    var s = std(v);
    if (s < EPS) return 0;
    var sum = 0;
    for (var i = 0; i < v.length; i++) sum += Math.pow((v[i] - m) / s, 4);
    return sum / v.length - 3;
  }

  function covariance(x, y, sample) {
    var mx = mean(x);
    var my = mean(y);
    var s = 0;
    for (var i = 0; i < x.length; i++) s += (x[i] - mx) * (y[i] - my);
    return s / (sample ? x.length - 1 : x.length);
  }

  function correlation(x, y) {
    var sx = std(x);
    var sy = std(y);
    if (sx < EPS || sy < EPS) return 0;
    return covariance(x, y) / (sx * sy);
  }

  // 共變異數矩陣（列為樣本、欄為特徵）。
  function covarianceMatrix(X, sample) {
    var cols = transpose(X);
    var d = cols.length;
    var out = zeros2(d, d);
    for (var i = 0; i < d; i++) {
      for (var j = i; j < d; j++) {
        var c = covariance(cols[i], cols[j], sample);
        out[i][j] = c;
        out[j][i] = c;
      }
    }
    return out;
  }

  function correlationMatrix(X) {
    var cols = transpose(X);
    var d = cols.length;
    var out = zeros2(d, d);
    for (var i = 0; i < d; i++) {
      for (var j = 0; j < d; j++) {
        out[i][j] = i === j ? 1 : correlation(cols[i], cols[j]);
      }
    }
    return out;
  }

  // 每欄的敘述統計摘要（給 UI 表格用）。
  function describe(X, featureNames) {
    var cols = transpose(X);
    return cols.map(function (col, j) {
      var sorted = col.slice().sort(function (a, b) { return a - b; });
      return {
        name: featureNames ? featureNames[j] : '特徵 ' + j,
        count: col.length,
        mean: mean(col),
        std: std(col, true),
        min: sorted[0],
        q1: quantile(col, 0.25),
        median: median(col),
        q3: quantile(col, 0.75),
        max: sorted[sorted.length - 1],
        skewness: skewness(col),
        kurtosis: kurtosis(col)
      };
    });
  }

  function sigmoid(z) {
    if (z >= 0) return 1 / (1 + Math.exp(-z));
    var e = Math.exp(z);
    return e / (1 + e);
  }

  function softmax(scores) {
    var m = Math.max.apply(null, scores);
    var exps = scores.map(function (s) { return Math.exp(s - m); });
    var sum = 0;
    for (var i = 0; i < exps.length; i++) sum += exps[i];
    return exps.map(function (e) { return e / sum; });
  }

  function logSumExp(scores) {
    var m = Math.max.apply(null, scores);
    var s = 0;
    for (var i = 0; i < scores.length; i++) s += Math.exp(scores[i] - m);
    return m + Math.log(s);
  }

  function uniqueLabels(y) {
    var seen = {};
    var out = [];
    for (var i = 0; i < y.length; i++) {
      var k = typeof y[i] + ':' + y[i];
      if (!seen[k]) {
        seen[k] = true;
        out.push(y[i]);
      }
    }
    out.sort(function (a, b) {
      if (typeof a === 'number' && typeof b === 'number') return a - b;
      return String(a) < String(b) ? -1 : 1;
    });
    return out;
  }

  function labelCounts(y) {
    var counts = {};
    for (var i = 0; i < y.length; i++) {
      var k = String(y[i]);
      counts[k] = (counts[k] || 0) + 1;
    }
    return counts;
  }

  // 輸入驗證：X 必須是二維數值陣列，y 長度須與 X 相同。
  function validateXY(X, y) {
    if (!Array.isArray(X) || !X.length) throw new Error('X 必須是非空的二維陣列');
    if (!Array.isArray(X[0])) throw new Error('X 的每一列必須是陣列（樣本 × 特徵）');
    var d = X[0].length;
    for (var i = 0; i < X.length; i++) {
      if (X[i].length !== d) throw new Error('X 第 ' + i + ' 列特徵數不一致');
    }
    if (y !== undefined && y !== null && y.length !== X.length) {
      throw new Error('y 長度（' + y.length + '）與 X 樣本數（' + X.length + '）不一致');
    }
    return { n: X.length, d: d };
  }

  function column(X, j) {
    var out = new Array(X.length);
    for (var i = 0; i < X.length; i++) out[i] = X[i][j];
    return out;
  }

  function argmax(v) {
    var best = 0;
    for (var i = 1; i < v.length; i++) if (v[i] > v[best]) best = i;
    return best;
  }

  function argmin(v) {
    var best = 0;
    for (var i = 1; i < v.length; i++) if (v[i] < v[best]) best = i;
    return best;
  }

  /* ==========================================================
     五、資料切分與交叉驗證索引
     ========================================================== */

  function shuffleData(X, y, seed) {
    var rng = createRng(seed === undefined ? 42 : seed);
    var idx = rng.permutation(X.length);
    return {
      X: idx.map(function (i) { return X[i].slice(); }),
      y: y ? idx.map(function (i) { return y[i]; }) : null,
      indices: idx
    };
  }

  // 訓練/測試切分；stratify=true 時各類別比例在兩邊保持一致。
  function trainTestSplit(X, y, opts) {
    opts = opts || {};
    validateXY(X, y);
    var testSize = opts.testSize === undefined ? 0.25 : opts.testSize;
    var rng = createRng(opts.seed === undefined ? 42 : opts.seed);
    var n = X.length;
    var nTest = testSize < 1 ? Math.round(n * testSize) : Math.floor(testSize);
    nTest = Math.max(1, Math.min(n - 1, nTest));
    var testIdx = [];
    var trainIdx = [];
    if (opts.stratify && y) {
      var classes = uniqueLabels(y);
      var byClass = {};
      classes.forEach(function (c) { byClass[String(c)] = []; });
      y.forEach(function (label, i) { byClass[String(label)].push(i); });
      classes.forEach(function (c) {
        var members = rng.shuffle(byClass[String(c)].slice());
        var k = Math.round(members.length * (nTest / n));
        k = Math.max(members.length > 1 ? 1 : 0, Math.min(members.length - 1, k));
        members.forEach(function (idx, pos) {
          if (pos < k) testIdx.push(idx);
          else trainIdx.push(idx);
        });
      });
    } else {
      var perm = opts.shuffle === false ? range(n) : rng.permutation(n);
      testIdx = perm.slice(0, nTest);
      trainIdx = perm.slice(nTest);
    }
    function pick(idx) {
      return idx.map(function (i) { return X[i].slice(); });
    }
    function pickY(idx) {
      return y ? idx.map(function (i) { return y[i]; }) : null;
    }
    return {
      XTrain: pick(trainIdx),
      XTest: pick(testIdx),
      yTrain: pickY(trainIdx),
      yTest: pickY(testIdx),
      trainIndices: trainIdx,
      testIndices: testIdx
    };
  }

  // K 折交叉驗證索引產生器，回傳 [{train:[...], test:[...]}, ...]。
  function kFold(n, opts) {
    opts = opts || {};
    var k = opts.k || opts.nSplits || 5;
    if (k < 2) throw new Error('k 必須至少為 2');
    if (k > n) throw new Error('k 不能大於樣本數');
    var rng = createRng(opts.seed === undefined ? 42 : opts.seed);
    var idx = opts.shuffle === false ? range(n) : rng.permutation(n);
    var folds = [];
    var base = Math.floor(n / k);
    var extra = n % k;
    var start = 0;
    for (var f = 0; f < k; f++) {
      var size = base + (f < extra ? 1 : 0);
      var test = idx.slice(start, start + size);
      var train = idx.slice(0, start).concat(idx.slice(start + size));
      folds.push({ train: train, test: test });
      start += size;
    }
    return folds;
  }

  // 分層 K 折：每一折的類別比例接近整體。
  function stratifiedKFold(y, opts) {
    opts = opts || {};
    var k = opts.k || opts.nSplits || 5;
    var rng = createRng(opts.seed === undefined ? 42 : opts.seed);
    var classes = uniqueLabels(y);
    var buckets = [];
    var f;
    for (f = 0; f < k; f++) buckets.push([]);
    classes.forEach(function (c) {
      var members = [];
      y.forEach(function (label, i) { if (label === c) members.push(i); });
      rng.shuffle(members);
      members.forEach(function (idx, pos) {
        buckets[pos % k].push(idx);
      });
    });
    var folds = [];
    for (f = 0; f < k; f++) {
      var test = buckets[f].slice();
      var train = [];
      for (var g = 0; g < k; g++) {
        if (g !== f) train = train.concat(buckets[g]);
      }
      folds.push({ train: train, test: test });
    }
    return folds;
  }

  // 留一法交叉驗證索引（樣本少時用）。
  function leaveOneOut(n) {
    var folds = [];
    for (var i = 0; i < n; i++) {
      var train = range(n);
      train.splice(i, 1);
      folds.push({ train: train, test: [i] });
    }
    return folds;
  }

  /* ==========================================================
     六、前處理：縮放、編碼、補值、多項式特徵
     每個 transformer 皆提供 fit / transform / fitTransform，
     部分提供 inverseTransform。
     ========================================================== */

  function StandardScaler() {
    this.mean_ = null;
    this.scale_ = null;
    this.nFeatures_ = 0;
  }
  StandardScaler.prototype.fit = function (X) {
    var shape = validateXY(X);
    this.nFeatures_ = shape.d;
    this.mean_ = [];
    this.scale_ = [];
    for (var j = 0; j < shape.d; j++) {
      var col = column(X, j);
      this.mean_.push(mean(col));
      var s = std(col);
      this.scale_.push(s < EPS ? 1 : s);
    }
    return this;
  };
  StandardScaler.prototype.transform = function (X) {
    var self = this;
    return X.map(function (row) {
      return row.map(function (v, j) { return (v - self.mean_[j]) / self.scale_[j]; });
    });
  };
  StandardScaler.prototype.fitTransform = function (X) {
    return this.fit(X).transform(X);
  };
  StandardScaler.prototype.inverseTransform = function (X) {
    var self = this;
    return X.map(function (row) {
      return row.map(function (v, j) { return v * self.scale_[j] + self.mean_[j]; });
    });
  };
  StandardScaler.prototype.clone = function () { return new StandardScaler(); };

  function MinMaxScaler(opts) {
    opts = opts || {};
    this.featureRange = opts.featureRange || [0, 1];
    this.dataMin_ = null;
    this.dataMax_ = null;
    this._opts = deepCopyOpts(opts);
  }
  MinMaxScaler.prototype.fit = function (X) {
    var shape = validateXY(X);
    this.dataMin_ = [];
    this.dataMax_ = [];
    for (var j = 0; j < shape.d; j++) {
      var col = column(X, j);
      this.dataMin_.push(Math.min.apply(null, col));
      this.dataMax_.push(Math.max.apply(null, col));
    }
    return this;
  };
  MinMaxScaler.prototype.transform = function (X) {
    var lo = this.featureRange[0];
    var span = this.featureRange[1] - lo;
    var self = this;
    return X.map(function (row) {
      return row.map(function (v, j) {
        var rangeJ = self.dataMax_[j] - self.dataMin_[j];
        if (rangeJ < EPS) return lo;
        return lo + (v - self.dataMin_[j]) / rangeJ * span;
      });
    });
  };
  MinMaxScaler.prototype.fitTransform = function (X) {
    return this.fit(X).transform(X);
  };
  MinMaxScaler.prototype.inverseTransform = function (X) {
    var lo = this.featureRange[0];
    var span = this.featureRange[1] - lo;
    var self = this;
    return X.map(function (row) {
      return row.map(function (v, j) {
        var rangeJ = self.dataMax_[j] - self.dataMin_[j];
        return self.dataMin_[j] + (v - lo) / span * rangeJ;
      });
    });
  };
  MinMaxScaler.prototype.clone = function () {
    return new MinMaxScaler(deepCopyOpts(this._opts));
  };

  // RobustScaler：以中位數與四分位距縮放，對離群值不敏感。
  function RobustScaler() {
    this.center_ = null;
    this.scale_ = null;
  }
  RobustScaler.prototype.fit = function (X) {
    var shape = validateXY(X);
    this.center_ = [];
    this.scale_ = [];
    for (var j = 0; j < shape.d; j++) {
      var col = column(X, j);
      this.center_.push(median(col));
      var iqr = quantile(col, 0.75) - quantile(col, 0.25);
      this.scale_.push(iqr < EPS ? 1 : iqr);
    }
    return this;
  };
  RobustScaler.prototype.transform = function (X) {
    var self = this;
    return X.map(function (row) {
      return row.map(function (v, j) { return (v - self.center_[j]) / self.scale_[j]; });
    });
  };
  RobustScaler.prototype.fitTransform = function (X) {
    return this.fit(X).transform(X);
  };
  RobustScaler.prototype.inverseTransform = function (X) {
    var self = this;
    return X.map(function (row) {
      return row.map(function (v, j) { return v * self.scale_[j] + self.center_[j]; });
    });
  };
  RobustScaler.prototype.clone = function () { return new RobustScaler(); };

  function MaxAbsScaler() {
    this.maxAbs_ = null;
  }
  MaxAbsScaler.prototype.fit = function (X) {
    var shape = validateXY(X);
    this.maxAbs_ = [];
    for (var j = 0; j < shape.d; j++) {
      var col = column(X, j);
      var m = 0;
      for (var i = 0; i < col.length; i++) m = Math.max(m, Math.abs(col[i]));
      this.maxAbs_.push(m < EPS ? 1 : m);
    }
    return this;
  };
  MaxAbsScaler.prototype.transform = function (X) {
    var self = this;
    return X.map(function (row) {
      return row.map(function (v, j) { return v / self.maxAbs_[j]; });
    });
  };
  MaxAbsScaler.prototype.fitTransform = function (X) {
    return this.fit(X).transform(X);
  };
  MaxAbsScaler.prototype.clone = function () { return new MaxAbsScaler(); };

  // Normalizer：每一列（樣本）正規化為單位長度。
  function Normalizer(opts) {
    opts = opts || {};
    this.normType = opts.norm || 'l2';
    this._opts = deepCopyOpts(opts);
  }
  Normalizer.prototype.fit = function () { return this; };
  Normalizer.prototype.transform = function (X) {
    var type = this.normType;
    return X.map(function (row) {
      var n = type === 'l1' ? norm1(row) : type === 'max'
        ? Math.max.apply(null, row.map(Math.abs)) : norm(row);
      if (n < EPS) return row.slice();
      return row.map(function (v) { return v / n; });
    });
  };
  Normalizer.prototype.fitTransform = function (X) { return this.transform(X); };
  Normalizer.prototype.clone = function () {
    return new Normalizer(deepCopyOpts(this._opts));
  };

  // 標籤編碼：任意標籤 <-> 0..C-1 整數。
  function LabelEncoder() {
    this.classes_ = [];
    this._index = {};
  }
  LabelEncoder.prototype.fit = function (y) {
    this.classes_ = uniqueLabels(y);
    this._index = {};
    var self = this;
    this.classes_.forEach(function (c, i) { self._index[String(c)] = i; });
    return this;
  };
  LabelEncoder.prototype.transform = function (y) {
    var self = this;
    return y.map(function (label) {
      var idx = self._index[String(label)];
      if (idx === undefined) throw new Error('未見過的標籤：' + label);
      return idx;
    });
  };
  LabelEncoder.prototype.fitTransform = function (y) {
    return this.fit(y).transform(y);
  };
  LabelEncoder.prototype.inverseTransform = function (idxs) {
    var self = this;
    return idxs.map(function (i) { return self.classes_[i]; });
  };
  LabelEncoder.prototype.clone = function () { return new LabelEncoder(); };

  // One-hot 編碼：每一欄的類別展開為 0/1 欄位。
  function OneHotEncoder(opts) {
    opts = opts || {};
    this.dropFirst = !!opts.dropFirst;
    this.categories_ = null;
    this._opts = deepCopyOpts(opts);
  }
  OneHotEncoder.prototype.fit = function (X) {
    var shape = validateXY(X);
    this.categories_ = [];
    for (var j = 0; j < shape.d; j++) {
      this.categories_.push(uniqueLabels(column(X, j)));
    }
    return this;
  };
  OneHotEncoder.prototype.transform = function (X) {
    var self = this;
    return X.map(function (row) {
      var out = [];
      row.forEach(function (v, j) {
        var cats = self.categories_[j];
        var start = self.dropFirst ? 1 : 0;
        for (var c = start; c < cats.length; c++) {
          out.push(v === cats[c] ? 1 : 0);
        }
      });
      return out;
    });
  };
  OneHotEncoder.prototype.fitTransform = function (X) {
    return this.fit(X).transform(X);
  };
  OneHotEncoder.prototype.getFeatureNames = function (prefixes) {
    var names = [];
    var self = this;
    this.categories_.forEach(function (cats, j) {
      var prefix = prefixes ? prefixes[j] : 'x' + j;
      var start = self.dropFirst ? 1 : 0;
      for (var c = start; c < cats.length; c++) names.push(prefix + '=' + cats[c]);
    });
    return names;
  };
  OneHotEncoder.prototype.clone = function () {
    return new OneHotEncoder(deepCopyOpts(this._opts));
  };

  function oneHotEncode(y, nClasses) {
    var classes = uniqueLabels(y);
    var C = nClasses || classes.length;
    var index = {};
    classes.forEach(function (c, i) { index[String(c)] = i; });
    return y.map(function (label) {
      var row = zeros(C);
      row[index[String(label)]] = 1;
      return row;
    });
  }

  // 缺失值補值：strategy = mean / median / mode / constant。
  // 缺失值以 NaN、null、undefined 表示。
  function SimpleImputer(opts) {
    opts = opts || {};
    this.strategy = opts.strategy || 'mean';
    this.fillValue = opts.fillValue === undefined ? 0 : opts.fillValue;
    this.statistics_ = null;
    this._opts = deepCopyOpts(opts);
  }
  function isMissing(v) {
    return v === null || v === undefined || (typeof v === 'number' && isNaN(v));
  }
  SimpleImputer.prototype.fit = function (X) {
    var shape = validateXY(X);
    this.statistics_ = [];
    for (var j = 0; j < shape.d; j++) {
      var present = column(X, j).filter(function (v) { return !isMissing(v); });
      var stat;
      if (!present.length) stat = this.fillValue;
      else if (this.strategy === 'median') stat = median(present);
      else if (this.strategy === 'mode') stat = mode(present);
      else if (this.strategy === 'constant') stat = this.fillValue;
      else stat = mean(present);
      this.statistics_.push(stat);
    }
    return this;
  };
  SimpleImputer.prototype.transform = function (X) {
    var self = this;
    return X.map(function (row) {
      return row.map(function (v, j) {
        return isMissing(v) ? self.statistics_[j] : v;
      });
    });
  };
  SimpleImputer.prototype.fitTransform = function (X) {
    return this.fit(X).transform(X);
  };
  SimpleImputer.prototype.clone = function () {
    return new SimpleImputer(deepCopyOpts(this._opts));
  };

  function impute(X, strategy) {
    return new SimpleImputer({ strategy: strategy || 'mean' }).fitTransform(X);
  }

  // 多項式特徵展開：degree=2 時 [a,b] -> [1,a,b,a^2,ab,b^2]。
  function PolynomialFeatures(opts) {
    opts = opts || {};
    this.degree = opts.degree === undefined ? 2 : opts.degree;
    this.includeBias = opts.includeBias !== false;
    this.interactionOnly = !!opts.interactionOnly;
    this.nFeaturesIn_ = 0;
    this._powers = null;
    this._opts = deepCopyOpts(opts);
  }
  PolynomialFeatures.prototype.fit = function (X) {
    var shape = validateXY(X);
    this.nFeaturesIn_ = shape.d;
    this._powers = [];
    var self = this;
    function gen(start, remaining, current) {
      if (remaining === 0) {
        self._powers.push(current.slice());
        return;
      }
      for (var j = start; j < shape.d; j++) {
        if (self.interactionOnly && current.indexOf(j) >= 0) continue;
        current.push(j);
        gen(self.interactionOnly ? j + 1 : j, remaining - 1, current);
        current.pop();
      }
    }
    var from = this.includeBias ? 0 : 1;
    for (var deg = from; deg <= this.degree; deg++) gen(0, deg, []);
    return this;
  };
  PolynomialFeatures.prototype.transform = function (X) {
    var powers = this._powers;
    return X.map(function (row) {
      return powers.map(function (combo) {
        var v = 1;
        for (var i = 0; i < combo.length; i++) v *= row[combo[i]];
        return v;
      });
    });
  };
  PolynomialFeatures.prototype.fitTransform = function (X) {
    return this.fit(X).transform(X);
  };
  PolynomialFeatures.prototype.getFeatureNames = function (names) {
    var base = names || range(this.nFeaturesIn_).map(function (j) { return 'x' + j; });
    return this._powers.map(function (combo) {
      if (!combo.length) return '1';
      var counts = {};
      combo.forEach(function (j) { counts[j] = (counts[j] || 0) + 1; });
      return Object.keys(counts).map(function (j) {
        return counts[j] > 1 ? base[j] + '^' + counts[j] : base[j];
      }).join('*');
    });
  };
  PolynomialFeatures.prototype.clone = function () {
    return new PolynomialFeatures(deepCopyOpts(this._opts));
  };

  // 分箱離散化：等寬或等頻（分位數）切成 ordinal 編碼。
  function KBinsDiscretizer(opts) {
    opts = opts || {};
    this.nBins = opts.nBins || 5;
    this.strategy = opts.strategy || 'quantile';
    this.binEdges_ = null;
    this._opts = deepCopyOpts(opts);
  }
  KBinsDiscretizer.prototype.fit = function (X) {
    var shape = validateXY(X);
    this.binEdges_ = [];
    for (var j = 0; j < shape.d; j++) {
      var col = column(X, j);
      var edges = [];
      var b;
      if (this.strategy === 'uniform') {
        var lo = Math.min.apply(null, col);
        var hi = Math.max.apply(null, col);
        for (b = 1; b < this.nBins; b++) edges.push(lo + (hi - lo) * b / this.nBins);
      } else {
        for (b = 1; b < this.nBins; b++) edges.push(quantile(col, b / this.nBins));
      }
      this.binEdges_.push(edges);
    }
    return this;
  };
  KBinsDiscretizer.prototype.transform = function (X) {
    var self = this;
    return X.map(function (row) {
      return row.map(function (v, j) {
        var edges = self.binEdges_[j];
        var bin = 0;
        while (bin < edges.length && v > edges[bin]) bin++;
        return bin;
      });
    });
  };
  KBinsDiscretizer.prototype.fitTransform = function (X) {
    return this.fit(X).transform(X);
  };
  KBinsDiscretizer.prototype.clone = function () {
    return new KBinsDiscretizer(deepCopyOpts(this._opts));
  };

  // 移除低變異特徵。
  function VarianceThreshold(opts) {
    opts = opts || {};
    this.threshold = opts.threshold || 0;
    this.variances_ = null;
    this.support_ = null;
    this._opts = deepCopyOpts(opts);
  }
  VarianceThreshold.prototype.fit = function (X) {
    var shape = validateXY(X);
    this.variances_ = [];
    this.support_ = [];
    for (var j = 0; j < shape.d; j++) {
      var v = variance(column(X, j));
      this.variances_.push(v);
      this.support_.push(v > this.threshold);
    }
    return this;
  };
  VarianceThreshold.prototype.transform = function (X) {
    var support = this.support_;
    return X.map(function (row) {
      return row.filter(function (_, j) { return support[j]; });
    });
  };
  VarianceThreshold.prototype.fitTransform = function (X) {
    return this.fit(X).transform(X);
  };
  VarianceThreshold.prototype.clone = function () {
    return new VarianceThreshold(deepCopyOpts(this._opts));
  };

  // 以與 y 的絕對相關係數挑選前 k 個特徵（迴歸導向）。
  function selectKBestCorrelation(X, y, k) {
    var shape = validateXY(X, y);
    var scores = [];
    for (var j = 0; j < shape.d; j++) {
      scores.push(Math.abs(correlation(column(X, j), y)));
    }
    var order = range(shape.d).sort(function (a, b) { return scores[b] - scores[a]; });
    var selected = order.slice(0, k).sort(function (a, b) { return a - b; });
    return {
      indices: selected,
      scores: scores,
      X: X.map(function (row) {
        return selected.map(function (j) { return row[j]; });
      })
    };
  }

  // ANOVA F 值特徵分數（分類導向）：組間變異 / 組內變異。
  function fClassifScores(X, y) {
    var shape = validateXY(X, y);
    var classes = uniqueLabels(y);
    var scores = [];
    for (var j = 0; j < shape.d; j++) {
      var col = column(X, j);
      var overall = mean(col);
      var between = 0;
      var within = 0;
      classes.forEach(function (c) {
        var members = [];
        y.forEach(function (label, i) { if (label === c) members.push(col[i]); });
        var m = mean(members);
        between += members.length * (m - overall) * (m - overall);
        members.forEach(function (v) { within += (v - m) * (v - m); });
      });
      var dfB = classes.length - 1;
      var dfW = shape.n - classes.length;
      scores.push(within < EPS ? 0 : (between / dfB) / (within / Math.max(1, dfW)));
    }
    return scores;
  }

  /* ==========================================================
     七、資料集產生器（皆可指定 seed 重現）
     回傳格式統一為 {X, y, featureNames, targetNames, ...}
     ========================================================== */

  function makeBlobs(opts) {
    opts = opts || {};
    var n = opts.nSamples || 300;
    var centersOpt = opts.centers === undefined ? 3 : opts.centers;
    var d = opts.nFeatures || 2;
    var clusterStd = opts.clusterStd === undefined ? 1.0 : opts.clusterStd;
    var rng = createRng(opts.seed === undefined ? 42 : opts.seed);
    var centers;
    var i, j;
    if (Array.isArray(centersOpt)) {
      centers = centersOpt.map(function (c) { return c.slice(); });
      d = centers[0].length;
    } else {
      centers = [];
      var box = opts.centerBox || [-10, 10];
      for (i = 0; i < centersOpt; i++) {
        var c = [];
        for (j = 0; j < d; j++) c.push(rng.uniform(box[0], box[1]));
        centers.push(c);
      }
    }
    var stds = Array.isArray(clusterStd)
      ? clusterStd
      : centers.map(function () { return clusterStd; });
    var X = [];
    var y = [];
    for (i = 0; i < n; i++) {
      var label = i % centers.length;
      var row = [];
      for (j = 0; j < d; j++) {
        row.push(centers[label][j] + rng.gaussian(0, stds[label]));
      }
      X.push(row);
      y.push(label);
    }
    var shuffled = shuffleData(X, y, (opts.seed || 42) + 1);
    return {
      X: shuffled.X,
      y: shuffled.y,
      centers: centers,
      featureNames: range(d).map(function (j) { return '特徵 ' + j; }),
      targetNames: centers.map(function (_, c) { return '群 ' + c; })
    };
  }

  // 雙月形：兩個交錯半圓，線性模型無法分開，樹/核方法可以。
  function makeMoons(opts) {
    opts = opts || {};
    var n = opts.nSamples || 300;
    var noise = opts.noise === undefined ? 0.1 : opts.noise;
    var rng = createRng(opts.seed === undefined ? 42 : opts.seed);
    var nOuter = Math.floor(n / 2);
    var nInner = n - nOuter;
    var X = [];
    var y = [];
    var i;
    for (i = 0; i < nOuter; i++) {
      var t1 = PI * i / Math.max(1, nOuter - 1);
      X.push([Math.cos(t1), Math.sin(t1)]);
      y.push(0);
    }
    for (i = 0; i < nInner; i++) {
      var t2 = PI * i / Math.max(1, nInner - 1);
      X.push([1 - Math.cos(t2), 1 - Math.sin(t2) - 0.5]);
      y.push(1);
    }
    if (noise > 0) {
      X = X.map(function (row) {
        return [row[0] + rng.gaussian(0, noise), row[1] + rng.gaussian(0, noise)];
      });
    }
    var shuffled = shuffleData(X, y, (opts.seed || 42) + 2);
    return {
      X: shuffled.X, y: shuffled.y,
      featureNames: ['x', 'y'], targetNames: ['上月', '下月']
    };
  }

  // 同心圓：外圈與內圈兩類。
  function makeCircles(opts) {
    opts = opts || {};
    var n = opts.nSamples || 300;
    var noise = opts.noise === undefined ? 0.05 : opts.noise;
    var factor = opts.factor === undefined ? 0.5 : opts.factor;
    var rng = createRng(opts.seed === undefined ? 42 : opts.seed);
    var nOuter = Math.floor(n / 2);
    var nInner = n - nOuter;
    var X = [];
    var y = [];
    var i;
    for (i = 0; i < nOuter; i++) {
      var t1 = 2 * PI * i / nOuter;
      X.push([Math.cos(t1), Math.sin(t1)]);
      y.push(0);
    }
    for (i = 0; i < nInner; i++) {
      var t2 = 2 * PI * i / nInner;
      X.push([factor * Math.cos(t2), factor * Math.sin(t2)]);
      y.push(1);
    }
    if (noise > 0) {
      X = X.map(function (row) {
        return [row[0] + rng.gaussian(0, noise), row[1] + rng.gaussian(0, noise)];
      });
    }
    var shuffled = shuffleData(X, y, (opts.seed || 42) + 3);
    return {
      X: shuffled.X, y: shuffled.y,
      featureNames: ['x', 'y'], targetNames: ['外圈', '內圈']
    };
  }

  // 雙螺旋：更難的非線性分類示範。
  function makeSpirals(opts) {
    opts = opts || {};
    var n = opts.nSamples || 300;
    var noise = opts.noise === undefined ? 0.08 : opts.noise;
    var turns = opts.turns || 1.5;
    var rng = createRng(opts.seed === undefined ? 42 : opts.seed);
    var X = [];
    var y = [];
    var per = Math.floor(n / 2);
    for (var c = 0; c < 2; c++) {
      for (var i = 0; i < per; i++) {
        var t = i / per * turns * 2 * PI;
        var r = 0.15 + 0.85 * i / per;
        var phase = c * PI;
        X.push([
          r * Math.cos(t + phase) + rng.gaussian(0, noise),
          r * Math.sin(t + phase) + rng.gaussian(0, noise)
        ]);
        y.push(c);
      }
    }
    var shuffled = shuffleData(X, y, (opts.seed || 42) + 4);
    return {
      X: shuffled.X, y: shuffled.y,
      featureNames: ['x', 'y'], targetNames: ['螺旋 A', '螺旋 B']
    };
  }

  // 通用分類資料：informative 個資訊特徵（類別中心高斯）、
  // redundant 為資訊特徵線性組合、其餘為純噪聲；可翻轉標籤。
  function makeClassification(opts) {
    opts = opts || {};
    var n = opts.nSamples || 500;
    var d = opts.nFeatures || 10;
    var nInformative = opts.nInformative === undefined ? Math.min(d, 5) : opts.nInformative;
    var nRedundant = opts.nRedundant === undefined ? Math.min(d - nInformative, 2) : opts.nRedundant;
    var nClasses = opts.nClasses || 2;
    var flipY = opts.flipY === undefined ? 0.01 : opts.flipY;
    var classSep = opts.classSep === undefined ? 1.0 : opts.classSep;
    var rng = createRng(opts.seed === undefined ? 42 : opts.seed);
    var centers = [];
    var c, i, j;
    for (c = 0; c < nClasses; c++) {
      var center = [];
      for (j = 0; j < nInformative; j++) {
        center.push(rng.uniform(-classSep, classSep) * 2);
      }
      centers.push(center);
    }
    // 冗餘特徵的隨機線性組合權重。
    var redundantWeights = [];
    for (i = 0; i < nRedundant; i++) {
      var w = [];
      for (j = 0; j < nInformative; j++) w.push(rng.uniform(-1, 1));
      redundantWeights.push(w);
    }
    var X = [];
    var y = [];
    for (i = 0; i < n; i++) {
      var label = i % nClasses;
      var informative = [];
      for (j = 0; j < nInformative; j++) {
        informative.push(centers[label][j] + rng.gaussian());
      }
      var row = informative.slice();
      for (var r = 0; r < nRedundant; r++) row.push(dot(informative, redundantWeights[r]));
      while (row.length < d) row.push(rng.gaussian());
      if (rng.next() < flipY) label = rng.int(nClasses);
      X.push(row);
      y.push(label);
    }
    var shuffled = shuffleData(X, y, (opts.seed || 42) + 5);
    return {
      X: shuffled.X, y: shuffled.y,
      featureNames: range(d).map(function (j) { return '特徵 ' + j; }),
      targetNames: range(nClasses).map(function (c2) { return '類別 ' + c2; })
    };
  }

  // 線性迴歸資料：y = Xw + bias + 高斯噪聲，可指定真實係數。
  function makeRegression(opts) {
    opts = opts || {};
    var n = opts.nSamples || 300;
    var d = opts.nFeatures || 5;
    var noise = opts.noise === undefined ? 1.0 : opts.noise;
    var bias = opts.bias === undefined ? 0 : opts.bias;
    var rng = createRng(opts.seed === undefined ? 42 : opts.seed);
    var coef = opts.coef
      ? opts.coef.slice()
      : range(d).map(function () { return rng.uniform(-10, 10); });
    var X = [];
    var y = [];
    for (var i = 0; i < n; i++) {
      var row = [];
      for (var j = 0; j < d; j++) row.push(rng.gaussian());
      X.push(row);
      y.push(dot(row, coef) + bias + rng.gaussian(0, noise));
    }
    return {
      X: X, y: y, coef: coef, bias: bias,
      featureNames: range(d).map(function (j) { return '特徵 ' + j; })
    };
  }

  // 多項式迴歸資料：y = a + b x + c x^2 + ... + 噪聲。
  function makePolynomial(opts) {
    opts = opts || {};
    var n = opts.nSamples || 200;
    var degree = opts.degree || 3;
    var noise = opts.noise === undefined ? 0.5 : opts.noise;
    var rng = createRng(opts.seed === undefined ? 42 : opts.seed);
    var coef = opts.coef || range(degree + 1).map(function (_, k) {
      return (k % 2 ? -1 : 1) * (degree - k + 1) * 0.5;
    });
    var X = [];
    var y = [];
    for (var i = 0; i < n; i++) {
      var x = rng.uniform(-3, 3);
      var val = 0;
      for (var k = 0; k <= degree; k++) val += coef[k] * Math.pow(x, k);
      X.push([x]);
      y.push(val + rng.gaussian(0, noise));
    }
    return { X: X, y: y, coef: coef, featureNames: ['x'] };
  }

  function makeSine(opts) {
    opts = opts || {};
    var n = opts.nSamples || 200;
    var noise = opts.noise === undefined ? 0.15 : opts.noise;
    var rng = createRng(opts.seed === undefined ? 42 : opts.seed);
    var X = [];
    var y = [];
    for (var i = 0; i < n; i++) {
      var x = rng.uniform(0, 4 * PI);
      X.push([x]);
      y.push(Math.sin(x) + 0.3 * Math.cos(2 * x) + rng.gaussian(0, noise));
    }
    return { X: X, y: y, featureNames: ['x'] };
  }

  // 鳶尾花「風格」合成資料：3 類 × 4 特徵，參數依真實資料的
  // 類別均值/標準差近似產生（示意，非真實量測值）。
  function makeIrisLike(opts) {
    opts = opts || {};
    var nPerClass = opts.nPerClass || 50;
    var rng = createRng(opts.seed === undefined ? 42 : opts.seed);
    var params = [
      { mean: [5.01, 3.43, 1.46, 0.25], std: [0.35, 0.38, 0.17, 0.11] },
      { mean: [5.94, 2.77, 4.26, 1.33], std: [0.52, 0.31, 0.47, 0.20] },
      { mean: [6.59, 2.97, 5.55, 2.03], std: [0.64, 0.32, 0.55, 0.27] }
    ];
    var X = [];
    var y = [];
    params.forEach(function (p, c) {
      for (var i = 0; i < nPerClass; i++) {
        X.push(p.mean.map(function (m, j) {
          return Math.max(0.1, m + rng.gaussian(0, p.std[j]));
        }));
        y.push(c);
      }
    });
    var shuffled = shuffleData(X, y, (opts.seed || 42) + 6);
    return {
      X: shuffled.X, y: shuffled.y,
      featureNames: ['花萼長', '花萼寬', '花瓣長', '花瓣寬'],
      targetNames: ['山鳶尾', '變色鳶尾', '維吉尼亞鳶尾'],
      synthetic: true
    };
  }

  // 葡萄酒「風格」合成資料：3 類 × 6 化學特徵（示意）。
  // 未滿十八歲禁止飲酒；此處僅為化學量測數值的教學模擬。
  function makeWineLike(opts) {
    opts = opts || {};
    var nPerClass = opts.nPerClass || 60;
    var rng = createRng(opts.seed === undefined ? 42 : opts.seed);
    var params = [
      { mean: [13.7, 2.0, 2.46, 17.0, 106.0, 2.8], std: [0.5, 0.35, 0.15, 2.0, 12.0, 0.25] },
      { mean: [12.3, 1.9, 2.24, 20.0, 520.0, 2.1], std: [0.5, 0.4, 0.15, 2.5, 90.0, 0.25] },
      { mean: [13.2, 3.3, 2.43, 21.5, 630.0, 1.7], std: [0.6, 0.5, 0.18, 2.5, 110.0, 0.3] }
    ];
    var X = [];
    var y = [];
    params.forEach(function (p, c) {
      for (var i = 0; i < nPerClass; i++) {
        X.push(p.mean.map(function (m, j) {
          return Math.max(0.01, m + rng.gaussian(0, p.std[j]));
        }));
        y.push(c);
      }
    });
    var shuffled = shuffleData(X, y, (opts.seed || 42) + 7);
    return {
      X: shuffled.X, y: shuffled.y,
      featureNames: ['酒精', '蘋果酸', '灰分', '鎂', '脯胺酸', '色澤'],
      targetNames: ['品種 A', '品種 B', '品種 C'],
      synthetic: true
    };
  }

  // 餐廳小費「風格」合成資料（示意）：帳單、客人數、時段 -> 小費。
  function makeTipsLike(opts) {
    opts = opts || {};
    var n = opts.nSamples || 244;
    var rng = createRng(opts.seed === undefined ? 42 : opts.seed);
    var X = [];
    var y = [];
    for (var i = 0; i < n; i++) {
      var size = 1 + Math.floor(Math.pow(rng.next(), 1.6) * 6);
      var dinner = rng.next() < 0.72 ? 1 : 0;
      var bill = Math.max(3, size * rng.uniform(6, 14) + (dinner ? 6 : 0) + rng.gaussian(0, 4));
      var rate = 0.13 + (dinner ? 0.02 : 0) + rng.gaussian(0, 0.035);
      var tip = Math.max(0.5, bill * rate);
      X.push([bill, size, dinner]);
      y.push(tip);
    }
    return {
      X: X, y: y,
      featureNames: ['帳單金額', '客人數', '晚餐時段'],
      synthetic: true
    };
  }

  /* ----------------------------------------------------------
     經典鳶尾花資料集（Fisher, 1936）：150 筆真實量測值，
     每類 50 筆，欄位為花萼長/寬、花瓣長/寬（公分）。
     ---------------------------------------------------------- */
  var IRIS_SETOSA = [
    [5.1,3.5,1.4,0.2],[4.9,3.0,1.4,0.2],[4.7,3.2,1.3,0.2],[4.6,3.1,1.5,0.2],[5.0,3.6,1.4,0.2],
    [5.4,3.9,1.7,0.4],[4.6,3.4,1.4,0.3],[5.0,3.4,1.5,0.2],[4.4,2.9,1.4,0.2],[4.9,3.1,1.5,0.1],
    [5.4,3.7,1.5,0.2],[4.8,3.4,1.6,0.2],[4.8,3.0,1.4,0.1],[4.3,3.0,1.1,0.1],[5.8,4.0,1.2,0.2],
    [5.7,4.4,1.5,0.4],[5.4,3.9,1.3,0.4],[5.1,3.5,1.4,0.3],[5.7,3.8,1.7,0.3],[5.1,3.8,1.5,0.3],
    [5.4,3.4,1.7,0.2],[5.1,3.7,1.5,0.4],[4.6,3.6,1.0,0.2],[5.1,3.3,1.7,0.5],[4.8,3.4,1.9,0.2],
    [5.0,3.0,1.6,0.2],[5.0,3.4,1.6,0.4],[5.2,3.5,1.5,0.2],[5.2,3.4,1.4,0.2],[4.7,3.2,1.6,0.2],
    [4.8,3.1,1.6,0.2],[5.4,3.4,1.5,0.4],[5.2,4.1,1.5,0.1],[5.5,4.2,1.4,0.2],[4.9,3.1,1.5,0.1],
    [5.0,3.2,1.2,0.2],[5.5,3.5,1.3,0.2],[4.9,3.1,1.5,0.1],[4.4,3.0,1.3,0.2],[5.1,3.4,1.5,0.2],
    [5.0,3.5,1.3,0.3],[4.5,2.3,1.3,0.3],[4.4,3.2,1.3,0.2],[5.0,3.5,1.6,0.6],[5.1,3.8,1.9,0.4],
    [4.8,3.0,1.4,0.3],[5.1,3.8,1.6,0.2],[4.6,3.2,1.4,0.2],[5.3,3.7,1.5,0.2],[5.0,3.3,1.4,0.2]
  ];
  var IRIS_VERSICOLOR = [
    [7.0,3.2,4.7,1.4],[6.4,3.2,4.5,1.5],[6.9,3.1,4.9,1.5],[5.5,2.3,4.0,1.3],[6.5,2.8,4.6,1.5],
    [5.7,2.8,4.5,1.3],[6.3,3.3,4.7,1.6],[4.9,2.4,3.3,1.0],[6.6,2.9,4.6,1.3],[5.2,2.7,3.9,1.4],
    [5.0,2.0,3.5,1.0],[5.9,3.0,4.2,1.5],[6.0,2.2,4.0,1.0],[6.1,2.9,4.7,1.4],[5.6,2.9,3.6,1.3],
    [6.7,3.1,4.4,1.4],[5.6,3.0,4.5,1.5],[5.8,2.7,4.1,1.0],[6.2,2.2,4.5,1.5],[5.6,2.5,3.9,1.1],
    [5.9,3.2,4.8,1.8],[6.1,2.8,4.0,1.3],[6.3,2.5,4.9,1.5],[6.1,2.8,4.7,1.2],[6.4,2.9,4.3,1.3],
    [6.6,3.0,4.4,1.4],[6.8,2.8,4.8,1.4],[6.7,3.0,5.0,1.7],[6.0,2.9,4.5,1.5],[5.7,2.6,3.5,1.0],
    [5.5,2.4,3.8,1.1],[5.5,2.4,3.7,1.0],[5.8,2.7,3.9,1.2],[6.0,2.7,5.1,1.6],[5.4,3.0,4.5,1.5],
    [6.0,3.4,4.5,1.6],[6.7,3.1,4.7,1.5],[6.3,2.3,4.4,1.3],[5.6,3.0,4.1,1.3],[5.5,2.5,4.0,1.3],
    [5.5,2.6,4.4,1.2],[6.1,3.0,4.6,1.4],[5.8,2.6,4.0,1.2],[5.0,2.3,3.3,1.0],[5.6,2.7,4.2,1.3],
    [5.7,3.0,4.2,1.2],[5.7,2.9,4.2,1.3],[6.2,2.9,4.3,1.3],[5.1,2.5,3.0,1.1],[5.7,2.8,4.1,1.3]
  ];
  var IRIS_VIRGINICA = [
    [6.3,3.3,6.0,2.5],[5.8,2.7,5.1,1.9],[7.1,3.0,5.9,2.1],[6.3,2.9,5.6,1.8],[6.5,3.0,5.8,2.2],
    [7.6,3.0,6.6,2.1],[4.9,2.5,4.5,1.7],[7.3,2.9,6.3,1.8],[6.7,2.5,5.8,1.8],[7.2,3.6,6.1,2.5],
    [6.5,3.2,5.1,2.0],[6.4,2.7,5.3,1.9],[6.8,3.0,5.5,2.1],[5.7,2.5,5.0,2.0],[5.8,2.8,5.1,2.4],
    [6.4,3.2,5.3,2.3],[6.5,3.0,5.5,1.8],[7.7,3.8,6.7,2.2],[7.7,2.6,6.9,2.3],[6.0,2.2,5.0,1.5],
    [6.9,3.2,5.7,2.3],[5.6,2.8,4.9,2.0],[7.7,2.8,6.7,2.0],[6.3,2.7,4.9,1.8],[6.7,3.3,5.7,2.1],
    [7.2,3.2,6.0,1.8],[6.2,2.8,4.8,1.8],[6.1,3.0,4.9,1.8],[6.4,2.8,5.6,2.1],[7.2,3.0,5.8,1.6],
    [7.4,2.8,6.1,1.9],[7.9,3.8,6.4,2.0],[6.4,2.8,5.6,2.2],[6.3,2.8,5.1,1.5],[6.1,2.6,5.6,1.4],
    [7.7,3.0,6.1,2.3],[6.3,3.4,5.6,2.4],[6.4,3.1,5.5,1.8],[6.0,3.0,4.8,1.8],[6.9,3.1,5.4,2.1],
    [6.7,3.1,5.6,2.4],[6.9,3.1,5.1,2.3],[5.8,2.7,5.1,1.9],[6.8,3.2,5.9,2.3],[6.7,3.3,5.7,2.5],
    [6.7,3.0,5.2,2.3],[6.3,2.5,5.0,1.9],[6.5,3.0,5.2,2.0],[6.2,3.4,5.4,2.3],[5.9,3.0,5.1,1.8]
  ];

  function loadIris() {
    var X = [];
    var y = [];
    [IRIS_SETOSA, IRIS_VERSICOLOR, IRIS_VIRGINICA].forEach(function (rows, c) {
      rows.forEach(function (row) {
        X.push(row.slice());
        y.push(c);
      });
    });
    return {
      X: X, y: y,
      featureNames: ['花萼長 (cm)', '花萼寬 (cm)', '花瓣長 (cm)', '花瓣寬 (cm)'],
      targetNames: ['山鳶尾', '變色鳶尾', '維吉尼亞鳶尾'],
      description: 'Fisher 1936 經典鳶尾花資料集，150 筆、3 類、4 特徵。'
    };
  }

  /* ==========================================================
     八、評估指標
     ========================================================== */

  function accuracyScore(yTrue, yPred) {
    var correct = 0;
    for (var i = 0; i < yTrue.length; i++) if (yTrue[i] === yPred[i]) correct++;
    return yTrue.length ? correct / yTrue.length : 0;
  }

  function confusionMatrix(yTrue, yPred, labels) {
    var classes = labels || uniqueLabels(yTrue.concat(yPred));
    var index = {};
    classes.forEach(function (c, i) { index[String(c)] = i; });
    var matrix = zeros2(classes.length, classes.length);
    for (var i = 0; i < yTrue.length; i++) {
      matrix[index[String(yTrue[i])]][index[String(yPred[i])]]++;
    }
    return { matrix: matrix, labels: classes };
  }

  // 每類別的 precision / recall / F1 / support。
  function perClassMetrics(yTrue, yPred, labels) {
    var cm = confusionMatrix(yTrue, yPred, labels);
    var matrix = cm.matrix;
    return cm.labels.map(function (label, c) {
      var tp = matrix[c][c];
      var fp = 0;
      var fn = 0;
      var support = 0;
      for (var i = 0; i < matrix.length; i++) {
        support += matrix[c][i];
        if (i !== c) {
          fp += matrix[i][c];
          fn += matrix[c][i];
        }
      }
      var precision = tp + fp > 0 ? tp / (tp + fp) : 0;
      var recall = tp + fn > 0 ? tp / (tp + fn) : 0;
      var f1 = precision + recall > 0
        ? 2 * precision * recall / (precision + recall) : 0;
      return {
        label: label, tp: tp, fp: fp, fn: fn, support: support,
        precision: precision, recall: recall, f1: f1
      };
    });
  }

  function averageMetric(perClass, key, average) {
    if (average === 'micro') return null; // 由呼叫端以總量計算
    if (average === 'weighted') {
      var totalSupport = 0;
      var weighted = 0;
      perClass.forEach(function (m) {
        totalSupport += m.support;
        weighted += m[key] * m.support;
      });
      return totalSupport ? weighted / totalSupport : 0;
    }
    return mean(perClass.map(function (m) { return m[key]; }));
  }

  function precisionScore(yTrue, yPred, opts) {
    opts = opts || {};
    var per = perClassMetrics(yTrue, yPred, opts.labels);
    if ((opts.average || 'macro') === 'binary' || per.length === 2 && !opts.average) {
      var pos = opts.posLabel === undefined ? per[per.length - 1].label : opts.posLabel;
      var found = per.filter(function (m) { return m.label === pos; })[0];
      return found ? found.precision : 0;
    }
    if (opts.average === 'micro') return accuracyScore(yTrue, yPred);
    return averageMetric(per, 'precision', opts.average || 'macro');
  }

  function recallScore(yTrue, yPred, opts) {
    opts = opts || {};
    var per = perClassMetrics(yTrue, yPred, opts.labels);
    if ((opts.average || 'macro') === 'binary' || per.length === 2 && !opts.average) {
      var pos = opts.posLabel === undefined ? per[per.length - 1].label : opts.posLabel;
      var found = per.filter(function (m) { return m.label === pos; })[0];
      return found ? found.recall : 0;
    }
    if (opts.average === 'micro') return accuracyScore(yTrue, yPred);
    return averageMetric(per, 'recall', opts.average || 'macro');
  }

  function f1Score(yTrue, yPred, opts) {
    opts = opts || {};
    var per = perClassMetrics(yTrue, yPred, opts.labels);
    if ((opts.average || 'macro') === 'binary' || per.length === 2 && !opts.average) {
      var pos = opts.posLabel === undefined ? per[per.length - 1].label : opts.posLabel;
      var found = per.filter(function (m) { return m.label === pos; })[0];
      return found ? found.f1 : 0;
    }
    if (opts.average === 'micro') return accuracyScore(yTrue, yPred);
    return averageMetric(per, 'f1', opts.average || 'macro');
  }

  // 完整分類報告：每類指標 + macro/weighted 平均 + 整體準確率。
  function classificationReport(yTrue, yPred, opts) {
    opts = opts || {};
    var per = perClassMetrics(yTrue, yPred, opts.labels);
    if (opts.targetNames) {
      per.forEach(function (m, i) { m.name = opts.targetNames[i]; });
    }
    return {
      perClass: per,
      accuracy: accuracyScore(yTrue, yPred),
      macroAvg: {
        precision: averageMetric(per, 'precision', 'macro'),
        recall: averageMetric(per, 'recall', 'macro'),
        f1: averageMetric(per, 'f1', 'macro')
      },
      weightedAvg: {
        precision: averageMetric(per, 'precision', 'weighted'),
        recall: averageMetric(per, 'recall', 'weighted'),
        f1: averageMetric(per, 'f1', 'weighted')
      },
      confusion: confusionMatrix(yTrue, yPred, opts.labels)
    };
  }

  function formatClassificationReport(report) {
    function pad(s, w) {
      s = String(s);
      while (s.length < w) s = ' ' + s;
      return s;
    }
    function num(v) { return v.toFixed(3); }
    var lines = [];
    lines.push(pad('類別', 16) + pad('精確率', 10) + pad('召回率', 10) +
      pad('F1', 10) + pad('樣本數', 10));
    report.perClass.forEach(function (m) {
      lines.push(pad(m.name || m.label, 16) + pad(num(m.precision), 10) +
        pad(num(m.recall), 10) + pad(num(m.f1), 10) + pad(m.support, 10));
    });
    lines.push(pad('準確率', 16) + pad('', 20) + pad(num(report.accuracy), 10));
    lines.push(pad('macro 平均', 16) + pad(num(report.macroAvg.precision), 10) +
      pad(num(report.macroAvg.recall), 10) + pad(num(report.macroAvg.f1), 10));
    lines.push(pad('weighted 平均', 16) + pad(num(report.weightedAvg.precision), 10) +
      pad(num(report.weightedAvg.recall), 10) + pad(num(report.weightedAvg.f1), 10));
    return lines.join('\n');
  }

  // 對數損失：yProba 可為二元機率陣列或每列類別機率矩陣。
  function logLoss(yTrue, yProba, labels) {
    var classes = labels || uniqueLabels(yTrue);
    var eps = 1e-15;
    var total = 0;
    var i;
    if (!Array.isArray(yProba[0])) {
      var pos = classes[classes.length - 1];
      for (i = 0; i < yTrue.length; i++) {
        var p = Math.min(1 - eps, Math.max(eps, yProba[i]));
        total += yTrue[i] === pos ? -Math.log(p) : -Math.log(1 - p);
      }
    } else {
      var index = {};
      classes.forEach(function (c, k) { index[String(c)] = k; });
      for (i = 0; i < yTrue.length; i++) {
        var pk = Math.min(1 - eps, Math.max(eps, yProba[i][index[String(yTrue[i])]]));
        total += -Math.log(pk);
      }
    }
    return total / yTrue.length;
  }

  function brierScore(yTrue, yProba, posLabel) {
    var classes = uniqueLabels(yTrue);
    var pos = posLabel === undefined ? classes[classes.length - 1] : posLabel;
    var total = 0;
    for (var i = 0; i < yTrue.length; i++) {
      var actual = yTrue[i] === pos ? 1 : 0;
      var d = yProba[i] - actual;
      total += d * d;
    }
    return total / yTrue.length;
  }

  // ROC 曲線：依分數門檻由高至低掃描。
  function rocCurve(yTrue, yScore, posLabel) {
    var classes = uniqueLabels(yTrue);
    var pos = posLabel === undefined ? classes[classes.length - 1] : posLabel;
    var pairs = yTrue.map(function (label, i) {
      return { score: yScore[i], positive: label === pos };
    }).sort(function (a, b) { return b.score - a.score; });
    var totalPos = pairs.filter(function (p) { return p.positive; }).length;
    var totalNeg = pairs.length - totalPos;
    var fpr = [0];
    var tpr = [0];
    var thresholds = [Infinity];
    var tp = 0;
    var fp = 0;
    var i = 0;
    while (i < pairs.length) {
      var threshold = pairs[i].score;
      while (i < pairs.length && pairs[i].score === threshold) {
        if (pairs[i].positive) tp++;
        else fp++;
        i++;
      }
      fpr.push(totalNeg ? fp / totalNeg : 0);
      tpr.push(totalPos ? tp / totalPos : 0);
      thresholds.push(threshold);
    }
    return { fpr: fpr, tpr: tpr, thresholds: thresholds };
  }

  // AUC：梯形積分；等價於隨機正例分數高於負例的機率。
  function rocAucScore(yTrue, yScore, posLabel) {
    var curve = rocCurve(yTrue, yScore, posLabel);
    var area = 0;
    for (var i = 1; i < curve.fpr.length; i++) {
      var width = curve.fpr[i] - curve.fpr[i - 1];
      area += width * (curve.tpr[i] + curve.tpr[i - 1]) / 2;
    }
    return area;
  }

  function precisionRecallCurve(yTrue, yScore, posLabel) {
    var classes = uniqueLabels(yTrue);
    var pos = posLabel === undefined ? classes[classes.length - 1] : posLabel;
    var pairs = yTrue.map(function (label, i) {
      return { score: yScore[i], positive: label === pos };
    }).sort(function (a, b) { return b.score - a.score; });
    var totalPos = pairs.filter(function (p) { return p.positive; }).length;
    var precision = [1];
    var recall = [0];
    var thresholds = [];
    var tp = 0;
    var fp = 0;
    var i = 0;
    while (i < pairs.length) {
      var threshold = pairs[i].score;
      while (i < pairs.length && pairs[i].score === threshold) {
        if (pairs[i].positive) tp++;
        else fp++;
        i++;
      }
      precision.push(tp / (tp + fp));
      recall.push(totalPos ? tp / totalPos : 0);
      thresholds.push(threshold);
    }
    return { precision: precision, recall: recall, thresholds: thresholds };
  }

  function averagePrecisionScore(yTrue, yScore, posLabel) {
    var curve = precisionRecallCurve(yTrue, yScore, posLabel);
    var ap = 0;
    for (var i = 1; i < curve.recall.length; i++) {
      ap += (curve.recall[i] - curve.recall[i - 1]) * curve.precision[i];
    }
    return ap;
  }

  /* ---------------- 迴歸指標 ---------------- */

  function meanSquaredError(yTrue, yPred) {
    var s = 0;
    for (var i = 0; i < yTrue.length; i++) {
      var d = yTrue[i] - yPred[i];
      s += d * d;
    }
    return s / yTrue.length;
  }

  function rootMeanSquaredError(yTrue, yPred) {
    return Math.sqrt(meanSquaredError(yTrue, yPred));
  }

  function meanAbsoluteError(yTrue, yPred) {
    var s = 0;
    for (var i = 0; i < yTrue.length; i++) s += Math.abs(yTrue[i] - yPred[i]);
    return s / yTrue.length;
  }

  function medianAbsoluteError(yTrue, yPred) {
    var errors = yTrue.map(function (v, i) { return Math.abs(v - yPred[i]); });
    return median(errors);
  }

  function r2Score(yTrue, yPred) {
    var m = mean(yTrue);
    var ssRes = 0;
    var ssTot = 0;
    for (var i = 0; i < yTrue.length; i++) {
      var dRes = yTrue[i] - yPred[i];
      var dTot = yTrue[i] - m;
      ssRes += dRes * dRes;
      ssTot += dTot * dTot;
    }
    if (ssTot < EPS) return ssRes < EPS ? 1 : 0;
    return 1 - ssRes / ssTot;
  }

  function explainedVarianceScore(yTrue, yPred) {
    var residuals = yTrue.map(function (v, i) { return v - yPred[i]; });
    var varY = variance(yTrue);
    if (varY < EPS) return 0;
    return 1 - variance(residuals) / varY;
  }

  function meanAbsolutePercentageError(yTrue, yPred) {
    var s = 0;
    var count = 0;
    for (var i = 0; i < yTrue.length; i++) {
      if (Math.abs(yTrue[i]) < EPS) continue;
      s += Math.abs((yTrue[i] - yPred[i]) / yTrue[i]);
      count++;
    }
    return count ? s / count : 0;
  }

  function maxError(yTrue, yPred) {
    var m = 0;
    for (var i = 0; i < yTrue.length; i++) {
      m = Math.max(m, Math.abs(yTrue[i] - yPred[i]));
    }
    return m;
  }

  function regressionReport(yTrue, yPred) {
    return {
      mse: meanSquaredError(yTrue, yPred),
      rmse: rootMeanSquaredError(yTrue, yPred),
      mae: meanAbsoluteError(yTrue, yPred),
      medianAe: medianAbsoluteError(yTrue, yPred),
      r2: r2Score(yTrue, yPred),
      explainedVariance: explainedVarianceScore(yTrue, yPred),
      mape: meanAbsolutePercentageError(yTrue, yPred),
      maxError: maxError(yTrue, yPred)
    };
  }

  /* ---------------- 分群指標 ---------------- */

  // 每個樣本的輪廓係數 s = (b - a) / max(a, b)。
  function silhouetteSamples(X, labels, metric) {
    var dist = pairwiseDistances(X, null, metric);
    var clusters = uniqueLabels(labels);
    var members = {};
    clusters.forEach(function (c) { members[String(c)] = []; });
    labels.forEach(function (label, i) { members[String(label)].push(i); });
    var scores = new Array(X.length);
    for (var i = 0; i < X.length; i++) {
      var own = members[String(labels[i])];
      if (own.length <= 1) {
        scores[i] = 0;
        continue;
      }
      var a = 0;
      own.forEach(function (j) { if (j !== i) a += dist[i][j]; });
      a /= (own.length - 1);
      var b = Infinity;
      clusters.forEach(function (c) {
        if (c === labels[i]) return;
        var others = members[String(c)];
        var sum = 0;
        others.forEach(function (j) { sum += dist[i][j]; });
        var avg = sum / others.length;
        if (avg < b) b = avg;
      });
      scores[i] = Math.max(a, b) < EPS ? 0 : (b - a) / Math.max(a, b);
    }
    return scores;
  }

  function silhouetteScore(X, labels, metric) {
    if (uniqueLabels(labels).length < 2) return 0;
    return mean(silhouetteSamples(X, labels, metric));
  }

  function daviesBouldinScore(X, labels) {
    var clusters = uniqueLabels(labels);
    var centroids = {};
    var scatter = {};
    clusters.forEach(function (c) {
      var members = X.filter(function (_, i) { return labels[i] === c; });
      var centroid = transpose(members).map(mean);
      centroids[String(c)] = centroid;
      scatter[String(c)] = mean(members.map(function (row) {
        return euclidean(row, centroid);
      }));
    });
    var total = 0;
    clusters.forEach(function (ci) {
      var worst = 0;
      clusters.forEach(function (cj) {
        if (ci === cj) return;
        var d = euclidean(centroids[String(ci)], centroids[String(cj)]);
        var ratio = d < EPS ? 0
          : (scatter[String(ci)] + scatter[String(cj)]) / d;
        if (ratio > worst) worst = ratio;
      });
      total += worst;
    });
    return total / clusters.length;
  }

  function calinskiHarabaszScore(X, labels) {
    var clusters = uniqueLabels(labels);
    var k = clusters.length;
    var n = X.length;
    if (k < 2 || k >= n) return 0;
    var overall = transpose(X).map(mean);
    var between = 0;
    var within = 0;
    clusters.forEach(function (c) {
      var members = X.filter(function (_, i) { return labels[i] === c; });
      var centroid = transpose(members).map(mean);
      between += members.length * euclideanSq(centroid, overall);
      members.forEach(function (row) {
        within += euclideanSq(row, centroid);
      });
    });
    if (within < EPS) return 0;
    return (between / (k - 1)) / (within / (n - k));
  }

  // 調整蘭德指數：兩個分群結果的一致性（校正隨機期望）。
  function adjustedRandScore(labelsTrue, labelsPred) {
    var n = labelsTrue.length;
    var contingency = {};
    var countTrue = {};
    var countPred = {};
    for (var i = 0; i < n; i++) {
      var key = labelsTrue[i] + '|' + labelsPred[i];
      contingency[key] = (contingency[key] || 0) + 1;
      countTrue[labelsTrue[i]] = (countTrue[labelsTrue[i]] || 0) + 1;
      countPred[labelsPred[i]] = (countPred[labelsPred[i]] || 0) + 1;
    }
    function comb2(v) { return v * (v - 1) / 2; }
    var sumComb = 0;
    Object.keys(contingency).forEach(function (k) { sumComb += comb2(contingency[k]); });
    var sumTrue = 0;
    Object.keys(countTrue).forEach(function (k) { sumTrue += comb2(countTrue[k]); });
    var sumPred = 0;
    Object.keys(countPred).forEach(function (k) { sumPred += comb2(countPred[k]); });
    var expected = sumTrue * sumPred / Math.max(1, comb2(n));
    var maxIndex = (sumTrue + sumPred) / 2;
    if (Math.abs(maxIndex - expected) < EPS) return 1;
    return (sumComb - expected) / (maxIndex - expected);
  }

  // 分群純度：每群以多數真實標籤計正確數。
  function clusterPurity(labelsTrue, labelsPred) {
    var clusters = uniqueLabels(labelsPred);
    var correct = 0;
    clusters.forEach(function (c) {
      var counts = {};
      var best = 0;
      labelsPred.forEach(function (label, i) {
        if (label !== c) return;
        counts[labelsTrue[i]] = (counts[labelsTrue[i]] || 0) + 1;
        if (counts[labelsTrue[i]] > best) best = counts[labelsTrue[i]];
      });
      correct += best;
    });
    return labelsTrue.length ? correct / labelsTrue.length : 0;
  }

  /* ==========================================================
     九、迴歸模型
     ========================================================== */

  // Adam 最佳化器（給梯度下降型線性模型共用）。
  function adamOptimize(params, gradientFn, opts) {
    opts = opts || {};
    var lr = opts.lr || 0.05;
    var iterations = opts.iterations || 1000;
    var beta1 = 0.9;
    var beta2 = 0.999;
    var eps = 1e-8;
    var m = zeros(params.length);
    var v = zeros(params.length);
    var history = [];
    for (var t = 1; t <= iterations; t++) {
      var result = gradientFn(params);
      var grad = result.grad;
      if (opts.recordHistory && (t % 50 === 0 || t === 1)) {
        history.push({ iteration: t, loss: result.loss });
      }
      for (var i = 0; i < params.length; i++) {
        m[i] = beta1 * m[i] + (1 - beta1) * grad[i];
        v[i] = beta2 * v[i] + (1 - beta2) * grad[i] * grad[i];
        var mHat = m[i] / (1 - Math.pow(beta1, t));
        var vHat = v[i] / (1 - Math.pow(beta2, t));
        params[i] -= lr * mHat / (Math.sqrt(vHat) + eps);
      }
    }
    return { params: params, history: history };
  }

  function addInterceptColumn(X) {
    return X.map(function (row) { return [1].concat(row); });
  }

  // 線性迴歸：solver='normal' 正規方程（精確解）或 'gd' Adam 梯度下降。
  function LinearRegression(opts) {
    opts = opts || {};
    this.solver = opts.solver || 'normal';
    this.lr = opts.lr || 0.05;
    this.iterations = opts.iterations || 2000;
    this.fitIntercept = opts.fitIntercept !== false;
    this.coef_ = null;
    this.intercept_ = 0;
    this.lossHistory_ = [];
    this._opts = deepCopyOpts(opts);
  }
  LinearRegression.prototype.fit = function (X, y) {
    var shape = validateXY(X, y);
    if (this.solver === 'gd') {
      var params = zeros(shape.d + 1);
      var fitIntercept = this.fitIntercept;
      var result = adamOptimize(params, function (p) {
        var grad = zeros(p.length);
        var loss = 0;
        for (var i = 0; i < shape.n; i++) {
          var pred = fitIntercept ? p[shape.d] : 0;
          for (var j = 0; j < shape.d; j++) pred += X[i][j] * p[j];
          var err = pred - y[i];
          loss += err * err;
          for (var k = 0; k < shape.d; k++) grad[k] += 2 * err * X[i][k] / shape.n;
          if (fitIntercept) grad[shape.d] += 2 * err / shape.n;
        }
        return { grad: grad, loss: loss / shape.n };
      }, { lr: this.lr, iterations: this.iterations, recordHistory: true });
      this.coef_ = result.params.slice(0, shape.d);
      this.intercept_ = this.fitIntercept ? result.params[shape.d] : 0;
      this.lossHistory_ = result.history;
      return this;
    }
    var design = this.fitIntercept ? addInterceptColumn(X) : cloneMat(X);
    var Xt = transpose(design);
    var XtX = matMul(Xt, design);
    // 極小 ridge 抖動避免共線性奇異（不影響一般情形的解）。
    for (var i = 0; i < XtX.length; i++) XtX[i][i] += 1e-10;
    var Xty = matVec(Xt, y);
    var w = solveLinear(XtX, Xty);
    if (this.fitIntercept) {
      this.intercept_ = w[0];
      this.coef_ = w.slice(1);
    } else {
      this.intercept_ = 0;
      this.coef_ = w;
    }
    return this;
  };
  LinearRegression.prototype.predict = function (X) {
    var coef = this.coef_;
    var intercept = this.intercept_;
    return X.map(function (row) { return dot(row, coef) + intercept; });
  };
  LinearRegression.prototype.score = function (X, y) {
    return r2Score(y, this.predict(X));
  };
  LinearRegression.prototype.clone = function () {
    return new LinearRegression(deepCopyOpts(this._opts));
  };

  // Ridge：L2 正則化閉式解；截距不罰（先中心化）。
  function Ridge(opts) {
    opts = opts || {};
    this.alpha = opts.alpha === undefined ? 1.0 : opts.alpha;
    this.coef_ = null;
    this.intercept_ = 0;
    this._opts = deepCopyOpts(opts);
  }
  Ridge.prototype.fit = function (X, y) {
    var shape = validateXY(X, y);
    var xMean = transpose(X).map(mean);
    var yMean = mean(y);
    var Xc = X.map(function (row) {
      return row.map(function (v, j) { return v - xMean[j]; });
    });
    var yc = y.map(function (v) { return v - yMean; });
    var Xt = transpose(Xc);
    var XtX = matMul(Xt, Xc);
    for (var i = 0; i < shape.d; i++) XtX[i][i] += this.alpha;
    this.coef_ = solveLinear(XtX, matVec(Xt, yc));
    this.intercept_ = yMean - dot(xMean, this.coef_);
    return this;
  };
  Ridge.prototype.predict = function (X) {
    var coef = this.coef_;
    var intercept = this.intercept_;
    return X.map(function (row) { return dot(row, coef) + intercept; });
  };
  Ridge.prototype.score = function (X, y) { return r2Score(y, this.predict(X)); };
  Ridge.prototype.clone = function () { return new Ridge(deepCopyOpts(this._opts)); };

  function softThreshold(z, gamma) {
    if (z > gamma) return z - gamma;
    if (z < -gamma) return z + gamma;
    return 0;
  }

  // Lasso / ElasticNet：座標下降法（內部標準化特徵後再還原係數）。
  function Lasso(opts) {
    opts = opts || {};
    this.alpha = opts.alpha === undefined ? 0.1 : opts.alpha;
    this.l1Ratio = opts.l1Ratio === undefined ? 1.0 : opts.l1Ratio;
    this.maxIter = opts.maxIter || 1000;
    this.tol = opts.tol || 1e-6;
    this.coef_ = null;
    this.intercept_ = 0;
    this.nIter_ = 0;
    this._opts = deepCopyOpts(opts);
  }
  Lasso.prototype.fit = function (X, y) {
    var shape = validateXY(X, y);
    var scaler = new StandardScaler().fit(X);
    var Xs = scaler.transform(X);
    var yMean = mean(y);
    var yc = y.map(function (v) { return v - yMean; });
    var cols = transpose(Xs);
    var colNormSq = cols.map(function (col) { return dot(col, col) / shape.n; });
    var w = zeros(shape.d);
    var residuals = yc.slice();
    var alphaL1 = this.alpha * this.l1Ratio;
    var alphaL2 = this.alpha * (1 - this.l1Ratio);
    for (var iter = 0; iter < this.maxIter; iter++) {
      var maxChange = 0;
      for (var j = 0; j < shape.d; j++) {
        // 還原第 j 個特徵的貢獻，計算偏殘差相關。
        var rho = 0;
        for (var i = 0; i < shape.n; i++) {
          rho += cols[j][i] * (residuals[i] + cols[j][i] * w[j]);
        }
        rho /= shape.n;
        var denom = colNormSq[j] + alphaL2;
        var wNew = denom < EPS ? 0 : softThreshold(rho, alphaL1) / denom;
        var delta = wNew - w[j];
        if (delta !== 0) {
          for (var r = 0; r < shape.n; r++) residuals[r] -= cols[j][r] * delta;
          w[j] = wNew;
        }
        maxChange = Math.max(maxChange, Math.abs(delta));
      }
      this.nIter_ = iter + 1;
      if (maxChange < this.tol) break;
    }
    // 還原至原始尺度：coef_j = w_j / scale_j。
    this.coef_ = w.map(function (wj, j) { return wj / scaler.scale_[j]; });
    this.intercept_ = yMean - dot(scaler.mean_, this.coef_);
    return this;
  };
  Lasso.prototype.predict = function (X) {
    var coef = this.coef_;
    var intercept = this.intercept_;
    return X.map(function (row) { return dot(row, coef) + intercept; });
  };
  Lasso.prototype.score = function (X, y) { return r2Score(y, this.predict(X)); };
  Lasso.prototype.clone = function () { return new Lasso(deepCopyOpts(this._opts)); };

  function ElasticNet(opts) {
    opts = opts || {};
    if (opts.l1Ratio === undefined) opts.l1Ratio = 0.5;
    return new Lasso(opts);
  }

  // SGD 迴歸：逐樣本更新，支援 huber 損失與學習率衰減。
  function SGDRegressor(opts) {
    opts = opts || {};
    this.lr = opts.lr || 0.01;
    this.epochs = opts.epochs || 100;
    this.loss = opts.loss || 'squared';
    this.alpha = opts.alpha || 0.0001;
    this.seed = opts.seed === undefined ? 42 : opts.seed;
    this.coef_ = null;
    this.intercept_ = 0;
    this.lossHistory_ = [];
    this._opts = deepCopyOpts(opts);
  }
  SGDRegressor.prototype.fit = function (X, y) {
    var shape = validateXY(X, y);
    var rng = createRng(this.seed);
    var w = zeros(shape.d);
    var b = 0;
    this.lossHistory_ = [];
    for (var epoch = 0; epoch < this.epochs; epoch++) {
      var order = rng.permutation(shape.n);
      var eta = this.lr / (1 + epoch * 0.05);
      var epochLoss = 0;
      for (var oi = 0; oi < shape.n; oi++) {
        var i = order[oi];
        var pred = dot(X[i], w) + b;
        var err = pred - y[i];
        epochLoss += err * err;
        var gradScale;
        if (this.loss === 'huber' && Math.abs(err) > 1) {
          gradScale = Math.sign(err);
        } else if (this.loss === 'absolute') {
          gradScale = Math.sign(err);
        } else {
          gradScale = 2 * err;
        }
        for (var j = 0; j < shape.d; j++) {
          w[j] -= eta * (gradScale * X[i][j] + this.alpha * w[j]);
        }
        b -= eta * gradScale;
      }
      if (epoch % 10 === 0 || epoch === this.epochs - 1) {
        this.lossHistory_.push({ epoch: epoch, loss: epochLoss / shape.n });
      }
    }
    this.coef_ = w;
    this.intercept_ = b;
    return this;
  };
  SGDRegressor.prototype.predict = function (X) {
    var coef = this.coef_;
    var intercept = this.intercept_;
    return X.map(function (row) { return dot(row, coef) + intercept; });
  };
  SGDRegressor.prototype.score = function (X, y) { return r2Score(y, this.predict(X)); };
  SGDRegressor.prototype.clone = function () {
    return new SGDRegressor(deepCopyOpts(this._opts));
  };

  // 多項式迴歸管線：PolynomialFeatures + Ridge/Linear。
  function PolynomialRegression(opts) {
    opts = opts || {};
    this.degree = opts.degree || 2;
    this.alpha = opts.alpha || 0;
    this._poly = null;
    this._model = null;
    this.coef_ = null;
    this.intercept_ = 0;
    this._opts = deepCopyOpts(opts);
  }
  PolynomialRegression.prototype.fit = function (X, y) {
    this._poly = new PolynomialFeatures({
      degree: this.degree, includeBias: false
    });
    var Xp = this._poly.fitTransform(X);
    this._model = this.alpha > 0
      ? new Ridge({ alpha: this.alpha })
      : new LinearRegression();
    this._model.fit(Xp, y);
    this.coef_ = this._model.coef_;
    this.intercept_ = this._model.intercept_;
    return this;
  };
  PolynomialRegression.prototype.predict = function (X) {
    return this._model.predict(this._poly.transform(X));
  };
  PolynomialRegression.prototype.score = function (X, y) {
    return r2Score(y, this.predict(X));
  };
  PolynomialRegression.prototype.getFeatureNames = function (names) {
    return this._poly.getFeatureNames(names).slice(1);
  };
  PolynomialRegression.prototype.clone = function () {
    return new PolynomialRegression(deepCopyOpts(this._opts));
  };

  /* ==========================================================
     十、K 近鄰（分類與迴歸共用核心）
     ========================================================== */

  function knnNeighbors(trainX, query, k, metric, p) {
    var dist = distanceByName(metric || 'euclidean', p);
    var scored = trainX.map(function (row, i) {
      return { index: i, distance: dist(row, query) };
    });
    scored.sort(function (a, b) { return a.distance - b.distance; });
    return scored.slice(0, Math.min(k, trainX.length));
  }

  function KNNClassifier(opts) {
    opts = opts || {};
    this.k = opts.k || opts.nNeighbors || 5;
    this.weights = opts.weights || 'uniform';
    this.metric = opts.metric || 'euclidean';
    this.p = opts.p || 2;
    this.classes_ = null;
    this._X = null;
    this._y = null;
    this._opts = deepCopyOpts(opts);
  }
  KNNClassifier.prototype.fit = function (X, y) {
    validateXY(X, y);
    this._X = cloneMat(X);
    this._y = y.slice();
    this.classes_ = uniqueLabels(y);
    return this;
  };
  KNNClassifier.prototype.kneighbors = function (X) {
    var self = this;
    return X.map(function (row) {
      return knnNeighbors(self._X, row, self.k, self.metric, self.p);
    });
  };
  KNNClassifier.prototype.predictProba = function (X) {
    var self = this;
    return X.map(function (row) {
      var neighbors = knnNeighbors(self._X, row, self.k, self.metric, self.p);
      var votes = zeros(self.classes_.length);
      var index = {};
      self.classes_.forEach(function (c, i) { index[String(c)] = i; });
      neighbors.forEach(function (nb) {
        var w = self.weights === 'distance'
          ? 1 / (nb.distance + 1e-9) : 1;
        votes[index[String(self._y[nb.index])]] += w;
      });
      var total = votes.reduce(function (a, b) { return a + b; }, 0) || 1;
      return votes.map(function (v) { return v / total; });
    });
  };
  KNNClassifier.prototype.predict = function (X) {
    var self = this;
    return this.predictProba(X).map(function (proba) {
      return self.classes_[argmax(proba)];
    });
  };
  KNNClassifier.prototype.score = function (X, y) {
    return accuracyScore(y, this.predict(X));
  };
  KNNClassifier.prototype.clone = function () {
    return new KNNClassifier(deepCopyOpts(this._opts));
  };

  function KNNRegressor(opts) {
    opts = opts || {};
    this.k = opts.k || opts.nNeighbors || 5;
    this.weights = opts.weights || 'uniform';
    this.metric = opts.metric || 'euclidean';
    this.p = opts.p || 2;
    this._X = null;
    this._y = null;
    this._opts = deepCopyOpts(opts);
  }
  KNNRegressor.prototype.fit = function (X, y) {
    validateXY(X, y);
    this._X = cloneMat(X);
    this._y = y.slice();
    return this;
  };
  KNNRegressor.prototype.predict = function (X) {
    var self = this;
    return X.map(function (row) {
      var neighbors = knnNeighbors(self._X, row, self.k, self.metric, self.p);
      var weightedSum = 0;
      var weightTotal = 0;
      neighbors.forEach(function (nb) {
        var w = self.weights === 'distance'
          ? 1 / (nb.distance + 1e-9) : 1;
        weightedSum += w * self._y[nb.index];
        weightTotal += w;
      });
      return weightedSum / weightTotal;
    });
  };
  KNNRegressor.prototype.score = function (X, y) {
    return r2Score(y, this.predict(X));
  };
  KNNRegressor.prototype.clone = function () {
    return new KNNRegressor(deepCopyOpts(this._opts));
  };

  /* ==========================================================
     十一、決策樹核心（分類 gini/entropy、迴歸變異數下降）
     支援樣本權重、maxFeatures、ccpAlpha 剪枝（lite）。
     ========================================================== */

  function giniImpurity(counts, total) {
    if (total <= 0) return 0;
    var sum = 0;
    for (var i = 0; i < counts.length; i++) {
      var p = counts[i] / total;
      sum += p * p;
    }
    return 1 - sum;
  }

  function entropyImpurity(counts, total) {
    if (total <= 0) return 0;
    var sum = 0;
    for (var i = 0; i < counts.length; i++) {
      if (counts[i] <= 0) continue;
      var p = counts[i] / total;
      sum -= p * Math.log2(p);
    }
    return sum;
  }

  function resolveMaxFeatures(maxFeatures, d, task) {
    if (maxFeatures === undefined || maxFeatures === null) {
      return task === 'classification' ? Math.max(1, Math.floor(Math.sqrt(d))) : d;
    }
    if (maxFeatures === 'sqrt') return Math.max(1, Math.floor(Math.sqrt(d)));
    if (maxFeatures === 'log2') return Math.max(1, Math.floor(Math.log2(d)));
    if (typeof maxFeatures === 'number' && maxFeatures < 1) {
      return Math.max(1, Math.floor(maxFeatures * d));
    }
    return Math.min(d, Math.floor(maxFeatures));
  }

  // 建立一棵樹。task='classification' 時 y 為類別索引（0..C-1）；
  // task='regression' 時 y 為數值。回傳 {root, importances}。
  function buildTree(X, y, opts) {
    var task = opts.task;
    var nClasses = opts.nClasses || 0;
    var maxDepth = opts.maxDepth === undefined ? null : opts.maxDepth;
    var minSamplesSplit = opts.minSamplesSplit || 2;
    var minSamplesLeaf = opts.minSamplesLeaf || 1;
    var minImpurityDecrease = opts.minImpurityDecrease || 0;
    var criterion = opts.criterion || 'gini';
    var rng = opts.rng || createRng(42);
    var d = X[0].length;
    var maxFeatures = opts.maxFeatures === undefined
      ? d : resolveMaxFeatures(opts.maxFeatures, d, task);
    var weights = opts.sampleWeight || ones(X.length);
    var importances = zeros(d);
    var totalWeight = weights.reduce(function (a, b) { return a + b; }, 0);
    var nextNodeId = 0;

    function makeLeaf(indices, depth, impurity) {
      var node = {
        id: nextNodeId++,
        isLeaf: true,
        depth: depth,
        nSamples: indices.length,
        impurity: impurity,
        feature: -1,
        threshold: null,
        left: null,
        right: null
      };
      if (task === 'classification') {
        var counts = zeros(nClasses);
        var wSum = 0;
        indices.forEach(function (i) {
          counts[y[i]] += weights[i];
          wSum += weights[i];
        });
        node.counts = counts;
        node.proba = counts.map(function (c) { return wSum > 0 ? c / wSum : 0; });
        node.prediction = argmax(counts);
        node.value = node.prediction;
      } else {
        var sum = 0;
        var wTotal = 0;
        indices.forEach(function (i) {
          sum += weights[i] * y[i];
          wTotal += weights[i];
        });
        node.value = wTotal > 0 ? sum / wTotal : 0;
        node.prediction = node.value;
      }
      return node;
    }

    function nodeImpurity(indices) {
      if (task === 'classification') {
        var counts = zeros(nClasses);
        var total = 0;
        indices.forEach(function (i) {
          counts[y[i]] += weights[i];
          total += weights[i];
        });
        return criterion === 'entropy'
          ? entropyImpurity(counts, total)
          : giniImpurity(counts, total);
      }
      var sum = 0;
      var sumSq = 0;
      var wTotal = 0;
      indices.forEach(function (i) {
        sum += weights[i] * y[i];
        sumSq += weights[i] * y[i] * y[i];
        wTotal += weights[i];
      });
      if (wTotal <= 0) return 0;
      var m = sum / wTotal;
      return Math.max(0, sumSq / wTotal - m * m);
    }

    function findBestSplit(indices, impurity) {
      var features = range(d);
      if (maxFeatures < d) {
        rng.shuffle(features);
        features = features.slice(0, maxFeatures);
      }
      var nodeWeight = 0;
      indices.forEach(function (i) { nodeWeight += weights[i]; });
      var best = null;
      features.forEach(function (j) {
        var sorted = indices.slice().sort(function (a, b) {
          return X[a][j] - X[b][j];
        });
        // 左側累計統計，逐一掃描候選門檻。
        var leftCounts = task === 'classification' ? zeros(nClasses) : null;
        var rightCounts = task === 'classification' ? zeros(nClasses) : null;
        var leftSum = 0;
        var leftSumSq = 0;
        var rightSum = 0;
        var rightSumSq = 0;
        var leftWeight = 0;
        var rightWeight = 0;
        sorted.forEach(function (i) {
          if (task === 'classification') rightCounts[y[i]] += weights[i];
          else {
            rightSum += weights[i] * y[i];
            rightSumSq += weights[i] * y[i] * y[i];
          }
          rightWeight += weights[i];
        });
        for (var pos = 0; pos < sorted.length - 1; pos++) {
          var idx = sorted[pos];
          if (task === 'classification') {
            leftCounts[y[idx]] += weights[idx];
            rightCounts[y[idx]] -= weights[idx];
          } else {
            leftSum += weights[idx] * y[idx];
            leftSumSq += weights[idx] * y[idx] * y[idx];
            rightSum -= weights[idx] * y[idx];
            rightSumSq -= weights[idx] * y[idx] * y[idx];
          }
          leftWeight += weights[idx];
          rightWeight -= weights[idx];
          var leftCount = pos + 1;
          var rightCount = sorted.length - leftCount;
          if (leftCount < minSamplesLeaf || rightCount < minSamplesLeaf) continue;
          var vHere = X[idx][j];
          var vNext = X[sorted[pos + 1]][j];
          if (vHere === vNext) continue;
          var leftImpurity;
          var rightImpurity;
          if (task === 'classification') {
            leftImpurity = criterion === 'entropy'
              ? entropyImpurity(leftCounts, leftWeight)
              : giniImpurity(leftCounts, leftWeight);
            rightImpurity = criterion === 'entropy'
              ? entropyImpurity(rightCounts, rightWeight)
              : giniImpurity(rightCounts, rightWeight);
          } else {
            var lm = leftWeight > 0 ? leftSum / leftWeight : 0;
            var rm = rightWeight > 0 ? rightSum / rightWeight : 0;
            leftImpurity = leftWeight > 0
              ? Math.max(0, leftSumSq / leftWeight - lm * lm) : 0;
            rightImpurity = rightWeight > 0
              ? Math.max(0, rightSumSq / rightWeight - rm * rm) : 0;
          }
          var weighted = (leftWeight * leftImpurity +
            rightWeight * rightImpurity) / nodeWeight;
          var gain = impurity - weighted;
          if (!best || gain > best.gain) {
            best = {
              feature: j,
              threshold: (vHere + vNext) / 2,
              gain: gain,
              leftImpurity: leftImpurity,
              rightImpurity: rightImpurity
            };
          }
        }
      });
      return best;
    }

    function build(indices, depth) {
      var impurity = nodeImpurity(indices);
      var pure = impurity < 1e-12;
      if (pure ||
          indices.length < minSamplesSplit ||
          (maxDepth !== null && depth >= maxDepth)) {
        return makeLeaf(indices, depth, impurity);
      }
      var split = findBestSplit(indices, impurity);
      if (!split || split.gain <= minImpurityDecrease) {
        return makeLeaf(indices, depth, impurity);
      }
      var leftIdx = [];
      var rightIdx = [];
      indices.forEach(function (i) {
        if (X[i][split.feature] <= split.threshold) leftIdx.push(i);
        else rightIdx.push(i);
      });
      if (!leftIdx.length || !rightIdx.length) {
        return makeLeaf(indices, depth, impurity);
      }
      var nodeWeight = 0;
      indices.forEach(function (i) { nodeWeight += weights[i]; });
      importances[split.feature] +=
        (nodeWeight / totalWeight) * split.gain;
      var node = makeLeaf(indices, depth, impurity);
      node.isLeaf = false;
      node.feature = split.feature;
      node.threshold = split.threshold;
      node.gain = split.gain;
      node.left = build(leftIdx, depth + 1);
      node.right = build(rightIdx, depth + 1);
      return node;
    }

    var root = build(range(X.length), 0);
    var impSum = importances.reduce(function (a, b) { return a + b; }, 0);
    if (impSum > 0) {
      importances = importances.map(function (v) { return v / impSum; });
    }
    return { root: root, importances: importances };
  }

  // ccpAlpha 剪枝（lite）：由下而上，若子樹帶來的加權不純度
  // 下降小於 alpha，則摺疊為葉節點。
  function pruneTree(node, alpha, totalSamples) {
    if (!node || node.isLeaf) return node;
    pruneTree(node.left, alpha, totalSamples);
    pruneTree(node.right, alpha, totalSamples);
    if (node.left.isLeaf && node.right.isLeaf) {
      var weightedChild = (node.left.nSamples * node.left.impurity +
        node.right.nSamples * node.right.impurity) / node.nSamples;
      var decrease = (node.nSamples / totalSamples) *
        (node.impurity - weightedChild);
      if (decrease < alpha) {
        node.isLeaf = true;
        node.left = null;
        node.right = null;
        node.feature = -1;
        node.threshold = null;
      }
    }
    return node;
  }

  function treePredictNode(root, row) {
    var node = root;
    while (!node.isLeaf) {
      node = row[node.feature] <= node.threshold ? node.left : node.right;
    }
    return node;
  }

  function treeDepth(node) {
    if (!node || node.isLeaf) return 0;
    return 1 + Math.max(treeDepth(node.left), treeDepth(node.right));
  }

  function treeLeafCount(node) {
    if (!node) return 0;
    if (node.isLeaf) return 1;
    return treeLeafCount(node.left) + treeLeafCount(node.right);
  }

  function treeNodeCount(node) {
    if (!node) return 0;
    if (node.isLeaf) return 1;
    return 1 + treeNodeCount(node.left) + treeNodeCount(node.right);
  }

  function exportTreeText(root, featureNames, classNames) {
    var lines = [];
    function walk(node, prefix) {
      if (node.isLeaf) {
        var label = classNames
          ? classNames[node.prediction]
          : (typeof node.value === 'number' ? node.value.toFixed(4) : node.value);
        lines.push(prefix + '預測 = ' + label +
          '（樣本 ' + node.nSamples + '，不純度 ' + node.impurity.toFixed(4) + '）');
        return;
      }
      var name = featureNames ? featureNames[node.feature] : 'x' + node.feature;
      lines.push(prefix + '若 ' + name + ' <= ' + node.threshold.toFixed(4) + '：');
      walk(node.left, prefix + '  ');
      lines.push(prefix + '否則：');
      walk(node.right, prefix + '  ');
    }
    walk(root, '');
    return lines.join('\n');
  }

  function treeToJSON(node) {
    if (!node) return null;
    var out = {
      id: node.id,
      isLeaf: node.isLeaf,
      nSamples: node.nSamples,
      impurity: node.impurity,
      value: node.value
    };
    if (node.proba) out.proba = node.proba.slice();
    if (!node.isLeaf) {
      out.feature = node.feature;
      out.threshold = node.threshold;
      out.left = treeToJSON(node.left);
      out.right = treeToJSON(node.right);
    }
    return out;
  }

  function DecisionTreeClassifier(opts) {
    opts = opts || {};
    this.maxDepth = opts.maxDepth === undefined ? null : opts.maxDepth;
    this.minSamplesSplit = opts.minSamplesSplit || 2;
    this.minSamplesLeaf = opts.minSamplesLeaf || 1;
    this.criterion = opts.criterion || 'gini';
    this.maxFeatures = opts.maxFeatures === undefined ? null : opts.maxFeatures;
    this.ccpAlpha = opts.ccpAlpha || 0;
    this.classWeight = opts.classWeight || null;
    this.seed = opts.seed === undefined ? 42 : opts.seed;
    this.classes_ = null;
    this.root_ = null;
    this.featureImportances_ = null;
    this._opts = deepCopyOpts(opts);
  }
  DecisionTreeClassifier.prototype.fit = function (X, y, sampleWeight) {
    validateXY(X, y);
    this.classes_ = uniqueLabels(y);
    var index = {};
    this.classes_.forEach(function (c, i) { index[String(c)] = i; });
    var yIdx = y.map(function (label) { return index[String(label)]; });
    var weights = sampleWeight ? sampleWeight.slice() : ones(X.length);
    if (this.classWeight === 'balanced') {
      var counts = labelCounts(y);
      weights = weights.map(function (w, i) {
        return w * X.length / (this.classes_.length * counts[String(y[i])]);
      }.bind(this));
    }
    var result = buildTree(X, yIdx, {
      task: 'classification',
      nClasses: this.classes_.length,
      maxDepth: this.maxDepth,
      minSamplesSplit: this.minSamplesSplit,
      minSamplesLeaf: this.minSamplesLeaf,
      criterion: this.criterion,
      maxFeatures: this.maxFeatures === null ? X[0].length : this.maxFeatures,
      sampleWeight: weights,
      rng: createRng(this.seed)
    });
    this.root_ = result.root;
    if (this.ccpAlpha > 0) pruneTree(this.root_, this.ccpAlpha, X.length);
    this.featureImportances_ = result.importances;
    return this;
  };
  DecisionTreeClassifier.prototype.predictProba = function (X) {
    var root = this.root_;
    return X.map(function (row) { return treePredictNode(root, row).proba.slice(); });
  };
  DecisionTreeClassifier.prototype.predict = function (X) {
    var self = this;
    return X.map(function (row) {
      return self.classes_[treePredictNode(self.root_, row).prediction];
    });
  };
  DecisionTreeClassifier.prototype.score = function (X, y) {
    return accuracyScore(y, this.predict(X));
  };
  DecisionTreeClassifier.prototype.apply = function (X) {
    var root = this.root_;
    return X.map(function (row) { return treePredictNode(root, row).id; });
  };
  DecisionTreeClassifier.prototype.decisionPath = function (row) {
    var path = [];
    var node = this.root_;
    while (node) {
      path.push(node.id);
      if (node.isLeaf) break;
      node = row[node.feature] <= node.threshold ? node.left : node.right;
    }
    return path;
  };
  DecisionTreeClassifier.prototype.getDepth = function () {
    return treeDepth(this.root_);
  };
  DecisionTreeClassifier.prototype.getLeafCount = function () {
    return treeLeafCount(this.root_);
  };
  DecisionTreeClassifier.prototype.exportText = function (featureNames) {
    return exportTreeText(this.root_, featureNames, this.classes_);
  };
  DecisionTreeClassifier.prototype.toJSON = function () {
    return treeToJSON(this.root_);
  };
  DecisionTreeClassifier.prototype.clone = function () {
    return new DecisionTreeClassifier(deepCopyOpts(this._opts));
  };

  function DecisionTreeRegressor(opts) {
    opts = opts || {};
    this.maxDepth = opts.maxDepth === undefined ? null : opts.maxDepth;
    this.minSamplesSplit = opts.minSamplesSplit || 2;
    this.minSamplesLeaf = opts.minSamplesLeaf || 1;
    this.maxFeatures = opts.maxFeatures === undefined ? null : opts.maxFeatures;
    this.ccpAlpha = opts.ccpAlpha || 0;
    this.seed = opts.seed === undefined ? 42 : opts.seed;
    this.root_ = null;
    this.featureImportances_ = null;
    this._opts = deepCopyOpts(opts);
  }
  DecisionTreeRegressor.prototype.fit = function (X, y, sampleWeight) {
    validateXY(X, y);
    var result = buildTree(X, y, {
      task: 'regression',
      maxDepth: this.maxDepth,
      minSamplesSplit: this.minSamplesSplit,
      minSamplesLeaf: this.minSamplesLeaf,
      maxFeatures: this.maxFeatures === null ? X[0].length : this.maxFeatures,
      sampleWeight: sampleWeight || null,
      rng: createRng(this.seed)
    });
    this.root_ = result.root;
    if (this.ccpAlpha > 0) pruneTree(this.root_, this.ccpAlpha, X.length);
    this.featureImportances_ = result.importances;
    return this;
  };
  DecisionTreeRegressor.prototype.predict = function (X) {
    var root = this.root_;
    return X.map(function (row) { return treePredictNode(root, row).value; });
  };
  DecisionTreeRegressor.prototype.score = function (X, y) {
    return r2Score(y, this.predict(X));
  };
  DecisionTreeRegressor.prototype.apply = function (X) {
    var root = this.root_;
    return X.map(function (row) { return treePredictNode(root, row).id; });
  };
  DecisionTreeRegressor.prototype.getDepth = function () {
    return treeDepth(this.root_);
  };
  DecisionTreeRegressor.prototype.getLeafCount = function () {
    return treeLeafCount(this.root_);
  };
  DecisionTreeRegressor.prototype.exportText = function (featureNames) {
    return exportTreeText(this.root_, featureNames, null);
  };
  DecisionTreeRegressor.prototype.toJSON = function () {
    return treeToJSON(this.root_);
  };
  DecisionTreeRegressor.prototype.clone = function () {
    return new DecisionTreeRegressor(deepCopyOpts(this._opts));
  };

  /* ==========================================================
     十二、分類模型：邏輯迴歸、感知器、樸素貝氏、LDA/QDA
     ========================================================== */

  // 邏輯迴歸：softmax 多類別（涵蓋二元），Adam 最佳化 + L2 正則化。
  // alpha 為 L2 強度（越大越正則）；classWeight='balanced' 平衡類別。
  function LogisticRegression(opts) {
    opts = opts || {};
    this.alpha = opts.alpha === undefined ? 0.01 : opts.alpha;
    this.lr = opts.lr || 0.1;
    this.iterations = opts.iterations || 1000;
    this.classWeight = opts.classWeight || null;
    this.classes_ = null;
    this.coef_ = null;
    this.intercept_ = null;
    this.lossHistory_ = [];
    this._opts = deepCopyOpts(opts);
  }
  LogisticRegression.prototype.fit = function (X, y) {
    var shape = validateXY(X, y);
    this.classes_ = uniqueLabels(y);
    var C = this.classes_.length;
    var d = shape.d;
    var index = {};
    this.classes_.forEach(function (c, i) { index[String(c)] = i; });
    var yIdx = y.map(function (label) { return index[String(label)]; });
    var sampleWeights = ones(shape.n);
    if (this.classWeight === 'balanced') {
      var counts = labelCounts(y);
      sampleWeights = y.map(function (label) {
        return shape.n / (C * counts[String(label)]);
      });
    }
    var weightTotal = sampleWeights.reduce(function (a, b) { return a + b; }, 0);
    var alpha = this.alpha;
    var params = zeros(C * (d + 1));
    var result = adamOptimize(params, function (p) {
      var grad = zeros(p.length);
      var loss = 0;
      for (var i = 0; i < shape.n; i++) {
        var scores = new Array(C);
        for (var c = 0; c < C; c++) {
          var base = c * (d + 1);
          var s = p[base + d];
          for (var j = 0; j < d; j++) s += X[i][j] * p[base + j];
          scores[c] = s;
        }
        var probs = softmax(scores);
        var w = sampleWeights[i] / weightTotal;
        loss -= w * Math.log(Math.max(1e-15, probs[yIdx[i]]));
        for (var c2 = 0; c2 < C; c2++) {
          var err = (probs[c2] - (c2 === yIdx[i] ? 1 : 0)) * w;
          var base2 = c2 * (d + 1);
          for (var j2 = 0; j2 < d; j2++) grad[base2 + j2] += err * X[i][j2];
          grad[base2 + d] += err;
        }
      }
      // L2 正則化（不罰截距）。
      for (var c3 = 0; c3 < C; c3++) {
        for (var j3 = 0; j3 < d; j3++) {
          var idx = c3 * (d + 1) + j3;
          grad[idx] += alpha * p[idx];
          loss += 0.5 * alpha * p[idx] * p[idx];
        }
      }
      return { grad: grad, loss: loss };
    }, { lr: this.lr, iterations: this.iterations, recordHistory: true });
    this.coef_ = [];
    this.intercept_ = [];
    for (var c = 0; c < C; c++) {
      this.coef_.push(result.params.slice(c * (d + 1), c * (d + 1) + d));
      this.intercept_.push(result.params[c * (d + 1) + d]);
    }
    this.lossHistory_ = result.history;
    return this;
  };
  LogisticRegression.prototype.decisionFunction = function (X) {
    var coef = this.coef_;
    var intercept = this.intercept_;
    return X.map(function (row) {
      return coef.map(function (w, c) { return dot(row, w) + intercept[c]; });
    });
  };
  LogisticRegression.prototype.predictProba = function (X) {
    return this.decisionFunction(X).map(softmax);
  };
  LogisticRegression.prototype.predict = function (X) {
    var self = this;
    return this.decisionFunction(X).map(function (scores) {
      return self.classes_[argmax(scores)];
    });
  };
  LogisticRegression.prototype.score = function (X, y) {
    return accuracyScore(y, this.predict(X));
  };
  LogisticRegression.prototype.clone = function () {
    return new LogisticRegression(deepCopyOpts(this._opts));
  };

  // 感知器：線上學習，錯誤才更新；averaged=true 用平均權重更穩定。
  function Perceptron(opts) {
    opts = opts || {};
    this.eta = opts.eta || 0.1;
    this.epochs = opts.epochs || 100;
    this.seed = opts.seed === undefined ? 42 : opts.seed;
    this.averaged = !!opts.averaged;
    this.classes_ = null;
    this.coef_ = null;
    this.intercept_ = null;
    this.nMistakesHistory_ = [];
    this._opts = deepCopyOpts(opts);
  }
  Perceptron.prototype.fit = function (X, y) {
    var shape = validateXY(X, y);
    this.classes_ = uniqueLabels(y);
    var C = this.classes_.length;
    var index = {};
    this.classes_.forEach(function (c, i) { index[String(c)] = i; });
    var yIdx = y.map(function (label) { return index[String(label)]; });
    var W = zeros2(C, shape.d);
    var b = zeros(C);
    var WSum = zeros2(C, shape.d);
    var bSum = zeros(C);
    var steps = 0;
    var rng = createRng(this.seed);
    this.nMistakesHistory_ = [];
    for (var epoch = 0; epoch < this.epochs; epoch++) {
      var order = rng.permutation(shape.n);
      var mistakes = 0;
      for (var oi = 0; oi < shape.n; oi++) {
        var i = order[oi];
        var scores = W.map(function (w, c) { return dot(X[i], w) + b[c]; });
        var pred = argmax(scores);
        if (pred !== yIdx[i]) {
          mistakes++;
          for (var j = 0; j < shape.d; j++) {
            W[yIdx[i]][j] += this.eta * X[i][j];
            W[pred][j] -= this.eta * X[i][j];
          }
          b[yIdx[i]] += this.eta;
          b[pred] -= this.eta;
        }
        steps++;
        if (this.averaged) {
          for (var c = 0; c < C; c++) {
            for (var j2 = 0; j2 < shape.d; j2++) WSum[c][j2] += W[c][j2];
            bSum[c] += b[c];
          }
        }
      }
      this.nMistakesHistory_.push(mistakes);
      if (mistakes === 0) break;
    }
    if (this.averaged && steps > 0) {
      this.coef_ = WSum.map(function (row) {
        return row.map(function (v) { return v / steps; });
      });
      this.intercept_ = bSum.map(function (v) { return v / steps; });
    } else {
      this.coef_ = W;
      this.intercept_ = b;
    }
    return this;
  };
  Perceptron.prototype.decisionFunction = function (X) {
    var coef = this.coef_;
    var intercept = this.intercept_;
    return X.map(function (row) {
      return coef.map(function (w, c) { return dot(row, w) + intercept[c]; });
    });
  };
  Perceptron.prototype.predict = function (X) {
    var self = this;
    return this.decisionFunction(X).map(function (scores) {
      return self.classes_[argmax(scores)];
    });
  };
  Perceptron.prototype.score = function (X, y) {
    return accuracyScore(y, this.predict(X));
  };
  Perceptron.prototype.clone = function () {
    return new Perceptron(deepCopyOpts(this._opts));
  };

  // 高斯樸素貝氏：每類每特徵獨立常態分布。
  function GaussianNB(opts) {
    opts = opts || {};
    this.varSmoothing = opts.varSmoothing === undefined ? 1e-9 : opts.varSmoothing;
    this.classes_ = null;
    this.theta_ = null;
    this.var_ = null;
    this.classPrior_ = null;
    this._opts = deepCopyOpts(opts);
  }
  GaussianNB.prototype.fit = function (X, y) {
    var shape = validateXY(X, y);
    this.classes_ = uniqueLabels(y);
    this.theta_ = [];
    this.var_ = [];
    this.classPrior_ = [];
    var maxVar = 0;
    for (var j = 0; j < shape.d; j++) {
      maxVar = Math.max(maxVar, variance(column(X, j)));
    }
    var epsilon = this.varSmoothing * (maxVar || 1);
    var self = this;
    this.classes_.forEach(function (c) {
      var members = X.filter(function (_, i) { return y[i] === c; });
      self.classPrior_.push(members.length / shape.n);
      var means = [];
      var vars = [];
      for (var j2 = 0; j2 < shape.d; j2++) {
        var col = column(members, j2);
        means.push(mean(col));
        vars.push(variance(col) + epsilon);
      }
      self.theta_.push(means);
      self.var_.push(vars);
    });
    return this;
  };
  GaussianNB.prototype._jointLogLikelihood = function (row) {
    var self = this;
    return this.classes_.map(function (_, c) {
      var ll = Math.log(self.classPrior_[c]);
      for (var j = 0; j < row.length; j++) {
        var v = self.var_[c][j];
        var diff = row[j] - self.theta_[c][j];
        ll += -0.5 * (Math.log(2 * PI * v) + diff * diff / v);
      }
      return ll;
    });
  };
  GaussianNB.prototype.predictProba = function (X) {
    var self = this;
    return X.map(function (row) {
      return softmax(self._jointLogLikelihood(row));
    });
  };
  GaussianNB.prototype.predict = function (X) {
    var self = this;
    return X.map(function (row) {
      return self.classes_[argmax(self._jointLogLikelihood(row))];
    });
  };
  GaussianNB.prototype.score = function (X, y) {
    return accuracyScore(y, this.predict(X));
  };
  GaussianNB.prototype.clone = function () {
    return new GaussianNB(deepCopyOpts(this._opts));
  };

  // 多項式樸素貝氏：計數型特徵（文字詞頻），Laplace 平滑。
  function MultinomialNB(opts) {
    opts = opts || {};
    this.alpha = opts.alpha === undefined ? 1.0 : opts.alpha;
    this.classes_ = null;
    this.featureLogProb_ = null;
    this.classLogPrior_ = null;
    this._opts = deepCopyOpts(opts);
  }
  MultinomialNB.prototype.fit = function (X, y) {
    var shape = validateXY(X, y);
    this.classes_ = uniqueLabels(y);
    this.featureLogProb_ = [];
    this.classLogPrior_ = [];
    var self = this;
    this.classes_.forEach(function (c) {
      var members = X.filter(function (_, i) { return y[i] === c; });
      self.classLogPrior_.push(Math.log(members.length / shape.n));
      var counts = zeros(shape.d);
      members.forEach(function (row) {
        row.forEach(function (v, j) { counts[j] += Math.max(0, v); });
      });
      var total = counts.reduce(function (a, b) { return a + b; }, 0) +
        self.alpha * shape.d;
      self.featureLogProb_.push(counts.map(function (v) {
        return Math.log((v + self.alpha) / total);
      }));
    });
    return this;
  };
  MultinomialNB.prototype._jointLogLikelihood = function (row) {
    var self = this;
    return this.classes_.map(function (_, c) {
      return self.classLogPrior_[c] + dot(row, self.featureLogProb_[c]);
    });
  };
  MultinomialNB.prototype.predictProba = function (X) {
    var self = this;
    return X.map(function (row) {
      return softmax(self._jointLogLikelihood(row));
    });
  };
  MultinomialNB.prototype.predict = function (X) {
    var self = this;
    return X.map(function (row) {
      return self.classes_[argmax(self._jointLogLikelihood(row))];
    });
  };
  MultinomialNB.prototype.score = function (X, y) {
    return accuracyScore(y, this.predict(X));
  };
  MultinomialNB.prototype.clone = function () {
    return new MultinomialNB(deepCopyOpts(this._opts));
  };

  // 伯努利樸素貝氏：二元特徵（出現/未出現皆提供資訊）。
  function BernoulliNB(opts) {
    opts = opts || {};
    this.alpha = opts.alpha === undefined ? 1.0 : opts.alpha;
    this.binarize = opts.binarize === undefined ? 0 : opts.binarize;
    this.classes_ = null;
    this.featureLogProb_ = null;
    this.classLogPrior_ = null;
    this._opts = deepCopyOpts(opts);
  }
  BernoulliNB.prototype.fit = function (X, y) {
    var shape = validateXY(X, y);
    this.classes_ = uniqueLabels(y);
    this.featureLogProb_ = [];
    this.classLogPrior_ = [];
    var self = this;
    this.classes_.forEach(function (c) {
      var members = X.filter(function (_, i) { return y[i] === c; });
      self.classLogPrior_.push(Math.log(members.length / shape.n));
      var counts = zeros(shape.d);
      members.forEach(function (row) {
        row.forEach(function (v, j) {
          if (v > self.binarize) counts[j]++;
        });
      });
      self.featureLogProb_.push(counts.map(function (v) {
        var p = (v + self.alpha) / (members.length + 2 * self.alpha);
        return Math.log(p);
      }));
    });
    return this;
  };
  BernoulliNB.prototype._jointLogLikelihood = function (row) {
    var self = this;
    return this.classes_.map(function (_, c) {
      var ll = self.classLogPrior_[c];
      for (var j = 0; j < row.length; j++) {
        var logP = self.featureLogProb_[c][j];
        ll += row[j] > self.binarize
          ? logP
          : Math.log(Math.max(1e-15, 1 - Math.exp(logP)));
      }
      return ll;
    });
  };
  BernoulliNB.prototype.predictProba = function (X) {
    var self = this;
    return X.map(function (row) {
      return softmax(self._jointLogLikelihood(row));
    });
  };
  BernoulliNB.prototype.predict = function (X) {
    var self = this;
    return X.map(function (row) {
      return self.classes_[argmax(self._jointLogLikelihood(row))];
    });
  };
  BernoulliNB.prototype.score = function (X, y) {
    return accuracyScore(y, this.predict(X));
  };
  BernoulliNB.prototype.clone = function () {
    return new BernoulliNB(deepCopyOpts(this._opts));
  };

  // 線性判別分析：共用共變異數，判別函數為線性。
  function LinearDiscriminantAnalysis(opts) {
    opts = opts || {};
    this.regParam = opts.regParam === undefined ? 1e-4 : opts.regParam;
    this.classes_ = null;
    this.means_ = null;
    this.coef_ = null;
    this.intercept_ = null;
    this.priors_ = null;
    this._opts = deepCopyOpts(opts);
  }
  LinearDiscriminantAnalysis.prototype.fit = function (X, y) {
    var shape = validateXY(X, y);
    this.classes_ = uniqueLabels(y);
    this.means_ = [];
    this.priors_ = [];
    var pooled = zeros2(shape.d, shape.d);
    var self = this;
    this.classes_.forEach(function (c) {
      var members = X.filter(function (_, i) { return y[i] === c; });
      var mu = transpose(members).map(mean);
      self.means_.push(mu);
      self.priors_.push(members.length / shape.n);
      members.forEach(function (row) {
        var diff = vecSub(row, mu);
        for (var i = 0; i < shape.d; i++) {
          for (var j = 0; j < shape.d; j++) {
            pooled[i][j] += diff[i] * diff[j];
          }
        }
      });
    });
    var denom = Math.max(1, shape.n - this.classes_.length);
    for (var i = 0; i < shape.d; i++) {
      for (var j = 0; j < shape.d; j++) pooled[i][j] /= denom;
      pooled[i][i] += this.regParam;
    }
    var pooledInv = inverse(pooled);
    this.coef_ = this.means_.map(function (mu) { return matVec(pooledInv, mu); });
    this.intercept_ = this.means_.map(function (mu, c) {
      return -0.5 * dot(mu, matVec(pooledInv, mu)) + Math.log(self.priors_[c]);
    });
    return this;
  };
  LinearDiscriminantAnalysis.prototype.decisionFunction = function (X) {
    var coef = this.coef_;
    var intercept = this.intercept_;
    return X.map(function (row) {
      return coef.map(function (w, c) { return dot(row, w) + intercept[c]; });
    });
  };
  LinearDiscriminantAnalysis.prototype.predictProba = function (X) {
    return this.decisionFunction(X).map(softmax);
  };
  LinearDiscriminantAnalysis.prototype.predict = function (X) {
    var self = this;
    return this.decisionFunction(X).map(function (scores) {
      return self.classes_[argmax(scores)];
    });
  };
  LinearDiscriminantAnalysis.prototype.score = function (X, y) {
    return accuracyScore(y, this.predict(X));
  };
  LinearDiscriminantAnalysis.prototype.clone = function () {
    return new LinearDiscriminantAnalysis(deepCopyOpts(this._opts));
  };

  // 二次判別分析：每類各自共變異數，決策邊界為二次曲線。
  function QuadraticDiscriminantAnalysis(opts) {
    opts = opts || {};
    this.regParam = opts.regParam === undefined ? 1e-4 : opts.regParam;
    this.classes_ = null;
    this.means_ = null;
    this._invCovs = null;
    this._logDets = null;
    this.priors_ = null;
    this._opts = deepCopyOpts(opts);
  }
  QuadraticDiscriminantAnalysis.prototype.fit = function (X, y) {
    var shape = validateXY(X, y);
    this.classes_ = uniqueLabels(y);
    this.means_ = [];
    this._invCovs = [];
    this._logDets = [];
    this.priors_ = [];
    var self = this;
    this.classes_.forEach(function (c) {
      var members = X.filter(function (_, i) { return y[i] === c; });
      var mu = transpose(members).map(mean);
      self.means_.push(mu);
      self.priors_.push(members.length / shape.n);
      var cov = covarianceMatrix(members, true);
      for (var i = 0; i < shape.d; i++) cov[i][i] += self.regParam;
      self._invCovs.push(inverse(cov));
      var det = determinant(cov);
      self._logDets.push(Math.log(Math.max(1e-300, Math.abs(det))));
    });
    return this;
  };
  QuadraticDiscriminantAnalysis.prototype._scores = function (row) {
    var self = this;
    return this.classes_.map(function (_, c) {
      var diff = vecSub(row, self.means_[c]);
      var maha = dot(diff, matVec(self._invCovs[c], diff));
      return -0.5 * (self._logDets[c] + maha) + Math.log(self.priors_[c]);
    });
  };
  QuadraticDiscriminantAnalysis.prototype.predictProba = function (X) {
    var self = this;
    return X.map(function (row) { return softmax(self._scores(row)); });
  };
  QuadraticDiscriminantAnalysis.prototype.predict = function (X) {
    var self = this;
    return X.map(function (row) {
      return self.classes_[argmax(self._scores(row))];
    });
  };
  QuadraticDiscriminantAnalysis.prototype.score = function (X, y) {
    return accuracyScore(y, this.predict(X));
  };
  QuadraticDiscriminantAnalysis.prototype.clone = function () {
    return new QuadraticDiscriminantAnalysis(deepCopyOpts(this._opts));
  };

  /* ==========================================================
     十三、支援向量機 SVM
     - kernel='linear' 且 solver='sgd'：hinge loss 次梯度下降。
     - 其餘：簡化 SMO 解對偶問題（示意：教學版 SMO，
       非 libsvm 等級的最佳化與縮放策略）。
     多類別以 one-vs-rest 組合。
     ========================================================== */

  function kernelFunction(name, gamma, degree, coef0) {
    if (name === 'linear') {
      return function (a, b) { return dot(a, b); };
    }
    if (name === 'poly') {
      return function (a, b) {
        return Math.pow(gamma * dot(a, b) + coef0, degree);
      };
    }
    if (name === 'sigmoid') {
      return function (a, b) {
        return Math.tanh(gamma * dot(a, b) + coef0);
      };
    }
    // 預設 RBF。
    return function (a, b) {
      return Math.exp(-gamma * euclideanSq(a, b));
    };
  }

  // 二元 SMO：labels 為 +1 / -1。回傳 alpha、bias、support 向量索引。
  function smoTrain(X, labels, opts) {
    var n = X.length;
    var C = opts.C;
    var tol = opts.tol || 1e-3;
    var maxPasses = opts.maxPasses || 60;
    var rng = createRng(opts.seed === undefined ? 42 : opts.seed);
    var kernel = opts.kernelFn;
    // 預先計算 kernel 矩陣（教學資料量下可接受）。
    var K = zeros2(n, n);
    for (var i = 0; i < n; i++) {
      for (var j = i; j < n; j++) {
        var v = kernel(X[i], X[j]);
        K[i][j] = v;
        K[j][i] = v;
      }
    }
    var alpha = zeros(n);
    var b = 0;
    function decision(idx) {
      var s = b;
      for (var k = 0; k < n; k++) {
        if (alpha[k] > 0) s += alpha[k] * labels[k] * K[k][idx];
      }
      return s;
    }
    var passes = 0;
    var iter = 0;
    while (passes < maxPasses && iter < 200) {
      iter++;
      var changed = 0;
      for (i = 0; i < n; i++) {
        var Ei = decision(i) - labels[i];
        var violates = (labels[i] * Ei < -tol && alpha[i] < C) ||
          (labels[i] * Ei > tol && alpha[i] > 0);
        if (!violates) continue;
        // 隨機挑第二個乘子（簡化版啟發式）。
        var jIdx = rng.int(n);
        if (jIdx === i) continue;
        var Ej = decision(jIdx) - labels[jIdx];
        var aiOld = alpha[i];
        var ajOld = alpha[jIdx];
        var L;
        var H;
        if (labels[i] !== labels[jIdx]) {
          L = Math.max(0, ajOld - aiOld);
          H = Math.min(C, C + ajOld - aiOld);
        } else {
          L = Math.max(0, aiOld + ajOld - C);
          H = Math.min(C, aiOld + ajOld);
        }
        if (L >= H) continue;
        var eta = 2 * K[i][jIdx] - K[i][i] - K[jIdx][jIdx];
        if (eta >= 0) continue;
        var ajNew = ajOld - labels[jIdx] * (Ei - Ej) / eta;
        ajNew = Math.min(H, Math.max(L, ajNew));
        if (Math.abs(ajNew - ajOld) < 1e-8) continue;
        var aiNew = aiOld + labels[i] * labels[jIdx] * (ajOld - ajNew);
        var b1 = b - Ei -
          labels[i] * (aiNew - aiOld) * K[i][i] -
          labels[jIdx] * (ajNew - ajOld) * K[i][jIdx];
        var b2 = b - Ej -
          labels[i] * (aiNew - aiOld) * K[i][jIdx] -
          labels[jIdx] * (ajNew - ajOld) * K[jIdx][jIdx];
        if (aiNew > 0 && aiNew < C) b = b1;
        else if (ajNew > 0 && ajNew < C) b = b2;
        else b = (b1 + b2) / 2;
        alpha[i] = aiNew;
        alpha[jIdx] = ajNew;
        changed++;
      }
      passes = changed === 0 ? passes + 1 : 0;
    }
    var supportIndices = [];
    for (i = 0; i < n; i++) if (alpha[i] > 1e-8) supportIndices.push(i);
    return { alpha: alpha, bias: b, supportIndices: supportIndices };
  }

  function SVM(opts) {
    opts = opts || {};
    this.C = opts.C === undefined ? 1.0 : opts.C;
    this.kernel = opts.kernel || 'rbf';
    this.gamma = opts.gamma; // 未指定時 fit 時以 1/d 決定
    this.degree = opts.degree || 3;
    this.coef0 = opts.coef0 || 0;
    this.solver = opts.solver || 'smo';
    this.lr = opts.lr || 0.01;
    this.epochs = opts.epochs || 200;
    this.seed = opts.seed === undefined ? 42 : opts.seed;
    this.classes_ = null;
    this._models = null;
    this._opts = deepCopyOpts(opts);
  }
  SVM.prototype.fit = function (X, y) {
    var shape = validateXY(X, y);
    this.classes_ = uniqueLabels(y);
    var gamma = this.gamma === undefined ? 1 / shape.d : this.gamma;
    var kernelFn = kernelFunction(this.kernel, gamma, this.degree, this.coef0);
    this._models = [];
    var self = this;
    this.classes_.forEach(function (c) {
      var labels = y.map(function (label) { return label === c ? 1 : -1; });
      if (self.kernel === 'linear' && self.solver === 'sgd') {
        self._models.push(self._fitLinearSgd(X, labels));
        return;
      }
      var result = smoTrain(X, labels, {
        C: self.C, kernelFn: kernelFn, seed: self.seed
      });
      self._models.push({
        type: 'kernel',
        supportVectors: result.supportIndices.map(function (i) { return X[i].slice(); }),
        supportLabels: result.supportIndices.map(function (i) { return labels[i]; }),
        alphas: result.supportIndices.map(function (i) { return result.alpha[i]; }),
        bias: result.bias,
        kernelFn: kernelFn
      });
    });
    this.supportVectorCounts_ = this._models.map(function (m) {
      return m.type === 'kernel' ? m.supportVectors.length : 0;
    });
    return this;
  };
  SVM.prototype._fitLinearSgd = function (X, labels) {
    var d = X[0].length;
    var w = zeros(d);
    var b = 0;
    var lambda = 1 / (this.C * X.length);
    var rng = createRng(this.seed);
    for (var epoch = 0; epoch < this.epochs; epoch++) {
      var order = rng.permutation(X.length);
      var eta = this.lr / (1 + epoch * 0.02);
      for (var oi = 0; oi < X.length; oi++) {
        var i = order[oi];
        var margin = labels[i] * (dot(X[i], w) + b);
        for (var j = 0; j < d; j++) {
          var grad = lambda * w[j] -
            (margin < 1 ? labels[i] * X[i][j] / X.length : 0);
          w[j] -= eta * grad;
        }
        if (margin < 1) b += eta * labels[i] / X.length;
      }
    }
    return { type: 'linear', coef: w, bias: b };
  };
  SVM.prototype.decisionFunction = function (X) {
    var models = this._models;
    return X.map(function (row) {
      return models.map(function (model) {
        if (model.type === 'linear') return dot(row, model.coef) + model.bias;
        var s = model.bias;
        for (var i = 0; i < model.supportVectors.length; i++) {
          s += model.alphas[i] * model.supportLabels[i] *
            model.kernelFn(model.supportVectors[i], row);
        }
        return s;
      });
    });
  };
  SVM.prototype.predict = function (X) {
    var self = this;
    return this.decisionFunction(X).map(function (scores) {
      return self.classes_[argmax(scores)];
    });
  };
  SVM.prototype.predictProba = function (X) {
    // Platt 式 sigmoid 近似（示意：未做交叉驗證校準）。
    return this.decisionFunction(X).map(function (scores) {
      return softmax(scores);
    });
  };
  SVM.prototype.score = function (X, y) {
    return accuracyScore(y, this.predict(X));
  };
  SVM.prototype.clone = function () { return new SVM(deepCopyOpts(this._opts)); };

  /* ==========================================================
     十四、集成學習：隨機森林、梯度提升、AdaBoost、Bagging、Voting
     ========================================================== */

  function bootstrapIndices(n, rng) {
    var idx = new Array(n);
    for (var i = 0; i < n; i++) idx[i] = rng.int(n);
    return idx;
  }

  function RandomForestClassifier(opts) {
    opts = opts || {};
    this.nEstimators = opts.nEstimators || 100;
    this.maxDepth = opts.maxDepth === undefined ? null : opts.maxDepth;
    this.minSamplesSplit = opts.minSamplesSplit || 2;
    this.minSamplesLeaf = opts.minSamplesLeaf || 1;
    this.maxFeatures = opts.maxFeatures === undefined ? 'sqrt' : opts.maxFeatures;
    this.criterion = opts.criterion || 'gini';
    this.bootstrap = opts.bootstrap !== false;
    this.seed = opts.seed === undefined ? 42 : opts.seed;
    this.classes_ = null;
    this.estimators_ = [];
    this.featureImportances_ = null;
    this.oobScore_ = null;
    this._opts = deepCopyOpts(opts);
  }
  RandomForestClassifier.prototype.fit = function (X, y) {
    var shape = validateXY(X, y);
    this.classes_ = uniqueLabels(y);
    var rng = createRng(this.seed);
    this.estimators_ = [];
    var importances = zeros(shape.d);
    var oobVotes = zeros2(shape.n, this.classes_.length);
    var oobCounts = zeros(shape.n);
    var classIndex = {};
    this.classes_.forEach(function (c, i) { classIndex[String(c)] = i; });
    for (var t = 0; t < this.nEstimators; t++) {
      var treeSeed = rng.int(4294967296);
      var idx = this.bootstrap
        ? bootstrapIndices(shape.n, rng)
        : range(shape.n);
      var inBag = {};
      idx.forEach(function (i) { inBag[i] = true; });
      var tree = new DecisionTreeClassifier({
        maxDepth: this.maxDepth,
        minSamplesSplit: this.minSamplesSplit,
        minSamplesLeaf: this.minSamplesLeaf,
        maxFeatures: this.maxFeatures,
        criterion: this.criterion,
        seed: treeSeed
      });
      tree.fit(
        idx.map(function (i) { return X[i]; }),
        idx.map(function (i) { return y[i]; })
      );
      this.estimators_.push(tree);
      tree.featureImportances_.forEach(function (v, j) {
        importances[j] += v / this.nEstimators;
      }.bind(this));
      if (this.bootstrap) {
        for (var i = 0; i < shape.n; i++) {
          if (inBag[i]) continue;
          var proba = tree.predictProba([X[i]])[0];
          // 樹的 classes_ 可能缺少某些類別，需對齊。
          tree.classes_.forEach(function (c, ci) {
            oobVotes[i][classIndex[String(c)]] += proba[ci];
          });
          oobCounts[i]++;
        }
      }
    }
    var impSum = importances.reduce(function (a, b) { return a + b; }, 0);
    this.featureImportances_ = impSum > 0
      ? importances.map(function (v) { return v / impSum; })
      : importances;
    if (this.bootstrap) {
      var correct = 0;
      var counted = 0;
      for (var i2 = 0; i2 < shape.n; i2++) {
        if (oobCounts[i2] === 0) continue;
        counted++;
        if (this.classes_[argmax(oobVotes[i2])] === y[i2]) correct++;
      }
      this.oobScore_ = counted ? correct / counted : null;
    }
    return this;
  };
  RandomForestClassifier.prototype.predictProba = function (X) {
    var classIndex = {};
    this.classes_.forEach(function (c, i) { classIndex[String(c)] = i; });
    var self = this;
    return X.map(function (row) {
      var votes = zeros(self.classes_.length);
      self.estimators_.forEach(function (tree) {
        var proba = tree.predictProba([row])[0];
        tree.classes_.forEach(function (c, ci) {
          votes[classIndex[String(c)]] += proba[ci] / self.estimators_.length;
        });
      });
      return votes;
    });
  };
  RandomForestClassifier.prototype.predict = function (X) {
    var self = this;
    return this.predictProba(X).map(function (proba) {
      return self.classes_[argmax(proba)];
    });
  };
  RandomForestClassifier.prototype.score = function (X, y) {
    return accuracyScore(y, this.predict(X));
  };
  RandomForestClassifier.prototype.clone = function () {
    return new RandomForestClassifier(deepCopyOpts(this._opts));
  };

  function RandomForestRegressor(opts) {
    opts = opts || {};
    this.nEstimators = opts.nEstimators || 100;
    this.maxDepth = opts.maxDepth === undefined ? null : opts.maxDepth;
    this.minSamplesSplit = opts.minSamplesSplit || 2;
    this.minSamplesLeaf = opts.minSamplesLeaf || 1;
    this.maxFeatures = opts.maxFeatures === undefined ? 1.0 : opts.maxFeatures;
    this.bootstrap = opts.bootstrap !== false;
    this.seed = opts.seed === undefined ? 42 : opts.seed;
    this.estimators_ = [];
    this.featureImportances_ = null;
    this.oobScore_ = null;
    this._opts = deepCopyOpts(opts);
  }
  RandomForestRegressor.prototype.fit = function (X, y) {
    var shape = validateXY(X, y);
    var rng = createRng(this.seed);
    this.estimators_ = [];
    var importances = zeros(shape.d);
    var oobSum = zeros(shape.n);
    var oobCounts = zeros(shape.n);
    for (var t = 0; t < this.nEstimators; t++) {
      var idx = this.bootstrap
        ? bootstrapIndices(shape.n, rng)
        : range(shape.n);
      var inBag = {};
      idx.forEach(function (i) { inBag[i] = true; });
      var tree = new DecisionTreeRegressor({
        maxDepth: this.maxDepth,
        minSamplesSplit: this.minSamplesSplit,
        minSamplesLeaf: this.minSamplesLeaf,
        maxFeatures: this.maxFeatures,
        seed: rng.int(4294967296)
      });
      tree.fit(
        idx.map(function (i) { return X[i]; }),
        idx.map(function (i) { return y[i]; })
      );
      this.estimators_.push(tree);
      tree.featureImportances_.forEach(function (v, j) {
        importances[j] += v / this.nEstimators;
      }.bind(this));
      if (this.bootstrap) {
        for (var i = 0; i < shape.n; i++) {
          if (inBag[i]) continue;
          oobSum[i] += tree.predict([X[i]])[0];
          oobCounts[i]++;
        }
      }
    }
    var impSum = importances.reduce(function (a, b) { return a + b; }, 0);
    this.featureImportances_ = impSum > 0
      ? importances.map(function (v) { return v / impSum; })
      : importances;
    if (this.bootstrap) {
      var oobPred = [];
      var oobTrue = [];
      for (var i2 = 0; i2 < shape.n; i2++) {
        if (oobCounts[i2] === 0) continue;
        oobPred.push(oobSum[i2] / oobCounts[i2]);
        oobTrue.push(y[i2]);
      }
      this.oobScore_ = oobTrue.length ? r2Score(oobTrue, oobPred) : null;
    }
    return this;
  };
  RandomForestRegressor.prototype.predict = function (X) {
    var trees = this.estimators_;
    return X.map(function (row) {
      var sum = 0;
      trees.forEach(function (tree) { sum += tree.predict([row])[0]; });
      return sum / trees.length;
    });
  };
  RandomForestRegressor.prototype.score = function (X, y) {
    return r2Score(y, this.predict(X));
  };
  RandomForestRegressor.prototype.clone = function () {
    return new RandomForestRegressor(deepCopyOpts(this._opts));
  };

  // 梯度提升迴歸：對殘差依序擬合淺樹，學習率縮放。
  function GradientBoostingRegressor(opts) {
    opts = opts || {};
    this.nEstimators = opts.nEstimators || 100;
    this.learningRate = opts.learningRate || 0.1;
    this.maxDepth = opts.maxDepth === undefined ? 3 : opts.maxDepth;
    this.minSamplesLeaf = opts.minSamplesLeaf || 1;
    this.subsample = opts.subsample || 1.0;
    this.loss = opts.loss || 'squared';
    this.seed = opts.seed === undefined ? 42 : opts.seed;
    this.init_ = 0;
    this.estimators_ = [];
    this.trainLossHistory_ = [];
    this._opts = deepCopyOpts(opts);
  }
  GradientBoostingRegressor.prototype.fit = function (X, y) {
    var shape = validateXY(X, y);
    var rng = createRng(this.seed);
    this.init_ = this.loss === 'absolute' ? median(y) : mean(y);
    var pred = full(shape.n, this.init_);
    this.estimators_ = [];
    this.trainLossHistory_ = [];
    for (var t = 0; t < this.nEstimators; t++) {
      var residuals = y.map(function (v, i) {
        var r = v - pred[i];
        if (this.loss === 'absolute') return Math.sign(r);
        if (this.loss === 'huber') return Math.max(-1, Math.min(1, r));
        return r;
      }.bind(this));
      var idx = range(shape.n);
      if (this.subsample < 1) {
        idx = rng.sample(idx, Math.floor(shape.n * this.subsample));
      }
      var tree = new DecisionTreeRegressor({
        maxDepth: this.maxDepth,
        minSamplesLeaf: this.minSamplesLeaf,
        seed: rng.int(4294967296)
      });
      tree.fit(
        idx.map(function (i) { return X[i]; }),
        idx.map(function (i) { return residuals[i]; })
      );
      this.estimators_.push(tree);
      var update = tree.predict(X);
      for (var i = 0; i < shape.n; i++) {
        pred[i] += this.learningRate * update[i];
      }
      if (t % 10 === 0 || t === this.nEstimators - 1) {
        this.trainLossHistory_.push({
          iteration: t + 1, mse: meanSquaredError(y, pred)
        });
      }
    }
    return this;
  };
  GradientBoostingRegressor.prototype.predict = function (X) {
    var self = this;
    return X.map(function (row) {
      var s = self.init_;
      self.estimators_.forEach(function (tree) {
        s += self.learningRate * tree.predict([row])[0];
      });
      return s;
    });
  };
  GradientBoostingRegressor.prototype.score = function (X, y) {
    return r2Score(y, this.predict(X));
  };
  GradientBoostingRegressor.prototype.clone = function () {
    return new GradientBoostingRegressor(deepCopyOpts(this._opts));
  };

  function collectLeaves(node, out) {
    if (node.isLeaf) {
      out.push(node);
      return out;
    }
    collectLeaves(node.left, out);
    collectLeaves(node.right, out);
    return out;
  }

  // 梯度提升分類：多項式 softmax 提升（每輪每類一棵樹），
  // 葉節點值以 Newton 步長修正（Friedman 1999 的近似式）。
  function GradientBoostingClassifier(opts) {
    opts = opts || {};
    this.nEstimators = opts.nEstimators || 100;
    this.learningRate = opts.learningRate || 0.1;
    this.maxDepth = opts.maxDepth === undefined ? 3 : opts.maxDepth;
    this.minSamplesLeaf = opts.minSamplesLeaf || 1;
    this.subsample = opts.subsample || 1.0;
    this.seed = opts.seed === undefined ? 42 : opts.seed;
    this.classes_ = null;
    this.init_ = null;
    this.estimators_ = [];
    this.trainLossHistory_ = [];
    this._opts = deepCopyOpts(opts);
  }
  GradientBoostingClassifier.prototype.fit = function (X, y) {
    var shape = validateXY(X, y);
    this.classes_ = uniqueLabels(y);
    var C = this.classes_.length;
    var index = {};
    this.classes_.forEach(function (c, i) { index[String(c)] = i; });
    var yIdx = y.map(function (label) { return index[String(label)]; });
    var counts = labelCounts(y);
    this.init_ = this.classes_.map(function (c) {
      return Math.log(counts[String(c)] / shape.n);
    });
    var scores = X.map(function () { return this.init_.slice(); }.bind(this));
    var rng = createRng(this.seed);
    this.estimators_ = [];
    this.trainLossHistory_ = [];
    for (var t = 0; t < this.nEstimators; t++) {
      var probs = scores.map(softmax);
      var roundTrees = [];
      for (var c = 0; c < C; c++) {
        var residuals = yIdx.map(function (label, i) {
          return (label === c ? 1 : 0) - probs[i][c];
        });
        var idx = range(shape.n);
        if (this.subsample < 1) {
          idx = rng.sample(idx, Math.floor(shape.n * this.subsample));
        }
        var tree = new DecisionTreeRegressor({
          maxDepth: this.maxDepth,
          minSamplesLeaf: this.minSamplesLeaf,
          seed: rng.int(4294967296)
        });
        tree.fit(
          idx.map(function (i) { return X[i]; }),
          idx.map(function (i) { return residuals[i]; })
        );
        // Newton 葉值修正：gamma = ((C-1)/C) * sum(r) / sum(|r|(1-|r|))
        var leaves = collectLeaves(tree.root_, []);
        var leafStats = {};
        leaves.forEach(function (leaf) {
          leafStats[leaf.id] = { sumR: 0, sumDenom: 0 };
        });
        for (var i = 0; i < shape.n; i++) {
          var leaf = treePredictNode(tree.root_, X[i]);
          var r = residuals[i];
          leafStats[leaf.id].sumR += r;
          leafStats[leaf.id].sumDenom += Math.abs(r) * (1 - Math.abs(r));
        }
        leaves.forEach(function (leafNode) {
          var stats = leafStats[leafNode.id];
          leafNode.value = stats.sumDenom < EPS
            ? 0
            : ((C - 1) / C) * stats.sumR / stats.sumDenom;
        });
        roundTrees.push(tree);
        var update = tree.predict(X);
        for (var i2 = 0; i2 < shape.n; i2++) {
          scores[i2][c] += this.learningRate * update[i2];
        }
      }
      this.estimators_.push(roundTrees);
      if (t % 10 === 0 || t === this.nEstimators - 1) {
        var currentProbs = scores.map(softmax);
        this.trainLossHistory_.push({
          iteration: t + 1,
          logLoss: logLoss(y, currentProbs, this.classes_)
        });
      }
    }
    return this;
  };
  GradientBoostingClassifier.prototype.decisionFunction = function (X) {
    var self = this;
    return X.map(function (row) {
      var scores = self.init_.slice();
      self.estimators_.forEach(function (roundTrees) {
        roundTrees.forEach(function (tree, c) {
          scores[c] += self.learningRate * tree.predict([row])[0];
        });
      });
      return scores;
    });
  };
  GradientBoostingClassifier.prototype.predictProba = function (X) {
    return this.decisionFunction(X).map(softmax);
  };
  GradientBoostingClassifier.prototype.predict = function (X) {
    var self = this;
    return this.decisionFunction(X).map(function (scores) {
      return self.classes_[argmax(scores)];
    });
  };
  GradientBoostingClassifier.prototype.score = function (X, y) {
    return accuracyScore(y, this.predict(X));
  };
  GradientBoostingClassifier.prototype.clone = function () {
    return new GradientBoostingClassifier(deepCopyOpts(this._opts));
  };

  // AdaBoost（SAMME 離散版）：決策樹樁 + 樣本權重重分配。
  function AdaBoostClassifier(opts) {
    opts = opts || {};
    this.nEstimators = opts.nEstimators || 50;
    this.learningRate = opts.learningRate || 1.0;
    this.maxDepth = opts.maxDepth === undefined ? 1 : opts.maxDepth;
    this.seed = opts.seed === undefined ? 42 : opts.seed;
    this.classes_ = null;
    this.estimators_ = [];
    this.estimatorWeights_ = [];
    this.estimatorErrors_ = [];
    this._opts = deepCopyOpts(opts);
  }
  AdaBoostClassifier.prototype.fit = function (X, y) {
    var shape = validateXY(X, y);
    this.classes_ = uniqueLabels(y);
    var C = this.classes_.length;
    var weights = full(shape.n, 1 / shape.n);
    var rng = createRng(this.seed);
    this.estimators_ = [];
    this.estimatorWeights_ = [];
    this.estimatorErrors_ = [];
    for (var t = 0; t < this.nEstimators; t++) {
      var tree = new DecisionTreeClassifier({
        maxDepth: this.maxDepth,
        seed: rng.int(4294967296)
      });
      tree.fit(X, y, weights);
      var pred = tree.predict(X);
      var err = 0;
      for (var i = 0; i < shape.n; i++) {
        if (pred[i] !== y[i]) err += weights[i];
      }
      err = Math.min(Math.max(err, 1e-12), 1 - 1e-12);
      if (err >= 1 - 1 / C && t > 0) break;
      var alpha = this.learningRate *
        (Math.log((1 - err) / err) + Math.log(C - 1));
      this.estimators_.push(tree);
      this.estimatorWeights_.push(alpha);
      this.estimatorErrors_.push(err);
      var total = 0;
      for (i = 0; i < shape.n; i++) {
        if (pred[i] !== y[i]) weights[i] *= Math.exp(alpha);
        total += weights[i];
      }
      weights = weights.map(function (w) { return w / total; });
      if (err < 1e-10) break;
    }
    return this;
  };
  AdaBoostClassifier.prototype.predictProba = function (X) {
    var classIndex = {};
    this.classes_.forEach(function (c, i) { classIndex[String(c)] = i; });
    var self = this;
    return X.map(function (row) {
      var votes = zeros(self.classes_.length);
      self.estimators_.forEach(function (tree, t) {
        var pred = tree.predict([row])[0];
        votes[classIndex[String(pred)]] += self.estimatorWeights_[t];
      });
      var total = votes.reduce(function (a, b) { return a + b; }, 0);
      if (total <= 0) return votes.map(function () { return 1 / votes.length; });
      return votes.map(function (v) { return v / total; });
    });
  };
  AdaBoostClassifier.prototype.predict = function (X) {
    var self = this;
    return this.predictProba(X).map(function (proba) {
      return self.classes_[argmax(proba)];
    });
  };
  AdaBoostClassifier.prototype.score = function (X, y) {
    return accuracyScore(y, this.predict(X));
  };
  AdaBoostClassifier.prototype.clone = function () {
    return new AdaBoostClassifier(deepCopyOpts(this._opts));
  };

  // Bagging：任意基底模型工廠 + bootstrap 聚合（分類/迴歸自動判斷）。
  function BaggingClassifier(opts) {
    opts = opts || {};
    this.baseFactory = opts.baseFactory || function () {
      return new DecisionTreeClassifier();
    };
    this.nEstimators = opts.nEstimators || 20;
    this.maxSamples = opts.maxSamples || 1.0;
    this.seed = opts.seed === undefined ? 42 : opts.seed;
    this.classes_ = null;
    this.estimators_ = [];
    this.oobScore_ = null;
    this._opts = opts;
  }
  BaggingClassifier.prototype.fit = function (X, y) {
    var shape = validateXY(X, y);
    this.classes_ = uniqueLabels(y);
    var rng = createRng(this.seed);
    var sampleSize = this.maxSamples < 1
      ? Math.floor(shape.n * this.maxSamples)
      : Math.floor(this.maxSamples);
    this.estimators_ = [];
    var oobVotes = zeros2(shape.n, this.classes_.length);
    var oobCounts = zeros(shape.n);
    var classIndex = {};
    this.classes_.forEach(function (c, i) { classIndex[String(c)] = i; });
    for (var t = 0; t < this.nEstimators; t++) {
      var idx = [];
      var inBag = {};
      for (var s = 0; s < sampleSize; s++) {
        var pick = rng.int(shape.n);
        idx.push(pick);
        inBag[pick] = true;
      }
      var model = this.baseFactory();
      model.fit(
        idx.map(function (i) { return X[i]; }),
        idx.map(function (i) { return y[i]; })
      );
      this.estimators_.push(model);
      for (var i = 0; i < shape.n; i++) {
        if (inBag[i]) continue;
        var pred = model.predict([X[i]])[0];
        oobVotes[i][classIndex[String(pred)]]++;
        oobCounts[i]++;
      }
    }
    var correct = 0;
    var counted = 0;
    for (var i2 = 0; i2 < shape.n; i2++) {
      if (!oobCounts[i2]) continue;
      counted++;
      if (this.classes_[argmax(oobVotes[i2])] === y[i2]) correct++;
    }
    this.oobScore_ = counted ? correct / counted : null;
    return this;
  };
  BaggingClassifier.prototype.predictProba = function (X) {
    var classIndex = {};
    this.classes_.forEach(function (c, i) { classIndex[String(c)] = i; });
    var self = this;
    return X.map(function (row) {
      var votes = zeros(self.classes_.length);
      self.estimators_.forEach(function (model) {
        if (model.predictProba) {
          var proba = model.predictProba([row])[0];
          model.classes_.forEach(function (c, ci) {
            votes[classIndex[String(c)]] += proba[ci];
          });
        } else {
          votes[classIndex[String(model.predict([row])[0])]]++;
        }
      });
      var total = votes.reduce(function (a, b) { return a + b; }, 0) || 1;
      return votes.map(function (v) { return v / total; });
    });
  };
  BaggingClassifier.prototype.predict = function (X) {
    var self = this;
    return this.predictProba(X).map(function (proba) {
      return self.classes_[argmax(proba)];
    });
  };
  BaggingClassifier.prototype.score = function (X, y) {
    return accuracyScore(y, this.predict(X));
  };
  BaggingClassifier.prototype.clone = function () {
    return new BaggingClassifier(this._opts);
  };

  // Voting：多個異質模型硬投票/軟投票（機率平均）。
  function VotingClassifier(opts) {
    opts = opts || {};
    this.estimators = opts.estimators || [];
    this.voting = opts.voting || 'soft';
    this.weights = opts.weights || null;
    this.classes_ = null;
    this._opts = opts;
  }
  VotingClassifier.prototype.fit = function (X, y) {
    validateXY(X, y);
    this.classes_ = uniqueLabels(y);
    this.estimators.forEach(function (entry) {
      var model = Array.isArray(entry) ? entry[1] : entry;
      model.fit(X, y);
    });
    return this;
  };
  VotingClassifier.prototype._models = function () {
    return this.estimators.map(function (entry) {
      return Array.isArray(entry) ? entry[1] : entry;
    });
  };
  VotingClassifier.prototype.predictProba = function (X) {
    var classIndex = {};
    this.classes_.forEach(function (c, i) { classIndex[String(c)] = i; });
    var models = this._models();
    var weights = this.weights || ones(models.length);
    var self = this;
    return X.map(function (row) {
      var votes = zeros(self.classes_.length);
      var totalWeight = 0;
      models.forEach(function (model, m) {
        totalWeight += weights[m];
        if (self.voting === 'soft' && model.predictProba) {
          var proba = model.predictProba([row])[0];
          model.classes_.forEach(function (c, ci) {
            votes[classIndex[String(c)]] += weights[m] * proba[ci];
          });
        } else {
          votes[classIndex[String(model.predict([row])[0])]] += weights[m];
        }
      });
      return votes.map(function (v) { return v / totalWeight; });
    });
  };
  VotingClassifier.prototype.predict = function (X) {
    var self = this;
    return this.predictProba(X).map(function (proba) {
      return self.classes_[argmax(proba)];
    });
  };
  VotingClassifier.prototype.score = function (X, y) {
    return accuracyScore(y, this.predict(X));
  };
  VotingClassifier.prototype.clone = function () {
    var cloned = this.estimators.map(function (entry) {
      if (Array.isArray(entry)) return [entry[0], entry[1].clone()];
      return entry.clone();
    });
    return new VotingClassifier({
      estimators: cloned, voting: this.voting, weights: this.weights
    });
  };

  /* ==========================================================
     十五、分群：KMeans、DBSCAN、階層式、Gaussian Mixture、MeanShift
     ========================================================== */

  function kmeansPlusPlusInit(X, k, rng) {
    var n = X.length;
    var centers = [X[rng.int(n)].slice()];
    var distSq = X.map(function (row) { return euclideanSq(row, centers[0]); });
    while (centers.length < k) {
      var total = distSq.reduce(function (a, b) { return a + b; }, 0);
      var nextIdx;
      if (total < EPS) {
        nextIdx = rng.int(n);
      } else {
        var r = rng.next() * total;
        nextIdx = 0;
        while (nextIdx < n - 1 && r > distSq[nextIdx]) {
          r -= distSq[nextIdx];
          nextIdx++;
        }
      }
      centers.push(X[nextIdx].slice());
      for (var i = 0; i < n; i++) {
        var d = euclideanSq(X[i], centers[centers.length - 1]);
        if (d < distSq[i]) distSq[i] = d;
      }
    }
    return centers;
  }

  function KMeans(opts) {
    opts = opts || {};
    this.k = opts.k || opts.nClusters || 3;
    this.maxIter = opts.maxIter || 300;
    this.nInit = opts.nInit || 10;
    this.tol = opts.tol || 1e-6;
    this.init = opts.init || 'k-means++';
    this.seed = opts.seed === undefined ? 42 : opts.seed;
    this.clusterCenters_ = null;
    this.labels_ = null;
    this.inertia_ = null;
    this.nIter_ = 0;
    this._opts = deepCopyOpts(opts);
  }
  KMeans.prototype._singleRun = function (X, rng) {
    var n = X.length;
    var d = X[0].length;
    var centers;
    if (Array.isArray(this.init)) {
      centers = this.init.map(function (c) { return c.slice(); });
    } else if (this.init === 'random') {
      centers = rng.sample(X, this.k).map(function (row) { return row.slice(); });
    } else {
      centers = kmeansPlusPlusInit(X, this.k, rng);
    }
    var labels = zeros(n);
    var iter = 0;
    for (iter = 0; iter < this.maxIter; iter++) {
      // 指派步驟：每點歸最近中心。
      var changed = false;
      for (var i = 0; i < n; i++) {
        var best = 0;
        var bestDist = Infinity;
        for (var c = 0; c < this.k; c++) {
          var dist = euclideanSq(X[i], centers[c]);
          if (dist < bestDist) {
            bestDist = dist;
            best = c;
          }
        }
        if (labels[i] !== best) changed = true;
        labels[i] = best;
      }
      // 更新步驟：中心移到群平均；空群以最遠點重新播種。
      var sums = zeros2(this.k, d);
      var counts = zeros(this.k);
      for (i = 0; i < n; i++) {
        counts[labels[i]]++;
        for (var j = 0; j < d; j++) sums[labels[i]][j] += X[i][j];
      }
      var shift = 0;
      for (c = 0; c < this.k; c++) {
        var newCenter;
        if (counts[c] === 0) {
          var farIdx = 0;
          var farDist = -1;
          for (i = 0; i < n; i++) {
            var dd = euclideanSq(X[i], centers[labels[i]]);
            if (dd > farDist) {
              farDist = dd;
              farIdx = i;
            }
          }
          newCenter = X[farIdx].slice();
        } else {
          newCenter = sums[c].map(function (v) { return v / counts[c]; });
        }
        shift += euclideanSq(newCenter, centers[c]);
        centers[c] = newCenter;
      }
      if (!changed || shift < this.tol) {
        iter++;
        break;
      }
    }
    var inertia = 0;
    for (var i2 = 0; i2 < n; i2++) {
      inertia += euclideanSq(X[i2], centers[labels[i2]]);
    }
    return { centers: centers, labels: labels, inertia: inertia, nIter: iter };
  };
  KMeans.prototype.fit = function (X) {
    validateXY(X);
    var rng = createRng(this.seed);
    var best = null;
    var runs = Array.isArray(this.init) ? 1 : this.nInit;
    for (var r = 0; r < runs; r++) {
      var result = this._singleRun(X, rng.derive());
      if (!best || result.inertia < best.inertia) best = result;
    }
    this.clusterCenters_ = best.centers;
    this.labels_ = best.labels;
    this.inertia_ = best.inertia;
    this.nIter_ = best.nIter;
    return this;
  };
  KMeans.prototype.predict = function (X) {
    var centers = this.clusterCenters_;
    return X.map(function (row) {
      var best = 0;
      var bestDist = Infinity;
      centers.forEach(function (center, c) {
        var dist = euclideanSq(row, center);
        if (dist < bestDist) {
          bestDist = dist;
          best = c;
        }
      });
      return best;
    });
  };
  KMeans.prototype.fitPredict = function (X) {
    return this.fit(X).labels_;
  };
  KMeans.prototype.transform = function (X) {
    var centers = this.clusterCenters_;
    return X.map(function (row) {
      return centers.map(function (center) { return euclidean(row, center); });
    });
  };
  KMeans.prototype.score = function (X) {
    var labels = this.predict(X);
    var inertia = 0;
    for (var i = 0; i < X.length; i++) {
      inertia += euclideanSq(X[i], this.clusterCenters_[labels[i]]);
    }
    return -inertia;
  };
  KMeans.prototype.clone = function () {
    return new KMeans(deepCopyOpts(this._opts));
  };

  // 肘部法則輔助：不同 k 的 inertia 與輪廓係數。
  function kmeansElbow(X, kRange, opts) {
    opts = opts || {};
    return kRange.map(function (k) {
      var model = new KMeans({
        k: k, seed: opts.seed === undefined ? 42 : opts.seed,
        nInit: opts.nInit || 5
      }).fit(X);
      return {
        k: k,
        inertia: model.inertia_,
        silhouette: k > 1 ? silhouetteScore(X, model.labels_) : 0
      };
    });
  }

  // DBSCAN：密度分群，噪聲標記為 -1。
  function DBSCAN(opts) {
    opts = opts || {};
    this.eps = opts.eps === undefined ? 0.5 : opts.eps;
    this.minSamples = opts.minSamples || 5;
    this.metric = opts.metric || 'euclidean';
    this.labels_ = null;
    this.coreSampleIndices_ = [];
    this.nClusters_ = 0;
    this._opts = deepCopyOpts(opts);
  }
  DBSCAN.prototype.fit = function (X) {
    validateXY(X);
    var n = X.length;
    var dist = pairwiseDistances(X, null, this.metric);
    var neighbors = [];
    var i, j;
    for (i = 0; i < n; i++) {
      var list = [];
      for (j = 0; j < n; j++) {
        if (dist[i][j] <= this.eps) list.push(j);
      }
      neighbors.push(list);
    }
    var isCore = neighbors.map(function (list) {
      return list.length >= this.minSamples;
    }.bind(this));
    this.coreSampleIndices_ = range(n).filter(function (idx) { return isCore[idx]; });
    var labels = full(n, -1);
    var visited = full(n, false);
    var clusterId = 0;
    for (i = 0; i < n; i++) {
      if (visited[i]) continue;
      visited[i] = true;
      if (!isCore[i]) continue; // 暫定噪聲，之後可能被吸收為邊界點
      labels[i] = clusterId;
      var queue = neighbors[i].slice();
      while (queue.length) {
        var current = queue.shift();
        if (!visited[current]) {
          visited[current] = true;
          if (isCore[current]) {
            neighbors[current].forEach(function (nb) {
              if (queue.indexOf(nb) < 0) queue.push(nb);
            });
          }
        }
        if (labels[current] === -1) labels[current] = clusterId;
      }
      clusterId++;
    }
    this.labels_ = labels;
    this.nClusters_ = clusterId;
    return this;
  };
  DBSCAN.prototype.fitPredict = function (X) {
    return this.fit(X).labels_;
  };
  DBSCAN.prototype.clone = function () {
    return new DBSCAN(deepCopyOpts(this._opts));
  };

  // 階層式凝聚分群：single / complete / average / ward 連結。
  function AgglomerativeClustering(opts) {
    opts = opts || {};
    this.nClusters = opts.nClusters || 2;
    this.linkage = opts.linkage || 'ward';
    this.labels_ = null;
    this.mergeHistory_ = [];
    this._opts = deepCopyOpts(opts);
  }
  AgglomerativeClustering.prototype.fit = function (X) {
    validateXY(X);
    var n = X.length;
    var clusters = range(n).map(function (i) { return [i]; });
    var linkage = this.linkage;
    this.mergeHistory_ = [];
    function centroid(members) {
      return transpose(members.map(function (i) { return X[i]; })).map(mean);
    }
    function clusterDistance(A, B) {
      var i, j;
      if (linkage === 'ward') {
        var ca = centroid(A);
        var cb = centroid(B);
        return (A.length * B.length) / (A.length + B.length) *
          euclideanSq(ca, cb);
      }
      var best = linkage === 'single' ? Infinity : 0;
      var sum = 0;
      var count = 0;
      for (i = 0; i < A.length; i++) {
        for (j = 0; j < B.length; j++) {
          var d = euclidean(X[A[i]], X[B[j]]);
          if (linkage === 'single') best = Math.min(best, d);
          else if (linkage === 'complete') best = Math.max(best, d);
          sum += d;
          count++;
        }
      }
      if (linkage === 'average') return sum / count;
      return best;
    }
    while (clusters.length > this.nClusters) {
      var bestI = 0;
      var bestJ = 1;
      var bestDist = Infinity;
      for (var i = 0; i < clusters.length; i++) {
        for (var j = i + 1; j < clusters.length; j++) {
          var d = clusterDistance(clusters[i], clusters[j]);
          if (d < bestDist) {
            bestDist = d;
            bestI = i;
            bestJ = j;
          }
        }
      }
      this.mergeHistory_.push({
        leftSize: clusters[bestI].length,
        rightSize: clusters[bestJ].length,
        distance: bestDist,
        remainingClusters: clusters.length - 1
      });
      var merged = clusters[bestI].concat(clusters[bestJ]);
      clusters.splice(bestJ, 1);
      clusters.splice(bestI, 1);
      clusters.push(merged);
    }
    this.labels_ = zeros(n);
    clusters.forEach(function (members, c) {
      members.forEach(function (i) { this.labels_[i] = c; }.bind(this));
    }.bind(this));
    return this;
  };
  AgglomerativeClustering.prototype.fitPredict = function (X) {
    return this.fit(X).labels_;
  };
  AgglomerativeClustering.prototype.clone = function () {
    return new AgglomerativeClustering(deepCopyOpts(this._opts));
  };

  // 高斯混合模型（EM）：covarianceType = full / diag / spherical。
  function GaussianMixture(opts) {
    opts = opts || {};
    this.nComponents = opts.nComponents || 2;
    this.covarianceType = opts.covarianceType || 'full';
    this.maxIter = opts.maxIter || 200;
    this.tol = opts.tol || 1e-6;
    this.regCovar = opts.regCovar === undefined ? 1e-6 : opts.regCovar;
    this.seed = opts.seed === undefined ? 42 : opts.seed;
    this.weights_ = null;
    this.means_ = null;
    this.covariances_ = null;
    this.lowerBoundHistory_ = [];
    this._opts = deepCopyOpts(opts);
  }
  GaussianMixture.prototype._regularize = function (cov) {
    var d = cov.length;
    var out = cloneMat(cov);
    for (var i = 0; i < d; i++) out[i][i] += this.regCovar;
    if (this.covarianceType === 'diag') {
      for (i = 0; i < d; i++) {
        for (var j = 0; j < d; j++) if (i !== j) out[i][j] = 0;
      }
    } else if (this.covarianceType === 'spherical') {
      var avg = 0;
      for (i = 0; i < d; i++) avg += out[i][i];
      avg /= d;
      out = zeros2(d, d);
      for (i = 0; i < d; i++) out[i][i] = avg;
    }
    return out;
  };
  GaussianMixture.prototype._logGaussian = function (X, means, covs) {
    var d = X[0].length;
    var self = this;
    return X.map(function (row) {
      return means.map(function (mu, c) {
        var cov = covs[c];
        var inv = inverse(cov);
        var det = determinant(cov);
        var diff = vecSub(row, mu);
        var maha = dot(diff, matVec(inv, diff));
        return -0.5 * (d * Math.log(2 * PI) +
          Math.log(Math.max(1e-300, Math.abs(det))) + maha);
      });
    });
  };
  GaussianMixture.prototype.fit = function (X) {
    var shape = validateXY(X);
    var K = this.nComponents;
    var d = shape.d;
    // 以 KMeans 初始化，EM 收斂更快更穩。
    var km = new KMeans({ k: K, seed: this.seed, nInit: 3 }).fit(X);
    var means = km.clusterCenters_.map(function (c) { return c.slice(); });
    var weights = zeros(K);
    var covs = [];
    var c, i, j;
    for (c = 0; c < K; c++) {
      var members = X.filter(function (_, idx) { return km.labels_[idx] === c; });
      weights[c] = Math.max(members.length, 1) / shape.n;
      var cov = members.length > 1
        ? covarianceMatrix(members, true)
        : eye(d);
      covs.push(this._regularize(cov));
    }
    this.lowerBoundHistory_ = [];
    var prevLogLik = -Infinity;
    for (var iter = 0; iter < this.maxIter; iter++) {
      // E 步：責任值（responsibilities）。
      var logProb = this._logGaussian(X, means, covs);
      var resp = zeros2(shape.n, K);
      var logLik = 0;
      for (i = 0; i < shape.n; i++) {
        var weighted = logProb[i].map(function (lp, c2) {
          return lp + Math.log(Math.max(1e-300, weights[c2]));
        });
        var lse = logSumExp(weighted);
        logLik += lse;
        for (c = 0; c < K; c++) resp[i][c] = Math.exp(weighted[c] - lse);
      }
      logLik /= shape.n;
      this.lowerBoundHistory_.push(logLik);
      if (Math.abs(logLik - prevLogLik) < this.tol) {
        prevLogLik = logLik;
        break;
      }
      prevLogLik = logLik;
      // M 步：更新權重、均值、共變異數。
      for (c = 0; c < K; c++) {
        var Nk = 0;
        for (i = 0; i < shape.n; i++) Nk += resp[i][c];
        Nk = Math.max(Nk, 1e-10);
        weights[c] = Nk / shape.n;
        var mu = zeros(d);
        for (i = 0; i < shape.n; i++) {
          for (j = 0; j < d; j++) mu[j] += resp[i][c] * X[i][j];
        }
        mu = mu.map(function (v) { return v / Nk; });
        means[c] = mu;
        var covNew = zeros2(d, d);
        for (i = 0; i < shape.n; i++) {
          var diff = vecSub(X[i], mu);
          for (var a = 0; a < d; a++) {
            for (var b = 0; b < d; b++) {
              covNew[a][b] += resp[i][c] * diff[a] * diff[b];
            }
          }
        }
        for (a = 0; a < d; a++) {
          for (b = 0; b < d; b++) covNew[a][b] /= Nk;
        }
        covs[c] = this._regularize(covNew);
      }
    }
    this.weights_ = weights;
    this.means_ = means;
    this.covariances_ = covs;
    this.converged_ = true;
    this.nIter_ = this.lowerBoundHistory_.length;
    return this;
  };
  GaussianMixture.prototype.predictProba = function (X) {
    var logProb = this._logGaussian(X, this.means_, this.covariances_);
    var weights = this.weights_;
    return logProb.map(function (row) {
      var weighted = row.map(function (lp, c) {
        return lp + Math.log(Math.max(1e-300, weights[c]));
      });
      return softmax(weighted);
    });
  };
  GaussianMixture.prototype.predict = function (X) {
    return this.predictProba(X).map(function (proba) { return argmax(proba); });
  };
  GaussianMixture.prototype.fitPredict = function (X) {
    return this.fit(X).predict(X);
  };
  GaussianMixture.prototype.score = function (X) {
    var logProb = this._logGaussian(X, this.means_, this.covariances_);
    var weights = this.weights_;
    var total = 0;
    logProb.forEach(function (row) {
      total += logSumExp(row.map(function (lp, c) {
        return lp + Math.log(Math.max(1e-300, weights[c]));
      }));
    });
    return total / X.length;
  };
  GaussianMixture.prototype.bic = function (X) {
    var d = X[0].length;
    var K = this.nComponents;
    var covParams;
    if (this.covarianceType === 'full') covParams = K * d * (d + 1) / 2;
    else if (this.covarianceType === 'diag') covParams = K * d;
    else covParams = K;
    var nParams = (K - 1) + K * d + covParams;
    return -2 * this.score(X) * X.length + nParams * Math.log(X.length);
  };
  GaussianMixture.prototype.aic = function (X) {
    var d = X[0].length;
    var K = this.nComponents;
    var covParams = this.covarianceType === 'full'
      ? K * d * (d + 1) / 2
      : this.covarianceType === 'diag' ? K * d : K;
    var nParams = (K - 1) + K * d + covParams;
    return -2 * this.score(X) * X.length + 2 * nParams;
  };
  GaussianMixture.prototype.clone = function () {
    return new GaussianMixture(deepCopyOpts(this._opts));
  };

  // Mean Shift（lite）：高斯核密度爬升，合併鄰近收斂點為群中心。
  function MeanShift(opts) {
    opts = opts || {};
    this.bandwidth = opts.bandwidth || 1.0;
    this.maxIter = opts.maxIter || 100;
    this.clusterCenters_ = null;
    this.labels_ = null;
    this._opts = deepCopyOpts(opts);
  }
  MeanShift.prototype.fit = function (X) {
    validateXY(X);
    var h = this.bandwidth;
    var centers = [];
    var self = this;
    X.forEach(function (start) {
      var current = start.slice();
      for (var iter = 0; iter < self.maxIter; iter++) {
        var weightedSum = zeros(current.length);
        var weightTotal = 0;
        X.forEach(function (row) {
          var distSq = euclideanSq(row, current);
          var w = Math.exp(-distSq / (2 * h * h));
          weightTotal += w;
          for (var j = 0; j < row.length; j++) weightedSum[j] += w * row[j];
        });
        var next = weightedSum.map(function (v) { return v / weightTotal; });
        var shift = euclidean(next, current);
        current = next;
        if (shift < 1e-4) break;
      }
      var existing = null;
      centers.forEach(function (center) {
        if (euclidean(center, current) < h / 2) existing = center;
      });
      if (!existing) centers.push(current);
    });
    this.clusterCenters_ = centers;
    this.labels_ = X.map(function (row) {
      var best = 0;
      var bestDist = Infinity;
      centers.forEach(function (center, c) {
        var d = euclideanSq(row, center);
        if (d < bestDist) {
          bestDist = d;
          best = c;
        }
      });
      return best;
    });
    return this;
  };
  MeanShift.prototype.fitPredict = function (X) {
    return this.fit(X).labels_;
  };
  MeanShift.prototype.clone = function () {
    return new MeanShift(deepCopyOpts(this._opts));
  };

  /* ==========================================================
     十六、降維：PCA、MDS、t-SNE（示意簡化版）、LDA 投影
     ========================================================== */

  // 主成分分析：共變異數矩陣 Jacobi 特徵分解。
  function PCA(opts) {
    opts = opts || {};
    this.nComponents = opts.nComponents || 2;
    this.whiten = !!opts.whiten;
    this.components_ = null;
    this.explainedVariance_ = null;
    this.explainedVarianceRatio_ = null;
    this.mean_ = null;
    this.singularValues_ = null;
    this._opts = deepCopyOpts(opts);
  }
  PCA.prototype.fit = function (X) {
    var shape = validateXY(X);
    this.mean_ = transpose(X).map(mean);
    var Xc = X.map(function (row) {
      return row.map(function (v, j) { return v - this.mean_[j]; }.bind(this));
    }.bind(this));
    var cov = covarianceMatrix(Xc, true);
    var eigen = jacobiEigen(cov);
    var k = Math.min(this.nComponents, shape.d);
    this.components_ = eigen.vectors.slice(0, k).map(function (vec) {
      // 符號約定：最大絕對值元素為正，結果穩定可重現。
      var maxIdx = argmax(vec.map(Math.abs));
      return vec[maxIdx] < 0 ? vecScale(vec, -1) : vec;
    });
    this.explainedVariance_ = eigen.values.slice(0, k).map(function (v) {
      return Math.max(0, v);
    });
    var totalVariance = eigen.values.reduce(function (a, b) {
      return a + Math.max(0, b);
    }, 0);
    this.explainedVarianceRatio_ = this.explainedVariance_.map(function (v) {
      return totalVariance > 0 ? v / totalVariance : 0;
    });
    this.singularValues_ = this.explainedVariance_.map(function (v) {
      return Math.sqrt(v * Math.max(1, shape.n - 1));
    });
    this._allRatios = eigen.values.map(function (v) {
      return totalVariance > 0 ? Math.max(0, v) / totalVariance : 0;
    });
    return this;
  };
  PCA.prototype.transform = function (X) {
    var self = this;
    return X.map(function (row) {
      var centered = row.map(function (v, j) { return v - self.mean_[j]; });
      return self.components_.map(function (comp, c) {
        var proj = dot(centered, comp);
        if (self.whiten) {
          proj /= Math.sqrt(Math.max(1e-12, self.explainedVariance_[c]));
        }
        return proj;
      });
    });
  };
  PCA.prototype.fitTransform = function (X) {
    return this.fit(X).transform(X);
  };
  PCA.prototype.inverseTransform = function (Z) {
    var self = this;
    return Z.map(function (row) {
      var out = self.mean_.slice();
      row.forEach(function (value, c) {
        var scale = self.whiten
          ? value * Math.sqrt(Math.max(1e-12, self.explainedVariance_[c]))
          : value;
        self.components_[c].forEach(function (compVal, j) {
          out[j] += scale * compVal;
        });
      });
      return out;
    });
  };
  PCA.prototype.reconstructionError = function (X) {
    var reconstructed = this.inverseTransform(this.transform(X));
    var total = 0;
    for (var i = 0; i < X.length; i++) {
      total += euclideanSq(X[i], reconstructed[i]);
    }
    return total / X.length;
  };
  PCA.prototype.clone = function () { return new PCA(deepCopyOpts(this._opts)); };

  // 經典 MDS：距離矩陣雙重中心化後特徵分解。
  function MDS(opts) {
    opts = opts || {};
    this.nComponents = opts.nComponents || 2;
    this.embedding_ = null;
    this._opts = deepCopyOpts(opts);
  }
  MDS.prototype.fitTransform = function (X) {
    validateXY(X);
    var n = X.length;
    var dist = pairwiseDistances(X);
    var distSq = dist.map(function (row) {
      return row.map(function (v) { return v * v; });
    });
    var rowMeans = distSq.map(mean);
    var colMeans = transpose(distSq).map(mean);
    var grandMean = mean(rowMeans);
    var B = zeros2(n, n);
    for (var i = 0; i < n; i++) {
      for (var j = 0; j < n; j++) {
        B[i][j] = -0.5 * (distSq[i][j] - rowMeans[i] - colMeans[j] + grandMean);
      }
    }
    var eigen = jacobiEigen(B);
    var k = this.nComponents;
    var embedding = zeros2(n, k);
    for (var c = 0; c < k; c++) {
      var scale = Math.sqrt(Math.max(0, eigen.values[c]));
      for (i = 0; i < n; i++) embedding[i][c] = eigen.vectors[c][i] * scale;
    }
    this.embedding_ = embedding;
    return embedding;
  };
  MDS.prototype.clone = function () { return new MDS(deepCopyOpts(this._opts)); };

  // t-SNE（示意：O(n^2) 全配對梯度下降教學版，含 early exaggeration
  // 與 momentum；大型資料請改用 Barnes-Hut 近似實作）。
  function TSNE(opts) {
    opts = opts || {};
    this.nComponents = opts.nComponents || 2;
    this.perplexity = opts.perplexity || 30;
    this.learningRate = opts.learningRate || 200;
    this.nIter = opts.nIter || 500;
    this.seed = opts.seed === undefined ? 42 : opts.seed;
    this.embedding_ = null;
    this.klHistory_ = [];
    this._opts = deepCopyOpts(opts);
  }
  TSNE.prototype.fitTransform = function (X) {
    validateXY(X);
    var n = X.length;
    var perplexity = Math.min(this.perplexity, Math.max(2, n / 3));
    var distSq = pairwiseDistances(X).map(function (row) {
      return row.map(function (v) { return v * v; });
    });
    // 二分搜尋每個點的高斯精度 beta，使熵等於 log(perplexity)。
    var P = zeros2(n, n);
    var logPerplexity = Math.log(perplexity);
    for (var i = 0; i < n; i++) {
      var beta = 1;
      var betaMin = -Infinity;
      var betaMax = Infinity;
      var probs = zeros(n);
      for (var attempt = 0; attempt < 50; attempt++) {
        var sum = 0;
        for (var j = 0; j < n; j++) {
          probs[j] = j === i ? 0 : Math.exp(-distSq[i][j] * beta);
          sum += probs[j];
        }
        if (sum < EPS) sum = EPS;
        var entropy = 0;
        for (j = 0; j < n; j++) {
          probs[j] /= sum;
          if (probs[j] > EPS) entropy -= probs[j] * Math.log(probs[j]);
        }
        var diff = entropy - logPerplexity;
        if (Math.abs(diff) < 1e-5) break;
        if (diff > 0) {
          betaMin = beta;
          beta = betaMax === Infinity ? beta * 2 : (beta + betaMax) / 2;
        } else {
          betaMax = beta;
          beta = betaMin === -Infinity ? beta / 2 : (beta + betaMin) / 2;
        }
      }
      for (j = 0; j < n; j++) P[i][j] = probs[j];
    }
    // 對稱化並正規化為聯合機率。
    var pSum = 0;
    for (i = 0; i < n; i++) {
      for (j = 0; j < n; j++) {
        P[i][j] = (P[i][j] + P[j][i]) / (2 * n);
        if (P[i][j] < 1e-12) P[i][j] = 1e-12;
        pSum += P[i][j];
      }
    }
    for (i = 0; i < n; i++) {
      for (j = 0; j < n; j++) P[i][j] /= pSum;
    }
    var rng = createRng(this.seed);
    var k = this.nComponents;
    var Y = [];
    for (i = 0; i < n; i++) {
      var row = [];
      for (var c = 0; c < k; c++) row.push(rng.gaussian(0, 1e-4));
      Y.push(row);
    }
    var velocity = zeros2(n, k);
    var gains = zeros2(n, k).map(function (r) { return r.map(function () { return 1; }); });
    this.klHistory_ = [];
    for (var iter = 0; iter < this.nIter; iter++) {
      var exaggeration = iter < 100 ? 4 : 1;
      var momentum = iter < 250 ? 0.5 : 0.8;
      // 低維 Student-t 相似度 Q。
      var Q = zeros2(n, n);
      var qSum = 0;
      for (i = 0; i < n; i++) {
        for (j = 0; j < n; j++) {
          if (i === j) continue;
          var dSq = euclideanSq(Y[i], Y[j]);
          Q[i][j] = 1 / (1 + dSq);
          qSum += Q[i][j];
        }
      }
      var grad = zeros2(n, k);
      var kl = 0;
      for (i = 0; i < n; i++) {
        for (j = 0; j < n; j++) {
          if (i === j) continue;
          var qij = Math.max(Q[i][j] / qSum, 1e-12);
          var pij = P[i][j] * exaggeration;
          kl += P[i][j] * Math.log(P[i][j] / qij);
          var coeff = 4 * (pij - qij) * Q[i][j];
          for (c = 0; c < k; c++) {
            grad[i][c] += coeff * (Y[i][c] - Y[j][c]);
          }
        }
      }
      if (iter % 50 === 0 || iter === this.nIter - 1) {
        this.klHistory_.push({ iteration: iter, klDivergence: kl });
      }
      var meanY = zeros(k);
      for (i = 0; i < n; i++) {
        for (c = 0; c < k; c++) {
          gains[i][c] = Math.sign(grad[i][c]) !== Math.sign(velocity[i][c])
            ? gains[i][c] + 0.2
            : Math.max(0.01, gains[i][c] * 0.8);
          velocity[i][c] = momentum * velocity[i][c] -
            this.learningRate * gains[i][c] * grad[i][c];
          Y[i][c] += velocity[i][c];
          meanY[c] += Y[i][c] / n;
        }
      }
      for (i = 0; i < n; i++) {
        for (c = 0; c < k; c++) Y[i][c] -= meanY[c];
      }
    }
    this.embedding_ = Y;
    return Y;
  };
  TSNE.prototype.clone = function () { return new TSNE(deepCopyOpts(this._opts)); };

  // Fisher LDA 投影：最大化類間/類內散布比的判別方向。
  function LDAProjection(opts) {
    opts = opts || {};
    this.nComponents = opts.nComponents || 2;
    this.components_ = null;
    this.mean_ = null;
    this.explainedVarianceRatio_ = null;
    this._opts = deepCopyOpts(opts);
  }
  LDAProjection.prototype.fit = function (X, y) {
    var shape = validateXY(X, y);
    var classes = uniqueLabels(y);
    this.mean_ = transpose(X).map(mean);
    var Sw = zeros2(shape.d, shape.d);
    var Sb = zeros2(shape.d, shape.d);
    var self = this;
    classes.forEach(function (c) {
      var members = X.filter(function (_, i) { return y[i] === c; });
      var mu = transpose(members).map(mean);
      members.forEach(function (row) {
        var diff = vecSub(row, mu);
        for (var i = 0; i < shape.d; i++) {
          for (var j = 0; j < shape.d; j++) Sw[i][j] += diff[i] * diff[j];
        }
      });
      var diffMean = vecSub(mu, self.mean_);
      for (var i = 0; i < shape.d; i++) {
        for (var j = 0; j < shape.d; j++) {
          Sb[i][j] += members.length * diffMean[i] * diffMean[j];
        }
      }
    });
    for (var i = 0; i < shape.d; i++) Sw[i][i] += 1e-6;
    var SwInvSb = matMul(inverse(Sw), Sb);
    // 對稱化後以 Jacobi 分解（示意：廣義特徵問題的對稱近似）。
    var sym = zeros2(shape.d, shape.d);
    for (i = 0; i < shape.d; i++) {
      for (var j = 0; j < shape.d; j++) {
        sym[i][j] = (SwInvSb[i][j] + SwInvSb[j][i]) / 2;
      }
    }
    var eigen = jacobiEigen(sym);
    var k = Math.min(this.nComponents, classes.length - 1, shape.d);
    this.components_ = eigen.vectors.slice(0, Math.max(1, k));
    var total = eigen.values.reduce(function (a, b) {
      return a + Math.max(0, b);
    }, 0);
    this.explainedVarianceRatio_ = eigen.values
      .slice(0, this.components_.length)
      .map(function (v) { return total > 0 ? Math.max(0, v) / total : 0; });
    return this;
  };
  LDAProjection.prototype.transform = function (X) {
    var self = this;
    return X.map(function (row) {
      var centered = row.map(function (v, j) { return v - self.mean_[j]; });
      return self.components_.map(function (comp) { return dot(centered, comp); });
    });
  };
  LDAProjection.prototype.fitTransform = function (X, y) {
    return this.fit(X, y).transform(X);
  };
  LDAProjection.prototype.clone = function () {
    return new LDAProjection(deepCopyOpts(this._opts));
  };

  /* ==========================================================
     十七、模型選擇：交叉驗證、網格/隨機搜尋、學習曲線
     makeModel 可為工廠函式 () => model，或具 clone() 的模型實例。
     ========================================================== */

  function instantiateModel(makeModel) {
    if (typeof makeModel === 'function') return makeModel();
    if (makeModel && typeof makeModel.clone === 'function') {
      return makeModel.clone();
    }
    throw new Error('makeModel 必須是工廠函式或具 clone() 的模型');
  }

  function defaultScorer(model, X, y) {
    return model.score(X, y);
  }

  function crossValidate(makeModel, X, y, opts) {
    opts = opts || {};
    validateXY(X, y);
    var k = opts.k || opts.nSplits || 5;
    var folds = opts.stratify
      ? stratifiedKFold(y, { k: k, seed: opts.seed })
      : kFold(X.length, { k: k, seed: opts.seed });
    var scorer = opts.scorer || defaultScorer;
    var testScores = [];
    var trainScores = [];
    folds.forEach(function (fold) {
      var model = instantiateModel(makeModel);
      var XTrain = fold.train.map(function (i) { return X[i]; });
      var yTrain = fold.train.map(function (i) { return y[i]; });
      var XTest = fold.test.map(function (i) { return X[i]; });
      var yTest = fold.test.map(function (i) { return y[i]; });
      model.fit(XTrain, yTrain);
      testScores.push(scorer(model, XTest, yTest));
      if (opts.returnTrainScore) {
        trainScores.push(scorer(model, XTrain, yTrain));
      }
    });
    return {
      testScores: testScores,
      trainScores: trainScores,
      meanTestScore: mean(testScores),
      stdTestScore: std(testScores),
      meanTrainScore: trainScores.length ? mean(trainScores) : null
    };
  }

  function crossValScore(makeModel, X, y, opts) {
    return crossValidate(makeModel, X, y, opts).testScores;
  }

  // 網格搜尋（lite）：參數組合笛卡兒積 × 交叉驗證，挑最佳平均分。
  function gridSearch(makeModel, paramGrid, X, y, opts) {
    opts = opts || {};
    var keys = Object.keys(paramGrid);
    var combos = [{}];
    keys.forEach(function (key) {
      var next = [];
      combos.forEach(function (combo) {
        paramGrid[key].forEach(function (value) {
          var copy = {};
          Object.keys(combo).forEach(function (k) { copy[k] = combo[k]; });
          copy[key] = value;
          next.push(copy);
        });
      });
      combos = next;
    });
    var results = combos.map(function (params) {
      var cv = crossValidate(function () {
        return makeModel(params);
      }, X, y, opts);
      return {
        params: params,
        meanScore: cv.meanTestScore,
        stdScore: cv.stdTestScore,
        scores: cv.testScores
      };
    });
    results.sort(function (a, b) { return b.meanScore - a.meanScore; });
    var best = results[0];
    var bestModel = null;
    if (opts.refit !== false) {
      bestModel = makeModel(best.params);
      bestModel.fit(X, y);
    }
    return {
      bestParams: best.params,
      bestScore: best.meanScore,
      bestModel: bestModel,
      results: results
    };
  }

  // 隨機搜尋：paramDistributions 的值可為陣列（離散）或
  // 函式 (rng) => value（連續分布抽樣）。
  function randomSearch(makeModel, paramDistributions, X, y, opts) {
    opts = opts || {};
    var nIter = opts.nIter || 10;
    var rng = createRng(opts.seed === undefined ? 42 : opts.seed);
    var keys = Object.keys(paramDistributions);
    var results = [];
    for (var t = 0; t < nIter; t++) {
      var params = {};
      keys.forEach(function (key) {
        var dist = paramDistributions[key];
        params[key] = typeof dist === 'function'
          ? dist(rng)
          : dist[rng.int(dist.length)];
      });
      var cv = crossValidate(function () {
        return makeModel(params);
      }, X, y, opts);
      results.push({
        params: params,
        meanScore: cv.meanTestScore,
        stdScore: cv.stdTestScore,
        scores: cv.testScores
      });
    }
    results.sort(function (a, b) { return b.meanScore - a.meanScore; });
    var best = results[0];
    var bestModel = null;
    if (opts.refit !== false) {
      bestModel = makeModel(best.params);
      bestModel.fit(X, y);
    }
    return {
      bestParams: best.params,
      bestScore: best.meanScore,
      bestModel: bestModel,
      results: results
    };
  }

  // 學習曲線：不同訓練量下的訓練/驗證分數（診斷偏差-變異）。
  function learningCurve(makeModel, X, y, opts) {
    opts = opts || {};
    var fractions = opts.trainSizes || [0.1, 0.25, 0.4, 0.55, 0.7, 0.85, 1.0];
    var k = opts.k || 5;
    var rng = createRng(opts.seed === undefined ? 42 : opts.seed);
    var folds = kFold(X.length, { k: k, seed: opts.seed });
    return fractions.map(function (fraction) {
      var trainScores = [];
      var testScores = [];
      var sizeUsed = 0;
      folds.forEach(function (fold) {
        var shuffledTrain = rng.shuffle(fold.train.slice());
        var size = Math.max(5, Math.floor(fold.train.length * fraction));
        sizeUsed = size;
        var trainIdx = shuffledTrain.slice(0, size);
        var model = instantiateModel(makeModel);
        model.fit(
          trainIdx.map(function (i) { return X[i]; }),
          trainIdx.map(function (i) { return y[i]; })
        );
        trainScores.push(model.score(
          trainIdx.map(function (i) { return X[i]; }),
          trainIdx.map(function (i) { return y[i]; })
        ));
        testScores.push(model.score(
          fold.test.map(function (i) { return X[i]; }),
          fold.test.map(function (i) { return y[i]; })
        ));
      });
      return {
        trainSize: sizeUsed,
        trainScoreMean: mean(trainScores),
        trainScoreStd: std(trainScores),
        testScoreMean: mean(testScores),
        testScoreStd: std(testScores)
      };
    });
  }

  // 驗證曲線：單一超參數變化對分數的影響。
  function validationCurve(makeModel, paramName, paramValues, X, y, opts) {
    opts = opts || {};
    return paramValues.map(function (value) {
      var cv = crossValidate(function () {
        var params = {};
        params[paramName] = value;
        return makeModel(params);
      }, X, y, Object.assign({}, opts, { returnTrainScore: true }));
      return {
        value: value,
        trainScoreMean: cv.meanTrainScore,
        testScoreMean: cv.meanTestScore,
        testScoreStd: cv.stdTestScore
      };
    });
  }

  // 排列重要性：打亂單一特徵後分數下降量（模型無關）。
  function permutationImportance(model, X, y, opts) {
    opts = opts || {};
    var nRepeats = opts.nRepeats || 5;
    var rng = createRng(opts.seed === undefined ? 42 : opts.seed);
    var baseline = model.score(X, y);
    var d = X[0].length;
    var importances = [];
    for (var j = 0; j < d; j++) {
      var drops = [];
      for (var r = 0; r < nRepeats; r++) {
        var shuffledCol = rng.shuffle(column(X, j));
        var XPerm = X.map(function (row, i) {
          var copy = row.slice();
          copy[j] = shuffledCol[i];
          return copy;
        });
        drops.push(baseline - model.score(XPerm, y));
      }
      importances.push({
        feature: j,
        importanceMean: mean(drops),
        importanceStd: std(drops)
      });
    }
    return { baseline: baseline, importances: importances };
  }

  /* ==========================================================
     十八、異常偵測：Isolation Forest、LOF、Elliptic Envelope
     統一介面：fit(X)、scoreSamples(X)（越高越正常）、
     predict(X) 回傳 1（正常）/ -1（異常）。
     ========================================================== */

  function isolationPathLength(n) {
    // c(n)：隨機二元搜尋樹的平均路徑長度校正項。
    if (n <= 1) return 0;
    if (n === 2) return 1;
    var harmonic = Math.log(n - 1) + 0.5772156649;
    return 2 * harmonic - 2 * (n - 1) / n;
  }

  function buildIsolationTree(X, indices, depth, maxDepth, rng) {
    if (indices.length <= 1 || depth >= maxDepth) {
      return { isLeaf: true, size: indices.length };
    }
    var d = X[0].length;
    var feature = rng.int(d);
    var min = Infinity;
    var max = -Infinity;
    indices.forEach(function (i) {
      min = Math.min(min, X[i][feature]);
      max = Math.max(max, X[i][feature]);
    });
    if (max - min < EPS) return { isLeaf: true, size: indices.length };
    var threshold = rng.uniform(min, max);
    var left = [];
    var right = [];
    indices.forEach(function (i) {
      if (X[i][feature] < threshold) left.push(i);
      else right.push(i);
    });
    if (!left.length || !right.length) {
      return { isLeaf: true, size: indices.length };
    }
    return {
      isLeaf: false,
      feature: feature,
      threshold: threshold,
      left: buildIsolationTree(X, left, depth + 1, maxDepth, rng),
      right: buildIsolationTree(X, right, depth + 1, maxDepth, rng)
    };
  }

  function isolationTreePath(node, row, depth) {
    if (node.isLeaf) return depth + isolationPathLength(node.size);
    return row[node.feature] < node.threshold
      ? isolationTreePath(node.left, row, depth + 1)
      : isolationTreePath(node.right, row, depth + 1);
  }

  // Isolation Forest（lite）：異常點在隨機切割樹中路徑較短。
  function IsolationForest(opts) {
    opts = opts || {};
    this.nEstimators = opts.nEstimators || 100;
    this.maxSamples = opts.maxSamples || 256;
    this.contamination = opts.contamination === undefined ? 0.1 : opts.contamination;
    this.seed = opts.seed === undefined ? 42 : opts.seed;
    this.estimators_ = [];
    this.threshold_ = 0;
    this._sampleSize = 0;
    this._opts = deepCopyOpts(opts);
  }
  IsolationForest.prototype.fit = function (X) {
    validateXY(X);
    var rng = createRng(this.seed);
    var sampleSize = Math.min(this.maxSamples, X.length);
    this._sampleSize = sampleSize;
    var maxDepth = Math.ceil(Math.log2(Math.max(2, sampleSize)));
    this.estimators_ = [];
    for (var t = 0; t < this.nEstimators; t++) {
      var idx = rng.sample(range(X.length), sampleSize);
      this.estimators_.push(
        buildIsolationTree(X, idx, 0, maxDepth, rng.derive())
      );
    }
    var scores = this.scoreSamples(X);
    this.threshold_ = quantile(scores, this.contamination);
    return this;
  };
  IsolationForest.prototype.anomalyScore = function (X) {
    var self = this;
    var c = isolationPathLength(this._sampleSize);
    return X.map(function (row) {
      var avgPath = 0;
      self.estimators_.forEach(function (tree) {
        avgPath += isolationTreePath(tree, row, 0) / self.estimators_.length;
      });
      return Math.pow(2, -avgPath / Math.max(EPS, c));
    });
  };
  IsolationForest.prototype.scoreSamples = function (X) {
    return this.anomalyScore(X).map(function (s) { return -s; });
  };
  IsolationForest.prototype.predict = function (X) {
    var threshold = this.threshold_;
    return this.scoreSamples(X).map(function (s) {
      return s < threshold ? -1 : 1;
    });
  };
  IsolationForest.prototype.fitPredict = function (X) {
    return this.fit(X).predict(X);
  };
  IsolationForest.prototype.clone = function () {
    return new IsolationForest(deepCopyOpts(this._opts));
  };

  // Local Outlier Factor（lite）：與鄰居的局部密度比。
  function LocalOutlierFactor(opts) {
    opts = opts || {};
    this.nNeighbors = opts.nNeighbors || 20;
    this.contamination = opts.contamination === undefined ? 0.1 : opts.contamination;
    this.negativeOutlierFactor_ = null;
    this.threshold_ = 0;
    this._trainX = null;
    this._lrd = null;
    this._opts = deepCopyOpts(opts);
  }
  LocalOutlierFactor.prototype._computeLof = function (X, referenceX, referenceLrd) {
    var k = Math.min(this.nNeighbors, referenceX.length - 1);
    var dist = pairwiseDistances(X, referenceX);
    var selfReference = X === referenceX;
    // 預先計算參考集內每個點的 k-距離（可達距離需要）。
    var refDist = selfReference ? dist : pairwiseDistances(referenceX);
    var refKDist = referenceX.map(function (_, j) {
      var sorted = refDist[j].filter(function (_, m) { return m !== j; })
        .sort(function (a, b) { return a - b; });
      return sorted[Math.min(k - 1, sorted.length - 1)];
    });
    var lof = new Array(X.length);
    for (var i = 0; i < X.length; i++) {
      var order = range(referenceX.length)
        .filter(function (j) { return !(selfReference && j === i); })
        .sort(function (a, b) { return dist[i][a] - dist[i][b]; });
      var neighbors = order.slice(0, k);
      // 局部可達密度：可達距離平均的倒數。
      var reachSum = 0;
      neighbors.forEach(function (j) {
        reachSum += Math.max(refKDist[j], dist[i][j]);
      });
      var lrd = reachSum < EPS ? 1e10 : k / reachSum;
      if (referenceLrd) {
        var ratioSum = 0;
        neighbors.forEach(function (j) { ratioSum += referenceLrd[j] / lrd; });
        lof[i] = ratioSum / k;
      } else {
        lof[i] = lrd;
      }
    }
    return lof;
  };
  LocalOutlierFactor.prototype.fit = function (X) {
    validateXY(X);
    this._trainX = cloneMat(X);
    this._lrd = this._computeLof(X, X, null);
    var lof = this._computeLof(X, X, this._lrd);
    this.negativeOutlierFactor_ = lof.map(function (v) { return -v; });
    this.threshold_ = quantile(this.negativeOutlierFactor_, this.contamination);
    return this;
  };
  LocalOutlierFactor.prototype.scoreSamples = function (X) {
    var lof = this._computeLof(X, this._trainX, this._lrd);
    return lof.map(function (v) { return -v; });
  };
  LocalOutlierFactor.prototype.predict = function (X) {
    var threshold = this.threshold_;
    return this.scoreSamples(X).map(function (s) {
      return s < threshold ? -1 : 1;
    });
  };
  LocalOutlierFactor.prototype.fitPredict = function (X) {
    return this.fit(X).predict(X);
  };
  LocalOutlierFactor.prototype.clone = function () {
    return new LocalOutlierFactor(deepCopyOpts(this._opts));
  };

  // Elliptic Envelope：Mahalanobis 距離偵測（假設近似高斯）。
  function EllipticEnvelope(opts) {
    opts = opts || {};
    this.contamination = opts.contamination === undefined ? 0.1 : opts.contamination;
    this.location_ = null;
    this._invCov = null;
    this.threshold_ = 0;
    this._opts = deepCopyOpts(opts);
  }
  EllipticEnvelope.prototype.fit = function (X) {
    validateXY(X);
    this.location_ = transpose(X).map(mean);
    var cov = covarianceMatrix(X, true);
    for (var i = 0; i < cov.length; i++) cov[i][i] += 1e-6;
    this._invCov = inverse(cov);
    var distances = this.mahalanobis(X);
    this.threshold_ = quantile(distances, 1 - this.contamination);
    return this;
  };
  EllipticEnvelope.prototype.mahalanobis = function (X) {
    var self = this;
    return X.map(function (row) {
      var diff = vecSub(row, self.location_);
      return Math.sqrt(Math.max(0, dot(diff, matVec(self._invCov, diff))));
    });
  };
  EllipticEnvelope.prototype.scoreSamples = function (X) {
    return this.mahalanobis(X).map(function (d) { return -d; });
  };
  EllipticEnvelope.prototype.predict = function (X) {
    var threshold = this.threshold_;
    return this.mahalanobis(X).map(function (d) {
      return d > threshold ? -1 : 1;
    });
  };
  EllipticEnvelope.prototype.fitPredict = function (X) {
    return this.fit(X).predict(X);
  };
  EllipticEnvelope.prototype.clone = function () {
    return new EllipticEnvelope(deepCopyOpts(this._opts));
  };

  /* ==========================================================
     十九、Pipeline 與文字特徵（Count / TF-IDF 向量化）
     ========================================================== */

  // Pipeline：依序串接 transformer（fitTransform/transform），
  // 最後一步為 estimator（fit/predict）。步驟格式 [名稱, 物件]。
  function Pipeline(steps) {
    this.steps = steps.map(function (entry) {
      return Array.isArray(entry)
        ? { name: entry[0], model: entry[1] }
        : { name: 'step', model: entry };
    });
  }
  Pipeline.prototype._transformThrough = function (X, upto, fitting, y) {
    var current = X;
    for (var i = 0; i < upto; i++) {
      var step = this.steps[i].model;
      if (fitting) {
        current = step.fitTransform
          ? step.fitTransform(current, y)
          : (step.fit(current, y), step.transform(current));
      } else {
        current = step.transform(current);
      }
    }
    return current;
  };
  Pipeline.prototype.fit = function (X, y) {
    var transformed = this._transformThrough(X, this.steps.length - 1, true, y);
    this.steps[this.steps.length - 1].model.fit(transformed, y);
    return this;
  };
  Pipeline.prototype.predict = function (X) {
    var transformed = this._transformThrough(X, this.steps.length - 1, false);
    return this.steps[this.steps.length - 1].model.predict(transformed);
  };
  Pipeline.prototype.predictProba = function (X) {
    var transformed = this._transformThrough(X, this.steps.length - 1, false);
    var last = this.steps[this.steps.length - 1].model;
    if (!last.predictProba) throw new Error('最後一步模型不支援 predictProba');
    return last.predictProba(transformed);
  };
  Pipeline.prototype.transform = function (X) {
    return this._transformThrough(X, this.steps.length, false);
  };
  Pipeline.prototype.score = function (X, y) {
    var last = this.steps[this.steps.length - 1].model;
    var transformed = this._transformThrough(X, this.steps.length - 1, false);
    return last.score(transformed, y);
  };
  Pipeline.prototype.namedSteps = function () {
    var out = {};
    this.steps.forEach(function (step) { out[step.name] = step.model; });
    return out;
  };
  Pipeline.prototype.clone = function () {
    return new Pipeline(this.steps.map(function (step) {
      return [step.name, step.model.clone()];
    }));
  };
  Object.defineProperty(Pipeline.prototype, 'classes_', {
    get: function () {
      var last = this.steps[this.steps.length - 1].model;
      return last.classes_ || null;
    }
  });
  Object.defineProperty(Pipeline.prototype, 'featureImportances_', {
    get: function () {
      var last = this.steps[this.steps.length - 1].model;
      return last.featureImportances_ || null;
    }
  });

  function tokenize(text) {
    var lower = String(text).toLowerCase();
    var tokens = [];
    var wordPattern = /[a-z0-9]+/g;
    var match;
    while ((match = wordPattern.exec(lower)) !== null) {
      if (match[0].length >= 2) tokens.push(match[0]);
    }
    // 中文以單字 + 相鄰雙字（bigram）為 token，近似斷詞效果。
    var han = lower.replace(/[^一-鿿]/g, '');
    for (var i = 0; i < han.length; i++) {
      tokens.push(han[i]);
      if (i + 1 < han.length) tokens.push(han[i] + han[i + 1]);
    }
    return tokens;
  }

  function CountVectorizer(opts) {
    opts = opts || {};
    this.maxFeatures = opts.maxFeatures || null;
    this.minDf = opts.minDf || 1;
    this.binary = !!opts.binary;
    this.vocabulary_ = null;
    this._opts = deepCopyOpts(opts);
  }
  CountVectorizer.prototype.fit = function (documents) {
    var docFreq = {};
    var totalFreq = {};
    documents.forEach(function (doc) {
      var tokens = tokenize(doc);
      var seen = {};
      tokens.forEach(function (token) {
        totalFreq[token] = (totalFreq[token] || 0) + 1;
        if (!seen[token]) {
          seen[token] = true;
          docFreq[token] = (docFreq[token] || 0) + 1;
        }
      });
    });
    var vocab = Object.keys(docFreq).filter(function (token) {
      return docFreq[token] >= this.minDf;
    }.bind(this));
    vocab.sort(function (a, b) { return totalFreq[b] - totalFreq[a]; });
    if (this.maxFeatures) vocab = vocab.slice(0, this.maxFeatures);
    vocab.sort();
    this.vocabulary_ = vocab;
    this._docFreq = docFreq;
    this._nDocs = documents.length;
    return this;
  };
  CountVectorizer.prototype.transform = function (documents) {
    var index = {};
    this.vocabulary_.forEach(function (token, i) { index[token] = i; });
    var binary = this.binary;
    return documents.map(function (doc) {
      var row = zeros(index ? Object.keys(index).length : 0);
      tokenize(doc).forEach(function (token) {
        if (index[token] !== undefined) {
          row[index[token]] = binary ? 1 : row[index[token]] + 1;
        }
      });
      return row;
    });
  };
  CountVectorizer.prototype.fitTransform = function (documents) {
    return this.fit(documents).transform(documents);
  };
  CountVectorizer.prototype.getFeatureNames = function () {
    return this.vocabulary_.slice();
  };
  CountVectorizer.prototype.clone = function () {
    return new CountVectorizer(deepCopyOpts(this._opts));
  };

  // TF-IDF：tf（可次線性）× idf，列正規化為單位長度。
  function TfidfVectorizer(opts) {
    opts = opts || {};
    this.maxFeatures = opts.maxFeatures || null;
    this.minDf = opts.minDf || 1;
    this.sublinearTf = !!opts.sublinearTf;
    this._counter = new CountVectorizer({
      maxFeatures: this.maxFeatures, minDf: this.minDf
    });
    this.vocabulary_ = null;
    this.idf_ = null;
    this._opts = deepCopyOpts(opts);
  }
  TfidfVectorizer.prototype.fit = function (documents) {
    this._counter.fit(documents);
    this.vocabulary_ = this._counter.vocabulary_;
    var nDocs = documents.length;
    var docFreq = this._counter._docFreq;
    this.idf_ = this.vocabulary_.map(function (token) {
      return Math.log((1 + nDocs) / (1 + docFreq[token])) + 1;
    });
    return this;
  };
  TfidfVectorizer.prototype.transform = function (documents) {
    var counts = this._counter.transform(documents);
    var idf = this.idf_;
    var sublinear = this.sublinearTf;
    return counts.map(function (row) {
      var weighted = row.map(function (tf, j) {
        var tfValue = sublinear && tf > 0 ? 1 + Math.log(tf) : tf;
        return tfValue * idf[j];
      });
      var n = norm(weighted);
      return n < EPS ? weighted : weighted.map(function (v) { return v / n; });
    });
  };
  TfidfVectorizer.prototype.fitTransform = function (documents) {
    return this.fit(documents).transform(documents);
  };
  TfidfVectorizer.prototype.getFeatureNames = function () {
    return this.vocabulary_.slice();
  };
  TfidfVectorizer.prototype.clone = function () {
    return new TfidfVectorizer(deepCopyOpts(this._opts));
  };

  /* ==========================================================
     二十、匯出 KOS.ai.ML
     ========================================================== */

  var ML = {
    version: '1.0.0',

    // 亂數與基礎工具
    createRng: createRng,
    range: range,
    zeros: zeros,
    ones: ones,
    eye: eye,
    cloneMat: cloneMat,
    uniqueLabels: uniqueLabels,
    labelCounts: labelCounts,
    validateXY: validateXY,
    sigmoid: sigmoid,
    softmax: softmax,

    // 線性代數
    linalg: {
      dot: dot,
      vecAdd: vecAdd,
      vecSub: vecSub,
      vecScale: vecScale,
      norm: norm,
      transpose: transpose,
      matMul: matMul,
      matVec: matVec,
      vecMat: vecMat,
      solveLinear: solveLinear,
      inverse: inverse,
      determinant: determinant,
      cholesky: cholesky,
      jacobiEigen: jacobiEigen,
      powerIteration: powerIteration
    },

    // 距離與統計
    distances: {
      euclidean: euclidean,
      euclideanSq: euclideanSq,
      manhattan: manhattan,
      chebyshev: chebyshev,
      minkowski: minkowski,
      cosineSimilarity: cosineSimilarity,
      cosineDistance: cosineDistance,
      hamming: hammingDistance,
      pairwise: pairwiseDistances
    },
    stats: {
      mean: mean,
      variance: variance,
      std: std,
      median: median,
      quantile: quantile,
      mode: mode,
      skewness: skewness,
      kurtosis: kurtosis,
      covariance: covariance,
      correlation: correlation,
      covarianceMatrix: covarianceMatrix,
      correlationMatrix: correlationMatrix,
      describe: describe
    },

    // 資料切分與前處理
    trainTestSplit: trainTestSplit,
    kFold: kFold,
    stratifiedKFold: stratifiedKFold,
    leaveOneOut: leaveOneOut,
    shuffleData: shuffleData,
    StandardScaler: StandardScaler,
    MinMaxScaler: MinMaxScaler,
    RobustScaler: RobustScaler,
    MaxAbsScaler: MaxAbsScaler,
    Normalizer: Normalizer,
    LabelEncoder: LabelEncoder,
    OneHotEncoder: OneHotEncoder,
    oneHotEncode: oneHotEncode,
    SimpleImputer: SimpleImputer,
    impute: impute,
    PolynomialFeatures: PolynomialFeatures,
    KBinsDiscretizer: KBinsDiscretizer,
    VarianceThreshold: VarianceThreshold,
    selectKBestCorrelation: selectKBestCorrelation,
    fClassifScores: fClassifScores,

    // 資料集
    datasets: {
      makeBlobs: makeBlobs,
      makeMoons: makeMoons,
      makeCircles: makeCircles,
      makeSpirals: makeSpirals,
      makeClassification: makeClassification,
      makeRegression: makeRegression,
      makePolynomial: makePolynomial,
      makeSine: makeSine,
      makeIrisLike: makeIrisLike,
      makeWineLike: makeWineLike,
      makeTipsLike: makeTipsLike,
      loadIris: loadIris
    },
    makeBlobs: makeBlobs,
    makeMoons: makeMoons,
    makeCircles: makeCircles,
    makeClassification: makeClassification,
    makeRegression: makeRegression,
    loadIris: loadIris,

    // 指標
    metrics: {
      accuracyScore: accuracyScore,
      confusionMatrix: confusionMatrix,
      perClassMetrics: perClassMetrics,
      precisionScore: precisionScore,
      recallScore: recallScore,
      f1Score: f1Score,
      classificationReport: classificationReport,
      formatClassificationReport: formatClassificationReport,
      logLoss: logLoss,
      brierScore: brierScore,
      rocCurve: rocCurve,
      rocAucScore: rocAucScore,
      precisionRecallCurve: precisionRecallCurve,
      averagePrecisionScore: averagePrecisionScore,
      meanSquaredError: meanSquaredError,
      rootMeanSquaredError: rootMeanSquaredError,
      meanAbsoluteError: meanAbsoluteError,
      medianAbsoluteError: medianAbsoluteError,
      r2Score: r2Score,
      explainedVarianceScore: explainedVarianceScore,
      meanAbsolutePercentageError: meanAbsolutePercentageError,
      maxError: maxError,
      regressionReport: regressionReport,
      silhouetteSamples: silhouetteSamples,
      silhouetteScore: silhouetteScore,
      daviesBouldinScore: daviesBouldinScore,
      calinskiHarabaszScore: calinskiHarabaszScore,
      adjustedRandScore: adjustedRandScore,
      clusterPurity: clusterPurity
    },

    // 迴歸
    LinearRegression: LinearRegression,
    Ridge: Ridge,
    Lasso: Lasso,
    ElasticNet: ElasticNet,
    SGDRegressor: SGDRegressor,
    PolynomialRegression: PolynomialRegression,
    KNNRegressor: KNNRegressor,
    DecisionTreeRegressor: DecisionTreeRegressor,
    RandomForestRegressor: RandomForestRegressor,
    GradientBoostingRegressor: GradientBoostingRegressor,

    // 分類
    LogisticRegression: LogisticRegression,
    Perceptron: Perceptron,
    KNNClassifier: KNNClassifier,
    DecisionTreeClassifier: DecisionTreeClassifier,
    RandomForestClassifier: RandomForestClassifier,
    GradientBoostingClassifier: GradientBoostingClassifier,
    AdaBoostClassifier: AdaBoostClassifier,
    BaggingClassifier: BaggingClassifier,
    VotingClassifier: VotingClassifier,
    GaussianNB: GaussianNB,
    MultinomialNB: MultinomialNB,
    BernoulliNB: BernoulliNB,
    LinearDiscriminantAnalysis: LinearDiscriminantAnalysis,
    QuadraticDiscriminantAnalysis: QuadraticDiscriminantAnalysis,
    SVM: SVM,

    // 分群
    KMeans: KMeans,
    kmeansElbow: kmeansElbow,
    DBSCAN: DBSCAN,
    AgglomerativeClustering: AgglomerativeClustering,
    GaussianMixture: GaussianMixture,
    MeanShift: MeanShift,

    // 降維
    PCA: PCA,
    MDS: MDS,
    TSNE: TSNE,
    LDAProjection: LDAProjection,

    // 模型選擇
    modelSelection: {
      crossValidate: crossValidate,
      crossValScore: crossValScore,
      gridSearch: gridSearch,
      randomSearch: randomSearch,
      learningCurve: learningCurve,
      validationCurve: validationCurve,
      permutationImportance: permutationImportance
    },
    crossValidate: crossValidate,
    crossValScore: crossValScore,
    gridSearch: gridSearch,
    randomSearch: randomSearch,

    // 異常偵測
    IsolationForest: IsolationForest,
    LocalOutlierFactor: LocalOutlierFactor,
    EllipticEnvelope: EllipticEnvelope,

    // 管線與文字
    Pipeline: Pipeline,
    CountVectorizer: CountVectorizer,
    TfidfVectorizer: TfidfVectorizer,
    tokenize: tokenize,

    // 樹工具
    exportTreeText: exportTreeText,
    treeToJSON: treeToJSON
  };

  KOS.ai.ML = ML;
})();
