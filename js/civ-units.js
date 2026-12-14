// WhiskyBoss Everything #1002 — civ-units.js
// 單位系統：生成／移動／戰鬥／晉升／平民行動／海空軍／升級／宗教／偉人／蠻族。
// 純邏輯、headless（無 DOM），可在 Node vm 中以 stub KOS 載入測試。
// 與其他 civ 模組以呼叫時參照（call-time refs）溝通：
//   civ.UNITS / civ.PROMOTIONS 資料、civ.findPath / civ.reachable /
//   civ.movementCost / civ.hexDistance / civ.tileAt / civ.captureCity /
//   civ.foundCity / civ.spreadReligion / civ.startTradeRoute 等 hook。
// 上述 hook 皆有 guard 與內建 fallback，模組缺席時本檔仍可獨立運作。
var KOS = globalThis.KOS || (globalThis.KOS = {});
(function () {
'use strict';
var civ = KOS.civ || (KOS.civ = {});

/* ============================================================
 * 一、基礎工具
 * ============================================================ */

function isObj(v) { return v !== null && typeof v === 'object'; }
function isArr(v) { return Array.isArray(v); }
function num(v, dflt) {
  var n = Number(v);
  return isFinite(n) ? n : (dflt === undefined ? 0 : dflt);
}
function clamp(v, lo, hi) {
  v = num(v, lo);
  if (v < lo) return lo;
  if (v > hi) return hi;
  return v;
}
function str(v) { return v === undefined || v === null ? '' : String(v); }
function lower(v) { return str(v).toLowerCase(); }
function key(q, r) { return q + ',' + r; }
function parseKey(k) {
  var p = str(k).split(',');
  return { q: num(p[0]), r: num(p[1]) };
}
function sameTile(a, b) {
  return !!a && !!b && num(a.q) === num(b.q) && num(a.r) === num(b.r);
}
function cloneShallow(o) {
  var out = {};
  if (!isObj(o)) return out;
  Object.keys(o).forEach(function (k) { out[k] = o[k]; });
  return out;
}
function has(list, v) {
  if (!isArr(list)) return false;
  return list.indexOf(v) !== -1;
}
function uniq(list) {
  var seen = {};
  var out = [];
  (list || []).forEach(function (v) {
    var k = str(v);
    if (!seen[k]) { seen[k] = true; out.push(v); }
  });
  return out;
}

// 六角 axial 方向（pointy-top 慣例，與 civ-map 模組約定一致）。
var DIRS = [
  { q: 1, r: 0 }, { q: 1, r: -1 }, { q: 0, r: -1 },
  { q: -1, r: 0 }, { q: -1, r: 1 }, { q: 0, r: 1 }
];
civ.HEX_DIRS = DIRS;

function hexDistanceLocal(a, b) {
  var dq = num(a.q) - num(b.q);
  var dr = num(a.r) - num(b.r);
  var ds = (-num(a.q) - num(a.r)) - (-num(b.q) - num(b.r));
  return Math.max(Math.abs(dq), Math.abs(dr), Math.abs(ds));
}
// 優先使用地圖模組提供的 hexDistance（呼叫時參照），否則用本地公式。
function hexDistance(a, b) {
  if (typeof civ.hexDistance === 'function' && civ.hexDistance !== hexDistance) {
    try {
      var d = civ.hexDistance(a, b);
      if (isFinite(d)) return d;
    } catch (e) { /* 落入 fallback */ }
  }
  return hexDistanceLocal(a, b);
}
function neighbors(q, r) {
  return DIRS.map(function (d) { return { q: q + d.q, r: r + d.r }; });
}
function ring(center, radius) {
  var out = [];
  if (radius <= 0) return [{ q: center.q, r: center.r }];
  var q = center.q + DIRS[4].q * radius;
  var r = center.r + DIRS[4].r * radius;
  for (var side = 0; side < 6; side++) {
    for (var i = 0; i < radius; i++) {
      out.push({ q: q, r: r });
      q += DIRS[side].q;
      r += DIRS[side].r;
    }
  }
  return out;
}
function withinRadius(center, radius) {
  var out = [];
  for (var dq = -radius; dq <= radius; dq++) {
    var lo = Math.max(-radius, -dq - radius);
    var hi = Math.min(radius, -dq + radius);
    for (var dr = lo; dr <= hi; dr++) {
      out.push({ q: center.q + dq, r: center.r + dr });
    }
  }
  return out;
}

// 確定性 RNG：以 game.rngState 為種子（mulberry32），保證存檔可重現。
function rngNext(game) {
  if (typeof civ.rng === 'function') {
    try {
      var v = civ.rng(game);
      if (isFinite(v) && v >= 0 && v < 1) return v;
    } catch (e) { /* fallback */ }
  }
  if (!game) return Math.random();
  var s = num(game.rngState, 123456789) >>> 0;
  if (s === 0) s = 987654321;
  s = (s + 0x6D2B79F5) >>> 0;
  game.rngState = s;
  var t = s;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
function rngRange(game, lo, hi) { return lo + rngNext(game) * (hi - lo); }
function rngInt(game, lo, hi) {
  return lo + Math.floor(rngNext(game) * (hi - lo + 1));
}
function rngPick(game, list) {
  if (!isArr(list) || !list.length) return null;
  return list[Math.floor(rngNext(game) * list.length)];
}

function log(game, text, kind) {
  if (!game) return;
  if (!isArr(game.log)) game.log = [];
  game.log.push({
    turn: num(game.turn, 1),
    kind: kind || 'unit',
    text: str(text)
  });
  if (game.log.length > 2000) game.log.splice(0, game.log.length - 2000);
}
civ.unitLog = log;

function nextId(game, kind) {
  if (!game) return Math.floor(Math.random() * 1e9);
  if (!isObj(game.nextIds)) game.nextIds = {};
  var cur = num(game.nextIds[kind], 1);
  game.nextIds[kind] = cur + 1;
  return cur;
}

/* ============================================================
 * 二、地圖／玩家／城市存取（容忍多種資料形狀）
 * ============================================================ */

function mapOf(game) { return game && isObj(game.map) ? game.map : null; }
function mapWidth(game) {
  var m = mapOf(game);
  if (!m) return 0;
  return num(m.w !== undefined ? m.w : m.width, 0);
}
function mapHeight(game) {
  var m = mapOf(game);
  if (!m) return 0;
  return num(m.h !== undefined ? m.h : m.height, 0);
}
function tilesOf(game) {
  var m = mapOf(game);
  if (!m) return [];
  if (isArr(m.tiles)) return m.tiles;
  if (isArr(m)) return m;
  return [];
}
function inBounds(game, q, r) {
  var w = mapWidth(game);
  var h = mapHeight(game);
  if (!w || !h) return true; // 無尺寸資訊時不擋
  return q >= 0 && r >= 0 && q < w && r < h;
}
// tileAt：優先 civ.tileAt hook，否則以 index = r*w+q 取，
// 再不行則線性搜尋 tiles 陣列（小地圖／測試 stub 友善）。
function tileAt(game, q, r) {
  q = num(q); r = num(r);
  if (typeof civ.tileAt === 'function' && civ.tileAt !== tileAt) {
    try {
      var t = civ.tileAt(game, q, r);
      if (t) return t;
    } catch (e) { /* fallback */ }
  }
  if (!inBounds(game, q, r)) return null;
  var tiles = tilesOf(game);
  var w = mapWidth(game);
  if (w > 0) {
    var idx = r * w + q;
    var cand = tiles[idx];
    if (cand && num(cand.q, q) === q && num(cand.r, r) === r) return cand;
    if (cand && cand.q === undefined && cand.r === undefined) return cand;
  }
  for (var i = 0; i < tiles.length; i++) {
    if (tiles[i] && num(tiles[i].q) === q && num(tiles[i].r) === r) return tiles[i];
  }
  return null;
}
civ.unitTileAt = tileAt;

function playersOf(game) {
  if (!game) return [];
  if (isArr(game.players)) return game.players;
  if (isObj(game.players)) {
    return Object.keys(game.players).map(function (k) { return game.players[k]; });
  }
  return [];
}
function playerById(game, pid) {
  if (pid === undefined || pid === null) return null;
  var ps = playersOf(game);
  for (var i = 0; i < ps.length; i++) {
    if (ps[i] && str(ps[i].id) === str(pid)) return ps[i];
  }
  if (game && isObj(game.players) && game.players[pid]) return game.players[pid];
  return null;
}
civ.unitPlayerById = playerById;

function citiesOf(game) {
  return game && isArr(game.cities) ? game.cities : [];
}
function cityById(game, cid) {
  if (cid === undefined || cid === null) return null;
  var cs = citiesOf(game);
  for (var i = 0; i < cs.length; i++) {
    if (cs[i] && str(cs[i].id) === str(cid)) return cs[i];
  }
  return null;
}
function cityAt(game, q, r) {
  var cs = citiesOf(game);
  for (var i = 0; i < cs.length; i++) {
    if (cs[i] && num(cs[i].q) === num(q) && num(cs[i].r) === num(r)) return cs[i];
  }
  var t = tileAt(game, q, r);
  if (t && t.cityId !== undefined && t.cityId !== null) return cityById(game, t.cityId);
  return null;
}
civ.unitCityAt = cityAt;

function unitsOf(game) {
  if (!game) return [];
  if (!isArr(game.units)) game.units = [];
  return game.units;
}
function unitById(game, uid) {
  if (uid === undefined || uid === null) return null;
  var us = unitsOf(game);
  for (var i = 0; i < us.length; i++) {
    if (us[i] && str(us[i].id) === str(uid)) return us[i];
  }
  return null;
}
civ.unitById = unitById;

// techs / civics 可能是陣列、物件集合或 Map 形狀，統一判斷。
function hasUnlock(player, field, id) {
  if (!player || !id) return false;
  var bag = player[field];
  if (isArr(bag)) return has(bag, id);
  if (isObj(bag)) return !!bag[id];
  return false;
}
function hasTech(game, pid, techId) {
  if (!techId) return true;
  var p = playerById(game, pid);
  if (!p) return false;
  if (hasUnlock(p, 'techs', techId)) return true;
  if (hasUnlock(p, 'technologies', techId)) return true;
  return false;
}
function hasCivic(game, pid, civicId) {
  if (!civicId) return true;
  var p = playerById(game, pid);
  if (!p) return false;
  return hasUnlock(p, 'civics', civicId);
}
civ.unitHasTech = hasTech;
civ.unitHasCivic = hasCivic;

// 關係：player.relations[otherId] 可為數字（好感）、字串或物件。
function relationOf(game, pid, otherId) {
  var p = playerById(game, pid);
  if (!p || !isObj(p.relations)) return null;
  var rel = p.relations[otherId];
  if (rel === undefined) rel = p.relations[str(otherId)];
  return rel === undefined ? null : rel;
}
function isAtWar(game, pid, otherId) {
  if (str(pid) === str(otherId)) return false;
  if (isBarbarianId(pid) || isBarbarianId(otherId)) return true;
  var rel = relationOf(game, pid, otherId);
  var rel2 = relationOf(game, otherId, pid);
  function warOf(r) {
    if (r === null) return false;
    if (typeof r === 'string') return lower(r) === 'war' || r === '戰爭';
    if (isObj(r)) {
      if (r.war === true || r.atWar === true) return true;
      var s = lower(r.status || r.state || r.relation);
      return s === 'war' || s === 'atwar' || s === 'at_war';
    }
    return false;
  }
  return warOf(rel) || warOf(rel2);
}
function hasOpenBorders(game, pid, otherId) {
  if (str(pid) === str(otherId)) return true;
  if (isAtWar(game, pid, otherId)) return true; // 戰爭狀態可進入（敵境）
  function openOf(r) {
    if (!isObj(r)) return false;
    return r.openBorders === true || r.open_borders === true ||
      lower(r.status) === 'alliance' || r.alliance === true;
  }
  return openOf(relationOf(game, pid, otherId)) ||
    openOf(relationOf(game, otherId, pid));
}
function isAllied(game, pid, otherId) {
  if (str(pid) === str(otherId)) return true;
  function allyOf(r) {
    if (!isObj(r)) return false;
    return r.alliance === true || lower(r.status) === 'alliance' ||
      r.ally === true;
  }
  return allyOf(relationOf(game, pid, otherId)) ||
    allyOf(relationOf(game, otherId, pid));
}
civ.isAtWar = civ.isAtWar || isAtWar;
civ.hasOpenBorders = civ.hasOpenBorders || hasOpenBorders;

function isBarbarianId(pid) {
  return pid === -1 || str(pid) === '-1' || lower(pid) === 'barbarian' ||
    lower(pid) === 'barbarians' || pid === '蠻族';
}
civ.isBarbarianId = isBarbarianId;

function playerEra(game, pid) {
  var p = playerById(game, pid);
  if (p && p.era !== undefined) return num(p.era);
  if (typeof civ.playerEra === 'function') {
    try { return num(civ.playerEra(game, pid)); } catch (e) { /* ignore */ }
  }
  // 以回合粗估時代（示意）：每 40 回合一個時代，上限 8。
  return clamp(Math.floor((num(game && game.turn, 1) - 1) / 40), 0, 8);
}
var ERA_NAMES = ['遠古', '古典', '中世紀', '文藝復興', '工業', '現代',
  '原子', '資訊', '未來'];
civ.ERA_NAMES_ZH = ERA_NAMES;
function eraName(era) {
  era = clamp(Math.floor(num(era)), 0, ERA_NAMES.length - 1);
  return ERA_NAMES[era] + '時代';
}
civ.eraNameZh = eraName;

/* ============================================================
 * 三、地形分類
 * ============================================================ */

var WATER_TERRAINS = ['ocean', 'coast', 'coastal', 'lake', 'sea', 'water',
  'deep_ocean', 'shallow'];
var IMPASSABLE_TERRAINS = ['mountain', 'mountains', 'peak', 'ice', 'glacier'];
var ROUGH_FEATURES = ['forest', 'jungle', 'rainforest', 'woods', 'marsh',
  'floodplain', 'floodplains'];
var FEATURE_NAMES = {
  forest: '森林', jungle: '雨林', rainforest: '雨林', marsh: '沼澤',
  floodplain: '氾濫平原', floodplains: '氾濫平原', oasis: '綠洲',
  reef: '珊瑚礁', ice: '冰原', volcanic_soil: '火山土',
  geothermal: '地熱裂縫', antiquity_site: '古遺址', shipwreck: '沉船'
};
var TERRAIN_NAMES = {
  grassland: '草原', plains: '平原', desert: '沙漠', tundra: '苔原',
  snow: '雪地', ocean: '海洋', coast: '海岸', lake: '湖泊',
  mountain: '山脈', hills: '丘陵'
};
function terrainOf(tile) { return tile ? lower(tile.terrain) : ''; }
function featureOf(tile) { return tile ? lower(tile.feature) : ''; }
function isWaterTile(tile) {
  if (!tile) return false;
  if (tile.water === true) return true;
  return has(WATER_TERRAINS, terrainOf(tile));
}
function isOceanTile(tile) {
  var t = terrainOf(tile);
  return t === 'ocean' || t === 'deep_ocean';
}
function isImpassableTile(tile) {
  if (!tile) return true;
  if (tile.impassable === true) return true;
  if (has(IMPASSABLE_TERRAINS, terrainOf(tile))) return true;
  if (featureOf(tile) === 'ice' && isWaterTile(tile)) return true;
  return false;
}
function isHillsTile(tile) {
  if (!tile) return false;
  return tile.hills === true || terrainOf(tile) === 'hills';
}
function isRoughTile(tile) {
  if (!tile) return false;
  return isHillsTile(tile) || has(ROUGH_FEATURES, featureOf(tile));
}
function tileNameZh(tile) {
  if (!tile) return '未知地格';
  var parts = [];
  var tn = TERRAIN_NAMES[terrainOf(tile)];
  if (tn) parts.push(tn);
  if (isHillsTile(tile) && terrainOf(tile) !== 'hills') parts.push('丘陵');
  var fn = FEATURE_NAMES[featureOf(tile)];
  if (fn) parts.push(fn);
  if (tile.river) parts.push('河岸');
  return parts.length ? parts.join('・') : '地格';
}
civ.isWaterTile = civ.isWaterTile || isWaterTile;
civ.tileNameZh = civ.tileNameZh || tileNameZh;

/* ============================================================
 * 四、內建 fallback 單位資料
 * civ.UNITS（資料模組）存在時優先使用；此表僅供缺席時運作，
 * 且 id 與常見命名一致，方便跨模組對接。
 * class: melee/ranged/cavalry/antiCavalry/siege/navalMelee/navalRanged/
 *        air/support/civilian/religious/greatPerson
 * ============================================================ */

function U(id, name, cls, domain, era, strength, movement, cost, extra) {
  var d = {
    id: id, name: name, 'class': cls, domain: domain, era: era,
    strength: strength, movement: movement, cost: cost,
    upkeep: Math.max(0, Math.floor(cost / 60) - (era === 0 ? 1 : 0))
  };
  if (isObj(extra)) Object.keys(extra).forEach(function (k) { d[k] = extra[k]; });
  return d;
}
var FALLBACK_UNITS = {};
[
  // ---- 遠古 ----
  U('warrior', '勇士', 'melee', 'land', 0, 20, 2, 40, { upgradesTo: 'swordsman' }),
  U('slinger', '投石兵', 'ranged', 'land', 0, 5, 2, 35,
    { rangedStrength: 15, range: 1, upgradesTo: 'archer' }),
  U('scout', '偵察兵', 'recon', 'land', 0, 10, 3, 30,
    { upgradesTo: 'skirmisher', ignoreTerrainCost: false }),
  U('settler', '開拓者', 'civilian', 'land', 0, 0, 2, 80, { civilian: true }),
  U('builder', '建造者', 'civilian', 'land', 0, 0, 2, 50,
    { civilian: true, charges: 3 }),
  U('trader', '商人', 'civilian', 'land', 0, 0, 2, 40, { civilian: true }),
  U('galley', '槳帆船', 'navalMelee', 'sea', 0, 15, 3, 65,
    { upgradesTo: 'caravel', tech: 'sailing' }),
  // ---- 古典 ----
  U('archer', '弓箭手', 'ranged', 'land', 1, 15, 2, 60,
    { rangedStrength: 25, range: 2, upgradesTo: 'crossbowman', tech: 'archery' }),
  U('spearman', '槍兵', 'antiCavalry', 'land', 1, 25, 2, 65,
    { upgradesTo: 'pikeman', tech: 'bronze_working' }),
  U('swordsman', '劍士', 'melee', 'land', 1, 35, 2, 90,
    { upgradesTo: 'man_at_arms', tech: 'iron_working', resource: 'iron' }),
  U('horseman', '騎手', 'cavalry', 'land', 1, 36, 4, 80,
    { upgradesTo: 'courser', tech: 'horseback_riding', resource: 'horses' }),
  U('heavy_chariot', '重型戰車', 'cavalry', 'land', 1, 28, 3, 65,
    { upgradesTo: 'knight', tech: 'wheel' }),
  U('catapult', '投石機', 'siege', 'land', 1, 23, 2, 120,
    { rangedStrength: 35, range: 2, bombard: true, upgradesTo: 'trebuchet',
      tech: 'engineering' }),
  U('battering_ram', '攻城槌', 'support', 'land', 1, 0, 2, 65,
    { support: true, tech: 'masonry' }),
  U('siege_tower', '攻城塔', 'support', 'land', 1, 0, 2, 100,
    { support: true, tech: 'construction' }),
  U('quadrireme', '四列槳戰船', 'navalRanged', 'sea', 1, 20, 3, 120,
    { rangedStrength: 25, range: 1, upgradesTo: 'frigate', tech: 'shipbuilding' }),
  U('missionary', '傳教士', 'religious', 'land', 1, 0, 4, 0,
    { religious: true, religiousStrength: 100, spreadCharges: 3, faithCost: 150 }),
  // ---- 中世紀 ----
  U('crossbowman', '弩手', 'ranged', 'land', 2, 30, 2, 180,
    { rangedStrength: 40, range: 2, upgradesTo: 'field_cannon', tech: 'machinery' }),
  U('pikeman', '長槍兵', 'antiCavalry', 'land', 2, 41, 2, 180,
    { upgradesTo: 'pike_and_shot', tech: 'military_tactics' }),
  U('man_at_arms', '重裝步兵', 'melee', 'land', 2, 45, 2, 160,
    { upgradesTo: 'musketman', tech: 'apprenticeship', resource: 'iron' }),
  U('knight', '騎士', 'cavalry', 'land', 2, 48, 4, 220,
    { upgradesTo: 'cuirassier', tech: 'stirrups', resource: 'iron' }),
  U('courser', '輕騎兵', 'cavalry', 'land', 2, 44, 5, 160,
    { upgradesTo: 'cavalry', tech: 'stirrups', resource: 'horses' }),
  U('trebuchet', '投石砲', 'siege', 'land', 2, 35, 2, 200,
    { rangedStrength: 45, range: 2, bombard: true, upgradesTo: 'bombard',
      tech: 'military_engineering' }),
  U('caravel', '卡拉維爾帆船', 'navalMelee', 'sea', 2, 50, 4, 240,
    { upgradesTo: 'ironclad', tech: 'cartography' }),
  U('apostle', '使徒', 'religious', 'land', 2, 0, 4, 0,
    { religious: true, religiousStrength: 110, spreadCharges: 3, faithCost: 400 }),
  U('guru', '上師', 'support', 'land', 2, 0, 4, 0,
    { support: true, religious: true, faithCost: 240 }),
  // ---- 文藝復興 ----
  U('musketman', '火槍手', 'melee', 'land', 3, 55, 2, 240,
    { upgradesTo: 'line_infantry', tech: 'gunpowder', resource: 'niter' }),
  U('pike_and_shot', '長槍火槍兵', 'antiCavalry', 'land', 3, 55, 2, 250,
    { upgradesTo: 'at_crew', tech: 'metal_casting', resource: 'niter' }),
  U('cuirassier', '胸甲騎兵', 'cavalry', 'land', 3, 64, 4, 330,
    { upgradesTo: 'tank', tech: 'military_science', resource: 'iron' }),
  U('bombard', '臼砲', 'siege', 'land', 3, 43, 2, 280,
    { rangedStrength: 55, range: 2, bombard: true, upgradesTo: 'artillery',
      tech: 'metal_casting', resource: 'niter' }),
  U('frigate', '巡防艦', 'navalRanged', 'sea', 3, 45, 4, 280,
    { rangedStrength: 55, range: 2, upgradesTo: 'battleship', tech: 'square_rigging',
      resource: 'niter' }),
  U('privateer', '私掠船', 'navalMelee', 'sea', 3, 50, 5, 280,
    { upgradesTo: 'submarine', tech: 'mercantilism', coastalRaid: true }),
  U('military_engineer', '軍事工程師', 'civilian', 'land', 3, 0, 2, 170,
    { civilian: true, charges: 2, tech: 'military_engineering' }),
  U('spy', '間諜', 'civilian', 'land', 3, 0, 2, 0, { civilian: true, spy: true }),
  // ---- 工業 ----
  U('line_infantry', '線列步兵', 'melee', 'land', 4, 65, 2, 360,
    { upgradesTo: 'infantry', tech: 'military_science' }),
  U('ranger', '遊騎兵', 'recon', 'land', 4, 45, 3, 380,
    { rangedStrength: 60, range: 1, upgradesTo: 'spec_ops', tech: 'rifling' }),
  U('cavalry', '騎兵', 'cavalry', 'land', 4, 62, 5, 330,
    { upgradesTo: 'helicopter', tech: 'military_science', resource: 'horses' }),
  U('field_cannon', '野戰砲', 'ranged', 'land', 4, 50, 2, 330,
    { rangedStrength: 60, range: 2, upgradesTo: 'machine_gun', tech: 'ballistics' }),
  U('ironclad', '鐵甲艦', 'navalMelee', 'sea', 4, 70, 4, 380,
    { upgradesTo: 'destroyer', tech: 'steam_power', resource: 'coal' }),
  U('observation_balloon', '觀測氣球', 'support', 'land', 4, 0, 2, 240,
    { support: true, tech: 'flight' }),
  U('medic', '醫療兵', 'support', 'land', 4, 0, 2, 240,
    { support: true, tech: 'sanitation' }),
  U('archaeologist', '考古學家', 'civilian', 'land', 4, 0, 2, 400,
    { civilian: true, charges: 3, tech: 'natural_history' }),
  U('naturalist', '博物學家', 'civilian', 'land', 4, 0, 2, 0,
    { civilian: true, faithCost: 600 }),
  // ---- 現代 ----
  U('infantry', '步兵', 'melee', 'land', 5, 70, 2, 430,
    { upgradesTo: 'mechanized_infantry', tech: 'replaceable_parts', resource: 'oil' }),
  U('at_crew', '反戰車組', 'antiCavalry', 'land', 5, 70, 2, 400,
    { upgradesTo: 'modern_at', tech: 'chemistry' }),
  U('tank', '坦克', 'cavalry', 'land', 5, 80, 4, 480,
    { upgradesTo: 'modern_armor', tech: 'combustion', resource: 'oil' }),
  U('artillery', '火炮', 'siege', 'land', 5, 58, 2, 430,
    { rangedStrength: 70, range: 2, bombard: true, upgradesTo: 'rocket_artillery',
      tech: 'steel', resource: 'oil' }),
  U('machine_gun', '機槍手', 'ranged', 'land', 5, 65, 2, 430,
    { rangedStrength: 75, range: 1, tech: 'advanced_ballistics' }),
  U('destroyer', '驅逐艦', 'navalMelee', 'sea', 5, 85, 5, 480,
    { upgradesTo: 'missile_cruiser', tech: 'combustion', resource: 'oil' }),
  U('battleship', '戰艦', 'navalRanged', 'sea', 5, 70, 5, 540,
    { rangedStrength: 80, range: 3, bombard: true, tech: 'steel', resource: 'coal' }),
  U('submarine', '潛艇', 'navalMelee', 'sea', 5, 65, 4, 480,
    { rangedStrength: 75, range: 2, stealth: true, tech: 'electricity' }),
  U('biplane', '雙翼機', 'air', 'air', 5, 70, 0, 430,
    { rangedStrength: 70, range: 4, air: true, upgradesTo: 'fighter', tech: 'flight' }),
  U('bomber', '轟炸機', 'air', 'air', 5, 65, 0, 560,
    { rangedStrength: 85, range: 10, air: true, bombard: true,
      upgradesTo: 'jet_bomber', tech: 'advanced_flight' }),
  U('anti_air_gun', '防空砲', 'support', 'land', 5, 70, 2, 430,
    { support: true, antiAir: 80, tech: 'advanced_ballistics' }),
  // ---- 原子／資訊／未來 ----
  U('mechanized_infantry', '機械化步兵', 'melee', 'land', 6, 85, 3, 650,
    { tech: 'synthetic_materials', resource: 'oil' }),
  U('modern_at', '現代反戰車組', 'antiCavalry', 'land', 6, 85, 2, 580,
    { tech: 'composites' }),
  U('modern_armor', '現代裝甲', 'cavalry', 'land', 6, 95, 4, 680,
    { tech: 'composites', resource: 'oil' }),
  U('helicopter', '直升機', 'cavalry', 'land', 6, 82, 4, 600,
    { hover: true, tech: 'synthetic_materials', resource: 'oil' }),
  U('rocket_artillery', '火箭炮', 'siege', 'land', 6, 72, 2, 620,
    { rangedStrength: 90, range: 3, bombard: true, tech: 'guidance_systems' }),
  U('missile_cruiser', '飛彈巡洋艦', 'navalRanged', 'sea', 6, 85, 5, 680,
    { rangedStrength: 95, range: 3, bombard: true, antiAir: 90,
      tech: 'lasers', resource: 'oil' }),
  U('nuclear_submarine', '核潛艇', 'navalMelee', 'sea', 6, 80, 5, 680,
    { rangedStrength: 90, range: 2, stealth: true, tech: 'nuclear_fission' }),
  U('fighter', '戰鬥機', 'air', 'air', 6, 85, 0, 520,
    { rangedStrength: 85, range: 6, air: true, upgradesTo: 'jet_fighter',
      tech: 'advanced_flight', resource: 'oil' }),
  U('jet_fighter', '噴射戰鬥機', 'air', 'air', 7, 100, 0, 700,
    { rangedStrength: 100, range: 8, air: true, tech: 'lasers' }),
  U('jet_bomber', '噴射轟炸機', 'air', 'air', 7, 90, 0, 760,
    { rangedStrength: 105, range: 15, air: true, bombard: true, tech: 'stealth' }),
  U('aircraft_carrier', '航空母艦', 'navalMelee', 'sea', 6, 65, 4, 660,
    { carrierCapacity: 2, tech: 'advanced_flight', resource: 'oil' }),
  U('mobile_sam', '機動防空飛彈', 'support', 'land', 6, 80, 3, 580,
    { support: true, antiAir: 100, tech: 'guidance_systems' }),
  U('spec_ops', '特種部隊', 'recon', 'land', 6, 65, 3, 600,
    { rangedStrength: 75, range: 1, tech: 'advanced_ballistics' }),
  U('giant_death_robot', '巨型死亡機器人', 'melee', 'land', 8, 130, 3, 1500,
    { tech: 'future_tech', resource: 'uranium' }),
  // ---- 偉人（以單位形式出現） ----
  U('great_general', '大將軍', 'greatPerson', 'land', 1, 0, 4, 0,
    { greatPerson: true, gpType: 'general' }),
  U('great_admiral', '海軍上將', 'greatPerson', 'sea', 2, 0, 4, 0,
    { greatPerson: true, gpType: 'admiral' }),
  U('great_scientist', '大科學家', 'greatPerson', 'land', 1, 0, 4, 0,
    { greatPerson: true, gpType: 'scientist' }),
  U('great_engineer', '大工程師', 'greatPerson', 'land', 1, 0, 4, 0,
    { greatPerson: true, gpType: 'engineer' }),
  U('great_merchant', '大商人', 'greatPerson', 'land', 1, 0, 4, 0,
    { greatPerson: true, gpType: 'merchant' }),
  U('great_writer', '大作家', 'greatPerson', 'land', 2, 0, 4, 0,
    { greatPerson: true, gpType: 'writer' }),
  U('great_artist', '大藝術家', 'greatPerson', 'land', 3, 0, 4, 0,
    { greatPerson: true, gpType: 'artist' }),
  U('great_musician', '大音樂家', 'greatPerson', 'land', 3, 0, 4, 0,
    { greatPerson: true, gpType: 'musician' }),
  U('great_prophet', '大先知', 'greatPerson', 'land', 0, 0, 4, 0,
    { greatPerson: true, gpType: 'prophet' })
].forEach(function (d) { FALLBACK_UNITS[d.id] = d; });
civ.FALLBACK_UNITS = FALLBACK_UNITS;

var CLASS_NAMES = {
  melee: '近戰', ranged: '遠程', cavalry: '騎兵', antiCavalry: '反騎兵',
  siege: '攻城', recon: '偵察', navalMelee: '海軍近戰',
  navalRanged: '海軍遠程', air: '空軍', support: '支援',
  civilian: '平民', religious: '宗教', greatPerson: '偉人'
};
civ.UNIT_CLASS_NAMES_ZH = CLASS_NAMES;
function classNameZh(cls) { return CLASS_NAMES[cls] || str(cls); }
civ.unitClassNameZh = classNameZh;

/* ============================================================
 * 五、單位定義解析（正規化外部資料的欄位命名差異）
 * ============================================================ */

function rawUnitDef(typeId) {
  if (!typeId) return null;
  var data = civ.UNITS;
  if (isArr(data)) {
    for (var i = 0; i < data.length; i++) {
      var d = data[i];
      if (d && (str(d.id) === str(typeId) || str(d.type) === str(typeId) ||
          str(d.key) === str(typeId))) return d;
    }
  } else if (isObj(data)) {
    if (data[typeId]) return data[typeId];
    var keys = Object.keys(data);
    for (var j = 0; j < keys.length; j++) {
      var dd = data[keys[j]];
      if (dd && str(dd.id) === str(typeId)) return dd;
    }
  }
  return FALLBACK_UNITS[typeId] || null;
}

function normalizeDef(typeId, raw) {
  if (!raw) return null;
  var fb = FALLBACK_UNITS[typeId] || {};
  function pick() {
    for (var i = 0; i < arguments.length; i++) {
      var v = raw[arguments[i]];
      if (v !== undefined && v !== null) return v;
    }
    for (var j = 0; j < arguments.length; j++) {
      var f = fb[arguments[j]];
      if (f !== undefined && f !== null) return f;
    }
    return undefined;
  }
  var cls = pick('class', 'unitClass', 'category', 'kind') || 'melee';
  var domain = pick('domain') ||
    (cls === 'air' ? 'air' :
      (cls === 'navalMelee' || cls === 'navalRanged') ? 'sea' : 'land');
  var strength = num(pick('strength', 'combatStrength', 'meleeStrength', 'power'), 0);
  var ranged = pick('rangedStrength', 'rangeStrength', 'bombardStrength');
  var def = {
    id: str(pick('id', 'type', 'key') || typeId),
    name: str(pick('name', 'nameZh', 'label') || typeId),
    'class': cls,
    domain: domain,
    era: num(pick('era'), 0),
    strength: strength,
    rangedStrength: ranged === undefined ? null : num(ranged),
    range: num(pick('range', 'attackRange'), ranged === undefined ? 1 : 2),
    movement: num(pick('movement', 'moves', 'maxMoves', 'move'), 2),
    cost: num(pick('cost', 'productionCost', 'prodCost'), 0),
    upkeep: num(pick('upkeep', 'maintenance', 'goldPerTurn'), 0),
    tech: pick('tech', 'requiredTech', 'unlockTech') || null,
    civic: pick('civic', 'requiredCivic', 'unlockCivic') || null,
    resource: pick('resource', 'requiredResource', 'strategicResource') || null,
    upgradesTo: pick('upgradesTo', 'upgradeTo', 'upgrades') || null,
    charges: num(pick('charges', 'buildCharges'), 0),
    spreadCharges: num(pick('spreadCharges'), 0),
    religiousStrength: num(pick('religiousStrength', 'theologyStrength'), 0),
    faithCost: num(pick('faithCost'), 0),
    antiAir: num(pick('antiAir', 'antiAirStrength'), 0),
    carrierCapacity: num(pick('carrierCapacity', 'airCapacity'), 0),
    bombard: !!(pick('bombard') || cls === 'siege'),
    civilian: !!(pick('civilian') || cls === 'civilian'),
    support: !!(pick('support') || cls === 'support'),
    religious: !!(pick('religious') || cls === 'religious'),
    greatPerson: !!(pick('greatPerson') || cls === 'greatPerson'),
    gpType: pick('gpType', 'greatPersonType') || null,
    stealth: !!pick('stealth'),
    hover: !!pick('hover'),
    coastalRaid: !!pick('coastalRaid'),
    spy: !!pick('spy'),
    raw: raw
  };
  def.military = !def.civilian && !def.support && !def.religious &&
    !def.greatPerson && def.strength > 0;
  if (def.domain === 'air') def.movement = 0; // 空軍以作戰半徑計，不走地面移動
  return def;
}

// civ.unitDef(unitOrType)：接受單位物件或 type id 字串。
function unitDef(unitOrType) {
  var typeId = isObj(unitOrType) ? unitOrType.type : unitOrType;
  if (!typeId) return null;
  return normalizeDef(typeId, rawUnitDef(typeId));
}
civ.unitDef = unitDef;
civ.unitTypeExists = function (typeId) { return !!rawUnitDef(typeId); };
civ.allUnitTypes = function () {
  var ids = {};
  Object.keys(FALLBACK_UNITS).forEach(function (k) { ids[k] = true; });
  var data = civ.UNITS;
  if (isArr(data)) data.forEach(function (d) { if (d && d.id) ids[d.id] = true; });
  else if (isObj(data)) Object.keys(data).forEach(function (k) { ids[k] = true; });
  return Object.keys(ids);
};

function isMilitary(unit) {
  var d = unitDef(unit);
  return !!d && d.military;
}
function isCivilian(unit) {
  var d = unitDef(unit);
  return !!d && (d.civilian || d.greatPerson);
}
function isSupport(unit) {
  var d = unitDef(unit);
  return !!d && d.support;
}
function isReligious(unit) {
  var d = unitDef(unit);
  return !!d && d.religious;
}
function isNaval(unit) {
  var d = unitDef(unit);
  return !!d && d.domain === 'sea';
}
function isAir(unit) {
  var d = unitDef(unit);
  return !!d && d.domain === 'air';
}
function isRanged(unit) {
  var d = unitDef(unit);
  return !!d && d.rangedStrength !== null && d.range >= 1 &&
    (d['class'] === 'ranged' || d['class'] === 'siege' ||
     d['class'] === 'navalRanged' || d['class'] === 'air' ||
     d['class'] === 'recon' && d.rangedStrength > d.strength);
}
civ.isMilitaryUnit = isMilitary;
civ.isCivilianUnit = isCivilian;
civ.isSupportUnit = isSupport;
civ.isReligiousUnit = isReligious;
civ.isNavalUnit = isNaval;
civ.isAirUnit = isAir;
civ.isRangedUnit = isRanged;

// 堆疊槽位：每格 1 軍事 + 1 平民；支援／宗教／偉人／空軍各有例外槽。
function stackingSlot(unitOrType) {
  var d = unitDef(unitOrType);
  if (!d) return 'military';
  if (d.domain === 'air') return 'air';
  if (d.support) return 'support';
  if (d.greatPerson) return 'greatPerson';
  if (d.religious) return 'religious';
  if (d.civilian) return 'civilian';
  return 'military';
}
civ.stackingSlot = stackingSlot;

/* ============================================================
 * 六、生成／移除／查詢
 * ============================================================ */

function unitsAt(game, q, r) {
  return unitsOf(game).filter(function (u) {
    return u && num(u.q) === num(q) && num(u.r) === num(r) && num(u.hp, 100) > 0;
  });
}
civ.unitsAt = unitsAt;

function slotOccupied(game, pid, typeId, q, r, ignoreUnitId) {
  var slot = stackingSlot(typeId);
  var here = unitsAt(game, q, r);
  for (var i = 0; i < here.length; i++) {
    var u = here[i];
    if (ignoreUnitId !== undefined && str(u.id) === str(ignoreUnitId)) continue;
    if (stackingSlot(u) !== slot) continue;
    // 同槽位：不論敵我都不可再放（敵軍佔據更不可）。
    return u;
  }
  return null;
}
function canStackAt(game, pid, typeId, q, r, ignoreUnitId) {
  return !slotOccupied(game, pid, typeId, q, r, ignoreUnitId);
}
civ.canStackAt = canStackAt;

// 找最近的合法生成格（城市生產時中心被佔據的備援）。
function findSpawnTile(game, pid, typeId, q, r, maxRadius) {
  maxRadius = maxRadius === undefined ? 2 : maxRadius;
  var def = unitDef(typeId);
  if (!def) return null;
  for (var rad = 0; rad <= maxRadius; rad++) {
    var cells = ring({ q: q, r: r }, rad);
    for (var i = 0; i < cells.length; i++) {
      var c = cells[i];
      var t = tileAt(game, c.q, c.r);
      if (tilesOf(game).length && !t) continue;
      if (t && isImpassableTile(t) && def.domain !== 'air') continue;
      if (def.domain === 'sea' && t && !isWaterTile(t) && !cityAt(game, c.q, c.r)) continue;
      if (def.domain === 'land' && t && isWaterTile(t) && rad === 0) continue;
      if (!canStackAt(game, pid, typeId, c.q, c.r)) continue;
      var enemy = unitsAt(game, c.q, c.r).some(function (u) {
        return str(u.owner) !== str(pid) && isMilitary(u);
      });
      if (enemy) continue;
      return c;
    }
  }
  return null;
}
civ.findSpawnTile = findSpawnTile;

var UNIT_NAME_POOL = {
  warrior: ['第一勇士團', '河畔勇士', '山丘守望者'],
  melee: ['第一軍團', '鐵衛隊', '邊境守備隊', '王城禁衛'],
  cavalry: ['疾風騎隊', '草原騎隊', '雷霆騎隊'],
  ranged: ['長弓隊', '神射手隊', '林間射手'],
  navalMelee: ['破浪號', '海鷹號', '潮汐號'],
  navalRanged: ['轟雷號', '遠射號', '鎮海號'],
  air: ['蒼鷹中隊', '雷鳥中隊', '雲端中隊']
};
function defaultUnitName(game, def) {
  var pool = UNIT_NAME_POOL[def.id] || UNIT_NAME_POOL[def['class']];
  if (pool && rngNext(game) < 0.5) return rngPick(game, pool);
  return def.name;
}

// civ.spawnUnit(game, pid, type, q, r, opts)
// opts: {name, hp, xp, level, promotions, charges, religionId, formation,
//        allowStackOverride, findNearby, moves, fortified, gpType, era}
function spawnUnit(game, pid, type, q, r, opts) {
  opts = isObj(opts) ? opts : {};
  var def = unitDef(type);
  if (!def) {
    log(game, '無法生成未知單位類型：' + str(type), 'error');
    return null;
  }
  q = num(q); r = num(r);
  var tile = tileAt(game, q, r);
  if (tilesOf(game).length && !tile && !opts.allowOffMap) {
    log(game, '生成' + def.name + '失敗：目標格不存在。', 'error');
    return null;
  }
  if (tile && isImpassableTile(tile) && def.domain !== 'air' &&
      !opts.allowImpassable) {
    log(game, '生成' + def.name + '失敗：' + tileNameZh(tile) + '不可通行。', 'error');
    return null;
  }
  if (!opts.allowStackOverride && !canStackAt(game, pid, type, q, r)) {
    if (opts.findNearby) {
      var near = findSpawnTile(game, pid, type, q, r, opts.findNearbyRadius);
      if (near) { q = near.q; r = near.r; tile = tileAt(game, q, r); }
      else {
        log(game, '生成' + def.name + '失敗：附近無合法堆疊位置。', 'error');
        return null;
      }
    } else {
      log(game, '生成' + def.name + '失敗：該格已有同類單位（堆疊規則）。', 'error');
      return null;
    }
  }
  var unit = {
    id: opts.id !== undefined ? opts.id : nextId(game, 'unit'),
    owner: pid,
    type: def.id,
    q: q, r: r,
    hp: clamp(num(opts.hp, 100), 1, 100),
    maxHp: 100,
    moves: opts.moves !== undefined ? num(opts.moves) : def.movement,
    maxMoves: def.movement,
    xp: num(opts.xp, 0),
    level: Math.max(1, num(opts.level, 1)),
    promotions: isArr(opts.promotions) ? opts.promotions.slice() : [],
    fortified: !!opts.fortified,
    fortifyTurns: 0,
    embarked: !!(tile && isWaterTile(tile) && def.domain === 'land'),
    charges: opts.charges !== undefined ? num(opts.charges) : def.charges,
    religionId: opts.religionId !== undefined ? opts.religionId : null,
    spreadCharges: opts.spreadCharges !== undefined ?
      num(opts.spreadCharges) : def.spreadCharges,
    sleeping: false,
    alert: false,
    path: null,
    name: opts.name || defaultUnitName(game, def),
    formation: opts.formation || 'single',
    linkedUnitId: null,
    order: null,
    hasAttacked: false,
    gpType: opts.gpType || def.gpType || null,
    basedCityId: opts.basedCityId !== undefined ? opts.basedCityId : null,
    cargo: [],
    createdTurn: num(game && game.turn, 1)
  };
  if (def.domain === 'air') {
    var baseCity = cityAt(game, q, r);
    if (baseCity && unit.basedCityId === null) unit.basedCityId = baseCity.id;
    unit.moves = 1; // 空軍每回合一次行動
    unit.maxMoves = 1;
  }
  unitsOf(game).push(unit);
  if (!opts.silent) {
    log(game, def.name + '「' + unit.name + '」已部署於 (' + q + ',' + r + ')。');
  }
  if (typeof civ.onUnitSpawned === 'function') {
    try { civ.onUnitSpawned(game, unit); } catch (e) { /* hook 失敗不擋生成 */ }
  }
  return unit;
}
civ.spawnUnit = spawnUnit;

function removeUnit(game, unit, reason) {
  var us = unitsOf(game);
  var idx = -1;
  for (var i = 0; i < us.length; i++) {
    if (us[i] === unit || str(us[i].id) === str(unit && unit.id)) { idx = i; break; }
  }
  if (idx === -1) return false;
  var gone = us[idx];
  us.splice(idx, 1);
  // 解除支援連結
  if (gone.linkedUnitId !== null && gone.linkedUnitId !== undefined) {
    var partner = unitById(game, gone.linkedUnitId);
    if (partner && str(partner.linkedUnitId) === str(gone.id)) {
      partner.linkedUnitId = null;
    }
  }
  // 載具被毀：貨艙空軍一併損失
  if (isArr(gone.cargo) && gone.cargo.length) {
    gone.cargo.slice().forEach(function (cid) {
      var c = unitById(game, cid);
      if (c) removeUnit(game, c, '載具被擊沉');
    });
  }
  if (reason) {
    var def = unitDef(gone);
    log(game, (def ? def.name : gone.type) + '「' + (gone.name || '') + '」' + reason + '。');
  }
  return true;
}
// civ.killUnit(game, unit, killer?) — 戰鬥擊殺入口，觸發 hook 與紀錄。
function killUnit(game, unit, killer) {
  if (!unit) return false;
  var def = unitDef(unit);
  var owner = playerById(game, unit.owner);
  if (owner) {
    owner.unitsLost = num(owner.unitsLost) + 1;
  }
  if (killer && isObj(killer)) {
    var kp = playerById(game, killer.owner);
    if (kp) kp.unitsKilled = num(kp.unitsKilled) + 1;
  }
  var ok = removeUnit(game, unit, null);
  if (ok) {
    log(game, (def ? def.name : unit.type) + '「' + (unit.name || '') + '」已被消滅。', 'combat');
    if (typeof civ.onUnitKilled === 'function') {
      try { civ.onUnitKilled(game, unit, killer || null); } catch (e) { /* ignore */ }
    }
  }
  return ok;
}
civ.killUnit = killUnit;
civ.removeUnit = removeUnit;
civ.disbandUnit = function (game, unit) {
  if (!unit) return { ok: false, reason: '單位不存在' };
  var def = unitDef(unit);
  var refund = 0;
  var city = cityAt(game, unit.q, unit.r);
  if (city && str(city.owner) === str(unit.owner) && def) {
    refund = Math.floor(def.cost * 0.25);
    var p = playerById(game, unit.owner);
    if (p) p.gold = num(p.gold) + refund;
  }
  removeUnit(game, unit, '已解散' + (refund ? '，回收 ' + refund + ' 金幣' : ''));
  return { ok: true, refund: refund };
};

function unitsOfPlayer(game, pid) {
  return unitsOf(game).filter(function (u) { return str(u.owner) === str(pid); });
}
civ.unitsOfPlayer = unitsOfPlayer;
function militaryUnitsOf(game, pid) {
  return unitsOfPlayer(game, pid).filter(isMilitary);
}
civ.militaryUnitsOf = militaryUnitsOf;


/* ============================================================
 * 七、晉升資料（fallback）與效果查詢
 * civ.PROMOTIONS 存在時優先；效果鍵統一如下：
 * attack/defense/rangedDefense/vsCity/vsCavalry/vsNaval/vsAir/
 * vsDistrict/flanking/support/move/range/heal/xpBonus（數值加總）
 * ignoreZoC/pillageFree/moveAfterAttack/amphibious（布林）
 * ============================================================ */

function P(id, name, cls, tier, requires, effects, desc) {
  return {
    id: id, name: name, 'class': cls, tier: tier,
    requires: requires || [], effects: effects || {}, desc: desc || ''
  };
}
var FALLBACK_PROMOTIONS = {};
[
  // 近戰
  P('battlecry', '戰吼', 'melee', 1, [], { attack: 7 }, '攻擊時戰鬥力 +7'),
  P('tortoise', '龜甲陣', 'melee', 1, [], { rangedDefense: 10 }, '對遠程攻擊防禦 +10'),
  P('commando', '突擊隊', 'melee', 2, ['battlecry'],
    { move: 1, ignoreZoC: true }, '移動力 +1，忽略敵軍控制區'),
  P('amphibious', '兩棲作戰', 'melee', 2, ['tortoise'],
    { amphibious: true, attack: 5 }, '渡河／登陸攻擊不受懲罰，攻擊 +5'),
  P('zweihander', '雙手劍', 'melee', 3, ['commando'],
    { attack: 7, vsCavalry: 5 }, '攻擊 +7，對騎兵 +5'),
  P('urban_warfare', '城鎮戰', 'melee', 3, ['amphibious'],
    { vsCity: 10, defense: 5 }, '對城市與城區 +10，防禦 +5'),
  P('elite_guard', '精銳衛隊', 'melee', 4, ['zweihander', 'urban_warfare'],
    { attack: 5, defense: 5, heal: 5 }, '攻防 +5，每回合額外回復 5'),
  // 遠程
  P('volley', '齊射', 'ranged', 1, [], { attack: 5, vsCity: -5 },
    '對單位遠程攻擊 +5'),
  P('garrison', '駐防', 'ranged', 1, [], { defense: 10 }, '防禦 +10'),
  P('arrow_storm', '箭雨', 'ranged', 2, ['volley'], { range: 1 }, '射程 +1'),
  P('incendiaries', '燃燒彈', 'ranged', 2, ['garrison'],
    { vsCity: 7, vsDistrict: 7 }, '對城市與城區 +7'),
  P('suppression', '壓制射擊', 'ranged', 3, ['arrow_storm'],
    { attack: 5, flanking: 2 }, '攻擊 +5，側翼加成提升'),
  P('emplacement', '火力陣地', 'ranged', 3, ['incendiaries'],
    { defense: 10, rangedDefense: 5 }, '防禦 +10'),
  P('expert_marksman', '神射手', 'ranged', 4, ['suppression', 'emplacement'],
    { attack: 7, xpBonus: 1 }, '攻擊 +7，經驗加成'),
  // 騎兵
  P('caparison', '馬鎧', 'cavalry', 1, [], { defense: 7 }, '防禦 +7'),
  P('coursers', '疾行', 'cavalry', 1, [], { move: 1 }, '移動力 +1'),
  P('depredation', '劫掠', 'cavalry', 2, ['coursers'],
    { pillageFree: true }, '掠奪不消耗移動力'),
  P('double_envelopment', '雙重包抄', 'cavalry', 2, ['caparison'],
    { flanking: 4, attack: 3 }, '側翼與支援加成翻倍'),
  P('barding', '重甲馬具', 'cavalry', 3, ['caparison'],
    { defense: 7, rangedDefense: 5 }, '防禦 +7'),
  P('marauding', '劫掠者', 'cavalry', 3, ['depredation'],
    { attack: 7, pillageFree: true }, '攻擊 +7，掠奪免費'),
  P('escort_mobility', '護衛機動', 'cavalry', 4, ['barding', 'marauding'],
    { move: 1, moveAfterAttack: true }, '移動力 +1，攻擊後可移動'),
  // 反騎兵
  P('eumolpids', '方陣', 'antiCavalry', 1, [], { vsCavalry: 5, defense: 3 },
    '對騎兵 +5'),
  P('thrust', '突刺', 'antiCavalry', 1, [], { attack: 5 }, '攻擊 +5'),
  P('schiltron', '槍陣', 'antiCavalry', 2, ['eumolpids'],
    { defense: 10 }, '防禦 +10'),
  P('square', '方陣防禦', 'antiCavalry', 2, ['thrust'],
    { vsCavalry: 10 }, '對騎兵 +10'),
  P('redeploy', '重新部署', 'antiCavalry', 3, ['schiltron'],
    { move: 1 }, '移動力 +1'),
  P('choke_points', '扼守要道', 'antiCavalry', 3, ['square'],
    { defense: 7, rangedDefense: 5 }, '防禦 +7'),
  P('hold_the_line', '堅守防線', 'antiCavalry', 4, ['redeploy', 'choke_points'],
    { attack: 5, defense: 5, heal: 5 }, '攻防 +5，額外回復'),
  // 攻城
  P('grape_shot', '霰彈', 'siege', 1, [], { attack: 7 }, '對單位攻擊 +7'),
  P('crew_weapons', '組員武器', 'siege', 1, [], { defense: 7 }, '防禦 +7'),
  P('shrapnel', '破片彈', 'siege', 2, ['grape_shot'],
    { vsDistrict: 7, vsCity: 5 }, '對城區 +7'),
  P('shells', '高爆彈', 'siege', 2, ['crew_weapons'],
    { vsCity: 10 }, '對城市 +10'),
  P('advanced_rangefinding', '先進測距', 'siege', 3, ['shrapnel'],
    { range: 1 }, '射程 +1'),
  P('expert_crew', '專家組員', 'siege', 3, ['shells'],
    { move: 1, attack: 5 }, '移動力 +1，攻擊 +5'),
  P('forward_observers', '前進觀測員', 'siege', 4,
    ['advanced_rangefinding', 'expert_crew'],
    { attack: 5, vsCity: 5 }, '攻擊與對城市 +5'),
  // 偵察
  P('ranger_training', '遊俠訓練', 'recon', 1, [],
    { move: 1, ignoreTerrain: true }, '移動力 +1，忽略地形耗費'),
  P('alpine', '高山訓練', 'recon', 1, [],
    { defense: 5, ignoreTerrain: true }, '丘陵森林防禦提升，忽略地形耗費'),
  P('sentry', '哨戒', 'recon', 2, ['ranger_training'],
    { sight: 1 }, '視野 +1'),
  P('guerrilla', '游擊', 'recon', 2, ['alpine'],
    { moveAfterAttack: true, attack: 5 }, '攻擊後可移動'),
  P('spyglass', '望遠鏡', 'recon', 3, ['sentry'], { sight: 1 }, '視野 +1'),
  P('camouflage', '偽裝', 'recon', 3, ['guerrilla'],
    { rangedDefense: 10, defense: 5 }, '對遠程防禦 +10'),
  P('ambush', '伏擊', 'recon', 4, ['spyglass', 'camouflage'],
    { attack: 10 }, '攻擊 +10'),
  // 海軍近戰
  P('helmsman', '舵手', 'navalMelee', 1, [], { move: 1 }, '移動力 +1'),
  P('embolon', '衝角', 'navalMelee', 1, [], { attack: 7 }, '攻擊 +7'),
  P('rutter', '航海圖', 'navalMelee', 2, ['helmsman'], { sight: 1 }, '視野 +1'),
  P('reinforced_hull', '強化船體', 'navalMelee', 2, ['embolon'],
    { defense: 10 }, '防禦 +10'),
  P('convoy', '護航', 'navalMelee', 3, ['rutter'],
    { support: 3, defense: 5 }, '支援加成提升'),
  P('auxiliary_ships', '輔助艦', 'navalMelee', 3, ['reinforced_hull'],
    { heal: 10 }, '每回合額外回復 10'),
  P('creeping_attack', '潛行攻擊', 'navalMelee', 4, ['convoy', 'auxiliary_ships'],
    { attack: 10, vsNaval: 5 }, '攻擊 +10'),
  // 海軍遠程
  P('line_of_battle', '戰列線', 'navalRanged', 1, [], { attack: 7 }, '攻擊 +7'),
  P('preparatory_fire', '預備射擊', 'navalRanged', 1, [],
    { vsCity: 7, vsDistrict: 7 }, '對城市與城區 +7'),
  P('rolling_barrage', '徐進彈幕', 'navalRanged', 2, ['line_of_battle'],
    { attack: 5, vsNaval: 5 }, '攻擊 +5'),
  P('rangefinding', '測距', 'navalRanged', 2, ['preparatory_fire'],
    { range: 1 }, '射程 +1'),
  P('proximity_fuse', '近炸引信', 'navalRanged', 3, ['rolling_barrage'],
    { vsAir: 10, attack: 5 }, '對空 +10'),
  P('coincidence_rangefinder', '合像測距儀', 'navalRanged', 3, ['rangefinding'],
    { attack: 7 }, '攻擊 +7'),
  P('combined_arms', '聯合作戰', 'navalRanged', 4,
    ['proximity_fuse', 'coincidence_rangefinder'],
    { attack: 5, defense: 5 }, '攻防 +5'),
  // 空軍
  P('strafing', '掃射', 'air', 1, [], { attack: 7 }, '對地面攻擊 +7'),
  P('ace_pilot', '王牌飛行員', 'air', 1, [], { vsAir: 7, defense: 3 },
    '對空 +7'),
  P('torpedo_bomber', '魚雷轟炸', 'air', 2, ['strafing'],
    { vsNaval: 10 }, '對海軍 +10'),
  P('combat_training', '戰鬥訓練', 'air', 2, ['ace_pilot'],
    { defense: 7, vsAir: 5 }, '防禦 +7'),
  P('long_range', '長程作戰', 'air', 3, ['torpedo_bomber'],
    { range: 2 }, '作戰半徑 +2'),
  P('evasive_maneuvers', '迴避機動', 'air', 3, ['combat_training'],
    { defense: 10, rangedDefense: 10 }, '防禦 +10'),
  P('elite_pilot', '精英飛行員', 'air', 4, ['long_range', 'evasive_maneuvers'],
    { attack: 5, defense: 5, xpBonus: 1 }, '攻防 +5')
].forEach(function (p) { FALLBACK_PROMOTIONS[p.id] = p; });
civ.FALLBACK_PROMOTIONS = FALLBACK_PROMOTIONS;

function rawPromotion(id) {
  if (!id) return null;
  var data = civ.PROMOTIONS;
  if (isArr(data)) {
    for (var i = 0; i < data.length; i++) {
      if (data[i] && str(data[i].id) === str(id)) return data[i];
    }
  } else if (isObj(data) && data[id]) {
    return data[id];
  }
  return FALLBACK_PROMOTIONS[id] || null;
}
function promotionDef(id) {
  var raw = rawPromotion(id);
  if (!raw) return null;
  var fb = FALLBACK_PROMOTIONS[id] || {};
  var effects = {};
  [fb.effects, raw.effects, raw.modifiers, raw.bonus, raw.bonuses].forEach(
    function (src) {
      if (isObj(src)) Object.keys(src).forEach(function (k) { effects[k] = src[k]; });
    });
  // 外部資料可能把效果直接攤在頂層（如 attack:+7）
  ['attack', 'defense', 'rangedDefense', 'move', 'range', 'heal', 'vsCity',
   'vsCavalry', 'vsNaval', 'vsAir', 'vsDistrict'].forEach(function (k) {
    if (raw[k] !== undefined && effects[k] === undefined) effects[k] = raw[k];
  });
  return {
    id: str(raw.id || id),
    name: str(raw.name || raw.nameZh || fb.name || id),
    'class': raw['class'] || raw.unitClass || raw.category || fb['class'] || null,
    tier: num(raw.tier !== undefined ? raw.tier : fb.tier, 1),
    requires: isArr(raw.requires) ? raw.requires :
      (isArr(raw.prereq) ? raw.prereq :
        (isArr(raw.prerequisites) ? raw.prerequisites : (fb.requires || []))),
    effects: effects,
    desc: str(raw.desc || raw.description || fb.desc || '')
  };
}
civ.promotionDef = promotionDef;

function hasPromotion(unit, promoId) {
  return !!unit && isArr(unit.promotions) && has(unit.promotions, promoId);
}
civ.hasPromotion = hasPromotion;

// 晉升效果彙總：數值加總、布林任一為真。
function promotionEffect(unit, effectKey) {
  if (!unit || !isArr(unit.promotions)) return 0;
  var total = 0;
  var flag = false;
  var seenFlag = false;
  unit.promotions.forEach(function (pid) {
    var def = promotionDef(pid);
    if (!def) return;
    var v = def.effects[effectKey];
    if (v === undefined) return;
    if (typeof v === 'boolean') { seenFlag = true; flag = flag || v; }
    else total += num(v);
  });
  return seenFlag && total === 0 ? flag : total;
}
civ.promotionEffect = promotionEffect;
function promoFlag(unit, effectKey) {
  return promotionEffect(unit, effectKey) === true ||
    num(promotionEffect(unit, effectKey)) > 0;
}

/* ============================================================
 * 八、政策／光環輔助（移動與戰鬥共用）
 * ============================================================ */

function playerPolicies(player) {
  if (!player) return [];
  var out = [];
  ['policies', 'policyCards', 'activePolicies'].forEach(function (f) {
    if (isArr(player[f])) out = out.concat(player[f]);
    else if (isObj(player[f])) out = out.concat(Object.keys(player[f]));
  });
  if (player.government) out.push(player.government);
  return out;
}
function hasPolicy(game, pid, policyId) {
  var p = playerById(game, pid);
  return has(playerPolicies(p), policyId);
}
civ.unitHasPolicy = hasPolicy;

// 附近友軍大將軍／海軍上將光環（同時代或前後一時代皆生效，簡化）。
function greatPersonAura(game, unit) {
  var def = unitDef(unit);
  var result = { strength: 0, move: 0, source: null };
  if (!def || def.greatPerson) return result;
  var wantType = def.domain === 'sea' ? 'admiral' : 'general';
  unitsOf(game).forEach(function (u) {
    if (str(u.owner) !== str(unit.owner)) return;
    var ud = unitDef(u);
    if (!ud || !ud.greatPerson) return;
    var gp = u.gpType || ud.gpType;
    if (gp !== wantType) return;
    if (hexDistance(unit, u) > 2) return;
    if (result.strength < 5) {
      result.strength = 5;
      result.move = 1;
      result.source = u;
    }
  });
  return result;
}
civ.greatPersonAura = greatPersonAura;

// 支援單位光環：醫療兵回復、觀測氣球射程、攻城槌對城、防空。
function supportAura(game, unit) {
  var result = { heal: 0, range: 0, antiAir: 0, ram: false, siegeTower: false };
  unitsAt(game, unit.q, unit.r).concat(
    neighbors(unit.q, unit.r).reduce(function (acc, c) {
      return acc.concat(unitsAt(game, c.q, c.r));
    }, [])
  ).forEach(function (u) {
    if (str(u.owner) !== str(unit.owner)) return;
    var same = num(u.q) === num(unit.q) && num(u.r) === num(unit.r);
    if (u.type === 'medic' && hexDistance(unit, u) <= 1) result.heal = Math.max(result.heal, 20);
    if (u.type === 'guru' && hexDistance(unit, u) <= 1) result.heal = Math.max(result.heal, 20);
    if (u.type === 'observation_balloon' && same) result.range = Math.max(result.range, 1);
    if (u.type === 'battering_ram' && same) result.ram = true;
    if (u.type === 'siege_tower' && same) result.siegeTower = true;
    var ud = unitDef(u);
    if (ud && ud.antiAir > 0 && hexDistance(unit, u) <= 1) {
      result.antiAir = Math.max(result.antiAir, ud.antiAir);
    }
  });
  return result;
}
civ.supportAura = supportAura;

/* ============================================================
 * 九、移動力與地形耗費
 * ============================================================ */

function baseMovePoints(game, unit) {
  var def = unitDef(unit);
  if (!def) return 0;
  if (def.domain === 'air') return 1;
  var pts = def.movement + num(promotionEffect(unit, 'move'));
  pts += greatPersonAura(game, unit).move;
  if (hasPolicy(game, unit.owner, 'logistics')) pts += 1;
  if (unit.formation === 'corps' || unit.formation === 'army') pts += 0;
  return Math.max(0, pts);
}
civ.baseMovePoints = baseMovePoints;

function terrainMoveCost(game, unit, tile) {
  var def = unitDef(unit);
  if (!tile) return Infinity;
  if (isImpassableTile(tile) && !(def && def.hover)) return Infinity;
  if (def && def.domain === 'sea') {
    if (isWaterTile(tile)) return 1;
    if (cityAt(game, tile.q, tile.r)) return 1; // 港口／運河城市
    return Infinity;
  }
  if (isWaterTile(tile)) return 1; // 登船後水上移動
  if (promoFlag(unit, 'ignoreTerrain')) return 1;
  var cost = 1;
  var terrain = terrainOf(tile);
  if (terrain === 'snow' || terrain === 'tundra') cost = 1;
  if (isHillsTile(tile)) cost += 1;
  var feat = featureOf(tile);
  if (feat === 'forest' || feat === 'jungle' || feat === 'rainforest') cost += 1;
  if (feat === 'marsh') cost += 1;
  if (feat === 'floodplain' || feat === 'floodplains') cost += 0;
  if (tile.railroad) return 0.25;
  if (tile.road) {
    var roadLevel = typeof tile.road === 'number' ? tile.road : 1;
    var roadCost = roadLevel >= 3 ? 0.5 : roadLevel === 2 ? 0.75 : 1;
    // 道路抵銷地形耗費（橋樑跨河另計）
    cost = Math.min(cost, roadCost === 1 ? 1 : roadCost);
    if (roadLevel >= 2) cost = roadCost;
  }
  return cost;
}

// 是否跨河：目標有河、來源無河、且無道路橋樑（兩格皆有路視為有橋）。
function crossesRiver(fromTile, toTile) {
  if (!fromTile || !toTile) return false;
  if (!toTile.river) return false;
  if (fromTile.river) return false;
  if (fromTile.road && toTile.road) return false;
  return true;
}
civ.crossesRiver = crossesRiver;

// civ.unitMoveCost(game, unit, from, to)：from/to 可為 tile 或 {q,r}。
// 跨河以 +2 呈現於靜態耗費；實際移動時跨河耗盡剩餘移動力（見 moveUnit）。
function unitMoveCost(game, unit, from, to) {
  var fromTile = from && from.terrain !== undefined ? from :
    tileAt(game, num(from && from.q), num(from && from.r));
  var toTile = to && to.terrain !== undefined ? to :
    tileAt(game, num(to && to.q), num(to && to.r));
  if (typeof civ.movementCost === 'function') {
    try {
      var hooked = civ.movementCost(game, unit, fromTile, toTile);
      if (isFinite(hooked) && hooked > 0) return hooked;
    } catch (e) { /* fallback */ }
  }
  if (!toTile) return Infinity;
  var cost = terrainMoveCost(game, unit, toTile);
  if (!isFinite(cost)) return cost;
  var def = unitDef(unit);
  if (def && def.domain === 'land' && fromTile &&
      isWaterTile(fromTile) !== isWaterTile(toTile)) {
    cost += 1; // 登船／登陸額外耗費
  }
  if (crossesRiver(fromTile, toTile) && !promoFlag(unit, 'amphibious')) {
    cost += 2;
  }
  return cost;
}
civ.unitMoveCost = unitMoveCost;

/* ============================================================
 * 十、進入地格規則（登船／國界／敵軍）
 * ============================================================ */

// civ.canEmbark(game, unit, tile?)：陸軍登船科技檢查。
function canEmbark(game, unit, tile) {
  var def = unitDef(unit);
  if (!def || def.domain !== 'land') return false;
  if (def.civilian && unit.type !== 'settler' && unit.type !== 'builder' &&
      unit.type !== 'trader') {
    // 一般平民仍可登船（簡化），偉人除外
    if (def.greatPerson) return false;
  }
  var ocean = tile ? isOceanTile(tile) : false;
  if (ocean) {
    return hasTech(game, unit.owner, 'cartography') ||
      hasTech(game, unit.owner, 'square_rigging') ||
      hasTech(game, unit.owner, 'steam_power');
  }
  return hasTech(game, unit.owner, 'shipbuilding') ||
    hasTech(game, unit.owner, 'sailing') && unit.type === 'settler' ||
    hasTech(game, unit.owner, 'cartography');
}
civ.canEmbark = canEmbark;

function tileOwnerId(game, tile) {
  if (!tile) return null;
  if (tile.owner !== undefined && tile.owner !== null) return tile.owner;
  var city = cityAt(game, tile.q, tile.r);
  return city ? city.owner : null;
}

function canEnterTileDetailed(game, unit, q, r, opts) {
  opts = isObj(opts) ? opts : {};
  var def = unitDef(unit);
  if (!def) return { ok: false, reason: '未知單位' };
  q = num(q); r = num(r);
  if (!inBounds(game, q, r)) return { ok: false, reason: '超出地圖邊界' };
  var tile = tileAt(game, q, r);
  if (!tile && tilesOf(game).length) return { ok: false, reason: '地格不存在' };
  if (tile && isImpassableTile(tile) && def.domain !== 'air' && !def.hover) {
    return { ok: false, reason: tileNameZh(tile) + '不可通行' };
  }
  var city = cityAt(game, q, r);
  if (def.domain === 'air') {
    // 空軍只能駐紮城市／機場／航母，飛行本身以作戰半徑處理
    if (opts.forBasing) {
      var aerodrome = tile && lower(tile.district) === 'aerodrome';
      if (city && str(city.owner) === str(unit.owner)) return { ok: true, tile: tile };
      if (aerodrome && tileOwnerId(game, tile) !== null &&
          str(tileOwnerId(game, tile)) === str(unit.owner)) {
        return { ok: true, tile: tile };
      }
      return { ok: false, reason: '空軍須駐紮於己方城市或機場城區' };
    }
    return { ok: true, tile: tile };
  }
  if (def.domain === 'sea') {
    if (tile && !isWaterTile(tile) && !city) {
      return { ok: false, reason: '海軍單位只能在水域或港口城市移動' };
    }
    if (city && str(city.owner) !== str(unit.owner) &&
        !isAllied(game, unit.owner, city.owner) && !opts.allowEnemyCity) {
      return { ok: false, reason: '敵方城市須以攻擊攻陷，不能直接進入' };
    }
  }
  if (def.domain === 'land' && tile && isWaterTile(tile) && !city) {
    if (!canEmbark(game, unit, tile)) {
      return {
        ok: false,
        reason: isOceanTile(tile) ?
          '需要「製圖學」科技才能進入海洋' :
          '需要「造船」科技才能登船'
      };
    }
  }
  // 國界：閉關領土不可進入（戰爭／同盟／開放邊界除外）
  var owner = tileOwnerId(game, tile);
  // 商人、宗教單位與偉人可穿越未開放邊界（文明系列規則）
  var ignoresBorders = unit.type === 'trader' || def.religious ||
    def.greatPerson;
  if (owner !== null && owner !== undefined &&
      str(owner) !== str(unit.owner) && !opts.ignoreBorders &&
      !ignoresBorders) {
    if (!hasOpenBorders(game, unit.owner, owner)) {
      return { ok: false, reason: '對方未開放邊界，不能進入其領土' };
    }
  }
  if (city && str(city.owner) !== str(unit.owner) &&
      !isAllied(game, unit.owner, city.owner) && !opts.allowEnemyCity) {
    if (isAtWar(game, unit.owner, city.owner)) {
      return { ok: false, reason: '敵方城市須以近戰攻擊攻陷' };
    }
    return { ok: false, reason: '不能進入他國城市' };
  }
  // 堆疊與敵軍佔據
  var here = unitsAt(game, q, r);
  for (var i = 0; i < here.length; i++) {
    var other = here[i];
    if (str(other.id) === str(unit.id)) continue;
    var enemy = str(other.owner) !== str(unit.owner) &&
      !isAllied(game, unit.owner, other.owner);
    if (enemy && isMilitary(other) && def.domain !== 'air') {
      return {
        ok: false, reason: '該格有敵軍，須先攻擊', enemyUnit: other
      };
    }
    if (stackingSlot(other) === stackingSlot(unit) && !opts.ignoreStacking) {
      if (enemy && (isCivilian(other) || isSupport(other)) &&
          isMilitary(unit)) {
        continue; // 可俘虜平民／支援單位
      }
      return { ok: false, reason: '該格已有同類單位（堆疊規則）', blockingUnit: other };
    }
  }
  var fromTile = tileAt(game, unit.q, unit.r);
  return {
    ok: true, tile: tile, city: city,
    cost: unitMoveCost(game, unit, fromTile || unit, tile || { q: q, r: r })
  };
}
civ.canEnterTileDetailed = canEnterTileDetailed;
function canEnterTile(game, unit, q, r, opts) {
  return canEnterTileDetailed(game, unit, q, r, opts).ok;
}
civ.canEnterTile = canEnterTile;

/* ============================================================
 * 十一、控制區（Zone of Control）
 * ============================================================ */

function exertsZoC(game, unit) {
  var def = unitDef(unit);
  if (!def || !def.military) return false;
  if (unit.embarked) return false;
  if (def.domain === 'air') return false;
  if (unit.type === 'scout' || def['class'] === 'recon') return false;
  return true;
}
civ.exertsZoC = exertsZoC;
function isInEnemyZoC(game, unit, q, r) {
  if (promoFlag(unit, 'ignoreZoC')) return false;
  var cells = neighbors(q, r);
  for (var i = 0; i < cells.length; i++) {
    var here = unitsAt(game, cells[i].q, cells[i].r);
    for (var j = 0; j < here.length; j++) {
      var other = here[j];
      if (str(other.owner) === str(unit.owner)) continue;
      if (isAllied(game, unit.owner, other.owner)) continue;
      if (!isAtWar(game, unit.owner, other.owner)) continue;
      if (exertsZoC(game, other)) return true;
    }
  }
  // 敵方城市亦產生控制區
  var cityCells = neighbors(q, r);
  for (var k = 0; k < cityCells.length; k++) {
    var city = cityAt(game, cityCells[k].q, cityCells[k].r);
    if (city && str(city.owner) !== str(unit.owner) &&
        isAtWar(game, unit.owner, city.owner)) return true;
  }
  return false;
}
civ.isInEnemyZoC = isInEnemyZoC;

/* ============================================================
 * 十二、尋路（A* fallback）與可達範圍（Dijkstra）
 * ============================================================ */

function normalizePath(raw, unit) {
  if (!isArr(raw) || !raw.length) return null;
  var path = [];
  for (var i = 0; i < raw.length; i++) {
    var step = raw[i];
    if (isArr(step)) path.push({ q: num(step[0]), r: num(step[1]) });
    else if (isObj(step)) path.push({ q: num(step.q), r: num(step.r) });
    else return null;
  }
  // 去掉起點本身
  if (path.length && num(path[0].q) === num(unit.q) &&
      num(path[0].r) === num(unit.r)) path.shift();
  // 驗證相鄰性，否則視為無效 hook 結果
  var prev = { q: num(unit.q), r: num(unit.r) };
  for (var j = 0; j < path.length; j++) {
    if (hexDistance(prev, path[j]) !== 1) return null;
    prev = path[j];
  }
  return path;
}

function findPathLocal(game, unit, destQ, destR, opts) {
  opts = isObj(opts) ? opts : {};
  var start = { q: num(unit.q), r: num(unit.r) };
  var dest = { q: num(destQ), r: num(destR) };
  if (sameTile(start, dest)) return [];
  var open = [{ q: start.q, r: start.r, g: 0, f: hexDistance(start, dest) }];
  var cameFrom = {};
  var gScore = {};
  gScore[key(start.q, start.r)] = 0;
  var visited = 0;
  var maxVisited = num(opts.maxVisited, 4000);
  while (open.length && visited < maxVisited) {
    open.sort(function (a, b) { return a.f - b.f; });
    var current = open.shift();
    visited++;
    if (sameTile(current, dest)) {
      var path = [];
      var node = current;
      while (!sameTile(node, start)) {
        path.unshift({ q: node.q, r: node.r });
        node = cameFrom[key(node.q, node.r)];
        if (!node) return null;
      }
      return path;
    }
    var fromTile = tileAt(game, current.q, current.r);
    var cells = neighbors(current.q, current.r);
    for (var i = 0; i < cells.length; i++) {
      var c = cells[i];
      var isDest = sameTile(c, dest);
      var check = canEnterTileDetailed(game, unit, c.q, c.r, {
        ignoreStacking: isDest && opts.allowOccupiedDest,
        allowEnemyCity: isDest && opts.allowEnemyCityDest
      });
      // 路徑中途格：允許穿越友軍堆疊格（最終停留才受堆疊限制）
      if (!check.ok && check.blockingUnit &&
          str(check.blockingUnit.owner) === str(unit.owner)) {
        check = { ok: true };
      }
      if (!check.ok) continue;
      var toTile = tileAt(game, c.q, c.r);
      var stepCost = unitMoveCost(game, unit,
        fromTile || current, toTile || c);
      if (!isFinite(stepCost)) continue;
      // 跨河在尋路階段以較高耗費估計，避免無謂繞河
      var tentative = current.g + stepCost;
      var k = key(c.q, c.r);
      if (gScore[k] === undefined || tentative < gScore[k]) {
        gScore[k] = tentative;
        cameFrom[k] = { q: current.q, r: current.r };
        open.push({
          q: c.q, r: c.r, g: tentative,
          f: tentative + hexDistance(c, dest)
        });
      }
    }
  }
  return null;
}

// civ.findPath 若由地圖模組提供則優先（呼叫時參照），否則本地 A*。
// 注意：不可覆寫 civ.findPath 本身，以免與地圖模組互相覆蓋。
function findUnitPath(game, unit, destQ, destR, opts) {
  if (typeof civ.findPath === 'function') {
    try {
      var raw = civ.findPath(game, unit, destQ, destR);
      var normalized = normalizePath(raw, unit);
      if (normalized) return normalized;
    } catch (e) { /* fallback */ }
  }
  return findPathLocal(game, unit, destQ, destR, opts);
}
civ.findUnitPath = findUnitPath;

// civ.availableMoves(game, unit) → { 'q,r': {q,r,cost,movesLeft,path} }
function availableMoves(game, unit) {
  var result = {};
  if (!unit) return result;
  var def = unitDef(unit);
  if (!def || def.domain === 'air') return result;
  if (typeof civ.reachable === 'function') {
    try {
      var hooked = civ.reachable(game, unit);
      var converted = convertReachable(hooked, unit);
      if (converted && Object.keys(converted).length) return converted;
    } catch (e) { /* fallback */ }
  }
  var startMoves = num(unit.moves);
  if (startMoves <= 0) return result;
  var start = { q: num(unit.q), r: num(unit.r) };
  var best = {};
  best[key(start.q, start.r)] = { q: start.q, r: start.r, cost: 0, path: [] };
  var frontier = [best[key(start.q, start.r)]];
  while (frontier.length) {
    frontier.sort(function (a, b) { return a.cost - b.cost; });
    var node = frontier.shift();
    var remaining = startMoves - node.cost;
    if (remaining <= 0) continue;
    var fromTile = tileAt(game, node.q, node.r);
    var cells = neighbors(node.q, node.r);
    for (var i = 0; i < cells.length; i++) {
      var c = cells[i];
      var check = canEnterTileDetailed(game, unit, c.q, c.r);
      if (!check.ok) continue;
      var toTile = tileAt(game, c.q, c.r);
      var step = terrainMoveCost(game, unit, toTile || c);
      if (!isFinite(step)) continue;
      if (def.domain === 'land' && fromTile && toTile &&
          isWaterTile(fromTile) !== isWaterTile(toTile)) step += 1;
      var river = crossesRiver(fromTile, toTile) &&
        !promoFlag(unit, 'amphibious');
      var zoc = isInEnemyZoC(game, unit, c.q, c.r) &&
        !sameTile(node, start) ? true : isInEnemyZoC(game, unit, c.q, c.r);
      // 跨河／進入控制區：耗盡剩餘移動力（仍可進入該格）
      var newCost = (river || zoc) ? node.cost + remaining : node.cost + step;
      if (newCost > startMoves && node.cost >= startMoves) continue;
      // 移動力不足以支付地形耗費時仍可踏入一格（文明系列規則），
      // 但不得再由此延伸。
      var cappedCost = Math.min(newCost, startMoves + step);
      var k = key(c.q, c.r);
      if (best[k] && best[k].cost <= cappedCost) continue;
      var entry = {
        q: c.q, r: c.r, cost: cappedCost,
        movesLeft: Math.max(0, startMoves - newCost),
        path: node.path.concat([{ q: c.q, r: c.r }]),
        crossesRiver: river, inZoC: zoc
      };
      best[k] = entry;
      if (newCost < startMoves) frontier.push(entry);
    }
  }
  Object.keys(best).forEach(function (k) {
    if (k !== key(start.q, start.r)) result[k] = best[k];
  });
  return result;
}
function convertReachable(hooked, unit) {
  var out = {};
  if (isArr(hooked)) {
    hooked.forEach(function (cell) {
      if (!cell) return;
      var q = isArr(cell) ? num(cell[0]) : num(cell.q);
      var r = isArr(cell) ? num(cell[1]) : num(cell.r);
      out[key(q, r)] = {
        q: q, r: r, cost: num(cell.cost, 1),
        movesLeft: Math.max(0, num(unit.moves) - num(cell.cost, 1)),
        path: isArr(cell.path) ? cell.path : [{ q: q, r: r }]
      };
    });
    return out;
  }
  if (isObj(hooked)) {
    Object.keys(hooked).forEach(function (k) {
      var cell = hooked[k];
      var pos = isObj(cell) && cell.q !== undefined ? cell : parseKey(k);
      out[k] = {
        q: num(pos.q), r: num(pos.r),
        cost: isObj(cell) ? num(cell.cost, 1) : 1,
        movesLeft: Math.max(0, num(unit.moves) -
          (isObj(cell) ? num(cell.cost, 1) : 1)),
        path: isObj(cell) && isArr(cell.path) ? cell.path :
          [{ q: num(pos.q), r: num(pos.r) }]
      };
    });
    return out;
  }
  return null;
}
civ.availableMoves = availableMoves;
civ.reachableTiles = availableMoves;


/* ============================================================
 * 十三、實際移動（逐步執行、俘虜、登船、連結單位跟隨）
 * ============================================================ */

function captureCivilian(game, captor, victim) {
  var vdef = unitDef(victim);
  if (!vdef) return null;
  if (vdef.greatPerson) {
    // 偉人逃回最近的己方城市；無城市則消失
    var cities = citiesOf(game).filter(function (c) {
      return str(c.owner) === str(victim.owner);
    });
    if (cities.length) {
      cities.sort(function (a, b) {
        return hexDistance(victim, a) - hexDistance(victim, b);
      });
      victim.q = cities[0].q;
      victim.r = cities[0].r;
      log(game, '偉人「' + victim.name + '」逃回了 ' +
        (cities[0].name || '首都') + '。');
      return victim;
    }
    removeUnit(game, victim, '已被俘虜');
    return null;
  }
  var oldOwner = victim.owner;
  victim.owner = captor.owner;
  victim.path = null;
  victim.sleeping = false;
  victim.alert = false;
  victim.fortified = false;
  victim.moves = 0;
  if (victim.type === 'settler') {
    victim.type = 'builder';
    victim.charges = 3;
    victim.name = '被俘的建造者';
  }
  if (typeof civ.onUnitCaptured === 'function') {
    try { civ.onUnitCaptured(game, captor, victim, oldOwner); } catch (e) { /* ignore */ }
  }
  log(game, vdef.name + '「' + victim.name + '」已被俘虜。', 'combat');
  return victim;
}
civ.captureCivilian = captureCivilian;

function moveLinkedPartner(game, unit) {
  if (unit.linkedUnitId === null || unit.linkedUnitId === undefined) return;
  var partner = unitById(game, unit.linkedUnitId);
  if (!partner) { unit.linkedUnitId = null; return; }
  if (num(partner.q) === num(unit.q) && num(partner.r) === num(unit.r)) return;
  partner.q = unit.q;
  partner.r = unit.r;
  partner.embarked = unit.embarked;
  partner.moves = Math.min(num(partner.moves), num(unit.moves));
  partner.path = null;
}

// 單步移動；回傳 {ok, reason, cost, stopped}，stopped 表示因河／控制區停下。
function stepUnit(game, unit, q, r) {
  var fromTile = tileAt(game, unit.q, unit.r);
  var toTile = tileAt(game, q, r);
  var check = canEnterTileDetailed(game, unit, q, r);
  if (!check.ok) return { ok: false, reason: check.reason };
  if (num(unit.moves) <= 0) return { ok: false, reason: '移動力不足' };
  var def = unitDef(unit);
  var stepCost = terrainMoveCost(game, unit, toTile || { q: q, r: r });
  if (!isFinite(stepCost)) stepCost = 1;
  var embarkChange = false;
  if (def && def.domain === 'land' && fromTile && toTile &&
      isWaterTile(fromTile) !== isWaterTile(toTile) &&
      !cityAt(game, q, r)) {
    stepCost += 1;
    embarkChange = true;
  }
  var river = crossesRiver(fromTile, toTile) &&
    !promoFlag(unit, 'amphibious');
  var zoc = isInEnemyZoC(game, unit, q, r);
  // 俘虜格上的敵方平民／支援單位
  var victims = unitsAt(game, q, r).filter(function (u) {
    return str(u.owner) !== str(unit.owner) &&
      !isAllied(game, unit.owner, u.owner) &&
      (isCivilian(u) || isSupport(u)) && !isReligious(u);
  });
  victims.forEach(function (v) { captureCivilian(game, unit, v); });
  unit.q = q;
  unit.r = r;
  if (def && def.domain === 'land' && toTile) {
    unit.embarked = isWaterTile(toTile) && !cityAt(game, q, r);
  }
  if (river || zoc) {
    unit.moves = 0;
  } else {
    unit.moves = Math.max(0, num(unit.moves) - stepCost);
  }
  unit.fortified = false;
  unit.fortifyTurns = 0;
  unit.sleeping = false;
  unit.movedThisTurn = true;
  moveLinkedPartner(game, unit);
  if (embarkChange) {
    log(game, '「' + unit.name + '」' + (unit.embarked ? '已登船。' : '已登陸。'));
  }
  return {
    ok: true, cost: stepCost, crossesRiver: river, inZoC: zoc,
    stopped: river || zoc || num(unit.moves) <= 0,
    stopReason: river ? '跨河後移動力耗盡' :
      (zoc ? '進入敵軍控制區，必須停下' : null)
  };
}
civ.stepUnit = stepUnit;

// civ.moveUnit(game, unit, q, r)：沿尋路結果逐步移動至移動力耗盡。
function moveUnit(game, unit, q, r, opts) {
  opts = isObj(opts) ? opts : {};
  if (!unit) return { ok: false, reason: '單位不存在' };
  var def = unitDef(unit);
  if (!def) return { ok: false, reason: '未知單位類型' };
  if (def.domain === 'air') {
    return { ok: false, reason: '空軍請使用重新部署（rebase）或空襲' };
  }
  if (num(unit.moves) <= 0) return { ok: false, reason: '本回合移動力已耗盡' };
  if (unit.hasAttacked && !opts.ignoreAttacked) {
    var canMoveAfter = promoFlag(unit, 'moveAfterAttack') ||
      def['class'] === 'cavalry' || def['class'] === 'recon';
    if (!canMoveAfter) {
      return { ok: false, reason: '攻擊後本回合不能再移動' };
    }
  }
  q = num(q); r = num(r);
  if (num(unit.q) === q && num(unit.r) === r) {
    return { ok: true, moved: 0, path: [], reason: '已在目標格' };
  }
  var destCheck = canEnterTileDetailed(game, unit, q, r);
  if (!destCheck.ok && destCheck.enemyUnit) {
    return {
      ok: false, reason: '目標格有敵軍，請改用攻擊指令',
      enemyUnit: destCheck.enemyUnit
    };
  }
  var path = findUnitPath(game, unit, q, r, opts);
  if (!path || !path.length) {
    return {
      ok: false,
      reason: destCheck.ok ? '找不到可通行的路徑' : destCheck.reason
    };
  }
  var taken = [];
  var stopReason = null;
  for (var i = 0; i < path.length; i++) {
    if (num(unit.moves) <= 0) { stopReason = '移動力耗盡'; break; }
    var step = stepUnit(game, unit, path[i].q, path[i].r);
    if (!step.ok) { stopReason = step.reason; break; }
    taken.push({ q: path[i].q, r: path[i].r });
    if (step.stopped && i < path.length - 1) {
      stopReason = step.stopReason || '移動力耗盡';
      break;
    }
  }
  var arrived = num(unit.q) === q && num(unit.r) === r;
  if (!arrived && stopReason && stopReason.indexOf('堆疊') !== -1) {
    unit.path = null; // 目的地被友軍佔據：停在相鄰格，不再自動續行
  } else if (!arrived && opts.rememberPath !== false) {
    // 未抵達：記住剩餘路徑，下回合自動續行
    var remaining = path.slice(taken.length);
    unit.path = remaining.length ? remaining : null;
  } else if (arrived) {
    unit.path = null;
  }
  if (taken.length && !opts.silent) {
    log(game, '「' + unit.name + '」移動至 (' + unit.q + ',' + unit.r + ')' +
      (arrived ? '。' : '，' + (stopReason || '尚未抵達目的地') + '。'));
  }
  return {
    ok: taken.length > 0, moved: taken.length, path: taken,
    arrived: arrived, movesLeft: num(unit.moves), reason: stopReason
  };
}
civ.moveUnit = moveUnit;

function setUnitPath(game, unit, q, r) {
  if (!unit) return { ok: false, reason: '單位不存在' };
  var path = findUnitPath(game, unit, q, r);
  if (!path) return { ok: false, reason: '找不到可通行的路徑' };
  unit.path = path;
  unit.pathDest = { q: num(q), r: num(r) };
  return { ok: true, path: path, turnsEstimate: estimatePathTurns(game, unit, path) };
}
civ.setUnitPath = setUnitPath;

function estimatePathTurns(game, unit, path) {
  if (!isArr(path) || !path.length) return 0;
  var perTurn = Math.max(1, baseMovePoints(game, unit));
  var total = 0;
  var prev = { q: unit.q, r: unit.r };
  path.forEach(function (step) {
    var c = unitMoveCost(game, unit,
      tileAt(game, prev.q, prev.r) || prev,
      tileAt(game, step.q, step.r) || step);
    total += isFinite(c) ? c : 1;
    prev = step;
  });
  return Math.max(1, Math.ceil(total / perTurn));
}
civ.estimatePathTurns = estimatePathTurns;

// civ.followPath(game, unit)：沿已設定路徑前進（每回合呼叫）。
function followPath(game, unit) {
  if (!unit || !isArr(unit.path) || !unit.path.length) {
    return { ok: false, reason: '無已設定路徑', moved: 0 };
  }
  var taken = [];
  var stopReason = null;
  while (unit.path.length && num(unit.moves) > 0) {
    var next = unit.path[0];
    if (hexDistance(unit, next) !== 1) {
      // 路徑失效（被擊退／傳送）：重新尋路至原目的地
      var dest = unit.path[unit.path.length - 1];
      var repath = findUnitPath(game, unit, dest.q, dest.r);
      if (!repath || !repath.length) {
        unit.path = null;
        return { ok: false, reason: '路徑已失效且無法重新規劃', moved: taken.length };
      }
      unit.path = repath;
      continue;
    }
    var step = stepUnit(game, unit, next.q, next.r);
    if (!step.ok) { stopReason = step.reason; break; }
    taken.push({ q: next.q, r: next.r });
    unit.path.shift();
    if (step.stopped) { stopReason = step.stopReason; break; }
  }
  if (unit.path && !unit.path.length) unit.path = null;
  return {
    ok: taken.length > 0, moved: taken.length, path: taken,
    arrived: !unit.path, movesLeft: num(unit.moves), reason: stopReason
  };
}
civ.followPath = followPath;

function clearUnitPath(unit) {
  if (unit) { unit.path = null; unit.pathDest = null; }
  return { ok: true };
}
civ.clearUnitPath = clearUnitPath;

/* ============================================================
 * 十四、指令：駐紮／睡眠／警戒／治療／跳過
 * ============================================================ */

function fortifyUnit(game, unit) {
  if (!unit) return { ok: false, reason: '單位不存在' };
  if (!isMilitary(unit)) return { ok: false, reason: '只有軍事單位可以駐紮' };
  unit.fortified = true;
  unit.fortifyTurns = Math.max(1, num(unit.fortifyTurns));
  unit.sleeping = false;
  unit.alert = false;
  unit.order = 'fortify';
  unit.path = null;
  unit.moves = 0;
  log(game, '「' + unit.name + '」已駐紮，防禦提升。');
  return { ok: true, defenseBonus: fortifyBonus(unit) };
}
function fortifyBonus(unit) {
  if (!unit || !unit.fortified) return 0;
  return num(unit.fortifyTurns) >= 2 ? 6 : 3;
}
civ.fortifyUnit = fortifyUnit;
civ.fortifyBonus = fortifyBonus;

function sleepUnit(game, unit) {
  if (!unit) return { ok: false, reason: '單位不存在' };
  unit.sleeping = true;
  unit.alert = false;
  unit.order = 'sleep';
  unit.path = null;
  unit.moves = 0;
  return { ok: true };
}
civ.sleepUnit = sleepUnit;

function alertUnit(game, unit) {
  if (!unit) return { ok: false, reason: '單位不存在' };
  if (!isMilitary(unit)) return { ok: false, reason: '只有軍事單位可以警戒' };
  unit.alert = true;
  unit.sleeping = false;
  unit.fortified = true;
  unit.fortifyTurns = Math.max(1, num(unit.fortifyTurns));
  unit.order = 'alert';
  unit.path = null;
  unit.moves = 0;
  return { ok: true };
}
civ.alertUnit = alertUnit;

function healOrder(game, unit) {
  if (!unit) return { ok: false, reason: '單位不存在' };
  if (num(unit.hp, 100) >= 100) return { ok: false, reason: '生命值已滿' };
  unit.order = 'heal';
  unit.fortified = isMilitary(unit);
  unit.fortifyTurns = Math.max(1, num(unit.fortifyTurns));
  unit.sleeping = true;
  unit.path = null;
  unit.moves = 0;
  log(game, '「' + unit.name + '」原地治療中。');
  return { ok: true, healPerTurn: healAmount(game, unit) };
}
civ.healOrder = healOrder;

function wakeUnit(game, unit) {
  if (!unit) return { ok: false, reason: '單位不存在' };
  unit.sleeping = false;
  unit.alert = false;
  if (unit.order === 'sleep' || unit.order === 'alert' ||
      unit.order === 'heal') unit.order = null;
  return { ok: true };
}
civ.wakeUnit = wakeUnit;

function skipUnit(game, unit) {
  if (!unit) return { ok: false, reason: '單位不存在' };
  unit.moves = 0;
  unit.order = 'skip';
  return { ok: true };
}
civ.skipUnit = skipUnit;

var ORDER_NAMES = {
  fortify: '駐紮', sleep: '睡眠', alert: '警戒', heal: '治療',
  skip: '跳過', explore: '自動探索', patrol: '巡邏'
};
function setUnitOrder(game, unit, order) {
  var normalized = lower(order);
  var alias = {
    '駐紮': 'fortify', '睡眠': 'sleep', '警戒': 'alert',
    '治療': 'heal', '跳過': 'skip', '探索': 'explore', '巡邏': 'patrol'
  };
  if (alias[order]) normalized = alias[order];
  switch (normalized) {
    case 'fortify': return fortifyUnit(game, unit);
    case 'sleep': return sleepUnit(game, unit);
    case 'alert': return alertUnit(game, unit);
    case 'heal': return healOrder(game, unit);
    case 'skip': return skipUnit(game, unit);
    case 'explore':
      if (!unit) return { ok: false, reason: '單位不存在' };
      unit.order = 'explore';
      return autoExplore(game, unit);
    case 'patrol':
      if (!unit) return { ok: false, reason: '單位不存在' };
      unit.order = 'patrol';
      return { ok: true };
    default:
      return { ok: false, reason: '未知指令：' + str(order) };
  }
}
civ.setUnitOrder = setUnitOrder;
civ.ORDER_NAMES_ZH = ORDER_NAMES;

/* ============================================================
 * 十五、治療與回合結算
 * ============================================================ */

function healAmount(game, unit) {
  if (!unit) return 0;
  var tile = tileAt(game, unit.q, unit.r);
  var city = cityAt(game, unit.q, unit.r);
  var owner = tileOwnerId(game, tile);
  var amount;
  if (city && str(city.owner) === str(unit.owner)) amount = 20;
  else if (owner !== null && owner !== undefined &&
      str(owner) === str(unit.owner)) amount = 15;
  else if (owner !== null && owner !== undefined &&
      isAtWar(game, unit.owner, owner)) amount = 5;
  else amount = 10;
  amount += supportAura(game, unit).heal;
  amount += num(promotionEffect(unit, 'heal'));
  if (hasPolicy(game, unit.owner, 'field_medicine')) amount += 5;
  var def = unitDef(unit);
  if (def && def.domain === 'sea' && tile && isWaterTile(tile) &&
      owner !== null && str(owner) === str(unit.owner)) amount += 5;
  if (unit.embarked) amount = Math.min(amount, 10);
  return amount;
}
civ.healAmount = healAmount;

function applyHeal(game, unit, amount) {
  if (!unit || num(unit.hp, 100) >= 100) return 0;
  var before = num(unit.hp, 100);
  unit.hp = Math.min(100, before + Math.max(0, num(amount)));
  return unit.hp - before;
}
civ.applyHeal = applyHeal;

function enemyNear(game, unit, radius) {
  radius = radius === undefined ? 2 : radius;
  var found = [];
  unitsOf(game).forEach(function (u) {
    if (str(u.owner) === str(unit.owner)) return;
    if (!isAtWar(game, unit.owner, u.owner)) return;
    if (!isMilitary(u)) return;
    if (hexDistance(unit, u) <= radius) found.push(u);
  });
  return found;
}
civ.enemyNearUnit = enemyNear;

// civ.unitTurn(game, unit)：回合開始結算——
// 重置移動力、警戒喚醒、治療、沿路徑續行、商人自動行走。
function unitTurn(game, unit) {
  var summary = {
    unitId: unit && unit.id, healed: 0, woke: false,
    moved: 0, arrived: false, notes: []
  };
  if (!unit) return summary;
  var def = unitDef(unit);
  // 治療：駐紮／睡眠／治療指令且上回合未移動攻擊
  var resting = unit.fortified || unit.sleeping || unit.order === 'heal';
  if (resting && !unit.movedThisTurn && !unit.hasAttacked &&
      num(unit.hp, 100) < 100) {
    summary.healed = applyHeal(game, unit, healAmount(game, unit));
    if (summary.healed > 0) {
      summary.notes.push('回復 ' + summary.healed + ' 生命值');
      if (num(unit.hp) >= 100 && unit.order === 'heal') {
        unit.order = null;
        unit.sleeping = false;
        summary.woke = true;
        summary.notes.push('已完全康復，自動喚醒');
      }
    }
  }
  if (unit.fortified) unit.fortifyTurns = num(unit.fortifyTurns) + 1;
  // 警戒：敵軍接近自動喚醒
  if (unit.alert) {
    var foes = enemyNear(game, unit, 2);
    if (foes.length) {
      unit.alert = false;
      unit.order = null;
      summary.woke = true;
      summary.notes.push('警戒喚醒：附近發現敵軍');
      log(game, '警戒中的「' + unit.name + '」發現敵軍，已喚醒。', 'alert');
    }
  }
  unit.moves = baseMovePoints(game, unit);
  unit.hasAttacked = false;
  unit.movedThisTurn = false;
  if (def && def.domain === 'air') {
    unit.moves = 1;
    unit.maxMoves = 1;
  } else {
    unit.maxMoves = unit.moves;
  }
  // 沿已設定路徑續行（睡眠／駐紮中不自動移動）
  if (isArr(unit.path) && unit.path.length && !unit.sleeping &&
      !unit.fortified) {
    var followed = followPath(game, unit);
    summary.moved = followed.moved;
    summary.arrived = followed.arrived;
    if (followed.moved) summary.notes.push('沿路徑前進 ' + followed.moved + ' 格');
  }
  // 商人沿貿易路線自動行走
  if (unit.type === 'trader' && isObj(unit.tradeRoute) &&
      isArr(unit.tradeRoute.path) && unit.tradeRoute.path.length) {
    var routeStep = followTradeRoute(game, unit);
    summary.moved += routeStep.moved;
    if (routeStep.completed) summary.notes.push('貿易路線完成一趟');
  }
  // 自動探索
  if (unit.order === 'explore' && num(unit.moves) > 0) {
    var explored = autoExplore(game, unit);
    summary.moved += explored.moved || 0;
  }
  return summary;
}
civ.unitTurn = unitTurn;

function unitsTurn(game, pid) {
  var summaries = [];
  unitsOfPlayer(game, pid).slice().forEach(function (u) {
    summaries.push(unitTurn(game, u));
  });
  return summaries;
}
civ.unitsTurn = unitsTurn;

// 自動探索：朝最近的未知／遠離己方城市方向移動（無迷霧資料時的啟發式）。
function autoExplore(game, unit) {
  if (!unit || num(unit.moves) <= 0) return { ok: false, moved: 0 };
  var def = unitDef(unit);
  if (!def || def.domain === 'air') return { ok: false, moved: 0 };
  var moves = availableMoves(game, unit);
  var keys = Object.keys(moves);
  if (!keys.length) return { ok: false, moved: 0, reason: '無路可走' };
  var ownCities = citiesOf(game).filter(function (c) {
    return str(c.owner) === str(unit.owner);
  });
  var best = null;
  var bestScore = -Infinity;
  keys.forEach(function (k) {
    var cell = moves[k];
    var tile = tileAt(game, cell.q, cell.r);
    var score = 0;
    if (tile && tile.explored === false) score += 50;
    if (tile && tile.exploredBy && isArr(tile.exploredBy) &&
        !has(tile.exploredBy.map(str), str(unit.owner))) score += 50;
    var minCityDist = 99;
    ownCities.forEach(function (c) {
      minCityDist = Math.min(minCityDist, hexDistance(cell, c));
    });
    score += Math.min(minCityDist, 12);
    if (tile && (tile.resource || tile.feature === 'antiquity_site')) score += 4;
    if (tile && isHillsTile(tile)) score += 2;
    score += rngNext(game) * 3;
    if (score > bestScore) { bestScore = score; best = cell; }
  });
  if (!best) return { ok: false, moved: 0 };
  var result = moveUnit(game, unit, best.q, best.r,
    { silent: true, rememberPath: false });
  return { ok: result.ok, moved: result.moved || 0 };
}
civ.autoExplore = autoExplore;


/* ============================================================
 * 十六、戰鬥力計算（完整修正堆疊）
 * ============================================================ */

var DIFFICULTY_AI_BONUS = {
  settler: -2, chieftain: -1, warlord: 0, prince: 0,
  king: 1, emperor: 2, immortal: 3, deity: 4,
  '開拓者': -2, '酋長': -1, '軍閥': 0, '王子': 0,
  '國王': 1, '皇帝': 2, '不朽': 3, '神級': 4
};
function difficultyBonus(game, unit) {
  var player = playerById(game, unit.owner);
  if (!player || !(player.isAI || player.ai || isBarbarianId(unit.owner))) {
    return 0;
  }
  var settings = isObj(game && game.settings) ? game.settings : {};
  var diff = settings.difficulty;
  if (diff === undefined) return 0;
  if (typeof diff === 'number') return clamp(diff - 3, -2, 4);
  var v = DIFFICULTY_AI_BONUS[lower(diff)];
  if (v === undefined) v = DIFFICULTY_AI_BONUS[diff];
  return v === undefined ? 0 : v;
}

function formationBonus(unit) {
  if (!unit) return 0;
  if (unit.formation === 'corps') return 10;
  if (unit.formation === 'army') return 17;
  if (unit.formation === 'fleet') return 10;
  if (unit.formation === 'armada') return 17;
  return 0;
}
civ.formationBonus = formationBonus;

function healthModifier(unit) {
  var hp = clamp(num(unit && unit.hp, 100), 0, 100);
  return -Math.round(10 * (1 - hp / 100));
}

function terrainDefenseBonus(tile) {
  if (!tile || isWaterTile(tile)) return { value: 0, label: null };
  var value = 0;
  var labels = [];
  if (isHillsTile(tile)) { value += 3; labels.push('丘陵'); }
  var feat = featureOf(tile);
  if (feat === 'forest' || feat === 'jungle' || feat === 'rainforest') {
    value += 3;
    labels.push(FEATURE_NAMES[feat] || '林地');
  }
  if (feat === 'marsh') { value -= 2; labels.push('沼澤'); }
  if (feat === 'floodplain' || feat === 'floodplains') {
    value -= 2;
    labels.push('氾濫平原');
  }
  if (tile.district) { value += 2; labels.push('城區'); }
  if (tile.improvement === 'fort' || tile.improvement === 'fortress') {
    value += 4;
    labels.push('堡壘');
  }
  return {
    value: value,
    label: labels.length ? labels.join('・') + '地形防禦' : null
  };
}
civ.terrainDefenseBonus = terrainDefenseBonus;

// 側翼（攻擊方）：目標周圍其他友軍軍事單位，每個 +2。
function flankingBonus(game, attacker, targetPos) {
  var def = unitDef(attacker);
  if (!def || def.domain === 'air') return { count: 0, value: 0 };
  var per = 2 + num(promotionEffect(attacker, 'flanking'));
  var count = 0;
  neighbors(targetPos.q, targetPos.r).forEach(function (c) {
    unitsAt(game, c.q, c.r).forEach(function (u) {
      if (str(u.id) === str(attacker.id)) return;
      if (str(u.owner) !== str(attacker.owner) &&
          !isAllied(game, attacker.owner, u.owner)) return;
      if (isMilitary(u) && !u.embarked) count++;
    });
  });
  return { count: count, value: Math.min(count * per, 12) };
}
// 支援（防守方）：自身周圍友軍軍事單位，每個 +2。
function supportBonus(game, defender) {
  var per = 2 + num(promotionEffect(defender, 'support'));
  var count = 0;
  neighbors(defender.q, defender.r).forEach(function (c) {
    unitsAt(game, c.q, c.r).forEach(function (u) {
      if (str(u.owner) !== str(defender.owner) &&
          !isAllied(game, defender.owner, u.owner)) return;
      if (isMilitary(u) && !u.embarked) count++;
    });
  });
  return { count: count, value: Math.min(count * per, 12) };
}

function policyCombatBonus(game, unit, ctx) {
  var mods = [];
  var def = unitDef(unit);
  if (!def) return mods;
  var policies = playerPolicies(playerById(game, unit.owner));
  function add(id, label, value, cond) {
    if (has(policies, id) && cond) mods.push({ label: label, value: value });
  }
  add('oligarchy', '寡頭政體（近戰）', 4,
    def['class'] === 'melee' || def['class'] === 'antiCavalry');
  add('fascism', '法西斯主義', 5, def.military);
  add('wars_of_religion', '宗教戰爭', 4,
    ctx.vsUnit && unit.religionId && ctx.vsUnit.religionId &&
    str(unit.religionId) !== str(ctx.vsUnit.religionId));
  add('crusade', '十字軍', 10, ctx.inForeignReligionTerritory === true);
  add('defender_of_the_faith', '信仰捍衛者', 10, ctx.inOwnTerritory === true);
  add('bastions', '堡壘政策', 6, ctx.defending && ctx.inOwnTerritory === true);
  add('strategic_air_force', '戰略空軍', 3, def.domain === 'air');
  add('total_war', '總體戰', 5, def.military && ctx.attacking);
  add('maritime_industries', '海事工業', 3, def.domain === 'sea');
  return mods;
}

// civ.unitStrengthBreakdown(game, unit, context)
// context: {attacking, defending, ranged, vsUnit, vsCity, targetTile}
function unitStrengthBreakdown(game, unit, context) {
  var ctx = isObj(context) ? context : {};
  var def = unitDef(unit);
  var mods = [];
  if (!def) return { total: 0, base: 0, modifiers: mods };
  var useRanged = ctx.ranged && def.rangedStrength !== null;
  var base = useRanged ? def.rangedStrength : def.strength;
  if (ctx.theological) {
    base = def.religiousStrength || def.strength || 100;
  }
  if (unit.embarked && def.domain === 'land') {
    // 登船單位戰鬥力依時代計算，遠低於陸上
    var embarkedBase = 15 + playerEra(game, unit.owner) * 10;
    mods.push({
      label: '登船狀態（運輸船）',
      value: embarkedBase - base
    });
    base = embarkedBase;
  }
  var total = base;
  function add(label, value) {
    if (!value) return;
    mods.push({ label: label, value: value });
    total += value;
  }
  add(unit.formation === 'army' ? '軍團編制' :
    unit.formation === 'corps' ? '軍級編制' : '編制加成',
    formationBonus(unit));
  add('受損狀態', healthModifier(unit));
  // 地形防禦（僅防守方、陸地）
  if (ctx.defending && def.domain === 'land' && !unit.embarked) {
    var tile = ctx.targetTile || tileAt(game, unit.q, unit.r);
    var terrain = terrainDefenseBonus(tile);
    add(terrain.label || '地形防禦', terrain.value);
    var city = cityAt(game, unit.q, unit.r);
    if (city && str(city.owner) === str(unit.owner)) add('城市駐防', 3);
  }
  if (ctx.defending && unit.fortified) add('駐紮防禦', fortifyBonus(unit));
  // 側翼／支援
  if (ctx.attacking && ctx.targetPos && !useRanged) {
    var flank = flankingBonus(game, unit, ctx.targetPos);
    if (flank.value) {
      add('側翼包抄（' + flank.count + ' 支友軍）', flank.value);
    }
  }
  if (ctx.defending) {
    var support = supportBonus(game, unit);
    if (support.value) {
      add('友軍支援（' + support.count + ' 支）', support.value);
    }
  }
  // 晉升效果
  if (ctx.attacking) add('晉升（攻擊）', num(promotionEffect(unit, 'attack')));
  if (ctx.defending) add('晉升（防禦）', num(promotionEffect(unit, 'defense')));
  if (ctx.defending && ctx.attackerRanged) {
    add('晉升（抗遠程）', num(promotionEffect(unit, 'rangedDefense')));
  }
  if (ctx.vsCity) add('晉升（對城市）', num(promotionEffect(unit, 'vsCity')));
  if (ctx.vsDistrict) {
    add('晉升（對城區）', num(promotionEffect(unit, 'vsDistrict')));
  }
  var vsDef = ctx.vsUnit ? unitDef(ctx.vsUnit) : null;
  if (vsDef && vsDef['class'] === 'cavalry') {
    add('晉升（對騎兵）', num(promotionEffect(unit, 'vsCavalry')));
    if (def['class'] === 'antiCavalry') add('反騎兵兵種優勢', 10);
  }
  if (vsDef && vsDef.domain === 'sea') {
    add('晉升（對海軍）', num(promotionEffect(unit, 'vsNaval')));
    if (useRanged && def.domain === 'land') add('陸上遠程對艦', -5);
  }
  if (vsDef && vsDef.domain === 'air') {
    add('晉升（對空）', num(promotionEffect(unit, 'vsAir')));
  }
  if (def['class'] === 'siege' && ctx.vsCity) add('攻城武器對城市', 5);
  if (useRanged && ctx.vsCity && !def.bombard) {
    add('一般遠程對城牆效果有限', -10);
  }
  if (def.bombard && ctx.vsUnit && !ctx.vsCity) {
    add('轟擊武器對單位', -5);
  }
  // 時代差距（戰鬥力已含時代，此處僅計跨時代壓制的小幅修正）
  if (vsDef) {
    var eraDiff = def.era - vsDef.era;
    if (Math.abs(eraDiff) >= 2) {
      add('時代差距', clamp(eraDiff, -3, 3));
    }
  }
  // 大將軍／海軍上將光環
  var aura = greatPersonAura(game, unit);
  if (aura.strength) {
    add(def.domain === 'sea' ? '海軍上將光環' : '大將軍光環', aura.strength);
  }
  // 政策／政體
  var tileHere = tileAt(game, unit.q, unit.r);
  var ownerHere = tileOwnerId(game, tileHere);
  ctx.inOwnTerritory = ownerHere !== null &&
    str(ownerHere) === str(unit.owner);
  policyCombatBonus(game, unit, ctx).forEach(function (m) {
    add(m.label, m.value);
  });
  // 難度 AI 加成
  add('難度加成（AI）', difficultyBonus(game, unit));
  // 渡河／登陸攻擊懲罰
  if (ctx.attacking && ctx.crossingRiver && !promoFlag(unit, 'amphibious')) {
    add('渡河攻擊', -5);
  }
  if (ctx.attacking && ctx.amphibiousAssault &&
      !promoFlag(unit, 'amphibious')) {
    add('登陸攻擊', -5);
  }
  return { total: Math.max(0, Math.round(total)), base: base, modifiers: mods };
}
civ.unitStrengthBreakdown = unitStrengthBreakdown;

// civ.unitStrength(game, unit, context) → 數字
function unitStrength(game, unit, context) {
  return unitStrengthBreakdown(game, unit, context).total;
}
civ.unitStrength = unitStrength;

/* ============================================================
 * 十七、城市戰鬥力與城牆
 * ============================================================ */

function cityMaxHp(city) { return num(city && city.maxHp, 200); }
function cityHp(city) {
  return city && city.hp !== undefined ? num(city.hp) : cityMaxHp(city);
}
function cityWallMaxHp(city) {
  if (!city) return 0;
  if (city.maxWallHp !== undefined) return num(city.maxWallHp);
  if (typeof city.walls === 'number') return Math.max(city.walls, 100);
  if (city.walls === true) return 100;
  if (city.wallLevel) return num(city.wallLevel) * 100;
  return 0;
}
function cityWallHp(city) {
  if (!city) return 0;
  if (city.wallHp !== undefined) return num(city.wallHp);
  if (typeof city.walls === 'number') return city.walls;
  if (city.walls === true) return 100;
  return 0;
}
function setCityWallHp(city, value) {
  city.wallHp = Math.max(0, num(value));
  if (typeof city.walls === 'number') city.walls = city.wallHp;
}
civ.cityWallHp = cityWallHp;
civ.cityWallMaxHp = cityWallMaxHp;

function cityCombatStrength(game, city) {
  if (typeof civ.cityStrength === 'function') {
    try {
      var hooked = civ.cityStrength(game, city);
      if (isFinite(hooked) && hooked > 0) return Math.round(hooked);
    } catch (e) { /* fallback */ }
  }
  var strength = 15 + num(city.pop, 1) * 1.5;
  if (cityWallMaxHp(city) > 0 && cityWallHp(city) > 0) strength += 5;
  if (city.districts && isArr(city.districts)) {
    strength += Math.min(city.districts.length, 4);
  }
  // 駐軍提升城市戰鬥力（取駐軍與城市兩者較高者加小幅加成）
  var garrison = unitsAt(game, city.q, city.r).filter(function (u) {
    return str(u.owner) === str(city.owner) && isMilitary(u);
  })[0];
  if (garrison) {
    var gDef = unitDef(garrison);
    if (gDef) strength = Math.max(strength, gDef.strength - 10);
  }
  var owner = playerById(game, city.owner);
  if (owner && hasPolicy(game, city.owner, 'bastions')) strength += 6;
  return Math.round(strength);
}
civ.cityCombatStrength = cityCombatStrength;

/* ============================================================
 * 十八、傷害公式與經驗值
 * ============================================================ */

// 文明式指數公式：戰鬥力差每 +10，傷害約 ×1.49。
function baseDamage(strengthDiff) {
  return 30 * Math.exp(0.04 * strengthDiff);
}
civ.baseDamage = baseDamage;
function rollDamage(game, strengthDiff) {
  var factor = rngRange(game, 0.8, 1.2);
  // 上限 150：避免跨時代碾壓時出現數百點的顯示數字
  return clamp(Math.round(baseDamage(strengthDiff) * factor), 1, 150);
}
function damageRange(strengthDiff) {
  return {
    min: clamp(Math.round(baseDamage(strengthDiff) * 0.8), 1, 150),
    expected: clamp(Math.round(baseDamage(strengthDiff)), 1, 150),
    max: clamp(Math.round(baseDamage(strengthDiff) * 1.2), 1, 150)
  };
}

var XP_THRESHOLDS = [0, 15, 45, 90, 150, 225, 315, 420, 550, 700];
civ.XP_THRESHOLDS = XP_THRESHOLDS;
function levelForXp(xp) {
  var level = 1;
  for (var i = 1; i < XP_THRESHOLDS.length; i++) {
    if (num(xp) >= XP_THRESHOLDS[i]) level = i + 1;
  }
  return level;
}
civ.levelForXp = levelForXp;
function xpToNextLevel(unit) {
  var level = num(unit && unit.level, 1);
  if (level >= XP_THRESHOLDS.length) return null;
  return Math.max(0, XP_THRESHOLDS[level] - num(unit.xp));
}
civ.xpToNextLevel = xpToNextLevel;
function pendingPromotions(unit) {
  if (!unit) return 0;
  var taken = isArr(unit.promotions) ? unit.promotions.length : 0;
  return Math.max(0, num(unit.level, 1) - 1 - taken);
}
civ.pendingPromotions = pendingPromotions;

function gainXp(game, unit, amount, reason) {
  if (!unit || !isMilitary(unit)) return { gained: 0, leveledUp: false };
  var bonus = num(promotionEffect(unit, 'xpBonus'));
  var total = Math.max(0, Math.round(num(amount) * (1 + bonus * 0.25)));
  if (hasPolicy(game, unit.owner, 'military_tradition')) {
    total = Math.round(total * 1.25);
  }
  var beforeLevel = num(unit.level, 1);
  unit.xp = num(unit.xp) + total;
  unit.level = Math.max(beforeLevel, levelForXp(unit.xp));
  var leveled = unit.level > beforeLevel;
  if (leveled) {
    log(game, '「' + unit.name + '」晉升至 ' + unit.level +
      ' 級，可選擇晉升！', 'promotion');
    if (typeof civ.onUnitLevelUp === 'function') {
      try { civ.onUnitLevelUp(game, unit); } catch (e) { /* ignore */ }
    }
  }
  return { gained: total, leveledUp: leveled, level: unit.level, reason: reason };
}
civ.gainXp = gainXp;

function damageUnit(game, unit, amount, source) {
  if (!unit) return { died: false, damage: 0 };
  var dmg = Math.max(0, Math.round(num(amount)));
  unit.hp = num(unit.hp, 100) - dmg;
  if (unit.hp <= 0) {
    unit.hp = 0;
    killUnit(game, unit, source || null);
    return { died: true, damage: dmg };
  }
  return { died: false, damage: dmg, hpLeft: unit.hp };
}
civ.damageUnit = damageUnit;

/* ============================================================
 * 十九、攻擊模式、射程與目標解析
 * ============================================================ */

function attackRange(game, unit) {
  var def = unitDef(unit);
  if (!def) return 0;
  var range = def.range;
  range += num(promotionEffect(unit, 'range'));
  range += supportAura(game, unit).range;
  if (def.domain === 'air') range = def.range + num(promotionEffect(unit, 'range'));
  return Math.max(1, range);
}
civ.attackRange = attackRange;

function attackMode(game, attacker, targetUnit, targetCity) {
  var def = unitDef(attacker);
  if (!def) return null;
  if (def.religious && targetUnit && isReligious(targetUnit)) {
    return 'theological';
  }
  if (def.domain === 'air') return 'air';
  if (def.bombard && targetCity) return 'bombard';
  if (def.rangedStrength !== null &&
      (def['class'] === 'ranged' || def['class'] === 'siege' ||
       def['class'] === 'navalRanged')) return 'ranged';
  if (def['class'] === 'recon' && def.rangedStrength !== null &&
      def.rangedStrength > def.strength) return 'ranged';
  if (def['class'] === 'navalMelee' && def.rangedStrength !== null &&
      targetUnit && isNaval(targetUnit)) return 'ranged'; // 潛艇魚雷
  return 'melee';
}
civ.attackMode = attackMode;

// 解析目標：單位物件／城市物件／{q,r} 地格／座標。
function resolveTarget(game, attacker, target, q, r) {
  var result = { unit: null, city: null, q: null, r: null, tile: null };
  if (q !== undefined && r !== undefined) {
    result.q = num(q); result.r = num(r);
  } else if (isObj(target)) {
    result.q = num(target.q); result.r = num(target.r);
    if (target.type && target.owner !== undefined &&
        (target.promotions !== undefined || target.moves !== undefined ||
         unitDef(target))) {
      result.unit = target;
    } else if (target.pop !== undefined || target.walls !== undefined ||
        target.maxHp !== undefined && target.type === undefined) {
      result.city = target;
    }
  }
  if (result.q === null) return result;
  result.tile = tileAt(game, result.q, result.r);
  if (!result.city) result.city = cityAt(game, result.q, result.r);
  if (!result.unit) {
    var here = unitsAt(game, result.q, result.r);
    // 優先敵方軍事單位，其次宗教／平民
    var enemies = here.filter(function (u) {
      return str(u.owner) !== str(attacker.owner) &&
        !isAllied(game, attacker.owner, u.owner);
    });
    result.unit = enemies.filter(isMilitary)[0] ||
      enemies.filter(isReligious)[0] ||
      enemies[0] || null;
    // 攻擊城市時，駐軍先承受？文明規則：攻擊城市本體，駐軍不代受。
    if (result.city && str(result.city.owner) !== str(attacker.owner) &&
        result.unit && str(result.unit.owner) === str(result.city.owner)) {
      result.garrison = result.unit;
      result.unit = null;
    }
  }
  return result;
}
civ.resolveAttackTarget = resolveTarget;

function canAttackDetailed(game, attacker, q, r, opts) {
  opts = isObj(opts) ? opts : {};
  if (!attacker) return { ok: false, reason: '攻擊單位不存在' };
  var def = unitDef(attacker);
  if (!def) return { ok: false, reason: '未知單位類型' };
  if (attacker.hasAttacked && !opts.ignoreAttacked) {
    return { ok: false, reason: '本回合已攻擊過' };
  }
  if (num(attacker.moves) <= 0 && def.domain !== 'air' && !opts.ignoreMoves) {
    return { ok: false, reason: '移動力不足，無法攻擊' };
  }
  if (attacker.embarked) return { ok: false, reason: '登船單位無法主動攻擊' };
  if (!def.military && !def.religious) {
    return { ok: false, reason: def.name + '無法攻擊' };
  }
  var target = resolveTarget(game, attacker, null, q, r);
  if (!target.unit && !target.city) {
    return { ok: false, reason: '目標格沒有可攻擊的敵軍或城市' };
  }
  var targetOwner = target.unit ? target.unit.owner : target.city.owner;
  if (str(targetOwner) === str(attacker.owner) ||
      isAllied(game, attacker.owner, targetOwner)) {
    return { ok: false, reason: '不能攻擊友軍' };
  }
  if (!isAtWar(game, attacker.owner, targetOwner) && !opts.allowPeaceAttack) {
    return { ok: false, reason: '尚未與對方宣戰' };
  }
  var mode = attackMode(game, attacker, target.unit, target.city);
  var dist = hexDistance(attacker, target);
  var range = mode === 'melee' || mode === 'theological' ? 1 :
    attackRange(game, attacker);
  if (dist > range) {
    return {
      ok: false, reason: '超出射程（距離 ' + dist + '，射程 ' + range + '）',
      mode: mode, distance: dist, range: range, target: target
    };
  }
  if (dist === 0) return { ok: false, reason: '不能攻擊自身所在格' };
  return { ok: true, mode: mode, distance: dist, range: range, target: target };
}
civ.canAttackDetailed = canAttackDetailed;
civ.canAttack = function (game, attacker, q, r, opts) {
  return canAttackDetailed(game, attacker, q, r, opts).ok;
};


/* ============================================================
 * 二十、戰鬥預覽
 * civ.combatPreview(game, attacker, defenderTileOrUnitOrCity)
 * ============================================================ */

function combatPreview(game, attacker, defender) {
  var target;
  if (isObj(defender) && defender.q !== undefined) {
    target = resolveTarget(game, attacker, defender);
    // 若直接傳入單位物件，尊重該單位（即使同格有城市）
    if (defender.type && unitDef(defender)) {
      target.unit = defender;
      target.city = null;
      target.q = num(defender.q);
      target.r = num(defender.r);
    }
  } else {
    return { ok: false, reason: '目標無效' };
  }
  if (!target.unit && !target.city) {
    return { ok: false, reason: '目標格沒有可攻擊對象' };
  }
  var def = unitDef(attacker);
  var mode = attackMode(game, attacker, target.unit, target.city);
  var dist = hexDistance(attacker, target);
  var range = mode === 'melee' || mode === 'theological' ? 1 :
    attackRange(game, attacker);
  var fromTile = tileAt(game, attacker.q, attacker.r);
  var toTile = target.tile || tileAt(game, target.q, target.r);
  var crossing = dist === 1 && crossesRiver(fromTile, toTile);
  var amphibiousAssault = dist === 1 && !!attacker.embarked;
  var ranged = mode === 'ranged' || mode === 'bombard' || mode === 'air';
  var atkBreak = unitStrengthBreakdown(game, attacker, {
    attacking: true, ranged: ranged, vsUnit: target.unit,
    vsCity: !!target.city, vsDistrict: !!(toTile && toTile.district),
    targetPos: target, targetTile: toTile,
    crossingRiver: crossing, amphibiousAssault: amphibiousAssault,
    theological: mode === 'theological'
  });
  var defBreak;
  var defenderName;
  var defenderHp;
  if (target.city) {
    var cityStr = cityCombatStrength(game, target.city);
    defBreak = {
      total: cityStr, base: cityStr,
      modifiers: cityWallHp(target.city) > 0 ?
        [{ label: '城牆防禦', value: 5 }] : []
    };
    defenderName = (target.city.name || '城市');
    defenderHp = cityHp(target.city) + cityWallHp(target.city);
  } else {
    defBreak = unitStrengthBreakdown(game, target.unit, {
      defending: true, ranged: false, vsUnit: attacker,
      attackerRanged: ranged, targetTile: toTile,
      theological: mode === 'theological'
    });
    var dDef = unitDef(target.unit);
    defenderName = (dDef ? dDef.name : target.unit.type) +
      '「' + (target.unit.name || '') + '」';
    defenderHp = num(target.unit.hp, 100);
  }
  var diff = atkBreak.total - defBreak.total;
  var dealt = damageRange(diff);
  // 城牆吸收：一般遠程對城牆傷害減半，轟擊全額，近戰先打城牆
  var wallNote = null;
  if (target.city && cityWallHp(target.city) > 0) {
    if (mode === 'ranged' && !def.bombard) {
      dealt = {
        min: Math.ceil(dealt.min / 2), expected: Math.ceil(dealt.expected / 2),
        max: Math.ceil(dealt.max / 2)
      };
      wallNote = '城牆使一般遠程傷害減半';
    } else if (mode === 'bombard' || mode === 'air') {
      wallNote = '轟擊對城牆造成全額傷害';
    } else {
      wallNote = '近戰須先擊破城牆';
    }
    // 攻城槌／攻城塔：近戰無視城牆
    var aura = supportAura(game, attacker);
    if (mode === 'melee' && (aura.ram || aura.siegeTower)) {
      wallNote = aura.ram ? '攻城槌使近戰無視城牆' : '攻城塔使近戰無視城牆';
    }
  }
  var retaliation = null;
  if (mode === 'melee' || mode === 'theological') {
    var retDiff = defBreak.total - atkBreak.total;
    // 防守方反擊以其防守戰鬥力對攻擊方計算
    retaliation = damageRange(retDiff);
  }
  var killChance = 0;
  if (dealt.min >= defenderHp) killChance = 1;
  else if (dealt.max >= defenderHp) {
    killChance = (dealt.max - defenderHp + 1) /
      Math.max(1, dealt.max - dealt.min + 1);
  }
  var verdict;
  if (diff >= 15) verdict = '壓倒性優勢';
  else if (diff >= 7) verdict = '明顯優勢';
  else if (diff >= 2) verdict = '略佔優勢';
  else if (diff >= -2) verdict = '勢均力敵';
  else if (diff >= -7) verdict = '略居劣勢';
  else if (diff >= -15) verdict = '明顯劣勢';
  else verdict = '極度危險';
  return {
    ok: true,
    mode: mode,
    modeName: { melee: '近戰', ranged: '遠程', bombard: '轟擊',
      air: '空襲', theological: '神學戰鬥' }[mode] || mode,
    distance: dist, range: range, inRange: dist <= range,
    attacker: attacker, defender: target.unit || target.city,
    defenderIsCity: !!target.city, defenderName: defenderName,
    attackerStrength: atkBreak.total, defenderStrength: defBreak.total,
    strengthDiff: diff,
    attackerBreakdown: atkBreak, defenderBreakdown: defBreak,
    damage: dealt, retaliation: retaliation,
    defenderHp: defenderHp, killChance: killChance,
    attackerDeathChance: retaliation && retaliation.max >= num(attacker.hp, 100) ?
      (retaliation.min >= num(attacker.hp, 100) ? 1 : 0.5) : 0,
    verdict: verdict, wallNote: wallNote,
    crossingRiver: crossing,
    summary: '「' + attacker.name + '」' +
      ({ melee: '近戰攻擊', ranged: '遠程攻擊', bombard: '轟擊',
         air: '空襲', theological: '神學辯論' }[mode] || '攻擊') +
      defenderName + '：戰鬥力 ' + atkBreak.total + ' 對 ' +
      defBreak.total + '（' + verdict + '），預計造成 ' +
      dealt.min + '–' + dealt.max + ' 傷害' +
      (retaliation ? '，自身承受 ' + retaliation.min + '–' +
        retaliation.max + ' 反擊傷害' : '') + '。'
  };
}
civ.combatPreview = combatPreview;

/* ============================================================
 * 二十一、攻擊執行
 * civ.attack(game, attacker, q, r, opts)
 * ============================================================ */

function captureCityFallback(game, city, newOwner, attacker) {
  var oldOwner = city.owner;
  city.owner = newOwner;
  city.hp = Math.max(1, Math.floor(cityMaxHp(city) * 0.5));
  setCityWallHp(city, 0);
  city.pop = Math.max(1, num(city.pop, 1) - 1);
  city.occupied = true;
  city.loyalty = 50;
  var tile = tileAt(game, city.q, city.r);
  if (tile) tile.owner = newOwner;
  // 周圍領土一併易主（簡化：城市周圍一圈）
  neighbors(city.q, city.r).forEach(function (c) {
    var t = tileAt(game, c.q, c.r);
    if (t && str(t.owner) === str(oldOwner)) t.owner = newOwner;
  });
  log(game, '城市「' + (city.name || '') + '」已被攻陷！', 'combat');
  return { ok: true, oldOwner: oldOwner, city: city };
}
function triggerCaptureCity(game, city, newOwner, attacker) {
  if (typeof civ.captureCity === 'function') {
    try {
      var result = civ.captureCity(game, city, newOwner, attacker);
      if (result !== false && str(city.owner) === str(newOwner)) {
        return { ok: true, viaHook: true, city: city };
      }
      if (result && result.ok) return result;
    } catch (e) { /* fallback */ }
  }
  return captureCityFallback(game, city, newOwner, attacker);
}
civ.captureCityByUnit = triggerCaptureCity;

function attack(game, attacker, q, r, opts) {
  opts = isObj(opts) ? opts : {};
  var check = canAttackDetailed(game, attacker, q, r, opts);
  if (!check.ok) return { ok: false, reason: check.reason };
  var target = check.target;
  var mode = check.mode;
  var preview = combatPreview(game, attacker,
    target.unit || target.city);
  var result = {
    ok: true, mode: mode, preview: preview,
    damageDealt: 0, damageTaken: 0,
    defenderDied: false, attackerDied: false,
    cityCaptured: false, xpGained: 0
  };
  attacker.hasAttacked = true;
  attacker.fortified = false;
  attacker.fortifyTurns = 0;
  attacker.sleeping = false;
  attacker.path = null;
  var def = unitDef(attacker);
  // 空襲：先結算攔截與防空
  if (mode === 'air') {
    var intercept = resolveInterception(game, attacker, target);
    result.interception = intercept;
    if (intercept.damage > 0) {
      var hurt = damageUnit(game, attacker, intercept.damage, null);
      result.damageTaken += intercept.damage;
      if (hurt.died) {
        result.attackerDied = true;
        log(game, '「' + attacker.name + '」在空襲中被擊落。', 'combat');
        return result;
      }
    }
  }
  var diff = preview.strengthDiff;
  var dealt = rollDamage(game, diff);
  // 遠程攻擊城市城牆減傷
  if (target.city && cityWallHp(target.city) > 0 &&
      mode === 'ranged' && !def.bombard) {
    dealt = Math.ceil(dealt / 2);
  }
  result.damageDealt = dealt;
  var defenderUnit = target.unit;
  var defenderCity = target.city;
  if (defenderCity) {
    var aura = supportAura(game, attacker);
    var bypassWalls = mode === 'melee' && (aura.ram || aura.siegeTower);
    var remaining = dealt;
    if (!bypassWalls && cityWallHp(defenderCity) > 0) {
      var wallDamage = Math.min(cityWallHp(defenderCity), remaining);
      setCityWallHp(defenderCity, cityWallHp(defenderCity) - wallDamage);
      remaining -= wallDamage;
      result.wallDamage = wallDamage;
      if (cityWallHp(defenderCity) <= 0) {
        log(game, '「' + (defenderCity.name || '城市') + '」的城牆已被擊破！', 'combat');
      }
    }
    if (remaining > 0) {
      defenderCity.hp = cityHp(defenderCity) - remaining;
      result.cityDamage = remaining;
    }
    if (cityHp(defenderCity) <= 0) {
      if (mode === 'melee') {
        var capture = triggerCaptureCity(game, defenderCity,
          attacker.owner, attacker);
        result.cityCaptured = true;
        result.capture = capture;
        // 攻擊單位進駐城市
        attacker.q = defenderCity.q;
        attacker.r = defenderCity.r;
        attacker.embarked = false;
        moveLinkedPartner(game, attacker);
      } else {
        defenderCity.hp = 1; // 遠程／空襲不能攻陷城市
        result.cityHpLeft = 1;
      }
    }
    log(game, '「' + attacker.name + '」' + preview.modeName + '「' +
      (defenderCity.name || '城市') + '」，造成 ' + dealt + ' 傷害' +
      (result.cityCaptured ? '並攻陷該城！' : '。'), 'combat');
  } else if (defenderUnit) {
    var dDef = unitDef(defenderUnit);
    var hit = damageUnit(game, defenderUnit, dealt, attacker);
    result.defenderDied = hit.died;
    result.defenderHpLeft = hit.died ? 0 : hit.hpLeft;
    log(game, '「' + attacker.name + '」' + preview.modeName +
      (dDef ? dDef.name : '') + '「' + (defenderUnit.name || '') +
      '」，造成 ' + dealt + ' 傷害' + (hit.died ? '並將其消滅！' : '。'),
      'combat');
    // 神學戰鬥：敗者死亡時在其周圍散播勝者宗教壓力
    if (mode === 'theological' && hit.died) {
      applyTheologicalVictory(game, attacker, defenderUnit);
    }
    if (mode === 'theological' && !hit.died) {
      defenderUnit.hp = Math.max(1, num(defenderUnit.hp));
    }
  }
  // 近戰／神學反擊（即使防守方陣亡，仍結算其臨死反擊）
  if ((mode === 'melee' || mode === 'theological') && preview.retaliation) {
    var ret = rollDamage(game, -diff);
    // 城市反擊以城市戰鬥力計，已含於 preview
    var retHit = damageUnit(game, attacker, ret,
      defenderUnit || null);
    result.damageTaken += ret;
    result.attackerDied = retHit.died;
    result.attackerHpLeft = retHit.died ? 0 : retHit.hpLeft;
    if (!retHit.died) {
      log(game, '「' + attacker.name + '」承受 ' + ret + ' 反擊傷害。', 'combat');
    }
  }
  // 經驗值
  if (!result.attackerDied) {
    var xpAmount = mode === 'theological' ? 4 :
      (result.defenderDied || result.cityCaptured ? 8 : 5);
    if (defenderCity && !result.cityCaptured) xpAmount = 4;
    var xpResult = gainXp(game, attacker, xpAmount, 'combat');
    result.xpGained = xpResult.gained;
    result.leveledUp = xpResult.leveledUp;
  }
  if (defenderUnit && !result.defenderDied) {
    gainXp(game, defenderUnit, 4, 'defense');
    // 警戒／睡眠中的防守方被攻擊後喚醒
    defenderUnit.sleeping = false;
    defenderUnit.alert = false;
  }
  // 近戰擊殺後前進佔領該格
  if (mode === 'melee' && result.defenderDied && !result.attackerDied &&
      !result.cityCaptured) {
    var advanceCheck = canEnterTileDetailed(game, attacker, q, r);
    if (advanceCheck.ok) {
      var fromTile = tileAt(game, attacker.q, attacker.r);
      var toTile = tileAt(game, q, r);
      attacker.q = num(q);
      attacker.r = num(r);
      if (def.domain === 'land' && toTile) {
        attacker.embarked = isWaterTile(toTile) && !cityAt(game, q, r);
      }
      moveLinkedPartner(game, attacker);
      result.advanced = true;
      // 佔領格上的敵方平民一併俘虜
      unitsAt(game, q, r).filter(function (u) {
        return str(u.owner) !== str(attacker.owner) &&
          (isCivilian(u) || isSupport(u)) && !isReligious(u);
      }).forEach(function (v) { captureCivilian(game, attacker, v); });
      void fromTile;
    }
  }
  // 移動力消耗：近戰耗盡，遠程耗 1，騎兵保留
  if (!result.attackerDied) {
    if (mode === 'melee' || mode === 'theological') {
      if (def['class'] === 'cavalry' || def['class'] === 'recon' ||
          promoFlag(attacker, 'moveAfterAttack')) {
        attacker.moves = Math.max(0, num(attacker.moves) - 1);
      } else {
        attacker.moves = 0;
      }
    } else if (mode === 'air') {
      attacker.moves = 0;
    } else {
      attacker.moves = Math.max(0, num(attacker.moves) - 1);
    }
    attacker.movedThisTurn = true;
  }
  if (typeof civ.onCombat === 'function') {
    try { civ.onCombat(game, attacker, target, result); } catch (e) { /* ignore */ }
  }
  return result;
}
civ.attack = attack;
civ.unitAttack = attack;

/* ============================================================
 * 二十二、掠奪與劫掠貿易路線
 * ============================================================ */

var PILLAGE_YIELDS = {
  farm: { food: 0, heal: 50, label: '農場（治療單位）' },
  mine: { production: 25, gold: 25, label: '礦場' },
  lumber_mill: { production: 25, label: '伐木場' },
  quarry: { production: 25, gold: 25, label: '採石場' },
  pasture: { food: 0, heal: 50, label: '牧場（治療單位）' },
  plantation: { gold: 50, label: '種植園' },
  camp: { gold: 25, heal: 25, label: '營地' },
  fishing_boats: { gold: 25, heal: 25, label: '漁船' },
  oil_well: { gold: 50, label: '油井' },
  offshore_oil_rig: { gold: 50, label: '海上油井' },
  seaside_resort: { gold: 100, label: '海濱度假村' },
  ski_resort: { gold: 100, label: '滑雪度假村' },
  fort: { gold: 25, label: '堡壘' },
  airstrip: { gold: 25, label: '簡易機場' },
  missile_silo: { gold: 50, label: '飛彈發射井' }
};
var DISTRICT_PILLAGE_YIELDS = {
  campus: { science: 50 }, holy_site: { faith: 50 },
  theater_square: { culture: 50 }, commercial_hub: { gold: 50 },
  harbor: { gold: 50 }, industrial_zone: { production: 50 },
  encampment: { production: 25, gold: 25 }, aerodrome: { production: 50 },
  entertainment_complex: { gold: 50 }, aqueduct: { production: 25 },
  neighborhood: { gold: 50 }, spaceport: { science: 100 }
};
function pillageYieldsFor(tile, era) {
  var scale = 1 + num(era) * 0.5;
  var base = null;
  var kind = null;
  if (tile.district && DISTRICT_PILLAGE_YIELDS[lower(tile.district)]) {
    base = DISTRICT_PILLAGE_YIELDS[lower(tile.district)];
    kind = 'district';
  } else if (tile.improvement && PILLAGE_YIELDS[lower(tile.improvement)]) {
    base = PILLAGE_YIELDS[lower(tile.improvement)];
    kind = 'improvement';
  }
  if (!base) return null;
  var yields = {};
  Object.keys(base).forEach(function (k) {
    if (k === 'label') return;
    yields[k] = Math.round(base[k] * scale);
  });
  return { yields: yields, kind: kind, label: base.label || tile.district };
}
civ.pillageYieldsFor = pillageYieldsFor;

function canPillage(game, unit) {
  if (!unit || !isMilitary(unit)) return false;
  var tile = tileAt(game, unit.q, unit.r);
  if (!tile || tile.pillaged) return false;
  var owner = tileOwnerId(game, tile);
  if (owner === null || str(owner) === str(unit.owner)) return false;
  if (!isAtWar(game, unit.owner, owner)) return false;
  return !!pillageYieldsFor(tile, playerEra(game, unit.owner));
}
civ.canPillage = canPillage;

function applyYields(game, pid, yields, unit) {
  var player = playerById(game, pid);
  var applied = {};
  Object.keys(yields || {}).forEach(function (k) {
    var v = num(yields[k]);
    if (!v) return;
    applied[k] = v;
    if (!player) return;
    if (k === 'gold') player.gold = num(player.gold) + v;
    else if (k === 'science') player.science = num(player.science) + v;
    else if (k === 'culture') player.culture = num(player.culture) + v;
    else if (k === 'faith') player.faith = num(player.faith) + v;
    else if (k === 'heal' && unit) applyHeal(game, unit, v);
    else if (k === 'production' || k === 'food') {
      // 生產／食物加到最近的己方城市
      var cities = citiesOf(game).filter(function (c) {
        return str(c.owner) === str(pid);
      });
      if (cities.length && unit) {
        cities.sort(function (a, b) {
          return hexDistance(unit, a) - hexDistance(unit, b);
        });
        if (k === 'production') {
          cities[0].production = num(cities[0].production) + v;
        } else {
          cities[0].food = num(cities[0].food) + v;
        }
      } else if (player) {
        player[k] = num(player[k]) + v;
      }
    }
  });
  return applied;
}
civ.applyUnitYields = applyYields;

// civ.pillageTile(game, unit)：掠奪所在格改良設施／城區。
function pillageTile(game, unit) {
  if (!unit) return { ok: false, reason: '單位不存在' };
  var tile = tileAt(game, unit.q, unit.r);
  if (!tile) return { ok: false, reason: '地格不存在' };
  if (!canPillage(game, unit)) {
    if (tile.pillaged) return { ok: false, reason: '該格已被掠奪' };
    return { ok: false, reason: '此格無可掠奪的設施，或非戰爭狀態' };
  }
  var info = pillageYieldsFor(tile, playerEra(game, unit.owner));
  tile.pillaged = true;
  var applied = applyYields(game, unit.owner, info.yields, unit);
  if (!promoFlag(unit, 'pillageFree')) {
    unit.moves = Math.max(0, num(unit.moves) - 1);
  }
  gainXp(game, unit, 2, 'pillage');
  var yieldText = Object.keys(applied).map(function (k) {
    var names = { gold: '金幣', science: '科技', culture: '文化',
      faith: '信仰', production: '生產力', food: '食物', heal: '治療' };
    return (names[k] || k) + ' +' + applied[k];
  }).join('、');
  log(game, '「' + unit.name + '」掠奪了' + (info.label || '設施') +
    '，獲得 ' + yieldText + '。', 'combat');
  return { ok: true, yields: applied, kind: info.kind };
}
civ.pillageTile = pillageTile;

// 沿岸劫掠：海軍單位掠奪相鄰陸地格。
function coastalRaid(game, unit, q, r) {
  var def = unitDef(unit);
  if (!def || def.domain !== 'sea') {
    return { ok: false, reason: '只有海軍單位可進行沿岸劫掠' };
  }
  if (hexDistance(unit, { q: q, r: r }) !== 1) {
    return { ok: false, reason: '沿岸劫掠目標須相鄰' };
  }
  var tile = tileAt(game, q, r);
  if (!tile || isWaterTile(tile)) {
    return { ok: false, reason: '目標不是陸地格' };
  }
  if (tile.pillaged) return { ok: false, reason: '該格已被掠奪' };
  var owner = tileOwnerId(game, tile);
  if (owner === null || str(owner) === str(unit.owner) ||
      !isAtWar(game, unit.owner, owner)) {
    return { ok: false, reason: '只能劫掠交戰國的設施' };
  }
  var info = pillageYieldsFor(tile, playerEra(game, unit.owner));
  if (!info) return { ok: false, reason: '此格無可劫掠設施' };
  tile.pillaged = true;
  var applied = applyYields(game, unit.owner, info.yields, unit);
  unit.moves = Math.max(0, num(unit.moves) - 1);
  gainXp(game, unit, 2, 'coastal_raid');
  log(game, '「' + unit.name + '」沿岸劫掠了' + (info.label || '設施') + '。', 'combat');
  return { ok: true, yields: applied };
}
civ.coastalRaid = coastalRaid;

// 劫掠貿易路線：所在格有敵方商人或路線經過時可劫掠。
function raidTradeRoute(game, unit) {
  if (!unit || !isMilitary(unit)) return { ok: false, reason: '只有軍事單位可劫掠貿易路線' };
  var traders = unitsAt(game, unit.q, unit.r).filter(function (u) {
    return u.type === 'trader' && str(u.owner) !== str(unit.owner) &&
      isAtWar(game, unit.owner, u.owner);
  });
  var routes = isArr(game.tradeRoutes) ? game.tradeRoutes : [];
  var routeHere = routes.filter(function (route) {
    if (str(route.owner) === str(unit.owner)) return false;
    if (!isAtWar(game, unit.owner, route.owner)) return false;
    if (isArr(route.path)) {
      return route.path.some(function (step) {
        return num(step.q) === num(unit.q) && num(step.r) === num(unit.r);
      });
    }
    return route.q !== undefined && num(route.q) === num(unit.q) &&
      num(route.r) === num(unit.r);
  });
  if (!traders.length && !routeHere.length) {
    return { ok: false, reason: '此格沒有可劫掠的敵方貿易路線' };
  }
  var loot = 50 + playerEra(game, unit.owner) * 25;
  var player = playerById(game, unit.owner);
  if (player) player.gold = num(player.gold) + loot;
  traders.forEach(function (t) { killUnit(game, t, unit); });
  if (isArr(game.tradeRoutes)) {
    game.tradeRoutes = game.tradeRoutes.filter(function (route) {
      return routeHere.indexOf(route) === -1;
    });
  }
  unit.moves = Math.max(0, num(unit.moves) - 1);
  gainXp(game, unit, 3, 'raid_trade');
  log(game, '「' + unit.name + '」劫掠了貿易路線，獲得 ' + loot + ' 金幣。', 'combat');
  return { ok: true, loot: loot, routesDestroyed: routeHere.length };
}
civ.raidTradeRoute = raidTradeRoute;


/* ============================================================
 * 二十三、晉升選擇與套用
 * ============================================================ */

function allPromotionDefs() {
  var ids = {};
  Object.keys(FALLBACK_PROMOTIONS).forEach(function (k) { ids[k] = true; });
  var data = civ.PROMOTIONS;
  if (isArr(data)) data.forEach(function (p) { if (p && p.id) ids[p.id] = true; });
  else if (isObj(data)) Object.keys(data).forEach(function (k) { ids[k] = true; });
  return Object.keys(ids).map(promotionDef).filter(Boolean);
}
civ.allPromotionDefs = allPromotionDefs;

// civ.promotionChoices(unit)：目前可選的晉升（依兵種樹、前置、未取得）。
function promotionChoices(unit) {
  var def = unitDef(unit);
  if (!def || !def.military) return [];
  var taken = isArr(unit.promotions) ? unit.promotions : [];
  return allPromotionDefs().filter(function (promo) {
    if (promo['class'] && promo['class'] !== def['class']) return false;
    if (has(taken, promo.id)) return false;
    // 前置：任一前置已取得即可（樹狀分支匯合規則）
    if (promo.requires.length &&
        !promo.requires.some(function (req) { return has(taken, req); })) {
      return false;
    }
    return true;
  }).sort(function (a, b) {
    return a.tier - b.tier || (a.id < b.id ? -1 : 1);
  });
}
civ.promotionChoices = promotionChoices;

function promoteUnit(game, unit, promoId) {
  if (!unit) return { ok: false, reason: '單位不存在' };
  if (pendingPromotions(unit) <= 0) {
    return {
      ok: false,
      reason: '尚無可用晉升（需 ' +
        (xpToNextLevel(unit) === null ? '已滿級' :
          '再 ' + xpToNextLevel(unit) + ' 經驗值') + '）'
    };
  }
  var choices = promotionChoices(unit);
  var chosen = null;
  if (promoId) {
    chosen = choices.filter(function (p) { return p.id === promoId; })[0] || null;
    if (!chosen) {
      var def = promotionDef(promoId);
      return {
        ok: false,
        reason: def ? '「' + def.name + '」目前不可選（兵種不符、前置未滿足或已取得）' :
          '未知晉升：' + str(promoId)
      };
    }
  } else {
    chosen = choices[0] || null;
    if (!chosen) return { ok: false, reason: '無可選晉升' };
  }
  if (!isArr(unit.promotions)) unit.promotions = [];
  unit.promotions.push(chosen.id);
  // 晉升當回合不能再攻擊（文明規則），但回復少量生命
  unit.hasAttacked = true;
  var healed = applyHeal(game, unit, 0);
  log(game, '「' + unit.name + '」獲得晉升「' + chosen.name + '」' +
    (chosen.desc ? '：' + chosen.desc : '') + '。', 'promotion');
  if (typeof civ.onUnitPromoted === 'function') {
    try { civ.onUnitPromoted(game, unit, chosen); } catch (e) { /* ignore */ }
  }
  return {
    ok: true, promotion: chosen, healed: healed,
    pendingLeft: pendingPromotions(unit)
  };
}
civ.promoteUnit = promoteUnit;

// AI／自動晉升：依情境挑選（攻城取對城、受傷取防禦等）。
function autoPromote(game, unit) {
  var choices = promotionChoices(unit);
  if (!choices.length || pendingPromotions(unit) <= 0) {
    return { ok: false, reason: '無可選晉升' };
  }
  var scored = choices.map(function (promo) {
    var e = promo.effects;
    var score = num(e.attack) + num(e.defense) + num(e.rangedDefense) * 0.7 +
      num(e.move) * 4 + num(e.range) * 6 + num(e.heal) * 0.3 +
      num(e.vsCity) * 0.8 + num(e.vsCavalry) * 0.6;
    if (num(unit.hp, 100) < 50) score += num(e.defense) * 1.5;
    return { promo: promo, score: score };
  }).sort(function (a, b) { return b.score - a.score; });
  return promoteUnit(game, unit, scored[0].promo.id);
}
civ.autoPromote = autoPromote;

/* ============================================================
 * 二十四、平民行動：開拓者建城
 * ============================================================ */

function cityNamePool(game, pid) {
  var player = playerById(game, pid);
  if (player && isArr(player.cityNames) && player.cityNames.length) {
    var used = citiesOf(game).map(function (c) { return c.name; });
    var free = player.cityNames.filter(function (n) { return !has(used, n); });
    if (free.length) return free[0];
  }
  var generic = ['新港', '河畔鎮', '山丘城', '綠野', '望海', '石橋',
    '松林', '金穗', '晨光', '星野', '雲端', '潮汐'];
  var usedNames = citiesOf(game).map(function (c) { return c.name; });
  for (var i = 0; i < generic.length; i++) {
    if (!has(usedNames, generic[i])) return generic[i];
  }
  return '新城' + (citiesOf(game).length + 1);
}

function canFoundCityDetailed(game, unit) {
  if (!unit || unit.type !== 'settler') {
    return { ok: false, reason: '只有開拓者可以建立城市' };
  }
  var tile = tileAt(game, unit.q, unit.r);
  if (tile && isWaterTile(tile)) return { ok: false, reason: '不能在水域建城' };
  if (tile && isImpassableTile(tile)) {
    return { ok: false, reason: '不能在' + tileNameZh(tile) + '建城' };
  }
  if (cityAt(game, unit.q, unit.r)) {
    return { ok: false, reason: '此格已有城市' };
  }
  var minDist = 3;
  var tooClose = citiesOf(game).filter(function (c) {
    return hexDistance(unit, c) <= minDist;
  })[0];
  if (tooClose) {
    return {
      ok: false,
      reason: '距離「' + (tooClose.name || '城市') + '」太近（城市間至少間隔 4 格）'
    };
  }
  return { ok: true, tile: tile };
}
civ.canFoundCityDetailed = canFoundCityDetailed;
civ.canFoundCity = function (game, unit) {
  return canFoundCityDetailed(game, unit).ok;
};

// 建城適宜度評分（供 UI／AI 顯示，示意）。
function settleScore(game, q, r, pid) {
  var tile = tileAt(game, q, r);
  if (!tile || isWaterTile(tile) || isImpassableTile(tile)) return -Infinity;
  var score = 0;
  var cells = withinRadius({ q: q, r: r }, 2);
  cells.forEach(function (c) {
    var t = tileAt(game, c.q, c.r);
    if (!t) return;
    var dist = hexDistance({ q: q, r: r }, c);
    var weight = dist === 0 ? 2 : dist === 1 ? 1.2 : 0.6;
    var terrain = terrainOf(t);
    if (terrain === 'grassland') score += 2 * weight;
    if (terrain === 'plains') score += 2 * weight;
    if (terrain === 'desert' || terrain === 'snow') score -= 1 * weight;
    if (isHillsTile(t)) score += 1 * weight;
    if (featureOf(t) === 'forest') score += 1 * weight;
    if (t.resource) score += 3 * weight;
    if (t.river) score += 1.5 * weight;
    if (isWaterTile(t)) score += 0.5 * weight;
  });
  if (tile.river) score += 6; // 淡水
  else if (neighbors(q, r).some(function (c) {
    var t = tileAt(game, c.q, c.r);
    return t && isWaterTile(t);
  })) score += 3; // 海岸
  citiesOf(game).forEach(function (c) {
    var d = hexDistance({ q: q, r: r }, c);
    if (d <= 3) score -= 100;
    else if (d <= 5) score -= 4;
  });
  void pid;
  return Math.round(score * 10) / 10;
}
civ.settleScore = settleScore;

// civ.settlerFoundCity(game, unit, opts)：優先呼叫 civ.foundCity hook
// （城市模組），缺席時以最小城市物件 fallback。
function settlerFoundCity(game, unit, opts) {
  opts = isObj(opts) ? opts : {};
  var check = canFoundCityDetailed(game, unit);
  if (!check.ok) return { ok: false, reason: check.reason };
  var name = opts.name || cityNamePool(game, unit.owner);
  var city = null;
  if (typeof civ.foundCity === 'function' &&
      !civ.foundCity._isUnitsFallback) {
    try {
      city = civ.foundCity(game, unit.owner, unit.q, unit.r, { name: name });
      if (!city) {
        city = civ.foundCity(game, unit, name);
      }
    } catch (e) { city = null; }
  }
  if (!city) {
    city = {
      id: nextId(game, 'city'),
      owner: unit.owner,
      name: name,
      q: unit.q, r: unit.r,
      hp: 200, maxHp: 200,
      walls: 0, wallHp: 0, maxWallHp: 0,
      pop: 1, food: 0, production: 0,
      districts: [], buildings: [],
      foundedTurn: num(game && game.turn, 1),
      isCapital: citiesOf(game).filter(function (c) {
        return str(c.owner) === str(unit.owner);
      }).length === 0
    };
    if (!isArr(game.cities)) game.cities = [];
    game.cities.push(city);
    var tile = tileAt(game, unit.q, unit.r);
    if (tile) {
      tile.cityId = city.id;
      tile.owner = unit.owner;
      if (tile.feature === 'forest' || tile.feature === 'jungle' ||
          tile.feature === 'marsh') tile.feature = null;
    }
    neighbors(unit.q, unit.r).forEach(function (c) {
      var t = tileAt(game, c.q, c.r);
      if (t && (t.owner === null || t.owner === undefined)) t.owner = unit.owner;
    });
  }
  log(game, '城市「' + (city.name || name) + '」已建立！', 'city');
  removeUnit(game, unit, null); // 開拓者消耗
  return { ok: true, city: city };
}
civ.settlerFoundCity = settlerFoundCity;
if (typeof civ.foundCity !== 'function') {
  var foundCityFallback = function (game, pidOrUnit, q, r, opts) {
    if (isObj(pidOrUnit) && pidOrUnit.type === 'settler') {
      var res = settlerFoundCity(game, pidOrUnit,
        isObj(q) ? q : { name: q });
      return res.ok ? res.city : null;
    }
    // 直接以座標建城（無開拓者）：生成臨時開拓者再建城
    var temp = spawnUnit(game, pidOrUnit, 'settler', q, r,
      { silent: true, allowStackOverride: true });
    if (!temp) return null;
    var result = settlerFoundCity(game, temp, opts);
    return result.ok ? result.city : null;
  };
  foundCityFallback._isUnitsFallback = true;
  civ.foundCity = foundCityFallback;
}

/* ============================================================
 * 二十五、建造者：改良設施
 * ============================================================ */

var IMPROVEMENTS = {
  farm: {
    name: '農場', tech: null, terrains: ['grassland', 'plains', 'desert'],
    features: ['floodplain', 'floodplains'],
    resources: ['wheat', 'rice', 'maize', 'corn'],
    yields: { food: 1 }, desc: '食物 +1'
  },
  mine: {
    name: '礦場', tech: 'mining', hills: true,
    resources: ['iron', 'coal', 'copper', 'silver', 'gold', 'diamond',
      'aluminum', 'uranium', 'niter', 'salt'],
    yields: { production: 1 }, desc: '生產力 +1'
  },
  quarry: {
    name: '採石場', tech: 'mining',
    resources: ['stone', 'marble', 'gypsum', 'jade'],
    yields: { production: 1 }, desc: '生產力 +1'
  },
  lumber_mill: {
    name: '伐木場', tech: 'construction', features: ['forest', 'jungle'],
    yields: { production: 1 }, desc: '生產力 +1'
  },
  pasture: {
    name: '牧場', tech: 'animal_husbandry',
    resources: ['cattle', 'sheep', 'horses'],
    yields: { food: 1, production: 1 }, desc: '食物與生產力 +1'
  },
  plantation: {
    name: '種植園', tech: 'irrigation',
    resources: ['bananas', 'citrus', 'coffee', 'cotton', 'dyes', 'incense',
      'olives', 'silk', 'spices', 'sugar', 'tea', 'tobacco', 'wine', 'cocoa'],
    yields: { gold: 2 }, desc: '金幣 +2'
  },
  camp: {
    name: '營地', tech: 'animal_husbandry',
    resources: ['deer', 'furs', 'ivory', 'truffles', 'honey'],
    yields: { gold: 1, food: 1 }, desc: '金幣與食物 +1'
  },
  fishing_boats: {
    name: '漁船', tech: 'sailing', water: true,
    resources: ['fish', 'crabs', 'pearls', 'whales', 'turtles', 'amber'],
    yields: { food: 1, gold: 1 }, desc: '食物與金幣 +1'
  },
  oil_well: {
    name: '油井', tech: 'steel', resources: ['oil'],
    yields: { production: 2 }, desc: '生產力 +2'
  },
  offshore_oil_rig: {
    name: '海上油井', tech: 'plastics', water: true, resources: ['oil'],
    yields: { production: 2 }, desc: '生產力 +2'
  },
  seaside_resort: {
    name: '海濱度假村', tech: 'radio', coastal: true,
    yields: { gold: 2 }, desc: '金幣 +2（旅遊）'
  },
  ski_resort: {
    name: '滑雪度假村', tech: 'professional_sports', terrains: ['snow', 'tundra'],
    hills: true, yields: { gold: 2 }, desc: '金幣 +2（旅遊）'
  },
  fort: {
    name: '堡壘', tech: 'military_engineering', militaryEngineer: true,
    yields: {}, desc: '駐紮單位防禦 +4'
  },
  airstrip: {
    name: '簡易機場', tech: 'flight', militaryEngineer: true,
    yields: {}, desc: '可駐紮空軍'
  },
  missile_silo: {
    name: '飛彈發射井', tech: 'rocketry', militaryEngineer: true,
    yields: {}, desc: '可發射核武'
  },
  geothermal_plant: {
    name: '地熱發電廠', tech: 'refining', features: ['geothermal'],
    yields: { production: 2 }, desc: '生產力 +2、電力'
  },
  wind_farm: {
    name: '風力發電場', tech: 'electricity', hills: true,
    yields: { production: 1, gold: 1 }, desc: '生產力與金幣 +1、電力'
  },
  solar_farm: {
    name: '太陽能發電場', tech: 'solar', terrains: ['desert', 'plains', 'grassland'],
    yields: { gold: 1 }, desc: '金幣 +1、電力'
  },
  fishery: {
    name: '漁場', tech: 'sailing', water: true,
    yields: { food: 1 }, desc: '食物 +1'
  },
  mekewap: {
    name: '梅克瓦普', tech: null,
    terrains: ['grassland', 'plains', 'desert', 'tundra'],
    yields: { food: 1, production: 1, gold: 1 }, desc: '食物、生產力、金幣 +1'
  }
};
civ.IMPROVEMENT_DEFS = IMPROVEMENTS;

function improvementValidForTile(game, unit, improvementId, tile) {
  var def = IMPROVEMENTS[improvementId];
  if (!def || !tile) return { ok: false, reason: '未知改良設施' };
  if (def.tech && !hasTech(game, unit.owner, def.tech)) {
    return { ok: false, reason: '需要科技：' + def.tech };
  }
  if (def.militaryEngineer && unit.type !== 'military_engineer') {
    return { ok: false, reason: '只有軍事工程師可以建造' + def.name };
  }
  var water = isWaterTile(tile);
  if (def.water && !water) return { ok: false, reason: def.name + '須建於水域' };
  if (!def.water && water) return { ok: false, reason: def.name + '不能建於水域' };
  if (tile.district) return { ok: false, reason: '城區格不能建造改良設施' };
  if (cityAt(game, tile.q, tile.r)) return { ok: false, reason: '城市格不能建造' };
  var resource = lower(tile.resource);
  var terrain = terrainOf(tile);
  var feature = featureOf(tile);
  var resourceMatch = resource && def.resources &&
    has(def.resources, resource);
  if (def.resources && resource && !resourceMatch &&
      improvementId !== 'farm' && improvementId !== 'mine') {
    // 有資源但不對應此設施
    if (!def.terrains && !def.features && !def.hills) {
      return { ok: false, reason: '此資源不適合' + def.name };
    }
  }
  if (resourceMatch) return { ok: true };
  if (def.resources && !def.terrains && !def.features && !def.hills &&
      !def.coastal) {
    return { ok: false, reason: def.name + '需要對應資源' };
  }
  if (def.hills && isHillsTile(tile)) {
    if (improvementId === 'mine' || improvementId === 'wind_farm' ||
        improvementId === 'ski_resort') return { ok: true };
  }
  if (def.features && has(def.features, feature)) return { ok: true };
  if (def.terrains && has(def.terrains, terrain) && !isHillsTile(tile)) {
    if (feature === 'forest' || feature === 'jungle' ||
        feature === 'marsh') {
      return { ok: false, reason: '須先清除' + (FEATURE_NAMES[feature] || '地貌') };
    }
    return { ok: true };
  }
  if (def.coastal) {
    var nearWater = neighbors(tile.q, tile.r).some(function (c) {
      var t = tileAt(game, c.q, c.r);
      return t && isWaterTile(t);
    });
    if (nearWater && !isHillsTile(tile)) return { ok: true };
    return { ok: false, reason: def.name + '須建於海岸平地' };
  }
  return { ok: false, reason: '此地形不適合' + def.name };
}
civ.improvementValidForTile = improvementValidForTile;

function validImprovements(game, unit) {
  var tile = tileAt(game, unit.q, unit.r);
  if (!tile) return [];
  return Object.keys(IMPROVEMENTS).filter(function (id) {
    if (tile.improvement === id && !tile.pillaged) return false;
    return improvementValidForTile(game, unit, id, tile).ok;
  }).map(function (id) {
    return {
      id: id, name: IMPROVEMENTS[id].name,
      yields: IMPROVEMENTS[id].yields, desc: IMPROVEMENTS[id].desc
    };
  });
}
civ.validImprovements = validImprovements;

function consumeCharge(game, unit) {
  unit.charges = num(unit.charges) - 1;
  unit.moves = 0;
  if (unit.charges <= 0 && (unit.type === 'builder' ||
      unit.type === 'military_engineer' || unit.type === 'archaeologist')) {
    log(game, '「' + unit.name + '」次數用盡，已解散。');
    removeUnit(game, unit, null);
    return true;
  }
  return false;
}

// civ.buildImprovement(game, unit, improvementId)
function buildImprovement(game, unit, improvementId) {
  if (!unit) return { ok: false, reason: '單位不存在' };
  if (unit.type !== 'builder' && unit.type !== 'military_engineer') {
    return { ok: false, reason: '只有建造者／軍事工程師可以建造改良設施' };
  }
  if (num(unit.charges) <= 0) return { ok: false, reason: '建造次數已用盡' };
  if (num(unit.moves) <= 0) return { ok: false, reason: '本回合移動力已耗盡' };
  var tile = tileAt(game, unit.q, unit.r);
  if (!tile) return { ok: false, reason: '地格不存在' };
  var owner = tileOwnerId(game, tile);
  if (owner === null || str(owner) !== str(unit.owner)) {
    return { ok: false, reason: '只能在己方領土建造' };
  }
  if (tile.pillaged && tile.improvement === improvementId) {
    return repairTile(game, unit);
  }
  var valid = improvementValidForTile(game, unit, improvementId, tile);
  if (!valid.ok) return valid;
  tile.improvement = improvementId;
  tile.pillaged = false;
  var def = IMPROVEMENTS[improvementId];
  log(game, '「' + unit.name + '」建造了' + def.name + '。');
  var consumed = consumeCharge(game, unit);
  if (typeof civ.onImprovementBuilt === 'function') {
    try { civ.onImprovementBuilt(game, unit, tile, improvementId); }
    catch (e) { /* ignore */ }
  }
  return { ok: true, improvement: improvementId, unitConsumed: consumed };
}
civ.buildImprovement = buildImprovement;

// 修復被掠奪設施（不消耗建造次數）。
function repairTile(game, unit) {
  if (!unit) return { ok: false, reason: '單位不存在' };
  if (unit.type !== 'builder' && unit.type !== 'military_engineer') {
    return { ok: false, reason: '只有建造者可以修復' };
  }
  var tile = tileAt(game, unit.q, unit.r);
  if (!tile || !tile.pillaged) return { ok: false, reason: '此格無被掠奪設施' };
  tile.pillaged = false;
  unit.moves = 0;
  var name = tile.improvement && IMPROVEMENTS[tile.improvement] ?
    IMPROVEMENTS[tile.improvement].name : (tile.district || '設施');
  log(game, '「' + unit.name + '」修復了' + name + '。');
  return { ok: true, repaired: tile.improvement || tile.district };
}
civ.repairTile = repairTile;

var REMOVE_FEATURE_YIELDS = {
  forest: { production: 20, label: '砍伐森林' },
  jungle: { food: 20, label: '清除雨林' },
  rainforest: { food: 20, label: '清除雨林' },
  marsh: { food: 20, label: '排乾沼澤' },
  floodplain: null, floodplains: null
};
function removeFeature(game, unit) {
  if (!unit || unit.type !== 'builder') {
    return { ok: false, reason: '只有建造者可以清除地貌' };
  }
  if (num(unit.charges) <= 0) return { ok: false, reason: '建造次數已用盡' };
  var tile = tileAt(game, unit.q, unit.r);
  if (!tile || !tile.feature) return { ok: false, reason: '此格無地貌可清除' };
  var info = REMOVE_FEATURE_YIELDS[lower(tile.feature)];
  if (!info) {
    return { ok: false, reason: (FEATURE_NAMES[lower(tile.feature)] || '此地貌') + '不可清除' };
  }
  var scale = 1 + playerEra(game, unit.owner) * 0.5;
  var yields = {};
  Object.keys(info).forEach(function (k) {
    if (k !== 'label') yields[k] = Math.round(info[k] * scale);
  });
  var featureName = FEATURE_NAMES[lower(tile.feature)] || tile.feature;
  tile.feature = null;
  var applied = applyYields(game, unit.owner, yields, unit);
  log(game, '「' + unit.name + '」' + info.label + '，獲得一次性產出。');
  var consumed = consumeCharge(game, unit);
  void featureName;
  return { ok: true, yields: applied, unitConsumed: consumed };
}
civ.removeFeature = removeFeature;
civ.harvestResource = function (game, unit) {
  if (!unit || unit.type !== 'builder') {
    return { ok: false, reason: '只有建造者可以收割資源' };
  }
  var tile = tileAt(game, unit.q, unit.r);
  if (!tile || !tile.resource) return { ok: false, reason: '此格無資源可收割' };
  var bonusResources = ['wheat', 'rice', 'maize', 'cattle', 'sheep',
    'deer', 'fish', 'crabs', 'stone', 'copper'];
  if (!has(bonusResources, lower(tile.resource))) {
    return { ok: false, reason: '此資源不可收割（戰略／奢侈資源須保留）' };
  }
  var yields = { food: 30, production: 20 };
  var applied = applyYields(game, unit.owner, yields, unit);
  tile.resource = null;
  if (tile.improvement) tile.improvement = null;
  var consumed = consumeCharge(game, unit);
  log(game, '「' + unit.name + '」收割了資源。');
  return { ok: true, yields: applied, unitConsumed: consumed };
};

// 軍事工程師／建造者修建道路。
function buildRoad(game, unit) {
  if (!unit) return { ok: false, reason: '單位不存在' };
  if (unit.type !== 'military_engineer' && unit.type !== 'builder') {
    return { ok: false, reason: '只有軍事工程師／建造者可以修路' };
  }
  if (num(unit.charges) <= 0) return { ok: false, reason: '建造次數已用盡' };
  var tile = tileAt(game, unit.q, unit.r);
  if (!tile || isWaterTile(tile)) return { ok: false, reason: '不能在水域修路' };
  var era = playerEra(game, unit.owner);
  var level = era >= 5 ? 3 : era >= 3 ? 2 : 1;
  if (num(tile.road) >= level) return { ok: false, reason: '此格已有同級或更高級道路' };
  tile.road = level;
  log(game, '「' + unit.name + '」修建了' +
    (level >= 3 ? '現代道路' : level === 2 ? '石板路' : '土路') + '。');
  var consumed = consumeCharge(game, unit);
  return { ok: true, roadLevel: level, unitConsumed: consumed };
}
civ.buildRoad = buildRoad;

function buildRailroad(game, unit) {
  if (!unit || unit.type !== 'military_engineer') {
    return { ok: false, reason: '只有軍事工程師可以修建鐵路' };
  }
  if (!hasTech(game, unit.owner, 'steam_power')) {
    return { ok: false, reason: '需要「蒸汽動力」科技' };
  }
  var player = playerById(game, unit.owner);
  var strategic = isObj(player && player.strategic) ? player.strategic : {};
  if (num(strategic.iron) < 1 || num(strategic.coal) < 1) {
    return { ok: false, reason: '修建鐵路需要鐵與煤各 1' };
  }
  var tile = tileAt(game, unit.q, unit.r);
  if (!tile || isWaterTile(tile)) return { ok: false, reason: '不能在水域修鐵路' };
  if (tile.railroad) return { ok: false, reason: '此格已有鐵路' };
  strategic.iron = num(strategic.iron) - 1;
  strategic.coal = num(strategic.coal) - 1;
  tile.railroad = true;
  tile.road = 3;
  unit.moves = Math.max(0, num(unit.moves) - 1);
  log(game, '「' + unit.name + '」修建了鐵路。');
  return { ok: true };
}
civ.buildRailroad = buildRailroad;


/* ============================================================
 * 二十六、商人／考古學家／博物學家
 * ============================================================ */

function followTradeRoute(game, unit) {
  var route = unit.tradeRoute;
  if (!isObj(route) || !isArr(route.path) || !route.path.length) {
    return { moved: 0, completed: false };
  }
  var moved = 0;
  while (route.path.length && num(unit.moves) > 0) {
    var next = route.path[0];
    if (hexDistance(unit, next) !== 1) break;
    var step = stepUnit(game, unit, next.q, next.r);
    if (!step.ok) break;
    moved++;
    route.path.shift();
    // 商人行經之處自動修路
    var tile = tileAt(game, unit.q, unit.r);
    if (tile && !isWaterTile(tile) && !tile.road) tile.road = 1;
    if (step.stopped) break;
  }
  var completed = route.path.length === 0;
  if (completed) {
    if (route.returnPath && isArr(route.returnPath) && route.returnPath.length) {
      route.path = route.returnPath;
      route.returnPath = null;
      route.leg = 'return';
      completed = false;
    } else {
      log(game, '商人「' + unit.name + '」完成貿易路線，可再次派遣。');
      unit.tradeRoute = null;
      if (typeof civ.onTradeRouteCompleted === 'function') {
        try { civ.onTradeRouteCompleted(game, unit, route); } catch (e) { /* ignore */ }
      }
    }
  }
  return { moved: moved, completed: completed };
}
civ.followTradeRoute = followTradeRoute;

// civ.startTraderRoute(game, unit, destCity)：優先 civ.startTradeRoute hook。
function startTraderRoute(game, unit, destCity) {
  if (!unit || unit.type !== 'trader') {
    return { ok: false, reason: '只有商人可以建立貿易路線' };
  }
  if (!destCity) return { ok: false, reason: '需要目標城市' };
  var origin = cityAt(game, unit.q, unit.r) ||
    citiesOf(game).filter(function (c) {
      return str(c.owner) === str(unit.owner);
    }).sort(function (a, b) {
      return hexDistance(unit, a) - hexDistance(unit, b);
    })[0];
  if (!origin) return { ok: false, reason: '商人須從己方城市出發' };
  if (str(origin.id) === str(destCity.id)) {
    return { ok: false, reason: '貿易路線起訖不能相同' };
  }
  var dist = hexDistance(origin, destCity);
  var maxRange = hasTech(game, unit.owner, 'cartography') ? 30 : 15;
  if (dist > maxRange) {
    return { ok: false, reason: '目標超出貿易範圍（' + dist + ' > ' + maxRange + '）' };
  }
  if (typeof civ.startTradeRoute === 'function') {
    try {
      var hooked = civ.startTradeRoute(game, unit, origin, destCity);
      if (hooked && hooked.ok !== false) {
        return isObj(hooked) ? hooked : { ok: true };
      }
      if (hooked && hooked.ok === false) return hooked;
    } catch (e) { /* fallback */ }
  }
  var path = findUnitPath(game, unit, destCity.q, destCity.r,
    { allowOccupiedDest: true, allowEnemyCityDest: true });
  if (!path) {
    // 直線路徑 fallback（商人可穿越多數地形）
    path = [];
    var cur = { q: unit.q, r: unit.r };
    var guard = 0;
    while (!sameTile(cur, destCity) && guard++ < 60) {
      var bestCell = null;
      var bestDist = Infinity;
      neighbors(cur.q, cur.r).forEach(function (c) {
        var t = tileAt(game, c.q, c.r);
        if (t && isImpassableTile(t)) return;
        var d = hexDistance(c, destCity);
        if (d < bestDist) { bestDist = d; bestCell = c; }
      });
      if (!bestCell) break;
      path.push(bestCell);
      cur = bestCell;
    }
    if (!sameTile(cur, destCity)) {
      return { ok: false, reason: '找不到通往目標城市的貿易路徑' };
    }
  }
  var international = str(destCity.owner) !== str(unit.owner);
  var yields = international ?
    { gold: 3 + Math.floor(dist / 5), science: 1, culture: 1 } :
    { food: 2, production: 2 };
  unit.tradeRoute = {
    originCityId: origin.id, destCityId: destCity.id,
    path: path.slice(), returnPath: path.slice().reverse(),
    leg: 'outbound', yields: yields, international: international,
    startedTurn: num(game && game.turn, 1)
  };
  if (!isArr(game.tradeRoutes)) game.tradeRoutes = [];
  game.tradeRoutes.push({
    id: nextId(game, 'tradeRoute'), owner: unit.owner,
    traderId: unit.id, originCityId: origin.id,
    destCityId: destCity.id, path: path.slice(), yields: yields
  });
  log(game, '商人「' + unit.name + '」出發前往「' +
    (destCity.name || '城市') + '」建立貿易路線。');
  return { ok: true, route: unit.tradeRoute, yields: yields };
}
civ.startTraderRoute = startTraderRoute;

function archaeologistDig(game, unit) {
  if (!unit || unit.type !== 'archaeologist') {
    return { ok: false, reason: '只有考古學家可以挖掘遺址' };
  }
  if (num(unit.charges) <= 0) return { ok: false, reason: '挖掘次數已用盡' };
  var tile = tileAt(game, unit.q, unit.r);
  if (!tile) return { ok: false, reason: '地格不存在' };
  var isSite = lower(tile.feature) === 'antiquity_site' ||
    lower(tile.resource) === 'antiquity_site' ||
    lower(tile.feature) === 'shipwreck' ||
    lower(tile.resource) === 'shipwreck';
  if (!isSite) return { ok: false, reason: '此格沒有古遺址／沉船可挖掘' };
  var artifactTypes = ['陶器', '青銅器', '石碑', '珠寶', '武器', '雕像',
    '錢幣', '織品', '手稿', '祭器'];
  var artifact = {
    id: nextId(game, 'artifact'),
    name: '古代' + rngPick(game, artifactTypes),
    era: rngInt(game, 0, 3),
    foundTurn: num(game && game.turn, 1),
    q: unit.q, r: unit.r
  };
  var player = playerById(game, unit.owner);
  if (player) {
    if (!isArr(player.artifacts)) player.artifacts = [];
    player.artifacts.push(artifact);
  }
  tile.feature = null;
  if (lower(tile.resource) === 'antiquity_site' ||
      lower(tile.resource) === 'shipwreck') tile.resource = null;
  log(game, '考古學家「' + unit.name + '」挖掘出文物「' + artifact.name + '」。');
  var consumed = consumeCharge(game, unit);
  return { ok: true, artifact: artifact, unitConsumed: consumed };
}
civ.archaeologistDig = archaeologistDig;

function naturalistPark(game, unit) {
  if (!unit || unit.type !== 'naturalist') {
    return { ok: false, reason: '只有博物學家可以建立國家公園' };
  }
  var tile = tileAt(game, unit.q, unit.r);
  if (!tile || isWaterTile(tile)) return { ok: false, reason: '國家公園須建於陸地' };
  if (tile.improvement || tile.district) {
    return { ok: false, reason: '此格已有設施，不能建立國家公園' };
  }
  var appeal = num(tile.appeal, 0);
  if (featureOf(tile) === 'forest') appeal += 1;
  if (isHillsTile(tile)) appeal += 1;
  if (appeal < 2 && tile.appeal !== undefined) {
    return { ok: false, reason: '此格魅力不足，無法建立國家公園' };
  }
  tile.improvement = 'national_park';
  log(game, '博物學家「' + unit.name + '」建立了國家公園。');
  removeUnit(game, unit, null);
  return { ok: true };
}
civ.naturalistPark = naturalistPark;

/* ============================================================
 * 二十七、海軍：登船狀態、航母、護航
 * ============================================================ */

function embarkUnit(game, unit) {
  var water = neighbors(unit.q, unit.r).filter(function (c) {
    var t = tileAt(game, c.q, c.r);
    return t && isWaterTile(t) && canEnterTile(game, unit, c.q, c.r);
  })[0];
  if (!water) return { ok: false, reason: '相鄰無可登船水域' };
  return moveUnit(game, unit, water.q, water.r);
}
civ.embarkUnit = embarkUnit;
function disembarkUnit(game, unit) {
  if (!unit.embarked) return { ok: false, reason: '單位不在登船狀態' };
  var land = neighbors(unit.q, unit.r).filter(function (c) {
    var t = tileAt(game, c.q, c.r);
    return t && !isWaterTile(t) && canEnterTile(game, unit, c.q, c.r);
  })[0];
  if (!land) return { ok: false, reason: '相鄰無可登陸地格' };
  return moveUnit(game, unit, land.q, land.r);
}
civ.disembarkUnit = disembarkUnit;

function carrierCapacity(game, carrier) {
  var def = unitDef(carrier);
  if (!def) return 0;
  var cap = def.carrierCapacity;
  if (hasPromotion(carrier, 'flight_deck')) cap += 1;
  return cap;
}
civ.carrierCapacity = carrierCapacity;

function loadOnCarrier(game, airUnit, carrier) {
  if (!isAir(airUnit)) return { ok: false, reason: '只有空軍可以上艦' };
  var cap = carrierCapacity(game, carrier);
  if (cap <= 0) return { ok: false, reason: '該單位不是航空母艦' };
  if (!isArr(carrier.cargo)) carrier.cargo = [];
  if (carrier.cargo.length >= cap) {
    return { ok: false, reason: '航母甲板已滿（容量 ' + cap + '）' };
  }
  if (hexDistance(airUnit, carrier) > attackRange(game, airUnit) * 2) {
    return { ok: false, reason: '航母超出轉場距離' };
  }
  carrier.cargo.push(airUnit.id);
  airUnit.q = carrier.q;
  airUnit.r = carrier.r;
  airUnit.basedCarrierId = carrier.id;
  airUnit.basedCityId = null;
  airUnit.moves = 0;
  log(game, '「' + airUnit.name + '」已降落在「' + carrier.name + '」上。');
  return { ok: true, cargoCount: carrier.cargo.length };
}
civ.loadOnCarrier = loadOnCarrier;

function unloadFromCarrier(game, airUnit) {
  if (!airUnit || airUnit.basedCarrierId === undefined ||
      airUnit.basedCarrierId === null) {
    return { ok: false, reason: '該空軍不在航母上' };
  }
  var carrier = unitById(game, airUnit.basedCarrierId);
  if (carrier && isArr(carrier.cargo)) {
    carrier.cargo = carrier.cargo.filter(function (id) {
      return str(id) !== str(airUnit.id);
    });
  }
  airUnit.basedCarrierId = null;
  return { ok: true };
}
civ.unloadFromCarrier = unloadFromCarrier;

// 護航連結：海軍護送登船單位／平民，移動時同步。
function linkUnits(game, unitA, unitB) {
  if (!unitA || !unitB) return { ok: false, reason: '單位不存在' };
  if (str(unitA.owner) !== str(unitB.owner)) {
    return { ok: false, reason: '只能連結己方單位' };
  }
  if (hexDistance(unitA, unitB) > 0) {
    return { ok: false, reason: '連結單位須在同一格' };
  }
  var aSupport = isSupport(unitA) || isCivilian(unitA);
  var bSupport = isSupport(unitB) || isCivilian(unitB);
  if (!aSupport && !bSupport && !(isNaval(unitA) || isNaval(unitB))) {
    return { ok: false, reason: '至少一方須為支援／平民／海軍護航單位' };
  }
  unitA.linkedUnitId = unitB.id;
  unitB.linkedUnitId = unitA.id;
  log(game, '「' + unitA.name + '」與「' + unitB.name + '」已連結行動。');
  return { ok: true };
}
civ.linkUnits = linkUnits;
function unlinkUnit(game, unit) {
  if (!unit) return { ok: false, reason: '單位不存在' };
  if (unit.linkedUnitId !== null && unit.linkedUnitId !== undefined) {
    var partner = unitById(game, unit.linkedUnitId);
    if (partner && str(partner.linkedUnitId) === str(unit.id)) {
      partner.linkedUnitId = null;
    }
  }
  unit.linkedUnitId = null;
  return { ok: true };
}
civ.unlinkUnit = unlinkUnit;

/* ============================================================
 * 二十八、空軍：駐紮、空襲、攔截、防空、轉場
 * ============================================================ */

function airBaseCapacity(game, city) {
  if (!city) return 0;
  var cap = 1; // 城市中心
  var tile = tileAt(game, city.q, city.r);
  void tile;
  if (isArr(city.districts) && has(city.districts, 'aerodrome')) cap += 2;
  if (isArr(city.buildings) && has(city.buildings, 'hangar')) cap += 2;
  if (isArr(city.buildings) && has(city.buildings, 'airport')) cap += 3;
  return cap;
}
civ.airBaseCapacity = airBaseCapacity;

function basedAirUnits(game, city) {
  return unitsOf(game).filter(function (u) {
    return isAir(u) && str(u.basedCityId) === str(city && city.id);
  });
}

function rebaseAirUnit(game, unit, q, r) {
  if (!isAir(unit)) return { ok: false, reason: '只有空軍可以轉場' };
  var dist = hexDistance(unit, { q: q, r: r });
  var maxRebase = attackRange(game, unit) * 2;
  if (dist > maxRebase) {
    return { ok: false, reason: '超出轉場距離（' + dist + ' > ' + maxRebase + '）' };
  }
  var city = cityAt(game, q, r);
  var tile = tileAt(game, q, r);
  var aerodrome = tile && lower(tile.district) === 'aerodrome' &&
    str(tileOwnerId(game, tile)) === str(unit.owner);
  var carrier = unitsAt(game, q, r).filter(function (u) {
    return carrierCapacity(game, u) > 0 && str(u.owner) === str(unit.owner);
  })[0];
  if (carrier) return loadOnCarrier(game, unit, carrier);
  if (!city && !aerodrome) {
    return { ok: false, reason: '轉場目標須為己方城市、機場城區或航母' };
  }
  if (city && str(city.owner) !== str(unit.owner)) {
    return { ok: false, reason: '不能駐紮他國城市' };
  }
  if (city) {
    var based = basedAirUnits(game, city).filter(function (u) {
      return str(u.id) !== str(unit.id);
    });
    if (based.length >= airBaseCapacity(game, city)) {
      return { ok: false, reason: '該城市空軍駐紮容量已滿' };
    }
  }
  unloadFromCarrier(game, unit);
  unit.q = num(q);
  unit.r = num(r);
  unit.basedCityId = city ? city.id : unit.basedCityId;
  unit.moves = 0;
  unit.hasAttacked = true;
  log(game, '「' + unit.name + '」已轉場至 ' +
    (city ? '「' + (city.name || '城市') + '」' : '機場') + '。');
  return { ok: true };
}
civ.rebaseAirUnit = rebaseAirUnit;
civ.rebase = rebaseAirUnit;

// 防空火力：目標周圍敵方防空單位與城市防空。
function antiAirStrength(game, attacker, targetPos) {
  var best = 0;
  var sources = [];
  withinRadius(targetPos, 1).forEach(function (c) {
    unitsAt(game, c.q, c.r).forEach(function (u) {
      if (str(u.owner) === str(attacker.owner)) return;
      if (!isAtWar(game, attacker.owner, u.owner)) return;
      var d = unitDef(u);
      if (d && d.antiAir > 0) {
        best = Math.max(best, d.antiAir);
        sources.push(u.name);
      }
    });
    var city = cityAt(game, c.q, c.r);
    if (city && str(city.owner) !== str(attacker.owner) &&
        isAtWar(game, attacker.owner, city.owner)) {
      var cityAA = 0;
      if (isArr(city.buildings) && has(city.buildings, 'anti_air_defenses')) {
        cityAA = 90;
      } else if (cityWallMaxHp(city) > 0) {
        cityAA = 0;
      }
      if (cityAA > best) { best = cityAA; sources.push(city.name || '城市'); }
    }
  });
  return { strength: best, sources: sources };
}
civ.antiAirStrength = antiAirStrength;

// 攔截：目標附近敵方戰鬥機（巡邏／駐紮）與防空火力。
function resolveInterception(game, attacker, target) {
  var result = { intercepted: false, damage: 0, by: null };
  var targetPos = { q: target.q, r: target.r };
  // 戰鬥機攔截
  var interceptors = unitsOf(game).filter(function (u) {
    if (!isAir(u)) return false;
    if (str(u.owner) === str(attacker.owner)) return false;
    if (!isAtWar(game, attacker.owner, u.owner)) return false;
    var d = unitDef(u);
    if (!d || d.bombard) return false; // 轟炸機不攔截
    return hexDistance(u, targetPos) <= attackRange(game, u);
  });
  if (interceptors.length) {
    var fighter = interceptors[0];
    var atkStr = unitStrength(game, attacker, { defending: true });
    var intStr = unitStrength(game, fighter, {
      attacking: true, ranged: true, vsUnit: attacker
    });
    result.damage = rollDamage(game, intStr - atkStr);
    result.intercepted = true;
    result.by = fighter.name;
    log(game, '「' + attacker.name + '」遭到「' + fighter.name +
      '」攔截，承受 ' + result.damage + ' 傷害。', 'combat');
    gainXp(game, fighter, 4, 'intercept');
    return result;
  }
  var aa = antiAirStrength(game, attacker, targetPos);
  if (aa.strength > 0) {
    var defStr = unitStrength(game, attacker, { defending: true });
    result.damage = Math.round(rollDamage(game, aa.strength - defStr) * 0.7);
    result.intercepted = true;
    result.by = aa.sources[0] || '防空火力';
    log(game, '「' + attacker.name + '」遭到防空火力射擊，承受 ' +
      result.damage + ' 傷害。', 'combat');
  }
  return result;
}
civ.resolveInterception = resolveInterception;

// 部署戰鬥機巡邏（攔截姿態）。
function airPatrol(game, unit) {
  if (!isAir(unit)) return { ok: false, reason: '只有空軍可以巡邏' };
  var def = unitDef(unit);
  if (def.bombard) return { ok: false, reason: '轟炸機無法執行攔截巡邏' };
  unit.order = 'patrol';
  unit.moves = 0;
  log(game, '「' + unit.name + '」開始空中巡邏。');
  return { ok: true };
}
civ.airPatrol = airPatrol;

/* ============================================================
 * 二十九、升級與編制（軍級／軍團）
 * ============================================================ */

function upgradeInfo(game, unit) {
  var def = unitDef(unit);
  if (!def) return { ok: false, reason: '未知單位' };
  if (!def.upgradesTo) return { ok: false, reason: def.name + '無後續升級' };
  var nextDef = unitDef(def.upgradesTo);
  if (!nextDef) return { ok: false, reason: '升級目標不存在：' + def.upgradesTo };
  var reasons = [];
  if (nextDef.tech && !hasTech(game, unit.owner, nextDef.tech)) {
    reasons.push('需要科技：' + nextDef.tech);
  }
  if (nextDef.civic && !hasCivic(game, unit.owner, nextDef.civic)) {
    reasons.push('需要市政：' + nextDef.civic);
  }
  var player = playerById(game, unit.owner);
  var goldCost = Math.max(10,
    Math.round((nextDef.cost - def.cost) * 2 + 10));
  if (hasPolicy(game, unit.owner, 'professional_army')) {
    goldCost = Math.round(goldCost * 0.5);
  }
  if (!player || num(player.gold) < goldCost) {
    reasons.push('金幣不足（需要 ' + goldCost + '）');
  }
  var resourceCost = 0;
  if (nextDef.resource) {
    resourceCost = 1;
    var strategic = isObj(player && player.strategic) ? player.strategic : {};
    if (num(strategic[nextDef.resource]) < resourceCost) {
      reasons.push('戰略資源不足：' + nextDef.resource);
    }
  }
  var tile = tileAt(game, unit.q, unit.r);
  var owner = tileOwnerId(game, tile);
  var inOwnTerritory = owner !== null && str(owner) === str(unit.owner);
  if (!inOwnTerritory && !cityAt(game, unit.q, unit.r)) {
    reasons.push('須在己方領土內升級');
  }
  if (unit.hasAttacked) reasons.push('本回合已攻擊，無法升級');
  return {
    ok: reasons.length === 0,
    reasons: reasons,
    reason: reasons[0] || null,
    from: def, to: nextDef,
    goldCost: goldCost, resource: nextDef.resource,
    resourceCost: resourceCost
  };
}
civ.upgradeInfo = upgradeInfo;
civ.canUpgrade = function (game, unit) {
  return upgradeInfo(game, unit).ok;
};

function upgradeUnit(game, unit) {
  var info = upgradeInfo(game, unit);
  if (!info.ok) return { ok: false, reason: info.reason, reasons: info.reasons };
  var player = playerById(game, unit.owner);
  if (player) {
    player.gold = num(player.gold) - info.goldCost;
    if (info.resource && isObj(player.strategic)) {
      player.strategic[info.resource] =
        num(player.strategic[info.resource]) - info.resourceCost;
    }
  }
  var oldName = unit.name;
  unit.type = info.to.id;
  unit.maxMoves = info.to.movement;
  unit.moves = 0;
  unit.hasAttacked = true;
  // 升級保留經驗、晉升與生命；兵種改變時晉升樹不相容者保留效果（簡化）
  if (info.to.charges) unit.charges = info.to.charges;
  log(game, '「' + oldName + '」已升級為' + info.to.name +
    '（花費 ' + info.goldCost + ' 金幣）。');
  if (typeof civ.onUnitUpgraded === 'function') {
    try { civ.onUnitUpgraded(game, unit, info); } catch (e) { /* ignore */ }
  }
  return { ok: true, to: info.to, goldCost: info.goldCost };
}
civ.upgradeUnit = upgradeUnit;

// 單位是否已過時（可升級且落後時代）。
function isObsolete(game, unit) {
  var def = unitDef(unit);
  if (!def || !def.upgradesTo) return false;
  var nextDef = unitDef(def.upgradesTo);
  if (!nextDef) return false;
  var era = playerEra(game, unit.owner);
  return era - def.era >= 2 ||
    (nextDef.tech && hasTech(game, unit.owner, nextDef.tech));
}
civ.isObsolete = isObsolete;

// 合併為軍級（corps）／艦隊，兩次合併為軍團（army）／無敵艦隊。
function formCorps(game, unitA, unitB) {
  if (!unitA || !unitB) return { ok: false, reason: '單位不存在' };
  if (str(unitA.owner) !== str(unitB.owner)) {
    return { ok: false, reason: '只能合併己方單位' };
  }
  if (unitA.type !== unitB.type) {
    return { ok: false, reason: '只能合併同類型單位' };
  }
  if (!isMilitary(unitA)) return { ok: false, reason: '只有軍事單位可編制' };
  if (hexDistance(unitA, unitB) > 1) {
    return { ok: false, reason: '合併單位須相鄰或同格' };
  }
  if (!hasCivic(game, unitA.owner, 'nationalism') &&
      playerEra(game, unitA.owner) < 5) {
    return { ok: false, reason: '需要「民族主義」市政才能編制軍級單位' };
  }
  var formationOrder = ['single', 'corps', 'army'];
  var aIdx = formationOrder.indexOf(unitA.formation || 'single');
  var bIdx = formationOrder.indexOf(unitB.formation || 'single');
  if (aIdx >= 2) return { ok: false, reason: '已是最高編制（軍團）' };
  if (aIdx === 1 && !hasCivic(game, unitA.owner, 'mobilization') &&
      playerEra(game, unitA.owner) < 6) {
    return { ok: false, reason: '需要「動員」市政才能編制軍團' };
  }
  var newFormation = formationOrder[aIdx + 1];
  if (isNaval(unitA)) {
    newFormation = newFormation === 'corps' ? 'fleet' : 'armada';
  }
  // 保留經驗較高者為主體
  var primary = num(unitA.xp) >= num(unitB.xp) ? unitA : unitB;
  var secondary = primary === unitA ? unitB : unitA;
  primary.formation = newFormation;
  primary.hp = Math.min(100,
    Math.round((num(primary.hp, 100) + num(secondary.hp, 100)) / 2) + 10);
  primary.xp = Math.max(num(primary.xp), num(secondary.xp));
  primary.level = Math.max(num(primary.level, 1), num(secondary.level, 1));
  var mergedPromos = uniq((primary.promotions || [])
    .concat(secondary.promotions || []));
  primary.promotions = mergedPromos.slice(0,
    Math.max(primary.promotions.length, secondary.promotions.length) + 1);
  primary.moves = 0;
  removeUnit(game, secondary, null);
  var formationName = { corps: '軍級', army: '軍團', fleet: '艦隊',
    armada: '無敵艦隊' }[newFormation];
  log(game, '「' + primary.name + '」已編制為' + formationName + '編制，戰鬥力提升。');
  return { ok: true, unit: primary, formation: newFormation };
}
civ.formCorps = formCorps;
civ.formArmy = formCorps;
civ.mergeUnits = formCorps;


/* ============================================================
 * 三十、宗教單位
 * ============================================================ */

function theologicalStrength(game, unit) {
  var def = unitDef(unit);
  var base = def ? (def.religiousStrength || 100) : 100;
  var total = base + healthModifier(unit);
  if (unit.type === 'apostle' && isArr(unit.apostlePromotions) &&
      has(unit.apostlePromotions, 'debater')) total += 20;
  var tile = tileAt(game, unit.q, unit.r);
  var owner = tileOwnerId(game, tile);
  if (owner !== null && str(owner) === str(unit.owner)) total += 5;
  return total;
}
civ.theologicalStrength = theologicalStrength;

function nearestCity(game, pos, filterFn) {
  var cities = citiesOf(game).filter(filterFn || function () { return true; });
  if (!cities.length) return null;
  cities.sort(function (a, b) {
    return hexDistance(pos, a) - hexDistance(pos, b);
  });
  return cities[0];
}

// civ.spreadReligionByUnit(game, unit, targetCity?)：
// 優先 civ.spreadReligion hook（宗教模組），缺席時以壓力值 fallback。
function spreadReligionByUnit(game, unit, targetCity) {
  if (!unit || !isReligious(unit)) {
    return { ok: false, reason: '只有宗教單位可以傳教' };
  }
  if (num(unit.spreadCharges) <= 0) {
    return { ok: false, reason: '傳教次數已用盡' };
  }
  var city = targetCity || nearestCity(game, unit, function (c) {
    return hexDistance(unit, c) <= 1;
  });
  if (!city) return { ok: false, reason: '須在城市相鄰格傳教' };
  if (hexDistance(unit, city) > 1) {
    return { ok: false, reason: '目標城市不在相鄰格' };
  }
  if (!unit.religionId) {
    var player = playerById(game, unit.owner);
    unit.religionId = player && (player.religionId || player.religion) || null;
    if (!unit.religionId) return { ok: false, reason: '單位未歸屬任何宗教' };
  }
  if (typeof civ.spreadReligion === 'function' &&
      !civ.spreadReligion._isUnitsFallback) {
    try {
      var hooked = civ.spreadReligion(game, unit, city);
      if (hooked && hooked.ok === false) return hooked;
      unit.spreadCharges = num(unit.spreadCharges) - 1;
      unit.moves = 0;
      if (unit.spreadCharges <= 0) removeUnit(game, unit, '傳教完成後解散');
      return isObj(hooked) ? hooked : { ok: true, city: city };
    } catch (e) { /* fallback */ }
  }
  var pressure = unit.type === 'apostle' ? 200 : 100;
  if (isArr(unit.apostlePromotions) &&
      has(unit.apostlePromotions, 'proselytizer')) pressure += 100;
  if (!isObj(city.religionPressure)) city.religionPressure = {};
  city.religionPressure[unit.religionId] =
    num(city.religionPressure[unit.religionId]) + pressure;
  // 移除其他宗教部分壓力
  Object.keys(city.religionPressure).forEach(function (rid) {
    if (str(rid) !== str(unit.religionId)) {
      city.religionPressure[rid] =
        Math.max(0, num(city.religionPressure[rid]) - pressure / 2);
    }
  });
  // 判定城市主流宗教
  var bestReligion = null;
  var bestPressure = 0;
  Object.keys(city.religionPressure).forEach(function (rid) {
    if (city.religionPressure[rid] > bestPressure) {
      bestPressure = city.religionPressure[rid];
      bestReligion = rid;
    }
  });
  var converted = false;
  if (bestReligion && str(city.religionId) !== str(bestReligion)) {
    city.religionId = bestReligion;
    converted = true;
  }
  unit.spreadCharges = num(unit.spreadCharges) - 1;
  unit.moves = 0;
  log(game, '「' + unit.name + '」在「' + (city.name || '城市') +
    '」傳教' + (converted ? '，該城已改宗！' : '。'), 'religion');
  var consumed = false;
  if (unit.spreadCharges <= 0) {
    removeUnit(game, unit, null);
    consumed = true;
  }
  return {
    ok: true, city: city, pressure: pressure,
    converted: converted, unitConsumed: consumed
  };
}
civ.spreadReligionByUnit = spreadReligionByUnit;
if (typeof civ.spreadReligion !== 'function') {
  var spreadFallback = function (game, unit, city) {
    return spreadReligionByUnit(game, unit, city);
  };
  spreadFallback._isUnitsFallback = true;
  civ.spreadReligion = spreadFallback;
}

function applyTheologicalVictory(game, winner, loser) {
  var city = nearestCity(game, loser, function (c) {
    return hexDistance(loser, c) <= 6;
  });
  if (!city || !winner.religionId) return;
  if (!isObj(city.religionPressure)) city.religionPressure = {};
  city.religionPressure[winner.religionId] =
    num(city.religionPressure[winner.religionId]) + 100;
  if (loser.religionId) {
    city.religionPressure[loser.religionId] =
      Math.max(0, num(city.religionPressure[loser.religionId]) - 100);
  }
  log(game, '神學勝利使「' + (city.name || '附近城市') +
    '」的宗教壓力轉向勝方。', 'religion');
}
civ.applyTheologicalVictory = applyTheologicalVictory;

// 譴責異端：軍事單位相鄰消滅敵方宗教單位（需戰爭狀態）。
function condemnHeretic(game, unit, q, r) {
  if (!unit || !isMilitary(unit)) {
    return { ok: false, reason: '只有軍事單位可以譴責異端' };
  }
  if (hexDistance(unit, { q: q, r: r }) !== 1) {
    return { ok: false, reason: '目標須相鄰' };
  }
  var target = unitsAt(game, q, r).filter(function (u) {
    return isReligious(u) && str(u.owner) !== str(unit.owner);
  })[0];
  if (!target) return { ok: false, reason: '目標格無敵方宗教單位' };
  if (!isAtWar(game, unit.owner, target.owner)) {
    return { ok: false, reason: '須處於戰爭狀態才能譴責異端' };
  }
  var city = nearestCity(game, target, function (c) {
    return hexDistance(target, c) <= 6;
  });
  if (city && target.religionId && isObj(city.religionPressure)) {
    city.religionPressure[target.religionId] =
      Math.max(0, num(city.religionPressure[target.religionId]) - 100);
  }
  killUnit(game, target, unit);
  unit.moves = Math.max(0, num(unit.moves) - 1);
  gainXp(game, unit, 3, 'condemn');
  log(game, '「' + unit.name + '」譴責並驅逐了異端傳教士。', 'religion');
  return { ok: true };
}
civ.condemnHeretic = condemnHeretic;

// 治療宗教單位（上師光環已含於 supportAura；此為主動治療）。
function healReligiousUnits(game, guru) {
  if (!guru || guru.type !== 'guru') {
    return { ok: false, reason: '只有上師可以治療宗教單位' };
  }
  if (num(guru.spreadCharges, 3) <= 0 && num(guru.charges) <= 0) {
    // 上師以 charges 計，fallback 3 次
    if (guru.charges === undefined) guru.charges = 3;
    else return { ok: false, reason: '治療次數已用盡' };
  }
  var healed = [];
  unitsOf(game).forEach(function (u) {
    if (str(u.owner) !== str(guru.owner)) return;
    if (!isReligious(u) || str(u.id) === str(guru.id)) return;
    if (hexDistance(guru, u) > 1) return;
    var amount = applyHeal(game, u, 40);
    if (amount > 0) healed.push({ unit: u, amount: amount });
  });
  guru.charges = num(guru.charges, 3) - 1;
  guru.moves = 0;
  if (guru.charges <= 0) removeUnit(game, guru, null);
  return { ok: true, healed: healed };
}
civ.healReligiousUnits = healReligiousUnits;

/* ============================================================
 * 三十一、偉人啟動效果
 * ============================================================ */

var GREAT_PERSON_EFFECTS = {
  general: {
    name: '大將軍',
    activate: function (game, unit) {
      // 退役：周圍友軍治療並獲得經驗
      var affected = 0;
      unitsOf(game).forEach(function (u) {
        if (str(u.owner) !== str(unit.owner) || !isMilitary(u)) return;
        if (hexDistance(unit, u) > 2) return;
        applyHeal(game, u, 30);
        gainXp(game, u, 10, 'great_general');
        affected++;
      });
      return '周圍 ' + affected + ' 支友軍回復並獲得經驗';
    }
  },
  admiral: {
    name: '海軍上將',
    activate: function (game, unit) {
      var affected = 0;
      unitsOf(game).forEach(function (u) {
        if (str(u.owner) !== str(unit.owner) || !isNaval(u)) return;
        if (hexDistance(unit, u) > 2) return;
        applyHeal(game, u, 40);
        gainXp(game, u, 10, 'great_admiral');
        affected++;
      });
      return '周圍 ' + affected + ' 艘友軍艦艇回復並獲得經驗';
    }
  },
  scientist: {
    name: '大科學家',
    activate: function (game, unit, city) {
      var player = playerById(game, unit.owner);
      var amount = 100 + playerEra(game, unit.owner) * 50;
      if (player) player.science = num(player.science) + amount;
      if (typeof civ.boostTech === 'function') {
        try { civ.boostTech(game, unit.owner); } catch (e) { /* ignore */ }
      }
      void city;
      return '獲得 ' + amount + ' 科技值';
    }
  },
  engineer: {
    name: '大工程師',
    activate: function (game, unit, city) {
      var target = city || nearestCity(game, unit, function (c) {
        return str(c.owner) === str(unit.owner);
      });
      var amount = 120 + playerEra(game, unit.owner) * 60;
      if (target) target.production = num(target.production) + amount;
      return '「' + (target ? target.name : '城市') + '」獲得 ' + amount + ' 生產力';
    }
  },
  merchant: {
    name: '大商人',
    activate: function (game, unit, city) {
      var player = playerById(game, unit.owner);
      var amount = 200 + playerEra(game, unit.owner) * 100;
      if (player) {
        player.gold = num(player.gold) + amount;
        player.tradeRouteCapacity = num(player.tradeRouteCapacity, 1) + 1;
      }
      void city;
      return '獲得 ' + amount + ' 金幣，貿易路線容量 +1';
    }
  },
  writer: {
    name: '大作家',
    activate: function (game, unit) {
      var player = playerById(game, unit.owner);
      if (player) {
        if (!isArr(player.greatWorks)) player.greatWorks = [];
        player.greatWorks.push({
          kind: 'writing', name: unit.gpName || unit.name + '的著作',
          culture: 4, tourism: 4
        });
        player.culture = num(player.culture) + 50;
      }
      return '創作了文學巨作，文化 +50';
    }
  },
  artist: {
    name: '大藝術家',
    activate: function (game, unit) {
      var player = playerById(game, unit.owner);
      if (player) {
        if (!isArr(player.greatWorks)) player.greatWorks = [];
        player.greatWorks.push({
          kind: 'art', name: unit.gpName || unit.name + '的畫作',
          culture: 3, tourism: 3
        });
        player.culture = num(player.culture) + 50;
      }
      return '創作了藝術巨作，文化 +50';
    }
  },
  musician: {
    name: '大音樂家',
    activate: function (game, unit) {
      var player = playerById(game, unit.owner);
      if (player) {
        if (!isArr(player.greatWorks)) player.greatWorks = [];
        player.greatWorks.push({
          kind: 'music', name: unit.gpName || unit.name + '的樂曲',
          culture: 4, tourism: 8
        });
      }
      return '創作了音樂巨作，旅遊業績提升';
    }
  },
  prophet: {
    name: '大先知',
    activate: function (game, unit, city) {
      if (typeof civ.foundReligion === 'function') {
        try {
          var result = civ.foundReligion(game, unit.owner, city || null);
          if (result && result.ok === false) return null;
        } catch (e) { /* fallback */ }
      }
      var player = playerById(game, unit.owner);
      if (player && !player.religionId) {
        player.religionId = 'religion_' + str(unit.owner);
        player.faith = num(player.faith) + 100;
      }
      return '創立了新的宗教，信仰 +100';
    }
  }
};
civ.GREAT_PERSON_EFFECTS = GREAT_PERSON_EFFECTS;

// civ.activateGreatPerson(game, unit, opts{city})
function activateGreatPerson(game, unit, opts) {
  opts = isObj(opts) ? opts : {};
  if (!unit) return { ok: false, reason: '單位不存在' };
  var def = unitDef(unit);
  if (!def || !def.greatPerson) {
    return { ok: false, reason: '只有偉人單位可以啟動偉人效果' };
  }
  var gpType = unit.gpType || def.gpType;
  // 外部偉人模組 hook 優先
  if (typeof civ.onGreatPersonActivated === 'function') {
    try {
      var hooked = civ.onGreatPersonActivated(game, unit, opts);
      if (hooked && hooked.ok === false) return hooked;
      if (hooked && hooked.ok) {
        removeUnit(game, unit, null);
        return hooked;
      }
    } catch (e) { /* fallback */ }
  }
  var effect = GREAT_PERSON_EFFECTS[gpType];
  if (!effect) return { ok: false, reason: '未知偉人類型：' + str(gpType) };
  var city = opts.city || cityAt(game, unit.q, unit.r);
  if ((gpType === 'engineer' || gpType === 'prophet') && city &&
      str(city.owner) !== str(unit.owner)) {
    return { ok: false, reason: '須在己方城市啟動' };
  }
  var description = effect.activate(game, unit, city);
  if (description === null) return { ok: false, reason: '啟動失敗' };
  log(game, effect.name + '「' + unit.name + '」啟動效果：' + description + '。',
    'great_person');
  removeUnit(game, unit, null);
  return { ok: true, gpType: gpType, description: description };
}
civ.activateGreatPerson = activateGreatPerson;

/* ============================================================
 * 三十二、蠻族營地與劫掠隊
 * ============================================================ */

function ensureBarbarianPlayer(game) {
  var existing = playerById(game, -1) || playerById(game, 'barbarian');
  if (existing) return existing;
  var barb = {
    id: -1, name: '蠻族', isAI: true, gold: 0,
    techs: [], civics: [], strategic: {}, relations: {}
  };
  if (isArr(game.players)) game.players.push(barb);
  else if (isObj(game.players)) game.players[-1] = barb;
  else game.players = [barb];
  return barb;
}
civ.ensureBarbarianPlayer = ensureBarbarianPlayer;

var BARBARIAN_COMPOSITIONS = [
  { era: 0, melee: 'warrior', ranged: 'slinger', cavalry: null, naval: 'galley' },
  { era: 1, melee: 'swordsman', ranged: 'archer', cavalry: 'horseman', naval: 'quadrireme' },
  { era: 2, melee: 'man_at_arms', ranged: 'crossbowman', cavalry: 'knight', naval: 'caravel' },
  { era: 3, melee: 'musketman', ranged: 'crossbowman', cavalry: 'cuirassier', naval: 'frigate' },
  { era: 4, melee: 'line_infantry', ranged: 'field_cannon', cavalry: 'cavalry', naval: 'ironclad' },
  { era: 5, melee: 'infantry', ranged: 'machine_gun', cavalry: 'tank', naval: 'destroyer' },
  { era: 6, melee: 'mechanized_infantry', ranged: 'machine_gun', cavalry: 'modern_armor', naval: 'missile_cruiser' }
];
function barbarianComposition(era) {
  var idx = clamp(Math.floor(num(era)), 0, BARBARIAN_COMPOSITIONS.length - 1);
  return BARBARIAN_COMPOSITIONS[idx];
}
civ.barbarianComposition = barbarianComposition;

// civ.spawnBarbarianCamp(game, q, r, opts{era, coastal})
function spawnBarbarianCamp(game, q, r, opts) {
  opts = isObj(opts) ? opts : {};
  ensureBarbarianPlayer(game);
  var tile = tileAt(game, q, r);
  if (tile && (isWaterTile(tile) || isImpassableTile(tile))) {
    return { ok: false, reason: '蠻族營地須位於可通行陸地' };
  }
  if (!isArr(game.barbarianCamps)) game.barbarianCamps = [];
  var era = opts.era !== undefined ? num(opts.era) :
    clamp(Math.floor((num(game.turn, 1) - 1) / 40), 0, 6);
  var comp = barbarianComposition(era);
  var camp = {
    id: nextId(game, 'barbarianCamp'), q: num(q), r: num(r),
    era: era, spawnedTurn: num(game.turn, 1),
    lastRaidTurn: 0, scoutedCityId: null
  };
  game.barbarianCamps.push(camp);
  if (tile) tile.barbarianCamp = camp.id;
  var spawned = [];
  var defender = spawnUnit(game, -1, comp.melee, q, r,
    { name: '營地守衛', silent: true, allowStackOverride: false });
  if (defender) {
    defender.campId = camp.id;
    defender.fortified = true;
    spawned.push(defender);
  }
  if (opts.withScout !== false) {
    var scoutSpot = findSpawnTile(game, -1, 'scout', q, r, 2);
    if (scoutSpot) {
      var scout = spawnUnit(game, -1, 'scout', scoutSpot.q, scoutSpot.r,
        { name: '蠻族偵察兵', silent: true });
      if (scout) { scout.campId = camp.id; spawned.push(scout); }
    }
  }
  var coastal = neighbors(q, r).some(function (c) {
    var t = tileAt(game, c.q, c.r);
    return t && isWaterTile(t);
  });
  if (coastal && comp.naval && opts.withNaval !== false) {
    var waterSpot = neighbors(q, r).filter(function (c) {
      var t = tileAt(game, c.q, c.r);
      return t && isWaterTile(t);
    })[0];
    if (waterSpot) {
      var ship = spawnUnit(game, -1, comp.naval, waterSpot.q, waterSpot.r,
        { name: '蠻族海盜船', silent: true });
      if (ship) { ship.campId = camp.id; spawned.push(ship); }
    }
  }
  log(game, '蠻族營地出現在 (' + q + ',' + r + ')。', 'barbarian');
  return { ok: true, camp: camp, units: spawned };
}
civ.spawnBarbarianCamp = spawnBarbarianCamp;

// 劫掠隊編成：依時代與目標城市強度組成。
function spawnRaidParty(game, camp, targetCity) {
  if (!camp) return { ok: false, reason: '營地不存在' };
  ensureBarbarianPlayer(game);
  var era = camp.era !== undefined ? num(camp.era) : 0;
  var comp = barbarianComposition(era);
  var types = [comp.melee, comp.melee, comp.ranged];
  if (comp.cavalry) types.push(comp.cavalry);
  if (era >= 2) types.push(comp.ranged);
  if (era >= 4) types.push(comp.melee);
  var spawned = [];
  types.forEach(function (type) {
    var spot = findSpawnTile(game, -1, type, camp.q, camp.r, 2);
    if (!spot) return;
    var unit = spawnUnit(game, -1, type, spot.q, spot.r,
      { name: '蠻族劫掠者', silent: true });
    if (unit) {
      unit.campId = camp.id;
      unit.raidTargetCityId = targetCity ? targetCity.id : null;
      if (targetCity) setUnitPath(game, unit, targetCity.q, targetCity.r);
      spawned.push(unit);
    }
  });
  camp.lastRaidTurn = num(game.turn, 1);
  log(game, '蠻族劫掠隊（' + spawned.length + ' 支單位）出發' +
    (targetCity ? '襲擊「' + (targetCity.name || '城市') + '」' : '') + '。',
    'barbarian');
  return { ok: true, units: spawned };
}
civ.spawnRaidParty = spawnRaidParty;

// 清除營地檢查：軍事單位踏入營地格且守衛已滅。
function clearBarbarianCamp(game, unit) {
  if (!unit || !isMilitary(unit)) return { ok: false, reason: '只有軍事單位可清除營地' };
  if (!isArr(game.barbarianCamps)) return { ok: false, reason: '無蠻族營地' };
  var camp = game.barbarianCamps.filter(function (c) {
    return num(c.q) === num(unit.q) && num(c.r) === num(unit.r);
  })[0];
  if (!camp) return { ok: false, reason: '此格無蠻族營地' };
  var guards = unitsAt(game, camp.q, camp.r).filter(function (u) {
    return isBarbarianId(u.owner) && isMilitary(u);
  });
  if (guards.length) return { ok: false, reason: '營地守衛尚未消滅' };
  game.barbarianCamps = game.barbarianCamps.filter(function (c) {
    return c !== camp;
  });
  var tile = tileAt(game, camp.q, camp.r);
  if (tile) tile.barbarianCamp = null;
  var gold = 50 + num(camp.era) * 25;
  var player = playerById(game, unit.owner);
  if (player) player.gold = num(player.gold) + gold;
  gainXp(game, unit, 5, 'clear_camp');
  log(game, '「' + unit.name + '」清除了蠻族營地，獲得 ' + gold + ' 金幣。',
    'barbarian');
  return { ok: true, gold: gold };
}
civ.clearBarbarianCamp = clearBarbarianCamp;

/* ============================================================
 * 三十三、維護費、軍事分數與報告
 * ============================================================ */

function unitUpkeep(game, unit) {
  var def = unitDef(unit);
  if (!def) return 0;
  var upkeep = def.upkeep;
  if (unit.formation === 'corps' || unit.formation === 'fleet') {
    upkeep = Math.round(upkeep * 1.5);
  }
  if (unit.formation === 'army' || unit.formation === 'armada') {
    upkeep = upkeep * 2;
  }
  if (hasPolicy(game, unit.owner, 'conscription')) {
    upkeep = Math.max(0, upkeep - 1);
  }
  if (hasPolicy(game, unit.owner, 'levee_en_masse')) {
    upkeep = Math.max(0, upkeep - 2);
  }
  return upkeep;
}
civ.unitUpkeep = unitUpkeep;

function totalUpkeep(game, pid) {
  return unitsOfPlayer(game, pid).reduce(function (sum, u) {
    return sum + unitUpkeep(game, u);
  }, 0);
}
civ.totalUnitUpkeep = totalUpkeep;

// 支付維護費；金幣不足時解散最弱單位直到可負擔（回傳明細）。
function payUnitUpkeep(game, pid) {
  var player = playerById(game, pid);
  if (!player) return { ok: false, reason: '玩家不存在' };
  var upkeep = totalUpkeep(game, pid);
  var disbanded = [];
  while (num(player.gold) < upkeep && upkeep > 0) {
    var candidates = militaryUnitsOf(game, pid).sort(function (a, b) {
      return unitStrength(game, a) - unitStrength(game, b);
    });
    if (!candidates.length) break;
    var weakest = candidates[0];
    disbanded.push(weakest.name);
    removeUnit(game, weakest, '因無力支付維護費而解散');
    upkeep = totalUpkeep(game, pid);
  }
  player.gold = num(player.gold) - upkeep;
  return { ok: true, paid: upkeep, disbanded: disbanded, goldLeft: player.gold };
}
civ.payUnitUpkeep = payUnitUpkeep;

// civ.armyStrength(game, pid)：軍事分數（示意，加權戰鬥力總和）。
function armyStrength(game, pid) {
  var score = 0;
  militaryUnitsOf(game, pid).forEach(function (u) {
    var def = unitDef(u);
    if (!def) return;
    var power = Math.max(def.strength, def.rangedStrength || 0);
    power += formationBonus(u);
    power *= 0.5 + 0.5 * (num(u.hp, 100) / 100);
    power *= 1 + num(u.level, 1) * 0.03;
    score += power;
  });
  citiesOf(game).filter(function (c) {
    return str(c.owner) === str(pid);
  }).forEach(function (c) {
    score += cityCombatStrength(game, c) * 0.5;
    if (cityWallHp(c) > 0) score += 10;
  });
  return Math.round(score);
}
civ.armyStrength = armyStrength;
civ.militaryScore = armyStrength;

function describeUnit(game, unit) {
  var def = unitDef(unit);
  if (!def) return '未知單位';
  var parts = [];
  parts.push(def.name + '「' + (unit.name || '') + '」');
  parts.push(classNameZh(def['class']) + '・' + eraName(def.era));
  if (def.military) {
    parts.push('戰鬥力 ' + unitStrength(game, unit));
    if (def.rangedStrength !== null) {
      parts.push('遠程 ' + def.rangedStrength + '（射程 ' +
        attackRange(game, unit) + '）');
    }
  }
  if (def.religious) parts.push('神學戰鬥力 ' + theologicalStrength(game, unit));
  parts.push('生命 ' + num(unit.hp, 100) + '/100');
  parts.push('移動 ' + num(unit.moves) + '/' + baseMovePoints(game, unit));
  if (unit.level > 1 || unit.xp > 0) {
    parts.push(unit.level + ' 級（經驗 ' + num(unit.xp) + '）');
  }
  if (isArr(unit.promotions) && unit.promotions.length) {
    parts.push('晉升：' + unit.promotions.map(function (pid) {
      var p = promotionDef(pid);
      return p ? p.name : pid;
    }).join('、'));
  }
  if (pendingPromotions(unit) > 0) parts.push('★ 可晉升');
  if (unit.formation && unit.formation !== 'single') {
    parts.push({ corps: '軍級編制', army: '軍團編制',
      fleet: '艦隊編制', armada: '無敵艦隊編制' }[unit.formation] || unit.formation);
  }
  if (unit.fortified) parts.push('駐紮中');
  if (unit.sleeping) parts.push('睡眠中');
  if (unit.alert) parts.push('警戒中');
  if (unit.embarked) parts.push('登船中');
  if (num(unit.charges) > 0) parts.push('建造次數 ' + unit.charges);
  if (num(unit.spreadCharges) > 0) parts.push('傳教次數 ' + unit.spreadCharges);
  var tile = tileAt(game, unit.q, unit.r);
  if (tile) parts.push('位於' + tileNameZh(tile) + ' (' + unit.q + ',' + unit.r + ')');
  return parts.join('｜');
}
civ.describeUnit = describeUnit;

// civ.unitReport(game, pid)：zh-TW 軍事報告。
function unitReport(game, pid) {
  var units = unitsOfPlayer(game, pid);
  var military = units.filter(isMilitary);
  var civilian = units.filter(function (u) { return !isMilitary(u); });
  var byClass = {};
  military.forEach(function (u) {
    var def = unitDef(u);
    var cls = def ? def['class'] : 'unknown';
    byClass[cls] = num(byClass[cls]) + 1;
  });
  var lines = [];
  lines.push('=== 軍事報告（第 ' + num(game && game.turn, 1) + ' 回合）===');
  lines.push('軍事分數：' + armyStrength(game, pid) + '（示意）');
  lines.push('軍事單位：' + military.length + ' 支' +
    (military.length ? '（' + Object.keys(byClass).map(function (cls) {
      return classNameZh(cls) + ' ' + byClass[cls];
    }).join('、') + '）' : ''));
  lines.push('非軍事單位：' + civilian.length + ' 支');
  lines.push('每回合維護費：' + totalUpkeep(game, pid) + ' 金幣');
  var wounded = military.filter(function (u) { return num(u.hp, 100) < 100; });
  if (wounded.length) {
    lines.push('受傷單位：' + wounded.map(function (u) {
      return u.name + '（' + num(u.hp) + '）';
    }).join('、'));
  }
  var promotable = military.filter(function (u) {
    return pendingPromotions(u) > 0;
  });
  if (promotable.length) {
    lines.push('可晉升：' + promotable.map(function (u) {
      return u.name;
    }).join('、'));
  }
  var obsolete = military.filter(function (u) { return isObsolete(game, u); });
  if (obsolete.length) {
    lines.push('已過時可升級：' + obsolete.map(function (u) {
      var info = upgradeInfo(game, u);
      return u.name + '→' + (info.to ? info.to.name : '?');
    }).join('、'));
  }
  var idle = units.filter(function (u) {
    return num(u.moves) > 0 && !u.sleeping && !u.fortified && !u.path;
  });
  lines.push('待命單位：' + idle.length + ' 支');
  return lines.join('\n');
}
civ.unitReport = unitReport;

/* ============================================================
 * 三十四、可用行動清單（供 UI 渲染按鈕）
 * ============================================================ */

function availableActions(game, unit) {
  var actions = [];
  if (!unit) return actions;
  var def = unitDef(unit);
  if (!def) return actions;
  function add(id, name, enabled, reason) {
    actions.push({
      id: id, name: name, enabled: enabled !== false,
      reason: enabled === false ? reason : null
    });
  }
  if (num(unit.moves) > 0 && def.domain !== 'air') add('move', '移動');
  if (def.military || def.religious) {
    add('attack', '攻擊', num(unit.moves) > 0 && !unit.hasAttacked,
      unit.hasAttacked ? '本回合已攻擊' : '移動力不足');
  }
  if (def.military) {
    add('fortify', '駐紮');
    add('alert', '警戒');
    if (num(unit.hp, 100) < 100) add('heal', '治療');
    if (canPillage(game, unit)) add('pillage', '掠奪');
    var tile = tileAt(game, unit.q, unit.r);
    if (tile && tile.barbarianCamp !== null &&
        tile.barbarianCamp !== undefined) add('clear_camp', '清除蠻族營地');
    var upgrade = upgradeInfo(game, unit);
    if (upgrade.to) add('upgrade', '升級為' + upgrade.to.name, upgrade.ok, upgrade.reason);
    if (pendingPromotions(unit) > 0) add('promote', '晉升');
  }
  if (unit.type === 'settler') {
    var found = canFoundCityDetailed(game, unit);
    add('found_city', '建立城市', found.ok, found.reason);
  }
  if (unit.type === 'builder' || unit.type === 'military_engineer') {
    validImprovements(game, unit).forEach(function (imp) {
      add('build:' + imp.id, '建造' + imp.name);
    });
    var hereTile = tileAt(game, unit.q, unit.r);
    if (hereTile && hereTile.pillaged) add('repair', '修復設施');
    if (hereTile && REMOVE_FEATURE_YIELDS[lower(hereTile.feature)]) {
      add('remove_feature', '清除地貌');
    }
    if (unit.type === 'military_engineer') add('build_road', '修建道路');
  }
  if (unit.type === 'trader' && !unit.tradeRoute) add('trade_route', '建立貿易路線');
  if (unit.type === 'archaeologist') add('dig', '挖掘遺址');
  if (unit.type === 'naturalist') add('national_park', '建立國家公園');
  if (def.religious && num(unit.spreadCharges) > 0) add('spread', '傳教');
  if (unit.type === 'guru') add('heal_religious', '治療宗教單位');
  if (def.greatPerson) add('activate_gp', '啟動偉人效果');
  if (def.domain === 'air') {
    add('air_strike', '空襲', num(unit.moves) > 0, '本回合已行動');
    add('rebase', '轉場');
    if (!def.bombard) add('patrol', '空中巡邏');
  }
  if (def.domain === 'sea') add('coastal_raid', '沿岸劫掠');
  add('sleep', '睡眠');
  add('skip', '跳過回合');
  add('disband', '解散');
  return actions;
}
civ.availableActions = availableActions;

// 統一行動分派（UI 按鈕 id → 實際函式）。
function performAction(game, unit, actionId, opts) {
  opts = isObj(opts) ? opts : {};
  if (str(actionId).indexOf('build:') === 0) {
    return buildImprovement(game, unit, str(actionId).slice(6));
  }
  switch (actionId) {
    case 'move': return moveUnit(game, unit, opts.q, opts.r);
    case 'attack': return attack(game, unit, opts.q, opts.r);
    case 'fortify': return fortifyUnit(game, unit);
    case 'alert': return alertUnit(game, unit);
    case 'heal': return healOrder(game, unit);
    case 'pillage': return pillageTile(game, unit);
    case 'clear_camp': return clearBarbarianCamp(game, unit);
    case 'upgrade': return upgradeUnit(game, unit);
    case 'promote': return promoteUnit(game, unit, opts.promotionId);
    case 'found_city': return settlerFoundCity(game, unit, opts);
    case 'repair': return repairTile(game, unit);
    case 'remove_feature': return removeFeature(game, unit);
    case 'build_road': return buildRoad(game, unit);
    case 'trade_route': return startTraderRoute(game, unit, opts.city);
    case 'dig': return archaeologistDig(game, unit);
    case 'national_park': return naturalistPark(game, unit);
    case 'spread': return spreadReligionByUnit(game, unit, opts.city);
    case 'heal_religious': return healReligiousUnits(game, unit);
    case 'activate_gp': return activateGreatPerson(game, unit, opts);
    case 'air_strike': return attack(game, unit, opts.q, opts.r);
    case 'rebase': return rebaseAirUnit(game, unit, opts.q, opts.r);
    case 'patrol': return airPatrol(game, unit);
    case 'coastal_raid': return coastalRaid(game, unit, opts.q, opts.r);
    case 'sleep': return sleepUnit(game, unit);
    case 'skip': return skipUnit(game, unit);
    case 'disband': return civ.disbandUnit(game, unit);
    default: return { ok: false, reason: '未知行動：' + str(actionId) };
  }
}
civ.performUnitAction = performAction;

/* ============================================================
 * 三十五、AI 輔助：威脅評估與目標選擇
 * ============================================================ */

function threatAt(game, pid, q, r) {
  var threat = 0;
  unitsOf(game).forEach(function (u) {
    if (str(u.owner) === str(pid)) return;
    if (!isAtWar(game, pid, u.owner)) return;
    if (!isMilitary(u)) return;
    var dist = hexDistance(u, { q: q, r: r });
    var range = attackRange(game, u);
    var reach = range + baseMovePoints(game, u);
    if (dist <= range) threat += unitStrength(game, u, { attacking: true });
    else if (dist <= reach) {
      threat += unitStrength(game, u, { attacking: true }) * 0.5;
    }
  });
  return Math.round(threat);
}
civ.threatAt = threatAt;

function bestTarget(game, unit) {
  var candidates = [];
  unitsOf(game).forEach(function (u) {
    if (str(u.owner) === str(unit.owner)) return;
    if (!isAtWar(game, unit.owner, u.owner)) return;
    if (!isMilitary(u) && !isCivilian(u)) return;
    var dist = hexDistance(unit, u);
    if (dist > attackRange(game, unit) + baseMovePoints(game, unit)) return;
    var preview = combatPreview(game, unit, u);
    if (!preview.ok) return;
    var score = preview.damage.expected - num(u.hp, 100) * 0.3;
    if (preview.killChance > 0.5) score += 40;
    if (isCivilian(u)) score += 30;
    if (preview.retaliation) score -= preview.retaliation.expected * 0.6;
    candidates.push({ unit: u, score: score, preview: preview });
  });
  citiesOf(game).forEach(function (c) {
    if (str(c.owner) === str(unit.owner)) return;
    if (!isAtWar(game, unit.owner, c.owner)) return;
    var dist = hexDistance(unit, c);
    if (dist > attackRange(game, unit) + baseMovePoints(game, unit)) return;
    var preview = combatPreview(game, unit, c);
    if (!preview.ok) return;
    var score = preview.damage.expected * 0.8;
    if (cityHp(c) < 60) score += 30;
    candidates.push({ city: c, score: score, preview: preview });
  });
  candidates.sort(function (a, b) { return b.score - a.score; });
  return candidates[0] || null;
}
civ.bestTarget = bestTarget;

// 簡易 AI 單位行動：治療／晉升／攻擊最佳目標／朝敵推進／駐紮。
function aiUnitAct(game, unit) {
  if (!unit || num(unit.moves) <= 0) return { acted: false };
  if (pendingPromotions(unit) > 0) autoPromote(game, unit);
  if (num(unit.hp, 100) < 35 && enemyNear(game, unit, 2).length === 0) {
    healOrder(game, unit);
    return { acted: true, action: 'heal' };
  }
  var target = bestTarget(game, unit);
  if (target) {
    var pos = target.unit || target.city;
    var dist = hexDistance(unit, pos);
    if (dist <= (target.preview.mode === 'melee' ? 1 :
        attackRange(game, unit))) {
      var result = attack(game, unit, pos.q, pos.r);
      return { acted: result.ok, action: 'attack', result: result };
    }
    // 朝目標推進至相鄰格
    var approach = neighbors(pos.q, pos.r).filter(function (c) {
      return canEnterTile(game, unit, c.q, c.r);
    }).sort(function (a, b) {
      return hexDistance(unit, a) - hexDistance(unit, b);
    })[0];
    if (approach) {
      var moved = moveUnit(game, unit, approach.q, approach.r);
      if (moved.ok && num(unit.moves) > 0 &&
          hexDistance(unit, pos) <= 1) {
        var followUp = attack(game, unit, pos.q, pos.r);
        return { acted: true, action: 'move_attack', result: followUp };
      }
      return { acted: moved.ok, action: 'advance' };
    }
  }
  if (canPillage(game, unit)) {
    var pillaged = pillageTile(game, unit);
    return { acted: pillaged.ok, action: 'pillage' };
  }
  fortifyUnit(game, unit);
  return { acted: true, action: 'fortify' };
}
civ.aiUnitAct = aiUnitAct;

/* ============================================================
 * 三十六、資料健檢與修復（存檔載入後呼叫）
 * ============================================================ */

function validateUnits(game) {
  var issues = [];
  var seenIds = {};
  unitsOf(game).slice().forEach(function (u) {
    if (!u || !unitDef(u)) {
      issues.push('移除未知類型單位：' + (u && u.type));
      removeUnit(game, u, null);
      return;
    }
    if (seenIds[str(u.id)]) {
      u.id = nextId(game, 'unit');
      issues.push('修正重複單位 id');
    }
    seenIds[str(u.id)] = true;
    if (u.hp === undefined) u.hp = 100;
    if (u.maxHp === undefined) u.maxHp = 100;
    if (!isArr(u.promotions)) u.promotions = [];
    if (u.formation === undefined) u.formation = 'single';
    if (u.level === undefined) u.level = levelForXp(u.xp);
    if (u.moves === undefined) u.moves = baseMovePoints(game, u);
    if (num(u.hp) <= 0) {
      issues.push('移除死亡單位：' + u.name);
      removeUnit(game, u, null);
    }
  });
  // 堆疊違規偵測（僅回報，不自動移動）
  var byTile = {};
  unitsOf(game).forEach(function (u) {
    var k = key(u.q, u.r) + ':' + stackingSlot(u);
    if (byTile[k]) issues.push('堆疊違規於 (' + u.q + ',' + u.r + ')');
    byTile[k] = u;
  });
  return issues;
}
civ.validateUnits = validateUnits;

})();
