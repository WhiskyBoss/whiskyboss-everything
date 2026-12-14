/*
 * WhiskyBoss Everything — AI 實驗室：循環神經網路（RNN / GRU / LSTM）
 * ---------------------------------------------------------------
 * 本檔案為純邏輯核心，不碰 DOM，可在瀏覽器與 Node vm 中直接載入。
 * 內容包含：
 *   1. Vanilla RNN、GRU、LSTM 三種 cell 的 forward / BPTT backward
 *   2. CharRNN（字元級）與 WordRNN（詞級）語言模型，Adam 訓練
 *   3. 貪婪 / 溫度 / top-k / nucleus(top-p) 四種取樣策略
 *   4. 內建語料：唐詩風格短句、英文諺語、威士忌主題句、程式碼片段
 *   5. Seq2Seq-lite：copy / reverse / sort 任務訓練器
 *   6. 時間序列預測（RNN 迴歸）與異常分數
 *   7. Attention-lite：單頭 scaled dot-product attention（含反向傳播）
 *   8. 模型序列化 / 反序列化、perplexity 評估、梯度檢查工具
 * 所有隨機性都來自可種子化的 RNG，方便重現實驗結果。
 * 威士忌相關語料僅供文字生成示意；未滿十八歲禁止飲酒。
 */
var KOS = globalThis.KOS || (globalThis.KOS = {});
(function () {
  'use strict';
  KOS.ai = KOS.ai || {};

  /* ============================================================
   * 一、種子化隨機數產生器（mulberry32）與常態分布
   * ============================================================ */

  // 建立一個可重現的 RNG 物件；state 可讀寫，方便序列化續訓。
  function createRng(seed) {
    var state = (seed == null ? 123456789 : seed) >>> 0;
    if (state === 0) state = 0x9e3779b9;
    var spare = null; // Box-Muller 產生的第二個常態值先存起來
    var rng = {
      getState: function () { return state >>> 0; },
      setState: function (s) { state = (s >>> 0) || 0x9e3779b9; spare = null; },
      // 回傳 [0, 1) 的均勻亂數
      next: function () {
        state = (state + 0x6d2b79f5) >>> 0;
        var t = state;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
      },
      // [min, max) 區間的浮點亂數
      range: function (min, max) { return min + rng.next() * (max - min); },
      // [min, max] 區間的整數亂數（含兩端）
      int: function (min, max) {
        return min + Math.floor(rng.next() * (max - min + 1));
      },
      // 從陣列隨機挑一個元素
      pick: function (arr) { return arr[Math.floor(rng.next() * arr.length)]; },
      // 標準常態分布 N(0,1)，Box-Muller 轉換
      gaussian: function () {
        if (spare !== null) { var v = spare; spare = null; return v; }
        var u = 0, w = 0;
        do { u = rng.next() * 2 - 1; w = rng.next() * 2 - 1; }
        while (u * u + w * w >= 1 || (u === 0 && w === 0));
        var mul = Math.sqrt(-2 * Math.log(u * u + w * w) / (u * u + w * w));
        spare = w * mul;
        return u * mul;
      },
      // Fisher-Yates 洗牌（原地），回傳同一陣列
      shuffle: function (arr) {
        for (var i = arr.length - 1; i > 0; i--) {
          var j = Math.floor(rng.next() * (i + 1));
          var tmp = arr[i]; arr[i] = arr[j]; arr[j] = tmp;
        }
        return arr;
      },
      // 依權重陣列抽一個索引（權重不必正規化）
      weightedIndex: function (weights) {
        var total = 0, i;
        for (i = 0; i < weights.length; i++) total += Math.max(0, weights[i]);
        if (total <= 0) return Math.floor(rng.next() * weights.length);
        var r = rng.next() * total;
        for (i = 0; i < weights.length; i++) {
          r -= Math.max(0, weights[i]);
          if (r <= 0) return i;
        }
        return weights.length - 1;
      }
    };
    return rng;
  }

  /* ============================================================
   * 二、向量 / 矩陣基本運算（皆使用一般 JS 陣列）
   * ============================================================ */

  function zeros(n) {
    var a = new Array(n);
    for (var i = 0; i < n; i++) a[i] = 0;
    return a;
  }

  function ones(n) {
    var a = new Array(n);
    for (var i = 0; i < n; i++) a[i] = 1;
    return a;
  }

  function fillVec(n, value) {
    var a = new Array(n);
    for (var i = 0; i < n; i++) a[i] = value;
    return a;
  }

  function cloneVec(a) { return a.slice(); }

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

  function vecMul(a, b) { // element-wise
    var out = new Array(a.length);
    for (var i = 0; i < a.length; i++) out[i] = a[i] * b[i];
    return out;
  }

  function vecAddInPlace(a, b, scale) {
    var s = scale == null ? 1 : scale;
    for (var i = 0; i < a.length; i++) a[i] += b[i] * s;
    return a;
  }

  function dot(a, b) {
    var s = 0;
    for (var i = 0; i < a.length; i++) s += a[i] * b[i];
    return s;
  }

  function vecNorm(a) { return Math.sqrt(dot(a, a)); }

  function vecMean(a) {
    if (!a.length) return 0;
    var s = 0;
    for (var i = 0; i < a.length; i++) s += a[i];
    return s / a.length;
  }

  function vecStd(a) {
    if (a.length < 2) return 0;
    var m = vecMean(a), s = 0;
    for (var i = 0; i < a.length; i++) s += (a[i] - m) * (a[i] - m);
    return Math.sqrt(s / a.length);
  }

  function argmax(a) {
    var best = 0;
    for (var i = 1; i < a.length; i++) if (a[i] > a[best]) best = i;
    return best;
  }

  function argmin(a) {
    var best = 0;
    for (var i = 1; i < a.length; i++) if (a[i] < a[best]) best = i;
    return best;
  }

  // 回傳前 k 大的 {index, value}，由大到小排序
  function topKIndices(a, k) {
    var idx = a.map(function (v, i) { return { index: i, value: v }; });
    idx.sort(function (x, y) { return y.value - x.value; });
    return idx.slice(0, Math.max(1, Math.min(k, a.length)));
  }

  function clamp(x, lo, hi) { return x < lo ? lo : (x > hi ? hi : x); }

  function isFiniteVec(a) {
    for (var i = 0; i < a.length; i++) if (!isFinite(a[i])) return false;
    return true;
  }

  /* ============================================================
   * 三、激活函數與機率分布
   * ============================================================ */

  function sigmoid(x) {
    if (x >= 0) return 1 / (1 + Math.exp(-x));
    var e = Math.exp(x);
    return e / (1 + e);
  }

  function tanh(x) {
    if (x > 20) return 1;
    if (x < -20) return -1;
    var e = Math.exp(2 * x);
    return (e - 1) / (e + 1);
  }

  function relu(x) { return x > 0 ? x : 0; }

  function leakyRelu(x, alpha) { return x > 0 ? x : (alpha || 0.01) * x; }

  function geluApprox(x) {
    return 0.5 * x * (1 + tanh(0.7978845608 * (x + 0.044715 * x * x * x)));
  }

  function applyActivation(vec, name) {
    var fn = name === 'sigmoid' ? sigmoid
      : name === 'relu' ? relu
      : name === 'gelu' ? geluApprox
      : tanh;
    var out = new Array(vec.length);
    for (var i = 0; i < vec.length; i++) out[i] = fn(vec[i]);
    return out;
  }

  // 數值穩定的 softmax
  function softmax(logits) {
    var max = -Infinity, i;
    for (i = 0; i < logits.length; i++) if (logits[i] > max) max = logits[i];
    var out = new Array(logits.length), sum = 0;
    for (i = 0; i < logits.length; i++) {
      out[i] = Math.exp(logits[i] - max);
      sum += out[i];
    }
    for (i = 0; i < logits.length; i++) out[i] /= sum;
    return out;
  }

  function logSoftmax(logits) {
    var max = -Infinity, i;
    for (i = 0; i < logits.length; i++) if (logits[i] > max) max = logits[i];
    var sum = 0;
    for (i = 0; i < logits.length; i++) sum += Math.exp(logits[i] - max);
    var logSum = max + Math.log(sum);
    var out = new Array(logits.length);
    for (i = 0; i < logits.length; i++) out[i] = logits[i] - logSum;
    return out;
  }

  // 交叉熵損失：-log p[target]
  function crossEntropy(logits, target) {
    return -logSoftmax(logits)[target];
  }

  // 分布熵（nats）
  function entropy(probs) {
    var h = 0;
    for (var i = 0; i < probs.length; i++) {
      if (probs[i] > 0) h -= probs[i] * Math.log(probs[i]);
    }
    return h;
  }

  // KL 散度 KL(p || q)
  function klDivergence(p, q) {
    var s = 0;
    for (var i = 0; i < p.length; i++) {
      if (p[i] > 0) s += p[i] * Math.log(p[i] / Math.max(q[i], 1e-12));
    }
    return s;
  }

  /* ============================================================
   * 四、參數物件、Adam 最佳化器、梯度裁剪
   * 參數以扁平陣列儲存：data / grad / m / v 長度皆為 rows*cols。
   * ============================================================ */

  function makeParam(name, rows, cols, rng, scale) {
    var n = rows * cols;
    var data = new Array(n);
    var s = scale == null ? Math.sqrt(2 / Math.max(1, rows + cols)) : scale;
    for (var i = 0; i < n; i++) data[i] = rng.gaussian() * s;
    return {
      name: name, rows: rows, cols: cols,
      data: data, grad: zeros(n), m: zeros(n), v: zeros(n)
    };
  }

  function makeBias(name, size, initValue) {
    return {
      name: name, rows: size, cols: 1,
      data: fillVec(size, initValue || 0),
      grad: zeros(size), m: zeros(size), v: zeros(size)
    };
  }

  function zeroGrads(params) {
    for (var p = 0; p < params.length; p++) {
      var g = params[p].grad;
      for (var i = 0; i < g.length; i++) g[i] = 0;
    }
  }

  // 所有參數梯度的全域 L2 範數
  function gradNorm(params) {
    var s = 0;
    for (var p = 0; p < params.length; p++) {
      var g = params[p].grad;
      for (var i = 0; i < g.length; i++) s += g[i] * g[i];
    }
    return Math.sqrt(s);
  }

  function paramNorm(params) {
    var s = 0;
    for (var p = 0; p < params.length; p++) {
      var d = params[p].data;
      for (var i = 0; i < d.length; i++) s += d[i] * d[i];
    }
    return Math.sqrt(s);
  }

  function countParams(params) {
    var s = 0;
    for (var p = 0; p < params.length; p++) s += params[p].data.length;
    return s;
  }

  // 全域範數裁剪：回傳裁剪前的範數，方便記錄訓練狀態
  function clipGradsByNorm(params, maxNorm) {
    var norm = gradNorm(params);
    if (maxNorm > 0 && norm > maxNorm) {
      var scale = maxNorm / (norm + 1e-12);
      for (var p = 0; p < params.length; p++) {
        var g = params[p].grad;
        for (var i = 0; i < g.length; i++) g[i] *= scale;
      }
    }
    return norm;
  }

  // 逐元素值裁剪（另一種常見作法）
  function clipGradsByValue(params, clipValue) {
    var clipped = 0;
    for (var p = 0; p < params.length; p++) {
      var g = params[p].grad;
      for (var i = 0; i < g.length; i++) {
        if (g[i] > clipValue) { g[i] = clipValue; clipped++; }
        else if (g[i] < -clipValue) { g[i] = -clipValue; clipped++; }
      }
    }
    return clipped;
  }

  // Adam 最佳化器（Kingma & Ba, 2014），狀態存在每個參數的 m / v
  function createAdam(opts) {
    opts = opts || {};
    var adam = {
      lr: opts.lr == null ? 0.003 : opts.lr,
      beta1: opts.beta1 == null ? 0.9 : opts.beta1,
      beta2: opts.beta2 == null ? 0.999 : opts.beta2,
      eps: opts.eps == null ? 1e-8 : opts.eps,
      weightDecay: opts.weightDecay || 0,
      t: 0,
      step: function (params, lrOverride) {
        adam.t += 1;
        var lr = lrOverride == null ? adam.lr : lrOverride;
        var b1 = adam.beta1, b2 = adam.beta2;
        var biasCorr1 = 1 - Math.pow(b1, adam.t);
        var biasCorr2 = 1 - Math.pow(b2, adam.t);
        for (var p = 0; p < params.length; p++) {
          var par = params[p];
          for (var i = 0; i < par.data.length; i++) {
            var g = par.grad[i];
            if (adam.weightDecay) g += adam.weightDecay * par.data[i];
            par.m[i] = b1 * par.m[i] + (1 - b1) * g;
            par.v[i] = b2 * par.v[i] + (1 - b2) * g * g;
            var mHat = par.m[i] / biasCorr1;
            var vHat = par.v[i] / biasCorr2;
            par.data[i] -= lr * mHat / (Math.sqrt(vHat) + adam.eps);
          }
        }
      },
      reset: function (params) {
        adam.t = 0;
        for (var p = 0; p < params.length; p++) {
          params[p].m = zeros(params[p].data.length);
          params[p].v = zeros(params[p].data.length);
        }
      }
    };
    return adam;
  }

  // 簡單 SGD（可選 momentum），作為對照組
  function createSgd(opts) {
    opts = opts || {};
    var sgd = {
      lr: opts.lr == null ? 0.01 : opts.lr,
      momentum: opts.momentum || 0,
      t: 0,
      step: function (params, lrOverride) {
        sgd.t += 1;
        var lr = lrOverride == null ? sgd.lr : lrOverride;
        for (var p = 0; p < params.length; p++) {
          var par = params[p];
          for (var i = 0; i < par.data.length; i++) {
            par.m[i] = sgd.momentum * par.m[i] + par.grad[i];
            par.data[i] -= lr * par.m[i];
          }
        }
      }
    };
    return sgd;
  }

  /* ---------- 參數矩陣運算 ---------- */

  // out = W * x + (bias ? bias : 0)，W 為 rows x cols
  function matVec(param, x, bias) {
    var rows = param.rows, cols = param.cols, data = param.data;
    var out = new Array(rows);
    for (var r = 0; r < rows; r++) {
      var s = bias ? bias.data[r] : 0;
      var base = r * cols;
      for (var c = 0; c < cols; c++) s += data[base + c] * x[c];
      out[r] = s;
    }
    return out;
  }

  // out += W * x（累加版，避免多餘配置）
  function matVecAdd(param, x, out) {
    var rows = param.rows, cols = param.cols, data = param.data;
    for (var r = 0; r < rows; r++) {
      var s = 0, base = r * cols;
      for (var c = 0; c < cols; c++) s += data[base + c] * x[c];
      out[r] += s;
    }
    return out;
  }

  // dx = W^T * dout
  function matVecTranspose(param, dout) {
    var rows = param.rows, cols = param.cols, data = param.data;
    var dx = zeros(cols);
    for (var r = 0; r < rows; r++) {
      var d = dout[r], base = r * cols;
      if (d === 0) continue;
      for (var c = 0; c < cols; c++) dx[c] += data[base + c] * d;
    }
    return dx;
  }

  // gradW += dout ⊗ x（外積累加）
  function outerAdd(param, dout, x) {
    var rows = param.rows, cols = param.cols, grad = param.grad;
    for (var r = 0; r < rows; r++) {
      var d = dout[r], base = r * cols;
      if (d === 0) continue;
      for (var c = 0; c < cols; c++) grad[base + c] += d * x[c];
    }
  }

  function biasGradAdd(bias, dout) {
    for (var i = 0; i < dout.length; i++) bias.grad[i] += dout[i];
  }

  // 學習率排程：constant / exponential / cosine / warmup-cosine
  function learningRateAt(schedule, baseLr, step, totalSteps) {
    if (!schedule || schedule === 'constant') return baseLr;
    var frac = totalSteps > 0 ? clamp(step / totalSteps, 0, 1) : 0;
    if (schedule === 'exponential') {
      return baseLr * Math.pow(0.1, frac);
    }
    if (schedule === 'cosine') {
      return baseLr * 0.5 * (1 + Math.cos(Math.PI * frac));
    }
    if (schedule === 'warmup-cosine') {
      var warm = 0.05;
      if (frac < warm) return baseLr * (frac / warm);
      var f2 = (frac - warm) / (1 - warm);
      return baseLr * 0.5 * (1 + Math.cos(Math.PI * f2));
    }
    if (schedule === 'inverse') {
      return baseLr / (1 + 0.001 * step);
    }
    return baseLr;
  }

  /* ============================================================
   * 五、Vanilla RNN cell
   *   h_t = tanh(Wxh x_t + Whh h_{t-1} + b)
   * forwardStep 回傳 {state, cache}；backwardStep 吃 dh 回傳
   * {dx, dhPrev} 並把梯度累加進參數的 grad。
   * ============================================================ */

  function createVanillaCell(inputSize, hiddenSize, rng, opts) {
    opts = opts || {};
    var scale = opts.initScale;
    var params = {
      Wxh: makeParam('Wxh', hiddenSize, inputSize, rng, scale),
      Whh: makeParam('Whh', hiddenSize, hiddenSize, rng, scale),
      bh: makeBias('bh', hiddenSize, 0)
    };
    // Whh 用近似正交初始化可緩解梯度消失/爆炸（簡化版：縮放列向量）
    if (opts.orthogonal !== false) orthogonalizeRows(params.Whh, rng);

    var cell = {
      type: 'vanilla',
      inputSize: inputSize,
      hiddenSize: hiddenSize,
      params: params,
      paramList: function () { return [params.Wxh, params.Whh, params.bh]; },
      zeroState: function () { return { h: zeros(hiddenSize) }; },
      cloneState: function (s) { return { h: cloneVec(s.h) }; },
      forwardStep: function (x, state) {
        var pre = matVec(params.Wxh, x, params.bh);
        matVecAdd(params.Whh, state.h, pre);
        var h = new Array(hiddenSize);
        for (var i = 0; i < hiddenSize; i++) h[i] = tanh(pre[i]);
        return {
          state: { h: h },
          cache: { x: cloneVec(x), hPrev: cloneVec(state.h), pre: pre, h: h }
        };
      },
      // dh：來自上層與未來時間步的梯度總和
      backwardStep: function (dh, cache) {
        var dpre = new Array(hiddenSize);
        for (var i = 0; i < hiddenSize; i++) {
          dpre[i] = dh[i] * (1 - cache.h[i] * cache.h[i]);
        }
        outerAdd(params.Wxh, dpre, cache.x);
        outerAdd(params.Whh, dpre, cache.hPrev);
        biasGradAdd(params.bh, dpre);
        return {
          dx: matVecTranspose(params.Wxh, dpre),
          dhPrev: matVecTranspose(params.Whh, dpre),
          dcPrev: null
        };
      }
    };
    attachSequenceMethods(cell);
    return cell;
  }

  // 對矩陣做簡化的正交化：Gram-Schmidt 處理每一列
  function orthogonalizeRows(param, rng) {
    var rows = param.rows, cols = param.cols, data = param.data;
    if (rows > cols) return; // 列數多於行數時跳過，保持原初始化
    for (var r = 0; r < rows; r++) {
      var base = r * cols, c, k;
      for (k = 0; k < r; k++) {
        var kb = k * cols, proj = 0;
        for (c = 0; c < cols; c++) proj += data[base + c] * data[kb + c];
        for (c = 0; c < cols; c++) data[base + c] -= proj * data[kb + c];
      }
      var norm = 0;
      for (c = 0; c < cols; c++) norm += data[base + c] * data[base + c];
      norm = Math.sqrt(norm);
      if (norm < 1e-8) {
        for (c = 0; c < cols; c++) data[base + c] = rng.gaussian() * 0.1;
      } else {
        for (c = 0; c < cols; c++) data[base + c] /= norm;
      }
    }
  }

  /* ============================================================
   * 六、GRU cell（Cho et al., 2014）
   *   z = sigmoid(Wxz x + Whz h + bz)          更新閘
   *   r = sigmoid(Wxr x + Whr h + br)          重置閘
   *   n = tanh(Wxn x + Whn (r ⊙ h) + bn)      候選狀態
   *   h' = (1 - z) ⊙ n + z ⊙ h
   * ============================================================ */

  function createGruCell(inputSize, hiddenSize, rng, opts) {
    opts = opts || {};
    var scale = opts.initScale;
    var params = {
      Wxz: makeParam('Wxz', hiddenSize, inputSize, rng, scale),
      Whz: makeParam('Whz', hiddenSize, hiddenSize, rng, scale),
      bz: makeBias('bz', hiddenSize, 0),
      Wxr: makeParam('Wxr', hiddenSize, inputSize, rng, scale),
      Whr: makeParam('Whr', hiddenSize, hiddenSize, rng, scale),
      br: makeBias('br', hiddenSize, 0),
      Wxn: makeParam('Wxn', hiddenSize, inputSize, rng, scale),
      Whn: makeParam('Whn', hiddenSize, hiddenSize, rng, scale),
      bn: makeBias('bn', hiddenSize, 0)
    };

    var cell = {
      type: 'gru',
      inputSize: inputSize,
      hiddenSize: hiddenSize,
      params: params,
      paramList: function () {
        return [params.Wxz, params.Whz, params.bz,
                params.Wxr, params.Whr, params.br,
                params.Wxn, params.Whn, params.bn];
      },
      zeroState: function () { return { h: zeros(hiddenSize) }; },
      cloneState: function (s) { return { h: cloneVec(s.h) }; },
      forwardStep: function (x, state) {
        var hPrev = state.h, i;
        var preZ = matVec(params.Wxz, x, params.bz);
        matVecAdd(params.Whz, hPrev, preZ);
        var preR = matVec(params.Wxr, x, params.br);
        matVecAdd(params.Whr, hPrev, preR);
        var z = new Array(hiddenSize), r = new Array(hiddenSize);
        for (i = 0; i < hiddenSize; i++) {
          z[i] = sigmoid(preZ[i]);
          r[i] = sigmoid(preR[i]);
        }
        var rh = vecMul(r, hPrev);
        var preN = matVec(params.Wxn, x, params.bn);
        matVecAdd(params.Whn, rh, preN);
        var n = new Array(hiddenSize), h = new Array(hiddenSize);
        for (i = 0; i < hiddenSize; i++) {
          n[i] = tanh(preN[i]);
          h[i] = (1 - z[i]) * n[i] + z[i] * hPrev[i];
        }
        return {
          state: { h: h },
          cache: {
            x: cloneVec(x), hPrev: cloneVec(hPrev),
            z: z, r: r, n: n, rh: rh, h: h
          }
        };
      },
      backwardStep: function (dh, cache) {
        var i;
        var dn = new Array(hiddenSize);
        var dz = new Array(hiddenSize);
        var dhPrev = new Array(hiddenSize);
        for (i = 0; i < hiddenSize; i++) {
          dn[i] = dh[i] * (1 - cache.z[i]);
          dz[i] = dh[i] * (cache.hPrev[i] - cache.n[i]);
          dhPrev[i] = dh[i] * cache.z[i];
        }
        // 候選狀態 n 的反向
        var dpreN = new Array(hiddenSize);
        for (i = 0; i < hiddenSize; i++) {
          dpreN[i] = dn[i] * (1 - cache.n[i] * cache.n[i]);
        }
        outerAdd(params.Wxn, dpreN, cache.x);
        outerAdd(params.Whn, dpreN, cache.rh);
        biasGradAdd(params.bn, dpreN);
        var dx = matVecTranspose(params.Wxn, dpreN);
        var drh = matVecTranspose(params.Whn, dpreN);
        var dr = new Array(hiddenSize);
        for (i = 0; i < hiddenSize; i++) {
          dr[i] = drh[i] * cache.hPrev[i];
          dhPrev[i] += drh[i] * cache.r[i];
        }
        // 重置閘 r 的反向
        var dpreR = new Array(hiddenSize);
        for (i = 0; i < hiddenSize; i++) {
          dpreR[i] = dr[i] * cache.r[i] * (1 - cache.r[i]);
        }
        outerAdd(params.Wxr, dpreR, cache.x);
        outerAdd(params.Whr, dpreR, cache.hPrev);
        biasGradAdd(params.br, dpreR);
        vecAddInPlace(dx, matVecTranspose(params.Wxr, dpreR));
        vecAddInPlace(dhPrev, matVecTranspose(params.Whr, dpreR));
        // 更新閘 z 的反向
        var dpreZ = new Array(hiddenSize);
        for (i = 0; i < hiddenSize; i++) {
          dpreZ[i] = dz[i] * cache.z[i] * (1 - cache.z[i]);
        }
        outerAdd(params.Wxz, dpreZ, cache.x);
        outerAdd(params.Whz, dpreZ, cache.hPrev);
        biasGradAdd(params.bz, dpreZ);
        vecAddInPlace(dx, matVecTranspose(params.Wxz, dpreZ));
        vecAddInPlace(dhPrev, matVecTranspose(params.Whz, dpreZ));
        return { dx: dx, dhPrev: dhPrev, dcPrev: null };
      }
    };
    attachSequenceMethods(cell);
    return cell;
  }

  /* ============================================================
   * 七、LSTM cell（Hochreiter & Schmidhuber, 1997）
   *   i = sigmoid(Wxi x + Whi h + bi)   輸入閘
   *   f = sigmoid(Wxf x + Whf h + bf)   遺忘閘（bias 初始化為 1）
   *   g = tanh(Wxg x + Whg h + bg)      候選細胞內容
   *   o = sigmoid(Wxo x + Who h + bo)   輸出閘
   *   c' = f ⊙ c + i ⊙ g
   *   h' = o ⊙ tanh(c')
   * ============================================================ */

  function createLstmCell(inputSize, hiddenSize, rng, opts) {
    opts = opts || {};
    var scale = opts.initScale;
    var params = {
      Wxi: makeParam('Wxi', hiddenSize, inputSize, rng, scale),
      Whi: makeParam('Whi', hiddenSize, hiddenSize, rng, scale),
      bi: makeBias('bi', hiddenSize, 0),
      Wxf: makeParam('Wxf', hiddenSize, inputSize, rng, scale),
      Whf: makeParam('Whf', hiddenSize, hiddenSize, rng, scale),
      bf: makeBias('bf', hiddenSize, opts.forgetBias == null ? 1 : opts.forgetBias),
      Wxg: makeParam('Wxg', hiddenSize, inputSize, rng, scale),
      Whg: makeParam('Whg', hiddenSize, hiddenSize, rng, scale),
      bg: makeBias('bg', hiddenSize, 0),
      Wxo: makeParam('Wxo', hiddenSize, inputSize, rng, scale),
      Who: makeParam('Who', hiddenSize, hiddenSize, rng, scale),
      bo: makeBias('bo', hiddenSize, 0)
    };

    var cell = {
      type: 'lstm',
      inputSize: inputSize,
      hiddenSize: hiddenSize,
      params: params,
      paramList: function () {
        return [params.Wxi, params.Whi, params.bi,
                params.Wxf, params.Whf, params.bf,
                params.Wxg, params.Whg, params.bg,
                params.Wxo, params.Who, params.bo];
      },
      zeroState: function () {
        return { h: zeros(hiddenSize), c: zeros(hiddenSize) };
      },
      cloneState: function (s) {
        return { h: cloneVec(s.h), c: cloneVec(s.c || zeros(hiddenSize)) };
      },
      forwardStep: function (x, state) {
        var hPrev = state.h;
        var cPrev = state.c || zeros(hiddenSize);
        var i, pre;
        var gates = {};
        var specs = [
          ['i', params.Wxi, params.Whi, params.bi, sigmoid],
          ['f', params.Wxf, params.Whf, params.bf, sigmoid],
          ['g', params.Wxg, params.Whg, params.bg, tanh],
          ['o', params.Wxo, params.Who, params.bo, sigmoid]
        ];
        for (var s = 0; s < specs.length; s++) {
          pre = matVec(specs[s][1], x, specs[s][3]);
          matVecAdd(specs[s][2], hPrev, pre);
          var act = new Array(hiddenSize);
          for (i = 0; i < hiddenSize; i++) act[i] = specs[s][4](pre[i]);
          gates[specs[s][0]] = act;
        }
        var c = new Array(hiddenSize);
        var tanhC = new Array(hiddenSize);
        var h = new Array(hiddenSize);
        for (i = 0; i < hiddenSize; i++) {
          c[i] = gates.f[i] * cPrev[i] + gates.i[i] * gates.g[i];
          tanhC[i] = tanh(c[i]);
          h[i] = gates.o[i] * tanhC[i];
        }
        return {
          state: { h: h, c: c },
          cache: {
            x: cloneVec(x), hPrev: cloneVec(hPrev), cPrev: cloneVec(cPrev),
            i: gates.i, f: gates.f, g: gates.g, o: gates.o,
            c: c, tanhC: tanhC, h: h
          }
        };
      },
      // dh：上層+未來梯度；dcNext：未來時間步傳回的細胞梯度
      backwardStep: function (dh, dcNext, cache) {
        // 允許舊呼叫方式 backwardStep(dh, cache)
        if (cache === undefined && dcNext && dcNext.x) {
          cache = dcNext; dcNext = null;
        }
        var i;
        var dc = new Array(hiddenSize);
        var dpreI = new Array(hiddenSize);
        var dpreF = new Array(hiddenSize);
        var dpreG = new Array(hiddenSize);
        var dpreO = new Array(hiddenSize);
        var dcPrev = new Array(hiddenSize);
        for (i = 0; i < hiddenSize; i++) {
          var dOut = dh[i] * cache.tanhC[i];
          dc[i] = (dcNext ? dcNext[i] : 0) +
            dh[i] * cache.o[i] * (1 - cache.tanhC[i] * cache.tanhC[i]);
          var dI = dc[i] * cache.g[i];
          var dF = dc[i] * cache.cPrev[i];
          var dG = dc[i] * cache.i[i];
          dcPrev[i] = dc[i] * cache.f[i];
          dpreI[i] = dI * cache.i[i] * (1 - cache.i[i]);
          dpreF[i] = dF * cache.f[i] * (1 - cache.f[i]);
          dpreG[i] = dG * (1 - cache.g[i] * cache.g[i]);
          dpreO[i] = dOut * cache.o[i] * (1 - cache.o[i]);
        }
        var dx = zeros(cell.inputSize);
        var dhPrev = zeros(hiddenSize);
        var branches = [
          [dpreI, params.Wxi, params.Whi, params.bi],
          [dpreF, params.Wxf, params.Whf, params.bf],
          [dpreG, params.Wxg, params.Whg, params.bg],
          [dpreO, params.Wxo, params.Who, params.bo]
        ];
        for (var b = 0; b < branches.length; b++) {
          var dpre = branches[b][0];
          outerAdd(branches[b][1], dpre, cache.x);
          outerAdd(branches[b][2], dpre, cache.hPrev);
          biasGradAdd(branches[b][3], dpre);
          vecAddInPlace(dx, matVecTranspose(branches[b][1], dpre));
          vecAddInPlace(dhPrev, matVecTranspose(branches[b][2], dpre));
        }
        return { dx: dx, dhPrev: dhPrev, dcPrev: dcPrev };
      }
    };
    attachSequenceMethods(cell);
    return cell;
  }

  // 依名稱建立 cell：'vanilla' | 'rnn' | 'gru' | 'lstm'
  function createCell(type, inputSize, hiddenSize, rng, opts) {
    var t = String(type || 'gru').toLowerCase();
    if (t === 'lstm') return createLstmCell(inputSize, hiddenSize, rng, opts);
    if (t === 'gru') return createGruCell(inputSize, hiddenSize, rng, opts);
    if (t === 'vanilla' || t === 'rnn' || t === 'tanh') {
      return createVanillaCell(inputSize, hiddenSize, rng, opts);
    }
    throw new Error('未知的 cell 類型：' + type);
  }

  /* ---------- 共用：整段序列 forward / BPTT backward ---------- */

  function attachSequenceMethods(cell) {
    // xs：輸入向量陣列；回傳每步 hidden、cache 與最終 state
    cell.forwardSequence = function (xs, initState) {
      var state = initState ? cell.cloneState(initState) : cell.zeroState();
      var hs = [], caches = [], states = [];
      for (var t = 0; t < xs.length; t++) {
        var step = cell.forwardStep(xs[t], state);
        state = step.state;
        hs.push(state.h);
        states.push(state);
        caches.push(step.cache);
      }
      return { hs: hs, caches: caches, states: states, finalState: state };
    };

    // dhs：每步來自上層的 dh；由後往前做 BPTT
    // opts.dFinalH / dFinalC：額外加在最後一步的梯度（seq2seq 用）
    cell.backwardSequence = function (dhs, caches, opts) {
      opts = opts || {};
      var T = caches.length;
      var dxs = new Array(T);
      var dhNext = opts.dFinalH ? cloneVec(opts.dFinalH) : zeros(cell.hiddenSize);
      var dcNext = opts.dFinalC ? cloneVec(opts.dFinalC) : zeros(cell.hiddenSize);
      for (var t = T - 1; t >= 0; t--) {
        var dh = vecAdd(dhs[t] || zeros(cell.hiddenSize), dhNext);
        var res;
        if (cell.type === 'lstm') {
          res = cell.backwardStep(dh, dcNext, caches[t]);
          dcNext = res.dcPrev;
        } else {
          res = cell.backwardStep(dh, caches[t]);
        }
        dxs[t] = res.dx;
        dhNext = res.dhPrev;
      }
      return { dxs: dxs, dInitH: dhNext, dInitC: dcNext };
    };

    // 只跑 forward 並收集 gate 統計（視覺化 / 診斷用）
    cell.gateStats = function (xs, initState) {
      var fwd = cell.forwardSequence(xs, initState);
      var stats = { type: cell.type, steps: xs.length, hMean: 0, hAbsMean: 0 };
      var sum = 0, absSum = 0, count = 0, t, i;
      for (t = 0; t < fwd.hs.length; t++) {
        for (i = 0; i < cell.hiddenSize; i++) {
          sum += fwd.hs[t][i];
          absSum += Math.abs(fwd.hs[t][i]);
          count++;
        }
      }
      stats.hMean = count ? sum / count : 0;
      stats.hAbsMean = count ? absSum / count : 0;
      if (cell.type === 'gru') {
        stats.zMean = meanGate(fwd.caches, 'z');
        stats.rMean = meanGate(fwd.caches, 'r');
      } else if (cell.type === 'lstm') {
        stats.iMean = meanGate(fwd.caches, 'i');
        stats.fMean = meanGate(fwd.caches, 'f');
        stats.oMean = meanGate(fwd.caches, 'o');
        stats.cAbsMean = meanAbsGate(fwd.caches, 'c');
      }
      stats.finalH = fwd.finalState.h.slice();
      return stats;
    };
  }

  function meanGate(caches, key) {
    var s = 0, n = 0;
    for (var t = 0; t < caches.length; t++) {
      var g = caches[t][key];
      if (!g) continue;
      for (var i = 0; i < g.length; i++) { s += g[i]; n++; }
    }
    return n ? s / n : 0;
  }

  function meanAbsGate(caches, key) {
    var s = 0, n = 0;
    for (var t = 0; t < caches.length; t++) {
      var g = caches[t][key];
      if (!g) continue;
      for (var i = 0; i < g.length; i++) { s += Math.abs(g[i]); n++; }
    }
    return n ? s / n : 0;
  }

  /* ============================================================
   * 八、取樣策略：greedy / temperature / top-k / nucleus(top-p)
   * ============================================================ */

  // 溫度縮放：T<1 更尖銳（保守），T>1 更平坦（發散）
  function applyTemperature(logits, temperature) {
    var t = temperature == null ? 1 : temperature;
    if (t <= 0) t = 1e-8;
    var out = new Array(logits.length);
    for (var i = 0; i < logits.length; i++) out[i] = logits[i] / t;
    return out;
  }

  // 只保留前 k 大，其餘設為 -Infinity
  function applyTopK(logits, k) {
    if (!k || k <= 0 || k >= logits.length) return logits.slice();
    var sorted = logits.slice().sort(function (a, b) { return b - a; });
    var threshold = sorted[k - 1];
    var out = new Array(logits.length), kept = 0;
    for (var i = 0; i < logits.length; i++) {
      if (logits[i] > threshold || (logits[i] === threshold && kept < k)) {
        out[i] = logits[i];
        if (logits[i] === threshold) kept++;
      } else {
        out[i] = -Infinity;
      }
    }
    return out;
  }

  // nucleus 取樣：保留累積機率剛好超過 p 的最小集合
  function applyTopP(logits, p) {
    if (!p || p >= 1) return logits.slice();
    var probs = softmax(logits);
    var order = topKIndices(probs, probs.length);
    var keep = {}, cumulative = 0;
    for (var i = 0; i < order.length; i++) {
      keep[order[i].index] = true;
      cumulative += order[i].value;
      if (cumulative >= p) break;
    }
    var out = new Array(logits.length);
    for (var j = 0; j < logits.length; j++) {
      out[j] = keep[j] ? logits[j] : -Infinity;
    }
    return out;
  }

  // 重複懲罰：把已出現 token 的 logit 往下壓（presence / frequency）
  function applyRepetitionPenalty(logits, seenIds, penalty) {
    if (!penalty || penalty === 1 || !seenIds || !seenIds.length) {
      return logits.slice();
    }
    var counts = {};
    for (var i = 0; i < seenIds.length; i++) {
      counts[seenIds[i]] = (counts[seenIds[i]] || 0) + 1;
    }
    var out = logits.slice();
    Object.keys(counts).forEach(function (id) {
      var idx = Number(id);
      if (out[idx] > 0) out[idx] /= penalty;
      else out[idx] *= penalty;
    });
    return out;
  }

  /*
   * 從 logits 抽一個 token id。
   * opts: { strategy:'greedy'|'sample', temperature, topK, topP,
   *         repetitionPenalty, seenIds }
   * 預設行為：temperature=1 的一般取樣；temperature<=0 視為 greedy。
   */
  function sampleFromLogits(logits, opts, rng) {
    opts = opts || {};
    rng = rng || createRng(42);
    if (opts.strategy === 'greedy' || opts.temperature === 0) {
      return argmax(logits);
    }
    var adjusted = logits.slice();
    if (opts.repetitionPenalty && opts.seenIds) {
      adjusted = applyRepetitionPenalty(adjusted, opts.seenIds, opts.repetitionPenalty);
    }
    if (opts.temperature != null && opts.temperature !== 1) {
      adjusted = applyTemperature(adjusted, opts.temperature);
    }
    if (opts.topK) adjusted = applyTopK(adjusted, opts.topK);
    if (opts.topP) adjusted = applyTopP(adjusted, opts.topP);
    var probs = softmax(adjusted);
    return rng.weightedIndex(probs);
  }

  // 回傳取樣後的完整分布（供 UI 畫機率長條圖）
  function samplingDistribution(logits, opts) {
    opts = opts || {};
    var adjusted = logits.slice();
    if (opts.temperature != null && opts.temperature !== 1 && opts.temperature > 0) {
      adjusted = applyTemperature(adjusted, opts.temperature);
    }
    if (opts.topK) adjusted = applyTopK(adjusted, opts.topK);
    if (opts.topP) adjusted = applyTopP(adjusted, opts.topP);
    var probs = softmax(adjusted);
    return {
      probs: probs,
      entropy: entropy(probs),
      top: topKIndices(probs, Math.min(10, probs.length))
    };
  }

  /* ============================================================
   * 九、詞彙表（字元級 / 詞級）與編解碼
   * ============================================================ */

  // 由文字建立字元詞彙表，依出現頻率排序（同頻率依字碼）
  function buildCharVocab(text, opts) {
    opts = opts || {};
    var counts = {};
    var chars = Array.from(String(text));
    for (var i = 0; i < chars.length; i++) {
      counts[chars[i]] = (counts[chars[i]] || 0) + 1;
    }
    var vocab = Object.keys(counts);
    vocab.sort(function (a, b) {
      if (counts[b] !== counts[a]) return counts[b] - counts[a];
      return a < b ? -1 : 1;
    });
    if (opts.maxVocab && vocab.length > opts.maxVocab) {
      vocab = vocab.slice(0, opts.maxVocab);
    }
    if (opts.minCount) {
      vocab = vocab.filter(function (ch) { return counts[ch] >= opts.minCount; });
    }
    return { vocab: vocab, counts: counts };
  }

  function vocabIndex(vocab) {
    var map = {};
    for (var i = 0; i < vocab.length; i++) map[vocab[i]] = i;
    return map;
  }

  // 文字 -> id 陣列；未知字元以 unkId（預設 0）或略過處理
  function encodeText(text, vocab, opts) {
    opts = opts || {};
    var index = opts.index || vocabIndex(vocab);
    var chars = Array.from(String(text));
    var ids = [];
    for (var i = 0; i < chars.length; i++) {
      var id = index[chars[i]];
      if (id === undefined) {
        if (opts.skipUnknown) continue;
        id = opts.unkId == null ? 0 : opts.unkId;
      }
      ids.push(id);
    }
    return ids;
  }

  function decodeIds(ids, vocab) {
    var out = '';
    for (var i = 0; i < ids.length; i++) {
      out += vocab[ids[i]] == null ? '' : vocab[ids[i]];
    }
    return out;
  }

  function oneHot(id, size) {
    var v = zeros(size);
    if (id >= 0 && id < size) v[id] = 1;
    return v;
  }

  /* ---------- 詞級 tokenizer ---------- */

  var WORD_RE = /[A-Za-z]+(?:'[A-Za-z]+)?|\d+(?:\.\d+)?|[^\sA-Za-z\d]/g;

  // 英文以單字/標點切分；中文每個字視為一個 token（混合文本友善）
  function tokenizeWords(text) {
    var tokens = [];
    var str = String(text);
    var i = 0;
    while (i < str.length) {
      var ch = str[i];
      if (/\s/.test(ch)) { i++; continue; }
      if (/[A-Za-z]/.test(ch)) {
        var j = i;
        while (j < str.length && /[A-Za-z']/.test(str[j])) j++;
        tokens.push(str.slice(i, j).toLowerCase());
        i = j;
      } else if (/[0-9]/.test(ch)) {
        var k = i;
        while (k < str.length && /[0-9.]/.test(str[k])) k++;
        tokens.push(str.slice(i, k));
        i = k;
      } else {
        tokens.push(ch);
        i++;
      }
    }
    return tokens;
  }

  // 把 token 陣列還原成可讀文字（標點前不加空格）
  function detokenizeWords(tokens) {
    var out = '';
    for (var i = 0; i < tokens.length; i++) {
      var tok = tokens[i];
      if (i === 0) { out = tok; continue; }
      if (/^[.,!?;:%，。！？；：、）)]$/.test(tok)) out += tok;
      else if (/^[（(]$/.test(tokens[i - 1])) out += tok;
      else if (/[\u4e00-\u9fff]$/.test(out) && /[\u4e00-\u9fff]/.test(tok)) out += tok;
      else out += ' ' + tok;
    }
    return out;
  }

  function buildWordVocab(text, opts) {
    opts = opts || {};
    var tokens = Array.isArray(text) ? text : tokenizeWords(text);
    var counts = {};
    for (var i = 0; i < tokens.length; i++) {
      counts[tokens[i]] = (counts[tokens[i]] || 0) + 1;
    }
    var words = Object.keys(counts);
    words.sort(function (a, b) {
      if (counts[b] !== counts[a]) return counts[b] - counts[a];
      return a < b ? -1 : 1;
    });
    var minCount = opts.minCount || 1;
    words = words.filter(function (w) { return counts[w] >= minCount; });
    var maxVocab = opts.maxVocab || 2000;
    var vocab = ['<unk>'].concat(words.slice(0, maxVocab - 1));
    return { vocab: vocab, counts: counts, tokens: tokens };
  }

  function encodeWords(text, vocab, opts) {
    opts = opts || {};
    var index = opts.index || vocabIndex(vocab);
    var tokens = Array.isArray(text) ? text : tokenizeWords(text);
    var unk = index['<unk>'] == null ? 0 : index['<unk>'];
    return tokens.map(function (tok) {
      return index[tok] === undefined ? unk : index[tok];
    });
  }

  function decodeWordIds(ids, vocab) {
    var tokens = ids.map(function (id) { return vocab[id] || '<unk>'; });
    return detokenizeWords(tokens);
  }

  /* ---------- 資料切分與訓練視窗 ---------- */

  // 把 id 序列切成 train / validation（時間順序，不洗牌）
  function splitSequence(ids, valRatio) {
    var ratio = valRatio == null ? 0.1 : valRatio;
    var cut = Math.max(1, Math.floor(ids.length * (1 - ratio)));
    return { train: ids.slice(0, cut), val: ids.slice(cut) };
  }

  // 從 id 序列隨機抽一個長度 seqLen 的訓練視窗（input/target 錯開一格）
  function sampleWindow(ids, seqLen, rng) {
    if (ids.length <= seqLen) {
      throw new Error('序列太短，無法抽取長度 ' + seqLen + ' 的視窗');
    }
    var start = rng.int(0, ids.length - seqLen - 1);
    return {
      input: ids.slice(start, start + seqLen),
      target: ids.slice(start + 1, start + seqLen + 1),
      start: start
    };
  }

  // 依序產生不重疊視窗（評估 / epoch 訓練用）
  function makeWindows(ids, seqLen, stride) {
    var windows = [];
    var step = stride || seqLen;
    for (var s = 0; s + seqLen < ids.length; s += step) {
      windows.push({
        input: ids.slice(s, s + seqLen),
        target: ids.slice(s + 1, s + seqLen + 1),
        start: s
      });
    }
    return windows;
  }

  // 文字層級的 train/val 切分（以行為單位避免切在句中）
  function splitCorpusLines(lines, valRatio, rng) {
    var copy = lines.slice();
    if (rng) rng.shuffle(copy);
    var cut = Math.max(1, Math.floor(copy.length * (1 - (valRatio || 0.15))));
    return { train: copy.slice(0, cut), val: copy.slice(cut) };
  }

  /* ============================================================
   * 十、內建語料（真正供 CharRNN / WordRNN 訓練使用）
   * 唐詩風格短句為仿作；英文諺語為公共領域流傳語句；
   * 威士忌句為原創品飲筆記風格（未滿十八歲禁止飲酒）。
   * ============================================================ */

  var CORPORA = {
    tang: {
      name: '唐詩風格短句',
      description: '仿唐詩五言/七言意象的原創短句集，適合字元級生成示範。',
      lines: [
        '山高雲自遠，水靜月來遲。',
        '松風吹古寺，竹影落寒池。',
        '江天一色遠，孤帆入暮煙。',
        '明月照高樓，流光滿玉階。',
        '秋風起白蘋，落葉滿長安。',
        '青山橫北郭，白水繞東城。',
        '夜雨剪春韭，新炊間黃粱。',
        '大漠孤煙直，長河落日圓。',
        '海上生明月，天涯共此時。',
        '春眠不覺曉，處處聞啼鳥。',
        '白日依山盡，黃河入海流。',
        '欲窮千里目，更上一層樓。',
        '空山新雨後，天氣晚來秋。',
        '明月松間照，清泉石上流。',
        '竹喧歸浣女，蓮動下漁舟。',
        '隨意春芳歇，王孫自可留。',
        '獨在異鄉為異客，每逢佳節倍思親。',
        '遙知兄弟登高處，遍插茱萸少一人。',
        '朝辭白帝彩雲間，千里江陵一日還。',
        '兩岸猿聲啼不住，輕舟已過萬重山。',
        '日照香爐生紫煙，遙看瀑布掛前川。',
        '飛流直下三千尺，疑是銀河落九天。',
        '故人西辭黃鶴樓，煙花三月下揚州。',
        '孤帆遠影碧空盡，唯見長江天際流。',
        '月落烏啼霜滿天，江楓漁火對愁眠。',
        '姑蘇城外寒山寺，夜半鐘聲到客船。',
        '春江潮水連海平，海上明月共潮生。',
        '滟滟隨波千萬里，何處春江無月明。',
        '江流宛轉繞芳甸，月照花林皆似霰。',
        '空裡流霜不覺飛，汀上白沙看不見。',
        '雲想衣裳花想容，春風拂檻露華濃。',
        '若非群玉山頭見，會向瑤台月下逢。',
        '山寺桃花始盛開，長恨春歸無覓處。',
        '人間四月芳菲盡，不知轉入此中來。',
        '停車坐愛楓林晚，霜葉紅於二月花。',
        '遠上寒山石徑斜，白雲生處有人家。',
        '千山鳥飛絕，萬徑人蹤滅。',
        '孤舟蓑笠翁，獨釣寒江雪。',
        '松下問童子，言師採藥去。',
        '只在此山中，雲深不知處。',
        '君自故鄉來，應知故鄉事。',
        '來日綺窗前，寒梅著花未。',
        '紅豆生南國，春來發幾枝。',
        '願君多採擷，此物最相思。',
        '床前明月光，疑是地上霜。',
        '舉頭望明月，低頭思故鄉。'
      ]
    },
    proverbs: {
      name: '英文名言諺語',
      description: '公共領域流傳的英文諺語與格言，適合詞級/字元級訓練。',
      lines: [
        'the early bird catches the worm',
        'actions speak louder than words',
        'practice makes perfect',
        'knowledge is power',
        'time waits for no one',
        'better late than never',
        'where there is a will there is a way',
        'a journey of a thousand miles begins with a single step',
        'honesty is the best policy',
        'look before you leap',
        'the pen is mightier than the sword',
        'fortune favors the bold',
        'patience is a virtue',
        'curiosity killed the cat',
        'easy come easy go',
        'no pain no gain',
        'the grass is always greener on the other side',
        'when in rome do as the romans do',
        'a picture is worth a thousand words',
        'birds of a feather flock together',
        'do not count your chickens before they hatch',
        'every cloud has a silver lining',
        'great minds think alike',
        'haste makes waste',
        'ignorance is bliss',
        'laughter is the best medicine',
        'money does not grow on trees',
        'out of sight out of mind',
        'silence is golden',
        'the best things in life are free',
        'there is no place like home',
        'two heads are better than one',
        'variety is the spice of life',
        'what goes around comes around',
        'you cannot judge a book by its cover',
        'a stitch in time saves nine',
        'all that glitters is not gold',
        'beauty is in the eye of the beholder',
        'cleanliness is next to godliness',
        'do unto others as you would have them do unto you',
        'experience is the best teacher',
        'familiarity breeds contempt',
        'good things come to those who wait',
        'hope for the best prepare for the worst',
        'if it is not broken do not fix it',
        'keep your friends close and your enemies closer',
        'let sleeping dogs lie',
        'necessity is the mother of invention',
        'once bitten twice shy',
        'slow and steady wins the race'
      ]
    },
    whisky: {
      name: 'WhiskyBoss 威士忌品飲筆記',
      description: '原創品飲筆記風格句子（示意文字）。未滿十八歲禁止飲酒。',
      lines: [
        'the nose opens with dried mango and honey',
        'vanilla and toasted oak rise from the glass',
        'a hint of sea salt lingers on the finish',
        'the palate is warm with cinnamon and dark chocolate',
        'tropical fruit meets gentle spice in the mid palate',
        'the sherry cask brings raisin and walnut notes',
        'a long finish of caramel and roasted coffee',
        'the colour is deep amber like late afternoon light',
        'orchard pear and white flowers on the first sniff',
        'the texture is silky with a touch of black pepper',
        'smoke is absent and the malt stays bright',
        'a drop of water opens up citrus and ginger',
        'the warehouse air smells of oak and sweet grain',
        'barley from the plain meets mountain spring water',
        'the still shape gives a clean and fruity spirit',
        'cask strength warmth fades into cocoa and fig',
        'the empty glass keeps a scent of honey cake',
        'pair the dram with dark chocolate and quiet music',
        'the second sip reveals apricot and almond',
        'a coastal breeze seems to hide in the finish',
        'the oak spice builds slowly and never shouts',
        'notes of banana bread and vanilla pod unfold',
        'the spirit rests in the cask through warm seasons',
        'a gentle tannin grip frames the sweet core',
        'the aroma turns from citrus peel to baked apple',
        'small sips let the layers arrive one by one',
        'the finish echoes with toffee and dried herbs',
        'a clear golden hue catches the candle light',
        'the malt sweetness balances the dry oak edge',
        'time in the glass rewards the patient taster'
      ]
    },
    code: {
      name: '程式碼片段',
      description: '小型 JavaScript 風格片段，示範結構化文字的生成。',
      lines: [
        'function add(a, b) { return a + b; }',
        'const xs = [1, 2, 3].map(x => x * 2);',
        'for (let i = 0; i < n; i++) { sum += i; }',
        'if (x > 0) { print("positive"); } else { print("zero"); }',
        'const square = x => x * x;',
        'let total = 0; for (const v of values) total += v;',
        'function fib(n) { return n < 2 ? n : fib(n - 1) + fib(n - 2); }',
        'const user = { name: "kavalan", age: 42 };',
        'while (queue.length) { process(queue.shift()); }',
        'const evens = numbers.filter(n => n % 2 === 0);',
        'try { run(); } catch (e) { log(e.message); }',
        'class Point { constructor(x, y) { this.x = x; this.y = y; } }',
        'const sorted = [...items].sort((a, b) => a - b);',
        'switch (day) { case 1: print("mon"); break; default: print("?"); }',
        'const dict = {}; dict[key] = (dict[key] || 0) + 1;',
        'return values.reduce((acc, v) => acc + v, 0);',
        'const [first, ...rest] = list;',
        'async function load() { const data = await fetch(url); }',
        'const doubled = matrix.map(row => row.map(v => v * 2));',
        'if (!cache.has(key)) cache.set(key, compute(key));',
        'const greet = name => `hello ${name}`;',
        'let lo = 0, hi = arr.length - 1;',
        'while (lo <= hi) { const mid = (lo + hi) >> 1; }',
        'const unique = [...new Set(values)];',
        'function clamp(x, lo, hi) { return Math.min(hi, Math.max(lo, x)); }',
        'const entries = Object.entries(obj);',
        'for (const [k, v] of entries) print(k, v);',
        'const promise = new Promise(resolve => setTimeout(resolve, 100));',
        'export function main() { console.log("start"); }',
        'const config = { debug: true, port: 8080 };'
      ]
    }
  };

  function listCorpora() {
    return Object.keys(CORPORA).map(function (key) {
      var c = CORPORA[key];
      return {
        id: key, name: c.name, description: c.description,
        lineCount: c.lines.length,
        charCount: c.lines.join('\n').length
      };
    });
  }

  function getCorpus(id) {
    var c = CORPORA[id];
    if (!c) throw new Error('未知的語料：' + id);
    return c;
  }

  // 取得語料全文（每行以換行連接，末尾補換行方便字元模型學邊界）
  function corpusText(id, repeat) {
    var c = getCorpus(id);
    var text = c.lines.join('\n') + '\n';
    var out = '';
    var n = repeat || 1;
    for (var i = 0; i < n; i++) out += text;
    return out;
  }

  // 語料統計：字元數、詞彙量、熵、平均行長、最常見字元等
  function corpusStats(textOrLines) {
    var lines = Array.isArray(textOrLines)
      ? textOrLines
      : String(textOrLines).split('\n');
    var text = lines.join('\n');
    var chars = Array.from(text);
    var counts = {};
    var i;
    for (i = 0; i < chars.length; i++) {
      counts[chars[i]] = (counts[chars[i]] || 0) + 1;
    }
    var vocab = Object.keys(counts);
    var probs = vocab.map(function (ch) { return counts[ch] / chars.length; });
    var tokens = tokenizeWords(text);
    var tokenCounts = {};
    for (i = 0; i < tokens.length; i++) {
      tokenCounts[tokens[i]] = (tokenCounts[tokens[i]] || 0) + 1;
    }
    var topChars = vocab.map(function (ch) {
      return { char: ch, count: counts[ch], ratio: counts[ch] / chars.length };
    }).sort(function (a, b) { return b.count - a.count; }).slice(0, 10);
    var lineLens = lines.map(function (l) { return Array.from(l).length; });
    return {
      charCount: chars.length,
      lineCount: lines.length,
      vocabSize: vocab.length,
      avgLineLength: vecMean(lineLens),
      maxLineLength: lineLens.length ? Math.max.apply(null, lineLens) : 0,
      minLineLength: lineLens.length ? Math.min.apply(null, lineLens) : 0,
      tokenCount: tokens.length,
      tokenVocabSize: Object.keys(tokenCounts).length,
      typeTokenRatio: tokens.length
        ? Object.keys(tokenCounts).length / tokens.length : 0,
      charEntropy: entropy(probs),
      maxEntropy: Math.log(Math.max(2, vocab.length)),
      topChars: topChars
    };
  }

  // bigram 統計：給定前一字元，下一字元的條件分布（基準模型用）
  function bigramModel(text) {
    var chars = Array.from(String(text));
    var counts = {};
    var totals = {};
    for (var i = 0; i + 1 < chars.length; i++) {
      var a = chars[i], b = chars[i + 1];
      counts[a] = counts[a] || {};
      counts[a][b] = (counts[a][b] || 0) + 1;
      totals[a] = (totals[a] || 0) + 1;
    }
    return {
      counts: counts,
      totals: totals,
      // 平滑後的條件機率 P(next | prev)
      prob: function (prev, next, vocabSize) {
        var v = vocabSize || 50;
        var c = counts[prev] && counts[prev][next] ? counts[prev][next] : 0;
        return (c + 0.1) / ((totals[prev] || 0) + 0.1 * v);
      },
      // bigram 模型在文字上的平均 NLL / perplexity（對照 RNN）
      perplexity: function (evalText, vocabSize) {
        var evalChars = Array.from(String(evalText));
        if (evalChars.length < 2) return Infinity;
        var nll = 0;
        for (var j = 0; j + 1 < evalChars.length; j++) {
          nll -= Math.log(this.prob(evalChars[j], evalChars[j + 1], vocabSize));
        }
        var avg = nll / (evalChars.length - 1);
        return { loss: avg, perplexity: Math.exp(avg), tokens: evalChars.length - 1 };
      }
    };
  }

  /* ============================================================
   * 十一、序列語言模型核心（CharRNN / WordRNN 共用）
   *   輸入：one-hot 或 embedding 查表
   *   主體：vanilla / gru / lstm cell（BPTT 訓練）
   *   輸出：線性層 -> softmax 預測下一個 token
   * ============================================================ */

  function createSequenceModel(config) {
    config = config || {};
    if (!config.vocab || !config.vocab.length) {
      throw new Error('createSequenceModel 需要非空 vocab');
    }
    var vocab = config.vocab.slice();
    var vocabSize = vocab.length;
    var hiddenSize = config.hiddenSize || 64;
    var embeddingDim = config.embeddingDim == null ? 32 : config.embeddingDim;
    var cellType = config.cellType || 'gru';
    var rng = createRng(config.seed == null ? 42 : config.seed);
    var inputSize = embeddingDim > 0 ? embeddingDim : vocabSize;

    var embedding = embeddingDim > 0
      ? makeParam('embedding', vocabSize, embeddingDim, rng,
          Math.sqrt(1 / Math.max(1, embeddingDim)))
      : null;
    var cell = createCell(cellType, inputSize, hiddenSize, rng, config);
    var Wout = makeParam('Wout', vocabSize, hiddenSize, rng);
    var bout = makeBias('bout', vocabSize, 0);

    var model = {
      mode: config.mode || 'char',
      vocab: vocab,
      index: vocabIndex(vocab),
      vocabSize: vocabSize,
      hiddenSize: hiddenSize,
      embeddingDim: embeddingDim,
      cellType: cell.type,
      cell: cell,
      embedding: embedding,
      Wout: Wout,
      bout: bout,
      rng: rng,
      clipNorm: config.clipNorm == null ? 5 : config.clipNorm,
      history: [],
      iteration: 0,
      config: {
        mode: config.mode || 'char',
        cellType: cell.type,
        hiddenSize: hiddenSize,
        embeddingDim: embeddingDim,
        seed: config.seed == null ? 42 : config.seed,
        clipNorm: config.clipNorm == null ? 5 : config.clipNorm,
        lr: config.lr == null ? 0.005 : config.lr
      }
    };
    model.optimizer = config.optimizer === 'sgd'
      ? createSgd({ lr: model.config.lr, momentum: config.momentum || 0.9 })
      : createAdam({ lr: model.config.lr, weightDecay: config.weightDecay || 0 });

    model.paramList = function () {
      var list = [];
      if (embedding) list.push(embedding);
      list = list.concat(cell.paramList());
      list.push(Wout);
      list.push(bout);
      return list;
    };

    model.paramCount = function () { return countParams(model.paramList()); };

    model.summary = function () {
      return {
        mode: model.mode,
        cellType: model.cellType,
        vocabSize: vocabSize,
        hiddenSize: hiddenSize,
        embeddingDim: embeddingDim,
        inputSize: inputSize,
        paramCount: model.paramCount(),
        iteration: model.iteration,
        historyLength: model.history.length
      };
    };

    // token id -> 輸入向量（embedding 列或 one-hot）
    model.inputVector = function (id) {
      if (!embedding) return oneHot(id, vocabSize);
      var out = new Array(embeddingDim);
      var base = id * embeddingDim;
      for (var i = 0; i < embeddingDim; i++) out[i] = embedding.data[base + i];
      return out;
    };

    // 兩個 token 的 embedding 餘弦相似度（one-hot 模式回傳 null）
    model.embeddingSimilarity = function (a, b) {
      if (!embedding) return null;
      var va = model.inputVector(a), vb = model.inputVector(b);
      var denom = vecNorm(va) * vecNorm(vb);
      return denom > 0 ? dot(va, vb) / denom : 0;
    };

    // 找與某 token embedding 最接近的鄰居
    model.nearestTokens = function (token, k) {
      if (!embedding) return [];
      var id = typeof token === 'number' ? token : model.index[token];
      if (id === undefined) return [];
      var scored = [];
      for (var i = 0; i < vocabSize; i++) {
        if (i === id) continue;
        scored.push({
          id: i, token: vocab[i],
          similarity: model.embeddingSimilarity(id, i)
        });
      }
      scored.sort(function (a, b) { return b.similarity - a.similarity; });
      return scored.slice(0, k || 5);
    };

    /*
     * 對一串 id 做 forward。
     * 回傳每步 logits / probs / hidden、cell cache 與最終 state。
     */
    model.forwardIds = function (ids, initState) {
      var xs = ids.map(function (id) { return model.inputVector(id); });
      var fwd = cell.forwardSequence(xs, initState);
      var logitsList = [], probsList = [];
      for (var t = 0; t < ids.length; t++) {
        var logits = matVec(Wout, fwd.hs[t], bout);
        logitsList.push(logits);
        probsList.push(softmax(logits));
      }
      return {
        xs: xs, hs: fwd.hs, caches: fwd.caches,
        logitsList: logitsList, probsList: probsList,
        finalState: fwd.finalState
      };
    };

    // 只算損失與正確率，不碰梯度（梯度檢查 / 評估用）
    model.lossOnWindow = function (inputIds, targetIds, initState) {
      var fwd = model.forwardIds(inputIds, initState);
      var totalLoss = 0, correct = 0;
      for (var t = 0; t < inputIds.length; t++) {
        totalLoss += crossEntropy(fwd.logitsList[t], targetIds[t]);
        if (argmax(fwd.logitsList[t]) === targetIds[t]) correct++;
      }
      var avg = inputIds.length ? totalLoss / inputIds.length : 0;
      return {
        loss: avg,
        perplexity: Math.exp(avg),
        accuracy: inputIds.length ? correct / inputIds.length : 0,
        forward: fwd
      };
    };

    /*
     * 計算梯度（BPTT）但不更新參數。
     * 梯度累加在各參數的 grad 欄位；呼叫前會先清零。
     */
    model.computeGrads = function (inputIds, targetIds, initState) {
      var params = model.paramList();
      zeroGrads(params);
      var fwd = model.forwardIds(inputIds, initState);
      var T = inputIds.length;
      var totalLoss = 0, correct = 0;
      var dhs = [];
      for (var t = 0; t < T; t++) {
        totalLoss += crossEntropy(fwd.logitsList[t], targetIds[t]);
        if (argmax(fwd.logitsList[t]) === targetIds[t]) correct++;
        // softmax + cross-entropy 的梯度：(p - onehot) / T
        var dlogits = fwd.probsList[t].slice();
        dlogits[targetIds[t]] -= 1;
        for (var i = 0; i < dlogits.length; i++) dlogits[i] /= T;
        outerAdd(Wout, dlogits, fwd.hs[t]);
        biasGradAdd(bout, dlogits);
        dhs.push(matVecTranspose(Wout, dlogits));
      }
      var back = cell.backwardSequence(dhs, fwd.caches);
      if (embedding) {
        for (var s = 0; s < T; s++) {
          var base = inputIds[s] * embeddingDim;
          var dx = back.dxs[s];
          for (var d = 0; d < embeddingDim; d++) {
            embedding.grad[base + d] += dx[d];
          }
        }
      }
      var avgLoss = T ? totalLoss / T : 0;
      return {
        loss: avgLoss,
        perplexity: Math.exp(avgLoss),
        accuracy: T ? correct / T : 0,
        gradNorm: gradNorm(params),
        dInitH: back.dInitH
      };
    };

    // 一步訓練：forward -> BPTT -> 梯度裁剪 -> Adam/SGD 更新
    model.trainStep = function (inputIds, targetIds, opts) {
      opts = opts || {};
      var result = model.computeGrads(inputIds, targetIds, opts.initState);
      var params = model.paramList();
      var clippedFrom = clipGradsByNorm(
        params, opts.clipNorm == null ? model.clipNorm : opts.clipNorm);
      model.optimizer.step(params, opts.lr);
      model.iteration += 1;
      result.gradNormBeforeClip = clippedFrom;
      result.iteration = model.iteration;
      return result;
    };

    /*
     * 在 id 序列上訓練：每步隨機抽視窗（種子化 RNG，可重現）。
     * opts: { iterations, seqLen, lr, schedule, logEvery, onLog,
     *         valIds, evalEvery, clipNorm }
     */
    model.trainOnIds = function (ids, opts) {
      opts = opts || {};
      var iterations = opts.iterations || 500;
      var seqLen = opts.seqLen || 25;
      var baseLr = opts.lr == null ? model.config.lr : opts.lr;
      var logEvery = opts.logEvery ||
        Math.max(1, Math.floor(iterations / 25));
      var smoothLoss = null;
      var startIteration = model.iteration;
      var last = null;
      for (var step = 1; step <= iterations; step++) {
        var win = sampleWindow(ids, seqLen, rng);
        var lr = learningRateAt(opts.schedule, baseLr, step, iterations);
        last = model.trainStep(win.input, win.target, {
          lr: lr, clipNorm: opts.clipNorm
        });
        smoothLoss = smoothLoss === null
          ? last.loss
          : 0.95 * smoothLoss + 0.05 * last.loss;
        if (step === 1 || step % logEvery === 0 || step === iterations) {
          var entry = {
            iteration: model.iteration,
            step: step,
            loss: last.loss,
            smoothLoss: smoothLoss,
            perplexity: Math.exp(smoothLoss),
            accuracy: last.accuracy,
            gradNorm: last.gradNormBeforeClip,
            lr: lr
          };
          if (opts.valIds && opts.valIds.length > 2 &&
              (step === iterations || step % (opts.evalEvery || logEvery) === 0)) {
            var val = model.evaluateIds(opts.valIds);
            entry.valLoss = val.loss;
            entry.valPerplexity = val.perplexity;
            entry.valAccuracy = val.accuracy;
          }
          model.history.push(entry);
          if (typeof opts.onLog === 'function') opts.onLog(entry);
        }
      }
      return {
        iterations: iterations,
        startIteration: startIteration,
        endIteration: model.iteration,
        finalLoss: last ? last.loss : null,
        smoothLoss: smoothLoss,
        history: model.history
      };
    };

    // 字元模式：直接用文字訓練
    model.trainText = function (text, opts) {
      var ids = encodeText(text, vocab, { index: model.index });
      return model.trainOnIds(ids, opts);
    };

    // 詞模式：直接用文字（自動 tokenize）訓練
    model.trainWords = function (text, opts) {
      var ids = encodeWords(text, vocab, { index: model.index });
      return model.trainOnIds(ids, opts);
    };

    /*
     * 評估一串 id 的平均 NLL / perplexity / next-token 正確率。
     * 逐 token 串流 forward，state 跨越整段文字（真正的 held-out 評估）。
     */
    model.evaluateIds = function (ids, opts) {
      opts = opts || {};
      if (!ids || ids.length < 2) {
        return { loss: Infinity, perplexity: Infinity, accuracy: 0, tokens: 0 };
      }
      var state = cell.zeroState();
      var totalLoss = 0, correct = 0, counted = 0;
      var warmup = opts.warmup || 0;
      for (var t = 0; t + 1 < ids.length; t++) {
        var step = cell.forwardStep(model.inputVector(ids[t]), state);
        state = step.state;
        if (t < warmup) continue;
        var logits = matVec(Wout, state.h, bout);
        totalLoss += crossEntropy(logits, ids[t + 1]);
        if (argmax(logits) === ids[t + 1]) correct++;
        counted++;
      }
      var avg = counted ? totalLoss / counted : Infinity;
      return {
        loss: avg,
        perplexity: Math.exp(avg),
        accuracy: counted ? correct / counted : 0,
        tokens: counted
      };
    };

    model.evaluateText = function (text, opts) {
      if (model.mode === 'word') {
        return model.evaluateIds(
          encodeWords(text, vocab, { index: model.index }), opts);
      }
      return model.evaluateIds(
        encodeText(text, vocab, { index: model.index }), opts);
    };

    // perplexity 的便捷別名（held-out 文字評估）
    model.perplexity = function (text, opts) {
      return model.evaluateText(text, opts).perplexity;
    };

    /*
     * 用 seed id 串暖機後逐 token 生成。
     * totalLength 為「含 seed 在內的總長度」。
     * opts: { temperature, topK, topP, strategy, repetitionPenalty }
     */
    model.generateIds = function (seedIds, totalLength, opts) {
      opts = opts || {};
      var length = Math.max(0, totalLength || 0);
      var ids = (seedIds || []).slice();
      if (!ids.length) {
        var startToken = model.index['\n'] !== undefined ? '\n'
          : model.index[' '] !== undefined ? ' ' : vocab[0];
        ids = [model.index[startToken] || 0];
      }
      if (ids.length >= length) return ids.slice(0, length);
      var state = cell.zeroState();
      var logits = null;
      var t;
      for (t = 0; t < ids.length; t++) {
        var warm = cell.forwardStep(model.inputVector(ids[t]), state);
        state = warm.state;
        logits = matVec(Wout, state.h, bout);
      }
      var sampleOpts = {
        strategy: opts.strategy,
        temperature: opts.temperature == null ? 0.8 : opts.temperature,
        topK: opts.topK,
        topP: opts.topP,
        repetitionPenalty: opts.repetitionPenalty,
        seenIds: ids.slice()
      };
      while (ids.length < length) {
        sampleOpts.seenIds = ids.slice();
        var nextId = sampleFromLogits(logits, sampleOpts, rng);
        ids.push(nextId);
        if (ids.length >= length) break;
        var step = cell.forwardStep(model.inputVector(nextId), state);
        state = step.state;
        logits = matVec(Wout, state.h, bout);
      }
      return ids;
    };

    // 只回傳新生成的部分（不含 seed）
    model.generateContinuationIds = function (seedIds, newLength, opts) {
      var seedLen = (seedIds || []).length || 1;
      var all = model.generateIds(seedIds, seedLen + (newLength || 0), opts);
      return all.slice(seedLen);
    };

    /*
     * 字元生成：generate(seedText, length, opts)
     * 回傳字串長度恰為 length（seed 計入總長），且只含詞彙表字元。
     * opts 也可直接傳數字當 temperature，或傳 {temperature, topK, topP}。
     */
    model.generate = function (seedText, length, opts) {
      if (typeof opts === 'number') opts = { temperature: opts };
      opts = opts || {};
      var total = length == null ? 100 : length;
      if (model.mode === 'word') {
        var seedWordIds = seedText
          ? encodeWords(seedText, vocab, { index: model.index }) : [];
        var wordIds = model.generateIds(seedWordIds, total, opts);
        return decodeWordIds(wordIds, vocab);
      }
      var seedIds = seedText
        ? encodeText(seedText, vocab, { index: model.index }) : [];
      var ids = model.generateIds(seedIds, total, opts);
      return decodeIds(ids, vocab);
    };

    // 詞級生成：回傳 {text, tokens}，tokens 長度恰為 length
    model.generateWords = function (seedText, length, opts) {
      if (typeof opts === 'number') opts = { temperature: opts };
      var seedIds = seedText
        ? encodeWords(seedText, vocab, { index: model.index }) : [];
      var ids = model.generateIds(seedIds, length == null ? 30 : length, opts || {});
      var tokens = ids.map(function (id) { return vocab[id]; });
      return { text: detokenizeWords(tokens), tokens: tokens, ids: ids };
    };

    // 給定前綴，預測下一個 token 的前 k 名機率
    model.predictNext = function (seed, k, opts) {
      var seedIds;
      if (Array.isArray(seed)) seedIds = seed.slice();
      else if (model.mode === 'word') {
        seedIds = encodeWords(seed || '', vocab, { index: model.index });
      } else {
        seedIds = encodeText(seed || '', vocab, { index: model.index });
      }
      if (!seedIds.length) seedIds = [0];
      var fwd = model.forwardIds(seedIds);
      var logits = fwd.logitsList[fwd.logitsList.length - 1];
      var dist = samplingDistribution(logits, opts || {});
      return dist.top.slice(0, k || 5).map(function (entry) {
        return {
          id: entry.index,
          token: vocab[entry.index],
          prob: entry.value,
          logit: logits[entry.index]
        };
      });
    };

    // 訓練歷史摘要：起始/最佳/最終損失與改善幅度
    model.historySummary = function () {
      if (!model.history.length) return null;
      var first = model.history[0];
      var lastEntry = model.history[model.history.length - 1];
      var best = model.history.reduce(function (a, b) {
        return b.smoothLoss < a.smoothLoss ? b : a;
      });
      return {
        entries: model.history.length,
        firstLoss: first.smoothLoss,
        bestLoss: best.smoothLoss,
        bestIteration: best.iteration,
        finalLoss: lastEntry.smoothLoss,
        finalPerplexity: lastEntry.perplexity,
        improvement: first.smoothLoss - lastEntry.smoothLoss,
        improvementRatio: first.smoothLoss > 0
          ? (first.smoothLoss - lastEntry.smoothLoss) / first.smoothLoss : 0
      };
    };

    return model;
  }

  /* ---------- CharRNN / WordRNN 工廠 ---------- */

  /*
   * 建立字元級模型。
   * createCharRNN(text, opts) 或 createCharRNN({corpus:'tang', ...})
   * opts: cellType, hiddenSize, embeddingDim, seed, lr, clipNorm,
   *       maxVocab, minCount, vocab（自備詞彙表）
   */
  function createCharRNN(textOrOpts, opts) {
    var text = null;
    if (typeof textOrOpts === 'string') {
      text = textOrOpts;
    } else if (textOrOpts && typeof textOrOpts === 'object') {
      opts = textOrOpts;
      if (opts.corpus) text = corpusText(opts.corpus, opts.repeat || 1);
      else if (opts.text) text = opts.text;
    }
    opts = opts || {};
    var vocab = opts.vocab;
    if (!vocab) {
      if (!text) throw new Error('createCharRNN 需要 text、corpus 或 vocab');
      vocab = buildCharVocab(text, opts).vocab;
    }
    var model = createSequenceModel({
      mode: 'char',
      vocab: vocab,
      cellType: opts.cellType || 'gru',
      hiddenSize: opts.hiddenSize || 64,
      embeddingDim: opts.embeddingDim == null ? 32 : opts.embeddingDim,
      seed: opts.seed,
      lr: opts.lr,
      clipNorm: opts.clipNorm,
      optimizer: opts.optimizer,
      weightDecay: opts.weightDecay
    });
    model.corpusText = text;
    return model;
  }

  // 建立詞級模型（token 詞彙表，含 <unk>）
  function createWordRNN(textOrOpts, opts) {
    var text = null;
    if (typeof textOrOpts === 'string') {
      text = textOrOpts;
    } else if (textOrOpts && typeof textOrOpts === 'object') {
      opts = textOrOpts;
      if (opts.corpus) text = corpusText(opts.corpus, opts.repeat || 1);
      else if (opts.text) text = opts.text;
    }
    opts = opts || {};
    var vocab = opts.vocab;
    if (!vocab) {
      if (!text) throw new Error('createWordRNN 需要 text、corpus 或 vocab');
      vocab = buildWordVocab(text, opts).vocab;
    }
    var model = createSequenceModel({
      mode: 'word',
      vocab: vocab,
      cellType: opts.cellType || 'gru',
      hiddenSize: opts.hiddenSize || 64,
      embeddingDim: opts.embeddingDim == null ? 32 : opts.embeddingDim,
      seed: opts.seed,
      lr: opts.lr,
      clipNorm: opts.clipNorm,
      optimizer: opts.optimizer,
      weightDecay: opts.weightDecay
    });
    model.corpusText = text;
    return model;
  }

  /*
   * 一鍵訓練 CharRNN：切分 held-out、訓練、評估、生成範例。
   * 回傳 {model, trainResult, heldOut, sample, stats}
   */
  function trainCharRNN(textOrCorpus, opts) {
    opts = opts || {};
    var text;
    if (CORPORA[textOrCorpus]) text = corpusText(textOrCorpus, opts.repeat || 3);
    else text = String(textOrCorpus);
    var model = createCharRNN(text, opts);
    var ids = encodeText(text, model.vocab, { index: model.index });
    var split = splitSequence(ids, opts.valRatio == null ? 0.1 : opts.valRatio);
    var trainResult = model.trainOnIds(split.train, {
      iterations: opts.iterations || 600,
      seqLen: opts.seqLen || 25,
      lr: opts.lr,
      schedule: opts.schedule,
      logEvery: opts.logEvery,
      onLog: opts.onLog,
      valIds: opts.evaluateVal === false ? null : split.val
    });
    var heldOut = model.evaluateIds(split.val);
    var seedText = opts.seedText || Array.from(text).slice(0, 4).join('');
    var sample = model.generate(seedText, opts.sampleLength || 120, {
      temperature: opts.temperature == null ? 0.8 : opts.temperature,
      topK: opts.topK,
      topP: opts.topP
    });
    return {
      model: model,
      trainResult: trainResult,
      heldOut: heldOut,
      sample: sample,
      stats: corpusStats(text),
      summary: model.summary(),
      historySummary: model.historySummary()
    };
  }

  // 一鍵訓練 WordRNN（詞級）
  function trainWordRNN(textOrCorpus, opts) {
    opts = opts || {};
    var text;
    if (CORPORA[textOrCorpus]) text = corpusText(textOrCorpus, opts.repeat || 5);
    else text = String(textOrCorpus);
    var model = createWordRNN(text, opts);
    var ids = encodeWords(text, model.vocab, { index: model.index });
    var split = splitSequence(ids, opts.valRatio == null ? 0.1 : opts.valRatio);
    var trainResult = model.trainOnIds(split.train, {
      iterations: opts.iterations || 600,
      seqLen: opts.seqLen || 12,
      lr: opts.lr,
      schedule: opts.schedule,
      logEvery: opts.logEvery,
      onLog: opts.onLog,
      valIds: opts.evaluateVal === false ? null : split.val
    });
    return {
      model: model,
      trainResult: trainResult,
      heldOut: model.evaluateIds(split.val),
      sample: model.generateWords(opts.seedText || '', opts.sampleLength || 30, {
        temperature: opts.temperature == null ? 0.8 : opts.temperature,
        topK: opts.topK,
        topP: opts.topP
      }),
      stats: corpusStats(text),
      summary: model.summary(),
      historySummary: model.historySummary()
    };
  }

  /* ---------- 序列化 / 反序列化 ---------- */

  function serializeParam(param) {
    return {
      name: param.name,
      rows: param.rows,
      cols: param.cols,
      data: param.data.slice()
    };
  }

  // 把訓練好的模型存成純 JSON 物件（含詞彙表、設定、歷史）
  function serializeModel(model) {
    var params = {};
    model.paramList().forEach(function (param) {
      params[param.name] = serializeParam(param);
    });
    return {
      format: 'kavalan-rnn',
      version: 1,
      mode: model.mode,
      cellType: model.cellType,
      vocab: model.vocab.slice(),
      hiddenSize: model.hiddenSize,
      embeddingDim: model.embeddingDim,
      clipNorm: model.clipNorm,
      iteration: model.iteration,
      rngState: model.rng.getState(),
      optimizerT: model.optimizer.t,
      config: model.config,
      history: model.history.slice(),
      params: params
    };
  }

  function serializeModelToJson(model, pretty) {
    return JSON.stringify(serializeModel(model), null, pretty ? 2 : 0);
  }

  // 從 serializeModel 的物件（或 JSON 字串）還原模型
  function deserializeModel(data) {
    var obj = typeof data === 'string' ? JSON.parse(data) : data;
    if (!obj || obj.format !== 'kavalan-rnn') {
      throw new Error('不是 kavalan-rnn 格式的模型資料');
    }
    var model = createSequenceModel({
      mode: obj.mode,
      vocab: obj.vocab,
      cellType: obj.cellType,
      hiddenSize: obj.hiddenSize,
      embeddingDim: obj.embeddingDim,
      clipNorm: obj.clipNorm,
      seed: obj.config && obj.config.seed,
      lr: obj.config && obj.config.lr
    });
    model.paramList().forEach(function (param) {
      var saved = obj.params[param.name];
      if (!saved) throw new Error('模型資料缺少參數：' + param.name);
      if (saved.rows !== param.rows || saved.cols !== param.cols ||
          saved.data.length !== param.data.length) {
        throw new Error('參數形狀不符：' + param.name);
      }
      param.data = saved.data.slice();
      param.grad = zeros(param.data.length);
      param.m = zeros(param.data.length);
      param.v = zeros(param.data.length);
    });
    model.iteration = obj.iteration || 0;
    model.history = (obj.history || []).slice();
    if (obj.rngState != null) model.rng.setState(obj.rngState);
    if (obj.optimizerT != null) model.optimizer.t = obj.optimizerT;
    return model;
  }

  /* ---------- 梯度檢查（數值微分 vs BPTT 解析梯度） ---------- */

  /*
   * 對隨機挑選的若干參數元素做中心差分，與 computeGrads 的
   * 解析梯度比較。回傳最大相對誤差；正確實作應 < 1e-4 左右。
   */
  function gradientCheck(model, inputIds, targetIds, opts) {
    opts = opts || {};
    var rng = createRng(opts.seed == null ? 7 : opts.seed);
    var eps = opts.eps || 1e-5;
    var checks = opts.checks || 12;
    model.computeGrads(inputIds, targetIds);
    var params = model.paramList();
    var results = [];
    var maxRelError = 0;
    for (var c = 0; c < checks; c++) {
      var param = params[rng.int(0, params.length - 1)];
      var idx = rng.int(0, param.data.length - 1);
      var analytic = param.grad[idx];
      var original = param.data[idx];
      param.data[idx] = original + eps;
      var lossPlus = model.lossOnWindow(inputIds, targetIds).loss;
      param.data[idx] = original - eps;
      var lossMinus = model.lossOnWindow(inputIds, targetIds).loss;
      param.data[idx] = original;
      var numeric = (lossPlus - lossMinus) / (2 * eps);
      var denom = Math.max(1e-8, Math.abs(analytic) + Math.abs(numeric));
      var relError = Math.abs(analytic - numeric) / denom;
      if (relError > maxRelError) maxRelError = relError;
      results.push({
        param: param.name, index: idx,
        analytic: analytic, numeric: numeric, relError: relError
      });
    }
    return { maxRelError: maxRelError, results: results, passed: maxRelError < 1e-3 };
  }

  // 比較三種 cell 在同一語料上的訓練表現（小規模實驗工具）
  function compareCells(text, opts) {
    opts = opts || {};
    var types = opts.cellTypes || ['vanilla', 'gru', 'lstm'];
    var rows = [];
    types.forEach(function (type) {
      var result = trainCharRNN(text, {
        cellType: type,
        hiddenSize: opts.hiddenSize || 32,
        embeddingDim: opts.embeddingDim == null ? 16 : opts.embeddingDim,
        iterations: opts.iterations || 300,
        seqLen: opts.seqLen || 20,
        seed: opts.seed == null ? 42 : opts.seed,
        lr: opts.lr || 0.008,
        sampleLength: opts.sampleLength || 60,
        seedText: opts.seedText
      });
      rows.push({
        cellType: type,
        paramCount: result.model.paramCount(),
        finalLoss: result.historySummary.finalLoss,
        heldOutPerplexity: result.heldOut.perplexity,
        heldOutAccuracy: result.heldOut.accuracy,
        sample: result.sample
      });
    });
    rows.sort(function (a, b) { return a.heldOutPerplexity - b.heldOutPerplexity; });
    return rows;
  }

  /* ============================================================
   * 十二、Seq2Seq-lite：copy / reverse / sort 任務
   * 編碼器讀入符號序列，最終 hidden 當作解碼器初始狀態；
   * 解碼器以 <bos> 起步，teacher forcing 訓練，貪婪解碼推論。
   * 兩端共用同一份 embedding，梯度同時回流到編/解碼器。
   * ============================================================ */

  var SEQ2SEQ_TASKS = {
    copy: {
      name: '複製（copy）',
      transform: function (seq) { return seq.slice(); }
    },
    reverse: {
      name: '反轉（reverse）',
      transform: function (seq) { return seq.slice().reverse(); }
    },
    sort: {
      name: '排序（sort）',
      transform: function (seq) { return seq.slice().sort(); }
    },
    rotate: {
      name: '左旋轉一格（rotate）',
      transform: function (seq) {
        return seq.length ? seq.slice(1).concat(seq[0]) : seq.slice();
      }
    }
  };

  function seq2seqTarget(task, seq) {
    var spec = SEQ2SEQ_TASKS[task];
    if (!spec) throw new Error('未知的 seq2seq 任務：' + task);
    return spec.transform(seq);
  }

  // 產生一批隨機符號序列（字串形式，方便顯示）
  function makeSeq2SeqDataset(opts) {
    opts = opts || {};
    var rng = createRng(opts.seed == null ? 99 : opts.seed);
    var symbols = opts.symbols || 'abcde';
    var count = opts.count || 200;
    var minLen = opts.minLen || 3;
    var maxLen = opts.maxLen || 6;
    var task = opts.task || 'reverse';
    var data = [];
    for (var i = 0; i < count; i++) {
      var len = rng.int(minLen, maxLen);
      var seq = '';
      for (var j = 0; j < len; j++) seq += symbols[rng.int(0, symbols.length - 1)];
      data.push({ input: seq, target: seq2seqTarget(task, seq.split('')).join('') });
    }
    return data;
  }

  function createSeq2Seq(opts) {
    opts = opts || {};
    var symbols = (opts.symbols || 'abcde').split('');
    var vocab = ['<bos>', '<eos>'].concat(symbols);
    var vocabSize = vocab.length;
    var hiddenSize = opts.hiddenSize || 48;
    var embeddingDim = opts.embeddingDim || 24;
    var cellType = opts.cellType || 'gru';
    var rng = createRng(opts.seed == null ? 123 : opts.seed);
    var embedding = makeParam('embedding', vocabSize, embeddingDim, rng,
      Math.sqrt(1 / embeddingDim));
    var encoder = createCell(cellType, embeddingDim, hiddenSize, rng, opts);
    var decoder = createCell(cellType, embeddingDim, hiddenSize, rng, opts);
    var Wout = makeParam('Wout', vocabSize, hiddenSize, rng);
    var bout = makeBias('bout', vocabSize, 0);
    var index = vocabIndex(vocab);
    var bosId = index['<bos>'];
    var eosId = index['<eos>'];

    var model = {
      task: opts.task || 'reverse',
      symbols: symbols,
      vocab: vocab,
      index: index,
      hiddenSize: hiddenSize,
      embeddingDim: embeddingDim,
      cellType: encoder.type,
      embedding: embedding,
      encoder: encoder,
      decoder: decoder,
      Wout: Wout,
      bout: bout,
      rng: rng,
      clipNorm: opts.clipNorm == null ? 5 : opts.clipNorm,
      history: [],
      iteration: 0,
      optimizer: createAdam({ lr: opts.lr == null ? 0.008 : opts.lr })
    };

    model.paramList = function () {
      return [embedding]
        .concat(encoder.paramList())
        .concat(decoder.paramList())
        .concat([Wout, bout]);
    };
    model.paramCount = function () { return countParams(model.paramList()); };

    function embed(id) {
      var out = new Array(embeddingDim);
      var base = id * embeddingDim;
      for (var i = 0; i < embeddingDim; i++) out[i] = embedding.data[base + i];
      return out;
    }
    model.embed = embed;

    function encodeIds(ids) {
      var xs = ids.map(embed);
      return encoder.forwardSequence(xs);
    }
    model.encodeIds = encodeIds;

    /*
     * Teacher-forcing forward：
     * 解碼器輸入 = [<bos>, target[0], ..., target[n-1]]
     * 解碼器目標 = [target[0], ..., target[n-1], <eos>]
     */
    model.forwardPair = function (inputIds, targetIds) {
      var enc = encodeIds(inputIds);
      var decInputs = [bosId].concat(targetIds);
      var decTargets = targetIds.concat([eosId]);
      var decXs = decInputs.map(embed);
      var initState = encoder.type === 'lstm'
        ? { h: cloneVec(enc.finalState.h), c: cloneVec(enc.finalState.c) }
        : { h: cloneVec(enc.finalState.h) };
      var dec = decoder.forwardSequence(decXs, initState);
      var logitsList = dec.hs.map(function (h) { return matVec(Wout, h, bout); });
      return {
        enc: enc, dec: dec, decInputs: decInputs,
        decTargets: decTargets, logitsList: logitsList
      };
    };

    // 一步訓練（完整 BPTT：解碼器 -> 編碼器 -> 共用 embedding）
    model.trainStep = function (inputIds, targetIds, stepOpts) {
      stepOpts = stepOpts || {};
      var params = model.paramList();
      zeroGrads(params);
      var fwd = model.forwardPair(inputIds, targetIds);
      var T = fwd.decTargets.length;
      var totalLoss = 0, correct = 0;
      var dhs = [];
      for (var t = 0; t < T; t++) {
        var probs = softmax(fwd.logitsList[t]);
        totalLoss += crossEntropy(fwd.logitsList[t], fwd.decTargets[t]);
        if (argmax(fwd.logitsList[t]) === fwd.decTargets[t]) correct++;
        var dlogits = probs.slice();
        dlogits[fwd.decTargets[t]] -= 1;
        for (var i = 0; i < dlogits.length; i++) dlogits[i] /= T;
        outerAdd(Wout, dlogits, fwd.dec.hs[t]);
        biasGradAdd(bout, dlogits);
        dhs.push(matVecTranspose(Wout, dlogits));
      }
      // 解碼器 BPTT；dInitH / dInitC 是傳給編碼器最終狀態的梯度
      var decBack = decoder.backwardSequence(dhs, fwd.dec.caches);
      // 編碼器 BPTT：只有最後一步接收來自解碼器的梯度
      var encDhs = inputIds.map(function () { return zeros(hiddenSize); });
      var encBack = encoder.backwardSequence(encDhs, fwd.enc.caches, {
        dFinalH: decBack.dInitH,
        dFinalC: decBack.dInitC
      });
      // 共用 embedding 的梯度：編碼端 + 解碼端
      var s, d;
      for (s = 0; s < inputIds.length; s++) {
        var baseIn = inputIds[s] * embeddingDim;
        for (d = 0; d < embeddingDim; d++) {
          embedding.grad[baseIn + d] += encBack.dxs[s][d];
        }
      }
      for (s = 0; s < fwd.decInputs.length; s++) {
        var baseDec = fwd.decInputs[s] * embeddingDim;
        for (d = 0; d < embeddingDim; d++) {
          embedding.grad[baseDec + d] += decBack.dxs[s][d];
        }
      }
      var gradNormBefore = clipGradsByNorm(params, model.clipNorm);
      model.optimizer.step(params, stepOpts.lr);
      model.iteration += 1;
      var avgLoss = totalLoss / T;
      return {
        loss: avgLoss,
        perplexity: Math.exp(avgLoss),
        accuracy: correct / T,
        gradNorm: gradNormBefore,
        iteration: model.iteration
      };
    };

    function toIds(str) {
      return String(str).split('').map(function (ch) {
        var id = index[ch];
        if (id === undefined) throw new Error('符號不在詞彙表內：' + ch);
        return id;
      });
    }
    model.toIds = toIds;

    // 貪婪解碼：直到輸出 <eos> 或達最大長度
    model.predictIds = function (inputIds, maxLen) {
      var enc = encodeIds(inputIds);
      var state = encoder.type === 'lstm'
        ? { h: cloneVec(enc.finalState.h), c: cloneVec(enc.finalState.c) }
        : { h: cloneVec(enc.finalState.h) };
      var current = bosId;
      var outIds = [];
      var limit = maxLen || (inputIds.length + 4);
      var stepProbs = [];
      for (var t = 0; t < limit; t++) {
        var step = decoder.forwardStep(embed(current), state);
        state = step.state;
        var logits = matVec(Wout, state.h, bout);
        var probs = softmax(logits);
        var next = argmax(logits);
        stepProbs.push({ id: next, token: vocab[next], prob: probs[next] });
        if (next === eosId) break;
        outIds.push(next);
        current = next;
      }
      return { ids: outIds, steps: stepProbs, encoderHs: enc.hs };
    };

    model.predict = function (input, maxLen) {
      var result = model.predictIds(toIds(input), maxLen);
      return result.ids.map(function (id) { return vocab[id]; }).join('');
    };

    // 在資料集上評估：整串正確率與字元正確率
    model.evaluate = function (dataset) {
      var exact = 0, charCorrect = 0, charTotal = 0;
      var examples = [];
      dataset.forEach(function (pair) {
        var predicted = model.predict(pair.input);
        var ok = predicted === pair.target;
        if (ok) exact++;
        var n = Math.max(predicted.length, pair.target.length);
        for (var i = 0; i < n; i++) {
          charTotal++;
          if (predicted[i] === pair.target[i]) charCorrect++;
        }
        if (examples.length < 8) {
          examples.push({
            input: pair.input, target: pair.target,
            predicted: predicted, correct: ok
          });
        }
      });
      return {
        exactAccuracy: dataset.length ? exact / dataset.length : 0,
        charAccuracy: charTotal ? charCorrect / charTotal : 0,
        total: dataset.length,
        examples: examples
      };
    };

    /*
     * 訓練迴圈：每步從資料集隨機抽一對（或即時生成新序列，
     * 避免過擬合固定資料集）。opts: {iterations, lr, logEvery,
     * onLog, dataset, minLen, maxLen, freshSamples}
     */
    model.train = function (trainOpts) {
      trainOpts = trainOpts || {};
      var iterations = trainOpts.iterations || 1500;
      var logEvery = trainOpts.logEvery ||
        Math.max(1, Math.floor(iterations / 20));
      var dataset = trainOpts.dataset || null;
      var smoothLoss = null, smoothAcc = null, last = null;
      for (var step = 1; step <= iterations; step++) {
        var pair;
        if (dataset && !trainOpts.freshSamples) {
          pair = dataset[rng.int(0, dataset.length - 1)];
        } else {
          var len = rng.int(trainOpts.minLen || 3, trainOpts.maxLen || 6);
          var seq = '';
          for (var j = 0; j < len; j++) {
            seq += symbols[rng.int(0, symbols.length - 1)];
          }
          pair = {
            input: seq,
            target: seq2seqTarget(model.task, seq.split('')).join('')
          };
        }
        var lr = learningRateAt(
          trainOpts.schedule, trainOpts.lr || model.optimizer.lr, step, iterations);
        last = model.trainStep(toIds(pair.input), toIds(pair.target), { lr: lr });
        smoothLoss = smoothLoss === null
          ? last.loss : 0.97 * smoothLoss + 0.03 * last.loss;
        smoothAcc = smoothAcc === null
          ? last.accuracy : 0.97 * smoothAcc + 0.03 * last.accuracy;
        if (step === 1 || step % logEvery === 0 || step === iterations) {
          var entry = {
            iteration: model.iteration, step: step,
            loss: last.loss, smoothLoss: smoothLoss,
            accuracy: last.accuracy, smoothAccuracy: smoothAcc,
            gradNorm: last.gradNorm, lr: lr
          };
          model.history.push(entry);
          if (typeof trainOpts.onLog === 'function') trainOpts.onLog(entry);
        }
      }
      return {
        iterations: iterations,
        finalLoss: last ? last.loss : null,
        smoothLoss: smoothLoss,
        smoothAccuracy: smoothAcc,
        history: model.history
      };
    };

    return model;
  }

  // 一鍵 seq2seq 實驗：建模、訓練、在新鮮測試集上評估
  function trainSeq2SeqDemo(opts) {
    opts = opts || {};
    var model = createSeq2Seq(opts);
    var trainResult = model.train({
      iterations: opts.iterations || 2000,
      lr: opts.lr,
      logEvery: opts.logEvery,
      onLog: opts.onLog,
      minLen: opts.minLen,
      maxLen: opts.maxLen,
      schedule: opts.schedule
    });
    var testSet = makeSeq2SeqDataset({
      task: model.task,
      symbols: model.symbols.join(''),
      count: opts.testCount || 100,
      minLen: opts.minLen || 3,
      maxLen: opts.maxLen || 6,
      seed: (opts.seed == null ? 123 : opts.seed) + 777
    });
    return {
      model: model,
      trainResult: trainResult,
      evaluation: model.evaluate(testSet),
      testSet: testSet
    };
  }

  /* ============================================================
   * 十三、時間序列預測：RNN 迴歸、基準線、異常分數
   * ============================================================ */

  // 純正弦序列（可加相位/振幅/偏移）
  function generateSineSeries(opts) {
    opts = opts || {};
    var length = opts.length || 240;
    var period = opts.period || 24;
    var amplitude = opts.amplitude == null ? 1 : opts.amplitude;
    var phase = opts.phase || 0;
    var offset = opts.offset || 0;
    var series = [];
    for (var t = 0; t < length; t++) {
      series.push(offset + amplitude * Math.sin(2 * Math.PI * t / period + phase));
    }
    return series;
  }

  // 趨勢 + 季節 + 噪聲的合成序列（示意資料）
  function generateNoisySeries(opts) {
    opts = opts || {};
    var rng = createRng(opts.seed == null ? 2024 : opts.seed);
    var length = opts.length || 300;
    var period = opts.period || 24;
    var trend = opts.trend == null ? 0.002 : opts.trend;
    var noise = opts.noise == null ? 0.08 : opts.noise;
    var level = opts.level == null ? 10 : opts.level;
    var series = [];
    for (var t = 0; t < length; t++) {
      var seasonal = Math.sin(2 * Math.PI * t / period) +
        0.4 * Math.sin(2 * Math.PI * t / (period / 2) + 1.1);
      series.push(level + trend * t + seasonal + rng.gaussian() * noise);
    }
    return series;
  }

  // 隨機漫步序列（示意）
  function generateRandomWalk(opts) {
    opts = opts || {};
    var rng = createRng(opts.seed == null ? 555 : opts.seed);
    var length = opts.length || 200;
    var stepStd = opts.stepStd || 0.3;
    var drift = opts.drift || 0;
    var value = opts.start == null ? 100 : opts.start;
    var series = [value];
    for (var t = 1; t < length; t++) {
      value += drift + rng.gaussian() * stepStd;
      series.push(value);
    }
    return series;
  }

  // z-score 正規化（用訓練段統計量，避免資訊洩漏）
  function normalizeSeries(series, stats) {
    var mean = stats ? stats.mean : vecMean(series);
    var std = stats ? stats.std : (vecStd(series) || 1);
    if (std === 0) std = 1;
    return {
      values: series.map(function (v) { return (v - mean) / std; }),
      mean: mean,
      std: std,
      denormalize: function (v) { return v * std + mean; }
    };
  }

  // 滑動視窗：X 為過去 window 步，y 為下一步（或 horizon 步）
  function makeSeriesWindows(series, window, horizon) {
    var h = horizon || 1;
    var windows = [];
    for (var s = 0; s + window + h - 1 < series.length; s++) {
      windows.push({
        x: series.slice(s, s + window),
        y: h === 1 ? series[s + window] : series.slice(s + window, s + window + h),
        start: s
      });
    }
    return windows;
  }

  function meanAbsoluteError(actual, predicted) {
    var n = Math.min(actual.length, predicted.length);
    if (!n) return NaN;
    var s = 0;
    for (var i = 0; i < n; i++) s += Math.abs(actual[i] - predicted[i]);
    return s / n;
  }

  function rootMeanSquareError(actual, predicted) {
    var n = Math.min(actual.length, predicted.length);
    if (!n) return NaN;
    var s = 0;
    for (var i = 0; i < n; i++) {
      var d = actual[i] - predicted[i];
      s += d * d;
    }
    return Math.sqrt(s / n);
  }

  function meanAbsolutePercentageError(actual, predicted) {
    var n = Math.min(actual.length, predicted.length);
    var s = 0, counted = 0;
    for (var i = 0; i < n; i++) {
      if (Math.abs(actual[i]) < 1e-6) continue;
      s += Math.abs((actual[i] - predicted[i]) / actual[i]);
      counted++;
    }
    return counted ? (s / counted) * 100 : NaN;
  }

  // R² 決定係數
  function rSquared(actual, predicted) {
    var mean = vecMean(actual);
    var ssRes = 0, ssTot = 0;
    for (var i = 0; i < actual.length; i++) {
      ssRes += Math.pow(actual[i] - predicted[i], 2);
      ssTot += Math.pow(actual[i] - mean, 2);
    }
    return ssTot === 0 ? 0 : 1 - ssRes / ssTot;
  }

  function regressionMetrics(actual, predicted) {
    return {
      mae: meanAbsoluteError(actual, predicted),
      rmse: rootMeanSquareError(actual, predicted),
      mape: meanAbsolutePercentageError(actual, predicted),
      r2: rSquared(actual, predicted),
      count: Math.min(actual.length, predicted.length)
    };
  }

  // 基準線：naive（用最後值預測下一步）與 seasonal naive
  function naiveForecast(series, window, horizon) {
    var h = horizon || 1;
    var windows = makeSeriesWindows(series, window, h);
    var actual = [], predicted = [];
    windows.forEach(function (w) {
      var last = w.x[w.x.length - 1];
      if (h === 1) {
        actual.push(w.y);
        predicted.push(last);
      } else {
        for (var i = 0; i < h; i++) {
          actual.push(w.y[i]);
          predicted.push(last);
        }
      }
    });
    return { actual: actual, predicted: predicted, metrics: regressionMetrics(actual, predicted) };
  }

  function seasonalNaiveForecast(series, window, period) {
    // 直接以 series[t - period] 預測 series[t]，不受視窗長度限制
    var actual = [], predicted = [];
    for (var t = window; t < series.length; t++) {
      predicted.push(t - period >= 0 ? series[t - period] : series[t - 1]);
      actual.push(series[t]);
    }
    return { actual: actual, predicted: predicted, metrics: regressionMetrics(actual, predicted) };
  }

  // 移動平均基準線
  function movingAverageForecast(series, window, maWindow) {
    var windows = makeSeriesWindows(series, window, 1);
    var actual = [], predicted = [];
    windows.forEach(function (w) {
      var tail = w.x.slice(-(maWindow || 5));
      predicted.push(vecMean(tail));
      actual.push(w.y);
    });
    return { actual: actual, predicted: predicted, metrics: regressionMetrics(actual, predicted) };
  }

  /*
   * RNN 時間序列模型：每步輸入單一數值（正規化後），
   * 最終 hidden 經線性層輸出下一步預測值。MSE 損失 + BPTT。
   */
  function createTimeSeriesModel(opts) {
    opts = opts || {};
    var hiddenSize = opts.hiddenSize || 32;
    var rng = createRng(opts.seed == null ? 31 : opts.seed);
    var cell = createCell(opts.cellType || 'gru', 1, hiddenSize, rng, opts);
    var Wout = makeParam('Wout', 1, hiddenSize, rng);
    var bout = makeBias('bout', 1, 0);
    var model = {
      cell: cell,
      cellType: cell.type,
      hiddenSize: hiddenSize,
      window: opts.window || 12,
      Wout: Wout,
      bout: bout,
      rng: rng,
      clipNorm: opts.clipNorm == null ? 5 : opts.clipNorm,
      history: [],
      iteration: 0,
      normMean: 0,
      normStd: 1,
      optimizer: createAdam({ lr: opts.lr == null ? 0.01 : opts.lr })
    };

    model.paramList = function () {
      return cell.paramList().concat([Wout, bout]);
    };
    model.paramCount = function () { return countParams(model.paramList()); };

    // 輸入一串正規化數值，回傳下一步預測（正規化尺度）
    model.predictNormalized = function (xs) {
      var inputs = xs.map(function (v) { return [v]; });
      var fwd = cell.forwardSequence(inputs);
      return matVec(Wout, fwd.finalState.h, bout)[0];
    };

    // 一步訓練：單一視窗的 MSE
    model.trainStep = function (xs, target, stepOpts) {
      stepOpts = stepOpts || {};
      var params = model.paramList();
      zeroGrads(params);
      var inputs = xs.map(function (v) { return [v]; });
      var fwd = cell.forwardSequence(inputs);
      var lastH = fwd.finalState.h;
      var prediction = matVec(Wout, lastH, bout)[0];
      var error = prediction - target;
      var loss = error * error;
      var dPred = 2 * error;
      outerAdd(Wout, [dPred], lastH);
      biasGradAdd(bout, [dPred]);
      var dLastH = matVecTranspose(Wout, [dPred]);
      var dhs = xs.map(function () { return zeros(hiddenSize); });
      cell.backwardSequence(dhs, fwd.caches, { dFinalH: dLastH });
      var gradNormBefore = clipGradsByNorm(params, model.clipNorm);
      model.optimizer.step(params, stepOpts.lr);
      model.iteration += 1;
      return {
        loss: loss, prediction: prediction,
        error: error, gradNorm: gradNormBefore
      };
    };

    /*
     * 訓練：以 epoch 為單位掃過所有視窗（每 epoch 洗牌）。
     * series 為原始尺度；內部以訓練段統計量正規化。
     */
    model.train = function (series, trainOpts) {
      trainOpts = trainOpts || {};
      var window = trainOpts.window || model.window;
      model.window = window;
      var splitAt = trainOpts.splitAt ||
        Math.floor(series.length * (trainOpts.trainRatio || 0.8));
      var trainPart = series.slice(0, splitAt);
      var norm = normalizeSeries(trainPart);
      model.normMean = norm.mean;
      model.normStd = norm.std;
      var normalizedAll = normalizeSeries(series, norm).values;
      var windows = makeSeriesWindows(normalizedAll.slice(0, splitAt), window, 1);
      var epochs = trainOpts.epochs || 60;
      var baseLr = trainOpts.lr || model.optimizer.lr;
      for (var epoch = 1; epoch <= epochs; epoch++) {
        var order = windows.slice();
        rng.shuffle(order);
        var epochLoss = 0;
        var lr = learningRateAt(trainOpts.schedule, baseLr, epoch, epochs);
        for (var i = 0; i < order.length; i++) {
          var res = model.trainStep(order[i].x, order[i].y, { lr: lr });
          epochLoss += res.loss;
        }
        var entry = {
          epoch: epoch,
          loss: windows.length ? epochLoss / windows.length : 0,
          lr: lr
        };
        model.history.push(entry);
        if (typeof trainOpts.onLog === 'function') trainOpts.onLog(entry);
      }
      model.splitAt = splitAt;
      return {
        epochs: epochs,
        windows: windows.length,
        splitAt: splitAt,
        finalLoss: model.history.length
          ? model.history[model.history.length - 1].loss : null,
        history: model.history
      };
    };

    // 對整段序列做一步預測（回傳原始尺度的 actual/predicted）
    model.predictSeries = function (series, fromIndex) {
      var window = model.window;
      var normalized = series.map(function (v) {
        return (v - model.normMean) / model.normStd;
      });
      var actual = [], predicted = [], indices = [];
      var start = Math.max(window, fromIndex || window);
      for (var t = start; t < series.length; t++) {
        var xs = normalized.slice(t - window, t);
        var predNorm = model.predictNormalized(xs);
        predicted.push(predNorm * model.normStd + model.normMean);
        actual.push(series[t]);
        indices.push(t);
      }
      return {
        actual: actual, predicted: predicted, indices: indices,
        metrics: regressionMetrics(actual, predicted)
      };
    };

    // 遞迴多步預測：把預測值餵回去當輸入
    model.forecast = function (historySeries, steps) {
      var window = model.window;
      var normalized = historySeries.map(function (v) {
        return (v - model.normMean) / model.normStd;
      });
      var buffer = normalized.slice(-window);
      while (buffer.length < window) buffer.unshift(buffer[0] || 0);
      var out = [];
      for (var s = 0; s < steps; s++) {
        var predNorm = model.predictNormalized(buffer);
        out.push(predNorm * model.normStd + model.normMean);
        buffer = buffer.slice(1).concat([predNorm]);
      }
      return out;
    };

    return model;
  }

  /*
   * 一鍵時間序列實驗：切分 train/test、訓練 RNN、
   * 與 naive 基準線比較 test MAE。
   */
  function trainTimeSeriesForecaster(series, opts) {
    opts = opts || {};
    var window = opts.window || 12;
    var splitAt = Math.floor(series.length * (opts.trainRatio || 0.8));
    var model = createTimeSeriesModel(opts);
    var trainResult = model.train(series, {
      window: window,
      epochs: opts.epochs || 60,
      lr: opts.lr,
      splitAt: splitAt,
      schedule: opts.schedule,
      onLog: opts.onLog
    });
    var test = model.predictSeries(series, splitAt);
    var naive = naiveForecast(series.slice(splitAt - window), window, 1);
    var seasonal = opts.period
      ? seasonalNaiveForecast(series, splitAt, opts.period)
      : null;
    var future = model.forecast(series, opts.forecastSteps || 24);
    return {
      model: model,
      trainResult: trainResult,
      test: test,
      naive: naive,
      seasonalNaive: seasonal,
      forecast: future,
      beatsNaive: test.metrics.mae < naive.metrics.mae,
      maeImprovement: naive.metrics.mae - test.metrics.mae
    };
  }

  /*
   * 異常分數：以一步預測殘差的 z-score 衡量每個時間點的異常程度。
   * 回傳每點 {index, actual, predicted, residual, score, isAnomaly}。
   */
  function anomalyScores(model, series, opts) {
    opts = opts || {};
    var threshold = opts.threshold || 3;
    var result = model.predictSeries(series, opts.fromIndex);
    var residuals = result.actual.map(function (a, i) {
      return a - result.predicted[i];
    });
    var mean = vecMean(residuals);
    var std = vecStd(residuals) || 1;
    var points = residuals.map(function (residual, i) {
      var score = Math.abs((residual - mean) / std);
      return {
        index: result.indices[i],
        actual: result.actual[i],
        predicted: result.predicted[i],
        residual: residual,
        score: score,
        isAnomaly: score >= threshold
      };
    });
    return {
      points: points,
      anomalies: points.filter(function (p) { return p.isAnomaly; }),
      residualMean: mean,
      residualStd: std,
      threshold: threshold
    };
  }

  // 不需模型的簡易異常偵測：與移動平均的偏離程度（z-score）
  function movingAverageAnomalies(series, opts) {
    opts = opts || {};
    var window = opts.window || 12;
    var threshold = opts.threshold || 3;
    var deviations = [];
    var i;
    for (i = window; i < series.length; i++) {
      var ma = vecMean(series.slice(i - window, i));
      deviations.push({ index: i, actual: series[i], expected: ma, dev: series[i] - ma });
    }
    var devValues = deviations.map(function (d) { return d.dev; });
    var mean = vecMean(devValues);
    var std = vecStd(devValues) || 1;
    deviations.forEach(function (d) {
      d.score = Math.abs((d.dev - mean) / std);
      d.isAnomaly = d.score >= threshold;
    });
    return {
      points: deviations,
      anomalies: deviations.filter(function (d) { return d.isAnomaly; }),
      threshold: threshold
    };
  }

  /* ============================================================
   * 十四、Attention-lite：單頭 scaled dot-product attention
   *   Attention(Q,K,V) = softmax(QK^T / sqrt(d)) V
   * 可作用在 RNN hidden states 上，權重可匯出供視覺化。
   * ============================================================ */

  /*
   * 純函數版：Q 為單一 query 向量，K/V 為向量陣列。
   * mask 為布林陣列，true 表示該位置被遮蔽（權重歸零）。
   */
  function scaledDotProductAttention(query, keys, values, mask) {
    var d = query.length;
    var scale = 1 / Math.sqrt(d);
    var scores = keys.map(function (key, i) {
      if (mask && mask[i]) return -Infinity;
      return dot(query, key) * scale;
    });
    var weights = softmax(scores);
    var dim = values.length ? values[0].length : 0;
    var context = zeros(dim);
    for (var i = 0; i < values.length; i++) {
      for (var j = 0; j < dim; j++) context[j] += weights[i] * values[i][j];
    }
    return {
      context: context,
      weights: weights,
      scores: scores,
      entropy: entropy(weights),
      maxWeightIndex: argmax(weights)
    };
  }

  // 多個 query 一次計算，回傳權重矩陣（視覺化熱圖用）
  function attentionMatrix(queries, keys, values, causalMask) {
    var weightMatrix = [];
    var contexts = [];
    for (var i = 0; i < queries.length; i++) {
      var mask = null;
      if (causalMask) {
        mask = keys.map(function (_, j) { return j > i; });
      }
      var result = scaledDotProductAttention(queries[i], keys, values, mask);
      weightMatrix.push(result.weights);
      contexts.push(result.context);
    }
    return { weights: weightMatrix, contexts: contexts };
  }

  // 自注意力：Q=K=V=hidden states（可選 causal mask）
  function selfAttention(hiddenStates, opts) {
    opts = opts || {};
    return attentionMatrix(
      hiddenStates, hiddenStates, hiddenStates, !!opts.causal);
  }

  /*
   * 可訓練的單頭 attention 模組：Wq/Wk/Wv/Wo 四個投影矩陣。
   * forward(queryVec, hiddenStates) -> {context, output, weights,...}
   * backward(dOutput, cache) 把梯度累加進投影矩陣，
   * 並回傳對 query 與每個 hidden state 的梯度。
   */
  function createAttention(opts) {
    opts = opts || {};
    var inputDim = opts.inputDim || 32;
    var attnDim = opts.attnDim || inputDim;
    var rng = createRng(opts.seed == null ? 17 : opts.seed);
    var params = {
      Wq: makeParam('Wq', attnDim, inputDim, rng),
      Wk: makeParam('Wk', attnDim, inputDim, rng),
      Wv: makeParam('Wv', attnDim, inputDim, rng),
      Wo: makeParam('Wo', inputDim, attnDim, rng)
    };
    var attention = {
      inputDim: inputDim,
      attnDim: attnDim,
      params: params,
      paramList: function () {
        return [params.Wq, params.Wk, params.Wv, params.Wo];
      },
      forward: function (queryVec, hiddenStates, mask) {
        var q = matVec(params.Wq, queryVec);
        var keys = hiddenStates.map(function (h) { return matVec(params.Wk, h); });
        var values = hiddenStates.map(function (h) { return matVec(params.Wv, h); });
        var core = scaledDotProductAttention(q, keys, values, mask);
        var output = matVec(params.Wo, core.context);
        return {
          context: core.context,
          output: output,
          weights: core.weights,
          scores: core.scores,
          entropy: core.entropy,
          maxWeightIndex: core.maxWeightIndex,
          cache: {
            queryVec: cloneVec(queryVec),
            hiddenStates: hiddenStates.map(cloneVec),
            q: q, keys: keys, values: values,
            weights: core.weights, context: core.context
          }
        };
      },
      backward: function (dOutput, cache) {
        // output = Wo * context
        outerAdd(params.Wo, dOutput, cache.context);
        var dContext = matVecTranspose(params.Wo, dOutput);
        var T = cache.hiddenStates.length;
        var dWeights = new Array(T);
        var dValues = [];
        var i, j;
        for (i = 0; i < T; i++) {
          dWeights[i] = dot(dContext, cache.values[i]);
          dValues.push(vecScale(dContext, cache.weights[i]));
        }
        // softmax Jacobian：dScore_i = w_i (dW_i - sum_j w_j dW_j)
        var weightedSum = 0;
        for (i = 0; i < T; i++) weightedSum += cache.weights[i] * dWeights[i];
        var scale = 1 / Math.sqrt(attnDim);
        var dScores = new Array(T);
        for (i = 0; i < T; i++) {
          dScores[i] = cache.weights[i] * (dWeights[i] - weightedSum) * scale;
        }
        // score_i = (q · k_i) / sqrt(d)
        var dq = zeros(attnDim);
        var dKeys = [];
        for (i = 0; i < T; i++) {
          for (j = 0; j < attnDim; j++) {
            dq[j] += dScores[i] * cache.keys[i][j];
          }
          dKeys.push(vecScale(cache.q, dScores[i]));
        }
        outerAdd(params.Wq, dq, cache.queryVec);
        var dQuery = matVecTranspose(params.Wq, dq);
        var dHiddenStates = [];
        for (i = 0; i < T; i++) {
          outerAdd(params.Wk, dKeys[i], cache.hiddenStates[i]);
          outerAdd(params.Wv, dValues[i], cache.hiddenStates[i]);
          var dh = matVecTranspose(params.Wk, dKeys[i]);
          vecAddInPlace(dh, matVecTranspose(params.Wv, dValues[i]));
          dHiddenStates.push(dh);
        }
        return { dQuery: dQuery, dHiddenStates: dHiddenStates };
      }
    };
    return attention;
  }

  /*
   * 對語言模型的 hidden states 做 attention 分析：
   * 以最後一步 hidden 當 query，看它「注意」序列中哪些位置。
   * 回傳權重、對應 token 與可直接繪圖的資料列。
   */
  function attentionOverSequence(model, seed, opts) {
    opts = opts || {};
    var ids;
    if (Array.isArray(seed)) ids = seed.slice();
    else if (model.mode === 'word') {
      ids = encodeWords(seed || '', model.vocab, { index: model.index });
    } else {
      ids = encodeText(seed || '', model.vocab, { index: model.index });
    }
    if (!ids.length) ids = [0];
    var fwd = model.forwardIds(ids);
    var query = opts.queryIndex == null
      ? fwd.hs[fwd.hs.length - 1]
      : fwd.hs[opts.queryIndex];
    var attention = opts.attention || createAttention({
      inputDim: model.hiddenSize,
      attnDim: opts.attnDim || model.hiddenSize,
      seed: opts.seed
    });
    var result = attention.forward(query, fwd.hs);
    var rows = ids.map(function (id, i) {
      return {
        position: i,
        id: id,
        token: model.vocab[id],
        weight: result.weights[i],
        score: result.scores[i]
      };
    });
    return {
      rows: rows,
      weights: result.weights,
      context: result.context,
      output: result.output,
      entropy: result.entropy,
      mostAttended: rows[result.maxWeightIndex],
      hiddenStates: fwd.hs
    };
  }

  // seq2seq 編碼器 hidden 上的 attention（解碼每步看哪個輸入位置）
  function seq2seqAttentionWeights(seq2seqModel, input, opts) {
    opts = opts || {};
    var ids = seq2seqModel.toIds(input);
    var enc = seq2seqModel.encodeIds(ids);
    var attention = createAttention({
      inputDim: seq2seqModel.hiddenSize,
      attnDim: opts.attnDim || seq2seqModel.hiddenSize,
      seed: opts.seed
    });
    var query = enc.finalState.h;
    var result = attention.forward(query, enc.hs);
    return {
      input: input,
      rows: ids.map(function (id, i) {
        return {
          position: i,
          token: seq2seqModel.vocab[id],
          weight: result.weights[i]
        };
      }),
      weights: result.weights,
      entropy: result.entropy,
      context: result.context
    };
  }

  // 把權重矩陣轉成文字熱圖（終端機/除錯顯示用）
  function attentionHeatmapText(weights, rowLabels, colLabels) {
    var shades = ' .:-=+*#%@';
    var lines = [];
    if (colLabels) lines.push('    ' + colLabels.join(' '));
    for (var i = 0; i < weights.length; i++) {
      var cells = weights[i].map(function (w) {
        var idx = Math.min(shades.length - 1, Math.floor(w * shades.length));
        return shades[idx];
      });
      var label = rowLabels && rowLabels[i] != null ? String(rowLabels[i]) : String(i);
      lines.push(label.padStart(3, ' ') + ' ' + cells.join(' '));
    }
    return lines.join('\n');
  }

  // attention 權重的集中程度統計
  function attentionStats(weights) {
    if (!weights.length) return null;
    return {
      entropy: entropy(weights),
      maxWeight: Math.max.apply(null, weights),
      maxIndex: argmax(weights),
      effectivePositions: Math.exp(entropy(weights)),
      top3Mass: topKIndices(weights, 3).reduce(function (s, e) {
        return s + e.value;
      }, 0)
    };
  }

  /* ============================================================
   * 十五、匯出 API
   * ============================================================ */

  KOS.ai.RNN = {
    // 隨機與數學工具
    createRng: createRng,
    zeros: zeros,
    ones: ones,
    sigmoid: sigmoid,
    tanh: tanh,
    relu: relu,
    softmax: softmax,
    logSoftmax: logSoftmax,
    crossEntropy: crossEntropy,
    entropy: entropy,
    klDivergence: klDivergence,
    argmax: argmax,
    topKIndices: topKIndices,
    dot: dot,
    vecNorm: vecNorm,
    // 參數、最佳化、梯度裁剪
    makeParam: makeParam,
    makeBias: makeBias,
    zeroGrads: zeroGrads,
    gradNorm: gradNorm,
    paramNorm: paramNorm,
    countParams: countParams,
    clipGradsByNorm: clipGradsByNorm,
    clipGradsByValue: clipGradsByValue,
    createAdam: createAdam,
    createSgd: createSgd,
    learningRateAt: learningRateAt,
    // Cells（forward / BPTT backward）
    createVanillaCell: createVanillaCell,
    createGruCell: createGruCell,
    createLstmCell: createLstmCell,
    createCell: createCell,
    // 取樣策略
    sampleFromLogits: sampleFromLogits,
    samplingDistribution: samplingDistribution,
    applyTemperature: applyTemperature,
    applyTopK: applyTopK,
    applyTopP: applyTopP,
    applyRepetitionPenalty: applyRepetitionPenalty,
    // 詞彙表與編解碼
    buildCharVocab: buildCharVocab,
    buildWordVocab: buildWordVocab,
    encodeText: encodeText,
    decodeIds: decodeIds,
    tokenizeWords: tokenizeWords,
    detokenizeWords: detokenizeWords,
    encodeWords: encodeWords,
    decodeWordIds: decodeWordIds,
    oneHot: oneHot,
    splitSequence: splitSequence,
    sampleWindow: sampleWindow,
    makeWindows: makeWindows,
    splitCorpusLines: splitCorpusLines,
    // 語料
    CORPORA: CORPORA,
    listCorpora: listCorpora,
    getCorpus: getCorpus,
    corpusText: corpusText,
    corpusStats: corpusStats,
    bigramModel: bigramModel,
    // 語言模型
    createSequenceModel: createSequenceModel,
    createCharRNN: createCharRNN,
    createWordRNN: createWordRNN,
    trainCharRNN: trainCharRNN,
    trainWordRNN: trainWordRNN,
    compareCells: compareCells,
    gradientCheck: gradientCheck,
    // 序列化
    serializeModel: serializeModel,
    serializeModelToJson: serializeModelToJson,
    deserializeModel: deserializeModel,
    // Seq2Seq-lite
    SEQ2SEQ_TASKS: SEQ2SEQ_TASKS,
    seq2seqTarget: seq2seqTarget,
    makeSeq2SeqDataset: makeSeq2SeqDataset,
    createSeq2Seq: createSeq2Seq,
    trainSeq2SeqDemo: trainSeq2SeqDemo,
    // 時間序列
    generateSineSeries: generateSineSeries,
    generateNoisySeries: generateNoisySeries,
    generateRandomWalk: generateRandomWalk,
    normalizeSeries: normalizeSeries,
    makeSeriesWindows: makeSeriesWindows,
    meanAbsoluteError: meanAbsoluteError,
    rootMeanSquareError: rootMeanSquareError,
    regressionMetrics: regressionMetrics,
    naiveForecast: naiveForecast,
    seasonalNaiveForecast: seasonalNaiveForecast,
    movingAverageForecast: movingAverageForecast,
    createTimeSeriesModel: createTimeSeriesModel,
    trainTimeSeriesForecaster: trainTimeSeriesForecaster,
    anomalyScores: anomalyScores,
    movingAverageAnomalies: movingAverageAnomalies,
    // Attention-lite
    scaledDotProductAttention: scaledDotProductAttention,
    attentionMatrix: attentionMatrix,
    selfAttention: selfAttention,
    createAttention: createAttention,
    attentionOverSequence: attentionOverSequence,
    seq2seqAttentionWeights: seq2seqAttentionWeights,
    attentionHeatmapText: attentionHeatmapText,
    attentionStats: attentionStats
  };
})();
