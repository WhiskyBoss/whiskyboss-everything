/* ============================================================
   WhiskyBoss Everything — AI 實驗室：神經網路函式庫 (ai-nn)
   ------------------------------------------------------------
   從零打造的純邏輯神經網路核心，零外部相依、不碰 DOM，
   可在瀏覽器與 Node vm（stub KOS）中載入。

   涵蓋範圍：
     - 可種子化的隨機工具（mulberry32）、矩陣運算
     - 啟動函數、損失函數、權重初始化
     - Dense / Dropout / BatchNorm-lite / Flatten / Activation 層
     - SGD / Adam / RMSprop / AdaGrad / AdamW 與學習率排程
     - Sequential 模型：fit / predict / evaluate / 序列化 / 梯度檢查
     - L1 / L2 正則化、Early Stopping
     - 合成資料集（XOR、Circles、Moons、Blobs、Spiral）
     - 程序化手寫數字產生器與 MLP 數字辨識器
     - 決策邊界格點（供視覺化使用）

   資料慣例：
     - 批次輸入 X 為二維陣列 [樣本][特徵]；單一樣本為一維陣列。
     - 分類標籤 labels 為整數陣列；y 為 one-hot 二維陣列。
     - 所有隨機流程皆可傳入 seed 或 rng，確保測試可重現。
   ============================================================ */
var KOS = globalThis.KOS || (globalThis.KOS = {});
(function () {
  'use strict';
  KOS.ai = KOS.ai || {};

  /* ==========================================================
     一、基礎工具：型別檢查、深拷貝、數值穩定
     ========================================================== */

  function isNumber(v) {
    return typeof v === 'number' && isFinite(v);
  }

  function isArray(v) {
    return Array.isArray(v);
  }

  // 判斷是否為「向量」（一維數字陣列）。
  function isVector(v) {
    if (!Array.isArray(v) || v.length === 0) return false;
    return typeof v[0] === 'number';
  }

  // 判斷是否為「矩陣」（二維數字陣列）。
  function isMatrix(v) {
    if (!Array.isArray(v) || v.length === 0) return false;
    return Array.isArray(v[0]) && (v[0].length === 0 || typeof v[0][0] === 'number');
  }

  function clamp(v, lo, hi) {
    if (v < lo) return lo;
    if (v > hi) return hi;
    return v;
  }

  // 將機率夾在 (eps, 1-eps)，避免 log(0)。
  function clampProb(p, eps) {
    var e = eps === undefined ? 1e-12 : eps;
    if (p < e) return e;
    if (p > 1 - e) return 1 - e;
    return p;
  }

  // 巢狀陣列深拷貝（只處理數字巢狀陣列與一般物件的淺層情境）。
  function deepCopy(v) {
    if (Array.isArray(v)) {
      var out = new Array(v.length);
      for (var i = 0; i < v.length; i++) out[i] = deepCopy(v[i]);
      return out;
    }
    if (v && typeof v === 'object') {
      var obj = {};
      for (var k in v) {
        if (Object.prototype.hasOwnProperty.call(v, k)) obj[k] = deepCopy(v[k]);
      }
      return obj;
    }
    return v;
  }

  // 取得巢狀陣列形狀，例如 [[1,2],[3,4]] -> [2,2]。
  function shapeOf(v) {
    var shape = [];
    var cur = v;
    while (Array.isArray(cur)) {
      shape.push(cur.length);
      cur = cur.length ? cur[0] : null;
    }
    return shape;
  }

  // 將巢狀數字陣列攤平成一維陣列。
  function flattenNested(v, out) {
    out = out || [];
    if (Array.isArray(v)) {
      for (var i = 0; i < v.length; i++) flattenNested(v[i], out);
    } else {
      out.push(v);
    }
    return out;
  }

  // 依形狀把一維陣列還原成巢狀陣列。
  function reshapeFlat(flat, shape) {
    var idx = 0;
    function build(dim) {
      if (dim === shape.length - 1) {
        var row = new Array(shape[dim]);
        for (var i = 0; i < shape[dim]; i++) row[i] = flat[idx++];
        return row;
      }
      var arr = new Array(shape[dim]);
      for (var j = 0; j < shape[dim]; j++) arr[j] = build(dim + 1);
      return arr;
    }
    if (shape.length === 0) return flat[0];
    return build(0);
  }

  // 對巢狀陣列逐元素套用函數，回傳新陣列。
  function mapNested(v, fn) {
    if (Array.isArray(v)) {
      var out = new Array(v.length);
      for (var i = 0; i < v.length; i++) out[i] = mapNested(v[i], fn);
      return out;
    }
    return fn(v);
  }

  // 檢查矩陣是否為矩形且全為有限數字；不合法時丟出帶說明的錯誤。
  function assertMatrix(m, name) {
    if (!Array.isArray(m) || m.length === 0) {
      throw new Error((name || '矩陣') + ' 必須是非空二維陣列');
    }
    var cols = -1;
    for (var i = 0; i < m.length; i++) {
      if (!Array.isArray(m[i])) {
        throw new Error((name || '矩陣') + ' 第 ' + i + ' 列不是陣列');
      }
      if (cols === -1) cols = m[i].length;
      if (m[i].length !== cols) {
        throw new Error((name || '矩陣') + ' 各列長度不一致（第 ' + i + ' 列）');
      }
      for (var j = 0; j < m[i].length; j++) {
        if (!isNumber(m[i][j])) {
          throw new Error((name || '矩陣') + '[' + i + '][' + j + '] 不是有限數字');
        }
      }
    }
    return { rows: m.length, cols: cols };
  }

  function assertVector(v, name) {
    if (!Array.isArray(v) || v.length === 0) {
      throw new Error((name || '向量') + ' 必須是非空一維陣列');
    }
    for (var i = 0; i < v.length; i++) {
      if (!isNumber(v[i])) {
        throw new Error((name || '向量') + '[' + i + '] 不是有限數字');
      }
    }
    return v.length;
  }

  /* ==========================================================
     二、可種子化隨機：mulberry32、常態分布、洗牌
     ========================================================== */

  // 把任意 seed（數字或字串）雜湊成 32-bit 整數。
  function hashSeed(seed) {
    if (seed === undefined || seed === null) {
      return (Math.random() * 4294967296) >>> 0;
    }
    if (typeof seed === 'number') {
      var n = Math.floor(Math.abs(seed)) >>> 0;
      // 避免 seed=0 退化，混入黃金比例常數。
      return (n ^ 0x9e3779b9) >>> 0;
    }
    var s = String(seed);
    var h = 2166136261 >>> 0;
    for (var i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  }

  /*
   * mulberry32 偽隨機產生器：週期 2^32，速度快、品質足以做教學與測試。
   * 回傳的函數本身呼叫得 [0,1) 浮點數，並附帶 range/int/choice/gauss 等方法。
   */
  function mulberry32(seed) {
    var state = hashSeed(seed);
    var spare = null;

    function next() {
      state = (state + 0x6d2b79f5) >>> 0;
      var t = state;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    }

    next.next = next;
    next.seed = seed;

    // [min, max) 均勻浮點數。
    next.range = function (min, max) {
      if (max === undefined) { max = min; min = 0; }
      return min + next() * (max - min);
    };

    // [min, max] 均勻整數（包含兩端）。
    next.int = function (min, max) {
      if (max === undefined) { max = min; min = 0; }
      return min + Math.floor(next() * (max - min + 1));
    };

    // 從陣列隨機挑一個元素。
    next.choice = function (arr) {
      if (!arr || arr.length === 0) throw new Error('choice 需要非空陣列');
      return arr[Math.floor(next() * arr.length)];
    };

    // 以機率 p 回傳 true。
    next.bool = function (p) {
      return next() < (p === undefined ? 0.5 : p);
    };

    // 標準常態分布（Box-Muller，快取第二個值）。
    next.gauss = function (mean, std) {
      var m = mean === undefined ? 0 : mean;
      var s = std === undefined ? 1 : std;
      if (spare !== null) {
        var v = spare;
        spare = null;
        return m + s * v;
      }
      var u = 0, w = 0, r = 0;
      do {
        u = next() * 2 - 1;
        w = next() * 2 - 1;
        r = u * u + w * w;
      } while (r >= 1 || r === 0);
      var mul = Math.sqrt(-2 * Math.log(r) / r);
      spare = w * mul;
      return m + s * (u * mul);
    };

    // 就地 Fisher-Yates 洗牌。
    next.shuffle = function (arr) {
      return shuffleInPlace(arr, next);
    };

    // 產生長度 n 的 [0,1) 陣列。
    next.randomArray = function (n) {
      var out = new Array(n);
      for (var i = 0; i < n; i++) out[i] = next();
      return out;
    };

    return next;
  }

  // rng(seed) 為 mulberry32 的公開別名；傳入函數時原樣回傳。
  function rng(seed) {
    if (typeof seed === 'function') return seed;
    return mulberry32(seed);
  }

  // 確保拿到可呼叫的 rng：opts.rng 優先，其次 opts.seed，最後預設種子。
  function resolveRng(opts, defaultSeed) {
    opts = opts || {};
    if (typeof opts.rng === 'function') return opts.rng;
    if (opts.seed !== undefined) return mulberry32(opts.seed);
    if (defaultSeed !== undefined) return mulberry32(defaultSeed);
    return mulberry32(42);
  }

  // 標準常態隨機數；可傳 rng 以重現。
  function randn(rand) {
    var r = typeof rand === 'function' ? rand : Math.random;
    if (typeof r.gauss === 'function') return r.gauss(0, 1);
    var u = 0;
    while (u === 0) u = r();
    var v = r();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  }

  function shuffleInPlace(arr, rand) {
    var r = typeof rand === 'function' ? rand : Math.random;
    for (var i = arr.length - 1; i > 0; i--) {
      var j = Math.floor(r() * (i + 1));
      var t = arr[i];
      arr[i] = arr[j];
      arr[j] = t;
    }
    return arr;
  }

  // shuffle(arr, rng)：就地洗牌並回傳同一陣列。
  function shuffle(arr, rand) {
    return shuffleInPlace(arr, rand);
  }

  // 回傳洗牌後的新陣列，不動原陣列。
  function shuffled(arr, rand) {
    return shuffleInPlace(arr.slice(), rand);
  }

  // 產生 [0, n) 的洗牌索引。
  function shuffledIndices(n, rand) {
    var idx = new Array(n);
    for (var i = 0; i < n; i++) idx[i] = i;
    return shuffleInPlace(idx, rand);
  }

  /* ==========================================================
     三、向量與矩陣運算
     ========================================================== */

  function zeros(rows, cols) {
    if (cols === undefined) return new Array(rows).fill(0);
    var out = new Array(rows);
    for (var i = 0; i < rows; i++) out[i] = new Array(cols).fill(0);
    return out;
  }

  function ones(rows, cols) {
    if (cols === undefined) return new Array(rows).fill(1);
    var out = new Array(rows);
    for (var i = 0; i < rows; i++) out[i] = new Array(cols).fill(1);
    return out;
  }

  function eye(n) {
    var out = zeros(n, n);
    for (var i = 0; i < n; i++) out[i][i] = 1;
    return out;
  }

  function transpose(m) {
    var rows = m.length;
    var cols = rows ? m[0].length : 0;
    var out = zeros(cols, rows);
    for (var i = 0; i < rows; i++) {
      for (var j = 0; j < cols; j++) out[j][i] = m[i][j];
    }
    return out;
  }

  // 矩陣乘法 C = A·B，使用 i-k-j 迴圈順序提升快取友善度。
  function matMul(A, B) {
    var n = A.length;
    var k = A[0].length;
    var m = B[0].length;
    if (B.length !== k) {
      throw new Error('matMul 維度不符：A 為 ' + n + 'x' + k + '，B 為 ' + B.length + 'x' + m);
    }
    var C = zeros(n, m);
    for (var i = 0; i < n; i++) {
      var Ai = A[i];
      var Ci = C[i];
      for (var kk = 0; kk < k; kk++) {
        var a = Ai[kk];
        if (a === 0) continue;
        var Bk = B[kk];
        for (var j = 0; j < m; j++) Ci[j] += a * Bk[j];
      }
    }
    return C;
  }

  // 矩陣乘向量：y = M·v。
  function matVec(M, v) {
    var out = new Array(M.length).fill(0);
    for (var i = 0; i < M.length; i++) {
      var s = 0;
      var row = M[i];
      for (var j = 0; j < v.length; j++) s += row[j] * v[j];
      out[i] = s;
    }
    return out;
  }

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

  function vecNorm(a) {
    return Math.sqrt(dot(a, a));
  }

  // 對矩陣每一列加上偏置向量（broadcast）。
  function addBias(M, bias) {
    var out = new Array(M.length);
    for (var i = 0; i < M.length; i++) {
      var row = new Array(M[i].length);
      for (var j = 0; j < M[i].length; j++) row[j] = M[i][j] + bias[j];
      out[i] = row;
    }
    return out;
  }

  // 沿樣本軸加總：回傳每欄總和。
  function sumAxis0(M) {
    var cols = M[0].length;
    var out = new Array(cols).fill(0);
    for (var i = 0; i < M.length; i++) {
      for (var j = 0; j < cols; j++) out[j] += M[i][j];
    }
    return out;
  }

  function meanAxis0(M) {
    var s = sumAxis0(M);
    for (var j = 0; j < s.length; j++) s[j] /= M.length;
    return s;
  }

  // 每欄變異數（母體變異數，除以 n）。
  function varAxis0(M, means) {
    var cols = M[0].length;
    var mu = means || meanAxis0(M);
    var out = new Array(cols).fill(0);
    for (var i = 0; i < M.length; i++) {
      for (var j = 0; j < cols; j++) {
        var d = M[i][j] - mu[j];
        out[j] += d * d;
      }
    }
    for (var k = 0; k < cols; k++) out[k] /= M.length;
    return out;
  }

  function matrixMean(M) {
    var s = 0, c = 0;
    for (var i = 0; i < M.length; i++) {
      for (var j = 0; j < M[i].length; j++) { s += M[i][j]; c++; }
    }
    return c ? s / c : 0;
  }

  function matrixStd(M) {
    var mu = matrixMean(M);
    var s = 0, c = 0;
    for (var i = 0; i < M.length; i++) {
      for (var j = 0; j < M[i].length; j++) {
        var d = M[i][j] - mu;
        s += d * d;
        c++;
      }
    }
    return c ? Math.sqrt(s / c) : 0;
  }

  /* ==========================================================
     四、分類常用工具：oneHot、argmax、softmax
     ========================================================== */

  /*
   * oneHot：傳入單一整數回傳向量；傳入整數陣列回傳矩陣。
   * numClasses 省略時自動取 max(label)+1。
   */
  function oneHot(labels, numClasses) {
    if (typeof labels === 'number') {
      var k = numClasses || (labels + 1);
      var v = new Array(k).fill(0);
      if (labels < 0 || labels >= k) throw new Error('oneHot 標籤超出範圍：' + labels);
      v[labels] = 1;
      return v;
    }
    if (!Array.isArray(labels)) throw new Error('oneHot 需要整數或整數陣列');
    var classes = numClasses;
    if (!classes) {
      classes = 0;
      for (var i = 0; i < labels.length; i++) {
        if (labels[i] + 1 > classes) classes = labels[i] + 1;
      }
    }
    var out = new Array(labels.length);
    for (var r = 0; r < labels.length; r++) {
      var row = new Array(classes).fill(0);
      var lab = labels[r];
      if (lab < 0 || lab >= classes) throw new Error('oneHot 標籤超出範圍：' + lab);
      row[lab] = 1;
      out[r] = row;
    }
    return out;
  }

  // 最大值索引；平手取第一個。
  function argmax(arr) {
    var best = 0;
    for (var i = 1; i < arr.length; i++) {
      if (arr[i] > arr[best]) best = i;
    }
    return best;
  }

  function argmin(arr) {
    var best = 0;
    for (var i = 1; i < arr.length; i++) {
      if (arr[i] < arr[best]) best = i;
    }
    return best;
  }

  // 對矩陣逐列 argmax。
  function argmaxRows(M) {
    var out = new Array(M.length);
    for (var i = 0; i < M.length; i++) out[i] = argmax(M[i]);
    return out;
  }

  // 數值穩定 softmax：先減最大值再取 exp。支援向量與矩陣（逐列）。
  function softmax(x) {
    if (isMatrix(x)) {
      var out = new Array(x.length);
      for (var i = 0; i < x.length; i++) out[i] = softmax(x[i]);
      return out;
    }
    assertVector(x, 'softmax 輸入');
    var max = x[0];
    for (var a = 1; a < x.length; a++) if (x[a] > max) max = x[a];
    var sum = 0;
    var exps = new Array(x.length);
    for (var b = 0; b < x.length; b++) {
      exps[b] = Math.exp(x[b] - max);
      sum += exps[b];
    }
    for (var c = 0; c < x.length; c++) exps[c] /= sum;
    return exps;
  }

  // log-softmax：直接在 log 空間計算，避免下溢。
  function logSoftmax(x) {
    if (isMatrix(x)) {
      var out = new Array(x.length);
      for (var i = 0; i < x.length; i++) out[i] = logSoftmax(x[i]);
      return out;
    }
    assertVector(x, 'logSoftmax 輸入');
    var max = x[0];
    for (var a = 1; a < x.length; a++) if (x[a] > max) max = x[a];
    var sum = 0;
    for (var b = 0; b < x.length; b++) sum += Math.exp(x[b] - max);
    var logSum = max + Math.log(sum);
    var res = new Array(x.length);
    for (var c = 0; c < x.length; c++) res[c] = x[c] - logSum;
    return res;
  }

  var util = {
    rng: rng,
    mulberry32: mulberry32,
    hashSeed: hashSeed,
    randn: randn,
    shuffle: shuffle,
    shuffled: shuffled,
    shuffledIndices: shuffledIndices,
    oneHot: oneHot,
    argmax: argmax,
    argmin: argmin,
    argmaxRows: argmaxRows,
    softmax: softmax,
    logSoftmax: logSoftmax,
    clamp: clamp,
    clampProb: clampProb,
    deepCopy: deepCopy,
    shapeOf: shapeOf,
    flattenNested: flattenNested,
    reshapeFlat: reshapeFlat,
    mapNested: mapNested,
    isVector: isVector,
    isMatrix: isMatrix,
    zeros: zeros,
    ones: ones,
    eye: eye,
    transpose: transpose,
    matMul: matMul,
    matVec: matVec,
    dot: dot,
    vecAdd: vecAdd,
    vecSub: vecSub,
    vecScale: vecScale,
    vecNorm: vecNorm,
    addBias: addBias,
    sumAxis0: sumAxis0,
    meanAxis0: meanAxis0,
    varAxis0: varAxis0,
    matrixMean: matrixMean,
    matrixStd: matrixStd
  };

  /* ==========================================================
     五、啟動函數：每個皆為 { name, f, df }
     f / df 接受純量、向量或矩陣（逐元素）；df 為對「啟動前
     輸入 z」的導數。softmax 例外：df 回傳 Jacobian 矩陣。
     ========================================================== */

  function applyScalarwise(fn, x) {
    if (typeof x === 'number') return fn(x);
    if (Array.isArray(x)) {
      var out = new Array(x.length);
      for (var i = 0; i < x.length; i++) out[i] = applyScalarwise(fn, x[i]);
      return out;
    }
    throw new Error('啟動函數輸入必須是數字或陣列');
  }

  function makeActivation(name, fScalar, dfScalar, label) {
    return {
      name: name,
      label: label || name,
      f: function (x) { return applyScalarwise(fScalar, x); },
      df: function (x) { return applyScalarwise(dfScalar, x); },
      fScalar: fScalar,
      dfScalar: dfScalar
    };
  }

  function sigmoidScalar(z) {
    // 分段計算避免 exp 溢位。
    if (z >= 0) {
      var e = Math.exp(-z);
      return 1 / (1 + e);
    }
    var e2 = Math.exp(z);
    return e2 / (1 + e2);
  }

  var sigmoid = makeActivation('sigmoid', sigmoidScalar, function (z) {
    var s = sigmoidScalar(z);
    return s * (1 - s);
  }, 'Sigmoid（邏輯函數）');

  var tanhAct = makeActivation('tanh', function (z) {
    return Math.tanh(z);
  }, function (z) {
    var t = Math.tanh(z);
    return 1 - t * t;
  }, 'Tanh（雙曲正切）');

  var relu = makeActivation('relu', function (z) {
    return z > 0 ? z : 0;
  }, function (z) {
    return z > 0 ? 1 : 0;
  }, 'ReLU');

  function makeLeakyRelu(alpha) {
    var a = alpha === undefined ? 0.01 : alpha;
    var act = makeActivation('leakyRelu', function (z) {
      return z > 0 ? z : a * z;
    }, function (z) {
      return z > 0 ? 1 : a;
    }, 'Leaky ReLU');
    act.alpha = a;
    return act;
  }
  var leakyRelu = makeLeakyRelu(0.01);

  function makeElu(alpha) {
    var a = alpha === undefined ? 1 : alpha;
    var act = makeActivation('elu', function (z) {
      return z > 0 ? z : a * (Math.exp(z) - 1);
    }, function (z) {
      return z > 0 ? 1 : a * Math.exp(z);
    }, 'ELU');
    act.alpha = a;
    return act;
  }
  var elu = makeElu(1);

  // 誤差函數 erf 的 Abramowitz-Stegun 近似（誤差 < 1.5e-7）。
  function erfApprox(x) {
    var sign = x < 0 ? -1 : 1;
    var ax = Math.abs(x);
    var t = 1 / (1 + 0.3275911 * ax);
    var y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-ax * ax);
    return sign * y;
  }

  function geluScalar(z) {
    return 0.5 * z * (1 + erfApprox(z / Math.SQRT2));
  }

  var gelu = makeActivation('gelu', geluScalar, function (z) {
    var cdf = 0.5 * (1 + erfApprox(z / Math.SQRT2));
    var pdf = Math.exp(-0.5 * z * z) / Math.sqrt(2 * Math.PI);
    return cdf + z * pdf;
  }, 'GELU');

  function makeSwish(beta) {
    var b = beta === undefined ? 1 : beta;
    var act = makeActivation('swish', function (z) {
      return z * sigmoidScalar(b * z);
    }, function (z) {
      var s = sigmoidScalar(b * z);
      return s + b * z * s * (1 - s);
    }, 'Swish / SiLU');
    act.beta = b;
    return act;
  }
  var swish = makeSwish(1);

  var linear = makeActivation('linear', function (z) {
    return z;
  }, function () {
    return 1;
  }, 'Linear（恆等）');

  var softplus = makeActivation('softplus', function (z) {
    if (z > 30) return z;
    if (z < -30) return Math.exp(z);
    return Math.log(1 + Math.exp(z));
  }, function (z) {
    return sigmoidScalar(z);
  }, 'Softplus');

  var mish = makeActivation('mish', function (z) {
    var sp = z > 30 ? z : Math.log(1 + Math.exp(z));
    return z * Math.tanh(sp);
  }, function (z) {
    var sp = z > 30 ? z : Math.log(1 + Math.exp(z));
    var t = Math.tanh(sp);
    return t + z * (1 - t * t) * sigmoidScalar(z);
  }, 'Mish');

  // softmax 為向量函數：f 逐列套用，df 回傳 Jacobian。
  var softmaxAct = {
    name: 'softmax',
    label: 'Softmax',
    f: function (x) { return softmax(x); },
    df: function (z) {
      if (isMatrix(z)) {
        var out = new Array(z.length);
        for (var i = 0; i < z.length; i++) out[i] = softmaxAct.df(z[i]);
        return out;
      }
      var p = softmax(z);
      var n = p.length;
      var J = zeros(n, n);
      for (var a = 0; a < n; a++) {
        for (var b = 0; b < n; b++) {
          J[a][b] = a === b ? p[a] * (1 - p[a]) : -p[a] * p[b];
        }
      }
      return J;
    },
    // Jacobian 與向量乘積：dz = p ⊙ (dY - sum(dY ⊙ p))，反向傳播實際使用此式。
    jvp: function (z, dY) {
      var p = softmax(z);
      var s = dot(dY, p);
      var out = new Array(p.length);
      for (var i = 0; i < p.length; i++) out[i] = p[i] * (dY[i] - s);
      return out;
    }
  };

  var activations = {
    sigmoid: sigmoid,
    tanh: tanhAct,
    relu: relu,
    leakyRelu: leakyRelu,
    elu: elu,
    gelu: gelu,
    swish: swish,
    silu: swish,
    linear: linear,
    identity: linear,
    softplus: softplus,
    mish: mish,
    softmax: softmaxAct
  };

  // 以名稱或物件解析啟動函數；未知名稱丟出錯誤並列出可用選項。
  function getActivation(act) {
    if (!act) return linear;
    if (typeof act === 'object' && typeof act.f === 'function') return act;
    var key = String(act).toLowerCase().replace(/[-_\s]/g, '');
    var map = {
      sigmoid: sigmoid,
      tanh: tanhAct,
      relu: relu,
      leakyrelu: leakyRelu,
      elu: elu,
      gelu: gelu,
      swish: swish,
      silu: swish,
      linear: linear,
      identity: linear,
      none: linear,
      softplus: softplus,
      mish: mish,
      softmax: softmaxAct
    };
    if (map[key]) return map[key];
    throw new Error('未知啟動函數：' + act + '（可用：' + Object.keys(activations).join(', ') + '）');
  }

  /* ==========================================================
     六、損失函數：每個皆為 { name, value(yTrue,yPred), grad(...) }
     value 為「每樣本平均」；grad 為對 yPred 的梯度（已除以樣本數，
     逐元素損失再除以輸出維度），可直接作為反向傳播起點。
     ========================================================== */

  // 將 yTrue / yPred 正規化為同形狀矩陣後逐元素計算的共用骨架。
  function elementwiseLoss(yTrue, yPred, valueFn, gradFn) {
    var yt = isVector(yTrue) ? [yTrue] : yTrue;
    var yp = isVector(yPred) ? [yPred] : yPred;
    if (!isMatrix(yt) || !isMatrix(yp)) throw new Error('損失函數輸入必須是向量或矩陣');
    if (yt.length !== yp.length || yt[0].length !== yp[0].length) {
      throw new Error('損失函數形狀不符：yTrue ' + yt.length + 'x' + yt[0].length +
        '，yPred ' + yp.length + 'x' + yp[0].length);
    }
    var n = yt.length;
    var d = yt[0].length;
    var total = 0;
    var grad = zeros(n, d);
    for (var i = 0; i < n; i++) {
      for (var j = 0; j < d; j++) {
        total += valueFn(yt[i][j], yp[i][j]);
        grad[i][j] = gradFn(yt[i][j], yp[i][j]) / (n * d);
      }
    }
    return { value: total / (n * d), grad: isVector(yPred) ? grad[0] : grad };
  }

  function makeElementwiseLoss(name, label, valueFn, gradFn) {
    return {
      name: name,
      label: label,
      value: function (yTrue, yPred) {
        return elementwiseLoss(yTrue, yPred, valueFn, gradFn).value;
      },
      grad: function (yTrue, yPred) {
        return elementwiseLoss(yTrue, yPred, valueFn, gradFn).grad;
      },
      valueAndGrad: function (yTrue, yPred) {
        return elementwiseLoss(yTrue, yPred, valueFn, gradFn);
      }
    };
  }

  var mse = makeElementwiseLoss('mse', '均方誤差 MSE',
    function (y, p) { var d = p - y; return d * d; },
    function (y, p) { return 2 * (p - y); });

  var mae = makeElementwiseLoss('mae', '平均絕對誤差 MAE',
    function (y, p) { return Math.abs(p - y); },
    function (y, p) { return p > y ? 1 : (p < y ? -1 : 0); });

  function makeHuber(delta) {
    var d = delta === undefined ? 1 : delta;
    var loss = makeElementwiseLoss('huber', 'Huber 損失',
      function (y, p) {
        var e = Math.abs(p - y);
        return e <= d ? 0.5 * e * e : d * (e - 0.5 * d);
      },
      function (y, p) {
        var e = p - y;
        if (e > d) return d;
        if (e < -d) return -d;
        return e;
      });
    loss.delta = d;
    return loss;
  }
  var huber = makeHuber(1);

  var binaryCrossEntropy = makeElementwiseLoss('binaryCrossEntropy', '二元交叉熵',
    function (y, p) {
      var q = clampProb(p);
      return -(y * Math.log(q) + (1 - y) * Math.log(1 - q));
    },
    function (y, p) {
      var q = clampProb(p);
      return (q - y) / (q * (1 - q));
    });

  /*
   * 多類別交叉熵：yTrue 為 one-hot，yPred 為機率（通常來自 softmax）。
   * value = -mean(sum(y * log p))；grad = -y / (n * p)。
   * 若輸出層為 softmax，模型訓練時會改用融合梯度 (p - y)/n 以求穩定。
   */
  var crossEntropy = {
    name: 'crossEntropy',
    label: '交叉熵 Cross-Entropy',
    value: function (yTrue, yPred) {
      return crossEntropy.valueAndGrad(yTrue, yPred).value;
    },
    grad: function (yTrue, yPred) {
      return crossEntropy.valueAndGrad(yTrue, yPred).grad;
    },
    valueAndGrad: function (yTrue, yPred) {
      var yt = isVector(yTrue) ? [yTrue] : yTrue;
      var yp = isVector(yPred) ? [yPred] : yPred;
      if (!isMatrix(yt) || !isMatrix(yp)) throw new Error('crossEntropy 輸入必須是矩陣');
      if (yt.length !== yp.length || yt[0].length !== yp[0].length) {
        throw new Error('crossEntropy 形狀不符');
      }
      var n = yt.length;
      var d = yt[0].length;
      var total = 0;
      var grad = zeros(n, d);
      for (var i = 0; i < n; i++) {
        for (var j = 0; j < d; j++) {
          var p = clampProb(yp[i][j]);
          total -= yt[i][j] * Math.log(p);
          grad[i][j] = -yt[i][j] / (n * p);
        }
      }
      return { value: total / n, grad: isVector(yPred) ? grad[0] : grad };
    }
  };

  // 從 logits 直接算交叉熵（log-softmax 版），數值最穩定，供進階使用。
  var crossEntropyFromLogits = {
    name: 'crossEntropyFromLogits',
    label: '交叉熵（logits 版）',
    value: function (yTrue, logits) {
      return crossEntropyFromLogits.valueAndGrad(yTrue, logits).value;
    },
    grad: function (yTrue, logits) {
      return crossEntropyFromLogits.valueAndGrad(yTrue, logits).grad;
    },
    valueAndGrad: function (yTrue, logits) {
      var yt = isVector(yTrue) ? [yTrue] : yTrue;
      var lg = isVector(logits) ? [logits] : logits;
      var n = yt.length;
      var d = yt[0].length;
      var total = 0;
      var grad = zeros(n, d);
      for (var i = 0; i < n; i++) {
        var lsm = logSoftmax(lg[i]);
        var p = softmax(lg[i]);
        for (var j = 0; j < d; j++) {
          total -= yt[i][j] * lsm[j];
          grad[i][j] = (p[j] - yt[i][j]) / n;
        }
      }
      return { value: total / n, grad: isVector(logits) ? grad[0] : grad };
    }
  };

  var losses = {
    mse: mse,
    mae: mae,
    huber: huber,
    crossEntropy: crossEntropy,
    binaryCrossEntropy: binaryCrossEntropy,
    crossEntropyFromLogits: crossEntropyFromLogits
  };

  function getLoss(loss) {
    if (!loss) return mse;
    if (typeof loss === 'object' && typeof loss.value === 'function') return loss;
    var key = String(loss).toLowerCase().replace(/[-_\s]/g, '');
    var map = {
      mse: mse,
      meansquarederror: mse,
      mae: mae,
      meanabsoluteerror: mae,
      huber: huber,
      crossentropy: crossEntropy,
      categoricalcrossentropy: crossEntropy,
      binarycrossentropy: binaryCrossEntropy,
      bce: binaryCrossEntropy,
      crossentropyfromlogits: crossEntropyFromLogits
    };
    if (map[key]) return map[key];
    throw new Error('未知損失函數：' + loss + '（可用：' + Object.keys(losses).join(', ') + '）');
  }

  /* ==========================================================
     七、權重初始化：initializer(fanIn, fanOut, rng) -> 矩陣
     另附 .scale(fanIn, fanOut) 回傳標準差，方便檢視與測試。
     ========================================================== */

  function makeInitializer(name, label, scaleFn, fillFn) {
    function init(fanIn, fanOut, rand) {
      var r = typeof rand === 'function' ? rand : mulberry32(42);
      var W = zeros(fanIn, fanOut);
      for (var i = 0; i < fanIn; i++) {
        for (var j = 0; j < fanOut; j++) {
          W[i][j] = fillFn(fanIn, fanOut, r);
        }
      }
      return W;
    }
    Object.defineProperty(init, 'name', { value: name });
    init.label = label;
    init.scale = scaleFn;
    return init;
  }

  // Xavier / Glorot：適合 tanh、sigmoid，維持前後向變異數平衡。
  var xavier = makeInitializer('xavier', 'Xavier / Glorot 初始化',
    function (fanIn, fanOut) { return Math.sqrt(2 / (fanIn + fanOut)); },
    function (fanIn, fanOut, r) {
      return randn(r) * Math.sqrt(2 / (fanIn + fanOut));
    });

  // He / Kaiming：適合 ReLU 家族。
  var he = makeInitializer('he', 'He / Kaiming 初始化',
    function (fanIn) { return Math.sqrt(2 / fanIn); },
    function (fanIn, fanOut, r) {
      return randn(r) * Math.sqrt(2 / fanIn);
    });

  // LeCun：適合 SELU / tanh。
  var lecun = makeInitializer('lecun', 'LeCun 初始化',
    function (fanIn) { return Math.sqrt(1 / fanIn); },
    function (fanIn, fanOut, r) {
      return randn(r) * Math.sqrt(1 / fanIn);
    });

  var zerosInit = makeInitializer('zeros', '全零初始化',
    function () { return 0; },
    function () { return 0; });

  var onesInit = makeInitializer('ones', '全一初始化',
    function () { return 0; },
    function () { return 1; });

  // 一般常態初始化，可指定標準差：normalInit.withStd(0.05)。
  function makeNormal(std) {
    var s = std === undefined ? 0.01 : std;
    var init = makeInitializer('normal', '常態分布初始化',
      function () { return s; },
      function (fanIn, fanOut, r) { return randn(r) * s; });
    init.std = s;
    return init;
  }
  var normalInit = makeNormal(0.01);
  normalInit.withStd = makeNormal;

  // 均勻分布初始化 U(-limit, limit)。
  function makeUniform(limit) {
    var lim = limit === undefined ? 0.05 : limit;
    var init = makeInitializer('uniform', '均勻分布初始化',
      function () { return lim / Math.sqrt(3); },
      function (fanIn, fanOut, r) { return (r() * 2 - 1) * lim; });
    init.limit = lim;
    return init;
  }
  var uniformInit = makeUniform(0.05);
  uniformInit.withLimit = makeUniform;

  // 依啟動函數挑選合適的預設初始化器。
  function defaultInitializerFor(activationName) {
    switch (activationName) {
      case 'relu':
      case 'leakyRelu':
      case 'elu':
      case 'gelu':
      case 'swish':
      case 'mish':
        return he;
      case 'tanh':
      case 'sigmoid':
      case 'softmax':
        return xavier;
      default:
        return xavier;
    }
  }

  var initializers = {
    xavier: xavier,
    glorot: xavier,
    he: he,
    kaiming: he,
    lecun: lecun,
    zeros: zerosInit,
    ones: onesInit,
    normal: normalInit,
    uniform: uniformInit
  };

  function getInitializer(init, activationName) {
    if (!init) return defaultInitializerFor(activationName);
    if (typeof init === 'function') return init;
    var key = String(init).toLowerCase().replace(/[-_\s]/g, '');
    var map = {
      xavier: xavier,
      glorot: xavier,
      he: he,
      kaiming: he,
      lecun: lecun,
      zeros: zerosInit,
      ones: onesInit,
      normal: normalInit,
      uniform: uniformInit
    };
    if (map[key]) return map[key];
    throw new Error('未知初始化器：' + init);
  }

  /* ==========================================================
     八、層（Layers）
     共通介面：
       forward(X, training) -> Y     X 為批次矩陣（或單一樣本向量）
       backward(dY, opts)   -> dX    同時把參數梯度存入 layer.grads
       params()             -> [{ name, value, grad }]（value 為參照）
       getWeights() / setWeights(w)  深拷貝進出
       build(inputDim)               延遲決定輸入維度時建立參數
       summary()            -> { type, name, inputDim, outputDim, params }
       getConfig()          -> 可序列化設定
     ========================================================== */

  var layerCounter = 0;
  function nextLayerName(prefix) {
    layerCounter++;
    return prefix + '_' + layerCounter;
  }

  // 把輸入正規化為批次矩陣；回傳 { batch, single }。
  function asBatch(X) {
    if (isVector(X)) return { batch: [X.slice()], single: true };
    if (Array.isArray(X) && X.length && Array.isArray(X[0])) {
      return { batch: X, single: false };
    }
    throw new Error('層輸入必須是向量或批次矩陣');
  }

  function fromBatch(Y, single) {
    return single ? Y[0] : Y;
  }

  function BaseLayer(type, name) {
    this.type = type;
    this.name = name || nextLayerName(type.toLowerCase());
    this.inputDim = null;
    this.outputDim = null;
    this.built = false;
    this.training = false;
    this._cache = null;
  }
  BaseLayer.prototype.build = function (inputDim) {
    this.inputDim = inputDim;
    this.outputDim = inputDim;
    this.built = true;
    return this;
  };
  BaseLayer.prototype.forward = function (X) {
    var b = asBatch(X);
    if (!this.built) this.build(b.batch[0].length);
    return fromBatch(deepCopy(b.batch), b.single);
  };
  BaseLayer.prototype.backward = function (dY) {
    return dY;
  };
  BaseLayer.prototype.params = function () { return []; };
  BaseLayer.prototype.getWeights = function () { return []; };
  BaseLayer.prototype.setWeights = function () { return this; };
  BaseLayer.prototype.countParams = function () {
    var total = 0;
    var ps = this.params();
    for (var i = 0; i < ps.length; i++) total += flattenNested(ps[i].value).length;
    return total;
  };
  BaseLayer.prototype.summary = function () {
    return {
      type: this.type,
      name: this.name,
      inputDim: this.inputDim,
      outputDim: this.outputDim,
      params: this.countParams(),
      trainableParams: this.countParams()
    };
  };
  BaseLayer.prototype.getConfig = function () {
    return { type: this.type, name: this.name };
  };
  BaseLayer.prototype.regLoss = function () { return 0; };
  BaseLayer.prototype.setRng = function () { return this; };

  /* ---------------- Dense 全連接層 ----------------
   * 用法：
   *   Dense(8)                                  輸出 8，輸入延遲推斷
   *   Dense(8, { inputDim: 2, activation: 'relu' })
   *   Dense({ units: 8, inputDim: 2, activation: 'relu', seed: 1 })
   *   Dense(2, 8)                               輸入 2、輸出 8
   */
  function Dense(units, opts) {
    if (!(this instanceof Dense)) return new Dense(units, opts);
    var o = {};
    if (units && typeof units === 'object') {
      o = units;
    } else if (typeof units === 'number' && typeof opts === 'number') {
      o = { inputDim: units, units: opts };
    } else {
      o = opts || {};
      o.units = units;
    }
    if (!o.units || o.units < 1) throw new Error('Dense 需要正整數 units');
    BaseLayer.call(this, 'Dense', o.name);
    this.units = Math.floor(o.units);
    this.activation = getActivation(o.activation);
    this.initializerName = typeof o.initializer === 'string' ? o.initializer : null;
    this.initializer = getInitializer(o.initializer, this.activation.name);
    this.useBias = o.useBias !== false;
    this.l1 = o.l1 || 0;
    this.l2 = o.l2 || 0;
    this._rng = resolveRng(o, 42);
    this.W = null;
    this.b = null;
    this.gradW = null;
    this.gradB = null;
    if (o.inputDim) this.build(o.inputDim);
  }
  Dense.prototype = Object.create(BaseLayer.prototype);
  Dense.prototype.constructor = Dense;

  Dense.prototype.build = function (inputDim) {
    if (this.built && this.inputDim === inputDim) return this;
    this.inputDim = inputDim;
    this.outputDim = this.units;
    this.W = this.initializer(inputDim, this.units, this._rng);
    this.b = this.useBias ? zeros(this.units) : zeros(this.units);
    this.gradW = zeros(inputDim, this.units);
    this.gradB = zeros(this.units);
    this.built = true;
    return this;
  };

  Dense.prototype.setRng = function (rand) {
    this._rng = rand;
    return this;
  };

  Dense.prototype.forward = function (X, training) {
    var b = asBatch(X);
    if (!this.built) this.build(b.batch[0].length);
    if (b.batch[0].length !== this.inputDim) {
      throw new Error(this.name + ' 輸入維度不符：期望 ' + this.inputDim +
        '，收到 ' + b.batch[0].length);
    }
    this.training = !!training;
    var Z = matMul(b.batch, this.W);
    if (this.useBias) Z = addBias(Z, this.b);
    var Y;
    if (this.activation.name === 'softmax') {
      Y = softmax(Z);
    } else if (this.activation.name === 'linear') {
      Y = deepCopy(Z);
    } else {
      Y = mapNested(Z, this.activation.fScalar);
    }
    this._cache = { X: b.batch, Z: Z, Y: Y, single: b.single };
    return fromBatch(Y, b.single);
  };

  /*
   * 反向傳播：dY 為對輸出 Y 的梯度。
   * opts.skipActivation=true 時，視 dY 已是對 Z 的梯度（融合損失用）。
   */
  Dense.prototype.backward = function (dY, opts) {
    if (!this._cache) throw new Error(this.name + ' 尚未 forward，無法 backward');
    var o = opts || {};
    var batch = asBatch(dY).batch;
    var X = this._cache.X;
    var Z = this._cache.Z;
    var n = X.length;
    var dZ = zeros(n, this.units);
    var i, j;
    if (o.skipActivation) {
      dZ = deepCopy(batch);
    } else if (this.activation.name === 'softmax') {
      for (i = 0; i < n; i++) dZ[i] = softmaxAct.jvp(Z[i], batch[i]);
    } else if (this.activation.name === 'linear') {
      dZ = deepCopy(batch);
    } else {
      for (i = 0; i < n; i++) {
        for (j = 0; j < this.units; j++) {
          dZ[i][j] = batch[i][j] * this.activation.dfScalar(Z[i][j]);
        }
      }
    }
    // gradW = X^T · dZ（專用迴圈，避免建立轉置矩陣；稀疏輸入可跳過零）
    this.gradW = zeros(this.inputDim, this.units);
    for (i = 0; i < n; i++) {
      var Xi = X[i];
      var dZi = dZ[i];
      for (var a = 0; a < this.inputDim; a++) {
        var xa = Xi[a];
        if (xa === 0) continue;
        var gRow = this.gradW[a];
        for (j = 0; j < this.units; j++) gRow[j] += xa * dZi[j];
      }
    }
    // gradB = sum(dZ)
    this.gradB = this.useBias ? sumAxis0(dZ) : zeros(this.units);
    // L1 / L2 正則化梯度（只作用於權重，不作用於偏置）
    if (this.l1 > 0 || this.l2 > 0) {
      for (i = 0; i < this.inputDim; i++) {
        for (j = 0; j < this.units; j++) {
          var w = this.W[i][j];
          var g = 0;
          if (this.l2 > 0) g += 2 * this.l2 * w;
          if (this.l1 > 0) g += this.l1 * (w > 0 ? 1 : (w < 0 ? -1 : 0));
          this.gradW[i][j] += g;
        }
      }
    }
    // dX = dZ · W^T（專用迴圈，避免建立轉置矩陣）
    var dX = zeros(n, this.inputDim);
    for (i = 0; i < n; i++) {
      var dzRow = dZ[i];
      var dxRow = dX[i];
      for (var b = 0; b < this.inputDim; b++) {
        var wRow = this.W[b];
        var sum = 0;
        for (j = 0; j < this.units; j++) sum += dzRow[j] * wRow[j];
        dxRow[b] = sum;
      }
    }
    return fromBatch(dX, this._cache.single && !o.forceBatch);
  };

  Dense.prototype.params = function () {
    if (!this.built) return [];
    var list = [{ name: this.name + '/W', value: this.W, grad: this.gradW }];
    if (this.useBias) list.push({ name: this.name + '/b', value: this.b, grad: this.gradB });
    return list;
  };

  Dense.prototype.getWeights = function () {
    if (!this.built) return [];
    return this.useBias ? [deepCopy(this.W), this.b.slice()] : [deepCopy(this.W)];
  };

  Dense.prototype.setWeights = function (weights) {
    if (!weights || !weights.length) throw new Error(this.name + ' setWeights 需要權重陣列');
    var W = weights[0];
    assertMatrix(W, this.name + ' W');
    this.inputDim = W.length;
    this.outputDim = this.units;
    if (W[0].length !== this.units) {
      throw new Error(this.name + ' 權重形狀不符：期望 ?x' + this.units);
    }
    this.W = deepCopy(W);
    this.b = weights[1] ? weights[1].slice() : zeros(this.units);
    this.gradW = zeros(this.inputDim, this.units);
    this.gradB = zeros(this.units);
    this.built = true;
    return this;
  };

  // 正則化懲罰值：l1 * sum|W| + l2 * sum(W^2)。
  Dense.prototype.regLoss = function () {
    if (!this.built || (this.l1 === 0 && this.l2 === 0)) return 0;
    var s = 0;
    for (var i = 0; i < this.inputDim; i++) {
      for (var j = 0; j < this.units; j++) {
        var w = this.W[i][j];
        s += this.l1 * Math.abs(w) + this.l2 * w * w;
      }
    }
    return s;
  };

  Dense.prototype.getConfig = function () {
    return {
      type: 'Dense',
      name: this.name,
      units: this.units,
      inputDim: this.inputDim,
      activation: this.activation.name,
      initializer: this.initializerName || (this.initializer && this.initializer.name) || null,
      useBias: this.useBias,
      l1: this.l1,
      l2: this.l2
    };
  };

  Dense.prototype.summary = function () {
    var s = BaseLayer.prototype.summary.call(this);
    s.activation = this.activation.name;
    return s;
  };

  /* ---------------- Dropout 層 ----------------
   * 訓練時以機率 rate 隨機歸零，並以 1/(1-rate) 放大其餘
   * （inverted dropout），推論時為恆等映射。
   */
  function Dropout(rate, opts) {
    if (!(this instanceof Dropout)) return new Dropout(rate, opts);
    var o = (rate && typeof rate === 'object') ? rate : (opts || {});
    var r = typeof rate === 'number' ? rate : (o.rate === undefined ? 0.5 : o.rate);
    if (r < 0 || r >= 1) throw new Error('Dropout rate 必須在 [0, 1)');
    BaseLayer.call(this, 'Dropout', o.name);
    this.rate = r;
    this._rng = resolveRng(o, 1234);
    if (o.inputDim) this.build(o.inputDim);
  }
  Dropout.prototype = Object.create(BaseLayer.prototype);
  Dropout.prototype.constructor = Dropout;

  Dropout.prototype.setRng = function (rand) {
    this._rng = rand;
    return this;
  };

  Dropout.prototype.forward = function (X, training) {
    var b = asBatch(X);
    if (!this.built) this.build(b.batch[0].length);
    this.training = !!training;
    var n = b.batch.length;
    var d = b.batch[0].length;
    var Y = zeros(n, d);
    var mask = zeros(n, d);
    if (!training || this.rate === 0) {
      for (var i = 0; i < n; i++) {
        for (var j = 0; j < d; j++) {
          Y[i][j] = b.batch[i][j];
          mask[i][j] = 1;
        }
      }
    } else {
      var keep = 1 - this.rate;
      var scale = 1 / keep;
      for (var a = 0; a < n; a++) {
        for (var c = 0; c < d; c++) {
          if (this._rng() < keep) {
            mask[a][c] = scale;
            Y[a][c] = b.batch[a][c] * scale;
          } else {
            mask[a][c] = 0;
            Y[a][c] = 0;
          }
        }
      }
    }
    this._cache = { mask: mask, single: b.single };
    return fromBatch(Y, b.single);
  };

  Dropout.prototype.backward = function (dY) {
    if (!this._cache) throw new Error(this.name + ' 尚未 forward');
    var batch = asBatch(dY).batch;
    var mask = this._cache.mask;
    var dX = zeros(batch.length, batch[0].length);
    for (var i = 0; i < batch.length; i++) {
      for (var j = 0; j < batch[0].length; j++) {
        dX[i][j] = batch[i][j] * mask[i][j];
      }
    }
    return fromBatch(dX, this._cache.single);
  };

  Dropout.prototype.getConfig = function () {
    return { type: 'Dropout', name: this.name, rate: this.rate, inputDim: this.inputDim };
  };

  /* ---------------- BatchNorm-lite 層 ----------------
   * 對每個特徵做批次標準化，再以可學習的 gamma / beta 縮放平移。
   * 訓練時用批次統計並更新移動平均；推論時用移動平均。
   */
  function BatchNorm(opts) {
    if (!(this instanceof BatchNorm)) return new BatchNorm(opts);
    var o = opts || {};
    BaseLayer.call(this, 'BatchNorm', o.name);
    this.momentum = o.momentum === undefined ? 0.9 : o.momentum;
    this.epsilon = o.epsilon === undefined ? 1e-5 : o.epsilon;
    this.gamma = null;
    this.beta = null;
    this.gradGamma = null;
    this.gradBeta = null;
    this.runningMean = null;
    this.runningVar = null;
    if (o.inputDim) this.build(o.inputDim);
  }
  BatchNorm.prototype = Object.create(BaseLayer.prototype);
  BatchNorm.prototype.constructor = BatchNorm;

  BatchNorm.prototype.build = function (inputDim) {
    if (this.built && this.inputDim === inputDim) return this;
    this.inputDim = inputDim;
    this.outputDim = inputDim;
    this.gamma = ones(inputDim);
    this.beta = zeros(inputDim);
    this.gradGamma = zeros(inputDim);
    this.gradBeta = zeros(inputDim);
    this.runningMean = zeros(inputDim);
    this.runningVar = ones(inputDim);
    this.built = true;
    return this;
  };

  BatchNorm.prototype.forward = function (X, training) {
    var b = asBatch(X);
    if (!this.built) this.build(b.batch[0].length);
    this.training = !!training;
    var batch = b.batch;
    var n = batch.length;
    var d = this.inputDim;
    var mean, variance;
    if (training && n > 1) {
      mean = meanAxis0(batch);
      variance = varAxis0(batch, mean);
      for (var j = 0; j < d; j++) {
        this.runningMean[j] = this.momentum * this.runningMean[j] + (1 - this.momentum) * mean[j];
        this.runningVar[j] = this.momentum * this.runningVar[j] + (1 - this.momentum) * variance[j];
      }
    } else {
      mean = this.runningMean.slice();
      variance = this.runningVar.slice();
    }
    var invStd = new Array(d);
    for (var k = 0; k < d; k++) invStd[k] = 1 / Math.sqrt(variance[k] + this.epsilon);
    var xHat = zeros(n, d);
    var Y = zeros(n, d);
    for (var i = 0; i < n; i++) {
      for (var c = 0; c < d; c++) {
        xHat[i][c] = (batch[i][c] - mean[c]) * invStd[c];
        Y[i][c] = this.gamma[c] * xHat[i][c] + this.beta[c];
      }
    }
    this._cache = {
      X: batch, xHat: xHat, mean: mean, variance: variance,
      invStd: invStd, single: b.single, wasTraining: !!(training && n > 1)
    };
    return fromBatch(Y, b.single);
  };

  BatchNorm.prototype.backward = function (dY) {
    if (!this._cache) throw new Error(this.name + ' 尚未 forward');
    var batch = asBatch(dY).batch;
    var cache = this._cache;
    var n = batch.length;
    var d = this.inputDim;
    this.gradGamma = zeros(d);
    this.gradBeta = zeros(d);
    var dXHat = zeros(n, d);
    var i, j;
    for (i = 0; i < n; i++) {
      for (j = 0; j < d; j++) {
        this.gradGamma[j] += batch[i][j] * cache.xHat[i][j];
        this.gradBeta[j] += batch[i][j];
        dXHat[i][j] = batch[i][j] * this.gamma[j];
      }
    }
    var dX = zeros(n, d);
    if (!cache.wasTraining) {
      // 推論模式：mean/var 為常數，梯度直接縮放。
      for (i = 0; i < n; i++) {
        for (j = 0; j < d; j++) dX[i][j] = dXHat[i][j] * cache.invStd[j];
      }
      return fromBatch(dX, cache.single);
    }
    // 訓練模式標準 BatchNorm 反向公式（逐特徵）。
    for (j = 0; j < d; j++) {
      var sumDXHat = 0;
      var sumDXHatXHat = 0;
      for (i = 0; i < n; i++) {
        sumDXHat += dXHat[i][j];
        sumDXHatXHat += dXHat[i][j] * cache.xHat[i][j];
      }
      var coeff = cache.invStd[j] / n;
      for (i = 0; i < n; i++) {
        dX[i][j] = coeff * (n * dXHat[i][j] - sumDXHat - cache.xHat[i][j] * sumDXHatXHat);
      }
    }
    return fromBatch(dX, cache.single);
  };

  BatchNorm.prototype.params = function () {
    if (!this.built) return [];
    return [
      { name: this.name + '/gamma', value: this.gamma, grad: this.gradGamma },
      { name: this.name + '/beta', value: this.beta, grad: this.gradBeta }
    ];
  };

  BatchNorm.prototype.getWeights = function () {
    if (!this.built) return [];
    return [this.gamma.slice(), this.beta.slice(),
      this.runningMean.slice(), this.runningVar.slice()];
  };

  BatchNorm.prototype.setWeights = function (weights) {
    if (!weights || weights.length < 2) throw new Error(this.name + ' setWeights 需要 [gamma, beta]');
    this.build(weights[0].length);
    this.gamma = weights[0].slice();
    this.beta = weights[1].slice();
    if (weights[2]) this.runningMean = weights[2].slice();
    if (weights[3]) this.runningVar = weights[3].slice();
    this.gradGamma = zeros(this.inputDim);
    this.gradBeta = zeros(this.inputDim);
    return this;
  };

  BatchNorm.prototype.getConfig = function () {
    return {
      type: 'BatchNorm', name: this.name, inputDim: this.inputDim,
      momentum: this.momentum, epsilon: this.epsilon
    };
  };

  /* ---------------- Flatten 層 ----------------
   * 把每筆樣本攤平成向量。接受 [n][h][w]、[n][d] 或單筆巢狀陣列。
   */
  function Flatten(opts) {
    if (!(this instanceof Flatten)) return new Flatten(opts);
    var o = opts || {};
    BaseLayer.call(this, 'Flatten', o.name);
    this.inputShape = o.inputShape || null;
    if (this.inputShape) {
      var dim = 1;
      for (var i = 0; i < this.inputShape.length; i++) dim *= this.inputShape[i];
      this.outputDim = dim;
    }
  }
  Flatten.prototype = Object.create(BaseLayer.prototype);
  Flatten.prototype.constructor = Flatten;

  Flatten.prototype.build = function (inputDim) {
    // inputDim 可為數字（已攤平）或形狀陣列。
    if (Array.isArray(inputDim)) {
      this.inputShape = inputDim.slice();
      var dim = 1;
      for (var i = 0; i < inputDim.length; i++) dim *= inputDim[i];
      this.inputDim = dim;
      this.outputDim = dim;
    } else {
      this.inputDim = inputDim;
      this.outputDim = inputDim;
      if (!this.inputShape) this.inputShape = [inputDim];
    }
    this.built = true;
    return this;
  };

  Flatten.prototype.forward = function (X) {
    // 判斷是批次還是單筆：批次的第一個元素是「樣本」。
    var isBatch = Array.isArray(X) && X.length > 0 && Array.isArray(X[0]) &&
      (Array.isArray(X[0][0]) || isVector(X[0]));
    // 單筆二維影像 [[..],[..]] 與批次向量 [[..],[..]] 形狀相同，
    // 以 inputShape 是否為多維來區分；預設視為批次。
    var samples;
    var single = false;
    if (isVector(X)) {
      samples = [X];
      single = true;
    } else if (this.inputShape && this.inputShape.length > 1 &&
        Array.isArray(X) && Array.isArray(X[0]) && typeof X[0][0] === 'number' &&
        X.length === this.inputShape[0]) {
      samples = [X];
      single = true;
    } else {
      samples = X;
    }
    if (!Array.isArray(samples) || samples.length === 0) {
      throw new Error(this.name + ' 輸入必須是非空陣列');
    }
    var shapes = [];
    var Y = new Array(samples.length);
    for (var i = 0; i < samples.length; i++) {
      shapes.push(shapeOf(samples[i]));
      Y[i] = flattenNested(samples[i]);
    }
    if (!this.built) this.build(shapes[0]);
    this._cache = { shapes: shapes, single: single, outDim: Y[0].length };
    return fromBatch(Y, single);
  };

  Flatten.prototype.backward = function (dY) {
    if (!this._cache) throw new Error(this.name + ' 尚未 forward');
    var batch = asBatch(dY).batch;
    var out = new Array(batch.length);
    for (var i = 0; i < batch.length; i++) {
      out[i] = reshapeFlat(batch[i], this._cache.shapes[i]);
    }
    return fromBatch(out, this._cache.single);
  };

  Flatten.prototype.getConfig = function () {
    return { type: 'Flatten', name: this.name, inputShape: this.inputShape };
  };

  /* ---------------- Activation 層 ---------------- */
  function ActivationLayer(activation, opts) {
    if (!(this instanceof ActivationLayer)) return new ActivationLayer(activation, opts);
    var o = opts || {};
    var actName = activation;
    if (activation && typeof activation === 'object' && !activation.f) {
      o = activation;
      actName = o.activation;
    }
    BaseLayer.call(this, 'Activation', o.name);
    this.activation = getActivation(actName);
    if (o.inputDim) this.build(o.inputDim);
  }
  ActivationLayer.prototype = Object.create(BaseLayer.prototype);
  ActivationLayer.prototype.constructor = ActivationLayer;

  ActivationLayer.prototype.forward = function (X, training) {
    var b = asBatch(X);
    if (!this.built) this.build(b.batch[0].length);
    this.training = !!training;
    var Y;
    if (this.activation.name === 'softmax') {
      Y = softmax(b.batch);
    } else if (this.activation.name === 'linear') {
      Y = deepCopy(b.batch);
    } else {
      Y = mapNested(b.batch, this.activation.fScalar);
    }
    this._cache = { Z: b.batch, Y: Y, single: b.single };
    return fromBatch(Y, b.single);
  };

  ActivationLayer.prototype.backward = function (dY, opts) {
    if (!this._cache) throw new Error(this.name + ' 尚未 forward');
    var o = opts || {};
    var batch = asBatch(dY).batch;
    if (o.skipActivation) return fromBatch(deepCopy(batch), this._cache.single);
    var Z = this._cache.Z;
    var n = batch.length;
    var d = batch[0].length;
    var dX = zeros(n, d);
    var i, j;
    if (this.activation.name === 'softmax') {
      for (i = 0; i < n; i++) dX[i] = softmaxAct.jvp(Z[i], batch[i]);
    } else if (this.activation.name === 'linear') {
      dX = deepCopy(batch);
    } else {
      for (i = 0; i < n; i++) {
        for (j = 0; j < d; j++) {
          dX[i][j] = batch[i][j] * this.activation.dfScalar(Z[i][j]);
        }
      }
    }
    return fromBatch(dX, this._cache.single);
  };

  ActivationLayer.prototype.getConfig = function () {
    return {
      type: 'Activation', name: this.name,
      activation: this.activation.name, inputDim: this.inputDim
    };
  };

  ActivationLayer.prototype.summary = function () {
    var s = BaseLayer.prototype.summary.call(this);
    s.activation = this.activation.name;
    return s;
  };

  /* ---------------- Input 層（標記輸入維度） ---------------- */
  function InputLayer(inputDim, opts) {
    if (!(this instanceof InputLayer)) return new InputLayer(inputDim, opts);
    var o = opts || {};
    var dim = typeof inputDim === 'number' ? inputDim : o.inputDim;
    BaseLayer.call(this, 'Input', o.name);
    if (dim) this.build(dim);
  }
  InputLayer.prototype = Object.create(BaseLayer.prototype);
  InputLayer.prototype.constructor = InputLayer;
  InputLayer.prototype.getConfig = function () {
    return { type: 'Input', name: this.name, inputDim: this.inputDim };
  };

  var layers = {
    Dense: Dense,
    Dropout: Dropout,
    BatchNorm: BatchNorm,
    BatchNormLite: BatchNorm,
    Flatten: Flatten,
    Activation: ActivationLayer,
    Input: InputLayer,
    BaseLayer: BaseLayer
  };

  // 依序列化設定重建層。
  function createLayer(config) {
    if (!config || !config.type) throw new Error('createLayer 需要含 type 的設定');
    switch (config.type) {
      case 'Dense': return new Dense(config);
      case 'Dropout': return new Dropout(config);
      case 'BatchNorm': return new BatchNorm(config);
      case 'Flatten': return new Flatten(config);
      case 'Activation': return new ActivationLayer(config);
      case 'Input': return new InputLayer(config.inputDim, config);
      default: throw new Error('未知層類型：' + config.type);
    }
  }

  /* ==========================================================
     九、學習率排程：schedule(epoch) -> lr
     每個排程皆為函數，並附 name / getLr / getConfig。
     ========================================================== */

  function makeSchedule(name, label, fn, config) {
    function schedule(epoch) {
      return fn(epoch || 0);
    }
    Object.defineProperty(schedule, 'name', { value: name });
    schedule.label = label;
    schedule.getLr = schedule;
    schedule.getConfig = function () {
      var c = { name: name };
      for (var k in config) c[k] = config[k];
      return c;
    };
    return schedule;
  }

  function constantSchedule(lr) {
    var base = lr === undefined ? 0.01 : lr;
    return makeSchedule('constant', '固定學習率', function () {
      return base;
    }, { lr: base });
  }

  // 每 dropEvery 個 epoch 乘上 factor。
  function stepDecaySchedule(opts) {
    var o = opts || {};
    var base = o.lr === undefined ? 0.01 : o.lr;
    var dropEvery = o.dropEvery || o.stepSize || 10;
    var factor = o.factor === undefined ? 0.5 : o.factor;
    var minLr = o.minLr || 0;
    return makeSchedule('stepDecay', '階梯衰減', function (epoch) {
      var drops = Math.floor(epoch / dropEvery);
      return Math.max(minLr, base * Math.pow(factor, drops));
    }, { lr: base, dropEvery: dropEvery, factor: factor, minLr: minLr });
  }

  // 指數衰減：lr = base * decayRate^epoch。
  function exponentialSchedule(opts) {
    var o = opts || {};
    var base = o.lr === undefined ? 0.01 : o.lr;
    var decayRate = o.decayRate === undefined ? 0.95 : o.decayRate;
    var minLr = o.minLr || 0;
    return makeSchedule('exponential', '指數衰減', function (epoch) {
      return Math.max(minLr, base * Math.pow(decayRate, epoch));
    }, { lr: base, decayRate: decayRate, minLr: minLr });
  }

  // 餘弦退火：從 base 平滑降到 minLr，totalEpochs 後維持 minLr。
  function cosineSchedule(opts) {
    var o = opts || {};
    var base = o.lr === undefined ? 0.01 : o.lr;
    var total = o.totalEpochs || o.epochs || 100;
    var minLr = o.minLr || 0;
    return makeSchedule('cosine', '餘弦退火', function (epoch) {
      var t = clamp(epoch / total, 0, 1);
      return minLr + 0.5 * (base - minLr) * (1 + Math.cos(Math.PI * t));
    }, { lr: base, totalEpochs: total, minLr: minLr });
  }

  // 線性 warmup 後接餘弦退火，深度學習常用組合。
  function warmupCosineSchedule(opts) {
    var o = opts || {};
    var base = o.lr === undefined ? 0.01 : o.lr;
    var warmup = o.warmupEpochs || 5;
    var total = o.totalEpochs || o.epochs || 100;
    var minLr = o.minLr || 0;
    return makeSchedule('warmupCosine', 'Warmup + 餘弦退火', function (epoch) {
      if (epoch < warmup) return base * (epoch + 1) / warmup;
      var t = clamp((epoch - warmup) / Math.max(1, total - warmup), 0, 1);
      return minLr + 0.5 * (base - minLr) * (1 + Math.cos(Math.PI * t));
    }, { lr: base, warmupEpochs: warmup, totalEpochs: total, minLr: minLr });
  }

  // 多項式衰減：lr = (base-minLr) * (1 - epoch/total)^power + minLr。
  function polynomialSchedule(opts) {
    var o = opts || {};
    var base = o.lr === undefined ? 0.01 : o.lr;
    var total = o.totalEpochs || o.epochs || 100;
    var power = o.power === undefined ? 2 : o.power;
    var minLr = o.minLr || 0;
    return makeSchedule('polynomial', '多項式衰減', function (epoch) {
      var t = clamp(epoch / total, 0, 1);
      return minLr + (base - minLr) * Math.pow(1 - t, power);
    }, { lr: base, totalEpochs: total, power: power, minLr: minLr });
  }

  var schedules = {
    constant: constantSchedule,
    stepDecay: stepDecaySchedule,
    exponential: exponentialSchedule,
    cosine: cosineSchedule,
    warmupCosine: warmupCosineSchedule,
    polynomial: polynomialSchedule
  };

  function getSchedule(schedule, baseLr) {
    if (!schedule) return null;
    if (typeof schedule === 'function') return schedule;
    if (typeof schedule === 'object' && schedule.name && schedules[schedule.name]) {
      var cfg = deepCopy(schedule);
      if (cfg.lr === undefined) cfg.lr = baseLr;
      if (schedule.name === 'constant') return constantSchedule(cfg.lr);
      return schedules[schedule.name](cfg);
    }
    if (typeof schedule === 'string' && schedules[schedule]) {
      if (schedule === 'constant') return constantSchedule(baseLr);
      return schedules[schedule]({ lr: baseLr });
    }
    throw new Error('未知學習率排程：' + schedule);
  }

  /* ==========================================================
     十、優化器
     step(params, grads) 支援三種呼叫方式：
       1. step([{ value, grad, name }, ...])   模型 params() 格式
       2. step([W, b, ...], [gW, gb, ...])     平行陣列
       3. step(W, gW)                          單一巢狀陣列
     參數以「就地更新」方式修改，保留原陣列參照。
     內部狀態（動量、矩估計）依參數形狀自動建立與重置。
     ========================================================== */

  // 把 step 的參數正規化為 [{ value, grad, name }]。
  function normalizeParamList(params, grads) {
    if (!Array.isArray(params)) throw new Error('optimizer.step 需要參數陣列');
    if (params.length && params[0] && typeof params[0] === 'object' &&
        !Array.isArray(params[0]) && 'value' in params[0]) {
      return params;
    }
    if (grads !== undefined) {
      // 單一巢狀陣列：params 為矩陣且 grads 為矩陣。
      if (isMatrix(params) && isMatrix(grads)) {
        return [{ name: 'param', value: params, grad: grads }];
      }
      if (isVector(params) && isVector(grads)) {
        return [{ name: 'param', value: params, grad: grads }];
      }
      var list = [];
      for (var i = 0; i < params.length; i++) {
        list.push({ name: 'param_' + i, value: params[i], grad: grads[i] });
      }
      return list;
    }
    throw new Error('optimizer.step 需要 grads，或傳入 [{value, grad}]');
  }

  /*
   * 通用優化器骨架：updateFn(ctx) 回傳每個元素的更新量 delta，
   * 實際參數更新為 value -= delta（AdamW 的解耦衰減另外處理）。
   * ctx: { grad, value, state: {m, v, ...}, t, lr, opts }
   * 狀態以巢狀陣列鏡像參數形狀，透過索引路徑讀寫。
   */
  function makeOptimizer(name, label, defaults, updateFn) {
    function Optimizer(opts) {
      if (!(this instanceof Optimizer)) return new Optimizer(opts);
      var o = opts || {};
      this.name = name;
      this.label = label;
      this.opts = {};
      for (var k in defaults) this.opts[k] = defaults[k];
      for (var k2 in o) this.opts[k2] = o[k2];
      this.lr = this.opts.lr;
      this.baseLr = this.opts.lr;
      this.schedule = getSchedule(this.opts.schedule, this.baseLr);
      this.t = 0;
      this._state = null;
      this._signature = null;
    }

    Optimizer.prototype.reset = function () {
      this.t = 0;
      this._state = null;
      this._signature = null;
      this.lr = this.baseLr;
      return this;
    };

    Optimizer.prototype.setLr = function (lr) {
      this.lr = lr;
      return this;
    };

    // 每個 epoch 開始呼叫，依排程更新 lr。
    Optimizer.prototype.beginEpoch = function (epoch) {
      if (this.schedule) this.lr = this.schedule(epoch);
      return this.lr;
    };

    Optimizer.prototype.getConfig = function () {
      var cfg = { name: name };
      for (var k in this.opts) {
        if (k === 'schedule') {
          cfg.schedule = this.schedule && this.schedule.getConfig
            ? this.schedule.getConfig() : null;
        } else {
          cfg[k] = this.opts[k];
        }
      }
      return cfg;
    };

    Optimizer.prototype.step = function (params, grads) {
      var list = normalizeParamList(params, grads);
      // 以參數形狀簽名判斷狀態是否需要重建。
      var signature = list.map(function (p) {
        return (p.name || '') + ':' + shapeOf(p.value).join('x');
      }).join('|');
      if (this._signature !== signature) {
        this._signature = signature;
        this.t = 0;
        this._state = list.map(function (p) {
          return {
            m: mapNested(p.value, function () { return 0; }),
            v: mapNested(p.value, function () { return 0; }),
            cache: mapNested(p.value, function () { return 0; })
          };
        });
      }
      this.t++;
      var self = this;
      var clip = this.opts.clipGrad || this.opts.gradClip || 0;
      // 重用單一 ctx 物件，避免每個參數元素都配置新物件。
      var ctx = {
        grad: 0, value: 0, m: 0, v: 0, cache: 0,
        t: this.t, lr: this.lr, opts: this.opts
      };
      list.forEach(function (p, idx) {
        var state = self._state[idx];
        // 遞迴就地更新：需要同時讀寫 value 與三組狀態。
        (function recurse(value, grad, m, v, cache) {
          for (var i = 0; i < value.length; i++) {
            if (Array.isArray(value[i])) {
              recurse(value[i], grad[i], m[i], v[i], cache[i]);
            } else {
              var g = grad[i];
              if (clip > 0) g = clamp(g, -clip, clip);
              // 耦合式權重衰減（L2 加入梯度），AdamW 改走解耦路徑。
              if (self.opts.weightDecay && name !== 'adamw') {
                g += self.opts.weightDecay * value[i];
              }
              ctx.grad = g;
              ctx.value = value[i];
              ctx.m = m[i];
              ctx.v = v[i];
              ctx.cache = cache[i];
              var delta = updateFn(ctx);
              m[i] = ctx.m;
              v[i] = ctx.v;
              cache[i] = ctx.cache;
              if (name === 'adamw' && self.opts.weightDecay) {
                value[i] -= self.lr * self.opts.weightDecay * value[i];
              }
              value[i] -= delta;
            }
          }
        })(p.value, p.grad, state.m, state.v, state.cache);
      });
      return this;
    };

    Optimizer.optimizerName = name;
    return Optimizer;
  }

  /*
   * SGD：支援動量與 Nesterov。
   *   velocity = momentum * velocity + grad
   *   一般：delta = lr * velocity
   *   Nesterov：delta = lr * (grad + momentum * velocity)
   */
  var SGD = makeOptimizer('sgd', '隨機梯度下降 SGD',
    { lr: 0.01, momentum: 0, nesterov: false, weightDecay: 0 },
    function (ctx) {
      var mu = ctx.opts.momentum || 0;
      ctx.m = mu * ctx.m + ctx.grad;
      if (ctx.opts.nesterov && mu > 0) {
        return ctx.lr * (ctx.grad + mu * ctx.m);
      }
      return ctx.lr * ctx.m;
    });

  /*
   * Adam：自適應矩估計，含偏差校正。
   *   m = b1*m + (1-b1)*g；v = b2*v + (1-b2)*g^2
   *   delta = lr * mHat / (sqrt(vHat) + eps)
   */
  function adamUpdate(ctx) {
    var b1 = ctx.opts.beta1 === undefined ? 0.9 : ctx.opts.beta1;
    var b2 = ctx.opts.beta2 === undefined ? 0.999 : ctx.opts.beta2;
    var eps = ctx.opts.epsilon === undefined ? 1e-8 : ctx.opts.epsilon;
    ctx.m = b1 * ctx.m + (1 - b1) * ctx.grad;
    ctx.v = b2 * ctx.v + (1 - b2) * ctx.grad * ctx.grad;
    // 偏差校正只與步數有關，快取於重用的 ctx，避免逐元素 Math.pow。
    if (ctx._adamT !== ctx.t) {
      ctx._adamT = ctx.t;
      ctx._bc1 = 1 - Math.pow(b1, ctx.t);
      ctx._bc2 = 1 - Math.pow(b2, ctx.t);
    }
    var mHat = ctx.m / ctx._bc1;
    var vHat = ctx.v / ctx._bc2;
    return ctx.lr * mHat / (Math.sqrt(vHat) + eps);
  }

  var Adam = makeOptimizer('adam', 'Adam 優化器',
    { lr: 0.001, beta1: 0.9, beta2: 0.999, epsilon: 1e-8, weightDecay: 0 },
    adamUpdate);

  // AdamW：解耦權重衰減（衰減不進梯度矩估計）。
  var AdamW = makeOptimizer('adamw', 'AdamW 優化器',
    { lr: 0.001, beta1: 0.9, beta2: 0.999, epsilon: 1e-8, weightDecay: 0.01 },
    adamUpdate);

  /*
   * RMSprop：以梯度平方的指數移動平均縮放步長。
   *   cache = rho*cache + (1-rho)*g^2
   *   delta = lr * g / (sqrt(cache) + eps)（可加動量）
   */
  var RMSprop = makeOptimizer('rmsprop', 'RMSprop 優化器',
    { lr: 0.001, rho: 0.9, epsilon: 1e-8, momentum: 0, weightDecay: 0 },
    function (ctx) {
      var rho = ctx.opts.rho === undefined ? 0.9 : ctx.opts.rho;
      var eps = ctx.opts.epsilon === undefined ? 1e-8 : ctx.opts.epsilon;
      ctx.cache = rho * ctx.cache + (1 - rho) * ctx.grad * ctx.grad;
      var step = ctx.grad / (Math.sqrt(ctx.cache) + eps);
      var mu = ctx.opts.momentum || 0;
      if (mu > 0) {
        ctx.m = mu * ctx.m + step;
        return ctx.lr * ctx.m;
      }
      return ctx.lr * step;
    });

  /*
   * AdaGrad：累積所有歷史梯度平方，步長隨時間遞減。
   *   cache += g^2；delta = lr * g / (sqrt(cache) + eps)
   */
  var AdaGrad = makeOptimizer('adagrad', 'AdaGrad 優化器',
    { lr: 0.01, epsilon: 1e-8, weightDecay: 0 },
    function (ctx) {
      var eps = ctx.opts.epsilon === undefined ? 1e-8 : ctx.opts.epsilon;
      ctx.cache += ctx.grad * ctx.grad;
      return ctx.lr * ctx.grad / (Math.sqrt(ctx.cache) + eps);
    });

  /*
   * AdaDelta：免學習率的自適應方法（進階選項）。
   *   cache = rho*cache + (1-rho)*g^2
   *   delta = sqrt(v+eps)/sqrt(cache+eps) * g；v 追蹤更新量平方。
   */
  var AdaDelta = makeOptimizer('adadelta', 'AdaDelta 優化器',
    { lr: 1, rho: 0.95, epsilon: 1e-6, weightDecay: 0 },
    function (ctx) {
      var rho = ctx.opts.rho === undefined ? 0.95 : ctx.opts.rho;
      var eps = ctx.opts.epsilon === undefined ? 1e-6 : ctx.opts.epsilon;
      ctx.cache = rho * ctx.cache + (1 - rho) * ctx.grad * ctx.grad;
      var delta = Math.sqrt(ctx.v + eps) / Math.sqrt(ctx.cache + eps) * ctx.grad;
      ctx.v = rho * ctx.v + (1 - rho) * delta * delta;
      return ctx.lr * delta;
    });

  var optimizers = {
    sgd: SGD,
    adam: Adam,
    adamw: AdamW,
    rmsprop: RMSprop,
    adagrad: AdaGrad,
    adadelta: AdaDelta
  };

  // 以名稱 / 物件 / 設定解析優化器實例。
  function getOptimizer(opt) {
    if (!opt) return new Adam({ lr: 0.001 });
    if (typeof opt === 'object' && typeof opt.step === 'function') return opt;
    if (typeof opt === 'string') {
      var key = opt.toLowerCase().replace(/[-_\s]/g, '');
      if (optimizers[key]) return new optimizers[key]();
      throw new Error('未知優化器：' + opt + '（可用：' + Object.keys(optimizers).join(', ') + '）');
    }
    if (typeof opt === 'object' && opt.name) {
      var k2 = String(opt.name).toLowerCase().replace(/[-_\s]/g, '');
      if (optimizers[k2]) {
        var cfg = deepCopy(opt);
        delete cfg.name;
        return new optimizers[k2](cfg);
      }
      throw new Error('未知優化器：' + opt.name);
    }
    throw new Error('無法解析優化器設定');
  }

  /* ==========================================================
     十一、Early Stopping 與訓練回呼
     ========================================================== */

  /*
   * EarlyStopping：監控指標連續 patience 個 epoch 未改善即停止。
   *   var es = EarlyStopping({ patience: 5, monitor: 'valLoss' });
   *   model.fit(X, Y, { callbacks: [es] });
   * fit 結束後可讀 es.bestEpoch / es.bestValue / es.stoppedEpoch。
   * restoreBest=true 時，fit 會還原最佳 epoch 的權重。
   */
  function EarlyStopping(opts) {
    if (!(this instanceof EarlyStopping)) return new EarlyStopping(opts);
    var o = opts || {};
    this.patience = o.patience === undefined ? 5 : o.patience;
    this.minDelta = o.minDelta || 0;
    this.monitor = o.monitor || 'valLoss';
    this.mode = o.mode || (this.monitor.toLowerCase().indexOf('acc') >= 0 ? 'max' : 'min');
    this.restoreBest = o.restoreBest !== false;
    this.bestValue = this.mode === 'max' ? -Infinity : Infinity;
    this.bestEpoch = -1;
    this.wait = 0;
    this.stoppedEpoch = -1;
    this.shouldStop = false;
    this._bestWeights = null;
  }

  EarlyStopping.prototype._isBetter = function (value) {
    if (this.mode === 'max') return value > this.bestValue + this.minDelta;
    return value < this.bestValue - this.minDelta;
  };

  // 回傳 true 表示應該停止訓練。model 參數供保存最佳權重。
  EarlyStopping.prototype.onEpoch = function (epoch, logs, model) {
    var value = logs[this.monitor];
    if (value === undefined || value === null) {
      // 監控指標不存在時退回 loss。
      value = logs.loss;
      if (value === undefined) return false;
    }
    if (this._isBetter(value)) {
      this.bestValue = value;
      this.bestEpoch = epoch;
      this.wait = 0;
      if (model && this.restoreBest) this._bestWeights = model.getWeights();
    } else {
      this.wait++;
      if (this.wait >= this.patience) {
        this.shouldStop = true;
        this.stoppedEpoch = epoch;
        return true;
      }
    }
    return false;
  };

  EarlyStopping.prototype.restore = function (model) {
    if (model && this._bestWeights) {
      model.setWeights(deepCopy(this._bestWeights));
      return true;
    }
    return false;
  };

  EarlyStopping.prototype.reset = function () {
    this.bestValue = this.mode === 'max' ? -Infinity : Infinity;
    this.bestEpoch = -1;
    this.wait = 0;
    this.stoppedEpoch = -1;
    this.shouldStop = false;
    this._bestWeights = null;
    return this;
  };

  /*
   * ReduceLROnPlateau：監控指標停滯時降低學習率。
   * 以回呼形式掛在 fit，透過 model.optimizer.setLr 生效。
   */
  function ReduceLROnPlateau(opts) {
    if (!(this instanceof ReduceLROnPlateau)) return new ReduceLROnPlateau(opts);
    var o = opts || {};
    this.factor = o.factor === undefined ? 0.5 : o.factor;
    this.patience = o.patience === undefined ? 5 : o.patience;
    this.minLr = o.minLr || 1e-7;
    this.monitor = o.monitor || 'valLoss';
    this.mode = o.mode || (this.monitor.toLowerCase().indexOf('acc') >= 0 ? 'max' : 'min');
    this.bestValue = this.mode === 'max' ? -Infinity : Infinity;
    this.wait = 0;
    this.reductions = 0;
  }

  ReduceLROnPlateau.prototype.onEpoch = function (epoch, logs, model) {
    var value = logs[this.monitor];
    if (value === undefined || value === null) value = logs.loss;
    if (value === undefined) return false;
    var better = this.mode === 'max' ? value > this.bestValue : value < this.bestValue;
    if (better) {
      this.bestValue = value;
      this.wait = 0;
      return false;
    }
    this.wait++;
    if (this.wait >= this.patience && model && model.optimizer) {
      var newLr = Math.max(this.minLr, model.optimizer.lr * this.factor);
      model.optimizer.setLr(newLr);
      // 若優化器有排程，同步調整基準，避免下個 epoch 被覆寫。
      if (model.optimizer.schedule) {
        model.optimizer.baseLr = newLr;
        model.optimizer.schedule = null;
      }
      this.wait = 0;
      this.reductions++;
    }
    return false;
  };

  /* ==========================================================
     十二、Sequential 模型
     ========================================================== */

  function Sequential(layersOrOpts) {
    if (!(this instanceof Sequential)) return new Sequential(layersOrOpts);
    this.layers = [];
    this.optimizer = null;
    this.lossFn = null;
    this.metrics = [];
    this.l1 = 0;
    this.l2 = 0;
    this.history = { epoch: [], loss: [], accuracy: [], valLoss: [], valAccuracy: [], lr: [] };
    this._compiled = false;
    this._inputDim = null;
    if (Array.isArray(layersOrOpts)) {
      for (var i = 0; i < layersOrOpts.length; i++) this.add(layersOrOpts[i]);
    } else if (layersOrOpts && typeof layersOrOpts === 'object') {
      if (layersOrOpts.layers) {
        for (var j = 0; j < layersOrOpts.layers.length; j++) this.add(layersOrOpts.layers[j]);
      }
      if (layersOrOpts.optimizer || layersOrOpts.loss) this.compile(layersOrOpts);
    }
  }

  Sequential.prototype.add = function (layer) {
    if (!layer || typeof layer.forward !== 'function') {
      throw new Error('Sequential.add 需要層物件');
    }
    // 若前一層輸出維度已知，立即 build 本層，方便 summary 與參數計數。
    var prevDim = null;
    if (this.layers.length) {
      prevDim = this.layers[this.layers.length - 1].outputDim;
    } else if (this._inputDim) {
      prevDim = this._inputDim;
    }
    if (prevDim && !layer.built && layer.type !== 'Flatten') {
      layer.build(prevDim);
    }
    if (layer.type === 'Input' && layer.outputDim) this._inputDim = layer.outputDim;
    this.layers.push(layer);
    return this;
  };

  /*
   * compile({ optimizer, loss, metrics, l1, l2, inputDim })
   * optimizer / loss 可傳名稱字串、設定物件或實例。
   */
  Sequential.prototype.compile = function (opts) {
    var o = opts || {};
    this.optimizer = getOptimizer(o.optimizer);
    this.lossFn = getLoss(o.loss);
    this.metrics = o.metrics || ['accuracy'];
    this.l1 = o.l1 || 0;
    this.l2 = o.l2 || 0;
    if (o.inputDim) {
      this._inputDim = o.inputDim;
      this._buildAll(o.inputDim);
    }
    this._compiled = true;
    return this;
  };

  // 依輸入維度逐層 build，串接維度。
  Sequential.prototype._buildAll = function (inputDim) {
    var dim = inputDim;
    for (var i = 0; i < this.layers.length; i++) {
      var layer = this.layers[i];
      if (layer.type === 'Flatten') {
        if (!layer.built) layer.build(dim);
        dim = layer.outputDim;
        continue;
      }
      if (!layer.built) layer.build(dim);
      if (layer.outputDim) dim = layer.outputDim;
    }
    this._inputDim = inputDim;
    return this;
  };

  Sequential.prototype.inputDim = function () {
    if (this._inputDim) return this._inputDim;
    for (var i = 0; i < this.layers.length; i++) {
      if (this.layers[i].inputDim) return this.layers[i].inputDim;
    }
    return null;
  };

  Sequential.prototype.outputDim = function () {
    for (var i = this.layers.length - 1; i >= 0; i--) {
      if (this.layers[i].outputDim) return this.layers[i].outputDim;
    }
    return null;
  };

  // 逐層 forward；training=true 時啟用 Dropout / BatchNorm 訓練行為。
  Sequential.prototype._forward = function (X, training) {
    var out = X;
    for (var i = 0; i < this.layers.length; i++) {
      out = this.layers[i].forward(out, training);
      // 層與層之間一律以批次矩陣傳遞。
      if (isVector(out)) out = [out];
    }
    return out;
  };

  /*
   * 逐層 backward。skipLastActivation 表示 dY 已是對最後一層
   * 啟動前輸入的梯度（softmax+CE / sigmoid+BCE 融合梯度）。
   */
  Sequential.prototype._backward = function (dY, skipLastActivation) {
    var grad = dY;
    for (var i = this.layers.length - 1; i >= 0; i--) {
      var opts = { forceBatch: true };
      if (i === this.layers.length - 1 && skipLastActivation) opts.skipActivation = true;
      grad = this.layers[i].backward(grad, opts);
      if (isVector(grad)) grad = [grad];
    }
    return grad;
  };

  // 收集所有層的可訓練參數。
  Sequential.prototype.params = function () {
    var list = [];
    for (var i = 0; i < this.layers.length; i++) {
      var ps = this.layers[i].params();
      for (var j = 0; j < ps.length; j++) list.push(ps[j]);
    }
    return list;
  };

  Sequential.prototype.countParams = function () {
    var total = 0;
    for (var i = 0; i < this.layers.length; i++) total += this.layers[i].countParams();
    return total;
  };

  Sequential.prototype.getWeights = function () {
    return this.layers.map(function (layer) { return layer.getWeights(); });
  };

  Sequential.prototype.setWeights = function (weights) {
    if (!Array.isArray(weights) || weights.length !== this.layers.length) {
      throw new Error('setWeights 需要與層數相同的權重陣列');
    }
    for (var i = 0; i < this.layers.length; i++) {
      if (weights[i] && weights[i].length) this.layers[i].setWeights(weights[i]);
    }
    // 權重設定後重新串接維度資訊。
    var dim = this.inputDim();
    if (dim) this._inputDim = dim;
    return this;
  };

  // 模型層級 L1/L2 懲罰（作用於所有 Dense 權重）。
  Sequential.prototype._modelRegLoss = function () {
    if (this.l1 === 0 && this.l2 === 0) return 0;
    var s = 0;
    for (var i = 0; i < this.layers.length; i++) {
      var layer = this.layers[i];
      if (layer.type !== 'Dense' || !layer.built) continue;
      for (var a = 0; a < layer.inputDim; a++) {
        for (var b = 0; b < layer.units; b++) {
          var w = layer.W[a][b];
          s += this.l1 * Math.abs(w) + this.l2 * w * w;
        }
      }
    }
    return s;
  };

  Sequential.prototype._layerRegLoss = function () {
    var s = 0;
    for (var i = 0; i < this.layers.length; i++) s += this.layers[i].regLoss();
    return s;
  };

  Sequential.prototype.totalRegLoss = function () {
    return this._modelRegLoss() + this._layerRegLoss();
  };

  // backward 後把模型層級正則化梯度加進 Dense 的 gradW。
  Sequential.prototype._applyModelRegGrad = function () {
    if (this.l1 === 0 && this.l2 === 0) return;
    for (var i = 0; i < this.layers.length; i++) {
      var layer = this.layers[i];
      if (layer.type !== 'Dense' || !layer.built) continue;
      for (var a = 0; a < layer.inputDim; a++) {
        for (var b = 0; b < layer.units; b++) {
          var w = layer.W[a][b];
          var g = 0;
          if (this.l2 > 0) g += 2 * this.l2 * w;
          if (this.l1 > 0) g += this.l1 * (w > 0 ? 1 : (w < 0 ? -1 : 0));
          layer.gradW[a][b] += g;
        }
      }
    }
  };

  /*
   * 將目標 Y 正規化為與輸出同形狀的矩陣：
   *   - 整數標籤陣列 + crossEntropy -> one-hot
   *   - 一維數值 + 輸出維度 1 -> 欄向量
   *   - 已是矩陣 -> 原樣
   */
  Sequential.prototype._prepareTargets = function (Y, outputDim) {
    if (!Array.isArray(Y) || Y.length === 0) throw new Error('Y 必須是非空陣列');
    if (isMatrix(Y)) {
      if (Y[0].length !== outputDim) {
        throw new Error('Y 維度不符：模型輸出 ' + outputDim + '，Y 為 ' + Y[0].length);
      }
      return Y;
    }
    if (isVector(Y)) {
      var allInt = true;
      for (var i = 0; i < Y.length; i++) {
        if (Math.floor(Y[i]) !== Y[i] || Y[i] < 0) allInt = false;
      }
      if (outputDim > 1 && allInt && this.lossFn && this.lossFn.name === 'crossEntropy') {
        return oneHot(Y, outputDim);
      }
      if (outputDim === 1) {
        return Y.map(function (v) { return [v]; });
      }
      if (outputDim > 1 && allInt) return oneHot(Y, outputDim);
      throw new Error('無法判斷 Y 格式：輸出維度 ' + outputDim);
    }
    throw new Error('Y 格式不支援');
  };

  // 最後一層的啟動函數名稱（Dense 或 Activation 層）。
  Sequential.prototype._lastActivationName = function () {
    for (var i = this.layers.length - 1; i >= 0; i--) {
      var layer = this.layers[i];
      if (layer.activation) return layer.activation.name;
      if (layer.type === 'Dropout' || layer.type === 'BatchNorm') continue;
      break;
    }
    return 'linear';
  };

  /*
   * 計算一個批次的損失與梯度起點，處理融合梯度：
   *   softmax + crossEntropy   -> dZ = (p - y) / n
   *   sigmoid + binaryCE       -> dZ = (p - y) / (n * d)
   * 回傳 { loss, dY, skipLastActivation, predictions }
   */
  Sequential.prototype._lossAndGrad = function (X, Y) {
    var pred = this._forward(X, true);
    var n = X.length;
    var d = pred[0].length;
    var lossValue = this.lossFn.value(Y, pred);
    var lastAct = this._lastActivationName();
    var dY = zeros(n, d);
    var skip = false;
    var i, j;
    if (this.lossFn.name === 'crossEntropy' && lastAct === 'softmax') {
      for (i = 0; i < n; i++) {
        for (j = 0; j < d; j++) dY[i][j] = (pred[i][j] - Y[i][j]) / n;
      }
      skip = true;
    } else if (this.lossFn.name === 'binaryCrossEntropy' && lastAct === 'sigmoid') {
      for (i = 0; i < n; i++) {
        for (j = 0; j < d; j++) dY[i][j] = (pred[i][j] - Y[i][j]) / (n * d);
      }
      skip = true;
    } else {
      dY = this.lossFn.grad(Y, pred);
    }
    return { loss: lossValue, dY: dY, skipLastActivation: skip, predictions: pred };
  };

  // 純損失值（推論模式），供梯度檢查與評估使用。
  Sequential.prototype._lossValue = function (X, Y, includeReg) {
    var pred = this._forward(X, false);
    var value = this.lossFn.value(Y, pred);
    if (includeReg) value += this.totalRegLoss();
    return value;
  };

  /*
   * 準確率：多類別用 argmax 比較；單輸出用 0.5 門檻；
   * Y 可為 one-hot 矩陣、標籤陣列或二元值陣列。
   */
  Sequential.prototype.accuracy = function (X, Y) {
    var pred = this.predict(X);
    if (!isMatrix(pred)) pred = [pred];
    var outDim = pred[0].length;
    var targets = this._prepareTargets(Y, outDim);
    var correct = 0;
    for (var i = 0; i < pred.length; i++) {
      if (outDim === 1) {
        var p = pred[i][0] >= 0.5 ? 1 : 0;
        var t = targets[i][0] >= 0.5 ? 1 : 0;
        if (p === t) correct++;
      } else {
        if (argmax(pred[i]) === argmax(targets[i])) correct++;
      }
    }
    return pred.length ? correct / pred.length : 0;
  };

  // 評估：回傳 { loss, accuracy }（loss 不含正則化懲罰）。
  Sequential.prototype.evaluate = function (X, Y) {
    if (!this._compiled) throw new Error('模型尚未 compile');
    var batch = isVector(X) ? [X] : X;
    if (!this.layers.length) throw new Error('模型沒有任何層');
    if (!this.layers[0].built && this.layers[0].type !== 'Flatten') {
      this._buildAll(batch[0].length);
    }
    var pred = this._forward(batch, false);
    var targets = this._prepareTargets(Y, pred[0].length);
    var outDim = pred[0].length;
    var correct = 0;
    for (var i = 0; i < pred.length; i++) {
      if (outDim === 1) {
        if ((pred[i][0] >= 0.5) === (targets[i][0] >= 0.5)) correct++;
      } else if (argmax(pred[i]) === argmax(targets[i])) {
        correct++;
      }
    }
    return {
      loss: this.lossFn.value(targets, pred),
      accuracy: pred.length ? correct / pred.length : 0
    };
  };

  /*
   * predict(X)：X 為批次回傳矩陣，X 為單一樣本向量回傳向量。
   */
  Sequential.prototype.predict = function (X) {
    if (!this.layers.length) throw new Error('模型沒有任何層');
    var single = isVector(X);
    var batch = single ? [X] : X;
    if (!Array.isArray(batch) || batch.length === 0) throw new Error('predict 輸入不可為空');
    var first = this.layers[0];
    if (!first.built && first.type !== 'Flatten' && isVector(batch[0])) {
      this._buildAll(batch[0].length);
    }
    var out = this._forward(batch, false);
    return single ? out[0] : out;
  };

  Sequential.prototype.predictOne = function (x) {
    return this.predict(x);
  };

  // 分類預測標籤（argmax 或二元門檻）。
  Sequential.prototype.predictLabels = function (X) {
    var pred = this.predict(X);
    if (!isMatrix(pred)) pred = [pred];
    if (pred[0].length === 1) {
      return pred.map(function (row) { return row[0] >= 0.5 ? 1 : 0; });
    }
    return argmaxRows(pred);
  };

  /*
   * fit(X, Y, opts)：
   *   epochs, batchSize, validationSplit, validationData {X, Y} 或 [X, Y],
   *   shuffle（預設 true）, seed / rng, callbacks（函數或 {onEpoch, onBatch}），
   *   earlyStopping（EarlyStopping 實例或設定物件）, verbose。
   * 回傳 history 物件（同時存於 model.history）。
   */
  Sequential.prototype.fit = function (X, Y, opts) {
    if (!this._compiled) {
      // 未 compile 時給合理預設，降低使用門檻。
      this.compile({ optimizer: 'adam', loss: 'mse' });
    }
    var o = opts || {};
    var epochs = o.epochs === undefined ? 10 : o.epochs;
    var batchSize = o.batchSize === undefined ? 32 : o.batchSize;
    var shuffleData = o.shuffle !== false;
    var rand = resolveRng(o, 42);
    var callbacks = o.callbacks || [];
    if (typeof callbacks === 'function') callbacks = [callbacks];
    var earlyStopping = null;
    if (o.earlyStopping) {
      earlyStopping = (o.earlyStopping instanceof EarlyStopping)
        ? o.earlyStopping : new EarlyStopping(o.earlyStopping);
      callbacks = callbacks.concat([earlyStopping]);
    }

    if (!isMatrix(X)) throw new Error('fit 的 X 必須是批次矩陣');
    assertMatrix(X, 'X');
    var n = X.length;
    if (!Array.isArray(Y) || Y.length !== n) {
      throw new Error('X 與 Y 樣本數不一致：' + n + ' vs ' + (Y && Y.length));
    }
    if (!this.layers[0].built && this.layers[0].type !== 'Flatten') {
      this._buildAll(X[0].length);
    } else if (this.layers[0].type === 'Flatten' && !this.layers[0].built) {
      this.layers[0].build(X[0].length);
      this._buildAll(X[0].length);
    }
    // 讓 Dropout 等隨機層共用同一個種子流，確保可重現。
    for (var li = 0; li < this.layers.length; li++) {
      if (this.layers[li].type === 'Dropout') this.layers[li].setRng(rand);
    }

    var outDim = this.outputDim();
    var targets = this._prepareTargets(Y, outDim);

    // 切分驗證集。
    var trainIdx = [];
    var valX = null;
    var valY = null;
    if (o.validationData) {
      var vd = o.validationData;
      valX = Array.isArray(vd) ? vd[0] : vd.X;
      var rawValY = Array.isArray(vd) ? vd[1] : vd.Y;
      valY = this._prepareTargets(rawValY, outDim);
      for (var a = 0; a < n; a++) trainIdx.push(a);
    } else if (o.validationSplit && o.validationSplit > 0) {
      var order = shuffledIndices(n, rand);
      var valCount = Math.max(1, Math.floor(n * o.validationSplit));
      var valIdx = order.slice(0, valCount);
      trainIdx = order.slice(valCount);
      valX = valIdx.map(function (i) { return X[i]; });
      valY = valIdx.map(function (i) { return targets[i]; });
    } else {
      for (var b = 0; b < n; b++) trainIdx.push(b);
    }

    var history = { epoch: [], loss: [], accuracy: [], valLoss: [], valAccuracy: [], lr: [] };
    this.history = history;

    for (var epoch = 0; epoch < epochs; epoch++) {
      this.optimizer.beginEpoch(epoch);
      var epochOrder = shuffleData ? shuffled(trainIdx, rand) : trainIdx.slice();
      var epochLossSum = 0;
      var epochSamples = 0;
      var epochCorrect = 0;
      var batchCount = Math.ceil(epochOrder.length / batchSize);

      for (var batchIdx = 0; batchIdx < batchCount; batchIdx++) {
        var slice = epochOrder.slice(batchIdx * batchSize, (batchIdx + 1) * batchSize);
        var batchX = slice.map(function (i) { return X[i]; });
        var batchY = slice.map(function (i) { return targets[i]; });
        var result = this._lossAndGrad(batchX, batchY);
        this._backward(result.dY, result.skipLastActivation);
        this._applyModelRegGrad();
        this.optimizer.step(this.params());
        epochLossSum += result.loss * slice.length;
        epochSamples += slice.length;
        // 以批次預測累計訓練準確率，避免 epoch 結束再做一次完整 forward。
        for (var sIdx = 0; sIdx < slice.length; sIdx++) {
          var predRow = result.predictions[sIdx];
          if (predRow.length === 1) {
            if ((predRow[0] >= 0.5) === (batchY[sIdx][0] >= 0.5)) epochCorrect++;
          } else if (argmax(predRow) === argmax(batchY[sIdx])) {
            epochCorrect++;
          }
        }
        for (var cb = 0; cb < callbacks.length; cb++) {
          var callback = callbacks[cb];
          if (typeof callback === 'object' && typeof callback.onBatch === 'function') {
            callback.onBatch(epoch, batchIdx, { loss: result.loss }, this);
          }
        }
      }

      var logs = {
        epoch: epoch,
        loss: epochSamples ? epochLossSum / epochSamples : 0,
        accuracy: epochSamples ? epochCorrect / epochSamples : 0,
        lr: this.optimizer.lr
      };
      if (valX) {
        var valEval = this.evaluate(valX, valY);
        logs.valLoss = valEval.loss;
        logs.valAccuracy = valEval.accuracy;
      } else {
        logs.valLoss = null;
        logs.valAccuracy = null;
      }
      history.epoch.push(epoch);
      history.loss.push(logs.loss);
      history.accuracy.push(logs.accuracy);
      history.valLoss.push(logs.valLoss);
      history.valAccuracy.push(logs.valAccuracy);
      history.lr.push(logs.lr);

      if (o.verbose && typeof console !== 'undefined') {
        console.log('Epoch ' + (epoch + 1) + '/' + epochs +
          ' loss=' + logs.loss.toFixed(4) +
          ' acc=' + logs.accuracy.toFixed(4) +
          (valX ? ' valLoss=' + logs.valLoss.toFixed(4) +
            ' valAcc=' + logs.valAccuracy.toFixed(4) : ''));
      }

      var stop = false;
      for (var c2 = 0; c2 < callbacks.length; c2++) {
        var cbk = callbacks[c2];
        if (typeof cbk === 'function') {
          if (cbk(epoch, logs, this) === true) stop = true;
        } else if (cbk && typeof cbk.onEpoch === 'function') {
          if (cbk.onEpoch(epoch, logs, this) === true) stop = true;
        }
      }
      if (stop) break;
    }

    if (earlyStopping && earlyStopping.restoreBest) {
      earlyStopping.restore(this);
    }
    history.epochsRun = history.epoch.length;
    history.finalLoss = history.loss.length ? history.loss[history.loss.length - 1] : null;
    history.finalAccuracy = history.accuracy.length
      ? history.accuracy[history.accuracy.length - 1] : null;
    return history;
  };

  // 摘要資訊陣列（供 UI 表格使用）。
  Sequential.prototype.summaryInfo = function () {
    return this.layers.map(function (layer) { return layer.summary(); });
  };

  // 文字版模型摘要。
  Sequential.prototype.summary = function () {
    var lines = [];
    lines.push('模型摘要（Sequential）');
    lines.push('----------------------------------------');
    var info = this.summaryInfo();
    for (var i = 0; i < info.length; i++) {
      var s = info[i];
      var dims = (s.inputDim === null ? '?' : s.inputDim) + ' -> ' +
        (s.outputDim === null ? '?' : s.outputDim);
      var extra = s.activation ? ' [' + s.activation + ']' : '';
      lines.push(s.name + ' (' + s.type + ')' + extra + '  ' + dims +
        '  參數 ' + s.params);
    }
    lines.push('----------------------------------------');
    lines.push('總參數：' + this.countParams());
    if (this.lossFn) lines.push('損失函數：' + this.lossFn.label);
    if (this.optimizer) lines.push('優化器：' + this.optimizer.label + '（lr=' + this.optimizer.lr + '）');
    return lines.join('\n');
  };

  // 序列化為可 JSON 化的物件。
  Sequential.prototype.serialize = function () {
    return {
      format: 'kavalan-nn-sequential',
      version: 1,
      inputDim: this.inputDim(),
      layers: this.layers.map(function (layer) {
        return { config: layer.getConfig(), weights: layer.getWeights() };
      }),
      compile: {
        optimizer: this.optimizer ? this.optimizer.getConfig() : null,
        loss: this.lossFn ? this.lossFn.name : null,
        l1: this.l1,
        l2: this.l2
      },
      history: deepCopy(this.history)
    };
  };

  Sequential.prototype.toJSON = function () {
    return this.serialize();
  };

  Sequential.prototype.serializeJSON = function () {
    return JSON.stringify(this.serialize());
  };

  // 從序列化物件（或 JSON 字串）重建模型。
  Sequential.deserialize = function (data) {
    var obj = typeof data === 'string' ? JSON.parse(data) : data;
    if (!obj || !Array.isArray(obj.layers)) {
      throw new Error('deserialize 需要含 layers 的序列化物件');
    }
    var model = new Sequential();
    if (obj.inputDim) model._inputDim = obj.inputDim;
    for (var i = 0; i < obj.layers.length; i++) {
      var entry = obj.layers[i];
      var layer = createLayer(entry.config);
      model.add(layer);
      if (entry.weights && entry.weights.length) layer.setWeights(entry.weights);
    }
    if (obj.compile) {
      model.compile({
        optimizer: obj.compile.optimizer || 'adam',
        loss: obj.compile.loss || 'mse',
        l1: obj.compile.l1 || 0,
        l2: obj.compile.l2 || 0
      });
    }
    if (obj.history) model.history = deepCopy(obj.history);
    return model;
  };

  Sequential.fromJSON = Sequential.deserialize;

  // 深拷貝模型（結構 + 權重 + 編譯設定）。
  Sequential.prototype.clone = function () {
    return Sequential.deserialize(this.serialize());
  };

  /*
   * 梯度檢查：以中心差分數值梯度驗證反向傳播解析梯度。
   * opts: { epsilon, maxParams, seed }
   * 回傳 { maxError, meanError, checked, passed, tolerance, details }
   * 注意：含 Dropout 的模型請先移除該層或設 rate=0，否則隨機性會干擾。
   */
  Sequential.prototype.gradientCheck = function (X, Y, opts) {
    if (!this._compiled) throw new Error('梯度檢查前需先 compile');
    var o = opts || {};
    var epsilon = o.epsilon || 1e-5;
    var maxParams = o.maxParams || 60;
    var tolerance = o.tolerance || 1e-4;
    var rand = resolveRng(o, 7);
    var batch = isVector(X) ? [X] : X;
    if (!this.layers[0].built && this.layers[0].type !== 'Flatten') {
      this._buildAll(batch[0].length);
    }
    var outDim = this.outputDim();
    var targets = this._prepareTargets(Y, outDim);

    // 解析梯度：forward + backward（推論模式避免 Dropout/BatchNorm 噪聲，
    // 但 BatchNorm 推論模式梯度與損失一致，仍可檢查）。
    var pred = this._forward(batch, false);
    var n = batch.length;
    var d = pred[0].length;
    var lastAct = this._lastActivationName();
    var dY = zeros(n, d);
    var skip = false;
    var i, j;
    if (this.lossFn.name === 'crossEntropy' && lastAct === 'softmax') {
      for (i = 0; i < n; i++) {
        for (j = 0; j < d; j++) dY[i][j] = (pred[i][j] - targets[i][j]) / n;
      }
      skip = true;
    } else if (this.lossFn.name === 'binaryCrossEntropy' && lastAct === 'sigmoid') {
      for (i = 0; i < n; i++) {
        for (j = 0; j < d; j++) dY[i][j] = (pred[i][j] - targets[i][j]) / (n * d);
      }
      skip = true;
    } else {
      dY = this.lossFn.grad(targets, pred);
    }
    this._backward(dY, skip);
    this._applyModelRegGrad();

    // 收集所有參數位置，隨機抽樣檢查。
    var positions = [];
    var params = this.params();
    params.forEach(function (p, pIdx) {
      (function collect(value, grad, path) {
        if (Array.isArray(value)) {
          for (var k = 0; k < value.length; k++) collect(value[k], grad[k], path.concat(k));
        } else {
          positions.push({ paramIndex: pIdx, name: p.name, path: path, analytic: grad });
        }
      })(p.value, p.grad, []);
    });
    var chosen = shuffled(positions, rand).slice(0, Math.min(maxParams, positions.length));

    function getAt(arr, path) {
      var cur = arr;
      for (var k = 0; k < path.length; k++) cur = cur[path[k]];
      return cur;
    }
    function setAt(arr, path, value) {
      var cur = arr;
      for (var k = 0; k < path.length - 1; k++) cur = cur[path[k]];
      cur[path[path.length - 1]] = value;
    }

    var maxError = 0;
    var errorSum = 0;
    var details = [];
    for (var c = 0; c < chosen.length; c++) {
      var pos = chosen[c];
      var param = params[pos.paramIndex];
      var original = getAt(param.value, pos.path);
      setAt(param.value, pos.path, original + epsilon);
      var lossPlus = this._lossValue(batch, targets, true);
      setAt(param.value, pos.path, original - epsilon);
      var lossMinus = this._lossValue(batch, targets, true);
      setAt(param.value, pos.path, original);
      var numeric = (lossPlus - lossMinus) / (2 * epsilon);
      var denom = Math.max(1e-8, Math.abs(numeric) + Math.abs(pos.analytic));
      var relError = Math.abs(numeric - pos.analytic) / denom;
      if (relError > maxError) maxError = relError;
      errorSum += relError;
      details.push({
        name: pos.name,
        path: pos.path.slice(),
        analytic: pos.analytic,
        numeric: numeric,
        relError: relError
      });
    }
    return {
      maxError: maxError,
      meanError: chosen.length ? errorSum / chosen.length : 0,
      checked: chosen.length,
      totalParams: positions.length,
      tolerance: tolerance,
      passed: maxError < tolerance,
      details: details
    };
  };

  // 權重統計（供視覺化或除錯）。
  Sequential.prototype.weightStats = function () {
    var stats = [];
    for (var i = 0; i < this.layers.length; i++) {
      var layer = this.layers[i];
      if (layer.type !== 'Dense' || !layer.built) continue;
      var flat = flattenNested(layer.W);
      var mean = 0;
      var maxAbs = 0;
      var k;
      for (k = 0; k < flat.length; k++) {
        mean += flat[k];
        if (Math.abs(flat[k]) > maxAbs) maxAbs = Math.abs(flat[k]);
      }
      mean /= flat.length;
      var variance = 0;
      for (k = 0; k < flat.length; k++) {
        var diff = flat[k] - mean;
        variance += diff * diff;
      }
      stats.push({
        layer: layer.name,
        count: flat.length,
        mean: mean,
        std: Math.sqrt(variance / flat.length),
        maxAbs: maxAbs
      });
    }
    return stats;
  };

  /* ==========================================================
     十三、資料前處理與切分
     ========================================================== */

  // 訓練 / 測試切分；stratify=true 時依標籤比例切分。
  function trainTestSplit(X, y, opts) {
    var o = opts || {};
    var testRatio = o.testRatio === undefined ? 0.2 : o.testRatio;
    var rand = resolveRng(o, 42);
    var n = X.length;
    if (y && y.length !== n) throw new Error('trainTestSplit X/y 長度不一致');
    var testIdx = [];
    var trainIdx = [];
    if (o.stratify && y && isVector(y)) {
      var byLabel = {};
      for (var i = 0; i < n; i++) {
        var key = y[i];
        if (!byLabel[key]) byLabel[key] = [];
        byLabel[key].push(i);
      }
      for (var label in byLabel) {
        var idx = shuffled(byLabel[label], rand);
        var cut = Math.max(1, Math.round(idx.length * testRatio));
        testIdx = testIdx.concat(idx.slice(0, cut));
        trainIdx = trainIdx.concat(idx.slice(cut));
      }
      trainIdx = shuffled(trainIdx, rand);
      testIdx = shuffled(testIdx, rand);
    } else {
      var order = shuffledIndices(n, rand);
      var testCount = Math.max(1, Math.round(n * testRatio));
      testIdx = order.slice(0, testCount);
      trainIdx = order.slice(testCount);
    }
    function pick(arr, idx) {
      return idx.map(function (i) { return arr[i]; });
    }
    return {
      XTrain: pick(X, trainIdx),
      yTrain: y ? pick(y, trainIdx) : null,
      XTest: pick(X, testIdx),
      yTest: y ? pick(y, testIdx) : null,
      trainIndices: trainIdx,
      testIndices: testIdx
    };
  }

  // K 折交叉驗證索引。
  function kFoldIndices(n, k, opts) {
    var folds = k || 5;
    var rand = resolveRng(opts || {}, 42);
    var order = shuffledIndices(n, rand);
    var result = [];
    var foldSize = Math.floor(n / folds);
    var remainder = n % folds;
    var start = 0;
    for (var f = 0; f < folds; f++) {
      var size = foldSize + (f < remainder ? 1 : 0);
      var testIdx = order.slice(start, start + size);
      var testSet = {};
      testIdx.forEach(function (i) { testSet[i] = true; });
      var trainIdx = order.filter(function (i) { return !testSet[i]; });
      result.push({ trainIndices: trainIdx, testIndices: testIdx });
      start += size;
    }
    return result;
  }

  /*
   * StandardScaler：以訓練集平均與標準差做 z-score 標準化。
   *   var scaler = StandardScaler().fit(XTrain);
   *   var X2 = scaler.transform(XTest);
   */
  function StandardScaler() {
    if (!(this instanceof StandardScaler)) return new StandardScaler();
    this.mean = null;
    this.std = null;
  }
  StandardScaler.prototype.fit = function (X) {
    assertMatrix(X, 'StandardScaler X');
    this.mean = meanAxis0(X);
    var variance = varAxis0(X, this.mean);
    this.std = variance.map(function (v) {
      var s = Math.sqrt(v);
      return s === 0 ? 1 : s;
    });
    return this;
  };
  StandardScaler.prototype.transform = function (X) {
    if (!this.mean) throw new Error('StandardScaler 尚未 fit');
    var single = isVector(X);
    var batch = single ? [X] : X;
    var self = this;
    var out = batch.map(function (row) {
      return row.map(function (v, j) { return (v - self.mean[j]) / self.std[j]; });
    });
    return single ? out[0] : out;
  };
  StandardScaler.prototype.fitTransform = function (X) {
    return this.fit(X).transform(X);
  };
  StandardScaler.prototype.inverseTransform = function (X) {
    if (!this.mean) throw new Error('StandardScaler 尚未 fit');
    var single = isVector(X);
    var batch = single ? [X] : X;
    var self = this;
    var out = batch.map(function (row) {
      return row.map(function (v, j) { return v * self.std[j] + self.mean[j]; });
    });
    return single ? out[0] : out;
  };

  // Min-Max 縮放至 [0,1]（或指定範圍）。
  function MinMaxScaler(range) {
    if (!(this instanceof MinMaxScaler)) return new MinMaxScaler(range);
    this.range = range || [0, 1];
    this.min = null;
    this.max = null;
  }
  MinMaxScaler.prototype.fit = function (X) {
    assertMatrix(X, 'MinMaxScaler X');
    var d = X[0].length;
    this.min = new Array(d).fill(Infinity);
    this.max = new Array(d).fill(-Infinity);
    for (var i = 0; i < X.length; i++) {
      for (var j = 0; j < d; j++) {
        if (X[i][j] < this.min[j]) this.min[j] = X[i][j];
        if (X[i][j] > this.max[j]) this.max[j] = X[i][j];
      }
    }
    return this;
  };
  MinMaxScaler.prototype.transform = function (X) {
    if (!this.min) throw new Error('MinMaxScaler 尚未 fit');
    var single = isVector(X);
    var batch = single ? [X] : X;
    var self = this;
    var lo = this.range[0];
    var span = this.range[1] - this.range[0];
    var out = batch.map(function (row) {
      return row.map(function (v, j) {
        var denom = self.max[j] - self.min[j];
        if (denom === 0) return lo;
        return lo + (v - self.min[j]) / denom * span;
      });
    });
    return single ? out[0] : out;
  };
  MinMaxScaler.prototype.fitTransform = function (X) {
    return this.fit(X).transform(X);
  };

  // 每列正規化為單位長度（L2）。
  function normalizeRows(X) {
    var single = isVector(X);
    var batch = single ? [X] : X;
    var out = batch.map(function (row) {
      var norm = vecNorm(row) || 1;
      return row.map(function (v) { return v / norm; });
    });
    return single ? out[0] : out;
  }

  /* ==========================================================
     十四、評估指標
     ========================================================== */

  function accuracyScore(yTrue, yPred) {
    if (yTrue.length !== yPred.length) throw new Error('accuracyScore 長度不一致');
    var correct = 0;
    for (var i = 0; i < yTrue.length; i++) {
      if (yTrue[i] === yPred[i]) correct++;
    }
    return yTrue.length ? correct / yTrue.length : 0;
  }

  // 混淆矩陣：cm[真實][預測]。
  function confusionMatrix(yTrue, yPred, numClasses) {
    var k = numClasses || 0;
    var i;
    if (!k) {
      for (i = 0; i < yTrue.length; i++) {
        if (yTrue[i] + 1 > k) k = yTrue[i] + 1;
        if (yPred[i] + 1 > k) k = yPred[i] + 1;
      }
    }
    var cm = zeros(k, k);
    for (i = 0; i < yTrue.length; i++) cm[yTrue[i]][yPred[i]]++;
    return cm;
  }

  // 每類別 precision / recall / F1 與巨集平均。
  function precisionRecallF1(yTrue, yPred, numClasses) {
    var cm = confusionMatrix(yTrue, yPred, numClasses);
    var k = cm.length;
    var perClass = [];
    var sumP = 0, sumR = 0, sumF = 0;
    for (var c = 0; c < k; c++) {
      var tp = cm[c][c];
      var fp = 0, fn = 0, support = 0;
      for (var i = 0; i < k; i++) {
        if (i !== c) {
          fp += cm[i][c];
          fn += cm[c][i];
        }
        support += cm[c][i];
      }
      var precision = tp + fp > 0 ? tp / (tp + fp) : 0;
      var recall = tp + fn > 0 ? tp / (tp + fn) : 0;
      var f1 = precision + recall > 0
        ? 2 * precision * recall / (precision + recall) : 0;
      perClass.push({
        label: c, precision: precision, recall: recall, f1: f1, support: support
      });
      sumP += precision;
      sumR += recall;
      sumF += f1;
    }
    return {
      perClass: perClass,
      macroPrecision: k ? sumP / k : 0,
      macroRecall: k ? sumR / k : 0,
      macroF1: k ? sumF / k : 0,
      accuracy: accuracyScore(yTrue, yPred),
      confusionMatrix: cm
    };
  }

  // 文字版分類報告。
  function classificationReport(yTrue, yPred, numClasses) {
    var report = precisionRecallF1(yTrue, yPred, numClasses);
    var lines = ['分類報告', '類別\tPrecision\tRecall\tF1\t樣本數'];
    report.perClass.forEach(function (c) {
      lines.push(c.label + '\t' + c.precision.toFixed(3) + '\t' +
        c.recall.toFixed(3) + '\t' + c.f1.toFixed(3) + '\t' + c.support);
    });
    lines.push('準確率：' + report.accuracy.toFixed(4) +
      '，巨集 F1：' + report.macroF1.toFixed(4));
    return lines.join('\n');
  }

  function meanSquaredError(yTrue, yPred) {
    var yt = isVector(yTrue) ? yTrue.map(function (v) { return [v]; }) : yTrue;
    var yp = isVector(yPred) ? yPred.map(function (v) { return [v]; }) : yPred;
    return mse.value(yt, yp);
  }

  function r2Score(yTrue, yPred) {
    var yt = flattenNested(yTrue);
    var yp = flattenNested(yPred);
    var mean = 0;
    var i;
    for (i = 0; i < yt.length; i++) mean += yt[i];
    mean /= yt.length;
    var ssRes = 0, ssTot = 0;
    for (i = 0; i < yt.length; i++) {
      ssRes += (yt[i] - yp[i]) * (yt[i] - yp[i]);
      ssTot += (yt[i] - mean) * (yt[i] - mean);
    }
    return ssTot === 0 ? 0 : 1 - ssRes / ssTot;
  }

  /*
   * 二元分類 ROC AUC（Mann-Whitney U 統計量，處理平手）。
   * yTrue 為 0/1，scores 為正類分數。
   */
  function rocAuc(yTrue, scores) {
    var pos = [];
    var neg = [];
    for (var i = 0; i < yTrue.length; i++) {
      if (yTrue[i] === 1) pos.push(scores[i]);
      else neg.push(scores[i]);
    }
    if (!pos.length || !neg.length) return 0.5;
    var wins = 0;
    for (var a = 0; a < pos.length; a++) {
      for (var b = 0; b < neg.length; b++) {
        if (pos[a] > neg[b]) wins += 1;
        else if (pos[a] === neg[b]) wins += 0.5;
      }
    }
    return wins / (pos.length * neg.length);
  }

  var metrics = {
    accuracyScore: accuracyScore,
    confusionMatrix: confusionMatrix,
    precisionRecallF1: precisionRecallF1,
    classificationReport: classificationReport,
    meanSquaredError: meanSquaredError,
    r2Score: r2Score,
    rocAuc: rocAuc
  };

  /* ==========================================================
     十五、合成資料集
     每個產生器回傳 { X, y, labels, numClasses, name }：
       X 為特徵矩陣、labels 為整數標籤、y 為 one-hot。
     ========================================================== */

  function finalizeDataset(name, X, labels, numClasses, rand) {
    // 洗牌，避免同類別連續出現影響小批次訓練。
    var order = shuffledIndices(X.length, rand);
    var Xs = order.map(function (i) { return X[i]; });
    var ls = order.map(function (i) { return labels[i]; });
    return {
      name: name,
      X: Xs,
      labels: ls,
      y: oneHot(ls, numClasses),
      numClasses: numClasses
    };
  }

  /*
   * XOR：四個角落 (±1, ±1) 加高斯噪聲，標籤為座標符號的 XOR。
   * opts.mode='uniform' 時改為均勻分布於 [-1,1]^2。
   */
  function makeXOR(n, opts) {
    var o = opts || {};
    var count = n || 200;
    var noise = o.noise === undefined ? 0.15 : o.noise;
    var rand = resolveRng(o, 42);
    var corners = [[-1, -1], [-1, 1], [1, -1], [1, 1]];
    var X = [];
    var labels = [];
    for (var i = 0; i < count; i++) {
      var x, y;
      if (o.mode === 'uniform') {
        x = rand.range(-1, 1);
        y = rand.range(-1, 1);
      } else {
        var corner = corners[i % 4];
        x = corner[0] + rand.gauss(0, noise);
        y = corner[1] + rand.gauss(0, noise);
      }
      var label = (x > 0) !== (y > 0) ? 1 : 0;
      X.push([x, y]);
      labels.push(label);
    }
    return finalizeDataset('xor', X, labels, 2, rand);
  }

  // 同心圓：內圓為類別 0、外環為類別 1。
  function makeCircles(n, opts) {
    var o = opts || {};
    var count = n || 300;
    var noise = o.noise === undefined ? 0.05 : o.noise;
    var factor = o.factor === undefined ? 0.5 : o.factor;
    var rand = resolveRng(o, 42);
    var X = [];
    var labels = [];
    var half = Math.floor(count / 2);
    var i, angle, r;
    for (i = 0; i < half; i++) {
      angle = rand() * 2 * Math.PI;
      r = 1 + rand.gauss(0, noise);
      X.push([r * Math.cos(angle), r * Math.sin(angle)]);
      labels.push(1);
    }
    for (i = half; i < count; i++) {
      angle = rand() * 2 * Math.PI;
      r = factor + rand.gauss(0, noise);
      X.push([r * Math.cos(angle), r * Math.sin(angle)]);
      labels.push(0);
    }
    return finalizeDataset('circles', X, labels, 2, rand);
  }

  // 雙月形：兩個交錯的半圓。
  function makeMoons(n, opts) {
    var o = opts || {};
    var count = n || 300;
    var noise = o.noise === undefined ? 0.08 : o.noise;
    var rand = resolveRng(o, 42);
    var X = [];
    var labels = [];
    var half = Math.floor(count / 2);
    var i, angle;
    for (i = 0; i < half; i++) {
      angle = rand() * Math.PI;
      X.push([
        Math.cos(angle) + rand.gauss(0, noise),
        Math.sin(angle) + rand.gauss(0, noise)
      ]);
      labels.push(0);
    }
    for (i = half; i < count; i++) {
      angle = rand() * Math.PI;
      X.push([
        1 - Math.cos(angle) + rand.gauss(0, noise),
        0.5 - Math.sin(angle) + rand.gauss(0, noise)
      ]);
      labels.push(1);
    }
    return finalizeDataset('moons', X, labels, 2, rand);
  }

  /*
   * 高斯群集：centers 可為數字（自動在圓上產生中心）或座標陣列。
   */
  function makeBlobs(n, opts) {
    var o = opts || {};
    var count = n || 300;
    var std = o.clusterStd === undefined ? 0.6 : o.clusterStd;
    var rand = resolveRng(o, 42);
    var centers = o.centers;
    if (!centers || typeof centers === 'number') {
      var k = centers || 3;
      centers = [];
      for (var c = 0; c < k; c++) {
        var angle = 2 * Math.PI * c / k;
        centers.push([2.2 * Math.cos(angle), 2.2 * Math.sin(angle)]);
      }
    }
    var X = [];
    var labels = [];
    for (var i = 0; i < count; i++) {
      var label = i % centers.length;
      var center = centers[label];
      var point = center.map(function (v) { return v + rand.gauss(0, std); });
      X.push(point);
      labels.push(label);
    }
    return finalizeDataset('blobs', X, labels, centers.length, rand);
  }

  /*
   * 螺旋：classes 條交錯螺旋臂，經典的難分類問題。
   * opts.turns 控制圈數，noise 控制徑向/角度噪聲。
   */
  function makeSpiral(n, opts) {
    var o = opts || {};
    var count = n || 300;
    var classes = o.classes || 2;
    var noise = o.noise === undefined ? 0.08 : o.noise;
    var turns = o.turns === undefined ? 1.5 : o.turns;
    var rand = resolveRng(o, 42);
    var X = [];
    var labels = [];
    var perClass = Math.floor(count / classes);
    for (var c = 0; c < classes; c++) {
      var num = c === classes - 1 ? count - perClass * (classes - 1) : perClass;
      for (var i = 0; i < num; i++) {
        var t = num === 1 ? 0 : i / (num - 1);
        var radius = 0.15 + 0.85 * t;
        var angle = turns * 2 * Math.PI * t + 2 * Math.PI * c / classes;
        angle += rand.gauss(0, noise);
        radius += rand.gauss(0, noise * 0.4);
        X.push([radius * Math.cos(angle), radius * Math.sin(angle)]);
        labels.push(c);
      }
    }
    return finalizeDataset('spiral', X, labels, classes, rand);
  }

  // 線性可分二元資料（感知器教學用）。
  function makeLinearlySeparable(n, opts) {
    var o = opts || {};
    var count = n || 200;
    var margin = o.margin === undefined ? 0.4 : o.margin;
    var rand = resolveRng(o, 42);
    var w = [rand.gauss(), rand.gauss()];
    var norm = vecNorm(w) || 1;
    w = [w[0] / norm, w[1] / norm];
    var X = [];
    var labels = [];
    var guard = 0;
    while (X.length < count && guard < count * 100) {
      guard++;
      var x = rand.range(-2, 2);
      var y = rand.range(-2, 2);
      var score = w[0] * x + w[1] * y;
      if (Math.abs(score) < margin) continue;
      X.push([x, y]);
      labels.push(score > 0 ? 1 : 0);
    }
    var data = finalizeDataset('linear', X, labels, 2, rand);
    data.trueWeights = w;
    return data;
  }

  // 一維迴歸資料：y = sin(x) + 噪聲（或自訂函數）。
  function makeRegression(n, opts) {
    var o = opts || {};
    var count = n || 200;
    var noise = o.noise === undefined ? 0.1 : o.noise;
    var rand = resolveRng(o, 42);
    var fn = o.fn || function (x) { return Math.sin(x); };
    var xMin = o.xMin === undefined ? -Math.PI : o.xMin;
    var xMax = o.xMax === undefined ? Math.PI : o.xMax;
    var X = [];
    var Y = [];
    for (var i = 0; i < count; i++) {
      var x = rand.range(xMin, xMax);
      X.push([x]);
      Y.push([fn(x) + rand.gauss(0, noise)]);
    }
    return { name: 'regression', X: X, Y: Y, y: Y };
  }

  var datasets = {
    makeXOR: makeXOR,
    makeCircles: makeCircles,
    makeMoons: makeMoons,
    makeBlobs: makeBlobs,
    makeSpiral: makeSpiral,
    makeLinearlySeparable: makeLinearlySeparable,
    makeRegression: makeRegression
  };

  /* ==========================================================
     十六、程序化手寫數字
     每個數字由一至數條筆畫折線（polyline）定義於 [0,1]x[0,1]
     座標系（y 向下，與影像一致）。renderDigit 計算每個像素到
     筆畫線段的最短距離，依筆寬轉成灰階強度，並可加入仿射
     抖動（平移 / 縮放 / 旋轉 / 剪切）與噪聲，模擬手寫變化。
     ========================================================== */

  // 橢圓弧取樣點；角度以弧度計，y 向下。
  function arcPoints(cx, cy, rx, ry, startAngle, endAngle, steps) {
    var pts = [];
    var n = steps || 24;
    for (var i = 0; i <= n; i++) {
      var a = startAngle + (endAngle - startAngle) * i / n;
      pts.push([cx + rx * Math.cos(a), cy + ry * Math.sin(a)]);
    }
    return pts;
  }

  // 二次貝茲曲線取樣。
  function quadBezier(p0, p1, p2, steps) {
    var pts = [];
    var n = steps || 16;
    for (var i = 0; i <= n; i++) {
      var t = i / n;
      var u = 1 - t;
      pts.push([
        u * u * p0[0] + 2 * u * t * p1[0] + t * t * p2[0],
        u * u * p0[1] + 2 * u * t * p1[1] + t * t * p2[1]
      ]);
    }
    return pts;
  }

  // 三次貝茲曲線取樣。
  function cubicBezier(p0, p1, p2, p3, steps) {
    var pts = [];
    var n = steps || 20;
    for (var i = 0; i <= n; i++) {
      var t = i / n;
      var u = 1 - t;
      pts.push([
        u * u * u * p0[0] + 3 * u * u * t * p1[0] + 3 * u * t * t * p2[0] + t * t * t * p3[0],
        u * u * u * p0[1] + 3 * u * u * t * p1[1] + 3 * u * t * t * p2[1] + t * t * t * p3[1]
      ]);
    }
    return pts;
  }

  // 串接多段折線（去除接縫重複點）。
  function joinStrokes() {
    var out = [];
    for (var i = 0; i < arguments.length; i++) {
      var seg = arguments[i];
      for (var j = 0; j < seg.length; j++) {
        if (out.length && j === 0) continue;
        out.push(seg[j]);
      }
    }
    return out;
  }

  var PI = Math.PI;

  /*
   * 數字筆畫定義表。座標刻意留邊距（x 約 0.22-0.78，y 約 0.12-0.88），
   * 抖動後仍大致落在畫面內。
   */
  var DIGIT_STROKES = [
    // 0：橢圓一圈
    [arcPoints(0.5, 0.5, 0.27, 0.38, -PI / 2, 3 * PI / 2, 40)],
    // 1：斜旗 + 直桿，另加底線
    [
      joinStrokes([[0.36, 0.3]], [[0.54, 0.13], [0.54, 0.87]]),
      [[0.36, 0.87], [0.72, 0.87]]
    ],
    // 2：上弧 -> 斜下 -> 底線
    [joinStrokes(
      arcPoints(0.5, 0.33, 0.26, 0.21, PI, 0.15 * PI, 24),
      quadBezier([0.74, 0.42], [0.62, 0.62], [0.27, 0.85], 18),
      [[0.76, 0.85]]
    )],
    // 3：上下兩個右弧
    [joinStrokes(
      arcPoints(0.48, 0.31, 0.25, 0.19, -0.85 * PI, 0.55 * PI, 26),
      arcPoints(0.48, 0.68, 0.27, 0.21, -0.55 * PI, 0.9 * PI, 26)
    )],
    // 4：斜線、橫線、直桿
    [
      [[0.62, 0.12], [0.26, 0.62]],
      [[0.2, 0.62], [0.8, 0.62]],
      [[0.62, 0.12], [0.62, 0.88]]
    ],
    // 5：頂線、左直、肚弧
    [joinStrokes(
      [[0.74, 0.14], [0.3, 0.14], [0.3, 0.44]],
      cubicBezier([0.3, 0.44], [0.52, 0.38], [0.76, 0.48], [0.74, 0.68], 16),
      arcPoints(0.5, 0.68, 0.25, 0.2, -0.15 * PI, 0.95 * PI, 22)
    )],
    // 6：由上右斜入，下方成環
    [joinStrokes(
      cubicBezier([0.68, 0.16], [0.42, 0.3], [0.27, 0.52], [0.26, 0.68], 20),
      arcPoints(0.5, 0.68, 0.25, 0.21, PI, PI + 2 * PI, 34)
    )],
    // 7：頂線 + 斜桿，另加橫槓
    [
      joinStrokes([[0.24, 0.14], [0.78, 0.14]], [[0.42, 0.88]]),
      [[0.42, 0.52], [0.66, 0.52]]
    ],
    // 8：上小環 + 下大環
    [
      arcPoints(0.5, 0.32, 0.21, 0.2, -PI / 2, 3 * PI / 2, 32),
      arcPoints(0.5, 0.69, 0.26, 0.21, -PI / 2, 3 * PI / 2, 36)
    ],
    // 9：上環 + 向下收尾
    [joinStrokes(
      arcPoints(0.5, 0.33, 0.25, 0.21, -PI / 2, 3 * PI / 2, 34),
      cubicBezier([0.75, 0.36], [0.72, 0.62], [0.52, 0.82], [0.34, 0.86], 18)
    )]
  ];

  // 點到線段的最短距離。
  function pointSegmentDistance(px, py, ax, ay, bx, by) {
    var dx = bx - ax;
    var dy = by - ay;
    var lenSq = dx * dx + dy * dy;
    var t = 0;
    if (lenSq > 0) {
      t = ((px - ax) * dx + (py - ay) * dy) / lenSq;
      t = clamp(t, 0, 1);
    }
    var cx = ax + t * dx;
    var cy = ay + t * dy;
    var ddx = px - cx;
    var ddy = py - cy;
    return Math.sqrt(ddx * ddx + ddy * ddy);
  }

  /*
   * 對筆畫套用仿射抖動：以中心 (0.5,0.5) 為基準做
   * 縮放、旋轉、剪切，再平移。jitter 為強度倍率（0 = 無抖動）。
   */
  function jitterStrokes(strokes, rand, jitter) {
    if (!jitter) return strokes;
    var tx = rand.gauss(0, 0.035 * jitter);
    var ty = rand.gauss(0, 0.035 * jitter);
    var scaleX = 1 + rand.gauss(0, 0.07 * jitter);
    var scaleY = 1 + rand.gauss(0, 0.07 * jitter);
    var angle = rand.gauss(0, 0.07 * jitter);
    var shear = rand.gauss(0, 0.06 * jitter);
    var cosA = Math.cos(angle);
    var sinA = Math.sin(angle);
    return strokes.map(function (stroke) {
      return stroke.map(function (pt) {
        var x = (pt[0] - 0.5) * scaleX;
        var y = (pt[1] - 0.5) * scaleY;
        x += shear * y;
        var rx = x * cosA - y * sinA;
        var ry = x * sinA + y * cosA;
        return [rx + 0.5 + tx, ry + 0.5 + ty];
      });
    });
  }

  /*
   * renderDigit(digit, opts) -> 一維灰階陣列（長度 size*size，值域 [0,1]）
   * opts: { size=14, jitter=1, noise=0.03, strokeWidth, rng, seed }
   * strokeWidth 以正規化座標計，預設依 size 調整（約 1.6 像素寬）。
   * 回傳陣列附帶 .size 與 .digit 屬性，方便呼叫端辨識。
   */
  function renderDigit(digit, opts) {
    var o = opts || {};
    var d = Math.floor(digit);
    if (d < 0 || d > 9) throw new Error('renderDigit 數字必須在 0-9');
    var size = o.size || 14;
    var jitter = o.jitter === undefined ? 1 : o.jitter;
    var noise = o.noise === undefined ? 0.03 : o.noise;
    var rand = resolveRng(o, 42);
    var strokeWidth = o.strokeWidth || (1.7 / size);
    if (jitter > 0 && o.varyStrokeWidth !== false) {
      strokeWidth *= 1 + rand.gauss(0, 0.18 * jitter);
      if (strokeWidth < 0.4 / size) strokeWidth = 0.4 / size;
    }
    var strokes = jitterStrokes(DIGIT_STROKES[d], rand, jitter);

    // 預先攤平所有線段，並計算包圍盒以加速距離計算。
    var segments = [];
    strokes.forEach(function (stroke) {
      for (var i = 0; i < stroke.length - 1; i++) {
        var ax = stroke[i][0], ay = stroke[i][1];
        var bx = stroke[i + 1][0], by = stroke[i + 1][1];
        segments.push([ax, ay, bx, by,
          Math.min(ax, bx), Math.max(ax, bx),
          Math.min(ay, by), Math.max(ay, by)]);
      }
    });

    var halfWidth = strokeWidth / 2;
    var softness = 1.2 / size; // 邊緣羽化寬度，模擬抗鋸齒
    var reach = halfWidth + softness;
    var reachSq = reach * reach;
    var halfSq = halfWidth * halfWidth;
    var pixels = new Array(size * size);
    for (var row = 0; row < size; row++) {
      var py = (row + 0.5) / size;
      for (var col = 0; col < size; col++) {
        var px = (col + 0.5) / size;
        // 只需知道 reach 以內的最小距離（更遠者強度為 0），
        // 以平方距離比較、包圍盒剪枝，命中筆芯即提早結束。
        var minDistSq = reachSq;
        for (var s = 0; s < segments.length; s++) {
          var seg = segments[s];
          if (px < seg[4] - reach || px > seg[5] + reach ||
              py < seg[6] - reach || py > seg[7] + reach) continue;
          var dx = seg[2] - seg[0];
          var dy = seg[3] - seg[1];
          var lenSq = dx * dx + dy * dy;
          var t = 0;
          if (lenSq > 0) {
            t = ((px - seg[0]) * dx + (py - seg[1]) * dy) / lenSq;
            if (t < 0) t = 0;
            else if (t > 1) t = 1;
          }
          var ddx = px - (seg[0] + t * dx);
          var ddy = py - (seg[1] + t * dy);
          var distSq = ddx * ddx + ddy * ddy;
          if (distSq < minDistSq) {
            minDistSq = distSq;
            if (minDistSq <= halfSq) break;
          }
        }
        var minDist = Math.sqrt(minDistSq);
        var intensity;
        if (minDist <= halfWidth) {
          intensity = 1;
        } else if (minDist >= halfWidth + softness) {
          intensity = 0;
        } else {
          var t = (minDist - halfWidth) / softness;
          intensity = 1 - t * t * (3 - 2 * t); // smoothstep 羽化
        }
        if (noise > 0) intensity += rand.gauss(0, noise);
        intensity = clamp(intensity, 0, 1);
        // 微小背景噪聲歸零：視覺無差異，且讓輸入稀疏、加速矩陣運算。
        if (intensity < 0.04) intensity = 0;
        pixels[row * size + col] = intensity;
      }
    }
    pixels.size = size;
    pixels.digit = d;
    return pixels;
  }

  // 二維版本：回傳 size x size 矩陣。
  function renderDigit2D(digit, opts) {
    var o = opts || {};
    var size = o.size || 14;
    var flat = renderDigit(digit, o);
    var out = [];
    for (var r = 0; r < size; r++) {
      out.push(flat.slice(r * size, (r + 1) * size));
    }
    return out;
  }

  // 把灰階像素轉成 ASCII 藝術字串（除錯與終端機展示用）。
  function digitToAscii(pixels, size) {
    var s = size || pixels.size || Math.round(Math.sqrt(pixels.length));
    var chars = ' .:-=+*#%@';
    var lines = [];
    for (var r = 0; r < s; r++) {
      var line = '';
      for (var c = 0; c < s; c++) {
        var v = clamp(pixels[r * s + c], 0, 1);
        line += chars[Math.min(chars.length - 1, Math.floor(v * chars.length))];
      }
      lines.push(line);
    }
    return lines.join('\n');
  }

  /*
   * 平移影像（資料增強）：dx, dy 以像素計，超出範圍補 0。
   */
  function shiftImage(pixels, size, dx, dy) {
    var out = new Array(size * size).fill(0);
    for (var r = 0; r < size; r++) {
      for (var c = 0; c < size; c++) {
        var sr = r - dy;
        var sc = c - dx;
        if (sr >= 0 && sr < size && sc >= 0 && sc < size) {
          out[r * size + c] = pixels[sr * size + sc];
        }
      }
    }
    out.size = size;
    return out;
  }

  // 最近鄰縮放方形灰階影像（predictDigit 輸入尺寸不符時使用）。
  function resizeImage(pixels, fromSize, toSize) {
    if (fromSize === toSize) return pixels.slice();
    var out = new Array(toSize * toSize);
    for (var r = 0; r < toSize; r++) {
      var sr = Math.min(fromSize - 1, Math.floor(r * fromSize / toSize));
      for (var c = 0; c < toSize; c++) {
        var sc = Math.min(fromSize - 1, Math.floor(c * fromSize / toSize));
        out[r * toSize + c] = pixels[sr * fromSize + sc];
      }
    }
    out.size = toSize;
    return out;
  }

  /*
   * makeDigitDataset(n, opts) -> { X, y, labels, size, numClasses }
   * X 為正規化攤平像素（[0,1]），y 為 one-hot，labels 為數字。
   * 預設各數字均衡產生後洗牌。
   */
  function makeDigitDataset(n, opts) {
    var o = opts || {};
    var count = n || 1000;
    var size = o.size || 14;
    var rand = resolveRng(o, 42);
    var labels = [];
    var i;
    if (o.balance === false) {
      for (i = 0; i < count; i++) labels.push(rand.int(0, 9));
    } else {
      for (i = 0; i < count; i++) labels.push(i % 10);
    }
    var X = new Array(count);
    for (i = 0; i < count; i++) {
      var img = renderDigit(labels[i], {
        size: size,
        jitter: o.jitter === undefined ? 1 : o.jitter,
        noise: o.noise === undefined ? 0.03 : o.noise,
        strokeWidth: o.strokeWidth,
        rng: rand
      });
      // 轉為純陣列（去掉附加屬性）再存入資料集。
      X[i] = Array.prototype.slice.call(img);
    }
    var order = shuffledIndices(count, rand);
    var Xs = order.map(function (idx) { return X[idx]; });
    var ls = order.map(function (idx) { return labels[idx]; });
    return {
      name: 'digits',
      X: Xs,
      labels: ls,
      y: oneHot(ls, 10),
      size: size,
      numClasses: 10
    };
  }

  /*
   * trainDigitRecognizer(opts)：訓練 MLP 辨識程序化數字。
   * opts: { size=14, nTrain=1200, nTest=400, hidden=48, hidden2,
   *         epochs=10, batchSize=32, lr=0.005, seed=42, jitter, noise,
   *         dropout, callbacks }
   * 訓練與測試資料以不同種子流產生，確保 held-out 評估誠實。
   * 回傳 { model, history, accuracy, testAccuracy, confusionMatrix,
   *        size, predictDigit(pixels) }
   */
  function trainDigitRecognizer(opts) {
    var o = opts || {};
    var size = o.size || 14;
    var nTrain = o.nTrain || 1200;
    var nTest = o.nTest || 400;
    var hidden = o.hidden || 48;
    var epochs = o.epochs || 10;
    var batchSize = o.batchSize || 32;
    var lr = o.lr || 0.005;
    var seed = o.seed === undefined ? 42 : o.seed;
    var jitter = o.jitter === undefined ? 1 : o.jitter;
    var noise = o.noise === undefined ? 0.03 : o.noise;

    var trainData = makeDigitDataset(nTrain, {
      size: size, seed: seed, jitter: jitter, noise: noise
    });
    var testData = makeDigitDataset(nTest, {
      size: size, seed: seed + 100000, jitter: jitter, noise: noise
    });

    var model = new Sequential();
    model.add(new Dense(hidden, {
      inputDim: size * size,
      activation: o.activation || 'relu',
      seed: seed + 1
    }));
    if (o.dropout) model.add(new Dropout(o.dropout, { seed: seed + 2 }));
    if (o.hidden2) {
      model.add(new Dense(o.hidden2, {
        activation: o.activation || 'relu',
        seed: seed + 3
      }));
    }
    model.add(new Dense(10, { activation: 'softmax', seed: seed + 4 }));
    model.compile({
      optimizer: new Adam({ lr: lr }),
      loss: 'crossEntropy',
      l2: o.l2 || 0
    });

    var history = model.fit(trainData.X, trainData.y, {
      epochs: epochs,
      batchSize: batchSize,
      seed: seed + 5,
      callbacks: o.callbacks,
      verbose: o.verbose
    });

    var testPred = model.predictLabels(testData.X);
    var testAccuracy = accuracyScore(testData.labels, testPred);
    var trainAccuracy = model.accuracy(trainData.X, trainData.y);
    var cm = confusionMatrix(testData.labels, testPred, 10);

    function predictDigit(pixels) {
      var flat;
      if (isMatrix(pixels)) {
        flat = flattenNested(pixels);
      } else if (Array.isArray(pixels)) {
        flat = pixels.slice();
      } else {
        throw new Error('predictDigit 需要像素陣列');
      }
      // 若像素值域像 0-255，自動正規化。
      var max = 0;
      for (var i = 0; i < flat.length; i++) if (flat[i] > max) max = flat[i];
      if (max > 1.5) {
        flat = flat.map(function (v) { return v / 255; });
      }
      var inSize = Math.round(Math.sqrt(flat.length));
      if (inSize * inSize !== flat.length) {
        throw new Error('predictDigit 像素數必須是完全平方數，收到 ' + flat.length);
      }
      if (inSize !== size) flat = resizeImage(flat, inSize, size);
      var probs = model.predict(flat);
      var digit = argmax(probs);
      return {
        digit: digit,
        label: digit,
        confidence: probs[digit],
        probabilities: probs.slice()
      };
    }

    return {
      model: model,
      history: history,
      accuracy: testAccuracy,
      testAccuracy: testAccuracy,
      trainAccuracy: trainAccuracy,
      confusionMatrix: cm,
      size: size,
      predictDigit: predictDigit
    };
  }

  /* ==========================================================
     十七、決策邊界與視覺化輔助
     ========================================================== */

  /*
   * decisionGrid(model, bounds, res)：
   * 在二維平面上均勻取格點，逐點預測類別，供畫布繪製決策邊界。
   * bounds: { xMin, xMax, yMin, yMax } 或 [xMin, xMax, yMin, yMax]
   * res: 每邊格點數（數字）或 { nx, ny }
   * 回傳 { xs, ys, grid, confidence, probabilities, bounds, res }
   *   grid[row][col] 為預測類別；row=0 對應 yMax（影像座標由上而下），
   *   ys 陣列與列對應（遞減），xs 與欄對應（遞增）。
   *   confidence 為該點最高類別機率（或二元輸出距 0.5 的距離正規化）。
   */
  function decisionGrid(model, bounds, res) {
    if (!model || typeof model.predict !== 'function') {
      throw new Error('decisionGrid 需要具備 predict 的模型');
    }
    var b = bounds || {};
    var xMin, xMax, yMin, yMax;
    if (Array.isArray(b)) {
      xMin = b[0]; xMax = b[1]; yMin = b[2]; yMax = b[3];
    } else {
      xMin = b.xMin === undefined ? -1.5 : b.xMin;
      xMax = b.xMax === undefined ? 1.5 : b.xMax;
      yMin = b.yMin === undefined ? -1.5 : b.yMin;
      yMax = b.yMax === undefined ? 1.5 : b.yMax;
    }
    var nx, ny;
    if (res && typeof res === 'object') {
      nx = res.nx || res.x || 40;
      ny = res.ny || res.y || nx;
    } else {
      nx = res || 40;
      ny = nx;
    }
    var xs = new Array(nx);
    var ys = new Array(ny);
    var i, j;
    for (i = 0; i < nx; i++) {
      xs[i] = nx === 1 ? (xMin + xMax) / 2 : xMin + (xMax - xMin) * i / (nx - 1);
    }
    for (j = 0; j < ny; j++) {
      ys[j] = ny === 1 ? (yMin + yMax) / 2 : yMax - (yMax - yMin) * j / (ny - 1);
    }
    // 一次批次預測所有格點，效率遠高於逐點呼叫。
    var points = [];
    for (j = 0; j < ny; j++) {
      for (i = 0; i < nx; i++) points.push([xs[i], ys[j]]);
    }
    var preds = model.predict(points);
    var grid = [];
    var confidence = [];
    var probabilities = [];
    var idx = 0;
    for (j = 0; j < ny; j++) {
      var gridRow = new Array(nx);
      var confRow = new Array(nx);
      var probRow = new Array(nx);
      for (i = 0; i < nx; i++) {
        var p = preds[idx++];
        probRow[i] = p.slice();
        if (p.length === 1) {
          gridRow[i] = p[0] >= 0.5 ? 1 : 0;
          confRow[i] = Math.abs(p[0] - 0.5) * 2;
        } else {
          var best = argmax(p);
          gridRow[i] = best;
          confRow[i] = p[best];
        }
      }
      grid.push(gridRow);
      confidence.push(confRow);
      probabilities.push(probRow);
    }
    return {
      xs: xs,
      ys: ys,
      grid: grid,
      confidence: confidence,
      probabilities: probabilities,
      bounds: { xMin: xMin, xMax: xMax, yMin: yMin, yMax: yMax },
      res: { nx: nx, ny: ny }
    };
  }

  // 依資料範圍自動推估決策邊界範圍（加邊距）。
  function dataBounds(X, padRatio) {
    var pad = padRatio === undefined ? 0.15 : padRatio;
    var xMin = Infinity, xMax = -Infinity, yMin = Infinity, yMax = -Infinity;
    for (var i = 0; i < X.length; i++) {
      if (X[i][0] < xMin) xMin = X[i][0];
      if (X[i][0] > xMax) xMax = X[i][0];
      if (X[i][1] < yMin) yMin = X[i][1];
      if (X[i][1] > yMax) yMax = X[i][1];
    }
    var dx = (xMax - xMin) * pad || 0.5;
    var dy = (yMax - yMin) * pad || 0.5;
    return { xMin: xMin - dx, xMax: xMax + dx, yMin: yMin - dy, yMax: yMax + dy };
  }

  /* ==========================================================
     十八、便利建構器與交叉驗證
     ========================================================== */

  /*
   * buildMLP({ inputDim, hidden: [64, 32], outputDim, activation,
   *            outputActivation, dropout, batchNorm, seed,
   *            optimizer, loss, l1, l2 })
   * 一行建立常見的多層感知器。
   */
  function buildMLP(opts) {
    var o = opts || {};
    if (!o.inputDim || !o.outputDim) throw new Error('buildMLP 需要 inputDim 與 outputDim');
    var hidden = o.hidden === undefined ? [64] : o.hidden;
    if (typeof hidden === 'number') hidden = [hidden];
    var activation = o.activation || 'relu';
    var seed = o.seed === undefined ? 42 : o.seed;
    var model = new Sequential();
    var dim = o.inputDim;
    hidden.forEach(function (units, idx) {
      model.add(new Dense(units, {
        inputDim: idx === 0 ? dim : undefined,
        activation: o.batchNorm ? 'linear' : activation,
        seed: seed + idx * 10
      }));
      if (o.batchNorm) {
        model.add(new BatchNorm());
        model.add(new ActivationLayer(activation));
      }
      if (o.dropout) model.add(new Dropout(o.dropout, { seed: seed + idx * 10 + 1 }));
      dim = units;
    });
    var outAct = o.outputActivation ||
      (o.outputDim > 1 ? 'softmax' : 'sigmoid');
    model.add(new Dense(o.outputDim, {
      activation: outAct,
      seed: seed + 999
    }));
    model.compile({
      optimizer: o.optimizer || new Adam({ lr: o.lr || 0.005 }),
      loss: o.loss || (o.outputDim > 1 ? 'crossEntropy' : 'binaryCrossEntropy'),
      l1: o.l1 || 0,
      l2: o.l2 || 0
    });
    return model;
  }

  /*
   * crossValidate(modelFactory, X, labels, opts)：
   * K 折交叉驗證，回傳每折準確率與平均。
   * modelFactory() 需回傳已 compile 的新模型。
   */
  function crossValidate(modelFactory, X, labels, opts) {
    var o = opts || {};
    var k = o.k || 5;
    var epochs = o.epochs || 30;
    var batchSize = o.batchSize || 32;
    var numClasses = o.numClasses || (Math.max.apply(null, labels) + 1);
    var folds = kFoldIndices(X.length, k, { seed: o.seed });
    var scores = [];
    folds.forEach(function (fold, foldIdx) {
      var model = modelFactory(foldIdx);
      var XTrain = fold.trainIndices.map(function (i) { return X[i]; });
      var yTrain = fold.trainIndices.map(function (i) { return labels[i]; });
      var XTest = fold.testIndices.map(function (i) { return X[i]; });
      var yTest = fold.testIndices.map(function (i) { return labels[i]; });
      var targets = numClasses > 1 ? oneHot(yTrain, numClasses) : yTrain;
      model.fit(XTrain, targets, {
        epochs: epochs,
        batchSize: batchSize,
        seed: (o.seed || 42) + foldIdx
      });
      var pred = model.predictLabels(XTest);
      scores.push(accuracyScore(yTest, pred));
    });
    var mean = scores.reduce(function (a, b) { return a + b; }, 0) / scores.length;
    var variance = scores.reduce(function (a, s) {
      return a + (s - mean) * (s - mean);
    }, 0) / scores.length;
    return { scores: scores, mean: mean, std: Math.sqrt(variance), k: k };
  }

  // 檢查模型輸出是否含 NaN / Infinity（訓練爆炸偵測）。
  function hasNaN(model, X) {
    var pred = model.predict(X);
    var flat = flattenNested(pred);
    for (var i = 0; i < flat.length; i++) {
      if (!isFinite(flat[i])) return true;
    }
    return false;
  }

  /* ==========================================================
     十九、公開 API
     ========================================================== */

  var NN = {
    version: '1.0.0',

    // 工具
    util: util,
    rng: rng,
    mulberry32: mulberry32,
    randn: randn,
    shuffle: shuffle,
    shuffled: shuffled,
    oneHot: oneHot,
    argmax: argmax,
    argmin: argmin,
    argmaxRows: argmaxRows,
    softmax: softmax,
    logSoftmax: logSoftmax,

    // 啟動函數
    activations: activations,
    getActivation: getActivation,
    makeLeakyRelu: makeLeakyRelu,
    makeElu: makeElu,
    makeSwish: makeSwish,

    // 損失函數
    losses: losses,
    getLoss: getLoss,
    makeHuber: makeHuber,

    // 初始化
    initializers: initializers,
    getInitializer: getInitializer,
    makeNormal: makeNormal,
    makeUniform: makeUniform,

    // 層
    layers: layers,
    Dense: Dense,
    Dropout: Dropout,
    BatchNorm: BatchNorm,
    BatchNormLite: BatchNorm,
    Flatten: Flatten,
    Activation: ActivationLayer,
    Input: InputLayer,
    createLayer: createLayer,

    // 優化器與排程
    optimizers: optimizers,
    SGD: SGD,
    Adam: Adam,
    AdamW: AdamW,
    RMSprop: RMSprop,
    AdaGrad: AdaGrad,
    AdaDelta: AdaDelta,
    getOptimizer: getOptimizer,
    schedules: schedules,
    getSchedule: getSchedule,

    // 模型與回呼
    Sequential: Sequential,
    buildMLP: buildMLP,
    EarlyStopping: EarlyStopping,
    ReduceLROnPlateau: ReduceLROnPlateau,
    deserializeModel: Sequential.deserialize,

    // 前處理與指標
    trainTestSplit: trainTestSplit,
    kFoldIndices: kFoldIndices,
    StandardScaler: StandardScaler,
    MinMaxScaler: MinMaxScaler,
    normalizeRows: normalizeRows,
    metrics: metrics,
    accuracyScore: accuracyScore,
    confusionMatrix: confusionMatrix,
    classificationReport: classificationReport,
    crossValidate: crossValidate,
    hasNaN: hasNaN,

    // 資料集
    datasets: datasets,
    makeXOR: makeXOR,
    makeCircles: makeCircles,
    makeMoons: makeMoons,
    makeBlobs: makeBlobs,
    makeSpiral: makeSpiral,
    makeLinearlySeparable: makeLinearlySeparable,
    makeRegression: makeRegression,

    // 程序化數字
    DIGIT_STROKES: DIGIT_STROKES,
    pointSegmentDistance: pointSegmentDistance,
    renderDigit: renderDigit,
    renderDigit2D: renderDigit2D,
    digitToAscii: digitToAscii,
    shiftImage: shiftImage,
    resizeImage: resizeImage,
    makeDigitDataset: makeDigitDataset,
    trainDigitRecognizer: trainDigitRecognizer,

    // 視覺化輔助
    decisionGrid: decisionGrid,
    decisionBoundary: decisionGrid,
    dataBounds: dataBounds
  };

  KOS.ai.NN = NN;
  KOS.ai.nn = NN;
})();
