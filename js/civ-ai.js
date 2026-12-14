// civ-ai.js — WhiskyBoss Everything #1002 文明模組：AI 對手、城邦與蠻族
// 純邏輯、headless；所有跨模組 API 皆於呼叫時以 typeof 守衛解析，缺失時降級不崩潰。
var KOS = globalThis.KOS || (globalThis.KOS = {});
(function () {
'use strict';
var civ = KOS.civ || (KOS.civ = {});

/* ============================================================
 * 基礎工具
 * ============================================================ */

function isFn(f) { return typeof f === 'function'; }
function isNum(n) { return typeof n === 'number' && isFinite(n); }
function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }
function clamp01(v) { return clamp(isNum(v) ? v : 0, 0, 1); }
function num(v, dflt) { return isNum(v) ? v : (dflt || 0); }
function str(v, dflt) { return typeof v === 'string' && v ? v : (dflt || ''); }
function arr(v) { return Array.isArray(v) ? v : []; }
function obj(v) { return v && typeof v === 'object' ? v : {}; }
function has(o, k) { return !!o && Object.prototype.hasOwnProperty.call(o, k); }
function keysOf(o) { return o && typeof o === 'object' ? Object.keys(o) : []; }
function sum(list, fn) {
  var s = 0;
  for (var i = 0; i < list.length; i++) s += num(fn ? fn(list[i], i) : list[i]);
  return s;
}
function avg(list, fn) { return list.length ? sum(list, fn) / list.length : 0; }
function maxBy(list, fn) {
  var best = null, bestV = -Infinity;
  for (var i = 0; i < list.length; i++) {
    var v = fn(list[i], i);
    if (isNum(v) && v > bestV) { bestV = v; best = list[i]; }
  }
  return best;
}
function minBy(list, fn) {
  var best = null, bestV = Infinity;
  for (var i = 0; i < list.length; i++) {
    var v = fn(list[i], i);
    if (isNum(v) && v < bestV) { bestV = v; best = list[i]; }
  }
  return best;
}
function sortDesc(list, fn) {
  return list.slice().sort(function (a, b) { return num(fn(b)) - num(fn(a)); });
}
function sortAsc(list, fn) {
  return list.slice().sort(function (a, b) { return num(fn(a)) - num(fn(b)); });
}
function unique(list) {
  var seen = {}, out = [];
  for (var i = 0; i < list.length; i++) {
    var k = String(list[i]);
    if (!seen[k]) { seen[k] = 1; out.push(list[i]); }
  }
  return out;
}
function includes(list, v) { return arr(list).indexOf(v) >= 0; }
function round2(v) { return Math.round(num(v) * 100) / 100; }
function pct(v) { return Math.round(clamp01(v) * 100) + '%'; }

// 以 game.rngState 為種子的確定性 RNG（mulberry32），確保重播一致。
function rngNext(game) {
  var s = (num(game && game.rngState, 123456789) >>> 0) || 123456789;
  s = (s + 0x6D2B79F5) >>> 0;
  if (game) game.rngState = s;
  var t = s;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
function rngInt(game, n) { return n <= 0 ? 0 : Math.floor(rngNext(game) * n); }
function rngRange(game, lo, hi) { return lo + rngNext(game) * (hi - lo); }
function rngPick(game, list) {
  if (!list || !list.length) return null;
  return list[rngInt(game, list.length)];
}
function rngChance(game, p) { return rngNext(game) < clamp01(p); }
function rngShuffle(game, list) {
  var a = list.slice();
  for (var i = a.length - 1; i > 0; i--) {
    var j = rngInt(game, i + 1);
    var tmp = a[i]; a[i] = a[j]; a[j] = tmp;
  }
  return a;
}
// 加權隨機挑選：items 為 [{item, weight}]，weight<=0 者排除。
function rngWeighted(game, items) {
  var total = 0, i;
  for (i = 0; i < items.length; i++) total += Math.max(0, num(items[i].weight));
  if (total <= 0) return items.length ? items[0].item : null;
  var roll = rngNext(game) * total;
  for (i = 0; i < items.length; i++) {
    roll -= Math.max(0, num(items[i].weight));
    if (roll <= 0) return items[i].item;
  }
  return items[items.length - 1].item;
}
// 從前 k 名中以分數加權挑選，避免 AI 行為完全可預測。
function pickTopK(game, scored, k, temperature) {
  if (!scored.length) return null;
  var top = scored.slice(0, Math.max(1, k));
  if (top.length === 1) return top[0];
  var temp = Math.max(0.05, num(temperature, 0.35));
  var base = top[top.length - 1].score;
  var items = top.map(function (s) {
    return { item: s, weight: Math.exp((num(s.score) - base) / (temp * 10 + 1)) };
  });
  return rngWeighted(game, items);
}

function log(game, pid, msg) {
  if (!game) return;
  if (!Array.isArray(game.log)) game.log = [];
  game.log.push({ turn: num(game.turn), pid: pid, kind: 'ai', text: msg });
  if (game.log.length > 4000) game.log.splice(0, game.log.length - 4000);
}

// 安全呼叫其他 civ 模組 API：不存在或拋錯時回傳 fallback，絕不中斷 AI 回合。
function callApi(name, args, fallback) {
  var fn = civ[name];
  if (!isFn(fn)) return fallback;
  try {
    var r = fn.apply(civ, args || []);
    return r === undefined ? fallback : r;
  } catch (e) {
    return fallback;
  }
}
function hasApi(name) { return isFn(civ[name]); }

/* ============================================================
 * 地圖存取（容忍 flat 陣列 / 二維陣列 / 物件字典三種 tiles 形狀）
 * ============================================================ */

var HEX_DIRS = [[1, 0], [1, -1], [0, -1], [-1, 0], [-1, 1], [0, 1]];

function allTiles(game) {
  var map = obj(game && game.map);
  var tiles = map.tiles;
  if (Array.isArray(tiles)) {
    if (tiles.length && Array.isArray(tiles[0])) {
      var flat = [];
      for (var r = 0; r < tiles.length; r++) {
        for (var q = 0; q < tiles[r].length; q++) {
          if (tiles[r][q]) flat.push(tiles[r][q]);
        }
      }
      return flat;
    }
    return tiles.filter(Boolean);
  }
  if (tiles && typeof tiles === 'object') {
    return keysOf(tiles).map(function (k) { return tiles[k]; }).filter(Boolean);
  }
  return [];
}
function tileIndex(game) {
  var rawTiles = game && game.map && game.map.tiles;
  if (game && game._aiTileCache && game._aiTileCache.raw === rawTiles &&
      game._aiTileCache.turn === num(game.turn)) {
    return game._aiTileCache.index;
  }
  var tiles = allTiles(game);
  var stamp = tiles.length + ':' + num(game && game.turn);
  var index = {};
  for (var i = 0; i < tiles.length; i++) {
    index[tiles[i].q + ',' + tiles[i].r] = tiles[i];
  }
  if (game) {
    game._aiTileCache = { stamp: stamp, index: index, raw: rawTiles, turn: num(game.turn) };
  }
  return index;
}
function tileAt(game, q, r) {
  if (!isNum(q) || !isNum(r)) return null;
  return tileIndex(game)[q + ',' + r] || null;
}
function neighbors(game, q, r) {
  var out = [];
  for (var i = 0; i < HEX_DIRS.length; i++) {
    var t = tileAt(game, q + HEX_DIRS[i][0], r + HEX_DIRS[i][1]);
    if (t) out.push(t);
  }
  return out;
}
function ringTiles(game, q, r, radius) {
  var out = [];
  for (var dq = -radius; dq <= radius; dq++) {
    for (var dr = Math.max(-radius, -dq - radius); dr <= Math.min(radius, -dq + radius); dr++) {
      if (dq === 0 && dr === 0) continue;
      var t = tileAt(game, q + dq, r + dr);
      if (t) out.push(t);
    }
  }
  return out;
}
function tilesWithin(game, q, r, radius, includeCenter) {
  var out = ringTiles(game, q, r, radius);
  if (includeCenter) {
    var c = tileAt(game, q, r);
    if (c) out.unshift(c);
  }
  return out;
}
// 六角距離：優先用核心模組，否則 axial 公式。
function hexDist(game, q1, r1, q2, r2) {
  if (hasApi('hexDistance')) {
    var d = callApi('hexDistance', [q1, r1, q2, r2], null);
    if (isNum(d)) return d;
    d = callApi('hexDistance', [{ q: q1, r: r1 }, { q: q2, r: r2 }], null);
    if (isNum(d)) return d;
  }
  var dq = q1 - q2, dr = r1 - r2;
  return (Math.abs(dq) + Math.abs(dr) + Math.abs(dq + dr)) / 2;
}
function distTo(game, a, b) {
  if (!a || !b) return Infinity;
  return hexDist(game, num(a.q), num(a.r), num(b.q), num(b.r));
}
function isWater(tile) {
  if (!tile) return false;
  var t = str(tile.terrain).toLowerCase();
  return t === 'ocean' || t === 'coast' || t === 'lake' || t === 'sea' ||
    tile.water === true || tile.isWater === true;
}
function isLand(tile) { return !!tile && !isWater(tile); }
function isMountain(tile) {
  if (!tile) return false;
  var t = str(tile.terrain).toLowerCase();
  return t === 'mountain' || t === 'peak' || tile.feature === 'mountain';
}
function isPassable(tile) { return !!tile && !isMountain(tile); }
function hasFeature(tile, names) {
  if (!tile) return false;
  var f = str(tile.feature).toLowerCase();
  for (var i = 0; i < names.length; i++) if (f === names[i]) return true;
  return false;
}
function tileOwner(tile) {
  if (!tile) return null;
  if (tile.owner !== undefined && tile.owner !== null) return tile.owner;
  return null;
}
function isOwnedBy(tile, pid) { return tileOwner(tile) === pid; }
function isUnowned(tile) { var o = tileOwner(tile); return o === null || o === -1; }

// 地塊產出：優先核心 tileYields，否則依地形/特徵/資源估算。
var TERRAIN_YIELDS = {
  grassland: { food: 2, production: 0 }, plains: { food: 1, production: 1 },
  desert: { food: 0, production: 0 }, tundra: { food: 1, production: 0 },
  snow: { food: 0, production: 0 }, hill: { food: 0, production: 1 },
  grassland_hill: { food: 1, production: 1 }, plains_hill: { food: 0, production: 2 },
  desert_hill: { food: 0, production: 1 }, tundra_hill: { food: 0, production: 1 },
  snow_hill: { food: 0, production: 1 }, coast: { food: 1, production: 0, gold: 1 },
  ocean: { food: 1, production: 0 }, lake: { food: 2, production: 0, gold: 1 },
  mountain: { food: 0, production: 0 }
};
var FEATURE_YIELDS = {
  forest: { production: 1 }, jungle: { food: 1 }, rainforest: { food: 1 },
  marsh: { food: 1 }, floodplains: { food: 2 }, oasis: { food: 1, gold: 1 },
  reef: { food: 1, production: 1 }, woods: { production: 1 },
  geothermal: { science: 1 }, volcanic_soil: { food: 1, production: 1 }
};
function estimateTileYields(tile) {
  var y = { food: 0, production: 0, gold: 0, science: 0, culture: 0, faith: 0 };
  if (!tile) return y;
  var base = TERRAIN_YIELDS[str(tile.terrain).toLowerCase()] || { food: 1, production: 1 };
  keysOf(base).forEach(function (k) { y[k] += base[k]; });
  var feat = FEATURE_YIELDS[str(tile.feature).toLowerCase()];
  if (feat) keysOf(feat).forEach(function (k) { y[k] += feat[k]; });
  if (tile.resource) { y.food += 0.5; y.production += 0.5; y.gold += 0.5; }
  if (tile.improvement) { y.food += 0.5; y.production += 0.5; }
  if (tile.river || tile.freshWater) y.gold += 0.5;
  return y;
}
function tileYieldsOf(game, tile) {
  if (hasApi('tileYields')) {
    var y = callApi('tileYields', [game, tile], null);
    if (!y) y = callApi('tileYields', [tile], null);
    if (y && typeof y === 'object') {
      return {
        food: num(y.food), production: num(y.production), gold: num(y.gold),
        science: num(y.science), culture: num(y.culture), faith: num(y.faith)
      };
    }
  }
  return estimateTileYields(tile);
}
function yieldTotal(y) {
  return num(y.food) + num(y.production) + num(y.gold) * 0.6 +
    num(y.science) + num(y.culture) + num(y.faith) * 0.7;
}
function hasFreshWater(game, q, r) {
  var t = tileAt(game, q, r);
  if (t && (t.river || t.freshWater || t.hasRiver)) return true;
  var ns = neighbors(game, q, r);
  for (var i = 0; i < ns.length; i++) {
    var n = ns[i];
    if (str(n.terrain).toLowerCase() === 'lake') return true;
    if (hasFeature(n, ['oasis'])) return true;
    if (n.river) return true;
  }
  return false;
}
function isCoastal(game, q, r) {
  var ns = neighbors(game, q, r);
  for (var i = 0; i < ns.length; i++) if (isWater(ns[i])) return true;
  return false;
}
function adjacentMountains(game, q, r) {
  return neighbors(game, q, r).filter(isMountain).length;
}
function defensibility(game, q, r) {
  var t = tileAt(game, q, r);
  var score = 0;
  if (t && /hill/.test(str(t.terrain).toLowerCase())) score += 3;
  if (hasFeature(t, ['forest', 'woods', 'jungle', 'rainforest'])) score += 2;
  score += adjacentMountains(game, q, r) * 1.5;
  var ns = neighbors(game, q, r);
  var water = ns.filter(isWater).length;
  score += water * 0.6;               // 水域減少受攻擊方向
  if (t && (t.river || t.freshWater)) score += 1; // 渡河懲罰
  return score;
}

/* ============================================================
 * 玩家 / 城市 / 單位存取
 * ============================================================ */

function allPlayers(game) {
  var p = game && game.players;
  if (Array.isArray(p)) return p.filter(Boolean);
  if (p && typeof p === 'object') return keysOf(p).map(function (k) { return p[k]; }).filter(Boolean);
  return [];
}
function getPlayer(game, pid) {
  var ps = allPlayers(game);
  for (var i = 0; i < ps.length; i++) if (ps[i].id === pid) return ps[i];
  return ps[pid] || null;
}
function allCities(game) { return arr(game && game.cities).filter(Boolean); }
function allUnits(game) { return arr(game && game.units).filter(Boolean); }
function myCities(game, pid) {
  return allCities(game).filter(function (c) { return c.owner === pid; });
}
function myUnits(game, pid) {
  return allUnits(game).filter(function (u) { return u.owner === pid && num(u.hp, 100) > 0; });
}
function enemyCities(game, pid) {
  return allCities(game).filter(function (c) { return c.owner !== pid; });
}
function unitsAt(game, q, r) {
  return allUnits(game).filter(function (u) { return u.q === q && u.r === r; });
}
function cityAt(game, q, r) {
  var cs = allCities(game);
  for (var i = 0; i < cs.length; i++) if (cs[i].q === q && cs[i].r === r) return cs[i];
  return null;
}
function capitalOf(game, pid) {
  var cs = myCities(game, pid);
  for (var i = 0; i < cs.length; i++) if (cs[i].isCapital || cs[i].capital) return cs[i];
  return cs[0] || null;
}
function isAlivePlayer(p) { return !!p && p.alive !== false; }
function majorPlayers(game) {
  return allPlayers(game).filter(function (p) {
    return isAlivePlayer(p) && !p.isCityState && !p.isBarbarian;
  });
}
function cityStates(game) {
  return allPlayers(game).filter(function (p) { return isAlivePlayer(p) && p.isCityState; });
}
function barbarianPlayer(game) {
  var ps = allPlayers(game);
  for (var i = 0; i < ps.length; i++) if (ps[i].isBarbarian) return ps[i];
  return null;
}
function relationOf(player, otherId) {
  var rel = obj(player && player.relations);
  var r = rel[otherId] || rel[String(otherId)];
  return r && typeof r === 'object' ? r : {};
}
function attitudeOf(game, pid, otherId) {
  var p = getPlayer(game, pid);
  var rel = relationOf(p, otherId);
  if (isNum(rel.attitude)) return rel.attitude;
  if (isNum(rel.opinion)) return rel.opinion;
  if (isNum(rel.score)) return rel.score;
  return 0;
}
function atWar(game, pid, otherId) {
  var p = getPlayer(game, pid);
  var rel = relationOf(p, otherId);
  if (rel.atWar || rel.war || rel.state === 'war') return true;
  var o = getPlayer(game, otherId);
  var rel2 = relationOf(o, pid);
  return !!(rel2.atWar || rel2.war || rel2.state === 'war');
}
function warEnemies(game, pid) {
  return allPlayers(game).filter(function (p) {
    return p.id !== pid && isAlivePlayer(p) && atWar(game, pid, p.id);
  });
}
function grievancesOf(game, pid, otherId) {
  var rel = relationOf(getPlayer(game, pid), otherId);
  return num(rel.grievances) + num(rel.grudge);
}
function warScoreOf(game, pid, otherId) {
  var rel = relationOf(getPlayer(game, pid), otherId);
  if (isNum(rel.warScore)) return rel.warScore;
  if (isNum(rel.war_score)) return rel.war_score;
  return 0;
}
function turnsAtWar(game, pid, otherId) {
  var rel = relationOf(getPlayer(game, pid), otherId);
  if (isNum(rel.warTurns)) return rel.warTurns;
  if (isNum(rel.warSince)) return Math.max(0, num(game.turn) - rel.warSince);
  return 0;
}
function isVisible(game, pid, q, r) {
  var vis = game && game.visibility;
  if (!vis) return true; // 無視野資料時視為全可見（測試/觀察模式）
  var mine = vis[pid] || vis[String(pid)];
  if (!mine) return true;
  if (Array.isArray(mine)) {
    for (var i = 0; i < mine.length; i++) {
      var v = mine[i];
      if (typeof v === 'string' && v === q + ',' + r) return true;
      if (v && v.q === q && v.r === r) return true;
    }
    return false;
  }
  if (typeof mine === 'object') {
    return !!(mine[q + ',' + r] || (mine[q] && mine[q][r]));
  }
  return true;
}
function isExplored(game, pid, q, r) {
  var p = getPlayer(game, pid);
  var ex = p && (p.explored || p.discovered);
  if (!ex) return isVisible(game, pid, q, r);
  if (Array.isArray(ex)) return includes(ex, q + ',' + r);
  if (typeof ex === 'object') return !!ex[q + ',' + r];
  return true;
}
function playerEra(game, player) {
  if (player && isNum(player.era)) return clamp(player.era, 0, 8);
  var techs = player ? countKnown(player.techs) : 0;
  var byTech = Math.floor(techs / 8);
  var byTurn = Math.floor(num(game && game.turn) / 60);
  return clamp(Math.max(byTech, Math.min(byTurn, byTech + 1)), 0, 8);
}
function countKnown(setLike) {
  if (!setLike) return 0;
  if (Array.isArray(setLike)) return setLike.length;
  if (typeof setLike === 'object') {
    return keysOf(setLike).filter(function (k) { return setLike[k]; }).length;
  }
  return 0;
}
function knows(setLike, id) {
  if (!setLike || !id) return false;
  if (Array.isArray(setLike)) return includes(setLike, id);
  if (typeof setLike === 'object') return !!setLike[id];
  return false;
}
var ERA_NAMES = ['遠古', '古典', '中古', '文藝復興', '工業', '現代', '原子', '資訊', '未來'];
function eraName(era) { return ERA_NAMES[clamp(Math.floor(num(era)), 0, 8)] + '時代'; }
function difficultyOf(game) {
  var d = game && game.settings && game.settings.difficulty;
  if (isNum(d)) return clamp(Math.floor(d), 0, 7);
  var table = {
    settler: 0, chieftain: 1, warlord: 2, prince: 3,
    king: 4, emperor: 5, immortal: 6, deity: 7,
    '開拓者': 0, '酋長': 1, '軍閥': 2, '王子': 3, '國王': 4, '皇帝': 5, '不朽': 6, '神級': 7
  };
  var v = table[str(d).toLowerCase()];
  return isNum(v) ? v : 3;
}

/* ============================================================
 * 性格 / 議程 / 難度資料表（皆實際參與權重計算）
 * 權重鍵：expansion 擴張、military 軍事、science 科技、culture 文化、
 * faith 信仰、gold 經濟、diplomacy 外交、wonder 奇觀、naval 海軍、
 * aggression 侵略性、loyalty 守信、trade 貿易、cityState 城邦經營
 * ============================================================ */

var BASE_WEIGHTS = {
  expansion: 1, military: 1, science: 1, culture: 1, faith: 0.7,
  gold: 1, diplomacy: 1, wonder: 0.6, naval: 0.6, aggression: 0.5,
  loyalty: 0.6, trade: 0.8, cityState: 0.7, defense: 1, exploration: 0.8
};

var PERSONALITIES = {
  conqueror: { name: '征服者', weights: { military: 1.8, aggression: 1.6, expansion: 1.3, defense: 0.8, diplomacy: 0.5, loyalty: 0.3, wonder: 0.3, culture: 0.6 } },
  scientist: { name: '科學家', weights: { science: 2.0, culture: 0.8, military: 0.7, aggression: 0.25, wonder: 0.9, diplomacy: 1.1, expansion: 0.8 } },
  culturist: { name: '文化人', weights: { culture: 2.0, wonder: 1.6, diplomacy: 1.3, military: 0.6, aggression: 0.2, faith: 1.0, gold: 0.9 } },
  merchant: { name: '商人', weights: { gold: 2.0, trade: 1.9, diplomacy: 1.4, naval: 1.2, military: 0.7, aggression: 0.3, cityState: 1.2 } },
  zealot: { name: '狂熱者', weights: { faith: 2.1, culture: 1.1, aggression: 0.9, military: 1.1, diplomacy: 0.6, wonder: 1.0 } },
  expansionist: { name: '擴張主義者', weights: { expansion: 2.1, exploration: 1.5, military: 1.1, aggression: 0.8, gold: 1.1, defense: 0.8 } },
  diplomat: { name: '外交家', weights: { diplomacy: 2.0, cityState: 1.8, loyalty: 1.4, aggression: 0.15, trade: 1.3, military: 0.6, culture: 1.1 } },
  isolationist: { name: '孤立主義者', weights: { defense: 1.9, diplomacy: 0.3, trade: 0.4, expansion: 0.6, military: 1.2, aggression: 0.2, science: 1.2 } },
  industrialist: { name: '工業家', weights: { gold: 1.4, science: 1.4, military: 1.2, expansion: 1.1, wonder: 0.8, culture: 0.7 } },
  seafarer: { name: '航海家', weights: { naval: 2.1, trade: 1.5, exploration: 1.7, expansion: 1.3, gold: 1.2, aggression: 0.6 } },
  builder: { name: '建設者', weights: { wonder: 1.5, culture: 1.2, science: 1.1, gold: 1.1, military: 0.6, aggression: 0.2, defense: 1.2 } },
  opportunist: { name: '機會主義者', weights: { aggression: 1.1, gold: 1.3, military: 1.3, loyalty: 0.15, diplomacy: 0.9, expansion: 1.2 } },
  balanced: { name: '均衡型', weights: {} }
};

var AGENDAS = {
  world_conquest: { name: '世界征服', weights: { military: 0.7, aggression: 0.7 }, likes: 'militaryStrength', hates: 'weakArmy' },
  scientific_lead: { name: '科技領先', weights: { science: 0.8 }, likes: 'scienceLead', hates: 'scienceLeadOther' },
  cultural_heritage: { name: '文化傳承', weights: { culture: 0.8, wonder: 0.5 }, likes: 'cultureLead', hates: 'cultureLeadOther' },
  religious_unity: { name: '宗教統一', weights: { faith: 0.8, aggression: 0.3 }, likes: 'sameReligion', hates: 'otherReligion' },
  trade_empire: { name: '貿易帝國', weights: { gold: 0.6, trade: 0.8 }, likes: 'tradePartner', hates: 'tradeRefusal' },
  city_state_patron: { name: '城邦庇護者', weights: { cityState: 0.9, diplomacy: 0.5 }, likes: 'cityStateAlly', hates: 'cityStateAttacker' },
  naval_dominance: { name: '制海權', weights: { naval: 0.9, exploration: 0.4 }, likes: 'navalStrength', hates: 'navalWeakness' },
  wonder_builder: { name: '奇觀建造者', weights: { wonder: 0.9 }, likes: 'fewWonders', hates: 'wonderStealer' },
  land_grab: { name: '領土擴張', weights: { expansion: 0.8 }, likes: 'smallEmpire', hates: 'nearbySettling' },
  isolation: { name: '閉關自守', weights: { defense: 0.7, diplomacy: -0.4 }, likes: 'distance', hates: 'nearbySettling' },
  liberation: { name: '解放者', weights: { diplomacy: 0.6, military: 0.4 }, likes: 'peaceful', hates: 'warmonger' },
  backstabber: { name: '背刺者', weights: { aggression: 0.6, loyalty: -0.5 }, likes: 'weakNeighbor', hates: 'strongNeighbor' },
  environmentalist: { name: '環保主義', weights: { culture: 0.4, science: 0.3 }, likes: 'fewImprovements', hates: 'deforestation' },
  industrial_power: { name: '工業強權', weights: { gold: 0.4, science: 0.4, military: 0.3 }, likes: 'productionLead', hates: 'productionLeadOther' },
  spy_master: { name: '諜報大師', weights: { diplomacy: 0.3, science: 0.3 }, likes: 'openBorders', hates: 'closedBorders' },
  great_people: { name: '偉人收藏家', weights: { culture: 0.5, science: 0.4 }, likes: 'fewGreatPeople', hates: 'greatPeopleHoarder' },
  luxury_collector: { name: '奢侈品收藏家', weights: { gold: 0.5, trade: 0.5 }, likes: 'luxuryTrade', hates: 'luxuryHoarder' },
  mountain_dweller: { name: '山岳子民', weights: { defense: 0.5, science: 0.3 }, likes: 'mountainCities', hates: 'plainsCities' },
  desert_nomad: { name: '沙漠遊牧', weights: { faith: 0.4, trade: 0.4, expansion: 0.3 }, likes: 'desertCities', hates: 'tundraCities' },
  tundra_survivor: { name: '凍原倖存者', weights: { defense: 0.4, faith: 0.3 }, likes: 'tundraCities', hates: 'desertCities' }
};

var DIFFICULTY_TABLE = [
  { name: '開拓者', yieldMul: 0.7, combatBonus: -4, extraSettlers: 0, extraWarriors: 0, extraBuilder: 0, goldBonus: 0, aggressionMul: 0.5, mistakeRate: 0.35 },
  { name: '酋長', yieldMul: 0.85, combatBonus: -2, extraSettlers: 0, extraWarriors: 0, extraBuilder: 0, goldBonus: 0, aggressionMul: 0.7, mistakeRate: 0.28 },
  { name: '軍閥', yieldMul: 0.95, combatBonus: -1, extraSettlers: 0, extraWarriors: 0, extraBuilder: 0, goldBonus: 0, aggressionMul: 0.85, mistakeRate: 0.2 },
  { name: '王子', yieldMul: 1.0, combatBonus: 0, extraSettlers: 0, extraWarriors: 0, extraBuilder: 0, goldBonus: 0, aggressionMul: 1.0, mistakeRate: 0.12 },
  { name: '國王', yieldMul: 1.12, combatBonus: 1, extraSettlers: 0, extraWarriors: 1, extraBuilder: 0, goldBonus: 50, aggressionMul: 1.1, mistakeRate: 0.08 },
  { name: '皇帝', yieldMul: 1.28, combatBonus: 2, extraSettlers: 1, extraWarriors: 2, extraBuilder: 1, goldBonus: 100, aggressionMul: 1.2, mistakeRate: 0.05 },
  { name: '不朽', yieldMul: 1.48, combatBonus: 3, extraSettlers: 1, extraWarriors: 3, extraBuilder: 1, goldBonus: 200, aggressionMul: 1.3, mistakeRate: 0.03 },
  { name: '神級', yieldMul: 1.8, combatBonus: 4, extraSettlers: 2, extraWarriors: 4, extraBuilder: 2, goldBonus: 300, aggressionMul: 1.45, mistakeRate: 0.01 }
];

civ.aiBonuses = function (difficulty) {
  var idx = isNum(difficulty) ? clamp(Math.floor(difficulty), 0, 7)
    : difficultyOf({ settings: { difficulty: difficulty } });
  var row = DIFFICULTY_TABLE[idx];
  return {
    difficulty: idx, name: row.name,
    yieldMul: row.yieldMul,
    scienceMul: row.yieldMul, cultureMul: row.yieldMul,
    productionMul: 1 + (row.yieldMul - 1) * 0.8,
    goldMul: 1 + (row.yieldMul - 1) * 0.6,
    faithMul: row.yieldMul,
    combatBonus: row.combatBonus,
    extraSettlers: row.extraSettlers,
    extraWarriors: row.extraWarriors,
    extraBuilder: row.extraBuilder,
    goldBonus: row.goldBonus,
    aggressionMul: row.aggressionMul,
    mistakeRate: row.mistakeRate
  };
};

// createGame 後呼叫：依難度給 AI 起始單位與金幣（人類不受影響）。
civ.aiDifficultyAdjust = function (game) {
  if (!game) return { applied: false };
  var bonuses = civ.aiBonuses(difficultyOf(game));
  var applied = [];
  allPlayers(game).forEach(function (p) {
    if (p.isHuman || p.isCityState || p.isBarbarian || !isAlivePlayer(p)) return;
    p.aiYieldMul = bonuses.yieldMul;
    p.aiCombatBonus = bonuses.combatBonus;
    if (bonuses.goldBonus) p.gold = num(p.gold) + bonuses.goldBonus;
    var cap = capitalOf(game, p.id);
    var anchor = cap || myUnits(game, p.id)[0];
    if (!anchor) return;
    var spots = tilesWithin(game, anchor.q, anchor.r, 2, true)
      .filter(function (t) { return isLand(t) && isPassable(t); });
    var si = 0;
    function place(type) {
      var spot = spots[si++ % Math.max(1, spots.length)] || anchor;
      callApi('spawnUnit', [game, p.id, type, spot.q, spot.r], null);
    }
    for (var i = 0; i < bonuses.extraWarriors; i++) place('warrior');
    for (var j = 0; j < bonuses.extraSettlers; j++) place('settler');
    for (var k = 0; k < bonuses.extraBuilder; k++) place('builder');
    applied.push(p.id);
  });
  if (applied.length) {
    log(game, null, '難度調整（' + bonuses.name + '）：AI 獲得產出 ×' +
      bonuses.yieldMul.toFixed(2) + '、戰鬥 +' + bonuses.combatBonus + '。');
  }
  return { applied: true, bonuses: bonuses, players: applied };
};

/* ============================================================
 * 單位目錄：分類 / 時代 / 戰力估計（供編成、升級、撤退判斷）
 * cls: melee ranged cavalry siege naval air religious scout civilian support
 * ============================================================ */

var UNIT_CATALOG = {
  settler: { cls: 'civilian', era: 0, strength: 0, name: '開拓者' },
  builder: { cls: 'civilian', era: 0, strength: 0, name: '建造者' },
  worker: { cls: 'civilian', era: 0, strength: 0, name: '工人' },
  trader: { cls: 'civilian', era: 0, strength: 0, name: '商人' },
  scout: { cls: 'scout', era: 0, strength: 10, name: '斥候' },
  warrior: { cls: 'melee', era: 0, strength: 20, name: '勇士' },
  slinger: { cls: 'ranged', era: 0, strength: 5, ranged: 15, range: 1, name: '投石兵' },
  archer: { cls: 'ranged', era: 0, strength: 15, ranged: 25, range: 2, name: '弓箭手' },
  spearman: { cls: 'melee', era: 0, strength: 25, antiCav: true, name: '槍兵' },
  heavy_chariot: { cls: 'cavalry', era: 0, strength: 28, name: '重型戰車' },
  galley: { cls: 'naval', era: 0, strength: 30, name: '槳帆船' },
  quadrireme: { cls: 'naval', era: 1, strength: 20, ranged: 25, range: 1, name: '四列槳船' },
  swordsman: { cls: 'melee', era: 1, strength: 35, name: '劍士' },
  horseman: { cls: 'cavalry', era: 1, strength: 36, name: '騎手' },
  catapult: { cls: 'siege', era: 1, strength: 23, ranged: 35, range: 2, name: '投石機' },
  battering_ram: { cls: 'support', era: 1, strength: 0, name: '衝車' },
  siege_tower: { cls: 'support', era: 1, strength: 0, name: '攻城塔' },
  missionary: { cls: 'religious', era: 1, strength: 0, name: '傳教士' },
  apostle: { cls: 'religious', era: 1, strength: 0, name: '使徒' },
  guru: { cls: 'religious', era: 1, strength: 0, name: '古魯' },
  inquisitor: { cls: 'religious', era: 2, strength: 0, name: '宗教裁判官' },
  pikeman: { cls: 'melee', era: 2, strength: 41, antiCav: true, name: '長槍兵' },
  man_at_arms: { cls: 'melee', era: 2, strength: 45, name: '武裝士兵' },
  knight: { cls: 'cavalry', era: 2, strength: 48, name: '騎士' },
  crossbowman: { cls: 'ranged', era: 2, strength: 30, ranged: 40, range: 2, name: '弩手' },
  trebuchet: { cls: 'siege', era: 2, strength: 35, ranged: 45, range: 2, name: '投石炮' },
  caravel: { cls: 'naval', era: 2, strength: 50, name: '卡拉維爾帆船' },
  musketman: { cls: 'melee', era: 3, strength: 55, name: '火槍手' },
  cuirassier: { cls: 'cavalry', era: 3, strength: 62, name: '胸甲騎兵' },
  bombard: { cls: 'siege', era: 3, strength: 43, ranged: 55, range: 2, name: '臼炮' },
  frigate: { cls: 'naval', era: 3, strength: 45, ranged: 55, range: 2, name: '巡防艦' },
  privateer: { cls: 'naval', era: 3, strength: 40, name: '私掠船' },
  field_cannon: { cls: 'ranged', era: 4, strength: 50, ranged: 60, range: 2, name: '野戰炮' },
  cavalry: { cls: 'cavalry', era: 4, strength: 62, name: '騎兵' },
  rifleman: { cls: 'melee', era: 4, strength: 65, name: '步槍手' },
  ironclad: { cls: 'naval', era: 4, strength: 70, name: '鐵甲艦' },
  infantry: { cls: 'melee', era: 5, strength: 70, name: '步兵' },
  tank: { cls: 'cavalry', era: 5, strength: 80, name: '坦克' },
  artillery: { cls: 'siege', era: 5, strength: 57, ranged: 70, range: 2, name: '火炮' },
  machine_gun: { cls: 'ranged', era: 5, strength: 65, ranged: 75, range: 1, name: '機槍手' },
  battleship: { cls: 'naval', era: 5, strength: 60, ranged: 70, range: 3, name: '戰艦' },
  submarine: { cls: 'naval', era: 5, strength: 65, name: '潛艇' },
  destroyer: { cls: 'naval', era: 5, strength: 80, name: '驅逐艦' },
  biplane: { cls: 'air', era: 5, strength: 0, ranged: 65, range: 4, name: '雙翼機' },
  fighter: { cls: 'air', era: 6, strength: 0, ranged: 80, range: 5, name: '戰鬥機' },
  bomber: { cls: 'air', era: 6, strength: 0, ranged: 85, range: 10, name: '轟炸機' },
  mechanized_infantry: { cls: 'melee', era: 6, strength: 85, name: '機械化步兵' },
  modern_armor: { cls: 'cavalry', era: 6, strength: 90, name: '現代裝甲' },
  rocket_artillery: { cls: 'siege', era: 6, strength: 70, ranged: 90, range: 3, name: '火箭炮' },
  missile_cruiser: { cls: 'naval', era: 6, strength: 70, ranged: 85, range: 3, name: '飛彈巡洋艦' },
  aircraft_carrier: { cls: 'naval', era: 6, strength: 65, name: '航空母艦' },
  jet_fighter: { cls: 'air', era: 7, strength: 0, ranged: 95, range: 6, name: '噴射戰鬥機' },
  jet_bomber: { cls: 'air', era: 7, strength: 0, ranged: 100, range: 15, name: '噴射轟炸機' },
  giant_death_robot: { cls: 'melee', era: 8, strength: 130, name: '巨型死亡機器人' }
};

var CLASS_KEYWORDS = [
  ['religious', ['missionary', 'apostle', 'inquisitor', 'guru', 'prophet', 'priest']],
  ['civilian', ['settler', 'builder', 'worker', 'trader', 'engineer', 'merchant', 'spy']],
  ['scout', ['scout', 'ranger', 'explorer', 'skirmisher']],
  ['siege', ['catapult', 'trebuchet', 'bombard', 'artillery', 'cannon_siege', 'mortar']],
  ['air', ['fighter', 'bomber', 'biplane', 'jet', 'helicopter', 'drone']],
  ['naval', ['galley', 'ship', 'frigate', 'caravel', 'destroyer', 'submarine',
    'battleship', 'carrier', 'cruiser', 'ironclad', 'privateer', 'quadrireme', 'dreadnought']],
  ['ranged', ['archer', 'slinger', 'crossbow', 'machine_gun', 'field_cannon', 'bowman']],
  ['cavalry', ['horseman', 'knight', 'cavalry', 'tank', 'armor', 'chariot', 'cuirassier', 'lancer']],
  ['support', ['ram', 'tower', 'medic', 'supply', 'observation']],
  ['melee', ['warrior', 'swordsman', 'spearman', 'pikeman', 'musket', 'rifle',
    'infantry', 'legion', 'hoplite', 'berserker', 'samurai']]
];

function unitTypeId(unit) {
  if (!unit) return '';
  return str(unit.type || unit.typeId || unit.kind).toLowerCase();
}
function unitClass(unit) {
  if (!unit) return 'melee';
  if (unit.cls) return unit.cls;
  if (unit.class) return unit.class;
  var t = unitTypeId(unit);
  if (UNIT_CATALOG[t]) return UNIT_CATALOG[t].cls;
  for (var i = 0; i < CLASS_KEYWORDS.length; i++) {
    var words = CLASS_KEYWORDS[i][1];
    for (var j = 0; j < words.length; j++) {
      if (t.indexOf(words[j]) >= 0) return CLASS_KEYWORDS[i][0];
    }
  }
  return 'melee';
}
function unitStrength(unit) {
  if (!unit) return 0;
  if (isNum(unit.strength)) return unit.strength;
  if (isNum(unit.combatStrength)) return unit.combatStrength;
  var cat = UNIT_CATALOG[unitTypeId(unit)];
  var base = cat ? Math.max(num(cat.strength), num(cat.ranged)) : 20;
  var hpMul = clamp01(num(unit.hp, 100) / 100);
  return base * (0.5 + 0.5 * hpMul) + num(unit.promotionLevel) * 2;
}
function unitRange(unit) {
  if (!unit) return 1;
  if (isNum(unit.range)) return unit.range;
  var cat = UNIT_CATALOG[unitTypeId(unit)];
  return cat && cat.range ? cat.range : 1;
}
function unitMoves(unit) {
  if (!unit) return 0;
  if (isNum(unit.moves)) return unit.moves;
  if (isNum(unit.movesLeft)) return unit.movesLeft;
  if (isNum(unit.movement)) return unit.movement;
  return 2;
}
function isMilitary(unit) {
  var cls = unitClass(unit);
  return cls === 'melee' || cls === 'ranged' || cls === 'cavalry' ||
    cls === 'siege' || cls === 'naval' || cls === 'air';
}
function isCivilian(unit) { return unitClass(unit) === 'civilian'; }
function unitName(unit) {
  var cat = UNIT_CATALOG[unitTypeId(unit)];
  return (unit && unit.name) || (cat && cat.name) || unitTypeId(unit) || '單位';
}
function armyStrengthOf(game, pid) {
  if (hasApi('armyStrength')) {
    var v = callApi('armyStrength', [game, pid], null);
    if (isNum(v)) return v;
  }
  return sum(myUnits(game, pid).filter(isMilitary), unitStrength);
}
function playerYieldsOf(game, pid) {
  var y = { food: 0, production: 0, gold: 0, science: 0, culture: 0, faith: 0 };
  if (hasApi('playerYields')) {
    var r = callApi('playerYields', [game, pid], null);
    if (r && typeof r === 'object') {
      keysOf(y).forEach(function (k) { y[k] = num(r[k]); });
      if (isNum(r.goldPerTurn)) y.gold = r.goldPerTurn;
      return y;
    }
  }
  myCities(game, pid).forEach(function (c) {
    var cy = cityYieldsOf(game, c);
    keysOf(y).forEach(function (k) { y[k] += num(cy[k]); });
  });
  return y;
}
function cityYieldsOf(game, city) {
  var y = { food: 0, production: 0, gold: 0, science: 0, culture: 0, faith: 0 };
  if (!city) return y;
  if (hasApi('cityYields')) {
    var r = callApi('cityYields', [game, city.id], null);
    if (!r) r = callApi('cityYields', [game, city], null);
    if (r && typeof r === 'object') {
      keysOf(y).forEach(function (k) { y[k] = num(r[k]); });
      return y;
    }
  }
  var pop = Math.max(1, num(city.pop, 1));
  y.food = pop * 2 + 2;
  y.production = 3 + pop * 0.8 + arr(city.buildings).length * 0.5;
  y.gold = 2 + pop * 0.4;
  y.science = 1 + pop * 0.5;
  y.culture = 1 + pop * 0.3;
  y.faith = arr(city.districts).length * 0.5;
  return y;
}
function cityStrength(city) {
  if (!city) return 0;
  if (isNum(city.strength)) return city.strength;
  if (isNum(city.defenseStrength)) return city.defenseStrength;
  var s = 15 + num(city.pop, 1) * 2;
  if (city.walls || includes(arr(city.buildings), 'walls')) s += 10;
  if (city.castle || includes(arr(city.buildings), 'castle')) s += 10;
  return s;
}
function cityHp(city) { return isNum(city && city.hp) ? city.hp : 200; }
function cityMaxHp(city) { return isNum(city && city.maxHp) ? city.maxHp : 200; }

/* ============================================================
 * 性格權重與勝利路線
 * ============================================================ */

civ.aiPersonalityWeights = function (player, game) {
  // 同回合快取：評分函數會大量呼叫，避免重複計算。
  if (player && game && player._aiWeightsCache &&
      player._aiWeightsCache.turn === num(game.turn) &&
      player._aiWeightsCache.war === warEnemies(game, player.id).length) {
    return player._aiWeightsCache.weights;
  }
  var w = {};
  keysOf(BASE_WEIGHTS).forEach(function (k) { w[k] = BASE_WEIGHTS[k]; });
  if (!player) return w;
  var persId = str(player.personality || player.personalityId, 'balanced').toLowerCase();
  var pers = PERSONALITIES[persId];
  if (pers) {
    keysOf(pers.weights).forEach(function (k) { w[k] = num(w[k], 1) * pers.weights[k]; });
  }
  // 玩家物件上若有自訂權重覆寫，直接乘上。
  if (player.weights && typeof player.weights === 'object') {
    keysOf(player.weights).forEach(function (k) {
      if (isNum(player.weights[k])) w[k] = num(w[k], 1) * player.weights[k];
    });
  }
  var agenda = AGENDAS[str(player.agendaId || player.agenda).toLowerCase()];
  if (agenda) {
    keysOf(agenda.weights).forEach(function (k) {
      w[k] = Math.max(0.05, num(w[k], 1) + agenda.weights[k]);
    });
  }
  // 難度修正侵略與擴張傾向。
  var bonuses = civ.aiBonuses(game ? difficultyOf(game) : 3);
  w.aggression *= bonuses.aggressionMul;
  if (bonuses.difficulty >= 5) w.expansion *= 1.15;
  if (bonuses.difficulty <= 1) { w.aggression *= 0.7; w.expansion *= 0.85; }
  // 城邦/蠻族使用保守權重。
  if (player.isCityState) {
    w.expansion = 0.05; w.aggression = 0.25; w.defense = 1.8;
    w.diplomacy = 1.2; w.wonder = 0.2;
  }
  if (player.isBarbarian) {
    w.aggression = 2.0; w.military = 1.6; w.expansion = 0;
    w.diplomacy = 0; w.science = 0.2; w.culture = 0.1;
  }
  // 戰爭中提高軍事與防禦、降低奇觀。
  if (game && warEnemies(game, player.id).length) {
    w.military *= 1.5; w.defense *= 1.4; w.wonder *= 0.4; w.expansion *= 0.7;
  }
  keysOf(w).forEach(function (k) { w[k] = round2(clamp(w[k], 0.02, 4)); });
  if (player && game) {
    player._aiWeightsCache = {
      turn: num(game.turn),
      war: warEnemies(game, player.id).length,
      weights: w
    };
  }
  return w;
};

function personalityName(player) {
  var p = PERSONALITIES[str(player && player.personality, 'balanced').toLowerCase()];
  return p ? p.name : '均衡型';
}
function agendaName(player) {
  var a = AGENDAS[str(player && (player.agendaId || player.agenda)).toLowerCase()];
  return a ? a.name : '無特定議程';
}

var VICTORY_PATHS = {
  domination: { name: '征服勝利', weightKey: 'military' },
  science: { name: '科技勝利', weightKey: 'science' },
  culture: { name: '文化勝利', weightKey: 'culture' },
  religion: { name: '宗教勝利', weightKey: 'faith' },
  diplomacy: { name: '外交勝利', weightKey: 'diplomacy' },
  score: { name: '分數勝利', weightKey: 'expansion' }
};

function empireStats(game, pid) {
  var player = getPlayer(game, pid);
  var cities = myCities(game, pid);
  var units = myUnits(game, pid);
  var yields = playerYieldsOf(game, pid);
  var districts = [];
  cities.forEach(function (c) {
    arr(c.districts).forEach(function (d) {
      districts.push(typeof d === 'string' ? d : str(d && (d.type || d.id)));
    });
  });
  function countDistrict(names) {
    return districts.filter(function (d) {
      return names.some(function (n) { return d.toLowerCase().indexOf(n) >= 0; });
    }).length;
  }
  var capitalsHeld = cities.filter(function (c) {
    return c.isCapital || c.originalOwner !== undefined && c.originalOwner !== pid;
  }).length;
  return {
    player: player,
    cities: cities.length,
    pop: sum(cities, function (c) { return num(c.pop, 1); }),
    army: armyStrengthOf(game, pid),
    militaryUnits: units.filter(isMilitary).length,
    techs: countKnown(player && player.techs),
    civics: countKnown(player && player.civics),
    yields: yields,
    era: playerEra(game, player),
    campus: countDistrict(['campus', 'science']),
    theater: countDistrict(['theater', 'culture', 'amphitheater']),
    holy: countDistrict(['holy', 'faith', 'shrine']),
    commercial: countDistrict(['commercial', 'harbor', 'market']),
    industrial: countDistrict(['industrial', 'production']),
    encampment: countDistrict(['encampment', 'military']),
    wonders: sum(cities, function (c) { return arr(c.wonders).length; }),
    capitalsHeld: capitalsHeld,
    gold: num(player && player.gold),
    faith: num(player && player.faith),
    tourism: num(player && player.tourism),
    diplomaticPoints: num(player && player.diplomaticPoints),
    religionId: player && player.religionId,
    suzerains: cityStates(game).filter(function (cs) {
      return cs.suzerain === pid || cs.suzerainId === pid;
    }).length
  };
}

civ.aiChooseVictoryPath = function (game, pid) {
  var player = getPlayer(game, pid);
  var w = civ.aiPersonalityWeights(player, game);
  var me = empireStats(game, pid);
  var rivals = majorPlayers(game).filter(function (p) { return p.id !== pid; });
  var rivalStats = rivals.map(function (p) { return empireStats(game, p.id); });
  function leadRatio(mine, pick) {
    var best = Math.max.apply(null, [0].concat(rivalStats.map(pick)));
    if (best <= 0) return mine > 0 ? 1.5 : 1;
    return mine / best;
  }
  var turn = num(game && game.turn);
  var lateGame = clamp01(turn / 400);
  var scores = {};

  scores.domination =
    w.military * 22 + w.aggression * 14 +
    leadRatio(me.army, function (s) { return s.army; }) * 26 +
    me.capitalsHeld * 9 + me.encampment * 2.5 +
    (me.cities >= 6 ? 6 : 0) - (rivals.length > 6 ? 5 : 0);

  scores.science =
    w.science * 24 +
    leadRatio(me.techs, function (s) { return s.techs; }) * 22 +
    leadRatio(me.yields.science, function (s) { return s.yields.science; }) * 14 +
    me.campus * 3.5 + me.era * 2;

  scores.culture =
    w.culture * 24 + w.wonder * 8 +
    leadRatio(me.yields.culture, function (s) { return s.yields.culture; }) * 16 +
    leadRatio(me.tourism, function (s) { return s.tourism; }) * 14 +
    me.theater * 3.5 + me.wonders * 3;

  scores.religion = me.religionId
    ? w.faith * 24 + me.holy * 4 +
      leadRatio(me.yields.faith, function (s) { return s.yields.faith; }) * 16 + 8
    : w.faith * 6 - 12; // 尚未創教時宗教勝利不切實際

  scores.diplomacy =
    w.diplomacy * 18 + w.cityState * 10 + me.suzerains * 6 +
    me.diplomaticPoints * 1.2 + lateGame * 8;

  scores.score =
    w.expansion * 14 + me.cities * 2.2 + me.pop * 0.25 +
    lateGame * 20 + (turn > 320 ? 15 : 0);

  // 早期不鎖定路線：依回合放大領先者差距，後期專注衝刺。
  var focus = 0.6 + lateGame * 0.9;
  keysOf(scores).forEach(function (k) { scores[k] = round2(scores[k] * focus); });

  var ranked = sortDesc(keysOf(scores).map(function (k) {
    return { path: k, name: VICTORY_PATHS[k].name, score: scores[k] };
  }), function (s) { return s.score; });

  // 已有既定路線且未被大幅超越時保持，避免每回合搖擺。
  var current = player && player.aiVictoryPath;
  var chosen = ranked[0];
  if (current && scores[current] !== undefined &&
      scores[current] >= chosen.score * 0.85 && turn > 40) {
    chosen = { path: current, name: VICTORY_PATHS[current].name, score: scores[current] };
  }
  if (player) {
    if (player.aiVictoryPath !== chosen.path) {
      log(game, pid, personalityName(player) + '將勝利路線定為「' + chosen.name + '」。');
    }
    player.aiVictoryPath = chosen.path;
  }
  return { path: chosen.path, name: chosen.name, score: chosen.score, ranked: ranked, stats: me };
};

function victoryPathOf(game, pid) {
  var p = getPlayer(game, pid);
  if (p && p.aiVictoryPath && VICTORY_PATHS[p.aiVictoryPath]) return p.aiVictoryPath;
  return civ.aiChooseVictoryPath(game, pid).path;
}

/* ============================================================
 * 定居點評分
 * ============================================================ */

var RESOURCE_VALUE = {
  luxury: 14, strategic: 12, bonus: 6,
  iron: 13, horses: 12, coal: 12, oil: 14, aluminum: 12, uranium: 15, niter: 12,
  wheat: 7, rice: 7, cattle: 7, sheep: 6, fish: 7, crab: 6, deer: 6, stone: 6,
  copper: 7, gold_ore: 9, silver: 9, diamonds: 12, silk: 11, spices: 11,
  ivory: 11, furs: 10, wine: 10, incense: 10, tea: 10, coffee: 10,
  marble: 9, gypsum: 8, mercury: 9, salt: 8, sugar: 9, tobacco: 9,
  cotton: 9, dyes: 10, pearls: 10, whales: 10, turtles: 9, amber: 10,
  jade: 11, truffles: 11, honey: 9, olives: 9, citrus: 9, bananas: 7,
  maize: 7, stone_ore: 6
};
function resourceValue(tile) {
  if (!tile || !tile.resource) return 0;
  var r = tile.resource;
  if (typeof r === 'object') {
    var kind = str(r.kind || r.type).toLowerCase();
    var id = str(r.id || r.name).toLowerCase();
    return Math.max(num(RESOURCE_VALUE[id]), num(RESOURCE_VALUE[kind], 6));
  }
  return num(RESOURCE_VALUE[str(r).toLowerCase()], 6);
}
function isLuxury(tile) {
  if (!tile || !tile.resource) return false;
  var r = tile.resource;
  if (typeof r === 'object') return str(r.kind || r.type).toLowerCase() === 'luxury';
  return resourceValue(tile) >= 9;
}
function isStrategic(tile) {
  if (!tile || !tile.resource) return false;
  var r = tile.resource;
  if (typeof r === 'object') return str(r.kind || r.type).toLowerCase() === 'strategic';
  return includes(['iron', 'horses', 'coal', 'oil', 'aluminum', 'uranium', 'niter'],
    str(r).toLowerCase());
}

civ.scoreSettleTile = function (game, pid, q, r) {
  var tile = tileAt(game, q, r);
  if (!tile) return -Infinity;
  if (isWater(tile) || isMountain(tile)) return -Infinity;
  if (cityAt(game, q, r)) return -Infinity;
  var owner = tileOwner(tile);
  if (owner !== null && owner !== -1 && owner !== pid) return -Infinity;

  var player = getPlayer(game, pid);
  var w = civ.aiPersonalityWeights(player, game);
  var score = 0;
  var reasons = [];

  // 周邊三環產出（內圈權重高）。
  var ring1 = neighbors(game, q, r);
  var ring2 = ringTiles(game, q, r, 2).filter(function (t) {
    return hexDist(game, q, r, t.q, t.r) === 2;
  });
  var ring3 = ringTiles(game, q, r, 3).filter(function (t) {
    return hexDist(game, q, r, t.q, t.r) === 3;
  });
  function ringScore(tiles, mul) {
    var s = 0;
    tiles.forEach(function (t) {
      if (isMountain(t)) { s += 0.4 * mul; return; } // 山岳利於學院/聖地相鄰
      var y = tileYieldsOf(game, t);
      s += yieldTotal(y) * mul;
      s += resourceValue(t) * 0.55 * mul;
      if (isOwnedBy(t, pid)) s -= 1.2 * mul; // 與既有領土重疊
      var o = tileOwner(t);
      if (o !== null && o !== -1 && o !== pid) s -= 2.5 * mul;
    });
    return s;
  }
  score += ringScore(ring1, 1.6);
  score += ringScore(ring2, 0.9);
  score += ringScore(ring3, 0.35);

  // 城市中心本身最低產出保證。
  var centerY = tileYieldsOf(game, tile);
  score += Math.max(2, centerY.food) * 2 + Math.max(1, centerY.production) * 2.2;

  // 淡水與住房。
  if (hasFreshWater(game, q, r)) { score += 26; reasons.push('淡水'); }
  else if (isCoastal(game, q, r)) { score += 11; reasons.push('沿海'); }
  else score -= 14;
  if (hasFeature(tile, ['floodplains'])) score += 5;
  if (hasFeature(tile, ['oasis'])) score += 6;

  // 沿海價值（海軍/貿易性格加權）。
  if (isCoastal(game, q, r)) {
    score += 4 + w.naval * 5 + w.trade * 2;
    var waterCount = ring1.filter(isWater).length;
    if (waterCount >= 4) score -= 6; // 半島陸地太少
    var seaResources = ring1.concat(ring2).filter(function (t) {
      return isWater(t) && t.resource;
    }).length;
    score += seaResources * 3;
  }

  // 資源本身落在中心或一環。
  score += resourceValue(tile) * 0.8;
  var luxNear = ring1.concat(ring2).filter(isLuxury).length;
  var stratNear = ring1.concat(ring2).filter(isStrategic).length;
  score += luxNear * 3.5 + stratNear * (4 + w.military * 2);

  // 區域相鄰潛力：山岳（學院/聖地）、森林（聖地）、河流（商業）。
  var mounts = adjacentMountains(game, q, r);
  score += mounts * (1.2 + w.science * 1.1 + w.faith * 0.7);
  var forests = ring1.filter(function (t) {
    return hasFeature(t, ['forest', 'woods', 'jungle', 'rainforest']);
  }).length;
  score += forests * (0.5 + w.faith * 0.5);
  if (tile.river || tile.freshWater) score += 2 + w.gold * 1.5;

  // 地形懲罰。
  var terrain = str(tile.terrain).toLowerCase();
  if (terrain === 'desert' && !hasFreshWater(game, q, r)) score -= 12;
  if (terrain === 'snow' || terrain === 'tundra') score -= 8;
  if (/hill/.test(terrain)) score += 3;
  var badTiles = ring1.concat(ring2).filter(function (t) {
    var tt = str(t.terrain).toLowerCase();
    return tt === 'snow' || tt === 'desert';
  }).length;
  score -= badTiles * 1.1;

  // 與既有城市距離：太近重疊、太遠難防守與連結。
  var cities = myCities(game, pid);
  var nearestMine = Infinity;
  cities.forEach(function (c) {
    nearestMine = Math.min(nearestMine, hexDist(game, q, r, c.q, c.r));
  });
  if (nearestMine < 4) return -Infinity; // 城市間距硬規則
  if (cities.length) {
    if (nearestMine <= 6) score += 10;
    else if (nearestMine <= 9) score += 5;
    else if (nearestMine <= 13) score -= (nearestMine - 9) * 1.6;
    else score -= 10 + (nearestMine - 13) * 2.2;
  }

  // 敵方城市太近：忠誠壓力與被圍攻風險（侵略型反而視為前進基地）。
  var nearestEnemy = Infinity;
  enemyCities(game, pid).forEach(function (c) {
    nearestEnemy = Math.min(nearestEnemy, hexDist(game, q, r, c.q, c.r));
  });
  if (nearestEnemy < 4) score -= 30;
  else if (nearestEnemy < 7) score -= (7 - nearestEnemy) * (6 - w.aggression * 2);
  else if (nearestEnemy < 10) score -= 2;

  // 防守地形。
  score += defensibility(game, q, r) * (0.7 + w.defense * 0.5);

  // 自然奇觀相鄰。
  var wonderNear = ring1.concat(ring2).filter(function (t) {
    return t.naturalWonder || t.wonder;
  }).length;
  score += wonderNear * (5 + w.culture * 3);

  // 蠻族營地附近扣分（除非軍力充足）。
  var camps = arr(game && game.barbarianCamps);
  camps.forEach(function (camp) {
    var d = hexDist(game, q, r, num(camp.q), num(camp.r));
    if (d <= 3) score -= (4 - d) * 5;
  });

  // 議程地形偏好。
  var agendaId = str(player && (player.agendaId || player.agenda)).toLowerCase();
  if (agendaId === 'mountain_dweller') score += mounts * 3;
  if (agendaId === 'desert_nomad' && terrain.indexOf('desert') >= 0) score += 10;
  if (agendaId === 'tundra_survivor' && terrain.indexOf('tundra') >= 0) score += 10;
  if (agendaId === 'naval_dominance' && isCoastal(game, q, r)) score += 8;

  // 未探索區域不確定性折價（避免盲目遠征）。
  if (!isExplored(game, pid, q, r)) score -= 6;

  return round2(score);
};

civ.bestSettleSites = function (game, pid, limit, fromUnit) {
  var tiles = allTiles(game);
  var scored = [];
  var cities = myCities(game, pid);
  for (var i = 0; i < tiles.length; i++) {
    var t = tiles[i];
    if (!isLand(t) || isMountain(t)) continue;
    // 先以距離粗篩，減少昂貴評分次數。
    if (cities.length) {
      var near = false;
      for (var j = 0; j < cities.length; j++) {
        if (hexDist(game, t.q, t.r, cities[j].q, cities[j].r) <= 16) { near = true; break; }
      }
      if (!near && !fromUnit) continue;
    }
    if (fromUnit && hexDist(game, t.q, t.r, fromUnit.q, fromUnit.r) > 18) continue;
    var s = civ.scoreSettleTile(game, pid, t.q, t.r);
    if (s > -Infinity) scored.push({ q: t.q, r: t.r, score: s, tile: t });
  }
  scored = sortDesc(scored, function (x) { return x.score; });
  // 去除彼此太近的候選，保留多樣性。
  var picked = [];
  for (var k = 0; k < scored.length && picked.length < (limit || 5); k++) {
    var cand = scored[k];
    var tooClose = picked.some(function (p) {
      return hexDist(game, cand.q, cand.r, p.q, p.r) < 4;
    });
    if (!tooClose) picked.push(cand);
  }
  return picked;
};

/* ============================================================
 * 城市專精與生產選擇
 * ============================================================ */

var CITY_ROLES = {
  science: { name: '科技城', district: 'campus', weightKey: 'science' },
  culture: { name: '文化城', district: 'theater_square', weightKey: 'culture' },
  production: { name: '工業城', district: 'industrial_zone', weightKey: 'gold' },
  military: { name: '軍事城', district: 'encampment', weightKey: 'military' },
  faith: { name: '信仰城', district: 'holy_site', weightKey: 'faith' },
  gold: { name: '商業城', district: 'commercial_hub', weightKey: 'gold' },
  balanced: { name: '綜合城', district: null, weightKey: null }
};

function cityDistrictTypes(city) {
  return arr(city && city.districts).map(function (d) {
    return typeof d === 'string' ? d.toLowerCase() : str(d && (d.type || d.id)).toLowerCase();
  });
}
function cityHasDistrict(city, names) {
  var ds = cityDistrictTypes(city);
  return ds.some(function (d) {
    return names.some(function (n) { return d.indexOf(n) >= 0; });
  });
}
function cityBuildingIds(city) {
  return arr(city && city.buildings).map(function (b) {
    return typeof b === 'string' ? b.toLowerCase() : str(b && (b.id || b.type)).toLowerCase();
  });
}
function cityHasBuilding(city, names) {
  var bs = cityBuildingIds(city);
  return bs.some(function (b) {
    return names.some(function (n) { return b.indexOf(n) >= 0; });
  });
}

civ.aiCityRole = function (game, city) {
  if (!city) return 'balanced';
  if (city.aiRole && CITY_ROLES[city.aiRole]) return city.aiRole;
  var pid = city.owner;
  var player = getPlayer(game, pid);
  var w = civ.aiPersonalityWeights(player, game);
  var path = player && player.aiVictoryPath;
  var cities = myCities(game, pid);
  var idx = cities.indexOf(city);
  var coastal = isCoastal(game, city.q, city.r);
  var mounts = adjacentMountains(game, city.q, city.r);
  var forests = neighbors(game, city.q, city.r).filter(function (t) {
    return hasFeature(t, ['forest', 'woods', 'jungle', 'rainforest']);
  }).length;
  var yields = cityYieldsOf(game, city);
  var borderThreat = enemyCities(game, pid).some(function (c) {
    return hexDist(game, city.q, city.r, c.q, c.r) <= 8;
  });

  var scores = {
    science: w.science * 10 + mounts * 3 + yields.science * 0.8 +
      (path === 'science' ? 14 : 0),
    culture: w.culture * 10 + w.wonder * 4 + yields.culture * 0.8 +
      (path === 'culture' ? 14 : 0),
    production: 9 + yields.production * 0.9 + num(city.pop) * 0.5 +
      (idx === 0 ? 6 : 0),
    military: w.military * 9 + (borderThreat ? 13 : 0) +
      (path === 'domination' ? 12 : 0) + defensibility(game, city.q, city.r),
    faith: w.faith * 10 + forests * 1.6 + mounts * 1.5 +
      (path === 'religion' ? 14 : 0) + (player && player.religionId ? 4 : 0),
    gold: w.gold * 9 + w.trade * 5 + (coastal ? 7 : 0) + yields.gold * 0.7
  };
  // 已有區域的城市延續專精，避免半途而廢。
  if (cityHasDistrict(city, ['campus'])) scores.science += 12;
  if (cityHasDistrict(city, ['theater'])) scores.culture += 12;
  if (cityHasDistrict(city, ['industrial'])) scores.production += 12;
  if (cityHasDistrict(city, ['encampment'])) scores.military += 12;
  if (cityHasDistrict(city, ['holy'])) scores.faith += 12;
  if (cityHasDistrict(city, ['commercial', 'harbor'])) scores.gold += 12;
  // 帝國層面去重：已有兩座同專精時第三座降權（首都除外）。
  var roleCounts = {};
  cities.forEach(function (c) {
    if (c !== city && c.aiRole) roleCounts[c.aiRole] = num(roleCounts[c.aiRole]) + 1;
  });
  keysOf(scores).forEach(function (role) {
    if (num(roleCounts[role]) >= 2) scores[role] -= 8;
    if (num(roleCounts[role]) >= 3) scores[role] -= 8;
  });
  // 小城市先綜合發展。
  if (num(city.pop, 1) < 4 && cities.length > 1) scores.production += 4;

  var best = maxBy(keysOf(scores), function (role) { return scores[role]; });
  city.aiRole = best || 'balanced';
  return city.aiRole;
};

function assignCityRoles(game, pid) {
  var roles = {};
  myCities(game, pid).forEach(function (city) {
    roles[city.id] = civ.aiCityRole(game, city);
  });
  return roles;
}

// 生產項目分類：依 id 關鍵字與核心回傳的欄位雙重判斷。
var PRODUCTION_CATEGORIES = [
  ['settler', ['settler']],
  ['builder', ['builder', 'worker']],
  ['trader', ['trader', 'caravan']],
  ['religious_unit', ['missionary', 'apostle', 'inquisitor', 'guru']],
  ['district_science', ['campus']],
  ['district_culture', ['theater', 'amphitheater_district']],
  ['district_faith', ['holy_site']],
  ['district_gold', ['commercial_hub', 'harbor']],
  ['district_production', ['industrial_zone']],
  ['district_military', ['encampment', 'aerodrome', 'spaceport']],
  ['district_other', ['entertainment', 'water_park', 'aqueduct', 'dam', 'canal',
    'neighborhood', 'government_plaza', 'diplomatic_quarter', 'preserve']],
  ['wonder', ['wonder', 'pyramids', 'colosseum', 'oracle', 'stonehenge',
    'hanging_gardens', 'great_library', 'petra', 'chichen', 'machu', 'eiffel',
    'big_ben', 'forbidden_city', 'taj_mahal', 'christo', 'sydney_opera',
    'broadway', 'oxford', 'ruhr', 'kilwa', 'mausoleum', 'apadana', 'colossus',
    'great_lighthouse', 'terracotta', 'angkor', 'hagia', 'mont_saint',
    'venetian_arsenal', 'al hambra', 'alhambra', 'potala', 'hermitage',
    'bolshoi', 'st_basils', 'great_zimbabwe', 'huey', 'jebel', 'mahabodhi',
    'meenakshi', 'kotoku', 'sankore', 'casa', 'temple_of_artemis',
    'statue_of_zeus', 'mausoleum_at_halicarnassus', 'great_bath', 'etemenanki',
    'oracle_of', 'biosphere', 'amundsen', 'golden_gate', 'panama', 'statue_of_liberty']],
  ['walls', ['walls', 'castle', 'fortress', 'star_fort']],
  ['building_science', ['library', 'university', 'research_lab', 'observatory']],
  ['building_culture', ['monument', 'amphitheater', 'museum', 'broadcast', 'arena']],
  ['building_faith', ['shrine', 'temple', 'cathedral', 'mosque', 'pagoda', 'stupa', 'wat']],
  ['building_gold', ['market', 'bank', 'stock_exchange', 'lighthouse', 'shipyard', 'seaport']],
  ['building_production', ['workshop', 'factory', 'power_plant', 'solar', 'wind_farm']],
  ['building_military', ['barracks', 'stable', 'armory', 'military_academy', 'hangar', 'airport']],
  ['building_growth', ['granary', 'water_mill', 'aqueduct_building', 'sewer', 'hospital', 'medical']],
  ['project', ['project', 'campus_research', 'theater_festival', 'holy_site_prayers',
    'commercial_hub_investment', 'industrial_zone_logistics', 'encampment_training',
    'harbor_shipping', 'space_race', 'manhattan', 'moon_landing', 'mars']],
  ['naval', ['galley', 'quadrireme', 'caravel', 'frigate', 'privateer', 'ironclad',
    'battleship', 'submarine', 'destroyer', 'carrier', 'cruiser']],
  ['air', ['biplane', 'fighter', 'bomber', 'jet']],
  ['siege', ['catapult', 'trebuchet', 'bombard', 'artillery']],
  ['ranged', ['slinger', 'archer', 'crossbow', 'machine_gun', 'field_cannon']],
  ['cavalry', ['horseman', 'knight', 'cavalry', 'tank', 'armor', 'chariot', 'cuirassier']],
  ['melee', ['warrior', 'swordsman', 'spearman', 'pikeman', 'musket', 'rifle',
    'infantry', 'man_at_arms', 'legion', 'robot']],
  ['scout', ['scout', 'ranger', 'skirmisher']]
];
function productionCategory(item) {
  if (!item) return 'other';
  if (item.category) return str(item.category).toLowerCase();
  var id = str(item.id || item.type || item.name).toLowerCase();
  for (var i = 0; i < PRODUCTION_CATEGORIES.length; i++) {
    var words = PRODUCTION_CATEGORIES[i][1];
    for (var j = 0; j < words.length; j++) {
      if (id.indexOf(words[j]) >= 0) return PRODUCTION_CATEGORIES[i][0];
    }
  }
  if (item.isWonder) return 'wonder';
  if (item.isDistrict) return 'district_other';
  if (item.isUnit) return 'melee';
  if (item.isBuilding) return 'building_growth';
  return 'other';
}
function productionItemId(item) {
  return typeof item === 'string' ? item : (item && (item.id || item.type));
}
function productionCost(item) {
  if (!item || typeof item === 'string') return 60;
  return num(item.cost || item.productionCost || item.price, 60);
}
function normalizeProductionList(raw) {
  return arr(raw).map(function (item) {
    if (typeof item === 'string') return { id: item };
    return item;
  }).filter(function (item) { return item && productionItemId(item); });
}
function availableProductionFor(game, city) {
  if (!hasApi('availableProduction')) return [];
  var raw = callApi('availableProduction', [game, city.id], null);
  if (!raw) raw = callApi('availableProduction', [game, city], null);
  return normalizeProductionList(raw);
}

// 帝國需求快照：供生產評分共用，避免每城重算。
function empireNeeds(game, pid) {
  var player = getPlayer(game, pid);
  var stats = empireStats(game, pid);
  var threats = civ.assessThreats(game, pid);
  var units = myUnits(game, pid);
  var settlers = units.filter(function (u) { return unitTypeId(u) === 'settler'; }).length;
  var builders = units.filter(function (u) {
    var t = unitTypeId(u); return t === 'builder' || t === 'worker';
  }).length;
  var traders = units.filter(function (u) { return unitTypeId(u) === 'trader'; }).length;
  var scouts = units.filter(function (u) { return unitClass(u) === 'scout'; }).length;
  var yields = stats.yields;
  var turn = num(game.turn);
  var targetCities = clamp(3 + Math.floor(turn / 45), 3, 12);
  var w = civ.aiPersonalityWeights(player, game);
  targetCities = Math.round(targetCities * (0.7 + w.expansion * 0.35));
  var armyTarget = 4 + stats.cities * 2 + stats.era * 2 +
    (warEnemies(game, pid).length ? 6 : 0) + Math.round(w.military * 3);
  return {
    stats: stats, threats: threats, settlers: settlers, builders: builders,
    traders: traders, scouts: scouts, targetCities: targetCities,
    armyTarget: armyTarget,
    armyGap: Math.max(0, armyTarget - stats.militaryUnits),
    goldPerTurn: yields.gold, sciencePerTurn: yields.science,
    culturePerTurn: yields.culture, faithPerTurn: yields.faith,
    bankruptRisk: yields.gold < 0 && num(player && player.gold) < 100,
    atWar: warEnemies(game, pid).length > 0,
    era: stats.era, turn: turn
  };
}

function scoreProductionItem(game, pid, city, item, needs, role) {
  var cat = productionCategory(item);
  var id = str(productionItemId(item)).toLowerCase();
  var player = getPlayer(game, pid);
  var w = civ.aiPersonalityWeights(player, game);
  var path = player && player.aiVictoryPath;
  var cost = productionCost(item);
  var cityProd = Math.max(1, cityYieldsOf(game, city).production);
  var turnsToBuild = cost / cityProd;
  var score = 10;
  var coastal = isCoastal(game, city.q, city.r);
  var threatHere = needs.threats.byCity[city.id] || 0;

  // 建造時間效率：太久的項目在威脅/早期降權。
  score -= Math.max(0, turnsToBuild - 12) * 0.7;
  if (turnsToBuild <= 4) score += 4;

  switch (cat) {
    case 'settler':
      if (needs.stats.cities + needs.settlers >= needs.targetCities) score -= 60;
      else score += 34 * w.expansion + (needs.stats.cities < 3 ? 26 : 0);
      if (num(city.pop, 1) <= 2) score -= 18; // 人口太低不宜產開拓者
      if (needs.atWar) score -= 12;
      if (needs.turn > 260) score -= 20;
      break;
    case 'builder':
      score += needs.builders < needs.stats.cities ? 26 : 4;
      if (needs.builders === 0 && needs.turn < 80) score += 14;
      break;
    case 'trader':
      score += 12 + w.trade * 10 + w.gold * 4;
      if (needs.traders >= needs.stats.cities + 2) score -= 25;
      break;
    case 'scout':
      score += needs.turn < 60 && needs.scouts < 2 ? 24 : -8;
      score += w.exploration * 4;
      break;
    case 'melee': case 'ranged': case 'cavalry': case 'siege':
      score += needs.armyGap * 3.2 * w.military;
      score += threatHere * 1.4;
      if (needs.atWar) score += 16;
      if (cat === 'siege' && needs.atWar) score += 10;
      if (cat === 'ranged') score += 5; // 守城價值高
      if (role === 'military') score += 9;
      if (needs.bankruptRisk) score -= 22;
      break;
    case 'naval':
      if (!coastal) score -= 80;
      else score += 8 + w.naval * 12 + (needs.atWar ? 8 : 0);
      break;
    case 'air':
      score += needs.era >= 5 ? 14 + w.military * 6 : -40;
      break;
    case 'religious_unit':
      if (!player || !player.religionId) score -= 30;
      else score += 10 + w.faith * 12 + (path === 'religion' ? 18 : 0);
      break;
    case 'district_science':
      score += 20 * w.science + (role === 'science' ? 18 : 0) + (path === 'science' ? 14 : 0);
      break;
    case 'district_culture':
      score += 20 * w.culture + (role === 'culture' ? 18 : 0) + (path === 'culture' ? 14 : 0);
      break;
    case 'district_faith':
      score += 18 * w.faith + (role === 'faith' ? 18 : 0) +
        (!player || !player.pantheonId ? 10 : 0);
      break;
    case 'district_gold':
      score += 18 * w.gold + w.trade * 6 + (role === 'gold' ? 18 : 0) +
        (coastal && id.indexOf('harbor') >= 0 ? 8 : 0);
      break;
    case 'district_production':
      score += 17 + (role === 'production' ? 18 : 0) + num(city.pop) * 0.6;
      break;
    case 'district_military':
      score += 12 * w.military + (role === 'military' ? 18 : 0) +
        (borderCity(game, city) ? 8 : 0);
      break;
    case 'district_other':
      score += 10 + (id.indexOf('aqueduct') >= 0 && !hasFreshWater(game, city.q, city.r) ? 16 : 0);
      if (id.indexOf('spaceport') >= 0) score += path === 'science' ? 30 : -10;
      break;
    case 'wonder':
      score += 8 * w.wonder + (path === 'culture' ? 12 : 0);
      if (needs.atWar || threatHere > 40) score -= 26;
      if (turnsToBuild > 25) score -= 18; // 搶不到的奇觀不硬拚
      score += wonderRaceFactor(game, pid, id, turnsToBuild);
      if (cityProd < 8) score -= 14;
      break;
    case 'walls':
      score += borderCity(game, city) ? 22 : 6;
      score += threatHere * 1.1;
      if (needs.atWar) score += 18;
      break;
    case 'building_science':
      score += 16 * w.science + (role === 'science' ? 12 : 0);
      break;
    case 'building_culture':
      score += 16 * w.culture + (role === 'culture' ? 12 : 0);
      break;
    case 'building_faith':
      score += 14 * w.faith + (role === 'faith' ? 12 : 0);
      break;
    case 'building_gold':
      score += 15 * w.gold + (role === 'gold' ? 12 : 0) +
        (needs.goldPerTurn < 5 ? 10 : 0);
      break;
    case 'building_production':
      score += 15 + (role === 'production' ? 12 : 0);
      break;
    case 'building_military':
      score += 10 * w.military + (role === 'military' ? 12 : 0);
      break;
    case 'building_growth':
      score += num(city.pop, 1) < 7 ? 17 : 7;
      if (id.indexOf('granary') >= 0 && !cityHasBuilding(city, ['granary'])) score += 8;
      if (id.indexOf('monument') >= 0) score += 10;
      break;
    case 'project':
      score += 4;
      if (path === 'science' && id.indexOf('campus') >= 0) score += 16;
      if (path === 'culture' && id.indexOf('theater') >= 0) score += 16;
      if (path === 'religion' && id.indexOf('holy') >= 0) score += 16;
      if (/space|moon|mars|manhattan/.test(id)) score += path === 'science' ? 40 : 6;
      break;
    default:
      score += 6;
  }

  // 時代落後補強：科技/文化產出低於平均時加權。
  if (cat.indexOf('science') >= 0 && needs.sciencePerTurn < 10 + needs.era * 12) score += 8;
  if (cat.indexOf('culture') >= 0 && needs.culturePerTurn < 8 + needs.era * 10) score += 8;
  if (cat.indexOf('gold') >= 0 && needs.bankruptRisk) score += 14;

  // 已在佇列中的同類項目避免重複排。
  var queued = arr(city.productionQueue).map(function (q) {
    return str(productionItemId(q)).toLowerCase();
  });
  if (includes(queued, id)) score -= 35;

  // 隨機擾動（難度越低失誤越多）。
  var bonuses = civ.aiBonuses(difficultyOf(game));
  score += rngRange(game, -1, 1) * (4 + bonuses.mistakeRate * 40);
  return round2(score);
}

function borderCity(game, city) {
  return enemyCities(game, city.owner).some(function (c) {
    return hexDist(game, city.q, city.r, c.q, c.r) <= 9;
  });
}

civ.aiProductionChoice = function (game, pid, city, needs) {
  if (!city) return null;
  needs = needs || empireNeeds(game, pid);
  var role = civ.aiCityRole(game, city);
  var items = availableProductionFor(game, city);
  if (!items.length) return null;
  var scored = items.map(function (item) {
    return {
      item: item, id: productionItemId(item),
      category: productionCategory(item),
      score: scoreProductionItem(game, pid, city, item, needs, role)
    };
  });
  scored = sortDesc(scored, function (s) { return s.score; });
  var picked = pickTopK(game, scored, 3, 0.3);
  return picked;
};

function aiCityProduction(game, pid, needs) {
  var actions = [];
  myCities(game, pid).forEach(function (city) {
    var queue = arr(city.productionQueue);
    var current = queue[0];
    // 佇列空或僅剩即將完成時補排；戰時允許插隊軍事單位。
    var needsChoice = !current;
    if (current && needs.atWar) {
      var curCat = productionCategory(
        typeof current === 'string' ? { id: current } : current);
      var threatHere = needs.threats.byCity[city.id] || 0;
      if (threatHere > 60 && ['wonder', 'district_other', 'project'].indexOf(curCat) >= 0) {
        needsChoice = true;
      }
    }
    if (!needsChoice) return;
    var choice = civ.aiProductionChoice(game, pid, city, needs);
    if (!choice) return;
    var ok = callApi('queueProduction', [game, city.id, choice.id], null);
    if (ok === null) ok = callApi('queueProduction', [game, pid, city.id, choice.id], null);
    if (ok !== false) {
      actions.push({ city: city.id, item: choice.id, category: choice.category });
      log(game, pid, '城市「' + str(city.name, '城市') + '」（' +
        CITY_ROLES[civ.aiCityRole(game, city)].name + '）開始生產 ' + choice.id + '。');
    }
  });
  return actions;
}

/* ============================================================
 * 科技 / 市政 / 政體 / 政策
 * ============================================================ */

// 科技關鍵字權重：依勝利路線與性格加成。
var TECH_FLAVOR = [
  [/writing|education|scientific|computers|nanotech|rocketry|satellites|nuclear|fusion|robotics|stealth|guidance/, 'science'],
  [/currency|banking|economics|capitalism|mercantilism|guilds|trade/, 'gold'],
  [/bronze|iron|steel|gunpowder|rifling|ballistics|military|armor|combustion|advanced_ballistics/, 'military'],
  [/sailing|shipbuilding|cartography|navigation|steam_power|sonar/, 'naval'],
  [/astrology|theology|divine|religion|mysticism/, 'faith'],
  [/drama|poetry|printing|mass_media|radio|film|humanism/, 'culture'],
  [/pottery|animal_husbandry|mining|irrigation|construction|engineering|industrialization|electricity|chemistry/, 'expansion'],
  [/horseback|stirrups|wheel|flight|advanced_flight/, 'military']
];
var CIVIC_FLAVOR = [
  [/code_of_laws|political_philosophy|ideology|democracy|communism|fascism|monarchy|oligarchy|republic|theocracy|merchant_republic/, 'diplomacy'],
  [/military_tradition|feudalism|mercenaries|nationalism|mobilization|cold_war/, 'military'],
  [/craftsmanship|foreign_trade|early_empire|state_workforce|guilds|colonialism|exploration/, 'expansion'],
  [/mysticism|theology|reformed_church|divine_right/, 'faith'],
  [/drama|games_recreation|humanism|enlightenment|opera|conservation/, 'culture'],
  [/recorded_history|scientific_theory|urbanization|civil_engineering|rapid_deployment|space_race|globalization|future_civic/, 'science']
];
function flavorWeight(id, table, w) {
  var s = str(id).toLowerCase();
  var total = 0;
  for (var i = 0; i < table.length; i++) {
    if (table[i][0].test(s)) total += num(w[table[i][1]], 1);
  }
  return total;
}
function normalizeChoiceList(raw) {
  return arr(raw).map(function (item) {
    if (typeof item === 'string') return { id: item };
    return item;
  }).filter(function (item) { return item && (item.id || item.type); });
}
function choiceId(item) { return item && (item.id || item.type); }
function choiceCost(item) {
  return num(item && (item.cost || item.scienceCost || item.cultureCost || item.price), 100);
}

function scoreTech(game, pid, tech, needs) {
  var player = getPlayer(game, pid);
  var w = civ.aiPersonalityWeights(player, game);
  var id = str(choiceId(tech)).toLowerCase();
  var score = 10 + flavorWeight(id, TECH_FLAVOR, w) * 9;
  var path = player && player.aiVictoryPath;
  if (path === 'science' && /writing|education|scientific|rocketry|satellites|nanotech|computers/.test(id)) score += 22;
  if (path === 'domination' && /iron|steel|gunpowder|rifling|ballistics|armor|combustion/.test(id)) score += 20;
  if (path === 'culture' && /printing|mass_media|radio|flight/.test(id)) score += 14;
  if (path === 'religion' && /astrology|theology/.test(id)) score += 16;
  // 戰時優先軍事科技；被海軍威脅時優先海軍科技。
  if (needs.atWar && /iron|steel|gunpowder|rifling|ballistics|military|armor/.test(id)) score += 18;
  if (needs.threats.navalThreat > 50 && /sailing|shipbuilding|navigation|steam/.test(id)) score += 14;
  // 沿海帝國重視航海；內陸帝國降權。
  var coastalCities = myCities(game, pid).filter(function (c) {
    return isCoastal(game, c.q, c.r);
  }).length;
  if (/sailing|shipbuilding|celestial_navigation|cartography|navigation/.test(id)) {
    score += coastalCities * 4 - (coastalCities === 0 ? 16 : 0);
  }
  // 早期基礎科技不可跳過。
  if (needs.turn < 40 && /pottery|animal_husbandry|mining|writing|bronze_working|archery/.test(id)) score += 16;
  // 尤里卡（boost）已觸發者優先收尾。
  if (tech.boosted || tech.eureka || tech.boost) score += 15;
  if (isNum(tech.progress) && tech.progress > 0) score += tech.progress * 0.2;
  // 成本效率：同等價值選便宜的，落後時追趕。
  score -= choiceCost(tech) / 220;
  if (tech.unlocks) {
    var unlockText = arr(tech.unlocks).join(' ').toLowerCase();
    if (/settler|builder/.test(unlockText)) score += 6;
    if (/wonder/.test(unlockText)) score += w.wonder * 5;
  }
  var bonuses = civ.aiBonuses(difficultyOf(game));
  score += rngRange(game, -1, 1) * (3 + bonuses.mistakeRate * 30);
  return round2(score);
}

function aiResearch(game, pid, needs) {
  var player = getPlayer(game, pid);
  if (!player || !hasApi('availableTechs') || !hasApi('setResearch')) return null;
  if (player.currentTech) return null;
  var techs = normalizeChoiceList(callApi('availableTechs', [game, pid], []));
  techs = techs.filter(function (t) { return !knows(player.techs, choiceId(t)); });
  if (!techs.length) return null;
  var scored = sortDesc(techs.map(function (t) {
    return { item: t, id: choiceId(t), score: scoreTech(game, pid, t, needs) };
  }), function (s) { return s.score; });
  var picked = pickTopK(game, scored, 3, 0.3);
  if (!picked) return null;
  var ok = callApi('setResearch', [game, pid, picked.id], null);
  if (ok !== false) {
    player.currentTech = picked.id;
    log(game, pid, '開始研究科技「' + picked.id + '」。');
  }
  return picked.id;
}

function scoreCivic(game, pid, civicItem, needs) {
  var player = getPlayer(game, pid);
  var w = civ.aiPersonalityWeights(player, game);
  var id = str(choiceId(civicItem)).toLowerCase();
  var score = 10 + flavorWeight(id, CIVIC_FLAVOR, w) * 9;
  var path = player && player.aiVictoryPath;
  if (path === 'culture' && /drama|humanism|enlightenment|opera|conservation|mass_media/.test(id)) score += 20;
  if (path === 'diplomacy' && /political|ideology|democracy|globalization|diplomatic/.test(id)) score += 18;
  if (path === 'domination' && /military|feudalism|nationalism|mobilization|fascism/.test(id)) score += 18;
  if (path === 'religion' && /mysticism|theology|reformed|divine/.test(id)) score += 16;
  if (path === 'science' && /scientific|urbanization|civil_engineering|space/.test(id)) score += 16;
  // 解鎖新政體的市政優先。
  if (/political_philosophy|ideology|class_struggle|totalitarianism|suffrage/.test(id)) score += 20;
  if (needs.turn < 40 && /code_of_laws|craftsmanship|foreign_trade|early_empire/.test(id)) score += 16;
  if (needs.atWar && /military|feudalism|mercenaries|nationalism/.test(id)) score += 14;
  if (civicItem.boosted || civicItem.inspiration || civicItem.boost) score += 15;
  if (isNum(civicItem.progress) && civicItem.progress > 0) score += civicItem.progress * 0.2;
  score -= choiceCost(civicItem) / 220;
  var bonuses = civ.aiBonuses(difficultyOf(game));
  score += rngRange(game, -1, 1) * (3 + bonuses.mistakeRate * 30);
  return round2(score);
}

function aiCivics(game, pid, needs) {
  var player = getPlayer(game, pid);
  if (!player || !hasApi('availableCivics') || !hasApi('setCivic')) return null;
  if (player.currentCivic) return null;
  var civics = normalizeChoiceList(callApi('availableCivics', [game, pid], []));
  civics = civics.filter(function (c) { return !knows(player.civics, choiceId(c)); });
  if (!civics.length) return null;
  var scored = sortDesc(civics.map(function (c) {
    return { item: c, id: choiceId(c), score: scoreCivic(game, pid, c, needs) };
  }), function (s) { return s.score; });
  var picked = pickTopK(game, scored, 3, 0.3);
  if (!picked) return null;
  var ok = callApi('setCivic', [game, pid, picked.id], null);
  if (ok !== false) {
    player.currentCivic = picked.id;
    log(game, pid, '開始發展市政「' + picked.id + '」。');
  }
  return picked.id;
}

// 政體偏好：依性格與勝利路線。
var GOVERNMENT_PROFILES = {
  chiefdom: { name: '酋邦', era: 0, slots: { military: 1, economic: 1, diplomatic: 0, wildcard: 0 }, flavor: {} },
  autocracy: { name: '獨裁', era: 1, slots: { military: 2, economic: 1, diplomatic: 0, wildcard: 1 }, flavor: { military: 2, wonder: 1 } },
  oligarchy: { name: '寡頭', era: 1, slots: { military: 1, economic: 1, diplomatic: 1, wildcard: 1 }, flavor: { military: 1.5, defense: 1 } },
  classical_republic: { name: '古典共和', era: 1, slots: { military: 0, economic: 2, diplomatic: 1, wildcard: 1 }, flavor: { gold: 1.5, culture: 1 } },
  monarchy: { name: '君主制', era: 2, slots: { military: 3, economic: 1, diplomatic: 1, wildcard: 1 }, flavor: { defense: 1.5, faith: 0.5 } },
  theocracy: { name: '神權政治', era: 2, slots: { military: 2, economic: 2, diplomatic: 1, wildcard: 1 }, flavor: { faith: 2.5 } },
  merchant_republic: { name: '商業共和', era: 3, slots: { military: 1, economic: 2, diplomatic: 2, wildcard: 1 }, flavor: { gold: 2, trade: 2 } },
  democracy: { name: '民主', era: 5, slots: { military: 1, economic: 3, diplomatic: 2, wildcard: 2 }, flavor: { gold: 1.5, culture: 1, diplomacy: 1.5 } },
  communism: { name: '共產主義', era: 5, slots: { military: 3, economic: 3, diplomatic: 1, wildcard: 1 }, flavor: { military: 2, science: 1 } },
  fascism: { name: '法西斯主義', era: 5, slots: { military: 4, economic: 1, diplomatic: 1, wildcard: 2 }, flavor: { military: 3, aggression: 1 } },
  corporate_libertarianism: { name: '企業自由主義', era: 7, slots: { military: 2, economic: 3, diplomatic: 2, wildcard: 3 }, flavor: { gold: 2.5 } },
  digital_democracy: { name: '數位民主', era: 7, slots: { military: 1, economic: 3, diplomatic: 2, wildcard: 4 }, flavor: { culture: 2, diplomacy: 1 } },
  synthetic_technocracy: { name: '合成技術官僚', era: 7, slots: { military: 3, economic: 2, diplomatic: 2, wildcard: 3 }, flavor: { science: 2.5 } }
};
function governmentScore(game, pid, govId, needs) {
  var profile = GOVERNMENT_PROFILES[govId];
  if (!profile) return 0;
  var player = getPlayer(game, pid);
  var w = civ.aiPersonalityWeights(player, game);
  var score = sum(keysOf(profile.slots), function (k) { return profile.slots[k]; }) * 6;
  keysOf(profile.flavor).forEach(function (k) {
    score += num(w[k], 1) * profile.flavor[k] * 5;
  });
  if (needs.atWar) score += profile.slots.military * 5;
  var path = player && player.aiVictoryPath;
  if (path === 'domination') score += profile.slots.military * 4;
  if (path === 'diplomacy') score += profile.slots.diplomatic * 5;
  if (path === 'science' && govId === 'synthetic_technocracy') score += 18;
  if (path === 'culture' && govId === 'digital_democracy') score += 18;
  if (path === 'religion' && govId === 'theocracy') score += 18;
  return round2(score);
}
function unlockedGovernments(game, pid) {
  var player = getPlayer(game, pid);
  var era = playerEra(game, player);
  var known = player ? player.civics : null;
  return keysOf(GOVERNMENT_PROFILES).filter(function (govId) {
    var profile = GOVERNMENT_PROFILES[govId];
    if (profile.era > era + 1) return false;
    // 若核心有記錄已解鎖政體則以其為準。
    if (player && player.unlockedGovernments) {
      return includes(arr(player.unlockedGovernments), govId);
    }
    if (govId === 'chiefdom') return true;
    if (profile.era <= 1) return countKnown(known) >= 3;
    return countKnown(known) >= profile.era * 6;
  });
}
function aiGovernment(game, pid, needs) {
  var player = getPlayer(game, pid);
  if (!player) return null;
  var candidates = unlockedGovernments(game, pid);
  if (!candidates.length) return null;
  var best = maxBy(candidates, function (g) { return governmentScore(game, pid, g, needs); });
  if (!best || best === player.government) return player.government || null;
  var currentScore = player.government
    ? governmentScore(game, pid, player.government, needs) : -Infinity;
  // 避免頻繁換政體（無政府狀態代價）：需明顯更優。
  if (governmentScore(game, pid, best, needs) < currentScore + 14) {
    return player.government;
  }
  var ok = callApi('setGovernment', [game, pid, best], null);
  if (ok !== false) {
    player.government = best;
    log(game, pid, '政體改革為「' + GOVERNMENT_PROFILES[best].name + '」。');
  }
  return best;
}

// 政策偏好表：id 關鍵字 → 適用情境權重。
var POLICY_PROFILES = [
  [/discipline|conscription|professional_army|levy|military/, 'military'],
  [/god_king|religious|theocratic|missionary|scripture|lay_ministry/, 'faith'],
  [/urban_planning|colonization|serfdom|public_works|land_surveyors/, 'expansion'],
  [/caravansaries|merchant|trade|economic_union|free_market/, 'gold'],
  [/diplomatic|charismatic|envoy|influence/, 'diplomacy'],
  [/rationalism|scientific|research|technocracy/, 'science'],
  [/aesthetics|heritage|symphonies|grand_opera|satellite_broadcasts/, 'culture'],
  [/naval|maritime|press_gangs/, 'naval'],
  [/defense|bastions|civil_defense|martial_law/, 'defense'],
  [/wonder|corvee|gothic|five_year_plan/, 'wonder']
];
function policySlotsOf(game, pid) {
  if (hasApi('policySlots')) {
    var r = callApi('policySlots', [game, pid], null);
    if (r && typeof r === 'object') {
      return {
        military: num(r.military), economic: num(r.economic),
        diplomatic: num(r.diplomatic), wildcard: num(r.wildcard)
      };
    }
    if (isNum(r)) return { military: 0, economic: 0, diplomatic: 0, wildcard: r };
  }
  var player = getPlayer(game, pid);
  var gov = GOVERNMENT_PROFILES[str(player && player.government)] ||
    GOVERNMENT_PROFILES.chiefdom;
  return {
    military: gov.slots.military, economic: gov.slots.economic,
    diplomatic: gov.slots.diplomatic, wildcard: gov.slots.wildcard
  };
}
function availablePoliciesOf(game, pid) {
  if (hasApi('availablePolicies')) {
    return normalizeChoiceList(callApi('availablePolicies', [game, pid], []));
  }
  var player = getPlayer(game, pid);
  if (player && player.unlockedPolicies) {
    return arr(player.unlockedPolicies).map(function (id) { return { id: id }; });
  }
  return [];
}
function policyType(policy) {
  var t = str(policy && (policy.type || policy.slot)).toLowerCase();
  if (includes(['military', 'economic', 'diplomatic', 'wildcard'], t)) return t;
  var id = str(choiceId(policy)).toLowerCase();
  if (/discipline|conscription|army|levy|bastion|defense|naval|press_gangs|martial/.test(id)) return 'military';
  if (/diplomatic|charismatic|envoy|influence/.test(id)) return 'diplomatic';
  return 'economic';
}
function scorePolicy(game, pid, policy, needs) {
  var player = getPlayer(game, pid);
  var w = civ.aiPersonalityWeights(player, game);
  var id = str(choiceId(policy)).toLowerCase();
  var score = 10;
  for (var i = 0; i < POLICY_PROFILES.length; i++) {
    if (POLICY_PROFILES[i][0].test(id)) score += num(w[POLICY_PROFILES[i][1]], 1) * 9;
  }
  var path = player && player.aiVictoryPath;
  if (path === 'domination' && /military|conscription|professional|levy/.test(id)) score += 16;
  if (path === 'science' && /rationalism|scientific|research/.test(id)) score += 16;
  if (path === 'culture' && /aesthetics|heritage|symphonies|opera/.test(id)) score += 16;
  if (path === 'religion' && /religious|scripture|missionary|ministry/.test(id)) score += 16;
  if (path === 'diplomacy' && /diplomatic|charismatic|envoy/.test(id)) score += 16;
  // 情境：戰時軍事政策、擴張期殖民政策、破產時經濟政策。
  if (needs.atWar && policyType(policy) === 'military') score += 14;
  if (needs.stats.cities < needs.targetCities && /colonization/.test(id)) score += 18;
  if (needs.bankruptRisk && /trade|merchant|caravan|market/.test(id)) score += 16;
  if (needs.builders < needs.stats.cities && /serfdom|public_works/.test(id)) score += 10;
  if (needs.threats.totalThreat > 80 && /bastions|civil_defense|martial/.test(id)) score += 14;
  return round2(score);
}
function aiPolicies(game, pid, needs) {
  var player = getPlayer(game, pid);
  if (!player || !hasApi('setPolicies')) return null;
  var policies = availablePoliciesOf(game, pid);
  if (!policies.length) return null;
  var slots = policySlotsOf(game, pid);
  var scored = sortDesc(policies.map(function (p) {
    return { item: p, id: choiceId(p), type: policyType(p), score: scorePolicy(game, pid, p, needs) };
  }), function (s) { return s.score; });
  var chosen = [];
  var remaining = {
    military: slots.military, economic: slots.economic,
    diplomatic: slots.diplomatic, wildcard: slots.wildcard
  };
  // 先填專屬槽位，再以萬用槽補最高分剩餘政策。
  ['military', 'economic', 'diplomatic'].forEach(function (type) {
    scored.forEach(function (s) {
      if (remaining[type] > 0 && s.type === type && !includes(chosen, s.id)) {
        chosen.push(s.id); remaining[type]--;
      }
    });
  });
  scored.forEach(function (s) {
    if (remaining.wildcard > 0 && !includes(chosen, s.id)) {
      chosen.push(s.id); remaining.wildcard--;
    }
  });
  var current = arr(player.policies).map(function (p) {
    return typeof p === 'string' ? p : choiceId(p);
  });
  var same = chosen.length === current.length &&
    chosen.every(function (id) { return includes(current, id); });
  if (same) return chosen;
  var ok = callApi('setPolicies', [game, pid, chosen], null);
  if (ok !== false) {
    player.policies = chosen.slice();
    log(game, pid, '調整政策卡：' + chosen.join('、') + '。');
  }
  return chosen;
}

/* ============================================================
 * 移動輔助（優先核心 findPath/reachable/moveUnit，否則貪婪步進）
 * ============================================================ */

function moveUnitTo(game, unit, q, r) {
  if (!unit || (unit.q === q && unit.r === r)) return false;
  if (!hasApi('moveUnit')) return false;
  var ok = callApi('moveUnit', [game, unit.id, q, r], null);
  if (ok === null) ok = callApi('moveUnit', [game, unit, q, r], null);
  return ok !== false && ok !== null;
}
function pathTo(game, unit, q, r) {
  if (!hasApi('findPath')) return null;
  var p = callApi('findPath', [game, unit.id, q, r], null);
  if (!p) p = callApi('findPath', [game, unit.q, unit.r, q, r], null);
  if (!p) p = callApi('findPath', [game, unit, { q: q, r: r }], null);
  return Array.isArray(p) && p.length ? p : null;
}
function reachableTiles(game, unit) {
  if (!hasApi('reachable')) return null;
  var r = callApi('reachable', [game, unit.id], null);
  if (!r) r = callApi('reachable', [game, unit], null);
  if (!Array.isArray(r)) return null;
  return r.map(function (t) {
    if (typeof t === 'string') {
      var parts = t.split(',');
      return { q: Number(parts[0]), r: Number(parts[1]) };
    }
    return t;
  }).filter(function (t) { return t && isNum(t.q) && isNum(t.r); });
}
function unitCanEnter(game, unit, tile) {
  if (!tile || isMountain(tile)) return false;
  var cls = unitClass(unit);
  if (cls === 'naval') return isWater(tile);
  if (cls === 'air') return true;
  if (isWater(tile)) {
    // 陸軍需登船能力；核心若標記 embarked/可登船則放行。
    return !!(unit.canEmbark || unit.embarked ||
      (getPlayer(game, unit.owner) || {}).canEmbark);
  }
  return true;
}
function tileOccupiedByEnemy(game, unit, tile) {
  return unitsAt(game, tile.q, tile.r).some(function (u) {
    return u.owner !== unit.owner && isMilitary(u) &&
      (atWar(game, unit.owner, u.owner) ||
        (getPlayer(game, u.owner) || {}).isBarbarian);
  });
}
function stepToward(game, unit, targetQ, targetR, opts) {
  opts = opts || {};
  if (unitMoves(unit) <= 0) return false;
  if (unit.q === targetQ && unit.r === targetR) return false;
  // 1) 核心尋路：沿路徑走滿移動力。
  var path = pathTo(game, unit, targetQ, targetR);
  if (path) {
    var step = null;
    for (var i = 0; i < path.length; i++) {
      var node = path[i];
      var nq = isNum(node.q) ? node.q : node[0];
      var nr = isNum(node.r) ? node.r : node[1];
      if (nq === unit.q && nr === unit.r) continue;
      step = { q: nq, r: nr };
      if (hexDist(game, unit.q, unit.r, nq, nr) >= unitMoves(unit)) break;
    }
    if (step && moveUnitTo(game, unit, step.q, step.r)) return true;
  }
  // 2) 可達格中挑最接近目標者。
  var reach = reachableTiles(game, unit);
  if (reach && reach.length) {
    var bestReach = minBy(reach.filter(function (t) {
      var tile = tileAt(game, t.q, t.r);
      return tile && unitCanEnter(game, unit, tile) &&
        !tileOccupiedByEnemy(game, unit, tile);
    }), function (t) { return hexDist(game, t.q, t.r, targetQ, targetR); });
    if (bestReach &&
        hexDist(game, bestReach.q, bestReach.r, targetQ, targetR) <
        hexDist(game, unit.q, unit.r, targetQ, targetR)) {
      if (moveUnitTo(game, unit, bestReach.q, bestReach.r)) return true;
    }
  }
  // 3) 貪婪鄰格步進（無核心尋路時的降級）。
  var curDist = hexDist(game, unit.q, unit.r, targetQ, targetR);
  var candidates = neighbors(game, unit.q, unit.r).filter(function (t) {
    return unitCanEnter(game, unit, t) && !tileOccupiedByEnemy(game, unit, t) &&
      (opts.allowForeign || isUnowned(t) || isOwnedBy(t, unit.owner) ||
        atWar(game, unit.owner, tileOwner(t)));
  });
  if (!candidates.length) return false;
  var best = minBy(candidates, function (t) {
    var d = hexDist(game, t.q, t.r, targetQ, targetR);
    // 平手時偏好防禦地形與已探索格。
    return d * 10 - defensibility(game, t.q, t.r) * 0.3 -
      (isExplored(game, unit.owner, t.q, t.r) ? 0.5 : 0);
  });
  if (best && hexDist(game, best.q, best.r, targetQ, targetR) < curDist) {
    return moveUnitTo(game, unit, best.q, best.r);
  }
  if (opts.allowSidestep && best) return moveUnitTo(game, unit, best.q, best.r);
  return false;
}
function moveAwayFrom(game, unit, fromQ, fromR) {
  var candidates = neighbors(game, unit.q, unit.r).filter(function (t) {
    return unitCanEnter(game, unit, t) && !tileOccupiedByEnemy(game, unit, t);
  });
  if (!candidates.length) return false;
  var best = maxBy(candidates, function (t) {
    return hexDist(game, t.q, t.r, fromQ, fromR) * 10 +
      defensibility(game, t.q, t.r) -
      dangerAt(game, unit.owner, t.q, t.r) * 0.2;
  });
  return best ? moveUnitTo(game, unit, best.q, best.r) : false;
}
// 某格的危險度：附近敵軍戰力加權。
function dangerAt(game, pid, q, r) {
  var danger = 0;
  allUnits(game).forEach(function (u) {
    if (u.owner === pid || !isMilitary(u)) return;
    var owner = getPlayer(game, u.owner);
    if (!atWar(game, pid, u.owner) && !(owner && owner.isBarbarian)) return;
    var d = hexDist(game, q, r, u.q, u.r);
    if (d <= 3) danger += unitStrength(u) * (1 - d * 0.22);
  });
  enemyCities(game, pid).forEach(function (c) {
    if (!atWar(game, pid, c.owner)) return;
    var d = hexDist(game, q, r, c.q, c.r);
    if (d <= 2) danger += cityStrength(c) * 0.8;
  });
  return danger;
}
function nearestFriendlyCity(game, unit) {
  var cities = myCities(game, unit.owner);
  if (!cities.length) return null;
  return minBy(cities, function (c) { return distTo(game, unit, c); });
}
function healUnit(game, unit) {
  // 核心若有 fortify/heal API 優先使用，否則原地駐紮標記。
  var ok = callApi('fortifyUnit', [game, unit.id], null);
  if (ok === null) ok = callApi('healUnit', [game, unit.id], null);
  unit.fortified = true;
  unit.aiAction = 'heal';
  return true;
}
function retreatToHeal(game, unit) {
  var city = nearestFriendlyCity(game, unit);
  if (city && distTo(game, unit, city) > 1) {
    if (stepToward(game, unit, city.q, city.r, { allowForeign: true })) {
      unit.aiAction = 'retreat';
      return true;
    }
  }
  return healUnit(game, unit);
}

/* ============================================================
 * 開拓者：選址、護送、建城
 * ============================================================ */

function settlerEscort(game, settler) {
  var units = myUnits(game, settler.owner);
  var assigned = units.filter(function (u) {
    return u.aiEscortFor === settler.id && isMilitary(u);
  });
  if (assigned.length) return assigned[0];
  var candidates = units.filter(function (u) {
    return isMilitary(u) && unitClass(u) !== 'naval' && unitClass(u) !== 'air' &&
      !u.aiEscortFor && num(u.hp, 100) >= 60;
  });
  if (!candidates.length) return null;
  var best = minBy(candidates, function (u) { return distTo(game, u, settler); });
  if (best && distTo(game, best, settler) <= 6) {
    best.aiEscortFor = settler.id;
    return best;
  }
  return null;
}
function aiSettlers(game, pid, needs) {
  var actions = [];
  var settlers = myUnits(game, pid).filter(function (u) {
    return unitTypeId(u) === 'settler';
  });
  settlers.forEach(function (settler) {
    if (unitMoves(settler) <= 0) return;
    var danger = dangerAt(game, pid, settler.q, settler.r);
    var escort = settlerEscort(game, settler);
    // 危險且無護送：先退回城市等待。
    if (danger > 25 && !escort) {
      retreatToHeal(game, settler);
      actions.push({ unit: settler.id, action: 'retreat' });
      return;
    }
    // 目標選址：快取於單位上，失效（被佔/分數崩落）才重選。
    var target = settler.aiSettleTarget;
    var valid = target && civ.scoreSettleTile(game, pid, target.q, target.r) > 20;
    if (!valid) {
      var sites = civ.bestSettleSites(game, pid, 5, settler);
      if (!sites.length) {
        // 無合適地點：回首都待命，避免亂走。
        var cap = capitalOf(game, pid);
        if (cap) stepToward(game, settler, cap.q, cap.r, { allowForeign: true });
        return;
      }
      // 距離修正後挑最佳。
      var bestSite = maxBy(sites, function (s) {
        return s.score - hexDist(game, settler.q, settler.r, s.q, s.r) * 1.8;
      });
      target = { q: bestSite.q, r: bestSite.r, score: bestSite.score };
      settler.aiSettleTarget = target;
      log(game, pid, '開拓者前往預定建城點（' + target.q + ',' + target.r +
        '），評分 ' + Math.round(target.score) + '。');
    }
    var dist = hexDist(game, settler.q, settler.r, target.q, target.r);
    if (dist === 0) {
      var ok = callApi('foundCity', [game, pid, settler.id], null);
      if (ok === null) ok = callApi('foundCity', [game, settler.id], null);
      if (ok === null) ok = callApi('foundCity', [game, pid, target.q, target.r], null);
      if (ok !== false && ok !== null) {
        log(game, pid, '在（' + target.q + ',' + target.r + '）建立新城市。');
        actions.push({ unit: settler.id, action: 'found', q: target.q, r: target.r });
        if (escort) escort.aiEscortFor = null;
      } else {
        settler.aiSettleTarget = null; // 建城失敗，下回合重選
      }
      return;
    }
    // 護送單位先行清路/貼身，開拓者再跟進。
    if (escort && unitMoves(escort) > 0) {
      if (distTo(game, escort, settler) > 1) {
        stepToward(game, escort, settler.q, settler.r, { allowForeign: true });
      } else {
        stepToward(game, escort, target.q, target.r, { allowForeign: true });
      }
      escort.aiAction = 'escort';
    }
    // 前方危險高且護送未到：等一回合。
    var aheadDanger = dangerAt(game, pid, target.q, target.r);
    if (aheadDanger > 60 && (!escort || distTo(game, escort, settler) > 2)) {
      settler.aiAction = 'wait-escort';
      return;
    }
    if (stepToward(game, settler, target.q, target.r, { allowForeign: true })) {
      settler.aiAction = 'settle-move';
      actions.push({ unit: settler.id, action: 'move', q: target.q, r: target.r });
    }
  });
  return actions;
}

/* ============================================================
 * 建造者：改良設施選擇
 * ============================================================ */

var IMPROVEMENT_FOR_RESOURCE = {
  wheat: 'farm', rice: 'farm', maize: 'farm', bananas: 'plantation',
  cattle: 'pasture', sheep: 'pasture', horses: 'pasture', deer: 'camp',
  stone: 'quarry', copper: 'mine', iron: 'mine', coal: 'mine', niter: 'mine',
  aluminum: 'mine', uranium: 'mine', oil: 'oil_well', fish: 'fishing_boats',
  crab: 'fishing_boats', whales: 'fishing_boats', pearls: 'fishing_boats',
  turtles: 'fishing_boats', silk: 'plantation', spices: 'plantation',
  sugar: 'plantation', cotton: 'plantation', tobacco: 'plantation',
  tea: 'plantation', coffee: 'plantation', incense: 'plantation',
  wine: 'plantation', citrus: 'plantation', olives: 'plantation',
  ivory: 'camp', furs: 'camp', truffles: 'camp', honey: 'camp',
  marble: 'quarry', gypsum: 'quarry', jade: 'mine', diamonds: 'mine',
  silver: 'mine', gold_ore: 'mine', mercury: 'mine', salt: 'mine',
  amber: 'mine', dyes: 'plantation'
};
function improvementForTile(game, pid, tile) {
  if (!tile || tile.improvement || tile.district || cityAt(game, tile.q, tile.r)) return null;
  var player = getPlayer(game, pid);
  var w = civ.aiPersonalityWeights(player, game);
  if (tile.resource) {
    var rid = typeof tile.resource === 'object'
      ? str(tile.resource.id || tile.resource.name).toLowerCase()
      : str(tile.resource).toLowerCase();
    if (IMPROVEMENT_FOR_RESOURCE[rid]) return IMPROVEMENT_FOR_RESOURCE[rid];
    return isWater(tile) ? 'fishing_boats' : 'mine';
  }
  var terrain = str(tile.terrain).toLowerCase();
  if (isWater(tile)) return null;
  if (/hill/.test(terrain)) return 'mine';
  if (hasFeature(tile, ['forest', 'woods'])) {
    // 信仰型保留森林（聖地相鄰），其餘伐木場。
    return w.faith > 1.4 ? null : 'lumber_mill';
  }
  if (hasFeature(tile, ['jungle', 'rainforest'])) return 'farm';
  if (terrain === 'desert') return hasFreshWater(game, tile.q, tile.r) ? 'farm' : null;
  if (terrain === 'tundra' || terrain === 'snow') return null;
  return 'farm';
}
function scoreImprovementTile(game, pid, tile, builder) {
  var imp = improvementForTile(game, pid, tile);
  if (!imp) return -Infinity;
  var y = tileYieldsOf(game, tile);
  var score = yieldTotal(y) * 3 + resourceValue(tile) * 1.2;
  // 城市正在工作的地塊優先；人口多的城市優先。
  var city = tile.cityId ? allCities(game).filter(function (c) {
    return c.id === tile.cityId;
  })[0] : null;
  if (city) score += num(city.pop, 1) * 0.8;
  if (tile.worked || tile.isWorked) score += 10;
  score -= hexDist(game, builder.q, builder.r, tile.q, tile.r) * 1.5;
  score -= dangerAt(game, pid, tile.q, tile.r) * 0.25;
  if (isStrategic(tile)) score += 9;
  if (isLuxury(tile)) score += 8;
  return score;
}
function aiBuilders(game, pid, needs) {
  var actions = [];
  var builders = myUnits(game, pid).filter(function (u) {
    var t = unitTypeId(u);
    return t === 'builder' || t === 'worker';
  });
  builders.forEach(function (builder) {
    if (unitMoves(builder) <= 0) return;
    if (isNum(builder.charges) && builder.charges <= 0) return;
    var danger = dangerAt(game, pid, builder.q, builder.r);
    if (danger > 40) { retreatToHeal(game, builder); return; }
    // 候選：自家領土內未改良地塊。
    var candidates = [];
    myCities(game, pid).forEach(function (city) {
      tilesWithin(game, city.q, city.r, 3, false).forEach(function (t) {
        if (isOwnedBy(t, pid) || t.cityId === city.id) candidates.push(t);
      });
    });
    if (!candidates.length) {
      candidates = allTiles(game).filter(function (t) { return isOwnedBy(t, pid); });
    }
    var scored = candidates.map(function (t) {
      return { tile: t, score: scoreImprovementTile(game, pid, t, builder) };
    }).filter(function (s) { return s.score > -Infinity; });
    if (!scored.length) {
      // 無事可做：回最近城市待命。
      var city2 = nearestFriendlyCity(game, builder);
      if (city2 && distTo(game, builder, city2) > 1) {
        stepToward(game, builder, city2.q, city2.r, { allowForeign: true });
      }
      return;
    }
    var best = maxBy(scored, function (s) { return s.score; });
    var target = best.tile;
    if (builder.q === target.q && builder.r === target.r) {
      var imp = improvementForTile(game, pid, target);
      var ok = callApi('buildImprovement', [game, builder.id, imp], null);
      if (ok === null) ok = callApi('buildImprovement', [game, pid, builder.id, imp], null);
      if (ok !== false && ok !== null) {
        log(game, pid, '建造者在（' + target.q + ',' + target.r + '）興建 ' + imp + '。');
        actions.push({ unit: builder.id, action: 'improve', improvement: imp });
      }
      return;
    }
    if (stepToward(game, builder, target.q, target.r, { allowForeign: true })) {
      builder.aiAction = 'improve-move';
      actions.push({ unit: builder.id, action: 'move' });
    }
  });
  return actions;
}

/* ============================================================
 * 探索：霧區尋向
 * ============================================================ */

civ.aiExplore = function (game, unit) {
  if (!unit || unitMoves(unit) <= 0) return false;
  var pid = unit.owner;
  var cls = unitClass(unit);
  var radius = cls === 'naval' ? 14 : 11;
  var tiles = tilesWithin(game, unit.q, unit.r, radius, false);
  var scored = [];
  tiles.forEach(function (t) {
    if (cls === 'naval' && !isWater(t)) return;
    if (cls !== 'naval' && isWater(t) && !unit.canEmbark) return;
    if (isMountain(t)) return;
    var unexplored = 0;
    neighbors(game, t.q, t.r).forEach(function (n) {
      if (!isExplored(game, pid, n.q, n.r)) unexplored++;
    });
    if (!isExplored(game, pid, t.q, t.r)) unexplored += 3;
    if (unexplored === 0) return;
    var d = hexDist(game, unit.q, unit.r, t.q, t.r);
    var score = unexplored * 6 - d * 1.4;
    if (t.resource) score += 4;
    if (t.naturalWonder || t.wonder) score += 12;
    if (t.goodyHut || t.tribalVillage) score += 14;
    score -= dangerAt(game, pid, t.q, t.r) * 0.3;
    scored.push({ q: t.q, r: t.r, score: score });
  });
  if (!scored.length) {
    // 周邊已探索：朝地圖邊緣/未探索方向隨機遠行。
    var map = obj(game.map);
    var w = num(map.w, 40), h = num(map.h, 28);
    var targets = [
      { q: 1, r: unit.r }, { q: w - 2, r: unit.r },
      { q: unit.q, r: 1 }, { q: unit.q, r: h - 2 }
    ];
    var far = maxBy(targets, function (t) {
      return hexDist(game, unit.q, unit.r, t.q, t.r);
    });
    if (far) return stepToward(game, unit, far.q, far.r, { allowForeign: true });
    return false;
  }
  scored = sortDesc(scored, function (s) { return s.score; });
  var picked = pickTopK(game, scored, 4, 0.4);
  unit.aiAction = 'explore';
  return stepToward(game, unit, picked.q, picked.r,
    { allowForeign: true, allowSidestep: true });
};

/* ============================================================
 * 軍事 AI：威脅評估、軍團編成、戰爭目標
 * ============================================================ */

civ.assessThreats = function (game, pid) {
  var cities = myCities(game, pid);
  var byCity = {};
  var totalThreat = 0;
  var navalThreat = 0;
  var invaders = [];
  cities.forEach(function (c) { byCity[c.id] = 0; });
  allUnits(game).forEach(function (u) {
    if (u.owner === pid || !isMilitary(u)) return;
    var owner = getPlayer(game, u.owner);
    var hostile = atWar(game, pid, u.owner) || (owner && owner.isBarbarian);
    if (!hostile) return;
    var str = unitStrength(u);
    var nearest = null, nearestDist = Infinity;
    cities.forEach(function (c) {
      var d = distTo(game, u, c);
      if (d < nearestDist) { nearestDist = d; nearest = c; }
    });
    if (nearest && nearestDist <= 6) {
      var threat = str * (1 - nearestDist * 0.12);
      byCity[nearest.id] += threat;
      totalThreat += threat;
      invaders.push({ unit: u, dist: nearestDist, city: nearest, strength: str });
    }
    if (unitClass(u) === 'naval' && nearestDist <= 8) navalThreat += str;
  });
  // 邊境集結（未宣戰但軍力壓境）也計入警戒。
  var borderBuildup = {};
  allPlayers(game).forEach(function (p) {
    if (p.id === pid || p.isCityState || p.isBarbarian || !isAlivePlayer(p)) return;
    if (atWar(game, pid, p.id)) return;
    var near = 0;
    myUnits(game, p.id).filter(isMilitary).forEach(function (u) {
      var d = Math.min.apply(null, [99].concat(cities.map(function (c) {
        return distTo(game, u, c);
      })));
      if (d <= 4) near += unitStrength(u);
    });
    if (near > 0) borderBuildup[p.id] = near;
  });
  var mostThreatened = null, maxThreat = 0;
  cities.forEach(function (c) {
    if (byCity[c.id] > maxThreat) { maxThreat = byCity[c.id]; mostThreatened = c; }
  });
  return {
    byCity: byCity, totalThreat: round2(totalThreat),
    navalThreat: round2(navalThreat), invaders: invaders,
    borderBuildup: borderBuildup,
    mostThreatenedCity: mostThreatened, maxCityThreat: round2(maxThreat)
  };
};

// 各時代理想軍種比例（供生產與編成參考）。
var ARMY_COMPOSITION = [
  { melee: 0.45, ranged: 0.35, cavalry: 0.1, siege: 0.0, naval: 0.1, air: 0 },
  { melee: 0.4, ranged: 0.3, cavalry: 0.15, siege: 0.05, naval: 0.1, air: 0 },
  { melee: 0.35, ranged: 0.25, cavalry: 0.2, siege: 0.1, naval: 0.1, air: 0 },
  { melee: 0.35, ranged: 0.2, cavalry: 0.2, siege: 0.15, naval: 0.1, air: 0 },
  { melee: 0.35, ranged: 0.2, cavalry: 0.2, siege: 0.15, naval: 0.1, air: 0 },
  { melee: 0.3, ranged: 0.2, cavalry: 0.2, siege: 0.15, naval: 0.1, air: 0.05 },
  { melee: 0.3, ranged: 0.15, cavalry: 0.2, siege: 0.15, naval: 0.1, air: 0.1 },
  { melee: 0.28, ranged: 0.15, cavalry: 0.2, siege: 0.15, naval: 0.1, air: 0.12 },
  { melee: 0.3, ranged: 0.12, cavalry: 0.2, siege: 0.15, naval: 0.1, air: 0.13 }
];
function armyCompositionGap(game, pid) {
  var player = getPlayer(game, pid);
  var era = playerEra(game, player);
  var target = ARMY_COMPOSITION[clamp(era, 0, 8)];
  var units = myUnits(game, pid).filter(isMilitary);
  var counts = { melee: 0, ranged: 0, cavalry: 0, siege: 0, naval: 0, air: 0 };
  units.forEach(function (u) {
    var cls = unitClass(u);
    if (counts[cls] !== undefined) counts[cls]++;
  });
  var total = Math.max(1, units.length);
  var gap = {};
  keysOf(target).forEach(function (cls) {
    gap[cls] = round2(target[cls] - counts[cls] / total);
  });
  return { era: era, target: target, counts: counts, gap: gap, total: units.length };
}

civ.aiFormArmies = function (game, pid) {
  var units = myUnits(game, pid).filter(function (u) {
    return isMilitary(u) || unitClass(u) === 'support';
  });
  var threats = civ.assessThreats(game, pid);
  var enemies = warEnemies(game, pid);
  var armies = { attack: [], defense: [], explore: [], naval: [] };
  var scouts = myUnits(game, pid).filter(function (u) {
    return unitClass(u) === 'scout';
  });
  armies.explore = scouts;
  var land = units.filter(function (u) {
    return unitClass(u) !== 'naval' && unitClass(u) !== 'air';
  });
  armies.naval = units.filter(function (u) {
    return unitClass(u) === 'naval' || unitClass(u) === 'air';
  });
  // 護送中的單位不參與編組。
  land = land.filter(function (u) { return !u.aiEscortFor; });

  var defenseNeed = threats.totalThreat > 30 || enemies.length > 0;
  // 每座受威脅/邊境城市至少一名駐軍。
  var garrisonCities = myCities(game, pid).filter(function (c) {
    return (threats.byCity[c.id] || 0) > 20 || borderCity(game, c);
  });
  var assigned = {};
  garrisonCities.forEach(function (city) {
    var candidates = land.filter(function (u) { return !assigned[u.id]; });
    if (!candidates.length) return;
    var best = minBy(candidates, function (u) { return distTo(game, u, city); });
    if (best) {
      assigned[best.id] = true;
      best.aiArmy = 'defense';
      best.aiGarrisonCity = city.id;
      armies.defense.push(best);
    }
  });
  land.forEach(function (u) {
    if (assigned[u.id]) return;
    if (defenseNeed && armies.defense.length < land.length * 0.4 &&
        num(u.hp, 100) < 70) {
      u.aiArmy = 'defense';
      armies.defense.push(u);
    } else {
      u.aiArmy = 'attack';
      u.aiGarrisonCity = null;
      armies.attack.push(u);
    }
  });
  armies.naval.forEach(function (u) { u.aiArmy = 'naval'; });
  scouts.forEach(function (u) { u.aiArmy = 'explore'; });
  return armies;
};

civ.aiWarTarget = function (game, pid) {
  var player = getPlayer(game, pid);
  var w = civ.aiPersonalityWeights(player, game);
  var myArmy = armyStrengthOf(game, pid);
  var myCitiesList = myCities(game, pid);
  var candidates = majorPlayers(game).filter(function (p) {
    return p.id !== pid && !atWar(game, pid, p.id);
  });
  // 城邦僅在宗主權競爭激烈且性格侵略時列入。
  if (w.aggression > 1.1) {
    candidates = candidates.concat(cityStates(game).filter(function (cs) {
      return cs.suzerain !== pid && cs.suzerainId !== pid && !atWar(game, pid, cs.id);
    }));
  }
  var scored = candidates.map(function (target) {
    var theirArmy = armyStrengthOf(game, target.id);
    var theirCities = myCities(game, target.id);
    var nearestDist = Infinity;
    theirCities.forEach(function (tc) {
      myCitiesList.forEach(function (mc) {
        nearestDist = Math.min(nearestDist, distTo(game, mc, tc));
      });
    });
    var attitude = attitudeOf(game, pid, target.id);
    var grievances = grievancesOf(game, pid, target.id);
    var rel = relationOf(player, target.id);
    var score = 0;
    // 軍力優勢是宣戰前提。
    var ratio = myArmy / Math.max(1, theirArmy);
    score += (ratio - 1) * 55;
    // 距離：接壤鄰國優先，太遠打不到。
    if (nearestDist <= 6) score += 22;
    else if (nearestDist <= 10) score += 12;
    else if (nearestDist <= 16) score += 2;
    else score -= (nearestDist - 16) * 2.5;
    // 弱小目標：城市少、首都近。
    score += Math.max(0, 6 - theirCities.length) * 5;
    var theirCapital = capitalOf(game, target.id);
    if (theirCapital && myCitiesList.length) {
      var capDist = Math.min.apply(null, myCitiesList.map(function (mc) {
        return distTo(game, mc, theirCapital);
      }));
      if (capDist <= 10) score += 14;
      else if (capDist <= 16) score += 6;
    }
    // 關係與積怨。
    score += grievances * 0.8;
    score -= attitude * 0.35;
    if (rel.friendship || rel.alliance || rel.declaredFriend) score -= 70;
    if (rel.denounced) score += 16;
    // 議程：討厭的對象更容易開戰。
    var agendaId = str(player && (player.agendaId || player.agenda)).toLowerCase();
    if (agendaId === 'world_conquest') score += 12;
    if (agendaId === 'backstabber' && theirArmy < myArmy * 0.7) score += 18;
    if (agendaId === 'liberation' && num(rel.warmongerScore) > 30) score += 14;
    if (agendaId === 'city_state_patron' && target.isCityState) score -= 50;
    if (agendaId === 'religious_unity' && target.religionId &&
        player && player.religionId && target.religionId !== player.religionId) score += 14;
    // 對方正與他人交戰：趁火打劫。
    if (warEnemies(game, target.id).length) score += 12;
    // 勝利路線：征服型主動找仗打，領先者是威脅需遏制。
    var path = player && player.aiVictoryPath;
    if (path === 'domination') score += 16;
    var theirStats = empireStats(game, target.id);
    if (theirStats.techs > countKnown(player && player.techs) + 4) score += 8;
    if (theirStats.cities >= 10) score += 6;
    score *= 0.5 + w.aggression * 0.6;
    return {
      player: target, pid: target.id, score: round2(score),
      armyRatio: round2(ratio), distance: nearestDist,
      attitude: attitude, grievances: grievances
    };
  });
  scored = sortDesc(scored, function (s) { return s.score; });
  return scored.length ? scored[0] : null;
};

// 選定進攻目標城市：弱、近、首都優先。
function chooseAttackCity(game, pid, enemyPid, fromUnit) {
  var cities = myCities(game, enemyPid);
  if (!cities.length) return null;
  var myCitiesList = myCities(game, pid);
  var scored = cities.map(function (c) {
    var nearestMine = myCitiesList.length
      ? Math.min.apply(null, myCitiesList.map(function (mc) { return distTo(game, mc, c); }))
      : 20;
    var fromDist = fromUnit ? distTo(game, fromUnit, c) : nearestMine;
    var score = 100 - nearestMine * 3 - fromDist * 1.2;
    score -= cityStrength(c) * 0.7;
    score -= cityHp(c) / cityMaxHp(c) * 18;
    if (c.isCapital || c.capital) score += 26;
    score += num(c.pop, 1) * 1.5;
    // 周邊我軍已集結者優先（順勢而為）。
    var friendlyNear = myUnits(game, pid).filter(function (u) {
      return isMilitary(u) && distTo(game, u, c) <= 4;
    }).length;
    score += friendlyNear * 6;
    return { city: c, score: score };
  });
  var best = maxBy(scored, function (s) { return s.score; });
  return best ? best.city : null;
}
function currentWarTargetCity(game, pid) {
  var enemies = warEnemies(game, pid).filter(function (p) { return !p.isBarbarian; });
  if (!enemies.length) return null;
  var best = null, bestScore = -Infinity;
  enemies.forEach(function (e) {
    var city = chooseAttackCity(game, pid, e.id, null);
    if (!city) return;
    var score = 100 - cityStrength(city) + (city.isCapital ? 30 : 0);
    if (score > bestScore) { bestScore = score; best = city; }
  });
  return best;
}

/* ============================================================
 * 戰鬥輔助：目標選擇、集火、掠奪
 * ============================================================ */

function combatPreviewOf(game, attacker, defender) {
  if (hasApi('combatPreview')) {
    var r = callApi('combatPreview', [game, attacker.id, defender.id], null);
    if (!r) r = callApi('combatPreview', [game, attacker, defender], null);
    if (r && typeof r === 'object') return r;
  }
  var atk = unitStrength(attacker);
  var def = defender && defender.pop !== undefined && defender.owner !== undefined &&
    !defender.type ? cityStrength(defender) : unitStrength(defender);
  var diff = atk - def;
  return {
    attackerDamage: clamp(30 + diff * 1.6, 4, 90),
    defenderDamage: clamp(30 - diff * 1.6, 4, 90),
    attackerWinChance: clamp01(0.5 + diff * 0.03)
  };
}
function attackTarget(game, unit, target) {
  if (!hasApi('attack')) return false;
  var targetId = target && target.id;
  var ok = callApi('attack', [game, unit.id, targetId], null);
  if (ok === null && target && isNum(target.q)) {
    ok = callApi('attack', [game, unit.id, target.q, target.r], null);
  }
  if (ok !== false && ok !== null) {
    unit.aiAction = 'attack';
    log(game, unit.owner, unitName(unit) + '攻擊（' + target.q + ',' + target.r + '）的目標。');
    return true;
  }
  return false;
}
function enemiesInRange(game, unit) {
  var range = unitRange(unit);
  var cls = unitClass(unit);
  var targets = [];
  allUnits(game).forEach(function (u) {
    if (u.owner === unit.owner || num(u.hp, 100) <= 0) return;
    var owner = getPlayer(game, u.owner);
    if (!atWar(game, unit.owner, u.owner) && !(owner && owner.isBarbarian)) return;
    var d = distTo(game, unit, u);
    if (d <= range && d >= 1) targets.push({ kind: 'unit', ref: u, dist: d });
    if (d === 0 && cls !== 'ranged') targets.push({ kind: 'unit', ref: u, dist: 0 });
  });
  enemyCities(game, unit.owner).forEach(function (c) {
    if (!atWar(game, unit.owner, c.owner)) return;
    var d = distTo(game, unit, c);
    if (d <= range && d >= 1) targets.push({ kind: 'city', ref: c, dist: d });
  });
  return targets;
}
// 集火：優先可擊殺者，其次低血量、高威脅（攻城/遠程）、平民（俘虜）。
function pickCombatTarget(game, unit, targets) {
  if (!targets.length) return null;
  var cls = unitClass(unit);
  var scored = targets.map(function (t) {
    var ref = t.ref;
    var hp = t.kind === 'city' ? cityHp(ref) : num(ref.hp, 100);
    var preview = combatPreviewOf(game, unit, ref);
    var dmg = num(preview.defenderDamage, 30);
    var score = 0;
    if (dmg >= hp) score += 80;                 // 可擊殺
    score += (100 - hp) * 0.55;                  // 集火殘血
    if (t.kind === 'unit') {
      var tcls = unitClass(ref);
      if (tcls === 'siege') score += 26;
      if (tcls === 'ranged') score += 18;
      if (tcls === 'civilian') score += 34;       // 俘虜開拓者/建造者
      if (tcls === 'religious') score += 12;
      score += unitStrength(ref) * 0.25;
    } else {
      score += cls === 'siege' ? 42 : 14;        // 攻城單位打城
      if (hp < cityMaxHp(ref) * 0.35) score += 30;
    }
    // 自身可能陣亡的攻擊降權（除非能擊殺）。
    if (num(preview.attackerDamage) >= num(unit.hp, 100) && dmg < hp) score -= 55;
    score -= t.dist * 2;
    return { target: t, score: score, preview: preview };
  });
  var best = maxBy(scored, function (s) { return s.score; });
  return best ? best.target : null;
}
function tryAttack(game, unit) {
  var targets = enemiesInRange(game, unit);
  if (!targets.length) return false;
  var picked = pickCombatTarget(game, unit, targets);
  if (!picked) return false;
  return attackTarget(game, unit, picked.ref);
}
function pillageValue(game, unit) {
  var tile = tileAt(game, unit.q, unit.r);
  if (!tile) return 0;
  var owner = tileOwner(tile);
  if (owner === null || owner === unit.owner) return 0;
  if (!atWar(game, unit.owner, owner)) return 0;
  var value = 0;
  if (tile.improvement) value += 30;
  if (tile.district) value += 45;
  if (tile.resource) value += 12;
  return value;
}
function tryPillage(game, unit) {
  if (pillageValue(game, unit) < 30) return false;
  // 血量低時掠奪回血價值更高；滿血且能攻擊時不掠奪。
  if (num(unit.hp, 100) > 75 && enemiesInRange(game, unit).length) return false;
  var ok = callApi('pillage', [game, unit.id], null);
  if (ok !== false && ok !== null) {
    unit.aiAction = 'pillage';
    log(game, unit.owner, unitName(unit) + '掠奪了（' + unit.q + ',' + unit.r + '）。');
    return true;
  }
  return false;
}
function nearestEnemyUnit(game, unit, maxDist) {
  var best = null, bestDist = Infinity;
  allUnits(game).forEach(function (u) {
    if (u.owner === unit.owner || num(u.hp, 100) <= 0) return;
    var owner = getPlayer(game, u.owner);
    if (!atWar(game, unit.owner, u.owner) && !(owner && owner.isBarbarian)) return;
    var d = distTo(game, unit, u);
    if (d < bestDist && d <= (maxDist || 99)) { bestDist = d; best = u; }
  });
  return best ? { unit: best, dist: bestDist } : null;
}

/* ============================================================
 * 單位行動決策樹（依兵種）
 * ============================================================ */

function woundedThreshold(game, unit) {
  var cls = unitClass(unit);
  var player = getPlayer(game, unit.owner);
  var w = civ.aiPersonalityWeights(player, game);
  var base = { melee: 32, ranged: 45, cavalry: 40, siege: 50, naval: 40, air: 55, scout: 45 };
  var t = num(base[cls], 40);
  t -= (w.aggression - 0.5) * 14; // 侵略型更敢拚
  return clamp(t, 15, 70);
}
function siegePosition(game, unit, targetCity) {
  // 遠程/攻城站位：射程內、防禦地形、與敵軍保持距離、近戰在前方。
  var range = unitRange(unit);
  var candidates = tilesWithin(game, targetCity.q, targetCity.r, range, false)
    .filter(function (t) {
      return unitCanEnter(game, unit, t) &&
        hexDist(game, t.q, t.r, targetCity.q, targetCity.r) <= range &&
        hexDist(game, t.q, t.r, targetCity.q, targetCity.r) >= 1;
    });
  if (!candidates.length) return null;
  return maxBy(candidates, function (t) {
    var score = defensibility(game, t.q, t.r) * 2;
    score -= dangerAt(game, unit.owner, t.q, t.r) * 0.35;
    score -= hexDist(game, unit.q, unit.r, t.q, t.r) * 2.5;
    // 與友軍近戰相鄰受保護。
    var friendlyMelee = myUnits(game, unit.owner).filter(function (u) {
      return u !== unit && unitClass(u) === 'melee' &&
        hexDist(game, t.q, t.r, u.q, u.r) <= 1;
    }).length;
    score += friendlyMelee * 7;
    if (isOwnedBy(t, unit.owner)) score += 4;
    return score;
  });
}
function meleeScreenPosition(game, unit, targetCity) {
  // 近戰貼城包圍：相鄰格、防禦地形、分散站位避免擠同一格。
  var candidates = neighbors(game, targetCity.q, targetCity.r).filter(function (t) {
    return unitCanEnter(game, unit, t);
  });
  if (!candidates.length) return null;
  return maxBy(candidates, function (t) {
    var score = defensibility(game, t.q, t.r) * 2.2;
    score -= hexDist(game, unit.q, unit.r, t.q, t.r) * 2;
    var crowded = myUnits(game, unit.owner).filter(function (u) {
      return u !== unit && u.q === t.q && u.r === t.r;
    }).length;
    score -= crowded * 16;
    score -= dangerAt(game, unit.owner, t.q, t.r) * 0.15;
    return score;
  });
}

function aiMeleeAction(game, unit, ctx) {
  if (tryPillage(game, unit)) return 'pillage';
  if (tryAttack(game, unit)) return 'attack';
  if (ctx.targetCity) {
    var pos = meleeScreenPosition(game, unit, ctx.targetCity);
    if (pos && (pos.q !== unit.q || pos.r !== unit.r)) {
      if (stepToward(game, unit, pos.q, pos.r, { allowForeign: true })) return 'advance';
    }
    if (stepToward(game, unit, ctx.targetCity.q, ctx.targetCity.r, { allowForeign: true })) {
      return 'advance';
    }
  }
  var enemy = nearestEnemyUnit(game, unit, 6);
  if (enemy && stepToward(game, unit, enemy.unit.q, enemy.unit.r, { allowForeign: true })) {
    return 'chase';
  }
  return aiIdleMilitary(game, unit, ctx);
}
function aiRangedAction(game, unit, ctx) {
  // 敵軍貼身時先拉開距離再射擊（風箏）。
  var adjacentEnemy = nearestEnemyUnit(game, unit, 1);
  if (adjacentEnemy && num(unit.hp, 100) < 70) {
    if (moveAwayFrom(game, unit, adjacentEnemy.unit.q, adjacentEnemy.unit.r)) {
      if (tryAttack(game, unit)) return 'kite-attack';
      return 'kite';
    }
  }
  if (tryAttack(game, unit)) return 'attack';
  if (ctx.targetCity) {
    var pos = siegePosition(game, unit, ctx.targetCity);
    if (pos && (pos.q !== unit.q || pos.r !== unit.r)) {
      if (stepToward(game, unit, pos.q, pos.r, { allowForeign: true })) {
        if (tryAttack(game, unit)) return 'advance-attack';
        return 'advance';
      }
    }
  }
  var enemy = nearestEnemyUnit(game, unit, 7);
  if (enemy) {
    var d = enemy.dist;
    if (d > unitRange(unit)) {
      if (stepToward(game, unit, enemy.unit.q, enemy.unit.r, { allowForeign: true })) {
        if (tryAttack(game, unit)) return 'advance-attack';
        return 'advance';
      }
    }
  }
  return aiIdleMilitary(game, unit, ctx);
}
function aiCavalryAction(game, unit, ctx) {
  // 騎兵：繞後打殘血/攻城/平民，打完利用移動力脫離。
  var targets = enemiesInRange(game, unit);
  var juicy = targets.filter(function (t) {
    return t.kind === 'unit' &&
      (num(t.ref.hp, 100) < 55 || unitClass(t.ref) === 'siege' ||
        unitClass(t.ref) === 'civilian' || unitClass(t.ref) === 'ranged');
  });
  if (juicy.length) {
    var picked = pickCombatTarget(game, unit, juicy);
    if (picked && attackTarget(game, unit, picked.ref)) {
      if (unitMoves(unit) > 0 && num(unit.hp, 100) < 65) {
        var threat = nearestEnemyUnit(game, unit, 2);
        if (threat) moveAwayFrom(game, unit, threat.unit.q, threat.unit.r);
      }
      return 'raid';
    }
  }
  if (tryPillage(game, unit)) return 'pillage';
  if (tryAttack(game, unit)) return 'attack';
  // 深入敵境掠奪改良設施。
  if (ctx.atWar) {
    var pillageTiles = tilesWithin(game, unit.q, unit.r, 5, false).filter(function (t) {
      var owner = tileOwner(t);
      return owner !== null && owner !== unit.owner &&
        atWar(game, unit.owner, owner) && (t.improvement || t.district);
    });
    if (pillageTiles.length) {
      var bestTile = minBy(pillageTiles, function (t) {
        return hexDist(game, unit.q, unit.r, t.q, t.r);
      });
      if (stepToward(game, unit, bestTile.q, bestTile.r, { allowForeign: true })) {
        if (tryPillage(game, unit)) return 'pillage';
        return 'raid-move';
      }
    }
  }
  if (ctx.targetCity &&
      stepToward(game, unit, ctx.targetCity.q, ctx.targetCity.r, { allowForeign: true })) {
    return 'advance';
  }
  var enemy = nearestEnemyUnit(game, unit, 8);
  if (enemy && stepToward(game, unit, enemy.unit.q, enemy.unit.r, { allowForeign: true })) {
    return 'chase';
  }
  return aiIdleMilitary(game, unit, ctx);
}
function aiSiegeAction(game, unit, ctx) {
  // 攻城：只打城與區域，站位在射程邊緣，近戰護衛。
  var cityTargets = enemiesInRange(game, unit).filter(function (t) {
    return t.kind === 'city';
  });
  if (cityTargets.length) {
    var picked = pickCombatTarget(game, unit, cityTargets);
    if (picked && attackTarget(game, unit, picked.ref)) return 'bombard';
  }
  if (ctx.targetCity) {
    var pos = siegePosition(game, unit, ctx.targetCity);
    if (pos && (pos.q !== unit.q || pos.r !== unit.r)) {
      if (stepToward(game, unit, pos.q, pos.r, { allowForeign: true })) return 'advance';
    }
    if (stepToward(game, unit, ctx.targetCity.q, ctx.targetCity.r, { allowForeign: true })) {
      return 'advance';
    }
  }
  // 無目標城市時跟隨主力近戰。
  var melee = myUnits(game, unit.owner).filter(function (u) {
    return unitClass(u) === 'melee';
  });
  if (melee.length) {
    var lead = maxBy(melee, function (u) { return unitStrength(u); });
    if (distTo(game, unit, lead) > 2 &&
        stepToward(game, unit, lead.q, lead.r, { allowForeign: true })) {
      return 'follow';
    }
  }
  return aiIdleMilitary(game, unit, ctx);
}
function aiNavalAction(game, unit, ctx) {
  if (tryAttack(game, unit)) return 'attack';
  // 沿海敵城炮擊。
  var coastalEnemyCities = enemyCities(game, unit.owner).filter(function (c) {
    return atWar(game, unit.owner, c.owner) && isCoastal(game, c.q, c.r);
  });
  if (coastalEnemyCities.length) {
    var target = minBy(coastalEnemyCities, function (c) { return distTo(game, unit, c); });
    var pos = siegePosition(game, unit, target);
    if (pos && stepToward(game, unit, pos.q, pos.r, { allowForeign: true })) {
      if (tryAttack(game, unit)) return 'bombard';
      return 'advance';
    }
  }
  var enemy = nearestEnemyUnit(game, unit, 9);
  if (enemy && unitClass(enemy.unit) === 'naval' &&
      stepToward(game, unit, enemy.unit.q, enemy.unit.r, { allowForeign: true })) {
    return 'chase';
  }
  // 護航登船陸軍：跟隨最近的登船單位。
  var embarked = myUnits(game, unit.owner).filter(function (u) {
    return u.embarked && isMilitary(u);
  });
  if (embarked.length) {
    var escorted = minBy(embarked, function (u) { return distTo(game, unit, u); });
    if (distTo(game, unit, escorted) > 2 &&
        stepToward(game, unit, escorted.q, escorted.r, { allowForeign: true })) {
      return 'escort-fleet';
    }
  }
  // 和平時期巡邏/探索海域。
  if (civ.aiExplore(game, unit)) return 'patrol';
  return aiIdleMilitary(game, unit, ctx);
}
function aiAirAction(game, unit, ctx) {
  var targets = enemiesInRange(game, unit);
  if (targets.length) {
    // 空軍優先打殘血單位與城市防禦。
    var picked = pickCombatTarget(game, unit, targets);
    if (picked && attackTarget(game, unit, picked.ref)) return 'strike';
  }
  if (ctx.targetCity &&
      hexDist(game, unit.q, unit.r, ctx.targetCity.q, ctx.targetCity.r) <= unitRange(unit) + 4) {
    if (attackTarget(game, unit, ctx.targetCity)) return 'strike-city';
  }
  unit.aiAction = 'air-patrol';
  return 'patrol';
}
function aiReligiousUnitAction(game, unit, ctx) {
  var pid = unit.owner;
  var player = getPlayer(game, pid);
  if (!player || !player.religionId) {
    var cap = capitalOf(game, pid);
    if (cap && distTo(game, unit, cap) > 1) stepToward(game, unit, cap.q, cap.r, { allowForeign: true });
    return 'return';
  }
  // 目標城市：未信我教、人口多、距離近；使徒優先外國首都。
  var type = unitTypeId(unit);
  var allC = allCities(game).filter(function (c) {
    return c.religionId !== player.religionId && c.majorityReligion !== player.religionId;
  });
  if (!allC.length) return 'idle';
  var scored = allC.map(function (c) {
    var score = num(c.pop, 1) * 4 - distTo(game, unit, c) * 2.2;
    if (c.owner !== pid) score += 18;
    if (c.isCapital) score += type === 'apostle' ? 22 : 8;
    if (!c.religionId && !c.majorityReligion) score += 12; // 無宗教城市易傳
    score -= dangerAt(game, pid, c.q, c.r) * 0.3;
    return { city: c, score: score };
  });
  var best = maxBy(scored, function (s) { return s.score; });
  if (!best) return 'idle';
  var targetCity = best.city;
  if (distTo(game, unit, targetCity) <= 1) {
    var ok = callApi('spreadReligion', [game, pid, unit.id, targetCity.id], null);
    if (ok === null) ok = callApi('spreadReligion', [game, unit.id, targetCity.id], null);
    if (ok !== false && ok !== null) {
      log(game, pid, unitName(unit) + '在「' + str(targetCity.name, '城市') + '」傳教。');
      return 'spread';
    }
  }
  if (stepToward(game, unit, targetCity.q, targetCity.r, { allowForeign: true })) {
    return 'mission-move';
  }
  return 'idle';
}
function aiScoutAction(game, unit, ctx) {
  // 斥候避戰探索；發現蠻族營地/村莊回報（記錄於玩家情報）。
  var enemy = nearestEnemyUnit(game, unit, 2);
  if (enemy && unitStrength(enemy.unit) > unitStrength(unit) * 1.4) {
    if (moveAwayFrom(game, unit, enemy.unit.q, enemy.unit.r)) return 'flee';
  }
  if (tryAttack(game, unit) && num(unit.hp, 100) > 70) return 'attack';
  if (civ.aiExplore(game, unit)) return 'explore';
  return aiIdleMilitary(game, unit, ctx);
}
function aiSupportAction(game, unit, ctx) {
  // 衝車/攻城塔貼身跟隨目標城市旁的近戰。
  if (ctx.targetCity) {
    if (stepToward(game, unit, ctx.targetCity.q, ctx.targetCity.r, { allowForeign: true })) {
      return 'advance';
    }
  }
  var melee = myUnits(game, unit.owner).filter(function (u) {
    return unitClass(u) === 'melee';
  });
  if (melee.length) {
    var lead = minBy(melee, function (u) { return distTo(game, unit, u); });
    if (distTo(game, unit, lead) > 1 &&
        stepToward(game, unit, lead.q, lead.r, { allowForeign: true })) {
      return 'follow';
    }
  }
  return 'idle';
}
function aiIdleMilitary(game, unit, ctx) {
  var pid = unit.owner;
  // 駐軍回防指定城市。
  if (unit.aiGarrisonCity) {
    var city = allCities(game).filter(function (c) {
      return c.id === unit.aiGarrisonCity;
    })[0];
    if (city) {
      if (distTo(game, unit, city) > 0) {
        if (stepToward(game, unit, city.q, city.r, { allowForeign: true })) return 'garrison-move';
      } else {
        unit.fortified = true;
        unit.aiAction = 'garrison';
        return 'garrison';
      }
    }
  }
  // 攔截入侵者。
  if (ctx.threats && ctx.threats.invaders.length) {
    var nearest = minBy(ctx.threats.invaders, function (inv) {
      return distTo(game, unit, inv.unit);
    });
    if (nearest && distTo(game, unit, nearest.unit) <= 7) {
      if (tryAttack(game, unit)) return 'intercept-attack';
      if (stepToward(game, unit, nearest.unit.q, nearest.unit.r, { allowForeign: true })) {
        if (tryAttack(game, unit)) return 'intercept-attack';
        return 'intercept';
      }
    }
  }
  // 和平時期：邊境巡邏或回城駐紮，斥候型探索。
  var player = getPlayer(game, pid);
  var w = civ.aiPersonalityWeights(player, game);
  if (!ctx.atWar && w.exploration > 1.1 && unitClass(unit) !== 'siege' &&
      rngChance(game, 0.35)) {
    if (civ.aiExplore(game, unit)) return 'patrol-explore';
  }
  var home = nearestFriendlyCity(game, unit);
  if (home && distTo(game, unit, home) > 2) {
    if (stepToward(game, unit, home.q, home.r, { allowForeign: true })) return 'return';
  }
  unit.fortified = true;
  unit.aiAction = 'fortify';
  return 'fortify';
}

civ.aiUnitAction = function (game, unit, ctx) {
  if (!game || !unit || num(unit.hp, 100) <= 0) return 'none';
  if (unitMoves(unit) <= 0) return 'no-moves';
  ctx = ctx || {};
  if (ctx.atWar === undefined) ctx.atWar = warEnemies(game, unit.owner).length > 0;
  if (!ctx.threats) ctx.threats = civ.assessThreats(game, unit.owner);
  if (ctx.targetCity === undefined) {
    ctx.targetCity = ctx.atWar ? currentWarTargetCity(game, unit.owner) : null;
  }
  var cls = unitClass(unit);
  var hp = num(unit.hp, 100);
  // 殘血撤退（攻城/遠程更早退；正在包圍殘血城市時近戰可拚）。
  if (isMilitary(unit) && hp < woundedThreshold(game, unit)) {
    var finishingCity = ctx.targetCity &&
      cityHp(ctx.targetCity) < cityMaxHp(ctx.targetCity) * 0.25 &&
      distTo(game, unit, ctx.targetCity) <= 1 && cls === 'melee';
    if (!finishingCity) {
      if (tryAttack(game, unit) && hp > 25 && cls === 'ranged') return 'attack';
      retreatToHeal(game, unit);
      return 'retreat';
    }
  }
  // 登船陸軍：朝目標海岸前進，避開敵艦。
  var tile = tileAt(game, unit.q, unit.r);
  if (tile && isWater(tile) && cls !== 'naval' && cls !== 'air') {
    return aiEmbarkedAction(game, unit, ctx);
  }
  switch (cls) {
    case 'melee': return aiMeleeAction(game, unit, ctx);
    case 'ranged': return aiRangedAction(game, unit, ctx);
    case 'cavalry': return aiCavalryAction(game, unit, ctx);
    case 'siege': return aiSiegeAction(game, unit, ctx);
    case 'naval': return aiNavalAction(game, unit, ctx);
    case 'air': return aiAirAction(game, unit, ctx);
    case 'religious': return aiReligiousUnitAction(game, unit, ctx);
    case 'scout': return aiScoutAction(game, unit, ctx);
    case 'support': return aiSupportAction(game, unit, ctx);
    case 'civilian': return 'civilian';
    default: return aiMeleeAction(game, unit, ctx);
  }
};

function aiEmbarkedAction(game, unit, ctx) {
  // 尋找目標城市附近可登陸格；無目標則回自家海岸。
  var destination = ctx.targetCity || nearestFriendlyCity(game, unit);
  if (!destination) return 'embarked-idle';
  var enemyShip = nearestEnemyUnit(game, unit, 3);
  if (enemyShip && unitClass(enemyShip.unit) === 'naval') {
    if (moveAwayFrom(game, unit, enemyShip.unit.q, enemyShip.unit.r)) return 'embarked-flee';
  }
  var landing = tilesWithin(game, destination.q, destination.r, 3, true)
    .filter(function (t) { return isLand(t) && isPassable(t); });
  if (landing.length) {
    var best = minBy(landing, function (t) {
      return hexDist(game, unit.q, unit.r, t.q, t.r) +
        dangerAt(game, unit.owner, t.q, t.r) * 0.05;
    });
    if (best && stepToward(game, unit, best.q, best.r, { allowForeign: true })) {
      return 'embarked-move';
    }
  }
  if (stepToward(game, unit, destination.q, destination.r, { allowForeign: true })) {
    return 'embarked-move';
  }
  return 'embarked-idle';
}

// 海軍入侵：陸軍集結登船、艦隊護航、目標沿海城市。
function aiNavalInvasion(game, pid, ctx) {
  if (!ctx.atWar || !ctx.targetCity) return [];
  var actions = [];
  var target = ctx.targetCity;
  var targetCoastal = isCoastal(game, target.q, target.r);
  var player = getPlayer(game, pid);
  var canEmbark = !!(player && player.canEmbark) ||
    myUnits(game, pid).some(function (u) { return u.canEmbark; });
  if (!targetCoastal || !canEmbark) return actions;
  var landArmy = myUnits(game, pid).filter(function (u) {
    return isMilitary(u) && unitClass(u) !== 'naval' && unitClass(u) !== 'air' &&
      u.aiArmy === 'attack';
  });
  var fleet = myUnits(game, pid).filter(function (u) { return unitClass(u) === 'naval'; });
  if (landArmy.length < 3 || fleet.length < 1) return actions;
  // 陸路可達且不遠時不冒險登船。
  var cap = capitalOf(game, pid);
  if (cap && hexDist(game, cap.q, cap.r, target.q, target.r) <= 12) return actions;
  landArmy.forEach(function (unit) {
    if (unitMoves(unit) <= 0) return;
    var tile = tileAt(game, unit.q, unit.r);
    if (tile && isWater(tile)) {
      actions.push({ unit: unit.id, action: aiEmbarkedAction(game, unit, ctx) });
    } else {
      // 先到自家沿海集結點再登船。
      var coastTiles = tilesWithin(game, unit.q, unit.r, 6, true).filter(function (t) {
        return isLand(t) && isCoastal(game, t.q, t.r);
      });
      if (coastTiles.length) {
        var rally = minBy(coastTiles, function (t) {
          return hexDist(game, t.q, t.r, target.q, target.r);
        });
        if (rally && (rally.q !== unit.q || rally.r !== unit.r)) {
          if (stepToward(game, unit, rally.q, rally.r, { allowForeign: true })) {
            actions.push({ unit: unit.id, action: 'rally-coast' });
            return;
          }
        }
        // 已在海岸：朝目標方向登船一步。
        var seaStep = neighbors(game, unit.q, unit.r).filter(isWater);
        if (seaStep.length) {
          var bestSea = minBy(seaStep, function (t) {
            return hexDist(game, t.q, t.r, target.q, target.r);
          });
          if (bestSea && moveUnitTo(game, unit, bestSea.q, bestSea.r)) {
            unit.embarked = true;
            actions.push({ unit: unit.id, action: 'embark' });
          }
        }
      }
    }
  });
  if (actions.length) {
    log(game, pid, '艦隊護航陸軍朝「' + str(target.name, '敵城') + '」發動海上入侵。');
  }
  return actions;
}

civ.aiMilitaryTurn = function (game, pid, needs) {
  needs = needs || empireNeeds(game, pid);
  var armies = civ.aiFormArmies(game, pid);
  var threats = needs.threats;
  var atWarNow = warEnemies(game, pid).length > 0;
  var targetCity = atWarNow ? currentWarTargetCity(game, pid) : null;
  var ctx = { threats: threats, atWar: atWarNow, targetCity: targetCity, armies: armies };
  var actions = [];

  // 海上入侵優先處理登船部隊，避免被一般邏輯拉回。
  var invasion = aiNavalInvasion(game, pid, ctx);
  var handled = {};
  invasion.forEach(function (a) { handled[a.unit] = true; actions.push(a); });

  // 行動順序：攻城/遠程先打、近戰收尾、騎兵機動、其餘跟進。
  var order = { siege: 0, ranged: 1, air: 2, naval: 3, melee: 4, cavalry: 5, support: 6, scout: 7, religious: 8 };
  var units = myUnits(game, pid).filter(function (u) {
    return !isCivilian(u) && !u.aiEscortFor && !handled[u.id];
  });
  units = sortAsc(units, function (u) { return num(order[unitClass(u)], 9); });
  units.forEach(function (unit) {
    try {
      var action = civ.aiUnitAction(game, unit, ctx);
      if (action && action !== 'none' && action !== 'no-moves') {
        actions.push({ unit: unit.id, action: action });
      }
    } catch (e) {
      // 單一單位失敗不影響其他單位。
    }
  });
  return { actions: actions, armies: armies, targetCity: targetCity };
};

/* ============================================================
 * 外交 AI
 * ============================================================ */

function agendaAttitudeModifier(game, pid, otherId) {
  var player = getPlayer(game, pid);
  var other = getPlayer(game, otherId);
  if (!player || !other) return 0;
  var agendaId = str(player.agendaId || player.agenda).toLowerCase();
  var me = empireStats(game, pid);
  var them = empireStats(game, otherId);
  var mod = 0;
  switch (agendaId) {
    case 'scientific_lead':
      mod += them.techs <= me.techs ? 8 : -12; break;
    case 'cultural_heritage':
      mod += them.yields.culture <= me.yields.culture ? 8 : -10; break;
    case 'religious_unity':
      if (player.religionId && other.religionId === player.religionId) mod += 16;
      else if (other.religionId) mod -= 14;
      break;
    case 'world_conquest':
      mod += them.army < me.army * 0.6 ? -6 : 4; break;
    case 'city_state_patron':
      if (other.isCityState) mod += 14;
      break;
    case 'wonder_builder':
      mod += them.wonders > me.wonders ? -12 : 5; break;
    case 'land_grab': case 'isolation': {
      var nearest = Infinity;
      myCities(game, pid).forEach(function (mc) {
        myCities(game, otherId).forEach(function (oc) {
          nearest = Math.min(nearest, distTo(game, mc, oc));
        });
      });
      mod += nearest <= 6 ? -16 : (nearest >= 14 ? 8 : 0);
      break;
    }
    case 'liberation': {
      var rel = relationOf(player, otherId);
      mod += num(rel.warmongerScore) > 30 ? -18 : 6;
      break;
    }
    case 'trade_empire':
      mod += relationOf(player, otherId).tradePartner ? 12 : 0; break;
    case 'great_people':
      mod += num(other.greatPeopleRecruited) > num(player.greatPeopleRecruited) ? -8 : 4;
      break;
    case 'naval_dominance':
      mod += them.encampment >= 0 && armyStrengthOf(game, otherId) > me.army ? -6 : 4;
      break;
    default:
      break;
  }
  return mod;
}
function effectiveAttitude(game, pid, otherId) {
  return attitudeOf(game, pid, otherId) + agendaAttitudeModifier(game, pid, otherId);
}

function aiDeclareWarDecision(game, pid, needs) {
  var player = getPlayer(game, pid);
  var w = civ.aiPersonalityWeights(player, game);
  if (needs.atWar && warEnemies(game, pid).filter(function (p) {
    return !p.isBarbarian;
  }).length >= 2) return null; // 避免多線作戰
  if (needs.stats.cities < 2 && num(game.turn) > 30) return null;
  if (needs.bankruptRisk) return null;
  var target = civ.aiWarTarget(game, pid);
  if (!target) return null;
  var threshold = 46 - w.aggression * 16;
  var path = player && player.aiVictoryPath;
  if (path === 'domination') threshold -= 12;
  if (path === 'culture' || path === 'diplomacy') threshold += 18;
  if (num(game.turn) < 25) threshold += 30; // 早期不輕啟戰端（蠻族除外）
  // 軍力門檻：至少 1.25 倍（征服型 1.05 倍）。
  var ratioNeeded = w.aggression > 1.3 ? 1.05 : 1.25;
  if (target.armyRatio < ratioNeeded) return null;
  if (target.score < threshold) return null;
  // 忠誠型不背刺盟友。
  var rel = relationOf(player, target.pid);
  if ((rel.friendship || rel.alliance) && w.loyalty > 0.4) return null;
  return target;
}

function aiPeaceDecision(game, pid, enemy) {
  var player = getPlayer(game, pid);
  var w = civ.aiPersonalityWeights(player, game);
  var score = warScoreOf(game, pid, enemy.id);
  var turns = turnsAtWar(game, pid, enemy.id);
  var myArmy = armyStrengthOf(game, pid);
  var theirArmy = armyStrengthOf(game, enemy.id);
  var weariness = num(player && player.warWeariness);
  var desire = 0;
  if (score < -20) desire += 40;
  else if (score < 0) desire += 18;
  if (turns > 30) desire += (turns - 30) * 0.8;
  if (weariness > 20) desire += weariness * 0.7;
  if (theirArmy > myArmy * 1.5) desire += 30;
  if (myCities(game, pid).length <= 1) desire += 25;
  // 佔盡優勢時不急著議和，要拿下城市/賠償。
  if (score > 40 && theirArmy < myArmy * 0.5) desire -= 45;
  desire -= w.aggression * 12;
  desire += w.diplomacy * 6;
  return { desire: round2(desire), warScore: score, turns: turns };
}

function aiDealProposals(game, pid, needs) {
  var proposals = [];
  if (!hasApi('proposeDeal')) return proposals;
  var player = getPlayer(game, pid);
  var w = civ.aiPersonalityWeights(player, game);
  var myResources = obj(player && player.resources);
  var luxuries = arr(myResources.luxuries || player && player.luxuries);
  var strategics = obj(myResources.strategics || player && player.strategics);
  var partners = majorPlayers(game).filter(function (p) {
    return p.id !== pid && !atWar(game, pid, p.id) &&
      effectiveAttitude(game, pid, p.id) > -25;
  });
  partners.forEach(function (partner) {
    var rel = relationOf(player, partner.id);
    if (rel.lastDealTurn && num(game.turn) - rel.lastDealTurn < 15) return;
    // 出售多餘奢侈品換金幣/回合。
    var surplus = luxuries.filter(function (lux) {
      var count = typeof lux === 'object' ? num(lux.count, 1) : 1;
      return count >= 2 || w.gold > 1.4;
    });
    if (surplus.length && num(partner.gold) > 80) {
      var lux = surplus[0];
      var luxId = typeof lux === 'object' ? (lux.id || lux.name) : lux;
      var deal = {
        type: 'trade', give: [{ kind: 'luxury', id: luxId }],
        receive: [{ kind: 'goldPerTurn', amount: 6 + Math.round(w.gold * 2) }],
        duration: 30
      };
      var ok = callApi('proposeDeal', [game, pid, partner.id, deal], null);
      if (ok !== false && ok !== null) {
        proposals.push({ partner: partner.id, deal: deal });
        log(game, pid, '向對手提議出售奢侈品「' + luxId + '」換取每回合金幣。');
        return;
      }
    }
    // 購買缺乏的戰略資源。
    var neededStrategic = ['iron', 'horses', 'niter', 'coal', 'oil'].filter(function (s) {
      return num(strategics[s]) <= 0;
    })[0];
    if (neededStrategic && num(player.gold) > 250 && needs.atWar) {
      var buyDeal = {
        type: 'trade',
        give: [{ kind: 'gold', amount: 120 }],
        receive: [{ kind: 'strategic', id: neededStrategic, amount: 20 }],
        duration: 30
      };
      var ok2 = callApi('proposeDeal', [game, pid, partner.id, buyDeal], null);
      if (ok2 !== false && ok2 !== null) {
        proposals.push({ partner: partner.id, deal: buyDeal });
        log(game, pid, '向對手購買戰略資源「' + neededStrategic + '」。');
        return;
      }
    }
    // 開放邊界：關係良好且探索/貿易需求高。
    if (!rel.openBorders && effectiveAttitude(game, pid, partner.id) > 18 &&
        (w.exploration > 1 || w.trade > 1.1)) {
      var borderDeal = {
        type: 'open_borders',
        give: [{ kind: 'openBorders' }],
        receive: [{ kind: 'openBorders' }],
        duration: 30
      };
      var ok3 = callApi('proposeDeal', [game, pid, partner.id, borderDeal], null);
      if (ok3 !== false && ok3 !== null) {
        proposals.push({ partner: partner.id, deal: borderDeal });
        log(game, pid, '提議互開邊界。');
      }
    }
  });
  return proposals;
}

function aiEnvoyAllocation(game, pid, needs) {
  var player = getPlayer(game, pid);
  var envoys = num(player && (player.envoysAvailable !== undefined
    ? player.envoysAvailable : player.envoys));
  if (envoys <= 0 || !hasApi('sendEnvoy')) return [];
  var w = civ.aiPersonalityWeights(player, game);
  var path = player && player.aiVictoryPath;
  var typeValue = {
    scientific: 8 * w.science, science: 8 * w.science,
    cultural: 8 * w.culture, culture: 8 * w.culture,
    religious: 8 * w.faith, faith: 8 * w.faith,
    trade: 8 * w.gold, commercial: 8 * w.gold,
    militaristic: 8 * w.military, military: 8 * w.military,
    industrial: 7 + w.gold * 2, production: 7
  };
  if (path === 'science') typeValue.scientific += 10;
  if (path === 'culture') typeValue.cultural += 10;
  if (path === 'religion') typeValue.religious += 10;
  if (path === 'domination') typeValue.militaristic += 10;
  if (path === 'diplomacy') {
    keysOf(typeValue).forEach(function (k) { typeValue[k] += 5; });
  }
  var scored = cityStates(game).map(function (cs) {
    var type = str(cs.cityStateType || cs.type).toLowerCase();
    var score = num(typeValue[type], 6);
    var myEnvoys = num(obj(cs.envoys)[pid]) ||
      num(relationOf(player, cs.id).envoys);
    var rivalBest = 0;
    var envoyMap = obj(cs.envoys);
    keysOf(envoyMap).forEach(function (k) {
      if (String(k) !== String(pid)) rivalBest = Math.max(rivalBest, num(envoyMap[k]));
    });
    // 宗主權門檻：差 1~2 名使者即可翻盤者最高優先。
    if (myEnvoys >= 3 && myEnvoys >= rivalBest) score += 6;      // 鞏固宗主
    else if (rivalBest - myEnvoys <= 2 && rivalBest >= 3) score += 18; // 搶宗主
    else if (myEnvoys === 0) score += 8;                          // 首名使者獎勵
    else if (myEnvoys === 2 || myEnvoys === 5) score += 7;        // 門檻獎勵
    // 距離近的城邦戰略價值高。
    var csCities = myCities(game, cs.id);
    var myC = myCities(game, pid);
    if (csCities.length && myC.length) {
      var d = Math.min.apply(null, csCities.map(function (cc) {
        return Math.min.apply(null, myC.map(function (mc) { return distTo(game, mc, cc); }));
      }));
      if (d <= 8) score += 5;
      else if (d > 20) score -= 4;
    }
    if (atWar(game, pid, cs.id)) score -= 60;
    return { cs: cs, score: round2(score), myEnvoys: myEnvoys };
  });
  scored = sortDesc(scored, function (s) { return s.score; });
  var sent = [];
  var remaining = envoys;
  for (var i = 0; i < scored.length && remaining > 0; i++) {
    var target = scored[i];
    if (target.score <= 0) break;
    // 外交型一次投入多名搶宗主，其餘分散。
    var invest = w.cityState > 1.3 ? Math.min(remaining, 3) : 1;
    for (var j = 0; j < invest && remaining > 0; j++) {
      var ok = callApi('sendEnvoy', [game, pid, target.cs.id], null);
      if (ok === false || ok === null) break;
      remaining--;
      sent.push(target.cs.id);
    }
    if (sent.length) {
      log(game, pid, '派遣使者至城邦（' + str(target.cs.name, '城邦') + '）。');
    }
  }
  return sent;
}

civ.aiDiplomacy = function (game, pid, needs) {
  needs = needs || empireNeeds(game, pid);
  var player = getPlayer(game, pid);
  var actions = [];
  if (!player || player.isCityState || player.isBarbarian) return actions;
  var w = civ.aiPersonalityWeights(player, game);

  // 1) 議和：戰況不利/厭戰時主動求和。
  warEnemies(game, pid).filter(function (p) { return !p.isBarbarian; })
    .forEach(function (enemy) {
      var peace = aiPeaceDecision(game, pid, enemy);
      if (peace.desire > 42 && hasApi('makePeace')) {
        var ok = callApi('makePeace', [game, pid, enemy.id], null);
        if (ok !== false && ok !== null) {
          log(game, pid, '戰況不利（戰爭分數 ' + peace.warScore + '），主動議和。');
          actions.push({ action: 'peace', target: enemy.id });
        }
      }
    });

  // 2) 宣戰：軍力優勢 + 弱小目標 + 積怨/議程。
  var warTarget = aiDeclareWarDecision(game, pid, needs);
  if (warTarget && hasApi('declareWar')) {
    var rel = relationOf(player, warTarget.pid);
    // 忠誠型先譴責再宣戰（降低好戰懲罰）。
    if (w.loyalty > 0.7 && !rel.denounced && hasApi('denounce')) {
      var denounced = callApi('denounce', [game, pid, warTarget.pid], null);
      if (denounced !== false && denounced !== null) {
        log(game, pid, '公開譴責對手，為宣戰鋪路。');
        actions.push({ action: 'denounce', target: warTarget.pid });
      }
    } else {
      var okWar = callApi('declareWar', [game, pid, warTarget.pid], null);
      if (okWar !== false && okWar !== null) {
        log(game, pid, '憑藉軍力優勢（' + warTarget.armyRatio + ' 倍）向對手宣戰！');
        actions.push({ action: 'declareWar', target: warTarget.pid });
      }
    }
  }

  // 3) 友誼/同盟/譴責。
  majorPlayers(game).filter(function (p) { return p.id !== pid; }).forEach(function (other) {
    if (atWar(game, pid, other.id)) return;
    var attitude = effectiveAttitude(game, pid, other.id);
    var rel2 = relationOf(player, other.id);
    if (attitude > 45 && !rel2.friendship && !rel2.alliance &&
        w.diplomacy > 0.7 && hasApi('declareFriendship')) {
      var okF = callApi('declareFriendship', [game, pid, other.id], null);
      if (okF !== false && okF !== null) {
        log(game, pid, '與對手宣告友誼。');
        actions.push({ action: 'friendship', target: other.id });
      }
    } else if (attitude > 70 && rel2.friendship && !rel2.alliance &&
        hasApi('formAlliance')) {
      var allianceType = player.aiVictoryPath === 'science' ? 'research'
        : player.aiVictoryPath === 'culture' ? 'cultural'
        : player.aiVictoryPath === 'religion' ? 'religious'
        : w.military > 1.3 ? 'military' : 'economic';
      var okA = callApi('formAlliance', [game, pid, other.id, allianceType], null);
      if (okA !== false && okA !== null) {
        log(game, pid, '與對手締結同盟（' + allianceType + '）。');
        actions.push({ action: 'alliance', target: other.id });
      }
    }
    if (attitude < -45 && !rel2.denounced && grievancesOf(game, pid, other.id) > 15 &&
        hasApi('denounce') && rngChance(game, 0.4)) {
      var okD = callApi('denounce', [game, pid, other.id], null);
      if (okD !== false && okD !== null) {
        log(game, pid, '譴責對手的行徑。');
        actions.push({ action: 'denounce', target: other.id });
      }
    }
    // 代表團/大使館：初次接觸後建立。
    if (!rel2.delegation && !rel2.embassy && attitude > -10 &&
        num(player.gold) > 60 && hasApi('sendDelegation')) {
      var okDel = callApi('sendDelegation', [game, pid, other.id], null);
      if (okDel !== false && okDel !== null) {
        actions.push({ action: 'delegation', target: other.id });
      }
    }
  });

  // 4) 交易提議與使者分配。
  aiDealProposals(game, pid, needs).forEach(function (p) {
    actions.push({ action: 'deal', target: p.partner });
  });
  aiEnvoyAllocation(game, pid, needs).forEach(function (csId) {
    actions.push({ action: 'envoy', target: csId });
  });
  return actions;
};

/* ============================================================
 * 經濟 AI：金幣/信仰花費、貿易路線、升級、購地、偉人
 * ============================================================ */

function purchaseWith(game, pid, cityId, itemId, currency) {
  if (!hasApi('purchaseItem')) return false;
  var ok = callApi('purchaseItem', [game, pid, cityId, itemId, currency], null);
  if (ok === null) ok = callApi('purchaseItem', [game, cityId, itemId, currency], null);
  return ok !== false && ok !== null;
}
function aiGoldSpending(game, pid, needs) {
  var player = getPlayer(game, pid);
  var actions = [];
  if (!player) return actions;
  var gold = num(player.gold);
  var reserve = needs.atWar ? 120 : 200;
  if (gold < reserve + 80) return actions;
  var w = civ.aiPersonalityWeights(player, game);

  // 優先序 1：受威脅城市買牆/單位。
  var threatened = needs.threats.mostThreatenedCity;
  if (threatened && needs.threats.maxCityThreat > 50 && gold > 300) {
    if (!cityHasBuilding(threatened, ['walls'])) {
      if (purchaseWith(game, pid, threatened.id, 'walls', 'gold')) {
        log(game, pid, '緊急為受威脅城市購買城牆。');
        actions.push({ action: 'buy', item: 'walls', city: threatened.id });
        return actions;
      }
    }
    var defender = needs.era >= 3 ? 'musketman' : needs.era >= 1 ? 'swordsman' : 'warrior';
    if (purchaseWith(game, pid, threatened.id, defender, 'gold')) {
      log(game, pid, '緊急購買守軍保衛城市。');
      actions.push({ action: 'buy', item: defender, city: threatened.id });
      return actions;
    }
  }
  // 優先序 2：開拓者（擴張期且買得起）。
  if (needs.stats.cities + needs.settlers < needs.targetCities &&
      gold > 520 && w.expansion > 0.8) {
    var richCity = maxBy(myCities(game, pid), function (c) { return num(c.pop, 1); });
    if (richCity && purchaseWith(game, pid, richCity.id, 'settler', 'gold')) {
      log(game, pid, '以金幣購買開拓者加速擴張。');
      actions.push({ action: 'buy', item: 'settler', city: richCity.id });
      return actions;
    }
  }
  // 優先序 3：建造者（改良落後時）。
  if (needs.builders < needs.stats.cities && gold > 340) {
    var cityB = myCities(game, pid)[0];
    if (cityB && purchaseWith(game, pid, cityB.id, 'builder', 'gold')) {
      actions.push({ action: 'buy', item: 'builder', city: cityB.id });
      return actions;
    }
  }
  // 優先序 4：專精城市補關鍵建築。
  var roleBuilding = {
    science: 'library', culture: 'amphitheater', faith: 'shrine',
    gold: 'market', production: 'workshop', military: 'barracks'
  };
  var cities = myCities(game, pid);
  for (var i = 0; i < cities.length && gold > reserve + 260; i++) {
    var city = cities[i];
    var role = civ.aiCityRole(game, city);
    var building = roleBuilding[role];
    if (building && !cityHasBuilding(city, [building])) {
      if (purchaseWith(game, pid, city.id, building, 'gold')) {
        log(game, pid, '為' + CITY_ROLES[role].name + '購買 ' + building + '。');
        actions.push({ action: 'buy', item: building, city: city.id });
        gold = num(player.gold);
      }
    }
  }
  // 優先序 5：軍力缺口大時買單位。
  if (needs.armyGap >= 3 && gold > reserve + 300) {
    var militaryCity = maxBy(cities, function (c) {
      return cityYieldsOf(game, c).production;
    });
    var unitToBuy = needs.era >= 4 ? 'rifleman'
      : needs.era >= 2 ? 'knight' : needs.era >= 1 ? 'swordsman' : 'archer';
    if (militaryCity && purchaseWith(game, pid, militaryCity.id, unitToBuy, 'gold')) {
      log(game, pid, '購買 ' + unitToBuy + ' 補充軍力。');
      actions.push({ action: 'buy', item: unitToBuy, city: militaryCity.id });
    }
  }
  return actions;
}

function aiFaithSpending(game, pid, needs) {
  var player = getPlayer(game, pid);
  var actions = [];
  if (!player) return actions;
  var faith = num(player.faith);
  var w = civ.aiPersonalityWeights(player, game);
  // 創立萬神殿。
  if (!player.pantheonId && faith >= 25 && hasApi('foundPantheon')) {
    var pantheon = choosePantheon(game, pid);
    var ok = callApi('foundPantheon', [game, pid, pantheon], null);
    if (ok !== false && ok !== null) {
      player.pantheonId = pantheon;
      log(game, pid, '創立萬神殿信仰「' + pantheon + '」。');
      actions.push({ action: 'pantheon', id: pantheon });
    }
    return actions;
  }
  // 創立宗教（需先有聖地/大先知資格，核心判定）。
  if (!player.religionId && player.pantheonId && hasApi('foundReligion')) {
    var beliefs = chooseBeliefs(game, pid);
    var okR = callApi('foundReligion', [game, pid, beliefs], null);
    if (okR !== false && okR !== null) {
      log(game, pid, '創立新宗教！');
      actions.push({ action: 'foundReligion' });
      return actions;
    }
  }
  // 信仰購買傳教士/使徒（宗教路線或信仰溢出）。
  var path = player.aiVictoryPath;
  var religiousUnits = myUnits(game, pid).filter(function (u) {
    return unitClass(u) === 'religious';
  }).length;
  if (player.religionId && faith > 220 && religiousUnits < 3 &&
      (path === 'religion' || w.faith > 1.2 || faith > 600)) {
    var holyCity = myCities(game, pid).filter(function (c) {
      return cityHasDistrict(c, ['holy']);
    })[0] || capitalOf(game, pid);
    var unitId = faith > 420 && path === 'religion' ? 'apostle' : 'missionary';
    if (holyCity && purchaseWith(game, pid, holyCity.id, unitId, 'faith')) {
      log(game, pid, '以信仰購買' + unitId + '傳播宗教。');
      actions.push({ action: 'buyFaith', item: unitId });
    }
  }
  // 神權政治下信仰買軍。
  if (player.government === 'theocracy' && faith > 400 && needs.armyGap > 2) {
    var city = capitalOf(game, pid);
    if (city && purchaseWith(game, pid, city.id, 'knight', 'faith')) {
      actions.push({ action: 'buyFaith', item: 'knight' });
    }
  }
  return actions;
}

var PANTHEON_CHOICES = [
  { id: 'divine_spark', name: '神聖火花', flavor: 'science' },
  { id: 'fertility_rites', name: '豐饒儀式', flavor: 'expansion' },
  { id: 'god_of_the_forge', name: '鍛造之神', flavor: 'military' },
  { id: 'god_of_the_sea', name: '海洋之神', flavor: 'naval' },
  { id: 'goddess_of_the_hunt', name: '狩獵女神', flavor: 'expansion' },
  { id: 'religious_settlements', name: '宗教聚落', flavor: 'expansion' },
  { id: 'sacred_path', name: '神聖之路', flavor: 'culture' },
  { id: 'stone_circles', name: '石圈', flavor: 'faith' },
  { id: 'dance_of_the_aurora', name: '極光之舞', flavor: 'faith' },
  { id: 'desert_folklore', name: '沙漠傳說', flavor: 'faith' },
  { id: 'earth_goddess', name: '大地女神', flavor: 'culture' },
  { id: 'god_of_craftsmen', name: '工匠之神', flavor: 'gold' },
  { id: 'city_patron_goddess', name: '城市守護女神', flavor: 'defense' },
  { id: 'initiation_rites', name: '啟蒙儀式', flavor: 'faith' },
  { id: 'god_of_war', name: '戰神', flavor: 'aggression' }
];
function choosePantheon(game, pid) {
  var player = getPlayer(game, pid);
  var w = civ.aiPersonalityWeights(player, game);
  var cities = myCities(game, pid);
  var scored = PANTHEON_CHOICES.map(function (p) {
    var score = num(w[p.flavor], 1) * 10;
    // 地形適配：沿海多選海洋之神、沙漠多選沙漠傳說等。
    var coastal = cities.filter(function (c) { return isCoastal(game, c.q, c.r); }).length;
    if (p.id === 'god_of_the_sea') score += coastal * 6;
    var desertNear = 0, tundraNear = 0, forestNear = 0, mountainNear = 0;
    cities.forEach(function (c) {
      tilesWithin(game, c.q, c.r, 2, false).forEach(function (t) {
        var terrain = str(t.terrain).toLowerCase();
        if (terrain.indexOf('desert') >= 0) desertNear++;
        if (terrain.indexOf('tundra') >= 0 || terrain.indexOf('snow') >= 0) tundraNear++;
        if (hasFeature(t, ['forest', 'woods', 'jungle'])) forestNear++;
        if (isMountain(t)) mountainNear++;
      });
    });
    if (p.id === 'desert_folklore') score += desertNear * 1.6;
    if (p.id === 'dance_of_the_aurora') score += tundraNear * 1.6;
    if (p.id === 'sacred_path') score += forestNear * 0.9;
    if (p.id === 'stone_circles') score += mountainNear * 1.4;
    if (p.id === 'religious_settlements' && cities.length < 4) score += 10;
    return { id: p.id, score: score };
  });
  var best = maxBy(scored, function (s) { return s.score; });
  return best ? best.id : 'divine_spark';
}
function chooseBeliefs(game, pid) {
  var player = getPlayer(game, pid);
  var w = civ.aiPersonalityWeights(player, game);
  var path = player && player.aiVictoryPath;
  var founder = path === 'religion' ? 'tithe'
    : w.gold > 1.3 ? 'church_property'
    : w.culture > 1.3 ? 'pilgrimage' : 'stewardship';
  var follower = w.military > 1.3 ? 'crusade'
    : w.science > 1.3 ? 'jesuit_education'
    : w.culture > 1.3 ? 'choral_music' : 'feed_the_world';
  var worship = w.culture > 1.2 ? 'cathedral'
    : w.military > 1.2 ? 'mosque' : 'pagoda';
  var enhancer = path === 'religion' ? 'missionary_zeal'
    : w.defense > 1.3 ? 'defender_of_the_faith' : 'holy_order';
  return { founder: founder, follower: follower, worship: worship, enhancer: enhancer };
}

function aiTradeRoutes(game, pid, needs) {
  var actions = [];
  var traders = myUnits(game, pid).filter(function (u) {
    return unitTypeId(u) === 'trader' && !u.tradeRoute && !u.route;
  });
  if (!traders.length) return actions;
  var player = getPlayer(game, pid);
  var w = civ.aiPersonalityWeights(player, game);
  traders.forEach(function (trader) {
    var home = nearestFriendlyCity(game, trader);
    if (!home) return;
    var destinations = [];
    // 國內路線：食物/生產補給新城市。
    myCities(game, pid).forEach(function (c) {
      if (c.id === home.id) return;
      var d = distTo(game, home, c);
      if (d > 15) return;
      var score = 14 + num(c.pop, 1) * 0.8 - d * 0.5;
      if (num(c.pop, 1) < 5) score += 10; // 扶植新城
      destinations.push({ city: c, score: score, domestic: true });
    });
    // 國際路線：金幣收益高，商人性格優先。
    enemyCities(game, pid).forEach(function (c) {
      if (atWar(game, pid, c.owner)) return;
      var d = distTo(game, home, c);
      if (d > 20) return;
      var owner = getPlayer(game, c.owner);
      var score = 10 + w.gold * 9 + w.trade * 7 - d * 0.6;
      if (owner && owner.isCityState) score += 6 + w.cityState * 4;
      if (effectiveAttitude(game, pid, c.owner) > 20) score += 5;
      destinations.push({ city: c, score: score, domestic: false });
    });
    if (!destinations.length) return;
    var best = maxBy(destinations, function (d) { return d.score; });
    var ok = callApi('startTradeRoute', [game, pid, trader.id, home.id, best.city.id], null);
    if (ok === null) ok = callApi('startTradeRoute', [game, trader.id, best.city.id], null);
    if (ok !== false && ok !== null) {
      log(game, pid, '商人開闢前往「' + str(best.city.name, '城市') + '」的' +
        (best.domestic ? '國內' : '國際') + '貿易路線。');
      actions.push({ action: 'tradeRoute', to: best.city.id, domestic: best.domestic });
    } else if (distTo(game, trader, home) > 0) {
      stepToward(game, trader, home.q, home.r, { allowForeign: true });
    }
  });
  return actions;
}

function aiUnitUpgrades(game, pid, needs) {
  var actions = [];
  if (!hasApi('upgradeUnit')) return actions;
  var player = getPlayer(game, pid);
  var gold = num(player && player.gold);
  if (gold < 120) return actions;
  var era = playerEra(game, player);
  var candidates = myUnits(game, pid).filter(function (u) {
    if (!isMilitary(u)) return false;
    var cat = UNIT_CATALOG[unitTypeId(u)];
    var unitEra = cat ? cat.era : era;
    return era - unitEra >= 1 && num(u.hp, 100) >= 50;
  });
  // 經驗高、時代落後多的先升級。
  candidates = sortDesc(candidates, function (u) {
    var cat = UNIT_CATALOG[unitTypeId(u)];
    return (era - (cat ? cat.era : era)) * 20 + num(u.promotionLevel) * 8 +
      num(u.experience) * 0.2;
  });
  candidates.forEach(function (unit) {
    if (num(player.gold) < 140) return;
    var ok = callApi('upgradeUnit', [game, pid, unit.id], null);
    if (ok === null) ok = callApi('upgradeUnit', [game, unit.id], null);
    if (ok !== false && ok !== null) {
      log(game, pid, unitName(unit) + '升級為新時代裝備。');
      actions.push({ action: 'upgrade', unit: unit.id });
    }
  });
  return actions;
}

function aiTilePurchases(game, pid, needs) {
  var actions = [];
  if (!hasApi('buyTile')) return actions;
  var player = getPlayer(game, pid);
  if (num(player && player.gold) < 320) return actions;
  var w = civ.aiPersonalityWeights(player, game);
  var candidates = [];
  myCities(game, pid).forEach(function (city) {
    ringTiles(game, city.q, city.r, 3).forEach(function (t) {
      if (!isUnowned(t) || isMountain(t) || isWater(t) && !t.resource) return;
      if (hexDist(game, city.q, city.r, t.q, t.r) > 3) return;
      var y = tileYieldsOf(game, t);
      var score = yieldTotal(y) * 4 + resourceValue(t) * 1.6;
      if (isLuxury(t)) score += 22;
      if (isStrategic(t)) score += 18 + w.military * 6;
      if (t.naturalWonder || t.wonder) score += 26;
      score -= hexDist(game, city.q, city.r, t.q, t.r) * 3;
      candidates.push({ tile: t, city: city, score: score });
    });
  });
  candidates = sortDesc(candidates, function (c) { return c.score; });
  var bought = 0;
  for (var i = 0; i < candidates.length && bought < 2; i++) {
    if (num(player.gold) < 260) break;
    if (candidates[i].score < 26) break;
    var cand = candidates[i];
    var ok = callApi('buyTile', [game, pid, cand.city.id, cand.tile.q, cand.tile.r], null);
    if (ok === null) ok = callApi('buyTile', [game, cand.city.id, cand.tile.q, cand.tile.r], null);
    if (ok !== false && ok !== null) {
      log(game, pid, '購買地塊（' + cand.tile.q + ',' + cand.tile.r + '）擴充領土。');
      actions.push({ action: 'buyTile', q: cand.tile.q, r: cand.tile.r });
      bought++;
    }
  }
  return actions;
}

function aiGreatPeople(game, pid, needs) {
  var actions = [];
  var player = getPlayer(game, pid);
  if (!player) return actions;
  var w = civ.aiPersonalityWeights(player, game);
  var path = player.aiVictoryPath;
  var available = [];
  if (hasApi('availableGreatPeople')) {
    available = normalizeChoiceList(callApi('availableGreatPeople', [game, pid], []));
  } else if (Array.isArray(game.greatPeoplePool)) {
    available = normalizeChoiceList(game.greatPeoplePool);
  }
  if (!available.length) return actions;
  var typeValue = {
    scientist: 10 * w.science + (path === 'science' ? 16 : 0),
    writer: 10 * w.culture + (path === 'culture' ? 14 : 0),
    artist: 10 * w.culture + (path === 'culture' ? 14 : 0),
    musician: 10 * w.culture + (path === 'culture' ? 16 : 0),
    merchant: 10 * w.gold,
    engineer: 9 + w.wonder * 6,
    general: 10 * w.military + (needs.atWar ? 14 : 0),
    admiral: 10 * w.naval,
    prophet: 12 * w.faith + (!player.religionId ? 20 : -20)
  };
  var scored = available.map(function (gp) {
    var type = str(gp.type || gp.kind || gp.id).toLowerCase();
    var score = 6;
    keysOf(typeValue).forEach(function (k) {
      if (type.indexOf(k) >= 0) score += typeValue[k];
    });
    var cost = num(gp.cost || gp.price, 0);
    var points = num(obj(player.greatPeoplePoints)[type]) ||
      num(player.greatPeoplePoints);
    if (cost > 0 && points >= cost) score += 12;
    return { gp: gp, id: choiceId(gp), score: score, cost: cost, points: points };
  });
  scored = sortDesc(scored, function (s) { return s.score; });
  var best = scored[0];
  if (!best || best.score < 14) return actions;
  // 以點數招募，或金幣/信仰競標（富裕時）。
  var ok = callApi('recruitGreatPerson', [game, pid, best.id], null);
  if (ok === null && num(player.gold) > 900) {
    ok = callApi('recruitGreatPerson', [game, pid, best.id, 'gold'], null);
  }
  if (ok === null && num(player.faith) > 700 && w.faith > 1) {
    ok = callApi('recruitGreatPerson', [game, pid, best.id, 'faith'], null);
  }
  if (ok !== false && ok !== null) {
    log(game, pid, '招募偉人「' + str(best.gp.name, best.id) + '」。');
    actions.push({ action: 'greatPerson', id: best.id });
  }
  return actions;
}

function aiEconomyCheck(game, pid, needs) {
  var player = getPlayer(game, pid);
  var actions = [];
  if (!player) return actions;
  var gold = num(player.gold);
  var gpt = needs.goldPerTurn;
  if (gpt >= 0 && gold >= 0) return actions;
  log(game, pid, '經濟警訊：金幣 ' + Math.round(gold) + '，每回合 ' +
    Math.round(gpt) + '，啟動節流。');
  // 破產避免：解散最過時/最弱的單位、取消奢侈維護。
  if (gold < 0 || (gpt < -5 && gold < 120)) {
    var units = myUnits(game, pid).filter(isMilitary);
    var era = playerEra(game, player);
    var obsolete = sortAsc(units, function (u) {
      var cat = UNIT_CATALOG[unitTypeId(u)];
      return unitStrength(u) - (era - (cat ? cat.era : era)) * 6;
    });
    var disbanded = 0;
    for (var i = 0; i < obsolete.length && disbanded < 2; i++) {
      if (units.length - disbanded <= Math.max(2, needs.stats.cities)) break;
      var ok = callApi('disbandUnit', [game, pid, obsolete[i].id], null);
      if (ok === null) ok = callApi('disbandUnit', [game, obsolete[i].id], null);
      if (ok !== false && ok !== null) {
        log(game, pid, '解散過時單位' + unitName(obsolete[i]) + '節省維護費。');
        actions.push({ action: 'disband', unit: obsolete[i].id });
        disbanded++;
      }
    }
  }
  return actions;
}

function aiReligionActions(game, pid, needs) {
  // 宗教單位移動在軍事階段處理；此處處理創教/萬神殿與裁判官防禦。
  var actions = aiFaithSpending(game, pid, needs);
  var player = getPlayer(game, pid);
  if (player && player.religionId) {
    // 外國傳教士入境且我教受威脅：買裁判官。
    var foreignMissionaries = allUnits(game).filter(function (u) {
      return u.owner !== pid && unitClass(u) === 'religious' &&
        myCities(game, pid).some(function (c) { return distTo(game, u, c) <= 4; });
    });
    if (foreignMissionaries.length >= 2 && num(player.faith) > 260) {
      var holyCity = myCities(game, pid).filter(function (c) {
        return cityHasDistrict(c, ['holy']);
      })[0];
      if (holyCity && purchaseWith(game, pid, holyCity.id, 'inquisitor', 'faith')) {
        log(game, pid, '購買宗教裁判官抵禦外來傳教。');
        actions.push({ action: 'buyFaith', item: 'inquisitor' });
      }
    }
  }
  return actions;
}

/* ============================================================
 * 城邦 AI
 * ============================================================ */

var CITY_STATE_QUESTS = {
  scientific: ['建造學院區域', '招募大科學家', '研究指定科技', '派遣貿易路線'],
  cultural: ['建造劇院廣場', '招募大作家', '建造奇觀', '派遣貿易路線'],
  religious: ['建造聖地', '改信其宗教', '招募大先知', '派遣貿易路線'],
  trade: ['派遣貿易路線', '建造商業中心', '招募大商人', '賺取金幣'],
  militaristic: ['建造軍營', '招募大將軍', '清除蠻族營地', '訓練指定單位'],
  industrial: ['建造工業區', '招募大工程師', '建造指定建築', '派遣貿易路線']
};
function cityStateTypeOf(player) {
  var t = str(player && (player.cityStateType || player.type)).toLowerCase();
  if (t.indexOf('scien') >= 0) return 'scientific';
  if (t.indexOf('cultur') >= 0) return 'cultural';
  if (t.indexOf('relig') >= 0 || t.indexOf('faith') >= 0) return 'religious';
  if (t.indexOf('trade') >= 0 || t.indexOf('commercial') >= 0) return 'trade';
  if (t.indexOf('milit') >= 0) return 'militaristic';
  if (t.indexOf('indust') >= 0 || t.indexOf('production') >= 0) return 'industrial';
  return 'trade';
}

civ.cityStateTurn = function (game, pid) {
  var player = getPlayer(game, pid);
  var actions = [];
  if (!player || !isAlivePlayer(player)) return actions;
  var type = cityStateTypeOf(player);
  var cities = myCities(game, pid);
  if (!cities.length) return actions;
  var needs = empireNeeds(game, pid);

  // 跟隨宗主國戰爭狀態（核心若未自動同步，AI 主動宣戰/議和）。
  var suzerainId = player.suzerain !== undefined ? player.suzerain : player.suzerainId;
  if (suzerainId !== undefined && suzerainId !== null && hasApi('declareWar')) {
    warEnemies(game, suzerainId).forEach(function (enemy) {
      if (enemy.id === pid || enemy.isBarbarian) return;
      if (!atWar(game, pid, enemy.id)) {
        var ok = callApi('declareWar', [game, pid, enemy.id], null);
        if (ok !== false && ok !== null) {
          log(game, pid, '城邦跟隨宗主國向敵人宣戰。');
          actions.push({ action: 'followSuzerainWar', target: enemy.id });
        }
      }
    });
  }

  // 生產：城牆優先，其次依類型建築，再補守軍至上限。
  cities.forEach(function (city) {
    if (arr(city.productionQueue).length) return;
    var items = availableProductionFor(game, city);
    if (!items.length) return;
    var militaryCount = myUnits(game, pid).filter(isMilitary).length;
    var scored = items.map(function (item) {
      var cat = productionCategory(item);
      var score = 5;
      if (cat === 'walls' && !cityHasBuilding(city, ['walls'])) score += 40;
      if (cat === 'building_growth') score += 16;
      if (type === 'scientific' && cat.indexOf('science') >= 0) score += 26;
      if (type === 'cultural' && cat.indexOf('culture') >= 0) score += 26;
      if (type === 'religious' && cat.indexOf('faith') >= 0) score += 26;
      if (type === 'trade' && cat.indexOf('gold') >= 0) score += 26;
      if (type === 'militaristic' && cat.indexOf('military') >= 0) score += 22;
      if (type === 'industrial' && cat.indexOf('production') >= 0) score += 26;
      if (['melee', 'ranged', 'cavalry'].indexOf(cat) >= 0) {
        score += militaryCount < 4 + needs.era ? 24 : -18;
        if (cat === 'ranged') score += 6;
      }
      if (cat === 'settler' || cat === 'wonder') score -= 60; // 城邦不擴張不搶奇觀
      if (cat === 'builder') score += 10;
      score -= productionCost(item) / 200;
      return { item: item, id: productionItemId(item), score: score };
    });
    var best = maxBy(scored, function (s) { return s.score; });
    if (best) {
      var ok = callApi('queueProduction', [game, city.id, best.id], null);
      if (ok !== false && ok !== null) {
        actions.push({ action: 'produce', city: city.id, item: best.id });
      }
    }
  });

  // 建造者改良、單位防守（不遠征）。
  aiBuilders(game, pid, needs);
  var ctx = {
    threats: needs.threats,
    atWar: warEnemies(game, pid).length > 0,
    targetCity: null
  };
  // 僅在敵人逼近或跟隨宗主戰爭且目標近時進攻。
  if (ctx.atWar) {
    var enemyCity = currentWarTargetCity(game, pid);
    if (enemyCity && cities.some(function (c) { return distTo(game, c, enemyCity) <= 9; })) {
      ctx.targetCity = enemyCity;
    }
  }
  myUnits(game, pid).filter(function (u) { return !isCivilian(u); })
    .forEach(function (unit) {
      try {
        // 城邦單位不離城太遠（防禦半徑）。
        var home = nearestFriendlyCity(game, unit);
        if (home && distTo(game, unit, home) > 6 && !ctx.targetCity) {
          stepToward(game, unit, home.q, home.r, { allowForeign: true });
          return;
        }
        civ.aiUnitAction(game, unit, ctx);
      } catch (e) { /* 單一單位失敗忽略 */ }
    });

  // 任務發布鉤子：每 30 回合或無任務時發布新任務。
  var quest = player.quest;
  if (!quest || num(game.turn) - num(quest.issuedTurn) >= 30) {
    var questText = rngPick(game, CITY_STATE_QUESTS[type]);
    player.quest = { text: questText, type: type, issuedTurn: num(game.turn) };
    var okQ = callApi('issueCityStateQuest', [game, pid, player.quest], null);
    log(game, pid, '城邦發布任務：「' + questText + '」。');
    actions.push({ action: 'quest', text: questText, hooked: okQ !== null });
  }
  return actions;
};

/* ============================================================
 * 蠻族 AI
 * ============================================================ */

var BARBARIAN_COMPOSITIONS = [
  { scout: 1, warrior: 2, slinger: 1 },
  { scout: 1, warrior: 2, archer: 1, spearman: 1 },
  { scout: 1, swordsman: 2, crossbowman: 1, horseman: 1 },
  { scout: 1, man_at_arms: 2, crossbowman: 1, knight: 1 },
  { scout: 1, musketman: 2, field_cannon: 1, cuirassier: 1 },
  { scout: 1, rifleman: 2, field_cannon: 1, cavalry: 1 },
  { scout: 1, infantry: 2, machine_gun: 1, tank: 1 },
  { scout: 1, mechanized_infantry: 2, rocket_artillery: 1, modern_armor: 1 },
  { scout: 1, mechanized_infantry: 2, rocket_artillery: 1, giant_death_robot: 1 }
];
function barbarianCampsOf(game) {
  if (!Array.isArray(game.barbarianCamps)) game.barbarianCamps = [];
  return game.barbarianCamps;
}
function averageEra(game) {
  var majors = majorPlayers(game);
  if (!majors.length) return 0;
  return Math.round(avg(majors, function (p) { return playerEra(game, p); }));
}

civ.spawnBarbarianCamp = function (game, q, r) {
  var barb = barbarianPlayer(game);
  var barbId = barb ? barb.id : -2;
  var era = averageEra(game);
  var comp = BARBARIAN_COMPOSITIONS[clamp(era, 0, 8)];
  var camp = {
    id: 'camp-' + num(game.turn) + '-' + q + '-' + r,
    q: q, r: r, era: era, spawnedTurn: num(game.turn),
    alerted: false, raidCooldown: 0, clanProgress: 0
  };
  barbarianCampsOf(game).push(camp);
  var tile = tileAt(game, q, r);
  if (tile) tile.barbarianCamp = camp.id;
  // 營地守軍與斥候。
  var spots = tilesWithin(game, q, r, 1, true).filter(function (t) {
    return isLand(t) && isPassable(t);
  });
  var si = 0;
  keysOf(comp).forEach(function (unitType) {
    for (var i = 0; i < comp[unitType]; i++) {
      var spot = spots[si++ % Math.max(1, spots.length)] || { q: q, r: r };
      var unit = callApi('spawnUnit', [game, barbId, unitType, spot.q, spot.r], null);
      if (unit && typeof unit === 'object') {
        unit.aiCampId = camp.id;
        unit.aiRole = unitType === 'scout' ? 'barb-scout' : 'barb-guard';
      }
    }
  });
  log(game, barbId, '蠻族營地在（' + q + ',' + r + '）出現（' + eraName(era) + '編制）。');
  return camp;
};

function findCampSpawnTile(game) {
  var tiles = allTiles(game);
  var cities = allCities(game);
  var majors = majorPlayers(game);
  var candidates = tiles.filter(function (t) {
    if (!isLand(t) || isMountain(t)) return false;
    if (!isUnowned(t)) return false;
    if (t.barbarianCamp) return false;
    // 遠離所有城市至少 6 格。
    for (var i = 0; i < cities.length; i++) {
      if (hexDist(game, t.q, t.r, cities[i].q, cities[i].r) < 6) return false;
    }
    // 位於所有主要文明視野之外（霧中）。
    for (var j = 0; j < majors.length; j++) {
      if (isVisible(game, majors[j].id, t.q, t.r)) return false;
    }
    return true;
  });
  if (!candidates.length) {
    // 降級：僅要求遠離城市與無主。
    candidates = tiles.filter(function (t) {
      if (!isLand(t) || isMountain(t) || !isUnowned(t) || t.barbarianCamp) return false;
      return cities.every(function (c) {
        return hexDist(game, t.q, t.r, c.q, c.r) >= 5;
      });
    });
  }
  if (!candidates.length) return null;
  // 偏好森林/丘陵（蠻族藏身地）。
  var scored = candidates.map(function (t) {
    var score = rngNext(game) * 10;
    if (hasFeature(t, ['forest', 'woods', 'jungle', 'rainforest'])) score += 6;
    if (/hill/.test(str(t.terrain).toLowerCase())) score += 4;
    if (t.resource) score += 3;
    return { tile: t, score: score };
  });
  var best = maxBy(scored, function (s) { return s.score; });
  return best ? best.tile : null;
}

function barbarianRaidParty(game, camp, targetCity) {
  var barb = barbarianPlayer(game);
  var barbId = barb ? barb.id : -2;
  var era = averageEra(game);
  var comp = BARBARIAN_COMPOSITIONS[clamp(era, 0, 8)];
  var spawned = 0;
  keysOf(comp).forEach(function (unitType) {
    if (unitType === 'scout') return;
    var count = comp[unitType];
    for (var i = 0; i < count; i++) {
      var unit = callApi('spawnUnit', [game, barbId, unitType, camp.q, camp.r], null);
      if (unit && typeof unit === 'object') {
        unit.aiCampId = camp.id;
        unit.aiRole = 'barb-raider';
        unit.aiRaidTarget = targetCity ? targetCity.id : null;
        spawned++;
      }
    }
  });
  camp.alerted = true;
  camp.raidCooldown = 18 + rngInt(game, 10);
  log(game, barbId, '蠻族斥候發現城市，營地派出劫掠隊' +
    (targetCity ? '朝「' + str(targetCity.name, '城市') + '」進發' : '') + '！');
  return spawned;
}

function barbarianUnitAction(game, unit, camps) {
  var pid = unit.owner;
  var hp = num(unit.hp, 100);
  // 殘血回營地療傷。
  var homeCamp = camps.filter(function (c) { return c.id === unit.aiCampId; })[0];
  if (hp < 30 && homeCamp) {
    if (hexDist(game, unit.q, unit.r, homeCamp.q, homeCamp.r) > 0) {
      stepToward(game, unit, homeCamp.q, homeCamp.r, { allowForeign: true });
    } else {
      healUnit(game, unit);
    }
    return 'retreat-camp';
  }
  // 斥候：尋找最近城市，發現後回營通報。
  if (unit.aiRole === 'barb-scout' || unitClass(unit) === 'scout') {
    var nearestCity = minBy(allCities(game).filter(function (c) {
      return c.owner !== pid;
    }), function (c) { return distTo(game, unit, c); });
    if (unit.aiSpottedCity) {
      if (homeCamp && hexDist(game, unit.q, unit.r, homeCamp.q, homeCamp.r) > 0) {
        stepToward(game, unit, homeCamp.q, homeCamp.r, { allowForeign: true });
        return 'report';
      }
      // 已回營：觸發劫掠隊。
      if (homeCamp && !homeCamp.alerted) {
        var target = allCities(game).filter(function (c) {
          return c.id === unit.aiSpottedCity;
        })[0];
        barbarianRaidParty(game, homeCamp, target);
      }
      unit.aiSpottedCity = null;
      return 'reported';
    }
    if (nearestCity && distTo(game, unit, nearestCity) <= 3) {
      unit.aiSpottedCity = nearestCity.id;
      log(game, pid, '蠻族斥候發現了「' + str(nearestCity.name, '城市') + '」！');
      return 'spotted';
    }
    if (nearestCity && rngChance(game, 0.75)) {
      stepToward(game, unit, nearestCity.q, nearestCity.r, { allowForeign: true });
      return 'scout-city';
    }
    civ.aiExplore(game, unit);
    return 'scout-explore';
  }
  // 劫掠者/守軍：攻擊範圍內目標，優先平民與弱單位。
  if (tryAttack(game, unit)) return 'attack';
  if (tryPillage(game, unit)) return 'pillage';
  var raidTarget = unit.aiRaidTarget
    ? allCities(game).filter(function (c) { return c.id === unit.aiRaidTarget; })[0]
    : null;
  var nearestEnemy = nearestEnemyUnit(game, unit, 5);
  // 俘虜平民優先於攻城。
  var civilianNear = allUnits(game).filter(function (u) {
    return u.owner !== pid && isCivilian(u) && distTo(game, unit, u) <= 4;
  })[0];
  if (civilianNear) {
    stepToward(game, unit, civilianNear.q, civilianNear.r, { allowForeign: true });
    if (tryAttack(game, unit)) return 'capture';
    return 'chase-civilian';
  }
  if (raidTarget) {
    stepToward(game, unit, raidTarget.q, raidTarget.r, { allowForeign: true });
    if (tryAttack(game, unit)) return 'attack-city';
    return 'raid-move';
  }
  if (nearestEnemy) {
    stepToward(game, unit, nearestEnemy.unit.q, nearestEnemy.unit.r, { allowForeign: true });
    return 'chase';
  }
  // 守軍留在營地周邊巡邏。
  if (homeCamp && hexDist(game, unit.q, unit.r, homeCamp.q, homeCamp.r) > 2) {
    stepToward(game, unit, homeCamp.q, homeCamp.r, { allowForeign: true });
    return 'return-camp';
  }
  if (rngChance(game, 0.4)) civ.aiExplore(game, unit);
  return 'patrol';
}

civ.barbarianTurn = function (game) {
  var actions = [];
  if (!game) return actions;
  var barb = barbarianPlayer(game);
  var barbId = barb ? barb.id : -2;
  var camps = barbarianCampsOf(game);
  var turn = num(game.turn);
  var era = averageEra(game);

  // 清除已被摧毀的營地（地塊標記消失或被城市佔據），發放清除獎勵鉤子。
  var aliveCamps = [];
  camps.forEach(function (camp) {
    var tile = tileAt(game, camp.q, camp.r);
    var cleared = camp.cleared || cityAt(game, camp.q, camp.r) ||
      (tile && tile.barbarianCamp === null && camp.spawnedTurn < turn);
    if (cleared) {
      var clearer = camp.clearedBy;
      if (clearer !== undefined && clearer !== null) {
        var reward = 30 + era * 15;
        var clearerPlayer = getPlayer(game, clearer);
        if (clearerPlayer) clearerPlayer.gold = num(clearerPlayer.gold) + reward;
        callApi('onBarbarianCampCleared', [game, clearer, camp, reward], null);
        log(game, clearer, '清除蠻族營地，獲得 ' + reward + ' 金幣獎勵。');
      }
      if (tile && tile.barbarianCamp === camp.id) tile.barbarianCamp = null;
      actions.push({ action: 'campCleared', camp: camp.id });
    } else {
      aliveCamps.push(camp);
    }
  });
  game.barbarianCamps = aliveCamps;
  camps = aliveCamps;

  // 營地生成：數量隨地圖與時代，霧中遠離城市。
  var map = obj(game.map);
  var mapArea = num(map.w, 40) * num(map.h, 28);
  var targetCamps = clamp(Math.round(mapArea / 450) + Math.floor(era / 3), 2, 10);
  if (camps.length < targetCamps && turn >= 3) {
    var spawnTile = findCampSpawnTile(game);
    if (spawnTile) {
      var camp = civ.spawnBarbarianCamp(game, spawnTile.q, spawnTile.r);
      actions.push({ action: 'spawnCamp', camp: camp.id, q: camp.q, r: camp.r });
      camps = barbarianCampsOf(game);
    }
  }

  // 部落演化：長期存活的營地後期演化為城邦。
  camps.slice().forEach(function (camp) {
    camp.clanProgress = num(camp.clanProgress) + 1;
    var age = turn - num(camp.spawnedTurn);
    if (era >= 4 && age > 90 && rngChance(game, 0.02)) {
      var ok = callApi('evolveBarbarianClan', [game, camp], null);
      if (ok !== false && ok !== null) {
        log(game, barbId, '蠻族部落演化為城邦！');
        actions.push({ action: 'clanEvolved', camp: camp.id });
        game.barbarianCamps = barbarianCampsOf(game).filter(function (c) {
          return c.id !== camp.id;
        });
        camps = game.barbarianCamps;
      }
    }
    if (camp.raidCooldown > 0) camp.raidCooldown--;
    // 已警戒且冷卻結束、附近仍有城市：再次劫掠。
    if (camp.alerted && camp.raidCooldown <= 0) {
      var nearCity = minBy(allCities(game).filter(function (c) {
        return c.owner !== barbId;
      }), function (c) {
        return hexDist(game, camp.q, camp.r, c.q, c.r);
      });
      if (nearCity && hexDist(game, camp.q, camp.r, nearCity.q, nearCity.r) <= 10) {
        barbarianRaidParty(game, camp, nearCity);
        actions.push({ action: 'raid', camp: camp.id });
      } else {
        camp.alerted = false;
      }
    }
  });

  // 蠻族單位行動。
  myUnits(game, barbId).forEach(function (unit) {
    if (unitMoves(unit) <= 0) return;
    try {
      var action = barbarianUnitAction(game, unit, camps);
      actions.push({ unit: unit.id, action: action });
    } catch (e) { /* 單一單位失敗忽略 */ }
  });
  return actions;
};

/* ============================================================
 * AI 回合管線
 * ============================================================ */

function runSubsystem(game, pid, name, fn, report) {
  try {
    var result = fn();
    report[name] = { ok: true, result: result };
    return result;
  } catch (e) {
    report[name] = { ok: false, error: String(e && e.message || e) };
    log(game, pid, 'AI 子系統「' + name + '」發生錯誤，已跳過：' +
      String(e && e.message || e));
    return null;
  }
}

civ.aiTakeTurn = function (game, pid) {
  var report = { pid: pid, turn: num(game && game.turn), subsystems: {} };
  if (!game) return report;
  var player = getPlayer(game, pid);
  if (!player || !isAlivePlayer(player)) return report;
  if (player.isBarbarian) {
    report.subsystems.barbarians = { ok: true, result: civ.barbarianTurn(game) };
    return report;
  }
  if (player.isCityState) {
    runSubsystem(game, pid, 'cityState', function () {
      return civ.cityStateTurn(game, pid);
    }, report.subsystems);
    return report;
  }

  var needs = null;
  runSubsystem(game, pid, 'strategy', function () {
    var victory = civ.aiChooseVictoryPath(game, pid);
    assignCityRoles(game, pid);
    needs = empireNeeds(game, pid);
    return { victoryPath: victory.path, targetCities: needs.targetCities };
  }, report.subsystems);
  if (!needs) {
    try { needs = empireNeeds(game, pid); } catch (e) { needs = null; }
  }
  if (!needs) return report;

  runSubsystem(game, pid, 'economyCheck', function () {
    return aiEconomyCheck(game, pid, needs);
  }, report.subsystems);

  runSubsystem(game, pid, 'research', function () {
    return aiResearch(game, pid, needs);
  }, report.subsystems);

  runSubsystem(game, pid, 'civics', function () {
    return aiCivics(game, pid, needs);
  }, report.subsystems);

  runSubsystem(game, pid, 'government', function () {
    var gov = aiGovernment(game, pid, needs);
    var policies = aiPolicies(game, pid, needs);
    return { government: gov, policies: policies };
  }, report.subsystems);

  runSubsystem(game, pid, 'diplomacy', function () {
    return civ.aiDiplomacy(game, pid, needs);
  }, report.subsystems);

  // 外交後戰爭狀態可能改變，刷新需求快照的戰爭欄位。
  needs.atWar = warEnemies(game, pid).length > 0;
  needs.threats = civ.assessThreats(game, pid);

  runSubsystem(game, pid, 'cityProduction', function () {
    return aiCityProduction(game, pid, needs);
  }, report.subsystems);

  runSubsystem(game, pid, 'settlers', function () {
    return aiSettlers(game, pid, needs);
  }, report.subsystems);

  runSubsystem(game, pid, 'builders', function () {
    return aiBuilders(game, pid, needs);
  }, report.subsystems);

  runSubsystem(game, pid, 'military', function () {
    return civ.aiMilitaryTurn(game, pid, needs);
  }, report.subsystems);

  runSubsystem(game, pid, 'religion', function () {
    return aiReligionActions(game, pid, needs);
  }, report.subsystems);

  runSubsystem(game, pid, 'greatPeople', function () {
    return aiGreatPeople(game, pid, needs);
  }, report.subsystems);

  runSubsystem(game, pid, 'spending', function () {
    var gold = aiGoldSpending(game, pid, needs);
    var upgrades = aiUnitUpgrades(game, pid, needs);
    var tiles = aiTilePurchases(game, pid, needs);
    return { gold: gold, upgrades: upgrades, tiles: tiles };
  }, report.subsystems);

  runSubsystem(game, pid, 'tradeRoutes', function () {
    return aiTradeRoutes(game, pid, needs);
  }, report.subsystems);

  runSubsystem(game, pid, 'governors', function () {
    return aiGovernors(game, pid, needs);
  }, report.subsystems);

  runSubsystem(game, pid, 'espionage', function () {
    return aiEspionage(game, pid, needs);
  }, report.subsystems);

  runSubsystem(game, pid, 'mobilization', function () {
    return aiMobilization(game, pid, needs);
  }, report.subsystems);

  // 未行動的平民（商人無路線、建造者無事）已在各子系統處理；
  // 剩餘有移動力的斥候補探索。
  runSubsystem(game, pid, 'leftoverScouts', function () {
    var moved = 0;
    myUnits(game, pid).forEach(function (unit) {
      if (unitClass(unit) === 'scout' && unitMoves(unit) > 0 && !unit.aiAction) {
        if (civ.aiExplore(game, unit)) moved++;
      }
      unit.aiAction = null;
    });
    return moved;
  }, report.subsystems);

  report.ok = keysOf(report.subsystems).every(function (k) {
    return report.subsystems[k].ok;
  });
  return report;
};

/* ============================================================
 * AI 說明（顧問/觀察模式）與模擬輔助
 * ============================================================ */

civ.aiExplain = function (game, pid) {
  var player = getPlayer(game, pid);
  if (!player) return '找不到該玩家。';
  var lines = [];
  var name = str(player.name, '文明 ' + pid);
  if (player.isBarbarian) {
    var camps = barbarianCampsOf(game);
    lines.push(name + '（蠻族）：目前有 ' + camps.length + ' 座營地，' +
      myUnits(game, pid).length + ' 名蠻族單位。');
    camps.forEach(function (camp) {
      lines.push('・營地位於（' + camp.q + ',' + camp.r + '），' +
        (camp.alerted ? '已警戒並派出劫掠隊' : '尚未發現附近城市') + '。');
    });
    return lines.join('\n');
  }
  if (player.isCityState) {
    var suzerainId = player.suzerain !== undefined ? player.suzerain : player.suzerainId;
    lines.push(name + '（' + cityStateTypeOf(player) + '型城邦）');
    lines.push('宗主國：' + (suzerainId === undefined || suzerainId === null
      ? '無' : '玩家 ' + suzerainId));
    if (player.quest) lines.push('目前任務：「' + player.quest.text + '」');
    lines.push('守軍 ' + myUnits(game, pid).filter(isMilitary).length + ' 單位，專注防守。');
    return lines.join('\n');
  }

  var w = civ.aiPersonalityWeights(player, game);
  var victory = civ.aiChooseVictoryPath(game, pid);
  var needs = empireNeeds(game, pid);
  var stats = needs.stats;
  lines.push(name + ' — ' + personalityName(player) + '，議程「' +
    agendaName(player) + '」，' + eraName(stats.era));
  lines.push('勝利路線：' + victory.name + '（評分 ' + Math.round(victory.score) +
    '）；次選 ' + victory.ranked.slice(1, 3).map(function (r) {
      return r.name + ' ' + Math.round(r.score);
    }).join('、'));
  lines.push('帝國規模：' + stats.cities + ' 城（目標 ' + needs.targetCities +
    '）、人口 ' + stats.pop + '、軍力 ' + Math.round(stats.army) +
    '（' + stats.militaryUnits + ' 單位，缺口 ' + needs.armyGap + '）');
  lines.push('每回合產出：科技 ' + Math.round(stats.yields.science) +
    '、文化 ' + Math.round(stats.yields.culture) +
    '、金幣 ' + Math.round(stats.yields.gold) +
    '、信仰 ' + Math.round(stats.yields.faith));
  lines.push('性格權重：擴張 ' + w.expansion + '、軍事 ' + w.military +
    '、科技 ' + w.science + '、文化 ' + w.culture + '、信仰 ' + w.faith +
    '、經濟 ' + w.gold + '、外交 ' + w.diplomacy + '、侵略 ' + w.aggression);
  lines.push('研究中：' + str(player.currentTech, '無') +
    '；市政：' + str(player.currentCivic, '無') +
    '；政體：' + str(player.government, '酋邦'));
  var roles = myCities(game, pid).map(function (c) {
    return str(c.name, '城市') + '=' + CITY_ROLES[civ.aiCityRole(game, c)].name;
  });
  if (roles.length) lines.push('城市專精：' + roles.join('、'));
  var enemies = warEnemies(game, pid).filter(function (p) { return !p.isBarbarian; });
  if (enemies.length) {
    var targetCity = currentWarTargetCity(game, pid);
    lines.push('交戰中：' + enemies.map(function (e) {
      return str(e.name, '玩家 ' + e.id) + '（戰爭分數 ' +
        warScoreOf(game, pid, e.id) + '）';
    }).join('、') + (targetCity
      ? '；進攻目標「' + str(targetCity.name, '敵城') + '」' : ''));
  } else {
    var warTarget = civ.aiWarTarget(game, pid);
    if (warTarget) {
      lines.push('和平中；潛在戰爭目標：玩家 ' + warTarget.pid +
        '（軍力比 ' + warTarget.armyRatio + '、宣戰評分 ' +
        Math.round(warTarget.score) + '）');
    } else {
      lines.push('和平中，無合適戰爭目標。');
    }
  }
  if (needs.threats.totalThreat > 0) {
    lines.push('威脅評估：總威脅 ' + Math.round(needs.threats.totalThreat) +
      (needs.threats.mostThreatenedCity
        ? '，最受威脅城市「' + str(needs.threats.mostThreatenedCity.name, '城市') + '」'
        : ''));
  }
  var sites = civ.bestSettleSites(game, pid, 3, null);
  if (sites.length && stats.cities < needs.targetCities) {
    lines.push('最佳建城候選：' + sites.map(function (s) {
      return '（' + s.q + ',' + s.r + '）' + Math.round(s.score) + ' 分';
    }).join('、'));
  }
  var comp = armyCompositionGap(game, pid);
  var gaps = keysOf(comp.gap).filter(function (cls) { return comp.gap[cls] > 0.08; });
  if (gaps.length) {
    lines.push('軍種缺口：' + gaps.map(function (cls) {
      return cls + ' ' + pct(comp.gap[cls]);
    }).join('、'));
  }
  if (needs.bankruptRisk) lines.push('⚠️ 經濟警訊：有破產風險，正在節流。');
  var plan = civ.aiPlan(game, pid);
  if (plan && plan.goals.length) {
    lines.push('長期計畫（威脅等級 ' + plan.threatLevel + '）：');
    plan.goals.forEach(function (goal) {
      lines.push('・' + goal.text + '（進度 ' + pct(goal.progress) + '）');
    });
  }
  var placementCity = myCities(game, pid)[0];
  if (placementCity) {
    var roleDistrict = CITY_ROLES[civ.aiCityRole(game, placementCity)].district;
    if (roleDistrict) {
      var placement = civ.aiDistrictPlacement(game, pid, placementCity, roleDistrict);
      if (placement) {
        lines.push('首都下一區域（' + roleDistrict + '）建議位置：（' +
          placement.q + ',' + placement.r + '），相鄰加成 +' + placement.adjacency +
          (placement.details.length ? '（' + placement.details.join('、') + '）' : ''));
      }
    }
  }
  return lines.join('\n');
};

civ.simulateAITurns = function (game, n) {
  var results = [];
  var turns = Math.max(1, Math.floor(num(n, 1)));
  for (var i = 0; i < turns; i++) {
    if (hasApi('simulateTurn')) {
      var r = callApi('simulateTurn', [game], null);
      results.push({ turn: num(game.turn), via: 'simulateTurn', result: r });
    } else {
      var turnReport = { turn: num(game.turn), via: 'aiTakeTurn', players: [] };
      allPlayers(game).forEach(function (p) {
        if (p.isHuman || !isAlivePlayer(p)) return;
        turnReport.players.push(civ.aiTakeTurn(game, p.id));
      });
      if (barbarianPlayer(game)) {
        turnReport.barbarians = civ.barbarianTurn(game);
      }
      game.turn = num(game.turn) + 1;
      results.push(turnReport);
    }
  }
  return results;
};

/* ============================================================
 * 區域選址與相鄰加成
 * ============================================================ */

var DISTRICT_ADJACENCY = {
  campus: [
    { test: function (t) { return isMountain(t); }, bonus: 1, label: '山岳' },
    { test: function (t) { return hasFeature(t, ['geothermal']); }, bonus: 2, label: '地熱' },
    { test: function (t) { return hasFeature(t, ['reef']); }, bonus: 2, label: '珊瑚礁' },
    { test: function (t) { return !!t.district; }, bonus: 0.5, label: '區域' }
  ],
  holy_site: [
    { test: function (t) { return isMountain(t); }, bonus: 1, label: '山岳' },
    { test: function (t) { return hasFeature(t, ['forest', 'woods']); }, bonus: 0.5, label: '森林' },
    { test: function (t) { return !!t.naturalWonder; }, bonus: 2, label: '自然奇觀' },
    { test: function (t) { return !!t.district; }, bonus: 0.5, label: '區域' }
  ],
  commercial_hub: [
    { test: function (t) { return !!(t.river || t.freshWater); }, bonus: 2, label: '河流' },
    { test: function (t) { return str(t.district).indexOf('harbor') >= 0; }, bonus: 2, label: '港口' },
    { test: function (t) { return !!t.district; }, bonus: 0.5, label: '區域' }
  ],
  harbor: [
    { test: function (t) { return !!t.cityId; }, bonus: 2, label: '市中心' },
    { test: function (t) { return hasFeature(t, ['reef']); }, bonus: 1, label: '珊瑚礁' },
    { test: function (t) { return !!t.resource && isWater(t); }, bonus: 1, label: '海洋資源' }
  ],
  industrial_zone: [
    { test: function (t) { return str(t.district).indexOf('aqueduct') >= 0; }, bonus: 2, label: '水道' },
    { test: function (t) { return str(t.district).indexOf('dam') >= 0; }, bonus: 2, label: '水壩' },
    { test: function (t) { return str(t.district).indexOf('canal') >= 0; }, bonus: 2, label: '運河' },
    { test: function (t) { return isStrategic(t); }, bonus: 1, label: '戰略資源' },
    { test: function (t) { return !!t.district; }, bonus: 0.5, label: '區域' }
  ],
  theater_square: [
    { test: function (t) { return !!t.wonder; }, bonus: 2, label: '奇觀' },
    { test: function (t) { return str(t.district).indexOf('entertainment') >= 0; }, bonus: 2, label: '娛樂區' },
    { test: function (t) { return !!t.district; }, bonus: 0.5, label: '區域' }
  ],
  encampment: [
    { test: function (t) { return !!t.district; }, bonus: 0.5, label: '區域' }
  ],
  entertainment_complex: [
    { test: function (t) { return !!t.district; }, bonus: 0.5, label: '區域' }
  ]
};
function districtAdjacency(game, districtType, q, r) {
  var rules = DISTRICT_ADJACENCY[districtType] || [];
  var total = 0;
  var details = [];
  neighbors(game, q, r).forEach(function (t) {
    rules.forEach(function (rule) {
      if (rule.test(t)) {
        total += rule.bonus;
        details.push(rule.label + ' +' + rule.bonus);
      }
    });
  });
  return { bonus: total, details: details };
}
civ.aiDistrictPlacement = function (game, pid, city, districtType) {
  if (!city) return null;
  var candidates = tilesWithin(game, city.q, city.r, 3, false).filter(function (t) {
    if (t.district || cityAt(game, t.q, t.r)) return false;
    if (districtType === 'harbor') return isWater(t) && isCoastal(game, t.q, t.r);
    if (isWater(t) || isMountain(t)) return false;
    var owner = tileOwner(t);
    return owner === null || owner === pid;
  });
  if (!candidates.length) return null;
  var scored = candidates.map(function (t) {
    var adj = districtAdjacency(game, districtType, t.q, t.r);
    var y = tileYieldsOf(game, t);
    var score = adj.bonus * 12;
    // 犧牲高產出地塊的機會成本。
    score -= yieldTotal(y) * 2.2;
    if (t.improvement) score -= 8;
    if (t.resource) score -= resourceValue(t) * 0.8;
    // 靠近市中心利於防禦與後續相鄰鏈。
    score -= hexDist(game, city.q, city.r, t.q, t.r) * 2;
    score += defensibility(game, t.q, t.r) * 0.8;
    if (districtType === 'encampment') {
      // 軍營放在朝向敵人的邊境方向。
      var nearestEnemy = minBy(enemyCities(game, pid), function (c) {
        return hexDist(game, t.q, t.r, c.q, c.r);
      });
      if (nearestEnemy) {
        score -= hexDist(game, t.q, t.r, nearestEnemy.q, nearestEnemy.r) * 1.2;
      }
      score += defensibility(game, t.q, t.r) * 1.6;
    }
    return { q: t.q, r: t.r, score: round2(score), adjacency: adj.bonus, details: adj.details };
  });
  scored = sortDesc(scored, function (s) { return s.score; });
  return scored[0];
};

/* ============================================================
 * 奇觀競賽評估：對手也在蓋同奇觀時估計勝算
 * ============================================================ */

function wonderRaceFactor(game, pid, wonderId, myTurns) {
  var factor = 0;
  var rivalsBuilding = 0;
  var fastestRival = Infinity;
  enemyCities(game, pid).forEach(function (c) {
    arr(c.productionQueue).forEach(function (item) {
      var id = str(productionItemId(item)).toLowerCase();
      if (id === wonderId) {
        rivalsBuilding++;
        var prod = Math.max(1, cityYieldsOf(game, c).production);
        var remaining = num(item && item.remaining, productionCost(item));
        fastestRival = Math.min(fastestRival, remaining / prod);
      }
    });
    if (includes(arr(c.wonders).map(function (x) { return str(x).toLowerCase(); }), wonderId)) {
      factor -= 200; // 已被建成
    }
  });
  if (rivalsBuilding > 0) {
    if (myTurns < fastestRival - 2) factor += 10;       // 領先，值得搶
    else if (myTurns > fastestRival + 3) factor -= 34;  // 大概率陪跑
    else factor -= 8;                                    // 勢均力敵
  }
  return factor;
}

/* ============================================================
 * 總督指派
 * ============================================================ */

var GOVERNOR_PROFILES = {
  magnus: { name: '馬格努斯', flavor: 'expansion', bestFor: ['production', 'balanced'] },
  liang: { name: '梁', flavor: 'gold', bestFor: ['gold'] },
  victor: { name: '維克多', flavor: 'defense', bestFor: ['military'] },
  amani: { name: '阿瑪尼', flavor: 'cityState', bestFor: [] },
  moksha: { name: '解脫', flavor: 'faith', bestFor: ['faith'] },
  reyna: { name: '蕾娜', flavor: 'gold', bestFor: ['gold', 'culture'] },
  pingala: { name: '平加拉', flavor: 'science', bestFor: ['science', 'culture'] }
};
function aiGovernors(game, pid, needs) {
  var player = getPlayer(game, pid);
  var actions = [];
  if (!player || !hasApi('assignGovernor')) return actions;
  var available = arr(player.governorsAvailable || player.unlockedGovernors);
  if (!available.length) return actions;
  var w = civ.aiPersonalityWeights(player, game);
  var cities = myCities(game, pid);
  available.forEach(function (govId) {
    var profile = GOVERNOR_PROFILES[str(govId).toLowerCase()];
    if (!profile) return;
    // 阿瑪尼派駐城邦。
    if (str(govId).toLowerCase() === 'amani') {
      var cs = maxBy(cityStates(game), function (c) {
        return num(obj(c.envoys)[pid]);
      });
      if (cs) {
        var okA = callApi('assignGovernor', [game, pid, govId, cs.id], null);
        if (okA !== false && okA !== null) {
          log(game, pid, '總督阿瑪尼派駐城邦爭取宗主權。');
          actions.push({ action: 'governor', governor: govId, target: cs.id });
        }
      }
      return;
    }
    var bestCity = maxBy(cities, function (city) {
      var role = civ.aiCityRole(game, city);
      var score = num(city.pop, 1) * 1.5;
      if (includes(profile.bestFor, role)) score += 22;
      score += num(w[profile.flavor], 1) * 5;
      if (city.governor) score -= 30;
      if (profile.flavor === 'defense') {
        score += (needs.threats.byCity[city.id] || 0) * 0.5;
        if (borderCity(game, city)) score += 10;
      }
      if (profile.flavor === 'expansion' && needs.stats.cities < needs.targetCities) {
        score += cityYieldsOf(game, city).production;
      }
      return score;
    });
    if (!bestCity || bestCity.governor) return;
    var ok = callApi('assignGovernor', [game, pid, govId, bestCity.id], null);
    if (ok !== false && ok !== null) {
      bestCity.governor = govId;
      log(game, pid, '總督' + profile.name + '派駐「' +
        str(bestCity.name, '城市') + '」。');
      actions.push({ action: 'governor', governor: govId, target: bestCity.id });
    }
  });
  return actions;
}

/* ============================================================
 * 諜報決策
 * ============================================================ */

function aiEspionage(game, pid, needs) {
  var player = getPlayer(game, pid);
  var actions = [];
  if (!player) return actions;
  var spies = myUnits(game, pid).filter(function (u) {
    return unitTypeId(u) === 'spy' && !u.mission && !u.aiMission;
  });
  if (!spies.length) return actions;
  var w = civ.aiPersonalityWeights(player, game);
  var path = player.aiVictoryPath;
  var targets = enemyCities(game, pid).filter(function (c) {
    var owner = getPlayer(game, c.owner);
    return owner && !owner.isCityState && !owner.isBarbarian;
  });
  if (!targets.length) return actions;
  spies.forEach(function (spy) {
    // 任務選擇：科技落後偷科技、缺錢偷金庫、戰時破壞生產、文化型偷偉作。
    var mission = 'steal_tech';
    var myTechs = countKnown(player.techs);
    var techLeader = maxBy(majorPlayers(game).filter(function (p) {
      return p.id !== pid;
    }), function (p) { return countKnown(p.techs); });
    if (needs.atWar && w.military > 1) mission = 'sabotage_production';
    else if (needs.bankruptRisk || num(player.gold) < 150) mission = 'siphon_funds';
    else if (path === 'culture') mission = 'steal_great_work';
    else if (techLeader && countKnown(techLeader.techs) <= myTechs) {
      mission = w.gold > 1.2 ? 'siphon_funds' : 'gain_sources';
    }
    var scored = targets.map(function (c) {
      var score = num(c.pop, 1) * 2 - distTo(game, spy, c) * 0.8;
      if (mission === 'steal_tech' && cityHasDistrict(c, ['campus'])) score += 26;
      if (mission === 'siphon_funds' && cityHasDistrict(c, ['commercial'])) score += 26;
      if (mission === 'sabotage_production' && cityHasDistrict(c, ['industrial'])) score += 26;
      if (mission === 'steal_great_work' && cityHasDistrict(c, ['theater'])) score += 26;
      if (c.isCapital) score += 8;
      if (atWar(game, pid, c.owner)) score += mission === 'sabotage_production' ? 14 : -10;
      score -= num(c.counterSpyLevel) * 12;
      return { city: c, score: score };
    });
    var best = maxBy(scored, function (s) { return s.score; });
    if (!best) return;
    var ok = callApi('assignSpyMission', [game, pid, spy.id, best.city.id, mission], null);
    if (ok === null) ok = callApi('spyMission', [game, spy.id, best.city.id, mission], null);
    if (ok !== false && ok !== null) {
      spy.aiMission = mission;
      log(game, pid, '間諜前往「' + str(best.city.name, '敵城') +
        '」執行任務：' + mission + '。');
      actions.push({ action: 'spy', mission: mission, target: best.city.id });
    }
  });
  return actions;
}

/* ============================================================
 * 緊急動員：首都/大城受威脅時改產軍事、買牆、徵召
 * ============================================================ */

function aiMobilization(game, pid, needs) {
  var actions = [];
  var threatened = needs.threats.mostThreatenedCity;
  if (!threatened || needs.threats.maxCityThreat < 70) return actions;
  var player = getPlayer(game, pid);
  log(game, pid, '「' + str(threatened.name, '城市') +
    '」面臨嚴重威脅（' + Math.round(needs.threats.maxCityThreat) + '），緊急動員！');
  // 受威脅城市改產守軍（若正在蓋奇觀/區域）。
  var queue = arr(threatened.productionQueue);
  var currentCat = queue.length
    ? productionCategory(typeof queue[0] === 'string' ? { id: queue[0] } : queue[0])
    : null;
  if (['wonder', 'district_other', 'project', 'settler'].indexOf(currentCat) >= 0) {
    var items = availableProductionFor(game, threatened)
      .filter(function (item) {
        return ['melee', 'ranged', 'walls'].indexOf(productionCategory(item)) >= 0;
      });
    if (items.length) {
      var best = maxBy(items, function (item) {
        return productionCategory(item) === 'walls' ? 50
          : productionCategory(item) === 'ranged' ? 40 : 34;
      });
      var ok = callApi('queueProduction', [game, threatened.id, productionItemId(best)], null);
      if (ok !== false && ok !== null) {
        actions.push({ action: 'emergencyProduce', item: productionItemId(best) });
      }
    }
  }
  // 金幣買牆/守軍。
  if (num(player && player.gold) > 200) {
    if (!cityHasBuilding(threatened, ['walls'])) {
      if (purchaseWith(game, pid, threatened.id, 'walls', 'gold')) {
        actions.push({ action: 'emergencyBuy', item: 'walls' });
      }
    } else if (purchaseWith(game, pid, threatened.id,
        needs.era >= 2 ? 'crossbowman' : 'archer', 'gold')) {
      actions.push({ action: 'emergencyBuy', item: 'ranged' });
    }
  }
  // 召回遠方攻擊部隊回防（標記駐軍）。
  var defenders = myUnits(game, pid).filter(function (u) {
    return isMilitary(u) && u.aiArmy === 'attack' &&
      distTo(game, u, threatened) <= 10;
  });
  defenders.slice(0, 3).forEach(function (u) {
    u.aiArmy = 'defense';
    u.aiGarrisonCity = threatened.id;
    actions.push({ action: 'recall', unit: u.id });
  });
  return actions;
}

/* ============================================================
 * 長期計畫記憶：跨回合追蹤目標與進度，供說明與決策參考
 * ============================================================ */

civ.aiPlan = function (game, pid) {
  var player = getPlayer(game, pid);
  if (!player) return null;
  var needs = empireNeeds(game, pid);
  var plan = player.aiPlanState || {};
  var turn = num(game.turn);
  var goals = [];
  if (needs.stats.cities < needs.targetCities) {
    goals.push({ kind: 'expand', text: '擴張至 ' + needs.targetCities + ' 城',
      progress: needs.stats.cities / Math.max(1, needs.targetCities) });
  }
  if (needs.armyGap > 0) {
    goals.push({ kind: 'army', text: '補充軍力缺口 ' + needs.armyGap + ' 單位',
      progress: clamp01(1 - needs.armyGap / Math.max(1, needs.armyTarget)) });
  }
  var path = player.aiVictoryPath || 'score';
  var pathGoal = {
    domination: '攻佔所有首都', science: '完成太空競賽',
    culture: '觀光超越所有文明', religion: '使所有文明改信我教',
    diplomacy: '累積外交勝利點數', score: '回合結束時分數領先'
  }[path];
  goals.push({ kind: 'victory', text: pathGoal, progress: clamp01(turn / 500) });
  if (!player.pantheonId && needs.faithPerTurn >= 0) {
    goals.push({ kind: 'pantheon', text: '創立萬神殿',
      progress: clamp01(num(player.faith) / 25) });
  }
  if (player.pantheonId && !player.religionId) {
    goals.push({ kind: 'religion', text: '創立宗教', progress: 0.4 });
  }
  plan = {
    updatedTurn: turn, victoryPath: path, goals: goals,
    targetCities: needs.targetCities,
    threatLevel: needs.threats.totalThreat > 80 ? '高'
      : needs.threats.totalThreat > 30 ? '中' : '低'
  };
  player.aiPlanState = plan;
  return plan;
};

// 對外暴露的輔助（供 UI/測試使用）。
civ.aiPersonalityName = personalityName;
civ.aiAgendaName = agendaName;
civ.aiUnitClass = unitClass;
civ.aiEmpireStats = empireStats;
civ.aiArmyCompositionGap = armyCompositionGap;

})();
