/*
 * WhiskyBoss Everything — AI 實驗室：卷積神經網路（CNN）從零實作
 * ============================================================
 * 純邏輯模組，無 DOM 相依，可在瀏覽器與 Node vm 測試環境直接載入。
 *
 * 內容：
 *   - 張量工具（建立、reshape、im2col / col2im、矩陣乘法）
 *   - 圖層（forward / backward 皆手寫）：Conv2D、DepthwiseConv2D、
 *     MaxPool2D、AvgPool2D、GlobalAvgPool、Flatten、Dense、ReLU 家族、
 *     Softmax、Dropout、ZeroPadding2D、UpSampling2D、Reshape
 *   - Sequential 模型：add / compile / fit / predict / evaluate /
 *     serialize / summary / 感受野（receptive field）計算
 *   - 本地實作的最佳化器：SGD（含 momentum）、Adam、RMSprop、AdaGrad
 *   - 經典影像卷積核函式庫（Sobel、Laplacian、Gaussian、銳化、浮雕…）
 *   - 合成資料集：幾何形狀分類、程序化筆劃數字（14x14）
 *   - 資料增強：平移、翻轉、旋轉（nearest / bilinear）、縮放、雜訊、cutout
 *   - 特徵圖萃取、顯著圖（saliency，示意）、Grad-CAM（示意）
 *
 * 張量格式：{ shape: [h, w, c] 或 [n], data: Float64Array }
 * 影像格式：{ w, h, c, data }，data 為 HWC 排列：
 *   index(y, x, ch) = ((y * w) + x) * c + ch
 * 所有隨機行為皆可由 seed（mulberry32）重現，方便教學與測試。
 */
var KOS = globalThis.KOS || (globalThis.KOS = {});
(function () {
  'use strict';
  KOS.ai = KOS.ai || {};

  /* ================================================================
   * 一、隨機數與基本數學工具
   * ================================================================ */

  // mulberry32：小型快速的種子化 PRNG，回傳 [0, 1) 的函式。
  function mulberry32(seed) {
    var a = (seed == null ? 123456789 : seed) >>> 0;
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  // 把任意輸入（函式 / 數字 / undefined）正規化成 rng 函式。
  function toRng(rngOrSeed) {
    if (typeof rngOrSeed === 'function') return rngOrSeed;
    if (typeof rngOrSeed === 'number') return mulberry32(rngOrSeed);
    return mulberry32(987654321);
  }

  // Box–Muller 常態分布抽樣，附帶 spare 快取以節省計算。
  function makeGaussian(rng) {
    var spare = null;
    return function gaussian(mean, std) {
      mean = mean || 0; std = (std == null ? 1 : std);
      if (spare !== null) {
        var v = spare; spare = null;
        return mean + std * v;
      }
      var u = 0, v2 = 0, s = 0;
      do {
        u = rng() * 2 - 1;
        v2 = rng() * 2 - 1;
        s = u * u + v2 * v2;
      } while (s >= 1 || s === 0);
      var mul = Math.sqrt(-2 * Math.log(s) / s);
      spare = v2 * mul;
      return mean + std * u * mul;
    };
  }

  function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }
  function sign(v) { return v > 0 ? 1 : (v < 0 ? -1 : 0); }
  function isFiniteNumber(v) { return typeof v === 'number' && isFinite(v); }

  function argmax(arr) {
    var best = 0, bestVal = -Infinity;
    for (var i = 0; i < arr.length; i++) {
      if (arr[i] > bestVal) { bestVal = arr[i]; best = i; }
    }
    return best;
  }

  function argmin(arr) {
    var best = 0, bestVal = Infinity;
    for (var i = 0; i < arr.length; i++) {
      if (arr[i] < bestVal) { bestVal = arr[i]; best = i; }
    }
    return best;
  }

  // 回傳前 k 大的索引（由大到小），k 會被夾在合理範圍內。
  function topKIndices(arr, k) {
    var idx = [];
    for (var i = 0; i < arr.length; i++) idx.push(i);
    idx.sort(function (a, b) { return arr[b] - arr[a]; });
    return idx.slice(0, clamp(k || 1, 1, arr.length));
  }

  function sumArray(arr) {
    var s = 0;
    for (var i = 0; i < arr.length; i++) s += arr[i];
    return s;
  }

  function meanArray(arr) {
    return arr.length ? sumArray(arr) / arr.length : 0;
  }

  function stdArray(arr) {
    if (!arr.length) return 0;
    var m = meanArray(arr), s = 0;
    for (var i = 0; i < arr.length; i++) {
      var d = arr[i] - m; s += d * d;
    }
    return Math.sqrt(s / arr.length);
  }

  function minMax(arr) {
    var mn = Infinity, mx = -Infinity;
    for (var i = 0; i < arr.length; i++) {
      if (arr[i] < mn) mn = arr[i];
      if (arr[i] > mx) mx = arr[i];
    }
    if (mn === Infinity) { mn = 0; mx = 0; }
    return { min: mn, max: mx };
  }

  // Fisher–Yates 洗牌（原地），使用傳入的 rng 以求可重現。
  function shuffleInPlace(arr, rng) {
    for (var i = arr.length - 1; i > 0; i--) {
      var j = Math.floor(rng() * (i + 1));
      var tmp = arr[i]; arr[i] = arr[j]; arr[j] = tmp;
    }
    return arr;
  }

  function shuffledIndices(n, rng) {
    var idx = [];
    for (var i = 0; i < n; i++) idx.push(i);
    return shuffleInPlace(idx, rng);
  }

  function oneHot(label, numClasses) {
    var out = new Float64Array(numClasses);
    if (label >= 0 && label < numClasses) out[label] = 1;
    return out;
  }

  // 數值穩定的 softmax（先減最大值避免 exp 溢位）。
  function softmax(logits) {
    var out = new Float64Array(logits.length);
    var mx = -Infinity, i;
    for (i = 0; i < logits.length; i++) if (logits[i] > mx) mx = logits[i];
    var s = 0;
    for (i = 0; i < logits.length; i++) {
      out[i] = Math.exp(logits[i] - mx);
      s += out[i];
    }
    if (s > 0) for (i = 0; i < out.length; i++) out[i] /= s;
    return out;
  }

  function logSoftmax(logits) {
    var mx = -Infinity, i;
    for (i = 0; i < logits.length; i++) if (logits[i] > mx) mx = logits[i];
    var s = 0;
    for (i = 0; i < logits.length; i++) s += Math.exp(logits[i] - mx);
    var logSum = mx + Math.log(s);
    var out = new Float64Array(logits.length);
    for (i = 0; i < logits.length; i++) out[i] = logits[i] - logSum;
    return out;
  }

  // Softmax + 交叉熵（單一樣本）：回傳 loss 與對 logits 的梯度。
  // label 可為整數類別或 one-hot / 機率向量（支援 label smoothing）。
  function softmaxCrossEntropy(logits, label, labelSmoothing) {
    var n = logits.length;
    var probs = softmax(logits);
    var target = new Float64Array(n);
    var i;
    if (typeof label === 'number') {
      target[label] = 1;
    } else {
      for (i = 0; i < n; i++) target[i] = label[i] || 0;
    }
    var eps = labelSmoothing || 0;
    if (eps > 0) {
      for (i = 0; i < n; i++) target[i] = target[i] * (1 - eps) + eps / n;
    }
    var loss = 0;
    var grad = new Float64Array(n);
    for (i = 0; i < n; i++) {
      if (target[i] > 0) loss -= target[i] * Math.log(Math.max(probs[i], 1e-12));
      grad[i] = probs[i] - target[i];
    }
    return { loss: loss, grad: grad, probs: probs };
  }

  // 純交叉熵（輸入已是機率），供評估與教學對照。
  function crossEntropy(probs, label) {
    if (typeof label === 'number') {
      return -Math.log(Math.max(probs[label], 1e-12));
    }
    var loss = 0;
    for (var i = 0; i < probs.length; i++) {
      if (label[i]) loss -= label[i] * Math.log(Math.max(probs[i], 1e-12));
    }
    return loss;
  }

  function meanSquaredError(pred, target) {
    var s = 0, n = Math.min(pred.length, target.length);
    for (var i = 0; i < n; i++) {
      var d = pred[i] - target[i];
      s += d * d;
    }
    return n ? s / n : 0;
  }

  // 啟動函式表：f 為函式本身，df 為以「啟動前數值」為輸入的導數。
  var ACTIVATIONS = {
    relu: {
      f: function (x) { return x > 0 ? x : 0; },
      df: function (x) { return x > 0 ? 1 : 0; }
    },
    leakyRelu: {
      f: function (x) { return x > 0 ? x : 0.01 * x; },
      df: function (x) { return x > 0 ? 1 : 0.01; }
    },
    elu: {
      f: function (x) { return x > 0 ? x : Math.exp(x) - 1; },
      df: function (x) { return x > 0 ? 1 : Math.exp(x); }
    },
    sigmoid: {
      f: function (x) { return 1 / (1 + Math.exp(-x)); },
      df: function (x) { var s = 1 / (1 + Math.exp(-x)); return s * (1 - s); }
    },
    tanh: {
      f: function (x) { return Math.tanh(x); },
      df: function (x) { var t = Math.tanh(x); return 1 - t * t; }
    },
    gelu: {
      // tanh 近似版 GELU，教學用途足夠。
      f: function (x) {
        return 0.5 * x * (1 + Math.tanh(0.7978845608028654 * (x + 0.044715 * x * x * x)));
      },
      df: function (x) {
        var inner = 0.7978845608028654 * (x + 0.044715 * x * x * x);
        var t = Math.tanh(inner);
        var dInner = 0.7978845608028654 * (1 + 3 * 0.044715 * x * x);
        return 0.5 * (1 + t) + 0.5 * x * (1 - t * t) * dInner;
      }
    },
    linear: {
      f: function (x) { return x; },
      df: function () { return 1; }
    }
  };

  function getActivation(name) {
    if (!name || name === 'none' || name === 'linear') return null;
    var act = ACTIVATIONS[name];
    if (!act) throw new Error('未知的啟動函式：' + name);
    return act;
  }

  function applyActivationInPlace(data, name) {
    var act = getActivation(name);
    if (!act) return data;
    for (var i = 0; i < data.length; i++) data[i] = act.f(data[i]);
    return data;
  }

  // 權重初始化標準差：He 適合 ReLU 家族，Xavier 適合 tanh / sigmoid。
  function initStd(fanIn, fanOut, activation) {
    if (activation === 'relu' || activation === 'leakyRelu' ||
        activation === 'elu' || activation === 'gelu') {
      return Math.sqrt(2 / Math.max(1, fanIn));
    }
    return Math.sqrt(2 / Math.max(1, fanIn + fanOut));
  }

  function fillGaussian(data, std, rng) {
    var gauss = makeGaussian(rng);
    for (var i = 0; i < data.length; i++) data[i] = gauss(0, std);
    return data;
  }

  function fillUniform(data, limit, rng) {
    for (var i = 0; i < data.length; i++) data[i] = (rng() * 2 - 1) * limit;
    return data;
  }

  /* ================================================================
   * 二、張量工具
   * ================================================================ */

  function shapeSize(shape) {
    var s = 1;
    for (var i = 0; i < shape.length; i++) s *= shape[i];
    return s;
  }

  function shapesEqual(a, b) {
    if (!a || !b || a.length !== b.length) return false;
    for (var i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
    return true;
  }

  function formatShape(shape) {
    return '(' + shape.join(', ') + ')';
  }

  // 建立張量；data 可省略（全零）、為陣列或 TypedArray。
  function createTensor(shape, data) {
    var size = shapeSize(shape);
    var buf;
    if (!data) {
      buf = new Float64Array(size);
    } else if (data instanceof Float64Array && data.length === size) {
      buf = data;
    } else {
      buf = new Float64Array(size);
      var n = Math.min(size, data.length);
      for (var i = 0; i < n; i++) buf[i] = data[i];
    }
    var t = { shape: shape.slice(), data: buf };
    if (shape.length === 3) { t.h = shape[0]; t.w = shape[1]; t.c = shape[2]; }
    return t;
  }

  function zerosTensor(shape) { return createTensor(shape); }

  function onesTensor(shape) {
    var t = createTensor(shape);
    t.data.fill(1);
    return t;
  }

  function randomTensor(shape, rngOrSeed, std) {
    var t = createTensor(shape);
    fillGaussian(t.data, std == null ? 1 : std, toRng(rngOrSeed));
    return t;
  }

  function cloneTensor(t) {
    return createTensor(t.shape, new Float64Array(t.data));
  }

  // reshape 只改形狀描述（複製資料以避免別名干擾），元素數必須一致。
  function reshapeTensor(t, newShape) {
    if (shapeSize(newShape) !== t.data.length) {
      throw new Error('reshape 元素數不一致：' + formatShape(t.shape) +
        ' -> ' + formatShape(newShape));
    }
    return createTensor(newShape, new Float64Array(t.data));
  }

  // 影像物件 {w,h,c,data} 與張量 {shape:[h,w,c],data} 互轉。
  function imageToTensor(img) {
    if (img.shape) return img;
    var c = img.c || 1;
    return createTensor([img.h, img.w, c], img.data);
  }

  function tensorToImage(t) {
    if (t.shape.length !== 3) {
      throw new Error('tensorToImage 需要 [h,w,c] 張量，得到 ' + formatShape(t.shape));
    }
    return { h: t.shape[0], w: t.shape[1], c: t.shape[2], data: t.data };
  }

  // 把各種輸入（張量 / 影像 / 平坦陣列 / 巢狀陣列）正規化為張量。
  function toTensor(input, expectedShape) {
    if (!input) throw new Error('toTensor：輸入為空');
    if (input.shape && input.data) {
      if (expectedShape && !shapesEqual(input.shape, expectedShape) &&
          shapeSize(input.shape) === shapeSize(expectedShape)) {
        return reshapeTensor(input, expectedShape);
      }
      return input;
    }
    if (typeof input.w === 'number' && typeof input.h === 'number' && input.data) {
      return imageToTensor(input);
    }
    if (Array.isArray(input) && input.length && Array.isArray(input[0])) {
      // 巢狀陣列：[[...],[...]] 視為單通道影像，[[[...]]] 視為 HWC。
      if (Array.isArray(input[0][0])) {
        var h3 = input.length, w3 = input[0].length, c3 = input[0][0].length;
        var t3 = createTensor([h3, w3, c3]);
        for (var y = 0; y < h3; y++) {
          for (var x = 0; x < w3; x++) {
            for (var ch = 0; ch < c3; ch++) {
              t3.data[((y * w3) + x) * c3 + ch] = input[y][x][ch];
            }
          }
        }
        return t3;
      }
      var h2 = input.length, w2 = input[0].length;
      var t2 = createTensor([h2, w2, 1]);
      for (var yy = 0; yy < h2; yy++) {
        for (var xx = 0; xx < w2; xx++) t2.data[yy * w2 + xx] = input[yy][xx];
      }
      return t2;
    }
    if (input.length != null) {
      var shape = expectedShape || [input.length];
      return createTensor(shape, input);
    }
    throw new Error('toTensor：無法辨識的輸入格式');
  }

  // 逐元素運算（回傳新張量，不修改輸入）。
  function tensorMap(t, fn) {
    var out = createTensor(t.shape);
    for (var i = 0; i < t.data.length; i++) out.data[i] = fn(t.data[i], i);
    return out;
  }

  function tensorAdd(a, b) {
    if (!shapesEqual(a.shape, b.shape)) throw new Error('tensorAdd 形狀不一致');
    var out = createTensor(a.shape);
    for (var i = 0; i < a.data.length; i++) out.data[i] = a.data[i] + b.data[i];
    return out;
  }

  function tensorScale(t, s) {
    return tensorMap(t, function (v) { return v * s; });
  }

  function tensorStats(t) {
    var mm = minMax(t.data);
    var zeros = 0;
    for (var i = 0; i < t.data.length; i++) if (t.data[i] === 0) zeros++;
    return {
      shape: t.shape.slice(),
      size: t.data.length,
      min: mm.min, max: mm.max,
      mean: meanArray(t.data),
      std: stdArray(t.data),
      sparsity: t.data.length ? zeros / t.data.length : 0
    };
  }

  /* ---------- 矩陣乘法（im2col 後的核心運算） ---------- */
  // A: [m,k] row-major，B: [k,n] row-major -> C: [m,n]。
  // 以「跳過零元素」加速稀疏輸入（形狀資料集多為稀疏前景）。
  function matmul(A, m, k, B, n) {
    var C = new Float64Array(m * n);
    for (var i = 0; i < m; i++) {
      var aRow = i * k, cRow = i * n;
      for (var kk = 0; kk < k; kk++) {
        var a = A[aRow + kk];
        if (a === 0) continue;
        var bRow = kk * n;
        for (var j = 0; j < n; j++) C[cRow + j] += a * B[bRow + j];
      }
    }
    return C;
  }

  // A^T [k,m] 乘 B [m,n] -> [k,n]；用於卷積權重梯度。
  function matmulTransA(A, m, k, B, n, out) {
    var C = out || new Float64Array(k * n);
    for (var i = 0; i < m; i++) {
      var aRow = i * k, bRow = i * n;
      for (var kk = 0; kk < k; kk++) {
        var a = A[aRow + kk];
        if (a === 0) continue;
        var cRow = kk * n;
        for (var j = 0; j < n; j++) C[cRow + j] += a * B[bRow + j];
      }
    }
    return C;
  }

  // A [m,n] 乘 B^T（B 為 [k,n]）-> [m,k]；用於卷積輸入梯度。
  // 以列對列的內積形式計算，兩邊皆為循序存取，快取友善。
  function matmulTransB(A, m, n, B, k, out) {
    var C = out || new Float64Array(m * k);
    for (var i = 0; i < m; i++) {
      var aRow = i * n, cRow = i * k;
      for (var kk = 0; kk < k; kk++) {
        var bRow = kk * n;
        var acc = 0;
        for (var j = 0; j < n; j++) acc += A[aRow + j] * B[bRow + j];
        C[cRow + kk] = acc;
      }
    }
    return C;
  }

  function transposeMatrix(A, rows, cols) {
    var out = new Float64Array(rows * cols);
    for (var i = 0; i < rows; i++) {
      for (var j = 0; j < cols; j++) out[j * rows + i] = A[i * cols + j];
    }
    return out;
  }

  /* ---------- im2col / col2im ---------- */
  // 計算卷積 / 池化輸出尺寸與 padding 量。
  // padding: 'valid' | 'same' | 非負整數（四邊相同）| {top,bottom,left,right}
  function convOutputGeometry(h, w, kh, kw, strideH, strideW, padding) {
    var padTop = 0, padBottom = 0, padLeft = 0, padRight = 0;
    if (padding === 'same') {
      var outH0 = Math.ceil(h / strideH);
      var outW0 = Math.ceil(w / strideW);
      var padH = Math.max(0, (outH0 - 1) * strideH + kh - h);
      var padW = Math.max(0, (outW0 - 1) * strideW + kw - w);
      padTop = Math.floor(padH / 2); padBottom = padH - padTop;
      padLeft = Math.floor(padW / 2); padRight = padW - padLeft;
    } else if (typeof padding === 'number') {
      padTop = padBottom = padLeft = padRight = padding;
    } else if (padding && typeof padding === 'object') {
      padTop = padding.top || 0; padBottom = padding.bottom || 0;
      padLeft = padding.left || 0; padRight = padding.right || 0;
    } else if (padding != null && padding !== 'valid') {
      throw new Error('未知的 padding 設定：' + padding);
    }
    var outH = Math.floor((h + padTop + padBottom - kh) / strideH) + 1;
    var outW = Math.floor((w + padLeft + padRight - kw) / strideW) + 1;
    if (outH <= 0 || outW <= 0) {
      throw new Error('卷積輸出尺寸不合法：輸入 ' + h + 'x' + w +
        '、核 ' + kh + 'x' + kw + '、stride ' + strideH + 'x' + strideW);
    }
    return {
      outH: outH, outW: outW,
      padTop: padTop, padBottom: padBottom,
      padLeft: padLeft, padRight: padRight
    };
  }

  // im2col：把每個滑動視窗攤平成一列。
  // 輸入 [h,w,c]，輸出 {cols: Float64Array[outH*outW, kh*kw*c], outH, outW, geometry}
  // 列內排列：((ky*kw)+kx)*c + ch，與 Conv2D 權重排列一致。
  function im2col(input, kh, kw, strideH, strideW, padding, reuseBuffer) {
    var h = input.shape[0], w = input.shape[1], c = input.shape[2];
    var g = convOutputGeometry(h, w, kh, kw, strideH, strideW, padding);
    var colDim = kh * kw * c;
    var cols;
    if (reuseBuffer && reuseBuffer.length === g.outH * g.outW * colDim) {
      cols = reuseBuffer;
      cols.fill(0);
    } else {
      cols = new Float64Array(g.outH * g.outW * colDim);
    }
    var data = input.data;
    var row = 0;
    for (var oy = 0; oy < g.outH; oy++) {
      var baseY = oy * strideH - g.padTop;
      for (var ox = 0; ox < g.outW; ox++) {
        var baseX = ox * strideW - g.padLeft;
        var dst = row * colDim;
        var k = 0;
        for (var ky = 0; ky < kh; ky++) {
          var iy = baseY + ky;
          for (var kx = 0; kx < kw; kx++) {
            var ix = baseX + kx;
            if (iy >= 0 && iy < h && ix >= 0 && ix < w) {
              var src = ((iy * w) + ix) * c;
              for (var ch = 0; ch < c; ch++) cols[dst + k++] = data[src + ch];
            } else {
              k += c; // padding 區保持 0
            }
          }
        }
        row++;
      }
    }
    return { cols: cols, outH: g.outH, outW: g.outW, colDim: colDim, geometry: g };
  }

  // col2im：im2col 的伴隨運算，把梯度散射回輸入尺寸（重疊處相加）。
  function col2im(cols, inputShape, kh, kw, strideH, strideW, padding, out) {
    var h = inputShape[0], w = inputShape[1], c = inputShape[2];
    var g = convOutputGeometry(h, w, kh, kw, strideH, strideW, padding);
    var colDim = kh * kw * c;
    var result = out || createTensor(inputShape);
    var data = result.data;
    var row = 0;
    for (var oy = 0; oy < g.outH; oy++) {
      var baseY = oy * strideH - g.padTop;
      for (var ox = 0; ox < g.outW; ox++) {
        var baseX = ox * strideW - g.padLeft;
        var srcBase = row * colDim;
        var k = 0;
        for (var ky = 0; ky < kh; ky++) {
          var iy = baseY + ky;
          for (var kx = 0; kx < kw; kx++) {
            var ix = baseX + kx;
            if (iy >= 0 && iy < h && ix >= 0 && ix < w) {
              var dst = ((iy * w) + ix) * c;
              for (var ch = 0; ch < c; ch++) data[dst + ch] += cols[srcBase + k++];
            } else {
              k += c;
            }
          }
        }
        row++;
      }
    }
    return result;
  }

  // 把 [h,w,c] 張量的單一通道取出成 [h,w,1]（視覺化特徵圖用）。
  function extractChannel(t, ch) {
    var h = t.shape[0], w = t.shape[1], c = t.shape[2];
    if (ch < 0 || ch >= c) throw new Error('通道索引超出範圍：' + ch);
    var out = createTensor([h, w, 1]);
    for (var i = 0; i < h * w; i++) out.data[i] = t.data[i * c + ch];
    return out;
  }

  function splitChannels(t) {
    var out = [];
    for (var ch = 0; ch < t.shape[2]; ch++) out.push(extractChannel(t, ch));
    return out;
  }

  // 沿通道軸合併多個同尺寸 [h,w,1] 張量。
  function stackChannels(list) {
    if (!list.length) throw new Error('stackChannels 需要至少一個張量');
    var h = list[0].shape[0], w = list[0].shape[1];
    var out = createTensor([h, w, list.length]);
    for (var ch = 0; ch < list.length; ch++) {
      if (list[ch].shape[0] !== h || list[ch].shape[1] !== w) {
        throw new Error('stackChannels 尺寸不一致');
      }
      var srcC = list[ch].shape[2] || 1;
      for (var i = 0; i < h * w; i++) out.data[i * list.length + ch] = list[ch].data[i * srcC];
    }
    return out;
  }

  /* ================================================================
   * 三、圖層（Layers）
   * 每層皆提供：build(inputShape, rng)、forward(x, training)、
   * backward(gradOut, accumulate)、getParams()、outputShapeFor(shape)、
   * describe()、getConfig()、setWeights() / getWeights()。
   * backward 的 accumulate=true 時梯度累加（mini-batch 用），
   * 否則覆寫。forward 會快取反向傳播所需的資訊。
   * ================================================================ */

  var layerUid = 0;
  function baseLayer(type, config) {
    return {
      type: type,
      name: (config && config.name) || (type + '_' + (++layerUid)),
      config: config || {},
      inputShape: null,
      outputShape: null,
      built: false,
      trainable: true,
      _cache: null,
      build: function (inputShape) {
        this.inputShape = inputShape.slice();
        this.outputShape = this.outputShapeFor(inputShape);
        this.built = true;
        return this.outputShape;
      },
      outputShapeFor: function (shape) { return shape.slice(); },
      forward: function (x) { return x; },
      backward: function (gradOut) { return gradOut; },
      getParams: function () { return []; },
      countParams: function () {
        var n = 0, params = this.getParams();
        for (var i = 0; i < params.length; i++) n += params[i].data.length;
        return n;
      },
      getConfig: function () { return Object.assign({}, this.config); },
      getWeights: function () {
        return this.getParams().map(function (p) {
          return { name: p.name, data: Array.from(p.data) };
        });
      },
      setWeights: function (weights) {
        var params = this.getParams();
        for (var i = 0; i < Math.min(params.length, weights.length); i++) {
          var src = weights[i].data || weights[i];
          var n = Math.min(params[i].data.length, src.length);
          for (var j = 0; j < n; j++) params[i].data[j] = src[j];
        }
      },
      describe: function () { return this.type; }
    };
  }

  function pairOption(value, fallback) {
    if (value == null) return [fallback, fallback];
    if (Array.isArray(value)) return [value[0], value[1] == null ? value[0] : value[1]];
    return [value, value];
  }

  function requireImageShape(shape, layerType) {
    if (!shape || shape.length !== 3) {
      throw new Error(layerType + ' 需要 [h,w,c] 輸入，得到 ' +
        (shape ? formatShape(shape) : '未知'));
    }
  }

  /* ---------- Conv2D ---------- */
  // options: {filters, kernelSize, stride, padding, activation, useBias,
  //           inputShape, seed, name}
  // 權重排列：weights[((ky*kw)+kx)*cIn+ch][filter]，即 [kh*kw*cIn, filters]。
  function Conv2D(options) {
    options = options || {};
    var layer = baseLayer('Conv2D', options);
    layer.filters = options.filters || 8;
    var ks = pairOption(options.kernelSize, 3);
    layer.kernelH = ks[0]; layer.kernelW = ks[1];
    var st = pairOption(options.stride, 1);
    layer.strideH = st[0]; layer.strideW = st[1];
    layer.padding = options.padding == null ? 'same' : options.padding;
    layer.activation = options.activation || null;
    layer.useBias = options.useBias !== false;
    layer.weights = null; layer.bias = null;
    layer.gradWeights = null; layer.gradBias = null;
    layer.inChannels = 0;

    layer.outputShapeFor = function (shape) {
      requireImageShape(shape, 'Conv2D');
      var g = convOutputGeometry(shape[0], shape[1], this.kernelH, this.kernelW,
        this.strideH, this.strideW, this.padding);
      return [g.outH, g.outW, this.filters];
    };

    layer.build = function (inputShape, rng) {
      requireImageShape(inputShape, 'Conv2D');
      this.inputShape = inputShape.slice();
      this.inChannels = inputShape[2];
      this.outputShape = this.outputShapeFor(inputShape);
      var fanIn = this.kernelH * this.kernelW * this.inChannels;
      var std = initStd(fanIn, this.filters, this.activation);
      this.weights = fillGaussian(new Float64Array(fanIn * this.filters), std,
        rng || toRng(this.config.seed));
      this.gradWeights = new Float64Array(this.weights.length);
      if (this.useBias) {
        this.bias = new Float64Array(this.filters);
        this.gradBias = new Float64Array(this.filters);
      }
      this.built = true;
      return this.outputShape;
    };

    layer.forward = function (input) {
      if (!this.built) this.build(input.shape);
      var colsInfo = im2col(input, this.kernelH, this.kernelW,
        this.strideH, this.strideW, this.padding, this._colsBuffer);
      this._colsBuffer = colsInfo.cols;
      var m = colsInfo.outH * colsInfo.outW;
      var outData = matmul(colsInfo.cols, m, colsInfo.colDim, this.weights, this.filters);
      if (this.useBias) {
        for (var i = 0; i < m; i++) {
          var row = i * this.filters;
          for (var f = 0; f < this.filters; f++) outData[row + f] += this.bias[f];
        }
      }
      var preAct = null;
      if (this.activation) {
        preAct = new Float64Array(outData);
        applyActivationInPlace(outData, this.activation);
      }
      this._cache = {
        inputShape: input.shape.slice(),
        cols: colsInfo.cols, colDim: colsInfo.colDim, rows: m,
        preAct: preAct
      };
      return createTensor([colsInfo.outH, colsInfo.outW, this.filters], outData);
    };

    layer.backward = function (gradOut, accumulate) {
      var cache = this._cache;
      if (!cache) throw new Error('Conv2D.backward 之前必須先 forward');
      var grad = new Float64Array(gradOut.data);
      if (this.activation) {
        var act = getActivation(this.activation);
        for (var i = 0; i < grad.length; i++) {
          grad[i] *= act.df(cache.preAct[i]);
        }
      }
      if (!accumulate) {
        this.gradWeights.fill(0);
        if (this.gradBias) this.gradBias.fill(0);
      }
      // dW = cols^T * gradOut；db = 每個 filter 的梯度總和。
      matmulTransA(cache.cols, cache.rows, cache.colDim, grad, this.filters,
        this.gradWeights);
      if (this.useBias) {
        for (var r = 0; r < cache.rows; r++) {
          var rowBase = r * this.filters;
          for (var f = 0; f < this.filters; f++) this.gradBias[f] += grad[rowBase + f];
        }
      }
      // dCols = gradOut * W^T，再以 col2im 散射回輸入尺寸。
      var gradCols = matmulTransB(grad, cache.rows, this.filters,
        this.weights, cache.colDim);
      return col2im(gradCols, cache.inputShape, this.kernelH, this.kernelW,
        this.strideH, this.strideW, this.padding);
    };

    layer.getParams = function () {
      var params = [{
        name: this.name + '/weights', data: this.weights,
        grad: this.gradWeights, kind: 'weight'
      }];
      if (this.useBias) {
        params.push({
          name: this.name + '/bias', data: this.bias,
          grad: this.gradBias, kind: 'bias'
        });
      }
      return params;
    };

    // 取出第 f 個 filter 的核（供視覺化）：回傳 {h,w,c,data}。
    layer.getFilter = function (f) {
      if (f < 0 || f >= this.filters) throw new Error('filter 索引超出範圍');
      var size = this.kernelH * this.kernelW * this.inChannels;
      var data = new Float64Array(size);
      for (var k = 0; k < size; k++) data[k] = this.weights[k * this.filters + f];
      return { h: this.kernelH, w: this.kernelW, c: this.inChannels, data: data };
    };

    layer.describe = function () {
      return 'Conv2D filters=' + this.filters + ' kernel=' +
        this.kernelH + 'x' + this.kernelW + ' stride=' + this.strideH +
        ' padding=' + this.padding +
        (this.activation ? ' activation=' + this.activation : '');
    };
    return layer;
  }

  /* ---------- DepthwiseConv2D ---------- */
  // 每個輸入通道有自己的核（depth multiplier = 1），MobileNet 風格。
  function DepthwiseConv2D(options) {
    options = options || {};
    var layer = baseLayer('DepthwiseConv2D', options);
    var ks = pairOption(options.kernelSize, 3);
    layer.kernelH = ks[0]; layer.kernelW = ks[1];
    var st = pairOption(options.stride, 1);
    layer.strideH = st[0]; layer.strideW = st[1];
    layer.padding = options.padding == null ? 'same' : options.padding;
    layer.activation = options.activation || null;
    layer.useBias = options.useBias !== false;
    layer.weights = null; layer.bias = null;
    layer.gradWeights = null; layer.gradBias = null;
    layer.channels = 0;

    layer.outputShapeFor = function (shape) {
      requireImageShape(shape, 'DepthwiseConv2D');
      var g = convOutputGeometry(shape[0], shape[1], this.kernelH, this.kernelW,
        this.strideH, this.strideW, this.padding);
      return [g.outH, g.outW, shape[2]];
    };

    layer.build = function (inputShape, rng) {
      requireImageShape(inputShape, 'DepthwiseConv2D');
      this.inputShape = inputShape.slice();
      this.channels = inputShape[2];
      this.outputShape = this.outputShapeFor(inputShape);
      var fanIn = this.kernelH * this.kernelW;
      this.weights = fillGaussian(
        new Float64Array(fanIn * this.channels),
        initStd(fanIn, this.channels, this.activation),
        rng || toRng(this.config.seed));
      this.gradWeights = new Float64Array(this.weights.length);
      if (this.useBias) {
        this.bias = new Float64Array(this.channels);
        this.gradBias = new Float64Array(this.channels);
      }
      this.built = true;
      return this.outputShape;
    };

    layer.forward = function (input) {
      if (!this.built) this.build(input.shape);
      var h = input.shape[0], w = input.shape[1], c = input.shape[2];
      var g = convOutputGeometry(h, w, this.kernelH, this.kernelW,
        this.strideH, this.strideW, this.padding);
      var out = createTensor([g.outH, g.outW, c]);
      var data = input.data, od = out.data;
      for (var oy = 0; oy < g.outH; oy++) {
        for (var ox = 0; ox < g.outW; ox++) {
          for (var ch = 0; ch < c; ch++) {
            var acc = this.useBias ? this.bias[ch] : 0;
            for (var ky = 0; ky < this.kernelH; ky++) {
              var iy = oy * this.strideH - g.padTop + ky;
              if (iy < 0 || iy >= h) continue;
              for (var kx = 0; kx < this.kernelW; kx++) {
                var ix = ox * this.strideW - g.padLeft + kx;
                if (ix < 0 || ix >= w) continue;
                var wIdx = ((ky * this.kernelW) + kx) * c + ch;
                acc += data[((iy * w) + ix) * c + ch] * this.weights[wIdx];
              }
            }
            od[((oy * g.outW) + ox) * c + ch] = acc;
          }
        }
      }
      var preAct = null;
      if (this.activation) {
        preAct = new Float64Array(od);
        applyActivationInPlace(od, this.activation);
      }
      this._cache = { input: input, geometry: g, preAct: preAct };
      return out;
    };

    layer.backward = function (gradOut, accumulate) {
      var cache = this._cache;
      if (!cache) throw new Error('DepthwiseConv2D.backward 之前必須先 forward');
      var input = cache.input, g = cache.geometry;
      var h = input.shape[0], w = input.shape[1], c = input.shape[2];
      var grad = new Float64Array(gradOut.data);
      if (this.activation) {
        var act = getActivation(this.activation);
        for (var i = 0; i < grad.length; i++) grad[i] *= act.df(cache.preAct[i]);
      }
      if (!accumulate) {
        this.gradWeights.fill(0);
        if (this.gradBias) this.gradBias.fill(0);
      }
      var gradIn = createTensor(input.shape);
      var gd = gradIn.data, data = input.data;
      for (var oy = 0; oy < g.outH; oy++) {
        for (var ox = 0; ox < g.outW; ox++) {
          for (var ch = 0; ch < c; ch++) {
            var go = grad[((oy * g.outW) + ox) * c + ch];
            if (this.useBias) this.gradBias[ch] += go;
            if (go === 0) continue;
            for (var ky = 0; ky < this.kernelH; ky++) {
              var iy = oy * this.strideH - g.padTop + ky;
              if (iy < 0 || iy >= h) continue;
              for (var kx = 0; kx < this.kernelW; kx++) {
                var ix = ox * this.strideW - g.padLeft + kx;
                if (ix < 0 || ix >= w) continue;
                var wIdx = ((ky * this.kernelW) + kx) * c + ch;
                var inIdx = ((iy * w) + ix) * c + ch;
                this.gradWeights[wIdx] += go * data[inIdx];
                gd[inIdx] += go * this.weights[wIdx];
              }
            }
          }
        }
      }
      return gradIn;
    };

    layer.getParams = function () {
      var params = [{
        name: this.name + '/weights', data: this.weights,
        grad: this.gradWeights, kind: 'weight'
      }];
      if (this.useBias) {
        params.push({
          name: this.name + '/bias', data: this.bias,
          grad: this.gradBias, kind: 'bias'
        });
      }
      return params;
    };

    layer.describe = function () {
      return 'DepthwiseConv2D kernel=' + this.kernelH + 'x' + this.kernelW +
        ' stride=' + this.strideH + ' padding=' + this.padding;
    };
    return layer;
  }

  /* ---------- 池化層共用邏輯 ---------- */
  function makePoolLayer(type, options, isMax) {
    options = options || {};
    var layer = baseLayer(type, options);
    var ps = pairOption(options.poolSize, 2);
    layer.poolH = ps[0]; layer.poolW = ps[1];
    var st = pairOption(options.stride, ps[0]);
    // stride 未指定時預設等於 poolSize（不重疊池化）。
    if (options.stride == null) { st = [ps[0], ps[1]]; }
    layer.strideH = st[0]; layer.strideW = st[1];
    layer.padding = options.padding == null ? 'valid' : options.padding;
    layer.trainable = false;

    layer.outputShapeFor = function (shape) {
      requireImageShape(shape, type);
      var g = convOutputGeometry(shape[0], shape[1], this.poolH, this.poolW,
        this.strideH, this.strideW, this.padding);
      return [g.outH, g.outW, shape[2]];
    };

    layer.forward = function (input) {
      var h = input.shape[0], w = input.shape[1], c = input.shape[2];
      var g = convOutputGeometry(h, w, this.poolH, this.poolW,
        this.strideH, this.strideW, this.padding);
      var out = createTensor([g.outH, g.outW, c]);
      var data = input.data, od = out.data;
      // MaxPool 快取每個輸出的 argmax 平坦索引，backward 直接路由梯度。
      var argmaxIdx = isMax ? new Int32Array(g.outH * g.outW * c) : null;
      // AvgPool 快取每個視窗實際參與平均的元素數（padding 邊界修正）。
      var counts = isMax ? null : new Int32Array(g.outH * g.outW);
      for (var oy = 0; oy < g.outH; oy++) {
        for (var ox = 0; ox < g.outW; ox++) {
          var baseY = oy * this.strideH - g.padTop;
          var baseX = ox * this.strideW - g.padLeft;
          var validCount = 0;
          for (var ky = 0; ky < this.poolH; ky++) {
            var iy0 = baseY + ky;
            if (iy0 < 0 || iy0 >= h) continue;
            for (var kx = 0; kx < this.poolW; kx++) {
              var ix0 = baseX + kx;
              if (ix0 >= 0 && ix0 < w) validCount++;
            }
          }
          if (counts) counts[oy * g.outW + ox] = Math.max(1, validCount);
          for (var ch = 0; ch < c; ch++) {
            var outIdx = ((oy * g.outW) + ox) * c + ch;
            if (isMax) {
              var best = -Infinity, bestIdx = -1;
              for (var ky2 = 0; ky2 < this.poolH; ky2++) {
                var iy = baseY + ky2;
                if (iy < 0 || iy >= h) continue;
                for (var kx2 = 0; kx2 < this.poolW; kx2++) {
                  var ix = baseX + kx2;
                  if (ix < 0 || ix >= w) continue;
                  var idx = ((iy * w) + ix) * c + ch;
                  if (data[idx] > best) { best = data[idx]; bestIdx = idx; }
                }
              }
              od[outIdx] = bestIdx >= 0 ? best : 0;
              argmaxIdx[outIdx] = bestIdx;
            } else {
              var acc = 0;
              for (var ky3 = 0; ky3 < this.poolH; ky3++) {
                var iy3 = baseY + ky3;
                if (iy3 < 0 || iy3 >= h) continue;
                for (var kx3 = 0; kx3 < this.poolW; kx3++) {
                  var ix3 = baseX + kx3;
                  if (ix3 < 0 || ix3 >= w) continue;
                  acc += data[((iy3 * w) + ix3) * c + ch];
                }
              }
              od[outIdx] = acc / Math.max(1, validCount);
            }
          }
        }
      }
      this._cache = {
        inputShape: input.shape.slice(), geometry: g,
        argmaxIdx: argmaxIdx, counts: counts
      };
      return out;
    };

    layer.backward = function (gradOut) {
      var cache = this._cache;
      if (!cache) throw new Error(type + '.backward 之前必須先 forward');
      var shape = cache.inputShape;
      var h = shape[0], w = shape[1], c = shape[2];
      var g = cache.geometry;
      var gradIn = createTensor(shape);
      var gd = gradIn.data, go = gradOut.data;
      if (isMax) {
        // 梯度只流向視窗內最大值的位置，其餘為 0。
        for (var i = 0; i < go.length; i++) {
          var idx = cache.argmaxIdx[i];
          if (idx >= 0) gd[idx] += go[i];
        }
      } else {
        for (var oy = 0; oy < g.outH; oy++) {
          for (var ox = 0; ox < g.outW; ox++) {
            var baseY = oy * this.strideH - g.padTop;
            var baseX = ox * this.strideW - g.padLeft;
            var count = cache.counts[oy * g.outW + ox];
            for (var ky = 0; ky < this.poolH; ky++) {
              var iy = baseY + ky;
              if (iy < 0 || iy >= h) continue;
              for (var kx = 0; kx < this.poolW; kx++) {
                var ix = baseX + kx;
                if (ix < 0 || ix >= w) continue;
                for (var ch = 0; ch < c; ch++) {
                  gd[((iy * w) + ix) * c + ch] +=
                    go[((oy * g.outW) + ox) * c + ch] / count;
                }
              }
            }
          }
        }
      }
      return gradIn;
    };

    layer.describe = function () {
      return type + ' pool=' + this.poolH + 'x' + this.poolW +
        ' stride=' + this.strideH + ' padding=' + this.padding;
    };
    return layer;
  }

  function MaxPool2D(options) { return makePoolLayer('MaxPool2D', options, true); }
  function AvgPool2D(options) { return makePoolLayer('AvgPool2D', options, false); }

  /* ---------- GlobalAvgPool / GlobalMaxPool ---------- */
  function makeGlobalPool(type, isMax) {
    var layer = baseLayer(type, {});
    layer.trainable = false;
    layer.outputShapeFor = function (shape) {
      requireImageShape(shape, type);
      return [shape[2]];
    };
    layer.forward = function (input) {
      var h = input.shape[0], w = input.shape[1], c = input.shape[2];
      var out = createTensor([c]);
      var data = input.data;
      var argmaxIdx = isMax ? new Int32Array(c) : null;
      for (var ch = 0; ch < c; ch++) {
        if (isMax) {
          var best = -Infinity, bestIdx = -1;
          for (var i = 0; i < h * w; i++) {
            var idx = i * c + ch;
            if (data[idx] > best) { best = data[idx]; bestIdx = idx; }
          }
          out.data[ch] = best;
          argmaxIdx[ch] = bestIdx;
        } else {
          var acc = 0;
          for (var j = 0; j < h * w; j++) acc += data[j * c + ch];
          out.data[ch] = acc / (h * w);
        }
      }
      this._cache = { inputShape: input.shape.slice(), argmaxIdx: argmaxIdx };
      return out;
    };
    layer.backward = function (gradOut) {
      var shape = this._cache.inputShape;
      var gradIn = createTensor(shape);
      var c = shape[2], area = shape[0] * shape[1];
      if (isMax) {
        for (var ch = 0; ch < c; ch++) {
          gradIn.data[this._cache.argmaxIdx[ch]] += gradOut.data[ch];
        }
      } else {
        for (var i = 0; i < area; i++) {
          for (var ch2 = 0; ch2 < c; ch2++) {
            gradIn.data[i * c + ch2] = gradOut.data[ch2] / area;
          }
        }
      }
      return gradIn;
    };
    layer.describe = function () { return type; };
    return layer;
  }

  function GlobalAvgPool() { return makeGlobalPool('GlobalAvgPool', false); }
  function GlobalMaxPool() { return makeGlobalPool('GlobalMaxPool', true); }

  /* ---------- Flatten / Reshape ---------- */
  function Flatten(options) {
    var layer = baseLayer('Flatten', options || {});
    layer.trainable = false;
    layer.outputShapeFor = function (shape) { return [shapeSize(shape)]; };
    layer.forward = function (input) {
      this._cache = { inputShape: input.shape.slice() };
      return createTensor([input.data.length], new Float64Array(input.data));
    };
    layer.backward = function (gradOut) {
      return createTensor(this._cache.inputShape, new Float64Array(gradOut.data));
    };
    layer.describe = function () { return 'Flatten'; };
    return layer;
  }

  function Reshape(targetShape, options) {
    var layer = baseLayer('Reshape', Object.assign({}, options, { targetShape: targetShape }));
    layer.targetShape = targetShape.slice();
    layer.trainable = false;
    layer.outputShapeFor = function (shape) {
      if (shapeSize(shape) !== shapeSize(this.targetShape)) {
        throw new Error('Reshape 元素數不一致：' + formatShape(shape) +
          ' -> ' + formatShape(this.targetShape));
      }
      return this.targetShape.slice();
    };
    layer.forward = function (input) {
      this._cache = { inputShape: input.shape.slice() };
      return reshapeTensor(input, this.targetShape);
    };
    layer.backward = function (gradOut) {
      return reshapeTensor(gradOut, this._cache.inputShape);
    };
    layer.describe = function () { return 'Reshape ' + formatShape(this.targetShape); };
    return layer;
  }

  /* ---------- Dense（全連接） ---------- */
  function Dense(options) {
    options = options || {};
    var layer = baseLayer('Dense', options);
    layer.units = options.units || 10;
    layer.activation = options.activation || null;
    layer.useBias = options.useBias !== false;
    layer.weights = null; layer.bias = null;
    layer.gradWeights = null; layer.gradBias = null;
    layer.inFeatures = 0;

    layer.outputShapeFor = function () { return [this.units]; };

    layer.build = function (inputShape, rng) {
      if (!inputShape || inputShape.length !== 1) {
        throw new Error('Dense 需要 [n] 輸入（請先 Flatten 或 GlobalAvgPool），得到 ' +
          (inputShape ? formatShape(inputShape) : '未知'));
      }
      this.inputShape = inputShape.slice();
      this.inFeatures = inputShape[0];
      this.outputShape = [this.units];
      var std = initStd(this.inFeatures, this.units, this.activation);
      this.weights = fillGaussian(
        new Float64Array(this.inFeatures * this.units), std,
        rng || toRng(this.config.seed));
      this.gradWeights = new Float64Array(this.weights.length);
      if (this.useBias) {
        this.bias = new Float64Array(this.units);
        this.gradBias = new Float64Array(this.units);
      }
      this.built = true;
      return this.outputShape;
    };

    layer.forward = function (input) {
      if (!this.built) this.build(input.shape);
      if (input.data.length !== this.inFeatures) {
        throw new Error('Dense 輸入長度 ' + input.data.length +
          ' 與預期 ' + this.inFeatures + ' 不符');
      }
      var out = new Float64Array(this.units);
      var data = input.data;
      for (var i = 0; i < this.inFeatures; i++) {
        var v = data[i];
        if (v === 0) continue;
        var row = i * this.units;
        for (var j = 0; j < this.units; j++) out[j] += v * this.weights[row + j];
      }
      if (this.useBias) {
        for (var j2 = 0; j2 < this.units; j2++) out[j2] += this.bias[j2];
      }
      var preAct = null;
      if (this.activation) {
        preAct = new Float64Array(out);
        applyActivationInPlace(out, this.activation);
      }
      this._cache = { input: new Float64Array(data), preAct: preAct };
      return createTensor([this.units], out);
    };

    layer.backward = function (gradOut, accumulate) {
      var cache = this._cache;
      if (!cache) throw new Error('Dense.backward 之前必須先 forward');
      var grad = new Float64Array(gradOut.data);
      if (this.activation) {
        var act = getActivation(this.activation);
        for (var i = 0; i < grad.length; i++) grad[i] *= act.df(cache.preAct[i]);
      }
      if (!accumulate) {
        this.gradWeights.fill(0);
        if (this.gradBias) this.gradBias.fill(0);
      }
      var gradIn = new Float64Array(this.inFeatures);
      for (var a = 0; a < this.inFeatures; a++) {
        var row = a * this.units;
        var acc = 0;
        var xv = cache.input[a];
        for (var b = 0; b < this.units; b++) {
          this.gradWeights[row + b] += xv * grad[b];
          acc += this.weights[row + b] * grad[b];
        }
        gradIn[a] = acc;
      }
      if (this.useBias) {
        for (var b2 = 0; b2 < this.units; b2++) this.gradBias[b2] += grad[b2];
      }
      return createTensor([this.inFeatures], gradIn);
    };

    layer.getParams = function () {
      var params = [{
        name: this.name + '/weights', data: this.weights,
        grad: this.gradWeights, kind: 'weight'
      }];
      if (this.useBias) {
        params.push({
          name: this.name + '/bias', data: this.bias,
          grad: this.gradBias, kind: 'bias'
        });
      }
      return params;
    };

    layer.describe = function () {
      return 'Dense units=' + this.units +
        (this.activation ? ' activation=' + this.activation : '');
    };
    return layer;
  }

  /* ---------- 啟動函式層 ---------- */
  function ActivationLayer(name, options) {
    var layer = baseLayer('Activation', Object.assign({}, options, { activation: name }));
    layer.activation = name;
    layer.trainable = false;
    layer.forward = function (input) {
      var out = createTensor(input.shape, new Float64Array(input.data));
      if (name === 'softmax') {
        // 對最後一軸（通道或類別）做 softmax。
        var last = input.shape[input.shape.length - 1];
        var groups = input.data.length / last;
        for (var g = 0; g < groups; g++) {
          var slice = input.data.subarray(g * last, (g + 1) * last);
          out.data.set(softmax(slice), g * last);
        }
        this._cache = { output: new Float64Array(out.data), shape: input.shape.slice() };
        return out;
      }
      var preAct = new Float64Array(input.data);
      applyActivationInPlace(out.data, name);
      this._cache = { preAct: preAct, shape: input.shape.slice() };
      return out;
    };
    layer.backward = function (gradOut) {
      var gradIn = createTensor(gradOut.shape);
      if (name === 'softmax') {
        // Jacobian 向量積：dx = p * (dy - sum(dy * p))，逐組計算。
        var shape = this._cache.shape;
        var last = shape[shape.length - 1];
        var groups = gradOut.data.length / last;
        var p = this._cache.output;
        for (var g = 0; g < groups; g++) {
          var base = g * last, dot = 0;
          for (var i = 0; i < last; i++) dot += gradOut.data[base + i] * p[base + i];
          for (var j = 0; j < last; j++) {
            gradIn.data[base + j] = p[base + j] * (gradOut.data[base + j] - dot);
          }
        }
        return gradIn;
      }
      var act = getActivation(name);
      var pre = this._cache.preAct;
      for (var k = 0; k < gradOut.data.length; k++) {
        gradIn.data[k] = gradOut.data[k] * act.df(pre[k]);
      }
      return gradIn;
    };
    layer.describe = function () { return 'Activation ' + name; };
    return layer;
  }

  function ReLU(options) { return ActivationLayer('relu', options); }
  function LeakyReLU(options) { return ActivationLayer('leakyRelu', options); }
  function ELU(options) { return ActivationLayer('elu', options); }
  function Sigmoid(options) { return ActivationLayer('sigmoid', options); }
  function Tanh(options) { return ActivationLayer('tanh', options); }
  function GELU(options) { return ActivationLayer('gelu', options); }
  function Softmax(options) { return ActivationLayer('softmax', options); }

  /* ---------- Dropout ---------- */
  // Inverted dropout：訓練時以 1/(1-rate) 放大保留值，推論時為恆等。
  function Dropout(options) {
    options = options || {};
    var layer = baseLayer('Dropout', options);
    layer.rate = clamp(options.rate == null ? 0.5 : options.rate, 0, 0.95);
    layer.rng = toRng(options.seed);
    layer.trainable = false;
    layer.forward = function (input, training) {
      var out = createTensor(input.shape, new Float64Array(input.data));
      if (!training || this.rate === 0) {
        this._cache = { mask: null };
        return out;
      }
      var keep = 1 - this.rate;
      var scale = 1 / keep;
      var mask = new Float64Array(input.data.length);
      for (var i = 0; i < mask.length; i++) {
        mask[i] = this.rng() < keep ? scale : 0;
        out.data[i] *= mask[i];
      }
      this._cache = { mask: mask };
      return out;
    };
    layer.backward = function (gradOut) {
      var gradIn = createTensor(gradOut.shape, new Float64Array(gradOut.data));
      var mask = this._cache && this._cache.mask;
      if (mask) {
        for (var i = 0; i < gradIn.data.length; i++) gradIn.data[i] *= mask[i];
      }
      return gradIn;
    };
    layer.describe = function () { return 'Dropout rate=' + this.rate; };
    return layer;
  }

  /* ---------- ZeroPadding2D / UpSampling2D ---------- */
  function ZeroPadding2D(options) {
    options = options || {};
    var layer = baseLayer('ZeroPadding2D', options);
    var p = options.padding == null ? 1 : options.padding;
    if (typeof p === 'number') {
      layer.padTop = layer.padBottom = layer.padLeft = layer.padRight = p;
    } else {
      layer.padTop = p.top || 0; layer.padBottom = p.bottom || 0;
      layer.padLeft = p.left || 0; layer.padRight = p.right || 0;
    }
    layer.trainable = false;
    layer.outputShapeFor = function (shape) {
      requireImageShape(shape, 'ZeroPadding2D');
      return [shape[0] + this.padTop + this.padBottom,
        shape[1] + this.padLeft + this.padRight, shape[2]];
    };
    layer.forward = function (input) {
      var h = input.shape[0], w = input.shape[1], c = input.shape[2];
      var outH = h + this.padTop + this.padBottom;
      var outW = w + this.padLeft + this.padRight;
      var out = createTensor([outH, outW, c]);
      for (var y = 0; y < h; y++) {
        for (var x = 0; x < w; x++) {
          var src = ((y * w) + x) * c;
          var dst = (((y + this.padTop) * outW) + (x + this.padLeft)) * c;
          for (var ch = 0; ch < c; ch++) out.data[dst + ch] = input.data[src + ch];
        }
      }
      this._cache = { inputShape: input.shape.slice() };
      return out;
    };
    layer.backward = function (gradOut) {
      var shape = this._cache.inputShape;
      var h = shape[0], w = shape[1], c = shape[2];
      var outW = gradOut.shape[1];
      var gradIn = createTensor(shape);
      for (var y = 0; y < h; y++) {
        for (var x = 0; x < w; x++) {
          var src = (((y + this.padTop) * outW) + (x + this.padLeft)) * c;
          var dst = ((y * w) + x) * c;
          for (var ch = 0; ch < c; ch++) gradIn.data[dst + ch] = gradOut.data[src + ch];
        }
      }
      return gradIn;
    };
    layer.describe = function () {
      return 'ZeroPadding2D pad=(' + this.padTop + ',' + this.padBottom +
        ',' + this.padLeft + ',' + this.padRight + ')';
    };
    return layer;
  }

  function UpSampling2D(options) {
    options = options || {};
    var layer = baseLayer('UpSampling2D', options);
    var s = pairOption(options.size, 2);
    layer.scaleH = s[0]; layer.scaleW = s[1];
    layer.trainable = false;
    layer.outputShapeFor = function (shape) {
      requireImageShape(shape, 'UpSampling2D');
      return [shape[0] * this.scaleH, shape[1] * this.scaleW, shape[2]];
    };
    layer.forward = function (input) {
      var h = input.shape[0], w = input.shape[1], c = input.shape[2];
      var outH = h * this.scaleH, outW = w * this.scaleW;
      var out = createTensor([outH, outW, c]);
      for (var y = 0; y < outH; y++) {
        var iy = Math.floor(y / this.scaleH);
        for (var x = 0; x < outW; x++) {
          var ix = Math.floor(x / this.scaleW);
          var src = ((iy * w) + ix) * c;
          var dst = ((y * outW) + x) * c;
          for (var ch = 0; ch < c; ch++) out.data[dst + ch] = input.data[src + ch];
        }
      }
      this._cache = { inputShape: input.shape.slice() };
      return out;
    };
    layer.backward = function (gradOut) {
      // 最近鄰上採樣的梯度：每個來源像素累加其複製區塊的梯度。
      var shape = this._cache.inputShape;
      var w = shape[1], c = shape[2];
      var outH = gradOut.shape[0], outW = gradOut.shape[1];
      var gradIn = createTensor(shape);
      for (var y = 0; y < outH; y++) {
        var iy = Math.floor(y / this.scaleH);
        for (var x = 0; x < outW; x++) {
          var ix = Math.floor(x / this.scaleW);
          var src = ((y * outW) + x) * c;
          var dst = ((iy * w) + ix) * c;
          for (var ch = 0; ch < c; ch++) gradIn.data[dst + ch] += gradOut.data[src + ch];
        }
      }
      return gradIn;
    };
    layer.describe = function () {
      return 'UpSampling2D size=' + this.scaleH + 'x' + this.scaleW;
    };
    return layer;
  }

  // 圖層工廠註冊表：序列化 / 反序列化與字串建構共用。
  var LAYER_FACTORIES = {
    Conv2D: Conv2D,
    DepthwiseConv2D: DepthwiseConv2D,
    MaxPool2D: MaxPool2D,
    AvgPool2D: AvgPool2D,
    GlobalAvgPool: function () { return GlobalAvgPool(); },
    GlobalMaxPool: function () { return GlobalMaxPool(); },
    Flatten: Flatten,
    Dense: Dense,
    Dropout: Dropout,
    ZeroPadding2D: ZeroPadding2D,
    UpSampling2D: UpSampling2D,
    Reshape: function (cfg) { return Reshape(cfg.targetShape, cfg); },
    Activation: function (cfg) { return ActivationLayer(cfg.activation, cfg); }
  };

  function createLayer(type, config) {
    var factory = LAYER_FACTORIES[type];
    if (!factory) throw new Error('未知的圖層型別：' + type);
    return factory(config || {});
  }

  /* ================================================================
   * 四、最佳化器（本地實作）
   * 介面：step(params, lr)；params 為 [{data, grad, kind}]。
   * 狀態以 Map 以參數物件為鍵保存，反序列化後自動重建。
   * ================================================================ */

  function makeOptimizer(name, options) {
    options = options || {};
    var state = new Map();
    var t = 0;
    var opt = {
      name: name,
      options: options,
      reset: function () { state.clear(); t = 0; },
      step: function (params, lr) {
        t++;
        var momentum = options.momentum == null ? 0.9 : options.momentum;
        var beta1 = options.beta1 == null ? 0.9 : options.beta1;
        var beta2 = options.beta2 == null ? 0.999 : options.beta2;
        var eps = options.eps == null ? 1e-8 : options.eps;
        var weightDecay = options.weightDecay || 0;
        for (var p = 0; p < params.length; p++) {
          var param = params[p];
          var data = param.data, grad = param.grad;
          if (!data || !grad) continue;
          var st = state.get(param);
          if (!st) {
            st = {
              m: new Float64Array(data.length),
              v: new Float64Array(data.length)
            };
            state.set(param, st);
          }
          var decay = (param.kind === 'weight') ? weightDecay : 0;
          var i, g;
          if (name === 'sgd') {
            // SGD + momentum（Nesterov 選項）。
            for (i = 0; i < data.length; i++) {
              g = grad[i] + decay * data[i];
              st.m[i] = momentum * st.m[i] - lr * g;
              var stepVal = options.nesterov
                ? (momentum * st.m[i] - lr * g) : st.m[i];
              data[i] += stepVal;
            }
          } else if (name === 'adam') {
            var bc1 = 1 - Math.pow(beta1, t);
            var bc2 = 1 - Math.pow(beta2, t);
            for (i = 0; i < data.length; i++) {
              g = grad[i] + decay * data[i];
              st.m[i] = beta1 * st.m[i] + (1 - beta1) * g;
              st.v[i] = beta2 * st.v[i] + (1 - beta2) * g * g;
              var mHat = st.m[i] / bc1;
              var vHat = st.v[i] / bc2;
              data[i] -= lr * mHat / (Math.sqrt(vHat) + eps);
            }
          } else if (name === 'rmsprop') {
            var rho = options.rho == null ? 0.9 : options.rho;
            for (i = 0; i < data.length; i++) {
              g = grad[i] + decay * data[i];
              st.v[i] = rho * st.v[i] + (1 - rho) * g * g;
              data[i] -= lr * g / (Math.sqrt(st.v[i]) + eps);
            }
          } else if (name === 'adagrad') {
            for (i = 0; i < data.length; i++) {
              g = grad[i] + decay * data[i];
              st.v[i] += g * g;
              data[i] -= lr * g / (Math.sqrt(st.v[i]) + eps);
            }
          } else {
            throw new Error('未知的最佳化器：' + name);
          }
        }
      }
    };
    return opt;
  }

  function SGD(options) { return makeOptimizer('sgd', options); }
  function Adam(options) { return makeOptimizer('adam', options); }
  function RMSprop(options) { return makeOptimizer('rmsprop', options); }
  function AdaGrad(options) { return makeOptimizer('adagrad', options); }

  function createOptimizer(spec) {
    if (!spec) return Adam();
    if (typeof spec === 'object' && typeof spec.step === 'function') return spec;
    if (typeof spec === 'string') return makeOptimizer(spec.toLowerCase(), {});
    var name = (spec.name || 'adam').toLowerCase();
    return makeOptimizer(name, spec);
  }

  // 學習率排程：回傳 (epoch, totalEpochs) -> lr 的函式。
  function lrSchedule(kind, baseLr, options) {
    options = options || {};
    if (!kind || kind === 'constant') {
      return function () { return baseLr; };
    }
    if (kind === 'step') {
      var dropEvery = options.dropEvery || 10;
      var dropFactor = options.dropFactor || 0.5;
      return function (epoch) {
        return baseLr * Math.pow(dropFactor, Math.floor(epoch / dropEvery));
      };
    }
    if (kind === 'exponential') {
      var gamma = options.gamma || 0.95;
      return function (epoch) { return baseLr * Math.pow(gamma, epoch); };
    }
    if (kind === 'cosine') {
      var minLr = options.minLr || 0;
      return function (epoch, total) {
        var progress = total > 1 ? epoch / (total - 1) : 0;
        var cos = 0.5 * (1 + Math.cos(Math.PI * clamp(progress, 0, 1)));
        return minLr + (baseLr - minLr) * cos;
      };
    }
    if (kind === 'warmup-cosine') {
      var warmup = options.warmupEpochs || 2;
      var minLr2 = options.minLr || 0;
      return function (epoch, total) {
        if (epoch < warmup) return baseLr * (epoch + 1) / warmup;
        var progress = (epoch - warmup) / Math.max(1, total - 1 - warmup);
        var cos = 0.5 * (1 + Math.cos(Math.PI * clamp(progress, 0, 1)));
        return minLr2 + (baseLr - minLr2) * cos;
      };
    }
    throw new Error('未知的學習率排程：' + kind);
  }

  /* ---------- 梯度裁剪 ---------- */
  function clipGradientsByNorm(params, maxNorm) {
    var total = 0, i, j;
    for (i = 0; i < params.length; i++) {
      var grad = params[i].grad;
      for (j = 0; j < grad.length; j++) total += grad[j] * grad[j];
    }
    total = Math.sqrt(total);
    if (total > maxNorm && total > 0) {
      var scale = maxNorm / total;
      for (i = 0; i < params.length; i++) {
        var g2 = params[i].grad;
        for (j = 0; j < g2.length; j++) g2[j] *= scale;
      }
    }
    return total;
  }

  function clipGradientsByValue(params, clipValue) {
    for (var i = 0; i < params.length; i++) {
      var grad = params[i].grad;
      for (var j = 0; j < grad.length; j++) {
        grad[j] = clamp(grad[j], -clipValue, clipValue);
      }
    }
  }

  /* ================================================================
   * 五、Sequential CNN 模型
   * ================================================================ */

  function Sequential(options) {
    options = options || {};
    var model = {
      layers: [],
      inputShape: options.inputShape || null,
      optimizer: null,
      learningRate: 0.001,
      lossName: 'softmaxCrossEntropy',
      labelSmoothing: 0,
      l2: 0,
      built: false,
      history: null,
      _rng: toRng(options.seed)
    };

    model.add = function (layer) {
      this.layers.push(layer);
      if (layer.config && layer.config.inputShape && !this.inputShape) {
        this.inputShape = layer.config.inputShape;
      }
      // 若已知輸入形狀，立即串接建構，summary 才能即時顯示。
      if (this.inputShape) this.build(this.inputShape);
      return this;
    };

    model.build = function (inputShape) {
      if (inputShape) this.inputShape = inputShape.slice();
      if (!this.inputShape) throw new Error('build 需要 inputShape');
      var shape = this.inputShape.slice();
      for (var i = 0; i < this.layers.length; i++) {
        var layer = this.layers[i];
        // 已建構且輸入形狀相同者保留權重（例如 add 時重複 build）。
        if (layer.built && layer.inputShape && shapesEqual(layer.inputShape, shape)) {
          shape = layer.outputShape.slice();
        } else {
          shape = layer.build(shape, this._rng);
        }
      }
      this.outputShape = shape;
      this.built = true;
      return this;
    };

    model.ensureBuilt = function (sampleInput) {
      if (this.built) return;
      var shape = this.inputShape;
      if (!shape && sampleInput) shape = toTensor(sampleInput).shape;
      if (!shape) throw new Error('模型尚未建構，且無法推斷輸入形狀');
      this.build(shape);
    };

    // compile({optimizer, lr / learningRate, loss, labelSmoothing, l2})
    model.compile = function (opts) {
      opts = opts || {};
      this.optimizer = createOptimizer(opts.optimizer || 'adam');
      this.learningRate = opts.lr != null ? opts.lr
        : (opts.learningRate != null ? opts.learningRate : 0.001);
      this.lossName = opts.loss || 'softmaxCrossEntropy';
      this.labelSmoothing = opts.labelSmoothing || 0;
      this.l2 = opts.l2 || 0;
      if (opts.inputShape) this.build(opts.inputShape);
      return this;
    };

    model.getParams = function () {
      var params = [];
      for (var i = 0; i < this.layers.length; i++) {
        var ps = this.layers[i].getParams();
        for (var j = 0; j < ps.length; j++) params.push(ps[j]);
      }
      return params;
    };

    model.countParams = function () {
      var n = 0;
      for (var i = 0; i < this.layers.length; i++) n += this.layers[i].countParams();
      return n;
    };

    model.zeroGradients = function () {
      var params = this.getParams();
      for (var i = 0; i < params.length; i++) params[i].grad.fill(0);
    };

    // 單一樣本前向；collectActivations 時回傳每層輸出（含輸入）。
    model.forward = function (input, training, collectActivations) {
      this.ensureBuilt(input);
      var x = toTensor(input, this.inputShape);
      var acts = collectActivations ? [x] : null;
      for (var i = 0; i < this.layers.length; i++) {
        x = this.layers[i].forward(x, !!training);
        if (acts) acts.push(x);
      }
      if (collectActivations) return { output: x, activations: acts };
      return x;
    };

    // 單一樣本反向：gradOutput 為對模型輸出的梯度，累加參數梯度。
    // onLayerGrad(layerIndex, gradWrtLayerOutput) 可攔截中間梯度（Grad-CAM 用）。
    model.backward = function (gradOutput, onLayerGrad) {
      var grad = gradOutput;
      for (var i = this.layers.length - 1; i >= 0; i--) {
        if (onLayerGrad) onLayerGrad(i, grad);
        grad = this.layers[i].backward(grad, true);
      }
      return grad; // 對輸入的梯度
    };

    model.predictOne = function (input) {
      var out = this.forward(input, false);
      return out.data;
    };

    // 回傳機率向量（若最後一層已是 Softmax 則直接回傳其輸出）。
    model.predictProbaOne = function (input) {
      var logits = this.predictOne(input);
      var last = this.layers[this.layers.length - 1];
      if (last && last.type === 'Activation' && last.activation === 'softmax') {
        return new Float64Array(logits);
      }
      return softmax(logits);
    };

    model.predictClass = function (input) {
      return argmax(this.predictOne(input));
    };

    model.predict = function (X) {
      var out = [];
      for (var i = 0; i < X.length; i++) out.push(this.predictOne(X[i]));
      return out;
    };

    model.predictClasses = function (X) {
      var out = [];
      for (var i = 0; i < X.length; i++) out.push(this.predictClass(X[i]));
      return out;
    };

    model.predictTopK = function (input, k) {
      var probs = this.predictProbaOne(input);
      return topKIndices(probs, k || 3).map(function (idx) {
        return { classIndex: idx, probability: probs[idx] };
      });
    };

    // evaluate(X, y) -> {loss, accuracy, correct, total}
    model.evaluate = function (X, y) {
      var totalLoss = 0, correct = 0;
      for (var i = 0; i < X.length; i++) {
        var logits = this.predictOne(X[i]);
        var label = y[i];
        var labelIdx = typeof label === 'number' ? label : argmax(label);
        totalLoss += softmaxCrossEntropy(logits, label).loss;
        if (argmax(logits) === labelIdx) correct++;
      }
      return {
        loss: X.length ? totalLoss / X.length : 0,
        accuracy: X.length ? correct / X.length : 0,
        correct: correct,
        total: X.length
      };
    };

    /*
     * fit(X, y, options)
     * options: {epochs, batchSize, shuffle, seed, validationData:{X,y} 或
     *   validationSplit, lrSchedule, scheduleOptions, clipNorm, clipValue,
     *   earlyStoppingPatience, onEpoch(epoch, metrics), augment(fn), verbose}
     * 回傳 history：{loss:[], accuracy:[], valLoss:[], valAccuracy:[], lr:[]}
     */
    model.fit = function (X, y, opts) {
      opts = opts || {};
      if (!X.length) throw new Error('fit：訓練資料為空');
      if (X.length !== y.length) throw new Error('fit：X 與 y 長度不一致');
      if (!this.optimizer) this.compile({});
      this.ensureBuilt(X[0]);
      var epochs = opts.epochs || 10;
      var batchSize = Math.max(1, opts.batchSize || 32);
      var shuffle = opts.shuffle !== false;
      var rng = toRng(opts.seed != null ? opts.seed : 20261215);
      var schedule = lrSchedule(opts.lrSchedule, this.learningRate, opts.scheduleOptions);

      var trainX = X, trainY = y;
      var valX = null, valY = null;
      if (opts.validationData) {
        valX = opts.validationData.X || opts.validationData[0];
        valY = opts.validationData.y || opts.validationData[1];
      } else if (opts.validationSplit > 0) {
        var splitAt = Math.floor(X.length * (1 - opts.validationSplit));
        trainX = X.slice(0, splitAt); trainY = y.slice(0, splitAt);
        valX = X.slice(splitAt); valY = y.slice(splitAt);
      }

      var history = { loss: [], accuracy: [], valLoss: [], valAccuracy: [], lr: [] };
      var params = this.getParams();
      var bestValLoss = Infinity, patienceLeft = opts.earlyStoppingPatience || 0;
      var bestSnapshot = null;
      var n = trainX.length;

      for (var epoch = 0; epoch < epochs; epoch++) {
        var lr = schedule(epoch, epochs);
        var order = shuffledIndices(n, rng);
        if (!shuffle) order = order.map(function (_, i) { return i; });
        var epochLoss = 0, epochCorrect = 0, seen = 0;

        for (var start = 0; start < n; start += batchSize) {
          var batchIdx = order.slice(start, Math.min(n, start + batchSize));
          this.zeroGradients();
          for (var b = 0; b < batchIdx.length; b++) {
            var idx = batchIdx[b];
            var sample = trainX[idx];
            if (opts.augment) sample = opts.augment(sample, rng);
            var logitsTensor = this.forward(sample, true);
            var label = trainY[idx];
            var labelIdx = typeof label === 'number' ? label : argmax(label);
            var result;
            if (this.lossName === 'mse') {
              var target = typeof label === 'number'
                ? oneHot(label, logitsTensor.data.length) : label;
              var gradData = new Float64Array(logitsTensor.data.length);
              var mse = 0;
              for (var k = 0; k < gradData.length; k++) {
                var diff = logitsTensor.data[k] - target[k];
                mse += diff * diff;
                gradData[k] = 2 * diff / gradData.length;
              }
              result = { loss: mse / gradData.length, grad: gradData };
            } else {
              result = softmaxCrossEntropy(logitsTensor.data, label, this.labelSmoothing);
            }
            epochLoss += result.loss;
            if (argmax(logitsTensor.data) === labelIdx) epochCorrect++;
            seen++;
            var gradTensor = createTensor(logitsTensor.shape, result.grad);
            this.backward(gradTensor);
          }
          // 平均梯度 + L2 正則（只作用於權重，不含 bias）。
          var invBatch = 1 / batchIdx.length;
          for (var p = 0; p < params.length; p++) {
            var grad = params[p].grad;
            for (var gi = 0; gi < grad.length; gi++) grad[gi] *= invBatch;
            if (this.l2 > 0 && params[p].kind === 'weight') {
              var data = params[p].data;
              for (var wi = 0; wi < grad.length; wi++) grad[wi] += this.l2 * data[wi];
            }
          }
          if (opts.clipNorm) clipGradientsByNorm(params, opts.clipNorm);
          if (opts.clipValue) clipGradientsByValue(params, opts.clipValue);
          this.optimizer.step(params, lr);
        }

        var metrics = {
          epoch: epoch,
          loss: seen ? epochLoss / seen : 0,
          accuracy: seen ? epochCorrect / seen : 0,
          lr: lr
        };
        history.loss.push(metrics.loss);
        history.accuracy.push(metrics.accuracy);
        history.lr.push(lr);
        if (valX && valX.length) {
          var val = this.evaluate(valX, valY);
          metrics.valLoss = val.loss;
          metrics.valAccuracy = val.accuracy;
          history.valLoss.push(val.loss);
          history.valAccuracy.push(val.accuracy);
          if (opts.earlyStoppingPatience) {
            if (val.loss < bestValLoss - 1e-6) {
              bestValLoss = val.loss;
              patienceLeft = opts.earlyStoppingPatience;
              bestSnapshot = params.map(function (param) {
                return new Float64Array(param.data);
              });
            } else if (--patienceLeft <= 0) {
              metrics.earlyStopped = true;
              if (opts.onEpoch) opts.onEpoch(epoch, metrics);
              break;
            }
          }
        }
        if (opts.onEpoch) opts.onEpoch(epoch, metrics);
        if (opts.verbose) {
          // 純邏輯模組不直接輸出到主控台以外的地方；verbose 供教學除錯。
          if (typeof console !== 'undefined') {
            console.log('[CNN] epoch ' + (epoch + 1) + '/' + epochs +
              ' loss=' + metrics.loss.toFixed(4) +
              ' acc=' + (metrics.accuracy * 100).toFixed(1) + '%' +
              (metrics.valAccuracy != null
                ? ' valAcc=' + (metrics.valAccuracy * 100).toFixed(1) + '%' : ''));
          }
        }
      }

      if (bestSnapshot && opts.restoreBestWeights !== false &&
          opts.earlyStoppingPatience) {
        for (var s = 0; s < params.length; s++) params[s].data.set(bestSnapshot[s]);
      }
      this.history = history;
      return history;
    };

    // 逐層摘要：[{index, name, type, description, outputShape, params}]
    model.summary = function (inputShape) {
      if (inputShape) this.build(inputShape);
      else this.ensureBuilt();
      var rows = [];
      var total = 0;
      for (var i = 0; i < this.layers.length; i++) {
        var layer = this.layers[i];
        var count = layer.countParams();
        total += count;
        rows.push({
          index: i,
          name: layer.name,
          type: layer.type,
          description: layer.describe(),
          inputShape: layer.inputShape ? layer.inputShape.slice() : null,
          outputShape: layer.outputShape ? layer.outputShape.slice() : null,
          params: count
        });
      }
      return {
        inputShape: this.inputShape.slice(),
        outputShape: this.outputShape ? this.outputShape.slice() : null,
        layers: rows,
        totalParams: total,
        trainableParams: total
      };
    };

    model.summaryText = function (inputShape) {
      var s = this.summary(inputShape);
      var lines = [];
      lines.push('模型摘要（輸入 ' + formatShape(s.inputShape) + '）');
      lines.push('----------------------------------------');
      for (var i = 0; i < s.layers.length; i++) {
        var row = s.layers[i];
        lines.push(row.index + '. ' + row.description +
          '  -> ' + formatShape(row.outputShape) +
          '  參數 ' + row.params.toLocaleString());
      }
      lines.push('----------------------------------------');
      lines.push('總參數：' + s.totalParams.toLocaleString());
      return lines.join('\n');
    };

    /*
     * 感受野計算：逐層追蹤 receptive field 大小與 jump（相鄰輸出
     * 神經元在輸入上的間距）。Dense / GlobalPool 視為涵蓋全圖。
     */
    model.receptiveField = function () {
      this.ensureBuilt();
      var rfH = 1, rfW = 1, jumpH = 1, jumpW = 1;
      var perLayer = [];
      for (var i = 0; i < this.layers.length; i++) {
        var layer = this.layers[i];
        if (layer.type === 'Conv2D' || layer.type === 'DepthwiseConv2D') {
          rfH += (layer.kernelH - 1) * jumpH;
          rfW += (layer.kernelW - 1) * jumpW;
          jumpH *= layer.strideH; jumpW *= layer.strideW;
        } else if (layer.type === 'MaxPool2D' || layer.type === 'AvgPool2D') {
          rfH += (layer.poolH - 1) * jumpH;
          rfW += (layer.poolW - 1) * jumpW;
          jumpH *= layer.strideH; jumpW *= layer.strideW;
        } else if (layer.type === 'GlobalAvgPool' || layer.type === 'GlobalMaxPool' ||
                   layer.type === 'Dense' || layer.type === 'Flatten') {
          if (this.inputShape && this.inputShape.length === 3) {
            rfH = Math.max(rfH, this.inputShape[0]);
            rfW = Math.max(rfW, this.inputShape[1]);
          }
        }
        perLayer.push({
          index: i, type: layer.type, name: layer.name,
          receptiveField: [rfH, rfW], jump: [jumpH, jumpW]
        });
      }
      return {
        size: [rfH, rfW],
        jump: [jumpH, jumpW],
        perLayer: perLayer
      };
    };

    model.serialize = function () {
      this.ensureBuilt();
      return {
        format: 'kavalan-cnn',
        version: 1,
        inputShape: this.inputShape.slice(),
        learningRate: this.learningRate,
        lossName: this.lossName,
        labelSmoothing: this.labelSmoothing,
        l2: this.l2,
        layers: this.layers.map(function (layer) {
          return {
            type: layer.type,
            name: layer.name,
            config: layer.getConfig(),
            weights: layer.getWeights()
          };
        })
      };
    };

    model.toJSON = function () { return JSON.stringify(this.serialize()); };

    model.loadWeights = function (serialized) {
      var data = typeof serialized === 'string' ? JSON.parse(serialized) : serialized;
      if (!data || data.format !== 'kavalan-cnn') {
        throw new Error('不是 kavalan-cnn 序列化格式');
      }
      this.layers = data.layers.map(function (entry) {
        var layer = createLayer(entry.type, entry.config);
        layer.name = entry.name || layer.name;
        return layer;
      });
      this.inputShape = data.inputShape.slice();
      this.learningRate = data.learningRate || this.learningRate;
      this.lossName = data.lossName || this.lossName;
      this.labelSmoothing = data.labelSmoothing || 0;
      this.l2 = data.l2 || 0;
      this.built = false;
      this.build(this.inputShape);
      for (var i = 0; i < this.layers.length; i++) {
        this.layers[i].setWeights(data.layers[i].weights || []);
      }
      return this;
    };

    model.clone = function () {
      var copy = Sequential({ seed: 1 });
      copy.loadWeights(this.serialize());
      copy.compile({
        optimizer: this.optimizer ? this.optimizer.name : 'adam',
        lr: this.learningRate,
        loss: this.lossName,
        labelSmoothing: this.labelSmoothing,
        l2: this.l2
      });
      return copy;
    };

    // 權重統計與「死亡 filter」偵測（整組權重接近 0 的 filter）。
    model.weightStats = function () {
      this.ensureBuilt();
      var perLayer = [];
      for (var i = 0; i < this.layers.length; i++) {
        var layer = this.layers[i];
        var params = layer.getParams();
        if (!params.length) continue;
        var all = [];
        for (var p = 0; p < params.length; p++) {
          for (var j = 0; j < params[p].data.length; j++) all.push(params[p].data[j]);
        }
        var entry = {
          index: i, name: layer.name, type: layer.type,
          count: all.length,
          mean: meanArray(all), std: stdArray(all),
          min: minMax(all).min, max: minMax(all).max
        };
        if (layer.type === 'Conv2D') {
          var dead = 0;
          for (var f = 0; f < layer.filters; f++) {
            var filter = layer.getFilter(f);
            if (stdArray(filter.data) < 1e-6) dead++;
          }
          entry.deadFilters = dead;
          entry.filters = layer.filters;
        }
        perLayer.push(entry);
      }
      return perLayer;
    };

    if (options.layers) {
      for (var li = 0; li < options.layers.length; li++) model.add(options.layers[li]);
    }
    return model;
  }

  function deserializeModel(serialized) {
    var model = Sequential();
    model.loadWeights(serialized);
    model.compile({ optimizer: 'adam', lr: model.learningRate, loss: model.lossName });
    return model;
  }

  /* ---------- 梯度檢查（數值微分對照解析梯度） ---------- */
  // 對單一圖層檢查輸入梯度與參數梯度；回傳最大相對誤差等資訊。
  function checkLayerGradients(layer, input, options) {
    options = options || {};
    var eps = options.eps || 1e-5;
    var rng = toRng(options.seed);
    var x = toTensor(input);
    if (!layer.built) layer.build(x.shape, rng);
    var out0 = layer.forward(x, false);
    var gradOutData = new Float64Array(out0.data.length);
    var gauss = makeGaussian(rng);
    for (var i = 0; i < gradOutData.length; i++) gradOutData[i] = gauss(0, 1);
    var gradOut = createTensor(out0.shape, gradOutData);

    function scalarLoss() {
      var out = layer.forward(x, false);
      var s = 0;
      for (var j = 0; j < out.data.length; j++) s += out.data[j] * gradOutData[j];
      return s;
    }

    layer.forward(x, false);
    var analyticIn = layer.backward(cloneTensor(gradOut), false);
    var params = layer.getParams();
    var analyticParams = params.map(function (p) { return new Float64Array(p.grad); });

    var maxRelErr = 0, worst = null;
    function compare(analytic, numeric, label) {
      var denom = Math.max(1e-8, Math.abs(analytic) + Math.abs(numeric));
      var rel = Math.abs(analytic - numeric) / denom;
      if (rel > maxRelErr) {
        maxRelErr = rel;
        worst = { label: label, analytic: analytic, numeric: numeric };
      }
    }

    var maxChecks = options.maxChecks || 40;
    var stride = Math.max(1, Math.floor(x.data.length / maxChecks));
    for (var xi = 0; xi < x.data.length; xi += stride) {
      var orig = x.data[xi];
      x.data[xi] = orig + eps;
      var plus = scalarLoss();
      x.data[xi] = orig - eps;
      var minus = scalarLoss();
      x.data[xi] = orig;
      compare(analyticIn.data[xi], (plus - minus) / (2 * eps), 'input[' + xi + ']');
    }
    for (var p = 0; p < params.length; p++) {
      var data = params[p].data;
      var pStride = Math.max(1, Math.floor(data.length / maxChecks));
      for (var pi = 0; pi < data.length; pi += pStride) {
        var porig = data[pi];
        data[pi] = porig + eps;
        var pPlus = scalarLoss();
        data[pi] = porig - eps;
        var pMinus = scalarLoss();
        data[pi] = porig;
        compare(analyticParams[p][pi], (pPlus - pMinus) / (2 * eps),
          params[p].name + '[' + pi + ']');
      }
    }
    layer.forward(x, false); // 還原快取狀態
    return { maxRelativeError: maxRelErr, worst: worst, passed: maxRelErr < 1e-4 };
  }

  /* ================================================================
   * 六、經典卷積核函式庫與影像工具
   * 核以巢狀陣列表示（列優先），applyKernel 預設做互相關
   * （cross-correlation，與 CNN 慣例相同，不翻轉核）。
   * ================================================================ */

  function gaussianKernel1D(size, sigma) {
    sigma = sigma || (size / 2);
    var center = (size - 1) / 2;
    var kernel = [];
    var sum = 0;
    for (var i = 0; i < size; i++) {
      var d = i - center;
      var v = Math.exp(-(d * d) / (2 * sigma * sigma));
      kernel.push(v);
      sum += v;
    }
    return kernel.map(function (v) { return v / sum; });
  }

  function gaussianKernel(size, sigma) {
    size = size || 3;
    var k1 = gaussianKernel1D(size, sigma);
    var kernel = [];
    for (var y = 0; y < size; y++) {
      var row = [];
      for (var x = 0; x < size; x++) row.push(k1[y] * k1[x]);
      kernel.push(row);
    }
    return kernel;
  }

  function boxBlurKernel(size) {
    size = size || 3;
    var v = 1 / (size * size);
    var kernel = [];
    for (var y = 0; y < size; y++) {
      var row = [];
      for (var x = 0; x < size; x++) row.push(v);
      kernel.push(row);
    }
    return kernel;
  }

  // Laplacian of Gaussian（LoG）近似核，size 為奇數。
  function laplacianOfGaussianKernel(size, sigma) {
    size = size || 5;
    sigma = sigma || 1.4;
    var center = (size - 1) / 2;
    var kernel = [], sum = 0;
    for (var y = 0; y < size; y++) {
      var row = [];
      for (var x = 0; x < size; x++) {
        var dx = x - center, dy = y - center;
        var r2 = dx * dx + dy * dy;
        var v = -(1 / (Math.PI * Math.pow(sigma, 4))) *
          (1 - r2 / (2 * sigma * sigma)) *
          Math.exp(-r2 / (2 * sigma * sigma));
        row.push(v);
        sum += v;
      }
      kernel.push(row);
    }
    // 扣除平均使核總和為 0，避免整體亮度偏移。
    var mean = sum / (size * size);
    for (var yy = 0; yy < size; yy++) {
      for (var xx = 0; xx < size; xx++) kernel[yy][xx] -= mean;
    }
    return kernel;
  }

  // Gabor 核：方向選擇性的條紋偵測器，常用於紋理分析教學。
  function gaborKernel(size, theta, lambda, sigma, gamma, psi) {
    size = size || 7;
    theta = theta || 0;
    lambda = lambda || 4;
    sigma = sigma || 2;
    gamma = gamma == null ? 0.5 : gamma;
    psi = psi || 0;
    var center = (size - 1) / 2;
    var cosT = Math.cos(theta), sinT = Math.sin(theta);
    var kernel = [];
    for (var y = 0; y < size; y++) {
      var row = [];
      for (var x = 0; x < size; x++) {
        var dx = x - center, dy = y - center;
        var xp = dx * cosT + dy * sinT;
        var yp = -dx * sinT + dy * cosT;
        var envelope = Math.exp(-(xp * xp + gamma * gamma * yp * yp) /
          (2 * sigma * sigma));
        row.push(envelope * Math.cos(2 * Math.PI * xp / lambda + psi));
      }
      kernel.push(row);
    }
    return kernel;
  }

  var KERNELS = {
    identity: [[0, 0, 0], [0, 1, 0], [0, 0, 0]],
    sobelX: [[-1, 0, 1], [-2, 0, 2], [-1, 0, 1]],
    sobelY: [[-1, -2, -1], [0, 0, 0], [1, 2, 1]],
    prewittX: [[-1, 0, 1], [-1, 0, 1], [-1, 0, 1]],
    prewittY: [[-1, -1, -1], [0, 0, 0], [1, 1, 1]],
    scharrX: [[-3, 0, 3], [-10, 0, 10], [-3, 0, 3]],
    scharrY: [[-3, -10, -3], [0, 0, 0], [3, 10, 3]],
    laplacian: [[0, 1, 0], [1, -4, 1], [0, 1, 0]],
    laplacian8: [[1, 1, 1], [1, -8, 1], [1, 1, 1]],
    sharpen: [[0, -1, 0], [-1, 5, -1], [0, -1, 0]],
    sharpenStrong: [[-1, -1, -1], [-1, 9, -1], [-1, -1, -1]],
    emboss: [[-2, -1, 0], [-1, 1, 1], [0, 1, 2]],
    edgeDetect: [[-1, -1, -1], [-1, 8, -1], [-1, -1, -1]],
    outline: [[-1, -1, -1], [-1, 8, -1], [-1, -1, -1]],
    ridge: [[0, -1, 0], [-1, 4, -1], [0, -1, 0]],
    gaussian3: gaussianKernel(3, 1),
    gaussian5: gaussianKernel(5, 1.4),
    boxBlur3: boxBlurKernel(3),
    boxBlur5: boxBlurKernel(5),
    motionBlurH: [[0, 0, 0], [1 / 3, 1 / 3, 1 / 3], [0, 0, 0]],
    motionBlurV: [[0, 1 / 3, 0], [0, 1 / 3, 0], [0, 1 / 3, 0]],
    unsharpMask: [[0, -0.25, 0], [-0.25, 2, -0.25], [0, -0.25, 0]]
  };

  function kernelInfo(kernel) {
    var h = kernel.length, w = kernel[0].length;
    var flat = [];
    var sum = 0;
    for (var y = 0; y < h; y++) {
      for (var x = 0; x < w; x++) { flat.push(kernel[y][x]); sum += kernel[y][x]; }
    }
    return {
      height: h, width: w, sum: sum,
      min: minMax(flat).min, max: minMax(flat).max,
      mean: meanArray(flat), std: stdArray(flat)
    };
  }

  function normalizeKernel(kernel) {
    var info = kernelInfo(kernel);
    if (Math.abs(info.sum) < 1e-12) return kernel.map(function (row) { return row.slice(); });
    return kernel.map(function (row) {
      return row.map(function (v) { return v / info.sum; });
    });
  }

  function flipKernel(kernel) {
    return kernel.slice().reverse().map(function (row) {
      return row.slice().reverse();
    });
  }

  function rotateKernel90(kernel) {
    var h = kernel.length, w = kernel[0].length;
    var out = [];
    for (var x = 0; x < w; x++) {
      var row = [];
      for (var y = h - 1; y >= 0; y--) row.push(kernel[y][x]);
      out.push(row);
    }
    return out;
  }

  /*
   * applyKernel(image, kernel, options)
   * image: {w,h,c,data} 或張量；逐通道套用同一核。
   * options: {padding: 'replicate'|'zero'|'reflect', flip: bool,
   *           stride, bias, normalizeOutput: bool}
   * 回傳與輸入同格式的影像物件（張量輸入則回傳張量）。
   */
  function applyKernel(image, kernel, options) {
    options = options || {};
    var wasTensor = !!image.shape;
    var t = toTensor(image);
    var h = t.shape[0], w = t.shape[1], c = t.shape[2];
    var kh = kernel.length, kw = kernel[0].length;
    var stride = options.stride || 1;
    var bias = options.bias || 0;
    var padMode = options.padding || 'replicate';
    var k = options.flip ? flipKernel(kernel) : kernel;
    var cy = Math.floor(kh / 2), cx = Math.floor(kw / 2);
    var outH = Math.floor((h - 1) / stride) + 1;
    var outW = Math.floor((w - 1) / stride) + 1;
    var out = createTensor([outH, outW, c]);

    function sample(y, x, ch) {
      if (y >= 0 && y < h && x >= 0 && x < w) return t.data[((y * w) + x) * c + ch];
      if (padMode === 'zero') return 0;
      var yy = y, xx = x;
      if (padMode === 'reflect') {
        yy = y < 0 ? -y : (y >= h ? 2 * (h - 1) - y : y);
        xx = x < 0 ? -x : (x >= w ? 2 * (w - 1) - x : x);
        yy = clamp(yy, 0, h - 1); xx = clamp(xx, 0, w - 1);
      } else { // replicate
        yy = clamp(y, 0, h - 1); xx = clamp(x, 0, w - 1);
      }
      return t.data[((yy * w) + xx) * c + ch];
    }

    for (var oy = 0; oy < outH; oy++) {
      for (var ox = 0; ox < outW; ox++) {
        var baseY = oy * stride, baseX = ox * stride;
        for (var ch = 0; ch < c; ch++) {
          var acc = bias;
          for (var ky = 0; ky < kh; ky++) {
            for (var kx = 0; kx < kw; kx++) {
              acc += sample(baseY + ky - cy, baseX + kx - cx, ch) * k[ky][kx];
            }
          }
          out.data[((oy * outW) + ox) * c + ch] = acc;
        }
      }
    }
    if (options.normalizeOutput) normalizeTensorInPlace(out);
    return wasTensor ? out : tensorToImage(out);
  }

  // 把張量數值線性映射到 [0, 1]（視覺化用）；常數張量映射為 0.5。
  function normalizeTensorInPlace(t) {
    var mm = minMax(t.data);
    var range = mm.max - mm.min;
    for (var i = 0; i < t.data.length; i++) {
      t.data[i] = range > 1e-12 ? (t.data[i] - mm.min) / range : 0.5;
    }
    return t;
  }

  function normalizedCopy(input) {
    var t = cloneTensor(toTensor(input));
    return normalizeTensorInPlace(t);
  }

  // Sobel 梯度：回傳 {gx, gy, magnitude, direction}（單通道影像）。
  function sobelGradients(image) {
    var gray = toGrayscale(image);
    var gx = applyKernel(gray, KERNELS.sobelX);
    var gy = applyKernel(gray, KERNELS.sobelY);
    var magnitude = { w: gray.w, h: gray.h, c: 1, data: new Float64Array(gray.w * gray.h) };
    var direction = { w: gray.w, h: gray.h, c: 1, data: new Float64Array(gray.w * gray.h) };
    for (var i = 0; i < magnitude.data.length; i++) {
      magnitude.data[i] = Math.hypot(gx.data[i], gy.data[i]);
      direction.data[i] = Math.atan2(gy.data[i], gx.data[i]);
    }
    return { gx: gx, gy: gy, magnitude: magnitude, direction: direction };
  }

  function edgeMap(image, threshold) {
    var grads = sobelGradients(image);
    var mag = grads.magnitude;
    var out = { w: mag.w, h: mag.h, c: 1, data: new Float64Array(mag.data.length) };
    var th = threshold;
    if (th == null) th = meanArray(mag.data) + stdArray(mag.data);
    for (var i = 0; i < mag.data.length; i++) out.data[i] = mag.data[i] >= th ? 1 : 0;
    return out;
  }

  /* ---------- 影像基本操作 ---------- */
  function createImage(w, h, c, fill) {
    var data = new Float64Array(w * h * (c || 1));
    if (fill) data.fill(fill);
    return { w: w, h: h, c: c || 1, data: data };
  }

  function cloneImage(img) {
    return { w: img.w, h: img.h, c: img.c || 1, data: new Float64Array(img.data) };
  }

  function toGrayscale(image) {
    var t = toTensor(image);
    var h = t.shape[0], w = t.shape[1], c = t.shape[2];
    var out = createImage(w, h, 1);
    if (c === 1) {
      out.data.set(t.data);
      return out;
    }
    for (var i = 0; i < h * w; i++) {
      var r = t.data[i * c], g = t.data[i * c + 1], b = t.data[i * c + 2];
      out.data[i] = 0.299 * r + 0.587 * g + 0.114 * b;
    }
    return out;
  }

  function thresholdImage(image, threshold, invert) {
    var gray = toGrayscale(image);
    var th = threshold == null ? 0.5 : threshold;
    var out = createImage(gray.w, gray.h, 1);
    for (var i = 0; i < gray.data.length; i++) {
      var v = gray.data[i] >= th ? 1 : 0;
      out.data[i] = invert ? 1 - v : v;
    }
    return out;
  }

  // Otsu 門檻：最大化類別間變異數，輸入假設已正規化至 [0,1]。
  function otsuThreshold(image) {
    var gray = toGrayscale(image);
    var bins = 256;
    var hist = new Float64Array(bins);
    for (var i = 0; i < gray.data.length; i++) {
      var b = clamp(Math.floor(clamp(gray.data[i], 0, 1) * bins), 0, bins - 1);
      hist[b]++;
    }
    var total = gray.data.length;
    var sumAll = 0;
    for (var j = 0; j < bins; j++) sumAll += j * hist[j];
    var sumB = 0, weightB = 0, bestVar = -1, bestTh = 0;
    for (var t = 0; t < bins; t++) {
      weightB += hist[t];
      if (weightB === 0) continue;
      var weightF = total - weightB;
      if (weightF === 0) break;
      sumB += t * hist[t];
      var meanB = sumB / weightB;
      var meanF = (sumAll - sumB) / weightF;
      var between = weightB * weightF * (meanB - meanF) * (meanB - meanF);
      if (between > bestVar) { bestVar = between; bestTh = t; }
    }
    return bestTh / bins;
  }

  function invertImage(image) {
    var img = cloneImage(toTensor(image).shape ? tensorToImage(toTensor(image)) : image);
    for (var i = 0; i < img.data.length; i++) img.data[i] = 1 - img.data[i];
    return img;
  }

  function cropImage(image, x0, y0, cropW, cropH) {
    var t = toTensor(image);
    var h = t.shape[0], w = t.shape[1], c = t.shape[2];
    var out = createImage(cropW, cropH, c);
    for (var y = 0; y < cropH; y++) {
      for (var x = 0; x < cropW; x++) {
        var iy = y0 + y, ix = x0 + x;
        if (iy < 0 || iy >= h || ix < 0 || ix >= w) continue;
        for (var ch = 0; ch < c; ch++) {
          out.data[((y * cropW) + x) * c + ch] = t.data[((iy * w) + ix) * c + ch];
        }
      }
    }
    return out;
  }

  function padImage(image, pad, fill) {
    var t = toTensor(image);
    var h = t.shape[0], w = t.shape[1], c = t.shape[2];
    var outW = w + pad * 2, outH = h + pad * 2;
    var out = createImage(outW, outH, c, fill || 0);
    for (var y = 0; y < h; y++) {
      for (var x = 0; x < w; x++) {
        for (var ch = 0; ch < c; ch++) {
          out.data[(((y + pad) * outW) + (x + pad)) * c + ch] =
            t.data[((y * w) + x) * c + ch];
        }
      }
    }
    return out;
  }

  // 最近鄰 / 雙線性縮放，interpolation: 'nearest' | 'bilinear'。
  function resizeImage(image, newW, newH, interpolation) {
    var t = toTensor(image);
    var h = t.shape[0], w = t.shape[1], c = t.shape[2];
    var out = createImage(newW, newH, c);
    var bilinear = interpolation === 'bilinear';
    for (var y = 0; y < newH; y++) {
      var srcY = (y + 0.5) * h / newH - 0.5;
      for (var x = 0; x < newW; x++) {
        var srcX = (x + 0.5) * w / newW - 0.5;
        for (var ch = 0; ch < c; ch++) {
          var dst = ((y * newW) + x) * c + ch;
          if (!bilinear) {
            var ny = clamp(Math.round(srcY), 0, h - 1);
            var nx = clamp(Math.round(srcX), 0, w - 1);
            out.data[dst] = t.data[((ny * w) + nx) * c + ch];
          } else {
            var y0 = clamp(Math.floor(srcY), 0, h - 1);
            var x0 = clamp(Math.floor(srcX), 0, w - 1);
            var y1 = Math.min(h - 1, y0 + 1);
            var x1 = Math.min(w - 1, x0 + 1);
            var fy = clamp(srcY - y0, 0, 1);
            var fx = clamp(srcX - x0, 0, 1);
            var v00 = t.data[((y0 * w) + x0) * c + ch];
            var v01 = t.data[((y0 * w) + x1) * c + ch];
            var v10 = t.data[((y1 * w) + x0) * c + ch];
            var v11 = t.data[((y1 * w) + x1) * c + ch];
            out.data[dst] = (v00 * (1 - fx) + v01 * fx) * (1 - fy) +
              (v10 * (1 - fx) + v11 * fx) * fy;
          }
        }
      }
    }
    return out;
  }

  function imageHistogram(image, bins) {
    bins = bins || 16;
    var gray = toGrayscale(image);
    var hist = new Array(bins).fill(0);
    for (var i = 0; i < gray.data.length; i++) {
      var b = clamp(Math.floor(clamp(gray.data[i], 0, 1) * bins), 0, bins - 1);
      hist[b]++;
    }
    return hist;
  }

  function imageStats(image) {
    var t = toTensor(image);
    return tensorStats(t);
  }

  // 把單通道影像轉成 ASCII 預覽（終端機 / 除錯用）。
  function imageToAscii(image, options) {
    options = options || {};
    var gray = toGrayscale(image);
    var ramp = options.ramp || ' .:-=+*#%@';
    var normalized = normalizedCopy(gray);
    var lines = [];
    for (var y = 0; y < gray.h; y++) {
      var line = '';
      for (var x = 0; x < gray.w; x++) {
        var v = normalized.data[y * gray.w + x];
        var idx = clamp(Math.floor(v * ramp.length), 0, ramp.length - 1);
        line += ramp[idx] + (options.doubleWidth ? ramp[idx] : '');
      }
      lines.push(line);
    }
    return lines.join('\n');
  }

  // 特徵圖牆：把 [h,w,c] 張量每個通道正規化後排成網格影像。
  function featureMapGrid(tensor, columns) {
    var t = toTensor(tensor);
    var h = t.shape[0], w = t.shape[1], c = t.shape[2];
    var cols = columns || Math.ceil(Math.sqrt(c));
    var rows = Math.ceil(c / cols);
    var gap = 1;
    var outW = cols * w + (cols + 1) * gap;
    var outH = rows * h + (rows + 1) * gap;
    var out = createImage(outW, outH, 1, 0);
    for (var ch = 0; ch < c; ch++) {
      var channel = normalizedCopy(extractChannel(t, ch));
      var gy = Math.floor(ch / cols), gx = ch % cols;
      var baseY = gap + gy * (h + gap);
      var baseX = gap + gx * (w + gap);
      for (var y = 0; y < h; y++) {
        for (var x = 0; x < w; x++) {
          out.data[((baseY + y) * outW) + (baseX + x)] = channel.data[y * w + x];
        }
      }
    }
    return out;
  }

  // filter 權重牆：把 Conv2D 每個 filter（通道平均）排成網格。
  function filterGrid(convLayer, columns) {
    if (!convLayer || convLayer.type !== 'Conv2D') {
      throw new Error('filterGrid 需要 Conv2D 圖層');
    }
    var maps = [];
    for (var f = 0; f < convLayer.filters; f++) {
      var filter = convLayer.getFilter(f);
      var avg = createTensor([filter.h, filter.w, 1]);
      for (var i = 0; i < filter.h * filter.w; i++) {
        var acc = 0;
        for (var ch = 0; ch < filter.c; ch++) acc += filter.data[i * filter.c + ch];
        avg.data[i] = acc / filter.c;
      }
      maps.push(avg);
    }
    return featureMapGrid(stackChannels(maps), columns);
  }

  /* ================================================================
   * 七、合成資料集：幾何形狀與程序化筆劃數字
   * 皆為教學用合成資料（示意），以種子化 rng 產生、可完全重現。
   * ================================================================ */

  var SHAPE_CLASSES = ['circle', 'square', 'triangle', 'cross', 'line'];
  var SHAPE_CLASS_NAMES_ZH = ['圓形', '方形', '三角形', '十字', '直線'];

  // 點到線段的最短距離（畫筆劃與線條用）。
  function distanceToSegment(px, py, x1, y1, x2, y2) {
    var dx = x2 - x1, dy = y2 - y1;
    var len2 = dx * dx + dy * dy;
    var t = len2 === 0 ? 0 : ((px - x1) * dx + (py - y1) * dy) / len2;
    t = clamp(t, 0, 1);
    var cx = x1 + t * dx, cy = y1 + t * dy;
    return Math.hypot(px - cx, py - cy);
  }

  // 點是否在三角形內（重心座標法）。
  function pointInTriangle(px, py, ax, ay, bx, by, cx, cy) {
    var v0x = cx - ax, v0y = cy - ay;
    var v1x = bx - ax, v1y = by - ay;
    var v2x = px - ax, v2y = py - ay;
    var den = v0x * v1y - v1x * v0y;
    if (Math.abs(den) < 1e-12) return false;
    var u = (v2x * v1y - v1x * v2y) / den;
    var v = (v0x * v2y - v2x * v0y) / den;
    return u >= 0 && v >= 0 && u + v <= 1;
  }

  /*
   * drawShape(classIndex, size, rng, options) -> {w,h,c:1,data}
   * options: {jitter, noise, filled, intensity}
   * 每類形狀帶隨機中心偏移、尺寸與（線條類）方向變化。
   */
  function drawShape(classIndex, size, rng, options) {
    options = options || {};
    size = size || 14;
    var jitter = options.jitter == null ? 2 : options.jitter;
    var noise = options.noise == null ? 0.08 : options.noise;
    var img = createImage(size, size, 1);
    var cx = size / 2 + (rng() * 2 - 1) * jitter;
    var cy = size / 2 + (rng() * 2 - 1) * jitter;
    var radius = size * (0.26 + rng() * 0.12);
    var intensity = options.intensity == null ? 0.75 + rng() * 0.25 : options.intensity;
    var thickness = 1.1 + rng() * 0.9;
    var filled = options.filled != null ? options.filled : rng() < 0.5;
    var lineAngle = [0, Math.PI / 2, Math.PI / 4, -Math.PI / 4][
      Math.floor(rng() * 4)] + (rng() * 2 - 1) * 0.12;
    var gauss = makeGaussian(rng);

    for (var y = 0; y < size; y++) {
      for (var x = 0; x < size; x++) {
        var px = x + 0.5, py = y + 0.5;
        var dx = px - cx, dy = py - cy;
        var inside = false;
        if (classIndex === 0) { // 圓形
          var dist = Math.hypot(dx, dy);
          inside = filled ? dist <= radius
            : Math.abs(dist - radius) <= thickness / 2;
        } else if (classIndex === 1) { // 方形
          var adx = Math.abs(dx), ady = Math.abs(dy);
          var edge = Math.max(adx, ady);
          inside = filled ? edge <= radius
            : Math.abs(edge - radius) <= thickness / 2;
        } else if (classIndex === 2) { // 三角形（尖端朝上）
          var ax = cx, ay = cy - radius * 1.15;
          var bx = cx - radius * 1.1, by = cy + radius * 0.85;
          var cx2 = cx + radius * 1.1, cy2 = cy + radius * 0.85;
          if (filled) {
            inside = pointInTriangle(px, py, ax, ay, bx, by, cx2, cy2);
          } else {
            var dEdge = Math.min(
              distanceToSegment(px, py, ax, ay, bx, by),
              distanceToSegment(px, py, bx, by, cx2, cy2),
              distanceToSegment(px, py, cx2, cy2, ax, ay));
            inside = dEdge <= thickness / 2;
          }
        } else if (classIndex === 3) { // 十字
          var arm = radius * 1.15;
          var halfThick = thickness * 0.9;
          inside = (Math.abs(dx) <= halfThick && Math.abs(dy) <= arm) ||
            (Math.abs(dy) <= halfThick && Math.abs(dx) <= arm);
        } else if (classIndex === 4) { // 直線
          var halfLen = radius * 1.35;
          var lx1 = cx - Math.cos(lineAngle) * halfLen;
          var ly1 = cy - Math.sin(lineAngle) * halfLen;
          var lx2 = cx + Math.cos(lineAngle) * halfLen;
          var ly2 = cy + Math.sin(lineAngle) * halfLen;
          inside = distanceToSegment(px, py, lx1, ly1, lx2, ly2) <= thickness / 2;
        } else {
          throw new Error('未知的形狀類別：' + classIndex);
        }
        var value = inside ? intensity : 0;
        if (noise > 0) value += gauss(0, noise);
        img.data[y * size + x] = clamp(value, 0, 1);
      }
    }
    return img;
  }

  /*
   * makeShapesDataset(options) -> {X, y, classNames, classNamesZh, size}
   * options: {perClass, size, seed, jitter, noise, shuffle}
   */
  function makeShapesDataset(options) {
    options = options || {};
    var perClass = options.perClass || 100;
    var size = options.size || 14;
    var rng = toRng(options.seed);
    var X = [], y = [];
    for (var cls = 0; cls < SHAPE_CLASSES.length; cls++) {
      for (var i = 0; i < perClass; i++) {
        X.push(drawShape(cls, size, rng, options));
        y.push(cls);
      }
    }
    if (options.shuffle !== false) {
      var order = shuffledIndices(X.length, rng);
      X = order.map(function (idx) { return X[idx]; });
      y = order.map(function (idx) { return y[idx]; });
    }
    return {
      X: X, y: y,
      classNames: SHAPE_CLASSES.slice(),
      classNamesZh: SHAPE_CLASS_NAMES_ZH.slice(),
      size: size,
      numClasses: SHAPE_CLASSES.length
    };
  }

  /* ---------- 程序化筆劃數字（14x14） ---------- */
  // 每個數字由正規化座標 [0,1]x[0,1] 的折線筆劃定義，渲染時以
  // 「到筆劃距離」轉成柔邊灰階，模擬手寫筆觸（示意資料）。
  var DIGIT_STROKES = [
    // 0：橢圓以多邊形近似
    [[[0.5, 0.05], [0.78, 0.14], [0.88, 0.38], [0.88, 0.62], [0.78, 0.86],
      [0.5, 0.95], [0.22, 0.86], [0.12, 0.62], [0.12, 0.38], [0.22, 0.14],
      [0.5, 0.05]]],
    // 1
    [[[0.34, 0.22], [0.55, 0.06], [0.55, 0.94]],
     [[0.34, 0.94], [0.74, 0.94]]],
    // 2
    [[[0.2, 0.24], [0.34, 0.08], [0.62, 0.06], [0.8, 0.2], [0.78, 0.4],
      [0.24, 0.9], [0.82, 0.92]]],
    // 3
    [[[0.22, 0.14], [0.55, 0.06], [0.78, 0.18], [0.72, 0.4], [0.48, 0.48],
      [0.74, 0.58], [0.78, 0.8], [0.55, 0.94], [0.2, 0.86]]],
    // 4
    [[[0.62, 0.94], [0.62, 0.06], [0.14, 0.66], [0.88, 0.66]]],
    // 5
    [[[0.78, 0.08], [0.3, 0.08], [0.26, 0.44], [0.55, 0.4], [0.8, 0.54],
      [0.8, 0.8], [0.56, 0.94], [0.2, 0.86]]],
    // 6
    [[[0.74, 0.14], [0.42, 0.2], [0.2, 0.52], [0.18, 0.78], [0.38, 0.94],
      [0.68, 0.92], [0.82, 0.74], [0.72, 0.54], [0.42, 0.5], [0.2, 0.62]]],
    // 7
    [[[0.16, 0.08], [0.84, 0.08], [0.44, 0.94]]],
    // 8
    [[[0.5, 0.06], [0.76, 0.14], [0.78, 0.34], [0.5, 0.48], [0.22, 0.34],
      [0.24, 0.14], [0.5, 0.06]],
     [[0.5, 0.48], [0.8, 0.6], [0.8, 0.84], [0.5, 0.95], [0.2, 0.84],
      [0.2, 0.6], [0.5, 0.48]]],
    // 9
    [[[0.26, 0.86], [0.58, 0.8], [0.8, 0.48], [0.82, 0.22], [0.62, 0.06],
      [0.32, 0.08], [0.18, 0.26], [0.28, 0.46], [0.58, 0.5], [0.8, 0.38]]]
  ];

  /*
   * drawDigit(digit, size, rng, options) -> {w,h,c:1,data}
   * 帶隨機平移、縮放、傾斜（shear）與筆寬變化，模擬手寫差異。
   */
  function drawDigit(digit, size, rng, options) {
    options = options || {};
    size = size || 14;
    if (digit < 0 || digit > 9) throw new Error('digit 必須介於 0 與 9');
    var jitter = options.jitter == null ? 1.2 : options.jitter;
    var noise = options.noise == null ? 0.05 : options.noise;
    var img = createImage(size, size, 1);
    var scale = (options.scale || 0.78) * (0.9 + rng() * 0.2);
    var offsetX = (size - size * scale) / 2 + (rng() * 2 - 1) * jitter;
    var offsetY = (size - size * scale) / 2 + (rng() * 2 - 1) * jitter;
    var shear = (rng() * 2 - 1) * 0.14;
    var strokeWidth = (options.strokeWidth || 1.5) * (0.8 + rng() * 0.5);
    var intensity = 0.8 + rng() * 0.2;
    var gauss = makeGaussian(rng);

    // 把筆劃座標轉到像素空間（含 shear）。
    var strokes = DIGIT_STROKES[digit].map(function (stroke) {
      return stroke.map(function (pt) {
        var x = pt[0] * size * scale + offsetX + shear * (pt[1] - 0.5) * size;
        var y = pt[1] * size * scale + offsetY;
        return [x, y];
      });
    });

    for (var py = 0; py < size; py++) {
      for (var px = 0; px < size; px++) {
        var cxp = px + 0.5, cyp = py + 0.5;
        var minDist = Infinity;
        for (var s = 0; s < strokes.length; s++) {
          var stroke = strokes[s];
          for (var i = 0; i < stroke.length - 1; i++) {
            var d = distanceToSegment(cxp, cyp,
              stroke[i][0], stroke[i][1], stroke[i + 1][0], stroke[i + 1][1]);
            if (d < minDist) minDist = d;
          }
        }
        // 距離轉灰階：筆劃中心最亮，邊緣柔和衰減。
        var half = strokeWidth / 2;
        var value;
        if (minDist <= half) value = intensity;
        else value = intensity * Math.max(0, 1 - (minDist - half) / 1.1);
        if (noise > 0) value += gauss(0, noise);
        img.data[py * size + px] = clamp(value, 0, 1);
      }
    }
    return img;
  }

  /*
   * makeDigitImages(options) -> {X, y, classNames, size, numClasses:10}
   * options: {perClass, size, seed, jitter, noise, shuffle}
   */
  function makeDigitImages(options) {
    options = options || {};
    var perClass = options.perClass || 60;
    var size = options.size || 14;
    var rng = toRng(options.seed);
    var X = [], y = [];
    for (var digit = 0; digit < 10; digit++) {
      for (var i = 0; i < perClass; i++) {
        X.push(drawDigit(digit, size, rng, options));
        y.push(digit);
      }
    }
    if (options.shuffle !== false) {
      var order = shuffledIndices(X.length, rng);
      X = order.map(function (idx) { return X[idx]; });
      y = order.map(function (idx) { return y[idx]; });
    }
    return {
      X: X, y: y,
      classNames: ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9'],
      size: size,
      numClasses: 10
    };
  }

  // 依比例切分資料集（可種子化洗牌），回傳 {trainX, trainY, testX, testY}。
  function trainTestSplit(X, y, options) {
    options = options || {};
    var testRatio = options.testRatio == null ? 0.2 : options.testRatio;
    var rng = toRng(options.seed);
    var order = options.shuffle === false
      ? X.map(function (_, i) { return i; })
      : shuffledIndices(X.length, rng);
    var testCount = Math.round(X.length * testRatio);
    var testIdx = order.slice(0, testCount);
    var trainIdx = order.slice(testCount);
    function pick(indices, source) {
      return indices.map(function (idx) { return source[idx]; });
    }
    return {
      trainX: pick(trainIdx, X), trainY: pick(trainIdx, y),
      testX: pick(testIdx, X), testY: pick(testIdx, y)
    };
  }

  // 資料集標準化：以全體像素平均 / 標準差做 z-score（回傳新影像陣列）。
  function normalizeDataset(X) {
    var total = 0, sum = 0, i, j;
    for (i = 0; i < X.length; i++) {
      var t = toTensor(X[i]);
      for (j = 0; j < t.data.length; j++) { sum += t.data[j]; total++; }
    }
    var mean = total ? sum / total : 0;
    var varSum = 0;
    for (i = 0; i < X.length; i++) {
      var t2 = toTensor(X[i]);
      for (j = 0; j < t2.data.length; j++) {
        var d = t2.data[j] - mean;
        varSum += d * d;
      }
    }
    var std = total ? Math.sqrt(varSum / total) : 1;
    if (std < 1e-8) std = 1;
    var out = X.map(function (img) {
      var t3 = toTensor(img);
      var copy = cloneTensor(t3);
      for (var k = 0; k < copy.data.length; k++) {
        copy.data[k] = (copy.data[k] - mean) / std;
      }
      return tensorToImage(copy);
    });
    return { X: out, mean: mean, std: std };
  }

  function datasetClassCounts(y, numClasses) {
    var counts = new Array(numClasses || 0).fill(0);
    for (var i = 0; i < y.length; i++) {
      var label = typeof y[i] === 'number' ? y[i] : argmax(y[i]);
      while (counts.length <= label) counts.push(0);
      counts[label]++;
    }
    return counts;
  }

  /* ================================================================
   * 八、資料增強（augmentation）
   * 皆回傳新影像，不修改輸入；rng 傳入以求可重現。
   * ================================================================ */

  function shiftImage(image, dx, dy, fill) {
    var t = toTensor(image);
    var h = t.shape[0], w = t.shape[1], c = t.shape[2];
    var out = createImage(w, h, c, fill || 0);
    for (var y = 0; y < h; y++) {
      for (var x = 0; x < w; x++) {
        var sx = x - dx, sy = y - dy;
        if (sx < 0 || sx >= w || sy < 0 || sy >= h) continue;
        for (var ch = 0; ch < c; ch++) {
          out.data[((y * w) + x) * c + ch] = t.data[((sy * w) + sx) * c + ch];
        }
      }
    }
    return out;
  }

  function flipImage(image, horizontal, vertical) {
    var t = toTensor(image);
    var h = t.shape[0], w = t.shape[1], c = t.shape[2];
    var out = createImage(w, h, c);
    for (var y = 0; y < h; y++) {
      for (var x = 0; x < w; x++) {
        var sx = horizontal ? (w - 1 - x) : x;
        var sy = vertical ? (h - 1 - y) : y;
        for (var ch = 0; ch < c; ch++) {
          out.data[((y * w) + x) * c + ch] = t.data[((sy * w) + sx) * c + ch];
        }
      }
    }
    return out;
  }

  // 旋轉（角度為度，正值逆時針）；interpolation: 'nearest'（預設）|'bilinear'。
  function rotateImage(image, angleDeg, interpolation, fill) {
    var t = toTensor(image);
    var h = t.shape[0], w = t.shape[1], c = t.shape[2];
    var out = createImage(w, h, c, fill || 0);
    var rad = -angleDeg * Math.PI / 180; // 反向映射
    var cosA = Math.cos(rad), sinA = Math.sin(rad);
    var cx = (w - 1) / 2, cy = (h - 1) / 2;
    var bilinear = interpolation === 'bilinear';
    for (var y = 0; y < h; y++) {
      for (var x = 0; x < w; x++) {
        var dx = x - cx, dy = y - cy;
        var srcX = cx + dx * cosA - dy * sinA;
        var srcY = cy + dx * sinA + dy * cosA;
        for (var ch = 0; ch < c; ch++) {
          var dst = ((y * w) + x) * c + ch;
          if (!bilinear) {
            var nx = Math.round(srcX), ny = Math.round(srcY);
            if (nx >= 0 && nx < w && ny >= 0 && ny < h) {
              out.data[dst] = t.data[((ny * w) + nx) * c + ch];
            }
          } else {
            if (srcX < -0.5 || srcX > w - 0.5 || srcY < -0.5 || srcY > h - 0.5) continue;
            var x0 = clamp(Math.floor(srcX), 0, w - 1);
            var y0 = clamp(Math.floor(srcY), 0, h - 1);
            var x1 = Math.min(w - 1, x0 + 1);
            var y1 = Math.min(h - 1, y0 + 1);
            var fx = clamp(srcX - x0, 0, 1);
            var fy = clamp(srcY - y0, 0, 1);
            var v00 = t.data[((y0 * w) + x0) * c + ch];
            var v01 = t.data[((y0 * w) + x1) * c + ch];
            var v10 = t.data[((y1 * w) + x0) * c + ch];
            var v11 = t.data[((y1 * w) + x1) * c + ch];
            out.data[dst] = (v00 * (1 - fx) + v01 * fx) * (1 - fy) +
              (v10 * (1 - fx) + v11 * fx) * fy;
          }
        }
      }
    }
    return out;
  }

  // 以中心為基準縮放（factor > 1 放大裁切、< 1 縮小留邊）。
  function scaleImage(image, factor, interpolation) {
    var t = toTensor(image);
    var h = t.shape[0], w = t.shape[1], c = t.shape[2];
    var out = createImage(w, h, c);
    var cx = (w - 1) / 2, cy = (h - 1) / 2;
    var bilinear = interpolation === 'bilinear';
    for (var y = 0; y < h; y++) {
      for (var x = 0; x < w; x++) {
        var srcX = cx + (x - cx) / factor;
        var srcY = cy + (y - cy) / factor;
        for (var ch = 0; ch < c; ch++) {
          var dst = ((y * w) + x) * c + ch;
          if (!bilinear) {
            var nx = Math.round(srcX), ny = Math.round(srcY);
            if (nx >= 0 && nx < w && ny >= 0 && ny < h) {
              out.data[dst] = t.data[((ny * w) + nx) * c + ch];
            }
          } else {
            if (srcX < 0 || srcX > w - 1 || srcY < 0 || srcY > h - 1) continue;
            var x0 = Math.floor(srcX), y0 = Math.floor(srcY);
            var x1 = Math.min(w - 1, x0 + 1), y1 = Math.min(h - 1, y0 + 1);
            var fx = srcX - x0, fy = srcY - y0;
            var v00 = t.data[((y0 * w) + x0) * c + ch];
            var v01 = t.data[((y0 * w) + x1) * c + ch];
            var v10 = t.data[((y1 * w) + x0) * c + ch];
            var v11 = t.data[((y1 * w) + x1) * c + ch];
            out.data[dst] = (v00 * (1 - fx) + v01 * fx) * (1 - fy) +
              (v10 * (1 - fx) + v11 * fx) * fy;
          }
        }
      }
    }
    return out;
  }

  function addNoise(image, rng, options) {
    options = options || {};
    var t = toTensor(image);
    var out = tensorToImage(cloneTensor(t));
    var gauss = makeGaussian(rng);
    var std = options.std == null ? 0.1 : options.std;
    var saltPepper = options.saltPepper || 0;
    for (var i = 0; i < out.data.length; i++) {
      var v = out.data[i] + gauss(0, std);
      if (saltPepper > 0 && rng() < saltPepper) v = rng() < 0.5 ? 0 : 1;
      out.data[i] = clamp(v, 0, 1);
    }
    return out;
  }

  function adjustBrightnessContrast(image, brightness, contrast, gamma) {
    var t = toTensor(image);
    var out = tensorToImage(cloneTensor(t));
    var b = brightness || 0;
    var cst = contrast == null ? 1 : contrast;
    var g = gamma || 1;
    for (var i = 0; i < out.data.length; i++) {
      var v = (out.data[i] - 0.5) * cst + 0.5 + b;
      v = clamp(v, 0, 1);
      if (g !== 1) v = Math.pow(v, g);
      out.data[i] = v;
    }
    return out;
  }

  // Cutout：隨機遮住一塊矩形區域，強迫模型不依賴單一局部特徵。
  function cutoutImage(image, rng, size, fill) {
    var t = toTensor(image);
    var h = t.shape[0], w = t.shape[1], c = t.shape[2];
    var out = tensorToImage(cloneTensor(t));
    var cut = size || Math.max(2, Math.round(w / 4));
    var x0 = Math.floor(rng() * w) - Math.floor(cut / 2);
    var y0 = Math.floor(rng() * h) - Math.floor(cut / 2);
    for (var y = y0; y < y0 + cut; y++) {
      for (var x = x0; x < x0 + cut; x++) {
        if (x < 0 || x >= w || y < 0 || y >= h) continue;
        for (var ch = 0; ch < c; ch++) {
          out.data[((y * w) + x) * c + ch] = fill || 0;
        }
      }
    }
    return out;
  }

  // 彈性變形（簡化版）：以正弦位移場扭曲影像，模擬手寫抖動。
  function elasticDistort(image, rng, strength) {
    var t = toTensor(image);
    var h = t.shape[0], w = t.shape[1], c = t.shape[2];
    var out = createImage(w, h, c);
    var amp = strength == null ? 1.2 : strength;
    var phaseX = rng() * Math.PI * 2;
    var phaseY = rng() * Math.PI * 2;
    var freqX = 0.25 + rng() * 0.3;
    var freqY = 0.25 + rng() * 0.3;
    for (var y = 0; y < h; y++) {
      for (var x = 0; x < w; x++) {
        var srcX = x + amp * Math.sin(freqY * y + phaseX);
        var srcY = y + amp * Math.cos(freqX * x + phaseY);
        var nx = clamp(Math.round(srcX), 0, w - 1);
        var ny = clamp(Math.round(srcY), 0, h - 1);
        for (var ch = 0; ch < c; ch++) {
          out.data[((y * w) + x) * c + ch] = t.data[((ny * w) + nx) * c + ch];
        }
      }
    }
    return out;
  }

  /*
   * augment(image, rng, options)：隨機組合多種增強。
   * options: {maxShift, flipProbability, maxRotateDeg, scaleRange:[lo,hi],
   *           noiseStd, cutoutProbability, brightnessRange, elastic}
   */
  function augment(image, rng, options) {
    options = options || {};
    rng = toRng(rng);
    var out = tensorToImage(cloneTensor(toTensor(image)));
    var maxShift = options.maxShift == null ? 2 : options.maxShift;
    if (maxShift > 0) {
      var dx = Math.round((rng() * 2 - 1) * maxShift);
      var dy = Math.round((rng() * 2 - 1) * maxShift);
      out = shiftImage(out, dx, dy);
    }
    var flipP = options.flipProbability || 0;
    if (flipP > 0 && rng() < flipP) out = flipImage(out, true, false);
    if (options.flipVerticalProbability && rng() < options.flipVerticalProbability) {
      out = flipImage(out, false, true);
    }
    var maxRotate = options.maxRotateDeg == null ? 10 : options.maxRotateDeg;
    if (maxRotate > 0) {
      out = rotateImage(out, (rng() * 2 - 1) * maxRotate, 'nearest');
    }
    if (options.scaleRange) {
      var lo = options.scaleRange[0], hi = options.scaleRange[1];
      out = scaleImage(out, lo + rng() * (hi - lo), 'nearest');
    }
    if (options.elastic) out = elasticDistort(out, rng, options.elastic);
    if (options.brightnessRange) {
      var br = options.brightnessRange;
      out = adjustBrightnessContrast(out, (rng() * 2 - 1) * br,
        1 + (rng() * 2 - 1) * 0.2);
    }
    var noiseStd = options.noiseStd == null ? 0.05 : options.noiseStd;
    if (noiseStd > 0) out = addNoise(out, rng, { std: noiseStd });
    if (options.cutoutProbability && rng() < options.cutoutProbability) {
      out = cutoutImage(out, rng, options.cutoutSize);
    }
    return out;
  }

  // 對整個資料集產生增強副本（每張原圖產生 copies 張）。
  function augmentDataset(X, y, options) {
    options = options || {};
    var rng = toRng(options.seed);
    var copies = options.copies || 1;
    var outX = [], outY = [];
    for (var i = 0; i < X.length; i++) {
      if (options.includeOriginal !== false) {
        outX.push(X[i]); outY.push(y[i]);
      }
      for (var k = 0; k < copies; k++) {
        outX.push(augment(X[i], rng, options));
        outY.push(y[i]);
      }
    }
    return { X: outX, y: outY };
  }

  /* ================================================================
   * 九、評估指標
   * ================================================================ */

  function confusionMatrix(yTrue, yPred, numClasses) {
    var n = numClasses || 0;
    var i, label;
    for (i = 0; i < yTrue.length; i++) {
      label = typeof yTrue[i] === 'number' ? yTrue[i] : argmax(yTrue[i]);
      if (label + 1 > n) n = label + 1;
      if (yPred[i] + 1 > n) n = yPred[i] + 1;
    }
    var matrix = [];
    for (i = 0; i < n; i++) matrix.push(new Array(n).fill(0));
    for (i = 0; i < yTrue.length; i++) {
      label = typeof yTrue[i] === 'number' ? yTrue[i] : argmax(yTrue[i]);
      matrix[label][yPred[i]]++;
    }
    return matrix;
  }

  function classificationReport(yTrue, yPred, classNames) {
    var matrix = confusionMatrix(yTrue, yPred,
      classNames ? classNames.length : undefined);
    var n = matrix.length;
    var perClass = [];
    var totalCorrect = 0, total = yTrue.length;
    var macroPrecision = 0, macroRecall = 0, macroF1 = 0;
    for (var c = 0; c < n; c++) {
      var tp = matrix[c][c];
      var fp = 0, fn = 0, support = 0;
      for (var i = 0; i < n; i++) {
        if (i !== c) { fp += matrix[i][c]; fn += matrix[c][i]; }
        support += matrix[c][i];
      }
      var precision = tp + fp > 0 ? tp / (tp + fp) : 0;
      var recall = tp + fn > 0 ? tp / (tp + fn) : 0;
      var f1 = precision + recall > 0
        ? 2 * precision * recall / (precision + recall) : 0;
      totalCorrect += tp;
      macroPrecision += precision; macroRecall += recall; macroF1 += f1;
      perClass.push({
        classIndex: c,
        name: classNames ? classNames[c] : String(c),
        precision: precision, recall: recall, f1: f1, support: support
      });
    }
    return {
      accuracy: total ? totalCorrect / total : 0,
      confusionMatrix: matrix,
      perClass: perClass,
      macroPrecision: n ? macroPrecision / n : 0,
      macroRecall: n ? macroRecall / n : 0,
      macroF1: n ? macroF1 / n : 0
    };
  }

  function topKAccuracy(model, X, y, k) {
    var correct = 0;
    for (var i = 0; i < X.length; i++) {
      var label = typeof y[i] === 'number' ? y[i] : argmax(y[i]);
      var top = topKIndices(model.predictOne(X[i]), k || 3);
      if (top.indexOf(label) >= 0) correct++;
    }
    return X.length ? correct / X.length : 0;
  }

  /* ================================================================
   * 十、特徵圖萃取與可解釋性（示意）
   * ================================================================ */

  /*
   * activations(model, image) -> [{index, type, name, output}]
   * output 為該層輸出張量；第一筆為輸入本身（index = -1）。
   */
  function activations(model, image) {
    var result = model.forward(image, false, true);
    var out = [{
      index: -1, type: 'Input', name: 'input', output: result.activations[0]
    }];
    for (var i = 0; i < model.layers.length; i++) {
      out.push({
        index: i,
        type: model.layers[i].type,
        name: model.layers[i].name,
        output: result.activations[i + 1]
      });
    }
    return out;
  }

  // 只取卷積 / 池化層的特徵圖（視覺化最常用）。
  function featureMaps(model, image) {
    return activations(model, image).filter(function (entry) {
      return entry.output.shape.length === 3 && entry.index >= 0;
    });
  }

  // 每層啟動統計：平均、標準差、稀疏度（ReLU 後多少神經元為 0）。
  function activationStats(model, image) {
    return activations(model, image).map(function (entry) {
      var stats = tensorStats(entry.output);
      stats.index = entry.index;
      stats.type = entry.type;
      stats.name = entry.name;
      return stats;
    });
  }

  /*
   * saliencyMap(model, image, classIdx)（示意）
   * 以輸入梯度絕對值衡量每個像素對指定類別分數的影響：
   * 前向後在 logits 放 one-hot 梯度，反向傳播至輸入，
   * 通道間取最大值並正規化至 [0,1]。回傳與輸入同高寬的單通道影像。
   */
  function saliencyMap(model, image, classIdx) {
    var inputTensor = toTensor(image, model.inputShape);
    var logitsTensor = model.forward(inputTensor, false);
    var target = classIdx == null ? argmax(logitsTensor.data) : classIdx;
    var gradData = new Float64Array(logitsTensor.data.length);
    gradData[target] = 1;
    model.zeroGradients();
    var gradIn = model.backward(createTensor(logitsTensor.shape, gradData));
    var h = inputTensor.shape[0], w = inputTensor.shape[1], c = inputTensor.shape[2];
    var out = createImage(w, h, 1);
    for (var i = 0; i < h * w; i++) {
      var best = 0;
      for (var ch = 0; ch < c; ch++) {
        var v = Math.abs(gradIn.data[i * c + ch]);
        if (v > best) best = v;
      }
      out.data[i] = best;
    }
    var normalized = normalizedCopy(out);
    return tensorToImage(normalized);
  }

  // SmoothGrad（示意）：對加噪輸入多次取顯著圖平均，降低梯度雜訊。
  function smoothGradSaliency(model, image, classIdx, options) {
    options = options || {};
    var samples = options.samples || 12;
    var noiseStd = options.noiseStd || 0.1;
    var rng = toRng(options.seed);
    var base = toTensor(image, model.inputShape);
    var h = base.shape[0], w = base.shape[1];
    var acc = new Float64Array(h * w);
    for (var s = 0; s < samples; s++) {
      var noisy = tensorToImage(cloneTensor(base));
      noisy = addNoise(noisy, rng, { std: noiseStd });
      var map = saliencyMap(model, noisy, classIdx);
      for (var i = 0; i < acc.length; i++) acc[i] += map.data[i] / samples;
    }
    var out = createImage(w, h, 1);
    out.data.set(acc);
    return tensorToImage(normalizedCopy(out));
  }

  /*
   * gradCAM(model, image, classIdx)（示意）
   * 經典 Grad-CAM：取最後一個卷積層的特徵圖，以「類別分數對特徵圖
   * 梯度的全域平均」為通道權重，加權求和後 ReLU 並放大至輸入尺寸。
   */
  function gradCAM(model, image, classIdx) {
    var inputTensor = toTensor(image, model.inputShape);
    var result = model.forward(inputTensor, false, true);
    var logits = result.output;
    var target = classIdx == null ? argmax(logits.data) : classIdx;
    var lastConvIndex = -1;
    for (var i = model.layers.length - 1; i >= 0; i--) {
      if (model.layers[i].type === 'Conv2D' ||
          model.layers[i].type === 'DepthwiseConv2D') {
        lastConvIndex = i;
        break;
      }
    }
    if (lastConvIndex < 0) throw new Error('gradCAM 需要至少一個卷積層');
    var convOutput = result.activations[lastConvIndex + 1];
    var gradWrtConv = null;
    var gradData = new Float64Array(logits.data.length);
    gradData[target] = 1;
    model.zeroGradients();
    model.backward(createTensor(logits.shape, gradData), function (layerIndex, grad) {
      if (layerIndex === lastConvIndex) {
        gradWrtConv = cloneTensor(grad);
      }
    });
    var fh = convOutput.shape[0], fw = convOutput.shape[1], fc = convOutput.shape[2];
    var weights = new Float64Array(fc);
    for (var ch = 0; ch < fc; ch++) {
      var acc = 0;
      for (var p = 0; p < fh * fw; p++) acc += gradWrtConv.data[p * fc + ch];
      weights[ch] = acc / (fh * fw);
    }
    var cam = createImage(fw, fh, 1);
    for (var px = 0; px < fh * fw; px++) {
      var sum = 0;
      for (var ch2 = 0; ch2 < fc; ch2++) {
        sum += weights[ch2] * convOutput.data[px * fc + ch2];
      }
      cam.data[px] = Math.max(0, sum);
    }
    var upsampled = resizeImage(cam, inputTensor.shape[1], inputTensor.shape[0],
      'bilinear');
    return tensorToImage(normalizedCopy(upsampled));
  }

  // 把熱力圖疊到原圖上（紅色高亮），回傳 RGB 影像供 UI 顯示。
  function overlayHeatmap(image, heatmap, alpha) {
    var gray = toGrayscale(image);
    var heat = resizeImage(toGrayscale(heatmap), gray.w, gray.h, 'bilinear');
    var a = alpha == null ? 0.55 : alpha;
    var out = createImage(gray.w, gray.h, 3);
    for (var i = 0; i < gray.data.length; i++) {
      var base = clamp(gray.data[i], 0, 1);
      var hv = clamp(heat.data[i], 0, 1);
      out.data[i * 3] = clamp(base * (1 - a) + hv * a, 0, 1);
      out.data[i * 3 + 1] = clamp(base * (1 - a) + hv * (1 - hv) * a, 0, 1);
      out.data[i * 3 + 2] = clamp(base * (1 - a) + (1 - hv) * a * 0.4, 0, 1);
    }
    return out;
  }

  /* ================================================================
   * 十一、預設架構與訓練輔助
   * ================================================================ */

  /*
   * buildShapeClassifier(options)：形狀分類預設 CNN。
   * options: {size, numClasses, seed, filters1, filters2, denseUnits,
   *           dropoutRate, useGlobalPool}
   * 架構：Conv -> Pool -> Conv -> Pool -> Flatten -> Dense -> Dense。
   */
  function buildShapeClassifier(options) {
    options = options || {};
    var size = options.size || 14;
    var numClasses = options.numClasses || SHAPE_CLASSES.length;
    var model = Sequential({ seed: options.seed });
    model.add(Conv2D({
      filters: options.filters1 || 8, kernelSize: 3, padding: 'same',
      activation: 'relu', inputShape: [size, size, 1], name: 'conv1'
    }));
    model.add(MaxPool2D({ poolSize: 2, name: 'pool1' }));
    model.add(Conv2D({
      filters: options.filters2 || 16, kernelSize: 3, padding: 'same',
      activation: 'relu', name: 'conv2'
    }));
    model.add(MaxPool2D({ poolSize: 2, name: 'pool2' }));
    if (options.useGlobalPool) {
      model.add(GlobalAvgPool());
    } else {
      model.add(Flatten({ name: 'flatten' }));
    }
    model.add(Dense({
      units: options.denseUnits || 32, activation: 'relu', name: 'dense1'
    }));
    if (options.dropoutRate) {
      model.add(Dropout({ rate: options.dropoutRate, seed: options.seed }));
    }
    model.add(Dense({ units: numClasses, name: 'logits' }));
    return model;
  }

  // 數字辨識預設 CNN（14x14 單通道 -> 10 類）。
  function buildDigitCNN(options) {
    options = options || {};
    var size = options.size || 14;
    var model = Sequential({ seed: options.seed });
    model.add(Conv2D({
      filters: options.filters1 || 12, kernelSize: 3, padding: 'same',
      activation: 'relu', inputShape: [size, size, 1], name: 'conv1'
    }));
    model.add(MaxPool2D({ poolSize: 2, name: 'pool1' }));
    model.add(Conv2D({
      filters: options.filters2 || 24, kernelSize: 3, padding: 'same',
      activation: 'relu', name: 'conv2'
    }));
    model.add(MaxPool2D({ poolSize: 2, name: 'pool2' }));
    model.add(Flatten({ name: 'flatten' }));
    model.add(Dense({
      units: options.denseUnits || 48, activation: 'relu', name: 'dense1'
    }));
    if (options.dropoutRate) {
      model.add(Dropout({ rate: options.dropoutRate, seed: options.seed }));
    }
    model.add(Dense({ units: 10, name: 'logits' }));
    return model;
  }

  // 通用小型影像分類器（任意尺寸 / 通道 / 類別數）。
  function buildImageClassifier(options) {
    options = options || {};
    var inputShape = options.inputShape || [14, 14, 1];
    var numClasses = options.numClasses || 10;
    var blocks = options.blocks || 2;
    var baseFilters = options.baseFilters || 8;
    var model = Sequential({ seed: options.seed });
    var shape = inputShape.slice();
    for (var b = 0; b < blocks; b++) {
      var filters = baseFilters * Math.pow(2, b);
      var convOpts = {
        filters: filters, kernelSize: 3, padding: 'same',
        activation: 'relu', name: 'conv' + (b + 1)
      };
      if (b === 0) convOpts.inputShape = shape;
      model.add(Conv2D(convOpts));
      if (options.doubleConv) {
        model.add(Conv2D({
          filters: filters, kernelSize: 3, padding: 'same',
          activation: 'relu', name: 'conv' + (b + 1) + 'b'
        }));
      }
      model.add(MaxPool2D({ poolSize: 2, name: 'pool' + (b + 1) }));
      if (options.dropoutRate) {
        model.add(Dropout({ rate: options.dropoutRate / 2, seed: options.seed }));
      }
    }
    if (options.useGlobalPool) model.add(GlobalAvgPool());
    else model.add(Flatten({ name: 'flatten' }));
    model.add(Dense({
      units: options.denseUnits || 64, activation: 'relu', name: 'dense1'
    }));
    if (options.dropoutRate) {
      model.add(Dropout({ rate: options.dropoutRate, seed: options.seed }));
    }
    model.add(Dense({ units: numClasses, name: 'logits' }));
    return model;
  }

  /*
   * trainShapeClassifier(options)
   * 一鍵流程：產生形狀資料 -> 切分 -> 建模 -> 訓練 -> 評估。
   * options: {perClass, testPerClass, size, seed, epochs, batchSize, lr,
   *           optimizer, augment, onEpoch, modelOptions}
   * 回傳 {model, history, trainAccuracy, testAccuracy, testLoss,
   *        report, classNames, classNamesZh, dataset sizes...}
   */
  function trainShapeClassifier(options) {
    options = options || {};
    var seed = options.seed == null ? 42 : options.seed;
    var size = options.size || 14;
    var trainData = makeShapesDataset({
      perClass: options.perClass || 80, size: size, seed: seed,
      jitter: options.jitter, noise: options.noise
    });
    var testData = makeShapesDataset({
      perClass: options.testPerClass || 30, size: size, seed: seed + 1000,
      jitter: options.jitter, noise: options.noise
    });
    var model = buildShapeClassifier(Object.assign(
      { size: size, seed: seed }, options.modelOptions || {}));
    model.compile({
      optimizer: options.optimizer || 'adam',
      lr: options.lr || 0.003,
      l2: options.l2 || 0,
      labelSmoothing: options.labelSmoothing || 0
    });
    var fitOpts = {
      epochs: options.epochs || 10,
      batchSize: options.batchSize || 32,
      seed: seed,
      validationData: { X: testData.X, y: testData.y },
      onEpoch: options.onEpoch,
      lrSchedule: options.lrSchedule,
      clipNorm: options.clipNorm
    };
    if (options.augment) {
      fitOpts.augment = function (img, rng) {
        return augment(img, rng, {
          maxShift: 1, maxRotateDeg: 6, noiseStd: 0.04
        });
      };
    }
    var history = model.fit(trainData.X, trainData.y, fitOpts);
    var trainEval = model.evaluate(trainData.X, trainData.y);
    var testEval = model.evaluate(testData.X, testData.y);
    var predictions = model.predictClasses(testData.X);
    var report = classificationReport(testData.y, predictions,
      trainData.classNamesZh);
    return {
      model: model,
      history: history,
      trainAccuracy: trainEval.accuracy,
      trainLoss: trainEval.loss,
      testAccuracy: testEval.accuracy,
      testLoss: testEval.loss,
      accuracy: testEval.accuracy,
      report: report,
      classNames: trainData.classNames,
      classNamesZh: trainData.classNamesZh,
      trainSize: trainData.X.length,
      testSize: testData.X.length
    };
  }

  /*
   * trainDigitCNN(options)：程序化數字的一鍵訓練流程。
   * options 與 trainShapeClassifier 類似，預設規模較小以利即時示範。
   */
  function trainDigitCNN(options) {
    options = options || {};
    var seed = options.seed == null ? 7 : options.seed;
    var size = options.size || 14;
    var trainData = makeDigitImages({
      perClass: options.perClass || 40, size: size, seed: seed
    });
    var testData = makeDigitImages({
      perClass: options.testPerClass || 20, size: size, seed: seed + 5000
    });
    var model = buildDigitCNN(Object.assign(
      { size: size, seed: seed }, options.modelOptions || {}));
    model.compile({
      optimizer: options.optimizer || 'adam',
      lr: options.lr || 0.003,
      l2: options.l2 || 0,
      labelSmoothing: options.labelSmoothing || 0
    });
    var fitOpts = {
      epochs: options.epochs || 8,
      batchSize: options.batchSize || 32,
      seed: seed,
      validationData: { X: testData.X, y: testData.y },
      onEpoch: options.onEpoch,
      lrSchedule: options.lrSchedule
    };
    if (options.augment) {
      fitOpts.augment = function (img, rng) {
        return augment(img, rng, {
          maxShift: 1, maxRotateDeg: 8, noiseStd: 0.03,
          scaleRange: [0.9, 1.1]
        });
      };
    }
    var history = model.fit(trainData.X, trainData.y, fitOpts);
    var trainEval = model.evaluate(trainData.X, trainData.y);
    var testEval = model.evaluate(testData.X, testData.y);
    var predictions = model.predictClasses(testData.X);
    var report = classificationReport(testData.y, predictions,
      trainData.classNames);
    return {
      model: model,
      history: history,
      trainAccuracy: trainEval.accuracy,
      trainLoss: trainEval.loss,
      testAccuracy: testEval.accuracy,
      testLoss: testEval.loss,
      accuracy: testEval.accuracy,
      report: report,
      classNames: trainData.classNames,
      trainSize: trainData.X.length,
      testSize: testData.X.length
    };
  }

  /* ================================================================
   * 十二、匯出
   * ================================================================ */

  KOS.ai.CNN = {
    // 隨機與數學
    mulberry32: mulberry32,
    toRng: toRng,
    makeGaussian: makeGaussian,
    clamp: clamp,
    argmax: argmax,
    argmin: argmin,
    topKIndices: topKIndices,
    softmax: softmax,
    logSoftmax: logSoftmax,
    softmaxCrossEntropy: softmaxCrossEntropy,
    crossEntropy: crossEntropy,
    meanSquaredError: meanSquaredError,
    oneHot: oneHot,
    ACTIVATIONS: ACTIVATIONS,
    // 張量
    createTensor: createTensor,
    zerosTensor: zerosTensor,
    onesTensor: onesTensor,
    randomTensor: randomTensor,
    cloneTensor: cloneTensor,
    reshapeTensor: reshapeTensor,
    imageToTensor: imageToTensor,
    tensorToImage: tensorToImage,
    toTensor: toTensor,
    tensorMap: tensorMap,
    tensorAdd: tensorAdd,
    tensorScale: tensorScale,
    tensorStats: tensorStats,
    shapeSize: shapeSize,
    shapesEqual: shapesEqual,
    formatShape: formatShape,
    matmul: matmul,
    transposeMatrix: transposeMatrix,
    convOutputGeometry: convOutputGeometry,
    im2col: im2col,
    col2im: col2im,
    extractChannel: extractChannel,
    splitChannels: splitChannels,
    stackChannels: stackChannels,
    // 圖層
    Conv2D: Conv2D,
    DepthwiseConv2D: DepthwiseConv2D,
    MaxPool2D: MaxPool2D,
    AvgPool2D: AvgPool2D,
    GlobalAvgPool: GlobalAvgPool,
    GlobalMaxPool: GlobalMaxPool,
    Flatten: Flatten,
    Reshape: Reshape,
    Dense: Dense,
    ReLU: ReLU,
    LeakyReLU: LeakyReLU,
    ELU: ELU,
    Sigmoid: Sigmoid,
    Tanh: Tanh,
    GELU: GELU,
    Softmax: Softmax,
    ActivationLayer: ActivationLayer,
    Dropout: Dropout,
    ZeroPadding2D: ZeroPadding2D,
    UpSampling2D: UpSampling2D,
    createLayer: createLayer,
    // 最佳化器與排程
    SGD: SGD,
    Adam: Adam,
    RMSprop: RMSprop,
    AdaGrad: AdaGrad,
    createOptimizer: createOptimizer,
    lrSchedule: lrSchedule,
    clipGradientsByNorm: clipGradientsByNorm,
    clipGradientsByValue: clipGradientsByValue,
    // 模型
    Sequential: Sequential,
    deserializeModel: deserializeModel,
    checkLayerGradients: checkLayerGradients,
    buildShapeClassifier: buildShapeClassifier,
    buildDigitCNN: buildDigitCNN,
    buildImageClassifier: buildImageClassifier,
    trainShapeClassifier: trainShapeClassifier,
    trainDigitCNN: trainDigitCNN,
    // 卷積核與影像
    KERNELS: KERNELS,
    gaussianKernel: gaussianKernel,
    gaussianKernel1D: gaussianKernel1D,
    boxBlurKernel: boxBlurKernel,
    laplacianOfGaussianKernel: laplacianOfGaussianKernel,
    gaborKernel: gaborKernel,
    kernelInfo: kernelInfo,
    normalizeKernel: normalizeKernel,
    flipKernel: flipKernel,
    rotateKernel90: rotateKernel90,
    applyKernel: applyKernel,
    sobelGradients: sobelGradients,
    edgeMap: edgeMap,
    createImage: createImage,
    cloneImage: cloneImage,
    toGrayscale: toGrayscale,
    thresholdImage: thresholdImage,
    otsuThreshold: otsuThreshold,
    invertImage: invertImage,
    cropImage: cropImage,
    padImage: padImage,
    resizeImage: resizeImage,
    imageHistogram: imageHistogram,
    imageStats: imageStats,
    imageToAscii: imageToAscii,
    normalizedCopy: normalizedCopy,
    featureMapGrid: featureMapGrid,
    filterGrid: filterGrid,
    // 資料集
    SHAPE_CLASSES: SHAPE_CLASSES,
    SHAPE_CLASS_NAMES_ZH: SHAPE_CLASS_NAMES_ZH,
    drawShape: drawShape,
    makeShapesDataset: makeShapesDataset,
    DIGIT_STROKES: DIGIT_STROKES,
    drawDigit: drawDigit,
    makeDigitImages: makeDigitImages,
    trainTestSplit: trainTestSplit,
    normalizeDataset: normalizeDataset,
    datasetClassCounts: datasetClassCounts,
    distanceToSegment: distanceToSegment,
    pointInTriangle: pointInTriangle,
    // 增強
    shiftImage: shiftImage,
    flipImage: flipImage,
    rotateImage: rotateImage,
    scaleImage: scaleImage,
    addNoise: addNoise,
    adjustBrightnessContrast: adjustBrightnessContrast,
    cutoutImage: cutoutImage,
    elasticDistort: elasticDistort,
    augment: augment,
    augmentDataset: augmentDataset,
    // 指標與可解釋性
    confusionMatrix: confusionMatrix,
    classificationReport: classificationReport,
    topKAccuracy: topKAccuracy,
    activations: activations,
    featureMaps: featureMaps,
    activationStats: activationStats,
    saliencyMap: saliencyMap,
    smoothGradSaliency: smoothGradSaliency,
    gradCAM: gradCAM,
    overlayHeatmap: overlayHeatmap
  };
})();
