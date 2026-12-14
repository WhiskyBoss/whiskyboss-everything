var KOS = globalThis.KOS || (globalThis.KOS = {});
(function () {
  'use strict';
  var RPG = KOS.rpg = KOS.rpg || {};

  /* ============================================================
     WhiskyBoss Everything — RPG 核心 (rpg-core)
     純邏輯、零外部相依；載入時不碰 DOM / localStorage，
     可在 Node vm 以 stub KOS 載入。跨檔相依（例如物品系統的
     RPG.itemStats）一律在呼叫時才解析，載入順序不受限。
     UI 文字為 zh-TW。所有數值皆為遊戲內示意平衡值。
     ============================================================ */

  var TAU = Math.PI * 2;
  var DEG2RAD = Math.PI / 180;
  var RAD2DEG = 180 / Math.PI;

  RPG.VERSION = '1.0.0';
  RPG.MAX_LEVEL = 60;
  RPG.MAX_PROFESSION_LEVEL = 50;

  /* ---------------- 基本數值工具 ---------------- */

  function isNumber(v) {
    return typeof v === 'number' && isFinite(v);
  }

  function toNumber(v, fallback) {
    var n = Number(v);
    return isFinite(n) ? n : (fallback || 0);
  }

  // 將數值夾在 [min, max]；min > max 時自動交換，避免呼叫端出錯。
  function clamp(v, min, max) {
    if (min > max) { var t = min; min = max; max = t; }
    v = toNumber(v, min);
    if (v < min) return min;
    if (v > max) return max;
    return v;
  }

  function clamp01(v) {
    return clamp(v, 0, 1);
  }

  function clampInt(v, min, max) {
    return Math.round(clamp(v, min, max));
  }

  function lerp(a, b, t) {
    return a + (b - a) * t;
  }

  function lerpClamped(a, b, t) {
    return a + (b - a) * clamp01(t);
  }

  function inverseLerp(a, b, v) {
    if (a === b) return 0;
    return (v - a) / (b - a);
  }

  function remap(v, inMin, inMax, outMin, outMax) {
    return lerp(outMin, outMax, inverseLerp(inMin, inMax, v));
  }

  function sign(v) {
    if (v > 0) return 1;
    if (v < 0) return -1;
    return 0;
  }

  // 往目標移動至多 step，不會 overshoot（移動/追蹤常用）。
  function moveTowards(current, target, step) {
    var diff = target - current;
    if (Math.abs(diff) <= step) return target;
    return current + sign(diff) * step;
  }

  function smoothstep(edge0, edge1, x) {
    var t = clamp01(inverseLerp(edge0, edge1, x));
    return t * t * (3 - 2 * t);
  }

  function smootherstep(edge0, edge1, x) {
    var t = clamp01(inverseLerp(edge0, edge1, x));
    return t * t * t * (t * (t * 6 - 15) + 10);
  }

  function roundTo(v, places) {
    var f = Math.pow(10, places || 0);
    return Math.round(v * f) / f;
  }

  function floorTo(v, step) {
    if (!step) return Math.floor(v);
    return Math.floor(v / step) * step;
  }

  function ceilTo(v, step) {
    if (!step) return Math.ceil(v);
    return Math.ceil(v / step) * step;
  }

  // 百分比字串：0.253 -> "25.3%"；places 預設 1。
  function formatPercent(fraction, places) {
    var p = (places == null ? 1 : places);
    return (toNumber(fraction) * 100).toFixed(p) + '%';
  }

  // 千分位 + 大數縮寫：1234567 -> "1,234,567"；compact 時 "123.5萬"。
  function formatNumber(n, compact) {
    n = toNumber(n);
    var neg = n < 0;
    var abs = Math.abs(n);
    var out;
    if (compact && abs >= 100000000) {
      out = roundTo(abs / 100000000, 2) + '億';
    } else if (compact && abs >= 10000) {
      out = roundTo(abs / 10000, 1) + '萬';
    } else if (abs >= 1000) {
      out = String(Math.round(abs)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    } else if (abs % 1 !== 0) {
      out = String(roundTo(abs, 1));
    } else {
      out = String(abs);
    }
    return (neg ? '-' : '') + out;
  }

  // 秒數 -> "1:05" 或 "1:02:03"（冷卻/持續時間顯示）。
  function formatDuration(sec) {
    sec = Math.max(0, Math.floor(toNumber(sec)));
    var h = Math.floor(sec / 3600);
    var m = Math.floor((sec % 3600) / 60);
    var s = sec % 60;
    function pad(x) { return (x < 10 ? '0' : '') + x; }
    if (h > 0) return h + ':' + pad(m) + ':' + pad(s);
    return m + ':' + pad(s);
  }

  // 長時間 -> zh-TW「2 小時 15 分」；遊玩時間統計用。
  function formatPlayTime(sec) {
    sec = Math.max(0, Math.floor(toNumber(sec)));
    var d = Math.floor(sec / 86400);
    var h = Math.floor((sec % 86400) / 3600);
    var m = Math.floor((sec % 3600) / 60);
    var parts = [];
    if (d > 0) parts.push(d + ' 天');
    if (h > 0) parts.push(h + ' 小時');
    if (m > 0 || parts.length === 0) parts.push(m + ' 分鐘');
    return parts.join(' ');
  }

  var ROMAN_TABLE = [
    [1000, 'M'], [900, 'CM'], [500, 'D'], [400, 'CD'],
    [100, 'C'], [90, 'XC'], [50, 'L'], [40, 'XL'],
    [10, 'X'], [9, 'IX'], [5, 'V'], [4, 'IV'], [1, 'I']
  ];

  function romanize(n) {
    n = Math.floor(toNumber(n));
    if (n <= 0) return '';
    if (n > 3999) return String(n);
    var out = '';
    for (var i = 0; i < ROMAN_TABLE.length; i++) {
      while (n >= ROMAN_TABLE[i][0]) {
        out += ROMAN_TABLE[i][1];
        n -= ROMAN_TABLE[i][0];
      }
    }
    return out;
  }

  /* ---------------- 幾何 ---------------- */

  function dist2(ax, ay, bx, by) {
    // 支援 dist2(x1,y1,x2,y2) 與 dist2({x,y},{x,y}) 兩種呼叫。
    if (ax && typeof ax === 'object') {
      var dx0 = ax.x - ay.x;
      var dy0 = ax.y - ay.y;
      return dx0 * dx0 + dy0 * dy0;
    }
    var dx = ax - bx;
    var dy = ay - by;
    return dx * dx + dy * dy;
  }

  function dist(ax, ay, bx, by) {
    return Math.sqrt(dist2(ax, ay, bx, by));
  }

  function manhattan(ax, ay, bx, by) {
    if (ax && typeof ax === 'object') {
      return Math.abs(ax.x - ay.x) + Math.abs(ax.y - ay.y);
    }
    return Math.abs(ax - bx) + Math.abs(ay - by);
  }

  // 從 a 指向 b 的角度（弧度，-PI..PI）。
  function angleTo(ax, ay, bx, by) {
    if (ax && typeof ax === 'object') {
      return Math.atan2(ay.y - ax.y, ay.x - ax.x);
    }
    return Math.atan2(by - ay, bx - ax);
  }

  // 將角度正規化到 [-PI, PI)。
  function wrapAngle(a) {
    a = a % TAU;
    if (a >= Math.PI) a -= TAU;
    if (a < -Math.PI) a += TAU;
    return a;
  }

  // 兩角度的最短有號差（b - a，正規化）。
  function angleDiff(a, b) {
    return wrapAngle(b - a);
  }

  // 朝目標角度轉動至多 maxStep 弧度（敵人轉向/瞄準用）。
  function turnTowards(current, target, maxStep) {
    var diff = angleDiff(current, target);
    if (Math.abs(diff) <= maxStep) return wrapAngle(target);
    return wrapAngle(current + sign(diff) * maxStep);
  }

  function pointInCircle(px, py, cx, cy, r) {
    return dist2(px, py, cx, cy) <= r * r;
  }

  // 點是否落在以 (ox,oy) 為頂點、方向 dir、半角 halfAngle、長度 len 的扇形內。
  function pointInCone(px, py, ox, oy, dir, halfAngle, len) {
    var d = dist(px, py, ox, oy);
    if (d > len) return false;
    if (d < 0.0001) return true;
    var a = Math.atan2(py - oy, px - ox);
    return Math.abs(angleDiff(dir, a)) <= halfAngle;
  }

  // 點到線段的最短距離（直線技能判定用）。
  function distToSegment(px, py, ax, ay, bx, by) {
    var abx = bx - ax;
    var aby = by - ay;
    var len2 = abx * abx + aby * aby;
    var t = 0;
    if (len2 > 0) {
      t = clamp01(((px - ax) * abx + (py - ay) * aby) / len2);
    }
    var cx = ax + abx * t;
    var cy = ay + aby * t;
    return dist(px, py, cx, cy);
  }

  function pointInRect(px, py, rx, ry, rw, rh) {
    return px >= rx && px <= rx + rw && py >= ry && py <= ry + rh;
  }

  // 八方向名稱（面向顯示/小地圖用）；angle 為弧度，0 = 東。
  var DIRECTION_NAMES = ['東', '東南', '南', '西南', '西', '西北', '北', '東北'];
  function directionName(angle) {
    var idx = Math.round(wrapAngle(angle) / (Math.PI / 4));
    idx = ((idx % 8) + 8) % 8;
    return DIRECTION_NAMES[idx];
  }

  /* ---------------- 物件 / 陣列 ---------------- */

  function deepClone(value) {
    if (value === null || typeof value !== 'object') return value;
    if (Array.isArray(value)) {
      var arr = new Array(value.length);
      for (var i = 0; i < value.length; i++) arr[i] = deepClone(value[i]);
      return arr;
    }
    var out = {};
    for (var k in value) {
      if (Object.prototype.hasOwnProperty.call(value, k)) {
        out[k] = deepClone(value[k]);
      }
    }
    return out;
  }

  // 深層合併 defaults 到 target 的複本：target 有值優先，缺的補上。
  // 存檔 backfill 用；陣列以 target 為準不合併。
  function mergeDefaults(target, defaults) {
    var out = deepClone(defaults || {});
    if (!target || typeof target !== 'object') return out;
    for (var k in target) {
      if (!Object.prototype.hasOwnProperty.call(target, k)) continue;
      var tv = target[k];
      var dv = out[k];
      if (tv && dv && typeof tv === 'object' && typeof dv === 'object' &&
          !Array.isArray(tv) && !Array.isArray(dv)) {
        out[k] = mergeDefaults(tv, dv);
      } else if (tv !== undefined) {
        out[k] = deepClone(tv);
      }
    }
    return out;
  }

  function sumBy(arr, fn) {
    var total = 0;
    for (var i = 0; i < (arr || []).length; i++) total += toNumber(fn(arr[i], i));
    return total;
  }

  function groupBy(arr, keyFn) {
    var out = {};
    (arr || []).forEach(function (item, i) {
      var key = keyFn(item, i);
      if (!out[key]) out[key] = [];
      out[key].push(item);
    });
    return out;
  }

  function unique(arr) {
    var seen = {};
    var out = [];
    (arr || []).forEach(function (v) {
      var key = typeof v + ':' + String(v);
      if (!seen[key]) { seen[key] = true; out.push(v); }
    });
    return out;
  }

  function removeFromArray(arr, item) {
    var idx = arr ? arr.indexOf(item) : -1;
    if (idx >= 0) arr.splice(idx, 1);
    return idx >= 0;
  }

  // 加權挑選：entries 為 [{value, weight}]，rand 為 [0,1) 隨機數。
  // 權重 <= 0 的項目永遠不會被選中；全部無效時回傳 null。
  function pickWeighted(entries, rand) {
    if (!entries || entries.length === 0) return null;
    var total = 0;
    var i;
    for (i = 0; i < entries.length; i++) {
      var w = toNumber(entries[i].weight);
      if (w > 0) total += w;
    }
    if (total <= 0) return null;
    var roll = clamp01(rand == null ? Math.random() : rand) * total;
    for (i = 0; i < entries.length; i++) {
      var weight = toNumber(entries[i].weight);
      if (weight <= 0) continue;
      roll -= weight;
      if (roll < 0) return entries[i].value;
    }
    return entries[entries.length - 1].value;
  }

  /* ---------------- ID ---------------- */

  var uidCounter = 0;
  // 單調遞增 + 時間 + 隨機尾碼；同毫秒內也不重複。
  function uid(prefix) {
    uidCounter = (uidCounter + 1) % 0xffffff;
    var time = Date.now().toString(36);
    var rand = Math.floor(Math.random() * 0xffffff).toString(36);
    var seq = uidCounter.toString(36);
    return (prefix || 'id') + '_' + time + seq + rand;
  }

  /* ---------------- 字串 ---------------- */

  function trimName(name, maxLen) {
    var s = String(name == null ? '' : name).replace(/\s+/g, ' ').trim();
    var limit = maxLen || 16;
    if (s.length > limit) s = s.slice(0, limit);
    return s;
  }

  // 簡單 {key} 模板替換，技能說明/任務文字共用。
  function formatTemplate(template, values) {
    return String(template).replace(/\{(\w+)\}/g, function (match, key) {
      return values && values[key] != null ? String(values[key]) : match;
    });
  }

  // 字串雜湊（FNV-1a 32-bit）：把名字/種子字串轉成數字種子。
  function hashString(str) {
    var h = 0x811c9dc5;
    var s = String(str == null ? '' : str);
    for (var i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
    return h >>> 0;
  }

  function seedFrom(value) {
    if (isNumber(value)) return Math.floor(value) >>> 0;
    if (typeof value === 'string' && value.length > 0) return hashString(value);
    return (Math.random() * 0xffffffff) >>> 0;
  }

  RPG.utils = {
    clamp: clamp,
    clamp01: clamp01,
    clampInt: clampInt,
    lerp: lerp,
    lerpClamped: lerpClamped,
    inverseLerp: inverseLerp,
    remap: remap,
    sign: sign,
    moveTowards: moveTowards,
    smoothstep: smoothstep,
    smootherstep: smootherstep,
    roundTo: roundTo,
    floorTo: floorTo,
    ceilTo: ceilTo,
    formatNumber: formatNumber,
    formatPercent: formatPercent,
    formatDuration: formatDuration,
    formatPlayTime: formatPlayTime,
    romanize: romanize,
    dist: dist,
    dist2: dist2,
    manhattan: manhattan,
    angleTo: angleTo,
    wrapAngle: wrapAngle,
    angleDiff: angleDiff,
    turnTowards: turnTowards,
    pointInCircle: pointInCircle,
    pointInCone: pointInCone,
    distToSegment: distToSegment,
    pointInRect: pointInRect,
    directionName: directionName,
    deepClone: deepClone,
    mergeDefaults: mergeDefaults,
    sumBy: sumBy,
    groupBy: groupBy,
    unique: unique,
    removeFromArray: removeFromArray,
    pickWeighted: pickWeighted,
    uid: uid,
    trimName: trimName,
    formatTemplate: formatTemplate,
    hashString: hashString,
    seedFrom: seedFrom,
    isNumber: isNumber,
    toNumber: toNumber,
    DEG2RAD: DEG2RAD,
    RAD2DEG: RAD2DEG,
    TAU: TAU
  };

  /* ============================================================
     確定性隨機數 — mulberry32
     同一種子永遠產生同一序列；地圖生成/掉落/測試皆可重現。
     rng.state 暴露目前內部狀態，可存檔後以 makeRng(state) 續跑
     （注意：state 是推進後的狀態，續跑序列與原序列一致）。
     ============================================================ */

  function makeRng(seed) {
    var state = seedFrom(seed);
    // mulberry32 對 0 種子仍可運作，但先擾動避免開頭序列過於規律。
    if (state === 0) state = 0x9e3779b9;

    var rng = {};

    function next() {
      state = (state + 0x6d2b79f5) | 0;
      var t = state;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      rng.state = state >>> 0;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    }

    rng.next = next;
    rng.state = state >>> 0;
    rng.seed = rng.state;

    // [a, b] 含端點的整數；a > b 自動交換。
    rng.int = function (a, b) {
      a = Math.ceil(toNumber(a));
      b = Math.floor(toNumber(b));
      if (a > b) { var t = a; a = b; b = t; }
      return a + Math.floor(next() * (b - a + 1));
    };

    // [a, b) 浮點數。
    rng.range = function (a, b) {
      a = toNumber(a);
      b = toNumber(b);
      return a + next() * (b - a);
    };

    rng.pick = function (arr) {
      if (!arr || arr.length === 0) return null;
      return arr[Math.floor(next() * arr.length)];
    };

    // p 為 [0,1] 機率；p >= 1 必中、p <= 0 必不中（不消耗隨機數？仍消耗以保序列穩定）。
    rng.chance = function (p) {
      return next() < clamp01(toNumber(p));
    };

    // Fisher-Yates，回傳新陣列不改原陣列。
    rng.shuffle = function (arr) {
      var out = (arr || []).slice();
      for (var i = out.length - 1; i > 0; i--) {
        var j = Math.floor(next() * (i + 1));
        var t = out[i];
        out[i] = out[j];
        out[j] = t;
      }
      return out;
    };

    // 不重複抽 n 個（n 超過長度時回傳全部洗牌）。
    rng.sample = function (arr, n) {
      var shuffled = rng.shuffle(arr || []);
      return shuffled.slice(0, clampInt(n, 0, shuffled.length));
    };

    rng.weighted = function (entries) {
      return pickWeighted(entries, next());
    };

    // 常態分布（Box-Muller），傷害浮動/生成參數用。
    var spare = null;
    rng.gaussian = function (mean, stddev) {
      mean = toNumber(mean);
      stddev = stddev == null ? 1 : toNumber(stddev);
      if (spare !== null) {
        var v = spare;
        spare = null;
        return mean + v * stddev;
      }
      var u = 0;
      var w = 0;
      do {
        u = next() * 2 - 1;
        w = next() * 2 - 1;
      } while (u * u + w * w >= 1 || (u === 0 && w === 0));
      var mul = Math.sqrt(-2 * Math.log(u * u + w * w) / (u * u + w * w));
      spare = w * mul;
      return mean + u * mul * stddev;
    };

    // 在 [center*(1-spread), center*(1+spread)] 浮動，傷害骰常用。
    rng.variance = function (center, spread) {
      var s = spread == null ? 0.1 : Math.abs(toNumber(spread));
      return center * (1 + (next() * 2 - 1) * s);
    };

    // 擲一顆 sides 面骰，回傳 1..sides。
    rng.die = function (sides) {
      sides = Math.max(1, Math.floor(toNumber(sides, 6)));
      return 1 + Math.floor(next() * sides);
    };

    // 從目前狀態衍生子 RNG（子系統各自獨立但可重現）。
    rng.fork = function (salt) {
      var childSeed = (state ^ hashString(String(salt == null ? '' : salt))) >>> 0;
      next();
      return makeRng(childSeed);
    };

    rng.reset = function (newSeed) {
      state = seedFrom(newSeed == null ? rng.seed : newSeed);
      if (state === 0) state = 0x9e3779b9;
      rng.state = state >>> 0;
      spare = null;
      return rng;
    };

    return rng;
  }

  RPG.makeRng = makeRng;

  // 把各種輸入正規化成 rng 物件：rng 本身 / 函式 / 種子數字 / 字串 / null。
  function asRng(input) {
    if (input && typeof input.next === 'function') return input;
    if (typeof input === 'function') {
      var fn = input;
      return {
        next: function () { return clamp01(fn()); },
        int: function (a, b) {
          a = Math.ceil(a); b = Math.floor(b);
          if (a > b) { var t = a; a = b; b = t; }
          return a + Math.floor(clamp01(fn()) * (b - a + 1));
        },
        range: function (a, b) { return a + clamp01(fn()) * (b - a); },
        pick: function (arr) {
          if (!arr || arr.length === 0) return null;
          return arr[Math.floor(clamp01(fn()) * arr.length)];
        },
        chance: function (p) { return clamp01(fn()) < clamp01(p); },
        shuffle: function (arr) { return makeRng(Math.floor(fn() * 1e9)).shuffle(arr); },
        weighted: function (entries) { return pickWeighted(entries, clamp01(fn())); },
        state: 0
      };
    }
    return makeRng(input);
  }
  RPG.asRng = asRng;

  /* ---------------- 骰子記法 ---------------- */

  // 解析 "2d6+3"、"1d20"、"3d8-2"、"d6"；失敗回傳 null。
  function parseDice(notation) {
    if (typeof notation !== 'string') return null;
    var m = notation.trim().toLowerCase().match(/^(\d*)d(\d+)([+-]\d+)?$/);
    if (!m) return null;
    var count = m[1] === '' ? 1 : parseInt(m[1], 10);
    var sides = parseInt(m[2], 10);
    var modifier = m[3] ? parseInt(m[3], 10) : 0;
    if (count < 1 || count > 100 || sides < 2 || sides > 1000) return null;
    return {
      count: count,
      sides: sides,
      modifier: modifier,
      min: count + modifier,
      max: count * sides + modifier,
      average: count * (sides + 1) / 2 + modifier,
      notation: count + 'd' + sides +
        (modifier > 0 ? '+' + modifier : modifier < 0 ? String(modifier) : '')
    };
  }

  function rollDice(rngInput, notation) {
    var parsed = typeof notation === 'string' ? parseDice(notation) : notation;
    if (!parsed) return { total: 0, rolls: [], modifier: 0, notation: null };
    var rng = asRng(rngInput);
    var rolls = [];
    var total = parsed.modifier;
    for (var i = 0; i < parsed.count; i++) {
      var roll = rng.int(1, parsed.sides);
      rolls.push(roll);
      total += roll;
    }
    return {
      total: total,
      rolls: rolls,
      modifier: parsed.modifier,
      notation: parsed.notation,
      isCritical: parsed.count === 1 && rolls[0] === parsed.sides,
      isFumble: parsed.count === 1 && rolls[0] === 1
    };
  }

  RPG.parseDice = parseDice;
  RPG.rollDice = rollDice;

  /* ============================================================
     元素與相剋
     相剋環：火 > 冰 > 自然 > 閃電 > 火（克制 1.25 倍、被克 0.8 倍）
     神聖 <-> 暗影 互克；毒克自然、被火克；物理無相剋。
     抗性以分數表示（0.2 = 減傷 20%），上限見 derivedStats。
     ============================================================ */

  var ELEMENT_DEFS = [
    { id: 'physical', name: '物理', icon: '⚔️', color: '#c9c9c9',
      strongAgainst: [], weakAgainst: [] },
    { id: 'fire', name: '火焰', icon: '🔥', color: '#ff7043',
      strongAgainst: ['ice', 'poison'], weakAgainst: ['lightning'] },
    { id: 'ice', name: '冰霜', icon: '❄️', color: '#4fc3f7',
      strongAgainst: ['nature'], weakAgainst: ['fire'] },
    { id: 'lightning', name: '閃電', icon: '⚡', color: '#ffee58',
      strongAgainst: ['fire'], weakAgainst: ['nature'] },
    { id: 'nature', name: '自然', icon: '🌿', color: '#81c784',
      strongAgainst: ['lightning'], weakAgainst: ['ice', 'poison'] },
    { id: 'poison', name: '劇毒', icon: '☠️', color: '#aed581',
      strongAgainst: ['nature'], weakAgainst: ['fire'] },
    { id: 'holy', name: '神聖', icon: '✨', color: '#fff59d',
      strongAgainst: ['shadow'], weakAgainst: ['shadow'] },
    { id: 'shadow', name: '暗影', icon: '🌑', color: '#9575cd',
      strongAgainst: ['holy'], weakAgainst: ['holy'] }
  ];

  // 把陣列定義轉成 id 對照表，同時掛上不可列舉的 length/forEach，
  // 讓 UI 端用 map 或 list 寫法都能運作；另提供 *_LIST 明確陣列。
  function indexById(defs) {
    var map = {};
    defs.forEach(function (def) { map[def.id] = def; });
    Object.defineProperty(map, 'length', { value: defs.length });
    Object.defineProperty(map, 'forEach', {
      value: function (fn) { defs.forEach(fn); }
    });
    Object.defineProperty(map, 'map', {
      value: function (fn) { return defs.map(fn); }
    });
    Object.defineProperty(map, 'filter', {
      value: function (fn) { return defs.filter(fn); }
    });
    Object.defineProperty(map, 'find', {
      value: function (fn) {
        for (var i = 0; i < defs.length; i++) {
          if (fn(defs[i], i)) return defs[i];
        }
        return null;
      }
    });
    return map;
  }

  RPG.ELEMENT_LIST = ELEMENT_DEFS;
  RPG.ELEMENTS = indexById(ELEMENT_DEFS);
  RPG.ELEMENT_IDS = ELEMENT_DEFS.map(function (e) { return e.id; });

  function elementDef(element) {
    return RPG.ELEMENTS[element] || null;
  }
  RPG.elementDef = elementDef;

  function elementName(element) {
    var def = elementDef(element);
    return def ? def.name : '物理';
  }
  RPG.elementName = elementName;

  // 攻擊元素對防禦元素（敵人天生屬性）的相剋倍率。
  function elementEffectiveness(attackElement, defendElement) {
    if (!attackElement || !defendElement) return 1;
    var atk = elementDef(attackElement);
    if (!atk) return 1;
    if (atk.strongAgainst.indexOf(defendElement) >= 0) return 1.25;
    if (atk.weakAgainst.indexOf(defendElement) >= 0) return 0.8;
    return 1;
  }
  RPG.elementEffectiveness = elementEffectiveness;

  // 元素對抗性表的倍率：resistances 為 {fire: 0.2, ...} 分數表，
  // 也接受含 .resistances 的 derivedStats 結果，或單一數字。
  // 回傳夾在 [0.1, 2.0]：抗性 0.75 -> 0.25 倍；弱點 -0.5 -> 1.5 倍。
  function elementMultiplier(element, resistances, defendElement) {
    var resist = 0;
    if (isNumber(resistances)) {
      resist = resistances;
    } else if (resistances && typeof resistances === 'object') {
      var table = resistances.resistances || resistances;
      resist = toNumber(table[element]);
    }
    var mult = clamp(1 - resist, 0.1, 2.0);
    if (defendElement) mult *= elementEffectiveness(element, defendElement);
    return mult;
  }
  RPG.elementMultiplier = elementMultiplier;

  function emptyResistances() {
    var out = {};
    RPG.ELEMENT_IDS.forEach(function (id) { out[id] = 0; });
    return out;
  }
  RPG.emptyResistances = emptyResistances;

  /* ============================================================
     稀有度
     multiplier 供物品系統縮放基礎數值；weight 為掉落權重基準。
     ============================================================ */

  var RARITY_DEFS = [
    { id: 'common', name: '普通', color: '#bdbdbd', multiplier: 1.0,
      order: 0, weight: 1000, affixes: 0 },
    { id: 'uncommon', name: '優秀', color: '#66bb6a', multiplier: 1.18,
      order: 1, weight: 420, affixes: 1 },
    { id: 'rare', name: '稀有', color: '#42a5f5', multiplier: 1.42,
      order: 2, weight: 150, affixes: 2 },
    { id: 'epic', name: '史詩', color: '#ab47bc', multiplier: 1.75,
      order: 3, weight: 42, affixes: 3 },
    { id: 'legendary', name: '傳說', color: '#ffa726', multiplier: 2.2,
      order: 4, weight: 9, affixes: 4 },
    { id: 'mythic', name: '神話', color: '#ef5350', multiplier: 2.85,
      order: 5, weight: 2, affixes: 5 }
  ];

  RPG.RARITY_LIST = RARITY_DEFS;
  RPG.RARITIES = indexById(RARITY_DEFS);

  function rarityDef(rarity) {
    return RPG.RARITIES[rarity] || RPG.RARITIES.common;
  }
  RPG.rarityDef = rarityDef;

  function rarityRank(rarity) {
    return rarityDef(rarity).order;
  }
  RPG.rarityRank = rarityRank;

  function compareRarity(a, b) {
    return rarityRank(a) - rarityRank(b);
  }
  RPG.compareRarity = compareRarity;

  // 擲稀有度：luck 每點提升高階權重（乘上 1 + luck*order*0.01），
  // minRarity 保底（例如 Boss 掉落至少稀有）。
  function rollRarity(rngInput, options) {
    options = options || {};
    var rng = asRng(rngInput);
    var luck = toNumber(options.luck);
    var minOrder = rarityRank(options.minRarity || 'common');
    var entries = [];
    RARITY_DEFS.forEach(function (def) {
      if (def.order < minOrder) return;
      var weight = def.weight * (1 + luck * def.order * 0.01);
      if (options.bonusWeight && options.bonusWeight[def.id]) {
        weight += toNumber(options.bonusWeight[def.id]);
      }
      entries.push({ value: def.id, weight: Math.max(0, weight) });
    });
    return rng.weighted(entries) || 'common';
  }
  RPG.rollRarity = rollRarity;

  /* ============================================================
     屬性、裝備欄、專業 — 共用詞彙表
     ============================================================ */

  RPG.ATTRIBUTES = ['str', 'dex', 'int', 'vit', 'wis', 'luk'];
  RPG.ATTRIBUTE_INFO = {
    str: { id: 'str', name: '力量', icon: '💪',
      desc: '提升物理攻擊與些許防禦。' },
    dex: { id: 'dex', name: '敏捷', icon: '🏃',
      desc: '提升命中、閃避、攻速與移動速度。' },
    int: { id: 'int', name: '智力', icon: '🧠',
      desc: '提升魔法攻擊與魔力上限。' },
    vit: { id: 'vit', name: '體質', icon: '❤️',
      desc: '提升生命上限、防禦與生命回復。' },
    wis: { id: 'wis', name: '智慧', icon: '🔮',
      desc: '提升魔法防禦、魔力上限與回復。' },
    luk: { id: 'luk', name: '幸運', icon: '🍀',
      desc: '提升暴擊率、暴擊傷害與些許閃避。' }
  };

  RPG.EQUIPMENT_SLOTS = [
    'weapon', 'offhand', 'head', 'chest', 'legs',
    'feet', 'hands', 'amulet', 'ring1', 'ring2'
  ];
  RPG.SLOT_INFO = {
    weapon: { id: 'weapon', name: '武器', icon: '⚔️' },
    offhand: { id: 'offhand', name: '副手', icon: '🛡️' },
    head: { id: 'head', name: '頭部', icon: '🪖' },
    chest: { id: 'chest', name: '胸甲', icon: '🥋' },
    legs: { id: 'legs', name: '腿部', icon: '👖' },
    feet: { id: 'feet', name: '腳部', icon: '🥾' },
    hands: { id: 'hands', name: '手部', icon: '🧤' },
    amulet: { id: 'amulet', name: '項鍊', icon: '📿' },
    ring1: { id: 'ring1', name: '戒指一', icon: '💍' },
    ring2: { id: 'ring2', name: '戒指二', icon: '💍' }
  };

  RPG.WEAPON_TYPES = {
    sword: '劍', axe: '斧', mace: '錘', dagger: '匕首', staff: '法杖',
    wand: '魔杖', bow: '弓', crossbow: '弩', spear: '長槍',
    shield: '盾', tome: '法典', orb: '寶珠'
  };
  RPG.ARMOR_TYPES = {
    cloth: '布甲', leather: '皮甲', mail: '鎖甲', plate: '板甲'
  };

  RPG.RESOURCE_INFO = {
    rage: { id: 'rage', name: '怒氣', icon: '🔥', color: '#ef5350',
      desc: '攻擊與受擊時累積，脫戰後緩慢消退。' },
    mana: { id: 'mana', name: '魔力', icon: '🔵', color: '#42a5f5',
      desc: '施法消耗，隨時間回復。' },
    focus: { id: 'focus', name: '專注', icon: '🎯', color: '#ffa726',
      desc: '隨時間快速回復，技能消耗中等。' },
    energy: { id: 'energy', name: '能量', icon: '⚡', color: '#ffee58',
      desc: '快速回復，適合連續施展招式。' }
  };

  var PROFESSION_DEFS = [
    { id: 'smithing', name: '鍛造', icon: '⚒️',
      desc: '打造與強化武器、防具。' },
    { id: 'alchemy', name: '煉金', icon: '⚗️',
      desc: '調製藥水、藥劑與爆炸物。' },
    { id: 'enchanting', name: '附魔', icon: '✨',
      desc: '為裝備附加魔法屬性。' },
    { id: 'cooking', name: '烹飪', icon: '🍳',
      desc: '烹調提供增益的食物。' },
    { id: 'gathering', name: '採集', icon: '🌿',
      desc: '採集礦石、草藥與木材。' }
  ];
  RPG.PROFESSION_LIST = PROFESSION_DEFS;
  RPG.PROFESSIONS = indexById(PROFESSION_DEFS);
  RPG.PROFESSION_IDS = PROFESSION_DEFS.map(function (p) { return p.id; });

  // 專業熟練度稱號，依等級區間。
  var PROFESSION_RANKS = [
    { minLevel: 1, title: '學徒' },
    { minLevel: 10, title: '熟手' },
    { minLevel: 20, title: '專家' },
    { minLevel: 30, title: '大師' },
    { minLevel: 40, title: '宗師' },
    { minLevel: 50, title: '傳奇匠人' }
  ];

  function professionTitle(level) {
    var title = PROFESSION_RANKS[0].title;
    PROFESSION_RANKS.forEach(function (rank) {
      if (level >= rank.minLevel) title = rank.title;
    });
    return title;
  }
  RPG.professionTitle = professionTitle;

  /* ============================================================
     職業
     base 為 1 級屬性，growth 為每升一級自動增加（小數會累積後取整，
     見 applyLevelGrowth）。hpBase/mpBase 為 1 級基礎池，
     衍生數值再疊加屬性與裝備（見 derivedStats 公式註解）。
     ============================================================ */

  var CLASS_DEFS = [
    {
      id: 'warrior', name: '戰士', icon: '⚔️', color: '#ef5350',
      desc: '身披重甲的近戰核心，以怒氣驅動毀滅性的斬擊，能扛能打。',
      role: '坦克 / 近戰輸出',
      resource: 'rage', resourceName: '怒氣',
      base: { str: 16, dex: 8, int: 5, vit: 14, wis: 6, luk: 7 },
      growth: { str: 2.2, dex: 0.9, int: 0.4, vit: 1.9, wis: 0.6, luk: 0.7 },
      hpBase: 150, hpGrowth: 26, mpBase: 100, mpGrowth: 0,
      weaponTypes: ['sword', 'axe', 'mace', 'spear', 'shield'],
      armorTypes: ['plate', 'mail', 'leather', 'cloth'],
      startSkills: ['warrior_slash', 'warrior_heavy_strike'],
      primaryStat: 'str'
    },
    {
      id: 'mage', name: '法師', icon: '🧙', color: '#42a5f5',
      desc: '操控元素之力的施法者，範圍傷害驚人，但身板脆弱。',
      role: '遠程魔法輸出',
      resource: 'mana', resourceName: '魔力',
      base: { str: 5, dex: 8, int: 18, vit: 8, wis: 13, luk: 8 },
      growth: { str: 0.4, dex: 0.8, int: 2.5, vit: 0.9, wis: 1.7, luk: 0.7 },
      hpBase: 85, hpGrowth: 13, mpBase: 120, mpGrowth: 16,
      weaponTypes: ['staff', 'wand', 'tome', 'orb', 'dagger'],
      armorTypes: ['cloth'],
      startSkills: ['mage_fireball', 'mage_frost_bolt'],
      primaryStat: 'int'
    },
    {
      id: 'archer', name: '弓手', icon: '🏹', color: '#66bb6a',
      desc: '百步穿楊的射手，以專注換取精準與爆發，機動性極佳。',
      role: '遠程物理輸出',
      resource: 'focus', resourceName: '專注',
      base: { str: 9, dex: 17, int: 7, vit: 10, wis: 9, luk: 11 },
      growth: { str: 1.0, dex: 2.4, int: 0.7, vit: 1.1, wis: 0.9, luk: 1.2 },
      hpBase: 110, hpGrowth: 17, mpBase: 100, mpGrowth: 0,
      weaponTypes: ['bow', 'crossbow', 'dagger', 'sword'],
      armorTypes: ['leather', 'cloth'],
      startSkills: ['archer_aimed_shot', 'archer_multi_shot'],
      primaryStat: 'dex'
    },
    {
      id: 'rogue', name: '盜賊', icon: '🗡️', color: '#ab47bc',
      desc: '潛行於陰影的刺客，暴擊與毒藥是其招牌，來去無蹤。',
      role: '近戰爆發輸出',
      resource: 'energy', resourceName: '能量',
      base: { str: 11, dex: 16, int: 7, vit: 10, wis: 7, luk: 14 },
      growth: { str: 1.3, dex: 2.2, int: 0.6, vit: 1.1, wis: 0.7, luk: 1.6 },
      hpBase: 115, hpGrowth: 18, mpBase: 100, mpGrowth: 0,
      weaponTypes: ['dagger', 'sword', 'crossbow'],
      armorTypes: ['leather', 'cloth'],
      startSkills: ['rogue_sinister_strike', 'rogue_backstab'],
      primaryStat: 'dex'
    },
    {
      id: 'cleric', name: '牧師', icon: '✨', color: '#ffee58',
      desc: '聖光的使者，治療與護盾守護隊伍，亦能以神聖之力退敵。',
      role: '治療 / 輔助',
      resource: 'mana', resourceName: '魔力',
      base: { str: 10, dex: 7, int: 12, vit: 12, wis: 17, luk: 9 },
      growth: { str: 1.1, dex: 0.7, int: 1.5, vit: 1.4, wis: 2.3, luk: 0.9 },
      hpBase: 125, hpGrowth: 20, mpBase: 110, mpGrowth: 15,
      weaponTypes: ['mace', 'staff', 'wand', 'shield', 'tome'],
      armorTypes: ['mail', 'leather', 'cloth'],
      startSkills: ['cleric_smite', 'cleric_heal'],
      primaryStat: 'wis'
    }
  ];

  RPG.CLASS_LIST = CLASS_DEFS;
  RPG.CLASSES = indexById(CLASS_DEFS);
  RPG.CLASS_IDS = CLASS_DEFS.map(function (c) { return c.id; });

  function classDef(classId) {
    return RPG.CLASSES[classId] || null;
  }
  RPG.classDef = classDef;

  function isValidClass(classId) {
    return !!RPG.CLASSES[classId];
  }
  RPG.isValidClass = isValidClass;

  // 職業攻擊屬性權重：atk/matk 由哪些屬性換算（derivedStats 使用）。
  var ATTACK_WEIGHTS = {
    warrior: { atk: { str: 2.4, dex: 0.4 }, matk: { int: 0.9, wis: 0.5 } },
    mage: { atk: { str: 0.6, dex: 0.3 }, matk: { int: 2.6, wis: 0.6 } },
    archer: { atk: { dex: 2.4, str: 0.5 }, matk: { int: 1.0, wis: 0.5 } },
    rogue: { atk: { dex: 2.2, str: 0.8, luk: 0.5 }, matk: { int: 1.0, wis: 0.4 } },
    cleric: { atk: { str: 1.3, wis: 0.7 }, matk: { wis: 2.4, int: 0.8 } }
  };

  function attackWeights(classId) {
    return ATTACK_WEIGHTS[classId] || ATTACK_WEIGHTS.warrior;
  }
  RPG.attackWeights = attackWeights;

  /* ============================================================
     狀態效果定義
     modifiers 約定：
       - 乘法型數值（atk/matk/def/mdef/speed/attackSpeed/maxHp/
         maxMp/hpRegen/mpRegen 與六大屬性）以倍率表示，1.2 = +20%。
       - 加法型數值（critChance/dodge/accuracy/critDmg/
         cooldownReduction 與 resistances.*）以增量表示，0.1 = +10%。
     damagePerTick 為 potency 的分數：每跳傷害 = potency *
     damagePerTick * 層數（治療同理，hot 用 healPerTick）。
     potency 由施加方決定（通常是攻擊力 * 技能係數），
     未提供時預設 10，讓測試/道具直接施加也有可見效果。
     ============================================================ */

  var ADDITIVE_MODIFIER_STATS = {
    critChance: true, dodge: true, accuracy: true,
    critDmg: true, cooldownReduction: true
  };
  RPG.ADDITIVE_MODIFIER_STATS = ADDITIVE_MODIFIER_STATS;

  var STATUS_LIST = [];
  var STATUS_MAP = {};

  function defineStatus(cfg) {
    if (!cfg || !cfg.id) throw new Error('狀態效果缺少 id');
    if (STATUS_MAP[cfg.id]) throw new Error('狀態效果 id 重複：' + cfg.id);
    var def = {
      id: cfg.id,
      name: cfg.name || cfg.id,
      icon: cfg.icon || '✦',
      type: cfg.type || 'debuff',
      desc: cfg.desc || '',
      stackable: !!cfg.stackable,
      maxStacks: cfg.maxStacks || (cfg.stackable ? 5 : 1),
      tickInterval: cfg.tickInterval || 1,
      defaultDuration: cfg.defaultDuration == null ? 6 : cfg.defaultDuration,
      modifiers: cfg.modifiers || {},
      damagePerTick: cfg.damagePerTick || 0,
      healPerTick: cfg.healPerTick || 0,
      element: cfg.element || null,
      preventsAction: !!cfg.preventsAction,
      preventsMove: !!cfg.preventsMove,
      preventsCast: !!cfg.preventsCast,
      dispellable: cfg.dispellable !== false,
      beneficial: cfg.type === 'buff' || cfg.type === 'hot'
    };
    STATUS_LIST.push(def);
    STATUS_MAP[def.id] = def;
    return def;
  }

  /* ---- 持續傷害 (dot) ---- */

  defineStatus({
    id: 'poison', name: '中毒', icon: '☠️', type: 'dot', element: 'poison',
    desc: '毒素侵蝕身體，每秒造成自然傷害，可疊加。',
    stackable: true, maxStacks: 5, tickInterval: 1, defaultDuration: 8,
    damagePerTick: 0.35, modifiers: {}
  });
  defineStatus({
    id: 'burning', name: '燃燒', icon: '🔥', type: 'dot', element: 'fire',
    desc: '火焰持續灼燒，每秒造成火焰傷害。',
    stackable: true, maxStacks: 3, tickInterval: 1, defaultDuration: 6,
    damagePerTick: 0.45, modifiers: {}
  });
  defineStatus({
    id: 'bleeding', name: '流血', icon: '🩸', type: 'dot', element: 'physical',
    desc: '傷口不斷流血，每秒造成物理傷害，可疊加。',
    stackable: true, maxStacks: 5, tickInterval: 1, defaultDuration: 8,
    damagePerTick: 0.3, modifiers: {}
  });
  defineStatus({
    id: 'holy_fire', name: '聖焰', icon: '🕯️', type: 'dot', element: 'holy',
    desc: '神聖火焰淨化邪穢，每秒造成神聖傷害。',
    stackable: false, tickInterval: 1, defaultDuration: 6,
    damagePerTick: 0.4, modifiers: { mdef: 0.9 }
  });
  defineStatus({
    id: 'shadow_curse_dot', name: '暗影侵蝕', icon: '🌑', type: 'dot',
    element: 'shadow', desc: '暗影之力啃噬靈魂，每秒造成暗影傷害。',
    stackable: true, maxStacks: 3, tickInterval: 2, defaultDuration: 10,
    damagePerTick: 0.7, modifiers: { mpRegen: 0.7 }
  });

  /* ---- 持續治療 (hot) ---- */

  defineStatus({
    id: 'regenerating', name: '再生', icon: '💚', type: 'hot',
    desc: '生命力湧現，每秒回復生命。',
    stackable: false, tickInterval: 1, defaultDuration: 8,
    healPerTick: 0.4, modifiers: { hpRegen: 1.5 }
  });
  defineStatus({
    id: 'renewal', name: '復甦', icon: '🌱', type: 'hot',
    desc: '聖光持續修復傷口，每秒回復生命。',
    stackable: false, tickInterval: 1, defaultDuration: 12,
    healPerTick: 0.3, modifiers: {}
  });
  defineStatus({
    id: 'mana_spring', name: '魔力湧泉', icon: '💧', type: 'hot',
    desc: '魔力如泉水般湧現，回復速度大幅提升。',
    stackable: false, tickInterval: 1, defaultDuration: 10,
    healPerTick: 0, modifiers: { mpRegen: 2.2 }
  });

  /* ---- 控制 (cc) ---- */

  defineStatus({
    id: 'stunned', name: '暈眩', icon: '💫', type: 'cc',
    desc: '無法行動與移動。',
    defaultDuration: 2, preventsAction: true, preventsMove: true,
    preventsCast: true, modifiers: { dodge: -0.2 }
  });
  defineStatus({
    id: 'frozen', name: '冰凍', icon: '🧊', type: 'cc', element: 'ice',
    desc: '被凍結成冰雕，無法行動，受到的物理傷害提高。',
    defaultDuration: 3, preventsAction: true, preventsMove: true,
    preventsCast: true, modifiers: { def: 0.8, dodge: -0.3 }
  });
  defineStatus({
    id: 'rooted', name: '定身', icon: '🕸️', type: 'cc',
    desc: '雙腳被束縛，無法移動但仍可攻擊。',
    defaultDuration: 4, preventsMove: true, modifiers: { dodge: -0.1 }
  });
  defineStatus({
    id: 'silenced', name: '沉默', icon: '🔇', type: 'cc',
    desc: '無法施放法術技能。',
    defaultDuration: 4, preventsCast: true, modifiers: {}
  });
  defineStatus({
    id: 'feared', name: '恐懼', icon: '😱', type: 'cc',
    desc: '陷入恐慌，四處逃竄，無法控制自身。',
    defaultDuration: 3, preventsAction: true, preventsCast: true,
    modifiers: { speed: 1.3, accuracy: -0.2 }
  });
  defineStatus({
    id: 'polymorphed', name: '變形', icon: '🐑', type: 'cc',
    desc: '被變成小動物，無法行動，但回復速度提高。',
    defaultDuration: 5, preventsAction: true, preventsCast: true,
    modifiers: { hpRegen: 3, speed: 0.7, def: 0.7 }
  });
  defineStatus({
    id: 'taunted', name: '嘲諷', icon: '😤', type: 'cc',
    desc: '被激怒，只能攻擊嘲諷者。',
    defaultDuration: 4, modifiers: { atk: 0.9, accuracy: -0.05 }
  });

  /* ---- 減益 (debuff) ---- */

  defineStatus({
    id: 'slowed', name: '緩速', icon: '🐌', type: 'debuff', element: 'ice',
    desc: '移動與攻擊速度降低。',
    defaultDuration: 5, modifiers: { speed: 0.55, attackSpeed: 0.8 }
  });
  defineStatus({
    id: 'chilled', name: '寒冷', icon: '🥶', type: 'debuff', element: 'ice',
    desc: '寒氣入體，移動速度與攻速小幅降低。',
    stackable: true, maxStacks: 3, defaultDuration: 6,
    modifiers: { speed: 0.85, attackSpeed: 0.92 }
  });
  defineStatus({
    id: 'weakened', name: '虛弱', icon: '📉', type: 'debuff',
    desc: '攻擊力降低。',
    defaultDuration: 8, modifiers: { atk: 0.8, matk: 0.85 }
  });
  defineStatus({
    id: 'sundered', name: '破甲', icon: '💔', type: 'debuff',
    desc: '護甲被擊碎，防禦大幅降低，可疊加。',
    stackable: true, maxStacks: 3, defaultDuration: 10,
    modifiers: { def: 0.82 }
  });
  defineStatus({
    id: 'vulnerable', name: '易傷', icon: '🎯', type: 'debuff',
    desc: '弱點暴露，受到的傷害提高。',
    defaultDuration: 8, modifiers: { def: 0.9, mdef: 0.9, dodge: -0.05 }
  });
  defineStatus({
    id: 'cursed', name: '詛咒', icon: '👁️', type: 'debuff', element: 'shadow',
    desc: '被詛咒纏身，全屬性與回復降低。',
    defaultDuration: 12,
    modifiers: { str: 0.9, dex: 0.9, int: 0.9, vit: 0.9, wis: 0.9,
      hpRegen: 0.5, mpRegen: 0.5 }
  });
  defineStatus({
    id: 'blinded', name: '致盲', icon: '🙈', type: 'debuff',
    desc: '視線受阻，命中率大幅降低。',
    defaultDuration: 4, modifiers: { accuracy: -0.35, dodge: -0.1 }
  });
  defineStatus({
    id: 'marked', name: '獵人印記', icon: '🏹', type: 'debuff',
    desc: '被標記為獵物，閃避降低且更易被暴擊。',
    defaultDuration: 15, modifiers: { dodge: -0.08, def: 0.95 }
  });

  /* ---- 增益 (buff) ---- */

  defineStatus({
    id: 'blessed', name: '祝福', icon: '🙏', type: 'buff', element: 'holy',
    desc: '受到聖光祝福，全屬性提升。',
    defaultDuration: 30,
    modifiers: { str: 1.08, dex: 1.08, int: 1.08, vit: 1.08, wis: 1.08,
      luk: 1.08 }
  });
  defineStatus({
    id: 'fortified', name: '堅固', icon: '🛡️', type: 'buff',
    desc: '防禦與魔法防禦提升。',
    defaultDuration: 12, modifiers: { def: 1.35, mdef: 1.25 }
  });
  defineStatus({
    id: 'enraged', name: '狂怒', icon: '😡', type: 'buff',
    desc: '攻擊力與攻速提升，但防禦降低。',
    defaultDuration: 10,
    modifiers: { atk: 1.3, attackSpeed: 1.2, def: 0.85 }
  });
  defineStatus({
    id: 'haste', name: '加速', icon: '💨', type: 'buff',
    desc: '移動與攻擊速度提升。',
    defaultDuration: 8, modifiers: { speed: 1.35, attackSpeed: 1.25 }
  });
  defineStatus({
    id: 'focused', name: '專注', icon: '🧘', type: 'buff',
    desc: '心無旁騖，暴擊率與命中提升。',
    defaultDuration: 12, modifiers: { critChance: 0.12, accuracy: 0.08 }
  });
  defineStatus({
    id: 'evading', name: '閃避姿態', icon: '🤸', type: 'buff',
    desc: '身法靈活，閃避率大幅提升。',
    defaultDuration: 6, modifiers: { dodge: 0.3, speed: 1.1 }
  });
  defineStatus({
    id: 'stealth', name: '潛行', icon: '👤', type: 'buff',
    desc: '隱入陰影，下一次攻擊必定暴擊（由戰鬥系統判定）。',
    defaultDuration: 20, modifiers: { speed: 0.9, critChance: 0.5 },
    dispellable: false
  });
  defineStatus({
    id: 'shielded', name: '護盾', icon: '🔰', type: 'buff',
    desc: '魔法護盾吸收傷害（吸收量存於 potency）。',
    defaultDuration: 10, modifiers: { def: 1.1, mdef: 1.1 },
    dispellable: true
  });
  defineStatus({
    id: 'invulnerable', name: '無敵', icon: '🌟', type: 'buff',
    desc: '短時間內免疫所有傷害（由戰鬥系統判定）。',
    defaultDuration: 3, modifiers: {}, dispellable: false
  });
  defineStatus({
    id: 'arcane_power', name: '奧術強化', icon: '🔮', type: 'buff',
    desc: '魔法攻擊大幅提升。',
    defaultDuration: 12, modifiers: { matk: 1.3, critChance: 0.08 }
  });
  defineStatus({
    id: 'battle_shout', name: '戰吼', icon: '📣', type: 'buff',
    desc: '戰吼激勵士氣，攻擊力與生命上限提升。',
    defaultDuration: 20, modifiers: { atk: 1.12, maxHp: 1.1 }
  });
  defineStatus({
    id: 'thorns', name: '荊棘', icon: '🌵', type: 'buff', element: 'nature',
    desc: '受到近戰攻擊時反彈傷害（由戰鬥系統判定）。',
    defaultDuration: 15, modifiers: { def: 1.1 }
  });

  RPG.STATUS_LIST = STATUS_LIST;
  RPG.STATUS_EFFECTS = indexById(STATUS_LIST);
  RPG.STATUS_IDS = STATUS_LIST.map(function (s) { return s.id; });

  function statusDef(statusId) {
    return STATUS_MAP[statusId] || null;
  }
  RPG.statusDef = statusDef;

  function statusesByType(type) {
    return STATUS_LIST.filter(function (s) { return s.type === type; });
  }
  RPG.statusesByType = statusesByType;

  /* ============================================================
     技能定義
     power 為攻擊/治療倍率（乘上 atk 或 matk，見 calculateDamage），
     flatBonus 為固定加值。effects[].potency 為相對係數：
     施加狀態時實際 potency = 施法者攻擊 * potency（戰鬥系統換算），
     直接以 applyStatus 施加時則用呼叫端給的絕對值。
     rankScaling 未指定時依 tier/type 自動產生合理預設。
     被動技能以 passive 欄位描述每級加成（derivedStats 彙總）：
       { atkPct, matkPct, defPct, mdefPct, maxHpPct, maxMpPct,
         critChance, critDmg, dodge, accuracy, speedPct,
         attackSpeedPct, cooldownReduction, hpRegen, mpRegen,
         str, dex, int, vit, wis, luk, resistances:{fire:0.05,...} }
     ============================================================ */

  var SKILL_LIST = [];
  var SKILL_MAP = {};

  var TIER_LEVEL_REQ = { 1: 1, 2: 4, 3: 8, 4: 14, 5: 20 };

  function defaultRankScaling(cfg) {
    var isPassive = cfg.type === 'passive';
    var isUltimate = cfg.tier >= 5;
    return {
      powerPerRank: isPassive ? 0 : (isUltimate ? 0.25 : 0.12),
      costPerRank: isPassive ? 0 : 1,
      cooldownPerRank: isUltimate ? 0 : -0.3
    };
  }

  function defineSkill(cfg) {
    if (!cfg || !cfg.id) throw new Error('技能缺少 id');
    if (SKILL_MAP[cfg.id]) throw new Error('技能 id 重複：' + cfg.id);
    var classInfo = RPG.CLASSES[cfg.classId];
    var resource = cfg.cost && cfg.cost.resource
      ? cfg.cost.resource
      : (classInfo ? classInfo.resource : 'mana');
    var def = {
      id: cfg.id,
      name: cfg.name || cfg.id,
      icon: cfg.icon || '✦',
      classId: cfg.classId || 'any',
      tier: cfg.tier || 1,
      desc: cfg.desc || '',
      maxRank: cfg.maxRank || (cfg.tier >= 5 ? 1 : cfg.tier >= 3 ? 3 : 5),
      prereq: cfg.prereq ? cfg.prereq.slice() : [],
      levelReq: cfg.levelReq == null
        ? (TIER_LEVEL_REQ[cfg.tier || 1] || 1) : cfg.levelReq,
      cost: {
        resource: resource,
        amount: cfg.cost ? toNumber(cfg.cost.amount) : 0
      },
      cooldown: toNumber(cfg.cooldown),
      castTime: toNumber(cfg.castTime),
      type: cfg.type || 'melee',
      target: cfg.target || 'single',
      range: cfg.range == null ? 1.6 : cfg.range,
      radius: toNumber(cfg.radius),
      power: cfg.power == null ? 1 : cfg.power,
      flatBonus: toNumber(cfg.flatBonus),
      element: cfg.element === undefined
        ? (cfg.type === 'magic' ? null : 'physical') : cfg.element,
      effects: (cfg.effects || []).map(function (e) {
        return {
          status: e.status,
          chance: e.chance == null ? 1 : e.chance,
          duration: e.duration == null ? null : e.duration,
          potency: e.potency == null ? 0.3 : e.potency
        };
      }),
      passive: cfg.passive || null,
      rankScaling: cfg.rankScaling || defaultRankScaling(cfg),
      tags: cfg.tags ? cfg.tags.slice() : []
    };
    SKILL_LIST.push(def);
    SKILL_MAP[def.id] = def;
    return def;
  }

  /* ---------------- 戰士 ---------------- */

  defineSkill({
    id: 'warrior_slash', name: '斬擊', icon: '⚔️', classId: 'warrior', tier: 1,
    desc: '揮劍斬向敵人，造成物理傷害並累積怒氣。', maxRank: 5, levelReq: 1,
    cost: { resource: 'rage', amount: 0 }, cooldown: 0, castTime: 0,
    type: 'melee', target: 'single', range: 1.6, power: 1.25, flatBonus: 4,
    element: 'physical', effects: []
  });
  defineSkill({
    id: 'warrior_heavy_strike', name: '重擊', icon: '🔨', classId: 'warrior',
    tier: 1, desc: '蓄力重擊，有機會使敵人暈眩。', maxRank: 5, levelReq: 1,
    cost: { resource: 'rage', amount: 15 }, cooldown: 6, castTime: 0,
    type: 'melee', target: 'single', range: 1.6, power: 1.7, flatBonus: 8,
    element: 'physical',
    effects: [{ status: 'stunned', chance: 0.35, duration: 1.5, potency: 1 }]
  });
  defineSkill({
    id: 'warrior_rend', name: '撕裂', icon: '🩸', classId: 'warrior', tier: 1,
    desc: '撕開傷口，使敵人持續流血。', maxRank: 5, levelReq: 2,
    cost: { resource: 'rage', amount: 10 }, cooldown: 8, castTime: 0,
    type: 'melee', target: 'single', range: 1.6, power: 0.9, flatBonus: 3,
    element: 'physical',
    effects: [{ status: 'bleeding', chance: 1, duration: 8, potency: 0.35 }]
  });
  defineSkill({
    id: 'warrior_charge', name: '衝鋒', icon: '🐎', classId: 'warrior', tier: 2,
    desc: '衝向遠處敵人並使其短暫暈眩。', maxRank: 3, levelReq: 4,
    prereq: ['warrior_slash'],
    cost: { resource: 'rage', amount: 10 }, cooldown: 14, castTime: 0,
    type: 'melee', target: 'single', range: 8, power: 1.1, flatBonus: 5,
    element: 'physical',
    effects: [{ status: 'stunned', chance: 1, duration: 1, potency: 1 }]
  });
  defineSkill({
    id: 'warrior_cleave', name: '順劈斬', icon: '🌪️', classId: 'warrior',
    tier: 2, desc: '橫掃前方所有敵人。', maxRank: 5, levelReq: 5,
    prereq: ['warrior_heavy_strike'],
    cost: { resource: 'rage', amount: 20 }, cooldown: 5, castTime: 0,
    type: 'melee', target: 'cone', range: 2.6, radius: 2.6, power: 1.15,
    flatBonus: 6, element: 'physical', effects: []
  });
  defineSkill({
    id: 'warrior_taunt', name: '嘲諷', icon: '😤', classId: 'warrior', tier: 2,
    desc: '激怒周圍敵人，迫使牠們攻擊你。', maxRank: 3, levelReq: 6,
    prereq: ['warrior_slash'],
    cost: { resource: 'rage', amount: 5 }, cooldown: 12, castTime: 0,
    type: 'debuff', target: 'aoe', range: 0, radius: 4, power: 0,
    flatBonus: 0, element: null,
    effects: [{ status: 'taunted', chance: 1, duration: 4, potency: 1 }]
  });
  defineSkill({
    id: 'warrior_shield_wall', name: '盾牆', icon: '🛡️', classId: 'warrior',
    tier: 3, desc: '舉盾格擋，大幅提升防禦。', maxRank: 3, levelReq: 8,
    prereq: ['warrior_taunt'],
    cost: { resource: 'rage', amount: 20 }, cooldown: 45, castTime: 0,
    type: 'buff', target: 'self', range: 0, power: 0, flatBonus: 0,
    element: null,
    effects: [{ status: 'fortified', chance: 1, duration: 10, potency: 1.4 }]
  });
  defineSkill({
    id: 'warrior_battle_cry', name: '戰吼', icon: '📣', classId: 'warrior',
    tier: 3, desc: '發出戰吼，提升自身與隊友的攻擊與生命。', maxRank: 3,
    levelReq: 9, prereq: ['warrior_cleave'],
    cost: { resource: 'rage', amount: 15 }, cooldown: 60, castTime: 0,
    type: 'buff', target: 'aoe', range: 0, radius: 6, power: 0, flatBonus: 0,
    element: null,
    effects: [{ status: 'battle_shout', chance: 1, duration: 20, potency: 1 }]
  });
  defineSkill({
    id: 'warrior_whirlwind', name: '旋風斬', icon: '🌀', classId: 'warrior',
    tier: 3, desc: '旋轉武器攻擊周圍所有敵人。', maxRank: 5, levelReq: 10,
    prereq: ['warrior_cleave'],
    cost: { resource: 'rage', amount: 30 }, cooldown: 10, castTime: 0,
    type: 'melee', target: 'aoe', range: 0, radius: 3, power: 1.45,
    flatBonus: 10, element: 'physical', effects: []
  });
  defineSkill({
    id: 'warrior_execute', name: '斬殺', icon: '☠️', classId: 'warrior',
    tier: 4, desc: '對低生命敵人造成巨額傷害（低血加成由戰鬥系統判定）。',
    maxRank: 3, levelReq: 14, prereq: ['warrior_whirlwind'],
    cost: { resource: 'rage', amount: 25 }, cooldown: 12, castTime: 0,
    type: 'melee', target: 'single', range: 1.6, power: 2.6, flatBonus: 20,
    element: 'physical', effects: [], tags: ['execute']
  });
  defineSkill({
    id: 'warrior_iron_skin', name: '鋼鐵皮膚', icon: '🦾', classId: 'warrior',
    tier: 2, desc: '被動：防禦與生命上限提升。', maxRank: 5, levelReq: 4,
    prereq: ['warrior_rend'],
    cost: { resource: 'rage', amount: 0 }, cooldown: 0, castTime: 0,
    type: 'passive', target: 'self', range: 0, power: 0, flatBonus: 0,
    element: null, effects: [],
    passive: { defPct: 0.03, maxHpPct: 0.02 }
  });
  defineSkill({
    id: 'warrior_weapon_mastery', name: '武器精通', icon: '🎖️',
    classId: 'warrior', tier: 3, desc: '被動：攻擊力與暴擊率提升。',
    maxRank: 5, levelReq: 8, prereq: ['warrior_iron_skin'],
    cost: { resource: 'rage', amount: 0 }, cooldown: 0, castTime: 0,
    type: 'passive', target: 'self', range: 0, power: 0, flatBonus: 0,
    element: null, effects: [],
    passive: { atkPct: 0.03, critChance: 0.01 }
  });
  defineSkill({
    id: 'warrior_last_stand', name: '背水一戰', icon: '🏯', classId: 'warrior',
    tier: 4, desc: '被動：生命回復提升，低血時更堅韌。', maxRank: 3,
    levelReq: 14, prereq: ['warrior_shield_wall'],
    cost: { resource: 'rage', amount: 0 }, cooldown: 0, castTime: 0,
    type: 'passive', target: 'self', range: 0, power: 0, flatBonus: 0,
    element: null, effects: [],
    passive: { hpRegen: 1.2, maxHpPct: 0.03, defPct: 0.02 }
  });
  defineSkill({
    id: 'warrior_berserk', name: '狂暴化', icon: '😡', classId: 'warrior',
    tier: 5, desc: '進入狂怒狀態，攻擊與攻速大幅提升。', maxRank: 1,
    levelReq: 20, prereq: ['warrior_execute'],
    cost: { resource: 'rage', amount: 0 }, cooldown: 90, castTime: 0,
    type: 'buff', target: 'self', range: 0, power: 0, flatBonus: 0,
    element: null,
    effects: [{ status: 'enraged', chance: 1, duration: 12, potency: 1.5 }]
  });
  defineSkill({
    id: 'warrior_earthquake', name: '大地碎裂', icon: '🌋', classId: 'warrior',
    tier: 5, desc: '猛擊地面，震傷並緩速周圍所有敵人。', maxRank: 1,
    levelReq: 22, prereq: ['warrior_berserk'],
    cost: { resource: 'rage', amount: 50 }, cooldown: 60, castTime: 0.8,
    type: 'melee', target: 'aoe', range: 0, radius: 5, power: 2.4,
    flatBonus: 30, element: 'physical',
    effects: [{ status: 'slowed', chance: 1, duration: 4, potency: 1 },
      { status: 'stunned', chance: 0.4, duration: 1.5, potency: 1 }]
  });

  /* ---------------- 法師 ---------------- */

  defineSkill({
    id: 'mage_fireball', name: '火球術', icon: '🔥', classId: 'mage', tier: 1,
    desc: '投擲一顆火球，命中後使目標燃燒。', maxRank: 5, levelReq: 1,
    cost: { resource: 'mana', amount: 12 }, cooldown: 0, castTime: 1.2,
    type: 'magic', target: 'single', range: 10, power: 1.5, flatBonus: 6,
    element: 'fire',
    effects: [{ status: 'burning', chance: 0.5, duration: 6, potency: 0.3 }]
  });
  defineSkill({
    id: 'mage_frost_bolt', name: '寒冰箭', icon: '❄️', classId: 'mage', tier: 1,
    desc: '冰箭造成冰霜傷害並緩速目標。', maxRank: 5, levelReq: 1,
    cost: { resource: 'mana', amount: 10 }, cooldown: 0, castTime: 1,
    type: 'magic', target: 'single', range: 10, power: 1.3, flatBonus: 5,
    element: 'ice',
    effects: [{ status: 'slowed', chance: 1, duration: 4, potency: 0.8 }]
  });
  defineSkill({
    id: 'mage_arcane_missiles', name: '奧術飛彈', icon: '✨', classId: 'mage',
    tier: 1, desc: '連續射出奧術飛彈追蹤目標。', maxRank: 5, levelReq: 2,
    cost: { resource: 'mana', amount: 16 }, cooldown: 4, castTime: 1.5,
    type: 'magic', target: 'single', range: 10, power: 1.9, flatBonus: 8,
    element: null, effects: [], tags: ['channeled']
  });
  defineSkill({
    id: 'mage_lightning_chain', name: '閃電鏈', icon: '⚡', classId: 'mage',
    tier: 2, desc: '閃電在敵人間跳躍傳導。', maxRank: 5, levelReq: 5,
    prereq: ['mage_arcane_missiles'],
    cost: { resource: 'mana', amount: 22 }, cooldown: 6, castTime: 0.8,
    type: 'magic', target: 'aoe', range: 10, radius: 4, power: 1.35,
    flatBonus: 8, element: 'lightning', effects: []
  });
  defineSkill({
    id: 'mage_ice_nova', name: '冰霜新星', icon: '🧊', classId: 'mage', tier: 2,
    desc: '凍結周圍敵人並造成冰霜傷害。', maxRank: 3, levelReq: 6,
    prereq: ['mage_frost_bolt'],
    cost: { resource: 'mana', amount: 25 }, cooldown: 25, castTime: 0,
    type: 'magic', target: 'aoe', range: 0, radius: 3.5, power: 1.1,
    flatBonus: 8, element: 'ice',
    effects: [{ status: 'rooted', chance: 1, duration: 3, potency: 1 },
      { status: 'chilled', chance: 1, duration: 6, potency: 1 }]
  });
  defineSkill({
    id: 'mage_flame_wave', name: '烈焰衝擊', icon: '🌊', classId: 'mage',
    tier: 2, desc: '向前方扇形噴出烈焰。', maxRank: 5, levelReq: 6,
    prereq: ['mage_fireball'],
    cost: { resource: 'mana', amount: 24 }, cooldown: 8, castTime: 0.5,
    type: 'magic', target: 'cone', range: 5, radius: 5, power: 1.6,
    flatBonus: 10, element: 'fire',
    effects: [{ status: 'burning', chance: 0.8, duration: 6, potency: 0.35 }]
  });
  defineSkill({
    id: 'mage_mana_shield', name: '法力護盾', icon: '🔰', classId: 'mage',
    tier: 3, desc: '以魔力凝聚護盾吸收傷害。', maxRank: 3, levelReq: 8,
    prereq: ['mage_ice_nova'],
    cost: { resource: 'mana', amount: 30 }, cooldown: 40, castTime: 0,
    type: 'buff', target: 'self', range: 0, power: 1.8, flatBonus: 40,
    element: null,
    effects: [{ status: 'shielded', chance: 1, duration: 12, potency: 1 }]
  });
  defineSkill({
    id: 'mage_blink', name: '閃現術', icon: '💨', classId: 'mage', tier: 3,
    desc: '瞬間移動一小段距離並獲得加速（位移由移動系統執行）。',
    maxRank: 3, levelReq: 9, prereq: ['mage_lightning_chain'],
    cost: { resource: 'mana', amount: 18 }, cooldown: 15, castTime: 0,
    type: 'buff', target: 'self', range: 6, power: 0, flatBonus: 0,
    element: null, tags: ['mobility'],
    effects: [{ status: 'haste', chance: 1, duration: 3, potency: 1 }]
  });
  defineSkill({
    id: 'mage_polymorph', name: '變形術', icon: '🐑', classId: 'mage', tier: 3,
    desc: '將敵人變成無害的小動物。', maxRank: 3, levelReq: 10,
    prereq: ['mage_ice_nova'],
    cost: { resource: 'mana', amount: 28 }, cooldown: 30, castTime: 1.2,
    type: 'debuff', target: 'single', range: 9, power: 0, flatBonus: 0,
    element: null,
    effects: [{ status: 'polymorphed', chance: 1, duration: 5, potency: 1 }]
  });
  defineSkill({
    id: 'mage_counterspell', name: '法術反制', icon: '🚫', classId: 'mage',
    tier: 4, desc: '打斷並沉默目標施法者。', maxRank: 3, levelReq: 14,
    prereq: ['mage_polymorph'],
    cost: { resource: 'mana', amount: 20 }, cooldown: 24, castTime: 0,
    type: 'debuff', target: 'single', range: 9, power: 0.6, flatBonus: 6,
    element: null,
    effects: [{ status: 'silenced', chance: 1, duration: 4, potency: 1 }]
  });
  defineSkill({
    id: 'mage_arcane_intellect', name: '奧術智慧', icon: '🧠', classId: 'mage',
    tier: 2, desc: '被動：智力與魔力上限提升。', maxRank: 5, levelReq: 4,
    prereq: ['mage_arcane_missiles'],
    cost: { resource: 'mana', amount: 0 }, cooldown: 0, castTime: 0,
    type: 'passive', target: 'self', range: 0, power: 0, flatBonus: 0,
    element: null, effects: [],
    passive: { int: 2, maxMpPct: 0.03 }
  });
  defineSkill({
    id: 'mage_elemental_mastery', name: '元素精通', icon: '🌈',
    classId: 'mage', tier: 3, desc: '被動：魔法攻擊與元素抗性提升。',
    maxRank: 5, levelReq: 8, prereq: ['mage_arcane_intellect'],
    cost: { resource: 'mana', amount: 0 }, cooldown: 0, castTime: 0,
    type: 'passive', target: 'self', range: 0, power: 0, flatBonus: 0,
    element: null, effects: [],
    passive: { matkPct: 0.03, resistances: { fire: 0.03, ice: 0.03,
      lightning: 0.03 } }
  });
  defineSkill({
    id: 'mage_time_warp', name: '時間扭曲', icon: '⏳', classId: 'mage',
    tier: 4, desc: '扭曲時間，冷卻回復加速並獲得加速。', maxRank: 3,
    levelReq: 15, prereq: ['mage_blink'],
    cost: { resource: 'mana', amount: 40 }, cooldown: 90, castTime: 0,
    type: 'buff', target: 'self', range: 0, power: 0, flatBonus: 0,
    element: null,
    effects: [{ status: 'haste', chance: 1, duration: 8, potency: 1.4 },
      { status: 'arcane_power', chance: 1, duration: 8, potency: 1 }]
  });
  defineSkill({
    id: 'mage_meteor', name: '隕石術', icon: '☄️', classId: 'mage', tier: 5,
    desc: '召喚隕石轟擊目標區域，造成巨額火焰傷害。', maxRank: 1,
    levelReq: 20, prereq: ['mage_flame_wave'],
    cost: { resource: 'mana', amount: 80 }, cooldown: 60, castTime: 2,
    type: 'magic', target: 'aoe', range: 11, radius: 4.5, power: 3.4,
    flatBonus: 50, element: 'fire',
    effects: [{ status: 'burning', chance: 1, duration: 8, potency: 0.5 },
      { status: 'stunned', chance: 0.5, duration: 1.5, potency: 1 }]
  });
  defineSkill({
    id: 'mage_blizzard', name: '暴風雪', icon: '🌨️', classId: 'mage', tier: 5,
    desc: '在區域內降下暴風雪，持續傷害並緩速。', maxRank: 1, levelReq: 22,
    prereq: ['mage_meteor'],
    cost: { resource: 'mana', amount: 90 }, cooldown: 75, castTime: 1.5,
    type: 'magic', target: 'aoe', range: 11, radius: 5, power: 2.8,
    flatBonus: 40, element: 'ice', tags: ['channeled'],
    effects: [{ status: 'chilled', chance: 1, duration: 8, potency: 1.5 },
      { status: 'slowed', chance: 1, duration: 5, potency: 1 }]
  });

  /* ---------------- 弓手 ---------------- */

  defineSkill({
    id: 'archer_aimed_shot', name: '瞄準射擊', icon: '🎯', classId: 'archer',
    tier: 1, desc: '仔細瞄準後射出強力一箭。', maxRank: 5, levelReq: 1,
    cost: { resource: 'focus', amount: 18 }, cooldown: 0, castTime: 1.2,
    type: 'ranged', target: 'single', range: 12, power: 1.65, flatBonus: 6,
    element: 'physical', effects: []
  });
  defineSkill({
    id: 'archer_multi_shot', name: '多重射擊', icon: '🏹', classId: 'archer',
    tier: 1, desc: '同時射出多支箭矢攻擊前方敵人。', maxRank: 5, levelReq: 1,
    cost: { resource: 'focus', amount: 22 }, cooldown: 6, castTime: 0.4,
    type: 'ranged', target: 'cone', range: 9, radius: 9, power: 1.05,
    flatBonus: 4, element: 'physical', effects: []
  });
  defineSkill({
    id: 'archer_poison_arrow', name: '毒箭', icon: '☠️', classId: 'archer',
    tier: 1, desc: '淬毒箭矢使目標中毒。', maxRank: 5, levelReq: 2,
    cost: { resource: 'focus', amount: 14 }, cooldown: 8, castTime: 0.3,
    type: 'ranged', target: 'single', range: 11, power: 0.95, flatBonus: 4,
    element: 'poison',
    effects: [{ status: 'poison', chance: 1, duration: 8, potency: 0.4 }]
  });
  defineSkill({
    id: 'archer_piercing_arrow', name: '穿透箭', icon: '➡️', classId: 'archer',
    tier: 2, desc: '箭矢貫穿直線上的所有敵人。', maxRank: 5, levelReq: 5,
    prereq: ['archer_aimed_shot'],
    cost: { resource: 'focus', amount: 24 }, cooldown: 9, castTime: 0.6,
    type: 'ranged', target: 'line', range: 12, radius: 1, power: 1.4,
    flatBonus: 8, element: 'physical', effects: []
  });
  defineSkill({
    id: 'archer_explosive_arrow', name: '爆裂箭', icon: '💥', classId: 'archer',
    tier: 2, desc: '箭頭爆炸，對區域造成火焰傷害。', maxRank: 5, levelReq: 6,
    prereq: ['archer_multi_shot'],
    cost: { resource: 'focus', amount: 28 }, cooldown: 12, castTime: 0.5,
    type: 'ranged', target: 'aoe', range: 11, radius: 3, power: 1.5,
    flatBonus: 10, element: 'fire',
    effects: [{ status: 'burning', chance: 0.6, duration: 5, potency: 0.3 }]
  });
  defineSkill({
    id: 'archer_frost_arrow', name: '冰霜箭', icon: '❄️', classId: 'archer',
    tier: 2, desc: '冰霜箭矢緩速並寒冷目標。', maxRank: 5, levelReq: 5,
    prereq: ['archer_poison_arrow'],
    cost: { resource: 'focus', amount: 16 }, cooldown: 7, castTime: 0.3,
    type: 'ranged', target: 'single', range: 11, power: 1.1, flatBonus: 5,
    element: 'ice',
    effects: [{ status: 'chilled', chance: 1, duration: 6, potency: 1 },
      { status: 'slowed', chance: 0.8, duration: 3, potency: 0.8 }]
  });
  defineSkill({
    id: 'archer_hunters_mark', name: '獵人印記', icon: '🔖', classId: 'archer',
    tier: 3, desc: '標記獵物，使其更易受傷。', maxRank: 3, levelReq: 8,
    prereq: ['archer_piercing_arrow'],
    cost: { resource: 'focus', amount: 8 }, cooldown: 10, castTime: 0,
    type: 'debuff', target: 'single', range: 12, power: 0, flatBonus: 0,
    element: null,
    effects: [{ status: 'marked', chance: 1, duration: 20, potency: 1 },
      { status: 'vulnerable', chance: 1, duration: 20, potency: 0.8 }]
  });
  defineSkill({
    id: 'archer_rapid_fire', name: '快速射擊', icon: '🔫', classId: 'archer',
    tier: 3, desc: '短時間內攻速與專注回復大幅提升。', maxRank: 3,
    levelReq: 9, prereq: ['archer_explosive_arrow'],
    cost: { resource: 'focus', amount: 0 }, cooldown: 60, castTime: 0,
    type: 'buff', target: 'self', range: 0, power: 0, flatBonus: 0,
    element: null,
    effects: [{ status: 'haste', chance: 1, duration: 8, potency: 1.4 },
      { status: 'focused', chance: 1, duration: 8, potency: 1 }]
  });
  defineSkill({
    id: 'archer_evasion', name: '閃避步伐', icon: '🤸', classId: 'archer',
    tier: 3, desc: '靈活閃避，短時間閃避率大增。', maxRank: 3, levelReq: 8,
    prereq: ['archer_frost_arrow'],
    cost: { resource: 'focus', amount: 12 }, cooldown: 35, castTime: 0,
    type: 'buff', target: 'self', range: 0, power: 0, flatBonus: 0,
    element: null,
    effects: [{ status: 'evading', chance: 1, duration: 6, potency: 1 }]
  });
  defineSkill({
    id: 'archer_volley', name: '箭雨齊射', icon: '🌧️', classId: 'archer',
    tier: 4, desc: '向區域傾瀉箭雨。', maxRank: 3, levelReq: 14,
    prereq: ['archer_rapid_fire'],
    cost: { resource: 'focus', amount: 40 }, cooldown: 20, castTime: 1,
    type: 'ranged', target: 'aoe', range: 12, radius: 4.5, power: 1.9,
    flatBonus: 16, element: 'physical', effects: []
  });
  defineSkill({
    id: 'archer_snipe', name: '狙擊', icon: '🔭', classId: 'archer', tier: 4,
    desc: '超遠距離的致命一擊，暴擊率極高。', maxRank: 3, levelReq: 15,
    prereq: ['archer_hunters_mark'],
    cost: { resource: 'focus', amount: 45 }, cooldown: 18, castTime: 2,
    type: 'ranged', target: 'single', range: 16, power: 2.9, flatBonus: 24,
    element: 'physical', effects: [], tags: ['high_crit']
  });
  defineSkill({
    id: 'archer_eagle_eye', name: '鷹眼', icon: '🦅', classId: 'archer',
    tier: 2, desc: '被動：命中與暴擊率提升。', maxRank: 5, levelReq: 4,
    prereq: ['archer_aimed_shot'],
    cost: { resource: 'focus', amount: 0 }, cooldown: 0, castTime: 0,
    type: 'passive', target: 'self', range: 0, power: 0, flatBonus: 0,
    element: null, effects: [],
    passive: { accuracy: 0.02, critChance: 0.012 }
  });
  defineSkill({
    id: 'archer_swift_feet', name: '疾風步', icon: '🍃', classId: 'archer',
    tier: 3, desc: '被動：移動速度與閃避提升。', maxRank: 5, levelReq: 8,
    prereq: ['archer_eagle_eye'],
    cost: { resource: 'focus', amount: 0 }, cooldown: 0, castTime: 0,
    type: 'passive', target: 'self', range: 0, power: 0, flatBonus: 0,
    element: null, effects: [],
    passive: { speedPct: 0.03, dodge: 0.012 }
  });
  defineSkill({
    id: 'archer_camouflage', name: '偽裝', icon: '🌿', classId: 'archer',
    tier: 4, desc: '融入環境，進入潛行並加速。', maxRank: 3, levelReq: 14,
    prereq: ['archer_evasion'],
    cost: { resource: 'focus', amount: 20 }, cooldown: 90, castTime: 0,
    type: 'buff', target: 'self', range: 0, power: 0, flatBonus: 0,
    element: null,
    effects: [{ status: 'stealth', chance: 1, duration: 15, potency: 1 }]
  });
  defineSkill({
    id: 'archer_arrow_rain', name: '萬箭齊發', icon: '☔', classId: 'archer',
    tier: 5, desc: '召喚遮天蔽日的箭雨，覆蓋大範圍。', maxRank: 1,
    levelReq: 20, prereq: ['archer_volley'],
    cost: { resource: 'focus', amount: 60 }, cooldown: 75, castTime: 1.5,
    type: 'ranged', target: 'aoe', range: 13, radius: 6, power: 3.1,
    flatBonus: 45, element: 'physical',
    effects: [{ status: 'bleeding', chance: 0.7, duration: 6, potency: 0.4 }]
  });

  /* ---------------- 盜賊 ---------------- */

  defineSkill({
    id: 'rogue_sinister_strike', name: '邪惡攻擊', icon: '🗡️', classId: 'rogue',
    tier: 1, desc: '快速刺擊，造成物理傷害。', maxRank: 5, levelReq: 1,
    cost: { resource: 'energy', amount: 18 }, cooldown: 0, castTime: 0,
    type: 'melee', target: 'single', range: 1.6, power: 1.2, flatBonus: 4,
    element: 'physical', effects: []
  });
  defineSkill({
    id: 'rogue_backstab', name: '背刺', icon: '🔪', classId: 'rogue', tier: 1,
    desc: '從背後刺擊，暴擊率與傷害極高（站位加成由戰鬥判定）。',
    maxRank: 5, levelReq: 1,
    cost: { resource: 'energy', amount: 30 }, cooldown: 4, castTime: 0,
    type: 'melee', target: 'single', range: 1.6, power: 1.9, flatBonus: 8,
    element: 'physical', effects: [], tags: ['positional', 'high_crit']
  });
  defineSkill({
    id: 'rogue_poison_blade', name: '淬毒利刃', icon: '☠️', classId: 'rogue',
    tier: 1, desc: '為武器淬毒，攻擊附帶中毒效果（以增益狀態表示）。',
    maxRank: 3, levelReq: 2,
    cost: { resource: 'energy', amount: 15 }, cooldown: 30, castTime: 0,
    type: 'buff', target: 'self', range: 0, power: 0, flatBonus: 0,
    element: 'poison', tags: ['weapon_enchant'],
    effects: [{ status: 'focused', chance: 1, duration: 20, potency: 0.8 }]
  });
  defineSkill({
    id: 'rogue_eviscerate', name: '剔骨', icon: '🦴', classId: 'rogue', tier: 2,
    desc: '殘忍的終結技，造成大量傷害。', maxRank: 5, levelReq: 5,
    prereq: ['rogue_sinister_strike'],
    cost: { resource: 'energy', amount: 35 }, cooldown: 8, castTime: 0,
    type: 'melee', target: 'single', range: 1.6, power: 2.0, flatBonus: 12,
    element: 'physical', effects: []
  });
  defineSkill({
    id: 'rogue_rupture', name: '割裂', icon: '🩸', classId: 'rogue', tier: 2,
    desc: '造成傷口並持續流血。', maxRank: 5, levelReq: 5,
    prereq: ['rogue_poison_blade'],
    cost: { resource: 'energy', amount: 25 }, cooldown: 10, castTime: 0,
    type: 'melee', target: 'single', range: 1.6, power: 1.0, flatBonus: 5,
    element: 'physical',
    effects: [{ status: 'bleeding', chance: 1, duration: 10, potency: 0.45 }]
  });
  defineSkill({
    id: 'rogue_stealth', name: '潛行', icon: '👤', classId: 'rogue', tier: 2,
    desc: '進入潛行狀態，下一擊必定暴擊。', maxRank: 3, levelReq: 6,
    prereq: ['rogue_backstab'],
    cost: { resource: 'energy', amount: 0 }, cooldown: 20, castTime: 0,
    type: 'buff', target: 'self', range: 0, power: 0, flatBonus: 0,
    element: null,
    effects: [{ status: 'stealth', chance: 1, duration: 25, potency: 1 }]
  });
  defineSkill({
    id: 'rogue_kidney_shot', name: '腎擊', icon: '👊', classId: 'rogue', tier: 3,
    desc: '重擊要害，使目標暈眩。', maxRank: 3, levelReq: 8,
    prereq: ['rogue_eviscerate'],
    cost: { resource: 'energy', amount: 30 }, cooldown: 25, castTime: 0,
    type: 'melee', target: 'single', range: 1.6, power: 0.9, flatBonus: 5,
    element: 'physical',
    effects: [{ status: 'stunned', chance: 1, duration: 3, potency: 1 }]
  });
  defineSkill({
    id: 'rogue_fan_of_knives', name: '刀扇', icon: '🌀', classId: 'rogue',
    tier: 3, desc: '向四周投擲飛刀，攻擊所有近身敵人。', maxRank: 5,
    levelReq: 9, prereq: ['rogue_rupture'],
    cost: { resource: 'energy', amount: 35 }, cooldown: 9, castTime: 0,
    type: 'melee', target: 'aoe', range: 0, radius: 3.2, power: 1.25,
    flatBonus: 8, element: 'physical',
    effects: [{ status: 'poison', chance: 0.5, duration: 6, potency: 0.3 }]
  });
  defineSkill({
    id: 'rogue_shadow_step', name: '暗影步', icon: '🌑', classId: 'rogue',
    tier: 3, desc: '瞬移到目標身後並獲得加速（位移由移動系統執行）。',
    maxRank: 3, levelReq: 10, prereq: ['rogue_stealth'],
    cost: { resource: 'energy', amount: 20 }, cooldown: 18, castTime: 0,
    type: 'buff', target: 'single', range: 10, power: 0, flatBonus: 0,
    element: 'shadow', tags: ['mobility'],
    effects: [{ status: 'haste', chance: 1, duration: 4, potency: 1.2 }]
  });
  defineSkill({
    id: 'rogue_smoke_bomb', name: '煙霧彈', icon: '💣', classId: 'rogue',
    tier: 4, desc: '投擲煙霧彈致盲周圍敵人。', maxRank: 3, levelReq: 14,
    prereq: ['rogue_fan_of_knives'],
    cost: { resource: 'energy', amount: 25 }, cooldown: 45, castTime: 0,
    type: 'debuff', target: 'aoe', range: 0, radius: 4, power: 0,
    flatBonus: 0, element: null,
    effects: [{ status: 'blinded', chance: 1, duration: 5, potency: 1 }]
  });
  defineSkill({
    id: 'rogue_garrote', name: '絞喉', icon: '🧣', classId: 'rogue', tier: 4,
    desc: '勒住目標咽喉，沉默並造成流血。', maxRank: 3, levelReq: 15,
    prereq: ['rogue_kidney_shot'],
    cost: { resource: 'energy', amount: 32 }, cooldown: 20, castTime: 0,
    type: 'melee', target: 'single', range: 1.6, power: 1.5, flatBonus: 10,
    element: 'physical',
    effects: [{ status: 'silenced', chance: 1, duration: 4, potency: 1 },
      { status: 'bleeding', chance: 1, duration: 8, potency: 0.4 }]
  });
  defineSkill({
    id: 'rogue_deadly_precision', name: '致命精準', icon: '🎯', classId: 'rogue',
    tier: 2, desc: '被動：暴擊率與暴擊傷害提升。', maxRank: 5, levelReq: 4,
    prereq: ['rogue_backstab'],
    cost: { resource: 'energy', amount: 0 }, cooldown: 0, castTime: 0,
    type: 'passive', target: 'self', range: 0, power: 0, flatBonus: 0,
    element: null, effects: [],
    passive: { critChance: 0.015, critDmg: 0.06 }
  });
  defineSkill({
    id: 'rogue_agility', name: '靈巧身法', icon: '🐆', classId: 'rogue',
    tier: 3, desc: '被動：敏捷、閃避與攻速提升。', maxRank: 5, levelReq: 8,
    prereq: ['rogue_deadly_precision'],
    cost: { resource: 'energy', amount: 0 }, cooldown: 0, castTime: 0,
    type: 'passive', target: 'self', range: 0, power: 0, flatBonus: 0,
    element: null, effects: [],
    passive: { dex: 2, dodge: 0.012, attackSpeedPct: 0.02 }
  });
  defineSkill({
    id: 'rogue_vanish', name: '消失', icon: '🌫️', classId: 'rogue', tier: 4,
    desc: '在戰鬥中強行進入潛行並短暫無敵。', maxRank: 3, levelReq: 16,
    prereq: ['rogue_shadow_step'],
    cost: { resource: 'energy', amount: 0 }, cooldown: 120, castTime: 0,
    type: 'buff', target: 'self', range: 0, power: 0, flatBonus: 0,
    element: null,
    effects: [{ status: 'stealth', chance: 1, duration: 20, potency: 1 },
      { status: 'invulnerable', chance: 1, duration: 2, potency: 1 }]
  });
  defineSkill({
    id: 'rogue_assassination', name: '暗殺', icon: '☠️', classId: 'rogue',
    tier: 5, desc: '致命的暗殺一擊，對未察覺的目標傷害翻倍（戰鬥判定）。',
    maxRank: 1, levelReq: 20, prereq: ['rogue_garrote'],
    cost: { resource: 'energy', amount: 50 }, cooldown: 60, castTime: 0,
    type: 'melee', target: 'single', range: 1.6, power: 3.6, flatBonus: 40,
    element: 'shadow', tags: ['positional'],
    effects: [{ status: 'bleeding', chance: 1, duration: 8, potency: 0.5 }]
  });

  /* ---------------- 牧師 ---------------- */

  defineSkill({
    id: 'cleric_smite', name: '懲擊', icon: '✨', classId: 'cleric', tier: 1,
    desc: '以神聖之力打擊敵人。', maxRank: 5, levelReq: 1,
    cost: { resource: 'mana', amount: 10 }, cooldown: 0, castTime: 1,
    type: 'magic', target: 'single', range: 10, power: 1.35, flatBonus: 5,
    element: 'holy', effects: []
  });
  defineSkill({
    id: 'cleric_heal', name: '治療術', icon: '💚', classId: 'cleric', tier: 1,
    desc: '回復目標的生命值。', maxRank: 5, levelReq: 1,
    cost: { resource: 'mana', amount: 16 }, cooldown: 0, castTime: 1.5,
    type: 'heal', target: 'ally', range: 10, power: 1.7, flatBonus: 14,
    element: 'holy', effects: []
  });
  defineSkill({
    id: 'cleric_renew', name: '復甦術', icon: '🌱', classId: 'cleric', tier: 1,
    desc: '持續回復目標生命。', maxRank: 5, levelReq: 2,
    cost: { resource: 'mana', amount: 14 }, cooldown: 6, castTime: 0.5,
    type: 'heal', target: 'ally', range: 10, power: 0.6, flatBonus: 6,
    element: 'holy',
    effects: [{ status: 'renewal', chance: 1, duration: 12, potency: 0.55 }]
  });
  defineSkill({
    id: 'cleric_holy_fire', name: '神聖之火', icon: '🕯️', classId: 'cleric',
    tier: 2, desc: '聖焰焚燒敵人並持續造成傷害。', maxRank: 5, levelReq: 5,
    prereq: ['cleric_smite'],
    cost: { resource: 'mana', amount: 18 }, cooldown: 8, castTime: 0.8,
    type: 'magic', target: 'single', range: 10, power: 1.25, flatBonus: 7,
    element: 'holy',
    effects: [{ status: 'holy_fire', chance: 1, duration: 6, potency: 0.4 }]
  });
  defineSkill({
    id: 'cleric_shield_of_faith', name: '信仰之盾', icon: '🔰', classId: 'cleric',
    tier: 2, desc: '為隊友套上吸收傷害的護盾。', maxRank: 5, levelReq: 5,
    prereq: ['cleric_heal'],
    cost: { resource: 'mana', amount: 24 }, cooldown: 15, castTime: 0,
    type: 'buff', target: 'ally', range: 10, power: 1.9, flatBonus: 30,
    element: 'holy',
    effects: [{ status: 'shielded', chance: 1, duration: 12, potency: 1 }]
  });
  defineSkill({
    id: 'cleric_purify', name: '淨化', icon: '🕊️', classId: 'cleric', tier: 2,
    desc: '驅散目標身上的有害效果並小幅治療（驅散由戰鬥系統執行）。',
    maxRank: 3, levelReq: 6, prereq: ['cleric_renew'],
    cost: { resource: 'mana', amount: 18 }, cooldown: 10, castTime: 0.5,
    type: 'heal', target: 'ally', range: 10, power: 0.8, flatBonus: 10,
    element: 'holy', tags: ['dispel'], effects: []
  });
  defineSkill({
    id: 'cleric_holy_nova', name: '神聖新星', icon: '🌟', classId: 'cleric',
    tier: 3, desc: '聖光爆發，同時傷害敵人與治療隊友。', maxRank: 5,
    levelReq: 9, prereq: ['cleric_holy_fire'],
    cost: { resource: 'mana', amount: 36 }, cooldown: 14, castTime: 0.6,
    type: 'magic', target: 'aoe', range: 0, radius: 4, power: 1.35,
    flatBonus: 12, element: 'holy', tags: ['heal_allies'], effects: []
  });
  defineSkill({
    id: 'cleric_greater_heal', name: '強效治療', icon: '💖', classId: 'cleric',
    tier: 3, desc: '長時間吟唱的大量治療。', maxRank: 5, levelReq: 10,
    prereq: ['cleric_shield_of_faith'],
    cost: { resource: 'mana', amount: 42 }, cooldown: 6, castTime: 2.5,
    type: 'heal', target: 'ally', range: 11, power: 3.1, flatBonus: 30,
    element: 'holy', effects: []
  });
  defineSkill({
    id: 'cleric_blessing', name: '祝福術', icon: '🙏', classId: 'cleric',
    tier: 3, desc: '祝福隊友，全屬性提升。', maxRank: 3, levelReq: 8,
    prereq: ['cleric_purify'],
    cost: { resource: 'mana', amount: 30 }, cooldown: 60, castTime: 1,
    type: 'buff', target: 'ally', range: 10, power: 0, flatBonus: 0,
    element: 'holy',
    effects: [{ status: 'blessed', chance: 1, duration: 60, potency: 1 }]
  });
  defineSkill({
    id: 'cleric_judgment', name: '審判', icon: '⚖️', classId: 'cleric', tier: 4,
    desc: '神聖審判重擊敵人並使其易傷。', maxRank: 3, levelReq: 14,
    prereq: ['cleric_holy_nova'],
    cost: { resource: 'mana', amount: 34 }, cooldown: 16, castTime: 1,
    type: 'magic', target: 'single', range: 11, power: 2.3, flatBonus: 20,
    element: 'holy',
    effects: [{ status: 'vulnerable', chance: 1, duration: 8, potency: 1 }]
  });
  defineSkill({
    id: 'cleric_sacred_ground', name: '神聖之地', icon: '⛪', classId: 'cleric',
    tier: 4, desc: '祝聖地面，區域內隊友持續回復。', maxRank: 3,
    levelReq: 15, prereq: ['cleric_greater_heal'],
    cost: { resource: 'mana', amount: 55 }, cooldown: 45, castTime: 1.2,
    type: 'heal', target: 'aoe', range: 9, radius: 4.5, power: 1.6,
    flatBonus: 20, element: 'holy',
    effects: [{ status: 'regenerating', chance: 1, duration: 10,
      potency: 0.5 }]
  });
  defineSkill({
    id: 'cleric_resurrection', name: '復活術', icon: '🪽', classId: 'cleric',
    tier: 4, desc: '使倒下的隊友以部分生命復活（由戰鬥系統執行）。',
    maxRank: 1, levelReq: 16, prereq: ['cleric_blessing'],
    cost: { resource: 'mana', amount: 80 }, cooldown: 180, castTime: 4,
    type: 'heal', target: 'ally', range: 8, power: 2.0, flatBonus: 50,
    element: 'holy', tags: ['resurrect'], effects: []
  });
  defineSkill({
    id: 'cleric_blessed', name: '受祝福者', icon: '😇', classId: 'cleric',
    tier: 2, desc: '被動：智慧與魔力回復提升。', maxRank: 5, levelReq: 4,
    prereq: ['cleric_renew'],
    cost: { resource: 'mana', amount: 0 }, cooldown: 0, castTime: 0,
    type: 'passive', target: 'self', range: 0, power: 0, flatBonus: 0,
    element: null, effects: [],
    passive: { wis: 2, mpRegen: 0.4 }
  });
  defineSkill({
    id: 'cleric_guardian_angel', name: '守護天使', icon: '👼', classId: 'cleric',
    tier: 3, desc: '被動：魔法防禦、生命與神聖抗性提升。', maxRank: 5,
    levelReq: 8, prereq: ['cleric_blessed'],
    cost: { resource: 'mana', amount: 0 }, cooldown: 0, castTime: 0,
    type: 'passive', target: 'self', range: 0, power: 0, flatBonus: 0,
    element: null, effects: [],
    passive: { mdefPct: 0.04, maxHpPct: 0.02,
      resistances: { holy: 0.04, shadow: 0.04 } }
  });
  defineSkill({
    id: 'cleric_divine_wrath', name: '神之憤怒', icon: '🌩️', classId: 'cleric',
    tier: 5, desc: '召喚神聖雷霆轟擊大範圍敵人。', maxRank: 1, levelReq: 20,
    prereq: ['cleric_judgment'],
    cost: { resource: 'mana', amount: 90 }, cooldown: 70, castTime: 1.8,
    type: 'magic', target: 'aoe', range: 11, radius: 5, power: 3.2,
    flatBonus: 48, element: 'holy',
    effects: [{ status: 'stunned', chance: 0.6, duration: 2, potency: 1 },
      { status: 'holy_fire', chance: 1, duration: 6, potency: 0.5 }]
  });

  /* ---------------- 通用技能（any） ---------------- */

  defineSkill({
    id: 'common_first_aid', name: '急救', icon: '🩹', classId: 'any', tier: 1,
    desc: '包紮傷口，回復少量生命。', maxRank: 5, levelReq: 1,
    cost: { resource: 'mana', amount: 0 }, cooldown: 30, castTime: 2,
    type: 'heal', target: 'self', range: 0, power: 0.7, flatBonus: 25,
    element: null, effects: []
  });
  defineSkill({
    id: 'common_sprint', name: '疾跑', icon: '🏃', classId: 'any', tier: 1,
    desc: '短時間移動速度大幅提升。', maxRank: 3, levelReq: 1,
    cost: { resource: 'mana', amount: 0 }, cooldown: 45, castTime: 0,
    type: 'buff', target: 'self', range: 0, power: 0, flatBonus: 0,
    element: null,
    effects: [{ status: 'haste', chance: 1, duration: 6, potency: 1.3 }]
  });
  defineSkill({
    id: 'common_toughness', name: '堅韌', icon: '🧱', classId: 'any', tier: 2,
    desc: '被動：生命上限與防禦提升。', maxRank: 5, levelReq: 4,
    cost: { resource: 'mana', amount: 0 }, cooldown: 0, castTime: 0,
    type: 'passive', target: 'self', range: 0, power: 0, flatBonus: 0,
    element: null, effects: [],
    passive: { maxHpPct: 0.025, defPct: 0.02 }
  });
  defineSkill({
    id: 'common_meditation', name: '冥想', icon: '🧘', classId: 'any', tier: 2,
    desc: '被動：資源回復與冷卻縮減提升。', maxRank: 5, levelReq: 4,
    cost: { resource: 'mana', amount: 0 }, cooldown: 0, castTime: 0,
    type: 'passive', target: 'self', range: 0, power: 0, flatBonus: 0,
    element: null, effects: [],
    passive: { mpRegen: 0.5, cooldownReduction: 0.015 }
  });
  defineSkill({
    id: 'common_lucky_star', name: '幸運星', icon: '🌟', classId: 'any',
    tier: 3, desc: '被動：幸運與暴擊率提升。', maxRank: 5, levelReq: 8,
    prereq: ['common_toughness'],
    cost: { resource: 'mana', amount: 0 }, cooldown: 0, castTime: 0,
    type: 'passive', target: 'self', range: 0, power: 0, flatBonus: 0,
    element: null, effects: [],
    passive: { luk: 3, critChance: 0.01 }
  });

  RPG.SKILL_LIST = SKILL_LIST;
  RPG.SKILLS = indexById(SKILL_LIST);
  RPG.SKILL_IDS = SKILL_LIST.map(function (s) { return s.id; });

  function skillDef(skillId) {
    return SKILL_MAP[skillId] || null;
  }
  RPG.skillDef = skillDef;

  function skillsForClass(classId, includeCommon) {
    return SKILL_LIST.filter(function (s) {
      if (s.classId === classId) return true;
      return includeCommon !== false && s.classId === 'any';
    });
  }
  RPG.skillsForClass = skillsForClass;

  function skillsByTier(classId, tier) {
    return skillsForClass(classId).filter(function (s) {
      return s.tier === tier;
    });
  }
  RPG.skillsByTier = skillsByTier;

  // 技能在指定等級（rank）的實際數值；rank 夾在 1..maxRank。
  // power/flatBonus 隨 rank 成長，cost/cooldown 依 rankScaling 調整，
  // 狀態效果的 potency 與機率也小幅成長。
  function skillAtRank(skillId, rank) {
    var def = skillDef(skillId);
    if (!def) return null;
    var r = clampInt(rank == null ? 1 : rank, 1, def.maxRank);
    var steps = r - 1;
    var scaling = def.rankScaling;
    var power = def.power + scaling.powerPerRank * steps;
    var flatBonus = def.flatBonus * (1 + 0.18 * steps);
    var costAmount = Math.max(0,
      def.cost.amount + scaling.costPerRank * steps);
    var cooldown = Math.max(0,
      def.cooldown + scaling.cooldownPerRank * steps);
    var effects = def.effects.map(function (e) {
      return {
        status: e.status,
        chance: clamp01(e.chance + 0.02 * steps),
        duration: e.duration == null ? null : e.duration + 0.25 * steps,
        potency: e.potency * (1 + 0.12 * steps)
      };
    });
    var passive = null;
    if (def.passive) {
      passive = {};
      for (var key in def.passive) {
        if (!Object.prototype.hasOwnProperty.call(def.passive, key)) continue;
        var value = def.passive[key];
        if (key === 'resistances' && value && typeof value === 'object') {
          passive.resistances = {};
          for (var el in value) {
            if (Object.prototype.hasOwnProperty.call(value, el)) {
              passive.resistances[el] = value[el] * r;
            }
          }
        } else {
          passive[key] = toNumber(value) * r;
        }
      }
    }
    return {
      id: def.id,
      name: def.name,
      icon: def.icon,
      classId: def.classId,
      tier: def.tier,
      desc: def.desc,
      rank: r,
      maxRank: def.maxRank,
      levelReq: def.levelReq,
      prereq: def.prereq.slice(),
      cost: { resource: def.cost.resource, amount: Math.round(costAmount) },
      cooldown: roundTo(cooldown, 2),
      castTime: def.castTime,
      type: def.type,
      target: def.target,
      range: def.range,
      radius: def.radius,
      power: roundTo(power, 3),
      flatBonus: roundTo(flatBonus, 1),
      element: def.element,
      effects: effects,
      passive: passive,
      tags: def.tags.slice(),
      isPassive: def.type === 'passive',
      isUltimate: def.tier >= 5
    };
  }
  RPG.skillAtRank = skillAtRank;

  // 技能樹版面資料：依 tier 分組，附前置關係供 UI 連線。
  // 回傳 { classId, className, tiers: [{tier, levelReq, skills}],
  //         common: [...], edges: [{from, to}] }
  function skillTreeFor(classId) {
    var info = classDef(classId);
    var tiers = [];
    var edges = [];
    for (var tier = 1; tier <= 5; tier++) {
      var skills = SKILL_LIST.filter(function (s) {
        return s.classId === classId && s.tier === tier;
      });
      var levelReq = skills.length > 0
        ? Math.min.apply(null, skills.map(function (s) { return s.levelReq; }))
        : (TIER_LEVEL_REQ[tier] || 1);
      tiers.push({ tier: tier, levelReq: levelReq, skills: skills });
      skills.forEach(function (s) {
        s.prereq.forEach(function (pre) {
          edges.push({ from: pre, to: s.id });
        });
      });
    }
    var common = SKILL_LIST.filter(function (s) {
      return s.classId === 'any';
    });
    common.forEach(function (s) {
      s.prereq.forEach(function (pre) {
        edges.push({ from: pre, to: s.id });
      });
    });
    return {
      classId: classId,
      className: info ? info.name : classId,
      tiers: tiers,
      common: common,
      edges: edges,
      totalSkills: SKILL_LIST.filter(function (s) {
        return s.classId === classId;
      }).length
    };
  }
  RPG.skillTreeFor = skillTreeFor;

  // 技能說明文字（依 rank 產生實際數值），UI tooltip 直接可用。
  function skillDescription(skillId, rank) {
    var eff = skillAtRank(skillId, rank);
    if (!eff) return '';
    var lines = [];
    lines.push(eff.icon + ' ' + eff.name +
      (eff.maxRank > 1 ? ' ' + romanize(eff.rank) : ''));
    lines.push(eff.desc);
    var meta = [];
    if (eff.cost.amount > 0) {
      var resInfo = RPG.RESOURCE_INFO[eff.cost.resource];
      meta.push('消耗 ' + eff.cost.amount + ' ' +
        (resInfo ? resInfo.name : eff.cost.resource));
    }
    if (eff.cooldown > 0) meta.push('冷卻 ' + eff.cooldown + ' 秒');
    if (eff.castTime > 0) meta.push('施法 ' + eff.castTime + ' 秒');
    if (eff.range > 0) meta.push('距離 ' + eff.range);
    if (eff.radius > 0) meta.push('範圍 ' + eff.radius);
    if (meta.length > 0) lines.push(meta.join(' · '));
    if (eff.power > 0 && eff.type !== 'passive') {
      var verb = eff.type === 'heal' ? '治療' : '傷害';
      lines.push(verb + '倍率 ' + formatPercent(eff.power, 0) +
        (eff.flatBonus > 0 ? ' + ' + Math.round(eff.flatBonus) : ''));
    }
    if (eff.element) {
      lines.push('元素：' + elementName(eff.element));
    }
    eff.effects.forEach(function (e) {
      var sDef = statusDef(e.status);
      if (!sDef) return;
      lines.push(formatPercent(e.chance, 0) + ' 機率施加「' +
        sDef.name + '」' +
        (e.duration ? ' ' + roundTo(e.duration, 1) + ' 秒' : ''));
    });
    return lines.join('\n');
  }
  RPG.skillDescription = skillDescription;

  /* ============================================================
     名字產生器（zh-TW 奇幻風格）
     style: human（預設）/ elf / dwarf / orc / town / tavern /
            guild / weapon / title（稱號尾綴）
     rng 可傳 rng 物件、函式、種子數字或字串。
     ============================================================ */

  var NAME_PARTS = {
    surnames: ['林', '陳', '黃', '張', '李', '王', '吳', '劉', '蔡', '楊',
      '許', '鄭', '謝', '郭', '洪', '曾', '邱', '廖', '賴', '徐',
      '周', '葉', '蘇', '莊', '呂', '江', '何', '蕭', '羅', '高'],
    givenChars: ['子', '承', '宇', '軒', '浩', '晨', '星', '月', '風', '雲',
      '翔', '睿', '哲', '凱', '霖', '峰', '嵐', '澈', '曜', '凜',
      '雪', '櫻', '鈴', '葵', '澪', '遙', '紗', '璃', '澄', '茜',
      '蒼', '玄', '影', '刃', '弦', '澪', '楓', '桐', '梧', '檸'],
    elfPrefix: ['艾', '瑟', '莉', '菲', '希', '洛', '緹', '諾', '薇', '芙',
      '賽', '伊', '奧', '蕾', '梅', '珂', '璐', '黛', '綺', '沐'],
    elfSuffix: ['莉亞', '希爾', '諾兒', '薇恩', '瑟琳', '菲雅', '洛絲',
      '緹娜', '芙蕾', '伊絲', '蕾娜', '奧蘿', '梅莉', '珂兒'],
    dwarfPrefix: ['巴', '托', '葛', '杜', '布', '格', '穆', '哈', '索', '敦',
      '岡', '弗', '鄧', '凱', '羅'],
    dwarfSuffix: ['林', '格', '姆', '頓', '森', '德', '克', '恩', '爾', '夫'],
    dwarfClan: ['鐵鬚', '石拳', '銅盾', '山心', '熔爐', '黑巖', '金脈',
      '雷錘', '深礦', '堡壘'],
    orcPrefix: ['格', '瑪', '祖', '卡', '莫', '薩', '烏', '塔', '扎', '盧',
      '戈', '納', '什', '布'],
    orcSuffix: ['羅什', '加爾', '塔克', '莫格', '祖爾', '卡什', '薩爾',
      '烏格', '扎克', '盧恩'],
    epithets: ['破曉者', '夜行者', '龍裔', '風語者', '星詠者', '鐵壁',
      '影舞者', '聖劍使', '荒野獵手', '奧術賢者', '不死鳥', '蒼藍之刃',
      '緋紅之翼', '寂靜守望', '雷霆之子', '霜語者', '炎心', '月影',
      '晨星', '暮光行者'],
    townPrefix: ['青', '白', '紅', '金', '銀', '翠', '蒼', '晨', '暮', '星',
      '月', '風', '雲', '霧', '泉', '楓', '櫻', '松', '竹', '梅'],
    townSuffix: ['石鎮', '港', '村', '城', '原', '谷', '灣', '丘', '林',
      '橋', '塔', '堡', '驛', '集', '渡'],
    tavernAdj: ['醉', '眠', '金', '銀', '紅', '藍', '歡', '夢', '星', '月',
      '跳舞的', '歌唱的', '沉睡的', '微笑的'],
    tavernNoun: ['巨龍', '獨角獸', '矮人', '精靈', '貓頭鷹', '野豬', '騎士',
      '吟遊詩人', '寶箱', '月亮', '橡木桶', '壁爐'],
    guildAdj: ['蒼藍', '緋紅', '黃金', '白銀', '暗影', '晨星', '雷霆', '霜凍',
      '烈焰', '翡翠', '黑曜', '聖光'],
    guildNoun: ['之刃', '守望', '騎士團', '獵手', '賢者會', '之翼', '誓約',
      '遠征隊', '兄弟會', '秘社'],
    weaponAdj: ['破曉', '斷罪', '噬魂', '龍牙', '霜咬', '炎獄', '雷切',
      '月詠', '星隕', '蒼穹', '緋紅', '寂滅', '聖裁', '影縫'],
    weaponNoun: ['之劍', '之刃', '長弓', '法杖', '戰斧', '匕首', '長槍',
      '戰錘', '魔典', '寶珠']
  };

  function nameGenerator(rngInput, style) {
    var rng = asRng(rngInput);
    var p = NAME_PARTS;
    switch (style) {
      case 'elf':
        return rng.pick(p.elfPrefix) + rng.pick(p.elfSuffix);
      case 'dwarf':
        return rng.pick(p.dwarfPrefix) + rng.pick(p.dwarfSuffix) +
          '·' + rng.pick(p.dwarfClan);
      case 'orc':
        return rng.pick(p.orcPrefix) + rng.pick(p.orcSuffix);
      case 'town':
        return rng.pick(p.townPrefix) + rng.pick(p.townSuffix);
      case 'tavern':
        return rng.pick(p.tavernAdj) + rng.pick(p.tavernNoun) + '酒館';
      case 'guild':
        return rng.pick(p.guildAdj) + rng.pick(p.guildNoun);
      case 'weapon':
        return rng.pick(p.weaponAdj) + rng.pick(p.weaponNoun);
      case 'epithet':
      case 'title':
        return rng.pick(p.epithets);
      case 'fantasy': {
        var race = rng.pick(['human', 'elf', 'dwarf', 'orc']);
        var base = nameGenerator(rng, race);
        return rng.chance(0.35)
          ? base + '·' + rng.pick(p.epithets) : base;
      }
      case 'human':
      default: {
        var givenLen = rng.chance(0.72) ? 2 : 1;
        var given = '';
        for (var i = 0; i < givenLen; i++) given += rng.pick(p.givenChars);
        return rng.pick(p.surnames) + given;
      }
    }
  }
  RPG.nameGenerator = nameGenerator;

  // 一次產生多個不重複名字（NPC 批次生成用），嘗試上限避免無限迴圈。
  function generateNames(rngInput, style, count) {
    var rng = asRng(rngInput);
    var wanted = clampInt(count, 1, 500);
    var seen = {};
    var out = [];
    var attempts = 0;
    while (out.length < wanted && attempts < wanted * 30) {
      attempts++;
      var name = nameGenerator(rng, style);
      if (!seen[name]) {
        seen[name] = true;
        out.push(name);
      }
    }
    return out;
  }
  RPG.generateNames = generateNames;

  /* ---------------- 稱號 ---------------- */

  var CLASS_TITLES = {
    warrior: [
      [1, '見習戰士'], [5, '劍士'], [10, '騎士'], [15, '重裝騎士'],
      [20, '戰爭領主'], [30, '劍聖'], [40, '不敗戰神'], [50, '傳奇戰神'],
      [60, '戰神化身']
    ],
    mage: [
      [1, '魔法學徒'], [5, '法師'], [10, '元素使'], [15, '大法師'],
      [20, '奧術宗師'], [30, '賢者'], [40, '大賢者'], [50, '傳奇賢者'],
      [60, '魔導王']
    ],
    archer: [
      [1, '見習射手'], [5, '弓手'], [10, '神射手'], [15, '鷹眼射手'],
      [20, '荒野獵王'], [30, '箭聖'], [40, '百步穿楊'], [50, '傳奇獵手'],
      [60, '天弓']
    ],
    rogue: [
      [1, '小賊'], [5, '盜賊'], [10, '刺客'], [15, '影舞者'],
      [20, '暗影大師'], [30, '夜之王'], [40, '無影者'], [50, '傳奇刺客'],
      [60, '死神代行者']
    ],
    cleric: [
      [1, '見習牧師'], [5, '牧師'], [10, '祭司'], [15, '主教'],
      [20, '大主教'], [30, '聖者'], [40, '大聖者'], [50, '傳奇聖者'],
      [60, '神之使徒']
    ]
  };

  var GENERIC_TITLES = [
    [1, '冒險者'], [5, '熟練冒險者'], [10, '精英冒險者'],
    [20, '英雄'], [30, '大英雄'], [40, '傳奇英雄'], [50, '神話英雄'],
    [60, '活傳說']
  ];

  function titleForLevel(level, classId) {
    var table = CLASS_TITLES[classId] || GENERIC_TITLES;
    var title = table[0][1];
    for (var i = 0; i < table.length; i++) {
      if (level >= table[i][0]) title = table[i][1];
    }
    return title;
  }
  RPG.titleForLevel = titleForLevel;

  // 下一個稱號與所需等級；已達最高稱號回傳 null。
  function nextTitle(level, classId) {
    var table = CLASS_TITLES[classId] || GENERIC_TITLES;
    for (var i = 0; i < table.length; i++) {
      if (level < table[i][0]) {
        return { level: table[i][0], title: table[i][1] };
      }
    }
    return null;
  }
  RPG.nextTitle = nextTitle;

  /* ============================================================
     角色建立
     char.stats 為六大屬性；追蹤統計同時掛在 char.trackers 與
     char.stats2（同一物件參照，序列化時會展開、反序列化時重連）。
     ============================================================ */

  function emptyEquipment() {
    var eq = {};
    RPG.EQUIPMENT_SLOTS.forEach(function (slot) { eq[slot] = null; });
    return eq;
  }
  RPG.emptyEquipment = emptyEquipment;

  function emptyProfessions() {
    var out = {};
    RPG.PROFESSION_IDS.forEach(function (id) {
      out[id] = { level: 1, xp: 0 };
    });
    return out;
  }

  function emptyTrackers() {
    return {
      kills: 0, deaths: 0, questsDone: 0, goldEarned: 0,
      damageDealt: 0, damageTaken: 0, itemsCrafted: 0,
      dungeonsCleared: 0, playTimeSec: 0, healingDone: 0,
      criticalHits: 0, itemsLooted: 0, distanceTraveled: 0
    };
  }
  RPG.emptyTrackers = emptyTrackers;

  function emptyAttributeMap(value) {
    var out = {};
    RPG.ATTRIBUTES.forEach(function (attr) { out[attr] = value || 0; });
    return out;
  }

  function createCharacter(options) {
    options = options || {};
    var classId = isValidClass(options.classId)
      ? options.classId : 'warrior';
    var info = RPG.CLASSES[classId];
    var rng = asRng(options.seed);
    var name = trimName(options.name);
    if (!name) name = nameGenerator(rng, 'fantasy');

    var skills = {};
    info.startSkills.forEach(function (skillId) { skills[skillId] = 1; });

    var trackers = emptyTrackers();
    var char = {
      id: options.id || uid('char'),
      name: name,
      classId: classId,
      level: 1,
      xp: 0,
      xpNext: xpForLevel(1),
      gold: 100,
      stats: deepClone(info.base),
      hp: 1,
      mp: 0,
      skillPoints: 1,
      attributePoints: 0,
      skills: skills,
      equipment: emptyEquipment(),
      inventory: [],
      position: { zone: 'town_start', x: 10, y: 10 },
      statusEffects: [],
      professions: emptyProfessions(),
      achievements: {},
      trackers: trackers,
      stats2: trackers,
      cooldowns: {},
      growthRemainder: emptyAttributeMap(0),
      allocatedAttributes: emptyAttributeMap(0),
      flags: {},
      createdAt: Date.now(),
      seed: rng.state || 0
    };

    var derived = derivedStats(char);
    char.hp = derived.maxHp;
    // 怒氣/專注/能量職業開局資源：怒氣 0、專注與能量全滿。
    if (info.resource === 'rage') char.mp = 0;
    else char.mp = derived.maxMp;
    return char;
  }
  RPG.createCharacter = createCharacter;

  // 角色摘要：角色選擇畫面/隊伍欄直接可用。
  function characterSummary(char) {
    if (!char) return null;
    var info = classDef(char.classId);
    var derived = derivedStats(char);
    return {
      id: char.id,
      name: char.name,
      classId: char.classId,
      className: info ? info.name : char.classId,
      classIcon: info ? info.icon : '❓',
      classColor: info ? info.color : '#ffffff',
      level: char.level,
      title: titleForLevel(char.level, char.classId),
      xp: char.xp,
      xpNext: char.xpNext,
      xpPercent: char.xpNext > 0 ? clamp01(char.xp / char.xpNext) : 1,
      hp: Math.ceil(char.hp),
      maxHp: derived.maxHp,
      mp: Math.floor(char.mp),
      maxMp: derived.maxMp,
      resourceName: info ? info.resourceName : '魔力',
      gold: char.gold,
      powerScore: derived.powerScore,
      skillPoints: char.skillPoints,
      attributePoints: char.attributePoints,
      zone: char.position ? char.position.zone : null,
      playTimeSec: char.trackers ? char.trackers.playTimeSec : 0
    };
  }
  RPG.characterSummary = characterSummary;

  /* ---------------- 驗證 / 序列化 ---------------- */

  // 回傳錯誤訊息陣列（zh-TW）；空陣列代表角色資料合法。
  function validateCharacter(char) {
    var errors = [];
    if (!char || typeof char !== 'object') {
      return ['角色資料不存在或不是物件'];
    }
    if (!char.name || typeof char.name !== 'string' || !char.name.trim()) {
      errors.push('角色名稱不可為空');
    }
    if (!isValidClass(char.classId)) {
      errors.push('職業不合法：' + char.classId);
    }
    if (!isNumber(char.level) || char.level < 1 ||
        char.level > RPG.MAX_LEVEL) {
      errors.push('等級超出範圍：' + char.level);
    }
    if (!isNumber(char.xp) || char.xp < 0) errors.push('經驗值不合法');
    if (!isNumber(char.gold) || char.gold < 0) errors.push('金幣不合法');
    if (!isNumber(char.hp) || char.hp < 0) errors.push('生命值不合法');
    if (!isNumber(char.mp) || char.mp < 0) errors.push('資源值不合法');
    if (!char.stats || typeof char.stats !== 'object') {
      errors.push('缺少屬性資料');
    } else {
      RPG.ATTRIBUTES.forEach(function (attr) {
        if (!isNumber(char.stats[attr]) || char.stats[attr] < 0) {
          errors.push('屬性 ' + attr + ' 不合法');
        }
      });
    }
    if (char.skills && typeof char.skills === 'object') {
      for (var skillId in char.skills) {
        if (!Object.prototype.hasOwnProperty.call(char.skills, skillId)) {
          continue;
        }
        var def = skillDef(skillId);
        if (!def) {
          errors.push('未知技能：' + skillId);
        } else if (char.skills[skillId] < 1 ||
                   char.skills[skillId] > def.maxRank) {
          errors.push('技能等級超出範圍：' + def.name);
        } else if (def.classId !== 'any' && def.classId !== char.classId) {
          errors.push('技能不屬於此職業：' + def.name);
        }
      }
    }
    if (char.equipment && typeof char.equipment === 'object') {
      for (var slot in char.equipment) {
        if (!Object.prototype.hasOwnProperty.call(char.equipment, slot)) {
          continue;
        }
        if (RPG.EQUIPMENT_SLOTS.indexOf(slot) === -1) {
          errors.push('未知裝備欄位：' + slot);
        }
      }
    }
    if (!Array.isArray(char.inventory)) errors.push('背包必須是陣列');
    if (!Array.isArray(char.statusEffects)) {
      errors.push('狀態效果必須是陣列');
    } else {
      char.statusEffects.forEach(function (inst) {
        if (!inst || !statusDef(inst.id)) {
          errors.push('未知狀態效果：' + (inst && inst.id));
        }
      });
    }
    if (!char.position || typeof char.position.zone !== 'string') {
      errors.push('缺少位置資料');
    }
    if (isNumber(char.skillPoints) && char.skillPoints < 0) {
      errors.push('技能點不可為負');
    }
    if (isNumber(char.attributePoints) && char.attributePoints < 0) {
      errors.push('屬性點不可為負');
    }
    return errors;
  }
  RPG.validateCharacter = validateCharacter;

  // 純 JSON 安全複本；stats2 與 trackers 會各存一份（反序列化重連）。
  function serializeCharacter(char) {
    if (!char) return null;
    var copy = deepClone(char);
    copy.version = RPG.VERSION;
    return copy;
  }
  RPG.serializeCharacter = serializeCharacter;

  // 接受物件或 JSON 字串；缺漏欄位以預設值 backfill，
  // 未知技能/狀態會被移除（版本遷移），數值夾回合法範圍。
  function deserializeCharacter(data) {
    var raw = data;
    if (typeof data === 'string') {
      try { raw = JSON.parse(data); } catch (e) { return null; }
    }
    if (!raw || typeof raw !== 'object') return null;

    var classId = isValidClass(raw.classId) ? raw.classId : 'warrior';
    var template = createCharacter({
      name: raw.name || '無名冒險者', classId: classId
    });
    // 模板的技能/背包/狀態不應在 backfill 時被硬塞回來。
    template.skills = {};
    template.inventory = [];
    template.statusEffects = [];
    template.achievements = {};

    var char = mergeDefaults(raw, template);
    char.classId = classId;
    char.name = trimName(char.name) || template.name;
    char.level = clampInt(char.level, 1, RPG.MAX_LEVEL);
    char.xpNext = xpForLevel(char.level);
    char.xp = clamp(toNumber(char.xp), 0,
      char.level >= RPG.MAX_LEVEL ? char.xpNext : char.xpNext - 1);
    char.gold = Math.max(0, Math.floor(toNumber(char.gold)));
    char.skillPoints = Math.max(0, Math.floor(toNumber(char.skillPoints)));
    char.attributePoints = Math.max(0,
      Math.floor(toNumber(char.attributePoints)));

    RPG.ATTRIBUTES.forEach(function (attr) {
      char.stats[attr] = Math.max(1, Math.floor(toNumber(
        char.stats[attr], RPG.CLASSES[classId].base[attr])));
      char.growthRemainder[attr] = toNumber(char.growthRemainder[attr]);
      char.allocatedAttributes[attr] = Math.max(0,
        Math.floor(toNumber(char.allocatedAttributes[attr])));
    });

    var cleanSkills = {};
    for (var skillId in char.skills) {
      if (!Object.prototype.hasOwnProperty.call(char.skills, skillId)) {
        continue;
      }
      var def = skillDef(skillId);
      if (!def) continue;
      if (def.classId !== 'any' && def.classId !== classId) continue;
      cleanSkills[skillId] = clampInt(char.skills[skillId], 1, def.maxRank);
    }
    char.skills = cleanSkills;

    RPG.EQUIPMENT_SLOTS.forEach(function (slot) {
      if (!(slot in char.equipment)) char.equipment[slot] = null;
    });
    if (!Array.isArray(char.inventory)) char.inventory = [];
    char.statusEffects = (char.statusEffects || []).filter(function (inst) {
      return inst && statusDef(inst.id) && toNumber(inst.remaining) > 0;
    });
    RPG.PROFESSION_IDS.forEach(function (id) {
      var prof = char.professions[id] || { level: 1, xp: 0 };
      prof.level = clampInt(prof.level, 1, RPG.MAX_PROFESSION_LEVEL);
      prof.xp = Math.max(0, toNumber(prof.xp));
      char.professions[id] = prof;
    });

    // trackers 為準，stats2 重連到同一物件。
    var trackers = mergeDefaults(char.trackers || char.stats2,
      emptyTrackers());
    char.trackers = trackers;
    char.stats2 = trackers;

    var derived = derivedStats(char);
    char.hp = clamp(toNumber(char.hp, derived.maxHp), 0, derived.maxHp);
    char.mp = clamp(toNumber(char.mp), 0, derived.maxMp);
    delete char.version;
    return char;
  }
  RPG.deserializeCharacter = deserializeCharacter;

  /* ============================================================
     經驗與升級
     xpForLevel(level)：由 level 升到 level+1 所需經驗（本級進度）。
     char.xp 為本級已累積經驗，char.xpNext = xpForLevel(char.level)。
     totalXpForLevel(level)：從 1 級累積到 level 的總經驗。
     曲線：80 * level^1.55 + 40 * level（1級120、10級約3240、
     30級約16720、59級約46300），滿級 60。
     ============================================================ */

  function xpForLevel(level) {
    level = clampInt(level, 1, RPG.MAX_LEVEL);
    if (level >= RPG.MAX_LEVEL) return 0;
    return Math.round(80 * Math.pow(level, 1.55) + 40 * level);
  }
  RPG.xpForLevel = xpForLevel;
  RPG.xpToNextLevel = xpForLevel;

  var TOTAL_XP_TABLE = null;
  function totalXpForLevel(level) {
    if (!TOTAL_XP_TABLE) {
      TOTAL_XP_TABLE = [0, 0];
      var acc = 0;
      for (var l = 1; l < RPG.MAX_LEVEL; l++) {
        acc += xpForLevel(l);
        TOTAL_XP_TABLE[l + 1] = acc;
      }
    }
    level = clampInt(level, 1, RPG.MAX_LEVEL);
    return TOTAL_XP_TABLE[level] || 0;
  }
  RPG.totalXpForLevel = totalXpForLevel;

  // 經驗曲線表（UI/平衡檢視用）：[{level, xpToNext, totalXp}]
  function xpTable() {
    var rows = [];
    for (var l = 1; l <= RPG.MAX_LEVEL; l++) {
      rows.push({
        level: l,
        xpToNext: xpForLevel(l),
        totalXp: totalXpForLevel(l)
      });
    }
    return rows;
  }
  RPG.xpTable = xpTable;

  // 每升一級的點數獎勵：技能點 1（每 5 級額外 +1），屬性點 3。
  function levelUpRewards(level) {
    return {
      skillPoints: 1 + (level % 5 === 0 ? 1 : 0),
      attributePoints: 3
    };
  }
  RPG.levelUpRewards = levelUpRewards;

  // 套用職業成長：小數部分存入 growthRemainder 累積，不浪費。
  function applyLevelGrowth(char, levels) {
    var info = classDef(char.classId);
    if (!info) return;
    if (!char.growthRemainder) char.growthRemainder = emptyAttributeMap(0);
    RPG.ATTRIBUTES.forEach(function (attr) {
      var total = info.growth[attr] * levels + char.growthRemainder[attr];
      var whole = Math.floor(total);
      char.stats[attr] += whole;
      char.growthRemainder[attr] = roundTo(total - whole, 4);
    });
  }
  RPG.applyLevelGrowth = applyLevelGrowth;

  // 獲得經驗（就地修改 char）。升級時回滿生命與魔力類資源
  // （怒氣保留、專注/能量回滿）。回傳升級明細供 UI 播特效。
  function gainXp(char, amount) {
    var result = {
      leveled: false,
      levelsGained: [],
      skillPointsGained: 0,
      attributePointsGained: 0,
      xpGained: 0
    };
    if (!char || !(amount > 0)) return result;
    if (char.level >= RPG.MAX_LEVEL) {
      char.xp = 0;
      char.xpNext = 0;
      return result;
    }
    result.xpGained = Math.floor(amount);
    char.xp += result.xpGained;

    while (char.level < RPG.MAX_LEVEL && char.xp >= xpForLevel(char.level)) {
      char.xp -= xpForLevel(char.level);
      char.level += 1;
      result.leveled = true;
      result.levelsGained.push(char.level);
      var rewards = levelUpRewards(char.level);
      char.skillPoints += rewards.skillPoints;
      char.attributePoints += rewards.attributePoints;
      result.skillPointsGained += rewards.skillPoints;
      result.attributePointsGained += rewards.attributePoints;
      applyLevelGrowth(char, 1);
    }

    if (char.level >= RPG.MAX_LEVEL) {
      char.xp = 0;
      char.xpNext = 0;
    } else {
      char.xpNext = xpForLevel(char.level);
    }

    if (result.leveled) {
      var derived = derivedStats(char);
      char.hp = derived.maxHp;
      var info = classDef(char.classId);
      if (info && info.resource !== 'rage') char.mp = derived.maxMp;
      else char.mp = Math.min(char.mp, derived.maxMp);
    }
    return result;
  }
  RPG.gainXp = gainXp;

  // 直接設定等級（GM/測試/新遊戲跳級用）：補齊成長與點數，不發經驗。
  function setLevel(char, targetLevel) {
    if (!char) return { leveled: false, levelsGained: [] };
    targetLevel = clampInt(targetLevel, 1, RPG.MAX_LEVEL);
    var gained = [];
    while (char.level < targetLevel) {
      char.level += 1;
      gained.push(char.level);
      var rewards = levelUpRewards(char.level);
      char.skillPoints += rewards.skillPoints;
      char.attributePoints += rewards.attributePoints;
      applyLevelGrowth(char, 1);
    }
    char.xp = 0;
    char.xpNext = xpForLevel(char.level);
    var derived = derivedStats(char);
    char.hp = derived.maxHp;
    char.mp = derived.maxMp;
    return { leveled: gained.length > 0, levelsGained: gained };
  }
  RPG.setLevel = setLevel;

  /* ---------------- 屬性點 ---------------- */

  // 分配屬性點（就地修改）。回傳 {ok, reason, allocated}。
  function allocateAttribute(char, stat, points) {
    if (!char) return { ok: false, reason: '角色不存在' };
    if (RPG.ATTRIBUTES.indexOf(stat) === -1) {
      return { ok: false, reason: '未知屬性：' + stat };
    }
    points = Math.floor(toNumber(points, 1));
    if (points < 1) return { ok: false, reason: '點數必須大於 0' };
    if (char.attributePoints < points) {
      return {
        ok: false,
        reason: '屬性點不足（剩餘 ' + char.attributePoints + ' 點）'
      };
    }
    char.attributePoints -= points;
    char.stats[stat] += points;
    if (!char.allocatedAttributes) {
      char.allocatedAttributes = emptyAttributeMap(0);
    }
    char.allocatedAttributes[stat] += points;
    // 體質/智慧提升上限時，同步補上差額避免血條看起來變少。
    var derived = derivedStats(char);
    if (char.hp > derived.maxHp) char.hp = derived.maxHp;
    if (char.mp > derived.maxMp) char.mp = derived.maxMp;
    return { ok: true, reason: '', allocated: points, stat: stat };
  }
  RPG.allocateAttribute = allocateAttribute;

  // 洗屬性點：花費金幣，退回所有手動分配的屬性點。
  function respecAttributes(char) {
    if (!char) return { ok: false, reason: '角色不存在' };
    var allocated = char.allocatedAttributes || emptyAttributeMap(0);
    var total = sumBy(RPG.ATTRIBUTES, function (attr) {
      return allocated[attr] || 0;
    });
    if (total === 0) return { ok: false, reason: '沒有可重置的屬性點' };
    var cost = respecCost(char);
    if (char.gold < cost) {
      return {
        ok: false, cost: cost,
        reason: '金幣不足（需要 ' + cost + '，持有 ' + char.gold + '）'
      };
    }
    char.gold -= cost;
    RPG.ATTRIBUTES.forEach(function (attr) {
      char.stats[attr] -= allocated[attr] || 0;
      allocated[attr] = 0;
    });
    char.attributePoints += total;
    var derived = derivedStats(char);
    char.hp = Math.min(char.hp, derived.maxHp);
    char.mp = Math.min(char.mp, derived.maxMp);
    return { ok: true, reason: '', cost: cost, refunded: total };
  }
  RPG.respecAttributes = respecAttributes;

  // 洗點費用：依等級成長，50 + level^1.6 * 2（10級約179、30級約510）。
  function respecCost(char) {
    var level = char ? clampInt(char.level, 1, RPG.MAX_LEVEL) : 1;
    return Math.round(50 + Math.pow(level, 1.6) * 2);
  }
  RPG.respecCost = respecCost;

  /* ---------------- 金幣 ---------------- */

  function addGold(char, amount) {
    if (!char || !(amount > 0)) return char ? char.gold : 0;
    var gained = Math.floor(amount);
    char.gold += gained;
    if (char.trackers) char.trackers.goldEarned += gained;
    return char.gold;
  }
  RPG.addGold = addGold;

  function spendGold(char, amount) {
    amount = Math.floor(toNumber(amount));
    if (!char || amount < 0) return { ok: false, reason: '金額不合法' };
    if (char.gold < amount) {
      return {
        ok: false,
        reason: '金幣不足（需要 ' + amount + '，持有 ' + char.gold + '）'
      };
    }
    char.gold -= amount;
    return { ok: true, reason: '', gold: char.gold };
  }
  RPG.spendGold = spendGold;

  /* ---------------- 專業熟練度 ---------------- */

  // 專業經驗曲線：60 * level^1.4（1級60、25級約5400、49級約13900）。
  function professionXpForLevel(level) {
    level = clampInt(level, 1, RPG.MAX_PROFESSION_LEVEL);
    if (level >= RPG.MAX_PROFESSION_LEVEL) return 0;
    return Math.round(60 * Math.pow(level, 1.4));
  }
  RPG.professionXpForLevel = professionXpForLevel;

  function gainProfessionXp(char, professionId, amount) {
    var result = { leveled: false, levelsGained: [], level: 1, xp: 0 };
    if (!char || !RPG.PROFESSIONS[professionId] || !(amount > 0)) {
      return result;
    }
    if (!char.professions) char.professions = emptyProfessions();
    var prof = char.professions[professionId] ||
      (char.professions[professionId] = { level: 1, xp: 0 });
    if (prof.level >= RPG.MAX_PROFESSION_LEVEL) {
      result.level = prof.level;
      return result;
    }
    prof.xp += Math.floor(amount);
    while (prof.level < RPG.MAX_PROFESSION_LEVEL &&
           prof.xp >= professionXpForLevel(prof.level)) {
      prof.xp -= professionXpForLevel(prof.level);
      prof.level += 1;
      result.leveled = true;
      result.levelsGained.push(prof.level);
    }
    if (prof.level >= RPG.MAX_PROFESSION_LEVEL) prof.xp = 0;
    result.level = prof.level;
    result.xp = prof.xp;
    result.xpNext = professionXpForLevel(prof.level);
    result.title = professionTitle(prof.level);
    return result;
  }
  RPG.gainProfessionXp = gainProfessionXp;

  function professionSummary(char, professionId) {
    var def = RPG.PROFESSIONS[professionId];
    if (!def) return null;
    var prof = (char && char.professions && char.professions[professionId]) ||
      { level: 1, xp: 0 };
    var xpNext = professionXpForLevel(prof.level);
    return {
      id: def.id, name: def.name, icon: def.icon, desc: def.desc,
      level: prof.level, xp: prof.xp, xpNext: xpNext,
      xpPercent: xpNext > 0 ? clamp01(prof.xp / xpNext) : 1,
      title: professionTitle(prof.level)
    };
  }
  RPG.professionSummary = professionSummary;

  /* ---------------- 資源（魔力/怒氣/專注/能量） ---------------- */

  function resourceOf(char) {
    var info = char ? classDef(char.classId) : null;
    return info ? info.resource : 'mana';
  }
  RPG.resourceOf = resourceOf;

  // 消耗資源；cost 可為數字或 {resource, amount}。
  // 通用技能 cost.resource 可能與職業資源不同（如急救 0 消耗），
  // amount 為 0 時永遠成功；資源種類不符且 amount > 0 時視為
  // 以職業資源支付（避免跨職業技能卡死）。
  function spendResource(char, cost) {
    if (!char) return { ok: false, reason: '角色不存在' };
    var amount = isNumber(cost) ? cost : toNumber(cost && cost.amount);
    amount = Math.ceil(amount);
    if (amount <= 0) return { ok: true, reason: '', spent: 0, mp: char.mp };
    if (char.mp < amount) {
      var info = classDef(char.classId);
      return {
        ok: false,
        reason: (info ? info.resourceName : '資源') + '不足（需要 ' +
          amount + '，持有 ' + Math.floor(char.mp) + '）'
      };
    }
    char.mp -= amount;
    return { ok: true, reason: '', spent: amount, mp: char.mp };
  }
  RPG.spendResource = spendResource;

  function gainResource(char, amount) {
    if (!char || !(amount > 0)) return char ? char.mp : 0;
    var derived = derivedStats(char);
    char.mp = clamp(char.mp + amount, 0, derived.maxMp);
    return char.mp;
  }
  RPG.gainResource = gainResource;

  function hasResource(char, cost) {
    if (!char) return false;
    var amount = isNumber(cost) ? cost : toNumber(cost && cost.amount);
    return char.mp >= Math.ceil(amount);
  }
  RPG.hasResource = hasResource;

  /* ============================================================
     衍生數值管線 derivedStats
     來源依序疊加：職業基礎 -> 等級成長 -> 六大屬性 ->
     裝備（RPG.itemStats 若存在，呼叫時解析；否則讀 item.stats）
     -> 被動技能 -> 狀態效果修正。
     公式摘要：
       maxHp = (hpBase + (lv-1)*hpGrowth + vit*12 + 裝備hp)
               * (1 + maxHp%) * 狀態倍率
       maxMp = 魔力職業 (mpBase + (lv-1)*mpGrowth + wis*6 + int*4
               + 裝備mp) * (1 + maxMp%) * 狀態倍率；
               怒氣/專注/能量池不吃屬性，僅裝備可擴充。
       atk   = (5 + lv*1.5 + 職業屬性權重和 + 裝備atk)
               * (1 + atk%) * 狀態倍率（matk 同理）
       def   = (lv*0.7 + vit*0.8 + str*0.3 + 裝備def) * (1+def%) * 狀態
       mdef  = (lv*0.6 + wis*0.9 + int*0.4 + 裝備mdef) * (1+mdef%) * 狀態
       critChance = 5% + luk*0.15% + dex*0.05% + 裝備/被動/狀態（上限75%）
       dodge = 3% + dex*0.12% + luk*0.08% + ...（上限60%）
       accuracy = 85% + dex*0.15% + luk*0.05% + ...（上限99%）
       speed = (4.2 + dex*0.01 + 裝備) * (1+speed%) * 狀態（格/秒）
       attackSpeed = (1 + dex*0.004 + 裝備) * (1+攻速%) * 狀態（次/秒）
     statBreakdown 回傳每一來源的貢獻明細，供 UI 顯示。
     ============================================================ */

  function emptyBonuses() {
    var b = {
      str: 0, dex: 0, int: 0, vit: 0, wis: 0, luk: 0,
      hp: 0, mp: 0, atk: 0, matk: 0, def: 0, mdef: 0,
      atkPct: 0, matkPct: 0, defPct: 0, mdefPct: 0,
      maxHpPct: 0, maxMpPct: 0,
      critChance: 0, critDmg: 0, dodge: 0, accuracy: 0,
      speed: 0, speedPct: 0, attackSpeed: 0, attackSpeedPct: 0,
      cooldownReduction: 0, hpRegen: 0, mpRegen: 0,
      resistances: emptyResistances()
    };
    return b;
  }

  // 機率類欄位若大於 1 視為百分比寫法（5 代表 5%），正規化為分數。
  function asFraction(v) {
    v = toNumber(v);
    if (v > 1) return v / 100;
    if (v < -1) return v / 100;
    return v;
  }

  var BONUS_ALIASES = {
    hp: ['hp', 'maxHp', 'health'],
    mp: ['mp', 'maxMp', 'mana'],
    atk: ['atk', 'attack', 'physicalAttack'],
    matk: ['matk', 'magicAttack', 'spellPower'],
    def: ['def', 'defense', 'armor'],
    mdef: ['mdef', 'magicDefense', 'magicResist'],
    critChance: ['critChance', 'crit', 'criticalChance'],
    critDmg: ['critDmg', 'critDamage', 'criticalDamage'],
    dodge: ['dodge', 'evasion'],
    accuracy: ['accuracy', 'hitChance'],
    speed: ['speed', 'moveSpeed'],
    attackSpeed: ['attackSpeed'],
    cooldownReduction: ['cooldownReduction', 'cdr'],
    hpRegen: ['hpRegen', 'healthRegen'],
    mpRegen: ['mpRegen', 'manaRegen']
  };

  var FRACTION_BONUS_KEYS = {
    critChance: true, dodge: true, accuracy: true,
    cooldownReduction: true
  };

  // 把任意來源的屬性物件（裝備/被動/詞綴）累加進 bonuses。
  function accumulateBonuses(bonuses, source) {
    if (!source || typeof source !== 'object') return bonuses;
    RPG.ATTRIBUTES.forEach(function (attr) {
      bonuses[attr] += toNumber(source[attr]);
    });
    for (var key in BONUS_ALIASES) {
      if (!Object.prototype.hasOwnProperty.call(BONUS_ALIASES, key)) continue;
      var aliases = BONUS_ALIASES[key];
      for (var i = 0; i < aliases.length; i++) {
        if (isNumber(source[aliases[i]])) {
          bonuses[key] += FRACTION_BONUS_KEYS[key]
            ? asFraction(source[aliases[i]]) : source[aliases[i]];
          break;
        }
      }
    }
    ['atkPct', 'matkPct', 'defPct', 'mdefPct', 'maxHpPct', 'maxMpPct',
     'speedPct', 'attackSpeedPct'].forEach(function (pctKey) {
      bonuses[pctKey] += asFraction(source[pctKey]);
    });
    if (source.resistances && typeof source.resistances === 'object') {
      RPG.ELEMENT_IDS.forEach(function (el) {
        bonuses.resistances[el] += asFraction(source.resistances[el]);
      });
    }
    return bonuses;
  }

  // 裝備加成：優先用物品系統的 RPG.itemStats(instance)（呼叫時解析，
  // 本檔載入時不依賴它存在）；沒有時退回 item.stats / item.bonuses /
  // item 本身的數值欄位。
  function collectEquipmentBonuses(char) {
    var bonuses = emptyBonuses();
    if (!char || !char.equipment) return bonuses;
    RPG.EQUIPMENT_SLOTS.forEach(function (slot) {
      var item = char.equipment[slot];
      if (!item) return;
      var stats = null;
      if (typeof RPG.itemStats === 'function') {
        try { stats = RPG.itemStats(item); } catch (e) { stats = null; }
      }
      if (!stats || typeof stats !== 'object') {
        stats = item.stats || item.bonuses || item;
      }
      accumulateBonuses(bonuses, stats);
    });
    return bonuses;
  }
  RPG.collectEquipmentBonuses = collectEquipmentBonuses;

  // 被動技能加成：依已學等級（rank）縮放後累加。
  function collectPassiveBonuses(char) {
    var bonuses = emptyBonuses();
    if (!char || !char.skills) return bonuses;
    for (var skillId in char.skills) {
      if (!Object.prototype.hasOwnProperty.call(char.skills, skillId)) {
        continue;
      }
      var def = skillDef(skillId);
      if (!def || def.type !== 'passive' || !def.passive) continue;
      var eff = skillAtRank(skillId, char.skills[skillId]);
      if (eff && eff.passive) accumulateBonuses(bonuses, eff.passive);
    }
    return bonuses;
  }
  RPG.collectPassiveBonuses = collectPassiveBonuses;

  // 狀態修正彙總：回傳 { mult: {stat:倍率}, add: {stat:增量},
  // resistances: {element:增量} }。strength 縮放偏離幅度，
  // 可疊加狀態以層數次方/倍增套用。
  function collectStatusModifiers(entity) {
    var mult = {};
    var add = {};
    var resistances = emptyResistances();
    var list = (entity && entity.statusEffects) || [];
    list.forEach(function (inst) {
      var def = statusDef(inst.id);
      if (!def) return;
      var stacks = clampInt(inst.stacks || 1, 1, def.maxStacks);
      var strength = isNumber(inst.strength)
        ? clamp(inst.strength, 0, 3) : 1;
      for (var key in def.modifiers) {
        if (!Object.prototype.hasOwnProperty.call(def.modifiers, key)) {
          continue;
        }
        var value = def.modifiers[key];
        if (key.indexOf('resistances.') === 0) {
          var el = key.slice('resistances.'.length);
          if (el in resistances) {
            resistances[el] += value * strength * stacks;
          }
        } else if (ADDITIVE_MODIFIER_STATS[key]) {
          add[key] = (add[key] || 0) + value * strength * stacks;
        } else {
          var factor = 1 + (value - 1) * strength;
          var applied = Math.pow(factor, stacks);
          mult[key] = (mult[key] == null ? 1 : mult[key]) * applied;
        }
      }
    });
    return { mult: mult, add: add, resistances: resistances };
  }
  RPG.collectStatusModifiers = collectStatusModifiers;

  function statusMult(mods, key) {
    return mods.mult[key] == null ? 1 : mods.mult[key];
  }

  function statusAdd(mods, key) {
    return mods.add[key] || 0;
  }

  // 有效屬性 = (基礎 + 裝備 + 被動) * 狀態倍率，四捨五入。
  function effectiveAttributes(char, equip, passive, mods) {
    var out = {};
    RPG.ATTRIBUTES.forEach(function (attr) {
      var raw = toNumber(char.stats && char.stats[attr]) +
        equip[attr] + passive[attr];
      out[attr] = Math.max(1, Math.round(raw * statusMult(mods, attr)));
    });
    return out;
  }
  RPG.effectiveAttributes = function (char) {
    if (!char) return emptyAttributeMap(0);
    return effectiveAttributes(char,
      collectEquipmentBonuses(char),
      collectPassiveBonuses(char),
      collectStatusModifiers(char));
  };

  function weightedAttrSum(attrs, weights) {
    var total = 0;
    for (var attr in weights) {
      if (Object.prototype.hasOwnProperty.call(weights, attr)) {
        total += (attrs[attr] || 0) * weights[attr];
      }
    }
    return total;
  }

  function computeDerived(char) {
    var info = classDef(char && char.classId) || RPG.CLASSES.warrior;
    var level = clampInt(char && char.level, 1, RPG.MAX_LEVEL);
    var equip = collectEquipmentBonuses(char);
    var passive = collectPassiveBonuses(char);
    var mods = collectStatusModifiers(char);
    var attrs = effectiveAttributes(char || { stats: info.base },
      equip, passive, mods);
    var weights = attackWeights(info.id);

    var hpComponents = {
      classBase: info.hpBase,
      levelGrowth: (level - 1) * info.hpGrowth,
      attributes: attrs.vit * 12,
      equipment: equip.hp,
      passives: passive.hp,
      percentMultiplier: 1 + equip.maxHpPct + passive.maxHpPct,
      statusMultiplier: statusMult(mods, 'maxHp')
    };
    var maxHp = Math.max(1, Math.round(
      (hpComponents.classBase + hpComponents.levelGrowth +
        hpComponents.attributes + hpComponents.equipment +
        hpComponents.passives) *
      hpComponents.percentMultiplier * hpComponents.statusMultiplier));

    var isMana = info.resource === 'mana';
    var mpComponents = {
      classBase: info.mpBase,
      levelGrowth: (level - 1) * info.mpGrowth,
      attributes: isMana ? attrs.wis * 6 + attrs.int * 4 : 0,
      equipment: equip.mp,
      passives: passive.mp,
      percentMultiplier: 1 + equip.maxMpPct + passive.maxMpPct,
      statusMultiplier: statusMult(mods, 'maxMp')
    };
    var maxMp = Math.max(1, Math.round(
      (mpComponents.classBase + mpComponents.levelGrowth +
        mpComponents.attributes + mpComponents.equipment +
        mpComponents.passives) *
      mpComponents.percentMultiplier * mpComponents.statusMultiplier));
    if (!isMana) maxMp = Math.min(maxMp, 250);

    var atkComponents = {
      base: 5 + level * 1.5,
      attributes: weightedAttrSum(attrs, weights.atk),
      equipment: equip.atk,
      passives: passive.atk,
      percentMultiplier: 1 + equip.atkPct + passive.atkPct,
      statusMultiplier: statusMult(mods, 'atk')
    };
    var atk = Math.round(
      (atkComponents.base + atkComponents.attributes +
        atkComponents.equipment + atkComponents.passives) *
      atkComponents.percentMultiplier * atkComponents.statusMultiplier);

    var matkComponents = {
      base: 5 + level * 1.5,
      attributes: weightedAttrSum(attrs, weights.matk),
      equipment: equip.matk,
      passives: passive.matk,
      percentMultiplier: 1 + equip.matkPct + passive.matkPct,
      statusMultiplier: statusMult(mods, 'matk')
    };
    var matk = Math.round(
      (matkComponents.base + matkComponents.attributes +
        matkComponents.equipment + matkComponents.passives) *
      matkComponents.percentMultiplier * matkComponents.statusMultiplier);

    var defComponents = {
      base: level * 0.7,
      attributes: attrs.vit * 0.8 + attrs.str * 0.3,
      equipment: equip.def,
      passives: passive.def,
      percentMultiplier: 1 + equip.defPct + passive.defPct,
      statusMultiplier: statusMult(mods, 'def')
    };
    var def = Math.round(
      (defComponents.base + defComponents.attributes +
        defComponents.equipment + defComponents.passives) *
      defComponents.percentMultiplier * defComponents.statusMultiplier);

    var mdefComponents = {
      base: level * 0.6,
      attributes: attrs.wis * 0.9 + attrs.int * 0.4,
      equipment: equip.mdef,
      passives: passive.mdef,
      percentMultiplier: 1 + equip.mdefPct + passive.mdefPct,
      statusMultiplier: statusMult(mods, 'mdef')
    };
    var mdef = Math.round(
      (mdefComponents.base + mdefComponents.attributes +
        mdefComponents.equipment + mdefComponents.passives) *
      mdefComponents.percentMultiplier * mdefComponents.statusMultiplier);

    var critChance = clamp(
      0.05 + attrs.luk * 0.0015 + attrs.dex * 0.0005 +
      equip.critChance + passive.critChance +
      statusAdd(mods, 'critChance'), 0, 0.75);
    var critDmg = clamp(
      1.5 + attrs.luk * 0.004 + equip.critDmg + passive.critDmg +
      statusAdd(mods, 'critDmg'), 1, 3.5);
    var dodge = clamp(
      0.03 + attrs.dex * 0.0012 + attrs.luk * 0.0008 +
      equip.dodge + passive.dodge + statusAdd(mods, 'dodge'), 0, 0.6);
    var accuracy = clamp(
      0.85 + attrs.dex * 0.0015 + attrs.luk * 0.0005 +
      equip.accuracy + passive.accuracy + statusAdd(mods, 'accuracy'),
      0.5, 0.99);
    var speed = clamp(
      (4.2 + attrs.dex * 0.01 + equip.speed + passive.speed) *
      (1 + equip.speedPct + passive.speedPct) *
      statusMult(mods, 'speed'), 0.5, 12);
    var attackSpeed = clamp(
      (1 + attrs.dex * 0.004 + equip.attackSpeed + passive.attackSpeed) *
      (1 + equip.attackSpeedPct + passive.attackSpeedPct) *
      statusMult(mods, 'attackSpeed'), 0.2, 3);
    var cooldownReduction = clamp(
      equip.cooldownReduction + passive.cooldownReduction +
      statusAdd(mods, 'cooldownReduction'), 0, 0.6);
    var hpRegen = Math.max(0,
      (0.5 + attrs.vit * 0.08 + level * 0.05 +
        equip.hpRegen + passive.hpRegen) * statusMult(mods, 'hpRegen'));

    var mpRegenBase;
    if (info.resource === 'mana') {
      mpRegenBase = 0.8 + attrs.wis * 0.12 + attrs.int * 0.05;
    } else if (info.resource === 'focus') {
      mpRegenBase = 9 + attrs.dex * 0.05;
    } else if (info.resource === 'energy') {
      mpRegenBase = 11 + attrs.dex * 0.05;
    } else {
      mpRegenBase = 0;
    }
    var mpRegen = Math.max(0,
      (mpRegenBase + equip.mpRegen + passive.mpRegen) *
      statusMult(mods, 'mpRegen'));

    var resistances = emptyResistances();
    RPG.ELEMENT_IDS.forEach(function (el) {
      resistances[el] = clamp(
        equip.resistances[el] + passive.resistances[el] +
        mods.resistances[el], -0.5, 0.75);
    });

    var derived = {
      maxHp: maxHp,
      maxMp: maxMp,
      atk: atk,
      matk: matk,
      def: def,
      mdef: mdef,
      critChance: roundTo(critChance, 4),
      critDmg: roundTo(critDmg, 3),
      dodge: roundTo(dodge, 4),
      accuracy: roundTo(accuracy, 4),
      speed: roundTo(speed, 2),
      attackSpeed: roundTo(attackSpeed, 3),
      cooldownReduction: roundTo(cooldownReduction, 4),
      hpRegen: roundTo(hpRegen, 2),
      mpRegen: roundTo(mpRegen, 2),
      resistances: resistances,
      attributes: attrs,
      level: level,
      classId: info.id,
      resource: info.resource,
      powerScore: 0
    };
    derived.powerScore = powerScoreFromDerived(derived);
    return {
      derived: derived,
      breakdown: {
        attributes: {
          base: deepClone((char && char.stats) || info.base),
          equipment: pickAttributes(equip),
          passives: pickAttributes(passive),
          effective: attrs
        },
        equipment: equip,
        passives: passive,
        statusModifiers: mods,
        components: {
          maxHp: hpComponents,
          maxMp: mpComponents,
          atk: atkComponents,
          matk: matkComponents,
          def: defComponents,
          mdef: mdefComponents
        }
      }
    };
  }

  function pickAttributes(bonuses) {
    var out = {};
    RPG.ATTRIBUTES.forEach(function (attr) { out[attr] = bonuses[attr]; });
    return out;
  }

  // 戰力評分：加權總和，供角色畫面/隊伍招募/難度參考。
  function powerScoreFromDerived(d) {
    return Math.round(
      d.maxHp * 0.35 + d.maxMp * 0.12 +
      d.atk * 4.2 + d.matk * 4.2 +
      d.def * 3 + d.mdef * 3 +
      d.critChance * 220 + (d.critDmg - 1) * 60 +
      d.dodge * 180 + d.accuracy * 40 +
      d.speed * 6 + d.attackSpeed * 25 +
      d.level * 18);
  }
  RPG.powerScoreFromDerived = powerScoreFromDerived;

  function derivedStats(char) {
    return computeDerived(char).derived;
  }
  RPG.derivedStats = derivedStats;

  // 每來源貢獻明細：{ derived, attributes, equipment, passives,
  // statusModifiers, components }，UI 屬性面板直接渲染。
  function statBreakdown(char) {
    var result = computeDerived(char);
    var breakdown = result.breakdown;
    breakdown.derived = result.derived;
    return breakdown;
  }
  RPG.statBreakdown = statBreakdown;

  function powerScore(char) {
    if (!char) return 0;
    if (isNumber(char.powerScore) && !char.classId) return char.powerScore;
    return derivedStats(char).powerScore;
  }
  RPG.powerScore = powerScore;

  // 戰力評級文字（依與同級基準的比值）。
  function powerRating(char) {
    var score = powerScore(char);
    var level = char ? clampInt(char.level, 1, RPG.MAX_LEVEL) : 1;
    var baseline = 550 + level * level * 6 + level * 55;
    var ratio = score / baseline;
    var grade;
    if (ratio >= 1.8) grade = 'SSS';
    else if (ratio >= 1.5) grade = 'SS';
    else if (ratio >= 1.3) grade = 'S';
    else if (ratio >= 1.15) grade = 'A';
    else if (ratio >= 1.0) grade = 'B';
    else if (ratio >= 0.85) grade = 'C';
    else if (ratio >= 0.7) grade = 'D';
    else grade = 'E';
    return { score: score, baseline: Math.round(baseline),
      ratio: roundTo(ratio, 2), grade: grade };
  }
  RPG.powerRating = powerRating;

  /* ============================================================
     技能學習 / 洗技能 / 施放檢查 / 冷卻
     ============================================================ */

  function skillRank(char, skillId) {
    if (!char || !char.skills) return 0;
    return Math.floor(toNumber(char.skills[skillId]));
  }
  RPG.skillRank = skillRank;

  function hasSkill(char, skillId) {
    return skillRank(char, skillId) > 0;
  }
  RPG.hasSkill = hasSkill;

  // 已投入的技能點總數（含起始技能的 1 點；洗技能時全數退回）。
  function skillPointsSpent(char) {
    if (!char || !char.skills) return 0;
    var total = 0;
    for (var skillId in char.skills) {
      if (Object.prototype.hasOwnProperty.call(char.skills, skillId)) {
        total += Math.max(0, Math.floor(toNumber(char.skills[skillId])));
      }
    }
    return total;
  }
  RPG.skillPointsSpent = skillPointsSpent;

  // 是否可學習/升級技能；reason 為 zh-TW 原因（UI 直接顯示）。
  function canLearnSkill(char, skillId) {
    var def = skillDef(skillId);
    if (!char) return { ok: false, reason: '角色不存在' };
    if (!def) return { ok: false, reason: '未知技能：' + skillId };
    if (def.classId !== 'any' && def.classId !== char.classId) {
      var info = classDef(def.classId);
      return {
        ok: false,
        reason: '此技能屬於' + (info ? info.name : def.classId)
      };
    }
    var rank = skillRank(char, skillId);
    if (rank >= def.maxRank) {
      return { ok: false, reason: '「' + def.name + '」已達最高等級' };
    }
    if (char.level < def.levelReq) {
      return {
        ok: false,
        reason: '需要等級 ' + def.levelReq + '（目前 ' + char.level + '）'
      };
    }
    for (var i = 0; i < def.prereq.length; i++) {
      var preId = def.prereq[i];
      if (!hasSkill(char, preId)) {
        var preDef = skillDef(preId);
        return {
          ok: false,
          reason: '需要先學習「' + (preDef ? preDef.name : preId) + '」'
        };
      }
    }
    if (char.skillPoints < 1) {
      return { ok: false, reason: '技能點不足' };
    }
    return { ok: true, reason: '', nextRank: rank + 1 };
  }
  RPG.canLearnSkill = canLearnSkill;

  function learnSkill(char, skillId) {
    var check = canLearnSkill(char, skillId);
    if (!check.ok) return { ok: false, reason: check.reason, rank: 0 };
    if (!char.skills) char.skills = {};
    char.skillPoints -= 1;
    char.skills[skillId] = skillRank(char, skillId) + 1;
    return {
      ok: true, reason: '',
      rank: char.skills[skillId],
      skillPoints: char.skillPoints
    };
  }
  RPG.learnSkill = learnSkill;

  // 洗技能：花費金幣，退回全部技能點並清空已學技能
  // （起始技能也一併退回，玩家可重新配置）。
  function respecSkills(char) {
    if (!char) return { ok: false, reason: '角色不存在' };
    var spent = skillPointsSpent(char);
    if (spent === 0) return { ok: false, reason: '尚未學習任何技能' };
    var cost = respecCost(char);
    if (char.gold < cost) {
      return {
        ok: false, cost: cost,
        reason: '金幣不足（需要 ' + cost + '，持有 ' + char.gold + '）'
      };
    }
    char.gold -= cost;
    char.skills = {};
    char.skillPoints += spent;
    char.cooldowns = {};
    var derived = derivedStats(char);
    char.hp = Math.min(char.hp, derived.maxHp);
    char.mp = Math.min(char.mp, derived.maxMp);
    return {
      ok: true, reason: '', cost: cost,
      refunded: spent, skillPoints: char.skillPoints
    };
  }
  RPG.respecSkills = respecSkills;

  // 已學技能清單（含實際數值），技能欄 UI 用；可依類型過濾。
  function learnedSkills(char, typeFilter) {
    if (!char || !char.skills) return [];
    var out = [];
    for (var skillId in char.skills) {
      if (!Object.prototype.hasOwnProperty.call(char.skills, skillId)) {
        continue;
      }
      var eff = skillAtRank(skillId, char.skills[skillId]);
      if (!eff) continue;
      if (typeFilter && eff.type !== typeFilter) continue;
      out.push(eff);
    }
    out.sort(function (a, b) {
      return a.tier - b.tier || a.name.localeCompare(b.name, 'zh-Hant');
    });
    return out;
  }
  RPG.learnedSkills = learnedSkills;

  function activeSkills(char) {
    return learnedSkills(char).filter(function (s) {
      return s.type !== 'passive';
    });
  }
  RPG.activeSkills = activeSkills;

  /* ---------------- 冷卻 ---------------- */

  function cooldownRemaining(char, skillId) {
    if (!char || !char.cooldowns) return 0;
    return Math.max(0, toNumber(char.cooldowns[skillId]));
  }
  RPG.cooldownRemaining = cooldownRemaining;

  function isSkillReady(char, skillId) {
    return cooldownRemaining(char, skillId) <= 0;
  }
  RPG.isSkillReady = isSkillReady;

  // 開始冷卻（套用冷卻縮減）；回傳實際冷卻秒數。
  function startCooldown(char, skillId) {
    var eff = skillAtRank(skillId, Math.max(1, skillRank(char, skillId)));
    if (!char || !eff) return 0;
    if (!char.cooldowns) char.cooldowns = {};
    var cdr = derivedStats(char).cooldownReduction;
    var seconds = roundTo(eff.cooldown * (1 - cdr), 2);
    if (seconds > 0) char.cooldowns[skillId] = seconds;
    else delete char.cooldowns[skillId];
    return seconds;
  }
  RPG.startCooldown = startCooldown;

  function tickCooldowns(char, dt) {
    if (!char || !char.cooldowns || !(dt > 0)) return;
    for (var skillId in char.cooldowns) {
      if (!Object.prototype.hasOwnProperty.call(char.cooldowns, skillId)) {
        continue;
      }
      char.cooldowns[skillId] -= dt;
      if (char.cooldowns[skillId] <= 0) delete char.cooldowns[skillId];
    }
  }
  RPG.tickCooldowns = tickCooldowns;

  /* ---------------- 施放檢查 ---------------- */

  // 綜合檢查：已學、冷卻、資源、控制狀態、距離（options.distance）。
  // 不實際扣資源/上冷卻；戰鬥系統確認施放後呼叫 spendResource +
  // startCooldown，或直接用 castSkill 一次完成。
  function canCastSkill(char, skillId, options) {
    options = options || {};
    var def = skillDef(skillId);
    if (!char) return { ok: false, reason: '角色不存在' };
    if (!def) return { ok: false, reason: '未知技能：' + skillId };
    if (def.type === 'passive') {
      return { ok: false, reason: '被動技能無法施放' };
    }
    if (!hasSkill(char, skillId)) {
      return { ok: false, reason: '尚未學習「' + def.name + '」' };
    }
    if (char.hp <= 0) return { ok: false, reason: '角色已倒下' };
    if (!canAct(char)) {
      return { ok: false, reason: '目前無法行動' };
    }
    if (def.type === 'magic' && !canCast(char)) {
      return { ok: false, reason: '被沉默，無法施法' };
    }
    var remaining = cooldownRemaining(char, skillId);
    if (remaining > 0) {
      return {
        ok: false, cooldownRemaining: remaining,
        reason: '「' + def.name + '」冷卻中（剩餘 ' +
          roundTo(remaining, 1) + ' 秒）'
      };
    }
    var eff = skillAtRank(skillId, skillRank(char, skillId));
    if (!hasResource(char, eff.cost)) {
      var info = classDef(char.classId);
      return {
        ok: false,
        reason: (info ? info.resourceName : '資源') + '不足（需要 ' +
          eff.cost.amount + '）'
      };
    }
    if (isNumber(options.distance) && eff.range > 0 &&
        options.distance > eff.range) {
      return {
        ok: false,
        reason: '目標太遠（距離 ' + roundTo(options.distance, 1) +
          '，技能距離 ' + eff.range + '）'
      };
    }
    return { ok: true, reason: '', skill: eff };
  }
  RPG.canCastSkill = canCastSkill;

  // 檢查 + 扣資源 + 上冷卻一次完成；回傳 {ok, reason, skill}。
  // 傷害/效果套用由戰鬥系統依 skill 數值執行。
  function castSkill(char, skillId, options) {
    var check = canCastSkill(char, skillId, options);
    if (!check.ok) return check;
    spendResource(char, check.skill.cost);
    var cooldown = startCooldown(char, skillId);
    return {
      ok: true, reason: '', skill: check.skill,
      cooldown: cooldown, mp: char.mp
    };
  }
  RPG.castSkill = castSkill;

  /* ============================================================
     狀態效果執行期
     entity 形狀：{ hp, maxHp?, classId?, statusEffects: [實例] }
     實例：{ id, remaining, duration, potency, strength, stacks,
             tickTimer, source }
     角色 maxHp 由 derivedStats 推導；敵人實例用其 maxHp 欄位。
     ============================================================ */

  function entityMaxHp(entity) {
    if (!entity) return 1;
    if (isNumber(entity.maxHp) && entity.maxHp > 0) return entity.maxHp;
    if (entity.classId && entity.stats) return derivedStats(entity).maxHp;
    if (isNumber(entity.hp) && entity.hp > 0) return entity.hp;
    return 1;
  }
  RPG.entityMaxHp = entityMaxHp;

  function findStatus(entity, statusId) {
    if (!entity || !entity.statusEffects) return null;
    for (var i = 0; i < entity.statusEffects.length; i++) {
      if (entity.statusEffects[i].id === statusId) {
        return entity.statusEffects[i];
      }
    }
    return null;
  }
  RPG.findStatus = findStatus;

  function hasStatus(entity, statusId) {
    return !!findStatus(entity, statusId);
  }
  RPG.hasStatus = hasStatus;

  // 施加狀態。options: {duration, potency, strength, stacks, source, rng,
  // chance}。chance 提供時先擲骰（rng 可為 rng 物件/種子），失敗回 null。
  // 可疊加狀態增加層數並刷新持續時間；不可疊加則刷新時間並取較強 potency。
  // 回傳狀態實例（或 null 表示未命中/未知狀態）。
  function applyStatus(entity, statusId, options) {
    options = options || {};
    var def = statusDef(statusId);
    if (!entity || !def) return null;
    if (options.chance != null && options.chance < 1) {
      var rng = asRng(options.rng);
      if (!rng.chance(options.chance)) return null;
    }
    if (!Array.isArray(entity.statusEffects)) entity.statusEffects = [];

    var duration = options.duration == null
      ? def.defaultDuration : Math.max(0, toNumber(options.duration));
    var potency = options.potency == null
      ? 10 : toNumber(options.potency);
    var strength;
    if (isNumber(options.strength)) {
      strength = clamp(options.strength, 0, 3);
    } else if (options.potency != null && potency <= 3) {
      strength = clamp(potency, 0, 3);
    } else {
      strength = 1;
    }
    var addStacks = clampInt(options.stacks || 1, 1, def.maxStacks);

    var existing = findStatus(entity, statusId);
    if (existing) {
      if (def.stackable) {
        existing.stacks = Math.min(def.maxStacks,
          (existing.stacks || 1) + addStacks);
      }
      existing.remaining = Math.max(existing.remaining, duration);
      existing.duration = Math.max(existing.duration || 0, duration);
      existing.potency = Math.max(existing.potency || 0, potency);
      existing.strength = Math.max(existing.strength || 1, strength);
      if (options.source != null) existing.source = options.source;
      return existing;
    }

    var inst = {
      id: statusId,
      remaining: duration,
      duration: duration,
      potency: potency,
      strength: strength,
      stacks: addStacks,
      tickTimer: 0,
      source: options.source == null ? null : options.source
    };
    entity.statusEffects.push(inst);
    return inst;
  }
  RPG.applyStatus = applyStatus;

  // 移除狀態（可指定移除層數）；回傳是否真的移除了。
  function removeStatus(entity, statusId, stacks) {
    if (!entity || !entity.statusEffects) return false;
    for (var i = 0; i < entity.statusEffects.length; i++) {
      var inst = entity.statusEffects[i];
      if (inst.id !== statusId) continue;
      if (stacks && inst.stacks > stacks) {
        inst.stacks -= stacks;
        return true;
      }
      entity.statusEffects.splice(i, 1);
      return true;
    }
    return false;
  }
  RPG.removeStatus = removeStatus;

  // 驅散：移除所有可驅散的有害（或有益）狀態，回傳被移除的 id 列表。
  function dispelStatuses(entity, options) {
    options = options || {};
    var removed = [];
    if (!entity || !entity.statusEffects) return removed;
    entity.statusEffects = entity.statusEffects.filter(function (inst) {
      var def = statusDef(inst.id);
      if (!def || !def.dispellable) return true;
      var isBeneficial = def.beneficial;
      var shouldRemove = options.beneficial ? isBeneficial : !isBeneficial;
      if (shouldRemove) removed.push(inst.id);
      return !shouldRemove;
    });
    return removed;
  }
  RPG.dispelStatuses = dispelStatuses;

  function clearStatuses(entity) {
    if (entity) entity.statusEffects = [];
  }
  RPG.clearStatuses = clearStatuses;

  function activeStatuses(entity) {
    if (!entity || !entity.statusEffects) return [];
    return entity.statusEffects.map(function (inst) {
      var def = statusDef(inst.id);
      return {
        id: inst.id,
        name: def ? def.name : inst.id,
        icon: def ? def.icon : '✦',
        type: def ? def.type : 'debuff',
        remaining: roundTo(inst.remaining, 1),
        duration: inst.duration,
        stacks: inst.stacks || 1,
        potency: inst.potency,
        percentRemaining: inst.duration > 0
          ? clamp01(inst.remaining / inst.duration) : 0
      };
    });
  }
  RPG.activeStatuses = activeStatuses;

  /* ---- 控制狀態查詢 ---- */

  function statusFlag(entity, flag) {
    if (!entity || !entity.statusEffects) return false;
    for (var i = 0; i < entity.statusEffects.length; i++) {
      var def = statusDef(entity.statusEffects[i].id);
      if (def && def[flag]) return true;
    }
    return false;
  }

  function canAct(entity) {
    if (!entity || entity.hp <= 0) return false;
    return !statusFlag(entity, 'preventsAction');
  }
  RPG.canAct = canAct;

  function canMove(entity) {
    if (!entity || entity.hp <= 0) return false;
    return !statusFlag(entity, 'preventsMove') &&
      !statusFlag(entity, 'preventsAction');
  }
  RPG.canMove = canMove;

  function canCast(entity) {
    if (!entity || entity.hp <= 0) return false;
    return !statusFlag(entity, 'preventsCast') &&
      !statusFlag(entity, 'preventsAction');
  }
  RPG.canCast = canCast;

  function isStunned(entity) {
    return hasStatus(entity, 'stunned') || hasStatus(entity, 'frozen');
  }
  RPG.isStunned = isStunned;

  /* ---- 狀態跳動 ---- */

  // 推進狀態時間 dt 秒：dot/hot 依 tickInterval 跳動並修改 hp，
  // 到期移除。回傳事件列表 [{type:'dot'|'hot'|'expire', status,
  // statusId, amount, stacks, hp}]，供 UI 飄字/日誌。
  // 無敵狀態下 dot 不扣血（amount 仍回報但 hp 不變，blocked:true）。
  function tickStatuses(entity, dt) {
    var events = [];
    if (!entity || !entity.statusEffects || !(dt > 0)) return events;
    var maxHp = entityMaxHp(entity);
    var invulnerable = hasStatus(entity, 'invulnerable');
    var survivors = [];

    entity.statusEffects.forEach(function (inst) {
      var def = statusDef(inst.id);
      if (!def) return;
      inst.remaining -= dt;
      var stacks = inst.stacks || 1;

      if ((def.damagePerTick > 0 || def.healPerTick > 0) &&
          def.tickInterval > 0) {
        inst.tickTimer = (inst.tickTimer || 0) + dt;
        while (inst.tickTimer >= def.tickInterval) {
          inst.tickTimer -= def.tickInterval;
          if (def.damagePerTick > 0 && entity.hp > 0) {
            var dmg = inst.potency * def.damagePerTick * stacks;
            var applied = invulnerable ? 0 : dmg;
            entity.hp = clamp(entity.hp - applied, 0, maxHp);
            events.push({
              type: 'dot', status: inst.id, statusId: inst.id,
              amount: roundTo(dmg, 1), applied: roundTo(applied, 1),
              blocked: invulnerable, element: def.element,
              stacks: stacks, hp: entity.hp
            });
          }
          if (def.healPerTick > 0 && entity.hp > 0) {
            var heal = inst.potency * def.healPerTick * stacks;
            var before = entity.hp;
            entity.hp = clamp(entity.hp + heal, 0, maxHp);
            events.push({
              type: 'hot', status: inst.id, statusId: inst.id,
              amount: roundTo(heal, 1),
              applied: roundTo(entity.hp - before, 1),
              stacks: stacks, hp: entity.hp
            });
          }
        }
      }

      if (inst.remaining <= 0) {
        events.push({
          type: 'expire', status: inst.id, statusId: inst.id,
          amount: 0, stacks: stacks, hp: entity.hp
        });
      } else {
        survivors.push(inst);
      }
    });

    entity.statusEffects = survivors;
    return events;
  }
  RPG.tickStatuses = tickStatuses;

  /* ============================================================
     角色每幀推進：狀態、冷卻、回復、資源、遊玩時間。
     options.inCombat 時生命回復減半、怒氣不消退；
     脫戰時怒氣以每秒 3 點消退。
     ============================================================ */

  function tickCharacter(char, dt, options) {
    options = options || {};
    var events = [];
    if (!char || !(dt > 0)) return events;
    events = tickStatuses(char, dt);
    tickCooldowns(char, dt);

    var derived = derivedStats(char);
    if (char.hp > 0 && char.hp < derived.maxHp) {
      var regenRate = derived.hpRegen * (options.inCombat ? 0.5 : 1);
      char.hp = clamp(char.hp + regenRate * dt, 0, derived.maxHp);
    } else if (char.hp > derived.maxHp) {
      char.hp = derived.maxHp;
    }

    var info = classDef(char.classId);
    if (info && info.resource === 'rage') {
      if (!options.inCombat && char.mp > 0) {
        char.mp = Math.max(0, char.mp - 3 * dt);
      }
    } else {
      char.mp = clamp(char.mp + derived.mpRegen * dt, 0, derived.maxMp);
    }
    if (char.mp > derived.maxMp) char.mp = derived.maxMp;

    if (char.trackers) char.trackers.playTimeSec += dt;
    return events;
  }
  RPG.tickCharacter = tickCharacter;

  // 受擊獲得怒氣（戰士）；其他職業回傳目前資源不變。
  function gainRageOnHit(char, damageTaken) {
    if (!char || resourceOf(char) !== 'rage') return char ? char.mp : 0;
    var derived = derivedStats(char);
    var gain = 4 + Math.min(16, toNumber(damageTaken) /
      Math.max(1, derived.maxHp) * 120);
    char.mp = clamp(char.mp + gain, 0, derived.maxMp);
    return char.mp;
  }
  RPG.gainRageOnHit = gainRageOnHit;

  function gainRageOnAttack(char) {
    if (!char || resourceOf(char) !== 'rage') return char ? char.mp : 0;
    var derived = derivedStats(char);
    char.mp = clamp(char.mp + 6, 0, derived.maxMp);
    return char.mp;
  }
  RPG.gainRageOnAttack = gainRageOnAttack;

  /* ============================================================
     戰鬥數學（供 rpg-combat 等兄弟模組共用）
     減傷公式：defense / (defense + 50 + 攻擊者等級 * 8)，上限 75%。
     命中率 = 攻擊者 accuracy - 防禦者 dodge，夾在 [5%, 99%]。
     ============================================================ */

  function mitigation(defense, attackerLevel) {
    defense = Math.max(0, toNumber(defense));
    var level = clampInt(attackerLevel || 1, 1, RPG.MAX_LEVEL);
    return clamp(defense / (defense + 50 + level * 8), 0, 0.75);
  }
  RPG.mitigation = mitigation;

  // 把角色 / 敵人實例 / 已算好的 derived 正規化成 derived 形狀。
  function asDerived(entity) {
    if (!entity) {
      return {
        maxHp: 1, maxMp: 0, atk: 0, matk: 0, def: 0, mdef: 0,
        critChance: 0, critDmg: 1.5, dodge: 0, accuracy: 0.85,
        speed: 4, attackSpeed: 1, cooldownReduction: 0,
        hpRegen: 0, mpRegen: 0, resistances: emptyResistances(),
        level: 1, powerScore: 0
      };
    }
    if (entity.classId && entity.stats) return derivedStats(entity);
    var resistances = emptyResistances();
    if (entity.resistances) {
      RPG.ELEMENT_IDS.forEach(function (el) {
        resistances[el] = asFraction(entity.resistances[el]);
      });
    }
    return {
      maxHp: toNumber(entity.maxHp, toNumber(entity.hp, 1)),
      maxMp: toNumber(entity.maxMp),
      atk: toNumber(entity.atk, toNumber(entity.attack)),
      matk: toNumber(entity.matk, toNumber(entity.magicAttack)),
      def: toNumber(entity.def, toNumber(entity.defense)),
      mdef: toNumber(entity.mdef, toNumber(entity.magicDefense)),
      critChance: asFraction(entity.critChance),
      critDmg: isNumber(entity.critDmg) ? entity.critDmg : 1.5,
      dodge: asFraction(entity.dodge),
      accuracy: isNumber(entity.accuracy)
        ? asFraction(entity.accuracy) : 0.85,
      speed: isNumber(entity.speed) ? entity.speed : 4,
      attackSpeed: isNumber(entity.attackSpeed) ? entity.attackSpeed : 1,
      cooldownReduction: asFraction(entity.cooldownReduction),
      hpRegen: toNumber(entity.hpRegen),
      mpRegen: toNumber(entity.mpRegen),
      resistances: resistances,
      level: clampInt(entity.level || 1, 1, RPG.MAX_LEVEL),
      powerScore: toNumber(entity.powerScore)
    };
  }
  RPG.asDerived = asDerived;

  function hitChance(attacker, defender) {
    var atk = asDerived(attacker);
    var def = asDerived(defender);
    var levelDiff = (atk.level - def.level) * 0.005;
    return clamp(atk.accuracy - def.dodge + levelDiff, 0.05, 0.99);
  }
  RPG.hitChance = hitChance;

  function rollHit(attacker, defender, rngInput) {
    var rng = asRng(rngInput);
    var chance = hitChance(attacker, defender);
    var roll = rng.next();
    return { hit: roll < chance, chance: chance, roll: roll };
  }
  RPG.rollHit = rollHit;

  // 傷害計算（假設已命中；命中判定用 rollHit）。
  // options: { skill: skillAtRank 結果, power, flatBonus, element,
  //   type, rng, variance（預設 0.1）, canCrit, guaranteedCrit,
  //   targetHpPercent（斬殺類技能用） }
  // 回傳明細供 UI 飄字與戰鬥日誌：{damage, rawDamage, isCrit,
  //   critMultiplier, mitigation, elementMultiplier, element}
  function calculateDamage(attacker, defender, options) {
    options = options || {};
    var atkD = asDerived(attacker);
    var defD = asDerived(defender);
    var skill = options.skill || null;
    var type = options.type || (skill && skill.type) || 'melee';
    var element = options.element !== undefined
      ? options.element : (skill ? skill.element : 'physical');
    var power = options.power != null
      ? options.power : (skill ? skill.power : 1);
    var flatBonus = options.flatBonus != null
      ? options.flatBonus : (skill ? skill.flatBonus : 0);
    var attackStat = type === 'magic' ? atkD.matk : atkD.atk;
    var raw = attackStat * power + flatBonus;

    var tags = (skill && skill.tags) || options.tags || [];
    if (tags.indexOf('execute') >= 0) {
      var hpPercent = options.targetHpPercent;
      if (hpPercent == null && defender && isNumber(defender.hp)) {
        hpPercent = defender.hp / entityMaxHp(defender);
      }
      if (hpPercent != null && hpPercent < 0.35) {
        raw *= 1 + (0.35 - hpPercent) * 2.2;
      }
    }
    if (tags.indexOf('positional') >= 0 && options.fromBehind) {
      raw *= 1.35;
    }

    var rng = options.rng ? asRng(options.rng) : null;
    var variance = options.variance == null ? 0.1 : options.variance;
    if (rng && variance > 0) raw = rng.variance(raw, variance);

    var isCrit = false;
    var critMultiplier = 1;
    if (options.canCrit !== false) {
      var critChance = atkD.critChance;
      if (tags.indexOf('high_crit') >= 0) critChance += 0.25;
      if (attacker && hasStatus(attacker, 'stealth')) {
        critChance = 1;
      }
      if (options.guaranteedCrit) critChance = 1;
      if (critChance >= 1 || (rng && rng.chance(critChance))) {
        isCrit = true;
        critMultiplier = atkD.critDmg;
      }
    }

    var defense = (element && element !== 'physical') || type === 'magic'
      ? defD.mdef : defD.def;
    var mit = mitigation(defense, atkD.level);
    var elemMult = elementMultiplier(element || 'physical',
      defD.resistances, defender && defender.element);
    var damage = raw * critMultiplier * (1 - mit) * elemMult;

    return {
      damage: Math.max(1, Math.round(damage)),
      rawDamage: roundTo(raw, 1),
      isCrit: isCrit,
      critMultiplier: critMultiplier,
      mitigation: roundTo(mit, 4),
      elementMultiplier: roundTo(elemMult, 3),
      element: element || 'physical',
      type: type
    };
  }
  RPG.calculateDamage = calculateDamage;

  function calculateHealing(caster, options) {
    options = options || {};
    var casterD = asDerived(caster);
    var skill = options.skill || null;
    var power = options.power != null
      ? options.power : (skill ? skill.power : 1);
    var flatBonus = options.flatBonus != null
      ? options.flatBonus : (skill ? skill.flatBonus : 0);
    var raw = casterD.matk * power + flatBonus;
    var rng = options.rng ? asRng(options.rng) : null;
    if (rng) raw = rng.variance(raw, 0.08);
    var isCrit = false;
    if (rng && rng.chance(casterD.critChance)) {
      isCrit = true;
      raw *= casterD.critDmg;
    }
    return {
      healing: Math.max(1, Math.round(raw)),
      isCrit: isCrit
    };
  }
  RPG.calculateHealing = calculateHealing;

  // 實際扣血：處理護盾吸收、無敵、死亡與追蹤統計。
  // options: {element, source（攻擊者角色，用於統計）, ignoreShield}
  function applyDamage(entity, amount, options) {
    options = options || {};
    var result = {
      damageTaken: 0, absorbed: 0, blocked: false,
      hp: entity ? entity.hp : 0, died: false
    };
    if (!entity || !(amount > 0) || entity.hp <= 0) return result;
    if (hasStatus(entity, 'invulnerable')) {
      result.blocked = true;
      return result;
    }
    var remaining = amount;
    var shield = findStatus(entity, 'shielded');
    if (shield && !options.ignoreShield && shield.potency > 0) {
      result.absorbed = Math.min(shield.potency, remaining);
      shield.potency -= result.absorbed;
      remaining -= result.absorbed;
      if (shield.potency <= 0) removeStatus(entity, 'shielded');
    }
    var wasAlive = entity.hp > 0;
    entity.hp = clamp(entity.hp - remaining, 0, entityMaxHp(entity));
    result.damageTaken = roundTo(remaining, 1);
    result.hp = entity.hp;
    result.died = wasAlive && entity.hp <= 0;
    if (entity.trackers) {
      entity.trackers.damageTaken += result.damageTaken;
      if (result.died) entity.trackers.deaths += 1;
    }
    if (options.source && options.source.trackers) {
      options.source.trackers.damageDealt += result.damageTaken;
      if (options.isCrit) options.source.trackers.criticalHits += 1;
      if (result.died) options.source.trackers.kills += 1;
    }
    if (entity.classId) gainRageOnHit(entity, result.damageTaken);
    return result;
  }
  RPG.applyDamage = applyDamage;

  function healEntity(entity, amount, source) {
    var result = { healing: 0, hp: entity ? entity.hp : 0 };
    if (!entity || !(amount > 0) || entity.hp <= 0) return result;
    var before = entity.hp;
    entity.hp = clamp(entity.hp + amount, 0, entityMaxHp(entity));
    result.healing = roundTo(entity.hp - before, 1);
    result.hp = entity.hp;
    if (source && source.trackers) {
      source.trackers.healingDone += result.healing;
    }
    return result;
  }
  RPG.healEntity = healEntity;

  // 套用技能的狀態效果到目標：dot/hot 的 potency 換算為絕對值
  // （攻擊 * 係數），buff/debuff/cc 以係數作為 strength，
  // 護盾的 potency 為吸收量（matk * 技能倍率 + 固定值）。
  function applySkillEffects(caster, target, skill, rngInput) {
    var applied = [];
    if (!target || !skill || !skill.effects) return applied;
    var rng = asRng(rngInput);
    var casterD = asDerived(caster);
    var attackStat = skill.type === 'magic' || skill.type === 'heal'
      ? casterD.matk : casterD.atk;
    skill.effects.forEach(function (effect) {
      var def = statusDef(effect.status);
      if (!def) return;
      if (!rng.chance(effect.chance)) return;
      var opts = {
        duration: effect.duration,
        source: caster && caster.id ? caster.id : null
      };
      if (effect.status === 'shielded') {
        opts.potency = Math.round(
          casterD.matk * (skill.power || 1) + (skill.flatBonus || 0));
        opts.strength = 1;
      } else if (def.type === 'dot' || def.type === 'hot') {
        opts.potency = Math.max(1, attackStat * effect.potency);
        opts.strength = 1;
      } else {
        opts.potency = effect.potency;
        opts.strength = clamp(effect.potency, 0.4, 2);
      }
      var inst = applyStatus(target, effect.status, opts);
      if (inst) {
        applied.push({
          status: effect.status, name: def.name, icon: def.icon,
          duration: inst.remaining, stacks: inst.stacks
        });
      }
    });
    return applied;
  }
  RPG.applySkillEffects = applySkillEffects;

  RPG.combat = {
    mitigation: mitigation,
    hitChance: hitChance,
    rollHit: rollHit,
    calculateDamage: calculateDamage,
    calculateHealing: calculateHealing,
    applyDamage: applyDamage,
    healEntity: healEntity,
    applySkillEffects: applySkillEffects,
    asDerived: asDerived
  };

  /* ============================================================
     背包與裝備（物品形狀由物品系統定義，此處只做通用操作：
     item: {id, name, slot?, weaponType?, armorType?, levelReq?,
            classes?, stackable?, quantity?, stats?}）
     ============================================================ */

  function canEquip(char, item, slot) {
    if (!char) return { ok: false, reason: '角色不存在' };
    if (!item) return { ok: false, reason: '物品不存在' };
    var targetSlot = slot || item.slot;
    if (!targetSlot || RPG.EQUIPMENT_SLOTS.indexOf(targetSlot) === -1) {
      return { ok: false, reason: '此物品無法裝備' };
    }
    if (item.slot && item.slot !== targetSlot) {
      var ringSlots = ['ring1', 'ring2'];
      var bothRings = ringSlots.indexOf(item.slot) >= 0 &&
        ringSlots.indexOf(targetSlot) >= 0;
      if (!bothRings) {
        return { ok: false, reason: '裝備欄位不符' };
      }
    }
    if (item.levelReq && char.level < item.levelReq) {
      return {
        ok: false,
        reason: '需要等級 ' + item.levelReq + '（目前 ' + char.level + '）'
      };
    }
    if (Array.isArray(item.classes) && item.classes.length > 0 &&
        item.classes.indexOf(char.classId) === -1) {
      return { ok: false, reason: '此職業無法裝備' };
    }
    var info = classDef(char.classId);
    if (info && item.weaponType &&
        info.weaponTypes.indexOf(item.weaponType) === -1) {
      return {
        ok: false,
        reason: info.name + '無法使用' +
          (RPG.WEAPON_TYPES[item.weaponType] || item.weaponType)
      };
    }
    if (info && item.armorType &&
        info.armorTypes.indexOf(item.armorType) === -1) {
      return {
        ok: false,
        reason: info.name + '無法穿戴' +
          (RPG.ARMOR_TYPES[item.armorType] || item.armorType)
      };
    }
    return { ok: true, reason: '', slot: targetSlot };
  }
  RPG.canEquip = canEquip;

  function equipItem(char, item, slot) {
    var check = canEquip(char, item, slot);
    if (!check.ok) return check;
    if (!char.equipment) char.equipment = emptyEquipment();
    if (!Array.isArray(char.inventory)) char.inventory = [];
    var previous = char.equipment[check.slot] || null;
    removeFromArray(char.inventory, item);
    char.equipment[check.slot] = item;
    if (previous) char.inventory.push(previous);
    var derived = derivedStats(char);
    char.hp = Math.min(char.hp, derived.maxHp);
    char.mp = Math.min(char.mp, derived.maxMp);
    return {
      ok: true, reason: '', slot: check.slot, previous: previous
    };
  }
  RPG.equipItem = equipItem;

  function unequipItem(char, slot) {
    if (!char || !char.equipment || !char.equipment[slot]) {
      return { ok: false, reason: '該欄位沒有裝備' };
    }
    if (!Array.isArray(char.inventory)) char.inventory = [];
    var item = char.equipment[slot];
    char.equipment[slot] = null;
    char.inventory.push(item);
    var derived = derivedStats(char);
    char.hp = Math.min(char.hp, derived.maxHp);
    char.mp = Math.min(char.mp, derived.maxMp);
    return { ok: true, reason: '', item: item };
  }
  RPG.unequipItem = unequipItem;

  function findInInventory(char, itemId) {
    if (!char || !Array.isArray(char.inventory)) return null;
    for (var i = 0; i < char.inventory.length; i++) {
      if (char.inventory[i] && char.inventory[i].id === itemId) {
        return char.inventory[i];
      }
    }
    return null;
  }
  RPG.findInInventory = findInInventory;

  function countInInventory(char, itemId) {
    if (!char || !Array.isArray(char.inventory)) return 0;
    var total = 0;
    char.inventory.forEach(function (item) {
      if (item && item.id === itemId) {
        total += Math.max(1, Math.floor(toNumber(item.quantity, 1)));
      }
    });
    return total;
  }
  RPG.countInInventory = countInInventory;

  // 加入背包：可堆疊物品依 id 合併數量；回傳背包中的實例。
  function addToInventory(char, item, quantity) {
    if (!char || !item) return null;
    if (!Array.isArray(char.inventory)) char.inventory = [];
    var qty = Math.max(1, Math.floor(toNumber(quantity, 1)));
    if (item.stackable) {
      var existing = findInInventory(char, item.id);
      if (existing) {
        existing.quantity = Math.max(1,
          Math.floor(toNumber(existing.quantity, 1))) + qty;
        return existing;
      }
      item.quantity = qty;
    }
    char.inventory.push(item);
    if (char.trackers) char.trackers.itemsLooted += qty;
    return item;
  }
  RPG.addToInventory = addToInventory;

  function removeFromInventory(char, itemId, quantity) {
    if (!char || !Array.isArray(char.inventory)) {
      return { ok: false, reason: '背包不存在', removed: 0 };
    }
    var qty = Math.max(1, Math.floor(toNumber(quantity, 1)));
    if (countInInventory(char, itemId) < qty) {
      return { ok: false, reason: '數量不足', removed: 0 };
    }
    var remaining = qty;
    for (var i = char.inventory.length - 1; i >= 0 && remaining > 0; i--) {
      var item = char.inventory[i];
      if (!item || item.id !== itemId) continue;
      var have = Math.max(1, Math.floor(toNumber(item.quantity, 1)));
      if (have > remaining) {
        item.quantity = have - remaining;
        remaining = 0;
      } else {
        remaining -= have;
        char.inventory.splice(i, 1);
      }
    }
    return { ok: true, reason: '', removed: qty };
  }
  RPG.removeFromInventory = removeFromInventory;

  /* ============================================================
     成就
     以 tracker / level / gold 門檻定義，checkAchievements 掃描解鎖。
     ============================================================ */

  var ACHIEVEMENT_DEFS = [
    { id: 'first_blood', name: '首戰告捷', icon: '⚔️',
      desc: '擊敗 1 名敵人。', tracker: 'kills', threshold: 1 },
    { id: 'slayer_100', name: '百人斬', icon: '🗡️',
      desc: '累計擊敗 100 名敵人。', tracker: 'kills', threshold: 100 },
    { id: 'slayer_1000', name: '千人斬', icon: '☠️',
      desc: '累計擊敗 1000 名敵人。', tracker: 'kills', threshold: 1000 },
    { id: 'level_10', name: '嶄露頭角', icon: '🌱',
      desc: '達到等級 10。', level: 10 },
    { id: 'level_30', name: '名震一方', icon: '🔥',
      desc: '達到等級 30。', level: 30 },
    { id: 'level_60', name: '登峰造極', icon: '👑',
      desc: '達到最高等級 60。', level: 60 },
    { id: 'rich_10000', name: '小有積蓄', icon: '💰',
      desc: '累計獲得 10000 金幣。', tracker: 'goldEarned',
      threshold: 10000 },
    { id: 'rich_100000', name: '富甲一方', icon: '💎',
      desc: '累計獲得 100000 金幣。', tracker: 'goldEarned',
      threshold: 100000 },
    { id: 'quest_10', name: '熱心助人', icon: '📜',
      desc: '完成 10 個任務。', tracker: 'questsDone', threshold: 10 },
    { id: 'quest_100', name: '傳奇冒險者', icon: '🏆',
      desc: '完成 100 個任務。', tracker: 'questsDone', threshold: 100 },
    { id: 'crafter_50', name: '能工巧匠', icon: '⚒️',
      desc: '製作 50 件物品。', tracker: 'itemsCrafted', threshold: 50 },
    { id: 'dungeon_1', name: '地城探索者', icon: '🏰',
      desc: '通關 1 座地城。', tracker: 'dungeonsCleared', threshold: 1 },
    { id: 'dungeon_25', name: '地城征服者', icon: '🐉',
      desc: '通關 25 座地城。', tracker: 'dungeonsCleared', threshold: 25 },
    { id: 'crit_100', name: '致命一擊', icon: '🎯',
      desc: '造成 100 次暴擊。', tracker: 'criticalHits', threshold: 100 },
    { id: 'healer_10000', name: '妙手回春', icon: '💚',
      desc: '累計治療 10000 點生命。', tracker: 'healingDone',
      threshold: 10000 },
    { id: 'survivor', name: '九死一生', icon: '🍀',
      desc: '死亡後再次站起（死亡 1 次）。', tracker: 'deaths',
      threshold: 1 },
    { id: 'playtime_10h', name: '沉浸世界', icon: '⏰',
      desc: '遊玩時間達到 10 小時。', tracker: 'playTimeSec',
      threshold: 36000 }
  ];
  RPG.ACHIEVEMENT_LIST = ACHIEVEMENT_DEFS;
  RPG.ACHIEVEMENTS = indexById(ACHIEVEMENT_DEFS);

  function achievementProgress(char, achievementId) {
    var def = RPG.ACHIEVEMENTS[achievementId];
    if (!def || !char) return null;
    var current;
    var target;
    if (def.level) {
      current = char.level;
      target = def.level;
    } else {
      current = char.trackers ? toNumber(char.trackers[def.tracker]) : 0;
      target = def.threshold;
    }
    return {
      id: def.id, name: def.name, icon: def.icon, desc: def.desc,
      current: Math.floor(current), target: target,
      percent: clamp01(current / target),
      unlocked: !!(char.achievements && char.achievements[def.id]),
      unlockedAt: char.achievements && char.achievements[def.id]
        ? char.achievements[def.id].unlockedAt : null
    };
  }
  RPG.achievementProgress = achievementProgress;

  // 掃描並解鎖達成條件的成就，回傳本次新解鎖列表。
  function checkAchievements(char) {
    var newly = [];
    if (!char) return newly;
    if (!char.achievements) char.achievements = {};
    ACHIEVEMENT_DEFS.forEach(function (def) {
      if (char.achievements[def.id]) return;
      var progress = achievementProgress(char, def.id);
      if (progress && progress.current >= progress.target) {
        char.achievements[def.id] = { unlockedAt: Date.now() };
        newly.push({
          id: def.id, name: def.name, icon: def.icon, desc: def.desc
        });
      }
    });
    return newly;
  }
  RPG.checkAchievements = checkAchievements;

  /* ============================================================
     難度與敵人縮放（供敵人/地城模組共用基準）
     ============================================================ */

  var DIFFICULTY_DEFS = [
    { id: 'normal', name: '普通', hpMult: 1, damageMult: 1,
      xpMult: 1, goldMult: 1, lootLuck: 0 },
    { id: 'hard', name: '困難', hpMult: 1.6, damageMult: 1.35,
      xpMult: 1.5, goldMult: 1.4, lootLuck: 8 },
    { id: 'nightmare', name: '夢魘', hpMult: 2.6, damageMult: 1.8,
      xpMult: 2.4, goldMult: 2.2, lootLuck: 18 },
    { id: 'hell', name: '地獄', hpMult: 4.2, damageMult: 2.5,
      xpMult: 4, goldMult: 3.6, lootLuck: 32 }
  ];
  RPG.DIFFICULTY_LIST = DIFFICULTY_DEFS;
  RPG.DIFFICULTIES = indexById(DIFFICULTY_DEFS);

  function difficultyDef(difficultyId) {
    return RPG.DIFFICULTIES[difficultyId] || RPG.DIFFICULTIES.normal;
  }
  RPG.difficultyDef = difficultyDef;

  // 依等級與難度縮放敵人基礎數值（base 為 1 級基準）。
  // 成長：生命每級 +18%、攻擊 +13%、防禦 +11%（複利近似線性疊加）。
  function scaleEnemyStats(base, level, difficultyId) {
    base = base || {};
    level = clampInt(level, 1, RPG.MAX_LEVEL + 20);
    var diff = difficultyDef(difficultyId);
    var steps = level - 1;
    var maxHp = Math.round(
      toNumber(base.maxHp, toNumber(base.hp, 50)) *
      (1 + steps * 0.18) * diff.hpMult);
    return {
      level: level,
      difficulty: diff.id,
      maxHp: maxHp,
      hp: maxHp,
      atk: Math.round(toNumber(base.atk, 8) *
        (1 + steps * 0.13) * diff.damageMult),
      matk: Math.round(toNumber(base.matk, 6) *
        (1 + steps * 0.13) * diff.damageMult),
      def: Math.round(toNumber(base.def, 2) * (1 + steps * 0.11)),
      mdef: Math.round(toNumber(base.mdef, 2) * (1 + steps * 0.11)),
      critChance: asFraction(base.critChance) || 0.05,
      critDmg: isNumber(base.critDmg) ? base.critDmg : 1.5,
      dodge: asFraction(base.dodge),
      accuracy: isNumber(base.accuracy) ? asFraction(base.accuracy) : 0.85,
      speed: isNumber(base.speed) ? base.speed : 3.6,
      attackSpeed: isNumber(base.attackSpeed) ? base.attackSpeed : 0.9,
      resistances: deepClone(base.resistances || emptyResistances()),
      element: base.element || null,
      xpReward: Math.round(
        (toNumber(base.xpReward, 20 + level * 6)) * diff.xpMult),
      goldReward: Math.round(
        (toNumber(base.goldReward, 5 + level * 2)) * diff.goldMult)
    };
  }
  RPG.scaleEnemyStats = scaleEnemyStats;

  // 經驗獎勵依等級差衰減：高於敵人 5 級以上大幅減少，
  // 低於敵人則有挑戰加成（上限 +50%）。
  function xpRewardModifier(charLevel, enemyLevel) {
    var diff = toNumber(enemyLevel) - toNumber(charLevel);
    if (diff >= 0) return Math.min(1.5, 1 + diff * 0.08);
    if (diff >= -4) return 1 + diff * 0.08;
    return Math.max(0.1, 0.68 + (diff + 4) * 0.12);
  }
  RPG.xpRewardModifier = xpRewardModifier;

  function xpRewardForEnemy(charLevel, enemyLevel, baseXp) {
    var base = baseXp == null ? 20 + enemyLevel * 6 : baseXp;
    return Math.max(1, Math.round(
      base * xpRewardModifier(charLevel, enemyLevel)));
  }
  RPG.xpRewardForEnemy = xpRewardForEnemy;
})();
