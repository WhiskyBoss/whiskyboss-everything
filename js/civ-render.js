var KOS = globalThis.KOS || (globalThis.KOS = {});
/* WhiskyBoss Everything #1002 — 文明模組渲染器 civ-render.js
   六角地圖、程序化圖示、城市橫幅、單位、霧、覆蓋圖層、小地圖與動畫。
   無圖片素材、無 DOM 載入相依；所有繪圖都在收到 ctx 的函式內進行。 */
(function () {
  'use strict';
  var civ = KOS.civ || (KOS.civ = {});

  /* ================= 基礎工具 ================= */
  var SQRT3 = Math.sqrt(3);
  var TAU = Math.PI * 2;
  var BASE_HEX = 38;

  function clamp(v, lo, hi) {
    v = Number(v);
    if (!isFinite(v)) return lo;
    return v < lo ? lo : (v > hi ? hi : v);
  }
  function lerp(a, b, t) { return a + (b - a) * t; }
  function invLerp(a, b, v) { return b === a ? 0 : (v - a) / (b - a); }
  function smoothstep(a, b, v) {
    var t = clamp(invLerp(a, b, v), 0, 1);
    return t * t * (3 - 2 * t);
  }
  function mod(n, m) { return ((n % m) + m) % m; }
  function isNum(v) { return typeof v === 'number' && isFinite(v); }
  function num(v, fallback) { return isNum(v) ? v : (fallback || 0); }
  function str(v, fallback) { return v == null ? (fallback || '') : String(v); }
  function arr(v) { return Array.isArray(v) ? v : []; }
  function keyOf(q, r) { return q + ',' + r; }
  function sameTile(a, b) {
    return !!a && !!b && a.q === b.q && a.r === b.r;
  }
  function dist2(ax, ay, bx, by) {
    var dx = ax - bx;
    var dy = ay - by;
    return dx * dx + dy * dy;
  }

  /* 確定性雜湊：同一座標永遠同一紋理，逐幀不閃爍 */
  function hash32(x, y, seed) {
    var h = Math.imul((x | 0) + 0x9e3779b9, 374761393);
    h ^= Math.imul((y | 0) + 0x85ebca6b, 668265263);
    h ^= Math.imul(((seed | 0) + 1) * 31, 1274126177);
    h = Math.imul(h ^ (h >>> 13), 1103515245);
    h ^= h >>> 16;
    return h >>> 0;
  }
  function hash01(x, y, seed) {
    return hash32(x, y, seed) / 4294967296;
  }
  function hashRange(x, y, seed, lo, hi) {
    return lo + hash01(x, y, seed) * (hi - lo);
  }
  function hashPick(list, x, y, seed) {
    if (!list || !list.length) return null;
    return list[hash32(x, y, seed) % list.length];
  }
  function stringHash(s) {
    var h = 2166136261;
    s = str(s);
    for (var i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  }

  /* ================= 顏色 ================= */
  var NAMED_COLORS = {
    black: '#000000', white: '#ffffff', red: '#d64541', blue: '#2e6fd8',
    green: '#3d9b4f', yellow: '#f2c531', orange: '#e67e22', purple: '#8e44ad',
    pink: '#e58bb1', brown: '#8a5a33', gray: '#8a8f98', grey: '#8a8f98',
    teal: '#159a8c', cyan: '#37b6c9', gold: '#d9a441', silver: '#c8ccd2'
  };

  function parseColor(color) {
    if (color && typeof color === 'object') {
      return {
        r: clamp(num(color.r), 0, 255),
        g: clamp(num(color.g), 0, 255),
        b: clamp(num(color.b), 0, 255),
        a: color.a == null ? 1 : clamp(num(color.a, 1), 0, 1)
      };
    }
    var s = str(color, '#888888').trim().toLowerCase();
    if (NAMED_COLORS[s]) s = NAMED_COLORS[s];
    var m = s.match(/^#([0-9a-f]{3,8})$/);
    if (m) {
      var hex = m[1];
      if (hex.length === 3 || hex.length === 4) {
        return {
          r: parseInt(hex[0] + hex[0], 16),
          g: parseInt(hex[1] + hex[1], 16),
          b: parseInt(hex[2] + hex[2], 16),
          a: hex.length === 4 ? parseInt(hex[3] + hex[3], 16) / 255 : 1
        };
      }
      if (hex.length === 6 || hex.length === 8) {
        return {
          r: parseInt(hex.slice(0, 2), 16),
          g: parseInt(hex.slice(2, 4), 16),
          b: parseInt(hex.slice(4, 6), 16),
          a: hex.length === 8 ? parseInt(hex.slice(6, 8), 16) / 255 : 1
        };
      }
    }
    m = s.match(/^rgba?\(([^)]+)\)$/);
    if (m) {
      var parts = m[1].split(',').map(function (p) { return parseFloat(p); });
      return {
        r: clamp(parts[0] || 0, 0, 255),
        g: clamp(parts[1] || 0, 0, 255),
        b: clamp(parts[2] || 0, 0, 255),
        a: parts.length > 3 ? clamp(parts[3], 0, 1) : 1
      };
    }
    return { r: 136, g: 136, b: 136, a: 1 };
  }
  function rgbString(c) {
    return 'rgb(' + Math.round(clamp(c.r, 0, 255)) + ',' +
      Math.round(clamp(c.g, 0, 255)) + ',' +
      Math.round(clamp(c.b, 0, 255)) + ')';
  }
  function rgbaString(c, alpha) {
    var a = alpha == null ? c.a : alpha;
    return 'rgba(' + Math.round(clamp(c.r, 0, 255)) + ',' +
      Math.round(clamp(c.g, 0, 255)) + ',' +
      Math.round(clamp(c.b, 0, 255)) + ',' + clamp(a, 0, 1) + ')';
  }
  function mixColor(a, b, t) {
    var ca = parseColor(a);
    var cb = parseColor(b);
    t = clamp(t, 0, 1);
    return rgbString({
      r: lerp(ca.r, cb.r, t),
      g: lerp(ca.g, cb.g, t),
      b: lerp(ca.b, cb.b, t)
    });
  }
  function shade(color, amount) {
    var c = parseColor(color);
    if (amount >= 0) {
      return rgbString({
        r: lerp(c.r, 255, amount),
        g: lerp(c.g, 255, amount),
        b: lerp(c.b, 255, amount)
      });
    }
    var t = 1 + amount;
    return rgbString({ r: c.r * t, g: c.g * t, b: c.b * t });
  }
  function withAlpha(color, alpha) {
    return rgbaString(parseColor(color), alpha);
  }
  function luminance(color) {
    var c = parseColor(color);
    return (0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b) / 255;
  }
  function readableOn(color) {
    return luminance(color) > 0.58 ? '#1d2430' : '#ffffff';
  }
  function rampColor(stops, t) {
    if (!stops.length) return '#888888';
    t = clamp(t, 0, 1);
    for (var i = 1; i < stops.length; i++) {
      if (t <= stops[i][0]) {
        var span = stops[i][0] - stops[i - 1][0] || 1;
        return mixColor(stops[i - 1][1], stops[i][1], (t - stops[i - 1][0]) / span);
      }
    }
    return stops[stops.length - 1][1];
  }

  /* ================= 地形與時代色票 ================= */
  var TERRAIN_STYLE = {
    ocean:      { label: '海洋', base: '#1d5f96', alt: '#256da8', edge: '#174d7c', deep: '#154a78', water: true },
    coast:      { label: '海岸', base: '#3d94c4', alt: '#4aa3cf', edge: '#2f7ca8', deep: '#2a74a0', water: true },
    lake:       { label: '湖泊', base: '#4aa8cf', alt: '#5ab4d8', edge: '#388cb4', deep: '#2f7ca8', water: true },
    grassland:  { label: '草原', base: '#7db35a', alt: '#87bd63', edge: '#679a49', deep: '#5d8f40' },
    plains:     { label: '平原', base: '#c9b36a', alt: '#d2bc76', edge: '#b09c55', deep: '#a08c48' },
    desert:     { label: '沙漠', base: '#e8cf8e', alt: '#eed69a', edge: '#d4b878', deep: '#c4a862' },
    tundra:     { label: '苔原', base: '#a8ad94', alt: '#b2b79e', edge: '#92987e', deep: '#82886e' },
    snow:       { label: '雪地', base: '#eef3f6', alt: '#f6fafc', edge: '#d4dee6', deep: '#c2d0dc' },
    mountain:   { label: '山脈', base: '#8d8578', alt: '#9a9284', edge: '#716a5e', deep: '#5f594e' },
    volcano:    { label: '火山', base: '#6e5a50', alt: '#7c665a', edge: '#57463e', deep: '#463830' }
  };
  var TERRAIN_ALIASES = {
    sea: 'ocean', deep_ocean: 'ocean', shallow: 'coast', coastal: 'coast',
    grass: 'grassland', plain: 'plains', sand: 'desert', ice: 'snow',
    mountains: 'mountain', peak: 'mountain', tundras: 'tundra'
  };
  var FEATURE_STYLE = {
    forest:      { label: '森林', color: '#2f6626', dark: '#214c1b', light: '#43843a' },
    woods:       { label: '森林', color: '#2f6626', dark: '#214c1b', light: '#43843a' },
    rainforest:  { label: '雨林', color: '#1f7a4d', dark: '#145c39', light: '#2f9e68' },
    jungle:      { label: '雨林', color: '#1f7a4d', dark: '#145c39', light: '#2f9e68' },
    marsh:       { label: '沼澤', color: '#6d8f5a', dark: '#4f6e40', light: '#8aa874' },
    oasis:       { label: '綠洲', color: '#3fa8c9', dark: '#2a7ca0', light: '#69c4de' },
    floodplains: { label: '氾濫平原', color: '#9fbf6a', dark: '#7ba34e', light: '#bcd68c' },
    floodplain:  { label: '氾濫平原', color: '#9fbf6a', dark: '#7ba34e', light: '#bcd68c' },
    reef:        { label: '礁石', color: '#e58bb1', dark: '#c96a92', light: '#f4b3cc' },
    ice:         { label: '冰層', color: '#dff2fa', dark: '#b8dcee', light: '#ffffff' },
    volcano:     { label: '火山', color: '#c7512f', dark: '#6e3a2a', light: '#f08a3c' },
    geothermal:  { label: '地熱裂縫', color: '#d97b36', dark: '#8a4a20', light: '#f4c46a' },
    cliffs:      { label: '懸崖', color: '#9a8a76', dark: '#6e6050', light: '#bcae96' },
    cataract:    { label: '瀑布', color: '#7fcbe8', dark: '#4a9ec4', light: '#c8ecfa' }
  };
  var ERA_PALETTES = {
    ancient:    { label: '遠古時代', roof: '#b5523c', wall: '#eadfc6', accent: '#c9a441', banner: '#7a4a2a' },
    classical:  { label: '古典時代', roof: '#a84a3a', wall: '#f2ead8', accent: '#d9b84a', banner: '#5a6e8a' },
    medieval:   { label: '中世紀', roof: '#6e5a8a', wall: '#ddd2bc', accent: '#b8a86a', banner: '#6e3a4a' },
    renaissance:{ label: '文藝復興', roof: '#9c5a34', wall: '#f0e2cc', accent: '#c9862f', banner: '#3a6e6a' },
    industrial: { label: '工業時代', roof: '#5a5e66', wall: '#c4b8a8', accent: '#c96a2f', banner: '#4a4a52' },
    modern:     { label: '現代', roof: '#3e5a78', wall: '#d6dee6', accent: '#37b6c9', banner: '#2a3a52' },
    atomic:     { label: '原子時代', roof: '#46586a', wall: '#ccd6de', accent: '#e0a83a', banner: '#33404e' },
    information:{ label: '資訊時代', roof: '#2e6e8a', wall: '#dceaf2', accent: '#3fd2c9', banner: '#1e3a52' },
    future:     { label: '未來時代', roof: '#5a4a9e', wall: '#e2def6', accent: '#7fe8d8', banner: '#322a66' }
  };
  var PLAYER_FALLBACK = [
    '#d64541', '#2e6fd8', '#3d9b4f', '#f2c531', '#8e44ad', '#e67e22',
    '#159a8c', '#e58bb1', '#7a8a99', '#b03a5a', '#4a7a2f', '#2a4a8a',
    '#c9862f', '#5a9e9e', '#9e3a3a', '#6a5acd'
  ];
  var YIELD_STYLE = {
    food:       { label: '食物', color: '#7fbf4d', icon: '🌾' },
    production: { label: '生產力', color: '#c97b3a', icon: '⚙' },
    gold:       { label: '金幣', color: '#e8c33a', icon: '◉' },
    science:    { label: '科技', color: '#3a8ad8', icon: '⚗' },
    culture:    { label: '文化', color: '#b45ac9', icon: '♪' },
    faith:      { label: '信仰', color: '#e8e4da', icon: '✦' },
    housing:    { label: '住房', color: '#d98a6a', icon: '⌂' },
    amenity:    { label: '宜居度', color: '#e58bb1', icon: '♥' },
    appeal:     { label: '魅力', color: '#69c48a', icon: '❀' },
    tourism:    { label: '旅遊', color: '#37b6c9', icon: '✈' },
    power:      { label: '電力', color: '#f2e14a', icon: '⚡' }
  };

  function normalizeId(v) {
    return str(v).trim().toLowerCase().replace(/[\s-]+/g, '_');
  }
  function terrainId(tileOrId) {
    var raw = tileOrId && typeof tileOrId === 'object'
      ? (tileOrId.terrain || tileOrId.type || 'grassland')
      : tileOrId;
    var id = normalizeId(raw || 'grassland');
    return TERRAIN_ALIASES[id] || id;
  }
  function featureId(tile) {
    if (!tile || typeof tile !== 'object') return '';
    return normalizeId(tile.feature || '');
  }
  function eraPalette(era) {
    var id = normalizeId(era || 'ancient');
    if (ERA_PALETTES[id]) return ERA_PALETTES[id];
    var keys = Object.keys(ERA_PALETTES);
    var n = parseInt(id, 10);
    if (isFinite(n)) return ERA_PALETTES[keys[clamp(n, 0, keys.length - 1)]];
    return ERA_PALETTES.ancient;
  }

  /* ================= 資料存取（呼叫時讀取，容錯） ================= */
  function dataTable(name) {
    var t = civ[name];
    if (!t) return null;
    if (Array.isArray(t)) {
      var map = {};
      for (var i = 0; i < t.length; i++) {
        if (t[i] && t[i].id != null) map[normalizeId(t[i].id)] = t[i];
      }
      return map;
    }
    return typeof t === 'object' ? t : null;
  }
  function dataDef(tableName, id) {
    if (id == null) return null;
    if (typeof id === 'object') return id;
    var table = dataTable(tableName);
    if (!table) return null;
    var key = normalizeId(id);
    return table[key] || table[id] || table[str(id)] || null;
  }
  function defLabel(def, fallback) {
    if (!def) return fallback || '';
    return str(def.nameZh || def.zh || def.labelZh || def.name || def.label || def.title, fallback || '');
  }
  function defIcon(def, fallback) {
    if (!def) return fallback || '';
    return str(def.icon || def.emoji || def.glyph || def.symbol, fallback || '');
  }
  function defColor(def, fallback) {
    if (!def) return fallback || '#888888';
    return str(def.color || def.colour || def.tint, fallback || '#888888');
  }

  function playerById(game, pid) {
    if (!game || pid == null) return null;
    var players = game.players;
    if (!players) return null;
    if (Array.isArray(players)) {
      for (var i = 0; i < players.length; i++) {
        if (players[i] && String(players[i].id) === String(pid)) return players[i];
      }
      return players[pid] || null;
    }
    return players[pid] || players[String(pid)] || null;
  }
  function cityById(game, cid) {
    if (!game || cid == null) return null;
    var cities = game.cities;
    if (!cities) return null;
    if (Array.isArray(cities)) {
      for (var i = 0; i < cities.length; i++) {
        if (cities[i] && String(cities[i].id) === String(cid)) return cities[i];
      }
      return null;
    }
    return cities[cid] || cities[String(cid)] || null;
  }
  function unitById(game, uid) {
    if (!game || uid == null) return null;
    var units = game.units;
    if (!units) return null;
    if (Array.isArray(units)) {
      for (var i = 0; i < units.length; i++) {
        if (units[i] && String(units[i].id) === String(uid)) return units[i];
      }
      return null;
    }
    return units[uid] || units[String(uid)] || null;
  }
  function allCities(game) {
    if (!game || !game.cities) return [];
    return Array.isArray(game.cities) ? game.cities : Object.values(game.cities);
  }
  function allUnits(game) {
    if (!game || !game.units) return [];
    return Array.isArray(game.units) ? game.units : Object.values(game.units);
  }
  function allPlayers(game) {
    if (!game || !game.players) return [];
    return Array.isArray(game.players) ? game.players : Object.values(game.players);
  }

  civ.playerColor = function (gameOrPlayer, pid) {
    var player = null;
    if (gameOrPlayer && typeof gameOrPlayer === 'object' &&
        (gameOrPlayer.players || gameOrPlayer.map)) {
      player = playerById(gameOrPlayer, pid);
    } else if (gameOrPlayer && typeof gameOrPlayer === 'object') {
      player = gameOrPlayer;
    }
    if (player && player.color) return str(player.color);
    if (player && player.colour) return str(player.colour);
    var def = player ? dataDef('CIVS', player.civId || player.civ) : null;
    if (def && def.color) return str(def.color);
    var n = player && isNum(player.id) ? player.id : (isNum(pid) ? pid : 0);
    return PLAYER_FALLBACK[mod(Math.round(n), PLAYER_FALLBACK.length)];
  };
  civ.playerName = function (game, pid) {
    var p = playerById(game, pid);
    if (!p) return '未知文明';
    return str(p.nameZh || p.name || p.leaderName || ('玩家 ' + p.id));
  };

  /* 地磚顏色快取：地形+特徵+雜湊桶，避免每幀重算混色 */
  var tileColorCache = new Map();
  civ.clearRenderCache = function () { tileColorCache.clear(); };
  civ.renderCacheStats = function () {
    return { tileColors: tileColorCache.size };
  };

  civ.terrainColor = function (tileOrId, q, r) {
    var id = terrainId(tileOrId);
    var style = TERRAIN_STYLE[id];
    var def = dataDef('TERRAINS', id);
    var base = defColor(def, style ? style.base : '#7db35a');
    if (!isNum(q) || !isNum(r)) return base;
    var bucket = Math.floor(hash01(q, r, 7) * 6);
    var feature = tileOrId && typeof tileOrId === 'object' ? featureId(tileOrId) : '';
    var cacheKey = id + '|' + feature + '|' + bucket + '|' + base;
    var cached = tileColorCache.get(cacheKey);
    if (cached) return cached;
    var alt = style ? style.alt : shade(base, 0.08);
    var color = mixColor(base, alt, bucket / 5);
    if (feature === 'floodplains' || feature === 'floodplain') {
      color = mixColor(color, '#9fbf6a', 0.45);
    } else if (feature === 'marsh') {
      color = mixColor(color, '#6d8f5a', 0.4);
    } else if (feature === 'ice') {
      color = mixColor(color, '#dff2fa', 0.75);
    } else if (feature === 'forest' || feature === 'woods' || feature === 'rainforest' || feature === 'jungle') {
      color = mixColor(color, '#3d6e33', 0.28);
    }
    if (tileColorCache.size > 4096) tileColorCache.clear();
    tileColorCache.set(cacheKey, color);
    return color;
  };
  civ.terrainLabel = function (tileOrId) {
    var id = terrainId(tileOrId);
    var def = dataDef('TERRAINS', id);
    if (def) return defLabel(def, id);
    return TERRAIN_STYLE[id] ? TERRAIN_STYLE[id].label : id;
  };
  civ.featureLabel = function (tileOrId) {
    var id = typeof tileOrId === 'object' ? featureId(tileOrId) : normalizeId(tileOrId);
    if (!id) return '';
    var def = dataDef('FEATURES', id);
    if (def) return defLabel(def, id);
    return FEATURE_STYLE[id] ? FEATURE_STYLE[id].label : id;
  };
  civ.isWaterTerrain = function (tileOrId) {
    var id = terrainId(tileOrId);
    var def = dataDef('TERRAINS', id);
    if (def && typeof def.water === 'boolean') return def.water;
    if (def && def.domain) return normalizeId(def.domain) === 'sea';
    return !!(TERRAIN_STYLE[id] && TERRAIN_STYLE[id].water);
  };

  /* ================= 六角幾何（pointy-top 軸向座標） ================= */
  var HEX_DIRS = [
    { q: 1, r: 0 }, { q: 1, r: -1 }, { q: 0, r: -1 },
    { q: -1, r: 0 }, { q: -1, r: 1 }, { q: 0, r: 1 }
  ];
  var HEX_DIR_NAMES = ['東', '東北', '西北', '西', '西南', '東南'];
  civ.HEX_DIRS = HEX_DIRS;
  civ.BASE_HEX_SIZE = BASE_HEX;

  civ.hexSizeForZoom = function (zoom) {
    return BASE_HEX * clamp(num(zoom, 1), 0.05, 8);
  };
  civ.hexToPixel = function (q, r, size) {
    if (q && typeof q === 'object') {
      size = r;
      r = q.r;
      q = q.q;
    }
    size = isNum(size) && size > 0 ? size : BASE_HEX;
    return {
      x: size * SQRT3 * (num(q) + num(r) / 2),
      y: size * 1.5 * num(r)
    };
  };
  function cubeRound(q, r) {
    var x = q;
    var z = r;
    var y = -x - z;
    var rx = Math.round(x);
    var ry = Math.round(y);
    var rz = Math.round(z);
    var dx = Math.abs(rx - x);
    var dy = Math.abs(ry - y);
    var dz = Math.abs(rz - z);
    if (dx > dy && dx > dz) rx = -ry - rz;
    else if (dy > dz) ry = -rx - rz;
    else rz = -rx - ry;
    return { q: rx, r: rz };
  }
  civ.pixelToHex = function (x, y, size) {
    if (x && typeof x === 'object') {
      size = y;
      y = x.y;
      x = x.x;
    }
    size = isNum(size) && size > 0 ? size : BASE_HEX;
    var q = (SQRT3 / 3 * num(x) - 1 / 3 * num(y)) / size;
    var r = (2 / 3 * num(y)) / size;
    return cubeRound(q, r);
  };
  civ.hexCorners = function (cx, cy, size, inset) {
    size = (isNum(size) && size > 0 ? size : BASE_HEX) - num(inset);
    var pts = [];
    for (var i = 0; i < 6; i++) {
      var angle = Math.PI / 180 * (60 * i - 30);
      pts.push({
        x: cx + size * Math.cos(angle),
        y: cy + size * Math.sin(angle)
      });
    }
    return pts;
  };
  civ.hexNeighbor = function (q, r, dir) {
    if (q && typeof q === 'object') {
      dir = r;
      r = q.r;
      q = q.q;
    }
    var d = HEX_DIRS[mod(Math.round(num(dir)), 6)];
    return { q: q + d.q, r: r + d.r };
  };
  civ.hexNeighbors = function (q, r) {
    if (q && typeof q === 'object') { r = q.r; q = q.q; }
    return HEX_DIRS.map(function (d) { return { q: q + d.q, r: r + d.r }; });
  };
  civ.hexDistance = function (a, b, c, d) {
    var aq, ar, bq, br;
    if (a && typeof a === 'object' && b && typeof b === 'object') {
      aq = a.q; ar = a.r; bq = b.q; br = b.r;
    } else {
      aq = a; ar = b; bq = c; br = d;
    }
    var dq = aq - bq;
    var dr = ar - br;
    return (Math.abs(dq) + Math.abs(dr) + Math.abs(dq + dr)) / 2;
  };
  civ.hexRing = function (center, radius) {
    radius = Math.max(0, Math.round(num(radius)));
    if (radius === 0) return [{ q: center.q, r: center.r }];
    var results = [];
    var hex = {
      q: center.q + HEX_DIRS[4].q * radius,
      r: center.r + HEX_DIRS[4].r * radius
    };
    for (var side = 0; side < 6; side++) {
      for (var i = 0; i < radius; i++) {
        results.push({ q: hex.q, r: hex.r });
        hex = { q: hex.q + HEX_DIRS[side].q, r: hex.r + HEX_DIRS[side].r };
      }
    }
    return results;
  };
  civ.hexRange = function (center, radius) {
    radius = Math.max(0, Math.round(num(radius)));
    var results = [];
    for (var dq = -radius; dq <= radius; dq++) {
      var lo = Math.max(-radius, -dq - radius);
      var hi = Math.min(radius, -dq + radius);
      for (var dr = lo; dr <= hi; dr++) {
        results.push({ q: center.q + dq, r: center.r + dr });
      }
    }
    return results;
  };
  civ.hexLine = function (a, b) {
    var n = civ.hexDistance(a, b);
    if (n === 0) return [{ q: a.q, r: a.r }];
    var results = [];
    for (var i = 0; i <= n; i++) {
      var t = i / n;
      results.push(cubeRound(lerp(a.q, b.q, t), lerp(a.r, b.r, t)));
    }
    return results;
  };
  civ.hexDirectionName = function (dir) {
    return HEX_DIR_NAMES[mod(Math.round(num(dir)), 6)];
  };
  /* 兩相鄰格共用邊的兩端點（世界座標），供河流與邊界使用 */
  function hexEdgePoints(cx, cy, size, dir) {
    var corners = civ.hexCorners(cx, cy, size, 0);
    /* dir 0=東邊由角 0-1，依序旋轉 */
    var a = corners[mod(dir, 6)];
    var b = corners[mod(dir + 1, 6)];
    return [a, b];
  }
  function edgeMidpoint(cx, cy, size, dir) {
    var pts = hexEdgePoints(cx, cy, size, dir);
    return { x: (pts[0].x + pts[1].x) / 2, y: (pts[0].y + pts[1].y) / 2 };
  }

  /* ================= 地圖存取 ================= */
  function mapTiles(game) {
    if (!game || !game.map) return [];
    var tiles = game.map.tiles;
    if (Array.isArray(tiles)) return tiles;
    if (tiles && typeof tiles === 'object') return Object.values(tiles);
    return [];
  }
  var tileIndexCache = typeof WeakMap !== 'undefined' ? new WeakMap() : null;
  function tileIndex(game) {
    var tiles = mapTiles(game);
    if (tileIndexCache && game && game.map) {
      var hit = tileIndexCache.get(game.map);
      if (hit && hit.count === tiles.length && hit.tiles === tiles) return hit.index;
    }
    var index = {};
    for (var i = 0; i < tiles.length; i++) {
      var t = tiles[i];
      if (t && isNum(t.q) && isNum(t.r)) index[keyOf(t.q, t.r)] = t;
    }
    if (tileIndexCache && game && game.map) {
      tileIndexCache.set(game.map, { count: tiles.length, tiles: tiles, index: index });
    }
    return index;
  }
  function getTile(game, q, r) {
    if (q && typeof q === 'object') { r = q.r; q = q.q; }
    if (!game || !isNum(q) || !isNum(r)) return null;
    return tileIndex(game)[keyOf(q, r)] || null;
  }
  civ.getTile = getTile;
  function mapBounds(game) {
    var w = game && game.map ? num(game.map.w || game.map.width) : 0;
    var h = game && game.map ? num(game.map.h || game.map.height) : 0;
    if (w > 0 && h > 0) return { w: w, h: h, minQ: 0, minR: 0, maxQ: w - 1, maxR: h - 1 };
    var tiles = mapTiles(game);
    var minQ = 0, minR = 0, maxQ = 0, maxR = 0;
    for (var i = 0; i < tiles.length; i++) {
      var t = tiles[i];
      if (!t) continue;
      if (i === 0 || t.q < minQ) minQ = t.q;
      if (i === 0 || t.r < minR) minR = t.r;
      if (i === 0 || t.q > maxQ) maxQ = t.q;
      if (i === 0 || t.r > maxR) maxR = t.r;
    }
    return {
      w: maxQ - minQ + 1, h: maxR - minR + 1,
      minQ: minQ, minR: minR, maxQ: maxQ, maxR: maxR
    };
  }
  civ.mapBounds = mapBounds;
  function worldBounds(game, size) {
    var b = mapBounds(game);
    var pts = [
      civ.hexToPixel(b.minQ, b.minR, size),
      civ.hexToPixel(b.maxQ, b.minR, size),
      civ.hexToPixel(b.minQ, b.maxR, size),
      civ.hexToPixel(b.maxQ, b.maxR, size)
    ];
    var minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    pts.forEach(function (p) {
      minX = Math.min(minX, p.x - size);
      minY = Math.min(minY, p.y - size);
      maxX = Math.max(maxX, p.x + size);
      maxY = Math.max(maxY, p.y + size);
    });
    return { minX: minX, minY: minY, maxX: maxX, maxY: maxY, width: maxX - minX, height: maxY - minY };
  }

  /* ================= 相機 ================= */
  civ.createCamera = function (opts) {
    opts = opts || {};
    var cam = {
      x: num(opts.x), y: num(opts.y),
      zoom: clamp(num(opts.zoom, 1), 0.12, 4),
      minZoom: clamp(num(opts.minZoom, 0.12), 0.03, 2),
      maxZoom: clamp(num(opts.maxZoom, 4), 0.5, 8)
    };
    cam.hexSize = function () { return civ.hexSizeForZoom(cam.zoom); };
    cam.screenToWorld = function (sx, sy, viewW, viewH) {
      return {
        x: cam.x + (num(sx) - num(viewW) / 2) / cam.zoom,
        y: cam.y + (num(sy) - num(viewH) / 2) / cam.zoom
      };
    };
    cam.worldToScreen = function (wx, wy, viewW, viewH) {
      return {
        x: (num(wx) - cam.x) * cam.zoom + num(viewW) / 2,
        y: (num(wy) - cam.y) * cam.zoom + num(viewH) / 2
      };
    };
    cam.panBy = function (dxScreen, dyScreen) {
      cam.x -= num(dxScreen) / cam.zoom;
      cam.y -= num(dyScreen) / cam.zoom;
      return cam;
    };
    cam.panTo = function (wx, wy) {
      cam.x = num(wx);
      cam.y = num(wy);
      return cam;
    };
    cam.centerOnTile = function (q, r) {
      var p = civ.hexToPixel(q, r, BASE_HEX);
      cam.x = p.x;
      cam.y = p.y;
      return cam;
    };
    cam.zoomAt = function (factor, sx, sy, viewW, viewH) {
      var before = cam.screenToWorld(sx, sy, viewW, viewH);
      cam.zoom = clamp(cam.zoom * num(factor, 1), cam.minZoom, cam.maxZoom);
      var after = cam.screenToWorld(sx, sy, viewW, viewH);
      cam.x += before.x - after.x;
      cam.y += before.y - after.y;
      return cam;
    };
    cam.setZoom = function (zoom, sx, sy, viewW, viewH) {
      if (isNum(sx) && isNum(sy) && viewW) {
        return cam.zoomAt(clamp(num(zoom, 1), cam.minZoom, cam.maxZoom) / cam.zoom, sx, sy, viewW, viewH);
      }
      cam.zoom = clamp(num(zoom, 1), cam.minZoom, cam.maxZoom);
      return cam;
    };
    cam.clampToMap = function (game, viewW, viewH, margin) {
      if (!game) return cam;
      var b = worldBounds(game, BASE_HEX);
      var m = isNum(margin) ? margin : BASE_HEX * 2;
      var halfW = viewW ? num(viewW) / 2 / cam.zoom : 0;
      var halfH = viewH ? num(viewH) / 2 / cam.zoom : 0;
      var loX = b.minX - m + Math.min(halfW, b.width / 2);
      var hiX = b.maxX + m - Math.min(halfW, b.width / 2);
      var loY = b.minY - m + Math.min(halfH, b.height / 2);
      var hiY = b.maxY + m - Math.min(halfH, b.height / 2);
      cam.x = loX <= hiX ? clamp(cam.x, loX, hiX) : (b.minX + b.maxX) / 2;
      cam.y = loY <= hiY ? clamp(cam.y, loY, hiY) : (b.minY + b.maxY) / 2;
      return cam;
    };
    cam.visibleTileRange = function (viewW, viewH, pad) {
      return civ.visibleTileRange(cam, viewW, viewH, pad);
    };
    cam.screenToTile = function (sx, sy, viewW, viewH) {
      var w = cam.screenToWorld(sx, sy, viewW, viewH);
      return civ.pixelToHex(w.x, w.y, BASE_HEX);
    };
    cam.tileToScreen = function (q, r, viewW, viewH) {
      var p = civ.hexToPixel(q, r, BASE_HEX);
      return cam.worldToScreen(p.x, p.y, viewW, viewH);
    };
    cam.clone = function () {
      return civ.createCamera({
        x: cam.x, y: cam.y, zoom: cam.zoom,
        minZoom: cam.minZoom, maxZoom: cam.maxZoom
      });
    };
    return cam;
  };
  function asCamera(camera) {
    if (camera && typeof camera.screenToWorld === 'function') return camera;
    return civ.createCamera(camera || {});
  }
  civ.visibleTileRange = function (camera, viewW, viewH, pad) {
    var cam = asCamera(camera);
    pad = isNum(pad) ? pad : 2;
    var corners = [
      cam.screenToWorld(0, 0, viewW, viewH),
      cam.screenToWorld(viewW, 0, viewW, viewH),
      cam.screenToWorld(0, viewH, viewW, viewH),
      cam.screenToWorld(viewW, viewH, viewW, viewH)
    ];
    var minQ = Infinity, maxQ = -Infinity, minR = Infinity, maxR = -Infinity;
    corners.forEach(function (p) {
      var h = civ.pixelToHex(p.x, p.y, BASE_HEX);
      minQ = Math.min(minQ, h.q);
      maxQ = Math.max(maxQ, h.q);
      minR = Math.min(minR, h.r);
      maxR = Math.max(maxR, h.r);
    });
    return {
      minQ: minQ - pad - 2, maxQ: maxQ + pad + 2,
      minR: minR - pad, maxR: maxR + pad
    };
  };
  civ.screenToTile = function (camera, sx, sy, viewW, viewH) {
    return asCamera(camera).screenToTile(sx, sy, viewW, viewH);
  };
  civ.tileToScreen = function (camera, q, r, viewW, viewH) {
    return asCamera(camera).tileToScreen(q, r, viewW, viewH);
  };
  civ.fitCameraToMap = function (game, viewW, viewH) {
    var b = worldBounds(game, BASE_HEX);
    var zoom = Math.min(
      num(viewW, 800) / Math.max(1, b.width),
      num(viewH, 600) / Math.max(1, b.height)
    );
    return civ.createCamera({
      x: (b.minX + b.maxX) / 2,
      y: (b.minY + b.maxY) / 2,
      zoom: clamp(zoom, 0.12, 2)
    });
  };

  /* ================= Canvas 基礎圖形 ================= */
  function setFill(ctx, color) { ctx.fillStyle = color; }
  function setStroke(ctx, color, width) {
    ctx.strokeStyle = color;
    ctx.lineWidth = isNum(width) ? width : 1;
  }
  function pathPoly(ctx, pts) {
    if (!pts.length) return;
    ctx.beginPath();
    ctx.moveTo(pts[0].x, pts[0].y);
    for (var i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
    ctx.closePath();
  }
  function fillPoly(ctx, pts, color) {
    pathPoly(ctx, pts);
    setFill(ctx, color);
    ctx.fill();
  }
  function strokePoly(ctx, pts, color, width) {
    pathPoly(ctx, pts);
    setStroke(ctx, color, width);
    ctx.stroke();
  }
  function circle(ctx, x, y, radius, color) {
    ctx.beginPath();
    ctx.arc(x, y, Math.max(0.1, radius), 0, TAU);
    setFill(ctx, color);
    ctx.fill();
  }
  function ring(ctx, x, y, radius, color, width) {
    ctx.beginPath();
    ctx.arc(x, y, Math.max(0.1, radius), 0, TAU);
    setStroke(ctx, color, width);
    ctx.stroke();
  }
  function ellipse(ctx, x, y, rx, ry, color, rotation) {
    ctx.beginPath();
    if (typeof ctx.ellipse === 'function') {
      ctx.ellipse(x, y, Math.max(0.1, rx), Math.max(0.1, ry), rotation || 0, 0, TAU);
    } else {
      ctx.arc(x, y, Math.max(0.1, (rx + ry) / 2), 0, TAU);
    }
    setFill(ctx, color);
    ctx.fill();
  }
  function line(ctx, x1, y1, x2, y2, color, width) {
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    setStroke(ctx, color, width);
    ctx.stroke();
  }
  function polyline(ctx, pts, color, width) {
    if (pts.length < 2) return;
    ctx.beginPath();
    ctx.moveTo(pts[0].x, pts[0].y);
    for (var i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
    setStroke(ctx, color, width);
    ctx.stroke();
  }
  function curve(ctx, x1, y1, cx, cy, x2, y2, color, width) {
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    if (typeof ctx.quadraticCurveTo === 'function') ctx.quadraticCurveTo(cx, cy, x2, y2);
    else ctx.lineTo(x2, y2);
    setStroke(ctx, color, width);
    ctx.stroke();
  }
  function rect(ctx, x, y, w, h, color) {
    setFill(ctx, color);
    ctx.fillRect(x, y, w, h);
  }
  function roundRectPath(ctx, x, y, w, h, radius) {
    var r = Math.min(radius || 4, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + w - r, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + r);
    ctx.lineTo(x + w, y + h - r);
    ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    ctx.lineTo(x + r, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - r);
    ctx.lineTo(x, y + r);
    ctx.quadraticCurveTo(x, y, x + r, y);
    ctx.closePath();
  }
  function roundRect(ctx, x, y, w, h, radius, color, strokeColor, strokeWidth) {
    roundRectPath(ctx, x, y, w, h, radius);
    setFill(ctx, color);
    ctx.fill();
    if (strokeColor) {
      setStroke(ctx, strokeColor, strokeWidth || 1);
      ctx.stroke();
    }
  }
  function text(ctx, value, x, y, size, color, align, weight) {
    ctx.font = (weight || '600') + ' ' + Math.max(6, size) + 'px "Noto Sans TC", "Microsoft JhengHei", sans-serif';
    ctx.textAlign = align || 'center';
    ctx.textBaseline = 'middle';
    setFill(ctx, color || '#ffffff');
    ctx.fillText(str(value), x, y);
  }
  function textWidth(ctx, value, size, weight) {
    ctx.font = (weight || '600') + ' ' + Math.max(6, size) + 'px "Noto Sans TC", "Microsoft JhengHei", sans-serif';
    if (typeof ctx.measureText === 'function') {
      var m = ctx.measureText(str(value));
      if (m && isNum(m.width)) return m.width;
    }
    return str(value).length * size * 0.95;
  }
  function star(ctx, x, y, outer, inner, color, points, rotation) {
    points = points || 5;
    var pts = [];
    for (var i = 0; i < points * 2; i++) {
      var radius = i % 2 === 0 ? outer : inner;
      var angle = (rotation || -Math.PI / 2) + i * Math.PI / points;
      pts.push({ x: x + Math.cos(angle) * radius, y: y + Math.sin(angle) * radius });
    }
    fillPoly(ctx, pts, color);
  }
  function diamond(ctx, x, y, w, h, color) {
    fillPoly(ctx, [
      { x: x, y: y - h }, { x: x + w, y: y },
      { x: x, y: y + h }, { x: x - w, y: y }
    ], color);
  }
  function triangle(ctx, x, y, w, h, color) {
    fillPoly(ctx, [
      { x: x, y: y - h / 2 }, { x: x + w / 2, y: y + h / 2 },
      { x: x - w / 2, y: y + h / 2 }
    ], color);
  }
  function hexPath(ctx, cx, cy, size, inset) {
    pathPoly(ctx, civ.hexCorners(cx, cy, size, inset || 0));
  }
  function fillHex(ctx, cx, cy, size, color, inset) {
    hexPath(ctx, cx, cy, size, inset);
    setFill(ctx, color);
    ctx.fill();
  }
  function strokeHex(ctx, cx, cy, size, color, width, inset) {
    hexPath(ctx, cx, cy, size, inset);
    setStroke(ctx, color, width);
    ctx.stroke();
  }
  function shadowEllipse(ctx, x, y, rx, ry, alpha) {
    ellipse(ctx, x, y, rx, ry, 'rgba(20,26,20,' + clamp(alpha == null ? 0.18 : alpha, 0, 1) + ')');
  }
  function withClipHex(ctx, cx, cy, size, fn) {
    if (typeof ctx.save !== 'function' || typeof ctx.clip !== 'function') {
      fn();
      return;
    }
    ctx.save();
    hexPath(ctx, cx, cy, size, 0.5);
    ctx.clip();
    fn();
    ctx.restore();
  }

  /* ================= 可見度 ================= */
  function visibilitySet(game, pid) {
    if (!game || pid == null || !game.visibility) return null;
    var vis = game.visibility;
    var entry = null;
    if (Array.isArray(vis)) entry = vis[pid];
    else if (typeof vis === 'object') entry = vis[pid] || vis[String(pid)];
    if (entry == null && (vis instanceof Set || Array.isArray(vis) && typeof vis[0] === 'string')) {
      entry = vis;
    }
    return entry == null ? null : entry;
  }
  function tileVisibility(game, tile, pid) {
    if (!tile) return 'unexplored';
    if (pid == null) return 'visible';
    if (tile.owner != null && String(tile.owner) === String(pid)) return 'visible';
    var entry = visibilitySet(game, pid);
    var k = keyOf(tile.q, tile.r);
    if (entry != null) {
      if (entry instanceof Set) {
        if (entry.has(k)) return 'visible';
      } else if (Array.isArray(entry)) {
        if (entry.indexOf(k) >= 0) return 'visible';
        var row = entry[tile.r];
        if (Array.isArray(row) && row[tile.q]) {
          return row[tile.q] === 2 || row[tile.q] === 'visible' ? 'visible' : 'explored';
        }
        if (typeof entry[0] === 'object') {
          for (var i = 0; i < entry.length; i++) {
            if (entry[i] && entry[i].q === tile.q && entry[i].r === tile.r) return 'visible';
          }
        }
      } else if (typeof entry === 'object') {
        var v = entry[k];
        if (v === true || v === 2 || v === 'visible') return 'visible';
        if (v === 1 || v === 'explored' || v === 'seen') return 'explored';
        if (entry.visible) {
          var sub = tileVisibility({ visibility: { x: entry.visible } }, tile, 'x');
          if (sub === 'visible') return 'visible';
        }
        if (entry.explored) {
          var sub2 = tileVisibility({ visibility: { x: entry.explored } }, tile, 'x');
          if (sub2 !== 'unexplored') return 'explored';
        }
      }
    }
    if (Array.isArray(tile.visibleTo) && tile.visibleTo.map(String).indexOf(String(pid)) >= 0) return 'visible';
    if (Array.isArray(tile.exploredBy) && tile.exploredBy.map(String).indexOf(String(pid)) >= 0) return 'explored';
    if (tile.explored === true && entry == null) return 'explored';
    if (entry == null && !game.visibility) return 'visible';
    if (entry == null) return 'visible';
    return 'unexplored';
  }
  civ.tileVisibility = tileVisibility;

  /* ================= 產出 / 魅力 / 防禦估算（資料缺漏時） ================= */
  var TERRAIN_YIELDS = {
    ocean: { food: 1 }, coast: { food: 1, gold: 1 }, lake: { food: 2, gold: 1 },
    grassland: { food: 2 }, plains: { food: 1, production: 1 },
    desert: {}, tundra: { food: 1 }, snow: {}, mountain: {}, volcano: { production: 1 }
  };
  var FEATURE_YIELDS = {
    forest: { production: 1 }, woods: { production: 1 },
    rainforest: { food: 1 }, jungle: { food: 1 },
    marsh: { food: 1 }, oasis: { food: 3, gold: 1 },
    floodplains: { food: 2 }, floodplain: { food: 2 },
    reef: { food: 1, production: 1 }, ice: {},
    geothermal: { science: 1 }, cliffs: {}, cataract: { food: 1, production: 1 }
  };
  function tileYields(game, tile) {
    var out = {};
    if (!tile) return out;
    function add(src, mult) {
      if (!src || typeof src !== 'object') return;
      Object.keys(src).forEach(function (k) {
        if (isNum(src[k])) out[k] = (out[k] || 0) + src[k] * (mult || 1);
      });
    }
    if (tile.yields) { add(tile.yields); return out; }
    var tDef = dataDef('TERRAINS', terrainId(tile));
    add(tDef && tDef.yields ? tDef.yields : TERRAIN_YIELDS[terrainId(tile)]);
    if (tile.hills) add({ production: 1 });
    var fDef = dataDef('FEATURES', featureId(tile));
    add(fDef && fDef.yields ? fDef.yields : FEATURE_YIELDS[featureId(tile)]);
    if (tile.resource) {
      var rDef = dataDef('RESOURCES', tile.resource);
      add(rDef && rDef.yields);
      if (!rDef || !rDef.yields) add({ food: 1 });
    }
    if (tile.improvement && !tile.pillaged) {
      var iDef = dataDef('IMPROVEMENTS', tile.improvement);
      add(iDef && iDef.yields);
    }
    if (tile.district) {
      var dDef = dataDef('DISTRICTS', tile.district);
      add(dDef && dDef.yields);
    }
    Object.keys(out).forEach(function (k) { if (!out[k]) delete out[k]; });
    return out;
  }
  civ.tileYields = tileYields;
  function tileAppeal(game, tile) {
    if (!tile) return 0;
    if (isNum(tile.appeal)) return tile.appeal;
    var score = 0;
    var terrain = terrainId(tile);
    if (terrain === 'coast' || terrain === 'lake') score += 1;
    if (terrain === 'mountain' || terrain === 'snow') score += 1;
    if (terrain === 'desert' || terrain === 'tundra') score -= 1;
    var feature = featureId(tile);
    if (feature === 'forest' || feature === 'woods' || feature === 'oasis') score += 1;
    if (feature === 'rainforest' || feature === 'jungle' || feature === 'marsh') score -= 1;
    if (tile.naturalWonder || tile.wonder) score += 3;
    if (tile.improvement === 'mine' || tile.improvement === 'quarry') score -= 1;
    if (tile.district === 'industrial' || tile.district === 'encampment') score -= 1;
    civ.hexNeighbors(tile.q, tile.r).forEach(function (n) {
      var nt = getTile(game, n.q, n.r);
      if (!nt) return;
      if (terrainId(nt) === 'mountain') score += 1;
      if (featureId(nt) === 'forest') score += 1;
      if (nt.naturalWonder) score += 2;
      if (nt.improvement === 'mine') score -= 1;
    });
    return clamp(score, -4, 6);
  }
  civ.tileAppeal = tileAppeal;
  function appealLabel(score) {
    if (score >= 4) return '令人驚嘆';
    if (score >= 2) return '迷人';
    if (score >= 0) return '普通';
    if (score >= -2) return '不吸引人';
    return '令人反感';
  }
  civ.appealLabel = appealLabel;
  function tileDefense(game, tile) {
    if (!tile) return 0;
    if (isNum(tile.defense)) return tile.defense;
    var bonus = 0;
    if (tile.hills) bonus += 3;
    var feature = featureId(tile);
    if (feature === 'forest' || feature === 'woods') bonus += 3;
    if (feature === 'rainforest' || feature === 'jungle') bonus += 3;
    if (feature === 'marsh') bonus -= 2;
    if (feature === 'reef') bonus += 3;
    if (terrainId(tile) === 'mountain') bonus += 0;
    if (tile.improvement === 'fort') bonus += 4;
    if (tile.district === 'encampment') bonus += 4;
    if (tile.cityId != null) bonus += 2;
    return bonus;
  }
  civ.tileDefense = tileDefense;
  function movementCost(tile) {
    if (!tile) return 1;
    if (isNum(tile.moveCost)) return tile.moveCost;
    if (tile.road) return 0.5;
    var cost = 1;
    if (tile.hills) cost += 1;
    var feature = featureId(tile);
    if (feature === 'forest' || feature === 'woods') cost += 1;
    if (feature === 'rainforest' || feature === 'jungle') cost += 1;
    if (feature === 'marsh') cost += 1;
    if (tile.river) cost += 1;
    return cost;
  }
  civ.tileMoveCost = movementCost;

  /* ================= 地形紋理畫家 ================= */
  function drawGrassTexture(ctx, tile, cx, cy, size) {
    var tufts = size > 26 ? 9 : 5;
    for (var i = 0; i < tufts; i++) {
      var x = cx + hashRange(tile.q, tile.r, 100 + i, -0.62, 0.62) * size;
      var y = cy + hashRange(tile.q, tile.r, 200 + i, -0.55, 0.62) * size;
      var h = size * hashRange(tile.q, tile.r, 300 + i, 0.08, 0.16);
      var color = hashPick(['#5d8f40', '#6da34e', '#87bd63', '#4f7d38'], tile.q, tile.r, 400 + i);
      line(ctx, x, y, x - h * 0.35, y - h, color, Math.max(1, size * 0.025));
      line(ctx, x, y, x + h * 0.1, y - h * 1.15, color, Math.max(1, size * 0.025));
      line(ctx, x, y, x + h * 0.45, y - h * 0.85, color, Math.max(1, size * 0.025));
    }
    if (hash01(tile.q, tile.r, 501) > 0.72 && size > 30) {
      var fx = cx + hashRange(tile.q, tile.r, 502, -0.4, 0.4) * size;
      var fy = cy + hashRange(tile.q, tile.r, 503, -0.2, 0.45) * size;
      var petal = hashPick(['#f7dc6f', '#f1948a', '#ffffff', '#bb8fce'], tile.q, tile.r, 504);
      for (var p = 0; p < 5; p++) {
        var a = p / 5 * TAU;
        circle(ctx, fx + Math.cos(a) * size * 0.045, fy + Math.sin(a) * size * 0.045, size * 0.04, petal);
      }
      circle(ctx, fx, fy, size * 0.035, '#e8a83a');
    }
  }
  function drawPlainsTexture(ctx, tile, cx, cy, size) {
    for (var i = 0; i < 7; i++) {
      var x = cx + hashRange(tile.q, tile.r, 110 + i, -0.6, 0.6) * size;
      var y = cy + hashRange(tile.q, tile.r, 210 + i, -0.5, 0.6) * size;
      var w = size * hashRange(tile.q, tile.r, 310 + i, 0.1, 0.22);
      curve(ctx, x - w, y, x, y - size * 0.07, x + w, y,
        hashPick(['#b09c55', '#d8c684', '#a8904a'], tile.q, tile.r, 410 + i),
        Math.max(1, size * 0.03));
    }
    for (var j = 0; j < 4; j++) {
      var sx = cx + hashRange(tile.q, tile.r, 510 + j, -0.5, 0.5) * size;
      var sy = cy + hashRange(tile.q, tile.r, 610 + j, -0.3, 0.55) * size;
      line(ctx, sx, sy, sx + size * 0.03, sy - size * 0.13, '#c9a84a', Math.max(1, size * 0.028));
      ellipse(ctx, sx + size * 0.035, sy - size * 0.15, size * 0.035, size * 0.06, '#e0c06a');
    }
  }
  function drawDesertTexture(ctx, tile, cx, cy, size) {
    for (var i = 0; i < 4; i++) {
      var y = cy + (i - 1.5) * size * 0.3 + hashRange(tile.q, tile.r, 120 + i, -0.06, 0.06) * size;
      var x = cx + hashRange(tile.q, tile.r, 220 + i, -0.25, 0.25) * size;
      var w = size * hashRange(tile.q, tile.r, 320 + i, 0.42, 0.66);
      curve(ctx, x - w, y + size * 0.08, x - w * 0.2, y - size * 0.16, x + w, y + size * 0.04,
        i % 2 ? '#dcc084' : '#f4e2ac', Math.max(1.2, size * 0.045));
      curve(ctx, x - w * 0.8, y + size * 0.13, x, y - size * 0.05, x + w * 0.85, y + size * 0.1,
        'rgba(180,150,90,0.45)', Math.max(1, size * 0.03));
    }
    for (var j = 0; j < 8; j++) {
      circle(ctx,
        cx + hashRange(tile.q, tile.r, 520 + j, -0.65, 0.65) * size,
        cy + hashRange(tile.q, tile.r, 620 + j, -0.6, 0.65) * size,
        Math.max(0.8, size * 0.018), 'rgba(170,140,84,0.6)');
    }
    if (hash01(tile.q, tile.r, 720) > 0.8 && size > 34) {
      drawCactus(ctx, cx + size * 0.42, cy + size * 0.3, size * 0.3);
    }
  }
  function drawCactus(ctx, x, y, h) {
    var color = '#4a8a4d';
    var dark = '#38703c';
    roundRect(ctx, x - h * 0.09, y - h, h * 0.18, h, h * 0.09, color);
    roundRect(ctx, x - h * 0.34, y - h * 0.72, h * 0.14, h * 0.34, h * 0.07, dark);
    roundRect(ctx, x - h * 0.34, y - h * 0.46, h * 0.28, h * 0.13, h * 0.06, dark);
    roundRect(ctx, x + h * 0.2, y - h * 0.86, h * 0.14, h * 0.4, h * 0.07, color);
    roundRect(ctx, x - h * 0.02, y - h * 0.56, h * 0.3, h * 0.13, h * 0.06, color);
    circle(ctx, x, y - h - h * 0.03, h * 0.07, '#e58bb1');
  }
  function drawTundraTexture(ctx, tile, cx, cy, size) {
    for (var i = 0; i < 6; i++) {
      var x = cx + hashRange(tile.q, tile.r, 130 + i, -0.6, 0.6) * size;
      var y = cy + hashRange(tile.q, tile.r, 230 + i, -0.5, 0.6) * size;
      ellipse(ctx, x, y, size * hashRange(tile.q, tile.r, 330 + i, 0.08, 0.18),
        size * 0.045, hashPick(['#92987e', '#b8bda6', '#e4e8dc'], tile.q, tile.r, 430 + i));
    }
    for (var j = 0; j < 5; j++) {
      var sx = cx + hashRange(tile.q, tile.r, 530 + j, -0.55, 0.55) * size;
      var sy = cy + hashRange(tile.q, tile.r, 630 + j, -0.4, 0.55) * size;
      line(ctx, sx, sy, sx - size * 0.04, sy - size * 0.1, '#7a8064', Math.max(1, size * 0.025));
      line(ctx, sx, sy, sx + size * 0.05, sy - size * 0.09, '#8a9070', Math.max(1, size * 0.025));
    }
  }
  function drawSnowTexture(ctx, tile, cx, cy, size) {
    for (var i = 0; i < 5; i++) {
      var x = cx + hashRange(tile.q, tile.r, 140 + i, -0.55, 0.55) * size;
      var y = cy + hashRange(tile.q, tile.r, 240 + i, -0.5, 0.6) * size;
      ellipse(ctx, x, y, size * hashRange(tile.q, tile.r, 340 + i, 0.14, 0.3),
        size * 0.06, i % 2 ? '#ffffff' : '#dce8f0');
    }
    for (var j = 0; j < 10; j++) {
      var sx = cx + hashRange(tile.q, tile.r, 540 + j, -0.7, 0.7) * size;
      var sy = cy + hashRange(tile.q, tile.r, 640 + j, -0.65, 0.7) * size;
      var r = Math.max(0.8, size * 0.02);
      line(ctx, sx - r, sy, sx + r, sy, 'rgba(170,200,220,0.8)', 1);
      line(ctx, sx, sy - r, sx, sy + r, 'rgba(170,200,220,0.8)', 1);
    }
  }
  function drawWaterTexture(ctx, tile, cx, cy, size, time, deep) {
    var phase = num(time) * 0.0012;
    var waves = size > 26 ? 5 : 3;
    for (var i = 0; i < waves; i++) {
      var baseY = cy + (i - (waves - 1) / 2) * size * 0.3;
      var drift = Math.sin(phase * 2 + tile.q * 0.7 + tile.r * 1.1 + i * 1.7) * size * 0.07;
      var x = cx + drift + hashRange(tile.q, tile.r, 150 + i, -0.18, 0.18) * size;
      var w = size * hashRange(tile.q, tile.r, 250 + i, 0.22, 0.4);
      var lift = Math.sin(phase * 3 + i * 2.1 + tile.q) * size * 0.025;
      var color = deep ? 'rgba(140,200,235,0.4)' : 'rgba(220,245,255,0.55)';
      curve(ctx, x - w, baseY, x - w * 0.4, baseY - size * 0.07 + lift, x, baseY, color, Math.max(1, size * 0.032));
      curve(ctx, x, baseY, x + w * 0.4, baseY - size * 0.07 - lift, x + w, baseY, color, Math.max(1, size * 0.032));
    }
    if (hash01(tile.q, tile.r, 750) > 0.82 && size > 34) {
      var gx = cx + hashRange(tile.q, tile.r, 751, -0.4, 0.4) * size;
      var gy = cy - size * 0.42 + Math.sin(phase * 4 + tile.q) * size * 0.03;
      curve(ctx, gx - size * 0.11, gy, gx - size * 0.04, gy - size * 0.07, gx, gy, 'rgba(255,255,255,0.85)', Math.max(1, size * 0.03));
      curve(ctx, gx, gy, gx + size * 0.04, gy - size * 0.07, gx + size * 0.11, gy, 'rgba(255,255,255,0.85)', Math.max(1, size * 0.03));
    }
  }
  function drawCoastFoam(ctx, game, tile, cx, cy, size, time) {
    for (var dir = 0; dir < 6; dir++) {
      var n = civ.hexNeighbor(tile.q, tile.r, dir);
      var nt = getTile(game, n.q, n.r);
      if (!nt || civ.isWaterTerrain(nt)) continue;
      var pts = hexEdgePoints(cx, cy, size, dir);
      var mid = edgeMidpoint(cx, cy, size, dir);
      var pulse = 0.55 + 0.25 * Math.sin(num(time) * 0.002 + tile.q + dir);
      var insetPts = pts.map(function (p) {
        return { x: lerp(p.x, cx, 0.1), y: lerp(p.y, cy, 0.1) };
      });
      polyline(ctx, insetPts, 'rgba(255,255,255,' + pulse.toFixed(3) + ')', Math.max(1.2, size * 0.055));
      var sandPts = pts.map(function (p) {
        return { x: lerp(p.x, cx, 0.2), y: lerp(p.y, cy, 0.2) };
      });
      polyline(ctx, sandPts, 'rgba(238,220,170,0.5)', Math.max(1, size * 0.04));
      circle(ctx, lerp(mid.x, cx, 0.16), lerp(mid.y, cy, 0.16), Math.max(1, size * 0.035), 'rgba(255,255,255,0.7)');
    }
  }
  function drawHills(ctx, tile, cx, cy, size) {
    var bumps = [
      { dx: -0.34, dy: 0.18, w: 0.42, h: 0.3 },
      { dx: 0.08, dy: 0.02, w: 0.52, h: 0.42 },
      { dx: 0.44, dy: 0.24, w: 0.36, h: 0.26 }
    ];
    var terrain = terrainId(tile);
    var base = terrain === 'desert' ? '#d8ba7c' : terrain === 'snow' ? '#dce6ee'
      : terrain === 'tundra' ? '#9aa084' : terrain === 'plains' ? '#b8a25e' : '#6a9a4e';
    var dark = shade(base, -0.22);
    var light = shade(base, 0.14);
    bumps.forEach(function (b, i) {
      var x = cx + b.dx * size;
      var y = cy + b.dy * size;
      var w = b.w * size;
      var h = b.h * size;
      shadowEllipse(ctx, x, y + h * 0.42, w * 0.62, h * 0.2, 0.16);
      ctx.beginPath();
      ctx.moveTo(x - w, y + h * 0.45);
      ctx.quadraticCurveTo(x - w * 0.35, y - h, x + w * 0.12, y - h * 0.82);
      ctx.quadraticCurveTo(x + w * 0.72, y - h * 0.55, x + w, y + h * 0.45);
      ctx.closePath();
      setFill(ctx, i === 1 ? base : shade(base, -0.06));
      ctx.fill();
      curve(ctx, x - w * 0.55, y + h * 0.1, x - w * 0.1, y - h * 0.62, x + w * 0.3, y - h * 0.45, light, Math.max(1, size * 0.035));
      curve(ctx, x + w * 0.25, y - h * 0.35, x + w * 0.55, y, x + w * 0.78, y + h * 0.38, dark, Math.max(1, size * 0.03));
    });
  }
  function drawMountainPeak(ctx, x, y, w, h, snowCap, rock) {
    shadowEllipse(ctx, x, y + h * 0.48, w * 0.66, h * 0.13, 0.2);
    fillPoly(ctx, [
      { x: x - w, y: y + h * 0.5 }, { x: x - w * 0.28, y: y - h * 0.12 },
      { x: x, y: y - h * 0.55 }, { x: x + w * 0.34, y: y - h * 0.05 },
      { x: x + w, y: y + h * 0.5 }
    ], rock || '#7d7668');
    fillPoly(ctx, [
      { x: x, y: y - h * 0.55 }, { x: x + w * 0.34, y: y - h * 0.05 },
      { x: x + w, y: y + h * 0.5 }, { x: x + w * 0.08, y: y + h * 0.5 }
    ], shade(rock || '#7d7668', -0.24));
    fillPoly(ctx, [
      { x: x - w * 0.55, y: y + h * 0.5 }, { x: x - w * 0.28, y: y - h * 0.12 },
      { x: x - w * 0.05, y: y + h * 0.18 }, { x: x - w * 0.2, y: y + h * 0.5 }
    ], shade(rock || '#7d7668', 0.13));
    if (snowCap) {
      fillPoly(ctx, [
        { x: x - w * 0.24, y: y - h * 0.2 }, { x: x, y: y - h * 0.55 },
        { x: x + w * 0.25, y: y - h * 0.17 }, { x: x + w * 0.1, y: y - h * 0.26 },
        { x: x - w * 0.02, y: y - h * 0.14 }, { x: x - w * 0.13, y: y - h * 0.28 }
      ], '#f4f8fb');
    }
    line(ctx, x - w * 0.3, y + h * 0.28, x - w * 0.08, y + h * 0.02, 'rgba(60,54,46,0.5)', Math.max(1, w * 0.045));
    line(ctx, x + w * 0.42, y + h * 0.34, x + w * 0.2, y + h * 0.06, 'rgba(60,54,46,0.45)', Math.max(1, w * 0.04));
  }
  function drawMountains(ctx, tile, cx, cy, size) {
    drawMountainPeak(ctx, cx - size * 0.42, cy + size * 0.2, size * 0.42, size * 0.72, true, '#8a8274');
    drawMountainPeak(ctx, cx + size * 0.4, cy + size * 0.26, size * 0.4, size * 0.66, true, '#7d7668');
    drawMountainPeak(ctx, cx + size * 0.02, cy + size * 0.08, size * 0.56, size * 1.05, true, '#948c7c');
    if (size > 34) {
      circle(ctx, cx - size * 0.58, cy - size * 0.38, size * 0.09, 'rgba(255,255,255,0.75)');
      circle(ctx, cx - size * 0.46, cy - size * 0.42, size * 0.11, 'rgba(255,255,255,0.7)');
      circle(ctx, cx + size * 0.62, cy - size * 0.3, size * 0.08, 'rgba(255,255,255,0.65)');
    }
  }
  function drawVolcano(ctx, tile, cx, cy, size, time) {
    shadowEllipse(ctx, cx, cy + size * 0.48, size * 0.66, size * 0.14, 0.22);
    fillPoly(ctx, [
      { x: cx - size * 0.72, y: cy + size * 0.5 },
      { x: cx - size * 0.2, y: cy - size * 0.42 },
      { x: cx + size * 0.2, y: cy - size * 0.42 },
      { x: cx + size * 0.72, y: cy + size * 0.5 }
    ], '#6e5a50');
    fillPoly(ctx, [
      { x: cx + size * 0.02, y: cy - size * 0.42 },
      { x: cx + size * 0.2, y: cy - size * 0.42 },
      { x: cx + size * 0.72, y: cy + size * 0.5 },
      { x: cx + size * 0.18, y: cy + size * 0.5 }
    ], '#57463e');
    ellipse(ctx, cx, cy - size * 0.42, size * 0.21, size * 0.08, '#3a2c26');
    var glow = 0.75 + 0.25 * Math.sin(num(time) * 0.004 + tile.q * 2);
    ellipse(ctx, cx, cy - size * 0.42, size * 0.15, size * 0.052,
      'rgba(240,110,40,' + glow.toFixed(3) + ')');
    ellipse(ctx, cx, cy - size * 0.43, size * 0.08, size * 0.03, '#f8c84a');
    polyline(ctx, [
      { x: cx - size * 0.05, y: cy - size * 0.36 },
      { x: cx - size * 0.16, y: cy - size * 0.05 },
      { x: cx - size * 0.1, y: cy + size * 0.28 },
      { x: cx - size * 0.22, y: cy + size * 0.5 }
    ], '#e86a2f', Math.max(1.4, size * 0.055));
    polyline(ctx, [
      { x: cx + size * 0.1, y: cy - size * 0.35 },
      { x: cx + size * 0.22, y: cy + size * 0.02 },
      { x: cx + size * 0.16, y: cy + size * 0.34 }
    ], '#f08a3c', Math.max(1.1, size * 0.04));
    for (var i = 0; i < 4; i++) {
      var t = mod(num(time) * 0.00012 + i * 0.25 + hash01(tile.q, tile.r, 800 + i) * 0.1, 1);
      var sx = cx + Math.sin(t * 5 + i) * size * 0.12 + t * size * 0.22;
      var sy = cy - size * 0.52 - t * size * 0.55;
      var sr = size * (0.07 + t * 0.13);
      circle(ctx, sx, sy, sr, 'rgba(90,88,92,' + (0.5 * (1 - t)).toFixed(3) + ')');
      circle(ctx, sx + sr * 0.7, sy + sr * 0.25, sr * 0.7, 'rgba(120,118,122,' + (0.4 * (1 - t)).toFixed(3) + ')');
    }
    for (var j = 0; j < 5; j++) {
      var emberT = mod(num(time) * 0.0004 + hash01(tile.q, tile.r, 820 + j), 1);
      circle(ctx,
        cx + hashRange(tile.q, tile.r, 830 + j, -0.16, 0.16) * size,
        cy - size * 0.48 - emberT * size * 0.34,
        Math.max(0.8, size * 0.025 * (1 - emberT)),
        'rgba(248,160,60,' + (1 - emberT).toFixed(3) + ')');
    }
  }

  /* ================= 特徵畫家 ================= */
  function drawPineTree(ctx, x, y, h, color) {
    line(ctx, x, y, x, y - h * 0.22, '#5a4028', Math.max(1, h * 0.07));
    var tiers = 3;
    for (var i = 0; i < tiers; i++) {
      var ty = y - h * (0.18 + i * 0.24);
      var tw = h * (0.42 - i * 0.1);
      var th = h * 0.42;
      triangle(ctx, x, ty - th / 2 + h * 0.1, tw * 2, th, shade(color, i * 0.07));
    }
    circle(ctx, x, y - h * 0.98, Math.max(0.8, h * 0.035), shade(color, 0.25));
  }
  function drawRoundTree(ctx, x, y, h, color) {
    line(ctx, x, y, x + h * 0.04, y - h * 0.42, '#5a4028', Math.max(1, h * 0.08));
    line(ctx, x, y - h * 0.3, x - h * 0.18, y - h * 0.5, '#5a4028', Math.max(1, h * 0.05));
    line(ctx, x + h * 0.02, y - h * 0.36, x + h * 0.2, y - h * 0.56, '#5a4028', Math.max(1, h * 0.05));
    circle(ctx, x - h * 0.17, y - h * 0.62, h * 0.24, shade(color, -0.08));
    circle(ctx, x + h * 0.18, y - h * 0.66, h * 0.25, color);
    circle(ctx, x, y - h * 0.82, h * 0.3, shade(color, 0.08));
    circle(ctx, x - h * 0.1, y - h * 0.9, h * 0.09, shade(color, 0.28));
  }
  function drawForest(ctx, tile, cx, cy, size, rainforest) {
    var spots = [
      { dx: -0.42, dy: 0.28, s: 0.52 }, { dx: -0.12, dy: 0.42, s: 0.62 },
      { dx: 0.22, dy: 0.34, s: 0.56 }, { dx: 0.48, dy: 0.16, s: 0.46 },
      { dx: -0.3, dy: -0.08, s: 0.58 }, { dx: 0.04, dy: -0.16, s: 0.68 },
      { dx: 0.38, dy: -0.28, s: 0.5 }, { dx: -0.52, dy: -0.3, s: 0.42 }
    ];
    var count = size > 30 ? spots.length : 5;
    var greens = rainforest
      ? ['#1f7a4d', '#27945e', '#17663f', '#2fa86a']
      : ['#2f6626', '#38752c', '#2a5c22', '#417f33'];
    for (var i = 0; i < count; i++) {
      var s = spots[i];
      var x = cx + (s.dx + hashRange(tile.q, tile.r, 900 + i, -0.05, 0.05)) * size;
      var y = cy + (s.dy + hashRange(tile.q, tile.r, 920 + i, -0.04, 0.04)) * size;
      var h = s.s * size * (rainforest ? 1.12 : 1);
      shadowEllipse(ctx, x, y + size * 0.02, h * 0.3, h * 0.07, 0.16);
      var color = hashPick(greens, tile.q, tile.r, 940 + i);
      if (rainforest) drawRoundTree(ctx, x, y, h, color);
      else if (i % 3 === 2) drawRoundTree(ctx, x, y, h * 0.92, color);
      else drawPineTree(ctx, x, y, h, color);
    }
    if (rainforest && size > 32) {
      for (var j = 0; j < 4; j++) {
        var vx = cx + hashRange(tile.q, tile.r, 960 + j, -0.5, 0.5) * size;
        var vy = cy + hashRange(tile.q, tile.r, 970 + j, -0.35, 0.2) * size;
        curve(ctx, vx, vy, vx + size * 0.08, vy + size * 0.16, vx - size * 0.03, vy + size * 0.3,
          'rgba(31,122,77,0.75)', Math.max(1, size * 0.03));
        ellipse(ctx, vx + size * 0.05, vy + size * 0.18, size * 0.055, size * 0.028, '#2fa86a', 0.6);
      }
      circle(ctx, cx + size * 0.3, cy - size * 0.44, size * 0.045, '#e84a6a');
      circle(ctx, cx - size * 0.44, cy + size * 0.02, size * 0.04, '#f2c531');
    }
  }
  function drawMarsh(ctx, tile, cx, cy, size, time) {
    for (var i = 0; i < 4; i++) {
      var x = cx + hashRange(tile.q, tile.r, 1000 + i, -0.45, 0.45) * size;
      var y = cy + hashRange(tile.q, tile.r, 1010 + i, -0.35, 0.5) * size;
      ellipse(ctx, x, y, size * hashRange(tile.q, tile.r, 1020 + i, 0.2, 0.34),
        size * 0.09, 'rgba(90,150,170,0.55)');
      ellipse(ctx, x - size * 0.05, y - size * 0.02, size * 0.12, size * 0.035, 'rgba(200,235,245,0.5)');
    }
    for (var j = 0; j < 9; j++) {
      var rx = cx + hashRange(tile.q, tile.r, 1030 + j, -0.58, 0.58) * size;
      var ry = cy + hashRange(tile.q, tile.r, 1040 + j, -0.2, 0.58) * size;
      var rh = size * hashRange(tile.q, tile.r, 1050 + j, 0.22, 0.42);
      var sway = Math.sin(num(time) * 0.0016 + j * 1.3 + tile.q) * size * 0.03;
      curve(ctx, rx, ry, rx + sway * 0.4, ry - rh * 0.6, rx + sway, ry - rh,
        hashPick(['#5d7d45', '#6d8f5a', '#7ba364'], tile.q, tile.r, 1060 + j),
        Math.max(1, size * 0.03));
      if (j % 3 === 0) {
        roundRect(ctx, rx + sway - size * 0.022, ry - rh - size * 0.07,
          size * 0.045, size * 0.11, size * 0.02, '#7a5230');
      }
    }
    if (size > 36 && hash01(tile.q, tile.r, 1070) > 0.55) {
      ellipse(ctx, cx + size * 0.36, cy + size * 0.34, size * 0.09, size * 0.045, '#4a8a4d');
      circle(ctx, cx + size * 0.36, cy + size * 0.3, size * 0.04, '#e58bb1');
      circle(ctx, cx + size * 0.36, cy + size * 0.3, size * 0.018, '#f2c531');
    }
  }
  function drawPalm(ctx, x, y, h, lean) {
    lean = lean || 0.18;
    curve(ctx, x, y, x + h * lean * 0.4, y - h * 0.55, x + h * lean, y - h,
      '#8a6a44', Math.max(1.2, h * 0.07));
    var tx = x + h * lean;
    var ty = y - h;
    for (var i = 0; i < 6; i++) {
      var a = -Math.PI * 0.92 + i * Math.PI * 0.19;
      var len = h * (0.42 + (i % 2) * 0.08);
      var ex = tx + Math.cos(a) * len;
      var ey = ty + Math.sin(a) * len * 0.55 + h * 0.14;
      curve(ctx, tx, ty, tx + Math.cos(a) * len * 0.55, ty + Math.sin(a) * len * 0.5 - h * 0.08,
        ex, ey, i % 2 ? '#2f9e5e' : '#27854e', Math.max(1.1, h * 0.045));
    }
    circle(ctx, tx - h * 0.05, ty + h * 0.05, h * 0.055, '#7a5230');
    circle(ctx, tx + h * 0.05, ty + h * 0.07, h * 0.05, '#8a6238');
  }
  function drawOasis(ctx, tile, cx, cy, size, time) {
    shadowEllipse(ctx, cx, cy + size * 0.3, size * 0.52, size * 0.12, 0.14);
    ellipse(ctx, cx, cy + size * 0.16, size * 0.46, size * 0.24, '#e8d49a');
    ellipse(ctx, cx, cy + size * 0.14, size * 0.36, size * 0.18, '#3fa8c9');
    ellipse(ctx, cx - size * 0.08, cy + size * 0.08, size * 0.2, size * 0.09, '#69c4de');
    var ripple = 0.5 + 0.5 * Math.sin(num(time) * 0.0025 + tile.q);
    ring(ctx, cx + size * 0.1, cy + size * 0.18, size * (0.06 + ripple * 0.07),
      'rgba(255,255,255,0.55)', Math.max(1, size * 0.025));
    drawPalm(ctx, cx - size * 0.4, cy + size * 0.28, size * 0.72, 0.22);
    drawPalm(ctx, cx + size * 0.38, cy + size * 0.24, size * 0.6, -0.24);
    drawPalm(ctx, cx - size * 0.08, cy + size * 0.02, size * 0.5, 0.14);
    for (var i = 0; i < 6; i++) {
      var x = cx + hashRange(tile.q, tile.r, 1100 + i, -0.55, 0.55) * size;
      var y = cy + size * hashRange(tile.q, tile.r, 1110 + i, 0.24, 0.44);
      line(ctx, x, y, x - size * 0.04, y - size * 0.12, '#4a9e5e', Math.max(1, size * 0.03));
      line(ctx, x, y, x + size * 0.05, y - size * 0.1, '#3d8a4d', Math.max(1, size * 0.03));
    }
  }
  function drawFloodplains(ctx, tile, cx, cy, size, time) {
    for (var i = 0; i < 3; i++) {
      var y = cy + (i - 1) * size * 0.34;
      var x = cx + hashRange(tile.q, tile.r, 1200 + i, -0.15, 0.15) * size;
      ellipse(ctx, x, y, size * 0.58, size * 0.11, 'rgba(110,180,200,0.5)');
      ellipse(ctx, x - size * 0.12, y - size * 0.03, size * 0.3, size * 0.05, 'rgba(210,240,248,0.55)');
    }
    for (var j = 0; j < 10; j++) {
      var sx = cx + hashRange(tile.q, tile.r, 1210 + j, -0.6, 0.6) * size;
      var sy = cy + hashRange(tile.q, tile.r, 1220 + j, -0.45, 0.6) * size;
      var sway = Math.sin(num(time) * 0.0018 + j) * size * 0.025;
      line(ctx, sx, sy, sx + sway, sy - size * 0.16, '#8ab85f', Math.max(1, size * 0.03));
      ellipse(ctx, sx + sway, sy - size * 0.18, size * 0.03, size * 0.055, '#c9d86a');
    }
  }
  function drawReef(ctx, tile, cx, cy, size, time) {
    var corals = [
      { dx: -0.36, dy: 0.24, c: '#e58bb1' }, { dx: -0.05, dy: 0.36, c: '#f08a6a' },
      { dx: 0.3, dy: 0.2, c: '#c97bd8' }, { dx: 0.12, dy: -0.08, c: '#f4a8c0' },
      { dx: -0.28, dy: -0.2, c: '#e86a8a' }, { dx: 0.44, dy: -0.24, c: '#f2b84a' }
    ];
    corals.forEach(function (coral, i) {
      var x = cx + coral.dx * size;
      var y = cy + coral.dy * size;
      var h = size * hashRange(tile.q, tile.r, 1300 + i, 0.22, 0.36);
      line(ctx, x, y, x, y - h, coral.c, Math.max(1.4, size * 0.05));
      line(ctx, x, y - h * 0.55, x - h * 0.38, y - h * 0.9, coral.c, Math.max(1.1, size * 0.04));
      line(ctx, x, y - h * 0.7, x + h * 0.4, y - h * 1.02, coral.c, Math.max(1.1, size * 0.04));
      circle(ctx, x, y - h, size * 0.035, shade(coral.c, 0.25));
      circle(ctx, x - h * 0.38, y - h * 0.9, size * 0.03, shade(coral.c, 0.2));
      circle(ctx, x + h * 0.4, y - h * 1.02, size * 0.03, shade(coral.c, 0.2));
    });
    for (var j = 0; j < 4; j++) {
      var bx = cx + hashRange(tile.q, tile.r, 1320 + j, -0.5, 0.5) * size;
      var rise = mod(num(time) * 0.00025 + hash01(tile.q, tile.r, 1330 + j), 1);
      var by = cy + size * 0.42 - rise * size * 0.8;
      ring(ctx, bx, by, Math.max(1, size * 0.03), 'rgba(255,255,255,' + (0.65 * (1 - rise)).toFixed(3) + ')', 1);
    }
    if (size > 32) {
      var fx = cx + Math.sin(num(time) * 0.001 + tile.q) * size * 0.3;
      var fy = cy - size * 0.38;
      ellipse(ctx, fx, fy, size * 0.09, size * 0.045, '#f2a83a');
      triangle(ctx, fx - size * 0.11, fy, size * 0.07, size * 0.09, '#e88a2f');
      circle(ctx, fx + size * 0.045, fy - size * 0.012, size * 0.014, '#24303c');
    }
  }
  function drawIce(ctx, tile, cx, cy, size) {
    var shards = [
      { dx: -0.4, dy: 0.3, w: 0.34, h: 0.42 }, { dx: -0.02, dy: 0.38, w: 0.44, h: 0.56 },
      { dx: 0.38, dy: 0.28, w: 0.32, h: 0.38 }, { dx: 0.14, dy: -0.06, w: 0.36, h: 0.44 },
      { dx: -0.34, dy: -0.16, w: 0.28, h: 0.32 }
    ];
    shards.forEach(function (s, i) {
      var x = cx + s.dx * size;
      var y = cy + s.dy * size;
      var w = s.w * size;
      var h = s.h * size;
      fillPoly(ctx, [
        { x: x - w, y: y }, { x: x - w * 0.3, y: y - h },
        { x: x + w * 0.18, y: y - h * 0.72 }, { x: x + w, y: y }
      ], i % 2 ? '#e8f6fc' : '#d4ecf8');
      fillPoly(ctx, [
        { x: x - w * 0.3, y: y - h }, { x: x + w * 0.18, y: y - h * 0.72 },
        { x: x + w * 0.3, y: y }, { x: x - w * 0.08, y: y }
      ], '#bfe2f2');
      line(ctx, x - w * 0.3, y - h, x - w * 0.08, y, 'rgba(140,190,220,0.8)', Math.max(1, size * 0.028));
    });
    ellipse(ctx, cx, cy + size * 0.48, size * 0.62, size * 0.1, 'rgba(255,255,255,0.65)');
  }
  function drawGeothermal(ctx, tile, cx, cy, size, time) {
    polyline(ctx, [
      { x: cx - size * 0.55, y: cy + size * 0.3 },
      { x: cx - size * 0.2, y: cy + size * 0.08 },
      { x: cx + size * 0.05, y: cy + size * 0.24 },
      { x: cx + size * 0.42, y: cy - size * 0.05 },
      { x: cx + size * 0.58, y: cy - size * 0.28 }
    ], '#5a4636', Math.max(2, size * 0.07));
    polyline(ctx, [
      { x: cx - size * 0.55, y: cy + size * 0.3 },
      { x: cx - size * 0.2, y: cy + size * 0.08 },
      { x: cx + size * 0.05, y: cy + size * 0.24 },
      { x: cx + size * 0.42, y: cy - size * 0.05 }
    ], '#f08a3c', Math.max(1.2, size * 0.035));
    for (var i = 0; i < 3; i++) {
      var vx = cx + (i - 1) * size * 0.34;
      var vy = cy + size * (0.18 - i * 0.14);
      var t = mod(num(time) * 0.0003 + i * 0.33 + hash01(tile.q, tile.r, 1400 + i), 1);
      circle(ctx, vx + t * size * 0.1, vy - t * size * 0.5, size * (0.06 + t * 0.1),
        'rgba(255,255,255,' + (0.55 * (1 - t)).toFixed(3) + ')');
      ellipse(ctx, vx, vy, size * 0.11, size * 0.045, '#d97b36');
      ellipse(ctx, vx, vy - size * 0.015, size * 0.06, size * 0.025, '#f8c84a');
    }
  }
  function drawCliffs(ctx, tile, cx, cy, size) {
    for (var i = 0; i < 3; i++) {
      var x = cx + (i - 1) * size * 0.36;
      var y = cy + size * 0.36;
      var w = size * 0.24;
      var h = size * (0.52 + (i === 1 ? 0.16 : 0));
      fillPoly(ctx, [
        { x: x - w, y: y }, { x: x - w * 0.55, y: y - h },
        { x: x + w * 0.55, y: y - h }, { x: x + w, y: y }
      ], i === 1 ? '#a89a84' : '#96876e');
      fillPoly(ctx, [
        { x: x + w * 0.08, y: y - h }, { x: x + w * 0.55, y: y - h },
        { x: x + w, y: y }, { x: x + w * 0.3, y: y }
      ], '#7d6f58');
      line(ctx, x - w * 0.4, y - h * 0.62, x + w * 0.5, y - h * 0.62, 'rgba(90,78,60,0.6)', Math.max(1, size * 0.03));
      line(ctx, x - w * 0.55, y - h * 0.32, x + w * 0.68, y - h * 0.32, 'rgba(90,78,60,0.5)', Math.max(1, size * 0.03));
    }
    ellipse(ctx, cx, cy - size * 0.42, size * 0.55, size * 0.09, 'rgba(122,178,92,0.8)');
  }
  function drawFeature(ctx, game, tile, cx, cy, size, time) {
    var feature = featureId(tile);
    if (!feature) return;
    if (feature === 'forest' || feature === 'woods') drawForest(ctx, tile, cx, cy, size, false);
    else if (feature === 'rainforest' || feature === 'jungle') drawForest(ctx, tile, cx, cy, size, true);
    else if (feature === 'marsh') drawMarsh(ctx, tile, cx, cy, size, time);
    else if (feature === 'oasis') drawOasis(ctx, tile, cx, cy, size, time);
    else if (feature === 'floodplains' || feature === 'floodplain') drawFloodplains(ctx, tile, cx, cy, size, time);
    else if (feature === 'reef') drawReef(ctx, tile, cx, cy, size, time);
    else if (feature === 'ice') drawIce(ctx, tile, cx, cy, size);
    else if (feature === 'volcano') drawVolcano(ctx, tile, cx, cy, size, time);
    else if (feature === 'geothermal') drawGeothermal(ctx, tile, cx, cy, size, time);
    else if (feature === 'cliffs') drawCliffs(ctx, tile, cx, cy, size);
    else if (feature === 'cataract') {
      drawCliffs(ctx, tile, cx, cy, size);
      rect(ctx, cx - size * 0.09, cy - size * 0.42, size * 0.18, size * 0.78, 'rgba(140,210,240,0.85)');
      ellipse(ctx, cx, cy + size * 0.42, size * 0.24, size * 0.08, 'rgba(255,255,255,0.8)');
    } else {
      var def = dataDef('FEATURES', feature);
      var icon = defIcon(def, '');
      if (icon) text(ctx, icon, cx, cy, size * 0.5, '#ffffff');
    }
  }
  function drawTerrainBase(ctx, game, tile, cx, cy, size, time, strategic) {
    var terrain = terrainId(tile);
    var color = civ.terrainColor(tile, tile.q, tile.r);
    fillHex(ctx, cx, cy, size, color, 0.4);
    if (strategic) {
      strokeHex(ctx, cx, cy, size, shade(color, -0.18), Math.max(1, size * 0.03), 0.6);
      return;
    }
    withClipHex(ctx, cx, cy, size, function () {
      var grad = null;
      if (typeof ctx.createLinearGradient === 'function') {
        grad = ctx.createLinearGradient(cx, cy - size, cx, cy + size);
        if (grad && typeof grad.addColorStop === 'function') {
          grad.addColorStop(0, withAlpha(shade(color, 0.1), 0.55));
          grad.addColorStop(0.55, 'rgba(255,255,255,0)');
          grad.addColorStop(1, withAlpha(shade(color, -0.14), 0.5));
          setFill(ctx, grad);
          ctx.fillRect(cx - size, cy - size, size * 2, size * 2);
        }
      }
      if (terrain === 'grassland') drawGrassTexture(ctx, tile, cx, cy, size);
      else if (terrain === 'plains') drawPlainsTexture(ctx, tile, cx, cy, size);
      else if (terrain === 'desert') drawDesertTexture(ctx, tile, cx, cy, size);
      else if (terrain === 'tundra') drawTundraTexture(ctx, tile, cx, cy, size);
      else if (terrain === 'snow') drawSnowTexture(ctx, tile, cx, cy, size);
      else if (terrain === 'ocean') drawWaterTexture(ctx, tile, cx, cy, size, time, true);
      else if (terrain === 'coast' || terrain === 'lake') drawWaterTexture(ctx, tile, cx, cy, size, time, false);
      else if (terrain === 'mountain') drawGrassTexture(ctx, tile, cx, cy + size * 0.3, size * 0.8);
      if (tile.hills && terrain !== 'mountain') drawHills(ctx, tile, cx, cy, size);
      if (terrain === 'mountain') drawMountains(ctx, tile, cx, cy, size);
      if (terrain === 'volcano') drawVolcano(ctx, tile, cx, cy, size, time);
    });
    if (terrain === 'coast' || terrain === 'lake') {
      drawCoastFoam(ctx, game, tile, cx, cy, size, time);
    }
  }

  /* ================= 河流與道路 ================= */
  function riverEdges(tile) {
    var edges = [];
    if (!tile || !tile.river) return edges;
    if (Array.isArray(tile.river)) {
      tile.river.forEach(function (v) {
        if (isNum(v)) edges.push(mod(Math.round(v), 6));
        else if (v && isNum(v.dir)) edges.push(mod(Math.round(v.dir), 6));
        else if (v === true) edges.push(edges.length);
      });
      return edges;
    }
    if (typeof tile.river === 'object') {
      Object.keys(tile.river).forEach(function (k) {
        if (tile.river[k]) edges.push(mod(parseInt(k, 10) || 0, 6));
      });
      return edges;
    }
    if (tile.river === true) return [0, 3];
    var n = parseInt(tile.river, 10);
    if (isFinite(n)) {
      for (var i = 0; i < 6; i++) if (n & (1 << i)) edges.push(i);
    }
    return edges;
  }
  function drawRiver(ctx, tile, cx, cy, size, time) {
    var edges = riverEdges(tile);
    if (!edges.length) return;
    var width = Math.max(2, size * 0.11);
    edges.forEach(function (dir) {
      var mid = edgeMidpoint(cx, cy, size, dir);
      var wobble = Math.sin(num(time) * 0.001 + dir * 2 + tile.q) * size * 0.03;
      var ctrl = {
        x: lerp(cx, mid.x, 0.55) + wobble,
        y: lerp(cy, mid.y, 0.55) - wobble * 0.6
      };
      curve(ctx, cx, cy, ctrl.x, ctrl.y, mid.x, mid.y, '#3d94c4', width);
      curve(ctx, cx, cy, ctrl.x, ctrl.y, mid.x, mid.y, 'rgba(170,225,250,0.75)', width * 0.42);
    });
    circle(ctx, cx, cy, width * 0.52, '#4aa8cf');
    circle(ctx, cx - width * 0.14, cy - width * 0.14, width * 0.2, 'rgba(220,245,255,0.8)');
    if (size > 40) {
      var flow = mod(num(time) * 0.00035 + hash01(tile.q, tile.r, 1500), 1);
      edges.slice(0, 2).forEach(function (dir) {
        var mid = edgeMidpoint(cx, cy, size, dir);
        circle(ctx, lerp(cx, mid.x, flow), lerp(cy, mid.y, flow),
          Math.max(1, size * 0.028), 'rgba(255,255,255,0.85)');
      });
    }
  }
  function roadEdges(game, tile) {
    var edges = [];
    if (!tile || !tile.road) return edges;
    if (Array.isArray(tile.road)) {
      tile.road.forEach(function (v) {
        if (isNum(v)) edges.push(mod(Math.round(v), 6));
      });
      if (edges.length) return edges;
    }
    for (var dir = 0; dir < 6; dir++) {
      var n = civ.hexNeighbor(tile.q, tile.r, dir);
      var nt = getTile(game, n.q, n.r);
      if (nt && (nt.road || nt.cityId != null || nt.district)) edges.push(dir);
    }
    if (!edges.length) edges = [0, 3];
    return edges;
  }
  function drawRoad(ctx, game, tile, cx, cy, size, era) {
    if (!tile.road) return;
    var modern = ['industrial', 'modern', 'atomic', 'information', 'future']
      .indexOf(normalizeId(era || '')) >= 0;
    var edges = roadEdges(game, tile);
    var width = Math.max(1.6, size * (modern ? 0.13 : 0.09));
    edges.forEach(function (dir) {
      var mid = edgeMidpoint(cx, cy, size, dir);
      line(ctx, cx, cy, mid.x, mid.y, modern ? '#4a4e56' : '#a8845a', width);
      line(ctx, cx, cy, mid.x, mid.y, modern ? '#5c626c' : '#c4a06e', width * 0.62);
      if (modern) {
        var dashCount = 3;
        for (var i = 1; i <= dashCount; i++) {
          var t = i / (dashCount + 1);
          var x = lerp(cx, mid.x, t);
          var y = lerp(cy, mid.y, t);
          circle(ctx, x, y, Math.max(0.7, width * 0.11), '#f2e6b8');
        }
      }
    });
    circle(ctx, cx, cy, width * 0.55, modern ? '#545a64' : '#b89464');
    if (tile.railroad || tile.rail) {
      edges.forEach(function (dir) {
        var mid = edgeMidpoint(cx, cy, size, dir);
        var dx = mid.x - cx;
        var dy = mid.y - cy;
        var len = Math.sqrt(dx * dx + dy * dy) || 1;
        var px = -dy / len * size * 0.045;
        var py = dx / len * size * 0.045;
        line(ctx, cx + px, cy + py, mid.x + px, mid.y + py, '#6a6e76', Math.max(1, size * 0.028));
        line(ctx, cx - px, cy - py, mid.x - px, mid.y - py, '#6a6e76', Math.max(1, size * 0.028));
        for (var i = 1; i <= 3; i++) {
          var t = i / 4;
          var x = lerp(cx, mid.x, t);
          var y = lerp(cy, mid.y, t);
          line(ctx, x + px * 1.5, y + py * 1.5, x - px * 1.5, y - py * 1.5,
            '#7a5a3a', Math.max(1, size * 0.035));
        }
      });
    }
  }

  /* ================= 資源圖示 ================= */
  var RESOURCE_STYLE = {
    wheat: { label: '小麥', color: '#e0b84a', kind: 'grain' },
    rice: { label: '稻米', color: '#d8e6a8', kind: 'grain' },
    maize: { label: '玉米', color: '#f2c531', kind: 'corn' },
    cattle: { label: '牛', color: '#a8744a', kind: 'cow' },
    sheep: { label: '羊', color: '#f0ece2', kind: 'sheep' },
    deer: { label: '鹿', color: '#b07a4a', kind: 'deer' },
    fish: { label: '魚', color: '#7fc4de', kind: 'fish' },
    crab: { label: '螃蟹', color: '#e86a4a', kind: 'crab' },
    whale: { label: '鯨魚', color: '#5a8ab8', kind: 'whale' },
    pearls: { label: '珍珠', color: '#f4eef2', kind: 'pearl' },
    pearl: { label: '珍珠', color: '#f4eef2', kind: 'pearl' },
    bananas: { label: '香蕉', color: '#f2d84a', kind: 'banana' },
    banana: { label: '香蕉', color: '#f2d84a', kind: 'banana' },
    citrus: { label: '柑橘', color: '#f29a2f', kind: 'citrus' },
    cotton: { label: '棉花', color: '#ffffff', kind: 'cotton' },
    dyes: { label: '染料', color: '#b45ac9', kind: 'dye' },
    dye: { label: '染料', color: '#b45ac9', kind: 'dye' },
    furs: { label: '毛皮', color: '#8a6238', kind: 'fur' },
    incense: { label: '薰香', color: '#c9a8d8', kind: 'incense' },
    ivory: { label: '象牙', color: '#f2ead8', kind: 'ivory' },
    silk: { label: '絲綢', color: '#e8b8d8', kind: 'silk' },
    spices: { label: '香料', color: '#d86a3a', kind: 'spice' },
    sugar: { label: '糖', color: '#f4f0e6', kind: 'sugar' },
    tea: { label: '茶葉', color: '#5a9e4d', kind: 'tea' },
    tobacco: { label: '菸草', color: '#7a9e4d', kind: 'tobacco' },
    wine: { label: '葡萄酒', color: '#8a2f4a', kind: 'grapes' },
    grapes: { label: '葡萄', color: '#7a3a8a', kind: 'grapes' },
    coffee: { label: '咖啡', color: '#6a4630', kind: 'coffee' },
    cocoa: { label: '可可', color: '#8a5a34', kind: 'cocoa' },
    honey: { label: '蜂蜜', color: '#f2b83a', kind: 'honey' },
    olives: { label: '橄欖', color: '#7a9e4d', kind: 'olive' },
    truffles: { label: '松露', color: '#5a4636', kind: 'truffle' },
    turtles: { label: '海龜', color: '#4a9e7a', kind: 'turtle' },
    amber: { label: '琥珀', color: '#e89a2f', kind: 'gem' },
    diamonds: { label: '鑽石', color: '#bfe8f4', kind: 'gem' },
    diamond: { label: '鑽石', color: '#bfe8f4', kind: 'gem' },
    jade: { label: '玉石', color: '#3fa87a', kind: 'gem' },
    gold: { label: '金礦', color: '#f2c531', kind: 'ore' },
    silver: { label: '銀礦', color: '#d6dbe2', kind: 'ore' },
    copper: { label: '銅礦', color: '#d87b4a', kind: 'ore' },
    iron: { label: '鐵礦', color: '#9aa2ac', kind: 'ore' },
    coal: { label: '煤礦', color: '#3a3e46', kind: 'ore' },
    oil: { label: '石油', color: '#2c3038', kind: 'oil' },
    uranium: { label: '鈾礦', color: '#8ad84a', kind: 'uranium' },
    aluminium: { label: '鋁礦', color: '#c8d2dc', kind: 'ore' },
    aluminum: { label: '鋁礦', color: '#c8d2dc', kind: 'ore' },
    niter: { label: '硝石', color: '#e8e2d2', kind: 'ore' },
    horses: { label: '馬匹', color: '#a86a42', kind: 'horse' },
    horse: { label: '馬匹', color: '#a86a42', kind: 'horse' },
    stone: { label: '石料', color: '#a8a294', kind: 'stone' },
    marble: { label: '大理石', color: '#eef0f2', kind: 'marble' },
    gypsum: { label: '石膏', color: '#e8e0cc', kind: 'stone' },
    salt: { label: '鹽', color: '#ffffff', kind: 'salt' }
  };
  function resourceStyle(id) {
    var key = normalizeId(id);
    var def = dataDef('RESOURCES', key);
    var base = RESOURCE_STYLE[key] || { label: key, color: '#c9a441', kind: 'generic' };
    return {
      label: def ? defLabel(def, base.label) : base.label,
      color: def ? defColor(def, base.color) : base.color,
      icon: def ? defIcon(def, '') : '',
      kind: base.kind,
      def: def
    };
  }
  civ.resourceLabel = function (id) { return resourceStyle(id).label; };

  function drawGrainIcon(ctx, x, y, s, color) {
    for (var i = -1; i <= 1; i++) {
      var bx = x + i * s * 0.24;
      line(ctx, bx, y + s * 0.42, bx + i * s * 0.08, y - s * 0.3, shade(color, -0.18), Math.max(1, s * 0.06));
      for (var j = 0; j < 4; j++) {
        var gy = y - s * 0.34 + j * s * 0.17;
        ellipse(ctx, bx + i * s * 0.06 - s * 0.1, gy, s * 0.09, s * 0.15, color, -0.5);
        ellipse(ctx, bx + i * s * 0.06 + s * 0.1, gy, s * 0.09, s * 0.15, shade(color, 0.12), 0.5);
      }
    }
  }
  function drawCornIcon(ctx, x, y, s) {
    ellipse(ctx, x, y, s * 0.22, s * 0.44, '#f2c531');
    for (var i = 0; i < 4; i++) {
      line(ctx, x - s * 0.18, y - s * 0.3 + i * s * 0.2, x + s * 0.18, y - s * 0.3 + i * s * 0.2,
        'rgba(190,140,30,0.65)', Math.max(1, s * 0.04));
    }
    line(ctx, x, y - s * 0.42, x, y + s * 0.42, 'rgba(190,140,30,0.5)', Math.max(1, s * 0.04));
    fillPoly(ctx, [
      { x: x - s * 0.14, y: y + s * 0.3 }, { x: x - s * 0.5, y: y + s * 0.52 },
      { x: x - s * 0.42, y: y - s * 0.05 }, { x: x - s * 0.18, y: y + s * 0.05 }
    ], '#5a9e4d');
    fillPoly(ctx, [
      { x: x + s * 0.14, y: y + s * 0.3 }, { x: x + s * 0.5, y: y + s * 0.52 },
      { x: x + s * 0.42, y: y - s * 0.05 }, { x: x + s * 0.18, y: y + s * 0.05 }
    ], '#4a8a42');
  }
  function drawCowIcon(ctx, x, y, s, color) {
    ellipse(ctx, x, y, s * 0.44, s * 0.28, color);
    ellipse(ctx, x - s * 0.12, y - s * 0.06, s * 0.16, s * 0.12, shade(color, -0.25));
    ellipse(ctx, x + s * 0.18, y + s * 0.05, s * 0.12, s * 0.09, '#f2ead8');
    circle(ctx, x + s * 0.46, y - s * 0.14, s * 0.19, color);
    ellipse(ctx, x + s * 0.56, y - s * 0.04, s * 0.13, s * 0.1, '#e8b8a8');
    circle(ctx, x + s * 0.52, y - s * 0.04, s * 0.025, '#5a4636');
    circle(ctx, x + s * 0.62, y - s * 0.04, s * 0.025, '#5a4636');
    circle(ctx, x + s * 0.42, y - s * 0.2, s * 0.035, '#24303c');
    curve(ctx, x + s * 0.34, y - s * 0.3, x + s * 0.3, y - s * 0.44, x + s * 0.2, y - s * 0.46,
      '#e8dcc4', Math.max(1.2, s * 0.06));
    curve(ctx, x + s * 0.56, y - s * 0.3, x + s * 0.62, y - s * 0.44, x + s * 0.72, y - s * 0.44,
      '#e8dcc4', Math.max(1.2, s * 0.06));
    [-0.3, -0.12, 0.18, 0.34].forEach(function (dx) {
      line(ctx, x + dx * s, y + s * 0.2, x + dx * s, y + s * 0.46, shade(color, -0.2), Math.max(1.2, s * 0.07));
    });
    curve(ctx, x - s * 0.44, y - s * 0.12, x - s * 0.58, y + s * 0.16, x - s * 0.52, y + s * 0.4,
      shade(color, -0.25), Math.max(1, s * 0.05));
    circle(ctx, x - s * 0.52, y + s * 0.44, s * 0.06, '#5a4636');
  }
  function drawSheepIcon(ctx, x, y, s) {
    [[-0.3, 0], [-0.08, -0.14], [0.16, -0.1], [0.3, 0.06], [0, 0.1], [-0.2, 0.12]].forEach(function (p) {
      circle(ctx, x + p[0] * s, y + p[1] * s, s * 0.2, '#f4f0e6');
    });
    circle(ctx, x + s * 0.44, y - s * 0.04, s * 0.15, '#6a5a4a');
    ellipse(ctx, x + s * 0.36, y - s * 0.18, s * 0.1, s * 0.05, '#5a4c3e', -0.5);
    circle(ctx, x + s * 0.48, y - s * 0.08, s * 0.03, '#ffffff');
    [-0.24, 0.02, 0.24].forEach(function (dx) {
      line(ctx, x + dx * s, y + s * 0.24, x + dx * s, y + s * 0.46, '#6a5a4a', Math.max(1.2, s * 0.06));
    });
  }
  function drawDeerIcon(ctx, x, y, s, color) {
    ellipse(ctx, x, y + s * 0.06, s * 0.4, s * 0.24, color);
    line(ctx, x + s * 0.3, y - s * 0.04, x + s * 0.48, y - s * 0.34, color, Math.max(1.4, s * 0.11));
    ellipse(ctx, x + s * 0.54, y - s * 0.38, s * 0.15, s * 0.1, shade(color, 0.08), -0.4);
    circle(ctx, x + s * 0.52, y - s * 0.42, s * 0.03, '#24303c');
    [[-0.5, -0.78], [0.42, -0.82]].forEach(function (tip) {
      var bx = x + s * 0.46;
      var by = y - s * 0.46;
      var ex = bx + tip[0] * s * 0.55;
      var ey = by + tip[1] * s * 0.55;
      line(ctx, bx, by, ex, ey, '#8a6a44', Math.max(1.1, s * 0.05));
      line(ctx, lerp(bx, ex, 0.45), lerp(by, ey, 0.45),
        lerp(bx, ex, 0.45) + tip[0] * s * 0.18, lerp(by, ey, 0.45) - s * 0.16,
        '#8a6a44', Math.max(1, s * 0.04));
      line(ctx, lerp(bx, ex, 0.75), lerp(by, ey, 0.75),
        lerp(bx, ex, 0.75) - tip[0] * s * 0.12, lerp(by, ey, 0.75) - s * 0.15,
        '#8a6a44', Math.max(1, s * 0.04));
    });
    [-0.28, -0.08, 0.2, 0.34].forEach(function (dx) {
      line(ctx, x + dx * s, y + s * 0.22, x + dx * s, y + s * 0.5, shade(color, -0.2), Math.max(1.1, s * 0.055));
    });
    circle(ctx, x - s * 0.14, y, s * 0.045, '#f2ead8');
    circle(ctx, x + s * 0.08, y + s * 0.1, s * 0.04, '#f2ead8');
  }
  function drawFishIcon(ctx, x, y, s, color) {
    fillPoly(ctx, [
      { x: x - s * 0.18, y: y }, { x: x - s * 0.52, y: y - s * 0.3 },
      { x: x - s * 0.46, y: y }, { x: x - s * 0.52, y: y + s * 0.3 }
    ], shade(color, -0.18));
    ellipse(ctx, x + s * 0.08, y, s * 0.42, s * 0.24, color);
    ellipse(ctx, x + s * 0.12, y + s * 0.08, s * 0.3, s * 0.12, shade(color, 0.25));
    triangle(ctx, x - s * 0.02, y - s * 0.28, s * 0.3, s * 0.22, shade(color, -0.1));
    circle(ctx, x + s * 0.34, y - s * 0.06, s * 0.045, '#24303c');
    curve(ctx, x + s * 0.2, y - s * 0.18, x + s * 0.12, y, x + s * 0.2, y + s * 0.18,
      shade(color, -0.3), Math.max(1, s * 0.04));
    curve(ctx, x - s * 0.05, y - s * 0.14, x - s * 0.12, y, x - s * 0.05, y + s * 0.14,
      'rgba(255,255,255,0.45)', Math.max(1, s * 0.035));
  }
  function drawCrabIcon(ctx, x, y, s, color) {
    ellipse(ctx, x, y + s * 0.08, s * 0.34, s * 0.24, color);
    circle(ctx, x - s * 0.12, y - s * 0.16, s * 0.055, '#ffffff');
    circle(ctx, x + s * 0.12, y - s * 0.16, s * 0.055, '#ffffff');
    circle(ctx, x - s * 0.12, y - s * 0.16, s * 0.028, '#24303c');
    circle(ctx, x + s * 0.12, y - s * 0.16, s * 0.028, '#24303c');
    [-1, 1].forEach(function (side) {
      circle(ctx, x + side * s * 0.5, y - s * 0.22, s * 0.17, shade(color, 0.08));
      fillPoly(ctx, [
        { x: x + side * s * 0.5, y: y - s * 0.36 },
        { x: x + side * s * 0.68, y: y - s * 0.46 },
        { x: x + side * s * 0.58, y: y - s * 0.2 }
      ], shade(color, -0.12));
      for (var i = 0; i < 3; i++) {
        var ly = y + s * (0.02 + i * 0.14);
        polyline(ctx, [
          { x: x + side * s * 0.3, y: ly },
          { x: x + side * s * 0.52, y: ly + s * 0.08 },
          { x: x + side * s * 0.62, y: ly + s * 0.26 }
        ], shade(color, -0.2), Math.max(1.1, s * 0.055));
      }
    });
  }
  function drawWhaleIcon(ctx, x, y, s, color) {
    ellipse(ctx, x, y + s * 0.08, s * 0.5, s * 0.26, color);
    fillPoly(ctx, [
      { x: x - s * 0.42, y: y }, { x: x - s * 0.66, y: y - s * 0.3 },
      { x: x - s * 0.58, y: y - s * 0.02 }, { x: x - s * 0.7, y: y + s * 0.18 },
      { x: x - s * 0.44, y: y + s * 0.14 }
    ], shade(color, -0.15));
    ellipse(ctx, x + s * 0.1, y + s * 0.2, s * 0.34, s * 0.13, '#dcecf4');
    circle(ctx, x + s * 0.38, y, s * 0.04, '#24303c');
    curve(ctx, x + s * 0.3, y + s * 0.16, x + s * 0.44, y + s * 0.2, x + s * 0.52, y + s * 0.1,
      shade(color, -0.3), Math.max(1, s * 0.04));
    fillPoly(ctx, [
      { x: x + s * 0.05, y: y + s * 0.22 }, { x: x - s * 0.12, y: y + s * 0.48 },
      { x: x + s * 0.2, y: y + s * 0.36 }
    ], shade(color, -0.12));
    for (var i = -1; i <= 1; i++) {
      curve(ctx, x + s * 0.3, y - s * 0.2, x + s * (0.3 + i * 0.12), y - s * 0.44,
        x + s * (0.3 + i * 0.2), y - s * 0.52, 'rgba(170,225,250,0.9)', Math.max(1.1, s * 0.05));
    }
  }
  function drawPearlIcon(ctx, x, y, s) {
    fillPoly(ctx, [
      { x: x - s * 0.5, y: y + s * 0.3 }, { x: x - s * 0.42, y: y - s * 0.28 },
      { x: x, y: y - s * 0.08 }, { x: x + s * 0.42, y: y - s * 0.28 },
      { x: x + s * 0.5, y: y + s * 0.3 }
    ], '#c9a8b8');
    fillPoly(ctx, [
      { x: x - s * 0.5, y: y + s * 0.3 }, { x: x, y: y + s * 0.02 },
      { x: x + s * 0.5, y: y + s * 0.3 }, { x: x, y: y + s * 0.48 }
    ], '#e8d2dc');
    circle(ctx, x, y + s * 0.05, s * 0.24, '#fdf8fa');
    circle(ctx, x - s * 0.08, y - s * 0.03, s * 0.08, '#ffffff');
    star(ctx, x + s * 0.3, y - s * 0.32, s * 0.12, s * 0.045, '#ffffff', 4);
  }
  function drawBananaIcon(ctx, x, y, s) {
    [-0.22, 0, 0.22].forEach(function (dx, i) {
      curve(ctx, x + dx * s, y - s * 0.42, x + (dx - 0.28) * s, y + s * 0.1,
        x + (dx + 0.12) * s, y + s * 0.46, i === 1 ? '#f7dc4a' : '#eccd34',
        Math.max(2, s * 0.17));
    });
    rect(ctx, x - s * 0.07, y - s * 0.54, s * 0.14, s * 0.16, '#7a9e3a');
  }
  function drawCitrusIcon(ctx, x, y, s, color) {
    circle(ctx, x - s * 0.18, y + s * 0.12, s * 0.3, color);
    circle(ctx, x + s * 0.24, y + s * 0.2, s * 0.26, shade(color, 0.1));
    circle(ctx, x + s * 0.02, y - s * 0.18, s * 0.28, shade(color, -0.05));
    circle(ctx, x - s * 0.28, y + s * 0.02, s * 0.08, 'rgba(255,255,255,0.5)');
    ellipse(ctx, x + s * 0.14, y - s * 0.48, s * 0.2, s * 0.09, '#4a9e4d', -0.5);
    line(ctx, x + s * 0.02, y - s * 0.42, x + s * 0.04, y - s * 0.3, '#6a5230', Math.max(1, s * 0.05));
  }
  function drawCottonIcon(ctx, x, y, s) {
    line(ctx, x, y + s * 0.48, x, y - s * 0.1, '#6a7a4a', Math.max(1.2, s * 0.06));
    [[-0.28, -0.18], [0.28, -0.22], [0, -0.4], [-0.14, 0.02], [0.18, 0.04]].forEach(function (p) {
      circle(ctx, x + p[0] * s, y + p[1] * s, s * 0.2, '#ffffff');
      circle(ctx, x + (p[0] - 0.06) * s, y + (p[1] - 0.07) * s, s * 0.09, '#f4f6f8');
    });
    ellipse(ctx, x - s * 0.26, y + s * 0.28, s * 0.2, s * 0.09, '#5a9e4d', 0.6);
    ellipse(ctx, x + s * 0.26, y + s * 0.34, s * 0.2, s * 0.09, '#4a8a42', -0.6);
  }
  function drawDyeIcon(ctx, x, y, s, color) {
    roundRect(ctx, x - s * 0.3, y - s * 0.08, s * 0.6, s * 0.52, s * 0.1, '#8a6a8a');
    ellipse(ctx, x, y - s * 0.08, s * 0.3, s * 0.11, color);
    ellipse(ctx, x - s * 0.08, y - s * 0.11, s * 0.14, s * 0.05, shade(color, 0.3));
    circle(ctx, x + s * 0.18, y - s * 0.3, s * 0.09, withAlpha(color, 0.85));
    circle(ctx, x + s * 0.3, y - s * 0.46, s * 0.06, withAlpha(color, 0.6));
    line(ctx, x - s * 0.42, y - s * 0.46, x - s * 0.05, y - s * 0.05, '#a8845a', Math.max(1.4, s * 0.07));
  }
  function drawFurIcon(ctx, x, y, s, color) {
    fillPoly(ctx, [
      { x: x - s * 0.34, y: y - s * 0.44 }, { x: x + s * 0.34, y: y - s * 0.44 },
      { x: x + s * 0.5, y: y - s * 0.05 }, { x: x + s * 0.28, y: y + s * 0.06 },
      { x: x + s * 0.36, y: y + s * 0.42 }, { x: x + s * 0.12, y: y + s * 0.3 },
      { x: x, y: y + s * 0.5 }, { x: x - s * 0.12, y: y + s * 0.3 },
      { x: x - s * 0.36, y: y + s * 0.42 }, { x: x - s * 0.28, y: y + s * 0.06 },
      { x: x - s * 0.5, y: y - s * 0.05 }
    ], color);
    ellipse(ctx, x, y - s * 0.02, s * 0.2, s * 0.3, shade(color, 0.22));
    for (var i = 0; i < 4; i++) {
      line(ctx, x - s * 0.24 + i * s * 0.16, y - s * 0.3, x - s * 0.2 + i * s * 0.14, y + s * 0.24,
        'rgba(80,54,30,0.4)', Math.max(1, s * 0.035));
    }
  }
  function drawIncenseIcon(ctx, x, y, s, color) {
    ellipse(ctx, x, y + s * 0.36, s * 0.4, s * 0.13, '#8a6a34');
    fillPoly(ctx, [
      { x: x - s * 0.36, y: y + s * 0.28 }, { x: x + s * 0.36, y: y + s * 0.28 },
      { x: x + s * 0.22, y: y + s * 0.48 }, { x: x - s * 0.22, y: y + s * 0.48 }
    ], '#a8843e');
    [-0.16, 0, 0.16].forEach(function (dx, i) {
      line(ctx, x + dx * s, y + s * 0.3, x + dx * s * 1.3, y - s * 0.3, '#7a5230', Math.max(1.1, s * 0.05));
      circle(ctx, x + dx * s * 1.3, y - s * 0.32, s * 0.045, '#f08a3c');
      curve(ctx, x + dx * s * 1.3, y - s * 0.36, x + (dx * 1.3 + (i - 1) * 0.14) * s, y - s * 0.52,
        x + dx * s, y - s * 0.62, withAlpha(color, 0.8), Math.max(1, s * 0.04));
    });
  }
  function drawIvoryIcon(ctx, x, y, s) {
    curve(ctx, x - s * 0.34, y - s * 0.42, x - s * 0.52, y + s * 0.22, x - s * 0.06, y + s * 0.46,
      '#f2ead8', Math.max(2.4, s * 0.19));
    curve(ctx, x + s * 0.34, y - s * 0.42, x + s * 0.52, y + s * 0.22, x + s * 0.06, y + s * 0.46,
      '#e8dcc4', Math.max(2.4, s * 0.19));
    ellipse(ctx, x, y - s * 0.4, s * 0.36, s * 0.14, '#b8a89a');
    circle(ctx, x - s * 0.14, y - s * 0.42, s * 0.045, '#5a4c42');
    circle(ctx, x + s * 0.14, y - s * 0.42, s * 0.045, '#5a4c42');
  }
  function drawSilkIcon(ctx, x, y, s, color) {
    fillPoly(ctx, [
      { x: x - s * 0.44, y: y - s * 0.3 }, { x: x + s * 0.2, y: y - s * 0.46 },
      { x: x + s * 0.44, y: y + s * 0.3 }, { x: x - s * 0.2, y: y + s * 0.46 }
    ], color);
    curve(ctx, x - s * 0.36, y - s * 0.14, x, y + s * 0.02, x + s * 0.34, y - s * 0.08,
      'rgba(255,255,255,0.65)', Math.max(1.2, s * 0.06));
    curve(ctx, x - s * 0.3, y + s * 0.12, x + s * 0.02, y + s * 0.28, x + s * 0.38, y + s * 0.18,
      shade(color, -0.18), Math.max(1.2, s * 0.06));
    ellipse(ctx, x + s * 0.34, y - s * 0.4, s * 0.16, s * 0.1, '#f4f0e6', 0.5);
    circle(ctx, x + s * 0.44, y - s * 0.46, s * 0.07, '#f4f0e6');
  }
  function drawSpiceIcon(ctx, x, y, s, color) {
    fillPoly(ctx, [
      { x: x - s * 0.44, y: y + s * 0.34 }, { x: x, y: y - s * 0.34 },
      { x: x + s * 0.44, y: y + s * 0.34 }
    ], color);
    ellipse(ctx, x, y + s * 0.36, s * 0.46, s * 0.12, shade(color, -0.22));
    circle(ctx, x - s * 0.12, y + s * 0.12, s * 0.05, shade(color, 0.3));
    circle(ctx, x + s * 0.14, y + s * 0.22, s * 0.045, '#f2c531');
    circle(ctx, x + s * 0.02, y - s * 0.08, s * 0.04, shade(color, 0.35));
    curve(ctx, x + s * 0.34, y - s * 0.34, x + s * 0.52, y - s * 0.1, x + s * 0.36, y + s * 0.14,
      '#c93a2f', Math.max(1.6, s * 0.1));
    line(ctx, x + s * 0.34, y - s * 0.34, x + s * 0.42, y - s * 0.46, '#4a8a42', Math.max(1.1, s * 0.05));
  }
  function drawSugarIcon(ctx, x, y, s) {
    for (var i = 0; i < 5; i++) {
      var bx = x + (i - 2) * s * 0.17;
      line(ctx, bx, y + s * 0.46, bx + (i - 2) * s * 0.06, y - s * 0.42,
        i % 2 ? '#a8c46a' : '#8ab85f', Math.max(1.6, s * 0.1));
      line(ctx, bx + (i - 2) * s * 0.03, y, bx + (i - 2) * s * 0.03 + s * 0.07, y,
        'rgba(255,255,255,0.6)', Math.max(1, s * 0.04));
    }
    ellipse(ctx, x - s * 0.4, y - s * 0.3, s * 0.2, s * 0.07, '#6da34e', -0.7);
    ellipse(ctx, x + s * 0.4, y - s * 0.36, s * 0.2, s * 0.07, '#7fbf5a', 0.7);
  }
  function drawTeaIcon(ctx, x, y, s, color) {
    ellipse(ctx, x, y + s * 0.18, s * 0.44, s * 0.28, shade(color, -0.12));
    [[-0.3, 0], [-0.08, -0.16], [0.16, -0.12], [0.34, 0.04], [0, 0.08]].forEach(function (p) {
      circle(ctx, x + p[0] * s, y + p[1] * s, s * 0.2, color);
    });
    for (var i = 0; i < 5; i++) {
      var lx = x + (i - 2) * s * 0.18;
      ellipse(ctx, lx, y - s * 0.34 - (i % 2) * s * 0.08, s * 0.11, s * 0.05,
        shade(color, 0.28), (i - 2) * 0.35);
    }
    roundRect(ctx, x - s * 0.2, y + s * 0.34, s * 0.4, s * 0.14, s * 0.05, '#8a6238');
  }
  function drawTobaccoIcon(ctx, x, y, s, color) {
    line(ctx, x, y + s * 0.48, x, y - s * 0.42, '#6a7a3a', Math.max(1.4, s * 0.07));
    [-1, 1].forEach(function (side) {
      for (var i = 0; i < 3; i++) {
        var ly = y + s * (0.28 - i * 0.26);
        ellipse(ctx, x + side * s * (0.26 - i * 0.04), ly, s * (0.28 - i * 0.045), s * 0.11,
          i % 2 ? shade(color, 0.1) : color, side * -0.45);
      }
    });
    circle(ctx, x, y - s * 0.48, s * 0.07, '#e58bb1');
    circle(ctx, x - s * 0.12, y - s * 0.4, s * 0.055, '#f0a8c4');
    circle(ctx, x + s * 0.12, y - s * 0.4, s * 0.055, '#f0a8c4');
  }
  function drawGrapesIcon(ctx, x, y, s, color) {
    var rows = [3, 4, 3, 2, 1];
    rows.forEach(function (count, row) {
      for (var i = 0; i < count; i++) {
        var gx = x + (i - (count - 1) / 2) * s * 0.24;
        var gy = y - s * 0.26 + row * s * 0.2;
        circle(ctx, gx, gy, s * 0.13, row % 2 ? shade(color, 0.12) : color);
        circle(ctx, gx - s * 0.04, gy - s * 0.04, s * 0.04, 'rgba(255,255,255,0.55)');
      }
    });
    line(ctx, x, y - s * 0.36, x + s * 0.06, y - s * 0.52, '#6a5230', Math.max(1.2, s * 0.06));
    ellipse(ctx, x + s * 0.24, y - s * 0.46, s * 0.2, s * 0.09, '#4a9e4d', -0.45);
  }
  function drawCoffeeIcon(ctx, x, y, s, color) {
    [-0.2, 0.2].forEach(function (dx, i) {
      ellipse(ctx, x + dx * s, y + (i ? s * 0.1 : -s * 0.08), s * 0.24, s * 0.34, color, dx);
      curve(ctx, x + dx * s, y - s * 0.36 + (i ? s * 0.18 : 0),
        x + (dx - 0.08) * s, y + (i ? s * 0.1 : -s * 0.08),
        x + dx * s, y + s * 0.24 + (i ? s * 0.18 : 0),
        shade(color, -0.35), Math.max(1.2, s * 0.05));
    });
    ellipse(ctx, x, y - s * 0.44, s * 0.22, s * 0.09, '#4a9e4d', -0.3);
    circle(ctx, x - s * 0.42, y + s * 0.34, s * 0.09, '#c93a2f');
    circle(ctx, x + s * 0.44, y + s * 0.38, s * 0.09, '#d84a3a');
  }
  function drawCocoaIcon(ctx, x, y, s, color) {
    ellipse(ctx, x, y, s * 0.26, s * 0.46, '#d88a3a', 0.25);
    for (var i = -1; i <= 1; i++) {
      curve(ctx, x + i * s * 0.13, y - s * 0.4, x + i * s * 0.2, y, x + i * s * 0.13, y + s * 0.4,
        'rgba(150,90,34,0.7)', Math.max(1.1, s * 0.045));
    }
    line(ctx, x - s * 0.1, y - s * 0.42, x - s * 0.2, y - s * 0.56, '#6a5230', Math.max(1.2, s * 0.06));
    ellipse(ctx, x + s * 0.34, y - s * 0.34, s * 0.2, s * 0.09, '#3d8a4d', -0.55);
    ellipse(ctx, x - s * 0.38, y + s * 0.3, s * 0.18, s * 0.08, color, 0.5);
  }
  function drawHoneyIcon(ctx, x, y, s, color) {
    for (var row = 0; row < 3; row++) {
      for (var col = 0; col < 3 - (row === 1 ? 0 : 1); col++) {
        var hx = x + (col - 1) * s * 0.3 + (row % 2 ? s * 0.15 : 0);
        var hy = y + (row - 1) * s * 0.27;
        var pts = [];
        for (var i = 0; i < 6; i++) {
          var a = i / 6 * TAU + Math.PI / 6;
          pts.push({ x: hx + Math.cos(a) * s * 0.16, y: hy + Math.sin(a) * s * 0.16 });
        }
        fillPoly(ctx, pts, row % 2 ? shade(color, 0.14) : color);
        strokePoly(ctx, pts, shade(color, -0.28), Math.max(1, s * 0.035));
      }
    }
    ellipse(ctx, x + s * 0.42, y - s * 0.42, s * 0.13, s * 0.1, '#f2c531');
    ellipse(ctx, x + s * 0.36, y - s * 0.54, s * 0.11, s * 0.05, 'rgba(255,255,255,0.8)', -0.5);
    ellipse(ctx, x + s * 0.5, y - s * 0.54, s * 0.11, s * 0.05, 'rgba(255,255,255,0.8)', 0.5);
    line(ctx, x + s * 0.38, y - s * 0.5, x + s * 0.38, y - s * 0.34, '#5a4636', Math.max(1, s * 0.04));
    line(ctx, x + s * 0.46, y - s * 0.5, x + s * 0.46, y - s * 0.34, '#5a4636', Math.max(1, s * 0.04));
  }
  function drawOliveIcon(ctx, x, y, s, color) {
    curve(ctx, x - s * 0.44, y + s * 0.34, x, y - s * 0.1, x + s * 0.44, y - s * 0.36,
      '#7a8a5a', Math.max(1.3, s * 0.06));
    for (var i = 0; i < 5; i++) {
      var t = i / 4;
      var lx = lerp(x - s * 0.36, x + s * 0.38, t);
      var ly = lerp(y + s * 0.24, y - s * 0.3, t);
      ellipse(ctx, lx, ly - s * 0.12, s * 0.17, s * 0.06, '#8aa874', -0.7);
      ellipse(ctx, lx, ly + s * 0.1, s * 0.15, s * 0.055, '#7a9e64', 0.6);
    }
    [[-0.2, 0.24], [0.06, 0.02], [0.3, -0.14]].forEach(function (p) {
      ellipse(ctx, x + p[0] * s, y + p[1] * s, s * 0.11, s * 0.15, color, 0.4);
      circle(ctx, x + (p[0] - 0.035) * s, y + (p[1] - 0.05) * s, s * 0.03, 'rgba(255,255,255,0.6)');
    });
  }
  function drawTruffleIcon(ctx, x, y, s, color) {
    circle(ctx, x - s * 0.18, y + s * 0.1, s * 0.3, color);
    circle(ctx, x + s * 0.24, y + s * 0.16, s * 0.24, shade(color, 0.12));
    circle(ctx, x + s * 0.02, y - s * 0.18, s * 0.22, shade(color, -0.08));
    [[-0.28, 0], [-0.06, 0.2], [0.18, 0.08], [0.34, 0.26], [0, -0.26]].forEach(function (p) {
      circle(ctx, x + p[0] * s, y + p[1] * s, s * 0.035, 'rgba(240,225,200,0.65)');
    });
    ellipse(ctx, x - s * 0.4, y - s * 0.36, s * 0.18, s * 0.08, '#5a9e4d', -0.5);
  }
  function drawTurtleIcon(ctx, x, y, s, color) {
    ellipse(ctx, x, y, s * 0.38, s * 0.3, shade(color, -0.1));
    ellipse(ctx, x, y, s * 0.28, s * 0.21, color);
    diamond(ctx, x, y, s * 0.13, s * 0.11, shade(color, -0.25));
    diamond(ctx, x - s * 0.2, y - s * 0.08, s * 0.09, s * 0.075, shade(color, -0.2));
    diamond(ctx, x + s * 0.2, y - s * 0.08, s * 0.09, s * 0.075, shade(color, -0.2));
    circle(ctx, x + s * 0.48, y - s * 0.06, s * 0.13, shade(color, 0.18));
    circle(ctx, x + s * 0.52, y - s * 0.1, s * 0.03, '#24303c');
    [[-0.34, -0.3, -0.7], [0.3, -0.32, 0.7], [-0.34, 0.3, 0.7], [0.3, 0.32, -0.7]].forEach(function (p) {
      ellipse(ctx, x + p[0] * s, y + p[1] * s, s * 0.17, s * 0.08, shade(color, 0.12), p[2]);
    });
  }
  function drawGemIcon(ctx, x, y, s, color) {
    fillPoly(ctx, [
      { x: x - s * 0.42, y: y - s * 0.22 }, { x: x - s * 0.2, y: y - s * 0.44 },
      { x: x + s * 0.2, y: y - s * 0.44 }, { x: x + s * 0.42, y: y - s * 0.22 },
      { x: x, y: y + s * 0.5 }
    ], color);
    fillPoly(ctx, [
      { x: x - s * 0.42, y: y - s * 0.22 }, { x: x + s * 0.42, y: y - s * 0.22 },
      { x: x, y: y + s * 0.5 }
    ], shade(color, -0.16));
    fillPoly(ctx, [
      { x: x - s * 0.2, y: y - s * 0.44 }, { x: x + s * 0.2, y: y - s * 0.44 },
      { x: x + s * 0.1, y: y - s * 0.22 }, { x: x - s * 0.1, y: y - s * 0.22 }
    ], shade(color, 0.3));
    line(ctx, x - s * 0.42, y - s * 0.22, x + s * 0.42, y - s * 0.22, 'rgba(255,255,255,0.75)', Math.max(1, s * 0.04));
    line(ctx, x - s * 0.1, y - s * 0.22, x, y + s * 0.5, 'rgba(255,255,255,0.5)', Math.max(1, s * 0.035));
    line(ctx, x + s * 0.1, y - s * 0.22, x, y + s * 0.5, 'rgba(0,0,0,0.18)', Math.max(1, s * 0.035));
    star(ctx, x + s * 0.36, y - s * 0.42, s * 0.13, s * 0.045, '#ffffff', 4);
  }
  function drawOreIcon(ctx, x, y, s, color) {
    fillPoly(ctx, [
      { x: x - s * 0.48, y: y + s * 0.36 }, { x: x - s * 0.34, y: y - s * 0.12 },
      { x: x - s * 0.05, y: y - s * 0.34 }, { x: x + s * 0.3, y: y - s * 0.2 },
      { x: x + s * 0.48, y: y + s * 0.36 }
    ], '#8d8578');
    fillPoly(ctx, [
      { x: x - s * 0.05, y: y - s * 0.34 }, { x: x + s * 0.3, y: y - s * 0.2 },
      { x: x + s * 0.48, y: y + s * 0.36 }, { x: x + s * 0.08, y: y + s * 0.36 }
    ], '#716a5e');
    [[-0.24, 0.05, 0.11], [0.05, -0.12, 0.13], [0.26, 0.14, 0.1], [-0.02, 0.22, 0.09], [0.34, -0.05, 0.07]].forEach(function (p) {
      diamond(ctx, x + p[0] * s, y + p[1] * s, s * p[2] * 0.75, s * p[2], color);
      circle(ctx, x + (p[0] - 0.025) * s, y + (p[1] - 0.035) * s, s * 0.025, 'rgba(255,255,255,0.8)');
    });
  }
  function drawOilIcon(ctx, x, y, s) {
    ellipse(ctx, x, y + s * 0.36, s * 0.46, s * 0.14, 'rgba(30,34,42,0.85)');
    ellipse(ctx, x - s * 0.1, y + s * 0.32, s * 0.24, s * 0.07, 'rgba(90,110,150,0.55)');
    fillPoly(ctx, [
      { x: x, y: y - s * 0.52 }, { x: x + s * 0.3, y: y + s * 0.08 },
      { x: x + s * 0.2, y: y + s * 0.34 }, { x: x - s * 0.2, y: y + s * 0.34 },
      { x: x - s * 0.3, y: y + s * 0.08 }
    ], '#232830');
    ellipse(ctx, x - s * 0.1, y + s * 0.08, s * 0.08, s * 0.18, 'rgba(160,190,230,0.55)', 0.25);
  }
  function drawUraniumIcon(ctx, x, y, s, color) {
    circle(ctx, x, y, s * 0.13, color);
    for (var i = 0; i < 3; i++) {
      var a = -Math.PI / 2 + i * TAU / 3;
      var bx = x + Math.cos(a) * s * 0.34;
      var by = y + Math.sin(a) * s * 0.34;
      ctx.beginPath();
      ctx.moveTo(x + Math.cos(a - 0.52) * s * 0.18, y + Math.sin(a - 0.52) * s * 0.18);
      ctx.arc(x, y, s * 0.18, a - 0.52, a + 0.52);
      ctx.lineTo(x + Math.cos(a + 0.52) * s * 0.5, y + Math.sin(a + 0.52) * s * 0.5);
      ctx.arc(x, y, s * 0.5, a + 0.52, a - 0.52, true);
      ctx.closePath();
      setFill(ctx, color);
      ctx.fill();
      circle(ctx, bx, by, s * 0.035, shade(color, 0.3));
    }
    ring(ctx, x, y, s * 0.56, withAlpha(color, 0.55), Math.max(1, s * 0.04));
  }
  function drawHorseIcon(ctx, x, y, s, color) {
    ellipse(ctx, x - s * 0.04, y, s * 0.42, s * 0.25, color);
    polyline(ctx, [
      { x: x + s * 0.24, y: y - s * 0.1 }, { x: x + s * 0.44, y: y - s * 0.42 },
      { x: x + s * 0.62, y: y - s * 0.34 }
    ], color, Math.max(2, s * 0.17));
    ellipse(ctx, x + s * 0.56, y - s * 0.36, s * 0.17, s * 0.1, shade(color, 0.06), 0.45);
    triangle(ctx, x + s * 0.4, y - s * 0.54, s * 0.1, s * 0.18, shade(color, -0.1));
    curve(ctx, x + s * 0.34, y - s * 0.5, x + s * 0.18, y - s * 0.28, x + s * 0.22, y - s * 0.02,
      '#5a3a26', Math.max(1.6, s * 0.11));
    circle(ctx, x + s * 0.52, y - s * 0.42, s * 0.032, '#24303c');
    [-0.32, -0.14, 0.18, 0.32].forEach(function (dx, i) {
      polyline(ctx, [
        { x: x + dx * s, y: y + s * 0.18 },
        { x: x + (dx + (i % 2 ? 0.05 : -0.03)) * s, y: y + s * 0.36 },
        { x: x + dx * s, y: y + s * 0.52 }
      ], shade(color, -0.16), Math.max(1.2, s * 0.07));
    });
    curve(ctx, x - s * 0.44, y - s * 0.14, x - s * 0.62, y + s * 0.18, x - s * 0.54, y + s * 0.46,
      '#5a3a26', Math.max(1.6, s * 0.1));
  }
  function drawStoneIcon(ctx, x, y, s, color, marble) {
    fillPoly(ctx, [
      { x: x - s * 0.46, y: y + s * 0.34 }, { x: x - s * 0.3, y: y - s * 0.2 },
      { x: x + s * 0.08, y: y - s * 0.38 }, { x: x + s * 0.42, y: y - s * 0.08 },
      { x: x + s * 0.36, y: y + s * 0.34 }
    ], color);
    fillPoly(ctx, [
      { x: x + s * 0.08, y: y - s * 0.38 }, { x: x + s * 0.42, y: y - s * 0.08 },
      { x: x + s * 0.36, y: y + s * 0.34 }, { x: x + s * 0.02, y: y + s * 0.34 }
    ], shade(color, -0.14));
    if (marble) {
      curve(ctx, x - s * 0.3, y - s * 0.1, x - s * 0.02, y + s * 0.05, x + s * 0.3, y - s * 0.02,
        'rgba(150,165,180,0.75)', Math.max(1, s * 0.045));
      curve(ctx, x - s * 0.2, y + s * 0.2, x + s * 0.08, y + s * 0.12, x + s * 0.34, y + s * 0.24,
        'rgba(170,185,200,0.65)', Math.max(1, s * 0.04));
    } else {
      line(ctx, x - s * 0.24, y + s * 0.08, x + s * 0.2, y - s * 0.14, 'rgba(90,86,76,0.55)', Math.max(1, s * 0.04));
      line(ctx, x - s * 0.08, y + s * 0.28, x + s * 0.26, y + s * 0.1, 'rgba(90,86,76,0.45)', Math.max(1, s * 0.04));
    }
  }
  function drawSaltIcon(ctx, x, y, s) {
    fillPoly(ctx, [
      { x: x - s * 0.48, y: y + s * 0.36 }, { x: x - s * 0.12, y: y - s * 0.3 },
      { x: x + s * 0.3, y: y + s * 0.36 }
    ], '#ffffff');
    fillPoly(ctx, [
      { x: x - s * 0.12, y: y - s * 0.3 }, { x: x + s * 0.48, y: y + s * 0.36 },
      { x: x + s * 0.3, y: y + s * 0.36 }
    ], '#e2e8ee');
    star(ctx, x - s * 0.2, y - s * 0.02, s * 0.09, s * 0.035, '#cfe0ea', 4);
    star(ctx, x + s * 0.16, y + s * 0.16, s * 0.08, s * 0.03, '#cfe0ea', 4);
    ellipse(ctx, x, y + s * 0.42, s * 0.5, s * 0.09, 'rgba(210,222,232,0.8)');
  }
  function drawGenericResource(ctx, x, y, s, color, label) {
    diamond(ctx, x, y, s * 0.4, s * 0.48, color);
    diamond(ctx, x, y - s * 0.08, s * 0.24, s * 0.3, shade(color, 0.25));
    text(ctx, str(label).slice(0, 1), x, y + s * 0.02, s * 0.52, readableOn(color), 'center', '700');
  }
  function drawResourceIcon(ctx, resourceId, x, y, s) {
    var style = resourceStyle(resourceId);
    if (style.icon && style.kind === 'generic') {
      text(ctx, style.icon, x, y, s * 1.05, '#ffffff');
      return style;
    }
    var kind = style.kind;
    if (kind === 'grain') drawGrainIcon(ctx, x, y, s, style.color);
    else if (kind === 'corn') drawCornIcon(ctx, x, y, s);
    else if (kind === 'cow') drawCowIcon(ctx, x, y, s, style.color);
    else if (kind === 'sheep') drawSheepIcon(ctx, x, y, s);
    else if (kind === 'deer') drawDeerIcon(ctx, x, y, s, style.color);
    else if (kind === 'fish') drawFishIcon(ctx, x, y, s, style.color);
    else if (kind === 'crab') drawCrabIcon(ctx, x, y, s, style.color);
    else if (kind === 'whale') drawWhaleIcon(ctx, x, y, s, style.color);
    else if (kind === 'pearl') drawPearlIcon(ctx, x, y, s);
    else if (kind === 'banana') drawBananaIcon(ctx, x, y, s);
    else if (kind === 'citrus') drawCitrusIcon(ctx, x, y, s, style.color);
    else if (kind === 'cotton') drawCottonIcon(ctx, x, y, s);
    else if (kind === 'dye') drawDyeIcon(ctx, x, y, s, style.color);
    else if (kind === 'fur') drawFurIcon(ctx, x, y, s, style.color);
    else if (kind === 'incense') drawIncenseIcon(ctx, x, y, s, style.color);
    else if (kind === 'ivory') drawIvoryIcon(ctx, x, y, s);
    else if (kind === 'silk') drawSilkIcon(ctx, x, y, s, style.color);
    else if (kind === 'spice') drawSpiceIcon(ctx, x, y, s, style.color);
    else if (kind === 'sugar') drawSugarIcon(ctx, x, y, s);
    else if (kind === 'tea') drawTeaIcon(ctx, x, y, s, style.color);
    else if (kind === 'tobacco') drawTobaccoIcon(ctx, x, y, s, style.color);
    else if (kind === 'grapes') drawGrapesIcon(ctx, x, y, s, style.color);
    else if (kind === 'coffee') drawCoffeeIcon(ctx, x, y, s, style.color);
    else if (kind === 'cocoa') drawCocoaIcon(ctx, x, y, s, style.color);
    else if (kind === 'honey') drawHoneyIcon(ctx, x, y, s, style.color);
    else if (kind === 'olive') drawOliveIcon(ctx, x, y, s, style.color);
    else if (kind === 'truffle') drawTruffleIcon(ctx, x, y, s, style.color);
    else if (kind === 'turtle') drawTurtleIcon(ctx, x, y, s, style.color);
    else if (kind === 'gem') drawGemIcon(ctx, x, y, s, style.color);
    else if (kind === 'ore') drawOreIcon(ctx, x, y, s, style.color);
    else if (kind === 'oil') drawOilIcon(ctx, x, y, s);
    else if (kind === 'uranium') drawUraniumIcon(ctx, x, y, s, style.color);
    else if (kind === 'horse') drawHorseIcon(ctx, x, y, s, style.color);
    else if (kind === 'stone') drawStoneIcon(ctx, x, y, s, style.color, false);
    else if (kind === 'marble') drawStoneIcon(ctx, x, y, s, style.color, true);
    else if (kind === 'salt') drawSaltIcon(ctx, x, y, s);
    else drawGenericResource(ctx, x, y, s, style.color, style.label);
    return style;
  }
  civ.drawResourceIcon = drawResourceIcon;
  function drawResource(ctx, tile, cx, cy, size, strategic) {
    if (!tile.resource) return;
    var s = size * (strategic ? 0.52 : 0.34);
    var x = cx + (strategic ? 0 : size * 0.34);
    var y = cy + (strategic ? size * 0.08 : -size * 0.34);
    if (!strategic) {
      circle(ctx, x, y, s * 0.78, 'rgba(24,30,38,0.42)');
      ring(ctx, x, y, s * 0.78, 'rgba(255,255,255,0.65)', Math.max(1, size * 0.028));
    }
    drawResourceIcon(ctx, tile.resource, x, y, s);
    if (tile.resourceAmount != null && size > 36) {
      text(ctx, tile.resourceAmount, x + s * 0.62, y + s * 0.58, size * 0.2, '#ffffff', 'center', '700');
    }
  }

  /* ================= 改良設施 ================= */
  var IMPROVEMENT_LABELS = {
    farm: '農場', mine: '礦場', quarry: '採石場', plantation: '種植園',
    camp: '營地', pasture: '牧場', fishing_boats: '漁船', lumber_mill: '伐木場',
    oil_well: '油井', offshore_platform: '海上平台', fort: '堡壘',
    airstrip: '簡易機場', seaside_resort: '海濱度假村', ski_resort: '滑雪度假村',
    wind_farm: '風力發電場', solar_farm: '太陽能發電場', geothermal_plant: '地熱發電廠',
    railroad: '鐵路', road: '道路', fishery: '漁場', terrace_farm: '梯田',
    stepwell: '階梯井', chateau: '城堡莊園', mission: '傳教站', trading_dome: '貿易穹頂',
    great_wall: '長城', kampung: '水上村落', mekewap: '克里營地', open_air_museum: '露天博物館',
    rock_hewn_church: '岩石教堂', chemamull: '切馬穆爾', golf_course: '高爾夫球場',
    hockey_rink: '冰球場', outback_station: '內陸牧站', sphinx: '獅身人面像',
    alcazar: '城堡', ziggurat: '金字形神塔', colossal_head: '巨石頭像',
    moai: '摩艾石像', monastery: '修道院', nazca_line: '納斯卡線',
    pairidaeza: '波斯花園', cahokia_mounds: '卡霍基亞土丘', kurgan: '庫爾干墓塚',
    nubian_pyramid: '努比亞金字塔', qhapaq_nan: '印加道路', roman_fort: '羅馬堡壘',
    wat: '寺院', batey: '巴特伊球場', ice_hockey_rink: '冰球場'
  };
  civ.improvementLabel = function (id) {
    var key = normalizeId(id);
    var def = dataDef('IMPROVEMENTS', key);
    if (def) return defLabel(def, key);
    return IMPROVEMENT_LABELS[key] || key;
  };
  function drawFarm(ctx, tile, cx, cy, size) {
    var rows = 5;
    for (var i = 0; i < rows; i++) {
      var t = i / (rows - 1);
      var y = cy + lerp(-size * 0.42, size * 0.44, t);
      var half = size * (0.34 + Math.sin(t * Math.PI) * 0.34);
      var color = i % 2 ? '#d8b85a' : '#b8c46a';
      polyline(ctx, [
        { x: cx - half, y: y + size * 0.06 },
        { x: cx, y: y - size * 0.03 },
        { x: cx + half, y: y + size * 0.06 }
      ], color, Math.max(1.6, size * 0.07));
      for (var j = 0; j < 6; j++) {
        var x = cx + lerp(-half * 0.85, half * 0.85, j / 5);
        line(ctx, x, y, x, y - size * 0.09, shade(color, -0.2), Math.max(1, size * 0.028));
        ellipse(ctx, x, y - size * 0.11, size * 0.028, size * 0.05, shade(color, 0.18));
      }
    }
    rect(ctx, cx - size * 0.52, cy - size * 0.52, size * 0.2, size * 0.16, '#c95a3a');
    triangle(ctx, cx - size * 0.42, cy - size * 0.56, size * 0.26, size * 0.13, '#8a4630');
  }
  function drawMine(ctx, tile, cx, cy, size, time) {
    fillPoly(ctx, [
      { x: cx - size * 0.52, y: cy + size * 0.42 },
      { x: cx - size * 0.28, y: cy - size * 0.2 },
      { x: cx + size * 0.18, y: cy - size * 0.34 },
      { x: cx + size * 0.52, y: cy + size * 0.42 }
    ], '#8d8578');
    fillPoly(ctx, [
      { x: cx - size * 0.2, y: cy + size * 0.42 },
      { x: cx - size * 0.14, y: cy - size * 0.08 },
      { x: cx + size * 0.14, y: cy - size * 0.08 },
      { x: cx + size * 0.2, y: cy + size * 0.42 }
    ], '#33291f');
    rect(ctx, cx - size * 0.24, cy - size * 0.16, size * 0.48, size * 0.09, '#7a5a3a');
    rect(ctx, cx - size * 0.24, cy - size * 0.16, size * 0.08, size * 0.58, '#8a6a44');
    rect(ctx, cx + size * 0.16, cy - size * 0.16, size * 0.08, size * 0.58, '#8a6a44');
    line(ctx, cx - size * 0.42, cy + size * 0.48, cx + size * 0.42, cy + size * 0.48, '#6a6e76', Math.max(1.2, size * 0.04));
    line(ctx, cx - size * 0.42, cy + size * 0.56, cx + size * 0.42, cy + size * 0.56, '#6a6e76', Math.max(1.2, size * 0.04));
    for (var i = 0; i < 5; i++) {
      var x = cx + (i - 2) * size * 0.19;
      line(ctx, x, cy + size * 0.45, x, cy + size * 0.59, '#7a5a3a', Math.max(1, size * 0.045));
    }
    var cartX = cx + Math.sin(num(time) * 0.0007 + tile.q) * size * 0.2;
    roundRect(ctx, cartX - size * 0.13, cy + size * 0.3, size * 0.26, size * 0.15, size * 0.03, '#5a4636');
    circle(ctx, cartX - size * 0.07, cy + size * 0.48, size * 0.04, '#2c3038');
    circle(ctx, cartX + size * 0.07, cy + size * 0.48, size * 0.04, '#2c3038');
    diamond(ctx, cartX, cy + size * 0.28, size * 0.07, size * 0.06, '#c9a441');
    drawOreIcon(ctx, cx + size * 0.42, cy - size * 0.34, size * 0.24, '#d8b84a');
  }
  function drawQuarry(ctx, tile, cx, cy, size) {
    var layers = ['#c8c0ae', '#b4ab96', '#9e9682', '#88806e'];
    layers.forEach(function (color, i) {
      var inset = i * size * 0.11;
      var y = cy - size * 0.34 + i * size * 0.2;
      fillPoly(ctx, [
        { x: cx - size * 0.58 + inset, y: y + size * 0.18 },
        { x: cx - size * 0.42 + inset, y: y },
        { x: cx + size * 0.42 - inset, y: y },
        { x: cx + size * 0.58 - inset, y: y + size * 0.18 }
      ], color);
    });
    rect(ctx, cx - size * 0.44, cy + size * 0.28, size * 0.24, size * 0.16, '#e8e2d2');
    rect(ctx, cx - size * 0.14, cy + size * 0.34, size * 0.24, size * 0.16, '#ddd4c0');
    rect(ctx, cx + size * 0.18, cy + size * 0.26, size * 0.22, size * 0.15, '#f0eadc');
    line(ctx, cx + size * 0.34, cy - size * 0.48, cx + size * 0.34, cy + size * 0.1, '#7a5a3a', Math.max(1.4, size * 0.05));
    line(ctx, cx + size * 0.34, cy - size * 0.48, cx + size * 0.05, cy - size * 0.36, '#7a5a3a', Math.max(1.2, size * 0.04));
    line(ctx, cx + size * 0.08, cy - size * 0.37, cx + size * 0.08, cy - size * 0.12, '#5a4636', Math.max(1, size * 0.03));
    rect(ctx, cx - size * 0.02, cy - size * 0.14, size * 0.2, size * 0.13, '#e8e2d2');
  }
  function drawPlantation(ctx, tile, cx, cy, size) {
    for (var row = 0; row < 3; row++) {
      for (var col = 0; col < 4; col++) {
        var x = cx + (col - 1.5) * size * 0.34 + (row % 2) * size * 0.1;
        var y = cy + (row - 1) * size * 0.32;
        line(ctx, x, y + size * 0.14, x, y - size * 0.08, '#6a5230', Math.max(1.1, size * 0.04));
        circle(ctx, x, y - size * 0.16, size * 0.15, row % 2 ? '#4a9e4d' : '#3d8a42');
        circle(ctx, x - size * 0.05, y - size * 0.2, size * 0.05, '#f29a2f');
        circle(ctx, x + size * 0.06, y - size * 0.1, size * 0.045, '#f2b84a');
      }
    }
    rect(ctx, cx - size * 0.58, cy + size * 0.42, size * 0.22, size * 0.15, '#e8dcc4');
    triangle(ctx, cx - size * 0.47, cy + size * 0.39, size * 0.28, size * 0.12, '#b5523c');
  }
  function drawCamp(ctx, tile, cx, cy, size, time) {
    triangle(ctx, cx - size * 0.16, cy + size * 0.08, size * 0.72, size * 0.62, '#c9b18a');
    triangle(ctx, cx - size * 0.16, cy + size * 0.14, size * 0.3, size * 0.42, '#5a4636');
    line(ctx, cx - size * 0.16, cy - size * 0.24, cx - size * 0.16, cy + size * 0.38, '#8a6a44', Math.max(1, size * 0.035));
    var flicker = 0.85 + 0.15 * Math.sin(num(time) * 0.012 + tile.q * 3);
    ellipse(ctx, cx + size * 0.38, cy + size * 0.3, size * 0.14, size * 0.05, '#5a4636');
    fillPoly(ctx, [
      { x: cx + size * 0.3, y: cy + size * 0.3 },
      { x: cx + size * 0.38, y: cy + size * (0.3 - 0.24 * flicker) },
      { x: cx + size * 0.46, y: cy + size * 0.3 }
    ], '#f08a3c');
    fillPoly(ctx, [
      { x: cx + size * 0.34, y: cy + size * 0.3 },
      { x: cx + size * 0.38, y: cy + size * (0.3 - 0.15 * flicker) },
      { x: cx + size * 0.42, y: cy + size * 0.3 }
    ], '#f8d84a');
    line(ctx, cx + size * 0.28, cy + size * 0.34, cx + size * 0.48, cy + size * 0.28, '#7a5230', Math.max(1.2, size * 0.045));
    line(ctx, cx + size * 0.28, cy + size * 0.28, cx + size * 0.48, cy + size * 0.34, '#7a5230', Math.max(1.2, size * 0.045));
    drawPineTree(ctx, cx - size * 0.56, cy + size * 0.36, size * 0.52, '#2f6626');
    drawPineTree(ctx, cx + size * 0.58, cy - size * 0.08, size * 0.44, '#38752c');
  }
  function drawPasture(ctx, tile, cx, cy, size) {
    ellipse(ctx, cx, cy + size * 0.18, size * 0.62, size * 0.36, 'rgba(150,190,105,0.55)');
    var posts = 7;
    for (var i = 0; i < posts; i++) {
      var a = i / posts * TAU;
      var x = cx + Math.cos(a) * size * 0.62;
      var y = cy + size * 0.12 + Math.sin(a) * size * 0.38;
      line(ctx, x, y, x, y - size * 0.16, '#8a6a44', Math.max(1.2, size * 0.045));
    }
    ctx.beginPath();
    if (typeof ctx.ellipse === 'function') {
      ctx.ellipse(cx, cy + size * 0.02, size * 0.62, size * 0.38, 0, 0, TAU);
    } else ctx.arc(cx, cy, size * 0.5, 0, TAU);
    setStroke(ctx, 'rgba(138,106,68,0.85)', Math.max(1, size * 0.035));
    ctx.stroke();
    drawCowIcon(ctx, cx - size * 0.18, cy + size * 0.08, size * 0.42, '#a8744a');
    drawSheepIcon(ctx, cx + size * 0.36, cy + size * 0.3, size * 0.34);
    ellipse(ctx, cx + size * 0.42, cy - size * 0.3, size * 0.18, size * 0.09, '#e0c06a');
  }
  function drawFishingBoats(ctx, tile, cx, cy, size, time) {
    var bob = Math.sin(num(time) * 0.002 + tile.q * 1.7) * size * 0.035;
    var x = cx;
    var y = cy + bob;
    fillPoly(ctx, [
      { x: x - size * 0.42, y: y + size * 0.14 },
      { x: x + size * 0.42, y: y + size * 0.14 },
      { x: x + size * 0.28, y: y + size * 0.34 },
      { x: x - size * 0.28, y: y + size * 0.34 }
    ], '#8a5a34');
    rect(ctx, x - size * 0.42, y + size * 0.08, size * 0.84, size * 0.08, '#a8744a');
    line(ctx, x, y + size * 0.1, x, y - size * 0.52, '#6a5230', Math.max(1.4, size * 0.05));
    fillPoly(ctx, [
      { x: x + size * 0.03, y: y - size * 0.5 },
      { x: x + size * 0.03, y: y + size * 0.02 },
      { x: x + size * 0.36, y: y + size * 0.02 }
    ], '#f4f0e6');
    fillPoly(ctx, [
      { x: x - size * 0.03, y: y - size * 0.42 },
      { x: x - size * 0.03, y: y + size * 0.02 },
      { x: x - size * 0.28, y: y + size * 0.02 }
    ], '#e8dcc4');
    triangle(ctx, x + size * 0.08, y - size * 0.54, size * 0.16, size * 0.1, '#d64541');
    for (var i = 0; i < 3; i++) {
      curve(ctx, x - size * 0.5 + i * size * 0.36, y + size * 0.44,
        x - size * 0.34 + i * size * 0.36, y + size * 0.36,
        x - size * 0.18 + i * size * 0.36, y + size * 0.44,
        'rgba(255,255,255,0.7)', Math.max(1.1, size * 0.04));
    }
    drawFishIcon(ctx, cx + size * 0.44, cy - size * 0.36, size * 0.26, '#7fc4de');
  }
  function drawLumberMill(ctx, tile, cx, cy, size, time) {
    drawPineTree(ctx, cx - size * 0.5, cy + size * 0.3, size * 0.58, '#2f6626');
    drawPineTree(ctx, cx - size * 0.3, cy - size * 0.12, size * 0.48, '#38752c');
    rect(ctx, cx - size * 0.05, cy - size * 0.08, size * 0.52, size * 0.4, '#c9b18a');
    triangle(ctx, cx + size * 0.21, cy - size * 0.16, size * 0.62, size * 0.2, '#8a5a3a');
    circle(ctx, cx + size * 0.18, cy + size * 0.14, size * 0.15, '#d6dbe2');
    ring(ctx, cx + size * 0.18, cy + size * 0.14, size * 0.15, '#8a929c', Math.max(1.2, size * 0.04));
    var spin = num(time) * 0.01;
    for (var i = 0; i < 6; i++) {
      var a = spin + i / 6 * TAU;
      line(ctx, cx + size * 0.18, cy + size * 0.14,
        cx + size * 0.18 + Math.cos(a) * size * 0.14,
        cy + size * 0.14 + Math.sin(a) * size * 0.14,
        '#a8b0ba', Math.max(1, size * 0.03));
    }
    [-0.34, -0.14, 0.06].forEach(function (dy, i) {
      roundRect(ctx, cx + size * 0.02, cy + size * (0.42 + i * 0.11), size * 0.52, size * 0.09,
        size * 0.04, i % 2 ? '#a8744a' : '#b88454');
      circle(ctx, cx + size * 0.54, cy + size * (0.465 + i * 0.11), size * 0.045, '#e8d2ac');
    });
  }
  function drawOilWell(ctx, tile, cx, cy, size, time) {
    var swing = Math.sin(num(time) * 0.0016 + tile.q) * 0.16;
    line(ctx, cx - size * 0.3, cy + size * 0.44, cx, cy - size * 0.28, '#5a5e66', Math.max(1.6, size * 0.06));
    line(ctx, cx + size * 0.3, cy + size * 0.44, cx, cy - size * 0.28, '#5a5e66', Math.max(1.6, size * 0.06));
    line(ctx, cx - size * 0.18, cy + size * 0.12, cx + size * 0.18, cy + size * 0.12, '#6a6e76', Math.max(1.1, size * 0.04));
    var beamY = cy - size * 0.34;
    var leftY = beamY + Math.sin(swing) * size * 0.4;
    var rightY = beamY - Math.sin(swing) * size * 0.4;
    line(ctx, cx - size * 0.44, leftY, cx + size * 0.44, rightY, '#8a3a2f', Math.max(2, size * 0.075));
    fillPoly(ctx, [
      { x: cx - size * 0.5, y: leftY }, { x: cx - size * 0.34, y: leftY - size * 0.12 },
      { x: cx - size * 0.3, y: leftY + size * 0.18 }, { x: cx - size * 0.48, y: leftY + size * 0.14 }
    ], '#6e2f26');
    line(ctx, cx + size * 0.4, rightY, cx + size * 0.4, cy + size * 0.42, '#3a3e46', Math.max(1.2, size * 0.045));
    rect(ctx, cx + size * 0.3, cy + size * 0.36, size * 0.2, size * 0.12, '#4a4e56');
    circle(ctx, cx, beamY, size * 0.055, '#2c3038');
    ellipse(ctx, cx - size * 0.42, cy + size * 0.48, size * 0.2, size * 0.06, 'rgba(35,40,48,0.75)');
    rect(ctx, cx - size * 0.58, cy + size * 0.18, size * 0.2, size * 0.28, '#c8ccd2');
    ellipse(ctx, cx - size * 0.48, cy + size * 0.18, size * 0.1, size * 0.04, '#e2e6ea');
  }
  function drawOffshore(ctx, tile, cx, cy, size, time) {
    var bob = Math.sin(num(time) * 0.0014 + tile.r) * size * 0.02;
    rect(ctx, cx - size * 0.52, cy - size * 0.12 + bob, size * 1.04, size * 0.14, '#6a727c');
    rect(ctx, cx - size * 0.44, cy - size * 0.34 + bob, size * 0.34, size * 0.22, '#e8ecf0');
    rect(ctx, cx - size * 0.38, cy - size * 0.28 + bob, size * 0.1, size * 0.09, '#37b6c9');
    rect(ctx, cx - size * 0.22, cy - size * 0.28 + bob, size * 0.1, size * 0.09, '#37b6c9');
    line(ctx, cx + size * 0.28, cy - size * 0.12 + bob, cx + size * 0.42, cy - size * 0.58 + bob, '#8a929c', Math.max(1.6, size * 0.055));
    line(ctx, cx + size * 0.42, cy - size * 0.58 + bob, cx + size * 0.1, cy - size * 0.5 + bob, '#8a929c', Math.max(1.3, size * 0.045));
    line(ctx, cx + size * 0.14, cy - size * 0.51 + bob, cx + size * 0.14, cy - size * 0.2 + bob, '#5a626c', Math.max(1, size * 0.03));
    [-0.42, -0.1, 0.24, 0.46].forEach(function (dx) {
      line(ctx, cx + dx * size, cy + size * 0.02 + bob, cx + dx * size * 1.12, cy + size * 0.48, '#545c66', Math.max(1.6, size * 0.06));
    });
    circle(ctx, cx - size * 0.44, cy - size * 0.42 + bob, size * 0.045,
      Math.sin(num(time) * 0.006) > 0 ? '#f04a3a' : '#8a2f28');
    for (var i = 0; i < 3; i++) {
      curve(ctx, cx - size * 0.55 + i * size * 0.4, cy + size * 0.52,
        cx - size * 0.38 + i * size * 0.4, cy + size * 0.44,
        cx - size * 0.2 + i * size * 0.4, cy + size * 0.52,
        'rgba(255,255,255,0.65)', Math.max(1.1, size * 0.04));
    }
  }
  function drawFort(ctx, tile, cx, cy, size) {
    fillPoly(ctx, [
      { x: cx - size * 0.52, y: cy + size * 0.4 }, { x: cx - size * 0.44, y: cy - size * 0.18 },
      { x: cx + size * 0.44, y: cy - size * 0.18 }, { x: cx + size * 0.52, y: cy + size * 0.4 }
    ], '#9a9284');
    for (var i = 0; i < 5; i++) {
      rect(ctx, cx - size * 0.44 + i * size * 0.19, cy - size * 0.3, size * 0.12, size * 0.14, '#8a8274');
    }
    rect(ctx, cx - size * 0.12, cy + size * 0.02, size * 0.24, size * 0.38, '#5a4636');
    ctx.beginPath();
    ctx.arc(cx, cy + size * 0.02, size * 0.12, Math.PI, 0);
    setFill(ctx, '#5a4636');
    ctx.fill();
    rect(ctx, cx - size * 0.56, cy - size * 0.34, size * 0.18, size * 0.74, '#a89f8e');
    rect(ctx, cx + size * 0.38, cy - size * 0.34, size * 0.18, size * 0.74, '#a89f8e');
    triangle(ctx, cx - size * 0.47, cy - size * 0.42, size * 0.26, size * 0.18, '#7a4a3a');
    triangle(ctx, cx + size * 0.47, cy - size * 0.42, size * 0.26, size * 0.18, '#7a4a3a');
    line(ctx, cx, cy - size * 0.3, cx, cy - size * 0.62, '#5a4636', Math.max(1.1, size * 0.04));
    fillPoly(ctx, [
      { x: cx, y: cy - size * 0.62 }, { x: cx + size * 0.26, y: cy - size * 0.55 },
      { x: cx, y: cy - size * 0.47 }
    ], '#d64541');
    star(ctx, cx, cy - size * 0.02, size * 0.09, size * 0.04, '#f2c531');
  }
  function drawAirstrip(ctx, tile, cx, cy, size, time) {
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(-0.32);
    rect(ctx, -size * 0.72, -size * 0.16, size * 1.44, size * 0.32, '#4a4e56');
    for (var i = 0; i < 6; i++) {
      rect(ctx, -size * 0.6 + i * size * 0.22, -size * 0.025, size * 0.12, size * 0.05, '#f2f0e6');
    }
    rect(ctx, -size * 0.72, -size * 0.16, size * 0.06, size * 0.32, '#f2c531');
    rect(ctx, size * 0.66, -size * 0.16, size * 0.06, size * 0.32, '#f2c531');
    ctx.restore();
    var px = cx + Math.sin(num(time) * 0.0006 + tile.q) * size * 0.3;
    drawPlaneGlyph(ctx, px, cy - size * 0.42, size * 0.34, '#d6dee6', -0.32);
    rect(ctx, cx - size * 0.58, cy + size * 0.3, size * 0.3, size * 0.18, '#8a929c');
    ctx.beginPath();
    ctx.arc(cx - size * 0.43, cy + size * 0.3, size * 0.15, Math.PI, 0);
    setFill(ctx, '#6a727c');
    ctx.fill();
  }
  function drawPlaneGlyph(ctx, x, y, s, color, angle) {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(angle || 0);
    ellipse(ctx, 0, 0, s * 0.52, s * 0.14, color);
    fillPoly(ctx, [
      { x: -s * 0.02, y: -s * 0.06 }, { x: -s * 0.3, y: -s * 0.48 },
      { x: -s * 0.08, y: -s * 0.5 }, { x: s * 0.16, y: -s * 0.08 }
    ], shade(color, -0.12));
    fillPoly(ctx, [
      { x: -s * 0.02, y: s * 0.06 }, { x: -s * 0.3, y: s * 0.48 },
      { x: -s * 0.08, y: s * 0.5 }, { x: s * 0.16, y: s * 0.08 }
    ], shade(color, -0.2));
    fillPoly(ctx, [
      { x: -s * 0.44, y: 0 }, { x: -s * 0.62, y: -s * 0.26 },
      { x: -s * 0.52, y: 0 }, { x: -s * 0.62, y: s * 0.26 }
    ], shade(color, -0.16));
    ellipse(ctx, s * 0.34, -s * 0.03, s * 0.13, s * 0.07, '#37b6c9');
    ctx.restore();
  }
  function drawSeasideResort(ctx, tile, cx, cy, size, time) {
    ellipse(ctx, cx, cy + size * 0.34, size * 0.64, size * 0.22, '#f0dcac');
    rect(ctx, cx - size * 0.2, cy - size * 0.34, size * 0.42, size * 0.58, '#f6f0e2');
    for (var row = 0; row < 3; row++) {
      for (var col = 0; col < 3; col++) {
        rect(ctx, cx - size * 0.13 + col * size * 0.13, cy - size * 0.26 + row * size * 0.16,
          size * 0.08, size * 0.1, '#37b6c9');
      }
    }
    triangle(ctx, cx + size * 0.01, cy - size * 0.42, size * 0.54, size * 0.18, '#e86a4a');
    [-0.44, 0.44].forEach(function (dx, i) {
      var x = cx + dx * size;
      var y = cy + size * 0.42;
      line(ctx, x, y, x, y - size * 0.34, '#8a6a44', Math.max(1.1, size * 0.04));
      ctx.beginPath();
      ctx.arc(x, y - size * 0.32, size * 0.22, Math.PI, 0);
      setFill(ctx, i ? '#37b6c9' : '#e86a8a');
      ctx.fill();
      line(ctx, x, y - size * 0.54, x, y - size * 0.32, 'rgba(255,255,255,0.8)', Math.max(1, size * 0.035));
    });
    drawPalm(ctx, cx - size * 0.58, cy + size * 0.3, size * 0.56, 0.2);
    drawPalm(ctx, cx + size * 0.58, cy + size * 0.28, size * 0.5, -0.2);
  }
  function drawSkiResort(ctx, tile, cx, cy, size, time) {
    drawMountainPeak(ctx, cx, cy + size * 0.12, size * 0.62, size * 1.05, true, '#948c7c');
    polyline(ctx, [
      { x: cx + size * 0.08, y: cy - size * 0.36 },
      { x: cx - size * 0.12, y: cy - size * 0.05 },
      { x: cx + size * 0.14, y: cy + size * 0.24 },
      { x: cx - size * 0.04, y: cy + size * 0.5 }
    ], '#ffffff', Math.max(1.6, size * 0.07));
    line(ctx, cx - size * 0.52, cy - size * 0.34, cx + size * 0.52, cy + size * 0.28, '#5a626c', Math.max(1, size * 0.03));
    var t = mod(num(time) * 0.00008 + hash01(tile.q, tile.r, 1600), 1);
    var gx = lerp(cx - size * 0.52, cx + size * 0.52, t);
    var gy = lerp(cy - size * 0.34, cy + size * 0.28, t);
    line(ctx, gx, gy, gx, gy + size * 0.12, '#5a626c', Math.max(1, size * 0.035));
    roundRect(ctx, gx - size * 0.11, gy + size * 0.12, size * 0.22, size * 0.17, size * 0.04, '#d64541');
    rect(ctx, gx - size * 0.08, gy + size * 0.16, size * 0.16, size * 0.08, '#bfe8f4');
    rect(ctx, cx - size * 0.58, cy + size * 0.34, size * 0.3, size * 0.2, '#a8744a');
    triangle(ctx, cx - size * 0.43, cy + size * 0.3, size * 0.38, size * 0.16, '#6e4630');
  }
  function drawWindFarm(ctx, tile, cx, cy, size, time) {
    var spots = [
      { dx: -0.42, dy: 0.36, s: 0.72 }, { dx: 0.02, dy: 0.2, s: 0.92 },
      { dx: 0.44, dy: 0.4, s: 0.66 }
    ];
    spots.forEach(function (spot, idx) {
      var x = cx + spot.dx * size;
      var baseY = cy + spot.dy * size;
      var h = spot.s * size;
      var hubY = baseY - h;
      line(ctx, x - size * 0.035, baseY, x, hubY, '#e8ecf0', Math.max(1.6, size * 0.055));
      line(ctx, x + size * 0.035, baseY, x, hubY, '#c8d0d8', Math.max(1.6, size * 0.055));
      var spin = num(time) * 0.0022 + idx * 2.1 + tile.q;
      for (var i = 0; i < 3; i++) {
        var a = spin + i / 3 * TAU;
        var ex = x + Math.cos(a) * h * 0.42;
        var ey = hubY + Math.sin(a) * h * 0.42;
        fillPoly(ctx, [
          { x: x, y: hubY },
          { x: x + Math.cos(a + 0.16) * h * 0.3, y: hubY + Math.sin(a + 0.16) * h * 0.3 },
          { x: ex, y: ey }
        ], '#f4f8fa');
      }
      circle(ctx, x, hubY, size * 0.045, '#a8b4be');
      shadowEllipse(ctx, x, baseY + size * 0.03, size * 0.14, size * 0.035, 0.15);
    });
  }
  function drawSolarFarm(ctx, tile, cx, cy, size, time) {
    for (var row = 0; row < 3; row++) {
      for (var col = 0; col < 3; col++) {
        var x = cx + (col - 1) * size * 0.42 + (row % 2) * size * 0.08;
        var y = cy + (row - 1) * size * 0.34;
        fillPoly(ctx, [
          { x: x - size * 0.19, y: y + size * 0.1 },
          { x: x - size * 0.13, y: y - size * 0.12 },
          { x: x + size * 0.19, y: y - size * 0.12 },
          { x: x + size * 0.13, y: y + size * 0.1 }
        ], '#245a9e');
        line(ctx, x - size * 0.16, y - size * 0.01, x + size * 0.16, y - size * 0.01,
          'rgba(160,210,250,0.8)', Math.max(1, size * 0.03));
        line(ctx, x, y - size * 0.12, x, y + size * 0.1, 'rgba(160,210,250,0.7)', Math.max(1, size * 0.03));
        var glint = 0.5 + 0.5 * Math.sin(num(time) * 0.002 + row * 2 + col);
        if (glint > 0.82) star(ctx, x + size * 0.1, y - size * 0.07, size * 0.07, size * 0.025, '#ffffff', 4);
        line(ctx, x, y + size * 0.1, x, y + size * 0.18, '#6a727c', Math.max(1.1, size * 0.04));
      }
    }
  }
  function drawTerraceFarm(ctx, tile, cx, cy, size) {
    var colors = ['#8ab85f', '#a8c46a', '#c9d86a', '#7fbf8a'];
    for (var i = 0; i < 4; i++) {
      var y = cy - size * 0.36 + i * size * 0.22;
      var half = size * (0.34 + i * 0.1);
      fillPoly(ctx, [
        { x: cx - half, y: y + size * 0.14 }, { x: cx - half * 0.8, y: y },
        { x: cx + half * 0.8, y: y }, { x: cx + half, y: y + size * 0.14 }
      ], colors[i]);
      ellipse(ctx, cx, y + size * 0.05, half * 0.72, size * 0.045, 'rgba(140,200,220,0.65)');
      for (var j = 0; j < 5; j++) {
        var x = cx + lerp(-half * 0.7, half * 0.7, j / 4);
        line(ctx, x, y + size * 0.08, x, y - size * 0.04, '#5d8f40', Math.max(1, size * 0.03));
      }
    }
  }
  function drawGreatWall(ctx, tile, cx, cy, size) {
    var pts = [
      { x: cx - size * 0.72, y: cy + size * 0.3 },
      { x: cx - size * 0.36, y: cy - size * 0.02 },
      { x: cx, y: cy + size * 0.18 },
      { x: cx + size * 0.36, y: cy - size * 0.14 },
      { x: cx + size * 0.72, y: cy + size * 0.12 }
    ];
    polyline(ctx, pts.map(function (p) { return { x: p.x, y: p.y + size * 0.16 }; }), '#8a8274', Math.max(3, size * 0.16));
    polyline(ctx, pts, '#b8b0a0', Math.max(2.4, size * 0.12));
    polyline(ctx, pts.map(function (p) { return { x: p.x, y: p.y - size * 0.07 }; }), '#cbc3b2', Math.max(1.4, size * 0.06));
    [pts[1], pts[3]].forEach(function (p) {
      rect(ctx, p.x - size * 0.13, p.y - size * 0.34, size * 0.26, size * 0.42, '#a89f8e');
      triangle(ctx, p.x, p.y - size * 0.4, size * 0.34, size * 0.16, '#6e5a44');
      rect(ctx, p.x - size * 0.045, p.y - size * 0.2, size * 0.09, size * 0.13, '#4a3c30');
    });
  }
  function drawGenericImprovement(ctx, tile, cx, cy, size, era) {
    var palette = eraPalette(era);
    rect(ctx, cx - size * 0.34, cy - size * 0.08, size * 0.68, size * 0.44, palette.wall);
    triangle(ctx, cx, cy - size * 0.24, size * 0.82, size * 0.34, palette.roof);
    rect(ctx, cx - size * 0.09, cy + size * 0.08, size * 0.18, size * 0.28, '#5a4636');
    rect(ctx, cx - size * 0.26, cy + size * 0.02, size * 0.13, size * 0.13, '#bfe8f4');
    rect(ctx, cx + size * 0.14, cy + size * 0.02, size * 0.13, size * 0.13, '#bfe8f4');
    var def = dataDef('IMPROVEMENTS', tile.improvement);
    var icon = defIcon(def, '');
    if (icon) text(ctx, icon, cx, cy - size * 0.48, size * 0.34, '#ffffff');
  }
  function drawImprovement(ctx, tile, cx, cy, size, time, era) {
    if (!tile.improvement) return;
    var id = normalizeId(tile.improvement);
    shadowEllipse(ctx, cx, cy + size * 0.48, size * 0.56, size * 0.11, 0.14);
    if (id === 'farm') drawFarm(ctx, tile, cx, cy, size);
    else if (id === 'mine') drawMine(ctx, tile, cx, cy, size, time);
    else if (id === 'quarry') drawQuarry(ctx, tile, cx, cy, size);
    else if (id === 'plantation') drawPlantation(ctx, tile, cx, cy, size);
    else if (id === 'camp' || id === 'mekewap') drawCamp(ctx, tile, cx, cy, size, time);
    else if (id === 'pasture' || id === 'outback_station') drawPasture(ctx, tile, cx, cy, size);
    else if (id === 'fishing_boats' || id === 'fishery' || id === 'kampung') drawFishingBoats(ctx, tile, cx, cy, size, time);
    else if (id === 'lumber_mill') drawLumberMill(ctx, tile, cx, cy, size, time);
    else if (id === 'oil_well') drawOilWell(ctx, tile, cx, cy, size, time);
    else if (id === 'offshore_platform') drawOffshore(ctx, tile, cx, cy, size, time);
    else if (id === 'fort' || id === 'roman_fort' || id === 'alcazar') drawFort(ctx, tile, cx, cy, size);
    else if (id === 'airstrip') drawAirstrip(ctx, tile, cx, cy, size, time);
    else if (id === 'seaside_resort') drawSeasideResort(ctx, tile, cx, cy, size, time);
    else if (id === 'ski_resort') drawSkiResort(ctx, tile, cx, cy, size, time);
    else if (id === 'wind_farm') drawWindFarm(ctx, tile, cx, cy, size, time);
    else if (id === 'solar_farm') drawSolarFarm(ctx, tile, cx, cy, size, time);
    else if (id === 'geothermal_plant') drawGeothermal(ctx, tile, cx, cy, size, time);
    else if (id === 'terrace_farm') drawTerraceFarm(ctx, tile, cx, cy, size);
    else if (id === 'great_wall') drawGreatWall(ctx, tile, cx, cy, size);
    else drawGenericImprovement(ctx, tile, cx, cy, size, era);
    if (tile.pillaged) drawPillagedMark(ctx, cx, cy, size, time);
  }
  function drawPillagedMark(ctx, cx, cy, size, time) {
    var flicker = 0.8 + 0.2 * Math.sin(num(time) * 0.014 + cx * 0.05);
    fillPoly(ctx, [
      { x: cx - size * 0.16, y: cy + size * 0.34 },
      { x: cx, y: cy + size * (0.34 - 0.44 * flicker) },
      { x: cx + size * 0.16, y: cy + size * 0.34 }
    ], 'rgba(232,106,47,0.92)');
    fillPoly(ctx, [
      { x: cx - size * 0.08, y: cy + size * 0.34 },
      { x: cx + size * 0.02, y: cy + size * (0.34 - 0.28 * flicker) },
      { x: cx + size * 0.1, y: cy + size * 0.34 }
    ], 'rgba(248,216,74,0.95)');
    for (var i = 0; i < 3; i++) {
      var t = mod(num(time) * 0.00035 + i * 0.33, 1);
      circle(ctx, cx + Math.sin(t * 6 + i) * size * 0.1, cy - size * 0.1 - t * size * 0.5,
        size * (0.06 + t * 0.09), 'rgba(70,68,72,' + (0.5 * (1 - t)).toFixed(3) + ')');
    }
    line(ctx, cx - size * 0.5, cy - size * 0.5, cx + size * 0.5, cy + size * 0.5,
      'rgba(200,50,40,0.55)', Math.max(1.4, size * 0.045));
  }
  civ.drawImprovement = drawImprovement;

  /* ================= 區域與建築 ================= */
  var DISTRICT_STYLE = {
    city_center:   { label: '市中心', color: '#c9b18a', roof: '#b5523c', icon: '⌂' },
    campus:        { label: '學院區', color: '#7fb8d8', roof: '#3a6e9e', icon: '⚗' },
    holy_site:     { label: '聖地', color: '#e8dcc4', roof: '#c9a441', icon: '✦' },
    encampment:    { label: '軍營', color: '#a89a7a', roof: '#6e5a44', icon: '⚔' },
    harbor:        { label: '港口', color: '#7fc4de', roof: '#2a6e8a', icon: '⚓' },
    commercial_hub:{ label: '商業中心', color: '#e8c86a', roof: '#b8862f', icon: '◉' },
    theater_square:{ label: '劇院廣場', color: '#c99ad8', roof: '#8a4a9e', icon: '♪' },
    industrial_zone:{ label: '工業區', color: '#a8a29a', roof: '#5a5e66', icon: '⚙' },
    entertainment_complex:{ label: '娛樂中心', color: '#e8a8c4', roof: '#c95a8a', icon: '♥' },
    water_park:    { label: '水上樂園', color: '#7fd8e8', roof: '#2a9ec4', icon: '≈' },
    aqueduct:      { label: '水渠', color: '#b8c8d2', roof: '#7a9eb4', icon: '≋' },
    dam:           { label: '水壩', color: '#a8b8c2', roof: '#5a7a8e', icon: '▦' },
    canal:         { label: '運河', color: '#8ac8de', roof: '#3a8ab0', icon: '═' },
    aerodrome:     { label: '機場', color: '#b8c2cc', roof: '#4a5a6a', icon: '✈' },
    spaceport:     { label: '太空港', color: '#c4bce8', roof: '#5a4a9e', icon: '🚀' },
    government_plaza:{ label: '政府廣場', color: '#d8cbb2', roof: '#7a6a4a', icon: '♜' },
    diplomatic_quarter:{ label: '外交區', color: '#b8d2c2', roof: '#3a7a5e', icon: '⚖' },
    preserve:      { label: '自然保護區', color: '#9ed8a8', roof: '#3d8a4d', icon: '❀' },
    neighborhood:  { label: '社區', color: '#e8cbb2', roof: '#b87a52', icon: '⌂' },
    royal_navy_dockyard:{ label: '皇家海軍造船廠', color: '#8ab8d8', roof: '#2a4a7a', icon: '⚓' },
    hansa:         { label: '漢薩區', color: '#d8b88a', roof: '#8a6238', icon: '⚙' },
    acropolis:     { label: '衛城', color: '#eee4cc', roof: '#b8a86a', icon: '♜' },
    lavra:         { label: '修道院區', color: '#e8d8e2', roof: '#9e5a7a', icon: '✦' },
    mbanza:        { label: '姆班扎', color: '#e8c49a', roof: '#a86a3a', icon: '⌂' },
    street_carnival:{ label: '街頭嘉年華', color: '#f2b8d8', roof: '#d84a8a', icon: '♪' },
    bath:          { label: '浴場', color: '#a8d8de', roof: '#4a9eae', icon: '♨' },
    cothon:        { label: '科通港', color: '#8ac4d8', roof: '#2a6e8a', icon: '⚓' },
    hippodrome:    { label: '賽馬場', color: '#e2d2ae', roof: '#9e7a3a', icon: '♞' },
    suguba:        { label: '蘇古巴', color: '#f0d49a', roof: '#c9862f', icon: '◉' },
    seowon:        { label: '書院', color: '#b8d2b2', roof: '#4a7a52', icon: '⚗' },
    ikanda:        { label: '伊坎達', color: '#d8b49a', roof: '#8a5a3a', icon: '⚔' },
    oppidum:       { label: '奧皮杜姆', color: '#c2b49a', roof: '#6e5a44', icon: '⚙' },
    thanh:         { label: '城池', color: '#b2c2a8', roof: '#527a4a', icon: '⚔' },
    copacabana:    { label: '科帕卡巴納', color: '#f2d8b8', roof: '#e88a4a', icon: '♥' }
  };
  function districtStyle(id) {
    var key = normalizeId(id);
    var def = dataDef('DISTRICTS', key);
    var base = DISTRICT_STYLE[key] || { label: key, color: '#c9c2b2', roof: '#8a8274', icon: '▦' };
    return {
      label: def ? defLabel(def, base.label) : base.label,
      color: def ? defColor(def, base.color) : base.color,
      roof: base.roof,
      icon: def ? defIcon(def, base.icon) : base.icon,
      def: def
    };
  }
  civ.districtLabel = function (id) { return districtStyle(id).label; };
  civ.districtColor = function (id) { return districtStyle(id).color; };

  function drawBuildingBlock(ctx, x, y, w, h, wall, roof, windows) {
    shadowEllipse(ctx, x, y + h * 0.52, w * 0.58, h * 0.1, 0.16);
    rect(ctx, x - w / 2, y - h / 2, w, h, wall);
    rect(ctx, x + w * 0.12, y - h / 2, w * 0.38, h, shade(wall, -0.14));
    fillPoly(ctx, [
      { x: x - w * 0.58, y: y - h / 2 }, { x: x, y: y - h * 0.78 },
      { x: x + w * 0.58, y: y - h / 2 }
    ], roof);
    if (windows !== false && w > 12) {
      var cols = Math.max(1, Math.floor(w / 11));
      var rows = Math.max(1, Math.floor(h / 12));
      for (var r = 0; r < rows; r++) {
        for (var c = 0; c < cols; c++) {
          var wx = x - w / 2 + (c + 0.5) * (w / cols);
          var wy = y - h / 2 + (r + 0.55) * (h / (rows + 0.4));
          rect(ctx, wx - w * 0.055, wy - h * 0.055, w * 0.11, h * 0.11, '#bfe0ee');
        }
      }
    }
  }
  function drawDomeBuilding(ctx, x, y, w, h, wall, dome) {
    shadowEllipse(ctx, x, y + h * 0.52, w * 0.58, h * 0.1, 0.16);
    rect(ctx, x - w / 2, y - h * 0.18, w, h * 0.68, wall);
    for (var i = 0; i < 4; i++) {
      var cxp = x - w * 0.36 + i * w * 0.24;
      rect(ctx, cxp - w * 0.045, y - h * 0.12, w * 0.09, h * 0.56, shade(wall, 0.16));
      ctx.beginPath();
      ctx.arc(cxp, y - h * 0.12, w * 0.045, Math.PI, 0);
      setFill(ctx, shade(wall, 0.16));
      ctx.fill();
    }
    rect(ctx, x - w * 0.56, y - h * 0.26, w * 1.12, h * 0.1, shade(wall, -0.1));
    ctx.beginPath();
    ctx.arc(x, y - h * 0.24, w * 0.34, Math.PI, 0);
    setFill(ctx, dome);
    ctx.fill();
    line(ctx, x, y - h * 0.24 - w * 0.34, x, y - h * 0.24 - w * 0.5, dome, Math.max(1.2, w * 0.045));
    circle(ctx, x, y - h * 0.24 - w * 0.53, w * 0.055, '#f2c531');
  }
  function drawTowerBuilding(ctx, x, y, w, h, wall, roof) {
    shadowEllipse(ctx, x, y + h * 0.52, w * 0.6, h * 0.08, 0.16);
    rect(ctx, x - w / 2, y - h / 2, w, h, wall);
    rect(ctx, x + w * 0.1, y - h / 2, w * 0.4, h, shade(wall, -0.16));
    for (var i = 0; i < 3; i++) {
      rect(ctx, x - w / 2 + i * w * 0.36, y - h / 2 - h * 0.09, w * 0.22, h * 0.1, shade(wall, -0.06));
    }
    triangle(ctx, x, y - h * 0.68, w * 0.9, h * 0.3, roof);
    rect(ctx, x - w * 0.09, y - h * 0.28, w * 0.18, h * 0.24, '#4a3c30');
    ctx.beginPath();
    ctx.arc(x, y - h * 0.28, w * 0.09, Math.PI, 0);
    setFill(ctx, '#4a3c30');
    ctx.fill();
    rect(ctx, x - w * 0.09, y + h * 0.18, w * 0.18, h * 0.32, '#5a4636');
  }
  function drawChimney(ctx, x, y, w, h, time, seed) {
    rect(ctx, x - w / 2, y - h / 2, w, h, '#9e6a52');
    rect(ctx, x - w * 0.62, y - h / 2 - h * 0.07, w * 1.24, h * 0.09, '#7d5240');
    for (var i = 0; i < 3; i++) {
      var t = mod(num(time) * 0.00018 + i * 0.33 + hash01(seed || 0, i, 1700), 1);
      circle(ctx, x + t * w * 1.5, y - h / 2 - t * h * 0.55, w * (0.42 + t * 0.55),
        'rgba(150,152,158,' + (0.5 * (1 - t)).toFixed(3) + ')');
    }
  }
  function drawDistrictBase(ctx, tile, cx, cy, size, style, ownerColor) {
    fillHex(ctx, cx, cy, size, withAlpha(style.color, 0.52), size * 0.1);
    strokeHex(ctx, cx, cy, size, withAlpha(shade(style.color, -0.25), 0.8),
      Math.max(1.2, size * 0.04), size * 0.1);
    if (ownerColor) {
      strokeHex(ctx, cx, cy, size, withAlpha(ownerColor, 0.75),
        Math.max(1.4, size * 0.05), size * 0.045);
    }
    ellipse(ctx, cx, cy + size * 0.42, size * 0.58, size * 0.14, 'rgba(70,62,50,0.16)');
  }
  function drawCampus(ctx, cx, cy, size, style, time) {
    drawDomeBuilding(ctx, cx - size * 0.12, cy + size * 0.12, size * 0.72, size * 0.78, '#eef2f4', style.roof);
    drawBuildingBlock(ctx, cx + size * 0.42, cy + size * 0.28, size * 0.38, size * 0.44, '#dce8ee', '#5a8ab0');
    circle(ctx, cx - size * 0.12, cy - size * 0.5, size * 0.11, '#f2c531');
    ring(ctx, cx - size * 0.12, cy - size * 0.5, size * 0.19, 'rgba(58,110,158,0.75)', Math.max(1, size * 0.03));
    var orbit = num(time) * 0.0016;
    circle(ctx, cx - size * 0.12 + Math.cos(orbit) * size * 0.19,
      cy - size * 0.5 + Math.sin(orbit) * size * 0.09, size * 0.04, '#3a8ad8');
    drawRoundTree(ctx, cx - size * 0.52, cy + size * 0.42, size * 0.4, '#3d8a4d');
    drawRoundTree(ctx, cx + size * 0.56, cy - size * 0.2, size * 0.34, '#4a9e5e');
  }
  function drawHolySite(ctx, cx, cy, size, style, time) {
    drawDomeBuilding(ctx, cx, cy + size * 0.16, size * 0.76, size * 0.84, '#f6efdd', '#c9a441');
    drawTowerBuilding(ctx, cx - size * 0.48, cy + size * 0.24, size * 0.26, size * 0.72, '#eee2c8', '#b8862f');
    drawTowerBuilding(ctx, cx + size * 0.48, cy + size * 0.24, size * 0.26, size * 0.72, '#eee2c8', '#b8862f');
    var glow = 0.55 + 0.3 * Math.sin(num(time) * 0.0024);
    star(ctx, cx, cy - size * 0.56, size * 0.13, size * 0.05,
      'rgba(248,216,106,' + glow.toFixed(3) + ')', 4);
    for (var i = 0; i < 4; i++) {
      var a = i / 4 * TAU + num(time) * 0.0004;
      circle(ctx, cx + Math.cos(a) * size * 0.3, cy - size * 0.42 + Math.sin(a) * size * 0.12,
        size * 0.028, 'rgba(248,216,106,0.8)');
    }
  }
  function drawEncampment(ctx, cx, cy, size, style, ownerColor) {
    fillPoly(ctx, [
      { x: cx - size * 0.6, y: cy + size * 0.42 }, { x: cx - size * 0.52, y: cy - size * 0.16 },
      { x: cx + size * 0.52, y: cy - size * 0.16 }, { x: cx + size * 0.6, y: cy + size * 0.42 }
    ], '#a89a7a');
    for (var i = 0; i < 6; i++) {
      var x = cx - size * 0.52 + i * size * 0.2;
      triangle(ctx, x + size * 0.08, cy - size * 0.24, size * 0.13, size * 0.18, '#7a6448');
    }
    triangle(ctx, cx - size * 0.28, cy + size * 0.18, size * 0.52, size * 0.46, '#c9b18a');
    triangle(ctx, cx + size * 0.3, cy + size * 0.22, size * 0.46, size * 0.4, '#b8a07a');
    line(ctx, cx, cy + size * 0.36, cx, cy - size * 0.52, '#6a5230', Math.max(1.2, size * 0.045));
    fillPoly(ctx, [
      { x: cx, y: cy - size * 0.52 }, { x: cx + size * 0.34, y: cy - size * 0.42 },
      { x: cx, y: cy - size * 0.31 }
    ], ownerColor || '#d64541');
    line(ctx, cx - size * 0.08, cy + size * 0.4, cx + size * 0.16, cy - size * 0.02, '#d6dbe2', Math.max(1.4, size * 0.05));
    line(ctx, cx + size * 0.16, cy + size * 0.4, cx - size * 0.08, cy - size * 0.02, '#b8c0ca', Math.max(1.4, size * 0.05));
  }
  function drawHarbor(ctx, cx, cy, size, style, time) {
    ellipse(ctx, cx, cy + size * 0.3, size * 0.66, size * 0.3, 'rgba(74,168,207,0.55)');
    rect(ctx, cx - size * 0.58, cy + size * 0.08, size * 1.16, size * 0.13, '#a8845a');
    for (var i = 0; i < 6; i++) {
      line(ctx, cx - size * 0.5 + i * size * 0.2, cy + size * 0.08,
        cx - size * 0.5 + i * size * 0.2, cy + size * 0.34, '#8a6a44', Math.max(1.1, size * 0.04));
    }
    drawBuildingBlock(ctx, cx - size * 0.36, cy - size * 0.16, size * 0.44, size * 0.42, '#e8dcc4', style.roof);
    drawTowerBuilding(ctx, cx + size * 0.44, cy - size * 0.08, size * 0.3, size * 0.78, '#f2f0e6', '#d64541');
    var beam = 0.35 + 0.3 * Math.sin(num(time) * 0.0018);
    fillPoly(ctx, [
      { x: cx + size * 0.44, y: cy - size * 0.42 },
      { x: cx + size * 0.86, y: cy - size * 0.56 },
      { x: cx + size * 0.86, y: cy - size * 0.24 }
    ], 'rgba(248,232,150,' + beam.toFixed(3) + ')');
    var bob = Math.sin(num(time) * 0.0022) * size * 0.025;
    fillPoly(ctx, [
      { x: cx - size * 0.34, y: cy + size * 0.34 + bob },
      { x: cx + size * 0.3, y: cy + size * 0.34 + bob },
      { x: cx + size * 0.18, y: cy + size * 0.5 + bob },
      { x: cx - size * 0.22, y: cy + size * 0.5 + bob }
    ], '#7a5230');
    line(ctx, cx - size * 0.02, cy + size * 0.34 + bob, cx - size * 0.02, cy - size * 0.18 + bob,
      '#6a5230', Math.max(1.2, size * 0.045));
    fillPoly(ctx, [
      { x: cx, y: cy - size * 0.16 + bob }, { x: cx, y: cy + size * 0.26 + bob },
      { x: cx + size * 0.26, y: cy + size * 0.26 + bob }
    ], '#f4f0e6');
    rect(ctx, cx + size * 0.18, cy - size * 0.02, size * 0.2, size * 0.16, '#c9862f');
    rect(ctx, cx + size * 0.2, cy - size * 0.18, size * 0.17, size * 0.15, '#b45a3a');
  }
  function drawCommercial(ctx, cx, cy, size, style, time) {
    drawBuildingBlock(ctx, cx - size * 0.34, cy + size * 0.2, size * 0.46, size * 0.52, '#f2e2bc', style.roof);
    drawBuildingBlock(ctx, cx + size * 0.36, cy + size * 0.24, size * 0.42, size * 0.46, '#eeddab', '#a8742f');
    drawDomeBuilding(ctx, cx + size * 0.02, cy - size * 0.02, size * 0.52, size * 0.66, '#f6ead0', '#d9a441');
    circle(ctx, cx + size * 0.02, cy - size * 0.52, size * 0.13, '#f2c531');
    ring(ctx, cx + size * 0.02, cy - size * 0.52, size * 0.13, '#b8862f', Math.max(1.2, size * 0.04));
    text(ctx, '$', cx + size * 0.02, cy - size * 0.51, size * 0.2, '#8a6214', 'center', '800');
    [-0.52, 0.56].forEach(function (dx, i) {
      var x = cx + dx * size;
      var y = cy + size * 0.44;
      rect(ctx, x - size * 0.13, y - size * 0.16, size * 0.26, size * 0.16, '#c9a06a');
      triangle(ctx, x, y - size * 0.22, size * 0.34, size * 0.14, i ? '#3a9e8a' : '#d64541');
    });
  }
  function drawTheater(ctx, cx, cy, size, style, time) {
    ctx.beginPath();
    ctx.arc(cx, cy + size * 0.3, size * 0.56, Math.PI, 0);
    setFill(ctx, '#e8d8ee');
    ctx.fill();
    ctx.beginPath();
    ctx.arc(cx, cy + size * 0.3, size * 0.44, Math.PI, 0);
    setFill(ctx, '#c99ad8');
    ctx.fill();
    ctx.beginPath();
    ctx.arc(cx, cy + size * 0.3, size * 0.32, Math.PI, 0);
    setFill(ctx, '#a86ab8');
    ctx.fill();
    rect(ctx, cx - size * 0.2, cy + size * 0.08, size * 0.4, size * 0.3, '#6e3a7a');
    rect(ctx, cx - size * 0.26, cy + size * 0.02, size * 0.52, size * 0.09, style.roof);
    for (var i = 0; i < 5; i++) {
      var a = Math.PI + i / 4 * Math.PI;
      var x = cx + Math.cos(a) * size * 0.56;
      var y = cy + size * 0.3 + Math.sin(a) * size * 0.56;
      line(ctx, x, y, x, y - size * 0.16, '#eee4f4', Math.max(1.4, size * 0.05));
      circle(ctx, x, y - size * 0.18, size * 0.04, '#f2c531');
    }
    var noteY = cy - size * 0.44 + Math.sin(num(time) * 0.003) * size * 0.04;
    text(ctx, '♪', cx - size * 0.34, noteY, size * 0.42, '#8a4a9e', 'center', '700');
    text(ctx, '♫', cx + size * 0.36, noteY + size * 0.1, size * 0.36, '#b45ac9', 'center', '700');
  }
  function drawIndustrial(ctx, cx, cy, size, style, time, tile) {
    rect(ctx, cx - size * 0.52, cy - size * 0.02, size * 0.72, size * 0.44, '#b8b0a2');
    fillPoly(ctx, [
      { x: cx - size * 0.56, y: cy - size * 0.02 }, { x: cx - size * 0.34, y: cy - size * 0.24 },
      { x: cx - size * 0.12, y: cy - size * 0.02 }, { x: cx + size * 0.1, y: cy - size * 0.24 },
      { x: cx + size * 0.24, y: cy - size * 0.02 }
    ], style.roof);
    for (var i = 0; i < 3; i++) {
      rect(ctx, cx - size * 0.44 + i * size * 0.22, cy + size * 0.1, size * 0.14, size * 0.18, '#8ac4de');
    }
    drawChimney(ctx, cx + size * 0.38, cy - size * 0.1, size * 0.16, size * 0.78, time, tile ? tile.q : 0);
    drawChimney(ctx, cx + size * 0.56, cy + size * 0.02, size * 0.13, size * 0.56, time, tile ? tile.r : 1);
    var spin = num(time) * 0.004;
    circle(ctx, cx - size * 0.34, cy + size * 0.44, size * 0.12, '#6a6e76');
    for (var j = 0; j < 6; j++) {
      var a = spin + j / 6 * TAU;
      line(ctx, cx - size * 0.34, cy + size * 0.44,
        cx - size * 0.34 + Math.cos(a) * size * 0.11,
        cy + size * 0.44 + Math.sin(a) * size * 0.11,
        '#d6dbe2', Math.max(1.2, size * 0.04));
    }
    rect(ctx, cx + size * 0.02, cy + size * 0.34, size * 0.3, size * 0.18, '#8a929c');
    ellipse(ctx, cx + size * 0.17, cy + size * 0.34, size * 0.15, size * 0.05, '#aeb6c0');
  }
  function drawEntertainment(ctx, cx, cy, size, style, time) {
    var wheelX = cx - size * 0.18;
    var wheelY = cy - size * 0.12;
    var radius = size * 0.42;
    line(ctx, wheelX, wheelY, wheelX - size * 0.3, cy + size * 0.48, '#8a6a7a', Math.max(1.6, size * 0.055));
    line(ctx, wheelX, wheelY, wheelX + size * 0.3, cy + size * 0.48, '#8a6a7a', Math.max(1.6, size * 0.055));
    ring(ctx, wheelX, wheelY, radius, '#e58bb1', Math.max(1.8, size * 0.055));
    var spin = num(time) * 0.00045;
    var cabinColors = ['#d64541', '#f2c531', '#37b6c9', '#7fbf4d', '#b45ac9', '#f29a2f', '#4a8ad8', '#e86a8a'];
    for (var i = 0; i < 8; i++) {
      var a = spin + i / 8 * TAU;
      var x = wheelX + Math.cos(a) * radius;
      var y = wheelY + Math.sin(a) * radius;
      line(ctx, wheelX, wheelY, x, y, 'rgba(200,150,175,0.8)', Math.max(1, size * 0.03));
      roundRect(ctx, x - size * 0.07, y - size * 0.02, size * 0.14, size * 0.12, size * 0.035, cabinColors[i]);
    }
    circle(ctx, wheelX, wheelY, size * 0.07, '#f2c531');
    drawBuildingBlock(ctx, cx + size * 0.44, cy + size * 0.3, size * 0.36, size * 0.38, '#f6e2ee', style.roof);
    triangle(ctx, cx + size * 0.44, cy - size * 0.02, size * 0.4, size * 0.34, '#d64541');
    for (var j = 0; j < 5; j++) {
      var fx = cx - size * 0.56 + j * size * 0.28;
      var fy = cy - size * 0.58 + Math.sin(j * 1.4) * size * 0.04;
      triangle(ctx, fx, fy + size * 0.07, size * 0.13, size * 0.15, cabinColors[j]);
    }
  }
  function drawAqueduct(ctx, cx, cy, size, style, time) {
    rect(ctx, cx - size * 0.66, cy - size * 0.34, size * 1.32, size * 0.14, '#c8d2da');
    rect(ctx, cx - size * 0.66, cy - size * 0.4, size * 1.32, size * 0.08, '#7fc4de');
    var flow = mod(num(time) * 0.0003, 1);
    for (var f = 0; f < 4; f++) {
      var fx = cx - size * 0.6 + mod(flow + f * 0.25, 1) * size * 1.2;
      circle(ctx, fx, cy - size * 0.36, size * 0.028, 'rgba(255,255,255,0.9)');
    }
    for (var i = 0; i < 4; i++) {
      var x = cx - size * 0.48 + i * size * 0.32;
      rect(ctx, x - size * 0.055, cy - size * 0.2, size * 0.11, size * 0.62, '#aebbc4');
      ctx.beginPath();
      ctx.arc(x + size * 0.16, cy + size * 0.02, size * 0.13, Math.PI, 0);
      setStroke(ctx, '#9aaab4', Math.max(1.6, size * 0.06));
      ctx.stroke();
    }
    rect(ctx, cx - size * 0.62, cy + size * 0.4, size * 1.24, size * 0.09, '#98a8b2');
  }
  function drawDam(ctx, cx, cy, size, style, time) {
    fillPoly(ctx, [
      { x: cx - size * 0.58, y: cy + size * 0.48 }, { x: cx - size * 0.4, y: cy - size * 0.3 },
      { x: cx + size * 0.4, y: cy - size * 0.3 }, { x: cx + size * 0.58, y: cy + size * 0.48 }
    ], '#a8b8c2');
    rect(ctx, cx - size * 0.46, cy - size * 0.4, size * 0.92, size * 0.12, '#7a9eb4');
    ellipse(ctx, cx, cy - size * 0.44, size * 0.52, size * 0.11, 'rgba(74,168,207,0.75)');
    for (var i = 0; i < 3; i++) {
      var x = cx + (i - 1) * size * 0.3;
      rect(ctx, x - size * 0.07, cy - size * 0.12, size * 0.14, size * 0.34, '#5a7a8e');
      var fall = 0.65 + 0.25 * Math.sin(num(time) * 0.004 + i * 2);
      rect(ctx, x - size * 0.05, cy + size * 0.22, size * 0.1, size * 0.26,
        'rgba(170,225,250,' + fall.toFixed(3) + ')');
      ellipse(ctx, x, cy + size * 0.5, size * 0.13, size * 0.045, 'rgba(255,255,255,0.8)');
    }
    line(ctx, cx - size * 0.44, cy + size * 0.08, cx + size * 0.44, cy + size * 0.08,
      'rgba(90,122,142,0.65)', Math.max(1.2, size * 0.04));
  }
  function drawCanal(ctx, cx, cy, size, style, time) {
    fillPoly(ctx, [
      { x: cx - size * 0.72, y: cy + size * 0.34 }, { x: cx - size * 0.3, y: cy - size * 0.34 },
      { x: cx + size * 0.3, y: cy - size * 0.34 }, { x: cx + size * 0.72, y: cy + size * 0.34 }
    ], '#4aa8cf');
    polyline(ctx, [
      { x: cx - size * 0.72, y: cy + size * 0.34 }, { x: cx - size * 0.3, y: cy - size * 0.34 }
    ], '#c9b18a', Math.max(2, size * 0.09));
    polyline(ctx, [
      { x: cx + size * 0.3, y: cy - size * 0.34 }, { x: cx + size * 0.72, y: cy + size * 0.34 }
    ], '#c9b18a', Math.max(2, size * 0.09));
    var t = mod(num(time) * 0.00006 + 0.3, 1);
    var bx = lerp(cx - size * 0.34, cx + size * 0.34, t);
    var by = cy + Math.sin(t * Math.PI) * size * 0.12;
    fillPoly(ctx, [
      { x: bx - size * 0.24, y: by }, { x: bx + size * 0.24, y: by },
      { x: bx + size * 0.15, y: by + size * 0.13 }, { x: bx - size * 0.15, y: by + size * 0.13 }
    ], '#8a5a34');
    rect(ctx, bx - size * 0.12, by - size * 0.16, size * 0.24, size * 0.16, '#e8dcc4');
    rect(ctx, cx - size * 0.5, cy - size * 0.42, size * 0.2, size * 0.3, '#a8b8c2');
    rect(ctx, cx + size * 0.3, cy - size * 0.42, size * 0.2, size * 0.3, '#a8b8c2');
  }
  function drawAerodrome(ctx, cx, cy, size, style, time, tile) {
    ctx.save();
    ctx.translate(cx, cy + size * 0.14);
    ctx.rotate(-0.24);
    rect(ctx, -size * 0.74, -size * 0.15, size * 1.48, size * 0.3, '#4a4e56');
    for (var i = 0; i < 6; i++) {
      rect(ctx, -size * 0.62 + i * size * 0.23, -size * 0.025, size * 0.13, size * 0.05, '#ffffff');
    }
    ctx.restore();
    drawBuildingBlock(ctx, cx - size * 0.42, cy - size * 0.3, size * 0.46, size * 0.34, '#dce6ee', style.roof);
    rect(ctx, cx + size * 0.3, cy - size * 0.52, size * 0.14, size * 0.5, '#c8d2dc');
    roundRect(ctx, cx + size * 0.18, cy - size * 0.66, size * 0.38, size * 0.18, size * 0.04, '#37b6c9');
    var sweep = num(time) * 0.0012;
    line(ctx, cx + size * 0.37, cy - size * 0.57,
      cx + size * 0.37 + Math.cos(sweep) * size * 0.3,
      cy - size * 0.57 + Math.sin(sweep) * size * 0.1,
      'rgba(55,182,201,0.65)', Math.max(1.2, size * 0.04));
    drawPlaneGlyph(ctx, cx + size * 0.22, cy + size * 0.3, size * 0.5, '#eef2f6', -0.24);
  }
  function drawSpaceport(ctx, cx, cy, size, style, time) {
    rect(ctx, cx - size * 0.52, cy + size * 0.38, size * 1.04, size * 0.12, '#8a929c');
    var launch = tileLaunchPhase(time);
    var rocketY = cy - launch * size * 0.34;
    fillPoly(ctx, [
      { x: cx - size * 0.13, y: rocketY + size * 0.34 },
      { x: cx - size * 0.13, y: rocketY - size * 0.3 },
      { x: cx, y: rocketY - size * 0.58 },
      { x: cx + size * 0.13, y: rocketY - size * 0.3 },
      { x: cx + size * 0.13, y: rocketY + size * 0.34 }
    ], '#eef2f6');
    fillPoly(ctx, [
      { x: cx - size * 0.13, y: rocketY + size * 0.34 },
      { x: cx - size * 0.3, y: rocketY + size * 0.48 },
      { x: cx - size * 0.13, y: rocketY + size * 0.08 }
    ], '#d64541');
    fillPoly(ctx, [
      { x: cx + size * 0.13, y: rocketY + size * 0.34 },
      { x: cx + size * 0.3, y: rocketY + size * 0.48 },
      { x: cx + size * 0.13, y: rocketY + size * 0.08 }
    ], '#d64541');
    circle(ctx, cx, rocketY - size * 0.18, size * 0.065, '#37b6c9');
    ring(ctx, cx, rocketY - size * 0.18, size * 0.065, '#8a929c', Math.max(1, size * 0.03));
    rect(ctx, cx - size * 0.13, rocketY + size * 0.14, size * 0.26, size * 0.08, '#2e6fd8');
    if (launch > 0.02) {
      var flame = size * (0.16 + launch * 0.3) * (0.85 + 0.15 * Math.sin(num(time) * 0.02));
      fillPoly(ctx, [
        { x: cx - size * 0.09, y: rocketY + size * 0.38 },
        { x: cx, y: rocketY + size * 0.38 + flame },
        { x: cx + size * 0.09, y: rocketY + size * 0.38 }
      ], '#f08a3c');
      fillPoly(ctx, [
        { x: cx - size * 0.045, y: rocketY + size * 0.38 },
        { x: cx, y: rocketY + size * 0.38 + flame * 0.62 },
        { x: cx + size * 0.045, y: rocketY + size * 0.38 }
      ], '#f8d84a');
      for (var i = 0; i < 4; i++) {
        circle(ctx, cx + (i - 1.5) * size * 0.16, cy + size * 0.46,
          size * (0.09 + launch * 0.07), 'rgba(230,234,238,0.75)');
      }
    }
    line(ctx, cx - size * 0.34, cy + size * 0.38, cx - size * 0.34, cy - size * 0.42, '#8a929c', Math.max(1.6, size * 0.055));
    for (var j = 0; j < 4; j++) {
      line(ctx, cx - size * 0.34, cy - size * 0.34 + j * size * 0.2,
        cx - size * 0.14, cy - size * 0.26 + j * size * 0.2,
        '#a8b0ba', Math.max(1, size * 0.035));
    }
    drawDomeBuilding(ctx, cx + size * 0.46, cy + size * 0.24, size * 0.42, size * 0.44, '#e2def6', style.roof);
  }
  function tileLaunchPhase(time) {
    var t = mod(num(time) * 0.00004, 1);
    if (t < 0.55) return 0;
    return smoothstep(0.55, 0.95, t);
  }
  function drawGovernment(ctx, cx, cy, size, style, ownerColor) {
    drawDomeBuilding(ctx, cx, cy + size * 0.14, size * 0.86, size * 0.92, '#f2ead8', style.roof);
    drawBuildingBlock(ctx, cx - size * 0.52, cy + size * 0.3, size * 0.34, size * 0.4, '#e8dcc4', '#9e8a62');
    drawBuildingBlock(ctx, cx + size * 0.52, cy + size * 0.3, size * 0.34, size * 0.4, '#e8dcc4', '#9e8a62');
    line(ctx, cx, cy - size * 0.62, cx, cy - size * 0.86, '#6a5a44', Math.max(1.1, size * 0.04));
    fillPoly(ctx, [
      { x: cx, y: cy - size * 0.86 }, { x: cx + size * 0.3, y: cy - size * 0.78 },
      { x: cx, y: cy - size * 0.69 }
    ], ownerColor || '#2e6fd8');
    rect(ctx, cx - size * 0.62, cy + size * 0.48, size * 1.24, size * 0.08, '#c9bda2');
  }
  function drawPreserve(ctx, cx, cy, size, style, time, tile) {
    drawForest(ctx, tile || { q: 0, r: 0 }, cx, cy, size * 0.92, false);
    ellipse(ctx, cx + size * 0.24, cy + size * 0.36, size * 0.3, size * 0.12, 'rgba(105,196,222,0.75)');
    for (var i = 0; i < 6; i++) {
      var x = cx + hashRange(tile ? tile.q : 0, tile ? tile.r : 0, 1800 + i, -0.55, 0.55) * size;
      var y = cy + hashRange(tile ? tile.q : 0, tile ? tile.r : 0, 1810 + i, 0.1, 0.52) * size;
      circle(ctx, x, y, size * 0.035, hashPick(['#f7dc6f', '#f1948a', '#ffffff'], i, 3, 1820));
    }
    var bx = cx + Math.sin(num(time) * 0.0009) * size * 0.36;
    var by = cy - size * 0.48 + Math.cos(num(time) * 0.0013) * size * 0.06;
    ellipse(ctx, bx - size * 0.06, by, size * 0.07, size * 0.045, '#e88ad8', -0.6);
    ellipse(ctx, bx + size * 0.06, by, size * 0.07, size * 0.045, '#b45ac9', 0.6);
    line(ctx, bx, by - size * 0.05, bx, by + size * 0.06, '#4a3c52', Math.max(1, size * 0.03));
  }
  function drawNeighborhood(ctx, cx, cy, size, style, era) {
    var palette = eraPalette(era);
    var houses = [
      { dx: -0.4, dy: 0.24, s: 0.42 }, { dx: -0.02, dy: 0.36, s: 0.48 },
      { dx: 0.38, dy: 0.22, s: 0.42 }, { dx: -0.2, dy: -0.14, s: 0.38 },
      { dx: 0.22, dy: -0.18, s: 0.4 }
    ];
    houses.forEach(function (house, i) {
      drawBuildingBlock(ctx, cx + house.dx * size, cy + house.dy * size,
        house.s * size, house.s * size * 0.9,
        i % 2 ? palette.wall : shade(palette.wall, -0.06),
        i % 3 === 0 ? style.roof : palette.roof);
    });
    drawRoundTree(ctx, cx - size * 0.58, cy - size * 0.28, size * 0.4, '#4a9e5e');
    drawRoundTree(ctx, cx + size * 0.58, cy + size * 0.42, size * 0.36, '#3d8a4d');
    polyline(ctx, [
      { x: cx - size * 0.62, y: cy + size * 0.56 },
      { x: cx, y: cy + size * 0.44 },
      { x: cx + size * 0.62, y: cy + size * 0.56 }
    ], '#a89a84', Math.max(1.6, size * 0.06));
  }
  function drawCityCenterBuildings(ctx, cx, cy, size, era, ownerColor, time) {
    var palette = eraPalette(era);
    drawBuildingBlock(ctx, cx - size * 0.42, cy + size * 0.3, size * 0.42, size * 0.46, palette.wall, palette.roof);
    drawBuildingBlock(ctx, cx + size * 0.44, cy + size * 0.32, size * 0.4, size * 0.42, shade(palette.wall, -0.05), palette.roof);
    drawDomeBuilding(ctx, cx, cy + size * 0.14, size * 0.66, size * 0.82, palette.wall, palette.accent);
    drawTowerBuilding(ctx, cx - size * 0.18, cy - size * 0.18, size * 0.3, size * 0.72, palette.wall, palette.roof);
    line(ctx, cx - size * 0.18, cy - size * 0.72, cx - size * 0.18, cy - size * 0.94,
      '#6a5230', Math.max(1.1, size * 0.04));
    var wave = Math.sin(num(time) * 0.004) * size * 0.03;
    fillPoly(ctx, [
      { x: cx - size * 0.18, y: cy - size * 0.94 },
      { x: cx + size * 0.12, y: cy - size * 0.87 + wave },
      { x: cx - size * 0.18, y: cy - size * 0.79 }
    ], ownerColor || '#d64541');
    drawRoundTree(ctx, cx + size * 0.58, cy - size * 0.24, size * 0.36, '#4a9e5e');
    drawRoundTree(ctx, cx - size * 0.6, cy - size * 0.1, size * 0.32, '#3d8a4d');
  }
  function drawDistrict(ctx, game, tile, cx, cy, size, time, era, ownerColor) {
    if (!tile.district) return;
    var id = normalizeId(tile.district);
    var style = districtStyle(id);
    drawDistrictBase(ctx, tile, cx, cy, size, style, ownerColor);
    if (id === 'city_center') drawCityCenterBuildings(ctx, cx, cy, size, era, ownerColor, time);
    else if (id === 'campus' || id === 'seowon') drawCampus(ctx, cx, cy, size, style, time);
    else if (id === 'holy_site' || id === 'lavra') drawHolySite(ctx, cx, cy, size, style, time);
    else if (id === 'encampment' || id === 'ikanda' || id === 'thanh') drawEncampment(ctx, cx, cy, size, style, ownerColor);
    else if (id === 'harbor' || id === 'royal_navy_dockyard' || id === 'cothon') drawHarbor(ctx, cx, cy, size, style, time);
    else if (id === 'commercial_hub' || id === 'suguba') drawCommercial(ctx, cx, cy, size, style, time);
    else if (id === 'theater_square' || id === 'acropolis' || id === 'street_carnival') drawTheater(ctx, cx, cy, size, style, time);
    else if (id === 'industrial_zone' || id === 'hansa' || id === 'oppidum') drawIndustrial(ctx, cx, cy, size, style, time, tile);
    else if (id === 'entertainment_complex' || id === 'water_park' || id === 'hippodrome' || id === 'copacabana') drawEntertainment(ctx, cx, cy, size, style, time);
    else if (id === 'aqueduct' || id === 'bath') drawAqueduct(ctx, cx, cy, size, style, time);
    else if (id === 'dam') drawDam(ctx, cx, cy, size, style, time);
    else if (id === 'canal') drawCanal(ctx, cx, cy, size, style, time);
    else if (id === 'aerodrome') drawAerodrome(ctx, cx, cy, size, style, time, tile);
    else if (id === 'spaceport') drawSpaceport(ctx, cx, cy, size, style, time);
    else if (id === 'government_plaza' || id === 'diplomatic_quarter') drawGovernment(ctx, cx, cy, size, style, ownerColor);
    else if (id === 'preserve') drawPreserve(ctx, cx, cy, size, style, time, tile);
    else if (id === 'neighborhood' || id === 'mbanza') drawNeighborhood(ctx, cx, cy, size, style, era);
    else {
      drawBuildingBlock(ctx, cx - size * 0.24, cy + size * 0.22, size * 0.48, size * 0.54, '#f0eadc', style.roof);
      drawDomeBuilding(ctx, cx + size * 0.34, cy + size * 0.1, size * 0.48, size * 0.66, '#f6f0e2', style.color);
      if (style.icon) text(ctx, style.icon, cx, cy - size * 0.52, size * 0.36, shade(style.roof, -0.1), 'center', '700');
    }
    if (tile.pillaged) drawPillagedMark(ctx, cx, cy, size, time);
  }
  civ.drawDistrict = drawDistrict;

  /* 建築小圖示（城市橫幅與區域清單共用） */
  var BUILDING_ICONS = {
    library: '📚', university: '🎓', research_lab: '🔬', shrine: '⛩', temple: '🛕',
    barracks: '⚔', stable: '♞', armory: '🛡', lighthouse: '🗼', shipyard: '⚓',
    market: '◉', bank: '🏦', stock_exchange: '📈', amphitheater: '🎭', museum: '🏛',
    broadcast_center: '📡', workshop: '⚙', factory: '🏭', power_plant: '⚡',
    arena: '🏟', zoo: '🦁', stadium: '🏟', aquatics_center: '🏊', granary: '🌾',
    monument: '♜', walls: '🧱', sewer: '💧', water_mill: '≋', palace: '👑',
    hangar: '✈', airport: '✈', seaport: '⚓', shopping_mall: '🛍', food_market: '🍎'
  };
  civ.buildingIcon = function (id) {
    var def = dataDef('BUILDINGS', id);
    if (def) return defIcon(def, BUILDING_ICONS[normalizeId(id)] || '▦');
    return BUILDING_ICONS[normalizeId(id)] || '▦';
  };
  var BUILDING_LABELS = {
    library: '圖書館', university: '大學', research_lab: '研究實驗室', shrine: '神龕',
    temple: '神廟', barracks: '兵營', stable: '馬廄', armory: '軍械庫',
    lighthouse: '燈塔', shipyard: '造船廠', market: '市場', bank: '銀行',
    stock_exchange: '證券交易所', amphitheater: '圓形劇場', museum: '博物館',
    broadcast_center: '廣播中心', workshop: '工坊', factory: '工廠',
    power_plant: '發電廠', arena: '競技場', zoo: '動物園', stadium: '體育場',
    aquatics_center: '水上運動中心', granary: '糧倉', monument: '紀念碑',
    walls: '城牆', sewer: '下水道', water_mill: '水磨坊', palace: '宮殿',
    hangar: '機庫', airport: '機場', seaport: '海港', shopping_mall: '購物中心',
    food_market: '食品市場', ancient_walls: '古代城牆', medieval_walls: '中世紀城牆',
    renaissance_walls: '文藝復興城牆', flood_barrier: '防洪堤', coal_power_plant: '燃煤發電廠',
    oil_power_plant: '燃油發電廠', nuclear_power_plant: '核電廠', hydroelectric_dam: '水力發電壩',
    geothermal_power_plant: '地熱發電廠', wind_turbine: '風力渦輪機', solar_panel: '太陽能板',
    offshore_wind_farm: '離岸風電場', ferris_wheel: '摩天輪', aquarium: '水族館',
    art_museum: '藝術博物館', archaeological_museum: '考古博物館', national_history_museum: '自然史博物館',
    military_academy: '軍事學院', seaport_building: '海港設施', royal_society: '皇家學會'
  };
  civ.buildingLabel = function (id) {
    var def = dataDef('BUILDINGS', id);
    if (def) return defLabel(def, normalizeId(id));
    return BUILDING_LABELS[normalizeId(id)] || normalizeId(id);
  };
  function drawBuildingGlyph(ctx, buildingId, x, y, s) {
    var id = normalizeId(buildingId);
    circle(ctx, x, y, s * 0.58, 'rgba(24,30,38,0.55)');
    ring(ctx, x, y, s * 0.58, 'rgba(255,255,255,0.55)', Math.max(1, s * 0.06));
    text(ctx, civ.buildingIcon(id), x, y + s * 0.03, s * 0.72, '#ffffff');
  }
  civ.drawBuildingGlyph = drawBuildingGlyph;

  /* ================= 奇觀與自然奇觀 ================= */
  var WONDER_LABELS = {
    pyramids: '金字塔', great_library: '大圖書館', hanging_gardens: '空中花園',
    oracle: '神諭所', stonehenge: '巨石陣', temple_of_artemis: '阿爾忒彌斯神廟',
    great_lighthouse: '大燈塔', colosseum: '競技場', machu_picchu: '馬丘比丘',
    petra: '佩特拉', terracotta_army: '兵馬俑', chichen_itza: '奇琴伊察',
    hagia_sophia: '聖索菲亞大教堂', university_of_sankore: '桑科雷大學',
    kilwa_kisiwani: '基爾瓦基西瓦尼', angkor_wat: '吳哥窟', alhambra: '阿爾罕布拉宮',
    forbidden_city: '紫禁城', potala_palace: '布達拉宮', taj_mahal: '泰姬瑪哈陵',
    venetian_arsenal: '威尼斯軍械庫', big_ben: '大笨鐘', bolshoi_theatre: '大劇院',
    eiffel_tower: '艾菲爾鐵塔', statue_of_liberty: '自由女神像', ruhr_valley: '魯爾區',
    broadway: '百老匯', christo_redentor: '救世基督像', golden_gate_bridge: '金門大橋',
    sydney_opera_house: '雪梨歌劇院', amundsen_scott: '阿蒙森-斯科特站',
    biosphere: '生物圈', estadio_do_maracana: '馬拉卡納體育場', panama_canal: '巴拿馬運河',
    great_bath: '大浴場', apadana: '阿帕達納宮', colossus: '羅得島巨像',
    mausoleum_at_halicarnassus: '摩索拉斯陵墓', mahabodhi_temple: '摩訶菩提寺',
    mont_st_michel: '聖米歇爾山', university_of_oxford: '牛津大學',
    hermitage: '冬宮', st_basils_cathedral: '聖瓦西里主教座堂', meenakshi_temple: '米納克希神廟',
    torre_de_belem: '貝倫塔', casa_de_contratacion: '貿易之家', kotoku_in: '高德院',
    orszaghaz: '國會大廈', great_zimbabwe: '大辛巴威', huey_teocalli: '大神廟',
    jebel_barkal: '傑貝爾巴卡爾', statue_of_zeus: '宙斯神像', etemenanki: '埃特梅南基神塔',
    great_wall: '長城', statue_of_liberty_ny: '自由女神像'
  };
  civ.wonderLabel = function (id) {
    var def = dataDef('WONDERS', id);
    if (def) return defLabel(def, normalizeId(id));
    return WONDER_LABELS[normalizeId(id)] || normalizeId(id);
  };
  function drawPyramidWonder(ctx, cx, cy, size) {
    fillPoly(ctx, [
      { x: cx - size * 0.68, y: cy + size * 0.44 }, { x: cx, y: cy - size * 0.52 },
      { x: cx + size * 0.68, y: cy + size * 0.44 }
    ], '#e2c98e');
    fillPoly(ctx, [
      { x: cx, y: cy - size * 0.52 }, { x: cx + size * 0.68, y: cy + size * 0.44 },
      { x: cx + size * 0.12, y: cy + size * 0.44 }
    ], '#c9ab6a');
    for (var i = 1; i <= 4; i++) {
      var t = i / 5;
      var y = lerp(cy - size * 0.52, cy + size * 0.44, t);
      var half = lerp(0, size * 0.68, t);
      line(ctx, cx - half, y, cx + half, y, 'rgba(160,128,72,0.55)', Math.max(1, size * 0.028));
    }
    triangle(ctx, cx, cy - size * 0.56, size * 0.16, size * 0.14, '#f2c531');
    fillPoly(ctx, [
      { x: cx + size * 0.34, y: cy + size * 0.44 }, { x: cx + size * 0.58, y: cy + size * 0.08 },
      { x: cx + size * 0.82, y: cy + size * 0.44 }
    ], '#d8bc7e');
  }
  function drawStonehenge(ctx, cx, cy, size) {
    ellipse(ctx, cx, cy + size * 0.42, size * 0.62, size * 0.16, 'rgba(110,160,90,0.6)');
    var stones = [
      { dx: -0.48, h: 0.52 }, { dx: -0.24, h: 0.66 }, { dx: 0.02, h: 0.58 },
      { dx: 0.28, h: 0.7 }, { dx: 0.52, h: 0.48 }
    ];
    stones.forEach(function (stone) {
      var x = cx + stone.dx * size;
      var h = stone.h * size;
      rect(ctx, x - size * 0.075, cy + size * 0.42 - h, size * 0.15, h, '#a8a294');
      rect(ctx, x + size * 0.015, cy + size * 0.42 - h, size * 0.06, h, '#8d8778');
    });
    rect(ctx, cx - size * 0.58, cy - size * 0.34, size * 0.62, size * 0.13, '#b4ae9e');
    rect(ctx, cx + size * 0.08, cy - size * 0.4, size * 0.56, size * 0.13, '#a8a294');
    rect(ctx, cx - size * 0.1, cy + size * 0.3, size * 0.24, size * 0.12, '#98927f');
  }
  function drawEiffelTower(ctx, cx, cy, size, time) {
    var steel = '#6a5a52';
    polyline(ctx, [
      { x: cx - size * 0.46, y: cy + size * 0.5 }, { x: cx - size * 0.2, y: cy + size * 0.02 },
      { x: cx - size * 0.07, y: cy - size * 0.42 }, { x: cx, y: cy - size * 0.72 }
    ], steel, Math.max(1.8, size * 0.065));
    polyline(ctx, [
      { x: cx + size * 0.46, y: cy + size * 0.5 }, { x: cx + size * 0.2, y: cy + size * 0.02 },
      { x: cx + size * 0.07, y: cy - size * 0.42 }, { x: cx, y: cy - size * 0.72 }
    ], steel, Math.max(1.8, size * 0.065));
    curve(ctx, cx - size * 0.46, cy + size * 0.5, cx, cy + size * 0.08, cx + size * 0.46, cy + size * 0.5,
      steel, Math.max(1.4, size * 0.05));
    [-0.34, -0.08, 0.18].forEach(function (dy, i) {
      var half = size * (0.14 + i * 0.1);
      line(ctx, cx - half, cy + dy * size, cx + half, cy + dy * size, steel, Math.max(1.3, size * 0.045));
    });
    for (var i = 0; i < 4; i++) {
      var t = i / 3;
      var y = lerp(cy + size * 0.42, cy - size * 0.34, t);
      var half2 = lerp(size * 0.4, size * 0.1, t);
      line(ctx, cx - half2, y, cx + half2 * 0.8, y - size * 0.18, 'rgba(106,90,82,0.7)', Math.max(1, size * 0.03));
      line(ctx, cx + half2, y, cx - half2 * 0.8, y - size * 0.18, 'rgba(106,90,82,0.7)', Math.max(1, size * 0.03));
    }
    var sparkle = 0.5 + 0.5 * Math.sin(num(time) * 0.005);
    star(ctx, cx, cy - size * 0.76, size * (0.07 + sparkle * 0.04), size * 0.03, '#f8e8a8', 4);
  }
  function drawStatueOfLiberty(ctx, cx, cy, size, time) {
    rect(ctx, cx - size * 0.2, cy + size * 0.18, size * 0.4, size * 0.34, '#c9bda2');
    rect(ctx, cx - size * 0.26, cy + size * 0.46, size * 0.52, size * 0.1, '#b4a78c');
    var robe = '#5aa88f';
    fillPoly(ctx, [
      { x: cx - size * 0.16, y: cy + size * 0.2 }, { x: cx - size * 0.08, y: cy - size * 0.28 },
      { x: cx + size * 0.1, y: cy - size * 0.3 }, { x: cx + size * 0.18, y: cy + size * 0.2 }
    ], robe);
    line(ctx, cx + size * 0.06, cy - size * 0.24, cx + size * 0.34, cy - size * 0.58, robe, Math.max(2, size * 0.09));
    circle(ctx, cx, cy - size * 0.42, size * 0.11, robe);
    for (var i = 0; i < 7; i++) {
      var a = -Math.PI * 0.85 + i * Math.PI * 0.28;
      line(ctx, cx + Math.cos(a) * size * 0.1, cy - size * 0.44 + Math.sin(a) * size * 0.1,
        cx + Math.cos(a) * size * 0.2, cy - size * 0.44 + Math.sin(a) * size * 0.2,
        robe, Math.max(1.2, size * 0.045));
    }
    var flicker = 0.85 + 0.15 * Math.sin(num(time) * 0.01);
    fillPoly(ctx, [
      { x: cx + size * 0.28, y: cy - size * 0.6 },
      { x: cx + size * 0.37, y: cy - size * (0.6 + 0.2 * flicker) },
      { x: cx + size * 0.46, y: cy - size * 0.6 }
    ], '#f2a83a');
    rect(ctx, cx - size * 0.3, cy - size * 0.22, size * 0.18, size * 0.24, '#4a9480');
  }
  function drawColosseum(ctx, cx, cy, size) {
    ellipse(ctx, cx, cy + size * 0.34, size * 0.64, size * 0.2, '#d8c4a2');
    rect(ctx, cx - size * 0.6, cy - size * 0.3, size * 1.2, size * 0.64, '#e2d0ae');
    ellipse(ctx, cx, cy - size * 0.3, size * 0.6, size * 0.18, '#cbb58c');
    ellipse(ctx, cx, cy - size * 0.3, size * 0.42, size * 0.12, '#a8906a');
    for (var row = 0; row < 3; row++) {
      for (var i = 0; i < 7; i++) {
        var x = cx - size * 0.48 + i * size * 0.16;
        var y = cy - size * 0.14 + row * size * 0.19;
        rect(ctx, x - size * 0.045, y, size * 0.09, size * 0.13, '#8a7552');
        ctx.beginPath();
        ctx.arc(x, y, size * 0.045, Math.PI, 0);
        setFill(ctx, '#8a7552');
        ctx.fill();
      }
    }
    fillPoly(ctx, [
      { x: cx + size * 0.34, y: cy - size * 0.44 }, { x: cx + size * 0.6, y: cy - size * 0.3 },
      { x: cx + size * 0.6, y: cy + size * 0.34 }, { x: cx + size * 0.44, y: cy + size * 0.34 },
      { x: cx + size * 0.48, y: cy - size * 0.05 }
    ], 'rgba(160,138,100,0.55)');
  }
  function drawTajMahal(ctx, cx, cy, size) {
    rect(ctx, cx - size * 0.58, cy + size * 0.34, size * 1.16, size * 0.14, '#e8e2d4');
    drawDomeBuilding(ctx, cx, cy + size * 0.1, size * 0.68, size * 0.92, '#fbf8f0', '#f0eadc');
    [-0.56, 0.56].forEach(function (dx) {
      var x = cx + dx * size;
      rect(ctx, x - size * 0.055, cy - size * 0.34, size * 0.11, size * 0.72, '#f6f0e2');
      ctx.beginPath();
      ctx.arc(x, cy - size * 0.36, size * 0.09, Math.PI, 0);
      setFill(ctx, '#eee4d0');
      ctx.fill();
      line(ctx, x, cy - size * 0.45, x, cy - size * 0.56, '#c9a441', Math.max(1.1, size * 0.04));
    });
    ellipse(ctx, cx, cy + size * 0.56, size * 0.34, size * 0.07, 'rgba(105,196,222,0.7)');
    drawPineTree(ctx, cx - size * 0.4, cy + size * 0.52, size * 0.34, '#2f6626');
    drawPineTree(ctx, cx + size * 0.4, cy + size * 0.52, size * 0.34, '#2f6626');
  }
  function drawGoldenGate(ctx, cx, cy, size, time) {
    var red = '#c94a34';
    ellipse(ctx, cx, cy + size * 0.46, size * 0.7, size * 0.14, 'rgba(74,168,207,0.6)');
    [-0.36, 0.36].forEach(function (dx) {
      var x = cx + dx * size;
      rect(ctx, x - size * 0.055, cy - size * 0.52, size * 0.11, size * 0.96, red);
      rect(ctx, x - size * 0.09, cy - size * 0.56, size * 0.18, size * 0.08, shade(red, -0.12));
      [-0.28, 0.02, 0.3].forEach(function (dy) {
        rect(ctx, x - size * 0.09, cy + dy * size, size * 0.18, size * 0.07, shade(red, -0.08));
      });
    });
    rect(ctx, cx - size * 0.72, cy + size * 0.28, size * 1.44, size * 0.1, '#8a929c');
    curve(ctx, cx - size * 0.72, cy - size * 0.3, cx, cy + size * 0.34, cx + size * 0.72, cy - size * 0.3,
      red, Math.max(1.6, size * 0.05));
    for (var i = 0; i <= 8; i++) {
      var t = i / 8;
      var x = lerp(cx - size * 0.72, cx + size * 0.72, t);
      var cableY = cy - size * 0.3 + Math.sin(t * Math.PI) * size * 0.42;
      line(ctx, x, cableY, x, cy + size * 0.28, 'rgba(201,74,52,0.75)', Math.max(1, size * 0.028));
    }
  }
  function drawOperaHouse(ctx, cx, cy, size) {
    rect(ctx, cx - size * 0.62, cy + size * 0.34, size * 1.24, size * 0.14, '#c9bda8');
    var shells = [
      { dx: -0.36, h: 0.52 }, { dx: -0.1, h: 0.78 }, { dx: 0.18, h: 0.64 }, { dx: 0.44, h: 0.44 }
    ];
    shells.forEach(function (shell, i) {
      var x = cx + shell.dx * size;
      var h = shell.h * size;
      ctx.beginPath();
      ctx.moveTo(x - size * 0.16, cy + size * 0.36);
      ctx.quadraticCurveTo(x - size * 0.14, cy + size * 0.36 - h, x + size * 0.1, cy + size * 0.36 - h * 0.92);
      ctx.quadraticCurveTo(x + size * 0.2, cy + size * 0.1, x + size * 0.17, cy + size * 0.36);
      ctx.closePath();
      setFill(ctx, i % 2 ? '#f2eadc' : '#fbf8f0');
      ctx.fill();
      setStroke(ctx, '#cbbfa8', Math.max(1, size * 0.03));
      ctx.stroke();
    });
    ellipse(ctx, cx, cy + size * 0.56, size * 0.58, size * 0.09, 'rgba(74,168,207,0.65)');
  }
  function drawBigBen(ctx, cx, cy, size, time) {
    drawBuildingBlock(ctx, cx - size * 0.3, cy + size * 0.26, size * 0.62, size * 0.48, '#e2d2ae', '#7a6a52');
    rect(ctx, cx + size * 0.24, cy - size * 0.42, size * 0.3, size * 0.92, '#eaddba');
    rect(ctx, cx + size * 0.4, cy - size * 0.42, size * 0.14, size * 0.92, '#d8c69e');
    triangle(ctx, cx + size * 0.39, cy - size * 0.62, size * 0.42, size * 0.44, '#4a5a52');
    circle(ctx, cx + size * 0.39, cy - size * 0.24, size * 0.13, '#fbf8f0');
    ring(ctx, cx + size * 0.39, cy - size * 0.24, size * 0.13, '#8a7552', Math.max(1.2, size * 0.04));
    var hourAngle = num(time) * 0.00002 - Math.PI / 2;
    var minuteAngle = num(time) * 0.00024 - Math.PI / 2;
    line(ctx, cx + size * 0.39, cy - size * 0.24,
      cx + size * 0.39 + Math.cos(hourAngle) * size * 0.07,
      cy - size * 0.24 + Math.sin(hourAngle) * size * 0.07, '#4a3c30', Math.max(1.3, size * 0.04));
    line(ctx, cx + size * 0.39, cy - size * 0.24,
      cx + size * 0.39 + Math.cos(minuteAngle) * size * 0.105,
      cy - size * 0.24 + Math.sin(minuteAngle) * size * 0.105, '#4a3c30', Math.max(1, size * 0.032));
    for (var i = 0; i < 4; i++) {
      rect(ctx, cx + size * 0.33, cy + size * (-0.02 + i * 0.14), size * 0.12, size * 0.09, '#8ac4de');
    }
  }
  function drawGreatLighthouse(ctx, cx, cy, size, time) {
    fillPoly(ctx, [
      { x: cx - size * 0.5, y: cy + size * 0.48 }, { x: cx - size * 0.3, y: cy + size * 0.18 },
      { x: cx + size * 0.34, y: cy + size * 0.18 }, { x: cx + size * 0.54, y: cy + size * 0.48 }
    ], '#8d8578');
    var tiers = ['#e8dcc4', '#c9b18a', '#f2ead8'];
    tiers.forEach(function (color, i) {
      var w = size * (0.44 - i * 0.09);
      var y = cy + size * (0.2 - i * 0.3);
      rect(ctx, cx - w / 2, y - size * 0.3, w, size * 0.3, color);
      rect(ctx, cx - w / 2 - size * 0.03, y - size * 0.34, w + size * 0.06, size * 0.06, shade(color, -0.18));
    });
    circle(ctx, cx, cy - size * 0.78, size * 0.11, '#f8d84a');
    var beam = 0.3 + 0.25 * Math.sin(num(time) * 0.002);
    fillPoly(ctx, [
      { x: cx, y: cy - size * 0.78 }, { x: cx + size * 0.78, y: cy - size * 0.98 },
      { x: cx + size * 0.78, y: cy - size * 0.52 }
    ], 'rgba(248,232,150,' + beam.toFixed(3) + ')');
    fillPoly(ctx, [
      { x: cx, y: cy - size * 0.78 }, { x: cx - size * 0.72, y: cy - size * 0.6 },
      { x: cx - size * 0.72, y: cy - size * 0.92 }
    ], 'rgba(248,232,150,' + (beam * 0.7).toFixed(3) + ')');
    triangle(ctx, cx, cy - size * 0.92, size * 0.3, size * 0.18, '#8a5a34');
  }
  function drawHangingGardens(ctx, cx, cy, size, time) {
    var tiers = 4;
    for (var i = 0; i < tiers; i++) {
      var w = size * (1.14 - i * 0.22);
      var y = cy + size * 0.4 - i * size * 0.22;
      rect(ctx, cx - w / 2, y - size * 0.2, w, size * 0.2, i % 2 ? '#c9a876' : '#d8ba8a');
      ellipse(ctx, cx, y - size * 0.2, w * 0.52, size * 0.07, '#5a9e4d');
      for (var j = 0; j < 5; j++) {
        var x = cx - w * 0.4 + j * w * 0.2;
        curve(ctx, x, y - size * 0.18, x + size * 0.04, y - size * 0.02, x - size * 0.02, y + size * 0.08,
          'rgba(74,158,77,0.85)', Math.max(1.1, size * 0.04));
        circle(ctx, x, y - size * 0.24, size * 0.035, hashPick(['#e86a8a', '#f2c531', '#ffffff'], i, j, 1900));
      }
      for (var a = 0; a < 4; a++) {
        var ax = cx - w * 0.36 + a * w * 0.24;
        ctx.beginPath();
        ctx.arc(ax, y - size * 0.04, size * 0.055, Math.PI, 0);
        setFill(ctx, '#8a6a44');
        ctx.fill();
        rect(ctx, ax - size * 0.055, y - size * 0.04, size * 0.11, size * 0.12, '#8a6a44');
      }
    }
    drawPalm(ctx, cx - size * 0.18, cy - size * 0.42, size * 0.44, 0.16);
    drawPalm(ctx, cx + size * 0.22, cy - size * 0.42, size * 0.4, -0.16);
  }
  function drawGenericWonder(ctx, tile, cx, cy, size, time, era) {
    var palette = eraPalette(era);
    drawDomeBuilding(ctx, cx, cy + size * 0.12, size * 0.8, size * 0.9, palette.wall, palette.accent);
    drawTowerBuilding(ctx, cx - size * 0.52, cy + size * 0.26, size * 0.28, size * 0.66, palette.wall, palette.roof);
    drawTowerBuilding(ctx, cx + size * 0.52, cy + size * 0.26, size * 0.28, size * 0.66, palette.wall, palette.roof);
    var def = dataDef('WONDERS', tile.wonder);
    var icon = defIcon(def, '★');
    text(ctx, icon, cx, cy - size * 0.62, size * 0.4, '#f2c531', 'center', '700');
    var glow = 0.4 + 0.25 * Math.sin(num(time) * 0.0026);
    ring(ctx, cx, cy + size * 0.08, size * 0.66, 'rgba(242,197,49,' + glow.toFixed(3) + ')',
      Math.max(1.2, size * 0.04));
  }
  function drawWonder(ctx, tile, cx, cy, size, time, era) {
    if (!tile.wonder) return;
    var id = normalizeId(tile.wonder);
    shadowEllipse(ctx, cx, cy + size * 0.52, size * 0.66, size * 0.12, 0.18);
    if (id === 'pyramids' || id === 'nubian_pyramid') drawPyramidWonder(ctx, cx, cy, size);
    else if (id === 'stonehenge') drawStonehenge(ctx, cx, cy, size);
    else if (id === 'eiffel_tower') drawEiffelTower(ctx, cx, cy, size, time);
    else if (id === 'statue_of_liberty') drawStatueOfLiberty(ctx, cx, cy, size, time);
    else if (id === 'colosseum') drawColosseum(ctx, cx, cy, size);
    else if (id === 'taj_mahal') drawTajMahal(ctx, cx, cy, size);
    else if (id === 'golden_gate_bridge') drawGoldenGate(ctx, cx, cy, size, time);
    else if (id === 'sydney_opera_house') drawOperaHouse(ctx, cx, cy, size);
    else if (id === 'big_ben') drawBigBen(ctx, cx, cy, size, time);
    else if (id === 'great_lighthouse' || id === 'torre_de_belem') drawGreatLighthouse(ctx, cx, cy, size, time);
    else if (id === 'hanging_gardens') drawHangingGardens(ctx, cx, cy, size, time);
    else if (id === 'great_wall') drawGreatWall(ctx, tile, cx, cy, size);
    else if (id === 'machu_picchu' || id === 'petra' || id === 'chichen_itza') {
      drawMountainPeak(ctx, cx - size * 0.3, cy + size * 0.24, size * 0.5, size * 0.9, false, '#8a9a7a');
      drawPyramidWonder(ctx, cx + size * 0.28, cy + size * 0.08, size * 0.62);
      rect(ctx, cx + size * 0.18, cy - size * 0.34, size * 0.2, size * 0.16, '#c9b18a');
    } else if (id === 'christo_redentor') {
      drawMountainPeak(ctx, cx, cy + size * 0.34, size * 0.6, size * 0.8, false, '#7a9a72');
      line(ctx, cx - size * 0.42, cy - size * 0.42, cx + size * 0.42, cy - size * 0.42, '#e8ecf0', Math.max(2.4, size * 0.09));
      line(ctx, cx, cy - size * 0.56, cx, cy - size * 0.05, '#e8ecf0', Math.max(2.6, size * 0.11));
      circle(ctx, cx, cy - size * 0.62, size * 0.09, '#e8ecf0');
    } else if (id === 'panama_canal') {
      drawCanal(ctx, cx, cy, size, districtStyle('canal'), time);
    } else if (id === 'biosphere' || id === 'amundsen_scott') {
      ctx.beginPath();
      ctx.arc(cx, cy + size * 0.34, size * 0.56, Math.PI, 0);
      setFill(ctx, 'rgba(150,215,235,0.75)');
      ctx.fill();
      setStroke(ctx, '#7fc4de', Math.max(1.4, size * 0.045));
      ctx.stroke();
      for (var i = 0; i < 4; i++) {
        var a = Math.PI + i / 3 * Math.PI;
        line(ctx, cx, cy + size * 0.34, cx + Math.cos(a) * size * 0.56,
          cy + size * 0.34 + Math.sin(a) * size * 0.56, 'rgba(255,255,255,0.8)', Math.max(1, size * 0.035));
      }
      drawRoundTree(ctx, cx - size * 0.2, cy + size * 0.32, size * 0.44, '#3d8a4d');
      drawRoundTree(ctx, cx + size * 0.22, cy + size * 0.34, size * 0.36, '#4a9e5e');
    } else {
      drawGenericWonder(ctx, tile, cx, cy, size, time, era);
    }
    if (size > 34) {
      star(ctx, cx + size * 0.58, cy - size * 0.58, size * 0.11, size * 0.045, '#f2c531');
    }
    if (tile.pillaged) drawPillagedMark(ctx, cx, cy, size, time);
  }
  civ.drawWonder = drawWonder;

  var NATURAL_WONDER_LABELS = {
    mount_everest: '聖母峰', mount_kilimanjaro: '吉力馬札羅山', matterhorn: '馬特洪峰',
    grand_canyon: '大峽谷', great_barrier_reef: '大堡礁', dead_sea: '死海',
    crater_lake: '火口湖', galapagos_islands: '加拉巴哥群島', ha_long_bay: '下龍灣',
    ik_kil: '伊克基爾天坑', lake_retba: '玫瑰湖', mato_tipila: '魔鬼塔',
    mount_roraima: '羅賴馬山', pamukkale: '棉花堡', pantanal: '潘塔納爾濕地',
    piopiotahi: '米爾福德峽灣', sahara_el_beyda: '白沙漠', tsingy_de_bemaraha: '貝馬拉哈石林',
    ubsunur_hollow: '烏布蘇盆地', yellowstone: '黃石公園', yosemite: '優勝美地',
    zhangye_danxia: '張掖丹霞', chocolate_hills: '巧克力山', fountain_of_youth: '青春之泉',
    el_dorado: '黃金國', bermuda_triangle: '百慕達三角', eye_of_the_sahara: '撒哈拉之眼',
    giant_s_causeway: '巨人堤道', gobustan: '戈布斯坦', lysefjord: '呂瑟峽灣',
    mount_vesuvius: '維蘇威火山', ngorongoro: '恩戈羅恩戈羅', torres_del_paine: '百內塔',
    eyjafjallajokull: '艾雅法拉火山', delicate_arch: '精緻拱門', cliffs_of_dover: '多佛白崖'
  };
  civ.naturalWonderLabel = function (id) {
    var def = dataDef('NATURAL_WONDERS', id);
    if (def) return defLabel(def, normalizeId(id));
    return NATURAL_WONDER_LABELS[normalizeId(id)] || normalizeId(id);
  };
  function drawNaturalWonder(ctx, tile, cx, cy, size, time) {
    if (!tile.naturalWonder) return;
    var id = normalizeId(tile.naturalWonder);
    var glow = 0.35 + 0.2 * Math.sin(num(time) * 0.002 + tile.q);
    ring(ctx, cx, cy, size * 0.82, 'rgba(127,232,216,' + glow.toFixed(3) + ')',
      Math.max(1.4, size * 0.045));
    if (id.indexOf('mount') >= 0 || id === 'matterhorn' || id === 'mato_tipila' ||
        id === 'torres_del_paine' || id === 'yosemite') {
      drawMountains(ctx, tile, cx, cy, size * 1.08);
    } else if (id.indexOf('reef') >= 0 || id === 'ha_long_bay' || id === 'galapagos_islands') {
      drawReef(ctx, tile, cx, cy, size * 1.1, time);
      drawMountainPeak(ctx, cx - size * 0.44, cy + size * 0.3, size * 0.3, size * 0.52, false, '#7a9a72');
      drawMountainPeak(ctx, cx + size * 0.46, cy + size * 0.34, size * 0.26, size * 0.44, false, '#6a8a62');
    } else if (id === 'grand_canyon' || id === 'zhangye_danxia' || id === 'tsingy_de_bemaraha') {
      var strata = ['#c97b4a', '#e0a05a', '#b45a3a', '#d88a52', '#9e4a34'];
      strata.forEach(function (color, i) {
        var y = cy - size * 0.36 + i * size * 0.18;
        fillPoly(ctx, [
          { x: cx - size * 0.68, y: y + size * 0.16 }, { x: cx - size * 0.4, y: y },
          { x: cx - size * 0.08, y: y + size * 0.1 }, { x: cx + size * 0.22, y: y - size * 0.02 },
          { x: cx + size * 0.68, y: y + size * 0.14 }, { x: cx + size * 0.68, y: y + size * 0.2 },
          { x: cx - size * 0.68, y: y + size * 0.2 }
        ], color);
      });
      polyline(ctx, [
        { x: cx - size * 0.5, y: cy + size * 0.5 }, { x: cx - size * 0.12, y: cy + size * 0.32 },
        { x: cx + size * 0.2, y: cy + size * 0.46 }, { x: cx + size * 0.54, y: cy + size * 0.3 }
      ], '#4aa8cf', Math.max(2, size * 0.08));
    } else if (id === 'yellowstone' || id.indexOf('vesuvius') >= 0 || id.indexOf('eyjafjalla') >= 0) {
      drawVolcano(ctx, tile, cx, cy, size, time);
      drawGeothermal(ctx, tile, cx, cy + size * 0.34, size * 0.7, time);
    } else if (id === 'dead_sea' || id === 'lake_retba' || id === 'crater_lake' || id === 'ik_kil') {
      ellipse(ctx, cx, cy + size * 0.12, size * 0.62, size * 0.4,
        id === 'lake_retba' ? '#e88ab8' : '#3fa8c9');
      ellipse(ctx, cx - size * 0.14, cy, size * 0.36, size * 0.2,
        id === 'lake_retba' ? '#f4b3cc' : '#69c4de');
      drawMountainPeak(ctx, cx - size * 0.52, cy - size * 0.08, size * 0.3, size * 0.56, false, '#a89a84');
      drawMountainPeak(ctx, cx + size * 0.54, cy - size * 0.04, size * 0.28, size * 0.5, false, '#96876e');
      if (id === 'dead_sea') {
        ellipse(ctx, cx + size * 0.18, cy + size * 0.16, size * 0.16, size * 0.06, '#f2c9a8');
        circle(ctx, cx + size * 0.34, cy + size * 0.1, size * 0.06, '#e8b898');
      }
    } else if (id === 'pantanal' || id === 'chocolate_hills') {
      drawMarsh(ctx, tile, cx, cy, size, time);
      drawRoundTree(ctx, cx - size * 0.42, cy + size * 0.3, size * 0.58, '#2f7a4d');
      drawRoundTree(ctx, cx + size * 0.44, cy + size * 0.26, size * 0.5, '#3d9e62');
    } else if (id === 'pamukkale') {
      for (var i = 0; i < 4; i++) {
        var w = size * (1.16 - i * 0.2);
        var y = cy + size * 0.42 - i * size * 0.22;
        ellipse(ctx, cx, y, w * 0.52, size * 0.13, '#fbf8f0');
        ellipse(ctx, cx, y - size * 0.04, w * 0.42, size * 0.085, '#a8dcEA'.toLowerCase());
      }
    } else if (id === 'delicate_arch' || id === 'giant_s_causeway' || id === 'cliffs_of_dover') {
      drawCliffs(ctx, tile, cx, cy, size);
      ctx.beginPath();
      ctx.arc(cx, cy + size * 0.18, size * 0.4, Math.PI, 0);
      setStroke(ctx, '#c97b4a', Math.max(3, size * 0.13));
      ctx.stroke();
    } else {
      drawMountains(ctx, tile, cx, cy - size * 0.08, size * 0.9);
      drawForest(ctx, tile, cx, cy + size * 0.3, size * 0.72, false);
      var def = dataDef('NATURAL_WONDERS', id);
      var icon = defIcon(def, '✦');
      text(ctx, icon, cx, cy - size * 0.62, size * 0.36, '#7fe8d8', 'center', '700');
    }
    star(ctx, cx, cy - size * 0.78, size * 0.1, size * 0.04, '#7fe8d8', 4);
  }
  civ.drawNaturalWonder = drawNaturalWonder;

  /* ================= 單位 ================= */
  var UNIT_CLASS_STYLE = {
    melee:    { label: '近戰單位', color: '#d64541', icon: '⚔' },
    anti_cavalry:{ label: '反騎兵單位', color: '#c9862f', icon: '♟' },
    ranged:   { label: '遠程單位', color: '#e08a3a', icon: '🏹' },
    siege:    { label: '攻城單位', color: '#8a6a52', icon: '💣' },
    light_cavalry:{ label: '輕騎兵', color: '#b87a3a', icon: '♞' },
    heavy_cavalry:{ label: '重騎兵', color: '#9e5a3a', icon: '♞' },
    cavalry:  { label: '騎兵', color: '#a86a42', icon: '♞' },
    recon:    { label: '偵察單位', color: '#5a9e6a', icon: '👁' },
    naval_melee:{ label: '海軍近戰', color: '#2a6e9e', icon: '⚓' },
    naval_ranged:{ label: '海軍遠程', color: '#3a8ab0', icon: '⚓' },
    naval_raider:{ label: '海軍劫掠者', color: '#2a5a7a', icon: '☠' },
    naval:    { label: '海軍單位', color: '#2e7fb8', icon: '⛵' },
    air_fighter:{ label: '戰鬥機', color: '#6a8ab8', icon: '✈' },
    air_bomber:{ label: '轟炸機', color: '#5a6a8a', icon: '✈' },
    air:      { label: '空軍單位', color: '#7a9ec9', icon: '✈' },
    civilian: { label: '平民單位', color: '#c9a441', icon: '⌂' },
    religious:{ label: '宗教單位', color: '#e8dcc4', icon: '✦' },
    support:  { label: '支援單位', color: '#8a9a6a', icon: '✚' },
    great_person:{ label: '偉人', color: '#d9b84a', icon: '★' },
    trader:   { label: '貿易單位', color: '#c9862f', icon: '◉' },
    spy:      { label: '間諜', color: '#4a4e66', icon: '🕵' }
  };
  var UNIT_LABELS = {
    settler: '拓荒者', builder: '建造者', warrior: '勇士', slinger: '投石兵',
    scout: '偵察兵', archer: '弓箭手', spearman: '槍兵', swordsman: '劍士',
    horseman: '騎手', chariot: '戰車', catapult: '投石機', galley: '槳帆船',
    quadrireme: '四列槳戰船', trader: '商人', missionary: '傳教士', apostle: '使徒',
    guru: '導師', inquisitor: '審判官', knight: '騎士', crossbowman: '弩手',
    pikeman: '長槍兵', trebuchet: '投石車', caravel: '卡拉維爾帆船', frigate: '巡防艦',
    privateer: '私掠船', musketman: '火槍手', cavalry: '騎兵', bombard: '射石炮',
    field_cannon: '野戰炮', rifleman: '步槍兵', infantry: '步兵', tank: '坦克',
    artillery: '火炮', fighter: '戰鬥機', bomber: '轟炸機', submarine: '潛艇',
    battleship: '戰艦', destroyer: '驅逐艦', aircraft_carrier: '航空母艦',
    mechanized_infantry: '機械化步兵', modern_armor: '現代裝甲', jet_fighter: '噴射戰鬥機',
    jet_bomber: '噴射轟炸機', helicopter: '直升機', rocket_artillery: '火箭炮',
    drone: '無人機', giant_death_robot: '巨型死亡機器人', medic: '醫護兵',
    military_engineer: '軍事工程師', spy: '間諜', great_general: '大將軍',
    great_admiral: '海軍上將', great_scientist: '大科學家', great_writer: '大作家',
    great_artist: '大藝術家', great_musician: '大音樂家', great_merchant: '大商人',
    great_engineer: '大工程師', great_prophet: '大先知', naturalist: '自然學家',
    rock_band: '搖滾樂團', archaeologist: '考古學家', admiral: '海軍上將',
    battering_ram: '攻城槌', siege_tower: '攻城塔', observation_balloon: '觀測氣球',
    anti_aircraft: '防空炮', machine_gun: '機槍兵', at_crew: '反坦克組',
    spec_ops: '特種部隊', ranger: '遊俠', skirmisher: '散兵', courser: '輕騎兵',
    cuirassier: '胸甲騎兵', lancer: '槍騎兵', man_at_arms: '重裝步兵',
    line_infantry: '線列步兵', ironclad: '鐵甲艦', nuclear_submarine: '核潛艇',
    missile_cruiser: '飛彈巡洋艦', sam: '地對空飛彈', supply_convoy: '補給車隊'
  };
  function unitClass(unit) {
    if (!unit) return 'melee';
    var def = dataDef('UNITS', unit.type);
    var raw = normalizeId(unit.unitClass || unit.class || (def && (def.unitClass || def.class || def.domain)) || '');
    if (UNIT_CLASS_STYLE[raw]) return raw;
    var type = normalizeId(unit.type);
    if (/settler|builder|naturalist|archaeologist/.test(type)) return 'civilian';
    if (/missionary|apostle|guru|inquisitor|prophet/.test(type)) return 'religious';
    if (/trader|merchant/.test(type)) return 'trader';
    if (/spy/.test(type)) return 'spy';
    if (/great_|rock_band/.test(type)) return 'great_person';
    if (/fighter|bomber|jet|helicopter|drone/.test(type)) return type.indexOf('bomber') >= 0 ? 'air_bomber' : 'air_fighter';
    if (/galley|caravel|frigate|privateer|submarine|battleship|destroyer|carrier|ironclad|cruiser|quadrireme/.test(type)) {
      return /frigate|battleship|cruiser|quadrireme/.test(type) ? 'naval_ranged' : 'naval_melee';
    }
    if (/catapult|trebuchet|bombard|cannon|artillery|siege|ram/.test(type)) return 'siege';
    if (/archer|crossbow|slinger|machine_gun|skirmisher|ranger/.test(type)) return 'ranged';
    if (/spear|pike|at_crew|anti/.test(type)) return 'anti_cavalry';
    if (/horse|knight|cavalry|courser|cuirassier|lancer|chariot|tank|armor/.test(type)) return 'cavalry';
    if (/scout|recon/.test(type)) return 'recon';
    if (/medic|engineer|balloon|convoy|support/.test(type)) return 'support';
    return 'melee';
  }
  civ.unitClass = unitClass;
  civ.unitLabel = function (unitOrType) {
    var type = unitOrType && typeof unitOrType === 'object' ? unitOrType.type : unitOrType;
    var def = dataDef('UNITS', type);
    if (def) return defLabel(def, normalizeId(type));
    return UNIT_LABELS[normalizeId(type)] || normalizeId(type);
  };
  civ.unitIcon = function (unit) {
    var def = unit ? dataDef('UNITS', unit.type) : null;
    if (def) {
      var icon = defIcon(def, '');
      if (icon) return icon;
    }
    return UNIT_CLASS_STYLE[unitClass(unit)].icon;
  };

  function drawSwordGlyph(ctx, x, y, s, color) {
    polyline(ctx, [
      { x: x - s * 0.34, y: y + s * 0.34 }, { x: x + s * 0.3, y: y - s * 0.3 }
    ], color, Math.max(1.8, s * 0.13));
    fillPoly(ctx, [
      { x: x + s * 0.24, y: y - s * 0.42 }, { x: x + s * 0.44, y: y - s * 0.44 },
      { x: x + s * 0.42, y: y - s * 0.22 }
    ], color);
    line(ctx, x - s * 0.18, y + s * 0.04, x + s * 0.04, y + s * 0.26, '#c9a441', Math.max(1.6, s * 0.11));
    line(ctx, x - s * 0.3, y + s * 0.3, x - s * 0.42, y + s * 0.42, '#7a5230', Math.max(1.8, s * 0.13));
    circle(ctx, x - s * 0.45, y + s * 0.45, s * 0.07, '#c9a441');
  }
  function drawBowGlyph(ctx, x, y, s, color) {
    ctx.beginPath();
    ctx.arc(x - s * 0.08, y, s * 0.44, -Math.PI * 0.62, Math.PI * 0.62);
    setStroke(ctx, color, Math.max(1.8, s * 0.11));
    ctx.stroke();
    var topX = x - s * 0.08 + Math.cos(-Math.PI * 0.62) * s * 0.44;
    var topY = y + Math.sin(-Math.PI * 0.62) * s * 0.44;
    var botY = y + Math.sin(Math.PI * 0.62) * s * 0.44;
    polyline(ctx, [
      { x: topX, y: topY }, { x: x - s * 0.24, y: y }, { x: topX, y: botY }
    ], 'rgba(240,240,240,0.9)', Math.max(1, s * 0.045));
    line(ctx, x - s * 0.24, y, x + s * 0.42, y, '#d8c8a8', Math.max(1.4, s * 0.07));
    fillPoly(ctx, [
      { x: x + s * 0.42, y: y }, { x: x + s * 0.28, y: y - s * 0.1 },
      { x: x + s * 0.3, y: y }, { x: x + s * 0.28, y: y + s * 0.1 }
    ], '#d6dbe2');
    fillPoly(ctx, [
      { x: x - s * 0.24, y: y }, { x: x - s * 0.38, y: y - s * 0.13 },
      { x: x - s * 0.32, y: y }, { x: x - s * 0.38, y: y + s * 0.13 }
    ], '#d64541');
  }
  function drawSpearGlyph(ctx, x, y, s, color) {
    line(ctx, x - s * 0.36, y + s * 0.44, x + s * 0.28, y - s * 0.28, '#8a6a44', Math.max(1.8, s * 0.11));
    fillPoly(ctx, [
      { x: x + s * 0.22, y: y - s * 0.2 }, { x: x + s * 0.48, y: y - s * 0.48 },
      { x: x + s * 0.36, y: y - s * 0.12 }
    ], color);
    fillPoly(ctx, [
      { x: x - s * 0.42, y: y - s * 0.02 }, { x: x - s * 0.08, y: y - s * 0.36 },
      { x: x + s * 0.12, y: y - s * 0.08 }, { x: x + s * 0.1, y: y + s * 0.34 },
      { x: x - s * 0.16, y: y + s * 0.48 }, { x: x - s * 0.42, y: y + s * 0.34 }
    ], shade(color, -0.08));
    line(ctx, x - s * 0.16, y - s * 0.28, x - s * 0.16, y + s * 0.4, 'rgba(255,255,255,0.55)', Math.max(1.2, s * 0.06));
  }
  function drawCannonGlyph(ctx, x, y, s, color) {
    circle(ctx, x - s * 0.18, y + s * 0.3, s * 0.2, '#6a5230');
    ring(ctx, x - s * 0.18, y + s * 0.3, s * 0.2, '#4a3826', Math.max(1.4, s * 0.07));
    circle(ctx, x + s * 0.22, y + s * 0.34, s * 0.15, '#6a5230');
    polyline(ctx, [
      { x: x - s * 0.3, y: y + s * 0.22 }, { x: x + s * 0.3, y: y - s * 0.2 }
    ], color, Math.max(3, s * 0.24));
    circle(ctx, x + s * 0.34, y - s * 0.24, s * 0.11, shade(color, -0.25));
    circle(ctx, x + s * 0.34, y - s * 0.24, s * 0.055, '#1d2430');
    circle(ctx, x - s * 0.36, y + s * 0.06, s * 0.13, '#2c3038');
    circle(ctx, x - s * 0.4, y + s * 0.02, s * 0.04, 'rgba(255,255,255,0.6)');
  }
  function drawShipGlyph(ctx, x, y, s, color, time) {
    var bob = Math.sin(num(time) * 0.0024 + x * 0.05) * s * 0.04;
    fillPoly(ctx, [
      { x: x - s * 0.48, y: y + s * 0.14 + bob }, { x: x + s * 0.48, y: y + s * 0.14 + bob },
      { x: x + s * 0.32, y: y + s * 0.4 + bob }, { x: x - s * 0.32, y: y + s * 0.4 + bob }
    ], shade(color, -0.2));
    rect(ctx, x - s * 0.48, y + s * 0.07 + bob, s * 0.96, s * 0.09, color);
    line(ctx, x, y + s * 0.08 + bob, x, y - s * 0.56 + bob, '#6a5230', Math.max(1.6, s * 0.08));
    fillPoly(ctx, [
      { x: x + s * 0.04, y: y - s * 0.54 + bob }, { x: x + s * 0.04, y: y + s * 0.02 + bob },
      { x: x + s * 0.4, y: y + s * 0.02 + bob }
    ], '#f4f0e6');
    fillPoly(ctx, [
      { x: x - s * 0.04, y: y - s * 0.44 + bob }, { x: x - s * 0.04, y: y + s * 0.02 + bob },
      { x: x - s * 0.32, y: y + s * 0.02 + bob }
    ], '#e8dcc4');
    triangle(ctx, x + s * 0.1, y - s * 0.6 + bob, s * 0.2, s * 0.12, color);
    curve(ctx, x - s * 0.52, y + s * 0.5, x, y + s * 0.4, x + s * 0.52, y + s * 0.5,
      'rgba(255,255,255,0.75)', Math.max(1.2, s * 0.06));
  }
  function drawSettlerGlyph(ctx, x, y, s, color) {
    circle(ctx, x - s * 0.2, y + s * 0.34, s * 0.15, '#6a5230');
    circle(ctx, x + s * 0.24, y + s * 0.34, s * 0.15, '#6a5230');
    rect(ctx, x - s * 0.42, y - s * 0.02, s * 0.84, s * 0.26, '#a8744a');
    ctx.beginPath();
    ctx.arc(x, y - s * 0.02, s * 0.42, Math.PI, 0);
    setFill(ctx, '#f0e6d2');
    ctx.fill();
    for (var i = -1; i <= 1; i++) {
      curve(ctx, x + i * s * 0.24, y - s * 0.42, x + i * s * 0.3, y - s * 0.2, x + i * s * 0.24, y - s * 0.02,
        'rgba(180,160,125,0.8)', Math.max(1, s * 0.045));
    }
    line(ctx, x + s * 0.42, y + s * 0.12, x + s * 0.62, y + s * 0.24, '#7a5a3a', Math.max(1.4, s * 0.07));
    drawHorseIcon(ctx, x + s * 0.52, y + s * 0.16, s * 0.42, '#8a6238');
  }
  function drawBuilderGlyph(ctx, x, y, s, color) {
    circle(ctx, x, y - s * 0.34, s * 0.17, '#e8b898');
    ctx.beginPath();
    ctx.arc(x, y - s * 0.38, s * 0.2, Math.PI, 0);
    setFill(ctx, '#f2c531');
    ctx.fill();
    rect(ctx, x - s * 0.24, y - s * 0.4, s * 0.48, s * 0.07, '#e0aa24');
    fillPoly(ctx, [
      { x: x - s * 0.2, y: y + s * 0.46 }, { x: x - s * 0.14, y: y - s * 0.14 },
      { x: x + s * 0.14, y: y - s * 0.14 }, { x: x + s * 0.2, y: y + s * 0.46 }
    ], color);
    rect(ctx, x - s * 0.14, y + s * 0.08, s * 0.28, s * 0.08, '#5a4636');
    line(ctx, x + s * 0.14, y - s * 0.06, x + s * 0.42, y - s * 0.3, '#e8b898', Math.max(1.8, s * 0.11));
    line(ctx, x + s * 0.36, y - s * 0.42, x + s * 0.5, y - s * 0.18, '#8a6a44', Math.max(1.6, s * 0.09));
    rect(ctx, x + s * 0.28, y - s * 0.52, s * 0.3, s * 0.14, '#8a929c');
  }
  function drawReligiousGlyph(ctx, x, y, s, color, time) {
    fillPoly(ctx, [
      { x: x - s * 0.24, y: y + s * 0.48 }, { x: x - s * 0.12, y: y - s * 0.18 },
      { x: x + s * 0.12, y: y - s * 0.18 }, { x: x + s * 0.24, y: y + s * 0.48 }
    ], '#f4f0e6');
    rect(ctx, x - s * 0.14, y + s * 0.06, s * 0.28, s * 0.08, '#c9a441');
    circle(ctx, x, y - s * 0.34, s * 0.16, '#e8b898');
    ring(ctx, x, y - s * 0.42, s * 0.24, 'rgba(248,216,106,0.9)', Math.max(1.4, s * 0.07));
    line(ctx, x + s * 0.28, y + s * 0.44, x + s * 0.28, y - s * 0.48, '#a8843e', Math.max(1.6, s * 0.08));
    star(ctx, x + s * 0.28, y - s * 0.56, s * 0.14, s * 0.055, '#f8d86a', 4);
    var glow = 0.35 + 0.25 * Math.sin(num(time) * 0.003);
    circle(ctx, x, y - s * 0.1, s * 0.52, 'rgba(248,232,170,' + glow.toFixed(3) + ')');
  }
  function drawTankGlyph(ctx, x, y, s, color) {
    roundRect(ctx, x - s * 0.52, y + s * 0.08, s * 1.04, s * 0.34, s * 0.16, shade(color, -0.18));
    for (var i = 0; i < 5; i++) {
      circle(ctx, x - s * 0.38 + i * s * 0.19, y + s * 0.25, s * 0.075, '#3a4038');
    }
    fillPoly(ctx, [
      { x: x - s * 0.34, y: y + s * 0.1 }, { x: x - s * 0.18, y: y - s * 0.16 },
      { x: x + s * 0.26, y: y - s * 0.16 }, { x: x + s * 0.4, y: y + s * 0.1 }
    ], color);
    roundRect(ctx, x - s * 0.16, y - s * 0.34, s * 0.42, s * 0.22, s * 0.08, shade(color, 0.08));
    line(ctx, x + s * 0.22, y - s * 0.26, x + s * 0.66, y - s * 0.34, shade(color, -0.25), Math.max(2.2, s * 0.13));
    circle(ctx, x - s * 0.02, y - s * 0.4, s * 0.08, shade(color, -0.1));
    star(ctx, x + s * 0.02, y - s * 0.02, s * 0.09, s * 0.04, '#f2e6b8');
  }
  function drawUnitGlyph(ctx, unit, x, y, s, color, time) {
    var type = normalizeId(unit && unit.type);
    var cls = unitClass(unit);
    var def = dataDef('UNITS', type);
    var icon = def ? defIcon(def, '') : '';
    if (type === 'settler') drawSettlerGlyph(ctx, x, y, s, color);
    else if (type === 'builder' || type === 'military_engineer') drawBuilderGlyph(ctx, x, y, s, color);
    else if (cls === 'religious') drawReligiousGlyph(ctx, x, y, s, color, time);
    else if (/tank|armor|robot/.test(type)) drawTankGlyph(ctx, x, y, s, '#6a7a52');
    else if (cls === 'air_fighter' || cls === 'air_bomber' || cls === 'air') {
      drawPlaneGlyph(ctx, x, y, s * 1.05, '#e8eef4', -0.35);
    } else if (cls.indexOf('naval') === 0) drawShipGlyph(ctx, x, y, s, color, time);
    else if (cls === 'siege') drawCannonGlyph(ctx, x, y, s, '#5a5e66');
    else if (cls === 'ranged') drawBowGlyph(ctx, x, y, s, '#8a5a34');
    else if (cls === 'anti_cavalry') drawSpearGlyph(ctx, x, y, s, '#d6dbe2');
    else if (cls === 'cavalry' || cls === 'light_cavalry' || cls === 'heavy_cavalry') {
      drawHorseIcon(ctx, x - s * 0.05, y + s * 0.05, s * 0.92, '#a86a42');
      drawSwordGlyph(ctx, x + s * 0.3, y - s * 0.34, s * 0.55, '#e8eef4');
    } else if (cls === 'recon') {
      circle(ctx, x, y - s * 0.3, s * 0.16, '#e8b898');
      fillPoly(ctx, [
        { x: x - s * 0.2, y: y + s * 0.48 }, { x: x - s * 0.12, y: y - s * 0.12 },
        { x: x + s * 0.14, y: y - s * 0.12 }, { x: x + s * 0.24, y: y + s * 0.48 }
      ], '#5a7a4a');
      line(ctx, x + s * 0.12, y - s * 0.04, x + s * 0.44, y - s * 0.3, '#e8b898', Math.max(1.6, s * 0.1));
      rect(ctx, x + s * 0.34, y - s * 0.42, s * 0.24, s * 0.13, '#4a4e56');
      circle(ctx, x + s * 0.56, y - s * 0.36, s * 0.055, '#37b6c9');
    } else if (cls === 'support') {
      roundRect(ctx, x - s * 0.4, y - s * 0.34, s * 0.8, s * 0.72, s * 0.12, '#f4f0e6');
      rect(ctx, x - s * 0.09, y - s * 0.24, s * 0.18, s * 0.52, '#d64541');
      rect(ctx, x - s * 0.26, y - s * 0.07, s * 0.52, s * 0.18, '#d64541');
    } else if (cls === 'trader') {
      drawCamelGlyph(ctx, x, y, s);
    } else if (cls === 'great_person') {
      circle(ctx, x, y - s * 0.32, s * 0.17, '#e8b898');
      fillPoly(ctx, [
        { x: x - s * 0.24, y: y + s * 0.48 }, { x: x - s * 0.13, y: y - s * 0.12 },
        { x: x + s * 0.13, y: y - s * 0.12 }, { x: x + s * 0.24, y: y + s * 0.48 }
      ], '#7a4a8a');
      star(ctx, x, y - s * 0.62, s * 0.16, s * 0.065, '#f2c531');
      rect(ctx, x + s * 0.18, y - s * 0.02, s * 0.26, s * 0.34, '#f4ead2');
      line(ctx, x + s * 0.23, y + s * 0.08, x + s * 0.39, y + s * 0.08, '#a89a7a', Math.max(1, s * 0.04));
      line(ctx, x + s * 0.23, y + s * 0.18, x + s * 0.39, y + s * 0.18, '#a89a7a', Math.max(1, s * 0.04));
    } else if (cls === 'civilian') {
      drawBuilderGlyph(ctx, x, y, s, color);
    } else if (icon && icon.length <= 2 && /[^\x00-\x7F]/.test(icon)) {
      text(ctx, icon, x, y, s * 0.95, '#ffffff');
    } else {
      drawSwordGlyph(ctx, x, y, s, '#e8eef4');
      fillPoly(ctx, [
        { x: x - s * 0.46, y: y - s * 0.3 }, { x: x - s * 0.18, y: y - s * 0.42 },
        { x: x - s * 0.08, y: y - s * 0.18 }, { x: x - s * 0.14, y: y + s * 0.3 },
        { x: x - s * 0.3, y: y + s * 0.46 }, { x: x - s * 0.46, y: y + s * 0.28 }
      ], color);
      star(ctx, x - s * 0.27, y - s * 0.02, s * 0.1, s * 0.045, '#f2e6b8');
    }
  }
  function drawCamelGlyph(ctx, x, y, s) {
    var color = '#c9a06a';
    ellipse(ctx, x - s * 0.04, y, s * 0.42, s * 0.24, color);
    circle(ctx, x - s * 0.14, y - s * 0.24, s * 0.16, color);
    circle(ctx, x + s * 0.14, y - s * 0.22, s * 0.14, shade(color, -0.06));
    rect(ctx, x - s * 0.2, y - s * 0.44, s * 0.34, s * 0.18, '#b45a8a');
    polyline(ctx, [
      { x: x + s * 0.3, y: y - s * 0.08 }, { x: x + s * 0.46, y: y - s * 0.42 },
      { x: x + s * 0.62, y: y - s * 0.36 }
    ], color, Math.max(1.8, s * 0.13));
    ellipse(ctx, x + s * 0.56, y - s * 0.36, s * 0.15, s * 0.09, shade(color, 0.06), 0.4);
    [-0.32, -0.1, 0.2, 0.34].forEach(function (dx) {
      line(ctx, x + dx * s, y + s * 0.18, x + dx * s, y + s * 0.52, shade(color, -0.18), Math.max(1.2, s * 0.07));
    });
    circle(ctx, x - s * 0.44, y - s * 0.3, s * 0.11, '#f2c531');
    ring(ctx, x - s * 0.44, y - s * 0.3, s * 0.11, '#b8862f', Math.max(1, s * 0.04));
  }
  civ.drawUnitGlyph = drawUnitGlyph;

  function unitMaxHp(unit) {
    var def = dataDef('UNITS', unit && unit.type);
    return num(unit && (unit.maxHp || unit.hpMax), num(def && def.hp, 100)) || 100;
  }
  function unitMaxMoves(unit) {
    var def = dataDef('UNITS', unit && unit.type);
    return num(unit && (unit.maxMoves || unit.movesMax), num(def && (def.moves || def.movement), 2)) || 2;
  }
  function drawHpBar(ctx, x, y, w, hp, maxHp) {
    var ratio = clamp(num(hp, maxHp) / Math.max(1, maxHp), 0, 1);
    roundRect(ctx, x - w / 2, y, w, Math.max(3, w * 0.11), w * 0.05, 'rgba(20,26,34,0.72)');
    var color = ratio > 0.55 ? '#5ac95a' : ratio > 0.28 ? '#f2c531' : '#e84a3a';
    if (ratio > 0) {
      roundRect(ctx, x - w / 2 + 1, y + 1, Math.max(2, (w - 2) * ratio),
        Math.max(2, w * 0.11 - 2), w * 0.04, color);
    }
    return ratio;
  }
  function drawUnit(ctx, game, unit, cx, cy, size, opts) {
    opts = opts || {};
    var ownerColor = civ.playerColor(game, unit.owner);
    var cls = unitClass(unit);
    var radius = size * (opts.strategic ? 0.42 : 0.36);
    var bob = cls.indexOf('air') === 0 ? Math.sin(num(opts.time) * 0.003 + num(unit.id)) * size * 0.04 : 0;
    var y = cy + bob;
    shadowEllipse(ctx, cx, cy + radius * 0.92, radius * 0.85, radius * 0.24, 0.28);
    if (opts.selected) {
      var pulse = 0.5 + 0.5 * Math.sin(num(opts.time) * 0.006);
      ring(ctx, cx, y, radius * (1.28 + pulse * 0.14),
        'rgba(255,255,255,' + (0.65 + pulse * 0.35).toFixed(3) + ')',
        Math.max(1.8, size * 0.055));
      ring(ctx, cx, y, radius * 1.16, withAlpha(ownerColor, 0.9), Math.max(1.4, size * 0.04));
      for (var i = 0; i < 4; i++) {
        var a = num(opts.time) * 0.0016 + i * Math.PI / 2;
        circle(ctx, cx + Math.cos(a) * radius * 1.34, y + Math.sin(a) * radius * 1.34,
          Math.max(1.4, size * 0.04), '#ffffff');
      }
    }
    if (unit.embarked) {
      fillPoly(ctx, [
        { x: cx - radius * 1.05, y: cy + radius * 0.62 },
        { x: cx + radius * 1.05, y: cy + radius * 0.62 },
        { x: cx + radius * 0.72, y: cy + radius * 1.02 },
        { x: cx - radius * 0.72, y: cy + radius * 1.02 }
      ], '#8a5a34');
      curve(ctx, cx - radius * 1.1, cy + radius * 1.08, cx, cy + radius * 0.92,
        cx + radius * 1.1, cy + radius * 1.08, 'rgba(255,255,255,0.8)', Math.max(1.2, size * 0.04));
    }
    circle(ctx, cx, y, radius, ownerColor);
    circle(ctx, cx - radius * 0.28, y - radius * 0.32, radius * 0.52, withAlpha(shade(ownerColor, 0.28), 0.55));
    ring(ctx, cx, y, radius, shade(ownerColor, -0.32), Math.max(1.6, size * 0.05));
    ring(ctx, cx, y, radius * 0.86, 'rgba(255,255,255,0.5)', Math.max(1, size * 0.028));
    drawUnitGlyph(ctx, unit, cx, y + radius * 0.04, radius * 1.28, ownerColor, opts.time);
    var maxHp = unitMaxHp(unit);
    var hp = unit.hp == null ? maxHp : unit.hp;
    if (hp < maxHp || opts.alwaysHp) {
      drawHpBar(ctx, cx, y + radius * 1.08, radius * 1.7, hp, maxHp);
    }
    var maxMoves = unitMaxMoves(unit);
    var moves = unit.moves == null ? maxMoves : unit.moves;
    if (size > 24 && maxMoves > 0 && maxMoves <= 8) {
      var pipR = Math.max(1.6, size * 0.045);
      var totalW = maxMoves * pipR * 2.5;
      for (var p = 0; p < maxMoves; p++) {
        var px = cx - totalW / 2 + pipR + p * pipR * 2.5;
        var py = y - radius * 1.18;
        circle(ctx, px, py, pipR, p < moves ? '#7fe8a8' : 'rgba(40,48,58,0.65)');
        ring(ctx, px, py, pipR, 'rgba(255,255,255,0.7)', 1);
      }
    }
    if (unit.fortified || unit.fortify) {
      var sx = cx + radius * 0.86;
      var sy = y - radius * 0.72;
      fillPoly(ctx, [
        { x: sx - radius * 0.3, y: sy - radius * 0.34 },
        { x: sx + radius * 0.3, y: sy - radius * 0.34 },
        { x: sx + radius * 0.3, y: sy + radius * 0.08 },
        { x: sx, y: sy + radius * 0.42 },
        { x: sx - radius * 0.3, y: sy + radius * 0.08 }
      ], '#8a929c');
      fillPoly(ctx, [
        { x: sx - radius * 0.2, y: sy - radius * 0.24 },
        { x: sx + radius * 0.2, y: sy - radius * 0.24 },
        { x: sx + radius * 0.2, y: sy + radius * 0.04 },
        { x: sx, y: sy + radius * 0.3 },
        { x: sx - radius * 0.2, y: sy + radius * 0.04 }
      ], ownerColor);
      star(ctx, sx, sy - radius * 0.02, radius * 0.14, radius * 0.06, '#ffffff');
    }
    if (unit.sleeping || unit.sleep || unit.alert) {
      text(ctx, unit.alert ? '!' : 'Z', cx - radius * 0.92, y - radius * 0.78,
        size * 0.34, '#ffffff', 'center', '800');
    }
    if (unit.promotions && unit.promotions.length) {
      var stars = Math.min(3, unit.promotions.length);
      for (var st = 0; st < stars; st++) {
        star(ctx, cx - (stars - 1) * radius * 0.22 + st * radius * 0.44,
          y + radius * 1.34, radius * 0.15, radius * 0.065, '#f2c531');
      }
    }
    if (opts.stackCount && opts.stackCount > 1) {
      var bx = cx + radius * 0.92;
      var by = y + radius * 0.78;
      circle(ctx, bx, by, radius * 0.34, '#24303c');
      ring(ctx, bx, by, radius * 0.34, '#ffffff', Math.max(1.1, size * 0.035));
      text(ctx, opts.stackCount, bx, by + 1, radius * 0.52, '#ffffff', 'center', '800');
    }
    if (unit.charges != null && size > 30) {
      text(ctx, '×' + unit.charges, cx - radius * 0.95, y + radius * 0.85,
        size * 0.26, '#ffffff', 'center', '700');
    }
  }
  civ.drawUnit = drawUnit;

  /* ================= 領土邊界 ================= */
  function drawTerritoryBorders(ctx, game, tile, cx, cy, size) {
    if (tile.owner == null) return;
    var color = civ.playerColor(game, tile.owner);
    for (var dir = 0; dir < 6; dir++) {
      var n = civ.hexNeighbor(tile.q, tile.r, dir);
      var nt = getTile(game, n.q, n.r);
      if (nt && nt.owner != null && String(nt.owner) === String(tile.owner)) continue;
      var pts = hexEdgePoints(cx, cy, size, dir);
      var inner = pts.map(function (p) {
        return { x: lerp(p.x, cx, 0.055), y: lerp(p.y, cy, 0.055) };
      });
      polyline(ctx, inner, withAlpha(shade(color, -0.3), 0.9), Math.max(2.2, size * 0.085));
      polyline(ctx, inner, withAlpha(color, 0.95), Math.max(1.5, size * 0.055));
      var mid = edgeMidpoint(cx, cy, size, dir);
      circle(ctx, lerp(mid.x, cx, 0.055), lerp(mid.y, cy, 0.055),
        Math.max(1.2, size * 0.035), withAlpha(shade(color, 0.25), 0.9));
    }
  }
  function drawTerritoryTint(ctx, game, tile, cx, cy, size, alpha) {
    if (tile.owner == null) return;
    fillHex(ctx, cx, cy, size, withAlpha(civ.playerColor(game, tile.owner), alpha == null ? 0.13 : alpha), 0.6);
  }

  /* ================= 城市橫幅 ================= */
  function cityProductionItem(city) {
    if (!city) return null;
    if (city.production) return city.production;
    if (city.currentProduction) return city.currentProduction;
    var queue = city.productionQueue || city.queue;
    if (Array.isArray(queue) && queue.length) return queue[0];
    return null;
  }
  function productionLabel(item) {
    if (!item) return '';
    var id = typeof item === 'object' ? (item.id || item.type || item.building || item.unit || item.district || item.wonder) : item;
    if (!id) return str(item.name || '');
    var def = dataDef('BUILDINGS', id) || dataDef('UNITS', id) ||
      dataDef('DISTRICTS', id) || dataDef('WONDERS', id) || dataDef('PROJECTS', id);
    if (def) return defLabel(def, normalizeId(id));
    return (typeof BUILDING_LABELS !== 'undefined' && BUILDING_LABELS[normalizeId(id)]) ||
      UNIT_LABELS[normalizeId(id)] || WONDER_LABELS[normalizeId(id)] ||
      (DISTRICT_STYLE[normalizeId(id)] ? DISTRICT_STYLE[normalizeId(id)].label : normalizeId(id));
  }
  function productionIcon(item) {
    if (!item) return '';
    var id = typeof item === 'object' ? (item.id || item.type || item.building || item.unit || item.district || item.wonder) : item;
    if (!id) return '⚙';
    var def = dataDef('BUILDINGS', id) || dataDef('UNITS', id) ||
      dataDef('DISTRICTS', id) || dataDef('WONDERS', id) || dataDef('PROJECTS', id);
    if (def) return defIcon(def, '⚙');
    if (UNIT_LABELS[normalizeId(id)]) return UNIT_CLASS_STYLE[unitClass({ type: id })].icon;
    if (DISTRICT_STYLE[normalizeId(id)]) return DISTRICT_STYLE[normalizeId(id)].icon;
    if (WONDER_LABELS[normalizeId(id)]) return '★';
    return '⚙';
  }
  function productionProgress(item) {
    if (!item || typeof item !== 'object') return null;
    var done = num(item.progress != null ? item.progress : item.productionDone);
    var cost = num(item.cost != null ? item.cost : item.productionCost);
    if (cost <= 0) return null;
    return clamp(done / cost, 0, 1);
  }
  var RELIGION_STYLE = {
    buddhism: { label: '佛教', color: '#e89a2f', icon: '☸' },
    christianity: { label: '基督教', color: '#f2e6b8', icon: '✝' },
    catholicism: { label: '天主教', color: '#f2e6b8', icon: '✝' },
    protestantism: { label: '新教', color: '#d8e2ee', icon: '✝' },
    eastern_orthodoxy: { label: '東正教', color: '#c9a441', icon: '☦' },
    islam: { label: '伊斯蘭教', color: '#3d9e6a', icon: '☪' },
    hinduism: { label: '印度教', color: '#e86a3a', icon: 'ॐ' },
    judaism: { label: '猶太教', color: '#6aa8d8', icon: '✡' },
    shinto: { label: '神道教', color: '#e86a8a', icon: '⛩' },
    taoism: { label: '道教', color: '#5ac9b8', icon: '☯' },
    confucianism: { label: '儒教', color: '#c9b86a', icon: '儒' },
    sikhism: { label: '錫克教', color: '#f29a2f', icon: '☬' },
    zoroastrianism: { label: '祆教', color: '#f2c531', icon: '🔥' },
    pantheon: { label: '萬神殿', color: '#b8d8a8', icon: '❀' }
  };
  function religionStyle(id) {
    var key = normalizeId(id);
    var def = dataDef('RELIGIONS', key);
    var base = RELIGION_STYLE[key] || { label: key, color: '#e8dcc4', icon: '✦' };
    return {
      label: def ? defLabel(def, base.label) : base.label,
      color: def ? defColor(def, base.color) : base.color,
      icon: def ? defIcon(def, base.icon) : base.icon
    };
  }
  civ.religionStyle = religionStyle;
  function cityReligion(city) {
    if (!city) return null;
    if (city.religion) return typeof city.religion === 'object' ? city.religion.id : city.religion;
    if (city.majorityReligion) return city.majorityReligion;
    if (city.religiousPressure && typeof city.religiousPressure === 'object') {
      var best = null;
      var bestValue = 0;
      Object.keys(city.religiousPressure).forEach(function (k) {
        if (num(city.religiousPressure[k]) > bestValue) {
          bestValue = num(city.religiousPressure[k]);
          best = k;
        }
      });
      return best;
    }
    return null;
  }
  function drawCityBanner(ctx, game, city, cx, cy, size, opts) {
    opts = opts || {};
    var ownerColor = civ.playerColor(game, city.owner);
    var name = str(city.name || city.nameZh || '未命名城市');
    var pop = city.pop == null ? (city.population || 1) : city.pop;
    var fontSize = clamp(size * 0.34, 10, 19);
    var nameW = textWidth(ctx, name, fontSize, '700');
    var item = cityProductionItem(city);
    var hasProduction = !!item && size > 24;
    var religion = cityReligion(city);
    var bannerW = Math.max(size * 1.5, nameW + fontSize * 2.6);
    var bannerH = fontSize * 1.55;
    var bx = cx - bannerW / 2;
    var by = cy - size * 1.06 - bannerH;
    if (opts.selected) {
      var pulse = 0.5 + 0.5 * Math.sin(num(opts.time) * 0.006);
      ring(ctx, cx, cy, size * (0.94 + pulse * 0.08), 'rgba(255,255,255,0.9)',
        Math.max(1.8, size * 0.055));
    }
    shadowEllipse(ctx, cx, by + bannerH + size * 0.06, bannerW * 0.42, size * 0.07, 0.22);
    roundRect(ctx, bx, by, bannerW, bannerH, bannerH * 0.32, 'rgba(24,30,40,0.88)',
      ownerColor, Math.max(1.6, size * 0.045));
    roundRect(ctx, bx, by, bannerW, bannerH * 0.42, bannerH * 0.3, withAlpha(ownerColor, 0.5));
    var popR = bannerH * 0.42;
    circle(ctx, bx + popR + 3, by + bannerH / 2, popR, ownerColor);
    ring(ctx, bx + popR + 3, by + bannerH / 2, popR, 'rgba(255,255,255,0.75)', Math.max(1, size * 0.03));
    text(ctx, pop, bx + popR + 3, by + bannerH / 2 + 1, fontSize * 0.95, readableOn(ownerColor), 'center', '800');
    var textX = bx + popR * 2 + fontSize * 0.55;
    var textAlign = 'left';
    if (!hasProduction && !religion) {
      textX = cx + popR * 0.55;
      textAlign = 'center';
    }
    text(ctx, name, textX, by + bannerH / 2 + 1, fontSize, '#ffffff', textAlign, '700');
    if (city.isCapital || city.capital) {
      star(ctx, bx + bannerW - fontSize * 0.55, by + fontSize * 0.42, fontSize * 0.34, fontSize * 0.15, '#f2c531');
    }
    if (religion && size > 24) {
      var rStyle = religionStyle(religion);
      var rx = bx + bannerW - fontSize * (city.isCapital ? 1.45 : 0.62);
      circle(ctx, rx, by + bannerH / 2, fontSize * 0.52, withAlpha(rStyle.color, 0.92));
      text(ctx, rStyle.icon, rx, by + bannerH / 2 + 1, fontSize * 0.72, readableOn(rStyle.color), 'center', '700');
    }
    if (hasProduction) {
      var px = bx + bannerW - fontSize * (religion ? 2.35 : 0.62) - (city.isCapital ? fontSize * 0.8 : 0);
      circle(ctx, px, by + bannerH / 2, fontSize * 0.52, 'rgba(255,255,255,0.16)');
      text(ctx, productionIcon(item), px, by + bannerH / 2 + 1, fontSize * 0.78, '#ffffff', 'center', '700');
      var progress = productionProgress(item);
      if (progress != null) {
        ctx.beginPath();
        ctx.arc(px, by + bannerH / 2, fontSize * 0.6, -Math.PI / 2, -Math.PI / 2 + progress * TAU);
        setStroke(ctx, '#7fe8a8', Math.max(1.6, size * 0.04));
        ctx.stroke();
      }
    }
    var maxHp = num(city.maxHp, 200) || 200;
    var hp = city.hp == null ? maxHp : city.hp;
    if (hp < maxHp) {
      drawHpBar(ctx, cx, by + bannerH + size * 0.05, bannerW * 0.82, hp, maxHp);
      text(ctx, Math.round(hp) + '/' + Math.round(maxHp), cx, by + bannerH + size * 0.05 + Math.max(3, bannerW * 0.82 * 0.11) / 2,
        clamp(size * 0.2, 8, 12), '#ffffff', 'center', '700');
    }
    if (city.underSiege || city.besieged) {
      text(ctx, '⚔', bx - fontSize * 0.4, by + bannerH / 2, fontSize * 0.95, '#f08a6a', 'center', '700');
    }
    if (city.loyalty != null && city.loyalty < 100 && size > 34) {
      var loyaltyColor = city.loyalty > 75 ? '#7fe8a8' : city.loyalty > 50 ? '#f2c531' : '#e84a3a';
      roundRect(ctx, bx, by + bannerH + size * 0.16, bannerW, Math.max(3, size * 0.07), 2, 'rgba(20,26,34,0.6)');
      roundRect(ctx, bx + 1, by + bannerH + size * 0.16 + 1, (bannerW - 2) * clamp(city.loyalty / 100, 0, 1),
        Math.max(2, size * 0.07 - 2), 2, loyaltyColor);
    }
    return { x: bx, y: by, w: bannerW, h: bannerH };
  }
  civ.drawCityBanner = drawCityBanner;
  function drawCityWalls(ctx, city, cx, cy, size, era) {
    var wallLevel = num(city.walls || city.wallLevel || (city.hasWalls ? 1 : 0));
    if (!wallLevel) return;
    var color = wallLevel >= 3 ? '#8a929c' : wallLevel === 2 ? '#a89a84' : '#b8a888';
    strokeHex(ctx, cx, cy, size, shade(color, -0.25), Math.max(3, size * 0.11), size * 0.16);
    strokeHex(ctx, cx, cy, size, color, Math.max(2, size * 0.07), size * 0.16);
    civ.hexCorners(cx, cy, size, size * 0.16).forEach(function (p) {
      circle(ctx, p.x, p.y, size * 0.09, shade(color, -0.08));
      ring(ctx, p.x, p.y, size * 0.09, shade(color, -0.3), Math.max(1, size * 0.03));
      if (wallLevel >= 2) triangle(ctx, p.x, p.y - size * 0.1, size * 0.16, size * 0.14, eraPalette(era).roof);
    });
  }

  /* ================= 覆蓋圖層 ================= */
  function drawYieldIcons(ctx, game, tile, cx, cy, size) {
    var yields = tileYields(game, tile);
    var entries = Object.keys(yields).filter(function (k) { return yields[k] > 0; });
    if (!entries.length) return;
    entries.sort(function (a, b) { return yields[b] - yields[a]; });
    entries = entries.slice(0, 4);
    var iconR = clamp(size * 0.17, 7, 15);
    var totalW = entries.length * iconR * 2.15;
    entries.forEach(function (kind, i) {
      var style = YIELD_STYLE[kind] || { label: kind, color: '#c9c2b2', icon: '●' };
      var x = cx - totalW / 2 + iconR + i * iconR * 2.15;
      var y = cy + size * 0.52;
      circle(ctx, x, y, iconR, 'rgba(24,30,40,0.78)');
      ring(ctx, x, y, iconR, style.color, Math.max(1.1, size * 0.032));
      text(ctx, style.icon, x - iconR * 0.28, y + 1, iconR * 0.95, style.color, 'center', '700');
      text(ctx, yields[kind], x + iconR * 0.48, y + 1, iconR * 0.95, '#ffffff', 'center', '800');
    });
  }
  function appealColor(score) {
    return rampColor([
      [0, '#c93a2f'], [0.25, '#e88a4a'], [0.45, '#e8d88a'],
      [0.65, '#a8d86a'], [0.85, '#4ab86a'], [1, '#1f9e8a']
    ], clamp((score + 4) / 10, 0, 1));
  }
  civ.appealColor = appealColor;
  function drawAppealOverlay(ctx, game, tile, cx, cy, size) {
    var score = tileAppeal(game, tile);
    fillHex(ctx, cx, cy, size, withAlpha(appealColor(score), 0.62), 0.6);
    if (size > 26) {
      text(ctx, (score > 0 ? '+' : '') + score, cx, cy - size * 0.08,
        clamp(size * 0.4, 11, 20), '#ffffff', 'center', '800');
      text(ctx, appealLabel(score), cx, cy + size * 0.34,
        clamp(size * 0.26, 9, 14), 'rgba(255,255,255,0.92)', 'center', '600');
    }
  }
  function tileReligionPressure(game, tile) {
    if (!tile) return null;
    var source = tile.religionPressure || tile.religiousPressure || tile.pressure;
    if (source && typeof source === 'object') {
      var best = null;
      var bestValue = 0;
      var total = 0;
      Object.keys(source).forEach(function (k) {
        total += Math.max(0, num(source[k]));
        if (num(source[k]) > bestValue) {
          bestValue = num(source[k]);
          best = k;
        }
      });
      if (best) return { id: best, value: bestValue, share: total ? bestValue / total : 1 };
    }
    if (tile.religion) {
      return { id: typeof tile.religion === 'object' ? tile.religion.id : tile.religion, value: 100, share: 1 };
    }
    if (tile.cityId != null) {
      var city = cityById(game, tile.cityId);
      var religion = cityReligion(city);
      if (religion) return { id: religion, value: 100, share: 1 };
    }
    return null;
  }
  function drawReligionOverlay(ctx, game, tile, cx, cy, size) {
    var pressure = tileReligionPressure(game, tile);
    if (!pressure) {
      fillHex(ctx, cx, cy, size, 'rgba(60,64,72,0.28)', 0.6);
      return;
    }
    var style = religionStyle(pressure.id);
    fillHex(ctx, cx, cy, size, withAlpha(style.color, 0.24 + pressure.share * 0.44), 0.6);
    if (size > 26) {
      circle(ctx, cx, cy - size * 0.06, size * 0.3, withAlpha(style.color, 0.92));
      text(ctx, style.icon, cx, cy - size * 0.05, size * 0.42, readableOn(style.color), 'center', '700');
      text(ctx, Math.round(pressure.value), cx, cy + size * 0.44,
        clamp(size * 0.28, 9, 15), '#ffffff', 'center', '700');
    }
  }
  function drawPoliticalOverlay(ctx, game, tile, cx, cy, size) {
    if (tile.owner == null) {
      fillHex(ctx, cx, cy, size, 'rgba(52,58,66,0.22)', 0.6);
      return;
    }
    var color = civ.playerColor(game, tile.owner);
    fillHex(ctx, cx, cy, size, withAlpha(color, tile.cityId != null ? 0.78 : 0.58), 0.6);
    if (tile.cityId != null && size > 26) {
      star(ctx, cx, cy, size * 0.2, size * 0.09, readableOn(color));
    }
  }
  function drawStrategicTile(ctx, game, tile, cx, cy, size) {
    drawTerrainBase(ctx, game, tile, cx, cy, size, 0, true);
    if (tile.hills) triangle(ctx, cx - size * 0.3, cy + size * 0.28, size * 0.44, size * 0.36, 'rgba(90,80,60,0.75)');
    if (terrainId(tile) === 'mountain') drawMountainPeak(ctx, cx, cy + size * 0.16, size * 0.48, size * 0.82, true);
    var feature = featureId(tile);
    if (feature === 'forest' || feature === 'woods') drawPineTree(ctx, cx, cy + size * 0.34, size * 0.72, '#2f6626');
    else if (feature === 'rainforest' || feature === 'jungle') drawRoundTree(ctx, cx, cy + size * 0.34, size * 0.66, '#1f7a4d');
    else if (feature === 'marsh') drawMarsh(ctx, tile, cx, cy, size * 0.85, 0);
    else if (feature === 'ice') drawIce(ctx, tile, cx, cy, size * 0.85);
    else if (feature === 'reef') drawReef(ctx, tile, cx, cy, size * 0.85, 0);
    else if (feature === 'oasis') drawOasis(ctx, tile, cx, cy, size * 0.85, 0);
    else if (feature === 'volcano') drawVolcano(ctx, tile, cx, cy, size * 0.9, 0);
    if (tile.district) {
      var style = districtStyle(tile.district);
      circle(ctx, cx, cy - size * 0.08, size * 0.34, withAlpha(style.color, 0.94));
      ring(ctx, cx, cy - size * 0.08, size * 0.34, shade(style.color, -0.3), Math.max(1.2, size * 0.04));
      text(ctx, style.icon, cx, cy - size * 0.07, size * 0.42, readableOn(style.color), 'center', '700');
    }
    if (tile.wonder) star(ctx, cx + size * 0.42, cy - size * 0.44, size * 0.16, size * 0.07, '#f2c531');
    if (tile.naturalWonder) star(ctx, cx - size * 0.42, cy - size * 0.44, size * 0.15, size * 0.06, '#7fe8d8', 4);
  }
  function drawOverlayTile(ctx, game, tile, cx, cy, size, overlay) {
    if (overlay === 'appeal') drawAppealOverlay(ctx, game, tile, cx, cy, size);
    else if (overlay === 'religion') drawReligionOverlay(ctx, game, tile, cx, cy, size);
    else if (overlay === 'political') drawPoliticalOverlay(ctx, game, tile, cx, cy, size);
    else if (overlay === 'yields') {
      fillHex(ctx, cx, cy, size, 'rgba(24,30,40,0.18)', 0.6);
      drawYieldIcons(ctx, game, tile, cx, cy - size * 0.18, size * 1.18);
    }
  }

  /* ================= 高亮 / 路徑 / 目標 / 鏡頭 ================= */
  function drawHoverHighlight(ctx, cx, cy, size, time, valid) {
    var pulse = 0.5 + 0.5 * Math.sin(num(time) * 0.006);
    fillHex(ctx, cx, cy, size, valid === false ? 'rgba(232,74,58,0.2)' : 'rgba(255,255,255,0.18)', 0.8);
    strokeHex(ctx, cx, cy, size, valid === false ? '#e84a3a' : '#ffffff',
      Math.max(1.8, size * (0.05 + pulse * 0.02)), 1.2);
  }
  function drawSelectionHighlight(ctx, cx, cy, size, time, color) {
    var pulse = 0.5 + 0.5 * Math.sin(num(time) * 0.005);
    strokeHex(ctx, cx, cy, size, color || '#f8d84a',
      Math.max(2.2, size * 0.07), size * 0.04);
    strokeHex(ctx, cx, cy, size, 'rgba(255,255,255,' + (0.55 + pulse * 0.4).toFixed(3) + ')',
      Math.max(1.2, size * 0.035), size * 0.1);
    civ.hexCorners(cx, cy, size, size * 0.04).forEach(function (p, i) {
      if (i % 2 === 0) circle(ctx, p.x, p.y, Math.max(1.6, size * 0.045), color || '#f8d84a');
    });
  }
  function normalizeTileList(list) {
    if (!list) return [];
    if (list instanceof Set) list = Array.from(list);
    if (!Array.isArray(list)) {
      if (typeof list === 'object') {
        return Object.keys(list).filter(function (k) { return list[k]; }).map(function (k) {
          var parts = k.split(',');
          return { q: parseInt(parts[0], 10), r: parseInt(parts[1], 10), value: list[k] };
        }).filter(function (t) { return isNum(t.q) && isNum(t.r); });
      }
      return [];
    }
    return list.map(function (item) {
      if (!item) return null;
      if (typeof item === 'string') {
        var parts = item.split(',');
        return { q: parseInt(parts[0], 10), r: parseInt(parts[1], 10) };
      }
      if (Array.isArray(item)) return { q: item[0], r: item[1], value: item[2] };
      return item;
    }).filter(function (t) { return t && isNum(t.q) && isNum(t.r); });
  }
  function drawPathPreview(ctx, path, project, size, time, color) {
    var tiles = normalizeTileList(path);
    if (tiles.length < 2) return;
    var pts = tiles.map(function (t) { return project(t.q, t.r); });
    polyline(ctx, pts, 'rgba(24,30,40,0.55)', Math.max(3, size * 0.13));
    polyline(ctx, pts, withAlpha(color || '#ffffff', 0.9), Math.max(1.8, size * 0.07));
    var flow = mod(num(time) * 0.0012, 1);
    pts.forEach(function (p, i) {
      if (i === 0) return;
      var isLast = i === pts.length - 1;
      var r = size * (isLast ? 0.17 : 0.11);
      circle(ctx, p.x, p.y, r, isLast ? (color || '#f8d84a') : 'rgba(255,255,255,0.94)');
      ring(ctx, p.x, p.y, r, 'rgba(24,30,40,0.65)', Math.max(1.1, size * 0.032));
      if (tiles[i].cost != null && size > 26) {
        text(ctx, tiles[i].cost, p.x, p.y + 1, clamp(size * 0.24, 8, 13), '#24303c', 'center', '800');
      } else if (isLast) {
        text(ctx, tiles.length - 1, p.x, p.y + 1, clamp(size * 0.28, 9, 15), '#24303c', 'center', '800');
      }
    });
    for (var seg = 0; seg < pts.length - 1; seg++) {
      var p = {
        x: lerp(pts[seg].x, pts[seg + 1].x, flow),
        y: lerp(pts[seg].y, pts[seg + 1].y, flow)
      };
      circle(ctx, p.x, p.y, Math.max(1.6, size * 0.05), color || '#f8d84a');
    }
  }
  function drawAttackMarkers(ctx, targets, project, size, time) {
    normalizeTileList(targets).forEach(function (t) {
      var p = project(t.q, t.r);
      var pulse = 0.5 + 0.5 * Math.sin(num(time) * 0.007 + t.q);
      fillHex(ctx, p.x, p.y, size, 'rgba(232,58,42,' + (0.16 + pulse * 0.14).toFixed(3) + ')', 1);
      strokeHex(ctx, p.x, p.y, size, '#e83a2a', Math.max(1.8, size * 0.055), 1.4);
      ring(ctx, p.x, p.y, size * (0.34 + pulse * 0.06), '#e83a2a', Math.max(1.6, size * 0.05));
      line(ctx, p.x - size * 0.5, p.y, p.x - size * 0.22, p.y, '#e83a2a', Math.max(1.6, size * 0.05));
      line(ctx, p.x + size * 0.22, p.y, p.x + size * 0.5, p.y, '#e83a2a', Math.max(1.6, size * 0.05));
      line(ctx, p.x, p.y - size * 0.5, p.x, p.y - size * 0.22, '#e83a2a', Math.max(1.6, size * 0.05));
      line(ctx, p.x, p.y + size * 0.22, p.x, p.y + size * 0.5, '#e83a2a', Math.max(1.6, size * 0.05));
      text(ctx, '⚔', p.x, p.y + 1, clamp(size * 0.36, 11, 20), '#ffffff', 'center', '700');
      if (t.damage != null || t.odds) {
        text(ctx, t.odds || ('-' + t.damage), p.x, p.y - size * 0.68,
          clamp(size * 0.28, 9, 15), '#ffb3a8', 'center', '800');
      }
    });
  }
  function drawRangeOverlay(ctx, tiles, project, size, color, label) {
    normalizeTileList(tiles).forEach(function (t) {
      var p = project(t.q, t.r);
      fillHex(ctx, p.x, p.y, size, withAlpha(color || '#e88a3a', 0.22), 0.8);
      strokeHex(ctx, p.x, p.y, size, withAlpha(color || '#e88a3a', 0.75),
        Math.max(1.1, size * 0.035), 1);
      if (label && size > 30) {
        text(ctx, label, p.x, p.y + size * 0.58, clamp(size * 0.24, 8, 13),
          'rgba(255,255,255,0.9)', 'center', '700');
      }
    });
  }
  function drawSettleLens(ctx, entries, project, size, time) {
    normalizeTileList(entries).forEach(function (entry) {
      var p = project(entry.q, entry.r);
      var valid = entry.valid !== false && entry.value !== false;
      var score = entry.score != null ? entry.score : entry.value;
      var color = valid ? (isNum(score) && score >= 3 ? '#3ddc84' : '#a8d86a') : '#e84a3a';
      fillHex(ctx, p.x, p.y, size, withAlpha(color, valid ? 0.34 : 0.26), 0.8);
      strokeHex(ctx, p.x, p.y, size, color, Math.max(1.5, size * 0.045), 1.2);
      if (valid) {
        drawBuildingBlock(ctx, p.x, p.y + size * 0.14, size * 0.52, size * 0.46, '#f2ead8', '#b5523c');
        if (isNum(score)) {
          circle(ctx, p.x + size * 0.42, p.y - size * 0.42, size * 0.2, '#24303c');
          text(ctx, score, p.x + size * 0.42, p.y - size * 0.41, clamp(size * 0.3, 10, 17),
            '#7fe8a8', 'center', '800');
        }
      } else {
        line(ctx, p.x - size * 0.3, p.y - size * 0.3, p.x + size * 0.3, p.y + size * 0.3,
          '#e84a3a', Math.max(2.2, size * 0.07));
        line(ctx, p.x + size * 0.3, p.y - size * 0.3, p.x - size * 0.3, p.y + size * 0.3,
          '#e84a3a', Math.max(2.2, size * 0.07));
        if (entry.reason && size > 34) {
          text(ctx, entry.reason, p.x, p.y + size * 0.58, clamp(size * 0.24, 8, 13),
            '#ffb3a8', 'center', '700');
        }
      }
    });
  }
  function drawDistrictLens(ctx, entries, project, size, districtId) {
    var style = districtId ? districtStyle(districtId) : null;
    normalizeTileList(entries).forEach(function (entry) {
      var p = project(entry.q, entry.r);
      var valid = entry.valid !== false;
      var adjacency = entry.adjacency != null ? entry.adjacency :
        (entry.bonus != null ? entry.bonus : entry.value);
      var color = !valid ? '#e84a3a'
        : isNum(adjacency) && adjacency >= 4 ? '#f2c531'
        : isNum(adjacency) && adjacency >= 2 ? '#7fe8a8' : '#8ac4de';
      fillHex(ctx, p.x, p.y, size, withAlpha(color, 0.36), 0.8);
      strokeHex(ctx, p.x, p.y, size, color, Math.max(1.6, size * 0.05), 1.2);
      if (style && size > 26) {
        text(ctx, style.icon, p.x, p.y - size * 0.22, size * 0.44, '#ffffff', 'center', '700');
      }
      if (isNum(adjacency)) {
        circle(ctx, p.x, p.y + size * 0.3, size * 0.26, 'rgba(24,30,40,0.88)');
        ring(ctx, p.x, p.y + size * 0.3, size * 0.26, color, Math.max(1.3, size * 0.04));
        text(ctx, '+' + adjacency, p.x, p.y + size * 0.31, clamp(size * 0.34, 11, 19),
          '#ffffff', 'center', '800');
      } else if (!valid) {
        text(ctx, '✕', p.x, p.y, size * 0.5, '#ffb3a8', 'center', '800');
      }
      if (entry.reason && size > 36) {
        text(ctx, entry.reason, p.x, p.y + size * 0.68, clamp(size * 0.22, 8, 12),
          'rgba(255,255,255,0.9)', 'center', '600');
      }
    });
  }
  function drawMovementRange(ctx, entries, project, size) {
    normalizeTileList(entries).forEach(function (entry) {
      var p = project(entry.q, entry.r);
      var reachable = entry.reachable !== false;
      fillHex(ctx, p.x, p.y, size,
        reachable ? 'rgba(127,232,168,0.2)' : 'rgba(232,197,49,0.18)', 0.8);
      strokeHex(ctx, p.x, p.y, size,
        reachable ? 'rgba(127,232,168,0.8)' : 'rgba(232,197,49,0.8)',
        Math.max(1.1, size * 0.035), 1);
      if (entry.cost != null && size > 30) {
        text(ctx, entry.cost, p.x + size * 0.44, p.y + size * 0.5,
          clamp(size * 0.26, 9, 14), '#ffffff', 'center', '700');
      }
    });
  }

  /* ================= 霧 / 天氣 / 晝夜 ================= */
  function drawFogTile(ctx, tile, cx, cy, size, state, time) {
    if (state === 'visible') return;
    if (state === 'unexplored') {
      fillHex(ctx, cx, cy, size, '#10141c', 0);
      var drift = Math.sin(num(time) * 0.0004 + tile.q * 0.8 + tile.r) * size * 0.08;
      circle(ctx, cx + drift - size * 0.24, cy - size * 0.12, size * 0.34, 'rgba(38,46,60,0.55)');
      circle(ctx, cx - drift + size * 0.28, cy + size * 0.2, size * 0.3, 'rgba(30,38,52,0.5)');
      circle(ctx, cx + drift * 0.5, cy + size * 0.34, size * 0.24, 'rgba(44,54,72,0.4)');
      if (hash01(tile.q, tile.r, 2000) > 0.86 && size > 30) {
        text(ctx, '?', cx, cy, size * 0.44, 'rgba(150,165,190,0.5)', 'center', '700');
      }
      return;
    }
    fillHex(ctx, cx, cy, size, 'rgba(16,22,34,0.52)', 0);
    var cloudDrift = Math.sin(num(time) * 0.0005 + tile.q + tile.r * 1.3) * size * 0.1;
    ellipse(ctx, cx + cloudDrift, cy - size * 0.34, size * 0.42, size * 0.13, 'rgba(200,212,228,0.16)');
    ellipse(ctx, cx - cloudDrift, cy + size * 0.42, size * 0.36, size * 0.11, 'rgba(200,212,228,0.12)');
  }
  function weatherParticles(view, time) {
    var weather = view && view.weather;
    if (!weather) return [];
    var type = typeof weather === 'string' ? weather : weather.type;
    if (!type || type === 'clear' || type === 'none') return [];
    var intensity = clamp(num(weather.intensity, 0.6), 0, 1);
    var count = Math.round(40 + intensity * 130);
    var w = num(view.w, 800);
    var h = num(view.h, 600);
    var particles = [];
    for (var i = 0; i < count; i++) {
      var seedX = hash01(i, 17, 2100);
      var seedY = hash01(i, 29, 2110);
      var speed = type === 'rain' ? 0.55 : type === 'snow' ? 0.08 : type === 'sand' ? 0.3 : 0.04;
      var fall = mod(seedY + num(time) * 0.001 * speed * (0.7 + seedX * 0.6), 1);
      var drift = type === 'sand' ? mod(seedX + num(time) * 0.00022, 1)
        : mod(seedX + Math.sin(num(time) * 0.001 + i) * 0.012, 1);
      particles.push({
        x: drift * (w + 80) - 40,
        y: fall * (h + 60) - 30,
        size: 0.7 + hash01(i, 43, 2120) * (type === 'snow' ? 2.6 : 1.6),
        alpha: 0.25 + hash01(i, 53, 2130) * 0.6,
        sway: Math.sin(num(time) * 0.002 + i * 1.7)
      });
    }
    return particles;
  }
  civ.weatherParticles = weatherParticles;
  function drawWeather(ctx, view, time) {
    var weather = view && view.weather;
    if (!weather) return;
    var type = typeof weather === 'string' ? weather : weather.type;
    if (!type || type === 'clear' || type === 'none') return;
    var particles = weatherParticles(view, time);
    if (type === 'fog') {
      for (var f = 0; f < 7; f++) {
        var fx = mod(hash01(f, 7, 2200) + num(time) * 0.000012 * (f % 2 ? 1 : -1), 1) * num(view.w, 800);
        var fy = hash01(f, 11, 2210) * num(view.h, 600);
        ellipse(ctx, fx, fy, num(view.w, 800) * 0.24, 34 + f * 5, 'rgba(215,224,234,0.13)');
      }
      return;
    }
    particles.forEach(function (p) {
      if (type === 'rain') {
        line(ctx, p.x, p.y, p.x - 4 - p.sway * 2, p.y + 13 + p.size * 5,
          'rgba(175,215,245,' + p.alpha.toFixed(3) + ')', Math.max(1, p.size * 0.7));
      } else if (type === 'snow') {
        circle(ctx, p.x + p.sway * 7, p.y, p.size, 'rgba(255,255,255,' + p.alpha.toFixed(3) + ')');
      } else if (type === 'sand') {
        line(ctx, p.x, p.y, p.x + 16 + p.size * 8, p.y + p.sway * 3,
          'rgba(232,205,150,' + (p.alpha * 0.75).toFixed(3) + ')', Math.max(1, p.size * 0.65));
      } else if (type === 'ash' || type === 'embers') {
        circle(ctx, p.x + p.sway * 5, p.y, p.size,
          type === 'embers' ? 'rgba(248,160,60,' + p.alpha.toFixed(3) + ')'
            : 'rgba(180,178,182,' + p.alpha.toFixed(3) + ')');
      }
    });
    if (type === 'rain') {
      rect(ctx, 0, 0, num(view.w, 800), num(view.h, 600), 'rgba(70,95,125,0.1)');
    }
  }
  civ.drawWeather = drawWeather;
  function dayNightPhase(game, view) {
    if (view && isNum(view.dayNight)) return clamp(view.dayNight, 0, 1);
    if (view && isNum(view.timeOfDay)) return clamp(view.timeOfDay, 0, 1);
    if (!view || !view.showDayNight) return null;
    var turn = game ? num(game.turn, 1) : 1;
    return mod(turn * 0.14, 1);
  }
  function drawDayNightTint(ctx, game, view) {
    var phase = dayNightPhase(game, view);
    if (phase == null) return;
    var darkness = smoothstep(0.52, 0.78, phase) * (1 - smoothstep(0.94, 1, phase));
    var dawn = Math.exp(-Math.pow((phase - 0.06) / 0.07, 2)) +
      Math.exp(-Math.pow((phase - 0.58) / 0.07, 2));
    if (darkness > 0.01) {
      rect(ctx, 0, 0, num(view.w, 800), num(view.h, 600),
        'rgba(16,24,58,' + (darkness * 0.42).toFixed(3) + ')');
    }
    if (dawn > 0.05) {
      rect(ctx, 0, 0, num(view.w, 800), num(view.h, 600),
        'rgba(248,150,80,' + clamp(dawn * 0.13, 0, 0.16).toFixed(3) + ')');
    }
    if (darkness > 0.45 && view.w && view.h) {
      for (var i = 0; i < 42; i++) {
        var x = hash01(i, 71, 2300) * view.w;
        var y = hash01(i, 83, 2310) * view.h * 0.55;
        var twinkle = 0.45 + 0.55 * Math.sin(num(view.time) * 0.003 + i * 2.4);
        circle(ctx, x, y, 0.8 + hash01(i, 97, 2320) * 1.3,
          'rgba(255,255,255,' + (darkness * twinkle * 0.8).toFixed(3) + ')');
      }
      circle(ctx, view.w * 0.88, view.h * 0.1, 17, 'rgba(244,240,220,0.92)');
      circle(ctx, view.w * 0.88 - 7, view.h * 0.1 - 4, 14, 'rgba(16,24,58,0.55)');
    }
  }
  civ.drawDayNightTint = drawDayNightTint;

  /* ================= 主繪圖 ================= */
  function gameEra(game, view) {
    if (view && view.era) return view.era;
    if (!game) return 'ancient';
    if (game.era) return game.era;
    var human = view && view.humanPid != null ? playerById(game, view.humanPid) : null;
    if (human && human.era) return human.era;
    var turn = num(game.turn, 1);
    var eras = ['ancient', 'classical', 'medieval', 'renaissance', 'industrial', 'modern', 'atomic', 'information', 'future'];
    return eras[clamp(Math.floor(turn / 55), 0, eras.length - 1)];
  }
  civ.gameEra = gameEra;
  function unitsAtTile(game, q, r) {
    return allUnits(game).filter(function (u) {
      return u && u.q === q && u.r === r && !u.dead && num(u.hp, 1) > 0;
    });
  }
  function cityAtTile(game, tile) {
    if (!tile) return null;
    if (tile.cityId != null) {
      var byId = cityById(game, tile.cityId);
      if (byId) return byId;
    }
    var cities = allCities(game);
    for (var i = 0; i < cities.length; i++) {
      if (cities[i] && cities[i].q === tile.q && cities[i].r === tile.r) return cities[i];
    }
    return null;
  }
  civ.drawGame = function (ctx, game, view) {
    if (!ctx || !game) return { drawnTiles: 0 };
    view = view || {};
    var viewW = num(view.w || view.width, 960);
    var viewH = num(view.h || view.height, 640);
    var camera = asCamera(view.camera);
    var size = civ.hexSizeForZoom(camera.zoom);
    var time = isNum(view.time) ? view.time : 0;
    var overlay = normalizeId(view.overlay || 'none');
    var strategic = overlay === 'strategic' || view.strategic === true;
    var humanPid = view.humanPid != null ? view.humanPid : view.humanId;
    var era = gameEra(game, view);
    var range = civ.visibleTileRange(camera, viewW, viewH, 2);
    var bounds = mapBounds(game);
    range.minQ = Math.max(range.minQ, bounds.minQ);
    range.maxQ = Math.min(range.maxQ, bounds.maxQ);
    range.minR = Math.max(range.minR, bounds.minR);
    range.maxR = Math.min(range.maxR, bounds.maxR);

    function project(q, r) {
      var p = civ.hexToPixel(q, r, BASE_HEX);
      return camera.worldToScreen(p.x, p.y, viewW, viewH);
    }

    if (typeof ctx.save === 'function') ctx.save();
    rect(ctx, 0, 0, viewW, viewH, strategic ? '#1d2c3c' : '#173d5c');
    if (typeof ctx.createLinearGradient === 'function') {
      var bg = ctx.createLinearGradient(0, 0, 0, viewH);
      if (bg && typeof bg.addColorStop === 'function') {
        bg.addColorStop(0, strategic ? '#22384c' : '#1d5f96');
        bg.addColorStop(1, strategic ? '#16242f' : '#123a5c');
        setFill(ctx, bg);
        ctx.fillRect(0, 0, viewW, viewH);
      }
    }

    var visibleTiles = [];
    var tileStates = {};
    for (var r = range.minR; r <= range.maxR; r++) {
      for (var q = range.minQ; q <= range.maxQ; q++) {
        var tile = getTile(game, q, r);
        if (!tile) continue;
        var center = project(q, r);
        if (center.x < -size * 1.4 || center.x > viewW + size * 1.4 ||
            center.y < -size * 1.6 || center.y > viewH + size * 1.6) continue;
        var state = view.noFog ? 'visible' : tileVisibility(game, tile, humanPid);
        visibleTiles.push({ tile: tile, x: center.x, y: center.y, state: state });
        tileStates[keyOf(q, r)] = state;
      }
    }
    visibleTiles.sort(function (a, b) { return a.y - b.y || a.x - b.x; });

    /* 第一層：地形與特徵 */
    visibleTiles.forEach(function (entry) {
      var tile = entry.tile;
      if (entry.state === 'unexplored') {
        drawFogTile(ctx, tile, entry.x, entry.y, size, 'unexplored', time);
        return;
      }
      if (strategic) {
        drawStrategicTile(ctx, game, tile, entry.x, entry.y, size);
      } else {
        drawTerrainBase(ctx, game, tile, entry.x, entry.y, size, time, false);
        if (terrainId(tile) !== 'mountain' && terrainId(tile) !== 'volcano') {
          drawFeature(ctx, game, tile, entry.x, entry.y, size, time);
        } else if (featureId(tile) && featureId(tile) !== 'volcano') {
          drawFeature(ctx, game, tile, entry.x, entry.y + size * 0.18, size * 0.8, time);
        }
      }
      drawTerritoryTint(ctx, game, tile, entry.x, entry.y, size,
        overlay === 'political' ? 0.06 : 0.12);
    });

    /* 第二層：河流、道路、改良、區域、奇觀 */
    visibleTiles.forEach(function (entry) {
      var tile = entry.tile;
      if (entry.state === 'unexplored') return;
      var ownerColor = tile.owner != null ? civ.playerColor(game, tile.owner) : null;
      if (!strategic) {
        drawRiver(ctx, tile, entry.x, entry.y, size, time);
        drawRoad(ctx, game, tile, entry.x, entry.y, size, era);
        if (tile.naturalWonder) drawNaturalWonder(ctx, tile, entry.x, entry.y, size, time);
        else if (tile.wonder) drawWonder(ctx, tile, entry.x, entry.y, size, time, era);
        else if (tile.district) drawDistrict(ctx, game, tile, entry.x, entry.y, size, time, era, ownerColor);
        else if (tile.improvement) drawImprovement(ctx, tile, entry.x, entry.y, size, time, era);
        if (tile.resource && !tile.district) drawResource(ctx, tile, entry.x, entry.y, size, false);
        if (tile.resource && tile.district && size > 34) {
          drawResourceIcon(ctx, tile.resource, entry.x + size * 0.52, entry.y + size * 0.44, size * 0.24);
        }
      } else {
        drawRiver(ctx, tile, entry.x, entry.y, size, 0);
        if (tile.resource) drawResource(ctx, tile, entry.x, entry.y, size, true);
        if (tile.improvement && !tile.district && size > 28) {
          text(ctx, '⚒', entry.x + size * 0.44, entry.y + size * 0.46, size * 0.34,
            'rgba(255,255,255,0.9)', 'center', '700');
        }
      }
      if (tile.cityId != null) {
        var city = cityAtTile(game, tile);
        if (city && !tile.district) {
          drawCityCenterBuildings(ctx, entry.x, entry.y, size, era, ownerColor, time);
        }
        if (city) drawCityWalls(ctx, city, entry.x, entry.y, size, era);
      }
    });

    /* 第三層：覆蓋圖層與格線 */
    if (overlay !== 'none' && overlay !== 'strategic') {
      visibleTiles.forEach(function (entry) {
        if (entry.state === 'unexplored') return;
        drawOverlayTile(ctx, game, entry.tile, entry.x, entry.y, size, overlay);
      });
    } else if (view.showYields) {
      visibleTiles.forEach(function (entry) {
        if (entry.state !== 'unexplored' && size > 24) {
          drawYieldIcons(ctx, game, entry.tile, entry.x, entry.y, size);
        }
      });
    }
    if (view.showGrid) {
      visibleTiles.forEach(function (entry) {
        if (entry.state === 'unexplored') return;
        strokeHex(ctx, entry.x, entry.y, size, 'rgba(255,255,255,0.28)',
          Math.max(1, size * 0.028), 0.6);
      });
    }

    /* 第四層：領土邊界 */
    visibleTiles.forEach(function (entry) {
      if (entry.state === 'unexplored') return;
      drawTerritoryBorders(ctx, game, entry.tile, entry.x, entry.y, size);
    });

    /* 第五層：移動範圍、鏡頭、路徑與目標 */
    if (view.movementRange || view.reachableTiles) {
      drawMovementRange(ctx, view.movementRange || view.reachableTiles, project, size);
    }
    if (view.rangedTiles || view.rangeTiles || view.rangedRange) {
      drawRangeOverlay(ctx, view.rangedTiles || view.rangeTiles || view.rangedRange,
        project, size, '#e88a3a', view.rangeLabel || '射程');
    }
    if (view.settleTiles || view.settleLens) {
      drawSettleLens(ctx, view.settleTiles || view.settleLens, project, size, time);
    }
    if (view.districtTiles || view.districtLens) {
      drawDistrictLens(ctx, view.districtTiles || view.districtLens, project, size,
        view.districtId || view.placingDistrict);
    }
    if (view.path || view.pathPreview || view.movementPath) {
      var selectedUnit = unitById(game, view.selectedUnitId);
      drawPathPreview(ctx, view.path || view.pathPreview || view.movementPath, project, size, time,
        selectedUnit ? civ.playerColor(game, selectedUnit.owner) : '#f8d84a');
    }
    if (view.attackTargets || view.targets) {
      drawAttackMarkers(ctx, view.attackTargets || view.targets, project, size, time);
    }

    /* 第六層：城市橫幅 */
    var drawnCities = 0;
    allCities(game).forEach(function (city) {
      if (!city || !isNum(city.q) || !isNum(city.r)) return;
      var state = tileStates[keyOf(city.q, city.r)];
      if (state === 'unexplored' || state == null) {
        if (humanPid != null && !view.noFog) return;
      }
      var p = project(city.q, city.r);
      if (p.x < -size * 2.4 || p.x > viewW + size * 2.4 ||
          p.y < -size * 2.6 || p.y > viewH + size * 2) return;
      drawCityBanner(ctx, game, city, p.x, p.y, size, {
        selected: view.selectedCityId != null && String(view.selectedCityId) === String(city.id),
        time: time
      });
      drawnCities++;
    });

    /* 第七層：單位（同格堆疊指示） */
    var unitGroups = {};
    allUnits(game).forEach(function (unit) {
      if (!unit || !isNum(unit.q) || !isNum(unit.r) || unit.dead || num(unit.hp, 1) <= 0) return;
      var k = keyOf(unit.q, unit.r);
      if (!unitGroups[k]) unitGroups[k] = [];
      unitGroups[k].push(unit);
    });
    var animatedUnitIds = {};
    arr(view.animations).forEach(function (anim) {
      if (anim && anim.unitId != null) animatedUnitIds[String(anim.unitId)] = true;
    });
    var drawnUnits = 0;
    Object.keys(unitGroups).forEach(function (k) {
      var group = unitGroups[k];
      var first = group[0];
      var state = tileStates[k];
      if (state !== 'visible' && humanPid != null && !view.noFog) return;
      var p = project(first.q, first.r);
      if (p.x < -size * 1.6 || p.x > viewW + size * 1.6 ||
          p.y < -size * 1.8 || p.y > viewH + size * 1.8) return;
      var sorted = group.slice().sort(function (a, b) {
        var aSelected = view.selectedUnitId != null && String(a.id) === String(view.selectedUnitId) ? 1 : 0;
        var bSelected = view.selectedUnitId != null && String(b.id) === String(view.selectedUnitId) ? 1 : 0;
        return bSelected - aSelected;
      });
      var top = sorted[0];
      if (animatedUnitIds[String(top.id)]) return;
      var offsetY = cityAtTile(game, getTile(game, first.q, first.r)) ? size * 0.34 : 0;
      drawUnit(ctx, game, top, p.x, p.y + offsetY, size, {
        selected: view.selectedUnitId != null && String(view.selectedUnitId) === String(top.id),
        stackCount: group.length,
        strategic: strategic,
        time: time
      });
      drawnUnits += group.length;
    });

    /* 第八層：已探索霧（壓暗但保留最後已知地形） */
    visibleTiles.forEach(function (entry) {
      if (entry.state === 'explored') {
        drawFogTile(ctx, entry.tile, entry.x, entry.y, size, 'explored', time);
      }
    });

    /* 第九層：懸停與選取 */
    if (view.hoverTile && isNum(view.hoverTile.q) && isNum(view.hoverTile.r)) {
      var hp = project(view.hoverTile.q, view.hoverTile.r);
      drawHoverHighlight(ctx, hp.x, hp.y, size, time, view.hoverValid);
    }
    if (view.selectedTile && isNum(view.selectedTile.q) && isNum(view.selectedTile.r)) {
      var sp = project(view.selectedTile.q, view.selectedTile.r);
      drawSelectionHighlight(ctx, sp.x, sp.y, size, time, view.selectionColor);
    } else if (view.selectedUnitId != null) {
      var selUnit = unitById(game, view.selectedUnitId);
      if (selUnit) {
        var up = project(selUnit.q, selUnit.r);
        drawSelectionHighlight(ctx, up.x, up.y, size, time, civ.playerColor(game, selUnit.owner));
      }
    } else if (view.selectedCityId != null) {
      var selCity = cityById(game, view.selectedCityId);
      if (selCity) {
        var cp = project(selCity.q, selCity.r);
        drawSelectionHighlight(ctx, cp.x, cp.y, size, time, civ.playerColor(game, selCity.owner));
      }
    }

    /* 第十層：動畫、天氣、晝夜 */
    if (arr(view.animations).length) {
      drawAnimations(ctx, game, view, project, size);
    }
    if (defaultAnimator.animations.length && view.useDefaultAnimator !== false) {
      defaultAnimator.draw(ctx, game, view, project, size);
    }
    drawDayNightTint(ctx, game, view);
    drawWeather(ctx, view, time);
    if (view.vignette !== false && typeof ctx.createRadialGradient === 'function') {
      var vg = ctx.createRadialGradient(viewW / 2, viewH / 2, Math.min(viewW, viewH) * 0.42,
        viewW / 2, viewH / 2, Math.max(viewW, viewH) * 0.78);
      if (vg && typeof vg.addColorStop === 'function') {
        vg.addColorStop(0, 'rgba(0,0,0,0)');
        vg.addColorStop(1, 'rgba(8,14,24,0.24)');
        setFill(ctx, vg);
        ctx.fillRect(0, 0, viewW, viewH);
      }
    }
    if (typeof ctx.restore === 'function') ctx.restore();
    return {
      drawnTiles: visibleTiles.length,
      drawnCities: drawnCities,
      drawnUnits: drawnUnits,
      hexSize: size,
      range: range,
      era: era,
      overlay: overlay
    };
  };

  /* ================= 緩動與動畫系統 ================= */
  var EASING = {
    linear: function (t) { return clamp(t, 0, 1); },
    easeInQuad: function (t) { t = clamp(t, 0, 1); return t * t; },
    easeOutQuad: function (t) { t = clamp(t, 0, 1); return 1 - (1 - t) * (1 - t); },
    easeInOutQuad: function (t) {
      t = clamp(t, 0, 1);
      return t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
    },
    easeInCubic: function (t) { t = clamp(t, 0, 1); return t * t * t; },
    easeOutCubic: function (t) { t = clamp(t, 0, 1); return 1 - Math.pow(1 - t, 3); },
    easeInOutCubic: function (t) {
      t = clamp(t, 0, 1);
      return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
    },
    easeOutBack: function (t) {
      t = clamp(t, 0, 1);
      var c = 1.70158;
      return 1 + (c + 1) * Math.pow(t - 1, 3) + c * Math.pow(t - 1, 2);
    },
    easeOutBounce: function (t) {
      t = clamp(t, 0, 1);
      var n1 = 7.5625;
      var d1 = 2.75;
      if (t < 1 / d1) return n1 * t * t;
      if (t < 2 / d1) return n1 * (t -= 1.5 / d1) * t + 0.75;
      if (t < 2.5 / d1) return n1 * (t -= 2.25 / d1) * t + 0.9375;
      return n1 * (t -= 2.625 / d1) * t + 0.984375;
    },
    easeOutElastic: function (t) {
      t = clamp(t, 0, 1);
      if (t === 0 || t === 1) return t;
      return Math.pow(2, -10 * t) * Math.sin((t * 10 - 0.75) * (TAU / 3)) + 1;
    },
    sine: function (t) { return Math.sin(clamp(t, 0, 1) * Math.PI); }
  };
  civ.easing = EASING;
  civ.ease = function (name, t) {
    var fn = EASING[name] || EASING.easeOutCubic;
    return fn(t);
  };
  function resolveEase(ease) {
    if (typeof ease === 'function') return ease;
    return EASING[ease] || EASING.easeOutCubic;
  }

  function normalizeAnimation(anim) {
    if (!anim || typeof anim !== 'object') return null;
    var type = normalizeId(anim.type || anim.kind || 'custom');
    return {
      type: type,
      unitId: anim.unitId != null ? anim.unitId : (anim.unit && anim.unit.id),
      unit: anim.unit || null,
      from: anim.from || anim.start || null,
      to: anim.to || anim.target || anim.end || null,
      path: normalizeTileList(anim.path || []),
      q: anim.q, r: anim.r,
      damage: anim.damage,
      text: anim.text || anim.label || '',
      subtext: anim.subtext || '',
      color: anim.color || null,
      duration: Math.max(1, num(anim.duration, type === 'banner' ? 2200 : type === 'move' ? 520 : 900)),
      elapsed: num(anim.elapsed),
      delay: Math.max(0, num(anim.delay)),
      ease: anim.ease || (type === 'move' ? 'easeInOutQuad' : 'easeOutCubic'),
      onDone: typeof anim.onDone === 'function' ? anim.onDone : null,
      seed: num(anim.seed, Math.floor(Math.random() * 100000))
    };
  }
  function animationProgress(anim) {
    if (anim.elapsed < anim.delay) return 0;
    return clamp((anim.elapsed - anim.delay) / anim.duration, 0, 1);
  }
  function animationTilePosition(anim) {
    var t = resolveEase(anim.ease)(animationProgress(anim));
    if (anim.path && anim.path.length >= 2) {
      var segments = anim.path.length - 1;
      var scaled = clamp(t, 0, 1) * segments;
      var index = Math.min(segments - 1, Math.floor(scaled));
      var local = scaled - index;
      var a = civ.hexToPixel(anim.path[index].q, anim.path[index].r, BASE_HEX);
      var b = civ.hexToPixel(anim.path[index + 1].q, anim.path[index + 1].r, BASE_HEX);
      return { x: lerp(a.x, b.x, local), y: lerp(a.y, b.y, local), segment: index, local: local };
    }
    if (anim.from && anim.to) {
      var fa = civ.hexToPixel(anim.from.q, anim.from.r, BASE_HEX);
      var fb = civ.hexToPixel(anim.to.q, anim.to.r, BASE_HEX);
      return { x: lerp(fa.x, fb.x, t), y: lerp(fa.y, fb.y, t) };
    }
    if (isNum(anim.q) && isNum(anim.r)) {
      return civ.hexToPixel(anim.q, anim.r, BASE_HEX);
    }
    return null;
  }
  civ.createAnimator = function () {
    var animator = { animations: [] };
    animator.add = function (anim) {
      var normalized = normalizeAnimation(anim);
      if (!normalized) return null;
      animator.animations.push(normalized);
      return normalized;
    };
    animator.moveUnit = function (unit, path, opts) {
      opts = opts || {};
      var tiles = normalizeTileList(path);
      if (unit && tiles.length && !sameTile(tiles[0], unit)) {
        tiles.unshift({ q: unit.q, r: unit.r });
      }
      return animator.add({
        type: 'move', unit: unit, unitId: unit && unit.id, path: tiles,
        duration: opts.duration || Math.max(280, (tiles.length - 1) * 260),
        ease: opts.ease || 'easeInOutQuad', onDone: opts.onDone
      });
    };
    animator.attack = function (attacker, target, damage, opts) {
      opts = opts || {};
      animator.add({
        type: 'attack', unit: attacker, unitId: attacker && attacker.id,
        from: attacker ? { q: attacker.q, r: attacker.r } : opts.from,
        to: target && isNum(target.q) ? { q: target.q, r: target.r } : opts.to,
        duration: opts.duration || 560, onDone: opts.onDone
      });
      if (damage != null && target && isNum(target.q)) {
        animator.damageNumber(target.q, target.r, damage, opts);
      }
      return animator;
    };
    animator.damageNumber = function (q, r, damage, opts) {
      opts = opts || {};
      return animator.add({
        type: 'damage', q: q, r: r, damage: damage,
        text: opts.text || ('-' + Math.round(num(damage))),
        color: opts.color || (num(damage) >= 40 ? '#ff6a4a' : '#ffb3a8'),
        duration: opts.duration || 1150, delay: opts.delay || 180
      });
    };
    animator.healNumber = function (q, r, amount, opts) {
      opts = opts || {};
      return animator.add({
        type: 'damage', q: q, r: r, damage: -amount,
        text: '+' + Math.round(num(amount)), color: '#7fe8a8',
        duration: opts.duration || 1150
      });
    };
    animator.foundCity = function (q, r, name, opts) {
      opts = opts || {};
      return animator.add({
        type: 'founding', q: q, r: r, text: name || '新城市',
        color: opts.color || '#f2c531', duration: opts.duration || 1600
      });
    };
    animator.wonderComplete = function (q, r, name, opts) {
      opts = opts || {};
      return animator.add({
        type: 'wonder', q: q, r: r, text: name || '奇觀完成',
        color: opts.color || '#f2c531', duration: opts.duration || 2400
      });
    };
    animator.turnBanner = function (textValue, subtext, opts) {
      opts = opts || {};
      return animator.add({
        type: 'banner', text: textValue || '新回合', subtext: subtext || '',
        color: opts.color, duration: opts.duration || 2200
      });
    };
    animator.eraBanner = function (eraName, opts) {
      return animator.turnBanner('進入' + str(eraName || '新時代'), '文明邁向新的篇章', opts);
    };
    animator.explosion = function (q, r, opts) {
      opts = opts || {};
      return animator.add({
        type: 'explosion', q: q, r: r,
        color: opts.color || '#f08a3c', duration: opts.duration || 900
      });
    };
    animator.levelUp = function (q, r, textValue, opts) {
      opts = opts || {};
      return animator.add({
        type: 'levelup', q: q, r: r, text: textValue || '晉升！',
        color: opts.color || '#f2c531', duration: opts.duration || 1400
      });
    };
    animator.step = function (dt) {
      var stepMs = isNum(dt) ? (dt < 10 ? dt * 1000 : dt) : 16;
      var remaining = [];
      animator.animations.forEach(function (anim) {
        anim.elapsed += stepMs;
        if (animationProgress(anim) >= 1) {
          if (anim.onDone) {
            try { anim.onDone(anim); } catch (err) { /* 回呼錯誤不中斷渲染 */ }
          }
        } else {
          remaining.push(anim);
        }
      });
      animator.animations = remaining;
      return animator.animations.length;
    };
    animator.clear = function () { animator.animations = []; };
    animator.isActive = function () { return animator.animations.length > 0; };
    animator.draw = function (ctx, game, view, project, size) {
      drawAnimationList(ctx, game, view, animator.animations, project, size);
    };
    return animator;
  };
  var defaultAnimator = civ.createAnimator();
  civ.animator = defaultAnimator;
  civ.stepAnimations = function (dt, animator) {
    return (animator || defaultAnimator).step(dt);
  };
  civ.addAnimation = function (anim) { return defaultAnimator.add(anim); };
  civ.clearAnimations = function () { defaultAnimator.clear(); };

  function drawBurstParticles(ctx, x, y, size, progress, color, count, seed, gravity) {
    for (var i = 0; i < count; i++) {
      var angle = hash01(seed, i, 2400) * TAU;
      var speed = 0.35 + hash01(seed, i, 2410) * 0.95;
      var dist = EASING.easeOutCubic(progress) * size * 1.25 * speed;
      var px = x + Math.cos(angle) * dist;
      var py = y + Math.sin(angle) * dist * 0.72 +
        (gravity ? progress * progress * size * 0.55 : -progress * size * 0.28);
      var alpha = 1 - progress;
      var particleColor = Array.isArray(color)
        ? color[hash32(seed, i, 2420) % color.length] : color;
      circle(ctx, px, py, Math.max(1, size * 0.045 * (1 - progress * 0.55)),
        withAlpha(particleColor, alpha));
    }
  }
  function drawConfetti(ctx, x, y, size, progress, seed) {
    var colors = ['#d64541', '#f2c531', '#37b6c9', '#7fbf4d', '#b45ac9', '#f29a2f'];
    for (var i = 0; i < 46; i++) {
      var angle = hash01(seed, i, 2500) * TAU;
      var speed = 0.4 + hash01(seed, i, 2510) * 1.15;
      var dist = EASING.easeOutQuad(Math.min(1, progress * 1.35)) * size * 1.7 * speed;
      var px = x + Math.cos(angle) * dist + Math.sin(progress * 9 + i) * size * 0.08;
      var py = y - size * 0.5 + Math.sin(angle) * dist * 0.55 +
        progress * progress * size * 1.35;
      var w = size * 0.09;
      var h = size * 0.05 * (0.35 + Math.abs(Math.sin(progress * 12 + i * 1.7)));
      ctx.save();
      ctx.translate(px, py);
      ctx.rotate(progress * 7 + i);
      rect(ctx, -w / 2, -h / 2, w, h, withAlpha(colors[i % colors.length], 1 - progress * 0.75));
      ctx.restore();
    }
  }
  function drawAnimationList(ctx, game, view, animations, project, size) {
    view = view || {};
    var camera = asCamera(view.camera);
    var viewW = num(view.w || view.width, 960);
    var viewH = num(view.h || view.height, 640);
    var projectFn = project || function (q, r) {
      var p = civ.hexToPixel(q, r, BASE_HEX);
      return camera.worldToScreen(p.x, p.y, viewW, viewH);
    };
    var drawSize = size || civ.hexSizeForZoom(camera.zoom);
    arr(animations).forEach(function (rawAnim) {
      var anim = rawAnim && rawAnim.duration != null && rawAnim.elapsed != null
        ? rawAnim : normalizeAnimation(rawAnim);
      if (!anim) return;
      var progress = animationProgress(anim);
      if (anim.elapsed < anim.delay) return;
      var eased = resolveEase(anim.ease)(progress);
      if (anim.type === 'move') {
        var pos = animationTilePosition(anim);
        if (!pos) return;
        var screen = camera.worldToScreen(pos.x, pos.y, viewW, viewH);
        var unit = anim.unit || unitById(game, anim.unitId);
        if (unit) {
          var hop = Math.sin(progress * Math.PI) * drawSize * 0.08;
          drawUnit(ctx, game, unit, screen.x, screen.y - hop, drawSize, {
            selected: false, time: view.time
          });
        }
        for (var trail = 1; trail <= 4; trail++) {
          var trailAnim = {
            type: 'move', path: anim.path, from: anim.from, to: anim.to,
            duration: anim.duration, delay: 0, ease: anim.ease,
            elapsed: Math.max(0, anim.elapsed - trail * 55)
          };
          var trailPos = animationTilePosition(trailAnim);
          if (trailPos) {
            var tp = camera.worldToScreen(trailPos.x, trailPos.y, viewW, viewH);
            circle(ctx, tp.x, tp.y + drawSize * 0.3, drawSize * (0.09 - trail * 0.014),
              'rgba(255,255,255,' + (0.34 - trail * 0.07).toFixed(3) + ')');
          }
        }
      } else if (anim.type === 'attack') {
        var fromPos = anim.from ? projectFn(anim.from.q, anim.from.r) : null;
        var toPos = anim.to ? projectFn(anim.to.q, anim.to.r) : null;
        if (!fromPos || !toPos) return;
        var lunge = Math.sin(progress * Math.PI);
        var ax = lerp(fromPos.x, toPos.x, lunge * 0.42);
        var ay = lerp(fromPos.y, toPos.y, lunge * 0.42) - lunge * drawSize * 0.12;
        var attacker = anim.unit || unitById(game, anim.unitId);
        if (attacker) drawUnit(ctx, game, attacker, ax, ay, drawSize, { time: view.time });
        if (progress > 0.32 && progress < 0.78) {
          var impact = (progress - 0.32) / 0.46;
          star(ctx, toPos.x, toPos.y - drawSize * 0.18,
            drawSize * (0.24 + impact * 0.3), drawSize * 0.1,
            withAlpha('#f8d84a', 1 - impact), 6, progress * 3);
          drawBurstParticles(ctx, toPos.x, toPos.y - drawSize * 0.1, drawSize,
            impact, ['#f08a3c', '#f8d84a', '#e84a3a'], 12, anim.seed, true);
        }
        line(ctx, fromPos.x, fromPos.y - drawSize * 0.3, toPos.x, toPos.y - drawSize * 0.3,
          'rgba(255,255,255,' + (0.45 * Math.sin(progress * Math.PI)).toFixed(3) + ')',
          Math.max(1.2, drawSize * 0.035));
      } else if (anim.type === 'damage') {
        var dp = projectFn(anim.q, anim.r);
        var rise = EASING.easeOutCubic(progress) * drawSize * 0.95;
        var scale = 1 + Math.sin(Math.min(1, progress * 2.4) * Math.PI) * 0.28;
        var alpha = progress > 0.72 ? 1 - (progress - 0.72) / 0.28 : 1;
        var fontSize = clamp(drawSize * 0.52 * scale, 13, 30);
        text(ctx, anim.text, dp.x + 1.5, dp.y - drawSize * 0.62 - rise + 1.5,
          fontSize, 'rgba(20,26,34,' + (alpha * 0.85).toFixed(3) + ')', 'center', '900');
        text(ctx, anim.text, dp.x, dp.y - drawSize * 0.62 - rise,
          fontSize, withAlpha(anim.color || '#ffb3a8', alpha), 'center', '900');
      } else if (anim.type === 'founding') {
        var fp = projectFn(anim.q, anim.r);
        ring(ctx, fp.x, fp.y, drawSize * (0.3 + eased * 1.25),
          withAlpha(anim.color || '#f2c531', 1 - progress), Math.max(2, drawSize * 0.07));
        ring(ctx, fp.x, fp.y, drawSize * (0.18 + eased * 0.82),
          'rgba(255,255,255,' + (0.85 * (1 - progress)).toFixed(3) + ')',
          Math.max(1.4, drawSize * 0.045));
        drawBurstParticles(ctx, fp.x, fp.y, drawSize, progress,
          ['#f2c531', '#ffffff', '#7fe8a8', anim.color || '#f2c531'], 30, anim.seed, false);
        if (progress < 0.82) {
          var labelAlpha = progress < 0.14 ? progress / 0.14 : progress > 0.62 ? 1 - (progress - 0.62) / 0.2 : 1;
          var labelY = fp.y - drawSize * (1.25 + eased * 0.35);
          var labelW = textWidth(ctx, anim.text, clamp(drawSize * 0.42, 13, 22), '800') + 30;
          roundRect(ctx, fp.x - labelW / 2, labelY - drawSize * 0.34, labelW, drawSize * 0.68,
            drawSize * 0.3, 'rgba(24,30,40,' + (labelAlpha * 0.9).toFixed(3) + ')',
            withAlpha(anim.color || '#f2c531', labelAlpha), 2);
          text(ctx, '⌂ ' + anim.text, fp.x, labelY, clamp(drawSize * 0.42, 13, 22),
            'rgba(255,255,255,' + labelAlpha.toFixed(3) + ')', 'center', '800');
        }
      } else if (anim.type === 'wonder') {
        var wp = projectFn(anim.q, anim.r);
        drawConfetti(ctx, wp.x, wp.y - drawSize * 0.3, drawSize, progress, anim.seed);
        ring(ctx, wp.x, wp.y, drawSize * (0.4 + eased * 1.45),
          withAlpha('#f2c531', 1 - progress), Math.max(2, drawSize * 0.07));
        for (var ray = 0; ray < 8; ray++) {
          var rayAngle = ray / 8 * TAU + progress * 0.7;
          line(ctx, wp.x + Math.cos(rayAngle) * drawSize * 0.45,
            wp.y - drawSize * 0.3 + Math.sin(rayAngle) * drawSize * 0.45,
            wp.x + Math.cos(rayAngle) * drawSize * (0.75 + eased * 0.5),
            wp.y - drawSize * 0.3 + Math.sin(rayAngle) * drawSize * (0.75 + eased * 0.5),
            'rgba(248,216,106,' + (0.8 * (1 - progress)).toFixed(3) + ')',
            Math.max(1.4, drawSize * 0.045));
        }
        if (progress > 0.08 && progress < 0.9) {
          var wAlpha = progress < 0.2 ? (progress - 0.08) / 0.12
            : progress > 0.7 ? 1 - (progress - 0.7) / 0.2 : 1;
          text(ctx, '★ ' + anim.text + ' 完成！', wp.x, wp.y - drawSize * 1.55,
            clamp(drawSize * 0.46, 14, 24),
            'rgba(248,216,106,' + clamp(wAlpha, 0, 1).toFixed(3) + ')', 'center', '900');
        }
      } else if (anim.type === 'explosion') {
        var ep = projectFn(anim.q, anim.r);
        circle(ctx, ep.x, ep.y, drawSize * (0.2 + eased * 0.62),
          withAlpha('#f08a3c', 0.72 * (1 - progress)));
        circle(ctx, ep.x, ep.y, drawSize * (0.12 + eased * 0.38),
          withAlpha('#f8d84a', 0.9 * (1 - progress)));
        drawBurstParticles(ctx, ep.x, ep.y, drawSize * 1.25, progress,
          ['#f08a3c', '#e84a3a', '#5a5e66'], 26, anim.seed, true);
        ring(ctx, ep.x, ep.y, drawSize * (0.35 + eased * 1.05),
          'rgba(255,255,255,' + (0.7 * (1 - progress)).toFixed(3) + ')',
          Math.max(1.6, drawSize * 0.05));
      } else if (anim.type === 'levelup') {
        var lp = projectFn(anim.q, anim.r);
        for (var spark = 0; spark < 10; spark++) {
          var sparkAngle = spark / 10 * TAU + progress * 2.4;
          var sparkDist = drawSize * (0.42 + Math.sin(progress * Math.PI) * 0.2);
          star(ctx, lp.x + Math.cos(sparkAngle) * sparkDist,
            lp.y - drawSize * 0.2 + Math.sin(sparkAngle) * sparkDist * 0.72 - progress * drawSize * 0.4,
            drawSize * 0.09, drawSize * 0.04,
            withAlpha(anim.color || '#f2c531', 1 - progress), 4);
        }
        text(ctx, anim.text, lp.x, lp.y - drawSize * (0.9 + eased * 0.45),
          clamp(drawSize * 0.44, 13, 23),
          withAlpha(anim.color || '#f2c531', progress > 0.75 ? 1 - (progress - 0.75) / 0.25 : 1),
          'center', '900');
      } else if (anim.type === 'banner') {
        var bannerAlpha = progress < 0.16 ? progress / 0.16
          : progress > 0.78 ? 1 - (progress - 0.78) / 0.22 : 1;
        var slide = EASING.easeOutCubic(Math.min(1, progress / 0.22));
        var bannerW = Math.min(viewW * 0.82, Math.max(320, textWidth(ctx, anim.text, 34, '900') + 110));
        var bannerH = anim.subtext ? 104 : 82;
        var bannerX = viewW / 2 - bannerW / 2;
        var bannerY = viewH * 0.16 - (1 - slide) * 46;
        roundRect(ctx, bannerX, bannerY, bannerW, bannerH, 14,
          'rgba(20,27,40,' + (bannerAlpha * 0.92).toFixed(3) + ')',
          withAlpha(anim.color || '#c9a441', bannerAlpha), 2.4);
        line(ctx, bannerX + 24, bannerY + 16, bannerX + bannerW - 24, bannerY + 16,
          withAlpha(anim.color || '#c9a441', bannerAlpha * 0.75), 1.6);
        line(ctx, bannerX + 24, bannerY + bannerH - 16, bannerX + bannerW - 24, bannerY + bannerH - 16,
          withAlpha(anim.color || '#c9a441', bannerAlpha * 0.75), 1.6);
        text(ctx, anim.text, viewW / 2, bannerY + (anim.subtext ? 42 : bannerH / 2),
          34, 'rgba(255,255,255,' + bannerAlpha.toFixed(3) + ')', 'center', '900');
        if (anim.subtext) {
          text(ctx, anim.subtext, viewW / 2, bannerY + 76, 16,
            'rgba(220,228,240,' + bannerAlpha.toFixed(3) + ')', 'center', '600');
        }
        star(ctx, bannerX + 34, bannerY + bannerH / 2, 11, 4.6,
          withAlpha(anim.color || '#f2c531', bannerAlpha));
        star(ctx, bannerX + bannerW - 34, bannerY + bannerH / 2, 11, 4.6,
          withAlpha(anim.color || '#f2c531', bannerAlpha));
      } else if (anim.type === 'custom' && typeof anim.draw === 'function') {
        anim.draw(ctx, progress, projectFn, drawSize);
      }
    });
  }
  function drawAnimations(ctx, game, view, project, size) {
    drawAnimationList(ctx, game, view, arr(view && view.animations), project, size);
  }
  civ.drawAnimations = drawAnimations;

  /* ================= 小地圖 ================= */
  var lastMinimapTransform = null;
  function minimapTransform(game, w, h) {
    var bounds = worldBounds(game, BASE_HEX);
    var scale = Math.min(num(w, 220) / Math.max(1, bounds.width),
      num(h, 150) / Math.max(1, bounds.height));
    var drawnW = bounds.width * scale;
    var drawnH = bounds.height * scale;
    return {
      scale: scale,
      offsetX: (num(w, 220) - drawnW) / 2 - bounds.minX * scale,
      offsetY: (num(h, 150) - drawnH) / 2 - bounds.minY * scale,
      bounds: bounds, w: num(w, 220), h: num(h, 150)
    };
  }
  civ.drawMinimap = function (ctx, game, view, w, h) {
    if (!ctx || !game) return null;
    view = view || {};
    w = num(w || view.minimapW, 220);
    h = num(h || view.minimapH, 150);
    var transform = minimapTransform(game, w, h);
    lastMinimapTransform = transform;
    var humanPid = view.humanPid != null ? view.humanPid : view.humanId;
    var overlay = normalizeId(view.minimapOverlay || view.overlay || 'none');
    roundRect(ctx, 0, 0, w, h, 8, '#173d5c', 'rgba(255,255,255,0.35)', 1.4);
    if (typeof ctx.save === 'function') ctx.save();
    roundRectPath(ctx, 1, 1, w - 2, h - 2, 7);
    if (typeof ctx.clip === 'function') ctx.clip();
    rect(ctx, 0, 0, w, h, '#1d5f96');
    var hexR = Math.max(1.1, BASE_HEX * transform.scale * 0.92);
    mapTiles(game).forEach(function (tile) {
      if (!tile) return;
      var state = view.noFog ? 'visible' : tileVisibility(game, tile, humanPid);
      var p = civ.hexToPixel(tile.q, tile.r, BASE_HEX);
      var x = p.x * transform.scale + transform.offsetX;
      var y = p.y * transform.scale + transform.offsetY;
      if (state === 'unexplored') {
        fillHex(ctx, x, y, hexR, '#10141c', 0);
        return;
      }
      var color;
      if (overlay === 'political' && tile.owner != null) {
        color = civ.playerColor(game, tile.owner);
      } else if (overlay === 'appeal') {
        color = appealColor(tileAppeal(game, tile));
      } else if (overlay === 'religion') {
        var pressure = tileReligionPressure(game, tile);
        color = pressure ? religionStyle(pressure.id).color : civ.terrainColor(tile, tile.q, tile.r);
      } else if (tile.owner != null && overlay !== 'terrain') {
        color = mixColor(civ.terrainColor(tile, tile.q, tile.r),
          civ.playerColor(game, tile.owner), 0.52);
      } else {
        color = civ.terrainColor(tile, tile.q, tile.r);
      }
      if (state === 'explored') color = mixColor(color, '#10141c', 0.48);
      fillHex(ctx, x, y, hexR, color, 0);
      if (tile.naturalWonder && state === 'visible') {
        circle(ctx, x, y, Math.max(1.2, hexR * 0.42), '#7fe8d8');
      } else if (tile.wonder && state === 'visible') {
        circle(ctx, x, y, Math.max(1.2, hexR * 0.42), '#f2c531');
      }
    });
    allCities(game).forEach(function (city) {
      if (!city) return;
      var state = view.noFog ? 'visible' : tileVisibility(game, city, humanPid);
      if (state === 'unexplored') return;
      var p = civ.hexToPixel(city.q, city.r, BASE_HEX);
      var x = p.x * transform.scale + transform.offsetX;
      var y = p.y * transform.scale + transform.offsetY;
      var r = city.isCapital ? 4.2 : 3.2;
      circle(ctx, x, y, r, civ.playerColor(game, city.owner));
      ring(ctx, x, y, r, '#ffffff', 1.1);
      if (city.isCapital) star(ctx, x, y, 2.4, 1.05, '#ffffff');
    });
    allUnits(game).forEach(function (unit) {
      if (!unit || unit.dead) return;
      var state = view.noFog ? 'visible' : tileVisibility(game, unit, humanPid);
      if (state !== 'visible' && humanPid != null) return;
      var p = civ.hexToPixel(unit.q, unit.r, BASE_HEX);
      var x = p.x * transform.scale + transform.offsetX;
      var y = p.y * transform.scale + transform.offsetY;
      circle(ctx, x + 2.4, y + 2.4, 1.9, civ.playerColor(game, unit.owner));
      ring(ctx, x + 2.4, y + 2.4, 1.9, 'rgba(255,255,255,0.85)', 0.8);
    });
    if (view.camera) {
      var camera = asCamera(view.camera);
      var viewW = num(view.w || view.width, 960);
      var viewH = num(view.h || view.height, 640);
      var tl = camera.screenToWorld(0, 0, viewW, viewH);
      var br = camera.screenToWorld(viewW, viewH, viewW, viewH);
      var rx = tl.x * transform.scale + transform.offsetX;
      var ry = tl.y * transform.scale + transform.offsetY;
      var rw = (br.x - tl.x) * transform.scale;
      var rh = (br.y - tl.y) * transform.scale;
      rect(ctx, rx, ry, rw, rh, 'rgba(255,255,255,0.08)');
      if (typeof ctx.strokeRect === 'function') {
        setStroke(ctx, 'rgba(255,255,255,0.92)', 1.6);
        ctx.strokeRect(rx, ry, rw, rh);
      }
      [[rx, ry], [rx + rw, ry], [rx, ry + rh], [rx + rw, ry + rh]].forEach(function (corner) {
        circle(ctx, corner[0], corner[1], 2.2, '#ffffff');
      });
    }
    if (typeof ctx.restore === 'function') ctx.restore();
    roundRectPath(ctx, 0.7, 0.7, w - 1.4, h - 1.4, 8);
    setStroke(ctx, 'rgba(255,255,255,0.4)', 1.4);
    ctx.stroke();
    return transform;
  };
  civ.minimapToTile = function (a, b, c, d, e) {
    var x, y, game, w, h;
    if (a && typeof a === 'object' && (a.map || a.tiles)) {
      game = a; x = b; y = c; w = d; h = e;
    } else {
      x = a; y = b; game = c; w = d; h = e;
    }
    var transform = game ? minimapTransform(game, w || (lastMinimapTransform && lastMinimapTransform.w),
      h || (lastMinimapTransform && lastMinimapTransform.h)) : lastMinimapTransform;
    if (!transform) return null;
    var worldX = (num(x) - transform.offsetX) / transform.scale;
    var worldY = (num(y) - transform.offsetY) / transform.scale;
    var hex = civ.pixelToHex(worldX, worldY, BASE_HEX);
    if (game) {
      var bounds = mapBounds(game);
      hex.q = clamp(hex.q, bounds.minQ, bounds.maxQ);
      hex.r = clamp(hex.r, bounds.minR, bounds.maxR);
    }
    return hex;
  };
  civ.minimapTransform = minimapTransform;
  civ.tileToMinimap = function (game, q, r, w, h) {
    var transform = game ? minimapTransform(game, w, h) : lastMinimapTransform;
    if (!transform) return null;
    var p = civ.hexToPixel(q, r, BASE_HEX);
    return {
      x: p.x * transform.scale + transform.offsetX,
      y: p.y * transform.scale + transform.offsetY
    };
  };

  /* ================= 工具提示 ================= */
  function yieldText(yields) {
    return Object.keys(yields).filter(function (k) { return yields[k] > 0; })
      .map(function (k) {
        var style = YIELD_STYLE[k] || { label: k, icon: '●' };
        return style.icon + ' ' + style.label + ' +' + yields[k];
      }).join('、');
  }
  civ.tileTooltip = function (game, q, r, humanPid) {
    if (q && typeof q === 'object') {
      humanPid = r;
      r = q.r;
      q = q.q;
    }
    var tile = getTile(game, q, r);
    if (!tile) return ['未知地形'];
    var state = humanPid == null ? 'visible' : tileVisibility(game, tile, humanPid);
    if (state === 'unexplored') return ['未探索區域', '派遣單位前往探索'];
    var lines = [];
    var title = civ.terrainLabel(tile);
    if (tile.hills) title += '（丘陵）';
    var feature = civ.featureLabel(tile);
    if (feature) title += '・' + feature;
    lines.push(title);
    if (state === 'explored') lines.push('（已探索，目前無視野）');
    var yields = yieldText(tileYields(game, tile));
    if (yields) lines.push('產出：' + yields);
    else lines.push('產出：無');
    if (tile.resource) {
      var rStyle = resourceStyle(tile.resource);
      var rDef = dataDef('RESOURCES', tile.resource);
      var kindLabel = rDef && rDef.kind ? str(rDef.kind) : '';
      lines.push('資源：' + rStyle.label + (kindLabel ? '（' + kindLabel + '）' : ''));
    }
    if (tile.improvement) {
      lines.push('改良設施：' + civ.improvementLabel(tile.improvement) +
        (tile.pillaged ? '（已被掠奪）' : ''));
    }
    if (tile.district) {
      lines.push('區域：' + civ.districtLabel(tile.district) +
        (tile.pillaged ? '（已被掠奪）' : ''));
      var city = tile.cityId != null ? cityById(game, tile.cityId) : cityAtTile(game, tile);
      if (city) lines.push('隸屬城市：' + str(city.name || '未命名城市'));
    }
    if (tile.wonder) lines.push('奇觀：★ ' + civ.wonderLabel(tile.wonder));
    if (tile.naturalWonder) lines.push('自然奇觀：✦ ' + civ.naturalWonderLabel(tile.naturalWonder));
    if (tile.owner != null) {
      lines.push('領土：' + civ.playerName(game, tile.owner));
    } else {
      lines.push('領土：無主之地');
    }
    var defense = tileDefense(game, tile);
    if (defense !== 0) {
      lines.push('防禦加成：' + (defense > 0 ? '+' : '') + defense);
    }
    lines.push('移動消耗：' + movementCost(tile) + (tile.road ? '（道路）' : ''));
    if (tile.river) lines.push('河流：跨越河流攻擊有懲罰');
    var appeal = tileAppeal(game, tile);
    lines.push('魅力：' + (appeal > 0 ? '+' : '') + appeal + '（' + appealLabel(appeal) + '）');
    var pressure = tileReligionPressure(game, tile);
    if (pressure) {
      lines.push('宗教壓力：' + religionStyle(pressure.id).label + ' ' + Math.round(pressure.value));
    }
    var units = unitsAtTile(game, q, r);
    if (units.length && state === 'visible') {
      lines.push('單位：' + units.map(function (u) {
        return civ.unitLabel(u) + '（' + civ.playerName(game, u.owner) + '）';
      }).join('、'));
    }
    lines.push('座標：(' + q + ', ' + r + ')');
    return lines;
  };
  civ.unitTooltip = function (game, unit) {
    if (!unit) return ['未知單位'];
    if (typeof unit !== 'object') unit = unitById(game, unit);
    if (!unit) return ['未知單位'];
    var def = dataDef('UNITS', unit.type);
    var lines = [];
    lines.push(civ.unitIcon(unit) + ' ' + str(unit.name || civ.unitLabel(unit)));
    lines.push('所屬：' + civ.playerName(game, unit.owner));
    lines.push('類型：' + (UNIT_CLASS_STYLE[unitClass(unit)] || {}).label);
    var maxHp = unitMaxHp(unit);
    lines.push('生命：' + Math.round(num(unit.hp, maxHp)) + ' / ' + Math.round(maxHp));
    var strength = unit.strength != null ? unit.strength : (def && def.strength);
    var ranged = unit.rangedStrength != null ? unit.rangedStrength : (def && def.rangedStrength);
    var range = unit.range != null ? unit.range : (def && def.range);
    if (strength != null) lines.push('近戰強度：' + strength);
    if (ranged != null) lines.push('遠程強度：' + ranged + (range != null ? '（射程 ' + range + '）' : ''));
    var maxMoves = unitMaxMoves(unit);
    lines.push('移動力：' + num(unit.moves, maxMoves) + ' / ' + maxMoves);
    if (unit.fortified) lines.push('狀態：駐紮中（防禦加成）');
    if (unit.embarked) lines.push('狀態：已登船');
    if (unit.sleeping || unit.sleep) lines.push('狀態：休眠');
    if (unit.alert) lines.push('狀態：警戒');
    if (unit.charges != null) lines.push('剩餘次數：' + unit.charges);
    if (unit.promotions && unit.promotions.length) {
      lines.push('晉升：' + unit.promotions.map(function (p) {
        var pDef = dataDef('PROMOTIONS', p);
        return pDef ? defLabel(pDef, normalizeId(p)) : normalizeId(p);
      }).join('、'));
    }
    if (unit.experience != null) lines.push('經驗值：' + unit.experience);
    var upkeep = unit.upkeep != null ? unit.upkeep : (def && def.upkeep);
    if (upkeep) lines.push('維護費：◉ ' + upkeep + ' / 回合');
    return lines;
  };
  civ.cityTooltip = function (game, city) {
    if (!city) return ['未知城市'];
    if (typeof city !== 'object') city = cityById(game, city);
    if (!city) return ['未知城市'];
    var lines = [];
    lines.push((city.isCapital ? '★ ' : '⌂ ') + str(city.name || '未命名城市') +
      (city.isCapital ? '（首都）' : ''));
    lines.push('所屬：' + civ.playerName(game, city.owner));
    lines.push('人口：' + num(city.pop != null ? city.pop : city.population, 1));
    var maxHp = num(city.maxHp, 200) || 200;
    lines.push('城市生命：' + Math.round(num(city.hp, maxHp)) + ' / ' + Math.round(maxHp));
    if (city.defense != null || city.strength != null) {
      lines.push('城市防禦：' + num(city.defense != null ? city.defense : city.strength));
    }
    var yields = city.yields || city.output;
    if (yields && typeof yields === 'object') {
      var textValue = yieldText(yields);
      if (textValue) lines.push('每回合產出：' + textValue);
    }
    var item = cityProductionItem(city);
    if (item) {
      var progress = productionProgress(item);
      var turns = typeof item === 'object' ? (item.turnsLeft != null ? item.turnsLeft : item.turns) : null;
      lines.push('正在生產：' + productionIcon(item) + ' ' + productionLabel(item) +
        (turns != null ? '（約 ' + turns + ' 回合）' : '') +
        (progress != null ? '（' + Math.round(progress * 100) + '%）' : ''));
    } else {
      lines.push('正在生產：無');
    }
    var districts = arr(city.districts);
    if (districts.length) {
      lines.push('區域：' + districts.map(function (d) {
        return civ.districtLabel(typeof d === 'object' ? (d.type || d.id) : d);
      }).join('、'));
    }
    var religion = cityReligion(city);
    if (religion) lines.push('主要宗教：' + religionStyle(religion).icon + ' ' + religionStyle(religion).label);
    if (city.housing != null) lines.push('住房：' + city.housing);
    if (city.amenities != null) lines.push('宜居度：' + city.amenities);
    if (city.loyalty != null) lines.push('忠誠度：' + Math.round(city.loyalty) + ' / 100');
    if (city.underSiege || city.besieged) lines.push('⚔ 城市正被圍攻！');
    if (city.occupied) lines.push('狀態：被佔領');
    return lines;
  };

  /* ================= 圖例 ================= */
  civ.legendItems = function (overlay, game) {
    var mode = normalizeId(overlay || 'none');
    if (mode === 'yields') {
      return ['food', 'production', 'gold', 'science', 'culture', 'faith'].map(function (kind) {
        var style = YIELD_STYLE[kind];
        return { color: style.color, icon: style.icon, label: style.label };
      });
    }
    if (mode === 'appeal') {
      return [
        { color: appealColor(5), icon: '❀', label: '令人驚嘆（+4 以上）' },
        { color: appealColor(3), icon: '❀', label: '迷人（+2 至 +3）' },
        { color: appealColor(0), icon: '●', label: '普通（0 至 +1）' },
        { color: appealColor(-2), icon: '●', label: '不吸引人（-1 至 -2）' },
        { color: appealColor(-4), icon: '✕', label: '令人反感（-3 以下）' }
      ];
    }
    if (mode === 'religion') {
      var religions = dataTable('RELIGIONS');
      if (religions && Object.keys(religions).length) {
        return Object.keys(religions).map(function (id) {
          var style = religionStyle(id);
          return { color: style.color, icon: style.icon, label: style.label };
        });
      }
      return Object.keys(RELIGION_STYLE).map(function (id) {
        var style = RELIGION_STYLE[id];
        return { color: style.color, icon: style.icon, label: style.label };
      });
    }
    if (mode === 'political') {
      var items = [];
      if (game) {
        allPlayers(game).forEach(function (player) {
          if (!player) return;
          items.push({
            color: civ.playerColor(player),
            icon: player.isCapital ? '★' : '●',
            label: str(player.nameZh || player.name || ('玩家 ' + player.id))
          });
        });
      }
      items.push({ color: '#343a42', icon: '●', label: '無主之地' });
      items.push({ color: '#f2c531', icon: '★', label: '首都' });
      items.push({ color: '#ffffff', icon: '⌂', label: '城市' });
      return items;
    }
    if (mode === 'strategic') {
      return [
        { color: TERRAIN_STYLE.grassland.base, icon: '●', label: '草原' },
        { color: TERRAIN_STYLE.plains.base, icon: '●', label: '平原' },
        { color: TERRAIN_STYLE.desert.base, icon: '●', label: '沙漠' },
        { color: TERRAIN_STYLE.ocean.base, icon: '≈', label: '海洋' },
        { color: TERRAIN_STYLE.mountain.base, icon: '▲', label: '山脈' },
        { color: '#2f6626', icon: '🌲', label: '森林' },
        { color: '#f2c531', icon: '★', label: '奇觀' },
        { color: '#7fe8d8', icon: '✦', label: '自然奇觀' }
      ];
    }
    var terrainItems = Object.keys(TERRAIN_STYLE).map(function (id) {
      return {
        color: TERRAIN_STYLE[id].base,
        icon: TERRAIN_STYLE[id].water ? '≈' : id === 'mountain' ? '▲' : '●',
        label: TERRAIN_STYLE[id].label
      };
    });
    terrainItems.push({ color: '#2f6626', icon: '🌲', label: '森林' });
    terrainItems.push({ color: '#1f7a4d', icon: '🌴', label: '雨林' });
    terrainItems.push({ color: '#10141c', icon: '?', label: '未探索' });
    terrainItems.push({ color: '#3a465c', icon: '◐', label: '已探索（無視野）' });
    return terrainItems;
  };

  /* ================= 預先渲染地形 ================= */
  var prerenderCache = null;
  civ.prerenderTerrain = function (game, opts) {
    if (typeof document === 'undefined' || !document || typeof document.createElement !== 'function') {
      return null;
    }
    if (!game || !game.map) return null;
    opts = opts || {};
    var scale = clamp(num(opts.scale, 0.5), 0.08, 1.5);
    var size = BASE_HEX * scale;
    var bounds = worldBounds(game, BASE_HEX);
    var width = Math.ceil(bounds.width * scale) + 4;
    var height = Math.ceil(bounds.height * scale) + 4;
    if (width > 8192 || height > 8192) return null;
    var cacheKey = mapTiles(game).length + '|' + width + 'x' + height + '|' + num(game.turn);
    if (!opts.force && prerenderCache && prerenderCache.key === cacheKey &&
        prerenderCache.game === game) {
      return prerenderCache.canvas;
    }
    var canvas;
    try {
      canvas = document.createElement('canvas');
    } catch (err) {
      return null;
    }
    if (!canvas || typeof canvas.getContext !== 'function') return null;
    canvas.width = width;
    canvas.height = height;
    var ctx = canvas.getContext('2d');
    if (!ctx) return null;
    rect(ctx, 0, 0, width, height, '#173d5c');
    mapTiles(game).forEach(function (tile) {
      if (!tile) return;
      var p = civ.hexToPixel(tile.q, tile.r, BASE_HEX);
      var x = (p.x - bounds.minX) * scale + 2;
      var y = (p.y - bounds.minY) * scale + 2;
      drawTerrainBase(ctx, game, tile, x, y, size, 0, false);
      drawFeature(ctx, game, tile, x, y, size, 0);
      drawRiver(ctx, tile, x, y, size, 0);
    });
    /* 髒區說明：地形變更（砍伐、洪水、火山）時呼叫 force 或 clearPrerender 重建 */
    canvas.__civPrerender = {
      scale: scale, bounds: bounds, width: width, height: height,
      dirtyNote: '地形變更後以 {force:true} 重新預渲染'
    };
    prerenderCache = { key: cacheKey, game: game, canvas: canvas };
    return canvas;
  };
  civ.clearPrerender = function () { prerenderCache = null; };
  civ.drawPrerenderedTerrain = function (ctx, canvas, camera, viewW, viewH) {
    if (!ctx || !canvas || !canvas.__civPrerender) return false;
    if (typeof ctx.drawImage !== 'function') return false;
    var info = canvas.__civPrerender;
    var cam = asCamera(camera);
    var tl = cam.screenToWorld(0, 0, viewW, viewH);
    var br = cam.screenToWorld(viewW, viewH, viewW, viewH);
    var sx = (tl.x - info.bounds.minX) * info.scale;
    var sy = (tl.y - info.bounds.minY) * info.scale;
    var sw = (br.x - tl.x) * info.scale;
    var sh = (br.y - tl.y) * info.scale;
    ctx.drawImage(canvas, sx, sy, sw, sh, 0, 0, viewW, viewH);
    return true;
  };

  /* ================= 其他公開 API ================= */
  civ.TERRAIN_STYLE = TERRAIN_STYLE;
  civ.FEATURE_STYLE = FEATURE_STYLE;
  civ.DISTRICT_STYLE = DISTRICT_STYLE;
  civ.UNIT_CLASS_STYLE = UNIT_CLASS_STYLE;
  civ.YIELD_STYLE = YIELD_STYLE;
  civ.ERA_PALETTES = ERA_PALETTES;
  civ.RESOURCE_STYLE = RESOURCE_STYLE;
  civ.eraPalette = eraPalette;
  civ.drawTerrainTile = function (ctx, game, tile, cx, cy, size, time) {
    drawTerrainBase(ctx, game, tile, cx, cy, size, time || 0, false);
    drawFeature(ctx, game, tile, cx, cy, size, time || 0);
  };
  civ.drawHex = function (ctx, cx, cy, size, fill, stroke, width) {
    if (fill) fillHex(ctx, cx, cy, size, fill, 0);
    if (stroke) strokeHex(ctx, cx, cy, size, stroke, width || 1.5, 0.6);
  };
  civ.renderVersion = '1.0.0';
})();
