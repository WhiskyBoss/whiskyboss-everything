var KOS = globalThis.KOS || (globalThis.KOS = {});
(function () {
  'use strict';
  var RPG = KOS.rpg = KOS.rpg || {};

  /* ============================================================
     WhiskyBoss Everything — RPG 程序化地城 (rpg-dungeon)
     純邏輯、零外部相依、可在 Node vm 以 stub KOS 載入。
     涵蓋：四種地城產生器（BSP／房間+MST／細胞自動機洞窟／
     遞迴回溯迷宮）、連通性修復、A* 尋路、視線與遞迴陰影
     投射 FOV、陷阱／寶箱／擬態怪、密室與上鎖門、主題與
     命名、難度評估、序列化、驗證，以及六種謎題房狀態機。
     介面文字為 zh-TW。兄弟模組（rpg-items 的 generateLoot、
     rpg-enemies 的家族表等）一律在呼叫當下解析並有後備路徑，
     因此本檔可單獨載入、單獨測試，不依賴載入順序。
     座標慣例：tiles[y][x]，x 向右、y 向下，原點在左上角。
     ============================================================ */

  /* ---------------- 基礎工具 ---------------- */

  function isNum(v) { return typeof v === 'number' && isFinite(v); }
  function clamp(v, min, max) {
    if (!isNum(v)) v = min;
    if (min > max) { var t = min; min = max; max = t; }
    if (v < min) return min;
    if (v > max) return max;
    return v;
  }
  function clamp01(v) { return clamp(v, 0, 1); }
  function int(v, fallback) {
    v = Math.floor(Number(v));
    return isFinite(v) ? v : (fallback || 0);
  }
  function str(v, fallback) {
    return (typeof v === 'string' && v.length) ? v : (fallback || '');
  }
  function arr(v) { return Array.isArray(v) ? v : []; }
  function obj(v) { return (v && typeof v === 'object' && !Array.isArray(v)) ? v : {}; }
  function has(o, k) { return !!o && Object.prototype.hasOwnProperty.call(o, k); }
  function isSetLike(v) {
    // 鴨子型別判斷：Node vm 跨 realm 時 instanceof Set 會失敗。
    return !!v && typeof v.has === 'function' &&
      typeof v.add === 'function' && typeof v.forEach === 'function';
  }
  function deepClone(v) {
    if (v === null || typeof v !== 'object') return v;
    if (isSetLike(v)) {
      var cloned = new Set();
      v.forEach(function (item) { cloned.add(deepClone(item)); });
      return cloned;
    }
    if (Array.isArray(v)) {
      var out = [];
      for (var i = 0; i < v.length; i++) out.push(deepClone(v[i]));
      return out;
    }
    var copy = {};
    for (var k in v) if (has(v, k)) copy[k] = deepClone(v[k]);
    return copy;
  }
  function dist(ax, ay, bx, by) {
    var dx = bx - ax, dy = by - ay;
    return Math.sqrt(dx * dx + dy * dy);
  }
  function manhattan(ax, ay, bx, by) {
    return Math.abs(bx - ax) + Math.abs(by - ay);
  }
  function chebyshev(ax, ay, bx, by) {
    return Math.max(Math.abs(bx - ax), Math.abs(by - ay));
  }
  function key(x, y) { return x + ',' + y; }
  function parseKey(k) {
    var parts = String(k).split(',');
    return { x: int(parts[0], 0), y: int(parts[1], 0) };
  }
  function shuffle(list, rng) {
    var out = list.slice();
    for (var i = out.length - 1; i > 0; i--) {
      var j = Math.floor(rngNext(rng) * (i + 1));
      var t = out[i]; out[i] = out[j]; out[j] = t;
    }
    return out;
  }
  function weightedPick(entries, rng) {
    // entries: [{value, weight}]，權重 <= 0 的項目永遠不會被選中。
    var total = 0, i;
    for (i = 0; i < entries.length; i++) {
      if (entries[i].weight > 0) total += entries[i].weight;
    }
    if (total <= 0) return entries.length ? entries[0].value : null;
    var roll = rngNext(rng) * total;
    for (i = 0; i < entries.length; i++) {
      if (entries[i].weight <= 0) continue;
      roll -= entries[i].weight;
      if (roll < 0) return entries[i].value;
    }
    return entries[entries.length - 1].value;
  }
  function pad2(n) { return (n < 10 ? '0' : '') + n; }

  /* ---------------- 隨機數（自有後備） ----------------
     所有接受 rng 的函式都容忍四種形狀：函式 rng()、物件
     {next()}、物件 {random()}，以及省略（改用 Math.random）。
     種子產生優先借用兄弟模組的 RPG.makeRng，否則用本檔的
     mulberry32，確保同一種子永遠產生同一座地城。 */

  function hashSeed(seed) {
    if (isNum(seed)) return (Math.floor(seed) >>> 0) || 0x9e3779b9;
    var s = String(seed == null ? 'kavalan-dungeon' : seed);
    var h = 2166136261 >>> 0;
    for (var i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return (h >>> 0) || 0x9e3779b9;
  }

  function ownMakeRng(seed) {
    var state = hashSeed(seed);
    function next() {
      state = (state + 0x6d2b79f5) >>> 0;
      var t = state;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    }
    var rng = function () { return next(); };
    rng.next = next;
    rng.random = next;
    rng.range = function (min, max) { return min + next() * (max - min); };
    rng.int = function (min, max) {
      if (max < min) { var t = min; min = max; max = t; }
      return min + Math.floor(next() * (max - min + 1));
    };
    rng.chance = function (p) { return next() < clamp01(p); };
    rng.pick = function (list) {
      return list && list.length ? list[Math.floor(next() * list.length)] : null;
    };
    rng.seed = state;
    return rng;
  }

  function makeRng(seed) {
    if (typeof RPG.makeRng === 'function' && RPG.makeRng !== makeRng) {
      try {
        var r = RPG.makeRng(seed);
        if (r && (typeof r === 'function' || typeof r.next === 'function' ||
                  typeof r.random === 'function')) return r;
      } catch (e) { /* 兄弟模組失敗時退回自有 rng */ }
    }
    return ownMakeRng(seed);
  }

  function rngNext(rng) {
    if (typeof rng === 'function') {
      var v = rng();
      return isNum(v) ? clamp01(v) : Math.random();
    }
    if (rng && typeof rng.next === 'function') return clamp01(rng.next());
    if (rng && typeof rng.random === 'function') return clamp01(rng.random());
    return Math.random();
  }
  function rngInt(rng, min, max) {
    if (max < min) { var t = min; min = max; max = t; }
    if (rng && typeof rng.int === 'function') {
      try { return clamp(int(rng.int(min, max), min), min, max); }
      catch (e) { /* 落到下方通用路徑 */ }
    }
    return min + Math.floor(rngNext(rng) * (max - min + 1));
  }
  function rngRange(rng, min, max) { return min + rngNext(rng) * (max - min); }
  function rngChance(rng, p) { return rngNext(rng) < clamp01(p); }
  function rngPick(rng, list) {
    if (!list || !list.length) return null;
    return list[Math.floor(rngNext(rng) * list.length)];
  }
  function rngRoll(rng, sides) { return rngInt(rng, 1, Math.max(1, sides)); }

  RPG.dungeonMakeRng = ownMakeRng;
  if (typeof RPG.makeRng !== 'function') RPG.makeRng = ownMakeRng;

  /* ---------------- 角色屬性讀取（容忍多種形狀） ----------------
     陷阱／寶箱結算需要角色的敏捷、感知、等級等數值。兄弟
     模組的角色物件形狀未定，因此逐一嘗試常見欄位路徑，
     找不到就用合理預設值，絕不丟例外。 */

  function charStat(char, names, fallback) {
    var c = obj(char);
    var pools = [c, obj(c.stats), obj(c.attributes), obj(c.derived), obj(c.skills)];
    for (var p = 0; p < pools.length; p++) {
      for (var i = 0; i < names.length; i++) {
        if (isNum(pools[p][names[i]])) return pools[p][names[i]];
      }
    }
    return fallback;
  }
  function charLevel(char, fallback) {
    return clamp(int(charStat(char, ['level', 'lv'], fallback || 1), fallback || 1), 1, 99);
  }
  function abilityMod(score) {
    // 屬性 10 為基準，每 2 點 ±1；若傳入的已是修正值（小數字）
    // 也能運作：呼叫端會先判斷量級。
    if (!isNum(score)) return 0;
    return Math.floor((score - 10) / 2);
  }
  function charMod(char, names, fallbackScore) {
    var score = charStat(char, names, fallbackScore);
    // 若欄位名本身帶 Mod/bonus，視為已算好的修正值。
    for (var i = 0; i < names.length; i++) {
      if (/mod|bonus/i.test(names[i]) &&
          isNum(charStat(char, [names[i]], NaN))) {
        return charStat(char, [names[i]], 0);
      }
    }
    return abilityMod(score);
  }
  function charName(char) {
    var c = obj(char);
    return str(c.name, str(c.displayName, '冒險者'));
  }
  function applyDamageToChar(char, damage) {
    var c = obj(char);
    if (isNum(c.hp)) {
      c.hp = Math.max(0, c.hp - damage);
      return c.hp;
    }
    if (isNum(c.health)) {
      c.health = Math.max(0, c.health - damage);
      return c.health;
    }
    return null;
  }
  function applyStatusToChar(char, status, duration) {
    if (!status) return false;
    var c = obj(char);
    if (!Array.isArray(c.statuses)) {
      if (!Array.isArray(c.statusEffects)) return false;
      c.statusEffects.push({ id: status, turns: duration || 3 });
      return true;
    }
    for (var i = 0; i < c.statuses.length; i++) {
      var s = c.statuses[i];
      if (s === status) return true;
      if (s && s.id === status) {
        s.turns = Math.max(s.turns || 0, duration || 3);
        return true;
      }
    }
    c.statuses.push({ id: status, turns: duration || 3 });
    return true;
  }

  /* ---------------- 地磚代碼 ---------------- */

  var DTILE = {
    WALL: 0, FLOOR: 1, DOOR: 2, STAIRS_DOWN: 3, STAIRS_UP: 4,
    TRAP: 5, CHEST: 6, SECRET_WALL: 7, WATER: 8, LAVA: 9,
    ALTAR: 10, FOUNTAIN: 11
  };
  RPG.DTILE = deepClone(DTILE);

  var TILE_INFO = {};
  TILE_INFO[DTILE.WALL] = { id: 'wall', name: '牆壁', icon: '🧱', glyph: '#', walkable: false, opaque: true, moveCost: Infinity };
  TILE_INFO[DTILE.FLOOR] = { id: 'floor', name: '地板', icon: '⬜', glyph: '.', walkable: true, opaque: false, moveCost: 1 };
  TILE_INFO[DTILE.DOOR] = { id: 'door', name: '門', icon: '🚪', glyph: '+', walkable: true, opaque: true, moveCost: 1.2 };
  TILE_INFO[DTILE.STAIRS_DOWN] = { id: 'stairs_down', name: '下行樓梯', icon: '⬇️', glyph: '>', walkable: true, opaque: false, moveCost: 1 };
  TILE_INFO[DTILE.STAIRS_UP] = { id: 'stairs_up', name: '上行樓梯', icon: '⬆️', glyph: '<', walkable: true, opaque: false, moveCost: 1 };
  TILE_INFO[DTILE.TRAP] = { id: 'trap', name: '陷阱', icon: '⚠️', glyph: '^', walkable: true, opaque: false, moveCost: 1 };
  TILE_INFO[DTILE.CHEST] = { id: 'chest', name: '寶箱', icon: '🧰', glyph: '$', walkable: true, opaque: false, moveCost: 1 };
  TILE_INFO[DTILE.SECRET_WALL] = { id: 'secret_wall', name: '密牆', icon: '🧱', glyph: '#', walkable: false, opaque: true, moveCost: Infinity };
  TILE_INFO[DTILE.WATER] = { id: 'water', name: '水池', icon: '💧', glyph: '~', walkable: true, opaque: false, moveCost: 3 };
  TILE_INFO[DTILE.LAVA] = { id: 'lava', name: '熔岩', icon: '🌋', glyph: '=', walkable: false, opaque: false, moveCost: Infinity };
  TILE_INFO[DTILE.ALTAR] = { id: 'altar', name: '祭壇', icon: '🕯️', glyph: '_', walkable: true, opaque: false, moveCost: 1 };
  TILE_INFO[DTILE.FOUNTAIN] = { id: 'fountain', name: '噴泉', icon: '⛲', glyph: 'o', walkable: true, opaque: false, moveCost: 1 };
  RPG.DTILE_INFO = deepClone(TILE_INFO);
  var WALKABLE = [], OPAQUE = [], MOVE_COST = [];
  for (var ti = 0; ti <= 11; ti++) {
    WALKABLE[ti] = !!TILE_INFO[ti].walkable;
    OPAQUE[ti] = !!TILE_INFO[ti].opaque;
    MOVE_COST[ti] = TILE_INFO[ti].moveCost;
  }

  function tileInfo(code) {
    return TILE_INFO[code] || TILE_INFO[DTILE.WALL];
  }
  RPG.tileInfo = function (code) { return deepClone(tileInfo(code)); };
  RPG.tileName = function (code) { return tileInfo(code).name; };
  RPG.isWalkableTile = function (code, throughSecret) {
    if (throughSecret && code === DTILE.SECRET_WALL) return true;
    return !!tileInfo(code).walkable;
  };
  RPG.isOpaqueTile = function (code) { return !!tileInfo(code).opaque; };

  function inBounds(floor, x, y) {
    return !!floor && x >= 0 && y >= 0 && x < floor.w && y < floor.h;
  }
  function tileAt(floor, x, y) {
    if (!floor || x < 0 || y < 0 || x >= floor.w || y >= floor.h) {
      return DTILE.WALL;
    }
    var row = floor.tiles[y];
    if (!row) return DTILE.WALL;
    var code = row[x];
    return typeof code === 'number' ? code : DTILE.WALL;
  }
  function setTile(floor, x, y, code) {
    if (!inBounds(floor, x, y)) return false;
    floor.tiles[y][x] = code;
    return true;
  }
  RPG.tileAt = tileAt;
  RPG.inDungeonBounds = inBounds;

  var DIRS4 = [
    { dx: 1, dy: 0, name: '東' }, { dx: -1, dy: 0, name: '西' },
    { dx: 0, dy: 1, name: '南' }, { dx: 0, dy: -1, name: '北' }
  ];
  var DIRS8 = DIRS4.concat([
    { dx: 1, dy: 1, name: '東南' }, { dx: 1, dy: -1, name: '東北' },
    { dx: -1, dy: 1, name: '西南' }, { dx: -1, dy: -1, name: '西北' }
  ]);
  RPG.DUNGEON_DIRS4 = deepClone(DIRS4);
  RPG.DUNGEON_DIRS8 = deepClone(DIRS8);

  /* ---------------- 敵人家族池 ----------------
     enemyId 字串與 rpg-enemies 的家族 id 對齊（beast／undead／
     demon／elemental／humanoid／dragon／construct／plant／
     insect／aquatic）。若兄弟模組已載入且提供模板表，生成
     時會優先抽真實模板 id；否則用下方的合理後備池。 */

  var ENEMY_POOLS = {
    beast: ['cave_rat', 'dire_wolf', 'cave_bear', 'shadow_panther', 'thorn_boar', 'grave_hyena'],
    undead: ['skeleton', 'zombie', 'ghoul', 'wraith', 'bone_archer', 'crypt_knight', 'lich_acolyte'],
    demon: ['imp', 'hellhound', 'succubus', 'pit_fiend', 'abyss_cultist', 'horned_devil'],
    elemental: ['fire_elemental', 'frost_elemental', 'storm_elemental', 'earth_elemental', 'magma_sprite', 'void_wisp'],
    humanoid: ['goblin', 'orc_raider', 'bandit', 'dark_elf', 'cultist', 'troll', 'ogre'],
    dragon: ['dragon_whelp', 'wyvern', 'drake', 'young_dragon', 'ancient_dragon'],
    construct: ['stone_golem', 'iron_golem', 'animated_armor', 'clockwork_sentry', 'rune_guardian'],
    plant: ['thorn_vine', 'sporecap', 'maneater_flower', 'treant_sapling', 'moss_horror'],
    insect: ['cave_spider', 'giant_centipede', 'acid_beetle', 'wasp_swarm', 'burrower'],
    aquatic: ['deep_lurker', 'sahuagin', 'giant_crab', 'water_weird', 'kraken_spawn']
  };
  var BOSS_POOLS = {
    beast: 'alpha_beast_lord', undead: 'lich_king', demon: 'demon_prince',
    elemental: 'elemental_titan', humanoid: 'warlord', dragon: 'ancient_dragon',
    construct: 'colossus_guardian', plant: 'elder_treant', insect: 'hive_queen',
    aquatic: 'abyssal_leviathan'
  };
  RPG.DUNGEON_ENEMY_POOLS = deepClone(ENEMY_POOLS);
  RPG.DUNGEON_BOSS_POOLS = deepClone(BOSS_POOLS);

  function siblingEnemyIds(family) {
    // 嘗試從 rpg-enemies 的各種可能模板表撈真實 id。
    var tables = [RPG.ENEMY_TEMPLATES, RPG.ENEMIES, RPG.enemyTemplates];
    for (var t = 0; t < tables.length; t++) {
      var table = tables[t];
      if (!table) continue;
      var ids = [];
      var list = Array.isArray(table) ? table : Object.keys(table).map(function (k) {
        var v = table[k];
        return (v && typeof v === 'object') ? v : { id: k };
      });
      for (var i = 0; i < list.length; i++) {
        var e = list[i];
        if (e && e.id && (!family || e.family === family)) ids.push(e.id);
      }
      if (ids.length) return ids;
    }
    if (typeof RPG.enemiesByFamily === 'function') {
      try {
        var got = RPG.enemiesByFamily(family);
        if (Array.isArray(got) && got.length) {
          return got.map(function (e) { return typeof e === 'string' ? e : e.id; })
                    .filter(Boolean);
        }
      } catch (e2) { /* 後備池 */ }
    }
    return null;
  }
  function enemyPoolFor(family) {
    return siblingEnemyIds(family) || ENEMY_POOLS[family] || ENEMY_POOLS.beast;
  }
  function pickEnemyId(rng, families, level, boss) {
    var family = rngPick(rng, families && families.length ? families : ['beast']);
    if (boss) {
      var bossPool = siblingEnemyIds(family);
      if (bossPool && bossPool.length > 2) return bossPool[bossPool.length - 1];
      return BOSS_POOLS[family] || 'dungeon_lord';
    }
    var pool = enemyPoolFor(family);
    // 等級越高，越偏向池子後段（較強）的敵人。
    var bias = clamp01((level - 1) / 24);
    var idx = Math.floor(Math.pow(rngNext(rng), 1 - bias * 0.55) * pool.length);
    return pool[clamp(idx, 0, pool.length - 1)];
  }

  /* ---------------- 地城主題 ---------------- */

  var THEMES = [
    {
      id: 'crypt', name: '亡者墓穴', icon: '💀',
      desc: '石棺與骨灰罈排列的地下陵墓，空氣裡瀰漫著塵土與沒藥的氣味，死者並不安息。',
      palette: { floor: '#3a3f4a', wall: '#23262e', accent: '#9aa5b1' },
      enemyFamilies: ['undead', 'construct'],
      trapTypes: ['spike', 'arrow', 'curse', 'pit'],
      lootBonus: 1.1, ambient: '遠處傳來石棺蓋滑動的摩擦聲。',
      decor: ['sarcophagus', 'bones', 'candle', 'urn', 'cobweb', 'tombstone'],
      hazard: null, nameParts: ['亡者', '骸骨', '永眠', '灰燼']
    },
    {
      id: 'cavern', name: '幽暗洞窟', icon: '🦇',
      desc: '天然形成的石灰岩洞穴，鐘乳石滴著水，蝙蝠在穹頂盤旋，岔路多得像迷宮。',
      palette: { floor: '#4a4238', wall: '#2b2620', accent: '#a3b18a' },
      enemyFamilies: ['beast', 'insect', 'aquatic'],
      trapTypes: ['pit', 'net', 'boulder', 'spike'],
      lootBonus: 0.9, ambient: '水滴落在石筍上，發出規律的滴答聲。',
      decor: ['stalactite', 'stalagmite', 'mushroom', 'bones', 'crystal', 'cobweb'],
      hazard: 'water', nameParts: ['幽暗', '滴水', '蝙蝠', '深窟']
    },
    {
      id: 'inferno', name: '煉獄熔窟', icon: '🔥',
      desc: '熔岩河切割著黑曜石地面，硫磺味刺鼻，惡魔的低語在熱浪中若隱若現。',
      palette: { floor: '#4a2c22', wall: '#2a1a14', accent: '#e67e22' },
      enemyFamilies: ['demon', 'elemental'],
      trapTypes: ['fire', 'boulder', 'curse', 'acid'],
      lootBonus: 1.3, ambient: '熔岩氣泡破裂，火星四濺。',
      decor: ['obsidian', 'bones', 'chain', 'brazier', 'rune_circle', 'ash_pile'],
      hazard: 'lava', nameParts: ['煉獄', '熔火', '硫磺', '焦土']
    },
    {
      id: 'frost', name: '霜凍冰窟', icon: '❄️',
      desc: '萬年冰層封存著遠古生物，呼出的白霧立刻結霜，腳步聲在冰壁間迴盪。',
      palette: { floor: '#33505e', wall: '#1d3038', accent: '#a8dadc' },
      enemyFamilies: ['elemental', 'beast', 'undead'],
      trapTypes: ['frost', 'pit', 'spike', 'arrow'],
      lootBonus: 1.15, ambient: '冰層深處傳來緩慢的龜裂聲。',
      decor: ['ice_crystal', 'frozen_statue', 'bones', 'snowdrift', 'rune_circle'],
      hazard: 'water', nameParts: ['霜凍', '永冬', '冰封', '極寒']
    },
    {
      id: 'jungle_temple', name: '叢林神廟', icon: '🌿',
      desc: '被藤蔓吞沒的古代神廟，石像的眼睛彷彿在追蹤入侵者，機關歷經千年仍致命。',
      palette: { floor: '#3d4a32', wall: '#26301e', accent: '#27ae60' },
      enemyFamilies: ['plant', 'insect', 'beast'],
      trapTypes: ['poison_gas', 'arrow', 'pit', 'net'],
      lootBonus: 1.2, ambient: '不知名的鳥鳴從破損的穹頂傳來。',
      decor: ['vine', 'statue', 'mushroom', 'rune_circle', 'urn', 'cobweb'],
      hazard: 'water', nameParts: ['藤蔓', '失落', '翡翠', '古廟']
    },
    {
      id: 'arcane', name: '奧術高塔地窖', icon: '🔮',
      desc: '法師塔下方的實驗地窖，失控的構裝體巡邏走廊，牆上的符文仍在汲取魔力。',
      palette: { floor: '#3a3350', wall: '#241f36', accent: '#8e44ad' },
      enemyFamilies: ['construct', 'elemental', 'demon'],
      trapTypes: ['lightning', 'curse', 'fire', 'alarm'],
      lootBonus: 1.4, ambient: '空氣中漂浮著細小的奧術火花。',
      decor: ['bookshelf', 'rune_circle', 'crystal', 'brazier', 'chain', 'statue'],
      hazard: null, nameParts: ['奧術', '星輝', '秘法', '虛空']
    },
    {
      id: 'sunken', name: '沉沒神殿', icon: '🌊',
      desc: '半淹沒在海水中的神殿，潮汐漲退決定了哪些走廊能通行，深處有東西在游動。',
      palette: { floor: '#2c4a56', wall: '#1a2f38', accent: '#2471a3' },
      enemyFamilies: ['aquatic', 'undead'],
      trapTypes: ['net', 'acid', 'pit', 'alarm'],
      lootBonus: 1.25, ambient: '海浪拍打外牆的悶響透過石縫傳來。',
      decor: ['coral', 'shell', 'bones', 'urn', 'statue', 'seaweed'],
      hazard: 'water', nameParts: ['沉沒', '潮汐', '深海', '鹽霜']
    },
    {
      id: 'dragon_lair', name: '巨龍巢穴', icon: '🐉',
      desc: '金幣與白骨鋪滿地面，空氣灼熱而沉重，巢穴的主人隨時可能醒來。',
      palette: { floor: '#4d3b26', wall: '#2e2318', accent: '#f1c40f' },
      enemyFamilies: ['dragon', 'humanoid', 'beast'],
      trapTypes: ['fire', 'boulder', 'alarm', 'spike'],
      lootBonus: 1.8, ambient: '深處傳來緩慢而沉重的呼吸聲。',
      decor: ['gold_pile', 'bones', 'crystal', 'brazier', 'chain', 'ash_pile'],
      hazard: 'lava', nameParts: ['龍眠', '黃金', '鱗焰', '寶藏']
    }
  ];
  RPG.DUNGEON_THEMES = deepClone(THEMES);

  function themeById(id) {
    for (var i = 0; i < THEMES.length; i++) {
      if (THEMES[i].id === id) return THEMES[i];
    }
    return null;
  }
  RPG.dungeonTheme = function (id) {
    var t = themeById(id);
    return t ? deepClone(t) : null;
  };
  RPG.dungeonThemeIds = function () {
    return THEMES.map(function (t) { return t.id; });
  };
  function resolveTheme(theme, rng) {
    if (theme && typeof theme === 'object' && theme.id) {
      var known = themeById(theme.id);
      if (known) return known;
      // 自訂主題物件：補齊缺漏欄位後使用。
      return {
        id: str(theme.id, 'custom'), name: str(theme.name, '未知地城'),
        icon: str(theme.icon, '🏰'), desc: str(theme.desc, ''),
        palette: obj(theme.palette).floor ? theme.palette
          : { floor: '#444444', wall: '#222222', accent: '#888888' },
        enemyFamilies: arr(theme.enemyFamilies).length ? theme.enemyFamilies : ['beast'],
        trapTypes: arr(theme.trapTypes).length ? theme.trapTypes : ['spike'],
        lootBonus: isNum(theme.lootBonus) ? theme.lootBonus : 1,
        ambient: str(theme.ambient, ''),
        decor: arr(theme.decor).length ? theme.decor : ['bones', 'cobweb'],
        hazard: theme.hazard || null,
        nameParts: arr(theme.nameParts).length ? theme.nameParts : ['幽暗']
      };
    }
    return themeById(theme) || rngPick(rng, THEMES);
  }

  var DECOR_NAMES = {
    sarcophagus: '石棺', bones: '散落白骨', candle: '殘燭', urn: '骨灰罈',
    cobweb: '蛛網', tombstone: '墓碑', stalactite: '鐘乳石', stalagmite: '石筍',
    mushroom: '發光蕈菇', crystal: '水晶簇', obsidian: '黑曜石柱', chain: '鐵鏈',
    brazier: '火盆', rune_circle: '符文法陣', ash_pile: '灰燼堆',
    ice_crystal: '冰晶', frozen_statue: '冰封雕像', snowdrift: '雪堆',
    vine: '藤蔓', statue: '石像', bookshelf: '書架', coral: '珊瑚',
    shell: '貝殼', seaweed: '海藻', gold_pile: '金幣堆', barrel: '木桶',
    crate: '木箱', banner: '破損旗幟', torch: '火把', puddle: '水窪',
    rubble: '碎石堆', pillar: '石柱', tapestry: '壁毯', mirror: '銅鏡'
  };
  RPG.DUNGEON_DECOR_NAMES = deepClone(DECOR_NAMES);
  RPG.decorName = function (kind) { return DECOR_NAMES[kind] || kind; };

  var ROOM_TYPE_INFO = {
    normal: { name: '普通房間', icon: '⬜' },
    entrance: { name: '入口', icon: '🚪' },
    boss: { name: '首領房', icon: '👑' },
    treasure: { name: '寶藏房', icon: '💎' },
    shrine: { name: '祭壇房', icon: '🕯️' },
    trap: { name: '陷阱房', icon: '⚠️' },
    puzzle: { name: '謎題房', icon: '🧩' },
    secret: { name: '密室', icon: '🔍' }
  };
  RPG.ROOM_TYPE_INFO = deepClone(ROOM_TYPE_INFO);
  RPG.roomTypeName = function (type) {
    return (ROOM_TYPE_INFO[type] || ROOM_TYPE_INFO.normal).name;
  };

  /* ---------------- 陷阱種類 ---------------- */

  var TRAP_TYPES = [
    { id: 'spike', name: '尖刺陷阱', icon: '🗡️', damageMult: 1.0, status: null,
      detectDC: 12, disarmDC: 13, desc: '地板下藏著淬毒的鐵刺，踩中機關便猛然彈出。' },
    { id: 'arrow', name: '箭雨陷阱', icon: '🏹', damageMult: 0.9, status: null,
      detectDC: 13, disarmDC: 14, desc: '牆孔中射出淬毒弩箭，覆蓋整段走廊。' },
    { id: 'poison_gas', name: '毒氣陷阱', icon: '☠️', damageMult: 0.6, status: 'poison',
      detectDC: 14, disarmDC: 15, desc: '綠色毒霧從地磚縫隙噴出，吸入者渾身發軟。' },
    { id: 'fire', name: '烈焰陷阱', icon: '🔥', damageMult: 1.3, status: 'burn',
      detectDC: 12, disarmDC: 15, desc: '油管破裂噴出火舌，將整格地面化為火海。' },
    { id: 'frost', name: '霜凍陷阱', icon: '❄️', damageMult: 0.8, status: 'slow',
      detectDC: 13, disarmDC: 14, desc: '寒冰符文爆發，刺骨冷氣凍僵四肢。' },
    { id: 'lightning', name: '雷電陷阱', icon: '⚡', damageMult: 1.2, status: 'stun',
      detectDC: 15, disarmDC: 16, desc: '銅製地板導通了奧術電流，火花四濺。' },
    { id: 'pit', name: '落穴陷阱', icon: '🕳️', damageMult: 1.1, status: null,
      detectDC: 11, disarmDC: 12, desc: '偽裝的活板門下方是布滿尖樁的深坑。' },
    { id: 'net', name: '捕網陷阱', icon: '🕸️', damageMult: 0.3, status: 'restrain',
      detectDC: 12, disarmDC: 11, desc: '加重捕網從天而降，將獵物死死纏住。' },
    { id: 'curse', name: '詛咒陷阱', icon: '🔮', damageMult: 0.7, status: 'curse',
      detectDC: 16, disarmDC: 17, desc: '褻瀆的符文在腳下亮起，厄運隨之纏身。' },
    { id: 'acid', name: '強酸陷阱', icon: '🧪', damageMult: 1.15, status: 'corrode',
      detectDC: 13, disarmDC: 15, desc: '天花板的陶罐傾倒，腐蝕性液體如雨落下。' },
    { id: 'alarm', name: '警報陷阱', icon: '🔔', damageMult: 0.1, status: 'alerted',
      detectDC: 10, disarmDC: 12, desc: '絆線連著銅鈴，響聲會引來附近的守衛。' },
    { id: 'boulder', name: '滾石陷阱', icon: '🪨', damageMult: 1.6, status: 'knockdown',
      detectDC: 11, disarmDC: 16, desc: '巨石沿著斜坡轟然滾下，勢不可擋。' }
  ];
  RPG.TRAP_TYPES = deepClone(TRAP_TYPES);

  function trapTypeById(id) {
    for (var i = 0; i < TRAP_TYPES.length; i++) {
      if (TRAP_TYPES[i].id === id) return TRAP_TYPES[i];
    }
    return TRAP_TYPES[0];
  }
  RPG.trapType = function (id) { return deepClone(trapTypeById(id)); };

  var STATUS_NAMES = {
    poison: '中毒', burn: '燃燒', slow: '緩速', stun: '暈眩',
    restrain: '束縛', curse: '詛咒', corrode: '腐蝕', alerted: '驚動守衛',
    knockdown: '擊倒', bleed: '流血', fear: '恐懼', blind: '致盲'
  };
  RPG.DUNGEON_STATUS_NAMES = deepClone(STATUS_NAMES);
  RPG.dungeonStatusName = function (status) {
    if (typeof RPG.statusDef === 'function') {
      try {
        var def = RPG.statusDef(status);
        if (def && def.name) return def.name;
      } catch (e) { /* 用本地表 */ }
    }
    return STATUS_NAMES[status] || status || '';
  };

  /* ---------------- 地城命名 ---------------- */

  var NAME_PREFIX = ['幽暗', '失落', '詛咒', '遠古', '沉睡', '破碎', '無光',
    '低語', '血色', '蒼白', '寂靜', '狂怒', '遺忘', '禁忌', '深淵'];
  var NAME_CORE = ['迴廊', '迷宮', '地窖', '陵墓', '洞窟', '神殿', '要塞',
    '深淵', '巢穴', '墓穴', '遺跡', '監牢', '聖所', '寶庫', '礦坑'];
  var NAME_SUFFIX = ['之心', '之下', '的低語', '的詛咒', '的守望', '的沉眠',
    '的試煉', '的秘密', '的哀歌', '的王座', ''];
  var NAME_OWNER = ['巫妖王', '矮人王', '墮落祭司', '古龍', '影賊公會',
    '瘋狂法師', '亡國公主', '深淵領主', '石匠大師', '無名君王'];

  RPG.randomDungeonName = function (rng, theme) {
    var r = rng || makeRng(Date.now() % 100000);
    var t = null;
    if (theme) t = resolveTheme(theme, r);
    var style = rngNext(r);
    var part = t && t.nameParts && t.nameParts.length
      ? rngPick(r, t.nameParts) : rngPick(r, NAME_PREFIX);
    if (style < 0.4) {
      return part + rngPick(r, NAME_CORE) + rngPick(r, NAME_SUFFIX);
    }
    if (style < 0.65) {
      return rngPick(r, NAME_OWNER) + '的' + rngPick(r, NAME_CORE);
    }
    if (style < 0.85) {
      return rngPick(r, NAME_PREFIX) + part + rngPick(r, NAME_CORE);
    }
    return part + '・' + rngPick(r, NAME_CORE) + rngPick(r, NAME_SUFFIX);
  };

  var FLOOR_NAMES = ['入口層', '淺層', '中層', '深層', '最深層'];
  RPG.dungeonFloorName = function (index, total) {
    if (total && index === total - 1 && total > 1) return '最深層';
    return FLOOR_NAMES[clamp(index, 0, FLOOR_NAMES.length - 1)] ||
      ('第 ' + (index + 1) + ' 層');
  };

  /* ---------------- 難度評估 ---------------- */

  RPG.dungeonDifficulty = function (level, floors) {
    var lv = clamp(int(level, 1), 1, 50);
    var fl = clamp(int(floors, 1), 1, 5);
    // 分數模型：等級為主、層數放大，約略對應隊伍總戰力需求。
    var score = Math.round(lv * 10 + (fl - 1) * (6 + lv * 1.5));
    var rating, label, icon;
    if (score < 40) { rating = 'easy'; label = '簡單'; icon = '🟢'; }
    else if (score < 90) { rating = 'normal'; label = '普通'; icon = '🟡'; }
    else if (score < 160) { rating = 'hard'; label = '困難'; icon = '🟠'; }
    else if (score < 260) { rating = 'deadly'; label = '致命'; icon = '🔴'; }
    else { rating = 'legendary'; label = '傳說'; icon = '💀'; }
    var partySize = score < 60 ? 2 : score < 140 ? 3 : score < 240 ? 4 : 5;
    var recommendedLevel = clamp(Math.round(lv + (fl - 1) * 0.8), 1, 50);
    var estMinutes = fl * (12 + Math.round(lv * 0.7));
    var estXp = Math.round(fl * (120 + lv * lv * 14));
    var estGold = Math.round(fl * (80 + lv * lv * 9));
    return {
      level: lv, floors: fl, score: score, rating: rating, label: label,
      icon: icon, recommendedParty: partySize,
      recommendedPartySize: partySize, recommendedLevel: recommendedLevel,
      estimatedMinutes: estMinutes, estimatedXp: estXp, estimatedGold: estGold,
      summary: icon + ' ' + label + '（評分 ' + score + '）・建議 ' + partySize +
        ' 人隊伍・等級 ' + recommendedLevel + '・約 ' + estMinutes + ' 分鐘'
    };
  };

  RPG.dungeonEncounterBudget = function (level, partySize) {
    var lv = clamp(int(level, 1), 1, 50);
    var party = clamp(int(partySize, 4), 1, 8);
    var base = 40 + lv * 22 + lv * lv * 2;
    return {
      trivial: Math.round(base * party * 0.35),
      easy: Math.round(base * party * 0.6),
      normal: Math.round(base * party),
      hard: Math.round(base * party * 1.5),
      deadly: Math.round(base * party * 2.2),
      boss: Math.round(base * party * 3)
    };
  };

  /* ---------------- 空間查詢：洪水填充與連通性 ---------------- */

  function secretRoomTileSet(floor) {
    // 密室內部刻意與主地城隔絕，連通性統計時應排除，
    // 否則每座有密室的地城都會被判為「不連通」。
    var set = {};
    var ids = arr(floor && floor.secretRooms);
    if (!ids.length) return set;
    var rooms = arr(floor.rooms);
    for (var i = 0; i < rooms.length; i++) {
      if (ids.indexOf(rooms[i].id) === -1) continue;
      var r = rooms[i];
      for (var y = r.y; y < r.y + r.h; y++) {
        for (var x = r.x; x < r.x + r.w; x++) set[key(x, y)] = true;
      }
    }
    return set;
  }

  function isPassable(floor, x, y, throughSecret) {
    if (!floor || x < 0 || y < 0 || x >= floor.w || y >= floor.h) return false;
    var code = floor.tiles[y][x];
    if (throughSecret && code === DTILE.SECRET_WALL) return true;
    return !!WALKABLE[code];
  }

  RPG.floodFill = function (floor, sx, sy, opts) {
    var o = obj(opts);
    var visited = [];
    if (!floor || !floor.tiles) return visited;
    var y, x;
    for (y = 0; y < floor.h; y++) {
      var row = [];
      for (x = 0; x < floor.w; x++) row.push(false);
      visited.push(row);
    }
    if (!isPassable(floor, sx, sy, o.throughSecret)) return visited;
    var queue = [{ x: sx, y: sy }];
    visited[sy][sx] = true;
    var head = 0;
    while (head < queue.length) {
      var cur = queue[head++];
      for (var d = 0; d < 4; d++) {
        var nx = cur.x + DIRS4[d].dx, ny = cur.y + DIRS4[d].dy;
        if (nx < 0 || ny < 0 || nx >= floor.w || ny >= floor.h) continue;
        if (visited[ny][nx]) continue;
        var code = floor.tiles[ny][nx];
        if (!WALKABLE[code] &&
            !(o.throughSecret && code === DTILE.SECRET_WALL)) continue;
        visited[ny][nx] = true;
        queue.push({ x: nx, y: ny });
      }
    }
    return visited;
  };

  RPG.dungeonConnectivity = function (floor) {
    if (!floor || !floor.tiles || !floor.entrance) {
      return { connected: false, reachableTiles: 0, totalFloorTiles: 0, ratio: 0 };
    }
    var secret = secretRoomTileSet(floor);
    var total = 0, x, y;
    for (y = 0; y < floor.h; y++) {
      for (x = 0; x < floor.w; x++) {
        if (secret[key(x, y)]) continue;
        if (WALKABLE[floor.tiles[y][x]]) total++;
      }
    }
    var visited = RPG.floodFill(floor, floor.entrance.x, floor.entrance.y);
    var reachable = 0;
    for (y = 0; y < floor.h; y++) {
      for (x = 0; x < floor.w; x++) {
        if (visited[y] && visited[y][x] && !secret[key(x, y)]) reachable++;
      }
    }
    var exitOk = true;
    if (floor.exit) {
      exitOk = !!(visited[floor.exit.y] && visited[floor.exit.y][floor.exit.x]);
    }
    return {
      connected: total > 0 && reachable >= total && exitOk,
      reachableTiles: reachable,
      totalFloorTiles: total,
      ratio: total ? reachable / total : 0,
      exitReachable: exitOk
    };
  };

  RPG.bfsDistances = function (floor, sx, sy, opts) {
    var o = obj(opts);
    var distMap = [];
    if (!floor || !floor.tiles) return distMap;
    var x, y;
    for (y = 0; y < floor.h; y++) {
      var row = [];
      for (x = 0; x < floor.w; x++) row.push(-1);
      distMap.push(row);
    }
    if (!isPassable(floor, sx, sy, o.throughSecret)) return distMap;
    var queue = [{ x: sx, y: sy }];
    distMap[sy][sx] = 0;
    var head = 0;
    while (head < queue.length) {
      var cur = queue[head++];
      for (var d = 0; d < DIRS4.length; d++) {
        var nx = cur.x + DIRS4[d].dx, ny = cur.y + DIRS4[d].dy;
        if (!inBounds(floor, nx, ny) || distMap[ny][nx] !== -1) continue;
        if (!isPassable(floor, nx, ny, o.throughSecret)) continue;
        distMap[ny][nx] = distMap[cur.y][cur.x] + 1;
        queue.push({ x: nx, y: ny });
      }
    }
    return distMap;
  };

  function floorComponents(floor) {
    // 回傳所有可走區域的連通元件（每元件為座標陣列），大到小排序。
    // 直接 BFS 標記，不逐元件重掃整個地圖。
    var seen = {};
    var comps = [];
    for (var y = 0; y < floor.h; y++) {
      for (var x = 0; x < floor.w; x++) {
        if (seen[key(x, y)]) continue;
        if (!WALKABLE[floor.tiles[y][x]]) continue;
        var cells = [];
        var queue = [{ x: x, y: y }];
        seen[key(x, y)] = true;
        var head = 0;
        while (head < queue.length) {
          var cur = queue[head++];
          cells.push(cur);
          for (var d = 0; d < DIRS4.length; d++) {
            var nx = cur.x + DIRS4[d].dx, ny = cur.y + DIRS4[d].dy;
            if (nx < 0 || ny < 0 || nx >= floor.w || ny >= floor.h) continue;
            if (seen[key(nx, ny)]) continue;
            if (!WALKABLE[floor.tiles[ny][nx]]) continue;
            seen[key(nx, ny)] = true;
            queue.push({ x: nx, y: ny });
          }
        }
        comps.push(cells);
      }
    }
    comps.sort(function (a, b) { return b.length - a.length; });
    return comps;
  }

  /* ---------------- A* 尋路 ----------------
     八方向移動，斜走禁止切牆角（兩個正交鄰格都必須可走）。
     地磚有移動成本：水池昂貴、已偵測陷阱更昂貴（可設定
     avoidTraps 完全避開）、密牆需 throughSecret 才可穿越。 */

  function MinHeap() { this.items = []; }
  MinHeap.prototype.push = function (item) {
    var a = this.items;
    a.push(item);
    var i = a.length - 1;
    while (i > 0) {
      var parent = (i - 1) >> 1;
      if (a[parent].f <= a[i].f) break;
      var t = a[parent]; a[parent] = a[i]; a[i] = t;
      i = parent;
    }
  };
  MinHeap.prototype.pop = function () {
    var a = this.items;
    if (!a.length) return null;
    var top = a[0];
    var last = a.pop();
    if (a.length) {
      a[0] = last;
      var i = 0;
      for (;;) {
        var left = i * 2 + 1, right = left + 1, smallest = i;
        if (left < a.length && a[left].f < a[smallest].f) smallest = left;
        if (right < a.length && a[right].f < a[smallest].f) smallest = right;
        if (smallest === i) break;
        var t = a[smallest]; a[smallest] = a[i]; a[i] = t;
        i = smallest;
      }
    }
    return top;
  };
  MinHeap.prototype.size = function () { return this.items.length; };

  function stepCost(floor, x, y, opts) {
    var code = floor.tiles[y][x];
    if (code === DTILE.SECRET_WALL) return opts.throughSecret ? 2.5 : Infinity;
    if (!WALKABLE[code]) return Infinity;
    var cost = MOVE_COST[code];
    if (code === DTILE.TRAP && opts._trapMap) {
      var trap = opts._trapMap[key(x, y)];
      if (trap && !trap.triggered) {
        if (opts.avoidTraps) return Infinity;
        if (trap.detected) cost += 6;
      }
    }
    if (opts.lockedBlocked && code === DTILE.DOOR && opts._lockedSet) {
      if (opts._lockedSet[key(x, y)]) return Infinity;
    }
    return cost;
  }

  RPG.findPathDungeon = function (floor, sx, sy, tx, ty, opts) {
    var o = obj(opts);
    if (!floor || !floor.tiles) return [];
    if (!inBounds(floor, sx, sy) || !inBounds(floor, tx, ty)) return [];
    if (sx === tx && sy === ty) return [{ x: sx, y: sy }];
    if (!isPassable(floor, tx, ty, o.throughSecret)) return [];
    if (!isPassable(floor, sx, sy, o.throughSecret)) return [];
    var allowDiagonal = o.diagonal !== false;
    o._trapMap = {};
    arr(floor.traps).forEach(function (t) { o._trapMap[key(t.x, t.y)] = t; });
    o._lockedSet = {};
    arr(floor.lockedDoors).forEach(function (d) {
      o._lockedSet[key(d.x, d.y)] = true;
    });
    var open = new MinHeap();
    var gScore = {}, cameFrom = {}, closed = {};
    var startKey = key(sx, sy);
    gScore[startKey] = 0;
    function heuristic(x, y) {
      var dx = Math.abs(tx - x), dy = Math.abs(ty - y);
      if (allowDiagonal) {
        return Math.max(dx, dy) + (Math.SQRT2 - 1) * Math.min(dx, dy);
      }
      return dx + dy;
    }
    open.push({ x: sx, y: sy, f: heuristic(sx, sy) });
    var dirs = allowDiagonal ? DIRS8 : DIRS4;
    var guard = floor.w * floor.h * 4 + 100;
    while (open.size() && guard-- > 0) {
      var cur = open.pop();
      var curKey = key(cur.x, cur.y);
      if (closed[curKey]) continue;
      closed[curKey] = true;
      if (cur.x === tx && cur.y === ty) {
        var path = [{ x: tx, y: ty }];
        var k = curKey;
        while (cameFrom[k]) {
          var prev = parseKey(cameFrom[k]);
          path.push(prev);
          k = cameFrom[k];
        }
        path.reverse();
        return path;
      }
      for (var d = 0; d < dirs.length; d++) {
        var nx = cur.x + dirs[d].dx, ny = cur.y + dirs[d].dy;
        if (!inBounds(floor, nx, ny)) continue;
        var diagonal = dirs[d].dx !== 0 && dirs[d].dy !== 0;
        if (diagonal) {
          // 禁止切牆角：斜走的兩個正交鄰格都必須可通行。
          if (!isPassable(floor, cur.x + dirs[d].dx, cur.y, o.throughSecret)) continue;
          if (!isPassable(floor, cur.x, cur.y + dirs[d].dy, o.throughSecret)) continue;
        }
        var cost = stepCost(floor, nx, ny, o);
        if (!isFinite(cost)) continue;
        var step = cost * (diagonal ? Math.SQRT2 : 1);
        var nk = key(nx, ny);
        var tentative = (gScore[curKey] || 0) + step;
        if (gScore[nk] === undefined || tentative < gScore[nk]) {
          gScore[nk] = tentative;
          cameFrom[nk] = curKey;
          open.push({ x: nx, y: ny, f: tentative + heuristic(nx, ny) });
        }
      }
    }
    return [];
  };

  RPG.pathLengthDungeon = function (floor, sx, sy, tx, ty, opts) {
    var path = RPG.findPathDungeon(floor, sx, sy, tx, ty, opts);
    if (!path.length) return -1;
    var len = 0;
    for (var i = 1; i < path.length; i++) {
      len += dist(path[i - 1].x, path[i - 1].y, path[i].x, path[i].y);
    }
    return Math.round(len * 100) / 100;
  };

  /* ---------------- 視線（超取樣 Bresenham） ---------------- */

  RPG.lineOfSightTiles = function (floor, x0, y0, x1, y1) {
    // 回傳直線經過的地磚清單（含起訖點），每格標示是否不透明；
    // 遇到第一格不透明地磚（非起點）即停止並包含該格。
    var tiles = [];
    if (!floor || !floor.tiles) return tiles;
    var dx = Math.abs(x1 - x0), dy = Math.abs(y1 - y0);
    var steps = Math.max(dx, dy) * 2 + 1;
    var lastKey = null;
    for (var i = 0; i <= steps; i++) {
      var t = steps === 0 ? 0 : i / steps;
      var x = Math.round(x0 + (x1 - x0) * t);
      var y = Math.round(y0 + (y1 - y0) * t);
      var k = key(x, y);
      if (k === lastKey) continue;
      lastKey = k;
      var code = tileAt(floor, x, y);
      var opaque = tileInfo(code).opaque;
      tiles.push({ x: x, y: y, code: code, opaque: opaque });
      if (opaque && !(x === x0 && y === y0)) break;
    }
    return tiles;
  };

  RPG.hasLineOfSight = function (floor, x0, y0, x1, y1) {
    if (!floor || !floor.tiles) return false;
    if (x0 === x1 && y0 === y1) return true;
    var tiles = RPG.lineOfSightTiles(floor, x0, y0, x1, y1);
    if (!tiles.length) return false;
    var last = tiles[tiles.length - 1];
    if (last.x !== x1 || last.y !== y1) return false;
    // 終點本身可以是不透明的（看得到牆面），中途不行。
    for (var i = 1; i < tiles.length - 1; i++) {
      if (tiles[i].opaque) return false;
    }
    return true;
  };

  /* ---------------- 視野：遞迴陰影投射 ----------------
     經典八分圓遞迴陰影投射（recursive shadowcasting）：
     每個八分圓以斜率區間遞迴掃描，牆壁投下陰影，
     陰影之後的地磚不可見。回傳可見格的 Set（"x,y"）。 */

  var OCTANTS = [
    [1, 0, 0, 1], [0, 1, 1, 0], [0, -1, 1, 0], [-1, 0, 0, 1],
    [-1, 0, 0, -1], [0, -1, -1, 0], [0, 1, -1, 0], [1, 0, 0, -1]
  ];

  RPG.computeFov = function (floor, x, y, radius) {
    var visible = new Set();
    if (!floor || !floor.tiles) return visible;
    var r = clamp(int(radius, 8), 1, 40);
    if (!inBounds(floor, x, y)) return visible;
    visible.add(key(x, y));
    function blocksLight(cx, cy) {
      if (!inBounds(floor, cx, cy)) return true;
      return tileInfo(tileAt(floor, cx, cy)).opaque;
    }
    function castLight(row, startSlope, endSlope, xx, xy, yx, yy) {
      if (startSlope < endSlope) return;
      var radiusSq = r * r;
      for (var j = row; j <= r; j++) {
        var dx = -j - 1, dy = -j;
        var blocked = false;
        var newStart = startSlope;
        while (dx <= 0) {
          dx += 1;
          var cx = x + dx * xx + dy * xy;
          var cy = y + dx * yx + dy * yy;
          var lSlope = (dx - 0.5) / (dy + 0.5);
          var rSlope = (dx + 0.5) / (dy - 0.5);
          if (startSlope < rSlope) continue;
          if (endSlope > lSlope) break;
          if (dx * dx + dy * dy <= radiusSq && inBounds(floor, cx, cy)) {
            visible.add(key(cx, cy));
          }
          if (blocked) {
            if (blocksLight(cx, cy)) {
              newStart = rSlope;
              continue;
            }
            blocked = false;
            startSlope = newStart;
          } else if (blocksLight(cx, cy) && j < r) {
            blocked = true;
            castLight(j + 1, startSlope, lSlope, xx, xy, yx, yy);
            newStart = rSlope;
          }
        }
        if (blocked) break;
      }
    }
    for (var oct = 0; oct < 8; oct++) {
      var m = OCTANTS[oct];
      castLight(1, 1.0, 0.0, m[0], m[1], m[2], m[3]);
    }
    return visible;
  };

  RPG.isVisibleFrom = function (floor, x, y, tx, ty, radius) {
    var fov = RPG.computeFov(floor, x, y, radius || 8);
    return fov.has(key(tx, ty));
  };

  /* ---------------- 已探索區域與小地圖 ---------------- */

  function exploredHas(explored, x, y) {
    if (!explored) return false;
    if (isSetLike(explored)) return explored.has(key(x, y));
    if (Array.isArray(explored)) {
      return !!(explored[y] && explored[y][x]);
    }
    return !!explored[key(x, y)];
  }
  function exploredAdd(explored, x, y) {
    if (isSetLike(explored)) explored.add(key(x, y));
    else if (Array.isArray(explored)) {
      if (!explored[y]) explored[y] = [];
      explored[y][x] = true;
    } else if (explored && typeof explored === 'object') {
      explored[key(x, y)] = true;
    }
  }

  RPG.updateExplored = function (floor, explored, x, y, radius) {
    var target = explored || new Set();
    var fov = RPG.computeFov(floor, x, y, radius || 8);
    var added = 0;
    fov.forEach(function (k) {
      var p = parseKey(k);
      if (!exploredHas(target, p.x, p.y)) added++;
      exploredAdd(target, p.x, p.y);
    });
    target.lastAdded = added;
    return target;
  };

  RPG.exploredRatio = function (floor, explored) {
    if (!floor) return 0;
    var total = 0, seen = 0;
    for (var y = 0; y < floor.h; y++) {
      for (var x = 0; x < floor.w; x++) {
        if (!tileInfo(tileAt(floor, x, y)).walkable) continue;
        total++;
        if (exploredHas(explored, x, y)) seen++;
      }
    }
    return total ? seen / total : 0;
  };

  RPG.dungeonMinimap = function (floor, explored, opts) {
    var o = obj(opts);
    var rows = [];
    if (!floor || !floor.tiles) {
      return { rows: rows, width: 0, height: 0, legend: {},
               toString: function () { return ''; } };
    }
    var trapAt = {}, chestAt = {};
    arr(floor.traps).forEach(function (t) {
      if (t.detected && !t.triggered) trapAt[key(t.x, t.y)] = true;
    });
    arr(floor.chests).forEach(function (c) {
      if (!c.opened) chestAt[key(c.x, c.y)] = true;
    });
    var lockedAt = {};
    arr(floor.lockedDoors).forEach(function (d) {
      lockedAt[key(d.x, d.y)] = true;
    });
    for (var y = 0; y < floor.h; y++) {
      var line = '';
      for (var x = 0; x < floor.w; x++) {
        if (explored && !exploredHas(explored, x, y)) {
          line += ' ';
          continue;
        }
        if (o.playerX === x && o.playerY === y) { line += '@'; continue; }
        var code = tileAt(floor, x, y);
        if (code === DTILE.SECRET_WALL && !o.revealSecrets) line += '#';
        else if (code === DTILE.DOOR && lockedAt[key(x, y)]) line += 'L';
        else if (code === DTILE.TRAP && !trapAt[key(x, y)]) line += '.';
        else if (code === DTILE.CHEST && !chestAt[key(x, y)]) line += '.';
        else line += tileInfo(code).glyph;
      }
      rows.push(line);
    }
    var result = {
      rows: rows, width: floor.w, height: floor.h,
      legend: {
        '#': '牆壁', '.': '地板', '+': '門', 'L': '上鎖的門',
        '>': '下行樓梯', '<': '上行樓梯', '^': '已偵測陷阱',
        '$': '寶箱', '~': '水池', '=': '熔岩', '_': '祭壇',
        'o': '噴泉', '@': '玩家', ' ': '未探索'
      }
    };
    result.toString = function () { return rows.join('\n'); };
    return result;
  };

  RPG.renderDungeonAscii = function (floor, opts) {
    return RPG.dungeonMinimap(floor, null, opts).toString();
  };

  /* ---------------- 產生器共用工具 ---------------- */

  function blankFloor(index, w, h) {
    var tiles = [];
    for (var y = 0; y < h; y++) {
      var row = [];
      for (var x = 0; x < w; x++) row.push(DTILE.WALL);
      tiles.push(row);
    }
    return {
      index: index, w: w, h: h, tiles: tiles, rooms: [],
      entrance: null, exit: null, traps: [], chests: [], spawns: [],
      decor: [], secretRooms: [], lockedDoors: [], puzzles: [], keys: []
    };
  }

  function carveRect(floor, x, y, w, h, code) {
    var c = code === undefined ? DTILE.FLOOR : code;
    for (var yy = y; yy < y + h; yy++) {
      for (var xx = x; xx < x + w; xx++) {
        if (xx > 0 && yy > 0 && xx < floor.w - 1 && yy < floor.h - 1) {
          floor.tiles[yy][xx] = c;
        }
      }
    }
  }

  function carveHCorridor(floor, x1, x2, y, width) {
    var lo = Math.min(x1, x2), hi = Math.max(x1, x2);
    for (var x = lo; x <= hi; x++) {
      for (var dy = 0; dy < (width || 1); dy++) {
        if (x > 0 && y + dy > 0 && x < floor.w - 1 && y + dy < floor.h - 1) {
          if (floor.tiles[y + dy][x] === DTILE.WALL) {
            floor.tiles[y + dy][x] = DTILE.FLOOR;
          }
        }
      }
    }
  }
  function carveVCorridor(floor, y1, y2, x, width) {
    var lo = Math.min(y1, y2), hi = Math.max(y1, y2);
    for (var y = lo; y <= hi; y++) {
      for (var dx = 0; dx < (width || 1); dx++) {
        if (x + dx > 0 && y > 0 && x + dx < floor.w - 1 && y < floor.h - 1) {
          if (floor.tiles[y][x + dx] === DTILE.WALL) {
            floor.tiles[y][x + dx] = DTILE.FLOOR;
          }
        }
      }
    }
  }
  function carveLCorridor(floor, ax, ay, bx, by, rng, width) {
    // L 形走廊，肘部方向隨機；width=2 時做寬走廊（大廳感）。
    if (rngChance(rng, 0.5)) {
      carveHCorridor(floor, ax, bx, ay, width);
      carveVCorridor(floor, ay, by, bx, width);
    } else {
      carveVCorridor(floor, ay, by, ax, width);
      carveHCorridor(floor, ax, bx, by, width);
    }
  }

  function makeRoom(id, x, y, w, h) {
    return {
      id: id, x: x, y: y, w: w, h: h, type: 'normal',
      cx: x + Math.floor(w / 2), cy: y + Math.floor(h / 2)
    };
  }
  function roomsOverlap(a, b, pad) {
    var p = pad || 0;
    return a.x - p < b.x + b.w && a.x + a.w + p > b.x &&
           a.y - p < b.y + b.h && a.y + a.h + p > b.y;
  }
  function roomAt(floor, x, y) {
    var rooms = (floor && floor.rooms) || [];
    for (var i = 0; i < rooms.length; i++) {
      var r = rooms[i];
      if (x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h) return r;
    }
    return null;
  }
  RPG.roomAt = roomAt;
  RPG.nearestRoom = function (floor, x, y) {
    var best = null, bestD = Infinity;
    arr(floor && floor.rooms).forEach(function (r) {
      var d = dist(x, y, r.cx, r.cy);
      if (d < bestD) { bestD = d; best = r; }
    });
    return best;
  };

  function repairConnectivity(floor, rng) {
    // 保證所有可走地磚連通：以主元件為多重起點做穿牆 BFS，
    // 找到離主元件最近的孤島格，沿 BFS 父指標挖出最短通道。
    // 小孤島（<=2 格）直接填牆，比挖走廊乾淨。
    var repairs = 0;
    for (var iter = 0; iter < 80; iter++) {
      var comps = floorComponents(floor);
      if (comps.length <= 1) break;
      var filledSmall = false;
      var islands = [];
      for (var ci = 1; ci < comps.length; ci++) {
        if (comps[ci].length <= 2) {
          comps[ci].forEach(function (c) {
            floor.tiles[c.y][c.x] = DTILE.WALL;
          });
          repairs++;
          filledSmall = true;
        } else {
          islands.push(comps[ci]);
        }
      }
      if (!islands.length) break;
      if (filledSmall && islands.length === comps.length - 1) {
        // 只填了小孤島且沒有大孤島時下一輪會結束；有大孤島就繼續挖。
      }
      var islandSet = {};
      islands.forEach(function (cells) {
        cells.forEach(function (c) { islandSet[key(c.x, c.y)] = true; });
      });
      // 多重起點 BFS（可穿牆），記錄父格以便回溯挖通道。
      var distMap = {};
      var parent = {};
      var queue = [];
      comps[0].forEach(function (c) {
        distMap[key(c.x, c.y)] = 0;
        queue.push(c);
      });
      var head = 0;
      var target = null;
      while (head < queue.length && !target) {
        var cur = queue[head++];
        var curDist = distMap[key(cur.x, cur.y)];
        // 鄰居順序以隨機偏移輪替，讓通道形狀不千篇一律。
        var offset = Math.floor(rngNext(rng) * 4);
        for (var d = 0; d < 4; d++) {
          var dir = DIRS4[(d + offset) % 4];
          var nx = cur.x + dir.dx, ny = cur.y + dir.dy;
          if (nx <= 0 || ny <= 0 || nx >= floor.w - 1 || ny >= floor.h - 1) continue;
          var nk = key(nx, ny);
          if (distMap[nk] !== undefined) continue;
          distMap[nk] = curDist + 1;
          parent[nk] = key(cur.x, cur.y);
          if (islandSet[nk]) { target = { x: nx, y: ny }; break; }
          queue.push({ x: nx, y: ny });
        }
      }
      if (!target) break;
      var cursor = key(target.x, target.y);
      while (parent[cursor]) {
        var cell = parseKey(cursor);
        if (floor.tiles[cell.y][cell.x] === DTILE.WALL) {
          floor.tiles[cell.y][cell.x] = DTILE.FLOOR;
        }
        cursor = parent[cursor];
      }
      repairs++;
    }
    return repairs;
  }

  /* ---------------- 產生器一：BSP 樹分割 ----------------
     遞迴二分空間，每個葉節點放一個房間，兄弟子樹以走廊
     連接房間中心——天然保證連通且房間不重疊。 */

  function genBsp(floor, rng) {
    var leaves = [];
    function split(node, depth) {
      var minSize = 9;
      var canH = node.h >= minSize * 2;
      var canW = node.w >= minSize * 2;
      if (depth <= 0 || (!canH && !canW)) { leaves.push(node); return node; }
      var horizontal;
      if (canH && canW) {
        horizontal = node.h > node.w ? true
          : node.w > node.h ? false : rngChance(rng, 0.5);
      } else {
        horizontal = canH;
      }
      var a, b;
      if (horizontal) {
        var cutY = rngInt(rng, minSize, node.h - minSize);
        a = { x: node.x, y: node.y, w: node.w, h: cutY };
        b = { x: node.x, y: node.y + cutY, w: node.w, h: node.h - cutY };
      } else {
        var cutX = rngInt(rng, minSize, node.w - minSize);
        a = { x: node.x, y: node.y, w: cutX, h: node.h };
        b = { x: node.x + cutX, y: node.y, w: node.w - cutX, h: node.h };
      }
      node.left = split(a, depth - 1);
      node.right = split(b, depth - 1);
      return node;
    }
    var root = split(
      { x: 1, y: 1, w: floor.w - 2, h: floor.h - 2 },
      floor.w * floor.h > 2200 ? 5 : 4
    );
    var roomId = 0;
    leaves.forEach(function (leaf) {
      var maxW = Math.max(3, leaf.w - 2);
      var maxH = Math.max(3, leaf.h - 2);
      var rw = rngInt(rng, 4, Math.min(maxW, 12));
      var rh = rngInt(rng, 3, Math.min(maxH, 10));
      var rx = leaf.x + rngInt(rng, 0, Math.max(0, leaf.w - rw));
      var ry = leaf.y + rngInt(rng, 0, Math.max(0, leaf.h - rh));
      rx = clamp(rx, 1, floor.w - 1 - rw);
      ry = clamp(ry, 1, floor.h - 1 - rh);
      var room = makeRoom(roomId++, rx, ry, rw, rh);
      leaf.room = room;
      floor.rooms.push(room);
      carveRect(floor, rx, ry, rw, rh);
    });
    function connect(node) {
      if (!node.left && !node.right) return node.room;
      var leftRoom = connect(node.left);
      var rightRoom = connect(node.right);
      if (leftRoom && rightRoom) {
        var width = rngChance(rng, 0.18) ? 2 : 1;
        carveLCorridor(floor, leftRoom.cx, leftRoom.cy,
                       rightRoom.cx, rightRoom.cy, rng, width);
      }
      // 回傳任一子房間供上層連接；偶爾回傳另一邊增加變化。
      return rngChance(rng, 0.5) ? leftRoom : rightRoom;
    }
    connect(root);
    // 額外迴路：隨機連接幾對鄰近房間，避免純樹狀死路太多。
    var extra = rngInt(rng, 1, 3);
    for (var i = 0; i < extra && floor.rooms.length > 2; i++) {
      var a = rngPick(rng, floor.rooms);
      var sorted = floor.rooms.slice().sort(function (p, q) {
        return dist(a.cx, a.cy, p.cx, p.cy) - dist(a.cx, a.cy, q.cx, q.cy);
      });
      var b = sorted[1 + rngInt(rng, 0, Math.min(2, sorted.length - 2))];
      if (b && b !== a) carveLCorridor(floor, a.cx, a.cy, b.cx, b.cy, rng, 1);
    }
    return floor;
  }

  /* ---------------- 產生器二：隨機房間 + MST 走廊 ----------------
     隨機撒房間（重疊拒絕），以 Prim 最小生成樹連接全部
     房間，再加幾條迴路邊。房間大小分佈偏向中小型，
     偶爾出現大廳。 */

  function genRoomsMst(floor, rng) {
    var target = clamp(Math.floor(floor.w * floor.h / 150), 7, 18);
    var attempts = target * 30;
    var roomId = 0;
    while (floor.rooms.length < target && attempts-- > 0) {
      var big = rngChance(rng, 0.14);
      var rw = big ? rngInt(rng, 9, 14) : rngInt(rng, 4, 8);
      var rh = big ? rngInt(rng, 7, 10) : rngInt(rng, 3, 7);
      if (rw >= floor.w - 2 || rh >= floor.h - 2) continue;
      var rx = rngInt(rng, 1, floor.w - 2 - rw);
      var ry = rngInt(rng, 1, floor.h - 2 - rh);
      var candidate = makeRoom(roomId, rx, ry, rw, rh);
      var overlaps = false;
      for (var i = 0; i < floor.rooms.length; i++) {
        if (roomsOverlap(candidate, floor.rooms[i], 1)) { overlaps = true; break; }
      }
      if (overlaps) continue;
      candidate.id = roomId++;
      floor.rooms.push(candidate);
      carveRect(floor, rx, ry, rw, rh);
    }
    if (floor.rooms.length < 2) {
      // 極端小地圖後備：硬放兩個房間。
      var r1 = makeRoom(roomId++, 1, 1, 5, 4);
      var r2 = makeRoom(roomId++, floor.w - 7, floor.h - 6, 5, 4);
      floor.rooms.push(r1, r2);
      carveRect(floor, r1.x, r1.y, r1.w, r1.h);
      carveRect(floor, r2.x, r2.y, r2.w, r2.h);
    }
    // Prim MST
    var inTree = {};
    var edges = [];
    inTree[floor.rooms[0].id] = true;
    var treeCount = 1;
    while (treeCount < floor.rooms.length) {
      var bestEdge = null, bestDist = Infinity;
      floor.rooms.forEach(function (a) {
        if (!inTree[a.id]) return;
        floor.rooms.forEach(function (b) {
          if (inTree[b.id]) return;
          var d = dist(a.cx, a.cy, b.cx, b.cy);
          if (d < bestDist) { bestDist = d; bestEdge = { a: a, b: b }; }
        });
      });
      if (!bestEdge) break;
      edges.push(bestEdge);
      inTree[bestEdge.b.id] = true;
      treeCount++;
    }
    edges.forEach(function (e) {
      var width = rngChance(rng, 0.15) ? 2 : 1;
      carveLCorridor(floor, e.a.cx, e.a.cy, e.b.cx, e.b.cy, rng, width);
    });
    // 迴路邊：非 MST 的近距離房間對，機率連接。
    var loops = 0;
    for (var i2 = 0; i2 < floor.rooms.length && loops < 3; i2++) {
      for (var j2 = i2 + 1; j2 < floor.rooms.length && loops < 3; j2++) {
        var a2 = floor.rooms[i2], b2 = floor.rooms[j2];
        var d2 = dist(a2.cx, a2.cy, b2.cx, b2.cy);
        var isMst = edges.some(function (e) {
          return (e.a === a2 && e.b === b2) || (e.a === b2 && e.b === a2);
        });
        if (!isMst && d2 < 18 && rngChance(rng, 0.3)) {
          carveLCorridor(floor, a2.cx, a2.cy, b2.cx, b2.cy, rng, 1);
          loops++;
        }
      }
    }
    return floor;
  }

  /* ---------------- 產生器三：細胞自動機洞窟 ----------------
     隨機填充後以 4-5 規則平滑數代，形成有機洞穴；
     只保留最大連通元件（其餘填牆），再從開闊處萃取
     房間矩形供後續佈置（入口／首領／寶藏等）。 */

  function genCaves(floor, rng) {
    var w = floor.w, h = floor.h;
    var grid = [];
    var x, y;
    for (y = 0; y < h; y++) {
      var row = [];
      for (x = 0; x < w; x++) {
        var border = x === 0 || y === 0 || x === w - 1 || y === h - 1;
        row.push(border || rngChance(rng, 0.45));
      }
      grid.push(row);
    }
    function wallNeighbors(cx, cy) {
      var count = 0;
      for (var dy = -1; dy <= 1; dy++) {
        for (var dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue;
          var nx = cx + dx, ny = cy + dy;
          if (nx < 0 || ny < 0 || nx >= w || ny >= h || grid[ny][nx]) count++;
        }
      }
      return count;
    }
    for (var gen = 0; gen < 5; gen++) {
      var next = [];
      for (y = 0; y < h; y++) {
        var nrow = [];
        for (x = 0; x < w; x++) {
          if (x === 0 || y === 0 || x === w - 1 || y === h - 1) {
            nrow.push(true);
            continue;
          }
          var n = wallNeighbors(x, y);
          // 經典 4-5 規則：牆鄰 >=5 維持牆，地板鄰 >=5 變牆。
          nrow.push(grid[y][x] ? n >= 4 : n >= 5);
        }
        next.push(nrow);
      }
      grid = next;
    }
    for (y = 0; y < h; y++) {
      for (x = 0; x < w; x++) {
        floor.tiles[y][x] = grid[y][x] ? DTILE.WALL : DTILE.FLOOR;
      }
    }
    // 只保留最大元件，其餘孤島填牆（洞窟感較自然）。
    var comps = floorComponents(floor);
    if (comps.length > 1) {
      var keep = {};
      comps[0].forEach(function (c) { keep[key(c.x, c.y)] = true; });
      for (y = 0; y < h; y++) {
        for (x = 0; x < w; x++) {
          if (floor.tiles[y][x] === DTILE.FLOOR && !keep[key(x, y)]) {
            floor.tiles[y][x] = DTILE.WALL;
          }
        }
      }
    }
    if (!comps.length || comps[0].length < 60) {
      // 退化情況（幾乎全牆）：挖出中央大洞窟再平滑邊緣。
      carveRect(floor, Math.floor(w / 4), Math.floor(h / 4),
                Math.floor(w / 2), Math.floor(h / 2));
    }
    // 從開闊區域萃取房間：掃描候選矩形，地板密度夠高才採用。
    var roomId = 0;
    var candidates = [];
    for (var tries = 0; tries < 260; tries++) {
      var rw = rngInt(rng, 4, 8), rh = rngInt(rng, 3, 6);
      var rx = rngInt(rng, 1, Math.max(1, w - 2 - rw));
      var ry = rngInt(rng, 1, Math.max(1, h - 2 - rh));
      var floors = 0, totalCells = rw * rh;
      for (y = ry; y < ry + rh; y++) {
        for (x = rx; x < rx + rw; x++) {
          if (floor.tiles[y][x] === DTILE.FLOOR) floors++;
        }
      }
      if (floors / totalCells >= 0.72 &&
          floor.tiles[ry + Math.floor(rh / 2)][rx + Math.floor(rw / 2)] === DTILE.FLOOR) {
        candidates.push({ x: rx, y: ry, w: rw, h: rh, density: floors / totalCells });
      }
    }
    candidates.sort(function (a, b) { return b.density - a.density; });
    candidates.forEach(function (c) {
      if (floor.rooms.length >= 9) return;
      var room = makeRoom(roomId, c.x, c.y, c.w, c.h);
      for (var i = 0; i < floor.rooms.length; i++) {
        if (roomsOverlap(room, floor.rooms[i], 1)) return;
      }
      room.id = roomId++;
      floor.rooms.push(room);
    });
    // 房間太少時，在地板上硬挖幾個小洞室並登記為房間。
    var guard = 0;
    while (floor.rooms.length < 4 && guard++ < 80) {
      var hx = rngInt(rng, 2, Math.max(2, w - 8));
      var hy = rngInt(rng, 2, Math.max(2, h - 7));
      var hall = makeRoom(roomId, hx, hy, 5, 4);
      var bad = floor.rooms.some(function (r) { return roomsOverlap(hall, r, 1); });
      if (bad) continue;
      carveRect(floor, hx, hy, 5, 4);
      hall.id = roomId++;
      floor.rooms.push(hall);
    }
    return floor;
  }

  /* ---------------- 產生器四：遞迴回溯迷宮 ----------------
     奇數座標格點上的完美迷宮，再「編織」拆除部分牆壁
     形成迴路，並挖入數個房間打斷單調感。 */

  function genMaze(floor, rng) {
    var w = floor.w, h = floor.h;
    var cellW = Math.floor((w - 1) / 2);
    var cellH = Math.floor((h - 1) / 2);
    var visited = {};
    var stack = [{ cx: 0, cy: 0 }];
    visited['0,0'] = true;
    floor.tiles[1][1] = DTILE.FLOOR;
    while (stack.length) {
      var cur = stack[stack.length - 1];
      var options = [];
      DIRS4.forEach(function (d) {
        var nx = cur.cx + d.dx, ny = cur.cy + d.dy;
        if (nx < 0 || ny < 0 || nx >= cellW || ny >= cellH) return;
        if (visited[nx + ',' + ny]) return;
        options.push({ cx: nx, cy: ny, dx: d.dx, dy: d.dy });
      });
      if (!options.length) { stack.pop(); continue; }
      var chosen = rngPick(rng, options);
      var tx = 1 + chosen.cx * 2, ty = 1 + chosen.cy * 2;
      var wallX = 1 + cur.cx * 2 + chosen.dx;
      var wallY = 1 + cur.cy * 2 + chosen.dy;
      floor.tiles[wallY][wallX] = DTILE.FLOOR;
      floor.tiles[ty][tx] = DTILE.FLOOR;
      visited[chosen.cx + ',' + chosen.cy] = true;
      stack.push({ cx: chosen.cx, cy: chosen.cy });
    }
    // 編織：拆除約 8% 的內牆製造迴路，降低死路 frustrate 感。
    for (var y = 1; y < h - 1; y++) {
      for (var x = 1; x < w - 1; x++) {
        if (floor.tiles[y][x] !== DTILE.WALL) continue;
        var horiz = floor.tiles[y][x - 1] === DTILE.FLOOR &&
                    floor.tiles[y][x + 1] === DTILE.FLOOR;
        var vert = floor.tiles[y - 1][x] === DTILE.FLOOR &&
                   floor.tiles[y + 1][x] === DTILE.FLOOR;
        if ((horiz || vert) && rngChance(rng, 0.08)) {
          floor.tiles[y][x] = DTILE.FLOOR;
        }
      }
    }
    // 挖入房間：位置對齊奇數格，確保與迷宮通道相連。
    var roomId = 0;
    var targetRooms = clamp(Math.floor(w * h / 320), 4, 8);
    var tries = 0;
    while (floor.rooms.length < targetRooms && tries++ < 120) {
      var rw = rngPick(rng, [5, 5, 7]);
      var rh = rngPick(rng, [3, 5, 5]);
      var rx = 1 + rngInt(rng, 0, Math.max(0, Math.floor((w - 2 - rw) / 2))) * 2;
      var ry = 1 + rngInt(rng, 0, Math.max(0, Math.floor((h - 2 - rh) / 2))) * 2;
      rx = clamp(rx, 1, w - 1 - rw);
      ry = clamp(ry, 1, h - 1 - rh);
      var room = makeRoom(roomId, rx, ry, rw, rh);
      var bad = floor.rooms.some(function (r) { return roomsOverlap(room, r, 1); });
      if (bad) continue;
      carveRect(floor, rx, ry, rw, rh);
      room.id = roomId++;
      floor.rooms.push(room);
    }
    if (floor.rooms.length < 2) {
      var a = makeRoom(roomId++, 1, 1, 5, 3);
      var b = makeRoom(roomId++, w - 7, h - 5, 5, 3);
      carveRect(floor, a.x, a.y, a.w, a.h);
      carveRect(floor, b.x, b.y, b.w, b.h);
      floor.rooms.push(a, b);
    }
    return floor;
  }

  var GENERATORS = {
    bsp: genBsp, rooms: genRoomsMst, caves: genCaves, maze: genMaze
  };
  RPG.DUNGEON_ALGOS = ['bsp', 'rooms', 'caves', 'maze'];
  RPG.DUNGEON_ALGO_NAMES = {
    bsp: 'BSP 分割', rooms: '房間與生成樹', caves: '細胞洞窟', maze: '遞迴迷宮'
  };

  /* ---------------- 樓層佈置 ---------------- */

  function floorCellsInRoom(floor, room) {
    var cells = [];
    for (var y = room.y; y < room.y + room.h; y++) {
      for (var x = room.x; x < room.x + room.w; x++) {
        if (tileAt(floor, x, y) === DTILE.FLOOR) cells.push({ x: x, y: y });
      }
    }
    return cells;
  }
  function allFloorCells(floor) {
    var cells = [];
    for (var y = 0; y < floor.h; y++) {
      for (var x = 0; x < floor.w; x++) {
        if (tileAt(floor, x, y) === DTILE.FLOOR) cells.push({ x: x, y: y });
      }
    }
    return cells;
  }
  function isProtectedCell(floor, x, y) {
    if (floor.entrance && floor.entrance.x === x && floor.entrance.y === y) return true;
    if (floor.exit && floor.exit.x === x && floor.exit.y === y) return true;
    return false;
  }

  function placeDoors(floor, rng) {
    // 門放在走廊與房間的交界：不在任何房間內、與房間相鄰、
    // 且左右或上下有牆夾住的地板格（門洞形狀）。
    var placed = 0;
    var candidates = [];
    for (var y = 1; y < floor.h - 1; y++) {
      for (var x = 1; x < floor.w - 1; x++) {
        if (floor.tiles[y][x] !== DTILE.FLOOR) continue;
        if (roomAt(floor, x, y)) continue;
        if (isProtectedCell(floor, x, y)) continue;
        var touchesRoom = DIRS4.some(function (d) {
          return !!roomAt(floor, x + d.dx, y + d.dy) &&
                 tileInfo(tileAt(floor, x + d.dx, y + d.dy)).walkable;
        });
        if (!touchesRoom) continue;
        var wallNS = tileAt(floor, x, y - 1) === DTILE.WALL &&
                     tileAt(floor, x, y + 1) === DTILE.WALL;
        var wallEW = tileAt(floor, x - 1, y) === DTILE.WALL &&
                     tileAt(floor, x + 1, y) === DTILE.WALL;
        if (!wallNS && !wallEW) continue;
        candidates.push({ x: x, y: y });
      }
    }
    candidates = shuffle(candidates, rng);
    var occupied = {};
    candidates.forEach(function (c) {
      // 相鄰門洞只放一扇，避免雙門並排。
      var near = DIRS8.some(function (d) {
        return occupied[key(c.x + d.dx, c.y + d.dy)];
      });
      if (near) return;
      if (!rngChance(rng, 0.82)) return;
      floor.tiles[c.y][c.x] = DTILE.DOOR;
      occupied[key(c.x, c.y)] = true;
      placed++;
    });
    return placed;
  }

  function tryPlaceSecretRoom(floor, rng) {
    // 在厚牆區挖 3x3 密室，以一格 SECRET_WALL 與主地城相連。
    // 密室內含寶箱；連通性統計會排除密室內部。
    var spots = [];
    for (var y = 2; y < floor.h - 5; y++) {
      for (var x = 2; x < floor.w - 5; x++) {
        var allWall = true;
        for (var yy = y - 1; yy < y + 4 && allWall; yy++) {
          for (var xx = x - 1; xx < x + 4; xx++) {
            if (floor.tiles[yy][xx] !== DTILE.WALL) { allWall = false; break; }
          }
        }
        if (!allWall) continue;
        // 四邊外一格需有可走地磚作為密牆的另一側。
        var entries = [];
        var probes = [
          { wx: x + 1, wy: y - 1, ox: x + 1, oy: y - 2 },
          { wx: x + 1, wy: y + 3, ox: x + 1, oy: y + 4 },
          { wx: x - 1, wy: y + 1, ox: x - 2, oy: y + 1 },
          { wx: x + 3, wy: y + 1, ox: x + 4, oy: y + 1 }
        ];
        probes.forEach(function (p) {
          if (inBounds(floor, p.ox, p.oy) &&
              tileInfo(tileAt(floor, p.ox, p.oy)).walkable) {
            entries.push(p);
          }
        });
        if (entries.length) spots.push({ x: x, y: y, entry: entries[0] });
      }
    }
    if (!spots.length) return null;
    var spot = rngPick(rng, spots);
    var nextId = floor.rooms.reduce(function (m, r) {
      return Math.max(m, r.id + 1);
    }, 0);
    var room = makeRoom(nextId, spot.x, spot.y, 3, 3);
    room.type = 'secret';
    carveRect(floor, spot.x, spot.y, 3, 3);
    floor.tiles[spot.entry.wy][spot.entry.wx] = DTILE.SECRET_WALL;
    floor.rooms.push(room);
    floor.secretRooms.push(room.id);
    // 密室寶箱放在中央。
    floor.tiles[room.cy][room.cx] = DTILE.CHEST;
    floor.chests.push({
      x: room.cx, y: room.cy, rarity: 'epic', opened: false,
      lootLevel: 0, secret: true
    });
    return room;
  }

  function exitStillReachable(floor, blockedX, blockedY) {
    // 暫時封住一格，檢查入口到出口是否仍連通（用於上鎖門／
    // 熔岩佈置，避免把唯一通路堵死）。
    if (!floor.entrance || !floor.exit) return true;
    var saved = floor.tiles[blockedY][blockedX];
    floor.tiles[blockedY][blockedX] = DTILE.WALL;
    var visited = RPG.floodFill(floor, floor.entrance.x, floor.entrance.y);
    floor.tiles[blockedY][blockedX] = saved;
    return !!(visited[floor.exit.y] && visited[floor.exit.y][floor.exit.x]);
  }

  function placeLockedDoor(floor, rng, floorIndex) {
    // 優先鎖寶藏房的門；鎖上後入口->出口必須仍可達
    // （寶藏是選配獎勵，不能擋住主線）。鑰匙藏在較早的寶箱。
    var doors = [];
    for (var y = 1; y < floor.h - 1; y++) {
      for (var x = 1; x < floor.w - 1; x++) {
        if (floor.tiles[y][x] === DTILE.DOOR) doors.push({ x: x, y: y });
      }
    }
    if (!doors.length) return null;
    var treasure = null;
    floor.rooms.forEach(function (r) {
      if (r.type === 'treasure') treasure = r;
    });
    doors = shuffle(doors, rng);
    doors.sort(function (a, b) {
      if (!treasure) return 0;
      return dist(a.x, a.y, treasure.cx, treasure.cy) -
             dist(b.x, b.y, treasure.cx, treasure.cy);
    });
    for (var i = 0; i < doors.length; i++) {
      var d = doors[i];
      if (!exitStillReachable(floor, d.x, d.y)) continue;
      var keyId = 'key_floor' + (floorIndex + 1) + '_' + d.x + '_' + d.y;
      floor.lockedDoors.push({ x: d.x, y: d.y, keyId: keyId });
      floor.keys.push({ x: d.x, y: d.y, keyId: keyId, hint: '鑰匙藏在本層的某個寶箱中' });
      return floor.lockedDoors[floor.lockedDoors.length - 1];
    }
    return null;
  }

  function placeHazards(floor, rng, theme) {
    // 主題危害地形：水池（可涉水、移動昂貴）或熔岩（不可通行）。
    // 熔岩逐格檢查不堵死入口->出口；兩者都避開房間中心與特殊格。
    if (!theme.hazard) return 0;
    var code = theme.hazard === 'lava' ? DTILE.LAVA : DTILE.WATER;
    var pools = rngInt(rng, 1, 3);
    var placed = 0;
    for (var p = 0; p < pools; p++) {
      var cells = allFloorCells(floor).filter(function (c) {
        var room = roomAt(floor, c.x, c.y);
        if (room && (room.type === 'entrance' || room.type === 'boss')) return false;
        if (room && c.x === room.cx && c.y === room.cy) return false;
        return !isProtectedCell(floor, c.x, c.y);
      });
      if (!cells.length) break;
      var seedCell = rngPick(rng, cells);
      var size = rngInt(rng, 3, 9);
      var frontier = [seedCell];
      var grown = {};
      while (frontier.length && size > 0) {
        var idx = Math.floor(rngNext(rng) * frontier.length);
        var cur = frontier.splice(idx, 1)[0];
        if (grown[key(cur.x, cur.y)]) continue;
        grown[key(cur.x, cur.y)] = true;
        if (floor.tiles[cur.y][cur.x] !== DTILE.FLOOR) continue;
        if (isProtectedCell(floor, cur.x, cur.y)) continue;
        var curRoom = roomAt(floor, cur.x, cur.y);
        if (curRoom && curRoom.cx === cur.x && curRoom.cy === cur.y) continue;
        if (curRoom && (curRoom.type === 'entrance' ||
                        curRoom.type === 'boss' ||
                        curRoom.type === 'secret')) continue;
        if (code === DTILE.LAVA && !exitStillReachable(floor, cur.x, cur.y)) {
          continue;
        }
        floor.tiles[cur.y][cur.x] = code;
        placed++;
        size--;
        DIRS4.forEach(function (d) {
          var nx = cur.x + d.dx, ny = cur.y + d.dy;
          if (inBounds(floor, nx, ny) && floor.tiles[ny][nx] === DTILE.FLOOR) {
            frontier.push({ x: nx, y: ny });
          }
        });
      }
    }
    return placed;
  }

  function placeTraps(floor, rng, theme, level) {
    var area = floor.w * floor.h;
    var count = clamp(Math.round(area / 260) + rngInt(rng, 0, 3), 2, 14);
    var trapRoom = null;
    floor.rooms.forEach(function (r) { if (r.type === 'trap') trapRoom = r; });
    var candidates = allFloorCells(floor).filter(function (c) {
      if (isProtectedCell(floor, c.x, c.y)) return false;
      var room = roomAt(floor, c.x, c.y);
      if (room && (room.type === 'entrance' || room.type === 'secret')) return false;
      if (room && c.x === room.cx && c.y === room.cy) return false;
      // 陷阱格本身可通行，不會堵死唯一通路；但避免放在
      // 入口三格內，給玩家反應空間。
      if (floor.entrance &&
          chebyshev(c.x, c.y, floor.entrance.x, floor.entrance.y) <= 2) return false;
      return true;
    });
    candidates = shuffle(candidates, rng);
    // 陷阱房內的格子優先（該房間應名副其實）。
    if (trapRoom) {
      candidates.sort(function (a, b) {
        var aIn = roomAt(floor, a.x, a.y) === trapRoom ? 0 : 1;
        var bIn = roomAt(floor, b.x, b.y) === trapRoom ? 0 : 1;
        return aIn - bIn;
      });
    }
    var used = {};
    var placed = 0;
    for (var i = 0; i < candidates.length && placed < count; i++) {
      var c = candidates[i];
      var nearTrap = DIRS8.some(function (d) {
        return used[key(c.x + d.dx, c.y + d.dy)];
      });
      if (nearTrap && rngChance(rng, 0.8)) continue;
      var typeId = rngPick(rng, theme.trapTypes.length ? theme.trapTypes : ['spike']);
      var def = trapTypeById(typeId);
      var damage = Math.max(1, Math.round(
        (4 + level * 2.2) * def.damageMult * rngRange(rng, 0.8, 1.25)));
      floor.tiles[c.y][c.x] = DTILE.TRAP;
      floor.traps.push({
        x: c.x, y: c.y, type: def.id, damage: damage,
        detected: false, triggered: false, disarmed: false,
        detectDC: def.detectDC + Math.floor(level / 6),
        disarmDC: def.disarmDC + Math.floor(level / 6)
      });
      used[key(c.x, c.y)] = true;
      placed++;
    }
    return placed;
  }

  var CHEST_RARITIES = ['common', 'uncommon', 'rare', 'epic', 'legendary'];
  function rollChestRarity(rng, level, bonus) {
    var weights = [
      { value: 'common', weight: 46 },
      { value: 'uncommon', weight: 30 },
      { value: 'rare', weight: 15 + level * 0.4 },
      { value: 'epic', weight: 6 + level * 0.35 },
      { value: 'legendary', weight: 1.2 + level * 0.18 }
    ];
    if (bonus > 1) {
      weights[2].weight *= bonus;
      weights[3].weight *= bonus;
      weights[4].weight *= bonus;
    }
    return weightedPick(weights, rng);
  }

  function placeChests(floor, rng, theme, level) {
    var placed = 0;
    floor.rooms.forEach(function (room) {
      if (room.type === 'entrance' || room.type === 'secret') return;
      var chance = room.type === 'treasure' ? 1
        : room.type === 'boss' ? 0.9
        : room.type === 'shrine' ? 0.45
        : room.type === 'puzzle' ? 0.7 : 0.38;
      if (!rngChance(rng, chance)) return;
      var want = room.type === 'treasure' ? rngInt(rng, 2, 3) : 1;
      var cells = shuffle(floorCellsInRoom(floor, room).filter(function (c) {
        return !isProtectedCell(floor, c.x, c.y) &&
               !(c.x === room.cx && c.y === room.cy &&
                 (room.type === 'boss' || room.type === 'puzzle'));
      }), rng);
      for (var i = 0; i < cells.length && want > 0; i++) {
        var c = cells[i];
        var rarity = room.type === 'treasure'
          ? rollChestRarity(rng, level + 3, theme.lootBonus)
          : rollChestRarity(rng, level, theme.lootBonus);
        floor.tiles[c.y][c.x] = DTILE.CHEST;
        floor.chests.push({
          x: c.x, y: c.y, rarity: rarity, opened: false,
          lootLevel: level + (room.type === 'treasure' ? 2 : 0)
        });
        placed++;
        want--;
      }
    });
    return placed;
  }

  function placeSpawns(floor, rng, theme, level, isFinalFloor) {
    var total = 0;
    floor.rooms.forEach(function (room) {
      if (room.type === 'entrance' || room.type === 'secret') return;
      var cells = floorCellsInRoom(floor, room).filter(function (c) {
        return !isProtectedCell(floor, c.x, c.y);
      });
      if (!cells.length) return;
      var groups = 0;
      if (room.type === 'boss') groups = 1;
      else if (room.type === 'treasure') groups = rngInt(rng, 1, 2); // 寶藏有人守
      else if (room.type === 'shrine') groups = rngChance(rng, 0.35) ? 1 : 0;
      else if (room.type === 'puzzle') groups = rngChance(rng, 0.4) ? 1 : 0;
      else groups = rngChance(rng, 0.78) ? rngInt(rng, 1, 2) : 0;
      var shuffled = shuffle(cells, rng);
      var usedCells = {};
      for (var g = 0; g < groups; g++) {
        var cell = null;
        for (var i = 0; i < shuffled.length; i++) {
          if (!usedCells[key(shuffled[i].x, shuffled[i].y)]) {
            cell = shuffled[i];
            break;
          }
        }
        if (!cell) break;
        usedCells[key(cell.x, cell.y)] = true;
        var isBoss = room.type === 'boss' && g === 0;
        var count = isBoss ? 1
          : clamp(1 + Math.floor(rngNext(rng) * (2 + level / 5)), 1, 6);
        floor.spawns.push({
          x: cell.x, y: cell.y,
          enemyId: pickEnemyId(rng, theme.enemyFamilies, level, isBoss),
          count: count,
          level: clamp(level + rngInt(rng, -1, 2) + (isBoss ? 3 : 0), 1, 60),
          boss: !!isBoss,
          roomId: room.id
        });
        total += count;
      }
      // 首領房額外小怪護衛（最終層）。
      if (room.type === 'boss' && isFinalFloor && shuffled.length > 2) {
        var guardCell = shuffled[shuffled.length - 1];
        if (!usedCells[key(guardCell.x, guardCell.y)]) {
          floor.spawns.push({
            x: guardCell.x, y: guardCell.y,
            enemyId: pickEnemyId(rng, theme.enemyFamilies, level, false),
            count: rngInt(rng, 2, 3), level: level, boss: false,
            roomId: room.id
          });
          total += 2;
        }
      }
    });
    // 走廊巡邏：一到兩組不在房間內的敵人。
    var corridorCells = allFloorCells(floor).filter(function (c) {
      return !roomAt(floor, c.x, c.y) && !isProtectedCell(floor, c.x, c.y) &&
             (!floor.entrance ||
              chebyshev(c.x, c.y, floor.entrance.x, floor.entrance.y) > 4);
    });
    var patrols = Math.min(corridorCells.length, rngInt(rng, 0, 2));
    corridorCells = shuffle(corridorCells, rng);
    for (var p = 0; p < patrols; p++) {
      floor.spawns.push({
        x: corridorCells[p].x, y: corridorCells[p].y,
        enemyId: pickEnemyId(rng, theme.enemyFamilies, level, false),
        count: rngInt(rng, 1, 3), level: level, boss: false,
        roomId: null, patrol: true
      });
      total += 1;
    }
    return total;
  }

  function placeDecor(floor, rng, theme) {
    var kinds = theme.decor && theme.decor.length
      ? theme.decor : ['bones', 'cobweb', 'rubble'];
    var count = clamp(Math.round(floor.w * floor.h / 110), 4, 22);
    var cells = shuffle(allFloorCells(floor).filter(function (c) {
      return !isProtectedCell(floor, c.x, c.y);
    }), rng);
    var used = {};
    var placed = 0;
    for (var i = 0; i < cells.length && placed < count; i++) {
      var c = cells[i];
      if (used[key(c.x, c.y)]) continue;
      used[key(c.x, c.y)] = true;
      floor.decor.push({ x: c.x, y: c.y, kind: rngPick(rng, kinds) });
      placed++;
    }
    return placed;
  }

  function assignRoomTypes(floor, rng, isFinalFloor) {
    // 入口：離左上角最近的房間；出口／首領：以 BFS 路徑距離
    // 衡量離入口最遠的房間（而非直線距離，迷宮中差異很大）。
    var rooms = floor.rooms;
    var entranceRoom = rooms.slice().sort(function (a, b) {
      return dist(a.cx, a.cy, 1, 1) - dist(b.cx, b.cy, 1, 1);
    })[0];
    entranceRoom.type = 'entrance';
    floor.entrance = { x: entranceRoom.cx, y: entranceRoom.cy };
    if (tileAt(floor, floor.entrance.x, floor.entrance.y) !== DTILE.FLOOR) {
      var cells = floorCellsInRoom(floor, entranceRoom);
      if (cells.length) floor.entrance = { x: cells[0].x, y: cells[0].y };
    }
    var distMap = RPG.bfsDistances(floor, floor.entrance.x, floor.entrance.y);
    function roomDistance(room) {
      var d = distMap[room.cy] ? distMap[room.cy][room.cx] : -1;
      if (d >= 0) return d;
      // 房間中心若非地板（洞窟萃取房間），找房內最近可達格。
      var best = -1;
      floorCellsInRoom(floor, room).forEach(function (c) {
        var cd = distMap[c.y][c.x];
        if (cd >= 0 && (best === -1 || cd < best)) best = cd;
      });
      return best;
    }
    var others = rooms.filter(function (r) { return r !== entranceRoom; });
    others.sort(function (a, b) { return roomDistance(b) - roomDistance(a); });
    var exitRoom = others[0] || entranceRoom;
    if (isFinalFloor) exitRoom.type = 'boss';
    floor.exit = { x: exitRoom.cx, y: exitRoom.cy };
    if (tileAt(floor, floor.exit.x, floor.exit.y) !== DTILE.FLOOR) {
      var ecells = floorCellsInRoom(floor, exitRoom);
      if (ecells.length) {
        // 取房內離入口最遠的地板格作為出口。
        ecells.sort(function (a, b) {
          return distMap[b.y][b.x] - distMap[a.y][a.x];
        });
        floor.exit = { x: ecells[0].x, y: ecells[0].y };
      }
    }
    // 其餘特殊房間依距離與大小挑選，彼此不重複。
    var pool = others.filter(function (r) { return r !== exitRoom; });
    function takeRoom(prefer) {
      if (!pool.length) return null;
      var sorted = pool.slice().sort(prefer);
      var chosen = sorted[0];
      pool.splice(pool.indexOf(chosen), 1);
      return chosen;
    }
    var treasure = takeRoom(function (a, b) {
      return roomDistance(b) - roomDistance(a);
    });
    if (treasure) treasure.type = 'treasure';
    var shrine = takeRoom(function (a, b) {
      return (a.w * a.h) - (b.w * b.h);
    });
    if (shrine && rngChance(rng, 0.85)) shrine.type = 'shrine';
    else if (shrine) pool.push(shrine);
    var puzzle = takeRoom(function (a, b) {
      return Math.abs(roomDistance(a) - roomDistance(b));
    });
    if (puzzle && rngChance(rng, 0.8)) puzzle.type = 'puzzle';
    else if (puzzle) pool.push(puzzle);
    var trap = takeRoom(function (a, b) {
      return (b.w * b.h) - (a.w * a.h);
    });
    if (trap && rngChance(rng, 0.7)) trap.type = 'trap';
    return { entranceRoom: entranceRoom, exitRoom: exitRoom };
  }

  function buildFloor(opts) {
    var rng = opts.rng;
    var floor = blankFloor(opts.index, opts.width, opts.height);
    var algo = GENERATORS[opts.algo] ? opts.algo : 'bsp';
    floor.algo = algo;
    GENERATORS[algo](floor, rng);
    repairConnectivity(floor, rng);
    // 房間中心在洞窟／迷宮可能落在牆上：確保中心可走，
    // 否則把中心移到房內任一地板格。
    floor.rooms.forEach(function (room) {
      if (tileInfo(tileAt(floor, room.cx, room.cy)).walkable) return;
      var cells = floorCellsInRoom(floor, room);
      if (cells.length) {
        room.cx = cells[0].x;
        room.cy = cells[0].y;
      } else {
        carveRect(floor, room.cx, room.cy, 1, 1);
      }
    });
    repairConnectivity(floor, rng);
    var assignment = assignRoomTypes(floor, rng, opts.isFinalFloor);
    floor.entranceRoomId = assignment.entranceRoom.id;
    floor.exitRoomId = assignment.exitRoom.id;
    placeDoors(floor, rng);
    // 入口與出口地磚（門佈置之後，避免被覆蓋）。
    floor.tiles[floor.entrance.y][floor.entrance.x] = DTILE.STAIRS_UP;
    if (opts.isFinalFloor) {
      // 首領房出口即首領所在格，保持地板；祭壇標記王座。
      floor.tiles[floor.exit.y][floor.exit.x] = DTILE.FLOOR;
    } else {
      floor.tiles[floor.exit.y][floor.exit.x] = DTILE.STAIRS_DOWN;
    }
    // 祭壇與噴泉。
    floor.rooms.forEach(function (room) {
      if (room.type === 'shrine') {
        var cells = floorCellsInRoom(floor, room).filter(function (c) {
          return !isProtectedCell(floor, c.x, c.y);
        });
        if (cells.length) {
          var altar = cells[0];
          floor.tiles[altar.y][altar.x] = DTILE.ALTAR;
          floor.altar = { x: altar.x, y: altar.y };
        }
        if (cells.length > 3 && rngChance(rng, 0.6)) {
          var fountain = cells[cells.length - 1];
          floor.tiles[fountain.y][fountain.x] = DTILE.FOUNTAIN;
          floor.fountain = { x: fountain.x, y: fountain.y };
        }
      }
      if (room.type === 'boss') {
        var bcells = floorCellsInRoom(floor, room).filter(function (c) {
          return !isProtectedCell(floor, c.x, c.y);
        });
        if (bcells.length && rngChance(rng, 0.7)) {
          var throne = bcells[bcells.length - 1];
          floor.tiles[throne.y][throne.x] = DTILE.ALTAR;
        }
      }
    });
    placeHazards(floor, rng, opts.theme);
    if (rngChance(rng, 0.75)) tryPlaceSecretRoom(floor, rng);
    placeTraps(floor, rng, opts.theme, opts.level);
    placeChests(floor, rng, opts.theme, opts.level);
    // 密室寶箱的 lootLevel 在放置時未知層級，現在補上。
    floor.chests.forEach(function (c) {
      if (!c.lootLevel) c.lootLevel = opts.level + 3;
    });
    if (rngChance(rng, 0.55)) {
      var locked = placeLockedDoor(floor, rng, opts.index);
      if (locked) {
        // 把鑰匙塞進一個非寶藏房的寶箱；沒有寶箱就放地上。
        var host = null;
        for (var i = 0; i < floor.chests.length; i++) {
          var chestRoom = roomAt(floor, floor.chests[i].x, floor.chests[i].y);
          if (!chestRoom || (chestRoom.type !== 'treasure' &&
              chestRoom.type !== 'secret')) {
            host = floor.chests[i];
            break;
          }
        }
        if (host) host.keyId = locked.keyId;
        else {
          var keyCells = allFloorCells(floor).filter(function (c) {
            var r = roomAt(floor, c.x, c.y);
            return r && r.type === 'entrance';
          });
          if (keyCells.length) {
            floor.keys[0].x = keyCells[0].x;
            floor.keys[0].y = keyCells[0].y;
          }
        }
      }
    }
    placeSpawns(floor, rng, opts.theme, opts.level, opts.isFinalFloor);
    placeDecor(floor, rng, opts.theme);
    // 謎題房：建立謎題狀態機並記錄位置。
    floor.rooms.forEach(function (room) {
      if (room.type !== 'puzzle') return;
      var puzzle = RPG.createPuzzle(null, rng);
      floor.puzzles.push({
        x: room.cx, y: room.cy, roomId: room.id,
        type: puzzle.type, puzzle: puzzle
      });
    });
    floor.name = RPG.dungeonFloorName(opts.index, opts.totalFloors);
    floor.theme = opts.theme.id;
    floor.level = opts.level;
    return floor;
  }

  /* ---------------- 主入口：generateDungeon ---------------- */

  var dungeonCounter = 0;

  RPG.generateDungeon = function (options) {
    var o = obj(options);
    var seed = o.seed === undefined ? Math.floor(Math.random() * 1000000000) : o.seed;
    var rng = makeRng(seed);
    var floorsCount = clamp(int(o.floors, 3), 1, 5);
    var width = clamp(int(o.width, 48), 24, 90);
    var height = clamp(int(o.height, 32), 16, 60);
    var level = clamp(int(o.level, 1), 1, 50);
    var theme = resolveTheme(o.theme, rng);
    var name = str(o.name, '') || RPG.randomDungeonName(rng, theme);
    // 演算法：指定則全層一致；未指定則洗牌輪替，保證多樣性。
    var algoOrder = shuffle(RPG.DUNGEON_ALGOS.slice(), rng);
    var floors = [];
    for (var i = 0; i < floorsCount; i++) {
      var algo = GENERATORS[o.algo] ? o.algo : algoOrder[i % algoOrder.length];
      var floorLevel = clamp(level + i, 1, 55);
      var floor = null;
      // 連通性保證：驗證失敗就換種子重生（最多 8 次），
      // 理論上修復步驟已保證連通，這是最後保險。
      for (var attempt = 0; attempt < 8; attempt++) {
        var floorRng = makeRng(hashSeed(seed) + i * 7919 + attempt * 104729);
        floor = buildFloor({
          rng: floorRng, index: i, width: width, height: height,
          theme: theme, level: floorLevel, algo: algo,
          isFinalFloor: i === floorsCount - 1, totalFloors: floorsCount
        });
        var conn = RPG.dungeonConnectivity(floor);
        if (conn.connected && conn.exitReachable) break;
        floor = null;
      }
      if (!floor) {
        // 保底：用 BSP 再生一次（BSP 天然連通）。
        floor = buildFloor({
          rng: makeRng(hashSeed(seed) + i * 31 + 7), index: i,
          width: width, height: height, theme: theme, level: floorLevel,
          algo: 'bsp', isFinalFloor: i === floorsCount - 1,
          totalFloors: floorsCount
        });
      }
      floors.push(floor);
    }
    dungeonCounter++;
    var dungeon = {
      id: 'dungeon_' + hashSeed(seed).toString(36) + '_' + dungeonCounter,
      name: name,
      theme: theme.id,
      themeName: theme.name,
      icon: theme.icon,
      desc: theme.desc,
      ambient: theme.ambient,
      palette: deepClone(theme.palette),
      level: level,
      seed: seed,
      floors: floors,
      difficulty: RPG.dungeonDifficulty(level, floorsCount)
    };
    return dungeon;
  };

  RPG.dungeonStats = function (dungeon) {
    var d = obj(dungeon);
    var stats = {
      floors: arr(d.floors).length, rooms: 0, traps: 0, chests: 0,
      spawns: 0, enemies: 0, secretRooms: 0, lockedDoors: 0,
      puzzles: 0, floorTiles: 0, bossCount: 0
    };
    arr(d.floors).forEach(function (floor) {
      stats.rooms += arr(floor.rooms).length;
      stats.traps += arr(floor.traps).length;
      stats.chests += arr(floor.chests).length;
      stats.secretRooms += arr(floor.secretRooms).length;
      stats.lockedDoors += arr(floor.lockedDoors).length;
      stats.puzzles += arr(floor.puzzles).length;
      arr(floor.spawns).forEach(function (s) {
        stats.spawns++;
        stats.enemies += s.count || 1;
        if (s.boss) stats.bossCount++;
      });
      for (var y = 0; y < floor.h; y++) {
        for (var x = 0; x < floor.w; x++) {
          if (tileInfo(tileAt(floor, x, y)).walkable) stats.floorTiles++;
        }
      }
    });
    return stats;
  };

  RPG.roomGraph = function (floor) {
    // 房間相鄰圖：以 A* 路徑是否經過其他房間粗略判斷相鄰，
    // 實作上改用「走廊連接」近似——兩房中心路徑長度與
    // 直線距離比值越小越可能直接相連。回傳邊清單。
    var edges = [];
    var rooms = arr(floor && floor.rooms).filter(function (r) {
      return r.type !== 'secret';
    });
    for (var i = 0; i < rooms.length; i++) {
      for (var j = i + 1; j < rooms.length; j++) {
        var a = rooms[i], b = rooms[j];
        var straight = dist(a.cx, a.cy, b.cx, b.cy);
        if (straight > 26) continue;
        var path = RPG.findPathDungeon(floor, a.cx, a.cy, b.cx, b.cy);
        if (!path.length) continue;
        var passesOther = path.some(function (p) {
          var r = roomAt(floor, p.x, p.y);
          return r && r !== a && r !== b;
        });
        if (!passesOther) {
          edges.push({ a: a.id, b: b.id, distance: path.length - 1 });
        }
      }
    }
    return edges;
  };

  /* ---------------- 陷阱互動 ---------------- */

  function trapBaseDamage(trap, char) {
    if (isNum(trap.damage) && trap.damage > 0) return trap.damage;
    var def = trapTypeById(trap.type);
    var level = charLevel(char, 1);
    return Math.max(1, Math.round((4 + level * 2.2) * def.damageMult));
  }

  RPG.triggerTrap = function (trap, char, rng) {
    var t = obj(trap);
    var def = trapTypeById(t.type);
    var name = charName(char);
    if (t.triggered || t.disarmed) {
      return {
        damage: 0, status: null, triggered: false,
        log: '這個' + def.name + '已經失效了。'
      };
    }
    t.triggered = true;
    t.detected = true;
    var base = trapBaseDamage(t, char);
    // 敏捷豁免：擲 d20 + 敏捷修正，對抗陷阱 DC。
    // 成功減半，天然 20 完全避開，天然 1 吃滿加成。
    var dc = isNum(t.disarmDC) ? t.disarmDC : def.disarmDC;
    var dexMod = charMod(char, ['dexMod', 'dexterity', 'dex', 'agi', 'agility'], 10);
    var roll = rngRoll(rng, 20);
    var total = roll + dexMod;
    var damage, outcome;
    if (roll === 20) { damage = 0; outcome = 'critical_avoid'; }
    else if (roll === 1) { damage = Math.round(base * 1.5); outcome = 'critical_hit'; }
    else if (total >= dc) { damage = Math.floor(base / 2); outcome = 'saved'; }
    else { damage = base; outcome = 'hit'; }
    // 抗性：角色若有 resistances 表（元素或陷阱 id），再減傷。
    var resistances = obj(obj(char).resistances);
    var resistKey = def.status || def.id;
    if (isNum(resistances[resistKey])) {
      damage = Math.max(0, Math.round(damage * (1 - clamp01(resistances[resistKey]))));
    }
    var status = null;
    if ((def.status && damage > 0) ||
        (def.status === 'alerted' && outcome !== 'critical_avoid')) {
      var statusChance = outcome === 'saved' ? 0.35 : 0.75;
      if (rngChance(rng, statusChance)) status = def.status;
    }
    if (damage > 0) applyDamageToChar(char, damage);
    if (status) applyStatusToChar(char, status, 3);
    var log;
    if (outcome === 'critical_avoid') {
      log = name + '以不可思議的身手避開了' + def.name + '！';
    } else if (outcome === 'critical_hit') {
      log = name + '結結實實踩中了' + def.name + '，受到 ' + damage + ' 點傷害！';
    } else if (outcome === 'saved') {
      log = name + '觸發了' + def.name + '，但及時閃避，只受到 ' + damage + ' 點傷害。';
    } else {
      log = name + '觸發了' + def.name + '，受到 ' + damage + ' 點傷害。';
    }
    if (status) log += '（' + RPG.dungeonStatusName(status) + '）';
    return {
      damage: damage, status: status, triggered: true, outcome: outcome,
      roll: roll, total: total, dc: dc, log: log
    };
  };

  RPG.detectTraps = function (floor, x, y, radius, perception, rng) {
    var found = [];
    if (!floor) return found;
    var r = clamp(int(radius, 3), 0, 20);
    var perc = isNum(perception)
      ? perception
      : charMod(perception, ['perceptionMod', 'perception', 'wisdom', 'wis', 'per'], 10) + 10;
    // perception 參數可為數值（感知分數）或角色物件。
    var percMod = perc >= 8 ? abilityMod(perc) : perc;
    arr(floor.traps).forEach(function (trap) {
      if (trap.triggered || trap.disarmed || trap.detected) return;
      if (chebyshev(x, y, trap.x, trap.y) > r) return;
      if (!RPG.hasLineOfSight(floor, x, y, trap.x, trap.y)) return;
      var def = trapTypeById(trap.type);
      var dc = isNum(trap.detectDC) ? trap.detectDC : def.detectDC;
      // 距離越遠越難察覺：每格 +1 DC。
      var distPenalty = Math.max(0, chebyshev(x, y, trap.x, trap.y) - 1);
      var roll = rngRoll(rng, 20);
      if (roll === 20 || roll + percMod >= dc + distPenalty) {
        trap.detected = true;
        found.push(trap);
      }
    });
    return found;
  };

  RPG.disarmTrap = function (trap, char, rng) {
    var t = obj(trap);
    var def = trapTypeById(t.type);
    var name = charName(char);
    if (t.triggered || t.disarmed) {
      return { success: false, triggered: false, damage: 0, status: null,
               log: '這個' + def.name + '已經不需要拆除了。' };
    }
    var dc = isNum(t.disarmDC) ? t.disarmDC : def.disarmDC;
    var skill = charMod(char,
      ['thieveryMod', 'thievery', 'dexMod', 'dexterity', 'dex', 'agi'], 10);
    var toolBonus = obj(char).thievesTools || obj(char).toolkit ? 2 : 0;
    var roll = rngRoll(rng, 20);
    var total = roll + skill + toolBonus;
    if (roll === 20 || (roll !== 1 && total >= dc)) {
      t.disarmed = true;
      t.detected = true;
      return {
        success: true, triggered: false, damage: 0, status: null,
        roll: roll, total: total, dc: dc,
        log: name + '小心翼翼地拆除了' + def.name + '。'
      };
    }
    // 失敗：差 5 以上或天然 1 直接觸發，否則只是沒拆成。
    if (roll === 1 || total <= dc - 5) {
      var boom = RPG.triggerTrap(t, char, rng);
      return {
        success: false, triggered: true, damage: boom.damage,
        status: boom.status, roll: roll, total: total, dc: dc,
        log: name + '拆除' + def.name + '時失手了！' + boom.log
      };
    }
    t.detected = true;
    return {
      success: false, triggered: false, damage: 0, status: null,
      roll: roll, total: total, dc: dc,
      log: name + '嘗試拆除' + def.name + '，但機關紋風不動。'
    };
  };

  RPG.trapAt = function (floor, x, y) {
    var traps = arr(floor && floor.traps);
    for (var i = 0; i < traps.length; i++) {
      if (traps[i].x === x && traps[i].y === y) return traps[i];
    }
    return null;
  };

  /* ---------------- 寶箱與戰利品 ---------------- */

  var FALLBACK_LOOT = [
    { id: 'health_potion', name: '治療藥水', icon: '🧪', rarity: 'common' },
    { id: 'mana_potion', name: '法力藥水', icon: '🔵', rarity: 'common' },
    { id: 'antidote', name: '解毒劑', icon: '🌿', rarity: 'common' },
    { id: 'torch_bundle', name: '火把束', icon: '🔦', rarity: 'common' },
    { id: 'iron_sword', name: '鐵劍', icon: '🗡️', rarity: 'uncommon' },
    { id: 'leather_armor', name: '皮甲', icon: '🥋', rarity: 'uncommon' },
    { id: 'silver_ring', name: '銀戒指', icon: '💍', rarity: 'uncommon' },
    { id: 'gem_ruby', name: '紅寶石', icon: '♦️', rarity: 'rare' },
    { id: 'enchanted_blade', name: '附魔之刃', icon: '⚔️', rarity: 'rare' },
    { id: 'elixir_of_power', name: '力量靈藥', icon: '🍶', rarity: 'rare' },
    { id: 'dragon_scale_mail', name: '龍鱗甲', icon: '🐉', rarity: 'epic' },
    { id: 'staff_of_storms', name: '風暴法杖', icon: '🪄', rarity: 'epic' },
    { id: 'crown_of_kings', name: '王者之冠', icon: '👑', rarity: 'legendary' },
    { id: 'phoenix_feather', name: '鳳凰羽毛', icon: '🪶', rarity: 'legendary' }
  ];
  RPG.DUNGEON_FALLBACK_LOOT = deepClone(FALLBACK_LOOT);

  function normalizeLootResult(result, rng, level, rarity) {
    // 把兄弟模組 generateLoot 的各種回傳形狀正規化為
    // {gold, items:[{id,name,icon,rarity,...}]}。
    if (!result) return null;
    if (Array.isArray(result)) {
      return { gold: 0, items: result.map(normalizeItem).filter(Boolean) };
    }
    if (typeof result === 'object') {
      var items = arr(result.items || result.loot || result.drops)
        .map(normalizeItem).filter(Boolean);
      var gold = isNum(result.gold) ? Math.max(0, Math.round(result.gold)) : 0;
      if (!items.length && !gold && result.id) {
        items = [normalizeItem(result)].filter(Boolean);
      }
      if (items.length || gold) return { gold: gold, items: items };
    }
    return null;
  }
  function normalizeItem(item) {
    if (!item) return null;
    if (typeof item === 'string') {
      return { id: item, name: item, icon: '📦', rarity: 'common' };
    }
    if (typeof item === 'object') {
      var copy = deepClone(item);
      copy.id = str(copy.id, str(copy.itemId, 'item'));
      copy.name = str(copy.name, copy.id);
      copy.icon = str(copy.icon, '📦');
      copy.rarity = str(copy.rarity, 'common');
      return copy;
    }
    return null;
  }

  function fallbackLoot(rng, level, rarity) {
    var rarityRank = CHEST_RARITIES.indexOf(rarity);
    if (rarityRank < 0) rarityRank = 0;
    var goldBase = (15 + level * 9) * (1 + rarityRank * 0.9);
    var gold = Math.round(goldBase * rngRange(rng, 0.6, 1.6));
    var itemCount = 1 + (rngChance(rng, 0.35 + rarityRank * 0.12) ? 1 : 0) +
      (rarityRank >= 3 && rngChance(rng, 0.5) ? 1 : 0);
    var pool = FALLBACK_LOOT.filter(function (item) {
      var r = CHEST_RARITIES.indexOf(item.rarity);
      return r <= rarityRank + 1;
    });
    var items = [];
    for (var i = 0; i < itemCount; i++) {
      // 偏向與寶箱稀有度相符的物品。
      var weighted = pool.map(function (item) {
        var r = CHEST_RARITIES.indexOf(item.rarity);
        return { value: item, weight: r === rarityRank ? 5 : r < rarityRank ? 2 : 1 };
      });
      var picked = weightedPick(weighted, rng);
      if (picked) items.push(deepClone(picked));
    }
    return { gold: gold, items: items };
  }

  function generateChestLoot(rng, level, rarity) {
    if (typeof RPG.generateLoot === 'function') {
      var attempts = [
        function () {
          return RPG.generateLoot({ level: level, rarity: rarity, rng: rng, source: 'chest' });
        },
        function () { return RPG.generateLoot(level, rarity, rng); },
        function () { return RPG.generateLoot(rng, level); }
      ];
      for (var i = 0; i < attempts.length; i++) {
        try {
          var normalized = normalizeLootResult(attempts[i](), rng, level, rarity);
          if (normalized) {
            if (!normalized.gold) {
              normalized.gold = Math.round((12 + level * 8) * rngRange(rng, 0.5, 1.4));
            }
            return normalized;
          }
        } catch (e) { /* 試下一種呼叫形狀 */ }
      }
    }
    return fallbackLoot(rng, level, rarity);
  }

  var MIMIC_CHANCE = {
    common: 0.04, uncommon: 0.06, rare: 0.09, epic: 0.12, legendary: 0.16
  };

  RPG.openChest = function (chest, char, rng) {
    var c = obj(chest);
    var name = charName(char);
    if (c.opened) {
      return { gold: 0, items: [], mimic: false, alreadyOpened: true,
               log: '這個寶箱已經被打開過了，裡面空空如也。' };
    }
    c.opened = true;
    var rarity = CHEST_RARITIES.indexOf(c.rarity) >= 0 ? c.rarity : 'common';
    var level = clamp(int(c.lootLevel, charLevel(char, 1)), 1, 60);
    // 擬態怪！感知高的人有機會先察覺寶箱在「呼吸」。
    var mimicChance = MIMIC_CHANCE[rarity] || 0.05;
    if (c.secret) mimicChance *= 0.5; // 密室寶箱多半是真貨
    if (rngChance(rng, mimicChance)) {
      var percMod = charMod(char,
        ['perceptionMod', 'perception', 'wisdom', 'wis', 'per'], 10);
      var noticed = rngRoll(rng, 20) + percMod >= 15;
      var bite = noticed ? 0 : Math.max(1, Math.round((6 + level * 2.5) * rngRange(rng, 0.7, 1.2)));
      if (bite > 0) applyDamageToChar(char, bite);
      return {
        gold: 0, items: [], mimic: true, enemyId: 'mimic',
        damage: bite, noticed: noticed, keyId: c.keyId || null,
        log: noticed
          ? name + '注意到寶箱的蓋子在微微起伏——是擬態怪！'
          : '寶箱突然張開血盆大口，是擬態怪！' + name + '被咬傷，受到 ' + bite + ' 點傷害。'
      };
    }
    var loot = generateChestLoot(rng, level, rarity);
    var rarityName = rarity;
    if (typeof RPG.rarityName === 'function') {
      try { rarityName = RPG.rarityName(rarity) || rarity; } catch (e) { /* 後備 */ }
    }
    var itemNames = loot.items.map(function (item) {
      return (item.icon || '') + item.name;
    }).join('、');
    var log = name + '打開了' + rarityName + '寶箱，獲得 ' + loot.gold + ' 金幣' +
      (itemNames ? '與 ' + itemNames : '') + '。';
    if (c.keyId) log += '箱底還躺著一把鑰匙！';
    return {
      gold: loot.gold, items: loot.items, mimic: false,
      keyId: c.keyId || null, rarity: rarity, log: log
    };
  };

  RPG.chestAt = function (floor, x, y) {
    var chests = arr(floor && floor.chests);
    for (var i = 0; i < chests.length; i++) {
      if (chests[i].x === x && chests[i].y === y) return chests[i];
    }
    return null;
  };

  RPG.unlockDoor = function (floor, x, y, keyId) {
    var locked = arr(floor && floor.lockedDoors);
    for (var i = 0; i < locked.length; i++) {
      if (locked[i].x === x && locked[i].y === y) {
        if (keyId && locked[i].keyId !== keyId) {
          return { success: false, log: '這把鑰匙不合這道鎖。' };
        }
        var removed = locked.splice(i, 1)[0];
        return { success: true, keyId: removed.keyId,
                 log: '鑰匙轉動，門鎖喀噠一聲打開了。' };
      }
    }
    return { success: false, log: '這道門沒有上鎖。' };
  };

  RPG.revealSecretWall = function (floor, x, y) {
    if (!floor || tileAt(floor, x, y) !== DTILE.SECRET_WALL) {
      return { success: false, log: '這裡只是普通的牆壁。' };
    }
    floor.tiles[y][x] = DTILE.DOOR;
    return { success: true, log: '牆壁緩緩滑開，露出隱藏的通道！' };
  };

  RPG.searchSecretWalls = function (floor, x, y, radius, perception, rng) {
    var found = [];
    if (!floor) return found;
    var r = clamp(int(radius, 2), 0, 12);
    var percMod = isNum(perception)
      ? (perception >= 8 ? abilityMod(perception) : perception)
      : charMod(perception, ['perceptionMod', 'perception', 'wisdom', 'wis'], 10);
    for (var yy = y - r; yy <= y + r; yy++) {
      for (var xx = x - r; xx <= x + r; xx++) {
        if (tileAt(floor, xx, yy) !== DTILE.SECRET_WALL) continue;
        if (rngRoll(rng, 20) + percMod >= 14) {
          found.push({ x: xx, y: yy });
        }
      }
    }
    return found;
  };

  /* ---------------- 序列化 ----------------
     地磚代碼 0-11 對應字元 0-9a-b，以 RLE 壓縮連續相同
     地磚（牆壁佔多數，效果顯著）。格式：每列為
     "字元:次數" 段落以 "," 串接，列與列以 "/" 分隔，
     無歧義且可逐列獨立解碼。 */

  var TILE_CHARS = '0123456789ab';
  function encodeTilesCompact(floor) {
    var rows = [];
    for (var y = 0; y < floor.h; y++) {
      var segments = [];
      var runCode = null, runLen = 0;
      for (var x = 0; x < floor.w; x++) {
        var code = clamp(int(floor.tiles[y][x], 0), 0, 11);
        if (code === runCode) runLen++;
        else {
          if (runCode !== null) segments.push(TILE_CHARS[runCode] + ':' + runLen);
          runCode = code; runLen = 1;
        }
      }
      if (runCode !== null) segments.push(TILE_CHARS[runCode] + ':' + runLen);
      rows.push(segments.join(','));
    }
    return rows.join('/');
  }
  function decodeTilesCompact(encoded, w, h) {
    var rows = String(encoded || '').split('/');
    var tiles = [];
    for (var y = 0; y < h; y++) {
      var row = [];
      var segments = (rows[y] || '').split(',');
      segments.forEach(function (seg) {
        if (!seg) return;
        var parts = seg.split(':');
        var code = TILE_CHARS.indexOf(parts[0]);
        if (code === -1) code = DTILE.WALL;
        var count = clamp(int(parts[1], 1), 1, w);
        for (var k = 0; k < count && row.length < w; k++) row.push(code);
      });
      while (row.length < w) row.push(DTILE.WALL);
      tiles.push(row.slice(0, w));
    }
    return tiles;
  }
  function serializeFloor(floor) {
    var copy = deepClone(floor);
    copy.tilesEncoded = encodeTilesCompact(floor);
    delete copy.tiles;
    // 謎題狀態含函式外的純資料，可直接序列化；但 Set 需轉陣列。
    arr(copy.puzzles).forEach(function (p) {
      if (p.puzzle && p.puzzle.state) {
        Object.keys(p.puzzle.state).forEach(function (k) {
          if (isSetLike(p.puzzle.state[k])) {
            p.puzzle.state[k] = Array.from(p.puzzle.state[k]);
          }
        });
      }
    });
    return copy;
  }

  RPG.serializeDungeon = function (dungeon) {
    var d = obj(dungeon);
    var payload = {
      version: 1,
      kind: 'kavalan-dungeon',
      id: d.id, name: d.name, theme: d.theme, themeName: d.themeName,
      icon: d.icon, desc: d.desc, ambient: d.ambient,
      palette: deepClone(d.palette), level: d.level, seed: d.seed,
      difficulty: deepClone(d.difficulty),
      floors: arr(d.floors).map(serializeFloor)
    };
    return JSON.stringify(payload);
  };

  RPG.deserializeDungeon = function (data) {
    var payload = data;
    if (typeof data === 'string') {
      try { payload = JSON.parse(data); }
      catch (e) { return null; }
    }
    if (!payload || typeof payload !== 'object') return null;
    var floors = arr(payload.floors).map(function (f) {
      var floor = deepClone(f);
      floor.tiles = decodeTilesCompact(f.tilesEncoded, f.w, f.h);
      delete floor.tilesEncoded;
      floor.rooms = arr(floor.rooms);
      floor.traps = arr(floor.traps);
      floor.chests = arr(floor.chests);
      floor.spawns = arr(floor.spawns);
      floor.decor = arr(floor.decor);
      floor.secretRooms = arr(floor.secretRooms);
      floor.lockedDoors = arr(floor.lockedDoors);
      floor.puzzles = arr(floor.puzzles);
      floor.keys = arr(floor.keys);
      return floor;
    });
    return {
      id: payload.id, name: payload.name, theme: payload.theme,
      themeName: payload.themeName, icon: payload.icon,
      desc: payload.desc, ambient: payload.ambient,
      palette: payload.palette, level: payload.level, seed: payload.seed,
      difficulty: payload.difficulty ||
        RPG.dungeonDifficulty(payload.level || 1, floors.length || 1),
      floors: floors
    };
  };

  /* ---------------- 驗證 ---------------- */

  RPG.validateDungeon = function (dungeon) {
    var errors = [];
    if (!dungeon || typeof dungeon !== 'object') {
      return ['地城物件不存在'];
    }
    if (!str(dungeon.name, '')) errors.push('地城缺少名稱');
    if (!themeById(dungeon.theme)) errors.push('未知的主題：' + dungeon.theme);
    var floors = arr(dungeon.floors);
    if (floors.length < 1 || floors.length > 5) {
      errors.push('樓層數應為 1~5，實際為 ' + floors.length);
    }
    floors.forEach(function (floor, fi) {
      var prefix = '第 ' + (fi + 1) + ' 層：';
      if (!floor || !Array.isArray(floor.tiles)) {
        errors.push(prefix + '缺少地磚資料');
        return;
      }
      if (floor.tiles.length !== floor.h) {
        errors.push(prefix + '地磚列數與高度不符');
      }
      var x, y;
      for (y = 0; y < floor.h; y++) {
        var row = floor.tiles[y] || [];
        if (row.length !== floor.w) {
          errors.push(prefix + '第 ' + y + ' 列寬度不符');
          break;
        }
        for (x = 0; x < floor.w; x++) {
          var code = row[x];
          if (!isNum(code) || code < 0 || code > 11) {
            errors.push(prefix + '(' + x + ',' + y + ') 地磚代碼無效：' + code);
            y = floor.h; // 跳出外層
            break;
          }
          var border = x === 0 || y === 0 || x === floor.w - 1 || y === floor.h - 1;
          if (border && tileInfo(code).walkable) {
            errors.push(prefix + '邊界 (' + x + ',' + y + ') 不應可通行');
            y = floor.h;
            break;
          }
        }
      }
      // 房間：範圍內、不重疊、中心可走。
      var rooms = arr(floor.rooms);
      if (rooms.length < 2) errors.push(prefix + '房間太少（' + rooms.length + '）');
      rooms.forEach(function (room) {
        if (room.x < 1 || room.y < 1 ||
            room.x + room.w > floor.w - 1 || room.y + room.h > floor.h - 1) {
          errors.push(prefix + '房間 ' + room.id + ' 超出範圍');
        }
        if (!tileInfo(tileAt(floor, room.cx, room.cy)).walkable) {
          errors.push(prefix + '房間 ' + room.id + ' 中心不可通行');
        }
        if (!ROOM_TYPE_INFO[room.type]) {
          errors.push(prefix + '房間 ' + room.id + ' 類型未知：' + room.type);
        }
      });
      for (var i = 0; i < rooms.length; i++) {
        for (var j = i + 1; j < rooms.length; j++) {
          if (roomsOverlap(rooms[i], rooms[j], 0)) {
            errors.push(prefix + '房間 ' + rooms[i].id + ' 與 ' +
                        rooms[j].id + ' 重疊');
          }
        }
      }
      // 入口與出口。
      if (!floor.entrance) errors.push(prefix + '缺少入口');
      else if (!tileInfo(tileAt(floor, floor.entrance.x, floor.entrance.y)).walkable) {
        errors.push(prefix + '入口不可通行');
      }
      var isFinal = fi === floors.length - 1;
      if (!floor.exit) {
        errors.push(prefix + '缺少出口');
      } else {
        if (!tileInfo(tileAt(floor, floor.exit.x, floor.exit.y)).walkable) {
          errors.push(prefix + '出口不可通行');
        }
        if (!isFinal &&
            tileAt(floor, floor.exit.x, floor.exit.y) !== DTILE.STAIRS_DOWN) {
          errors.push(prefix + '非最終層出口應為下行樓梯');
        }
      }
      if (isFinal && floors.length > 0) {
        var hasBoss = rooms.some(function (r) { return r.type === 'boss'; });
        if (!hasBoss) errors.push(prefix + '最終層缺少首領房');
        var hasBossSpawn = arr(floor.spawns).some(function (s) { return s.boss; });
        if (!hasBossSpawn) errors.push(prefix + '最終層缺少首領生成點');
      }
      // 連通性（排除密室）。
      if (floor.entrance) {
        var conn = RPG.dungeonConnectivity(floor);
        if (!conn.connected) {
          errors.push(prefix + '地城不連通（可達 ' + conn.reachableTiles +
                      '/' + conn.totalFloorTiles + '）');
        }
        if (floor.exit && !conn.exitReachable) {
          errors.push(prefix + '入口無法抵達出口');
        }
        var path = floor.exit
          ? RPG.findPathDungeon(floor, floor.entrance.x, floor.entrance.y,
                                floor.exit.x, floor.exit.y)
          : [];
        if (floor.exit && !path.length) {
          errors.push(prefix + 'A* 找不到入口到出口的路徑');
        }
      }
      // 陷阱／寶箱／生成點位置合法性。
      arr(floor.traps).forEach(function (trap) {
        if (tileAt(floor, trap.x, trap.y) !== DTILE.TRAP && !trap.triggered) {
          errors.push(prefix + '陷阱 (' + trap.x + ',' + trap.y + ') 地磚不符');
        }
        if (!TRAP_TYPES.some(function (t) { return t.id === trap.type; })) {
          errors.push(prefix + '陷阱類型未知：' + trap.type);
        }
      });
      arr(floor.chests).forEach(function (chest) {
        if (tileAt(floor, chest.x, chest.y) !== DTILE.CHEST && !chest.opened) {
          errors.push(prefix + '寶箱 (' + chest.x + ',' + chest.y + ') 地磚不符');
        }
        if (CHEST_RARITIES.indexOf(chest.rarity) === -1) {
          errors.push(prefix + '寶箱稀有度未知：' + chest.rarity);
        }
      });
      arr(floor.spawns).forEach(function (spawn) {
        if (!tileInfo(tileAt(floor, spawn.x, spawn.y)).walkable) {
          errors.push(prefix + '生成點 (' + spawn.x + ',' + spawn.y + ') 不可通行');
        }
        if (!str(spawn.enemyId, '')) errors.push(prefix + '生成點缺少 enemyId');
        if (!(spawn.count >= 1)) errors.push(prefix + '生成點數量無效');
      });
      arr(floor.lockedDoors).forEach(function (door) {
        if (tileAt(floor, door.x, door.y) !== DTILE.DOOR) {
          errors.push(prefix + '上鎖門 (' + door.x + ',' + door.y + ') 不是門地磚');
        }
        if (!str(door.keyId, '')) errors.push(prefix + '上鎖門缺少 keyId');
      });
      arr(floor.secretRooms).forEach(function (id) {
        var room = rooms.filter(function (r) { return r.id === id; })[0];
        if (!room) errors.push(prefix + '密室 id ' + id + ' 不存在');
      });
      arr(floor.decor).forEach(function (d) {
        if (!inBounds(floor, d.x, d.y)) {
          errors.push(prefix + '裝飾 (' + d.x + ',' + d.y + ') 超出範圍');
        }
      });
    });
    return errors;
  };

  RPG.validateFloor = function (floor) {
    return RPG.validateDungeon({
      name: '驗證用', theme: (floor && floor.theme) || 'crypt',
      floors: [floor]
    });
  };

  /* ---------------- 謎題房 ----------------
     六種謎題狀態機。每種謎題在建立時就保證可解：
     火把與符文環是從「已解狀態」反向施加隨機操作生成，
     因此解法必然存在；石像佈局為手工驗證可解的模板。 */

  var PUZZLE_TYPES = [
    { id: 'lever_order', name: '拉桿順序', icon: '🎚️',
      desc: '牆上刻著謎語，依正確順序拉下五支拉桿才能開啟石門。',
      instructions: '依牆上符號的順序逐一拉桿，拉錯將全部重置。' },
    { id: 'floor_tiles', name: '踩磚謎題', icon: '👣',
      desc: '地板磚上浮現微光圖案，必須依序踩踏正確的地磚。',
      instructions: '依序踩下發光的地磚，踩錯將從頭開始。' },
    { id: 'torches', name: '火把點燃', icon: '🔥',
      desc: '一排火把受魔法牽連，點燃一支會影響相鄰的火把。',
      instructions: '讓所有火把同時燃燒；點燃或熄滅一支會連動左右鄰居。' },
    { id: 'statue_push', name: '石像推動', icon: '🗿',
      desc: '沉重的石像必須推到地面的符文基座上。',
      instructions: '移動角色推動石像，讓每座石像都停在符文基座上。' },
    { id: 'rune_match', name: '符文配對', icon: '🃏',
      desc: '石板背面刻著成對的符文，翻開並配對所有符文。',
      instructions: '每次翻開兩塊石板，符文相同即配對成功。' },
    { id: 'ring_align', name: '符文環對齊', icon: '⭕',
      desc: '三道同心符文環彼此牽連，轉動時會互相影響。',
      instructions: '轉動符文環，讓三道環的刻痕同時對準上方標記。' }
  ];
  RPG.PUZZLE_TYPES = deepClone(PUZZLE_TYPES);
  RPG.puzzleType = function (id) {
    for (var i = 0; i < PUZZLE_TYPES.length; i++) {
      if (PUZZLE_TYPES[i].id === id) return deepClone(PUZZLE_TYPES[i]);
    }
    return null;
  };

  var LEVER_SYMBOLS = ['日', '月', '星', '山', '川', '風', '雷', '火'];
  var RUNE_SYMBOLS = ['ᚠ', 'ᚢ', 'ᚦ', 'ᚨ', 'ᚱ', 'ᚲ', 'ᚷ', 'ᚹ', 'ᚺ', 'ᚾ'];

  function createLeverPuzzle(rng) {
    var count = 5;
    var sequence = shuffle([0, 1, 2, 3, 4], rng);
    var symbols = shuffle(LEVER_SYMBOLS.slice(), rng).slice(0, count);
    return {
      levers: [false, false, false, false, false],
      sequence: sequence,
      symbols: symbols,
      clue: sequence.map(function (i) { return symbols[i]; }).join(' → '),
      progress: 0
    };
  }
  function createFloorTilePuzzle(rng) {
    var size = 4;
    var cells = [];
    for (var i = 0; i < size * size; i++) cells.push(i);
    var pattern = shuffle(cells, rng).slice(0, 6);
    return { size: size, pattern: pattern, step: 0, pressed: [] };
  }
  function toggleTorch(state, index) {
    [index - 1, index, index + 1].forEach(function (i) {
      if (i >= 0 && i < state.torches.length) {
        state.torches[i] = !state.torches[i];
      }
    });
  }
  function createTorchPuzzle(rng) {
    var state = { torches: [true, true, true, true, true], solution: [] };
    var guard = 0;
    do {
      state.torches = [true, true, true, true, true];
      state.solution = [];
      var moves = rngInt(rng, 2, 4);
      for (var i = 0; i < moves; i++) {
        var idx = rngInt(rng, 0, 4);
        toggleTorch(state, idx);
        state.solution.push(idx);
      }
      guard++;
    } while (state.torches.every(Boolean) && guard < 40);
    return state;
  }
  var STATUE_LAYOUTS = [
    { // 石像向上推到基座
      w: 7, h: 7,
      walls: [[3, 2]],
      player: { x: 3, y: 5 },
      statues: [{ x: 2, y: 3 }, { x: 4, y: 3 }],
      targets: [{ x: 2, y: 1 }, { x: 4, y: 1 }]
    },
    { // 石像向右推到基座
      w: 9, h: 7,
      walls: [[5, 3]],
      player: { x: 2, y: 3 },
      statues: [{ x: 3, y: 2 }, { x: 3, y: 4 }],
      targets: [{ x: 6, y: 2 }, { x: 6, y: 4 }]
    },
    { // 三座石像向上推
      w: 9, h: 7,
      walls: [],
      player: { x: 4, y: 5 },
      statues: [{ x: 2, y: 3 }, { x: 4, y: 3 }, { x: 6, y: 3 }],
      targets: [{ x: 2, y: 1 }, { x: 4, y: 1 }, { x: 6, y: 1 }]
    }
  ];
  function createStatuePuzzle(rng) {
    var layout = deepClone(rngPick(rng, STATUE_LAYOUTS));
    var walls = [];
    var x, y;
    for (x = 0; x < layout.w; x++) {
      walls.push([x, 0]);
      walls.push([x, layout.h - 1]);
    }
    for (y = 0; y < layout.h; y++) {
      walls.push([0, y]);
      walls.push([layout.w - 1, y]);
    }
    layout.walls = walls.concat(layout.walls);
    return layout;
  }
  function createRuneMatchPuzzle(rng) {
    var pairs = 6;
    var runes = shuffle(RUNE_SYMBOLS.slice(), rng).slice(0, pairs);
    var deck = shuffle(runes.concat(runes), rng);
    return {
      cards: deck.map(function (rune) {
        return { rune: rune, faceUp: false, matched: false };
      }),
      flipped: [], matchedPairs: 0, totalPairs: pairs, lastPair: null
    };
  }
  function rotateRing(state, index, dir) {
    // 連動規則：轉 0 號環帶動 1 號反向；轉 1 號帶動 2 號同向；
    // 轉 2 號只動自己。因此由外而內或反推都可解。
    var d = dir < 0 ? -1 : 1;
    state.rings[index] = (state.rings[index] + d + 8) % 8;
    if (index === 0) state.rings[1] = (state.rings[1] - d + 8) % 8;
    if (index === 1) state.rings[2] = (state.rings[2] + d + 8) % 8;
  }
  function createRingPuzzle(rng) {
    var state = { rings: [0, 0, 0], target: [0, 0, 0], solution: [] };
    var guard = 0;
    do {
      state.rings = [0, 0, 0];
      state.solution = [];
      var moves = rngInt(rng, 3, 6);
      for (var i = 0; i < moves; i++) {
        var idx = rngInt(rng, 0, 2);
        var dir = rngChance(rng, 0.5) ? 1 : -1;
        rotateRing(state, idx, dir);
        state.solution.push({ ring: idx, dir: -dir });
      }
      guard++;
    } while (state.rings.every(function (r) { return r === 0; }) && guard < 40);
    state.solution.reverse();
    return state;
  }

  var PUZZLE_CREATORS = {
    lever_order: createLeverPuzzle,
    floor_tiles: createFloorTilePuzzle,
    torches: createTorchPuzzle,
    statue_push: createStatuePuzzle,
    rune_match: createRuneMatchPuzzle,
    ring_align: createRingPuzzle
  };

  var puzzleCounter = 0;
  RPG.createPuzzle = function (type, rng) {
    var r = rng || makeRng(Date.now() % 1000000);
    var typeId = type && typeof type === 'object' ? type.id : type;
    if (!PUZZLE_CREATORS[typeId]) {
      typeId = rngPick(r, PUZZLE_TYPES).id;
    }
    var def = RPG.puzzleType(typeId);
    var state = PUZZLE_CREATORS[typeId](r);
    puzzleCounter++;
    return {
      id: 'puzzle_' + typeId + '_' + puzzleCounter,
      type: typeId,
      name: def.name,
      icon: def.icon,
      desc: def.desc,
      instructions: def.instructions,
      state: state,
      initial: deepClone(state),
      solved: false,
      moves: 0,
      attempts: 0,
      feedback: def.instructions
    };
  };

  function normalizePuzzleAction(action) {
    if (typeof action === 'number') return { index: action };
    if (typeof action === 'string') {
      var dirs = {
        up: { dx: 0, dy: -1 }, north: { dx: 0, dy: -1 }, '上': { dx: 0, dy: -1 },
        down: { dx: 0, dy: 1 }, south: { dx: 0, dy: 1 }, '下': { dx: 0, dy: 1 },
        left: { dx: -1, dy: 0 }, west: { dx: -1, dy: 0 }, '左': { dx: -1, dy: 0 },
        right: { dx: 1, dy: 0 }, east: { dx: 1, dy: 0 }, '右': { dx: 1, dy: 0 }
      };
      if (dirs[action]) return { type: 'move', dx: dirs[action].dx, dy: dirs[action].dy };
      if (action === 'reset') return { type: 'reset' };
      return { type: action };
    }
    return obj(action);
  }

  function puzzleResult(puzzle, feedback) {
    puzzle.feedback = feedback;
    return {
      solved: puzzle.solved, feedback: feedback,
      moves: puzzle.moves, attempts: puzzle.attempts,
      state: puzzle.state
    };
  }

  function actLever(puzzle, action) {
    var state = puzzle.state;
    var index = int(action.index, -1);
    if (index < 0 || index >= state.levers.length) {
      return puzzleResult(puzzle, '沒有這支拉桿。');
    }
    puzzle.moves++;
    if (index === state.sequence[state.progress]) {
      state.levers[index] = true;
      state.progress++;
      if (state.progress >= state.sequence.length) {
        puzzle.solved = true;
        return puzzleResult(puzzle, '最後一支拉桿落下，石門轟然開啟！');
      }
      return puzzleResult(puzzle,
        '「' + state.symbols[index] + '」拉桿落下，機關發出喀噠聲（' +
        state.progress + '/' + state.sequence.length + '）。');
    }
    puzzle.attempts++;
    state.levers = state.levers.map(function () { return false; });
    state.progress = 0;
    return puzzleResult(puzzle, '順序錯誤！所有拉桿彈回原位。牆上的刻字是：' + state.clue);
  }

  function actFloorTiles(puzzle, action) {
    var state = puzzle.state;
    var index = action.index;
    if (index === undefined && isNum(action.x) && isNum(action.y)) {
      index = action.y * state.size + action.x;
    }
    index = int(index, -1);
    if (index < 0 || index >= state.size * state.size) {
      return puzzleResult(puzzle, '那裡沒有地磚。');
    }
    puzzle.moves++;
    if (index === state.pattern[state.step]) {
      state.pressed.push(index);
      state.step++;
      if (state.step >= state.pattern.length) {
        puzzle.solved = true;
        return puzzleResult(puzzle, '所有地磚依序亮起，暗門滑開了！');
      }
      return puzzleResult(puzzle,
        '地磚亮起微光（' + state.step + '/' + state.pattern.length + '）。');
    }
    puzzle.attempts++;
    state.step = 0;
    state.pressed = [];
    return puzzleResult(puzzle, '踩錯了！光芒熄滅，圖案重新浮現。');
  }

  function actTorches(puzzle, action) {
    var state = puzzle.state;
    var index = int(action.index, -1);
    if (index < 0 || index >= state.torches.length) {
      return puzzleResult(puzzle, '沒有這支火把。');
    }
    puzzle.moves++;
    toggleTorch(state, index);
    var lit = state.torches.filter(Boolean).length;
    if (lit === state.torches.length) {
      puzzle.solved = true;
      return puzzleResult(puzzle, '所有火把同時燃燒，火焰匯聚成開啟石門的鑰匙！');
    }
    return puzzleResult(puzzle,
      '火把的火焰跳動著，目前 ' + lit + '/' + state.torches.length + ' 支燃燒中。');
  }

  function actStatue(puzzle, action) {
    var state = puzzle.state;
    var dx = int(action.dx, 0), dy = int(action.dy, 0);
    if (action.dir) {
      var dirs = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] };
      var d = dirs[action.dir];
      if (d) { dx = d[0]; dy = d[1]; }
    }
    if (Math.abs(dx) + Math.abs(dy) !== 1) {
      return puzzleResult(puzzle, '只能朝上下左右移動一格。');
    }
    var wallSet = {};
    state.walls.forEach(function (w) { wallSet[key(w[0], w[1])] = true; });
    var nx = state.player.x + dx, ny = state.player.y + dy;
    if (wallSet[key(nx, ny)]) {
      return puzzleResult(puzzle, '牆壁擋住了去路。');
    }
    var statue = null;
    state.statues.forEach(function (s) {
      if (s.x === nx && s.y === ny) statue = s;
    });
    puzzle.moves++;
    if (statue) {
      var bx = nx + dx, by = ny + dy;
      var blocked = wallSet[key(bx, by)] || state.statues.some(function (s) {
        return s !== statue && s.x === bx && s.y === by;
      });
      if (blocked) {
        return puzzleResult(puzzle, '石像後方沒有空間，推不動。');
      }
      statue.x = bx;
      statue.y = by;
    }
    state.player.x = nx;
    state.player.y = ny;
    var onTarget = state.statues.filter(function (s) {
      return state.targets.some(function (t) { return t.x === s.x && t.y === s.y; });
    }).length;
    if (onTarget === state.statues.length) {
      puzzle.solved = true;
      return puzzleResult(puzzle, '所有石像都就定位，符文基座亮起光芒，石門開啟！');
    }
    return puzzleResult(puzzle,
      statue ? '石像緩緩滑動（' + onTarget + '/' + state.statues.length + ' 就位）。'
             : '你移動了一步。');
  }

  function actRuneMatch(puzzle, action) {
    var state = puzzle.state;
    var index = int(action.index, -1);
    if (index < 0 || index >= state.cards.length) {
      return puzzleResult(puzzle, '沒有這塊石板。');
    }
    var card = state.cards[index];
    if (card.matched) return puzzleResult(puzzle, '這塊石板已經配對完成。');
    if (card.faceUp) return puzzleResult(puzzle, '這塊石板已經翻開了。');
    puzzle.moves++;
    card.faceUp = true;
    state.flipped.push(index);
    if (state.flipped.length < 2) {
      return puzzleResult(puzzle, '翻開了符文「' + card.rune + '」，再選一塊。');
    }
    var first = state.cards[state.flipped[0]];
    var second = state.cards[state.flipped[1]];
    state.lastPair = state.flipped.slice();
    state.flipped = [];
    puzzle.attempts++;
    if (first.rune === second.rune) {
      first.matched = true;
      second.matched = true;
      state.matchedPairs++;
      if (state.matchedPairs >= state.totalPairs) {
        puzzle.solved = true;
        return puzzleResult(puzzle, '所有符文配對完成，石板沉入地面，通道出現！');
      }
      return puzzleResult(puzzle,
        '符文「' + first.rune + '」配對成功（' + state.matchedPairs +
        '/' + state.totalPairs + '）！');
    }
    first.faceUp = false;
    second.faceUp = false;
    return puzzleResult(puzzle,
      '「' + first.rune + '」與「' + second.rune + '」不相配，石板翻了回去。');
  }

  function actRing(puzzle, action) {
    var state = puzzle.state;
    var index = int(action.index !== undefined ? action.index : action.ring, -1);
    if (index < 0 || index >= state.rings.length) {
      return puzzleResult(puzzle, '沒有這道符文環。');
    }
    var dir = action.dir === -1 || action.direction === 'counterclockwise' ? -1 : 1;
    puzzle.moves++;
    rotateRing(state, index, dir);
    var aligned = state.rings.filter(function (r, i) {
      return r === state.target[i];
    }).length;
    if (aligned === state.rings.length) {
      puzzle.solved = true;
      return puzzleResult(puzzle, '三道符文環同時對齊，機關核心發出悅耳的嗡鳴！');
    }
    return puzzleResult(puzzle,
      '符文環轉動，牽連的環也隨之偏移（' + aligned + '/' +
      state.rings.length + ' 對齊）。');
  }

  var PUZZLE_ACTORS = {
    lever_order: actLever,
    floor_tiles: actFloorTiles,
    torches: actTorches,
    statue_push: actStatue,
    rune_match: actRuneMatch,
    ring_align: actRing
  };

  RPG.puzzleAct = function (puzzle, action) {
    if (!puzzle || !PUZZLE_ACTORS[puzzle.type]) {
      return { solved: false, feedback: '未知的謎題。', moves: 0, attempts: 0 };
    }
    if (puzzle.solved) {
      return { solved: true, feedback: '謎題已經解開了。',
               moves: puzzle.moves, attempts: puzzle.attempts,
               state: puzzle.state };
    }
    var act = normalizePuzzleAction(action);
    if (act.type === 'reset') {
      return RPG.puzzleReset(puzzle);
    }
    return PUZZLE_ACTORS[puzzle.type](puzzle, act);
  };

  RPG.puzzleReset = function (puzzle) {
    if (!puzzle || !puzzle.initial) {
      return { solved: false, feedback: '無法重置這個謎題。' };
    }
    puzzle.state = deepClone(puzzle.initial);
    puzzle.solved = false;
    puzzle.moves = 0;
    puzzle.attempts++;
    return puzzleResult(puzzle, '謎題重置回初始狀態。');
  };

  RPG.puzzleHint = function (puzzle) {
    if (!puzzle) return '';
    var state = puzzle.state || {};
    switch (puzzle.type) {
      case 'lever_order':
        return '牆上的刻字順序是：' + state.clue;
      case 'floor_tiles': {
        var next = state.pattern[state.step];
        return '下一塊發光地磚在第 ' + (Math.floor(next / state.size) + 1) +
          ' 列第 ' + (next % state.size + 1) + ' 行。';
      }
      case 'torches':
        return '試著依序操作第 ' +
          state.solution.map(function (i) { return i + 1; }).join('、') +
          ' 支火把（從初始狀態開始）。';
      case 'statue_push':
        return '先站到石像後方再推；推到牆角的石像將無法移動，可重置謎題。';
      case 'rune_match':
        return '記住翻開過的符文位置，逐一配對。';
      case 'ring_align':
        return '先轉最外環，再處理中環，最後微調內環；連動規則是關鍵。';
      default:
        return puzzle.instructions || '';
    }
  };

  RPG.puzzleProgress = function (puzzle) {
    if (!puzzle) return 0;
    if (puzzle.solved) return 1;
    var state = puzzle.state || {};
    switch (puzzle.type) {
      case 'lever_order':
        return state.progress / state.sequence.length;
      case 'floor_tiles':
        return state.step / state.pattern.length;
      case 'torches':
        return state.torches.filter(Boolean).length / state.torches.length;
      case 'statue_push': {
        var on = state.statues.filter(function (s) {
          return state.targets.some(function (t) {
            return t.x === s.x && t.y === s.y;
          });
        }).length;
        return on / state.statues.length;
      }
      case 'rune_match':
        return state.matchedPairs / state.totalPairs;
      case 'ring_align':
        return state.rings.filter(function (r, i) {
          return r === state.target[i];
        }).length / state.rings.length;
      default:
        return 0;
    }
  };

  /* ---------------- 探索與休息輔助 ---------------- */

  RPG.exploreStep = function (floor, explored, x, y, opts) {
    // 玩家移動一格後的標準結算：更新已探索、偵測陷阱與密牆、
    // 回報當前格的互動提示。UI 層只需呼叫這一個函式。
    var o = obj(opts);
    var radius = clamp(int(o.radius, 8), 1, 20);
    var set = explored || new Set();
    RPG.updateExplored(floor, set, x, y, radius);
    var perception = o.perception !== undefined ? o.perception : o.char;
    var trapsFound = RPG.detectTraps(
      floor, x, y, clamp(int(o.detectRadius, 3), 0, 10), perception, o.rng);
    var secretsFound = o.searchSecrets
      ? RPG.searchSecretWalls(floor, x, y, 2, perception, o.rng) : [];
    var code = tileAt(floor, x, y);
    var hints = [];
    if (code === DTILE.STAIRS_DOWN) hints.push('這裡有下行樓梯。');
    if (code === DTILE.STAIRS_UP) hints.push('這裡是回到上一層的樓梯。');
    if (code === DTILE.ALTAR) hints.push('古老的祭壇，可以在此休息祈禱。');
    if (code === DTILE.FOUNTAIN) hints.push('清澈的噴泉，喝一口或許能恢復體力。');
    if (code === DTILE.WATER) hints.push('積水及膝，移動將變得緩慢。');
    var chest = RPG.chestAt(floor, x, y);
    if (chest && !chest.opened) hints.push('腳邊有一個未開啟的寶箱。');
    var trap = RPG.trapAt(floor, x, y);
    if (trap && trap.detected && !trap.triggered && !trap.disarmed) {
      hints.push('你察覺到這裡有' + trapTypeById(trap.type).name + '！');
    }
    var room = roomAt(floor, x, y);
    return {
      explored: set,
      visible: RPG.computeFov(floor, x, y, radius),
      trapsFound: trapsFound,
      secretsFound: secretsFound,
      room: room,
      tile: code,
      tileName: tileInfo(code).name,
      hints: hints,
      exploredRatio: RPG.exploredRatio(floor, set)
    };
  };

  RPG.restAtShrine = function (floor, char, rng) {
    var hasAltar = arr(floor && floor.rooms).some(function (r) {
      return r.type === 'shrine';
    }) || !!(floor && floor.altar);
    var c = obj(char);
    var maxHp = charStat(c, ['maxHp', 'maxHealth'], 0);
    var hp = charStat(c, ['hp', 'health'], 0);
    if (!hasAltar) {
      return { healed: 0, log: '這裡沒有可以安全休息的祭壇。' };
    }
    if (!maxHp) {
      return { healed: 0, log: '在祭壇前靜坐片刻，心神安定了下來。' };
    }
    var healRatio = rngRange(rng, 0.3, 0.55);
    var healed = Math.min(maxHp - hp, Math.ceil(maxHp * healRatio));
    if (isNum(c.hp)) c.hp = hp + healed;
    else if (isNum(c.health)) c.health = hp + healed;
    var manaHealed = 0;
    var maxMp = charStat(c, ['maxMp', 'maxMana'], 0);
    var mp = charStat(c, ['mp', 'mana'], 0);
    if (maxMp && isNum(c.mp)) {
      manaHealed = Math.min(maxMp - mp, Math.ceil(maxMp * 0.4));
      c.mp = mp + manaHealed;
    }
    return {
      healed: healed, manaHealed: manaHealed,
      log: charName(char) + '在祭壇前休息，恢復了 ' + healed + ' 點生命' +
        (manaHealed ? '與 ' + manaHealed + ' 點法力' : '') + '。'
    };
  };

  RPG.drinkFromFountain = function (floor, char, rng) {
    if (!floor || !floor.fountain) {
      return { effect: null, log: '這層沒有噴泉。' };
    }
    var roll = rngNext(rng);
    var c = obj(char);
    if (roll < 0.55) {
      var maxHp = charStat(c, ['maxHp', 'maxHealth'], 0);
      var hp = charStat(c, ['hp', 'health'], 0);
      var healed = maxHp ? Math.min(maxHp - hp, Math.ceil(maxHp * 0.2)) : 0;
      if (isNum(c.hp)) c.hp = hp + healed;
      return { effect: 'heal', healed: healed,
               log: '泉水甘甜清涼，恢復了 ' + healed + ' 點生命。' };
    }
    if (roll < 0.8) {
      applyStatusToChar(char, 'blessed', 10);
      return { effect: 'blessing', healed: 0,
               log: '泉水中蘊含微弱的神聖力量，你感到被祝福了。' };
    }
    if (roll < 0.93) {
      return { effect: 'nothing', healed: 0,
               log: '只是普通的水，解了渴而已。' };
    }
    var damage = Math.max(1, Math.round(charLevel(char, 1) * 1.5));
    applyDamageToChar(char, damage);
    applyStatusToChar(char, 'poison', 3);
    return { effect: 'poison', healed: -damage,
             log: '泉水被污染了！你腹痛如絞，受到 ' + damage + ' 點傷害。' };
  };

  /* ---------------- 描述與摘要 ---------------- */

  RPG.describeRoom = function (floor, room, theme) {
    if (!room) return '狹窄的走廊，牆壁潮濕而冰冷。';
    var t = theme ? resolveTheme(theme, null) : null;
    var info = ROOM_TYPE_INFO[room.type] || ROOM_TYPE_INFO.normal;
    var parts = [info.icon + ' ' + info.name +
      '（' + room.w + '×' + room.h + '）'];
    var decorHere = arr(floor && floor.decor).filter(function (d) {
      return d.x >= room.x && d.x < room.x + room.w &&
             d.y >= room.y && d.y < room.y + room.h;
    });
    if (decorHere.length) {
      parts.push('房內有' + decorHere.map(function (d) {
        return RPG.decorName(d.kind);
      }).join('、') + '。');
    }
    var chests = arr(floor && floor.chests).filter(function (c) {
      return c.x >= room.x && c.x < room.x + room.w &&
             c.y >= room.y && c.y < room.y + room.h && !c.opened;
    });
    if (chests.length) parts.push('角落放著 ' + chests.length + ' 個寶箱。');
    var spawns = arr(floor && floor.spawns).filter(function (s) {
      return s.roomId === room.id;
    });
    if (spawns.length) {
      var total = spawns.reduce(function (sum, s) { return sum + (s.count || 1); }, 0);
      parts.push('有 ' + total + ' 名敵人盤踞於此。');
    }
    if (room.type === 'boss') parts.push('空氣沉重得令人窒息，首領就在這裡。');
    if (room.type === 'treasure') parts.push('金光閃爍，但守衛絕不會輕易放行。');
    if (room.type === 'shrine') parts.push('祭壇的燭光搖曳，是難得的安息之地。');
    if (room.type === 'puzzle') parts.push('牆上的機關等待著被解開。');
    if (room.type === 'secret') parts.push('無人知曉的密室，寶物靜靜沉睡。');
    if (t && t.ambient) parts.push(t.ambient);
    return parts.join(' ');
  };

  RPG.dungeonFloorSummary = function (floor) {
    if (!floor) return '';
    var conn = RPG.dungeonConnectivity(floor);
    var typeCounts = {};
    arr(floor.rooms).forEach(function (r) {
      typeCounts[r.type] = (typeCounts[r.type] || 0) + 1;
    });
    var typeText = Object.keys(typeCounts).map(function (type) {
      return RPG.roomTypeName(type) + '×' + typeCounts[type];
    }).join('、');
    var enemies = arr(floor.spawns).reduce(function (sum, s) {
      return sum + (s.count || 1);
    }, 0);
    return (floor.name || ('第 ' + (floor.index + 1) + ' 層')) +
      '（' + (RPG.DUNGEON_ALGO_NAMES[floor.algo] || floor.algo || '未知') +
      '，' + floor.w + '×' + floor.h + '）：' + typeText +
      '；陷阱 ' + arr(floor.traps).length + '、寶箱 ' +
      arr(floor.chests).length + '、敵人約 ' + enemies +
      '、連通率 ' + Math.round(conn.ratio * 100) + '%。';
  };

  RPG.dungeonSummary = function (dungeon) {
    if (!dungeon) return '';
    var stats = RPG.dungeonStats(dungeon);
    var lines = [
      (dungeon.icon || '🏰') + ' ' + dungeon.name +
        '（' + (dungeon.themeName || dungeon.theme) + '，等級 ' +
        dungeon.level + '）',
      dungeon.desc || '',
      dungeon.difficulty ? dungeon.difficulty.summary : '',
      '共 ' + stats.floors + ' 層、' + stats.rooms + ' 個房間、' +
        stats.enemies + ' 名敵人、' + stats.traps + ' 個陷阱、' +
        stats.chests + ' 個寶箱、' + stats.secretRooms + ' 間密室、' +
        stats.puzzles + ' 道謎題。'
    ];
    arr(dungeon.floors).forEach(function (floor) {
      lines.push('・' + RPG.dungeonFloorSummary(floor));
    });
    return lines.filter(Boolean).join('\n');
  };

  RPG.dungeonQuestHooks = function (dungeon) {
    // 依地城內容產生任務鉤子，供任務系統取用。
    if (!dungeon) return [];
    var stats = RPG.dungeonStats(dungeon);
    var hooks = [];
    var finalFloor = arr(dungeon.floors)[arr(dungeon.floors).length - 1];
    var boss = finalFloor && arr(finalFloor.spawns).filter(function (s) {
      return s.boss;
    })[0];
    hooks.push({
      id: 'slay_boss', type: 'kill',
      title: '討伐' + dungeon.name + '的首領',
      target: boss ? boss.enemyId : 'dungeon_lord',
      rewardGold: 200 + dungeon.level * 60,
      rewardXp: 300 + dungeon.level * 90
    });
    if (stats.secretRooms > 0) {
      hooks.push({
        id: 'find_secret', type: 'explore',
        title: '找出' + dungeon.name + '的密室',
        target: 'secret_room',
        rewardGold: 120 + dungeon.level * 30,
        rewardXp: 150 + dungeon.level * 40
      });
    }
    if (stats.puzzles > 0) {
      hooks.push({
        id: 'solve_puzzle', type: 'puzzle',
        title: '解開' + dungeon.name + '的古代謎題',
        target: 'puzzle',
        rewardGold: 100 + dungeon.level * 25,
        rewardXp: 200 + dungeon.level * 50
      });
    }
    hooks.push({
      id: 'clear_floor', type: 'clear',
      title: '肅清' + dungeon.name + '的所有敵人',
      target: 'all_enemies', count: stats.enemies,
      rewardGold: 150 + dungeon.level * 45,
      rewardXp: 250 + dungeon.level * 70
    });
    hooks.push({
      id: 'loot_chests', type: 'collect',
      title: '開啟' + dungeon.name + '的全部寶箱',
      target: 'chest', count: stats.chests,
      rewardGold: 80 + dungeon.level * 20,
      rewardXp: 120 + dungeon.level * 30
    });
    return hooks;
  };

  RPG.estimateClearReward = function (dungeon) {
    var stats = RPG.dungeonStats(dungeon);
    var level = clamp(int(obj(dungeon).level, 1), 1, 50);
    var theme = themeById(obj(dungeon).theme);
    var bonus = theme ? theme.lootBonus : 1;
    return {
      gold: Math.round((stats.chests * (30 + level * 8) +
        stats.enemies * (4 + level * 1.6)) * bonus),
      xp: Math.round(stats.enemies * (18 + level * 7) +
        stats.puzzles * 120 + stats.secretRooms * 90),
      items: stats.chests,
      minutes: RPG.dungeonDifficulty(level, stats.floors).estimatedMinutes
    };
  };

  /* ---------------- 模組資訊 ---------------- */

  RPG.DUNGEON_MODULE = {
    name: 'rpg-dungeon',
    version: '1.0.0',
    algos: RPG.DUNGEON_ALGOS.slice(),
    themes: RPG.dungeonThemeIds(),
    trapTypes: TRAP_TYPES.map(function (t) { return t.id; }),
    puzzleTypes: PUZZLE_TYPES.map(function (p) { return p.id; })
  };
})();
