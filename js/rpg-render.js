var KOS = globalThis.KOS || (globalThis.KOS = {});
(function () {
  'use strict';
  var RPG = KOS.rpg = KOS.rpg || {};

  /* ============================================================
     WhiskyBoss Everything — RPG 渲染器 (rpg-render)
     純 Canvas 2D 程序化繪圖:像素精靈、地磚、相機、粒子、
     浮動文字、預警圈、投射物、天氣、夜間光照、小地圖、
     世界地圖與 HUD 輔助。載入時不碰 document/canvas,
     所有繪圖函式以 ctx 為參數,可在 Node vm 以假 ctx 測試。
     世界座標單位為「格」(tile),實體 x/y 為浮點格座標;
     tileSize 為每格像素。介面文字 zh-TW。
     ============================================================ */

  var R = RPG.render = RPG.render || {};

  /* ---------------- 基礎工具 ---------------- */

  function isNum(v) { return typeof v === 'number' && isFinite(v); }
  function num(v, fallback) { return isNum(v) ? v : (fallback || 0); }
  function clamp(v, min, max) {
    if (!isNum(v)) v = min;
    if (min > max) { var t = min; min = max; max = t; }
    if (v < min) return min;
    if (v > max) return max;
    return v;
  }
  function clamp01(v) { return clamp(v, 0, 1); }
  function lerp(a, b, t) { return a + (b - a) * t; }
  function arr(v) { return Array.isArray(v) ? v : []; }
  function obj(v) { return (v && typeof v === 'object' && !Array.isArray(v)) ? v : {}; }
  function str(v, fallback) {
    return (typeof v === 'string' && v.length) ? v : (fallback || '');
  }
  function has(o, k) { return !!o && Object.prototype.hasOwnProperty.call(o, k); }
  var TAU = Math.PI * 2;

  /* 確定性雜湊:同一 (x,y,seed) 永遠得到同一值,供地磚變體用。 */
  function hash2(x, y, seed) {
    var h = (seed | 0) ^ 0x9e3779b9;
    h = Math.imul(h ^ (x | 0), 0x85ebca6b);
    h = Math.imul(h ^ (y | 0), 0xc2b2ae35);
    h ^= h >>> 13;
    h = Math.imul(h, 0x27d4eb2f);
    h ^= h >>> 15;
    return (h >>> 0) / 4294967296;
  }
  R.hash2 = hash2;

  function hashStr(s) {
    var h = 2166136261;
    s = String(s == null ? '' : s);
    for (var i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return (h >>> 0) / 4294967296;
  }
  R.hashStr = hashStr;

  /* 由雜湊值衍生第 n 個子隨機數 (0..1),地磚細節逐項取用。 */
  function subRand(h, n) {
    var v = Math.sin((h + n * 0.6180339887) * 43758.5453) * 10000;
    return v - Math.floor(v);
  }
  R.subRand = subRand;

  /* 可播種 PRNG (mulberry32),粒子/天氣需要可重現時使用。 */
  function createRng(seed) {
    var a = (seed | 0) || 123456789;
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  R.createRng = createRng;

  /* ---------------- 顏色工具 ---------------- */

  var NAMED_COLORS = {
    black: '#000000', white: '#ffffff', red: '#ff0000', green: '#008000',
    blue: '#0000ff', yellow: '#ffff00', orange: '#ffa500', purple: '#800080',
    pink: '#ffc0cb', brown: '#a52a2a', gray: '#808080', grey: '#808080',
    cyan: '#00ffff', magenta: '#ff00ff', gold: '#ffd700', silver: '#c0c0c0',
    lime: '#00ff00', navy: '#000080', teal: '#008080', maroon: '#800000',
    transparent: '#00000000'
  };

  function hexToRgb(hex) {
    if (typeof hex !== 'string') return { r: 0, g: 0, b: 0, a: 1 };
    var s = hex.trim().toLowerCase();
    if (NAMED_COLORS[s]) s = NAMED_COLORS[s];
    var m = s.match(/^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*(?:,\s*([\d.]+)\s*)?\)$/);
    if (m) {
      return {
        r: clamp(Math.round(parseFloat(m[1])), 0, 255),
        g: clamp(Math.round(parseFloat(m[2])), 0, 255),
        b: clamp(Math.round(parseFloat(m[3])), 0, 255),
        a: m[4] === undefined ? 1 : clamp01(parseFloat(m[4]))
      };
    }
    var hm = s.match(/^hsla?\(\s*([\d.]+)\s*,\s*([\d.]+)%\s*,\s*([\d.]+)%\s*(?:,\s*([\d.]+)\s*)?\)$/);
    if (hm) {
      var rgb = hslToRgb(parseFloat(hm[1]), parseFloat(hm[2]) / 100, parseFloat(hm[3]) / 100);
      rgb.a = hm[4] === undefined ? 1 : clamp01(parseFloat(hm[4]));
      return rgb;
    }
    if (s.charAt(0) === '#') s = s.slice(1);
    if (s.length === 3 || s.length === 4) {
      s = s.split('').map(function (c) { return c + c; }).join('');
    }
    if (!/^[0-9a-f]{6}([0-9a-f]{2})?$/.test(s)) return { r: 0, g: 0, b: 0, a: 1 };
    return {
      r: parseInt(s.slice(0, 2), 16),
      g: parseInt(s.slice(2, 4), 16),
      b: parseInt(s.slice(4, 6), 16),
      a: s.length === 8 ? parseInt(s.slice(6, 8), 16) / 255 : 1
    };
  }
  R.hexToRgb = hexToRgb;

  function byteHex(v) {
    var s = clamp(Math.round(v), 0, 255).toString(16);
    return s.length === 1 ? '0' + s : s;
  }

  function rgbToHex(r, g, b) {
    if (r && typeof r === 'object') { b = r.b; g = r.g; r = r.r; }
    return '#' + byteHex(num(r)) + byteHex(num(g)) + byteHex(num(b));
  }
  R.rgbToHex = rgbToHex;

  function rgbaString(c, alpha) {
    var rgb = (c && typeof c === 'object') ? c : hexToRgb(c);
    var a = alpha === undefined ? (rgb.a === undefined ? 1 : rgb.a) : clamp01(alpha);
    return 'rgba(' + clamp(Math.round(rgb.r), 0, 255) + ',' +
      clamp(Math.round(rgb.g), 0, 255) + ',' +
      clamp(Math.round(rgb.b), 0, 255) + ',' + (Math.round(a * 1000) / 1000) + ')';
  }
  R.rgbaString = rgbaString;

  function withAlpha(color, alpha) { return rgbaString(color, alpha); }
  R.withAlpha = withAlpha;

  /* amt: -1..1,正值變亮 (往白),負值變暗 (往黑)。 */
  function shade(color, amt) {
    var c = hexToRgb(color);
    var t = clamp(amt, -1, 1);
    if (t >= 0) {
      c.r = lerp(c.r, 255, t); c.g = lerp(c.g, 255, t); c.b = lerp(c.b, 255, t);
    } else {
      c.r = lerp(c.r, 0, -t); c.g = lerp(c.g, 0, -t); c.b = lerp(c.b, 0, -t);
    }
    return rgbToHex(c);
  }
  R.shade = shade;
  R.lighten = function (color, amt) { return shade(color, Math.abs(num(amt, 0.15))); };
  R.darken = function (color, amt) { return shade(color, -Math.abs(num(amt, 0.15))); };

  function mix(c1, c2, t) {
    var a = hexToRgb(c1), b = hexToRgb(c2), k = clamp01(t);
    return rgbToHex(lerp(a.r, b.r, k), lerp(a.g, b.g, k), lerp(a.b, b.b, k));
  }
  R.mix = mix;

  function rgbToHsl(r, g, b) {
    if (r && typeof r === 'object') { b = r.b; g = r.g; r = r.r; }
    r = clamp(num(r), 0, 255) / 255; g = clamp(num(g), 0, 255) / 255;
    b = clamp(num(b), 0, 255) / 255;
    var max = Math.max(r, g, b), min = Math.min(r, g, b);
    var l = (max + min) / 2, h = 0, s = 0, d = max - min;
    if (d > 0) {
      s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
      if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) * 60;
      else if (max === g) h = ((b - r) / d + 2) * 60;
      else h = ((r - g) / d + 4) * 60;
    }
    return { h: h, s: s, l: l };
  }
  R.rgbToHsl = rgbToHsl;

  function hslToRgb(h, s, l) {
    h = ((num(h) % 360) + 360) % 360;
    s = clamp01(s); l = clamp01(l);
    var c = (1 - Math.abs(2 * l - 1)) * s;
    var x = c * (1 - Math.abs(((h / 60) % 2) - 1));
    var m = l - c / 2, r = 0, g = 0, b = 0;
    if (h < 60) { r = c; g = x; }
    else if (h < 120) { r = x; g = c; }
    else if (h < 180) { g = c; b = x; }
    else if (h < 240) { g = x; b = c; }
    else if (h < 300) { r = x; b = c; }
    else { r = c; b = x; }
    return {
      r: Math.round((r + m) * 255), g: Math.round((g + m) * 255),
      b: Math.round((b + m) * 255), a: 1
    };
  }
  R.hslToRgb = hslToRgb;

  function hslString(h, s, l, a) {
    var base = 'hsl(' + Math.round(((num(h) % 360) + 360) % 360) + ',' +
      Math.round(clamp01(s) * 100) + '%,' + Math.round(clamp01(l) * 100) + '%';
    return a === undefined ? base + ')' : base.replace('hsl', 'hsla') + ',' + clamp01(a) + ')';
  }
  R.hslString = hslString;

  function rotateHue(color, degrees) {
    var hsl = rgbToHsl(hexToRgb(color));
    return rgbToHex(hslToRgb(hsl.h + num(degrees), hsl.s, hsl.l));
  }
  R.rotateHue = rotateHue;

  function saturate(color, amt) {
    var hsl = rgbToHsl(hexToRgb(color));
    return rgbToHex(hslToRgb(hsl.h, clamp01(hsl.s + num(amt)), hsl.l));
  }
  R.saturate = saturate;

  /* 相對亮度 (WCAG),判斷文字該用黑或白。 */
  function luminance(color) {
    var c = hexToRgb(color);
    function chan(v) {
      v = v / 255;
      return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
    }
    return 0.2126 * chan(c.r) + 0.7152 * chan(c.g) + 0.0722 * chan(c.b);
  }
  R.luminance = luminance;
  R.contrastText = function (bg) { return luminance(bg) > 0.4 ? '#1a1a1a' : '#f5f5f5'; };

  /* 多段漸層取色:stops = [[0,'#..'],[0.5,'#..'],[1,'#..']] */
  function gradientColor(stops, t) {
    var list = arr(stops).slice().sort(function (a, b) { return a[0] - b[0]; });
    if (!list.length) return '#000000';
    t = clamp01(t);
    if (t <= list[0][0]) return list[0][1];
    for (var i = 1; i < list.length; i++) {
      if (t <= list[i][0]) {
        var span = list[i][0] - list[i - 1][0] || 1;
        return mix(list[i - 1][1], list[i][1], (t - list[i - 1][0]) / span);
      }
    }
    return list[list.length - 1][1];
  }
  R.gradientColor = gradientColor;

  R.HP_GRADIENT = [[0, '#e03131'], [0.35, '#f08c00'], [0.65, '#94d82d'], [1, '#37b24d']];
  R.hpColor = function (ratio) { return gradientColor(R.HP_GRADIENT, clamp01(ratio)); };

  /* 稀有度顏色:優先用 rpg-items 的 RPG.rarityColor,否則內建表。 */
  var RARITY_COLORS = {
    common: '#b8b8b8', uncommon: '#4ade80', rare: '#38bdf8',
    epic: '#c084fc', legendary: '#fbbf24', mythic: '#fb7185', artifact: '#f97316'
  };
  var RARITY_NAMES = {
    common: '普通', uncommon: '優秀', rare: '稀有', epic: '史詩',
    legendary: '傳說', mythic: '神話', artifact: '神器'
  };
  R.RARITY_COLORS = RARITY_COLORS;
  R.rarityColor = function (rarity) {
    if (typeof RPG.rarityColor === 'function') {
      try { var c = RPG.rarityColor(rarity); if (c) return c; } catch (e) { /* 後備 */ }
    }
    return RARITY_COLORS[rarity] || RARITY_COLORS.common;
  };
  R.rarityName = function (rarity) { return RARITY_NAMES[rarity] || '普通'; };

  /* ---------------- 緩動函式 ---------------- */

  var EASE = {
    linear: function (t) { return clamp01(t); },
    quadIn: function (t) { t = clamp01(t); return t * t; },
    quadOut: function (t) { t = clamp01(t); return 1 - (1 - t) * (1 - t); },
    quadInOut: function (t) {
      t = clamp01(t);
      return t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
    },
    cubicIn: function (t) { t = clamp01(t); return t * t * t; },
    cubicOut: function (t) { t = clamp01(t); return 1 - Math.pow(1 - t, 3); },
    cubicInOut: function (t) {
      t = clamp01(t);
      return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
    },
    quartOut: function (t) { t = clamp01(t); return 1 - Math.pow(1 - t, 4); },
    sineIn: function (t) { return 1 - Math.cos(clamp01(t) * Math.PI / 2); },
    sineOut: function (t) { return Math.sin(clamp01(t) * Math.PI / 2); },
    sineInOut: function (t) { return -(Math.cos(Math.PI * clamp01(t)) - 1) / 2; },
    expoOut: function (t) { t = clamp01(t); return t >= 1 ? 1 : 1 - Math.pow(2, -10 * t); },
    backOut: function (t) {
      t = clamp01(t);
      var c = 1.70158, u = t - 1;
      return 1 + (c + 1) * u * u * u + c * u * u;
    },
    bounce: function (t) {
      t = clamp01(t);
      var n = 7.5625, d = 2.75;
      if (t < 1 / d) return n * t * t;
      if (t < 2 / d) { t -= 1.5 / d; return n * t * t + 0.75; }
      if (t < 2.5 / d) { t -= 2.25 / d; return n * t * t + 0.9375; }
      t -= 2.625 / d;
      return n * t * t + 0.984375;
    },
    elastic: function (t) {
      t = clamp01(t);
      if (t === 0 || t === 1) return t;
      return Math.pow(2, -10 * t) * Math.sin((t * 10 - 0.75) * (TAU / 3)) + 1;
    },
    /* 契約別名 */
    quad: null, cubic: null
  };
  EASE.quad = EASE.quadOut;
  EASE.cubic = EASE.cubicOut;
  R.ease = EASE;
  R.easeByName = function (name, t) {
    var fn = EASE[name] || EASE.linear;
    return fn(t);
  };

  /* ---------------- 調色盤 (依生態域/主題) ---------------- */

  function palette(def) {
    var p = {
      grass: '#5da653', grassDark: '#4a8a41', grassLight: '#79c26e',
      forest: '#3e7a3a', canopy: '#2f6129', canopyLight: '#4c8a3f', trunk: '#6b4a2b',
      water: '#2e6fb7', waterLight: '#5aa3dd', waterDeep: '#1d4e82',
      mountain: '#8a8d91', mountainDark: '#5f6266', mountainLight: '#b5b8bc',
      road: '#b39a6b', roadDark: '#977f54', sand: '#e6d29a', sandDark: '#cdb47e',
      snow: '#f2f6fa', snowDark: '#cfdde9', lava: '#e8590c', lavaHot: '#ffd43b',
      swamp: '#5c7350', swampWater: '#47603f', floor: '#9a8f7d', floorDark: '#7d7261',
      wall: '#6e6259', wallTop: '#8d7f71', wallDark: '#4e453e',
      bridge: '#9c6b3f', bridgeDark: '#7a522c', flower: '#e64980',
      rock: '#7d7f82', accent: '#f5c542', fog: '#cfd8dc', sky: '#87ceeb'
    };
    if (def) for (var k in def) if (has(def, k)) p[k] = def[k];
    return p;
  }

  var PALETTES = {
    plains: palette({}),
    town: palette({
      grass: '#6cb45e', road: '#c2a878', floor: '#b0a08a', wall: '#a08b74',
      wallTop: '#c0aa8d', accent: '#d97706'
    }),
    forest: palette({
      grass: '#4c8f46', grassDark: '#3a7236', forest: '#2f6129',
      canopy: '#24501f', canopyLight: '#3e7a34', water: '#2b6a8f', fog: '#b9cdb4'
    }),
    coast: palette({
      grass: '#7ab86a', sand: '#f0dfae', water: '#1f8ac0', waterLight: '#6fd3e7',
      waterDeep: '#14648f', accent: '#ff8c42'
    }),
    desert: palette({
      grass: '#cbb26a', grassDark: '#b3984f', sand: '#eccf8a', sandDark: '#d4b268',
      mountain: '#c08a4e', mountainDark: '#96683a', water: '#3a9bc2', accent: '#e8590c'
    }),
    snow: palette({
      grass: '#dfe9f2', grassDark: '#c3d4e4', forest: '#5b7d8c', canopy: '#3f6172',
      canopyLight: '#6b93a5', water: '#7fb8d9', mountain: '#aebfcc',
      mountainLight: '#eef4f9', road: '#b9c9d6', accent: '#38bdf8'
    }),
    volcano: palette({
      grass: '#5c4a42', grassDark: '#453631', mountain: '#4a3a36',
      mountainDark: '#2e2421', mountainLight: '#6e5750', road: '#6e5a4e',
      water: '#e8590c', accent: '#ff6b35', fog: '#8a6a5c'
    }),
    swamp: palette({
      grass: '#5c7350', grassDark: '#47593e', forest: '#3f5a38', canopy: '#2e4529',
      water: '#3d5c48', waterLight: '#5c8266', fog: '#a8bfa5', accent: '#a3b18a'
    }),
    dungeon: palette({
      grass: '#3a3f4a', floor: '#4a4f5c', floorDark: '#363b46', wall: '#2e333f',
      wallTop: '#565e6e', wallDark: '#1d2129', water: '#274b73', accent: '#f5c542',
      fog: '#23272f'
    }),
    cave: palette({
      grass: '#44403c', floor: '#57534e', floorDark: '#44403c', wall: '#3a3532',
      wallTop: '#6b6259', wallDark: '#26221f', water: '#2b5f7a', accent: '#7dd3fc'
    }),
    graveyard: palette({
      grass: '#5a6b5e', grassDark: '#46544a', forest: '#3c4a40', canopy: '#2b362e',
      fog: '#b8c4bb', accent: '#9aa5b1', floor: '#6b7268'
    }),
    sky: palette({
      grass: '#a5d8ff', grassDark: '#74c0fc', water: '#4dabf7', accent: '#ffd43b',
      fog: '#e7f5ff', mountain: '#d0ebff'
    }),
    abyss: palette({
      grass: '#2b2d5c', grassDark: '#1e2044', forest: '#23234d', canopy: '#171737',
      water: '#3b2d7a', lava: '#9775fa', accent: '#da77f2', fog: '#1a1b3a'
    }),
    autumn: palette({
      grass: '#b8a24a', grassDark: '#9a8639', forest: '#c96f2e', canopy: '#a8541f',
      canopyLight: '#e08a3c', accent: '#d9480f', water: '#3a7ca5'
    })
  };
  R.PALETTES = PALETTES;
  R.paletteFor = function (theme) {
    return PALETTES[str(theme, 'plains').toLowerCase()] || PALETTES.plains;
  };
  R.paletteNames = function () { return Object.keys(PALETTES); };

  /* 時間/天氣色調:lightLevel 0(午夜)..1(正午)。
     回傳覆蓋色、暗度、暈影參數,供 drawWorld 與外部 UI 共用。 */
  function timeTint(lightLevel, weather) {
    var ll = clamp01(lightLevel === undefined ? 1 : lightLevel);
    var w = str(weather, 'clear').toLowerCase();
    var stops = [
      [0, '#0b1026'], [0.25, '#2b2d5c'], [0.45, '#b5654d'],
      [0.65, '#e8a87c'], [0.85, '#f7e8c9'], [1, '#ffffff']
    ];
    var tint = gradientColor(stops, ll);
    var darkness = clamp01((1 - ll) * 0.78);
    if (w === 'rain' || w === 'storm') darkness = clamp01(darkness + 0.12);
    if (w === 'fog') darkness = clamp01(darkness + 0.06);
    if (w === 'snow') darkness = clamp01(darkness * 0.85);
    var weatherTint = null, weatherAlpha = 0;
    if (w === 'rain' || w === 'storm') { weatherTint = '#3a4a5c'; weatherAlpha = 0.18; }
    else if (w === 'fog') { weatherTint = '#cfd8dc'; weatherAlpha = 0.28; }
    else if (w === 'snow') { weatherTint = '#eaf4fb'; weatherAlpha = 0.12; }
    else if (w === 'ash') { weatherTint = '#5c4a42'; weatherAlpha = 0.2; }
    else if (w === 'sandstorm') { weatherTint = '#d9a441'; weatherAlpha = 0.26; }
    var phase = ll < 0.18 ? '深夜' : ll < 0.4 ? '黎明/黃昏' :
      ll < 0.7 ? '清晨/傍晚' : '白天';
    return {
      overlay: rgbaString(tint, darkness),
      tint: tint,
      darkness: darkness,
      lightLevel: ll,
      phase: phase,
      weatherTint: weatherTint ? rgbaString(weatherTint, weatherAlpha) : null,
      weatherAlpha: weatherAlpha,
      vignette: {
        inner: 0.55 - darkness * 0.2,
        outer: 1.05,
        alpha: clamp01(0.18 + darkness * 0.5),
        color: '#05070f'
      },
      saturation: clamp01(0.55 + ll * 0.45)
    };
  }
  R.timeTint = timeTint;

  /* 由遊戲小時 (0..24) 估光照,方便呼叫端。 */
  R.lightLevelForHour = function (hour) {
    var h = ((num(hour, 12) % 24) + 24) % 24;
    var v = Math.sin((h - 6) / 12 * Math.PI);
    return clamp01(v * 0.92 + 0.04);
  };

  /* ---------------- ctx 安全包裝 ----------------
     假 ctx 可能缺部分方法;繪圖核心 fillRect/fillText 假設存在,
     其餘 (save/漸層/裁切) 一律守衛,缺了就降級而非拋錯。 */

  function ctxSave(ctx) { if (ctx && ctx.save) ctx.save(); }
  function ctxRestore(ctx) { if (ctx && ctx.restore) ctx.restore(); }
  function setAlpha(ctx, a) { if (ctx) ctx.globalAlpha = clamp01(a); }
  function fillRect(ctx, x, y, w, h, color) {
    if (!ctx || w <= 0 || h <= 0) return;
    if (color !== undefined) ctx.fillStyle = color;
    ctx.fillRect(x, y, w, h);
  }
  function strokeRect(ctx, x, y, w, h, color, lineWidth) {
    if (!ctx || !ctx.strokeRect) return;
    if (color !== undefined) ctx.strokeStyle = color;
    ctx.lineWidth = lineWidth || 1;
    ctx.strokeRect(x, y, w, h);
  }
  function circle(ctx, x, y, r, color, stroke) {
    if (!ctx || !ctx.beginPath || r <= 0) return;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, TAU);
    if (stroke) {
      if (color !== undefined) ctx.strokeStyle = color;
      if (ctx.stroke) ctx.stroke();
    } else {
      if (color !== undefined) ctx.fillStyle = color;
      if (ctx.fill) ctx.fill();
    }
  }
  function ellipse(ctx, x, y, rx, ry, color) {
    if (!ctx || !ctx.beginPath || rx <= 0 || ry <= 0) return;
    ctx.beginPath();
    if (ctx.ellipse) ctx.ellipse(x, y, rx, ry, 0, 0, TAU);
    else ctx.arc(x, y, rx, 0, TAU);
    if (color !== undefined) ctx.fillStyle = color;
    if (ctx.fill) ctx.fill();
  }
  function line(ctx, x1, y1, x2, y2, color, lineWidth) {
    if (!ctx || !ctx.beginPath) return;
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    if (color !== undefined) ctx.strokeStyle = color;
    ctx.lineWidth = lineWidth || 1;
    if (ctx.stroke) ctx.stroke();
  }
  function poly(ctx, points, color, stroke, lineWidth) {
    if (!ctx || !ctx.beginPath || !points.length) return;
    ctx.beginPath();
    ctx.moveTo(points[0][0], points[0][1]);
    for (var i = 1; i < points.length; i++) ctx.lineTo(points[i][0], points[i][1]);
    if (ctx.closePath) ctx.closePath();
    if (stroke) {
      if (color !== undefined) ctx.strokeStyle = color;
      ctx.lineWidth = lineWidth || 1;
      if (ctx.stroke) ctx.stroke();
    } else {
      if (color !== undefined) ctx.fillStyle = color;
      if (ctx.fill) ctx.fill();
    }
  }
  function roundRectPath(ctx, x, y, w, h, r) {
    if (!ctx || !ctx.beginPath || !ctx.arcTo || !ctx.moveTo || !ctx.lineTo) return false;
    r = Math.min(num(r, 4), w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + w - r, y);
    ctx.arcTo(x + w, y, x + w, y + r, r);
    ctx.lineTo(x + w, y + h - r);
    ctx.arcTo(x + w, y + h, x + w - r, y + h, r);
    ctx.lineTo(x + r, y + h);
    ctx.arcTo(x, y + h, x, y + h - r, r);
    ctx.lineTo(x, y + r);
    ctx.arcTo(x, y, x + r, y, r);
    if (ctx.closePath) ctx.closePath();
    return true;
  }
  function roundRect(ctx, x, y, w, h, r, color, stroke, lineWidth) {
    if (!roundRectPath(ctx, x, y, w, h, r)) {
      if (stroke) strokeRect(ctx, x, y, w, h, color, lineWidth);
      else fillRect(ctx, x, y, w, h, color);
      return;
    }
    if (stroke) {
      if (color !== undefined) ctx.strokeStyle = color;
      ctx.lineWidth = lineWidth || 1;
      if (ctx.stroke) ctx.stroke();
    } else {
      if (color !== undefined) ctx.fillStyle = color;
      if (ctx.fill) ctx.fill();
    }
  }
  R._ctx = {
    save: ctxSave, restore: ctxRestore, fillRect: fillRect,
    strokeRect: strokeRect, circle: circle, ellipse: ellipse,
    line: line, poly: poly, roundRect: roundRect
  };

  /* 文字量測快取;無 measureText 時以字元寬度估算 (中文全形)。 */
  var textCache = {};
  var textCacheSize = 0;
  function measureTextCached(ctx, text, font) {
    var s = String(text == null ? '' : text);
    var key = (font || '') + '|' + s;
    if (has(textCache, key)) return textCache[key];
    var w;
    if (ctx && ctx.measureText) {
      var prev = ctx.font;
      if (font) ctx.font = font;
      var m = ctx.measureText(s);
      w = m && isNum(m.width) ? m.width : s.length * 8;
      if (font) ctx.font = prev;
    } else {
      w = 0;
      for (var i = 0; i < s.length; i++) {
        w += s.charCodeAt(i) > 255 ? 14 : 8;
      }
    }
    if (textCacheSize > 2000) { textCache = {}; textCacheSize = 0; }
    textCache[key] = w;
    textCacheSize++;
    return w;
  }
  R.measureTextCached = measureTextCached;
  R.clearTextCache = function () { textCache = {}; textCacheSize = 0; };

  function drawText(ctx, text, x, y, opts) {
    if (!ctx || !ctx.fillText) return 0;
    var o = obj(opts);
    var s = String(text == null ? '' : text);
    ctxSave(ctx);
    if (o.font) ctx.font = o.font;
    ctx.textAlign = o.align || 'left';
    ctx.textBaseline = o.baseline || 'alphabetic';
    if (o.alpha !== undefined) setAlpha(ctx, o.alpha);
    if (o.shadow) {
      ctx.fillStyle = o.shadow;
      ctx.fillText(s, x + (o.shadowDx || 1), y + (o.shadowDy || 1));
    }
    if (o.stroke && ctx.strokeText) {
      ctx.strokeStyle = o.stroke;
      ctx.lineWidth = o.strokeWidth || 3;
      ctx.strokeText(s, x, y);
    }
    ctx.fillStyle = o.color || '#ffffff';
    ctx.fillText(s, x, y);
    ctxRestore(ctx);
    return measureTextCached(ctx, s, o.font);
  }
  R.drawText = drawText;
  R.FONT = '"Noto Sans TC","PingFang TC","Microsoft JhengHei",sans-serif';
  R.font = function (size, bold) {
    return (bold ? 'bold ' : '') + Math.round(num(size, 14)) + 'px ' + R.FONT;
  };

  /* ---------------- 程序化像素精靈 ----------------
     每張精靈:字串列 + 字元調色盤。'.' 與 ' ' 為透明。
     drawSprite 以 fillRect 逐像素繪製,frame 造成上下 bob 與
     腿部列左右偏移,模擬兩幀走路。 */

  var SPRITES = {};
  function defSprite(id, name, icon, pal, rows) {
    var w = 0;
    for (var i = 0; i < rows.length; i++) w = Math.max(w, rows[i].length);
    SPRITES[id] = {
      id: id, name: name, icon: icon, palette: pal,
      rows: rows.slice(), w: w, h: rows.length
    };
    return SPRITES[id];
  }

  /* --- 五 (+一) 職業 --- */
  defSprite('warrior', '戰士', '⚔️',
    { k: '#2b2b33', s: '#f0c297', a: '#8d99ae', b: '#5c677d', c: '#c0392b', m: '#d7dde8', g: '#f5c542', e: '#22222a' },
    ['....mmmm....',
     '...mmmmmm...',
     '...mssssm...',
     '...ses ses..'.replace(' ', ''),
     '....ssss....',
     '..aaaaaaaa..',
     '.aaaccccaaa.',
     '.aabaaaabaa.',
     '..bbbbbbbb..',
     '...bb..bb...',
     '...bb..bb...',
     '..kkk..kkk..']);
  defSprite('paladin', '聖騎士', '🛡️',
    { k: '#33302a', s: '#f0c297', a: '#e8e3d3', b: '#b8ad8f', c: '#f5c542', m: '#f7f3e3', g: '#ffd43b', e: '#22222a', h: '#8a6d3b' },
    ['.....gg.....',
     '....gggg....',
     '...hhhhhh...',
     '...ses ses..'.replace(' ', ''),
     '....ssss....',
     '..aaaaaaaa..',
     '.aaagggaaa..'.slice(0, 12),
     '.aabaggabaa.',
     '..bbbbbbbb..',
     '...bb..bb...',
     '...bb..bb...',
     '..kkk..kkk..']);
  defSprite('mage', '法師', '🔮',
    { k: '#241f3a', s: '#f0c297', a: '#5b4b9e', b: '#3d3170', c: '#9775fa', m: '#c5b3ff', g: '#ffd43b', e: '#22222a', h: '#e8e3d3' },
    ['.....aa.....',
     '....aaaa....',
     '...aaaaaa...',
     '..aaaaaaaa..',
     '...ses ses..'.replace(' ', ''),
     '...hhhhhh...',
     '..aaaaaaaa..',
     '.aaaccccaaa.',
     '.aabaaaabaa.',
     '..bbbbbbbb..',
     '..bbb..bbb..',
     '..kkk..kkk..']);
  defSprite('cleric', '牧師', '✨',
    { k: '#3a332a', s: '#f0c297', a: '#f1ead8', b: '#cbbfa3', c: '#f5c542', m: '#ffffff', g: '#ffd43b', e: '#22222a', h: '#6b4a2b' },
    ['....hhhh....',
     '...hhhhhh...',
     '...ses ses..'.replace(' ', ''),
     '....ssss....',
     '..aaaaaaaa..',
     '.aaaagg aaa.'.replace(' ', ''),
     '.aabaggabaa.',
     '..bbbbbbbb..',
     '..bbbbbbbb..',
     '..bbb..bbb..',
     '..bbb..bbb..',
     '..kkk..kkk..']);
  defSprite('rogue', '盜賊', '🗡️',
    { k: '#1d2421', s: '#e0aa7e', a: '#3f5a4c', b: '#2b3f34', c: '#94d82d', m: '#ced4da', g: '#b08968', e: '#14181a', h: '#2b3f34' },
    ['....hhhh....',
     '...hhhhhh...',
     '...hhhhhh...',
     '...ses ses..'.replace(' ', ''),
     '....kkkk....',
     '..aaaaaaaa..',
     '.aaabbbbaaa.',
     '.aabaaaabaa.',
     '..bbbbbbbb..',
     '...bb..bb...',
     '...bb..bb...',
     '..kkk..kkk..']);
  defSprite('ranger', '遊俠', '🏹',
    { k: '#2a3324', s: '#f0c297', a: '#5c7a3f', b: '#41592c', c: '#d9a441', m: '#8a6d3b', g: '#f5c542', e: '#22222a', h: '#5c3d21' },
    ['....hhhh....',
     '...hhhhhh...',
     '...ses ses..'.replace(' ', ''),
     '....ssss....',
     '..aaaaaaaa..',
     '.aaaccccaaa.',
     '.aabaaaabaa.',
     '..bbbbbbbb..',
     '...bb..bb...',
     '...bb..bb...',
     '...bb..bb...',
     '..kkk..kkk..']);

  /* --- 敵人 (≥12 種) --- */
  defSprite('slime', '史萊姆', '🟢',
    { k: '#1e5c2e', a: '#51cf66', b: '#2f9e44', w: '#d3f9d8', e: '#173d20' },
    ['............',
     '....aaaa....',
     '..aaaaaaaa..',
     '.aawaaaaaaa.',
     '.aaaaaaaaaa.',
     'aaaeaaa eaaa'.replace(' ', ''),
     'aaaaaaaaaaaa',
     'aaabaaaaabaa',
     '.bbbbbbbbbb.',
     '..kkkkkkkk..']);
  defSprite('goblin', '哥布林', '👺',
    { k: '#2b3a1e', s: '#7fb069', a: '#8a6d3b', b: '#5c4a2b', e: '#c0392b', w: '#f1ead8' },
    ['.ss......ss.',
     '..ssssssss..',
     '..ses..ses..'.replace('..ses', '.ses'),
     '...ssssss...',
     '....wwww....',
     '..aaaaaaaa..',
     '.aaabbbbaaa.',
     '..bbbbbbbb..',
     '...bb..bb...',
     '..kkk..kkk..']);
  defSprite('skeleton', '骷髏兵', '💀',
    { k: '#3a3f44', a: '#e9ecef', b: '#adb5bd', e: '#1a1d20', r: '#e03131' },
    ['...aaaaaa...',
     '..aaaaaaaa..',
     '..aeaaaea...'.slice(0, 12),
     '..aaaaaaaa..',
     '...aeaea....'.slice(0, 12),
     '....aaaa....',
     '..a.a..a.a..',
     '..aaaaaaaa..',
     '...a....a...',
     '...a....a...',
     '..kk....kk..']);
  defSprite('zombie', '殭屍', '🧟',
    { k: '#2e3a2e', s: '#8fa98f', a: '#5c6650', b: '#424a3a', e: '#e8e3d3', r: '#8c2f2f' },
    ['...ssssss...',
     '..ssssssss..',
     '..ses..ses..'.replace('..ses', '.ses'),
     '...ssrrss...',
     '..aaaaaaaa..',
     '.saaaaaaaa s'.replace(' ', ''),
     '.saaabbaa s.'.replace(' ', ''),
     '..bbbbbbbb..',
     '...bb..bb...',
     '..kkk..kkk..']);
  defSprite('wolf', '野狼', '🐺',
    { k: '#3a3f44', a: '#8d99ae', b: '#5c677d', w: '#e9ecef', e: '#f5c542', r: '#c0392b' },
    ['.aa.........',
     '.aaa....aa..',
     '..aaaaaaa...',
     '.aeaaaaaa...',
     '.aaaaaaaaa..',
     '..bbbbbbbb..',
     '...b.b..b.b.',
     '...b.b..b.b.',
     '..kk.kk.kk..']);
  defSprite('spider', '巨蛛', '🕷️',
    { k: '#241f2e', a: '#4a3d63', b: '#332a47', e: '#e03131', c: '#9775fa' },
    ['.k..k..k..k.',
     '..k.k..k.k..',
     '...aaaaaa...',
     '..aaeaaeaa..',
     '.aaaaaaaaaa.',
     '..aaccccaa..',
     '...aaaaaa...',
     '..k.k..k.k..',
     '.k..k..k..k.']);
  defSprite('orc', '獸人', '👹',
    { k: '#2e3a1e', s: '#5c8a3f', a: '#6b4a2b', b: '#4a3320', e: '#f5c542', w: '#f1ead8', m: '#adb5bd' },
    ['...ssssss...',
     '..ssssssss..',
     '..ses..ses..'.replace('..ses', '.ses'),
     '...swwws....'.slice(0, 12),
     '.aaaaaaaaaa.',
     'aaammmmmmaaa',
     'aaabaaaabaaa'.slice(0, 12),
     '..bbbbbbbb..',
     '...bb..bb...',
     '..kkk..kkk..']);
  defSprite('bat', '蝙蝠', '🦇',
    { k: '#2b2440', a: '#5b4b8a', b: '#3d3170', e: '#e03131', w: '#f1ead8' },
    ['............',
     '.aa......aa.',
     'aaaaa..aaaaa',
     'aaabaaaa baa'.replace(' ', ''),
     '.aabeeebaa..'.slice(0, 12),
     '..aawwwaa...'.slice(0, 12),
     '...aaaaa....'.slice(0, 12),
     '....a.a.....'.slice(0, 12)]);
  defSprite('mushroom', '蘑菇怪', '🍄',
    { k: '#5c2e2e', a: '#e03131', w: '#f8f0e3', s: '#f0dcc0', e: '#2b2b33' },
    ['...aaaaaa...',
     '..aawaa waa.'.replace(' ', ''),
     '.aaaaaaaaaa.',
     'aawaaaaaawaa',
     '..ssssssss..',
     '..ses..ses..'.replace('..ses', '.ses'),
     '...ssssss...',
     '..ssssssss..',
     '..kkk..kkk..']);
  defSprite('golem', '石像魔', '🗿',
    { k: '#3a3f44', a: '#8a8d91', b: '#5f6266', c: '#38bdf8', e: '#ffd43b' },
    ['...aaaaaa...',
     '..aaaaaaaa..',
     '..aeaaaea...'.slice(0, 12),
     '...aaaaaa...',
     '.aaaaaaaaaa.',
     'aaabccccbaaa',
     'aaabaaaabaaa'.slice(0, 12),
     '..bbbbbbbb..',
     '..bbb..bbb..',
     '.kkkk..kkkk.']);
  defSprite('ghost', '幽靈', '👻',
    { k: '#5c7a8a', a: '#e7f5ff', b: '#a5d8ff', e: '#1d3557' },
    ['...aaaaaa...',
     '..aaaaaaaa..',
     '.aaaaaaaaaa.',
     '.aaeaaaaeaa.',
     '.aaaaaaaaaa.',
     '.aaaeeeeaaa.',
     '.aaaaaaaaaa.',
     '.aaaaaaaaaa.',
     '.a.aa.aa.a..',
     '..b..b..b...']);
  defSprite('dragon', '幼龍', '🐉',
    { k: '#4a1f2e', a: '#c0392b', b: '#8e2a20', c: '#f5c542', w: '#f8f0e3', e: '#ffd43b' },
    ['.aa......aa.',
     '.aaa....aaa.',
     '..aaaaaaaa..',
     '..aeaaaea...'.slice(0, 12),
     '...awwwa....'.slice(0, 12),
     '.aaaaaaaaaa.',
     'aaaccccccaaa',
     '.aabaaaabaa.',
     '..bb....bb..',
     '.kkk....kkk.']);
  defSprite('demon', '惡魔', '😈',
    { k: '#3a1420', s: '#b03a3a', a: '#5c1f2e', b: '#3d1420', e: '#ffd43b', c: '#f08c00', w: '#f1ead8' },
    ['.cc......cc.',
     '..ssssssss..',
     '..ses..ses..'.replace('..ses', '.ses'),
     '...swwws....'.slice(0, 12),
     '.aaaaaaaaaa.',
     'saaaccccaa s'.replace(' ', ''),
     '.aabaaaabaa.',
     '..bbbbbbbb..',
     '...bb..bb...',
     '..kkk..kkk..']);
  defSprite('elemental_fire', '火元素', '🔥',
    { k: '#7a2e0c', a: '#f76707', b: '#d9480f', c: '#ffd43b', e: '#fff3bf' },
    ['.....cc.....',
     '....caac....',
     '...caaaac...',
     '..caaaaaac..',
     '..aaeaaeaa..',
     '.aaaaaaaaaa.',
     '.aabaaaabaa.',
     '..bbbbbbbb..',
     '...b.bb.b...',
     '....b..b....']);
  defSprite('elemental_ice', '冰元素', '❄️',
    { k: '#1d4e6b', a: '#74c0fc', b: '#3a9bc2', c: '#e7f5ff', e: '#10394f' },
    ['.....cc.....',
     '....caac....',
     '...caaaac...',
     '..caaaaaac..',
     '..aaeaaeaa..',
     '.aaaaaaaaaa.',
     '.aabaaaabaa.',
     '..bbbbbbbb..',
     '...b.bb.b...',
     '....b..b....']);
  defSprite('cultist', '邪教徒', '🧙',
    { k: '#241f33', s: '#d9b48f', a: '#3d2b5c', b: '#2a1e42', e: '#da77f2', c: '#9775fa' },
    ['....aaaa....',
     '...aaaaaa...',
     '...aaaaaa...',
     '...ses ses..'.replace(' ', ''),
     '....ssss....',
     '..aaaaaaaa..',
     '.aaaccccaaa.',
     '.aabaaaabaa.',
     '..bbbbbbbb..',
     '..kkk..kkk..']);
  defSprite('bandit', '盜匪', '🥷',
    { k: '#2b2b33', s: '#e0aa7e', a: '#7a4a2b', b: '#54331d', e: '#22222a', c: '#c0392b' },
    ['....cccc....',
     '...cccccc...',
     '...ses ses..'.replace(' ', ''),
     '....ssss....',
     '..aaaaaaaa..',
     '.aaabbbbaaa.',
     '.aabaaaabaa.',
     '..bbbbbbbb..',
     '...bb..bb...',
     '..kkk..kkk..']);
  defSprite('treant', '樹人', '🌳',
    { k: '#2e4529', a: '#3e7a3a', b: '#6b4a2b', c: '#94d82d', e: '#ffd43b' },
    ['...aaaaaa...',
     '..aacaa caa.'.replace(' ', ''),
     '.aaaaaaaaaa.',
     '.aacaaaaaca.',
     '...bbbbbb...',
     '...beb beb..'.replace(' ', ''),
     '..bbbbbbbb..',
     '.bbbbbbbbbb.',
     '..bbb..bbb..',
     '.kkkk..kkkk.']);
  defSprite('kraken', '海怪', '🐙',
    { k: '#3d2b5c', a: '#7a5ba6', b: '#5b4380', e: '#ffd43b', c: '#da77f2' },
    ['...aaaaaa...',
     '..aaaaaaaa..',
     '.aaaaaaaaaa.',
     '.aaeaaaaeaa.',
     '.aaaaaaaaaa.',
     '..aaccccaa..',
     '.a.a.a.a.a..',
     'a.a.a..a.a.a',
     '.b.b....b.b.']);
  defSprite('beetle', '甲蟲', '🪲',
    { k: '#1e3a2e', a: '#2f9e6e', b: '#1f6e4a', c: '#ffd43b', e: '#14181a' },
    ['.k..aaaa..k.',
     '..aaaaaaaa..',
     '.aaaeaaeaaa.'.slice(0, 12),
     'kaaaaaaaaaak',
     '.aaabbbbaaa.',
     'k.aaaaaaaa.k',
     '..aaacccaa..',
     '.k.aaaaaa.k.',
     '....k..k....']);

  /* --- NPC 角色 --- */
  defSprite('npc_villager', '村民', '🧑',
    { k: '#3a332a', s: '#f0c297', a: '#c9a86a', b: '#8a6d3b', e: '#22222a', h: '#5c3d21' },
    ['....hhhh....', '...hhhhhh...', '...ses ses..'.replace(' ', ''),
     '....ssss....', '..aaaaaaaa..', '.aaabbbbaaa.', '.aabaaaabaa.',
     '..bbbbbbbb..', '...bb..bb...', '..kkk..kkk..']);
  defSprite('npc_merchant', '商人', '🛒',
    { k: '#3a2b1e', s: '#e0aa7e', a: '#8e44ad', b: '#5e2d75', e: '#22222a', g: '#ffd43b', h: '#2b2b33' },
    ['...gggggg...', '...hhhhhh...', '...ses ses..'.replace(' ', ''),
     '....ssss....', '..aaaaaaaa..', '.aaagggaaa..'.slice(0, 12),
     '.aabaaaabaa.', '..bbbbbbbb..', '...bb..bb...', '..kkk..kkk..']);
  defSprite('npc_blacksmith', '鐵匠', '⚒️',
    { k: '#2b2b33', s: '#d99a6c', a: '#5c4a3a', b: '#3d3128', e: '#22222a', h: '#3a3a3a', m: '#adb5bd' },
    ['....hhhh....', '...hhhhhh...', '...ses ses..'.replace(' ', ''),
     '...hhhhhh...', '.aaaaaaaaaa.', 'saaabbbbaaas', '.aabaaaabaa.',
     '..bbbbbbbb..', '...bb..bb...', '..kkk..kkk..']);
  defSprite('npc_innkeeper', '旅店老闆', '🍺',
    { k: '#3a332a', s: '#f0c297', a: '#a8541f', b: '#6e3a14', e: '#22222a', h: '#8a6d3b', w: '#f1ead8' },
    ['....hhhh....', '...hhhhhh...', '...ses ses..'.replace(' ', ''),
     '....ssss....', '..aaaaaaaa..', '.aawwwwwaaa.'.slice(0, 12),
     '.aabwwwabaa.', '..bbbbbbbb..', '...bb..bb...', '..kkk..kkk..']);
  defSprite('npc_guard', '衛兵', '💂',
    { k: '#2b2b33', s: '#f0c297', a: '#3a5a8c', b: '#2a4066', e: '#22222a', m: '#d7dde8', c: '#c0392b' },
    ['....mmmm....', '...mmmmmm...', '...ses ses..'.replace(' ', ''),
     '....ssss....', '..aaaaaaaa..', '.aaaccccaaa.', '.aabaaaabaa.',
     '..bbbbbbbb..', '...bb..bb...', '..kkk..kkk..']);
  defSprite('npc_elder', '長老', '👴',
    { k: '#3a3a3a', s: '#e8b98a', a: '#6b6259', b: '#4e453e', e: '#22222a', w: '#e9ecef' },
    ['....wwww....', '...wwwwww...', '...ses ses..'.replace(' ', ''),
     '...wwwwww...', '..awwwww a..'.replace(' ', ''), '.aaawwwaaa..'.slice(0, 12),
     '.aabaaaabaa.', '..bbbbbbbb..', '...bb..bb...', '..kkk..kkk..']);
  defSprite('npc_child', '孩童', '🧒',
    { k: '#3a332a', s: '#f5cfa8', a: '#4dabf7', b: '#2b6cb0', e: '#22222a', h: '#5c3d21' },
    ['............', '....hhhh....', '...hhhhhh...',
     '...ses ses..'.replace(' ', ''), '....ssss....', '...aaaaaa...',
     '..aabbbbaa..', '...bbbbbb...', '...bb..bb...', '..kkk..kkk..']);
  defSprite('npc_quest', '委託人', '❗',
    { k: '#3a2b1e', s: '#f0c297', a: '#2f9e6e', b: '#1f6e4a', e: '#22222a', h: '#8a4a2b', c: '#ffd43b' },
    ['.....cc.....', '.....cc.....', '....hhhh....',
     '...ses ses..'.replace(' ', ''), '....ssss....', '..aaaaaaaa..',
     '.aaabbbbaaa.', '..bbbbbbbb..', '...bb..bb...', '..kkk..kkk..']);

  /* --- 物件 --- */
  defSprite('chest', '寶箱', '🧰',
    { k: '#4a3320', a: '#9c6b3f', b: '#7a522c', g: '#ffd43b', m: '#5c677d' },
    ['............', '..aaaaaaaa..', '.aaaaaaaaaa.', '.abaaaaaaba.',
     '.mmmmmmmmmm.', '.aaaaggaaaa.', '.aaaaggaaaa.', '.abaaaaaaba.',
     '..bbbbbbbb..', '..kkkkkkkk..']);
  defSprite('chest_open', '開啟的寶箱', '📦',
    { k: '#4a3320', a: '#9c6b3f', b: '#7a522c', g: '#ffd43b', y: '#fff3bf' },
    ['..aaaaaaaa..', '.abaaaaaaba.', '..aaaaaaaa..', '...yyyyyy...',
     '.mmmmmmmmmm.'.replace(/m/g, 'b'), '.aaaaggaaaa.', '.aaaaggaaaa.',
     '.abaaaaaaba.', '..bbbbbbbb..', '..kkkkkkkk..']);
  defSprite('door', '門', '🚪',
    { k: '#3d2b1a', a: '#8a5a33', b: '#6b4423', g: '#ffd43b' },
    ['..aaaaaaaa..', '..abaaaa ba.'.replace(' ', ''), '..abaaaa ba.'.replace(' ', ''),
     '..abaaaagba.'.replace(' ', ''), '..abaaaa ba.'.replace(' ', ''),
     '..abaaaa ba.'.replace(' ', ''), '..abaaaa ba.'.replace(' ', ''),
     '..aaaaaaaa..', '..kkkkkkkk..']);
  defSprite('tree', '樹', '🌲',
    { k: '#2e4529', a: '#2f6129', b: '#3e7a3a', t: '#6b4a2b' },
    ['.....aa.....', '....aaaa....', '...aabbaa...', '..aaabbaaa..',
     '.aaabbbbaaa.', 'aaabbbbbbaaa', '....tttt....', '....tttt....',
     '...kkkkkk...']);
  defSprite('tree_round', '圓冠樹', '🌳',
    { k: '#2e4529', a: '#3e7a3a', b: '#5da653', t: '#6b4a2b', c: '#e64980' },
    ['...aaaaaa...', '..aabbaacaa.'.slice(0, 12), '.aaabbbbaaa.',
     '.aabcaabbaa.'.slice(0, 12), '..aaabbaaa..', '...aaaaaa...',
     '....tttt....', '....tttt....', '...kkkkkk...']);
  defSprite('rock', '岩石', '🪨',
    { k: '#4e5154', a: '#8a8d91', b: '#6e7174', c: '#b5b8bc' },
    ['............', '....aaaa....', '..aacaaaaa..', '.aaaaaaaaaa.',
     '.aabaaaaaba.', 'aaaaaaaaaaaa', 'abbbbbbbbbba', '.kkkkkkkkkk.']);
  defSprite('house_wall', '房屋牆面', '🏠',
    { k: '#6b5a48', a: '#e8dcc4', b: '#cbbfa3', t: '#8a6d3b' },
    ['aaaaaaaaaaaa', 'atttaaaa tta'.replace(' ', ''), 'atttaaaa tta'.replace(' ', ''),
     'aaaaaaaaaaaa', 'abbbbbbbbbba', 'aaaaaaaaaaaa', 'aaaaaaaaaaaa',
     'kkkkkkkkkkkk']);
  defSprite('house_roof', '屋頂', '🏠',
    { k: '#6e3324', a: '#b5502f', b: '#8e3d22', c: '#d97757' },
    ['.....aa.....', '....aaaa....', '...aacaaa...', '..aaaaaaaa..',
     '.aaabaaabaa.', 'aaaaaaaaaaaa', 'bbbbbbbbbbbb', 'kkkkkkkkkkkk']);
  defSprite('house_window', '窗戶', '🪟',
    { k: '#4a3a28', a: '#a5d8ff', b: '#74c0fc', t: '#8a6d3b', y: '#fff3bf' },
    ['..tttttttt..', '..taaaataa..'.slice(0, 12), '..taayataa..'.slice(0, 12),
     '..tttttttt..', '..tabbataa..'.slice(0, 12), '..tabbataa..'.slice(0, 12),
     '..tttttttt..', '..kkkkkkkk..']);
  defSprite('potion_red', '生命藥水', '🧪',
    { k: '#5c1f1f', a: '#e03131', b: '#a61e1e', w: '#ffc9c9', t: '#c9a86a' },
    ['....tttt....', '....tttt....', '.....aa.....', '....aaaa....',
     '...aawaaa...', '..aaaaaaaa..', '..aabaaa ba.'.replace(' ', ''),
     '..aaaaaaaa..', '...bbbbbb...', '...kkkkkk...']);
  defSprite('potion_blue', '魔力藥水', '🧪',
    { k: '#1d3a5c', a: '#3a9bc2', b: '#2471a3', w: '#c5f6fa', t: '#c9a86a' },
    ['....tttt....', '....tttt....', '.....aa.....', '....aaaa....',
     '...aawaaa...', '..aaaaaaaa..', '..aabaaa ba.'.replace(' ', ''),
     '..aaaaaaaa..', '...bbbbbb...', '...kkkkkk...']);
  defSprite('sword', '劍', '⚔️',
    { k: '#3a3f44', m: '#d7dde8', b: '#8d99ae', g: '#f5c542', t: '#6b4a2b' },
    ['.........mm.', '........mmm.', '.......mmbm.', '......mmbm..',
     '.....mmbm...', '....mmbm....', '...ggm......'.slice(0, 12),
     '..ggtg......'.slice(0, 12), '.tt.........', 'tt..........']);
  defSprite('shield', '盾', '🛡️',
    { k: '#3a3f44', m: '#adb5bd', b: '#5c677d', c: '#c0392b', g: '#ffd43b' },
    ['.mmmmmmmmmm.', '.mbbbbbbbbm.', '.mbccggccbm.'.slice(0, 12),
     '.mbcggggcbm.'.slice(0, 12), '.mbccggccbm.'.slice(0, 12),
     '..mbbbbbbm..', '...mbbbbm...', '....mmmm....', '.....mm.....']);
  defSprite('bow', '弓', '🏹',
    { k: '#4a3320', t: '#8a5a33', w: '#e9ecef' },
    ['....tt......', '..tt..w.....', '.t.....w....', '.t......w...',
     't.......w...', '.t......w...', '.t.....w....', '..tt..w.....',
     '....tt......']);
  defSprite('staff', '法杖', '🪄',
    { k: '#3d2b5c', t: '#6b4a2b', c: '#9775fa', w: '#e5dbff' },
    ['....cccc....', '...cwwwwc...', '...cwccc....'.slice(0, 12),
     '....cccc....', '.....tt.....', '.....tt.....', '.....tt.....',
     '.....tt.....', '....tttt....']);
  defSprite('coin', '金幣', '🪙',
    { k: '#8a6d1f', g: '#ffd43b', y: '#fff3bf' },
    ['...gggggg...', '..gggggggg..', '.ggyggggg g.'.replace(' ', ''),
     '.gygggggg g.'.replace(' ', ''), '.gggggggg g.'.replace(' ', ''),
     '..gggggggg..', '...gggggg...', '...kkkkkk...']);
  defSprite('gem', '寶石', '💎',
    { k: '#1d4e6b', a: '#38bdf8', b: '#0284c7', w: '#e0f2fe' },
    ['..aaaaaaaa..', '.awaaaaaaba.', '..aaaaaaaa..', '...abbbba...',
     '....abba....', '.....aa.....', '.....kk.....']);
  defSprite('key', '鑰匙', '🗝️',
    { k: '#8a6d1f', g: '#ffd43b', y: '#fff3bf' },
    ['..gggg......', '.gy..gg.....', '.g....g.....', '.gy..gg.....',
     '..ggggg.....', '.....gg.....', '.....ggg....', '.....gg.....',
     '.....ggg....']);
  defSprite('herb', '藥草', '🌿',
    { k: '#2e5c2e', a: '#51cf66', b: '#2f9e44', c: '#e64980' },
    ['..a..cc..a..', '.aaa.cc.aaa.', '..aaaa aaa..'.replace(' ', ''),
     '...aaaaaa...', '....bbbb....', '....bbbb....', '...kkkkkk...']);
  defSprite('campfire', '營火', '🔥',
    { k: '#4a3320', t: '#6b4a2b', a: '#f76707', c: '#ffd43b', r: '#e03131' },
    ['.....cc.....', '....caac....', '...caaaac...', '..raaaaacr..'.slice(0, 12),
     '..raaaaacr..'.slice(0, 12), '.tttttttttt.', 'tttttttttttt', '.kkkkkkkkkk.']);
  defSprite('signpost', '路牌', '🪧',
    { k: '#4a3320', a: '#c9a86a', b: '#a8843f', t: '#6b4a2b' },
    ['.aaaaaaaaaa.', '.abaaaaaaba.', '.aaaaaaaaaa.', '.....tt.....',
     '.....tt.....', '.....tt.....', '....tttt....', '...kkkkkk...']);
  defSprite('altar', '祭壇', '⛩️',
    { k: '#4e453e', a: '#8d7f71', b: '#6e6259', c: '#da77f2', g: '#ffd43b' },
    ['.....cc.....', '....cccc....', '..aaaaaaaa..', '.abaaaaaaba.',
     '.aaaaaaaaaa.', '..bbbbbbbb..', '.bbbbbbbbbb.', '.kkkkkkkkkk.']);
  defSprite('fountain', '噴泉', '⛲',
    { k: '#3a5a6b', a: '#74c0fc', b: '#3a9bc2', m: '#adb5bd', w: '#e7f5ff' },
    ['.....ww.....', '....waaw....', '...waaaaw...', '..aaaaaaaa..',
     '.mmmmmmmmmm.', '.mabaaaabam.'.slice(0, 12), '..mmmmmmmm..',
     '..kkkkkkkk..']);
  defSprite('blob', '未知生物', '❓',
    { k: '#3a3f44', a: '#9aa5b1', b: '#6e7a86', e: '#22222a', w: '#f1ead8' },
    ['...aaaaaa...', '..aaaaaaaa..', '.aaeaaaaeaa.', '.aaaaaaaaaa.',
     '.aaaawwaaaa.'.slice(0, 12), '.aaaaaaaaaa.', '..abaaaa ba.'.replace(' ', ''),
     '..bbbbbbbb..', '...kkkkkk...']);

  R.SPRITES = SPRITES;
  R.spriteIds = function () { return Object.keys(SPRITES); };
  R.getSprite = function (id) { return SPRITES[id] || null; };

  function spriteSize(id) {
    var sp = SPRITES[id];
    if (!sp) return { w: 12, h: 12 };
    return { w: sp.w, h: sp.h };
  }
  R.spriteSize = spriteSize;

  /* 別名解析:職業/敵人模板/家族 id → 精靈 id。 */
  var SPRITE_ALIASES = {
    fighter: 'warrior', knight: 'paladin', crusader: 'paladin',
    wizard: 'mage', sorcerer: 'mage', warlock: 'mage', necromancer: 'mage',
    priest: 'cleric', healer: 'cleric', druid: 'cleric',
    thief: 'rogue', assassin: 'rogue', ninja: 'rogue',
    archer: 'ranger', hunter: 'ranger', marksman: 'ranger',
    barbarian: 'warrior', berserker: 'warrior', monk: 'cleric', bard: 'rogue',
    player: 'warrior', hero: 'warrior',
    beast: 'wolf', undead: 'skeleton', demon_family: 'demon',
    elemental: 'elemental_fire', humanoid: 'bandit', dragon_family: 'dragon',
    construct: 'golem', plant: 'treant', insect: 'beetle', aquatic: 'kraken',
    villager: 'npc_villager', merchant: 'npc_merchant', shopkeeper: 'npc_merchant',
    blacksmith: 'npc_blacksmith', innkeeper: 'npc_innkeeper', guard: 'npc_guard',
    elder: 'npc_elder', child: 'npc_child', questgiver: 'npc_quest',
    green_slime: 'slime', blue_slime: 'slime', king_slime: 'slime',
    dire_wolf: 'wolf', alpha_wolf: 'wolf', cave_spider: 'spider',
    stone_golem: 'golem', iron_golem: 'golem', ancient_golem: 'golem',
    wraith: 'ghost', specter: 'ghost', banshee: 'ghost',
    wyvern: 'dragon', ancient_dragon: 'dragon', dragon_whelp: 'dragon',
    imp: 'demon', succubus: 'demon', demon_lord: 'demon',
    fire_elemental: 'elemental_fire', ice_elemental: 'elemental_ice',
    frost_elemental: 'elemental_ice', potion: 'potion_red',
    hp_potion: 'potion_red', mp_potion: 'potion_blue', mana_potion: 'potion_blue',
    gold: 'coin', coins: 'coin', treasure: 'chest', tree_pine: 'tree',
    oak: 'tree_round', boulder: 'rock', sign: 'signpost', fire: 'campfire'
  };
  R.SPRITE_ALIASES = SPRITE_ALIASES;

  function resolveSpriteId(id) {
    if (!id || typeof id !== 'string') return null;
    if (SPRITES[id]) return id;
    var lower = id.toLowerCase();
    if (SPRITES[lower]) return lower;
    if (SPRITE_ALIASES[lower]) return SPRITE_ALIASES[lower];
    /* 模板 id 常帶前綴/後綴 (如 goblin_warrior、elite_wolf),逐段比對。 */
    var parts = lower.split(/[-_]/);
    for (var i = 0; i < parts.length; i++) {
      if (SPRITES[parts[i]]) return parts[i];
      if (SPRITE_ALIASES[parts[i]]) return SPRITE_ALIASES[parts[i]];
    }
    for (var key in SPRITES) {
      if (lower.indexOf(key) >= 0) return key;
    }
    return null;
  }
  R.resolveSpriteId = resolveSpriteId;

  /* 繪製精靈。x,y 為左上角像素;opts:
     scale 每像素邊長 (預設 2)、flip 水平翻轉、frame 0/1 走路幀
     (或任意數,取奇偶)、bob 額外上下位移、tint 混色、flash 受擊閃白、
     alpha、outline 描邊色、anchor 'topleft'|'center'|'bottom'。 */
  function drawSprite(ctx, spriteId, x, y, opts) {
    var o = obj(opts);
    var id = resolveSpriteId(spriteId) || 'blob';
    var sp = SPRITES[id];
    var scale = Math.max(0.25, num(o.scale, 2));
    var w = sp.w * scale, h = sp.h * scale;
    var ox = num(x), oy = num(y);
    if (o.anchor === 'center') { ox -= w / 2; oy -= h / 2; }
    else if (o.anchor === 'bottom') { ox -= w / 2; oy -= h; }
    var frame = Math.abs(Math.floor(num(o.frame, 0))) % 2;
    var bob = num(o.bob, 0) + (o.moving ? (frame ? -scale * 0.5 : 0) : 0);
    oy += bob;
    var legStart = Math.floor(sp.h * 0.72);
    ctxSave(ctx);
    if (o.alpha !== undefined) setAlpha(ctx, o.alpha);
    for (var row = 0; row < sp.h; row++) {
      var lineStr = sp.rows[row];
      var legShift = (o.moving && row >= legStart) ? (frame ? scale * 0.5 : -scale * 0.5) : 0;
      for (var col = 0; col < lineStr.length; col++) {
        var ch = lineStr.charAt(col);
        if (ch === '.' || ch === ' ') continue;
        var color = sp.palette[ch];
        if (!color) continue;
        if (o.flash) color = mix(color, '#ffffff', clamp01(o.flash));
        else if (o.tint) color = mix(color, o.tint, clamp01(o.tintAmt === undefined ? 0.35 : o.tintAmt));
        if (o.gray) {
          var hsl = rgbToHsl(hexToRgb(color));
          color = rgbToHex(hslToRgb(hsl.h, hsl.s * (1 - clamp01(o.gray)), hsl.l));
        }
        var drawCol = o.flip ? (sp.w - 1 - col) : col;
        fillRect(ctx, ox + drawCol * scale + legShift, oy + row * scale,
          Math.ceil(scale), Math.ceil(scale), color);
      }
    }
    if (o.outline) {
      strokeRect(ctx, ox - 1, oy - 1, w + 2, h + 2, o.outline, 1);
    }
    ctxRestore(ctx);
    return { x: ox, y: oy, w: w, h: h, id: id };
  }
  R.drawSprite = drawSprite;

  /* 離屏快取:有 document 才建立,headless 回傳 null。 */
  var spriteCanvasCache = {};
  function makeSpriteCanvas(id, scale) {
    var resolved = resolveSpriteId(id) || 'blob';
    var s = Math.max(1, Math.round(num(scale, 2)));
    var key = resolved + '@' + s;
    if (spriteCanvasCache[key]) return spriteCanvasCache[key];
    if (typeof document === 'undefined' || !document.createElement) return null;
    try {
      var sp = SPRITES[resolved];
      var canvas = document.createElement('canvas');
      canvas.width = sp.w * s;
      canvas.height = sp.h * s;
      var cctx = canvas.getContext && canvas.getContext('2d');
      if (!cctx) return null;
      drawSprite(cctx, resolved, 0, 0, { scale: s });
      spriteCanvasCache[key] = canvas;
      return canvas;
    } catch (e) {
      return null;
    }
  }
  R.makeSpriteCanvas = makeSpriteCanvas;
  R.clearSpriteCache = function () { spriteCanvasCache = {}; };

  /* 依實體欄位挑精靈:classId → templateId → family → icon 後備。 */
  function spriteForEntity(entity) {
    var e = obj(entity);
    var candidates = [e.spriteId, e.classId, e.templateId, e.enemyId,
      e.kind, e.family, e.role, e.npcRole, e.type];
    for (var i = 0; i < candidates.length; i++) {
      var id = resolveSpriteId(candidates[i]);
      if (id) return id;
    }
    if (e.isPlayer) return 'warrior';
    if (e.team === 'npc' || e.isNpc) return 'npc_villager';
    return null;
  }
  R.spriteForEntity = spriteForEntity;

  /* 繪製角色:x,y 為腳底中心像素。opts 同 drawSprite,另有
     size 目標高度像素、rarity 稀有度光環、selected 選取圈、
     shadow 是否畫影子、dead 死亡灰化倒下。 */
  function drawCharacter(ctx, entity, x, y, opts) {
    var o = obj(opts);
    var e = obj(entity);
    var size = num(o.size, 36);
    var id = spriteForEntity(e);
    ctxSave(ctx);
    if (o.shadow !== false) {
      ellipse(ctx, x, y - 1, size * 0.32, size * 0.11, 'rgba(0,0,0,0.28)');
    }
    var rarity = o.rarity || e.rarity || (e.equipment && e.equipment.rarity);
    if (rarity && rarity !== 'common') {
      var rc = R.rarityColor(rarity);
      var pulse = 0.5 + 0.5 * Math.sin(num(o.time, 0) * 3);
      circle(ctx, x, y - size * 0.45, size * (0.52 + pulse * 0.05),
        withAlpha(rc, 0.16 + pulse * 0.1));
      if (ctx.beginPath && ctx.arc && ctx.stroke) {
        ctx.beginPath();
        ctx.ellipse ? ctx.ellipse(x, y - 1, size * 0.4, size * 0.14, 0, 0, TAU)
          : ctx.arc(x, y - 1, size * 0.4, 0, TAU);
        ctx.strokeStyle = withAlpha(rc, 0.75);
        ctx.lineWidth = 2;
        ctx.stroke();
      }
    }
    if (o.selected || e.selected) {
      var sp2 = 0.5 + 0.5 * Math.sin(num(o.time, 0) * 5);
      if (ctx.beginPath && ctx.stroke) {
        ctx.beginPath();
        if (ctx.ellipse) ctx.ellipse(x, y - 1, size * 0.42, size * 0.15, 0, 0, TAU);
        else ctx.arc(x, y - 1, size * 0.42, 0, TAU);
        ctx.strokeStyle = withAlpha('#ffd43b', 0.6 + sp2 * 0.4);
        ctx.lineWidth = 2;
        ctx.stroke();
      }
    }
    var result;
    if (id) {
      var sp = SPRITES[id];
      var scale = size / sp.h;
      if (e.isBoss || o.isBoss) scale *= 1.45;
      else if (e.elite || o.elite) scale *= 1.18;
      result = drawSprite(ctx, id, x, y, {
        scale: scale, flip: o.flip || e.facing === 'left',
        frame: o.frame !== undefined ? o.frame : e.frame,
        moving: o.moving || e.moving, bob: o.bob,
        tint: o.tint, tintAmt: o.tintAmt,
        flash: o.flash !== undefined ? o.flash : e.flash,
        alpha: o.alpha !== undefined ? o.alpha : (e.dead ? 0.55 : undefined),
        gray: e.dead ? 0.85 : o.gray, anchor: 'bottom'
      });
    } else {
      /* 後備:色塊 + icon/首字。 */
      var bodyColor = e.color || (e.team === 'enemy' ? '#c0392b' :
        e.team === 'npc' ? '#2f9e6e' : '#3a7ca5');
      circle(ctx, x, y - size * 0.45, size * 0.42, bodyColor);
      circle(ctx, x, y - size * 0.45, size * 0.42, 'rgba(0,0,0,0.35)', true);
      var label = e.icon || (e.name ? String(e.name).charAt(0) : '?');
      drawText(ctx, label, x, y - size * 0.45, {
        font: R.font(size * 0.5), align: 'center', baseline: 'middle',
        color: '#ffffff'
      });
      result = { x: x - size / 2, y: y - size, w: size, h: size, id: null };
    }
    ctxRestore(ctx);
    return result;
  }
  R.drawCharacter = drawCharacter;

  /* ---------------- 地磚 ----------------
     世界 TILE 代碼與 rpg-world 一致 (0..13)。
     地牢 DTILE 代碼 100 起;若 RPG.DTILE 已由其他模組定義,
     drawTile 會先反查其名稱再對應到本檔繪法。
     也接受字串代碼 ('grass'、'door' 等)。 */

  var TILE = {
    GRASS: 0, FOREST: 1, WATER: 2, MOUNTAIN: 3, ROAD: 4, SAND: 5,
    SNOW: 6, LAVA: 7, SWAMP: 8, FLOOR: 9, WALL: 10, BRIDGE: 11,
    FLOWER: 12, ROCK: 13
  };
  var DTILE = {
    VOID: 100, FLOOR: 101, WALL: 102, DOOR: 103, DOOR_LOCKED: 104,
    STAIRS_DOWN: 105, STAIRS_UP: 106, TRAP: 107, CHEST: 108,
    ALTAR: 109, FOUNTAIN: 110, PILLAR: 111, WATER: 112, LAVA: 113,
    BRIDGE: 114, RUBBLE: 115, SECRET: 116, EXIT: 117, CORRIDOR: 118
  };
  R.TILE = TILE;
  R.DTILE = DTILE;

  var TILE_NAMES_ZH = {
    0: '草地', 1: '森林', 2: '水域', 3: '山壁', 4: '道路', 5: '沙地',
    6: '雪地', 7: '熔岩', 8: '沼澤', 9: '地板', 10: '牆壁', 11: '橋樑',
    12: '花叢', 13: '岩石', 100: '虛空', 101: '地牢地板', 102: '地牢牆壁',
    103: '門', 104: '上鎖的門', 105: '向下樓梯', 106: '向上樓梯',
    107: '陷阱', 108: '寶箱', 109: '祭壇', 110: '噴泉', 111: '石柱',
    112: '地下水', 113: '熔岩池', 114: '石橋', 115: '碎石', 116: '暗門',
    117: '出口', 118: '走廊'
  };
  R.tileName = function (code) {
    var c = normalizeTileCode(code);
    return TILE_NAMES_ZH[c] || '未知地形';
  };

  var TILE_STRING_CODES = {
    grass: 0, forest: 1, water: 2, mountain: 3, road: 4, sand: 5,
    snow: 6, lava: 7, swamp: 8, floor: 9, wall: 10, bridge: 11,
    flower: 12, rock: 13, void: 100, dungeon_floor: 101, dungeon_wall: 102,
    door: 103, door_locked: 104, locked_door: 104, stairs_down: 105,
    stairs_up: 106, stairs: 105, trap: 107, chest: 108, altar: 109,
    fountain: 110, pillar: 111, rubble: 115, secret: 116, exit: 117,
    corridor: 118
  };

  function normalizeTileCode(code) {
    if (typeof code === 'string') {
      var key = code.toLowerCase();
      if (has(TILE_STRING_CODES, key)) return TILE_STRING_CODES[key];
      var n = parseInt(code, 10);
      return isFinite(n) ? n : 0;
    }
    if (!isNum(code)) return 0;
    /* 外部 RPG.DTILE 若用不同數值,以名稱反查對應。 */
    if (RPG.DTILE && typeof RPG.DTILE === 'object' && code < 100) {
      for (var name in RPG.DTILE) {
        if (RPG.DTILE[name] === code && has(DTILE, name)) {
          /* 與世界代碼重疊時無法區分,僅在呼叫端標記 dungeon 時採用,
             此處維持世界代碼;見 drawTile 的 opts.dungeon。 */
          break;
        }
      }
    }
    return Math.floor(code);
  }
  R.normalizeTileCode = normalizeTileCode;

  /* 小地圖/圖例用的代表色。 */
  var TILE_COLORS = {
    0: '#5da653', 1: '#2f6129', 2: '#2e6fb7', 3: '#8a8d91', 4: '#b39a6b',
    5: '#e6d29a', 6: '#f2f6fa', 7: '#e8590c', 8: '#5c7350', 9: '#9a8f7d',
    10: '#6e6259', 11: '#9c6b3f', 12: '#79c26e', 13: '#7d7f82',
    100: '#14161c', 101: '#4a4f5c', 102: '#2e333f', 103: '#8a5a33',
    104: '#6b4423', 105: '#9775fa', 106: '#51cf66', 107: '#e03131',
    108: '#ffd43b', 109: '#da77f2', 110: '#74c0fc', 111: '#8d99ae',
    112: '#274b73', 113: '#e8590c', 114: '#7a522c', 115: '#6e7174',
    116: '#565e6e', 117: '#51cf66', 118: '#3d424e'
  };
  R.TILE_COLORS = TILE_COLORS;
  R.tileColor = function (code, theme) {
    var c = normalizeTileCode(code);
    if (theme && PALETTES[theme]) {
      var p = PALETTES[theme];
      var themed = {
        0: p.grass, 1: p.forest, 2: p.water, 3: p.mountain, 4: p.road,
        5: p.sand, 6: p.snow, 7: p.lava, 8: p.swamp, 9: p.floor,
        10: p.wall, 11: p.bridge, 12: p.grassLight, 13: p.rock
      };
      if (themed[c]) return themed[c];
    }
    return TILE_COLORS[c] || '#5da653';
  };

  /* --- 各地磚繪法:參數 (ctx,x,y,size,palette,h,time,opts) --- */

  function tileBase(ctx, x, y, s, color, h, jitter) {
    var c = jitter ? shade(color, (subRand(h, 1) - 0.5) * jitter) : color;
    fillRect(ctx, x, y, s + 1, s + 1, c);
    return c;
  }
  function speckle(ctx, x, y, s, h, count, color, sizeFrac, seedBase) {
    for (var i = 0; i < count; i++) {
      var px = x + subRand(h, seedBase + i * 2) * s;
      var py = y + subRand(h, seedBase + i * 2 + 1) * s;
      var d = Math.max(1, s * sizeFrac);
      fillRect(ctx, px, py, d, d, color);
    }
  }

  function drawGrassTile(ctx, x, y, s, p, h) {
    tileBase(ctx, x, y, s, p.grass, h, 0.09);
    speckle(ctx, x, y, s, h, 5, p.grassDark, 0.05, 10);
    /* 草葉:短斜線,位置由雜湊決定。 */
    for (var i = 0; i < 6; i++) {
      var gx = x + subRand(h, 30 + i * 3) * s;
      var gy = y + s * 0.35 + subRand(h, 31 + i * 3) * s * 0.6;
      var lean = (subRand(h, 32 + i * 3) - 0.5) * s * 0.12;
      line(ctx, gx, gy, gx + lean, gy - s * 0.16,
        i % 2 ? p.grassLight : p.grassDark, Math.max(1, s * 0.03));
    }
  }

  function drawForestTile(ctx, x, y, s, p, h, time) {
    tileBase(ctx, x, y, s, shade(p.grass, -0.12), h, 0.07);
    var sway = Math.sin(time * 1.2 + h * TAU) * s * 0.015;
    var cx = x + s / 2 + sway, cy = y + s * 0.42;
    ellipse(ctx, x + s / 2, y + s * 0.88, s * 0.3, s * 0.09, 'rgba(0,0,0,0.22)');
    fillRect(ctx, x + s * 0.46, y + s * 0.55, s * 0.09, s * 0.36, p.trunk);
    circle(ctx, cx, cy, s * 0.36, p.canopy);
    circle(ctx, cx - s * 0.2, cy + s * 0.1, s * 0.24, p.canopy);
    circle(ctx, cx + s * 0.2, cy + s * 0.08, s * 0.25, shade(p.canopy, 0.08));
    circle(ctx, cx - s * 0.1, cy - s * 0.12, s * 0.2, p.canopyLight);
    speckle(ctx, cx - s * 0.3, cy - s * 0.28, s * 0.6, h, 5,
      shade(p.canopyLight, 0.18), 0.05, 50);
  }

  function drawWaterTile(ctx, x, y, s, p, h, time) {
    var depth = subRand(h, 2);
    tileBase(ctx, x, y, s, mix(p.water, p.waterDeep, depth * 0.7), h, 0.04);
    /* 波紋:相位隨時間與格位置移動。 */
    for (var i = 0; i < 3; i++) {
      var wy = y + s * (0.25 + i * 0.26) +
        Math.sin(time * 2 + h * TAU + i * 1.7) * s * 0.03;
      var wx = x + s * (0.12 + subRand(h, 60 + i) * 0.2) +
        Math.sin(time * 1.3 + i * 2.1) * s * 0.05;
      var len = s * (0.3 + subRand(h, 70 + i) * 0.3);
      line(ctx, wx, wy, wx + len, wy, withAlpha(p.waterLight, 0.65),
        Math.max(1, s * 0.045));
      line(ctx, wx + len * 0.2, wy + s * 0.07, wx + len * 0.7, wy + s * 0.07,
        withAlpha(p.waterLight, 0.3), Math.max(1, s * 0.03));
    }
    if (subRand(h, 80) > 0.82) {
      circle(ctx, x + s * subRand(h, 81), y + s * subRand(h, 82),
        s * 0.045, withAlpha('#ffffff', 0.5));
    }
  }

  function drawMountainTile(ctx, x, y, s, p, h) {
    tileBase(ctx, x, y, s, shade(p.grass, -0.18), h, 0.05);
    var peakX = x + s * (0.42 + subRand(h, 3) * 0.16);
    var peakY = y + s * 0.12;
    poly(ctx, [[x + s * 0.06, y + s * 0.92], [peakX, peakY],
      [x + s * 0.94, y + s * 0.92]], p.mountain);
    poly(ctx, [[peakX, peakY], [x + s * 0.94, y + s * 0.92],
      [peakX + s * 0.06, y + s * 0.92]], p.mountainDark);
    /* 雪帽 */
    poly(ctx, [[peakX - s * 0.13, peakY + s * 0.2], [peakX, peakY],
      [peakX + s * 0.13, peakY + s * 0.2], [peakX + s * 0.05, peakY + s * 0.15],
      [peakX, peakY + s * 0.22], [peakX - s * 0.05, peakY + s * 0.15]], p.snow);
    line(ctx, peakX, peakY + s * 0.3, peakX - s * 0.16, y + s * 0.8,
      withAlpha(p.mountainDark, 0.6), Math.max(1, s * 0.03));
    speckle(ctx, x, y + s * 0.7, s, h, 4, p.mountainDark, 0.05, 90);
  }

  function drawRoadTile(ctx, x, y, s, p, h) {
    tileBase(ctx, x, y, s, p.road, h, 0.07);
    /* 石板/碎石 */
    for (var i = 0; i < 7; i++) {
      var sx = x + subRand(h, 100 + i * 2) * s * 0.85;
      var sy = y + subRand(h, 101 + i * 2) * s * 0.85;
      ellipse(ctx, sx + s * 0.07, sy + s * 0.05, s * 0.07, s * 0.045,
        shade(p.road, i % 2 ? 0.13 : -0.13));
    }
    line(ctx, x, y + s * 0.5, x + s, y + s * 0.5,
      withAlpha(p.roadDark, 0.35), Math.max(1, s * 0.03));
    speckle(ctx, x, y, s, h, 6, p.roadDark, 0.04, 120);
  }

  function drawSandTile(ctx, x, y, s, p, h) {
    tileBase(ctx, x, y, s, p.sand, h, 0.06);
    for (var i = 0; i < 2; i++) {
      var wy = y + s * (0.35 + i * 0.35);
      if (ctx.beginPath && ctx.stroke) {
        ctx.beginPath();
        ctx.moveTo(x + s * 0.08, wy);
        if (ctx.quadraticCurveTo) {
          ctx.quadraticCurveTo(x + s * 0.5, wy - s * 0.12, x + s * 0.92, wy);
        } else ctx.lineTo(x + s * 0.92, wy);
        ctx.strokeStyle = withAlpha(p.sandDark, 0.55);
        ctx.lineWidth = Math.max(1, s * 0.04);
        ctx.stroke();
      }
    }
    speckle(ctx, x, y, s, h, 7, p.sandDark, 0.035, 140);
    if (subRand(h, 150) > 0.88) {
      circle(ctx, x + s * 0.7, y + s * 0.3, s * 0.07, '#f8f0e3');
      circle(ctx, x + s * 0.7, y + s * 0.3, s * 0.035, '#e8c39e');
    }
  }

  function drawSnowTile(ctx, x, y, s, p, h) {
    tileBase(ctx, x, y, s, p.snow, h, 0.03);
    ellipse(ctx, x + s * (0.3 + subRand(h, 4) * 0.4), y + s * 0.72,
      s * 0.34, s * 0.12, withAlpha(p.snowDark, 0.6));
    speckle(ctx, x, y, s, h, 8, '#ffffff', 0.04, 160);
    if (subRand(h, 170) > 0.8) {
      var fx = x + s * 0.5, fy = y + s * 0.4, r = s * 0.11;
      for (var i = 0; i < 3; i++) {
        var a = i * Math.PI / 3;
        line(ctx, fx - Math.cos(a) * r, fy - Math.sin(a) * r,
          fx + Math.cos(a) * r, fy + Math.sin(a) * r,
          withAlpha(p.snowDark, 0.9), Math.max(1, s * 0.03));
      }
    }
  }

  function drawLavaTile(ctx, x, y, s, p, h, time) {
    var pulse = 0.5 + 0.5 * Math.sin(time * 2.2 + h * TAU);
    tileBase(ctx, x, y, s, mix('#7a2e0c', p.lava, 0.45 + pulse * 0.3), h, 0.05);
    for (var i = 0; i < 4; i++) {
      var bx = x + subRand(h, 180 + i * 2) * s;
      var by = y + subRand(h, 181 + i * 2) * s;
      var br = s * (0.07 + subRand(h, 190 + i) * 0.1) * (0.8 + pulse * 0.4);
      circle(ctx, bx, by, br, withAlpha(p.lavaHot, 0.55 + pulse * 0.35));
    }
    /* 冷卻岩殼裂縫 */
    for (var j = 0; j < 3; j++) {
      var lx = x + subRand(h, 200 + j * 2) * s * 0.7;
      var ly = y + subRand(h, 201 + j * 2) * s;
      line(ctx, lx, ly, lx + s * 0.3, ly + (subRand(h, 210 + j) - 0.5) * s * 0.2,
        withAlpha('#3d1a08', 0.8), Math.max(1, s * 0.05));
    }
    circle(ctx, x + s / 2, y + s / 2, s * 0.62,
      withAlpha(p.lava, 0.12 + pulse * 0.1));
  }

  function drawSwampTile(ctx, x, y, s, p, h, time) {
    tileBase(ctx, x, y, s, p.swamp, h, 0.08);
    ellipse(ctx, x + s * (0.35 + subRand(h, 5) * 0.3), y + s * 0.55,
      s * 0.36, s * 0.22, p.swampWater);
    ellipse(ctx, x + s * 0.4, y + s * 0.5, s * 0.18, s * 0.09,
      withAlpha(p.waterLight, 0.35));
    for (var i = 0; i < 4; i++) {
      var rx = x + s * (0.15 + subRand(h, 220 + i) * 0.7);
      var sway = Math.sin(time * 1.5 + h * TAU + i) * s * 0.02;
      line(ctx, rx, y + s * 0.9, rx + sway, y + s * 0.45, p.grassDark,
        Math.max(1, s * 0.035));
      ellipse(ctx, rx + sway, y + s * 0.42, s * 0.035, s * 0.08, '#8a5a33');
    }
    if (subRand(h, 230) > 0.7) {
      var bx = x + s * subRand(h, 231), by = y + s * 0.55;
      var rise = (time * 0.4 + subRand(h, 232)) % 1;
      circle(ctx, bx, by - rise * s * 0.15, s * 0.04 * (1 - rise * 0.5),
        withAlpha('#d3f9d8', 0.7 * (1 - rise)));
    }
  }

  function drawFloorTile(ctx, x, y, s, p, h, dungeon) {
    tileBase(ctx, x, y, s, dungeon ? shade(p.floor, -0.25) : p.floor, h, 0.05);
    var half = s / 2;
    strokeRect(ctx, x + 0.5, y + 0.5, s - 1, s - 1,
      withAlpha(p.floorDark, 0.7), Math.max(1, s * 0.03));
    line(ctx, x + half, y, x + half, y + s, withAlpha(p.floorDark, 0.4),
      Math.max(1, s * 0.025));
    line(ctx, x, y + half, x + s, y + half, withAlpha(p.floorDark, 0.4),
      Math.max(1, s * 0.025));
    if (subRand(h, 240) > 0.75) {
      line(ctx, x + s * 0.2, y + s * 0.8, x + s * 0.45, y + s * 0.55,
        withAlpha(p.floorDark, 0.8), Math.max(1, s * 0.03));
      line(ctx, x + s * 0.45, y + s * 0.55, x + s * 0.7, y + s * 0.62,
        withAlpha(p.floorDark, 0.8), Math.max(1, s * 0.03));
    }
    speckle(ctx, x, y, s, h, 4, p.floorDark, 0.04, 250);
  }

  function drawWallTile(ctx, x, y, s, p, h) {
    /* 偽 3D:頂面 + 正面磚牆。 */
    var topH = s * 0.3;
    fillRect(ctx, x, y, s + 1, topH, shade(p.wallTop, (subRand(h, 1) - 0.5) * 0.08));
    fillRect(ctx, x, y + topH, s + 1, s - topH + 1, p.wall);
    line(ctx, x, y + topH, x + s, y + topH, p.wallDark, Math.max(1, s * 0.04));
    /* 磚縫:橫列 + 交錯直縫 */
    var rows = 3;
    for (var r = 0; r < rows; r++) {
      var ry = y + topH + (s - topH) * (r / rows);
      line(ctx, x, ry, x + s, ry, withAlpha(p.wallDark, 0.65),
        Math.max(1, s * 0.03));
      var offset = (r % 2) * 0.25;
      for (var c = 0; c < 2; c++) {
        var vx = x + s * (0.25 + c * 0.5 + offset * 0.5);
        if (vx < x + s) {
          line(ctx, vx, ry, vx, ry + (s - topH) / rows,
            withAlpha(p.wallDark, 0.5), Math.max(1, s * 0.025));
        }
      }
    }
    speckle(ctx, x, y, s, h, 4, withAlpha(p.wallTop, 0.8), 0.04, 270);
    if (subRand(h, 280) > 0.85) {
      /* 藤蔓 */
      for (var i = 0; i < 4; i++) {
        circle(ctx, x + s * 0.85, y + topH + i * s * 0.14, s * 0.06,
          withAlpha(p.canopyLight, 0.85));
      }
    }
  }

  function drawBridgeTile(ctx, x, y, s, p, h) {
    tileBase(ctx, x, y, s, p.water, h, 0.05);
    var plankH = s / 5;
    for (var i = 0; i < 5; i++) {
      fillRect(ctx, x + s * 0.06, y + i * plankH + 1, s * 0.88, plankH - 2,
        shade(p.bridge, (subRand(h, 290 + i) - 0.5) * 0.16));
    }
    fillRect(ctx, x + s * 0.06, y, s * 0.07, s, p.bridgeDark);
    fillRect(ctx, x + s * 0.87, y, s * 0.07, s, p.bridgeDark);
    circle(ctx, x + s * 0.1, y + s * 0.1, s * 0.035, '#3d2b1a');
    circle(ctx, x + s * 0.9, y + s * 0.1, s * 0.035, '#3d2b1a');
    circle(ctx, x + s * 0.1, y + s * 0.9, s * 0.035, '#3d2b1a');
    circle(ctx, x + s * 0.9, y + s * 0.9, s * 0.035, '#3d2b1a');
  }

  function drawFlowerTile(ctx, x, y, s, p, h, time) {
    drawGrassTile(ctx, x, y, s, p, h);
    var colors = [p.flower, '#ffd43b', '#f8f0e3', '#da77f2', '#ff8787'];
    for (var i = 0; i < 7; i++) {
      var fx = x + s * (0.12 + subRand(h, 300 + i * 2) * 0.76);
      var fy = y + s * (0.15 + subRand(h, 301 + i * 2) * 0.7) +
        Math.sin(time * 2 + i * 1.3 + h * TAU) * s * 0.012;
      var col = colors[Math.floor(subRand(h, 320 + i) * colors.length) % colors.length];
      for (var petal = 0; petal < 4; petal++) {
        var a = petal * Math.PI / 2 + 0.4;
        circle(ctx, fx + Math.cos(a) * s * 0.045, fy + Math.sin(a) * s * 0.045,
          s * 0.045, col);
      }
      circle(ctx, fx, fy, s * 0.035, '#fff3bf');
    }
  }

  function drawRockTile(ctx, x, y, s, p, h) {
    tileBase(ctx, x, y, s, shade(p.grass, -0.1), h, 0.05);
    ellipse(ctx, x + s / 2, y + s * 0.85, s * 0.36, s * 0.1, 'rgba(0,0,0,0.2)');
    var j = function (n) { return (subRand(h, n) - 0.5) * s * 0.1; };
    poly(ctx, [
      [x + s * 0.14 + j(330), y + s * 0.85], [x + s * 0.2, y + s * 0.4 + j(331)],
      [x + s * 0.48, y + s * 0.22 + j(332)], [x + s * 0.8, y + s * 0.38],
      [x + s * 0.88, y + s * 0.85]
    ], p.rock);
    poly(ctx, [
      [x + s * 0.48, y + s * 0.22 + j(332)], [x + s * 0.8, y + s * 0.38],
      [x + s * 0.88, y + s * 0.85], [x + s * 0.55, y + s * 0.85]
    ], shade(p.rock, -0.18));
    poly(ctx, [
      [x + s * 0.3, y + s * 0.42], [x + s * 0.48, y + s * 0.26],
      [x + s * 0.58, y + s * 0.4], [x + s * 0.42, y + s * 0.5]
    ], shade(p.rock, 0.22));
    if (subRand(h, 340) > 0.75) {
      speckle(ctx, x + s * 0.25, y + s * 0.3, s * 0.4, h, 3, '#ffd43b', 0.04, 350);
    }
  }

  function drawDoorTile(ctx, x, y, s, p, h, locked, open) {
    drawFloorTile(ctx, x, y, s, p, h, true);
    var dx = x + s * 0.14, dw = s * 0.72;
    fillRect(ctx, dx - s * 0.05, y + s * 0.04, dw + s * 0.1, s * 0.96, p.wallDark);
    if (open) {
      fillRect(ctx, dx, y + s * 0.08, dw * 0.32, s * 0.88, '#6b4423');
      fillRect(ctx, dx + dw * 0.32, y + s * 0.08, dw * 0.68, s * 0.88, '#17130f');
      return;
    }
    fillRect(ctx, dx, y + s * 0.08, dw, s * 0.88, '#8a5a33');
    for (var i = 1; i < 4; i++) {
      line(ctx, dx + dw * i / 4, y + s * 0.08, dx + dw * i / 4, y + s * 0.96,
        withAlpha('#5c3a1e', 0.8), Math.max(1, s * 0.03));
    }
    fillRect(ctx, dx, y + s * 0.22, dw, s * 0.09, '#5c677d');
    fillRect(ctx, dx, y + s * 0.72, dw, s * 0.09, '#5c677d');
    circle(ctx, dx + dw * 0.82, y + s * 0.52, s * 0.055, '#ffd43b');
    if (locked) {
      roundRect(ctx, x + s * 0.4, y + s * 0.44, s * 0.2, s * 0.18, s * 0.03, '#f5c542');
      if (ctx.beginPath && ctx.arc && ctx.stroke) {
        ctx.beginPath();
        ctx.arc(x + s / 2, y + s * 0.44, s * 0.07, Math.PI, 0);
        ctx.strokeStyle = '#adb5bd';
        ctx.lineWidth = Math.max(1, s * 0.04);
        ctx.stroke();
      }
      circle(ctx, x + s / 2, y + s * 0.52, s * 0.03, '#5c4a1e');
    }
  }

  function drawStairsTile(ctx, x, y, s, p, h, down, time) {
    drawFloorTile(ctx, x, y, s, p, h, true);
    var steps = 5;
    for (var i = 0; i < steps; i++) {
      var t = i / steps;
      var inset = down ? t * s * 0.16 : (1 - t) * s * 0.16;
      var sy = y + s * 0.12 + t * s * 0.72;
      fillRect(ctx, x + s * 0.14 + inset, sy, s * 0.72 - inset * 2, s * 0.13,
        shade(p.wallTop, down ? -0.1 - t * 0.45 : -0.5 + t * 0.4));
    }
    var bob = Math.sin(time * 3 + h * TAU) * s * 0.03;
    var ay = down ? y + s * 0.3 + bob : y + s * 0.68 + bob;
    var dir = down ? 1 : -1;
    poly(ctx, [
      [x + s * 0.42, ay], [x + s * 0.58, ay],
      [x + s * 0.58, ay + dir * s * 0.14], [x + s * 0.66, ay + dir * s * 0.14],
      [x + s * 0.5, ay + dir * s * 0.3], [x + s * 0.34, ay + dir * s * 0.14],
      [x + s * 0.42, ay + dir * s * 0.14]
    ], withAlpha(down ? '#9775fa' : '#51cf66', 0.9));
  }

  function drawTrapTile(ctx, x, y, s, p, h, detected, time) {
    drawFloorTile(ctx, x, y, s, p, h, true);
    if (!detected) {
      /* 未偵測:僅一絲裂縫暗示。 */
      line(ctx, x + s * 0.3, y + s * 0.6, x + s * 0.7, y + s * 0.55,
        withAlpha(p.floorDark, 0.9), Math.max(1, s * 0.03));
      return;
    }
    var pulse = 0.5 + 0.5 * Math.sin(time * 4);
    strokeRect(ctx, x + s * 0.12, y + s * 0.12, s * 0.76, s * 0.76,
      withAlpha('#e03131', 0.5 + pulse * 0.5), Math.max(1, s * 0.045));
    for (var i = 0; i < 3; i++) {
      for (var j = 0; j < 3; j++) {
        var sx = x + s * (0.28 + i * 0.22), sy = y + s * (0.78 - j * 0.06);
        poly(ctx, [[sx - s * 0.06, sy], [sx, sy - s * 0.3], [sx + s * 0.06, sy]],
          j === 1 ? '#ced4da' : '#8d99ae');
      }
    }
    drawText(ctx, '陷阱', x + s / 2, y + s * 0.2, {
      font: R.font(Math.max(9, s * 0.24), true), align: 'center',
      color: '#ff8787', shadow: 'rgba(0,0,0,0.7)'
    });
  }

  function drawChestTile(ctx, x, y, s, p, h, opened, time) {
    drawFloorTile(ctx, x, y, s, p, h, true);
    if (!opened) {
      var glow = 0.5 + 0.5 * Math.sin(time * 2.5 + h * TAU);
      circle(ctx, x + s / 2, y + s / 2, s * 0.48, withAlpha('#ffd43b', 0.1 + glow * 0.12));
    }
    drawSprite(ctx, opened ? 'chest_open' : 'chest', x + s / 2, y + s * 0.92, {
      scale: s / 13, anchor: 'bottom'
    });
  }

  function drawAltarTile(ctx, x, y, s, p, h, time) {
    drawFloorTile(ctx, x, y, s, p, h, true);
    var pulse = 0.5 + 0.5 * Math.sin(time * 2 + h * TAU);
    circle(ctx, x + s / 2, y + s * 0.45, s * (0.34 + pulse * 0.05),
      withAlpha('#da77f2', 0.16 + pulse * 0.12));
    drawSprite(ctx, 'altar', x + s / 2, y + s * 0.94, {
      scale: s / 13, anchor: 'bottom'
    });
    for (var i = 0; i < 3; i++) {
      var a = time * 1.4 + i * TAU / 3;
      circle(ctx, x + s / 2 + Math.cos(a) * s * 0.34,
        y + s * 0.42 + Math.sin(a) * s * 0.16, s * 0.035,
        withAlpha('#e5dbff', 0.9));
    }
  }

  function drawFountainTile(ctx, x, y, s, p, h, time) {
    drawFloorTile(ctx, x, y, s, p, h, true);
    ellipse(ctx, x + s / 2, y + s * 0.62, s * 0.44, s * 0.3, '#8d99ae');
    ellipse(ctx, x + s / 2, y + s * 0.58, s * 0.38, s * 0.25, p.water);
    for (var i = 0; i < 2; i++) {
      var rr = ((time * 0.5 + i * 0.5 + subRand(h, 360)) % 1);
      if (ctx.beginPath && ctx.stroke) {
        ctx.beginPath();
        if (ctx.ellipse) {
          ctx.ellipse(x + s / 2, y + s * 0.58, s * 0.36 * rr, s * 0.23 * rr, 0, 0, TAU);
        } else ctx.arc(x + s / 2, y + s * 0.58, s * 0.3 * rr, 0, TAU);
        ctx.strokeStyle = withAlpha(p.waterLight, 0.7 * (1 - rr));
        ctx.lineWidth = Math.max(1, s * 0.03);
        ctx.stroke();
      }
    }
    fillRect(ctx, x + s * 0.46, y + s * 0.3, s * 0.08, s * 0.3, '#6e7a86');
    for (var d = 0; d < 6; d++) {
      var phase = (time * 1.6 + d / 6) % 1;
      var dx = (d % 2 ? 1 : -1) * phase * s * 0.22;
      var dy = -Math.sin(phase * Math.PI) * s * 0.2 + phase * s * 0.28;
      circle(ctx, x + s / 2 + dx, y + s * 0.3 + dy, s * 0.032,
        withAlpha('#c5f6fa', 0.95 - phase * 0.4));
    }
  }

  function drawPillarTile(ctx, x, y, s, p, h) {
    drawFloorTile(ctx, x, y, s, p, h, true);
    ellipse(ctx, x + s / 2, y + s * 0.9, s * 0.3, s * 0.09, 'rgba(0,0,0,0.3)');
    fillRect(ctx, x + s * 0.3, y + s * 0.14, s * 0.4, s * 0.72, p.wallTop);
    fillRect(ctx, x + s * 0.3, y + s * 0.14, s * 0.13, s * 0.72, shade(p.wallTop, 0.16));
    fillRect(ctx, x + s * 0.57, y + s * 0.14, s * 0.13, s * 0.72, shade(p.wallTop, -0.2));
    fillRect(ctx, x + s * 0.24, y + s * 0.06, s * 0.52, s * 0.1, shade(p.wallTop, 0.08));
    fillRect(ctx, x + s * 0.24, y + s * 0.84, s * 0.52, s * 0.1, shade(p.wallTop, -0.12));
    line(ctx, x + s * 0.5, y + s * 0.2, x + s * 0.44, y + s * 0.5,
      withAlpha(p.wallDark, 0.6), Math.max(1, s * 0.03));
  }

  function drawRubbleTile(ctx, x, y, s, p, h) {
    drawFloorTile(ctx, x, y, s, p, h, true);
    for (var i = 0; i < 8; i++) {
      var rx = x + s * (0.12 + subRand(h, 370 + i * 2) * 0.72);
      var ry = y + s * (0.25 + subRand(h, 371 + i * 2) * 0.6);
      var rw = s * (0.1 + subRand(h, 390 + i) * 0.14);
      poly(ctx, [[rx, ry], [rx + rw * 0.5, ry - rw * 0.55], [rx + rw, ry]],
        shade(p.rock, (subRand(h, 400 + i) - 0.5) * 0.3));
    }
  }

  /* 主入口:drawTile(ctx, code, x, y, size, seedHash, variant)
     variant 可為數字 (變體編號) 或物件
     {time, theme/palette, tileX, tileY, detected, open, opened, dungeon}。 */
  function drawTile(ctx, code, x, y, size, seedHash, variant) {
    if (!ctx) return;
    var o = (variant && typeof variant === 'object') ? variant : {};
    var s = Math.max(4, num(size, 32));
    var c = normalizeTileCode(code);
    if (o.dungeon && RPG.DTILE && isNum(code)) {
      for (var name in RPG.DTILE) {
        if (RPG.DTILE[name] === code && has(DTILE, name)) { c = DTILE[name]; break; }
      }
    }
    var tx = o.tileX !== undefined ? o.tileX : Math.round(num(x) / s);
    var ty = o.tileY !== undefined ? o.tileY : Math.round(num(y) / s);
    var h = isNum(seedHash) ? seedHash : hash2(tx, ty, num(o.seed, 0));
    if (typeof variant === 'number') h = hash2(tx, ty, variant * 7919);
    var p = o.palette && typeof o.palette === 'object' ? o.palette :
      R.paletteFor(o.theme || o.biome || (c >= 100 ? 'dungeon' : 'plains'));
    var time = num(o.time, 0);
    switch (c) {
      case 0: drawGrassTile(ctx, x, y, s, p, h); break;
      case 1: drawForestTile(ctx, x, y, s, p, h, time); break;
      case 2: drawWaterTile(ctx, x, y, s, p, h, time); break;
      case 3: drawMountainTile(ctx, x, y, s, p, h); break;
      case 4: drawRoadTile(ctx, x, y, s, p, h); break;
      case 5: drawSandTile(ctx, x, y, s, p, h); break;
      case 6: drawSnowTile(ctx, x, y, s, p, h); break;
      case 7: drawLavaTile(ctx, x, y, s, p, h, time); break;
      case 8: drawSwampTile(ctx, x, y, s, p, h, time); break;
      case 9: drawFloorTile(ctx, x, y, s, p, h, false); break;
      case 10: drawWallTile(ctx, x, y, s, p, h); break;
      case 11: drawBridgeTile(ctx, x, y, s, p, h); break;
      case 12: drawFlowerTile(ctx, x, y, s, p, h, time); break;
      case 13: drawRockTile(ctx, x, y, s, p, h); break;
      case 100: fillRect(ctx, x, y, s + 1, s + 1, '#14161c'); break;
      case 101: case 118: drawFloorTile(ctx, x, y, s, p, h, true); break;
      case 102: case 116: drawWallTile(ctx, x, y, s, p, h); break;
      case 103: drawDoorTile(ctx, x, y, s, p, h, false, !!o.open); break;
      case 104: drawDoorTile(ctx, x, y, s, p, h, true, !!o.open); break;
      case 105: drawStairsTile(ctx, x, y, s, p, h, true, time); break;
      case 106: case 117: drawStairsTile(ctx, x, y, s, p, h, false, time); break;
      case 107: drawTrapTile(ctx, x, y, s, p, h, o.detected !== false, time); break;
      case 108: drawChestTile(ctx, x, y, s, p, h, !!o.opened, time); break;
      case 109: drawAltarTile(ctx, x, y, s, p, h, time); break;
      case 110: drawFountainTile(ctx, x, y, s, p, h, time); break;
      case 111: drawPillarTile(ctx, x, y, s, p, h); break;
      case 112: drawWaterTile(ctx, x, y, s, p, h, time); break;
      case 113: drawLavaTile(ctx, x, y, s, p, h, time); break;
      case 114: drawBridgeTile(ctx, x, y, s, p, h); break;
      case 115: drawRubbleTile(ctx, x, y, s, p, h); break;
      default: drawGrassTile(ctx, x, y, s, p, h); break;
    }
  }
  R.drawTile = drawTile;

  /* ---------------- 相機 ----------------
     x/y 為相機中心的世界格座標;zoom 為縮放倍率。
     viewW/viewH/tileSize 由 drawWorld 或呼叫端設定,
     供 worldToScreen/screenToWorld 使用。 */

  function createCamera(opts) {
    var o = obj(opts);
    var cam = {
      x: num(o.x, 0), y: num(o.y, 0),
      zoom: clamp(num(o.zoom, 1), 0.25, 4),
      viewW: num(o.viewW || o.canvasW, 800),
      viewH: num(o.viewH || o.canvasH, 600),
      tileSize: num(o.tileSize, 32),
      shakeMag: 0, shakeTime: 0, shakeDuration: 0,
      shakeX: 0, shakeY: 0,
      bounds: o.bounds || null,
      targetX: null, targetY: null
    };

    cam.setView = function (w, h, tileSize) {
      if (isNum(w)) cam.viewW = w;
      if (isNum(h)) cam.viewH = h;
      if (isNum(tileSize)) cam.tileSize = tileSize;
      return cam;
    };
    cam.setZoom = function (z) {
      cam.zoom = clamp(num(z, 1), 0.25, 4);
      return cam.zoom;
    };
    cam.effectiveTile = function (tileSize) {
      return num(tileSize, cam.tileSize) * cam.zoom;
    };

    /* 世界格座標 → 螢幕像素。opts 可覆寫 canvasW/canvasH/tileSize。 */
    cam.worldToScreen = function (wx, wy, opts2) {
      var q = obj(opts2);
      var ts = cam.effectiveTile(q.tileSize);
      var cw = num(q.canvasW, cam.viewW), ch = num(q.canvasH, cam.viewH);
      return {
        x: (num(wx) - cam.x) * ts + cw / 2 + cam.shakeX,
        y: (num(wy) - cam.y) * ts + ch / 2 + cam.shakeY
      };
    };
    cam.screenToWorld = function (sx, sy, opts2) {
      var q = obj(opts2);
      var ts = cam.effectiveTile(q.tileSize);
      var cw = num(q.canvasW, cam.viewW), ch = num(q.canvasH, cam.viewH);
      return {
        x: (num(sx) - cw / 2 - cam.shakeX) / ts + cam.x,
        y: (num(sy) - ch / 2 - cam.shakeY) / ts + cam.y
      };
    };

    cam.visibleTileRange = function (mapW, mapH, canvasW, canvasH, tileSize) {
      var ts = cam.effectiveTile(tileSize);
      var cw = num(canvasW, cam.viewW), ch = num(canvasH, cam.viewH);
      var halfW = cw / 2 / ts, halfH = ch / 2 / ts;
      var x0 = Math.floor(cam.x - halfW) - 1;
      var y0 = Math.floor(cam.y - halfH) - 1;
      var x1 = Math.ceil(cam.x + halfW) + 1;
      var y1 = Math.ceil(cam.y + halfH) + 1;
      if (isNum(mapW)) { x0 = clamp(x0, 0, mapW - 1); x1 = clamp(x1, 0, mapW - 1); }
      if (isNum(mapH)) { y0 = clamp(y0, 0, mapH - 1); y1 = clamp(y1, 0, mapH - 1); }
      return {
        x0: x0, y0: y0, x1: x1, y1: y1,
        width: Math.max(0, x1 - x0 + 1), height: Math.max(0, y1 - y0 + 1)
      };
    };

    cam.clampToBounds = function () {
      var b = cam.bounds;
      if (!b) return cam;
      var ts = cam.effectiveTile();
      var halfW = cam.viewW / 2 / ts, halfH = cam.viewH / 2 / ts;
      var minX = num(b.x, 0) + halfW, maxX = num(b.x, 0) + num(b.w, 0) - halfW;
      var minY = num(b.y, 0) + halfH, maxY = num(b.y, 0) + num(b.h, 0) - halfH;
      cam.x = minX > maxX ? num(b.x, 0) + num(b.w, 0) / 2 : clamp(cam.x, minX, maxX);
      cam.y = minY > maxY ? num(b.y, 0) + num(b.h, 0) / 2 : clamp(cam.y, minY, maxY);
      return cam;
    };

    /* 平滑跟隨:smoothing 為每秒趨近速率 (越大越跟手),
       dt 省略時直接吸附。回傳是否已到位。 */
    cam.follow = function (tx, ty, dt, smoothing) {
      cam.targetX = num(tx); cam.targetY = num(ty);
      if (!isNum(dt) || dt <= 0) {
        cam.x = cam.targetX; cam.y = cam.targetY;
        cam.clampToBounds();
        return true;
      }
      var rate = num(smoothing, 6);
      var k = 1 - Math.exp(-rate * dt);
      cam.x = lerp(cam.x, cam.targetX, k);
      cam.y = lerp(cam.y, cam.targetY, k);
      if (Math.abs(cam.x - cam.targetX) < 0.001) cam.x = cam.targetX;
      if (Math.abs(cam.y - cam.targetY) < 0.001) cam.y = cam.targetY;
      cam.clampToBounds();
      return cam.x === cam.targetX && cam.y === cam.targetY;
    };

    cam.pan = function (dx, dy) {
      cam.x += num(dx); cam.y += num(dy);
      cam.clampToBounds();
      return cam;
    };
    cam.centerOn = function (tx, ty) { return cam.follow(tx, ty); };

    /* 畫面震動:amount 為像素振幅,duration 秒。 */
    cam.shake = function (amount, duration) {
      cam.shakeMag = Math.max(cam.shakeMag, Math.abs(num(amount, 6)));
      cam.shakeDuration = Math.max(cam.shakeDuration, num(duration, 0.35));
      cam.shakeTime = Math.max(cam.shakeTime, cam.shakeDuration);
      return cam;
    };

    cam.update = function (dt) {
      var step = clamp(num(dt, 0), 0, 0.1);
      if (cam.shakeTime > 0) {
        cam.shakeTime = Math.max(0, cam.shakeTime - step);
        var frac = cam.shakeDuration > 0 ? cam.shakeTime / cam.shakeDuration : 0;
        var mag = cam.shakeMag * frac * frac;
        var t = performanceNow() / 1000;
        cam.shakeX = Math.sin(t * 91.7) * mag;
        cam.shakeY = Math.cos(t * 113.3) * mag * 0.8;
        if (cam.shakeTime === 0) {
          cam.shakeMag = 0; cam.shakeDuration = 0;
          cam.shakeX = 0; cam.shakeY = 0;
        }
      } else {
        cam.shakeX = 0; cam.shakeY = 0;
      }
      return cam;
    };
    return cam;
  }
  R.createCamera = createCamera;

  function performanceNow() {
    if (typeof performance !== 'undefined' && performance.now) return performance.now();
    return Date.now();
  }
  R.now = performanceNow;

  /* 沒有相機物件時,以 view 欄位即時組一個。 */
  function cameraFromView(view) {
    if (view.camera && typeof view.camera.worldToScreen === 'function') {
      view.camera.setView(view.canvasW, view.canvasH, view.tileSize);
      return view.camera;
    }
    var center = obj(view.center);
    var player = obj(view.player);
    return createCamera({
      x: num(center.x, num(player.x, num(view.camX, 0))),
      y: num(center.y, num(player.y, num(view.camY, 0))),
      zoom: num(view.zoom, 1),
      viewW: view.canvasW, viewH: view.canvasH, tileSize: view.tileSize
    });
  }
  R.cameraFromView = cameraFromView;

  /* ---------------- 粒子系統 ----------------
     粒子座標為世界格座標 (drawParticles 需相機),
     或 opts.screen=true 時為螢幕像素。 */

  var PARTICLE_PRESETS = {
    hit: { count: 10, color: ['#ffd43b', '#f08c00', '#ffffff'], speed: 3.2, life: 0.4, gravity: 2, size: 3, shape: 'rect' },
    crit: { count: 22, color: ['#ffd43b', '#e03131', '#ffffff'], speed: 5, life: 0.6, gravity: 3, size: 4, shape: 'spark' },
    heal: { count: 16, color: ['#69db7c', '#b2f2bb', '#ffffff'], speed: 1.2, life: 1.1, gravity: -1.6, size: 3, shape: 'circle', vy: -1.4 },
    levelup: { count: 42, color: ['#ffd43b', '#fff3bf', '#74c0fc'], speed: 2.4, life: 1.4, gravity: -0.8, size: 4, shape: 'spark', vy: -2.2 },
    death: { count: 26, color: ['#9aa5b1', '#5c677d', '#343a40'], speed: 2.6, life: 0.9, gravity: 1.5, size: 4, shape: 'rect' },
    fire: { count: 18, color: ['#f76707', '#ffd43b', '#e03131'], speed: 1.6, life: 0.7, gravity: -2.4, size: 4, shape: 'circle', vy: -1.8 },
    ice: { count: 18, color: ['#74c0fc', '#c5f6fa', '#ffffff'], speed: 2.2, life: 0.8, gravity: 1.2, size: 3, shape: 'diamond' },
    lightning: { count: 20, color: ['#fff3bf', '#ffd43b', '#74c0fc'], speed: 6, life: 0.3, gravity: 0, size: 3, shape: 'spark' },
    poison: { count: 14, color: ['#94d82d', '#5c940d', '#d8f5a2'], speed: 1.1, life: 1.2, gravity: -0.7, size: 4, shape: 'circle', vy: -0.8 },
    loot: { count: 20, color: ['#ffd43b', '#f5c542', '#fff3bf'], speed: 2.8, life: 0.9, gravity: 4, size: 3, shape: 'diamond', vy: -3 },
    sparkle: { count: 12, color: ['#ffffff', '#e5dbff', '#ffd43b'], speed: 0.9, life: 0.8, gravity: -0.4, size: 3, shape: 'spark' },
    explosion: { count: 46, color: ['#f76707', '#e03131', '#ffd43b', '#5c4a42'], speed: 6.5, life: 0.9, gravity: 2.5, size: 5, shape: 'rect' },
    blood: { count: 14, color: ['#c0392b', '#8e2a20', '#e03131'], speed: 3.4, life: 0.55, gravity: 5, size: 3, shape: 'circle' },
    magic: { count: 18, color: ['#9775fa', '#da77f2', '#e5dbff'], speed: 1.8, life: 1, gravity: -1, size: 3, shape: 'spark' },
    dust: { count: 10, color: ['#cbbfa3', '#a89a7d'], speed: 1.4, life: 0.7, gravity: -0.3, size: 4, shape: 'circle' },
    splash: { count: 16, color: ['#74c0fc', '#c5f6fa', '#ffffff'], speed: 2.6, life: 0.6, gravity: 6, size: 3, shape: 'circle', vy: -2.6 },
    leaves: { count: 12, color: ['#5da653', '#94d82d', '#e8a87c'], speed: 1.2, life: 1.6, gravity: 0.9, size: 4, shape: 'rect', sway: 1.4 },
    soul: { count: 14, color: ['#a5d8ff', '#e7f5ff'], speed: 0.8, life: 1.5, gravity: -1.8, size: 4, shape: 'circle', vy: -1.2 }
  };
  R.PARTICLE_PRESETS = PARTICLE_PRESETS;

  function createParticles(opts) {
    var o = obj(opts);
    return {
      list: [],
      max: Math.max(50, Math.floor(num(o.max, 1200))),
      rng: typeof o.rng === 'function' ? o.rng : Math.random,
      time: 0
    };
  }
  R.createParticles = createParticles;

  function pickColor(ps, color) {
    if (Array.isArray(color) && color.length) {
      return color[Math.floor(ps.rng() * color.length) % color.length];
    }
    return str(color, '#ffffff');
  }

  /* emit(ps, {x,y,count,color,speed,life,gravity,size,spread,shape,
     angle,vy,drag,shrink,screen,preset}) — preset 名稱可作基底。 */
  function emitParticles(ps, opts) {
    if (!ps || !Array.isArray(ps.list)) return 0;
    var o = obj(opts);
    var preset = o.preset ? PARTICLE_PRESETS[o.preset] : null;
    if (preset) {
      var merged = {};
      for (var k in preset) if (has(preset, k)) merged[k] = preset[k];
      for (var k2 in o) if (has(o, k2) && o[k2] !== undefined) merged[k2] = o[k2];
      o = merged;
    }
    var count = Math.max(0, Math.floor(num(o.count, 10)));
    var spread = num(o.spread, TAU);
    var baseAngle = num(o.angle, -Math.PI / 2);
    var speed = num(o.speed, 2.5);
    var life = Math.max(0.05, num(o.life, 0.7));
    var emitted = 0;
    for (var i = 0; i < count; i++) {
      if (ps.list.length >= ps.max) ps.list.shift();
      var a = baseAngle + (ps.rng() - 0.5) * spread;
      var sp = speed * (0.35 + ps.rng() * 0.85);
      var pLife = life * (0.6 + ps.rng() * 0.7);
      ps.list.push({
        x: num(o.x) + (ps.rng() - 0.5) * num(o.radius, 0),
        y: num(o.y) + (ps.rng() - 0.5) * num(o.radius, 0),
        vx: Math.cos(a) * sp + num(o.vx, 0),
        vy: Math.sin(a) * sp + num(o.vy, 0),
        life: pLife, maxLife: pLife,
        gravity: num(o.gravity, 0),
        drag: num(o.drag, 0.6),
        size: Math.max(0.5, num(o.size, 3) * (0.6 + ps.rng() * 0.8)),
        color: pickColor(ps, o.color),
        shape: str(o.shape, 'rect'),
        rotation: ps.rng() * TAU,
        spin: (ps.rng() - 0.5) * num(o.spin, 6),
        sway: num(o.sway, 0),
        phase: ps.rng() * TAU,
        screen: !!o.screen,
        shrink: o.shrink !== false
      });
      emitted++;
    }
    return emitted;
  }
  R.emit = emitParticles;
  R.emitParticles = emitParticles;

  function burst(ps, presetName, x, y, overrides) {
    var o = obj(overrides);
    o.preset = presetName;
    o.x = x; o.y = y;
    return emitParticles(ps, o);
  }
  R.burst = burst;

  function updateParticles(ps, dt) {
    if (!ps || !Array.isArray(ps.list)) return 0;
    var step = clamp(num(dt, 0), 0, 0.1);
    ps.time += step;
    var alive = [];
    for (var i = 0; i < ps.list.length; i++) {
      var p = ps.list[i];
      p.life -= step;
      if (p.life <= 0) continue;
      p.vy += p.gravity * step;
      var dragK = Math.exp(-p.drag * step);
      p.vx *= dragK;
      if (p.gravity === 0) p.vy *= dragK;
      p.x += p.vx * step;
      p.y += p.vy * step;
      if (p.sway) p.x += Math.sin(ps.time * 3 + p.phase) * p.sway * step;
      p.rotation += p.spin * step;
      alive.push(p);
    }
    ps.list = alive;
    return alive.length;
  }
  R.updateParticles = updateParticles;

  function drawParticles(ctx, ps, camera, opts) {
    if (!ctx || !ps || !Array.isArray(ps.list)) return 0;
    var o = obj(opts);
    var drawn = 0;
    ctxSave(ctx);
    for (var i = 0; i < ps.list.length; i++) {
      var p = ps.list[i];
      var frac = clamp01(p.life / p.maxLife);
      var alpha = frac < 0.35 ? frac / 0.35 : 1;
      var sx, sy, scale = 1;
      if (p.screen || !camera) {
        sx = p.x; sy = p.y;
      } else {
        var pt = camera.worldToScreen(p.x, p.y, o);
        sx = pt.x; sy = pt.y;
        scale = camera.zoom || 1;
      }
      if (o.canvasW && (sx < -30 || sx > o.canvasW + 30 ||
          sy < -30 || sy > o.canvasH + 30)) continue;
      var size = p.size * scale * (p.shrink ? (0.4 + frac * 0.6) : 1);
      setAlpha(ctx, alpha);
      var color = p.color;
      if (p.shape === 'circle') {
        circle(ctx, sx, sy, size / 2, color);
      } else if (p.shape === 'spark') {
        var len = size * 1.8;
        line(ctx, sx - Math.cos(p.rotation) * len / 2,
          sy - Math.sin(p.rotation) * len / 2,
          sx + Math.cos(p.rotation) * len / 2,
          sy + Math.sin(p.rotation) * len / 2, color, Math.max(1, size * 0.35));
      } else if (p.shape === 'diamond') {
        poly(ctx, [[sx, sy - size / 2], [sx + size / 2, sy],
          [sx, sy + size / 2], [sx - size / 2, sy]], color);
      } else if (p.shape === 'ring') {
        circle(ctx, sx, sy, size * (1.6 - frac), color, true);
      } else {
        /* rect:支援旋轉 (ctx 具備 transform 時) */
        if (ctx.save && ctx.translate && ctx.rotate) {
          ctxSave(ctx);
          ctx.translate(sx, sy);
          ctx.rotate(p.rotation);
          fillRect(ctx, -size / 2, -size / 2, size, size, color);
          ctxRestore(ctx);
          setAlpha(ctx, alpha);
        } else {
          fillRect(ctx, sx - size / 2, sy - size / 2, size, size, color);
        }
      }
      drawn++;
    }
    ctxRestore(ctx);
    return drawn;
  }
  R.drawParticles = drawParticles;
  R.clearParticles = function (ps) { if (ps) ps.list = []; };

  /* ---------------- 浮動文字 ---------------- */

  function createFloatingTexts() {
    return { list: [], max: 80 };
  }
  R.createFloatingTexts = createFloatingTexts;

  /* addFloatingText(list, {x,y,text,color,size,crit,life,vy,screen})
     list 可為 createFloatingTexts() 物件或一般陣列。 */
  function addFloatingText(list, opts) {
    var o = obj(opts);
    var target = Array.isArray(list) ? list :
      (list && Array.isArray(list.list) ? list.list : null);
    if (!target) return null;
    var max = (list && list.max) || 80;
    while (target.length >= max) target.shift();
    var crit = !!o.crit;
    var item = {
      x: num(o.x), y: num(o.y),
      text: String(o.text == null ? '' : o.text),
      color: str(o.color, crit ? '#ffd43b' : '#ffffff'),
      size: num(o.size, crit ? 22 : 15),
      crit: crit,
      life: Math.max(0.2, num(o.life, crit ? 1.3 : 1)),
      maxLife: Math.max(0.2, num(o.life, crit ? 1.3 : 1)),
      vy: num(o.vy, -1.1),
      vx: num(o.vx, (Math.random() - 0.5) * 0.35),
      screen: !!o.screen,
      age: 0
    };
    target.push(item);
    return item;
  }
  R.addFloatingText = addFloatingText;

  function floatingList(list) {
    if (Array.isArray(list)) return list;
    if (list && Array.isArray(list.list)) return list.list;
    return [];
  }

  function updateFloatingTexts(list, dt) {
    var items = floatingList(list);
    var step = clamp(num(dt, 0), 0, 0.1);
    var alive = [];
    for (var i = 0; i < items.length; i++) {
      var t = items[i];
      t.age += step;
      t.life -= step;
      if (t.life <= 0) continue;
      t.y += t.vy * step;
      t.x += t.vx * step;
      t.vy *= Math.exp(-1.6 * step);
      alive.push(t);
    }
    if (Array.isArray(list)) {
      list.length = 0;
      for (var j = 0; j < alive.length; j++) list.push(alive[j]);
    } else if (list) {
      list.list = alive;
    }
    return alive.length;
  }
  R.updateFloatingTexts = updateFloatingTexts;

  function drawFloatingTexts(ctx, list, camera, opts) {
    if (!ctx) return 0;
    var items = floatingList(list);
    var o = obj(opts);
    var drawn = 0;
    for (var i = 0; i < items.length; i++) {
      var t = items[i];
      var frac = clamp01(t.life / t.maxLife);
      var alpha = frac < 0.4 ? frac / 0.4 : 1;
      var sx, sy;
      if (t.screen || !camera) { sx = t.x; sy = t.y; }
      else {
        var pt = camera.worldToScreen(t.x, t.y, o);
        sx = pt.x; sy = pt.y;
      }
      /* 出生彈跳:前 0.15 秒放大。 */
      var pop = t.age < 0.15 ? 1 + (1 - t.age / 0.15) * (t.crit ? 0.55 : 0.3) : 1;
      var size = t.size * pop * (camera && !t.screen ? (camera.zoom || 1) : 1);
      drawText(ctx, t.text, sx, sy, {
        font: R.font(size, true), align: 'center', baseline: 'middle',
        color: t.color, alpha: alpha,
        stroke: 'rgba(0,0,0,0.75)', strokeWidth: Math.max(2, size * 0.16)
      });
      drawn++;
    }
    return drawn;
  }
  R.drawFloatingTexts = drawFloatingTexts;

  /* 傷害數字便利函式:依類型上色。 */
  R.damageText = function (list, x, y, amount, kind) {
    var presets = {
      damage: { color: '#ffffff', prefix: '-' },
      crit: { color: '#ffd43b', prefix: '暴擊 -', crit: true },
      heal: { color: '#69db7c', prefix: '+' },
      mana: { color: '#74c0fc', prefix: '+' },
      poison: { color: '#94d82d', prefix: '-' },
      fire: { color: '#ffa94d', prefix: '-' },
      ice: { color: '#a5d8ff', prefix: '-' },
      miss: { color: '#adb5bd', prefix: '', text: '閃避' },
      block: { color: '#ced4da', prefix: '', text: '格擋' },
      xp: { color: '#e5dbff', prefix: '經驗 +' },
      gold: { color: '#ffd43b', prefix: '金幣 +' }
    };
    var p = presets[kind] || presets.damage;
    return addFloatingText(list, {
      x: x, y: y, crit: !!p.crit, color: p.color,
      text: p.text || (p.prefix + Math.round(Math.abs(num(amount))))
    });
  };

  /* ---------------- 預警圈 (telegraph) ----------------
     aoe: {x,y,shape:'circle'|'cone'|'line'|'ring',radius,angle,
     arc,length,width,progress 0..1,color,innerRadius} 座標為格。 */

  function drawTelegraph(ctx, aoe, camera, opts) {
    if (!ctx || !aoe) return;
    var o = obj(opts);
    var ts = camera ? camera.effectiveTile(o.tileSize) : num(o.tileSize, 32);
    var center = camera ? camera.worldToScreen(aoe.x, aoe.y, o)
      : { x: num(aoe.x) * ts, y: num(aoe.y) * ts };
    var progress = clamp01(aoe.progress === undefined ? 0.5 : aoe.progress);
    var color = str(aoe.color, '#e03131');
    var radius = num(aoe.radius, 2) * ts;
    var angle = num(aoe.angle, 0);
    ctxSave(ctx);

    function shapePath(scale) {
      if (!ctx.beginPath) return;
      ctx.beginPath();
      if (aoe.shape === 'cone') {
        var arc = num(aoe.arc, Math.PI / 3);
        ctx.moveTo(center.x, center.y);
        ctx.arc(center.x, center.y, radius * scale, angle - arc / 2, angle + arc / 2);
        if (ctx.closePath) ctx.closePath();
      } else if (aoe.shape === 'line') {
        var len = num(aoe.length, num(aoe.radius, 4)) * ts * scale;
        var wid = num(aoe.width, 1) * ts / 2;
        var cos = Math.cos(angle), sin = Math.sin(angle);
        var px = -sin * wid, py = cos * wid;
        ctx.moveTo(center.x + px, center.y + py);
        ctx.lineTo(center.x + cos * len + px, center.y + sin * len + py);
        ctx.lineTo(center.x + cos * len - px, center.y + sin * len - py);
        ctx.lineTo(center.x - px, center.y - py);
        if (ctx.closePath) ctx.closePath();
      } else if (aoe.shape === 'ring') {
        ctx.arc(center.x, center.y, radius * scale, 0, TAU);
        if (ctx.arc) {
          ctx.moveTo(center.x + num(aoe.innerRadius, 1) * ts * scale, center.y);
          ctx.arc(center.x, center.y, num(aoe.innerRadius, 1) * ts * scale,
            0, TAU, true);
        }
      } else {
        ctx.arc(center.x, center.y, radius * scale, 0, TAU);
      }
    }

    /* 底層淡色全範圍 */
    shapePath(1);
    ctx.fillStyle = withAlpha(color, 0.16);
    if (ctx.fill) ctx.fill();
    /* 進度填充:由中心向外擴張至 progress */
    if (progress > 0.01) {
      shapePath(Math.max(0.02, progress));
      ctx.fillStyle = withAlpha(color, 0.38);
      if (ctx.fill) ctx.fill();
    }
    /* 邊框:接近觸發時閃爍加粗 */
    shapePath(1);
    ctx.strokeStyle = withAlpha(color, progress > 0.85 ? 1 : 0.75);
    ctx.lineWidth = progress > 0.85 ? 3 : 2;
    if (ctx.stroke) ctx.stroke();
    if (aoe.label) {
      drawText(ctx, aoe.label, center.x, center.y - radius - 6, {
        font: R.font(12, true), align: 'center', color: '#ff8787',
        shadow: 'rgba(0,0,0,0.8)'
      });
    }
    ctxRestore(ctx);
  }
  R.drawTelegraph = drawTelegraph;

  /* ---------------- 投射物 ----------------
     projectile: {x,y,vx,vy,color,size,kind,trail:[{x,y}],angle} */

  var PROJECTILE_STYLES = {
    arrow: { color: '#d9c39a', size: 3 }, fireball: { color: '#f76707', size: 6 },
    frost: { color: '#74c0fc', size: 5 }, lightning: { color: '#fff3bf', size: 4 },
    poison: { color: '#94d82d', size: 5 }, shadow: { color: '#9775fa', size: 5 },
    holy: { color: '#ffd43b', size: 5 }, bullet: { color: '#e9ecef', size: 3 },
    rock: { color: '#8a8d91', size: 6 }, spit: { color: '#a3b18a', size: 4 }
  };
  R.PROJECTILE_STYLES = PROJECTILE_STYLES;

  function drawProjectile(ctx, proj, camera, opts) {
    if (!ctx || !proj) return;
    var o = obj(opts);
    var style = PROJECTILE_STYLES[proj.kind] || {};
    var color = str(proj.color, style.color || '#ffffff');
    var size = num(proj.size, style.size || 4) * (camera ? camera.zoom || 1 : 1);
    var angle = proj.angle !== undefined ? proj.angle :
      Math.atan2(num(proj.vy), num(proj.vx, 1));
    var pt = camera ? camera.worldToScreen(proj.x, proj.y, o)
      : { x: num(proj.x), y: num(proj.y) };
    ctxSave(ctx);
    /* 軌跡 */
    var trail = arr(proj.trail);
    for (var i = 0; i < trail.length; i++) {
      var tp = camera ? camera.worldToScreen(trail[i].x, trail[i].y, o)
        : { x: trail[i].x, y: trail[i].y };
      var frac = (i + 1) / (trail.length + 1);
      circle(ctx, tp.x, tp.y, size * 0.55 * frac, withAlpha(color, 0.12 + frac * 0.3));
    }
    if (proj.kind === 'arrow') {
      var len = size * 4.2;
      var tailX = pt.x - Math.cos(angle) * len;
      var tailY = pt.y - Math.sin(angle) * len;
      line(ctx, tailX, tailY, pt.x, pt.y, '#8a5a33', Math.max(1.5, size * 0.45));
      poly(ctx, [
        [pt.x + Math.cos(angle) * size * 1.2, pt.y + Math.sin(angle) * size * 1.2],
        [pt.x + Math.cos(angle + 2.6) * size, pt.y + Math.sin(angle + 2.6) * size],
        [pt.x + Math.cos(angle - 2.6) * size, pt.y + Math.sin(angle - 2.6) * size]
      ], '#d7dde8');
      line(ctx, tailX, tailY,
        tailX + Math.cos(angle + 2.7) * size * 1.1,
        tailY + Math.sin(angle + 2.7) * size * 1.1, '#e64980', Math.max(1, size * 0.4));
      line(ctx, tailX, tailY,
        tailX + Math.cos(angle - 2.7) * size * 1.1,
        tailY + Math.sin(angle - 2.7) * size * 1.1, '#e64980', Math.max(1, size * 0.4));
    } else {
      circle(ctx, pt.x, pt.y, size * 1.5, withAlpha(color, 0.25));
      circle(ctx, pt.x, pt.y, size * 0.8, color);
      circle(ctx, pt.x - size * 0.2, pt.y - size * 0.2, size * 0.35,
        withAlpha('#ffffff', 0.85));
    }
    ctxRestore(ctx);
  }
  R.drawProjectile = drawProjectile;

  /* ---------------- 天氣覆蓋 ----------------
     以確定性雜湊排布雨滴/雪花,隨 time 下落,無需保存狀態。 */

  function drawWeather(ctx, weather, canvasW, canvasH, time, intensity) {
    if (!ctx || !weather || weather === 'clear') return 0;
    var w = num(canvasW, 800), h = num(canvasH, 600);
    var t = num(time, 0);
    var density = clamp01(intensity === undefined ? 0.7 : intensity);
    var drawn = 0;
    ctxSave(ctx);
    if (weather === 'rain' || weather === 'storm') {
      var drops = Math.floor(140 * density);
      var slant = weather === 'storm' ? 0.45 : 0.22;
      for (var i = 0; i < drops; i++) {
        var seed = hash2(i, 17, 99);
        var speed = 620 + seed * 380;
        var rx = ((seed * (w + 200) + t * speed * slant) % (w + 80)) - 40;
        var ry = (hash2(i, 31, 7) * h + t * speed) % (h + 40) - 20;
        var len = 11 + seed * 12;
        line(ctx, rx, ry, rx - len * slant, ry + len,
          withAlpha('#a5c8e8', 0.35 + seed * 0.3), 1.2);
        drawn++;
        if (seed > 0.93) {
          ellipse(ctx, rx, h - 6 - seed * 30, 5, 1.6, withAlpha('#a5c8e8', 0.4));
        }
      }
      if (weather === 'storm') {
        var flashPhase = (t * 0.23) % 1;
        if (flashPhase < 0.03) {
          fillRect(ctx, 0, 0, w, h, withAlpha('#e7f5ff', 0.35 * (1 - flashPhase / 0.03)));
        }
      }
    } else if (weather === 'snow') {
      var flakes = Math.floor(110 * density);
      for (var j = 0; j < flakes; j++) {
        var s2 = hash2(j, 43, 5);
        var fall = 34 + s2 * 55;
        var fx = ((s2 * w + Math.sin(t * 0.9 + j) * 26) % w + w) % w;
        var fy = (hash2(j, 59, 3) * h + t * fall) % (h + 16) - 8;
        circle(ctx, fx, fy, 1.4 + s2 * 2.4, withAlpha('#ffffff', 0.55 + s2 * 0.4));
        drawn++;
      }
    } else if (weather === 'fog') {
      for (var b = 0; b < 6; b++) {
        var by = (b / 6) * h + Math.sin(t * 0.24 + b * 1.7) * 18;
        var bx = ((t * (9 + b * 3) + b * 211) % (w + 420)) - 210;
        ellipse(ctx, bx, by, 230, 42 + b * 5, withAlpha('#cfd8dc', 0.1 + density * 0.09));
        ellipse(ctx, bx + 150, by + 16, 180, 34, withAlpha('#e8eef2', 0.08 + density * 0.07));
        drawn += 2;
      }
    } else if (weather === 'ash' || weather === 'sandstorm') {
      var motes = Math.floor(90 * density);
      var col = weather === 'ash' ? '#9a8f85' : '#d9a441';
      for (var m = 0; m < motes; m++) {
        var s3 = hash2(m, 71, 11);
        var mx = ((s3 * w + t * (weather === 'ash' ? 26 : 190) * (0.5 + s3)) % (w + 30)) - 15;
        var my = (hash2(m, 83, 13) * h + t * (weather === 'ash' ? 22 : 8)) % (h + 20) - 10;
        circle(ctx, mx, my, 1 + s3 * 2.2, withAlpha(col, 0.3 + s3 * 0.4));
        drawn++;
      }
    } else if (weather === 'leaves') {
      var leafColors = ['#5da653', '#e8a87c', '#d9480f', '#94d82d'];
      for (var lf = 0; lf < Math.floor(50 * density); lf++) {
        var s4 = hash2(lf, 97, 19);
        var lx = ((s4 * w + Math.sin(t * 1.3 + lf * 2.2) * 40 + t * 14) % w + w) % w;
        var ly = (hash2(lf, 103, 23) * h + t * (26 + s4 * 30)) % (h + 20) - 10;
        fillRect(ctx, lx, ly, 4.5, 3, withAlpha(leafColors[lf % 4], 0.8));
        drawn++;
      }
    }
    ctxRestore(ctx);
    return drawn;
  }
  R.drawWeather = drawWeather;

  /* ---------------- 夜間光照 ----------------
     先鋪暗色覆蓋,再以 destination-out 挖光源洞 (ctx 支援時),
     否則以 radial gradient 疊暖光。lights 為螢幕像素座標。 */

  function drawLighting(ctx, canvasW, canvasH, lightLevel, lights, weather) {
    if (!ctx) return null;
    var tint = timeTint(lightLevel, weather);
    var w = num(canvasW, 800), h = num(canvasH, 600);
    if (tint.darkness <= 0.02 && !tint.weatherTint) return tint;
    ctxSave(ctx);
    if (tint.darkness > 0.02) {
      var canCut = ctx.createRadialGradient && 'globalCompositeOperation' in ctx;
      if (canCut && arr(lights).length) {
        /* 離屏作法需 document;此處直接在主畫布以 destination-out
           會挖掉地圖,故改用漸層疊加的保守路徑 (見下方)。 */
        canCut = false;
      }
      fillRect(ctx, 0, 0, w, h, tint.overlay);
      var list = arr(lights);
      for (var i = 0; i < list.length; i++) {
        var light = list[i];
        var radius = num(light.radius, 130);
        var flicker = light.flicker ?
          1 + Math.sin(performanceNow() / 90 + i * 2.4) * 0.05 : 1;
        radius *= flicker;
        var warm = str(light.color, '#ffd9a0');
        if (ctx.createRadialGradient) {
          var grad = ctx.createRadialGradient(light.x, light.y, 0,
            light.x, light.y, radius);
          if (grad && grad.addColorStop) {
            grad.addColorStop(0, withAlpha(warm, 0.42 * tint.darkness + 0.12));
            grad.addColorStop(0.55, withAlpha(warm, 0.18 * tint.darkness));
            grad.addColorStop(1, withAlpha(warm, 0));
            ctx.fillStyle = grad;
            ctx.fillRect(light.x - radius, light.y - radius, radius * 2, radius * 2);
          }
        } else {
          circle(ctx, light.x, light.y, radius * 0.6, withAlpha(warm, 0.16));
          circle(ctx, light.x, light.y, radius * 0.35, withAlpha(warm, 0.2));
        }
      }
    }
    if (tint.weatherTint) fillRect(ctx, 0, 0, w, h, tint.weatherTint);
    /* 暈影 */
    var vg = tint.vignette;
    if (ctx.createRadialGradient) {
      var maxR = Math.sqrt(w * w + h * h) / 2;
      var vgrad = ctx.createRadialGradient(w / 2, h / 2, maxR * vg.inner,
        w / 2, h / 2, maxR * vg.outer);
      if (vgrad && vgrad.addColorStop) {
        vgrad.addColorStop(0, withAlpha(vg.color, 0));
        vgrad.addColorStop(1, withAlpha(vg.color, vg.alpha));
        ctx.fillStyle = vgrad;
        ctx.fillRect(0, 0, w, h);
      }
    }
    ctxRestore(ctx);
    return tint;
  }
  R.drawLighting = drawLighting;

  /* ---------------- 名牌 / 血條 ---------------- */

  var STATUS_ICONS = {
    poison: '☠️', burn: '🔥', freeze: '❄️', stun: '💫', slow: '🐌',
    bleed: '🩸', shield: '🛡️', buff_atk: '⚔️', buff_def: '🛡️',
    haste: '💨', regen: '💚', curse: '🌑', bless: '✨', stealth: '👁️',
    root: '🌿', fear: '😱', sleep: '💤', silence: '🤐', reflect: '🪞',
    thorns: '🌵', lifesteal: '🧛', invulnerable: '⭐'
  };
  R.STATUS_ICONS = STATUS_ICONS;
  R.statusIcon = function (id) { return STATUS_ICONS[id] || '•'; };

  function entityHpRatio(e) {
    if (isNum(e.hpRatio)) return clamp01(e.hpRatio);
    if (isNum(e.hp) && isNum(e.maxHp) && e.maxHp > 0) return clamp01(e.hp / e.maxHp);
    return null;
  }

  function drawNameplate(ctx, entity, sx, topY, opts) {
    var o = obj(opts);
    var e = obj(entity);
    var ts = num(o.tileSize, 32);
    var ratio = entityHpRatio(e);
    var showBar = ratio !== null && !e.dead &&
      (o.showHp !== false) && (e.isPlayer || ratio < 1 || e.elite || e.isBoss || o.alwaysHp);
    var name = str(e.name, '');
    var fontSize = clamp(ts * 0.38, 10, 15);
    var barW = clamp(ts * (e.isBoss ? 1.9 : 1.15), 30, 76);
    var y = topY;
    ctxSave(ctx);
    if (name) {
      var label = name;
      if (isNum(e.level)) label += ' Lv.' + e.level;
      if (e.elite) label = '◆ ' + label;
      if (e.isBoss) label = '👑 ' + label;
      var nameColor = e.isPlayer ? '#ffe066' :
        e.team === 'enemy' ? (e.elite || e.isBoss ? '#ffa94d' : '#ff8787') :
        e.team === 'npc' ? '#8ce99a' : '#f1f3f5';
      drawText(ctx, label, sx, y, {
        font: R.font(fontSize, true), align: 'center', baseline: 'bottom',
        color: nameColor, stroke: 'rgba(0,0,0,0.8)',
        strokeWidth: 3
      });
      y += 3;
    }
    if (showBar) {
      var barH = e.isBoss ? 7 : 5;
      var bx = sx - barW / 2;
      roundRect(ctx, bx - 1, y - 1, barW + 2, barH + 2, 2, 'rgba(0,0,0,0.65)');
      roundRect(ctx, bx, y, barW, barH, 2, 'rgba(255,255,255,0.16)');
      if (ratio > 0) {
        var fillColor = e.team === 'enemy' ? R.hpColor(ratio) :
          e.isPlayer ? '#51cf66' : '#4dabf7';
        roundRect(ctx, bx, y, Math.max(2, barW * ratio), barH, 2, fillColor);
        fillRect(ctx, bx, y, Math.max(2, barW * ratio), barH * 0.45,
          'rgba(255,255,255,0.28)');
      }
      if (e.shield > 0 && e.maxHp > 0) {
        var shieldW = clamp(e.shield / e.maxHp, 0, 1) * barW;
        fillRect(ctx, bx, y - 3, shieldW, 2, '#a5d8ff');
      }
      if (e.elite || e.isBoss) {
        strokeRect(ctx, bx - 2, y - 2, barW + 4, barH + 4,
          e.isBoss ? '#ffd43b' : '#ffa94d', 1.5);
      }
      y += barH + 3;
    }
    var effects = arr(e.statusEffects);
    if (effects.length) {
      var icons = effects.slice(0, 6).map(function (fx) {
        return R.statusIcon(typeof fx === 'string' ? fx : fx.id || fx.type);
      }).join('');
      drawText(ctx, icons, sx, y, {
        font: R.font(fontSize), align: 'center', baseline: 'top'
      });
    }
    ctxRestore(ctx);
    return y - topY;
  }
  R.drawNameplate = drawNameplate;

  /* ---------------- 世界場景 ----------------
     view 欄位見契約;tiles 可為二維陣列 [y][x]、一維陣列
     (需 map.w/h) 或 map.tiles/map.grid。
     explored/fov 可為二維布林、Set('x,y')、物件或函式(x,y)。 */

  function tileAt(view, tx, ty) {
    var tiles = view.tiles || (view.map && (view.map.tiles || view.map.grid));
    if (!tiles) return null;
    if (typeof tiles === 'function') return tiles(tx, ty);
    if (Array.isArray(tiles)) {
      if (Array.isArray(tiles[ty])) return tiles[ty][tx];
      var w = mapWidth(view);
      if (w > 0) return tiles[ty * w + tx];
    }
    return null;
  }
  function mapWidth(view) {
    var m = obj(view.map);
    if (isNum(m.w)) return m.w;
    if (isNum(m.width)) return m.width;
    if (isNum(view.mapW)) return view.mapW;
    var tiles = view.tiles;
    if (Array.isArray(tiles) && Array.isArray(tiles[0])) return tiles[0].length;
    return 0;
  }
  function mapHeight(view) {
    var m = obj(view.map);
    if (isNum(m.h)) return m.h;
    if (isNum(m.height)) return m.height;
    if (isNum(view.mapH)) return view.mapH;
    var tiles = view.tiles;
    if (Array.isArray(tiles) && Array.isArray(tiles[0])) return tiles.length;
    return 0;
  }
  R.mapWidth = mapWidth;
  R.mapHeight = mapHeight;
  R.tileAt = tileAt;

  function visibilityAt(source, tx, ty) {
    if (source === undefined || source === null) return null;
    if (typeof source === 'function') return !!source(tx, ty);
    if (typeof Set !== 'undefined' && source instanceof Set) {
      return source.has(tx + ',' + ty) || source.has(tx + ':' + ty);
    }
    if (Array.isArray(source)) {
      if (Array.isArray(source[ty])) return !!source[ty][tx];
      return null;
    }
    if (typeof source === 'object') {
      return !!(source[tx + ',' + ty] || source[tx + ':' + ty]);
    }
    return null;
  }
  R.visibilityAt = visibilityAt;

  var POI_ICONS = {
    quest: '❗', shop: '🛒', inn: '🏨', dungeon: '🕳️', boss: '👑',
    chest: '🧰', portal: '🌀', save: '💾', herb: '🌿', ore: '⛏️',
    fishing: '🎣', camp: '🏕️', shrine: '⛩️', exit: '🚪', trainer: '🎓',
    bank: '🏦', mailbox: '📬', auction: '🔨', stable: '🐴', harbor: '⚓'
  };
  R.POI_ICONS = POI_ICONS;

  function drawPoi(ctx, poi, sx, sy, ts, time) {
    var bob = Math.sin(time * 2.4 + hashStr(poi.id || poi.name || '') * TAU) * ts * 0.06;
    var icon = poi.icon || POI_ICONS[poi.kind || poi.type] || '📍';
    circle(ctx, sx, sy - ts * 0.1, ts * 0.3, 'rgba(0,0,0,0.28)');
    drawText(ctx, icon, sx, sy - ts * 0.28 + bob, {
      font: R.font(ts * 0.62), align: 'center', baseline: 'middle',
      shadow: 'rgba(0,0,0,0.6)'
    });
    if (poi.name) {
      drawText(ctx, poi.name, sx, sy + ts * 0.34, {
        font: R.font(clamp(ts * 0.34, 10, 14), true), align: 'center',
        baseline: 'top', color: '#ffe8cc', stroke: 'rgba(0,0,0,0.8)',
        strokeWidth: 3
      });
    }
  }
  R.drawPoi = drawPoi;

  function drawWorld(ctx, view) {
    if (!ctx) return null;
    var v = obj(view);
    var canvasW = num(v.canvasW, ctx.canvas ? ctx.canvas.width : 800);
    var canvasH = num(v.canvasH, ctx.canvas ? ctx.canvas.height : 600);
    var tileSize = num(v.tileSize, 32);
    var time = num(v.time, 0);
    var camera = cameraFromView({
      camera: v.camera, center: v.center, player: v.player,
      camX: v.camX, camY: v.camY, zoom: v.zoom,
      canvasW: canvasW, canvasH: canvasH, tileSize: tileSize
    });
    var ts = camera.effectiveTile(tileSize);
    var mw = mapWidth(v), mh = mapHeight(v);
    var theme = v.theme || v.biome || (v.map && (v.map.theme || v.map.biome));
    var palette = R.paletteFor(theme);
    var stats = { tiles: 0, entities: 0, telegraphs: 0, projectiles: 0 };

    ctxSave(ctx);
    /* 背景 */
    fillRect(ctx, 0, 0, canvasW, canvasH, str(v.background, shade(palette.grass, -0.35)));

    /* 地磚 */
    var range = camera.visibleTileRange(mw || undefined, mh || undefined,
      canvasW, canvasH, tileSize);
    var lightLevel = v.lightLevel === undefined ? 1 : clamp01(v.lightLevel);
    for (var ty = range.y0; ty <= range.y1; ty++) {
      for (var tx = range.x0; tx <= range.x1; tx++) {
        if (mw && (tx < 0 || tx >= mw)) continue;
        if (mh && (ty < 0 || ty >= mh)) continue;
        var code = tileAt(v, tx, ty);
        if (code === null || code === undefined) continue;
        var explored = visibilityAt(v.explored, tx, ty);
        var inFov = visibilityAt(v.fov, tx, ty);
        var pt = camera.worldToScreen(tx, ty, { canvasW: canvasW, canvasH: canvasH, tileSize: tileSize });
        if (explored === false && inFov !== true) {
          fillRect(ctx, pt.x, pt.y, ts + 1, ts + 1, '#101218');
          stats.tiles++;
          continue;
        }
        drawTile(ctx, code, pt.x, pt.y, ts, hash2(tx, ty, num(v.seed, 0)), {
          time: time, palette: palette, tileX: tx, tileY: ty,
          detected: v.trapDetected !== false, dungeon: !!v.dungeon
        });
        if (inFov === false) {
          fillRect(ctx, pt.x, pt.y, ts + 1, ts + 1, 'rgba(8,10,18,0.55)');
        } else if (explored === true && v.fov && inFov === null) {
          fillRect(ctx, pt.x, pt.y, ts + 1, ts + 1, 'rgba(8,10,18,0.3)');
        }
        if (v.showGrid) {
          strokeRect(ctx, pt.x, pt.y, ts, ts, 'rgba(255,255,255,0.08)', 1);
        }
        stats.tiles++;
      }
    }

    /* 預警圈在實體之下 */
    var aoes = arr(v.aoes || v.telegraphs);
    for (var a = 0; a < aoes.length; a++) {
      drawTelegraph(ctx, aoes[a], camera,
        { canvasW: canvasW, canvasH: canvasH, tileSize: tileSize });
      stats.telegraphs++;
    }

    /* 掉落物 */
    var drops = arr(v.drops || v.loot);
    for (var d = 0; d < drops.length; d++) {
      var drop = drops[d];
      var dp = camera.worldToScreen(drop.x + 0.5, drop.y + 0.5,
        { canvasW: canvasW, canvasH: canvasH, tileSize: tileSize });
      var rc = R.rarityColor(drop.rarity || 'common');
      var glowPulse = 0.5 + 0.5 * Math.sin(time * 3 + d);
      circle(ctx, dp.x, dp.y, ts * 0.34, withAlpha(rc, 0.18 + glowPulse * 0.14));
      drawText(ctx, drop.icon || '✦', dp.x, dp.y - Math.abs(Math.sin(time * 2.5 + d)) * ts * 0.1, {
        font: R.font(ts * 0.5), align: 'center', baseline: 'middle',
        color: rc, shadow: 'rgba(0,0,0,0.7)'
      });
    }

    /* POI */
    var pois = arr(v.pois);
    for (var pi = 0; pi < pois.length; pi++) {
      var poi = pois[pi];
      var pp = camera.worldToScreen(num(poi.x) + 0.5, num(poi.y) + 0.5,
        { canvasW: canvasW, canvasH: canvasH, tileSize: tileSize });
      if (pp.x < -ts * 2 || pp.x > canvasW + ts * 2 ||
          pp.y < -ts * 2 || pp.y > canvasH + ts * 2) continue;
      drawPoi(ctx, poi, pp.x, pp.y, ts, time);
    }

    /* 實體:y 排序 (腳底),NPC 與一般實體合併排序 */
    var entities = arr(v.entities).concat(arr(v.npcs).map(function (n) {
      var copy = {};
      for (var k in n) if (has(n, k)) copy[k] = n[k];
      if (!copy.team) copy.team = 'npc';
      return copy;
    }));
    if (v.player && entities.indexOf(v.player) < 0 &&
        !entities.some(function (e) { return e.isPlayer; })) {
      entities.push(v.player);
    }
    var sorted = entities.slice().sort(function (e1, e2) {
      return num(e1.y) - num(e2.y);
    });
    var lights = [];
    for (var ei = 0; ei < sorted.length; ei++) {
      var e = sorted[ei];
      if (e.hidden || e.invisible && !e.isPlayer) continue;
      var ep = camera.worldToScreen(num(e.x) + 0.5, num(e.y) + 1,
        { canvasW: canvasW, canvasH: canvasH, tileSize: tileSize });
      if (ep.x < -ts * 2 || ep.x > canvasW + ts * 2 ||
          ep.y < -ts * 2 || ep.y > canvasH + ts * 2) continue;
      var size = ts * num(e.scale, 1.05);
      var frame = e.moving ? Math.floor(time * 7 + hashStr(e.id || e.name || '') * 4) : 0;
      var drawn = drawCharacter(ctx, e, ep.x, ep.y, {
        size: size, time: time, frame: frame,
        selected: v.selectedId !== undefined && e.id === v.selectedId,
        flip: e.facing === 'left' || (isNum(e.vx) && e.vx < -0.01)
      });
      var topY = ep.y - (drawn ? drawn.h : size) - 4;
      drawNameplate(ctx, e, ep.x, topY, { tileSize: ts });
      if (e.isPlayer || e.light || e.isBoss) {
        lights.push({
          x: ep.x, y: ep.y - size * 0.5,
          radius: ts * (e.isPlayer ? 4.6 : 3),
          color: e.lightColor || (e.isBoss ? '#ffa94d' : '#ffd9a0'),
          flicker: !!e.light
        });
      }
      stats.entities++;
    }

    /* 場景光源 (營火/火把等,格座標) */
    arr(v.lights).forEach(function (light) {
      var lp = camera.worldToScreen(num(light.x) + 0.5, num(light.y) + 0.5,
        { canvasW: canvasW, canvasH: canvasH, tileSize: tileSize });
      lights.push({
        x: lp.x, y: lp.y, radius: ts * num(light.radius, 3),
        color: light.color || '#ffb35c', flicker: light.flicker !== false
      });
    });

    /* 投射物 */
    var projectiles = arr(v.projectiles);
    for (var pj = 0; pj < projectiles.length; pj++) {
      drawProjectile(ctx, projectiles[pj], camera,
        { canvasW: canvasW, canvasH: canvasH, tileSize: tileSize });
      stats.projectiles++;
    }

    /* 粒子 */
    if (v.particles) {
      drawParticles(ctx, v.particles, camera,
        { canvasW: canvasW, canvasH: canvasH, tileSize: tileSize });
    }

    /* 光照 + 天氣 + 浮動文字 (文字在最上層,不被夜色吃掉) */
    drawLighting(ctx, canvasW, canvasH, lightLevel, lights, v.weather);
    if (v.weather && v.weather !== 'clear') {
      drawWeather(ctx, v.weather, canvasW, canvasH, time, v.weatherIntensity);
    }
    if (v.floatingTexts) {
      drawFloatingTexts(ctx, v.floatingTexts, camera,
        { canvasW: canvasW, canvasH: canvasH, tileSize: tileSize });
    }
    ctxRestore(ctx);
    stats.camera = camera;
    return stats;
  }
  R.drawWorld = drawWorld;

  /* ---------------- 小地圖 ----------------
     drawMinimap(ctx, {map,tiles,player,pois,npcs,enemies,
       explored,size,x,y,theme,viewRadius}) — x/y 為左上角。 */

  function drawMinimap(ctx, opts) {
    if (!ctx) return null;
    var o = obj(opts);
    var size = num(o.size, 160);
    var ox = num(o.x, 0), oy = num(o.y, 0);
    var view = { map: o.map, tiles: o.tiles || (o.map && o.map.tiles), mapW: o.mapW, mapH: o.mapH };
    var mw = mapWidth(view), mh = mapHeight(view);
    if (!mw || !mh) { mw = mw || 1; mh = mh || 1; }
    var cell = Math.min(size / mw, size / mh);
    var mapPxW = cell * mw, mapPxH = cell * mh;
    var startX = ox + (size - mapPxW) / 2;
    var startY = oy + (size - mapPxH) / 2;

    ctxSave(ctx);
    roundRect(ctx, ox - 3, oy - 3, size + 6, size + 6, 8, 'rgba(10,12,18,0.78)');
    roundRect(ctx, ox - 3, oy - 3, size + 6, size + 6, 8,
      'rgba(245,197,66,0.55)', true, 1.5);
    fillRect(ctx, startX, startY, mapPxW, mapPxH, '#14161c');

    for (var ty = 0; ty < mh; ty++) {
      for (var tx = 0; tx < mw; tx++) {
        var explored = visibilityAt(o.explored, tx, ty);
        if (explored === false) continue;
        var code = tileAt(view, tx, ty);
        if (code === null || code === undefined) continue;
        fillRect(ctx, startX + tx * cell, startY + ty * cell,
          Math.ceil(cell), Math.ceil(cell), R.tileColor(code, o.theme));
      }
    }

    function dot(wx, wy, color, r, ring) {
      var px = startX + (num(wx) + 0.5) * cell;
      var py = startY + (num(wy) + 0.5) * cell;
      circle(ctx, px, py, r, color);
      if (ring) circle(ctx, px, py, r + 1.5, ring, true);
      return { x: px, y: py };
    }

    arr(o.pois).forEach(function (poi) {
      if (visibilityAt(o.explored, Math.floor(poi.x), Math.floor(poi.y)) === false &&
          !poi.alwaysShow) return;
      dot(poi.x, poi.y, poi.kind === 'quest' ? '#ffd43b' : '#74c0fc', 3,
        'rgba(0,0,0,0.6)');
    });
    arr(o.npcs).forEach(function (npc) { dot(npc.x, npc.y, '#8ce99a', 2.4); });
    arr(o.enemies).forEach(function (enemy) {
      if (enemy.dead) return;
      dot(enemy.x, enemy.y, enemy.isBoss ? '#e03131' : '#ff8787',
        enemy.isBoss ? 4 : 2.6, enemy.isBoss ? '#ffd43b' : null);
    });
    arr(o.party).forEach(function (member) { dot(member.x, member.y, '#4dabf7', 2.8); });

    if (o.player) {
      var p = dot(o.player.x, o.player.y, '#ffffff', 3.6, '#ffd43b');
      var facing = o.player.facingAngle;
      if (isNum(facing)) {
        line(ctx, p.x, p.y, p.x + Math.cos(facing) * 9,
          p.y + Math.sin(facing) * 9, '#ffd43b', 2);
      }
      if (isNum(o.viewRadius)) {
        circle(ctx, p.x, p.y, o.viewRadius * cell,
          'rgba(255,255,255,0.35)', true);
      }
    }
    if (o.label) {
      drawText(ctx, o.label, ox + size / 2, oy + size + 14, {
        font: R.font(11, true), align: 'center', color: '#e8dcc4',
        shadow: 'rgba(0,0,0,0.8)'
      });
    }
    drawText(ctx, '北', ox + size - 10, oy + 12, {
      font: R.font(10, true), align: 'center', color: '#ffd43b',
      shadow: 'rgba(0,0,0,0.8)'
    });
    ctxRestore(ctx);
    return { x: startX, y: startY, cell: cell, w: mapPxW, h: mapPxH };
  }
  R.drawMinimap = drawMinimap;

  /* 小地圖點擊 → 世界格座標 (配合 drawMinimap 回傳值)。 */
  R.minimapToWorld = function (layout, px, py) {
    if (!layout || !layout.cell) return null;
    return {
      x: Math.floor((px - layout.x) / layout.cell),
      y: Math.floor((py - layout.y) / layout.cell)
    };
  };

  /* ---------------- 世界地圖 ----------------
     zones: [{id,name,x,y,levelRange,biome,discovered,safe}]
     x/y 可為 0..1 正規化或像素 (opts.normalized 判斷,預設自動:
     全部 ≤1 視為正規化)。connections: [[idA,idB],...] 或
     [{from,to}]。回傳節點螢幕位置表供點擊判定。 */

  function drawWorldMap(ctx, opts) {
    if (!ctx) return null;
    var o = obj(opts);
    var w = num(o.w, 720), h = num(o.h, 480);
    var ox = num(o.x, 0), oy = num(o.y, 0);
    var zones = arr(o.zones);
    var discovered = o.discovered;
    var normalized = o.normalized;
    if (normalized === undefined) {
      normalized = zones.every(function (z) {
        return Math.abs(num(z.x)) <= 1.5 && Math.abs(num(z.y)) <= 1.5;
      });
    }
    var pad = num(o.padding, 56);
    function zonePos(z) {
      if (normalized) {
        return { x: ox + pad + num(z.x) * (w - pad * 2),
                 y: oy + pad + num(z.y) * (h - pad * 2) };
      }
      return { x: ox + num(z.x), y: oy + num(z.y) };
    }
    function isDiscovered(z) {
      if (z.discovered !== undefined) return !!z.discovered;
      if (discovered) {
        if (typeof Set !== 'undefined' && discovered instanceof Set) {
          return discovered.has(z.id);
        }
        if (Array.isArray(discovered)) return discovered.indexOf(z.id) >= 0;
        if (typeof discovered === 'object') return !!discovered[z.id];
      }
      return z.id === o.currentZone;
    }

    ctxSave(ctx);
    /* 羊皮紙底 */
    roundRect(ctx, ox, oy, w, h, 12, '#e8dcc4');
    roundRect(ctx, ox, oy, w, h, 12, '#8a6d3b', true, 2.5);
    roundRect(ctx, ox + 8, oy + 8, w - 16, h - 16, 9, null, true, 0);
    strokeRect(ctx, ox + 10, oy + 10, w - 20, h - 20, 'rgba(138,109,59,0.5)', 1);
    for (var i = 0; i < 90; i++) {
      var sx = ox + hash2(i, 7, 31) * w, sy = oy + hash2(i, 13, 37) * h;
      fillRect(ctx, sx, sy, 2, 2, 'rgba(160,130,80,0.18)');
    }
    drawText(ctx, o.title || '世界地圖', ox + w / 2, oy + 30, {
      font: R.font(20, true), align: 'center', color: '#5c4423'
    });

    var positions = {};
    zones.forEach(function (z) { positions[z.id] = zonePos(z); });

    /* 連線 */
    arr(o.connections).forEach(function (conn) {
      var aId, bId;
      if (Array.isArray(conn)) { aId = conn[0]; bId = conn[1]; }
      else { aId = conn.from || conn.a; bId = conn.to || conn.b; }
      var pa = positions[aId], pb = positions[bId];
      if (!pa || !pb) return;
      var za = zones.filter(function (z) { return z.id === aId; })[0];
      var zb = zones.filter(function (z) { return z.id === bId; })[0];
      var known = za && zb && isDiscovered(za) && isDiscovered(zb);
      if (ctx.setLineDash) ctx.setLineDash(known ? [] : [5, 5]);
      line(ctx, pa.x, pa.y, pb.x, pb.y,
        known ? 'rgba(92,68,35,0.75)' : 'rgba(92,68,35,0.3)', known ? 2.4 : 1.6);
      if (ctx.setLineDash) ctx.setLineDash([]);
    });

    /* 節點 */
    var nodes = {};
    zones.forEach(function (z) {
      var p = positions[z.id];
      var known = isDiscovered(z);
      var isCurrent = z.id === o.currentZone;
      var isHover = z.id === o.hoverId;
      var pal = R.paletteFor(z.biome || z.theme);
      var r = isCurrent ? 15 : isHover ? 13 : 11;
      nodes[z.id] = { x: p.x, y: p.y, r: r + 4, zone: z };
      if (isCurrent) {
        var pulse = 0.5 + 0.5 * Math.sin(num(o.time, 0) * 3.5);
        circle(ctx, p.x, p.y, r + 5 + pulse * 4, withAlpha('#e03131', 0.22));
      }
      circle(ctx, p.x, p.y, r, known ? pal.grass : '#b8ab8f');
      circle(ctx, p.x, p.y, r, isCurrent ? '#e03131' : '#5c4423', true);
      ctx.lineWidth = isCurrent ? 2.6 : 1.6;
      if (ctx.stroke) { /* 上一 circle 已描邊,此處僅調整線寬語意 */ }
      drawText(ctx, known ? (z.icon || (z.safe ? '🏠' : '⚔️')) : '？',
        p.x, p.y, {
          font: R.font(r * 1.05), align: 'center', baseline: 'middle',
          color: '#5c4423'
        });
      var label = known ? str(z.name, z.id) : '未探索';
      drawText(ctx, label, p.x, p.y + r + 13, {
        font: R.font(12.5, isCurrent || isHover), align: 'center',
        color: isCurrent ? '#a61e1e' : '#4a3a20',
        shadow: 'rgba(232,220,196,0.9)'
      });
      if (known && Array.isArray(z.levelRange)) {
        drawText(ctx, 'Lv.' + z.levelRange[0] + '–' + z.levelRange[1],
          p.x, p.y + r + 27, {
            font: R.font(10.5), align: 'center', color: '#7a6238'
          });
      }
      if (isCurrent) {
        drawText(ctx, '▼ 你在這裡', p.x, p.y - r - 8, {
          font: R.font(11.5, true), align: 'center', color: '#a61e1e'
        });
      }
    });

    /* 圖例 */
    var legend = [['🏠', '安全區'], ['⚔️', '野外'], ['？', '未探索']];
    legend.forEach(function (item, idx) {
      drawText(ctx, item[0] + ' ' + item[1], ox + 24 + idx * 92, oy + h - 18, {
        font: R.font(11.5), color: '#5c4423'
      });
    });
    ctxRestore(ctx);
    return { nodes: nodes, positions: positions };
  }
  R.drawWorldMap = drawWorldMap;

  R.worldMapHit = function (layout, px, py) {
    if (!layout || !layout.nodes) return null;
    for (var id in layout.nodes) {
      var n = layout.nodes[id];
      var dx = px - n.x, dy = py - n.y;
      if (dx * dx + dy * dy <= n.r * n.r) return id;
    }
    return null;
  };

  /* ---------------- HUD 輔助 ---------------- */

  /* drawBar(ctx,x,y,w,h,ratio,colors,label)
     colors: {bg,fill,fill2,border,text} 或單一填色字串。 */
  function drawBar(ctx, x, y, w, h, ratio, colors, label) {
    if (!ctx) return;
    var c = typeof colors === 'string' ? { fill: colors } : obj(colors);
    var r = clamp01(ratio);
    ctxSave(ctx);
    roundRect(ctx, x - 1.5, y - 1.5, w + 3, h + 3, Math.min(5, h / 2),
      c.border || 'rgba(0,0,0,0.7)');
    roundRect(ctx, x, y, w, h, Math.min(4, h / 2), c.bg || 'rgba(255,255,255,0.14)');
    if (r > 0) {
      var fillW = Math.max(h * 0.6, w * r);
      if (ctx.createLinearGradient && c.fill2) {
        var grad = ctx.createLinearGradient(x, y, x, y + h);
        if (grad && grad.addColorStop) {
          grad.addColorStop(0, c.fill2);
          grad.addColorStop(1, c.fill || '#51cf66');
          roundRect(ctx, x, y, fillW, h, Math.min(4, h / 2), grad);
        } else {
          roundRect(ctx, x, y, fillW, h, Math.min(4, h / 2), c.fill || '#51cf66');
        }
      } else {
        roundRect(ctx, x, y, fillW, h, Math.min(4, h / 2), c.fill || '#51cf66');
      }
      fillRect(ctx, x + 2, y + 1.5, Math.max(0, fillW - 4), h * 0.36,
        'rgba(255,255,255,0.3)');
      /* 分段刻度 */
      if (c.segments) {
        for (var i = 1; i < c.segments; i++) {
          line(ctx, x + w * i / c.segments, y + 1, x + w * i / c.segments, y + h - 1,
            'rgba(0,0,0,0.45)', 1.5);
        }
      }
    }
    if (label) {
      drawText(ctx, label, x + w / 2, y + h / 2, {
        font: R.font(Math.max(10, h * 0.72), true), align: 'center',
        baseline: 'middle', color: c.text || '#ffffff',
        stroke: 'rgba(0,0,0,0.65)', strokeWidth: 3
      });
    }
    ctxRestore(ctx);
  }
  R.drawBar = drawBar;

  /* 經驗/生命/魔力條便利包裝 */
  R.drawHpBar = function (ctx, x, y, w, h, hp, maxHp) {
    var ratio = maxHp > 0 ? clamp01(hp / maxHp) : 0;
    drawBar(ctx, x, y, w, h, ratio,
      { fill: R.hpColor(ratio), fill2: shade(R.hpColor(ratio), 0.3), segments: 10 },
      Math.ceil(Math.max(0, hp)) + ' / ' + Math.ceil(maxHp));
  };
  R.drawMpBar = function (ctx, x, y, w, h, mp, maxMp) {
    var ratio = maxMp > 0 ? clamp01(mp / maxMp) : 0;
    drawBar(ctx, x, y, w, h, ratio,
      { fill: '#3a9bc2', fill2: '#74c0fc', segments: 10 },
      Math.floor(Math.max(0, mp)) + ' / ' + Math.floor(maxMp));
  };
  R.drawXpBar = function (ctx, x, y, w, h, xp, xpNext, level) {
    var ratio = xpNext > 0 ? clamp01(xp / xpNext) : 0;
    drawBar(ctx, x, y, w, h, ratio,
      { fill: '#9775fa', fill2: '#d0bfff' },
      'Lv.' + num(level, 1) + '  經驗 ' + Math.floor(xp) + ' / ' + Math.floor(xpNext));
  };

  /* 技能圖示 + 冷卻遮罩。skill: {icon,name,cooldown,cooldownMax,
     cost,affordable,hotkey,ready} */
  function drawCooldownIcon(ctx, skill, x, y, size) {
    if (!ctx) return;
    var sk = obj(skill);
    var s = num(size, 48);
    var cdFrac = sk.cooldownMax > 0 ? clamp01(num(sk.cooldown) / sk.cooldownMax) : 0;
    var ready = cdFrac <= 0;
    ctxSave(ctx);
    roundRect(ctx, x, y, s, s, 7, ready ? 'rgba(30,34,44,0.92)' : 'rgba(18,20,26,0.92)');
    roundRect(ctx, x, y, s, s, 7,
      sk.affordable === false ? '#e03131' : ready ? '#f5c542' : '#5c677d', true, 2);
    drawText(ctx, sk.icon || '✦', x + s / 2, y + s / 2, {
      font: R.font(s * 0.52), align: 'center', baseline: 'middle',
      alpha: ready ? 1 : 0.45
    });
    if (!ready && ctx.beginPath) {
      /* 扇形冷卻遮罩 */
      ctx.beginPath();
      ctx.moveTo(x + s / 2, y + s / 2);
      ctx.arc(x + s / 2, y + s / 2, s * 0.72, -Math.PI / 2,
        -Math.PI / 2 + cdFrac * TAU);
      if (ctx.closePath) ctx.closePath();
      ctx.fillStyle = 'rgba(5,8,14,0.62)';
      if (ctx.fill) ctx.fill();
      var remain = num(sk.cooldown);
      drawText(ctx, remain >= 10 ? String(Math.ceil(remain)) : remain.toFixed(1),
        x + s / 2, y + s / 2, {
          font: R.font(s * 0.36, true), align: 'center', baseline: 'middle',
          color: '#ffffff', stroke: 'rgba(0,0,0,0.8)', strokeWidth: 3
        });
    }
    if (sk.hotkey) {
      roundRect(ctx, x + 2, y + 2, 15, 15, 4, 'rgba(0,0,0,0.65)');
      drawText(ctx, sk.hotkey, x + 9.5, y + 10, {
        font: R.font(10.5, true), align: 'center', baseline: 'middle',
        color: '#ffe8cc'
      });
    }
    if (isNum(sk.cost) && sk.cost > 0) {
      drawText(ctx, String(sk.cost), x + s - 4, y + s - 5, {
        font: R.font(11, true), align: 'right', baseline: 'bottom',
        color: sk.affordable === false ? '#ff8787' : '#74c0fc',
        stroke: 'rgba(0,0,0,0.8)', strokeWidth: 3
      });
    }
    if (isNum(sk.charges) && sk.charges > 1) {
      drawText(ctx, '×' + sk.charges, x + 4, y + s - 5, {
        font: R.font(11, true), baseline: 'bottom', color: '#ffffff',
        stroke: 'rgba(0,0,0,0.8)', strokeWidth: 3
      });
    }
    ctxRestore(ctx);
  }
  R.drawCooldownIcon = drawCooldownIcon;

  /* 增益/減益圖示列。statusEffects: [{id,remaining,duration,stacks}] */
  function drawBuffIcons(ctx, statusEffects, x, y, opts) {
    if (!ctx) return 0;
    var o = obj(opts);
    var size = num(o.size, 30);
    var gap = num(o.gap, 5);
    var effects = arr(statusEffects);
    var drawn = 0;
    ctxSave(ctx);
    effects.forEach(function (fx, i) {
      var effect = typeof fx === 'string' ? { id: fx } : obj(fx);
      var bx = x + i * (size + gap);
      var harmful = effect.harmful || ['poison', 'burn', 'freeze', 'stun',
        'slow', 'bleed', 'curse', 'root', 'fear', 'sleep', 'silence']
        .indexOf(effect.id) >= 0;
      roundRect(ctx, bx, y, size, size, 6, 'rgba(16,18,24,0.88)');
      roundRect(ctx, bx, y, size, size, 6,
        harmful ? '#e03131' : '#51cf66', true, 1.6);
      drawText(ctx, R.statusIcon(effect.id), bx + size / 2, y + size / 2, {
        font: R.font(size * 0.55), align: 'center', baseline: 'middle'
      });
      if (isNum(effect.remaining) && isNum(effect.duration) && effect.duration > 0) {
        var frac = clamp01(effect.remaining / effect.duration);
        fillRect(ctx, bx + 2, y + size - 5, (size - 4) * frac, 3,
          harmful ? '#ff8787' : '#69db7c');
        if (effect.remaining < 5) {
          drawText(ctx, effect.remaining.toFixed(0), bx + size / 2, y + size / 2, {
            font: R.font(11, true), align: 'center', baseline: 'middle',
            color: '#ffffff', stroke: 'rgba(0,0,0,0.85)', strokeWidth: 3
          });
        }
      }
      if (isNum(effect.stacks) && effect.stacks > 1) {
        drawText(ctx, String(effect.stacks), bx + size - 3, y + 9, {
          font: R.font(11, true), align: 'right', color: '#ffd43b',
          stroke: 'rgba(0,0,0,0.85)', strokeWidth: 3
        });
      }
      drawn++;
    });
    ctxRestore(ctx);
    return drawn;
  }
  R.drawBuffIcons = drawBuffIcons;

  /* 首領血條 (畫面頂部置中)。boss: {name,hp,maxHp,phase,phases} */
  function drawBossBar(ctx, boss, canvasW, opts) {
    if (!ctx || !boss) return;
    var o = obj(opts);
    var w = Math.min(num(o.width, 560), num(canvasW, 800) - 80);
    var x = (num(canvasW, 800) - w) / 2;
    var y = num(o.y, 26);
    var ratio = entityHpRatio(boss);
    if (ratio === null) ratio = 1;
    ctxSave(ctx);
    drawText(ctx, '👑 ' + str(boss.name, '首領'), num(canvasW, 800) / 2, y - 4, {
      font: R.font(17, true), align: 'center', baseline: 'bottom',
      color: '#ffd43b', stroke: 'rgba(0,0,0,0.85)', strokeWidth: 4
    });
    var phases = Math.max(1, Math.floor(num(boss.phases, 1)));
    drawBar(ctx, x, y, w, 16, ratio, {
      fill: gradientColor([[0, '#e03131'], [0.5, '#f08c00'], [1, '#c2255c']], ratio),
      fill2: '#ffa94d', segments: phases > 1 ? phases : 0,
      border: 'rgba(60,10,10,0.9)'
    }, Math.ceil(Math.max(0, num(boss.hp))) + ' / ' + Math.ceil(num(boss.maxHp)) +
      (phases > 1 ? '　第 ' + num(boss.phase, 1) + ' 階段' : ''));
    /* 階段刻度菱形 */
    for (var i = 1; i < phases; i++) {
      var mx = x + w * i / phases;
      poly(ctx, [[mx, y - 3], [mx + 5, y + 8], [mx, y + 19], [mx - 5, y + 8]],
        '#ffd43b');
    }
    ctxRestore(ctx);
  }
  R.drawBossBar = drawBossBar;

  /* 任務追蹤面板。lines: [{title,objectives:[{text,done,progress}]}]
     或字串陣列。回傳面板高度。 */
  function drawQuestTracker(ctx, lines, x, y, opts) {
    if (!ctx) return 0;
    var o = obj(opts);
    var width = num(o.width, 248);
    var quests = arr(lines).map(function (line) {
      if (typeof line === 'string') return { title: line, objectives: [] };
      return obj(line);
    });
    if (!quests.length) return 0;
    var lineH = 19, titleH = 23;
    var height = 12;
    quests.forEach(function (q) {
      height += titleH + arr(q.objectives).length * lineH + 6;
    });
    ctxSave(ctx);
    roundRect(ctx, x, y, width, height, 9, 'rgba(12,14,20,0.72)');
    roundRect(ctx, x, y, width, height, 9, 'rgba(245,197,66,0.4)', true, 1.2);
    var cy = y + 8;
    quests.forEach(function (q) {
      drawText(ctx, '📜 ' + str(q.title, '任務'), x + 12, cy + titleH - 6, {
        font: R.font(14, true), color: '#ffd43b'
      });
      cy += titleH;
      arr(q.objectives).forEach(function (objective) {
        var ob = typeof objective === 'string' ? { text: objective } : obj(objective);
        var done = !!ob.done;
        var text = (done ? '☑ ' : '☐ ') + str(ob.text, '');
        if (isNum(ob.current) && isNum(ob.target)) {
          text += ' (' + ob.current + '/' + ob.target + ')';
        }
        drawText(ctx, text, x + 18, cy + lineH - 5, {
          font: R.font(12.5), color: done ? '#8ce99a' : '#e9ecef'
        });
        if (done) {
          var tw = measureTextCached(ctx, text, R.font(12.5));
          line(ctx, x + 18, cy + lineH - 9, x + 18 + tw, cy + lineH - 9,
            'rgba(140,233,154,0.7)', 1.2);
        }
        cy += lineH;
      });
      cy += 6;
    });
    ctxRestore(ctx);
    return height;
  }
  R.drawQuestTracker = drawQuestTracker;

  /* 羅盤:angle 為面向角度 (弧度,0=東,-PI/2=北)。 */
  function drawCompass(ctx, angle, opts) {
    if (!ctx) return;
    var o = obj(opts);
    var cx = num(o.x, 70), cy = num(o.y, 70), r = num(o.radius, 34);
    var heading = num(angle, -Math.PI / 2);
    ctxSave(ctx);
    circle(ctx, cx, cy, r, 'rgba(12,14,20,0.72)');
    circle(ctx, cx, cy, r, 'rgba(245,197,66,0.55)', true);
    var dirs = [['北', -Math.PI / 2, '#e03131'], ['東', 0, '#e9ecef'],
      ['南', Math.PI / 2, '#e9ecef'], ['西', Math.PI, '#e9ecef']];
    dirs.forEach(function (d) {
      var px = cx + Math.cos(d[1]) * (r - 11);
      var py = cy + Math.sin(d[1]) * (r - 11);
      drawText(ctx, d[0], px, py, {
        font: R.font(12, true), align: 'center', baseline: 'middle',
        color: d[2]
      });
    });
    for (var i = 0; i < 12; i++) {
      var a = i * TAU / 12;
      line(ctx, cx + Math.cos(a) * (r - 4), cy + Math.sin(a) * (r - 4),
        cx + Math.cos(a) * (r - 1), cy + Math.sin(a) * (r - 1),
        'rgba(255,255,255,0.45)', 1.2);
    }
    /* 指針 */
    poly(ctx, [
      [cx + Math.cos(heading) * (r - 6), cy + Math.sin(heading) * (r - 6)],
      [cx + Math.cos(heading + 2.75) * 9, cy + Math.sin(heading + 2.75) * 9],
      [cx + Math.cos(heading - 2.75) * 9, cy + Math.sin(heading - 2.75) * 9]
    ], '#ffd43b');
    circle(ctx, cx, cy, 3.4, '#f1f3f5');
    ctxRestore(ctx);
  }
  R.drawCompass = drawCompass;

  /* 目標框 (選取敵人資訊小卡) */
  function drawTargetFrame(ctx, target, x, y, opts) {
    if (!ctx || !target) return 0;
    var o = obj(opts);
    var w = num(o.width, 220);
    ctxSave(ctx);
    roundRect(ctx, x, y, w, 64, 9, 'rgba(12,14,20,0.82)');
    roundRect(ctx, x, y, w, 64, 9,
      target.isBoss ? '#ffd43b' : target.elite ? '#ffa94d' : 'rgba(255,255,255,0.3)',
      true, 1.6);
    drawCharacter(ctx, target, x + 30, y + 56, { size: 44, shadow: false });
    var label = str(target.name, '目標');
    if (isNum(target.level)) label += ' Lv.' + target.level;
    drawText(ctx, label, x + 60, y + 20, {
      font: R.font(14, true), color: '#f1f3f5'
    });
    var ratio = entityHpRatio(target);
    if (ratio !== null) {
      drawBar(ctx, x + 60, y + 28, w - 74, 12, ratio,
        { fill: R.hpColor(ratio), fill2: shade(R.hpColor(ratio), 0.3) },
        Math.ceil(Math.max(0, num(target.hp))) + '/' + Math.ceil(num(target.maxHp)));
    }
    if (arr(target.statusEffects).length) {
      drawBuffIcons(ctx, target.statusEffects, x + 60, y + 44, { size: 16, gap: 3 });
    }
    ctxRestore(ctx);
    return 64;
  }
  R.drawTargetFrame = drawTargetFrame;

  /* 互動提示 (靠近 NPC/物件時) */
  function drawInteractPrompt(ctx, text, sx, sy, key) {
    if (!ctx) return;
    var label = str(text, '互動');
    var keyLabel = str(key, 'E');
    var font = R.font(13, true);
    var tw = measureTextCached(ctx, label, font) + 46;
    var x = sx - tw / 2, y = sy - 34;
    ctxSave(ctx);
    roundRect(ctx, x, y, tw, 26, 8, 'rgba(12,14,20,0.85)');
    roundRect(ctx, x, y, tw, 26, 8, 'rgba(245,197,66,0.6)', true, 1.2);
    roundRect(ctx, x + 5, y + 4, 20, 18, 5, '#f5c542');
    drawText(ctx, keyLabel, x + 15, y + 14, {
      font: R.font(12, true), align: 'center', baseline: 'middle',
      color: '#3a2b00'
    });
    drawText(ctx, label, x + 31, y + 14, {
      font: font, baseline: 'middle', color: '#f1f3f5'
    });
    poly(ctx, [[sx - 6, y + 26], [sx + 6, y + 26], [sx, y + 33]],
      'rgba(12,14,20,0.85)');
    ctxRestore(ctx);
  }
  R.drawInteractPrompt = drawInteractPrompt;

  /* ---------------- 動畫器 / 補間 ---------------- */

  function createAnimator(frames, fps, opts) {
    var o = obj(opts);
    var count = Array.isArray(frames) ? frames.length :
      Math.max(1, Math.floor(num(frames, 2)));
    var anim = {
      frames: Array.isArray(frames) ? frames.slice() : null,
      frameCount: count,
      fps: Math.max(0.1, num(fps, 8)),
      time: num(o.startAt, 0),
      loop: o.loop !== false,
      playing: o.playing !== false,
      finished: false,
      onFinish: typeof o.onFinish === 'function' ? o.onFinish : null
    };
    anim.update = function (dt) {
      if (!anim.playing || anim.finished) return anim.frame();
      anim.time += Math.max(0, num(dt, 0));
      var total = anim.frameCount / anim.fps;
      if (!anim.loop && anim.time >= total) {
        anim.time = total;
        anim.finished = true;
        anim.playing = false;
        if (anim.onFinish) anim.onFinish(anim);
      }
      return anim.frame();
    };
    anim.frame = function () {
      var idx = Math.floor(anim.time * anim.fps);
      if (anim.loop) idx = ((idx % anim.frameCount) + anim.frameCount) % anim.frameCount;
      else idx = clamp(idx, 0, anim.frameCount - 1);
      return idx;
    };
    anim.current = function () {
      var idx = anim.frame();
      return anim.frames ? anim.frames[idx] : idx;
    };
    anim.progress = function () {
      var total = anim.frameCount / anim.fps;
      return total > 0 ? clamp01((anim.time % total) / total) : 0;
    };
    anim.reset = function () {
      anim.time = 0; anim.finished = false; anim.playing = true;
      return anim;
    };
    anim.pause = function () { anim.playing = false; return anim; };
    anim.resume = function () { anim.playing = true; return anim; };
    return anim;
  }
  R.createAnimator = createAnimator;

  /* 補間系統:createTweens() → add({from,to,duration,ease,onUpdate,
     onComplete,delay,repeat,yoyo}) ;update(dt) 推進全部。 */
  function createTweens() {
    var tweens = { list: [], time: 0 };
    tweens.add = function (spec) {
      var o = obj(spec);
      var tween = {
        from: num(o.from, 0), to: num(o.to, 1),
        duration: Math.max(0.01, num(o.duration, 0.5)),
        delay: Math.max(0, num(o.delay, 0)),
        ease: typeof o.ease === 'function' ? o.ease :
          (EASE[o.ease] || EASE.quadOut),
        onUpdate: typeof o.onUpdate === 'function' ? o.onUpdate : null,
        onComplete: typeof o.onComplete === 'function' ? o.onComplete : null,
        repeat: Math.floor(num(o.repeat, 0)),
        yoyo: !!o.yoyo,
        elapsed: 0, done: false, value: num(o.from, 0),
        tag: o.tag || null
      };
      tweens.list.push(tween);
      return tween;
    };
    tweens.update = function (dt) {
      var step = clamp(num(dt, 0), 0, 0.1);
      tweens.time += step;
      var alive = [];
      tweens.list.forEach(function (tw) {
        if (tw.done) return;
        tw.elapsed += step;
        var t = tw.elapsed - tw.delay;
        if (t < 0) { alive.push(tw); return; }
        var frac = clamp01(t / tw.duration);
        var eased = tw.ease(frac);
        tw.value = lerp(tw.from, tw.to, eased);
        if (tw.onUpdate) tw.onUpdate(tw.value, frac, tw);
        if (frac >= 1) {
          if (tw.repeat > 0 || tw.repeat === -1) {
            if (tw.repeat > 0) tw.repeat--;
            tw.elapsed = tw.delay;
            if (tw.yoyo) { var tmp = tw.from; tw.from = tw.to; tw.to = tmp; }
            alive.push(tw);
          } else {
            tw.done = true;
            if (tw.onComplete) tw.onComplete(tw);
          }
        } else {
          alive.push(tw);
        }
      });
      tweens.list = alive;
      return alive.length;
    };
    tweens.clear = function (tag) {
      if (!tag) { tweens.list = []; return; }
      tweens.list = tweens.list.filter(function (tw) { return tw.tag !== tag; });
    };
    tweens.count = function () { return tweens.list.length; };
    return tweens;
  }
  R.createTweens = createTweens;

  /* 物件屬性補間便利函式 (數字欄位)。 */
  R.tweenObject = function (tweens, target, props, duration, easeName, onComplete) {
    if (!tweens || !target) return null;
    var starts = {};
    for (var k in props) if (has(props, k)) starts[k] = num(target[k]);
    return tweens.add({
      from: 0, to: 1, duration: duration, ease: easeName,
      onUpdate: function (v) {
        for (var key in props) {
          if (has(props, key)) target[key] = lerp(starts[key], props[key], v);
        }
      },
      onComplete: onComplete
    });
  };

  /* ---------------- 雜項繪圖 ---------------- */

  /* 血條/名牌以外的地面指示:移動目標標記 */
  R.drawMoveMarker = function (ctx, sx, sy, time, color) {
    if (!ctx) return;
    var t = num(time, 0);
    var frac = (t * 1.6) % 1;
    ctxSave(ctx);
    if (ctx.beginPath && ctx.stroke) {
      ctx.beginPath();
      if (ctx.ellipse) ctx.ellipse(sx, sy, 6 + frac * 16, 3 + frac * 7, 0, 0, TAU);
      else ctx.arc(sx, sy, 6 + frac * 16, 0, TAU);
      ctx.strokeStyle = withAlpha(color || '#51cf66', 0.85 * (1 - frac));
      ctx.lineWidth = 2.4;
      ctx.stroke();
    }
    circle(ctx, sx, sy, 3, color || '#51cf66');
    ctxRestore(ctx);
  };

  /* 施法條 */
  R.drawCastBar = function (ctx, cast, canvasW, canvasH) {
    if (!ctx || !cast) return;
    var w = Math.min(340, num(canvasW, 800) - 120);
    var x = (num(canvasW, 800) - w) / 2;
    var y = num(canvasH, 600) - 118;
    var frac = cast.duration > 0 ? clamp01(num(cast.elapsed) / cast.duration) : 0;
    drawBar(ctx, x, y, w, 15, cast.channel ? 1 - frac : frac, {
      fill: cast.interruptible === false ? '#868e96' : '#f5c542',
      fill2: '#ffe066', border: 'rgba(0,0,0,0.85)'
    }, (cast.icon ? cast.icon + ' ' : '') + str(cast.name, '施法中'));
  };

  /* 畫面邊緣受傷紅暈 / 低血警告 */
  R.drawDamageVignette = function (ctx, canvasW, canvasH, intensity, time) {
    if (!ctx) return;
    var w = num(canvasW, 800), h = num(canvasH, 600);
    var pulse = 0.75 + 0.25 * Math.sin(num(time, 0) * 6);
    var alpha = clamp01(num(intensity, 0.5)) * pulse;
    if (ctx.createRadialGradient) {
      var maxR = Math.sqrt(w * w + h * h) / 2;
      var grad = ctx.createRadialGradient(w / 2, h / 2, maxR * 0.45,
        w / 2, h / 2, maxR);
      if (grad && grad.addColorStop) {
        grad.addColorStop(0, 'rgba(224,49,49,0)');
        grad.addColorStop(1, withAlpha('#e03131', alpha * 0.55));
        ctxSave(ctx);
        ctx.fillStyle = grad;
        ctx.fillRect(0, 0, w, h);
        ctxRestore(ctx);
        return;
      }
    }
    strokeRect(ctx, 2, 2, w - 4, h - 4, withAlpha('#e03131', alpha * 0.6), 6);
  };

  /* 區域名稱橫幅 (進入新區域) */
  R.drawZoneBanner = function (ctx, name, subtitle, canvasW, progress) {
    if (!ctx) return;
    var p = clamp01(progress === undefined ? 0.5 : progress);
    var alpha = p < 0.15 ? p / 0.15 : p > 0.8 ? (1 - p) / 0.2 : 1;
    var w = num(canvasW, 800);
    ctxSave(ctx);
    setAlpha(ctx, alpha);
    var bannerW = Math.min(520, w - 80);
    var x = (w - bannerW) / 2, y = 86;
    roundRect(ctx, x, y, bannerW, subtitle ? 78 : 58, 10, 'rgba(12,14,20,0.62)');
    line(ctx, x + 30, y + 12, x + bannerW - 30, y + 12, '#f5c542', 1.6);
    drawText(ctx, str(name, ''), w / 2, y + 40, {
      font: R.font(26, true), align: 'center', color: '#ffe8cc',
      shadow: 'rgba(0,0,0,0.8)'
    });
    if (subtitle) {
      drawText(ctx, subtitle, w / 2, y + 64, {
        font: R.font(13.5), align: 'center', color: '#ced4da'
      });
    }
    line(ctx, x + 30, y + (subtitle ? 70 : 50), x + bannerW - 30,
      y + (subtitle ? 70 : 50), '#f5c542', 1.6);
    ctxRestore(ctx);
  };

  /* 對話框 (NPC 對話,canvas 版) */
  R.drawDialogueBox = function (ctx, dialogue, canvasW, canvasH) {
    if (!ctx || !dialogue) return 0;
    var w = Math.min(680, num(canvasW, 800) - 48);
    var h = 118;
    var x = (num(canvasW, 800) - w) / 2;
    var y = num(canvasH, 600) - h - 22;
    ctxSave(ctx);
    roundRect(ctx, x, y, w, h, 12, 'rgba(14,16,24,0.92)');
    roundRect(ctx, x, y, w, h, 12, 'rgba(245,197,66,0.55)', true, 1.6);
    if (dialogue.speaker) {
      drawCharacter(ctx, dialogue.speakerEntity || { name: dialogue.speaker, team: 'npc' },
        x + 46, y + h - 14, { size: 74, shadow: false });
      drawText(ctx, dialogue.speaker, x + 92, y + 28, {
        font: R.font(16, true), color: '#ffd43b'
      });
    }
    var textX = dialogue.speaker ? x + 92 : x + 22;
    var maxW = w - (textX - x) - 22;
    var lines = wrapText(ctx, str(dialogue.text, ''), maxW, R.font(15));
    lines.slice(0, 3).forEach(function (lineText, i) {
      drawText(ctx, lineText, textX, y + 54 + i * 22, {
        font: R.font(15), color: '#f1f3f5'
      });
    });
    drawText(ctx, '▼ 繼續', x + w - 18, y + h - 14, {
      font: R.font(12, true), align: 'right', color: '#ffe8cc'
    });
    ctxRestore(ctx);
    return h;
  };

  /* 中文友善斷行:逐字量測。 */
  function wrapText(ctx, text, maxWidth, font) {
    var s = String(text == null ? '' : text);
    var lines = [];
    var current = '';
    for (var i = 0; i < s.length; i++) {
      var ch = s.charAt(i);
      if (ch === '\n') { lines.push(current); current = ''; continue; }
      if (current && measureTextCached(ctx, current + ch, font) > maxWidth) {
        lines.push(current);
        current = ch;
      } else {
        current += ch;
      }
    }
    if (current || !lines.length) lines.push(current);
    return lines;
  }
  R.wrapText = wrapText;

  /* 物品圖示格 (背包/商店) */
  R.drawItemSlot = function (ctx, item, x, y, size, opts) {
    if (!ctx) return;
    var o = obj(opts);
    var s = num(size, 48);
    ctxSave(ctx);
    roundRect(ctx, x, y, s, s, 7, o.selected ? 'rgba(60,50,20,0.95)' : 'rgba(22,25,33,0.92)');
    if (item) {
      var rc = R.rarityColor(item.rarity || 'common');
      roundRect(ctx, x, y, s, s, 7, rc, true, o.selected ? 2.6 : 1.8);
      var spriteId = resolveSpriteId(item.spriteId || item.iconId || item.kind);
      if (spriteId) {
        drawSprite(ctx, spriteId, x + s / 2, y + s * 0.92,
          { scale: s / 14, anchor: 'bottom' });
      } else {
        drawText(ctx, item.icon || '✦', x + s / 2, y + s / 2, {
          font: R.font(s * 0.52), align: 'center', baseline: 'middle'
        });
      }
      if (isNum(item.count) && item.count > 1) {
        drawText(ctx, String(item.count), x + s - 4, y + s - 4, {
          font: R.font(12, true), align: 'right', baseline: 'bottom',
          color: '#ffffff', stroke: 'rgba(0,0,0,0.85)', strokeWidth: 3
        });
      }
      if (item.equipped) {
        drawText(ctx, '裝備中', x + 4, y + 12, {
          font: R.font(10, true), color: '#69db7c',
          stroke: 'rgba(0,0,0,0.85)', strokeWidth: 3
        });
      }
    } else {
      roundRect(ctx, x, y, s, s, 7, 'rgba(255,255,255,0.14)', true, 1.2);
    }
    ctxRestore(ctx);
  };

  /* 若 engine 模組存在,提供橋接 (守衛式,不依賴)。 */
  R.engineBridge = function () {
    var engine = KOS.engine;
    if (!engine) return null;
    return {
      hasParticles: typeof engine.createParticles === 'function',
      hasRenderer: !!(engine.renderer || engine.render),
      note: 'rpg-render 自帶渲染;engine 存在時可共用其粒子/輸入。'
    };
  };

  R.VERSION = '1.0.0';
  RPG.render = R;
})();
