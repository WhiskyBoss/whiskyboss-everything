var KOS = globalThis.KOS || (globalThis.KOS = {});
(function () {
'use strict';
var civ = KOS.civ || (KOS.civ = {});
var mapGen = civ.mapGen || (civ.mapGen = {});

/* WhiskyBoss Everything 文明模組：六角地圖、程序生成、尋路與視野。
   本檔只負責地圖層，不處理城市生產、科技或外交狀態。
   所有隨機流程皆由種子決定，相同輸入必產生相同地圖。 */

var SQRT3 = Math.sqrt(3);
var TERRAIN_IDS = ['ocean', 'coast', 'grassland', 'plains', 'desert', 'tundra', 'snow', 'mountain'];
var FEATURE_IDS = ['forest', 'rainforest', 'marsh', 'oasis', 'floodplains', 'reef', 'ice', 'volcano', 'geothermal'];
var WATER_TERRAINS = { ocean: true, coast: true };
var LAND_TERRAINS = {
  grassland: true, plains: true, desert: true,
  tundra: true, snow: true, mountain: true
};
var DIRECTIONS = [
  { q: 1, r: 0, name: '東', short: 'E', angle: 0 },
  { q: 1, r: -1, name: '東北', short: 'NE', angle: -60 },
  { q: 0, r: -1, name: '西北', short: 'NW', angle: -120 },
  { q: -1, r: 0, name: '西', short: 'W', angle: 180 },
  { q: -1, r: 1, name: '西南', short: 'SW', angle: 120 },
  { q: 0, r: 1, name: '東南', short: 'SE', angle: 60 }
];
var OPPOSITE_DIR = [3, 4, 5, 0, 1, 2];
var TERRAIN_NAMES = {
  ocean: '海洋', coast: '海岸', grassland: '草原', plains: '平原',
  desert: '沙漠', tundra: '苔原', snow: '雪地', mountain: '山脈'
};
var FEATURE_NAMES = {
  forest: '森林', rainforest: '雨林', marsh: '沼澤', oasis: '綠洲',
  floodplains: '氾濫平原', reef: '礁石', ice: '冰層',
  volcano: '火山', geothermal: '地熱裂縫'
};
var TERRAIN_COLORS = {
  ocean: '#1d4e89', coast: '#3f8fbf', grassland: '#69a84f', plains: '#c2b280',
  desert: '#e3c878', tundra: '#9aa78e', snow: '#eef3f6', mountain: '#7a6a5f'
};
var FEATURE_COLORS = {
  forest: '#2e6b34', rainforest: '#1f7a4d', marsh: '#5f8f6a', oasis: '#3fa7a0',
  floodplains: '#8fbf6a', reef: '#57c4ad', ice: '#dff4fb',
  volcano: '#b84a2b', geothermal: '#d98a3d'
};
var YIELD_KEYS = ['food', 'production', 'gold', 'science', 'culture', 'faith'];
var YIELD_NAMES = {
  food: '食物', production: '生產力', gold: '金幣',
  science: '科學', culture: '文化', faith: '信仰'
};
var MAP_TYPE_NAMES = {
  continents: '多大陸', pangaea: '盤古大陸', archipelago: '群島',
  inlandSea: '內海', fractal: '碎形世界'
};
var CLIMATE_NAMES = {
  tropical: '熱帶', subtropical: '亞熱帶', temperate: '溫帶',
  arid: '乾燥帶', subarctic: '亞寒帶', polar: '極地', oceanic: '海洋性氣候'
};

function clamp(v, lo, hi) {
  if (v < lo) return lo;
  if (v > hi) return hi;
  return v;
}
function clamp01(v) {
  return clamp(v, 0, 1);
}
function lerp(a, b, t) {
  return a + (b - a) * t;
}
function inverseLerp(a, b, v) {
  if (a === b) return 0;
  return clamp01((v - a) / (b - a));
}
function smoothstep(a, b, v) {
  var t = inverseLerp(a, b, v);
  return t * t * (3 - 2 * t);
}
function smootherstep(a, b, v) {
  var t = inverseLerp(a, b, v);
  return t * t * t * (t * (t * 6 - 15) + 10);
}
function sign(v) {
  if (v > 0) return 1;
  if (v < 0) return -1;
  return 0;
}
function isFiniteNumber(v) {
  return typeof v === 'number' && isFinite(v);
}
function toNumber(v, fallback) {
  var n = Number(v);
  return isFinite(n) ? n : fallback;
}
function toInt(v, fallback) {
  return Math.round(toNumber(v, fallback));
}
function roundTo(v, places) {
  var p = Math.pow(10, places || 0);
  return Math.round(v * p) / p;
}
function sumArray(arr) {
  var s = 0;
  for (var i = 0; i < arr.length; i++) s += arr[i];
  return s;
}
function meanArray(arr) {
  if (!arr.length) return 0;
  return sumArray(arr) / arr.length;
}
function minArray(arr) {
  var m = Infinity;
  for (var i = 0; i < arr.length; i++) if (arr[i] < m) m = arr[i];
  return m === Infinity ? 0 : m;
}
function maxArray(arr) {
  var m = -Infinity;
  for (var i = 0; i < arr.length; i++) if (arr[i] > m) m = arr[i];
  return m === -Infinity ? 0 : m;
}
function medianArray(arr) {
  if (!arr.length) return 0;
  var copy = arr.slice().sort(function (a, b) { return a - b; });
  var mid = Math.floor(copy.length / 2);
  if (copy.length % 2) return copy[mid];
  return (copy[mid - 1] + copy[mid]) / 2;
}
function percentileArray(arr, p) {
  if (!arr.length) return 0;
  var copy = arr.slice().sort(function (a, b) { return a - b; });
  var idx = clamp(Math.floor(clamp01(p) * copy.length), 0, copy.length - 1);
  return copy[idx];
}
function quantileThreshold(arr, fractionBelow) {
  return percentileArray(arr, fractionBelow);
}
function normalizeArray(arr) {
  var lo = minArray(arr);
  var hi = maxArray(arr);
  var span = hi - lo || 1;
  var out = new Array(arr.length);
  for (var i = 0; i < arr.length; i++) out[i] = (arr[i] - lo) / span;
  return out;
}
function copyArray(arr) {
  return arr ? arr.slice() : [];
}
function uniqueArray(arr) {
  var seen = {};
  var out = [];
  for (var i = 0; i < arr.length; i++) {
    var key = String(arr[i]);
    if (!seen[key]) {
      seen[key] = true;
      out.push(arr[i]);
    }
  }
  return out;
}
function hasOwn(obj, key) {
  return !!obj && Object.prototype.hasOwnProperty.call(obj, key);
}
function shallowCopy(obj) {
  var out = {};
  if (!obj) return out;
  for (var k in obj) if (hasOwn(obj, k)) out[k] = obj[k];
  return out;
}
function deepClone(value) {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) {
    var arr = [];
    for (var i = 0; i < value.length; i++) arr.push(deepClone(value[i]));
    return arr;
  }
  var out = {};
  for (var k in value) if (hasOwn(value, k)) out[k] = deepClone(value[k]);
  return out;
}

/* ---------- 確定性隨機數 ---------- */

function hashSeed(seed) {
  var h = 2166136261 >>> 0;
  var text = String(seed === undefined || seed === null ? 'kavalan' : seed);
  for (var i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  h ^= h >>> 16;
  h = Math.imul(h, 2246822507);
  h ^= h >>> 13;
  h = Math.imul(h, 3266489909);
  h ^= h >>> 16;
  return h >>> 0;
}
function makeRng(seed) {
  var state = hashSeed(seed) || 0x9e3779b9;
  var rng = function () {
    state = (state + 0x6D2B79F5) >>> 0;
    var t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  rng.seed = seed;
  rng.getState = function () { return state >>> 0; };
  rng.setState = function (next) { state = (next >>> 0) || 0x9e3779b9; };
  rng.int = function (min, max) { return rngInt(rng, min, max); };
  rng.range = function (min, max) { return min + rng() * (max - min); };
  rng.chance = function (p) { return rng() < p; };
  rng.pick = function (arr) { return rngPick(rng, arr); };
  rng.shuffle = function (arr) { return rngShuffle(rng, arr); };
  return rng;
}
function rngNext(stateObj) {
  if (!stateObj || typeof stateObj !== 'object') {
    throw new Error('rngNext 需要含有 rngState 的狀態物件');
  }
  if (!isFiniteNumber(stateObj.rngState)) {
    stateObj.rngState = hashSeed(stateObj.seed);
  }
  var state = (stateObj.rngState + 0x6D2B79F5) >>> 0;
  stateObj.rngState = state;
  var t = state;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
function rngFromState(stateObj) {
  return function () { return rngNext(stateObj); };
}
function rngInt(rng, min, max) {
  var lo = Math.ceil(Math.min(min, max));
  var hi = Math.floor(Math.max(min, max));
  return lo + Math.floor(rng() * (hi - lo + 1));
}
function rngFloat(rng, min, max) {
  return min + rng() * (max - min);
}
function rngChance(rng, probability) {
  return rng() < clamp01(probability);
}
function rngPick(rng, arr) {
  if (!arr || !arr.length) return null;
  return arr[Math.floor(rng() * arr.length)];
}
function rngShuffle(rng, arr) {
  var out = arr.slice();
  for (var i = out.length - 1; i > 0; i--) {
    var j = Math.floor(rng() * (i + 1));
    var tmp = out[i];
    out[i] = out[j];
    out[j] = tmp;
  }
  return out;
}
function shuffleInPlace(rng, arr) {
  for (var i = arr.length - 1; i > 0; i--) {
    var j = Math.floor(rng() * (i + 1));
    var tmp = arr[i];
    arr[i] = arr[j];
    arr[j] = tmp;
  }
  return arr;
}
function weightedPick(rng, items, weightFn) {
  var total = 0;
  var weights = [];
  for (var i = 0; i < items.length; i++) {
    var w = Math.max(0, weightFn(items[i], i));
    weights.push(w);
    total += w;
  }
  if (total <= 0) return items.length ? items[0] : null;
  var roll = rng() * total;
  for (var j = 0; j < items.length; j++) {
    roll -= weights[j];
    if (roll <= 0) return items[j];
  }
  return items[items.length - 1];
}
function weightedIndex(rng, weights) {
  var total = sumArray(weights);
  if (total <= 0) return 0;
  var roll = rng() * total;
  for (var i = 0; i < weights.length; i++) {
    roll -= weights[i];
    if (roll <= 0) return i;
  }
  return weights.length - 1;
}
function gaussian(rng, mean, deviation) {
  var u = 0;
  var v = 0;
  while (u === 0) u = rng();
  while (v === 0) v = rng();
  var z = Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  return (mean || 0) + z * (deviation === undefined ? 1 : deviation);
}
function rngGaussianClamped(rng, mean, deviation, lo, hi) {
  return clamp(gaussian(rng, mean, deviation), lo, hi);
}
function sampleWithoutReplacement(rng, arr, count) {
  var pool = rngShuffle(rng, arr);
  return pool.slice(0, clamp(count, 0, pool.length));
}
var deriveSeedCache = {};
var deriveSeedCacheSize = 0;
function deriveSeed(seed, label) {
  var key = String(seed) + ':' + String(label);
  var cached = deriveSeedCache[key];
  if (cached !== undefined) return cached;
  if (deriveSeedCacheSize > 128) {
    deriveSeedCache = {};
    deriveSeedCacheSize = 0;
  }
  var value = hashSeed(key);
  deriveSeedCache[key] = value;
  deriveSeedCacheSize++;
  return value;
}
function rngFor(seed, label) {
  return makeRng(deriveSeed(seed, label));
}

/* ---------- 值噪聲、fBm 與場域 ---------- */

var lastSeedValue = null;
var lastSeedInt = 0;
function seedInt(seed) {
  if (seed === lastSeedValue) return lastSeedInt;
  lastSeedValue = seed;
  lastSeedInt = hashSeed(seed) >>> 0;
  return lastSeedInt;
}
var octaveSeedCache = {};
var octaveSeedCacheSize = 0;
function octaveSeedInts(seed, label, octaves) {
  var key = String(seed) + '|' + label + '|' + octaves;
  var cached = octaveSeedCache[key];
  if (cached) return cached;
  if (octaveSeedCacheSize > 64) {
    octaveSeedCache = {};
    octaveSeedCacheSize = 0;
  }
  var seeds = [];
  for (var i = 0; i < octaves; i++) {
    seeds.push(hashSeed(deriveSeed(seed, label + i)) >>> 0);
  }
  octaveSeedCache[key] = seeds;
  octaveSeedCacheSize++;
  return seeds;
}
function latticeHashInt(ix, iy, seedValue) {
  var h = seedValue >>> 0;
  h ^= Math.imul(ix | 0, 374761393);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= Math.imul(iy | 0, 668265263);
  h = Math.imul(h ^ (h >>> 16), 2246822519);
  h ^= h >>> 13;
  return (h >>> 0) / 4294967296;
}
function latticeHash(ix, iy, seed) {
  return latticeHashInt(ix, iy, seedInt(seed));
}
function valueNoiseInt(x, y, seedValue) {
  var ix = Math.floor(x);
  var iy = Math.floor(y);
  var fx = x - ix;
  var fy = y - iy;
  var ux = fx * fx * (3 - 2 * fx);
  var uy = fy * fy * (3 - 2 * fy);
  var a = latticeHashInt(ix, iy, seedValue);
  var b = latticeHashInt(ix + 1, iy, seedValue);
  var c = latticeHashInt(ix, iy + 1, seedValue);
  var d = latticeHashInt(ix + 1, iy + 1, seedValue);
  return lerp(lerp(a, b, ux), lerp(c, d, ux), uy);
}
function valueNoise2D(x, y, seed) {
  var ix = Math.floor(x);
  var iy = Math.floor(y);
  var fx = x - ix;
  var fy = y - iy;
  var ux = fx * fx * (3 - 2 * fx);
  var uy = fy * fy * (3 - 2 * fy);
  var a = latticeHash(ix, iy, seed);
  var b = latticeHash(ix + 1, iy, seed);
  var c = latticeHash(ix, iy + 1, seed);
  var d = latticeHash(ix + 1, iy + 1, seed);
  return lerp(lerp(a, b, ux), lerp(c, d, ux), uy);
}
function gradientVector(ix, iy, seed) {
  var angle = latticeHash(ix, iy, seed) * Math.PI * 2;
  return { x: Math.cos(angle), y: Math.sin(angle) };
}
function gradientNoise2D(x, y, seed) {
  var ix = Math.floor(x);
  var iy = Math.floor(y);
  var fx = x - ix;
  var fy = y - iy;
  var ux = fx * fx * fx * (fx * (fx * 6 - 15) + 10);
  var uy = fy * fy * fy * (fy * (fy * 6 - 15) + 10);
  function dot(cx, cy) {
    var g = gradientVector(cx, cy, seed);
    return g.x * (x - cx) + g.y * (y - cy);
  }
  var value = lerp(
    lerp(dot(ix, iy), dot(ix + 1, iy), ux),
    lerp(dot(ix, iy + 1), dot(ix + 1, iy + 1), ux), uy);
  return clamp01(value * 0.7071 + 0.5);
}
function fbm2D(x, y, seed, options) {
  var opts = options || {};
  var octaves = opts.octaves ? Math.min(10, Math.max(1, Math.round(opts.octaves))) : 5;
  var lacunarity = opts.lacunarity || 2;
  var gain = opts.gain === undefined ? 0.5 : opts.gain;
  var frequency = opts.frequency || 1;
  var amplitude = 1;
  var total = 0;
  var norm = 0;
  var px = x * frequency;
  var py = y * frequency;
  var octaveSeeds = octaveSeedInts(seed, 'oct', octaves);
  for (var i = 0; i < octaves; i++) {
    total += valueNoiseInt(px, py, octaveSeeds[i]) * amplitude;
    norm += amplitude;
    px *= lacunarity;
    py *= lacunarity;
    amplitude *= gain;
  }
  return norm ? total / norm : 0;
}
function ridgedNoise2D(x, y, seed, options) {
  var opts = options || {};
  var octaves = opts.octaves ? Math.min(10, Math.max(1, Math.round(opts.octaves))) : 5;
  var lacunarity = opts.lacunarity || 2.1;
  var gain = opts.gain === undefined ? 0.52 : opts.gain;
  var frequency = opts.frequency || 1;
  var amplitude = 0.55;
  var total = 0;
  var norm = 0;
  var px = x * frequency;
  var py = y * frequency;
  var weight = 1;
  var octaveSeeds = octaveSeedInts(seed, 'ridge', octaves);
  for (var i = 0; i < octaves; i++) {
    var n = valueNoiseInt(px, py, octaveSeeds[i]);
    var ridge = 1 - Math.abs(2 * n - 1);
    ridge = ridge * ridge * weight;
    weight = clamp01(ridge * 1.4);
    total += ridge * amplitude;
    norm += amplitude;
    px *= lacunarity;
    py *= lacunarity;
    amplitude *= gain;
  }
  return norm ? clamp01(total / norm) : 0;
}
function billowNoise2D(x, y, seed, options) {
  var opts = options || {};
  var octaves = opts.octaves ? Math.min(10, Math.max(1, Math.round(opts.octaves))) : 4;
  var total = 0;
  var norm = 0;
  var amplitude = 1;
  var px = x * (opts.frequency || 1);
  var py = y * (opts.frequency || 1);
  var octaveSeeds = octaveSeedInts(seed, 'billow', octaves);
  for (var i = 0; i < octaves; i++) {
    var n = Math.abs(2 * valueNoiseInt(px, py, octaveSeeds[i]) - 1);
    total += n * amplitude;
    norm += amplitude;
    px *= 2;
    py *= 2;
    amplitude *= 0.5;
  }
  return norm ? total / norm : 0;
}
function turbulence2D(x, y, seed, options) {
  var opts = options || {};
  var octaves = opts.octaves ? Math.min(10, Math.max(1, Math.round(opts.octaves))) : 5;
  var total = 0;
  var norm = 0;
  var amplitude = 1;
  var px = x * (opts.frequency || 1);
  var py = y * (opts.frequency || 1);
  var octaveSeeds = octaveSeedInts(seed, 'turb', octaves);
  for (var i = 0; i < octaves; i++) {
    total += Math.abs(2 * valueNoiseInt(px, py, octaveSeeds[i]) - 1) * amplitude;
    norm += amplitude;
    px *= 2.03;
    py *= 2.03;
    amplitude *= 0.5;
  }
  return norm ? total / norm : 0;
}
var WARP_OPTS_3 = { octaves: 3 };
var WARP_OPTS_4 = { octaves: 4 };
function domainWarp2D(x, y, seed, strength, octaves) {
  var s = strength === undefined ? 0.35 : strength;
  var warpOpts = octaves === 3 ? WARP_OPTS_3 : WARP_OPTS_4;
  var wx = fbm2D(x + 5.2, y + 1.3, deriveSeed(seed, 'warpX'), warpOpts);
  var wy = fbm2D(x + 8.3, y + 2.8, deriveSeed(seed, 'warpY'), warpOpts);
  return {
    x: x + (wx - 0.5) * 2 * s,
    y: y + (wy - 0.5) * 2 * s,
    warpX: wx,
    warpY: wy
  };
}
function warpedFbm2D(x, y, seed, options) {
  var opts = options || {};
  var warped = domainWarp2D(x, y, seed, opts.warp === undefined ? 0.3 : opts.warp, 3);
  return fbm2D(warped.x, warped.y, seed, opts);
}
function worley2D(x, y, seed) {
  var ix = Math.floor(x);
  var iy = Math.floor(y);
  var nearest = Infinity;
  var second = Infinity;
  var nearestCell = null;
  var seedX = hashSeed(deriveSeed(seed, 'worleyX')) >>> 0;
  var seedY = hashSeed(deriveSeed(seed, 'worleyY')) >>> 0;
  for (var dy = -1; dy <= 1; dy++) {
    for (var dx = -1; dx <= 1; dx++) {
      var cx = ix + dx;
      var cy = iy + dy;
      var px = cx + latticeHashInt(cx, cy, seedX);
      var py = cy + latticeHashInt(cx, cy, seedY);
      var dist = Math.sqrt((px - x) * (px - x) + (py - y) * (py - y));
      if (dist < nearest) {
        second = nearest;
        nearest = dist;
        nearestCell = { x: cx, y: cy, px: px, py: py };
      } else if (dist < second) {
        second = dist;
      }
    }
  }
  return {
    f1: nearest,
    f2: second,
    edge: second - nearest,
    cell: nearestCell,
    value: clamp01(1 - nearest)
  };
}
function makeNoiseField(w, h, seed, options) {
  var opts = options || {};
  var scale = toNumber(opts.scale, 0.08);
  var field = new Array(w * h);
  for (var r = 0; r < h; r++) {
    for (var q = 0; q < w; q++) {
      var x = q * scale;
      var y = r * scale;
      var value;
      if (opts.kind === 'ridged') value = ridgedNoise2D(x, y, seed, opts);
      else if (opts.kind === 'gradient') value = gradientNoise2D(x, y, seed);
      else if (opts.kind === 'warped') value = warpedFbm2D(x, y, seed, opts);
      else value = fbm2D(x, y, seed, opts);
      field[r * w + q] = value;
    }
  }
  return field;
}
function blurField(field, w, h, passes) {
  var current = field.slice();
  var count = clamp(toInt(passes, 1), 0, 12);
  for (var pass = 0; pass < count; pass++) {
    var next = current.slice();
    for (var r = 0; r < h; r++) {
      for (var q = 0; q < w; q++) {
        var total = current[r * w + q] * 2;
        var weight = 2;
        var dirs = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, -1], [-1, 1]];
        for (var i = 0; i < dirs.length; i++) {
          var nq = q + dirs[i][0];
          var nr = r + dirs[i][1];
          if (nq >= 0 && nq < w && nr >= 0 && nr < h) {
            total += current[nr * w + nq];
            weight += 1;
          }
        }
        next[r * w + q] = total / weight;
      }
    }
    current = next;
  }
  return current;
}
function fieldGradient(field, w, h, q, r) {
  function at(qq, rr) {
    var cq = clamp(qq, 0, w - 1);
    var cr = clamp(rr, 0, h - 1);
    return field[cr * w + cq];
  }
  var gx = (at(q + 1, r) - at(q - 1, r)) / 2;
  var gy = (at(q, r + 1) - at(q, r - 1)) / 2;
  return {
    x: gx,
    y: gy,
    magnitude: Math.sqrt(gx * gx + gy * gy),
    angle: Math.atan2(gy, gx)
  };
}
function latitudeAt(r, h) {
  if (h <= 1) return 0;
  return (r / (h - 1)) * 2 - 1;
}
function temperatureField(w, h, seed, options) {
  var opts = options || {};
  var offset = toNumber(opts.temperatureOffset, 0);
  var field = new Array(w * h);
  var tempSeed = deriveSeed(seed, 'temp');
  var tempOpts = { octaves: 3 };
  for (var r = 0; r < h; r++) {
    var lat = Math.abs(latitudeAt(r, h));
    var base = 1 - Math.pow(lat, 1.35);
    for (var q = 0; q < w; q++) {
      var noise = fbm2D(q * 0.045, r * 0.045, tempSeed, tempOpts);
      var seasonal = Math.sin((q / Math.max(1, w)) * Math.PI * 2) * 0.018;
      field[r * w + q] = clamp01(base * 0.86 + noise * 0.22 - 0.04 + offset + seasonal);
    }
  }
  return field;
}
function moistureField(w, h, seed, options) {
  var opts = options || {};
  var offset = toNumber(opts.rainfallOffset, 0);
  var field = new Array(w * h);
  var moistSeed = deriveSeed(seed, 'moist');
  var moistOpts = { octaves: 5, warp: 0.22 };
  for (var r = 0; r < h; r++) {
    var lat = Math.abs(latitudeAt(r, h));
    var equatorWet = Math.exp(-Math.pow(lat / 0.28, 2)) * 0.34;
    var subtropicDry = Math.exp(-Math.pow((lat - 0.48) / 0.18, 2)) * 0.30;
    var temperateWet = Math.exp(-Math.pow((lat - 0.72) / 0.16, 2)) * 0.16;
    for (var q = 0; q < w; q++) {
      var noise = warpedFbm2D(q * 0.055, r * 0.055, moistSeed, moistOpts);
      var value = 0.30 + noise * 0.48 + equatorWet - subtropicDry + temperateWet + offset;
      field[r * w + q] = clamp01(value);
    }
  }
  return field;
}
function windField(w, h, seed) {
  var field = new Array(w * h);
  var windSeedX = deriveSeed(seed, 'wind');
  var windSeedY = deriveSeed(seed, 'windY');
  var windOpts = { octaves: 2 };
  for (var r = 0; r < h; r++) {
    var lat = latitudeAt(r, h);
    var prevailing = lat < -0.55 ? 0.7 : (lat < -0.15 ? -0.8 : (lat < 0.2 ? 0.55 : (lat < 0.55 ? -0.8 : 0.7)));
    for (var q = 0; q < w; q++) {
      var noise = fbm2D(q * 0.06, r * 0.06, windSeedX, windOpts);
      field[r * w + q] = {
        x: prevailing + (noise - 0.5) * 0.5,
        y: (fbm2D(q * 0.06, r * 0.06, windSeedY, windOpts) - 0.5) * 0.6,
        strength: 0.35 + noise * 0.65
      };
    }
  }
  return field;
}
function applyRainShadow(moisture, elevation, w, h, wind) {
  var out = moisture.slice();
  for (var r = 0; r < h; r++) {
    for (var q = 0; q < w; q++) {
      var idx = r * w + q;
      var flow = wind && wind[idx] ? wind[idx] : { x: 1, y: 0 };
      var upQ = q - sign(flow.x || 1);
      var upR = r - sign(flow.y || 0);
      if (upQ < 0 || upQ >= w || upR < 0 || upR >= h) continue;
      var barrier = elevation[upR * w + upQ];
      if (barrier > 0.72) out[idx] = clamp01(out[idx] - (barrier - 0.72) * 0.55);
      if (barrier > 0.60 && elevation[idx] > 0.55) {
        out[idx] = clamp01(out[idx] + 0.05);
      }
    }
  }
  return out;
}
function distanceToWaterField(w, h, isWaterAt) {
  var dist = new Array(w * h);
  var queue = [];
  var i;
  for (i = 0; i < w * h; i++) {
    dist[i] = Infinity;
    var q = i % w;
    var r = Math.floor(i / w);
    if (isWaterAt(q, r, i)) {
      dist[i] = 0;
      queue.push(i);
    }
  }
  var head = 0;
  while (head < queue.length) {
    var current = queue[head++];
    var cq = current % w;
    var cr = Math.floor(current / w);
    for (var d = 0; d < 6; d++) {
      var nq = cq + DIRECTIONS[d].q;
      var nr = cr + DIRECTIONS[d].r;
      if (nq < 0 || nq >= w || nr < 0 || nr >= h) continue;
      var ni = nr * w + nq;
      if (dist[ni] > dist[current] + 1) {
        dist[ni] = dist[current] + 1;
        queue.push(ni);
      }
    }
  }
  return dist;
}
function boostMoistureNearWater(moisture, waterDist) {
  var out = new Array(moisture.length);
  for (var i = 0; i < moisture.length; i++) {
    var d = waterDist[i];
    var boost = d === 0 ? 0.18 : (d === 1 ? 0.13 : (d === 2 ? 0.07 : (d === 3 ? 0.03 : 0)));
    out[i] = clamp01(moisture[i] + boost);
  }
  return out;
}


/* ---------- 六角座標數學（axial q,r） ---------- */

function hex(q, r) {
  return { q: q, r: r };
}
function hexKey(q, r) {
  if (q && typeof q === 'object') return q.q + ',' + q.r;
  return q + ',' + r;
}
function parseHexKey(key) {
  var parts = String(key).split(',');
  return { q: toInt(parts[0], 0), r: toInt(parts[1], 0) };
}
function hexEquals(a, b) {
  return !!a && !!b && a.q === b.q && a.r === b.r;
}
function hexAdd(a, b) {
  return { q: a.q + b.q, r: a.r + b.r };
}
function hexSubtract(a, b) {
  return { q: a.q - b.q, r: a.r - b.r };
}
function hexScale(a, k) {
  return { q: a.q * k, r: a.r * k };
}
function hexNegate(a) {
  return { q: -a.q, r: -a.r };
}
function axialToCube(a) {
  return { x: a.q, y: -a.q - a.r, z: a.r };
}
function cubeToAxial(c) {
  return { q: c.x, r: c.z };
}
function cubeRound(c) {
  var rx = Math.round(c.x);
  var ry = Math.round(c.y);
  var rz = Math.round(c.z);
  var dx = Math.abs(rx - c.x);
  var dy = Math.abs(ry - c.y);
  var dz = Math.abs(rz - c.z);
  if (dx > dy && dx > dz) rx = -ry - rz;
  else if (dy > dz) ry = -rx - rz;
  else rz = -rx - ry;
  return { x: rx, y: ry, z: rz };
}
function axialRound(a) {
  return cubeToAxial(cubeRound(axialToCube(a)));
}
function hexNeighbor(a, direction) {
  var d = DIRECTIONS[((direction % 6) + 6) % 6];
  return { q: a.q + d.q, r: a.r + d.r };
}
function hexNeighbors(a) {
  var out = [];
  for (var i = 0; i < 6; i++) out.push(hexNeighbor(a, i));
  return out;
}
function hexDirectionBetween(a, b) {
  var dq = b.q - a.q;
  var dr = b.r - a.r;
  for (var i = 0; i < 6; i++) {
    if (DIRECTIONS[i].q === dq && DIRECTIONS[i].r === dr) return i;
  }
  return -1;
}
function hexDirectionName(direction) {
  var d = DIRECTIONS[((direction % 6) + 6) % 6];
  return d ? d.name : '未知方向';
}
function hexDirectionShort(direction) {
  var d = DIRECTIONS[((direction % 6) + 6) % 6];
  return d ? d.short : '?';
}
function oppositeDirection(direction) {
  return OPPOSITE_DIR[((direction % 6) + 6) % 6];
}
function directionFromAngle(angleDegrees) {
  var normalized = ((angleDegrees % 360) + 360) % 360;
  var best = 0;
  var bestDiff = Infinity;
  for (var i = 0; i < 6; i++) {
    var a = ((DIRECTIONS[i].angle % 360) + 360) % 360;
    var diff = Math.abs(normalized - a);
    diff = Math.min(diff, 360 - diff);
    if (diff < bestDiff) {
      bestDiff = diff;
      best = i;
    }
  }
  return best;
}
function hexDistance(a, b) {
  var dq = a.q - b.q;
  var dr = a.r - b.r;
  var ds = (-a.q - a.r) - (-b.q - b.r);
  return Math.max(Math.abs(dq), Math.abs(dr), Math.abs(ds));
}
function hexManhattanApprox(a, b) {
  return Math.abs(a.q - b.q) + Math.abs(a.r - b.r);
}
function hexRing(center, radius) {
  if (radius <= 0) return [{ q: center.q, r: center.r }];
  var results = [];
  var current = hexAdd(center, hexScale(DIRECTIONS[4], radius));
  for (var side = 0; side < 6; side++) {
    for (var step = 0; step < radius; step++) {
      results.push({ q: current.q, r: current.r });
      current = hexNeighbor(current, side);
    }
  }
  return results;
}
function hexRange(center, radius) {
  var results = [];
  var n = Math.max(0, Math.floor(radius));
  for (var dq = -n; dq <= n; dq++) {
    var lo = Math.max(-n, -dq - n);
    var hi = Math.min(n, -dq + n);
    for (var dr = lo; dr <= hi; dr++) {
      results.push({ q: center.q + dq, r: center.r + dr });
    }
  }
  return results;
}
function hexSpiral(center, radius) {
  var results = [{ q: center.q, r: center.r }];
  for (var ring = 1; ring <= radius; ring++) {
    var ringTiles = hexRing(center, ring);
    for (var i = 0; i < ringTiles.length; i++) results.push(ringTiles[i]);
  }
  return results;
}
function hexRangeCount(radius) {
  var n = Math.max(0, Math.floor(radius));
  return 1 + 3 * n * (n + 1);
}
function hexRingCount(radius) {
  return radius <= 0 ? 1 : 6 * radius;
}
function cubeLerp(a, b, t) {
  return {
    x: lerp(a.x, b.x, t),
    y: lerp(a.y, b.y, t),
    z: lerp(a.z, b.z, t)
  };
}
function hexLerp(a, b, t) {
  return cubeToAxial(cubeLerp(axialToCube(a), axialToCube(b), t));
}
function hexLine(a, b) {
  var dist = hexDistance(a, b);
  if (dist === 0) return [{ q: a.q, r: a.r }];
  var results = [];
  var aCube = axialToCube(a);
  var bCube = axialToCube(b);
  var nudge = { x: 1e-6, y: 2e-6, z: -3e-6 };
  var aN = { x: aCube.x + nudge.x, y: aCube.y + nudge.y, z: aCube.z + nudge.z };
  var bN = { x: bCube.x + nudge.x, y: bCube.y + nudge.y, z: bCube.z + nudge.z };
  for (var i = 0; i <= dist; i++) {
    var cube = cubeRound(cubeLerp(aN, bN, i / dist));
    results.push(cubeToAxial(cube));
  }
  return results;
}
function hexLineInterior(a, b) {
  var line = hexLine(a, b);
  if (line.length <= 2) return [];
  return line.slice(1, line.length - 1);
}
function hexRotateRight(a, center) {
  var origin = center || { q: 0, r: 0 };
  var rel = hexSubtract(a, origin);
  var cube = axialToCube(rel);
  var rotated = { x: -cube.z, y: -cube.x, z: -cube.y };
  return hexAdd(origin, cubeToAxial(rotated));
}
function hexRotateLeft(a, center) {
  var origin = center || { q: 0, r: 0 };
  var rel = hexSubtract(a, origin);
  var cube = axialToCube(rel);
  var rotated = { x: -cube.y, y: -cube.z, z: -cube.x };
  return hexAdd(origin, cubeToAxial(rotated));
}
function hexRotate(a, steps, center) {
  var result = { q: a.q, r: a.r };
  var n = ((steps % 6) + 6) % 6;
  for (var i = 0; i < n; i++) result = hexRotateRight(result, center);
  return result;
}
function hexReflectQ(a, center) {
  var origin = center || { q: 0, r: 0 };
  var rel = hexSubtract(a, origin);
  var cube = axialToCube(rel);
  return hexAdd(origin, cubeToAxial({ x: cube.x, y: cube.z, z: cube.y }));
}
function hexReflectR(a, center) {
  var origin = center || { q: 0, r: 0 };
  var rel = hexSubtract(a, origin);
  var cube = axialToCube(rel);
  return hexAdd(origin, cubeToAxial({ x: cube.z, y: cube.y, z: cube.x }));
}
function hexReflectS(a, center) {
  var origin = center || { q: 0, r: 0 };
  var rel = hexSubtract(a, origin);
  var cube = axialToCube(rel);
  return hexAdd(origin, cubeToAxial({ x: cube.y, y: cube.x, z: cube.z }));
}
function hexDiagonalNeighbor(a, diagonal) {
  var diagonals = [
    { q: 2, r: -1 }, { q: 1, r: -2 }, { q: -1, r: -1 },
    { q: -2, r: 1 }, { q: -1, r: 2 }, { q: 1, r: 1 }
  ];
  var d = diagonals[((diagonal % 6) + 6) % 6];
  return { q: a.q + d.q, r: a.r + d.r };
}
function hexDiagonals(a) {
  var out = [];
  for (var i = 0; i < 6; i++) out.push(hexDiagonalNeighbor(a, i));
  return out;
}
function axialToOffsetOddR(a) {
  var col = a.q + (a.r - (a.r & 1)) / 2;
  return { col: col, row: a.r };
}
function offsetOddRToAxial(offset) {
  var q = offset.col - (offset.row - (offset.row & 1)) / 2;
  return { q: q, r: offset.row };
}
function axialToOffsetEvenR(a) {
  var col = a.q + (a.r + (a.r & 1)) / 2;
  return { col: col, row: a.r };
}
function offsetEvenRToAxial(offset) {
  var q = offset.col - (offset.row + (offset.row & 1)) / 2;
  return { q: q, r: offset.row };
}
function axialToOffsetOddQ(a) {
  var row = a.r + (a.q - (a.q & 1)) / 2;
  return { col: a.q, row: row };
}
function offsetOddQToAxial(offset) {
  var r = offset.row - (offset.col - (offset.col & 1)) / 2;
  return { q: offset.col, r: r };
}
function axialToOffsetEvenQ(a) {
  var row = a.r + (a.q + (a.q & 1)) / 2;
  return { col: a.q, row: row };
}
function offsetEvenQToAxial(offset) {
  var r = offset.row - (offset.col + (offset.col & 1)) / 2;
  return { q: offset.col, r: r };
}
function axialToOffset(a, layout) {
  if (layout === 'even-r') return axialToOffsetEvenR(a);
  if (layout === 'odd-q') return axialToOffsetOddQ(a);
  if (layout === 'even-q') return axialToOffsetEvenQ(a);
  return axialToOffsetOddR(a);
}
function offsetToAxial(offset, layout) {
  if (layout === 'even-r') return offsetEvenRToAxial(offset);
  if (layout === 'odd-q') return offsetOddQToAxial(offset);
  if (layout === 'even-q') return offsetEvenQToAxial(offset);
  return offsetOddRToAxial(offset);
}
function doubledToAxial(doubled) {
  return { q: (doubled.col - doubled.row) / 2, r: doubled.row };
}
function axialToDoubled(a) {
  return { col: 2 * a.q + a.r, row: a.r };
}
function hexToPixel(a, size, layout) {
  var s = toNumber(size, 32);
  if (layout === 'flat') {
    return {
      x: s * 1.5 * a.q,
      y: s * SQRT3 * (a.r + a.q / 2)
    };
  }
  return {
    x: s * SQRT3 * (a.q + a.r / 2),
    y: s * 1.5 * a.r
  };
}
function pixelToHexFractional(x, y, size, layout) {
  var s = toNumber(size, 32) || 32;
  if (layout === 'flat') {
    var fq = (2 / 3 * x) / s;
    var fr = (-1 / 3 * x + SQRT3 / 3 * y) / s;
    return { q: fq, r: fr };
  }
  var q = (SQRT3 / 3 * x - 1 / 3 * y) / s;
  var r = (2 / 3 * y) / s;
  return { q: q, r: r };
}
function pixelToHex(x, y, size, layout) {
  return axialRound(pixelToHexFractional(x, y, size, layout));
}
function hexCorner(centerPixel, size, corner, layout) {
  var angleDeg = layout === 'flat' ? 60 * corner : 60 * corner - 30;
  var angle = Math.PI / 180 * angleDeg;
  return {
    x: centerPixel.x + size * Math.cos(angle),
    y: centerPixel.y + size * Math.sin(angle)
  };
}
function hexCorners(a, size, layout, origin) {
  var center = hexToPixel(a, size, layout);
  if (origin) {
    center = { x: center.x + (origin.x || 0), y: center.y + (origin.y || 0) };
  }
  var corners = [];
  for (var i = 0; i < 6; i++) corners.push(hexCorner(center, size, i, layout));
  return corners;
}
function hexEdgeMidpoint(a, size, direction, layout) {
  var center = hexToPixel(a, size, layout);
  var neighbor = hexNeighbor(a, direction);
  var other = hexToPixel(neighbor, size, layout);
  return { x: (center.x + other.x) / 2, y: (center.y + other.y) / 2 };
}
function hexWidth(size, layout) {
  return layout === 'flat' ? size * 2 : SQRT3 * size;
}
function hexHeight(size, layout) {
  return layout === 'flat' ? SQRT3 * size : size * 2;
}
function hexHorizontalSpacing(size, layout) {
  return layout === 'flat' ? size * 1.5 : SQRT3 * size;
}
function hexVerticalSpacing(size, layout) {
  return layout === 'flat' ? SQRT3 * size : size * 1.5;
}
function mapPixelBounds(w, h, size, layout) {
  var minX = Infinity;
  var minY = Infinity;
  var maxX = -Infinity;
  var maxY = -Infinity;
  var samples = [
    { q: 0, r: 0 }, { q: w - 1, r: 0 },
    { q: 0, r: h - 1 }, { q: w - 1, r: h - 1 }
  ];
  for (var i = 0; i < samples.length; i++) {
    var corners = hexCorners(samples[i], size, layout);
    for (var j = 0; j < corners.length; j++) {
      minX = Math.min(minX, corners[j].x);
      minY = Math.min(minY, corners[j].y);
      maxX = Math.max(maxX, corners[j].x);
      maxY = Math.max(maxY, corners[j].y);
    }
  }
  return {
    minX: minX, minY: minY, maxX: maxX, maxY: maxY,
    width: maxX - minX, height: maxY - minY
  };
}
function fitHexSize(w, h, pixelWidth, pixelHeight, layout) {
  var boundsAtOne = mapPixelBounds(w, h, 1, layout);
  var sx = pixelWidth / Math.max(1, boundsAtOne.width);
  var sy = pixelHeight / Math.max(1, boundsAtOne.height);
  return Math.min(sx, sy);
}
function hexPolygonPoints(a, size, layout, origin) {
  var corners = hexCorners(a, size, layout, origin);
  var parts = [];
  for (var i = 0; i < corners.length; i++) {
    parts.push(roundTo(corners[i].x, 2) + ',' + roundTo(corners[i].y, 2));
  }
  return parts.join(' ');
}
function pointInHex(x, y, a, size, layout) {
  var found = pixelToHex(x, y, size, layout);
  return found.q === a.q && found.r === a.r;
}
function hexIntersectionRange(a, radiusA, b, radiusB) {
  var results = [];
  var candidates = hexRange(a, radiusA);
  for (var i = 0; i < candidates.length; i++) {
    if (hexDistance(candidates[i], b) <= radiusB) results.push(candidates[i]);
  }
  return results;
}
function hexesWithinBoth(centers, radius) {
  if (!centers.length) return [];
  var results = hexRange(centers[0], radius);
  for (var i = 1; i < centers.length; i++) {
    var center = centers[i];
    results = results.filter(function (h) {
      return hexDistance(h, center) <= radius;
    });
  }
  return results;
}
function nearestHex(target, candidates) {
  var best = null;
  var bestDist = Infinity;
  for (var i = 0; i < candidates.length; i++) {
    var d = hexDistance(target, candidates[i]);
    if (d < bestDist) {
      bestDist = d;
      best = candidates[i];
    }
  }
  return best ? { hex: best, distance: bestDist } : null;
}
function sortHexesByDistance(center, hexes) {
  return hexes.slice().sort(function (a, b) {
    var da = hexDistance(center, a);
    var db = hexDistance(center, b);
    if (da !== db) return da - db;
    if (a.r !== b.r) return a.r - b.r;
    return a.q - b.q;
  });
}
function hexCentroid(hexes) {
  if (!hexes.length) return { q: 0, r: 0 };
  var sq = 0;
  var sr = 0;
  for (var i = 0; i < hexes.length; i++) {
    sq += hexes[i].q;
    sr += hexes[i].r;
  }
  return axialRound({ q: sq / hexes.length, r: sr / hexes.length });
}
function hexBoundingBox(hexes) {
  if (!hexes.length) return null;
  var minQ = Infinity;
  var maxQ = -Infinity;
  var minR = Infinity;
  var maxR = -Infinity;
  for (var i = 0; i < hexes.length; i++) {
    minQ = Math.min(minQ, hexes[i].q);
    maxQ = Math.max(maxQ, hexes[i].q);
    minR = Math.min(minR, hexes[i].r);
    maxR = Math.max(maxR, hexes[i].r);
  }
  return {
    minQ: minQ, maxQ: maxQ, minR: minR, maxR: maxR,
    width: maxQ - minQ + 1, height: maxR - minR + 1
  };
}
function hexAngleBetween(a, b, size) {
  var pa = hexToPixel(a, size || 1);
  var pb = hexToPixel(b, size || 1);
  return Math.atan2(pb.y - pa.y, pb.x - pa.x) * 180 / Math.PI;
}
function hexCompassDirection(a, b) {
  if (hexEquals(a, b)) return '原地';
  return hexDirectionName(directionFromAngle(hexAngleBetween(a, b)));
}
function describeHexOffset(a, b) {
  var dist = hexDistance(a, b);
  if (dist === 0) return '同一格';
  return '向' + hexCompassDirection(a, b) + ' ' + dist + ' 格';
}
function wrapHexQ(a, w) {
  var q = ((a.q % w) + w) % w;
  return { q: q, r: a.r };
}
function wrappedHexDistance(a, b, w) {
  var direct = hexDistance(a, b);
  var shiftedRight = hexDistance(a, { q: b.q + w, r: b.r });
  var shiftedLeft = hexDistance(a, { q: b.q - w, r: b.r });
  return Math.min(direct, shiftedRight, shiftedLeft);
}
function hexIndex(q, r, w) {
  if (q && typeof q === 'object') return q.r * w + q.q;
  return r * w + q;
}
function indexToHex(index, w) {
  return { q: index % w, r: Math.floor(index / w) };
}
function inBoundsQR(q, r, w, h) {
  return q >= 0 && q < w && r >= 0 && r < h;
}


/* ---------- 地形、資源與奇觀的備援資料 ----------
   civ-data.js 若已載入，呼叫時優先使用 civ.TERRAINS / civ.RESOURCES；
   下列資料保證本檔單獨載入時仍可完整運作。 */

var FALLBACK_TERRAINS = {
  ocean: { name: '海洋', yields: { food: 1, gold: 1 }, movement: 1, defense: 0, appeal: 1, water: true },
  coast: { name: '海岸', yields: { food: 1, gold: 1 }, movement: 1, defense: 0, appeal: 2, water: true },
  grassland: { name: '草原', yields: { food: 2 }, movement: 1, defense: 0, appeal: 1 },
  plains: { name: '平原', yields: { food: 1, production: 1 }, movement: 1, defense: 0, appeal: 0 },
  desert: { name: '沙漠', yields: {}, movement: 1, defense: -2, appeal: -1 },
  tundra: { name: '苔原', yields: { food: 1 }, movement: 1, defense: 0, appeal: -1 },
  snow: { name: '雪地', yields: {}, movement: 1, defense: -1, appeal: -2 },
  mountain: { name: '山脈', yields: {}, movement: Infinity, defense: 0, appeal: 2, impassable: true }
};
var FALLBACK_FEATURES = {
  forest: { name: '森林', yields: { production: 1 }, movement: 2, defense: 3, appeal: 1 },
  rainforest: { name: '雨林', yields: { food: 1 }, movement: 2, defense: 3, appeal: -1 },
  marsh: { name: '沼澤', yields: { food: 1 }, movement: 2, defense: -2, appeal: -1 },
  oasis: { name: '綠洲', yields: { food: 3, gold: 1 }, movement: 1, defense: 0, appeal: 2 },
  floodplains: { name: '氾濫平原', yields: { food: 3 }, movement: 1, defense: -2, appeal: -1 },
  reef: { name: '礁石', yields: { food: 1, production: 1 }, movement: 2, defense: 3, appeal: 2 },
  ice: { name: '冰層', yields: {}, movement: Infinity, defense: 0, appeal: 0, impassable: true },
  volcano: { name: '火山', yields: {}, movement: Infinity, defense: 0, appeal: 2, impassable: true },
  geothermal: { name: '地熱裂縫', yields: { science: 1 }, movement: 1, defense: 0, appeal: 1 }
};
function resourceDef(id, name, kind, terrains, features, yields, weight) {
  return {
    id: id, name: name, kind: kind, terrains: terrains,
    features: features || [], yields: yields, weight: weight || 1
  };
}
var FALLBACK_RESOURCES = [
  resourceDef('wheat', '小麥', 'bonus', ['grassland', 'plains'], ['floodplains'], { food: 1 }, 10),
  resourceDef('rice', '稻米', 'bonus', ['grassland', 'plains'], ['marsh', 'floodplains'], { food: 1 }, 8),
  resourceDef('maize', '玉米', 'bonus', ['grassland', 'plains'], [], { food: 1, gold: 1 }, 7),
  resourceDef('cattle', '牛群', 'bonus', ['grassland', 'plains'], [], { food: 1 }, 9),
  resourceDef('sheep', '羊群', 'bonus', ['grassland', 'plains', 'tundra'], [], { food: 1 }, 8),
  resourceDef('deer', '鹿群', 'bonus', ['tundra', 'grassland', 'plains'], ['forest'], { production: 1 }, 7),
  resourceDef('fish', '魚群', 'bonus', ['coast'], ['reef'], { food: 1 }, 10),
  resourceDef('crab', '螃蟹', 'bonus', ['coast'], [], { food: 1, gold: 1 }, 6),
  resourceDef('banana', '香蕉', 'bonus', ['grassland', 'plains'], ['rainforest'], { food: 1 }, 6),
  resourceDef('copper', '銅礦', 'bonus', ['grassland', 'plains', 'desert', 'tundra'], [], { gold: 1 }, 7),
  resourceDef('stone', '石材', 'bonus', ['grassland', 'plains'], [], { production: 1 }, 8),
  resourceDef('horses', '馬匹', 'strategic', ['grassland', 'plains'], [], { production: 1, food: 1 }, 6),
  resourceDef('iron', '鐵礦', 'strategic', ['grassland', 'plains', 'desert', 'tundra', 'snow'], [], { production: 1, science: 1 }, 6),
  resourceDef('niter', '硝石', 'strategic', ['grassland', 'plains', 'desert', 'tundra'], [], { production: 1, food: 1 }, 5),
  resourceDef('coal', '煤礦', 'strategic', ['grassland', 'plains'], ['forest', 'rainforest'], { production: 2 }, 5),
  resourceDef('oil', '石油', 'strategic', ['desert', 'tundra', 'snow', 'coast'], ['marsh'], { production: 2 }, 5),
  resourceDef('aluminum', '鋁土礦', 'strategic', ['grassland', 'plains', 'desert'], ['rainforest'], { production: 1, science: 1 }, 4),
  resourceDef('uranium', '鈾礦', 'strategic', ['grassland', 'plains', 'desert', 'tundra', 'snow'], ['rainforest', 'marsh'], { production: 2 }, 3),
  resourceDef('silk', '絲綢', 'luxury', ['grassland', 'plains'], ['forest'], { culture: 1, gold: 1 }, 5),
  resourceDef('spices', '香料', 'luxury', ['grassland', 'plains'], ['rainforest'], { food: 1, gold: 2 }, 5),
  resourceDef('sugar', '蔗糖', 'luxury', ['grassland', 'plains'], ['marsh', 'floodplains'], { food: 1, gold: 1 }, 5),
  resourceDef('cotton', '棉花', 'luxury', ['grassland', 'plains'], [], { gold: 2 }, 5),
  resourceDef('tea', '茶葉', 'luxury', ['grassland', 'plains'], ['forest'], { science: 1, gold: 1 }, 5),
  resourceDef('coffee', '咖啡', 'luxury', ['grassland', 'plains'], ['rainforest'], { culture: 1, gold: 1 }, 5),
  resourceDef('wine', '葡萄', 'luxury', ['grassland', 'plains'], [], { food: 1, gold: 1 }, 5),
  resourceDef('incense', '乳香', 'luxury', ['desert', 'plains'], [], { faith: 1, gold: 1 }, 4),
  resourceDef('ivory', '象牙', 'luxury', ['grassland', 'plains', 'desert'], [], { production: 1, gold: 1 }, 4),
  resourceDef('furs', '毛皮', 'luxury', ['tundra', 'snow', 'plains'], ['forest'], { food: 1, gold: 1 }, 4),
  resourceDef('diamonds', '鑽石', 'luxury', ['grassland', 'plains', 'desert', 'tundra'], ['rainforest'], { gold: 3 }, 3),
  resourceDef('jade', '玉石', 'luxury', ['grassland', 'plains', 'tundra'], ['rainforest', 'forest'], { culture: 1, gold: 1 }, 4),
  resourceDef('pearls', '珍珠', 'luxury', ['coast'], ['reef'], { faith: 1, gold: 1 }, 4),
  resourceDef('whales', '鯨群', 'luxury', ['coast', 'ocean'], [], { food: 1, production: 1, gold: 1 }, 4),
  resourceDef('turtles', '海龜', 'luxury', ['coast'], ['reef'], { science: 1, gold: 1 }, 4),
  resourceDef('amber', '琥珀', 'luxury', ['coast', 'tundra'], ['forest'], { culture: 1, gold: 1 }, 3),
  resourceDef('salt', '鹽', 'luxury', ['desert', 'plains', 'coast'], [], { food: 1, gold: 1 }, 4),
  resourceDef('gypsum', '石膏', 'luxury', ['desert', 'plains', 'tundra'], [], { production: 1, gold: 1 }, 4),
  resourceDef('marble', '大理石', 'luxury', ['grassland', 'plains'], [], { culture: 1, gold: 1 }, 4),
  resourceDef('truffles', '松露', 'luxury', ['grassland', 'plains'], ['forest', 'marsh'], { food: 1, gold: 2 }, 3),
  resourceDef('honey', '蜂蜜', 'luxury', ['grassland', 'plains'], ['forest'], { food: 1, gold: 1 }, 4),
  resourceDef('tobacco', '菸草', 'luxury', ['grassland', 'plains'], ['forest', 'rainforest'], { faith: 1, gold: 1 }, 3)
];
var FALLBACK_WONDERS = [
  { id: 'greatBarrierReef', name: '大堡礁', terrains: ['coast'], features: ['reef'], yields: { food: 2, science: 1, culture: 1 }, appeal: 4, size: 1 },
  { id: 'mountEverest', name: '聖母峰', terrains: ['mountain'], yields: { faith: 2, culture: 1 }, appeal: 4, size: 1 },
  { id: 'grandCanyon', name: '大峽谷', terrains: ['desert', 'plains'], yields: { culture: 2, gold: 1 }, appeal: 4, size: 1 },
  { id: 'saharaDunes', name: '撒哈拉沙丘', terrains: ['desert'], yields: { gold: 2, culture: 1 }, appeal: 3, size: 1 },
  { id: 'giantsCauseway', name: '巨人堤道', terrains: ['coast', 'grassland', 'plains'], yields: { culture: 2 }, appeal: 3, size: 1 },
  { id: 'cliffsOfDover', name: '多佛白崖', terrains: ['coast', 'grassland'], yields: { culture: 2, gold: 1 }, appeal: 3, size: 1 },
  { id: 'yellowstone', name: '黃石地熱', terrains: ['grassland', 'plains', 'tundra'], features: ['geothermal'], yields: { science: 2, production: 1 }, appeal: 3, size: 1 },
  { id: 'galapagos', name: '加拉巴哥群島', terrains: ['coast', 'ocean'], yields: { science: 2, food: 1 }, appeal: 3, size: 1 },
  { id: 'deadSea', name: '死海', terrains: ['desert', 'coast'], yields: { culture: 2, faith: 1 }, appeal: 3, size: 1 },
  { id: 'mountKilimanjaro', name: '吉力馬札羅山', terrains: ['mountain', 'grassland'], yields: { food: 2, culture: 1 }, appeal: 4, size: 1 },
  { id: 'auroraFjord', name: '極光峽灣', terrains: ['tundra', 'snow', 'coast'], yields: { culture: 2, science: 1 }, appeal: 4, size: 1 },
  { id: 'rainbowFalls', name: '彩虹瀑布', terrains: ['grassland', 'plains'], features: ['forest', 'rainforest'], yields: { culture: 2, food: 1 }, appeal: 4, size: 1 },
  { id: 'crystalCaverns', name: '水晶洞窟', terrains: ['desert', 'plains', 'mountain'], yields: { science: 2, gold: 1 }, appeal: 3, size: 1 },
  { id: 'emberVolcano', name: '餘燼火山', terrains: ['mountain', 'grassland', 'plains'], features: ['volcano'], yields: { science: 1, production: 2, faith: 1 }, appeal: 3, size: 1 },
  { id: 'jadeTerraces', name: '翡翠梯田', terrains: ['grassland', 'plains'], yields: { food: 2, culture: 1 }, appeal: 3, size: 1 },
  { id: 'mirrorLake', name: '鏡湖', terrains: ['grassland', 'plains', 'tundra'], yields: { culture: 2, faith: 1 }, appeal: 4, size: 1 },
  { id: 'singingDunes', name: '鳴沙丘', terrains: ['desert'], yields: { culture: 2, gold: 1 }, appeal: 3, size: 1 },
  { id: 'ancientRedwoods', name: '遠古紅杉林', terrains: ['grassland', 'plains'], features: ['forest'], yields: { production: 1, culture: 2 }, appeal: 4, size: 1 },
  { id: 'bioluminescentBay', name: '螢光海灣', terrains: ['coast'], yields: { science: 1, culture: 2 }, appeal: 4, size: 1 },
  { id: 'skyPillars', name: '天柱石林', terrains: ['grassland', 'plains', 'desert'], yields: { culture: 2, faith: 1 }, appeal: 3, size: 1 },
  { id: 'frozenWaterfall', name: '冰瀑', terrains: ['tundra', 'snow', 'mountain'], yields: { culture: 2 }, appeal: 3, size: 1 },
  { id: 'coralAtoll', name: '珊瑚環礁', terrains: ['coast', 'ocean'], features: ['reef'], yields: { food: 2, gold: 1 }, appeal: 4, size: 1 },
  { id: 'saltFlats', name: '鹽原', terrains: ['desert', 'plains'], yields: { gold: 2, science: 1 }, appeal: 2, size: 1 },
  { id: 'thunderGorge', name: '雷鳴峽谷', terrains: ['plains', 'grassland', 'mountain'], yields: { production: 1, culture: 2 }, appeal: 3, size: 1 }
];
var IMPROVEMENT_YIELDS = {
  farm: { food: 1 }, mine: { production: 1 }, quarry: { production: 1 },
  plantation: { gold: 1 }, camp: { gold: 1 }, pasture: { production: 1 },
  fishingBoats: { food: 1 }, lumberMill: { production: 1 },
  oilWell: { production: 1 }, offshorePlatform: { production: 2 },
  seasideResort: { gold: 2 }, skiResort: { gold: 1, culture: 1 },
  geothermalPlant: { production: 2 }, windFarm: { production: 1 },
  solarFarm: { production: 1, gold: 1 }, fishery: { food: 1 },
  mekewap: { production: 1, gold: 1 }, alcazar: { culture: 2 },
  monastery: { faith: 2 }, fort: {}, airstrip: {}, missileSilo: {},
  canal: {}, dam: {}, aqueduct: {}, road: {}, railroad: {}
};
var DISTRICT_YIELDS = {
  cityCenter: { food: 1, production: 1 },
  campus: { science: 1 }, holySite: { faith: 1 },
  theaterSquare: { culture: 1 }, commercialHub: { gold: 1 },
  harbor: { food: 1, gold: 1 }, industrialZone: { production: 1 },
  encampment: { production: 1 }, entertainmentComplex: { culture: 1 },
  waterPark: { culture: 1, gold: 1 }, aerodrome: { production: 1 },
  spaceport: { science: 1 }, governmentPlaza: { culture: 1 },
  diplomaticQuarter: { gold: 1 }, preserve: { culture: 1, faith: 1 },
  neighborhood: {}, aqueduct: {}, dam: {}, canal: {}
};
var DISTRICT_NAMES = {
  cityCenter: '市中心', campus: '學院區', holySite: '聖地',
  theaterSquare: '劇院廣場', commercialHub: '商業中心', harbor: '港口',
  industrialZone: '工業區', encampment: '軍營', entertainmentComplex: '娛樂區',
  waterPark: '水上樂園', aerodrome: '機場', spaceport: '太空站',
  governmentPlaza: '政府廣場', diplomaticQuarter: '外交區',
  preserve: '自然保護區', neighborhood: '住宅區', aqueduct: '水渠',
  dam: '水壩', canal: '運河'
};

function normalizeDefTable(table, fallback) {
  if (!table) return fallback;
  if (Array.isArray(table)) {
    var out = {};
    for (var i = 0; i < table.length; i++) {
      if (table[i] && table[i].id) out[table[i].id] = table[i];
    }
    return Object.keys(out).length ? out : fallback;
  }
  return table;
}
function terrainTable() {
  return normalizeDefTable(civ.TERRAINS, FALLBACK_TERRAINS);
}
function featureTable() {
  var external = civ.FEATURES || civ.TERRAIN_FEATURES;
  return normalizeDefTable(external, FALLBACK_FEATURES);
}
function terrainDef(terrain) {
  var table = terrainTable();
  return table[terrain] || FALLBACK_TERRAINS[terrain] || FALLBACK_TERRAINS.grassland;
}
function featureDef(feature) {
  if (!feature) return null;
  var table = featureTable();
  return table[feature] || FALLBACK_FEATURES[feature] || null;
}
function normalizeResourceList() {
  var external = civ.RESOURCES;
  if (!external) return FALLBACK_RESOURCES;
  var list = [];
  var i;
  if (Array.isArray(external)) {
    for (i = 0; i < external.length; i++) list.push(external[i]);
  } else {
    for (var key in external) {
      if (!hasOwn(external, key)) continue;
      var item = shallowCopy(external[key]);
      if (!item.id) item.id = key;
      list.push(item);
    }
  }
  var normalized = [];
  for (i = 0; i < list.length; i++) {
    var res = list[i];
    if (!res || !res.id) continue;
    var fallback = null;
    for (var j = 0; j < FALLBACK_RESOURCES.length; j++) {
      if (FALLBACK_RESOURCES[j].id === res.id) fallback = FALLBACK_RESOURCES[j];
    }
    normalized.push({
      id: res.id,
      name: res.name || (fallback && fallback.name) || res.id,
      kind: res.kind || res.type || (fallback && fallback.kind) || 'bonus',
      terrains: res.terrains || res.terrain || (fallback && fallback.terrains) || [],
      features: res.features || res.feature || (fallback && fallback.features) || [],
      yields: res.yields || (fallback && fallback.yields) || {},
      weight: toNumber(res.weight, fallback ? fallback.weight : 1)
    });
  }
  return normalized.length ? normalized : FALLBACK_RESOURCES;
}
function resourceDefById(id) {
  if (!id) return null;
  var list = normalizeResourceList();
  for (var i = 0; i < list.length; i++) {
    if (list[i].id === id) return list[i];
  }
  return null;
}
function normalizeWonderList() {
  var external = civ.NATURAL_WONDERS || civ.WONDERS;
  if (!external) return FALLBACK_WONDERS;
  var list = [];
  if (Array.isArray(external)) list = external.slice();
  else {
    for (var key in external) {
      if (!hasOwn(external, key)) continue;
      var item = shallowCopy(external[key]);
      if (!item.id) item.id = key;
      list.push(item);
    }
  }
  var usable = [];
  for (var i = 0; i < list.length; i++) {
    var wonder = list[i];
    if (!wonder || !wonder.id) continue;
    var fallback = null;
    for (var j = 0; j < FALLBACK_WONDERS.length; j++) {
      if (FALLBACK_WONDERS[j].id === wonder.id) fallback = FALLBACK_WONDERS[j];
    }
    usable.push({
      id: wonder.id,
      name: wonder.name || (fallback && fallback.name) || wonder.id,
      terrains: wonder.terrains || (fallback && fallback.terrains) || [],
      features: wonder.features || (fallback && fallback.features) || [],
      yields: wonder.yields || (fallback && fallback.yields) || {},
      appeal: toNumber(wonder.appeal, fallback ? fallback.appeal : 3),
      size: toInt(wonder.size, 1)
    });
  }
  return usable.length ? usable : FALLBACK_WONDERS;
}
function wonderDefById(id) {
  if (!id) return null;
  var list = normalizeWonderList();
  for (var i = 0; i < list.length; i++) {
    if (list[i].id === id) return list[i];
  }
  return null;
}
function emptyYields() {
  return { food: 0, production: 0, gold: 0, science: 0, culture: 0, faith: 0 };
}
function addYields(target, source, multiplier) {
  if (!source) return target;
  var mult = multiplier === undefined ? 1 : multiplier;
  for (var i = 0; i < YIELD_KEYS.length; i++) {
    var key = YIELD_KEYS[i];
    if (isFiniteNumber(source[key])) target[key] += source[key] * mult;
  }
  return target;
}
function yieldTotal(yields) {
  var total = 0;
  for (var i = 0; i < YIELD_KEYS.length; i++) total += yields[YIELD_KEYS[i]] || 0;
  return total;
}
function yieldScore(yields, weights) {
  var w = weights || { food: 1.25, production: 1.2, gold: 0.75, science: 1.05, culture: 1.05, faith: 0.85 };
  var score = 0;
  for (var i = 0; i < YIELD_KEYS.length; i++) {
    var key = YIELD_KEYS[i];
    score += (yields[key] || 0) * (w[key] || 1);
  }
  return score;
}
function describeYields(yields) {
  var parts = [];
  for (var i = 0; i < YIELD_KEYS.length; i++) {
    var key = YIELD_KEYS[i];
    if (yields[key]) parts.push(YIELD_NAMES[key] + ' +' + yields[key]);
  }
  return parts.length ? parts.join('、') : '無產出';
}
function createTile(q, r, terrain) {
  return {
    q: q, r: r,
    terrain: terrain || 'ocean',
    feature: null,
    resource: null,
    river: false,
    riverEdges: [false, false, false, false, false, false],
    elevation: 0,
    hills: false,
    continent: -1,
    wonder: null,
    improvement: null,
    district: null,
    cityId: null,
    owner: null,
    road: 0,
    pillaged: false,
    appeal: 0,
    moisture: 0,
    temperature: 0,
    fertility: 0,
    coastal: false,
    freshWater: false
  };
}
function cloneTile(tile) {
  var copy = shallowCopy(tile);
  copy.riverEdges = copyArray(tile.riverEdges);
  return copy;
}
function isWaterTerrain(terrain) {
  return !!WATER_TERRAINS[terrain];
}
function isLandTerrain(terrain) {
  return !!LAND_TERRAINS[terrain];
}
function isWaterTile(tile) {
  return !!tile && isWaterTerrain(tile.terrain);
}
function isLandTile(tile) {
  return !!tile && isLandTerrain(tile.terrain);
}
function isMountainTile(tile) {
  return !!tile && (tile.terrain === 'mountain' || tile.feature === 'volcano');
}
function isCoastalTile(map, tile) {
  if (!tile) return false;
  if (tile.terrain === 'coast') return true;
  if (!isLandTile(tile)) return false;
  var neighbors = neighborsOf(map, tile.q, tile.r);
  for (var i = 0; i < neighbors.length; i++) {
    if (isWaterTile(neighbors[i])) return true;
  }
  return false;
}
function tileAt(map, q, r) {
  if (!map || !map.tiles) return null;
  var qq = q;
  var rr = r;
  if (q && typeof q === 'object') {
    qq = q.q;
    rr = q.r;
  }
  if (!inBounds(map, qq, rr)) return null;
  return map.tiles[rr * map.w + qq] || null;
}
function tileAtIndex(map, index) {
  if (!map || !map.tiles || index < 0 || index >= map.tiles.length) return null;
  return map.tiles[index];
}
function inBounds(map, q, r) {
  if (!map) return false;
  var qq = q;
  var rr = r;
  if (q && typeof q === 'object') {
    qq = q.q;
    rr = q.r;
  }
  return qq >= 0 && qq < map.w && rr >= 0 && rr < map.h;
}
function tileIndex(map, q, r) {
  var qq = q;
  var rr = r;
  if (q && typeof q === 'object') {
    qq = q.q;
    rr = q.r;
  }
  return rr * map.w + qq;
}
function neighborsOf(map, q, r) {
  var center = (q && typeof q === 'object') ? q : { q: q, r: r };
  var out = [];
  for (var i = 0; i < 6; i++) {
    var n = hexNeighbor(center, i);
    var tile = tileAt(map, n.q, n.r);
    if (tile) out.push(tile);
  }
  return out;
}
function neighborEntries(map, q, r) {
  var center = (q && typeof q === 'object') ? q : { q: q, r: r };
  var out = [];
  for (var i = 0; i < 6; i++) {
    var n = hexNeighbor(center, i);
    var tile = tileAt(map, n.q, n.r);
    if (tile) out.push({ tile: tile, direction: i, index: tileIndex(map, tile) });
  }
  return out;
}
function tilesInRange(map, center, radius) {
  var hexes = hexRange(center, radius);
  var out = [];
  for (var i = 0; i < hexes.length; i++) {
    var tile = tileAt(map, hexes[i].q, hexes[i].r);
    if (tile) out.push(tile);
  }
  return out;
}
function tilesInRing(map, center, radius) {
  var hexes = hexRing(center, radius);
  var out = [];
  for (var i = 0; i < hexes.length; i++) {
    var tile = tileAt(map, hexes[i].q, hexes[i].r);
    if (tile) out.push(tile);
  }
  return out;
}
function countAdjacent(map, tile, predicate) {
  var neighbors = neighborsOf(map, tile.q, tile.r);
  var count = 0;
  for (var i = 0; i < neighbors.length; i++) {
    if (predicate(neighbors[i])) count++;
  }
  return count;
}
function adjacentCounts(map, tile) {
  var neighbors = neighborsOf(map, tile.q, tile.r);
  var counts = {
    total: neighbors.length, water: 0, coast: 0, ocean: 0, land: 0,
    mountain: 0, hills: 0, forest: 0, rainforest: 0, marsh: 0,
    reef: 0, geothermal: 0, wonder: 0, resource: 0, river: 0,
    district: 0, improvement: 0, sameOwner: 0, foreignOwner: 0,
    desert: 0, tundra: 0, snow: 0, grassland: 0, plains: 0
  };
  for (var i = 0; i < neighbors.length; i++) {
    var n = neighbors[i];
    if (isWaterTile(n)) counts.water++;
    if (isLandTile(n)) counts.land++;
    if (hasOwn(counts, n.terrain)) counts[n.terrain]++;
    if (n.hills) counts.hills++;
    if (n.feature && hasOwn(counts, n.feature)) counts[n.feature]++;
    if (n.wonder) counts.wonder++;
    if (n.resource) counts.resource++;
    if (n.river) counts.river++;
    if (n.district) counts.district++;
    if (n.improvement) counts.improvement++;
    if (tile.owner !== null && tile.owner !== undefined) {
      if (n.owner === tile.owner) counts.sameOwner++;
      else if (n.owner !== null && n.owner !== undefined) counts.foreignOwner++;
    }
  }
  return counts;
}
function hasFreshWater(map, tile) {
  if (!tile || !isLandTile(tile)) return false;
  if (tile.river || tile.feature === 'oasis') return true;
  var neighbors = neighborsOf(map, tile.q, tile.r);
  for (var i = 0; i < neighbors.length; i++) {
    var n = neighbors[i];
    if (n.river && isLandTile(n)) return true;
    if (n.feature === 'oasis') return true;
    if (n.terrain === 'coast' && tile.feature === 'marsh') return true;
  }
  return false;
}
function refreshTileFlags(map, tile) {
  tile.coastal = isCoastalTile(map, tile);
  tile.freshWater = hasFreshWater(map, tile);
  tile.appeal = calculateAppeal(map, tile);
  return tile;
}
function refreshAllTileFlags(map) {
  for (var i = 0; i < map.tiles.length; i++) refreshTileFlags(map, map.tiles[i]);
  return map;
}
function calculateAppeal(map, tile) {
  if (!tile) return 0;
  var score = toNumber(terrainDef(tile.terrain).appeal, 0);
  var feature = featureDef(tile.feature);
  if (feature) score += toNumber(feature.appeal, 0);
  if (tile.hills) score += 1;
  if (tile.wonder) {
    var wonder = wonderDefById(tile.wonder);
    score += wonder ? toNumber(wonder.appeal, 3) : 3;
  }
  if (tile.improvement === 'mine' || tile.improvement === 'quarry') score -= 1;
  if (tile.improvement === 'seasideResort' || tile.improvement === 'skiResort') score += 1;
  if (tile.district === 'preserve') score += 1;
  if (tile.district === 'industrialZone' || tile.district === 'encampment' ||
      tile.district === 'aerodrome' || tile.district === 'spaceport') score -= 1;
  if (tile.pillaged) score -= 1;
  if (map) {
    var neighbors = neighborsOf(map, tile.q, tile.r);
    for (var i = 0; i < neighbors.length; i++) {
      var n = neighbors[i];
      if (n.terrain === 'mountain') score += 1;
      if (n.feature === 'forest' || n.feature === 'reef' || n.feature === 'oasis') score += 1;
      if (n.feature === 'rainforest' || n.feature === 'marsh') score -= 1;
      if (n.wonder) score += 2;
      if (n.district === 'industrialZone' || n.district === 'encampment') score -= 1;
      if (n.district === 'preserve' || n.district === 'holySite') score += 1;
      if (n.improvement === 'mine' || n.improvement === 'quarry') score -= 1;
    }
  }
  return clamp(Math.round(score), -6, 10);
}
function appealLabel(appeal) {
  if (appeal >= 4) return '令人驚嘆';
  if (appeal >= 2) return '迷人';
  if (appeal >= 0) return '普通';
  if (appeal >= -2) return '不吸引人';
  return '令人反感';
}
function unitDomain(unit) {
  if (!unit) return 'land';
  if (typeof unit === 'string') {
    var lower = unit.toLowerCase();
    if (lower === 'naval' || lower === 'sea' || lower === 'ship') return 'naval';
    if (lower === 'air' || lower === 'aircraft') return 'air';
    if (lower === 'civilian' || lower === 'settler' || lower === 'builder') return 'civilian';
    return 'land';
  }
  var cls = String(unit.unitClass || unit.class || unit.domain || unit.type || 'land').toLowerCase();
  if (cls.indexOf('naval') >= 0 || cls.indexOf('sea') >= 0 || cls.indexOf('ship') >= 0) return 'naval';
  if (cls.indexOf('air') >= 0) return 'air';
  if (cls.indexOf('civil') >= 0 || cls === 'settler' || cls === 'builder') return 'civilian';
  return 'land';
}
function unitHasAbility(unit, ability) {
  if (!unit || typeof unit !== 'object') return false;
  if (unit[ability]) return true;
  var lists = [unit.abilities, unit.promotions, unit.traits, unit.flags];
  for (var i = 0; i < lists.length; i++) {
    if (Array.isArray(lists[i]) && lists[i].indexOf(ability) >= 0) return true;
  }
  return false;
}
function isPassable(tile, unitClass) {
  if (!tile) return false;
  var domain = unitDomain(unitClass);
  if (domain === 'air') return true;
  if (tile.terrain === 'mountain') {
    return unitHasAbility(unitClass, 'mountainWalker') || unitHasAbility(unitClass, 'canCrossMountains');
  }
  if (tile.feature === 'volcano' || tile.feature === 'ice') {
    if (tile.feature === 'ice' && domain === 'naval') {
      return unitHasAbility(unitClass, 'icebreaker');
    }
    return false;
  }
  if (domain === 'naval') return isWaterTile(tile);
  if (isWaterTile(tile)) {
    if (unitHasAbility(unitClass, 'cannotEmbark')) return false;
    if (tile.terrain === 'ocean' && unitHasAbility(unitClass, 'coastalOnly')) return false;
    return true;
  }
  return true;
}
function movementCost(tile, unit, player, fromTile) {
  if (!tile) return Infinity;
  var domain = unitDomain(unit);
  if (!isPassable(tile, unit)) return Infinity;
  if (domain === 'air') return 1;
  var terrain = terrainDef(tile.terrain);
  var cost = toNumber(terrain.movement, 1);
  if (!isFinite(cost)) cost = 99;
  var feature = featureDef(tile.feature);
  if (feature && isFiniteNumber(feature.movement)) {
    cost = Math.max(cost, feature.movement);
  }
  if (tile.hills && isLandTile(tile)) cost = Math.max(cost, 2);
  if (tile.feature === 'marsh' && unitHasAbility(unit, 'marshWalker')) cost = 1;
  if ((tile.feature === 'forest' || tile.feature === 'rainforest') &&
      (unitHasAbility(unit, 'ranger') || unitHasAbility(unit, 'forestWalker'))) cost = 1;
  if (tile.hills && unitHasAbility(unit, 'alpine')) cost = Math.min(cost, 1);
  if (domain !== 'naval' && isWaterTile(tile)) {
    cost = 2;
    if (fromTile && isLandTile(fromTile)) cost += 1;
    if (unitHasAbility(unit, 'embarkedMovement')) cost = Math.max(1, cost - 1);
  }
  if (domain === 'naval' && tile.feature === 'reef') cost = Math.max(cost, 2);
  if (fromTile && fromTile.riverEdges && tile.riverEdges) {
    var dir = hexDirectionBetween(fromTile, tile);
    if (dir >= 0 && (fromTile.riverEdges[dir] || tile.riverEdges[oppositeDirection(dir)])) {
      if (!tile.road && !fromTile.road) cost += 1;
      if (unitHasAbility(unit, 'riverCrossing')) cost = Math.max(1, cost - 1);
    }
  } else if (tile.river && fromTile && !fromTile.river && !tile.road) {
    cost += 0;
  }
  if (tile.road && isLandTile(tile)) {
    var roadLevel = toInt(tile.road, 1);
    var roadCost = roadLevel >= 3 ? 0.25 : (roadLevel === 2 ? 0.5 : 0.75);
    if (player && tile.owner !== null && tile.owner !== undefined &&
        player.id !== undefined && tile.owner !== player.id && player.atWarWith &&
        player.atWarWith.indexOf(tile.owner) >= 0) {
      roadCost = Math.max(roadCost, 1);
    }
    cost = Math.min(cost, roadCost);
    if (unitHasAbility(unit, 'roadBonus')) cost = Math.max(0.25, cost - 0.25);
  }
  if (tile.district === 'cityCenter' && player && tile.owner !== null &&
      player.id !== undefined && tile.owner !== player.id) {
    cost = Math.max(cost, 2);
  }
  return cost;
}
function defenseBonus(tile, unit) {
  if (!tile) return 0;
  var domain = unitDomain(unit);
  var bonus = toNumber(terrainDef(tile.terrain).defense, 0);
  var feature = featureDef(tile.feature);
  if (feature) bonus += toNumber(feature.defense, 0);
  if (tile.hills) bonus += 3;
  if (tile.river && domain !== 'naval') bonus -= 2;
  if (tile.district === 'encampment') bonus += 6;
  if (tile.district === 'cityCenter') bonus += 4;
  if (tile.improvement === 'fort') bonus += 4;
  if (tile.improvement === 'alcazar') bonus += 4;
  if (tile.wonder) bonus += 1;
  if (domain === 'naval' && tile.feature === 'reef') bonus += 3;
  if (unitHasAbility(unit, 'defensiveTerrain')) bonus += 2;
  return bonus;
}
function sightRangeFor(tile, unit) {
  var range = 2;
  if (unit && typeof unit === 'object' && isFiniteNumber(unit.sight)) range = unit.sight;
  else if (unit && typeof unit === 'object' && isFiniteNumber(unit.sightRange)) range = unit.sightRange;
  var domain = unitDomain(unit);
  if (unit && typeof unit === 'object') {
    var cls = String(unit.unitClass || unit.class || unit.type || '').toLowerCase();
    if (cls.indexOf('scout') >= 0 || cls.indexOf('recon') >= 0) range = Math.max(range, 3);
    if (cls.indexOf('city') >= 0) range = Math.max(range, 3);
  }
  if (typeof unit === 'string' && (unit === 'scout' || unit === 'recon')) range = 3;
  if (typeof unit === 'string' && unit === 'city') range = 3;
  if (domain === 'naval') range = Math.max(range, 3);
  if (domain === 'air') range = Math.max(range, 4);
  if (tile && tile.hills) range += 1;
  if (tile && tile.terrain === 'mountain') range += 1;
  if (unitHasAbility(unit, 'sightPlusOne')) range += 1;
  if (unitHasAbility(unit, 'sightPlusTwo')) range += 2;
  return clamp(Math.round(range), 1, 8);
}
function improvementYield(tile, player) {
  var yields = emptyYields();
  if (!tile || !tile.improvement || tile.pillaged) return yields;
  var external = civ.IMPROVEMENTS;
  var def = null;
  if (external) {
    if (Array.isArray(external)) {
      for (var i = 0; i < external.length; i++) {
        if (external[i].id === tile.improvement) def = external[i];
      }
    } else def = external[tile.improvement];
  }
  addYields(yields, def && def.yields ? def.yields : IMPROVEMENT_YIELDS[tile.improvement]);
  if (tile.improvement === 'farm' && tile.river) yields.food += 0;
  if (tile.improvement === 'mine' && tile.hills) yields.production += 0;
  if (tile.improvement === 'lumberMill' && tile.feature === 'forest') yields.production += 0;
  if (player && player.improvementBonuses && player.improvementBonuses[tile.improvement]) {
    addYields(yields, player.improvementBonuses[tile.improvement]);
  }
  return yields;
}
function districtYield(tile, player) {
  var yields = emptyYields();
  if (!tile || !tile.district || tile.pillaged) return yields;
  addYields(yields, DISTRICT_YIELDS[tile.district]);
  if (isFiniteNumber(tile.districtAdjacency)) {
    var key = {
      campus: 'science', holySite: 'faith', theaterSquare: 'culture',
      commercialHub: 'gold', harbor: 'gold', industrialZone: 'production'
    }[tile.district];
    if (key) yields[key] += tile.districtAdjacency;
  }
  if (player && player.districtBonuses && player.districtBonuses[tile.district]) {
    addYields(yields, player.districtBonuses[tile.district]);
  }
  return yields;
}
function tileYields(tile, player) {
  var yields = emptyYields();
  if (!tile) return yields;
  addYields(yields, terrainDef(tile.terrain).yields);
  var feature = featureDef(tile.feature);
  if (feature) {
    if (tile.feature === 'forest' || tile.feature === 'rainforest' || tile.feature === 'marsh') {
      addYields(yields, feature.yields);
    } else if (tile.terrain !== 'mountain') {
      addYields(yields, feature.yields);
    }
  }
  if (tile.hills && isLandTile(tile) && tile.terrain !== 'mountain') {
    yields.production += 1;
  }
  if (tile.resource && !tile.pillaged) {
    var resource = resourceDefById(tile.resource);
    if (resource) addYields(yields, resource.yields);
  }
  if (tile.wonder) {
    var wonder = wonderDefById(tile.wonder);
    if (wonder) addYields(yields, wonder.yields);
  }
  addYields(yields, improvementYield(tile, player));
  addYields(yields, districtYield(tile, player));
  if (tile.river && isLandTile(tile) && tile.district === 'commercialHub') yields.gold += 0;
  if (player && player.terrainBonuses && player.terrainBonuses[tile.terrain]) {
    addYields(yields, player.terrainBonuses[tile.terrain]);
  }
  if (player && tile.feature && player.featureBonuses && player.featureBonuses[tile.feature]) {
    addYields(yields, player.featureBonuses[tile.feature]);
  }
  if (tile.pillaged) {
    yields.food = Math.max(0, yields.food - 1);
    yields.production = Math.max(0, yields.production - 1);
  }
  return yields;
}
function tileYieldScore(tile, player) {
  return yieldScore(tileYields(tile, player));
}
function isWorkableTile(tile) {
  if (!tile) return false;
  if (tile.terrain === 'mountain' || tile.feature === 'volcano' || tile.feature === 'ice') return false;
  if (tile.district && tile.district !== 'cityCenter') return false;
  return true;
}
function continentOf(map, tileOrQ, r) {
  var tile = tileOrQ && typeof tileOrQ === 'object' && tileOrQ.terrain !== undefined
    ? tileOrQ : tileAt(map, tileOrQ, r);
  if (!tile) return null;
  if (!map || !map.continents) return tile.continent;
  for (var i = 0; i < map.continents.length; i++) {
    if (map.continents[i].id === tile.continent) return map.continents[i];
  }
  return tile.continent;
}
function terrainName(terrain) {
  var def = terrainDef(terrain);
  return def.name || TERRAIN_NAMES[terrain] || terrain;
}
function featureName(feature) {
  if (!feature) return '';
  var def = featureDef(feature);
  return (def && def.name) || FEATURE_NAMES[feature] || feature;
}
function describeTile(map, tile) {
  if (!tile) return '地圖之外';
  var parts = [];
  if (tile.hills && tile.terrain !== 'mountain') parts.push('丘陵');
  parts.push(terrainName(tile.terrain));
  if (tile.feature) parts.push(featureName(tile.feature));
  if (tile.river) parts.push('河流');
  if (tile.resource) {
    var resource = resourceDefById(tile.resource);
    parts.push(resource ? resource.name : tile.resource);
  }
  if (tile.wonder) {
    var wonder = wonderDefById(tile.wonder);
    parts.push(wonder ? wonder.name : tile.wonder);
  }
  if (tile.district) parts.push(DISTRICT_NAMES[tile.district] || tile.district);
  if (tile.improvement) parts.push(tile.improvement);
  if (tile.road) parts.push(tile.road >= 3 ? '鐵路' : '道路');
  if (tile.pillaged) parts.push('已劫掠');
  parts.push(describeYields(tileYields(tile)));
  parts.push('魅力 ' + calculateAppeal(map, tile) + '（' + appealLabel(calculateAppeal(map, tile)) + '）');
  return parts.join(' · ');
}


/* ---------- 地圖生成：選項與場域 ---------- */

function normalizeMapOptions(opts) {
  var o = opts || {};
  var mapType = MAP_TYPE_NAMES[o.mapType] ? o.mapType : 'continents';
  var temperature = o.temperature;
  var temperatureOffset = 0;
  if (typeof temperature === 'string') {
    if (temperature === 'hot' || temperature === '炎熱') temperatureOffset = 0.14;
    else if (temperature === 'cold' || temperature === '寒冷') temperatureOffset = -0.14;
  } else if (isFiniteNumber(temperature)) {
    temperatureOffset = clamp(temperature, -1, 1) * 0.22;
  }
  var rainfall = o.rainfall;
  var rainfallOffset = 0;
  if (typeof rainfall === 'string') {
    if (rainfall === 'wet' || rainfall === '多雨') rainfallOffset = 0.16;
    else if (rainfall === 'dry' || rainfall === '乾燥') rainfallOffset = -0.16;
  } else if (isFiniteNumber(rainfall)) {
    rainfallOffset = clamp(rainfall, -1, 1) * 0.24;
  }
  var worldAge = o.worldAge;
  var mountainFactor = 1;
  if (typeof worldAge === 'string') {
    if (worldAge === 'new' || worldAge === '年輕') mountainFactor = 1.35;
    else if (worldAge === 'old' || worldAge === '古老') mountainFactor = 0.65;
  } else if (isFiniteNumber(worldAge)) {
    mountainFactor = clamp(1 - worldAge * 0.35, 0.5, 1.5);
  }
  var seaLevel = isFiniteNumber(o.seaLevel) ? clamp01(o.seaLevel) : 0.5;
  var resources = ['sparse', 'standard', 'abundant'].indexOf(o.resources) >= 0
    ? o.resources : 'standard';
  return {
    seed: o.seed === undefined ? 42 : o.seed,
    w: clamp(toInt(o.w || o.width, 60), 12, 220),
    h: clamp(toInt(o.h || o.height, 40), 10, 160),
    mapType: mapType,
    seaLevel: seaLevel,
    resources: resources,
    temperature: temperature,
    temperatureOffset: temperatureOffset,
    rainfall: rainfall,
    rainfallOffset: rainfallOffset,
    worldAge: worldAge,
    mountainFactor: mountainFactor,
    numStarts: clamp(toInt(o.numStarts || o.players || o.numPlayers, 6), 1, 24),
    startBias: o.startBias || o.startBiases || null,
    naturalWonders: o.naturalWonders === undefined
      ? null : clamp(toInt(o.naturalWonders, 6), 0, 24),
    rivers: o.rivers === undefined ? null : clamp(toInt(o.rivers, 12), 0, 200),
    wrapX: !!o.wrapX
  };
}
function landFractionFor(options) {
  var base = {
    continents: 0.38, pangaea: 0.46, archipelago: 0.24,
    inlandSea: 0.58, fractal: 0.40
  }[options.mapType];
  var seaAdjustment = (0.5 - options.seaLevel) * 0.34;
  return clamp(base + seaAdjustment, 0.10, 0.78);
}
function continentSeedPoints(options, rng) {
  var w = options.w;
  var h = options.h;
  var points = [];
  function add(q, r, radius, strength) {
    points.push({
      q: clamp(q, 2, w - 3), r: clamp(r, 2, h - 3),
      radius: radius, strength: strength
    });
  }
  var i;
  if (options.mapType === 'pangaea') {
    add(w * 0.50, h * 0.50, Math.max(w, h) * 0.42, 0.62);
    add(w * rngFloat(rng, 0.30, 0.45), h * rngFloat(rng, 0.32, 0.48), w * 0.24, 0.38);
    add(w * rngFloat(rng, 0.58, 0.74), h * rngFloat(rng, 0.52, 0.70), w * 0.24, 0.38);
    add(w * rngFloat(rng, 0.42, 0.60), h * rngFloat(rng, 0.66, 0.82), w * 0.18, 0.28);
  } else if (options.mapType === 'continents') {
    add(w * rngFloat(rng, 0.18, 0.30), h * rngFloat(rng, 0.32, 0.62),
      Math.max(w, h) * rngFloat(rng, 0.22, 0.29), rngFloat(rng, 0.52, 0.64));
    add(w * rngFloat(rng, 0.70, 0.84), h * rngFloat(rng, 0.34, 0.66),
      Math.max(w, h) * rngFloat(rng, 0.22, 0.29), rngFloat(rng, 0.52, 0.64));
    if (rngChance(rng, 0.55)) {
      var thirdLeft = rngChance(rng, 0.5);
      add(w * (thirdLeft ? rngFloat(rng, 0.14, 0.30) : rngFloat(rng, 0.70, 0.88)),
        h * (rngChance(rng, 0.5) ? rngFloat(rng, 0.10, 0.24) : rngFloat(rng, 0.76, 0.90)),
        Math.max(w, h) * rngFloat(rng, 0.12, 0.18), rngFloat(rng, 0.34, 0.46));
    }
    add(w * rngFloat(rng, 0.08, 0.92), h * rngFloat(rng, 0.10, 0.90), w * 0.09, 0.22);
  } else if (options.mapType === 'archipelago') {
    var islands = Math.max(12, Math.round(w * h / 72));
    for (i = 0; i < islands; i++) {
      add(rngFloat(rng, w * 0.06, w * 0.94),
        rngFloat(rng, h * 0.08, h * 0.92),
        rngFloat(rng, 2.6, Math.max(4, w * 0.075)),
        rngFloat(rng, 0.46, 0.74));
    }
  } else if (options.mapType === 'inlandSea') {
    var ringCount = 10;
    for (i = 0; i < ringCount; i++) {
      var ringAngle = (i / ringCount) * Math.PI * 2;
      add(w / 2 + Math.cos(ringAngle) * w * 0.38,
        h / 2 + Math.sin(ringAngle) * h * 0.38,
        Math.max(w, h) * 0.24, 0.58);
    }
    add(w * 0.08, h * 0.10, w * 0.16, 0.35);
    add(w * 0.92, h * 0.90, w * 0.16, 0.35);
  } else {
    var fractalCount = rngInt(rng, 4, 7);
    for (i = 0; i < fractalCount; i++) {
      add(rngFloat(rng, w * 0.10, w * 0.90),
        rngFloat(rng, h * 0.10, h * 0.90),
        Math.max(w, h) * rngFloat(rng, 0.12, 0.28),
        rngFloat(rng, 0.30, 0.55));
    }
  }
  return points;
}
function edgeFalloff(q, r, w, h, mapType) {
  var nx = w <= 1 ? 0.5 : q / (w - 1);
  var ny = h <= 1 ? 0.5 : r / (h - 1);
  var dx = Math.abs(nx - 0.5) * 2;
  var dy = Math.abs(ny - 0.5) * 2;
  var edge = Math.max(dx, dy);
  if (mapType === 'inlandSea') {
    var centerDist = Math.sqrt(dx * dx + dy * dy);
    return smoothstep(0.18, 0.78, centerDist) * 0.72;
  }
  if (mapType === 'archipelago') return 1 - smoothstep(0.86, 1, edge) * 0.35;
  if (mapType === 'fractal') return 1 - smoothstep(0.88, 1, edge) * 0.45;
  return 1 - smoothstep(0.72, 1, edge) * 0.78;
}
function buildElevationField(options, rng) {
  var w = options.w;
  var h = options.h;
  var seeds = continentSeedPoints(options, rng);
  var field = new Array(w * h);
  var scale = options.mapType === 'fractal' ? 0.075 : 0.052;
  var warpSeed = deriveSeed(options.seed, 'elevWarp');
  var elevationSeed = deriveSeed(options.seed, 'elevation');
  var ridgeSeed = deriveSeed(options.seed, 'ridges');
  var detailSeed = deriveSeed(options.seed, 'detail');
  var elevationOpts = {
    octaves: options.mapType === 'fractal' ? 7 : 6,
    gain: 0.52, lacunarity: 2.05
  };
  var ridgeOpts = { octaves: 5 };
  var detailOpts = { octaves: 2 };
  if (options.mapType === 'archipelago') scale = 0.09;
  for (var r = 0; r < h; r++) {
    for (var q = 0; q < w; q++) {
      var warped = domainWarp2D(q * scale, r * scale, warpSeed, 0.45, 3);
      var base = fbm2D(warped.x, warped.y, elevationSeed, elevationOpts);
      var ridge = ridgedNoise2D(q * scale * 1.35, r * scale * 1.35,
        ridgeSeed, ridgeOpts);
      var detail = fbm2D(q * 0.18, r * 0.18, detailSeed, detailOpts);
      var seedBoost = 0;
      for (var i = 0; i < seeds.length; i++) {
        var s = seeds[i];
        var dq = q - s.q;
        var dr = (r - s.r) * 1.18;
        var dist = Math.sqrt(dq * dq + dr * dr);
        var influence = Math.exp(-(dist * dist) / (2 * s.radius * s.radius));
        seedBoost = Math.max(seedBoost, influence * s.strength);
      }
      var falloff = edgeFalloff(q, r, w, h, options.mapType);
      var value = base * 0.58 + ridge * 0.18 + detail * 0.10 + seedBoost;
      value *= 0.35 + falloff * 0.75;
      if (options.mapType === 'continents') {
        var channelDist = (q - w / 2) / Math.max(2, w * 0.055);
        value -= Math.exp(-channelDist * channelDist) * 0.42;
      }
      if (options.mapType === 'inlandSea') {
        var centerPenalty = 1 - smoothstep(0.05, 0.55,
          Math.sqrt(Math.pow((q / w - 0.5) * 2, 2) + Math.pow((r / h - 0.5) * 2, 2)));
        value -= centerPenalty * 0.34;
      }
      field[r * w + q] = value;
    }
  }
  return { field: blurField(field, w, h, 1), seeds: seeds };
}
function determineSeaThreshold(elevation, options) {
  var landFraction = landFractionFor(options);
  var threshold = quantileThreshold(elevation, 1 - landFraction);
  return { threshold: threshold, landFraction: landFraction };
}
function assignBaseTerrain(tiles, elevation, temperature, moisture, seaThreshold, options) {
  var w = options.w;
  var h = options.h;
  var landElevations = [];
  var i;
  for (i = 0; i < tiles.length; i++) {
    if (elevation[i] > seaThreshold) landElevations.push(elevation[i]);
  }
  var maxLandElevation = maxArray(landElevations);
  var mountainThreshold = percentileArray(landElevations, 1 - 0.075 * options.mountainFactor);
  var hillThreshold = percentileArray(landElevations, 1 - 0.24 * options.mountainFactor);
  for (i = 0; i < tiles.length; i++) {
    var tile = tiles[i];
    var elev = elevation[i];
    var temp = temperature[i];
    var moist = moisture[i];
    tile.elevation = roundTo(elev, 4);
    tile.temperature = roundTo(temp, 4);
    tile.moisture = roundTo(moist, 4);
    tile.hills = false;
    if (elev <= seaThreshold) {
      var depth = seaThreshold - elev;
      tile.terrain = depth < 0.055 ? 'coast' : 'ocean';
      continue;
    }
    var relativeHeight = inverseLerp(seaThreshold, maxLandElevation, elev);
    var lapseTemp = clamp01(temp - relativeHeight * 0.20);
    tile.temperature = roundTo(lapseTemp, 4);
    if (elev >= mountainThreshold && relativeHeight > 0.58) {
      tile.terrain = 'mountain';
      continue;
    }
    tile.hills = elev >= hillThreshold;
    var lat = Math.abs(latitudeAt(tile.r, h));
    if (lapseTemp < 0.10 || (lat > 0.93 && lapseTemp < 0.20)) {
      tile.terrain = 'snow';
    } else if (lapseTemp < 0.27 || lat > 0.84) {
      tile.terrain = moist > 0.18 ? 'tundra' : 'snow';
    } else if (moist < 0.30 && lapseTemp > 0.48) {
      tile.terrain = 'desert';
    } else if (moist < 0.40 && lapseTemp > 0.62) {
      tile.terrain = 'desert';
    } else if (moist >= 0.52 && lapseTemp > 0.34) {
      tile.terrain = 'grassland';
    } else if (lapseTemp < 0.38 && moist >= 0.44) {
      tile.terrain = 'grassland';
    } else {
      tile.terrain = 'plains';
    }
    if (tile.terrain === 'desert' && tile.hills && moist > 0.36) {
      tile.terrain = 'plains';
    }
    void w;
  }
  return {
    mountainThreshold: mountainThreshold,
    hillThreshold: hillThreshold
  };
}
function refineCoastline(map) {
  var changes = 0;
  for (var i = 0; i < map.tiles.length; i++) {
    var tile = map.tiles[i];
    if (tile.terrain !== 'ocean') continue;
    var neighbors = neighborsOf(map, tile.q, tile.r);
    var landNeighbors = 0;
    for (var j = 0; j < neighbors.length; j++) {
      if (isLandTile(neighbors[j])) landNeighbors++;
    }
    if (landNeighbors > 0) {
      tile.terrain = 'coast';
      changes++;
    }
  }
  for (var k = 0; k < map.tiles.length; k++) {
    var coast = map.tiles[k];
    if (coast.terrain !== 'coast') continue;
    var around = neighborsOf(map, coast.q, coast.r);
    var hasLand = false;
    for (var m = 0; m < around.length; m++) {
      if (isLandTile(around[m])) hasLand = true;
    }
    if (!hasLand && coast.elevation < 0.18) coast.terrain = 'ocean';
  }
  return changes;
}
function removeTinyIslands(map, minimumSize) {
  var visited = new Array(map.tiles.length);
  var removed = 0;
  for (var i = 0; i < map.tiles.length; i++) {
    if (visited[i] || !isLandTile(map.tiles[i])) continue;
    var component = floodFillIndices(map, i, function (tile) { return isLandTile(tile); });
    for (var j = 0; j < component.length; j++) visited[component[j]] = true;
    if (component.length < minimumSize) {
      for (var k = 0; k < component.length; k++) {
        var tile = map.tiles[component[k]];
        tile.terrain = 'coast';
        tile.hills = false;
        tile.feature = null;
        removed++;
      }
    }
  }
  return removed;
}
function floodFillIndices(map, startIndex, predicate) {
  var visited = {};
  var queue = [startIndex];
  var result = [];
  visited[startIndex] = true;
  var head = 0;
  while (head < queue.length) {
    var current = queue[head++];
    var tile = map.tiles[current];
    if (!tile || !predicate(tile, current)) continue;
    result.push(current);
    var entries = neighborEntries(map, tile.q, tile.r);
    for (var i = 0; i < entries.length; i++) {
      var ni = entries[i].index;
      if (!visited[ni] && predicate(entries[i].tile, ni)) {
        visited[ni] = true;
        queue.push(ni);
      }
    }
  }
  return result;
}
function labelContinents(map) {
  var visited = new Array(map.tiles.length);
  var continents = [];
  var names = continentNamePool();
  for (var i = 0; i < map.tiles.length; i++) {
    map.tiles[i].continent = -1;
  }
  for (var start = 0; start < map.tiles.length; start++) {
    if (visited[start] || !isLandTile(map.tiles[start])) continue;
    var component = floodFillIndices(map, start, function (tile) {
      return isLandTile(tile);
    });
    var id = continents.length;
    var minQ = Infinity;
    var maxQ = -Infinity;
    var minR = Infinity;
    var maxR = -Infinity;
    var sumQ = 0;
    var sumR = 0;
    var terrainCounts = {};
    var coastal = 0;
    for (var j = 0; j < component.length; j++) {
      var tile = map.tiles[component[j]];
      visited[component[j]] = true;
      tile.continent = id;
      minQ = Math.min(minQ, tile.q);
      maxQ = Math.max(maxQ, tile.q);
      minR = Math.min(minR, tile.r);
      maxR = Math.max(maxR, tile.r);
      sumQ += tile.q;
      sumR += tile.r;
      terrainCounts[tile.terrain] = (terrainCounts[tile.terrain] || 0) + 1;
      if (isCoastalTile(map, tile)) coastal++;
    }
    continents.push({
      id: id,
      name: names[id % names.length] + (id >= names.length ? ' ' + (Math.floor(id / names.length) + 1) : ''),
      size: component.length,
      tiles: component,
      bounds: { minQ: minQ, maxQ: maxQ, minR: minR, maxR: maxR },
      center: {
        q: Math.round(sumQ / Math.max(1, component.length)),
        r: Math.round(sumR / Math.max(1, component.length))
      },
      terrainCounts: terrainCounts,
      coastalTiles: coastal,
      coastalRatio: component.length ? coastal / component.length : 0
    });
  }
  continents.sort(function (a, b) { return b.size - a.size; });
  var remap = {};
  for (var c = 0; c < continents.length; c++) remap[continents[c].id] = c;
  for (var t = 0; t < map.tiles.length; t++) {
    if (map.tiles[t].continent >= 0) {
      map.tiles[t].continent = remap[map.tiles[t].continent];
    }
  }
  for (var d = 0; d < continents.length; d++) {
    continents[d].id = d;
    continents[d].name = names[d % names.length] +
      (d >= names.length ? ' ' + (Math.floor(d / names.length) + 1) : '');
    continents[d].isIsland = continents[d].size < 18;
    continents[d].label = continents[d].isIsland ? '島嶼' : '大陸';
  }
  map.continents = continents;
  return continents;
}
function continentNamePool() {
  return [
    '卡瓦蘭大陸', '翡翠大陸', '晨曦大陸', '霧海大陸', '金穗大陸',
    '寒霜大陸', '赤焰大陸', '碧波大陸', '星塵大陸', '雷鳴大陸',
    '月影大陸', '風暴大陸', '珊瑚大陸', '雪松大陸', '琥珀大陸',
    '銀河大陸', '雲端大陸', '深林大陸', '烈日大陸', '潮汐大陸'
  ];
}
function placeFeatures(map, options, rng) {
  var placed = {};
  FEATURE_IDS.forEach(function (id) { placed[id] = 0; });
  var shuffled = rngShuffle(rng, map.tiles.map(function (_, i) { return i; }));
  for (var s = 0; s < shuffled.length; s++) {
    var tile = map.tiles[shuffled[s]];
    var roll = rng();
    var temp = tile.temperature;
    var moist = tile.moisture;
    var lat = Math.abs(latitudeAt(tile.r, map.h));
    if (tile.terrain === 'ocean' || tile.terrain === 'coast') {
      if (lat > 0.86 && roll < (lat - 0.82) * 3.2) {
        tile.feature = 'ice';
        placed.ice++;
      } else if (tile.terrain === 'coast' && temp > 0.48 && roll < 0.10 + moist * 0.06) {
        tile.feature = 'reef';
        placed.reef++;
      }
      continue;
    }
    if (tile.terrain === 'mountain') {
      var nearVolcano = countAdjacent(map, tile, function (n) {
        return n.feature === 'volcano';
      });
      if (roll < 0.045 * options.mountainFactor && nearVolcano === 0) {
        tile.feature = 'volcano';
        placed.volcano++;
      } else if (roll < 0.075) {
        tile.feature = 'geothermal';
        placed.geothermal++;
      }
      continue;
    }
    if (tile.terrain === 'snow' && roll < 0.08) {
      tile.feature = 'ice';
      placed.ice++;
      continue;
    }
    if (tile.terrain === 'desert') {
      var nearOasis = countAdjacent(map, tile, function (n) {
        return n.feature === 'oasis';
      });
      if (!tile.hills && roll < 0.035 && nearOasis === 0) {
        tile.feature = 'oasis';
        placed.oasis++;
      } else if (roll < 0.055) {
        tile.feature = 'geothermal';
        placed.geothermal++;
      }
      continue;
    }
    var rainforestChance = 0;
    if (temp > 0.66 && moist > 0.58) rainforestChance = 0.52;
    else if (temp > 0.58 && moist > 0.66) rainforestChance = 0.34;
    var forestChance = 0;
    if (tile.terrain === 'tundra') forestChance = moist > 0.42 ? 0.34 : 0.16;
    else if (moist > 0.55) forestChance = 0.38;
    else if (moist > 0.42) forestChance = 0.24;
    else if (moist > 0.34) forestChance = 0.10;
    if (tile.hills) forestChance += 0.06;
    var marshChance = 0;
    if (!tile.hills && moist > 0.68 && temp > 0.36 && temp < 0.78) marshChance = 0.16;
    if (!tile.hills && isCoastalTile(map, tile) && moist > 0.62) marshChance += 0.08;
    if (roll < rainforestChance) {
      tile.feature = 'rainforest';
      placed.rainforest++;
    } else if (roll < rainforestChance + forestChance) {
      tile.feature = 'forest';
      placed.forest++;
    } else if (roll < rainforestChance + forestChance + marshChance) {
      tile.feature = 'marsh';
      placed.marsh++;
    } else if (roll > 0.992 && tile.hills) {
      tile.feature = 'geothermal';
      placed.geothermal++;
    }
  }
  ensureGeothermalNearMountains(map, rng, placed);
  return placed;
}
function ensureGeothermalNearMountains(map, rng, placed) {
  var candidates = [];
  for (var i = 0; i < map.tiles.length; i++) {
    var tile = map.tiles[i];
    if (tile.feature || !isLandTile(tile) || tile.terrain === 'mountain') continue;
    var nearMountain = countAdjacent(map, tile, function (n) {
      return n.terrain === 'mountain' || n.feature === 'volcano';
    });
    if (nearMountain > 0) candidates.push(i);
  }
  var shuffled = rngShuffle(rng, candidates);
  var target = Math.max(2, Math.round(map.tiles.length / 900));
  var added = 0;
  for (var j = 0; j < shuffled.length && added < target; j++) {
    var candidate = map.tiles[shuffled[j]];
    if (rngChance(rng, 0.45)) {
      candidate.feature = 'geothermal';
      placed.geothermal++;
      added++;
    }
  }
  return added;
}
function smoothTerrainOutliers(map, rng) {
  var changes = 0;
  for (var i = 0; i < map.tiles.length; i++) {
    var tile = map.tiles[i];
    if (!isLandTile(tile) || tile.terrain === 'mountain') continue;
    var neighbors = neighborsOf(map, tile.q, tile.r);
    var counts = {};
    var landCount = 0;
    for (var j = 0; j < neighbors.length; j++) {
      if (!isLandTile(neighbors[j])) continue;
      landCount++;
      counts[neighbors[j].terrain] = (counts[neighbors[j].terrain] || 0) + 1;
    }
    if (landCount < 4) continue;
    var same = counts[tile.terrain] || 0;
    if (same > 0) continue;
    var bestTerrain = null;
    var bestCount = 0;
    for (var terrain in counts) {
      if (counts[terrain] > bestCount) {
        bestCount = counts[terrain];
        bestTerrain = terrain;
      }
    }
    if (bestTerrain && bestTerrain !== 'mountain' && rngChance(rng, 0.72)) {
      tile.terrain = bestTerrain;
      if (tile.feature === 'oasis' && bestTerrain !== 'desert') tile.feature = null;
      changes++;
    }
  }
  return changes;
}


/* ---------- 河流、資源、自然奇觀與起始位置 ---------- */

function riverName(rng, index) {
  var prefixes = ['清', '碧', '銀', '金', '雲', '霧', '星', '月', '風', '雷', '雪', '玉', '翠', '長', '安', '平'];
  var middles = ['水', '溪', '川', '江', '河', '瀾', '泉', '澤'];
  var suffixes = ['河', '江', '溪', '川'];
  return rngPick(rng, prefixes) + rngPick(rng, middles) + suffixes[index % suffixes.length];
}
function markRiverEdge(map, fromTile, toTile) {
  var dir = hexDirectionBetween(fromTile, toTile);
  if (dir < 0) return false;
  fromTile.river = true;
  toTile.river = true;
  fromTile.riverEdges[dir] = true;
  toTile.riverEdges[oppositeDirection(dir)] = true;
  return true;
}
function traceRiver(map, source, rng, maxLength) {
  var path = [tileIndex(map, source)];
  var visited = {};
  visited[path[0]] = true;
  var current = source;
  var limit = maxLength || Math.max(map.w, map.h);
  for (var step = 0; step < limit; step++) {
    if (isWaterTile(current)) break;
    var entries = neighborEntries(map, current.q, current.r);
    var candidates = [];
    for (var i = 0; i < entries.length; i++) {
      var tile = entries[i].tile;
      if (visited[entries[i].index]) continue;
      if (tile.terrain === 'mountain' && !isWaterTile(tile)) continue;
      var drop = current.elevation - tile.elevation;
      var score = drop * 4 + rng() * 0.035;
      if (isWaterTile(tile)) score += 0.55;
      if (tile.river) score += 0.22;
      if (tile.moisture > 0.55) score += 0.04;
      if (tile.feature === 'marsh') score += 0.08;
      candidates.push({ tile: tile, index: entries[i].index, score: score, drop: drop });
    }
    if (!candidates.length) break;
    candidates.sort(function (a, b) { return b.score - a.score; });
    var chosen = candidates[0];
    if (chosen.drop < -0.045 && !isWaterTile(chosen.tile) && step > 2) break;
    markRiverEdge(map, current, chosen.tile);
    path.push(chosen.index);
    visited[chosen.index] = true;
    current = chosen.tile;
    if (isWaterTile(current)) break;
    if (current.river && step > 3 && rngChance(rng, 0.35)) break;
  }
  return path;
}
function generateRivers(map, options, rng) {
  var desired = options.rivers === null
    ? clamp(Math.round(map.tiles.length / 130), 4, 42)
    : options.rivers;
  var sources = [];
  for (var i = 0; i < map.tiles.length; i++) {
    var tile = map.tiles[i];
    if (!isLandTile(tile) || tile.terrain === 'mountain') continue;
    if (tile.terrain === 'snow' || tile.terrain === 'desert') continue;
    var nearMountain = countAdjacent(map, tile, function (n) {
      return n.terrain === 'mountain' || n.hills;
    });
    var score = tile.elevation * 2 + tile.moisture + nearMountain * 0.22 + rng() * 0.18;
    if (tile.hills) score += 0.28;
    sources.push({ index: i, score: score });
  }
  sources.sort(function (a, b) { return b.score - a.score; });
  var rivers = [];
  var usedSources = [];
  for (var s = 0; s < sources.length && rivers.length < desired; s++) {
    var sourceTile = map.tiles[sources[s].index];
    var tooClose = false;
    for (var u = 0; u < usedSources.length; u++) {
      if (hexDistance(sourceTile, usedSources[u]) < 5) tooClose = true;
    }
    if (tooClose) continue;
    if (sourceTile.river) continue;
    var path = traceRiver(map, sourceTile, rng, Math.round(Math.max(map.w, map.h) * 1.4));
    var landLength = 0;
    for (var p = 0; p < path.length; p++) {
      if (isLandTile(map.tiles[path[p]])) landLength++;
    }
    if (landLength < 3) continue;
    usedSources.push(sourceTile);
    rivers.push({
      id: rivers.length,
      name: riverName(rng, rivers.length),
      source: path[0],
      mouth: path[path.length - 1],
      path: path,
      length: landLength,
      reachesSea: isWaterTile(map.tiles[path[path.length - 1]])
    });
  }
  applyFloodplains(map, rng);
  map.rivers = rivers;
  return rivers;
}
function applyFloodplains(map, rng) {
  var count = 0;
  for (var i = 0; i < map.tiles.length; i++) {
    var tile = map.tiles[i];
    if (!tile.river || tile.feature) continue;
    if (tile.terrain === 'desert' && !tile.hills) {
      tile.feature = 'floodplains';
      count++;
    } else if (tile.terrain === 'plains' && tile.moisture < 0.42 && rngChance(rng, 0.38)) {
      tile.feature = 'floodplains';
      count++;
    } else if (tile.terrain === 'grassland' && tile.temperature > 0.62 && rngChance(rng, 0.14)) {
      tile.feature = 'floodplains';
      count++;
    }
  }
  return count;
}
function resourceEligible(tile, resource) {
  if (!tile || tile.resource || tile.wonder || tile.district) return false;
  if (tile.terrain === 'mountain' || tile.feature === 'volcano' || tile.feature === 'ice') return false;
  var terrains = resource.terrains || [];
  var features = resource.features || [];
  var terrainOk = !terrains.length || terrains.indexOf(tile.terrain) >= 0;
  var featureOk = !features.length || (tile.feature && features.indexOf(tile.feature) >= 0);
  if (features.length && terrainOk && featureOk) return true;
  if (features.length && terrains.length) {
    return terrainOk && (!tile.feature || featureOk || tile.feature === 'forest' || tile.feature === 'rainforest');
  }
  if (!terrainOk) return false;
  if (tile.feature === 'oasis' || tile.feature === 'geothermal') return false;
  return true;
}
function resourceSpacing(kind) {
  if (kind === 'strategic') return 4;
  if (kind === 'luxury') return 3;
  return 1;
}
function placeResources(map, options, rng) {
  var resources = normalizeResourceList();
  var density = { sparse: 0.045, standard: 0.085, abundant: 0.14 }[options.resources];
  var target = Math.round(map.tiles.length * density);
  var candidates = rngShuffle(rng, map.tiles.map(function (_, i) { return i; }));
  var placed = [];
  var placedByKind = { bonus: 0, strategic: 0, luxury: 0 };
  var countsById = {};
  function spacingOk(tile, resource) {
    var minDist = resourceSpacing(resource.kind);
    for (var i = 0; i < placed.length; i++) {
      var other = map.tiles[placed[i].index];
      if (Math.abs(tile.q - other.q) > minDist + 2 ||
          Math.abs(tile.r - other.r) > minDist + 2) continue;
      var dist = hexDistance(tile, other);
      if (dist < minDist) return false;
      if (placed[i].resource === resource.id && dist < minDist + 2) return false;
    }
    return true;
  }
  function tryPlace(tile, preferredKind) {
    var eligible = [];
    for (var i = 0; i < resources.length; i++) {
      var resource = resources[i];
      if (preferredKind && resource.kind !== preferredKind) continue;
      if (!resourceEligible(tile, resource)) continue;
      if (!spacingOk(tile, resource)) continue;
      var repeatPenalty = 1 / (1 + (countsById[resource.id] || 0) * 0.35);
      var climateBonus = 1;
      if ((resource.id === 'rice' || resource.id === 'spices' || resource.id === 'banana') &&
          tile.temperature > 0.62) climateBonus = 1.5;
      if ((resource.id === 'furs' || resource.id === 'deer') && tile.temperature < 0.38) climateBonus = 1.5;
      if (resource.id === 'incense' && tile.terrain === 'desert') climateBonus = 1.6;
      eligible.push({
        resource: resource,
        weight: resource.weight * repeatPenalty * climateBonus
      });
    }
    if (!eligible.length) return false;
    var chosen = weightedPick(rng, eligible, function (item) { return item.weight; });
    tile.resource = chosen.resource.id;
    placed.push({ index: tileIndex(map, tile), resource: chosen.resource.id, kind: chosen.resource.kind });
    placedByKind[chosen.resource.kind] = (placedByKind[chosen.resource.kind] || 0) + 1;
    countsById[chosen.resource.id] = (countsById[chosen.resource.id] || 0) + 1;
    return true;
  }
  var strategicTarget = Math.max(4, Math.round(target * 0.24));
  var luxuryTarget = Math.max(4, Math.round(target * 0.30));
  var pass;
  for (pass = 0; pass < candidates.length && placedByKind.strategic < strategicTarget; pass++) {
    tryPlace(map.tiles[candidates[pass]], 'strategic');
  }
  for (pass = 0; pass < candidates.length && placedByKind.luxury < luxuryTarget; pass++) {
    var tile = map.tiles[candidates[(pass * 7) % candidates.length]];
    if (!tile.resource) tryPlace(tile, 'luxury');
  }
  for (pass = 0; pass < candidates.length && placed.length < target; pass++) {
    var anyTile = map.tiles[candidates[pass]];
    if (!anyTile.resource && rngChance(rng, 0.72)) tryPlace(anyTile, null);
  }
  map.resourcePlacement = {
    total: placed.length,
    byKind: placedByKind,
    byId: countsById,
    density: options.resources
  };
  return placed;
}
function wonderEligible(map, tile, wonder) {
  if (!tile || tile.wonder || tile.resource || tile.district) return false;
  if (wonder.terrains && wonder.terrains.length &&
      wonder.terrains.indexOf(tile.terrain) < 0) return false;
  if (wonder.features && wonder.features.length &&
      (!tile.feature || wonder.features.indexOf(tile.feature) < 0)) {
    if (!(wonder.id === 'yellowstone' && countAdjacent(map, tile, function (n) {
      return n.terrain === 'mountain';
    }) > 0)) return false;
  }
  if (isLandTile(tile) && tile.terrain !== 'mountain') {
    var landNeighbors = countAdjacent(map, tile, function (n) { return isLandTile(n); });
    if (landNeighbors < 2 && wonder.id !== 'cliffsOfDover') return false;
  }
  return true;
}
function placeNaturalWonders(map, options, rng) {
  var wonders = rngShuffle(rng, normalizeWonderList());
  var desired = options.naturalWonders === null
    ? clamp(Math.round(map.tiles.length / 420), 3, 10)
    : options.naturalWonders;
  var placed = [];
  var candidateIndices = rngShuffle(rng, map.tiles.map(function (_, i) { return i; }));
  for (var w = 0; w < wonders.length && placed.length < desired; w++) {
    var wonder = wonders[w];
    var best = null;
    var bestScore = -Infinity;
    for (var c = 0; c < candidateIndices.length; c++) {
      var tile = map.tiles[candidateIndices[c]];
      if (!wonderEligible(map, tile, wonder)) continue;
      var tooClose = false;
      for (var p = 0; p < placed.length; p++) {
        if (hexDistance(tile, map.tiles[placed[p].index]) < 9) tooClose = true;
      }
      if (tooClose) continue;
      var score = rng() * 2 + calculateAppeal(map, tile) * 0.35;
      if (tile.hills) score += 0.4;
      if (tile.river) score += 0.3;
      if (score > bestScore) {
        bestScore = score;
        best = tile;
      }
    }
    if (!best) continue;
    best.wonder = wonder.id;
    if (best.resource) best.resource = null;
    placed.push({
      id: wonder.id,
      name: wonder.name,
      q: best.q,
      r: best.r,
      index: tileIndex(map, best)
    });
  }
  map.naturalWonders = placed;
  return placed;
}
function tileFertility(map, tile) {
  if (!tile || !isLandTile(tile) || tile.terrain === 'mountain') return 0;
  var yields = tileYields(tile);
  var score = yieldScore(yields) * 2;
  if (hasFreshWater(map, tile)) score += 2.2;
  if (isCoastalTile(map, tile)) score += 0.9;
  if (tile.river) score += 1.1;
  if (tile.hills) score += 0.55;
  if (tile.feature === 'forest') score += 0.45;
  if (tile.feature === 'rainforest') score += 0.2;
  if (tile.feature === 'marsh') score -= 0.45;
  if (tile.terrain === 'desert' && tile.feature !== 'oasis' && tile.feature !== 'floodplains') score -= 1.6;
  if (tile.terrain === 'snow') score -= 2.4;
  if (tile.terrain === 'tundra') score -= 0.75;
  var neighbors = neighborsOf(map, tile.q, tile.r);
  var neighborScore = 0;
  for (var i = 0; i < neighbors.length; i++) {
    neighborScore += yieldScore(tileYields(neighbors[i])) * 0.28;
    if (neighbors[i].resource) neighborScore += 0.35;
    if (neighbors[i].terrain === 'mountain') neighborScore += 0.12;
  }
  score += neighborScore;
  var ring = tilesInRing(map, tile, 2);
  var ringScore = 0;
  for (var j = 0; j < ring.length; j++) {
    ringScore += yieldScore(tileYields(ring[j])) * 0.07;
  }
  score += ringScore;
  return roundTo(Math.max(0, score), 3);
}
function computeFertility(map) {
  map.fertilityComputed = true;
  var values = [];
  for (var i = 0; i < map.tiles.length; i++) {
    map.tiles[i].fertility = tileFertility(map, map.tiles[i]);
    if (map.tiles[i].fertility > 0) values.push(map.tiles[i].fertility);
  }
  return {
    average: meanArray(values),
    median: medianArray(values),
    max: maxArray(values),
    fertileTiles: values.filter(function (v) { return v >= 8; }).length
  };
}
function startBiasFor(options, index) {
  var bias = options.startBias;
  if (!bias) return null;
  if (Array.isArray(bias)) return bias[index] || null;
  if (typeof bias === 'object') {
    return bias[index] || bias[String(index)] || bias.default || null;
  }
  return bias;
}
function biasName(bias) {
  if (!bias) return '';
  if (typeof bias === 'string') return bias;
  return bias.bias || bias.type || bias.terrain || bias.preference || '';
}
function startPositionScore(map, tile, bias) {
  if (!tile || !isLandTile(tile) || tile.terrain === 'mountain') return -Infinity;
  if (tile.feature === 'volcano' || tile.feature === 'ice') return -Infinity;
  var score = (map.fertilityComputed && tile.fertility > 0 ? tile.fertility : tileFertility(map, tile)) * 1.7;
  var counts = adjacentCounts(map, tile);
  if (hasFreshWater(map, tile)) score += 7;
  else if (counts.coast > 0 || counts.water > 0) score += 3.2;
  else score -= 4.5;
  if (tile.river) score += 2.4;
  if (counts.coast > 0) score += 2.2;
  if (counts.mountain > 0) score += Math.min(2, counts.mountain * 0.7);
  if (counts.resource > 0) score += counts.resource * 1.15;
  if (tile.resource) score -= 2.5;
  if (tile.hills) score += 1.4;
  if (tile.terrain === 'grassland' || tile.terrain === 'plains') score += 2.2;
  if (tile.terrain === 'desert' && tile.feature !== 'floodplains' && tile.feature !== 'oasis') score -= 7;
  if (tile.terrain === 'snow') score -= 11;
  if (tile.terrain === 'tundra') score -= 3.2;
  if (counts.snow >= 3) score -= 3;
  if (counts.desert >= 4) score -= 3;
  if (counts.water >= 5) score -= 2.5;
  var continent = map.continents && map.continents[tile.continent];
  if (continent) {
    if (continent.size < 24) score -= 6;
    else if (continent.size < 60) score -= 2;
    else score += Math.min(3, continent.size / 90);
  }
  var name = String(biasName(bias)).toLowerCase();
  if (name === 'coast' || name === 'coastal' || name === '海岸') {
    score += counts.water > 0 ? 9 : -9;
  } else if (name === 'river' || name === '河流') {
    score += tile.river || hasFreshWater(map, tile) ? 8 : -7;
  } else if (name === 'tundra' || name === '苔原') {
    score += tile.terrain === 'tundra' ? 10 : (counts.tundra > 0 ? 4 : -5);
  } else if (name === 'desert' || name === '沙漠') {
    score += tile.terrain === 'desert' || counts.desert >= 2 ? 9 : -5;
    if (hasFreshWater(map, tile)) score += 3;
  } else if (name === 'forest' || name === '森林') {
    score += counts.forest * 2.4 + (tile.feature === 'forest' ? 2 : 0);
  } else if (name === 'rainforest' || name === '雨林') {
    score += counts.rainforest * 2.6;
  } else if (name === 'mountain' || name === '山脈') {
    score += counts.mountain * 2.6;
  } else if (name === 'grassland' || name === '草原') {
    score += tile.terrain === 'grassland' ? 6 : counts.grassland;
  } else if (name === 'plains' || name === '平原') {
    score += tile.terrain === 'plains' ? 6 : counts.plains;
  } else if (name === 'wonder' || name === '奇觀') {
    score += counts.wonder * 6;
  } else if (name === 'resource' || name === '資源') {
    score += counts.resource * 2;
  }
  return roundTo(score, 3);
}
function selectStartPositions(map, options, rng) {
  var desired = options.numStarts;
  var candidates = [];
  for (var i = 0; i < map.tiles.length; i++) {
    var tile = map.tiles[i];
    var baseScore = startPositionScore(map, tile, null);
    if (baseScore > 4) {
      candidates.push({ index: i, q: tile.q, r: tile.r, score: baseScore, continent: tile.continent });
    }
  }
  candidates.sort(function (a, b) { return b.score - a.score; });
  var selected = [];
  var idealSpacing = clamp(Math.round(Math.sqrt(map.tiles.length / Math.max(1, desired)) * 0.92), 6, 18);
  for (var spacing = idealSpacing; spacing >= 4 && selected.length < desired; spacing--) {
    for (var c = 0; c < candidates.length && selected.length < desired; c++) {
      var candidate = candidates[c];
      var already = false;
      var tooClose = false;
      for (var s = 0; s < selected.length; s++) {
        if (selected[s].index === candidate.index) already = true;
        if (hexDistance(candidate, selected[s]) < spacing) tooClose = true;
      }
      if (already || tooClose) continue;
      var bias = startBiasFor(options, selected.length);
      var biasedScore = startPositionScore(map, map.tiles[candidate.index], bias);
      if (bias && biasedScore < candidate.score - 2 && spacing > 5) continue;
      selected.push({
        q: candidate.q,
        r: candidate.r,
        index: candidate.index,
        score: biasedScore,
        continent: candidate.continent,
        bias: biasName(bias) || null,
        freshWater: hasFreshWater(map, map.tiles[candidate.index]),
        coastal: isCoastalTile(map, map.tiles[candidate.index])
      });
    }
  }
  if (selected.length < desired) {
    var fallback = rngShuffle(rng, candidates.slice(0, 120));
    for (var f = 0; f < fallback.length && selected.length < desired; f++) {
      var exists = selected.some(function (item) { return item.index === fallback[f].index; });
      if (!exists) {
        selected.push({
          q: fallback[f].q, r: fallback[f].r, index: fallback[f].index,
          score: fallback[f].score, continent: fallback[f].continent,
          bias: null,
          freshWater: hasFreshWater(map, map.tiles[fallback[f].index]),
          coastal: isCoastalTile(map, map.tiles[fallback[f].index])
        });
      }
    }
  }
  map.startPositions = selected;
  return selected;
}
function generateMap(opts) {
  var options = normalizeMapOptions(opts);
  var rng = makeRng(options.seed);
  var w = options.w;
  var h = options.h;
  var tiles = [];
  var r;
  var q;
  for (r = 0; r < h; r++) {
    for (q = 0; q < w; q++) tiles.push(createTile(q, r, 'ocean'));
  }
  var elevationResult = buildElevationField(options, rng);
  var elevation = elevationResult.field;
  var sea = determineSeaThreshold(elevation, options);
  var waterDistGuess = distanceToWaterField(w, h, function (qq, rr, index) {
    return elevation[index] <= sea.threshold;
  });
  var temperature = temperatureField(w, h, options.seed, options);
  var moisture = moistureField(w, h, options.seed, options);
  moisture = boostMoistureNearWater(moisture, waterDistGuess);
  var wind = windField(w, h, options.seed);
  moisture = applyRainShadow(moisture, normalizeArray(elevation), w, h, wind);
  var thresholds = assignBaseTerrain(tiles, elevation, temperature, moisture, sea.threshold, options);
  var map = {
    w: w,
    h: h,
    width: w,
    height: h,
    tiles: tiles,
    continents: [],
    rivers: [],
    naturalWonders: [],
    startPositions: [],
    seed: options.seed,
    mapType: options.mapType,
    mapTypeName: MAP_TYPE_NAMES[options.mapType],
    options: shallowCopy(options),
    seaLevel: options.seaLevel,
    seaThreshold: roundTo(sea.threshold, 5),
    landFractionTarget: roundTo(sea.landFraction, 4),
    continentSeeds: elevationResult.seeds,
    thresholds: thresholds,
    version: 1
  };
  if (options.mapType === 'archipelago') removeTinyIslands(map, 2);
  else removeTinyIslands(map, 3);
  refineCoastline(map);
  smoothTerrainOutliers(map, rngFor(options.seed, 'smooth'));
  refineCoastline(map);
  var featureCounts = placeFeatures(map, options, rngFor(options.seed, 'features'));
  labelContinents(map);
  generateRivers(map, options, rngFor(options.seed, 'rivers'));
  placeResources(map, options, rngFor(options.seed, 'resources'));
  placeNaturalWonders(map, options, rngFor(options.seed, 'wonders'));
  labelContinents(map);
  refreshAllTileFlags(map);
  var fertility = computeFertility(map);
  selectStartPositions(map, options, rngFor(options.seed, 'starts'));
  refreshAllTileFlags(map);
  map.featureCounts = featureCounts;
  map.fertility = fertility;
  map.stats = mapStats(map);
  map.checksum = mapChecksum(map);
  return map;
}
var stringCodeCache = {};
function stringCode(text) {
  if (!text) return 0;
  var cached = stringCodeCache[text];
  if (cached !== undefined) return cached;
  var code = hashSeed(text);
  stringCodeCache[text] = code;
  return code;
}
function mapChecksum(map) {
  var hash = 2166136261 >>> 0;
  hash = Math.imul(hash ^ map.w, 16777619);
  hash = Math.imul(hash ^ map.h, 16777619);
  for (var i = 0; i < map.tiles.length; i++) {
    var tile = map.tiles[i];
    hash = Math.imul(hash ^ stringCode(tile.terrain), 16777619);
    hash = Math.imul(hash ^ stringCode(tile.feature), 16777619);
    hash = Math.imul(hash ^ stringCode(tile.resource), 16777619);
    hash = Math.imul(hash ^ stringCode(tile.wonder), 16777619);
    hash = Math.imul(hash ^ (tile.hills ? 1 : 0) ^ (tile.river ? 2 : 0), 16777619);
  }
  return ('00000000' + (hash >>> 0).toString(16)).slice(-8);
}
function terrainChecksum(map) {
  var hash = 2166136261 >>> 0;
  for (var i = 0; i < map.tiles.length; i++) {
    hash = Math.imul(hash ^ stringCode(map.tiles[i].terrain), 16777619);
  }
  return ('00000000' + (hash >>> 0).toString(16)).slice(-8);
}


/* ---------- 尋路：A*、Dijkstra、控制區 ---------- */

function resolveTileRef(map, ref) {
  if (ref === null || ref === undefined) return null;
  if (typeof ref === 'number') return tileAtIndex(map, ref);
  if (typeof ref === 'object') {
    if (ref.terrain !== undefined && isFiniteNumber(ref.q)) return tileAt(map, ref.q, ref.r) || ref;
    if (isFiniteNumber(ref.q) && isFiniteNumber(ref.r)) return tileAt(map, ref.q, ref.r);
    if (isFiniteNumber(ref.index)) return tileAtIndex(map, ref.index);
    if (isFiniteNumber(ref.tileIndex)) return tileAtIndex(map, ref.tileIndex);
  }
  return null;
}
function defaultCostFunction(unit, player) {
  return function (fromTile, toTile) {
    return movementCost(toTile, unit, player, fromTile);
  };
}
function normalizeCostFunction(costFn, options) {
  var opts = options || {};
  if (typeof costFn === 'function') return costFn;
  if (costFn && typeof costFn === 'object') {
    return defaultCostFunction(costFn.unit || costFn, costFn.player);
  }
  return defaultCostFunction(opts.unit, opts.player);
}
function stepCost(map, fromTile, toTile, direction, costFn) {
  var cost = costFn(fromTile, toTile, direction, map);
  if (cost === undefined || cost === null) {
    cost = movementCost(toTile, null, null, fromTile);
  }
  return cost;
}
function zocSetFromOptions(options) {
  var set = {};
  if (!options) return set;
  var source = options.zoc || options.zoneOfControl || options.enemyZoc;
  if (!source) return set;
  if (Array.isArray(source)) {
    for (var i = 0; i < source.length; i++) {
      var item = source[i];
      if (typeof item === 'number') set[item] = true;
      else if (item && isFiniteNumber(item.index)) set[item.index] = true;
      else if (item && isFiniteNumber(item.q)) set[item.q + ',' + item.r] = true;
    }
  } else if (typeof source === 'object') {
    for (var key in source) if (source[key]) set[key] = true;
  }
  if (typeof Set !== 'undefined' && source instanceof Set) {
    source.forEach(function (item) { set[item] = true; });
  }
  return set;
}
function isInZoc(map, tile, zocSet) {
  if (!tile) return false;
  var index = tileIndex(map, tile);
  return !!(zocSet[index] || zocSet[tile.q + ',' + tile.r]);
}
function computeZoneOfControl(map, units, friendlyPlayerId) {
  var zoc = {};
  if (!units) return zoc;
  for (var i = 0; i < units.length; i++) {
    var unit = units[i];
    var owner = unit.owner !== undefined ? unit.owner : unit.playerId;
    if (friendlyPlayerId !== undefined && owner === friendlyPlayerId) continue;
    if (unit.domain === 'civilian' || unit.unitClass === 'civilian') continue;
    var tile = resolveTileRef(map, unit);
    if (!tile) continue;
    var neighbors = neighborsOf(map, tile.q, tile.r);
    for (var j = 0; j < neighbors.length; j++) {
      zoc[tileIndex(map, neighbors[j])] = true;
    }
  }
  return zoc;
}
function MinHeap() {
  this.items = [];
  this.priorities = [];
}
MinHeap.prototype.size = function () { return this.items.length; };
MinHeap.prototype.push = function (item, priority) {
  this.items.push(item);
  this.priorities.push(priority);
  var index = this.items.length - 1;
  while (index > 0) {
    var parent = Math.floor((index - 1) / 2);
    if (this.priorities[parent] <= this.priorities[index]) break;
    this.swap(index, parent);
    index = parent;
  }
};
MinHeap.prototype.swap = function (a, b) {
  var item = this.items[a];
  this.items[a] = this.items[b];
  this.items[b] = item;
  var priority = this.priorities[a];
  this.priorities[a] = this.priorities[b];
  this.priorities[b] = priority;
};
MinHeap.prototype.pop = function () {
  if (!this.items.length) return null;
  var top = this.items[0];
  var lastItem = this.items.pop();
  var lastPriority = this.priorities.pop();
  if (this.items.length) {
    this.items[0] = lastItem;
    this.priorities[0] = lastPriority;
    var index = 0;
    while (true) {
      var left = index * 2 + 1;
      var right = left + 1;
      var smallest = index;
      if (left < this.items.length && this.priorities[left] < this.priorities[smallest]) smallest = left;
      if (right < this.items.length && this.priorities[right] < this.priorities[smallest]) smallest = right;
      if (smallest === index) break;
      this.swap(index, smallest);
      index = smallest;
    }
  }
  return top;
};
function reconstructPath(cameFrom, goalIndex) {
  var path = [goalIndex];
  var current = goalIndex;
  while (cameFrom[current] !== undefined && cameFrom[current] !== -1) {
    current = cameFrom[current];
    path.push(current);
  }
  path.reverse();
  return path;
}
function findPath(map, from, to, costFn, maxCost, options) {
  var start = resolveTileRef(map, from);
  var goal = resolveTileRef(map, to);
  if (!start || !goal) return null;
  var opts = options || {};
  if (maxCost && typeof maxCost === 'object') {
    opts = maxCost;
    maxCost = opts.maxCost;
  }
  var limit = isFiniteNumber(maxCost) ? maxCost : Infinity;
  var costFunction = normalizeCostFunction(costFn, opts);
  var startIndex = tileIndex(map, start);
  var goalIndex = tileIndex(map, goal);
  if (startIndex === goalIndex) return { path: [startIndex], cost: 0, tiles: [start] };
  var zoc = zocSetFromOptions(opts);
  var respectZoc = opts.respectZoc || opts.stopInZoc || Object.keys(zoc).length > 0;
  var open = new MinHeap();
  var cameFrom = {};
  var gScore = {};
  var closed = {};
  gScore[startIndex] = 0;
  cameFrom[startIndex] = -1;
  open.push(startIndex, hexDistance(start, goal) * 0.25);
  while (open.size()) {
    var currentIndex = open.pop();
    if (closed[currentIndex]) continue;
    closed[currentIndex] = true;
    if (currentIndex === goalIndex) {
      var path = reconstructPath(cameFrom, goalIndex);
      return {
        path: path,
        cost: roundTo(gScore[goalIndex], 4),
        tiles: path.map(function (index) { return map.tiles[index]; }),
        steps: path.length - 1
      };
    }
    var currentTile = map.tiles[currentIndex];
    var currentCost = gScore[currentIndex];
    if (currentCost > limit) continue;
    if (respectZoc && currentIndex !== startIndex && isInZoc(map, currentTile, zoc) &&
        !opts.ignoreZoc && currentIndex !== goalIndex) {
      continue;
    }
    var entries = neighborEntries(map, currentTile.q, currentTile.r);
    for (var i = 0; i < entries.length; i++) {
      var entry = entries[i];
      if (closed[entry.index]) continue;
      if (opts.blocked && opts.blocked[entry.index] && entry.index !== goalIndex) continue;
      if (opts.avoidWater && isWaterTile(entry.tile)) continue;
      if (opts.avoidLand && isLandTile(entry.tile)) continue;
      var step = stepCost(map, currentTile, entry.tile, entry.direction, costFunction);
      if (!isFinite(step) || step < 0) continue;
      var tentative = currentCost + step;
      if (tentative > limit && entry.index !== goalIndex) continue;
      if (tentative > limit) continue;
      if (gScore[entry.index] === undefined || tentative < gScore[entry.index]) {
        gScore[entry.index] = tentative;
        cameFrom[entry.index] = currentIndex;
        var heuristic = hexDistance(entry.tile, goal) * 0.25;
        if (isInZoc(map, entry.tile, zoc)) heuristic += 0.01;
        open.push(entry.index, tentative + heuristic);
      }
    }
  }
  return null;
}
function findPathTiles(map, from, to, costFn, maxCost, options) {
  var result = findPath(map, from, to, costFn, maxCost, options);
  return result ? result.tiles : null;
}
function pathCost(map, path, costFn, options) {
  if (!path || path.length < 2) return 0;
  var costFunction = normalizeCostFunction(costFn, options || {});
  var total = 0;
  for (var i = 1; i < path.length; i++) {
    var fromTile = resolveTileRef(map, path[i - 1]);
    var toTile = resolveTileRef(map, path[i]);
    if (!fromTile || !toTile) return Infinity;
    var dir = hexDirectionBetween(fromTile, toTile);
    var step = stepCost(map, fromTile, toTile, dir, costFunction);
    if (!isFinite(step)) return Infinity;
    total += step;
  }
  return roundTo(total, 4);
}
function reachable(map, start, movementPoints, costFn, options) {
  var startTile = resolveTileRef(map, start);
  if (!startTile) return {};
  var opts = options || {};
  var costFunction = normalizeCostFunction(costFn, opts);
  var limit = isFiniteNumber(movementPoints) ? movementPoints : 2;
  var zoc = zocSetFromOptions(opts);
  var respectZoc = opts.respectZoc || opts.stopInZoc || Object.keys(zoc).length > 0;
  var startIndex = tileIndex(map, startTile);
  var dist = {};
  var cameFrom = {};
  dist[startIndex] = 0;
  cameFrom[startIndex] = -1;
  var open = new MinHeap();
  open.push(startIndex, 0);
  var closed = {};
  while (open.size()) {
    var currentIndex = open.pop();
    if (closed[currentIndex]) continue;
    closed[currentIndex] = true;
    var currentTile = map.tiles[currentIndex];
    var currentCost = dist[currentIndex];
    if (respectZoc && currentIndex !== startIndex && isInZoc(map, currentTile, zoc) &&
        !opts.ignoreZoc) {
      continue;
    }
    var entries = neighborEntries(map, currentTile.q, currentTile.r);
    for (var i = 0; i < entries.length; i++) {
      var entry = entries[i];
      if (opts.blocked && opts.blocked[entry.index]) continue;
      var step = stepCost(map, currentTile, entry.tile, entry.direction, costFunction);
      if (!isFinite(step) || step < 0) continue;
      var nextCost = currentCost + step;
      if (nextCost > limit + 1e-9) continue;
      if (dist[entry.index] === undefined || nextCost < dist[entry.index]) {
        dist[entry.index] = roundTo(nextCost, 4);
        cameFrom[entry.index] = currentIndex;
        open.push(entry.index, nextCost);
      }
    }
  }
  if (opts.withPaths) {
    var detailed = {};
    for (var key in dist) {
      detailed[key] = {
        index: Number(key),
        cost: dist[key],
        path: reconstructPath(cameFrom, Number(key)),
        tile: map.tiles[Number(key)]
      };
    }
    return detailed;
  }
  return dist;
}
function reachableList(map, start, movementPoints, costFn, options) {
  var dist = reachable(map, start, movementPoints, costFn, options);
  var list = [];
  for (var key in dist) {
    var index = Number(key);
    list.push({
      index: index,
      q: map.tiles[index].q,
      r: map.tiles[index].r,
      tile: map.tiles[index],
      cost: dist[key],
      remaining: roundTo(movementPoints - dist[key], 4)
    });
  }
  list.sort(function (a, b) { return a.cost - b.cost; });
  return list;
}
function movementRangePreview(map, unit, options) {
  var opts = options || {};
  var points = isFiniteNumber(unit && unit.movement) ? unit.movement
    : (isFiniteNumber(unit && unit.movementPoints) ? unit.movementPoints : 2);
  var costFn = defaultCostFunction(unit, opts.player);
  return reachableList(map, unit, points, costFn, opts);
}
function bfsDistances(map, start, predicate, maxDistance) {
  var startTile = resolveTileRef(map, start);
  if (!startTile) return {};
  var limit = isFiniteNumber(maxDistance) ? maxDistance : Infinity;
  var startIndex = tileIndex(map, startTile);
  var dist = {};
  dist[startIndex] = 0;
  var queue = [startIndex];
  var head = 0;
  while (head < queue.length) {
    var current = queue[head++];
    if (dist[current] >= limit) continue;
    var tile = map.tiles[current];
    var entries = neighborEntries(map, tile.q, tile.r);
    for (var i = 0; i < entries.length; i++) {
      if (dist[entries[i].index] !== undefined) continue;
      if (predicate && !predicate(entries[i].tile, tile)) continue;
      dist[entries[i].index] = dist[current] + 1;
      queue.push(entries[i].index);
    }
  }
  return dist;
}
function flowField(map, goals, costFn, options) {
  var opts = options || {};
  var costFunction = normalizeCostFunction(costFn, opts);
  var dist = {};
  var direction = {};
  var open = new MinHeap();
  var goalList = Array.isArray(goals) ? goals : [goals];
  for (var g = 0; g < goalList.length; g++) {
    var goalTile = resolveTileRef(map, goalList[g]);
    if (!goalTile) continue;
    var goalIndex = tileIndex(map, goalTile);
    dist[goalIndex] = 0;
    direction[goalIndex] = -1;
    open.push(goalIndex, 0);
  }
  var closed = {};
  while (open.size()) {
    var currentIndex = open.pop();
    if (closed[currentIndex]) continue;
    closed[currentIndex] = true;
    var currentTile = map.tiles[currentIndex];
    var entries = neighborEntries(map, currentTile.q, currentTile.r);
    for (var i = 0; i < entries.length; i++) {
      var entry = entries[i];
      var step = stepCost(map, entry.tile, currentTile, oppositeDirection(entry.direction), costFunction);
      if (!isFinite(step)) continue;
      var next = dist[currentIndex] + step;
      if (dist[entry.index] === undefined || next < dist[entry.index]) {
        dist[entry.index] = roundTo(next, 4);
        direction[entry.index] = oppositeDirection(entry.direction);
        open.push(entry.index, next);
      }
    }
  }
  return { distances: dist, directions: direction };
}
function followFlowField(map, start, field, maxSteps) {
  var tile = resolveTileRef(map, start);
  if (!tile || !field) return [];
  var path = [tileIndex(map, tile)];
  var seen = {};
  seen[path[0]] = true;
  var limit = maxSteps || map.tiles.length;
  for (var i = 0; i < limit; i++) {
    var current = map.tiles[path[path.length - 1]];
    var dir = field.directions[path[path.length - 1]];
    if (dir === undefined || dir < 0) break;
    var next = tileAt(map, hexNeighbor(current, dir));
    if (!next) break;
    var nextIndex = tileIndex(map, next);
    if (seen[nextIndex]) break;
    seen[nextIndex] = true;
    path.push(nextIndex);
  }
  return path;
}
function canReach(map, from, to, costFn, maxCost, options) {
  return !!findPath(map, from, to, costFn, maxCost, options);
}
function shortestLandPath(map, from, to) {
  return findPath(map, from, to, function (fromTile, toTile) {
    if (!isLandTile(toTile) || toTile.terrain === 'mountain') return Infinity;
    return movementCost(toTile, 'land', null, fromTile);
  });
}
function shortestSeaPath(map, from, to) {
  return findPath(map, from, to, function (fromTile, toTile) {
    if (!isWaterTile(toTile)) return Infinity;
    return movementCost(toTile, 'naval', null, fromTile);
  });
}

/* ---------- 戰爭迷霧與視野 ---------- */

function ensureVisibility(game, playerId) {
  if (!game.visibility) game.visibility = {};
  var map = game.map;
  var size = map ? map.tiles.length : 0;
  var existing = game.visibility[playerId];
  if (!existing || !existing.explored || existing.explored.length !== size) {
    var explored = existing && existing.explored ? existing.explored.slice(0, size) : [];
    while (explored.length < size) explored.push(false);
    game.visibility[playerId] = {
      explored: explored,
      visible: new Array(size).fill(false)
    };
  }
  return game.visibility[playerId];
}
function blocksSight(tile, observerTile) {
  if (!tile) return false;
  if (tile.terrain === 'mountain' || tile.feature === 'volcano') return true;
  if ((tile.feature === 'forest' || tile.feature === 'rainforest') &&
      !(observerTile && observerTile.hills)) return true;
  if (tile.hills && observerTile && !observerTile.hills &&
      observerTile.terrain !== 'mountain') return true;
  return false;
}
function hasLineOfSight(map, from, to, options) {
  var start = resolveTileRef(map, from);
  var goal = resolveTileRef(map, to);
  if (!start || !goal) return false;
  var opts = options || {};
  var dist = hexDistance(start, goal);
  var maxRange = isFiniteNumber(opts.range) ? opts.range : sightRangeFor(start, opts.unit);
  if (dist > maxRange) return false;
  if (dist <= 1) return true;
  var interior = hexLineInterior(start, goal);
  for (var i = 0; i < interior.length; i++) {
    var tile = tileAt(map, interior[i].q, interior[i].r);
    if (!tile) return false;
    if (blocksSight(tile, start)) {
      if (tile.terrain === 'mountain' && goal.terrain === 'mountain') continue;
      return false;
    }
  }
  if (goal.feature === 'forest' || goal.feature === 'rainforest') {
    if (dist > 2 && !(start.hills || start.terrain === 'mountain')) return false;
  }
  return true;
}
function visibleTilesFrom(map, observer, range, unit) {
  var tile = resolveTileRef(map, observer);
  if (!tile) return [];
  var sight = isFiniteNumber(range) ? range : sightRangeFor(tile, unit || observer);
  var candidates = tilesInRange(map, tile, sight);
  var visible = [];
  for (var i = 0; i < candidates.length; i++) {
    if (hasLineOfSight(map, tile, candidates[i], { range: sight, unit: unit || observer })) {
      visible.push(candidates[i]);
    }
  }
  return visible;
}
function entitiesForPlayer(game, playerId) {
  var entities = [];
  var cities = game.cities || [];
  var units = game.units || [];
  var i;
  for (i = 0; i < cities.length; i++) {
    var city = cities[i];
    var cityOwner = city.owner !== undefined ? city.owner : city.playerId;
    if (cityOwner === playerId) {
      entities.push({ entity: city, kind: 'city', sight: 3 });
    }
  }
  for (i = 0; i < units.length; i++) {
    var unit = units[i];
    var unitOwner = unit.owner !== undefined ? unit.owner : unit.playerId;
    if (unitOwner === playerId) {
      entities.push({ entity: unit, kind: 'unit', sight: null });
    }
  }
  if (game.players && game.players[playerId]) {
    var player = game.players[playerId];
    if (Array.isArray(player.cities)) {
      for (i = 0; i < player.cities.length; i++) {
        if (typeof player.cities[i] === 'object') {
          entities.push({ entity: player.cities[i], kind: 'city', sight: 3 });
        }
      }
    }
    if (Array.isArray(player.units)) {
      for (i = 0; i < player.units.length; i++) {
        if (typeof player.units[i] === 'object') {
          entities.push({ entity: player.units[i], kind: 'unit', sight: null });
        }
      }
    }
  }
  return entities;
}
function computeVisibility(game, playerId, options) {
  if (!game || !game.map) return null;
  var map = game.map;
  var visibility = ensureVisibility(game, playerId);
  var i;
  for (i = 0; i < visibility.visible.length; i++) visibility.visible[i] = false;
  var entities = entitiesForPlayer(game, playerId);
  var opts = options || {};
  if (opts.revealAll) {
    for (i = 0; i < visibility.visible.length; i++) {
      visibility.visible[i] = true;
      visibility.explored[i] = true;
    }
    return visibility;
  }
  for (var e = 0; e < entities.length; e++) {
    var item = entities[e];
    var observerTile = resolveTileRef(map, item.entity);
    if (!observerTile) continue;
    var range;
    if (item.kind === 'city') {
      range = 3;
      if (item.entity.walls || item.entity.hasWalls) range += 0;
      if (observerTile.hills) range += 1;
    } else {
      range = sightRangeFor(observerTile, item.entity);
    }
    if (opts.sightBonus) range += opts.sightBonus;
    var visible = visibleTilesFrom(map, observerTile, range, item.entity);
    for (var v = 0; v < visible.length; v++) {
      var index = tileIndex(map, visible[v]);
      visibility.visible[index] = true;
      visibility.explored[index] = true;
    }
    var ownTerritory = tilesInRange(map, observerTile, item.kind === 'city' ? 2 : 0);
    for (var t = 0; t < ownTerritory.length; t++) {
      if (ownTerritory[t].owner === playerId) {
        var territoryIndex = tileIndex(map, ownTerritory[t]);
        visibility.explored[territoryIndex] = true;
      }
    }
  }
  if (opts.exploreStart && map.startPositions) {
    for (var s = 0; s < map.startPositions.length; s++) {
      var around = tilesInRange(map, map.startPositions[s], 2);
      for (var a = 0; a < around.length; a++) {
        visibility.explored[tileIndex(map, around[a])] = true;
      }
    }
  }
  visibility.visibleCount = visibility.visible.filter(Boolean).length;
  visibility.exploredCount = visibility.explored.filter(Boolean).length;
  visibility.exploredRatio = map.tiles.length
    ? roundTo(visibility.exploredCount / map.tiles.length, 4) : 0;
  return visibility;
}
function updateVisibility(game, playerId, options) {
  return computeVisibility(game, playerId, options);
}
function revealAround(game, playerId, center, radius) {
  if (!game || !game.map) return null;
  var visibility = ensureVisibility(game, playerId);
  var tiles = tilesInRange(game.map, center, radius || 2);
  for (var i = 0; i < tiles.length; i++) {
    var index = tileIndex(game.map, tiles[i]);
    visibility.explored[index] = true;
    visibility.visible[index] = true;
  }
  return visibility;
}
function revealTile(game, playerId, tileRef) {
  var tile = resolveTileRef(game.map, tileRef);
  if (!tile) return false;
  var visibility = ensureVisibility(game, playerId);
  var index = tileIndex(game.map, tile);
  visibility.explored[index] = true;
  visibility.visible[index] = true;
  return true;
}
function isVisibleTo(game, playerId, tileRef) {
  if (!game || !game.map || !game.visibility || !game.visibility[playerId]) return false;
  var tile = resolveTileRef(game.map, tileRef);
  if (!tile) return false;
  return !!game.visibility[playerId].visible[tileIndex(game.map, tile)];
}
function isExploredBy(game, playerId, tileRef) {
  if (!game || !game.map || !game.visibility || !game.visibility[playerId]) return false;
  var tile = resolveTileRef(game.map, tileRef);
  if (!tile) return false;
  return !!game.visibility[playerId].explored[tileIndex(game.map, tile)];
}
function fogStateFor(game, playerId, tileRef) {
  if (isVisibleTo(game, playerId, tileRef)) return 'visible';
  if (isExploredBy(game, playerId, tileRef)) return 'explored';
  return 'hidden';
}
function fogStateName(state) {
  if (state === 'visible') return '可見';
  if (state === 'explored') return '已探索';
  return '未探索';
}


/* ---------- 領土、邊界擴張與區域相鄰 ---------- */

function cityCenterTile(map, city) {
  return resolveTileRef(map, city);
}
function tilesWithinCityRange(map, city, radius) {
  var center = cityCenterTile(map, city);
  if (!center) return [];
  return tilesInRange(map, center, radius === undefined ? 3 : radius);
}
function workableTilesForCity(map, city, radius) {
  var center = cityCenterTile(map, city);
  if (!center) return [];
  var owner = city.owner !== undefined ? city.owner : city.playerId;
  return tilesWithinCityRange(map, city, radius === undefined ? 3 : radius)
    .filter(function (tile) {
      if (hexEquals(tile, center)) return false;
      if (!isWorkableTile(tile)) return false;
      if (owner !== undefined && tile.owner !== null && tile.owner !== undefined &&
          tile.owner !== owner) return false;
      if (city.id !== undefined && tile.cityId !== null && tile.cityId !== undefined &&
          tile.cityId !== city.id) return false;
      return true;
    });
}
function claimTiles(map, city, tiles) {
  var owner = city && city.owner !== undefined ? city.owner
    : (city && city.playerId !== undefined ? city.playerId : city);
  var cityId = city && typeof city === 'object' ? city.id : null;
  var claimed = [];
  var list = Array.isArray(tiles) ? tiles : [tiles];
  for (var i = 0; i < list.length; i++) {
    var tile = resolveTileRef(map, list[i]);
    if (!tile) continue;
    tile.owner = owner;
    if (cityId !== null && cityId !== undefined) tile.cityId = cityId;
    claimed.push(tile);
  }
  return claimed;
}
function claimInitialTerritory(map, city, radius) {
  var center = cityCenterTile(map, city);
  if (!center) return [];
  var tiles = tilesInRange(map, center, radius === undefined ? 1 : radius);
  var claimable = tiles.filter(function (tile) {
    return tile.owner === null || tile.owner === undefined ||
      tile.owner === (city.owner !== undefined ? city.owner : city.playerId);
  });
  center.district = 'cityCenter';
  return claimTiles(map, city, claimable);
}
function borderCandidateScore(map, city, tile) {
  var center = cityCenterTile(map, city);
  if (!center || !tile) return -Infinity;
  var distance = hexDistance(center, tile);
  var score = tileYieldScore(tile) * 3;
  score += (map.fertilityComputed && tile.fertility > 0 ? tile.fertility : tileFertility(map, tile)) * 0.8;
  if (tile.resource) {
    var resource = resourceDefById(tile.resource);
    score += resource && resource.kind === 'luxury' ? 14
      : (resource && resource.kind === 'strategic' ? 12 : 7);
  }
  if (tile.wonder) score += 10;
  if (tile.river) score += 3;
  if (tile.hills) score += 2;
  if (tile.feature === 'forest') score += 1.5;
  if (tile.terrain === 'mountain') score += 1;
  if (tile.terrain === 'snow' || tile.terrain === 'desert') score -= 4;
  if (isWaterTile(tile)) score -= 2;
  var counts = adjacentCounts(map, tile);
  score += counts.sameOwner * 1.2;
  score -= distance * distance * 1.35;
  if (distance <= 2) score += 4;
  if (distance > 5) score -= 12;
  return roundTo(score, 3);
}
function tilePurchaseCost(map, city, tile, options) {
  var center = cityCenterTile(map, city);
  if (!center || !tile) return Infinity;
  var opts = options || {};
  var distance = hexDistance(center, tile);
  if (distance > 3 && !opts.allowFar) return Infinity;
  var base = 40 + Math.max(0, distance - 1) * 35;
  var yieldValue = tileYieldScore(tile);
  base += Math.round(yieldValue * 6);
  if (tile.resource) base += 25;
  if (tile.wonder) base += 40;
  if (tile.hills) base += 8;
  if (opts.discount) base = Math.round(base * (1 - clamp01(opts.discount)));
  if (opts.era) base += Math.max(0, opts.era) * 8;
  return Math.max(25, Math.round(base));
}
function borderExpansionCandidates(map, city, options) {
  var opts = options || {};
  var center = cityCenterTile(map, city);
  if (!center) return [];
  var owner = city.owner !== undefined ? city.owner : city.playerId;
  var radius = opts.radius || 5;
  var candidates = tilesInRange(map, center, radius).filter(function (tile) {
    if (tile.owner !== null && tile.owner !== undefined) return false;
    var adjacentOwned = countAdjacent(map, tile, function (n) {
      return n.owner === owner && (city.id === undefined || n.cityId === city.id || n.cityId === null);
    });
    return adjacentOwned > 0 || hexDistance(center, tile) <= 1;
  });
  return candidates.map(function (tile) {
    return {
      tile: tile,
      index: tileIndex(map, tile),
      q: tile.q,
      r: tile.r,
      distance: hexDistance(center, tile),
      score: borderCandidateScore(map, city, tile),
      purchaseCost: tilePurchaseCost(map, city, tile, opts)
    };
  }).sort(function (a, b) { return b.score - a.score; });
}
function expandBorders(map, city, count, options) {
  var claimed = [];
  var total = count || 1;
  for (var i = 0; i < total; i++) {
    var candidates = borderExpansionCandidates(map, city, options);
    if (!candidates.length) break;
    claimTiles(map, city, [candidates[0].tile]);
    claimed.push(candidates[0]);
  }
  return claimed;
}
function territoryTiles(map, playerId) {
  return map.tiles.filter(function (tile) { return tile.owner === playerId; });
}
function territoryStats(map, playerId) {
  var tiles = territoryTiles(map, playerId);
  var stats = {
    playerId: playerId, tiles: tiles.length, land: 0, water: 0,
    resources: 0, wonders: 0, districts: 0, improvements: 0,
    yields: emptyYields(), continents: {}
  };
  for (var i = 0; i < tiles.length; i++) {
    var tile = tiles[i];
    if (isLandTile(tile)) stats.land++;
    if (isWaterTile(tile)) stats.water++;
    if (tile.resource) stats.resources++;
    if (tile.wonder) stats.wonders++;
    if (tile.district) stats.districts++;
    if (tile.improvement) stats.improvements++;
    if (tile.continent >= 0) stats.continents[tile.continent] = true;
    addYields(stats.yields, tileYields(tile));
  }
  stats.continentCount = Object.keys(stats.continents).length;
  return stats;
}
function borderTiles(map, playerId) {
  var result = [];
  for (var i = 0; i < map.tiles.length; i++) {
    var tile = map.tiles[i];
    if (tile.owner !== playerId) continue;
    var foreign = countAdjacent(map, tile, function (n) {
      return n.owner !== playerId;
    });
    var edge = neighborsOf(map, tile.q, tile.r).length < 6;
    if (foreign > 0 || edge) result.push(tile);
  }
  return result;
}
function districtAdjacency(map, tile, district) {
  if (!tile) return { total: 0, details: [] };
  var type = district || tile.district;
  var neighbors = neighborsOf(map, tile.q, tile.r);
  var counts = adjacentCounts(map, tile);
  var details = [];
  var total = 0;
  function add(amount, label) {
    if (amount) {
      total += amount;
      details.push({ amount: roundTo(amount, 2), label: label });
    }
  }
  var i;
  var districtNeighbors = 0;
  var cityCenterAdjacent = false;
  for (i = 0; i < neighbors.length; i++) {
    if (neighbors[i].district && neighbors[i].district !== 'cityCenter') districtNeighbors++;
    if (neighbors[i].district === 'cityCenter') cityCenterAdjacent = true;
  }
  if (type === 'campus') {
    add(counts.mountain, '相鄰山脈');
    add(counts.rainforest * 0.5, '相鄰雨林');
    add(counts.geothermal * 2, '相鄰地熱裂縫');
    add(counts.reef, '相鄰礁石');
    add(Math.floor(districtNeighbors / 2) * 0.5, '相鄰區域');
  } else if (type === 'holySite') {
    add(counts.mountain, '相鄰山脈');
    add(counts.forest * 0.5, '相鄰森林');
    add(counts.wonder * 2, '相鄰自然奇觀');
    add(Math.floor(districtNeighbors / 2) * 0.5, '相鄰區域');
  } else if (type === 'theaterSquare') {
    add(counts.wonder * 2, '相鄰自然奇觀');
    for (i = 0; i < neighbors.length; i++) {
      if (neighbors[i].district === 'entertainmentComplex' ||
          neighbors[i].district === 'waterPark') add(2, '相鄰娛樂區');
    }
    add(Math.floor(districtNeighbors / 2) * 0.5, '相鄰區域');
  } else if (type === 'commercialHub') {
    if (tile.river) add(2, '河流');
    for (i = 0; i < neighbors.length; i++) {
      if (neighbors[i].district === 'harbor') add(2, '相鄰港口');
    }
    add(Math.floor(districtNeighbors / 2) * 0.5, '相鄰區域');
  } else if (type === 'harbor') {
    if (cityCenterAdjacent) add(2, '相鄰市中心');
    add(counts.resource * 0.5, '相鄰海產資源');
    add(Math.floor(districtNeighbors / 2) * 0.5, '相鄰區域');
  } else if (type === 'industrialZone') {
    for (i = 0; i < neighbors.length; i++) {
      var n = neighbors[i];
      if (n.improvement === 'mine' || n.improvement === 'quarry') add(1, '相鄰礦場／採石場');
      if (n.district === 'aqueduct' || n.district === 'dam' || n.district === 'canal') {
        add(2, '相鄰水利設施');
      }
      if (n.resource) {
        var resource = resourceDefById(n.resource);
        if (resource && resource.kind === 'strategic') add(1, '相鄰戰略資源');
      }
    }
    add(Math.floor(districtNeighbors / 2) * 0.5, '相鄰區域');
  } else if (type === 'preserve') {
    add(calculateAppeal(map, tile) >= 4 ? 2 : (calculateAppeal(map, tile) >= 2 ? 1 : 0), '魅力');
  } else if (type === 'encampment' || type === 'aerodrome' || type === 'spaceport') {
    add(0, '無標準相鄰加成');
  } else {
    add(Math.floor(districtNeighbors / 2) * 0.5, '相鄰區域');
  }
  return {
    district: type,
    districtName: DISTRICT_NAMES[type] || type,
    total: Math.floor(total),
    rawTotal: roundTo(total, 2),
    details: details
  };
}
function bestDistrictTiles(map, city, district, radius) {
  var tiles = tilesWithinCityRange(map, city, radius || 3);
  var owner = city.owner !== undefined ? city.owner : city.playerId;
  return tiles.filter(function (tile) {
    if (tile.district) return false;
    if (tile.wonder) return false;
    if (tile.terrain === 'mountain') return false;
    if (district === 'harbor' || district === 'waterPark') {
      return tile.terrain === 'coast';
    }
    if (!isLandTile(tile)) return false;
    if (owner !== undefined && tile.owner !== null && tile.owner !== undefined &&
        tile.owner !== owner) return false;
    return true;
  }).map(function (tile) {
    var adjacency = districtAdjacency(map, tile, district);
    return {
      tile: tile, index: tileIndex(map, tile),
      adjacency: adjacency.total, details: adjacency.details,
      score: adjacency.total * 4 - tileYieldScore(tile)
    };
  }).sort(function (a, b) { return b.score - a.score; });
}
function canPlaceDistrict(map, city, tile, district) {
  if (!tile) return { ok: false, reason: '地格不存在' };
  if (tile.district) return { ok: false, reason: '已有區域' };
  if (tile.wonder) return { ok: false, reason: '自然奇觀不可建造' };
  if (tile.terrain === 'mountain') return { ok: false, reason: '山脈不可建造' };
  if (tile.feature === 'volcano' || tile.feature === 'ice') {
    return { ok: false, reason: '危險地貌不可建造' };
  }
  var center = cityCenterTile(map, city);
  if (center && hexDistance(center, tile) > 3 && district !== 'aqueduct' && district !== 'dam') {
    return { ok: false, reason: '超出城市三格範圍' };
  }
  if ((district === 'harbor' || district === 'waterPark') && tile.terrain !== 'coast') {
    return { ok: false, reason: '必須建於海岸' };
  }
  if (district !== 'harbor' && district !== 'waterPark' && district !== 'canal' &&
      !isLandTile(tile)) {
    return { ok: false, reason: '必須建於陸地' };
  }
  if (district === 'aqueduct') {
    var nearWater = tile.river || countAdjacent(map, tile, function (n) {
      return n.terrain === 'mountain' || n.river || n.feature === 'oasis';
    }) > 0;
    if (!nearWater) return { ok: false, reason: '水渠需鄰近河流、山脈或綠洲' };
  }
  if (district === 'dam' && !tile.river) return { ok: false, reason: '水壩需建於河流氾濫平原' };
  if (district === 'neighborhood' && calculateAppeal(map, tile) < 0) {
    return { ok: false, reason: '住宅區需要非負魅力' };
  }
  return { ok: true, reason: '可建造', adjacency: districtAdjacency(map, tile, district) };
}
function canPlaceImprovement(map, tile, improvement) {
  if (!tile) return { ok: false, reason: '地格不存在' };
  if (tile.district) return { ok: false, reason: '區域地格不可改良' };
  if (tile.wonder) return { ok: false, reason: '自然奇觀不可改良' };
  var rules = {
    farm: function () {
      return isLandTile(tile) && !tile.hills &&
        ['grassland', 'plains', 'desert', 'tundra'].indexOf(tile.terrain) >= 0 &&
        tile.feature !== 'forest' && tile.feature !== 'rainforest' && tile.feature !== 'marsh';
    },
    mine: function () { return tile.hills || !!tile.resource; },
    quarry: function () { return tile.resource === 'stone' || tile.resource === 'gypsum' || tile.resource === 'marble'; },
    plantation: function () {
      return ['silk', 'spices', 'sugar', 'cotton', 'tea', 'coffee', 'wine', 'incense', 'tobacco'].indexOf(tile.resource) >= 0;
    },
    camp: function () {
      return ['deer', 'ivory', 'furs', 'truffles', 'honey'].indexOf(tile.resource) >= 0;
    },
    pasture: function () {
      return ['cattle', 'sheep', 'horses'].indexOf(tile.resource) >= 0;
    },
    fishingBoats: function () {
      return isWaterTile(tile) && ['fish', 'crab', 'pearls', 'whales', 'turtles', 'amber'].indexOf(tile.resource) >= 0;
    },
    lumberMill: function () { return tile.feature === 'forest' || tile.feature === 'rainforest'; },
    oilWell: function () { return tile.resource === 'oil' && isLandTile(tile); },
    offshorePlatform: function () { return tile.resource === 'oil' && isWaterTile(tile); },
    seasideResort: function () {
      return isCoastalTile(map, tile) && isLandTile(tile) && calculateAppeal(map, tile) >= 4;
    },
    skiResort: function () { return tile.terrain === 'mountain' || tile.hills; },
    geothermalPlant: function () { return tile.feature === 'geothermal'; },
    windFarm: function () { return tile.hills && !tile.feature; },
    solarFarm: function () { return tile.terrain === 'desert' && !tile.feature; },
    fishery: function () { return tile.terrain === 'coast'; },
    fort: function () { return isLandTile(tile); },
    airstrip: function () { return isLandTile(tile) && !tile.hills && !tile.feature; }
  };
  if (!rules[improvement]) return { ok: true, reason: '無特殊限制' };
  return rules[improvement]()
    ? { ok: true, reason: '可建造' }
    : { ok: false, reason: '地形或資源不符合改良設施需求' };
}
function settlementSuitability(map, tile, existingCities, options) {
  if (!tile) return { score: -Infinity, reasons: ['地圖之外'] };
  var opts = options || {};
  var reasons = [];
  var score = startPositionScore(map, tile, opts.bias);
  if (tile.terrain === 'mountain') reasons.push('山脈不可定居');
  if (isWaterTile(tile)) reasons.push('水域不可定居');
  if (hasFreshWater(map, tile)) reasons.push('淡水充足，住房上限較高');
  else if (isCoastalTile(map, tile)) reasons.push('沿海定居，可發展港口');
  else reasons.push('缺乏淡水，住房受限');
  if (tile.hills) reasons.push('丘陵市中心生產力較佳');
  var counts = adjacentCounts(map, tile);
  if (counts.resource > 0) reasons.push('周邊有 ' + counts.resource + ' 處資源');
  if (counts.mountain > 0) reasons.push('鄰近山脈，適合學院與聖地');
  if (counts.wonder > 0) reasons.push('鄰近自然奇觀');
  var cities = existingCities || [];
  var nearestCity = Infinity;
  for (var i = 0; i < cities.length; i++) {
    var cityTile = resolveTileRef(map, cities[i]);
    if (cityTile) nearestCity = Math.min(nearestCity, hexDistance(tile, cityTile));
  }
  if (nearestCity < 4) {
    score -= 30;
    reasons.push('距離既有城市過近');
  } else if (nearestCity < 6) {
    score -= 6;
    reasons.push('與既有城市範圍重疊較多');
  }
  return {
    score: roundTo(score, 3),
    canSettle: isLandTile(tile) && tile.terrain !== 'mountain' &&
      tile.feature !== 'volcano' && nearestCity >= 4,
    freshWater: hasFreshWater(map, tile),
    coastal: isCoastalTile(map, tile),
    nearestCityDistance: nearestCity === Infinity ? null : nearestCity,
    reasons: reasons
  };
}
function bestSettlementTiles(map, existingCities, count, options) {
  var opts = options || {};
  var results = [];
  for (var i = 0; i < map.tiles.length; i++) {
    var tile = map.tiles[i];
    if (!isLandTile(tile) || tile.terrain === 'mountain' || tile.owner !== null && tile.owner !== undefined) continue;
    var suitability = settlementSuitability(map, tile, existingCities, opts);
    if (!suitability.canSettle || suitability.score < 0) continue;
    results.push({
      tile: tile, index: i, q: tile.q, r: tile.r,
      score: suitability.score, reasons: suitability.reasons,
      freshWater: suitability.freshWater, coastal: suitability.coastal
    });
  }
  results.sort(function (a, b) { return b.score - a.score; });
  var selected = [];
  var spacing = opts.spacing || 5;
  for (var j = 0; j < results.length && selected.length < (count || 10); j++) {
    var tooClose = selected.some(function (item) {
      return hexDistance(item, results[j]) < spacing;
    });
    if (!tooClose) selected.push(results[j]);
  }
  return selected;
}

/* ---------- 地圖分析與小地圖 ---------- */

function mapStats(map) {
  var stats = {
    w: map.w, h: map.h, totalTiles: map.tiles.length,
    land: 0, water: 0, coast: 0, ocean: 0, hills: 0, mountains: 0,
    rivers: 0, resources: 0, wonders: 0, forests: 0,
    terrainCounts: {}, featureCounts: {}, resourceCounts: {},
    resourceKindCounts: { bonus: 0, strategic: 0, luxury: 0 },
    continentCount: map.continents ? map.continents.length : 0,
    largestContinent: 0
  };
  TERRAIN_IDS.forEach(function (id) { stats.terrainCounts[id] = 0; });
  FEATURE_IDS.forEach(function (id) { stats.featureCounts[id] = 0; });
  for (var i = 0; i < map.tiles.length; i++) {
    var tile = map.tiles[i];
    stats.terrainCounts[tile.terrain] = (stats.terrainCounts[tile.terrain] || 0) + 1;
    if (tile.feature) stats.featureCounts[tile.feature] = (stats.featureCounts[tile.feature] || 0) + 1;
    if (isLandTile(tile)) stats.land++;
    if (isWaterTile(tile)) stats.water++;
    if (tile.terrain === 'coast') stats.coast++;
    if (tile.terrain === 'ocean') stats.ocean++;
    if (tile.hills) stats.hills++;
    if (tile.terrain === 'mountain') stats.mountains++;
    if (tile.river) stats.rivers++;
    if (tile.feature === 'forest' || tile.feature === 'rainforest') stats.forests++;
    if (tile.wonder) stats.wonders++;
    if (tile.resource) {
      stats.resources++;
      stats.resourceCounts[tile.resource] = (stats.resourceCounts[tile.resource] || 0) + 1;
      var resource = resourceDefById(tile.resource);
      if (resource) stats.resourceKindCounts[resource.kind]++;
    }
  }
  if (map.continents) {
    for (var c = 0; c < map.continents.length; c++) {
      stats.largestContinent = Math.max(stats.largestContinent, map.continents[c].size);
    }
  }
  stats.landRatio = roundTo(stats.land / Math.max(1, stats.totalTiles), 4);
  stats.waterRatio = roundTo(stats.water / Math.max(1, stats.totalTiles), 4);
  stats.resourceDensity = roundTo(stats.resources / Math.max(1, stats.totalTiles), 4);
  return stats;
}
function landmassStats(map) {
  var continents = map.continents && map.continents.length ? map.continents : labelContinents(map);
  return continents.map(function (continent) {
    var fertile = 0;
    var resources = 0;
    var freshWater = 0;
    for (var i = 0; i < continent.tiles.length; i++) {
      var tile = map.tiles[continent.tiles[i]];
      if (tile.fertility >= 8) fertile++;
      if (tile.resource) resources++;
      if (hasFreshWater(map, tile)) freshWater++;
    }
    return {
      id: continent.id,
      name: continent.name,
      size: continent.size,
      label: continent.label,
      center: continent.center,
      bounds: continent.bounds,
      coastalRatio: roundTo(continent.coastalRatio, 3),
      fertileTiles: fertile,
      resources: resources,
      freshWaterTiles: freshWater,
      terrainCounts: continent.terrainCounts
    };
  });
}
function oceanBasinStats(map) {
  var visited = new Array(map.tiles.length);
  var basins = [];
  for (var i = 0; i < map.tiles.length; i++) {
    if (visited[i] || !isWaterTile(map.tiles[i])) continue;
    var component = floodFillIndices(map, i, function (tile) { return isWaterTile(tile); });
    for (var j = 0; j < component.length; j++) visited[component[j]] = true;
    var coastTiles = 0;
    for (var k = 0; k < component.length; k++) {
      if (map.tiles[component[k]].terrain === 'coast') coastTiles++;
    }
    basins.push({
      id: basins.length,
      size: component.length,
      coastTiles: coastTiles,
      tiles: component,
      name: component.length > 180 ? '大洋' : (component.length > 45 ? '海域' : '海灣')
    });
  }
  basins.sort(function (a, b) { return b.size - a.size; });
  return basins;
}
function findChokepoints(map, options) {
  var opts = options || {};
  var radius = opts.radius || 4;
  var results = [];
  for (var i = 0; i < map.tiles.length; i++) {
    var tile = map.tiles[i];
    if (!isLandTile(tile) || tile.terrain === 'mountain') continue;
    var landNeighbors = neighborsOf(map, tile.q, tile.r).filter(function (n) {
      return isLandTile(n) && n.terrain !== 'mountain';
    });
    if (landNeighbors.length < 2) continue;
    var first = landNeighbors[0];
    var reachableWithout = bfsDistances(map, first, function (candidate) {
      return isLandTile(candidate) && candidate.terrain !== 'mountain' &&
        !(candidate.q === tile.q && candidate.r === tile.r) &&
        hexDistance(candidate, tile) <= radius;
    }, radius * 2);
    var disconnected = 0;
    for (var j = 1; j < landNeighbors.length; j++) {
      if (reachableWithout[tileIndex(map, landNeighbors[j])] === undefined) disconnected++;
    }
    var waterNeighbors = countAdjacent(map, tile, function (n) { return isWaterTile(n); });
    var mountainNeighbors = countAdjacent(map, tile, function (n) {
      return n.terrain === 'mountain';
    });
    var score = disconnected * 3 + waterNeighbors * 0.7 + mountainNeighbors * 0.9;
    if (disconnected > 0 || (waterNeighbors >= 3 && landNeighbors.length <= 3)) {
      results.push({
        tile: tile, index: i, q: tile.q, r: tile.r,
        score: roundTo(score, 2),
        disconnectedNeighbors: disconnected,
        landNeighbors: landNeighbors.length,
        waterNeighbors: waterNeighbors,
        mountainNeighbors: mountainNeighbors,
        label: waterNeighbors >= 3 ? '地峽要道' : '山口要道'
      });
    }
  }
  results.sort(function (a, b) { return b.score - a.score; });
  return results.slice(0, opts.limit || 40);
}
function minimapData(map, visibility, options) {
  var opts = options || {};
  var ownerColors = opts.ownerColors || {};
  var cells = new Array(map.tiles.length);
  for (var i = 0; i < map.tiles.length; i++) {
    var tile = map.tiles[i];
    var state = 'visible';
    if (visibility) {
      if (visibility.visible && visibility.visible[i]) state = 'visible';
      else if (visibility.explored && visibility.explored[i]) state = 'explored';
      else state = 'hidden';
    }
    var color = TERRAIN_COLORS[tile.terrain] || '#888888';
    if (tile.feature && FEATURE_COLORS[tile.feature] && opts.showFeatures !== false) {
      color = FEATURE_COLORS[tile.feature];
    }
    if (tile.hills && tile.terrain !== 'mountain') color = '#8a7a5a';
    if (tile.wonder) color = '#f2c14e';
    if (tile.owner !== null && tile.owner !== undefined && ownerColors[tile.owner]) {
      color = ownerColors[tile.owner];
    }
    if (state === 'hidden') color = '#10131a';
    else if (state === 'explored') color = shadeColor(color, 0.55);
    cells[i] = {
      q: tile.q, r: tile.r, index: i,
      terrain: tile.terrain, feature: tile.feature,
      owner: tile.owner, wonder: tile.wonder,
      river: tile.river, color: color, fog: state
    };
  }
  return {
    w: map.w, h: map.h, cells: cells,
    legend: minimapLegend(),
    continents: (map.continents || []).map(function (continent) {
      return { id: continent.id, name: continent.name, center: continent.center, size: continent.size };
    })
  };
}
function minimapLegend() {
  var legend = [];
  TERRAIN_IDS.forEach(function (id) {
    legend.push({ id: id, name: TERRAIN_NAMES[id], color: TERRAIN_COLORS[id], kind: 'terrain' });
  });
  FEATURE_IDS.forEach(function (id) {
    legend.push({ id: id, name: FEATURE_NAMES[id], color: FEATURE_COLORS[id], kind: 'feature' });
  });
  legend.push({ id: 'wonder', name: '自然奇觀', color: '#f2c14e', kind: 'wonder' });
  legend.push({ id: 'hidden', name: '未探索', color: '#10131a', kind: 'fog' });
  return legend;
}
function shadeColor(hex, factor) {
  var value = String(hex || '#888888').replace('#', '');
  if (value.length !== 6) return hex;
  var channels = [0, 2, 4].map(function (offset) {
    var channel = parseInt(value.slice(offset, offset + 2), 16);
    return clamp(Math.round(channel * factor), 0, 255);
  });
  return '#' + channels.map(function (channel) {
    return ('0' + channel.toString(16)).slice(-2);
  }).join('');
}
function asciiMap(map, options) {
  var opts = options || {};
  var symbols = {
    ocean: '~', coast: '.', grassland: 'g', plains: 'p',
    desert: 'd', tundra: 't', snow: 's', mountain: '^'
  };
  var lines = [];
  for (var r = 0; r < map.h; r++) {
    var line = r % 2 ? ' ' : '';
    for (var q = 0; q < map.w; q++) {
      var tile = tileAt(map, q, r);
      var symbol = symbols[tile.terrain] || '?';
      if (tile.wonder) symbol = '*';
      else if (tile.feature === 'forest') symbol = 'F';
      else if (tile.feature === 'rainforest') symbol = 'J';
      else if (tile.feature === 'volcano') symbol = 'V';
      else if (tile.river && opts.showRivers) symbol = 'r';
      else if (tile.resource && opts.showResources) symbol = 'x';
      line += symbol + ' ';
    }
    lines.push(line.replace(/\s+$/, ''));
  }
  return lines.join('\n');
}


/* ---------- 氣候、洪水、火山與自然事件輔助 ---------- */

function climateZone(tile) {
  if (!tile) return 'temperate';
  if (isWaterTile(tile)) {
    if (tile.feature === 'ice') return 'polar';
    return tile.temperature > 0.68 ? 'tropical' : 'oceanic';
  }
  if (tile.temperature < 0.12) return 'polar';
  if (tile.temperature < 0.28) return 'subarctic';
  if (tile.moisture < 0.30 && tile.temperature > 0.48) return 'arid';
  if (tile.temperature > 0.72) return 'tropical';
  if (tile.temperature > 0.56) return 'subtropical';
  return 'temperate';
}
function climateZoneName(tileOrZone) {
  var zone = typeof tileOrZone === 'string' ? tileOrZone : climateZone(tileOrZone);
  return CLIMATE_NAMES[zone] || '溫帶';
}
function climateSummary(map) {
  var counts = {};
  for (var i = 0; i < map.tiles.length; i++) {
    var zone = climateZone(map.tiles[i]);
    counts[zone] = (counts[zone] || 0) + 1;
  }
  return Object.keys(counts).map(function (zone) {
    return {
      zone: zone,
      name: CLIMATE_NAMES[zone],
      tiles: counts[zone],
      ratio: roundTo(counts[zone] / map.tiles.length, 4)
    };
  }).sort(function (a, b) { return b.tiles - a.tiles; });
}
function floodRisk(map, tile) {
  if (!tile || !tile.river || !isLandTile(tile)) return 0;
  var risk = 0.08;
  if (tile.feature === 'floodplains') risk += 0.24;
  if (tile.moisture > 0.65) risk += 0.12;
  if (tile.temperature > 0.65) risk += 0.05;
  if (!tile.hills) risk += 0.06;
  if (tile.district === 'dam') risk -= 0.28;
  var neighbors = neighborsOf(map, tile.q, tile.r);
  for (var i = 0; i < neighbors.length; i++) {
    if (neighbors[i].district === 'dam') risk -= 0.18;
    if (neighbors[i].feature === 'marsh') risk += 0.03;
  }
  return clamp01(risk);
}
function floodEffect(tile, severity) {
  var level = clamp(toInt(severity, 1), 1, 3);
  return {
    severity: level,
    label: ['輕微氾濫', '中度洪災', '嚴重洪災'][level - 1],
    populationLoss: level === 3 ? 1 : 0,
    pillageChance: [0.25, 0.55, 0.85][level - 1],
    fertilityBonus: level,
    description: '洪水沖毀部分設施，但退去後留下肥沃淤泥。'
  };
}
function rollFlood(map, tile, rng) {
  var random = rng || makeRng(tile ? tile.q * 1000 + tile.r : 1);
  var risk = floodRisk(map, tile);
  if (!rngChance(random, risk)) return null;
  var severity = random() < 0.18 ? 3 : (random() < 0.45 ? 2 : 1);
  var effect = floodEffect(tile, severity);
  effect.tile = tile;
  effect.risk = roundTo(risk, 4);
  if (tile.feature === 'floodplains') {
    tile.fertility = roundTo((tile.fertility || 0) + severity * 0.4, 3);
  }
  return effect;
}
function volcanoEruptionChance(map, tile, turnsSinceEruption) {
  if (!tile || tile.feature !== 'volcano') return 0;
  var base = 0.012;
  var quiet = isFiniteNumber(turnsSinceEruption) ? turnsSinceEruption : 20;
  base += clamp(quiet / 600, 0, 0.035);
  if (tile.temperature > 0.65) base += 0.004;
  var geothermal = countAdjacent(map, tile, function (n) {
    return n.feature === 'geothermal';
  });
  base += geothermal * 0.004;
  return clamp01(base);
}
function volcanoEffect(map, tile, severity) {
  var level = clamp(toInt(severity, 1), 1, 3);
  var affected = tilesInRange(map, tile, level === 3 ? 2 : 1).filter(function (candidate) {
    return !hexEquals(candidate, tile);
  });
  return {
    severity: level,
    label: ['火山噴發', '強烈噴發', '災難性噴發'][level - 1],
    affected: affected,
    pillageChance: [0.35, 0.65, 0.9][level - 1],
    fertilityBonus: level + 1,
    description: '火山灰覆蓋周邊土地，短期危險，長期提升肥沃度。'
  };
}
function rollVolcano(map, tile, rng, turnsSinceEruption) {
  var random = rng || makeRng(tile ? tile.r * 1000 + tile.q : 2);
  var chance = volcanoEruptionChance(map, tile, turnsSinceEruption);
  if (!rngChance(random, chance)) return null;
  var severity = random() < 0.12 ? 3 : (random() < 0.42 ? 2 : 1);
  var effect = volcanoEffect(map, tile, severity);
  effect.tile = tile;
  effect.chance = roundTo(chance, 4);
  for (var i = 0; i < effect.affected.length; i++) {
    var affected = effect.affected[i];
    if (isLandTile(affected)) {
      affected.fertility = roundTo((affected.fertility || 0) + severity * 0.35, 3);
    }
  }
  return effect;
}
function droughtRisk(tile) {
  if (!tile || !isLandTile(tile)) return 0;
  var risk = 0.03;
  if (tile.terrain === 'desert') risk += 0.22;
  if (tile.terrain === 'plains' && tile.moisture < 0.38) risk += 0.12;
  if (tile.temperature > 0.72) risk += 0.08;
  if (tile.river) risk -= 0.10;
  if (tile.feature === 'oasis') risk -= 0.08;
  return clamp01(risk);
}
function stormRisk(map, tile) {
  if (!tile) return 0;
  var risk = isWaterTile(tile) ? 0.10 : 0.03;
  if (tile.temperature > 0.68) risk += 0.10;
  if (isCoastalTile(map, tile)) risk += 0.07;
  if (tile.feature === 'reef') risk -= 0.03;
  if (tile.terrain === 'mountain') risk += 0.04;
  return clamp01(risk);
}
function naturalEventOutlook(map) {
  var floodTiles = [];
  var volcanoes = [];
  var droughtTiles = [];
  for (var i = 0; i < map.tiles.length; i++) {
    var tile = map.tiles[i];
    if (floodRisk(map, tile) > 0.28) floodTiles.push(tile);
    if (tile.feature === 'volcano') volcanoes.push(tile);
    if (droughtRisk(tile) > 0.24) droughtTiles.push(tile);
  }
  return {
    floodRiskTiles: floodTiles.length,
    volcanoes: volcanoes.length,
    droughtRiskTiles: droughtTiles.length,
    summary: '洪水高風險 ' + floodTiles.length + ' 格、火山 ' + volcanoes.length +
      ' 座、乾旱高風險 ' + droughtTiles.length + ' 格（示意）'
  };
}

/* ---------- 情境編輯器輔助 ---------- */

function paintTile(map, q, r, brush) {
  var tile = tileAt(map, q, r);
  if (!tile || !brush) return null;
  if (brush.erase) {
    tile.feature = null;
    tile.resource = null;
    tile.improvement = null;
    tile.district = null;
    tile.wonder = null;
    tile.owner = null;
    tile.cityId = null;
    tile.road = 0;
    tile.river = false;
    tile.riverEdges = [false, false, false, false, false, false];
    tile.pillaged = false;
  }
  if (brush.terrain && TERRAIN_IDS.indexOf(brush.terrain) >= 0) {
    tile.terrain = brush.terrain;
    if (isWaterTerrain(tile.terrain)) {
      tile.hills = false;
      if (tile.feature && ['forest', 'rainforest', 'marsh', 'oasis', 'floodplains'].indexOf(tile.feature) >= 0) {
        tile.feature = null;
      }
    }
    if (tile.terrain === 'mountain') tile.hills = false;
  }
  if (hasOwn(brush, 'feature')) {
    tile.feature = brush.feature && FEATURE_IDS.indexOf(brush.feature) >= 0 ? brush.feature : null;
  }
  if (hasOwn(brush, 'resource')) tile.resource = brush.resource || null;
  if (hasOwn(brush, 'improvement')) tile.improvement = brush.improvement || null;
  if (hasOwn(brush, 'district')) tile.district = brush.district || null;
  if (hasOwn(brush, 'wonder')) tile.wonder = brush.wonder || null;
  if (hasOwn(brush, 'owner')) tile.owner = brush.owner;
  if (hasOwn(brush, 'cityId')) tile.cityId = brush.cityId;
  if (hasOwn(brush, 'road')) tile.road = clamp(toInt(brush.road, 0), 0, 3);
  if (hasOwn(brush, 'hills')) tile.hills = !!brush.hills && isLandTile(tile) && tile.terrain !== 'mountain';
  if (hasOwn(brush, 'elevation')) tile.elevation = toNumber(brush.elevation, tile.elevation);
  if (hasOwn(brush, 'moisture')) tile.moisture = clamp01(toNumber(brush.moisture, tile.moisture));
  if (hasOwn(brush, 'temperature')) tile.temperature = clamp01(toNumber(brush.temperature, tile.temperature));
  if (hasOwn(brush, 'pillaged')) tile.pillaged = !!brush.pillaged;
  if (hasOwn(brush, 'river')) {
    tile.river = !!brush.river;
    if (!tile.river) tile.riverEdges = [false, false, false, false, false, false];
  }
  if (brush.riverDirection !== undefined && brush.riverDirection !== null) {
    var neighbor = tileAt(map, hexNeighbor(tile, brush.riverDirection));
    if (neighbor) markRiverEdge(map, tile, neighbor);
  }
  refreshTileFlags(map, tile);
  map.fertilityComputed = false;
  tile.fertility = tileFertility(map, tile);
  return tile;
}
function paintBrush(map, center, radius, brush) {
  var tiles = tilesInRange(map, center, radius || 0);
  var painted = [];
  for (var i = 0; i < tiles.length; i++) {
    painted.push(paintTile(map, tiles[i].q, tiles[i].r, brush));
  }
  labelContinents(map);
  refreshAllTileFlags(map);
  return painted;
}
function validateMap(map) {
  var errors = [];
  var warnings = [];
  if (!map) return { ok: false, errors: ['地圖不存在'], warnings: warnings };
  if (!isFiniteNumber(map.w) || !isFiniteNumber(map.h)) errors.push('地圖尺寸缺失');
  if (!Array.isArray(map.tiles)) errors.push('地格陣列缺失');
  else if (map.tiles.length !== map.w * map.h) {
    errors.push('地格數量與尺寸不符：' + map.tiles.length + ' ≠ ' + (map.w * map.h));
  }
  if (errors.length) return { ok: false, errors: errors, warnings: warnings };
  var land = 0;
  var startsOnLand = 0;
  for (var i = 0; i < map.tiles.length; i++) {
    var tile = map.tiles[i];
    var expectedQ = i % map.w;
    var expectedR = Math.floor(i / map.w);
    if (tile.q !== expectedQ || tile.r !== expectedR) {
      errors.push('地格座標錯位於索引 ' + i);
      if (errors.length > 12) break;
    }
    if (TERRAIN_IDS.indexOf(tile.terrain) < 0) {
      errors.push('未知地形 ' + tile.terrain + ' 於 ' + tile.q + ',' + tile.r);
    }
    if (tile.feature && FEATURE_IDS.indexOf(tile.feature) < 0) {
      errors.push('未知地貌 ' + tile.feature + ' 於 ' + tile.q + ',' + tile.r);
    }
    if (tile.resource && !resourceDefById(tile.resource)) {
      warnings.push('未知資源 ' + tile.resource + ' 於 ' + tile.q + ',' + tile.r);
    }
    if (tile.wonder && !wonderDefById(tile.wonder)) {
      warnings.push('未知自然奇觀 ' + tile.wonder + ' 於 ' + tile.q + ',' + tile.r);
    }
    if (tile.hills && (isWaterTile(tile) || tile.terrain === 'mountain')) {
      warnings.push('丘陵標記不合理於 ' + tile.q + ',' + tile.r);
    }
    if (tile.feature === 'reef' && !isWaterTile(tile)) {
      warnings.push('礁石不在水域於 ' + tile.q + ',' + tile.r);
    }
    if (tile.feature === 'oasis' && tile.terrain !== 'desert') {
      warnings.push('綠洲不在沙漠於 ' + tile.q + ',' + tile.r);
    }
    if (tile.district && tile.terrain === 'mountain') {
      errors.push('山脈上有區域於 ' + tile.q + ',' + tile.r);
    }
    if (isLandTile(tile)) land++;
    if (errors.length > 20) break;
  }
  if (land === 0) errors.push('地圖沒有陸地');
  if (land / map.tiles.length < 0.05) warnings.push('陸地比例過低');
  if (land / map.tiles.length > 0.9) warnings.push('陸地比例過高，海洋過少');
  var starts = map.startPositions || [];
  for (var s = 0; s < starts.length; s++) {
    var startTile = tileAt(map, starts[s].q, starts[s].r);
    if (!startTile || !isLandTile(startTile) || startTile.terrain === 'mountain') {
      errors.push('起始位置不在可定居陸地：' + starts[s].q + ',' + starts[s].r);
    } else startsOnLand++;
    for (var t = s + 1; t < starts.length; t++) {
      if (hexDistance(starts[s], starts[t]) < 4) {
        warnings.push('起始位置過近：' + s + ' 與 ' + t);
      }
    }
  }
  if (starts.length && startsOnLand === 0) errors.push('沒有有效起始位置');
  return {
    ok: errors.length === 0,
    errors: errors,
    warnings: warnings,
    landTiles: land,
    landRatio: roundTo(land / map.tiles.length, 4)
  };
}
function exportMap(map) {
  var data = {
    format: 'kavalan-civ-map',
    version: 1,
    w: map.w,
    h: map.h,
    seed: map.seed,
    mapType: map.mapType,
    options: map.options || {},
    startPositions: deepClone(map.startPositions || []),
    naturalWonders: deepClone(map.naturalWonders || []),
    rivers: deepClone(map.rivers || []),
    tiles: map.tiles.map(function (tile) {
      return {
        q: tile.q, r: tile.r, terrain: tile.terrain, feature: tile.feature,
        resource: tile.resource, river: tile.river, riverEdges: copyArray(tile.riverEdges),
        elevation: tile.elevation, hills: tile.hills, continent: tile.continent,
        wonder: tile.wonder, improvement: tile.improvement, district: tile.district,
        cityId: tile.cityId, owner: tile.owner, road: tile.road,
        pillaged: tile.pillaged, appeal: tile.appeal,
        moisture: tile.moisture, temperature: tile.temperature,
        fertility: tile.fertility
      };
    })
  };
  return JSON.stringify(data);
}
function importMap(json) {
  var data = typeof json === 'string' ? JSON.parse(json) : deepClone(json);
  if (!data || !Array.isArray(data.tiles)) throw new Error('地圖資料格式錯誤');
  var w = clamp(toInt(data.w, 0), 1, 300);
  var h = clamp(toInt(data.h, 0), 1, 300);
  if (!w || !h || data.tiles.length !== w * h) throw new Error('地圖尺寸與地格數量不符');
  var tiles = data.tiles.map(function (raw, index) {
    var tile = createTile(index % w, Math.floor(index / w), raw.terrain || 'ocean');
    tile.feature = raw.feature || null;
    tile.resource = raw.resource || null;
    tile.river = !!raw.river;
    tile.riverEdges = Array.isArray(raw.riverEdges) && raw.riverEdges.length === 6
      ? raw.riverEdges.map(Boolean)
      : [false, false, false, false, false, false];
    tile.elevation = toNumber(raw.elevation, 0);
    tile.hills = !!raw.hills;
    tile.continent = toInt(raw.continent, -1);
    tile.wonder = raw.wonder || null;
    tile.improvement = raw.improvement || null;
    tile.district = raw.district || null;
    tile.cityId = raw.cityId === undefined ? null : raw.cityId;
    tile.owner = raw.owner === undefined ? null : raw.owner;
    tile.road = clamp(toInt(raw.road, 0), 0, 3);
    tile.pillaged = !!raw.pillaged;
    tile.appeal = toInt(raw.appeal, 0);
    tile.moisture = clamp01(toNumber(raw.moisture, 0.5));
    tile.temperature = clamp01(toNumber(raw.temperature, 0.5));
    tile.fertility = toNumber(raw.fertility, 0);
    return tile;
  });
  var map = {
    w: w, h: h, width: w, height: h, tiles: tiles,
    continents: [], rivers: data.rivers || [],
    naturalWonders: data.naturalWonders || [],
    startPositions: data.startPositions || [],
    seed: data.seed, mapType: data.mapType || 'continents',
    mapTypeName: MAP_TYPE_NAMES[data.mapType] || '自訂地圖',
    options: data.options || {}, version: data.version || 1
  };
  labelContinents(map);
  refreshAllTileFlags(map);
  computeFertility(map);
  map.stats = mapStats(map);
  map.checksum = mapChecksum(map);
  var validation = validateMap(map);
  if (!validation.ok) throw new Error('地圖驗證失敗：' + validation.errors.join('；'));
  return map;
}
function cloneMap(map) {
  return importMap(exportMap(map));
}
function diffMaps(a, b) {
  if (!a || !b || a.w !== b.w || a.h !== b.h) {
    return { comparable: false, differences: [], count: 0 };
  }
  var differences = [];
  for (var i = 0; i < a.tiles.length; i++) {
    var left = a.tiles[i];
    var right = b.tiles[i];
    var fields = [];
    ['terrain', 'feature', 'resource', 'wonder', 'improvement', 'district', 'owner', 'road', 'hills', 'river']
      .forEach(function (field) {
        if (left[field] !== right[field]) fields.push(field);
      });
    if (fields.length) {
      differences.push({ index: i, q: left.q, r: left.r, fields: fields });
    }
  }
  return { comparable: true, differences: differences, count: differences.length };
}
function blankMap(w, h, terrain) {
  var width = clamp(toInt(w, 40), 4, 220);
  var height = clamp(toInt(h, 28), 4, 160);
  var tiles = [];
  for (var r = 0; r < height; r++) {
    for (var q = 0; q < width; q++) {
      var tile = createTile(q, r, terrain || 'ocean');
      tile.temperature = clamp01(1 - Math.abs(latitudeAt(r, height)));
      tile.moisture = 0.5;
      tiles.push(tile);
    }
  }
  var map = {
    w: width, h: height, width: width, height: height, tiles: tiles,
    continents: [], rivers: [], naturalWonders: [], startPositions: [],
    seed: 0, mapType: 'custom', mapTypeName: '自訂地圖', options: {}, version: 1
  };
  labelContinents(map);
  refreshAllTileFlags(map);
  return map;
}
function randomMapName(seed) {
  var rng = makeRng(seed);
  var prefixes = ['卡瓦蘭', '翡翠', '晨曦', '霧海', '金穗', '寒霜', '赤焰', '碧波', '星塵', '雷鳴'];
  var suffixes = ['世界', '諸陸', '海圖', '新大陸', '群島', '疆域'];
  return rngPick(rng, prefixes) + rngPick(rng, suffixes);
}
function describeMap(map) {
  var stats = map.stats || mapStats(map);
  var lines = [];
  lines.push((map.mapTypeName || '地圖') + ' ' + map.w + '×' + map.h);
  lines.push('陸地 ' + stats.land + ' 格（' + Math.round(stats.landRatio * 100) + '%），海洋 ' + stats.water + ' 格');
  lines.push('大陸／島嶼 ' + stats.continentCount + ' 塊，最大陸塊 ' + stats.largestContinent + ' 格');
  lines.push('山脈 ' + stats.mountains + ' 格，丘陵 ' + stats.hills + ' 格，河流地格 ' + stats.rivers + ' 格');
  lines.push('資源 ' + stats.resources + ' 處，自然奇觀 ' + stats.wonders + ' 處');
  lines.push('起始位置 ' + (map.startPositions ? map.startPositions.length : 0) + ' 個');
  return lines.join('\n');
}
function tilesByTerrain(map, terrain) {
  return map.tiles.filter(function (tile) { return tile.terrain === terrain; });
}
function tilesByFeature(map, feature) {
  return map.tiles.filter(function (tile) { return tile.feature === feature; });
}
function tilesWithResource(map, resourceId) {
  return map.tiles.filter(function (tile) {
    return resourceId ? tile.resource === resourceId : !!tile.resource;
  });
}
function nearestTileMatching(map, center, predicate, maxRadius) {
  var limit = maxRadius || Math.max(map.w, map.h);
  for (var radius = 0; radius <= limit; radius++) {
    var ring = radius === 0 ? [tileAt(map, center)] : tilesInRing(map, center, radius);
    for (var i = 0; i < ring.length; i++) {
      if (ring[i] && predicate(ring[i])) {
        return { tile: ring[i], distance: radius, index: tileIndex(map, ring[i]) };
      }
    }
  }
  return null;
}
function tradeRoutePath(map, fromCity, toCity, options) {
  var opts = options || {};
  var result = findPath(map, fromCity, toCity, function (fromTile, toTile) {
    if (toTile.terrain === 'mountain' || toTile.feature === 'ice') return Infinity;
    var cost = movementCost(toTile, isWaterTile(toTile) ? 'naval' : 'land', null, fromTile);
    if (toTile.road) cost *= 0.55;
    if (toTile.river) cost *= 0.85;
    if (opts.avoidEnemy && toTile.owner !== null && toTile.owner !== undefined &&
        opts.playerId !== undefined && toTile.owner !== opts.playerId) cost += 2;
    return cost;
  }, opts.maxCost, opts);
  if (!result) return null;
  result.estimatedTurns = Math.ceil(result.cost / 4);
  result.description = '貿易路線長 ' + result.steps + ' 格，約 ' + result.estimatedTurns + ' 回合（示意）';
  return result;
}
function roadPath(map, from, to, roadLevel) {
  var result = findPath(map, from, to, function (fromTile, toTile) {
    if (!isLandTile(toTile) || toTile.terrain === 'mountain') return Infinity;
    var cost = movementCost(toTile, 'land', null, fromTile);
    if (toTile.river) cost += 0.6;
    if (toTile.feature === 'forest' || toTile.feature === 'rainforest') cost += 0.5;
    return cost;
  });
  if (!result) return null;
  var level = clamp(toInt(roadLevel, 1), 1, 3);
  for (var i = 0; i < result.path.length; i++) {
    var tile = map.tiles[result.path[i]];
    tile.road = Math.max(tile.road || 0, level);
  }
  return result;
}

/* ---------- 對外介面 ---------- */

var api = {
  TERRAIN_IDS: TERRAIN_IDS,
  FEATURE_IDS: FEATURE_IDS,
  DIRECTIONS: DIRECTIONS,
  TERRAIN_NAMES: TERRAIN_NAMES,
  FEATURE_NAMES: FEATURE_NAMES,
  TERRAIN_COLORS: TERRAIN_COLORS,
  FEATURE_COLORS: FEATURE_COLORS,
  YIELD_KEYS: YIELD_KEYS,
  YIELD_NAMES: YIELD_NAMES,
  MAP_TYPE_NAMES: MAP_TYPE_NAMES,
  CLIMATE_NAMES: CLIMATE_NAMES,
  FALLBACK_TERRAINS: FALLBACK_TERRAINS,
  FALLBACK_FEATURES: FALLBACK_FEATURES,
  FALLBACK_RESOURCES: FALLBACK_RESOURCES,
  FALLBACK_WONDERS: FALLBACK_WONDERS,
  clamp: clamp, clamp01: clamp01, lerp: lerp, smoothstep: smoothstep,
  hashSeed: hashSeed, makeRng: makeRng, rngNext: rngNext,
  rngFromState: rngFromState, rngInt: rngInt, rngFloat: rngFloat,
  rngChance: rngChance, rngPick: rngPick, rngShuffle: rngShuffle,
  weightedPick: weightedPick, gaussian: gaussian, deriveSeed: deriveSeed,
  latticeHash: latticeHash, valueNoise2D: valueNoise2D,
  gradientNoise2D: gradientNoise2D, fbm2D: fbm2D,
  ridgedNoise2D: ridgedNoise2D, billowNoise2D: billowNoise2D,
  turbulence2D: turbulence2D, domainWarp2D: domainWarp2D,
  warpedFbm2D: warpedFbm2D, worley2D: worley2D,
  makeNoiseField: makeNoiseField, blurField: blurField,
  temperatureField: temperatureField, moistureField: moistureField,
  windField: windField, latitudeAt: latitudeAt,
  hex: hex, hexKey: hexKey, parseHexKey: parseHexKey, hexEquals: hexEquals,
  hexAdd: hexAdd, hexSubtract: hexSubtract, hexScale: hexScale,
  axialToCube: axialToCube, cubeToAxial: cubeToAxial, cubeRound: cubeRound,
  axialRound: axialRound, hexNeighbor: hexNeighbor, hexNeighbors: hexNeighbors,
  hexDirectionBetween: hexDirectionBetween,
  hexDirectionName: hexDirectionName, hexDirectionShort: hexDirectionShort,
  oppositeDirection: oppositeDirection, directionFromAngle: directionFromAngle,
  hexDistance: hexDistance, hexRing: hexRing, hexRange: hexRange,
  hexSpiral: hexSpiral, hexRangeCount: hexRangeCount, hexRingCount: hexRingCount,
  hexLerp: hexLerp, hexLine: hexLine, hexLineInterior: hexLineInterior,
  hexRotate: hexRotate, hexRotateLeft: hexRotateLeft, hexRotateRight: hexRotateRight,
  hexReflectQ: hexReflectQ, hexReflectR: hexReflectR, hexReflectS: hexReflectS,
  hexDiagonalNeighbor: hexDiagonalNeighbor, hexDiagonals: hexDiagonals,
  axialToOffset: axialToOffset, offsetToAxial: offsetToAxial,
  axialToOffsetOddR: axialToOffsetOddR, offsetOddRToAxial: offsetOddRToAxial,
  axialToOffsetEvenR: axialToOffsetEvenR, offsetEvenRToAxial: offsetEvenRToAxial,
  axialToOffsetOddQ: axialToOffsetOddQ, offsetOddQToAxial: offsetOddQToAxial,
  axialToOffsetEvenQ: axialToOffsetEvenQ, offsetEvenQToAxial: offsetEvenQToAxial,
  axialToDoubled: axialToDoubled, doubledToAxial: doubledToAxial,
  hexToPixel: hexToPixel, pixelToHex: pixelToHex,
  pixelToHexFractional: pixelToHexFractional,
  hexCorner: hexCorner, hexCorners: hexCorners,
  hexEdgeMidpoint: hexEdgeMidpoint, hexWidth: hexWidth, hexHeight: hexHeight,
  mapPixelBounds: mapPixelBounds, fitHexSize: fitHexSize,
  hexPolygonPoints: hexPolygonPoints, pointInHex: pointInHex,
  hexIntersectionRange: hexIntersectionRange, nearestHex: nearestHex,
  sortHexesByDistance: sortHexesByDistance, hexCentroid: hexCentroid,
  hexBoundingBox: hexBoundingBox, hexCompassDirection: hexCompassDirection,
  describeHexOffset: describeHexOffset, wrapHexQ: wrapHexQ,
  wrappedHexDistance: wrappedHexDistance, hexIndex: hexIndex,
  indexToHex: indexToHex,
  terrainDef: terrainDef, featureDef: featureDef,
  resourceDefById: resourceDefById, wonderDefById: wonderDefById,
  normalizeResourceList: normalizeResourceList,
  normalizeWonderList: normalizeWonderList,
  emptyYields: emptyYields, addYields: addYields, yieldTotal: yieldTotal,
  yieldScore: yieldScore, describeYields: describeYields,
  createTile: createTile, cloneTile: cloneTile,
  isWaterTerrain: isWaterTerrain, isLandTerrain: isLandTerrain,
  isWater: isWaterTile, isLand: isLandTile,
  isWaterTile: isWaterTile, isLandTile: isLandTile,
  isMountainTile: isMountainTile, isCoastalTile: isCoastalTile,
  tileAt: tileAt, tileAtIndex: tileAtIndex, inBounds: inBounds,
  tileIndex: tileIndex, neighborsOf: neighborsOf,
  neighborEntries: neighborEntries, tilesInRange: tilesInRange,
  tilesInRing: tilesInRing, countAdjacent: countAdjacent,
  adjacentCounts: adjacentCounts, hasFreshWater: hasFreshWater,
  freshWater: hasFreshWater, refreshTileFlags: refreshTileFlags,
  refreshAllTileFlags: refreshAllTileFlags,
  calculateAppeal: calculateAppeal, appeal: calculateAppeal,
  appealLabel: appealLabel, isPassable: isPassable,
  movementCost: movementCost, defenseBonus: defenseBonus,
  sightRangeFor: sightRangeFor, tileYields: tileYields,
  tileYieldScore: tileYieldScore, isWorkableTile: isWorkableTile,
  continentOf: continentOf, terrainName: terrainName,
  featureName: featureName, describeTile: describeTile,
  normalizeMapOptions: normalizeMapOptions,
  generateMap: generateMap, mapChecksum: mapChecksum,
  terrainChecksum: terrainChecksum, labelContinents: labelContinents,
  generateRivers: generateRivers, placeFeatures: placeFeatures,
  placeResources: placeResources, placeNaturalWonders: placeNaturalWonders,
  tileFertility: tileFertility, computeFertility: computeFertility,
  startPositionScore: startPositionScore,
  selectStartPositions: selectStartPositions,
  resolveTileRef: resolveTileRef, computeZoneOfControl: computeZoneOfControl,
  findPath: findPath, findPathTiles: findPathTiles, pathCost: pathCost,
  reachable: reachable, reachableList: reachableList,
  movementRangePreview: movementRangePreview, bfsDistances: bfsDistances,
  flowField: flowField, followFlowField: followFlowField,
  canReach: canReach, shortestLandPath: shortestLandPath,
  shortestSeaPath: shortestSeaPath,
  ensureVisibility: ensureVisibility, blocksSight: blocksSight,
  hasLineOfSight: hasLineOfSight, visibleTilesFrom: visibleTilesFrom,
  computeVisibility: computeVisibility, updateVisibility: updateVisibility,
  revealAround: revealAround, revealTile: revealTile,
  isVisibleTo: isVisibleTo, isExploredBy: isExploredBy,
  fogStateFor: fogStateFor, fogStateName: fogStateName,
  tilesWithinCityRange: tilesWithinCityRange,
  workableTilesForCity: workableTilesForCity,
  claimTiles: claimTiles, claimInitialTerritory: claimInitialTerritory,
  borderCandidateScore: borderCandidateScore,
  tilePurchaseCost: tilePurchaseCost,
  borderExpansionCandidates: borderExpansionCandidates,
  expandBorders: expandBorders, territoryTiles: territoryTiles,
  territoryStats: territoryStats, borderTiles: borderTiles,
  districtAdjacency: districtAdjacency, bestDistrictTiles: bestDistrictTiles,
  canPlaceDistrict: canPlaceDistrict, canPlaceImprovement: canPlaceImprovement,
  settlementSuitability: settlementSuitability,
  bestSettlementTiles: bestSettlementTiles,
  mapStats: mapStats, landmassStats: landmassStats,
  oceanBasinStats: oceanBasinStats, findChokepoints: findChokepoints,
  chokepoints: findChokepoints, minimapData: minimapData,
  minimapLegend: minimapLegend, shadeColor: shadeColor, asciiMap: asciiMap,
  climateZone: climateZone, climateZoneName: climateZoneName,
  climateSummary: climateSummary, floodRisk: floodRisk,
  floodEffect: floodEffect, rollFlood: rollFlood,
  volcanoEruptionChance: volcanoEruptionChance,
  volcanoEffect: volcanoEffect, rollVolcano: rollVolcano,
  droughtRisk: droughtRisk, stormRisk: stormRisk,
  naturalEventOutlook: naturalEventOutlook,
  paintTile: paintTile, paintBrush: paintBrush, validateMap: validateMap,
  exportMap: exportMap, importMap: importMap, cloneMap: cloneMap,
  diffMaps: diffMaps, blankMap: blankMap, randomMapName: randomMapName,
  describeMap: describeMap, tilesByTerrain: tilesByTerrain,
  tilesByFeature: tilesByFeature, tilesWithResource: tilesWithResource,
  nearestTileMatching: nearestTileMatching,
  tradeRoutePath: tradeRoutePath, roadPath: roadPath
};
for (var apiKey in api) {
  if (hasOwn(api, apiKey)) {
    mapGen[apiKey] = api[apiKey];
    if (civ[apiKey] === undefined) civ[apiKey] = api[apiKey];
  }
}
civ.mapGen = mapGen;
civ.generateMap = generateMap;
civ.hexDistance = hexDistance;
civ.findPath = findPath;
civ.computeVisibility = computeVisibility;
civ.tileYields = tileYields;
civ.makeRng = makeRng;
civ.rngNext = rngNext;

})();
