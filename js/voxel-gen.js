var KOS = globalThis.KOS || (globalThis.KOS = {});
(function () {
'use strict';
var V = KOS.voxel || (KOS.voxel = {});

/* =====================================================================
 * voxel-gen.js — 程序化世界生成（Voxelcraft / WhiskyBoss Everything #1002）
 * 純邏輯、無 DOM 相依，可在 Node vm 中 headless 載入。
 * 決定性原則：所有隨機皆由 seed + 世界座標雜湊推導，
 * 不使用 Math.random / Date；同一 seed+座標永遠產生相同位元組。
 * 方塊 id 依共享合約的 canonical 表，不依賴 voxel-blocks.js 內部。
 * ===================================================================== */

if (V.CHUNK === undefined) V.CHUNK = 16;
if (V.WORLD_H === undefined) V.WORLD_H = 64;
if (V.SEA === undefined) V.SEA = 26;

var CHUNK = V.CHUNK;
var WORLD_H = V.WORLD_H;
var SEA = V.SEA;

/* ---------------- canonical block ids（本地鏡像） ---------------- */
var B = {
  air: 0, stone: 1, grass: 2, dirt: 3, cobblestone: 4, planks: 5,
  log: 6, leaves: 7, sand: 8, gravel: 9, glass: 10, bedrock: 11,
  water: 12, lava: 13, coal_ore: 14, iron_ore: 15, gold_ore: 16,
  diamond_ore: 17, redstone_ore: 18, lapis_ore: 19, emerald_ore: 20,
  sandstone: 21, snow: 22, ice: 23, clay: 24, brick: 25,
  stone_brick: 26, bookshelf: 27, crafting_table: 28, furnace: 29,
  chest: 30, torch: 31, tnt: 32, obsidian: 33, glowstone: 34,
  wool: 35, pumpkin: 36, melon: 37, cactus: 38, sugar_cane: 39,
  tall_grass: 40, flower_red: 41, flower_yellow: 42, mushroom: 43,
  sapling: 44, wheat_crop: 45, farmland: 46, door: 47, ladder: 48,
  fence: 49, slab: 50, redstone_wire: 51, lever: 52,
  redstone_lamp: 53, piston: 54, pressure_plate: 55, button: 56,
  redstone_torch: 57, repeater: 58, bed: 59, sign: 60, rail: 61,
  cobweb: 62, sponge: 63, netherrack: 64, soul_sand: 65,
  quartz_block: 66, iron_block: 67, gold_block: 68, diamond_block: 69,
  emerald_block: 70, lapis_block: 71, coal_block: 72, mossy_cobble: 73,
  cracked_stone_brick: 74, chiseled_stone: 75, granite: 76,
  diorite: 77, andesite: 78, podzol: 79, mycelium: 80,
  terracotta: 81, concrete: 82, prismarine: 83, sea_lantern: 84,
  magma: 85, bone_block: 86, hay_bale: 87, stairs: 88,
  gravel_path: 89, coarse_dirt: 90, packed_ice: 91, blue_ice: 92,
  coral: 93, kelp: 94, bamboo: 95, lantern: 96, campfire: 97,
  barrel: 98, composter: 99, beehive: 100, honey_block: 101,
  slime_block: 102, honeycomb_block: 103, lodestone: 104,
  crying_obsidian: 105, basalt: 106, blackstone: 107,
  warped_planks: 108, crimson_planks: 109, shroomlight: 110,
  ancient_debris: 111, netherite_block: 112, copper_block: 113,
  amethyst_block: 114, calcite: 115, tuff: 116, deepslate: 117,
  dripstone: 118, moss_block: 119, azalea_leaves: 120,
  rooted_dirt: 121, mud: 122, mangrove_log: 123, cherry_log: 124,
  cherry_leaves: 125, bamboo_planks: 126, sculk: 127,
  reinforced_deepslate: 128
};
V.GEN_BLOCK = B;

/* meta 值約定（與其他 voxel 檔案共享的輕量約定）：
 * 0 = 預設；1..4 = 朝向（北/東/南/西）；5 = 上半部（門/高植物）；
 * 6 = 亮起（紅石燈/熔爐）；7 = 含水；8..15 = 成長階段（作物/竹子）。
 * 生成器只寫入上述範圍內的 meta，渲染/物理可自由解讀。 */
var META = {
  none: 0, north: 1, east: 2, south: 3, west: 4,
  upper: 5, lit: 6, waterlogged: 7
};
V.GEN_META = META;

/* =====================================================================
 * 1. RNG 與雜湊
 * ===================================================================== */

function toInt32(n) {
  return n | 0;
}

function u32(n) {
  return n >>> 0;
}

/* 字串/數字種子 -> uint32。字串採 FNV-1a + murmur finalizer，
 * 讓 "kavalan" 與 "kavalaN" 這類近似字串也完全散開。 */
V.hashSeed = function (seed) {
  if (typeof seed === 'number' && isFinite(seed)) {
    var n = Math.floor(Math.abs(seed)) >>> 0;
    n ^= n >>> 16;
    n = Math.imul(n, 0x45d9f3b);
    n ^= n >>> 16;
    n = Math.imul(n, 0x45d9f3b);
    n ^= n >>> 16;
    return n >>> 0;
  }
  var s = String(seed === undefined || seed === null ? 'kavalan' : seed);
  var h = 0x811c9dc5;
  for (var i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i) & 0xff;
    h = Math.imul(h, 0x01000193);
    h ^= (s.charCodeAt(i) >>> 8) & 0xff;
    h = Math.imul(h, 0x01000193);
  }
  h ^= s.length;
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
  h = Math.imul(h ^ (h >>> 12), 0x297a2d39);
  h ^= h >>> 15;
  return h >>> 0;
};

/* 整數座標雜湊：把 (seed,x,y,z,salt) 攪拌成 uint32。
 * 使用 imul 乘法 + xor-shift，負座標先轉 uint32 避免符號問題。 */
function hashCoords(seed, x, y, z, salt) {
  var h = (seed >>> 0) ^ Math.imul((salt | 0) + 0x9e3779b9, 0x85ebca6b);
  h ^= Math.imul(x | 0, 0x27d4eb2f);
  h ^= Math.imul(y | 0, 0x165667b1);
  h ^= Math.imul(z | 0, 0x9e3779b1);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  h ^= h >>> 16;
  h = Math.imul(h, 0x27d4eb2f);
  h ^= h >>> 15;
  return h >>> 0;
}
V.hashCoords = hashCoords;

function hash2(seed, x, z, salt) {
  return hashCoords(seed, x, 0x5f3759df, z, salt);
}
V.hash2 = hash2;

/* 座標 -> [0,1) 浮點，裝飾判定（花、草、樹）的主要工具。 */
function randAt(seed, x, y, z, salt) {
  return hashCoords(seed, x, y, z, salt) / 4294967296;
}
V.randAt = randAt;

function rand2(seed, x, z, salt) {
  return hash2(seed, x, z, salt) / 4294967296;
}
V.rand2 = rand2;

/* mulberry32：快速、週期 2^32、品質足夠生成用途的 PRNG。
 * 回傳的函式附帶 int/range/pick/chance/shuffle 便利方法。 */
V.mulberry32 = function (seed) {
  var a = (typeof seed === 'number' ? seed : V.hashSeed(seed)) >>> 0;
  if (a === 0) a = 0x6d2b79f5;
  function next() {
    a = (a + 0x6d2b79f5) | 0;
    var t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  return decorateRng(next);
};

function decorateRng(next) {
  next.int = function (min, max) {
    if (max === undefined) { max = min; min = 0; }
    return min + Math.floor(next() * (max - min + 1));
  };
  next.range = function (min, max) {
    return min + next() * (max - min);
  };
  next.pick = function (arr) {
    return arr[Math.floor(next() * arr.length)];
  };
  next.chance = function (p) {
    return next() < p;
  };
  next.sign = function () {
    return next() < 0.5 ? -1 : 1;
  };
  next.shuffle = function (arr) {
    var out = arr.slice();
    for (var i = out.length - 1; i > 0; i--) {
      var j = Math.floor(next() * (i + 1));
      var t = out[i]; out[i] = out[j]; out[j] = t;
    }
    return out;
  };
  next.weighted = function (entries) {
    var total = 0;
    var i;
    for (i = 0; i < entries.length; i++) total += entries[i].weight;
    var r = next() * total;
    for (i = 0; i < entries.length; i++) {
      r -= entries[i].weight;
      if (r <= 0) return entries[i].value;
    }
    return entries[entries.length - 1].value;
  };
  next.gaussian = function (mean, sd) {
    var u = 0;
    var v = 0;
    while (u === 0) u = next();
    while (v === 0) v = next();
    var g = Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
    return (mean || 0) + g * (sd === undefined ? 1 : sd);
  };
  return next;
}

/* xorshift128+ 風格的替代流，供需要長序列的結構生成使用。 */
V.xorshift = function (seed) {
  var s0 = V.hashSeed(seed) || 1;
  var s1 = V.hashSeed(String(seed) + ':x') || 0x9e3779b9;
  function next() {
    var x = s0;
    var y = s1;
    s0 = y;
    x ^= x << 23;
    x ^= x >>> 17;
    x ^= y ^ (y >>> 26);
    s1 = x >>> 0;
    return ((s1 + y) >>> 0) / 4294967296;
  }
  return decorateRng(next);
};

/* 每 chunk / 每用途的決定性串流：salt 區分礦脈、洞穴、裝飾等，
 * 改動某個系統的消耗順序不會連帶改變其他系統。 */
V.rngFor = function (seed, cx, cz, salt) {
  var base = typeof seed === 'number' ? (seed >>> 0) : V.hashSeed(seed);
  var mixed = hashCoords(base, cx | 0, 0x51ed, cz | 0,
    typeof salt === 'string' ? V.hashSeed(salt) : (salt | 0));
  return V.mulberry32(mixed);
};

V.rngForRegion = function (seed, rx, rz, salt) {
  var base = typeof seed === 'number' ? (seed >>> 0) : V.hashSeed(seed);
  var mixed = hashCoords(base, rx | 0, 0x7f4a, rz | 0,
    typeof salt === 'string' ? V.hashSeed(salt) : (salt | 0));
  return V.mulberry32(mixed);
};

/* salt 常數表，避免魔術數字散落各處。 */
var SALT = {
  continent: 101, erosion: 102, peaks: 103, temperature: 104,
  moisture: 105, river: 106, weirdness: 107, detail: 108,
  caveCheese: 201, caveSpaghetti: 202, caveNoodle: 203,
  aquifer: 204, oreVein: 301, blob: 302, geode: 303,
  tree: 401, flower: 402, grass: 403, cactus: 404, cane: 405,
  pumpkin: 406, mushroom: 407, bamboo: 408, kelp: 409, coral: 410,
  rock: 411, fallenLog: 412, structure: 501, village: 502,
  temple: 503, igloo: 504, hut: 505, mineshaft: 506, dungeon: 507,
  stronghold: 508, portal: 509, shipwreck: 510, oceanRuin: 511,
  lake: 601, lavaPool: 602, ravine: 603, caveWorm: 604,
  surface: 701, bedrock: 702, snowPatch: 703, icePatch: 704
};
V.GEN_SALT = SALT;

/* =====================================================================
 * 2. 噪聲：value / gradient(Perlin) / simplex / worley + fBm 家族
 * 所有噪聲輸出約在 [-1,1]（worley 例外，回傳距離）。
 * ===================================================================== */

function clamp(v, lo, hi) {
  return v < lo ? lo : (v > hi ? hi : v);
}
V.clampGen = clamp;

function lerp(a, b, t) {
  return a + (b - a) * t;
}

function smoothstep(t) {
  return t * t * (3 - 2 * t);
}

function smootherstep(t) {
  return t * t * t * (t * (t * 6 - 15) + 10);
}

function fade(t) {
  return t * t * t * (t * (t * 6 - 15) + 10);
}

V.lerpGen = lerp;
V.smoothstepGen = smoothstep;

/* lattice 雜湊值 [-1,1] */
function latticeValue(seed, x, y, z, salt) {
  return (hashCoords(seed, x, y, z, salt) / 2147483648) - 1;
}

/* --- value noise 2D --- */
V.valueNoise2D = function (seed, x, z, salt) {
  var xi = Math.floor(x);
  var zi = Math.floor(z);
  var xf = x - xi;
  var zf = z - zi;
  var u = smootherstep(xf);
  var v = smootherstep(zf);
  var s = salt | 0;
  var a = latticeValue(seed, xi, 0, zi, s);
  var b = latticeValue(seed, xi + 1, 0, zi, s);
  var c = latticeValue(seed, xi, 0, zi + 1, s);
  var d = latticeValue(seed, xi + 1, 0, zi + 1, s);
  return lerp(lerp(a, b, u), lerp(c, d, u), v);
};

/* --- value noise 3D --- */
V.valueNoise3D = function (seed, x, y, z, salt) {
  var xi = Math.floor(x);
  var yi = Math.floor(y);
  var zi = Math.floor(z);
  var xf = x - xi;
  var yf = y - yi;
  var zf = z - zi;
  var u = smootherstep(xf);
  var v = smootherstep(yf);
  var w = smootherstep(zf);
  var s = salt | 0;
  var c000 = latticeValue(seed, xi, yi, zi, s);
  var c100 = latticeValue(seed, xi + 1, yi, zi, s);
  var c010 = latticeValue(seed, xi, yi + 1, zi, s);
  var c110 = latticeValue(seed, xi + 1, yi + 1, zi, s);
  var c001 = latticeValue(seed, xi, yi, zi + 1, s);
  var c101 = latticeValue(seed, xi + 1, yi, zi + 1, s);
  var c011 = latticeValue(seed, xi, yi + 1, zi + 1, s);
  var c111 = latticeValue(seed, xi + 1, yi + 1, zi + 1, s);
  var x00 = lerp(c000, c100, u);
  var x10 = lerp(c010, c110, u);
  var x01 = lerp(c001, c101, u);
  var x11 = lerp(c011, c111, u);
  return lerp(lerp(x00, x10, v), lerp(x01, x11, v), w);
};

/* --- gradient (Perlin) noise ---
 * 每個 lattice 點由雜湊選一個單位梯度向量，取與位移向量的內積，
 * 再以 fade 曲線插值。2D 用 8 方向、3D 用 12 條立方體邊方向。 */
var GRAD2 = [
  [1, 0], [-1, 0], [0, 1], [0, -1],
  [0.7071, 0.7071], [-0.7071, 0.7071],
  [0.7071, -0.7071], [-0.7071, -0.7071]
];

function grad2(seed, xi, zi, xf, zf, salt) {
  var g = GRAD2[hashCoords(seed, xi, 0, zi, salt) & 7];
  return g[0] * xf + g[1] * zf;
}

V.perlin2D = function (seed, x, z, salt) {
  var xi = Math.floor(x);
  var zi = Math.floor(z);
  var xf = x - xi;
  var zf = z - zi;
  var u = fade(xf);
  var v = fade(zf);
  var s = salt | 0;
  var n00 = grad2(seed, xi, zi, xf, zf, s);
  var n10 = grad2(seed, xi + 1, zi, xf - 1, zf, s);
  var n01 = grad2(seed, xi, zi + 1, xf, zf - 1, s);
  var n11 = grad2(seed, xi + 1, zi + 1, xf - 1, zf - 1, s);
  var out = lerp(lerp(n00, n10, u), lerp(n01, n11, u), v);
  return clamp(out * 1.4142, -1, 1);
};

var GRAD3 = [
  [1, 1, 0], [-1, 1, 0], [1, -1, 0], [-1, -1, 0],
  [1, 0, 1], [-1, 0, 1], [1, 0, -1], [-1, 0, -1],
  [0, 1, 1], [0, -1, 1], [0, 1, -1], [0, -1, -1]
];

function grad3(seed, xi, yi, zi, xf, yf, zf, salt) {
  var g = GRAD3[hashCoords(seed, xi, yi, zi, salt) % 12];
  return g[0] * xf + g[1] * yf + g[2] * zf;
}

V.perlin3D = function (seed, x, y, z, salt) {
  var xi = Math.floor(x);
  var yi = Math.floor(y);
  var zi = Math.floor(z);
  var xf = x - xi;
  var yf = y - yi;
  var zf = z - zi;
  var u = fade(xf);
  var v = fade(yf);
  var w = fade(zf);
  var s = salt | 0;
  var n000 = grad3(seed, xi, yi, zi, xf, yf, zf, s);
  var n100 = grad3(seed, xi + 1, yi, zi, xf - 1, yf, zf, s);
  var n010 = grad3(seed, xi, yi + 1, zi, xf, yf - 1, zf, s);
  var n110 = grad3(seed, xi + 1, yi + 1, zi, xf - 1, yf - 1, zf, s);
  var n001 = grad3(seed, xi, yi, zi + 1, xf, yf, zf - 1, s);
  var n101 = grad3(seed, xi + 1, yi, zi + 1, xf - 1, yf, zf - 1, s);
  var n011 = grad3(seed, xi, yi + 1, zi + 1, xf, yf - 1, zf - 1, s);
  var n111 = grad3(seed, xi + 1, yi + 1, zi + 1, xf - 1, yf - 1, zf - 1, s);
  var x00 = lerp(n000, n100, u);
  var x10 = lerp(n010, n110, u);
  var x01 = lerp(n001, n101, u);
  var x11 = lerp(n011, n111, u);
  var out = lerp(lerp(x00, x10, v), lerp(x01, x11, v), w);
  return clamp(out * 0.98, -1, 1);
};

/* --- simplex noise 2D（Gustavson 形式，雜湊取代 permutation 表） --- */
var F2 = 0.5 * (Math.sqrt(3) - 1);
var G2 = (3 - Math.sqrt(3)) / 6;

V.simplex2D = function (seed, x, z, salt) {
  var s = salt | 0;
  var skew = (x + z) * F2;
  var i = Math.floor(x + skew);
  var j = Math.floor(z + skew);
  var unskew = (i + j) * G2;
  var x0 = x - (i - unskew);
  var z0 = z - (j - unskew);
  var i1;
  var j1;
  if (x0 > z0) { i1 = 1; j1 = 0; } else { i1 = 0; j1 = 1; }
  var x1 = x0 - i1 + G2;
  var z1 = z0 - j1 + G2;
  var x2 = x0 - 1 + 2 * G2;
  var z2 = z0 - 1 + 2 * G2;
  var n = 0;
  var t;
  t = 0.5 - x0 * x0 - z0 * z0;
  if (t > 0) {
    t *= t;
    n += t * t * grad2(seed, i, j, x0, z0, s);
  }
  t = 0.5 - x1 * x1 - z1 * z1;
  if (t > 0) {
    t *= t;
    n += t * t * grad2(seed, i + i1, j + j1, x1, z1, s);
  }
  t = 0.5 - x2 * x2 - z2 * z2;
  if (t > 0) {
    t *= t;
    n += t * t * grad2(seed, i + 1, j + 1, x2, z2, s);
  }
  return clamp(70 * n, -1, 1);
};

/* --- simplex noise 3D --- */
var F3 = 1 / 3;
var G3 = 1 / 6;

V.simplex3D = function (seed, x, y, z, salt) {
  var s = salt | 0;
  var skew = (x + y + z) * F3;
  var i = Math.floor(x + skew);
  var j = Math.floor(y + skew);
  var k = Math.floor(z + skew);
  var unskew = (i + j + k) * G3;
  var x0 = x - (i - unskew);
  var y0 = y - (j - unskew);
  var z0 = z - (k - unskew);
  var i1, j1, k1, i2, j2, k2;
  if (x0 >= y0) {
    if (y0 >= z0) { i1 = 1; j1 = 0; k1 = 0; i2 = 1; j2 = 1; k2 = 0; }
    else if (x0 >= z0) { i1 = 1; j1 = 0; k1 = 0; i2 = 1; j2 = 0; k2 = 1; }
    else { i1 = 0; j1 = 0; k1 = 1; i2 = 1; j2 = 0; k2 = 1; }
  } else {
    if (y0 < z0) { i1 = 0; j1 = 0; k1 = 1; i2 = 0; j2 = 1; k2 = 1; }
    else if (x0 < z0) { i1 = 0; j1 = 1; k1 = 0; i2 = 0; j2 = 1; k2 = 1; }
    else { i1 = 0; j1 = 1; k1 = 0; i2 = 1; j2 = 1; k2 = 0; }
  }
  var x1 = x0 - i1 + G3, y1 = y0 - j1 + G3, z1 = z0 - k1 + G3;
  var x2 = x0 - i2 + 2 * G3, y2 = y0 - j2 + 2 * G3, z2 = z0 - k2 + 2 * G3;
  var x3 = x0 - 1 + 3 * G3, y3 = y0 - 1 + 3 * G3, z3 = z0 - 1 + 3 * G3;
  var n = 0;
  var t;
  t = 0.6 - x0 * x0 - y0 * y0 - z0 * z0;
  if (t > 0) { t *= t; n += t * t * grad3(seed, i, j, k, x0, y0, z0, s); }
  t = 0.6 - x1 * x1 - y1 * y1 - z1 * z1;
  if (t > 0) { t *= t; n += t * t * grad3(seed, i + i1, j + j1, k + k1, x1, y1, z1, s); }
  t = 0.6 - x2 * x2 - y2 * y2 - z2 * z2;
  if (t > 0) { t *= t; n += t * t * grad3(seed, i + i2, j + j2, k + k2, x2, y2, z2, s); }
  t = 0.6 - x3 * x3 - y3 * y3 - z3 * z3;
  if (t > 0) { t *= t; n += t * t * grad3(seed, i + 1, j + 1, k + 1, x3, y3, z3, s); }
  return clamp(32 * n, -1, 1);
};

/* --- Worley / cellular noise：回傳 F1、F2 距離與 cell id --- */
V.worley2D = function (seed, x, z, salt) {
  var xi = Math.floor(x);
  var zi = Math.floor(z);
  var f1 = 1e9;
  var f2 = 1e9;
  var id = 0;
  for (var dz = -1; dz <= 1; dz++) {
    for (var dx = -1; dx <= 1; dx++) {
      var cx = xi + dx;
      var cz = zi + dz;
      var px = cx + randAt(seed, cx, 11, cz, salt);
      var pz = cz + randAt(seed, cx, 23, cz, salt);
      var ddx = px - x;
      var ddz = pz - z;
      var d = Math.sqrt(ddx * ddx + ddz * ddz);
      if (d < f1) { f2 = f1; f1 = d; id = hash2(seed, cx, cz, salt); }
      else if (d < f2) { f2 = d; }
    }
  }
  return { f1: f1, f2: f2, edge: f2 - f1, id: id };
};

V.worley3D = function (seed, x, y, z, salt) {
  var xi = Math.floor(x);
  var yi = Math.floor(y);
  var zi = Math.floor(z);
  var f1 = 1e9;
  var f2 = 1e9;
  var id = 0;
  for (var dz = -1; dz <= 1; dz++) {
    for (var dy = -1; dy <= 1; dy++) {
      for (var dx = -1; dx <= 1; dx++) {
        var cx = xi + dx;
        var cy = yi + dy;
        var cz = zi + dz;
        var px = cx + randAt(seed, cx, cy, cz, salt);
        var py = cy + randAt(seed, cx, cy + 57, cz, salt);
        var pz = cz + randAt(seed, cx, cy + 113, cz, salt);
        var ddx = px - x;
        var ddy = py - y;
        var ddz = pz - z;
        var d = Math.sqrt(ddx * ddx + ddy * ddy + ddz * ddz);
        if (d < f1) { f2 = f1; f1 = d; id = hashCoords(seed, cx, cy, cz, salt); }
        else if (d < f2) { f2 = d; }
      }
    }
  }
  return { f1: f1, f2: f2, edge: f2 - f1, id: id };
};

/* --- fBm 家族 --- */
function normSeed(seed) {
  return typeof seed === 'number' ? (seed >>> 0) : V.hashSeed(seed);
}
V.normSeed = normSeed;

V.fbm2D = function (seed, x, z, octaves, lacunarity, gain, salt) {
  var s = normSeed(seed);
  var oct = octaves || 4;
  var lac = lacunarity || 2;
  var g = gain === undefined ? 0.5 : gain;
  var amp = 1;
  var freq = 1;
  var sum = 0;
  var norm = 0;
  for (var i = 0; i < oct; i++) {
    sum += amp * V.perlin2D(s, x * freq, z * freq, (salt | 0) + i * 131);
    norm += amp;
    amp *= g;
    freq *= lac;
  }
  return norm > 0 ? sum / norm : 0;
};

V.fbm3D = function (seed, x, y, z, octaves, lacunarity, gain, salt) {
  var s = normSeed(seed);
  var oct = octaves || 3;
  var lac = lacunarity || 2;
  var g = gain === undefined ? 0.5 : gain;
  var amp = 1;
  var freq = 1;
  var sum = 0;
  var norm = 0;
  for (var i = 0; i < oct; i++) {
    sum += amp * V.perlin3D(s, x * freq, y * freq, z * freq, (salt | 0) + i * 137);
    norm += amp;
    amp *= g;
    freq *= lac;
  }
  return norm > 0 ? sum / norm : 0;
};

V.valueFbm2D = function (seed, x, z, octaves, salt) {
  var s = normSeed(seed);
  var amp = 1;
  var freq = 1;
  var sum = 0;
  var norm = 0;
  for (var i = 0; i < (octaves || 4); i++) {
    sum += amp * V.valueNoise2D(s, x * freq, z * freq, (salt | 0) + i * 149);
    norm += amp;
    amp *= 0.5;
    freq *= 2;
  }
  return sum / norm;
};

V.valueFbm3D = function (seed, x, y, z, octaves, salt) {
  var s = normSeed(seed);
  var amp = 1;
  var freq = 1;
  var sum = 0;
  var norm = 0;
  for (var i = 0; i < (octaves || 3); i++) {
    sum += amp * V.valueNoise3D(s, x * freq, y * freq, z * freq, (salt | 0) + i * 151);
    norm += amp;
    amp *= 0.5;
    freq *= 2;
  }
  return sum / norm;
};

/* ridged：1-|n| 再平方，山脊線最銳利處為 1 */
V.ridged2D = function (seed, x, z, octaves, salt) {
  var s = normSeed(seed);
  var amp = 0.5;
  var freq = 1;
  var sum = 0;
  var norm = 0;
  var weight = 1;
  for (var i = 0; i < (octaves || 4); i++) {
    var n = 1 - Math.abs(V.perlin2D(s, x * freq, z * freq, (salt | 0) + i * 157));
    n = n * n * weight;
    weight = clamp(n * 2, 0, 1);
    sum += n * amp;
    norm += amp;
    amp *= 0.5;
    freq *= 2.1;
  }
  return norm > 0 ? (sum / norm) * 2 - 1 : 0;
};

V.ridged3D = function (seed, x, y, z, octaves, salt) {
  var s = normSeed(seed);
  var amp = 0.5;
  var freq = 1;
  var sum = 0;
  var norm = 0;
  for (var i = 0; i < (octaves || 3); i++) {
    var n = 1 - Math.abs(V.perlin3D(s, x * freq, y * freq, z * freq, (salt | 0) + i * 163));
    sum += n * n * amp;
    norm += amp;
    amp *= 0.5;
    freq *= 2.1;
  }
  return norm > 0 ? (sum / norm) * 2 - 1 : 0;
};

/* billow：|n| 堆疊，雲朵/丘陵感 */
V.billow2D = function (seed, x, z, octaves, salt) {
  var s = normSeed(seed);
  var amp = 1;
  var freq = 1;
  var sum = 0;
  var norm = 0;
  for (var i = 0; i < (octaves || 4); i++) {
    sum += amp * Math.abs(V.perlin2D(s, x * freq, z * freq, (salt | 0) + i * 167));
    norm += amp;
    amp *= 0.5;
    freq *= 2;
  }
  return (sum / norm) * 2 - 1;
};

/* domain warping：用一組噪聲扭曲另一組的取樣座標，
 * 讓海岸線與山脈走向不再是單純的等高線。 */
V.warpedFbm2D = function (seed, x, z, warpStrength, salt) {
  var s = normSeed(seed);
  var strength = warpStrength === undefined ? 1 : warpStrength;
  var qx = V.fbm2D(s, x, z, 3, 2, 0.5, (salt | 0) + 1000);
  var qz = V.fbm2D(s, x + 5.2, z + 1.3, 3, 2, 0.5, (salt | 0) + 2000);
  var rx = V.fbm2D(s, x + strength * qx + 1.7, z + strength * qz + 9.2,
    3, 2, 0.5, (salt | 0) + 3000);
  var rz = V.fbm2D(s, x + strength * qx + 8.3, z + strength * qz + 2.8,
    3, 2, 0.5, (salt | 0) + 4000);
  return V.fbm2D(s, x + strength * rx, z + strength * rz, 4, 2, 0.5, salt | 0);
};

V.warpedFbm3D = function (seed, x, y, z, warpStrength, salt) {
  var s = normSeed(seed);
  var strength = warpStrength === undefined ? 1 : warpStrength;
  var qx = V.fbm3D(s, x, y, z, 2, 2, 0.5, (salt | 0) + 1100);
  var qy = V.fbm3D(s, x + 3.1, y + 7.7, z + 1.9, 2, 2, 0.5, (salt | 0) + 2100);
  var qz = V.fbm3D(s, x + 8.9, y + 2.3, z + 5.5, 2, 2, 0.5, (salt | 0) + 3100);
  return V.fbm3D(s,
    x + strength * qx, y + strength * qy, z + strength * qz,
    3, 2, 0.5, salt | 0);
};

/* 曲線整形工具：把噪聲分佈重新映射（大陸棚、山地陡峭度） */
function spline(points, t) {
  if (t <= points[0][0]) return points[0][1];
  for (var i = 1; i < points.length; i++) {
    if (t <= points[i][0]) {
      var x0 = points[i - 1][0];
      var y0 = points[i - 1][1];
      var x1 = points[i][0];
      var y1 = points[i][1];
      var u = (t - x0) / (x1 - x0);
      return lerp(y0, y1, smoothstep(u));
    }
  }
  return points[points.length - 1][1];
}
V.splineGen = spline;

function terrace(v, steps, sharpness) {
  var scaled = v * steps;
  var base = Math.floor(scaled);
  var frac = scaled - base;
  var shaped = smoothstep(clamp((frac - 0.5) * (sharpness || 2) + 0.5, 0, 1));
  return (base + shaped) / steps;
}
V.terraceGen = terrace;


/* =====================================================================
 * 3. 生態域（biomes）與氣候場
 * ===================================================================== */

var BIOME_LIST = [
  'plains', 'desert', 'snow', 'forest', 'birch_forest', 'taiga',
  'jungle', 'savanna', 'swamp', 'mountains', 'ocean', 'deep_ocean',
  'beach', 'river', 'mushroom', 'badlands', 'cherry_grove',
  'mangrove_swamp'
];
V.BIOME_LIST = BIOME_LIST;

var BIOME_INDEX = {};
for (var bi = 0; bi < BIOME_LIST.length; bi++) BIOME_INDEX[BIOME_LIST[bi]] = bi;
V.BIOME_INDEX = BIOME_INDEX;

/* 每個生態域：地表/次表方塊、樹木密度與種類、顏色（渲染染色用）、
 * 溫度/降雨（0..1）、生物生成提示、特色標籤、高度修正。 */
V.BIOMES = {
  plains: {
    zh: '平原', surfaceBlock: B.grass, subBlock: B.dirt,
    underwaterBlock: B.sand, treeDensity: 0.008,
    treeTypes: ['oak'], grassColor: '#7cbd4f', waterColor: '#3f76e4',
    temp: 0.55, rainfall: 0.45, heightOffset: 0, heightScale: 1,
    mobSpawns: ['pig', 'sheep', 'cow', 'chicken', 'horse'],
    features: ['flowers', 'tall_grass', 'village', 'pumpkin_patch']
  },
  desert: {
    zh: '沙漠', surfaceBlock: B.sand, subBlock: B.sandstone,
    underwaterBlock: B.sand, treeDensity: 0,
    treeTypes: [], grassColor: '#bfb755', waterColor: '#3f76e4',
    temp: 0.95, rainfall: 0.05, heightOffset: 1, heightScale: 0.8,
    mobSpawns: ['rabbit', 'husk'],
    features: ['cactus', 'dead_bush', 'desert_temple', 'desert_well', 'village']
  },
  snow: {
    zh: '雪原', surfaceBlock: B.snow, subBlock: B.dirt,
    underwaterBlock: B.gravel, treeDensity: 0.012,
    treeTypes: ['spruce'], grassColor: '#9db8a4', waterColor: '#3d57d6',
    temp: 0.05, rainfall: 0.35, heightOffset: 0, heightScale: 0.9,
    mobSpawns: ['rabbit', 'polar_bear', 'stray'],
    features: ['igloo', 'ice_spikes', 'village', 'frozen_lake']
  },
  forest: {
    zh: '森林', surfaceBlock: B.grass, subBlock: B.dirt,
    underwaterBlock: B.dirt, treeDensity: 0.045,
    treeTypes: ['oak', 'oak', 'birch'], grassColor: '#5fae3f',
    waterColor: '#3f76e4', temp: 0.55, rainfall: 0.6,
    heightOffset: 1, heightScale: 1.1,
    mobSpawns: ['pig', 'wolf', 'fox', 'bee'],
    features: ['flowers', 'mushrooms', 'fallen_log', 'beehive']
  },
  birch_forest: {
    zh: '樺木森林', surfaceBlock: B.grass, subBlock: B.dirt,
    underwaterBlock: B.dirt, treeDensity: 0.05,
    treeTypes: ['birch'], grassColor: '#6fbf4a', waterColor: '#3f76e4',
    temp: 0.55, rainfall: 0.55, heightOffset: 1, heightScale: 1,
    mobSpawns: ['sheep', 'bee'],
    features: ['flowers', 'tall_grass', 'beehive']
  },
  taiga: {
    zh: '針葉林', surfaceBlock: B.podzol, subBlock: B.dirt,
    underwaterBlock: B.gravel, treeDensity: 0.05,
    treeTypes: ['spruce', 'spruce', 'oak'], grassColor: '#4d8a4a',
    waterColor: '#3f76e4', temp: 0.25, rainfall: 0.5,
    heightOffset: 2, heightScale: 1.25,
    mobSpawns: ['wolf', 'fox', 'rabbit'],
    features: ['mushrooms', 'sweet_berry', 'village', 'boulder']
  },
  jungle: {
    zh: '叢林', surfaceBlock: B.grass, subBlock: B.dirt,
    underwaterBlock: B.dirt, treeDensity: 0.09,
    treeTypes: ['jungle', 'jungle', 'oak', 'bamboo'],
    grassColor: '#3fae2a', waterColor: '#14a38a',
    temp: 0.9, rainfall: 0.95, heightOffset: 2, heightScale: 1.2,
    mobSpawns: ['parrot', 'ocelot', 'panda'],
    features: ['bamboo', 'melon_patch', 'vines', 'jungle_temple']
  },
  savanna: {
    zh: '莽原', surfaceBlock: B.grass, subBlock: B.dirt,
    underwaterBlock: B.sand, treeDensity: 0.012,
    treeTypes: ['acacia'], grassColor: '#b5b84f', waterColor: '#3f76e4',
    temp: 0.85, rainfall: 0.25, heightOffset: 1, heightScale: 0.85,
    mobSpawns: ['horse', 'llama', 'armadillo'],
    features: ['tall_grass', 'village', 'acacia']
  },
  swamp: {
    zh: '沼澤', surfaceBlock: B.grass, subBlock: B.mud,
    underwaterBlock: B.clay, treeDensity: 0.02,
    treeTypes: ['oak_swamp'], grassColor: '#4c7a3f', waterColor: '#617b64',
    temp: 0.7, rainfall: 0.8, heightOffset: -2, heightScale: 0.45,
    mobSpawns: ['frog', 'slime', 'witch'],
    features: ['witch_hut', 'lily_pad', 'clay_patch', 'mushrooms']
  },
  mountains: {
    zh: '山地', surfaceBlock: B.stone, subBlock: B.stone,
    underwaterBlock: B.gravel, treeDensity: 0.006,
    treeTypes: ['spruce'], grassColor: '#6a9a5f', waterColor: '#3f76e4',
    temp: 0.3, rainfall: 0.4, heightOffset: 8, heightScale: 2.2,
    mobSpawns: ['goat', 'llama'],
    features: ['emerald_ore', 'exposed_stone', 'snow_caps', 'boulder']
  },
  ocean: {
    zh: '海洋', surfaceBlock: B.sand, subBlock: B.dirt,
    underwaterBlock: B.sand, treeDensity: 0,
    treeTypes: [], grassColor: '#7cbd4f', waterColor: '#1c4fd8',
    temp: 0.5, rainfall: 0.5, heightOffset: -6, heightScale: 0.6,
    mobSpawns: ['squid', 'cod', 'dolphin'],
    features: ['kelp', 'seagrass', 'shipwreck', 'ocean_ruin']
  },
  deep_ocean: {
    zh: '深海', surfaceBlock: B.gravel, subBlock: B.dirt,
    underwaterBlock: B.gravel, treeDensity: 0,
    treeTypes: [], grassColor: '#7cbd4f', waterColor: '#0d2a8a',
    temp: 0.4, rainfall: 0.5, heightOffset: -12, heightScale: 0.5,
    mobSpawns: ['squid', 'glow_squid', 'guardian'],
    features: ['kelp', 'magma_vents', 'shipwreck']
  },
  beach: {
    zh: '沙灘', surfaceBlock: B.sand, subBlock: B.sand,
    underwaterBlock: B.sand, treeDensity: 0.001,
    treeTypes: ['oak'], grassColor: '#8fbf5f', waterColor: '#3f76e4',
    temp: 0.65, rainfall: 0.4, heightOffset: -1, heightScale: 0.4,
    mobSpawns: ['turtle', 'crab'],
    features: ['sugar_cane', 'seashell', 'buried_treasure']
  },
  river: {
    zh: '河流', surfaceBlock: B.sand, subBlock: B.clay,
    underwaterBlock: B.clay, treeDensity: 0,
    treeTypes: [], grassColor: '#6fbf4a', waterColor: '#3f76e4',
    temp: 0.55, rainfall: 0.6, heightOffset: -3, heightScale: 0.3,
    mobSpawns: ['salmon', 'squid'],
    features: ['clay_patch', 'sugar_cane', 'gravel_bed']
  },
  mushroom: {
    zh: '蘑菇島', surfaceBlock: B.mycelium, subBlock: B.dirt,
    underwaterBlock: B.dirt, treeDensity: 0,
    treeTypes: ['mushroom_big'], grassColor: '#7a6a8a',
    waterColor: '#3f76e4', temp: 0.6, rainfall: 0.7,
    heightOffset: 1, heightScale: 0.7,
    mobSpawns: ['mooshroom'],
    features: ['giant_mushroom', 'mushrooms']
  },
  badlands: {
    zh: '惡地', surfaceBlock: B.terracotta, subBlock: B.terracotta,
    underwaterBlock: B.sand, treeDensity: 0.001,
    treeTypes: ['oak_dead'], grassColor: '#a87a4f', waterColor: '#3f76e4',
    temp: 0.9, rainfall: 0.08, heightOffset: 4, heightScale: 1.3,
    mobSpawns: ['rabbit'],
    features: ['terracotta_bands', 'gold_ore_surface', 'cactus', 'mesa_spires']
  },
  cherry_grove: {
    zh: '櫻花林', surfaceBlock: B.grass, subBlock: B.dirt,
    underwaterBlock: B.dirt, treeDensity: 0.055,
    treeTypes: ['cherry'], grassColor: '#8fd45f', waterColor: '#4f8ae4',
    temp: 0.5, rainfall: 0.55, heightOffset: 3, heightScale: 1.15,
    mobSpawns: ['pig', 'bee', 'sheep'],
    features: ['flowers', 'petals', 'beehive']
  },
  mangrove_swamp: {
    zh: '紅樹林沼澤', surfaceBlock: B.mud, subBlock: B.mud,
    underwaterBlock: B.mud, treeDensity: 0.04,
    treeTypes: ['mangrove'], grassColor: '#3f7a4a', waterColor: '#3a7a6a',
    temp: 0.8, rainfall: 0.9, heightOffset: -2, heightScale: 0.4,
    mobSpawns: ['frog', 'tropical_fish'],
    features: ['mangrove_roots', 'mud_patch', 'lily_pad']
  }
};

V.biomeNameZh = function (key) {
  var b = V.BIOMES[key];
  return b ? b.zh : String(key);
};

V.biomeByIndex = function (idx) {
  return BIOME_LIST[idx] || 'plains';
};

/* 氣候場：大陸度、侵蝕、山峰、溫度、濕度、河流、怪異度。
 * 全部是低頻 warped fBm，尺度以「方塊」為單位除以波長。 */
var fieldsCache = {};
var fieldsCacheSize = 0;
function climateFields(seed, x, z) {
  var s = normSeed(seed);
  var xi = Math.floor(x);
  var zi = Math.floor(z);
  var key = s + ':' + xi + ',' + zi;
  var hit = fieldsCache[key];
  if (hit) return hit;
  /* 低頻場以少量 octave + 單次 domain warp 取得，
   * 保持海岸彎曲感同時讓 heightAt 足夠快（熱路徑）。 */
  var warpX = V.valueNoise2D(s, xi / 300, zi / 300, SALT.continent + 900);
  var warpZ = V.valueNoise2D(s, xi / 300 + 7.3, zi / 300 + 2.9,
    SALT.continent + 901);
  var wx = xi + warpX * 55;
  var wz = zi + warpZ * 55;
  var continent = clamp(V.fbm2D(s, wx / 420, wz / 420, 3, 2, 0.5,
    SALT.continent) * 1.38, -1, 1);
  var erosion = clamp(V.fbm2D(s, xi / 260, zi / 260, 3, 2, 0.5,
    SALT.erosion) * 1.35, -1, 1);
  var peaks = V.ridged2D(s, xi / 190, zi / 190, 3, SALT.peaks);
  /* fBm 分佈集中於 0 附近，放大後溫度/濕度極端值才會出現，
   * 沙漠、雪原、叢林等生態域才有合理佔比 */
  var temperature = clamp(V.fbm2D(s, xi / 520, zi / 520, 2, 2, 0.5,
    SALT.temperature) * 1.65, -1, 1);
  var moisture = clamp(V.fbm2D(s, xi / 460, zi / 460, 2, 2, 0.5,
    SALT.moisture) * 1.6, -1, 1);
  var weird = clamp(V.fbm2D(s, xi / 340, zi / 340, 2, 2, 0.5,
    SALT.weirdness) * 1.6, -1, 1);
  var riverRaw = V.fbm2D(s, (xi + warpZ * 70) / 300,
    (zi + warpX * 70) / 300, 2, 2, 0.5, SALT.river);
  var fields = {
    continent: continent,
    erosion: erosion,
    peaks: peaks,
    temperature: temperature,
    moisture: moisture,
    weirdness: weird,
    riverRaw: riverRaw,
    riverDist: Math.abs(riverRaw)
  };
  if (fieldsCacheSize > 32768) { fieldsCache = {}; fieldsCacheSize = 0; }
  fieldsCache[key] = fields;
  fieldsCacheSize++;
  return fields;
}
V.climateAt = function (seed, x, z) {
  var f = climateFields(seed, x, z);
  return {
    continent: f.continent,
    erosion: f.erosion,
    peaks: f.peaks,
    temperature: (f.temperature + 1) / 2,
    moisture: (f.moisture + 1) / 2,
    weirdness: f.weirdness,
    riverDist: f.riverDist
  };
};

/* 大陸度 -> 基礎海拔的 spline：深海溝、大陸棚、海岸、內陸高原。
 * SEA=26，陸地表面約 27..36，山地另由 peaks 疊加。 */
var CONTINENT_SPLINE = [
  [-1.0, 9], [-0.55, 13], [-0.32, 19], [-0.16, 24],
  [-0.05, 26.5], [0.05, 28.5], [0.3, 31], [0.6, 33.5], [1.0, 36]
];

function baseHeightFromFields(seed, x, z, f) {
  var s = normSeed(seed);
  var h = spline(CONTINENT_SPLINE, f.continent);
  /* 侵蝕低（erosion 高）= 平坦；侵蝕高 = 起伏大 */
  var relief = clamp(0.55 - f.erosion * 0.55, 0.12, 1.15);
  var hills = V.fbm2D(s, x / 85, z / 85, 3, 2, 0.5, SALT.detail);
  h += hills * 4.2 * relief;
  var detail = V.fbm2D(s, x / 26, z / 26, 2, 2, 0.5, SALT.detail + 7);
  h += detail * 1.1 * relief;
  /* 山峰：只在內陸且侵蝕場允許時隆起，ridged 形成山脊 */
  var inland = clamp((f.continent - 0.02) * 3.2, 0, 1);
  var mountainMask = clamp((0.35 - f.erosion) * 1.6, 0, 1) * inland;
  var ridge = clamp((f.peaks - 0.18) * 1.7, 0, 1);
  h += ridge * ridge * 21 * mountainMask;
  h += clamp(f.peaks, 0, 1) * 3.5 * mountainMask;
  /* 海底地形：海山與海溝 */
  if (f.continent < -0.1) {
    var seafloor = V.ridged2D(s, x / 130, z / 130, 3, SALT.detail + 21);
    h += clamp(seafloor, 0, 1) * 4.5 * clamp((-f.continent - 0.1) * 2, 0, 1);
  }
  /* 河流切割：riverRaw 近 0 的帶狀區域壓低到水面附近，
   * 只在陸地低地發生，山區河流變成峽谷溪流（壓低較少）。 */
  var riverWidth = 0.045;
  if (f.continent > -0.02 && f.riverDist < riverWidth * 3) {
    var t = clamp(1 - f.riverDist / (riverWidth * 3), 0, 1);
    var carve = smoothstep(t);
    var riverBed = SEA - 2.2 + detail * 0.5;
    var strength = clamp(1.15 - Math.max(0, h - SEA) * 0.045, 0.25, 1);
    h = lerp(h, Math.min(h, riverBed), carve * strength);
  }
  return h;
}

/* 生態域判定：先看海拔/水域，再看溫度×濕度矩陣，
 * 最後以 weirdness 插入稀有域（蘑菇島、櫻花林、惡地）。 */
function biomeFromFields(f, h) {
  var temp = (f.temperature + 1) / 2;
  var moist = (f.moisture + 1) / 2;
  if (h < SEA - 9) return 'deep_ocean';
  if (h < SEA - 1.2) {
    if (f.weirdness > 0.78 && f.continent < -0.05 && h > SEA - 7) {
      return 'mushroom';
    }
    return 'ocean';
  }
  var isRiver = f.continent > -0.02 && f.riverDist < 0.05 && h < SEA + 1.6;
  if (isRiver) {
    if (temp > 0.72 && moist > 0.68) return 'mangrove_swamp';
    if (temp > 0.62 && moist > 0.62) return 'swamp';
    return 'river';
  }
  if (h < SEA + 0.15) {
    if (temp > 0.68 && moist > 0.66) return 'mangrove_swamp';
    if (temp > 0.6 && moist > 0.64) return 'swamp';
    return 'beach';
  }
  if (h > SEA + 13) return 'mountains';
  if (f.weirdness > 0.8 && h > SEA + 1 && h < SEA + 6 && f.continent < 0.12) {
    return 'mushroom';
  }
  if (temp < 0.22) {
    return moist > 0.42 ? 'taiga' : 'snow';
  }
  if (temp < 0.36) {
    if (moist > 0.55) return 'taiga';
    if (h > SEA + 7) return 'mountains';
    return 'snow';
  }
  if (temp > 0.72) {
    if (moist < 0.3) {
      return f.weirdness > 0.28 ? 'badlands' : 'desert';
    }
    if (moist < 0.42) return 'savanna';
    if (moist > 0.72) {
      return f.weirdness < -0.35 ? 'mangrove_swamp' : 'jungle';
    }
    return 'jungle';
  }
  if (temp > 0.62) {
    if (moist < 0.3) return 'savanna';
    if (moist > 0.7) return 'swamp';
    if (moist > 0.52) return 'forest';
    return 'plains';
  }
  /* 溫帶 */
  if (f.weirdness > 0.42 && moist > 0.38 && moist < 0.72 && h > SEA + 2) {
    return 'cherry_grove';
  }
  if (moist > 0.68) return 'forest';
  if (moist > 0.5) {
    return f.weirdness < -0.18 ? 'birch_forest' : 'forest';
  }
  if (moist > 0.34) {
    return f.weirdness > 0.22 ? 'birch_forest' : 'plains';
  }
  return 'plains';
}

/* 高度快取：樹木/結構會反覆查詢鄰近座標，LRU 簡化為滿了就清空 */
var heightCache = {};
var heightCacheSize = 0;
var biomeCache = {};
var biomeCacheSize = 0;

function cacheKey(seed, x, z) {
  return seed + ':' + x + ',' + z;
}

/* 原始高度（含生態域修正與邊界平滑）：
 * 以中心權重 0.55 + 四鄰（±6 格）各 0.1125 混合，
 * 讓生態域邊界的 heightOffset 不產生懸崖斷層。 */
function rawHeightAt(seed, x, z) {
  var s = normSeed(seed);
  var f = climateFields(s, x, z);
  var h = baseHeightFromFields(s, x, z, f);
  /* 生態域高度修正改以連續場混合，避免邊界懸崖：
   * 沼澤低地由河流/海岸場自然形成，山地由 peaks 隆起，
   * 此處只加濕度相關的微幅沉降（連續函式）。 */
  var moist = (f.moisture + 1) / 2;
  var temp = (f.temperature + 1) / 2;
  if (h > SEA && h < SEA + 4 && moist > 0.68 && temp > 0.55) {
    h -= (moist - 0.68) * 3.2;
  }
  return h;
}

V.heightFloatAt = function (seed, x, z) {
  var s = normSeed(seed);
  var h = rawHeightAt(s, x, z);
  /* 氣候場本身連續，生態域邊界高度自然平滑，無需鄰近取樣 */
  h += V.valueNoise2D(s, x / 7, z / 7, SALT.detail + 33) * 0.55;
  return clamp(h, 4, WORLD_H - 6);
};

V.heightAt = function (seed, x, z) {
  var s = normSeed(seed);
  var xi = Math.floor(x);
  var zi = Math.floor(z);
  var key = cacheKey(s, xi, zi);
  var hit = heightCache[key];
  if (hit !== undefined) return hit;
  var h = Math.floor(V.heightFloatAt(s, xi, zi));
  h = clamp(h, 3, WORLD_H - 7);
  if (heightCacheSize > 16384) { heightCache = {}; heightCacheSize = 0; }
  heightCache[key] = h;
  heightCacheSize++;
  return h;
};

V.biomeAt = function (seed, x, z) {
  var s = normSeed(seed);
  var xi = Math.floor(x);
  var zi = Math.floor(z);
  var key = cacheKey(s, xi, zi);
  var hit = biomeCache[key];
  if (hit !== undefined) return hit;
  var f = climateFields(s, xi, zi);
  var h = baseHeightFromFields(s, xi, zi, f);
  var biome = biomeFromFields(f, h);
  if (biomeCacheSize > 16384) { biomeCache = {}; biomeCacheSize = 0; }
  biomeCache[key] = biome;
  biomeCacheSize++;
  return biome;
};

V.biomeIndexAt = function (seed, x, z) {
  return BIOME_INDEX[V.biomeAt(seed, x, z)];
};

/* 坡度估計（結構選址、樹木判定用） */
V.slopeAt = function (seed, x, z) {
  var h = V.heightAt(seed, x, z);
  var dx = Math.abs(V.heightAt(seed, x + 1, z) - h);
  var dz = Math.abs(V.heightAt(seed, x, z + 1) - h);
  var dx2 = Math.abs(V.heightAt(seed, x - 1, z) - h);
  var dz2 = Math.abs(V.heightAt(seed, x, z - 1) - h);
  return Math.max(dx, dz, dx2, dz2);
};

V.isOceanBiome = function (key) {
  return key === 'ocean' || key === 'deep_ocean';
};

V.isColdBiome = function (key) {
  return key === 'snow' || key === 'taiga' || key === 'mountains';
};

V.isDryBiome = function (key) {
  return key === 'desert' || key === 'badlands' || key === 'savanna';
};

V.isWetBiome = function (key) {
  return key === 'swamp' || key === 'mangrove_swamp' ||
    key === 'jungle' || key === 'river';
};

/* 溫度隨海拔遞減（雪線判定） */
V.temperatureAt = function (seed, x, y, z) {
  var f = climateFields(seed, x, z);
  var t = (f.temperature + 1) / 2;
  t -= Math.max(0, y - SEA) * 0.018;
  return clamp(t, 0, 1);
};

V.moistureAt = function (seed, x, z) {
  var f = climateFields(seed, x, z);
  return clamp((f.moisture + 1) / 2, 0, 1);
};

/* 雪線高度：溫度越低雪線越低 */
function snowLineAt(seed, x, z) {
  var t = V.temperatureAt(seed, x, SEA, z);
  return SEA + 4 + t * 30;
}
V.snowLineAt = snowLineAt;


/* =====================================================================
 * 4. Chunk 建構上下文：裁剪寫入、幾何原語
 * 所有寫入都以世界座標進行，超出本 chunk 自動裁剪，
 * 因此樹冠/結構跨 chunk 時每塊各自渲染自己那一份，結果無縫。
 * ===================================================================== */

function idx(x, y, z) {
  return (y * CHUNK + z) * CHUNK + x;
}
V.chunkIndex = idx;

function makeContext(seed, cx, cz) {
  return {
    seed: normSeed(seed),
    cx: cx,
    cz: cz,
    ox: cx * CHUNK,
    oz: cz * CHUNK,
    blocks: new Uint8Array(CHUNK * WORLD_H * CHUNK),
    meta: new Uint8Array(CHUNK * WORLD_H * CHUNK),
    biomes: new Uint8Array(CHUNK * CHUNK),
    heightmap: new Uint8Array(CHUNK * CHUNK),
    surfaceY: new Int16Array(CHUNK * CHUNK),
    biomeKeys: new Array(CHUNK * CHUNK)
  };
}

function inChunk(ctx, wx, y, wz) {
  return wx >= ctx.ox && wx < ctx.ox + CHUNK &&
    wz >= ctx.oz && wz < ctx.oz + CHUNK &&
    y >= 0 && y < WORLD_H;
}

function setBlock(ctx, wx, y, wz, id, meta) {
  if (!inChunk(ctx, wx, y, wz)) return false;
  var i = idx(wx - ctx.ox, y, wz - ctx.oz);
  ctx.blocks[i] = id;
  ctx.meta[i] = meta || 0;
  return true;
}

function getBlock(ctx, wx, y, wz) {
  if (!inChunk(ctx, wx, y, wz)) return B.air;
  return ctx.blocks[idx(wx - ctx.ox, y, wz - ctx.oz)];
}

function getMeta(ctx, wx, y, wz) {
  if (!inChunk(ctx, wx, y, wz)) return 0;
  return ctx.meta[idx(wx - ctx.ox, y, wz - ctx.oz)];
}

/* 只覆寫可替換方塊（空氣/水/植物），保護已放置的結構與樹幹 */
function isReplaceable(id) {
  return id === B.air || id === B.water || id === B.tall_grass ||
    id === B.flower_red || id === B.flower_yellow || id === B.sapling ||
    id === B.mushroom || id === B.snow || id === B.kelp;
}
V.isReplaceableGen = isReplaceable;

function isSolidGen(id) {
  return id !== B.air && id !== B.water && id !== B.lava &&
    id !== B.tall_grass && id !== B.flower_red &&
    id !== B.flower_yellow && id !== B.sapling && id !== B.mushroom &&
    id !== B.sugar_cane && id !== B.wheat_crop && id !== B.kelp &&
    id !== B.coral && id !== B.cobweb && id !== B.torch &&
    id !== B.ladder && id !== B.rail && id !== B.redstone_wire &&
    id !== B.pressure_plate && id !== B.button && id !== B.lever &&
    id !== B.sign && id !== B.bamboo;
}
V.isSolidGen = isSolidGen;

function setIfReplaceable(ctx, wx, y, wz, id, meta) {
  if (!inChunk(ctx, wx, y, wz)) return false;
  var cur = getBlock(ctx, wx, y, wz);
  if (!isReplaceable(cur)) return false;
  return setBlock(ctx, wx, y, wz, id, meta);
}

/* 葉子專用：不覆寫樹幹與實心方塊 */
function setLeaf(ctx, wx, y, wz, id) {
  if (!inChunk(ctx, wx, y, wz)) return false;
  var cur = getBlock(ctx, wx, y, wz);
  if (cur !== B.air && cur !== B.snow) return false;
  return setBlock(ctx, wx, y, wz, id, 0);
}

function fillBox(ctx, x0, y0, z0, x1, y1, z1, id, meta) {
  var xa = Math.min(x0, x1);
  var xb = Math.max(x0, x1);
  var ya = Math.min(y0, y1);
  var yb = Math.max(y0, y1);
  var za = Math.min(z0, z1);
  var zb = Math.max(z0, z1);
  for (var y = ya; y <= yb; y++) {
    for (var z = za; z <= zb; z++) {
      for (var x = xa; x <= xb; x++) {
        setBlock(ctx, x, y, z, id, meta);
      }
    }
  }
}

function hollowBox(ctx, x0, y0, z0, x1, y1, z1, id, meta) {
  var xa = Math.min(x0, x1);
  var xb = Math.max(x0, x1);
  var ya = Math.min(y0, y1);
  var yb = Math.max(y0, y1);
  var za = Math.min(z0, z1);
  var zb = Math.max(z0, z1);
  for (var y = ya; y <= yb; y++) {
    for (var z = za; z <= zb; z++) {
      for (var x = xa; x <= xb; x++) {
        if (x === xa || x === xb || y === ya || y === yb ||
            z === za || z === zb) {
          setBlock(ctx, x, y, z, id, meta);
        }
      }
    }
  }
}

function wallsBox(ctx, x0, y0, z0, x1, y1, z1, id, meta) {
  var xa = Math.min(x0, x1);
  var xb = Math.max(x0, x1);
  var ya = Math.min(y0, y1);
  var yb = Math.max(y0, y1);
  var za = Math.min(z0, z1);
  var zb = Math.max(z0, z1);
  for (var y = ya; y <= yb; y++) {
    for (var z = za; z <= zb; z++) {
      for (var x = xa; x <= xb; x++) {
        if (x === xa || x === xb || z === za || z === zb) {
          setBlock(ctx, x, y, z, id, meta);
        }
      }
    }
  }
}

function fillSphere(ctx, cx, cy, cz, r, id, meta, hollow) {
  var ri = Math.ceil(r);
  for (var dy = -ri; dy <= ri; dy++) {
    for (var dz = -ri; dz <= ri; dz++) {
      for (var dx = -ri; dx <= ri; dx++) {
        var d = Math.sqrt(dx * dx + dy * dy + dz * dz);
        if (d <= r && (!hollow || d > r - 1)) {
          setBlock(ctx, cx + dx, cy + dy, cz + dz, id, meta);
        }
      }
    }
  }
}

function fillEllipsoid(ctx, cx, cy, cz, rx, ry, rz, id, meta) {
  var xi = Math.ceil(rx);
  var yi = Math.ceil(ry);
  var zi = Math.ceil(rz);
  for (var dy = -yi; dy <= yi; dy++) {
    for (var dz = -zi; dz <= zi; dz++) {
      for (var dx = -xi; dx <= xi; dx++) {
        var q = (dx * dx) / (rx * rx) + (dy * dy) / (ry * ry) +
          (dz * dz) / (rz * rz);
        if (q <= 1) setBlock(ctx, cx + dx, cy + dy, cz + dz, id, meta);
      }
    }
  }
}

function carveEllipsoid(ctx, cx, cy, cz, rx, ry, rz, protectBedrock) {
  var xi = Math.ceil(rx);
  var yi = Math.ceil(ry);
  var zi = Math.ceil(rz);
  for (var dy = -yi; dy <= yi; dy++) {
    for (var dz = -zi; dz <= zi; dz++) {
      for (var dx = -xi; dx <= xi; dx++) {
        var q = (dx * dx) / (rx * rx) + (dy * dy) / (ry * ry) +
          (dz * dz) / (rz * rz);
        if (q > 1) continue;
        var wx = cx + dx;
        var y = cy + dy;
        var wz = cz + dz;
        if (protectBedrock && getBlock(ctx, wx, y, wz) === B.bedrock) continue;
        setBlock(ctx, wx, y, wz, B.air, 0);
      }
    }
  }
}

function fillDisc(ctx, cx, y, cz, r, id, meta) {
  var ri = Math.ceil(r);
  for (var dz = -ri; dz <= ri; dz++) {
    for (var dx = -ri; dx <= ri; dx++) {
      if (dx * dx + dz * dz <= r * r + 0.5) {
        setBlock(ctx, cx + dx, y, cz + dz, id, meta);
      }
    }
  }
}

function fillCylinder(ctx, cx, y0, y1, cz, r, id, meta, hollow) {
  for (var y = y0; y <= y1; y++) {
    var ri = Math.ceil(r);
    for (var dz = -ri; dz <= ri; dz++) {
      for (var dx = -ri; dx <= ri; dx++) {
        var d2 = dx * dx + dz * dz;
        if (d2 <= r * r + 0.5 && (!hollow || d2 > (r - 1) * (r - 1))) {
          setBlock(ctx, cx + dx, y, cz + dz, id, meta);
        }
      }
    }
  }
}

function drawLine(ctx, x0, y0, z0, x1, y1, z1, id, meta) {
  var steps = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0),
    Math.abs(z1 - z0), 1);
  for (var i = 0; i <= steps; i++) {
    var t = i / steps;
    setBlock(ctx,
      Math.round(lerp(x0, x1, t)),
      Math.round(lerp(y0, y1, t)),
      Math.round(lerp(z0, z1, t)), id, meta);
  }
}

function column(ctx, wx, y0, y1, wz, id, meta) {
  var ya = Math.min(y0, y1);
  var yb = Math.max(y0, y1);
  for (var y = ya; y <= yb; y++) setBlock(ctx, wx, y, wz, id, meta);
}

/* 朝向向量：0北(-z) 1東(+x) 2南(+z) 3西(-x) */
var DIRS = [
  { x: 0, z: -1, meta: META.north, name: 'north', zh: '北' },
  { x: 1, z: 0, meta: META.east, name: 'east', zh: '東' },
  { x: 0, z: 1, meta: META.south, name: 'south', zh: '南' },
  { x: -1, z: 0, meta: META.west, name: 'west', zh: '西' }
];
V.GEN_DIRS = DIRS;

function rotateLocal(dx, dz, facing) {
  /* facing 0..3，把本地座標（前 = -z）旋轉到世界 */
  if (facing === 0) return { x: dx, z: dz };
  if (facing === 1) return { x: -dz, z: dx };
  if (facing === 2) return { x: -dx, z: -dz };
  return { x: dz, z: -dx };
}

/* =====================================================================
 * 5. 地形柱填充：基岩、深板岩、石層、地表、水體
 * ===================================================================== */

function bedrockHeight(seed, wx, wz) {
  /* y=0 全基岩，y=1..3 機率遞減的鋸齒基岩層 */
  var r = rand2(seed, wx, wz, SALT.bedrock);
  if (r < 0.25) return 1;
  if (r < 0.55) return 2;
  if (r < 0.82) return 3;
  return 4;
}

function surfaceBlockFor(ctx, wx, wz, biome, h) {
  var def = V.BIOMES[biome];
  var seed = ctx.seed;
  var underWater = h < SEA;
  if (underWater) {
    /* 水下地表：依噪聲混砂/礫石/黏土/泥土 */
    var n = V.valueNoise2D(seed, wx / 18, wz / 18, SALT.surface + 1);
    var n2 = V.valueNoise2D(seed, wx / 9, wz / 9, SALT.surface + 2);
    if (biome === 'deep_ocean') {
      return n > 0.25 ? B.dirt : B.gravel;
    }
    if (biome === 'river' || biome === 'swamp' || biome === 'mangrove_swamp') {
      if (n2 > 0.45) return B.clay;
      return n > 0 ? B.mud : B.sand;
    }
    if (biome === 'ocean') {
      if (n > 0.55) return B.clay;
      if (n < -0.5) return B.gravel;
      return B.sand;
    }
    return def.underwaterBlock;
  }
  if (biome === 'mountains') {
    var snowLine = snowLineAt(seed, wx, wz);
    if (h >= snowLine) return B.snow;
    var slope = V.slopeAt(seed, wx, wz);
    if (slope >= 2 || h > SEA + 9) {
      var rn = rand2(seed, wx, wz, SALT.surface + 3);
      if (rn < 0.12) return B.gravel;
      if (rn < 0.2) return B.cobblestone;
      return B.stone;
    }
    return B.grass;
  }
  if (biome === 'badlands') {
    return badlandsBandBlock(seed, wx, h, wz, true);
  }
  if (biome === 'desert' || biome === 'beach') return B.sand;
  if (biome === 'snow') return B.snow;
  if (biome === 'mushroom') return B.mycelium;
  if (biome === 'taiga') {
    var tn = rand2(seed, wx, wz, SALT.surface + 4);
    if (tn < 0.55) return B.podzol;
    if (tn < 0.7) return B.coarse_dirt;
    return B.grass;
  }
  if (biome === 'mangrove_swamp') return B.mud;
  if (biome === 'swamp') {
    var sn = rand2(seed, wx, wz, SALT.surface + 5);
    return sn < 0.18 ? B.mud : B.grass;
  }
  /* 高山雪帽（任何生態域高於雪線） */
  if (h >= snowLineAt(seed, wx, wz) && h > SEA + 8) return B.snow;
  return def.surfaceBlock;
}

function badlandsBandBlock(seed, wx, y, wz, isSurface) {
  /* 惡地陶土色帶：以 y 為主、噪聲擾動邊界 */
  var warp = V.valueNoise2D(seed, wx / 24, wz / 24, SALT.surface + 6) * 2.2;
  var band = Math.floor(y + warp);
  var palette = [
    B.terracotta, B.terracotta, B.sand, B.terracotta,
    B.concrete, B.terracotta, B.sandstone, B.terracotta,
    B.terracotta, B.gravel, B.terracotta, B.concrete
  ];
  var pick = palette[((band % palette.length) + palette.length) % palette.length];
  if (isSurface && rand2(seed, wx, wz, SALT.surface + 7) < 0.06) {
    return B.coarse_dirt;
  }
  return pick;
}

function subBlockFor(ctx, wx, wz, biome, depth, h) {
  var def = V.BIOMES[biome];
  if (biome === 'desert' || biome === 'beach') {
    return depth <= 3 ? B.sand : B.sandstone;
  }
  if (biome === 'badlands') {
    return badlandsBandBlock(ctx.seed, wx, h - depth, wz, false);
  }
  if (biome === 'mountains') return B.stone;
  if (biome === 'snow') return depth <= 2 ? B.dirt : B.stone;
  if (h < SEA) {
    if (depth <= 2) return def.underwaterBlock;
    return B.dirt;
  }
  if (depth <= 3) {
    var r = randAt(ctx.seed, wx, h - depth, wz, SALT.surface + 8);
    if (r < 0.08) return B.coarse_dirt;
    if (r < 0.13) return B.gravel;
    return def.subBlock;
  }
  return B.stone;
}

function fillColumn(ctx, wx, wz) {
  var seed = ctx.seed;
  var lx = wx - ctx.ox;
  var lz = wz - ctx.oz;
  var h = V.heightAt(seed, wx, wz);
  var biome = V.biomeAt(seed, wx, wz);
  var ci = lz * CHUNK + lx;
  ctx.surfaceY[ci] = h;
  ctx.biomeKeys[ci] = biome;
  ctx.biomes[ci] = BIOME_INDEX[biome];
  ctx.heightmap[ci] = h;

  var bedrockTop = bedrockHeight(seed, wx, wz);
  /* 深板岩過渡帶：y<10 全深板岩，10..15 噪聲混合 */
  var deepNoise = V.valueNoise3D(seed, wx / 9, 0, wz / 9, SALT.surface + 9);
  var deepslateTop = 10 + Math.floor((deepNoise + 1) * 3);

  for (var y = 0; y <= h; y++) {
    var id;
    if (y < bedrockTop) {
      id = B.bedrock;
    } else if (y === h) {
      id = surfaceBlockFor(ctx, wx, wz, biome, h);
    } else if (h - y <= 4 && y > deepslateTop) {
      id = subBlockFor(ctx, wx, wz, biome, h - y, h);
    } else if (y <= deepslateTop) {
      var mix = randAt(seed, wx, y, wz, SALT.surface + 10);
      var deepChance = clamp((deepslateTop - y) / 6 + 0.35, 0, 1);
      id = mix < deepChance ? B.deepslate : B.stone;
      if (id === B.deepslate && randAt(seed, wx, y, wz, SALT.surface + 11) < 0.03) {
        id = B.tuff;
      }
    } else {
      id = B.stone;
    }
    setBlock(ctx, wx, y, wz, id, 0);
  }

  /* 水體：海平面以下填水；寒冷生態域表面結冰 */
  if (h < SEA) {
    var frozen = (biome === 'snow' || biome === 'taiga') ||
      V.temperatureAt(seed, wx, SEA, wz) < 0.16;
    var icePatch = frozen &&
      V.valueNoise2D(seed, wx / 14, wz / 14, SALT.icePatch) > -0.35;
    for (var wy = h + 1; wy <= SEA; wy++) {
      if (wy === SEA && icePatch) {
        var packed = rand2(seed, wx, wz, SALT.icePatch + 1) < 0.08;
        setBlock(ctx, wx, wy, wz, packed ? B.packed_ice : B.ice, 0);
      } else {
        setBlock(ctx, wx, wy, wz, B.water, 0);
      }
    }
    if (icePatch && rand2(seed, wx, wz, SALT.snowPatch) < 0.5) {
      setBlock(ctx, wx, SEA + 1, wz, B.snow, 0);
    }
  }

  /* 陸地雪層：雪原生態域與高山雪帽上再鋪一層雪（裝飾階段可覆寫） */
  if (h >= SEA && (biome === 'snow' ||
      (h >= snowLineAt(seed, wx, wz) && h > SEA + 8))) {
    if (getBlock(ctx, wx, h, wz) === B.snow ||
        getBlock(ctx, wx, h, wz) === B.grass) {
      setBlock(ctx, wx, h + 1, wz, B.snow, 0);
    }
  }
}

function fillTerrain(ctx) {
  for (var lz = 0; lz < CHUNK; lz++) {
    for (var lx = 0; lx < CHUNK; lx++) {
      fillColumn(ctx, ctx.ox + lx, ctx.oz + lz);
    }
  }
}


/* =====================================================================
 * 6. 地下團塊（blobs）與礦脈（ores）
 * 團塊/礦脈以「錨點 chunk」決定性生成：檢查本 chunk 與鄰近 chunk
 * 的錨點，形狀跨界時各自裁剪，結果無縫且不依賴鄰居資料。
 * ===================================================================== */

var BLOB_TYPES = [
  { name: 'granite', zh: '花崗岩', block: B.granite, attempts: 2,
    sizeMin: 18, sizeMax: 42, yMin: 6, yMax: 40, host: 'stone' },
  { name: 'diorite', zh: '閃長岩', block: B.diorite, attempts: 2,
    sizeMin: 18, sizeMax: 42, yMin: 6, yMax: 40, host: 'stone' },
  { name: 'andesite', zh: '安山岩', block: B.andesite, attempts: 2,
    sizeMin: 18, sizeMax: 42, yMin: 6, yMax: 40, host: 'stone' },
  { name: 'tuff', zh: '凝灰岩', block: B.tuff, attempts: 2,
    sizeMin: 14, sizeMax: 36, yMin: 2, yMax: 18, host: 'deep' },
  { name: 'calcite', zh: '方解石', block: B.calcite, attempts: 1,
    sizeMin: 10, sizeMax: 26, yMin: 8, yMax: 34, host: 'stone' },
  { name: 'dirt_pocket', zh: '泥土團', block: B.dirt, attempts: 3,
    sizeMin: 12, sizeMax: 30, yMin: 8, yMax: 42, host: 'stone' },
  { name: 'gravel_pocket', zh: '礫石團', block: B.gravel, attempts: 3,
    sizeMin: 12, sizeMax: 30, yMin: 8, yMax: 42, host: 'stone' },
  { name: 'clay_pocket', zh: '黏土團', block: B.clay, attempts: 1,
    sizeMin: 8, sizeMax: 20, yMin: 18, yMax: 30, host: 'any' },
  { name: 'sand_pocket', zh: '沙團', block: B.sand, attempts: 1,
    sizeMin: 8, sizeMax: 18, yMin: 20, yMax: 32, host: 'any' },
  { name: 'moss_pocket', zh: '苔蘚團', block: B.moss_block, attempts: 1,
    sizeMin: 8, sizeMax: 20, yMin: 12, yMax: 30, host: 'stone' }
];
V.BLOB_TYPES = BLOB_TYPES;

function hostMatches(host, id) {
  if (host === 'any') {
    return id === B.stone || id === B.deepslate || id === B.dirt ||
      id === B.gravel || id === B.sand;
  }
  if (host === 'deep') {
    return id === B.deepslate || id === B.stone || id === B.tuff;
  }
  return id === B.stone || id === B.deepslate ||
    id === B.granite || id === B.diorite || id === B.andesite;
}

/* 不規則團塊：隨機漫步 + 每步小球，形狀像真實地質團塊而非正球 */
function placeBlob(ctx, rng, cx, cy, cz, size, block, host) {
  var x = cx;
  var y = cy;
  var z = cz;
  var placed = 0;
  var steps = Math.max(4, Math.floor(size / 3));
  for (var i = 0; i < steps; i++) {
    var r = 1 + rng() * 1.6;
    var ri = Math.ceil(r);
    for (var dy = -ri; dy <= ri; dy++) {
      for (var dz = -ri; dz <= ri; dz++) {
        for (var dx = -ri; dx <= ri; dx++) {
          if (dx * dx + dy * dy + dz * dz > r * r + 0.4) continue;
          var wx = x + dx;
          var wy = y + dy;
          var wz = z + dz;
          if (wy < 1 || wy >= WORLD_H - 1) continue;
          if (!inChunk(ctx, wx, wy, wz)) continue;
          if (!hostMatches(host, getBlock(ctx, wx, wy, wz))) continue;
          setBlock(ctx, wx, wy, wz, block, 0);
          placed++;
        }
      }
    }
    x += rng.int(-2, 2);
    y += rng.int(-1, 1);
    z += rng.int(-2, 2);
    y = clamp(y, 2, WORLD_H - 4);
  }
  return placed;
}

function generateBlobs(ctx) {
  for (var dcx = -1; dcx <= 1; dcx++) {
    for (var dcz = -1; dcz <= 1; dcz++) {
      var acx = ctx.cx + dcx;
      var acz = ctx.cz + dcz;
      for (var t = 0; t < BLOB_TYPES.length; t++) {
        var def = BLOB_TYPES[t];
        var rng = V.rngFor(ctx.seed, acx, acz, SALT.blob + t * 17);
        for (var a = 0; a < def.attempts; a++) {
          var wx = acx * CHUNK + rng.int(0, 15);
          var wz = acz * CHUNK + rng.int(0, 15);
          var wy = rng.int(def.yMin, def.yMax);
          var size = rng.int(def.sizeMin, def.sizeMax);
          /* 只在本 chunk 附近才真正放置（省效能） */
          if (wx < ctx.ox - 8 || wx > ctx.ox + CHUNK + 8) continue;
          if (wz < ctx.oz - 8 || wz > ctx.oz + CHUNK + 8) continue;
          placeBlob(ctx, rng, wx, wy, wz, size, def.block, def.host);
        }
      }
    }
  }
}

/* 礦石分佈：attempts=每 chunk 嘗試數，y 權重由分佈函式決定。
 * distribution: 'uniform' | 'triangle'(中心最密) | 'deep'(越深越密)
 *             | 'shallow'(越淺越密) | 'mountain'(山地加成) */
var ORE_TYPES = [
  { name: 'coal', zh: '煤礦', block: B.coal_ore, attempts: 14,
    sizeMin: 5, sizeMax: 17, yMin: 8, yMax: 46,
    distribution: 'shallow', peakY: 34 },
  { name: 'iron', zh: '鐵礦', block: B.iron_ore, attempts: 10,
    sizeMin: 4, sizeMax: 9, yMin: 4, yMax: 38,
    distribution: 'triangle', peakY: 16 },
  { name: 'copper', zh: '銅礦', block: B.copper_block, attempts: 7,
    sizeMin: 4, sizeMax: 10, yMin: 10, yMax: 42,
    distribution: 'triangle', peakY: 26, note: '銅礦以銅磚呈現（無獨立礦石 id）' },
  { name: 'gold', zh: '金礦', block: B.gold_ore, attempts: 4,
    sizeMin: 3, sizeMax: 8, yMin: 2, yMax: 22,
    distribution: 'deep', peakY: 6 },
  { name: 'redstone', zh: '紅石礦', block: B.redstone_ore, attempts: 6,
    sizeMin: 3, sizeMax: 8, yMin: 2, yMax: 16,
    distribution: 'deep', peakY: 5 },
  { name: 'lapis', zh: '青金石礦', block: B.lapis_ore, attempts: 3,
    sizeMin: 3, sizeMax: 7, yMin: 4, yMax: 28,
    distribution: 'triangle', peakY: 12 },
  { name: 'diamond', zh: '鑽石礦', block: B.diamond_ore, attempts: 3,
    sizeMin: 2, sizeMax: 8, yMin: 2, yMax: 14,
    distribution: 'deep', peakY: 5 },
  { name: 'emerald', zh: '綠寶石礦', block: B.emerald_ore, attempts: 2,
    sizeMin: 1, sizeMax: 3, yMin: 14, yMax: 46,
    distribution: 'mountain', peakY: 34 },
  { name: 'ancient_debris', zh: '遠古遺骸', block: B.ancient_debris,
    attempts: 1, sizeMin: 1, sizeMax: 3, yMin: 3, yMax: 10,
    distribution: 'deep', peakY: 6 },
  { name: 'amethyst', zh: '紫水晶', block: B.amethyst_block, attempts: 2,
    sizeMin: 2, sizeMax: 5, yMin: 6, yMax: 30,
    distribution: 'triangle', peakY: 16 }
];
V.ORE_TYPES = ORE_TYPES;

function oreYWeight(def, y) {
  if (y < def.yMin || y > def.yMax) return 0;
  var span = Math.max(1, def.yMax - def.yMin);
  var t = (y - def.yMin) / span;
  if (def.distribution === 'uniform') return 1;
  if (def.distribution === 'deep') return 0.25 + (1 - t) * 1.1;
  if (def.distribution === 'shallow') return 0.3 + t * 1.0;
  if (def.distribution === 'mountain') return 0.4 + t * 0.9;
  /* triangle */
  var peakT = (def.peakY - def.yMin) / span;
  var d = Math.abs(t - peakT);
  return Math.max(0.08, 1 - d * 1.7);
}
V.oreYWeight = oreYWeight;

/* 以拒絕抽樣依權重選 y（決定性：消耗 rng 串流） */
function sampleOreY(rng, def) {
  for (var i = 0; i < 24; i++) {
    var y = rng.int(def.yMin, def.yMax);
    if (rng() < oreYWeight(def, y) / 1.35) return y;
  }
  return def.peakY;
}

/* 礦脈形狀：主軸隨機漫步 + 側枝，模擬真實礦脈而非球體。
 * 只替換石頭/深板岩/凝灰岩，不吃掉其他礦石與結構。 */
function placeVein(ctx, rng, cx, cy, cz, size, block) {
  var x = cx;
  var y = cy;
  var z = cz;
  var placed = 0;
  var dirX = rng.int(-1, 1);
  var dirZ = rng.int(-1, 1);
  if (dirX === 0 && dirZ === 0) dirX = 1;
  for (var i = 0; i < size * 3 && placed < size; i++) {
    if (inChunk(ctx, x, y, z)) {
      var cur = getBlock(ctx, x, y, z);
      if (cur === B.stone || cur === B.deepslate || cur === B.tuff ||
          cur === B.granite || cur === B.diorite || cur === B.andesite ||
          cur === B.calcite) {
        setBlock(ctx, x, y, z, block, 0);
        placed++;
        /* 側枝：偶爾在垂直方向多長一格 */
        if (rng() < 0.3) {
          var bx = x + rng.int(-1, 1);
          var by = y + rng.int(-1, 1);
          var bz = z + rng.int(-1, 1);
          if (inChunk(ctx, bx, by, bz)) {
            var bc = getBlock(ctx, bx, by, bz);
            if (bc === B.stone || bc === B.deepslate) {
              setBlock(ctx, bx, by, bz, block, 0);
              placed++;
            }
          }
        }
      }
    }
    if (rng() < 0.22) dirX = rng.int(-1, 1);
    if (rng() < 0.22) dirZ = rng.int(-1, 1);
    x += dirX;
    z += dirZ;
    if (rng() < 0.4) y += rng.int(-1, 1);
    y = clamp(y, 1, WORLD_H - 3);
  }
  return placed;
}

function generateOres(ctx) {
  for (var dcx = -1; dcx <= 1; dcx++) {
    for (var dcz = -1; dcz <= 1; dcz++) {
      var acx = ctx.cx + dcx;
      var acz = ctx.cz + dcz;
      for (var t = 0; t < ORE_TYPES.length; t++) {
        var def = ORE_TYPES[t];
        var rng = V.rngFor(ctx.seed, acx, acz, SALT.oreVein + t * 29);
        for (var a = 0; a < def.attempts; a++) {
          var wx = acx * CHUNK + rng.int(0, 15);
          var wz = acz * CHUNK + rng.int(0, 15);
          var wy = sampleOreY(rng, def);
          var size = rng.int(def.sizeMin, def.sizeMax);
          if (def.distribution === 'mountain') {
            var biome = V.biomeAt(ctx.seed, wx, wz);
            var h = V.heightAt(ctx.seed, wx, wz);
            if (biome !== 'mountains' && h < SEA + 8 && rng() < 0.88) {
              continue;
            }
          }
          if (def.name === 'gold') {
            /* 惡地地表金礦加成 */
            var gb = V.biomeAt(ctx.seed, wx, wz);
            if (gb === 'badlands' && rng() < 0.4) {
              wy = clamp(V.heightAt(ctx.seed, wx, wz) - rng.int(1, 5),
                def.yMin, WORLD_H - 4);
            }
          }
          if (wx < ctx.ox - 10 || wx > ctx.ox + CHUNK + 10) continue;
          if (wz < ctx.oz - 10 || wz > ctx.oz + CHUNK + 10) continue;
          placeVein(ctx, rng, wx, wy, wz, size, def.block);
        }
      }
    }
  }
}

/* 紫水晶晶洞：外殼玄武岩/方解石、內壁紫水晶、中心空氣 */
function placeGeode(ctx, rng, cx, cy, cz) {
  var r = rng.range(2.6, 4.2);
  var ri = Math.ceil(r) + 1;
  for (var dy = -ri; dy <= ri; dy++) {
    for (var dz = -ri; dz <= ri; dz++) {
      for (var dx = -ri; dx <= ri; dx++) {
        var d = Math.sqrt(dx * dx + dy * dy + dz * dz);
        var wx = cx + dx;
        var wy = cy + dy;
        var wz = cz + dz;
        if (wy < 2 || wy >= WORLD_H - 2) continue;
        if (!inChunk(ctx, wx, wy, wz)) continue;
        var cur = getBlock(ctx, wx, wy, wz);
        if (cur === B.bedrock) continue;
        if (d > r + 0.9) continue;
        if (d > r) {
          setBlock(ctx, wx, wy, wz, B.basalt, 0);
        } else if (d > r - 1) {
          setBlock(ctx, wx, wy, wz, B.calcite, 0);
        } else if (d > r - 1.9) {
          var sparkle = randAt(ctx.seed, wx, wy, wz, SALT.geode);
          setBlock(ctx, wx, wy, wz,
            sparkle < 0.75 ? B.amethyst_block : B.calcite, 0);
        } else {
          setBlock(ctx, wx, wy, wz, B.air, 0);
        }
      }
    }
  }
  /* 晶洞底部積水小池 */
  if (rng() < 0.5) {
    setIfReplaceable(ctx, cx, cy - Math.floor(r) + 2, cz, B.water, 0);
  }
}

function generateGeodes(ctx) {
  for (var dcx = -1; dcx <= 1; dcx++) {
    for (var dcz = -1; dcz <= 1; dcz++) {
      var acx = ctx.cx + dcx;
      var acz = ctx.cz + dcz;
      var rng = V.rngFor(ctx.seed, acx, acz, SALT.geode);
      if (rng() > 0.055) continue;
      var wx = acx * CHUNK + rng.int(2, 13);
      var wz = acz * CHUNK + rng.int(2, 13);
      var wy = rng.int(8, 26);
      if (wx < ctx.ox - 6 || wx > ctx.ox + CHUNK + 6) continue;
      if (wz < ctx.oz - 6 || wz > ctx.oz + CHUNK + 6) continue;
      placeGeode(ctx, rng, wx, wy, wz);
    }
  }
}


/* =====================================================================
 * 7. 洞穴系統
 * 三層疊加：
 *  a) cheese caves：3D 噪聲大空腔（低頻閾值）
 *  b) spaghetti / noodle：雙噪聲場交集的細長隧道帶
 *  c) worm tunnels：決定性隨機漫步挖掘者（跨 chunk 裁剪）
 * 外加峽谷（ravine）、含水層、熔岩池、鐘乳石、繁茂洞穴、幽匿。
 * ===================================================================== */

function caveNoiseCarve(ctx) {
  var seed = ctx.seed;
  for (var lz = 0; lz < CHUNK; lz++) {
    for (var lx = 0; lx < CHUNK; lx++) {
      var wx = ctx.ox + lx;
      var wz = ctx.oz + lz;
      var surface = ctx.surfaceY[lz * CHUNK + lx];
      var topY = Math.min(surface - 2, WORLD_H - 4);
      for (var y = 3; y <= topY; y++) {
        var cur = getBlock(ctx, wx, y, wz);
        if (cur === B.bedrock || cur === B.air) continue;
        /* 深度因子：越深洞穴越發達，地表附近只留入口 */
        var depthT = clamp((surface - y) / 22, 0, 1);
        var cheeseBase = V.valueNoise3D(seed, wx / 30, y / 20, wz / 30,
          SALT.caveCheese);
        var cheese = cheeseBase > 0.25 ?
          cheeseBase * 0.72 + V.valueNoise3D(seed, wx / 13, y / 9,
            wz / 13, SALT.caveCheese + 1) * 0.28 : cheeseBase;
        var cheeseThresh = 0.62 - depthT * 0.14;
        if (cheese > cheeseThresh && y < surface - 4) {
          carveCaveBlock(ctx, wx, y, wz, surface);
          continue;
        }
        var sp1 = V.valueNoise3D(seed, wx / 42, y / 26, wz / 42,
          SALT.caveSpaghetti);
        var band = 0.055 + depthT * 0.03;
        var sp2 = Math.abs(sp1) < band ?
          V.valueNoise3D(seed, wx / 42, y / 26, wz / 42,
            SALT.caveSpaghetti + 500) : 1;
        if (Math.abs(sp1) < band && Math.abs(sp2) < band * 1.6 &&
            y < surface - 3) {
          carveCaveBlock(ctx, wx, y, wz, surface);
          continue;
        }
        var noodle = V.valueNoise3D(seed, wx / 16, y / 12, wz / 16,
          SALT.caveNoodle);
        var noodle2 = Math.abs(noodle) < 0.045 ?
          V.valueNoise3D(seed, wx / 16, y / 12, wz / 16,
            SALT.caveNoodle + 500) : 1;
        if (Math.abs(noodle) < 0.045 && Math.abs(noodle2) < 0.07 &&
            y > 5 && y < surface - 5 && depthT > 0.25) {
          carveCaveBlock(ctx, wx, y, wz, surface);
        }
      }
    }
  }
}

function carveCaveBlock(ctx, wx, y, wz, surface) {
  /* 深處低窪處積熔岩；含水層高度以下積水（由 aquifer 噪聲決定） */
  if (y <= 5) {
    var lavaNoise = V.valueNoise2D(ctx.seed, wx / 22, wz / 22,
      SALT.lavaPool);
    if (lavaNoise > 0.18) {
      setBlock(ctx, wx, y, wz, B.lava, 0);
      return;
    }
  }
  var aquifer = V.valueNoise2D(ctx.seed, wx / 90, wz / 90, SALT.aquifer);
  var waterTable = 12 + Math.floor((aquifer + 1) * 6);
  if (y <= waterTable && y < SEA - 4 && aquifer > 0.25) {
    /* 只在洞穴底部積水：下方是實心才填水，否則留空氣 */
    var below = getBlock(ctx, wx, y - 1, wz);
    if (isSolidGen(below)) {
      setBlock(ctx, wx, y, wz, B.water, 0);
      return;
    }
  }
  setBlock(ctx, wx, y, wz, B.air, 0);
}

/* worm 隧道：從錨點 chunk 出發的挖掘者，方向緩慢轉向、
 * 半徑呼吸變化、偶爾分叉（分叉以子串流決定性生成）。 */
function carveWorm(ctx, rng, sx, sy, sz, length, radius, depth) {
  var x = sx;
  var y = sy;
  var z = sz;
  var yaw = rng.range(0, Math.PI * 2);
  var pitch = rng.range(-0.25, 0.25);
  var yawVel = 0;
  var pitchVel = 0;
  for (var step = 0; step < length; step++) {
    var r = radius * (0.75 + 0.45 * Math.sin(step * 0.11 + radius));
    r = Math.max(0.9, r);
    /* 只在接近本 chunk 時實際挖掘 */
    if (x > ctx.ox - 6 && x < ctx.ox + CHUNK + 6 &&
        z > ctx.oz - 6 && z < ctx.oz + CHUNK + 6) {
      var ri = Math.ceil(r);
      for (var dy = -ri; dy <= ri; dy++) {
        for (var dz = -ri; dz <= ri; dz++) {
          for (var dx = -ri; dx <= ri; dx++) {
            var q = (dx * dx + dz * dz) / (r * r) +
              (dy * dy) / ((r * 0.82) * (r * 0.82));
            if (q > 1) continue;
            var wx = Math.floor(x) + dx;
            var wy = Math.floor(y) + dy;
            var wz = Math.floor(z) + dz;
            if (wy < 2 || wy >= WORLD_H - 2) continue;
            if (!inChunk(ctx, wx, wy, wz)) continue;
            var cur = getBlock(ctx, wx, wy, wz);
            if (cur === B.bedrock || cur === B.water) continue;
            /* 不挖穿地表超過一格，避免整片塌陷（入口由專門邏輯開） */
            var surf = ctx.surfaceY[(wz - ctx.oz) * CHUNK + (wx - ctx.ox)];
            if (wy > surf) continue;
            if (wy === surf && rng() < 0.82) continue;
            carveCaveBlock(ctx, wx, wy, wz, surf);
          }
        }
      }
    }
    yawVel += rng.range(-0.06, 0.06);
    yawVel *= 0.82;
    yaw += yawVel + rng.range(-0.03, 0.03);
    pitchVel += rng.range(-0.03, 0.03);
    pitchVel *= 0.8;
    pitch += pitchVel;
    pitch = clamp(pitch, -0.55, 0.55);
    /* 接近基岩或地表時自動轉向 */
    if (y < 6) pitch = Math.abs(pitch) * 0.6 + 0.08;
    if (step % 6 === 0 && y > SEA - 4) {
      var surfHere = V.heightAt(ctx.seed, Math.floor(x), Math.floor(z));
      if (y > surfHere - 6) pitch = -Math.abs(pitch) * 0.6 - 0.05;
    }
    x += Math.cos(yaw) * Math.cos(pitch);
    z += Math.sin(yaw) * Math.cos(pitch);
    y += Math.sin(pitch);
    y = clamp(y, 3, WORLD_H - 6);
    if (depth < 2 && step > 18 && rng() < 0.012) {
      var child = V.mulberry32(Math.floor(rng() * 4294967295));
      carveWorm(ctx, child, x, y, z,
        Math.floor(length * rng.range(0.3, 0.55)),
        radius * rng.range(0.6, 0.85), depth + 1);
    }
    /* 大洞室：偶爾膨脹成橢球空腔 */
    if (rng() < 0.008 && x > ctx.ox - 8 && x < ctx.ox + CHUNK + 8 &&
        z > ctx.oz - 8 && z < ctx.oz + CHUNK + 8) {
      carveEllipsoid(ctx, Math.floor(x), Math.floor(y), Math.floor(z),
        rng.range(3.5, 6.5), rng.range(2.2, 3.8), rng.range(3.5, 6.5), true);
    }
  }
}

function generateWormCaves(ctx) {
  var reach = 2;
  for (var dcx = -reach; dcx <= reach; dcx++) {
    for (var dcz = -reach; dcz <= reach; dcz++) {
      var acx = ctx.cx + dcx;
      var acz = ctx.cz + dcz;
      var rng = V.rngFor(ctx.seed, acx, acz, SALT.caveWorm);
      var count = rng() < 0.42 ? 0 : (rng() < 0.7 ? 1 : 2);
      for (var i = 0; i < count; i++) {
        var sx = acx * CHUNK + rng.int(0, 15);
        var sz = acz * CHUNK + rng.int(0, 15);
        var surf = V.heightAt(ctx.seed, sx, sz);
        var sy = rng.int(6, Math.max(8, Math.min(surf - 5, 34)));
        var length = rng.int(38, 95);
        var radius = rng.range(1.3, 2.6);
        carveWorm(ctx, rng, sx, sy, sz, length, radius, 0);
      }
    }
  }
}

/* 峽谷：沿直線（帶彎曲）切割的深窄裂縫，壁面露出礦石，
 * 底部偶有熔岩/水流與礦車軌道殘跡。 */
function generateRavines(ctx) {
  var region = 6;
  var r0x = Math.floor(ctx.cx / region);
  var r0z = Math.floor(ctx.cz / region);
  for (var drx = -1; drx <= 1; drx++) {
    for (var drz = -1; drz <= 1; drz++) {
      var rx = r0x + drx;
      var rz = r0z + drz;
      var rng = V.rngForRegion(ctx.seed, rx, rz, SALT.ravine);
      if (rng() > 0.16) continue;
      var sx = rx * region * CHUNK + rng.int(8, region * CHUNK - 8);
      var sz = rz * region * CHUNK + rng.int(8, region * CHUNK - 8);
      var angle = rng.range(0, Math.PI * 2);
      var length = rng.int(46, 88);
      var depth = rng.int(12, 22);
      var width = rng.range(2.2, 3.6);
      var bend = rng.range(-0.012, 0.012);
      var x = sx;
      var z = sz;
      var a = angle;
      for (var step = 0; step < length; step++) {
        a += bend + Math.sin(step * 0.14) * 0.008;
        x += Math.cos(a);
        z += Math.sin(a);
        var taper = Math.sin((step / length) * Math.PI);
        var w = width * (0.35 + 0.65 * taper);
        var d = depth * (0.4 + 0.6 * taper);
        if (x < ctx.ox - 6 || x > ctx.ox + CHUNK + 6) continue;
        if (z < ctx.oz - 6 || z > ctx.oz + CHUNK + 6) continue;
        var surf = V.heightAt(ctx.seed, Math.floor(x), Math.floor(z));
        if (surf < SEA) continue;
        var ri = Math.ceil(w);
        for (var dz = -ri; dz <= ri; dz++) {
          for (var dx = -ri; dx <= ri; dx++) {
            var dist = Math.sqrt(dx * dx + dz * dz);
            if (dist > w) continue;
            var wx = Math.floor(x) + dx;
            var wz = Math.floor(z) + dz;
            var localDepth = Math.floor(d * (1 - (dist / w) * 0.55));
            var floorY = Math.max(4, surf - localDepth);
            for (var y = floorY; y <= surf + 1; y++) {
              if (!inChunk(ctx, wx, y, wz)) continue;
              var cur = getBlock(ctx, wx, y, wz);
              if (cur === B.bedrock) continue;
              if (y === floorY && floorY <= 8 &&
                  randAt(ctx.seed, wx, y, wz, SALT.lavaPool + 3) < 0.4) {
                setBlock(ctx, wx, y, wz, B.lava, 0);
              } else {
                setBlock(ctx, wx, y, wz, B.air, 0);
              }
            }
          }
        }
      }
    }
  }
}

/* 地下熔岩池：深處平坦熔岩面 + 黑曜石/岩漿塊邊緣 */
function generateLavaPools(ctx) {
  for (var dcx = -1; dcx <= 1; dcx++) {
    for (var dcz = -1; dcz <= 1; dcz++) {
      var acx = ctx.cx + dcx;
      var acz = ctx.cz + dcz;
      var rng = V.rngFor(ctx.seed, acx, acz, SALT.lavaPool + 9);
      if (rng() > 0.3) continue;
      var cx = acx * CHUNK + rng.int(2, 13);
      var cz = acz * CHUNK + rng.int(2, 13);
      var cy = rng.int(3, 9);
      var r = rng.range(2.5, 5);
      if (cx < ctx.ox - 7 || cx > ctx.ox + CHUNK + 7) continue;
      if (cz < ctx.oz - 7 || cz > ctx.oz + CHUNK + 7) continue;
      var ri = Math.ceil(r) + 1;
      for (var dz = -ri; dz <= ri; dz++) {
        for (var dx = -ri; dx <= ri; dx++) {
          var dist = Math.sqrt(dx * dx + dz * dz);
          var wx = cx + dx;
          var wz = cz + dz;
          if (!inChunk(ctx, wx, cy, wz)) continue;
          if (dist <= r) {
            for (var y = cy; y <= cy + 2; y++) {
              if (getBlock(ctx, wx, y, wz) !== B.bedrock) {
                setBlock(ctx, wx, y, wz, y === cy ? B.lava : B.air, 0);
              }
            }
            if (dist > r - 1 &&
                randAt(ctx.seed, wx, cy, wz, SALT.lavaPool + 4) < 0.35) {
              setBlock(ctx, wx, cy, wz, B.magma, 0);
            }
          } else if (dist <= r + 1) {
            var cur = getBlock(ctx, wx, cy, wz);
            if (cur !== B.bedrock && cur !== B.air) {
              setBlock(ctx, wx, cy, wz,
                randAt(ctx.seed, wx, cy, wz, SALT.lavaPool + 5) < 0.4 ?
                  B.obsidian : B.basalt, 0);
            }
          }
        }
      }
    }
  }
}

/* 地表湖泊：低窪處的水池/熔岩池（沙漠/惡地偏熔岩） */
function generateSurfaceLakes(ctx) {
  for (var dcx = -1; dcx <= 1; dcx++) {
    for (var dcz = -1; dcz <= 1; dcz++) {
      var acx = ctx.cx + dcx;
      var acz = ctx.cz + dcz;
      var rng = V.rngFor(ctx.seed, acx, acz, SALT.lake);
      if (rng() > 0.14) continue;
      var cx = acx * CHUNK + rng.int(3, 12);
      var cz = acz * CHUNK + rng.int(3, 12);
      var biome = V.biomeAt(ctx.seed, cx, cz);
      var surf = V.heightAt(ctx.seed, cx, cz);
      if (surf < SEA || surf > SEA + 7) continue;
      if (biome === 'ocean' || biome === 'deep_ocean') continue;
      var lava = (biome === 'desert' || biome === 'badlands') ?
        rng() < 0.55 : rng() < 0.1;
      var r = rng.range(2.4, 4.6);
      var ri = Math.ceil(r) + 1;
      for (var dz = -ri; dz <= ri; dz++) {
        for (var dx = -ri; dx <= ri; dx++) {
          var dist = Math.sqrt(dx * dx + dz * dz);
          var wx = cx + dx;
          var wz = cz + dz;
          if (!inChunk(ctx, wx, surf, wz)) continue;
          var localSurf = V.heightAt(ctx.seed, wx, wz);
          if (Math.abs(localSurf - surf) > 2) continue;
          if (dist <= r) {
            setBlock(ctx, wx, surf, wz, lava ? B.lava : B.water, 0);
            setBlock(ctx, wx, surf - 1, wz,
              lava ? B.magma : (rng() < 0.3 ? B.clay : B.sand), 0);
            if (getBlock(ctx, wx, surf + 1, wz) !== B.air &&
                !isSolidGen(getBlock(ctx, wx, surf + 1, wz))) {
              setBlock(ctx, wx, surf + 1, wz, B.air, 0);
            }
          } else if (dist <= r + 1 && !lava) {
            if (getBlock(ctx, wx, localSurf, wz) === B.grass &&
                rng() < 0.6) {
              setBlock(ctx, wx, localSurf, wz, B.sand, 0);
            }
          }
        }
      }
    }
  }
}

/* 洞穴裝飾：鐘乳石、苔蘚/杜鵑繁茂洞穴、幽匿、螢光苔蘚替代（海燈籠） */
function decorateCaves(ctx) {
  var seed = ctx.seed;
  for (var lz = 0; lz < CHUNK; lz++) {
    for (var lx = 0; lx < CHUNK; lx++) {
      var wx = ctx.ox + lx;
      var wz = ctx.oz + lz;
      var surface = ctx.surfaceY[lz * CHUNK + lx];
      var lush = V.valueNoise2D(seed, wx / 70, wz / 70, SALT.caveCheese + 77);
      var sculkField = V.valueNoise2D(seed, wx / 55, wz / 55,
        SALT.caveCheese + 88);
      for (var y = 3; y < Math.min(surface, WORLD_H - 3); y++) {
        var cur = getBlock(ctx, wx, y, wz);
        if (cur !== B.air) continue;
        var below = getBlock(ctx, wx, y - 1, wz);
        var above = getBlock(ctx, wx, y + 1, wz);
        var r = randAt(seed, wx, y, wz, SALT.caveCheese + 99);
        /* 鐘乳石：天花板垂下 / 地面長出 */
        if (isSolidGen(above) && r < 0.045 && y > 6) {
          setBlock(ctx, wx, y, wz, B.dripstone, META.upper);
          if (r < 0.016 && getBlock(ctx, wx, y - 1, wz) === B.air) {
            setBlock(ctx, wx, y - 1, wz, B.dripstone, META.upper);
          }
          continue;
        }
        if (isSolidGen(below) && r > 0.955 && y > 6) {
          setBlock(ctx, wx, y, wz, B.dripstone, 0);
          continue;
        }
        if (!isSolidGen(below)) continue;
        /* 繁茂洞穴-lite：苔蘚地毯、杜鵑葉、黏土、發光漿果替代 */
        if (lush > 0.32 && y > 9 && y < surface - 4) {
          if (r < 0.34) {
            setBlock(ctx, wx, y - 1, wz, B.moss_block, 0);
            if (r < 0.1) setBlock(ctx, wx, y, wz, B.azalea_leaves, 0);
            else if (r < 0.16) setBlock(ctx, wx, y, wz, B.tall_grass, 0);
            continue;
          }
          if (r > 0.97 && isSolidGen(above)) {
            setBlock(ctx, wx, y, wz, B.glowstone, 0);
            continue;
          }
        }
        /* 幽匿深域：深處地表幽匿蔓延 + 偶爾哭泣黑曜石 */
        if (sculkField > 0.38 && y <= 11) {
          if (r < 0.42) {
            setBlock(ctx, wx, y - 1, wz, B.sculk, 0);
            if (r < 0.05) setBlock(ctx, wx, y, wz, B.crying_obsidian, 0);
            continue;
          }
        }
        /* 蘑菇與蛛網 */
        if (r > 0.988) {
          setBlock(ctx, wx, y, wz, B.mushroom, 0);
        } else if (r < 0.004 && y < surface - 6) {
          setBlock(ctx, wx, y, wz, B.cobweb, 0);
        }
      }
    }
  }
}

/* 洞穴入口：地表開口 + 垂降通道，讓玩家能找到洞穴 */
function generateCaveEntrances(ctx) {
  for (var dcx = -1; dcx <= 1; dcx++) {
    for (var dcz = -1; dcz <= 1; dcz++) {
      var acx = ctx.cx + dcx;
      var acz = ctx.cz + dcz;
      var rng = V.rngFor(ctx.seed, acx, acz, SALT.caveWorm + 400);
      if (rng() > 0.2) continue;
      var cx = acx * CHUNK + rng.int(2, 13);
      var cz = acz * CHUNK + rng.int(2, 13);
      var surf = V.heightAt(ctx.seed, cx, cz);
      if (surf < SEA + 1) continue;
      var depth = rng.int(6, 13);
      var x = cx;
      var z = cz;
      for (var i = 0; i < depth; i++) {
        var y = surf - i;
        var r = i < 2 ? 1.6 : 1.15;
        var ri = Math.ceil(r);
        for (var dz = -ri; dz <= ri; dz++) {
          for (var dx = -ri; dx <= ri; dx++) {
            if (dx * dx + dz * dz > r * r + 0.3) continue;
            var wx = x + dx;
            var wz = z + dz;
            if (!inChunk(ctx, wx, y, wz)) continue;
            if (getBlock(ctx, wx, y, wz) === B.bedrock) continue;
            setBlock(ctx, wx, y, wz, B.air, 0);
          }
        }
        if (rng() < 0.45) x += rng.int(-1, 1);
        if (rng() < 0.45) z += rng.int(-1, 1);
      }
      /* 入口邊緣碎石 */
      for (var e = 0; e < 6; e++) {
        var ex = cx + rng.int(-2, 2);
        var ez = cz + rng.int(-2, 2);
        var es = V.heightAt(ctx.seed, ex, ez);
        setIfReplaceable(ctx, ex, es + 1, ez,
          rng() < 0.5 ? B.cobblestone : B.mossy_cobble, 0);
      }
    }
  }
}


/* =====================================================================
 * 8. 樹木：七種樹型 + 巨型蘑菇 + 枯木
 * 樹的原點以世界座標雜湊判定，檢查擴展範圍（-4..19）的原點，
 * 樹冠跨 chunk 時各自裁剪渲染，邊界無縫。
 * ===================================================================== */

function trunkColumn(ctx, wx, y0, height, wz, logId) {
  for (var i = 0; i < height; i++) {
    setBlock(ctx, wx, y0 + i, wz, logId, 0);
  }
}

function leafBlob(ctx, cx, cy, cz, rx, ry, rz, leafId, rng, cornerCut) {
  var xi = Math.ceil(rx);
  var yi = Math.ceil(ry);
  var zi = Math.ceil(rz);
  for (var dy = -yi; dy <= yi; dy++) {
    for (var dz = -zi; dz <= zi; dz++) {
      for (var dx = -xi; dx <= xi; dx++) {
        var q = (dx * dx) / (rx * rx) + (dy * dy) / (ry * ry) +
          (dz * dz) / (rz * rz);
        if (q > 1) continue;
        if (cornerCut && Math.abs(dx) === xi && Math.abs(dz) === zi &&
            rng() < cornerCut) {
          continue;
        }
        setLeaf(ctx, cx + dx, cy + dy, cz + dz, leafId);
      }
    }
  }
}

function leafLayer(ctx, cx, y, cz, r, leafId, rng, cornerCut) {
  for (var dz = -r; dz <= r; dz++) {
    for (var dx = -r; dx <= r; dx++) {
      if (Math.abs(dx) === r && Math.abs(dz) === r && rng() < cornerCut) {
        continue;
      }
      if (dx === 0 && dz === 0) continue;
      setLeaf(ctx, cx + dx, y, cz + dz, leafId);
    }
  }
}

function placeOak(ctx, rng, wx, groundY, wz, big) {
  var height = big ? rng.int(7, 10) : rng.int(4, 6);
  var top = groundY + height;
  leafLayer(ctx, wx, top - 2, wz, 2, B.leaves, rng, 0.55);
  leafLayer(ctx, wx, top - 1, wz, 2, B.leaves, rng, 0.55);
  leafLayer(ctx, wx, top, wz, 1, B.leaves, rng, 0.25);
  leafLayer(ctx, wx, top + 1, wz, 1, B.leaves, rng, 0.7);
  setLeaf(ctx, wx, top + 1, wz, B.leaves);
  trunkColumn(ctx, wx, groundY + 1, height, wz, B.log);
  if (big) {
    /* 大橡樹分枝 */
    var branches = rng.int(2, 4);
    for (var i = 0; i < branches; i++) {
      var dir = DIRS[rng.int(0, 3)];
      var by = groundY + rng.int(3, height - 2);
      var len = rng.int(2, 3);
      for (var s = 1; s <= len; s++) {
        setBlock(ctx, wx + dir.x * s, by + Math.floor(s / 2),
          wz + dir.z * s, B.log, 0);
      }
      leafBlob(ctx, wx + dir.x * len, by + 2, wz + dir.z * len,
        1.6, 1.2, 1.6, B.leaves, rng, 0.4);
    }
  }
  /* 蜂窩 */
  if (rng() < 0.04) {
    var hd = DIRS[rng.int(0, 3)];
    setBlock(ctx, wx + hd.x, groundY + height - 2, wz + hd.z,
      B.beehive, hd.meta);
  }
  return top + 1;
}

function placeBirch(ctx, rng, wx, groundY, wz) {
  var height = rng.int(5, 7);
  var top = groundY + height;
  leafLayer(ctx, wx, top - 2, wz, 2, B.leaves, rng, 0.8);
  leafLayer(ctx, wx, top - 1, wz, 2, B.leaves, rng, 0.8);
  leafLayer(ctx, wx, top, wz, 1, B.leaves, rng, 0.4);
  leafLayer(ctx, wx, top + 1, wz, 1, B.leaves, rng, 0.85);
  setLeaf(ctx, wx, top + 1, wz, B.leaves);
  /* 樺木幹以 log 呈現（meta 標記淺色樹皮，渲染可染色） */
  for (var i = 1; i <= height; i++) {
    setBlock(ctx, wx, groundY + i, wz, B.log, 8);
  }
  return top + 1;
}

function placeSpruce(ctx, rng, wx, groundY, wz) {
  var height = rng.int(7, 11);
  var top = groundY + height;
  var layers = Math.floor(height * 0.72);
  for (var i = 0; i < layers; i++) {
    var y = top - i;
    var t = i / Math.max(1, layers);
    var r = Math.max(1, Math.round(1 + t * 1.6));
    if (i % 2 === 1 && r > 1) r -= 1;
    leafLayer(ctx, wx, y, wz, r, B.leaves, rng, 0.45);
    setLeaf(ctx, wx, y, wz, B.leaves);
  }
  setLeaf(ctx, wx, top + 1, wz, B.leaves);
  trunkColumn(ctx, wx, groundY + 1, height, wz, B.log);
  /* 樹下灰化土與雪 */
  if (rng() < 0.6) {
    setBlock(ctx, wx, groundY, wz, B.podzol, 0);
  }
  return top + 1;
}

function placeJungleTree(ctx, rng, wx, groundY, wz, giant) {
  if (!giant) {
    var height = rng.int(5, 8);
    var top = groundY + height;
    leafBlob(ctx, wx, top, wz, 2.2, 1.6, 2.2, B.leaves, rng, 0.35);
    leafLayer(ctx, wx, top - 2, wz, 2, B.leaves, rng, 0.5);
    trunkColumn(ctx, wx, groundY + 1, height, wz, B.log);
    hangVines(ctx, rng, wx, top - 1, wz, 2);
    if (rng() < 0.25) {
      setBlock(ctx, wx + 1, groundY + 2, wz, B.melon, 0);
    }
    return top + 1;
  }
  /* 巨型叢林樹：2x2 樹幹 + 多層樹冠 */
  var gh = rng.int(14, 20);
  var gtop = groundY + gh;
  for (var dy = 1; dy <= gh; dy++) {
    setBlock(ctx, wx, groundY + dy, wz, B.log, 0);
    setBlock(ctx, wx + 1, groundY + dy, wz, B.log, 0);
    setBlock(ctx, wx, groundY + dy, wz + 1, B.log, 0);
    setBlock(ctx, wx + 1, groundY + dy, wz + 1, B.log, 0);
  }
  leafBlob(ctx, wx, gtop, wz, 3.4, 2.0, 3.4, B.leaves, rng, 0.3);
  leafBlob(ctx, wx, gtop - 4, wz, 2.6, 1.5, 2.6, B.leaves, rng, 0.4);
  var side = rng.int(1, 2);
  for (var s = 0; s < side; s++) {
    var dir = DIRS[rng.int(0, 3)];
    var bx = wx + dir.x * rng.int(3, 5);
    var bz = wz + dir.z * rng.int(3, 5);
    var by = gtop - rng.int(3, 7);
    drawLine(ctx, wx, by, wz, bx, by + 1, bz, B.log, 0);
    leafBlob(ctx, bx, by + 2, bz, 2.0, 1.3, 2.0, B.leaves, rng, 0.4);
  }
  hangVines(ctx, rng, wx, gtop - 2, wz, 3);
  return gtop + 2;
}

function hangVines(ctx, rng, wx, topY, wz, radius) {
  for (var dz = -radius; dz <= radius; dz++) {
    for (var dx = -radius; dx <= radius; dx++) {
      if (Math.abs(dx) + Math.abs(dz) < radius) continue;
      if (rng() > 0.22) continue;
      var len = rng.int(1, 4);
      for (var i = 0; i < len; i++) {
        setLeaf(ctx, wx + dx, topY - i, wz + dz, B.leaves);
      }
    }
  }
}

function placeAcacia(ctx, rng, wx, groundY, wz) {
  var height = rng.int(4, 6);
  var lean = DIRS[rng.int(0, 3)];
  var x = wx;
  var z = wz;
  for (var i = 1; i <= height; i++) {
    setBlock(ctx, x, groundY + i, z, B.log, 0);
    if (i >= 2 && rng() < 0.6) {
      x += lean.x;
      z += lean.z;
    }
  }
  var topY = groundY + height + 1;
  /* 傘狀平頂樹冠 */
  for (var dz = -3; dz <= 3; dz++) {
    for (var dx = -3; dx <= 3; dx++) {
      var d = Math.sqrt(dx * dx + dz * dz);
      if (d > 3.2) continue;
      if (d > 2.4 && rng() < 0.4) continue;
      setLeaf(ctx, x + dx, topY, z + dz, B.leaves);
      if (d < 1.6) setLeaf(ctx, x + dx, topY + 1, z + dz, B.leaves);
    }
  }
  /* 副枝 */
  if (rng() < 0.6) {
    var dir2 = DIRS[rng.int(0, 3)];
    var bx = wx + dir2.x * 2;
    var bz = wz + dir2.z * 2;
    drawLine(ctx, wx, groundY + height - 1, wz, bx,
      groundY + height, bz, B.log, 0);
    leafBlob(ctx, bx, groundY + height + 1, bz, 1.8, 0.9, 1.8,
      B.leaves, rng, 0.4);
  }
  return topY + 1;
}

function placeCherry(ctx, rng, wx, groundY, wz) {
  var height = rng.int(5, 7);
  var top = groundY + height;
  trunkColumn(ctx, wx, groundY + 1, height - 1, wz, B.cherry_log);
  var branches = rng.int(2, 3);
  for (var i = 0; i < branches; i++) {
    var dir = DIRS[rng.int(0, 3)];
    var len = rng.int(2, 3);
    var bx = wx + dir.x * len;
    var bz = wz + dir.z * len;
    drawLine(ctx, wx, top - 1, wz, bx, top, bz, B.cherry_log, 0);
    leafBlob(ctx, bx, top + 1, bz, 1.9, 1.2, 1.9,
      B.cherry_leaves, rng, 0.35);
  }
  leafBlob(ctx, wx, top + 1, wz, 2.6, 1.6, 2.6,
    B.cherry_leaves, rng, 0.3);
  /* 落英地毯（以粉色羊毛薄層示意花瓣，meta 標記） */
  for (var dz = -3; dz <= 3; dz++) {
    for (var dx = -3; dx <= 3; dx++) {
      if (dx * dx + dz * dz > 11) continue;
      if (rng() > 0.3) continue;
      var px = wx + dx;
      var pz = wz + dz;
      var py = V.heightAt(ctx.seed, px, pz);
      if (getBlock(ctx, px, py, pz) === B.grass) {
        setIfReplaceable(ctx, px, py + 1, pz, B.wool, 9);
      }
    }
  }
  if (rng() < 0.06) {
    var hd = DIRS[rng.int(0, 3)];
    setBlock(ctx, wx + hd.x, top - 2, wz + hd.z, B.beehive, hd.meta);
  }
  return top + 2;
}

function placeMangrove(ctx, rng, wx, groundY, wz) {
  var height = rng.int(6, 9);
  var top = groundY + height;
  /* 氣根：斜向支柱深入泥水 */
  for (var i = 0; i < 4; i++) {
    var dir = DIRS[i];
    var rx = wx + dir.x * 2;
    var rz = wz + dir.z * 2;
    drawLine(ctx, wx, groundY + 3, wz, rx, groundY - 1, rz,
      B.mangrove_log, 0);
    setBlock(ctx, rx, groundY - 1, rz, B.mud, 0);
  }
  trunkColumn(ctx, wx, groundY + 1, height, wz, B.mangrove_log);
  leafBlob(ctx, wx, top, wz, 2.8, 1.7, 2.8, B.leaves, rng, 0.3);
  leafBlob(ctx, wx, top - 3, wz, 2.0, 1.1, 2.0, B.leaves, rng, 0.45);
  /* 胎生苗（垂下的繁殖體以樹苗示意） */
  for (var v = 0; v < 3; v++) {
    if (rng() < 0.6) {
      setLeaf(ctx, wx + rng.int(-2, 2), top - 3, wz + rng.int(-2, 2),
        B.sapling);
    }
  }
  hangVines(ctx, rng, wx, top - 2, wz, 2);
  return top + 1;
}

function placeSwampOak(ctx, rng, wx, groundY, wz) {
  var height = rng.int(4, 6);
  var top = groundY + height;
  leafLayer(ctx, wx, top - 2, wz, 2, B.leaves, rng, 0.6);
  leafLayer(ctx, wx, top - 1, wz, 2, B.leaves, rng, 0.6);
  leafLayer(ctx, wx, top, wz, 1, B.leaves, rng, 0.35);
  setLeaf(ctx, wx, top + 1, wz, B.leaves);
  trunkColumn(ctx, wx, groundY + 1, height, wz, B.log);
  hangVines(ctx, rng, wx, top - 2, wz, 2);
  return top + 1;
}

function placeDeadTree(ctx, rng, wx, groundY, wz) {
  var height = rng.int(3, 5);
  trunkColumn(ctx, wx, groundY + 1, height, wz, B.log);
  var branches = rng.int(1, 3);
  for (var i = 0; i < branches; i++) {
    var dir = DIRS[rng.int(0, 3)];
    var by = groundY + rng.int(2, height);
    drawLine(ctx, wx, by, wz, wx + dir.x * 2, by + 1, wz + dir.z * 2,
      B.log, 0);
  }
  return groundY + height + 1;
}

function placeGiantMushroom(ctx, rng, wx, groundY, wz) {
  var height = rng.int(4, 7);
  var top = groundY + height;
  /* 菌柄以骨塊示意、菌蓋以蘑菇方塊示意 */
  trunkColumn(ctx, wx, groundY + 1, height, wz, B.bone_block);
  var r = rng.int(2, 3);
  for (var dz = -r; dz <= r; dz++) {
    for (var dx = -r; dx <= r; dx++) {
      if (dx * dx + dz * dz > r * r + 1) continue;
      setBlock(ctx, wx + dx, top + 1, wz + dz, B.mushroom, 10);
      if (Math.abs(dx) === r || Math.abs(dz) === r) {
        setBlock(ctx, wx + dx, top, wz + dz, B.mushroom, 10);
      }
    }
  }
  setBlock(ctx, wx, top + 2, wz, B.mushroom, 10);
  return top + 2;
}

function placeTreeByType(ctx, rng, type, wx, groundY, wz) {
  if (type === 'oak') return placeOak(ctx, rng, wx, groundY, wz, rng() < 0.12);
  if (type === 'birch') return placeBirch(ctx, rng, wx, groundY, wz);
  if (type === 'spruce') return placeSpruce(ctx, rng, wx, groundY, wz);
  if (type === 'jungle') {
    return placeJungleTree(ctx, rng, wx, groundY, wz, rng() < 0.08);
  }
  if (type === 'acacia') return placeAcacia(ctx, rng, wx, groundY, wz);
  if (type === 'cherry') return placeCherry(ctx, rng, wx, groundY, wz);
  if (type === 'mangrove') return placeMangrove(ctx, rng, wx, groundY, wz);
  if (type === 'oak_swamp') return placeSwampOak(ctx, rng, wx, groundY, wz);
  if (type === 'oak_dead') return placeDeadTree(ctx, rng, wx, groundY, wz);
  if (type === 'mushroom_big') return placeGiantMushroom(ctx, rng, wx, groundY, wz);
  if (type === 'bamboo') return placeBambooStalk(ctx, rng, wx, groundY, wz);
  return placeOak(ctx, rng, wx, groundY, wz, false);
}

/* 樹木密度場：噪聲讓森林有疏密斑塊，而非均勻隨機 */
function treeDensityAt(seed, x, z, biome) {
  var def = V.BIOMES[biome];
  if (!def || def.treeDensity <= 0) return 0;
  var patch = V.valueNoise2D(seed, x / 38, z / 38, SALT.tree + 50);
  var factor = clamp(0.45 + patch * 0.9, 0.05, 1.9);
  return def.treeDensity * factor;
}
V.treeDensityAt = treeDensityAt;

function generateTrees(ctx) {
  var seed = ctx.seed;
  var margin = 5;
  for (var wz = ctx.oz - margin; wz < ctx.oz + CHUNK + margin; wz++) {
    for (var wx = ctx.ox - margin; wx < ctx.ox + CHUNK + margin; wx++) {
      var biome = V.biomeAt(seed, wx, wz);
      var density = treeDensityAt(seed, wx, wz, biome);
      if (density <= 0) continue;
      var roll = rand2(seed, wx, wz, SALT.tree);
      if (roll >= density) continue;
      var groundY = V.heightAt(seed, wx, wz);
      if (groundY < SEA) {
        if (biome !== 'mangrove_swamp' && biome !== 'swamp') continue;
        if (groundY < SEA - 2) continue;
      }
      if (V.slopeAt(seed, wx, wz) > 2) continue;
      /* 樹間距：鄰格已有樹原點則跳過，避免樹幹重疊 */
      if (rand2(seed, wx + 1, wz, SALT.tree) < density * 0.9 &&
          wx % 2 === 0) {
        continue;
      }
      var def = V.BIOMES[biome];
      var rng = V.mulberry32(hash2(seed, wx, wz, SALT.tree + 1));
      var type = def.treeTypes[Math.floor(rng() * def.treeTypes.length)];
      /* 地表必須是可生根方塊（以世界函式判斷，不依賴鄰 chunk 資料） */
      var surfBlock = surfaceBlockFor(ctx, wx, wz, biome, groundY);
      if (surfBlock === B.sand || surfBlock === B.stone ||
          surfBlock === B.water || surfBlock === B.ice) {
        if (type !== 'mangrove') continue;
      }
      placeTreeByType(ctx, rng, type, wx, groundY, wz);
    }
  }
}

/* 倒木：橫躺樹幹 + 蘑菇 */
function generateFallenLogs(ctx) {
  var margin = 4;
  for (var wz = ctx.oz - margin; wz < ctx.oz + CHUNK + margin; wz++) {
    for (var wx = ctx.ox - margin; wx < ctx.ox + CHUNK + margin; wx++) {
      if (rand2(ctx.seed, wx, wz, SALT.fallenLog) > 0.0016) continue;
      var biome = V.biomeAt(ctx.seed, wx, wz);
      if (biome !== 'forest' && biome !== 'taiga' &&
          biome !== 'birch_forest' && biome !== 'jungle') continue;
      var groundY = V.heightAt(ctx.seed, wx, wz);
      if (groundY < SEA) continue;
      var rng = V.mulberry32(hash2(ctx.seed, wx, wz, SALT.fallenLog + 1));
      var dir = DIRS[rng.int(0, 3)];
      var len = rng.int(3, 5);
      for (var i = 0; i < len; i++) {
        var lx = wx + dir.x * i;
        var lz = wz + dir.z * i;
        var ly = V.heightAt(ctx.seed, lx, lz);
        setBlock(ctx, lx, ly + 1, lz, B.log, 0);
        if (rng() < 0.35) {
          setIfReplaceable(ctx, lx, ly + 2, lz, B.mushroom, 0);
        }
      }
      setBlock(ctx, wx - dir.x, groundY + 1, wz - dir.z, B.moss_block, 0);
    }
  }
}

/* 巨石：苔石/圓石團，山地與針葉林常見 */
function generateBoulders(ctx) {
  var margin = 3;
  for (var wz = ctx.oz - margin; wz < ctx.oz + CHUNK + margin; wz++) {
    for (var wx = ctx.ox - margin; wx < ctx.ox + CHUNK + margin; wx++) {
      if (rand2(ctx.seed, wx, wz, SALT.rock) > 0.0022) continue;
      var biome = V.biomeAt(ctx.seed, wx, wz);
      if (biome !== 'mountains' && biome !== 'taiga' &&
          biome !== 'plains' && biome !== 'forest') continue;
      var groundY = V.heightAt(ctx.seed, wx, wz);
      if (groundY < SEA - 1) continue;
      var rng = V.mulberry32(hash2(ctx.seed, wx, wz, SALT.rock + 1));
      var r = rng.range(1.1, 2.1);
      var ri = Math.ceil(r);
      for (var dy = 0; dy <= ri; dy++) {
        for (var dz = -ri; dz <= ri; dz++) {
          for (var dx = -ri; dx <= ri; dx++) {
            var q = (dx * dx + dz * dz) / (r * r) +
              (dy * dy) / ((r * 0.8) * (r * 0.8));
            if (q > 1) continue;
            if (rng() < 0.18) continue;
            var pick = rng();
            var id = pick < 0.45 ? B.mossy_cobble :
              (pick < 0.8 ? B.cobblestone : B.stone);
            setBlock(ctx, wx + dx, groundY + dy, wz + dz, id, 0);
          }
        }
      }
    }
  }
}


/* =====================================================================
 * 9. 地表植被與小景觀
 * ===================================================================== */

function placeBambooStalk(ctx, rng, wx, groundY, wz) {
  var height = rng.int(6, 12);
  for (var i = 1; i <= height; i++) {
    var meta = i === height ? 15 : 8 + Math.min(6, i);
    setBlock(ctx, wx, groundY + i, wz, B.bamboo, meta);
  }
  if (height > 7) {
    setLeaf(ctx, wx + 1, groundY + height - 1, wz, B.leaves);
    setLeaf(ctx, wx - 1, groundY + height - 2, wz, B.leaves);
    setLeaf(ctx, wx, groundY + height - 1, wz + 1, B.leaves);
    setLeaf(ctx, wx, groundY + height - 2, wz - 1, B.leaves);
  }
  return groundY + height;
}

function placeCactus(ctx, rng, wx, groundY, wz) {
  var height = rng.int(1, 3);
  for (var i = 1; i <= height; i++) {
    setBlock(ctx, wx, groundY + i, wz, B.cactus, 0);
  }
  if (height === 3 && rng() < 0.3) {
    setIfReplaceable(ctx, wx, groundY + height + 1, wz, B.flower_red, 0);
  }
  return groundY + height;
}

function placeSugarCane(ctx, rng, wx, groundY, wz) {
  var height = rng.int(2, 4);
  for (var i = 1; i <= height; i++) {
    setBlock(ctx, wx, groundY + i, wz, B.sugar_cane, 0);
  }
  return groundY + height;
}

function nearWater(seed, wx, wz) {
  var dirs = [[1, 0], [-1, 0], [0, 1], [0, -1]];
  for (var i = 0; i < dirs.length; i++) {
    var h = V.heightAt(seed, wx + dirs[i][0], wz + dirs[i][1]);
    if (h < SEA) return true;
  }
  return false;
}

function flowerPatchNoise(seed, wx, wz) {
  return V.valueNoise2D(seed, wx / 26, wz / 26, SALT.flower + 50);
}

function decorateSurface(ctx) {
  var seed = ctx.seed;
  for (var lz = 0; lz < CHUNK; lz++) {
    for (var lx = 0; lx < CHUNK; lx++) {
      var wx = ctx.ox + lx;
      var wz = ctx.oz + lz;
      var ci = lz * CHUNK + lx;
      var groundY = ctx.surfaceY[ci];
      var biome = ctx.biomeKeys[ci];
      var surf = getBlock(ctx, wx, groundY, wz);
      var above = getBlock(ctx, wx, groundY + 1, wz);
      var rng = V.mulberry32(hash2(seed, wx, wz, SALT.grass + 9));

      /* --- 水下植被 --- */
      if (groundY < SEA - 1) {
        decorateUnderwater(ctx, rng, wx, groundY, wz, biome);
        continue;
      }
      if (groundY === SEA - 1 || groundY === SEA) {
        if (surf === B.sand && rng() < 0.05) {
          setIfReplaceable(ctx, wx, groundY + 1, wz, B.kelp, 8);
        }
        if (biome === 'swamp' || biome === 'mangrove_swamp') {
          if (rng() < 0.09) {
            setIfReplaceable(ctx, wx, SEA + 1, wz, B.lilyPadBlock(), 0);
          }
        }
        continue;
      }
      if (above !== B.air && above !== B.snow) continue;

      /* --- 依生態域的植被機率 --- */
      var grassChance = 0;
      var flowerChance = 0;
      if (biome === 'plains') { grassChance = 0.16; flowerChance = 0.035; }
      else if (biome === 'forest') { grassChance = 0.13; flowerChance = 0.03; }
      else if (biome === 'birch_forest') { grassChance = 0.14; flowerChance = 0.045; }
      else if (biome === 'cherry_grove') { grassChance = 0.12; flowerChance = 0.06; }
      else if (biome === 'jungle') { grassChance = 0.2; flowerChance = 0.02; }
      else if (biome === 'savanna') { grassChance = 0.22; flowerChance = 0.008; }
      else if (biome === 'taiga') { grassChance = 0.07; flowerChance = 0.01; }
      else if (biome === 'swamp') { grassChance = 0.1; flowerChance = 0.02; }
      else if (biome === 'mangrove_swamp') { grassChance = 0.06; }
      else if (biome === 'mountains') { grassChance = 0.04; flowerChance = 0.012; }
      else if (biome === 'mushroom') { grassChance = 0; }

      var patch = flowerPatchNoise(seed, wx, wz);
      if (patch > 0.3) flowerChance *= 3.2;
      else if (patch < -0.3) flowerChance *= 0.25;

      var roll = rand2(seed, wx, wz, SALT.grass);
      var flowerRoll = rand2(seed, wx, wz, SALT.flower);

      if (surf === B.grass || surf === B.podzol || surf === B.mycelium ||
          surf === B.mud) {
        if (biome === 'mushroom' && roll < 0.09) {
          setBlock(ctx, wx, groundY + 1, wz, B.mushroom, 0);
          continue;
        }
        if ((biome === 'forest' || biome === 'taiga' ||
             biome === 'swamp') && roll < 0.012) {
          setBlock(ctx, wx, groundY + 1, wz, B.mushroom, 0);
          continue;
        }
        if (flowerRoll < flowerChance) {
          var fid = rng() < 0.52 ? B.flower_red : B.flower_yellow;
          if (biome === 'cherry_grove' && rng() < 0.4) fid = B.flower_red;
          setBlock(ctx, wx, groundY + 1, wz, fid, 0);
          continue;
        }
        if (roll < grassChance) {
          var tall = biome === 'savanna' && rng() < 0.4;
          setBlock(ctx, wx, groundY + 1, wz, B.tall_grass, tall ? 5 : 0);
          if (tall) {
            setBlock(ctx, wx, groundY + 2, wz, B.tall_grass, META.upper);
          }
          continue;
        }
        if (roll > 0.997 && biome !== 'mushroom') {
          setBlock(ctx, wx, groundY + 1, wz, B.sapling, 0);
          continue;
        }
      }

      /* --- 仙人掌（沙漠/惡地） --- */
      if ((biome === 'desert' || biome === 'badlands') && surf === B.sand) {
        if (rand2(seed, wx, wz, SALT.cactus) < 0.006) {
          placeCactus(ctx, rng, wx, groundY, wz);
          continue;
        }
        if (rand2(seed, wx, wz, SALT.cactus + 3) < 0.012) {
          setBlock(ctx, wx, groundY + 1, wz, B.tall_grass, 11);
          continue;
        }
      }

      /* --- 甘蔗（近水） --- */
      if ((surf === B.sand || surf === B.grass || surf === B.mud) &&
          nearWater(seed, wx, wz)) {
        if (rand2(seed, wx, wz, SALT.cane) < 0.09) {
          placeSugarCane(ctx, rng, wx, groundY, wz);
          continue;
        }
      }

      /* --- 竹林（叢林斑塊） --- */
      if (biome === 'jungle' && surf === B.grass) {
        var bambooField = V.valueNoise2D(seed, wx / 30, wz / 30,
          SALT.bamboo + 50);
        if (bambooField > 0.25 &&
            rand2(seed, wx, wz, SALT.bamboo) < 0.09) {
          placeBambooStalk(ctx, rng, wx, groundY, wz);
          continue;
        }
      }

      /* --- 南瓜 / 西瓜田 --- */
      if (biome === 'plains' || biome === 'forest' ||
          biome === 'taiga' || biome === 'cherry_grove') {
        if (rand2(seed, wx, wz, SALT.pumpkin) < 0.0011 &&
            surf === B.grass) {
          placePumpkinPatch(ctx, rng, wx, groundY, wz, B.pumpkin);
          continue;
        }
      }
      if (biome === 'jungle' && surf === B.grass) {
        if (rand2(seed, wx, wz, SALT.pumpkin + 7) < 0.0013) {
          placePumpkinPatch(ctx, rng, wx, groundY, wz, B.melon);
          continue;
        }
      }

      /* --- 雪原冰刺 / 雪堆 --- */
      if (biome === 'snow' && surf === B.snow) {
        var spikeField = V.valueNoise2D(seed, wx / 44, wz / 44,
          SALT.icePatch + 50);
        if (spikeField > 0.42 &&
            rand2(seed, wx, wz, SALT.icePatch + 9) < 0.01) {
          placeIceSpike(ctx, rng, wx, groundY, wz);
          continue;
        }
      }

      /* --- 惡地尖塔 --- */
      if (biome === 'badlands' &&
          rand2(seed, wx, wz, SALT.rock + 21) < 0.0012) {
        placeMesaSpire(ctx, rng, wx, groundY, wz);
        continue;
      }

      /* --- 沙漠枯灌木與骨頭遺跡 --- */
      if (biome === 'desert' &&
          rand2(seed, wx, wz, SALT.rock + 31) < 0.0007) {
        placeFossil(ctx, rng, wx, groundY, wz);
      }
    }
  }
}

/* 睡蓮無獨立 id，以苔蘚塊薄層示意（meta 12） */
B.lilyPadBlock = function () { return B.moss_block; };

function decorateUnderwater(ctx, rng, wx, groundY, wz, biome) {
  var depth = SEA - groundY;
  var roll = rand2(ctx.seed, wx, wz, SALT.kelp);
  if (biome === 'ocean' || biome === 'deep_ocean') {
    var kelpField = V.valueNoise2D(ctx.seed, wx / 34, wz / 34,
      SALT.kelp + 50);
    if (kelpField > 0.05 && roll < 0.055 && depth >= 3) {
      var height = Math.min(depth - 1, rng.int(3, 9));
      for (var i = 1; i <= height; i++) {
        setBlock(ctx, wx, groundY + i, wz, B.kelp,
          i === height ? 15 : 8);
      }
      return;
    }
    if (roll > 0.93 && depth <= 9) {
      /* 珊瑚礁斑塊 */
      var coralField = V.valueNoise2D(ctx.seed, wx / 40, wz / 40,
        SALT.coral + 50);
      if (coralField > 0.28) {
        setBlock(ctx, wx, groundY + 1, wz, B.coral, rng.int(0, 4));
        if (rng() < 0.35) {
          setBlock(ctx, wx, groundY + 2, wz, B.coral, rng.int(0, 4));
        }
        if (rng() < 0.12) {
          setBlock(ctx, wx, groundY + 1, wz, B.sea_lantern, 0);
        }
        return;
      }
    }
    if (roll > 0.985) {
      setBlock(ctx, wx, groundY + 1, wz, B.prismarine, 0);
      return;
    }
    if (biome === 'deep_ocean' && roll < 0.004) {
      setBlock(ctx, wx, groundY + 1, wz, B.magma, 0);
      return;
    }
  }
  if (biome === 'river' || biome === 'swamp' ||
      biome === 'mangrove_swamp') {
    if (roll < 0.05) {
      setBlock(ctx, wx, groundY + 1, wz, B.kelp, 8);
      return;
    }
    if (roll > 0.96) {
      setBlock(ctx, wx, groundY + 1, wz, B.clay, 0);
    }
  }
}

function placePumpkinPatch(ctx, rng, wx, groundY, wz, blockId) {
  var count = rng.int(3, 7);
  for (var i = 0; i < count; i++) {
    var px = wx + rng.int(-2, 2);
    var pz = wz + rng.int(-2, 2);
    var py = V.heightAt(ctx.seed, px, pz);
    if (py < SEA) continue;
    if (getBlock(ctx, px, py, pz) !== B.grass &&
        inChunk(ctx, px, py, pz)) {
      continue;
    }
    setIfReplaceable(ctx, px, py + 1, pz, blockId, rng.int(1, 4));
    if (rng() < 0.4) {
      setIfReplaceable(ctx, px + 1, py + 1, pz, B.tall_grass, 0);
    }
  }
}

function placeIceSpike(ctx, rng, wx, groundY, wz) {
  var height = rng.int(3, 8);
  var baseR = height > 5 ? 1 : 0;
  for (var i = 1; i <= height; i++) {
    var r = i <= 2 ? baseR : 0;
    for (var dz = -r; dz <= r; dz++) {
      for (var dx = -r; dx <= r; dx++) {
        if (Math.abs(dx) + Math.abs(dz) > r + 0.5) continue;
        var id = rng() < 0.25 ? B.blue_ice : B.packed_ice;
        setBlock(ctx, wx + dx, groundY + i, wz + dz, id, 0);
      }
    }
  }
}

function placeMesaSpire(ctx, rng, wx, groundY, wz) {
  var height = rng.int(4, 9);
  for (var i = 1; i <= height; i++) {
    var r = i < 3 ? 1 : 0;
    for (var dz = -r; dz <= r; dz++) {
      for (var dx = -r; dx <= r; dx++) {
        if (r === 1 && Math.abs(dx) === 1 && Math.abs(dz) === 1 &&
            rng() < 0.6) {
          continue;
        }
        setBlock(ctx, wx + dx, groundY + i, wz + dz,
          badlandsBandBlock(ctx.seed, wx + dx, groundY + i, wz + dz, false),
          0);
      }
    }
  }
  setBlock(ctx, wx, groundY + height + 1, wz, B.terracotta, 0);
}

function placeFossil(ctx, rng, wx, groundY, wz) {
  /* 半埋骨架：脊柱 + 肋骨弧 */
  var dir = DIRS[rng.int(0, 3)];
  var len = rng.int(5, 8);
  for (var i = 0; i < len; i++) {
    var px = wx + dir.x * i;
    var pz = wz + dir.z * i;
    var py = V.heightAt(ctx.seed, px, pz);
    setBlock(ctx, px, py + 1, pz, B.bone_block, 0);
    if (i > 0 && i < len - 1 && i % 2 === 0) {
      var sideX = dir.z;
      var sideZ = dir.x;
      setBlock(ctx, px + sideX, py + 1, pz + sideZ, B.bone_block, 0);
      setBlock(ctx, px + sideX, py + 2, pz + sideZ, B.bone_block, 0);
      setBlock(ctx, px - sideX, py + 1, pz - sideZ, B.bone_block, 0);
      setBlock(ctx, px - sideX, py + 2, pz - sideZ, B.bone_block, 0);
    }
  }
  if (rng() < 0.5) {
    setBlock(ctx, wx - dir.x, groundY + 1, wz - dir.z, B.bone_block, 0);
    setBlock(ctx, wx - dir.x, groundY + 2, wz - dir.z, B.bone_block, 0);
  }
}


/* =====================================================================
 * 10. 結構生成
 * 以「區域」(region) 雜湊決定稀有結構位置：每種結構有自己的
 * 區域大小與機率；生成 chunk 時檢查鄰近區域並裁剪渲染，
 * 因此結構跨 chunk 無縫、稀有且可重現。
 * ===================================================================== */

var STRUCTURE_TYPES = [
  { name: 'village', zh: '村莊', region: 10, chance: 0.34 },
  { name: 'desert_temple', zh: '沙漠神殿', region: 12, chance: 0.16 },
  { name: 'igloo', zh: '冰屋', region: 10, chance: 0.14 },
  { name: 'witch_hut', zh: '女巫小屋', region: 10, chance: 0.15 },
  { name: 'mineshaft', zh: '廢棄礦坑', region: 7, chance: 0.3 },
  { name: 'dungeon', zh: '地牢', region: 5, chance: 0.42 },
  { name: 'stronghold', zh: '要塞', region: 22, chance: 0.5 },
  { name: 'ruined_portal', zh: '毀壞傳送門', region: 8, chance: 0.22 },
  { name: 'shipwreck', zh: '沉船', region: 9, chance: 0.26 },
  { name: 'ocean_ruin', zh: '海洋遺跡', region: 8, chance: 0.24 },
  { name: 'jungle_temple', zh: '叢林神殿', region: 12, chance: 0.15 },
  { name: 'desert_well', zh: '沙漠水井', region: 6, chance: 0.12 }
];
V.STRUCTURE_TYPES = STRUCTURE_TYPES;

function structureSalt(name) {
  var map = {
    village: SALT.village, desert_temple: SALT.temple,
    igloo: SALT.igloo, witch_hut: SALT.hut,
    mineshaft: SALT.mineshaft, dungeon: SALT.dungeon,
    stronghold: SALT.stronghold, ruined_portal: SALT.portal,
    shipwreck: SALT.shipwreck, ocean_ruin: SALT.oceanRuin,
    jungle_temple: SALT.temple + 60, desert_well: SALT.temple + 61
  };
  return map[name] || SALT.structure;
}

/* 查詢某區域是否有結構（供地圖/除錯/測試使用） */
V.structureInRegion = function (seed, typeName, rx, rz) {
  var def = null;
  for (var i = 0; i < STRUCTURE_TYPES.length; i++) {
    if (STRUCTURE_TYPES[i].name === typeName) def = STRUCTURE_TYPES[i];
  }
  if (!def) return null;
  var rng = V.rngForRegion(seed, rx, rz, structureSalt(typeName));
  if (rng() > def.chance) return null;
  var span = def.region * CHUNK;
  var x = rx * span + rng.int(12, span - 13);
  var z = rz * span + rng.int(12, span - 13);
  return { type: typeName, zh: def.zh, x: x, z: z, rx: rx, rz: rz };
};

/* 找最近的結構（螺旋搜尋區域） */
V.findNearestStructure = function (seed, typeName, wx, wz, maxRegions) {
  var def = null;
  for (var i = 0; i < STRUCTURE_TYPES.length; i++) {
    if (STRUCTURE_TYPES[i].name === typeName) def = STRUCTURE_TYPES[i];
  }
  if (!def) return null;
  var span = def.region * CHUNK;
  var crx = Math.floor(wx / span);
  var crz = Math.floor(wz / span);
  var best = null;
  var bestDist = Infinity;
  var limit = maxRegions || 6;
  for (var r = 0; r <= limit; r++) {
    for (var dz = -r; dz <= r; dz++) {
      for (var dx = -r; dx <= r; dx++) {
        if (Math.max(Math.abs(dx), Math.abs(dz)) !== r) continue;
        var s = V.structureInRegion(seed, typeName, crx + dx, crz + dz);
        if (!s) continue;
        var d = Math.hypot(s.x - wx, s.z - wz);
        if (d < bestDist) { bestDist = d; best = s; }
      }
    }
    if (best && r >= 1) break;
  }
  if (best) best.distance = Math.round(bestDist);
  return best;
};

/* 結構地基：把 footprint 內地表整平到 baseY，下方填實、上方淨空 */
function flattenPad(ctx, cx, cz, halfX, halfZ, baseY, floorId) {
  for (var dz = -halfZ; dz <= halfZ; dz++) {
    for (var dx = -halfX; dx <= halfX; dx++) {
      var wx = cx + dx;
      var wz = cz + dz;
      for (var y = baseY + 1; y <= baseY + 7; y++) {
        if (inChunk(ctx, wx, y, wz)) setBlock(ctx, wx, y, wz, B.air, 0);
      }
      setBlock(ctx, wx, baseY, wz, floorId, 0);
      for (var fy = baseY - 1; fy >= baseY - 4; fy--) {
        if (!inChunk(ctx, wx, fy, wz)) continue;
        var cur = getBlock(ctx, wx, fy, wz);
        if (cur === B.air || cur === B.water) {
          setBlock(ctx, wx, fy, wz, B.dirt, 0);
        }
      }
    }
  }
}

function placeDoor(ctx, wx, y, wz, facingMeta) {
  setBlock(ctx, wx, y, wz, B.door, facingMeta);
  setBlock(ctx, wx, y + 1, wz, B.door, META.upper);
}

function placeWindow(ctx, wx, y, wz) {
  setBlock(ctx, wx, y, wz, B.glass, 0);
}

function placeTorchOnWall(ctx, wx, y, wz, facingMeta) {
  setBlock(ctx, wx, y, wz, B.torch, facingMeta);
}

function gableRoof(ctx, cx, baseY, cz, halfX, halfZ, roofId, ridgeAlongX) {
  var span = ridgeAlongX ? halfZ : halfX;
  for (var level = 0; level <= span; level++) {
    var y = baseY + level;
    if (ridgeAlongX) {
      for (var x = cx - halfX - 1; x <= cx + halfX + 1; x++) {
        setBlock(ctx, x, y, cz - (halfZ + 1 - level), roofId, 0);
        setBlock(ctx, x, y, cz + (halfZ + 1 - level), roofId, 0);
      }
    } else {
      for (var z = cz - halfZ - 1; z <= cz + halfZ + 1; z++) {
        setBlock(ctx, cx - (halfX + 1 - level), y, z, roofId, 0);
        setBlock(ctx, cx + (halfX + 1 - level), y, z, roofId, 0);
      }
    }
  }
  var ridgeY = baseY + span + 1;
  if (ridgeAlongX) {
    for (var rx = cx - halfX - 1; rx <= cx + halfX + 1; rx++) {
      setBlock(ctx, rx, ridgeY, cz, B.slab, 0);
    }
  } else {
    for (var rz = cz - halfZ - 1; rz <= cz + halfZ + 1; rz++) {
      setBlock(ctx, cx, ridgeY, rz, B.slab, 0);
    }
  }
}

function flatRoof(ctx, cx, y, cz, halfX, halfZ, roofId, trimId) {
  fillBox(ctx, cx - halfX - 1, y, cz - halfZ - 1,
    cx + halfX + 1, y, cz + halfZ + 1, roofId, 0);
  if (trimId) {
    for (var x = cx - halfX - 1; x <= cx + halfX + 1; x++) {
      setBlock(ctx, x, y + 1, cz - halfZ - 1, trimId, 0);
      setBlock(ctx, x, y + 1, cz + halfZ + 1, trimId, 0);
    }
    for (var z = cz - halfZ - 1; z <= cz + halfZ + 1; z++) {
      setBlock(ctx, cx - halfX - 1, y + 1, z, trimId, 0);
      setBlock(ctx, cx + halfX + 1, y + 1, z, trimId, 0);
    }
  }
}

function pyramidRoof(ctx, cx, baseY, cz, half, roofId, capId) {
  for (var level = 0; level <= half; level++) {
    var r = half + 1 - level;
    var y = baseY + level;
    for (var x = cx - r; x <= cx + r; x++) {
      setBlock(ctx, x, y, cz - r, roofId, 0);
      setBlock(ctx, x, y, cz + r, roofId, 0);
    }
    for (var z = cz - r; z <= cz + r; z++) {
      setBlock(ctx, cx - r, y, z, roofId, 0);
      setBlock(ctx, cx + r, y, z, roofId, 0);
    }
  }
  setBlock(ctx, cx, baseY + half + 1, cz, capId || roofId, 0);
}

/* 村莊房屋：依生態域換材質（平原橡木、沙漠砂岩、雪原雲杉、
 * 莽原相思木、針葉林原木），含床/箱/熔爐/工作台/書架配置。 */
function villagePalette(biome) {
  if (biome === 'desert') {
    return { wall: B.sandstone, trim: B.sandstone, roof: B.sandstone,
      floor: B.sandstone, log: B.sandstone, path: B.gravel_path };
  }
  if (biome === 'snow') {
    return { wall: B.planks, trim: B.log, roof: B.planks,
      floor: B.cobblestone, log: B.log, path: B.gravel_path };
  }
  if (biome === 'savanna') {
    return { wall: B.planks, trim: B.log, roof: B.planks,
      floor: B.dirt, log: B.log, path: B.gravel_path };
  }
  if (biome === 'taiga') {
    return { wall: B.cobblestone, trim: B.log, roof: B.planks,
      floor: B.planks, log: B.log, path: B.gravel_path };
  }
  return { wall: B.planks, trim: B.log, roof: B.planks,
    floor: B.planks, log: B.log, path: B.gravel_path };
}

function placeVillageHouse(ctx, rng, cx, cz, biome, kind) {
  var pal = villagePalette(biome);
  var groundY = V.heightAt(ctx.seed, cx, cz);
  if (groundY < SEA) return false;
  var halfX = kind === 'large' ? 4 : 3;
  var halfZ = kind === 'large' ? 3 : 3;
  if (kind === 'tower') { halfX = 2; halfZ = 2; }
  var wallH = kind === 'tower' ? 6 : 3;
  var baseY = groundY;
  flattenPad(ctx, cx, cz, halfX + 1, halfZ + 1, baseY, pal.floor);
  var y0 = baseY + 1;
  var yTop = y0 + wallH - 1;
  wallsBox(ctx, cx - halfX, y0, cz - halfZ, cx + halfX, yTop,
    cz + halfZ, pal.wall, 0);
  /* 角柱 */
  var corners = [[-halfX, -halfZ], [halfX, -halfZ],
    [-halfX, halfZ], [halfX, halfZ]];
  for (var c = 0; c < corners.length; c++) {
    column(ctx, cx + corners[c][0], y0, yTop, cz + corners[c][1],
      pal.trim, 0);
  }
  /* 門（朝向由 rng 決定）與窗 */
  var facing = rng.int(0, 3);
  var dir = DIRS[facing];
  var doorX = cx + dir.x * halfX;
  var doorZ = cz + dir.z * halfZ;
  if (dir.x !== 0) doorX = cx + dir.x * halfX;
  placeDoor(ctx, doorX, y0, doorZ, dir.meta);
  setBlock(ctx, doorX + dir.x, baseY, doorZ + dir.z, pal.path, 0);
  setBlock(ctx, doorX + dir.x * 2, baseY, doorZ + dir.z * 2, pal.path, 0);
  placeWindow(ctx, cx - halfX, y0 + 1, cz);
  placeWindow(ctx, cx + halfX, y0 + 1, cz);
  placeWindow(ctx, cx, y0 + 1, cz - halfZ);
  placeWindow(ctx, cx, y0 + 1, cz + halfZ);
  if (kind === 'large') {
    placeWindow(ctx, cx - 2, y0 + 1, cz - halfZ);
    placeWindow(ctx, cx + 2, y0 + 1, cz + halfZ);
  }
  /* 屋頂 */
  if (biome === 'desert') {
    flatRoof(ctx, cx, yTop + 1, cz, halfX, halfZ, pal.roof, pal.trim);
  } else if (kind === 'tower') {
    pyramidRoof(ctx, cx, yTop + 1, cz, halfX, pal.roof, pal.trim);
  } else {
    gableRoof(ctx, cx, yTop + 1, cz, halfX, halfZ, pal.roof,
      rng() < 0.5);
  }
  /* 室內配置：床、箱子、工作台、熔爐、書架、火把、地毯（羊毛） */
  var innerX = cx - halfX + 1;
  var innerZ = cz - halfZ + 1;
  setBlock(ctx, innerX, y0, innerZ, B.bed, META.north);
  setBlock(ctx, innerX, y0, innerZ + 1, B.bed, META.upper);
  setBlock(ctx, cx + halfX - 1, y0, innerZ, B.chest, META.south);
  if (kind === 'smithy' || rng() < 0.45) {
    setBlock(ctx, cx + halfX - 1, y0, cz + halfZ - 1, B.furnace,
      META.west);
    setBlock(ctx, cx + halfX - 2, y0, cz + halfZ - 1, B.crafting_table, 0);
    setBlock(ctx, cx + halfX - 1, y0 + 1, cz + halfZ - 1, B.lantern, 0);
  } else if (kind === 'library' || rng() < 0.4) {
    setBlock(ctx, cx + halfX - 1, y0, cz + halfZ - 1, B.bookshelf, 0);
    setBlock(ctx, cx + halfX - 1, y0 + 1, cz + halfZ - 1, B.bookshelf, 0);
    setBlock(ctx, cx + halfX - 2, y0, cz + halfZ - 1, B.crafting_table, 0);
  } else {
    setBlock(ctx, cx + halfX - 1, y0, cz + halfZ - 1, B.barrel, 0);
    setBlock(ctx, cx + halfX - 2, y0, cz + halfZ - 1, B.composter, 0);
  }
  setBlock(ctx, cx, y0, cz, B.wool, rng.int(0, 7));
  placeTorchOnWall(ctx, cx - halfX + 1, y0 + 2, cz, META.east);
  placeTorchOnWall(ctx, cx + halfX - 1, y0 + 2, cz, META.west);
  if (kind === 'tower') {
    /* 塔內梯子與瞭望層 */
    for (var ly = y0; ly <= yTop; ly++) {
      setBlock(ctx, cx - halfX + 1, ly, cz + halfZ - 1, B.ladder,
        META.east);
    }
    setBlock(ctx, cx, yTop, cz, B.chest, META.north);
    setBlock(ctx, cx, yTop + 1, cz, B.lantern, 0);
  }
  /* 屋外：乾草捆、堆肥桶、燈柱 */
  if (rng() < 0.5) {
    setBlock(ctx, cx + halfX + 2, baseY + 1, cz + halfZ, B.hay_bale, 0);
  }
  return true;
}

function placeVillageWell(ctx, rng, cx, cz, biome) {
  var pal = villagePalette(biome);
  var groundY = V.heightAt(ctx.seed, cx, cz);
  if (groundY < SEA) return;
  flattenPad(ctx, cx, cz, 3, 3, groundY, pal.path);
  var y0 = groundY + 1;
  wallsBox(ctx, cx - 1, y0, cz - 1, cx + 1, y0, cz + 1,
    B.cobblestone, 0);
  setBlock(ctx, cx, y0, cz, B.water, 0);
  var posts = [[-1, -1], [1, -1], [-1, 1], [1, 1]];
  for (var i = 0; i < posts.length; i++) {
    column(ctx, cx + posts[i][0], y0 + 1, y0 + 3, cz + posts[i][1],
      pal.log, 0);
  }
  fillBox(ctx, cx - 2, y0 + 4, cz - 2, cx + 2, y0 + 4, cz + 2,
    pal.roof, 0);
  setBlock(ctx, cx, y0 + 5, cz, B.slab, 0);
  setBlock(ctx, cx, y0 + 3, cz, B.lantern, 0);
}

function placeVillageFarm(ctx, rng, cx, cz, biome) {
  var groundY = V.heightAt(ctx.seed, cx, cz);
  if (groundY < SEA) return;
  var halfX = rng.int(3, 4);
  var halfZ = rng.int(2, 3);
  flattenPad(ctx, cx, cz, halfX + 1, halfZ + 1, groundY, B.dirt);
  for (var dz = -halfZ; dz <= halfZ; dz++) {
    for (var dx = -halfX; dx <= halfX; dx++) {
      var wx = cx + dx;
      var wz = cz + dz;
      if (dx === 0) {
        setBlock(ctx, wx, groundY, wz, B.water, 0);
      } else {
        setBlock(ctx, wx, groundY, wz, B.farmland, 7);
        if (rng() < 0.82) {
          setBlock(ctx, wx, groundY + 1, wz, B.wheat_crop, rng.int(8, 15));
        }
      }
    }
  }
  /* 圍欄與稻草人（南瓜頭） */
  for (var x = cx - halfX - 1; x <= cx + halfX + 1; x++) {
    setBlock(ctx, x, groundY + 1, cz - halfZ - 1, B.fence, 0);
    setBlock(ctx, x, groundY + 1, cz + halfZ + 1, B.fence, 0);
  }
  for (var z = cz - halfZ; z <= cz + halfZ; z++) {
    setBlock(ctx, cx - halfX - 1, groundY + 1, z, B.fence, 0);
    setBlock(ctx, cx + halfX + 1, groundY + 1, z, B.fence, 0);
  }
  setBlock(ctx, cx, groundY + 1, cz - halfZ - 1, B.air, 0);
  column(ctx, cx + halfX, groundY + 1, groundY + 2, cz, B.log, 0);
  setBlock(ctx, cx + halfX, groundY + 3, cz, B.pumpkin, META.west);
  setBlock(ctx, cx - halfX, groundY + 1, cz + halfZ, B.composter, 0);
  setBlock(ctx, cx - halfX, groundY + 1, cz - halfZ, B.barrel, 0);
}

function placeLampPost(ctx, cx, cz, biome) {
  var pal = villagePalette(biome);
  var groundY = V.heightAt(ctx.seed, cx, cz);
  if (groundY < SEA) return;
  column(ctx, cx, groundY + 1, groundY + 3, cz, pal.log, 0);
  setBlock(ctx, cx, groundY + 4, cz, B.fence, 0);
  setBlock(ctx, cx, groundY + 5, cz, B.lantern, 0);
}

function placePath(ctx, x0, z0, x1, z1, pathId) {
  var steps = Math.max(Math.abs(x1 - x0), Math.abs(z1 - z0), 1);
  for (var i = 0; i <= steps; i++) {
    var t = i / steps;
    var wx = Math.round(lerp(x0, x1, t));
    var wz = Math.round(lerp(z0, z1, t));
    var gy = V.heightAt(ctx.seed, wx, wz);
    if (gy < SEA) continue;
    if (!inChunk(ctx, wx, gy, wz)) continue;
    var cur = getBlock(ctx, wx, gy, wz);
    if (cur === B.grass || cur === B.dirt || cur === B.sand ||
        cur === B.snow || cur === B.podzol) {
      setBlock(ctx, wx, gy, wz, pathId, 0);
      var above = getBlock(ctx, wx, gy + 1, wz);
      if (!isSolidGen(above)) setBlock(ctx, wx, gy + 1, wz, B.air, 0);
    }
  }
}

function generateVillage(ctx, rng, cx, cz) {
  var biome = V.biomeAt(ctx.seed, cx, cz);
  var allowed = { plains: 1, desert: 1, snow: 1, savanna: 1, taiga: 1 };
  if (!allowed[biome]) return;
  var groundY = V.heightAt(ctx.seed, cx, cz);
  if (groundY < SEA || groundY > SEA + 9) return;
  if (V.slopeAt(ctx.seed, cx, cz) > 2) return;
  var pal = villagePalette(biome);
  placeVillageWell(ctx, rng, cx, cz, biome);
  var houseCount = rng.int(4, 7);
  var kinds = ['small', 'small', 'large', 'smithy', 'library', 'tower'];
  for (var i = 0; i < houseCount; i++) {
    var angle = (i / houseCount) * Math.PI * 2 + rng.range(-0.3, 0.3);
    var dist = rng.int(11, 19);
    var hx = cx + Math.round(Math.cos(angle) * dist);
    var hz = cz + Math.round(Math.sin(angle) * dist);
    var kind = kinds[Math.floor(rng() * kinds.length)];
    if (placeVillageHouse(ctx, rng, hx, hz, biome, kind)) {
      placePath(ctx, cx, cz, hx, hz, pal.path);
    }
  }
  var farms = rng.int(1, 2);
  for (var f = 0; f < farms; f++) {
    var fa = rng.range(0, Math.PI * 2);
    var fd = rng.int(13, 20);
    placeVillageFarm(ctx, rng,
      cx + Math.round(Math.cos(fa) * fd),
      cz + Math.round(Math.sin(fa) * fd), biome);
  }
  for (var l = 0; l < 4; l++) {
    var la = (l / 4) * Math.PI * 2 + 0.4;
    placeLampPost(ctx,
      cx + Math.round(Math.cos(la) * 7),
      cz + Math.round(Math.sin(la) * 7), biome);
  }
  /* 村莊邊界乾草與蜂箱 */
  if (rng() < 0.7) {
    var bx = cx + rng.int(-9, 9);
    var bz = cz + rng.int(-9, 9);
    var by = V.heightAt(ctx.seed, bx, bz);
    setBlock(ctx, bx, by + 1, bz, B.hay_bale, 0);
    setBlock(ctx, bx + 1, by + 1, bz, B.hay_bale, 0);
    setBlock(ctx, bx, by + 2, bz, B.beehive, META.south);
  }
}


function generateDesertTemple(ctx, rng, cx, cz) {
  var biome = V.biomeAt(ctx.seed, cx, cz);
  if (biome !== 'desert' && biome !== 'badlands') return;
  var groundY = V.heightAt(ctx.seed, cx, cz);
  if (groundY < SEA) return;
  var half = 7;
  flattenPad(ctx, cx, cz, half + 1, half + 1, groundY, B.sandstone);
  var y0 = groundY + 1;
  /* 階梯金字塔主體 */
  for (var level = 0; level < 5; level++) {
    var r = half - level;
    var y = y0 + level;
    for (var x = cx - r; x <= cx + r; x++) {
      setBlock(ctx, x, y, cz - r, B.sandstone, 0);
      setBlock(ctx, x, y, cz + r, B.sandstone, 0);
    }
    for (var z = cz - r; z <= cz + r; z++) {
      setBlock(ctx, cx - r, y, z, B.sandstone, 0);
      setBlock(ctx, cx + r, y, z, B.sandstone, 0);
    }
  }
  /* 雙塔 */
  var towers = [[-half, -half], [half, -half]];
  for (var t = 0; t < towers.length; t++) {
    var tx = cx + towers[t][0];
    var tz = cz + towers[t][1];
    wallsBox(ctx, tx - 1, y0, tz - 1, tx + 1, y0 + 6, tz + 1,
      B.sandstone, 0);
    fillBox(ctx, tx - 1, y0 + 7, tz - 1, tx + 1, y0 + 7, tz + 1,
      B.chiseled_stone, 0);
    setBlock(ctx, tx, y0 + 5, tz - 1, B.air, 0);
    setBlock(ctx, tx, y0 + 3, tz, B.chest, META.south);
  }
  /* 入口與內廳 */
  fillBox(ctx, cx - 1, y0, cz + half, cx + 1, y0 + 2, cz + half,
    B.air, 0);
  fillBox(ctx, cx - 3, y0, cz - 3, cx + 3, y0 + 3, cz + 3, B.air, 0);
  setBlock(ctx, cx, y0, cz, B.chiseled_stone, 0);
  setBlock(ctx, cx - 2, y0, cz - 2, B.chest, META.east);
  setBlock(ctx, cx + 2, y0, cz - 2, B.chest, META.west);
  setBlock(ctx, cx - 2, y0, cz + 2, B.chest, META.east);
  setBlock(ctx, cx + 2, y0, cz + 2, B.chest, META.west);
  /* 陷阱坑：壓力板 + TNT（生成器只放方塊，觸發由紅石系統負責） */
  setBlock(ctx, cx, y0 - 1, cz, B.pressure_plate, 0);
  fillBox(ctx, cx - 1, y0 - 4, cz - 1, cx + 1, y0 - 3, cz + 1, B.tnt, 0);
  fillBox(ctx, cx - 2, y0 - 2, cz - 2, cx + 2, y0 - 2, cz + 2,
    B.sandstone, 0);
  setBlock(ctx, cx, y0 - 2, cz, B.air, 0);
  /* 裝飾陶土紋 */
  var deco = [[-3, -half], [3, -half], [-3, half], [3, half]];
  for (var d = 0; d < deco.length; d++) {
    setBlock(ctx, cx + deco[d][0], y0 + 1, cz + deco[d][1],
      B.terracotta, 0);
    setBlock(ctx, cx + deco[d][0], y0 + 2, cz + deco[d][1],
      B.terracotta, 0);
  }
}

function generateJungleTemple(ctx, rng, cx, cz) {
  var biome = V.biomeAt(ctx.seed, cx, cz);
  if (biome !== 'jungle') return;
  var groundY = V.heightAt(ctx.seed, cx, cz);
  if (groundY < SEA) return;
  var halfX = 6;
  var halfZ = 5;
  flattenPad(ctx, cx, cz, halfX + 1, halfZ + 1, groundY, B.mossy_cobble);
  var y0 = groundY + 1;
  for (var level = 0; level < 3; level++) {
    var rx = halfX - level;
    var rz = halfZ - level;
    var y = y0 + level * 2;
    wallsBox(ctx, cx - rx, y, cz - rz, cx + rx, y + 1, cz + rz,
      level % 2 ? B.cobblestone : B.mossy_cobble, 0);
  }
  fillBox(ctx, cx - 3, y0 + 6, cz - 2, cx + 3, y0 + 6, cz + 2,
    B.mossy_cobble, 0);
  setBlock(ctx, cx, y0 + 7, cz, B.chiseled_stone, 0);
  fillBox(ctx, cx - 1, y0, cz + halfZ, cx + 1, y0 + 2, cz + halfZ,
    B.air, 0);
  fillBox(ctx, cx - 3, y0, cz - 2, cx + 3, y0 + 3, cz + 2, B.air, 0);
  /* 拉桿謎題牆 + 寶箱 + 發射器替代（活塞） */
  setBlock(ctx, cx - 3, y0 + 1, cz - 2, B.lever, META.south);
  setBlock(ctx, cx, y0 + 1, cz - 2, B.lever, META.south);
  setBlock(ctx, cx + 3, y0 + 1, cz - 2, B.lever, META.south);
  setBlock(ctx, cx, y0, cz - 1, B.chest, META.south);
  setBlock(ctx, cx - 2, y0 + 1, cz + 2, B.piston, META.north);
  setBlock(ctx, cx + 2, y0 + 1, cz + 2, B.piston, META.north);
  setBlock(ctx, cx - 2, y0, cz + 2, B.redstone_wire, 0);
  setBlock(ctx, cx + 2, y0, cz + 2, B.redstone_wire, 0);
  /* 藤蔓覆蓋 */
  for (var i = 0; i < 26; i++) {
    var vx = cx + rng.int(-halfX, halfX);
    var vz = cz + (rng() < 0.5 ? -halfZ : halfZ);
    var vy = y0 + rng.int(0, 4);
    setLeaf(ctx, vx, vy, vz + (vz < cz ? -1 : 1), B.leaves);
  }
}

function generateIgloo(ctx, rng, cx, cz) {
  var biome = V.biomeAt(ctx.seed, cx, cz);
  if (biome !== 'snow' && biome !== 'taiga') return;
  var groundY = V.heightAt(ctx.seed, cx, cz);
  if (groundY < SEA) return;
  flattenPad(ctx, cx, cz, 4, 4, groundY, B.snow);
  var y0 = groundY + 1;
  /* 雪磚圓頂（以雪塊/冰呈現） */
  for (var dy = 0; dy <= 3; dy++) {
    var r = dy === 3 ? 1.6 : 3 - dy * 0.45;
    var ri = Math.ceil(r);
    for (var dz = -ri; dz <= ri; dz++) {
      for (var dx = -ri; dx <= ri; dx++) {
        var d = Math.sqrt(dx * dx + dz * dz);
        if (d > r) continue;
        if (dy < 3 && d < r - 1) continue;
        var id = randAt(ctx.seed, cx + dx, y0 + dy, cz + dz,
          SALT.igloo) < 0.12 ? B.packed_ice : B.snow;
        setBlock(ctx, cx + dx, y0 + dy, cz + dz, id, 0);
      }
    }
  }
  fillBox(ctx, cx - 2, y0, cz - 2, cx + 2, y0 + 1, cz + 2, B.air, 0);
  /* 入口隧道 */
  fillBox(ctx, cx, y0, cz + 3, cx, y0 + 1, cz + 5, B.air, 0);
  wallsBox(ctx, cx - 1, y0, cz + 3, cx + 1, y0 + 2, cz + 5, B.snow, 0);
  fillBox(ctx, cx, y0, cz + 3, cx, y0 + 1, cz + 6, B.air, 0);
  setBlock(ctx, cx - 2, y0, cz - 2, B.bed, META.east);
  setBlock(ctx, cx - 1, y0, cz - 2, B.bed, META.upper);
  setBlock(ctx, cx + 2, y0, cz - 2, B.furnace, META.south);
  setBlock(ctx, cx + 2, y0, cz + 2, B.crafting_table, 0);
  setBlock(ctx, cx - 2, y0, cz + 2, B.chest, META.east);
  setBlock(ctx, cx, y0 + 2, cz, B.lantern, 0);
  setBlock(ctx, cx + 1, y0, cz - 2, B.wool, 4);
  /* 地下室：梯子 + 釀造台替代（煉藥鍋以熔爐+箱示意） */
  if (rng() < 0.55) {
    for (var ly = y0 - 1; ly >= y0 - 6; ly--) {
      setBlock(ctx, cx + 2, ly, cz, B.air, 0);
      setBlock(ctx, cx + 2, ly, cz + 1, B.ladder, META.north);
    }
    var by = y0 - 7;
    hollowBox(ctx, cx - 2, by, cz - 2, cx + 3, by + 3, cz + 2,
      B.stone_brick, 0);
    fillBox(ctx, cx - 1, by + 1, cz - 1, cx + 2, by + 2, cz + 1,
      B.air, 0);
    setBlock(ctx, cx - 1, by + 1, cz - 1, B.chest, META.east);
    setBlock(ctx, cx + 2, by + 1, cz - 1, B.furnace, META.west);
    setBlock(ctx, cx, by + 3, cz, B.lantern, 0);
    setBlock(ctx, cx - 1, by + 1, cz + 1, B.iron_block, 0);
  }
}

function generateWitchHut(ctx, rng, cx, cz) {
  var biome = V.biomeAt(ctx.seed, cx, cz);
  if (biome !== 'swamp' && biome !== 'mangrove_swamp') return;
  var groundY = Math.max(V.heightAt(ctx.seed, cx, cz), SEA - 1);
  var floorY = SEA + 3;
  /* 高腳柱 */
  var legs = [[-2, -2], [2, -2], [-2, 2], [2, 2]];
  for (var i = 0; i < legs.length; i++) {
    column(ctx, cx + legs[i][0], groundY, floorY - 1,
      cz + legs[i][1], B.log, 0);
  }
  fillBox(ctx, cx - 3, floorY, cz - 3, cx + 3, floorY, cz + 3,
    B.planks, 0);
  var y0 = floorY + 1;
  wallsBox(ctx, cx - 3, y0, cz - 3, cx + 3, y0 + 2, cz + 3,
    B.planks, 0);
  var corners = [[-3, -3], [3, -3], [-3, 3], [3, 3]];
  for (var c = 0; c < corners.length; c++) {
    column(ctx, cx + corners[c][0], y0, y0 + 2, cz + corners[c][1],
      B.log, 0);
  }
  placeWindow(ctx, cx - 3, y0 + 1, cz);
  placeWindow(ctx, cx + 3, y0 + 1, cz);
  placeWindow(ctx, cx, y0 + 1, cz - 3);
  placeDoor(ctx, cx, y0, cz + 3, META.south);
  gableRoof(ctx, cx, y0 + 3, cz, 3, 3, B.planks, true);
  /* 陽台 */
  fillBox(ctx, cx - 2, floorY, cz + 4, cx + 2, floorY, cz + 5,
    B.planks, 0);
  for (var x = cx - 2; x <= cx + 2; x++) {
    setBlock(ctx, x, floorY + 1, cz + 5, B.fence, 0);
  }
  /* 室內：煉藥鍋替代、箱、蘑菇盆栽、黑貓窩（羊毛） */
  setBlock(ctx, cx - 2, y0, cz - 2, B.furnace, META.east);
  setBlock(ctx, cx + 2, y0, cz - 2, B.chest, META.west);
  setBlock(ctx, cx + 2, y0, cz + 2, B.crafting_table, 0);
  setBlock(ctx, cx - 2, y0, cz + 2, B.mushroom, 0);
  setBlock(ctx, cx, y0, cz, B.wool, 15);
  setBlock(ctx, cx, y0 + 2, cz, B.lantern, 0);
  /* 屋外蘑菇與睡蓮 */
  for (var m = 0; m < 5; m++) {
    var mx = cx + rng.int(-5, 5);
    var mz = cz + rng.int(-5, 5);
    var my = V.heightAt(ctx.seed, mx, mz);
    if (my >= SEA) setIfReplaceable(ctx, mx, my + 1, mz, B.mushroom, 0);
  }
}

function generateDesertWell(ctx, rng, cx, cz) {
  var biome = V.biomeAt(ctx.seed, cx, cz);
  if (biome !== 'desert') return;
  var groundY = V.heightAt(ctx.seed, cx, cz);
  if (groundY < SEA) return;
  flattenPad(ctx, cx, cz, 2, 2, groundY, B.sandstone);
  var y0 = groundY + 1;
  wallsBox(ctx, cx - 1, y0, cz - 1, cx + 1, y0, cz + 1,
    B.sandstone, 0);
  setBlock(ctx, cx, y0, cz, B.water, 0);
  var posts = [[-1, -1], [1, -1], [-1, 1], [1, 1]];
  for (var i = 0; i < posts.length; i++) {
    column(ctx, cx + posts[i][0], y0 + 1, y0 + 2, cz + posts[i][1],
      B.sandstone, 0);
  }
  fillBox(ctx, cx - 2, y0 + 3, cz - 2, cx + 2, y0 + 3, cz + 2,
    B.sandstone, 0);
  setBlock(ctx, cx, y0 + 4, cz, B.slab, 0);
}

function generateRuinedPortal(ctx, rng, cx, cz) {
  var groundY = V.heightAt(ctx.seed, cx, cz);
  if (groundY < SEA - 2) return;
  var baseY = Math.max(groundY, SEA);
  var facing = rng.int(0, 1);
  var broken = rng.range(0.25, 0.6);
  /* 黑曜石門框 4x5，部分缺損 + 哭泣黑曜石 */
  for (var dy = 0; dy <= 4; dy++) {
    for (var dx = -1; dx <= 2; dx++) {
      var isFrame = dx === -1 || dx === 2 || dy === 0 || dy === 4;
      if (!isFrame) continue;
      if (rng() < broken && dy > 0) continue;
      var wx = facing === 0 ? cx + dx : cx;
      var wz = facing === 0 ? cz : cz + dx;
      var id = rng() < 0.22 ? B.crying_obsidian : B.obsidian;
      setBlock(ctx, wx, baseY + dy, wz, id, 0);
    }
  }
  /* 地獄岩基座與熔岩 */
  for (var dz = -2; dz <= 2; dz++) {
    for (var ddx = -2; ddx <= 3; ddx++) {
      if (rng() > 0.72) continue;
      var px = facing === 0 ? cx + ddx : cx + dz;
      var pz = facing === 0 ? cz + dz : cz + ddx;
      var py = V.heightAt(ctx.seed, px, pz);
      var pick = rng();
      var bid = pick < 0.5 ? B.netherrack :
        (pick < 0.75 ? B.magma : B.basalt);
      setBlock(ctx, px, py, pz, bid, 0);
      if (rng() < 0.12) setBlock(ctx, px, py + 1, pz, B.lava, 0);
    }
  }
  /* 寶箱與金塊殘跡 */
  var chestX = cx + rng.int(-3, 3);
  var chestZ = cz + rng.int(-3, 3);
  var chestY = V.heightAt(ctx.seed, chestX, chestZ);
  setBlock(ctx, chestX, chestY + 1, chestZ, B.chest, META.north);
  if (rng() < 0.5) {
    setBlock(ctx, cx + 2, baseY + 1, cz + 1, B.gold_block, 0);
  }
  setBlock(ctx, cx - 1, baseY + 5, cz, B.lodestone, 0);
}


function mineshaftCorridor(ctx, rng, sx, sy, sz, dir, length) {
  var x = sx;
  var z = sz;
  for (var step = 0; step < length; step++) {
    /* 隧道截面 3 寬 3 高，木支撐每 4 格一組 */
    for (var dy = 0; dy <= 2; dy++) {
      for (var side = -1; side <= 1; side++) {
        var wx = x + dir.z * side;
        var wz = z + dir.x * side;
        if (!inChunk(ctx, wx, sy + dy, wz)) continue;
        if (getBlock(ctx, wx, sy + dy, wz) === B.bedrock) continue;
        setBlock(ctx, wx, sy + dy, wz, B.air, 0);
      }
    }
    for (var fs = -1; fs <= 1; fs++) {
      var fx = x + dir.z * fs;
      var fz = z + dir.x * fs;
      if (inChunk(ctx, fx, sy - 1, fz) &&
          getBlock(ctx, fx, sy - 1, fz) === B.air) {
        setBlock(ctx, fx, sy - 1, fz, B.planks, 0);
      }
    }
    if (step % 4 === 0) {
      var lx = x + dir.z;
      var lz = z + dir.x;
      var rx2 = x - dir.z;
      var rz2 = z - dir.x;
      column(ctx, lx, sy, sy + 2, lz, B.log, 0);
      column(ctx, rx2, sy, sy + 2, rz2, B.log, 0);
      for (var bs = -1; bs <= 1; bs++) {
        setBlock(ctx, x + dir.z * bs, sy + 2, z + dir.x * bs,
          B.planks, 0);
      }
      if (rng() < 0.5) {
        setBlock(ctx, lx, sy + 1, lz, B.torch, META.east);
      }
    }
    /* 鐵軌與蛛網 */
    if (rng() < 0.72) {
      setBlock(ctx, x, sy, z, B.rail, dir.meta);
    }
    if (rng() < 0.05) {
      setBlock(ctx, x + dir.z, sy + 2, z + dir.x, B.cobweb, 0);
    }
    if (rng() < 0.02) {
      setBlock(ctx, x - dir.z, sy, z - dir.x, B.chest, dir.meta);
    }
    x += dir.x;
    z += dir.z;
  }
  return { x: x, z: z };
}

function generateMineshaft(ctx, rng, cx, cz) {
  var sy = rng.int(10, 24);
  var dir = DIRS[rng.int(0, 3)];
  var end = mineshaftCorridor(ctx, rng, cx, sy, cz, dir, rng.int(18, 30));
  /* 分叉走廊 */
  var branches = rng.int(2, 4);
  for (var i = 0; i < branches; i++) {
    var t = rng.range(0.2, 0.85);
    var bx = Math.round(lerp(cx, end.x, t));
    var bz = Math.round(lerp(cz, end.z, t));
    var bdir = DIRS[rng.int(0, 3)];
    var bend = mineshaftCorridor(ctx, rng, bx, sy + rng.int(-2, 2),
      bz, bdir, rng.int(10, 20));
    if (rng() < 0.5) {
      mineshaftCorridor(ctx, rng, bend.x, sy, bend.z,
        DIRS[rng.int(0, 3)], rng.int(8, 14));
    }
  }
  /* 中央儲藏室 */
  hollowBox(ctx, cx - 2, sy - 1, cz - 2, cx + 2, sy + 3, cz + 2,
    B.planks, 0);
  fillBox(ctx, cx - 1, sy, cz - 1, cx + 1, sy + 2, cz + 1, B.air, 0);
  setBlock(ctx, cx - 1, sy, cz - 1, B.chest, META.east);
  setBlock(ctx, cx + 1, sy, cz + 1, B.barrel, 0);
  setBlock(ctx, cx, sy + 2, cz, B.lantern, 0);
  setBlock(ctx, cx + 1, sy, cz - 1, B.crafting_table, 0);
}

function generateDungeon(ctx, rng, cx, cz) {
  var sy = rng.int(6, 26);
  var halfX = rng.int(3, 4);
  var halfZ = rng.int(3, 4);
  /* 苔石外殼房間 */
  for (var y = sy - 1; y <= sy + 4; y++) {
    for (var dz = -halfZ - 1; dz <= halfZ + 1; dz++) {
      for (var dx = -halfX - 1; dx <= halfX + 1; dx++) {
        var wx = cx + dx;
        var wz = cz + dz;
        var shell = Math.abs(dx) === halfX + 1 ||
          Math.abs(dz) === halfZ + 1 || y === sy - 1 || y === sy + 4;
        if (!inChunk(ctx, wx, y, wz)) continue;
        if (getBlock(ctx, wx, y, wz) === B.bedrock) continue;
        if (shell) {
          var pick = randAt(ctx.seed, wx, y, wz, SALT.dungeon);
          setBlock(ctx, wx, y, wz,
            pick < 0.55 ? B.mossy_cobble : B.cobblestone, 0);
        } else {
          setBlock(ctx, wx, y, wz, B.air, 0);
        }
      }
    }
  }
  /* 生怪磚替代：強化深板岩 + 靈魂沙基座（生成器不生成實體） */
  setBlock(ctx, cx, sy, cz, B.soul_sand, 0);
  setBlock(ctx, cx, sy + 1, cz, B.reinforced_deepslate, 0);
  setBlock(ctx, cx, sy + 2, cz, B.cobweb, 0);
  var chests = rng.int(1, 2);
  for (var i = 0; i < chests; i++) {
    var chx = cx + rng.int(-halfX + 1, halfX - 1);
    var chz = cz + (rng() < 0.5 ? -halfZ + 1 : halfZ - 1);
    setBlock(ctx, chx, sy, chz, B.chest, META.south);
  }
  setBlock(ctx, cx - halfX + 1, sy + 2, cz, B.torch, META.east);
  setBlock(ctx, cx + halfX - 1, sy + 2, cz, B.torch, META.west);
  if (rng() < 0.4) {
    setBlock(ctx, cx + rng.int(-2, 2), sy, cz + rng.int(-2, 2),
      B.mushroom, 0);
  }
}

function strongholdRoom(ctx, rng, cx, cy, cz, kind) {
  var halfX = kind === 'library' ? 5 : 4;
  var halfZ = kind === 'library' ? 4 : 3;
  var height = kind === 'library' ? 6 : 4;
  for (var y = cy - 1; y <= cy + height; y++) {
    for (var dz = -halfZ - 1; dz <= halfZ + 1; dz++) {
      for (var dx = -halfX - 1; dx <= halfX + 1; dx++) {
        var wx = cx + dx;
        var wz = cz + dz;
        var shell = Math.abs(dx) === halfX + 1 ||
          Math.abs(dz) === halfZ + 1 || y === cy - 1 ||
          y === cy + height;
        if (!inChunk(ctx, wx, y, wz)) continue;
        if (getBlock(ctx, wx, y, wz) === B.bedrock) continue;
        if (shell) {
          var pick = randAt(ctx.seed, wx, y, wz, SALT.stronghold);
          var id = B.stone_brick;
          if (pick < 0.18) id = B.mossy_cobble;
          else if (pick < 0.3) id = B.cracked_stone_brick;
          else if (pick < 0.36) id = B.chiseled_stone;
          setBlock(ctx, wx, y, wz, id, 0);
        } else {
          setBlock(ctx, wx, y, wz, B.air, 0);
        }
      }
    }
  }
  if (kind === 'library') {
    for (var sx = -halfX + 1; sx <= halfX - 1; sx += 2) {
      setBlock(ctx, cx + sx, cy, cz - halfZ + 1, B.bookshelf, 0);
      setBlock(ctx, cx + sx, cy + 1, cz - halfZ + 1, B.bookshelf, 0);
      setBlock(ctx, cx + sx, cy + 3, cz - halfZ + 1, B.bookshelf, 0);
      setBlock(ctx, cx + sx, cy + 4, cz - halfZ + 1, B.bookshelf, 0);
    }
    setBlock(ctx, cx, cy, cz, B.crafting_table, 0);
    setBlock(ctx, cx + 2, cy, cz + 2, B.chest, META.west);
    setBlock(ctx, cx - 2, cy + 2, cz, B.lantern, 0);
    setBlock(ctx, cx + 2, cy + 2, cz, B.lantern, 0);
  } else if (kind === 'portal') {
    /* 終界傳送門框（以強化深板岩 + 末影眼替代的螢光石示意） */
    for (var i = -2; i <= 2; i++) {
      setBlock(ctx, cx + i, cy, cz - 2, B.reinforced_deepslate, 0);
      setBlock(ctx, cx + i, cy, cz + 2, B.reinforced_deepslate, 0);
      setBlock(ctx, cx - 2, cy, cz + i, B.reinforced_deepslate, 0);
      setBlock(ctx, cx + 2, cy, cz + i, B.reinforced_deepslate, 0);
      if (Math.abs(i) < 2) {
        setBlock(ctx, cx + i, cy, cz - 2, B.glowstone, 0);
      }
    }
    fillBox(ctx, cx - 1, cy, cz - 1, cx + 1, cy, cz + 1, B.lava, 0);
    setBlock(ctx, cx, cy + 1, cz, B.reinforced_deepslate, 0);
    setBlock(ctx, cx - halfX + 1, cy + 2, cz, B.torch, META.east);
    setBlock(ctx, cx + halfX - 1, cy + 2, cz, B.torch, META.west);
  } else if (kind === 'prison') {
    for (var bx = -halfX + 2; bx <= halfX - 2; bx += 2) {
      column(ctx, cx + bx, cy, cy + 2, cz + halfZ - 1, B.iron_block, 0);
    }
    setBlock(ctx, cx, cy, cz - halfZ + 1, B.bed, META.south);
    setBlock(ctx, cx + 2, cy, cz - halfZ + 1, B.chest, META.south);
  } else {
    setBlock(ctx, cx - 2, cy, cz, B.chest, META.east);
    setBlock(ctx, cx + 2, cy, cz, B.barrel, 0);
    setBlock(ctx, cx, cy + 2, cz, B.lantern, 0);
  }
  return { halfX: halfX, halfZ: halfZ };
}

function strongholdCorridor(ctx, x0, y, z0, x1, z1) {
  var steps = Math.max(Math.abs(x1 - x0), Math.abs(z1 - z0), 1);
  for (var i = 0; i <= steps; i++) {
    var t = i / steps;
    var wx = Math.round(lerp(x0, x1, t));
    var wz = Math.round(lerp(z0, z1, t));
    for (var dy = -1; dy <= 3; dy++) {
      for (var side = -1; side <= 1; side++) {
        var px = wx + side;
        var pz = wz;
        if (Math.abs(x1 - x0) < Math.abs(z1 - z0)) {
          px = wx;
          pz = wz + side;
        }
        if (!inChunk(ctx, px, y + dy, pz)) continue;
        if (getBlock(ctx, px, y + dy, pz) === B.bedrock) continue;
        if (dy === -1 || dy === 3 || side !== 0) {
          var pick = randAt(ctx.seed, px, y + dy, pz,
            SALT.stronghold + 5);
          if (dy === -1 || dy === 3) {
            setBlock(ctx, px, y + dy, pz,
              pick < 0.2 ? B.cracked_stone_brick : B.stone_brick, 0);
          } else if (getBlock(ctx, px, y + dy, pz) === B.air) {
            setBlock(ctx, px, y + dy, pz, B.stone_brick, 0);
          }
        } else {
          setBlock(ctx, px, y + dy, pz, B.air, 0);
        }
      }
    }
    if (i % 6 === 0) {
      setBlock(ctx, wx, y + 2, wz, B.torch, META.north);
    }
  }
}

function generateStronghold(ctx, rng, cx, cz) {
  var cy = rng.int(8, 16);
  var rooms = [
    { dx: 0, dz: 0, kind: 'hall' },
    { dx: 14, dz: 0, kind: 'library' },
    { dx: -14, dz: 4, kind: 'prison' },
    { dx: 4, dz: 14, kind: 'portal' },
    { dx: -6, dz: -13, kind: 'hall' }
  ];
  for (var i = 0; i < rooms.length; i++) {
    strongholdRoom(ctx, rng, cx + rooms[i].dx, cy, cz + rooms[i].dz,
      rooms[i].kind);
    if (i > 0) {
      strongholdCorridor(ctx, cx, cy, cz,
        cx + rooms[i].dx, cz + rooms[i].dz);
    }
  }
  /* 螺旋樓梯井通往地表方向（只挖一段，留給玩家探索） */
  for (var s = 0; s < 10; s++) {
    var sx = cx + Math.round(Math.cos(s * 0.9) * 2);
    var sz = cz + Math.round(Math.sin(s * 0.9) * 2);
    setBlock(ctx, sx, cy + s, sz, B.stone_brick, 0);
    setBlock(ctx, sx, cy + s + 1, sz, B.air, 0);
    setBlock(ctx, sx, cy + s + 2, sz, B.air, 0);
  }
}

function generateShipwreck(ctx, rng, cx, cz) {
  var biome = V.biomeAt(ctx.seed, cx, cz);
  if (biome !== 'ocean' && biome !== 'deep_ocean' &&
      biome !== 'beach') {
    return;
  }
  var floorY = V.heightAt(ctx.seed, cx, cz);
  var baseY = Math.min(floorY + 1, SEA - 3);
  var facing = rng.int(0, 3);
  var dir = DIRS[facing];
  var side = { x: dir.z, z: dir.x };
  var length = rng.int(11, 15);
  var broken = rng() < 0.5;
  function shipBlock(lx, ly, lz, id, meta) {
    var wx = cx + dir.x * lx + side.x * lz;
    var wz = cz + dir.z * lx + side.z * lz;
    setBlock(ctx, wx, baseY + ly, wz, id, meta || 0);
  }
  /* 船體：龍骨、船身漸寬、甲板 */
  for (var lx = -Math.floor(length / 2); lx <= Math.floor(length / 2); lx++) {
    var t = 1 - Math.abs(lx) / (length / 2 + 1);
    var halfW = Math.max(0, Math.round(t * 2.4));
    if (broken && lx > 2 && rng() < 0.45) continue;
    for (var lz = -halfW; lz <= halfW; lz++) {
      shipBlock(lx, 0, lz, B.planks);
      if (Math.abs(lz) === halfW && halfW > 0) {
        shipBlock(lx, 1, lz, B.planks);
        shipBlock(lx, 2, lz, B.planks);
        if (rng() < 0.8) shipBlock(lx, 3, lz, B.fence);
      }
    }
    if (halfW >= 2) {
      shipBlock(lx, 2, -1, B.planks);
      shipBlock(lx, 2, 1, B.planks);
    }
  }
  /* 船艙與寶箱 */
  for (var cy2 = 1; cy2 <= 3; cy2++) {
    for (var cz2 = -1; cz2 <= 1; cz2++) {
      shipBlock(-3, cy2, cz2, B.planks);
    }
  }
  shipBlock(-4, 1, 0, B.chest, dir.meta);
  shipBlock(-4, 1, 1, B.barrel);
  shipBlock(3, 1, 0, B.chest, dir.meta);
  shipBlock(0, 1, 0, B.crafting_table);
  /* 桅杆與破帆（羊毛） */
  var mastH = rng.int(5, 8);
  for (var my = 1; my <= mastH; my++) {
    shipBlock(1, my, 0, B.log);
  }
  for (var sy = 3; sy < mastH; sy++) {
    var sailW = sy < mastH - 1 ? 2 : 1;
    for (var sz = -sailW; sz <= sailW; sz++) {
      if (sz === 0) continue;
      if (rng() < 0.3) continue;
      shipBlock(1, sy, sz, B.wool, 0);
    }
  }
  shipBlock(1, mastH + 1, 0, B.lantern);
  /* 船首斜桅 */
  var bow = Math.floor(length / 2);
  shipBlock(bow + 1, 3, 0, B.log);
  shipBlock(bow + 2, 4, 0, B.log);
}

function generateOceanRuin(ctx, rng, cx, cz) {
  var biome = V.biomeAt(ctx.seed, cx, cz);
  if (biome !== 'ocean' && biome !== 'deep_ocean') return;
  var floorY = V.heightAt(ctx.seed, cx, cz);
  var clusters = rng.int(2, 4);
  for (var c = 0; c < clusters; c++) {
    var ox = cx + rng.int(-9, 9);
    var oz = cz + rng.int(-9, 9);
    var oy = V.heightAt(ctx.seed, ox, oz);
    var half = rng.int(2, 3);
    var height = rng.int(2, 4);
    for (var y = 0; y < height; y++) {
      for (var dz = -half; dz <= half; dz++) {
        for (var dx = -half; dx <= half; dx++) {
          if (Math.abs(dx) !== half && Math.abs(dz) !== half) continue;
          if (rng() < 0.3 + y * 0.16) continue;
          var pick = rng();
          var id = pick < 0.5 ? B.prismarine :
            (pick < 0.75 ? B.stone_brick : B.mossy_cobble);
          setBlock(ctx, ox + dx, oy + 1 + y, oz + dz, id, 0);
        }
      }
    }
    setBlock(ctx, ox, oy + 1, oz, B.chest, META.north);
    if (rng() < 0.6) {
      setBlock(ctx, ox + half, oy + height, oz + half,
        B.sea_lantern, 0);
    }
    if (rng() < 0.5) {
      setBlock(ctx, ox - 1, oy + 1, oz + 1, B.coral, rng.int(0, 4));
    }
  }
  if (floorY < SEA - 4 && rng() < 0.5) {
    setBlock(ctx, cx, floorY + 1, cz, B.magma, 0);
  }
}

/* 結構分派：檢查鄰近區域中可能影響本 chunk 的結構 */
function generateStructures(ctx) {
  for (var t = 0; t < STRUCTURE_TYPES.length; t++) {
    var def = STRUCTURE_TYPES[t];
    var span = def.region * CHUNK;
    var crx = Math.floor(ctx.ox / span);
    var crz = Math.floor(ctx.oz / span);
    for (var drx = -1; drx <= 1; drx++) {
      for (var drz = -1; drz <= 1; drz++) {
        var rx = crx + drx;
        var rz = crz + drz;
        var rng = V.rngForRegion(ctx.seed, rx, rz,
          structureSalt(def.name));
        if (rng() > def.chance) continue;
        var sx = rx * span + rng.int(12, span - 13);
        var sz = rz * span + rng.int(12, span - 13);
        /* 距離預檢：結構影響半徑約 26 格 */
        if (sx < ctx.ox - 28 || sx > ctx.ox + CHUNK + 28) continue;
        if (sz < ctx.oz - 28 || sz > ctx.oz + CHUNK + 28) continue;
        var buildRng = V.rngForRegion(ctx.seed, rx, rz,
          structureSalt(def.name) + 900);
        if (def.name === 'village') generateVillage(ctx, buildRng, sx, sz);
        else if (def.name === 'desert_temple') {
          generateDesertTemple(ctx, buildRng, sx, sz);
        } else if (def.name === 'jungle_temple') {
          generateJungleTemple(ctx, buildRng, sx, sz);
        } else if (def.name === 'igloo') generateIgloo(ctx, buildRng, sx, sz);
        else if (def.name === 'witch_hut') {
          generateWitchHut(ctx, buildRng, sx, sz);
        } else if (def.name === 'mineshaft') {
          generateMineshaft(ctx, buildRng, sx, sz);
        } else if (def.name === 'dungeon') {
          generateDungeon(ctx, buildRng, sx, sz);
        } else if (def.name === 'stronghold') {
          generateStronghold(ctx, buildRng, sx, sz);
        } else if (def.name === 'ruined_portal') {
          generateRuinedPortal(ctx, buildRng, sx, sz);
        } else if (def.name === 'shipwreck') {
          generateShipwreck(ctx, buildRng, sx, sz);
        } else if (def.name === 'ocean_ruin') {
          generateOceanRuin(ctx, buildRng, sx, sz);
        } else if (def.name === 'desert_well') {
          generateDesertWell(ctx, buildRng, sx, sz);
        }
      }
    }
  }
}


/* =====================================================================
 * 11. 後處理：瀑布、泉水、冰山、崖壁露礦、浮沙修正
 * ===================================================================== */

function generateWaterfalls(ctx) {
  var margin = 2;
  for (var wz = ctx.oz - margin; wz < ctx.oz + CHUNK + margin; wz++) {
    for (var wx = ctx.ox - margin; wx < ctx.ox + CHUNK + margin; wx++) {
      if (rand2(ctx.seed, wx, wz, SALT.lake + 40) > 0.0011) continue;
      var h = V.heightAt(ctx.seed, wx, wz);
      if (h < SEA + 5) continue;
      /* 找落差最大的鄰居方向 */
      var bestDir = null;
      var bestDrop = 0;
      for (var d = 0; d < 4; d++) {
        var nh = V.heightAt(ctx.seed, wx + DIRS[d].x, wz + DIRS[d].z);
        var drop = h - nh;
        if (drop > bestDrop) { bestDrop = drop; bestDir = DIRS[d]; }
      }
      if (!bestDir || bestDrop < 5) continue;
      var biome = V.biomeAt(ctx.seed, wx, wz);
      var lavaFall = biome === 'badlands' || biome === 'mountains' ?
        rand2(ctx.seed, wx, wz, SALT.lake + 41) < 0.3 : false;
      var fluid = lavaFall ? B.lava : B.water;
      var fx = wx + bestDir.x;
      var fz = wz + bestDir.z;
      var floorY = V.heightAt(ctx.seed, fx, fz);
      setBlock(ctx, wx, h, wz, fluid, 0);
      for (var y = h - 1; y > floorY; y--) {
        setIfReplaceable(ctx, fx, y, fz, fluid, 0);
        if (getBlock(ctx, fx, y, fz) === B.air) {
          setBlock(ctx, fx, y, fz, fluid, 0);
        }
      }
      /* 瀑布底水池 */
      if (!lavaFall) {
        for (var dz = -1; dz <= 1; dz++) {
          for (var dx = -1; dx <= 1; dx++) {
            var px = fx + dx;
            var pz = fz + dz;
            var py = V.heightAt(ctx.seed, px, pz);
            if (py >= SEA && py <= floorY + 1) {
              setBlock(ctx, px, py, pz, B.water, 0);
            }
          }
        }
      } else {
        setBlock(ctx, fx, floorY + 1, fz, B.magma, 0);
      }
    }
  }
}

function generateSprings(ctx) {
  /* 山壁泉水：單格水源 + 下流痕跡 */
  for (var lz = 0; lz < CHUNK; lz++) {
    for (var lx = 0; lx < CHUNK; lx++) {
      var wx = ctx.ox + lx;
      var wz = ctx.oz + lz;
      if (rand2(ctx.seed, wx, wz, SALT.lake + 60) > 0.0016) continue;
      var h = ctx.surfaceY[lz * CHUNK + lx];
      if (h < SEA + 3) continue;
      var y = h - 2;
      var cur = getBlock(ctx, wx, y, wz);
      if (cur !== B.stone && cur !== B.dirt && cur !== B.grass) continue;
      var lava = rand2(ctx.seed, wx, wz, SALT.lake + 61) < 0.18;
      setBlock(ctx, wx, y, wz, lava ? B.lava : B.water, 0);
      if (getBlock(ctx, wx, y - 1, wz) === B.air) {
        setBlock(ctx, wx, y - 1, wz, lava ? B.lava : B.water, 0);
      }
    }
  }
}

function generateIcebergs(ctx) {
  var margin = 5;
  for (var wz = ctx.oz - margin; wz < ctx.oz + CHUNK + margin; wz++) {
    for (var wx = ctx.ox - margin; wx < ctx.ox + CHUNK + margin; wx++) {
      if (rand2(ctx.seed, wx, wz, SALT.icePatch + 80) > 0.0009) continue;
      var biome = V.biomeAt(ctx.seed, wx, wz);
      if (biome !== 'ocean' && biome !== 'deep_ocean') continue;
      if (V.temperatureAt(ctx.seed, wx, SEA, wz) > 0.3) continue;
      var rng = V.mulberry32(hash2(ctx.seed, wx, wz, SALT.icePatch + 81));
      var r = rng.range(2.2, 4.2);
      var height = rng.int(2, 5);
      var ri = Math.ceil(r);
      for (var dy = -2; dy <= height; dy++) {
        var layerR = r * (1 - Math.max(0, dy) / (height + 2) * 0.55);
        for (var dz = -ri; dz <= ri; dz++) {
          for (var dx = -ri; dx <= ri; dx++) {
            var d = Math.sqrt(dx * dx + dz * dz);
            if (d > layerR) continue;
            if (rng() < 0.14) continue;
            var pick = rng();
            var id = pick < 0.55 ? B.packed_ice :
              (pick < 0.82 ? B.blue_ice : B.ice);
            if (dy === height) id = B.snow;
            setBlock(ctx, wx + dx, SEA + dy, wz + dz, id, 0);
          }
        }
      }
    }
  }
}

function exposeCliffOres(ctx) {
  /* 崖壁露出煤/鐵/銅，讓玩家有探索線索 */
  for (var lz = 0; lz < CHUNK; lz++) {
    for (var lx = 0; lx < CHUNK; lx++) {
      var wx = ctx.ox + lx;
      var wz = ctx.oz + lz;
      var surface = ctx.surfaceY[lz * CHUNK + lx];
      for (var y = Math.max(6, surface - 9); y < surface; y++) {
        var cur = getBlock(ctx, wx, y, wz);
        if (cur !== B.stone && cur !== B.deepslate) continue;
        var exposed = false;
        for (var d = 0; d < 4; d++) {
          var nx = wx + DIRS[d].x;
          var nz = wz + DIRS[d].z;
          if (!inChunk(ctx, nx, y, nz)) continue;
          if (getBlock(ctx, nx, y, nz) === B.air) exposed = true;
        }
        if (!exposed) continue;
        var r = randAt(ctx.seed, wx, y, wz, SALT.oreVein + 800);
        if (r < 0.012) setBlock(ctx, wx, y, wz, B.coal_ore, 0);
        else if (r < 0.02) setBlock(ctx, wx, y, wz, B.iron_ore, 0);
        else if (r < 0.026) setBlock(ctx, wx, y, wz, B.copper_block, 0);
        else if (r < 0.029 && y < 18) {
          setBlock(ctx, wx, y, wz, B.gold_ore, 0);
        }
      }
    }
  }
}

function fixFloatingBlocks(ctx) {
  /* 沙/礫石下方是空氣時改為砂岩/石頭，避免洞穴頂懸浮沙 */
  for (var lz = 0; lz < CHUNK; lz++) {
    for (var lx = 0; lx < CHUNK; lx++) {
      var wx = ctx.ox + lx;
      var wz = ctx.oz + lz;
      for (var y = 2; y < WORLD_H - 2; y++) {
        var cur = getBlock(ctx, wx, y, wz);
        if (cur !== B.sand && cur !== B.gravel) continue;
        var below = getBlock(ctx, wx, y - 1, wz);
        if (below === B.air || below === B.water || below === B.lava) {
          setBlock(ctx, wx, y, wz,
            cur === B.sand ? B.sandstone : B.stone, 0);
        }
      }
    }
  }
}

function smoothSnowLayers(ctx) {
  /* 移除懸空雪層，補齊樹冠上的雪（寒冷生態域） */
  for (var lz = 0; lz < CHUNK; lz++) {
    for (var lx = 0; lx < CHUNK; lx++) {
      var wx = ctx.ox + lx;
      var wz = ctx.oz + lz;
      var biome = ctx.biomeKeys[lz * CHUNK + lx];
      for (var y = 2; y < WORLD_H - 1; y++) {
        var cur = getBlock(ctx, wx, y, wz);
        if (cur === B.snow && y > SEA) {
          var below = getBlock(ctx, wx, y - 1, wz);
          if (below === B.air) setBlock(ctx, wx, y, wz, B.air, 0);
        }
        if ((biome === 'snow' || biome === 'taiga') &&
            cur === B.leaves &&
            getBlock(ctx, wx, y + 1, wz) === B.air) {
          if (randAt(ctx.seed, wx, y, wz, SALT.snowPatch + 5) < 0.55) {
            setBlock(ctx, wx, y + 1, wz, B.snow, 0);
          }
        }
      }
    }
  }
}

function recomputeHeightmap(ctx) {
  for (var lz = 0; lz < CHUNK; lz++) {
    for (var lx = 0; lx < CHUNK; lx++) {
      var top = 0;
      for (var y = WORLD_H - 1; y >= 0; y--) {
        var id = ctx.blocks[idx(lx, y, lz)];
        if (id === B.air) continue;
        if (id === B.leaves || id === B.cherry_leaves ||
            id === B.azalea_leaves || id === B.tall_grass ||
            id === B.flower_red || id === B.flower_yellow ||
            id === B.snow) {
          continue;
        }
        top = y;
        break;
      }
      ctx.heightmap[lz * CHUNK + lx] = top;
    }
  }
}

/* =====================================================================
 * 12. Chunk 生成主流程
 * ===================================================================== */

V.generateChunk = function (seed, cx, cz) {
  var ctx = makeContext(seed, cx | 0, cz | 0);
  fillTerrain(ctx);
  generateBlobs(ctx);
  generateOres(ctx);
  generateGeodes(ctx);
  caveNoiseCarve(ctx);
  generateWormCaves(ctx);
  generateRavines(ctx);
  generateLavaPools(ctx);
  generateSurfaceLakes(ctx);
  generateCaveEntrances(ctx);
  decorateCaves(ctx);
  generateTrees(ctx);
  generateFallenLogs(ctx);
  generateBoulders(ctx);
  decorateSurface(ctx);
  generateDunes(ctx);
  generateTerraces(ctx);
  generateBerryBushes(ctx);
  generateStructures(ctx);
  generateExtraStructures(ctx);
  generateBuriedTreasure(ctx);
  generateTrailRuins(ctx);
  generateAncientCityLite(ctx);
  generateWaterfalls(ctx);
  generateSprings(ctx);
  generateIcebergs(ctx);
  exposeCliffOres(ctx);
  fixFloatingBlocks(ctx);
  smoothSnowLayers(ctx);
  recomputeHeightmap(ctx);
  return {
    cx: ctx.cx,
    cz: ctx.cz,
    blocks: ctx.blocks,
    meta: ctx.meta,
    biomes: ctx.biomes,
    heightmap: ctx.heightmap,
    seed: ctx.seed
  };
};

/* 批次生成（回傳 Map，key 為 "cx,cz"） */
V.generateChunks = function (seed, cx0, cz0, cx1, cz1) {
  var out = {};
  for (var cz = cz0; cz <= cz1; cz++) {
    for (var cx = cx0; cx <= cx1; cx++) {
      out[cx + ',' + cz] = V.generateChunk(seed, cx, cz);
    }
  }
  return out;
};

V.chunkKey = function (cx, cz) {
  return cx + ',' + cz;
};

V.worldToChunk = function (wx, wz) {
  return {
    cx: Math.floor(wx / CHUNK),
    cz: Math.floor(wz / CHUNK),
    lx: ((wx % CHUNK) + CHUNK) % CHUNK,
    lz: ((wz % CHUNK) + CHUNK) % CHUNK
  };
};

/* =====================================================================
 * 13. 出生點搜尋
 * ===================================================================== */

function spawnScore(seed, wx, wz) {
  var biome = V.biomeAt(seed, wx, wz);
  var h = V.heightAt(seed, wx, wz);
  if (h < SEA || h > SEA + 8) return -Infinity;
  var score = 0;
  if (biome === 'plains') score += 50;
  else if (biome === 'forest') score += 42;
  else if (biome === 'birch_forest') score += 40;
  else if (biome === 'cherry_grove') score += 38;
  else if (biome === 'savanna') score += 30;
  else if (biome === 'taiga') score += 18;
  else if (biome === 'jungle') score += 12;
  else if (biome === 'beach') score += 10;
  else if (biome === 'snow') score += 4;
  else if (biome === 'desert') score += 2;
  else score -= 20;
  score -= V.slopeAt(seed, wx, wz) * 6;
  score -= Math.abs(h - (SEA + 2)) * 1.5;
  /* 周邊平坦度與水源/樹木鄰近加分 */
  var flat = 0;
  var waterNear = false;
  var treeNear = false;
  for (var dz = -6; dz <= 6; dz += 3) {
    for (var dx = -6; dx <= 6; dx += 3) {
      var nh = V.heightAt(seed, wx + dx, wz + dz);
      if (Math.abs(nh - h) <= 1) flat++;
      if (nh < SEA) waterNear = true;
      var nb = V.biomeAt(seed, wx + dx, wz + dz);
      if (nb === 'forest' || nb === 'birch_forest') treeNear = true;
    }
  }
  score += flat * 0.8;
  if (waterNear) score += 6;
  if (treeNear) score += 5;
  score -= Math.hypot(wx, wz) * 0.004;
  return score;
}
V.spawnScore = spawnScore;

V.findSpawn = function (seed) {
  var s = normSeed(seed);
  var best = null;
  var bestScore = -Infinity;
  /* 螺旋式擴展搜尋：先近後遠，找到夠好的就提早結束 */
  var radii = [0, 16, 32, 48, 72, 104, 144, 200, 280, 400, 560];
  for (var r = 0; r < radii.length; r++) {
    var radius = radii[r];
    var step = radius === 0 ? 1 : Math.max(4, Math.floor(radius / 12));
    for (var wz = -radius; wz <= radius; wz += step) {
      for (var wx = -radius; wx <= radius; wx += step) {
        if (radius > 0 &&
            Math.max(Math.abs(wx), Math.abs(wz)) < radius - step) {
          continue;
        }
        var score = spawnScore(s, wx, wz);
        if (score > bestScore) {
          bestScore = score;
          best = { x: wx, z: wz };
        }
      }
    }
    if (bestScore > 52) break;
  }
  if (!best) best = { x: 0, z: 0 };
  /* 在最佳點附近逐格微調 */
  var refined = best;
  var refinedScore = bestScore;
  for (var dz = -8; dz <= 8; dz++) {
    for (var dx = -8; dx <= 8; dx++) {
      var score2 = spawnScore(s, best.x + dx, best.z + dz);
      if (score2 > refinedScore) {
        refinedScore = score2;
        refined = { x: best.x + dx, z: best.z + dz };
      }
    }
  }
  var y = V.heightAt(s, refined.x, refined.z);
  return {
    x: refined.x + 0.5,
    y: y + 1,
    z: refined.z + 0.5,
    blockX: refined.x,
    blockY: y,
    blockZ: refined.z,
    biome: V.biomeAt(s, refined.x, refined.z),
    score: Math.round(refinedScore * 10) / 10
  };
};


/* =====================================================================
 * 14. 統計、除錯與預覽工具
 * ===================================================================== */

V.chunkStats = function (chunk) {
  var counts = {};
  var total = 0;
  var solid = 0;
  var air = 0;
  var water = 0;
  var lava = 0;
  for (var i = 0; i < chunk.blocks.length; i++) {
    var id = chunk.blocks[i];
    counts[id] = (counts[id] || 0) + 1;
    total++;
    if (id === B.air) air++;
    else if (id === B.water) water++;
    else if (id === B.lava) lava++;
    if (isSolidGen(id)) solid++;
  }
  var biomeCounts = {};
  for (var b = 0; b < chunk.biomes.length; b++) {
    var key = BIOME_LIST[chunk.biomes[b]] || 'plains';
    biomeCounts[key] = (biomeCounts[key] || 0) + 1;
  }
  var minH = WORLD_H;
  var maxH = 0;
  var sumH = 0;
  for (var h = 0; h < chunk.heightmap.length; h++) {
    var hv = chunk.heightmap[h];
    if (hv < minH) minH = hv;
    if (hv > maxH) maxH = hv;
    sumH += hv;
  }
  var oreCounts = {};
  for (var o = 0; o < ORE_TYPES.length; o++) {
    oreCounts[ORE_TYPES[o].name] = counts[ORE_TYPES[o].block] || 0;
  }
  return {
    cx: chunk.cx,
    cz: chunk.cz,
    total: total,
    counts: counts,
    solid: solid,
    air: air,
    water: water,
    lava: lava,
    biomeCounts: biomeCounts,
    oreCounts: oreCounts,
    minHeight: minH,
    maxHeight: maxH,
    avgHeight: Math.round((sumH / chunk.heightmap.length) * 10) / 10,
    distinctBlocks: Object.keys(counts).length
  };
};

V.blockCount = function (chunk, blockId) {
  var n = 0;
  for (var i = 0; i < chunk.blocks.length; i++) {
    if (chunk.blocks[i] === blockId) n++;
  }
  return n;
};

V.chunkChecksum = function (chunk) {
  var h = 0x811c9dc5;
  for (var i = 0; i < chunk.blocks.length; i++) {
    h ^= chunk.blocks[i] + (chunk.meta[i] << 4);
    h = Math.imul(h, 0x01000193);
  }
  for (var b = 0; b < chunk.biomes.length; b++) {
    h ^= chunk.biomes[b] * 31 + chunk.heightmap[b];
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16);
};

V.chunksIdentical = function (a, b) {
  if (a.blocks.length !== b.blocks.length) return false;
  for (var i = 0; i < a.blocks.length; i++) {
    if (a.blocks[i] !== b.blocks[i]) return false;
    if (a.meta[i] !== b.meta[i]) return false;
  }
  for (var j = 0; j < a.biomes.length; j++) {
    if (a.biomes[j] !== b.biomes[j]) return false;
    if (a.heightmap[j] !== b.heightmap[j]) return false;
  }
  return true;
};

/* 單欄位地層剖面（除錯/教學用） */
V.columnProfile = function (seed, wx, wz) {
  var cx = Math.floor(wx / CHUNK);
  var cz = Math.floor(wz / CHUNK);
  var chunk = V.generateChunk(seed, cx, cz);
  var lx = ((wx % CHUNK) + CHUNK) % CHUNK;
  var lz = ((wz % CHUNK) + CHUNK) % CHUNK;
  var layers = [];
  var current = null;
  for (var y = WORLD_H - 1; y >= 0; y--) {
    var id = chunk.blocks[idx(lx, y, lz)];
    if (current && current.block === id) {
      current.from = y;
      current.count++;
    } else {
      if (current) layers.push(current);
      current = { block: id, from: y, to: y, count: 1 };
    }
  }
  if (current) layers.push(current);
  return {
    x: wx, z: wz,
    biome: V.biomeAt(seed, wx, wz),
    height: V.heightAt(seed, wx, wz),
    layers: layers
  };
};

/* 區域生態域直方圖（取樣） */
V.biomeHistogram = function (seed, cx, cz, radiusChunks, step) {
  var counts = {};
  var total = 0;
  var st = step || 4;
  var span = radiusChunks * CHUNK;
  for (var wz = cz - span; wz <= cz + span; wz += st) {
    for (var wx = cx - span; wx <= cx + span; wx += st) {
      var key = V.biomeAt(seed, wx, wz);
      counts[key] = (counts[key] || 0) + 1;
      total++;
    }
  }
  var out = [];
  for (var k in counts) {
    if (Object.prototype.hasOwnProperty.call(counts, k)) {
      out.push({
        biome: k,
        zh: V.biomeNameZh(k),
        count: counts[k],
        percent: Math.round((counts[k] / total) * 1000) / 10
      });
    }
  }
  out.sort(function (a, b) { return b.count - a.count; });
  return out;
};

/* 高度剖面線 */
V.heightProfile = function (seed, x0, z0, x1, z1, samples) {
  var n = samples || 64;
  var out = [];
  for (var i = 0; i < n; i++) {
    var t = n === 1 ? 0 : i / (n - 1);
    var wx = Math.round(lerp(x0, x1, t));
    var wz = Math.round(lerp(z0, z1, t));
    out.push({
      x: wx, z: wz,
      height: V.heightAt(seed, wx, wz),
      biome: V.biomeAt(seed, wx, wz)
    });
  }
  return out;
};

/* ASCII 地圖預覽（終端機/除錯）：每格代表 step 個方塊 */
var BIOME_GLYPH = {
  plains: '.', desert: ':', snow: '*', forest: 'T',
  birch_forest: 't', taiga: '^', jungle: '#', savanna: ',',
  swamp: '%', mountains: 'M', ocean: '~', deep_ocean: '=',
  beach: '-', river: 'r', mushroom: 'o', badlands: 'B',
  cherry_grove: 'c', mangrove_swamp: 'm'
};
V.BIOME_GLYPH = BIOME_GLYPH;

V.asciiMap = function (seed, cx, cz, width, height, step) {
  var w = width || 64;
  var h = height || 32;
  var st = step || 8;
  var lines = [];
  for (var row = 0; row < h; row++) {
    var line = '';
    for (var col = 0; col < w; col++) {
      var wx = cx + (col - Math.floor(w / 2)) * st;
      var wz = cz + (row - Math.floor(h / 2)) * st;
      var biome = V.biomeAt(seed, wx, wz);
      var glyph = BIOME_GLYPH[biome] || '?';
      var heightAt = V.heightAt(seed, wx, wz);
      if (heightAt > SEA + 14) glyph = 'M';
      else if (heightAt < SEA - 9) glyph = '=';
      line += glyph;
    }
    lines.push(line);
  }
  return lines.join('\n');
};

V.asciiHeightMap = function (seed, cx, cz, width, height, step) {
  var chars = ' .:-=+*#%@';
  var w = width || 64;
  var h = height || 32;
  var st = step || 8;
  var lines = [];
  for (var row = 0; row < h; row++) {
    var line = '';
    for (var col = 0; col < w; col++) {
      var wx = cx + (col - Math.floor(w / 2)) * st;
      var wz = cz + (row - Math.floor(h / 2)) * st;
      var hv = V.heightAt(seed, wx, wz);
      var t = clamp(hv / (WORLD_H - 8), 0, 1);
      line += chars[Math.floor(t * (chars.length - 1))];
    }
    lines.push(line);
  }
  return lines.join('\n');
};

/* 礦石期望產量估計（每 chunk 平均，示意） */
V.expectedOrePerChunk = function () {
  var out = [];
  for (var i = 0; i < ORE_TYPES.length; i++) {
    var def = ORE_TYPES[i];
    var avgSize = (def.sizeMin + def.sizeMax) / 2;
    out.push({
      name: def.name,
      zh: def.zh,
      block: def.block,
      attempts: def.attempts,
      avgVeinSize: avgSize,
      expectedPerChunk: Math.round(def.attempts * avgSize * 0.62 * 10) / 10,
      yRange: [def.yMin, def.yMax],
      peakY: def.peakY,
      distribution: def.distribution
    });
  }
  return out;
};

/* 世界摘要：出生點 + 周邊生態域 + 最近結構 */
V.worldSummary = function (seed) {
  var s = normSeed(seed);
  var spawn = V.findSpawn(s);
  var structures = [];
  for (var i = 0; i < STRUCTURE_TYPES.length; i++) {
    var found = V.findNearestStructure(s, STRUCTURE_TYPES[i].name,
      spawn.blockX, spawn.blockZ, 4);
    if (found) {
      structures.push({
        type: found.type, zh: found.zh,
        x: found.x, z: found.z, distance: found.distance
      });
    }
  }
  structures.sort(function (a, b) { return a.distance - b.distance; });
  return {
    seed: s,
    spawn: spawn,
    biomesNearSpawn: V.biomeHistogram(s, spawn.blockX, spawn.blockZ, 8, 8),
    nearestStructures: structures
  };
};

/* 生成器自我檢查（供整合測試呼叫，不寫入檔案） */
V.genSelfCheck = function (seed) {
  var s = seed === undefined ? 42 : seed;
  var a = V.generateChunk(s, 0, 0);
  var b = V.generateChunk(s, 0, 0);
  var c = V.generateChunk(typeof s === 'number' ? s + 1 : String(s) + 'x',
    0, 0);
  var stats = V.chunkStats(a);
  var heightsOk = true;
  for (var i = 0; i < 64; i++) {
    var h = V.heightAt(s, i * 37 - 1000, i * 53 - 1000);
    if (h < 3 || h > WORLD_H - 7) heightsOk = false;
    var biome = V.biomeAt(s, i * 37 - 1000, i * 53 - 1000);
    if (BIOME_INDEX[biome] === undefined) heightsOk = false;
  }
  return {
    deterministic: V.chunksIdentical(a, b),
    seedSensitive: !V.chunksIdentical(a, c),
    heightsOk: heightsOk,
    hasBedrock: (stats.counts[B.bedrock] || 0) > 0,
    hasStone: (stats.counts[B.stone] || 0) > 0,
    hasSurface: (stats.counts[B.grass] || 0) +
      (stats.counts[B.water] || 0) + (stats.counts[B.sand] || 0) > 0,
    checksum: V.chunkChecksum(a),
    stats: stats
  };
};

/* =====================================================================
 * 15. 輔助查詢 API（供渲染/UI/生物系統使用）
 * ===================================================================== */

V.surfaceBlockAt = function (seed, wx, wz) {
  var biome = V.biomeAt(seed, wx, wz);
  var h = V.heightAt(seed, wx, wz);
  var ctx = makeContext(seed, Math.floor(wx / CHUNK),
    Math.floor(wz / CHUNK));
  return surfaceBlockFor(ctx, wx, wz, biome, h);
};

V.isUnderwaterAt = function (seed, wx, wz) {
  return V.heightAt(seed, wx, wz) < SEA;
};

V.waterDepthAt = function (seed, wx, wz) {
  return Math.max(0, SEA - V.heightAt(seed, wx, wz));
};

V.grassColorAt = function (seed, wx, wz) {
  var biome = V.biomeAt(seed, wx, wz);
  return V.BIOMES[biome].grassColor;
};

V.waterColorAt = function (seed, wx, wz) {
  var biome = V.biomeAt(seed, wx, wz);
  return V.BIOMES[biome].waterColor;
};

V.mobSpawnHintsAt = function (seed, wx, wz) {
  var biome = V.biomeAt(seed, wx, wz);
  return V.BIOMES[biome].mobSpawns.slice();
};

V.featuresAt = function (seed, wx, wz) {
  var biome = V.biomeAt(seed, wx, wz);
  return V.BIOMES[biome].features.slice();
};

/* 找附近指定生態域（螺旋搜尋，步長遞增） */
V.findBiome = function (seed, targetBiome, wx, wz, maxRadius) {
  var s = normSeed(seed);
  var limit = maxRadius || 2400;
  var step = 16;
  for (var radius = 0; radius <= limit; radius += step) {
    for (var dz = -radius; dz <= radius; dz += step) {
      for (var dx = -radius; dx <= radius; dx += step) {
        if (radius > 0 &&
            Math.max(Math.abs(dx), Math.abs(dz)) < radius - step + 1) {
          continue;
        }
        if (V.biomeAt(s, wx + dx, wz + dz) === targetBiome) {
          return {
            x: wx + dx, z: wz + dz,
            distance: Math.round(Math.hypot(dx, dz)),
            biome: targetBiome,
            zh: V.biomeNameZh(targetBiome)
          };
        }
      }
    }
    if (radius > 512) step = 32;
  }
  return null;
};

/* 氣候分類文字（UI 顯示用） */
V.climateLabel = function (seed, wx, wz) {
  var c = V.climateAt(seed, wx, wz);
  var tempLabel = c.temperature < 0.25 ? '寒冷' :
    (c.temperature < 0.45 ? '涼爽' :
      (c.temperature < 0.65 ? '溫暖' :
        (c.temperature < 0.82 ? '炎熱' : '酷熱')));
  var moistLabel = c.moisture < 0.25 ? '乾燥' :
    (c.moisture < 0.45 ? '偏乾' :
      (c.moisture < 0.65 ? '適中' :
        (c.moisture < 0.82 ? '潮濕' : '多雨')));
  return tempLabel + '・' + moistLabel;
};

V.describeLocation = function (seed, wx, wz) {
  var biome = V.biomeAt(seed, wx, wz);
  var h = V.heightAt(seed, wx, wz);
  var def = V.BIOMES[biome];
  return {
    x: wx, z: wz,
    biome: biome,
    biomeZh: def.zh,
    height: h,
    aboveSea: h - SEA,
    climate: V.climateLabel(seed, wx, wz),
    temperature: Math.round(V.temperatureAt(seed, wx, h, wz) * 100) / 100,
    moisture: Math.round(V.moistureAt(seed, wx, wz) * 100) / 100,
    slope: V.slopeAt(seed, wx, wz),
    features: def.features.slice(),
    mobSpawns: def.mobSpawns.slice()
  };
};

/* 清除快取（切換世界/種子時呼叫） */
V.clearGenCache = function () {
  heightCache = {};
  heightCacheSize = 0;
  biomeCache = {};
  biomeCacheSize = 0;
  fieldsCache = {};
  fieldsCacheSize = 0;
};

V.genCacheStats = function () {
  return { heights: heightCacheSize, biomes: biomeCacheSize };
};

/* 生成器版本與能力清單 */
V.GEN_VERSION = '1.0.0';
V.GEN_CAPABILITIES = [
  'value/perlin/simplex/worley noise', 'fBm/ridged/billow/domain-warp',
  '18 biomes', 'continent/erosion/peaks heightmap', 'river carving',
  'cheese/spaghetti/noodle caves', 'worm tunnels', 'ravines',
  'ore veins with depth distributions', 'geodes', 'lava pools',
  '7 tree types', 'villages', 'desert/jungle temples', 'igloo',
  'witch hut', 'mineshaft', 'dungeon', 'stronghold-lite',
  'ruined portal', 'shipwreck', 'ocean ruins', 'spawn finder'
];

/* =====================================================================
 * 16. 額外地景與結構（哨塔、海底神殿-lite、林地府邸-lite、沙丘）
 * ===================================================================== */

function generateDunes(ctx) {
  /* 沙漠沙丘：正弦脊線疊加在地表，迎風面緩、背風面陡 */
  for (var lz = 0; lz < CHUNK; lz++) {
    for (var lx = 0; lx < CHUNK; lx++) {
      var wx = ctx.ox + lx;
      var wz = ctx.oz + lz;
      var ci = lz * CHUNK + lx;
      if (ctx.biomeKeys[ci] !== 'desert') continue;
      var groundY = ctx.surfaceY[ci];
      if (groundY < SEA + 1) continue;
      var wave = Math.sin((wx * 0.55 + wz * 0.22) * 0.32 +
        V.valueNoise2D(ctx.seed, wx / 40, wz / 40, SALT.surface + 80) * 3);
      var duneH = Math.max(0, Math.floor((wave - 0.35) * 3.2));
      for (var i = 1; i <= duneH; i++) {
        setIfReplaceable(ctx, wx, groundY + i, wz, B.sand, 0);
      }
    }
  }
}

function generateTerraces(ctx) {
  /* 梯田化山坡：陡坡處把地表修成階梯並鋪草/石 */
  for (var lz = 0; lz < CHUNK; lz++) {
    for (var lx = 0; lx < CHUNK; lx++) {
      var wx = ctx.ox + lx;
      var wz = ctx.oz + lz;
      var ci = lz * CHUNK + lx;
      var biome = ctx.biomeKeys[ci];
      if (biome !== 'mountains' && biome !== 'cherry_grove') continue;
      var groundY = ctx.surfaceY[ci];
      if (groundY < SEA + 6) continue;
      if (V.slopeAt(ctx.seed, wx, wz) < 2) continue;
      var terraced = Math.floor(groundY / 2) * 2;
      if (terraced >= groundY) continue;
      for (var y = terraced + 1; y <= groundY; y++) {
        var cur = getBlock(ctx, wx, y, wz);
        if (cur === B.grass || cur === B.stone || cur === B.dirt) {
          setBlock(ctx, wx, y, wz, B.air, 0);
        }
      }
      var surf = getBlock(ctx, wx, terraced, wz);
      if (surf === B.stone && groundY < snowLineAt(ctx.seed, wx, wz)) {
        setBlock(ctx, wx, terraced, wz, B.grass, 0);
      }
    }
  }
}

function generateBerryBushes(ctx) {
  /* 甜莓叢（針葉林）與向日葵（平原花海）以植物 meta 區分 */
  for (var lz = 0; lz < CHUNK; lz++) {
    for (var lx = 0; lx < CHUNK; lx++) {
      var wx = ctx.ox + lx;
      var wz = ctx.oz + lz;
      var ci = lz * CHUNK + lx;
      var biome = ctx.biomeKeys[ci];
      var groundY = ctx.surfaceY[ci];
      if (groundY < SEA) continue;
      if (getBlock(ctx, wx, groundY + 1, wz) !== B.air) continue;
      if (biome === 'taiga' &&
          rand2(ctx.seed, wx, wz, SALT.flower + 80) < 0.014) {
        setBlock(ctx, wx, groundY + 1, wz, B.tall_grass, 12);
      } else if (biome === 'plains') {
        var field = V.valueNoise2D(ctx.seed, wx / 52, wz / 52,
          SALT.flower + 81);
        if (field > 0.42 &&
            rand2(ctx.seed, wx, wz, SALT.flower + 82) < 0.05) {
          setBlock(ctx, wx, groundY + 1, wz, B.flower_yellow, 5);
          setBlock(ctx, wx, groundY + 2, wz, B.flower_yellow,
            META.upper);
        }
      } else if (biome === 'forest') {
        var roseField = V.valueNoise2D(ctx.seed, wx / 44, wz / 44,
          SALT.flower + 83);
        if (roseField > 0.45 &&
            rand2(ctx.seed, wx, wz, SALT.flower + 84) < 0.04) {
          setBlock(ctx, wx, groundY + 1, wz, B.flower_red, 5);
          setBlock(ctx, wx, groundY + 2, wz, B.flower_red, META.upper);
        }
      }
    }
  }
}

function generatePillagerOutpost(ctx, rng, cx, cz) {
  var biome = V.biomeAt(ctx.seed, cx, cz);
  var allowed = { plains: 1, desert: 1, savanna: 1, taiga: 1, snow: 1 };
  if (!allowed[biome]) return;
  var groundY = V.heightAt(ctx.seed, cx, cz);
  if (groundY < SEA) return;
  flattenPad(ctx, cx, cz, 5, 5, groundY, B.cobblestone);
  var y0 = groundY + 1;
  /* 高塔：原木角柱 + 木板牆 + 瞭望層 + 尖頂 */
  var half = 2;
  var towerH = 9;
  wallsBox(ctx, cx - half, y0, cz - half, cx + half, y0 + towerH - 1,
    cz + half, B.planks, 0);
  var corners = [[-half, -half], [half, -half], [-half, half],
    [half, half]];
  for (var c = 0; c < corners.length; c++) {
    column(ctx, cx + corners[c][0], y0, y0 + towerH,
      cz + corners[c][1], B.log, 0);
  }
  placeDoor(ctx, cx, y0, cz + half, META.south);
  for (var wy = y0 + 2; wy < y0 + towerH; wy += 3) {
    placeWindow(ctx, cx - half, wy, cz);
    placeWindow(ctx, cx + half, wy, cz);
    placeWindow(ctx, cx, wy, cz - half);
  }
  /* 瞭望平台與欄杆 */
  fillBox(ctx, cx - 3, y0 + towerH, cz - 3, cx + 3, y0 + towerH,
    cz + 3, B.planks, 0);
  for (var x = cx - 3; x <= cx + 3; x++) {
    setBlock(ctx, x, y0 + towerH + 1, cz - 3, B.fence, 0);
    setBlock(ctx, x, y0 + towerH + 1, cz + 3, B.fence, 0);
  }
  for (var z = cz - 3; z <= cz + 3; z++) {
    setBlock(ctx, cx - 3, y0 + towerH + 1, z, B.fence, 0);
    setBlock(ctx, cx + 3, y0 + towerH + 1, z, B.fence, 0);
  }
  pyramidRoof(ctx, cx, y0 + towerH + 2, cz, 2, B.planks, B.log);
  /* 內部梯子、箱子、弩手床位 */
  for (var ly = y0; ly < y0 + towerH; ly++) {
    setBlock(ctx, cx - 1, ly, cz - 1, B.ladder, META.east);
  }
  setBlock(ctx, cx + 1, y0, cz - 1, B.chest, META.west);
  setBlock(ctx, cx + 1, y0 + towerH - 2, cz + 1, B.bed, META.west);
  setBlock(ctx, cx, y0 + towerH + 1, cz, B.lantern, 0);
  /* 營地：帳篷（羊毛）、營火、靶子（乾草捆）、南瓜燈替代 */
  var tentX = cx + 6;
  var tentZ = cz + 3;
  var tentY = V.heightAt(ctx.seed, tentX, tentZ);
  for (var tx = -2; tx <= 2; tx++) {
    var th = 2 - Math.abs(tx);
    for (var ty = 0; ty <= th; ty++) {
      setBlock(ctx, tentX + tx, tentY + 1 + ty, tentZ - 2, B.wool, 0);
      setBlock(ctx, tentX + tx, tentY + 1 + ty, tentZ + 2, B.wool, 0);
    }
    setBlock(ctx, tentX + tx, tentY + 1 + th, tentZ - 1, B.wool, 0);
    setBlock(ctx, tentX + tx, tentY + 1 + th, tentZ, B.wool, 0);
    setBlock(ctx, tentX + tx, tentY + 1 + th, tentZ + 1, B.wool, 0);
  }
  setBlock(ctx, cx - 5, groundY + 1, cz + 4, B.campfire, META.lit);
  setBlock(ctx, cx - 5, groundY + 1, cz - 4, B.hay_bale, 0);
  setBlock(ctx, cx - 5, groundY + 2, cz - 4, B.hay_bale, 0);
  setBlock(ctx, cx + 5, groundY + 1, cz - 5, B.barrel, 0);
  setBlock(ctx, cx + 5, groundY + 2, cz - 5, B.pumpkin, META.west);
}

function generateOceanMonument(ctx, rng, cx, cz) {
  var biome = V.biomeAt(ctx.seed, cx, cz);
  if (biome !== 'deep_ocean' && biome !== 'ocean') return;
  var floorY = V.heightAt(ctx.seed, cx, cz);
  if (floorY > SEA - 8) return;
  var baseY = floorY + 1;
  var halfX = 9;
  var halfZ = 7;
  var height = Math.min(9, SEA - baseY - 1);
  if (height < 5) return;
  /* 海磷石主體 + 柱廊 */
  hollowBox(ctx, cx - halfX, baseY, cz - halfZ,
    cx + halfX, baseY + height, cz + halfZ, B.prismarine, 0);
  fillBox(ctx, cx - halfX + 1, baseY + 1, cz - halfZ + 1,
    cx + halfX - 1, baseY + height - 1, cz + halfZ - 1, B.water, 0);
  for (var px = -halfX; px <= halfX; px += 3) {
    column(ctx, cx + px, baseY, baseY + height + 1, cz - halfZ - 1,
      B.prismarine, 0);
    column(ctx, cx + px, baseY, baseY + height + 1, cz + halfZ + 1,
      B.prismarine, 0);
    setBlock(ctx, cx + px, baseY + height + 2, cz - halfZ - 1,
      B.sea_lantern, 0);
    setBlock(ctx, cx + px, baseY + height + 2, cz + halfZ + 1,
      B.sea_lantern, 0);
  }
  /* 中央金庫室：金塊核心 */
  hollowBox(ctx, cx - 2, baseY + 1, cz - 2, cx + 2, baseY + 4,
    cz + 2, B.prismarine, 0);
  fillBox(ctx, cx - 1, baseY + 2, cz - 1, cx + 1, baseY + 3, cz + 1,
    B.gold_block, 0);
  setBlock(ctx, cx, baseY + 5, cz, B.sea_lantern, 0);
  /* 翼樓與入口 */
  fillBox(ctx, cx - 1, baseY + 1, cz + halfZ, cx + 1, baseY + 3,
    cz + halfZ, B.water, 0);
  setBlock(ctx, cx - halfX + 2, baseY + 1, cz - halfZ + 2,
    B.chest, META.east);
  setBlock(ctx, cx + halfX - 2, baseY + 1, cz + halfZ - 2,
    B.chest, META.west);
  for (var i = 0; i < 8; i++) {
    var sx = cx + rng.int(-halfX, halfX);
    var sz = cz + rng.int(-halfZ, halfZ);
    setBlock(ctx, sx, baseY + height + 1, sz, B.sea_lantern, 0);
  }
}

function generateMansionLite(ctx, rng, cx, cz) {
  var biome = V.biomeAt(ctx.seed, cx, cz);
  if (biome !== 'forest' && biome !== 'birch_forest' &&
      biome !== 'taiga') {
    return;
  }
  var groundY = V.heightAt(ctx.seed, cx, cz);
  if (groundY < SEA) return;
  var halfX = 8;
  var halfZ = 6;
  flattenPad(ctx, cx, cz, halfX + 1, halfZ + 1, groundY, B.cobblestone);
  var y0 = groundY + 1;
  /* 兩層樓：石磚基座 + 木板牆 + 大斜屋頂 */
  wallsBox(ctx, cx - halfX, y0, cz - halfZ, cx + halfX, y0 + 1,
    cz + halfZ, B.stone_brick, 0);
  wallsBox(ctx, cx - halfX, y0 + 2, cz - halfZ, cx + halfX, y0 + 6,
    cz + halfZ, B.planks, 0);
  var corners = [[-halfX, -halfZ], [halfX, -halfZ],
    [-halfX, halfZ], [halfX, halfZ]];
  for (var c = 0; c < corners.length; c++) {
    column(ctx, cx + corners[c][0], y0, y0 + 6, cz + corners[c][1],
      B.log, 0);
  }
  fillBox(ctx, cx - halfX, y0 + 3, cz - halfZ, cx + halfX, y0 + 3,
    cz + halfZ, B.planks, 0);
  fillBox(ctx, cx - halfX + 1, y0 + 4, cz - halfZ + 1,
    cx + halfX - 1, y0 + 6, cz + halfZ - 1, B.air, 0);
  fillBox(ctx, cx - halfX + 1, y0, cz - halfZ + 1,
    cx + halfX - 1, y0 + 2, cz + halfZ - 1, B.air, 0);
  gableRoof(ctx, cx, y0 + 7, cz, halfX, halfZ, B.planks, true);
  /* 門廊與窗列 */
  placeDoor(ctx, cx, y0, cz + halfZ, META.south);
  placeDoor(ctx, cx + 1, y0, cz + halfZ, META.south);
  for (var wx = -6; wx <= 6; wx += 3) {
    if (wx === 0) continue;
    placeWindow(ctx, cx + wx, y0 + 1, cz + halfZ);
    placeWindow(ctx, cx + wx, y0 + 5, cz + halfZ);
    placeWindow(ctx, cx + wx, y0 + 5, cz - halfZ);
  }
  /* 一樓：大廳餐桌、壁爐、書房 */
  for (var tx = -3; tx <= 3; tx++) {
    setBlock(ctx, cx + tx, y0, cz, B.planks, 0);
    setBlock(ctx, cx + tx, y0 + 1, cz, B.slab, 0);
  }
  setBlock(ctx, cx - halfX + 1, y0, cz, B.furnace, META.east);
  setBlock(ctx, cx - halfX + 1, y0 + 1, cz, B.campfire, META.lit);
  setBlock(ctx, cx + halfX - 1, y0, cz - halfZ + 1, B.bookshelf, 0);
  setBlock(ctx, cx + halfX - 1, y0 + 1, cz - halfZ + 1, B.bookshelf, 0);
  setBlock(ctx, cx + halfX - 2, y0, cz - halfZ + 1, B.chest, META.south);
  /* 二樓：臥室群 */
  setBlock(ctx, cx - 5, y0 + 4, cz - 3, B.bed, META.east);
  setBlock(ctx, cx - 4, y0 + 4, cz - 3, B.bed, META.upper);
  setBlock(ctx, cx + 5, y0 + 4, cz - 3, B.bed, META.west);
  setBlock(ctx, cx + 4, y0 + 4, cz - 3, B.bed, META.upper);
  setBlock(ctx, cx, y0 + 4, cz + 3, B.chest, META.north);
  setBlock(ctx, cx, y0 + 6, cz, B.lantern, 0);
  /* 樓梯（階梯方塊） */
  for (var s = 0; s < 4; s++) {
    setBlock(ctx, cx + halfX - 2, y0 + s, cz + 3 - s, B.stairs,
      META.north);
  }
}

function generateExtraStructures(ctx) {
  var extras = [
    { name: 'outpost', region: 11, chance: 0.15, salt: SALT.structure + 71,
      build: generatePillagerOutpost },
    { name: 'monument', region: 14, chance: 0.2, salt: SALT.structure + 72,
      build: generateOceanMonument },
    { name: 'mansion', region: 16, chance: 0.18, salt: SALT.structure + 73,
      build: generateMansionLite }
  ];
  for (var t = 0; t < extras.length; t++) {
    var def = extras[t];
    var span = def.region * CHUNK;
    var crx = Math.floor(ctx.ox / span);
    var crz = Math.floor(ctx.oz / span);
    for (var drx = -1; drx <= 1; drx++) {
      for (var drz = -1; drz <= 1; drz++) {
        var rx = crx + drx;
        var rz = crz + drz;
        var rng = V.rngForRegion(ctx.seed, rx, rz, def.salt);
        if (rng() > def.chance) continue;
        var sx = rx * span + rng.int(14, span - 15);
        var sz = rz * span + rng.int(14, span - 15);
        if (sx < ctx.ox - 30 || sx > ctx.ox + CHUNK + 30) continue;
        if (sz < ctx.oz - 30 || sz > ctx.oz + CHUNK + 30) continue;
        var buildRng = V.rngForRegion(ctx.seed, rx, rz, def.salt + 900);
        def.build(ctx, buildRng, sx, sz);
      }
    }
  }
}

/* =====================================================================
 * 17. 種子工具與世界命名
 * ===================================================================== */

var WORLD_NAME_A = ['翠嶺', '霧海', '星野', '金穗', '霜原', '櫻谷',
  '熔心', '潮汐', '雲端', '深林', '琥珀', '月灣', '風鳴', '石林',
  '雪松', '珊瑚'];
var WORLD_NAME_B = ['大陸', '群島', '高原', '盆地', '半島', '之境',
  '邊疆', '樂園', '秘境', '王國', '荒原', '花園'];

V.worldName = function (seed) {
  var rng = V.mulberry32(V.hashSeed(seed));
  return rng.pick(WORLD_NAME_A) + rng.pick(WORLD_NAME_B);
};

V.parseSeedInput = function (input) {
  if (input === undefined || input === null || input === '') {
    return { seed: V.hashSeed('kavalan'), label: 'kavalan', numeric: false };
  }
  var text = String(input).trim();
  if (/^-?\d+$/.test(text)) {
    return { seed: V.hashSeed(Number(text)), label: text, numeric: true };
  }
  return { seed: V.hashSeed(text), label: text, numeric: false };
};

V.randomSeedLabel = function (entropy) {
  /* entropy 由呼叫端提供（生成器本身保持決定性，不讀時鐘） */
  var base = entropy === undefined ? 'kavalan' : String(entropy);
  var rng = V.mulberry32(V.hashSeed(base));
  var syllables = ['ka', 'va', 'lan', 'mi', 'ra', 'so', 'tu', 'ne',
    'ha', 'ri', 'yo', 'ze', 'an', 'or', 'il', 'um'];
  var parts = rng.int(2, 4);
  var label = '';
  for (var i = 0; i < parts; i++) label += rng.pick(syllables);
  return label;
};

/* =====================================================================
 * 18. 進階查詢：結構清單、礦脈深度圖、洞穴密度、地圖像素
 * ===================================================================== */

V.structuresInRadius = function (seed, wx, wz, radius) {
  var out = [];
  for (var i = 0; i < STRUCTURE_TYPES.length; i++) {
    var def = STRUCTURE_TYPES[i];
    var span = def.region * CHUNK;
    var r0x = Math.floor((wx - radius) / span);
    var r1x = Math.floor((wx + radius) / span);
    var r0z = Math.floor((wz - radius) / span);
    var r1z = Math.floor((wz + radius) / span);
    for (var rz = r0z; rz <= r1z; rz++) {
      for (var rx = r0x; rx <= r1x; rx++) {
        var s = V.structureInRegion(seed, def.name, rx, rz);
        if (!s) continue;
        var d = Math.hypot(s.x - wx, s.z - wz);
        if (d <= radius) {
          out.push({
            type: s.type, zh: s.zh, x: s.x, z: s.z,
            distance: Math.round(d),
            biome: V.biomeAt(seed, s.x, s.z)
          });
        }
      }
    }
  }
  out.sort(function (a, b) { return a.distance - b.distance; });
  return out;
};

V.oreDepthChart = function () {
  var chart = [];
  for (var y = 0; y < WORLD_H; y += 2) {
    var row = { y: y, ores: {} };
    for (var i = 0; i < ORE_TYPES.length; i++) {
      row.ores[ORE_TYPES[i].name] =
        Math.round(oreYWeight(ORE_TYPES[i], y) * 100) / 100;
    }
    chart.push(row);
  }
  return chart;
};

V.bestMiningLevel = function (oreName) {
  for (var i = 0; i < ORE_TYPES.length; i++) {
    if (ORE_TYPES[i].name === oreName) {
      return {
        ore: oreName,
        zh: ORE_TYPES[i].zh,
        bestY: ORE_TYPES[i].peakY,
        range: [ORE_TYPES[i].yMin, ORE_TYPES[i].yMax],
        tip: '建議在 y=' + ORE_TYPES[i].peakY + ' 附近開採' +
          ORE_TYPES[i].zh + '（示意分佈）'
      };
    }
  }
  return null;
};

V.caveDensityEstimate = function (seed, cx, cz) {
  var chunk = V.generateChunk(seed, cx, cz);
  var caveAir = 0;
  var underground = 0;
  for (var lz = 0; lz < CHUNK; lz++) {
    for (var lx = 0; lx < CHUNK; lx++) {
      var surface = chunk.heightmap[lz * CHUNK + lx];
      for (var y = 3; y < Math.min(surface, WORLD_H); y++) {
        underground++;
        if (chunk.blocks[idx(lx, y, lz)] === B.air) caveAir++;
      }
    }
  }
  return {
    cx: cx, cz: cz,
    caveAir: caveAir,
    underground: underground,
    ratio: underground ? Math.round((caveAir / underground) * 1000) / 1000 : 0
  };
};

var BIOME_MAP_COLOR = {
  plains: '#8ec95a', desert: '#e3d79b', snow: '#f2f7f7',
  forest: '#3f7a33', birch_forest: '#6fae4e', taiga: '#2e5d46',
  jungle: '#1e7a2e', savanna: '#b5b84f', swamp: '#4c6a4a',
  mountains: '#8a8a8a', ocean: '#2a5fd8', deep_ocean: '#163a8a',
  beach: '#ead9a0', river: '#4a86e8', mushroom: '#9a7ab0',
  badlands: '#c47a4a', cherry_grove: '#f2b8d0',
  mangrove_swamp: '#3a6a55'
};
V.BIOME_MAP_COLOR = BIOME_MAP_COLOR;

/* 地圖像素資料（RGBA），供 UI 繪製小地圖/世界地圖 */
V.mapPixels = function (seed, cx, cz, width, height, step, mode) {
  var w = width || 128;
  var h = height || 128;
  var st = step || 4;
  var data = new Uint8ClampedArray(w * h * 4);
  for (var row = 0; row < h; row++) {
    for (var col = 0; col < w; col++) {
      var wx = cx + (col - Math.floor(w / 2)) * st;
      var wz = cz + (row - Math.floor(h / 2)) * st;
      var biome = V.biomeAt(seed, wx, wz);
      var heightAt = V.heightAt(seed, wx, wz);
      var hex = BIOME_MAP_COLOR[biome] || '#888888';
      var r = parseInt(hex.slice(1, 3), 16);
      var g = parseInt(hex.slice(3, 5), 16);
      var b = parseInt(hex.slice(5, 7), 16);
      if (mode === 'height') {
        var t = clamp(heightAt / (WORLD_H - 8), 0, 1);
        r = Math.floor(t * 255);
        g = Math.floor(t * 230);
        b = Math.floor((1 - t) * 180);
      } else {
        /* 高度陰影：高處亮、低處暗 */
        var shade = clamp(0.72 + (heightAt - SEA) * 0.022, 0.45, 1.25);
        r = clamp(Math.floor(r * shade), 0, 255);
        g = clamp(Math.floor(g * shade), 0, 255);
        b = clamp(Math.floor(b * shade), 0, 255);
        if (heightAt >= snowLineAt(seed, wx, wz) && heightAt > SEA + 8) {
          r = 245; g = 248; b = 250;
        }
      }
      var o = (row * w + col) * 4;
      data[o] = r;
      data[o + 1] = g;
      data[o + 2] = b;
      data[o + 3] = 255;
    }
  }
  return { width: w, height: h, step: st, data: data };
};

V.chunkDiff = function (a, b) {
  var diff = 0;
  var byBlock = {};
  for (var i = 0; i < a.blocks.length; i++) {
    if (a.blocks[i] !== b.blocks[i]) {
      diff++;
      byBlock[b.blocks[i]] = (byBlock[b.blocks[i]] || 0) + 1;
    }
  }
  return {
    changed: diff,
    total: a.blocks.length,
    ratio: Math.round((diff / a.blocks.length) * 10000) / 10000,
    gainedByBlock: byBlock
  };
};

/* 探險建議：依出生點周邊給新手提示（zh-TW） */
V.explorationTips = function (seed) {
  var summary = V.worldSummary(seed);
  var tips = [];
  var spawnBiome = summary.spawn.biome;
  tips.push('出生於' + V.biomeNameZh(spawnBiome) +
    '（' + summary.spawn.blockX + ', ' + summary.spawn.blockZ + '）');
  var nearest = summary.nearestStructures;
  for (var i = 0; i < Math.min(3, nearest.length); i++) {
    tips.push('最近的' + nearest[i].zh + '約在 ' + nearest[i].distance +
      ' 格外（' + nearest[i].x + ', ' + nearest[i].z + '）');
  }
  var diamond = V.bestMiningLevel('diamond');
  tips.push(diamond.tip);
  var village = V.findNearestStructure(seed, 'village',
    summary.spawn.blockX, summary.spawn.blockZ, 6);
  if (village) {
    tips.push('村莊可取得食物與床，距離約 ' + village.distance + ' 格');
  }
  return tips;
};

/* =====================================================================
 * 19. 埋藏寶藏與古道遺跡
 * ===================================================================== */

function generateBuriedTreasure(ctx) {
  var margin = 2;
  for (var wz = ctx.oz - margin; wz < ctx.oz + CHUNK + margin; wz++) {
    for (var wx = ctx.ox - margin; wx < ctx.ox + CHUNK + margin; wx++) {
      if (rand2(ctx.seed, wx, wz, SALT.structure + 91) > 0.00045) continue;
      var biome = V.biomeAt(ctx.seed, wx, wz);
      if (biome !== 'beach' && biome !== 'ocean') continue;
      var groundY = V.heightAt(ctx.seed, wx, wz);
      var chestY = groundY - 1;
      if (chestY < 3) continue;
      setBlock(ctx, wx, chestY, wz, B.chest, META.north);
      setBlock(ctx, wx, chestY + 1, wz, B.sand, 0);
      setBlock(ctx, wx + 1, chestY, wz, B.gravel, 0);
      setBlock(ctx, wx - 1, chestY, wz, B.sandstone, 0);
      setBlock(ctx, wx, chestY, wz + 1, B.clay, 0);
      setBlock(ctx, wx, chestY, wz - 1, B.gravel, 0);
    }
  }
}

function generateTrailRuins(ctx) {
  var region = 9;
  var r0x = Math.floor(ctx.cx / region);
  var r0z = Math.floor(ctx.cz / region);
  for (var drx = -1; drx <= 1; drx++) {
    for (var drz = -1; drz <= 1; drz++) {
      var rx = r0x + drx;
      var rz = r0z + drz;
      var rng = V.rngForRegion(ctx.seed, rx, rz, SALT.structure + 92);
      if (rng() > 0.18) continue;
      var span = region * CHUNK;
      var cx = rx * span + rng.int(12, span - 13);
      var cz = rz * span + rng.int(12, span - 13);
      if (cx < ctx.ox - 16 || cx > ctx.ox + CHUNK + 16) continue;
      if (cz < ctx.oz - 16 || cz > ctx.oz + CHUNK + 16) continue;
      var biome = V.biomeAt(ctx.seed, cx, cz);
      if (biome === 'ocean' || biome === 'deep_ocean') continue;
      var groundY = V.heightAt(ctx.seed, cx, cz);
      if (groundY < SEA) continue;
      /* 半埋石磚平台 + 陶土/礫石混雜 + 寶箱 */
      for (var dz = -4; dz <= 4; dz++) {
        for (var dx = -5; dx <= 5; dx++) {
          var wx = cx + dx;
          var wz = cz + dz;
          var py = V.heightAt(ctx.seed, wx, wz);
          if (Math.abs(py - groundY) > 3) continue;
          var pick = randAt(ctx.seed, wx, py, wz, SALT.structure + 93);
          var id = pick < 0.42 ? B.stone_brick :
            (pick < 0.58 ? B.mossy_cobble :
              (pick < 0.72 ? B.terracotta :
                (pick < 0.86 ? B.gravel : B.cracked_stone_brick)));
          setBlock(ctx, wx, py, wz, id, 0);
          if (pick > 0.93) {
            setBlock(ctx, wx, py + 1, wz, B.stone_brick, 0);
          }
        }
      }
      setBlock(ctx, cx, groundY, cz, B.chest, META.south);
      setBlock(ctx, cx, groundY + 1, cz, B.gravel, 0);
      setBlock(ctx, cx - 4, groundY + 1, cz - 3, B.chiseled_stone, 0);
      setBlock(ctx, cx + 4, groundY + 1, cz + 3, B.chiseled_stone, 0);
    }
  }
}

function generateAncientCityLite(ctx) {
  /* 深處幽匿城市-lite：深板岩磚平台 + 強化深板岩門框 + 蠟燭替代 */
  var region = 18;
  var r0x = Math.floor(ctx.cx / region);
  var r0z = Math.floor(ctx.cz / region);
  for (var drx = -1; drx <= 1; drx++) {
    for (var drz = -1; drz <= 1; drz++) {
      var rx = r0x + drx;
      var rz = r0z + drz;
      var rng = V.rngForRegion(ctx.seed, rx, rz, SALT.structure + 94);
      if (rng() > 0.22) continue;
      var span = region * CHUNK;
      var cx = rx * span + rng.int(16, span - 17);
      var cz = rz * span + rng.int(16, span - 17);
      if (cx < ctx.ox - 18 || cx > ctx.ox + CHUNK + 18) continue;
      if (cz < ctx.oz - 18 || cz > ctx.oz + CHUNK + 18) continue;
      var cy = rng.int(6, 10);
      var halfX = 8;
      var halfZ = 6;
      for (var y = cy - 1; y <= cy + 6; y++) {
        for (var dz = -halfZ - 1; dz <= halfZ + 1; dz++) {
          for (var dx = -halfX - 1; dx <= halfX + 1; dx++) {
            var wx = cx + dx;
            var wz = cz + dz;
            if (!inChunk(ctx, wx, y, wz)) continue;
            if (getBlock(ctx, wx, y, wz) === B.bedrock) continue;
            var shell = y === cy - 1 || y === cy + 6 ||
              Math.abs(dx) === halfX + 1 || Math.abs(dz) === halfZ + 1;
            if (shell) {
              var pick = randAt(ctx.seed, wx, y, wz,
                SALT.structure + 95);
              var id = pick < 0.55 ? B.deepslate :
                (pick < 0.75 ? B.sculk :
                  (pick < 0.9 ? B.stone_brick : B.reinforced_deepslate));
              setBlock(ctx, wx, y, wz, id, 0);
            } else {
              setBlock(ctx, wx, y, wz, B.air, 0);
            }
          }
        }
      }
      /* 中央門框 */
      for (var fy = 0; fy <= 4; fy++) {
        setBlock(ctx, cx - 2, cy + fy, cz, B.reinforced_deepslate, 0);
        setBlock(ctx, cx + 2, cy + fy, cz, B.reinforced_deepslate, 0);
      }
      for (var fx = -2; fx <= 2; fx++) {
        setBlock(ctx, cx + fx, cy + 5, cz, B.reinforced_deepslate, 0);
      }
      setBlock(ctx, cx, cy, cz, B.sculk, 0);
      setBlock(ctx, cx - 5, cy, cz - 3, B.chest, META.east);
      setBlock(ctx, cx + 5, cy, cz + 3, B.chest, META.west);
      setBlock(ctx, cx - 5, cy + 1, cz + 3, B.soul_sand, 0);
      setBlock(ctx, cx - 5, cy + 2, cz + 3, B.lantern, 0);
      setBlock(ctx, cx + 5, cy + 1, cz - 3, B.soul_sand, 0);
      setBlock(ctx, cx + 5, cy + 2, cz - 3, B.lantern, 0);
      for (var i = 0; i < 10; i++) {
        var sx = cx + rng.int(-halfX + 1, halfX - 1);
        var sz = cz + rng.int(-halfZ + 1, halfZ - 1);
        setBlock(ctx, sx, cy - 1, sz, B.sculk, 0);
      }
    }
  }
}


})();
