/* WhiskyBoss Everything #1002 — civ-city.js
 * 文明模組：城市建立、成長、產出、生產、邊界、攻防、忠誠、貿易、總督、偉人。
 * Headless 純邏輯：不碰 DOM。資料表（BUILDINGS/DISTRICTS/WONDERS/UNITS/TECHS…）
 * 一律在呼叫當下讀取 civ.*，缺席時使用本檔內建的後備資料，讓本檔可獨立測試。
 * 座標：axial q,r；index = r*w+q。所有玩家可見文字為 zh-TW。
 */
var KOS = globalThis.KOS || (globalThis.KOS = {});
(function () {
  'use strict';
  var civ = KOS.civ || (KOS.civ = {});

  /* ============================== 基礎工具 ============================== */

  var YIELD_KEYS = ['food', 'prod', 'gold', 'science', 'culture', 'faith', 'tourism'];
  var YIELD_ZH = {
    food: '食物', prod: '生產力', gold: '金幣', science: '科學',
    culture: '文化', faith: '信仰', tourism: '觀光'
  };
  var DIRS = [[1, 0], [1, -1], [0, -1], [-1, 0], [-1, 1], [0, 1]];
  var WATER_TERRAINS = { ocean: 1, coast: 1, lake: 1, sea: 1, deep_ocean: 1 };
  var IMPASSABLE_TERRAINS = { mountain: 1, mountains: 1, ice: 1, snow_mountain: 1 };

  function isNum(v) { return typeof v === 'number' && isFinite(v); }
  function num(v, d) { return isNum(v) ? v : (isNum(d) ? d : 0); }
  function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }
  function round2(v) { return Math.round(num(v) * 100) / 100; }
  function floor(v) { return Math.floor(num(v)); }
  function arr(v) { return Array.isArray(v) ? v : []; }
  function obj(v) { return (v && typeof v === 'object' && !Array.isArray(v)) ? v : {}; }
  function hasOwn(o, k) { return !!o && Object.prototype.hasOwnProperty.call(o, k); }
  function str(v, d) { return (typeof v === 'string' && v.length) ? v : (d || ''); }
  function lower(v) { return str(v).toLowerCase(); }
  function includes(list, v) { return arr(list).indexOf(v) >= 0; }
  function unique(list) {
    var seen = {}, out = [];
    arr(list).forEach(function (v) {
      var k = String(v);
      if (!seen[k]) { seen[k] = 1; out.push(v); }
    });
    return out;
  }
  function emptyYields() {
    return { food: 0, prod: 0, gold: 0, science: 0, culture: 0, faith: 0, tourism: 0 };
  }
  function addYields(dst, src, scale) {
    var s = isNum(scale) ? scale : 1;
    if (!src) return dst;
    YIELD_KEYS.forEach(function (k) {
      var v = src[k];
      if (k === 'prod' && !isNum(v)) v = src.production;
      if (isNum(v)) dst[k] += v * s;
    });
    return dst;
  }
  function scaleYields(src, scale) {
    var out = emptyYields();
    return addYields(out, src, scale);
  }
  function roundYields(y) {
    YIELD_KEYS.forEach(function (k) { y[k] = round2(y[k]); });
    return y;
  }
  function yieldText(y) {
    var parts = [];
    YIELD_KEYS.forEach(function (k) {
      if (isNum(y[k]) && Math.abs(y[k]) >= 0.01) {
        parts.push(YIELD_ZH[k] + ' ' + (y[k] > 0 ? '+' : '') + round2(y[k]));
      }
    });
    return parts.length ? parts.join('、') : '無產出';
  }
  function clonePlain(v) {
    if (v === null || v === undefined) return v;
    try { return JSON.parse(JSON.stringify(v)); } catch (e) { return v; }
  }

  /* 確定性 RNG：狀態存在 game.rngState（數字或 {seed/state}），方便存檔重播。 */
  function nextRandom(game) {
    if (!game) return Math.random();
    var state;
    if (isNum(game.rngState)) {
      state = game.rngState >>> 0;
    } else if (game.rngState && typeof game.rngState === 'object') {
      state = num(game.rngState.state, num(game.rngState.seed, 123456789)) >>> 0;
    } else {
      state = 123456789;
    }
    if (state === 0) state = 987654321;
    state ^= state << 13; state >>>= 0;
    state ^= state >> 17;
    state ^= state << 5; state >>>= 0;
    if (game.rngState && typeof game.rngState === 'object') {
      game.rngState.state = state;
    } else {
      game.rngState = state;
    }
    return state / 4294967296;
  }
  function randInt(game, lo, hi) {
    return lo + Math.floor(nextRandom(game) * (hi - lo + 1));
  }
  function pickRandom(game, list) {
    if (!list || !list.length) return null;
    return list[Math.floor(nextRandom(game) * list.length)];
  }
  function shuffle(game, list) {
    var out = arr(list).slice();
    for (var i = out.length - 1; i > 0; i--) {
      var j = Math.floor(nextRandom(game) * (i + 1));
      var t = out[i]; out[i] = out[j]; out[j] = t;
    }
    return out;
  }

  function logEvent(game, type, text, city, playerId) {
    if (!game) return null;
    if (!Array.isArray(game.log)) game.log = [];
    var entry = {
      turn: num(game.turn, 1), type: type || 'city', text: text, msg: text,
      cityId: city ? city.id : null,
      playerId: isNum(playerId) ? playerId : (city ? city.owner : null)
    };
    game.log.push(entry);
    if (game.log.length > 2000) game.log.splice(0, game.log.length - 2000);
    return entry;
  }
  function fail(reason, extra) {
    var out = { ok: false, reason: reason, error: reason };
    if (extra) Object.keys(extra).forEach(function (k) { out[k] = extra[k]; });
    civ.lastCityError = reason;
    return out;
  }

  /* ============================== 資料存取（呼叫當下讀取） ============================== */

  function dataCollection(name) {
    var raw = civ[name];
    if (Array.isArray(raw)) return raw;
    if (raw && typeof raw === 'object') {
      return Object.keys(raw).map(function (k) {
        var v = raw[k];
        if (v && typeof v === 'object' && !v.id) {
          var copy = {};
          Object.keys(v).forEach(function (kk) { copy[kk] = v[kk]; });
          copy.id = k;
          return copy;
        }
        return v;
      }).filter(function (v) { return v && typeof v === 'object'; });
    }
    return null;
  }
  function dataById(name, id, fallbackTable) {
    var list = dataCollection(name);
    if (list) {
      for (var i = 0; i < list.length; i++) {
        if (list[i] && list[i].id === id) return list[i];
      }
    }
    if (fallbackTable && fallbackTable[id]) return fallbackTable[id];
    return null;
  }
  function dataList(name, fallbackTable) {
    var list = dataCollection(name);
    if (list && list.length) return list;
    if (!fallbackTable) return [];
    return Object.keys(fallbackTable).map(function (k) { return fallbackTable[k]; });
  }
  function defName(def, id) {
    if (!def) return id || '未知';
    return str(def.nameZh, str(def.zh, str(def.name, str(def.title, id || '未知'))));
  }
  function defCost(def, fallback) {
    if (!def) return num(fallback, 50);
    var c = def.cost;
    if (!isNum(c)) c = def.productionCost;
    if (!isNum(c)) c = def.prodCost;
    if (!isNum(c)) c = def.production;
    return isNum(c) && c > 0 ? c : num(fallback, 50);
  }
  function defYields(def) {
    var out = emptyYields();
    if (!def) return out;
    if (def.yields && typeof def.yields === 'object') addYields(out, def.yields);
    YIELD_KEYS.forEach(function (k) {
      if (isNum(def[k])) out[k] += def[k];
    });
    if (isNum(def.production)) out.prod += def.production;
    return out;
  }
  function defTech(def) {
    if (!def) return null;
    return def.requiresTech || def.tech || def.requiredTech || def.unlockTech || null;
  }
  function defCivic(def) {
    if (!def) return null;
    return def.requiresCivic || def.civic || def.requiredCivic || def.unlockCivic || null;
  }
  function defPrereqBuilding(def) {
    if (!def) return null;
    return def.requiresBuilding || def.prereqBuilding || def.requiredBuilding ||
      def.prerequisite || null;
  }
  function defDistrict(def) {
    if (!def) return null;
    return def.district || def.districtType || def.requiresDistrict || null;
  }

  /* 玩家科技/市政/政策集合可能是陣列、物件集合或 Map 式物件。 */
  function hasInCollection(coll, id) {
    if (!id) return true;
    if (Array.isArray(coll)) {
      for (var i = 0; i < coll.length; i++) {
        if (coll[i] === id) return true;
        if (coll[i] && typeof coll[i] === 'object' && coll[i].id === id) return true;
      }
      return false;
    }
    if (coll && typeof coll === 'object') return !!coll[id];
    return false;
  }
  function countCollection(coll) {
    if (Array.isArray(coll)) return coll.length;
    if (coll && typeof coll === 'object') {
      return Object.keys(coll).filter(function (k) { return !!coll[k]; }).length;
    }
    return 0;
  }
  function playerHasTech(player, id) {
    if (!id) return true;
    if (!player) return false;
    return hasInCollection(player.techs, id) || hasInCollection(player.technologies, id);
  }
  function playerHasCivic(player, id) {
    if (!id) return true;
    if (!player) return false;
    return hasInCollection(player.civics, id) || hasInCollection(player.cultureTechs, id);
  }
  function playerPolicyIds(player) {
    if (!player) return [];
    var raw = player.policies || player.policyCards || player.activePolicies || [];
    if (Array.isArray(raw)) {
      return raw.map(function (p) {
        return (p && typeof p === 'object') ? p.id : p;
      }).filter(Boolean);
    }
    if (raw && typeof raw === 'object') {
      return Object.keys(raw).filter(function (k) { return !!raw[k]; });
    }
    return [];
  }

  /* ============================== 後備資料表 ============================== */
  /* 其他 civ 檔案載入後會以 civ.DISTRICTS 等覆蓋；以下為獨立運作的後備值。 */

  var FALLBACK_DISTRICTS = {
    city_center: { id: 'city_center', name: '市中心', cost: 0, yields: {}, housing: 0 },
    campus: { id: 'campus', name: '學院區', cost: 54, yields: {}, requiresTech: 'writing', greatPeople: { scientist: 1 } },
    holy_site: { id: 'holy_site', name: '聖地', cost: 54, yields: { faith: 1 }, requiresTech: 'astrology', greatPeople: { prophet: 1 } },
    theater_square: { id: 'theater_square', name: '劇院廣場', cost: 54, yields: {}, requiresCivic: 'drama_poetry', greatPeople: { writer: 1, artist: 1, musician: 1 } },
    commercial_hub: { id: 'commercial_hub', name: '商業中心', cost: 54, yields: {}, requiresTech: 'currency', greatPeople: { merchant: 1 } },
    harbor: { id: 'harbor', name: '港口', cost: 54, yields: {}, requiresTech: 'celestial_navigation', greatPeople: { admiral: 1 } },
    industrial_zone: { id: 'industrial_zone', name: '工業區', cost: 54, yields: {}, requiresTech: 'apprenticeship', greatPeople: { engineer: 1 } },
    encampment: { id: 'encampment', name: '軍營區', cost: 54, yields: {}, requiresTech: 'bronze_working', greatPeople: { general: 1 } },
    entertainment_complex: { id: 'entertainment_complex', name: '娛樂區', cost: 54, yields: {}, requiresCivic: 'games_recreation', amenities: 1 },
    water_park: { id: 'water_park', name: '水上樂園', cost: 54, yields: {}, requiresCivic: 'natural_history', amenities: 1 },
    aqueduct: { id: 'aqueduct', name: '水渠', cost: 36, yields: {}, requiresTech: 'engineering', housing: 2 },
    dam: { id: 'dam', name: '水壩', cost: 81, yields: {}, requiresTech: 'buttress' },
    canal: { id: 'canal', name: '運河', cost: 81, yields: {}, requiresTech: 'steam_power' },
    neighborhood: { id: 'neighborhood', name: '社區', cost: 54, yields: {}, requiresCivic: 'urbanization' },
    aerodrome: { id: 'aerodrome', name: '機場', cost: 54, yields: {}, requiresTech: 'flight' },
    spaceport: { id: 'spaceport', name: '太空中心', cost: 1800, yields: {}, requiresTech: 'rocketry' },
    government_plaza: { id: 'government_plaza', name: '政府廣場', cost: 54, yields: {}, requiresCivic: 'state_workforce' },
    diplomatic_quarter: { id: 'diplomatic_quarter', name: '外交區', cost: 54, yields: {}, requiresCivic: 'mathematics' },
    preserve: { id: 'preserve', name: '自然保護區', cost: 54, yields: {}, requiresCivic: 'mysticism' }
  };

  var FALLBACK_BUILDINGS = {
    palace: { id: 'palace', name: '宮殿', cost: 0, district: 'city_center', yields: { prod: 2, gold: 5, science: 2, culture: 1 }, housing: 1, amenities: 1 },
    monument: { id: 'monument', name: '紀念碑', cost: 60, district: 'city_center', yields: { culture: 2 }, loyalty: 1 },
    granary: { id: 'granary', name: '穀倉', cost: 65, district: 'city_center', yields: { food: 1 }, housing: 2, requiresTech: 'pottery' },
    water_mill: { id: 'water_mill', name: '水磨坊', cost: 80, district: 'city_center', yields: { food: 1, prod: 1 }, requiresTech: 'wheel' },
    ancient_walls: { id: 'ancient_walls', name: '古代城牆', cost: 80, district: 'city_center', requiresTech: 'masonry', wallTier: 1 },
    medieval_walls: { id: 'medieval_walls', name: '中世紀城牆', cost: 225, district: 'city_center', requiresTech: 'castles', requiresBuilding: 'ancient_walls', wallTier: 2 },
    renaissance_walls: { id: 'renaissance_walls', name: '文藝復興城牆', cost: 305, district: 'city_center', requiresTech: 'siege_tactics', requiresBuilding: 'medieval_walls', wallTier: 3 },
    sewer: { id: 'sewer', name: '下水道', cost: 200, district: 'city_center', housing: 2, amenities: 1, requiresTech: 'sanitation' },
    library: { id: 'library', name: '圖書館', cost: 90, district: 'campus', yields: { science: 2 }, requiresTech: 'writing', greatPeople: { scientist: 1 } },
    university: { id: 'university', name: '大學', cost: 250, district: 'campus', yields: { science: 4, housing: 1 }, housing: 1, requiresTech: 'education', requiresBuilding: 'library', greatPeople: { scientist: 1 } },
    research_lab: { id: 'research_lab', name: '研究實驗室', cost: 580, district: 'campus', yields: { science: 5 }, requiresTech: 'chemistry', requiresBuilding: 'university', greatPeople: { scientist: 1 } },
    shrine: { id: 'shrine', name: '神社', cost: 70, district: 'holy_site', yields: { faith: 2 }, requiresTech: 'astrology', greatPeople: { prophet: 1 } },
    temple: { id: 'temple', name: '寺廟', cost: 120, district: 'holy_site', yields: { faith: 4 }, requiresCivic: 'theology', requiresBuilding: 'shrine', greatPeople: { prophet: 1 } },
    worship_building: { id: 'worship_building', name: '禮拜建築', cost: 190, district: 'holy_site', yields: { faith: 3 }, requiresCivic: 'reformed_church', requiresBuilding: 'temple' },
    amphitheater: { id: 'amphitheater', name: '圓形劇場', cost: 150, district: 'theater_square', yields: { culture: 2 }, requiresCivic: 'drama_poetry', greatPeople: { writer: 1 } },
    art_museum: { id: 'art_museum', name: '美術館', cost: 290, district: 'theater_square', yields: { culture: 2 }, requiresCivic: 'humanism', requiresBuilding: 'amphitheater', greatPeople: { artist: 1 } },
    broadcast_center: { id: 'broadcast_center', name: '廣播中心', cost: 525, district: 'theater_square', yields: { culture: 4 }, requiresTech: 'radio', requiresBuilding: 'art_museum', greatPeople: { musician: 1 } },
    market: { id: 'market', name: '市場', cost: 120, district: 'commercial_hub', yields: { gold: 3 }, requiresTech: 'currency', greatPeople: { merchant: 1 } },
    bank: { id: 'bank', name: '銀行', cost: 265, district: 'commercial_hub', yields: { gold: 5 }, requiresTech: 'banking', requiresBuilding: 'market', greatPeople: { merchant: 1 } },
    stock_exchange: { id: 'stock_exchange', name: '證券交易所', cost: 355, district: 'commercial_hub', yields: { gold: 7 }, requiresTech: 'economics', requiresBuilding: 'bank', greatPeople: { merchant: 1 } },
    lighthouse: { id: 'lighthouse', name: '燈塔', cost: 120, district: 'harbor', yields: { food: 1, gold: 1 }, housing: 1, requiresTech: 'celestial_navigation', greatPeople: { admiral: 1 } },
    shipyard: { id: 'shipyard', name: '造船廠', cost: 290, district: 'harbor', yields: { prod: 2 }, requiresTech: 'mass_production', requiresBuilding: 'lighthouse', greatPeople: { admiral: 1 } },
    seaport: { id: 'seaport', name: '海港', cost: 660, district: 'harbor', yields: { food: 2, gold: 2, prod: 2 }, requiresTech: 'electricity', requiresBuilding: 'shipyard', greatPeople: { admiral: 1 } },
    workshop: { id: 'workshop', name: '工坊', cost: 195, district: 'industrial_zone', yields: { prod: 3 }, requiresTech: 'apprenticeship', greatPeople: { engineer: 1 } },
    factory: { id: 'factory', name: '工廠', cost: 390, district: 'industrial_zone', yields: { prod: 3 }, requiresTech: 'industrialization', requiresBuilding: 'workshop', greatPeople: { engineer: 1 } },
    power_plant: { id: 'power_plant', name: '發電廠', cost: 580, district: 'industrial_zone', yields: { prod: 4 }, requiresTech: 'electricity', requiresBuilding: 'factory', greatPeople: { engineer: 1 } },
    barracks: { id: 'barracks', name: '兵營', cost: 90, district: 'encampment', yields: { prod: 1 }, housing: 1, requiresTech: 'bronze_working', greatPeople: { general: 1 } },
    stable: { id: 'stable', name: '馬廄', cost: 90, district: 'encampment', yields: { prod: 1 }, housing: 1, requiresTech: 'horseback_riding', greatPeople: { general: 1 } },
    armory: { id: 'armory', name: '軍械庫', cost: 195, district: 'encampment', yields: { prod: 2 }, requiresTech: 'military_engineering', requiresBuilding: 'barracks', greatPeople: { general: 1 } },
    military_academy: { id: 'military_academy', name: '軍事學院', cost: 390, district: 'encampment', yields: { prod: 3 }, requiresTech: 'military_science', requiresBuilding: 'armory', greatPeople: { general: 1 } },
    arena: { id: 'arena', name: '競技場', cost: 150, district: 'entertainment_complex', yields: { culture: 1 }, amenities: 1, requiresCivic: 'games_recreation' },
    zoo: { id: 'zoo', name: '動物園', cost: 445, district: 'entertainment_complex', yields: { science: 1 }, amenities: 1, requiresCivic: 'natural_history', requiresBuilding: 'arena' },
    stadium: { id: 'stadium', name: '體育場', cost: 580, district: 'entertainment_complex', amenities: 2, requiresCivic: 'professional_sports', requiresBuilding: 'zoo' },
    ferris_wheel: { id: 'ferris_wheel', name: '摩天輪', cost: 290, district: 'water_park', yields: { culture: 2, tourism: 2 }, amenities: 1, requiresCivic: 'natural_history' },
    aquarium: { id: 'aquarium', name: '水族館', cost: 445, district: 'water_park', yields: { science: 1 }, amenities: 1, requiresCivic: 'conservation', requiresBuilding: 'ferris_wheel' },
    hangar: { id: 'hangar', name: '機庫', cost: 580, district: 'aerodrome', yields: { prod: 2 }, requiresTech: 'flight' },
    airport: { id: 'airport', name: '機場航廈', cost: 580, district: 'aerodrome', yields: { gold: 3, tourism: 3 }, requiresTech: 'advanced_flight', requiresBuilding: 'hangar' },
    grove: { id: 'grove', name: '聖林', cost: 150, district: 'preserve', yields: { faith: 2, culture: 2 }, requiresCivic: 'mysticism' },
    sanctuary: { id: 'sanctuary', name: '庇護所', cost: 290, district: 'preserve', yields: { science: 2, culture: 2 }, requiresCivic: 'conservation', requiresBuilding: 'grove' }
  };

  var FALLBACK_UNITS = {
    settler: { id: 'settler', name: '開拓者', cost: 80, moves: 2, strength: 0, class: 'civilian' },
    builder: { id: 'builder', name: '建造者', cost: 50, moves: 2, strength: 0, class: 'civilian', charges: 3 },
    trader: { id: 'trader', name: '貿易商', cost: 40, moves: 4, strength: 0, class: 'civilian', requiresTech: 'foreign_trade' },
    warrior: { id: 'warrior', name: '戰士', cost: 30, moves: 2, strength: 20, class: 'melee' },
    slinger: { id: 'slinger', name: '投石手', cost: 35, moves: 2, strength: 5, rangedStrength: 15, range: 1, class: 'ranged', requiresTech: 'pottery' },
    archer: { id: 'archer', name: '弓箭手', cost: 60, moves: 2, strength: 15, rangedStrength: 25, range: 2, class: 'ranged', requiresTech: 'archery' },
    spearman: { id: 'spearman', name: '槍兵', cost: 65, moves: 2, strength: 25, class: 'anti_cavalry', requiresTech: 'bronze_working' },
    swordsman: { id: 'swordsman', name: '劍士', cost: 90, moves: 2, strength: 35, class: 'melee', requiresTech: 'iron_working' },
    horseman: { id: 'horseman', name: '騎手', cost: 80, moves: 4, strength: 35, class: 'light_cavalry', requiresTech: 'horseback_riding' },
    chariot: { id: 'chariot', name: '戰車', cost: 65, moves: 3, strength: 28, class: 'heavy_cavalry', requiresTech: 'wheel' },
    catapult: { id: 'catapult', name: '投石機', cost: 120, moves: 2, strength: 25, rangedStrength: 35, range: 2, class: 'siege', requiresTech: 'engineering' },
    galley: { id: 'galley', name: '槳帆船', cost: 65, moves: 3, strength: 30, class: 'naval_melee', requiresTech: 'sailing' },
    quadrireme: { id: 'quadrireme', name: '四列槳船', cost: 120, moves: 3, strength: 20, rangedStrength: 25, range: 1, class: 'naval_ranged', requiresTech: 'shipbuilding' },
    knight: { id: 'knight', name: '騎士', cost: 220, moves: 4, strength: 48, class: 'heavy_cavalry', requiresTech: 'stirrups' },
    crossbowman: { id: 'crossbowman', name: '弩手', cost: 180, moves: 2, strength: 30, rangedStrength: 40, range: 2, class: 'ranged', requiresTech: 'machinery' },
    musketman: { id: 'musketman', name: '火槍手', cost: 240, moves: 2, strength: 55, class: 'melee', requiresTech: 'gunpowder' },
    cannon: { id: 'cannon', name: '大砲', cost: 290, moves: 2, strength: 35, rangedStrength: 60, range: 2, class: 'siege', requiresTech: 'metal_casting' },
    frigate: { id: 'frigate', name: '巡防艦', cost: 280, moves: 4, strength: 45, rangedStrength: 55, range: 2, class: 'naval_ranged', requiresTech: 'square_rigging' },
    infantry: { id: 'infantry', name: '步兵', cost: 430, moves: 2, strength: 70, class: 'melee', requiresTech: 'replaceable_parts' },
    artillery: { id: 'artillery', name: '火炮', cost: 580, moves: 2, strength: 50, rangedStrength: 80, range: 3, class: 'siege', requiresTech: 'steel' },
    tank: { id: 'tank', name: '坦克', cost: 480, moves: 4, strength: 80, class: 'heavy_cavalry', requiresTech: 'combustion' },
    fighter: { id: 'fighter', name: '戰鬥機', cost: 520, moves: 6, strength: 80, rangedStrength: 80, range: 4, class: 'air_fighter', requiresTech: 'flight' },
    bomber: { id: 'bomber', name: '轟炸機', cost: 560, moves: 6, strength: 75, rangedStrength: 85, range: 10, class: 'air_bomber', requiresTech: 'advanced_flight' },
    missionary: { id: 'missionary', name: '傳教士', cost: 110, moves: 4, strength: 0, class: 'religious', faithCost: 110, requiresBuilding: 'shrine' },
    apostle: { id: 'apostle', name: '使徒', cost: 400, moves: 4, strength: 0, class: 'religious', faithCost: 400, requiresBuilding: 'temple' },
    guru: { id: 'guru', name: '導師', cost: 200, moves: 4, strength: 0, class: 'religious', faithCost: 200, requiresBuilding: 'temple' },
    spy: { id: 'spy', name: '間諜', cost: 0, moves: 4, strength: 0, class: 'spy', requiresCivic: 'diplomatic_service' },
    archaeologist: { id: 'archaeologist', name: '考古學家', cost: 400, moves: 4, strength: 0, class: 'civilian', requiresCivic: 'natural_history' },
    naturalist: { id: 'naturalist', name: '博物學家', cost: 600, moves: 4, strength: 0, class: 'civilian', faithCost: 600, requiresCivic: 'conservation' },
    rock_band: { id: 'rock_band', name: '搖滾樂團', cost: 800, moves: 4, strength: 0, class: 'civilian', faithCost: 800, requiresCivic: 'cold_war' },
    military_engineer: { id: 'military_engineer', name: '軍事工程師', cost: 170, moves: 2, strength: 0, class: 'civilian', charges: 2, requiresTech: 'military_engineering' }
  };

  var FALLBACK_WONDERS = {
    pyramids: { id: 'pyramids', name: '金字塔', cost: 220, yields: { culture: 2 }, requiresTech: 'masonry', placement: 'desert_flat' },
    hanging_gardens: { id: 'hanging_gardens', name: '空中花園', cost: 180, yields: {}, requiresTech: 'irrigation', placement: 'river' },
    stonehenge: { id: 'stonehenge', name: '巨石陣', cost: 180, yields: { faith: 2 }, requiresTech: 'astrology', placement: 'flat_adjacent_stone' },
    oracle: { id: 'oracle', name: '神諭所', cost: 290, yields: { culture: 1, faith: 1 }, requiresCivic: 'mysticism', placement: 'hills' },
    great_library: { id: 'great_library', name: '大圖書館', cost: 400, yields: { science: 2 }, requiresTech: 'recorded_history', placement: 'adjacent_campus' },
    colosseum: { id: 'colosseum', name: '競技場（羅馬）', cost: 400, yields: { culture: 2 }, amenities: 2, requiresCivic: 'games_recreation', placement: 'flat_adjacent_entertainment' },
    petra: { id: 'petra', name: '佩特拉', cost: 400, yields: { gold: 2 }, requiresTech: 'mathematics', placement: 'desert_flat_or_hills' },
    machu_picchu: { id: 'machu_picchu', name: '馬丘比丘', cost: 710, yields: {}, requiresTech: 'engineering', placement: 'mountain' },
    university_of_sankore: { id: 'university_of_sankore', name: '桑科雷大學', cost: 710, yields: { science: 4, faith: 2 }, requiresTech: 'education', placement: 'desert_flat_adjacent_campus' },
    forbidden_city: { id: 'forbidden_city', name: '紫禁城', cost: 920, yields: { culture: 5 }, requiresCivic: 'printing', placement: 'flat_adjacent_city_center' },
    big_ben: { id: 'big_ben', name: '大笨鐘', cost: 1450, yields: { gold: 6 }, requiresTech: 'economics', placement: 'river_adjacent_commercial' },
    ruhr_valley: { id: 'ruhr_valley', name: '魯爾區', cost: 1240, yields: { prod: 3 }, requiresTech: 'industrialization', placement: 'river_adjacent_industrial_mine' },
    eiffel_tower: { id: 'eiffel_tower', name: '艾菲爾鐵塔', cost: 1620, yields: { culture: 2 }, requiresTech: 'steel', placement: 'flat_adjacent_city_center' },
    statue_of_liberty: { id: 'statue_of_liberty', name: '自由女神像', cost: 1620, yields: { gold: 4 }, requiresCivic: 'suffrage', placement: 'coast_adjacent_harbor' },
    broadway: { id: 'broadway', name: '百老匯', cost: 1620, yields: { culture: 4, tourism: 4 }, requiresTech: 'electricity', placement: 'flat_adjacent_theater' },
    sydney_opera_house: { id: 'sydney_opera_house', name: '雪梨歌劇院', cost: 1850, yields: { culture: 8, tourism: 5 }, requiresCivic: 'cultural_heritage', placement: 'coast_adjacent_harbor_theater' },
    biosphere: { id: 'biosphere', name: '生物圈', cost: 1620, yields: { science: 4, tourism: 4 }, requiresCivic: 'globalization', placement: 'adjacent_neighborhood' },
    amundsen_scott: { id: 'amundsen_scott', name: '阿蒙森-史考特站', cost: 1620, yields: { science: 5, prod: 5 }, requiresTech: 'advanced_flight', placement: 'snow_flat' },
    great_bath: { id: 'great_bath', name: '大浴場', cost: 180, yields: { faith: 3 }, requiresTech: 'pottery', placement: 'floodplain_river' },
    temple_of_artemis: { id: 'temple_of_artemis', name: '阿提米絲神廟', cost: 180, yields: { food: 4, housing: 3 }, housing: 3, requiresTech: 'archery', placement: 'adjacent_camp' }
  };

  var FALLBACK_PROJECTS = {
    campus_research: { id: 'campus_research', name: '學院研究計畫', cost: 25, district: 'campus', grant: 'science', repeatable: true },
    holy_site_prayers: { id: 'holy_site_prayers', name: '聖地祈禱', cost: 25, district: 'holy_site', grant: 'faith', repeatable: true },
    theater_festival: { id: 'theater_festival', name: '劇院節慶', cost: 25, district: 'theater_square', grant: 'culture', repeatable: true },
    commercial_investment: { id: 'commercial_investment', name: '商業投資', cost: 25, district: 'commercial_hub', grant: 'gold', repeatable: true },
    harbor_shipping: { id: 'harbor_shipping', name: '港口航運', cost: 25, district: 'harbor', grant: 'gold', repeatable: true },
    industrial_logistics: { id: 'industrial_logistics', name: '工業後勤', cost: 25, district: 'industrial_zone', grant: 'prod', repeatable: true },
    encampment_training: { id: 'encampment_training', name: '軍營訓練', cost: 25, district: 'encampment', grant: 'general_points', repeatable: true },
    entertainment_carnival: { id: 'entertainment_carnival', name: '娛樂嘉年華', cost: 25, district: 'entertainment_complex', grant: 'amenities', repeatable: true },
    bread_and_circuses: { id: 'bread_and_circuses', name: '麵包與馬戲', cost: 25, district: 'entertainment_complex', grant: 'loyalty', repeatable: true },
    repair_city: { id: 'repair_city', name: '修復城市', cost: 40, district: 'city_center', grant: 'repair', repeatable: true },
    launch_earth_satellite: { id: 'launch_earth_satellite', name: '發射人造衛星', cost: 1500, district: 'spaceport', grant: 'space_satellite', requiresTech: 'rocketry' },
    launch_moon_landing: { id: 'launch_moon_landing', name: '登月計畫', cost: 2500, district: 'spaceport', grant: 'space_moon', requiresTech: 'satellites' },
    launch_mars_colony: { id: 'launch_mars_colony', name: '火星殖民計畫', cost: 3000, district: 'spaceport', grant: 'space_mars', requiresTech: 'nanotechnology' },
    exoplanet_expedition: { id: 'exoplanet_expedition', name: '系外行星遠征', cost: 3000, district: 'spaceport', grant: 'space_exoplanet', requiresTech: 'offworld_mission' },
    terrestrial_laser_station: { id: 'terrestrial_laser_station', name: '地面雷射站', cost: 1500, district: 'spaceport', grant: 'space_laser', repeatable: true },
    carbon_recapture: { id: 'carbon_recapture', name: '碳捕捉', cost: 200, district: 'industrial_zone', grant: 'climate', repeatable: true },
    manhattan_project: { id: 'manhattan_project', name: '曼哈頓計畫', cost: 1800, district: 'industrial_zone', grant: 'nuclear', requiresTech: 'nuclear_fission' }
  };

  var LUXURY_RESOURCES = {
    silk: '絲綢', tea: '茶葉', wine: '葡萄酒', spices: '香料', sugar: '糖',
    salt: '鹽', silver: '銀', pearls: '珍珠', jade: '玉', ivory: '象牙',
    incense: '香', gypsum: '石膏', furs: '毛皮', dyes: '染料', diamonds: '鑽石',
    cotton: '棉花', cocoa: '可可', citrus: '柑橘', coffee: '咖啡', tobacco: '菸草',
    whales: '鯨魚', truffles: '松露', turtles: '海龜', amber: '琥珀', honey: '蜂蜜',
    olives: '橄欖', marble: '大理石', mercury: '水銀', niter_luxury: '硝石（奢侈）'
  };
  var STRATEGIC_RESOURCES = {
    horses: '馬', iron: '鐵', niter: '硝石', coal: '煤', oil: '石油',
    aluminum: '鋁', uranium: '鈾'
  };
  var BONUS_RESOURCES = {
    wheat: '小麥', rice: '稻米', cattle: '牛', sheep: '羊', deer: '鹿',
    fish: '魚', crabs: '螃蟹', bananas: '香蕉', copper: '銅', stone: '石材',
    maize: '玉米', bison: '野牛', horses_bonus: '野馬'
  };

  var FALLBACK_CITY_NAMES = [
    ' WhiskyBoss', '臺北', '臺中', '臺南', '高雄', '基隆', '新竹', '嘉義', '桃園',
    '新北', '宜蘭', '花蓮', '臺東', '屏東', '南投', '彰化', '雲林', '苗栗',
    '澎湖', '金門', '馬祖', '淡水', '板橋', '中壢', '豐原', '斗六', '員林',
    '鳳山', '左營', '岡山', '旗山', '美濃', '恆春', '礁溪', '羅東', '蘇澳',
    '玉里', '關山', '成功', '大武', '潮州', '東港', '鹽水', '麻豆', '朴子',
    '虎尾', '西螺', '鹿港', '和美', '草屯', '埔里', '竹山', '集集', '大甲',
    '清水', '沙鹿', '梧棲', '后里', '東勢', '霧峰', '大里', '太平', '烏日',
    '八德', '楊梅', '蘆竹', '龜山', '龍潭', '平鎮', '大溪', '觀音', '新屋',
    '竹東', '竹北', '湖口', '新豐', '關西', '芎林', '寶山', '北埔', '峨眉',
    '頭份', '竹南', '後龍', '通霄', '苑裡', '造橋', '頭屋', '公館', '銅鑼',
    '三義', '西湖', '卓蘭', '大湖', '獅潭', '泰安', '南庄', '三灣', '造橋'
  ].map(function (s) { return s.trim(); });

  var CITY_NAMES_BY_CIV = {
    taiwan: FALLBACK_CITY_NAMES,
    kavalan: FALLBACK_CITY_NAMES,
    china: ['北京', '上海', '廣州', '深圳', '西安', '南京', '杭州', '成都', '武漢', '重慶', '天津', '蘇州', '長沙', '鄭州', '青島', '大連', '瀋陽', '哈爾濱', '昆明', '福州', '廈門', '濟南', '合肥', '太原', '石家莊', '長春', '南昌', '貴陽', '南寧', '蘭州', '海口', '銀川', '西寧', '呼和浩特', '烏魯木齊', '拉薩'],
    japan: ['京都', '東京', '大阪', '名古屋', '札幌', '福岡', '神戶', '橫濱', '川崎', '埼玉', '廣島', '仙台', '北九州', '千葉', '堺', '新潟', '濱松', '熊本', '相模原', '岡山', '靜岡', '船橋', '鹿兒島', '八王子', '川口', '姬路', '松山', '宇都宮', '東大阪', '西宮'],
    korea: ['首爾', '釜山', '仁川', '大邱', '大田', '光州', '水原', '蔚山', '昌原', '高陽', '龍仁', '城南', '富川', '清州', '安山', '全州', '天安', '南楊州', '華城', '金海'],
    rome: ['羅馬', '安提烏姆', '庫邁', '阿奎萊亞', '拉文納', '米蘭', '那不勒斯', '塔倫圖姆', '布倫迪西', '卡普亞', '維羅納', '博洛尼亞', '佛羅倫斯', '熱那亞', '威尼斯', '帕多瓦', '布雷西亞', '摩德納', '帕爾馬', '皮亞琴察'],
    greece: ['雅典', '斯巴達', '科林斯', '底比斯', '阿爾戈斯', '麥加拉', '米利都', '以弗所', '敘拉古', '塔倫圖姆', '馬西利亞', '拜占庭', '羅得島', '克諾索斯', '米提利尼', '菲利皮', '德爾斐', '奧林匹亞', '埃雷特里亞', '卡爾基斯'],
    egypt: ['拉-卡德特', '底比斯', '孟菲斯', '赫利奧波利斯', '吉薩', '阿拜多斯', '阿克蘇姆', '布巴斯提斯', '塔尼斯', '塞易斯', '布托', '埃德富', '阿斯旺', '盧克索', '卡納克', '阿瑪納', '皮-拉美西斯', '阿瓦里斯', '萊托波利斯', '阿特里比斯'],
    england: ['倫敦', '曼徹斯特', '伯明翰', '利物浦', '里茲', '謝菲爾德', '布里斯托', '紐卡索', '諾丁漢', '萊斯特', '考文垂', '布拉德福德', '卡迪夫', '貝爾法斯特', '愛丁堡', '格拉斯哥', '南安普敦', '朴茨茅斯', '約克', '牛津'],
    france: ['巴黎', '馬賽', '里昂', '土魯斯', '尼斯', '南特', '史特拉斯堡', '蒙彼利埃', '波爾多', '里爾', '雷恩', '蘭斯', '勒阿弗爾', '聖艾蒂安', '土倫', '格勒諾布爾', '第戎', '昂熱', '尼姆', '克萊蒙費朗'],
    germany: ['柏林', '漢堡', '慕尼黑', '科隆', '法蘭克福', '斯圖加特', '杜塞道夫', '萊比錫', '多特蒙德', '埃森', '不萊梅', '德勒斯登', '漢諾威', '紐倫堡', '杜伊斯堡', '波鴻', '伍珀塔爾', '比勒費爾德', '波恩', '明斯特'],
    spain: ['馬德里', '巴塞隆納', '瓦倫西亞', '塞維亞', '薩拉戈薩', '馬拉加', '穆爾西亞', '帕爾馬', '畢爾包', '阿利坎特', '哥多華', '巴利亞多利德', '維戈', '希洪', '拉科魯尼亞', '維多利亞', '格拉納達', '埃爾切', '奧維耶多', '巴達洛納'],
    russia: ['莫斯科', '聖彼得堡', '新西伯利亞', '葉卡捷琳堡', '喀山', '下諾夫哥羅德', '車里雅賓斯克', '薩馬拉', '鄂木斯克', '頓河畔羅斯托夫', '烏法', '克拉斯諾亞爾斯克', '沃羅涅日', '彼爾姆', '伏爾加格勒', '克拉斯諾達爾', '薩拉托夫', '秋明', '陶里亞蒂', '伊熱夫斯克'],
    america: ['華盛頓', '紐約', '洛杉磯', '芝加哥', '休士頓', '鳳凰城', '費城', '聖安東尼奧', '聖地牙哥', '達拉斯', '聖荷西', '奧斯汀', '傑克遜維爾', '沃斯堡', '哥倫布', '夏洛特', '舊金山', '印第安納波利斯', '西雅圖', '丹佛'],
    india: ['德里', '孟買', '班加羅爾', '海德拉巴', '阿默達巴德', '清奈', '加爾各答', '蘇拉特', '浦那', '齋浦爾', '勒克瑙', '坎普爾', '那格浦爾', '印多爾', '塔那', '博帕爾', '維沙卡帕特南', '巴特那', '瓦多達拉', '加濟阿巴德'],
    arabia: ['開羅', '巴格達', '大馬士革', '麥加', '麥地那', '耶路撒冷', '亞歷山大', '阿勒坡', '摩蘇爾', '巴斯拉', '庫法', '福斯塔特', '突尼斯', '非斯', '馬拉喀什', '科爾多瓦', '塞維亞', '格拉納達', '托萊多', '薩拉戈薩'],
    mongolia: ['哈拉和林', '烏蘭巴托', '額爾德尼特', '達爾汗', '喬巴山', '木倫', '烏里雅蘇台', '科布多', '巴彥洪戈爾', '阿爾泰', '賽音山達', '曼達勒戈壁', '蘇赫巴托', '溫都爾汗', '扎門烏德', '塔里亞特', '巴彥烏勒蓋', '烏蘭固木', '額爾登特', '達蘭扎德嘎德']
  };

  var GOVERNORS = {
    magnus: {
      id: 'magnus', name: '馬格努斯', title: '管家', focus: '成長與開拓',
      base: { growthPct: 20, settlerNoPopLoss: true },
      promotions: [
        { id: 'surplus_logistics', name: '盈餘後勤', tier: 1, effects: { foodPct: 20, tradeFood: 2 } },
        { id: 'provision', name: '供應', tier: 1, effects: { settlerProdPct: 50 } },
        { id: 'industrialist', name: '工業家', tier: 2, effects: { prodPct: 15, strategicNoConsumption: true } },
        { id: 'black_marketeer', name: '黑市商人', tier: 2, effects: { strategicAccumulationPct: 100 } },
        { id: 'vertical_integration', name: '垂直整合', tier: 3, effects: { prodPct: 25, powerProdPct: 25 } }
      ]
    },
    liang: {
      id: 'liang', name: '梁', title: '測量師', focus: '建造與漁業',
      base: { builderCharges: 1 },
      promotions: [
        { id: 'zoning_commissioner', name: '分區專員', tier: 1, effects: { districtProdPct: 20 } },
        { id: 'aquaculture', name: '水產養殖', tier: 1, effects: { fishingFood: 1, fishingProd: 1 } },
        { id: 'reinforced_materials', name: '強化材料', tier: 2, effects: { wonderProdPct: 15, damageReductionPct: 30 } },
        { id: 'water_works', name: '水利工程', tier: 2, effects: { damProdPct: 30, floodProtection: true } },
        { id: 'parks_recreation', name: '公園與遊憩', tier: 3, effects: { tourismPct: 20, appealBonus: 1 } }
      ]
    },
    victor: {
      id: 'victor', name: '維克多', title: '城主', focus: '防禦',
      base: { defenseStrength: 5, loyalty: 8 },
      promotions: [
        { id: 'garrison_commander', name: '駐軍指揮官', tier: 1, effects: { garrisonStrength: 5 } },
        { id: 'defense_logistics', name: '防禦後勤', tier: 1, effects: { unitProdPct: 30 } },
        { id: 'embrasure', name: '射擊孔', tier: 2, effects: { rangedStrikeStrength: 5 } },
        { id: 'air_defense_initiative', name: '防空倡議', tier: 2, effects: { antiAirStrength: 25 } },
        { id: 'arms_race_proponent', name: '軍備競賽支持者', tier: 3, effects: { strategicProjectProdPct: 30 } }
      ]
    },
    amani: {
      id: 'amani', name: '阿瑪尼', title: '外交官', focus: '城邦與貿易',
      base: { envoyBonus: 2 },
      promotions: [
        { id: 'messenger', name: '信使', tier: 1, effects: { tradeGold: 2, tradeFaith: 1 } },
        { id: 'affluence', name: '富裕', tier: 1, effects: { goldPct: 15 } },
        { id: 'local_informants', name: '本地線人', tier: 2, effects: { spyDefense: 2 } },
        { id: 'foreign_investor', name: '外國投資者', tier: 2, effects: { tradeGoldPct: 25, tourismPct: 10 } },
        { id: 'puppeteer', name: '傀儡師', tier: 3, effects: { suzerainLoyalty: 10 } }
      ]
    },
    moksha: {
      id: 'moksha', name: '莫克夏', title: '樞機主教', focus: '宗教',
      base: { religiousPressure: 4, loyalty: 4 },
      promotions: [
        { id: 'grand_inquisitor', name: '大宗教裁判官', tier: 1, effects: { religiousCombat: 10 } },
        { id: 'laying_on_of_hands', name: '按手禮', tier: 1, effects: { religiousHeal: 100 } },
        { id: 'citadel_of_god', name: '上帝的堡壘', tier: 2, effects: { defenseStrength: 10, loyalty: 4 } },
        { id: 'patron_saint', name: '主保聖人', tier: 2, effects: { apostleCharges: 1, faithPct: 15 } },
        { id: 'divine_architect', name: '神聖建築師', tier: 3, effects: { faithPurchaseDiscountPct: 20, districtFaithPurchase: true } }
      ]
    },
    reyna: {
      id: 'reyna', name: '蕾娜', title: '金融家', focus: '金幣與商業',
      base: { goldPct: 15 },
      promotions: [
        { id: 'harbormaster', name: '港務長', tier: 1, effects: { harborGold: 3, harborProd: 2 } },
        { id: 'forestry_management', name: '林業管理', tier: 1, effects: { woodsGold: 2, woodsAppeal: 1 } },
        { id: 'tax_collector', name: '稅務員', tier: 2, effects: { goldPerPop: 2 } },
        { id: 'renewable_subsidizer', name: '再生能源補貼者', tier: 2, effects: { powerGold: 3 } },
        { id: 'contractor', name: '承包商', tier: 3, effects: { goldPurchaseDiscountPct: 20, districtGoldPurchase: true } }
      ]
    },
    pingala: {
      id: 'pingala', name: '平加拉', title: '教育家', focus: '科學與文化',
      base: { sciencePct: 15, culturePct: 15 },
      promotions: [
        { id: 'librarian', name: '圖書館員', tier: 1, effects: { sciencePct: 15 } },
        { id: 'connoisseur', name: '鑑賞家', tier: 1, effects: { culturePct: 15 } },
        { id: 'researcher', name: '研究員', tier: 2, effects: { sciencePct: 20, greatScientistPoints: 1 } },
        { id: 'grants', name: '補助金', tier: 2, effects: { greatPeoplePct: 100 } },
        { id: 'space_initiative', name: '太空倡議', tier: 3, effects: { spaceProjectProdPct: 30 } }
      ]
    },
    ibrahim: {
      id: 'ibrahim', name: '易卜拉欣', title: '大維齊爾', focus: '忠誠與軍事',
      base: { loyalty: 8 },
      promotions: [
        { id: 'grand_vizier', name: '大維齊爾', tier: 1, effects: { loyaltyRadius: 2 } },
        { id: 'serasker', name: '塞拉斯克', tier: 1, effects: { unitStrength: 5 } },
        { id: 'pasha', name: '帕夏', tier: 2, effects: { unitProdPct: 20 } },
        { id: 'ibrahim_loyalty', name: '忠誠堡壘', tier: 2, effects: { loyalty: 6 } },
        { id: 'ibrahim_diplomacy', name: '外交手腕', tier: 3, effects: { tradeGold: 3, grievanceReduction: 20 } }
      ]
    }
  };

  /* ============================== 地圖與實體查詢 ============================== */

  function mapOf(game) { return (game && game.map) || { w: 0, h: 0, tiles: [] }; }
  function tileIndex(game, q, r) {
    var m = mapOf(game);
    if (!isNum(q) || !isNum(r) || q < 0 || r < 0 || q >= m.w || r >= m.h) return -1;
    return r * m.w + q;
  }
  function tileAt(game, q, r) {
    var idx = tileIndex(game, q, r);
    if (idx < 0) return null;
    var t = mapOf(game).tiles[idx];
    return t || null;
  }
  function tileByIndex(game, idx) {
    var m = mapOf(game);
    if (!isNum(idx) || idx < 0 || idx >= arr(m.tiles).length) return null;
    return m.tiles[idx] || null;
  }
  function axialDistance(q1, r1, q2, r2) {
    var dq = q1 - q2, dr = r1 - r2;
    return (Math.abs(dq) + Math.abs(dr) + Math.abs(dq + dr)) / 2;
  }
  function hexDistance(a, b, c, d) {
    if (isNum(a) && isNum(b) && isNum(c) && isNum(d)) {
      if (typeof civ.hexDistance === 'function' && civ.hexDistance !== hexDistance) {
        try {
          var v = civ.hexDistance(a, b, c, d);
          if (isNum(v) && v >= 0) return v;
        } catch (e) { /* 後備公式 */ }
      }
      return axialDistance(a, b, c, d);
    }
    if (a && b && isNum(a.q) && isNum(b.q)) {
      return hexDistance(a.q, a.r, b.q, b.r);
    }
    return Infinity;
  }
  function neighborCoords(q, r) {
    return DIRS.map(function (d) { return { q: q + d[0], r: r + d[1] }; });
  }
  function neighborsOf(game, q, r) {
    if (q && typeof q === 'object') { r = q.r; q = q.q; }
    if (typeof civ.neighborsOf === 'function' && civ.neighborsOf !== neighborsOf) {
      var variants = [[game, q, r], [q, r], [game, tileAt(game, q, r)]];
      for (var i = 0; i < variants.length; i++) {
        try {
          var raw = civ.neighborsOf.apply(null, variants[i]);
          var norm = normalizeTileList(game, raw);
          if (norm.length) return norm;
        } catch (e) { /* 試下一個簽名 */ }
      }
    }
    return neighborCoords(q, r).map(function (c) {
      return tileAt(game, c.q, c.r);
    }).filter(Boolean);
  }
  function normalizeTileList(game, raw) {
    if (!Array.isArray(raw)) return [];
    var out = [];
    raw.forEach(function (v) {
      if (isNum(v)) {
        var t = tileByIndex(game, v);
        if (t) out.push(t);
      } else if (v && isNum(v.q) && isNum(v.r)) {
        var tt = tileAt(game, v.q, v.r);
        out.push(tt || v);
      }
    });
    return out;
  }
  function tilesInRadius(game, q, r, radius) {
    var out = [];
    for (var dq = -radius; dq <= radius; dq++) {
      for (var dr = Math.max(-radius, -dq - radius);
           dr <= Math.min(radius, -dq + radius); dr++) {
        var t = tileAt(game, q + dq, r + dr);
        if (t) out.push(t);
      }
    }
    return out;
  }
  function ringTiles(game, q, r, radius) {
    return tilesInRadius(game, q, r, radius).filter(function (t) {
      return axialDistance(q, r, t.q, t.r) === radius;
    });
  }
  function isWaterTile(tile) {
    if (!tile) return false;
    return !!WATER_TERRAINS[lower(tile.terrain)] || tile.water === true;
  }
  function isMountainTile(tile) {
    if (!tile) return false;
    return lower(tile.terrain) === 'mountain' || lower(tile.terrain) === 'mountains' ||
      lower(tile.feature) === 'mountain' || tile.mountain === true;
  }
  function isLandTile(tile) { return !!tile && !isWaterTile(tile) && !isMountainTile(tile); }
  function isCoastTile(game, tile) {
    if (!tile) return false;
    if (lower(tile.terrain) === 'coast') return true;
    if (isWaterTile(tile)) return false;
    return neighborsOf(game, tile.q, tile.r).some(isWaterTile);
  }
  function hasFreshWater(game, tile) {
    if (!tile) return false;
    if (tile.river) return true;
    var ns = neighborsOf(game, tile.q, tile.r);
    for (var i = 0; i < ns.length; i++) {
      if (ns[i].river) return true;
      if (lower(ns[i].terrain) === 'lake') return true;
      if (lower(ns[i].feature) === 'oasis') return true;
    }
    return false;
  }
  function playerById(game, pid) {
    if (!game) return null;
    var players = game.players;
    if (Array.isArray(players)) {
      for (var i = 0; i < players.length; i++) {
        if (players[i] && players[i].id === pid) return players[i];
      }
      return null;
    }
    if (players && typeof players === 'object') return players[pid] || null;
    return null;
  }
  function allPlayers(game) {
    if (!game) return [];
    if (Array.isArray(game.players)) return game.players.filter(Boolean);
    if (game.players && typeof game.players === 'object') {
      return Object.keys(game.players).map(function (k) { return game.players[k]; }).filter(Boolean);
    }
    return [];
  }
  function cityById(game, id) {
    var cities = arr(game && game.cities);
    for (var i = 0; i < cities.length; i++) {
      if (cities[i] && cities[i].id === id) return cities[i];
    }
    return null;
  }
  function cityAt(game, q, r) {
    var cities = arr(game && game.cities);
    for (var i = 0; i < cities.length; i++) {
      if (cities[i] && cities[i].q === q && cities[i].r === r) return cities[i];
    }
    return null;
  }
  function citiesOfPlayer(game, pid) {
    return arr(game && game.cities).filter(function (c) { return c && c.owner === pid; });
  }
  function unitsAt(game, q, r) {
    return arr(game && game.units).filter(function (u) {
      return u && u.q === q && u.r === r && num(u.hp, 100) > 0;
    });
  }
  function nextId(game, kind) {
    if (!game.nextIds || typeof game.nextIds !== 'object') game.nextIds = {};
    if (!isNum(game.nextIds[kind])) {
      var pool = kind === 'city' ? arr(game.cities)
        : kind === 'unit' ? arr(game.units)
        : kind === 'tradeRoute' ? arr(game.tradeRoutes) : [];
      var max = 0;
      pool.forEach(function (e) { if (e && isNum(e.id) && e.id > max) max = e.id; });
      game.nextIds[kind] = max + 1;
    }
    return game.nextIds[kind]++;
  }
  function ensureGameShape(game) {
    if (!game || typeof game !== 'object') return false;
    if (!Array.isArray(game.cities)) game.cities = arr(game.cities);
    if (!Array.isArray(game.units)) game.units = arr(game.units);
    if (!Array.isArray(game.log)) game.log = arr(game.log);
    if (!game.settings || typeof game.settings !== 'object') game.settings = {};
    if (game.wondersBuilt === undefined) game.wondersBuilt = [];
    if (!isNum(game.turn)) game.turn = 1;
    return true;
  }
  function ensureCityShape(city) {
    if (!city || typeof city !== 'object') return city;
    if (!isNum(city.pop) || city.pop < 1) city.pop = 1;
    if (!isNum(city.food)) city.food = 0;
    if (!Array.isArray(city.productionQueue)) city.productionQueue = [];
    if (!Array.isArray(city.buildings)) city.buildings = [];
    if (!city.districts || typeof city.districts !== 'object') city.districts = {};
    if (!Array.isArray(city.workedTiles)) city.workedTiles = [];
    if (!Array.isArray(city.territory)) city.territory = [];
    if (!isNum(city.maxHp)) city.maxHp = 200;
    if (!isNum(city.hp)) city.hp = city.maxHp;
    if (!isNum(city.walls)) city.walls = wallTierOf(city);
    if (!isNum(city.loyalty)) city.loyalty = 100;
    if (!city.religionPressure || typeof city.religionPressure !== 'object') {
      city.religionPressure = {};
    }
    if (!Array.isArray(city.tradeRoutes)) city.tradeRoutes = [];
    if (!city.projects || typeof city.projects !== 'object') city.projects = {};
    if (!isNum(city.borderCulture)) city.borderCulture = 0;
    if (!city.focus) city.focus = 'balanced';
    if (!city.greatPeoplePoints || typeof city.greatPeoplePoints !== 'object') {
      city.greatPeoplePoints = {};
    }
    return city;
  }
  function wallTierOf(city) {
    var b = arr(city && city.buildings);
    if (includes(b, 'renaissance_walls')) return 3;
    if (includes(b, 'medieval_walls')) return 2;
    if (includes(b, 'ancient_walls')) return 1;
    return isNum(city && city.walls) ? city.walls : 0;
  }
  function hasBuilding(city, id) { return includes(arr(city && city.buildings), id); }
  function hasDistrict(city, type) {
    if (!city) return false;
    if (type === 'city_center') return true;
    return !!(city.districts && city.districts[type]);
  }
  function districtTile(game, city, type) {
    if (!city) return null;
    if (type === 'city_center') return tileAt(game, city.q, city.r);
    var d = city.districts && city.districts[type];
    if (!d) return null;
    return tileAt(game, d.q, d.r);
  }
  function resourceKind(resource) {
    if (!resource) return null;
    if (typeof resource === 'object') {
      return lower(resource.kind || resource.type || resource.category) ||
        resourceKind(resource.id);
    }
    var id = lower(resource);
    if (LUXURY_RESOURCES[id]) return 'luxury';
    if (STRATEGIC_RESOURCES[id]) return 'strategic';
    if (BONUS_RESOURCES[id]) return 'bonus';
    var def = dataById('RESOURCES', id, null);
    if (def) return lower(def.kind || def.type || def.category) || null;
    return null;
  }
  function resourceId(resource) {
    if (!resource) return null;
    if (typeof resource === 'object') return resource.id || resource.type || null;
    return resource;
  }
  function resourceName(resource) {
    var id = resourceId(resource);
    if (!id) return '';
    var def = dataById('RESOURCES', id, null);
    if (def) return defName(def, id);
    return LUXURY_RESOURCES[id] || STRATEGIC_RESOURCES[id] || BONUS_RESOURCES[id] || id;
  }

  /* ============================== 城市名稱 ============================== */

  function cityNamePool(game, player) {
    var pools = [];
    if (player) {
      var civId = lower(player.civId || player.civ || player.civilization ||
        player.civilizationId || player.faction);
      var civDef = dataById('CIVS', civId, null) ||
        dataById('CIVILIZATIONS', civId, null);
      if (civDef && Array.isArray(civDef.cityNames)) pools.push(civDef.cityNames);
      if (civDef && Array.isArray(civDef.cities)) pools.push(civDef.cities);
      if (Array.isArray(player.cityNames)) pools.push(player.cityNames);
      if (CITY_NAMES_BY_CIV[civId]) pools.push(CITY_NAMES_BY_CIV[civId]);
      var shared = civ.CITY_NAMES;
      if (shared && typeof shared === 'object' && Array.isArray(shared[civId])) {
        pools.push(shared[civId]);
      }
    }
    if (Array.isArray(civ.CITY_NAMES)) pools.push(civ.CITY_NAMES);
    pools.push(FALLBACK_CITY_NAMES);
    var merged = [];
    pools.forEach(function (p) { merged = merged.concat(p); });
    return unique(merged.map(function (s) { return str(s).trim(); }).filter(Boolean));
  }
  function chooseCityName(game, player, requested) {
    var used = {};
    arr(game && game.cities).forEach(function (c) {
      if (c && c.name) used[c.name] = 1;
    });
    if (requested && !used[requested]) return requested;
    var pool = cityNamePool(game, player);
    for (var i = 0; i < pool.length; i++) {
      if (!used[pool[i]]) return pool[i];
    }
    var base = requested || pool[0] || '新城';
    var suffixes = ['新城', '港', '堡', '鎮', '二世', '北', '南', '東', '西'];
    for (var j = 0; j < suffixes.length; j++) {
      var candidate = base + suffixes[j];
      if (!used[candidate]) return candidate;
    }
    var n = 2;
    while (used[base + ' ' + n]) n++;
    return base + ' ' + n;
  }

  /* ============================== 建立城市 ============================== */

  function canFoundCity(game, pid, q, r) {
    if (!ensureGameShape(game)) return fail('遊戲狀態不存在');
    var tile = tileAt(game, q, r);
    if (!tile) return fail('目標格超出地圖範圍');
    if (isWaterTile(tile)) return fail('不能在水域建立城市');
    if (isMountainTile(tile)) return fail('不能在山脈上建立城市');
    if (IMPASSABLE_TERRAINS[lower(tile.terrain)]) return fail('地形不可通行，無法建城');
    if (tile.district || tile.wonder) return fail('該格已有區域或奇觀');
    if (cityAt(game, q, r)) return fail('該格已有城市');
    if (tile.cityId !== null && tile.cityId !== undefined &&
        cityById(game, tile.cityId) && tile.q === q && tile.r === r) {
      return fail('該格已有城市');
    }
    var minDist = isNum(game.settings.minCityDistance)
      ? game.settings.minCityDistance : 4;
    var cities = arr(game.cities);
    for (var i = 0; i < cities.length; i++) {
      var c = cities[i];
      if (!c) continue;
      var d = axialDistance(q, r, c.q, c.r);
      if (d < minDist) {
        return fail('距離「' + (c.name || '既有城市') + '」太近（需至少 ' +
          minDist + ' 格，目前 ' + d + ' 格）', { nearestCity: c, distance: d });
      }
    }
    var player = playerById(game, pid);
    if (pid !== null && pid !== undefined && pid >= 0 && !player &&
        allPlayers(game).length) {
      return fail('找不到玩家 ' + pid);
    }
    return { ok: true, tile: tile };
  }

  function claimTile(game, city, tile) {
    if (!tile || !city) return false;
    var idx = tileIndex(game, tile.q, tile.r);
    if (idx < 0) return false;
    tile.owner = city.owner;
    tile.cityId = city.id;
    if (!includes(city.territory, idx)) city.territory.push(idx);
    return true;
  }
  function releaseTile(game, tile) {
    if (!tile) return;
    tile.owner = null;
    tile.cityId = null;
  }

  function foundCity(game, pid, q, r, name, opts) {
    opts = obj(opts);
    var check = canFoundCity(game, pid, q, r);
    if (!check.ok && !opts.force) return check;
    var tile = tileAt(game, q, r);
    if (!tile) return fail('目標格超出地圖範圍');
    var player = playerById(game, pid);
    var existing = citiesOfPlayer(game, pid);
    var isCapital = opts.capital === true ||
      (opts.capital !== false && existing.length === 0 &&
       !(player && player.capitalCityId && cityById(game, player.capitalCityId)));
    var city = {
      ok: true,
      id: nextId(game, 'city'),
      owner: pid,
      originalOwner: pid,
      foundedBy: pid,
      name: chooseCityName(game, player, str(name, str(opts.name))),
      q: q, r: r,
      pop: isNum(opts.pop) ? Math.max(1, floor(opts.pop)) : 1,
      food: 0,
      productionQueue: [],
      buildings: [],
      districts: {
        city_center: { q: q, r: r, buildings: [], pillaged: false }
      },
      workedTiles: [],
      territory: [],
      hp: 200, maxHp: 200,
      walls: 0, wallHp: 0, maxWallHp: 0,
      isCapital: isCapital,
      foundedTurn: num(game.turn, 1),
      loyalty: 100,
      religionPressure: {},
      majorityReligion: (player && player.religion) || null,
      tradeRoutes: [],
      projects: {},
      focus: 'balanced',
      borderCulture: 0,
      borderExpansions: 0,
      amenities: 0, housing: 0,
      governor: null,
      occupied: false,
      isFreeCity: false,
      warWeariness: 0,
      greatPeoplePoints: {},
      lastRangedStrikeTurn: -1,
      turnsSinceFounded: 0
    };
    if (isCapital) {
      city.buildings.push('palace');
      city.districts.city_center.buildings.push('palace');
      if (player) player.capitalCityId = city.id;
    }
    arr(opts.buildings).forEach(function (b) {
      if (!includes(city.buildings, b)) city.buildings.push(b);
    });
    game.cities.push(city);
    /* 中心格：清除改良/區域標記，保留資源與河流。 */
    tile.improvement = null;
    tile.district = 'city_center';
    tile.road = true;
    claimTile(game, city, tile);
    neighborsOf(game, q, r).forEach(function (n) {
      if (n.owner === null || n.owner === undefined || n.owner === pid) {
        if (n.cityId === null || n.cityId === undefined ||
            !cityById(game, n.cityId) || n.owner === pid) {
          var prevCity = (n.cityId !== null && n.cityId !== undefined)
            ? cityById(game, n.cityId) : null;
          if (prevCity && prevCity.id !== city.id && prevCity.owner === pid &&
              axialDistance(n.q, n.r, prevCity.q, prevCity.r) <= 1) {
            return; /* 不搶同玩家鄰城的內圈 */
          }
          if (prevCity && prevCity.id !== city.id) {
            prevCity.territory = arr(prevCity.territory).filter(function (idx) {
              return idx !== tileIndex(game, n.q, n.r);
            });
          }
          claimTile(game, city, n);
        }
      }
    });
    autoAssignTiles(game, city);
    var info = cityGrowthInfo(game, city);
    city.housing = info.housing;
    city.amenities = info.amenities;
    logEvent(game, 'found_city',
      (isCapital ? '首都' : '城市') + '「' + city.name + '」建立於 (' + q + ',' + r + ')',
      city, pid);
    if (typeof civ.onCityFounded === 'function') {
      try { civ.onCityFounded(game, city); } catch (e) { /* 掛鉤錯誤不阻斷建城 */ }
    }
    return city;
  }

  /* ============================== 地塊產出（後備） ============================== */

  var TERRAIN_YIELDS = {
    grassland: { food: 2 }, plains: { food: 1, prod: 1 }, desert: {},
    tundra: { food: 1 }, snow: {}, coast: { food: 1, gold: 1 },
    ocean: { food: 1 }, lake: { food: 1, prod: 1 }, mountain: {},
    floodplains: { food: 3 }, grassland_floodplains: { food: 3 },
    plains_floodplains: { food: 3 }, marsh: { food: 1 }
  };
  var FEATURE_YIELDS = {
    woods: { prod: 1 }, forest: { prod: 1 }, rainforest: { food: 1 },
    jungle: { food: 1 }, marsh: { food: 1 }, oasis: { food: 3, gold: 1 },
    reef: { food: 1, prod: 1 }, geothermal_fissure: { science: 2 },
    volcanic_soil: { food: 1, prod: 1 }, floodplain: { food: 1 },
    ice: {}, hills: { prod: 1 }
  };
  var RESOURCE_YIELDS = {
    wheat: { food: 1 }, rice: { food: 1 }, cattle: { food: 1 },
    sheep: { food: 1 }, deer: { prod: 1 }, fish: { food: 1 },
    crabs: { gold: 2 }, bananas: { food: 1 }, copper: { gold: 2 },
    stone: { prod: 1 }, maize: { gold: 2 }, bison: { food: 1 },
    horses: { food: 1, prod: 1 }, iron: { prod: 1 }, niter: { food: 1, prod: 1 },
    coal: { prod: 2 }, oil: { prod: 3 }, aluminum: { science: 2 },
    uranium: { prod: 2, science: 1 }, silk: { culture: 1 }, tea: { science: 1 },
    wine: { food: 1, gold: 1 }, spices: { food: 2 }, sugar: { food: 2 },
    salt: { food: 1, gold: 1 }, silver: { gold: 3 }, pearls: { faith: 1 },
    jade: { culture: 1 }, ivory: { prod: 1, gold: 1 }, incense: { faith: 1 },
    gypsum: { prod: 1, gold: 1 }, furs: { food: 1, gold: 1 },
    dyes: { faith: 1 }, diamonds: { gold: 3 }, cotton: { gold: 3 },
    cocoa: { gold: 3 }, citrus: { food: 2 }, coffee: { culture: 1 },
    tobacco: { faith: 1 }, whales: { food: 1, prod: 1 },
    truffles: { gold: 3 }, turtles: { science: 1 }, amber: { culture: 1 },
    honey: { food: 2 }, olives: { prod: 1, gold: 1 }, marble: { culture: 1 },
    mercury: { science: 1 }
  };
  var IMPROVEMENT_YIELDS = {
    farm: { food: 1 }, mine: { prod: 1 }, quarry: { prod: 1 },
    plantation: { gold: 1 }, camp: { gold: 1 }, pasture: { prod: 1 },
    fishing_boats: { food: 1 }, lumber_mill: { prod: 1 },
    oil_well: { prod: 2 }, offshore_oil_rig: { prod: 2 },
    seaside_resort: { gold: 2, tourism: 4 }, ski_resort: { tourism: 4 },
    national_park: { tourism: 2 }, fort: {}, airstrip: {},
    missile_silo: {}, solar_farm: { prod: 2 }, wind_farm: { prod: 2 },
    geothermal_plant: { prod: 2 }, hydroelectric_dam: { prod: 2 },
    railroad: {}, road: {}, stepwell: { food: 1, housing: 1 },
    mission: { faith: 2 }, chateau: { culture: 1 }, outback_station: { food: 1, prod: 1 }
  };

  function fallbackTileYields(game, tile, city) {
    var out = emptyYields();
    if (!tile) return out;
    var terrain = lower(tile.terrain);
    addYields(out, TERRAIN_YIELDS[terrain]);
    if (tile.hills && !isMountainTile(tile)) out.prod += 1;
    var feature = lower(tile.feature);
    if (feature && FEATURE_YIELDS[feature]) addYields(out, FEATURE_YIELDS[feature]);
    var rid = resourceId(tile.resource);
    if (rid && RESOURCE_YIELDS[rid]) addYields(out, RESOURCE_YIELDS[rid]);
    var imp = lower(tile.improvement);
    if (imp && IMPROVEMENT_YIELDS[imp] && !tile.pillaged) {
      addYields(out, IMPROVEMENT_YIELDS[imp]);
    }
    if (tile.river && imp === 'farm') out.food += 0; /* 河流農場加成由科技決定，見下 */
    var player = city ? playerById(game, city.owner) : null;
    if (player && imp && !tile.pillaged) {
      if (imp === 'farm' && playerHasTech(player, 'feudalism')) out.food += 1;
      if (imp === 'farm' && playerHasTech(player, 'replaceable_parts')) out.food += 1;
      if (imp === 'mine' && playerHasTech(player, 'apprenticeship')) out.prod += 1;
      if (imp === 'mine' && playerHasTech(player, 'industrialization')) out.prod += 1;
      if (imp === 'quarry' && playerHasTech(player, 'banking')) out.prod += 1;
      if (imp === 'plantation' && playerHasTech(player, 'scientific_theory')) out.food += 1;
      if (imp === 'camp' && playerHasTech(player, 'mercantilism')) out.prod += 1;
      if (imp === 'pasture' && playerHasTech(player, 'stirrups')) out.prod += 1;
      if (imp === 'fishing_boats' && playerHasTech(player, 'cartography')) out.gold += 1;
      if (imp === 'lumber_mill' && playerHasTech(player, 'steel')) out.prod += 1;
    }
    if (tile.appeal >= 4 && (imp === 'seaside_resort' || imp === 'ski_resort')) {
      out.tourism += tile.appeal;
    }
    if (tile.district || tile.wonder) return emptyYields();
    return out;
  }
  function tileYields(game, tile, city) {
    if (!tile) return emptyYields();
    if (typeof civ.tileYields === 'function' && civ.tileYields !== tileYields) {
      var attempts = [[game, tile, city], [tile, city], [tile]];
      for (var i = 0; i < attempts.length; i++) {
        try {
          var v = civ.tileYields.apply(null, attempts[i]);
          if (v && typeof v === 'object') {
            var out = emptyYields();
            addYields(out, v);
            return out;
          }
        } catch (e) { /* 試下一個簽名 */ }
      }
    }
    return fallbackTileYields(game, tile, city);
  }
  function isWorkableTile(game, city, tile) {
    if (!tile || !city) return false;
    if (tile.q === city.q && tile.r === city.r) return false;
    if (tile.district || tile.wonder) return false;
    if (isMountainTile(tile)) return false;
    if (axialDistance(city.q, city.r, tile.q, tile.r) > 3) return false;
    var idx = tileIndex(game, tile.q, tile.r);
    return includes(city.territory, idx) || tile.cityId === city.id;
  }
  function appealOf(game, tile) {
    if (!tile) return 0;
    if (isNum(tile.appeal)) return tile.appeal;
    var appeal = 0;
    var feature = lower(tile.feature);
    if (feature === 'woods' || feature === 'forest') appeal += 1;
    if (feature === 'rainforest' || feature === 'jungle') appeal -= 1;
    if (feature === 'marsh') appeal -= 1;
    if (feature === 'oasis') appeal += 1;
    if (feature === 'reef') appeal += 1;
    neighborsOf(game, tile.q, tile.r).forEach(function (n) {
      if (isMountainTile(n)) appeal += 1;
      if (lower(n.feature) === 'woods' || lower(n.feature) === 'forest') appeal += 1;
      if (n.wonder) appeal += 2;
      if (n.district && n.district !== 'preserve') appeal -= 1;
      if (lower(n.improvement) === 'mine' || lower(n.improvement) === 'quarry') appeal -= 1;
      if (lower(n.terrain) === 'coast') appeal += 1;
    });
    return clamp(appeal, -4, 6);
  }

  /* ============================== 修正值（政策/政府/總督/宗教） ============================== */

  function emptyModifiers() {
    return {
      yieldFlat: emptyYields(), yieldPct: emptyYields(),
      growthPct: 0, housing: 0, amenities: 0, loyalty: 0,
      unitProdPct: 0, buildingProdPct: 0, districtProdPct: 0,
      wonderProdPct: 0, settlerProdPct: 0, builderProdPct: 0,
      spaceProjectProdPct: 0, projectProdPct: 0,
      goldPurchaseDiscountPct: 0, faithPurchaseDiscountPct: 0,
      adjacencyPct: {}, adjacencyFlat: {},
      defenseStrength: 0, rangedStrikeStrength: 0,
      tradeGold: 0, tradeFood: 0, tradeProd: 0, tradeFaith: 0,
      greatPeoplePct: 0, borderGrowthPct: 0, tilePurchaseDiscountPct: 0,
      maintenanceDiscountPct: 0, religiousPressure: 0,
      sources: []
    };
  }
  function applyEffect(mod, effect, sourceName) {
    if (!effect || typeof effect !== 'object') return;
    var type = lower(effect.type || effect.kind || effect.id);
    var value = num(effect.value, num(effect.amount, num(effect.bonus, 0)));
    var target = lower(effect.target || effect.yield || effect.resource);
    if (effect.yields) addYields(mod.yieldFlat, effect.yields);
    if (effect.yieldPct) addYields(mod.yieldPct, effect.yieldPct);
    YIELD_KEYS.forEach(function (k) {
      if (isNum(effect[k])) mod.yieldFlat[k] += effect[k];
      if (isNum(effect[k + 'Pct'])) mod.yieldPct[k] += effect[k + 'Pct'];
    });
    if (type === 'yield_flat' && YIELD_KEYS.indexOf(target) >= 0) {
      mod.yieldFlat[target] += value;
    } else if ((type === 'yield_pct' || type === 'yield_percent') &&
               YIELD_KEYS.indexOf(target) >= 0) {
      mod.yieldPct[target] += value;
    } else if (type === 'growth' || type === 'growth_pct') {
      mod.growthPct += value;
    } else if (type === 'housing') {
      mod.housing += value;
    } else if (type === 'amenities' || type === 'amenity') {
      mod.amenities += value;
    } else if (type === 'loyalty') {
      mod.loyalty += value;
    } else if (type === 'unit_production' || type === 'unit_prod_pct') {
      mod.unitProdPct += value;
    } else if (type === 'building_production') {
      mod.buildingProdPct += value;
    } else if (type === 'district_production') {
      mod.districtProdPct += value;
    } else if (type === 'wonder_production') {
      mod.wonderProdPct += value;
    } else if (type === 'settler_production') {
      mod.settlerProdPct += value;
    } else if (type === 'builder_production') {
      mod.builderProdPct += value;
    } else if (type === 'space_project_production') {
      mod.spaceProjectProdPct += value;
    } else if (type === 'gold_purchase_discount') {
      mod.goldPurchaseDiscountPct += value;
    } else if (type === 'faith_purchase_discount') {
      mod.faithPurchaseDiscountPct += value;
    } else if (type === 'adjacency_pct' && target) {
      mod.adjacencyPct[target] = num(mod.adjacencyPct[target]) + value;
    } else if (type === 'adjacency_flat' && target) {
      mod.adjacencyFlat[target] = num(mod.adjacencyFlat[target]) + value;
    } else if (type === 'defense' || type === 'defense_strength') {
      mod.defenseStrength += value;
    } else if (type === 'trade_gold') {
      mod.tradeGold += value;
    } else if (type === 'great_people_pct') {
      mod.greatPeoplePct += value;
    } else if (type === 'border_growth_pct') {
      mod.borderGrowthPct += value;
    } else if (type === 'tile_purchase_discount') {
      mod.tilePurchaseDiscountPct += value;
    } else if (type === 'maintenance_discount') {
      mod.maintenanceDiscountPct += value;
    }
    if (isNum(effect.growthPct)) mod.growthPct += effect.growthPct;
    if (isNum(effect.housing) && type !== 'housing') mod.housing += effect.housing;
    if (isNum(effect.amenities) && type !== 'amenities') mod.amenities += effect.amenities;
    if (isNum(effect.loyalty) && type !== 'loyalty') mod.loyalty += effect.loyalty;
    if (isNum(effect.unitProdPct)) mod.unitProdPct += effect.unitProdPct;
    if (isNum(effect.wonderProdPct)) mod.wonderProdPct += effect.wonderProdPct;
    if (isNum(effect.districtProdPct)) mod.districtProdPct += effect.districtProdPct;
    if (isNum(effect.defenseStrength)) mod.defenseStrength += effect.defenseStrength;
    if (sourceName) mod.sources.push(sourceName);
  }
  function applyDefEffects(mod, def, sourceName) {
    if (!def) return;
    if (Array.isArray(def.effects)) {
      def.effects.forEach(function (e) { applyEffect(mod, e, sourceName); });
    } else if (def.effects && typeof def.effects === 'object') {
      applyEffect(mod, def.effects, sourceName);
    }
    if (def.modifiers && typeof def.modifiers === 'object') {
      applyEffect(mod, def.modifiers, sourceName);
    }
    if (def.bonuses && typeof def.bonuses === 'object') {
      applyEffect(mod, def.bonuses, sourceName);
    }
  }

  var FALLBACK_POLICIES = {
    god_king: { id: 'god_king', name: '神王', yields: { gold: 1, faith: 1 } },
    urban_planning: { id: 'urban_planning', name: '都市規劃', yields: { prod: 1 } },
    discipline: { id: 'discipline', name: '紀律', effects: [{ type: 'unit_production', value: 0 }] },
    survey: { id: 'survey', name: '勘測', effects: [] },
    agoge: { id: 'agoge', name: '阿高格', effects: [{ type: 'unit_production', value: 50 }] },
    maritime_industries: { id: 'maritime_industries', name: '海事產業', effects: [{ type: 'unit_production', value: 100 }] },
    colonization: { id: 'colonization', name: '殖民', effects: [{ type: 'settler_production', value: 50 }] },
    ilkum: { id: 'ilkum', name: '伊爾庫姆', effects: [{ type: 'builder_production', value: 30 }] },
    corvee: { id: 'corvee', name: '徭役', effects: [{ type: 'wonder_production', value: 15 }] },
    scripture: { id: 'scripture', name: '經文', effects: [{ type: 'yield_pct', target: 'faith', value: 0 }] },
    inspiration: { id: 'inspiration', name: '靈感', effects: [] },
    revelation: { id: 'revelation', name: '啟示', effects: [] },
    caravansaries: { id: 'caravansaries', name: '商隊驛站', effects: [{ type: 'trade_gold', value: 2 }] },
    land_surveyors: { id: 'land_surveyors', name: '土地測量師', effects: [{ type: 'tile_purchase_discount', value: 20 }] },
    retainers: { id: 'retainers', name: '家臣', effects: [{ type: 'amenities', value: 1 }, { type: 'loyalty', value: 1 }] },
    conscription: { id: 'conscription', name: '徵兵', effects: [{ type: 'maintenance_discount', value: 100 }] },
    limes: { id: 'limes', name: '邊牆', effects: [{ type: 'building_production', value: 100 }] },
    natural_philosophy: { id: 'natural_philosophy', name: '自然哲學', effects: [{ type: 'adjacency_pct', target: 'campus', value: 100 }] },
    gothic_architecture: { id: 'gothic_architecture', name: '哥德建築', effects: [{ type: 'wonder_production', value: 15 }] },
    craftsmen: { id: 'craftsmen', name: '工匠', effects: [{ type: 'adjacency_pct', target: 'industrial_zone', value: 100 }] },
    town_charters: { id: 'town_charters', name: '城鎮特許', effects: [{ type: 'adjacency_pct', target: 'commercial_hub', value: 100 }, { type: 'adjacency_pct', target: 'harbor', value: 100 }] },
    simutaneous_arms: { id: 'simutaneous_arms', name: '同步武裝', effects: [] },
    rationalism: { id: 'rationalism', name: '理性主義', effects: [{ type: 'yield_pct', target: 'science', value: 50 }] },
    free_market: { id: 'free_market', name: '自由市場', effects: [{ type: 'yield_pct', target: 'gold', value: 50 }] },
    grand_opera: { id: 'grand_opera', name: '大歌劇', effects: [{ type: 'yield_pct', target: 'culture', value: 50 }] },
    five_year_plan: { id: 'five_year_plan', name: '五年計畫', effects: [{ type: 'yield_pct', target: 'prod', value: 50 }] },
    new_deal: { id: 'new_deal', name: '新政', effects: [{ type: 'housing', value: 4 }, { type: 'amenities', value: 2 }] },
    liberalism: { id: 'liberalism', name: '自由主義', effects: [{ type: 'amenities', value: 1 }] },
    public_transport: { id: 'public_transport', name: '大眾運輸', effects: [{ type: 'housing', value: 1 }] },
    medina_quarter: { id: 'medina_quarter', name: '麥地那區', effects: [{ type: 'housing', value: 2 }] },
    insulae: { id: 'insulae', name: '島嶼公寓', effects: [{ type: 'housing', value: 1 }] },
    praetorium: { id: 'praetorium', name: '總督府', effects: [{ type: 'loyalty', value: 2 }] },
    limitanei: { id: 'limitanei', name: '邊防軍', effects: [{ type: 'loyalty', value: 2 }] },
    military_research: { id: 'military_research', name: '軍事研究', effects: [{ type: 'space_project_production', value: 15 }] },
    integrated_space_cell: { id: 'integrated_space_cell', name: '整合太空單位', effects: [{ type: 'space_project_production', value: 15 }] }
  };
  var FALLBACK_GOVERNMENTS = {
    chiefdom: { id: 'chiefdom', name: '酋邦', effects: [] },
    autocracy: { id: 'autocracy', name: '獨裁', effects: [{ type: 'yield_pct', target: 'prod', value: 10 }] },
    oligarchy: { id: 'oligarchy', name: '寡頭', effects: [] },
    classical_republic: { id: 'classical_republic', name: '古典共和', effects: [{ type: 'amenities', value: 1 }, { type: 'housing', value: 1 }] },
    monarchy: { id: 'monarchy', name: '君主制', effects: [{ type: 'housing', value: 2 }] },
    theocracy: { id: 'theocracy', name: '神權政治', effects: [{ type: 'yield_pct', target: 'faith', value: 15 }] },
    merchant_republic: { id: 'merchant_republic', name: '商業共和', effects: [{ type: 'yield_pct', target: 'gold', value: 10 }] },
    democracy: { id: 'democracy', name: '民主', effects: [{ type: 'yield_pct', target: 'prod', value: 10 }, { type: 'yield_pct', target: 'gold', value: 10 }] },
    communism: { id: 'communism', name: '共產主義', effects: [{ type: 'yield_pct', target: 'prod', value: 10 }, { type: 'yield_pct', target: 'science', value: 10 }] },
    fascism: { id: 'fascism', name: '法西斯主義', effects: [{ type: 'unit_production', value: 25 }] },
    corporate_libertarianism: { id: 'corporate_libertarianism', name: '企業自由主義', effects: [{ type: 'yield_pct', target: 'gold', value: 15 }] },
    digital_democracy: { id: 'digital_democracy', name: '數位民主', effects: [{ type: 'yield_pct', target: 'science', value: 10 }, { type: 'yield_pct', target: 'culture', value: 10 }] },
    synthetic_technocracy: { id: 'synthetic_technocracy', name: '合成技術官僚', effects: [{ type: 'yield_pct', target: 'prod', value: 15 }] }
  };

  function governorDef(id) {
    return dataById('GOVERNORS', id, GOVERNORS);
  }
  function governorEffects(city) {
    var out = {};
    if (!city || !city.governor) return out;
    var g = city.governor;
    var def = governorDef(g.type || g.id);
    if (!def) return out;
    var established = !isNum(g.establishedTurn) || g.establishedTurn <= 0 ||
      g.established === true;
    if (def.base) {
      Object.keys(def.base).forEach(function (k) {
        if (k === 'loyalty' || established) out[k] = def.base[k];
      });
    }
    var promos = arr(g.promotions);
    arr(def.promotions).forEach(function (p) {
      if (includes(promos, p.id) && p.effects) {
        Object.keys(p.effects).forEach(function (k) {
          if (isNum(p.effects[k]) && isNum(out[k])) out[k] += p.effects[k];
          else out[k] = p.effects[k];
        });
      }
    });
    return out;
  }
  function religionBeliefEffects(game, city, player) {
    var mod = emptyModifiers();
    var religionId = city && (city.majorityReligion || city.religion);
    if (!religionId && player) religionId = player.religion || player.majorityReligion;
    if (!religionId) return mod;
    var beliefs = [];
    var relDef = dataById('RELIGIONS', religionId, null);
    if (relDef) {
      beliefs = beliefs.concat(arr(relDef.beliefs));
      applyDefEffects(mod, relDef, '宗教：' + defName(relDef, religionId));
    }
    if (player && Array.isArray(player.beliefs)) beliefs = beliefs.concat(player.beliefs);
    if (player && player.religionBeliefs) {
      beliefs = beliefs.concat(arr(player.religionBeliefs));
    }
    unique(beliefs).forEach(function (bid) {
      var def = (bid && typeof bid === 'object') ? bid
        : dataById('BELIEFS', bid, null) || dataById('RELIGION_BELIEFS', bid, null);
      if (!def) return;
      applyDefEffects(mod, def, '信條：' + defName(def, bid));
      /* 常見信條的量化近似（資料未給 effects 時） */
      var id = lower(def.id || bid);
      if (!def.effects && !def.yields) {
        if (id.indexOf('work_ethic') >= 0) mod.yieldFlat.prod += 2;
        if (id.indexOf('choral_music') >= 0) mod.yieldFlat.culture += 2;
        if (id.indexOf('jesuit_education') >= 0) mod.yieldFlat.science += 2;
        if (id.indexOf('feed_the_world') >= 0) { mod.yieldFlat.food += 2; mod.housing += 2; }
        if (id.indexOf('religious_community') >= 0) mod.housing += 2;
        if (id.indexOf('zen_meditation') >= 0) mod.amenities += 1;
        if (id.indexOf('gurdwara') >= 0) { mod.yieldFlat.food += 2; mod.housing += 2; }
        if (id.indexOf('meeting_house') >= 0) { mod.yieldFlat.prod += 2; mod.yieldFlat.faith += 2; }
        if (id.indexOf('pagoda') >= 0) { mod.yieldFlat.faith += 2; mod.housing += 1; }
        if (id.indexOf('mosque') >= 0) mod.yieldFlat.faith += 3;
        if (id.indexOf('cathedral') >= 0) mod.yieldFlat.faith += 3;
        if (id.indexOf('stupa') >= 0) { mod.yieldFlat.faith += 2; mod.amenities += 1; }
        if (id.indexOf('wat') >= 0) { mod.yieldFlat.faith += 2; mod.yieldFlat.science += 2; }
      }
    });
    return mod;
  }
  function mergeModifiers(dst, src) {
    if (!src) return dst;
    addYields(dst.yieldFlat, src.yieldFlat);
    addYields(dst.yieldPct, src.yieldPct);
    ['growthPct', 'housing', 'amenities', 'loyalty', 'unitProdPct',
     'buildingProdPct', 'districtProdPct', 'wonderProdPct', 'settlerProdPct',
     'builderProdPct', 'spaceProjectProdPct', 'projectProdPct',
     'goldPurchaseDiscountPct', 'faithPurchaseDiscountPct',
     'defenseStrength', 'rangedStrikeStrength', 'tradeGold', 'tradeFood',
     'tradeProd', 'tradeFaith', 'greatPeoplePct', 'borderGrowthPct',
     'tilePurchaseDiscountPct', 'maintenanceDiscountPct', 'religiousPressure'
    ].forEach(function (k) { dst[k] += num(src[k]); });
    Object.keys(obj(src.adjacencyPct)).forEach(function (k) {
      dst.adjacencyPct[k] = num(dst.adjacencyPct[k]) + num(src.adjacencyPct[k]);
    });
    Object.keys(obj(src.adjacencyFlat)).forEach(function (k) {
      dst.adjacencyFlat[k] = num(dst.adjacencyFlat[k]) + num(src.adjacencyFlat[k]);
    });
    dst.sources = dst.sources.concat(arr(src.sources));
    return dst;
  }
  function cityModifiers(game, city) {
    var mod = emptyModifiers();
    if (!city) return mod;
    var player = playerById(game, city.owner);
    if (player) {
      playerPolicyIds(player).forEach(function (pid) {
        var def = dataById('POLICIES', pid, FALLBACK_POLICIES);
        if (!def) return;
        /* 政策的每城平坦產出只算一次；百分比效果照常套用。 */
        var before = clonePlain(mod.yieldFlat);
        applyDefEffects(mod, def, '政策：' + defName(def, pid));
        if (def.yields) addYields(mod.yieldFlat, def.yields);
        if (def.perCityYields) addYields(mod.yieldFlat, def.perCityYields);
        void before;
      });
      var govId = player.government || player.governmentId;
      if (govId) {
        var govDef = (govId && typeof govId === 'object') ? govId
          : dataById('GOVERNMENTS', govId, FALLBACK_GOVERNMENTS);
        if (govDef) {
          applyDefEffects(mod, govDef, '政府：' + defName(govDef, govId));
          if (govDef.yields) addYields(mod.yieldFlat, govDef.yields);
          var isCapitalCity = city.isCapital || player.capitalCityId === city.id;
          if (isCapitalCity && govDef.capitalYields) {
            addYields(mod.yieldFlat, govDef.capitalYields);
          }
          if (lower(govDef.id || govId) === 'autocracy' && isCapitalCity) {
            mod.yieldPct.prod += 10; mod.yieldPct.gold += 10;
            mod.yieldPct.science += 10; mod.yieldPct.culture += 10;
            mod.yieldPct.faith += 10;
          }
        }
      }
      if (player.modifiers) applyDefEffects(mod, { effects: player.modifiers }, '文明特性');
      if (player.civEffects) applyDefEffects(mod, { effects: player.civEffects }, '文明特性');
      var civDef = dataById('CIVS', lower(player.civId || player.civ || ''), null);
      if (civDef) applyDefEffects(mod, civDef, '文明：' + defName(civDef, civDef.id));
    }
    var gov = governorEffects(city);
    Object.keys(gov).forEach(function (k) {
      var v = gov[k];
      if (!isNum(v)) return;
      if (k === 'growthPct') mod.growthPct += v;
      else if (k === 'loyalty') mod.loyalty += v;
      else if (k === 'defenseStrength') mod.defenseStrength += v;
      else if (k === 'rangedStrikeStrength') mod.rangedStrikeStrength += v;
      else if (k === 'sciencePct') mod.yieldPct.science += v;
      else if (k === 'culturePct') mod.yieldPct.culture += v;
      else if (k === 'goldPct') mod.yieldPct.gold += v;
      else if (k === 'prodPct') mod.yieldPct.prod += v;
      else if (k === 'faithPct') mod.yieldPct.faith += v;
      else if (k === 'foodPct') mod.yieldPct.food += v;
      else if (k === 'tourismPct') mod.yieldPct.tourism += v;
      else if (k === 'districtProdPct') mod.districtProdPct += v;
      else if (k === 'wonderProdPct') mod.wonderProdPct += v;
      else if (k === 'unitProdPct') mod.unitProdPct += v;
      else if (k === 'settlerProdPct') mod.settlerProdPct += v;
      else if (k === 'spaceProjectProdPct') mod.spaceProjectProdPct += v;
      else if (k === 'goldPurchaseDiscountPct') mod.goldPurchaseDiscountPct += v;
      else if (k === 'faithPurchaseDiscountPct') mod.faithPurchaseDiscountPct += v;
      else if (k === 'greatPeoplePct') mod.greatPeoplePct += v;
      else if (k === 'tradeGold') mod.tradeGold += v;
      else if (k === 'tradeFood') mod.tradeFood += v;
      else if (k === 'goldPerPop') mod.yieldFlat.gold += v * Math.max(0, city.pop - 0) / 2;
      else if (k === 'harborGold' && hasDistrict(city, 'harbor')) mod.yieldFlat.gold += v;
      else if (k === 'harborProd' && hasDistrict(city, 'harbor')) mod.yieldFlat.prod += v;
    });
    mergeModifiers(mod, religionBeliefEffects(game, city, player));
    return mod;
  }

  /* ============================== 區域相鄰加成 ============================== */

  function districtAdjacency(game, city, type, tile) {
    var out = emptyYields();
    var details = [];
    if (!tile) return { yields: out, details: details };
    var ns = neighborsOf(game, tile.q, tile.r);
    var counts = {
      mountain: 0, rainforest: 0, woods: 0, wonder: 0, district: 0,
      river: tile.river ? 1 : 0, coast: 0, mine: 0, quarry: 0,
      strategic: 0, luxury: 0, bonus: 0, resource: 0, geothermal: 0,
      reef: 0, floodplain: 0, appeal: appealOf(game, tile),
      harbor: 0, commercial: 0, aqueduct: 0, dam: 0, canal: 0,
      industrial: 0, campus: 0, holy: 0, theater: 0, government: 0,
      cityCenter: 0, entertainment: 0, preserve: 0, neighborhood: 0,
      encampment: 0, farm: 0, plantation: 0, camp: 0, pasture: 0,
      fishing: 0, lake: 0, oasis: 0, naturalWonder: 0
    };
    ns.forEach(function (n) {
      var f = lower(n.feature), imp = lower(n.improvement);
      if (isMountainTile(n)) counts.mountain++;
      if (f === 'rainforest' || f === 'jungle') counts.rainforest++;
      if (f === 'woods' || f === 'forest') counts.woods++;
      if (f === 'geothermal_fissure') counts.geothermal++;
      if (f === 'reef') counts.reef++;
      if (f === 'oasis') counts.oasis++;
      if (n.wonder) counts.wonder++;
      if (n.naturalWonder || lower(n.feature) === 'natural_wonder') counts.naturalWonder++;
      if (n.district) {
        counts.district++;
        if (n.district === 'harbor') counts.harbor++;
        if (n.district === 'commercial_hub') counts.commercial++;
        if (n.district === 'aqueduct') counts.aqueduct++;
        if (n.district === 'dam') counts.dam++;
        if (n.district === 'canal') counts.canal++;
        if (n.district === 'industrial_zone') counts.industrial++;
        if (n.district === 'campus') counts.campus++;
        if (n.district === 'holy_site') counts.holy++;
        if (n.district === 'theater_square') counts.theater++;
        if (n.district === 'government_plaza') counts.government++;
        if (n.district === 'city_center') counts.cityCenter++;
        if (n.district === 'entertainment_complex' || n.district === 'water_park') counts.entertainment++;
        if (n.district === 'preserve') counts.preserve++;
        if (n.district === 'neighborhood') counts.neighborhood++;
        if (n.district === 'encampment') counts.encampment++;
      }
      if (isWaterTile(n)) counts.coast++;
      if (lower(n.terrain) === 'lake') counts.lake++;
      if (imp === 'mine') counts.mine++;
      if (imp === 'quarry') counts.quarry++;
      if (imp === 'farm') counts.farm++;
      if (imp === 'plantation') counts.plantation++;
      if (imp === 'camp') counts.camp++;
      if (imp === 'pasture') counts.pasture++;
      if (imp === 'fishing_boats') counts.fishing++;
      if (lower(n.terrain).indexOf('floodplain') >= 0 || f === 'floodplain') counts.floodplain++;
      if (n.resource) {
        counts.resource++;
        var kind = resourceKind(n.resource);
        if (kind === 'strategic') counts.strategic++;
        if (kind === 'luxury') counts.luxury++;
        if (kind === 'bonus') counts.bonus++;
      }
    });
    function add(key, amount, why) {
      if (!amount) return;
      out[key] += amount;
      details.push(why + '：' + YIELD_ZH[key] + ' +' + round2(amount));
    }
    var player = city ? playerById(game, city.owner) : null;
    switch (type) {
      case 'campus':
        add('science', counts.mountain, '相鄰山脈 ×' + counts.mountain);
        add('science', counts.rainforest * 0.5, '相鄰雨林 ×' + counts.rainforest);
        add('science', counts.geothermal * 2, '相鄰地熱裂縫 ×' + counts.geothermal);
        add('science', counts.reef * 2, '相鄰礁石 ×' + counts.reef);
        add('science', Math.floor(counts.district / 2) * 0.5, '相鄰區域');
        break;
      case 'holy_site':
        add('faith', counts.mountain, '相鄰山脈 ×' + counts.mountain);
        add('faith', counts.woods * 0.5, '相鄰樹林 ×' + counts.woods);
        add('faith', counts.wonder * 2, '相鄰奇觀 ×' + counts.wonder);
        add('faith', counts.naturalWonder * 2, '相鄰自然奇觀');
        add('faith', Math.floor(counts.district / 2) * 0.5, '相鄰區域');
        break;
      case 'theater_square':
        add('culture', counts.wonder * 2, '相鄰奇觀 ×' + counts.wonder);
        add('culture', counts.entertainment, '相鄰娛樂區');
        add('culture', Math.floor(counts.district / 2) * 0.5, '相鄰區域');
        break;
      case 'commercial_hub':
        add('gold', counts.river ? 2 : 0, '河畔');
        add('gold', counts.harbor * 2, '相鄰港口');
        add('gold', Math.floor(counts.district / 2) * 0.5, '相鄰區域');
        break;
      case 'harbor':
        add('gold', counts.cityCenter ? 2 : 0, '相鄰市中心');
        add('gold', counts.coast * 0.5, '相鄰水域 ×' + counts.coast);
        add('gold', counts.resource * 0.5, '相鄰資源');
        add('gold', Math.floor(counts.district / 2) * 0.5, '相鄰區域');
        break;
      case 'industrial_zone':
        add('prod', counts.mine, '相鄰礦場 ×' + counts.mine);
        add('prod', counts.quarry, '相鄰採石場 ×' + counts.quarry);
        add('prod', counts.strategic, '相鄰戰略資源 ×' + counts.strategic);
        add('prod', counts.aqueduct * 2, '相鄰水渠');
        add('prod', counts.dam * 2, '相鄰水壩');
        add('prod', counts.canal * 2, '相鄰運河');
        add('prod', Math.floor(counts.district / 2) * 0.5, '相鄰區域');
        break;
      case 'encampment':
        add('prod', Math.floor(counts.district / 2) * 0.5, '相鄰區域');
        break;
      case 'entertainment_complex':
      case 'water_park':
        add('culture', Math.floor(counts.district / 2) * 0.5, '相鄰區域');
        break;
      case 'preserve':
        add('faith', counts.appeal >= 4 ? 1 : 0, '魅力地塊');
        add('culture', counts.appeal >= 4 ? 1 : 0, '魅力地塊');
        break;
      case 'neighborhood':
        add('gold', counts.commercial + counts.harbor, '相鄰商業/港口');
        break;
      case 'government_plaza':
        add('culture', counts.district * 0.5, '相鄰區域');
        break;
      case 'diplomatic_quarter':
        add('gold', counts.cityCenter ? 1 : 0, '相鄰市中心');
        break;
      default:
        add('prod', Math.floor(counts.district / 2) * 0.5, '相鄰區域');
        break;
    }
    /* 資料表自帶 adjacency 規則時額外套用 */
    var def = dataById('DISTRICTS', type, FALLBACK_DISTRICTS);
    if (def && Array.isArray(def.adjacency)) {
      def.adjacency.forEach(function (rule) {
        if (!rule || typeof rule !== 'object') return;
        var source = lower(rule.source || rule.from || rule.terrain || rule.feature);
        var per = num(rule.value, num(rule.amount, 1));
        var yieldKey = lower(rule.yield || rule.target);
        if (YIELD_KEYS.indexOf(yieldKey) < 0) return;
        var n = 0;
        if (source === 'mountain') n = counts.mountain;
        else if (source === 'woods' || source === 'forest') n = counts.woods;
        else if (source === 'rainforest' || source === 'jungle') n = counts.rainforest;
        else if (source === 'wonder') n = counts.wonder;
        else if (source === 'district') n = counts.district;
        else if (source === 'river') n = counts.river;
        else if (source === 'coast' || source === 'water') n = counts.coast;
        else if (source === 'mine') n = counts.mine;
        else if (source === 'resource') n = counts.resource;
        else if (source === 'strategic') n = counts.strategic;
        add(yieldKey, n * per, '資料規則（' + source + '）');
      });
    }
    if (player && playerHasCivic(player, 'civil_engineering')) {
      /* 公民工程：相鄰加成至少 +1（示意簡化） */
      YIELD_KEYS.forEach(function (k) {
        if (out[k] > 0 && out[k] < 1) out[k] = 1;
      });
    }
    var mod = city ? cityModifiers(game, city) : null;
    if (mod) {
      var pct = num(mod.adjacencyPct[type]) + num(mod.adjacencyPct.all);
      if (pct) {
        YIELD_KEYS.forEach(function (k) { out[k] *= (1 + pct / 100); });
        details.push('政策相鄰加成 +' + pct + '%');
      }
      var flat = num(mod.adjacencyFlat[type]);
      if (flat) {
        var mainKey = type === 'campus' ? 'science'
          : type === 'holy_site' ? 'faith'
          : type === 'theater_square' ? 'culture'
          : type === 'industrial_zone' ? 'prod' : 'gold';
        add(mainKey, flat, '政策固定相鄰加成');
      }
    }
    return { yields: roundYields(out), details: details, counts: counts };
  }

  /* ============================== 住房 / 宜居度 / 成長 ============================== */

  function cityLuxuries(game, city) {
    var found = {};
    arr(city && city.territory).forEach(function (idx) {
      var t = tileByIndex(game, idx);
      if (!t || !t.resource) return;
      if (resourceKind(t.resource) !== 'luxury') return;
      var id = resourceId(t.resource);
      /* 未改良的奢侈品不計（中心格除外）；無改良資料時寬鬆計入。 */
      var isCenter = t.q === city.q && t.r === city.r;
      if (!isCenter && t.improvement === null && t.improvementRequired) return;
      found[id] = (found[id] || 0) + 1;
    });
    var player = playerById(game, city && city.owner);
    if (player && player.luxuries) {
      var lux = player.luxuries;
      if (Array.isArray(lux)) lux.forEach(function (id) { found[id] = num(found[id]) + 1; });
      else if (typeof lux === 'object') {
        Object.keys(lux).forEach(function (id) {
          if (lux[id]) found[id] = num(found[id]) + num(lux[id], 1);
        });
      }
    }
    return found;
  }
  function housingBreakdown(game, city) {
    ensureCityShape(city);
    var center = tileAt(game, city.q, city.r);
    var parts = [];
    var total = 0;
    function add(amount, why) {
      if (!amount) return;
      total += amount;
      parts.push({ amount: amount, why: why });
    }
    if (hasFreshWater(game, center)) add(5, '淡水（河流/湖泊）');
    else if (isCoastTile(game, center)) add(3, '沿海');
    else add(2, '無淡水基礎住房');
    if (hasDistrict(city, 'aqueduct')) {
      var alreadyFresh = hasFreshWater(game, center);
      add(alreadyFresh ? 2 : 2, '水渠');
    }
    if (hasDistrict(city, 'dam')) add(1, '水壩供水');
    if (hasDistrict(city, 'canal')) add(1, '運河供水');
    if (hasDistrict(city, 'neighborhood')) {
      var nt = districtTile(game, city, 'neighborhood');
      var appeal = nt ? appealOf(game, nt) : 0;
      var nh = appeal >= 4 ? 6 : appeal >= 2 ? 5 : appeal >= 0 ? 4 : 2;
      add(nh, '社區（魅力 ' + appeal + '）');
    }
    unique(arr(city.buildings)).forEach(function (bid) {
      var def = dataById('BUILDINGS', bid, FALLBACK_BUILDINGS);
      if (!def) return;
      var h = num(def.housing, num(obj(def.yields).housing));
      if (h) add(h, defName(def, bid));
    });
    Object.keys(obj(city.districts)).forEach(function (type) {
      if (type === 'city_center' || type === 'aqueduct' ||
          type === 'neighborhood' || type === 'dam' || type === 'canal') return;
      var def = dataById('DISTRICTS', type, FALLBACK_DISTRICTS);
      if (def && isNum(def.housing)) add(def.housing, defName(def, type));
    });
    /* 改良設施住房（農場/牧場/種植園/營地/漁船每 2 個 +0.5，向下取整後計） */
    var impCount = 0;
    arr(city.territory).forEach(function (idx) {
      var t = tileByIndex(game, idx);
      if (!t || t.pillaged) return;
      var imp = lower(t.improvement);
      if (imp === 'farm' || imp === 'pasture' || imp === 'plantation' ||
          imp === 'camp' || imp === 'fishing_boats') impCount++;
      if (imp === 'stepwell') add(1, '階梯井');
    });
    if (impCount >= 2) add(Math.floor(impCount / 2) * 0.5, '改良設施 ×' + impCount);
    var mod = cityModifiers(game, city);
    if (mod.housing) add(mod.housing, '政策/政府/宗教/總督');
    var player = playerById(game, city.owner);
    if (player && playerHasCivic(player, 'civil_engineering')) {
      /* 已在相鄰處理；此處不重複 */
    }
    return { total: Math.max(1, Math.floor(total * 2) / 2), parts: parts };
  }
  function amenitiesBreakdown(game, city) {
    ensureCityShape(city);
    var parts = [];
    var total = 0;
    function add(amount, why) {
      if (!amount) return;
      total += amount;
      parts.push({ amount: amount, why: why });
    }
    var lux = cityLuxuries(game, city);
    var luxIds = Object.keys(lux);
    if (luxIds.length) {
      add(luxIds.length, '奢侈品：' + luxIds.map(resourceName).join('、'));
    }
    ['entertainment_complex', 'water_park'].forEach(function (type) {
      if (hasDistrict(city, type)) {
        var def = dataById('DISTRICTS', type, FALLBACK_DISTRICTS);
        add(num(def && def.amenities, 1), defName(def, type));
      }
    });
    unique(arr(city.buildings)).forEach(function (bid) {
      var def = dataById('BUILDINGS', bid, FALLBACK_BUILDINGS);
      if (def && isNum(def.amenities)) add(def.amenities, defName(def, bid));
    });
    arr(city.territory).forEach(function (idx) {
      var t = tileByIndex(game, idx);
      if (!t || !t.wonder) return;
      var def = dataById('WONDERS', t.wonder, FALLBACK_WONDERS);
      if (def && isNum(def.amenities)) add(def.amenities, defName(def, t.wonder));
      if (t.wonder === 'colosseum') add(0, '羅馬競技場（已計入奇觀宜居）');
    });
    var mod = cityModifiers(game, city);
    if (mod.amenities) add(mod.amenities, '政策/政府/宗教/總督');
    var player = playerById(game, city.owner);
    var warWeariness = num(city.warWeariness) +
      (player ? num(player.warWeariness) : 0);
    if (warWeariness > 0) {
      add(-Math.ceil(warWeariness / 4), '厭戰情緒');
    }
    if (city.occupied) add(-1, '被佔領');
    if (city.isFreeCity) add(-1, '自由城市動盪');
    if (num(city.loyalty, 100) < 25) add(-1, '忠誠度低落');
    return { total: total, parts: parts, luxuries: lux };
  }
  function amenitiesNeeded(pop) {
    if (pop <= 2) return 0;
    return Math.floor((pop - 1) / 2);
  }
  function happinessStatus(diff) {
    if (diff >= 3) return { id: 'ecstatic', name: '狂喜', yieldPct: 10, growthPct: 20 };
    if (diff >= 1) return { id: 'happy', name: '快樂', yieldPct: 5, growthPct: 10 };
    if (diff === 0) return { id: 'content', name: '滿足', yieldPct: 0, growthPct: 0 };
    if (diff === -1) return { id: 'displeased', name: '不悅', yieldPct: -5, growthPct: -15 };
    if (diff === -2) return { id: 'unhappy', name: '不快樂', yieldPct: -10, growthPct: -30 };
    return { id: 'unrest', name: '動亂', yieldPct: -20, growthPct: -50 };
  }
  function growthThreshold(pop) {
    var p = Math.max(1, floor(pop));
    return Math.round(15 + 8 * (p - 1) + Math.pow(p - 1, 1.5));
  }
  function cityGrowthInfo(game, city) {
    ensureCityShape(city);
    var housing = housingBreakdown(game, city);
    var amenities = amenitiesBreakdown(game, city);
    var needed = amenitiesNeeded(city.pop);
    var diff = amenities.total - needed;
    var happiness = happinessStatus(diff);
    var yields = cityYields(game, city, { skipGrowthRecursion: true });
    var consumption = city.pop * 2;
    var surplus = yields.food - consumption;
    var threshold = growthThreshold(city.pop);
    var mod = cityModifiers(game, city);
    var room = housing.total - city.pop;
    var housingFactor = room >= 1 ? 1 : room === 0 ? 0.25 : 0;
    if (room < 0 && surplus > 0) housingFactor = 0;
    var growthFactor = housingFactor *
      (1 + (happiness.growthPct + mod.growthPct) / 100);
    if (hasBuilding(city, 'granary')) growthFactor *= 1.0;
    var effectiveSurplus = surplus > 0 ? surplus * growthFactor : surplus;
    var turnsToGrow = null;
    if (effectiveSurplus > 0) {
      turnsToGrow = Math.max(1, Math.ceil((threshold - city.food) / effectiveSurplus));
    }
    var starving = surplus < 0;
    var turnsToStarve = null;
    if (starving && city.pop > 1) {
      turnsToStarve = Math.max(1, Math.ceil((city.food + 1) / Math.abs(surplus)));
    }
    return {
      pop: city.pop, food: city.food, threshold: threshold,
      foodYield: yields.food, consumption: consumption, surplus: round2(surplus),
      effectiveSurplus: round2(effectiveSurplus),
      housing: housing.total, housingParts: housing.parts, housingRoom: room,
      housingFactor: housingFactor,
      amenities: amenities.total, amenitiesNeeded: needed,
      amenitiesDiff: diff, amenitiesParts: amenities.parts,
      luxuries: amenities.luxuries,
      happiness: happiness, growthFactor: round2(growthFactor),
      turnsToGrow: turnsToGrow, starving: starving,
      turnsToStarve: turnsToStarve,
      summary: starving
        ? '糧食不足，每回合 ' + round2(surplus) + '，可能餓死人口'
        : effectiveSurplus > 0
          ? '預計 ' + turnsToGrow + ' 回合後人口成長至 ' + (city.pop + 1)
          : room <= 0
            ? '住房不足，成長停滯（住房 ' + housing.total + ' / 人口 ' + city.pop + '）'
            : '糧食盈餘不足以成長'
    };
  }

  /* ============================== 市民分配 ============================== */

  var FOCUS_WEIGHTS = {
    balanced: { food: 2.2, prod: 2.0, gold: 1.0, science: 1.4, culture: 1.4, faith: 1.0, tourism: 0.6 },
    food: { food: 5.0, prod: 1.0, gold: 0.5, science: 0.5, culture: 0.5, faith: 0.5, tourism: 0.2 },
    growth: { food: 5.0, prod: 1.2, gold: 0.5, science: 0.6, culture: 0.6, faith: 0.5, tourism: 0.2 },
    production: { food: 1.2, prod: 5.0, gold: 0.8, science: 0.6, culture: 0.6, faith: 0.5, tourism: 0.2 },
    prod: { food: 1.2, prod: 5.0, gold: 0.8, science: 0.6, culture: 0.6, faith: 0.5, tourism: 0.2 },
    gold: { food: 1.2, prod: 1.0, gold: 5.0, science: 0.6, culture: 0.6, faith: 0.5, tourism: 1.0 },
    science: { food: 1.5, prod: 1.2, gold: 0.6, science: 5.0, culture: 0.8, faith: 0.5, tourism: 0.3 },
    culture: { food: 1.5, prod: 1.2, gold: 0.8, science: 0.8, culture: 5.0, faith: 0.8, tourism: 1.5 },
    faith: { food: 1.5, prod: 1.0, gold: 0.6, science: 0.6, culture: 0.8, faith: 5.0, tourism: 0.5 },
    tourism: { food: 1.2, prod: 1.0, gold: 1.5, science: 0.6, culture: 2.0, faith: 0.5, tourism: 5.0 }
  };
  function tileScoreForFocus(game, city, tile, focus) {
    var y = tileYields(game, tile, city);
    var w = FOCUS_WEIGHTS[focus] || FOCUS_WEIGHTS.balanced;
    var score = 0;
    YIELD_KEYS.forEach(function (k) { score += y[k] * w[k]; });
    if (tile.resource) score += resourceKind(tile.resource) === 'luxury' ? 1.5 : 1;
    if (tile.improvement && !tile.pillaged) score += 0.5;
    if (tile.pillaged) score -= 3;
    score -= axialDistance(city.q, city.r, tile.q, tile.r) * 0.05;
    return { score: score, yields: y };
  }
  function autoAssignTiles(game, city, focus) {
    ensureCityShape(city);
    var useFocus = focus || city.focus || 'balanced';
    if (focus) city.focus = focus;
    if (city.manualTiles && !focus) {
      city.workedTiles = arr(city.workedTiles).filter(function (idx) {
        var t = tileByIndex(game, idx);
        return t && isWorkableTile(game, city, t);
      }).slice(0, city.pop);
      return city.workedTiles;
    }
    var candidates = [];
    arr(city.territory).forEach(function (idx) {
      var t = tileByIndex(game, idx);
      if (!t || !isWorkableTile(game, city, t)) return;
      var scored = tileScoreForFocus(game, city, t, useFocus);
      candidates.push({ idx: idx, tile: t, score: scored.score, yields: scored.yields });
    });
    candidates.sort(function (a, b) {
      if (b.score !== a.score) return b.score - a.score;
      return a.idx - b.idx;
    });
    /* 糧食安全線：若前 pop 格總食物 < 消耗且有更高食物格可換，強制換入。 */
    var chosen = candidates.slice(0, city.pop);
    var centerFood = cityCenterYields(game, city).food;
    function totalFood(list) {
      return centerFood + list.reduce(function (s, c) { return s + c.yields.food; }, 0);
    }
    var guard = 0;
    while (chosen.length && totalFood(chosen) < city.pop * 2 && guard++ < 10) {
      var rest = candidates.slice(chosen.length);
      if (!rest.length) break;
      rest.sort(function (a, b) { return b.yields.food - a.yields.food; });
      var bestFood = rest[0];
      var worstIdx = 0;
      chosen.forEach(function (c, i) {
        if (c.yields.food < chosen[worstIdx].yields.food) worstIdx = i;
      });
      if (bestFood.yields.food <= chosen[worstIdx].yields.food) break;
      var removed = chosen[worstIdx];
      chosen[worstIdx] = bestFood;
      candidates = chosen.concat(rest.filter(function (c) { return c !== bestFood; }))
        .concat([removed]);
    }
    city.workedTiles = chosen.map(function (c) { return c.idx; });
    return city.workedTiles;
  }
  function setCityFocus(game, city, focus) {
    var valid = Object.keys(FOCUS_WEIGHTS);
    if (!includes(valid, focus)) {
      return fail('未知城市專注：' + focus + '（可用：' + valid.join('、') + '）');
    }
    city.focus = focus;
    city.manualTiles = false;
    autoAssignTiles(game, city, focus);
    return { ok: true, focus: focus, workedTiles: city.workedTiles.slice() };
  }
  function assignCitizenToTile(game, city, tileIdx) {
    ensureCityShape(city);
    var tile = tileByIndex(game, tileIdx);
    if (!tile || !isWorkableTile(game, city, tile)) {
      return fail('該格不可由市民工作');
    }
    if (includes(city.workedTiles, tileIdx)) return { ok: true, workedTiles: city.workedTiles };
    if (city.workedTiles.length >= city.pop) {
      city.workedTiles.shift();
    }
    city.workedTiles.push(tileIdx);
    city.manualTiles = true;
    return { ok: true, workedTiles: city.workedTiles.slice() };
  }
  function specialistSlots(game, city) {
    var slots = {};
    Object.keys(obj(city && city.districts)).forEach(function (type) {
      if (type === 'city_center') return;
      var buildings = arr(city.districts[type].buildings);
      var count = buildings.length;
      if (count > 0) slots[type] = count;
    });
    return slots;
  }
  var SPECIALIST_YIELDS = {
    campus: { science: 2 }, holy_site: { faith: 2 },
    theater_square: { culture: 2 }, commercial_hub: { gold: 4 },
    harbor: { gold: 2, food: 1 }, industrial_zone: { prod: 2 },
    encampment: { prod: 1, culture: 1 }, entertainment_complex: { culture: 1 },
    water_park: { culture: 1 }, aerodrome: { gold: 2 },
    spaceport: { science: 2 }, preserve: { faith: 1, culture: 1 },
    government_plaza: { culture: 1, gold: 1 }, diplomatic_quarter: { gold: 2 }
  };
  function specialistYields(game, city) {
    var out = emptyYields();
    var details = [];
    var worked = arr(city.workedTiles).length;
    var spare = Math.max(0, city.pop - worked);
    if (!spare) return { yields: out, details: details, specialists: 0 };
    var slots = specialistSlots(game, city);
    var types = Object.keys(slots).sort(function (a, b) {
      var wa = FOCUS_WEIGHTS[city.focus] || FOCUS_WEIGHTS.balanced;
      function val(t) {
        var y = SPECIALIST_YIELDS[t] || {};
        var s = 0;
        YIELD_KEYS.forEach(function (k) { s += num(y[k]) * wa[k]; });
        return s;
      }
      return val(b) - val(a);
    });
    var assigned = 0;
    types.forEach(function (type) {
      var n = Math.min(spare - assigned, slots[type]);
      if (n <= 0) return;
      addYields(out, SPECIALIST_YIELDS[type], n);
      var def = dataById('DISTRICTS', type, FALLBACK_DISTRICTS);
      details.push(defName(def, type) + '專家 ×' + n);
      assigned += n;
    });
    return { yields: out, details: details, specialists: assigned };
  }

  /* ============================== 城市產出彙總 ============================== */

  function cityCenterYields(game, city) {
    var tile = tileAt(game, city.q, city.r);
    var base = tile ? fallbackTileYields(game, tile, city) : emptyYields();
    /* 市中心保底 2 食物 1 生產力（地形更高者取高） */
    var out = emptyYields();
    out.food = Math.max(2, base.food);
    out.prod = Math.max(1, base.prod);
    out.gold = base.gold;
    out.science = base.science;
    out.culture = base.culture;
    out.faith = base.faith;
    out.tourism = base.tourism;
    if (city.isCapital) out.gold += 0; /* 宮殿產出另計於建築 */
    return out;
  }
  function tradeRouteYields(game, city, route) {
    var out = emptyYields();
    if (!route) return out;
    if (route.yields && typeof route.yields === 'object' && route.fixedYields) {
      addYields(out, route.yields);
      return out;
    }
    var dest = cityById(game, route.toCityId || route.destCityId || route.destination);
    var domestic = route.domestic === true ||
      (dest && dest.owner === city.owner);
    if (domestic) {
      out.food = 1; out.prod = 1;
      if (dest) {
        if (hasDistrict(dest, 'campus')) out.food += 1;
        if (hasDistrict(dest, 'holy_site')) out.food += 1;
        if (hasDistrict(dest, 'theater_square')) out.food += 1;
        if (hasDistrict(dest, 'commercial_hub')) out.prod += 1;
        if (hasDistrict(dest, 'harbor')) out.prod += 1;
        if (hasDistrict(dest, 'industrial_zone')) out.prod += 2;
        if (hasDistrict(dest, 'encampment')) out.prod += 1;
        if (hasDistrict(dest, 'entertainment_complex')) out.food += 1;
      }
      var player = playerById(game, city.owner);
      if (player && playerHasCivic(player, 'civil_engineering')) {
        out.food += 2; out.prod += 2;
      }
    } else {
      out.gold = 3;
      if (dest) {
        if (hasDistrict(dest, 'commercial_hub')) out.gold += 2;
        if (hasDistrict(dest, 'harbor')) out.gold += 2;
        if (hasDistrict(dest, 'campus')) out.science += 1;
        if (hasDistrict(dest, 'holy_site')) out.faith += 1;
        if (hasDistrict(dest, 'theater_square')) out.culture += 1;
        if (hasDistrict(dest, 'industrial_zone')) out.gold += 1;
        if (hasDistrict(dest, 'entertainment_complex')) out.gold += 1;
        if (dest.isCapital) out.gold += 1;
        var dist = axialDistance(city.q, city.r, dest.q, dest.r);
        out.gold += Math.floor(dist / 10);
      }
      var owner = playerById(game, city.owner);
      if (owner && playerHasCivic(owner, 'merchant_republic')) out.gold += 2;
      if (route.alliance) { out.food += 2; out.prod += 2; }
      if (route.sameReligion) out.faith += 1;
    }
    var mod = cityModifiers(game, city);
    out.gold += mod.tradeGold;
    out.food += mod.tradeFood;
    out.prod += mod.tradeProd;
    out.faith += mod.tradeFaith;
    return out;
  }
  function cityYieldBreakdown(game, city, opts) {
    ensureCityShape(city);
    opts = obj(opts);
    var categories = {
      center: emptyYields(), tiles: emptyYields(), districts: emptyYields(),
      buildings: emptyYields(), wonders: emptyYields(), specialists: emptyYields(),
      trade: emptyYields(), policies: emptyYields(), religion: emptyYields(),
      governor: emptyYields(), amenities: emptyYields(), loyalty: emptyYields(),
      other: emptyYields()
    };
    var details = [];
    function note(cat, text, yields) {
      details.push({ category: cat, text: text, yields: roundYields(clonePlain(yields)) });
    }
    addYields(categories.center, cityCenterYields(game, city));
    note('center', '市中心', categories.center);
    if (!opts.skipAutoAssign && !city.manualTiles) autoAssignTiles(game, city);
    arr(city.workedTiles).forEach(function (idx) {
      var t = tileByIndex(game, idx);
      if (!t) return;
      var y = tileYields(game, t, city);
      addYields(categories.tiles, y);
      note('tiles', '工作地塊 (' + t.q + ',' + t.r + ')' +
        (t.resource ? ' ' + resourceName(t.resource) : ''), y);
    });
    Object.keys(obj(city.districts)).forEach(function (type) {
      if (type === 'city_center') return;
      var d = city.districts[type];
      var tile = tileAt(game, d.q, d.r);
      var def = dataById('DISTRICTS', type, FALLBACK_DISTRICTS);
      var base = defYields(def);
      if (d.pillaged) {
        note('districts', defName(def, type) + '（被掠奪，停產）', emptyYields());
        return;
      }
      addYields(categories.districts, base);
      if (YIELD_KEYS.some(function (k) { return base[k]; })) {
        note('districts', defName(def, type) + '基礎產出', base);
      }
      var adj = districtAdjacency(game, city, type, tile);
      addYields(categories.districts, adj.yields);
      if (adj.details.length) {
        note('districts', defName(def, type) + '相鄰：' + adj.details.join('；'), adj.yields);
      }
      if (type === 'harbor' && hasBuilding(city, 'lighthouse')) {
        /* 燈塔食物已計於建築，避免重複 */
      }
      if (type === 'preserve' && tile) {
        neighborsOf(game, tile.q, tile.r).forEach(function (n) {
          if (appealOf(game, n) >= 2 && !n.district) {
            var bonus = { food: 1, prod: 1, gold: 1, culture: 1, faith: 1, science: 1 };
            if (hasBuilding(city, 'sanctuary')) addYields(categories.districts, bonus);
            else if (hasBuilding(city, 'grove')) {
              addYields(categories.districts, { faith: 1, culture: 1 });
            }
          }
        });
      }
    });
    var countedBuildings = {};
    unique(arr(city.buildings)).forEach(function (bid) {
      if (countedBuildings[bid]) return;
      countedBuildings[bid] = 1;
      var def = dataById('BUILDINGS', bid, FALLBACK_BUILDINGS);
      if (!def) return;
      var districtType = defDistrict(def);
      if (districtType && districtType !== 'city_center' &&
          city.districts[districtType] && city.districts[districtType].pillaged) {
        note('buildings', defName(def, bid) + '（區域被掠奪）', emptyYields());
        return;
      }
      var y = defYields(def);
      /* 區域建築的百分比加成（大學/工廠等示意） */
      if (bid === 'university' || bid === 'research_lab') {
        var adjC = districtAdjacency(game, city, 'campus', districtTile(game, city, 'campus'));
        y.science += adjC.yields.science * 0.5;
      }
      if (bid === 'factory' || bid === 'power_plant') {
        var adjI = districtAdjacency(game, city, 'industrial_zone',
          districtTile(game, city, 'industrial_zone'));
        y.prod += adjI.yields.prod * 0.5;
      }
      if (bid === 'shipyard') {
        var adjH = districtAdjacency(game, city, 'harbor', districtTile(game, city, 'harbor'));
        y.prod += adjH.yields.gold;
      }
      if (bid === 'market' || bid === 'bank' || bid === 'stock_exchange') {
        var adjM = districtAdjacency(game, city, 'commercial_hub',
          districtTile(game, city, 'commercial_hub'));
        y.gold += adjM.yields.gold * 0.25;
      }
      addYields(categories.buildings, y);
      if (YIELD_KEYS.some(function (k) { return y[k]; })) {
        note('buildings', defName(def, bid), y);
      }
    });
    arr(city.territory).forEach(function (idx) {
      var t = tileByIndex(game, idx);
      if (!t || !t.wonder) return;
      var def = dataById('WONDERS', t.wonder, FALLBACK_WONDERS);
      if (!def) return;
      var y = defYields(def);
      if (t.wonder === 'hanging_gardens') y.food += Math.floor(city.pop / 2);
      if (t.wonder === 'petra') {
        arr(city.territory).forEach(function (j) {
          var tt = tileByIndex(game, j);
          if (tt && lower(tt.terrain) === 'desert' && !tt.district) {
            y.food += 1; y.prod += 1; y.gold += 1;
          }
        });
      }
      if (t.wonder === 'ruhr_valley') y.prod += 3;
      if (t.wonder === 'university_of_sankore') {
        y.science += Math.floor(city.pop / 4);
      }
      addYields(categories.wonders, y);
      note('wonders', defName(def, t.wonder), y);
    });
    var spec = specialistYields(game, city);
    addYields(categories.specialists, spec.yields);
    if (spec.specialists) note('specialists', spec.details.join('；'), spec.yields);
    arr(city.tradeRoutes).forEach(function (route) {
      if (!route || route.plundered) return;
      var y = tradeRouteYields(game, city, route);
      addYields(categories.trade, y);
      var dest = cityById(game, route.toCityId || route.destCityId);
      note('trade', '貿易路線 → ' + (dest ? dest.name : '未知城市'), y);
    });
    /* 入境貿易：目的地城市獲得少量食物/生產力 */
    arr(game && game.cities).forEach(function (other) {
      if (!other || other.id === city.id) return;
      arr(other.tradeRoutes).forEach(function (route) {
        if ((route.toCityId || route.destCityId) === city.id && !route.plundered) {
          var y = { food: 1, prod: 1 };
          addYields(categories.trade, y);
          note('trade', '入境貿易 ← ' + other.name, y);
        }
      });
    });
    var mod = cityModifiers(game, city);
    addYields(categories.policies, mod.yieldFlat);
    if (mod.sources.length && YIELD_KEYS.some(function (k) { return mod.yieldFlat[k]; })) {
      note('policies', mod.sources.join('；'), mod.yieldFlat);
    }
    var subtotal = emptyYields();
    Object.keys(categories).forEach(function (cat) {
      if (cat === 'amenities' || cat === 'loyalty') return;
      addYields(subtotal, categories[cat]);
    });
    /* 百分比修正（政策/政府/總督/宗教） */
    var pctAdj = emptyYields();
    YIELD_KEYS.forEach(function (k) {
      if (mod.yieldPct[k]) pctAdj[k] = subtotal[k] * mod.yieldPct[k] / 100;
    });
    addYields(categories.policies, pctAdj);
    addYields(subtotal, pctAdj);
    if (YIELD_KEYS.some(function (k) { return Math.abs(pctAdj[k]) > 0.01; })) {
      note('policies', '百分比修正', pctAdj);
    }
    /* 人口本身的科學/文化 */
    var popYields = { science: city.pop * 0.5, culture: city.pop * 0.3 };
    addYields(categories.other, popYields);
    addYields(subtotal, popYields);
    note('other', '人口 ' + city.pop + '（科學/文化）', popYields);
    if (city.isCapital && !hasBuilding(city, 'palace')) {
      var capY = { gold: 2, science: 1, culture: 1 };
      addYields(categories.other, capY);
      addYields(subtotal, capY);
      note('other', '首都加成', capY);
    }
    /* 宜居度乘數（非食物產出） */
    if (!opts.skipAmenities) {
      var amen = amenitiesBreakdown(game, city);
      var needed = amenitiesNeeded(city.pop);
      var happiness = happinessStatus(amen.total - needed);
      if (happiness.yieldPct) {
        var adj = emptyYields();
        ['prod', 'gold', 'science', 'culture', 'faith', 'tourism'].forEach(function (k) {
          adj[k] = subtotal[k] * happiness.yieldPct / 100;
        });
        addYields(categories.amenities, adj);
        addYields(subtotal, adj);
        note('amenities', '宜居度「' + happiness.name + '」' +
          (happiness.yieldPct > 0 ? '+' : '') + happiness.yieldPct + '%', adj);
      }
    }
    /* 忠誠度 / 佔領懲罰 */
    var loyaltyPct = 0;
    if (num(city.loyalty, 100) < 25) loyaltyPct = -50;
    else if (num(city.loyalty, 100) < 50) loyaltyPct = -25;
    else if (num(city.loyalty, 100) < 75) loyaltyPct = -10;
    if (city.occupied) loyaltyPct -= 25;
    if (loyaltyPct) {
      var ladj = emptyYields();
      YIELD_KEYS.forEach(function (k) { ladj[k] = subtotal[k] * loyaltyPct / 100; });
      addYields(categories.loyalty, ladj);
      addYields(subtotal, ladj);
      note('loyalty', '忠誠度 ' + Math.round(city.loyalty) +
        (city.occupied ? '（被佔領）' : '') + ' ' + loyaltyPct + '%', ladj);
    }
    var total = roundYields(subtotal);
    Object.keys(categories).forEach(function (cat) { roundYields(categories[cat]); });
    return { total: total, categories: categories, details: details, modifiers: mod };
  }
  function cityYields(game, city, opts) {
    var bd = cityYieldBreakdown(game, city, opts);
    var out = clonePlain(bd.total);
    var growth = null;
    if (!opts || !opts.skipGrowthRecursion) {
      /* 避免與 cityGrowthInfo 互相遞迴：此處只附住房/宜居數字 */
    }
    var housing = housingBreakdown(game, city);
    var amen = amenitiesBreakdown(game, city);
    out.amenities = amen.total;
    out.amenitiesNeeded = amenitiesNeeded(city.pop);
    out.housing = housing.total;
    out.foodSurplus = round2(out.food - city.pop * 2);
    out.maintenance = cityMaintenance(game, city);
    out.goldNet = round2(out.gold - out.maintenance);
    city.lastYields = clonePlain(out);
    city.housing = housing.total;
    city.amenities = amen.total;
    void growth;
    return out;
  }
  function cityMaintenance(game, city) {
    ensureCityShape(city);
    var total = 0;
    unique(arr(city.buildings)).forEach(function (bid) {
      var def = dataById('BUILDINGS', bid, FALLBACK_BUILDINGS);
      if (!def) return;
      total += isNum(def.maintenance) ? def.maintenance
        : bid === 'palace' ? 0 : 1;
    });
    Object.keys(obj(city.districts)).forEach(function (type) {
      if (type === 'city_center') return;
      var def = dataById('DISTRICTS', type, FALLBACK_DISTRICTS);
      total += isNum(def && def.maintenance) ? def.maintenance : 1;
    });
    var mod = cityModifiers(game, city);
    total *= (1 - clamp(mod.maintenanceDiscountPct, 0, 100) / 100);
    return round2(total);
  }

  /* ============================== 生產：成本與可用清單 ============================== */

  function gameSpeedFactor(game) {
    var s = game && game.settings;
    if (!s) return 1;
    if (isNum(s.speedFactor)) return s.speedFactor;
    var speed = lower(s.speed || s.gameSpeed);
    if (speed === 'online') return 0.5;
    if (speed === 'quick') return 0.67;
    if (speed === 'standard') return 1;
    if (speed === 'epic') return 1.5;
    if (speed === 'marathon') return 3;
    return 1;
  }
  function districtCapacity(city) {
    return 1 + Math.floor((Math.max(1, city.pop) - 1) / 3);
  }
  function districtCount(city) {
    return Object.keys(obj(city && city.districts)).filter(function (t) {
      return t !== 'city_center' && t !== 'aqueduct' && t !== 'dam' &&
        t !== 'canal' && t !== 'neighborhood' && t !== 'spaceport';
    }).length;
  }
  function districtCost(game, city, type) {
    var def = dataById('DISTRICTS', type, FALLBACK_DISTRICTS);
    var base = defCost(def, 54);
    var player = playerById(game, city.owner);
    var researched = player
      ? countCollection(player.techs) + countCollection(player.civics) : 0;
    var totalPossible = 120;
    var factor = 1 + 9 * clamp(researched / totalPossible, 0, 1);
    /* 同類區域少於平均時 40% 折扣（示意） */
    var ownCities = citiesOfPlayer(game, city.owner);
    if (ownCities.length > 1) {
      var withType = ownCities.filter(function (c) { return hasDistrict(c, type); }).length;
      var avgDistricts = ownCities.reduce(function (s, c) {
        return s + districtCount(c);
      }, 0) / ownCities.length;
      if (withType < avgDistricts) factor *= 0.6;
    }
    return Math.max(1, Math.round(base * factor * gameSpeedFactor(game)));
  }
  function productionCost(game, city, kind, id) {
    var def = null;
    if (kind === 'unit') def = dataById('UNITS', id, FALLBACK_UNITS);
    else if (kind === 'building') def = dataById('BUILDINGS', id, FALLBACK_BUILDINGS);
    else if (kind === 'wonder') def = dataById('WONDERS', id, FALLBACK_WONDERS);
    else if (kind === 'project') def = dataById('PROJECTS', id, FALLBACK_PROJECTS);
    else if (kind === 'district') return districtCost(game, city, id);
    if (!def) return 50;
    var cost = defCost(def, 50);
    if (kind === 'unit' && id === 'settler') {
      var settlersBuilt = num(obj(city.projects).settlersBuilt) +
        citiesOfPlayer(game, city.owner).length;
      cost += Math.max(0, settlersBuilt - 1) * 30;
    }
    if (kind === 'unit' && id === 'builder') {
      cost += Math.max(0, num(obj(city.projects).buildersBuilt)) * 4;
    }
    if (kind === 'project' && def.repeatable) {
      var done = num(obj(city.projects)[id + '_count']);
      cost = Math.round(cost * (1 + done * 0.05));
    }
    return Math.max(1, Math.round(cost * gameSpeedFactor(game)));
  }
  function wonderAlreadyBuilt(game, id) {
    var wb = game && game.wondersBuilt;
    if (Array.isArray(wb)) {
      return wb.some(function (w) {
        return w === id || (w && w.id === id);
      });
    }
    if (wb && typeof wb === 'object') return !!wb[id];
    return arr(game && game.cities).some(function (c) {
      return arr(c.territory).some(function (idx) {
        var t = tileByIndex(game, idx);
        return t && t.wonder === id;
      });
    });
  }
  function markWonderBuilt(game, id, city) {
    if (!game.wondersBuilt) game.wondersBuilt = [];
    if (Array.isArray(game.wondersBuilt)) {
      if (!wonderAlreadyBuilt(game, id)) {
        game.wondersBuilt.push({ id: id, cityId: city ? city.id : null,
          owner: city ? city.owner : null, turn: num(game.turn, 1) });
      }
    } else if (typeof game.wondersBuilt === 'object') {
      game.wondersBuilt[id] = { cityId: city ? city.id : null,
        owner: city ? city.owner : null, turn: num(game.turn, 1) };
    }
  }
  function productionLockReason(game, city, kind, id) {
    var player = playerById(game, city.owner);
    var def = null;
    if (kind === 'unit') def = dataById('UNITS', id, FALLBACK_UNITS);
    else if (kind === 'building') def = dataById('BUILDINGS', id, FALLBACK_BUILDINGS);
    else if (kind === 'district') def = dataById('DISTRICTS', id, FALLBACK_DISTRICTS);
    else if (kind === 'wonder') def = dataById('WONDERS', id, FALLBACK_WONDERS);
    else if (kind === 'project') def = dataById('PROJECTS', id, FALLBACK_PROJECTS);
    if (!def) return '未知項目：' + id;
    var tech = defTech(def);
    if (tech && player && !playerHasTech(player, tech)) {
      var techDef = dataById('TECHS', tech, null);
      return '需要科技「' + defName(techDef, tech) + '」';
    }
    var civic = defCivic(def);
    if (civic && player && !playerHasCivic(player, civic)) {
      var civicDef = dataById('CIVICS', civic, null);
      return '需要市政「' + defName(civicDef, civic) + '」';
    }
    if (def.uniqueTo || def.civ || def.civilization) {
      var ownerCiv = lower(player && (player.civId || player.civ || player.civilization));
      var uniqueTo = lower(def.uniqueTo || def.civ || def.civilization);
      if (uniqueTo && ownerCiv && uniqueTo !== ownerCiv) {
        return '僅限特定文明';
      }
    }
    if (kind === 'building') {
      if (hasBuilding(city, id)) return '已建造';
      var districtType = defDistrict(def);
      if (districtType && districtType !== 'city_center' &&
          !hasDistrict(city, districtType)) {
        var dDef = dataById('DISTRICTS', districtType, FALLBACK_DISTRICTS);
        return '需要先建造「' + defName(dDef, districtType) + '」';
      }
      var prereq = defPrereqBuilding(def);
      if (prereq && !hasBuilding(city, prereq)) {
        var pDef = dataById('BUILDINGS', prereq, FALLBACK_BUILDINGS);
        return '需要先建造「' + defName(pDef, prereq) + '」';
      }
      if (id === 'palace') return '宮殿僅能位於首都';
      if (id === 'water_mill') {
        var center = tileAt(game, city.q, city.r);
        if (!center || !center.river) return '需要河畔城市';
      }
    }
    if (kind === 'district') {
      if (id === 'city_center') return '市中心已存在';
      if (hasDistrict(city, id)) return '此城市已有該區域';
      var countsToward = ['aqueduct', 'dam', 'canal', 'neighborhood', 'spaceport']
        .indexOf(id) < 0;
      if (countsToward && districtCount(city) >= districtCapacity(city)) {
        return '區域數量已達人口上限（人口 ' + city.pop + ' 可建 ' +
          districtCapacity(city) + ' 個專門區域）';
      }
      var placement = findDistrictPlacement(game, city, id);
      if (!placement) return '領土內無合法放置位置';
    }
    if (kind === 'wonder') {
      if (wonderAlreadyBuilt(game, id)) return '此奇觀已被建造';
      var wp = findWonderPlacement(game, city, id);
      if (!wp) return '領土內無符合條件的奇觀地塊';
    }
    if (kind === 'project') {
      var pDistrict = defDistrict(def);
      if (pDistrict && pDistrict !== 'city_center' && !hasDistrict(city, pDistrict)) {
        var pdDef = dataById('DISTRICTS', pDistrict, FALLBACK_DISTRICTS);
        return '需要「' + defName(pdDef, pDistrict) + '」';
      }
      if (!def.repeatable && obj(city.projects)[id + '_done']) return '已完成';
      if (id === 'launch_moon_landing' && !obj(city.projects).launch_earth_satellite_done &&
          !(player && player.spaceProjects && player.spaceProjects.satellite)) {
        return '需要先發射人造衛星';
      }
      if (id === 'launch_mars_colony' && !obj(city.projects).launch_moon_landing_done &&
          !(player && player.spaceProjects && player.spaceProjects.moon)) {
        return '需要先完成登月';
      }
      if (id === 'exoplanet_expedition' && !obj(city.projects).launch_mars_colony_done &&
          !(player && player.spaceProjects && player.spaceProjects.mars)) {
        return '需要先完成火星殖民';
      }
    }
    if (kind === 'unit') {
      var reqBuilding = def.requiresBuilding || defPrereqBuilding(def);
      if (reqBuilding && !hasBuilding(city, reqBuilding)) {
        var rbDef = dataById('BUILDINGS', reqBuilding, FALLBACK_BUILDINGS);
        return '需要「' + defName(rbDef, reqBuilding) + '」';
      }
      var reqDistrict = defDistrict(def);
      if (reqDistrict && reqDistrict !== 'city_center' &&
          !hasDistrict(city, reqDistrict)) {
        var rdDef = dataById('DISTRICTS', reqDistrict, FALLBACK_DISTRICTS);
        return '需要「' + defName(rdDef, reqDistrict) + '」';
      }
      var resource = def.requiresResource || def.resource;
      if (resource && player) {
        var stock = obj(player.strategic)[resource];
        if (stock === undefined) stock = obj(player.resources)[resource];
        if (isNum(stock) && stock <= 0) {
          return '缺少戰略資源：' + resourceName(resource);
        }
      }
      if (def.obsoleteBy && player && playerHasTech(player, def.obsoleteBy)) {
        return '已被新單位取代';
      }
      var cls = lower(def.class || def.unitClass);
      if (cls.indexOf('naval') >= 0) {
        var centerTile = tileAt(game, city.q, city.r);
        if (!isCoastTile(game, centerTile) && !hasDistrict(city, 'harbor')) {
          return '海軍單位需要沿海城市或港口';
        }
      }
      if (cls.indexOf('air') === 0 && !hasDistrict(city, 'aerodrome')) {
        return '空軍單位需要機場';
      }
      if (id === 'settler' && city.pop <= 1) return '人口不足，開拓者會使城市消失';
    }
    return null;
  }
  function availableProduction(game, city, opts) {
    ensureCityShape(city);
    opts = obj(opts);
    var yields = cityYields(game, city);
    var prodPerTurn = Math.max(0.1, yields.prod);
    var out = [];
    function push(kind, def) {
      if (!def || !def.id) return;
      if (kind === 'building' && def.id === 'palace') return;
      var reason = productionLockReason(game, city, kind, def.id);
      var cost = productionCost(game, city, kind, def.id);
      var queued = arr(city.productionQueue).some(function (q) {
        return q.kind === kind && q.id === def.id;
      });
      out.push({
        kind: kind, id: def.id, name: defName(def, def.id),
        cost: cost, turns: Math.max(1, Math.ceil(cost / prodPerTurn)),
        locked: !!reason, reason: reason, queued: queued,
        yields: defYields(def),
        district: defDistrict(def),
        canPurchaseGold: canPurchaseWith(game, city, kind, def.id, 'gold').ok,
        canPurchaseFaith: canPurchaseWith(game, city, kind, def.id, 'faith').ok,
        goldCost: purchaseCost(game, city, kind, def.id, 'gold'),
        faithCost: purchaseCost(game, city, kind, def.id, 'faith'),
        description: str(def.description, str(def.desc))
      });
    }
    if (!opts.kind || opts.kind === 'unit') {
      dataList('UNITS', FALLBACK_UNITS).forEach(function (d) { push('unit', d); });
    }
    if (!opts.kind || opts.kind === 'building') {
      dataList('BUILDINGS', FALLBACK_BUILDINGS).forEach(function (d) { push('building', d); });
    }
    if (!opts.kind || opts.kind === 'district') {
      dataList('DISTRICTS', FALLBACK_DISTRICTS).forEach(function (d) {
        if (d.id !== 'city_center') push('district', d);
      });
    }
    if (!opts.kind || opts.kind === 'wonder') {
      dataList('WONDERS', FALLBACK_WONDERS).forEach(function (d) { push('wonder', d); });
    }
    if (!opts.kind || opts.kind === 'project') {
      dataList('PROJECTS', FALLBACK_PROJECTS).forEach(function (d) { push('project', d); });
    }
    if (opts.onlyAvailable) out = out.filter(function (i) { return !i.locked; });
    var kindOrder = { unit: 0, building: 1, district: 2, wonder: 3, project: 4 };
    out.sort(function (a, b) {
      if (a.locked !== b.locked) return a.locked ? 1 : -1;
      if (kindOrder[a.kind] !== kindOrder[b.kind]) return kindOrder[a.kind] - kindOrder[b.kind];
      return a.cost - b.cost;
    });
    return out;
  }

  /* ============================== 區域 / 奇觀放置 ============================== */

  function canPlaceDistrict(game, city, type, q, r) {
    ensureCityShape(city);
    var tile = tileAt(game, q, r);
    if (!tile) return fail('目標格超出地圖範圍');
    var def = dataById('DISTRICTS', type, FALLBACK_DISTRICTS);
    if (!def) return fail('未知區域：' + type);
    if (type === 'city_center') return fail('市中心位置已固定');
    if (hasDistrict(city, type)) return fail('此城市已有該區域');
    if (q === city.q && r === city.r) return fail('不能放在市中心格');
    var idx = tileIndex(game, q, r);
    if (!includes(city.territory, idx) && tile.cityId !== city.id) {
      return fail('必須放在城市領土內');
    }
    if (tile.district) return fail('該格已有區域');
    if (tile.wonder) return fail('該格已有奇觀');
    if (cityAt(game, q, r)) return fail('該格已有城市');
    var dist = axialDistance(city.q, city.r, q, r);
    if (dist > 3) return fail('區域必須在市中心 3 格內');
    var terrain = lower(tile.terrain);
    var feature = lower(tile.feature);
    var ns = neighborsOf(game, q, r);
    function adjacentTo(pred) { return ns.some(pred); }
    switch (type) {
      case 'harbor':
      case 'water_park':
        if (!isWaterTile(tile) || terrain === 'ocean' || terrain === 'deep_ocean') {
          return fail(defName(def, type) + '必須放在海岸/湖泊水域');
        }
        if (!adjacentTo(function (n) { return !isWaterTile(n); })) {
          return fail(defName(def, type) + '必須相鄰陸地');
        }
        break;
      case 'aqueduct':
        if (isWaterTile(tile) || isMountainTile(tile)) return fail('水渠必須放在陸地');
        if (dist !== 1) return fail('水渠必須相鄰市中心');
        if (!adjacentTo(function (n) {
          return n.river || lower(n.terrain) === 'lake' || isMountainTile(n) ||
            lower(n.feature) === 'oasis';
        }) && !tile.river) {
          return fail('水渠必須相鄰河流、湖泊、山脈或綠洲');
        }
        break;
      case 'dam':
        if (!tile.river && lower(terrain).indexOf('floodplain') < 0) {
          return fail('水壩必須放在河畔洪泛平原');
        }
        if (isWaterTile(tile) || isMountainTile(tile)) return fail('水壩必須放在陸地');
        break;
      case 'canal':
        if (isWaterTile(tile) || isMountainTile(tile) || tile.hills) {
          return fail('運河必須放在平坦陸地');
        }
        if (!adjacentTo(function (n) {
          return isWaterTile(n) || n.district === 'city_center';
        })) return fail('運河必須相鄰水域或市中心');
        break;
      case 'encampment':
        if (isWaterTile(tile) || isMountainTile(tile)) return fail('軍營區必須放在陸地');
        if (dist === 1) return fail('軍營區不能相鄰市中心');
        break;
      case 'aerodrome':
      case 'spaceport':
        if (isWaterTile(tile) || isMountainTile(tile) || tile.hills) {
          return fail(defName(def, type) + '必須放在平坦陸地');
        }
        break;
      case 'preserve':
        if (isWaterTile(tile) || isMountainTile(tile)) return fail('自然保護區必須放在陸地');
        if (appealOf(game, tile) < 2) return fail('自然保護區需要魅力至少 2 的地塊');
        break;
      case 'neighborhood':
        if (isWaterTile(tile) || isMountainTile(tile)) return fail('社區必須放在陸地');
        break;
      default:
        if (isWaterTile(tile)) return fail(defName(def, type) + '必須放在陸地');
        if (isMountainTile(tile)) return fail('不能放在山脈上');
        break;
    }
    if (feature === 'oasis' && type !== 'preserve') {
      return fail('不能在綠洲上建造區域');
    }
    var adj = districtAdjacency(game, city, type, tile);
    return {
      ok: true, tile: tile, adjacency: adj.yields, adjacencyDetails: adj.details,
      appeal: appealOf(game, tile)
    };
  }
  function findDistrictPlacement(game, city, type) {
    var best = null;
    arr(city.territory).forEach(function (idx) {
      var t = tileByIndex(game, idx);
      if (!t) return;
      var check = canPlaceDistrict(game, city, type, t.q, t.r);
      if (!check.ok) return;
      var score = 0;
      YIELD_KEYS.forEach(function (k) { score += check.adjacency[k] * 2; });
      score -= axialDistance(city.q, city.r, t.q, t.r) * 0.1;
      var ty = tileYields(game, t, city);
      score -= (ty.food + ty.prod) * 0.3; /* 盡量不佔高產出格 */
      if (type === 'neighborhood') score += appealOf(game, t);
      if (!best || score > best.score) {
        best = { q: t.q, r: t.r, score: score, adjacency: check.adjacency };
      }
    });
    return best;
  }
  function wonderPlacementRule(def, id) {
    if (def && def.placement) return lower(def.placement);
    if (def && def.requiresTerrain) return lower(def.requiresTerrain);
    var fb = FALLBACK_WONDERS[id];
    return fb ? lower(fb.placement) : '';
  }
  function canPlaceWonder(game, city, id, q, r) {
    ensureCityShape(city);
    var tile = tileAt(game, q, r);
    if (!tile) return fail('目標格超出地圖範圍');
    var def = dataById('WONDERS', id, FALLBACK_WONDERS);
    if (!def) return fail('未知奇觀：' + id);
    if (wonderAlreadyBuilt(game, id)) return fail('此奇觀已被建造');
    if (q === city.q && r === city.r) return fail('不能放在市中心格');
    var idx = tileIndex(game, q, r);
    if (!includes(city.territory, idx) && tile.cityId !== city.id) {
      return fail('奇觀必須放在城市領土內');
    }
    if (tile.district) return fail('該格已有區域');
    if (tile.wonder) return fail('該格已有奇觀');
    if (axialDistance(city.q, city.r, q, r) > 3) {
      return fail('奇觀必須在市中心 3 格內');
    }
    var rule = wonderPlacementRule(def, id);
    var terrain = lower(tile.terrain);
    var feature = lower(tile.feature);
    var ns = neighborsOf(game, q, r);
    function adjDistrict(type) {
      return ns.some(function (n) { return n.district === type; });
    }
    function adjFeature(f) {
      return ns.some(function (n) { return lower(n.feature) === f; });
    }
    function adjResource(res) {
      return ns.some(function (n) { return resourceId(n.resource) === res; });
    }
    function adjImprovement(imp) {
      return ns.some(function (n) { return lower(n.improvement) === imp; });
    }
    var isFlat = !tile.hills && !isMountainTile(tile);
    var checks = [
      ['desert_flat_or_hills', terrain === 'desert', '需要沙漠地塊'],
      ['desert_flat', terrain === 'desert' && isFlat, '需要平坦沙漠'],
      ['snow_flat', (terrain === 'snow' || terrain === 'tundra') && isFlat, '需要平坦雪原/苔原'],
      ['floodplain_river', terrain.indexOf('floodplain') >= 0 && !!tile.river, '需要河畔洪泛平原'],
      ['river_adjacent_commercial', !!tile.river && adjDistrict('commercial_hub'), '需要河畔且相鄰商業中心'],
      ['river_adjacent_industrial_mine', !!tile.river && adjDistrict('industrial_zone') && adjImprovement('mine'), '需要河畔、相鄰工業區與礦場'],
      ['river', !!tile.river, '需要河畔地塊'],
      ['flat_adjacent_stone', isFlat && (adjResource('stone') || resourceId(tile.resource) === 'stone'), '需要相鄰石材'],
      ['adjacent_campus', adjDistrict('campus'), '需要相鄰學院區'],
      ['desert_flat_adjacent_campus', terrain === 'desert' && isFlat && adjDistrict('campus'), '需要平坦沙漠且相鄰學院區'],
      ['flat_adjacent_entertainment', isFlat && adjDistrict('entertainment_complex'), '需要相鄰娛樂區'],
      ['mountain', isMountainTile(tile), '需要山脈地塊'],
      ['hills', !!tile.hills, '需要丘陵地塊'],
      ['flat_adjacent_city_center', isFlat && adjDistrict('city_center'), '需要相鄰市中心'],
      ['coast_adjacent_harbor_theater', isWaterTile(tile) && adjDistrict('harbor') && adjDistrict('theater_square'), '需要海岸且相鄰港口與劇院廣場'],
      ['coast_adjacent_harbor', isWaterTile(tile) && adjDistrict('harbor'), '需要海岸且相鄰港口'],
      ['flat_adjacent_theater', isFlat && adjDistrict('theater_square'), '需要相鄰劇院廣場'],
      ['adjacent_neighborhood', adjDistrict('neighborhood'), '需要相鄰社區'],
      ['adjacent_camp', adjImprovement('camp'), '需要相鄰營地'],
      ['coast', isWaterTile(tile) || isCoastTile(game, tile), '需要海岸'],
      ['flat', isFlat && !isWaterTile(tile), '需要平坦陸地']
    ];
    for (var i = 0; i < checks.length; i++) {
      if (rule === checks[i][0]) {
        if (!checks[i][1]) return fail(defName(def, id) + checks[i][2]);
        return { ok: true, tile: tile };
      }
    }
    if (!rule) {
      if (isWaterTile(tile) || isMountainTile(tile)) {
        return fail('奇觀必須放在陸地（山脈除外）');
      }
      return { ok: true, tile: tile };
    }
    /* 未知規則字串：寬鬆處理，僅要求陸地 */
    if (isMountainTile(tile) && rule.indexOf('mountain') < 0) {
      return fail('不能放在山脈上');
    }
    return { ok: true, tile: tile, rule: rule };
  }
  function findWonderPlacement(game, city, id) {
    var best = null;
    arr(city.territory).forEach(function (idx) {
      var t = tileByIndex(game, idx);
      if (!t) return;
      var check = canPlaceWonder(game, city, id, t.q, t.r);
      if (!check.ok) return;
      var ty = tileYields(game, t, city);
      var score = -(ty.food + ty.prod) - axialDistance(city.q, city.r, t.q, t.r) * 0.1;
      if (!best || score > best.score) best = { q: t.q, r: t.r, score: score };
    });
    return best;
  }

  /* ============================== 生產佇列 ============================== */

  function queueProduction(game, city, kind, id, opts) {
    ensureCityShape(city);
    if (kind && typeof kind === 'object') {
      opts = kind;
      id = opts.id;
      kind = opts.kind;
    }
    opts = obj(opts);
    if (!kind || !id) return fail('生產項目缺少 kind 或 id');
    var reason = productionLockReason(game, city, kind, id);
    if (reason && !opts.force) return fail(reason);
    var duplicate = arr(city.productionQueue).some(function (q) {
      return q.kind === kind && q.id === id && kind !== 'unit' && kind !== 'project';
    });
    if (duplicate) return fail('該項目已在生產佇列中');
    var placement = null;
    if (kind === 'district') {
      if (isNum(opts.q) && isNum(opts.r)) {
        var dc = canPlaceDistrict(game, city, id, opts.q, opts.r);
        if (!dc.ok && !opts.force) return dc;
        placement = { q: opts.q, r: opts.r };
      } else {
        placement = findDistrictPlacement(game, city, id);
        if (!placement && !opts.force) return fail('領土內無合法放置位置');
      }
      if (placement) {
        var dt = tileAt(game, placement.q, placement.r);
        if (dt) dt.reservedDistrict = id;
      }
    }
    if (kind === 'wonder') {
      if (isNum(opts.q) && isNum(opts.r)) {
        var wc = canPlaceWonder(game, city, id, opts.q, opts.r);
        if (!wc.ok && !opts.force) return wc;
        placement = { q: opts.q, r: opts.r };
      } else {
        placement = findWonderPlacement(game, city, id);
        if (!placement && !opts.force) return fail('領土內無符合條件的奇觀地塊');
      }
      if (placement) {
        var wt = tileAt(game, placement.q, placement.r);
        if (wt) wt.reservedWonder = id;
      }
    }
    var item = {
      ok: true, kind: kind, id: id,
      progress: num(opts.progress, 0),
      cost: productionCost(game, city, kind, id),
      q: placement ? placement.q : (isNum(opts.q) ? opts.q : null),
      r: placement ? placement.r : (isNum(opts.r) ? opts.r : null),
      queuedTurn: num(game.turn, 1)
    };
    if (opts.front) city.productionQueue.unshift(item);
    else city.productionQueue.push(item);
    var def = kind === 'unit' ? dataById('UNITS', id, FALLBACK_UNITS)
      : kind === 'building' ? dataById('BUILDINGS', id, FALLBACK_BUILDINGS)
      : kind === 'district' ? dataById('DISTRICTS', id, FALLBACK_DISTRICTS)
      : kind === 'wonder' ? dataById('WONDERS', id, FALLBACK_WONDERS)
      : dataById('PROJECTS', id, FALLBACK_PROJECTS);
    logEvent(game, 'production_queued',
      city.name + ' 開始生產「' + defName(def, id) + '」', city);
    return item;
  }
  function cancelProduction(game, city, index) {
    ensureCityShape(city);
    var idx = isNum(index) ? index : 0;
    if (idx < 0 || idx >= city.productionQueue.length) {
      return fail('佇列索引超出範圍');
    }
    var item = city.productionQueue.splice(idx, 1)[0];
    if (item && isNum(item.q) && isNum(item.r)) {
      var tile = tileAt(game, item.q, item.r);
      if (tile) {
        if (tile.reservedDistrict === item.id) tile.reservedDistrict = null;
        if (tile.reservedWonder === item.id) tile.reservedWonder = null;
      }
    }
    logEvent(game, 'production_cancelled',
      city.name + ' 取消生產「' + item.id + '」（進度 ' +
      Math.floor(item.progress) + ' 不退還）', city);
    return { ok: true, cancelled: item };
  }
  function reorderProduction(game, city, fromIndex, toIndex) {
    ensureCityShape(city);
    var q = city.productionQueue;
    if (!isNum(fromIndex) || !isNum(toIndex) ||
        fromIndex < 0 || fromIndex >= q.length ||
        toIndex < 0 || toIndex >= q.length) {
      return fail('佇列索引超出範圍');
    }
    var item = q.splice(fromIndex, 1)[0];
    q.splice(toIndex, 0, item);
    return { ok: true, queue: q.slice() };
  }
  function clearProductionQueue(game, city) {
    ensureCityShape(city);
    var n = city.productionQueue.length;
    while (city.productionQueue.length) cancelProduction(game, city, 0);
    return { ok: true, cleared: n };
  }
  function currentProduction(city) {
    ensureCityShape(city);
    return city.productionQueue[0] || null;
  }
  function productionTurnsRemaining(game, city) {
    var item = currentProduction(city);
    if (!item) return null;
    var prod = Math.max(0.1, cityYields(game, city).prod);
    return Math.max(1, Math.ceil((item.cost - item.progress) / prod));
  }
  function productionBonusPct(game, city, item) {
    var mod = cityModifiers(game, city);
    var pct = 0;
    if (item.kind === 'unit') {
      pct += mod.unitProdPct;
      if (item.id === 'settler') pct += mod.settlerProdPct;
      if (item.id === 'builder') pct += mod.builderProdPct;
      var def = dataById('UNITS', item.id, FALLBACK_UNITS);
      var cls = lower(def && (def.class || def.unitClass));
      var player = playerById(game, city.owner);
      if (player && cls === 'melee' && playerHasCivic(player, 'nationalism')) pct += 50;
      if (hasDistrict(city, 'encampment') &&
          ['melee', 'ranged', 'anti_cavalry', 'light_cavalry', 'heavy_cavalry', 'siege']
            .indexOf(cls) >= 0) pct += 10;
      if (hasDistrict(city, 'harbor') && cls.indexOf('naval') >= 0) pct += 10;
      if (hasDistrict(city, 'aerodrome') && cls.indexOf('air') === 0) pct += 10;
    } else if (item.kind === 'building') {
      pct += mod.buildingProdPct;
    } else if (item.kind === 'district') {
      pct += mod.districtProdPct;
    } else if (item.kind === 'wonder') {
      pct += mod.wonderProdPct;
    } else if (item.kind === 'project') {
      pct += mod.projectProdPct;
      var pdef = dataById('PROJECTS', item.id, FALLBACK_PROJECTS);
      if (pdef && lower(pdef.grant).indexOf('space') === 0) {
        pct += mod.spaceProjectProdPct;
      }
    }
    return pct;
  }

  /* ============================== 購買 ============================== */

  function canPurchaseWith(game, city, kind, id, currency) {
    if (kind === 'wonder') return fail('奇觀不能用金幣或信仰購買');
    if (kind === 'district') {
      var gov = governorEffects(city);
      if (currency === 'gold' && gov.districtGoldPurchase) return { ok: true };
      if (currency === 'faith' && gov.districtFaithPurchase) return { ok: true };
      return fail('區域不能用' + (currency === 'gold' ? '金幣' : '信仰') + '購買（需特定總督晉升）');
    }
    if (kind === 'project') {
      var pdef = dataById('PROJECTS', id, FALLBACK_PROJECTS);
      if (pdef && lower(pdef.grant).indexOf('space') === 0) {
        return fail('太空計畫不能購買');
      }
      return fail('計畫不能購買，必須以生產力完成');
    }
    if (currency === 'faith') {
      var def = kind === 'unit' ? dataById('UNITS', id, FALLBACK_UNITS)
        : dataById('BUILDINGS', id, FALLBACK_BUILDINGS);
      if (!def) return fail('未知項目');
      if (isNum(def.faithCost)) return { ok: true };
      var cls = lower(def.class || def.unitClass);
      if (cls === 'religious') return { ok: true };
      if (kind === 'building' && defDistrict(def) === 'holy_site') return { ok: true };
      var player = playerById(game, city.owner);
      if (player && playerHasCivic(player, 'theocracy')) return { ok: true };
      if (player && lower(player.government) === 'theocracy') return { ok: true };
      return fail('此項目不能用信仰購買');
    }
    return { ok: true };
  }
  function purchaseCost(game, city, kind, id, currency) {
    var check = canPurchaseWith(game, city, kind, id, currency);
    if (!check.ok) return null;
    var def = kind === 'unit' ? dataById('UNITS', id, FALLBACK_UNITS)
      : kind === 'building' ? dataById('BUILDINGS', id, FALLBACK_BUILDINGS)
      : kind === 'district' ? dataById('DISTRICTS', id, FALLBACK_DISTRICTS) : null;
    var mod = cityModifiers(game, city);
    var base;
    if (currency === 'faith' && def && isNum(def.faithCost)) {
      base = def.faithCost;
    } else if (currency === 'gold' && def && isNum(def.goldCost)) {
      base = def.goldCost;
    } else {
      var cost = productionCost(game, city, kind, id);
      var queued = arr(city.productionQueue).filter(function (q) {
        return q.kind === kind && q.id === id;
      })[0];
      var remaining = queued ? Math.max(0, cost - queued.progress) : cost;
      base = remaining * (currency === 'gold' ? 4 : 2);
    }
    var discount = currency === 'gold'
      ? mod.goldPurchaseDiscountPct : mod.faithPurchaseDiscountPct;
    base *= (1 - clamp(discount, 0, 80) / 100);
    return Math.max(1, Math.round(base));
  }
  function purchaseItem(game, city, kind, id, currency, opts) {
    ensureCityShape(city);
    if (kind && typeof kind === 'object') {
      opts = kind; currency = opts.currency; id = opts.id; kind = opts.kind;
    }
    currency = currency || 'gold';
    opts = obj(opts);
    var reason = productionLockReason(game, city, kind, id);
    if (reason && !opts.force) return fail(reason);
    var check = canPurchaseWith(game, city, kind, id, currency);
    if (!check.ok) return check;
    var cost = purchaseCost(game, city, kind, id, currency);
    var player = playerById(game, city.owner);
    if (!player) return fail('找不到城市擁有者');
    var balance = currency === 'gold' ? num(player.gold) : num(player.faith);
    if (balance < cost) {
      return fail((currency === 'gold' ? '金幣' : '信仰') + '不足（需要 ' +
        cost + '，目前 ' + Math.floor(balance) + '）');
    }
    if (currency === 'gold') player.gold -= cost;
    else player.faith -= cost;
    var item = {
      kind: kind, id: id, progress: productionCost(game, city, kind, id),
      cost: productionCost(game, city, kind, id),
      q: isNum(opts.q) ? opts.q : null, r: isNum(opts.r) ? opts.r : null,
      purchased: true, currency: currency, purchaseCost: cost
    };
    if (kind === 'district' && !isNum(item.q)) {
      var placement = findDistrictPlacement(game, city, id);
      if (placement) { item.q = placement.q; item.r = placement.r; }
    }
    var result = completeProduction(game, city, item);
    city.productionQueue = city.productionQueue.filter(function (q) {
      return !(q.kind === kind && q.id === id);
    });
    logEvent(game, 'purchase',
      city.name + ' 以 ' + cost + ' ' + (currency === 'gold' ? '金幣' : '信仰') +
      '購買「' + id + '」', city);
    return { ok: true, cost: cost, currency: currency, result: result };
  }

  /* ============================== 砍伐 / 收穫 ============================== */

  function chopYieldAmount(game, city, base) {
    var player = playerById(game, city.owner);
    var researched = player
      ? countCollection(player.techs) + countCollection(player.civics) : 0;
    var scale = 1 + researched * 0.06 + num(game.turn, 1) * 0.01;
    return Math.round(base * scale * gameSpeedFactor(game));
  }
  function chopFeature(game, city, q, r, opts) {
    opts = obj(opts);
    var tile = tileAt(game, q, r);
    if (!tile) return fail('目標格超出地圖範圍');
    var idx = tileIndex(game, q, r);
    if (!includes(city.territory, idx) && tile.cityId !== city.id) {
      return fail('只能砍伐/收穫城市領土內的格子');
    }
    var feature = lower(tile.feature);
    var rid = resourceId(tile.resource);
    var grant = null;
    var base = 0;
    var label = '';
    if (feature === 'woods' || feature === 'forest') {
      grant = 'prod'; base = 20; label = '砍伐樹林';
    } else if (feature === 'rainforest' || feature === 'jungle') {
      grant = 'food'; base = 20; label = '清除雨林';
    } else if (feature === 'marsh') {
      grant = 'food'; base = 20; label = '排乾沼澤';
    } else if (rid && ['wheat', 'rice', 'cattle', 'sheep', 'bananas', 'fish', 'deer']
        .indexOf(rid) >= 0) {
      grant = 'food'; base = 20; label = '收穫' + resourceName(rid);
    } else if (rid && ['stone', 'copper'].indexOf(rid) >= 0) {
      grant = 'prod'; base = 20; label = '開採' + resourceName(rid);
    } else if (rid && resourceKind(rid) === 'luxury') {
      return fail('奢侈品不能收穫，請改良它');
    } else {
      return fail('該格沒有可砍伐/收穫的特徵或資源');
    }
    var amount = chopYieldAmount(game, city, base);
    var player = playerById(game, city.owner);
    var mod = cityModifiers(game, city);
    if (player && playerHasCivic(player, 'magnus')) amount = Math.round(amount * 1.5);
    void mod;
    if (grant === 'prod') {
      var item = currentProduction(city);
      if (item) item.progress += amount;
      else city.productionOverflow = num(city.productionOverflow) + amount;
    } else if (grant === 'food') {
      city.food += amount;
    }
    if (feature) tile.feature = null;
    if (!feature && rid) tile.resource = null;
    if (tile.improvement && !feature) tile.improvement = null;
    logEvent(game, 'chop',
      city.name + ' ' + label + '，獲得 ' + amount + ' ' + YIELD_ZH[grant], city);
    return { ok: true, grant: grant, amount: amount, label: label };
  }
  function harvestResource(game, city, q, r) {
    return chopFeature(game, city, q, r);
  }

  /* ============================== 完成生產 ============================== */

  function spawnUnitFallback(game, city, type, q, r) {
    var def = dataById('UNITS', type, FALLBACK_UNITS) || {};
    var unit = {
      id: nextId(game, 'unit'), owner: city.owner, type: type,
      q: q, r: r, hp: 100, maxHp: 100,
      moves: num(def.moves, 2), maxMoves: num(def.moves, 2),
      strength: num(def.strength), rangedStrength: num(def.rangedStrength),
      range: num(def.range), class: def.class || def.unitClass || 'melee',
      charges: isNum(def.charges) ? def.charges : undefined,
      xp: 0, level: 1, promotions: [], fortified: false,
      homeCityId: city.id, createdTurn: num(game.turn, 1)
    };
    if (type === 'builder' && !isNum(unit.charges)) unit.charges = 3;
    if (type === 'military_engineer' && !isNum(unit.charges)) unit.charges = 2;
    if (type === 'missionary' && !isNum(unit.charges)) unit.charges = 3;
    if (type === 'apostle' && !isNum(unit.charges)) unit.charges = 3;
    game.units.push(unit);
    return unit;
  }
  function findSpawnTile(game, city, type) {
    var def = dataById('UNITS', type, FALLBACK_UNITS) || {};
    var cls = lower(def.class || def.unitClass);
    var isNaval = cls.indexOf('naval') >= 0;
    var isAir = cls.indexOf('air') === 0;
    var isCivilian = cls === 'civilian' || cls === 'religious' || cls === 'spy' ||
      num(def.strength) === 0;
    function occupied(q, r) {
      return unitsAt(game, q, r).some(function (u) {
        if (u.owner !== city.owner) return true;
        var uDef = dataById('UNITS', u.type, FALLBACK_UNITS) || {};
        var uCls = lower(uDef.class || uDef.unitClass || u.class);
        var uCivilian = uCls === 'civilian' || uCls === 'religious' ||
          num(uDef.strength, num(u.strength)) === 0;
        return uCivilian === isCivilian;
      });
    }
    var spots = [];
    if (isNaval && hasDistrict(city, 'harbor')) {
      var ht = districtTile(game, city, 'harbor');
      if (ht) spots.push(ht);
    }
    if (isAir && hasDistrict(city, 'aerodrome')) {
      var at = districtTile(game, city, 'aerodrome');
      if (at) spots.push(at);
    }
    if (hasDistrict(city, 'encampment') && !isCivilian && !isNaval && !isAir) {
      var et = districtTile(game, city, 'encampment');
      if (et) spots.push(et);
    }
    var center = tileAt(game, city.q, city.r);
    if (center) spots.push(center);
    ringTiles(game, city.q, city.r, 1).forEach(function (t) { spots.push(t); });
    ringTiles(game, city.q, city.r, 2).forEach(function (t) { spots.push(t); });
    for (var i = 0; i < spots.length; i++) {
      var t = spots[i];
      if (isNaval && !isWaterTile(t)) continue;
      if (!isNaval && !isAir && isWaterTile(t)) continue;
      if (isMountainTile(t)) continue;
      if (occupied(t.q, t.r)) continue;
      return t;
    }
    return center;
  }
  function spawnUnitForCity(game, city, type) {
    var spot = findSpawnTile(game, city, type);
    var q = spot ? spot.q : city.q;
    var r = spot ? spot.r : city.r;
    if (typeof civ.spawnUnit === 'function') {
      var before = arr(game.units).length;
      var attempts = [
        [game, city.owner, type, q, r],
        [game, type, q, r, city.owner],
        [game, city, type, q, r]
      ];
      for (var i = 0; i < attempts.length; i++) {
        try {
          var unit = civ.spawnUnit.apply(null, attempts[i]);
          if (unit && typeof unit === 'object') {
            if (!includes(arr(game.units), unit)) game.units.push(unit);
            if (!isNum(unit.q)) { unit.q = q; unit.r = r; }
            if (unit.owner === undefined) unit.owner = city.owner;
            if (!unit.type) unit.type = type;
            return unit;
          }
          if (arr(game.units).length > before) {
            return game.units[game.units.length - 1];
          }
        } catch (e) { /* 試下一個簽名 */ }
      }
    }
    return spawnUnitFallback(game, city, type, q, r);
  }
  function completeProject(game, city, item) {
    var def = dataById('PROJECTS', item.id, FALLBACK_PROJECTS) || {};
    var player = playerById(game, city.owner);
    var grant = lower(def.grant || def.effect || '');
    var yields = cityYields(game, city);
    var scale = Math.max(10, item.cost);
    var result = { kind: 'project', id: item.id, grant: grant };
    city.projects[item.id + '_count'] = num(city.projects[item.id + '_count']) + 1;
    if (!def.repeatable) city.projects[item.id + '_done'] = true;
    function grantYield(key, amount) {
      result[key] = amount;
      if (!player) return;
      if (key === 'gold') player.gold = num(player.gold) + amount;
      else if (key === 'faith') player.faith = num(player.faith) + amount;
      else if (key === 'science') {
        player.scienceProgress = num(player.scienceProgress) + amount;
        player.researchProgress = num(player.researchProgress) + amount;
      } else if (key === 'culture') {
        player.cultureProgress = num(player.cultureProgress) + amount;
        player.civicProgress = num(player.civicProgress) + amount;
      }
    }
    if (grant === 'science' || item.id === 'campus_research') {
      grantYield('science', Math.round(scale * 0.15 + yields.science));
      addGreatPeoplePoints(game, city, { scientist: 5 });
    } else if (grant === 'faith' || item.id === 'holy_site_prayers') {
      grantYield('faith', Math.round(scale * 0.15 + yields.faith));
      addGreatPeoplePoints(game, city, { prophet: 5 });
    } else if (grant === 'culture' || item.id === 'theater_festival') {
      grantYield('culture', Math.round(scale * 0.15 + yields.culture));
      addGreatPeoplePoints(game, city, { writer: 3, artist: 3, musician: 3 });
    } else if (grant === 'gold' || item.id === 'commercial_investment' ||
               item.id === 'harbor_shipping') {
      grantYield('gold', Math.round(scale * 0.3 + yields.gold));
      addGreatPeoplePoints(game, city,
        item.id === 'harbor_shipping' ? { admiral: 5 } : { merchant: 5 });
    } else if (grant === 'prod' || item.id === 'industrial_logistics') {
      city.productionOverflow = num(city.productionOverflow) + Math.round(scale * 0.2);
      addGreatPeoplePoints(game, city, { engineer: 5 });
    } else if (grant === 'general_points' || item.id === 'encampment_training') {
      addGreatPeoplePoints(game, city, { general: 5 });
      grantYield('gold', Math.round(scale * 0.1));
    } else if (grant === 'amenities' || item.id === 'entertainment_carnival') {
      city.amenitiesBonusTurns = num(city.amenitiesBonusTurns) + 10;
      grantYield('culture', Math.round(scale * 0.1));
    } else if (grant === 'loyalty' || item.id === 'bread_and_circuses') {
      city.loyalty = clamp(num(city.loyalty, 100) + 10, 0, 100);
      tilesInRadius(game, city.q, city.r, 6).forEach(function (t) {
        var other = cityAt(game, t.q, t.r);
        if (other && other.owner !== city.owner) {
          other.loyalty = clamp(num(other.loyalty, 100) -
            Math.max(1, 6 - axialDistance(city.q, city.r, other.q, other.r)), 0, 100);
        }
      });
    } else if (grant === 'repair' || item.id === 'repair_city') {
      city.hp = city.maxHp;
      city.wallHp = city.maxWallHp;
      Object.keys(obj(city.districts)).forEach(function (type) {
        city.districts[type].pillaged = false;
      });
      arr(city.territory).forEach(function (idx) {
        var t = tileByIndex(game, idx);
        if (t) t.pillaged = false;
      });
    } else if (grant.indexOf('space') === 0 || item.id.indexOf('launch_') === 0 ||
               item.id === 'exoplanet_expedition' ||
               item.id === 'terrestrial_laser_station') {
      if (player) {
        if (!player.spaceProjects) player.spaceProjects = {};
        if (item.id === 'launch_earth_satellite') player.spaceProjects.satellite = true;
        if (item.id === 'launch_moon_landing') player.spaceProjects.moon = true;
        if (item.id === 'launch_mars_colony') player.spaceProjects.mars = true;
        if (item.id === 'exoplanet_expedition') {
          player.spaceProjects.exoplanet = true;
          player.spaceProjects.exoplanetSpeed = num(player.spaceProjects.exoplanetSpeed) + 1;
        }
        if (item.id === 'terrestrial_laser_station') {
          player.spaceProjects.laserStations = num(player.spaceProjects.laserStations) + 1;
          player.spaceProjects.exoplanetSpeed = num(player.spaceProjects.exoplanetSpeed) + 1;
        }
      }
      if (typeof civ.onSpaceProject === 'function') {
        try { civ.onSpaceProject(game, city, item.id); } catch (e) { /* 掛鉤 */ }
      }
    } else if (grant === 'climate' || item.id === 'carbon_recapture') {
      if (player) player.carbonRecaptured = num(player.carbonRecaptured) + 1;
      grantYield('science', Math.round(scale * 0.1));
    } else if (grant === 'nuclear' || item.id === 'manhattan_project') {
      if (player) player.nuclearWeapons = num(player.nuclearWeapons) + 1;
    } else {
      grantYield('gold', Math.round(scale * 0.15));
    }
    logEvent(game, 'project_complete',
      city.name + ' 完成計畫「' + defName(def, item.id) + '」', city);
    return result;
  }
  function completeProduction(game, city, item) {
    ensureCityShape(city);
    var result = { kind: item.kind, id: item.id };
    if (item.kind === 'unit') {
      var unit = spawnUnitForCity(game, city, item.id);
      result.unit = unit;
      if (item.id === 'settler') {
        city.projects.settlersBuilt = num(city.projects.settlersBuilt) + 1;
        var gov = governorEffects(city);
        if (!gov.settlerNoPopLoss && city.pop > 1) {
          city.pop -= 1;
          autoAssignTiles(game, city);
        }
      }
      if (item.id === 'builder') {
        city.projects.buildersBuilt = num(city.projects.buildersBuilt) + 1;
      }
      var uDef = dataById('UNITS', item.id, FALLBACK_UNITS);
      logEvent(game, 'unit_complete',
        city.name + ' 訓練完成「' + defName(uDef, item.id) + '」', city);
    } else if (item.kind === 'building') {
      if (!includes(city.buildings, item.id)) city.buildings.push(item.id);
      var bDef = dataById('BUILDINGS', item.id, FALLBACK_BUILDINGS);
      var districtType = defDistrict(bDef) || 'city_center';
      if (city.districts[districtType] &&
          !includes(arr(city.districts[districtType].buildings), item.id)) {
        if (!Array.isArray(city.districts[districtType].buildings)) {
          city.districts[districtType].buildings = [];
        }
        city.districts[districtType].buildings.push(item.id);
      }
      if (bDef && isNum(bDef.wallTier)) {
        city.walls = Math.max(num(city.walls), bDef.wallTier);
        city.maxWallHp = [0, 50, 100, 150][city.walls] || 50 * city.walls;
        city.wallHp = city.maxWallHp;
        city.maxHp = 200 + city.walls * 50;
        city.hp = Math.min(city.maxHp, num(city.hp, 200) + 50);
      }
      if (item.id === 'granary') city.food += 0;
      logEvent(game, 'building_complete',
        city.name + ' 建成「' + defName(bDef, item.id) + '」', city);
    } else if (item.kind === 'district') {
      var placement = (isNum(item.q) && isNum(item.r))
        ? { q: item.q, r: item.r } : findDistrictPlacement(game, city, item.id);
      if (!placement) {
        result.failed = true;
        result.reason = '無合法放置位置，生產力已轉為溢出';
        city.productionOverflow = num(city.productionOverflow) + item.cost * 0.5;
        return result;
      }
      city.districts[item.id] = {
        q: placement.q, r: placement.r, buildings: [], pillaged: false,
        builtTurn: num(game.turn, 1)
      };
      var dtile = tileAt(game, placement.q, placement.r);
      if (dtile) {
        dtile.district = item.id;
        dtile.improvement = null;
        dtile.feature = null;
        dtile.reservedDistrict = null;
        claimTile(game, city, dtile);
      }
      var dDef = dataById('DISTRICTS', item.id, FALLBACK_DISTRICTS);
      logEvent(game, 'district_complete',
        city.name + ' 建成區域「' + defName(dDef, item.id) + '」', city);
      autoAssignTiles(game, city);
    } else if (item.kind === 'wonder') {
      var wPlacement = (isNum(item.q) && isNum(item.r))
        ? { q: item.q, r: item.r } : findWonderPlacement(game, city, item.id);
      if (!wPlacement) {
        result.failed = true;
        result.reason = '無合法奇觀地塊，生產力已轉為溢出';
        city.productionOverflow = num(city.productionOverflow) + item.cost * 0.5;
        return result;
      }
      var wtile = tileAt(game, wPlacement.q, wPlacement.r);
      if (wtile) {
        wtile.wonder = item.id;
        wtile.improvement = null;
        wtile.reservedWonder = null;
        claimTile(game, city, wtile);
      }
      markWonderBuilt(game, item.id, city);
      if (!Array.isArray(city.wonders)) city.wonders = [];
      if (!includes(city.wonders, item.id)) city.wonders.push(item.id);
      var wDef = dataById('WONDERS', item.id, FALLBACK_WONDERS);
      logEvent(game, 'wonder_complete',
        city.name + ' 建成世界奇觀「' + defName(wDef, item.id) + '」！', city);
      if (typeof civ.onWonderBuilt === 'function') {
        try { civ.onWonderBuilt(game, city, item.id); } catch (e) { /* 掛鉤 */ }
      }
      autoAssignTiles(game, city);
    } else if (item.kind === 'project') {
      result.project = completeProject(game, city, item);
    }
    return result;
  }

  /* ============================== 邊界擴張 / 購買地塊 ============================== */

  function borderExpansionCost(city) {
    var expansions = num(city.borderExpansions);
    var territorySize = arr(city.territory).length;
    return Math.round(10 + expansions * 8 + Math.pow(expansions, 1.6) +
      Math.max(0, territorySize - 7) * 2);
  }
  function borderTileScore(game, city, tile) {
    var y = tileYields(game, tile, city);
    var score = y.food * 2 + y.prod * 2 + y.gold + y.science * 1.5 +
      y.culture * 1.5 + y.faith + y.tourism;
    var dist = axialDistance(city.q, city.r, tile.q, tile.r);
    score -= dist * 1.5;
    if (dist > 3) score -= 8;
    if (tile.resource) {
      var kind = resourceKind(tile.resource);
      score += kind === 'luxury' ? 8 : kind === 'strategic' ? 7 : 4;
    }
    if (tile.river) score += 2;
    if (isWaterTile(tile)) score -= 2;
    if (isMountainTile(tile)) score -= 4;
    if (tile.hills) score += 1;
    var feature = lower(tile.feature);
    if (feature === 'woods' || feature === 'forest') score += 1.5;
    if (feature === 'rainforest') score += 1;
    if (feature === 'oasis') score += 4;
    if (feature === 'geothermal_fissure') score += 3;
    score += Math.max(0, appealOf(game, tile)) * 0.5;
    var adjacentOwn = neighborsOf(game, tile.q, tile.r).filter(function (n) {
      return n.cityId === city.id;
    }).length;
    score += adjacentOwn * 0.5;
    return score;
  }
  function expandableTiles(game, city) {
    var seen = {};
    var out = [];
    arr(city.territory).forEach(function (idx) {
      var t = tileByIndex(game, idx);
      if (!t) return;
      neighborsOf(game, t.q, t.r).forEach(function (n) {
        var nIdx = tileIndex(game, n.q, n.r);
        if (seen[nIdx]) return;
        seen[nIdx] = 1;
        if (n.owner !== null && n.owner !== undefined) return;
        if (n.cityId !== null && n.cityId !== undefined) return;
        if (axialDistance(city.q, city.r, n.q, n.r) > 5) return;
        out.push({ tile: n, idx: nIdx, score: borderTileScore(game, city, n) });
      });
    });
    out.sort(function (a, b) { return b.score - a.score; });
    return out;
  }
  function expandBorders(game, city, opts) {
    ensureCityShape(city);
    opts = obj(opts);
    var candidates = expandableTiles(game, city);
    if (!candidates.length) return fail('周邊已無可擴張的無主地塊');
    var cost = borderExpansionCost(city);
    if (!opts.free && num(city.borderCulture) < cost && !opts.force) {
      return fail('文化不足以擴張邊界（需要 ' + cost + '，目前 ' +
        Math.floor(num(city.borderCulture)) + '）',
        { cost: cost, candidates: candidates.slice(0, 5) });
    }
    var chosen = candidates[0];
    if (isNum(opts.q) && isNum(opts.r)) {
      var match = candidates.filter(function (c) {
        return c.tile.q === opts.q && c.tile.r === opts.r;
      })[0];
      if (!match) return fail('指定地塊不可擴張取得');
      chosen = match;
    }
    if (!opts.free) city.borderCulture = Math.max(0, num(city.borderCulture) - cost);
    city.borderExpansions = num(city.borderExpansions) + 1;
    claimTile(game, city, chosen.tile);
    logEvent(game, 'border_expansion',
      city.name + ' 邊界擴張，取得 (' + chosen.tile.q + ',' + chosen.tile.r + ')' +
      (chosen.tile.resource ? '（' + resourceName(chosen.tile.resource) + '）' : ''), city);
    autoAssignTiles(game, city);
    return { ok: true, tile: chosen.tile, tileIdx: chosen.idx, cost: cost,
      score: chosen.score };
  }
  function buyTileCost(game, city, tile) {
    var dist = axialDistance(city.q, city.r, tile.q, tile.r);
    var base = 50 + Math.max(0, dist - 1) * 25 +
      Math.max(0, arr(city.territory).length - 7) * 5;
    if (tile.resource) {
      base += resourceKind(tile.resource) === 'luxury' ? 30 : 20;
    }
    var mod = cityModifiers(game, city);
    base *= (1 - clamp(mod.tilePurchaseDiscountPct, 0, 80) / 100);
    var player = playerById(game, city.owner);
    if (player && playerHasCivic(player, 'urbanization')) base *= 0.9;
    return Math.max(10, Math.round(base * gameSpeedFactor(game)));
  }
  function buyTile(game, city, q, r) {
    ensureCityShape(city);
    var tile = tileAt(game, q, r);
    if (!tile) return fail('目標格超出地圖範圍');
    if (tile.owner !== null && tile.owner !== undefined) {
      return fail('該格已有擁有者');
    }
    var dist = axialDistance(city.q, city.r, q, r);
    if (dist > 3) return fail('只能購買市中心 3 格內的土地');
    var adjacent = neighborsOf(game, q, r).some(function (n) {
      return n.cityId === city.id;
    });
    if (!adjacent) return fail('只能購買與現有領土相鄰的土地');
    var cost = buyTileCost(game, city, tile);
    var player = playerById(game, city.owner);
    if (!player) return fail('找不到城市擁有者');
    if (num(player.gold) < cost) {
      return fail('金幣不足（需要 ' + cost + '，目前 ' + Math.floor(num(player.gold)) + '）',
        { cost: cost });
    }
    player.gold -= cost;
    claimTile(game, city, tile);
    city.borderExpansions = num(city.borderExpansions) + 1;
    logEvent(game, 'buy_tile',
      city.name + ' 以 ' + cost + ' 金幣購買土地 (' + q + ',' + r + ')', city);
    autoAssignTiles(game, city);
    return { ok: true, tile: tile, tileIdx: tileIndex(game, q, r), cost: cost };
  }
  function transferTerritory(game, city, newOwner) {
    arr(city.territory).forEach(function (idx) {
      var t = tileByIndex(game, idx);
      if (t && t.cityId === city.id) t.owner = newOwner;
    });
  }
  function releaseTerritory(game, city) {
    arr(city.territory).forEach(function (idx) {
      var t = tileByIndex(game, idx);
      if (t && t.cityId === city.id) releaseTile(game, t);
    });
    city.territory = [];
  }

  /* ============================== 城市防禦與攻防 ============================== */

  function garrisonUnit(game, city) {
    var units = unitsAt(game, city.q, city.r).filter(function (u) {
      return u.owner === city.owner && num(u.strength) > 0;
    });
    if (!units.length) {
      units = arr(game.units).filter(function (u) {
        return u && u.owner === city.owner && u.q === city.q && u.r === city.r;
      });
    }
    units.sort(function (a, b) { return num(b.strength) - num(a.strength); });
    return units[0] || null;
  }
  function cityDefenseStrength(game, city) {
    ensureCityShape(city);
    var player = playerById(game, city.owner);
    var base = 10 + Math.floor(city.pop * 0.5);
    var walls = wallTierOf(city);
    var wallBonus = [0, 3, 6, 9][walls] || walls * 3;
    var center = tileAt(game, city.q, city.r);
    var terrainBonus = 0;
    if (center && center.hills) terrainBonus += 3;
    if (center && (lower(center.feature) === 'woods' ||
        lower(center.feature) === 'forest')) terrainBonus += 2;
    var garrison = garrisonUnit(game, city);
    var garrisonBonus = garrison ? Math.floor(num(garrison.strength) * 0.5) : 0;
    var mod = cityModifiers(game, city);
    var techBonus = 0;
    if (player) {
      if (playerHasTech(player, 'masonry')) techBonus += 2;
      if (playerHasTech(player, 'castles')) techBonus += 3;
      if (playerHasTech(player, 'steel')) techBonus += 5;
      if (playerHasTech(player, 'advanced_ballistics')) techBonus += 8;
    }
    var capitalBonus = city.isCapital ? 3 : 0;
    var hpFactor = city.maxHp > 0 ? clamp(city.hp / city.maxHp, 0.3, 1) : 1;
    var total = (base + wallBonus + terrainBonus + garrisonBonus +
      mod.defenseStrength + techBonus + capitalBonus) * (0.7 + 0.3 * hpFactor);
    return {
      strength: Math.round(total),
      base: base, wallBonus: wallBonus, walls: walls,
      terrainBonus: terrainBonus, garrisonBonus: garrisonBonus,
      garrison: garrison, modifierBonus: mod.defenseStrength,
      techBonus: techBonus, capitalBonus: capitalBonus,
      hp: city.hp, maxHp: city.maxHp, wallHp: num(city.wallHp),
      maxWallHp: num(city.maxWallHp)
    };
  }
  function isBesieged(game, city) {
    var enemyAdjacent = 0;
    var friendlyAdjacent = 0;
    neighborsOf(game, city.q, city.r).forEach(function (t) {
      unitsAt(game, t.q, t.r).forEach(function (u) {
        if (num(u.strength) <= 0) return;
        if (u.owner === city.owner) friendlyAdjacent++;
        else enemyAdjacent++;
      });
    });
    return {
      besieged: enemyAdjacent >= 3 && friendlyAdjacent === 0,
      enemyAdjacent: enemyAdjacent, friendlyAdjacent: friendlyAdjacent
    };
  }
  function damageCity(game, city, amount, attacker) {
    ensureCityShape(city);
    var remaining = Math.max(0, num(amount));
    var wallDamage = 0;
    if (num(city.wallHp) > 0) {
      wallDamage = Math.min(city.wallHp, remaining);
      city.wallHp -= wallDamage;
      remaining -= wallDamage;
    }
    var hpDamage = Math.min(Math.max(0, city.hp - 1), remaining);
    /* 城市血量最低保留 1，須由近戰單位攻陷 */
    if (attacker && attacker.meleeCapture) hpDamage = Math.min(city.hp, remaining);
    city.hp -= hpDamage;
    city.lastAttackedTurn = num(game.turn, 1);
    return {
      ok: true, wallDamage: wallDamage, hpDamage: hpDamage,
      hp: city.hp, wallHp: num(city.wallHp),
      capturable: city.hp <= 1
    };
  }
  function healCity(game, city, amount) {
    ensureCityShape(city);
    var before = city.hp;
    city.hp = clamp(city.hp + num(amount), 0, city.maxHp);
    if (num(city.maxWallHp) > 0) {
      city.wallHp = clamp(num(city.wallHp) + num(amount) * 0.5, 0, city.maxWallHp);
    }
    return { ok: true, healed: city.hp - before, hp: city.hp };
  }
  function cityRangedStrike(game, city, target) {
    ensureCityShape(city);
    var walls = wallTierOf(city);
    if (walls <= 0) return fail('城市需要城牆才能進行遠程攻擊');
    if (city.lastRangedStrikeTurn === num(game.turn, 1)) {
      return fail('本回合已進行過遠程攻擊');
    }
    if (!target || !isNum(target.q) || !isNum(target.r)) {
      return fail('缺少攻擊目標');
    }
    var dist = axialDistance(city.q, city.r, target.q, target.r);
    var range = walls >= 3 ? 3 : 2;
    if (dist > range) return fail('目標超出射程（射程 ' + range + ' 格）');
    if (target.owner === city.owner) return fail('不能攻擊友軍');
    var defense = cityDefenseStrength(game, city);
    var mod = cityModifiers(game, city);
    var attackStrength = defense.strength + mod.rangedStrikeStrength;
    var targetStrength;
    var isCityTarget = !!(target.pop && target.territory);
    if (isCityTarget) {
      targetStrength = cityDefenseStrength(game, target).strength;
    } else {
      targetStrength = num(target.strength, 10);
      var tTile = tileAt(game, target.q, target.r);
      if (tTile && tTile.hills) targetStrength += 3;
      if (target.fortified) targetStrength += 3;
    }
    var diff = attackStrength - targetStrength;
    var baseDamage = 30 * Math.exp(diff * 0.04);
    var variance = 0.8 + nextRandom(game) * 0.4;
    var damage = Math.max(1, Math.round(baseDamage * variance));
    city.lastRangedStrikeTurn = num(game.turn, 1);
    var result;
    if (isCityTarget) {
      result = damageCity(game, target, damage, { ranged: true });
      logEvent(game, 'city_ranged_strike',
        city.name + ' 砲擊 ' + target.name + '，造成 ' + damage + ' 傷害', city);
      return { ok: true, damage: damage, attackStrength: attackStrength,
        targetStrength: targetStrength, targetHp: target.hp, detail: result };
    }
    target.hp = num(target.hp, 100) - damage;
    var killed = target.hp <= 0;
    if (killed) {
      game.units = arr(game.units).filter(function (u) { return u !== target; });
    }
    logEvent(game, 'city_ranged_strike',
      city.name + ' 射擊敵軍，造成 ' + damage + ' 傷害' + (killed ? '並將其消滅' : ''),
      city);
    return { ok: true, damage: damage, attackStrength: attackStrength,
      targetStrength: targetStrength, targetHp: Math.max(0, target.hp),
      killed: killed };
  }

  /* ============================== 攻陷 / 焚毀 / 忠誠 ============================== */

  function moveCapital(game, player, excludeCityId) {
    if (!player) return null;
    var candidates = citiesOfPlayer(game, player.id).filter(function (c) {
      return c.id !== excludeCityId;
    });
    candidates.sort(function (a, b) {
      if (b.pop !== a.pop) return b.pop - a.pop;
      return a.foundedTurn - b.foundedTurn;
    });
    arr(game.cities).forEach(function (c) {
      if (c.owner === player.id) c.isCapital = false;
    });
    if (!candidates.length) {
      player.capitalCityId = null;
      return null;
    }
    var newCapital = candidates[0];
    newCapital.isCapital = true;
    player.capitalCityId = newCapital.id;
    if (!includes(newCapital.buildings, 'palace')) {
      newCapital.buildings.push('palace');
      if (newCapital.districts.city_center &&
          !includes(arr(newCapital.districts.city_center.buildings), 'palace')) {
        newCapital.districts.city_center.buildings.push('palace');
      }
    }
    logEvent(game, 'capital_moved',
      '首都遷移至「' + newCapital.name + '」', newCapital, player.id);
    return newCapital;
  }
  function captureCity(game, city, newOwner, opts) {
    ensureCityShape(city);
    opts = obj(opts);
    var oldOwner = city.owner;
    if (newOwner === oldOwner && !opts.liberate) {
      return fail('城市已屬於該玩家');
    }
    if (opts.raze) {
      if (city.isCapital && !opts.force) {
        return fail('首都不能焚毀');
      }
      return razeCity(game, city, newOwner);
    }
    var targetOwner = opts.liberate
      ? (city.originalOwner !== undefined ? city.originalOwner : newOwner)
      : newOwner;
    var wasCapital = city.isCapital;
    var oldPlayer = playerById(game, oldOwner);
    var newPlayer = playerById(game, targetOwner);
    /* 駐軍與市內單位：原擁有者單位被驅逐/消滅 */
    game.units = arr(game.units).filter(function (u) {
      if (u && u.q === city.q && u.r === city.r && u.owner === oldOwner) {
        if (num(u.strength) > 0) return false;
        var spot = ringTiles(game, city.q, city.r, 2).filter(function (t) {
          return !isWaterTile(t) && !isMountainTile(t);
        })[0];
        if (spot) { u.q = spot.q; u.r = spot.r; return true; }
        return false;
      }
      return true;
    });
    /* 建築損毀：城牆移除、部分建築被毀、區域被掠奪 */
    city.buildings = arr(city.buildings).filter(function (bid) {
      if (bid === 'ancient_walls' || bid === 'medieval_walls' ||
          bid === 'renaissance_walls' || bid === 'palace') return false;
      if (bid === 'monument' || bid === 'granary') return true;
      return nextRandom(game) > 0.25;
    });
    Object.keys(obj(city.districts)).forEach(function (type) {
      if (type === 'city_center') {
        city.districts[type].buildings = arr(city.districts[type].buildings)
          .filter(function (b) { return includes(city.buildings, b); });
        return;
      }
      city.districts[type].pillaged = nextRandom(game) > 0.4;
      city.districts[type].buildings = arr(city.districts[type].buildings)
        .filter(function (b) { return includes(city.buildings, b); });
    });
    city.walls = 0;
    city.wallHp = 0;
    city.maxWallHp = 0;
    city.maxHp = 200;
    city.hp = Math.max(50, Math.floor(city.maxHp * 0.5));
    if (city.pop > 1) city.pop -= 1;
    city.owner = targetOwner;
    city.isFreeCity = targetOwner === -1;
    city.occupied = !opts.liberate && !opts.ceded &&
      city.originalOwner !== targetOwner;
    city.loyalty = opts.liberate ? 100 : 25;
    city.productionQueue = [];
    city.tradeRoutes = [];
    city.governor = null;
    city.capturedTurn = num(game.turn, 1);
    city.isCapital = false;
    transferTerritory(game, city, targetOwner);
    if (wasCapital && oldPlayer) moveCapital(game, oldPlayer, city.id);
    if (opts.liberate && newPlayer &&
        (!newPlayer.capitalCityId || !cityById(game, newPlayer.capitalCityId))) {
      city.isCapital = true;
      newPlayer.capitalCityId = city.id;
      if (!includes(city.buildings, 'palace')) city.buildings.push('palace');
    }
    autoAssignTiles(game, city);
    var info = cityGrowthInfo(game, city);
    city.housing = info.housing;
    city.amenities = info.amenities;
    logEvent(game, opts.liberate ? 'city_liberated' : 'city_captured',
      '「' + city.name + '」' + (opts.liberate ? '被解放' : '被攻陷') +
      (wasCapital ? '（原首都）' : ''), city, targetOwner);
    if (typeof civ.onCityCaptured === 'function') {
      try { civ.onCityCaptured(game, city, oldOwner, targetOwner); } catch (e) { /* 掛鉤 */ }
    }
    return city;
  }
  function razeCity(game, city, byPlayer) {
    ensureCityShape(city);
    if (city.isCapital && !(byPlayer !== undefined && byPlayer !== city.owner)) {
      /* 自行焚毀首都仍禁止；攻陷焚毀由 captureCity 檢查 */
    }
    var owner = city.owner;
    var player = playerById(game, owner);
    var wasCapital = city.isCapital;
    var name = city.name;
    releaseTerritory(game, city);
    var center = tileAt(game, city.q, city.r);
    if (center) {
      center.district = null;
      center.improvement = 'ruins';
    }
    Object.keys(obj(city.districts)).forEach(function (type) {
      var d = city.districts[type];
      var t = tileAt(game, d.q, d.r);
      if (t && t.district === type) t.district = null;
    });
    game.cities = arr(game.cities).filter(function (c) { return c.id !== city.id; });
    game.units = arr(game.units).filter(function (u) {
      return !(u && u.q === city.q && u.r === city.r && u.owner === owner);
    });
    if (wasCapital && player) moveCapital(game, player, city.id);
    logEvent(game, 'city_razed', '「' + name + '」已被焚毀', null, byPlayer);
    return { ok: true, razed: true, name: name, wasCapital: wasCapital };
  }
  function loyaltyPressure(game, city) {
    ensureCityShape(city);
    var ownPressure = 0;
    var foreignPressure = 0;
    var details = [];
    arr(game.cities).forEach(function (other) {
      if (!other || other.id === city.id) return;
      var dist = axialDistance(city.q, city.r, other.q, other.r);
      if (dist > 9) return;
      var ageFactor = 1;
      var pressure = other.pop * Math.max(0, 10 - dist) / 10 * ageFactor;
      if (other.isCapital) pressure *= 1.5;
      if (other.owner === city.owner) ownPressure += pressure;
      else foreignPressure += pressure;
      if (pressure >= 1) {
        details.push({ city: other.name, owner: other.owner,
          distance: dist, pressure: round2(pressure) });
      }
    });
    var ownBase = city.pop * 1.0;
    ownPressure += ownBase;
    var mod = cityModifiers(game, city);
    var governorBonus = city.governor ? 8 : 0;
    var amen = amenitiesBreakdown(game, city);
    var amenDiff = amen.total - amenitiesNeeded(city.pop);
    var amenBonus = amenDiff >= 1 ? 3 : amenDiff === 0 ? 1 : amenDiff * 2;
    var occupationPenalty = city.occupied ? -5 : 0;
    var religionBonus = 0;
    var player = playerById(game, city.owner);
    if (player && player.religion && city.majorityReligion === player.religion) {
      religionBonus = 3;
    } else if (player && player.religion && city.majorityReligion &&
               city.majorityReligion !== player.religion) {
      religionBonus = -3;
    }
    var capitalBonus = city.isCapital ? 5 : 0;
    var net = (ownPressure - foreignPressure) * 0.6 + mod.loyalty +
      governorBonus + amenBonus + occupationPenalty + religionBonus + capitalBonus;
    return {
      ownPressure: round2(ownPressure), foreignPressure: round2(foreignPressure),
      governorBonus: governorBonus, amenitiesBonus: amenBonus,
      occupationPenalty: occupationPenalty, religionBonus: religionBonus,
      capitalBonus: capitalBonus, modifierBonus: mod.loyalty,
      netPerTurn: round2(clamp(net, -20, 20)), details: details
    };
  }
  function loyaltyTurn(game, city) {
    ensureCityShape(city);
    if (city.isCapital && !city.occupied) {
      city.loyalty = 100;
      return { ok: true, loyalty: 100, flipped: false, netPerTurn: 0 };
    }
    var pressure = loyaltyPressure(game, city);
    var before = num(city.loyalty, 100);
    city.loyalty = clamp(before + pressure.netPerTurn, 0, 100);
    var flipped = false;
    var flipTarget = null;
    if (city.loyalty <= 0) {
      /* 找出壓力最大的外國玩家；無則成為自由城市 */
      var byOwner = {};
      arr(game.cities).forEach(function (other) {
        if (!other || other.owner === city.owner) return;
        var dist = axialDistance(city.q, city.r, other.q, other.r);
        if (dist > 9) return;
        byOwner[other.owner] = num(byOwner[other.owner]) +
          other.pop * Math.max(0, 10 - dist) / 10;
      });
      var bestOwner = null, bestVal = 0;
      Object.keys(byOwner).forEach(function (pid) {
        if (byOwner[pid] > bestVal) { bestVal = byOwner[pid]; bestOwner = pid; }
      });
      if (city.isFreeCity && bestOwner !== null && bestVal >= city.pop) {
        flipTarget = isNum(Number(bestOwner)) ? Number(bestOwner) : bestOwner;
        captureCity(game, city, flipTarget, { ceded: true });
        city.loyalty = 50;
        flipped = true;
        logEvent(game, 'loyalty_flip',
          '自由城市「' + city.name + '」加入了新的文明', city, flipTarget);
      } else if (!city.isFreeCity) {
        var oldOwner = city.owner;
        city.owner = -1;
        city.isFreeCity = true;
        city.occupied = false;
        city.loyalty = 100;
        city.governor = null;
        city.productionQueue = [];
        transferTerritory(game, city, -1);
        var oldPlayer = playerById(game, oldOwner);
        if (city.isCapital && oldPlayer) {
          city.isCapital = false;
          moveCapital(game, oldPlayer, city.id);
        }
        flipped = true;
        flipTarget = -1;
        logEvent(game, 'loyalty_flip',
          '「' + city.name + '」忠誠崩潰，成為自由城市', city, oldOwner);
        if (typeof civ.onCityFlipped === 'function') {
          try { civ.onCityFlipped(game, city, oldOwner); } catch (e) { /* 掛鉤 */ }
        }
      }
    }
    return {
      ok: true, loyaltyBefore: before, loyalty: city.loyalty,
      netPerTurn: pressure.netPerTurn, pressure: pressure,
      flipped: flipped, flipTarget: flipTarget
    };
  }

  /* ============================== 貿易路線 ============================== */

  function tradeRouteCapacity(game, player) {
    if (!player) return 0;
    var capacity = 1;
    citiesOfPlayer(game, player.id).forEach(function (c) {
      if (hasDistrict(c, 'commercial_hub')) capacity += 1;
      if (hasDistrict(c, 'harbor')) capacity += 1;
      if (hasDistrict(c, 'government_plaza')) capacity += 0;
    });
    if (playerHasCivic(player, 'foreign_trade')) capacity += 0;
    if (lower(player.government) === 'merchant_republic') capacity += 2;
    if (playerHasCivic(player, 'mercantilism')) capacity += 1;
    if (isNum(player.tradeRouteCapacityBonus)) capacity += player.tradeRouteCapacityBonus;
    return capacity;
  }
  function tradeRoutesUsed(game, player) {
    if (!player) return 0;
    return citiesOfPlayer(game, player.id).reduce(function (s, c) {
      return s + arr(c.tradeRoutes).filter(function (r) { return !r.plundered; }).length;
    }, 0);
  }
  function tradeRange(game, city) {
    var range = 15;
    if (hasDistrict(city, 'harbor')) range = 30;
    var player = playerById(game, city.owner);
    if (player && playerHasTech(player, 'cartography')) range += 5;
    if (player && playerHasCivic(player, 'merchant_republic')) range += 5;
    return range;
  }
  function availableTradeRoutes(game, city, opts) {
    ensureCityShape(city);
    opts = obj(opts);
    var range = tradeRange(game, city);
    var player = playerById(game, city.owner);
    var capacity = tradeRouteCapacity(game, player);
    var used = tradeRoutesUsed(game, player);
    var existing = {};
    arr(city.tradeRoutes).forEach(function (r) {
      existing[r.toCityId || r.destCityId] = 1;
    });
    var out = [];
    arr(game.cities).forEach(function (dest) {
      if (!dest || dest.id === city.id) return;
      var dist = axialDistance(city.q, city.r, dest.q, dest.r);
      if (dist > range && !opts.ignoreRange) return;
      var domestic = dest.owner === city.owner;
      var atWar = false;
      if (player && Array.isArray(player.atWarWith)) {
        atWar = includes(player.atWarWith, dest.owner);
      }
      if (game.diplomacy && typeof game.diplomacy === 'object') {
        var key = city.owner + ':' + dest.owner;
        var rel = game.diplomacy[key] || game.diplomacy[dest.owner + ':' + city.owner];
        if (rel && (rel === 'war' || rel.state === 'war')) atWar = true;
      }
      var route = {
        fromCityId: city.id, toCityId: dest.id, destCityId: dest.id,
        domestic: domestic, distance: dist
      };
      var yields = tradeRouteYields(game, city, route);
      var locked = null;
      if (atWar) locked = '與對方交戰中';
      else if (existing[dest.id]) locked = '已有通往此城市的路線';
      else if (used >= capacity) locked = '貿易路線容量不足（' + used + '/' + capacity + '）';
      else if (dist > range) locked = '超出貿易範圍';
      out.push({
        fromCity: city, toCity: dest, toCityId: dest.id,
        destinationName: dest.name, domestic: domestic,
        distance: dist, yields: yields, locked: !!locked, reason: locked,
        duration: tradeRouteDuration(dist),
        summary: (domestic ? '國內' : '國際') + '路線 → ' + dest.name +
          '（距離 ' + dist + '）：' + yieldText(yields)
      });
    });
    out.sort(function (a, b) {
      function val(r) {
        return r.yields.food + r.yields.prod * 1.2 + r.yields.gold +
          r.yields.science * 1.5 + r.yields.culture * 1.5 + r.yields.faith;
      }
      return val(b) - val(a);
    });
    return out;
  }
  function tradeRouteDuration(distance) {
    return clamp(Math.ceil(distance / 2) + 10, 10, 40);
  }
  function startTradeRoute(game, city, destCity, opts) {
    ensureCityShape(city);
    opts = obj(opts);
    var dest = (destCity && typeof destCity === 'object')
      ? destCity : cityById(game, destCity);
    if (!dest) return fail('找不到目的地城市');
    if (dest.id === city.id) return fail('不能與自己建立貿易路線');
    var player = playerById(game, city.owner);
    var capacity = tradeRouteCapacity(game, player);
    var used = tradeRoutesUsed(game, player);
    if (used >= capacity && !opts.force) {
      return fail('貿易路線容量不足（' + used + '/' + capacity + '）');
    }
    var dist = axialDistance(city.q, city.r, dest.q, dest.r);
    if (dist > tradeRange(game, city) && !opts.force) {
      return fail('目的地超出貿易範圍（' + dist + ' > ' + tradeRange(game, city) + '）');
    }
    var duplicate = arr(city.tradeRoutes).some(function (r) {
      return (r.toCityId || r.destCityId) === dest.id && !r.plundered;
    });
    if (duplicate) return fail('已有通往此城市的貿易路線');
    var route = {
      ok: true,
      id: nextId(game, 'tradeRoute'),
      fromCityId: city.id, toCityId: dest.id, destCityId: dest.id,
      owner: city.owner, domestic: dest.owner === city.owner,
      distance: dist,
      duration: tradeRouteDuration(dist),
      turnsRemaining: tradeRouteDuration(dist),
      startedTurn: num(game.turn, 1),
      plundered: false,
      traderUnitId: null,
      alliance: !!opts.alliance,
      sameReligion: !!(city.majorityReligion &&
        city.majorityReligion === dest.majorityReligion)
    };
    route.yields = tradeRouteYields(game, city, route);
    if (opts.physical) {
      var trader = spawnUnitForCity(game, city, 'trader');
      if (trader) {
        trader.tradeRouteId = route.id;
        trader.destinationCityId = dest.id;
        route.traderUnitId = trader.id;
      }
    }
    city.tradeRoutes.push(route);
    if (Array.isArray(game.tradeRoutes)) game.tradeRoutes.push(route);
    /* 貿易站 */
    if (!dest.tradingPost) dest.tradingPost = {};
    dest.tradingPost[city.owner] = true;
    logEvent(game, 'trade_route_started',
      city.name + ' 建立貿易路線 → ' + dest.name + '（' +
      yieldText(route.yields) + '）', city);
    return route;
  }
  function endTradeRoute(game, city, routeId, reason) {
    ensureCityShape(city);
    var route = arr(city.tradeRoutes).filter(function (r) {
      return r.id === routeId;
    })[0];
    if (!route) return fail('找不到貿易路線');
    city.tradeRoutes = city.tradeRoutes.filter(function (r) { return r.id !== routeId; });
    if (Array.isArray(game.tradeRoutes)) {
      game.tradeRoutes = game.tradeRoutes.filter(function (r) { return r.id !== routeId; });
    }
    if (route.traderUnitId !== null && route.traderUnitId !== undefined) {
      game.units = arr(game.units).filter(function (u) {
        return u.id !== route.traderUnitId;
      });
    }
    logEvent(game, 'trade_route_ended',
      city.name + ' 的貿易路線結束' + (reason ? '（' + reason + '）' : ''), city);
    return { ok: true, route: route };
  }
  function plunderTradeRoute(game, city, routeId, byPlayer) {
    ensureCityShape(city);
    var route = arr(city.tradeRoutes).filter(function (r) {
      return r.id === routeId;
    })[0];
    if (!route) return fail('找不到貿易路線');
    var yields = tradeRouteYields(game, city, route);
    var reward = Math.round(50 + yields.gold * 10 + route.distance * 2);
    var plunderer = playerById(game, byPlayer);
    if (plunderer) plunderer.gold = num(plunderer.gold) + reward;
    route.plundered = true;
    endTradeRoute(game, city, routeId, '被掠奪');
    logEvent(game, 'trade_route_plundered',
      city.name + ' 的貿易路線被掠奪，掠奪者獲得 ' + reward + ' 金幣',
      city, byPlayer);
    return { ok: true, reward: reward, route: route };
  }
  function tradeRoutesTurn(game, city) {
    ensureCityShape(city);
    var events = [];
    arr(city.tradeRoutes).slice().forEach(function (route) {
      if (route.plundered) return;
      route.turnsRemaining = num(route.turnsRemaining, route.duration) - 1;
      var dest = cityById(game, route.toCityId || route.destCityId);
      if (!dest || dest.owner === -1 && !route.domestic) {
        endTradeRoute(game, city, route.id, '目的地城市不存在');
        events.push({ type: 'ended', route: route, reason: '目的地不存在' });
        return;
      }
      if (route.turnsRemaining <= 0) {
        if (route.autoRenew === false) {
          endTradeRoute(game, city, route.id, '期滿');
          events.push({ type: 'completed', route: route });
        } else {
          route.turnsRemaining = route.duration;
          route.renewals = num(route.renewals) + 1;
          route.yields = tradeRouteYields(game, city, route);
          events.push({ type: 'renewed', route: route });
          logEvent(game, 'trade_route_renewed',
            city.name + ' → ' + dest.name + ' 貿易路線續期', city);
        }
      }
    });
    return events;
  }

  /* ============================== 總督 ============================== */

  function availableGovernors(game, player) {
    var defs = dataList('GOVERNORS', GOVERNORS);
    var assigned = {};
    arr(game && game.cities).forEach(function (c) {
      if (c.governor && c.owner === (player && player.id)) {
        assigned[c.governor.type || c.governor.id] = c.name;
      }
    });
    return defs.map(function (def) {
      return {
        id: def.id, name: defName(def, def.id), title: def.title || '',
        focus: def.focus || '', base: def.base || {},
        promotions: arr(def.promotions),
        assignedTo: assigned[def.id] || null,
        available: !assigned[def.id]
      };
    });
  }
  function assignGovernor(game, city, governorType, opts) {
    ensureCityShape(city);
    opts = obj(opts);
    var def = governorDef(governorType);
    if (!def) return fail('未知總督：' + governorType);
    var player = playerById(game, city.owner);
    var elsewhere = arr(game.cities).filter(function (c) {
      return c.id !== city.id && c.owner === city.owner && c.governor &&
        (c.governor.type || c.governor.id) === governorType;
    })[0];
    if (elsewhere && !opts.force) {
      return fail(defName(def, governorType) + ' 已派駐於「' + elsewhere.name + '」');
    }
    var existing = city.governor;
    var promotions = (existing &&
      (existing.type || existing.id) === governorType)
      ? arr(existing.promotions) : arr(opts.promotions);
    city.governor = {
      type: governorType, id: governorType,
      name: defName(def, governorType),
      promotions: promotions.slice(),
      assignedTurn: num(game.turn, 1),
      establishedTurn: opts.instant ? 0 : 5,
      established: !!opts.instant
    };
    if (player && !player.governors) player.governors = {};
    if (player) player.governors[governorType] = city.id;
    logEvent(game, 'governor_assigned',
      defName(def, governorType) + ' 派駐至「' + city.name + '」' +
      (opts.instant ? '' : '（5 回合後完全就任，忠誠加成立即生效）'), city);
    return { ok: true, governor: city.governor };
  }
  function recallGovernor(game, city) {
    ensureCityShape(city);
    if (!city.governor) return fail('此城市沒有總督');
    var name = city.governor.name || city.governor.type;
    var player = playerById(game, city.owner);
    if (player && player.governors) delete player.governors[city.governor.type];
    city.governor = null;
    logEvent(game, 'governor_recalled', name + ' 已從「' + city.name + '」召回', city);
    return { ok: true };
  }
  function promoteGovernor(game, city, promotionId) {
    ensureCityShape(city);
    if (!city.governor) return fail('此城市沒有總督');
    var def = governorDef(city.governor.type || city.governor.id);
    if (!def) return fail('未知總督');
    var promo = arr(def.promotions).filter(function (p) {
      return p.id === promotionId;
    })[0];
    if (!promo) return fail('未知晉升：' + promotionId);
    if (includes(arr(city.governor.promotions), promotionId)) {
      return fail('已取得此晉升');
    }
    var player = playerById(game, city.owner);
    var titles = player ? num(player.governorTitles, num(player.governorTitleCount)) : 0;
    if (player && titles <= 0 && !player.freeGovernorPromotions) {
      return fail('沒有可用的總督頭銜');
    }
    if (promo.tier > 1) {
      var lowerTier = arr(def.promotions).filter(function (p) {
        return p.tier === promo.tier - 1 &&
          includes(arr(city.governor.promotions), p.id);
      });
      if (!lowerTier.length) {
        return fail('需要先取得第 ' + (promo.tier - 1) + ' 階晉升');
      }
    }
    if (player && isNum(player.governorTitles)) player.governorTitles -= 1;
    city.governor.promotions.push(promotionId);
    logEvent(game, 'governor_promoted',
      defName(def, def.id) + ' 取得晉升「' + promo.name + '」', city);
    return { ok: true, promotion: promo, governor: city.governor };
  }
  function governorTurn(game, city) {
    if (!city || !city.governor) return null;
    var g = city.governor;
    if (isNum(g.establishedTurn) && g.establishedTurn > 0) {
      g.establishedTurn -= 1;
      if (g.establishedTurn <= 0) {
        g.established = true;
        logEvent(game, 'governor_established',
          (g.name || g.type) + ' 已在「' + city.name + '」完全就任', city);
        return { established: true };
      }
    }
    return { established: !!g.established, turnsRemaining: g.establishedTurn };
  }

  /* ============================== 偉人點數 ============================== */

  var GREAT_PEOPLE_ZH = {
    scientist: '大科學家', prophet: '大預言家', writer: '大作家',
    artist: '大藝術家', musician: '大音樂家', merchant: '大商人',
    admiral: '大海軍上將', engineer: '大工程師', general: '大將軍'
  };
  var DISTRICT_GREAT_PEOPLE = {
    campus: { scientist: 1 }, holy_site: { prophet: 1 },
    theater_square: { writer: 1, artist: 1, musician: 1 },
    commercial_hub: { merchant: 1 }, harbor: { admiral: 1 },
    industrial_zone: { engineer: 1 }, encampment: { general: 1 }
  };
  function cityGreatPeoplePoints(game, city) {
    ensureCityShape(city);
    var out = {};
    var details = [];
    function add(points, why) {
      if (!points) return;
      Object.keys(points).forEach(function (type) {
        out[type] = num(out[type]) + num(points[type]);
      });
      details.push(why);
    }
    Object.keys(obj(city.districts)).forEach(function (type) {
      if (type === 'city_center') return;
      if (city.districts[type].pillaged) return;
      var def = dataById('DISTRICTS', type, FALLBACK_DISTRICTS);
      var points = (def && def.greatPeople) || DISTRICT_GREAT_PEOPLE[type];
      if (points) add(points, defName(def, type));
      var adj = districtAdjacency(game, city, type, districtTile(game, city, type));
      var adjTotal = 0;
      YIELD_KEYS.forEach(function (k) { adjTotal += adj.yields[k]; });
      if (adjTotal >= 4 && points) {
        var bonus = {};
        Object.keys(points).forEach(function (t) { bonus[t] = 1; });
        add(bonus, defName(def, type) + '高相鄰加成');
      }
    });
    unique(arr(city.buildings)).forEach(function (bid) {
      var def = dataById('BUILDINGS', bid, FALLBACK_BUILDINGS);
      if (def && def.greatPeople) add(def.greatPeople, defName(def, bid));
    });
    arr(city.territory).forEach(function (idx) {
      var t = tileByIndex(game, idx);
      if (!t || !t.wonder) return;
      var def = dataById('WONDERS', t.wonder, FALLBACK_WONDERS);
      if (def && def.greatPeople) add(def.greatPeople, defName(def, t.wonder));
      if (t.wonder === 'oracle') {
        Object.keys(out).forEach(function (type) { out[type] *= 2; });
        details.push('神諭所：偉人點數翻倍');
      }
    });
    var mod = cityModifiers(game, city);
    if (mod.greatPeoplePct) {
      Object.keys(out).forEach(function (type) {
        out[type] *= (1 + mod.greatPeoplePct / 100);
      });
      details.push('政策/總督偉人加成 +' + mod.greatPeoplePct + '%');
    }
    Object.keys(out).forEach(function (type) { out[type] = round2(out[type]); });
    return { points: out, details: details };
  }
  function addGreatPeoplePoints(game, city, points) {
    ensureCityShape(city);
    var player = playerById(game, city.owner);
    Object.keys(obj(points)).forEach(function (type) {
      city.greatPeoplePoints[type] = num(city.greatPeoplePoints[type]) + num(points[type]);
      if (player) {
        if (!player.greatPeoplePoints) player.greatPeoplePoints = {};
        player.greatPeoplePoints[type] =
          num(player.greatPeoplePoints[type]) + num(points[type]);
      }
    });
    return city.greatPeoplePoints;
  }

/* ============================== 城市回合 ============================== */

function applyGrowth(game, city, yields) {
var info = cityGrowthInfo(game, city);
var events = [];
var surplus = yields.food - city.pop * 2;
if (surplus > 0) {
city.food += surplus * info.growthFactor;
var threshold = growthThreshold(city.pop);
var guard = 0;
while (city.food >= threshold && guard++ < 5) {
city.food -= threshold;
city.pop += 1;
events.push({ type: 'growth', pop: city.pop});
logEvent(game, 'city_growth',
city.name + ' 人口成長至 ' + city.pop, city);
threshold = growthThreshold(city.pop);
autoAssignTiles(game, city);
var newInfo = cityGrowthInfo(game, city);
if (newInfo.housingRoom < 0) {
city.food = Math.min(city.food, threshold - 1);
break;
}
}
if (info.housingRoom <= 0) {
city.food = Math.min(city.food, growthThreshold(city.pop) - 1);
}
} else if (surplus < 0) {
city.food += surplus;
if (city.food < 0) {
if (city.pop > 1) {
city.pop -= 1;
city.food = Math.floor(growthThreshold(city.pop) / 2);
city.loyalty = clamp(num(city.loyalty, 100) - 5, 0, 100);
events.push({ type: 'starvation', pop: city.pop});
logEvent(game, 'city_starvation',
city.name + ' 糧食不足，人口降至 ' + city.pop, city);
autoAssignTiles(game, city);
} else {
city.food = 0;
events.push({ type: 'starving', pop: 1});
}
}
}
return { events: events, info: info};
}
function applyProduction(game, city, yields) {
var completed = [];
var events = [];
var prod = Math.max(0, yields.prod);
if (num(city.productionOverflow) > 0) {
prod += city.productionOverflow;
city.productionOverflow = 0;
}
var guard = 0;
while (prod > 0 && city.productionQueue.length && guard++ < 10) {
var item = city.productionQueue[0];
var bonusPct = productionBonusPct(game, city, item);
var effective = prod * (1 + bonusPct / 100);
var needed = Math.max(0, item.cost - item.progress);
if (effective >= needed) {
var consumed = bonusPct > -100? needed / (1 + bonusPct / 100): needed;
prod -= consumed;
item.progress = item.cost;
city.productionQueue.shift();
var result = completeProduction(game, city, item);
completed.push(result);
events.push({ type: 'production_complete', kind: item.kind, id: item.id});
if (item.kind === 'project') {
var def = dataById('PROJECTS', item.id, FALLBACK_PROJECTS);
if (def && def.repeatable && city.repeatProjects) {
queueProduction(game, city, 'project', item.id, { force: true});
}
}
} else {
item.progress += effective;
prod = 0;
}
}
if (prod > 0 &&!city.productionQueue.length) {
/* 無生產項目時，生產力轉為金幣（財富計畫示意） */
var player = playerById(game, city.owner);
if (player && city.idleProduction!== 'none') {
var gold = Math.floor(prod * 0.5);
if (gold > 0) {
player.gold = num(player.gold) + gold;
events.push({ type: 'idle_production_gold', gold: gold});
}
}
}
return { completed: completed, events: events, overflow: prod};
}
function applyYieldsToPlayer(game, city, yields) {
var player = playerById(game, city.owner);
if (!player) return;
var maintenance = cityMaintenance(game, city);
player.gold = num(player.gold) + yields.gold - maintenance;
player.faith = num(player.faith) + yields.faith;
player.scienceProgress = num(player.scienceProgress) + yields.science;
player.researchProgress = num(player.researchProgress) + yields.science;
player.cultureProgress = num(player.cultureProgress) + yields.culture;
player.civicProgress = num(player.civicProgress) + yields.culture;
player.tourism = num(player.tourism) + yields.tourism;
if (typeof civ.onCityYields === 'function') {
try { civ.onCityYields(game, city, yields);} catch (e) { /* 掛鉤 */}
}
}
function religionPressureTurn(game, city) {
ensureCityShape(city);
var pressure = obj(city.religionPressure);
tilesInRadius(game, city.q, city.r, 10).forEach(function (t) {
var other = cityAt(game, t.q, t.r);
if (!other || other.id === city.id ||!other.majorityReligion) return;
var dist = axialDistance(city.q, city.r, other.q, other.r);
var amount = Math.max(0, (11 - dist)) * 0.5;
if (hasDistrict(other, 'holy_site')) amount *= 1.5;
pressure[other.majorityReligion] =
num(pressure[other.majorityReligion]) + amount;
});
if (hasDistrict(city, 'holy_site') && city.majorityReligion) {
pressure[city.majorityReligion] =
num(pressure[city.majorityReligion]) + 4;
}
var gov = governorEffects(city);
if (gov.religiousPressure && city.majorityReligion) {
pressure[city.majorityReligion] =
num(pressure[city.majorityReligion]) + gov.religiousPressure;
}
Object.keys(pressure).forEach(function (rel) {
pressure[rel] = Math.max(0, pressure[rel] * 0.98);
});
city.religionPressure = pressure;
var best = null, bestVal = 0, total = 0;
Object.keys(pressure).forEach(function (rel) {
total += pressure[rel];
if (pressure[rel] > bestVal) { bestVal = pressure[rel]; best = rel;}
});
var previous = city.majorityReligion;
if (best && total > 0 && bestVal / total > 0.5) {
city.majorityReligion = best;
if (previous && previous!== best) {
logEvent(game, 'religion_changed',
city.name + ' 的多數宗教改為「' + best + '」', city);
}
}
return { pressure: pressure, majorityReligion: city.majorityReligion};
}
function cityTurn(game, city, opts) {
ensureGameShape(game);
ensureCityShape(city);
opts = obj(opts);
var summary = {
ok: true, city: city, turn: num(game.turn, 1),
yields: null, growth: null, completed: [], events: [],
borderExpansion: null, loyalty: null, tradeEvents: []
};
if (city.hp <= 0) city.hp = 1;
governorTurn(game, city);
if (!city.manualTiles) autoAssignTiles(game, city);
var yields = cityYields(game, city);
summary.yields = yields;
if (opts.applyYields!== false) applyYieldsToPlayer(game, city, yields);
var growth = applyGrowth(game, city, yields);
summary.growth = growth.info;
summary.events = summary.events.concat(growth.events);
/* 成長後產出可能改變，生產以成長前產出為準（避免同回合雙算） */
var production = applyProduction(game, city, yields);
summary.completed = production.completed;
summary.events = summary.events.concat(production.events);
/* 邊界文化 */
var mod = cityModifiers(game, city);
var borderGain = yields.culture * (1 + mod.borderGrowthPct / 100);
if (hasBuilding(city, 'monument')) borderGain += 0;
city.borderCulture = num(city.borderCulture) + borderGain;
if (city.borderCulture >= borderExpansionCost(city)) {
var expansion = expandBorders(game, city);
if (expansion.ok) {
summary.borderExpansion = expansion;
summary.events.push({ type: 'border_expansion', tile: expansion.tile});
}
}
/* 偉人點數 */
var gp = cityGreatPeoplePoints(game, city);
addGreatPeoplePoints(game, city, gp.points);
summary.greatPeoplePoints = gp.points;
/* 貿易路線 */
summary.tradeEvents = tradeRoutesTurn(game, city);
/* 宗教壓力 */
summary.religion = religionPressureTurn(game, city);
/* 忠誠 */
if (opts.skipLoyalty!== true) {
summary.loyalty = loyaltyTurn(game, city);
if (summary.loyalty.flipped) {
summary.events.push({ type: 'loyalty_flip',
flipTarget: summary.loyalty.flipTarget});
}
}
/* 城市回血（未被圍城且本回合未受攻擊） */
var siege = isBesieged(game, city);
if (!siege.besieged && city.lastAttackedTurn!== num(game.turn, 1)) {
if (city.hp < city.maxHp) healCity(game, city, 20);
}
summary.besieged = siege;
if (num(city.amenitiesBonusTurns) > 0) city.amenitiesBonusTurns -= 1;
city.turnsSinceFounded = num(city.turnsSinceFounded) + 1;
city.lastTurnYields = clonePlain(yields);
return summary;
}
function allCitiesTurn(game, playerId, opts) {
var cities = playerId === undefined || playerId === null
? arr(game && game.cities).slice()
: citiesOfPlayer(game, playerId);
return cities.map(function (city) { return cityTurn(game, city, opts);});
}

/* ============================== 報告 ============================== */

function districtName(type) {
var def = dataById('DISTRICTS', type, FALLBACK_DISTRICTS);
return defName(def, type);
}
function buildingName(id) {
var def = dataById('BUILDINGS', id, FALLBACK_BUILDINGS);
return defName(def, id);
}
function unitName(id) {
var def = dataById('UNITS', id, FALLBACK_UNITS);
return defName(def, id);
}
function productionItemName(item) {
if (!item) return '無';
if (item.kind === 'unit') return unitName(item.id);
if (item.kind === 'building') return buildingName(item.id);
if (item.kind === 'district') return districtName(item.id);
if (item.kind === 'wonder') {
return defName(dataById('WONDERS', item.id, FALLBACK_WONDERS), item.id);
}
if (item.kind === 'project') {
return defName(dataById('PROJECTS', item.id, FALLBACK_PROJECTS), item.id);
}
return item.id;
}
function cityReport(game, city) {
ensureCityShape(city);
var yields = cityYields(game, city);
var growth = cityGrowthInfo(game, city);
var defense = cityDefenseStrength(game, city);
var lines = [];
lines.push('\u3010' + city.name + '\u3011' + (city.isCapital ? '（首都）' : '') +
(city.isFreeCity? '（自由城市）': '') + (city.occupied? '（被佔領）': ''));
lines.push('位置 (' + city.q + ',' + city.r + ')，建立於第 ' +
num(city.foundedTurn, 1) + ' 回合，人口 ' + city.pop);
lines.push('產出：' + yieldText(yields));
lines.push('食物：' + round2(yields.food) + ' − 消耗 ' + (city.pop * 2) +
' = 盈餘 ' + growth.surplus + '；糧倉 ' + Math.floor(city.food) +
'/' + growth.threshold + '；' + growth.summary);
lines.push('住房 ' + growth.housing + '（' +
growth.housingParts.map(function (p) {
return p.why + ' +' + p.amount;
}).join('、') + '）');
lines.push('宜居度 ' + growth.amenities + '/' + growth.amenitiesNeeded +
'（' + growth.happiness.name + '）' +
(growth.amenitiesParts.length
? '：' + growth.amenitiesParts.map(function (p) {
return p.why + ' ' + (p.amount > 0? '+': '') + p.amount;
}).join('、')
: ''));
lines.push('忠誠度 ' + Math.round(num(city.loyalty, 100)) + '/100' +
(city.governor? '；總督：' + (city.governor.name || city.governor.type): ''));
lines.push('防禦強度 ' + defense.strength + '，生命 ' +
Math.round(city.hp) + '/' + city.maxHp +
(defense.walls? '，城牆 ' + defense.walls + ' 級（' +
Math.round(num(city.wallHp)) + '/' + num(city.maxWallHp) + '）': '，無城牆'));
var districtList = Object.keys(obj(city.districts)).map(function (type) {
var d = city.districts[type];
return districtName(type) + (d.pillaged? '（被掠奪）': '');
});
lines.push('區域：' + (districtList.length? districtList.join('、'): '無'));
lines.push('建築：' + (arr(city.buildings).length
? unique(arr(city.buildings)).map(buildingName).join('、'): '無'));
var current = currentProduction(city);
if (current) {
lines.push('生產中：' + productionItemName(current) + '（' +
Math.floor(current.progress) + '/' + current.cost + '，約 ' +
productionTurnsRemaining(game, city) + ' 回合）');
if (city.productionQueue.length > 1) {
lines.push('佇列：' + city.productionQueue.slice(1).map(function (item) {
return productionItemName(item);
}).join(' → '));
}
} else {
lines.push('生產中：無（生產力轉為金幣）');
}
lines.push('領土 ' + arr(city.territory).length + ' 格，工作地塊 ' +
arr(city.workedTiles).length + ' 格，專注：' + (city.focus || 'balanced'));
lines.push('邊界文化 ' + Math.floor(num(city.borderCulture)) + '/' +
borderExpansionCost(city));
if (arr(city.tradeRoutes).length) {
lines.push('貿易路線：' + arr(city.tradeRoutes).map(function (route) {
var dest = cityById(game, route.toCityId || route.destCityId);
return '→ ' + (dest? dest.name: '?') + '（剩 ' +
num(route.turnsRemaining) + ' 回合）';
}).join('、'));
}
var gp = cityGreatPeoplePoints(game, city).points;
var gpParts = Object.keys(gp).filter(function (t) { return gp[t] > 0;})
.map(function (t) { return (GREAT_PEOPLE_ZH[t] || t) + ' +' + gp[t];});
if (gpParts.length) lines.push('偉人點數/回合：' + gpParts.join('、'));
lines.push('維護費 ' + cityMaintenance(game, city) + ' 金幣/回合');
if (city.majorityReligion) {
lines.push('多數宗教：' + city.majorityReligion);
}
return lines.join('\n');
}
function empireCitySummary(game, playerId) {
var cities = citiesOfPlayer(game, playerId);
var total = emptyYields();
var pop = 0;
cities.forEach(function (city) {
addYields(total, cityYields(game, city));
pop += city.pop;
});
return {
cityCount: cities.length, totalPop: pop, yields: roundYields(total),
cities: cities.map(function (city) {
return {
id: city.id, name: city.name, pop: city.pop,
isCapital:!!city.isCapital, loyalty: Math.round(num(city.loyalty, 100)),
yields: cityYields(game, city),
production: currentProduction(city)
? productionItemName(currentProduction(city)): null
};
})
};
}

/* ============================== 驗證 / 修復 / 序列化 ============================== */

function validateCity(game, city) {
var problems = [];
if (!city) return { ok: false, problems: ['城市不存在']};
if (!isNum(city.id)) problems.push('缺少 id');
if (city.owner === undefined) problems.push('缺少 owner');
var center = tileAt(game, city.q, city.r);
if (!center) problems.push('中心格超出地圖');
else if (center.cityId!== city.id) problems.push('中心格 cityId 不一致');
if (city.pop < 1) problems.push('人口小於 1');
if (city.hp > city.maxHp) problems.push('生命超過上限');
arr(city.territory).forEach(function (idx) {
var t = tileByIndex(game, idx);
if (!t) problems.push('領土索引無效：' + idx);
else if (t.cityId!== city.id) problems.push('領土格 (' + t.q + ',' + t.r + ') cityId 不一致');
});
arr(city.workedTiles).forEach(function (idx) {
var t = tileByIndex(game, idx);
if (!t) problems.push('工作地塊索引無效：' + idx);
else if (!isWorkableTile(game, city, t)) {
problems.push('工作地塊 (' + t.q + ',' + t.r + ') 不可工作');
}
});
if (arr(city.workedTiles).length > city.pop) {
problems.push('工作地塊數超過人口');
}
Object.keys(obj(city.districts)).forEach(function (type) {
var d = city.districts[type];
var t = tileAt(game, d.q, d.r);
if (!t) problems.push('區域 ' + type + ' 位置無效');
else if (type!== 'city_center' && t.district!== type) {
problems.push('區域 ' + type + ' 地塊標記不一致');
}
});
arr(city.productionQueue).forEach(function (item, i) {
if (!item.kind ||!item.id) problems.push('佇列項目 ' + i + ' 缺少 kind/id');
if (item.progress < 0) problems.push('佇列項目 ' + i + ' 進度為負');
if (item.cost <= 0) problems.push('佇列項目 ' + i + ' 成本異常');
});
if (city.loyalty < 0 || city.loyalty > 100) problems.push('忠誠度超出 0–100');
return { ok: problems.length === 0, problems: problems};
}
function repairCity(game, city) {
ensureCityShape(city);
var fixes = [];
var center = tileAt(game, city.q, city.r);
if (center && center.cityId!== city.id) {
claimTile(game, city, center);
fixes.push('修復中心格歸屬');
}
city.territory = unique(arr(city.territory).filter(function (idx) {
var t = tileByIndex(game, idx);
return t && t.cityId === city.id;
}));
if (center &&!includes(city.territory, tileIndex(game, city.q, city.r))) {
city.territory.unshift(tileIndex(game, city.q, city.r));
fixes.push('補回中心格領土');
}
city.workedTiles = arr(city.workedTiles).filter(function (idx) {
var t = tileByIndex(game, idx);
return t && isWorkableTile(game, city, t);
}).slice(0, city.pop);
city.hp = clamp(city.hp, 1, city.maxHp);
city.loyalty = clamp(num(city.loyalty, 100), 0, 100);
city.buildings = unique(arr(city.buildings));
Object.keys(obj(city.districts)).forEach(function (type) {
var d = city.districts[type];
var t = tileAt(game, d.q, d.r);
if (t && type!== 'city_center' &&!t.district) {
t.district = type;
fixes.push('修復區域標記：' + type);
}
if (!Array.isArray(d.buildings)) d.buildings = [];
});
city.productionQueue = arr(city.productionQueue).filter(function (item) {
return item && item.kind && item.id;
});
city.productionQueue.forEach(function (item) {
if (!isNum(item.cost) || item.cost <= 0) {
item.cost = productionCost(game, city, item.kind, item.id);
fixes.push('修復生產成本：' + item.id);
}
item.progress = clamp(num(item.progress), 0, item.cost);
});
if (!city.manualTiles) autoAssignTiles(game, city);
return { ok: true, fixes: fixes, validation: validateCity(game, city)};
}
function serializeCity(city) {
return clonePlain(city);
}
function deserializeCity(game, data) {
if (!data || typeof data!== 'object') return null;
var city = clonePlain(data);
ensureCityShape(city);
if (!cityById(game, city.id)) game.cities.push(city);
arr(city.territory).forEach(function (idx) {
var t = tileByIndex(game, idx);
if (t) { t.owner = city.owner; t.cityId = city.id;}
});
var center = tileAt(game, city.q, city.r);
if (center) center.district = 'city_center';
Object.keys(obj(city.districts)).forEach(function (type) {
var d = city.districts[type];
var t = tileAt(game, d.q, d.r);
if (t && type!== 'city_center') t.district = type;
});
return city;
}
function nearestCity(game, q, r, filterFn) {
var best = null;
arr(game && game.cities).forEach(function (city) {
if (filterFn &&!filterFn(city)) return;
var dist = axialDistance(q, r, city.q, city.r);
if (!best || dist < best.distance) best = { city: city, distance: dist};
});
return best;
}
function citiesInRadius(game, q, r, radius) {
return arr(game && game.cities).filter(function (city) {
return axialDistance(q, r, city.q, city.r) <= radius;
});
}
function suggestCitySites(game, pid, opts) {
opts = obj(opts);
var limit = isNum(opts.limit)? opts.limit: 10;
var m = mapOf(game);
var sites = [];
for (var r = 0; r < m.h; r++) {
for (var q = 0; q < m.w; q++) {
var check = canFoundCity(game, pid, q, r);
if (!check.ok) continue;
var tile = tileAt(game, q, r);
var score = 0;
var reasons = [];
if (hasFreshWater(game, tile)) { score += 10; reasons.push('淡水');}
else if (isCoastTile(game, tile)) { score += 5; reasons.push('沿海');}
tilesInRadius(game, q, r, 2).forEach(function (t) {
var y = fallbackTileYields(game, t, null);
score += y.food * 1.2 + y.prod * 1.2 + y.gold * 0.5;
if (t.resource) {
var kind = resourceKind(t.resource);
score += kind === 'luxury'? 6: kind === 'strategic'? 5: 3;
}
if (isMountainTile(t)) score += 1;
if (lower(t.feature) === 'woods') score += 0.5;
});
var luxCount = {};
tilesInRadius(game, q, r, 2).forEach(function (t) {
if (t.resource && resourceKind(t.resource) === 'luxury') {
luxCount[resourceId(t.resource)] = 1;
}
});
var luxNames = Object.keys(luxCount).map(resourceName);
if (luxNames.length) reasons.push('奢侈品：' + luxNames.join('、'));
sites.push({ q: q, r: r, score: round2(score), reasons: reasons});
}
}
sites.sort(function (a, b) { return b.score - a.score;});
/* 彼此至少間隔 4 格的建議點 */
var picked = [];
sites.forEach(function (site) {
if (picked.length >= limit) return;
var tooClose = picked.some(function (p) {
return axialDistance(site.q, site.r, p.q, p.r) < 4;
});
if (!tooClose) picked.push(site);
});
return picked;
}

/* ============================== 匯出 ============================== */

civ.foundCity = foundCity;
civ.canFoundCity = canFoundCity;
civ.chooseCityName = chooseCityName;
civ.cityById = cityById;
civ.cityAt = cityAt;
civ.citiesOfPlayer = citiesOfPlayer;
civ.autoAssignTiles = autoAssignTiles;
civ.setCityFocus = setCityFocus;
civ.assignCitizenToTile = assignCitizenToTile;
civ.cityYields = cityYields;
civ.cityYieldBreakdown = cityYieldBreakdown;
civ.cityCenterYields = cityCenterYields;
civ.districtAdjacency = districtAdjacency;
civ.cityModifiers = cityModifiers;
civ.cityGrowthInfo = cityGrowthInfo;
civ.growthThreshold = growthThreshold;
civ.housingBreakdown = housingBreakdown;
civ.amenitiesBreakdown = amenitiesBreakdown;
civ.amenitiesNeeded = amenitiesNeeded;
civ.happinessStatus = happinessStatus;
civ.cityLuxuries = cityLuxuries;
civ.cityMaintenance = cityMaintenance;
civ.availableProduction = availableProduction;
civ.productionCost = productionCost;
civ.productionLockReason = productionLockReason;
civ.queueProduction = queueProduction;
civ.cancelProduction = cancelProduction;
civ.reorderProduction = reorderProduction;
civ.clearProductionQueue = clearProductionQueue;
civ.currentProduction = currentProduction;
civ.productionTurnsRemaining = productionTurnsRemaining;
civ.purchaseItem = purchaseItem;
civ.purchaseCost = purchaseCost;
civ.canPurchaseWith = canPurchaseWith;
civ.chopFeature = chopFeature;
civ.harvestResource = harvestResource;
civ.canPlaceDistrict = canPlaceDistrict;
civ.findDistrictPlacement = findDistrictPlacement;
civ.canPlaceWonder = canPlaceWonder;
civ.findWonderPlacement = findWonderPlacement;
civ.districtCapacity = districtCapacity;
civ.districtCount = districtCount;
civ.districtCost = districtCost;
civ.expandBorders = expandBorders;
civ.expandableTiles = expandableTiles;
civ.borderExpansionCost = borderExpansionCost;
civ.buyTile = buyTile;
civ.buyTileCost = buyTileCost;
civ.cityDefenseStrength = cityDefenseStrength;
civ.cityRangedStrike = cityRangedStrike;
civ.damageCity = damageCity;
civ.healCity = healCity;
civ.isBesieged = isBesieged;
civ.garrisonUnit = garrisonUnit;
civ.captureCity = captureCity;
civ.razeCity = razeCity;
civ.loyaltyTurn = loyaltyTurn;
civ.loyaltyPressure = loyaltyPressure;
civ.availableTradeRoutes = availableTradeRoutes;
civ.startTradeRoute = startTradeRoute;
civ.endTradeRoute = endTradeRoute;
civ.plunderTradeRoute = plunderTradeRoute;
civ.tradeRouteYields = tradeRouteYields;
civ.tradeRouteCapacity = tradeRouteCapacity;
civ.tradeRoutesUsed = tradeRoutesUsed;
civ.availableGovernors = availableGovernors;
civ.assignGovernor = assignGovernor;
civ.recallGovernor = recallGovernor;
civ.promoteGovernor = promoteGovernor;
civ.cityGreatPeoplePoints = cityGreatPeoplePoints;
civ.cityTurn = cityTurn;
civ.allCitiesTurn = allCitiesTurn;
civ.cityReport = cityReport;
civ.empireCitySummary = empireCitySummary;
civ.validateCity = validateCity;
civ.repairCity = repairCity;
civ.serializeCity = serializeCity;
civ.deserializeCity = deserializeCity;
civ.nearestCity = nearestCity;
civ.citiesInRadius = citiesInRadius;
civ.suggestCitySites = suggestCitySites;
civ.hasBuilding = hasBuilding;
civ.hasDistrict = hasDistrict;
civ.wonderAlreadyBuilt = wonderAlreadyBuilt;
if (!civ.GOVERNORS) civ.GOVERNORS = GOVERNORS;
civ.CITY_FALLBACK_DATA = {
districts: FALLBACK_DISTRICTS, buildings: FALLBACK_BUILDINGS,
units: FALLBACK_UNITS, wonders: FALLBACK_WONDERS,
projects: FALLBACK_PROJECTS, policies: FALLBACK_POLICIES,
governments: FALLBACK_GOVERNMENTS, cityNames: FALLBACK_CITY_NAMES
};
civ.CITY_API = [
'foundCity', 'canFoundCity', 'autoAssignTiles', 'setCityFocus',
'cityYields', 'cityYieldBreakdown', 'districtAdjacency', 'cityModifiers',
'cityGrowthInfo', 'housingBreakdown', 'amenitiesBreakdown',
'availableProduction', 'queueProduction', 'cancelProduction',
'reorderProduction', 'purchaseItem', 'chopFeature', 'canPlaceDistrict',
'canPlaceWonder', 'expandBorders', 'buyTile', 'cityDefenseStrength',
'cityRangedStrike', 'captureCity', 'razeCity', 'loyaltyTurn',
'availableTradeRoutes', 'startTradeRoute', 'plunderTradeRoute',
'assignGovernor', 'promoteGovernor', 'cityGreatPeoplePoints',
'cityTurn', 'allCitiesTurn', 'cityReport', 'validateCity', 'repairCity',
'suggestCitySites'
];
})();
