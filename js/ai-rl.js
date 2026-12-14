/* ============================================================
   WhiskyBoss Everything — AI 實驗室：強化學習 (ai-rl)
   純邏輯、零外部相依、無 DOM，可在 Node vm 以 stub KOS 載入。
   涵蓋：GridWorld / CartPole / MountainCar / Pendulum /
   Blackjack / Taxi / 多臂老虎機 / Snake-lite 等環境；
   表格型 Q-Learning、SARSA、Expected SARSA、Double Q、
   Monte Carlo、TD(0)、價值迭代與策略迭代；
   Tile Coding 線性函數近似、自製 MLP 的 DQN（含 Double DQN）、
   REINFORCE 與 Actor-Critic；老虎機演算法與實驗評估工具。
   所有隨機性皆可由種子 (seed) 重現。模擬結果為示意。
   ============================================================ */
var KOS = globalThis.KOS || (globalThis.KOS = {});
(function () {
  'use strict';
  KOS.ai = KOS.ai || {};

  /* ---------------- 基礎工具 ---------------- */

  function clamp(v, lo, hi) {
    if (lo > hi) { var t = lo; lo = hi; hi = t; }
    return v < lo ? lo : (v > hi ? hi : v);
  }

  function isFiniteNumber(v) {
    return typeof v === 'number' && isFinite(v);
  }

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

  function maxOf(arr) {
    var m = -Infinity;
    for (var i = 0; i < arr.length; i++) if (arr[i] > m) m = arr[i];
    return m;
  }

  function minOf(arr) {
    var m = Infinity;
    for (var i = 0; i < arr.length; i++) if (arr[i] < m) m = arr[i];
    return m;
  }

  function sumOf(arr) {
    var s = 0;
    for (var i = 0; i < arr.length; i++) s += arr[i];
    return s;
  }

  function meanOf(arr) {
    if (!arr || arr.length === 0) return 0;
    return sumOf(arr) / arr.length;
  }

  function varianceOf(arr) {
    if (!arr || arr.length === 0) return 0;
    var m = meanOf(arr);
    var s = 0;
    for (var i = 0; i < arr.length; i++) {
      var d = arr[i] - m;
      s += d * d;
    }
    return s / arr.length;
  }

  function stdOf(arr) {
    return Math.sqrt(varianceOf(arr));
  }

  function medianOf(arr) {
    if (!arr || arr.length === 0) return 0;
    var copy = arr.slice().sort(function (a, b) { return a - b; });
    var mid = Math.floor(copy.length / 2);
    if (copy.length % 2 === 1) return copy[mid];
    return (copy[mid - 1] + copy[mid]) / 2;
  }

  function quantileOf(arr, q) {
    if (!arr || arr.length === 0) return 0;
    var copy = arr.slice().sort(function (a, b) { return a - b; });
    var pos = clamp(q, 0, 1) * (copy.length - 1);
    var lo = Math.floor(pos);
    var hi = Math.ceil(pos);
    if (lo === hi) return copy[lo];
    return copy[lo] + (copy[hi] - copy[lo]) * (pos - lo);
  }

  // 移動平均：window 為視窗大小，回傳與輸入等長的陣列（前段用較小視窗）。
  function movingAverage(arr, window) {
    var w = Math.max(1, Math.floor(window || 10));
    var out = new Array(arr.length);
    var acc = 0;
    for (var i = 0; i < arr.length; i++) {
      acc += arr[i];
      if (i - w >= 0) acc -= arr[i - w];
      out[i] = acc / Math.min(i + 1, w);
    }
    return out;
  }

  // 指數移動平均，alpha 越大越重視近期。
  function exponentialMovingAverage(arr, alpha) {
    var a = clamp(alpha == null ? 0.1 : alpha, 0.001, 1);
    var out = new Array(arr.length);
    var cur = arr.length ? arr[0] : 0;
    for (var i = 0; i < arr.length; i++) {
      cur = i === 0 ? arr[0] : cur + a * (arr[i] - cur);
      out[i] = cur;
    }
    return out;
  }

  function softmax(logits, temperature) {
    var temp = temperature == null ? 1 : Math.max(temperature, 1e-8);
    var scaled = new Array(logits.length);
    var m = -Infinity;
    var i;
    for (i = 0; i < logits.length; i++) {
      scaled[i] = logits[i] / temp;
      if (scaled[i] > m) m = scaled[i];
    }
    var sum = 0;
    var out = new Array(logits.length);
    for (i = 0; i < logits.length; i++) {
      out[i] = Math.exp(scaled[i] - m);
      sum += out[i];
    }
    for (i = 0; i < logits.length; i++) out[i] /= sum;
    return out;
  }

  function logSoftmax(logits) {
    var m = maxOf(logits);
    var sum = 0;
    var i;
    for (i = 0; i < logits.length; i++) sum += Math.exp(logits[i] - m);
    var logSum = m + Math.log(sum);
    var out = new Array(logits.length);
    for (i = 0; i < logits.length; i++) out[i] = logits[i] - logSum;
    return out;
  }

  function entropyOf(probs) {
    var h = 0;
    for (var i = 0; i < probs.length; i++) {
      var p = probs[i];
      if (p > 1e-12) h -= p * Math.log(p);
    }
    return h;
  }

  function zeros(n) {
    var out = new Array(n);
    for (var i = 0; i < n; i++) out[i] = 0;
    return out;
  }

  function filled(n, value) {
    var out = new Array(n);
    for (var i = 0; i < n; i++) out[i] = value;
    return out;
  }

  function range(n) {
    var out = new Array(n);
    for (var i = 0; i < n; i++) out[i] = i;
    return out;
  }

  // 將任意狀態轉成表格鍵：數字直接用、陣列 join、物件 JSON。
  function defaultEncode(state) {
    if (typeof state === 'number' || typeof state === 'string') return state;
    if (Array.isArray(state)) return state.join(',');
    if (state && typeof state === 'object') {
      if (typeof state.key !== 'undefined') return state.key;
      return JSON.stringify(state);
    }
    return String(state);
  }

  /* ---------------- 種子隨機數 ---------------- */

  // mulberry32：快速、品質足夠的 32-bit 種子 PRNG。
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

  function hashSeed(str) {
    var h = 2166136261 >>> 0;
    var s = String(str);
    for (var i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  }

  function RNG(seed) {
    this._gaussSpare = null;
    this.reseed(seed == null ? 1 : seed);
  }

  RNG.prototype.reseed = function (seed) {
    this.seed = typeof seed === 'string' ? hashSeed(seed) : (seed >>> 0);
    if (this.seed === 0) this.seed = 1;
    this._next = mulberry32(this.seed);
    this._gaussSpare = null;
    return this;
  };

  RNG.prototype.next = function () {
    return this._next();
  };

  RNG.prototype.range = function (lo, hi) {
    return lo + this._next() * (hi - lo);
  };

  // [lo, hi) 整數；只給一個參數時為 [0, lo)。
  RNG.prototype.int = function (lo, hi) {
    if (hi == null) { hi = lo; lo = 0; }
    return lo + Math.floor(this._next() * (hi - lo));
  };

  RNG.prototype.choice = function (arr) {
    return arr[Math.floor(this._next() * arr.length)];
  };

  RNG.prototype.bernoulli = function (p) {
    return this._next() < p ? 1 : 0;
  };

  RNG.prototype.shuffle = function (arr) {
    for (var i = arr.length - 1; i > 0; i--) {
      var j = Math.floor(this._next() * (i + 1));
      var t = arr[i]; arr[i] = arr[j]; arr[j] = t;
    }
    return arr;
  };

  // Box-Muller 高斯取樣。
  RNG.prototype.gaussian = function (mean, std) {
    var m = mean == null ? 0 : mean;
    var s = std == null ? 1 : std;
    if (this._gaussSpare !== null) {
      var spare = this._gaussSpare;
      this._gaussSpare = null;
      return m + s * spare;
    }
    var u = 0;
    var v = 0;
    var r = 0;
    do {
      u = this._next() * 2 - 1;
      v = this._next() * 2 - 1;
      r = u * u + v * v;
    } while (r >= 1 || r === 0);
    var mul = Math.sqrt(-2 * Math.log(r) / r);
    this._gaussSpare = v * mul;
    return m + s * u * mul;
  };

  // 依機率向量取樣索引。
  RNG.prototype.weightedIndex = function (probs) {
    var x = this._next();
    var acc = 0;
    for (var i = 0; i < probs.length; i++) {
      acc += probs[i];
      if (x < acc) return i;
    }
    return probs.length - 1;
  };

  // Gamma 分布取樣（Marsaglia–Tsang），供 Beta 取樣使用。
  RNG.prototype.gamma = function (shape) {
    if (shape < 1) {
      var u = Math.max(this._next(), 1e-12);
      return this.gamma(shape + 1) * Math.pow(u, 1 / shape);
    }
    var d = shape - 1 / 3;
    var c = 1 / Math.sqrt(9 * d);
    while (true) {
      var x = this.gaussian(0, 1);
      var v = 1 + c * x;
      if (v <= 0) continue;
      v = v * v * v;
      var u2 = this._next();
      if (u2 < 1 - 0.0331 * x * x * x * x) return d * v;
      if (Math.log(Math.max(u2, 1e-12)) < 0.5 * x * x + d * (1 - v + Math.log(v))) {
        return d * v;
      }
    }
  };

  RNG.prototype.beta = function (alpha, beta) {
    var x = this.gamma(alpha);
    var y = this.gamma(beta);
    if (x + y === 0) return 0.5;
    return x / (x + y);
  };

  function makeRng(seedOrRng) {
    if (seedOrRng instanceof RNG) return seedOrRng;
    return new RNG(seedOrRng == null ? 1 : seedOrRng);
  }

  /* ---------------- 探索率排程 ---------------- */
  // 排程是函式 schedule(t) -> epsilon，t 為回合數或步數（由代理決定）。

  function constantSchedule(value) {
    var fn = function () { return value; };
    fn.describe = function () { return 'constant(' + value + ')'; };
    return fn;
  }

  function linearDecaySchedule(start, end, duration) {
    var fn = function (t) {
      if (duration <= 0) return end;
      var frac = clamp(t / duration, 0, 1);
      return start + (end - start) * frac;
    };
    fn.describe = function () {
      return 'linear(' + start + '->' + end + ' over ' + duration + ')';
    };
    return fn;
  }

  function exponentialDecaySchedule(start, end, decayRate) {
    var fn = function (t) {
      return Math.max(end, start * Math.pow(decayRate, t));
    };
    fn.describe = function () {
      return 'exponential(' + start + '->' + end + ', rate ' + decayRate + ')';
    };
    return fn;
  }

  // epsilon = start / (1 + t / tau)，下限 end。
  function inverseTimeSchedule(start, end, tau) {
    var fn = function (t) {
      return Math.max(end, start / (1 + t / Math.max(tau, 1e-9)));
    };
    fn.describe = function () {
      return 'inverseTime(' + start + '->' + end + ', tau ' + tau + ')';
    };
    return fn;
  }

  // 每 stepEvery 步乘上 factor，下限 end。
  function stepDecaySchedule(start, end, factor, stepEvery) {
    var fn = function (t) {
      var k = Math.floor(t / Math.max(1, stepEvery));
      return Math.max(end, start * Math.pow(factor, k));
    };
    fn.describe = function () {
      return 'stepDecay(' + start + '->' + end + ', x' + factor +
        ' every ' + stepEvery + ')';
    };
    return fn;
  }

  // 接受數字 / 函式 / {value(t)} / {start,end,duration,type} 統一轉成函式。
  function makeSchedule(spec, defaultValue) {
    if (spec == null) return constantSchedule(defaultValue == null ? 0.1 : defaultValue);
    if (typeof spec === 'number') return constantSchedule(spec);
    if (typeof spec === 'function') return spec;
    if (typeof spec.value === 'function') {
      return function (t) { return spec.value(t); };
    }
    var start = spec.start == null ? 1 : spec.start;
    var end = spec.end == null ? 0.01 : spec.end;
    switch (spec.type) {
      case 'linear':
        return linearDecaySchedule(start, end, spec.duration || 1000);
      case 'exponential':
        return exponentialDecaySchedule(start, end, spec.decayRate || 0.995);
      case 'inverse':
      case 'inverseTime':
        return inverseTimeSchedule(start, end, spec.tau || 500);
      case 'step':
        return stepDecaySchedule(start, end, spec.factor || 0.5, spec.stepEvery || 500);
      default:
        return constantSchedule(start);
    }
  }

  var schedules = {
    constant: constantSchedule,
    linear: linearDecaySchedule,
    linearDecay: linearDecaySchedule,
    exponential: exponentialDecaySchedule,
    exponentialDecay: exponentialDecaySchedule,
    inverseTime: inverseTimeSchedule,
    step: stepDecaySchedule,
    stepDecay: stepDecaySchedule,
    make: makeSchedule
  };

  /* ---------------- 統計摘要 ---------------- */

  function summarize(values) {
    if (!values || values.length === 0) {
      return { n: 0, mean: 0, std: 0, min: 0, max: 0, median: 0, ci95: 0 };
    }
    var m = meanOf(values);
    var s = stdOf(values);
    return {
      n: values.length,
      mean: m,
      std: s,
      min: minOf(values),
      max: maxOf(values),
      median: medianOf(values),
      q25: quantileOf(values, 0.25),
      q75: quantileOf(values, 0.75),
      ci95: values.length > 1 ? 1.96 * s / Math.sqrt(values.length) : 0
    };
  }

  // 折扣回報序列：G_t = r_t + gamma * G_{t+1}（由後往前算）。
  function discountedReturns(rewards, gamma, bootstrap) {
    var out = new Array(rewards.length);
    var g = bootstrap || 0;
    for (var i = rewards.length - 1; i >= 0; i--) {
      g = rewards[i] + gamma * g;
      out[i] = g;
    }
    return out;
  }

  // GAE(lambda) 優勢估計。
  function gaeAdvantages(rewards, values, dones, gamma, lambda, bootstrapValue) {
    var n = rewards.length;
    var adv = new Array(n);
    var last = 0;
    for (var i = n - 1; i >= 0; i--) {
      var nextValue = i === n - 1 ? (bootstrapValue || 0) : values[i + 1];
      var nonTerminal = dones && dones[i] ? 0 : 1;
      var delta = rewards[i] + gamma * nextValue * nonTerminal - values[i];
      last = delta + gamma * lambda * nonTerminal * last;
      adv[i] = last;
    }
    return adv;
  }

  /* ============================================================
     環境介面約定
     env.reset(seed?) -> state
     env.step(action) -> {state, reward, done, truncated, info}
     env.renderState() -> 可供 UI 繪製的純資料物件（無 DOM）
     env.nActions / env.actionSpace / env.observationSpace
     env.encodeState(state) -> 表格鍵
     有模型者另提供 transitions(stateIndex, action) 供動態規劃。
     ============================================================ */

  var DIR = [
    { dr: -1, dc: 0, name: 'up', arrow: '↑' },
    { dr: 0, dc: 1, name: 'right', arrow: '→' },
    { dr: 1, dc: 0, name: 'down', arrow: '↓' },
    { dr: 0, dc: -1, name: 'left', arrow: '←' }
  ];

  /* ---------------- GridWorld 網格世界 ---------------- */
  // opts: rows, cols, start [r,c], goals [[r,c]...], pits, walls,
  //       cliff（懸崖格：掉下去大扣分並回到起點、非終局，經典 Cliff Walking）,
  //       slippery 0..1（滑向垂直方向的總機率，左右各半）,
  //       stepReward, goalReward, pitReward, cliffReward, maxSteps,
  //       map 字串陣列：S 起點 G 目標 P 坑 # 牆 C 懸崖 . 空地,
  //       randomStart 是否隨機起點, seed。
  function GridWorld(opts) {
    opts = opts || {};
    this.name = opts.name || 'GridWorld';
    this.rng = makeRng(opts.seed == null ? 1 : opts.seed);
    this.slippery = clamp(opts.slippery || 0, 0, 1);
    this.stepReward = opts.stepReward == null ? -1 : opts.stepReward;
    this.goalReward = opts.goalReward == null ? 10 : opts.goalReward;
    this.pitReward = opts.pitReward == null ? -10 : opts.pitReward;
    this.cliffReward = opts.cliffReward == null ? -100 : opts.cliffReward;
    this.maxSteps = opts.maxSteps || 500;
    this.randomStart = !!opts.randomStart;
    this.walls = {};
    this.goals = {};
    this.pits = {};
    this.cliff = {};
    this.start = opts.start ? opts.start.slice() : [0, 0];

    if (opts.map) {
      this.rows = opts.map.length;
      this.cols = opts.map[0].length;
      for (var r = 0; r < this.rows; r++) {
        for (var c = 0; c < this.cols; c++) {
          var ch = opts.map[r][c];
          if (ch === '#') this.walls[r + ',' + c] = true;
          else if (ch === 'G') this.goals[r + ',' + c] = true;
          else if (ch === 'P' || ch === 'H') this.pits[r + ',' + c] = true;
          else if (ch === 'C') this.cliff[r + ',' + c] = true;
          else if (ch === 'S') this.start = [r, c];
        }
      }
    } else {
      this.rows = opts.rows || 5;
      this.cols = opts.cols || 5;
      var self = this;
      function addAll(list, table) {
        (list || []).forEach(function (cell) { table[cell[0] + ',' + cell[1]] = true; });
      }
      addAll(opts.walls, self.walls);
      addAll(opts.goals || [[this.rows - 1, this.cols - 1]], self.goals);
      addAll(opts.pits, self.pits);
      addAll(opts.cliff, self.cliff);
    }

    this.nActions = 4;
    this.nStates = this.rows * this.cols;
    this.actionSpace = { type: 'discrete', n: 4, names: ['up', 'right', 'down', 'left'] };
    this.observationSpace = {
      type: 'grid', rows: this.rows, cols: this.cols,
      shape: [this.rows, this.cols]
    };
    this.agentPos = this.start.slice();
    this.steps = 0;
    this.episodeReturn = 0;
    this.done = false;
  }

  GridWorld.prototype._key = function (r, c) { return r + ',' + c; };

  GridWorld.prototype.isWall = function (r, c) {
    return r < 0 || c < 0 || r >= this.rows || c >= this.cols ||
      !!this.walls[this._key(r, c)];
  };

  GridWorld.prototype.cellType = function (r, c) {
    var k = this._key(r, c);
    if (this.walls[k]) return 'wall';
    if (this.goals[k]) return 'goal';
    if (this.pits[k]) return 'pit';
    if (this.cliff[k]) return 'cliff';
    if (r === this.start[0] && c === this.start[1]) return 'start';
    return 'empty';
  };

  GridWorld.prototype.stateToIndex = function (state) {
    var r = Array.isArray(state) ? state[0] : state.row;
    var c = Array.isArray(state) ? state[1] : state.col;
    return r * this.cols + c;
  };

  GridWorld.prototype.indexToState = function (index) {
    return [Math.floor(index / this.cols), index % this.cols];
  };

  GridWorld.prototype.encodeState = function (state) {
    return this.stateToIndex(state);
  };

  GridWorld.prototype.isTerminalState = function (index) {
    var pos = this.indexToState(index);
    var k = this._key(pos[0], pos[1]);
    return !!(this.goals[k] || this.pits[k] || this.walls[k]);
  };

  // 單一確定性移動的結果（不含滑溜）：回傳 {pos, reward, done, event}。
  GridWorld.prototype._move = function (pos, action) {
    var d = DIR[action];
    var nr = pos[0] + d.dr;
    var nc = pos[1] + d.dc;
    if (this.isWall(nr, nc)) {
      nr = pos[0];
      nc = pos[1];
    }
    var k = this._key(nr, nc);
    if (this.cliff[k]) {
      return {
        pos: this.start.slice(), reward: this.cliffReward,
        done: false, event: 'cliff'
      };
    }
    if (this.goals[k]) {
      return { pos: [nr, nc], reward: this.goalReward, done: true, event: 'goal' };
    }
    if (this.pits[k]) {
      return { pos: [nr, nc], reward: this.pitReward, done: true, event: 'pit' };
    }
    return { pos: [nr, nc], reward: this.stepReward, done: false, event: 'step' };
  };

  // 完整轉移模型：[{prob, nextState(index), reward, done}]，供 DP 使用。
  GridWorld.prototype.transitions = function (stateIndex, action) {
    if (this.isTerminalState(stateIndex)) {
      return [{ prob: 1, nextState: stateIndex, reward: 0, done: true }];
    }
    var pos = this.indexToState(stateIndex);
    var outcomes = [];
    var slip = this.slippery;
    var dirs = [{ action: action, prob: 1 - slip }];
    if (slip > 0) {
      dirs.push({ action: (action + 1) % 4, prob: slip / 2 });
      dirs.push({ action: (action + 3) % 4, prob: slip / 2 });
    }
    var merged = {};
    for (var i = 0; i < dirs.length; i++) {
      if (dirs[i].prob <= 0) continue;
      var res = this._move(pos, dirs[i].action);
      var ns = this.stateToIndex(res.pos);
      var key = ns + '|' + res.reward + '|' + res.done;
      if (merged[key]) {
        merged[key].prob += dirs[i].prob;
      } else {
        merged[key] = {
          prob: dirs[i].prob, nextState: ns,
          reward: res.reward, done: res.done
        };
        outcomes.push(merged[key]);
      }
    }
    return outcomes;
  };

  GridWorld.prototype.reset = function (seed) {
    if (seed != null) this.rng.reseed(seed);
    if (this.randomStart) {
      var empties = [];
      for (var r = 0; r < this.rows; r++) {
        for (var c = 0; c < this.cols; c++) {
          if (this.cellType(r, c) === 'empty' || this.cellType(r, c) === 'start') {
            empties.push([r, c]);
          }
        }
      }
      this.agentPos = this.rng.choice(empties).slice();
    } else {
      this.agentPos = this.start.slice();
    }
    this.steps = 0;
    this.episodeReturn = 0;
    this.done = false;
    return this.agentPos.slice();
  };

  GridWorld.prototype.step = function (action) {
    var a = clamp(Math.floor(action), 0, 3);
    var actual = a;
    var slipped = false;
    if (this.slippery > 0 && this.rng.next() < this.slippery) {
      actual = (a + (this.rng.next() < 0.5 ? 1 : 3)) % 4;
      slipped = true;
    }
    var res = this._move(this.agentPos, actual);
    this.agentPos = res.pos;
    this.steps++;
    this.episodeReturn += res.reward;
    var truncated = !res.done && this.steps >= this.maxSteps;
    this.done = res.done || truncated;
    return {
      state: this.agentPos.slice(),
      reward: res.reward,
      done: this.done,
      truncated: truncated,
      info: {
        event: res.event, slipped: slipped, actualAction: actual,
        steps: this.steps, episodeReturn: this.episodeReturn
      }
    };
  };

  GridWorld.prototype.renderState = function () {
    var grid = [];
    for (var r = 0; r < this.rows; r++) {
      var row = [];
      for (var c = 0; c < this.cols; c++) {
        row.push({
          row: r, col: c, type: this.cellType(r, c),
          agent: r === this.agentPos[0] && c === this.agentPos[1]
        });
      }
      grid.push(row);
    }
    return {
      type: 'gridworld', name: this.name, rows: this.rows, cols: this.cols,
      grid: grid, agent: this.agentPos.slice(), start: this.start.slice(),
      steps: this.steps, episodeReturn: this.episodeReturn, done: this.done
    };
  };

  GridWorld.prototype.clone = function () {
    var copy = new GridWorld({
      name: this.name, rows: this.rows, cols: this.cols,
      start: this.start, slippery: this.slippery,
      stepReward: this.stepReward, goalReward: this.goalReward,
      pitReward: this.pitReward, cliffReward: this.cliffReward,
      maxSteps: this.maxSteps, randomStart: this.randomStart
    });
    copy.walls = Object.assign({}, this.walls);
    copy.goals = Object.assign({}, this.goals);
    copy.pits = Object.assign({}, this.pits);
    copy.cliff = Object.assign({}, this.cliff);
    return copy;
  };

  // 經典地圖預設。
  GridWorld.simple = function (seed) {
    return new GridWorld({
      name: 'GridWorld 5x5', seed: seed,
      map: [
        'S....',
        '.##..',
        '.....',
        '..#P.',
        '....G'
      ]
    });
  };

  GridWorld.maze = function (seed) {
    return new GridWorld({
      name: 'Maze 8x8', seed: seed, maxSteps: 300,
      map: [
        'S.......',
        '.#####.#',
        '.....#.#',
        '####.#.#',
        '....#...',
        '.##.###.',
        '.#....#G',
        '.#.P....'
      ]
    });
  };

  // Sutton & Barto Cliff Walking：4x12，懸崖 -100 並回起點。
  GridWorld.cliffWalking = function (seed) {
    var cliff = [];
    for (var c = 1; c <= 10; c++) cliff.push([3, c]);
    return new GridWorld({
      name: 'CliffWalking', rows: 4, cols: 12, seed: seed,
      start: [3, 0], goals: [[3, 11]], cliff: cliff,
      stepReward: -1, goalReward: -1, cliffReward: -100, maxSteps: 200
    });
  };

  // FrozenLake 風格：滑溜（預期方向僅 1/3）、冰洞終局、到達目標 +1。
  GridWorld.frozenLake = function (seed, size) {
    if (size === 8) {
      return new GridWorld({
        name: 'FrozenLake 8x8', seed: seed, slippery: 2 / 3,
        stepReward: 0, goalReward: 1, pitReward: 0, maxSteps: 200,
        map: [
          'S.......',
          '........',
          '...H....',
          '.....H..',
          '...H....',
          '.HH...H.',
          '.H..H.H.',
          '...H...G'
        ]
      });
    }
    return new GridWorld({
      name: 'FrozenLake 4x4', seed: seed, slippery: 2 / 3,
      stepReward: 0, goalReward: 1, pitReward: 0, maxSteps: 100,
      map: [
        'S...',
        '.H.H',
        '...H',
        'H..G'
      ]
    });
  };

  /* ---------------- CartPole 倒單擺小車 ---------------- */
  // 經典物理方程式（同 OpenAI Gym CartPole）：
  // temp = (F + mp*l*thetaDot^2*sin(theta)) / (mc+mp)
  // thetaAcc = (g*sin(theta) - cos(theta)*temp) /
  //            (l * (4/3 - mp*cos^2(theta)/(mc+mp)))
  // xAcc = temp - mp*l*thetaAcc*cos(theta)/(mc+mp)
  function CartPole(opts) {
    opts = opts || {};
    this.name = 'CartPole';
    this.rng = makeRng(opts.seed == null ? 1 : opts.seed);
    this.gravity = opts.gravity == null ? 9.8 : opts.gravity;
    this.massCart = opts.massCart == null ? 1.0 : opts.massCart;
    this.massPole = opts.massPole == null ? 0.1 : opts.massPole;
    this.length = opts.length == null ? 0.5 : opts.length; // 半長
    this.forceMag = opts.forceMag == null ? 10.0 : opts.forceMag;
    this.tau = opts.tau == null ? 0.02 : opts.tau;
    this.xThreshold = opts.xThreshold == null ? 2.4 : opts.xThreshold;
    this.thetaThreshold = opts.thetaThreshold == null
      ? 12 * Math.PI / 180 : opts.thetaThreshold;
    this.maxSteps = opts.maxSteps || 500;
    this.nActions = 2;
    this.actionSpace = { type: 'discrete', n: 2, names: ['left', 'right'] };
    this.observationSpace = {
      type: 'box', shape: [4],
      low: [-this.xThreshold, -Infinity, -this.thetaThreshold, -Infinity],
      high: [this.xThreshold, Infinity, this.thetaThreshold, Infinity],
      labels: ['x', 'xDot', 'theta', 'thetaDot']
    };
    this.state = [0, 0, 0, 0];
    this.steps = 0;
    this.episodeReturn = 0;
    this.done = false;
  }

  CartPole.prototype.reset = function (seed) {
    if (seed != null) this.rng.reseed(seed);
    this.state = [
      this.rng.range(-0.05, 0.05),
      this.rng.range(-0.05, 0.05),
      this.rng.range(-0.05, 0.05),
      this.rng.range(-0.05, 0.05)
    ];
    this.steps = 0;
    this.episodeReturn = 0;
    this.done = false;
    return this.state.slice();
  };

  CartPole.prototype.step = function (action) {
    var x = this.state[0];
    var xDot = this.state[1];
    var theta = this.state[2];
    var thetaDot = this.state[3];
    var force = action === 1 ? this.forceMag : -this.forceMag;
    var cosT = Math.cos(theta);
    var sinT = Math.sin(theta);
    var totalMass = this.massCart + this.massPole;
    var poleMassLength = this.massPole * this.length;
    var temp = (force + poleMassLength * thetaDot * thetaDot * sinT) / totalMass;
    var thetaAcc = (this.gravity * sinT - cosT * temp) /
      (this.length * (4 / 3 - this.massPole * cosT * cosT / totalMass));
    var xAcc = temp - poleMassLength * thetaAcc * cosT / totalMass;
    // Euler 積分（同 Gym 預設）。
    x += this.tau * xDot;
    xDot += this.tau * xAcc;
    theta += this.tau * thetaDot;
    thetaDot += this.tau * thetaAcc;
    this.state = [x, xDot, theta, thetaDot];
    this.steps++;
    var terminated = Math.abs(x) > this.xThreshold ||
      Math.abs(theta) > this.thetaThreshold;
    var truncated = !terminated && this.steps >= this.maxSteps;
    this.done = terminated || truncated;
    var reward = 1;
    this.episodeReturn += reward;
    return {
      state: this.state.slice(), reward: reward, done: this.done,
      truncated: truncated,
      info: {
        terminated: terminated, steps: this.steps,
        episodeReturn: this.episodeReturn
      }
    };
  };

  // 正規化狀態，供神經網路 / 線性近似使用。
  CartPole.prototype.normalize = function (state) {
    var s = state || this.state;
    return [
      clamp(s[0] / this.xThreshold, -2, 2),
      clamp(s[1] / 2.5, -2, 2),
      clamp(s[2] / this.thetaThreshold, -2, 2),
      clamp(s[3] / 2.5, -2, 2)
    ];
  };

  // 離散化編碼（表格型代理用）：各維 bins 等分夾限後混合進位。
  CartPole.prototype.discretize = function (state, bins) {
    var b = bins || [6, 6, 12, 12];
    var ranges = [
      [-this.xThreshold, this.xThreshold],
      [-2.5, 2.5],
      [-this.thetaThreshold, this.thetaThreshold],
      [-2.5, 2.5]
    ];
    var index = 0;
    var mult = 1;
    for (var i = 0; i < 4; i++) {
      var lo = ranges[i][0];
      var hi = ranges[i][1];
      var frac = clamp((state[i] - lo) / (hi - lo), 0, 0.999999);
      index += Math.floor(frac * b[i]) * mult;
      mult *= b[i];
    }
    return index;
  };

  CartPole.prototype.encodeState = function (state) {
    return this.discretize(state);
  };

  CartPole.prototype.renderState = function () {
    return {
      type: 'cartpole', name: this.name,
      x: this.state[0], xDot: this.state[1],
      theta: this.state[2], thetaDot: this.state[3],
      poleLength: this.length * 2,
      xThreshold: this.xThreshold, thetaThreshold: this.thetaThreshold,
      steps: this.steps, episodeReturn: this.episodeReturn, done: this.done
    };
  };

  /* ---------------- MountainCar 登山車 ---------------- */
  // 位置 [-1.2, 0.6]、速度 [-0.07, 0.07]；動作 0 左推 1 不推 2 右推。
  // v += force*a - gravity*cos(3*pos)；到達 pos>=0.5 為目標。
  function MountainCar(opts) {
    opts = opts || {};
    this.name = 'MountainCar';
    this.rng = makeRng(opts.seed == null ? 1 : opts.seed);
    this.minPosition = -1.2;
    this.maxPosition = 0.6;
    this.maxSpeed = 0.07;
    this.goalPosition = opts.goalPosition == null ? 0.5 : opts.goalPosition;
    this.force = opts.force == null ? 0.001 : opts.force;
    this.gravity = opts.gravity == null ? 0.0025 : opts.gravity;
    this.maxSteps = opts.maxSteps || 200;
    this.nActions = 3;
    this.actionSpace = { type: 'discrete', n: 3, names: ['left', 'none', 'right'] };
    this.observationSpace = {
      type: 'box', shape: [2],
      low: [this.minPosition, -this.maxSpeed],
      high: [this.maxPosition, this.maxSpeed],
      labels: ['position', 'velocity']
    };
    this.state = [-0.5, 0];
    this.steps = 0;
    this.episodeReturn = 0;
    this.done = false;
  }

  MountainCar.prototype.reset = function (seed) {
    if (seed != null) this.rng.reseed(seed);
    this.state = [this.rng.range(-0.6, -0.4), 0];
    this.steps = 0;
    this.episodeReturn = 0;
    this.done = false;
    return this.state.slice();
  };

  MountainCar.prototype.step = function (action) {
    var pos = this.state[0];
    var vel = this.state[1];
    var a = clamp(Math.floor(action), 0, 2);
    vel += (a - 1) * this.force - this.gravity * Math.cos(3 * pos);
    vel = clamp(vel, -this.maxSpeed, this.maxSpeed);
    pos += vel;
    pos = clamp(pos, this.minPosition, this.maxPosition);
    if (pos === this.minPosition && vel < 0) vel = 0;
    this.state = [pos, vel];
    this.steps++;
    var terminated = pos >= this.goalPosition;
    var truncated = !terminated && this.steps >= this.maxSteps;
    this.done = terminated || truncated;
    var reward = -1;
    this.episodeReturn += reward;
    return {
      state: this.state.slice(), reward: reward, done: this.done,
      truncated: truncated,
      info: {
        terminated: terminated, reachedGoal: terminated,
        steps: this.steps, episodeReturn: this.episodeReturn
      }
    };
  };

  MountainCar.prototype.height = function (pos) {
    return Math.sin(3 * (pos == null ? this.state[0] : pos)) * 0.45 + 0.55;
  };

  MountainCar.prototype.encodeState = function (state) {
    var pBins = 20;
    var vBins = 20;
    var p = clamp((state[0] - this.minPosition) /
      (this.maxPosition - this.minPosition), 0, 0.999999);
    var v = clamp((state[1] + this.maxSpeed) / (2 * this.maxSpeed), 0, 0.999999);
    return Math.floor(p * pBins) * vBins + Math.floor(v * vBins);
  };

  MountainCar.prototype.renderState = function () {
    var curve = [];
    for (var i = 0; i <= 60; i++) {
      var pos = this.minPosition +
        (this.maxPosition - this.minPosition) * i / 60;
      curve.push({ position: pos, height: this.height(pos) });
    }
    return {
      type: 'mountaincar', name: this.name,
      position: this.state[0], velocity: this.state[1],
      height: this.height(), goalPosition: this.goalPosition,
      curve: curve, steps: this.steps,
      episodeReturn: this.episodeReturn, done: this.done
    };
  };

  /* ---------------- Pendulum-lite 單擺 ---------------- */
  // 狀態 [theta, thetaDot]，theta=0 為直立。動作離散力矩或連續值夾限。
  // thetaDot += (-3g/(2l) sin(theta) + 3/(m l^2) torque) dt
  // 獎勵 = -(theta^2 + 0.1 thetaDot^2 + 0.001 torque^2)，theta 正規化至 [-pi, pi]。
  function Pendulum(opts) {
    opts = opts || {};
    this.name = 'Pendulum-lite';
    this.rng = makeRng(opts.seed == null ? 1 : opts.seed);
    this.g = opts.g == null ? 10 : opts.g;
    this.m = opts.m == null ? 1 : opts.m;
    this.l = opts.l == null ? 1 : opts.l;
    this.dt = opts.dt == null ? 0.05 : opts.dt;
    this.maxTorque = opts.maxTorque == null ? 2 : opts.maxTorque;
    this.maxSpeed = opts.maxSpeed == null ? 8 : opts.maxSpeed;
    this.maxSteps = opts.maxSteps || 200;
    this.torques = opts.torques || [-2, -1, -0.5, 0, 0.5, 1, 2];
    this.continuous = !!opts.continuous;
    this.nActions = this.continuous ? 1 : this.torques.length;
    this.actionSpace = this.continuous
      ? { type: 'box', shape: [1], low: [-this.maxTorque], high: [this.maxTorque] }
      : { type: 'discrete', n: this.torques.length, values: this.torques.slice() };
    this.observationSpace = {
      type: 'box', shape: [2], low: [-Math.PI, -this.maxSpeed],
      high: [Math.PI, this.maxSpeed], labels: ['theta', 'thetaDot']
    };
    this.state = [Math.PI, 0];
    this.steps = 0;
    this.episodeReturn = 0;
    this.done = false;
  }

  Pendulum.prototype._wrapAngle = function (theta) {
    var t = theta;
    while (t > Math.PI) t -= 2 * Math.PI;
    while (t < -Math.PI) t += 2 * Math.PI;
    return t;
  };

  Pendulum.prototype.reset = function (seed) {
    if (seed != null) this.rng.reseed(seed);
    this.state = [this.rng.range(-Math.PI, Math.PI), this.rng.range(-1, 1)];
    this.steps = 0;
    this.episodeReturn = 0;
    this.done = false;
    return this.state.slice();
  };

  Pendulum.prototype.step = function (action) {
    var torque;
    if (this.continuous) {
      torque = clamp(Array.isArray(action) ? action[0] : action,
        -this.maxTorque, this.maxTorque);
    } else {
      torque = this.torques[clamp(Math.floor(action), 0, this.torques.length - 1)];
    }
    var theta = this.state[0];
    var thetaDot = this.state[1];
    var cost = Math.pow(this._wrapAngle(theta), 2) +
      0.1 * thetaDot * thetaDot + 0.001 * torque * torque;
    var newThetaDot = thetaDot +
      (-3 * this.g / (2 * this.l) * Math.sin(theta) +
        3 / (this.m * this.l * this.l) * torque) * this.dt;
    newThetaDot = clamp(newThetaDot, -this.maxSpeed, this.maxSpeed);
    var newTheta = theta + newThetaDot * this.dt;
    this.state = [newTheta, newThetaDot];
    this.steps++;
    var truncated = this.steps >= this.maxSteps;
    this.done = truncated;
    var reward = -cost;
    this.episodeReturn += reward;
    return {
      state: [this._wrapAngle(newTheta), newThetaDot],
      reward: reward, done: this.done, truncated: truncated,
      info: { torque: torque, cost: cost, steps: this.steps }
    };
  };

  Pendulum.prototype.encodeState = function (state) {
    var tBins = 24;
    var dBins = 16;
    var t = clamp((this._wrapAngle(state[0]) + Math.PI) / (2 * Math.PI), 0, 0.999999);
    var d = clamp((state[1] + this.maxSpeed) / (2 * this.maxSpeed), 0, 0.999999);
    return Math.floor(t * tBins) * dBins + Math.floor(d * dBins);
  };

  Pendulum.prototype.renderState = function () {
    var theta = this._wrapAngle(this.state[0]);
    return {
      type: 'pendulum', name: this.name, theta: theta,
      thetaDot: this.state[1], length: this.l,
      tip: { x: this.l * Math.sin(theta), y: this.l * Math.cos(theta) },
      steps: this.steps, episodeReturn: this.episodeReturn, done: this.done
    };
  };

  /* ---------------- Blackjack-lite 二十一點 ---------------- */
  // 無限牌堆（有放回抽牌）。狀態 {playerSum, dealerCard, usableAce}。
  // 動作 0 停牌 (stick)、1 要牌 (hit)。莊家 17 點停牌。
  // 獎勵：勝 +1、平 0、敗 -1；自然 blackjack 勝得 1.5（可關閉）。
  function Blackjack(opts) {
    opts = opts || {};
    this.name = 'Blackjack-lite';
    this.rng = makeRng(opts.seed == null ? 1 : opts.seed);
    this.natural = opts.natural !== false;
    this.maxSteps = 30;
    this.nActions = 2;
    this.actionSpace = { type: 'discrete', n: 2, names: ['stick', 'hit'] };
    this.observationSpace = {
      type: 'tuple', labels: ['playerSum', 'dealerCard', 'usableAce']
    };
    this.playerCards = [];
    this.dealerCards = [];
    this.steps = 0;
    this.episodeReturn = 0;
    this.done = false;
  }

  Blackjack.prototype._drawCard = function () {
    // 1=A, 2..10, J/Q/K 皆為 10。
    var rank = this.rng.int(1, 14);
    return Math.min(rank, 10);
  };

  Blackjack.prototype._handValue = function (cards) {
    var sum = sumOf(cards);
    var aces = 0;
    for (var i = 0; i < cards.length; i++) if (cards[i] === 1) aces++;
    var usableAce = false;
    if (aces > 0 && sum + 10 <= 21) {
      sum += 10;
      usableAce = true;
    }
    return { sum: sum, usableAce: usableAce };
  };

  Blackjack.prototype._state = function () {
    var p = this._handValue(this.playerCards);
    return {
      playerSum: p.sum,
      dealerCard: this.dealerCards[0],
      usableAce: p.usableAce
    };
  };

  Blackjack.prototype.encodeState = function (state) {
    return state.playerSum + '|' + state.dealerCard + '|' + (state.usableAce ? 1 : 0);
  };

  Blackjack.prototype.reset = function (seed) {
    if (seed != null) this.rng.reseed(seed);
    this.playerCards = [this._drawCard(), this._drawCard()];
    this.dealerCards = [this._drawCard(), this._drawCard()];
    this.steps = 0;
    this.episodeReturn = 0;
    this.done = false;
    // 玩家起手 <12 時自動補牌到至少 12（同 Sutton 範例的起始分布處理）。
    while (this._handValue(this.playerCards).sum < 12) {
      this.playerCards.push(this._drawCard());
    }
    return this._state();
  };

  Blackjack.prototype._dealerPlay = function () {
    while (this._handValue(this.dealerCards).sum < 17) {
      this.dealerCards.push(this._drawCard());
    }
    return this._handValue(this.dealerCards).sum;
  };

  Blackjack.prototype._isNatural = function (cards) {
    return cards.length === 2 && this._handValue(cards).sum === 21;
  };

  Blackjack.prototype.step = function (action) {
    this.steps++;
    var reward = 0;
    var done = false;
    var info = { steps: this.steps };
    if (action === 1) {
      this.playerCards.push(this._drawCard());
      var p = this._handValue(this.playerCards);
      if (p.sum > 21) {
        reward = -1;
        done = true;
        info.event = 'bust';
      } else {
        info.event = 'hit';
      }
    } else {
      var playerSum = this._handValue(this.playerCards).sum;
      var dealerSum = this._dealerPlay();
      info.dealerSum = dealerSum;
      info.playerSum = playerSum;
      if (dealerSum > 21 || playerSum > dealerSum) reward = 1;
      else if (playerSum < dealerSum) reward = -1;
      else reward = 0;
      if (reward === 1 && this.natural && this._isNatural(this.playerCards)) {
        reward = 1.5;
        info.event = 'natural';
      } else {
        info.event = reward > 0 ? 'win' : (reward < 0 ? 'lose' : 'draw');
      }
      done = true;
    }
    this.done = done;
    this.episodeReturn += reward;
    info.episodeReturn = this.episodeReturn;
    return {
      state: this._state(), reward: reward, done: done,
      truncated: false, info: info
    };
  };

  Blackjack.prototype.renderState = function () {
    var p = this._handValue(this.playerCards);
    var d = this._handValue(this.dealerCards);
    return {
      type: 'blackjack', name: this.name,
      playerCards: this.playerCards.slice(), playerSum: p.sum,
      usableAce: p.usableAce,
      dealerCards: this.done ? this.dealerCards.slice() : [this.dealerCards[0], null],
      dealerSum: this.done ? d.sum : null,
      steps: this.steps, episodeReturn: this.episodeReturn, done: this.done
    };
  };

  /* ---------------- Taxi-lite 計程車 ---------------- */
  // 5x5 網格、4 個車站 (R/G/Y/B)。狀態：計程車位置、乘客位置
  // （0..3 車站、4 在車上）、目的地車站。共 5*5*5*4=500 狀態。
  // 動作：0 南 1 北 2 東 3 西 4 上車 5 下車。
  // 獎勵：每步 -1、違規上下車 -10、成功送達 +20（終局）。
  // 牆壁採簡化版：若干相鄰格之間不可通行（雙向對稱）。
  function Taxi(opts) {
    opts = opts || {};
    this.name = 'Taxi-lite';
    this.rng = makeRng(opts.seed == null ? 1 : opts.seed);
    this.rows = 5;
    this.cols = 5;
    this.depots = [
      { name: 'R', row: 0, col: 0 },
      { name: 'G', row: 0, col: 4 },
      { name: 'Y', row: 4, col: 0 },
      { name: 'B', row: 4, col: 3 }
    ];
    // 牆：[r1,c1,r2,c2] 相鄰格之間封閉。
    this.wallPairs = opts.wallPairs || [
      [0, 1, 0, 2], [1, 1, 1, 2], [3, 0, 3, 1], [3, 2, 3, 3],
      [4, 0, 4, 1], [4, 2, 4, 3]
    ];
    this._walls = {};
    for (var i = 0; i < this.wallPairs.length; i++) {
      var w = this.wallPairs[i];
      this._walls[w[0] + ',' + w[1] + '>' + w[2] + ',' + w[3]] = true;
      this._walls[w[2] + ',' + w[3] + '>' + w[0] + ',' + w[1]] = true;
    }
    this.maxSteps = opts.maxSteps || 200;
    this.nActions = 6;
    this.nStates = 500;
    this.actionSpace = {
      type: 'discrete', n: 6,
      names: ['south', 'north', 'east', 'west', 'pickup', 'dropoff']
    };
    this.observationSpace = {
      type: 'discrete', n: 500,
      labels: ['taxiRow', 'taxiCol', 'passenger', 'destination']
    };
    this.taxiRow = 0;
    this.taxiCol = 0;
    this.passenger = 0;
    this.destination = 1;
    this.steps = 0;
    this.episodeReturn = 0;
    this.done = false;
  }

  Taxi.prototype.encode = function (row, col, passenger, destination) {
    return ((row * 5 + col) * 5 + passenger) * 4 + destination;
  };

  Taxi.prototype.decode = function (index) {
    var destination = index % 4;
    var rest = Math.floor(index / 4);
    var passenger = rest % 5;
    rest = Math.floor(rest / 5);
    var col = rest % 5;
    var row = Math.floor(rest / 5);
    return {
      taxiRow: row, taxiCol: col,
      passenger: passenger, destination: destination
    };
  };

  Taxi.prototype.encodeState = function (state) {
    if (typeof state === 'number') return state;
    return this.encode(state.taxiRow, state.taxiCol,
      state.passenger, state.destination);
  };

  Taxi.prototype._stateObj = function () {
    return {
      taxiRow: this.taxiRow, taxiCol: this.taxiCol,
      passenger: this.passenger, destination: this.destination
    };
  };

  Taxi.prototype._atDepot = function (row, col) {
    for (var i = 0; i < 4; i++) {
      if (this.depots[i].row === row && this.depots[i].col === col) return i;
    }
    return -1;
  };

  // 確定性轉移核心（step 與 DP 模型共用）。
  Taxi.prototype._transition = function (s, action) {
    var row = s.taxiRow;
    var col = s.taxiCol;
    var passenger = s.passenger;
    var reward = -1;
    var done = false;
    var event = 'move';
    if (action <= 3) {
      var dr = [1, -1, 0, 0][action];
      var dc = [0, 0, 1, -1][action];
      var nr = row + dr;
      var nc = col + dc;
      var blocked = nr < 0 || nc < 0 || nr >= 5 || nc >= 5 ||
        this._walls[row + ',' + col + '>' + nr + ',' + nc];
      if (!blocked) {
        row = nr;
        col = nc;
      } else {
        event = 'blocked';
      }
    } else if (action === 4) {
      var depot = this._atDepot(row, col);
      if (passenger < 4 && depot === passenger) {
        passenger = 4;
        event = 'pickup';
      } else {
        reward = -10;
        event = 'illegal-pickup';
      }
    } else if (action === 5) {
      var depot2 = this._atDepot(row, col);
      if (passenger === 4 && depot2 === s.destination) {
        passenger = depot2;
        reward = 20;
        done = true;
        event = 'dropoff-success';
      } else if (passenger === 4 && depot2 >= 0) {
        passenger = depot2;
        event = 'dropoff-wrong-depot';
      } else {
        reward = -10;
        event = 'illegal-dropoff';
      }
    }
    return {
      state: {
        taxiRow: row, taxiCol: col,
        passenger: passenger, destination: s.destination
      },
      reward: reward, done: done, event: event
    };
  };

  Taxi.prototype.transitions = function (stateIndex, action) {
    var s = this.decode(stateIndex);
    // 乘客已在目的地車站視為終局吸收態。
    if (s.passenger === s.destination) {
      return [{ prob: 1, nextState: stateIndex, reward: 0, done: true }];
    }
    var res = this._transition(s, action);
    return [{
      prob: 1, nextState: this.encodeState(res.state),
      reward: res.reward, done: res.done
    }];
  };

  Taxi.prototype.isTerminalState = function (stateIndex) {
    var s = this.decode(stateIndex);
    return s.passenger === s.destination;
  };

  Taxi.prototype.reset = function (seed) {
    if (seed != null) this.rng.reseed(seed);
    this.taxiRow = this.rng.int(5);
    this.taxiCol = this.rng.int(5);
    this.passenger = this.rng.int(4);
    do {
      this.destination = this.rng.int(4);
    } while (this.destination === this.passenger);
    this.steps = 0;
    this.episodeReturn = 0;
    this.done = false;
    return this._stateObj();
  };

  Taxi.prototype.step = function (action) {
    var a = clamp(Math.floor(action), 0, 5);
    var res = this._transition(this._stateObj(), a);
    this.taxiRow = res.state.taxiRow;
    this.taxiCol = res.state.taxiCol;
    this.passenger = res.state.passenger;
    this.steps++;
    this.episodeReturn += res.reward;
    var truncated = !res.done && this.steps >= this.maxSteps;
    this.done = res.done || truncated;
    return {
      state: this._stateObj(), reward: res.reward, done: this.done,
      truncated: truncated,
      info: {
        event: res.event, steps: this.steps,
        episodeReturn: this.episodeReturn
      }
    };
  };

  Taxi.prototype.renderState = function () {
    var grid = [];
    for (var r = 0; r < 5; r++) {
      var rowArr = [];
      for (var c = 0; c < 5; c++) {
        var depot = this._atDepot(r, c);
        rowArr.push({
          row: r, col: c,
          depot: depot >= 0 ? this.depots[depot].name : null,
          taxi: r === this.taxiRow && c === this.taxiCol,
          passengerHere: depot >= 0 && this.passenger === depot,
          destination: depot === this.destination
        });
      }
      grid.push(rowArr);
    }
    return {
      type: 'taxi', name: this.name, grid: grid,
      taxi: [this.taxiRow, this.taxiCol],
      passenger: this.passenger, destination: this.destination,
      depots: this.depots, wallPairs: this.wallPairs,
      steps: this.steps, episodeReturn: this.episodeReturn, done: this.done
    };
  };

  /* ---------------- MultiArmedBandit 多臂老虎機 ---------------- */
  // opts: means（高斯平均）或 probs（Bernoulli 機率）、std、
  //       nonstationary（每步平均隨機漫步的 sigma）或 drift、
  //       abruptEvery / abruptShift（週期性突變）、seed。
  function MultiArmedBandit(opts) {
    opts = opts || {};
    this.name = 'MultiArmedBandit';
    this.rng = makeRng(opts.seed == null ? 1 : opts.seed);
    this.bernoulli = !!opts.probs;
    if (opts.probs) {
      this.means = opts.probs.slice();
    } else if (opts.means) {
      this.means = opts.means.slice();
    } else {
      var k = opts.arms || 10;
      this.means = [];
      for (var i = 0; i < k; i++) this.means.push(this.rng.gaussian(0, 1));
    }
    this.initialMeans = this.means.slice();
    this.std = opts.std == null ? 1 : opts.std;
    this.driftSigma = opts.nonstationary
      ? (typeof opts.nonstationary === 'number' ? opts.nonstationary : 0.01)
      : (opts.drift || 0);
    this.abruptEvery = opts.abruptEvery || 0;
    this.abruptShift = opts.abruptShift == null ? 1 : opts.abruptShift;
    this.nActions = this.means.length;
    this.arms = this.means.length;
    this.actionSpace = { type: 'discrete', n: this.means.length };
    this.observationSpace = { type: 'none', shape: [] };
    this.maxSteps = opts.maxSteps || Infinity;
    this.steps = 0;
    this.totalReward = 0;
    this.cumulativeRegret = 0;
    this.pullCounts = zeros(this.means.length);
    this.done = false;
  }

  MultiArmedBandit.prototype.bestArm = function () {
    return argmax(this.means);
  };

  MultiArmedBandit.prototype.optimalMean = function () {
    return maxOf(this.means);
  };

  MultiArmedBandit.prototype.reset = function (seed) {
    if (seed != null) this.rng.reseed(seed);
    this.means = this.initialMeans.slice();
    this.steps = 0;
    this.totalReward = 0;
    this.cumulativeRegret = 0;
    this.pullCounts = zeros(this.means.length);
    this.done = false;
    return 0;
  };

  MultiArmedBandit.prototype.step = function (arm) {
    var a = clamp(Math.floor(arm), 0, this.means.length - 1);
    var optimal = this.optimalMean();
    var regret = optimal - this.means[a];
    var reward = this.bernoulli
      ? this.rng.bernoulli(clamp(this.means[a], 0, 1))
      : this.rng.gaussian(this.means[a], this.std);
    this.steps++;
    this.totalReward += reward;
    this.cumulativeRegret += regret;
    this.pullCounts[a]++;
    // 非平穩：平均隨機漫步 / 週期突變。
    if (this.driftSigma > 0) {
      for (var i = 0; i < this.means.length; i++) {
        this.means[i] += this.rng.gaussian(0, this.driftSigma);
        if (this.bernoulli) this.means[i] = clamp(this.means[i], 0.01, 0.99);
      }
    }
    if (this.abruptEvery > 0 && this.steps % this.abruptEvery === 0) {
      var idx = this.rng.int(this.means.length);
      this.means[idx] += this.rng.gaussian(0, this.abruptShift);
      if (this.bernoulli) this.means[idx] = clamp(this.means[idx], 0.01, 0.99);
    }
    this.done = this.steps >= this.maxSteps;
    return {
      state: 0, reward: reward, done: this.done, truncated: false,
      info: {
        arm: a, regret: regret, cumulativeRegret: this.cumulativeRegret,
        optimalArm: this.bestArm(), steps: this.steps,
        totalReward: this.totalReward
      }
    };
  };

  MultiArmedBandit.prototype.encodeState = function () { return 0; };

  MultiArmedBandit.prototype.renderState = function () {
    var best = this.bestArm();
    return {
      type: 'bandit', name: this.name, bernoulli: this.bernoulli,
      arms: this.means.map(function (m, i) {
        return { index: i, mean: m, pulls: this.pullCounts[i], optimal: i === best };
      }, this),
      steps: this.steps, totalReward: this.totalReward,
      cumulativeRegret: this.cumulativeRegret, done: this.done
    };
  };

  /* ---------------- Snake-lite 貪食蛇 ---------------- */
  // 網格蛇：動作 0 上 1 右 2 下 3 左（不可直接反向）。
  // 吃食物 +10 並變長、撞牆/撞身 -10 終局、每步 -0.01 鼓勵效率。
  // encodeState 提供 11-bit 特徵狀態供表格型代理學習：
  // 前/左/右危險、目前方向 one-hot(4)、食物相對方向(4)。
  function SnakeLite(opts) {
    opts = opts || {};
    this.name = 'Snake-lite';
    this.rng = makeRng(opts.seed == null ? 1 : opts.seed);
    this.rows = opts.rows || 10;
    this.cols = opts.cols || 10;
    this.maxSteps = opts.maxSteps || 500;
    this.foodReward = opts.foodReward == null ? 10 : opts.foodReward;
    this.deathReward = opts.deathReward == null ? -10 : opts.deathReward;
    this.stepReward = opts.stepReward == null ? -0.01 : opts.stepReward;
    this.nActions = 4;
    this.actionSpace = { type: 'discrete', n: 4, names: ['up', 'right', 'down', 'left'] };
    this.observationSpace = { type: 'grid', rows: this.rows, cols: this.cols };
    this.snake = [];
    this.food = [0, 0];
    this.direction = 1;
    this.steps = 0;
    this.score = 0;
    this.episodeReturn = 0;
    this.done = false;
  }

  SnakeLite.prototype._placeFood = function () {
    var occupied = {};
    this.snake.forEach(function (seg) { occupied[seg[0] + ',' + seg[1]] = true; });
    var empties = [];
    for (var r = 0; r < this.rows; r++) {
      for (var c = 0; c < this.cols; c++) {
        if (!occupied[r + ',' + c]) empties.push([r, c]);
      }
    }
    if (empties.length === 0) return false;
    this.food = this.rng.choice(empties).slice();
    return true;
  };

  SnakeLite.prototype.reset = function (seed) {
    if (seed != null) this.rng.reseed(seed);
    var midR = Math.floor(this.rows / 2);
    var midC = Math.floor(this.cols / 2);
    this.snake = [[midR, midC], [midR, midC - 1], [midR, midC - 2]];
    this.direction = 1;
    this.steps = 0;
    this.score = 0;
    this.episodeReturn = 0;
    this.done = false;
    this._placeFood();
    return this._state();
  };

  SnakeLite.prototype._state = function () {
    return {
      snake: this.snake.map(function (s) { return s.slice(); }),
      food: this.food.slice(),
      direction: this.direction,
      score: this.score
    };
  };

  SnakeLite.prototype._isDanger = function (r, c) {
    if (r < 0 || c < 0 || r >= this.rows || c >= this.cols) return true;
    for (var i = 0; i < this.snake.length - 1; i++) {
      if (this.snake[i][0] === r && this.snake[i][1] === c) return true;
    }
    return false;
  };

  // 11-bit 特徵編碼（經典貪食蛇 DQN 教學特徵）。
  SnakeLite.prototype.encodeState = function (state) {
    var s = state || this._state();
    var head = s.snake[0];
    var dir = s.direction;
    var straight = DIR[dir];
    var right = DIR[(dir + 1) % 4];
    var left = DIR[(dir + 3) % 4];
    var bits = [
      this._isDanger(head[0] + straight.dr, head[1] + straight.dc) ? 1 : 0,
      this._isDanger(head[0] + right.dr, head[1] + right.dc) ? 1 : 0,
      this._isDanger(head[0] + left.dr, head[1] + left.dc) ? 1 : 0,
      dir === 0 ? 1 : 0, dir === 1 ? 1 : 0, dir === 2 ? 1 : 0, dir === 3 ? 1 : 0,
      s.food[1] < head[1] ? 1 : 0,
      s.food[1] > head[1] ? 1 : 0,
      s.food[0] < head[0] ? 1 : 0,
      s.food[0] > head[0] ? 1 : 0
    ];
    var code = 0;
    for (var i = 0; i < bits.length; i++) code = code * 2 + bits[i];
    return code;
  };

  SnakeLite.prototype.step = function (action) {
    var a = clamp(Math.floor(action), 0, 3);
    // 禁止直接反向（長度 > 1 時忽略反向指令、維持原方向）。
    if (this.snake.length > 1 && a === (this.direction + 2) % 4) {
      a = this.direction;
    }
    this.direction = a;
    var head = this.snake[0];
    var nr = head[0] + DIR[a].dr;
    var nc = head[1] + DIR[a].dc;
    this.steps++;
    var reward = this.stepReward;
    var done = false;
    var event = 'move';
    var hitsBody = false;
    var eating = nr === this.food[0] && nc === this.food[1];
    var bodyToCheck = eating ? this.snake.length : this.snake.length - 1;
    for (var i = 0; i < bodyToCheck; i++) {
      if (this.snake[i][0] === nr && this.snake[i][1] === nc) hitsBody = true;
    }
    if (nr < 0 || nc < 0 || nr >= this.rows || nc >= this.cols || hitsBody) {
      reward = this.deathReward;
      done = true;
      event = 'death';
    } else {
      this.snake.unshift([nr, nc]);
      if (eating) {
        reward = this.foodReward;
        this.score++;
        event = 'food';
        if (!this._placeFood()) {
          done = true;
          event = 'win';
        }
      } else {
        this.snake.pop();
      }
    }
    var truncated = !done && this.steps >= this.maxSteps;
    this.done = done || truncated;
    this.episodeReturn += reward;
    return {
      state: this._state(), reward: reward, done: this.done,
      truncated: truncated,
      info: {
        event: event, score: this.score, length: this.snake.length,
        steps: this.steps, episodeReturn: this.episodeReturn
      }
    };
  };

  SnakeLite.prototype.renderState = function () {
    var grid = [];
    for (var r = 0; r < this.rows; r++) {
      var row = [];
      for (var c = 0; c < this.cols; c++) {
        row.push({ row: r, col: c, type: 'empty' });
      }
      grid.push(row);
    }
    grid[this.food[0]][this.food[1]].type = 'food';
    for (var i = this.snake.length - 1; i >= 0; i--) {
      var seg = this.snake[i];
      grid[seg[0]][seg[1]].type = i === 0 ? 'snake-head' : 'snake-body';
    }
    return {
      type: 'snake', name: this.name, rows: this.rows, cols: this.cols,
      grid: grid, snake: this.snake.map(function (s) { return s.slice(); }),
      food: this.food.slice(), direction: this.direction,
      score: this.score, steps: this.steps,
      episodeReturn: this.episodeReturn, done: this.done
    };
  };

  /* ============================================================
     表格型代理
     共通介面：act(state, explore) / greedyAction(state) /
     update(state, action, reward, nextState, done, nextAction?) /
     endEpisode() / currentEpsilon()
     ============================================================ */

  function QTable(nActions, initValue) {
    this.nActions = nActions;
    this.initValue = initValue || 0;
    this.table = {};   // key -> Float 陣列
    this.counts = {};  // key -> 各動作造訪次數
  }

  QTable.prototype.row = function (key) {
    var row = this.table[key];
    if (!row) {
      row = filled(this.nActions, this.initValue);
      this.table[key] = row;
      this.counts[key] = zeros(this.nActions);
    }
    return row;
  };

  QTable.prototype.get = function (key, action) {
    var row = this.table[key];
    return row ? row[action] : this.initValue;
  };

  QTable.prototype.set = function (key, action, value) {
    this.row(key)[action] = value;
  };

  QTable.prototype.values = function (key) {
    var row = this.table[key];
    return row ? row.slice() : filled(this.nActions, this.initValue);
  };

  QTable.prototype.max = function (key) {
    return maxOf(this.values(key));
  };

  QTable.prototype.argMax = function (key, rng) {
    var vals = this.values(key);
    var best = maxOf(vals);
    var ties = [];
    for (var i = 0; i < vals.length; i++) {
      if (vals[i] >= best - 1e-12) ties.push(i);
    }
    if (rng && ties.length > 1) return rng.choice(ties);
    return ties[0];
  };

  QTable.prototype.bumpCount = function (key, action) {
    this.row(key);
    this.counts[key][action]++;
    return this.counts[key][action];
  };

  QTable.prototype.visitCount = function (key, action) {
    var c = this.counts[key];
    if (!c) return 0;
    return action == null ? sumOf(c) : c[action];
  };

  QTable.prototype.size = function () {
    return Object.keys(this.table).length;
  };

  QTable.prototype.greedyPolicy = function () {
    var policy = {};
    for (var key in this.table) {
      if (Object.prototype.hasOwnProperty.call(this.table, key)) {
        policy[key] = argmax(this.table[key]);
      }
    }
    return policy;
  };

  QTable.prototype.stateValues = function () {
    var values = {};
    for (var key in this.table) {
      if (Object.prototype.hasOwnProperty.call(this.table, key)) {
        values[key] = maxOf(this.table[key]);
      }
    }
    return values;
  };

  QTable.prototype.toJSON = function () {
    return {
      nActions: this.nActions, initValue: this.initValue,
      table: this.table, counts: this.counts
    };
  };

  QTable.fromJSON = function (json) {
    var q = new QTable(json.nActions, json.initValue);
    q.table = json.table || {};
    q.counts = json.counts || {};
    return q;
  };

  // 代理基底：epsilon 排程、編碼、epsilon-greedy 選動作。
  function TabularAgentBase(opts) {
    opts = opts || {};
    this.name = opts.name || 'TabularAgent';
    this.nActions = opts.nActions || 4;
    this.alpha = opts.alpha == null ? 0.1 : opts.alpha;
    this.gamma = opts.gamma == null ? 0.99 : opts.gamma;
    this.rng = makeRng(opts.seed == null ? 1 : opts.seed);
    this.encode = opts.encode || defaultEncode;
    if (opts.env && opts.env.encodeState) {
      var envRef = opts.env;
      this.encode = function (s) { return envRef.encodeState(s); };
      if (!opts.nActions) this.nActions = envRef.nActions;
    }
    this.epsilonSchedule = makeSchedule(
      opts.epsilon == null ? 0.1 : opts.epsilon, 0.1);
    this.epsilonDecay = opts.epsilonDecay || 'episode';
    this._epsT = 0;
    this.episodes = 0;
    this.totalSteps = 0;
    this.q = new QTable(this.nActions, opts.initValue || 0);
  }

  TabularAgentBase.prototype.currentEpsilon = function () {
    return clamp(this.epsilonSchedule(this._epsT), 0, 1);
  };

  TabularAgentBase.prototype.greedyAction = function (state) {
    return this.q.argMax(this.encode(state), this.rng);
  };

  TabularAgentBase.prototype.actionValues = function (state) {
    return this.q.values(this.encode(state));
  };

  TabularAgentBase.prototype.stateValue = function (state) {
    return this.q.max(this.encode(state));
  };

  // epsilon-greedy 行為機率向量。
  TabularAgentBase.prototype.actionProbabilities = function (state, epsilon) {
    var eps = epsilon == null ? this.currentEpsilon() : epsilon;
    var greedy = this.q.argMax(this.encode(state));
    var probs = filled(this.nActions, eps / this.nActions);
    probs[greedy] += 1 - eps;
    return probs;
  };

  TabularAgentBase.prototype.act = function (state, explore) {
    if (this.epsilonDecay === 'step') this._epsT++;
    this.totalSteps++;
    if (explore === false) return this.greedyAction(state);
    if (this.rng.next() < this.currentEpsilon()) {
      return this.rng.int(this.nActions);
    }
    return this.greedyAction(state);
  };

  TabularAgentBase.prototype.selectAction = function (state, explore) {
    return this.act(state, explore);
  };

  TabularAgentBase.prototype.endEpisode = function () {
    this.episodes++;
    if (this.epsilonDecay === 'episode') this._epsT++;
  };

  TabularAgentBase.prototype.reset = function () {
    this.q = new QTable(this.nActions, this.q.initValue);
    this._epsT = 0;
    this.episodes = 0;
    this.totalSteps = 0;
  };

  function inherit(child, parent) {
    child.prototype = Object.create(parent.prototype);
    child.prototype.constructor = child;
  }

  /* ---------------- Q-Learning（off-policy TD） ---------------- */
  function QLearningAgent(opts) {
    TabularAgentBase.call(this, opts);
    this.name = 'Q-Learning';
  }
  inherit(QLearningAgent, TabularAgentBase);

  QLearningAgent.prototype.update = function (state, action, reward, nextState, done) {
    var key = this.encode(state);
    var nextKey = this.encode(nextState);
    var current = this.q.get(key, action);
    var target = reward + (done ? 0 : this.gamma * this.q.max(nextKey));
    var tdError = target - current;
    this.q.set(key, action, current + this.alpha * tdError);
    this.q.bumpCount(key, action);
    return tdError;
  };

  /* ---------------- SARSA（on-policy TD） ---------------- */
  // update 需要 nextAction；未提供時以 epsilon-greedy 自行抽樣（近似）。
  function SarsaAgent(opts) {
    TabularAgentBase.call(this, opts);
    this.name = 'SARSA';
  }
  inherit(SarsaAgent, TabularAgentBase);

  SarsaAgent.prototype.update = function (state, action, reward, nextState, done, nextAction) {
    var key = this.encode(state);
    var nextKey = this.encode(nextState);
    var current = this.q.get(key, action);
    var na = nextAction;
    if (na == null && !done) na = this.act(nextState, true);
    var target = reward + (done ? 0 : this.gamma * this.q.get(nextKey, na));
    var tdError = target - current;
    this.q.set(key, action, current + this.alpha * tdError);
    this.q.bumpCount(key, action);
    return tdError;
  };

  /* ---------------- Expected SARSA ---------------- */
  function ExpectedSarsaAgent(opts) {
    TabularAgentBase.call(this, opts);
    this.name = 'Expected SARSA';
  }
  inherit(ExpectedSarsaAgent, TabularAgentBase);

  ExpectedSarsaAgent.prototype.update = function (state, action, reward, nextState, done) {
    var key = this.encode(state);
    var nextKey = this.encode(nextState);
    var current = this.q.get(key, action);
    var expected = 0;
    if (!done) {
      var probs = this.actionProbabilities(nextState);
      var vals = this.q.values(nextKey);
      for (var i = 0; i < this.nActions; i++) expected += probs[i] * vals[i];
    }
    var target = reward + this.gamma * expected;
    var tdError = target - current;
    this.q.set(key, action, current + this.alpha * tdError);
    this.q.bumpCount(key, action);
    return tdError;
  };

  /* ---------------- Double Q-Learning ---------------- */
  // 兩張 Q 表互相評估，抑制最大化偏差；行為依兩表之和。
  function DoubleQLearningAgent(opts) {
    TabularAgentBase.call(this, opts);
    this.name = 'Double Q-Learning';
    this.qA = this.q;
    this.qB = new QTable(this.nActions, (opts && opts.initValue) || 0);
  }
  inherit(DoubleQLearningAgent, TabularAgentBase);

  DoubleQLearningAgent.prototype.actionValues = function (state) {
    var key = this.encode(state);
    var a = this.qA.values(key);
    var b = this.qB.values(key);
    var out = new Array(this.nActions);
    for (var i = 0; i < this.nActions; i++) out[i] = a[i] + b[i];
    return out;
  };

  DoubleQLearningAgent.prototype.greedyAction = function (state) {
    return argmax(this.actionValues(state));
  };

  DoubleQLearningAgent.prototype.update = function (state, action, reward, nextState, done) {
    var key = this.encode(state);
    var nextKey = this.encode(nextState);
    var updateA = this.rng.next() < 0.5;
    var qSelf = updateA ? this.qA : this.qB;
    var qOther = updateA ? this.qB : this.qA;
    var current = qSelf.get(key, action);
    var target = reward;
    if (!done) {
      var bestNext = qSelf.argMax(nextKey);
      target += this.gamma * qOther.get(nextKey, bestNext);
    }
    var tdError = target - current;
    qSelf.set(key, action, current + this.alpha * tdError);
    qSelf.bumpCount(key, action);
    return tdError;
  };

  DoubleQLearningAgent.prototype.reset = function () {
    TabularAgentBase.prototype.reset.call(this);
    this.qA = this.q;
    this.qB = new QTable(this.nActions, this.q.initValue);
  };

  /* ---------------- Monte Carlo 控制 ---------------- */
  // 每回合結束以實際回報更新；firstVisit 或 everyVisit；
  // alpha 為 null 時用增量平均（1/N）。
  function MonteCarloAgent(opts) {
    opts = opts || {};
    TabularAgentBase.call(this, opts);
    this.name = 'Monte Carlo';
    this.firstVisit = opts.firstVisit !== false;
    this.useAlpha = opts.alpha != null;
    this._episode = [];
  }
  inherit(MonteCarloAgent, TabularAgentBase);

  MonteCarloAgent.prototype.update = function (state, action, reward, nextState, done) {
    this._episode.push({
      key: this.encode(state), action: action, reward: reward
    });
    if (done) this._flushEpisode();
    return 0;
  };

  MonteCarloAgent.prototype._flushEpisode = function () {
    var ep = this._episode;
    if (ep.length === 0) return;
    var returns = discountedReturns(
      ep.map(function (e) { return e.reward; }), this.gamma);
    var seen = {};
    for (var i = 0; i < ep.length; i++) {
      var saKey = ep[i].key + '|' + ep[i].action;
      if (this.firstVisit && seen[saKey]) continue;
      seen[saKey] = true;
      var current = this.q.get(ep[i].key, ep[i].action);
      var n = this.q.bumpCount(ep[i].key, ep[i].action);
      var stepSize = this.useAlpha ? this.alpha : 1 / n;
      this.q.set(ep[i].key, ep[i].action,
        current + stepSize * (returns[i] - current));
    }
    this._episode = [];
  };

  MonteCarloAgent.prototype.endEpisode = function () {
    this._flushEpisode();
    TabularAgentBase.prototype.endEpisode.call(this);
  };

  /* ---------------- TD(0) 預測（策略評估） ---------------- */
  // 給定 policy(state)->action 或機率向量，估計 V^pi；可選 TD(lambda) 痕跡。
  function TD0Agent(opts) {
    opts = opts || {};
    this.name = 'TD(0)';
    this.alpha = opts.alpha == null ? 0.1 : opts.alpha;
    this.gamma = opts.gamma == null ? 0.99 : opts.gamma;
    this.lambda = opts.lambda || 0;
    this.policy = opts.policy || null;
    this.encode = opts.encode || defaultEncode;
    if (opts.env && opts.env.encodeState) {
      var envRef = opts.env;
      this.encode = function (s) { return envRef.encodeState(s); };
    }
    this.rng = makeRng(opts.seed == null ? 1 : opts.seed);
    this.V = {};
    this.counts = {};
    this.traces = {};
    this.episodes = 0;
  }

  TD0Agent.prototype.value = function (state) {
    var v = this.V[this.encode(state)];
    return v == null ? 0 : v;
  };

  TD0Agent.prototype.act = function (state) {
    if (!this.policy) return 0;
    var p = this.policy(state);
    if (Array.isArray(p)) return this.rng.weightedIndex(p);
    return p;
  };

  TD0Agent.prototype.update = function (state, action, reward, nextState, done) {
    var key = this.encode(state);
    var nextKey = this.encode(nextState);
    var current = this.V[key] || 0;
    var nextValue = done ? 0 : (this.V[nextKey] || 0);
    var tdError = reward + this.gamma * nextValue - current;
    this.counts[key] = (this.counts[key] || 0) + 1;
    if (this.lambda > 0) {
      this.traces[key] = (this.traces[key] || 0) + 1;
      for (var k in this.traces) {
        if (!Object.prototype.hasOwnProperty.call(this.traces, k)) continue;
        this.V[k] = (this.V[k] || 0) + this.alpha * tdError * this.traces[k];
        this.traces[k] *= this.gamma * this.lambda * (done ? 0 : 1);
        if (Math.abs(this.traces[k]) < 1e-6) delete this.traces[k];
      }
    } else {
      this.V[key] = current + this.alpha * tdError;
    }
    if (done) this.traces = {};
    return tdError;
  };

  TD0Agent.prototype.endEpisode = function () {
    this.episodes++;
    this.traces = {};
  };

  /* ---------------- n-step SARSA ---------------- */
  function NStepSarsaAgent(opts) {
    opts = opts || {};
    TabularAgentBase.call(this, opts);
    this.name = 'n-step SARSA';
    this.n = opts.n || 4;
    this._buffer = [];
  }
  inherit(NStepSarsaAgent, TabularAgentBase);

  NStepSarsaAgent.prototype.update = function (state, action, reward, nextState, done, nextAction) {
    this._buffer.push({
      key: this.encode(state), action: action, reward: reward,
      nextKey: this.encode(nextState), done: done, nextAction: nextAction
    });
    if (this._buffer.length >= this.n || done) this._flush(done);
    return 0;
  };

  NStepSarsaAgent.prototype._flush = function (terminal) {
    while (this._buffer.length > 0 &&
      (terminal || this._buffer.length >= this.n)) {
      var first = this._buffer[0];
      var target = 0;
      var discount = 1;
      var steps = Math.min(this.n, this._buffer.length);
      for (var i = 0; i < steps; i++) {
        target += discount * this._buffer[i].reward;
        discount *= this.gamma;
        if (this._buffer[i].done) break;
      }
      var last = this._buffer[steps - 1];
      if (!last.done && last.nextAction != null) {
        target += discount * this.q.get(last.nextKey, last.nextAction);
      }
      var current = this.q.get(first.key, first.action);
      this.q.set(first.key, first.action,
        current + this.alpha * (target - current));
      this.q.bumpCount(first.key, first.action);
      this._buffer.shift();
      if (!terminal) break;
    }
    if (terminal) this._buffer = [];
  };

  NStepSarsaAgent.prototype.endEpisode = function () {
    this._flush(true);
    TabularAgentBase.prototype.endEpisode.call(this);
  };

  /* ============================================================
     動態規劃（需要環境模型 transitions）
     model: {nStates, nActions, transitions(s,a), isTerminalState(s)}
     ============================================================ */

  function checkModel(model) {
    if (!model || typeof model.transitions !== 'function' ||
      !model.nStates || !model.nActions) {
      throw new Error('動態規劃需要具備 transitions/nStates/nActions 的模型');
    }
  }

  function isTerminal(model, s) {
    return typeof model.isTerminalState === 'function'
      ? model.isTerminalState(s) : false;
  }

  // Q(s,a) = sum_s' p [r + gamma V(s')]（終局不 bootstrap）。
  function actionValueFromV(model, V, s, a, gamma) {
    var trans = model.transitions(s, a);
    var q = 0;
    for (var i = 0; i < trans.length; i++) {
      var t = trans[i];
      q += t.prob * (t.reward + (t.done ? 0 : gamma * V[t.nextState]));
    }
    return q;
  }

  function greedyPolicyFromV(model, V, gamma) {
    checkModel(model);
    var policy = new Array(model.nStates);
    for (var s = 0; s < model.nStates; s++) {
      if (isTerminal(model, s)) {
        policy[s] = 0;
        continue;
      }
      var bestAction = 0;
      var bestQ = -Infinity;
      for (var a = 0; a < model.nActions; a++) {
        var q = actionValueFromV(model, V, s, a, gamma);
        if (q > bestQ) {
          bestQ = q;
          bestAction = a;
        }
      }
      policy[s] = bestAction;
    }
    return policy;
  }

  // 價值迭代：回傳 {V, policy, iterations, delta, gamma}。
  function valueIteration(model, opts) {
    checkModel(model);
    opts = opts || {};
    var gamma = opts.gamma == null ? 0.99 : opts.gamma;
    var theta = opts.theta == null ? 1e-8 : opts.theta;
    var maxIter = opts.maxIterations || 10000;
    var V = opts.initialV ? opts.initialV.slice() : zeros(model.nStates);
    var delta = Infinity;
    var iter = 0;
    while (delta > theta && iter < maxIter) {
      delta = 0;
      var newV = V.slice();
      for (var s = 0; s < model.nStates; s++) {
        if (isTerminal(model, s)) {
          newV[s] = 0;
          continue;
        }
        var best = -Infinity;
        for (var a = 0; a < model.nActions; a++) {
          var q = actionValueFromV(model, V, s, a, gamma);
          if (q > best) best = q;
        }
        newV[s] = best;
        var change = Math.abs(best - V[s]);
        if (change > delta) delta = change;
      }
      V = newV;
      iter++;
    }
    return {
      V: V, policy: greedyPolicyFromV(model, V, gamma),
      iterations: iter, delta: delta, gamma: gamma
    };
  }

  // 策略評估：policy 為陣列（確定性）或函式 s->機率向量。
  function policyEvaluation(model, policy, opts) {
    checkModel(model);
    opts = opts || {};
    var gamma = opts.gamma == null ? 0.99 : opts.gamma;
    var theta = opts.theta == null ? 1e-8 : opts.theta;
    var maxIter = opts.maxIterations || 10000;
    var V = opts.initialV ? opts.initialV.slice() : zeros(model.nStates);
    var delta = Infinity;
    var iter = 0;
    while (delta > theta && iter < maxIter) {
      delta = 0;
      var newV = V.slice();
      for (var s = 0; s < model.nStates; s++) {
        if (isTerminal(model, s)) {
          newV[s] = 0;
          continue;
        }
        var value = 0;
        if (typeof policy === 'function') {
          var probs = policy(s);
          for (var a = 0; a < model.nActions; a++) {
            if (probs[a] > 0) {
              value += probs[a] * actionValueFromV(model, V, s, a, gamma);
            }
          }
        } else {
          value = actionValueFromV(model, V, s, policy[s], gamma);
        }
        newV[s] = value;
        var change = Math.abs(value - V[s]);
        if (change > delta) delta = change;
      }
      V = newV;
      iter++;
    }
    return { V: V, iterations: iter, delta: delta, gamma: gamma };
  }

  function policyImprovement(model, V, opts) {
    var gamma = (opts && opts.gamma != null) ? opts.gamma : 0.99;
    return greedyPolicyFromV(model, V, gamma);
  }

  // 策略迭代：評估與改進交替至策略穩定。
  function policyIteration(model, opts) {
    checkModel(model);
    opts = opts || {};
    var gamma = opts.gamma == null ? 0.99 : opts.gamma;
    var maxRounds = opts.maxRounds || 1000;
    var policy = opts.initialPolicy
      ? opts.initialPolicy.slice() : zeros(model.nStates);
    var V = zeros(model.nStates);
    var rounds = 0;
    var stable = false;
    while (!stable && rounds < maxRounds) {
      var evalResult = policyEvaluation(model, policy, {
        gamma: gamma, theta: opts.theta, initialV: V
      });
      V = evalResult.V;
      var newPolicy = greedyPolicyFromV(model, V, gamma);
      stable = true;
      for (var s = 0; s < model.nStates; s++) {
        if (newPolicy[s] !== policy[s]) {
          stable = false;
          break;
        }
      }
      policy = newPolicy;
      rounds++;
    }
    return { V: V, policy: policy, rounds: rounds, gamma: gamma };
  }

  // 修改版策略迭代：每輪只做 k 次評估掃描。
  function modifiedPolicyIteration(model, opts) {
    checkModel(model);
    opts = opts || {};
    var gamma = opts.gamma == null ? 0.99 : opts.gamma;
    var evalSweeps = opts.evalSweeps || 5;
    var maxRounds = opts.maxRounds || 1000;
    var V = zeros(model.nStates);
    var policy = zeros(model.nStates);
    var rounds = 0;
    var stable = false;
    while (!stable && rounds < maxRounds) {
      for (var k = 0; k < evalSweeps; k++) {
        var newV = V.slice();
        for (var s = 0; s < model.nStates; s++) {
          if (isTerminal(model, s)) continue;
          newV[s] = actionValueFromV(model, V, s, policy[s], gamma);
        }
        V = newV;
      }
      var newPolicy = greedyPolicyFromV(model, V, gamma);
      stable = newPolicy.every(function (a, i) { return a === policy[i]; });
      policy = newPolicy;
      rounds++;
    }
    return { V: V, policy: policy, rounds: rounds, gamma: gamma };
  }

  /* ============================================================
     函數近似：Tile Coding / RBF / Fourier + 線性 Q 學習
     ============================================================ */

  // Tile Coding：多層偏移的粗編碼。ranges=[[lo,hi],...]，
  // tilesPerDim 每維格數（數字或陣列），numTilings 層數。
  // features(state) 回傳啟動的特徵索引陣列（每層一個）。
  function TileCoder(opts) {
    opts = opts || {};
    this.ranges = opts.ranges || [[-1.2, 0.6], [-0.07, 0.07]];
    this.dims = this.ranges.length;
    this.numTilings = opts.numTilings || 8;
    var tiles = opts.tilesPerDim || 8;
    this.tilesPerDim = Array.isArray(tiles)
      ? tiles.slice() : filled(this.dims, tiles);
    this.tileWidths = [];
    for (var d = 0; d < this.dims; d++) {
      this.tileWidths.push(
        (this.ranges[d][1] - this.ranges[d][0]) / this.tilesPerDim[d]);
    }
    var perTiling = 1;
    for (var i = 0; i < this.dims; i++) perTiling *= this.tilesPerDim[i];
    this.perTiling = perTiling;
    this.featureDim = perTiling * this.numTilings;
    // 預算每層每維偏移，避免熱路徑重複計算。
    // 每層以 (t/numTilings) 格寬、不同維不同倍率偏移，避免對齊。
    this._offsets = [];
    for (var t = 0; t < this.numTilings; t++) {
      var row = new Array(this.dims);
      for (var d = 0; d < this.dims; d++) {
        row[d] = (t / this.numTilings) * this.tileWidths[d] *
          (1 + d * 2) % this.tileWidths[d];
      }
      this._offsets.push(row);
    }
  }

  TileCoder.prototype.features = function (state) {
    var out = new Array(this.numTilings);
    for (var t = 0; t < this.numTilings; t++) {
      var index = 0;
      var mult = 1;
      var offsets = this._offsets[t];
      for (var d = 0; d < this.dims; d++) {
        var pos = (state[d] - this.ranges[d][0] + offsets[d]) /
          this.tileWidths[d];
        var cell = Math.floor(pos);
        if (cell < 0) cell = 0;
        else if (cell >= this.tilesPerDim[d]) cell = this.tilesPerDim[d] - 1;
        index += cell * mult;
        mult *= this.tilesPerDim[d];
      }
      out[t] = t * this.perTiling + index;
    }
    return out;
  };

  // MountainCar 預設 tile coder。
  TileCoder.mountainCar = function (numTilings, tilesPerDim) {
    return new TileCoder({
      ranges: [[-1.2, 0.6], [-0.07, 0.07]],
      numTilings: numTilings || 8, tilesPerDim: tilesPerDim || 8
    });
  };

  TileCoder.cartPole = function (numTilings, tilesPerDim) {
    return new TileCoder({
      ranges: [[-2.4, 2.4], [-2.5, 2.5], [-0.21, 0.21], [-2.5, 2.5]],
      numTilings: numTilings || 8,
      tilesPerDim: tilesPerDim || [4, 4, 8, 8]
    });
  };

  // RBF 特徵：中心點網格 + 高斯核。
  function RBFFeatures(opts) {
    opts = opts || {};
    this.ranges = opts.ranges || [[-1.2, 0.6], [-0.07, 0.07]];
    this.centersPerDim = opts.centersPerDim || 6;
    this.sigmaScale = opts.sigmaScale || 1.0;
    this.centers = [];
    var dims = this.ranges.length;
    var perDim = Array.isArray(this.centersPerDim)
      ? this.centersPerDim : filled(dims, this.centersPerDim);
    this.sigmas = [];
    for (var d = 0; d < dims; d++) {
      this.sigmas.push((this.ranges[d][1] - this.ranges[d][0]) /
        Math.max(1, perDim[d] - 1) * this.sigmaScale);
    }
    var self = this;
    (function build(dim, current) {
      if (dim === dims) {
        self.centers.push(current.slice());
        return;
      }
      for (var i = 0; i < perDim[dim]; i++) {
        var frac = perDim[dim] === 1 ? 0.5 : i / (perDim[dim] - 1);
        current.push(self.ranges[dim][0] +
          frac * (self.ranges[dim][1] - self.ranges[dim][0]));
        build(dim + 1, current);
        current.pop();
      }
    })(0, []);
    this.featureDim = this.centers.length + 1; // +1 偏差項
  }

  // 回傳稠密特徵向量（最後一維為常數 1）。
  RBFFeatures.prototype.vector = function (state) {
    var out = new Array(this.featureDim);
    for (var i = 0; i < this.centers.length; i++) {
      var dist = 0;
      for (var d = 0; d < state.length; d++) {
        var diff = (state[d] - this.centers[i][d]) / this.sigmas[d];
        dist += diff * diff;
      }
      out[i] = Math.exp(-0.5 * dist);
    }
    out[this.centers.length] = 1;
    return out;
  };

  // Fourier 基底：cos(pi * c . s_normalized)，c 為整數係數向量。
  function FourierFeatures(opts) {
    opts = opts || {};
    this.ranges = opts.ranges || [[-1.2, 0.6], [-0.07, 0.07]];
    this.order = opts.order || 3;
    this.coeffs = [];
    var dims = this.ranges.length;
    var self = this;
    (function build(dim, current) {
      if (dim === dims) {
        self.coeffs.push(current.slice());
        return;
      }
      for (var i = 0; i <= self.order; i++) {
        current.push(i);
        build(dim + 1, current);
        current.pop();
      }
    })(0, []);
    this.featureDim = this.coeffs.length;
  }

  FourierFeatures.prototype.vector = function (state) {
    var norm = new Array(state.length);
    for (var d = 0; d < state.length; d++) {
      norm[d] = clamp((state[d] - this.ranges[d][0]) /
        (this.ranges[d][1] - this.ranges[d][0]), 0, 1);
    }
    var out = new Array(this.featureDim);
    for (var i = 0; i < this.coeffs.length; i++) {
      var dot = 0;
      for (var j = 0; j < state.length; j++) dot += this.coeffs[i][j] * norm[j];
      out[i] = Math.cos(Math.PI * dot);
    }
    return out;
  };

  // 線性 Q 代理：q(s,a) = w_a . phi(s)。
  // 支援稀疏特徵（TileCoder 索引陣列）與稠密特徵（vector()）。
  // algorithm: 'qlearning' | 'sarsa' | 'expected'；lambda 為資格痕跡。
  function LinearQAgent(opts) {
    opts = opts || {};
    this.name = opts.name || 'Linear FA Q';
    this.nActions = opts.nActions || 3;
    if (opts.env && !opts.nActions) this.nActions = opts.env.nActions;
    this.alpha = opts.alpha == null ? 0.1 : opts.alpha;
    this.gamma = opts.gamma == null ? 0.99 : opts.gamma;
    this.lambda = opts.lambda || 0;
    this.algorithm = opts.algorithm || 'qlearning';
    this.rng = makeRng(opts.seed == null ? 1 : opts.seed);
    this.coder = opts.coder || opts.tileCoder || TileCoder.mountainCar();
    this.sparse = typeof this.coder.features === 'function';
    this.featureDim = this.coder.featureDim;
    // alpha 若未指定縮放，稀疏特徵建議以 alpha/numTilings 傳入。
    this.weights = [];
    this.traces = [];
    for (var a = 0; a < this.nActions; a++) {
      this.weights.push(filled(this.featureDim, opts.initValue || 0));
      this.traces.push(zeros(this.featureDim));
    }
    this.epsilonSchedule = makeSchedule(
      opts.epsilon == null ? 0 : opts.epsilon, 0);
    this.epsilonDecay = opts.epsilonDecay || 'episode';
    this._epsT = 0;
    this.episodes = 0;
    this.totalSteps = 0;
  }

  LinearQAgent.prototype.currentEpsilon = function () {
    return clamp(this.epsilonSchedule(this._epsT), 0, 1);
  };

  LinearQAgent.prototype._featuresOf = function (state) {
    return this.sparse ? this.coder.features(state) : this.coder.vector(state);
  };

  LinearQAgent.prototype.qValue = function (state, action, feats) {
    var f = feats || this._featuresOf(state);
    var w = this.weights[action];
    var sum = 0;
    if (this.sparse) {
      for (var i = 0; i < f.length; i++) sum += w[f[i]];
    } else {
      for (var j = 0; j < f.length; j++) sum += w[j] * f[j];
    }
    return sum;
  };

  LinearQAgent.prototype.actionValues = function (state) {
    var f = this._featuresOf(state);
    var out = new Array(this.nActions);
    for (var a = 0; a < this.nActions; a++) out[a] = this.qValue(state, a, f);
    return out;
  };

  LinearQAgent.prototype.greedyAction = function (state) {
    var vals = this.actionValues(state);
    var best = maxOf(vals);
    var ties = [];
    for (var i = 0; i < vals.length; i++) {
      if (vals[i] >= best - 1e-12) ties.push(i);
    }
    return ties.length > 1 ? this.rng.choice(ties) : ties[0];
  };

  LinearQAgent.prototype.act = function (state, explore) {
    if (this.epsilonDecay === 'step') this._epsT++;
    this.totalSteps++;
    if (explore !== false && this.rng.next() < this.currentEpsilon()) {
      return this.rng.int(this.nActions);
    }
    return this.greedyAction(state);
  };

  LinearQAgent.prototype.selectAction = LinearQAgent.prototype.act;

  LinearQAgent.prototype.update = function (state, action, reward, nextState, done, nextAction) {
    var feats = this._featuresOf(state);
    var current = this.qValue(state, action, feats);
    var target = reward;
    var nextGreedy = null;
    if (!done) {
      var nextVals = this.actionValues(nextState);
      if (this.algorithm === 'sarsa') {
        var na = nextAction == null ? this.act(nextState, true) : nextAction;
        target += this.gamma * nextVals[na];
        nextGreedy = na === argmax(nextVals);
      } else if (this.algorithm === 'expected') {
        var eps = this.currentEpsilon();
        var greedy = argmax(nextVals);
        var expected = 0;
        for (var i = 0; i < this.nActions; i++) {
          var p = eps / this.nActions + (i === greedy ? 1 - eps : 0);
          expected += p * nextVals[i];
        }
        target += this.gamma * expected;
      } else {
        target += this.gamma * maxOf(nextVals);
        if (nextAction != null) nextGreedy = nextAction === argmax(nextVals);
      }
    }
    var tdError = target - current;
    if (this.lambda > 0) {
      // 累積資格痕跡（Watkins Q(lambda)：非貪婪下一步時清除）。
      // 只追蹤非零痕跡索引，避免每步掃描全部權重。
      if (!this._activeTraces) this._activeTraces = {};
      var j;
      if (this.sparse) {
        for (j = 0; j < feats.length; j++) {
          this.traces[action][feats[j]] += 1;
          this._activeTraces[action * this.featureDim + feats[j]] = true;
        }
      } else {
        for (j = 0; j < feats.length; j++) {
          if (feats[j] !== 0) {
            this.traces[action][j] += feats[j];
            this._activeTraces[action * this.featureDim + j] = true;
          }
        }
      }
      var decay = done ? 0 : this.gamma * this.lambda;
      if (this.algorithm === 'qlearning' && nextGreedy === false) decay = 0;
      for (var key in this._activeTraces) {
        if (!Object.prototype.hasOwnProperty.call(this._activeTraces, key)) {
          continue;
        }
        var flat = Number(key);
        var act = Math.floor(flat / this.featureDim);
        var idx = flat % this.featureDim;
        var trace = this.traces[act][idx];
        this.weights[act][idx] += this.alpha * tdError * trace;
        trace *= decay;
        if (Math.abs(trace) < 1e-4) {
          this.traces[act][idx] = 0;
          delete this._activeTraces[key];
        } else {
          this.traces[act][idx] = trace;
        }
      }
    } else if (this.sparse) {
      var wRow = this.weights[action];
      for (var k = 0; k < feats.length; k++) {
        wRow[feats[k]] += this.alpha * tdError;
      }
    } else {
      var wDense = this.weights[action];
      for (var m = 0; m < feats.length; m++) {
        wDense[m] += this.alpha * tdError * feats[m];
      }
    }
    if (done) this._clearTraces();
    return tdError;
  };

  LinearQAgent.prototype._clearTraces = function () {
    for (var a = 0; a < this.nActions; a++) {
      this.traces[a] = zeros(this.featureDim);
    }
    this._activeTraces = {};
  };

  LinearQAgent.prototype.endEpisode = function () {
    this.episodes++;
    if (this.epsilonDecay === 'episode') this._epsT++;
    this._clearTraces();
  };

  /* ============================================================
     自製 MLP（DQN / 策略梯度共用）
     全連接、ReLU/tanh/sigmoid、Adam 或 SGD+momentum、梯度裁剪。
     ============================================================ */

  var ACTIVATIONS = {
    relu: {
      f: function (x) { return x > 0 ? x : 0; },
      d: function (x) { return x > 0 ? 1 : 0; }
    },
    tanh: {
      f: function (x) { return Math.tanh(x); },
      d: function (x) { var t = Math.tanh(x); return 1 - t * t; }
    },
    sigmoid: {
      f: function (x) { return 1 / (1 + Math.exp(-x)); },
      d: function (x) {
        var s = 1 / (1 + Math.exp(-x));
        return s * (1 - s);
      }
    },
    linear: {
      f: function (x) { return x; },
      d: function () { return 1; }
    },
    leakyRelu: {
      f: function (x) { return x > 0 ? x : 0.01 * x; },
      d: function (x) { return x > 0 ? 1 : 0.01; }
    }
  };

  function MLP(sizes, opts) {
    opts = opts || {};
    this.sizes = sizes.slice();
    this.activationName = opts.activation || 'relu';
    this.act = ACTIVATIONS[this.activationName] || ACTIVATIONS.relu;
    this.lr = opts.lr == null ? 0.001 : opts.lr;
    this.optimizer = opts.optimizer || 'adam';
    this.momentum = opts.momentum == null ? 0.9 : opts.momentum;
    this.weightDecay = opts.weightDecay || 0;
    this.gradClip = opts.gradClip == null ? 10 : opts.gradClip;
    this.rng = makeRng(opts.seed == null ? 1 : opts.seed);
    this.weights = []; // 每層 [out][in]
    this.biases = [];
    this._mW = []; this._vW = []; this._mb = []; this._vb = [];
    this._velW = []; this._velb = [];
    this._adamT = 0;
    for (var l = 0; l < sizes.length - 1; l++) {
      var fanIn = sizes[l];
      var fanOut = sizes[l + 1];
      // He 初始化（ReLU）/ Xavier（其他）。
      var scale = this.activationName === 'relu' || this.activationName === 'leakyRelu'
        ? Math.sqrt(2 / fanIn) : Math.sqrt(1 / fanIn);
      var W = [];
      var mW = [];
      var vW = [];
      var velW = [];
      for (var i = 0; i < fanOut; i++) {
        var row = new Array(fanIn);
        for (var j = 0; j < fanIn; j++) row[j] = this.rng.gaussian(0, scale);
        W.push(row);
        mW.push(zeros(fanIn));
        vW.push(zeros(fanIn));
        velW.push(zeros(fanIn));
      }
      this.weights.push(W);
      this.biases.push(zeros(fanOut));
      this._mW.push(mW);
      this._vW.push(vW);
      this._velW.push(velW);
      this._mb.push(zeros(fanOut));
      this._vb.push(zeros(fanOut));
      this._velb.push(zeros(fanOut));
    }
  }

  MLP.prototype.paramCount = function () {
    var n = 0;
    for (var l = 0; l < this.weights.length; l++) {
      n += this.weights[l].length * this.weights[l][0].length +
        this.biases[l].length;
    }
    return n;
  };

  MLP.prototype.forwardCache = function (input) {
    var acts = [input.slice()];
    var zs = [];
    var current = input;
    for (var l = 0; l < this.weights.length; l++) {
      var W = this.weights[l];
      var b = this.biases[l];
      var isLast = l === this.weights.length - 1;
      var z = new Array(W.length);
      var out = new Array(W.length);
      for (var i = 0; i < W.length; i++) {
        var sum = b[i];
        var row = W[i];
        for (var j = 0; j < row.length; j++) sum += row[j] * current[j];
        z[i] = sum;
        out[i] = isLast ? sum : this.act.f(sum);
      }
      zs.push(z);
      acts.push(out);
      current = out;
    }
    return { output: current, acts: acts, zs: zs };
  };

  MLP.prototype.forward = function (input) {
    return this.forwardCache(input).output;
  };

  MLP.prototype.predict = MLP.prototype.forward;

  // 由輸出梯度反向傳播，回傳 {dW, db}（不套用）。
  MLP.prototype.backward = function (cache, gradOutput) {
    var L = this.weights.length;
    var dW = new Array(L);
    var db = new Array(L);
    var delta = gradOutput.slice();
    for (var l = L - 1; l >= 0; l--) {
      var prevAct = cache.acts[l];
      var W = this.weights[l];
      dW[l] = new Array(W.length);
      db[l] = delta.slice();
      for (var i = 0; i < W.length; i++) {
        var row = new Array(prevAct.length);
        for (var j = 0; j < prevAct.length; j++) row[j] = delta[i] * prevAct[j];
        dW[l][i] = row;
      }
      if (l > 0) {
        var prevDelta = zeros(prevAct.length);
        for (var k = 0; k < prevAct.length; k++) {
          var sum = 0;
          for (var m = 0; m < W.length; m++) sum += W[m][k] * delta[m];
          prevDelta[k] = sum * this.act.d(cache.zs[l - 1][k]);
        }
        delta = prevDelta;
      }
    }
    return { dW: dW, db: db };
  };

  MLP.prototype.zeroGrads = function () {
    var dW = [];
    var db = [];
    for (var l = 0; l < this.weights.length; l++) {
      var layer = [];
      for (var i = 0; i < this.weights[l].length; i++) {
        layer.push(zeros(this.weights[l][i].length));
      }
      dW.push(layer);
      db.push(zeros(this.biases[l].length));
    }
    return { dW: dW, db: db };
  };

  MLP.prototype.addGrads = function (acc, grads, scale) {
    var s = scale == null ? 1 : scale;
    for (var l = 0; l < acc.dW.length; l++) {
      for (var i = 0; i < acc.dW[l].length; i++) {
        var accRow = acc.dW[l][i];
        var gRow = grads.dW[l][i];
        for (var j = 0; j < accRow.length; j++) accRow[j] += s * gRow[j];
        acc.db[l][i] += s * grads.db[l][i];
      }
    }
    return acc;
  };

  // 梯度下降套用（Adam / SGD+momentum），含全域範數裁剪與權重衰減。
  MLP.prototype.applyGrads = function (grads, lrOverride) {
    var lr = lrOverride == null ? this.lr : lrOverride;
    if (this.gradClip > 0) {
      var normSq = 0;
      var l, i, j;
      for (l = 0; l < grads.dW.length; l++) {
        for (i = 0; i < grads.dW[l].length; i++) {
          for (j = 0; j < grads.dW[l][i].length; j++) {
            normSq += grads.dW[l][i][j] * grads.dW[l][i][j];
          }
          normSq += grads.db[l][i] * grads.db[l][i];
        }
      }
      var norm = Math.sqrt(normSq);
      if (norm > this.gradClip) {
        var scale = this.gradClip / norm;
        for (l = 0; l < grads.dW.length; l++) {
          for (i = 0; i < grads.dW[l].length; i++) {
            for (j = 0; j < grads.dW[l][i].length; j++) {
              grads.dW[l][i][j] *= scale;
            }
            grads.db[l][i] *= scale;
          }
        }
      }
    }
    this._adamT++;
    var beta1 = 0.9;
    var beta2 = 0.999;
    var eps = 1e-8;
    var bc1 = 1 - Math.pow(beta1, this._adamT);
    var bc2 = 1 - Math.pow(beta2, this._adamT);
    for (var layer = 0; layer < this.weights.length; layer++) {
      var W = this.weights[layer];
      for (var r = 0; r < W.length; r++) {
        for (var c = 0; c < W[r].length; c++) {
          var g = grads.dW[layer][r][c] + this.weightDecay * W[r][c];
          if (this.optimizer === 'adam') {
            this._mW[layer][r][c] = beta1 * this._mW[layer][r][c] + (1 - beta1) * g;
            this._vW[layer][r][c] = beta2 * this._vW[layer][r][c] + (1 - beta2) * g * g;
            var mHat = this._mW[layer][r][c] / bc1;
            var vHat = this._vW[layer][r][c] / bc2;
            W[r][c] -= lr * mHat / (Math.sqrt(vHat) + eps);
          } else {
            this._velW[layer][r][c] =
              this.momentum * this._velW[layer][r][c] - lr * g;
            W[r][c] += this._velW[layer][r][c];
          }
        }
        var gb = grads.db[layer][r];
        if (this.optimizer === 'adam') {
          this._mb[layer][r] = beta1 * this._mb[layer][r] + (1 - beta1) * gb;
          this._vb[layer][r] = beta2 * this._vb[layer][r] + (1 - beta2) * gb * gb;
          this.biases[layer][r] -= lr *
            (this._mb[layer][r] / bc1) /
            (Math.sqrt(this._vb[layer][r] / bc2) + eps);
        } else {
          this._velb[layer][r] = this.momentum * this._velb[layer][r] - lr * gb;
          this.biases[layer][r] += this._velb[layer][r];
        }
      }
    }
  };

  // 單樣本 MSE 訓練（可指定只訓練某些輸出維度 mask）。
  MLP.prototype.trainSample = function (input, target, mask) {
    var cache = this.forwardCache(input);
    var gradOut = zeros(cache.output.length);
    var loss = 0;
    var count = 0;
    for (var i = 0; i < cache.output.length; i++) {
      if (mask && !mask[i]) continue;
      var err = cache.output[i] - target[i];
      gradOut[i] = err;
      loss += 0.5 * err * err;
      count++;
    }
    if (count > 0) {
      for (var j = 0; j < gradOut.length; j++) gradOut[j] /= count;
    }
    this.applyGrads(this.backward(cache, gradOut));
    return loss;
  };

  MLP.prototype.copyFrom = function (other) {
    for (var l = 0; l < this.weights.length; l++) {
      for (var i = 0; i < this.weights[l].length; i++) {
        for (var j = 0; j < this.weights[l][i].length; j++) {
          this.weights[l][i][j] = other.weights[l][i][j];
        }
        this.biases[l][i] = other.biases[l][i];
      }
    }
    return this;
  };

  // Polyak 軟更新：this = tau*other + (1-tau)*this。
  MLP.prototype.softUpdateFrom = function (other, tau) {
    for (var l = 0; l < this.weights.length; l++) {
      for (var i = 0; i < this.weights[l].length; i++) {
        for (var j = 0; j < this.weights[l][i].length; j++) {
          this.weights[l][i][j] = tau * other.weights[l][i][j] +
            (1 - tau) * this.weights[l][i][j];
        }
        this.biases[l][i] = tau * other.biases[l][i] +
          (1 - tau) * this.biases[l][i];
      }
    }
    return this;
  };

  MLP.prototype.clone = function () {
    var copy = new MLP(this.sizes, {
      activation: this.activationName, lr: this.lr,
      optimizer: this.optimizer, seed: 1
    });
    copy.copyFrom(this);
    return copy;
  };

  MLP.prototype.toJSON = function () {
    return {
      sizes: this.sizes, activation: this.activationName,
      weights: this.weights, biases: this.biases
    };
  };

  MLP.fromJSON = function (json, opts) {
    var net = new MLP(json.sizes, Object.assign(
      { activation: json.activation }, opts || {}));
    net.weights = JSON.parse(JSON.stringify(json.weights));
    net.biases = JSON.parse(JSON.stringify(json.biases));
    return net;
  };

  /* ---------------- 經驗回放緩衝區 ---------------- */
  function ReplayBuffer(capacity, seed) {
    this.capacity = capacity || 10000;
    this.rng = makeRng(seed == null ? 1 : seed);
    this.buffer = [];
    this.position = 0;
  }

  ReplayBuffer.prototype.push = function (transition) {
    if (this.buffer.length < this.capacity) {
      this.buffer.push(transition);
    } else {
      this.buffer[this.position] = transition;
    }
    this.position = (this.position + 1) % this.capacity;
    return this.buffer.length;
  };

  ReplayBuffer.prototype.size = function () {
    return this.buffer.length;
  };

  ReplayBuffer.prototype.sample = function (batchSize) {
    var n = Math.min(batchSize, this.buffer.length);
    var out = new Array(n);
    for (var i = 0; i < n; i++) {
      out[i] = this.buffer[this.rng.int(this.buffer.length)];
    }
    return out;
  };

  ReplayBuffer.prototype.clear = function () {
    this.buffer = [];
    this.position = 0;
  };

  /* ---------------- DQN-lite ---------------- */
  // 線上網路 + 目標網路 + 經驗回放 + epsilon-greedy。
  // opts: stateDim, nActions, hidden [64,64], lr, gamma, batchSize,
  //       bufferSize, warmup, trainEvery, targetSync（步數）或 tau 軟更新,
  //       double（Double DQN）, huber, epsilon 排程（以步計）,
  //       stateTransform(state)->向量, seed。
  function DQNAgent(opts) {
    opts = opts || {};
    this.name = opts.double ? 'Double DQN' : 'DQN';
    this.stateDim = opts.stateDim || 4;
    this.nActions = opts.nActions || 2;
    this.gamma = opts.gamma == null ? 0.99 : opts.gamma;
    this.batchSize = opts.batchSize || 32;
    this.warmup = opts.warmup == null ? 500 : opts.warmup;
    this.trainEvery = opts.trainEvery || 1;
    this.targetSync = opts.targetSync || 500;
    this.tau = opts.tau || 0;
    this.double = !!opts.double;
    this.huber = opts.huber !== false;
    this.rng = makeRng(opts.seed == null ? 1 : opts.seed);
    this.stateTransform = opts.stateTransform || function (s) { return s.slice(); };
    var hidden = opts.hidden || [64, 64];
    var sizes = [this.stateDim].concat(hidden).concat([this.nActions]);
    this.online = new MLP(sizes, {
      lr: opts.lr == null ? 0.001 : opts.lr,
      activation: opts.activation || 'relu',
      seed: this.rng.int(1, 1000000000)
    });
    this.target = this.online.clone();
    this.buffer = new ReplayBuffer(opts.bufferSize || 10000,
      this.rng.int(1, 1000000000));
    this.epsilonSchedule = makeSchedule(
      opts.epsilon == null
        ? { type: 'linear', start: 1, end: 0.05, duration: 10000 }
        : opts.epsilon, 0.05);
    this._epsT = 0;
    this.steps = 0;
    this.trainSteps = 0;
    this.episodes = 0;
    this.lossHistory = [];
    this.lastLoss = null;
  }

  DQNAgent.prototype.currentEpsilon = function () {
    return clamp(this.epsilonSchedule(this._epsT), 0, 1);
  };

  DQNAgent.prototype.actionValues = function (state) {
    return this.online.forward(this.stateTransform(state));
  };

  DQNAgent.prototype.greedyAction = function (state) {
    return argmax(this.actionValues(state));
  };

  DQNAgent.prototype.act = function (state, explore) {
    this._epsT++;
    if (explore !== false && this.rng.next() < this.currentEpsilon()) {
      return this.rng.int(this.nActions);
    }
    return this.greedyAction(state);
  };

  DQNAgent.prototype.selectAction = DQNAgent.prototype.act;

  DQNAgent.prototype.observe = function (state, action, reward, nextState, done) {
    this.buffer.push({
      state: this.stateTransform(state), action: action, reward: reward,
      nextState: this.stateTransform(nextState), done: done
    });
  };

  // 通用介面：存入轉移並依 trainEvery 訓練。
  DQNAgent.prototype.update = function (state, action, reward, nextState, done) {
    this.observe(state, action, reward, nextState, done);
    this.steps++;
    if (this.buffer.size() >= Math.max(this.warmup, this.batchSize) &&
      this.steps % this.trainEvery === 0) {
      return this.trainStep();
    }
    return null;
  };

  DQNAgent.prototype.trainStep = function () {
    if (this.buffer.size() < this.batchSize) return null;
    var batch = this.buffer.sample(this.batchSize);
    var grads = this.online.zeroGrads();
    var totalLoss = 0;
    for (var i = 0; i < batch.length; i++) {
      var tr = batch[i];
      var targetQ = tr.reward;
      if (!tr.done) {
        if (this.double) {
          var onlineNext = this.online.forward(tr.nextState);
          var bestAction = argmax(onlineNext);
          var targetNext = this.target.forward(tr.nextState);
          targetQ += this.gamma * targetNext[bestAction];
        } else {
          targetQ += this.gamma * maxOf(this.target.forward(tr.nextState));
        }
      }
      var cache = this.online.forwardCache(tr.state);
      var q = cache.output[tr.action];
      var err = q - targetQ;
      totalLoss += this.huber
        ? (Math.abs(err) <= 1 ? 0.5 * err * err : Math.abs(err) - 0.5)
        : 0.5 * err * err;
      var gradOut = zeros(this.nActions);
      gradOut[tr.action] = (this.huber ? clamp(err, -1, 1) : err) / batch.length;
      this.online.addGrads(grads, this.online.backward(cache, gradOut));
    }
    this.online.applyGrads(grads);
    this.trainSteps++;
    if (this.tau > 0) {
      this.target.softUpdateFrom(this.online, this.tau);
    } else if (this.trainSteps % this.targetSync === 0) {
      this.target.copyFrom(this.online);
    }
    this.lastLoss = totalLoss / batch.length;
    this.lossHistory.push(this.lastLoss);
    return this.lastLoss;
  };

  DQNAgent.prototype.syncTarget = function () {
    this.target.copyFrom(this.online);
  };

  DQNAgent.prototype.endEpisode = function () {
    this.episodes++;
  };

  DQNAgent.prototype.toJSON = function () {
    return {
      name: this.name, stateDim: this.stateDim, nActions: this.nActions,
      gamma: this.gamma, double: this.double,
      online: this.online.toJSON()
    };
  };

  DQNAgent.fromJSON = function (json, opts) {
    var agent = new DQNAgent(Object.assign({
      stateDim: json.stateDim, nActions: json.nActions,
      gamma: json.gamma, double: json.double
    }, opts || {}));
    agent.online = MLP.fromJSON(json.online, { lr: agent.online.lr });
    agent.target = agent.online.clone();
    return agent;
  };

  /* ============================================================
     策略梯度：REINFORCE（基線）與 Actor-Critic-lite
     ============================================================ */

  // Softmax 策略包裝：MLP 輸出 logits，softmax 得機率。
  function SoftmaxPolicy(stateDim, nActions, opts) {
    opts = opts || {};
    this.stateDim = stateDim;
    this.nActions = nActions;
    var hidden = opts.hidden || [32];
    this.net = new MLP([stateDim].concat(hidden).concat([nActions]), {
      lr: opts.lr == null ? 0.01 : opts.lr,
      activation: opts.activation || 'tanh',
      seed: opts.seed == null ? 1 : opts.seed
    });
    this.rng = makeRng(opts.seed == null ? 7 : opts.seed + 101);
  }

  SoftmaxPolicy.prototype.probabilities = function (stateVec) {
    return softmax(this.net.forward(stateVec));
  };

  SoftmaxPolicy.prototype.sample = function (stateVec) {
    var probs = this.probabilities(stateVec);
    return { action: this.rng.weightedIndex(probs), probs: probs };
  };

  SoftmaxPolicy.prototype.greedy = function (stateVec) {
    return argmax(this.net.forward(stateVec));
  };

  SoftmaxPolicy.prototype.logProb = function (stateVec, action) {
    return logSoftmax(this.net.forward(stateVec))[action];
  };

  /* ---------------- REINFORCE ---------------- */
  // opts: stateDim, nActions, hidden, lr, gamma,
  //       baseline 'mean'|'value'|'none', entropyCoef,
  //       normalizeAdvantages, stateTransform, seed。
  // trainEpisode(env) 跑一回合並更新；act/greedyAction 供評估。
  function ReinforceAgent(opts) {
    opts = opts || {};
    this.name = 'REINFORCE';
    this.stateDim = opts.stateDim || 4;
    this.nActions = opts.nActions || 2;
    this.gamma = opts.gamma == null ? 0.99 : opts.gamma;
    this.baselineType = opts.baseline || 'mean';
    this.entropyCoef = opts.entropyCoef || 0;
    this.normalizeAdvantages = opts.normalizeAdvantages !== false;
    this.stateTransform = opts.stateTransform || function (s) { return s.slice(); };
    this.rng = makeRng(opts.seed == null ? 1 : opts.seed);
    this.policy = new SoftmaxPolicy(this.stateDim, this.nActions, {
      hidden: opts.hidden || [32],
      lr: opts.lr == null ? 0.01 : opts.lr,
      activation: opts.activation || 'tanh',
      seed: this.rng.int(1, 1000000000)
    });
    this.valueNet = null;
    if (this.baselineType === 'value') {
      this.valueNet = new MLP(
        [this.stateDim].concat(opts.valueHidden || [32]).concat([1]), {
          lr: opts.valueLr == null ? 0.01 : opts.valueLr,
          activation: 'tanh',
          seed: this.rng.int(1, 1000000000)
        });
    }
    this.baselineValue = 0; // 移動平均基線
    this.episodes = 0;
    this.returnHistory = [];
  }

  ReinforceAgent.prototype.actionProbabilities = function (state) {
    return this.policy.probabilities(this.stateTransform(state));
  };

  ReinforceAgent.prototype.act = function (state, explore) {
    var vec = this.stateTransform(state);
    if (explore === false) return this.policy.greedy(vec);
    return this.policy.sample(vec).action;
  };

  ReinforceAgent.prototype.selectAction = ReinforceAgent.prototype.act;

  ReinforceAgent.prototype.greedyAction = function (state) {
    return this.policy.greedy(this.stateTransform(state));
  };

  // 以一回合軌跡更新策略；trajectory=[{stateVec, action, reward}]。
  ReinforceAgent.prototype.learnFromEpisode = function (trajectory) {
    if (trajectory.length === 0) return { loss: 0, episodeReturn: 0 };
    var rewards = trajectory.map(function (t) { return t.reward; });
    var returns = discountedReturns(rewards, this.gamma);
    var episodeReturn = sumOf(rewards);
    var advantages = new Array(trajectory.length);
    var i;
    if (this.baselineType === 'value' && this.valueNet) {
      for (i = 0; i < trajectory.length; i++) {
        var v = this.valueNet.forward(trajectory[i].stateVec)[0];
        advantages[i] = returns[i] - v;
        this.valueNet.trainSample(trajectory[i].stateVec, [returns[i]]);
      }
    } else if (this.baselineType === 'mean') {
      // 基線為折扣回報移動平均（先用舊基線算優勢、再更新）。
      for (i = 0; i < trajectory.length; i++) {
        advantages[i] = returns[i] - this.baselineValue;
      }
      var meanReturn = meanOf(returns);
      this.baselineValue = this.episodes === 0
        ? meanReturn
        : 0.9 * this.baselineValue + 0.1 * meanReturn;
    } else {
      advantages = returns.slice();
    }
    if (this.normalizeAdvantages && trajectory.length > 1) {
      var m = meanOf(advantages);
      var s = stdOf(advantages) + 1e-8;
      for (i = 0; i < advantages.length; i++) {
        advantages[i] = (advantages[i] - m) / s;
      }
    }
    var grads = this.policy.net.zeroGrads();
    var loss = 0;
    for (i = 0; i < trajectory.length; i++) {
      var cache = this.policy.net.forwardCache(trajectory[i].stateVec);
      var probs = softmax(cache.output);
      var action = trajectory[i].action;
      loss += -Math.log(Math.max(probs[action], 1e-12)) * advantages[i];
      // loss = -A * log pi(a) - beta * H(pi)
      // d loss / d logits = A * (probs - onehot)
      //                     + beta * probs * (log probs + H)
      var gradOut = new Array(this.nActions);
      var entropy = entropyOf(probs);
      for (var a = 0; a < this.nActions; a++) {
        gradOut[a] = advantages[i] * (probs[a] - (a === action ? 1 : 0));
        if (this.entropyCoef > 0) {
          gradOut[a] += this.entropyCoef * probs[a] *
            (Math.log(Math.max(probs[a], 1e-12)) + entropy);
        }
        gradOut[a] /= trajectory.length;
      }
      this.policy.net.addGrads(grads, this.policy.net.backward(cache, gradOut));
    }
    this.policy.net.applyGrads(grads);
    this.episodes++;
    this.returnHistory.push(episodeReturn);
    return {
      loss: loss / trajectory.length, episodeReturn: episodeReturn,
      length: trajectory.length, baseline: this.baselineValue
    };
  };

  ReinforceAgent.prototype.trainEpisode = function (env) {
    var state = env.reset();
    var trajectory = [];
    var done = false;
    var guard = 0;
    while (!done && guard < (env.maxSteps || 10000) + 5) {
      var vec = this.stateTransform(state);
      var sampled = this.policy.sample(vec);
      var result = env.step(sampled.action);
      trajectory.push({
        stateVec: vec, action: sampled.action, reward: result.reward
      });
      state = result.state;
      done = result.done;
      guard++;
    }
    var stats = this.learnFromEpisode(trajectory);
    stats.length = trajectory.length;
    return stats;
  };

  ReinforceAgent.prototype.endEpisode = function () {
    // trainEpisode 已自行計數；通用迴圈不使用本代理的 update。
  };

  ReinforceAgent.prototype.update = function () {
    throw new Error('REINFORCE 請以 trainEpisode(env) 訓練');
  };

  /* ---------------- Actor-Critic-lite ---------------- */
  // Actor: softmax 策略網路；Critic: V(s) 網路。
  // 每步以 TD 誤差 delta 作為優勢更新兩者；可選 GAE 回合更新模式。
  function ActorCriticAgent(opts) {
    opts = opts || {};
    this.name = 'Actor-Critic';
    this.stateDim = opts.stateDim || 4;
    this.nActions = opts.nActions || 2;
    this.gamma = opts.gamma == null ? 0.99 : opts.gamma;
    this.lambda = opts.lambda == null ? 0.95 : opts.lambda;
    this.entropyCoef = opts.entropyCoef == null ? 0.01 : opts.entropyCoef;
    this.stateTransform = opts.stateTransform || function (s) { return s.slice(); };
    this.rng = makeRng(opts.seed == null ? 1 : opts.seed);
    this.actor = new SoftmaxPolicy(this.stateDim, this.nActions, {
      hidden: opts.hidden || [32],
      lr: opts.actorLr == null ? 0.005 : opts.actorLr,
      activation: opts.activation || 'tanh',
      seed: this.rng.int(1, 1000000000)
    });
    this.critic = new MLP(
      [this.stateDim].concat(opts.criticHidden || opts.hidden || [32]).concat([1]), {
        lr: opts.criticLr == null ? 0.01 : opts.criticLr,
        activation: opts.activation || 'tanh',
        seed: this.rng.int(1, 1000000000)
      });
    this.episodes = 0;
    this.returnHistory = [];
  }

  ActorCriticAgent.prototype.actionProbabilities = function (state) {
    return this.actor.probabilities(this.stateTransform(state));
  };

  ActorCriticAgent.prototype.value = function (state) {
    return this.critic.forward(this.stateTransform(state))[0];
  };

  ActorCriticAgent.prototype.act = function (state, explore) {
    var vec = this.stateTransform(state);
    if (explore === false) return this.actor.greedy(vec);
    return this.actor.sample(vec).action;
  };

  ActorCriticAgent.prototype.selectAction = ActorCriticAgent.prototype.act;

  ActorCriticAgent.prototype.greedyAction = function (state) {
    return this.actor.greedy(this.stateTransform(state));
  };

  // 單步 TD 更新（線上模式）。
  ActorCriticAgent.prototype.update = function (state, action, reward, nextState, done) {
    var vec = this.stateTransform(state);
    var nextVec = this.stateTransform(nextState);
    var v = this.critic.forward(vec)[0];
    var nextV = done ? 0 : this.critic.forward(nextVec)[0];
    var delta = reward + this.gamma * nextV - v;
    this.critic.trainSample(vec, [reward + this.gamma * nextV]);
    var cache = this.actor.net.forwardCache(vec);
    var probs = softmax(cache.output);
    var entropy = entropyOf(probs);
    var gradOut = new Array(this.nActions);
    for (var a = 0; a < this.nActions; a++) {
      gradOut[a] = delta * (probs[a] - (a === action ? 1 : 0)) +
        this.entropyCoef * probs[a] *
        (Math.log(Math.max(probs[a], 1e-12)) + entropy);
    }
    this.actor.net.applyGrads(this.actor.net.backward(cache, gradOut));
    return delta;
  };

  // GAE 回合更新模式：整回合收集後批次更新 actor 與 critic。
  ActorCriticAgent.prototype.trainEpisode = function (env) {
    var state = env.reset();
    var trajectory = [];
    var done = false;
    var guard = 0;
    var episodeReturn = 0;
    while (!done && guard < (env.maxSteps || 10000) + 5) {
      var vec = this.stateTransform(state);
      var sampled = this.actor.sample(vec);
      var value = this.critic.forward(vec)[0];
      var result = env.step(sampled.action);
      trajectory.push({
        stateVec: vec, action: sampled.action,
        reward: result.reward, value: value, done: result.done
      });
      episodeReturn += result.reward;
      state = result.state;
      done = result.done;
      guard++;
    }
    var rewards = trajectory.map(function (t) { return t.reward; });
    var values = trajectory.map(function (t) { return t.value; });
    var dones = trajectory.map(function (t) { return t.done; });
    var advantages = gaeAdvantages(
      rewards, values, dones, this.gamma, this.lambda, 0);
    var advMean = meanOf(advantages);
    var advStd = stdOf(advantages) + 1e-8;
    var grads = this.actor.net.zeroGrads();
    for (var i = 0; i < trajectory.length; i++) {
      var adv = (advantages[i] - advMean) / advStd;
      var target = advantages[i] + values[i];
      this.critic.trainSample(trajectory[i].stateVec, [target]);
      var cache = this.actor.net.forwardCache(trajectory[i].stateVec);
      var probs = softmax(cache.output);
      var entropy = entropyOf(probs);
      var gradOut = new Array(this.nActions);
      for (var a = 0; a < this.nActions; a++) {
        gradOut[a] = (adv * (probs[a] - (a === trajectory[i].action ? 1 : 0)) +
          this.entropyCoef * probs[a] *
          (Math.log(Math.max(probs[a], 1e-12)) + entropy)) / trajectory.length;
      }
      this.actor.net.addGrads(grads, this.actor.net.backward(cache, gradOut));
    }
    this.actor.net.applyGrads(grads);
    this.episodes++;
    this.returnHistory.push(episodeReturn);
    return {
      episodeReturn: episodeReturn, length: trajectory.length,
      meanAdvantage: advMean
    };
  };

  ActorCriticAgent.prototype.endEpisode = function () {
    // 通用迴圈模式下由 trainAgent 呼叫；計數即可。
    this.episodes++;
  };

  /* ============================================================
     老虎機演算法
     共通介面：selectArm() / act()、update(arm, reward)、reset()
     內建後悔 (regret) 由環境或 runBandit 追蹤；代理記錄 counts/means。
     ============================================================ */

  function BanditBase(nArms, opts) {
    opts = opts || {};
    this.nArms = nArms;
    this.rng = makeRng(opts.seed == null ? 1 : opts.seed);
    this.counts = zeros(nArms);
    this.means = zeros(nArms);
    this.totalPulls = 0;
    this.totalReward = 0;
    // 非平穩環境可用常數步長 alpha 追蹤（null = 樣本平均）。
    this.alpha = opts.alpha == null ? null : opts.alpha;
  }

  BanditBase.prototype.update = function (arm, reward) {
    this.counts[arm]++;
    this.totalPulls++;
    this.totalReward += reward;
    var stepSize = this.alpha == null ? 1 / this.counts[arm] : this.alpha;
    this.means[arm] += stepSize * (reward - this.means[arm]);
  };

  BanditBase.prototype.reset = function () {
    this.counts = zeros(this.nArms);
    this.means = zeros(this.nArms);
    this.totalPulls = 0;
    this.totalReward = 0;
  };

  BanditBase.prototype.bestEstimatedArm = function () {
    return argmax(this.means);
  };

  function RandomBandit(nArms, opts) {
    BanditBase.call(this, nArms, opts);
    this.name = 'Random';
  }
  inherit(RandomBandit, BanditBase);
  RandomBandit.prototype.selectArm = function () {
    return this.rng.int(this.nArms);
  };

  function EpsilonGreedyBandit(nArms, opts) {
    opts = opts || {};
    BanditBase.call(this, nArms, opts);
    this.name = 'Epsilon-Greedy';
    this.epsilonSchedule = makeSchedule(
      opts.epsilon == null ? 0.1 : opts.epsilon, 0.1);
    this.optimisticInit = opts.optimisticInit || 0;
    if (this.optimisticInit) this.means = filled(nArms, this.optimisticInit);
  }
  inherit(EpsilonGreedyBandit, BanditBase);

  EpsilonGreedyBandit.prototype.currentEpsilon = function () {
    return clamp(this.epsilonSchedule(this.totalPulls), 0, 1);
  };

  EpsilonGreedyBandit.prototype.selectArm = function () {
    if (this.rng.next() < this.currentEpsilon()) {
      return this.rng.int(this.nArms);
    }
    var best = maxOf(this.means);
    var ties = [];
    for (var i = 0; i < this.nArms; i++) {
      if (this.means[i] >= best - 1e-12) ties.push(i);
    }
    return this.rng.choice(ties);
  };

  EpsilonGreedyBandit.prototype.reset = function () {
    BanditBase.prototype.reset.call(this);
    if (this.optimisticInit) this.means = filled(this.nArms, this.optimisticInit);
  };

  // UCB1：mean + c * sqrt(ln(t) / n_a)；未拉過的臂優先。
  function UCB1Bandit(nArms, opts) {
    opts = opts || {};
    BanditBase.call(this, nArms, opts);
    this.name = 'UCB1';
    this.c = opts.c == null ? Math.SQRT2 : opts.c;
  }
  inherit(UCB1Bandit, BanditBase);

  UCB1Bandit.prototype.ucbValues = function () {
    var t = Math.max(1, this.totalPulls);
    var out = new Array(this.nArms);
    for (var i = 0; i < this.nArms; i++) {
      out[i] = this.counts[i] === 0
        ? Infinity
        : this.means[i] + this.c * Math.sqrt(Math.log(t) / this.counts[i]);
    }
    return out;
  };

  UCB1Bandit.prototype.selectArm = function () {
    for (var i = 0; i < this.nArms; i++) {
      if (this.counts[i] === 0) return i;
    }
    return argmax(this.ucbValues());
  };

  // Thompson Sampling：Bernoulli 用 Beta 後驗；高斯用共軛常態後驗。
  function ThompsonSamplingBandit(nArms, opts) {
    opts = opts || {};
    BanditBase.call(this, nArms, opts);
    this.name = 'Thompson Sampling';
    this.bernoulli = opts.bernoulli !== false;
    this.priorAlpha = opts.priorAlpha || 1;
    this.priorBeta = opts.priorBeta || 1;
    this.successes = zeros(nArms);
    this.failures = zeros(nArms);
    this.priorMean = opts.priorMean || 0;
    this.priorVariance = opts.priorVariance || 1;
    this.observationVariance = opts.observationVariance || 1;
    this.posteriorMeans = filled(nArms, this.priorMean);
    this.posteriorVariances = filled(nArms, this.priorVariance);
  }
  inherit(ThompsonSamplingBandit, BanditBase);

  ThompsonSamplingBandit.prototype.selectArm = function () {
    var samples = new Array(this.nArms);
    for (var i = 0; i < this.nArms; i++) {
      samples[i] = this.bernoulli
        ? this.rng.beta(this.priorAlpha + this.successes[i],
            this.priorBeta + this.failures[i])
        : this.rng.gaussian(this.posteriorMeans[i],
            Math.sqrt(this.posteriorVariances[i]));
    }
    this.lastSamples = samples;
    return argmax(samples);
  };

  ThompsonSamplingBandit.prototype.update = function (arm, reward) {
    BanditBase.prototype.update.call(this, arm, reward);
    if (this.bernoulli) {
      if (reward > 0) this.successes[arm] += reward;
      else this.failures[arm] += 1 - reward;
      if (reward > 0 && reward < 1) this.failures[arm] += 1 - reward;
    } else {
      var precision = 1 / this.posteriorVariances[arm] +
        1 / this.observationVariance;
      var newVariance = 1 / precision;
      this.posteriorMeans[arm] = newVariance *
        (this.posteriorMeans[arm] / this.posteriorVariances[arm] +
          reward / this.observationVariance);
      this.posteriorVariances[arm] = newVariance;
    }
  };

  ThompsonSamplingBandit.prototype.reset = function () {
    BanditBase.prototype.reset.call(this);
    this.successes = zeros(this.nArms);
    this.failures = zeros(this.nArms);
    this.posteriorMeans = filled(this.nArms, this.priorMean);
    this.posteriorVariances = filled(this.nArms, this.priorVariance);
  };

  // Softmax（Boltzmann 探索）：以溫度控制依估計值抽樣。
  function SoftmaxBandit(nArms, opts) {
    opts = opts || {};
    BanditBase.call(this, nArms, opts);
    this.name = 'Softmax';
    this.temperature = opts.temperature == null ? 0.1 : opts.temperature;
    this.temperatureSchedule = opts.temperatureSchedule
      ? makeSchedule(opts.temperatureSchedule, this.temperature) : null;
  }
  inherit(SoftmaxBandit, BanditBase);

  SoftmaxBandit.prototype.currentTemperature = function () {
    return this.temperatureSchedule
      ? Math.max(1e-6, this.temperatureSchedule(this.totalPulls))
      : this.temperature;
  };

  SoftmaxBandit.prototype.probabilities = function () {
    return softmax(this.means, this.currentTemperature());
  };

  SoftmaxBandit.prototype.selectArm = function () {
    return this.rng.weightedIndex(this.probabilities());
  };

  // Gradient Bandit：偏好 H 以隨機梯度上升更新（Sutton & Barto）。
  function GradientBandit(nArms, opts) {
    opts = opts || {};
    BanditBase.call(this, nArms, opts);
    this.name = 'Gradient Bandit';
    this.alpha = opts.alpha == null ? 0.1 : opts.alpha;
    this.preferences = zeros(nArms);
    this.baseline = 0;
    this.useBaseline = opts.useBaseline !== false;
  }
  inherit(GradientBandit, BanditBase);

  GradientBandit.prototype.probabilities = function () {
    return softmax(this.preferences);
  };

  GradientBandit.prototype.selectArm = function () {
    return this.rng.weightedIndex(this.probabilities());
  };

  GradientBandit.prototype.update = function (arm, reward) {
    var probs = this.probabilities();
    var baseline = this.useBaseline ? this.baseline : 0;
    for (var i = 0; i < this.nArms; i++) {
      if (i === arm) {
        this.preferences[i] += this.alpha * (reward - baseline) * (1 - probs[i]);
      } else {
        this.preferences[i] -= this.alpha * (reward - baseline) * probs[i];
      }
    }
    this.counts[arm]++;
    this.totalPulls++;
    this.totalReward += reward;
    this.means[arm] += (reward - this.means[arm]) / this.counts[arm];
    this.baseline += (reward - this.baseline) / this.totalPulls;
  };

  GradientBandit.prototype.reset = function () {
    BanditBase.prototype.reset.call(this);
    this.preferences = zeros(this.nArms);
    this.baseline = 0;
  };

  [RandomBandit, EpsilonGreedyBandit, UCB1Bandit,
   ThompsonSamplingBandit, SoftmaxBandit, GradientBandit].forEach(function (Cls) {
    Cls.prototype.act = function () { return this.selectArm(); };
  });

  /* ============================================================
     評估與實驗執行器
     ============================================================ */

  // 學習曲線記錄器。
  function LearningCurve(windowSize) {
    this.windowSize = windowSize || 50;
    this.returns = [];
    this.lengths = [];
  }

  LearningCurve.prototype.record = function (episodeReturn, length) {
    this.returns.push(episodeReturn);
    if (length != null) this.lengths.push(length);
    return this;
  };

  LearningCurve.prototype.smoothed = function (window) {
    return movingAverage(this.returns, window || this.windowSize);
  };

  LearningCurve.prototype.recentMean = function (window) {
    var w = Math.min(window || this.windowSize, this.returns.length);
    if (w === 0) return 0;
    return meanOf(this.returns.slice(this.returns.length - w));
  };

  LearningCurve.prototype.summary = function () {
    return {
      episodes: this.returns.length,
      returns: summarize(this.returns),
      lengths: summarize(this.lengths),
      recentReturn: this.recentMean(),
      bestReturn: this.returns.length ? maxOf(this.returns) : 0
    };
  };

  LearningCurve.prototype.toCSV = function () {
    var lines = ['episode,return,length,smoothedReturn'];
    var smoothed = this.smoothed();
    for (var i = 0; i < this.returns.length; i++) {
      lines.push([i + 1, this.returns[i],
        this.lengths[i] == null ? '' : this.lengths[i],
        smoothed[i].toFixed(4)].join(','));
    }
    return lines.join('\n');
  };

  function policyAction(policy, state, env) {
    if (typeof policy === 'function') return policy(state);
    if (policy && typeof policy.greedyAction === 'function') {
      return policy.greedyAction(state);
    }
    if (policy && typeof policy.act === 'function') {
      return policy.act(state, false);
    }
    if (Array.isArray(policy) && env && env.encodeState) {
      return policy[env.encodeState(state)];
    }
    if (policy && typeof policy === 'object' && env && env.encodeState) {
      var a = policy[env.encodeState(state)];
      return a == null ? 0 : a;
    }
    throw new Error('無法辨識的策略型別');
  }

  // 跑單一回合：policy 可為函式 / 代理 / 策略陣列。
  // opts: explore（代理探索）、maxSteps、seed、recordTrajectory。
  function runEpisode(env, policy, opts) {
    opts = opts || {};
    var state = env.reset(opts.seed);
    var totalReward = 0;
    var steps = 0;
    var done = false;
    var trajectory = opts.recordTrajectory ? [] : null;
    var maxSteps = opts.maxSteps || env.maxSteps || 10000;
    var lastInfo = {};
    while (!done && steps < maxSteps) {
      var action;
      if (opts.explore && policy && typeof policy.act === 'function') {
        action = policy.act(state, true);
      } else {
        action = policyAction(policy, state, env);
      }
      var result = env.step(action);
      if (trajectory) {
        trajectory.push({
          state: state, action: action, reward: result.reward,
          nextState: result.state, done: result.done
        });
      }
      totalReward += result.reward;
      steps++;
      state = result.state;
      done = result.done;
      lastInfo = result.info || {};
    }
    return {
      return: totalReward, length: steps, steps: steps,
      finalState: state, done: done, info: lastInfo,
      trajectory: trajectory
    };
  }

  // 多回合評估（預設貪婪），回傳統計摘要。
  function evaluatePolicy(env, policy, episodes, opts) {
    opts = opts || {};
    var n = episodes || 20;
    var returns = [];
    var lengths = [];
    for (var i = 0; i < n; i++) {
      var seed = opts.seed == null ? null : opts.seed + i;
      var result = runEpisode(env, policy, {
        explore: !!opts.explore, seed: seed, maxSteps: opts.maxSteps
      });
      returns.push(result.return);
      lengths.push(result.length);
    }
    return {
      episodes: n, returns: returns, lengths: lengths,
      meanReturn: meanOf(returns), stdReturn: stdOf(returns),
      meanLength: meanOf(lengths), stdLength: stdOf(lengths),
      summary: summarize(returns)
    };
  }

  // 通用訓練迴圈：支援表格 / 線性 / DQN（update 介面）與
  // REINFORCE / Actor-Critic（trainEpisode 介面）。
  // opts: evalEvery, evalEpisodes, evalSeed, onEpisode(ep, stats),
  //       maxStepsPerEpisode, seed（每回合 env 種子偏移）。
  function trainAgent(env, agent, episodes, opts) {
    opts = opts || {};
    var history = {
      episodeReturns: [], episodeLengths: [],
      evalReturns: [], evalEpisodesAt: [],
      movingAverage: [], curve: new LearningCurve(opts.window || 50)
    };
    var useTrainEpisode = typeof agent.trainEpisode === 'function' &&
      (agent instanceof ReinforceAgent || agent instanceof ActorCriticAgent ||
        opts.useTrainEpisode);
    for (var ep = 0; ep < episodes; ep++) {
      var episodeReturn;
      var episodeLength;
      if (useTrainEpisode) {
        var stats = agent.trainEpisode(env);
        episodeReturn = stats.episodeReturn;
        episodeLength = stats.length;
      } else {
        var state = env.reset(opts.seed == null ? null : opts.seed + ep);
        episodeReturn = 0;
        episodeLength = 0;
        var done = false;
        var maxSteps = opts.maxStepsPerEpisode || env.maxSteps || 10000;
        var pendingAction = agent.act(state, true);
        while (!done && episodeLength < maxSteps) {
          var result = env.step(pendingAction);
          episodeReturn += result.reward;
          episodeLength++;
          var nextAction = null;
          if (!result.done) nextAction = agent.act(result.state, true);
          agent.update(state, pendingAction, result.reward,
            result.state, result.done, nextAction);
          state = result.state;
          pendingAction = nextAction;
          done = result.done;
        }
        if (typeof agent.endEpisode === 'function') agent.endEpisode();
      }
      history.episodeReturns.push(episodeReturn);
      history.episodeLengths.push(episodeLength);
      history.curve.record(episodeReturn, episodeLength);
      if (opts.onEpisode) {
        opts.onEpisode(ep, {
          episode: ep, return: episodeReturn, length: episodeLength,
          epsilon: typeof agent.currentEpsilon === 'function'
            ? agent.currentEpsilon() : null
        });
      }
      if (opts.evalEvery && (ep + 1) % opts.evalEvery === 0) {
        var evaluation = evaluatePolicy(
          env, agent, opts.evalEpisodes || 10,
          { seed: opts.evalSeed == null ? 100000 + ep : opts.evalSeed });
        history.evalReturns.push(evaluation.meanReturn);
        history.evalEpisodesAt.push(ep + 1);
      }
    }
    history.movingAverage = history.curve.smoothed();
    history.summary = history.curve.summary();
    history.finalEval = opts.finalEvalEpisodes
      ? evaluatePolicy(env, agent, opts.finalEvalEpisodes,
          { seed: opts.evalSeed == null ? 200000 : opts.evalSeed })
      : null;
    return history;
  }

  // 老虎機實驗：回傳獎勵、累積後悔、最佳臂選擇率序列。
  function runBandit(env, agent, steps, opts) {
    opts = opts || {};
    env.reset(opts.seed);
    if (opts.resetAgent !== false && typeof agent.reset === 'function') {
      agent.reset();
    }
    var rewards = [];
    var cumulativeRegret = [];
    var optimalPulls = [];
    var armCounts = zeros(env.nActions);
    var optimalCount = 0;
    for (var t = 0; t < steps; t++) {
      var arm = agent.selectArm();
      var bestArm = typeof env.bestArm === 'function' ? env.bestArm() : -1;
      var result = env.step(arm);
      agent.update(arm, result.reward);
      rewards.push(result.reward);
      cumulativeRegret.push(env.cumulativeRegret);
      armCounts[arm]++;
      if (arm === bestArm) optimalCount++;
      optimalPulls.push(optimalCount / (t + 1));
    }
    return {
      steps: steps, rewards: rewards,
      totalReward: sumOf(rewards), meanReward: meanOf(rewards),
      cumulativeRegret: cumulativeRegret,
      finalRegret: cumulativeRegret.length
        ? cumulativeRegret[cumulativeRegret.length - 1] : 0,
      optimalPullRate: steps ? optimalCount / steps : 0,
      optimalPulls: optimalPulls, armCounts: armCounts,
      estimatedMeans: agent.means ? agent.means.slice() : null
    };
  }

  // 比較多個老虎機演算法（各自以相同種子環境重跑）。
  function compareBandits(banditFactory, agents, steps, seed) {
    var results = {};
    agents.forEach(function (agent) {
      var env = banditFactory();
      results[agent.name] = runBandit(env, agent, steps, { seed: seed });
    });
    return results;
  }

  /* ---------------- GridWorld 策略 / 價值匯出 ---------------- */

  // 由 Q 表或 DP 結果萃取 GridWorld 策略格（箭頭字元）。
  function policyGrid(env, policyOrAgent) {
    var grid = [];
    for (var r = 0; r < env.rows; r++) {
      var row = [];
      for (var c = 0; c < env.cols; c++) {
        var type = env.cellType(r, c);
        var cell = { row: r, col: c, type: type, action: null, arrow: '' };
        if (type === 'wall') cell.arrow = '#';
        else if (type === 'goal') cell.arrow = 'G';
        else if (type === 'pit') cell.arrow = 'P';
        else if (type === 'cliff') cell.arrow = 'C';
        else {
          var action = policyAction(policyOrAgent, [r, c], env);
          cell.action = action;
          cell.arrow = DIR[action].arrow;
        }
        row.push(cell);
      }
      grid.push(row);
    }
    return grid;
  }

  function policyGridText(env, policyOrAgent) {
    return policyGrid(env, policyOrAgent).map(function (row) {
      return row.map(function (cell) { return cell.arrow; }).join(' ');
    }).join('\n');
  }

  // 價值函數熱力圖資料：V 可為陣列（DP）、物件（Q 表 stateValues）
  // 或代理（以 stateValue / actionValues 最大值）。
  function valueFunctionGrid(env, source) {
    var grid = [];
    var min = Infinity;
    var max = -Infinity;
    for (var r = 0; r < env.rows; r++) {
      var row = [];
      for (var c = 0; c < env.cols; c++) {
        var index = env.stateToIndex([r, c]);
        var value;
        if (Array.isArray(source)) value = source[index];
        else if (source && typeof source.stateValue === 'function') {
          value = source.stateValue([r, c]);
        } else if (source && typeof source.actionValues === 'function') {
          value = maxOf(source.actionValues([r, c]));
        } else if (source && typeof source === 'object') {
          value = source[index] == null ? 0 : source[index];
        } else value = 0;
        if (value == null || !isFinite(value)) value = 0;
        if (value < min) min = value;
        if (value > max) max = value;
        row.push({ row: r, col: c, type: env.cellType(r, c), value: value });
      }
      grid.push(row);
    }
    var span = max - min || 1;
    grid.forEach(function (row) {
      row.forEach(function (cell) {
        cell.normalized = (cell.value - min) / span;
      });
    });
    return { grid: grid, min: min, max: max };
  }

  // 沿貪婪策略走出路徑（偵測迴圈），供驗證是否到達目標。
  function greedyPath(env, policyOrAgent, maxSteps) {
    var state = env.reset();
    var path = [state.slice ? state.slice() : state];
    var totalReward = 0;
    var visited = {};
    var limit = maxSteps || env.maxSteps || 500;
    for (var i = 0; i < limit; i++) {
      var key = env.encodeState ? env.encodeState(state) : defaultEncode(state);
      if (visited[key]) {
        return {
          path: path, return: totalReward, reachedGoal: false,
          looped: true, steps: i
        };
      }
      visited[key] = true;
      var action = policyAction(policyOrAgent, state, env);
      var result = env.step(action);
      totalReward += result.reward;
      state = result.state;
      path.push(state.slice ? state.slice() : state);
      if (result.done) {
        return {
          path: path, return: totalReward,
          reachedGoal: !!(result.info && result.info.event === 'goal'),
          looped: false, steps: i + 1, info: result.info
        };
      }
    }
    return {
      path: path, return: totalReward, reachedGoal: false,
      looped: false, steps: limit
    };
  }

  // 超參數掃描：對每組參數建代理訓練並評估，回傳排序結果。
  function hyperparameterSweep(envFactory, agentFactory, paramGrid, episodes, opts) {
    opts = opts || {};
    var results = [];
    paramGrid.forEach(function (params) {
      var env = envFactory();
      var agent = agentFactory(params, env);
      var history = trainAgent(env, agent, episodes, opts.trainOpts || {});
      var evaluation = evaluatePolicy(
        envFactory(), agent, opts.evalEpisodes || 20,
        { seed: opts.evalSeed == null ? 300000 : opts.evalSeed });
      results.push({
        params: params, history: history,
        meanReturn: evaluation.meanReturn,
        recentTrainReturn: history.curve.recentMean()
      });
    });
    results.sort(function (a, b) { return b.meanReturn - a.meanReturn; });
    return results;
  }

  /* ============================================================
     工廠與示範
     ============================================================ */

  var ENVIRONMENTS = {
    gridworld: function (opts) { return new GridWorld(opts); },
    'gridworld-simple': function (opts) {
      return GridWorld.simple(opts && opts.seed);
    },
    'cliff-walking': function (opts) {
      return GridWorld.cliffWalking(opts && opts.seed);
    },
    'frozen-lake': function (opts) {
      return GridWorld.frozenLake(opts && opts.seed, opts && opts.size);
    },
    maze: function (opts) { return GridWorld.maze(opts && opts.seed); },
    cartpole: function (opts) { return new CartPole(opts); },
    mountaincar: function (opts) { return new MountainCar(opts); },
    pendulum: function (opts) { return new Pendulum(opts); },
    blackjack: function (opts) { return new Blackjack(opts); },
    taxi: function (opts) { return new Taxi(opts); },
    bandit: function (opts) { return new MultiArmedBandit(opts); },
    snake: function (opts) { return new SnakeLite(opts); }
  };

  function createEnv(name, opts) {
    var factory = ENVIRONMENTS[String(name).toLowerCase()];
    if (!factory) throw new Error('未知環境：' + name);
    return factory(opts || {});
  }

  function listEnvironments() {
    return Object.keys(ENVIRONMENTS);
  }

  var AGENTS = {
    'q-learning': function (env, opts) {
      return new QLearningAgent(Object.assign({ env: env }, opts));
    },
    sarsa: function (env, opts) {
      return new SarsaAgent(Object.assign({ env: env }, opts));
    },
    'expected-sarsa': function (env, opts) {
      return new ExpectedSarsaAgent(Object.assign({ env: env }, opts));
    },
    'double-q': function (env, opts) {
      return new DoubleQLearningAgent(Object.assign({ env: env }, opts));
    },
    'monte-carlo': function (env, opts) {
      return new MonteCarloAgent(Object.assign({ env: env }, opts));
    },
    'n-step-sarsa': function (env, opts) {
      return new NStepSarsaAgent(Object.assign({ env: env }, opts));
    },
    'linear-q': function (env, opts) {
      return new LinearQAgent(Object.assign({ env: env }, opts));
    },
    dqn: function (env, opts) {
      return new DQNAgent(Object.assign({
        nActions: env.nActions,
        stateDim: env.observationSpace.shape
          ? env.observationSpace.shape[0] : 4,
        stateTransform: env.normalize
          ? function (s) { return env.normalize(s); } : undefined
      }, opts));
    },
    'double-dqn': function (env, opts) {
      return AGENTS.dqn(env, Object.assign({ double: true }, opts));
    },
    reinforce: function (env, opts) {
      return new ReinforceAgent(Object.assign({
        nActions: env.nActions,
        stateDim: env.observationSpace.shape
          ? env.observationSpace.shape[0] : 4,
        stateTransform: env.normalize
          ? function (s) { return env.normalize(s); } : undefined
      }, opts));
    },
    'actor-critic': function (env, opts) {
      return new ActorCriticAgent(Object.assign({
        nActions: env.nActions,
        stateDim: env.observationSpace.shape
          ? env.observationSpace.shape[0] : 4,
        stateTransform: env.normalize
          ? function (s) { return env.normalize(s); } : undefined
      }, opts));
    }
  };

  function createAgent(name, env, opts) {
    var factory = AGENTS[String(name).toLowerCase()];
    if (!factory) throw new Error('未知代理：' + name);
    return factory(env, opts || {});
  }

  function listAgents() {
    return Object.keys(AGENTS);
  }

  function createBanditAgent(name, nArms, opts) {
    switch (String(name).toLowerCase()) {
      case 'random': return new RandomBandit(nArms, opts);
      case 'epsilon-greedy': return new EpsilonGreedyBandit(nArms, opts);
      case 'ucb1': case 'ucb': return new UCB1Bandit(nArms, opts);
      case 'thompson': return new ThompsonSamplingBandit(nArms, opts);
      case 'softmax': return new SoftmaxBandit(nArms, opts);
      case 'gradient': return new GradientBandit(nArms, opts);
      default: throw new Error('未知老虎機演算法：' + name);
    }
  }

  // 示範：價值迭代 vs Q-Learning 在 GridWorld 的結果對照。
  function demoGridWorld(seed) {
    var env = GridWorld.simple(seed == null ? 1 : seed);
    var dp = valueIteration(env, { gamma: 0.99 });
    var agent = new QLearningAgent({
      env: env, alpha: 0.2, gamma: 0.99, seed: seed == null ? 1 : seed,
      epsilon: { type: 'linear', start: 1, end: 0.05, duration: 1500 }
    });
    var history = trainAgent(env, agent, 2000);
    var path = greedyPath(GridWorld.simple(seed), agent);
    return {
      env: env, optimal: dp, agent: agent, history: history,
      greedyPath: path,
      policyText: policyGridText(env, agent),
      optimalPolicyText: policyGridText(env, dp.policy)
    };
  }

  // 示範：五種老虎機演算法後悔比較。
  function demoBandit(seed, steps) {
    var probs = [0.1, 0.3, 0.5, 0.7, 0.9];
    var names = ['random', 'epsilon-greedy', 'ucb1', 'thompson', 'softmax'];
    var results = {};
    names.forEach(function (name) {
      var env = new MultiArmedBandit({ probs: probs, seed: seed == null ? 1 : seed });
      var agent = createBanditAgent(name, probs.length, {
        seed: (seed == null ? 1 : seed) + 17,
        epsilon: 0.1, temperature: 0.1
      });
      results[name] = runBandit(env, agent, steps || 2000);
    });
    return results;
  }

  // 示範：MountainCar tile coding 線性 SARSA(lambda)。
  function demoMountainCar(seed, episodes) {
    var env = new MountainCar({ seed: seed == null ? 1 : seed });
    var coder = TileCoder.mountainCar(8, 8);
    var agent = new LinearQAgent({
      env: env, coder: coder, algorithm: 'sarsa', lambda: 0.9,
      alpha: 0.3 / coder.numTilings, gamma: 1, epsilon: 0,
      seed: seed == null ? 1 : seed
    });
    var history = trainAgent(env, agent, episodes || 500);
    var evaluation = evaluatePolicy(
      new MountainCar({ seed: 999 }), agent, 20, { seed: 5000 });
    return { env: env, agent: agent, history: history, evaluation: evaluation };
  }

  /* ---------------- 匯出 ---------------- */

  KOS.ai.RL = {
    // 工具與隨機
    RNG: RNG,
    makeRng: makeRng,
    mulberry32: mulberry32,
    schedules: schedules,
    makeSchedule: makeSchedule,
    utils: {
      clamp: clamp, argmax: argmax, argmin: argmin,
      softmax: softmax, logSoftmax: logSoftmax, entropyOf: entropyOf,
      mean: meanOf, std: stdOf, median: medianOf, quantile: quantileOf,
      movingAverage: movingAverage,
      exponentialMovingAverage: exponentialMovingAverage,
      summarize: summarize, discountedReturns: discountedReturns,
      gaeAdvantages: gaeAdvantages, defaultEncode: defaultEncode
    },
    // 環境
    GridWorld: GridWorld,
    CartPole: CartPole,
    MountainCar: MountainCar,
    Pendulum: Pendulum,
    Blackjack: Blackjack,
    Taxi: Taxi,
    MultiArmedBandit: MultiArmedBandit,
    SnakeLite: SnakeLite,
    createEnv: createEnv,
    listEnvironments: listEnvironments,
    // 表格型與動態規劃
    QTable: QTable,
    QLearningAgent: QLearningAgent,
    SarsaAgent: SarsaAgent,
    ExpectedSarsaAgent: ExpectedSarsaAgent,
    DoubleQLearningAgent: DoubleQLearningAgent,
    MonteCarloAgent: MonteCarloAgent,
    TD0Agent: TD0Agent,
    NStepSarsaAgent: NStepSarsaAgent,
    valueIteration: valueIteration,
    policyIteration: policyIteration,
    modifiedPolicyIteration: modifiedPolicyIteration,
    policyEvaluation: policyEvaluation,
    policyImprovement: policyImprovement,
    greedyPolicyFromV: greedyPolicyFromV,
    actionValueFromV: actionValueFromV,
    // 函數近似與深度學習
    TileCoder: TileCoder,
    RBFFeatures: RBFFeatures,
    FourierFeatures: FourierFeatures,
    LinearQAgent: LinearQAgent,
    MLP: MLP,
    ReplayBuffer: ReplayBuffer,
    DQNAgent: DQNAgent,
    // 策略梯度
    SoftmaxPolicy: SoftmaxPolicy,
    ReinforceAgent: ReinforceAgent,
    ActorCriticAgent: ActorCriticAgent,
    // 老虎機
    RandomBandit: RandomBandit,
    EpsilonGreedyBandit: EpsilonGreedyBandit,
    UCB1Bandit: UCB1Bandit,
    ThompsonSamplingBandit: ThompsonSamplingBandit,
    SoftmaxBandit: SoftmaxBandit,
    GradientBandit: GradientBandit,
    createBanditAgent: createBanditAgent,
    runBandit: runBandit,
    compareBandits: compareBandits,
    // 評估與實驗
    LearningCurve: LearningCurve,
    runEpisode: runEpisode,
    evaluatePolicy: evaluatePolicy,
    trainAgent: trainAgent,
    policyGrid: policyGrid,
    policyGridText: policyGridText,
    valueFunctionGrid: valueFunctionGrid,
    greedyPath: greedyPath,
    hyperparameterSweep: hyperparameterSweep,
    createAgent: createAgent,
    listAgents: listAgents,
    // 示範
    demoGridWorld: demoGridWorld,
    demoBandit: demoBandit,
    demoMountainCar: demoMountainCar,
    DIRECTIONS: DIR
  };
})();
