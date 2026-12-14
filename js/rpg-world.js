var KOS = globalThis.KOS || (globalThis.KOS = {});
(function () {
  'use strict';
  var RPG = KOS.rpg = KOS.rpg || {};

  /* ================================================================
     WhiskyBoss Everything — RPG 世界模組 (rpg-world)
     區域 / 程序化地圖 / A* 尋路 / 時鐘 / 天氣 / 商店經濟 /
     世界狀態 / 旅行遭遇 / 小地圖與世界地圖資料。
     純邏輯、零外部相依，可在 Node vm 以 stub KOS 載入。
     兄弟模組 (items / enemies / character...) 一律在呼叫當下
     以 guard 方式存取，缺席時優雅失敗，絕不假設載入順序。
     ================================================================ */

  /* ---------------- 通用小工具 ---------------- */

  function isNum(v) { return typeof v === 'number' && isFinite(v); }
  function clamp(v, lo, hi) {
    if (!isNum(v)) return lo;
    if (v < lo) return lo;
    if (v > hi) return hi;
    return v;
  }
  function clampInt(v, lo, hi) { return Math.round(clamp(v, lo, hi)); }
  function lerp(a, b, t) { return a + (b - a) * t; }
  function smoothstep(t) {
    t = clamp(t, 0, 1);
    return t * t * (3 - 2 * t);
  }
  function clone(obj) {
    if (obj === null || typeof obj !== 'object') return obj;
    if (Array.isArray(obj)) {
      var arr = [];
      for (var i = 0; i < obj.length; i++) arr.push(clone(obj[i]));
      return arr;
    }
    var out = {};
    for (var k in obj) {
      if (Object.prototype.hasOwnProperty.call(obj, k)) out[k] = clone(obj[k]);
    }
    return out;
  }
  function mergeDefaults(target, defaults) {
    var out = clone(defaults || {});
    if (target && typeof target === 'object') {
      for (var k in target) {
        if (Object.prototype.hasOwnProperty.call(target, k) && target[k] !== undefined) {
          out[k] = clone(target[k]);
        }
      }
    }
    return out;
  }
  function pad2(n) { return (n < 10 ? '0' : '') + n; }
  function key2(x, y) { return x + ',' + y; }
  function manhattan(ax, ay, bx, by) { return Math.abs(ax - bx) + Math.abs(ay - by); }
  function chebyshev(ax, ay, bx, by) {
    return Math.max(Math.abs(ax - bx), Math.abs(ay - by));
  }
  function euclid(ax, ay, bx, by) {
    var dx = ax - bx, dy = ay - by;
    return Math.sqrt(dx * dx + dy * dy);
  }

  /* 字串雜湊 (FNV-1a) — 把 zoneId / 種子字串轉成 32-bit 整數。 */
  function hashString(str) {
    var h = 0x811c9dc5;
    var s = String(str == null ? '' : str);
    for (var i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
    return h >>> 0;
  }
  function hashSeed() {
    var h = 2166136261 >>> 0;
    for (var i = 0; i < arguments.length; i++) {
      var a = arguments[i];
      var part = isNum(a) ? (Math.floor(a) >>> 0) : hashString(a);
      h ^= part + 0x9e3779b9 + ((h << 6) >>> 0) + (h >>> 2);
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    return h >>> 0;
  }

  /* Mulberry32 — 小巧、快速、可重現的 PRNG。 */
  function mulberry32(seed) {
    var state = (isNum(seed) ? Math.floor(seed) : hashString(seed)) >>> 0;
    if (state === 0) state = 0x6d2b79f5;
    var fn = function () {
      state = (state + 0x6d2b79f5) >>> 0;
      var t = state;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    fn.state = function () { return state >>> 0; };
    fn.setState = function (s) { state = (s >>> 0) || 0x6d2b79f5; };
    return fn;
  }
  RPG.createRng = function (seed) { return mulberry32(seed == null ? 1 : seed); };
  RPG.hashSeed = hashSeed;

  /* 把各種 rng 輸入正規化成 function()->[0,1)。
     接受：function、數字種子、字串種子、{next}/{random} 物件、null。
     優先借用兄弟模組 RPG.rng / KOS.rng（若存在且可用），否則自備。 */
  function normalizeRng(rng, fallbackSeed) {
    if (typeof rng === 'function') {
      return function () {
        var v = rng();
        if (!isNum(v)) return 0;
        return clamp(v, 0, 0.999999999);
      };
    }
    if (rng && typeof rng === 'object') {
      if (typeof rng.next === 'function') {
        return function () { return clamp(rng.next(), 0, 0.999999999); };
      }
      if (typeof rng.random === 'function') {
        return function () { return clamp(rng.random(), 0, 0.999999999); };
      }
      if (isNum(rng.state)) return mulberry32(rng.state);
    }
    if (isNum(rng) || typeof rng === 'string') return mulberry32(rng);
    if (typeof RPG.rng === 'function') {
      try {
        var probe = RPG.rng;
        return function () { return clamp(probe(), 0, 0.999999999); };
      } catch (e) { /* 落回自備 rng */ }
    }
    if (KOS && typeof KOS.rng === 'function') {
      return function () { return clamp(KOS.rng(), 0, 0.999999999); };
    }
    return mulberry32(fallbackSeed == null ? 123456789 : fallbackSeed);
  }
  function rngInt(rng, lo, hi) {
    if (hi < lo) { var t = lo; lo = hi; hi = t; }
    return lo + Math.floor(rng() * (hi - lo + 1));
  }
  function rngRange(rng, lo, hi) { return lo + rng() * (hi - lo); }
  function rngPick(rng, arr) {
    if (!arr || !arr.length) return null;
    return arr[Math.floor(rng() * arr.length) % arr.length];
  }
  function rngChance(rng, p) { return rng() < clamp(p, 0, 1); }
  function rngShuffle(rng, arr) {
    var a = arr.slice();
    for (var i = a.length - 1; i > 0; i--) {
      var j = Math.floor(rng() * (i + 1));
      var t = a[i]; a[i] = a[j]; a[j] = t;
    }
    return a;
  }
  /* 加權抽選：entries 為 [{weight,...}]，回傳命中的 entry 或 null。 */
  function weightedPick(rng, entries, weightOf) {
    if (!entries || !entries.length) return null;
    var total = 0, i, w;
    var weights = [];
    for (i = 0; i < entries.length; i++) {
      w = weightOf ? weightOf(entries[i], i) : entries[i].weight;
      if (!isNum(w) || w < 0) w = 0;
      weights.push(w);
      total += w;
    }
    if (total <= 0) return entries[0];
    var roll = rng() * total;
    for (i = 0; i < entries.length; i++) {
      roll -= weights[i];
      if (roll < 0) return entries[i];
    }
    return entries[entries.length - 1];
  }

  /* ---------------- 地磚代碼 ---------------- */

  var TILE = RPG.TILE = {
    GRASS: 0, FOREST: 1, WATER: 2, MOUNTAIN: 3, ROAD: 4, SAND: 5,
    SNOW: 6, LAVA: 7, SWAMP: 8, FLOOR: 9, WALL: 10, BRIDGE: 11,
    FLOWER: 12, ROCK: 13
  };
  var TILE_NAMES = {};
  TILE_NAMES[TILE.GRASS] = '草地';
  TILE_NAMES[TILE.FOREST] = '森林';
  TILE_NAMES[TILE.WATER] = '水域';
  TILE_NAMES[TILE.MOUNTAIN] = '山壁';
  TILE_NAMES[TILE.ROAD] = '道路';
  TILE_NAMES[TILE.SAND] = '沙地';
  TILE_NAMES[TILE.SNOW] = '雪地';
  TILE_NAMES[TILE.LAVA] = '熔岩';
  TILE_NAMES[TILE.SWAMP] = '沼澤';
  TILE_NAMES[TILE.FLOOR] = '地板';
  TILE_NAMES[TILE.WALL] = '牆壁';
  TILE_NAMES[TILE.BRIDGE] = '橋樑';
  TILE_NAMES[TILE.FLOWER] = '花叢';
  TILE_NAMES[TILE.ROCK] = '岩石';
  RPG.TILE_NAMES = TILE_NAMES;

  var BLOCKED_TILES = {};
  BLOCKED_TILES[TILE.WATER] = true;
  BLOCKED_TILES[TILE.MOUNTAIN] = true;
  BLOCKED_TILES[TILE.LAVA] = true;
  BLOCKED_TILES[TILE.WALL] = true;
  BLOCKED_TILES[TILE.ROCK] = true;
  RPG.isBlockedTile = function (code) { return !!BLOCKED_TILES[code]; };

  /* 每種地磚的移動成本（A* 與旅行時間共用）；阻擋磚為 Infinity。 */
  var TILE_COST = {};
  TILE_COST[TILE.GRASS] = 1;
  TILE_COST[TILE.FOREST] = 1.8;
  TILE_COST[TILE.WATER] = Infinity;
  TILE_COST[TILE.MOUNTAIN] = Infinity;
  TILE_COST[TILE.ROAD] = 0.7;
  TILE_COST[TILE.SAND] = 1.5;
  TILE_COST[TILE.SNOW] = 1.6;
  TILE_COST[TILE.LAVA] = Infinity;
  TILE_COST[TILE.SWAMP] = 2.4;
  TILE_COST[TILE.FLOOR] = 0.8;
  TILE_COST[TILE.WALL] = Infinity;
  TILE_COST[TILE.BRIDGE] = 0.8;
  TILE_COST[TILE.FLOWER] = 1.1;
  TILE_COST[TILE.ROCK] = Infinity;
  RPG.TILE_COST = TILE_COST;
  RPG.tileMoveCost = function (code) {
    var c = TILE_COST[code];
    return isNum(c) || c === Infinity ? c : 1;
  };
  RPG.tileName = function (code) { return TILE_NAMES[code] || '未知地形'; };

  /* ---------------- 天氣定義 ---------------- */

  function weatherDef(id, name, icon, desc, effects) {
    var base = {
      visibility: 1, moveSpeedMult: 1, spawnMult: 1, lightMod: 0,
      elementBonus: {}, gatherMult: 1, encounterAmbushBonus: 0
    };
    var merged = mergeDefaults(effects || {}, base);
    merged.elementBonus = mergeDefaults((effects || {}).elementBonus || {}, {});
    return { id: id, name: name, icon: icon, desc: desc, effects: merged };
  }

  var WEATHERS = RPG.WEATHERS = {
    clear: weatherDef('clear', '晴朗', '☀️', '萬里無雲，陽光普照，是旅行的好日子。', {
      visibility: 1, moveSpeedMult: 1, spawnMult: 1, lightMod: 0.05,
      elementBonus: { light: 1.1, fire: 1.05 }
    }),
    cloudy: weatherDef('cloudy', '多雲', '☁️', '雲層厚重，偶爾透出一絲陽光。', {
      visibility: 0.9, moveSpeedMult: 1, spawnMult: 1, lightMod: -0.08
    }),
    rain: weatherDef('rain', '下雨', '🌧️', '綿綿細雨打濕了道路，泥濘難行。', {
      visibility: 0.7, moveSpeedMult: 0.85, spawnMult: 1.1, lightMod: -0.15,
      elementBonus: { water: 1.2, lightning: 1.15, fire: 0.8 }, gatherMult: 1.2
    }),
    storm: weatherDef('storm', '暴風雨', '⛈️', '雷電交加、狂風暴雨，野獸也變得焦躁。', {
      visibility: 0.45, moveSpeedMult: 0.7, spawnMult: 1.35, lightMod: -0.3,
      elementBonus: { lightning: 1.35, water: 1.2, fire: 0.65 },
      encounterAmbushBonus: 0.1
    }),
    snow: weatherDef('snow', '下雪', '❄️', '雪花紛飛，大地一片銀白，腳步變得沉重。', {
      visibility: 0.65, moveSpeedMult: 0.75, spawnMult: 0.85, lightMod: -0.05,
      elementBonus: { ice: 1.25, fire: 0.85 }
    }),
    fog: weatherDef('fog', '濃霧', '🌫️', '濃霧瀰漫，能見度極低，小心埋伏。', {
      visibility: 0.35, moveSpeedMult: 0.8, spawnMult: 1.15, lightMod: -0.2,
      elementBonus: { shadow: 1.2, light: 0.85 }, encounterAmbushBonus: 0.2
    }),
    heatwave: weatherDef('heatwave', '熱浪', '🥵', '酷熱難耐，連空氣都在顫抖。', {
      visibility: 0.95, moveSpeedMult: 0.9, spawnMult: 0.9, lightMod: 0.1,
      elementBonus: { fire: 1.3, ice: 0.7, water: 0.85 }, gatherMult: 0.8
    }),
    sandstorm: weatherDef('sandstorm', '沙塵暴', '🌪️', '黃沙漫天，睜不開眼，寸步難行。', {
      visibility: 0.3, moveSpeedMult: 0.6, spawnMult: 1.2, lightMod: -0.25,
      elementBonus: { earth: 1.25, wind: 1.15 }, encounterAmbushBonus: 0.15
    }),
    aurora: weatherDef('aurora', '極光', '🌌', '夜空被極光染成夢幻的綠紫色，魔力充盈。', {
      visibility: 0.9, moveSpeedMult: 1, spawnMult: 1.25, lightMod: 0.12,
      elementBonus: { arcane: 1.3, light: 1.15, shadow: 1.1 }, gatherMult: 1.3
    })
  };
  RPG.WEATHER_IDS = Object.keys(WEATHERS);

  /* 天氣馬可夫轉移權重：from -> {to: weight}。未列出的轉移權重為 0，
     但 rollWeather 會再與區域允許清單取交集並保底。 */
  var WEATHER_TRANSITIONS = {
    clear:    { clear: 55, cloudy: 25, rain: 6, fog: 5, heatwave: 5, aurora: 2, snow: 2 },
    cloudy:   { cloudy: 40, clear: 25, rain: 20, fog: 8, storm: 4, snow: 3 },
    rain:     { rain: 40, cloudy: 25, storm: 15, clear: 12, fog: 8 },
    storm:    { storm: 25, rain: 40, cloudy: 25, clear: 10 },
    snow:     { snow: 45, cloudy: 25, clear: 15, fog: 10, aurora: 5 },
    fog:      { fog: 35, cloudy: 30, clear: 20, rain: 15 },
    heatwave: { heatwave: 40, clear: 40, sandstorm: 10, cloudy: 10 },
    sandstorm:{ sandstorm: 30, clear: 35, heatwave: 20, cloudy: 15 },
    aurora:   { aurora: 20, clear: 45, snow: 20, cloudy: 15 }
  };
  RPG.WEATHER_TRANSITIONS = WEATHER_TRANSITIONS;

  RPG.weatherEffects = function (weatherId) {
    var w = WEATHERS[weatherId] || WEATHERS.clear;
    return clone(w.effects);
  };
  RPG.getWeather = function (weatherId) {
    return WEATHERS[weatherId] ? clone(WEATHERS[weatherId]) : clone(WEATHERS.clear);
  };
  /* 元素傷害乘數：天氣加成 ×（夜晚對暗/光的微調由呼叫端決定）。 */
  RPG.weatherElementMult = function (weatherId, element) {
    var eff = RPG.weatherEffects(weatherId);
    var m = eff.elementBonus && eff.elementBonus[element];
    return isNum(m) ? m : 1;
  };

  /* ---------------- 區域定義 ----------------
     以 builder 補齊預設值，資料表只寫各區差異，邏輯才是主體。
     mapX/mapY 為世界地圖座標 (0..100)。 */

  function zone(def) {
    var z = mergeDefaults(def, {
      icon: '🗺️', type: 'wilderness', levelRange: [1, 5],
      size: { w: 48, h: 36 }, desc: '', ambient: 'field_day',
      music: 'field', connections: [], spawnTable: [], npcIds: [],
      pois: [], weatherTypes: ['clear', 'cloudy', 'rain'],
      gatherNodes: [], safeZone: false, biome: 'plains',
      mapX: 50, mapY: 50, innCost: 30, danger: 1
    });
    z.levelRange = [Math.max(1, z.levelRange[0] | 0),
                    Math.max(z.levelRange[0] | 0, z.levelRange[1] | 0)];
    z.size = {
      w: clampInt(z.size.w, 16, 160),
      h: clampInt(z.size.h, 12, 120)
    };
    if (z.type === 'town') { z.safeZone = true; z.music = 'town'; }
    if (z.type === 'dungeon' && z.music !== 'boss') z.music = 'dungeon';
    return z;
  }
  function conn(to, x, y, label) { return { to: to, x: x, y: y, label: label }; }
  function poi(id, name, kind, x, y) {
    return { id: id, name: name, kind: kind, x: x, y: y };
  }
  function spawn(enemyId, weight, group) {
    return { enemyId: enemyId, weight: weight, group: group || [1, 2] };
  }
  function gather(kind, itemId, x, y, respawnSec) {
    return { kind: kind, itemId: itemId, x: x, y: y, respawnSec: respawnSec || 300 };
  }

  var ZONES = RPG.ZONES = {};

  ZONES.town_start = zone({
    id: 'town_start', name: '橡木鎮', icon: '🏡', type: 'town',
    levelRange: [1, 3], size: { w: 44, h: 32 }, biome: 'town',
    desc: '冒險者踏上旅途的起點。橡木林環抱的小鎮，鎮民熱情，旅店的燉菜遠近馳名。',
    ambient: 'town_day', mapX: 30, mapY: 62, innCost: 20, danger: 0,
    weatherTypes: ['clear', 'cloudy', 'rain', 'fog'],
    connections: [
      conn('plains_green', 43, 16, '東門 → 青青平原'),
      conn('forest_whisper', 0, 16, '西門 → 低語森林'),
      conn('coast_salt', 22, 31, '南門 → 鹽風海岸')
    ],
    npcIds: ['npc_elder_oak', 'npc_innkeeper_mia', 'npc_blacksmith_borin',
             'npc_shopkeeper_tom', 'npc_trainer_kael', 'npc_alchemist_luna'],
    pois: [
      poi('poi_oak_inn', '橡果旅店', 'inn', 10, 10),
      poi('poi_oak_shop', '湯姆雜貨鋪', 'shop', 30, 10),
      poi('poi_oak_smith', '波林鐵匠鋪', 'blacksmith', 32, 22),
      poi('poi_oak_alchemy', '露娜煉金小屋', 'alchemist', 12, 22),
      poi('poi_oak_trainer', '凱爾訓練場', 'trainer', 22, 8),
      poi('poi_oak_tree', '千年橡樹', 'landmark', 22, 16)
    ],
    gatherNodes: [
      gather('herb', 'herb_healing', 6, 26, 240),
      gather('tree', 'wood_oak', 38, 6, 300)
    ]
  });

  ZONES.plains_green = zone({
    id: 'plains_green', name: '青青平原', icon: '🌾', type: 'wilderness',
    levelRange: [1, 5], size: { w: 56, h: 40 }, biome: 'plains',
    desc: '一望無際的草原，野兔與史萊姆在草叢間跳躍，微風帶著麥香。',
    ambient: 'field_day', mapX: 44, mapY: 60, danger: 1,
    weatherTypes: ['clear', 'cloudy', 'rain', 'storm', 'fog', 'heatwave'],
    connections: [
      conn('town_start', 0, 20, '西 → 橡木鎮'),
      conn('capital_aurelia', 55, 20, '東 → 奧雷利亞王都'),
      conn('mountain_town', 28, 0, '北 → 鐵峰鎮'),
      conn('swamp_mist', 28, 39, '南 → 霧沼')
    ],
    spawnTable: [
      spawn('slime_green', 40, [1, 3]), spawn('rabbit_wild', 25, [1, 2]),
      spawn('wolf_plains', 15, [1, 3]), spawn('boar_wild', 12, [1, 2]),
      spawn('goblin_scout', 8, [1, 2])
    ],
    npcIds: ['npc_farmer_hans', 'npc_wanderer_pip'],
    pois: [
      poi('poi_plains_windmill', '老風車', 'landmark', 14, 10),
      poi('poi_plains_portal', '平原傳送石', 'portal', 42, 28),
      poi('poi_plains_herbs', '藥草叢', 'gather', 20, 30)
    ],
    gatherNodes: [
      gather('herb', 'herb_healing', 20, 30, 240),
      gather('herb', 'herb_mana', 36, 12, 360),
      gather('tree', 'wood_pine', 8, 32, 300)
    ]
  });

  ZONES.forest_whisper = zone({
    id: 'forest_whisper', name: '低語森林', icon: '🌲', type: 'wilderness',
    levelRange: [3, 8], size: { w: 56, h: 42 }, biome: 'forest',
    desc: '古木參天，樹葉間傳來若有似無的低語。據說深處住著樹精長老。',
    ambient: 'forest_day', mapX: 16, mapY: 58, danger: 2,
    weatherTypes: ['clear', 'cloudy', 'rain', 'fog', 'storm'],
    connections: [
      conn('town_start', 55, 21, '東 → 橡木鎮'),
      conn('ruins_ancient', 0, 21, '西 → 古代遺跡'),
      conn('swamp_mist', 28, 41, '南 → 霧沼')
    ],
    spawnTable: [
      spawn('wolf_forest', 30, [2, 4]), spawn('spider_forest', 22, [1, 3]),
      spawn('mushroom_walking', 18, [1, 3]), spawn('treant_sapling', 12, [1, 1]),
      spawn('bandit_ambusher', 10, [1, 3]), spawn('owl_bear_cub', 8, [1, 1])
    ],
    npcIds: ['npc_hermit_sage', 'npc_hunter_fern'],
    pois: [
      poi('poi_forest_shrine', '森林神龕', 'landmark', 28, 12),
      poi('poi_forest_portal', '苔蘚傳送石', 'portal', 44, 34),
      poi('poi_forest_spring', '精靈泉', 'gather', 12, 30)
    ],
    gatherNodes: [
      gather('herb', 'herb_mana', 12, 30, 360),
      gather('tree', 'wood_elder', 40, 8, 600),
      gather('herb', 'mushroom_glow', 24, 36, 420),
      gather('tree', 'wood_pine', 8, 10, 300)
    ]
  });

  ZONES.coast_salt = zone({
    id: 'coast_salt', name: '鹽風海岸', icon: '🏖️', type: 'wilderness',
    levelRange: [2, 7], size: { w: 58, h: 36 }, biome: 'coast',
    desc: '海浪拍打著金色沙灘，螃蟹橫行，遠處有沉船的桅杆露出水面。',
    ambient: 'coast_day', mapX: 30, mapY: 78, danger: 2,
    weatherTypes: ['clear', 'cloudy', 'rain', 'storm', 'fog', 'heatwave'],
    connections: [
      conn('town_start', 29, 0, '北 → 橡木鎮'),
      conn('port_town', 57, 18, '東 → 珍珠港'),
      conn('swamp_mist', 0, 18, '西 → 霧沼')
    ],
    spawnTable: [
      spawn('crab_giant', 35, [1, 3]), spawn('seagull_angry', 20, [2, 4]),
      spawn('slime_sea', 20, [1, 3]), spawn('pirate_deserter', 15, [1, 2]),
      spawn('turtle_armored', 10, [1, 1])
    ],
    npcIds: ['npc_fisher_old', 'npc_diver_pearl'],
    pois: [
      poi('poi_coast_lighthouse', '鹽風燈塔', 'landmark', 50, 8),
      poi('poi_coast_wreck', '沉船殘骸', 'landmark', 16, 26),
      poi('poi_coast_fishing', '釣魚礁石', 'gather', 30, 30)
    ],
    gatherNodes: [
      gather('fish', 'fish_sea_bass', 30, 30, 300),
      gather('fish', 'fish_sardine', 12, 32, 240),
      gather('herb', 'seaweed_moon', 44, 28, 420)
    ]
  });

  ZONES.port_town = zone({
    id: 'port_town', name: '珍珠港', icon: '⚓', type: 'town',
    levelRange: [5, 12], size: { w: 50, h: 36 }, biome: 'town',
    desc: '商船雲集的港口城鎮，魚市場喧鬧，水手酒館裡流傳著海怪的傳說。',
    ambient: 'port_day', mapX: 52, mapY: 80, innCost: 45, danger: 0,
    weatherTypes: ['clear', 'cloudy', 'rain', 'storm', 'fog'],
    connections: [
      conn('coast_salt', 0, 18, '西門 → 鹽風海岸'),
      conn('desert_golden', 49, 18, '東門 → 金沙漠'),
      conn('capital_aurelia', 25, 0, '北門 → 奧雷利亞王都')
    ],
    npcIds: ['npc_harbormaster', 'npc_innkeeper_salty', 'npc_merchant_pearl',
             'npc_blacksmith_anchor', 'npc_fishmonger', 'npc_captain_rum'],
    pois: [
      poi('poi_port_inn', '鹹狗酒館旅店', 'inn', 12, 12),
      poi('poi_port_shop', '珍珠商行', 'shop', 34, 12),
      poi('poi_port_smith', '錨與錘鐵匠鋪', 'blacksmith', 36, 26),
      poi('poi_port_market', '魚市場', 'shop', 24, 28),
      poi('poi_port_dock', '中央碼頭', 'landmark', 25, 18),
      poi('poi_port_portal', '港口傳送石', 'portal', 8, 28)
    ],
    gatherNodes: [gather('fish', 'fish_tuna', 25, 33, 480)]
  });

  ZONES.capital_aurelia = zone({
    id: 'capital_aurelia', name: '奧雷利亞王都', icon: '👑', type: 'town',
    levelRange: [10, 20], size: { w: 64, h: 44 }, biome: 'town',
    desc: '王國的心臟。白塔聳立、街道寬闊，魔法學院與騎士團總部都在此地。',
    ambient: 'capital_day', mapX: 56, mapY: 52, innCost: 80, danger: 0,
    weatherTypes: ['clear', 'cloudy', 'rain', 'fog', 'snow'],
    connections: [
      conn('plains_green', 0, 22, '西門 → 青青平原'),
      conn('port_town', 32, 43, '南門 → 珍珠港'),
      conn('mountain_town', 32, 0, '北門 → 鐵峰鎮'),
      conn('snowfield_north', 63, 22, '東門 → 北境雪原')
    ],
    npcIds: ['npc_king_aurelius', 'npc_archmage', 'npc_knight_commander',
             'npc_innkeeper_royal', 'npc_jeweler', 'npc_magic_merchant',
             'npc_trainer_master', 'npc_bard'],
    pois: [
      poi('poi_cap_inn', '皇冠旅店', 'inn', 14, 14),
      poi('poi_cap_magic', '奧術用品店', 'shop', 46, 14),
      poi('poi_cap_smith', '王家鍛造坊', 'blacksmith', 48, 32),
      poi('poi_cap_alchemy', '皇家煉金院', 'alchemist', 16, 32),
      poi('poi_cap_trainer', '騎士訓練場', 'trainer', 32, 10),
      poi('poi_cap_palace', '白塔王宮', 'landmark', 32, 22),
      poi('poi_cap_portal', '王都傳送門', 'portal', 32, 38)
    ],
    gatherNodes: [gather('herb', 'herb_royal', 8, 38, 600)]
  });

  ZONES.mountain_town = zone({
    id: 'mountain_town', name: '鐵峰鎮', icon: '⛰️', type: 'town',
    levelRange: [8, 16], size: { w: 46, h: 34 }, biome: 'town',
    desc: '依山而建的礦工小鎮，爐火終年不熄，矮人工匠的手藝聞名遐邇。',
    ambient: 'mountain_day', mapX: 44, mapY: 34, innCost: 55, danger: 0,
    weatherTypes: ['clear', 'cloudy', 'snow', 'fog', 'rain'],
    connections: [
      conn('plains_green', 23, 33, '南門 → 青青平原'),
      conn('capital_aurelia', 45, 17, '東門 → 奧雷利亞王都'),
      conn('dungeon_mine', 0, 17, '西門 → 廢棄礦坑'),
      conn('volcano_ember', 23, 0, '北門 → 餘燼火山')
    ],
    npcIds: ['npc_dwarf_forgemaster', 'npc_innkeeper_hearth',
             'npc_miner_chief', 'npc_gem_cutter'],
    pois: [
      poi('poi_mtn_inn', '爐邊旅店', 'inn', 12, 10),
      poi('poi_mtn_smith', '鐵峰鍛造坊', 'blacksmith', 32, 12),
      poi('poi_mtn_shop', '礦工補給站', 'shop', 32, 24),
      poi('poi_mtn_gem', '寶石切割師', 'shop', 12, 24),
      poi('poi_mtn_statue', '開山者雕像', 'landmark', 23, 17)
    ],
    gatherNodes: [gather('ore', 'ore_iron', 40, 6, 420)]
  });

  ZONES.swamp_mist = zone({
    id: 'swamp_mist', name: '霧沼', icon: '🐸', type: 'wilderness',
    levelRange: [6, 12], size: { w: 54, h: 40 }, biome: 'swamp',
    desc: '霧氣終年不散的沼澤，毒蛙與亡靈在泥潭間徘徊，女巫的小屋藏在深處。',
    ambient: 'swamp_day', mapX: 28, mapY: 92, danger: 3,
    weatherTypes: ['fog', 'rain', 'cloudy', 'storm', 'clear'],
    connections: [
      conn('plains_green', 27, 0, '北 → 青青平原'),
      conn('forest_whisper', 0, 8, '西北 → 低語森林'),
      conn('coast_salt', 53, 20, '東 → 鹽風海岸'),
      conn('ruins_ancient', 0, 32, '西 → 古代遺跡')
    ],
    spawnTable: [
      spawn('frog_poison', 30, [1, 3]), spawn('slime_swamp', 25, [1, 3]),
      spawn('skeleton_swamp', 18, [1, 2]), spawn('leech_giant', 15, [2, 4]),
      spawn('witch_apprentice', 7, [1, 1]), spawn('crocodile_swamp', 5, [1, 1])
    ],
    npcIds: ['npc_witch_mirella', 'npc_herbalist_swamp'],
    pois: [
      poi('poi_swamp_hut', '女巫小屋', 'alchemist', 14, 12),
      poi('poi_swamp_portal', '霧沼傳送石', 'portal', 40, 30),
      poi('poi_swamp_idol', '沉沒神像', 'landmark', 27, 20)
    ],
    gatherNodes: [
      gather('herb', 'herb_poison', 18, 28, 420),
      gather('herb', 'mushroom_glow', 36, 10, 420),
      gather('fish', 'fish_eel', 44, 34, 360)
    ]
  });

  ZONES.desert_golden = zone({
    id: 'desert_golden', name: '金沙漠', icon: '🏜️', type: 'wilderness',
    levelRange: [10, 18], size: { w: 62, h: 42 }, biome: 'desert',
    desc: '金黃沙海無邊無際，綠洲是旅人唯一的慰藉，沙蟲在地下蠢蠢欲動。',
    ambient: 'desert_day', mapX: 74, mapY: 78, danger: 4,
    weatherTypes: ['clear', 'heatwave', 'sandstorm', 'cloudy'],
    connections: [
      conn('port_town', 0, 21, '西 → 珍珠港'),
      conn('dungeon_tomb', 61, 21, '東 → 法老王陵墓'),
      conn('volcano_ember', 31, 0, '北 → 餘燼火山')
    ],
    spawnTable: [
      spawn('scorpion_desert', 32, [1, 3]), spawn('snake_sand', 24, [1, 2]),
      spawn('mummy_wanderer', 16, [1, 2]), spawn('bandit_desert', 16, [2, 3]),
      spawn('sandworm_young', 7, [1, 1]), spawn('djinn_mischief', 5, [1, 1])
    ],
    npcIds: ['npc_nomad_elder', 'npc_treasure_hunter'],
    pois: [
      poi('poi_desert_oasis', '月牙綠洲', 'gather', 20, 14),
      poi('poi_desert_portal', '沙丘傳送石', 'portal', 44, 30),
      poi('poi_desert_pyramid', '遠古金字塔', 'landmark', 50, 12)
    ],
    gatherNodes: [
      gather('herb', 'cactus_fruit', 20, 16, 360),
      gather('ore', 'gem_sunstone', 48, 34, 900),
      gather('herb', 'herb_desert_rose', 10, 32, 600)
    ]
  });

  ZONES.snowfield_north = zone({
    id: 'snowfield_north', name: '北境雪原', icon: '🏔️', type: 'wilderness',
    levelRange: [14, 22], size: { w: 60, h: 42 }, biome: 'snow',
    desc: '冰雪覆蓋的北境，極光在夜空舞動，冰霜巨人的腳印深可及膝。',
    ambient: 'snow_day', mapX: 76, mapY: 40, danger: 5,
    weatherTypes: ['snow', 'clear', 'cloudy', 'fog', 'aurora', 'storm'],
    connections: [
      conn('capital_aurelia', 0, 21, '西 → 奧雷利亞王都'),
      conn('volcano_ember', 30, 41, '南 → 餘燼火山'),
      conn('dungeon_icecave', 59, 21, '東 → 冰封洞窟')
    ],
    spawnTable: [
      spawn('wolf_snow', 30, [2, 4]), spawn('yeti_young', 18, [1, 1]),
      spawn('elemental_ice', 18, [1, 2]), spawn('bear_polar', 14, [1, 1]),
      spawn('cultist_frost', 12, [1, 3]), spawn('wyvern_frost', 8, [1, 1])
    ],
    npcIds: ['npc_shaman_north', 'npc_trapper_ice'],
    pois: [
      poi('poi_snow_shrine', '極光祭壇', 'landmark', 30, 12),
      poi('poi_snow_portal', '冰晶傳送石', 'portal', 14, 32),
      poi('poi_snow_lake', '冰封湖', 'gather', 44, 30)
    ],
    gatherNodes: [
      gather('fish', 'fish_ice_salmon', 44, 32, 480),
      gather('ore', 'crystal_frost', 52, 10, 900),
      gather('herb', 'herb_snow_lotus', 18, 18, 720)
    ]
  });

  ZONES.volcano_ember = zone({
    id: 'volcano_ember', name: '餘燼火山', icon: '🌋', type: 'wilderness',
    levelRange: [18, 28], size: { w: 58, h: 42 }, biome: 'volcano',
    desc: '熔岩河流淌，灰燼如雪飄落。火龍的巢穴就在山頂，空氣灼熱得令人窒息。',
    ambient: 'volcano_day', mapX: 58, mapY: 16, danger: 6,
    weatherTypes: ['clear', 'cloudy', 'heatwave', 'storm'],
    connections: [
      conn('mountain_town', 14, 41, '西南 → 鐵峰鎮'),
      conn('desert_golden', 44, 41, '東南 → 金沙漠'),
      conn('snowfield_north', 57, 14, '東 → 北境雪原'),
      conn('dungeon_dragon', 29, 0, '山頂 → 龍巢深淵')
    ],
    spawnTable: [
      spawn('elemental_fire', 28, [1, 2]), spawn('imp_ember', 26, [2, 4]),
      spawn('golem_magma', 16, [1, 1]), spawn('salamander_giant', 16, [1, 2]),
      spawn('cultist_flame', 14, [1, 3])
    ],
    npcIds: ['npc_pyromancer_exile', 'npc_dragon_scholar'],
    pois: [
      poi('poi_volc_portal', '黑曜傳送石', 'portal', 10, 32),
      poi('poi_volc_forge', '地心熔爐', 'blacksmith', 46, 30),
      poi('poi_volc_crater', '火山口', 'landmark', 29, 12)
    ],
    gatherNodes: [
      gather('ore', 'ore_obsidian', 16, 18, 720),
      gather('ore', 'gem_ruby', 42, 16, 1200),
      gather('herb', 'herb_firebloom', 24, 34, 600)
    ]
  });

  ZONES.ruins_ancient = zone({
    id: 'ruins_ancient', name: '古代遺跡', icon: '🏛️', type: 'wilderness',
    levelRange: [12, 20], size: { w: 56, h: 40 }, biome: 'ruins',
    desc: '千年文明的殘骸，石柱傾頹，守護魔像仍在巡邏，寶藏與詛咒並存。',
    ambient: 'ruins_day', mapX: 8, mapY: 76, danger: 4,
    weatherTypes: ['clear', 'cloudy', 'rain', 'fog', 'aurora'],
    connections: [
      conn('forest_whisper', 55, 12, '東北 → 低語森林'),
      conn('swamp_mist', 55, 30, '東南 → 霧沼'),
      conn('dungeon_crypt', 0, 20, '西 → 地下墓穴')
    ],
    spawnTable: [
      spawn('golem_stone', 24, [1, 1]), spawn('skeleton_warrior', 26, [2, 3]),
      spawn('ghost_ancient', 18, [1, 2]), spawn('cultist_shadow', 16, [1, 3]),
      spawn('mimic_chest', 8, [1, 1]), spawn('gargoyle', 8, [1, 2])
    ],
    npcIds: ['npc_archaeologist', 'npc_ghost_librarian'],
    pois: [
      poi('poi_ruins_library', '殘破圖書館', 'landmark', 16, 12),
      poi('poi_ruins_portal', '符文傳送石', 'portal', 42, 30),
      poi('poi_ruins_altar', '獻祭祭壇', 'landmark', 28, 20)
    ],
    gatherNodes: [
      gather('ore', 'crystal_arcane', 12, 30, 900),
      gather('herb', 'herb_moonpetal', 44, 10, 720)
    ]
  });

  ZONES.dungeon_mine = zone({
    id: 'dungeon_mine', name: '廢棄礦坑', icon: '⛏️', type: 'dungeon',
    levelRange: [8, 15], size: { w: 52, h: 38 }, biome: 'dungeon',
    desc: '矮人廢棄的礦坑深處傳來敲擊聲——是地精，還是更可怕的東西？',
    ambient: 'dungeon_dark', mapX: 30, mapY: 26, danger: 4,
    weatherTypes: ['clear'],
    connections: [conn('mountain_town', 51, 19, '出口 → 鐵峰鎮')],
    spawnTable: [
      spawn('goblin_miner', 34, [2, 4]), spawn('bat_cave', 26, [2, 5]),
      spawn('spider_cave', 20, [1, 3]), spawn('kobold_trapper', 20, [1, 3])
    ],
    npcIds: ['npc_trapped_miner'],
    pois: [
      poi('poi_mine_portal', '礦坑傳送石', 'portal', 44, 30),
      poi('poi_mine_cart', '翻覆的礦車', 'landmark', 18, 14)
    ],
    gatherNodes: [
      gather('ore', 'ore_gold', 10, 30, 900),
      gather('ore', 'ore_mithril', 40, 8, 1500),
      gather('herb', 'mushroom_glow', 26, 28, 420)
    ]
  });

  ZONES.dungeon_crypt = zone({
    id: 'dungeon_crypt', name: '地下墓穴', icon: '⚰️', type: 'dungeon',
    levelRange: [14, 22], size: { w: 54, h: 40 }, biome: 'dungeon',
    desc: '古代王族的安息之地，如今亡靈橫行，棺槨中或許藏著陪葬的寶物。',
    ambient: 'dungeon_dark', mapX: 4, mapY: 62, danger: 5,
    weatherTypes: ['fog'],
    connections: [conn('ruins_ancient', 53, 20, '出口 → 古代遺跡')],
    spawnTable: [
      spawn('skeleton_warrior', 30, [2, 4]), spawn('zombie_rot', 26, [1, 3]),
      spawn('ghost_ancient', 20, [1, 2]), spawn('vampire_spawn', 12, [1, 1]),
      spawn('death_knight', 6, [1, 1]), spawn('mimic_chest', 6, [1, 1])
    ],
    npcIds: [],
    pois: [
      poi('poi_crypt_portal', '墓穴傳送石', 'portal', 46, 32),
      poi('poi_crypt_throne', '亡者王座', 'landmark', 14, 12)
    ],
    gatherNodes: [gather('ore', 'crystal_shadow', 10, 32, 1200)]
  });

  ZONES.dungeon_tomb = zone({
    id: 'dungeon_tomb', name: '法老王陵墓', icon: '🔺', type: 'dungeon',
    levelRange: [16, 25], size: { w: 54, h: 40 }, biome: 'dungeon',
    desc: '機關重重的法老陵墓，黃金面具在黑暗中閃爍，詛咒守護著長眠的王者。',
    ambient: 'dungeon_dark', mapX: 90, mapY: 80, danger: 6,
    weatherTypes: ['clear'],
    connections: [conn('desert_golden', 0, 20, '出口 → 金沙漠')],
    spawnTable: [
      spawn('mummy_guardian', 30, [1, 3]), spawn('scorpion_tomb', 24, [2, 4]),
      spawn('skeleton_archer', 22, [1, 3]), spawn('priest_undead', 14, [1, 2]),
      spawn('sphinx_riddle', 4, [1, 1]), spawn('mimic_chest', 6, [1, 1])
    ],
    npcIds: [],
    pois: [
      poi('poi_tomb_portal', '陵墓傳送石', 'portal', 8, 32),
      poi('poi_tomb_chamber', '黃金墓室', 'landmark', 44, 12)
    ],
    gatherNodes: [gather('ore', 'gem_sapphire', 46, 32, 1500)]
  });

  ZONES.dungeon_icecave = zone({
    id: 'dungeon_icecave', name: '冰封洞窟', icon: '🧊', type: 'dungeon',
    levelRange: [18, 27], size: { w: 54, h: 40 }, biome: 'dungeon',
    desc: '萬年寒冰封存著遠古生物，冰壁中隱約可見巨龍的身影。',
    ambient: 'dungeon_ice', mapX: 92, mapY: 34, danger: 6,
    weatherTypes: ['snow'],
    connections: [conn('snowfield_north', 0, 20, '出口 → 北境雪原')],
    spawnTable: [
      spawn('elemental_ice', 30, [1, 3]), spawn('yeti_alpha', 16, [1, 1]),
      spawn('wraith_frost', 22, [1, 2]), spawn('spider_ice', 20, [1, 3]),
      spawn('dragon_whelp_frost', 12, [1, 1])
    ],
    npcIds: [],
    pois: [
      poi('poi_ice_portal', '冰窟傳送石', 'portal', 8, 32),
      poi('poi_ice_heart', '永凍之心', 'landmark', 44, 12)
    ],
    gatherNodes: [gather('ore', 'crystal_frost', 44, 32, 1200)]
  });

  ZONES.dungeon_dragon = zone({
    id: 'dungeon_dragon', name: '龍巢深淵', icon: '🐉', type: 'dungeon',
    levelRange: [25, 35], size: { w: 58, h: 42 }, biome: 'dungeon',
    desc: '古龍「餘燼之王」的巢穴，寶藏堆積如山——前提是你能活著走出去。',
    ambient: 'dungeon_fire', music: 'boss', mapX: 58, mapY: 4, danger: 9,
    weatherTypes: ['heatwave'],
    connections: [conn('volcano_ember', 29, 41, '出口 → 餘燼火山')],
    spawnTable: [
      spawn('dragon_whelp_fire', 30, [1, 2]), spawn('elemental_fire', 26, [1, 3]),
      spawn('cultist_flame', 22, [2, 3]), spawn('golem_magma', 14, [1, 1]),
      spawn('boss_ember_king', 3, [1, 1]), spawn('mimic_chest', 5, [1, 1])
    ],
    npcIds: [],
    pois: [
      poi('poi_dragon_portal', '龍巢傳送石', 'portal', 10, 34),
      poi('poi_dragon_hoard', '巨龍寶庫', 'landmark', 29, 10)
    ],
    gatherNodes: [gather('ore', 'gem_dragonheart', 48, 34, 3600)]
  });

  RPG.ZONE_IDS = Object.keys(ZONES);
  RPG.getZone = function (zoneId) {
    if (zoneId && typeof zoneId === 'object') {
      return ZONES[zoneId.id] || zoneId;
    }
    return ZONES[zoneId] || null;
  };
  RPG.zoneName = function (zoneId) {
    var z = RPG.getZone(zoneId);
    return z ? z.name : String(zoneId || '未知區域');
  };
  RPG.zonesByType = function (type) {
    return RPG.ZONE_IDS.filter(function (id) { return ZONES[id].type === type; })
      .map(function (id) { return ZONES[id]; });
  };

  /* ---------------- 商店定義 ---------------- */

  function stock(itemId, qty, restockQty, restockHours) {
    return {
      itemId: itemId, qty: qty,
      restockQty: restockQty == null ? qty : restockQty,
      restockHours: restockHours == null ? 24 : restockHours
    };
  }
  function shop(def) {
    return mergeDefaults(def, {
      kind: 'general', markup: 1.2, buybackRate: 0.5,
      stock: [], specials: [], npcId: null, zone: 'town_start'
    });
  }

  var SHOPS = RPG.SHOPS = {};
  SHOPS.shop_oak_general = shop({
    id: 'shop_oak_general', name: '湯姆雜貨鋪', npcId: 'npc_shopkeeper_tom',
    zone: 'town_start', kind: 'general', markup: 1.15, buybackRate: 0.5,
    stock: [
      stock('potion_hp_small', 20, 10, 12), stock('potion_mp_small', 12, 6, 12),
      stock('food_bread', 30, 15, 8), stock('torch', 15, 10, 24),
      stock('rope', 8, 4, 48), stock('antidote', 10, 5, 24),
      stock('tent', 5, 2, 72)
    ],
    specials: ['potion_hp_small']
  });
  SHOPS.shop_oak_smith = shop({
    id: 'shop_oak_smith', name: '波林鐵匠鋪', npcId: 'npc_blacksmith_borin',
    zone: 'town_start', kind: 'weapon', markup: 1.25, buybackRate: 0.45,
    stock: [
      stock('sword_iron', 4, 2, 48), stock('dagger_iron', 5, 2, 48),
      stock('bow_wooden', 3, 1, 72), stock('shield_wooden', 4, 2, 48),
      stock('armor_leather', 4, 2, 48), stock('arrow_bundle', 20, 10, 24)
    ],
    specials: ['sword_iron']
  });
  SHOPS.shop_oak_alchemy = shop({
    id: 'shop_oak_alchemy', name: '露娜煉金小屋', npcId: 'npc_alchemist_luna',
    zone: 'town_start', kind: 'potion', markup: 1.3, buybackRate: 0.55,
    stock: [
      stock('potion_hp_small', 15, 8, 12), stock('potion_hp_medium', 6, 3, 24),
      stock('potion_mp_small', 15, 8, 12), stock('elixir_focus', 4, 2, 48),
      stock('bomb_fire', 6, 3, 48), stock('herb_healing', 20, 10, 24)
    ],
    specials: ['elixir_focus']
  });
  SHOPS.shop_port_general = shop({
    id: 'shop_port_general', name: '珍珠商行', npcId: 'npc_merchant_pearl',
    zone: 'port_town', kind: 'general', markup: 1.1, buybackRate: 0.55,
    stock: [
      stock('potion_hp_medium', 12, 6, 12), stock('potion_mp_medium', 10, 5, 12),
      stock('food_seafood_platter', 15, 8, 8), stock('map_treasure', 3, 1, 96),
      stock('compass_brass', 5, 2, 72), stock('tent', 8, 4, 48),
      stock('gem_pearl', 6, 2, 96)
    ],
    specials: ['gem_pearl']
  });
  SHOPS.shop_port_smith = shop({
    id: 'shop_port_smith', name: '錨與錘鐵匠鋪', npcId: 'npc_blacksmith_anchor',
    zone: 'port_town', kind: 'armor', markup: 1.2, buybackRate: 0.48,
    stock: [
      stock('sword_steel', 3, 1, 72), stock('armor_chainmail', 3, 1, 72),
      stock('shield_iron', 4, 2, 48), stock('helmet_iron', 4, 2, 48),
      stock('boots_swift', 3, 1, 96), stock('harpoon', 4, 2, 48)
    ],
    specials: ['boots_swift']
  });
  SHOPS.shop_port_food = shop({
    id: 'shop_port_food', name: '珍珠港魚市場', npcId: 'npc_fishmonger',
    zone: 'port_town', kind: 'food', markup: 1.05, buybackRate: 0.6,
    stock: [
      stock('food_grilled_fish', 25, 15, 6), stock('food_sashimi', 12, 8, 6),
      stock('food_crab_soup', 10, 6, 8), stock('food_bread', 20, 10, 8),
      stock('drink_lemonade', 20, 12, 6)
    ],
    specials: ['food_sashimi']
  });
  SHOPS.shop_capital_magic = shop({
    id: 'shop_capital_magic', name: '奧術用品店', npcId: 'npc_magic_merchant',
    zone: 'capital_aurelia', kind: 'magic', markup: 1.35, buybackRate: 0.5,
    stock: [
      stock('staff_arcane', 3, 1, 96), stock('wand_fire', 4, 2, 72),
      stock('robe_mage', 3, 1, 96), stock('scroll_fireball', 8, 4, 48),
      stock('scroll_teleport', 5, 2, 72), stock('potion_mp_large', 8, 4, 24),
      stock('crystal_arcane', 6, 2, 96)
    ],
    specials: ['scroll_teleport']
  });
  SHOPS.shop_capital_smith = shop({
    id: 'shop_capital_smith', name: '王家鍛造坊', npcId: 'npc_knight_commander',
    zone: 'capital_aurelia', kind: 'weapon', markup: 1.4, buybackRate: 0.5,
    stock: [
      stock('sword_mithril', 2, 1, 168), stock('armor_plate', 2, 1, 168),
      stock('shield_tower', 3, 1, 96), stock('lance_knight', 3, 1, 96),
      stock('helmet_royal', 2, 1, 168)
    ],
    specials: ['sword_mithril']
  });
  SHOPS.shop_capital_gem = shop({
    id: 'shop_capital_gem', name: '奧雷利亞珠寶行', npcId: 'npc_jeweler',
    zone: 'capital_aurelia', kind: 'gem', markup: 1.5, buybackRate: 0.7,
    stock: [
      stock('gem_ruby', 4, 1, 168), stock('gem_sapphire', 4, 1, 168),
      stock('gem_emerald', 3, 1, 168), stock('ring_strength', 2, 1, 168),
      stock('amulet_wisdom', 2, 1, 168)
    ],
    specials: ['ring_strength']
  });
  SHOPS.shop_capital_alchemy = shop({
    id: 'shop_capital_alchemy', name: '皇家煉金院', npcId: 'npc_archmage',
    zone: 'capital_aurelia', kind: 'potion', markup: 1.25, buybackRate: 0.55,
    stock: [
      stock('potion_hp_large', 10, 5, 24), stock('potion_mp_large', 10, 5, 24),
      stock('elixir_strength', 5, 2, 72), stock('elixir_swiftness', 5, 2, 72),
      stock('phoenix_down', 3, 1, 168), stock('antidote', 15, 8, 24)
    ],
    specials: ['phoenix_down']
  });
  SHOPS.shop_mountain_smith = shop({
    id: 'shop_mountain_smith', name: '鐵峰鍛造坊', npcId: 'npc_dwarf_forgemaster',
    zone: 'mountain_town', kind: 'weapon', markup: 1.2, buybackRate: 0.5,
    stock: [
      stock('axe_dwarven', 3, 1, 96), stock('hammer_war', 3, 1, 96),
      stock('armor_dwarven', 2, 1, 168), stock('pickaxe_mithril', 4, 2, 72),
      stock('ore_iron', 30, 15, 24), stock('ore_gold', 8, 3, 72)
    ],
    specials: ['axe_dwarven']
  });
  SHOPS.shop_mountain_general = shop({
    id: 'shop_mountain_general', name: '礦工補給站', npcId: 'npc_miner_chief',
    zone: 'mountain_town', kind: 'general', markup: 1.18, buybackRate: 0.52,
    stock: [
      stock('potion_hp_medium', 12, 6, 12), stock('food_stew', 18, 10, 8),
      stock('torch', 25, 15, 12), stock('dynamite', 6, 3, 72),
      stock('rope', 10, 5, 48), stock('lantern', 6, 3, 72)
    ],
    specials: ['dynamite']
  });
  SHOPS.shop_swamp_witch = shop({
    id: 'shop_swamp_witch', name: '女巫小屋', npcId: 'npc_witch_mirella',
    zone: 'swamp_mist', kind: 'magic', markup: 1.45, buybackRate: 0.45,
    stock: [
      stock('potion_poison', 8, 4, 48), stock('elixir_shadow', 3, 1, 120),
      stock('herb_poison', 15, 8, 24), stock('mushroom_glow', 12, 6, 36),
      stock('scroll_curse', 4, 2, 96)
    ],
    specials: ['elixir_shadow']
  });

  RPG.SHOP_IDS = Object.keys(SHOPS);
  RPG.getShop = function (shopId) {
    if (shopId && typeof shopId === 'object') return SHOPS[shopId.id] || shopId;
    return SHOPS[shopId] || null;
  };
  RPG.shopsInZone = function (zoneId) {
    return RPG.SHOP_IDS.filter(function (id) { return SHOPS[id].zone === zoneId; })
      .map(function (id) { return SHOPS[id]; });
  };
  RPG.shopForNpc = function (npcId) {
    for (var i = 0; i < RPG.SHOP_IDS.length; i++) {
      if (SHOPS[RPG.SHOP_IDS[i]].npcId === npcId) return SHOPS[RPG.SHOP_IDS[i]];
    }
    return null;
  };

  /* ---------------- 世界事件定義 ---------------- */

  function worldEvent(def) {
    return mergeDefaults(def, {
      icon: '✨', weight: 10, durationHours: 6, zoneTypes: ['town', 'wilderness'],
      phases: null, weathers: null, minDay: 1,
      effects: {}, announce: ''
    });
  }
  var WORLD_EVENTS = RPG.WORLD_EVENTS = [
    worldEvent({
      id: 'caravan_arrival', name: '商隊到訪', icon: '🐪', weight: 14,
      durationHours: 12, zoneTypes: ['town'],
      effects: { shopDiscount: 0.15, spawnMult: 0.9 },
      announce: '一支商隊抵達城鎮，商店祭出限時折扣！'
    }),
    worldEvent({
      id: 'monster_siege_warning', name: '怪物攻城預警', icon: '⚠️', weight: 6,
      durationHours: 8, zoneTypes: ['town', 'wilderness'],
      effects: { spawnMult: 1.6, shopMarkupBonus: 0.1 },
      announce: '斥候回報怪物群正在聚集，野外變得更加危險！'
    }),
    worldEvent({
      id: 'meteor_shower', name: '流星雨', icon: '☄️', weight: 8,
      durationHours: 4, zoneTypes: ['wilderness'], phases: ['night'],
      effects: { gatherMult: 1.5, arcaneBonus: 1.2, rareSpawnBonus: 0.1 },
      announce: '流星劃破夜空，許個願吧——魔力也隨之充盈。'
    }),
    worldEvent({
      id: 'harvest_festival', name: '豐收祭', icon: '🎉', weight: 7,
      durationHours: 24, zoneTypes: ['town'],
      effects: { innDiscount: 0.5, shopDiscount: 0.1, moraleBonus: 1 },
      announce: '豐收祭開幕！旅店半價，街上滿是歡笑與美食香氣。'
    }),
    worldEvent({
      id: 'wandering_merchant', name: '流浪商人', icon: '🧳', weight: 10,
      durationHours: 6, zoneTypes: ['wilderness'],
      effects: { shopDiscount: 0.2, rareStock: true },
      announce: '一位神秘的流浪商人在路邊擺起了攤位。'
    }),
    worldEvent({
      id: 'mana_surge', name: '魔力潮汐', icon: '🔮', weight: 8,
      durationHours: 6, zoneTypes: ['wilderness', 'dungeon'],
      effects: { arcaneBonus: 1.3, spawnMult: 1.2 },
      announce: '魔力潮汐湧動，法術威力大增，魔物也躁動不安。'
    }),
    worldEvent({
      id: 'golden_rain', name: '金雨傳說', icon: '🌟', weight: 3,
      durationHours: 3, zoneTypes: ['wilderness'],
      effects: { goldMult: 2, gatherMult: 1.3 },
      announce: '傳說中的金雨降臨！打倒怪物獲得的金幣翻倍。'
    }),
    worldEvent({
      id: 'fog_of_omens', name: '不祥之霧', icon: '🌫️', weight: 6,
      durationHours: 8, zoneTypes: ['wilderness'],
      effects: { spawnMult: 1.3, ambushBonus: 0.15, visibilityMod: -0.3 },
      announce: '不祥的霧氣瀰漫大地，亡靈的低語在耳邊迴盪。'
    }),
    worldEvent({
      id: 'knight_patrol', name: '騎士巡邏', icon: '🛡️', weight: 9,
      durationHours: 10, zoneTypes: ['wilderness', 'town'],
      effects: { spawnMult: 0.6, safeTravel: true },
      announce: '王家騎士團正在巡邏，道路暫時安全了許多。'
    }),
    worldEvent({
      id: 'herb_bloom', name: '藥草大綻放', icon: '🌸', weight: 9,
      durationHours: 12, zoneTypes: ['wilderness'], phases: ['dawn', 'day'],
      effects: { gatherMult: 2, herbBonus: true },
      announce: '藥草在陽光下大片綻放，採集收穫翻倍！'
    }),
    worldEvent({
      id: 'dragon_shadow', name: '龍影掠空', icon: '🐉', weight: 4,
      durationHours: 2, zoneTypes: ['wilderness', 'town'], minDay: 3,
      effects: { spawnMult: 0.5, fearEffect: true, rareSpawnBonus: 0.05 },
      announce: '巨大的龍影掠過天際，所有生物都屏住了呼吸。'
    }),
    worldEvent({
      id: 'aurora_blessing', name: '極光祝福', icon: '🌌', weight: 5,
      durationHours: 5, zoneTypes: ['wilderness'], phases: ['night'],
      weathers: ['aurora', 'clear', 'snow'],
      effects: { expMult: 1.5, gatherMult: 1.4, arcaneBonus: 1.2 },
      announce: '極光灑下祝福，經驗值獲得量提升！'
    }),
    worldEvent({
      id: 'blacksmith_fair', name: '鍛造博覽會', icon: '🔨', weight: 6,
      durationHours: 24, zoneTypes: ['town'],
      effects: { shopDiscount: 0.2, repairDiscount: 0.5 },
      announce: '鍛造博覽會開幕，武器防具全面特價！'
    }),
    worldEvent({
      id: 'plague_rumor', name: '疫病傳聞', icon: '🤒', weight: 4,
      durationHours: 18, zoneTypes: ['town'],
      effects: { shopMarkupBonus: 0.15, potionDemand: true },
      announce: '疫病傳聞四起，藥水價格水漲船高。'
    })
  ];
  RPG.getWorldEvent = function (eventId) {
    for (var i = 0; i < WORLD_EVENTS.length; i++) {
      if (WORLD_EVENTS[i].id === eventId) return WORLD_EVENTS[i];
    }
    return null;
  };

  /* ---------------- 時鐘 / 日夜 ---------------- */

  var MINUTES_PER_DAY = 1440;
  RPG.MINUTES_PER_DAY = MINUTES_PER_DAY;

  /* startMinutes 可為當日分鐘 (0..1439) 或絕對分鐘（自動換算天數）。 */
  RPG.createClock = function (startMinutes) {
    var total = isNum(startMinutes) ? Math.floor(startMinutes) : 480;
    if (total < 0) total = 0;
    var day = 1 + Math.floor(total / MINUTES_PER_DAY);
    var minutes = total % MINUTES_PER_DAY;
    return { day: day, minutes: minutes };
  };
  function normalizeClock(clock) {
    if (!clock || typeof clock !== 'object') return RPG.createClock(480);
    if (!isNum(clock.day) || clock.day < 1) clock.day = 1;
    if (!isNum(clock.minutes)) clock.minutes = 480;
    while (clock.minutes >= MINUTES_PER_DAY) {
      clock.minutes -= MINUTES_PER_DAY;
      clock.day += 1;
    }
    while (clock.minutes < 0) {
      clock.minutes += MINUTES_PER_DAY;
      clock.day = Math.max(1, clock.day - 1);
    }
    clock.day = Math.floor(clock.day);
    clock.minutes = Math.floor(clock.minutes);
    return clock;
  }
  RPG.normalizeClock = normalizeClock;

  /* 時段邊界（分鐘）：黎明 5:00、日間 7:00、黃昏 17:00、夜晚 19:00。 */
  var PHASE_BOUNDS = [
    { phase: 'night', from: 0 }, { phase: 'dawn', from: 300 },
    { phase: 'day', from: 420 }, { phase: 'dusk', from: 1020 },
    { phase: 'night', from: 1140 }
  ];
  var PHASE_NAMES = { dawn: '黎明', day: '白天', dusk: '黃昏', night: '夜晚' };
  var PHASE_ICONS = { dawn: '🌅', day: '☀️', dusk: '🌇', night: '🌙' };
  RPG.PHASE_NAMES = PHASE_NAMES;
  RPG.PHASE_ICONS = PHASE_ICONS;

  RPG.clockPhase = function (clock) {
    var c = normalizeClock(clone(clock || {}));
    var phase = 'night';
    for (var i = 0; i < PHASE_BOUNDS.length; i++) {
      if (c.minutes >= PHASE_BOUNDS[i].from) phase = PHASE_BOUNDS[i].phase;
    }
    return phase;
  };
  RPG.isNight = function (clock) {
    var p = RPG.clockPhase(clock);
    return p === 'night';
  };
  RPG.isDaytime = function (clock) {
    var p = RPG.clockPhase(clock);
    return p === 'day' || p === 'dawn';
  };
  RPG.phaseName = function (clock) { return PHASE_NAMES[RPG.clockPhase(clock)]; };

  /* 光照強度 0..1：關鍵幀 + smoothstep 插值的平滑曲線。 */
  var LIGHT_KEYS = [
    [0, 0.08], [240, 0.08], [300, 0.25], [360, 0.55], [420, 0.85],
    [540, 1], [960, 1], [1020, 0.8], [1080, 0.5], [1140, 0.22],
    [1200, 0.1], [1440, 0.08]
  ];
  RPG.lightLevel = function (clock) {
    var c = normalizeClock(clone(clock || {}));
    var m = c.minutes;
    for (var i = 0; i < LIGHT_KEYS.length - 1; i++) {
      var a = LIGHT_KEYS[i], b = LIGHT_KEYS[i + 1];
      if (m >= a[0] && m <= b[0]) {
        var t = b[0] === a[0] ? 0 : (m - a[0]) / (b[0] - a[0]);
        return clamp(lerp(a[1], b[1], smoothstep(t)), 0, 1);
      }
    }
    return 0.08;
  };
  /* 結合天氣的光照：渲染器直接用這個值調暗畫面。 */
  RPG.effectiveLight = function (clock, weatherId) {
    var base = RPG.lightLevel(clock);
    var mod = RPG.weatherEffects(weatherId).lightMod || 0;
    return clamp(base + mod, 0.03, 1);
  };
  /* 視野半徑（格）：光照 × 天氣能見度，夾在 [2, 14]。 */
  RPG.visibilityRadius = function (clock, weatherId) {
    var light = RPG.effectiveLight(clock, weatherId);
    var vis = RPG.weatherEffects(weatherId).visibility;
    return clamp(Math.round(2 + 12 * light * vis), 2, 14);
  };

  RPG.formatClock = function (clock) {
    var c = normalizeClock(clone(clock || {}));
    var hh = Math.floor(c.minutes / 60);
    var mm = c.minutes % 60;
    return '第' + c.day + '天 ' + pad2(hh) + ':' + pad2(mm);
  };
  RPG.formatClockFull = function (clock) {
    var c = normalizeClock(clone(clock || {}));
    return RPG.formatClock(c) + '（' + PHASE_ICONS[RPG.clockPhase(c)] +
      PHASE_NAMES[RPG.clockPhase(c)] + '）';
  };
  RPG.clockToAbsolute = function (clock) {
    var c = normalizeClock(clone(clock || {}));
    return (c.day - 1) * MINUTES_PER_DAY + c.minutes;
  };
  RPG.absoluteToClock = function (absoluteMinutes) {
    return RPG.createClock(absoluteMinutes);
  };

  /* 推進時鐘，回傳事件陣列：時段變化、跨日、整點。
     大步進（例如睡 8 小時）會依序產生所有中間事件。 */
  RPG.advanceClock = function (clock, minutes) {
    var events = [];
    if (!clock || typeof clock !== 'object') return events;
    normalizeClock(clock);
    var step = isNum(minutes) ? Math.floor(minutes) : 0;
    if (step <= 0) return events;
    var remaining = step;
    var guard = 0;
    while (remaining > 0 && guard < 10000) {
      guard++;
      var phaseBefore = RPG.clockPhase(clock);
      var dayBefore = clock.day;
      /* 下一個「有趣的時間點」：整點或時段邊界或跨日，取最近者。 */
      var nextHour = (Math.floor(clock.minutes / 60) + 1) * 60;
      var nextBound = MINUTES_PER_DAY;
      for (var i = 0; i < PHASE_BOUNDS.length; i++) {
        var b = PHASE_BOUNDS[i].from;
        if (b > clock.minutes && b < nextBound) nextBound = b;
      }
      var nextPoint = Math.min(nextHour, nextBound, MINUTES_PER_DAY);
      var delta = Math.min(remaining, nextPoint - clock.minutes);
      if (delta <= 0) delta = Math.min(remaining, 1);
      clock.minutes += delta;
      remaining -= delta;
      if (clock.minutes >= MINUTES_PER_DAY) {
        clock.minutes -= MINUTES_PER_DAY;
        clock.day += 1;
        events.push({ type: 'day', day: clock.day, minutes: clock.minutes });
      }
      var phaseAfter = RPG.clockPhase(clock);
      if (phaseAfter !== phaseBefore) {
        events.push({
          type: 'phase', from: phaseBefore, to: phaseAfter,
          day: clock.day, minutes: clock.minutes,
          name: PHASE_NAMES[phaseAfter]
        });
      }
      if (clock.minutes % 60 === 0 && delta > 0) {
        events.push({
          type: 'hour', day: clock.day, minutes: clock.minutes,
          hour: Math.floor(clock.minutes / 60)
        });
      }
      if (clock.day !== dayBefore && phaseAfter === phaseBefore) {
        /* 跨日但時段相同（深夜睡到深夜）已由 day 事件表達。 */
      }
    }
    normalizeClock(clock);
    return events;
  };

  /* 距離下一個指定時段還剩幾分鐘（例如「距離天亮」）。 */
  RPG.minutesUntilPhase = function (clock, targetPhase) {
    var c = normalizeClock(clone(clock || {}));
    if (RPG.clockPhase(c) === targetPhase) return 0;
    for (var m = 1; m <= MINUTES_PER_DAY; m++) {
      var probe = { day: c.day, minutes: (c.minutes + m) % MINUTES_PER_DAY };
      if (RPG.clockPhase(probe) === targetPhase) return m;
    }
    return MINUTES_PER_DAY;
  };
  RPG.minutesUntilDawn = function (clock) {
    return RPG.minutesUntilPhase(clock, 'dawn');
  };
  RPG.minutesUntilNight = function (clock) {
    return RPG.minutesUntilPhase(clock, 'night');
  };

  /* 季節與月相：以 30 天為一個月、12 個月為一年（示意曆法）。 */
  var SEASONS = [
    { id: 'spring', name: '春季', icon: '🌸' },
    { id: 'summer', name: '夏季', icon: '☀️' },
    { id: 'autumn', name: '秋季', icon: '🍂' },
    { id: 'winter', name: '冬季', icon: '❄️' }
  ];
  RPG.SEASONS = SEASONS;
  RPG.calendarDate = function (clock) {
    var c = normalizeClock(clone(clock || {}));
    var dayOfYear = (c.day - 1) % 360;
    var year = 1 + Math.floor((c.day - 1) / 360);
    var month = 1 + Math.floor(dayOfYear / 30);
    var dayOfMonth = 1 + (dayOfYear % 30);
    var season = SEASONS[Math.floor((month - 1) / 3) % 4];
    return {
      year: year, month: month, day: dayOfMonth, season: season.id,
      seasonName: season.name, seasonIcon: season.icon,
      text: '第' + year + '年 ' + month + '月' + dayOfMonth + '日（' +
        season.name + '）'
    };
  };
  var MOON_PHASES = ['新月', '眉月', '上弦月', '盈凸月', '滿月',
                     '虧凸月', '下弦月', '殘月'];
  RPG.moonPhase = function (clock) {
    var c = normalizeClock(clone(clock || {}));
    var cycle = ((c.day - 1) % 30) / 30; /* 0..1 */
    var idx = Math.floor(cycle * 8) % 8;
    var illumination = 0.5 - 0.5 * Math.cos(cycle * Math.PI * 2);
    return {
      index: idx, name: MOON_PHASES[idx],
      illumination: Math.round(illumination * 100) / 100,
      isFullMoon: idx === 4,
      spawnBonus: idx === 4 ? 1.25 : 1
    };
  };

  /* ---------------- 天氣邏輯 ---------------- */

  function allowedWeathers(zone) {
    var z = RPG.getZone(zone);
    var list = (z && z.weatherTypes && z.weatherTypes.length)
      ? z.weatherTypes.slice() : ['clear', 'cloudy'];
    return list.filter(function (id) { return !!WEATHERS[id]; });
  }
  RPG.allowedWeathers = allowedWeathers;

  /* 馬可夫轉移：依目前天氣的轉移表加權，並與區域允許清單取交集。
     交集為空（例如地城只有一種天氣）時退回允許清單均勻抽選；
     目前天氣不在允許清單時直接從允許清單抽。 */
  RPG.rollWeather = function (zone, rng, current) {
    var random = normalizeRng(rng, hashSeed('weather', zone && zone.id || zone));
    var allowed = allowedWeathers(zone);
    if (!allowed.length) return 'clear';
    if (allowed.length === 1) return allowed[0];
    var table = WEATHER_TRANSITIONS[current] || null;
    var candidates = [];
    var i, id;
    if (table && allowed.indexOf(current) >= 0) {
      for (i = 0; i < allowed.length; i++) {
        id = allowed[i];
        var w = table[id];
        if (isNum(w) && w > 0) candidates.push({ id: id, weight: w });
      }
    }
    if (!candidates.length) {
      /* 無轉移資訊：偏好晴朗/多雲，其餘均勻。 */
      for (i = 0; i < allowed.length; i++) {
        id = allowed[i];
        var base = id === 'clear' ? 40 : id === 'cloudy' ? 30 : 10;
        if (id === current) base += 15;
        candidates.push({ id: id, weight: base });
      }
    }
    var picked = weightedPick(random, candidates);
    return picked ? picked.id : allowed[0];
  };

  /* 未來 N 小時天氣預報（模擬馬可夫鏈，不改變世界狀態）。 */
  RPG.forecastWeather = function (zone, current, hours, rng) {
    var random = normalizeRng(rng, hashSeed('forecast', zone && zone.id || zone, current));
    var n = clampInt(hours == null ? 6 : hours, 1, 72);
    var out = [];
    var cur = current || 'clear';
    for (var i = 0; i < n; i++) {
      cur = RPG.rollWeather(zone, random, cur);
      out.push({
        hourOffset: i + 1, weatherId: cur,
        name: WEATHERS[cur].name, icon: WEATHERS[cur].icon
      });
    }
    return out;
  };
  /* 某天氣在區域的長期佔比估計（跑馬可夫鏈取樣，示意）。 */
  RPG.weatherDistribution = function (zone, samples, rng) {
    var random = normalizeRng(rng, hashSeed('dist', zone && zone.id || zone));
    var n = clampInt(samples == null ? 2000 : samples, 10, 20000);
    var counts = {};
    var cur = allowedWeathers(zone)[0] || 'clear';
    for (var i = 0; i < n; i++) {
      cur = RPG.rollWeather(zone, random, cur);
      counts[cur] = (counts[cur] || 0) + 1;
    }
    var out = {};
    for (var k in counts) out[k] = Math.round(counts[k] / n * 1000) / 1000;
    return out;
  };
  /* 天氣對移動速度的綜合乘數（含事件加成由呼叫端疊加）。 */
  RPG.travelSpeedMult = function (weatherId, clock) {
    var eff = RPG.weatherEffects(weatherId);
    var mult = eff.moveSpeedMult;
    if (clock && RPG.isNight(clock)) mult *= 0.9;
    return Math.round(mult * 1000) / 1000;
  };

  /* ---------------- 區域圖（連通 / 距離 / 快速旅行） ---------------- */

  /* 鄰接表：connections 視為雙向（即使資料只寫一邊也補上反向邊），
     避免單向資料錯誤造成玩家被困。 */
  var adjacencyCache = null;
  function adjacency() {
    if (adjacencyCache) return adjacencyCache;
    var adj = {};
    RPG.ZONE_IDS.forEach(function (id) { adj[id] = {}; });
    RPG.ZONE_IDS.forEach(function (id) {
      ZONES[id].connections.forEach(function (c) {
        if (!ZONES[c.to]) return;
        adj[id][c.to] = true;
        adj[c.to][id] = true;
      });
    });
    adjacencyCache = adj;
    return adj;
  }
  RPG.zoneNeighbors = function (zoneId) {
    var adj = adjacency();
    if (!adj[zoneId]) return [];
    return Object.keys(adj[zoneId]).sort();
  };
  /* BFS 最短路徑（區域跳數）。回傳 zoneId 陣列（含起訖）或 null。 */
  RPG.zonePath = function (fromZone, toZone) {
    if (!ZONES[fromZone] || !ZONES[toZone]) return null;
    if (fromZone === toZone) return [fromZone];
    var adj = adjacency();
    var prev = {};
    var visited = {};
    var queue = [fromZone];
    visited[fromZone] = true;
    while (queue.length) {
      var cur = queue.shift();
      var neighbors = Object.keys(adj[cur] || {});
      for (var i = 0; i < neighbors.length; i++) {
        var nb = neighbors[i];
        if (visited[nb]) continue;
        visited[nb] = true;
        prev[nb] = cur;
        if (nb === toZone) {
          var path = [toZone];
          var step = toZone;
          while (prev[step]) { step = prev[step]; path.unshift(step); }
          return path;
        }
        queue.push(nb);
      }
    }
    return null;
  };
  /* 區域距離 = BFS 跳數；同區 0，不通或不存在回傳 null。 */
  RPG.zoneDistance = function (fromZone, toZone) {
    var path = RPG.zonePath(fromZone, toZone);
    return path ? path.length - 1 : null;
  };
  /* 加權旅行成本：每跳依目的地危險度與等級加價。 */
  RPG.travelRouteCost = function (fromZone, toZone) {
    var path = RPG.zonePath(fromZone, toZone);
    if (!path) return null;
    var cost = 0;
    for (var i = 1; i < path.length; i++) {
      var z = ZONES[path[i]];
      cost += 20 + z.danger * 8 + z.levelRange[0] * 2;
    }
    return { path: path, hops: path.length - 1, gold: cost };
  };
  /* 快速旅行費用：基礎費 + 每跳費用；同區免費，不通回傳 null。 */
  RPG.fastTravelCost = function (fromZone, toZone) {
    if (fromZone === toZone) return ZONES[fromZone] ? 0 : null;
    var route = RPG.travelRouteCost(fromZone, toZone);
    if (!route) return null;
    return 30 + route.gold;
  };
  /* 步行旅行時間（分鐘）：每跳 45 分鐘，天氣與夜晚拖慢。 */
  RPG.travelTimeMinutes = function (fromZone, toZone, options) {
    var opts = options || {};
    var dist = RPG.zoneDistance(fromZone, toZone);
    if (dist === null) return null;
    if (dist === 0) return 0;
    var speed = RPG.travelSpeedMult(opts.weatherId || 'clear', opts.clock);
    return Math.ceil(dist * 45 / Math.max(0.2, speed));
  };
  RPG.canFastTravel = function (worldState, fromZone, toZone) {
    if (!ZONES[fromZone] || !ZONES[toZone]) {
      return { ok: false, reason: '未知區域' };
    }
    if (fromZone === toZone) return { ok: false, reason: '已在此區域' };
    var cost = RPG.fastTravelCost(fromZone, toZone);
    if (cost === null) return { ok: false, reason: '無路可達' };
    if (worldState && worldState.discovered &&
        !worldState.discovered[toZone]) {
      return { ok: false, reason: '尚未發現目的地，無法快速旅行' };
    }
    return { ok: true, cost: cost, path: RPG.zonePath(fromZone, toZone) };
  };
  RPG.discoverZone = function (worldState, zoneId) {
    if (!worldState || !ZONES[zoneId]) return false;
    if (!worldState.discovered) worldState.discovered = {};
    if (worldState.discovered[zoneId]) return false;
    worldState.discovered[zoneId] = true;
    if (Array.isArray(worldState.events)) {
      worldState.events.push({
        type: 'discover', zoneId: zoneId, name: ZONES[zoneId].name,
        at: worldState.clock ? RPG.formatClock(worldState.clock) : null
      });
    }
    return true;
  };
  RPG.isDiscovered = function (worldState, zoneId) {
    return !!(worldState && worldState.discovered &&
      worldState.discovered[zoneId]);
  };
  RPG.discoveredCount = function (worldState) {
    if (!worldState || !worldState.discovered) return 0;
    return Object.keys(worldState.discovered)
      .filter(function (id) { return ZONES[id] && worldState.discovered[id]; })
      .length;
  };
  /* 從某區出發、跳數上限內可達的所有區域（依距離排序）。 */
  RPG.reachableZones = function (fromZone, maxHops) {
    if (!ZONES[fromZone]) return [];
    var limit = maxHops == null ? 99 : maxHops;
    var adj = adjacency();
    var dist = {};
    dist[fromZone] = 0;
    var queue = [fromZone];
    while (queue.length) {
      var cur = queue.shift();
      if (dist[cur] >= limit) continue;
      Object.keys(adj[cur] || {}).forEach(function (nb) {
        if (dist[nb] === undefined) {
          dist[nb] = dist[cur] + 1;
          queue.push(nb);
        }
      });
    }
    return Object.keys(dist).map(function (id) {
      return { zoneId: id, name: ZONES[id].name, hops: dist[id] };
    }).sort(function (a, b) { return a.hops - b.hops; });
  };
  /* 依玩家等級推薦的區域（等級區間涵蓋或略高於玩家）。 */
  RPG.recommendedZones = function (playerLevel, worldState) {
    var lv = clampInt(playerLevel || 1, 1, 99);
    return RPG.ZONE_IDS.map(function (id) {
      var z = ZONES[id];
      var fit = lv >= z.levelRange[0] && lv <= z.levelRange[1] ? 2
        : (lv < z.levelRange[0] && z.levelRange[0] - lv <= 3 ? 1 : 0);
      return {
        zoneId: id, name: z.name, icon: z.icon, type: z.type,
        levelRange: z.levelRange.slice(), fit: fit,
        discovered: worldState ? RPG.isDiscovered(worldState, id) : null
      };
    }).filter(function (r) { return r.fit > 0; })
      .sort(function (a, b) { return b.fit - a.fit || a.levelRange[0] - b.levelRange[0]; });
  };
  RPG.zoneDangerRating = function (zoneId) {
    var z = RPG.getZone(zoneId);
    if (!z) return { level: 0, label: '未知', stars: '' };
    var labels = ['安全', '低', '中低', '中', '中高', '高', '很高',
                  '極高', '致命', '傳說級'];
    var lv = clampInt(z.danger, 0, 9);
    var stars = '';
    for (var i = 0; i < Math.ceil(lv / 2); i++) stars += '★';
    return { level: lv, label: labels[lv], stars: stars || '—' };
  };
  /* 區域建議等級中位數，供遭遇/掉落縮放。 */
  RPG.zoneMidLevel = function (zoneId) {
    var z = RPG.getZone(zoneId);
    if (!z) return 1;
    return Math.round((z.levelRange[0] + z.levelRange[1]) / 2);
  };

  /* ---------------- 程序化地圖生成 ---------------- */

  /* Value noise：格點隨機值 + smoothstep 雙線性插值，可重現。 */
  function makeValueNoise(rng, gridW, gridH) {
    var grid = [];
    for (var y = 0; y < gridH; y++) {
      var row = [];
      for (var x = 0; x < gridW; x++) row.push(rng());
      grid.push(row);
    }
    return function (nx, ny) {
      var gx = clamp(nx, 0, 0.9999) * (gridW - 1);
      var gy = clamp(ny, 0, 0.9999) * (gridH - 1);
      var x0 = Math.floor(gx), y0 = Math.floor(gy);
      var x1 = Math.min(gridW - 1, x0 + 1);
      var y1 = Math.min(gridH - 1, y0 + 1);
      var tx = smoothstep(gx - x0), ty = smoothstep(gy - y0);
      var top = lerp(grid[y0][x0], grid[y0][x1], tx);
      var bottom = lerp(grid[y1][x0], grid[y1][x1], tx);
      return lerp(top, bottom, ty);
    };
  }
  /* fBm：多層八度噪聲疊加，產生自然地形起伏。 */
  function makeFbm(rng, octaves) {
    var layers = [];
    var amp = 1, totalAmp = 0;
    for (var i = 0; i < octaves; i++) {
      var cells = 3 * Math.pow(2, i);
      layers.push({ noise: makeValueNoise(rng, cells + 1, cells + 1), amp: amp });
      totalAmp += amp;
      amp *= 0.5;
    }
    return function (nx, ny) {
      var sum = 0;
      for (var j = 0; j < layers.length; j++) {
        sum += layers[j].noise(nx, ny) * layers[j].amp;
      }
      return sum / totalAmp;
    };
  }

  function blankTiles(w, h, fill) {
    var tiles = [];
    for (var y = 0; y < h; y++) {
      var row = [];
      for (var x = 0; x < w; x++) row.push(fill);
      tiles.push(row);
    }
    return tiles;
  }
  function inBounds(map, x, y) {
    return x >= 0 && y >= 0 && x < map.w && y < map.h;
  }
  function tileAtRaw(tiles, w, h, x, y) {
    if (x < 0 || y < 0 || x >= w || y >= h) return TILE.WALL;
    return tiles[y][x];
  }
  function setTile(tiles, w, h, x, y, code) {
    if (x < 0 || y < 0 || x >= w || y >= h) return;
    tiles[y][x] = code;
  }

  /* 多數決平滑：消除噪聲產生的孤立像素，讓地形連成片。 */
  function smoothTiles(tiles, w, h, passes) {
    for (var p = 0; p < passes; p++) {
      var next = blankTiles(w, h, TILE.GRASS);
      for (var y = 0; y < h; y++) {
        for (var x = 0; x < w; x++) {
          var counts = {};
          var best = tiles[y][x], bestCount = 0;
          for (var dy = -1; dy <= 1; dy++) {
            for (var dx = -1; dx <= 1; dx++) {
              var c = tileAtRaw(tiles, w, h, x + dx, y + dy);
              counts[c] = (counts[c] || 0) + 1;
              if (counts[c] > bestCount) { bestCount = counts[c]; best = c; }
            }
          }
          /* 只有明顯多數（>=6/9）才改，避免抹掉河流等細節。 */
          next[y][x] = bestCount >= 6 ? best : tiles[y][x];
        }
      }
      for (var yy = 0; yy < h; yy++) {
        for (var xx = 0; xx < w; xx++) tiles[yy][xx] = next[yy][xx];
      }
    }
  }

  /* 生態域著色規則：依高度/濕度噪聲把每格映射成地磚。 */
  var BIOME_PAINTERS = {
    plains: function (elev, moist, rng) {
      if (elev < 0.30) return TILE.WATER;
      if (elev > 0.86) return TILE.ROCK;
      if (moist > 0.68 && elev > 0.45) return TILE.FOREST;
      if (moist > 0.55 && rng() < 0.25) return TILE.FLOWER;
      return TILE.GRASS;
    },
    forest: function (elev, moist, rng) {
      if (elev < 0.28) return TILE.WATER;
      if (elev > 0.88) return TILE.ROCK;
      if (moist > 0.38) return TILE.FOREST;
      if (rng() < 0.12) return TILE.FLOWER;
      return TILE.GRASS;
    },
    swamp: function (elev, moist) {
      if (elev < 0.38) return TILE.WATER;
      if (elev < 0.62 || moist > 0.55) return TILE.SWAMP;
      if (moist > 0.35) return TILE.FOREST;
      return TILE.GRASS;
    },
    desert: function (elev, moist, rng) {
      if (elev > 0.88) return TILE.ROCK;
      if (elev < 0.22 && moist > 0.72) return TILE.WATER; /* 綠洲 */
      if (moist > 0.78 && elev < 0.4) return TILE.GRASS;
      if (rng() < 0.03) return TILE.ROCK;
      return TILE.SAND;
    },
    snow: function (elev, moist) {
      if (elev < 0.26) return TILE.WATER;
      if (elev > 0.80) return TILE.MOUNTAIN;
      if (moist > 0.66 && elev > 0.4) return TILE.FOREST;
      return TILE.SNOW;
    },
    volcano: function (elev, moist, rng) {
      if (elev < 0.34) return TILE.LAVA;
      if (elev > 0.82) return TILE.MOUNTAIN;
      if (rng() < 0.10) return TILE.ROCK;
      if (moist > 0.75) return TILE.GRASS;
      return TILE.SAND;
    },
    coast: function (elev, moist, rng, nx, ny) {
      /* 海岸：地圖南側為海，高度隨 ny 遞減。 */
      var shore = elev + (0.5 - ny) * 0.55;
      if (shore < 0.34) return TILE.WATER;
      if (shore < 0.46) return TILE.SAND;
      if (moist > 0.7 && shore > 0.6) return TILE.FOREST;
      if (rng() < 0.08) return TILE.FLOWER;
      return TILE.GRASS;
    },
    ruins: function (elev, moist, rng) {
      if (elev < 0.26) return TILE.WATER;
      if (elev > 0.84) return TILE.ROCK;
      if (moist > 0.62) return TILE.FOREST;
      if (rng() < 0.10) return TILE.FLOOR; /* 殘破石板路 */
      if (rng() < 0.05) return TILE.ROCK;
      return TILE.GRASS;
    },
    town: function (elev, moist, rng) {
      if (elev < 0.20) return TILE.WATER;
      if (moist > 0.72) return TILE.FOREST;
      if (rng() < 0.10) return TILE.FLOWER;
      return TILE.GRASS;
    },
    dungeon: function () { return TILE.WALL; }
  };

  /* 河流：從隨機邊緣出發的隨機漫步，向對側推進並左右擺動。 */
  function carveRiver(tiles, w, h, rng, waterCode) {
    var horizontal = rng() < 0.5;
    var x, y, steps, i;
    if (horizontal) {
      x = 0; y = rngInt(rng, 3, h - 4); steps = w;
    } else {
      x = rngInt(rng, 3, w - 4); y = 0; steps = h;
    }
    for (i = 0; i < steps; i++) {
      setTile(tiles, w, h, x, y, waterCode);
      if (rng() < 0.45) {
        setTile(tiles, w, h, x + (horizontal ? 0 : 1),
          y + (horizontal ? 1 : 0), waterCode);
      }
      if (horizontal) {
        x += 1;
        y = clampInt(y + rngInt(rng, -1, 1), 1, h - 2);
      } else {
        y += 1;
        x = clampInt(x + rngInt(rng, -1, 1), 1, w - 2);
      }
    }
  }

  /* L 形道路：先橫後直（或依 rng 先直後橫），寬度可指定。
     遇水/熔岩改鋪橋，遇山壁鑿開成路。 */
  function carveRoad(tiles, w, h, ax, ay, bx, by, rng, width, code) {
    var roadCode = code == null ? TILE.ROAD : code;
    var points = [];
    var x = ax, y = ay;
    var horizontalFirst = rng ? rng() < 0.5 : true;
    function stepTo(tx, ty) {
      while (x !== tx) { x += tx > x ? 1 : -1; points.push([x, y]); }
      while (y !== ty) { y += ty > y ? 1 : -1; points.push([x, y]); }
    }
    points.push([x, y]);
    if (horizontalFirst) { stepTo(bx, ay); stepTo(bx, by); }
    else { stepTo(ax, by); stepTo(bx, by); }
    var half = Math.floor((width || 1) / 2);
    points.forEach(function (p) {
      for (var dy = -half; dy <= half; dy++) {
        for (var dx = -half; dx <= half; dx++) {
          var px = p[0] + dx, py = p[1] + dy;
          var cur = tileAtRaw(tiles, w, h, px, py);
          if (cur === TILE.WATER || cur === TILE.LAVA) {
            setTile(tiles, w, h, px, py, TILE.BRIDGE);
          } else if (cur !== TILE.FLOOR) {
            setTile(tiles, w, h, px, py, roadCode);
          }
        }
      }
    });
    return points;
  }

  /* 建築：牆圍成的矩形 + 地板 + 朝向道路的門（地板）。 */
  function placeBuilding(tiles, w, h, cx, cy, bw, bh, rng) {
    var x0 = clampInt(cx - Math.floor(bw / 2), 1, w - bw - 1);
    var y0 = clampInt(cy - Math.floor(bh / 2), 1, h - bh - 1);
    for (var y = y0; y < y0 + bh; y++) {
      for (var x = x0; x < x0 + bw; x++) {
        var edge = x === x0 || y === y0 || x === x0 + bw - 1 || y === y0 + bh - 1;
        setTile(tiles, w, h, x, y, edge ? TILE.WALL : TILE.FLOOR);
      }
    }
    var doorX = clampInt(cx, x0 + 1, x0 + bw - 2);
    setTile(tiles, w, h, doorX, y0 + bh - 1, TILE.FLOOR);
    setTile(tiles, w, h, doorX, y0 + bh, TILE.ROAD);
    if (rng && rng() < 0.5) {
      setTile(tiles, w, h, x0, clampInt(cy, y0 + 1, y0 + bh - 2), TILE.FLOOR);
    }
    return { x: x0, y: y0, w: bw, h: bh, doorX: doorX, doorY: y0 + bh - 1 };
  }

  /* 地城：隨機房間 + L 形走廊連接，保證房間圖連通（鏈狀連接）。 */
  function generateDungeon(tiles, w, h, rng, zoneDef) {
    var rooms = [];
    var attempts = 0;
    var targetRooms = clampInt(Math.floor(w * h / 220), 6, 14);
    while (rooms.length < targetRooms && attempts < 300) {
      attempts++;
      var rw = rngInt(rng, 5, 11);
      var rh = rngInt(rng, 4, 8);
      var rx = rngInt(rng, 1, Math.max(1, w - rw - 1));
      var ry = rngInt(rng, 1, Math.max(1, h - rh - 1));
      var overlap = rooms.some(function (r) {
        return rx < r.x + r.w + 1 && rx + rw + 1 > r.x &&
               ry < r.y + r.h + 1 && ry + rh + 1 > r.y;
      });
      if (overlap) continue;
      rooms.push({ x: rx, y: ry, w: rw, h: rh,
                   cx: rx + Math.floor(rw / 2), cy: ry + Math.floor(rh / 2) });
    }
    if (!rooms.length) {
      rooms.push({ x: 2, y: 2, w: w - 4, h: h - 4,
                   cx: Math.floor(w / 2), cy: Math.floor(h / 2) });
    }
    rooms.forEach(function (r) {
      for (var y = r.y; y < r.y + r.h; y++) {
        for (var x = r.x; x < r.x + r.w; x++) {
          setTile(tiles, w, h, x, y, TILE.FLOOR);
        }
      }
    });
    /* 依中心距離排序後鏈狀連接，再加幾條捷徑走廊形成迴路。 */
    var sorted = rooms.slice().sort(function (a, b) {
      return (a.cx + a.cy) - (b.cx + b.cy);
    });
    for (var i = 1; i < sorted.length; i++) {
      carveRoad(tiles, w, h, sorted[i - 1].cx, sorted[i - 1].cy,
        sorted[i].cx, sorted[i].cy, rng, 1, TILE.FLOOR);
    }
    var extra = Math.floor(rooms.length / 3);
    for (var e = 0; e < extra; e++) {
      var a = rngPick(rng, rooms), b = rngPick(rng, rooms);
      if (a && b && a !== b) {
        carveRoad(tiles, w, h, a.cx, a.cy, b.cx, b.cy, rng, 1, TILE.FLOOR);
      }
    }
    /* 火山地城點綴熔岩池、冰窟點綴水池（只放在房間角落）。 */
    var poolCode = zoneDef.id === 'dungeon_dragon' ? TILE.LAVA
      : zoneDef.id === 'dungeon_icecave' ? TILE.WATER : null;
    if (poolCode !== null) {
      rooms.forEach(function (r) {
        if (rng() < 0.4 && r.w > 6 && r.h > 5) {
          setTile(tiles, w, h, r.x + 1, r.y + 1, poolCode);
          setTile(tiles, w, h, r.x + 2, r.y + 1, poolCode);
        }
      });
    }
    return rooms;
  }

  /* 洪水填充：從起點可達的格子集合（4 方向）。 */
  function floodFill(tiles, w, h, sx, sy) {
    var seen = {};
    if (BLOCKED_TILES[tileAtRaw(tiles, w, h, sx, sy)]) return seen;
    var queue = [[sx, sy]];
    seen[key2(sx, sy)] = true;
    var head = 0;
    while (head < queue.length) {
      var cur = queue[head++];
      var dirs = [[1, 0], [-1, 0], [0, 1], [0, -1]];
      for (var i = 0; i < 4; i++) {
        var nx = cur[0] + dirs[i][0], ny = cur[1] + dirs[i][1];
        if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
        var k = key2(nx, ny);
        if (seen[k]) continue;
        if (BLOCKED_TILES[tiles[ny][nx]]) continue;
        seen[k] = true;
        queue.push([nx, ny]);
      }
    }
    return seen;
  }

  /* 找最近的可行走格（螺旋/環狀搜尋），找不到回傳 null。 */
  function nearestWalkable(tiles, w, h, cx, cy, maxRadius) {
    var limit = maxRadius == null ? Math.max(w, h) : maxRadius;
    cx = clampInt(cx, 0, w - 1);
    cy = clampInt(cy, 0, h - 1);
    if (!BLOCKED_TILES[tiles[cy][cx]]) return { x: cx, y: cy };
    for (var r = 1; r <= limit; r++) {
      for (var dy = -r; dy <= r; dy++) {
        for (var dx = -r; dx <= r; dx++) {
          if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
          var x = cx + dx, y = cy + dy;
          if (x < 0 || y < 0 || x >= w || y >= h) continue;
          if (!BLOCKED_TILES[tiles[y][x]]) return { x: x, y: y };
        }
      }
    }
    return null;
  }

  /* 連通修復：確保每個目標（出口/POI/採集點）都與中心連通。
     不連通就鑿一條走廊過去（水上架橋、地城鋪地板、野外開路）。 */
  function repairConnectivity(tiles, w, h, center, targets, rng, isDungeon) {
    var repairs = 0;
    var seen = floodFill(tiles, w, h, center.x, center.y);
    targets.forEach(function (t) {
      var tx = clampInt(t.x, 0, w - 1);
      var ty = clampInt(t.y, 0, h - 1);
      if (BLOCKED_TILES[tiles[ty][tx]]) {
        tiles[ty][tx] = isDungeon ? TILE.FLOOR : TILE.ROAD;
        seen = floodFill(tiles, w, h, center.x, center.y);
      }
      if (!seen[key2(tx, ty)]) {
        carveRoad(tiles, w, h, center.x, center.y, tx, ty, rng, 1,
          isDungeon ? TILE.FLOOR : TILE.ROAD);
        repairs++;
        seen = floodFill(tiles, w, h, center.x, center.y);
      }
    });
    return repairs;
  }

  var DECOR_BY_TILE = {};
  DECOR_BY_TILE[TILE.GRASS] = ['grass_tuft', 'bush', 'stone_small', 'flower_patch'];
  DECOR_BY_TILE[TILE.FOREST] = ['tree_pine', 'tree_oak', 'mushroom', 'fern'];
  DECOR_BY_TILE[TILE.SAND] = ['cactus', 'shell', 'bone', 'dune_grass'];
  DECOR_BY_TILE[TILE.SNOW] = ['snowman', 'ice_crystal', 'pine_snow'];
  DECOR_BY_TILE[TILE.SWAMP] = ['reed', 'lily_pad', 'dead_tree'];
  DECOR_BY_TILE[TILE.FLOWER] = ['flower_patch', 'butterfly'];
  DECOR_BY_TILE[TILE.FLOOR] = ['torch_wall', 'crate', 'barrel', 'rubble'];
  DECOR_BY_TILE[TILE.ROAD] = ['signpost', 'lamp_post'];
  var DECOR_NAMES = {
    grass_tuft: '草叢', bush: '灌木', stone_small: '小石頭',
    flower_patch: '花叢', tree_pine: '松樹', tree_oak: '橡樹',
    mushroom: '蘑菇', fern: '蕨類', cactus: '仙人掌', shell: '貝殼',
    bone: '獸骨', dune_grass: '沙草', snowman: '雪人',
    ice_crystal: '冰晶', pine_snow: '雪松', reed: '蘆葦',
    lily_pad: '睡蓮', dead_tree: '枯木', butterfly: '蝴蝶',
    torch_wall: '壁火把', crate: '木箱', barrel: '木桶',
    rubble: '碎石堆', signpost: '路標', lamp_post: '路燈'
  };
  RPG.DECOR_NAMES = DECOR_NAMES;

  function scatterDecor(tiles, w, h, rng, density) {
    var decor = [];
    for (var y = 0; y < h; y++) {
      for (var x = 0; x < w; x++) {
        var kinds = DECOR_BY_TILE[tiles[y][x]];
        if (!kinds) continue;
        if (rng() < density) {
          decor.push({ x: x, y: y, kind: rngPick(rng, kinds) });
        }
      }
    }
    return decor;
  }

  /* 主入口：依 zoneId + seed 確定性生成地圖。
     同 seed 必得同圖（渲染/存檔/測試都依賴此性質）。 */
  RPG.generateZoneMap = function (zoneId, seed) {
    var zoneDef = RPG.getZone(zoneId);
    if (!zoneDef) return null;
    var w = zoneDef.size.w, h = zoneDef.size.h;
    var seedValue = seed == null ? 1 : seed;
    var rng = mulberry32(hashSeed('zonemap', zoneDef.id, seedValue));
    var isTown = zoneDef.type === 'town';
    var isDungeon = zoneDef.type === 'dungeon';
    var tiles = blankTiles(w, h, isDungeon ? TILE.WALL : TILE.GRASS);
    var rooms = null;
    var buildings = [];

    if (isDungeon) {
      rooms = generateDungeon(tiles, w, h, rng, zoneDef);
    } else {
      var elevNoise = makeFbm(rng, 4);
      var moistNoise = makeFbm(rng, 3);
      var painter = BIOME_PAINTERS[zoneDef.biome] || BIOME_PAINTERS.plains;
      for (var y = 0; y < h; y++) {
        for (var x = 0; x < w; x++) {
          var nx = x / Math.max(1, w - 1);
          var ny = y / Math.max(1, h - 1);
          /* 邊緣抬升，避免水域貼邊切斷出口視覺。 */
          var edge = Math.min(x, y, w - 1 - x, h - 1 - y);
          var edgeBoost = edge < 3 ? (3 - edge) * 0.06 : 0;
          var elev = clamp(elevNoise(nx, ny) + edgeBoost, 0, 1);
          var moist = moistNoise(nx, ny);
          tiles[y][x] = painter(elev, moist, rng, nx, ny);
        }
      }
      smoothTiles(tiles, w, h, 2);
      /* 河流：平原/森林/雪原一條，沼澤不加（已夠濕），沙漠火山不加。 */
      if (zoneDef.biome === 'plains' || zoneDef.biome === 'forest' ||
          zoneDef.biome === 'snow' || zoneDef.biome === 'ruins') {
        carveRiver(tiles, w, h, rng, TILE.WATER);
      }
      if (zoneDef.biome === 'volcano') carveRiver(tiles, w, h, rng, TILE.LAVA);
      /* 空地：野外隨機清出幾塊林間空地，方便刷怪/採集。 */
      if (!isTown) {
        var clearings = rngInt(rng, 2, 5);
        for (var c = 0; c < clearings; c++) {
          var ccx = rngInt(rng, 4, w - 5), ccy = rngInt(rng, 4, h - 5);
          var cr = rngInt(rng, 2, 4);
          for (var cy2 = ccy - cr; cy2 <= ccy + cr; cy2++) {
            for (var cx2 = ccx - cr; cx2 <= ccx + cr; cx2++) {
              if (euclid(cx2, cy2, ccx, ccy) <= cr &&
                  !BLOCKED_TILES[tileAtRaw(tiles, w, h, cx2, cy2)]) {
                setTile(tiles, w, h, cx2, cy2,
                  zoneDef.biome === 'desert' ? TILE.SAND
                    : zoneDef.biome === 'snow' ? TILE.SNOW : TILE.GRASS);
              }
            }
          }
        }
      }
    }

    var center = { x: Math.floor(w / 2), y: Math.floor(h / 2) };
    if (isDungeon && rooms && rooms.length) {
      /* 地城中心取最接近地圖中心的房間中心，確保站在地板上。 */
      var bestRoom = rooms[0], bestDist = Infinity;
      rooms.forEach(function (r) {
        var d = euclid(r.cx, r.cy, center.x, center.y);
        if (d < bestDist) { bestDist = d; bestRoom = r; }
      });
      center = { x: bestRoom.cx, y: bestRoom.cy };
    }
    /* 中心清出一小塊安全落點。 */
    for (var dy = -1; dy <= 1; dy++) {
      for (var dx = -1; dx <= 1; dx++) {
        var px = center.x + dx, py = center.y + dy;
        if (px < 0 || py < 0 || px >= w || py >= h) continue;
        if (BLOCKED_TILES[tiles[py][px]] || isTown) {
          tiles[py][px] = isDungeon ? TILE.FLOOR : TILE.ROAD;
        }
      }
    }

    /* 出口與 POI：座標夾進地圖，POI 保留原始定義欄位。 */
    var exits = zoneDef.connections.map(function (connDef) {
      return {
        to: connDef.to, label: connDef.label,
        x: clampInt(connDef.x, 0, w - 1),
        y: clampInt(connDef.y, 0, h - 1)
      };
    });
    var pois = zoneDef.pois.map(function (p) {
      return {
        id: p.id, name: p.name, kind: p.kind,
        x: clampInt(p.x, 0, w - 1), y: clampInt(p.y, 0, h - 1)
      };
    });
    var gatherNodes = zoneDef.gatherNodes.map(function (g, idx) {
      return {
        id: zoneDef.id + '_gather_' + idx, kind: g.kind, itemId: g.itemId,
        x: clampInt(g.x, 0, w - 1), y: clampInt(g.y, 0, h - 1),
        respawnSec: g.respawnSec
      };
    });

    if (isTown) {
      /* 城鎮：主幹道十字 + 連到每個出口與 POI 的街道 + 建築。 */
      carveRoad(tiles, w, h, 0, center.y, w - 1, center.y, rng, 3);
      carveRoad(tiles, w, h, center.x, 0, center.x, h - 1, rng, 3);
      exits.forEach(function (e) {
        carveRoad(tiles, w, h, center.x, center.y, e.x, e.y, rng, 2);
      });
      pois.forEach(function (p) {
        if (p.kind === 'landmark' || p.kind === 'portal' || p.kind === 'gather') {
          carveRoad(tiles, w, h, center.x, center.y, p.x, p.y, rng, 1);
          setTile(tiles, w, h, p.x, p.y, TILE.FLOOR);
        } else {
          var bw = rngInt(rng, 5, 7), bh = rngInt(rng, 4, 6);
          var b = placeBuilding(tiles, w, h, p.x, p.y, bw, bh, rng);
          buildings.push(b);
          /* POI 互動點移到門前，確保玩家站得到。 */
          p.x = clampInt(b.doorX, 0, w - 1);
          p.y = clampInt(b.doorY + 1, 0, h - 1);
          carveRoad(tiles, w, h, center.x, center.y, p.x, p.y, rng, 1);
        }
      });
      /* 廣場噴泉：中心地板圈。 */
      for (var fy = -2; fy <= 2; fy++) {
        for (var fx = -2; fx <= 2; fx++) {
          if (Math.abs(fx) + Math.abs(fy) <= 2) {
            setTile(tiles, w, h, center.x + fx, center.y + fy, TILE.FLOOR);
          }
        }
      }
    } else if (!isDungeon) {
      /* 野外：小徑連出口與 POI（不鋪滿，保留探索感）。 */
      exits.forEach(function (e) {
        carveRoad(tiles, w, h, center.x, center.y, e.x, e.y, rng, 1);
      });
      pois.forEach(function (p) {
        if (rng() < 0.8) {
          carveRoad(tiles, w, h, center.x, center.y, p.x, p.y, rng, 1);
        }
        if (BLOCKED_TILES[tileAtRaw(tiles, w, h, p.x, p.y)]) {
          setTile(tiles, w, h, p.x, p.y, TILE.GRASS);
        }
      });
    } else {
      pois.forEach(function (p) {
        var spot = nearestWalkable(tiles, w, h, p.x, p.y, 12);
        if (spot) { p.x = spot.x; p.y = spot.y; }
      });
      gatherNodes.forEach(function (g) {
        var spot = nearestWalkable(tiles, w, h, g.x, g.y, 12);
        if (spot) { g.x = spot.x; g.y = spot.y; }
      });
    }

    /* 最終連通保證：出口、POI、採集點全部可達。 */
    var targets = exits.concat(pois).concat(gatherNodes);
    var repairs = repairConnectivity(tiles, w, h, center, targets, rng, isDungeon);
    exits.forEach(function (e) {
      if (BLOCKED_TILES[tiles[e.y][e.x]]) tiles[e.y][e.x] = TILE.ROAD;
    });

    var decor = scatterDecor(tiles, w, h, rng, isTown ? 0.05 : 0.09);
    /* POI/出口格不放裝飾，避免遮擋互動提示。 */
    var occupied = {};
    targets.forEach(function (t) { occupied[key2(t.x, t.y)] = true; });
    decor = decor.filter(function (d) { return !occupied[key2(d.x, d.y)]; });

    var blockedSet = new Set();
    for (var by = 0; by < h; by++) {
      for (var bx = 0; bx < w; bx++) {
        if (BLOCKED_TILES[tiles[by][bx]]) blockedSet.add(key2(bx, by));
      }
    }

    var map = {
      zoneId: zoneDef.id, zoneName: zoneDef.name, seed: seedValue,
      w: w, h: h, width: w, height: h,
      tiles: tiles, decor: decor, pois: pois, exits: exits,
      gatherNodes: gatherNodes, buildings: buildings, rooms: rooms,
      spawn: { x: center.x, y: center.y }, center: center,
      repairs: repairs, blocked: blockedSet,
      isBlocked: function (x, y) {
        if (x < 0 || y < 0 || x >= w || y >= h) return true;
        return !!BLOCKED_TILES[tiles[y][x]];
      },
      tileAt: function (x, y) { return tileAtRaw(tiles, w, h, x, y); }
    };
    return map;
  };

  /* 地圖統計：各地磚佔比、可行走比例 — 供除錯與生成品質檢查。 */
  RPG.mapStats = function (map) {
    if (!map || !map.tiles) return null;
    var counts = {};
    var walkable = 0;
    for (var y = 0; y < map.h; y++) {
      for (var x = 0; x < map.w; x++) {
        var c = map.tiles[y][x];
        counts[c] = (counts[c] || 0) + 1;
        if (!BLOCKED_TILES[c]) walkable++;
      }
    }
    var byName = {};
    Object.keys(counts).forEach(function (code) {
      byName[TILE_NAMES[code] || code] =
        Math.round(counts[code] / (map.w * map.h) * 1000) / 1000;
    });
    return {
      zoneId: map.zoneId, w: map.w, h: map.h,
      walkableRatio: Math.round(walkable / (map.w * map.h) * 1000) / 1000,
      tileRatio: byName, decorCount: map.decor.length,
      repairs: map.repairs
    };
  };
  RPG.tileAt = function (map, x, y) {
    if (!map) return TILE.WALL;
    return tileAtRaw(map.tiles, map.w, map.h, x, y);
  };
  RPG.isWalkable = function (map, x, y) {
    if (!map || x < 0 || y < 0 || x >= map.w || y >= map.h) return false;
    if (typeof map.isBlocked === 'function') return !map.isBlocked(x, y);
    return !BLOCKED_TILES[map.tiles[y][x]];
  };
  /* 隨機可行走格（刷怪點），避開中心安全半徑。 */
  RPG.randomWalkableTile = function (map, rng, options) {
    if (!map) return null;
    var random = normalizeRng(rng, hashSeed('walkable', map.zoneId, map.seed));
    var opts = options || {};
    var avoid = opts.avoid || map.spawn;
    var minDist = opts.minDist == null ? 4 : opts.minDist;
    for (var i = 0; i < 200; i++) {
      var x = rngInt(random, 0, map.w - 1);
      var y = rngInt(random, 0, map.h - 1);
      if (!RPG.isWalkable(map, x, y)) continue;
      if (avoid && manhattan(x, y, avoid.x, avoid.y) < minDist) continue;
      return { x: x, y: y };
    }
    return nearestWalkable(map.tiles, map.w, map.h, map.center.x, map.center.y);
  };
  RPG.nearestWalkableTile = function (map, x, y) {
    if (!map) return null;
    return nearestWalkable(map.tiles, map.w, map.h, x, y);
  };

  /* ---------------- 尋路 (A*) 與空間查詢 ---------------- */

  /* 二元堆積優先佇列（A* open list 用）。 */
  function MinHeap() { this.items = []; }
  MinHeap.prototype.size = function () { return this.items.length; };
  MinHeap.prototype.push = function (item) {
    var items = this.items;
    items.push(item);
    var i = items.length - 1;
    while (i > 0) {
      var parent = (i - 1) >> 1;
      if (items[parent].f <= items[i].f) break;
      var t = items[parent]; items[parent] = items[i]; items[i] = t;
      i = parent;
    }
  };
  MinHeap.prototype.pop = function () {
    var items = this.items;
    if (!items.length) return null;
    var top = items[0];
    var last = items.pop();
    if (items.length) {
      items[0] = last;
      var i = 0;
      for (;;) {
        var left = i * 2 + 1, right = left + 1, smallest = i;
        if (left < items.length && items[left].f < items[smallest].f) smallest = left;
        if (right < items.length && items[right].f < items[smallest].f) smallest = right;
        if (smallest === i) break;
        var t = items[smallest]; items[smallest] = items[i]; items[i] = t;
        i = smallest;
      }
    }
    return top;
  };

  var DIRS4 = [[1, 0], [-1, 0], [0, 1], [0, -1]];
  var DIRS8 = [[1, 0], [-1, 0], [0, 1], [0, -1],
               [1, 1], [1, -1], [-1, 1], [-1, -1]];

  /* A* 尋路。預設 4 方向、依地磚成本加權。
     options: {diagonal:bool, costFn(x,y,code)->number, maxNodes:number}
     回傳含起訖點的 [{x,y}...]，無路回傳 null。 */
  RPG.findPathGrid = function (map, sx, sy, tx, ty, options) {
    if (!map || !map.tiles) return null;
    var opts = options || {};
    sx = Math.floor(sx); sy = Math.floor(sy);
    tx = Math.floor(tx); ty = Math.floor(ty);
    if (!inBounds(map, sx, sy) || !inBounds(map, tx, ty)) return null;
    if (!RPG.isWalkable(map, sx, sy)) {
      var sFix = RPG.nearestWalkableTile(map, sx, sy);
      if (!sFix) return null;
      sx = sFix.x; sy = sFix.y;
    }
    if (!RPG.isWalkable(map, tx, ty)) return null;
    if (sx === tx && sy === ty) return [{ x: sx, y: sy }];

    var dirs = opts.diagonal ? DIRS8 : DIRS4;
    var costFn = typeof opts.costFn === 'function' ? opts.costFn : null;
    var maxNodes = opts.maxNodes == null ? map.w * map.h * 2 : opts.maxNodes;
    function heuristic(x, y) {
      return opts.diagonal
        ? chebyshev(x, y, tx, ty) * 0.7
        : manhattan(x, y, tx, ty) * 0.7;
    }
    function stepCost(x, y, diagonal) {
      var code = map.tiles[y][x];
      var base = costFn ? costFn(x, y, code) : RPG.tileMoveCost(code);
      if (!isNum(base) || base <= 0) base = 1;
      return diagonal ? base * Math.SQRT2 : base;
    }

    var open = new MinHeap();
    var gScore = {};
    var cameFrom = {};
    var closed = {};
    var startKey = key2(sx, sy);
    gScore[startKey] = 0;
    open.push({ x: sx, y: sy, f: heuristic(sx, sy) });
    var expanded = 0;

    while (open.size()) {
      var cur = open.pop();
      var curKey = key2(cur.x, cur.y);
      if (closed[curKey]) continue;
      closed[curKey] = true;
      expanded++;
      if (expanded > maxNodes) return null;
      if (cur.x === tx && cur.y === ty) {
        var path = [{ x: tx, y: ty }];
        var k = curKey;
        while (cameFrom[k]) {
          var prev = cameFrom[k];
          path.unshift({ x: prev.x, y: prev.y });
          k = key2(prev.x, prev.y);
        }
        return path;
      }
      for (var i = 0; i < dirs.length; i++) {
        var nx = cur.x + dirs[i][0];
        var ny = cur.y + dirs[i][1];
        if (!inBounds(map, nx, ny)) continue;
        if (!RPG.isWalkable(map, nx, ny)) continue;
        var diagonal = dirs[i][0] !== 0 && dirs[i][1] !== 0;
        if (diagonal) {
          /* 禁止切牆角：斜向兩側任一阻擋就不走。 */
          if (!RPG.isWalkable(map, cur.x + dirs[i][0], cur.y) ||
              !RPG.isWalkable(map, cur.x, cur.y + dirs[i][1])) continue;
        }
        var nKey = key2(nx, ny);
        if (closed[nKey]) continue;
        var tentative = gScore[curKey] + stepCost(nx, ny, diagonal);
        if (gScore[nKey] === undefined || tentative < gScore[nKey]) {
          gScore[nKey] = tentative;
          cameFrom[nKey] = { x: cur.x, y: cur.y };
          open.push({ x: nx, y: ny, f: tentative + heuristic(nx, ny) });
        }
      }
    }
    return null;
  };

  RPG.isReachable = function (map, sx, sy, tx, ty) {
    if (!map || !map.tiles) return false;
    if (!RPG.isWalkable(map, tx, ty)) return false;
    var seen = floodFill(map.tiles, map.w, map.h,
      clampInt(sx, 0, map.w - 1), clampInt(sy, 0, map.h - 1));
    return !!seen[key2(tx, ty)];
  };
  /* 路徑總移動成本（依地磚），供旅行時間/體力消耗估算。 */
  RPG.pathCost = function (map, path) {
    if (!map || !path || path.length < 2) return 0;
    var cost = 0;
    for (var i = 1; i < path.length; i++) {
      var c = RPG.tileMoveCost(map.tiles[path[i].y][path[i].x]);
      cost += isFinite(c) ? c : 99;
    }
    return Math.round(cost * 100) / 100;
  };
  /* 路徑平滑：貪婪跳點，視線可達就直線連接（給 NPC 移動用）。 */
  RPG.smoothPath = function (map, path) {
    if (!path || path.length <= 2) return path ? path.slice() : null;
    var out = [path[0]];
    var anchor = 0;
    for (var i = 2; i < path.length; i++) {
      if (!RPG.lineOfSight(map, path[anchor].x, path[anchor].y,
          path[i].x, path[i].y)) {
        out.push(path[i - 1]);
        anchor = i - 1;
      }
    }
    out.push(path[path.length - 1]);
    return out;
  };
  /* Bresenham 視線：沿線任一阻擋磚（不含起點）即遮蔽。 */
  RPG.lineOfSight = function (map, ax, ay, bx, by) {
    if (!map) return false;
    var x = Math.floor(ax), y = Math.floor(ay);
    var tx = Math.floor(bx), ty = Math.floor(by);
    var dx = Math.abs(tx - x), dy = Math.abs(ty - y);
    var stepX = x < tx ? 1 : -1;
    var stepY = y < ty ? 1 : -1;
    var err = dx - dy;
    var guard = 0;
    while (guard++ < 10000) {
      if (!(x === Math.floor(ax) && y === Math.floor(ay))) {
        if (!RPG.isWalkable(map, x, y)) return false;
      }
      if (x === tx && y === ty) return true;
      var e2 = 2 * err;
      if (e2 > -dy) { err -= dy; x += stepX; }
      if (e2 < dx) { err += dx; y += stepY; }
    }
    return false;
  };
  /* 距離場：BFS 從起點到每格的步數（-1 不可達），供 AI/擴散效果。 */
  RPG.distanceField = function (map, sx, sy) {
    if (!map) return null;
    var field = [];
    for (var y = 0; y < map.h; y++) {
      var row = [];
      for (var x = 0; x < map.w; x++) row.push(-1);
      field.push(row);
    }
    sx = clampInt(sx, 0, map.w - 1);
    sy = clampInt(sy, 0, map.h - 1);
    if (!RPG.isWalkable(map, sx, sy)) {
      var fix = RPG.nearestWalkableTile(map, sx, sy);
      if (!fix) return field;
      sx = fix.x; sy = fix.y;
    }
    var queue = [[sx, sy]];
    field[sy][sx] = 0;
    var head = 0;
    while (head < queue.length) {
      var cur = queue[head++];
      for (var i = 0; i < 4; i++) {
        var nx = cur[0] + DIRS4[i][0], ny = cur[1] + DIRS4[i][1];
        if (!inBounds(map, nx, ny)) continue;
        if (field[ny][nx] !== -1) continue;
        if (!RPG.isWalkable(map, nx, ny)) continue;
        field[ny][nx] = field[cur[1]][cur[0]] + 1;
        queue.push([nx, ny]);
      }
    }
    return field;
  };
  /* 半徑內所有可行走格（範圍技能/採集偵測）。 */
  RPG.tilesInRadius = function (map, cx, cy, radius, walkableOnly) {
    var out = [];
    if (!map) return out;
    var r = Math.ceil(radius);
    for (var y = cy - r; y <= cy + r; y++) {
      for (var x = cx - r; x <= cx + r; x++) {
        if (!inBounds(map, x, y)) continue;
        if (euclid(x, y, cx, cy) > radius) continue;
        if (walkableOnly && !RPG.isWalkable(map, x, y)) continue;
        out.push({ x: x, y: y, tile: map.tiles[y][x] });
      }
    }
    return out;
  };
  /* 區域填充：與起點同地磚相連的格子（油漆桶式）。 */
  RPG.floodRegion = function (map, sx, sy) {
    if (!map || !inBounds(map, sx, sy)) return [];
    var target = map.tiles[sy][sx];
    var seen = {};
    var out = [];
    var queue = [[sx, sy]];
    seen[key2(sx, sy)] = true;
    var head = 0;
    while (head < queue.length) {
      var cur = queue[head++];
      out.push({ x: cur[0], y: cur[1] });
      for (var i = 0; i < 4; i++) {
        var nx = cur[0] + DIRS4[i][0], ny = cur[1] + DIRS4[i][1];
        if (!inBounds(map, nx, ny)) continue;
        var k = key2(nx, ny);
        if (seen[k] || map.tiles[ny][nx] !== target) continue;
        seen[k] = true;
        queue.push([nx, ny]);
      }
    }
    return out;
  };

  /* POI / 出口查詢。 */
  RPG.poiAt = function (map, x, y, radius) {
    if (!map || !map.pois) return null;
    var r = radius == null ? 1 : radius;
    var best = null, bestDist = Infinity;
    map.pois.forEach(function (p) {
      var d = chebyshev(p.x, p.y, x, y);
      if (d <= r && d < bestDist) { best = p; bestDist = d; }
    });
    return best;
  };
  RPG.exitAt = function (map, x, y, radius) {
    if (!map || !map.exits) return null;
    var r = radius == null ? 1 : radius;
    var best = null, bestDist = Infinity;
    map.exits.forEach(function (e) {
      var d = chebyshev(e.x, e.y, x, y);
      if (d <= r && d < bestDist) { best = e; bestDist = d; }
    });
    return best;
  };
  RPG.nearestPoi = function (map, x, y, kind) {
    if (!map || !map.pois) return null;
    var best = null, bestDist = Infinity;
    map.pois.forEach(function (p) {
      if (kind && p.kind !== kind) return;
      var d = euclid(p.x, p.y, x, y);
      if (d < bestDist) { best = p; bestDist = d; }
    });
    return best ? { poi: best, distance: Math.round(bestDist * 10) / 10 } : null;
  };
  RPG.poisByKind = function (zoneId, kind) {
    var z = RPG.getZone(zoneId);
    if (!z) return [];
    return z.pois.filter(function (p) { return !kind || p.kind === kind; });
  };
  var POI_KIND_NAMES = {
    inn: '旅店', shop: '商店', blacksmith: '鐵匠鋪', alchemist: '煉金師',
    trainer: '訓練師', portal: '傳送門', gather: '採集點', landmark: '地標'
  };
  var POI_KIND_ICONS = {
    inn: '🛏️', shop: '🛒', blacksmith: '⚒️', alchemist: '⚗️',
    trainer: '🥋', portal: '🌀', gather: '🌿', landmark: '⭐'
  };
  RPG.POI_KIND_NAMES = POI_KIND_NAMES;
  RPG.POI_KIND_ICONS = POI_KIND_ICONS;
  RPG.poiKindName = function (kind) { return POI_KIND_NAMES[kind] || kind; };

  /* 從相鄰區域進入時的出生點：找連回來源區的出口，否則中心。 */
  RPG.entryPoint = function (map, fromZoneId) {
    if (!map) return null;
    if (fromZoneId && map.exits) {
      for (var i = 0; i < map.exits.length; i++) {
        if (map.exits[i].to === fromZoneId) {
          var e = map.exits[i];
          /* 往中心退一格，避免一進圖就站在出口上又被傳回去。 */
          var dx = Math.sign(map.center.x - e.x);
          var dy = Math.sign(map.center.y - e.y);
          var px = e.x + dx, py = e.y + dy;
          if (RPG.isWalkable(map, px, py)) return { x: px, y: py };
          return { x: e.x, y: e.y };
        }
      }
    }
    return { x: map.spawn.x, y: map.spawn.y };
  };
  /* 方向羅盤：從 A 看 B 的八方位中文。 */
  RPG.compassDirection = function (ax, ay, bx, by) {
    var dx = bx - ax, dy = by - ay;
    if (dx === 0 && dy === 0) return '原地';
    var angle = Math.atan2(-dy, dx) * 180 / Math.PI;
    var dirs = ['東', '東北', '北', '西北', '西', '西南', '南', '東南'];
    var idx = Math.round(((angle + 360) % 360) / 45) % 8;
    return dirs[idx];
  };

  /* ---------------- 經濟 / 商店 ---------------- */

  /* 從兄弟模組查物品模板（items 模組可能提供多種介面，逐一嘗試）。 */
  function itemTemplate(itemId) {
    if (!itemId) return null;
    try {
      if (typeof RPG.getItemTemplate === 'function') {
        var t = RPG.getItemTemplate(itemId);
        if (t) return t;
      }
      if (typeof RPG.getItem === 'function') {
        var g = RPG.getItem(itemId);
        if (g) return g;
      }
      if (RPG.ITEMS && RPG.ITEMS[itemId]) return RPG.ITEMS[itemId];
      if (RPG.items && RPG.items.ITEMS && RPG.items.ITEMS[itemId]) {
        return RPG.items.ITEMS[itemId];
      }
      if (RPG.items && typeof RPG.items.getTemplate === 'function') {
        return RPG.items.getTemplate(itemId);
      }
    } catch (e) { return null; }
    return null;
  }
  RPG.itemTemplate = itemTemplate;

  /* 物品基礎價：實例 > 模板 > 依稀有度估價 > 預設 10。
     接受 itemId 字串、模板物件、或背包實例物件。 */
  var RARITY_BASE_PRICE = {
    common: 10, uncommon: 40, rare: 150, epic: 600,
    legendary: 2500, mythic: 10000,
    '普通': 10, '優秀': 40, '稀有': 150, '史詩': 600, '傳說': 2500
  };
  function itemBasePrice(item) {
    if (item == null) return 10;
    var obj = typeof item === 'string' ? itemTemplate(item) : item;
    if (!obj) return 10;
    var fields = ['price', 'value', 'basePrice', 'gold', 'sellPrice', 'cost'];
    for (var i = 0; i < fields.length; i++) {
      if (isNum(obj[fields[i]]) && obj[fields[i]] > 0) return obj[fields[i]];
    }
    if (obj.templateId || obj.itemId || obj.id) {
      var tpl = itemTemplate(obj.templateId || obj.itemId || obj.id);
      if (tpl && tpl !== obj) return itemBasePrice(tpl);
    }
    if (obj.rarity && RARITY_BASE_PRICE[obj.rarity]) {
      var lv = isNum(obj.level) ? obj.level : 1;
      return RARITY_BASE_PRICE[obj.rarity] * (1 + (lv - 1) * 0.15);
    }
    return 10;
  }
  RPG.itemBasePrice = itemBasePrice;
  function itemIdOf(item) {
    if (typeof item === 'string') return item;
    if (!item) return null;
    return item.itemId || item.templateId || item.id || null;
  }

  /* 聲望等級：折扣與稱號。reputation 可為 -100..100 或折扣值。 */
  var REPUTATION_TIERS = [
    { min: 80, name: '傳奇英雄', discount: 0.25 },
    { min: 50, name: '受敬重的冒險者', discount: 0.15 },
    { min: 25, name: '熟客', discount: 0.08 },
    { min: 10, name: '常客', discount: 0.04 },
    { min: -10, name: '陌生人', discount: 0 },
    { min: -50, name: '不受歡迎', discount: -0.1 },
    { min: -101, name: '惡名昭彰', discount: -0.25 }
  ];
  RPG.reputationTier = function (reputation) {
    var rep = isNum(reputation) ? reputation : 0;
    for (var i = 0; i < REPUTATION_TIERS.length; i++) {
      if (rep >= REPUTATION_TIERS[i].min) return clone(REPUTATION_TIERS[i]);
    }
    return clone(REPUTATION_TIERS[REPUTATION_TIERS.length - 1]);
  };
  function normalizeDiscount(value, reputation) {
    var discount = 0;
    if (isNum(value)) {
      discount = value > 1 ? value / 100 : value; /* 10 與 0.1 都當 10% */
    } else if (isNum(reputation)) {
      discount = RPG.reputationTier(reputation).discount;
    }
    return clamp(discount, -0.5, 0.6);
  }

  /* 每日價格波動：以 (shopId, itemId, day) 為種子，±10% 確定性浮動。
     沒有 day 資訊時不波動，確保單元測試與 UI 預覽穩定。 */
  function priceFluctuation(shopId, itemId, day) {
    if (!isNum(day)) return 1;
    var rng = mulberry32(hashSeed('price', shopId, itemId, Math.floor(day)));
    return 0.9 + rng() * 0.2;
  }
  RPG.priceFluctuation = priceFluctuation;

  /* 商店報價。options: {selling, reputationDiscount, reputation, day,
     eventDiscount, haggleDiscount}
     賣給商店用 buybackRate；特價品 (specials) 買入再打 85 折。 */
  RPG.shopPrice = function (shopId, item, options) {
    var shopDef = RPG.getShop(shopId);
    var opts = options || {};
    var base = itemBasePrice(item);
    var markup = shopDef ? shopDef.markup : 1.2;
    var buyback = shopDef ? shopDef.buybackRate : 0.5;
    var price;
    if (opts.selling) {
      price = base * buyback;
      /* 聲望好，賣價略高；聲望差被壓價。 */
      var sellBonus = normalizeDiscount(opts.reputationDiscount, opts.reputation);
      price *= 1 + sellBonus * 0.5;
    } else {
      price = base * markup;
      var discount = normalizeDiscount(opts.reputationDiscount, opts.reputation);
      price *= 1 - discount;
      var id = itemIdOf(item);
      if (shopDef && id && shopDef.specials.indexOf(id) >= 0) price *= 0.85;
      if (isNum(opts.eventDiscount)) price *= 1 - clamp(opts.eventDiscount, 0, 0.8);
      if (isNum(opts.haggleDiscount)) price *= 1 - clamp(opts.haggleDiscount, 0, 0.5);
    }
    price *= priceFluctuation(shopDef ? shopDef.id : shopId, itemIdOf(item), opts.day);
    return Math.max(1, Math.round(price));
  };

  /* 殺價小遊戲邏輯：依魅力/聲望擲骰，成功給折扣，失敗可能漲價。 */
  RPG.haggle = function (char, shopId, rng) {
    var random = normalizeRng(rng, hashSeed('haggle', shopId));
    var cha = char && char.stats && isNum(char.stats.cha) ? char.stats.cha
      : char && isNum(char.cha) ? char.cha : 10;
    var rep = char && isNum(char.reputation) ? char.reputation : 0;
    var successChance = clamp(0.3 + (cha - 10) * 0.03 + rep * 0.002, 0.05, 0.85);
    var roll = random();
    if (roll < successChance * 0.25) {
      return { ok: true, discount: 0.2, message: '店主被你的口才折服，給了八折！' };
    }
    if (roll < successChance) {
      return { ok: true, discount: 0.1, message: '店主點點頭，給了九折優惠。' };
    }
    if (roll > 0.95) {
      return { ok: false, discount: -0.05, message: '店主皺起眉頭，價格反而漲了。' };
    }
    return { ok: false, discount: 0, message: '店主搖搖頭：「這已經是實價了。」' };
  };

  /* 商店運行狀態：目前庫存、距上次補貨累積小時、已售/已購統計。 */
  RPG.createShopState = function (shopId) {
    var shopDef = RPG.getShop(shopId);
    if (!shopDef) return null;
    var stockState = {};
    shopDef.stock.forEach(function (entry) {
      stockState[entry.itemId] = entry.qty;
    });
    return {
      shopId: shopDef.id, stock: stockState,
      hoursSinceRestock: 0, totalSold: 0, totalBought: 0,
      goldEarned: 0, goldSpent: 0, lastVisitDay: null
    };
  };
  /* 模組層級的預設商店狀態登錄表（worldState 未提供時使用）。 */
  var runtimeShopStates = {};
  function resolveShopState(shopId, options) {
    var opts = options || {};
    if (opts.shopState && opts.shopState.shopId === shopId) return opts.shopState;
    if (opts.world && opts.world.shopStates) {
      if (!opts.world.shopStates[shopId]) {
        opts.world.shopStates[shopId] = RPG.createShopState(shopId);
      }
      return opts.world.shopStates[shopId];
    }
    if (opts.shopState) return opts.shopState;
    if (!runtimeShopStates[shopId]) {
      runtimeShopStates[shopId] = RPG.createShopState(shopId);
    }
    return runtimeShopStates[shopId];
  }
  RPG.getShopState = function (shopId, world) {
    return resolveShopState(shopId, { world: world });
  };
  RPG.resetShopStates = function () { runtimeShopStates = {}; };

  /* 補貨：依每項商品的 restockHours 週期補 restockQty，上限為初始 qty。
     回傳補貨明細陣列。 */
  RPG.restockShop = function (shopState, hoursPassed) {
    var results = [];
    if (!shopState || !isNum(hoursPassed) || hoursPassed <= 0) return results;
    var shopDef = RPG.getShop(shopState.shopId);
    if (!shopDef) return results;
    if (!shopState.stock) shopState.stock = {};
    shopState.hoursSinceRestock =
      (shopState.hoursSinceRestock || 0) + hoursPassed;
    shopDef.stock.forEach(function (entry) {
      var cycles = Math.floor(shopState.hoursSinceRestock / entry.restockHours);
      if (cycles <= 0) return;
      var current = shopState.stock[entry.itemId] || 0;
      var cap = Math.max(entry.qty, entry.restockQty);
      var added = Math.min(cap - current, cycles * entry.restockQty);
      if (added > 0) {
        shopState.stock[entry.itemId] = current + added;
        results.push({ itemId: entry.itemId, added: added,
                       qty: shopState.stock[entry.itemId] });
      }
    });
    /* 消耗已結算的完整週期（以最短週期為準保留餘數近似）。 */
    var minCycle = Math.min.apply(null,
      shopDef.stock.map(function (e) { return e.restockHours; }));
    if (isFinite(minCycle) && minCycle > 0) {
      shopState.hoursSinceRestock = shopState.hoursSinceRestock % minCycle;
    }
    return results;
  };

  /* 商店目錄：合併定義與運行庫存，附報價，供 UI 直接渲染。 */
  RPG.shopCatalog = function (shopId, char, options) {
    var shopDef = RPG.getShop(shopId);
    if (!shopDef) return [];
    var opts = options || {};
    var state = resolveShopState(shopDef.id, opts);
    var repOpts = {
      reputationDiscount: opts.reputationDiscount,
      reputation: opts.reputation != null ? opts.reputation
        : char && isNum(char.reputation) ? char.reputation : undefined,
      day: opts.day, eventDiscount: opts.eventDiscount,
      haggleDiscount: opts.haggleDiscount
    };
    return shopDef.stock.map(function (entry) {
      var tpl = itemTemplate(entry.itemId);
      return {
        itemId: entry.itemId,
        name: tpl && tpl.name ? tpl.name : entry.itemId,
        icon: tpl && tpl.icon ? tpl.icon : '📦',
        qty: state && state.stock ? (state.stock[entry.itemId] || 0) : entry.qty,
        price: RPG.shopPrice(shopDef.id, entry.itemId, repOpts),
        sellPrice: RPG.shopPrice(shopDef.id, entry.itemId,
          mergeDefaults({ selling: true }, repOpts)),
        isSpecial: shopDef.specials.indexOf(entry.itemId) >= 0,
        template: tpl
      };
    });
  };

  function charGold(char) {
    if (!char) return 0;
    if (isNum(char.gold)) return char.gold;
    if (isNum(char.money)) return char.money;
    if (char.currency && isNum(char.currency.gold)) return char.currency.gold;
    return 0;
  }
  function setCharGold(char, value) {
    var v = Math.max(0, Math.floor(value));
    if (isNum(char.gold) || char.gold === undefined) char.gold = v;
    else if (isNum(char.money)) char.money = v;
    else if (char.currency) char.currency.gold = v;
    else char.gold = v;
    return v;
  }
  RPG.charGold = charGold;

  /* 找兄弟模組的 makeItem / addItem（多種可能介面）。 */
  function findMakeItem() {
    if (typeof RPG.makeItem === 'function') return RPG.makeItem;
    if (RPG.items && typeof RPG.items.makeItem === 'function') {
      return RPG.items.makeItem;
    }
    if (typeof RPG.createItem === 'function') return RPG.createItem;
    return null;
  }
  function findAddItem() {
    if (typeof RPG.addItem === 'function') return RPG.addItem;
    if (RPG.items && typeof RPG.items.addItem === 'function') {
      return RPG.items.addItem;
    }
    if (RPG.inventory && typeof RPG.inventory.addItem === 'function') {
      return RPG.inventory.addItem;
    }
    if (typeof RPG.giveItem === 'function') return RPG.giveItem;
    return null;
  }
  function findRemoveItem() {
    if (typeof RPG.removeItem === 'function') return RPG.removeItem;
    if (RPG.items && typeof RPG.items.removeItem === 'function') {
      return RPG.items.removeItem;
    }
    if (RPG.inventory && typeof RPG.inventory.removeItem === 'function') {
      return RPG.inventory.removeItem;
    }
    return null;
  }
  function charInventory(char) {
    if (!char) return null;
    if (Array.isArray(char.inventory)) return char.inventory;
    if (Array.isArray(char.bag)) return char.bag;
    if (Array.isArray(char.items)) return char.items;
    if (char.inventory && Array.isArray(char.inventory.items)) {
      return char.inventory.items;
    }
    return null;
  }
  RPG.charInventory = charInventory;

  /* 購買：先驗證一切（商店/庫存/金幣/兄弟模組），全過才扣款。
     items 模組缺席時優雅失敗，絕不先扣金幣。 */
  RPG.buyItem = function (char, shopId, itemId, qty, options) {
    var opts = options || {};
    var amount = clampInt(qty == null ? 1 : qty, 1, 999);
    if (!char) return { ok: false, reason: '沒有角色' };
    var shopDef = RPG.getShop(shopId);
    if (!shopDef) return { ok: false, reason: '商店不存在' };
    var entry = null;
    shopDef.stock.forEach(function (e) {
      if (e.itemId === itemId) entry = e;
    });
    if (!entry) return { ok: false, reason: '此商店沒有販售該物品' };
    var makeItem = findMakeItem();
    var addItem = findAddItem();
    if (!makeItem || !addItem) {
      return { ok: false, reason: 'items module missing' };
    }
    var state = resolveShopState(shopDef.id, opts);
    var available = state && state.stock ? (state.stock[itemId] || 0) : entry.qty;
    if (available < amount) {
      return { ok: false, reason: '庫存不足', available: available };
    }
    var unitPrice = RPG.shopPrice(shopDef.id, itemId, {
      reputationDiscount: opts.reputationDiscount,
      reputation: opts.reputation != null ? opts.reputation
        : isNum(char.reputation) ? char.reputation : undefined,
      day: opts.day, eventDiscount: opts.eventDiscount,
      haggleDiscount: opts.haggleDiscount
    });
    var cost = unitPrice * amount;
    if (charGold(char) < cost) {
      return { ok: false, reason: '金幣不足', cost: cost, gold: charGold(char) };
    }
    /* 先製作物品實例，成功後才扣款/扣庫存/入袋。 */
    var instance;
    try {
      instance = makeItem(itemId, amount);
    } catch (e) {
      return { ok: false, reason: '物品製作失敗：' + (e && e.message || e) };
    }
    if (!instance) return { ok: false, reason: '物品製作失敗' };
    var added;
    try {
      added = addItem(char, instance, amount);
    } catch (e2) {
      return { ok: false, reason: '加入背包失敗：' + (e2 && e2.message || e2) };
    }
    if (added === false) return { ok: false, reason: '背包已滿' };
    setCharGold(char, charGold(char) - cost);
    if (state && state.stock) state.stock[itemId] = available - amount;
    if (state) {
      state.totalSold = (state.totalSold || 0) + amount;
      state.goldEarned = (state.goldEarned || 0) + cost;
    }
    return {
      ok: true, cost: cost, unitPrice: unitPrice, qty: amount,
      item: instance, goldLeft: charGold(char),
      stockLeft: state && state.stock ? state.stock[itemId] : available - amount
    };
  };

  /* 出售：以 uid 在背包找實例；有 removeItem 用它，否則直接操作陣列。
     商店收購後庫存 +qty（上限放寬，讓玩家賣的東西能再買回）。 */
  RPG.sellItem = function (char, shopId, uid, qty, options) {
    var opts = options || {};
    var amount = clampInt(qty == null ? 1 : qty, 1, 999);
    if (!char) return { ok: false, reason: '沒有角色' };
    var shopDef = RPG.getShop(shopId);
    if (!shopDef) return { ok: false, reason: '商店不存在' };
    var inv = charInventory(char);
    var instance = null, index = -1;
    if (inv) {
      for (var i = 0; i < inv.length; i++) {
        var it = inv[i];
        if (it && (it.uid === uid || it.id === uid ||
            (uid && it.itemId === uid && it.uid === undefined))) {
          instance = it; index = i; break;
        }
      }
    }
    if (!instance) {
      /* 背包不是陣列時，試著讓兄弟模組查。 */
      if (typeof RPG.findItem === 'function') {
        try { instance = RPG.findItem(char, uid); } catch (e) { instance = null; }
      }
      if (!instance) return { ok: false, reason: '背包中找不到該物品' };
    }
    var have = isNum(instance.qty) ? instance.qty
      : isNum(instance.count) ? instance.count : 1;
    if (have < amount) {
      return { ok: false, reason: '持有數量不足', have: have };
    }
    if (instance.questItem || instance.noSell) {
      return { ok: false, reason: '任務物品無法出售' };
    }
    var unitPrice = RPG.shopPrice(shopDef.id, instance, {
      selling: true,
      reputationDiscount: opts.reputationDiscount,
      reputation: opts.reputation != null ? opts.reputation
        : isNum(char.reputation) ? char.reputation : undefined,
      day: opts.day
    });
    var gain = unitPrice * amount;
    var removeItem = findRemoveItem();
    var removed = false;
    if (removeItem) {
      try {
        removed = removeItem(char, uid, amount) !== false;
      } catch (e2) { removed = false; }
    }
    if (!removed) {
      if (inv && index >= 0) {
        if (have > amount) {
          if (isNum(instance.qty)) instance.qty = have - amount;
          else if (isNum(instance.count)) instance.count = have - amount;
        } else {
          inv.splice(index, 1);
        }
        removed = true;
      }
    }
    if (!removed) return { ok: false, reason: '移除物品失敗' };
    setCharGold(char, charGold(char) + gain);
    var state = resolveShopState(shopDef.id, opts);
    var soldId = itemIdOf(instance);
    if (state && state.stock && soldId &&
        shopDef.stock.some(function (e) { return e.itemId === soldId; })) {
      state.stock[soldId] = (state.stock[soldId] || 0) + amount;
    }
    if (state) {
      state.totalBought = (state.totalBought || 0) + amount;
      state.goldSpent = (state.goldSpent || 0) + gain;
    }
    return {
      ok: true, gain: gain, unitPrice: unitPrice, qty: amount,
      itemId: soldId, goldLeft: charGold(char)
    };
  };

  /* 旅店休息：扣費、全恢復、推進時鐘（options.clock / world / hours）。
     金幣不足或已滿狀態仍可休息（推進時間），但不足額直接失敗。 */
  RPG.innRest = function (char, cost, options) {
    var opts = options || {};
    if (!char) return { ok: false, reason: '沒有角色' };
    var price = isNum(cost) ? Math.max(0, Math.floor(cost)) : 30;
    if (isNum(opts.eventDiscount)) {
      price = Math.max(0, Math.round(price * (1 - clamp(opts.eventDiscount, 0, 0.9))));
    }
    if (charGold(char) < price) {
      return { ok: false, reason: '金幣不足，住不起旅店', cost: price };
    }
    var hours = clampInt(opts.hours == null ? 8 : opts.hours, 1, 24);
    setCharGold(char, charGold(char) - price);
    var healed = {};
    function restore(curField, maxField, label) {
      if (isNum(char[maxField])) {
        var before = isNum(char[curField]) ? char[curField] : char[maxField];
        char[curField] = char[maxField];
        healed[label] = char[maxField] - before;
      }
    }
    restore('hp', 'maxHp', 'hp');
    restore('mp', 'maxMp', 'mp');
    restore('stamina', 'maxStamina', 'stamina');
    if (char.stats) {
      ['hp', 'mp', 'stamina'].forEach(function (f) {
        var maxF = 'max' + f.charAt(0).toUpperCase() + f.slice(1);
        if (isNum(char.stats[maxF]) && isNum(char.stats[f])) {
          char.stats[f] = char.stats[maxF];
        }
      });
    }
    if (Array.isArray(char.statusEffects)) {
      char.statusEffects = char.statusEffects.filter(function (s) {
        return s && (s.permanent || s.id === 'curse');
      });
    }
    if (Array.isArray(char.buffs)) char.buffs = [];
    var clock = opts.clock || (opts.world && opts.world.clock) || char.clock;
    var events = clock ? RPG.advanceClock(clock, hours * 60) : [];
    return {
      ok: true, cost: price, hours: hours, healed: healed,
      goldLeft: charGold(char), clockEvents: events,
      message: '在旅店好好睡了一覺，精神飽滿！'
    };
  };
  RPG.innCostForZone = function (zoneId, options) {
    var z = RPG.getZone(zoneId);
    var base = z && isNum(z.innCost) ? z.innCost : 30;
    var opts = options || {};
    if (isNum(opts.eventDiscount)) {
      base = Math.round(base * (1 - clamp(opts.eventDiscount, 0, 0.9)));
    }
    return Math.max(0, base);
  };

  /* ---------------- 世界狀態 ---------------- */

  RPG.createWorldState = function (seed) {
    var seedValue = seed == null ? 1 : seed;
    var rng = mulberry32(hashSeed('world', seedValue));
    var weather = {};
    RPG.ZONE_IDS.forEach(function (id) {
      var allowed = allowedWeathers(id);
      weather[id] = RPG.rollWeather(id, rng, allowed[0]);
    });
    var shopStates = {};
    RPG.SHOP_IDS.forEach(function (id) {
      shopStates[id] = RPG.createShopState(id);
    });
    return {
      seed: seedValue,
      clock: RPG.createClock(480),
      weather: weather,
      discovered: { town_start: true },
      shopStates: shopStates,
      gatherRespawns: {},
      flags: {},
      events: [],
      activeEvents: [],
      totalMinutes: 0,
      tickCount: 0,
      rngState: rng.state()
    };
  };

  function worldRng(world, rng) {
    if (rng) return normalizeRng(rng);
    var state = world && isNum(world.rngState)
      ? world.rngState : hashSeed('world', world && world.seed);
    var fn = mulberry32(state);
    /* 包一層，呼叫後把狀態寫回 world，確保可序列化延續。 */
    var wrapped = function () {
      var v = fn();
      if (world) world.rngState = fn.state();
      return v;
    };
    return wrapped;
  }

  /* 事件資格檢查：區域類型、時段、天氣、最小天數。 */
  function eventEligible(def, zone, clock, weatherId) {
    if (def.zoneTypes && zone && def.zoneTypes.indexOf(zone.type) < 0) return false;
    if (def.phases && clock && def.phases.indexOf(RPG.clockPhase(clock)) < 0) {
      return false;
    }
    if (def.weathers && weatherId && def.weathers.indexOf(weatherId) < 0) {
      return false;
    }
    if (def.minDay && clock && clock.day < def.minDay) return false;
    return true;
  }
  RPG.eligibleWorldEvents = function (zoneId, clock, weatherId) {
    var zone = RPG.getZone(zoneId);
    return WORLD_EVENTS.filter(function (def) {
      return eventEligible(def, zone, clock, weatherId);
    });
  };
  /* 觸發一個世界事件（指定或隨機抽選），登記到 activeEvents。 */
  RPG.triggerWorldEvent = function (world, zoneId, rng, forcedEventId) {
    if (!world) return null;
    var random = worldRng(world, rng);
    var zone = RPG.getZone(zoneId) || ZONES.town_start;
    var def = forcedEventId ? RPG.getWorldEvent(forcedEventId) : null;
    if (!def) {
      var pool = RPG.eligibleWorldEvents(zone.id, world.clock,
        world.weather && world.weather[zone.id]);
      /* 同區同事件不重複觸發。 */
      var activeIds = {};
      (world.activeEvents || []).forEach(function (e) {
        if (e.zoneId === zone.id) activeIds[e.eventId] = true;
      });
      pool = pool.filter(function (d) { return !activeIds[d.id]; });
      if (!pool.length) return null;
      def = weightedPick(random, pool);
    }
    if (!def) return null;
    var instance = {
      eventId: def.id, name: def.name, icon: def.icon,
      zoneId: zone.id, zoneName: zone.name,
      startedAt: RPG.clockToAbsolute(world.clock),
      expiresAt: RPG.clockToAbsolute(world.clock) + def.durationHours * 60,
      durationHours: def.durationHours,
      effects: clone(def.effects), announce: def.announce
    };
    if (!Array.isArray(world.activeEvents)) world.activeEvents = [];
    world.activeEvents.push(instance);
    if (Array.isArray(world.events)) {
      world.events.push({
        type: 'world_event', eventId: def.id, name: def.name,
        zoneId: zone.id, at: RPG.formatClock(world.clock),
        announce: def.announce
      });
      if (world.events.length > 200) {
        world.events = world.events.slice(-200);
      }
    }
    return instance;
  };
  /* 某區目前生效的事件效果合併（乘數相乘、折扣取最大）。 */
  RPG.activeEventEffects = function (world, zoneId) {
    var merged = {
      spawnMult: 1, gatherMult: 1, goldMult: 1, expMult: 1,
      shopDiscount: 0, innDiscount: 0, arcaneBonus: 1,
      ambushBonus: 0, rareSpawnBonus: 0, shopMarkupBonus: 0
    };
    if (!world || !Array.isArray(world.activeEvents)) return merged;
    var now = RPG.clockToAbsolute(world.clock);
    world.activeEvents.forEach(function (e) {
      if (zoneId && e.zoneId !== zoneId) return;
      if (e.expiresAt <= now) return;
      var eff = e.effects || {};
      ['spawnMult', 'gatherMult', 'goldMult', 'expMult', 'arcaneBonus']
        .forEach(function (k) {
          if (isNum(eff[k])) merged[k] *= eff[k];
        });
      ['shopDiscount', 'innDiscount'].forEach(function (k) {
        if (isNum(eff[k])) merged[k] = Math.max(merged[k], eff[k]);
      });
      ['ambushBonus', 'rareSpawnBonus', 'shopMarkupBonus'].forEach(function (k) {
        if (isNum(eff[k])) merged[k] += eff[k];
      });
    });
    return merged;
  };

  /* 採集點狀態：gatherRespawns[nodeId] = 可再次採集的絕對分鐘。 */
  RPG.isGatherAvailable = function (world, nodeId) {
    if (!world || !world.gatherRespawns) return true;
    var readyAt = world.gatherRespawns[nodeId];
    if (!isNum(readyAt)) return true;
    return RPG.clockToAbsolute(world.clock) >= readyAt;
  };
  RPG.gatherCooldownMinutes = function (world, nodeId) {
    if (RPG.isGatherAvailable(world, nodeId)) return 0;
    return Math.max(0,
      world.gatherRespawns[nodeId] - RPG.clockToAbsolute(world.clock));
  };
  /* 採集：檢查冷卻、擲產量、登記重生時間。物品入袋交給 items 模組
     （有 makeItem/addItem 且給了 char 才入袋，否則只回傳產出描述）。 */
  RPG.harvestNode = function (world, zoneId, node, char, rng) {
    if (!node) return { ok: false, reason: '採集點不存在' };
    var nodeId = node.id || (zoneId + ':' + node.x + ',' + node.y);
    if (world && !RPG.isGatherAvailable(world, nodeId)) {
      return {
        ok: false, reason: '尚未重生',
        cooldownMinutes: RPG.gatherCooldownMinutes(world, nodeId)
      };
    }
    var random = worldRng(world, rng);
    var weatherId = world && world.weather ? world.weather[zoneId] : 'clear';
    var gatherMult = RPG.weatherEffects(weatherId).gatherMult || 1;
    gatherMult *= RPG.activeEventEffects(world, zoneId).gatherMult;
    var qty = 1;
    if (random() < 0.35 * gatherMult) qty += 1;
    if (random() < 0.1 * gatherMult) qty += 1;
    var rare = random() < 0.05 * gatherMult;
    if (world) {
      if (!world.gatherRespawns) world.gatherRespawns = {};
      var respawnMin = Math.ceil((node.respawnSec || 300) / 60);
      world.gatherRespawns[nodeId] =
        RPG.clockToAbsolute(world.clock) + respawnMin;
    }
    var delivered = false;
    if (char) {
      var makeItem = findMakeItem();
      var addItem = findAddItem();
      if (makeItem && addItem) {
        try {
          var inst = makeItem(node.itemId, qty);
          if (inst && addItem(char, inst, qty) !== false) delivered = true;
        } catch (e) { delivered = false; }
      }
    }
    var kindNames = { herb: '採集藥草', ore: '挖掘礦石',
                      tree: '砍伐木材', fish: '釣魚' };
    return {
      ok: true, itemId: node.itemId, qty: qty, rare: rare,
      delivered: delivered,
      message: (kindNames[node.kind] || '採集') + '成功，獲得 ' +
        node.itemId + ' ×' + qty + (rare ? '（稀有豐收！）' : '')
    };
  };

  /* 世界推進：時鐘、天氣（每小時機率轉移）、商店補貨、
     採集重生清理、事件到期與隨機新事件。
     回傳彙總報告供 UI 顯示通知。 */
  RPG.tickWorld = function (world, minutes, rng) {
    var report = {
      clockEvents: [], weatherChanges: [], restocked: [],
      respawned: [], expiredEvents: [], newEvents: [], minutes: 0
    };
    if (!world || !isNum(minutes) || minutes <= 0) return report;
    if (!world.clock) world.clock = RPG.createClock(480);
    if (!world.weather) world.weather = {};
    if (!world.shopStates) world.shopStates = {};
    if (!world.gatherRespawns) world.gatherRespawns = {};
    if (!Array.isArray(world.activeEvents)) world.activeEvents = [];
    var random = worldRng(world, rng);
    var step = Math.floor(minutes);
    report.minutes = step;

    /* 以小時為粒度推進，確保天氣/事件判定落在合理時間點。 */
    var remaining = step;
    while (remaining > 0) {
      var chunk = Math.min(remaining, 60);
      remaining -= chunk;
      report.clockEvents = report.clockEvents.concat(
        RPG.advanceClock(world.clock, chunk));
      world.totalMinutes = (world.totalMinutes || 0) + chunk;
      world.tickCount = (world.tickCount || 0) + 1;

      /* 天氣：每小時每區 35% 機率進行一次馬可夫轉移。 */
      RPG.ZONE_IDS.forEach(function (id) {
        var current = world.weather[id] || allowedWeathers(id)[0];
        if (random() < 0.35 * (chunk / 60)) {
          var next = RPG.rollWeather(id, random, current);
          if (next !== current) {
            world.weather[id] = next;
            report.weatherChanges.push({
              zoneId: id, zoneName: ZONES[id].name,
              from: current, to: next,
              toName: WEATHERS[next].name, icon: WEATHERS[next].icon
            });
          }
        } else if (!world.weather[id]) {
          world.weather[id] = current;
        }
      });

      /* 商店補貨（以小時計）。 */
      RPG.SHOP_IDS.forEach(function (id) {
        if (!world.shopStates[id]) {
          world.shopStates[id] = RPG.createShopState(id);
        }
        var restocked = RPG.restockShop(world.shopStates[id], chunk / 60);
        restocked.forEach(function (r) {
          report.restocked.push({
            shopId: id, itemId: r.itemId, added: r.added, qty: r.qty
          });
        });
      });

      /* 事件到期。 */
      var now = RPG.clockToAbsolute(world.clock);
      var stillActive = [];
      world.activeEvents.forEach(function (e) {
        if (e.expiresAt <= now) report.expiredEvents.push(e);
        else stillActive.push(e);
      });
      world.activeEvents = stillActive;

      /* 隨機新事件：每小時約 4% 在隨機已發現區域觸發。 */
      if (random() < 0.04 * (chunk / 60)) {
        var discoveredIds = Object.keys(world.discovered || {})
          .filter(function (id) { return ZONES[id]; });
        var pool = discoveredIds.length ? discoveredIds : RPG.ZONE_IDS;
        var zoneId = rngPick(random, pool);
        var triggered = RPG.triggerWorldEvent(world, zoneId, random);
        if (triggered) report.newEvents.push(triggered);
      }
    }

    /* 採集重生：清掉已到期的冷卻並回報。 */
    var nowAbs = RPG.clockToAbsolute(world.clock);
    Object.keys(world.gatherRespawns).forEach(function (nodeId) {
      if (world.gatherRespawns[nodeId] <= nowAbs) {
        delete world.gatherRespawns[nodeId];
        report.respawned.push(nodeId);
      }
    });
    return report;
  };

  /* 序列化：純 JSON 安全物件（剔除函式/Set 等不可序列化值）。 */
  RPG.serializeWorld = function (world) {
    if (!world) return null;
    return clone({
      seed: world.seed,
      clock: world.clock,
      weather: world.weather,
      discovered: world.discovered,
      shopStates: world.shopStates,
      gatherRespawns: world.gatherRespawns,
      flags: world.flags,
      events: (world.events || []).slice(-100),
      activeEvents: world.activeEvents,
      totalMinutes: world.totalMinutes,
      tickCount: world.tickCount,
      rngState: world.rngState
    });
  };
  /* 反序列化：容忍舊版/缺欄位存檔，逐項補預設並驗證合法性。 */
  RPG.deserializeWorld = function (data) {
    var parsed = data;
    if (typeof data === 'string') {
      try { parsed = JSON.parse(data); } catch (e) { parsed = null; }
    }
    var world = RPG.createWorldState(
      parsed && parsed.seed != null ? parsed.seed : 1);
    if (!parsed || typeof parsed !== 'object') return world;
    if (parsed.clock) {
      world.clock = normalizeClock(clone(parsed.clock));
    }
    if (parsed.weather && typeof parsed.weather === 'object') {
      RPG.ZONE_IDS.forEach(function (id) {
        var w = parsed.weather[id];
        if (w && WEATHERS[w] && allowedWeathers(id).indexOf(w) >= 0) {
          world.weather[id] = w;
        }
      });
    }
    if (parsed.discovered && typeof parsed.discovered === 'object') {
      world.discovered = {};
      Object.keys(parsed.discovered).forEach(function (id) {
        if (ZONES[id] && parsed.discovered[id]) world.discovered[id] = true;
      });
      world.discovered.town_start = true;
    }
    if (parsed.shopStates && typeof parsed.shopStates === 'object') {
      RPG.SHOP_IDS.forEach(function (id) {
        var saved = parsed.shopStates[id];
        if (!saved || typeof saved !== 'object') return;
        var state = RPG.createShopState(id);
        if (saved.stock && typeof saved.stock === 'object') {
          Object.keys(state.stock).forEach(function (itemId) {
            if (isNum(saved.stock[itemId])) {
              state.stock[itemId] = Math.max(0, Math.floor(saved.stock[itemId]));
            }
          });
        }
        ['hoursSinceRestock', 'totalSold', 'totalBought',
         'goldEarned', 'goldSpent'].forEach(function (f) {
          if (isNum(saved[f])) state[f] = saved[f];
        });
        world.shopStates[id] = state;
      });
    }
    if (parsed.gatherRespawns && typeof parsed.gatherRespawns === 'object') {
      world.gatherRespawns = {};
      Object.keys(parsed.gatherRespawns).forEach(function (k) {
        if (isNum(parsed.gatherRespawns[k])) {
          world.gatherRespawns[k] = parsed.gatherRespawns[k];
        }
      });
    }
    if (parsed.flags && typeof parsed.flags === 'object') {
      world.flags = clone(parsed.flags);
    }
    if (Array.isArray(parsed.events)) world.events = clone(parsed.events);
    if (Array.isArray(parsed.activeEvents)) {
      var now = RPG.clockToAbsolute(world.clock);
      world.activeEvents = parsed.activeEvents.filter(function (e) {
        return e && RPG.getWorldEvent(e.eventId) && e.expiresAt > now;
      }).map(function (e) { return clone(e); });
    }
    if (isNum(parsed.totalMinutes)) world.totalMinutes = parsed.totalMinutes;
    if (isNum(parsed.tickCount)) world.tickCount = parsed.tickCount;
    if (isNum(parsed.rngState)) world.rngState = parsed.rngState >>> 0;
    return world;
  };

  /* ---------------- 旅行遭遇 ---------------- */

  /* 遭遇機率：依區域類型為基底，夜晚/天氣/事件/滿月疊加。 */
  RPG.encounterChance = function (zone, options) {
    var z = RPG.getZone(zone);
    if (!z || z.safeZone || !z.spawnTable.length) return 0;
    var opts = options || {};
    var base = z.type === 'dungeon' ? 0.5 : 0.32;
    base += z.danger * 0.015;
    if (opts.isNight) base *= 1.4;
    var weatherId = opts.weather || opts.weatherId;
    if (weatherId) base *= RPG.weatherEffects(weatherId).spawnMult;
    if (isNum(opts.spawnMult)) base *= opts.spawnMult;
    if (opts.world) {
      base *= RPG.activeEventEffects(opts.world, z.id).spawnMult;
      if (RPG.moonPhase(opts.world.clock).isFullMoon && opts.isNight) {
        base *= 1.25;
      }
    }
    return clamp(base, 0, 0.95);
  };

  /* 擲遭遇：回傳 null 或 {enemies:[{enemyId,count}], ambush, ...}。
     只回傳 enemyId 字串，實例化是 enemies 模組的工作。 */
  RPG.rollEncounter = function (zone, rng, options) {
    var z = RPG.getZone(zone);
    if (!z || !z.spawnTable.length) return null;
    var opts = options || {};
    var random = normalizeRng(rng, hashSeed('encounter', z.id));
    var chance = opts.force ? 1 : RPG.encounterChance(z, opts);
    if (random() >= chance) return null;

    var weatherId = opts.weather || opts.weatherId || 'clear';
    var eventFx = opts.world
      ? RPG.activeEventEffects(opts.world, z.id)
      : { ambushBonus: 0, rareSpawnBonus: 0 };

    function pickSpecies() {
      var entry = weightedPick(random, z.spawnTable, function (e) {
        var w = e.weight;
        /* 夜晚：亡靈/影系/蝙蝠類出沒率提升（以 id 關鍵字判斷）。 */
        if (opts.isNight &&
            /skeleton|ghost|zombie|bat|shadow|vampire|wraith|death/.test(e.enemyId)) {
          w *= 1.8;
        }
        if (weatherId === 'storm' && /elemental|djinn/.test(e.enemyId)) w *= 1.6;
        if (weatherId === 'fog' && /ghost|wraith|shadow/.test(e.enemyId)) w *= 1.7;
        if (/boss/.test(e.enemyId)) w *= 0.3 + eventFx.rareSpawnBonus * 2;
        return w;
      });
      return entry;
    }
    function groupCount(entry) {
      var range = entry.group || [1, 2];
      var count = rngInt(random, range[0], range[1]);
      if (opts.isNight && random() < 0.2) count += 1;
      if (isNum(opts.partySize) && opts.partySize > 2 && random() < 0.3) {
        count += 1;
      }
      return Math.max(1, count);
    }

    var enemies = [];
    var first = pickSpecies();
    if (!first) return null;
    enemies.push({ enemyId: first.enemyId, count: groupCount(first) });
    /* 25% 機率混入第二種怪物（不同種）。 */
    if (random() < 0.25 && z.spawnTable.length > 1) {
      var second = pickSpecies();
      if (second && second.enemyId !== first.enemyId) {
        enemies.push({ enemyId: second.enemyId, count: groupCount(second) });
      }
    }
    var ambushChance = 0.08 +
      (opts.isNight ? 0.12 : 0) +
      (RPG.weatherEffects(weatherId).encounterAmbushBonus || 0) +
      (eventFx.ambushBonus || 0);
    var totalCount = enemies.reduce(function (s, e) { return s + e.count; }, 0);
    return {
      zoneId: z.id, zoneName: z.name,
      enemies: enemies, totalCount: totalCount,
      ambush: random() < clamp(ambushChance, 0, 0.8),
      suggestedLevel: rngInt(random, z.levelRange[0], z.levelRange[1]),
      isNight: !!opts.isNight, weather: weatherId,
      elite: random() < 0.05 + eventFx.rareSpawnBonus
    };
  };

  /* 模擬一段步行旅行：逐跳擲遭遇、推進時間與天氣變化。
     回傳行程報告；實際戰鬥由呼叫端依 encounters 處理。 */
  RPG.simulateTravel = function (world, fromZone, toZone, rng) {
    var path = RPG.zonePath(fromZone, toZone);
    if (!path) return { ok: false, reason: '無路可達' };
    var random = worldRng(world, rng);
    var encounters = [];
    var minutesTotal = 0;
    for (var i = 1; i < path.length; i++) {
      var zoneId = path[i];
      var weatherId = world && world.weather ? world.weather[zoneId] : 'clear';
      var minutes = RPG.travelTimeMinutes(path[i - 1], zoneId, {
        weatherId: weatherId, clock: world && world.clock
      }) || 45;
      minutesTotal += minutes;
      var enc = RPG.rollEncounter(zoneId, random, {
        isNight: world ? RPG.isNight(world.clock) : false,
        weather: weatherId, world: world
      });
      if (enc) encounters.push(enc);
      if (world) {
        RPG.tickWorld(world, minutes, random);
        RPG.discoverZone(world, zoneId);
      }
    }
    return {
      ok: true, path: path, hops: path.length - 1,
      minutes: minutesTotal, encounters: encounters,
      arrivedAt: world ? RPG.formatClock(world.clock) : null
    };
  };

  /* ---------------- 小地圖 / 世界地圖 / 區域查詢 ---------------- */

  var MINIMAP_CHARS = {};
  MINIMAP_CHARS[TILE.GRASS] = '.';
  MINIMAP_CHARS[TILE.FOREST] = 'T';
  MINIMAP_CHARS[TILE.WATER] = '~';
  MINIMAP_CHARS[TILE.MOUNTAIN] = '^';
  MINIMAP_CHARS[TILE.ROAD] = '=';
  MINIMAP_CHARS[TILE.SAND] = ':';
  MINIMAP_CHARS[TILE.SNOW] = '*';
  MINIMAP_CHARS[TILE.LAVA] = '!';
  MINIMAP_CHARS[TILE.SWAMP] = '%';
  MINIMAP_CHARS[TILE.FLOOR] = '_';
  MINIMAP_CHARS[TILE.WALL] = '#';
  MINIMAP_CHARS[TILE.BRIDGE] = '+';
  MINIMAP_CHARS[TILE.FLOWER] = ',';
  MINIMAP_CHARS[TILE.ROCK] = 'o';
  RPG.MINIMAP_CHARS = MINIMAP_CHARS;

  /* 小地圖資料：字串列網格 + 標記（POI/出口/玩家），渲染器直接用。
     options: {radius} 只截取玩家周圍；{fog:Set/array of "x,y"} 戰爭迷霧。 */
  RPG.minimapData = function (map, pois, player, options) {
    if (!map || !map.tiles) return null;
    var opts = options || {};
    var poiList = pois || map.pois || [];
    var x0 = 0, y0 = 0, x1 = map.w - 1, y1 = map.h - 1;
    if (isNum(opts.radius) && player) {
      x0 = clampInt(player.x - opts.radius, 0, map.w - 1);
      x1 = clampInt(player.x + opts.radius, 0, map.w - 1);
      y0 = clampInt(player.y - opts.radius, 0, map.h - 1);
      y1 = clampInt(player.y + opts.radius, 0, map.h - 1);
    }
    var fog = null;
    if (opts.fog) {
      fog = {};
      var fogList = typeof opts.fog.forEach === 'function'
        ? Array.from(opts.fog) : opts.fog;
      fogList.forEach(function (k) { fog[k] = true; });
    }
    var rows = [];
    for (var y = y0; y <= y1; y++) {
      var row = '';
      for (var x = x0; x <= x1; x++) {
        if (fog && !fog[key2(x, y)]) row += ' ';
        else row += MINIMAP_CHARS[map.tiles[y][x]] || '?';
      }
      rows.push(row);
    }
    function marker(kind, obj, extra) {
      var m = {
        kind: kind, x: obj.x - x0, y: obj.y - y0,
        worldX: obj.x, worldY: obj.y
      };
      if (extra) {
        for (var k in extra) m[k] = extra[k];
      }
      return m;
    }
    var markers = [];
    poiList.forEach(function (p) {
      if (p.x < x0 || p.x > x1 || p.y < y0 || p.y > y1) return;
      markers.push(marker('poi', p, {
        id: p.id, name: p.name, poiKind: p.kind,
        icon: POI_KIND_ICONS[p.kind] || '📍'
      }));
    });
    (map.exits || []).forEach(function (e) {
      if (e.x < x0 || e.x > x1 || e.y < y0 || e.y > y1) return;
      markers.push(marker('exit', e, {
        to: e.to, label: e.label, icon: '🚪'
      }));
    });
    (map.gatherNodes || []).forEach(function (g) {
      if (g.x < x0 || g.x > x1 || g.y < y0 || g.y > y1) return;
      markers.push(marker('gather', g, {
        id: g.id, gatherKind: g.kind, itemId: g.itemId, icon: '🌿'
      }));
    });
    if (player) {
      markers.push(marker('player', player, { icon: '🧭' }));
    }
    return {
      zoneId: map.zoneId, zoneName: map.zoneName,
      originX: x0, originY: y0,
      w: x1 - x0 + 1, h: y1 - y0 + 1,
      rows: rows, markers: markers,
      legend: clone(MINIMAP_CHARS)
    };
  };

  /* 世界地圖資料：節點（含 mapX/mapY）+ 去重邊，供 UI 畫圖。 */
  RPG.worldMapData = function (worldState) {
    var nodes = RPG.ZONE_IDS.map(function (id) {
      var z = ZONES[id];
      return {
        id: id, name: z.name, icon: z.icon, type: z.type,
        x: z.mapX, y: z.mapY, mapX: z.mapX, mapY: z.mapY,
        levelRange: z.levelRange.slice(), danger: z.danger,
        safeZone: z.safeZone,
        discovered: worldState ? RPG.isDiscovered(worldState, id) : null,
        weather: worldState && worldState.weather
          ? worldState.weather[id] : null,
        weatherIcon: worldState && worldState.weather &&
          WEATHERS[worldState.weather[id]]
          ? WEATHERS[worldState.weather[id]].icon : null
      };
    });
    var edgeSeen = {};
    var edges = [];
    RPG.ZONE_IDS.forEach(function (id) {
      RPG.zoneNeighbors(id).forEach(function (nb) {
        var k = [id, nb].sort().join('|');
        if (edgeSeen[k]) return;
        edgeSeen[k] = true;
        edges.push({ from: id, to: nb });
      });
    });
    return { nodes: nodes, edges: edges };
  };

  /* zoneAt 多載：
     zoneAt(worldState, zoneId) -> 區域 + 天氣/已發現/事件摘要
     zoneAt(mapX, mapY)         -> 世界地圖座標最近的區域
     zoneAt(zoneId)             -> 區域定義 */
  RPG.zoneAt = function (a, b) {
    if (isNum(a) && isNum(b)) {
      var best = null, bestDist = Infinity;
      RPG.ZONE_IDS.forEach(function (id) {
        var z = ZONES[id];
        var d = euclid(a, b, z.mapX, z.mapY);
        if (d < bestDist) { best = z; bestDist = d; }
      });
      return best ? { zone: best, distance: Math.round(bestDist * 10) / 10 }
        : null;
    }
    if (a && typeof a === 'object' && typeof b === 'string') {
      var zone = RPG.getZone(b);
      if (!zone) return null;
      var weatherId = a.weather ? a.weather[b] : null;
      return {
        zone: zone, zoneId: b,
        weather: weatherId,
        weatherName: weatherId && WEATHERS[weatherId]
          ? WEATHERS[weatherId].name : null,
        weatherIcon: weatherId && WEATHERS[weatherId]
          ? WEATHERS[weatherId].icon : null,
        discovered: RPG.isDiscovered(a, b),
        phase: a.clock ? RPG.clockPhase(a.clock) : null,
        light: a.clock ? RPG.effectiveLight(a.clock, weatherId) : null,
        eventEffects: RPG.activeEventEffects(a, b),
        shops: RPG.shopsInZone(b).map(function (s) { return s.id; })
      };
    }
    if (typeof a === 'string') return RPG.getZone(a);
    return null;
  };

  /* 環境氛圍鍵：給音效/渲染模組的 ambient 選擇（依時段變化）。 */
  RPG.ambientFor = function (zoneId, clock, weatherId) {
    var z = RPG.getZone(zoneId);
    if (!z) return 'field_day';
    var base = z.ambient || 'field_day';
    var phase = clock ? RPG.clockPhase(clock) : 'day';
    var suffix = phase === 'night' ? '_night'
      : phase === 'dawn' ? '_dawn'
      : phase === 'dusk' ? '_dusk' : '_day';
    var stem = base.replace(/_(day|night|dawn|dusk)$/, '');
    var key = stem + suffix;
    if (weatherId === 'rain' || weatherId === 'storm') key += '_rain';
    if (weatherId === 'snow') key += '_snow';
    return key;
  };
  /* 音樂鍵：boss 區或精英遭遇時切 boss 曲。 */
  RPG.musicFor = function (zoneId, options) {
    var z = RPG.getZone(zoneId);
    var opts = options || {};
    if (opts.inCombat && (opts.elite || opts.boss)) return 'boss';
    if (opts.inCombat) return 'battle';
    return z ? z.music : 'field';
  };
  /* 天空顏色漸層（示意）：依光照與天氣回傳三段色，渲染器可直接用。 */
  RPG.skyColors = function (clock, weatherId) {
    var light = RPG.effectiveLight(clock, weatherId);
    var phase = RPG.clockPhase(clock);
    function mix(c1, c2, t) {
      return [
        Math.round(lerp(c1[0], c2[0], t)),
        Math.round(lerp(c1[1], c2[1], t)),
        Math.round(lerp(c1[2], c2[2], t))
      ];
    }
    function css(rgb) {
      return 'rgb(' + rgb[0] + ',' + rgb[1] + ',' + rgb[2] + ')';
    }
    var top, mid, bottom;
    if (phase === 'dawn' || phase === 'dusk') {
      top = mix([40, 40, 90], [90, 90, 160], light);
      mid = mix([200, 110, 70], [240, 160, 90], light);
      bottom = mix([240, 170, 100], [255, 205, 140], light);
    } else if (light < 0.3) {
      top = [8, 10, 32]; mid = [16, 20, 52]; bottom = [28, 32, 66];
    } else {
      top = mix([70, 130, 200], [90, 160, 235], light);
      mid = mix([140, 185, 230], [170, 210, 245], light);
      bottom = mix([200, 225, 245], [225, 240, 252], light);
    }
    if (weatherId === 'storm' || weatherId === 'sandstorm') {
      top = mix(top, [70, 70, 80], 0.5);
      mid = mix(mid, [100, 100, 105], 0.5);
      bottom = mix(bottom, [130, 128, 120], 0.5);
    }
    if (weatherId === 'aurora' && phase === 'night') {
      mid = mix(mid, [60, 220, 160], 0.35);
      top = mix(top, [90, 60, 180], 0.3);
    }
    return { top: css(top), mid: css(mid), bottom: css(bottom), light: light };
  };

  /* ---------------- 資料驗證與摘要 ---------------- */

  /* 完整性檢查：連接目標、商店區域、spawn 表、POI 座標等。
     回傳 {ok, errors[], warnings[]}，供整合測試與開發除錯。 */
  RPG.validateWorldData = function () {
    var errors = [];
    var warnings = [];
    if (RPG.ZONE_IDS.length < 12) {
      errors.push('區域數量不足 12：' + RPG.ZONE_IDS.length);
    }
    RPG.ZONE_IDS.forEach(function (id) {
      var z = ZONES[id];
      if (!z.name) errors.push(id + ' 缺少名稱');
      if (['town', 'wilderness', 'dungeon'].indexOf(z.type) < 0) {
        errors.push(id + ' type 不合法：' + z.type);
      }
      if (z.levelRange[0] > z.levelRange[1]) {
        errors.push(id + ' levelRange 顛倒');
      }
      z.connections.forEach(function (c) {
        if (!ZONES[c.to]) errors.push(id + ' 連接到不存在的區域 ' + c.to);
        if (c.x < 0 || c.x >= z.size.w || c.y < 0 || c.y >= z.size.h) {
          warnings.push(id + ' 出口座標超出地圖：' + c.to);
        }
        var back = ZONES[c.to] && ZONES[c.to].connections.some(function (bc) {
          return bc.to === id;
        });
        if (!back) warnings.push(id + ' -> ' + c.to + ' 缺少反向連接');
      });
      z.pois.forEach(function (p) {
        if (p.x < 0 || p.x >= z.size.w || p.y < 0 || p.y >= z.size.h) {
          warnings.push(id + ' POI 座標超出地圖：' + p.id);
        }
      });
      z.spawnTable.forEach(function (s) {
        if (!s.enemyId || !(s.weight > 0)) {
          errors.push(id + ' spawnTable 條目不合法');
        }
      });
      if (z.type !== 'town' && !z.spawnTable.length) {
        warnings.push(id + ' 非城鎮但 spawnTable 為空');
      }
      z.weatherTypes.forEach(function (w) {
        if (!WEATHERS[w]) errors.push(id + ' 天氣不合法：' + w);
      });
      z.gatherNodes.forEach(function (g) {
        if (['herb', 'ore', 'tree', 'fish'].indexOf(g.kind) < 0) {
          errors.push(id + ' 採集種類不合法：' + g.kind);
        }
      });
    });
    if (RPG.SHOP_IDS.length < 10) {
      errors.push('商店數量不足 10：' + RPG.SHOP_IDS.length);
    }
    RPG.SHOP_IDS.forEach(function (id) {
      var s = SHOPS[id];
      if (!ZONES[s.zone]) errors.push(id + ' 所在區域不存在：' + s.zone);
      if (!s.stock.length) warnings.push(id + ' 沒有任何庫存');
      s.stock.forEach(function (entry) {
        if (!(entry.qty > 0) || !(entry.restockHours > 0)) {
          errors.push(id + ' 庫存條目不合法：' + entry.itemId);
        }
      });
      s.specials.forEach(function (itemId) {
        var inStock = s.stock.some(function (e) { return e.itemId === itemId; });
        if (!inStock) warnings.push(id + ' 特價品不在庫存中：' + itemId);
      });
    });
    if (WORLD_EVENTS.length < 10) {
      errors.push('世界事件不足 10：' + WORLD_EVENTS.length);
    }
    /* 全圖連通性：從起始鎮應能到達所有區域。 */
    var reachable = RPG.reachableZones('town_start');
    if (reachable.length !== RPG.ZONE_IDS.length) {
      errors.push('區域圖不連通：僅 ' + reachable.length + '/' +
        RPG.ZONE_IDS.length + ' 可達');
    }
    return { ok: errors.length === 0, errors: errors, warnings: warnings };
  };

  RPG.zoneSummary = function (zoneId, worldState) {
    var z = RPG.getZone(zoneId);
    if (!z) return null;
    var typeNames = { town: '城鎮', wilderness: '野外', dungeon: '地城' };
    var summary = {
      id: z.id, name: z.name, icon: z.icon, type: z.type,
      typeName: typeNames[z.type], desc: z.desc,
      levelText: 'Lv.' + z.levelRange[0] + '–' + z.levelRange[1],
      danger: RPG.zoneDangerRating(z.id),
      neighbors: RPG.zoneNeighbors(z.id).map(function (id) {
        return { id: id, name: ZONES[id].name, icon: ZONES[id].icon };
      }),
      pois: z.pois.map(function (p) {
        return {
          id: p.id, name: p.name, kind: p.kind,
          kindName: POI_KIND_NAMES[p.kind], icon: POI_KIND_ICONS[p.kind]
        };
      }),
      shops: RPG.shopsInZone(z.id).map(function (s) {
        return { id: s.id, name: s.name, kind: s.kind };
      }),
      npcCount: z.npcIds.length,
      gatherCount: z.gatherNodes.length,
      safeZone: z.safeZone
    };
    if (worldState) {
      var info = RPG.zoneAt(worldState, z.id);
      summary.weather = info.weather;
      summary.weatherName = info.weatherName;
      summary.discovered = info.discovered;
    }
    return summary;
  };

  /* 世界總覽統計（給除錯面板 / 成就系統）。 */
  RPG.worldStats = function (worldState) {
    var stats = {
      zoneCount: RPG.ZONE_IDS.length,
      townCount: RPG.zonesByType('town').length,
      wildernessCount: RPG.zonesByType('wilderness').length,
      dungeonCount: RPG.zonesByType('dungeon').length,
      shopCount: RPG.SHOP_IDS.length,
      eventCount: WORLD_EVENTS.length,
      weatherCount: RPG.WEATHER_IDS.length,
      npcCount: 0, poiCount: 0, gatherCount: 0, enemySpecies: 0
    };
    var species = {};
    RPG.ZONE_IDS.forEach(function (id) {
      var z = ZONES[id];
      stats.npcCount += z.npcIds.length;
      stats.poiCount += z.pois.length;
      stats.gatherCount += z.gatherNodes.length;
      z.spawnTable.forEach(function (s) { species[s.enemyId] = true; });
    });
    stats.enemySpecies = Object.keys(species).length;
    if (worldState) {
      stats.discovered = RPG.discoveredCount(worldState);
      stats.day = worldState.clock ? worldState.clock.day : null;
      stats.activeEvents = (worldState.activeEvents || []).length;
    }
    return stats;
  };

  /* 匯出內部小工具供同模組其他檔案（rpg-*.js）共用，避免重複實作。 */
  RPG.worldUtils = {
    clamp: clamp, clampInt: clampInt, lerp: lerp, clone: clone,
    hashString: hashString, hashSeed: hashSeed, mulberry32: mulberry32,
    normalizeRng: normalizeRng, rngInt: rngInt, rngRange: rngRange,
    rngPick: rngPick, rngChance: rngChance, rngShuffle: rngShuffle,
    weightedPick: weightedPick, manhattan: manhattan,
    chebyshev: chebyshev, euclid: euclid, smoothstep: smoothstep
  };
})();
