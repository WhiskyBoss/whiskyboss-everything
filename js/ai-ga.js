/* WhiskyBoss Everything — AI 實驗室：演化計算（遺傳演算法）模組
 * 純邏輯、無 DOM 依賴，可在瀏覽器與 Node vm 中載入。
 * 內容：GA 引擎（選擇／交配／突變／菁英／生態位／自適應突變）、
 * 基準函數、旅行推銷員、背包問題、演化汽車、演化生物、
 * 神經演化（CartPole／目標導航／NEAT-lite 物種化）、
 * 遺傳規劃（符號迴歸）、島嶼模型、NSGA-II-lite、差分演化。
 * 所有隨機性皆來自可播種的 RNG，相同種子保證可重現結果。
 * 模擬物理為教學示意模型，非工程級模擬。
 */
var KOS = globalThis.KOS || (globalThis.KOS = {});
(function () {
  'use strict';
  KOS.ai = KOS.ai || {};

  /* ============================================================
   * 一、隨機數與基礎工具
   * ============================================================ */

  // xorshift32：快速、品質足夠的 32 位元播種 RNG（種子先經 splitmix 攪拌）
  function makeRNG(seed) {
    var state = (seed === undefined ? 123456789 : seed) >>> 0;
    state = Math.imul(state ^ (state >>> 16), 0x45d9f3b);
    state = Math.imul(state ^ (state >>> 16), 0x45d9f3b);
    state = (state ^ (state >>> 16)) >>> 0;
    if (state === 0) state = 0x9e3779b9;
    var spare = null;
    function next() {
      state ^= state << 13;
      state ^= state >>> 17;
      state ^= state << 5;
      state = state >>> 0;
      return state / 4294967296;
    }
    for (var warm = 0; warm < 8; warm++) next();
    next.next = next;
    next.range = function (lo, hi) { return lo + next() * (hi - lo); };
    next.int = function (lo, hi) { // 含 lo、不含 hi
      return lo + Math.floor(next() * (hi - lo));
    };
    next.intInclusive = function (lo, hi) {
      return lo + Math.floor(next() * (hi - lo + 1));
    };
    next.bool = function (p) { return next() < (p === undefined ? 0.5 : p); };
    next.sign = function () { return next() < 0.5 ? -1 : 1; };
    next.choice = function (arr) { return arr[Math.floor(next() * arr.length)]; };
    next.gauss = function (mean, sigma) {
      mean = mean || 0; sigma = sigma === undefined ? 1 : sigma;
      if (spare !== null) { var v = spare; spare = null; return mean + sigma * v; }
      var u = 0, w = 0, s = 0;
      do {
        u = next() * 2 - 1; w = next() * 2 - 1; s = u * u + w * w;
      } while (s >= 1 || s === 0);
      var mul = Math.sqrt(-2 * Math.log(s) / s);
      spare = w * mul;
      return mean + sigma * u * mul;
    };
    next.shuffle = function (arr) {
      var a = arr.slice();
      for (var i = a.length - 1; i > 0; i--) {
        var j = Math.floor(next() * (i + 1));
        var tmp = a[i]; a[i] = a[j]; a[j] = tmp;
      }
      return a;
    };
    next.sample = function (arr, k) {
      return next.shuffle(arr).slice(0, Math.min(k, arr.length));
    };
    next.weightedIndex = function (weights) {
      var total = 0, i;
      for (i = 0; i < weights.length; i++) total += Math.max(0, weights[i]);
      if (total <= 0) return Math.floor(next() * weights.length);
      var r = next() * total;
      for (i = 0; i < weights.length; i++) {
        r -= Math.max(0, weights[i]);
        if (r <= 0) return i;
      }
      return weights.length - 1;
    };
    next.getState = function () { return state; };
    next.setState = function (s) { state = s >>> 0; spare = null; };
    return next;
  }

  function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }
  function lerp(a, b, t) { return a + (b - a) * t; }
  function isFiniteNumber(v) { return typeof v === 'number' && isFinite(v); }

  function sum(arr) {
    var s = 0;
    for (var i = 0; i < arr.length; i++) s += arr[i];
    return s;
  }
  function mean(arr) { return arr.length ? sum(arr) / arr.length : 0; }
  function variance(arr) {
    if (!arr.length) return 0;
    var m = mean(arr), s = 0;
    for (var i = 0; i < arr.length; i++) s += (arr[i] - m) * (arr[i] - m);
    return s / arr.length;
  }
  function stddev(arr) { return Math.sqrt(variance(arr)); }
  function median(arr) {
    if (!arr.length) return 0;
    var a = arr.slice().sort(function (x, y) { return x - y; });
    var mid = Math.floor(a.length / 2);
    return a.length % 2 ? a[mid] : (a[mid - 1] + a[mid]) / 2;
  }
  function percentile(arr, p) {
    if (!arr.length) return 0;
    var a = arr.slice().sort(function (x, y) { return x - y; });
    var idx = clamp(p, 0, 1) * (a.length - 1);
    var lo = Math.floor(idx), hi = Math.ceil(idx);
    return lo === hi ? a[lo] : lerp(a[lo], a[hi], idx - lo);
  }
  function argMax(arr) {
    var best = 0;
    for (var i = 1; i < arr.length; i++) if (arr[i] > arr[best]) best = i;
    return best;
  }
  function argMin(arr) {
    var best = 0;
    for (var i = 1; i < arr.length; i++) if (arr[i] < arr[best]) best = i;
    return best;
  }
  function euclidean(a, b) {
    var s = 0, n = Math.min(a.length, b.length);
    for (var i = 0; i < n; i++) s += (a[i] - b[i]) * (a[i] - b[i]);
    return Math.sqrt(s);
  }
  function manhattan(a, b) {
    var s = 0, n = Math.min(a.length, b.length);
    for (var i = 0; i < n; i++) s += Math.abs(a[i] - b[i]);
    return s;
  }
  function hamming(a, b) {
    var d = Math.abs(a.length - b.length), n = Math.min(a.length, b.length);
    for (var i = 0; i < n; i++) if (a[i] !== b[i]) d++;
    return d;
  }
  function cloneArrayGenome(g) { return Array.isArray(g) ? g.slice() : g; }
  function deepClone(value) {
    if (value === null || typeof value !== 'object') return value;
    if (Array.isArray(value)) return value.map(deepClone);
    var out = {};
    for (var k in value) {
      if (Object.prototype.hasOwnProperty.call(value, k)) out[k] = deepClone(value[k]);
    }
    return out;
  }
  function roundTo(v, digits) {
    var f = Math.pow(10, digits || 0);
    return Math.round(v * f) / f;
  }
  // 正弦查表：物理模擬熱路徑用（最近鄰取樣，誤差 < 0.004）
  var SIN_TABLE = (function () {
    var table = new Array(1024);
    for (var i = 0; i < 1024; i++) table[i] = Math.sin(i / 1024 * Math.PI * 2);
    return table;
  })();
  function fastSin(angle) {
    var idx = Math.floor(angle / (Math.PI * 2) * 1024) % 1024;
    if (idx < 0) idx += 1024;
    return SIN_TABLE[idx];
  }
  function fastTanh(x) {
    // Padé 近似，|x|>=3 時飽和；供神經演化評估熱路徑使用
    if (x >= 3) return 0.99505;
    if (x <= -3) return -0.99505;
    var x2 = x * x;
    return x * (27 + x2) / (27 + 9 * x2);
  }

  /* ============================================================
   * 二、基因組工廠
   * ============================================================ */

  function randomBinaryGenome(rng, length, pOne) {
    var g = [], p = pOne === undefined ? 0.5 : pOne, i;
    if (p === 0.5) {
      // 一次取 30 個隨機位元，大幅減少 RNG 呼叫
      while (g.length < length) {
        var bits = Math.floor(rng() * 1073741824);
        for (i = 0; i < 30 && g.length < length; i++) {
          g.push(bits & 1);
          bits >>= 1;
        }
      }
      return g;
    }
    for (i = 0; i < length; i++) g.push(rng() < p ? 1 : 0);
    return g;
  }
  var boundsCache = typeof WeakMap !== 'undefined' ? new WeakMap() : null;
  function normalizeBounds(bounds, dimension) {
    // bounds 視為不可變設定，快取正規化結果避免交配/突變熱路徑重複配置
    if (boundsCache && Array.isArray(bounds)) {
      var cached = boundsCache.get(bounds);
      if (cached && cached.dimension === dimension) return cached.normalized;
    }
    var out = [];
    for (var i = 0; i < dimension; i++) {
      var b = null;
      if (Array.isArray(bounds) && bounds.length === 2 &&
          typeof bounds[0] === 'number' && typeof bounds[1] === 'number') {
        b = bounds;
      } else if (Array.isArray(bounds) && Array.isArray(bounds[i])) {
        b = bounds[i];
      }
      out.push(b ? [Math.min(b[0], b[1]), Math.max(b[0], b[1])] : [-1, 1]);
    }
    if (boundsCache && Array.isArray(bounds)) {
      boundsCache.set(bounds, { dimension: dimension, normalized: out });
    }
    return out;
  }
  function randomRealGenome(rng, dimension, bounds) {
    var bs = normalizeBounds(bounds, dimension), g = [];
    for (var i = 0; i < dimension; i++) g.push(rng.range(bs[i][0], bs[i][1]));
    return g;
  }
  function randomPermutation(rng, n) {
    var g = [];
    for (var i = 0; i < n; i++) g.push(i);
    return rng.shuffle(g);
  }
  function randomIntegerGenome(rng, length, lo, hi) {
    var g = [];
    for (var i = 0; i < length; i++) g.push(rng.intInclusive(lo, hi));
    return g;
  }
  function isPermutation(g, n) {
    if (!Array.isArray(g) || g.length !== n) return false;
    var seen = {};
    for (var i = 0; i < g.length; i++) {
      if (!Number.isInteger(g[i]) || g[i] < 0 || g[i] >= n || seen[g[i]]) return false;
      seen[g[i]] = true;
    }
    return true;
  }
  function repairPermutation(g, n) {
    var seen = {}, out = [], i, v;
    for (i = 0; i < g.length && out.length < n; i++) {
      v = g[i];
      if (Number.isInteger(v) && v >= 0 && v < n && !seen[v]) {
        seen[v] = true; out.push(v);
      }
    }
    for (v = 0; v < n; v++) if (!seen[v]) out.push(v);
    return out;
  }
  function clampGenomeToBounds(g, bounds) {
    var bs = normalizeBounds(bounds, g.length);
    return g.map(function (v, i) { return clamp(v, bs[i][0], bs[i][1]); });
  }
  function reflectIntoBounds(v, lo, hi) {
    if (hi <= lo) return lo;
    var span = hi - lo, x = v;
    while (x < lo || x > hi) {
      if (x < lo) x = lo + (lo - x);
      if (x > hi) x = hi - (x - hi);
      if (Math.abs(x - v) > span * 4) { x = clamp(x, lo, hi); break; }
    }
    return clamp(x, lo, hi);
  }

  /* ============================================================
   * 三、選擇運算子（輸入適應度陣列，輸出被選索引）
   * 全部假設「適應度越大越好」；負適應度會自動平移。
   * ============================================================ */

  function shiftedWeights(fitnesses, power) {
    var min = Math.min.apply(null, fitnesses);
    var eps = 1e-9;
    return fitnesses.map(function (f) {
      var w = f - min + eps;
      return power && power !== 1 ? Math.pow(w, power) : w;
    });
  }
  function selectTournament(fitnesses, rng, tournamentSize) {
    var k = Math.max(1, Math.min(tournamentSize || 3, fitnesses.length));
    var best = rng.int(0, fitnesses.length);
    for (var i = 1; i < k; i++) {
      var cand = rng.int(0, fitnesses.length);
      if (fitnesses[cand] > fitnesses[best]) best = cand;
    }
    return best;
  }
  function selectRoulette(fitnesses, rng) {
    return rng.weightedIndex(shiftedWeights(fitnesses));
  }
  function rankWeights(fitnesses, pressure) {
    // 線性排名：最佳者權重 = pressure，最差者 = 2 - pressure
    var s = pressure === undefined ? 1.5 : clamp(pressure, 1, 2);
    var order = fitnesses.map(function (f, i) { return i; })
      .sort(function (a, b) { return fitnesses[a] - fitnesses[b]; });
    var weights = new Array(fitnesses.length), n = fitnesses.length;
    for (var rank = 0; rank < n; rank++) {
      var frac = n === 1 ? 1 : rank / (n - 1); // 0 最差 → 1 最佳
      weights[order[rank]] = (2 - s) + 2 * (s - 1) * frac;
    }
    return weights;
  }
  function selectRank(fitnesses, rng, pressure) {
    return rng.weightedIndex(rankWeights(fitnesses, pressure));
  }
  function selectSUS(fitnesses, rng, count) {
    // Stochastic Universal Sampling：等距指標，降低選擇變異
    var weights = shiftedWeights(fitnesses);
    var total = sum(weights);
    var step = total / count;
    var start = rng() * step;
    var chosen = [], cumulative = weights[0], idx = 0;
    for (var i = 0; i < count; i++) {
      var pointer = start + i * step;
      while (pointer > cumulative && idx < weights.length - 1) {
        idx++; cumulative += weights[idx];
      }
      chosen.push(idx);
    }
    return chosen;
  }
  function selectTruncation(fitnesses, rng, fraction) {
    var frac = clamp(fraction || 0.5, 0.01, 1);
    var order = fitnesses.map(function (f, i) { return i; })
      .sort(function (a, b) { return fitnesses[b] - fitnesses[a]; });
    var pool = Math.max(1, Math.floor(order.length * frac));
    return order[rng.int(0, pool)];
  }
  function selectBoltzmann(fitnesses, rng, temperature) {
    var t = Math.max(1e-6, temperature || 1);
    var max = Math.max.apply(null, fitnesses);
    var weights = fitnesses.map(function (f) { return Math.exp((f - max) / t); });
    return rng.weightedIndex(weights);
  }
  function makeSelector(name, opts) {
    opts = opts || {};
    // 同一代內 fitnesses 陣列參照不變，快取權重/排序避免重複 O(n log n)
    var cachedFits = null, cachedWeights = null, cachedOrder = null;
    function weightsFor(fit, compute) {
      if (fit !== cachedFits) {
        cachedFits = fit;
        cachedWeights = compute(fit);
        cachedOrder = null;
      }
      return cachedWeights;
    }
    switch (name) {
      case 'roulette': return function (fit, rng) {
        return rng.weightedIndex(weightsFor(fit, shiftedWeights));
      };
      case 'rank': return function (fit, rng) {
        return rng.weightedIndex(weightsFor(fit, function (f) {
          return rankWeights(f, opts.rankPressure);
        }));
      };
      case 'truncation': return function (fit, rng) {
        if (fit !== cachedFits) {
          cachedFits = fit; cachedWeights = null;
          cachedOrder = fit.map(function (f, i) { return i; })
            .sort(function (a, b) { return fit[b] - fit[a]; });
        }
        var frac = clamp(opts.truncationFraction || 0.5, 0.01, 1);
        var pool = Math.max(1, Math.floor(cachedOrder.length * frac));
        return cachedOrder[rng.int(0, pool)];
      };
      case 'boltzmann': return function (fit, rng) {
        return rng.weightedIndex(weightsFor(fit, function (f) {
          var t = Math.max(1e-6, opts.temperature || 1);
          var max = Math.max.apply(null, f);
          return f.map(function (v) { return Math.exp((v - max) / t); });
        }));
      };
      case 'sus': return function (fit, rng) { return selectSUS(fit, rng, 1)[0]; };
      case 'tournament': default:
        return function (fit, rng) { return selectTournament(fit, rng, opts.tournamentSize); };
    }
  }
  function selectionProbabilities(fitnesses, method, opts) {
    opts = opts || {};
    var weights;
    if (method === 'rank') weights = rankWeights(fitnesses, opts.rankPressure);
    else if (method === 'boltzmann') {
      var t = Math.max(1e-6, opts.temperature || 1);
      var max = Math.max.apply(null, fitnesses);
      weights = fitnesses.map(function (f) { return Math.exp((f - max) / t); });
    } else weights = shiftedWeights(fitnesses);
    var total = sum(weights) || 1;
    return weights.map(function (w) { return w / total; });
  }

  /* ============================================================
   * 四、交配運算子
   * ============================================================ */

  function crossoverOnePoint(a, b, rng) {
    if (a.length < 2) return [a.slice(), b.slice()];
    var cut = rng.int(1, a.length);
    return [a.slice(0, cut).concat(b.slice(cut)),
            b.slice(0, cut).concat(a.slice(cut))];
  }
  function crossoverTwoPoint(a, b, rng) {
    if (a.length < 3) return crossoverOnePoint(a, b, rng);
    var c1 = rng.int(0, a.length), c2 = rng.int(0, a.length);
    if (c1 > c2) { var tmp = c1; c1 = c2; c2 = tmp; }
    if (c1 === c2) c2 = Math.min(a.length, c2 + 1);
    function child(x, y) {
      return x.slice(0, c1).concat(y.slice(c1, c2)).concat(x.slice(c2));
    }
    return [child(a, b), child(b, a)];
  }
  function crossoverUniform(a, b, rng, swapProb) {
    var p = swapProb === undefined ? 0.5 : swapProb;
    var c1 = new Array(a.length), c2 = new Array(a.length), i;
    if (p === 0.5) {
      var bits = 0, bitsLeft = 0;
      for (i = 0; i < a.length; i++) {
        if (bitsLeft === 0) {
          bits = Math.floor(rng() * 1073741824);
          bitsLeft = 30;
        }
        if (bits & 1) { c1[i] = b[i]; c2[i] = a[i]; }
        else { c1[i] = a[i]; c2[i] = b[i]; }
        bits >>= 1; bitsLeft--;
      }
      return [c1, c2];
    }
    for (i = 0; i < a.length; i++) {
      if (rng() < p) { c1[i] = b[i]; c2[i] = a[i]; }
      else { c1[i] = a[i]; c2[i] = b[i]; }
    }
    return [c1, c2];
  }
  function crossoverOX(a, b, rng) {
    // Order Crossover：保留 a 的片段，其餘依 b 的相對順序填入
    var n = a.length;
    if (n < 3) return [a.slice(), b.slice()];
    function ox(p1, p2) {
      var c1 = rng.int(0, n), c2 = rng.int(0, n);
      if (c1 > c2) { var t = c1; c1 = c2; c2 = t; }
      var child = new Array(n).fill(null), used = {}, i, pos;
      for (i = c1; i <= c2; i++) { child[i] = p1[i]; used[p1[i]] = true; }
      pos = (c2 + 1) % n;
      for (i = 0; i < n; i++) {
        var gene = p2[(c2 + 1 + i) % n];
        if (!used[gene]) { child[pos] = gene; used[gene] = true; pos = (pos + 1) % n; }
      }
      return child;
    }
    return [ox(a, b), ox(b, a)];
  }
  function crossoverPMX(a, b, rng) {
    var n = a.length;
    if (n < 3) return [a.slice(), b.slice()];
    function pmx(p1, p2) {
      var c1 = rng.int(0, n), c2 = rng.int(0, n);
      if (c1 > c2) { var t = c1; c1 = c2; c2 = t; }
      var child = new Array(n).fill(null), i;
      var inSegment = {};
      for (i = c1; i <= c2; i++) { child[i] = p2[i]; inSegment[p2[i]] = true; }
      for (i = 0; i < n; i++) {
        if (i >= c1 && i <= c2) continue;
        var gene = p1[i], guard = 0;
        while (inSegment[gene] && guard++ < n + 2) {
          // 映射對 (p1[k], p2[k])：gene 若等於 p2[k]，換成 p1[k]
          var k = p2.indexOf(gene);
          if (k === -1) break;
          gene = p1[k];
        }
        child[i] = gene;
      }
      return repairPermutation(child, n);
    }
    return [pmx(a, b), pmx(b, a)];
  }
  function crossoverCX(a, b, rng) {
    // Cycle Crossover：依循環位置交替取自雙親（rng 僅決定起始親代）
    var n = a.length, child1 = new Array(n), child2 = new Array(n);
    var visited = new Array(n).fill(false);
    var posInA = {};
    for (var i = 0; i < n; i++) posInA[a[i]] = i;
    var flip = rng() < 0.5;
    for (var start = 0; start < n; start++) {
      if (visited[start]) continue;
      var cycle = [], cur = start;
      while (!visited[cur]) {
        visited[cur] = true; cycle.push(cur);
        cur = posInA[b[cur]];
      }
      var takeA = flip;
      flip = !flip;
      cycle.forEach(function (idx) {
        child1[idx] = takeA ? a[idx] : b[idx];
        child2[idx] = takeA ? b[idx] : a[idx];
      });
    }
    return [child1, child2];
  }
  function crossoverBlend(a, b, rng, alpha, bounds) {
    // BLX-alpha：子代在雙親區間向外擴 alpha 倍的範圍內均勻取樣
    var al = alpha === undefined ? 0.5 : alpha;
    var bs = bounds ? normalizeBounds(bounds, a.length) : null;
    var c1 = [], c2 = [];
    for (var i = 0; i < a.length; i++) {
      var lo = Math.min(a[i], b[i]), hi = Math.max(a[i], b[i]);
      var d = hi - lo;
      var v1 = rng.range(lo - al * d, hi + al * d);
      var v2 = rng.range(lo - al * d, hi + al * d);
      if (bs) {
        v1 = reflectIntoBounds(v1, bs[i][0], bs[i][1]);
        v2 = reflectIntoBounds(v2, bs[i][0], bs[i][1]);
      }
      c1.push(v1); c2.push(v2);
    }
    return [c1, c2];
  }
  function crossoverSBX(a, b, rng, eta, bounds) {
    // Simulated Binary Crossover：模擬二進位交配的傳播特性
    var e = eta === undefined ? 15 : eta;
    var bs = bounds ? normalizeBounds(bounds, a.length) : null;
    var c1 = [], c2 = [];
    for (var i = 0; i < a.length; i++) {
      var roll = rng();
      if (roll > 0.9 || Math.abs(a[i] - b[i]) < 1e-12) {
        c1.push(a[i]); c2.push(b[i]); continue;
      }
      var u = roll / 0.9, beta;
      if (u <= 0.5) beta = Math.pow(2 * u, 1 / (e + 1));
      else beta = Math.pow(1 / (2 * (1 - u)), 1 / (e + 1));
      var v1 = 0.5 * ((1 + beta) * a[i] + (1 - beta) * b[i]);
      var v2 = 0.5 * ((1 - beta) * a[i] + (1 + beta) * b[i]);
      if (bs) {
        v1 = reflectIntoBounds(v1, bs[i][0], bs[i][1]);
        v2 = reflectIntoBounds(v2, bs[i][0], bs[i][1]);
      }
      c1.push(v1); c2.push(v2);
    }
    return [c1, c2];
  }
  function crossoverArithmetic(a, b, rng, alpha) {
    var al = alpha === undefined ? rng() : alpha;
    var c1 = a.map(function (v, i) { return al * v + (1 - al) * b[i]; });
    var c2 = a.map(function (v, i) { return (1 - al) * v + al * b[i]; });
    return [c1, c2];
  }
  function makeCrossover(name, opts) {
    opts = opts || {};
    switch (name) {
      case 'one-point': return crossoverOnePoint;
      case 'two-point': return crossoverTwoPoint;
      case 'uniform': return function (a, b, rng) {
        return crossoverUniform(a, b, rng, opts.swapProb);
      };
      case 'ox': return crossoverOX;
      case 'pmx': return crossoverPMX;
      case 'cx': return crossoverCX;
      case 'blend': return function (a, b, rng) {
        return crossoverBlend(a, b, rng, opts.alpha, opts.bounds);
      };
      case 'sbx': return function (a, b, rng) {
        return crossoverSBX(a, b, rng, opts.eta, opts.bounds);
      };
      case 'arithmetic': return function (a, b, rng) {
        return crossoverArithmetic(a, b, rng, opts.alpha);
      };
      default: return crossoverUniform;
    }
  }

  /* ============================================================
   * 五、突變運算子（回傳新基因組，不修改輸入）
   * ============================================================ */

  function forEachMutatedIndex(length, p, rng, fn) {
    // 幾何跳躍取樣：與逐基因 Bernoulli(p) 分布完全相同，但 RNG 呼叫大減
    if (p <= 0 || length === 0) return 0;
    var count = 0, i;
    if (p >= 0.5) {
      for (i = 0; i < length; i++) if (rng() < p) { fn(i); count++; }
      return count;
    }
    var logQ = Math.log(1 - p);
    i = Math.floor(Math.log(1 - rng()) / logQ);
    while (i < length) {
      fn(i); count++;
      i += 1 + Math.floor(Math.log(1 - rng()) / logQ);
    }
    return count;
  }
  function mutateBitFlip(g, rng, rate) {
    var p = rate === undefined ? 1 / Math.max(1, g.length) : rate;
    var out = g.slice();
    var flipped = forEachMutatedIndex(out.length, p, rng, function (i) {
      out[i] = out[i] ? 0 : 1;
    });
    if (flipped === 0 && out.length && p > 0 && rng() < 0.5) {
      var idx = rng.int(0, out.length);
      out[idx] = out[idx] ? 0 : 1;
    }
    return out;
  }
  function mutateGaussian(g, rng, rate, sigma, bounds) {
    var p = rate === undefined ? 1 / Math.max(1, g.length) : rate;
    var bs = bounds ? normalizeBounds(bounds, g.length) : null;
    var out = g.slice();
    forEachMutatedIndex(g.length, p, rng, function (i) {
      var scale = sigma === undefined
        ? (bs ? (bs[i][1] - bs[i][0]) * 0.1 : 0.1) : sigma;
      var nv = out[i] + rng.gauss(0, scale);
      out[i] = bs ? reflectIntoBounds(nv, bs[i][0], bs[i][1]) : nv;
    });
    return out;
  }
  function mutateUniformReset(g, rng, rate, bounds) {
    var p = rate === undefined ? 1 / Math.max(1, g.length) : rate;
    var bs = normalizeBounds(bounds, g.length);
    var out = g.slice();
    forEachMutatedIndex(g.length, p, rng, function (i) {
      out[i] = rng.range(bs[i][0], bs[i][1]);
    });
    return out;
  }
  function mutatePolynomial(g, rng, rate, eta, bounds) {
    // 多項式突變（NSGA-II 常用）：擾動大小集中在小範圍
    var p = rate === undefined ? 1 / Math.max(1, g.length) : rate;
    var e = eta === undefined ? 20 : eta;
    var bs = normalizeBounds(bounds, g.length);
    var out = g.slice();
    forEachMutatedIndex(g.length, p, rng, function (i) {
      var v = out[i];
      var lo = bs[i][0], hi = bs[i][1], span = hi - lo || 1;
      var u = rng(), delta;
      var d1 = (v - lo) / span, d2 = (hi - v) / span;
      if (u < 0.5) {
        delta = Math.pow(2 * u + (1 - 2 * u) * Math.pow(1 - d1, e + 1), 1 / (e + 1)) - 1;
      } else {
        delta = 1 - Math.pow(2 * (1 - u) + 2 * (u - 0.5) * Math.pow(1 - d2, e + 1), 1 / (e + 1));
      }
      out[i] = clamp(v + delta * span, lo, hi);
    });
    return out;
  }
  function mutateSwap(g, rng, rate) {
    var out = g.slice();
    var swaps = 1;
    if (rate !== undefined && rate > 1) swaps = Math.round(rate);
    for (var s = 0; s < swaps && out.length > 1; s++) {
      var i = rng.int(0, out.length), j = rng.int(0, out.length);
      var tmp = out[i]; out[i] = out[j]; out[j] = tmp;
    }
    return out;
  }
  function mutateInversion(g, rng) {
    var out = g.slice();
    if (out.length < 2) return out;
    var i = rng.int(0, out.length), j = rng.int(0, out.length);
    if (i > j) { var t = i; i = j; j = t; }
    while (i < j) {
      var tmp = out[i]; out[i] = out[j]; out[j] = tmp; i++; j--;
    }
    return out;
  }
  function mutateScramble(g, rng) {
    var out = g.slice();
    if (out.length < 2) return out;
    var i = rng.int(0, out.length), j = rng.int(0, out.length);
    if (i > j) { var t = i; i = j; j = t; }
    var segment = rng.shuffle(out.slice(i, j + 1));
    for (var k = 0; k < segment.length; k++) out[i + k] = segment[k];
    return out;
  }
  function mutateInsert(g, rng) {
    var out = g.slice();
    if (out.length < 2) return out;
    var from = rng.int(0, out.length);
    var gene = out.splice(from, 1)[0];
    out.splice(rng.int(0, out.length + 1), 0, gene);
    return out;
  }
  function mutateIntegerCreep(g, rng, rate, lo, hi, step) {
    var p = rate === undefined ? 1 / Math.max(1, g.length) : rate;
    var st = step || 1;
    var out = g.slice();
    forEachMutatedIndex(g.length, p, rng, function (i) {
      out[i] = clamp(out[i] + rng.intInclusive(-st, st), lo, hi);
    });
    return out;
  }
  function makeMutation(name, opts) {
    opts = opts || {};
    switch (name) {
      case 'bit-flip': return function (g, rng, rate) { return mutateBitFlip(g, rng, rate); };
      case 'gaussian': return function (g, rng, rate) {
        return mutateGaussian(g, rng, rate, opts.sigma, opts.bounds);
      };
      case 'uniform-reset': return function (g, rng, rate) {
        return mutateUniformReset(g, rng, rate, opts.bounds);
      };
      case 'polynomial': return function (g, rng, rate) {
        return mutatePolynomial(g, rng, rate, opts.eta, opts.bounds);
      };
      case 'swap': return function (g, rng, rate) { return mutateSwap(g, rng, rate); };
      case 'inversion': return function (g, rng) { return mutateInversion(g, rng); };
      case 'scramble': return function (g, rng) { return mutateScramble(g, rng); };
      case 'insert': return function (g, rng) { return mutateInsert(g, rng); };
      case 'creep': return function (g, rng, rate) {
        return mutateIntegerCreep(g, rng, rate, opts.lo || 0,
          opts.hi === undefined ? 9 : opts.hi, opts.step);
      };
      default: return function (g, rng, rate) { return mutateBitFlip(g, rng, rate); };
    }
  }

  /* ============================================================
   * 六、多樣性度量
   * ============================================================ */

  function populationDiversity(genomes) {
    // 各基因座標準差的 RMS（與平均兩兩距離成正比，O(n·dim) 計算）
    if (!genomes.length || !Array.isArray(genomes[0])) return 0;
    var dim = genomes[0].length, n = genomes.length, totalVar = 0;
    for (var locus = 0; locus < dim; locus++) {
      var m = 0, i;
      for (i = 0; i < n; i++) m += genomes[i][locus];
      m /= n;
      var v = 0;
      for (i = 0; i < n; i++) {
        var d = genomes[i][locus] - m;
        v += d * d;
      }
      totalVar += v / n;
    }
    return Math.sqrt(totalVar / Math.max(1, dim));
  }
  function alleleEntropy(genomes) {
    // 每個基因座的 Shannon 熵平均（離散基因用）
    if (!genomes.length || !Array.isArray(genomes[0])) return 0;
    var dim = genomes[0].length, totalEntropy = 0;
    for (var locus = 0; locus < dim; locus++) {
      var counts = {};
      genomes.forEach(function (g) {
        var key = String(g[locus]);
        counts[key] = (counts[key] || 0) + 1;
      });
      var entropy = 0;
      for (var k in counts) {
        var p = counts[k] / genomes.length;
        entropy -= p * Math.log2(p);
      }
      totalEntropy += entropy;
    }
    return dim ? totalEntropy / dim : 0;
  }
  function geneVariance(genomes) {
    if (!genomes.length || !Array.isArray(genomes[0])) return 0;
    var dim = genomes[0].length, total = 0;
    for (var locus = 0; locus < dim; locus++) {
      var column = genomes.map(function (g) { return g[locus]; });
      total += variance(column);
    }
    return dim ? total / dim : 0;
  }
  function uniqueGenomeRatio(genomes) {
    if (!genomes.length) return 0;
    var seen = {}, unique = 0;
    genomes.forEach(function (g) {
      var key;
      if (Array.isArray(g)) {
        var hash = 2166136261;
        for (var i = 0; i < g.length; i++) {
          var v = typeof g[i] === 'number' ? Math.round(g[i] * 10000) : 0;
          hash = Math.imul(hash ^ (v & 0xffff), 16777619);
          hash = Math.imul(hash ^ ((v >> 16) & 0xffff), 16777619);
        }
        key = hash + ':' + g.length;
      } else {
        key = JSON.stringify(g);
      }
      if (!seen[key]) { seen[key] = true; unique++; }
    });
    return unique / genomes.length;
  }

  /* ============================================================
   * 七、GA 引擎
   * config:
   *   seed, populationSize, genomeType ('binary'|'real'|'permutation'|
   *   'integer'|'custom'), length/dimension, bounds, integerRange,
   *   initGenome(rng), fitness(genome)->number（越大越好，必填或用
   *   fitnessFn), cloneGenome, crossover(a,b,rng)->[c1,c2],
   *   mutation(genome,rng,rate), crossoverRate, mutationRate,
   *   eliteCount, selection, tournamentSize, niching ('none'|'crowding'),
   *   crowdingDistance(a,b), adaptiveMutation, mutationRateMin/Max,
   *   stagnationLimit（>0 時停滯重啟最差比例）, restartFraction,
   *   targetFitness, seedGenomes（注入初始族群前段）, localSearch
   *   (genome,rng)->genome（memetic，套用機率 localSearchRate）
   * ============================================================ */

  function defaultOperators(config) {
    var type = config.genomeType || 'binary';
    var length = config.length || config.dimension || 20;
    var bounds = config.bounds || [-5, 5];
    var ops = {};
    if (type === 'binary') {
      ops.init = function (rng) { return randomBinaryGenome(rng, length); };
      ops.crossover = makeCrossover(config.crossoverName || 'uniform');
      ops.mutation = makeMutation('bit-flip');
    } else if (type === 'real') {
      ops.init = function (rng) { return randomRealGenome(rng, length, bounds); };
      ops.crossover = makeCrossover(config.crossoverName || 'sbx', { bounds: bounds });
      ops.mutation = makeMutation(config.mutationName || 'polynomial', { bounds: bounds });
    } else if (type === 'permutation') {
      ops.init = function (rng) { return randomPermutation(rng, length); };
      ops.crossover = makeCrossover(config.crossoverName || 'ox');
      ops.mutation = function (g, rng, rate) {
        // 排列突變混合 swap / inversion / insert，rate 控制觸發機率
        if (rng() > Math.min(1, (rate === undefined ? 0.2 : rate) * 4)) return g.slice();
        var pick = rng();
        if (pick < 0.4) return mutateSwap(g, rng);
        if (pick < 0.7) return mutateInversion(g, rng);
        return mutateInsert(g, rng);
      };
    } else if (type === 'integer') {
      var range = config.integerRange || [0, 9];
      ops.init = function (rng) {
        return randomIntegerGenome(rng, length, range[0], range[1]);
      };
      ops.crossover = makeCrossover(config.crossoverName || 'uniform');
      ops.mutation = makeMutation('creep', { lo: range[0], hi: range[1] });
    } else {
      ops.init = config.initGenome;
      ops.crossover = config.crossover;
      ops.mutation = config.mutation;
    }
    return ops;
  }

  function createGA(config) {
    config = config || {};
    var fitnessFn = config.fitness || config.fitnessFn;
    if (typeof fitnessFn !== 'function') {
      throw new Error('createGA 需要 fitness(genome) 函數');
    }
    var rng = makeRNG(config.seed);
    var defaults = defaultOperators(config);
    var initGenome = config.initGenome || defaults.init;
    var crossoverFn = config.crossover || defaults.crossover;
    var mutationFn = config.mutation || defaults.mutation;
    var cloneGenome = config.cloneGenome || function (g) {
      return Array.isArray(g) ? g.slice() : deepClone(g);
    };
    if (!initGenome || !crossoverFn || !mutationFn) {
      throw new Error('custom 基因組需提供 initGenome/crossover/mutation');
    }
    var popSize = Math.max(2, config.populationSize || 50);
    var eliteCount = clamp(
      config.eliteCount === undefined ? 2 : config.eliteCount, 0, popSize - 1);
    var crossoverRate = config.crossoverRate === undefined ? 0.9 : config.crossoverRate;
    var baseMutationRate = config.mutationRate === undefined ? 0.05 : config.mutationRate;
    var selector = makeSelector(config.selection || 'tournament', config);
    var useSUS = config.selection === 'sus';

    var ga = {
      config: config,
      rng: rng,
      generation: 0,
      population: [],       // [{genome, fitness, age, bornGen}]
      history: [],          // 每代統計
      hallOfFame: [],       // 歷代最佳（去重後依適應度排序）
      evaluations: 0,
      mutationRate: baseMutationRate,
      bestEverFitness: -Infinity,
      generationsSinceImprovement: 0,
      finished: false,
      finishReason: null
    };

    function evaluate(genome) {
      ga.evaluations++;
      var f = fitnessFn(genome);
      return isFiniteNumber(f) ? f : -1e18;
    }
    function makeIndividual(genome, bornGen) {
      return { genome: genome, fitness: evaluate(genome), age: 0, bornGen: bornGen };
    }
    function sortedPopulation() {
      return ga.population.slice().sort(function (a, b) { return b.fitness - a.fitness; });
    }
    function recordHallOfFame(bestGenome, bestFitness) {
      if (!bestGenome) return;
      var key = JSON.stringify(bestGenome);
      var exists = ga.hallOfFame.some(function (entry) {
        return entry._key === key;
      });
      if (!exists) {
        ga.hallOfFame.push({
          genome: cloneGenome(bestGenome),
          fitness: bestFitness,
          generation: ga.generation,
          _key: key
        });
        ga.hallOfFame.sort(function (a, b) { return b.fitness - a.fitness; });
        ga.hallOfFame = ga.hallOfFame.slice(0, config.hallOfFameSize || 10);
      }
    }
    function computeStats() {
      var fits = ga.population.map(function (ind) { return ind.fitness; });
      var genomes = ga.population.map(function (ind) { return ind.genome; });
      var bestIdx = argMax(fits);
      var sortedFits = fits.slice().sort(function (a, b) { return a - b; });
      function quantile(p) {
        var idx = p * (sortedFits.length - 1);
        var lo = Math.floor(idx), hi = Math.ceil(idx);
        return lo === hi ? sortedFits[lo]
          : sortedFits[lo] + (sortedFits[hi] - sortedFits[lo]) * (idx - lo);
      }
      return {
        generation: ga.generation,
        best: fits[bestIdx],
        worst: sortedFits[0],
        mean: mean(fits),
        median: quantile(0.5),
        std: stddev(fits),
        q1: quantile(0.25),
        q3: quantile(0.75),
        diversity: populationDiversity(genomes),
        uniqueRatio: uniqueGenomeRatio(genomes),
        mutationRate: ga.mutationRate,
        evaluations: ga.evaluations,
        bestGenome: cloneGenome(ga.population[bestIdx].genome)
      };
    }
    function pushHistory() {
      var stats = computeStats();
      ga.history.push(stats);
      recordHallOfFame(stats.bestGenome, stats.best);
      if (stats.best > ga.bestEverFitness + 1e-12) {
        ga.bestEverFitness = stats.best;
        ga.generationsSinceImprovement = 0;
      } else {
        ga.generationsSinceImprovement++;
      }
      return stats;
    }

    ga.initialize = function () {
      ga.population = [];
      ga.generation = 0;
      ga.history = [];
      ga.hallOfFame = [];
      ga.evaluations = 0;
      ga.mutationRate = baseMutationRate;
      ga.bestEverFitness = -Infinity;
      ga.generationsSinceImprovement = 0;
      ga.finished = false;
      ga.finishReason = null;
      var seeds = config.seedGenomes || [];
      for (var i = 0; i < popSize; i++) {
        var genome = i < seeds.length ? cloneGenome(seeds[i]) : initGenome(rng);
        ga.population.push(makeIndividual(genome, 0));
      }
      pushHistory();
      return ga;
    };

    function selectParentIndex(fits, susPool) {
      if (useSUS && susPool && susPool.length) return susPool.pop();
      return selector(fits, rng);
    }

    function crowdingReplace(offspring, parents) {
      // Deterministic crowding-lite：子代只與較相似的親代競爭
      var dist = config.crowdingDistance || function (a, b) {
        return Array.isArray(a) && Array.isArray(b) ? euclidean(a, b) : 0;
      };
      var nextPop = [];
      for (var i = 0; i < offspring.length; i++) {
        var child = offspring[i];
        var pA = parents[i * 2], pB = parents[i * 2 + 1];
        if (!pA || !pB) { nextPop.push(child); continue; }
        var rival = dist(child.genome, pA.genome) <= dist(child.genome, pB.genome)
          ? pA : pB;
        nextPop.push(child.fitness >= rival.fitness ? child : rival);
      }
      return nextPop;
    }

    function adaptMutationRate(stats, offspringFitnesses, parentMean) {
      if (!config.adaptiveMutation) return;
      var minRate = config.mutationRateMin === undefined
        ? baseMutationRate * 0.2 : config.mutationRateMin;
      var maxRate = config.mutationRateMax === undefined
        ? Math.min(0.6, baseMutationRate * 4) : config.mutationRateMax;
      var success = offspringFitnesses.length
        ? offspringFitnesses.filter(function (f) { return f > parentMean; }).length /
          offspringFitnesses.length
        : 0;
      // 成功率回饋：子代普遍優於親代平均時降低突變加強開發，
      // 成功率過低或多樣性崩潰時提高突變加強探索
      if (success > 0.35) ga.mutationRate *= 0.94;
      else if (success < 0.1) ga.mutationRate *= 1.12;
      if (stats.diversity < (config.diversityFloor || 0.02)) ga.mutationRate *= 1.25;
      if (ga.generationsSinceImprovement > 15) ga.mutationRate *= 1.15;
      ga.mutationRate = clamp(ga.mutationRate, minRate, maxRate);
    }

    function maybeRestart() {
      var limit = config.stagnationLimit || 0;
      if (!limit || ga.generationsSinceImprovement < limit) return false;
      var fraction = clamp(config.restartFraction || 0.5, 0.05, 0.95);
      var sorted = sortedPopulation();
      var keep = Math.max(eliteCount, Math.floor(popSize * (1 - fraction)));
      var nextPop = sorted.slice(0, keep);
      while (nextPop.length < popSize) {
        nextPop.push(makeIndividual(initGenome(rng), ga.generation));
      }
      ga.population = nextPop;
      ga.generationsSinceImprovement = 0;
      ga.mutationRate = baseMutationRate;
      return true;
    }

    ga.step = function () {
      if (!ga.population.length) ga.initialize();
      if (ga.finished) return ga.history[ga.history.length - 1];
      var fits = ga.population.map(function (ind) { return ind.fitness; });
      var parentMean = mean(fits);
      var sorted = sortedPopulation();
      var elites = sorted.slice(0, eliteCount).map(function (ind) {
        return { genome: cloneGenome(ind.genome), fitness: ind.fitness,
                 age: ind.age + 1, bornGen: ind.bornGen };
      });
      var susPool = useSUS ? selectSUS(fits, rng, popSize * 2) : null;
      var offspring = [], parentsUsed = [];
      var targetOffspring = config.niching === 'crowding'
        ? popSize : popSize - eliteCount;
      while (offspring.length < targetOffspring) {
        var p1 = ga.population[selectParentIndex(fits, susPool)];
        var p2 = ga.population[selectParentIndex(fits, susPool)];
        parentsUsed.push(p1, p2);
        var children;
        if (rng() < crossoverRate) {
          children = crossoverFn(cloneGenome(p1.genome), cloneGenome(p2.genome), rng);
        } else {
          children = [cloneGenome(p1.genome), cloneGenome(p2.genome)];
        }
        for (var c = 0; c < children.length && offspring.length < targetOffspring; c++) {
          var childGenome = mutationFn(children[c], rng, ga.mutationRate);
          if (config.localSearch &&
              rng() < (config.localSearchRate === undefined ? 0.1 : config.localSearchRate)) {
            childGenome = config.localSearch(childGenome, rng);
          }
          offspring.push(makeIndividual(childGenome, ga.generation + 1));
        }
      }
      if (config.niching === 'crowding') {
        ga.population = crowdingReplace(offspring, parentsUsed);
        // 菁英保護：確保歷代最佳不遺失
        var currentBest = sortedPopulation()[0];
        if (elites.length && elites[0].fitness > currentBest.fitness) {
          ga.population[argMin(ga.population.map(function (i) { return i.fitness; }))] =
            elites[0];
        }
      } else {
        ga.population = elites.concat(offspring);
      }
      ga.population.forEach(function (ind) { ind.age++; });
      ga.generation++;
      var stats = pushHistory();
      adaptMutationRate(stats,
        offspring.map(function (o) { return o.fitness; }), parentMean);
      if (config.targetFitness !== undefined && stats.best >= config.targetFitness) {
        ga.finished = true;
        ga.finishReason = 'target';
      }
      maybeRestart();
      return stats;
    };

    ga.run = function (generations, onGen) {
      if (!ga.population.length) ga.initialize();
      var gens = generations || config.maxGenerations || 100;
      for (var i = 0; i < gens && !ga.finished; i++) {
        var stats = ga.step();
        if (onGen) {
          var verdict = onGen(stats, ga);
          if (verdict === false) { ga.finished = true; ga.finishReason = 'callback'; }
        }
      }
      if (!ga.finished) ga.finishReason = 'generations';
      return ga.result();
    };

    ga.best = function () {
      var sorted = sortedPopulation();
      return sorted.length
        ? { genome: cloneGenome(sorted[0].genome), fitness: sorted[0].fitness }
        : null;
    };
    ga.stats = function () {
      return ga.history.length ? ga.history[ga.history.length - 1] : computeStats();
    };
    ga.result = function () {
      var best = ga.best();
      return {
        bestGenome: best ? best.genome : null,
        bestFitness: best ? best.fitness : -Infinity,
        generations: ga.generation,
        evaluations: ga.evaluations,
        history: ga.history,
        hallOfFame: ga.hallOfFame,
        finishReason: ga.finishReason,
        population: ga.population.map(function (ind) {
          return { genome: cloneGenome(ind.genome), fitness: ind.fitness };
        })
      };
    };
    ga.inject = function (genomes) {
      // 外部注入（島嶼遷移用）：取代最差個體
      genomes.forEach(function (genome) {
        var worstIdx = argMin(ga.population.map(function (i) { return i.fitness; }));
        ga.population[worstIdx] = makeIndividual(cloneGenome(genome), ga.generation);
      });
    };
    ga.topGenomes = function (k) {
      return sortedPopulation().slice(0, k || 1).map(function (ind) {
        return cloneGenome(ind.genome);
      });
    };
    return ga;
  }

  /* ============================================================
   * 八、基準函數（已知全域最佳解）
   * value(x) 為原始函數值；minimize 表示越小越好。
   * fitness(x) 統一轉成越大越好供 GA 使用。
   * ============================================================ */

  var BENCHMARKS = {
    onemax: {
      name: 'OneMax', nameZh: 'OneMax（二進位全 1）', type: 'binary',
      defaultDimension: 64, minimize: false, optimumValue: null, // = dimension
      optimumPoint: function (dim) { return new Array(dim).fill(1); },
      value: function (x) { return sum(x); },
      describe: '二進位字串中 1 的個數，最大值為維度本身。'
    },
    sphere: {
      name: 'Sphere', nameZh: '球面函數', type: 'real',
      defaultDimension: 10, bounds: [-5.12, 5.12], minimize: true, optimumValue: 0,
      optimumPoint: function (dim) { return new Array(dim).fill(0); },
      value: function (x) {
        var s = 0;
        for (var i = 0; i < x.length; i++) s += x[i] * x[i];
        return s;
      },
      describe: '凸函數，單一全域最小值在原點。'
    },
    rastrigin: {
      name: 'Rastrigin', nameZh: 'Rastrigin 函數', type: 'real',
      defaultDimension: 10, bounds: [-5.12, 5.12], minimize: true, optimumValue: 0,
      optimumPoint: function (dim) { return new Array(dim).fill(0); },
      value: function (x) {
        var s = 10 * x.length;
        for (var i = 0; i < x.length; i++) {
          s += x[i] * x[i] - 10 * Math.cos(2 * Math.PI * x[i]);
        }
        return s;
      },
      describe: '大量局部最小值的多峰函數，全域最小值在原點。'
    },
    rosenbrock: {
      name: 'Rosenbrock', nameZh: 'Rosenbrock 香蕉函數', type: 'real',
      defaultDimension: 10, bounds: [-2.048, 2.048], minimize: true, optimumValue: 0,
      optimumPoint: function (dim) { return new Array(dim).fill(1); },
      value: function (x) {
        var s = 0;
        for (var i = 0; i < x.length - 1; i++) {
          s += 100 * Math.pow(x[i + 1] - x[i] * x[i], 2) + Math.pow(1 - x[i], 2);
        }
        return s;
      },
      describe: '狹窄彎曲山谷，全域最小值在 (1,1,…,1)。'
    },
    ackley: {
      name: 'Ackley', nameZh: 'Ackley 函數', type: 'real',
      defaultDimension: 10, bounds: [-32.768, 32.768], minimize: true, optimumValue: 0,
      optimumPoint: function (dim) { return new Array(dim).fill(0); },
      value: function (x) {
        var d = x.length, sumSq = 0, sumCos = 0;
        for (var i = 0; i < d; i++) {
          sumSq += x[i] * x[i];
          sumCos += Math.cos(2 * Math.PI * x[i]);
        }
        return -20 * Math.exp(-0.2 * Math.sqrt(sumSq / d)) -
          Math.exp(sumCos / d) + 20 + Math.E;
      },
      describe: '外圍近乎平坦、中央深坑的多峰函數。'
    },
    schwefel: {
      name: 'Schwefel', nameZh: 'Schwefel 函數', type: 'real',
      defaultDimension: 10, bounds: [-500, 500], minimize: true, optimumValue: 0,
      optimumPoint: function (dim) { return new Array(dim).fill(420.9687); },
      value: function (x) {
        var s = 418.9829 * x.length;
        for (var i = 0; i < x.length; i++) {
          s -= x[i] * Math.sin(Math.sqrt(Math.abs(x[i])));
        }
        return s;
      },
      describe: '全域最小值遠離次佳局部最小值，具欺騙性。'
    },
    griewank: {
      name: 'Griewank', nameZh: 'Griewank 函數', type: 'real',
      defaultDimension: 10, bounds: [-600, 600], minimize: true, optimumValue: 0,
      optimumPoint: function (dim) { return new Array(dim).fill(0); },
      value: function (x) {
        var prod = 1, s = 0;
        for (var i = 0; i < x.length; i++) {
          prod *= Math.cos(x[i] / Math.sqrt(i + 1));
          s += x[i] * x[i];
        }
        return s / 4000 - prod + 1;
      },
      describe: '乘積項造成大量規律局部最小值。'
    },
    levy: {
      name: 'Levy', nameZh: 'Levy 函數', type: 'real',
      defaultDimension: 10, bounds: [-10, 10], minimize: true, optimumValue: 0,
      optimumPoint: function (dim) { return new Array(dim).fill(1); },
      value: function (x) {
        function w(v) { return 1 + (v - 1) / 4; }
        var s = Math.pow(Math.sin(Math.PI * w(x[0])), 2);
        for (var i = 0; i < x.length - 1; i++) {
          s += Math.pow(w(x[i]) - 1, 2) *
            (1 + 10 * Math.pow(Math.sin(Math.PI * w(x[i]) + 1), 2));
        }
        var last = w(x[x.length - 1]);
        s += Math.pow(last - 1, 2) * (1 + Math.pow(Math.sin(2 * Math.PI * last), 2));
        return s;
      },
      describe: '多峰函數，全域最小值在 (1,1,…,1)。'
    }
  };

  function benchmarkFitness(bench, x) {
    var v = bench.value(x);
    return bench.minimize ? -v : v;
  }
  function solveBenchmark(name, opts) {
    opts = opts || {};
    var bench = BENCHMARKS[name];
    if (!bench) throw new Error('未知基準函數：' + name);
    var dim = opts.dimension || bench.defaultDimension;
    var optimum = bench.optimumValue === null ? dim : bench.optimumValue;
    var ga = createGA({
      seed: opts.seed,
      populationSize: opts.populationSize || 80,
      genomeType: bench.type,
      length: dim,
      bounds: bench.bounds,
      fitness: function (x) { return benchmarkFitness(bench, x); },
      selection: opts.selection || 'tournament',
      tournamentSize: opts.tournamentSize || 3,
      crossoverName: opts.crossoverName,
      mutationName: opts.mutationName,
      crossoverRate: opts.crossoverRate === undefined ? 0.9 : opts.crossoverRate,
      mutationRate: opts.mutationRate === undefined
        ? (bench.type === 'binary' ? 1 / dim : Math.min(0.3, 2 / dim))
        : opts.mutationRate,
      eliteCount: opts.eliteCount === undefined ? 2 : opts.eliteCount,
      adaptiveMutation: !!opts.adaptiveMutation,
      niching: opts.niching,
      targetFitness: opts.targetFitness,
      stagnationLimit: opts.stagnationLimit || 0
    });
    ga.initialize();
    var initialBest = bench.value(ga.best().genome);
    var result = ga.run(opts.generations || 200, opts.onGen);
    var bestValue = bench.value(result.bestGenome);
    return {
      benchmark: name, nameZh: bench.nameZh, dimension: dim,
      bestGenome: result.bestGenome, bestValue: bestValue,
      bestFitness: result.bestFitness,
      initialBestValue: initialBest,
      optimumValue: optimum,
      optimumPoint: bench.optimumPoint(dim),
      gapToOptimum: bench.minimize ? bestValue - optimum : optimum - bestValue,
      solved: Math.abs(bestValue - optimum) < (opts.tolerance || 1e-6),
      generations: result.generations, evaluations: result.evaluations,
      history: result.history.map(function (h) {
        return {
          generation: h.generation,
          bestValue: bench.minimize ? -h.best : h.best,
          meanFitness: h.mean, diversity: h.diversity
        };
      })
    };
  }
  function compareSelectionsOnBenchmark(name, opts) {
    opts = opts || {};
    var methods = ['tournament', 'roulette', 'rank', 'sus', 'truncation'];
    return methods.map(function (method) {
      var r = solveBenchmark(name, {
        seed: opts.seed, dimension: opts.dimension,
        populationSize: opts.populationSize || 60,
        generations: opts.generations || 120, selection: method
      });
      return { selection: method, bestValue: r.bestValue,
               evaluations: r.evaluations, gapToOptimum: r.gapToOptimum };
    });
  }

  /* ============================================================
   * 九、旅行推銷員問題（TSP）
   * ============================================================ */

  function generateCities(rng, count, opts) {
    opts = opts || {};
    var width = opts.width || 100, height = opts.height || 100;
    var cities = [], i;
    if (opts.layout === 'circle') {
      for (i = 0; i < count; i++) {
        var angle = (i / count) * Math.PI * 2;
        cities.push({
          x: width / 2 + Math.cos(angle) * width * 0.42,
          y: height / 2 + Math.sin(angle) * height * 0.42
        });
      }
      return rng.shuffle(cities);
    }
    if (opts.layout === 'clusters') {
      var centers = [];
      var clusterCount = opts.clusters || 4;
      for (i = 0; i < clusterCount; i++) {
        centers.push({ x: rng.range(0.15, 0.85) * width, y: rng.range(0.15, 0.85) * height });
      }
      for (i = 0; i < count; i++) {
        var c = centers[i % clusterCount];
        cities.push({
          x: clamp(c.x + rng.gauss(0, width * 0.07), 0, width),
          y: clamp(c.y + rng.gauss(0, height * 0.07), 0, height)
        });
      }
      return cities;
    }
    if (opts.layout === 'grid') {
      var side = Math.ceil(Math.sqrt(count));
      for (i = 0; i < count; i++) {
        cities.push({
          x: (i % side + 0.5) * width / side + rng.gauss(0, width / side * 0.15),
          y: (Math.floor(i / side) + 0.5) * height / side + rng.gauss(0, height / side * 0.15)
        });
      }
      return rng.shuffle(cities);
    }
    for (i = 0; i < count; i++) {
      cities.push({ x: rng.range(0, width), y: rng.range(0, height) });
    }
    return cities;
  }
  function distanceMatrix(cities) {
    return cities.map(function (a) {
      return cities.map(function (b) {
        return Math.hypot(a.x - b.x, a.y - b.y);
      });
    });
  }
  function tourLength(tour, dist) {
    var total = 0;
    for (var i = 0; i < tour.length; i++) {
      total += dist[tour[i]][tour[(i + 1) % tour.length]];
    }
    return total;
  }
  function nearestNeighborTour(dist, start) {
    var n = dist.length, visited = new Array(n).fill(false);
    var tour = [start || 0];
    visited[tour[0]] = true;
    while (tour.length < n) {
      var last = tour[tour.length - 1], best = -1, bestDist = Infinity;
      for (var i = 0; i < n; i++) {
        if (!visited[i] && dist[last][i] < bestDist) {
          bestDist = dist[last][i]; best = i;
        }
      }
      tour.push(best); visited[best] = true;
    }
    return tour;
  }
  function twoOpt(tour, dist, maxPasses) {
    // 經典 2-opt 局部搜尋：反轉片段消除交叉邊，直到局部最佳
    var route = tour.slice(), n = route.length, improved = true, passes = 0;
    var limit = maxPasses || 50;
    while (improved && passes < limit) {
      improved = false; passes++;
      for (var i = 0; i < n - 1; i++) {
        for (var j = i + 2; j < n; j++) {
          if (i === 0 && j === n - 1) continue;
          var a = route[i], b = route[i + 1];
          var c = route[j], d = route[(j + 1) % n];
          var delta = dist[a][c] + dist[b][d] - dist[a][b] - dist[c][d];
          if (delta < -1e-10) {
            var lo = i + 1, hi = j;
            while (lo < hi) {
              var tmpCity = route[lo]; route[lo] = route[hi]; route[hi] = tmpCity;
              lo++; hi--;
            }
            improved = true;
          }
        }
      }
    }
    return route;
  }
  function orOpt(tour, dist, maxPasses) {
    // Or-opt：搬移長度 1..3 的片段到更好的位置
    var route = tour.slice(), n = route.length, passes = 0;
    var limit = maxPasses || 20, improved = true;
    while (improved && passes < limit) {
      improved = false; passes++;
      var currentLength = tourLength(route, dist);
      outer:
      for (var segLen = 1; segLen <= 3; segLen++) {
        for (var i = 0; i < n; i++) {
          var segment = [];
          for (var s = 0; s < segLen; s++) segment.push(route[(i + s) % n]);
          var rest = route.filter(function (city) { return segment.indexOf(city) === -1; });
          for (var j = 0; j <= rest.length; j++) {
            if (j === i) continue;
            var candidate = rest.slice(0, j).concat(segment).concat(rest.slice(j));
            if (tourLength(candidate, dist) < currentLength - 1e-10) {
              route = candidate; improved = true;
              break outer;
            }
          }
        }
      }
    }
    return route;
  }
  function solveTSP(opts) {
    opts = opts || {};
    var rng = makeRNG(opts.seed);
    var cityCount = opts.cityCount || (opts.cities ? opts.cities.length : 30);
    var cities = opts.cities || generateCities(rng, cityCount, opts);
    var dist = distanceMatrix(cities);
    var nnTour = nearestNeighborTour(dist, 0);
    var nnLength = tourLength(nnTour, dist);
    var nnTwoOptLength = tourLength(twoOpt(nnTour, dist), dist);
    // 初始族群混入多起點最近鄰居解，給 GA 良好起點但保留多樣性
    var seedGenomes = [];
    var seedCount = Math.min(cityCount, opts.nnSeeds === undefined ? 5 : opts.nnSeeds);
    for (var s = 0; s < seedCount; s++) {
      seedGenomes.push(nearestNeighborTour(dist, s % cityCount));
    }
    var memetic = opts.memetic !== false;
    var ga = createGA({
      seed: opts.seed === undefined ? undefined : opts.seed + 7919,
      populationSize: opts.populationSize || 100,
      genomeType: 'permutation',
      length: cityCount,
      fitness: function (tour) { return -tourLength(tour, dist); },
      selection: opts.selection || 'tournament',
      tournamentSize: opts.tournamentSize || 3,
      crossoverName: opts.crossoverName || 'ox',
      crossoverRate: opts.crossoverRate === undefined ? 0.9 : opts.crossoverRate,
      mutationRate: opts.mutationRate === undefined ? 0.15 : opts.mutationRate,
      eliteCount: opts.eliteCount === undefined ? 2 : opts.eliteCount,
      seedGenomes: seedGenomes,
      localSearch: memetic ? function (tour) { return twoOpt(tour, dist, 8); } : null,
      localSearchRate: opts.localSearchRate === undefined ? 0.08 : opts.localSearchRate
    });
    ga.initialize();
    var result = ga.run(opts.generations || 200, opts.onGen);
    var bestTour = twoOpt(result.bestGenome, dist);
    bestTour = orOpt(bestTour, dist, 6);
    bestTour = twoOpt(bestTour, dist);
    var bestLength = tourLength(bestTour, dist);
    return {
      cities: cities, tour: bestTour, length: bestLength,
      nearestNeighborTour: nnTour, nearestNeighborLength: nnLength,
      nearestNeighborTwoOptLength: nnTwoOptLength,
      improvementOverNN: nnLength > 0 ? (nnLength - bestLength) / nnLength : 0,
      beatsNN: bestLength < nnLength,
      generations: result.generations, evaluations: result.evaluations,
      history: result.history.map(function (h) {
        return { generation: h.generation, bestLength: -h.best, diversity: h.diversity };
      })
    };
  }

  /* ============================================================
   * 十、0/1 背包問題（含動態規劃最佳解驗證）
   * ============================================================ */

  function generateKnapsackItems(rng, count, opts) {
    opts = opts || {};
    var items = [];
    for (var i = 0; i < count; i++) {
      var weight = rng.intInclusive(1, opts.maxWeight || 30);
      var value;
      if (opts.correlated) {
        value = Math.max(1, Math.round(weight * rng.range(0.7, 1.6) + rng.gauss(0, 3)));
      } else {
        value = rng.intInclusive(1, opts.maxValue || 50);
      }
      items.push({ index: i, weight: weight, value: value, ratio: value / weight });
    }
    return items;
  }
  function knapsackTotals(genome, items) {
    var weight = 0, value = 0, selected = [];
    genome.forEach(function (bit, i) {
      if (bit) { weight += items[i].weight; value += items[i].value; selected.push(i); }
    });
    return { weight: weight, value: value, selected: selected };
  }
  function repairKnapsack(genome, items, capacity, orders) {
    // 超重時依價值密度最低者先移除；修復後貪婪填入還塞得下的高密度物品
    var g = genome.slice();
    var totals = knapsackTotals(g, items);
    var selectedByRatioAsc = orders ? orders.asc.filter(function (idx) { return g[idx]; })
      : totals.selected.slice().sort(function (a, b) {
          return items[a].ratio - items[b].ratio;
        });
    var idx = 0;
    while (totals.weight > capacity && idx < selectedByRatioAsc.length) {
      var remove = selectedByRatioAsc[idx++];
      g[remove] = 0;
      totals.weight -= items[remove].weight;
      totals.value -= items[remove].value;
    }
    var unselectedByRatioDesc = orders
      ? orders.desc.filter(function (idx) { return !g[idx]; })
          .map(function (idx) { return items[idx]; })
      : items.filter(function (item) { return !g[item.index]; })
          .sort(function (a, b) { return b.ratio - a.ratio; });
    unselectedByRatioDesc.forEach(function (item) {
      if (totals.weight + item.weight <= capacity) {
        // 確定性填滿；隨機性由 GA 突變提供
        g[item.index] = 1;
        totals.weight += item.weight;
        totals.value += item.value;
      }
    });
    return g;
  }
  function knapsackOptimumDP(items, capacity) {
    // 經典 DP：dp[c] = 容量 c 的最大價值，並回溯選取集合
    var n = items.length;
    var dp = [];
    for (var i = 0; i <= n; i++) dp.push(new Array(capacity + 1).fill(0));
    for (i = 1; i <= n; i++) {
      for (var c = 0; c <= capacity; c++) {
        dp[i][c] = dp[i - 1][c];
        var w = items[i - 1].weight;
        if (w <= c) {
          dp[i][c] = Math.max(dp[i][c], dp[i - 1][c - w] + items[i - 1].value);
        }
      }
    }
    var selected = [], cap = capacity;
    for (i = n; i >= 1; i--) {
      if (dp[i][cap] !== dp[i - 1][cap]) {
        selected.push(i - 1);
        cap -= items[i - 1].weight;
      }
    }
    return { value: dp[n][capacity], selected: selected.reverse() };
  }
  function solveKnapsack(opts) {
    opts = opts || {};
    var rng = makeRNG(opts.seed);
    var itemCount = opts.itemCount || (opts.items ? opts.items.length : 40);
    var items = opts.items || generateKnapsackItems(rng, itemCount, opts);
    var totalWeight = sum(items.map(function (it) { return it.weight; }));
    var capacity = opts.capacity || Math.floor(totalWeight * (opts.capacityRatio || 0.4));
    var useRepair = opts.repair !== false;
    var ratioOrders = {
      asc: items.map(function (it) { return it.index; })
        .sort(function (a, b) { return items[a].ratio - items[b].ratio; }),
      desc: items.map(function (it) { return it.index; })
        .sort(function (a, b) { return items[b].ratio - items[a].ratio; })
    };
    var penaltyPerWeight = opts.penaltyPerWeight || 2;
    var ga = createGA({
      seed: opts.seed === undefined ? undefined : opts.seed + 104729,
      populationSize: opts.populationSize || 80,
      genomeType: 'binary',
      length: itemCount,
      fitness: function (genome) {
        var g = useRepair ? repairKnapsack(genome, items, capacity, ratioOrders) : genome;
        var totals = knapsackTotals(g, items);
        var overweight = Math.max(0, totals.weight - capacity);
        return totals.value - overweight * penaltyPerWeight;
      },
      selection: opts.selection || 'tournament',
      crossoverRate: 0.9,
      mutationRate: opts.mutationRate === undefined ? 1 / itemCount : opts.mutationRate,
      eliteCount: 2
    });
    ga.initialize();
    var result = ga.run(opts.generations || 200, opts.onGen);
    var bestGenome = useRepair
      ? repairKnapsack(result.bestGenome, items, capacity, ratioOrders)
      : result.bestGenome;
    var totals = knapsackTotals(bestGenome, items);
    var optimum = capacity <= 20000 ? knapsackOptimumDP(items, capacity) : null;
    var greedy = repairKnapsack(new Array(itemCount).fill(1), items, capacity);
    return {
      items: items, capacity: capacity, genome: bestGenome,
      selected: totals.selected, totalWeight: totals.weight,
      totalValue: totals.value,
      feasible: totals.weight <= capacity,
      greedyValue: knapsackTotals(greedy, items).value,
      optimumValue: optimum ? optimum.value : null,
      optimumSelected: optimum ? optimum.selected : null,
      optimalityGap: optimum ? optimum.value - totals.value : null,
      generations: result.generations, evaluations: result.evaluations,
      history: result.history.map(function (h) {
        return { generation: h.generation, bestFitness: h.best, meanFitness: h.mean };
      })
    };
  }

  /* ============================================================
   * 十一、N 皇后（排列基因組範例）
   * ============================================================ */

  function nQueensConflicts(board) {
    // board[col] = row；計算互相攻擊的皇后對數
    var conflicts = 0, n = board.length;
    for (var i = 0; i < n; i++) {
      for (var j = i + 1; j < n; j++) {
        if (Math.abs(board[i] - board[j]) === j - i) conflicts++;
      }
    }
    return conflicts;
  }
  function solveNQueens(opts) {
    opts = opts || {};
    var n = opts.n || 12;
    var ga = createGA({
      seed: opts.seed,
      populationSize: opts.populationSize || 120,
      genomeType: 'permutation',
      length: n,
      fitness: function (board) { return -nQueensConflicts(board); },
      mutationRate: opts.mutationRate === undefined ? 0.25 : opts.mutationRate,
      crossoverRate: 0.9, eliteCount: 2,
      targetFitness: 0, stagnationLimit: opts.stagnationLimit || 120
    });
    ga.initialize();
    var result = ga.run(opts.generations || 600, opts.onGen);
    return {
      n: n, board: result.bestGenome,
      conflicts: nQueensConflicts(result.bestGenome),
      solved: nQueensConflicts(result.bestGenome) === 0,
      generations: result.generations, evaluations: result.evaluations,
      history: result.history.map(function (h) {
        return { generation: h.generation, conflicts: -h.best };
      })
    };
  }

  /* ============================================================
   * 十二、演化汽車（示意物理：剛體車身 + 彈簧輪胎接觸）
   * 基因編碼（20 個實數）：
   *   0..7   車身多邊形 8 個頂點半徑
   *   8..11  兩輪相對車身中心的偏移 (x,y)
   *   12..13 輪胎半徑
   *   14..15 馬達扭矩
   *   16     車身質量係數
   *   17     懸吊剛性
   *   18     輪胎抓地力係數
   *   19     極速係數
   * ============================================================ */

  var CAR_GENE_BOUNDS = [
    [0.35, 1.15], [0.35, 1.15], [0.35, 1.15], [0.35, 1.15],
    [0.35, 1.15], [0.35, 1.15], [0.35, 1.15], [0.35, 1.15],
    [-1.1, 0.1], [-0.9, 0.25], [0.1, 1.1], [-0.9, 0.25],
    [0.22, 0.65], [0.22, 0.65],
    [0, 30], [0, 30],
    [0.7, 1.6], [250, 1100], [0.4, 1.6], [8, 20]
  ];
  function decodeCar(genome) {
    var vertices = [];
    for (var i = 0; i < 8; i++) {
      var angle = (i / 8) * Math.PI * 2;
      vertices.push({
        x: Math.cos(angle) * genome[i] * 1.25,
        y: Math.sin(angle) * genome[i] * 0.62
      });
    }
    var area = 0;
    for (i = 0; i < 8; i++) {
      var a = vertices[i], b = vertices[(i + 1) % 8];
      area += a.x * b.y - b.x * a.y;
    }
    area = Math.abs(area) / 2;
    var minX = Infinity, maxXv = -Infinity, minY = Infinity, maxY = -Infinity;
    vertices.forEach(function (v) {
      if (v.x < minX) minX = v.x;
      if (v.x > maxXv) maxXv = v.x;
      if (v.y < minY) minY = v.y;
      if (v.y > maxY) maxY = v.y;
    });
    var width = maxXv - minX;
    var height = maxY - minY;
    var mass = clamp(4.2 * area * genome[16], 1.5, 12);
    return {
      vertices: vertices,
      wheels: [
        { offsetX: genome[8], offsetY: genome[9], radius: genome[12], torque: genome[14] },
        { offsetX: genome[10], offsetY: genome[11], radius: genome[13], torque: genome[15] }
      ],
      mass: mass,
      inertia: Math.max(0.4, mass * (width * width + height * height) / 12),
      suspension: genome[17],
      grip: genome[18],
      topSpeed: genome[19],
      area: area, width: width, height: height
    };
  }
  function baselineCarGenome() {
    return [0.9, 0.75, 0.6, 0.75, 0.9, 0.75, 0.6, 0.75,
      -0.75, -0.45, 0.75, -0.45, 0.42, 0.42, 16, 16, 1, 600, 1, 14];
  }
  function makeTerrain(seed, opts) {
    opts = opts || {};
    var rng = makeRNG(seed === undefined ? 42 : seed);
    var length = opts.length || 400;
    var dx = opts.dx || 1;
    var count = Math.floor(length / dx) + 1;
    var roughness = opts.roughness === undefined ? 1 : opts.roughness;
    var controlSpacing = opts.controlSpacing || 16;
    var controls = [];
    var h = 0;
    for (var cx = 0; cx <= length + controlSpacing; cx += controlSpacing) {
      var difficulty = clamp(cx / length, 0, 1);
      h += rng.gauss(0, (0.25 + difficulty * 1.5) * roughness);
      h = clamp(h, -6, 14);
      controls.push(h);
    }
    var heights = [];
    for (var i = 0; i < count; i++) {
      var x = i * dx;
      var pos = x / controlSpacing;
      var idx = Math.floor(pos), frac = pos - idx;
      var smooth = frac * frac * (3 - 2 * frac);
      var base = lerp(controls[idx], controls[idx + 1], smooth);
      var bump = Math.sin(x * 0.55 + seed) * 0.05 * roughness * clamp(x / 60, 0, 1);
      var startBlend = clamp(x / 12, 0, 1);
      heights.push((base + bump) * startBlend);
    }
    var terrain = {
      seed: seed, length: length, dx: dx, heights: heights,
      roughness: roughness,
      heightAt: function (x) {
        var clamped = clamp(x, 0, length);
        var p = clamped / dx, i0 = Math.floor(p);
        var i1 = Math.min(heights.length - 1, i0 + 1);
        return lerp(heights[i0], heights[i1], p - i0);
      },
      slopeAt: function (x) {
        var e = 0.6;
        return (terrain.heightAt(x + e) - terrain.heightAt(x - e)) / (2 * e);
      },
      points: heights.map(function (height, i) {
        return { x: i * dx, y: height };
      })
    };
    return terrain;
  }
  function simulateCar(genome, terrain, opts) {
    opts = opts || {};
    var car = decodeCar(genome);
    var dt = opts.dt || 1 / 60;
    var maxSteps = opts.steps || 900;
    var record = !!opts.record;
    var frameEvery = opts.frameEvery || 4;
    var gravity = opts.gravity || 9.81;
    var heights = terrain.heights, terrainDx = terrain.dx;
    var terrainLength = terrain.length;
    var lastHeightIndex = heights.length - 1;
    function heightAt(px) {
      var clamped = px < 0 ? 0 : (px > terrainLength ? terrainLength : px);
      var pos = clamped / terrainDx;
      var i0 = Math.floor(pos);
      if (i0 >= lastHeightIndex) return heights[lastHeightIndex];
      var frac = pos - i0;
      return heights[i0] + (heights[i0 + 1] - heights[i0]) * frac;
    }
    var startX = opts.startX === undefined ? 2 : opts.startX;
    var x = startX;
    var y = heightAt(x) + 1.35;
    var vx = 0, vy = 0, theta = 0, omega = 0;
    var wheelAngles = [0, 0];
    var maxX = x, topSpeed = 0, airTime = 0, contactTime = 0;
    var damage = 0, frames = record ? [] : null;
    var lastProgressX = x, lastProgressStep = 0;
    var finished = false, stuck = false, flipped = false;
    var stepsRun = 0;
    var vertices = car.vertices, wheels = car.wheels;
    var vertX = vertices.map(function (v) { return v.x; });
    var vertY = vertices.map(function (v) { return v.y; });
    var wheelOffX = [wheels[0].offsetX, wheels[1].offsetX];
    var wheelOffY = [wheels[0].offsetY, wheels[1].offsetY];
    var wheelRadius = [wheels[0].radius, wheels[1].radius];
    var wheelTorque = [wheels[0].torque, wheels[1].torque];
    var carMass = car.mass, carInertia = car.inertia;
    var suspensionK = car.suspension, gripMu = car.grip, carTopSpeed = car.topSpeed;
    var invDx = 1 / terrainDx;
    for (var step = 0; step < maxSteps; step++) {
      stepsRun = step + 1;
      var cos = Math.cos(theta), sin = Math.sin(theta);
      var fx = 0, fy = -carMass * gravity, torque = 0;
      var anyContact = false;
      for (var wi = 0; wi < 2; wi++) {
        var wx = x + wheelOffX[wi] * cos - wheelOffY[wi] * sin;
        var wy = y + wheelOffX[wi] * sin + wheelOffY[wi] * cos;
        var wIdx = Math.floor(wx * invDx);
        if (wIdx < 0) wIdx = 0;
        else if (wIdx > lastHeightIndex - 1) wIdx = lastHeightIndex - 1;
        var wFrac = wx * invDx - wIdx;
        var wGround = heights[wIdx] + (heights[wIdx + 1] - heights[wIdx]) * wFrac;
        var penetration = wGround + wheelRadius[wi] - wy;
        var rx = wx - x, ry = wy - y;
        var pvx = vx - omega * ry, pvy = vy + omega * rx;
        if (penetration > 0) {
          anyContact = true;
          var slope = (heights[Math.min(lastHeightIndex, wIdx + 1)] -
            heights[Math.max(0, wIdx - 1)]) * invDx * 0.5;
          var invLen = 1 / Math.sqrt(slope * slope + 1);
          var nx = -slope * invLen, ny = invLen;
          var tx = invLen, ty = slope * invLen;
          var vt = pvx * tx + pvy * ty;
          var vn = pvx * nx + pvy * ny;
          var normalForce = suspensionK * penetration - 55 * vn;
          if (normalForce < 0) normalForce = 0;
          var forceX = nx * normalForce, forceY = ny * normalForce;
          var speedFactor = 1 - vt / carTopSpeed;
          if (speedFactor < 0) speedFactor = 0;
          else if (speedFactor > 1) speedFactor = 1;
          var motorForce = (wheelTorque[wi] / wheelRadius[wi]) * speedFactor;
          var tractionLimit = gripMu * normalForce;
          var driveForce = motorForce < tractionLimit ? motorForce : tractionLimit;
          var tangential = driveForce - vt * 1.2;
          forceX += tx * tangential;
          forceY += ty * tangential;
          fx += forceX; fy += forceY;
          torque += rx * forceY - ry * forceX;
          wheelAngles[wi] += (vt / wheelRadius[wi]) * dt;
        } else {
          wheelAngles[wi] += wheelTorque[wi] * 0.35 * dt;
        }
      }
      for (var vi = 0; vi < vertX.length; vi++) {
        var vwx = x + vertX[vi] * cos - vertY[vi] * sin;
        var vwy = y + vertX[vi] * sin + vertY[vi] * cos;
        var vIdx = Math.floor(vwx * invDx);
        if (vIdx < 0) vIdx = 0;
        else if (vIdx > lastHeightIndex - 1) vIdx = lastHeightIndex - 1;
        var vFrac = vwx * invDx - vIdx;
        var vGround = heights[vIdx] + (heights[vIdx + 1] - heights[vIdx]) * vFrac;
        var vPen = vGround + 0.03 - vwy;
        if (vPen > 0) {
          anyContact = true;
          var vrx = vwx - x, vry = vwy - y;
          var vpvx = vx - omega * vry, vpvy = vy + omega * vrx;
          var spring = 2600 * vPen - 90 * vpvy;
          if (spring < 0) spring = 0;
          var vForceX = -vpvx * 14, vForceY = spring;
          fx += vForceX; fy += vForceY;
          torque += vrx * vForceY - vry * vForceX;
          if (vpvy < -1.5) damage += (-vpvy - 1.5) * 0.4;
        }
      }
      if (anyContact) contactTime += dt; else airTime += dt;
      fx += -0.035 * vx * Math.abs(vx);
      fy += -0.02 * vy * Math.abs(vy);
      torque += -omega * carInertia * 0.55;
      vx += (fx / carMass) * dt;
      if (vx < -25) vx = -25; else if (vx > 30) vx = 30;
      vy += (fy / carMass) * dt;
      if (vy < -30) vy = -30; else if (vy > 30) vy = 30;
      omega += (torque / carInertia) * dt;
      if (omega < -9) omega = -9; else if (omega > 9) omega = 9;
      x += vx * dt;
      y += vy * dt;
      theta += omega * dt;
      while (theta > Math.PI) theta -= Math.PI * 2;
      while (theta < -Math.PI) theta += Math.PI * 2;
      if (step % 60 === 59 && !isFinite(x + y + vx + vy + theta)) { stuck = true; break; }
      if (x > maxX) maxX = x;
      var speed = Math.sqrt(vx * vx + vy * vy);
      if (speed > topSpeed) topSpeed = speed;
      if (record && step % frameEvery === 0) {
        frames.push({
          t: roundTo(step * dt, 3), x: roundTo(x, 3), y: roundTo(y, 3),
          theta: roundTo(theta, 4), vx: roundTo(vx, 3), vy: roundTo(vy, 3),
          wheelAngles: [roundTo(wheelAngles[0], 3), roundTo(wheelAngles[1], 3)]
        });
      }
      if (x >= terrainLength - 4) { finished = true; break; }
      if (x < -2) { stuck = true; break; }
      if (step - lastProgressStep >= 240) {
        if (maxX - lastProgressX < 0.35 && step > 240) { stuck = true; break; }
        lastProgressX = maxX; lastProgressStep = step;
      }
      if (Math.cos(theta) < -0.35 && Math.abs(vx) < 0.4 && anyContact && step > 180) {
        flipped = true;
        if (Math.abs(omega) < 0.25) break;
      }
    }
    var distance = Math.max(0, maxX - startX);
    var fitness = distance + (finished ? 60 : 0) - Math.min(8, damage) -
      (flipped && distance < 5 ? 1.5 : 0);
    return {
      fitness: fitness, distance: distance, maxX: maxX, finalX: x, finalY: y,
      finalTheta: theta, time: stepsRun * dt, steps: stepsRun,
      finished: finished, stuck: stuck, flipped: flipped,
      topSpeed: topSpeed, averageSpeed: distance / Math.max(dt, stepsRun * dt),
      airTime: airTime, contactTime: contactTime, damage: damage,
      frames: frames, car: car
    };
  }
  function evolveCars(opts) {
    opts = opts || {};
    var terrain = opts.terrain || makeTerrain(
      opts.terrainSeed === undefined ? (opts.seed || 42) : opts.terrainSeed, opts);
    var steps = opts.steps || 420;
    var simDt = opts.dt || 1 / 30;
    var seedGenomes = [];
    if (opts.seedBaseline !== false) {
      var base = baselineCarGenome();
      // 基準車刻意調弱扭矩，讓演化有明確進步空間
      var weak = base.slice(); weak[14] = 7; weak[15] = 7;
      seedGenomes.push(weak);
      var variant = base.slice();
      variant[12] = 0.55; variant[13] = 0.3; variant[14] = 10; variant[15] = 5;
      seedGenomes.push(variant);
    }
    var ga = createGA({
      seed: opts.seed,
      populationSize: opts.populationSize || 40,
      genomeType: 'real',
      length: CAR_GENE_BOUNDS.length,
      bounds: CAR_GENE_BOUNDS,
      fitness: function (genome) {
        return simulateCar(genome, terrain, { steps: steps, dt: simDt }).fitness;
      },
      crossoverName: 'sbx', mutationName: 'gaussian',
      crossoverRate: 0.9,
      mutationRate: opts.mutationRate === undefined ? 0.16 : opts.mutationRate,
      eliteCount: 3, adaptiveMutation: !!opts.adaptiveMutation,
      seedGenomes: seedGenomes
    });
    ga.initialize();
    var initialBest = simulateCar(ga.best().genome, terrain, { steps: steps, dt: simDt });
    var result = ga.run(opts.generations || 30, opts.onGen);
    var replay = simulateCar(result.bestGenome, terrain,
      { steps: steps, dt: simDt, record: true, frameEvery: opts.frameEvery || 3 });
    return {
      bestGenome: result.bestGenome,
      bestCar: decodeCar(result.bestGenome),
      bestDistance: replay.distance,
      bestFitness: replay.fitness,
      initialBestDistance: initialBest.distance,
      improvement: replay.distance - initialBest.distance,
      terrain: terrain, replay: replay, frames: replay.frames,
      generations: result.generations, evaluations: result.evaluations,
      history: result.history.map(function (h) {
        return {
          generation: h.generation, bestFitness: h.best,
          meanFitness: h.mean, diversity: h.diversity
        };
      }),
      population: result.population
    };
  }

  /* ============================================================
   * 十三、演化生物（分節蠕蟲：Verlet 粒子 + 肌肉收縮 + 錨定摩擦）
   * 基因：5 段長、5 肌肉振幅、5 肌肉相位、6 錨定相位、
   *       6 抓地強度、1 頻率、1 拱起高度 = 29 個實數
   * ============================================================ */

  var CREATURE_NODE_COUNT = 6;
  var CREATURE_GENE_BOUNDS = (function () {
    var bounds = [], i;
    for (i = 0; i < 5; i++) bounds.push([0.35, 0.9]);       // 段長
    for (i = 0; i < 5; i++) bounds.push([0, 0.5]);          // 肌肉振幅
    for (i = 0; i < 5; i++) bounds.push([0, Math.PI * 2]);  // 肌肉相位
    for (i = 0; i < 6; i++) bounds.push([0, Math.PI * 2]);  // 錨定相位
    for (i = 0; i < 6; i++) bounds.push([0, 1]);            // 抓地強度
    bounds.push([0.4, 3.2]);                                 // 頻率 Hz
    bounds.push([0, 0.7]);                                   // 拱起
    return bounds;
  })();
  function decodeCreature(genome) {
    return {
      segmentLengths: genome.slice(0, 5),
      muscleAmplitudes: genome.slice(5, 10),
      musclePhases: genome.slice(10, 15),
      gripPhases: genome.slice(15, 21),
      gripStrengths: genome.slice(21, 27),
      frequency: genome[27],
      arch: genome[28],
      nodeCount: CREATURE_NODE_COUNT
    };
  }
  function simulateCreature(genome, opts) {
    opts = opts || {};
    var creature = decodeCreature(genome);
    var dt = opts.dt || 1 / 60;
    var maxSteps = opts.steps || 660;
    var record = !!opts.record;
    var frameEvery = opts.frameEvery || 4;
    var nodeRadius = 0.16;
    var n = CREATURE_NODE_COUNT;
    // 平坦陣列表示節點位置（Verlet 積分），避免物件配置拖慢評估
    var xs = new Float64Array(n), ys = new Float64Array(n);
    var pxs = new Float64Array(n), pys = new Float64Array(n);
    var i, step, iter;
    for (i = 0; i < n; i++) {
      xs[i] = i * 0.55;
      ys[i] = nodeRadius + 0.25 +
        Math.sin((i / (n - 1)) * Math.PI) * creature.arch;
      pxs[i] = xs[i]; pys[i] = ys[i];
    }
    var startCentroidX = 0;
    for (i = 0; i < n; i++) startCentroidX += xs[i];
    startCentroidX /= n;
    var bendTargets = [];
    for (i = 0; i < 4; i++) {
      bendTargets.push((creature.segmentLengths[i] +
        creature.segmentLengths[i + 1]) * 0.92);
    }
    var segmentTargets = new Float64Array(5);
    var maxHeight = 0, frames = record ? [] : null, stepsRun = 0;
    var gravityStep = 9.81 * dt * dt;
    // 相位以查表索引推進，避免每步多次三角函數/取模
    var phaseStep = creature.frequency * dt * 1024;
    var musclePhaseIdx = creature.musclePhases.map(function (ph) {
      return Math.floor(ph / (Math.PI * 2) * 1024);
    });
    var gripPhaseIdx = creature.gripPhases.map(function (ph) {
      return Math.floor(ph / (Math.PI * 2) * 1024);
    });
    for (step = 0; step < maxSteps; step++) {
      stepsRun = step + 1;
      var t = step * dt;
      var phaseIdx = Math.floor(step * phaseStep);
      for (i = 0; i < 5; i++) {
        segmentTargets[i] = creature.segmentLengths[i] *
          (1 + creature.muscleAmplitudes[i] *
            SIN_TABLE[(phaseIdx + musclePhaseIdx[i]) & 1023]);
      }
      for (i = 0; i < n; i++) {
        var velX = (xs[i] - pxs[i]) * 0.985;
        var velY = (ys[i] - pys[i]) * 0.985;
        pxs[i] = xs[i]; pys[i] = ys[i];
        xs[i] += velX;
        ys[i] += velY - gravityStep;
      }
      // 距離約束迭代：肌肉段長 + 次近鄰彎曲剛性 + 地面
      for (iter = 0; iter < 3; iter++) {
        for (i = 0; i < 5; i++) {
          var dx = xs[i + 1] - xs[i], dy = ys[i + 1] - ys[i];
          var dist = Math.sqrt(dx * dx + dy * dy) || 1e-9;
          var diff = (dist - segmentTargets[i]) / dist * 0.5;
          xs[i] += dx * diff; ys[i] += dy * diff;
          xs[i + 1] -= dx * diff; ys[i + 1] -= dy * diff;
        }
        for (i = 0; i < 4; i++) {
          var bdx = xs[i + 2] - xs[i], bdy = ys[i + 2] - ys[i];
          var bdist = Math.sqrt(bdx * bdx + bdy * bdy) || 1e-9;
          var bdiff = (bdist - bendTargets[i]) / bdist * 0.14;
          xs[i] += bdx * bdiff; ys[i] += bdy * bdiff;
          xs[i + 2] -= bdx * bdiff; ys[i + 2] -= bdy * bdiff;
        }
        for (i = 0; i < n; i++) {
          if (ys[i] < nodeRadius) ys[i] = nodeRadius;
        }
      }
      // 地面錨定摩擦：相位決定哪個節點「抓住」地面
      for (i = 0; i < n; i++) {
        if (ys[i] <= nodeRadius + 0.02) {
          var anchor = 0.5 + 0.5 * SIN_TABLE[(phaseIdx + gripPhaseIdx[i]) & 1023];
          var friction = creature.gripStrengths[i] * anchor * anchor;
          if (friction > 0.96) friction = 0.96;
          var nodeVelX = xs[i] - pxs[i];
          pxs[i] = xs[i] - nodeVelX * (1 - friction);
          pys[i] = ys[i];
        }
        if (ys[i] > maxHeight) maxHeight = ys[i];
      }
      if (step % 120 === 119 && !isFinite(xs[0] + ys[0] + xs[n - 1])) {
        return { fitness: -10, distance: 0, failed: true, frames: frames,
                 creature: creature, steps: stepsRun, time: t };
      }
      if (record && step % frameEvery === 0) {
        var frameNodes = [];
        for (i = 0; i < n; i++) {
          frameNodes.push({ x: roundTo(xs[i], 3), y: roundTo(ys[i], 3) });
        }
        frames.push({ t: roundTo(t, 3), nodes: frameNodes });
      }
    }
    var endCentroidX = 0;
    for (i = 0; i < n; i++) endCentroidX += xs[i];
    endCentroidX /= n;
    var headX = xs[n - 1];
    var distance = endCentroidX - startCentroidX;
    var fitness = distance + clamp(maxHeight - 0.4, 0, 1.2) * 0.15 +
      clamp(headX - endCentroidX, -1, 1) * 0.05;
    var finalNodes = [];
    for (i = 0; i < n; i++) finalNodes.push({ x: xs[i], y: ys[i] });
    return {
      fitness: fitness, distance: distance, headX: headX,
      maxHeight: maxHeight, time: stepsRun * dt, steps: stepsRun,
      finalNodes: finalNodes,
      frames: frames, creature: creature, failed: false
    };
  }
  function evolveCreatures(opts) {
    opts = opts || {};
    var steps = opts.steps || 330;
    var simDt = opts.dt || 1 / 30;
    var ga = createGA({
      seed: opts.seed,
      populationSize: opts.populationSize || 48,
      genomeType: 'real',
      length: CREATURE_GENE_BOUNDS.length,
      bounds: CREATURE_GENE_BOUNDS,
      fitness: function (genome) {
        return simulateCreature(genome, { steps: steps, dt: simDt }).fitness;
      },
      crossoverName: 'sbx', mutationName: 'gaussian',
      crossoverRate: 0.9,
      mutationRate: opts.mutationRate === undefined ? 0.14 : opts.mutationRate,
      eliteCount: 3, adaptiveMutation: !!opts.adaptiveMutation
    });
    ga.initialize();
    var initialBest = simulateCreature(ga.best().genome, { steps: steps, dt: simDt });
    var result = ga.run(opts.generations || 35, opts.onGen);
    var replay = simulateCreature(result.bestGenome,
      { steps: steps, dt: simDt, record: true, frameEvery: opts.frameEvery || 3 });
    return {
      bestGenome: result.bestGenome,
      bestCreature: decodeCreature(result.bestGenome),
      bestDistance: replay.distance,
      bestFitness: replay.fitness,
      initialBestDistance: initialBest.distance,
      improvement: replay.distance - initialBest.distance,
      replay: replay, frames: replay.frames,
      generations: result.generations, evaluations: result.evaluations,
      history: result.history.map(function (h) {
        return {
          generation: h.generation, bestFitness: h.best,
          meanFitness: h.mean, diversity: h.diversity
        };
      }),
      population: result.population
    };
  }

  /* ============================================================
   * 十四、神經演化：MLP 控制器基因組
   * 權重攤平為實數陣列：[W1 (hidden×input), b1, W2 (out×hidden), b2]
   * ============================================================ */

  function mlpWeightCount(architecture) {
    var total = 0;
    for (var i = 0; i < architecture.length - 1; i++) {
      total += architecture[i] * architecture[i + 1] + architecture[i + 1];
    }
    return total;
  }
  function randomMLPWeights(rng, architecture, scale) {
    var count = mlpWeightCount(architecture), weights = [];
    var s = scale === undefined ? 1 : scale;
    for (var i = 0; i < count; i++) weights.push(rng.gauss(0, s));
    return weights;
  }
  function mlpForward(weights, architecture, input, mask) {
    var activations = input, offset = 0;
    for (var layer = 0; layer < architecture.length - 1; layer++) {
      var inSize = architecture[layer], outSize = architecture[layer + 1];
      var next = [];
      for (var o = 0; o < outSize; o++) {
        var sumValue = 0;
        for (var i2 = 0; i2 < inSize; i2++) {
          var wIdx = offset + o * inSize + i2;
          if (!mask || mask[wIdx]) sumValue += weights[wIdx] * activations[i2];
        }
        var bIdx = offset + outSize * inSize + o;
        if (!mask || mask[bIdx]) sumValue += weights[bIdx];
        var isOutput = layer === architecture.length - 2;
        next.push(isOutput ? sumValue : Math.tanh(sumValue));
      }
      offset += outSize * inSize + outSize;
      activations = next;
    }
    return activations;
  }
  var mlpBufferCache = {};
  function mlpForwardFast(weights, architecture, input, mask) {
    // 評估熱路徑版：重用緩衝區，避免每步配置陣列（單執行緒安全）
    var key = architecture.join('x');
    var buffers = mlpBufferCache[key];
    if (!buffers) {
      buffers = architecture.map(function (size) { return new Float64Array(size); });
      mlpBufferCache[key] = buffers;
    }
    var i;
    for (i = 0; i < architecture[0]; i++) buffers[0][i] = input[i];
    var offset = 0;
    for (var layer = 0; layer < architecture.length - 1; layer++) {
      var inSize = architecture[layer], outSize = architecture[layer + 1];
      var src = buffers[layer], dst = buffers[layer + 1];
      var isOutput = layer === architecture.length - 2;
      for (var o = 0; o < outSize; o++) {
        var sumValue = 0;
        var base = offset + o * inSize;
        if (mask) {
          for (i = 0; i < inSize; i++) {
            if (mask[base + i]) sumValue += weights[base + i] * src[i];
          }
          var bIdx = offset + outSize * inSize + o;
          if (mask[bIdx]) sumValue += weights[bIdx];
        } else {
          for (i = 0; i < inSize; i++) sumValue += weights[base + i] * src[i];
          sumValue += weights[offset + outSize * inSize + o];
        }
        dst[o] = isOutput ? sumValue : fastTanh(sumValue);
      }
      offset += outSize * inSize + outSize;
    }
    return buffers[architecture.length - 1];
  }
  function decodeMLP(weights, architecture) {
    var layers = [], offset = 0;
    for (var layer = 0; layer < architecture.length - 1; layer++) {
      var inSize = architecture[layer], outSize = architecture[layer + 1];
      var matrix = [];
      for (var o = 0; o < outSize; o++) {
        matrix.push(weights.slice(offset + o * inSize, offset + (o + 1) * inSize));
      }
      offset += outSize * inSize;
      var bias = weights.slice(offset, offset + outSize);
      offset += outSize;
      layers.push({ weights: matrix, bias: bias });
    }
    return { architecture: architecture.slice(), layers: layers };
  }

  /* ---------- CartPole 環境（經典控制問題，示意物理） ---------- */

  function createCartPole(opts) {
    opts = opts || {};
    var env = {
      gravity: 9.8, cartMass: 1.0, poleMass: 0.1, poleHalfLength: 0.5,
      forceMagnitude: 10, dt: 0.02,
      xThreshold: 2.4, thetaThreshold: 12 * Math.PI / 180,
      maxSteps: opts.maxSteps || 500,
      state: [0, 0, 0, 0], steps: 0, done: false
    };
    env.reset = function (rng) {
      env.state = [rng.range(-0.05, 0.05), rng.range(-0.05, 0.05),
                   rng.range(-0.05, 0.05), rng.range(-0.05, 0.05)];
      env.steps = 0; env.done = false;
      return env.state.slice();
    };
    env.setState = function (state) {
      env.state = state.slice(); env.steps = 0; env.done = false;
      return env.state.slice();
    };
    env.step = function (action) {
      var x = env.state[0], xDot = env.state[1];
      var theta = env.state[2], thetaDot = env.state[3];
      var force = action ? env.forceMagnitude : -env.forceMagnitude;
      var cos = Math.cos(theta), sin = Math.sin(theta);
      var totalMass = env.cartMass + env.poleMass;
      var poleMassLength = env.poleMass * env.poleHalfLength;
      var temp = (force + poleMassLength * thetaDot * thetaDot * sin) / totalMass;
      var thetaAcc = (env.gravity * sin - cos * temp) /
        (env.poleHalfLength * (4 / 3 - env.poleMass * cos * cos / totalMass));
      var xAcc = temp - poleMassLength * thetaAcc * cos / totalMass;
      x += env.dt * xDot;
      xDot += env.dt * xAcc;
      theta += env.dt * thetaDot;
      thetaDot += env.dt * thetaAcc;
      env.state = [x, xDot, theta, thetaDot];
      env.steps++;
      env.done = Math.abs(x) > env.xThreshold ||
        Math.abs(theta) > env.thetaThreshold || env.steps >= env.maxSteps;
      return { state: env.state, reward: 1, done: env.done, steps: env.steps };
    };
    return env;
  }
  function evaluateCartPoleController(weights, architecture, opts) {
    opts = opts || {};
    var episodes = opts.episodes || 5;
    var maxSteps = opts.maxSteps || 500;
    var rng = makeRNG(opts.evalSeed === undefined ? 2024 : opts.evalSeed);
    var totalSteps = 0, totalPenalty = 0, episodeSteps = [];
    var state = [0, 0, 0, 0];
    for (var ep = 0; ep < episodes; ep++) {
      if (opts.fixedStarts) {
        var fixed = opts.fixedStarts[ep % opts.fixedStarts.length];
        state[0] = fixed[0]; state[1] = fixed[1];
        state[2] = fixed[2]; state[3] = fixed[3];
      } else {
        state[0] = rng.range(-0.05, 0.05); state[1] = rng.range(-0.05, 0.05);
        state[2] = rng.range(-0.05, 0.05); state[3] = rng.range(-0.05, 0.05);
      }
      var penalty = 0, steps = 0;
      while (steps < maxSteps) {
        var output = mlpForwardFast(weights, architecture, state, opts.mask);
        var action = architecture[architecture.length - 1] > 1
          ? (output[1] > output[0] ? 1 : 0) : (output[0] > 0 ? 1 : 0);
        // 與 createCartPole 相同動力學，內嵌以避免每步物件配置
        var x = state[0], xDot = state[1], theta = state[2], thetaDot = state[3];
        var force = action ? 10 : -10;
        var cos = Math.cos(theta), sin = Math.sin(theta);
        var temp = (force + 0.05 * thetaDot * thetaDot * sin) / 1.1;
        var thetaAcc = (9.8 * sin - cos * temp) /
          (0.5 * (4 / 3 - 0.1 * cos * cos / 1.1));
        var xAcc = temp - 0.05 * thetaAcc * cos / 1.1;
        state[0] = x + 0.02 * xDot;
        state[1] = xDot + 0.02 * xAcc;
        state[2] = theta + 0.02 * thetaDot;
        state[3] = thetaDot + 0.02 * thetaAcc;
        steps++;
        penalty += Math.abs(state[2]) * 0.6 + Math.abs(state[0]) * 0.08;
        if (opts.record && ep === 0) {
          (opts.frames = opts.frames || []).push({
            x: roundTo(state[0], 4), theta: roundTo(state[2], 4), action: action
          });
        }
        if (Math.abs(state[0]) > 2.4 || Math.abs(state[2]) > 0.20943951) break;
      }
      episodeSteps.push(steps);
      totalSteps += steps;
      totalPenalty += penalty / Math.max(1, steps);
    }
    var averageSteps = totalSteps / episodes;
    return {
      fitness: averageSteps - totalPenalty / episodes * 4,
      averageSteps: averageSteps, episodeSteps: episodeSteps,
      solved: averageSteps >= maxSteps * 0.95
    };
  }

  /* ---------- 目標導航環境 ---------- */

  function createTargetNav(opts) {
    opts = opts || {};
    var env = {
      dt: 0.1, maxSteps: opts.maxSteps || 220, arena: opts.arena || 20,
      pos: { x: 0, y: 0 }, vel: { x: 0, y: 0 }, heading: 0,
      target: { x: 8, y: 6 }, steps: 0, done: false, reached: false,
      minDistance: Infinity, pathLength: 0
    };
    env.reset = function (rng) {
      env.pos = { x: rng.range(-8, -4), y: rng.range(-8, 8) };
      env.target = { x: rng.range(4, 9), y: rng.range(-8, 8) };
      env.vel = { x: 0, y: 0 };
      env.heading = rng.range(-Math.PI, Math.PI);
      env.steps = 0; env.done = false; env.reached = false;
      env.minDistance = env.distanceToTarget();
      env.pathLength = 0;
      return env.observe();
    };
    env.distanceToTarget = function () {
      return Math.hypot(env.target.x - env.pos.x, env.target.y - env.pos.y);
    };
    env.observe = function () {
      var dx = env.target.x - env.pos.x, dy = env.target.y - env.pos.y;
      var dist = Math.hypot(dx, dy);
      var targetAngle = Math.atan2(dy, dx);
      var angleDiff = targetAngle - env.heading;
      while (angleDiff > Math.PI) angleDiff -= Math.PI * 2;
      while (angleDiff < -Math.PI) angleDiff += Math.PI * 2;
      return [
        clamp(dx / env.arena, -1, 1), clamp(dy / env.arena, -1, 1),
        clamp(dist / env.arena, 0, 1),
        Math.sin(angleDiff), Math.cos(angleDiff),
        clamp(env.vel.x / 6, -1, 1), clamp(env.vel.y / 6, -1, 1)
      ];
    };
    env.step = function (thrust, turn) {
      thrust = clamp(thrust, -1, 1);
      turn = clamp(turn, -1, 1);
      env.heading += turn * 2.6 * env.dt;
      var accel = thrust * 7;
      env.vel.x += Math.cos(env.heading) * accel * env.dt;
      env.vel.y += Math.sin(env.heading) * accel * env.dt;
      env.vel.x *= 0.94; env.vel.y *= 0.94;
      var speed = Math.hypot(env.vel.x, env.vel.y);
      if (speed > 7) { env.vel.x *= 7 / speed; env.vel.y *= 7 / speed; }
      env.pos.x = clamp(env.pos.x + env.vel.x * env.dt, -env.arena / 2, env.arena / 2);
      env.pos.y = clamp(env.pos.y + env.vel.y * env.dt, -env.arena / 2, env.arena / 2);
      env.pathLength += Math.hypot(env.vel.x, env.vel.y) * env.dt;
      env.steps++;
      var dist = env.distanceToTarget();
      if (dist < env.minDistance) env.minDistance = dist;
      env.reached = dist < 0.7;
      env.done = env.reached || env.steps >= env.maxSteps;
      return { observation: env.observe(), done: env.done, distance: dist };
    };
    return env;
  }
  function evaluateTargetNavController(weights, architecture, opts) {
    opts = opts || {};
    var episodes = opts.episodes || 6;
    var maxSteps = opts.maxSteps || 220;
    var arena = opts.arena || 20;
    var rng = makeRNG(opts.evalSeed === undefined ? 777 : opts.evalSeed);
    var totalFitness = 0, reachedCount = 0, distances = [];
    var obs = [0, 0, 0, 0, 0, 0, 0];
    for (var ep = 0; ep < episodes; ep++) {
      // 與 createTargetNav 相同動力學，內嵌以避免每步物件配置
      var px = rng.range(-8, -4), py = rng.range(-8, 8);
      var tx = rng.range(4, 9), ty = rng.range(-8, 8);
      var vx = 0, vy = 0, heading = rng.range(-Math.PI, Math.PI);
      var headCos = Math.cos(heading), headSin = Math.sin(heading);
      var minDistance = Math.sqrt((tx - px) * (tx - px) + (ty - py) * (ty - py));
      var pathLength = 0, steps = 0, reached = false;
      if (opts.record && ep === 0) {
        opts.frames = [{ x: px, y: py, heading: heading,
                         target: { x: tx, y: ty } }];
      }
      while (steps < maxSteps) {
        var dx = tx - px, dy = ty - py;
        var dist = Math.sqrt(dx * dx + dy * dy) || 1e-9;
        // 以單位向量內積/外積求角度差的 sin/cos，免 atan2
        var dirX = dx / dist, dirY = dy / dist;
        obs[0] = clamp(dx / arena, -1, 1);
        obs[1] = clamp(dy / arena, -1, 1);
        obs[2] = clamp(dist / arena, 0, 1);
        obs[3] = dirY * headCos - dirX * headSin;
        obs[4] = dirX * headCos + dirY * headSin;
        obs[5] = clamp(vx / 6, -1, 1);
        obs[6] = clamp(vy / 6, -1, 1);
        var output = mlpForwardFast(weights, architecture, obs, opts.mask);
        var thrust = clamp(fastTanh(output[0]), -1, 1);
        var turn = clamp(fastTanh(output[1] || 0), -1, 1);
        heading += turn * 2.6 * 0.1;
        headCos = fastSin(heading + Math.PI / 2);
        headSin = fastSin(heading);
        vx += headCos * thrust * 7 * 0.1;
        vy += headSin * thrust * 7 * 0.1;
        vx *= 0.94; vy *= 0.94;
        var speed = Math.sqrt(vx * vx + vy * vy);
        if (speed > 7) { vx *= 7 / speed; vy *= 7 / speed; speed = 7; }
        px = clamp(px + vx * 0.1, -arena / 2, arena / 2);
        py = clamp(py + vy * 0.1, -arena / 2, arena / 2);
        pathLength += speed * 0.1;
        steps++;
        dist = Math.sqrt((tx - px) * (tx - px) + (ty - py) * (ty - py));
        if (dist < minDistance) minDistance = dist;
        if (opts.record && ep === 0) {
          opts.frames.push({ x: roundTo(px, 3), y: roundTo(py, 3),
                             heading: roundTo(heading, 3) });
        }
        if (dist < 0.7) { reached = true; break; }
      }
      var finalDist = Math.sqrt((tx - px) * (tx - px) + (ty - py) * (ty - py));
      distances.push(finalDist);
      if (reached) reachedCount++;
      totalFitness += -minDistance * 2 - finalDist +
        (reached ? 25 - steps * 0.04 : 0) - pathLength * 0.015;
    }
    return {
      fitness: totalFitness / episodes,
      reachedRatio: reachedCount / episodes,
      averageFinalDistance: mean(distances),
      episodeDistances: distances
    };
  }

  function neuroMutation(sigma) {
    return function (genome, rng, rate) {
      var p = rate === undefined ? 0.25 : rate;
      var out = genome.slice();
      forEachMutatedIndex(genome.length, p, rng, function (i) {
        out[i] = clamp(out[i] + rng.gauss(0, sigma || 0.35), -6, 6);
      });
      // 偶爾重置單一權重，幫助跳出局部最佳
      if (rng() < 0.3 && out.length) {
        out[rng.int(0, out.length)] = rng.gauss(0, 1);
      }
      return out;
    };
  }
  function evolveCartPole(opts) {
    opts = opts || {};
    var architecture = opts.architecture || [4, 8, 1];
    var weightCount = mlpWeightCount(architecture);
    var evalOpts = { episodes: opts.episodes || 5, evalSeed: opts.evalSeed,
                     maxSteps: opts.maxSteps || 500 };
    var rng = makeRNG(opts.seed);
    var ga = createGA({
      seed: opts.seed,
      populationSize: opts.populationSize || 60,
      genomeType: 'custom',
      initGenome: function (r) { return randomMLPWeights(r, architecture, 0.9); },
      crossover: function (a, b, r) { return crossoverUniform(a, b, r, 0.5); },
      mutation: neuroMutation(opts.sigma || 0.35),
      fitness: function (weights) {
        return evaluateCartPoleController(weights, architecture, evalOpts).fitness;
      },
      crossoverRate: 0.75,
      mutationRate: opts.mutationRate === undefined ? 0.25 : opts.mutationRate,
      eliteCount: 3, tournamentSize: 3,
      // 已解出（接近滿步數）即提前停止，避免無謂評估
      targetFitness: opts.targetFitness === undefined
        ? evalOpts.maxSteps - 5 : opts.targetFitness
    });
    void rng; void weightCount;
    ga.initialize();
    var initial = evaluateCartPoleController(ga.best().genome, architecture, evalOpts);
    var result = ga.run(opts.generations || 60, opts.onGen);
    var recordOpts = { episodes: 1, evalSeed: evalOpts.evalSeed,
                       maxSteps: evalOpts.maxSteps, record: true, frames: [] };
    var bestEval = evaluateCartPoleController(result.bestGenome, architecture, evalOpts);
    evaluateCartPoleController(result.bestGenome, architecture, recordOpts);
    return {
      architecture: architecture, bestWeights: result.bestGenome,
      bestNetwork: decodeMLP(result.bestGenome, architecture),
      bestFitness: bestEval.fitness, averageSteps: bestEval.averageSteps,
      episodeSteps: bestEval.episodeSteps, solved: bestEval.solved,
      initialFitness: initial.fitness, initialAverageSteps: initial.averageSteps,
      improvement: bestEval.fitness - initial.fitness,
      replayFrames: recordOpts.frames,
      generations: result.generations, evaluations: result.evaluations,
      history: result.history.map(function (h) {
        return { generation: h.generation, bestFitness: h.best, meanFitness: h.mean };
      })
    };
  }
  function evolveTargetNav(opts) {
    opts = opts || {};
    var architecture = opts.architecture || [7, 10, 2];
    var evalOpts = { episodes: opts.episodes || 4, evalSeed: opts.evalSeed,
                     maxSteps: opts.maxSteps || 200 };
    var ga = createGA({
      seed: opts.seed,
      populationSize: opts.populationSize || 60,
      genomeType: 'custom',
      initGenome: function (r) { return randomMLPWeights(r, architecture, 0.9); },
      crossover: function (a, b, r) { return crossoverUniform(a, b, r, 0.5); },
      mutation: neuroMutation(opts.sigma || 0.35),
      fitness: function (weights) {
        return evaluateTargetNavController(weights, architecture, evalOpts).fitness;
      },
      crossoverRate: 0.75,
      mutationRate: opts.mutationRate === undefined ? 0.25 : opts.mutationRate,
      eliteCount: 3, tournamentSize: 3
    });
    ga.initialize();
    var initial = evaluateTargetNavController(ga.best().genome, architecture, evalOpts);
    var result = ga.run(opts.generations || 60, opts.onGen);
    var recordOpts = { episodes: 1, evalSeed: evalOpts.evalSeed,
                       maxSteps: evalOpts.maxSteps, record: true, frames: [] };
    var bestEval = evaluateTargetNavController(result.bestGenome, architecture, evalOpts);
    evaluateTargetNavController(result.bestGenome, architecture, recordOpts);
    return {
      architecture: architecture, bestWeights: result.bestGenome,
      bestNetwork: decodeMLP(result.bestGenome, architecture),
      bestFitness: bestEval.fitness, reachedRatio: bestEval.reachedRatio,
      averageFinalDistance: bestEval.averageFinalDistance,
      initialFitness: initial.fitness,
      improvement: bestEval.fitness - initial.fitness,
      replayFrames: recordOpts.frames,
      generations: result.generations, evaluations: result.evaluations,
      history: result.history.map(function (h) {
        return { generation: h.generation, bestFitness: h.best, meanFitness: h.mean };
      })
    };
  }

  /* ---------- NEAT-lite：連接遮罩拓撲 + 物種化 ---------- */

  function neatGenome(rng, architecture, connectionProb) {
    var count = mlpWeightCount(architecture);
    var mask = [];
    for (var i = 0; i < count; i++) {
      mask.push(rng() < (connectionProb === undefined ? 0.65 : connectionProb));
    }
    if (!mask.some(Boolean)) mask[rng.int(0, count)] = true;
    return { weights: randomMLPWeights(rng, architecture, 0.9), mask: mask,
             architecture: architecture.slice() };
  }
  function cloneNeatGenome(g) {
    return { weights: g.weights.slice(), mask: g.mask.slice(),
             architecture: g.architecture.slice() };
  }
  function neatCompatibility(a, b, coeffs) {
    coeffs = coeffs || {};
    var cDisjoint = coeffs.disjoint === undefined ? 1.0 : coeffs.disjoint;
    var cWeight = coeffs.weight === undefined ? 0.5 : coeffs.weight;
    var disjoint = 0, matching = 0, weightDiff = 0, n = a.weights.length;
    for (var i = 0; i < n; i++) {
      if (a.mask[i] && b.mask[i]) {
        matching++;
        weightDiff += Math.abs(a.weights[i] - b.weights[i]);
      } else if (a.mask[i] !== b.mask[i]) {
        disjoint++;
      }
    }
    var meanWeightDiff = matching ? weightDiff / matching : 1;
    return cDisjoint * disjoint / Math.max(1, n) + cWeight * meanWeightDiff;
  }
  function speciate(genomes, threshold, coeffs) {
    var species = [];
    genomes.forEach(function (genome, idx) {
      var placed = false;
      for (var s = 0; s < species.length; s++) {
        if (neatCompatibility(genome, species[s].representative, coeffs) < threshold) {
          species[s].memberIndices.push(idx);
          placed = true;
          break;
        }
      }
      if (!placed) {
        species.push({ representative: genome, memberIndices: [idx] });
      }
    });
    return species;
  }
  function neatCrossover(a, b, rng) {
    var child = cloneNeatGenome(a);
    for (var i = 0; i < child.weights.length; i++) {
      if (a.mask[i] && b.mask[i]) {
        child.weights[i] = rng() < 0.5 ? a.weights[i] : b.weights[i];
        child.mask[i] = true;
      } else if (b.mask[i] && rng() < 0.35) {
        child.weights[i] = b.weights[i];
        child.mask[i] = true;
      } else if (!a.mask[i] && !b.mask[i]) {
        child.mask[i] = false;
      }
    }
    return child;
  }
  function neatMutate(genome, rng, opts) {
    opts = opts || {};
    var child = cloneNeatGenome(genome);
    var weightRate = opts.weightRate === undefined ? 0.3 : opts.weightRate;
    var toggleRate = opts.toggleRate === undefined ? 0.04 : opts.toggleRate;
    for (var i = 0; i < child.weights.length; i++) {
      if (child.mask[i] && rng() < weightRate) {
        child.weights[i] = clamp(child.weights[i] + rng.gauss(0, opts.sigma || 0.35), -6, 6);
      }
      if (rng() < toggleRate / Math.max(1, child.weights.length) * 8) {
        child.mask[i] = !child.mask[i];
        if (child.mask[i] && Math.abs(child.weights[i]) < 0.01) {
          child.weights[i] = rng.gauss(0, 0.8);
        }
      }
    }
    if (!child.mask.some(Boolean)) {
      child.mask[rng.int(0, child.mask.length)] = true;
    }
    return child;
  }
  function evolveNEATLite(opts) {
    opts = opts || {};
    var task = opts.task || 'cartpole';
    var architecture = opts.architecture ||
      (task === 'cartpole' ? [4, 8, 1] : [7, 12, 2]);
    var popSize = opts.populationSize || 60;
    var generations = opts.generations || 50;
    var threshold = opts.compatibilityThreshold || 0.55;
    var rng = makeRNG(opts.seed);
    function evaluateGenome(g) {
      if (task === 'cartpole') {
        return evaluateCartPoleController(g.weights, architecture,
          { episodes: opts.episodes || 4, mask: g.mask }).fitness;
      }
      return evaluateTargetNavController(g.weights, architecture,
        { episodes: opts.episodes || 5, mask: g.mask }).fitness;
    }
    var population = [];
    var i;
    for (i = 0; i < popSize; i++) population.push(neatGenome(rng, architecture));
    var fitnesses = population.map(evaluateGenome);
    var evaluations = popSize;
    var history = [];
    var bestIdx = argMax(fitnesses);
    var initialBest = fitnesses[bestIdx];
    var bestGenome = cloneNeatGenome(population[bestIdx]);
    var bestFitness = initialBest;
    for (var gen = 0; gen <= generations; gen++) {
      var species = speciate(population, threshold);
      history.push({
        generation: gen, bestFitness: Math.max.apply(null, fitnesses),
        meanFitness: mean(fitnesses), speciesCount: species.length,
        speciesSizes: species.map(function (s) { return s.memberIndices.length; })
      });
      if (gen === generations) break;
      if (task === 'cartpole' && bestFitness >= 495) break;
      // 適應度分享：同物種個體互相稀釋，避免單一物種壟斷
      var adjusted = fitnesses.slice();
      species.forEach(function (sp) {
        sp.memberIndices.forEach(function (idx) {
          adjusted[idx] = fitnesses[idx] / sp.memberIndices.length;
        });
      });
      var minAdjusted = Math.min.apply(null, adjusted);
      var shifted = adjusted.map(function (f) { return f - minAdjusted + 1e-6; });
      var nextPop = [cloneNeatGenome(bestGenome)]; // 菁英保留
      while (nextPop.length < popSize) {
        var p1Idx = rng.weightedIndex(shifted);
        var p2Idx = rng.weightedIndex(shifted);
        var child;
        if (rng() < 0.75) {
          var fitter = fitnesses[p1Idx] >= fitnesses[p2Idx]
            ? population[p1Idx] : population[p2Idx];
          var other = fitter === population[p1Idx]
            ? population[p2Idx] : population[p1Idx];
          child = neatCrossover(fitter, other, rng);
        } else {
          child = cloneNeatGenome(population[p1Idx]);
        }
        nextPop.push(neatMutate(child, rng, opts));
      }
      population = nextPop;
      fitnesses = population.map(evaluateGenome);
      evaluations += popSize;
      bestIdx = argMax(fitnesses);
      if (fitnesses[bestIdx] > bestFitness) {
        bestFitness = fitnesses[bestIdx];
        bestGenome = cloneNeatGenome(population[bestIdx]);
      }
    }
    var finalSpecies = speciate(population, threshold);
    return {
      task: task, architecture: architecture,
      bestGenome: bestGenome, bestFitness: bestFitness,
      initialBestFitness: initialBest,
      improvement: bestFitness - initialBest,
      activeConnections: bestGenome.mask.filter(Boolean).length,
      totalConnections: bestGenome.mask.length,
      speciesCount: finalSpecies.length,
      speciesSizes: finalSpecies.map(function (s) { return s.memberIndices.length; }),
      generations: generations, evaluations: evaluations, history: history
    };
  }

  /* ============================================================
   * 十五、遺傳規劃（GP-lite）：表達式樹與符號迴歸
   * 節點：{op:'add'|'sub'|'mul'|'div'|'sin'|'cos'|'neg'|'var'|'const',
   *        value（常數）, varIndex（變數）, children:[]}
   * ============================================================ */

  var GP_BINARY_OPS = ['add', 'sub', 'mul', 'div'];
  var GP_UNARY_OPS = ['sin', 'cos', 'neg'];
  var GP_OP_SYMBOLS = { add: '+', sub: '-', mul: '*', div: '/' };

  function gpConst(value) { return { op: 'const', value: value, children: [] }; }
  function gpVar(index) { return { op: 'var', varIndex: index || 0, children: [] }; }
  function gpNode(op, children) { return { op: op, children: children }; }
  function randomGPTerminal(rng, varCount) {
    if (rng() < 0.65) return gpVar(rng.int(0, varCount || 1));
    return gpConst(roundTo(rng.range(-3, 3), 3));
  }
  function randomGPTree(rng, maxDepth, opts) {
    opts = opts || {};
    var method = opts.method || 'grow';
    var varCount = opts.varCount || 1;
    function build(depth) {
      var mustBeTerminal = depth >= maxDepth;
      var chooseTerminal = method === 'full'
        ? mustBeTerminal
        : (mustBeTerminal || (depth > 0 && rng() < 0.25));
      if (chooseTerminal) return randomGPTerminal(rng, varCount);
      if (rng() < 0.72) {
        var op = rng.choice(GP_BINARY_OPS);
        return gpNode(op, [build(depth + 1), build(depth + 1)]);
      }
      return gpNode(rng.choice(GP_UNARY_OPS), [build(depth + 1)]);
    }
    return build(0);
  }
  function cloneGPTree(node) {
    var copy = { op: node.op, children: node.children.map(cloneGPTree) };
    if (node.op === 'const') copy.value = node.value;
    if (node.op === 'var') copy.varIndex = node.varIndex;
    return copy;
  }
  function gpTreeSize(node) {
    var size = 1;
    node.children.forEach(function (child) { size += gpTreeSize(child); });
    return size;
  }
  function gpTreeDepth(node) {
    if (!node.children.length) return 0;
    return 1 + Math.max.apply(null, node.children.map(gpTreeDepth));
  }
  function evaluateGPTree(node, vars) {
    switch (node.op) {
      case 'const': return node.value;
      case 'var': return vars[node.varIndex || 0] || 0;
      case 'add': return evaluateGPTree(node.children[0], vars) +
        evaluateGPTree(node.children[1], vars);
      case 'sub': return evaluateGPTree(node.children[0], vars) -
        evaluateGPTree(node.children[1], vars);
      case 'mul': return evaluateGPTree(node.children[0], vars) *
        evaluateGPTree(node.children[1], vars);
      case 'div': {
        var denom = evaluateGPTree(node.children[1], vars);
        // 受保護除法：分母近零時回傳分子，避免爆炸
        if (Math.abs(denom) < 1e-9) return evaluateGPTree(node.children[0], vars);
        return evaluateGPTree(node.children[0], vars) / denom;
      }
      case 'sin': return Math.sin(evaluateGPTree(node.children[0], vars));
      case 'cos': return Math.cos(evaluateGPTree(node.children[0], vars));
      case 'neg': return -evaluateGPTree(node.children[0], vars);
      default: return 0;
    }
  }
  function gpTreeToString(node, varNames) {
    varNames = varNames || ['x', 'y', 'z'];
    switch (node.op) {
      case 'const': return String(roundTo(node.value, 4));
      case 'var': return varNames[node.varIndex || 0] || ('x' + node.varIndex);
      case 'sin': case 'cos':
        return node.op + '(' + gpTreeToString(node.children[0], varNames) + ')';
      case 'neg': return '(-' + gpTreeToString(node.children[0], varNames) + ')';
      default:
        return '(' + gpTreeToString(node.children[0], varNames) + ' ' +
          GP_OP_SYMBOLS[node.op] + ' ' +
          gpTreeToString(node.children[1], varNames) + ')';
    }
  }
  function simplifyGPTree(node) {
    // 常數摺疊 + 基本恆等式，幫助人類閱讀演化結果
    var children = node.children.map(simplifyGPTree);
    var current = { op: node.op, children: children };
    if (node.op === 'const') current.value = node.value;
    if (node.op === 'var') current.varIndex = node.varIndex;
    if (children.length && children.every(function (c) { return c.op === 'const'; })) {
      var value = evaluateGPTree(current, [0, 0, 0]);
      if (isFinite(value)) return gpConst(roundTo(value, 6));
    }
    if (current.op === 'add') {
      if (children[0].op === 'const' && children[0].value === 0) return children[1];
      if (children[1].op === 'const' && children[1].value === 0) return children[0];
    }
    if (current.op === 'sub' && children[1].op === 'const' && children[1].value === 0) {
      return children[0];
    }
    if (current.op === 'mul') {
      if (children.some(function (c) { return c.op === 'const' && c.value === 0; })) {
        return gpConst(0);
      }
      if (children[0].op === 'const' && children[0].value === 1) return children[1];
      if (children[1].op === 'const' && children[1].value === 1) return children[0];
    }
    if (current.op === 'div' && children[1].op === 'const' && children[1].value === 1) {
      return children[0];
    }
    if (current.op === 'neg' && children[0].op === 'neg') return children[0].children[0];
    return current;
  }
  function gpCollectPaths(node, path, out) {
    path = path || []; out = out || [];
    out.push(path);
    node.children.forEach(function (child, i) {
      gpCollectPaths(child, path.concat(i), out);
    });
    return out;
  }
  function gpGetSubtree(node, path) {
    var current = node;
    for (var i = 0; i < path.length; i++) current = current.children[path[i]];
    return current;
  }
  function gpReplaceSubtree(node, path, replacement) {
    if (!path.length) return cloneGPTree(replacement);
    var copy = cloneGPTree(node);
    var parent = copy;
    for (var i = 0; i < path.length - 1; i++) parent = parent.children[path[i]];
    parent.children[path[path.length - 1]] = cloneGPTree(replacement);
    return copy;
  }
  function gpCrossover(a, b, rng, maxDepth) {
    var pathsA = gpCollectPaths(a), pathsB = gpCollectPaths(b);
    // 偏好選內部節點（90%），避免只交換葉子
    function pickPath(paths, tree) {
      for (var tries = 0; tries < 8; tries++) {
        var path = rng.choice(paths);
        var isLeaf = gpGetSubtree(tree, path).children.length === 0;
        if (!isLeaf || rng() < 0.1) return path;
      }
      return rng.choice(paths);
    }
    var pathA = pickPath(pathsA, a), pathB = pickPath(pathsB, b);
    var child1 = gpReplaceSubtree(a, pathA, gpGetSubtree(b, pathB));
    var child2 = gpReplaceSubtree(b, pathB, gpGetSubtree(a, pathA));
    var limit = maxDepth || 9;
    if (gpTreeDepth(child1) > limit) child1 = cloneGPTree(a);
    if (gpTreeDepth(child2) > limit) child2 = cloneGPTree(b);
    return [child1, child2];
  }
  function gpMutate(tree, rng, opts) {
    opts = opts || {};
    var roll = rng();
    var paths = gpCollectPaths(tree);
    var path = rng.choice(paths);
    if (roll < 0.55) {
      // 子樹突變：以隨機新子樹取代
      var fresh = randomGPTree(rng, rng.intInclusive(1, 3),
        { varCount: opts.varCount || 1 });
      return gpReplaceSubtree(tree, path, fresh);
    }
    if (roll < 0.8) {
      // 點突變：更換運算子或擾動常數
      var copy = cloneGPTree(tree);
      var target = gpGetSubtree(copy, path);
      if (target.op === 'const') {
        target.value = roundTo(target.value + rng.gauss(0, 0.6), 4);
      } else if (target.op === 'var') {
        target.varIndex = rng.int(0, opts.varCount || 1);
      } else if (GP_BINARY_OPS.indexOf(target.op) >= 0) {
        target.op = rng.choice(GP_BINARY_OPS);
      } else {
        target.op = rng.choice(GP_UNARY_OPS);
      }
      return copy;
    }
    if (roll < 0.92) {
      // 收縮突變：以子節點取代節點，對抗程式膨脹
      var subtree = gpGetSubtree(tree, path);
      if (subtree.children.length) {
        return gpReplaceSubtree(tree, path, rng.choice(subtree.children));
      }
      return cloneGPTree(tree);
    }
    // 提升突變：整棵樹換成自己的子樹
    var hoisted = gpGetSubtree(tree, path);
    return hoisted.children.length ? cloneGPTree(hoisted) : cloneGPTree(tree);
  }
  function gpMSE(tree, dataset) {
    var squaredError = 0;
    for (var i = 0; i < dataset.length; i++) {
      var predicted = evaluateGPTree(tree, dataset[i].xs);
      if (!isFinite(predicted)) predicted = 1e9;
      predicted = clamp(predicted, -1e9, 1e9);
      var diff = predicted - dataset[i].y;
      squaredError += diff * diff;
    }
    return squaredError / dataset.length;
  }
  function gpDatasetStats(dataset) {
    var ys = dataset.map(function (p) { return p.y; });
    return { count: dataset.length, yMean: mean(ys), yVariance: variance(ys),
             yMin: Math.min.apply(null, ys), yMax: Math.max.apply(null, ys) };
  }
  function gpEvaluateOnDataset(tree, dataset) {
    var squaredError = 0, absoluteError = 0;
    var predictions = dataset.map(function (point) {
      var predicted = evaluateGPTree(tree, point.xs);
      if (!isFinite(predicted)) predicted = 1e9;
      predicted = clamp(predicted, -1e9, 1e9);
      squaredError += (predicted - point.y) * (predicted - point.y);
      absoluteError += Math.abs(predicted - point.y);
      return predicted;
    });
    var mse = squaredError / dataset.length;
    var stats = gpDatasetStats(dataset);
    var r2 = stats.yVariance > 0 ? 1 - mse / stats.yVariance : 0;
    return { mse: mse, rmse: Math.sqrt(mse), mae: absoluteError / dataset.length,
             r2: r2, predictions: predictions };
  }

  var SYMBOLIC_TARGETS = {
    quadratic: {
      nameZh: '二次函數 x² + x + 1', expression: 'x^2 + x + 1',
      fn: function (x) { return x * x + x + 1; }, range: [-3, 3]
    },
    cubic: {
      nameZh: '三次函數 x³ - 2x', expression: 'x^3 - 2x',
      fn: function (x) { return x * x * x - 2 * x; }, range: [-2, 2]
    },
    sine: {
      nameZh: '正弦 sin(x) + x/2', expression: 'sin(x) + x/2',
      fn: function (x) { return Math.sin(x) + x / 2; }, range: [-3.14, 3.14]
    },
    quartic: {
      nameZh: '四次多項式 x⁴ - x³ + x² - x', expression: 'x^4 - x^3 + x^2 - x',
      fn: function (x) { return Math.pow(x, 4) - Math.pow(x, 3) + x * x - x; },
      range: [-1.5, 1.5]
    },
    rational: {
      nameZh: '有理函數 (x+1)/(x²+2)', expression: '(x+1)/(x^2+2)',
      fn: function (x) { return (x + 1) / (x * x + 2); }, range: [-3, 3]
    },
    cosMix: {
      nameZh: '餘弦混合 cos(x) + sin(2x)/2', expression: 'cos(x) + sin(2x)/2',
      fn: function (x) { return Math.cos(x) + Math.sin(2 * x) / 2; },
      range: [-3.14, 3.14]
    }
  };
  function makeSymbolicDataset(targetName, opts) {
    opts = opts || {};
    var target = SYMBOLIC_TARGETS[targetName] || SYMBOLIC_TARGETS.quadratic;
    var rng = makeRNG(opts.seed === undefined ? 99 : opts.seed);
    var count = opts.points || 41;
    var range = opts.range || target.range;
    var noise = opts.noise || 0;
    var dataset = [];
    for (var i = 0; i < count; i++) {
      var x = count === 1 ? range[0] : lerp(range[0], range[1], i / (count - 1));
      dataset.push({ xs: [x], x: x, y: target.fn(x) + (noise ? rng.gauss(0, noise) : 0) });
    }
    return dataset;
  }
  function symbolicRegression(opts) {
    opts = opts || {};
    var targetName = opts.target || 'quadratic';
    var dataset = opts.dataset || makeSymbolicDataset(targetName, opts);
    var varCount = opts.varCount ||
      (dataset[0] && dataset[0].xs ? dataset[0].xs.length : 1);
    var popSize = opts.populationSize || 220;
    var generations = opts.generations || 80;
    var parsimony = opts.parsimony === undefined ? 0.0015 : opts.parsimony;
    var maxDepth = opts.maxDepth || 8;
    var rng = makeRNG(opts.seed);
    var datasetStats = gpDatasetStats(dataset);
    function fitnessOf(tree) {
      var mse = gpMSE(tree, dataset);
      var size = gpTreeSize(tree);
      return {
        fitness: -mse - parsimony * size,
        mse: mse,
        r2: datasetStats.yVariance > 0 ? 1 - mse / datasetStats.yVariance : 0,
        size: size
      };
    }
    // Ramped half-and-half 初始化：深度 2..5、grow/full 各半
    var population = [], i;
    for (i = 0; i < popSize; i++) {
      var depth = 2 + (i % 4);
      population.push(randomGPTree(rng, depth, {
        method: i % 2 ? 'full' : 'grow', varCount: varCount
      }));
    }
    var scored = population.map(fitnessOf);
    var evaluations = popSize;
    var history = [];
    var bestIdx = argMax(scored.map(function (s) { return s.fitness; }));
    var bestTree = cloneGPTree(population[bestIdx]);
    var bestScore = scored[bestIdx];
    var initialBestMSE = bestScore.mse;
    for (var gen = 0; gen <= generations; gen++) {
      var fitnesses = scored.map(function (s) { return s.fitness; });
      history.push({
        generation: gen,
        bestMSE: Math.min.apply(null, scored.map(function (s) { return s.mse; })),
        bestR2: Math.max.apply(null, scored.map(function (s) { return s.r2; })),
        meanSize: mean(scored.map(function (s) { return s.size; })),
        bestSize: bestScore.size
      });
      if (opts.onGen) opts.onGen(history[history.length - 1]);
      if (gen === generations || bestScore.mse < 1e-10) break;
      var order = fitnesses.map(function (f, idx) { return idx; })
        .sort(function (a, b) { return fitnesses[b] - fitnesses[a]; });
      var nextPop = order.slice(0, opts.eliteCount || 2).map(function (idx) {
        return cloneGPTree(population[idx]);
      });
      while (nextPop.length < popSize) {
        var roll = rng();
        if (roll < 0.82) {
          var p1 = population[selectTournament(fitnesses, rng, 4)];
          var p2 = population[selectTournament(fitnesses, rng, 4)];
          var children = gpCrossover(p1, p2, rng, maxDepth);
          nextPop.push(children[0]);
          if (nextPop.length < popSize) nextPop.push(children[1]);
        } else if (roll < 0.97) {
          var parent = population[selectTournament(fitnesses, rng, 4)];
          var mutated = gpMutate(parent, rng, { varCount: varCount });
          nextPop.push(gpTreeDepth(mutated) > maxDepth
            ? cloneGPTree(parent) : mutated);
        } else {
          nextPop.push(cloneGPTree(
            population[selectTournament(fitnesses, rng, 4)]));
        }
      }
      population = nextPop;
      scored = population.map(fitnessOf);
      evaluations += popSize;
      bestIdx = argMax(scored.map(function (s) { return s.fitness; }));
      if (scored[bestIdx].fitness > bestScore.fitness) {
        bestScore = scored[bestIdx];
        bestTree = cloneGPTree(population[bestIdx]);
      }
    }
    var simplified = simplifyGPTree(bestTree);
    var finalEval = gpEvaluateOnDataset(bestTree, dataset);
    var target = SYMBOLIC_TARGETS[targetName];
    return {
      target: targetName,
      targetNameZh: target ? target.nameZh : '自訂資料',
      targetExpression: target ? target.expression : null,
      bestTree: bestTree,
      expression: gpTreeToString(bestTree),
      simplifiedExpression: gpTreeToString(simplified),
      simplifiedTree: simplified,
      mse: finalEval.mse, rmse: finalEval.rmse, mae: finalEval.mae,
      r2: finalEval.r2, size: gpTreeSize(bestTree),
      depth: gpTreeDepth(bestTree),
      initialBestMSE: initialBestMSE,
      dataset: dataset,
      predictions: dataset.map(function (point, idx) {
        return { x: point.xs[0], actual: point.y,
                 predicted: finalEval.predictions[idx] };
      }),
      generations: history.length - 1, evaluations: evaluations,
      history: history
    };
  }

  /* ============================================================
   * 十六、島嶼模型（多子族群 + 遷移）
   * ============================================================ */

  function createIslandModel(config) {
    config = config || {};
    if (typeof config.gaFactory !== 'function') {
      throw new Error('createIslandModel 需要 gaFactory(islandIndex, seed)');
    }
    var islandCount = Math.max(2, config.islandCount || 4);
    var migrationInterval = Math.max(1, config.migrationInterval || 10);
    var migrationSize = Math.max(1, config.migrationSize || 2);
    var topology = config.topology || 'ring';
    var baseSeed = config.seed === undefined ? 1 : config.seed;
    var islands = [];
    for (var i = 0; i < islandCount; i++) {
      var ga = config.gaFactory(i, baseSeed + i * 100003);
      ga.initialize();
      islands.push(ga);
    }
    var model = {
      islands: islands, generation: 0, history: [], migrations: 0
    };
    function migrationTargets(sourceIndex) {
      if (topology === 'fully-connected') {
        return islands.map(function (_, idx) { return idx; })
          .filter(function (idx) { return idx !== sourceIndex; });
      }
      if (topology === 'random') {
        var rng = makeRNG(baseSeed + model.generation * 31 + sourceIndex);
        var target = rng.int(0, islandCount);
        if (target === sourceIndex) target = (target + 1) % islandCount;
        return [target];
      }
      return [(sourceIndex + 1) % islandCount]; // ring
    }
    model.migrate = function () {
      var emigrants = islands.map(function (ga) { return ga.topGenomes(migrationSize); });
      emigrants.forEach(function (genomes, sourceIndex) {
        migrationTargets(sourceIndex).forEach(function (targetIndex) {
          islands[targetIndex].inject(genomes);
        });
      });
      model.migrations++;
    };
    model.best = function () {
      var best = null;
      islands.forEach(function (ga, idx) {
        var candidate = ga.best();
        if (candidate && (!best || candidate.fitness > best.fitness)) {
          best = { genome: candidate.genome, fitness: candidate.fitness, island: idx };
        }
      });
      return best;
    };
    model.run = function (generations, onGen) {
      var total = generations || 100;
      for (var gen = 0; gen < total; gen++) {
        islands.forEach(function (ga) { ga.step(); });
        model.generation++;
        if (model.generation % migrationInterval === 0 &&
            model.generation < total) {
          model.migrate();
        }
        var best = model.best();
        var islandBests = islands.map(function (ga) { return ga.best().fitness; });
        var stats = {
          generation: model.generation,
          bestFitness: best.fitness, bestIsland: best.island,
          islandBestFitnesses: islandBests,
          meanIslandBest: mean(islandBests),
          migrations: model.migrations
        };
        model.history.push(stats);
        if (onGen && onGen(stats, model) === false) break;
      }
      var finalBest = model.best();
      return {
        bestGenome: finalBest.genome, bestFitness: finalBest.fitness,
        bestIsland: finalBest.island,
        generations: model.generation, migrations: model.migrations,
        islandCount: islandCount, history: model.history,
        islands: islands.map(function (ga) { return ga.result(); })
      };
    };
    return model;
  }
  function solveIslandBenchmark(name, opts) {
    opts = opts || {};
    var bench = BENCHMARKS[name];
    if (!bench) throw new Error('未知基準函數：' + name);
    var dim = opts.dimension || bench.defaultDimension;
    var selections = ['tournament', 'roulette', 'rank', 'sus'];
    var mutationScales = [0.5, 1, 2, 4, 0.25, 1.5];
    var model = createIslandModel({
      seed: opts.seed, islandCount: opts.islandCount || 4,
      migrationInterval: opts.migrationInterval || 10,
      migrationSize: opts.migrationSize || 2,
      topology: opts.topology || 'ring',
      gaFactory: function (islandIndex, seed) {
        return createGA({
          seed: seed,
          populationSize: opts.populationPerIsland || 40,
          genomeType: bench.type, length: dim, bounds: bench.bounds,
          fitness: function (x) { return benchmarkFitness(bench, x); },
          selection: selections[islandIndex % selections.length],
          mutationRate: (1 / dim) *
            mutationScales[islandIndex % mutationScales.length],
          crossoverRate: 0.9, eliteCount: 2,
          adaptiveMutation: islandIndex % 2 === 1
        });
      }
    });
    var result = model.run(opts.generations || 150, opts.onGen);
    var bestValue = bench.value(result.bestGenome);
    return {
      benchmark: name, dimension: dim, bestGenome: result.bestGenome,
      bestValue: bestValue,
      optimumValue: bench.optimumValue === null ? dim : bench.optimumValue,
      generations: result.generations, migrations: result.migrations,
      bestIsland: result.bestIsland, history: result.history
    };
  }

  /* ============================================================
   * 十七、NSGA-II-lite（多目標最佳化）
   * ============================================================ */

  function dominates(aObjectives, bObjectives) {
    // 最小化問題：a 在所有目標不差於 b，且至少一項目標較好
    var strictlyBetter = false;
    for (var i = 0; i < aObjectives.length; i++) {
      if (aObjectives[i] > bObjectives[i]) return false;
      if (aObjectives[i] < bObjectives[i]) strictlyBetter = true;
    }
    return strictlyBetter;
  }
  function nonDominatedSort(objectiveVectors) {
    var n = objectiveVectors.length;
    var dominationCount = new Array(n).fill(0);
    var dominatedSet = objectiveVectors.map(function () { return []; });
    var fronts = [[]], ranks = new Array(n).fill(0);
    for (var p = 0; p < n; p++) {
      for (var q = 0; q < n; q++) {
        if (p === q) continue;
        if (dominates(objectiveVectors[p], objectiveVectors[q])) {
          dominatedSet[p].push(q);
        } else if (dominates(objectiveVectors[q], objectiveVectors[p])) {
          dominationCount[p]++;
        }
      }
      if (dominationCount[p] === 0) { fronts[0].push(p); ranks[p] = 0; }
    }
    var frontIndex = 0;
    while (fronts[frontIndex].length) {
      var nextFront = [];
      fronts[frontIndex].forEach(function (p) {
        dominatedSet[p].forEach(function (q) {
          dominationCount[q]--;
          if (dominationCount[q] === 0) {
            ranks[q] = frontIndex + 1;
            nextFront.push(q);
          }
        });
      });
      frontIndex++;
      fronts.push(nextFront);
    }
    fronts.pop();
    return { fronts: fronts, ranks: ranks };
  }
  function crowdingDistances(objectiveVectors, front) {
    var distances = {};
    front.forEach(function (idx) { distances[idx] = 0; });
    if (front.length <= 2) {
      front.forEach(function (idx) { distances[idx] = Infinity; });
      return distances;
    }
    var objectiveCount = objectiveVectors[0].length;
    for (var m = 0; m < objectiveCount; m++) {
      var sorted = front.slice().sort(function (a, b) {
        return objectiveVectors[a][m] - objectiveVectors[b][m];
      });
      var min = objectiveVectors[sorted[0]][m];
      var max = objectiveVectors[sorted[sorted.length - 1]][m];
      var span = max - min || 1;
      distances[sorted[0]] = Infinity;
      distances[sorted[sorted.length - 1]] = Infinity;
      for (var i = 1; i < sorted.length - 1; i++) {
        if (distances[sorted[i]] !== Infinity) {
          distances[sorted[i]] +=
            (objectiveVectors[sorted[i + 1]][m] -
             objectiveVectors[sorted[i - 1]][m]) / span;
        }
      }
    }
    return distances;
  }
  var MULTI_OBJECTIVE_PROBLEMS = {
    zdt1: {
      nameZh: 'ZDT1（凸 Pareto 前緣）', dimension: 10, bounds: [0, 1],
      objectives: function (x) {
        var g = 1 + 9 * mean(x.slice(1));
        return [x[0], g * (1 - Math.sqrt(x[0] / g))];
      }
    },
    zdt2: {
      nameZh: 'ZDT2（凹 Pareto 前緣）', dimension: 10, bounds: [0, 1],
      objectives: function (x) {
        var g = 1 + 9 * mean(x.slice(1));
        return [x[0], g * (1 - Math.pow(x[0] / g, 2))];
      }
    },
    schaffer: {
      nameZh: 'Schaffer N.1', dimension: 1, bounds: [-10, 10],
      objectives: function (x) { return [x[0] * x[0], Math.pow(x[0] - 2, 2)]; }
    }
  };
  function solveNSGA2(opts) {
    opts = opts || {};
    var problem = MULTI_OBJECTIVE_PROBLEMS[opts.problem || 'zdt1'];
    if (!problem && !opts.objectives) throw new Error('未知多目標問題');
    var objectivesFn = opts.objectives || problem.objectives;
    var dim = opts.dimension || (problem ? problem.dimension : 5);
    var bounds = opts.bounds || (problem ? problem.bounds : [-5, 5]);
    var popSize = opts.populationSize || 80;
    var generations = opts.generations || 80;
    var rng = makeRNG(opts.seed);
    var population = [], i;
    for (i = 0; i < popSize; i++) population.push(randomRealGenome(rng, dim, bounds));
    var evaluations = 0;
    function evaluateAll(pop) {
      evaluations += pop.length;
      return pop.map(objectivesFn);
    }
    var objectiveVectors = evaluateAll(population);
    var history = [];
    function rankAndCrowding(vectors) {
      var sorted = nonDominatedSort(vectors);
      var crowding = {};
      sorted.fronts.forEach(function (front) {
        var d = crowdingDistances(vectors, front);
        Object.keys(d).forEach(function (k) { crowding[k] = d[k]; });
      });
      return { fronts: sorted.fronts, ranks: sorted.ranks, crowding: crowding };
    }
    for (var gen = 0; gen <= generations; gen++) {
      var info = rankAndCrowding(objectiveVectors);
      history.push({
        generation: gen, paretoSize: info.fronts[0].length,
        frontCount: info.fronts.length
      });
      if (gen === generations) break;
      function tournament() {
        var a = rng.int(0, popSize), b = rng.int(0, popSize);
        if (info.ranks[a] !== info.ranks[b]) {
          return info.ranks[a] < info.ranks[b] ? a : b;
        }
        return (info.crowding[a] || 0) >= (info.crowding[b] || 0) ? a : b;
      }
      var offspring = [];
      while (offspring.length < popSize) {
        var p1 = population[tournament()], p2 = population[tournament()];
        var children = crossoverSBX(p1, p2, rng, 15, bounds);
        children.forEach(function (child) {
          if (offspring.length < popSize) {
            offspring.push(mutatePolynomial(child, rng, 1 / dim, 20, bounds));
          }
        });
      }
      var combined = population.concat(offspring);
      var combinedObjectives = objectiveVectors.concat(evaluateAll(offspring));
      var combinedInfo = rankAndCrowding(combinedObjectives);
      var nextPop = [], nextObjectives = [];
      for (var f = 0; f < combinedInfo.fronts.length &&
           nextPop.length < popSize; f++) {
        var front = combinedInfo.fronts[f].slice();
        if (nextPop.length + front.length <= popSize) {
          front.forEach(function (idx) {
            nextPop.push(combined[idx]);
            nextObjectives.push(combinedObjectives[idx]);
          });
        } else {
          front.sort(function (a, b) {
            return (combinedInfo.crowding[b] || 0) -
              (combinedInfo.crowding[a] || 0);
          });
          front.slice(0, popSize - nextPop.length).forEach(function (idx) {
            nextPop.push(combined[idx]);
            nextObjectives.push(combinedObjectives[idx]);
          });
        }
      }
      population = nextPop;
      objectiveVectors = nextObjectives;
    }
    var finalInfo = rankAndCrowding(objectiveVectors);
    var paretoFront = finalInfo.fronts[0].map(function (idx) {
      return { genome: population[idx], objectives: objectiveVectors[idx] };
    }).sort(function (a, b) { return a.objectives[0] - b.objectives[0]; });
    return {
      problem: opts.problem || 'zdt1',
      problemNameZh: problem ? problem.nameZh : '自訂多目標',
      paretoFront: paretoFront, paretoSize: paretoFront.length,
      population: population, objectiveVectors: objectiveVectors,
      generations: generations, evaluations: evaluations, history: history
    };
  }

  /* ============================================================
   * 十八、差分演化與局部搜尋基準（與 GA 對照用）
   * ============================================================ */

  function solveDifferentialEvolution(opts) {
    opts = opts || {};
    var bench = BENCHMARKS[opts.benchmark || 'rastrigin'];
    var objective = opts.objective || (bench
      ? function (x) { return bench.value(x); } : null);
    if (!objective) throw new Error('DE 需要 objective 或 benchmark');
    var dim = opts.dimension || (bench ? bench.defaultDimension : 10);
    var bounds = opts.bounds || (bench ? bench.bounds : [-5, 5]);
    var popSize = opts.populationSize || Math.max(20, dim * 6);
    var generations = opts.generations || 200;
    var rng = makeRNG(opts.seed);
    var population = [], i;
    for (i = 0; i < popSize; i++) population.push(randomRealGenome(rng, dim, bounds));
    var values = population.map(objective);
    var evaluations = popSize;
    var history = [];
    // jDE 自適應：每個個體自帶 F / CR 參數並隨演化調整
    var params = population.map(function () {
      return { F: opts.F || 0.6, CR: opts.CR === undefined ? 0.9 : opts.CR };
    });
    for (var gen = 0; gen <= generations; gen++) {
      var bestIdx = argMin(values);
      history.push({ generation: gen, bestValue: values[bestIdx],
                     meanValue: mean(values) });
      if (gen === generations) break;
      var best = population[bestIdx];
      var normalizedBounds = normalizeBounds(bounds, dim);
      for (i = 0; i < popSize; i++) {
        var F = params[i].F, CR = params[i].CR;
        if (opts.adaptive !== false) {
          if (rng() < 0.1) F = 0.1 + rng() * 0.9;
          if (rng() < 0.1) CR = rng();
        }
        var indices = rng.sample(
          population.map(function (_, idx) { return idx; })
            .filter(function (idx) { return idx !== i; }), 3);
        var strategy = opts.strategy || 'rand1';
        var mutant = population[i].map(function (_, d) {
          var base = strategy === 'best1'
            ? best[d] : population[indices[0]][d];
          var value = base + F * (population[indices[1]][d] -
            population[indices[2]][d]);
          var b = normalizedBounds[d];
          return reflectIntoBounds(value, b[0], b[1]);
        });
        var jRand = rng.int(0, dim);
        var trial = population[i].map(function (v, d) {
          return (rng() < CR || d === jRand) ? mutant[d] : v;
        });
        var trialValue = objective(trial);
        evaluations++;
        if (trialValue <= values[i]) {
          population[i] = trial;
          values[i] = trialValue;
          params[i] = { F: F, CR: CR };
        }
      }
    }
    var finalBest = argMin(values);
    return {
      bestGenome: population[finalBest], bestValue: values[finalBest],
      generations: generations, evaluations: evaluations, history: history
    };
  }
  function hillClimb(opts) {
    opts = opts || {};
    var rng = makeRNG(opts.seed);
    var fitnessFn = opts.fitness;
    var current = opts.start || randomRealGenome(rng, opts.dimension || 10,
      opts.bounds || [-5, 5]);
    var currentFitness = fitnessFn(current);
    var stepSize = opts.stepSize || 0.5;
    var iterations = opts.iterations || 3000;
    var history = [];
    for (var i = 0; i < iterations; i++) {
      var candidate = current.map(function (v) { return v + rng.gauss(0, stepSize); });
      if (opts.bounds) candidate = clampGenomeToBounds(candidate, opts.bounds);
      var candidateFitness = fitnessFn(candidate);
      if (candidateFitness > currentFitness) {
        current = candidate;
        currentFitness = candidateFitness;
      }
      if (i % 250 === 0) {
        history.push({ iteration: i, bestFitness: currentFitness, stepSize: stepSize });
        stepSize *= 0.82;
      }
    }
    return { bestGenome: current, bestFitness: currentFitness,
             iterations: iterations, history: history };
  }
  function simulatedAnnealing(opts) {
    opts = opts || {};
    var rng = makeRNG(opts.seed);
    var fitnessFn = opts.fitness;
    var current = opts.start || randomRealGenome(rng, opts.dimension || 10,
      opts.bounds || [-5, 5]);
    var currentFitness = fitnessFn(current);
    var best = current.slice(), bestFitness = currentFitness;
    var iterations = opts.iterations || 6000;
    var initialTemp = opts.initialTemperature || 2.0;
    var history = [];
    for (var i = 0; i < iterations; i++) {
      var temperature = initialTemp * Math.pow(0.001 / initialTemp, i / iterations);
      var scale = (opts.stepSize || 0.6) * (0.25 + temperature / initialTemp);
      var candidate = current.map(function (v) { return v + rng.gauss(0, scale); });
      if (opts.bounds) candidate = clampGenomeToBounds(candidate, opts.bounds);
      var candidateFitness = fitnessFn(candidate);
      var delta = candidateFitness - currentFitness;
      if (delta > 0 || rng() < Math.exp(delta / Math.max(1e-9, temperature))) {
        current = candidate;
        currentFitness = candidateFitness;
        if (currentFitness > bestFitness) {
          best = current.slice();
          bestFitness = currentFitness;
        }
      }
      if (i % 500 === 0) {
        history.push({ iteration: i, bestFitness: bestFitness,
                       temperature: temperature });
      }
    }
    return { bestGenome: best, bestFitness: bestFitness,
             iterations: iterations, history: history };
  }

  /* ============================================================
   * 十九、匯出 API
   * ============================================================ */

  KOS.ai.GA = {
    version: '1.0.0',
    // 基礎工具
    makeRNG: makeRNG, clamp: clamp, lerp: lerp, mean: mean,
    stddev: stddev, median: median, percentile: percentile,
    euclidean: euclidean, manhattan: manhattan, hamming: hamming,
    deepClone: deepClone,
    // 基因組
    randomBinaryGenome: randomBinaryGenome,
    randomRealGenome: randomRealGenome,
    randomPermutation: randomPermutation,
    randomIntegerGenome: randomIntegerGenome,
    isPermutation: isPermutation, repairPermutation: repairPermutation,
    normalizeBounds: normalizeBounds,
    clampGenomeToBounds: clampGenomeToBounds,
    // 選擇
    selectTournament: selectTournament, selectRoulette: selectRoulette,
    selectRank: selectRank, selectSUS: selectSUS,
    selectTruncation: selectTruncation, selectBoltzmann: selectBoltzmann,
    makeSelector: makeSelector, selectionProbabilities: selectionProbabilities,
    rankWeights: rankWeights,
    // 交配
    crossoverOnePoint: crossoverOnePoint, crossoverTwoPoint: crossoverTwoPoint,
    crossoverUniform: crossoverUniform, crossoverOX: crossoverOX,
    crossoverPMX: crossoverPMX, crossoverCX: crossoverCX,
    crossoverBlend: crossoverBlend, crossoverSBX: crossoverSBX,
    crossoverArithmetic: crossoverArithmetic, makeCrossover: makeCrossover,
    // 突變
    mutateBitFlip: mutateBitFlip, mutateGaussian: mutateGaussian,
    mutateUniformReset: mutateUniformReset,
    mutatePolynomial: mutatePolynomial, mutateSwap: mutateSwap,
    mutateInversion: mutateInversion, mutateScramble: mutateScramble,
    mutateInsert: mutateInsert, mutateIntegerCreep: mutateIntegerCreep,
    makeMutation: makeMutation,
    // 多樣性
    populationDiversity: populationDiversity,
    alleleEntropy: alleleEntropy, geneVariance: geneVariance,
    uniqueGenomeRatio: uniqueGenomeRatio,
    // 引擎
    createGA: createGA,
    // 基準函數
    BENCHMARKS: BENCHMARKS, benchmarkFitness: benchmarkFitness,
    solveBenchmark: solveBenchmark,
    compareSelectionsOnBenchmark: compareSelectionsOnBenchmark,
    // TSP / 背包 / N 皇后
    generateCities: generateCities, distanceMatrix: distanceMatrix,
    tourLength: tourLength, nearestNeighborTour: nearestNeighborTour,
    twoOpt: twoOpt, orOpt: orOpt, solveTSP: solveTSP,
    generateKnapsackItems: generateKnapsackItems,
    knapsackTotals: knapsackTotals, repairKnapsack: repairKnapsack,
    knapsackOptimumDP: knapsackOptimumDP, solveKnapsack: solveKnapsack,
    nQueensConflicts: nQueensConflicts, solveNQueens: solveNQueens,
    // 演化汽車
    CAR_GENE_BOUNDS: CAR_GENE_BOUNDS, decodeCar: decodeCar,
    baselineCarGenome: baselineCarGenome, makeTerrain: makeTerrain,
    simulateCar: simulateCar, evolveCars: evolveCars,
    // 演化生物
    CREATURE_GENE_BOUNDS: CREATURE_GENE_BOUNDS,
    decodeCreature: decodeCreature, simulateCreature: simulateCreature,
    evolveCreatures: evolveCreatures,
    // 神經演化
    mlpWeightCount: mlpWeightCount, randomMLPWeights: randomMLPWeights,
    mlpForward: mlpForward, decodeMLP: decodeMLP,
    createCartPole: createCartPole,
    evaluateCartPoleController: evaluateCartPoleController,
    createTargetNav: createTargetNav,
    evaluateTargetNavController: evaluateTargetNavController,
    evolveCartPole: evolveCartPole, evolveTargetNav: evolveTargetNav,
    neatGenome: neatGenome, cloneNeatGenome: cloneNeatGenome,
    neatCompatibility: neatCompatibility, speciate: speciate,
    neatCrossover: neatCrossover, neatMutate: neatMutate,
    evolveNEATLite: evolveNEATLite,
    // 遺傳規劃
    GP_BINARY_OPS: GP_BINARY_OPS, GP_UNARY_OPS: GP_UNARY_OPS,
    randomGPTree: randomGPTree, cloneGPTree: cloneGPTree,
    gpTreeSize: gpTreeSize, gpTreeDepth: gpTreeDepth,
    evaluateGPTree: evaluateGPTree, gpTreeToString: gpTreeToString,
    simplifyGPTree: simplifyGPTree, gpCrossover: gpCrossover,
    gpMutate: gpMutate, gpEvaluateOnDataset: gpEvaluateOnDataset, gpMSE: gpMSE,
    SYMBOLIC_TARGETS: SYMBOLIC_TARGETS,
    makeSymbolicDataset: makeSymbolicDataset,
    symbolicRegression: symbolicRegression,
    // 島嶼模型
    createIslandModel: createIslandModel,
    solveIslandBenchmark: solveIslandBenchmark,
    // 多目標與對照演算法
    dominates: dominates, nonDominatedSort: nonDominatedSort,
    crowdingDistances: crowdingDistances,
    MULTI_OBJECTIVE_PROBLEMS: MULTI_OBJECTIVE_PROBLEMS,
    solveNSGA2: solveNSGA2,
    solveDifferentialEvolution: solveDifferentialEvolution,
    hillClimb: hillClimb, simulatedAnnealing: simulatedAnnealing
  };
})();
