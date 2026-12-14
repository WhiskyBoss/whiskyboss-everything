var KOS = globalThis.KOS || (globalThis.KOS = {});
KOS.pro = KOS.pro || {};
(function () {
  'use strict';

  /* WhiskyBoss Pro 共用函式庫（pro-shared）
     供影音剪輯、3D 建模、CAD 草圖、GIS 地圖與電路模擬共用。
     純邏輯、零外部相依，可在 Node vm 以僅含 console 的沙箱載入；
     所有瀏覽器操作都封裝在函式內並先檢查 document 是否存在。
     約定：角度預設弧度；vec 為陣列 [x,y] / [x,y,z]（亦接受 {x,y,z}）；
     幾何點接受 [x,y] 或 {x,y}，回傳格式盡量與輸入一致；
     mat4 為 column-major 長度 16 陣列（WebGL 慣例）。 */

  var PI = Math.PI;
  var TAU = PI * 2;
  var EPS = 1e-9;
  var DEG = PI / 180;

  function isNum(v) {
    return typeof v === 'number' && isFinite(v);
  }
  function num(v, fallback) {
    return isNum(v) ? v : (fallback === undefined ? 0 : fallback);
  }


  function px(p) {
    return Array.isArray(p) ? num(p[0]) : num(p && p.x);
  }
  function py(p) {
    return Array.isArray(p) ? num(p[1]) : num(p && p.y);
  }
  function pz(p) {
    return Array.isArray(p) ? num(p[2]) : num(p && p.z);
  }
  function likePoint(template, x, y) {
    if (Array.isArray(template)) return [x, y];
    return { x: x, y: y };
  }
  function clonePoint(p) {
    return likePoint(p, px(p), py(p));
  }

  /* ================= 純量數學 ================= */

  function clamp(v, min, max) {
    if (min > max) { var t = min; min = max; max = t; }
    if (v < min) return min;
    if (v > max) return max;
    return v;
  }
  function clamp01(v) {
    return clamp(v, 0, 1);
  }
  function lerp(a, b, t) {
    return a + (b - a) * t;
  }
  function invLerp(a, b, v) {
    if (a === b) return 0;
    return (v - a) / (b - a);
  }
  function remap(v, inMin, inMax, outMin, outMax) {
    return lerp(outMin, outMax, invLerp(inMin, inMax, v));
  }
  function remapClamped(v, inMin, inMax, outMin, outMax) {
    return clamp(remap(v, inMin, inMax, outMin, outMax),
      Math.min(outMin, outMax), Math.max(outMin, outMax));
  }
  function smoothstep(edge0, edge1, x) {
    var t = clamp01(invLerp(edge0, edge1, x));
    return t * t * (3 - 2 * t);
  }
  function smootherstep(edge0, edge1, x) {
    var t = clamp01(invLerp(edge0, edge1, x));
    return t * t * t * (t * (t * 6 - 15) + 10);
  }
  function step(edge, x) {
    return x < edge ? 0 : 1;
  }
  function sign(v) {
    if (v > 0) return 1;
    if (v < 0) return -1;
    return 0;
  }
  function fract(v) {
    return v - Math.floor(v);
  }
  function mod(a, n) {
    if (n === 0) return 0;
    return ((a % n) + n) % n;
  }
  function wrap(v, min, max) {
    var range = max - min;
    if (range <= 0) return min;
    return min + mod(v - min, range);
  }
  function pingPong(v, length) {
    if (length <= 0) return 0;
    var t = mod(v, length * 2);
    return t <= length ? t : length * 2 - t;
  }
  function approxEqual(a, b, epsilon) {
    return Math.abs(a - b) <= (epsilon === undefined ? EPS : epsilon);
  }
  function deg2rad(deg) {
    return deg * DEG;
  }
  function rad2deg(rad) {
    return rad / DEG;
  }
  function angleWrap(rad) {
    var a = mod(rad + PI, TAU) - PI;
    return a === -PI ? PI : a;
  }
  function angleWrapDeg(deg) {
    return rad2deg(angleWrap(deg2rad(deg)));
  }
  function angleLerp(a, b, t) {
    return a + angleWrap(b - a) * t;
  }
  function angleDistance(a, b) {
    return Math.abs(angleWrap(b - a));
  }
  function dist2d(x1, y1, x2, y2) {
    if (arguments.length === 2) {
      var dx0 = px(y1) - px(x1);
      var dy0 = py(y1) - py(x1);
      return Math.sqrt(dx0 * dx0 + dy0 * dy0);
    }
    var dx = x2 - x1;
    var dy = y2 - y1;
    return Math.sqrt(dx * dx + dy * dy);
  }
  function distSq2d(x1, y1, x2, y2) {
    if (arguments.length === 2) {
      var dx0 = px(y1) - px(x1);
      var dy0 = py(y1) - py(x1);
      return dx0 * dx0 + dy0 * dy0;
    }
    var dx = x2 - x1;
    var dy = y2 - y1;
    return dx * dx + dy * dy;
  }
  function manhattan(x1, y1, x2, y2) {
    return Math.abs(x2 - x1) + Math.abs(y2 - y1);
  }
  function chebyshev(x1, y1, x2, y2) {
    return Math.max(Math.abs(x2 - x1), Math.abs(y2 - y1));
  }
  function hypot3(x, y, z) {
    return Math.sqrt(x * x + y * y + z * z);
  }
  function snap(v, stepSize) {
    if (!stepSize) return v;
    return Math.round(v / stepSize) * stepSize;
  }
  function snapAngle(rad, divisions) {
    var stepSize = TAU / Math.max(1, divisions || 24);
    return Math.round(rad / stepSize) * stepSize;
  }
  function roundTo(v, decimals) {
    var f = Math.pow(10, decimals || 0);
    return Math.round(v * f) / f;
  }
  function ceilTo(v, stepSize) {
    if (!stepSize) return v;
    return Math.ceil(v / stepSize) * stepSize;
  }
  function floorTo(v, stepSize) {
    if (!stepSize) return v;
    return Math.floor(v / stepSize) * stepSize;
  }
  function logBase(v, base) {
    return Math.log(v) / Math.log(base);
  }
  function log2Safe(v) {
    return v > 0 ? Math.log(v) / Math.LN2 : -Infinity;
  }
  function log10Safe(v) {
    return v > 0 ? Math.log(v) / Math.LN10 : -Infinity;
  }
  function dbToGain(db) {
    return Math.pow(10, db / 20);
  }
  function gainToDb(gain) {
    return gain > 0 ? 20 * log10Safe(gain) : -Infinity;
  }
  function powerDbToRatio(db) {
    return Math.pow(10, db / 10);
  }
  function ratioToPowerDb(ratio) {
    return ratio > 0 ? 10 * log10Safe(ratio) : -Infinity;
  }
  function sigmoid(x) {
    if (x >= 0) return 1 / (1 + Math.exp(-x));
    var e = Math.exp(x);
    return e / (1 + e);
  }
  function tanhApprox(x) {
    if (Math.tanh) return Math.tanh(x);
    var e = Math.exp(2 * clamp(x, -10, 10));
    return (e - 1) / (e + 1);
  }
  function softplus(x) {
    return x > 30 ? x : Math.log(1 + Math.exp(x));
  }
  function relu(x) {
    return x > 0 ? x : 0;
  }
  function gaussian(x, mean, sigma) {
    var s = sigma || 1;
    var d = (x - (mean || 0)) / s;
    return Math.exp(-0.5 * d * d) / (s * Math.sqrt(TAU));
  }
  function sinc(x) {
    return approxEqual(x, 0, 1e-12) ? 1 : Math.sin(x) / x;
  }
  function gcd(a, b) {
    a = Math.abs(Math.round(a));
    b = Math.abs(Math.round(b));
    while (b !== 0) {
      var t = a % b;
      a = b;
      b = t;
    }
    return a;
  }
  function lcm(a, b) {
    if (a === 0 || b === 0) return 0;
    return Math.abs(a * b) / gcd(a, b);
  }
  function factorial(n) {
    n = Math.floor(n);
    if (n < 0) return NaN;
    var r = 1;
    for (var i = 2; i <= n; i++) r *= i;
    return r;
  }
  function combinations(n, k) {
    if (k < 0 || k > n) return 0;
    k = Math.min(k, n - k);
    var r = 1;
    for (var i = 1; i <= k; i++) r = r * (n - k + i) / i;
    return r;
  }
  function permutations(n, k) {
    if (k < 0 || k > n) return 0;
    var r = 1;
    for (var i = 0; i < k; i++) r *= (n - i);
    return r;
  }
  function isPrime(n) {
    n = Math.floor(n);
    if (n < 2) return false;
    if (n % 2 === 0) return n === 2;
    for (var i = 3; i * i <= n; i += 2) {
      if (n % i === 0) return false;
    }
    return true;
  }
  function fibonacci(n) {
    n = Math.floor(n);
    if (n < 0) return NaN;
    var a = 0;
    var b = 1;
    for (var i = 0; i < n; i++) {
      var t = a + b;
      a = b;
      b = t;
    }
    return a;
  }
  function primeFactors(n) {
    n = Math.abs(Math.floor(n));
    var out = [];
    for (var p = 2; p * p <= n; p += (p === 2 ? 1 : 2)) {
      while (n % p === 0) {
        out.push(p);
        n = n / p;
      }
    }
    if (n > 1) out.push(n);
    return out;
  }
  function divisors(n) {
    n = Math.abs(Math.floor(n));
    var out = [];
    for (var i = 1; i * i <= n; i++) {
      if (n % i === 0) {
        out.push(i);
        if (i !== n / i) out.push(n / i);
      }
    }
    return out.sort(function (a, b) { return a - b; });
  }
  function quadraticRoots(a, b, c) {
    if (approxEqual(a, 0, 1e-15)) {
      return approxEqual(b, 0, 1e-15) ? [] : [-c / b];
    }
    var disc = b * b - 4 * a * c;
    if (disc < 0) return [];
    var s = Math.sqrt(disc);
    if (approxEqual(disc, 0, 1e-15)) return [-b / (2 * a)];
    return [(-b - s) / (2 * a), (-b + s) / (2 * a)];
  }
  function cubicBezier1d(p0, p1, p2, p3, t) {
    var u = 1 - t;
    return u * u * u * p0 + 3 * u * u * t * p1 +
      3 * u * t * t * p2 + t * t * t * p3;
  }
  function quadraticBezier1d(p0, p1, p2, t) {
    var u = 1 - t;
    return u * u * p0 + 2 * u * t * p1 + t * t * p2;
  }
  function catmullRom1d(p0, p1, p2, p3, t) {
    var t2 = t * t;
    var t3 = t2 * t;
    return 0.5 * ((2 * p1) + (-p0 + p2) * t +
      (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 +
      (-p0 + 3 * p1 - 3 * p2 + p3) * t3);
  }
  function hermite(p0, m0, p1, m1, t) {
    var t2 = t * t;
    var t3 = t2 * t;
    return (2 * t3 - 3 * t2 + 1) * p0 + (t3 - 2 * t2 + t) * m0 +
      (-2 * t3 + 3 * t2) * p1 + (t3 - t2) * m1;
  }
  function expDecay(current, target, lambda, dt) {
    return lerp(current, target, 1 - Math.exp(-lambda * dt));
  }
  function moveTowards(current, target, maxDelta) {
    var d = target - current;
    if (Math.abs(d) <= maxDelta) return target;
    return current + sign(d) * maxDelta;
  }
  function dampAngle(current, target, lambda, dt) {
    return current + angleWrap(target - current) *
      (1 - Math.exp(-lambda * dt));
  }
  function inverseSqrt(v) {
    return v > 0 ? 1 / Math.sqrt(v) : 0;
  }
  function safeDivide(a, b, fallback) {
    return approxEqual(b, 0, 1e-15) ? (fallback || 0) : a / b;
  }
  function inRange(v, min, max) {
    return v >= Math.min(min, max) && v <= Math.max(min, max);
  }
  function toFixedTrim(v, decimals) {
    var s = Number(v).toFixed(decimals === undefined ? 3 : decimals);
    if (s.indexOf('.') >= 0) {
      s = s.replace(/0+$/, '').replace(/\.$/, '');
    }
    return s === '-0' ? '0' : s;
  }

  /* 緩動函式：輸入 t 會先夾到 0..1，回傳進度。 */
  function easeInput(t) {
    return clamp01(num(t));
  }
  var easing = {
    linear: function (t) { return easeInput(t); },
    easeInQuad: function (t) { t = easeInput(t); return t * t; },
    easeOutQuad: function (t) { t = easeInput(t); return 1 - (1 - t) * (1 - t); },
    easeInOutQuad: function (t) {
      t = easeInput(t);
      return t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
    },
    easeInCubic: function (t) { t = easeInput(t); return t * t * t; },
    easeOutCubic: function (t) { t = easeInput(t); return 1 - Math.pow(1 - t, 3); },
    easeInOutCubic: function (t) {
      t = easeInput(t);
      return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
    },
    easeInQuart: function (t) { t = easeInput(t); return t * t * t * t; },
    easeOutQuart: function (t) { t = easeInput(t); return 1 - Math.pow(1 - t, 4); },
    easeInOutQuart: function (t) {
      t = easeInput(t);
      return t < 0.5 ? 8 * t * t * t * t
        : 1 - Math.pow(-2 * t + 2, 4) / 2;
    },
    easeInQuint: function (t) { t = easeInput(t); return Math.pow(t, 5); },
    easeOutQuint: function (t) { t = easeInput(t); return 1 - Math.pow(1 - t, 5); },
    easeInOutQuint: function (t) {
      t = easeInput(t);
      return t < 0.5 ? 16 * Math.pow(t, 5)
        : 1 - Math.pow(-2 * t + 2, 5) / 2;
    },
    easeInSine: function (t) { return 1 - Math.cos(easeInput(t) * PI / 2); },
    easeOutSine: function (t) { return Math.sin(easeInput(t) * PI / 2); },
    easeInOutSine: function (t) {
      return -(Math.cos(PI * easeInput(t)) - 1) / 2;
    },
    easeInExpo: function (t) {
      t = easeInput(t);
      return t === 0 ? 0 : Math.pow(2, 10 * t - 10);
    },
    easeOutExpo: function (t) {
      t = easeInput(t);
      return t === 1 ? 1 : 1 - Math.pow(2, -10 * t);
    },
    easeInOutExpo: function (t) {
      t = easeInput(t);
      if (t === 0 || t === 1) return t;
      return t < 0.5 ? Math.pow(2, 20 * t - 10) / 2
        : (2 - Math.pow(2, -20 * t + 10)) / 2;
    },
    easeInCirc: function (t) {
      t = easeInput(t);
      return 1 - Math.sqrt(1 - t * t);
    },
    easeOutCirc: function (t) {
      t = easeInput(t) - 1;
      return Math.sqrt(1 - t * t);
    },
    easeInOutCirc: function (t) {
      t = easeInput(t);
      if (t < 0.5) return (1 - Math.sqrt(1 - Math.pow(2 * t, 2))) / 2;
      return (Math.sqrt(1 - Math.pow(-2 * t + 2, 2)) + 1) / 2;
    },
    easeInBack: function (t) {
      t = easeInput(t);
      var c = 1.70158;
      return (c + 1) * t * t * t - c * t * t;
    },
    easeOutBack: function (t) {
      t = easeInput(t) - 1;
      var c = 1.70158;
      return 1 + (c + 1) * t * t * t + c * t * t;
    },
    easeInOutBack: function (t) {
      t = easeInput(t);
      var c = 1.70158 * 1.525;
      if (t < 0.5) {
        var u = 2 * t;
        return (u * u * ((c + 1) * u - c)) / 2;
      }
      var v = 2 * t - 2;
      return (v * v * ((c + 1) * v + c) + 2) / 2;
    },
    easeOutBounce: function (t) {
      t = easeInput(t);
      var n1 = 7.5625;
      var d1 = 2.75;
      if (t < 1 / d1) return n1 * t * t;
      if (t < 2 / d1) { t -= 1.5 / d1; return n1 * t * t + 0.75; }
      if (t < 2.5 / d1) { t -= 2.25 / d1; return n1 * t * t + 0.9375; }
      t -= 2.625 / d1;
      return n1 * t * t + 0.984375;
    },
    easeInBounce: function (t) {
      return 1 - easing.easeOutBounce(1 - easeInput(t));
    },
    easeInOutBounce: function (t) {
      t = easeInput(t);
      return t < 0.5
        ? (1 - easing.easeOutBounce(1 - 2 * t)) / 2
        : (1 + easing.easeOutBounce(2 * t - 1)) / 2;
    },
    easeOutElastic: function (t) {
      t = easeInput(t);
      if (t === 0 || t === 1) return t;
      return Math.pow(2, -10 * t) *
        Math.sin((t * 10 - 0.75) * (TAU / 3)) + 1;
    },
    easeInElastic: function (t) {
      t = easeInput(t);
      if (t === 0 || t === 1) return t;
      return -Math.pow(2, 10 * t - 10) *
        Math.sin((t * 10 - 10.75) * (TAU / 3));
    },
    smooth: function (t) { return smoothstep(0, 1, easeInput(t)); },
    smoother: function (t) { return smootherstep(0, 1, easeInput(t)); }
  };
  function applyEasing(name, t) {
    var fn = easing[name] || easing.linear;
    return fn(t);
  }
  function easingNames() {
    return Object.keys(easing);
  }

  /* ================= 種子隨機與噪聲 ================= */

  function mulberry32(seed) {
    var a = (seed === undefined ? 1 : seed) >>> 0;
    function next() {
      a = (a + 0x6D2B79F5) >>> 0;
      var t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    }
    next.seed = function () { return a >>> 0; };
    next.reseed = function (s) { a = (s || 0) >>> 0; };
    return next;
  }
  function sfc32(a, b, c, d) {
    var s1 = a >>> 0, s2 = b >>> 0, s3 = c >>> 0, s4 = d >>> 0;
    return function () {
      var t = (s1 + s2 + s4) >>> 0;
      s4 = (s4 + 1) >>> 0;
      s1 = s2 ^ (s2 >>> 9);
      s2 = (s3 + (s3 << 3)) >>> 0;
      s3 = ((s3 << 21) | (s3 >>> 11)) >>> 0;
      s3 = (s3 + t) >>> 0;
      return (t >>> 0) / 4294967296;
    };
  }
  function hashString(str) {
    var h = 2166136261 >>> 0;
    var s = String(str);
    for (var i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  }
  function rngFromString(str) {
    return mulberry32(hashString(str));
  }
  function randRange(rng, min, max) {
    if (typeof rng !== 'function') {
      max = min; min = rng; rng = Math.random;
    }
    if (max === undefined) { max = min; min = 0; }
    return min + rng() * (max - min);
  }
  function randInt(rng, min, max) {
    if (typeof rng !== 'function') {
      max = min; min = rng; rng = Math.random;
    }
    if (max === undefined) { max = min; min = 0; }
    return Math.floor(randRange(rng, min, max + 1));
  }
  function pick(rng, arr) {
    if (!Array.isArray(rng)) { arr = rng; rng = Math.random; }
    if (!arr || arr.length === 0) return undefined;
    return arr[Math.floor(rng() * arr.length)];
  }
  function shuffle(rng, arr) {
    if (!Array.isArray(rng)) { arr = rng; rng = Math.random; }
    var out = (arr || []).slice();
    for (var i = out.length - 1; i > 0; i--) {
      var j = Math.floor(rng() * (i + 1));
      var t = out[i]; out[i] = out[j]; out[j] = t;
    }
    return out;
  }
  function sample(rng, arr, count) {
    return shuffle(rng, arr).slice(0, Math.max(0, count || 0));
  }
  function weightedPick(rng, items, weights) {
    if (!Array.isArray(rng)) {
      weights = items; items = rng; rng = Math.random;
    }
    var total = 0;
    var i;
    for (i = 0; i < items.length; i++) total += Math.max(0, weights[i] || 0);
    if (total <= 0) return pick(rng, items);
    var r = rng() * total;
    for (i = 0; i < items.length; i++) {
      r -= Math.max(0, weights[i] || 0);
      if (r <= 0) return items[i];
    }
    return items[items.length - 1];
  }
  function randBool(rng, probability) {
    if (typeof rng !== 'function') {
      probability = rng; rng = Math.random;
    }
    return rng() < (probability === undefined ? 0.5 : probability);
  }
  function randSign(rng) {
    return (rng || Math.random)() < 0.5 ? -1 : 1;
  }
  function randGaussian(rng, mean, stdev) {
    if (typeof rng !== 'function') {
      stdev = mean; mean = rng; rng = Math.random;
    }
    var u = 0;
    var v = 0;
    while (u === 0) u = rng();
    while (v === 0) v = rng();
    var z = Math.sqrt(-2 * Math.log(u)) * Math.cos(TAU * v);
    return (mean || 0) + z * (stdev === undefined ? 1 : stdev);
  }
  function randPointInCircle(rng, radius) {
    var r = (radius || 1) * Math.sqrt(rng());
    var a = rng() * TAU;
    return { x: Math.cos(a) * r, y: Math.sin(a) * r };
  }
  function randPointOnCircle(rng, radius) {
    var a = rng() * TAU;
    var r = radius || 1;
    return { x: Math.cos(a) * r, y: Math.sin(a) * r };
  }
  function randPointInRect(rng, rect) {
    return {
      x: randRange(rng, rect.x, rect.x + rect.w),
      y: randRange(rng, rect.y, rect.y + rect.h)
    };
  }
  function createRng(seed) {
    var next = mulberry32(seed);
    var api = {
      next: next,
      range: function (min, max) { return randRange(next, min, max); },
      int: function (min, max) { return randInt(next, min, max); },
      pick: function (arr) { return pick(next, arr); },
      shuffle: function (arr) { return shuffle(next, arr); },
      sample: function (arr, n) { return sample(next, arr, n); },
      bool: function (p) { return randBool(next, p); },
      gaussian: function (m, s) { return randGaussian(next, m, s); },
      sign: function () { return randSign(next); },
      reseed: function (s) { next.reseed(s); }
    };
    return api;
  }
  function latticeHash(ix, iy, seed) {
    var h = Math.imul(ix | 0, 374761393) +
      Math.imul(iy | 0, 668265263) + Math.imul(seed | 0, 1442695041);
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
  }
  function valueNoise2d(x, y, seed) {
    var ix = Math.floor(x);
    var iy = Math.floor(y);
    var fx = x - ix;
    var fy = y - iy;
    var ux = fx * fx * (3 - 2 * fx);
    var uy = fy * fy * (3 - 2 * fy);
    var a = latticeHash(ix, iy, seed || 0);
    var b = latticeHash(ix + 1, iy, seed || 0);
    var c = latticeHash(ix, iy + 1, seed || 0);
    var d = latticeHash(ix + 1, iy + 1, seed || 0);
    return lerp(lerp(a, b, ux), lerp(c, d, ux), uy);
  }
  function valueNoise1d(x, seed) {
    return valueNoise2d(x, 0.5, seed || 0);
  }
  function fbm2d(x, y, octaves, seed, lacunarity, gain) {
    var amp = 1;
    var freq = 1;
    var sum = 0;
    var norm = 0;
    var n = octaves || 4;
    for (var i = 0; i < n; i++) {
      sum += amp * valueNoise2d(x * freq, y * freq, (seed || 0) + i * 101);
      norm += amp;
      freq *= (lacunarity || 2);
      amp *= (gain === undefined ? 0.5 : gain);
    }
    return norm ? sum / norm : 0;
  }
  function ridgedNoise2d(x, y, octaves, seed) {
    var amp = 0.5;
    var freq = 1;
    var sum = 0;
    var norm = 0;
    for (var i = 0; i < (octaves || 4); i++) {
      var v = 1 - Math.abs(2 * valueNoise2d(x * freq, y * freq, seed + i) - 1);
      sum += amp * v * v;
      norm += amp;
      freq *= 2;
      amp *= 0.5;
    }
    return norm ? sum / norm : 0;
  }

  /* ================= vec2 ================= */

  function v2(x, y) {
    if (x !== undefined && typeof x === 'object') return [px(x), py(x)];
    return [num(x), num(y)];
  }
  function v2Add(a, b) { return [px(a) + px(b), py(a) + py(b)]; }
  function v2Sub(a, b) { return [px(a) - px(b), py(a) - py(b)]; }
  function v2Scale(a, s) { return [px(a) * s, py(a) * s]; }
  function v2Negate(a) { return [-px(a), -py(a)]; }
  function v2Dot(a, b) { return px(a) * px(b) + py(a) * py(b); }
  function v2Cross(a, b) { return px(a) * py(b) - py(a) * px(b); }
  function v2Length(a) {
    var x = px(a), y = py(a);
    return Math.sqrt(x * x + y * y);
  }
  function v2LengthSq(a) {
    var x = px(a), y = py(a);
    return x * x + y * y;
  }
  function v2Normalize(a) {
    var len = v2Length(a);
    if (len < EPS) return [0, 0];
    return [px(a) / len, py(a) / len];
  }
  function v2Distance(a, b) {
    return dist2d(px(a), py(a), px(b), py(b));
  }
  function v2DistanceSq(a, b) {
    return distSq2d(px(a), py(a), px(b), py(b));
  }
  function v2Lerp(a, b, t) {
    return [lerp(px(a), px(b), t), lerp(py(a), py(b), t)];
  }
  function v2Rotate(a, angle) {
    var c = Math.cos(angle);
    var s = Math.sin(angle);
    var x = px(a), y = py(a);
    return [x * c - y * s, x * s + y * c];
  }
  function v2RotateAround(a, center, angle) {
    var d = v2Rotate(v2Sub(a, center), angle);
    return v2Add(center, d);
  }
  function v2Reflect(a, normal) {
    var n = v2Normalize(normal);
    var d = 2 * v2Dot(a, n);
    return [px(a) - d * n[0], py(a) - d * n[1]];
  }
  function v2Project(a, onto) {
    var denom = v2LengthSq(onto);
    if (denom < EPS) return [0, 0];
    return v2Scale(onto, v2Dot(a, onto) / denom);
  }
  function v2Reject(a, onto) {
    return v2Sub(a, v2Project(a, onto));
  }
  function v2Perp(a) { return [-py(a), px(a)]; }
  function v2PerpCW(a) { return [py(a), -px(a)]; }
  function v2Angle(a) { return Math.atan2(py(a), px(a)); }
  function v2FromAngle(angle, length) {
    var len = length === undefined ? 1 : length;
    return [Math.cos(angle) * len, Math.sin(angle) * len];
  }
  function v2AngleBetween(a, b) {
    var denom = v2Length(a) * v2Length(b);
    if (denom < EPS) return 0;
    return Math.acos(clamp(v2Dot(a, b) / denom, -1, 1));
  }
  function v2SignedAngle(a, b) {
    return Math.atan2(v2Cross(a, b), v2Dot(a, b));
  }
  function v2Midpoint(a, b) {
    return [(px(a) + px(b)) / 2, (py(a) + py(b)) / 2];
  }
  function v2ClampLength(a, maxLength) {
    var len = v2Length(a);
    if (len <= maxLength || len < EPS) return v2(a);
    return v2Scale(a, maxLength / len);
  }
  function v2SetLength(a, length) {
    var n = v2Normalize(a);
    return [n[0] * length, n[1] * length];
  }
  function v2Min(a, b) {
    return [Math.min(px(a), px(b)), Math.min(py(a), py(b))];
  }
  function v2Max(a, b) {
    return [Math.max(px(a), px(b)), Math.max(py(a), py(b))];
  }
  function v2Abs(a) { return [Math.abs(px(a)), Math.abs(py(a))]; }
  function v2Floor(a) { return [Math.floor(px(a)), Math.floor(py(a))]; }
  function v2Ceil(a) { return [Math.ceil(px(a)), Math.ceil(py(a))]; }
  function v2Round(a) { return [Math.round(px(a)), Math.round(py(a))]; }
  function v2Equals(a, b, epsilon) {
    var e = epsilon === undefined ? EPS : epsilon;
    return Math.abs(px(a) - px(b)) <= e &&
      Math.abs(py(a) - py(b)) <= e;
  }
  function v2Clone(a) { return [px(a), py(a)]; }
  function v2ToObject(a) { return { x: px(a), y: py(a) }; }
  function v2Slerp(a, b, t) {
    var la = v2Length(a);
    var lb = v2Length(b);
    var ang = angleLerp(v2Angle(a), v2Angle(b), t);
    return v2FromAngle(ang, lerp(la, lb, t));
  }
  function v2MoveTowards(a, b, maxDelta) {
    var d = v2Sub(b, a);
    var len = v2Length(d);
    if (len <= maxDelta || len < EPS) return v2(b);
    return v2Add(a, v2Scale(d, maxDelta / len));
  }
  function v2Damp(a, b, lambda, dt) {
    var t = 1 - Math.exp(-lambda * dt);
    return v2Lerp(a, b, t);
  }
  function v2Transform(a, m) {
    /* m 為 2D affine [a,b,c,d,e,f]（canvas setTransform 順序） */
    var x = px(a), y = py(a);
    return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
  }
  function v2Average(points) {
    if (!points || points.length === 0) return [0, 0];
    var sx = 0, sy = 0;
    for (var i = 0; i < points.length; i++) {
      sx += px(points[i]);
      sy += py(points[i]);
    }
    return [sx / points.length, sy / points.length];
  }
  function v2Bounds(points) {
    if (!points || points.length === 0) {
      return { minX: 0, minY: 0, maxX: 0, maxY: 0, width: 0, height: 0 };
    }
    var minX = Infinity, minY = Infinity;
    var maxX = -Infinity, maxY = -Infinity;
    for (var i = 0; i < points.length; i++) {
      minX = Math.min(minX, px(points[i]));
      minY = Math.min(minY, py(points[i]));
      maxX = Math.max(maxX, px(points[i]));
      maxY = Math.max(maxY, py(points[i]));
    }
    return {
      minX: minX, minY: minY, maxX: maxX, maxY: maxY,
      width: maxX - minX, height: maxY - minY
    };
  }
  var vec2 = {
    create: v2, fromValues: v2, clone: v2Clone, add: v2Add, sub: v2Sub,
    subtract: v2Sub, scale: v2Scale, multiplyScalar: v2Scale,
    negate: v2Negate, dot: v2Dot, cross: v2Cross, length: v2Length,
    len: v2Length, lengthSq: v2LengthSq, squaredLength: v2LengthSq,
    normalize: v2Normalize, distance: v2Distance, dist: v2Distance,
    distanceSq: v2DistanceSq, lerp: v2Lerp, rotate: v2Rotate,
    rotate2: v2Rotate, rotateAround: v2RotateAround, reflect: v2Reflect,
    project: v2Project, reject: v2Reject, perp: v2Perp,
    perpendicular: v2Perp, perpCW: v2PerpCW, angle: v2Angle,
    fromAngle: v2FromAngle, angleBetween: v2AngleBetween,
    signedAngle: v2SignedAngle, midpoint: v2Midpoint,
    clampLength: v2ClampLength, setLength: v2SetLength, min: v2Min,
    max: v2Max, abs: v2Abs, floor: v2Floor, ceil: v2Ceil,
    round: v2Round, equals: v2Equals, toObject: v2ToObject,
    slerp: v2Slerp, moveTowards: v2MoveTowards, damp: v2Damp,
    transform: v2Transform, average: v2Average, bounds: v2Bounds,
    zero: function () { return [0, 0]; },
    one: function () { return [1, 1]; },
    up: function () { return [0, -1]; },
    down: function () { return [0, 1]; },
    left: function () { return [-1, 0]; },
    right: function () { return [1, 0]; }
  };

  /* ================= vec3 ================= */

  function v3(x, y, z) {
    if (x !== undefined && typeof x === 'object') {
      return [px(x), py(x), pz(x)];
    }
    return [num(x), num(y), num(z)];
  }
  function v3Add(a, b) { return [px(a) + px(b), py(a) + py(b), pz(a) + pz(b)]; }
  function v3Sub(a, b) { return [px(a) - px(b), py(a) - py(b), pz(a) - pz(b)]; }
  function v3Scale(a, s) { return [px(a) * s, py(a) * s, pz(a) * s]; }
  function v3Negate(a) { return [-px(a), -py(a), -pz(a)]; }
  function v3Dot(a, b) {
    return px(a) * px(b) + py(a) * py(b) + pz(a) * pz(b);
  }
  function v3Cross(a, b) {
    return [
      py(a) * pz(b) - pz(a) * py(b),
      pz(a) * px(b) - px(a) * pz(b),
      px(a) * py(b) - py(a) * px(b)
    ];
  }
  function v3Length(a) {
    return hypot3(px(a), py(a), pz(a));
  }
  function v3LengthSq(a) {
    var x = px(a), y = py(a), z = pz(a);
    return x * x + y * y + z * z;
  }
  function v3Normalize(a) {
    var len = v3Length(a);
    if (len < EPS) return [0, 0, 0];
    return [px(a) / len, py(a) / len, pz(a) / len];
  }
  function v3Distance(a, b) {
    return v3Length(v3Sub(a, b));
  }
  function v3DistanceSq(a, b) {
    return v3LengthSq(v3Sub(a, b));
  }
  function v3Lerp(a, b, t) {
    return [
      lerp(px(a), px(b), t),
      lerp(py(a), py(b), t),
      lerp(pz(a), pz(b), t)
    ];
  }
  function v3Reflect(a, normal) {
    var n = v3Normalize(normal);
    var d = 2 * v3Dot(a, n);
    return [px(a) - d * n[0], py(a) - d * n[1], pz(a) - d * n[2]];
  }
  function v3Project(a, onto) {
    var denom = v3LengthSq(onto);
    if (denom < EPS) return [0, 0, 0];
    return v3Scale(onto, v3Dot(a, onto) / denom);
  }
  function v3Reject(a, onto) {
    return v3Sub(a, v3Project(a, onto));
  }
  function v3RotateX(a, angle) {
    var c = Math.cos(angle), s = Math.sin(angle);
    var y = py(a), z = pz(a);
    return [px(a), y * c - z * s, y * s + z * c];
  }
  function v3RotateY(a, angle) {
    var c = Math.cos(angle), s = Math.sin(angle);
    var x = px(a), z = pz(a);
    return [x * c + z * s, py(a), -x * s + z * c];
  }
  function v3RotateZ(a, angle) {
    var c = Math.cos(angle), s = Math.sin(angle);
    var x = px(a), y = py(a);
    return [x * c - y * s, x * s + y * c, pz(a)];
  }
  function v3RotateAxis(a, axis, angle) {
    var k = v3Normalize(axis);
    var c = Math.cos(angle);
    var s = Math.sin(angle);
    var term1 = v3Scale(a, c);
    var term2 = v3Scale(v3Cross(k, a), s);
    var term3 = v3Scale(k, v3Dot(k, a) * (1 - c));
    return v3Add(v3Add(term1, term2), term3);
  }
  function v3AngleBetween(a, b) {
    var denom = v3Length(a) * v3Length(b);
    if (denom < EPS) return 0;
    return Math.acos(clamp(v3Dot(a, b) / denom, -1, 1));
  }
  function v3Midpoint(a, b) {
    return v3Scale(v3Add(a, b), 0.5);
  }
  function v3ClampLength(a, maxLength) {
    var len = v3Length(a);
    if (len <= maxLength || len < EPS) return v3(a);
    return v3Scale(a, maxLength / len);
  }
  function v3SetLength(a, length) {
    return v3Scale(v3Normalize(a), length);
  }
  function v3Min(a, b) {
    return [Math.min(px(a), px(b)), Math.min(py(a), py(b)),
      Math.min(pz(a), pz(b))];
  }
  function v3Max(a, b) {
    return [Math.max(px(a), px(b)), Math.max(py(a), py(b)),
      Math.max(pz(a), pz(b))];
  }
  function v3Abs(a) {
    return [Math.abs(px(a)), Math.abs(py(a)), Math.abs(pz(a))];
  }
  function v3Equals(a, b, epsilon) {
    var e = epsilon === undefined ? EPS : epsilon;
    return Math.abs(px(a) - px(b)) <= e &&
      Math.abs(py(a) - py(b)) <= e &&
      Math.abs(pz(a) - pz(b)) <= e;
  }
  function v3Clone(a) { return [px(a), py(a), pz(a)]; }
  function v3ToObject(a) { return { x: px(a), y: py(a), z: pz(a) }; }
  function v3Slerp(a, b, t) {
    var na = v3Normalize(a);
    var nb = v3Normalize(b);
    var dot = clamp(v3Dot(na, nb), -1, 1);
    var theta = Math.acos(dot) * t;
    var rel = v3Normalize(v3Sub(nb, v3Scale(na, dot)));
    var dir = v3Add(v3Scale(na, Math.cos(theta)),
      v3Scale(rel, Math.sin(theta)));
    return v3Scale(dir, lerp(v3Length(a), v3Length(b), t));
  }
  function v3MoveTowards(a, b, maxDelta) {
    var d = v3Sub(b, a);
    var len = v3Length(d);
    if (len <= maxDelta || len < EPS) return v3(b);
    return v3Add(a, v3Scale(d, maxDelta / len));
  }
  function v3Damp(a, b, lambda, dt) {
    return v3Lerp(a, b, 1 - Math.exp(-lambda * dt));
  }
  function v3TriangleNormal(a, b, c) {
    return v3Normalize(v3Cross(v3Sub(b, a), v3Sub(c, a)));
  }
  function v3TriangleArea(a, b, c) {
    return 0.5 * v3Length(v3Cross(v3Sub(b, a), v3Sub(c, a)));
  }
  function v3Barycentric(p, a, b, c) {
    var v0 = v3Sub(b, a);
    var v1 = v3Sub(c, a);
    var v2v = v3Sub(p, a);
    var d00 = v3Dot(v0, v0);
    var d01 = v3Dot(v0, v1);
    var d11 = v3Dot(v1, v1);
    var d20 = v3Dot(v2v, v0);
    var d21 = v3Dot(v2v, v1);
    var denom = d00 * d11 - d01 * d01;
    if (Math.abs(denom) < EPS) return [1, 0, 0];
    var v = (d11 * d20 - d01 * d21) / denom;
    var w = (d00 * d21 - d01 * d20) / denom;
    return [1 - v - w, v, w];
  }
  function v3Average(points) {
    if (!points || points.length === 0) return [0, 0, 0];
    var s = [0, 0, 0];
    for (var i = 0; i < points.length; i++) s = v3Add(s, points[i]);
    return v3Scale(s, 1 / points.length);
  }
  function v3Bounds(points) {
    var min = [Infinity, Infinity, Infinity];
    var max = [-Infinity, -Infinity, -Infinity];
    for (var i = 0; i < (points || []).length; i++) {
      min = v3Min(min, points[i]);
      max = v3Max(max, points[i]);
    }
    if (!points || points.length === 0) {
      min = [0, 0, 0]; max = [0, 0, 0];
    }
    return { min: min, max: max, size: v3Sub(max, min),
      center: v3Midpoint(min, max) };
  }
  function v3ToSpherical(a) {
    var r = v3Length(a);
    return {
      radius: r,
      theta: Math.atan2(px(a), pz(a)),
      phi: r < EPS ? 0 : Math.acos(clamp(py(a) / r, -1, 1))
    };
  }
  function v3FromSpherical(radius, theta, phi) {
    var sp = Math.sin(phi);
    return [
      radius * sp * Math.sin(theta),
      radius * Math.cos(phi),
      radius * sp * Math.cos(theta)
    ];
  }
  var vec3 = {
    create: v3, fromValues: v3, clone: v3Clone, add: v3Add, sub: v3Sub,
    subtract: v3Sub, scale: v3Scale, multiplyScalar: v3Scale,
    negate: v3Negate, dot: v3Dot, cross: v3Cross, length: v3Length,
    len: v3Length, lengthSq: v3LengthSq, squaredLength: v3LengthSq,
    normalize: v3Normalize, distance: v3Distance, dist: v3Distance,
    distanceSq: v3DistanceSq, lerp: v3Lerp, reflect: v3Reflect,
    project: v3Project, reject: v3Reject, rotateX: v3RotateX,
    rotateY: v3RotateY, rotateZ: v3RotateZ, rotateAxis: v3RotateAxis,
    rotate: v3RotateAxis, angleBetween: v3AngleBetween,
    midpoint: v3Midpoint, clampLength: v3ClampLength,
    setLength: v3SetLength, min: v3Min, max: v3Max, abs: v3Abs,
    equals: v3Equals, toObject: v3ToObject, slerp: v3Slerp,
    moveTowards: v3MoveTowards, damp: v3Damp,
    triangleNormal: v3TriangleNormal, triangleArea: v3TriangleArea,
    barycentric: v3Barycentric, average: v3Average, bounds: v3Bounds,
    toSpherical: v3ToSpherical, fromSpherical: v3FromSpherical,
    zero: function () { return [0, 0, 0]; },
    one: function () { return [1, 1, 1]; },
    up: function () { return [0, 1, 0]; },
    down: function () { return [0, -1, 0]; },
    left: function () { return [-1, 0, 0]; },
    right: function () { return [1, 0, 0]; },
    forward: function () { return [0, 0, -1]; },
    back: function () { return [0, 0, 1]; }
  };

  /* ================= 四元數 ================= */

  function quatIdentity() { return [0, 0, 0, 1]; }
  function quatFromAxisAngle(axis, angle) {
    var n = v3Normalize(axis);
    var s = Math.sin(angle / 2);
    return [n[0] * s, n[1] * s, n[2] * s, Math.cos(angle / 2)];
  }
  function quatMultiply(a, b) {
    var ax = a[0], ay = a[1], az = a[2], aw = a[3];
    var bx = b[0], by = b[1], bz = b[2], bw = b[3];
    return [
      aw * bx + ax * bw + ay * bz - az * by,
      aw * by - ax * bz + ay * bw + az * bx,
      aw * bz + ax * by - ay * bx + az * bw,
      aw * bw - ax * bx - ay * by - az * bz
    ];
  }
  function quatNormalize(q) {
    var len = Math.sqrt(q[0] * q[0] + q[1] * q[1] +
      q[2] * q[2] + q[3] * q[3]);
    if (len < EPS) return quatIdentity();
    return [q[0] / len, q[1] / len, q[2] / len, q[3] / len];
  }
  function quatConjugate(q) { return [-q[0], -q[1], -q[2], q[3]]; }
  function quatInvert(q) {
    var lenSq = q[0] * q[0] + q[1] * q[1] + q[2] * q[2] + q[3] * q[3];
    if (lenSq < EPS) return quatIdentity();
    var c = quatConjugate(q);
    return [c[0] / lenSq, c[1] / lenSq, c[2] / lenSq, c[3] / lenSq];
  }
  function quatDot(a, b) {
    return a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3];
  }
  function quatRotateVec3(q, v) {
    var u = [q[0], q[1], q[2]];
    var s = q[3];
    var term1 = v3Scale(u, 2 * v3Dot(u, v));
    var term2 = v3Scale(v, s * s - v3Dot(u, u));
    var term3 = v3Scale(v3Cross(u, v), 2 * s);
    return v3Add(v3Add(term1, term2), term3);
  }
  function quatSlerp(a, b, t) {
    var qa = quatNormalize(a);
    var qb = quatNormalize(b);
    var dot = quatDot(qa, qb);
    if (dot < 0) {
      qb = [-qb[0], -qb[1], -qb[2], -qb[3]];
      dot = -dot;
    }
    if (dot > 0.9995) {
      return quatNormalize([
        lerp(qa[0], qb[0], t), lerp(qa[1], qb[1], t),
        lerp(qa[2], qb[2], t), lerp(qa[3], qb[3], t)
      ]);
    }
    var theta = Math.acos(clamp(dot, -1, 1));
    var sinTheta = Math.sin(theta);
    var wa = Math.sin((1 - t) * theta) / sinTheta;
    var wb = Math.sin(t * theta) / sinTheta;
    return [
      wa * qa[0] + wb * qb[0], wa * qa[1] + wb * qb[1],
      wa * qa[2] + wb * qb[2], wa * qa[3] + wb * qb[3]
    ];
  }
  function quatFromEuler(x, y, z) {
    var qx = quatFromAxisAngle([1, 0, 0], x || 0);
    var qy = quatFromAxisAngle([0, 1, 0], y || 0);
    var qz = quatFromAxisAngle([0, 0, 1], z || 0);
    return quatMultiply(quatMultiply(qy, qx), qz);
  }
  function quatToAxisAngle(q) {
    var n = quatNormalize(q);
    var w = clamp(n[3], -1, 1);
    var angle = 2 * Math.acos(w);
    var s = Math.sqrt(Math.max(0, 1 - w * w));
    if (s < EPS) return { axis: [1, 0, 0], angle: angle };
    return { axis: [n[0] / s, n[1] / s, n[2] / s], angle: angle };
  }
  var quat = {
    identity: quatIdentity, fromAxisAngle: quatFromAxisAngle,
    multiply: quatMultiply, normalize: quatNormalize,
    conjugate: quatConjugate, invert: quatInvert, inverse: quatInvert,
    dot: quatDot, rotateVec3: quatRotateVec3, slerp: quatSlerp,
    fromEuler: quatFromEuler, toAxisAngle: quatToAxisAngle
  };

  /* ================= mat4（column-major） ================= */

  function mat4Identity() {
    return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  }
  function mat4Clone(m) {
    return m.slice(0, 16);
  }
  function mat4Multiply(a, b) {
    var out = new Array(16);
    for (var col = 0; col < 4; col++) {
      for (var row = 0; row < 4; row++) {
        var sum = 0;
        for (var k = 0; k < 4; k++) {
          sum += a[k * 4 + row] * b[col * 4 + k];
        }
        out[col * 4 + row] = sum;
      }
    }
    return out;
  }
  function mat4Perspective(fovy, aspect, near, far) {
    var f = 1 / Math.tan(fovy / 2);
    var nf = 1 / (near - far);
    return [
      f / aspect, 0, 0, 0,
      0, f, 0, 0,
      0, 0, (far + near) * nf, -1,
      0, 0, 2 * far * near * nf, 0
    ];
  }
  function mat4Ortho(left, right, bottom, top, near, far) {
    var lr = 1 / (left - right);
    var bt = 1 / (bottom - top);
    var nf = 1 / (near - far);
    return [
      -2 * lr, 0, 0, 0,
      0, -2 * bt, 0, 0,
      0, 0, 2 * nf, 0,
      (left + right) * lr, (top + bottom) * bt,
      (far + near) * nf, 1
    ];
  }
  function mat4Frustum(left, right, bottom, top, near, far) {
    var rl = 1 / (right - left);
    var tb = 1 / (top - bottom);
    var nf = 1 / (near - far);
    return [
      near * 2 * rl, 0, 0, 0,
      0, near * 2 * tb, 0, 0,
      (right + left) * rl, (top + bottom) * tb,
      (far + near) * nf, -1,
      0, 0, far * near * 2 * nf, 0
    ];
  }
  function mat4LookAt(eye, center, up) {
    var zAxis = v3Normalize(v3Sub(eye, center));
    var xAxis = v3Normalize(v3Cross(up, zAxis));
    if (v3LengthSq(xAxis) < EPS) xAxis = [1, 0, 0];
    var yAxis = v3Cross(zAxis, xAxis);
    return [
      xAxis[0], yAxis[0], zAxis[0], 0,
      xAxis[1], yAxis[1], zAxis[1], 0,
      xAxis[2], yAxis[2], zAxis[2], 0,
      -v3Dot(xAxis, eye), -v3Dot(yAxis, eye), -v3Dot(zAxis, eye), 1
    ];
  }
  function mat4Translation(x, y, z) {
    if (x !== undefined && typeof x === 'object') {
      z = pz(x); y = py(x); x = px(x);
    }
    var m = mat4Identity();
    m[12] = num(x); m[13] = num(y); m[14] = num(z);
    return m;
  }
  function mat4Translate(m, x, y, z) {
    return mat4Multiply(m, mat4Translation(x, y, z));
  }
  function mat4Scaling(x, y, z) {
    if (x !== undefined && typeof x === 'object') {
      z = pz(x); y = py(x); x = px(x);
    }
    if (y === undefined) { y = x; z = x; }
    var m = mat4Identity();
    m[0] = num(x, 1); m[5] = num(y, 1); m[10] = num(z, 1);
    return m;
  }
  function mat4Scale(m, x, y, z) {
    return mat4Multiply(m, mat4Scaling(x, y, z));
  }
  function mat4RotationX(angle) {
    var c = Math.cos(angle), s = Math.sin(angle);
    return [1, 0, 0, 0, 0, c, s, 0, 0, -s, c, 0, 0, 0, 0, 1];
  }
  function mat4RotationY(angle) {
    var c = Math.cos(angle), s = Math.sin(angle);
    return [c, 0, -s, 0, 0, 1, 0, 0, s, 0, c, 0, 0, 0, 0, 1];
  }
  function mat4RotationZ(angle) {
    var c = Math.cos(angle), s = Math.sin(angle);
    return [c, s, 0, 0, -s, c, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  }
  function mat4RotateX(m, angle) {
    return mat4Multiply(m, mat4RotationX(angle));
  }
  function mat4RotateY(m, angle) {
    return mat4Multiply(m, mat4RotationY(angle));
  }
  function mat4RotateZ(m, angle) {
    return mat4Multiply(m, mat4RotationZ(angle));
  }
  function mat4RotationAxis(axis, angle) {
    var n = v3Normalize(axis);
    var x = n[0], y = n[1], z = n[2];
    var c = Math.cos(angle);
    var s = Math.sin(angle);
    var t = 1 - c;
    return [
      t * x * x + c, t * x * y + s * z, t * x * z - s * y, 0,
      t * x * y - s * z, t * y * y + c, t * y * z + s * x, 0,
      t * x * z + s * y, t * y * z - s * x, t * z * z + c, 0,
      0, 0, 0, 1
    ];
  }
  function mat4RotateAxis(m, axis, angle) {
    return mat4Multiply(m, mat4RotationAxis(axis, angle));
  }
  function mat4FromEuler(x, y, z) {
    var m = mat4RotationY(y || 0);
    m = mat4Multiply(m, mat4RotationX(x || 0));
    m = mat4Multiply(m, mat4RotationZ(z || 0));
    return m;
  }
  function mat4FromQuat(q) {
    var n = quatNormalize(q);
    var x = n[0], y = n[1], z = n[2], w = n[3];
    var xx = x * x, yy = y * y, zz = z * z;
    var xy = x * y, xz = x * z, yz = y * z;
    var wx = w * x, wy = w * y, wz = w * z;
    return [
      1 - 2 * (yy + zz), 2 * (xy + wz), 2 * (xz - wy), 0,
      2 * (xy - wz), 1 - 2 * (xx + zz), 2 * (yz + wx), 0,
      2 * (xz + wy), 2 * (yz - wx), 1 - 2 * (xx + yy), 0,
      0, 0, 0, 1
    ];
  }
  function mat4Compose(position, rotationQuat, scaleVec) {
    var m = mat4FromQuat(rotationQuat || quatIdentity());
    var s = scaleVec || [1, 1, 1];
    m = mat4Multiply(m, mat4Scaling(s));
    m[12] = px(position || [0, 0, 0]);
    m[13] = py(position || [0, 0, 0]);
    m[14] = pz(position || [0, 0, 0]);
    return m;
  }
  function mat4TransformPoint(m, p) {
    var x = px(p), y = py(p), z = pz(p);
    var w = m[3] * x + m[7] * y + m[11] * z + m[15];
    var iw = Math.abs(w) < EPS ? 1 : 1 / w;
    return [
      (m[0] * x + m[4] * y + m[8] * z + m[12]) * iw,
      (m[1] * x + m[5] * y + m[9] * z + m[13]) * iw,
      (m[2] * x + m[6] * y + m[10] * z + m[14]) * iw
    ];
  }
  function mat4TransformDirection(m, v) {
    var x = px(v), y = py(v), z = pz(v);
    return v3Normalize([
      m[0] * x + m[4] * y + m[8] * z,
      m[1] * x + m[5] * y + m[9] * z,
      m[2] * x + m[6] * y + m[10] * z
    ]);
  }
  function mat4TransformVec4(m, v) {
    var x = v[0], y = v[1], z = v[2], w = v[3];
    return [
      m[0] * x + m[4] * y + m[8] * z + m[12] * w,
      m[1] * x + m[5] * y + m[9] * z + m[13] * w,
      m[2] * x + m[6] * y + m[10] * z + m[14] * w,
      m[3] * x + m[7] * y + m[11] * z + m[15] * w
    ];
  }
  function mat4Transpose(m) {
    var out = new Array(16);
    for (var r = 0; r < 4; r++) {
      for (var c = 0; c < 4; c++) out[c * 4 + r] = m[r * 4 + c];
    }
    return out;
  }
  function mat4Determinant(m) {
    var a00 = m[0], a01 = m[1], a02 = m[2], a03 = m[3];
    var a10 = m[4], a11 = m[5], a12 = m[6], a13 = m[7];
    var a20 = m[8], a21 = m[9], a22 = m[10], a23 = m[11];
    var a30 = m[12], a31 = m[13], a32 = m[14], a33 = m[15];
    var b00 = a00 * a11 - a01 * a10;
    var b01 = a00 * a12 - a02 * a10;
    var b02 = a00 * a13 - a03 * a10;
    var b03 = a01 * a12 - a02 * a11;
    var b04 = a01 * a13 - a03 * a11;
    var b05 = a02 * a13 - a03 * a12;
    var b06 = a20 * a31 - a21 * a30;
    var b07 = a20 * a32 - a22 * a30;
    var b08 = a20 * a33 - a23 * a30;
    var b09 = a21 * a32 - a22 * a31;
    var b10 = a21 * a33 - a23 * a31;
    var b11 = a22 * a33 - a23 * a32;
    return b00 * b11 - b01 * b10 + b02 * b09 +
      b03 * b08 - b04 * b07 + b05 * b06;
  }
  function mat4Invert(m) {
    /* 一般式 Gauss-Jordan 消去（含部分樞軸），奇異時回傳 null。 */
    var aug = [];
    var r, c, k;
    for (r = 0; r < 4; r++) {
      aug.push([]);
      for (c = 0; c < 4; c++) aug[r].push(m[c * 4 + r]);
      for (c = 0; c < 4; c++) aug[r].push(r === c ? 1 : 0);
    }
    for (c = 0; c < 4; c++) {
      var pivot = c;
      for (r = c + 1; r < 4; r++) {
        if (Math.abs(aug[r][c]) > Math.abs(aug[pivot][c])) pivot = r;
      }
      if (Math.abs(aug[pivot][c]) < 1e-15) return null;
      if (pivot !== c) {
        var tmp = aug[c]; aug[c] = aug[pivot]; aug[pivot] = tmp;
      }
      var div = aug[c][c];
      for (k = 0; k < 8; k++) aug[c][k] /= div;
      for (r = 0; r < 4; r++) {
        if (r === c) continue;
        var factor = aug[r][c];
        if (factor === 0) continue;
        for (k = 0; k < 8; k++) aug[r][k] -= factor * aug[c][k];
      }
    }
    var out = new Array(16);
    for (r = 0; r < 4; r++) {
      for (c = 0; c < 4; c++) out[c * 4 + r] = aug[r][4 + c];
    }
    return out;
  }
  function mat4NormalMatrix(m) {
    var inv = mat4Invert(m);
    if (!inv) return mat4Identity().slice(0, 9);
    var t = mat4Transpose(inv);
    return [t[0], t[1], t[2], t[4], t[5], t[6], t[8], t[9], t[10]];
  }
  function mat4GetTranslation(m) {
    return [m[12], m[13], m[14]];
  }
  function mat4GetScale(m) {
    return [
      hypot3(m[0], m[1], m[2]),
      hypot3(m[4], m[5], m[6]),
      hypot3(m[8], m[9], m[10])
    ];
  }
  function mat4Equals(a, b, epsilon) {
    var e = epsilon === undefined ? EPS : epsilon;
    for (var i = 0; i < 16; i++) {
      if (Math.abs(a[i] - b[i]) > e) return false;
    }
    return true;
  }
  function mat4Project(m, p, viewport) {
    var clip = mat4TransformVec4(m, [px(p), py(p), pz(p), 1]);
    if (Math.abs(clip[3]) < EPS) return null;
    var ndc = [clip[0] / clip[3], clip[1] / clip[3], clip[2] / clip[3]];
    if (!viewport) return ndc;
    return [
      viewport.x + (ndc[0] + 1) / 2 * viewport.w,
      viewport.y + (1 - ndc[1]) / 2 * viewport.h,
      ndc[2]
    ];
  }
  function mat4Unproject(m, screen, viewport) {
    var inv = mat4Invert(m);
    if (!inv) return null;
    var ndcX = ((px(screen) - viewport.x) / viewport.w) * 2 - 1;
    var ndcY = 1 - ((py(screen) - viewport.y) / viewport.h) * 2;
    var ndcZ = pz(screen);
    return mat4TransformPoint(inv, [ndcX, ndcY, ndcZ]);
  }
  var mat4 = {
    identity: mat4Identity, clone: mat4Clone, multiply: mat4Multiply,
    perspective: mat4Perspective, ortho: mat4Ortho,
    orthographic: mat4Ortho, frustum: mat4Frustum, lookAt: mat4LookAt,
    translation: mat4Translation, translate: mat4Translate,
    scaling: mat4Scaling, scale: mat4Scale,
    rotationX: mat4RotationX, rotationY: mat4RotationY,
    rotationZ: mat4RotationZ, rotateX: mat4RotateX,
    rotateY: mat4RotateY, rotateZ: mat4RotateZ,
    rotationAxis: mat4RotationAxis, rotateAxis: mat4RotateAxis,
    fromEuler: mat4FromEuler, fromQuat: mat4FromQuat,
    compose: mat4Compose, transformPoint: mat4TransformPoint,
    transformDirection: mat4TransformDirection,
    transformVec4: mat4TransformVec4, transpose: mat4Transpose,
    determinant: mat4Determinant, invert: mat4Invert,
    inverse: mat4Invert, normalMatrix: mat4NormalMatrix,
    getTranslation: mat4GetTranslation, getScale: mat4GetScale,
    equals: mat4Equals, project: mat4Project, unproject: mat4Unproject
  };

  /* 2D affine [a,b,c,d,e,f]：x' = a x + c y + e，y' = b x + d y + f */
  function affineIdentity() { return [1, 0, 0, 1, 0, 0]; }
  function affineMultiply(m, n) {
    return [
      m[0] * n[0] + m[2] * n[1],
      m[1] * n[0] + m[3] * n[1],
      m[0] * n[2] + m[2] * n[3],
      m[1] * n[2] + m[3] * n[3],
      m[0] * n[4] + m[2] * n[5] + m[4],
      m[1] * n[4] + m[3] * n[5] + m[5]
    ];
  }
  function affineTranslation(x, y) { return [1, 0, 0, 1, x, y]; }
  function affineRotation(angle) {
    var c = Math.cos(angle), s = Math.sin(angle);
    return [c, s, -s, c, 0, 0];
  }
  function affineScaling(x, y) {
    return [x, 0, 0, y === undefined ? x : y, 0, 0];
  }
  function affineInvert(m) {
    var det = m[0] * m[3] - m[1] * m[2];
    if (Math.abs(det) < 1e-15) return null;
    var inv = 1 / det;
    return [
      m[3] * inv, -m[1] * inv, -m[2] * inv, m[0] * inv,
      (m[2] * m[5] - m[3] * m[4]) * inv,
      (m[1] * m[4] - m[0] * m[5]) * inv
    ];
  }
  function affineApply(m, p) {
    return v2Transform(p, m);
  }
  function affineFromTRS(pos, angle, scaleVec) {
    var m = affineTranslation(px(pos), py(pos));
    m = affineMultiply(m, affineRotation(angle || 0));
    var s = scaleVec || [1, 1];
    m = affineMultiply(m, affineScaling(px(s), py(s)));
    return m;
  }
  var affine2d = {
    identity: affineIdentity, multiply: affineMultiply,
    translation: affineTranslation, rotation: affineRotation,
    scaling: affineScaling, invert: affineInvert, inverse: affineInvert,
    apply: affineApply, transformPoint: affineApply, fromTRS: affineFromTRS
  };

  /* ================= 2D 幾何 ================= */

  function cross2(ax, ay, bx, by) {
    return ax * by - ay * bx;
  }
  function orient(a, b, c) {
    return cross2(px(b) - px(a), py(b) - py(a),
      px(c) - px(a), py(c) - py(a));
  }
  function pointOnSegment(p, a, b, epsilon) {
    var e = epsilon === undefined ? 1e-9 : epsilon;
    if (Math.abs(orient(a, b, p)) > e *
        Math.max(1, dist2d(a, b))) return false;
    return px(p) >= Math.min(px(a), px(b)) - e &&
      px(p) <= Math.max(px(a), px(b)) + e &&
      py(p) >= Math.min(py(a), py(b)) - e &&
      py(p) <= Math.max(py(a), py(b)) + e;
  }
  function closestPointOnSegment(p, a, b) {
    var abx = px(b) - px(a);
    var aby = py(b) - py(a);
    var lenSq = abx * abx + aby * aby;
    var t = lenSq < EPS ? 0
      : clamp(((px(p) - px(a)) * abx + (py(p) - py(a)) * aby) / lenSq, 0, 1);
    return {
      point: likePoint(p, px(a) + abx * t, py(a) + aby * t),
      t: t,
      distance: dist2d(p, [px(a) + abx * t, py(a) + aby * t])
    };
  }
  function segmentDistance(p, a, b) {
    /* 支援 segmentDistance(p,a,b) 與 segmentDistance(a,b,c,d)（兩線段） */
    if (arguments.length === 4) {
      var c = b, d = arguments[3];
      /* 此處參數為 (a,b,c,d)：重新對應 */
      var s1a = p, s1b = a, s2a = c, s2b = d;
      if (segmentIntersect(s1a, s1b, s2a, s2b)) return 0;
      return Math.min(
        segmentDistance(s1a, s2a, s2b),
        segmentDistance(s1b, s2a, s2b),
        segmentDistance(s2a, s1a, s1b),
        segmentDistance(s2b, s1a, s1b));
    }
    return closestPointOnSegment(p, a, b).distance;
  }
  function segmentIntersect(a, b, c, d) {
    var r = [px(b) - px(a), py(b) - py(a)];
    var s = [px(d) - px(c), py(d) - py(c)];
    var denom = cross2(r[0], r[1], s[0], s[1]);
    var qp = [px(c) - px(a), py(c) - py(a)];
    if (Math.abs(denom) < 1e-15) {
      /* 平行：共線重疊時回傳重疊段中點，否則 null */
      if (Math.abs(cross2(qp[0], qp[1], r[0], r[1])) > 1e-12) return null;
      var candidates = [];
      if (pointOnSegment(a, c, d)) candidates.push(a);
      if (pointOnSegment(b, c, d)) candidates.push(b);
      if (pointOnSegment(c, a, b)) candidates.push(c);
      if (pointOnSegment(d, a, b)) candidates.push(d);
      if (candidates.length === 0) return null;
      var avg = v2Average(candidates);
      return likePoint(a, avg[0], avg[1]);
    }
    var t = cross2(qp[0], qp[1], s[0], s[1]) / denom;
    var u = cross2(qp[0], qp[1], r[0], r[1]) / denom;
    if (t < -1e-12 || t > 1 + 1e-12 || u < -1e-12 || u > 1 + 1e-12) {
      return null;
    }
    t = clamp01(t);
    return likePoint(a, px(a) + r[0] * t, py(a) + r[1] * t);
  }
  function lineIntersect(a, b, c, d) {
    var r = [px(b) - px(a), py(b) - py(a)];
    var s = [px(d) - px(c), py(d) - py(c)];
    var denom = cross2(r[0], r[1], s[0], s[1]);
    if (Math.abs(denom) < 1e-15) return null;
    var qp = [px(c) - px(a), py(c) - py(a)];
    var t = cross2(qp[0], qp[1], s[0], s[1]) / denom;
    return likePoint(a, px(a) + r[0] * t, py(a) + r[1] * t);
  }
  function pointInPolygon(point, polygon) {
    if (!polygon || polygon.length < 3) return false;
    var x = px(point), y = py(point);
    var inside = false;
    var n = polygon.length;
    for (var i = 0, j = n - 1; i < n; j = i++) {
      var xi = px(polygon[i]), yi = py(polygon[i]);
      var xj = px(polygon[j]), yj = py(polygon[j]);
      if (pointOnSegment(point, polygon[j], polygon[i], 1e-9)) {
        return true; /* 邊界視為內部 */
      }
      var crosses = (yi > y) !== (yj > y);
      if (crosses) {
        var xAtY = xi + (y - yi) * (xj - xi) / (yj - yi);
        if (x < xAtY) inside = !inside;
      }
    }
    return inside;
  }
  function pointInTriangle(p, a, b, c) {
    var d1 = orient(a, b, p);
    var d2 = orient(b, c, p);
    var d3 = orient(c, a, p);
    var hasNeg = d1 < -EPS || d2 < -EPS || d3 < -EPS;
    var hasPos = d1 > EPS || d2 > EPS || d3 > EPS;
    return !(hasNeg && hasPos);
  }
  function pointInCircle(p, center, radius) {
    return distSq2d(p, center) <= radius * radius + EPS;
  }
  function pointInRect(p, rect) {
    var x = rect.x !== undefined ? rect.x : rect.minX;
    var y = rect.y !== undefined ? rect.y : rect.minY;
    var w = rect.w !== undefined ? rect.w
      : (rect.width !== undefined ? rect.width : rect.maxX - rect.minX);
    var h = rect.h !== undefined ? rect.h
      : (rect.height !== undefined ? rect.height : rect.maxY - rect.minY);
    return px(p) >= x && px(p) <= x + w && py(p) >= y && py(p) <= y + h;
  }
  function polygonArea(polygon) {
    var sum = 0;
    var n = polygon.length;
    for (var i = 0; i < n; i++) {
      var a = polygon[i];
      var b = polygon[(i + 1) % n];
      sum += px(a) * py(b) - px(b) * py(a);
    }
    return sum / 2; /* 有號面積：CCW 為正（數學座標） */
  }
  function polygonCentroid(polygon) {
    var area2 = 0;
    var cx = 0;
    var cy = 0;
    var n = polygon.length;
    for (var i = 0; i < n; i++) {
      var a = polygon[i];
      var b = polygon[(i + 1) % n];
      var cr = px(a) * py(b) - px(b) * py(a);
      area2 += cr;
      cx += (px(a) + px(b)) * cr;
      cy += (py(a) + py(b)) * cr;
    }
    if (Math.abs(area2) < EPS) {
      var avg = v2Average(polygon);
      return likePoint(polygon[0], avg[0], avg[1]);
    }
    return likePoint(polygon[0], cx / (3 * area2), cy / (3 * area2));
  }
  function polygonBBox(polygon) {
    var b = v2Bounds(polygon || []);
    return {
      minX: b.minX, minY: b.minY, maxX: b.maxX, maxY: b.maxY,
      x: b.minX, y: b.minY, w: b.width, h: b.height,
      width: b.width, height: b.height,
      centerX: (b.minX + b.maxX) / 2, centerY: (b.minY + b.maxY) / 2
    };
  }
  function polylineLength(points, closed) {
    var total = 0;
    for (var i = 1; i < points.length; i++) {
      total += dist2d(points[i - 1], points[i]);
    }
    if (closed && points.length > 2) {
      total += dist2d(points[points.length - 1], points[0]);
    }
    return total;
  }
  function polygonPerimeter(polygon) {
    return polylineLength(polygon, true);
  }
  function pointAtDistance(points, distance, closed) {
    if (!points || points.length === 0) return null;
    var remaining = distance;
    var n = points.length;
    var segments = closed ? n : n - 1;
    for (var i = 0; i < segments; i++) {
      var a = points[i];
      var b = points[(i + 1) % n];
      var len = dist2d(a, b);
      if (remaining <= len) {
        var t = len < EPS ? 0 : remaining / len;
        return likePoint(a, lerp(px(a), px(b), t), lerp(py(a), py(b), t));
      }
      remaining -= len;
    }
    return clonePoint(points[n - 1]);
  }
  function resamplePolyline(points, spacing, closed) {
    var total = polylineLength(points, closed);
    if (total < EPS || spacing <= 0) return points.slice();
    var out = [];
    for (var d = 0; d <= total; d += spacing) {
      out.push(pointAtDistance(points, d, closed));
    }
    return out;
  }
  function closestPointOnPolyline(point, points, closed) {
    var best = null;
    var n = points.length;
    var segments = closed ? n : n - 1;
    for (var i = 0; i < segments; i++) {
      var res = closestPointOnSegment(
        point, points[i], points[(i + 1) % n]);
      if (!best || res.distance < best.distance) {
        best = { point: res.point, t: res.t,
          distance: res.distance, segmentIndex: i };
      }
    }
    return best;
  }
  function distanceToPolygon(point, polygon) {
    if (pointInPolygon(point, polygon)) return 0;
    var best = closestPointOnPolyline(point, polygon, true);
    return best ? best.distance : Infinity;
  }
  function convexHull(points) {
    if (!points || points.length === 0) return [];
    var pts = points.map(function (p) {
      return { x: px(p), y: py(p), src: p };
    });
    pts.sort(function (a, b) {
      return a.x !== b.x ? a.x - b.x : a.y - b.y;
    });
    var unique = [];
    for (var i = 0; i < pts.length; i++) {
      var last = unique[unique.length - 1];
      if (!last || last.x !== pts[i].x || last.y !== pts[i].y) {
        unique.push(pts[i]);
      }
    }
    if (unique.length <= 2) {
      return unique.map(function (p) { return clonePoint(p.src); });
    }
    function turn(o, a, b) {
      return cross2(a.x - o.x, a.y - o.y, b.x - o.x, b.y - o.y);
    }
    var lower = [];
    var upper = [];
    var j;
    for (j = 0; j < unique.length; j++) {
      while (lower.length >= 2 &&
          turn(lower[lower.length - 2], lower[lower.length - 1],
            unique[j]) <= EPS) lower.pop();
      lower.push(unique[j]);
    }
    for (j = unique.length - 1; j >= 0; j--) {
      while (upper.length >= 2 &&
          turn(upper[upper.length - 2], upper[upper.length - 1],
            unique[j]) <= EPS) upper.pop();
      upper.push(unique[j]);
    }
    lower.pop();
    upper.pop();
    return lower.concat(upper).map(function (p) {
      return clonePoint(p.src);
    });
  }
  function simplifyPolyline(points, tolerance) {
    if (!points || points.length <= 2) return (points || []).slice();
    var tol = tolerance === undefined ? 1 : tolerance;
    var keep = new Array(points.length);
    keep[0] = true;
    keep[points.length - 1] = true;
    var stack = [[0, points.length - 1]];
    while (stack.length > 0) {
      var range = stack.pop();
      var first = range[0];
      var lastIdx = range[1];
      var maxDist = 0;
      var index = -1;
      for (var i = first + 1; i < lastIdx; i++) {
        var d = segmentDistance(points[i], points[first], points[lastIdx]);
        if (d > maxDist) { maxDist = d; index = i; }
      }
      if (maxDist > tol && index > 0) {
        keep[index] = true;
        stack.push([first, index]);
        stack.push([index, lastIdx]);
      }
    }
    var out = [];
    for (var k = 0; k < points.length; k++) {
      if (keep[k]) out.push(clonePoint(points[k]));
    }
    return out;
  }
  function clipPolygon(subject, clip) {
    /* Sutherland–Hodgman：clip 須為凸多邊形（任一繞向皆可） */
    if (!subject || subject.length === 0) return [];
    if (!clip || clip.length < 3) return subject.map(clonePoint);
    var clipSign = polygonArea(clip) >= 0 ? 1 : -1;
    var output = subject.map(function (p) {
      return { x: px(p), y: py(p) };
    });
    for (var i = 0; i < clip.length; i++) {
      var edgeA = clip[i];
      var edgeB = clip[(i + 1) % clip.length];
      var input = output;
      output = [];
      if (input.length === 0) break;
      var prev = input[input.length - 1];
      var prevInside = orient(edgeA, edgeB, prev) * clipSign >= -EPS;
      for (var j = 0; j < input.length; j++) {
        var cur = input[j];
        var curInside = orient(edgeA, edgeB, cur) * clipSign >= -EPS;
        if (curInside !== prevInside) {
          var hit = lineIntersect(prev, cur, edgeA, edgeB);
          if (hit) output.push({ x: px(hit), y: py(hit) });
        }
        if (curInside) output.push(cur);
        prev = cur;
        prevInside = curInside;
      }
    }
    return output.map(function (p) {
      return likePoint(subject[0], p.x, p.y);
    });
  }
  function clipPolygonToRect(subject, rect) {
    var x = rect.x !== undefined ? rect.x : rect.minX;
    var y = rect.y !== undefined ? rect.y : rect.minY;
    var w = rect.w !== undefined ? rect.w : rect.width;
    var h = rect.h !== undefined ? rect.h : rect.height;
    return clipPolygon(subject, [
      { x: x, y: y }, { x: x + w, y: y },
      { x: x + w, y: y + h }, { x: x, y: y + h }
    ]);
  }
  function isConvexPolygon(polygon) {
    var n = polygon.length;
    if (n < 3) return false;
    var signValue = 0;
    for (var i = 0; i < n; i++) {
      var cr = orient(polygon[i], polygon[(i + 1) % n],
        polygon[(i + 2) % n]);
      if (Math.abs(cr) < EPS) continue;
      var s = cr > 0 ? 1 : -1;
      if (signValue === 0) signValue = s;
      else if (s !== signValue) return false;
    }
    return true;
  }
  function isSimplePolygon(polygon) {
    var n = polygon.length;
    if (n < 3) return false;
    for (var i = 0; i < n; i++) {
      for (var j = i + 1; j < n; j++) {
        if (Math.abs(i - j) <= 1) continue;
        if (i === 0 && j === n - 1) continue;
        var hit = segmentIntersect(polygon[i], polygon[(i + 1) % n],
          polygon[j], polygon[(j + 1) % n]);
        if (hit) return false;
      }
    }
    return true;
  }
  function ensureWinding(polygon, ccw) {
    var area = polygonArea(polygon);
    var wantPositive = ccw !== false;
    if ((area > 0) === wantPositive) return polygon.map(clonePoint);
    return polygon.slice().reverse().map(clonePoint);
  }
  function triangulateEarClip(polygon) {
    if (!polygon || polygon.length < 3) return [];
    var pts = polygon.map(function (p) {
      return { x: px(p), y: py(p), src: p };
    });
    if (polygonArea(pts) < 0) pts.reverse();
    var indices = pts.map(function (_, i) { return i; });
    var triangles = [];
    var guard = 0;
    function isEar(prev, cur, next) {
      var a = pts[prev], b = pts[cur], c = pts[next];
      if (orient(a, b, c) <= EPS) return false;
      for (var i = 0; i < indices.length; i++) {
        var idx = indices[i];
        if (idx === prev || idx === cur || idx === next) continue;
        if (pointInTriangle(pts[idx], a, b, c)) return false;
      }
      return true;
    }
    while (indices.length > 3 && guard++ < 10000) {
      var clipped = false;
      for (var i = 0; i < indices.length; i++) {
        var prev = indices[(i + indices.length - 1) % indices.length];
        var cur = indices[i];
        var next = indices[(i + 1) % indices.length];
        if (isEar(prev, cur, next)) {
          triangles.push([clonePoint(pts[prev].src),
            clonePoint(pts[cur].src), clonePoint(pts[next].src)]);
          indices.splice(i, 1);
          clipped = true;
          break;
        }
      }
      if (!clipped) break;
    }
    if (indices.length === 3) {
      triangles.push(indices.map(function (idx) {
        return clonePoint(pts[idx].src);
      }));
    }
    return triangles;
  }
  function circlePolygon(cx, cy, r, n, startAngle) {
    if (typeof cx === 'object') {
      startAngle = n; n = r; r = cy; cy = py(cx); cx = px(cx);
    }
    var count = Math.max(3, Math.floor(n || 32));
    var start = startAngle || 0;
    var out = [];
    for (var i = 0; i < count; i++) {
      var a = start + i / count * TAU;
      out.push({ x: cx + Math.cos(a) * r, y: cy + Math.sin(a) * r });
    }
    return out;
  }
  function regularPolygon(cx, cy, r, sides, rotation) {
    return circlePolygon(cx, cy, r, sides, (rotation || 0) - PI / 2);
  }
  function starPolygon(cx, cy, outerR, innerR, points, rotation) {
    var out = [];
    var n = Math.max(2, points || 5);
    for (var i = 0; i < n * 2; i++) {
      var r = i % 2 === 0 ? outerR : innerR;
      var a = (rotation || 0) - PI / 2 + i / (n * 2) * TAU;
      out.push({ x: cx + Math.cos(a) * r, y: cy + Math.sin(a) * r });
    }
    return out;
  }
  function bufferPolyline(points, width, options) {
    /* 偏移條帶多邊形近似：左側鏈 + 右側鏈反序，端點以半圓扇形收尾。 */
    if (!points || points.length < 2) return [];
    var half = Math.abs(width) / 2;
    var opts = options || {};
    var capSegments = Math.max(2, opts.capSegments || 6);
    var left = [];
    var right = [];
    var i;
    for (i = 0; i < points.length; i++) {
      var prev = points[Math.max(0, i - 1)];
      var next = points[Math.min(points.length - 1, i + 1)];
      var dir = v2Normalize(v2Sub(next, prev));
      if (dir[0] === 0 && dir[1] === 0) dir = [1, 0];
      var normal = [-dir[1], dir[0]];
      var miter = 1;
      if (i > 0 && i < points.length - 1) {
        var d1 = v2Normalize(v2Sub(points[i], points[i - 1]));
        var d2 = v2Normalize(v2Sub(points[i + 1], points[i]));
        var cosHalf = Math.sqrt(Math.max(0.05, (1 + v2Dot(d1, d2)) / 2));
        miter = Math.min(3, 1 / cosHalf);
      }
      left.push({ x: px(points[i]) + normal[0] * half * miter,
        y: py(points[i]) + normal[1] * half * miter });
      right.push({ x: px(points[i]) - normal[0] * half * miter,
        y: py(points[i]) - normal[1] * half * miter });
    }
    var out = left.slice();
    if (opts.roundCaps !== false) {
      var endDir = v2Normalize(v2Sub(points[points.length - 1],
        points[points.length - 2]));
      var endAngle = Math.atan2(endDir[1], endDir[0]);
      var endCenter = points[points.length - 1];
      for (i = 1; i < capSegments; i++) {
        var a1 = endAngle + PI / 2 - i / capSegments * PI;
        out.push({ x: px(endCenter) + Math.cos(a1) * half,
          y: py(endCenter) + Math.sin(a1) * half });
      }
    }
    out = out.concat(right.slice().reverse());
    if (opts.roundCaps !== false) {
      var startDir = v2Normalize(v2Sub(points[1], points[0]));
      var startAngle = Math.atan2(startDir[1], startDir[0]);
      for (i = 1; i < capSegments; i++) {
        var a2 = startAngle - PI / 2 - i / capSegments * PI;
        out.push({ x: px(points[0]) + Math.cos(a2) * half,
          y: py(points[0]) + Math.sin(a2) * half });
      }
    }
    return out.map(function (p) {
      return likePoint(points[0], p.x, p.y);
    });
  }
  function offsetPolygon(polygon, distance) {
    /* 凸/近凸多邊形的 miter 偏移近似（正值向外，依繞向自動判斷） */
    var n = polygon.length;
    if (n < 3) return [];
    var winding = polygonArea(polygon) >= 0 ? 1 : -1;
    var out = [];
    for (var i = 0; i < n; i++) {
      var prev = polygon[(i + n - 1) % n];
      var cur = polygon[i];
      var next = polygon[(i + 1) % n];
      var d1 = v2Normalize(v2Sub(cur, prev));
      var d2 = v2Normalize(v2Sub(next, cur));
      var n1 = [d1[1] * winding, -d1[0] * winding];
      var n2 = [d2[1] * winding, -d2[0] * winding];
      var miterDir = v2Normalize(v2Add(n1, n2));
      var denom = Math.max(0.2, v2Dot(miterDir, n1));
      var scale = distance / denom;
      out.push(likePoint(cur,
        px(cur) + miterDir[0] * scale,
        py(cur) + miterDir[1] * scale));
    }
    return out;
  }
  function rectIntersect(a, b) {
    var ax = a.x !== undefined ? a.x : a.minX;
    var ay = a.y !== undefined ? a.y : a.minY;
    var aw = a.w !== undefined ? a.w : a.width;
    var ah = a.h !== undefined ? a.h : a.height;
    var bx = b.x !== undefined ? b.x : b.minX;
    var by = b.y !== undefined ? b.y : b.minY;
    var bw = b.w !== undefined ? b.w : b.width;
    var bh = b.h !== undefined ? b.h : b.height;
    var x = Math.max(ax, bx);
    var y = Math.max(ay, by);
    var right = Math.min(ax + aw, bx + bw);
    var bottom = Math.min(ay + ah, by + bh);
    if (right <= x || bottom <= y) return null;
    return { x: x, y: y, w: right - x, h: bottom - y,
      width: right - x, height: bottom - y };
  }
  function rectUnion(a, b) {
    var ax = a.x !== undefined ? a.x : a.minX;
    var ay = a.y !== undefined ? a.y : a.minY;
    var aw = a.w !== undefined ? a.w : a.width;
    var ah = a.h !== undefined ? a.h : a.height;
    var bx = b.x !== undefined ? b.x : b.minX;
    var by = b.y !== undefined ? b.y : b.minY;
    var bw = b.w !== undefined ? b.w : b.width;
    var bh = b.h !== undefined ? b.h : b.height;
    var x = Math.min(ax, bx);
    var y = Math.min(ay, by);
    var right = Math.max(ax + aw, bx + bw);
    var bottom = Math.max(ay + ah, by + bh);
    return { x: x, y: y, w: right - x, h: bottom - y,
      width: right - x, height: bottom - y };
  }
  function rectContainsRect(outer, inner) {
    var inter = rectIntersect(outer, inner);
    if (!inter) return false;
    var iw = inner.w !== undefined ? inner.w : inner.width;
    var ih = inner.h !== undefined ? inner.h : inner.height;
    return approxEqual(inter.w, iw, EPS) && approxEqual(inter.h, ih, EPS);
  }
  function expandRect(rect, amount) {
    var x = rect.x !== undefined ? rect.x : rect.minX;
    var y = rect.y !== undefined ? rect.y : rect.minY;
    var w = rect.w !== undefined ? rect.w : rect.width;
    var h = rect.h !== undefined ? rect.h : rect.height;
    return { x: x - amount, y: y - amount,
      w: w + amount * 2, h: h + amount * 2,
      width: w + amount * 2, height: h + amount * 2 };
  }
  function circleCircleIntersect(c1, r1, c2, r2) {
    var d = dist2d(c1, c2);
    if (d > r1 + r2 || d < Math.abs(r1 - r2) || d < EPS) return [];
    var a = (r1 * r1 - r2 * r2 + d * d) / (2 * d);
    var h = Math.sqrt(Math.max(0, r1 * r1 - a * a));
    var xm = px(c1) + a * (px(c2) - px(c1)) / d;
    var ym = py(c1) + a * (py(c2) - py(c1)) / d;
    var rx = -(py(c2) - py(c1)) * h / d;
    var ry = -(px(c2) - px(c1)) * h / d;
    if (h < EPS) return [{ x: xm, y: ym }];
    return [{ x: xm + rx, y: ym - ry }, { x: xm - rx, y: ym + ry }];
  }
  function segmentCircleIntersect(a, b, center, radius) {
    var d = v2Sub(b, a);
    var f = v2Sub(a, center);
    var qa = v2Dot(d, d);
    var qb = 2 * v2Dot(f, d);
    var qc = v2Dot(f, f) - radius * radius;
    var roots = quadraticRoots(qa, qb, qc);
    var out = [];
    for (var i = 0; i < roots.length; i++) {
      if (roots[i] >= 0 && roots[i] <= 1) {
        out.push(likePoint(a, px(a) + d[0] * roots[i],
          py(a) + d[1] * roots[i]));
      }
    }
    return out;
  }
  function quadraticBezierPoint(p0, p1, p2, t) {
    return likePoint(p0,
      quadraticBezier1d(px(p0), px(p1), px(p2), t),
      quadraticBezier1d(py(p0), py(p1), py(p2), t));
  }
  function cubicBezierPoint(p0, p1, p2, p3, t) {
    return likePoint(p0,
      cubicBezier1d(px(p0), px(p1), px(p2), px(p3), t),
      cubicBezier1d(py(p0), py(p1), py(p2), py(p3), t));
  }
  function cubicBezierTangent(p0, p1, p2, p3, t) {
    var u = 1 - t;
    var x = 3 * u * u * (px(p1) - px(p0)) +
      6 * u * t * (px(p2) - px(p1)) + 3 * t * t * (px(p3) - px(p2));
    var y = 3 * u * u * (py(p1) - py(p0)) +
      6 * u * t * (py(p2) - py(p1)) + 3 * t * t * (py(p3) - py(p2));
    var n = v2Normalize([x, y]);
    return likePoint(p0, n[0], n[1]);
  }
  function bezierPolyline(p0, p1, p2, p3, segments) {
    var n = segments || 32;
    var out = [];
    for (var i = 0; i <= n; i++) {
      out.push(cubicBezierPoint(p0, p1, p2, p3, i / n));
    }
    return out;
  }
  function catmullRomPoint(p0, p1, p2, p3, t) {
    return likePoint(p1,
      catmullRom1d(px(p0), px(p1), px(p2), px(p3), t),
      catmullRom1d(py(p0), py(p1), py(p2), py(p3), t));
  }
  function catmullRomPolyline(points, segmentsPerSpan, closed) {
    if (!points || points.length < 2) return (points || []).slice();
    var per = segmentsPerSpan || 12;
    var out = [];
    var n = points.length;
    var spans = closed ? n : n - 1;
    for (var i = 0; i < spans; i++) {
      var p1 = points[i % n];
      var p2 = points[(i + 1) % n];
      var p0 = closed ? points[(i + n - 1) % n]
        : (i === 0 ? p1 : points[i - 1]);
      var p3 = closed ? points[(i + 2) % n]
        : (i + 2 < n ? points[i + 2] : p2);
      for (var j = 0; j < per; j++) {
        out.push(catmullRomPoint(p0, p1, p2, p3, j / per));
      }
    }
    if (!closed) out.push(clonePoint(points[n - 1]));
    return out;
  }
  function arcPoints(cx, cy, r, startAngle, endAngle, segments) {
    var n = Math.max(2, segments || 32);
    var out = [];
    for (var i = 0; i <= n; i++) {
      var a = lerp(startAngle, endAngle, i / n);
      out.push({ x: cx + Math.cos(a) * r, y: cy + Math.sin(a) * r });
    }
    return out;
  }
  function angleOfPoint(center, point) {
    return Math.atan2(py(point) - py(center), px(point) - px(center));
  }
  function rotatePointAround(point, center, angle) {
    var r = v2RotateAround(point, center, angle);
    return likePoint(point, r[0], r[1]);
  }
  function transformPolygon(polygon, m) {
    return polygon.map(function (p) {
      var r = v2Transform(p, m);
      return likePoint(p, r[0], r[1]);
    });
  }
  function translatePolygon(polygon, dx, dy) {
    return polygon.map(function (p) {
      return likePoint(p, px(p) + dx, py(p) + dy);
    });
  }
  function scalePolygon(polygon, sx, sy, center) {
    var c = center || polygonCentroid(polygon);
    return polygon.map(function (p) {
      return likePoint(p,
        px(c) + (px(p) - px(c)) * sx,
        py(c) + (py(p) - py(c)) * (sy === undefined ? sx : sy));
    });
  }
  function polygonsIntersect(a, b) {
    var i, j;
    for (i = 0; i < a.length; i++) {
      if (pointInPolygon(a[i], b)) return true;
    }
    for (i = 0; i < b.length; i++) {
      if (pointInPolygon(b[i], a)) return true;
    }
    for (i = 0; i < a.length; i++) {
      for (j = 0; j < b.length; j++) {
        if (segmentIntersect(a[i], a[(i + 1) % a.length],
            b[j], b[(j + 1) % b.length])) return true;
      }
    }
    return false;
  }
  function minimumBoundingCircle(points) {
    /* 增量式 Welzl 近似：以直徑圓起步逐點擴張（示意用，接近最小） */
    if (!points || points.length === 0) {
      return { center: { x: 0, y: 0 }, radius: 0 };
    }
    var center = { x: px(points[0]), y: py(points[0]) };
    var radius = 0;
    for (var i = 1; i < points.length; i++) {
      var d = dist2d(center, points[i]);
      if (d <= radius) continue;
      var newRadius = (radius + d) / 2;
      var t = d < EPS ? 0 : (newRadius - radius) / d;
      center = {
        x: center.x + (px(points[i]) - center.x) * t,
        y: center.y + (py(points[i]) - center.y) * t
      };
      radius = newRadius;
    }
    return { center: center, radius: radius };
  }
  var geometry2d = {
    orient: orient, cross: cross2, pointOnSegment: pointOnSegment,
    closestPointOnSegment: closestPointOnSegment,
    segmentDistance: segmentDistance,
    segmentIntersect: segmentIntersect,
    segmentsIntersect: function (a, b, c, d) {
      return segmentIntersect(a, b, c, d) !== null;
    },
    lineIntersect: lineIntersect, pointInPolygon: pointInPolygon,
    pointInTriangle: pointInTriangle, pointInCircle: pointInCircle,
    pointInRect: pointInRect, polygonArea: polygonArea,
    polygonCentroid: polygonCentroid, polygonBBox: polygonBBox,
    bbox: polygonBBox, polylineLength: polylineLength,
    polygonPerimeter: polygonPerimeter,
    pointAtDistance: pointAtDistance,
    resamplePolyline: resamplePolyline,
    closestPointOnPolyline: closestPointOnPolyline,
    distanceToPolygon: distanceToPolygon, convexHull: convexHull,
    simplifyPolyline: simplifyPolyline, clipPolygon: clipPolygon,
    clipPolygonToRect: clipPolygonToRect,
    isConvexPolygon: isConvexPolygon, isSimplePolygon: isSimplePolygon,
    ensureWinding: ensureWinding,
    triangulateEarClip: triangulateEarClip,
    triangulate: triangulateEarClip, circlePolygon: circlePolygon,
    regularPolygon: regularPolygon, starPolygon: starPolygon,
    bufferPolyline: bufferPolyline, offsetPolygon: offsetPolygon,
    rectIntersect: rectIntersect, rectUnion: rectUnion,
    rectContainsRect: rectContainsRect, expandRect: expandRect,
    circleCircleIntersect: circleCircleIntersect,
    segmentCircleIntersect: segmentCircleIntersect,
    quadraticBezierPoint: quadraticBezierPoint,
    cubicBezierPoint: cubicBezierPoint,
    cubicBezierTangent: cubicBezierTangent,
    bezierPolyline: bezierPolyline,
    catmullRomPoint: catmullRomPoint,
    catmullRomPolyline: catmullRomPolyline, arcPoints: arcPoints,
    angleOfPoint: angleOfPoint,
    rotatePointAround: rotatePointAround,
    transformPolygon: transformPolygon,
    translatePolygon: translatePolygon, scalePolygon: scalePolygon,
    polygonsIntersect: polygonsIntersect,
    minimumBoundingCircle: minimumBoundingCircle
  };

  /* ================= 單位與格式化 ================= */

  var SI_PREFIXES = [
    { exp: 24, symbol: 'Y', name: 'yotta' },
    { exp: 21, symbol: 'Z', name: 'zetta' },
    { exp: 18, symbol: 'E', name: 'exa' },
    { exp: 15, symbol: 'P', name: 'peta' },
    { exp: 12, symbol: 'T', name: 'tera' },
    { exp: 9, symbol: 'G', name: 'giga' },
    { exp: 6, symbol: 'M', name: 'mega' },
    { exp: 3, symbol: 'k', name: 'kilo' },
    { exp: 0, symbol: '', name: '' },
    { exp: -3, symbol: 'm', name: 'milli' },
    { exp: -6, symbol: 'µ', name: 'micro' },
    { exp: -9, symbol: 'n', name: 'nano' },
    { exp: -12, symbol: 'p', name: 'pico' },
    { exp: -15, symbol: 'f', name: 'femto' },
    { exp: -18, symbol: 'a', name: 'atto' }
  ];
  var UNIT_ALIASES = {
    ohm: 'Ω', ohms: 'Ω', Ohm: 'Ω', 'Ω': 'Ω',
    volt: 'V', volts: 'V', amp: 'A', amps: 'A', ampere: 'A',
    watt: 'W', watts: 'W', farad: 'F', henry: 'H',
    hertz: 'Hz', hz: 'Hz', second: 's', seconds: 's', sec: 's',
    meter: 'm', meters: 'm', metre: 'm', gram: 'g',
    joule: 'J', newton: 'N', pascal: 'Pa'
  };
  function normalizeUnit(unit) {
    if (!unit) return '';
    return UNIT_ALIASES[unit] || unit;
  }
  function formatSI(value, unit, options) {
    var opts = options || {};
    var digits = opts.digits === undefined ? 4 : opts.digits;
    var u = normalizeUnit(unit || '');
    if (!isFinite(value)) return String(value) + (u ? ' ' + u : '');
    if (value === 0) return '0' + (u ? ' ' + u : '');
    var abs = Math.abs(value);
    var chosen = SI_PREFIXES[SI_PREFIXES.length - 1];
    for (var i = 0; i < SI_PREFIXES.length; i++) {
      if (abs >= Math.pow(10, SI_PREFIXES[i].exp)) {
        chosen = SI_PREFIXES[i];
        break;
      }
    }
    if (abs < 1e-18) chosen = SI_PREFIXES[SI_PREFIXES.length - 1];
    var scaled = value / Math.pow(10, chosen.exp);
    var text;
    if (opts.decimals !== undefined) {
      text = scaled.toFixed(opts.decimals);
    } else {
      text = String(Number(scaled.toPrecision(digits)));
    }
    var prefix = chosen.symbol;
    if (opts.ascii && prefix === 'µ') prefix = 'u';
    var sep = u || prefix ? ' ' : '';
    if (!u && !prefix) sep = '';
    if (!u && prefix) return text + ' ' + prefix;
    return text + sep + prefix + u;
  }
  function parseSI(text) {
    return parseValue(text);
  }
  var SUFFIX_MULTIPLIERS = {
    Y: 1e24, Z: 1e21, E: 1e18, P: 1e15, T: 1e12, G: 1e9,
    M: 1e6, k: 1e3, K: 1e3, '': 1, m: 1e-3,
    'µ': 1e-6, u: 1e-6, n: 1e-9, p: 1e-12, f: 1e-15, a: 1e-18
  };
  function parseValue(input) {
    if (typeof input === 'number') return input;
    if (input === null || input === undefined) return NaN;
    var s = String(input).trim().replace(/,/g, '').replace(/_/g, '');
    if (s === '') return NaN;
    var match = s.match(
      /^([+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)\s*([A-Za-zµΩ]*)$/);
    if (!match) return NaN;
    var base = parseFloat(match[1]);
    var suffix = match[2] || '';
    if (suffix === '') return base;
    /* 剝除單位尾巴：Ω、V、A、F、H、W、Hz、s、m（公尺需小心）等 */
    var unitTails = ['ohm', 'ohms', 'Hz', 'hz', 'Ω', 'V', 'A', 'F',
      'H', 'W', 'J', 'N', 'Pa', 's'];
    var prefixPart = suffix;
    for (var i = 0; i < unitTails.length; i++) {
      var tail = unitTails[i];
      if (suffix.length > tail.length &&
          suffix.slice(suffix.length - tail.length) === tail) {
        prefixPart = suffix.slice(0, suffix.length - tail.length);
        break;
      }
      if (suffix === tail) { prefixPart = ''; break; }
    }
    if (prefixPart === '') return base;
    if (Object.prototype.hasOwnProperty.call(
        SUFFIX_MULTIPLIERS, prefixPart)) {
      return base * SUFFIX_MULTIPLIERS[prefixPart];
    }
    /* 單一字元前綴 + 未知單位，如 kΩ 已在上方處理；其餘取首字元 */
    var first = prefixPart.charAt(0);
    if (prefixPart.length > 1 &&
        Object.prototype.hasOwnProperty.call(SUFFIX_MULTIPLIERS, first)) {
      return base * SUFFIX_MULTIPLIERS[first];
    }
    return NaN;
  }
  function formatEngineering(value, unit) {
    return formatSI(value, unit, { digits: 4 });
  }
  function formatNumber(value, decimals) {
    if (!isFinite(value)) return String(value);
    var fixed = Number(value).toFixed(
      decimals === undefined ? 2 : decimals);
    var parts = fixed.split('.');
    parts[0] = parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    return parts.join('.');
  }
  function formatPercent(ratio, decimals) {
    return (ratio * 100).toFixed(decimals === undefined ? 1 : decimals) + '%';
  }
  function formatSigned(value, decimals) {
    var s = Number(value).toFixed(decimals === undefined ? 2 : decimals);
    return value > 0 ? '+' + s : s;
  }
  function pad2(n) {
    return (n < 10 ? '0' : '') + Math.floor(n);
  }
  function pad3(n) {
    var s = String(Math.floor(n));
    while (s.length < 3) s = '0' + s;
    return s;
  }
  function formatTime(seconds, options) {
    var opts = options || {};
    if (!isFinite(seconds)) return '--:--.---';
    var signText = seconds < 0 ? '-' : '';
    var totalMs = Math.round(Math.abs(seconds) * 1000);
    var ms = totalMs % 1000;
    var totalSec = Math.floor(totalMs / 1000);
    var sec = totalSec % 60;
    var totalMin = Math.floor(totalSec / 60);
    var min = totalMin % 60;
    var hours = Math.floor(totalMin / 60);
    var base;
    if (hours > 0 || opts.hours) {
      base = hours + ':' + pad2(min) + ':' + pad2(sec);
    } else {
      base = pad2(totalMin) + ':' + pad2(sec);
    }
    if (opts.millis === false) return signText + base;
    if (opts.frames) {
      var fps = opts.fps || 30;
      var frame = Math.floor(ms / 1000 * fps);
      return signText + base + ':' + pad2(frame);
    }
    return signText + base + '.' + pad3(ms);
  }
  function formatTimecode(seconds, fps) {
    return formatTime(seconds, { hours: true, frames: true, fps: fps || 30 });
  }
  function parseTime(text) {
    if (typeof text === 'number') return text;
    var s = String(text).trim();
    if (/^[+-]?[\d.]+$/.test(s)) return parseFloat(s);
    var parts = s.split(':');
    if (parts.length < 2 || parts.length > 4) return NaN;
    var nums = parts.map(function (p) { return parseFloat(p); });
    if (nums.some(function (n) { return isNaN(n); })) return NaN;
    if (nums.length === 2) return nums[0] * 60 + nums[1];
    if (nums.length === 3) return nums[0] * 3600 + nums[1] * 60 + nums[2];
    var fps = 30;
    return nums[0] * 3600 + nums[1] * 60 + nums[2] + nums[3] / fps;
  }
  function formatDuration(seconds) {
    if (!isFinite(seconds)) return '—';
    var abs = Math.abs(seconds);
    if (abs < 60) return toFixedTrim(seconds, 1) + ' 秒';
    if (abs < 3600) {
      return Math.floor(abs / 60) + ' 分 ' +
        Math.floor(abs % 60) + ' 秒';
    }
    if (abs < 86400) {
      return Math.floor(abs / 3600) + ' 小時 ' +
        Math.floor(abs % 3600 / 60) + ' 分';
    }
    return Math.floor(abs / 86400) + ' 天 ' +
      Math.floor(abs % 86400 / 3600) + ' 小時';
  }
  function formatBytes(bytes, options) {
    var opts = options || {};
    var base = opts.binary ? 1024 : 1000;
    var units = opts.binary
      ? ['B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB']
      : ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
    var value = Math.abs(bytes);
    var idx = 0;
    while (value >= base && idx < units.length - 1) {
      value /= base;
      idx++;
    }
    var text = idx === 0
      ? String(Math.round(bytes))
      : (bytes < 0 ? '-' : '') +
        String(Number(value.toPrecision(opts.digits || 3)));
    return text + ' ' + units[idx];
  }
  function parseBytes(text) {
    var match = String(text).trim().match(
      /^([+-]?[\d.]+)\s*([KMGTPE]?i?B?)$/i);
    if (!match) return NaN;
    var value = parseFloat(match[1]);
    var unit = (match[2] || 'B').toUpperCase();
    var powers = { B: 0, KB: 1, MB: 2, GB: 3, TB: 4, PB: 5, EB: 6,
      KIB: 1, MIB: 2, GIB: 3, TIB: 4, PIB: 5 };
    var isBinary = unit.indexOf('I') >= 0;
    var power = powers[unit] || 0;
    return value * Math.pow(isBinary ? 1024 : 1000, power);
  }
  function formatAngle(rad, decimals) {
    return rad2deg(rad).toFixed(decimals === undefined ? 1 : decimals) + '°';
  }
  function formatCoord(value, isLat) {
    var hemi = isLat ? (value >= 0 ? 'N' : 'S') : (value >= 0 ? 'E' : 'W');
    var abs = Math.abs(value);
    var deg = Math.floor(abs);
    var minFloat = (abs - deg) * 60;
    var min = Math.floor(minFloat);
    var sec = (minFloat - min) * 60;
    return deg + '°' + pad2(min) + "'" + sec.toFixed(1) + '"' + hemi;
  }
  function formatLatLon(lat, lon) {
    return formatCoord(lat, true) + ' ' + formatCoord(lon, false);
  }
  function metersToKm(m) { return m / 1000; }
  function kmToMeters(km) { return km * 1000; }
  function degreesToMetersLat(deg) { return deg * 111320; }
  function degreesToMetersLon(deg, lat) {
    return deg * 111320 * Math.cos(deg2rad(lat || 0));
  }
  function haversineMeters(lat1, lon1, lat2, lon2) {
    var R = 6371000;
    var dLat = deg2rad(lat2 - lat1);
    var dLon = deg2rad(lon2 - lon1);
    var a = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(deg2rad(lat1)) * Math.cos(deg2rad(lat2)) *
      Math.sin(dLon / 2) * Math.sin(dLon / 2);
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
  }
  function bearingDegrees(lat1, lon1, lat2, lon2) {
    var dLon = deg2rad(lon2 - lon1);
    var y = Math.sin(dLon) * Math.cos(deg2rad(lat2));
    var x = Math.cos(deg2rad(lat1)) * Math.sin(deg2rad(lat2)) -
      Math.sin(deg2rad(lat1)) * Math.cos(deg2rad(lat2)) * Math.cos(dLon);
    return mod(rad2deg(Math.atan2(y, x)), 360);
  }
  function destinationPoint(lat, lon, bearingDeg, distanceMeters) {
    var R = 6371000;
    var d = distanceMeters / R;
    var br = deg2rad(bearingDeg);
    var lat1 = deg2rad(lat);
    var lon1 = deg2rad(lon);
    var lat2 = Math.asin(Math.sin(lat1) * Math.cos(d) +
      Math.cos(lat1) * Math.sin(d) * Math.cos(br));
    var lon2 = lon1 + Math.atan2(
      Math.sin(br) * Math.sin(d) * Math.cos(lat1),
      Math.cos(d) - Math.sin(lat1) * Math.sin(lat2));
    return { lat: rad2deg(lat2), lon: mod(rad2deg(lon2) + 540, 360) - 180 };
  }
  function celsiusToFahrenheit(c) { return c * 9 / 5 + 32; }
  function fahrenheitToCelsius(f) { return (f - 32) * 5 / 9; }
  function kelvinToCelsius(k) { return k - 273.15; }
  function celsiusToKelvin(c) { return c + 273.15; }
  var units = {
    SI_PREFIXES: SI_PREFIXES, formatSI: formatSI, parseSI: parseSI,
    parseValue: parseValue, formatEngineering: formatEngineering,
    formatNumber: formatNumber, formatPercent: formatPercent,
    formatSigned: formatSigned, formatTime: formatTime,
    formatTimecode: formatTimecode, parseTime: parseTime,
    formatDuration: formatDuration, formatBytes: formatBytes,
    parseBytes: parseBytes, formatAngle: formatAngle,
    formatCoord: formatCoord, formatLatLon: formatLatLon,
    roundTo: roundTo, metersToKm: metersToKm, kmToMeters: kmToMeters,
    degreesToMetersLat: degreesToMetersLat,
    degreesToMetersLon: degreesToMetersLon,
    haversineMeters: haversineMeters,
    bearingDegrees: bearingDegrees,
    destinationPoint: destinationPoint,
    celsiusToFahrenheit: celsiusToFahrenheit,
    fahrenheitToCelsius: fahrenheitToCelsius,
    kelvinToCelsius: kelvinToCelsius,
    celsiusToKelvin: celsiusToKelvin, normalizeUnit: normalizeUnit
  };

  /* ================= 顏色 ================= */

  function clamp255(v) {
    return Math.round(clamp(num(v), 0, 255));
  }
  function hexToRgb(hex) {
    if (hex && typeof hex === 'object') {
      return { r: clamp255(hex.r), g: clamp255(hex.g), b: clamp255(hex.b),
        a: hex.a === undefined ? 1 : clamp01(hex.a) };
    }
    var s = String(hex || '').trim().replace(/^#/, '');
    if (/^[0-9a-fA-F]{3}$/.test(s)) {
      s = s.split('').map(function (ch) { return ch + ch; }).join('');
    }
    if (/^[0-9a-fA-F]{4}$/.test(s)) {
      s = s.split('').map(function (ch) { return ch + ch; }).join('');
    }
    if (!/^[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/.test(s)) {
      return { r: 0, g: 0, b: 0, a: 1 };
    }
    return {
      r: parseInt(s.slice(0, 2), 16),
      g: parseInt(s.slice(2, 4), 16),
      b: parseInt(s.slice(4, 6), 16),
      a: s.length === 8 ? parseInt(s.slice(6, 8), 16) / 255 : 1
    };
  }
  function rgbToHex(r, g, b) {
    var rgb = (r && typeof r === 'object') ? r : { r: r, g: g, b: b };
    function part(v) {
      var s = clamp255(v).toString(16);
      return s.length === 1 ? '0' + s : s;
    }
    return '#' + part(rgb.r) + part(rgb.g) + part(rgb.b);
  }
  function rgbToCss(rgb, alpha) {
    var c = hexToRgb(rgb);
    var a = alpha === undefined ? c.a : alpha;
    if (a >= 1) return 'rgb(' + c.r + ',' + c.g + ',' + c.b + ')';
    return 'rgba(' + c.r + ',' + c.g + ',' + c.b + ',' +
      toFixedTrim(clamp01(a), 3) + ')';
  }
  function parseCssColor(text) {
    var s = String(text || '').trim();
    if (s.charAt(0) === '#') return hexToRgb(s);
    var m = s.match(new RegExp('^rgba?\\(\\s*([\\d.]+)[,\\s]+' +
      '([\\d.]+)[,\\s]+([\\d.]+)(?:[,/]\\s*([\\d.]+%?))?\\s*\\)$'));
    if (m) {
      var a = 1;
      if (m[4] !== undefined) {
        a = m[4].indexOf('%') >= 0
          ? parseFloat(m[4]) / 100 : parseFloat(m[4]);
      }
      return { r: clamp255(+m[1]), g: clamp255(+m[2]),
        b: clamp255(+m[3]), a: clamp01(a) };
    }
    var hslMatch = s.match(new RegExp('^hsla?\\(\\s*([\\d.]+)' +
      '(?:deg)?[,\\s]+([\\d.]+)%[,\\s]+([\\d.]+)%' +
      '(?:[,/]\\s*([\\d.]+%?))?\\s*\\)$'));
    if (hslMatch) {
      var rgb = hslToRgb(+hslMatch[1], +hslMatch[2] / 100,
        +hslMatch[3] / 100);
      rgb.a = hslMatch[4] === undefined ? 1
        : clamp01(parseFloat(hslMatch[4]) /
          (hslMatch[4].indexOf('%') >= 0 ? 100 : 1));
      return rgb;
    }
    return hexToRgb(s);
  }
  function hslToRgb(h, s, l) {
    if (h && typeof h === 'object') {
      l = h.l; s = h.s; h = h.h;
    }
    h = mod(num(h), 360) / 360;
    s = clamp01(num(s));
    l = clamp01(num(l));
    if (s === 0) {
      var gray = clamp255(l * 255);
      return { r: gray, g: gray, b: gray, a: 1 };
    }
    var q = l < 0.5 ? l * (1 + s) : l + s - l * s;
    var p = 2 * l - q;
    function hueToRgb(t) {
      if (t < 0) t += 1;
      if (t > 1) t -= 1;
      if (t < 1 / 6) return p + (q - p) * 6 * t;
      if (t < 1 / 2) return q;
      if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
      return p;
    }
    return {
      r: clamp255(hueToRgb(h + 1 / 3) * 255),
      g: clamp255(hueToRgb(h) * 255),
      b: clamp255(hueToRgb(h - 1 / 3) * 255),
      a: 1
    };
  }
  function rgbToHsl(r, g, b) {
    var rgb = (r && typeof r === 'object') ? hexToRgb(r)
      : { r: r, g: g, b: b };
    var rn = rgb.r / 255, gn = rgb.g / 255, bn = rgb.b / 255;
    var max = Math.max(rn, gn, bn);
    var min = Math.min(rn, gn, bn);
    var l = (max + min) / 2;
    if (max === min) return { h: 0, s: 0, l: l };
    var d = max - min;
    var s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    var h;
    if (max === rn) h = (gn - bn) / d + (gn < bn ? 6 : 0);
    else if (max === gn) h = (bn - rn) / d + 2;
    else h = (rn - gn) / d + 4;
    return { h: h * 60, s: s, l: l };
  }
  function hsvToRgb(h, s, v) {
    h = mod(num(h), 360);
    s = clamp01(num(s));
    v = clamp01(num(v));
    var c = v * s;
    var x = c * (1 - Math.abs(mod(h / 60, 2) - 1));
    var m = v - c;
    var rgb;
    if (h < 60) rgb = [c, x, 0];
    else if (h < 120) rgb = [x, c, 0];
    else if (h < 180) rgb = [0, c, x];
    else if (h < 240) rgb = [0, x, c];
    else if (h < 300) rgb = [x, 0, c];
    else rgb = [c, 0, x];
    return { r: clamp255((rgb[0] + m) * 255),
      g: clamp255((rgb[1] + m) * 255),
      b: clamp255((rgb[2] + m) * 255), a: 1 };
  }
  function rgbToHsv(r, g, b) {
    var rgb = (r && typeof r === 'object') ? hexToRgb(r)
      : { r: r, g: g, b: b };
    var rn = rgb.r / 255, gn = rgb.g / 255, bn = rgb.b / 255;
    var max = Math.max(rn, gn, bn);
    var min = Math.min(rn, gn, bn);
    var d = max - min;
    var h = 0;
    if (d > 0) {
      if (max === rn) h = 60 * mod((gn - bn) / d, 6);
      else if (max === gn) h = 60 * ((bn - rn) / d + 2);
      else h = 60 * ((rn - gn) / d + 4);
    }
    return { h: h, s: max === 0 ? 0 : d / max, v: max };
  }
  function lerpColor(a, b, t) {
    var ca = parseCssColor(a);
    var cb = parseCssColor(b);
    return rgbToHex({
      r: lerp(ca.r, cb.r, t),
      g: lerp(ca.g, cb.g, t),
      b: lerp(ca.b, cb.b, t)
    });
  }
  function mixColor(a, b, t) {
    return lerpColor(a, b, t);
  }
  function lighten(color, amount) {
    var hsl = rgbToHsl(parseCssColor(color));
    return rgbToHex(hslToRgb(hsl.h, hsl.s,
      clamp01(hsl.l + amount)));
  }
  function darken(color, amount) {
    return lighten(color, -amount);
  }
  function saturate(color, amount) {
    var hsl = rgbToHsl(parseCssColor(color));
    return rgbToHex(hslToRgb(hsl.h,
      clamp01(hsl.s + amount), hsl.l));
  }
  function rotateHue(color, degrees) {
    var hsl = rgbToHsl(parseCssColor(color));
    return rgbToHex(hslToRgb(hsl.h + degrees, hsl.s, hsl.l));
  }
  function complementary(color) {
    return rotateHue(color, 180);
  }
  function analogousColors(color, count, spread) {
    var hsl = rgbToHsl(parseCssColor(color));
    var n = count || 5;
    var stepDeg = spread || 30;
    var out = [];
    for (var i = 0; i < n; i++) {
      out.push(rgbToHex(hslToRgb(
        hsl.h + (i - (n - 1) / 2) * stepDeg, hsl.s, hsl.l)));
    }
    return out;
  }
  function relativeLuminance(color) {
    var c = parseCssColor(color);
    function channel(v) {
      var s = v / 255;
      return s <= 0.03928 ? s / 12.92
        : Math.pow((s + 0.055) / 1.055, 2.4);
    }
    return 0.2126 * channel(c.r) + 0.7152 * channel(c.g) +
      0.0722 * channel(c.b);
  }
  function contrastRatio(a, b) {
    var la = relativeLuminance(a);
    var lb = relativeLuminance(b);
    var light = Math.max(la, lb);
    var dark = Math.min(la, lb);
    return (light + 0.05) / (dark + 0.05);
  }
  function readableTextColor(background) {
    return contrastRatio(background, '#000000') >=
      contrastRatio(background, '#ffffff') ? '#000000' : '#ffffff';
  }
  function colorDistance(a, b) {
    var ca = parseCssColor(a);
    var cb = parseCssColor(b);
    var dr = ca.r - cb.r;
    var dg = ca.g - cb.g;
    var db = ca.b - cb.b;
    return Math.sqrt(dr * dr + dg * dg + db * db);
  }
  function normalizeStops(stops) {
    var list = (stops || []).map(function (stop, i, arr) {
      if (Array.isArray(stop)) {
        return { t: num(stop[0], arr.length <= 1 ? 0 : i / (arr.length - 1)),
          color: stop[1] };
      }
      if (stop && typeof stop === 'object' && stop.color !== undefined) {
        return { t: num(stop.t !== undefined ? stop.t : stop.offset,
          arr.length <= 1 ? 0 : i / (arr.length - 1)),
          color: stop.color };
      }
      return { t: arr.length <= 1 ? 0 : i / (arr.length - 1),
        color: stop };
    });
    list.sort(function (a, b) { return a.t - b.t; });
    return list;
  }
  function colorRamp(stops, t) {
    var list = normalizeStops(stops);
    if (list.length === 0) return '#000000';
    if (list.length === 1) return rgbToHex(parseCssColor(list[0].color));
    var tt = clamp01(num(t));
    if (tt <= list[0].t) return rgbToHex(parseCssColor(list[0].color));
    var last = list[list.length - 1];
    if (tt >= last.t) return rgbToHex(parseCssColor(last.color));
    for (var i = 1; i < list.length; i++) {
      if (tt <= list[i].t) {
        var local = invLerp(list[i - 1].t, list[i].t, tt);
        return lerpColor(list[i - 1].color, list[i].color, local);
      }
    }
    return rgbToHex(parseCssColor(last.color));
  }
  function gradientColors(stops, count) {
    var out = [];
    var n = Math.max(2, count || 16);
    for (var i = 0; i < n; i++) out.push(colorRamp(stops, i / (n - 1)));
    return out;
  }
  var palettes = {
    viridis: ['#440154', '#414487', '#2a788e', '#22a884', '#7ad151', '#fde725'],
    inferno: ['#000004', '#420a68', '#932667', '#dd513a', '#fca50a', '#fcffa4'],
    plasma: ['#0d0887', '#6a00a8', '#b12a90', '#e16462', '#fca636', '#f0f921'],
    cividis: ['#00224e', '#414d6b', '#7d7c78', '#a69c75', '#d9c55c', '#fee838'],
    turbo: ['#30123b', '#4662d7', '#1ae4b6', '#72fe5e', '#f9c232', '#900c00'],
    categorical10: ['#4e79a7', '#f28e2b', '#e15759', '#76b7b2', '#59a14f',
      '#edc948', '#b07aa1', '#ff9da7', '#9c755f', '#bab0ac'],
    pastel: ['#a8dadc', '#f1faee', '#ffb4a2', '#ffcdb2', '#b5838d', '#6d6875'],
    earth: ['#582f0e', '#7f4f24', '#936639', '#a68a64', '#b6ad90', '#c2c5aa'],
    ocean: ['#03045e', '#0077b6', '#00b4d8', '#90e0ef', '#caf0f8'],
    sunset: ['#370617', '#9d0208', '#dc2f02', '#f48c06', '#ffba08'],
    forest: ['#081c15', '#1b4332', '#2d6a4f', '#40916c', '#74c69d', '#b7e4c7'],
    grayscale: ['#000000', '#333333', '#666666', '#999999', '#cccccc', '#ffffff'],
    diverging: ['#053061', '#2166ac', '#92c5de', '#f7f7f7',
      '#f4a582', '#b2182b', '#67001f'],
    elevation: ['#2d6a4f', '#95d5b2', '#fefae0', '#dda15e', '#bc6c25', '#ffffff'],
    temperature: ['#313695', '#74add1', '#e0f3f8', '#fee090',
      '#f46d43', '#a50026']
  };
  function paletteColor(name, t) {
    var stops = palettes[name] || palettes.viridis;
    return colorRamp(stops, t);
  }
  function categoricalColor(index, paletteName) {
    var stops = palettes[paletteName] || palettes.categorical10;
    return stops[mod(Math.floor(index), stops.length)];
  }
  var color = {
    hexToRgb: hexToRgb, rgbToHex: rgbToHex, rgbToCss: rgbToCss,
    parseCssColor: parseCssColor, parse: parseCssColor,
    hslToRgb: hslToRgb, rgbToHsl: rgbToHsl, hsvToRgb: hsvToRgb,
    rgbToHsv: rgbToHsv, lerpColor: lerpColor, lerp: lerpColor,
    mix: mixColor, lighten: lighten, darken: darken,
    saturate: saturate, rotateHue: rotateHue,
    complementary: complementary, analogousColors: analogousColors,
    relativeLuminance: relativeLuminance, luminance: relativeLuminance,
    contrastRatio: contrastRatio, readableTextColor: readableTextColor,
    colorDistance: colorDistance, distance: colorDistance,
    colorRamp: colorRamp, ramp: colorRamp,
    gradientColors: gradientColors, palettes: palettes,
    paletteColor: paletteColor, categoricalColor: categoricalColor
  };

  /* ================= 統計 ================= */

  function numericArray(values) {
    return (values || []).filter(function (v) { return isNum(v); });
  }
  function sum(values) {
    var total = 0;
    for (var i = 0; i < values.length; i++) total += num(values[i]);
    return total;
  }
  function mean(values) {
    var arr = numericArray(values);
    return arr.length === 0 ? NaN : sum(arr) / arr.length;
  }
  function median(values) {
    return percentile(values, 50);
  }
  function percentile(values, p) {
    var arr = numericArray(values).slice()
      .sort(function (a, b) { return a - b; });
    if (arr.length === 0) return NaN;
    if (arr.length === 1) return arr[0];
    var rank = clamp01(p / 100) * (arr.length - 1);
    var low = Math.floor(rank);
    var high = Math.ceil(rank);
    return lerp(arr[low], arr[high], rank - low);
  }
  function quantile(values, q) {
    return percentile(values, q * 100);
  }
  function variance(values, sample) {
    var arr = numericArray(values);
    if (arr.length === 0) return NaN;
    var m = mean(arr);
    var acc = 0;
    for (var i = 0; i < arr.length; i++) {
      var d = arr[i] - m;
      acc += d * d;
    }
    var denom = sample ? arr.length - 1 : arr.length;
    return denom <= 0 ? 0 : acc / denom;
  }
  function stdev(values, sample) {
    return Math.sqrt(variance(values, sample));
  }
  function minMax(values) {
    var arr = numericArray(values);
    if (arr.length === 0) return { min: NaN, max: NaN, range: NaN };
    var min = arr[0];
    var max = arr[0];
    for (var i = 1; i < arr.length; i++) {
      if (arr[i] < min) min = arr[i];
      if (arr[i] > max) max = arr[i];
    }
    return { min: min, max: max, range: max - min };
  }
  function mode(values) {
    var counts = {};
    var best = null;
    var bestCount = 0;
    for (var i = 0; i < values.length; i++) {
      var key = String(values[i]);
      counts[key] = (counts[key] || 0) + 1;
      if (counts[key] > bestCount) {
        bestCount = counts[key];
        best = values[i];
      }
    }
    return best;
  }
  function histogram(values, binCount, range) {
    var arr = numericArray(values);
    var bins = Math.max(1, Math.floor(binCount || 10));
    var mm = range
      ? { min: range.min, max: range.max } : minMax(arr);
    var min = mm.min;
    var max = mm.max;
    if (!isFinite(min) || !isFinite(max)) {
      return { bins: [], min: NaN, max: NaN, binWidth: NaN };
    }
    if (max === min) { max = min + 1; }
    var width = (max - min) / bins;
    var out = [];
    var i;
    for (i = 0; i < bins; i++) {
      out.push({ min: min + i * width, max: min + (i + 1) * width,
        center: min + (i + 0.5) * width, count: 0 });
    }
    for (i = 0; i < arr.length; i++) {
      var idx = Math.floor((arr[i] - min) / width);
      idx = clamp(idx, 0, bins - 1);
      out[idx].count++;
    }
    return { bins: out, min: min, max: max, binWidth: width };
  }
  function covariance(xs, ys, sample) {
    var n = Math.min(xs.length, ys.length);
    if (n === 0) return NaN;
    var mx = mean(xs.slice(0, n));
    var my = mean(ys.slice(0, n));
    var acc = 0;
    for (var i = 0; i < n; i++) acc += (xs[i] - mx) * (ys[i] - my);
    var denom = sample ? n - 1 : n;
    return denom <= 0 ? 0 : acc / denom;
  }
  function correlation(xs, ys) {
    var denom = stdev(xs) * stdev(ys);
    return denom < EPS ? 0 : covariance(xs, ys) / denom;
  }
  function linearRegression(xs, ys) {
    var n = Math.min(xs.length, ys.length);
    if (n < 2) return { slope: 0, intercept: n ? ys[0] : 0, r2: 0 };
    var mx = mean(xs.slice(0, n));
    var my = mean(ys.slice(0, n));
    var numAcc = 0;
    var denAcc = 0;
    for (var i = 0; i < n; i++) {
      numAcc += (xs[i] - mx) * (ys[i] - my);
      denAcc += (xs[i] - mx) * (xs[i] - mx);
    }
    var slope = denAcc < EPS ? 0 : numAcc / denAcc;
    var intercept = my - slope * mx;
    var r = correlation(xs.slice(0, n), ys.slice(0, n));
    return { slope: slope, intercept: intercept, r2: r * r,
      predict: function (x) { return slope * x + intercept; } };
  }
  function movingAverage(values, windowSize) {
    var w = Math.max(1, Math.floor(windowSize || 3));
    var out = [];
    var acc = 0;
    for (var i = 0; i < values.length; i++) {
      acc += values[i];
      if (i >= w) acc -= values[i - w];
      out.push(acc / Math.min(i + 1, w));
    }
    return out;
  }
  function exponentialMovingAverage(values, alpha) {
    var a = clamp01(alpha === undefined ? 0.2 : alpha);
    var out = [];
    var prev = null;
    for (var i = 0; i < values.length; i++) {
      prev = prev === null ? values[i] : a * values[i] + (1 - a) * prev;
      out.push(prev);
    }
    return out;
  }
  function normalizeArray(values, outMin, outMax) {
    var mm = minMax(values);
    var lo = outMin === undefined ? 0 : outMin;
    var hi = outMax === undefined ? 1 : outMax;
    return values.map(function (v) {
      return remapClamped(v, mm.min, mm.max, lo, hi);
    });
  }
  function zScores(values) {
    var m = mean(values);
    var s = stdev(values);
    return values.map(function (v) {
      return s < EPS ? 0 : (v - m) / s;
    });
  }
  function summarize(values) {
    var arr = numericArray(values);
    var mm = minMax(arr);
    return {
      count: arr.length, sum: sum(arr), mean: mean(arr),
      median: median(arr), min: mm.min, max: mm.max, range: mm.range,
      variance: variance(arr), stdev: stdev(arr),
      q1: percentile(arr, 25), q3: percentile(arr, 75),
      p90: percentile(arr, 90), p99: percentile(arr, 99)
    };
  }
  function rms(values) {
    if (!values || values.length === 0) return NaN;
    var acc = 0;
    for (var i = 0; i < values.length; i++) acc += values[i] * values[i];
    return Math.sqrt(acc / values.length);
  }
  function cumulativeSum(values) {
    var out = [];
    var acc = 0;
    for (var i = 0; i < values.length; i++) {
      acc += values[i];
      out.push(acc);
    }
    return out;
  }
  function differences(values) {
    var out = [];
    for (var i = 1; i < values.length; i++) {
      out.push(values[i] - values[i - 1]);
    }
    return out;
  }
  var stats = {
    sum: sum, mean: mean, average: mean, median: median,
    percentile: percentile, quantile: quantile, variance: variance,
    stdev: stdev, stdDev: stdev, minMax: minMax, mode: mode,
    histogram: histogram, covariance: covariance,
    correlation: correlation, linearRegression: linearRegression,
    movingAverage: movingAverage,
    exponentialMovingAverage: exponentialMovingAverage,
    normalizeArray: normalizeArray, zScores: zScores,
    summarize: summarize, rms: rms, cumulativeSum: cumulativeSum,
    differences: differences
  };

  /* ================= 線性代數（小矩陣，列主序二維陣列） ================= */

  function matrixIdentity(n) {
    var out = [];
    for (var i = 0; i < n; i++) {
      out.push([]);
      for (var j = 0; j < n; j++) out[i].push(i === j ? 1 : 0);
    }
    return out;
  }
  function matrixZeros(rows, cols) {
    var out = [];
    for (var i = 0; i < rows; i++) {
      out.push(new Array(cols).fill(0));
    }
    return out;
  }
  function matrixClone(A) {
    return A.map(function (row) { return row.slice(); });
  }
  function matrixTranspose(A) {
    if (!A || A.length === 0) return [];
    var out = [];
    for (var j = 0; j < A[0].length; j++) {
      out.push([]);
      for (var i = 0; i < A.length; i++) out[j].push(A[i][j]);
    }
    return out;
  }
  function matrixMultiply(A, B) {
    if (!A || !B || A.length === 0 || B.length === 0) return [];
    var rows = A.length;
    var inner = A[0].length;
    var cols = B[0].length;
    if (inner !== B.length) {
      throw new Error('矩陣維度不相容：' + rows + 'x' + inner +
        ' 與 ' + B.length + 'x' + cols);
    }
    var out = matrixZeros(rows, cols);
    for (var i = 0; i < rows; i++) {
      for (var k = 0; k < inner; k++) {
        var aik = A[i][k];
        if (aik === 0) continue;
        for (var j = 0; j < cols; j++) {
          out[i][j] += aik * B[k][j];
        }
      }
    }
    return out;
  }
  function matrixVectorMultiply(A, v) {
    return A.map(function (row) {
      var acc = 0;
      for (var j = 0; j < row.length; j++) acc += row[j] * num(v[j]);
      return acc;
    });
  }
  function matrixAdd(A, B) {
    return A.map(function (row, i) {
      return row.map(function (v, j) { return v + B[i][j]; });
    });
  }
  function matrixScale(A, s) {
    return A.map(function (row) {
      return row.map(function (v) { return v * s; });
    });
  }
  function solveLinear(A, b) {
    var n = A ? A.length : 0;
    if (n === 0 || !b || b.length !== n) return null;
    var aug = [];
    var i, j, k;
    for (i = 0; i < n; i++) {
      if (!A[i] || A[i].length !== n) return null;
      aug.push(A[i].slice().concat([b[i]]));
    }
    for (var col = 0; col < n; col++) {
      var pivot = col;
      for (i = col + 1; i < n; i++) {
        if (Math.abs(aug[i][col]) > Math.abs(aug[pivot][col])) {
          pivot = i;
        }
      }
      if (Math.abs(aug[pivot][col]) < 1e-14) return null;
      if (pivot !== col) {
        var tmp = aug[col]; aug[col] = aug[pivot]; aug[pivot] = tmp;
      }
      for (i = col + 1; i < n; i++) {
        var factor = aug[i][col] / aug[col][col];
        if (factor === 0) continue;
        for (j = col; j <= n; j++) {
          aug[i][j] -= factor * aug[col][j];
        }
      }
    }
    var x = new Array(n).fill(0);
    for (i = n - 1; i >= 0; i--) {
      var acc = aug[i][n];
      for (k = i + 1; k < n; k++) acc -= aug[i][k] * x[k];
      if (Math.abs(aug[i][i]) < 1e-14) return null;
      x[i] = acc / aug[i][i];
    }
    return x;
  }
  function matrixDeterminant(A) {
    var n = A ? A.length : 0;
    if (n === 0) return 0;
    if (n === 1) return A[0][0];
    if (n === 2) return A[0][0] * A[1][1] - A[0][1] * A[1][0];
    var m = matrixClone(A);
    var det = 1;
    for (var col = 0; col < n; col++) {
      var pivot = col;
      for (var i = col + 1; i < n; i++) {
        if (Math.abs(m[i][col]) > Math.abs(m[pivot][col])) pivot = i;
      }
      if (Math.abs(m[pivot][col]) < 1e-15) return 0;
      if (pivot !== col) {
        var tmp = m[col]; m[col] = m[pivot]; m[pivot] = tmp;
        det = -det;
      }
      det *= m[col][col];
      for (var r = col + 1; r < n; r++) {
        var factor = m[r][col] / m[col][col];
        for (var c = col; c < n; c++) m[r][c] -= factor * m[col][c];
      }
    }
    return det;
  }
  function matrixInverse(A) {
    var n = A ? A.length : 0;
    if (n === 0) return null;
    var identity = matrixIdentity(n);
    var columns = [];
    for (var j = 0; j < n; j++) {
      var b = identity.map(function (row) { return row[j]; });
      var x = solveLinear(A, b);
      if (!x) return null;
      columns.push(x);
    }
    var out = matrixZeros(n, n);
    for (var i = 0; i < n; i++) {
      for (j = 0; j < n; j++) out[i][j] = columns[j][i];
    }
    return out;
  }
  function leastSquares(A, b) {
    /* 正規方程 (A^T A) x = A^T b；奇異時回傳 null */
    var At = matrixTranspose(A);
    var AtA = matrixMultiply(At, A);
    var Atb = matrixVectorMultiply(At, b);
    return solveLinear(AtA, Atb);
  }
  function polynomialFit(xs, ys, degree) {
    var deg = degree === undefined ? 2 : degree;
    var A = xs.map(function (x) {
      var row = [];
      for (var p = 0; p <= deg; p++) row.push(Math.pow(x, p));
      return row;
    });
    var coeffs = leastSquares(A, ys);
    if (!coeffs) return null;
    return {
      coefficients: coeffs,
      predict: function (x) {
        var acc = 0;
        for (var p = 0; p < coeffs.length; p++) {
          acc += coeffs[p] * Math.pow(x, p);
        }
        return acc;
      }
    };
  }
  function eigen2x2(A) {
    var trace = A[0][0] + A[1][1];
    var det = A[0][0] * A[1][1] - A[0][1] * A[1][0];
    var disc = trace * trace / 4 - det;
    if (disc < 0) {
      return { complex: true, real: trace / 2,
        imaginary: Math.sqrt(-disc), values: [] };
    }
    var s = Math.sqrt(disc);
    return { complex: false,
      values: [trace / 2 + s, trace / 2 - s] };
  }
  function vectorDot(a, b) {
    var acc = 0;
    var n = Math.min(a.length, b.length);
    for (var i = 0; i < n; i++) acc += a[i] * b[i];
    return acc;
  }
  function vectorNorm(a) {
    return Math.sqrt(vectorDot(a, a));
  }
  function vectorNormalize(a) {
    var len = vectorNorm(a);
    if (len < EPS) return a.map(function () { return 0; });
    return a.map(function (v) { return v / len; });
  }
  var linalg = {
    identity: matrixIdentity, zeros: matrixZeros, clone: matrixClone,
    transpose: matrixTranspose, multiply: matrixMultiply,
    matrixMultiply: matrixMultiply,
    vectorMultiply: matrixVectorMultiply, add: matrixAdd,
    scale: matrixScale, solveLinear: solveLinear, solve: solveLinear,
    determinant: matrixDeterminant, inverse: matrixInverse,
    invert: matrixInverse, leastSquares: leastSquares,
    polynomialFit: polynomialFit, eigen2x2: eigen2x2,
    vectorDot: vectorDot, vectorNorm: vectorNorm,
    vectorNormalize: vectorNormalize
  };

  /* ================= 復原堆疊 ================= */

  function UndoStack(limit, initialState) {
    if (!(this instanceof UndoStack)) {
      return new UndoStack(limit, initialState);
    }
    this.limit = Math.max(1, limit || 100);
    this._past = [];
    this._future = [];
    this._current = initialState === undefined ? null : initialState;
    this._hasCurrent = initialState !== undefined;
    this._listeners = [];
  }
  UndoStack.prototype._emit = function (action) {
    var snapshot = {
      action: action, current: this._current,
      canUndo: this.canUndo(), canRedo: this.canRedo()
    };
    this._listeners.slice().forEach(function (fn) { fn(snapshot); });
  };
  UndoStack.prototype.onChange = function (fn) {
    this._listeners.push(fn);
    var self = this;
    return function () {
      var idx = self._listeners.indexOf(fn);
      if (idx >= 0) self._listeners.splice(idx, 1);
    };
  };
  UndoStack.prototype.push = function (state) {
    if (this._hasCurrent) {
      this._past.push(this._current);
      while (this._past.length > this.limit) this._past.shift();
    }
    this._current = state;
    this._hasCurrent = true;
    this._future = [];
    this._emit('push');
    return this._current;
  };
  UndoStack.prototype.undo = function () {
    if (!this.canUndo()) return this._current;
    this._future.push(this._current);
    this._current = this._past.pop();
    this._emit('undo');
    return this._current;
  };
  UndoStack.prototype.redo = function () {
    if (!this.canRedo()) return this._current;
    this._past.push(this._current);
    this._current = this._future.pop();
    this._emit('redo');
    return this._current;
  };
  UndoStack.prototype.canUndo = function () {
    return this._past.length > 0;
  };
  UndoStack.prototype.canRedo = function () {
    return this._future.length > 0;
  };
  UndoStack.prototype.current = function () {
    return this._current;
  };
  UndoStack.prototype.peekUndo = function () {
    return this._past.length
      ? this._past[this._past.length - 1] : null;
  };
  UndoStack.prototype.peekRedo = function () {
    return this._future.length
      ? this._future[this._future.length - 1] : null;
  };
  UndoStack.prototype.clear = function (state) {
    this._past = [];
    this._future = [];
    if (state !== undefined) {
      this._current = state;
      this._hasCurrent = true;
    }
    this._emit('clear');
  };
  UndoStack.prototype.setLimit = function (limit) {
    this.limit = Math.max(1, limit || 100);
    while (this._past.length > this.limit) this._past.shift();
  };
  UndoStack.prototype.size = function () {
    return this._past.length + (this._hasCurrent ? 1 : 0) +
      this._future.length;
  };
  UndoStack.prototype.depth = function () {
    return { past: this._past.length, future: this._future.length };
  };
  function createUndoStack(limit, initialState) {
    return new UndoStack(limit, initialState);
  }

  /* ================= 事件發射器 ================= */

  function EventEmitter() {
    if (!(this instanceof EventEmitter)) return new EventEmitter();
    this._handlers = {};
  }
  EventEmitter.prototype.on = function (event, handler) {
    if (!this._handlers[event]) this._handlers[event] = [];
    this._handlers[event].push(handler);
    var self = this;
    return function () { self.off(event, handler); };
  };
  EventEmitter.prototype.once = function (event, handler) {
    var self = this;
    function wrapper() {
      self.off(event, wrapper);
      handler.apply(null, arguments);
    }
    wrapper._original = handler;
    return this.on(event, wrapper);
  };
  EventEmitter.prototype.off = function (event, handler) {
    if (!event) {
      this._handlers = {};
      return this;
    }
    var list = this._handlers[event];
    if (!list) return this;
    if (!handler) {
      delete this._handlers[event];
      return this;
    }
    this._handlers[event] = list.filter(function (fn) {
      return fn !== handler && fn._original !== handler;
    });
    return this;
  };
  EventEmitter.prototype.emit = function (event) {
    var args = Array.prototype.slice.call(arguments, 1);
    var list = (this._handlers[event] || []).slice();
    var wildcard = (this._handlers['*'] || []).slice();
    var i;
    for (i = 0; i < list.length; i++) list[i].apply(null, args);
    for (i = 0; i < wildcard.length; i++) {
      wildcard[i].apply(null, [event].concat(args));
    }
    return list.length + wildcard.length > 0;
  };
  EventEmitter.prototype.listenerCount = function (event) {
    return (this._handlers[event] || []).length;
  };
  EventEmitter.prototype.eventNames = function () {
    return Object.keys(this._handlers).filter(function (name) {
      return this._handlers[name].length > 0;
    }, this);
  };
  EventEmitter.prototype.removeAllListeners = function (event) {
    return this.off(event);
  };
  function createEventEmitter() {
    return new EventEmitter();
  }

  /* ================= 序列化與識別碼 ================= */

  function deepClone(value) {
    if (value === null || typeof value !== 'object') return value;
    if (Array.isArray(value)) {
      return value.map(function (item) { return deepClone(item); });
    }
    if (value instanceof Date) return new Date(value.getTime());
    var out = {};
    Object.keys(value).forEach(function (key) {
      var v = value[key];
      if (typeof v === 'function' || v === undefined) return;
      out[key] = deepClone(v);
    });
    return out;
  }
  function stableStringify(value) {
    if (value === null || typeof value !== 'object') {
      return JSON.stringify(value);
    }
    if (Array.isArray(value)) {
      return '[' + value.map(function (item) {
        return stableStringify(item === undefined ? null : item);
      }).join(',') + ']';
    }
    var keys = Object.keys(value).sort();
    var parts = [];
    keys.forEach(function (key) {
      var v = value[key];
      if (v === undefined || typeof v === 'function') return;
      parts.push(JSON.stringify(key) + ':' + stableStringify(v));
    });
    return '{' + parts.join(',') + '}';
  }
  function deepEqual(a, b) {
    if (a === b) return true;
    if (typeof a !== typeof b) return false;
    if (a === null || b === null) return false;
    if (typeof a === 'number' && isNaN(a) && isNaN(b)) return true;
    if (typeof a !== 'object') return false;
    if (Array.isArray(a) !== Array.isArray(b)) return false;
    var keysA = Object.keys(a);
    var keysB = Object.keys(b);
    if (keysA.length !== keysB.length) return false;
    for (var i = 0; i < keysA.length; i++) {
      var key = keysA[i];
      if (!Object.prototype.hasOwnProperty.call(b, key)) return false;
      if (!deepEqual(a[key], b[key])) return false;
    }
    return true;
  }
  function safeJsonParse(text, fallback) {
    try {
      return JSON.parse(text);
    } catch (err) {
      return fallback === undefined ? null : fallback;
    }
  }
  var idCounter = 0;
  function nextId(prefix) {
    idCounter++;
    var timePart = Date.now().toString(36);
    var countPart = idCounter.toString(36);
    var randomPart = Math.floor(Math.random() * 0xFFFFFF)
      .toString(36);
    return (prefix || 'id') + '-' + timePart + '-' +
      countPart + '-' + randomPart;
  }
  function slugify(text) {
    return String(text || '').trim().toLowerCase()
      .replace(/[^a-z0-9\u4e00-\u9fff]+/g, '-')
      .replace(/^-+|-+$/g, '');
  }
  function escapeHtml(text) {
    return String(text === null || text === undefined ? '' : text)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }
  function escapeRegExp(text) {
    return String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }
  function debounce(fn, wait) {
    var timer = null;
    var lastArgs = null;
    var lastThis = null;
    function debounced() {
      lastArgs = arguments;
      lastThis = this;
      if (timer) clearTimeout(timer);
      timer = setTimeout(function () {
        timer = null;
        fn.apply(lastThis, lastArgs);
      }, wait || 200);
    }
    debounced.cancel = function () {
      if (timer) clearTimeout(timer);
      timer = null;
    };
    debounced.flush = function () {
      if (!timer) return;
      clearTimeout(timer);
      timer = null;
      fn.apply(lastThis, lastArgs);
    };
    return debounced;
  }
  function throttle(fn, wait) {
    var lastRun = 0;
    var timer = null;
    return function () {
      var now = Date.now();
      var remaining = (wait || 200) - (now - lastRun);
      var args = arguments;
      var self = this;
      if (remaining <= 0) {
        lastRun = now;
        fn.apply(self, args);
      } else if (!timer) {
        timer = setTimeout(function () {
          timer = null;
          lastRun = Date.now();
          fn.apply(self, args);
        }, remaining);
      }
    };
  }
  function memoize(fn, keyFn) {
    var cache = {};
    return function () {
      var key = keyFn ? keyFn.apply(null, arguments)
        : stableStringify(Array.prototype.slice.call(arguments));
      if (Object.prototype.hasOwnProperty.call(cache, key)) {
        return cache[key];
      }
      var result = fn.apply(this, arguments);
      cache[key] = result;
      return result;
    };
  }
  function groupBy(items, keyFn) {
    var out = {};
    items.forEach(function (item) {
      var key = String(keyFn(item));
      if (!out[key]) out[key] = [];
      out[key].push(item);
    });
    return out;
  }
  function unique(items) {
    var seen = {};
    var out = [];
    items.forEach(function (item) {
      var key = typeof item + ':' + String(item);
      if (!seen[key]) {
        seen[key] = true;
        out.push(item);
      }
    });
    return out;
  }
  function chunk(items, size) {
    var out = [];
    var n = Math.max(1, size || 1);
    for (var i = 0; i < items.length; i += n) {
      out.push(items.slice(i, i + n));
    }
    return out;
  }
  function range(start, end, stepSize) {
    if (end === undefined) { end = start; start = 0; }
    var step = stepSize || (end >= start ? 1 : -1);
    var out = [];
    if (step > 0) {
      for (var v = start; v < end; v += step) out.push(v);
    } else if (step < 0) {
      for (var w = start; w > end; w += step) out.push(w);
    }
    return out;
  }
  function zip(a, b) {
    var n = Math.min(a.length, b.length);
    var out = [];
    for (var i = 0; i < n; i++) out.push([a[i], b[i]]);
    return out;
  }

  /* ================= 瀏覽器輔助（防護式） ================= */

  function downloadText(filename, text, mimeType) {
    if (typeof document === 'undefined' ||
        typeof Blob === 'undefined' ||
        typeof URL === 'undefined' || !URL.createObjectURL) {
      return false;
    }
    var blob = new Blob([String(text)],
      { type: mimeType || 'text/plain;charset=utf-8' });
    var url = URL.createObjectURL(blob);
    var link = document.createElement('a');
    link.href = url;
    link.download = filename || '下載.txt';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
    return true;
  }
  function downloadBlob(filename, blob) {
    if (typeof document === 'undefined' ||
        typeof URL === 'undefined' || !URL.createObjectURL) {
      return false;
    }
    var url = URL.createObjectURL(blob);
    var link = document.createElement('a');
    link.href = url;
    link.download = filename || '下載';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
    return true;
  }
  function fitCanvas(canvas, options) {
    if (!canvas || typeof document === 'undefined') return null;
    var opts = options || {};
    var dpr = opts.devicePixelRatio ||
      (typeof window !== 'undefined' ? window.devicePixelRatio : 1) || 1;
    var rect = canvas.getBoundingClientRect
      ? canvas.getBoundingClientRect() : null;
    var cssWidth = opts.width || (rect && rect.width) ||
      canvas.clientWidth || canvas.width || 300;
    var cssHeight = opts.height || (rect && rect.height) ||
      canvas.clientHeight || canvas.height || 150;
    var pixelWidth = Math.max(1, Math.round(cssWidth * dpr));
    var pixelHeight = Math.max(1, Math.round(cssHeight * dpr));
    if (canvas.width !== pixelWidth) canvas.width = pixelWidth;
    if (canvas.height !== pixelHeight) canvas.height = pixelHeight;
    if (opts.setStyle !== false && canvas.style) {
      canvas.style.width = cssWidth + 'px';
      canvas.style.height = cssHeight + 'px';
    }
    var ctx = canvas.getContext ? canvas.getContext('2d') : null;
    if (ctx && ctx.setTransform) ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { width: cssWidth, height: cssHeight,
      pixelWidth: pixelWidth, pixelHeight: pixelHeight,
      dpr: dpr, ctx: ctx };
  }
  function pointerPos(canvas, event) {
    if (!event) return { x: 0, y: 0 };
    var clientX = event.clientX;
    var clientY = event.clientY;
    if ((clientX === undefined || clientY === undefined) &&
        event.touches && event.touches.length > 0) {
      clientX = event.touches[0].clientX;
      clientY = event.touches[0].clientY;
    }
    if (canvas && canvas.getBoundingClientRect &&
        clientX !== undefined) {
      var rect = canvas.getBoundingClientRect();
      var scaleX = rect.width
        ? (canvas.clientWidth || rect.width) / rect.width : 1;
      var scaleY = rect.height
        ? (canvas.clientHeight || rect.height) / rect.height : 1;
      return {
        x: (clientX - rect.left) * scaleX,
        y: (clientY - rect.top) * scaleY
      };
    }
    return { x: num(event.offsetX), y: num(event.offsetY) };
  }
  function isBrowser() {
    return typeof document !== 'undefined' &&
      typeof window !== 'undefined';
  }
  function copyText(text) {
    if (typeof navigator === 'undefined' || !navigator.clipboard) {
      return Promise.reject(new Error('此環境不支援剪貼簿'));
    }
    return navigator.clipboard.writeText(String(text));
  }

  /* ================= 匯出 ================= */

  var mathApi = {
    PI: PI, TAU: TAU, EPS: EPS, clamp: clamp, clamp01: clamp01,
    lerp: lerp, invLerp: invLerp, remap: remap,
    remapClamped: remapClamped, smoothstep: smoothstep,
    smootherstep: smootherstep, step: step, sign: sign, fract: fract,
    mod: mod, wrap: wrap, pingPong: pingPong,
    approxEqual: approxEqual, deg2rad: deg2rad, rad2deg: rad2deg,
    angleWrap: angleWrap, angleWrapDeg: angleWrapDeg,
    angleLerp: angleLerp, angleDistance: angleDistance,
    dist2d: dist2d, distSq2d: distSq2d, manhattan: manhattan,
    chebyshev: chebyshev, hypot3: hypot3, snap: snap,
    snapAngle: snapAngle, roundTo: roundTo, ceilTo: ceilTo,
    floorTo: floorTo, logBase: logBase, log2Safe: log2Safe,
    log10Safe: log10Safe, dbToGain: dbToGain, gainToDb: gainToDb,
    powerDbToRatio: powerDbToRatio, ratioToPowerDb: ratioToPowerDb,
    sigmoid: sigmoid, tanh: tanhApprox, softplus: softplus,
    relu: relu, gaussian: gaussian, sinc: sinc, gcd: gcd, lcm: lcm,
    factorial: factorial, combinations: combinations,
    permutations: permutations, isPrime: isPrime,
    fibonacci: fibonacci, primeFactors: primeFactors,
    divisors: divisors, quadraticRoots: quadraticRoots,
    cubicBezier1d: cubicBezier1d,
    quadraticBezier1d: quadraticBezier1d,
    catmullRom1d: catmullRom1d, hermite: hermite,
    expDecay: expDecay, moveTowards: moveTowards,
    dampAngle: dampAngle, inverseSqrt: inverseSqrt,
    safeDivide: safeDivide, inRange: inRange,
    toFixedTrim: toFixedTrim, easing: easing,
    applyEasing: applyEasing, easingNames: easingNames,
    mulberry32: mulberry32, sfc32: sfc32, hashString: hashString,
    rngFromString: rngFromString, createRng: createRng,
    randRange: randRange, randInt: randInt, pick: pick,
    shuffle: shuffle, sample: sample, weightedPick: weightedPick,
    randBool: randBool, randSign: randSign,
    randGaussian: randGaussian,
    randPointInCircle: randPointInCircle,
    randPointOnCircle: randPointOnCircle,
    randPointInRect: randPointInRect,
    valueNoise1d: valueNoise1d, valueNoise2d: valueNoise2d,
    fbm2d: fbm2d, ridgedNoise2d: ridgedNoise2d
  };

  KOS.pro.shared = {
    math: mathApi,
    easing: easing,
    vec2: vec2,
    vec3: vec3,
    quat: quat,
    mat4: mat4,
    affine2d: affine2d,
    geometry2d: geometry2d,
    geom2d: geometry2d,
    geometry: geometry2d,
    units: units,
    format: units,
    color: color,
    palettes: palettes,
    stats: stats,
    linalg: linalg,
    linearAlgebra: linalg,
    UndoStack: UndoStack,
    createUndoStack: createUndoStack,
    EventEmitter: EventEmitter,
    createEventEmitter: createEventEmitter,
    deepClone: deepClone,
    stableStringify: stableStringify,
    deepEqual: deepEqual,
    safeJsonParse: safeJsonParse,
    nextId: nextId,
    slugify: slugify,
    escapeHtml: escapeHtml,
    escapeRegExp: escapeRegExp,
    debounce: debounce,
    throttle: throttle,
    memoize: memoize,
    groupBy: groupBy,
    unique: unique,
    chunk: chunk,
    range: range,
    zip: zip,
    downloadText: downloadText,
    downloadBlob: downloadBlob,
    fitCanvas: fitCanvas,
    pointerPos: pointerPos,
    isBrowser: isBrowser,
    copyText: copyText,
    /* 常用函式平鋪，方便各 pro 模組直接取用 */
    clamp: clamp, lerp: lerp, invLerp: invLerp, remap: remap,
    smoothstep: smoothstep, deg2rad: deg2rad, rad2deg: rad2deg,
    angleWrap: angleWrap, dist2d: dist2d, mulberry32: mulberry32,
    createRng: createRng, randRange: randRange, randInt: randInt,
    pick: pick, shuffle: shuffle, roundTo: roundTo,
    formatSI: formatSI, parseSI: parseSI, parseValue: parseValue,
    formatTime: formatTime, formatBytes: formatBytes,
    hexToRgb: hexToRgb, rgbToHex: rgbToHex, hslToRgb: hslToRgb,
    rgbToHsl: rgbToHsl, lerpColor: lerpColor, colorRamp: colorRamp,
    solveLinear: solveLinear, matrixMultiply: matrixMultiply,
    pointInPolygon: pointInPolygon, convexHull: convexHull
  };
})();
