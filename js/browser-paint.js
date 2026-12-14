/* WhiskyBoss Everything — browser-paint.js
 * 迷你瀏覽器引擎的繪製層（paint）：display list 建構、canvas 執行、
 * 漸層／陰影／邊框／表單控制項／取代元素、命中測試與開發者工具覆蓋層。
 *
 * 設計目標：
 *  - 純 script、無模組、無外部相依，ES2019，可在 Node vm 中 headless 載入。
 *  - 輸入是 B.layout 產生的 box tree；本檔不做 layout、不改 DOM。
 *  - buildDisplayList 產生可檢視、可測試的扁平 ops 陣列；paint 只執行 ops。
 *  - 所有近似（groove 邊框、radial 漸層、圖片 placeholder）都 deterministic：
 *    同一輸入永遠畫出同一畫面，方便截圖比對與回歸測試。
 *  - 使用者可見字串使用 zh-TW；程式識別字與 CSS 值維持英文。
 *
 * 對外 API（B.paint）：
 *  buildDisplayList(rootBox, opts) / paint(ctx, rootBox, opts)
 *  hitTest(rootBox, x, y) / textOffsetAt(item, x)
 *  parseGradient(str) / hashString(str) / placeholderScene(ctx,x,y,w,h,seed,label)
 *  fontString(computed) / roundRectPath(ctx,x,y,w,h,radii)
 *  輔助：parseColor / colorToCss / parseLength / estimateTextWidth /
 *        parseBoxShadow / parseBorderRadius / describeDisplayList / validateOps
 */
globalThis.KOS = globalThis.KOS || {};
(function () {
  'use strict';
  var KOS = globalThis.KOS;
  KOS.browser = KOS.browser || {};
  var B = KOS.browser;

  /* ================================================================
   * 1. 小工具：數值、字串、物件
   * ================================================================ */

  function isNum(v) {
    return typeof v === 'number' && isFinite(v);
  }

  function num(v, fallback) {
    if (isNum(v)) return v;
    if (typeof v === 'string') {
      var n = parseFloat(v);
      if (isFinite(n)) return n;
    }
    return fallback === undefined ? 0 : fallback;
  }

  function clamp(v, lo, hi) {
    v = num(v, lo);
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

  function round2(v) {
    return Math.round(v * 100) / 100;
  }

  function str(v) {
    if (v === null || v === undefined) return '';
    return String(v);
  }

  function trim(v) {
    return str(v).replace(/^\s+|\s+$/g, '');
  }

  function lower(v) {
    return trim(v).toLowerCase();
  }

  function has(obj, key) {
    return !!obj && Object.prototype.hasOwnProperty.call(obj, key);
  }

  function pick(obj, keys, fallback) {
    if (!obj) return fallback;
    for (var i = 0; i < keys.length; i++) {
      if (has(obj, keys[i]) && obj[keys[i]] !== undefined && obj[keys[i]] !== null) {
        return obj[keys[i]];
      }
    }
    return fallback;
  }

  function isPlainObject(v) {
    return !!v && typeof v === 'object' && !Array.isArray(v);
  }

  function toArray(v) {
    if (Array.isArray(v)) return v;
    if (v === null || v === undefined) return [];
    return [v];
  }

  /* 以頂層分隔符切字串：括號與引號內的分隔符不切。
   * CSS 值（gradient、shadow、font-family）到處需要這個。 */
  function splitTopLevel(input, separator) {
    var s = str(input);
    var sep = separator || ',';
    var out = [];
    var depth = 0;
    var quote = '';
    var cur = '';
    for (var i = 0; i < s.length; i++) {
      var ch = s.charAt(i);
      if (quote) {
        cur += ch;
        if (ch === quote && s.charAt(i - 1) !== '\\') quote = '';
        continue;
      }
      if (ch === '"' || ch === "'") {
        quote = ch;
        cur += ch;
        continue;
      }
      if (ch === '(' || ch === '[') depth++;
      if (ch === ')' || ch === ']') depth = Math.max(0, depth - 1);
      if (ch === sep && depth === 0) {
        out.push(cur);
        cur = '';
        continue;
      }
      cur += ch;
    }
    if (cur.length || s.length) out.push(cur);
    return out;
  }

  /* 以空白切 token，但保留括號群組（rgb(1, 2, 3) 是一個 token）。 */
  function splitTokens(input) {
    var s = trim(input);
    if (!s) return [];
    var out = [];
    var depth = 0;
    var quote = '';
    var cur = '';
    for (var i = 0; i < s.length; i++) {
      var ch = s.charAt(i);
      if (quote) {
        cur += ch;
        if (ch === quote && s.charAt(i - 1) !== '\\') quote = '';
        continue;
      }
      if (ch === '"' || ch === "'") {
        quote = ch;
        cur += ch;
        continue;
      }
      if (ch === '(') depth++;
      if (ch === ')') depth = Math.max(0, depth - 1);
      if (/\s/.test(ch) && depth === 0) {
        if (cur) out.push(cur);
        cur = '';
        continue;
      }
      cur += ch;
    }
    if (cur) out.push(cur);
    return out;
  }

  function startsWith(s, prefix) {
    return str(s).slice(0, prefix.length) === prefix;
  }

  function endsWith(s, suffix) {
    var v = str(s);
    return v.slice(v.length - suffix.length) === suffix;
  }

  function repeatStr(s, n) {
    var out = '';
    for (var i = 0; i < n; i++) out += s;
    return out;
  }

  function truncateText(text, maxChars) {
    var s = str(text);
    if (s.length <= maxChars) return s;
    if (maxChars <= 1) return '…';
    return s.slice(0, maxChars - 1) + '…';
  }

  /* ================================================================
   * 2. 雜湊與 deterministic 亂數
   * ================================================================ */

  /* FNV-1a 32-bit：同一字串永遠得到同一 seed，placeholder 圖因此穩定。 */
  function hashString(input) {
    var s = str(input);
    var h = 0x811c9dc5;
    for (var i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i) & 0xff;
      h = Math.imul(h, 0x01000193);
      h ^= (s.charCodeAt(i) >> 8) & 0xff;
      h = Math.imul(h, 0x01000193);
    }
    return h >>> 0;
  }

  function hashString2(input) {
    var s = str(input);
    var h = 5381;
    for (var i = 0; i < s.length; i++) {
      h = ((h << 5) + h + s.charCodeAt(i)) | 0;
    }
    return h >>> 0;
  }

  /* mulberry32：小而快的 seeded PRNG，輸出 [0,1)。 */
  function makeRng(seed) {
    var state = (num(seed, 1) >>> 0) || 1;
    return function next() {
      state = (state + 0x6d2b79f5) | 0;
      var t = state;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function rngRange(rng, lo, hi) {
    return lo + rng() * (hi - lo);
  }

  function rngInt(rng, lo, hi) {
    return Math.floor(rngRange(rng, lo, hi + 1));
  }

  function rngPick(rng, arr) {
    if (!arr || !arr.length) return undefined;
    return arr[Math.floor(rng() * arr.length) % arr.length];
  }

  function rngChance(rng, probability) {
    return rng() < probability;
  }

  /* ================================================================
   * 3. 顏色：具名色表、解析、轉換、混合
   * ================================================================ */

  var NAMED_COLORS = {
    aliceblue: '#f0f8ff',
    antiquewhite: '#faebd7',
    aqua: '#00ffff',
    aquamarine: '#7fffd4',
    azure: '#f0ffff',
    beige: '#f5f5dc',
    bisque: '#ffe4c4',
    black: '#000000',
    blanchedalmond: '#ffebcd',
    blue: '#0000ff',
    blueviolet: '#8a2be2',
    brown: '#a52a2a',
    burlywood: '#deb887',
    cadetblue: '#5f9ea0',
    chartreuse: '#7fff00',
    chocolate: '#d2691e',
    coral: '#ff7f50',
    cornflowerblue: '#6495ed',
    cornsilk: '#fff8dc',
    crimson: '#dc143c',
    cyan: '#00ffff',
    darkblue: '#00008b',
    darkcyan: '#008b8b',
    darkgoldenrod: '#b8860b',
    darkgray: '#a9a9a9',
    darkgreen: '#006400',
    darkgrey: '#a9a9a9',
    darkkhaki: '#bdb76b',
    darkmagenta: '#8b008b',
    darkolivegreen: '#556b2f',
    darkorange: '#ff8c00',
    darkorchid: '#9932cc',
    darkred: '#8b0000',
    darksalmon: '#e9967a',
    darkseagreen: '#8fbc8f',
    darkslateblue: '#483d8b',
    darkslategray: '#2f4f4f',
    darkslategrey: '#2f4f4f',
    darkturquoise: '#00ced1',
    darkviolet: '#9400d3',
    deeppink: '#ff1493',
    deepskyblue: '#00bfff',
    dimgray: '#696969',
    dimgrey: '#696969',
    dodgerblue: '#1e90ff',
    firebrick: '#b22222',
    floralwhite: '#fffaf0',
    forestgreen: '#228b22',
    fuchsia: '#ff00ff',
    gainsboro: '#dcdcdc',
    ghostwhite: '#f8f8ff',
    gold: '#ffd700',
    goldenrod: '#daa520',
    gray: '#808080',
    green: '#008000',
    greenyellow: '#adff2f',
    grey: '#808080',
    honeydew: '#f0fff0',
    hotpink: '#ff69b4',
    indianred: '#cd5c5c',
    indigo: '#4b0082',
    ivory: '#fffff0',
    khaki: '#f0e68c',
    lavender: '#e6e6fa',
    lavenderblush: '#fff0f5',
    lawngreen: '#7cfc00',
    lemonchiffon: '#fffacd',
    lightblue: '#add8e6',
    lightcoral: '#f08080',
    lightcyan: '#e0ffff',
    lightgoldenrodyellow: '#fafad2',
    lightgray: '#d3d3d3',
    lightgreen: '#90ee90',
    lightgrey: '#d3d3d3',
    lightpink: '#ffb6c1',
    lightsalmon: '#ffa07a',
    lightseagreen: '#20b2aa',
    lightskyblue: '#87cefa',
    lightslategray: '#778899',
    lightslategrey: '#778899',
    lightsteelblue: '#b0c4de',
    lightyellow: '#ffffe0',
    lime: '#00ff00',
    limegreen: '#32cd32',
    linen: '#faf0e6',
    magenta: '#ff00ff',
    maroon: '#800000',
    mediumaquamarine: '#66cdaa',
    mediumblue: '#0000cd',
    mediumorchid: '#ba55d3',
    mediumpurple: '#9370db',
    mediumseagreen: '#3cb371',
    mediumslateblue: '#7b68ee',
    mediumspringgreen: '#00fa9a',
    mediumturquoise: '#48d1cc',
    mediumvioletred: '#c71585',
    midnightblue: '#191970',
    mintcream: '#f5fffa',
    mistyrose: '#ffe4e1',
    moccasin: '#ffe4b5',
    navajowhite: '#ffdead',
    navy: '#000080',
    oldlace: '#fdf5e6',
    olive: '#808000',
    olivedrab: '#6b8e23',
    orange: '#ffa500',
    orangered: '#ff4500',
    orchid: '#da70d6',
    palegoldenrod: '#eee8aa',
    palegreen: '#98fb98',
    paleturquoise: '#afeeee',
    palevioletred: '#db7093',
    papayawhip: '#ffefd5',
    peachpuff: '#ffdab9',
    peru: '#cd853f',
    pink: '#ffc0cb',
    plum: '#dda0dd',
    powderblue: '#b0e0e6',
    purple: '#800080',
    rebeccapurple: '#663399',
    red: '#ff0000',
    rosybrown: '#bc8f8f',
    royalblue: '#4169e1',
    saddlebrown: '#8b4513',
    salmon: '#fa8072',
    sandybrown: '#f4a460',
    seagreen: '#2e8b57',
    seashell: '#fff5ee',
    sienna: '#a0522d',
    silver: '#c0c0c0',
    skyblue: '#87ceeb',
    slateblue: '#6a5acd',
    slategray: '#708090',
    slategrey: '#708090',
    snow: '#fffafa',
    springgreen: '#00ff7f',
    steelblue: '#4682b4',
    tan: '#d2b48c',
    teal: '#008080',
    thistle: '#d8bfd8',
    tomato: '#ff6347',
    turquoise: '#40e0d0',
    violet: '#ee82ee',
    wheat: '#f5deb3',
    white: '#ffffff',
    whitesmoke: '#f5f5f5',
    yellow: '#ffff00',
    yellowgreen: '#9acd32'
  };

  function rgba(r, g, b, a) {
    return {
      r: clamp(Math.round(num(r)), 0, 255),
      g: clamp(Math.round(num(g)), 0, 255),
      b: clamp(Math.round(num(b)), 0, 255),
      a: a === undefined ? 1 : clamp01(num(a, 1))
    };
  }

  function parseHexColor(s) {
    var hex = s.slice(1);
    if (!/^[0-9a-f]+$/i.test(hex)) return null;
    if (hex.length === 3 || hex.length === 4) {
      var r = parseInt(hex.charAt(0) + hex.charAt(0), 16);
      var g = parseInt(hex.charAt(1) + hex.charAt(1), 16);
      var b = parseInt(hex.charAt(2) + hex.charAt(2), 16);
      var a = hex.length === 4
        ? parseInt(hex.charAt(3) + hex.charAt(3), 16) / 255
        : 1;
      return rgba(r, g, b, a);
    }
    if (hex.length === 6 || hex.length === 8) {
      var r6 = parseInt(hex.slice(0, 2), 16);
      var g6 = parseInt(hex.slice(2, 4), 16);
      var b6 = parseInt(hex.slice(4, 6), 16);
      var a6 = hex.length === 8 ? parseInt(hex.slice(6, 8), 16) / 255 : 1;
      return rgba(r6, g6, b6, a6);
    }
    return null;
  }

  function parseChannel(token) {
    var t = trim(token);
    if (endsWith(t, '%')) return clamp(parseFloat(t) * 2.55, 0, 255);
    return clamp(parseFloat(t), 0, 255);
  }

  function parseAlpha(token) {
    var t = trim(token);
    if (!t) return 1;
    if (endsWith(t, '%')) return clamp01(parseFloat(t) / 100);
    return clamp01(parseFloat(t));
  }

  function hslToRgb(h, s, l, a) {
    var hue = ((num(h) % 360) + 360) % 360 / 360;
    var sat = clamp01(num(s));
    var lig = clamp01(num(l));
    if (sat === 0) {
      var gray = Math.round(lig * 255);
      return rgba(gray, gray, gray, a);
    }
    var q = lig < 0.5 ? lig * (1 + sat) : lig + sat - lig * sat;
    var p = 2 * lig - q;
    function channel(t) {
      var x = t;
      if (x < 0) x += 1;
      if (x > 1) x -= 1;
      if (x < 1 / 6) return p + (q - p) * 6 * x;
      if (x < 1 / 2) return q;
      if (x < 2 / 3) return p + (q - p) * (2 / 3 - x) * 6;
      return p;
    }
    return rgba(
      channel(hue + 1 / 3) * 255,
      channel(hue) * 255,
      channel(hue - 1 / 3) * 255,
      a
    );
  }

  function parseAngleValue(token) {
    var t = lower(token);
    if (endsWith(t, 'deg')) return parseFloat(t);
    if (endsWith(t, 'rad')) return parseFloat(t) * 180 / Math.PI;
    if (endsWith(t, 'turn')) return parseFloat(t) * 360;
    if (endsWith(t, 'grad')) return parseFloat(t) * 0.9;
    return parseFloat(t);
  }

  /* 優先用 B.css.parseColor（若 CSS 層已載入），否則用本檔 fallback。
   * 回傳 {r,g,b,a} 或 null；currentColor 由呼叫端以繼承色取代。 */
  function parseColor(input, currentColor) {
    if (input && typeof input === 'object' && isNum(input.r)) {
      return rgba(input.r, input.g, input.b, input.a);
    }
    var s = lower(input);
    if (!s || s === 'none') return null;
    if (s === 'transparent') return rgba(0, 0, 0, 0);
    if (s === 'currentcolor' || s === 'current-color') {
      return currentColor ? parseColor(currentColor) : rgba(0, 0, 0, 1);
    }
    if (B.css && typeof B.css.parseColor === 'function' && !parseColor._inCss) {
      try {
        parseColor._inCss = true;
        var fromCss = B.css.parseColor(str(input));
        parseColor._inCss = false;
        if (fromCss) {
          if (typeof fromCss === 'string') {
            if (lower(fromCss) !== s) return parseColor(fromCss, currentColor);
          } else if (isNum(fromCss.r)) {
            return rgba(fromCss.r, fromCss.g, fromCss.b, fromCss.a);
          }
        }
      } catch (err) {
        parseColor._inCss = false;
      }
    }
    if (has(NAMED_COLORS, s)) return parseHexColor(NAMED_COLORS[s]);
    if (s.charAt(0) === '#') return parseHexColor(s);
    var fn = s.match(/^([a-z]+)\((.*)\)$/);
    if (!fn) return null;
    var name = fn[1];
    var body = fn[2].replace(/\//g, ' / ');
    var parts = splitTopLevel(body, ',').map(trim);
    if (parts.length === 1) parts = splitTokens(body);
    parts = parts.filter(function (p) { return p !== '/'; });
    if (name === 'rgb' || name === 'rgba') {
      if (parts.length < 3) return null;
      return rgba(
        parseChannel(parts[0]),
        parseChannel(parts[1]),
        parseChannel(parts[2]),
        parts.length > 3 ? parseAlpha(parts[3]) : 1
      );
    }
    if (name === 'hsl' || name === 'hsla') {
      if (parts.length < 3) return null;
      return hslToRgb(
        parseAngleValue(parts[0]),
        parseAlpha(parts[1]),
        parseAlpha(parts[2]),
        parts.length > 3 ? parseAlpha(parts[3]) : 1
      );
    }
    return null;
  }

  function colorToCss(color, alphaScale) {
    var c = parseColor(color);
    if (!c) return 'rgba(0,0,0,0)';
    var a = c.a * (alphaScale === undefined ? 1 : clamp01(alphaScale));
    if (a >= 0.999) {
      return 'rgb(' + c.r + ',' + c.g + ',' + c.b + ')';
    }
    return 'rgba(' + c.r + ',' + c.g + ',' + c.b + ',' + round2(a) + ')';
  }

  function withAlpha(color, alpha) {
    var c = parseColor(color) || rgba(0, 0, 0, 1);
    return rgba(c.r, c.g, c.b, alpha);
  }

  function mixColors(c1, c2, t) {
    var a = parseColor(c1) || rgba(0, 0, 0, 1);
    var b = parseColor(c2) || rgba(255, 255, 255, 1);
    var k = clamp01(t);
    return rgba(
      lerp(a.r, b.r, k),
      lerp(a.g, b.g, k),
      lerp(a.b, b.b, k),
      lerp(a.a, b.a, k)
    );
  }

  function lighten(color, amount) {
    return mixColors(color, '#ffffff', amount);
  }

  function darken(color, amount) {
    return mixColors(color, '#000000', amount);
  }

  function luminance(color) {
    var c = parseColor(color) || rgba(0, 0, 0, 1);
    function lin(v) {
      var x = v / 255;
      return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4);
    }
    return 0.2126 * lin(c.r) + 0.7152 * lin(c.g) + 0.0722 * lin(c.b);
  }

  function isDarkColor(color) {
    return luminance(color) < 0.35;
  }

  function contrastTextColor(background) {
    return isDarkColor(background) ? '#ffffff' : '#111827';
  }

  function isTransparentColor(input) {
    var c = parseColor(input);
    return !c || c.a <= 0.001;
  }

  /* ================================================================
   * 4. 長度解析（fallback；優先 B.css.parseLength）
   * ================================================================ */

  var LENGTH_UNITS = {
    px: 1,
    pt: 96 / 72,
    pc: 16,
    in: 96,
    cm: 96 / 2.54,
    mm: 96 / 25.4,
    q: 96 / 101.6
  };

  function parseLength(input, context) {
    var ctx = context || {};
    if (isNum(input)) return input;
    var s = lower(input);
    if (!s || s === 'auto' || s === 'none' || s === 'normal') return null;
    if (B.css && typeof B.css.parseLength === 'function' && !parseLength._inCss) {
      try {
        parseLength._inCss = true;
        var fromCss = B.css.parseLength(str(input), ctx);
        parseLength._inCss = false;
        if (isNum(fromCss)) return fromCss;
      } catch (err) {
        parseLength._inCss = false;
      }
    }
    if (s === 'thin') return 1;
    if (s === 'medium') return 3;
    if (s === 'thick') return 5;
    var m = s.match(/^(-?[\d.]+)([a-z%]*)$/);
    if (!m) return null;
    var value = parseFloat(m[1]);
    var unit = m[2] || 'px';
    var fontSize = num(ctx.fontSize, 16) || 16;
    var rootFontSize = num(ctx.rootFontSize, 16) || 16;
    if (unit === '%') {
      return isNum(ctx.percentBase) ? value / 100 * ctx.percentBase : null;
    }
    if (unit === 'em') return value * fontSize;
    if (unit === 'rem') return value * rootFontSize;
    if (unit === 'ex') return value * fontSize * 0.5;
    if (unit === 'ch') return value * fontSize * 0.55;
    if (unit === 'vw') return value / 100 * num(ctx.viewportWidth, 1024);
    if (unit === 'vh') return value / 100 * num(ctx.viewportHeight, 768);
    if (unit === 'vmin') {
      return value / 100 * Math.min(num(ctx.viewportWidth, 1024), num(ctx.viewportHeight, 768));
    }
    if (unit === 'vmax') {
      return value / 100 * Math.max(num(ctx.viewportWidth, 1024), num(ctx.viewportHeight, 768));
    }
    if (has(LENGTH_UNITS, unit)) return value * LENGTH_UNITS[unit];
    return value;
  }

  function lengthOr(input, fallback, context) {
    var v = parseLength(input, context);
    return v === null ? fallback : v;
  }

  /* ================================================================
   * 5. 字型：fontString、字寬估計
   * ================================================================ */

  var GENERIC_FAMILIES = {
    'serif': 'Georgia, "Times New Roman", "Noto Serif TC", serif',
    'sans-serif': '"Segoe UI", "Microsoft JhengHei", "Noto Sans TC", Arial, sans-serif',
    'monospace': 'Consolas, "Courier New", monospace',
    'cursive': '"Comic Sans MS", cursive',
    'fantasy': 'Impact, fantasy',
    'system-ui': '"Segoe UI", "Microsoft JhengHei", system-ui, sans-serif',
    'ui-serif': 'Georgia, serif',
    'ui-sans-serif': '"Segoe UI", sans-serif',
    'ui-monospace': 'Consolas, monospace',
    'ui-rounded': '"Segoe UI", sans-serif',
    'math': '"Cambria Math", serif',
    'emoji': '"Segoe UI Emoji", sans-serif',
    'fangsong': 'FangSong, serif'
  };

  var FONT_WEIGHT_NAMES = {
    normal: 400,
    bold: 700,
    bolder: 800,
    lighter: 300,
    thin: 100,
    extralight: 200,
    light: 300,
    medium: 500,
    semibold: 600,
    extrabold: 800,
    black: 900
  };

  var FONT_SIZE_KEYWORDS = {
    'xx-small': 9,
    'x-small': 10,
    small: 13,
    medium: 16,
    large: 18,
    'x-large': 24,
    'xx-large': 32,
    'xxx-large': 48,
    smaller: 13,
    larger: 19
  };

  function computedOf(node) {
    if (!node) return {};
    return node._computed || node.computed || {};
  }

  function cssValue(computed, name, fallback) {
    if (!computed) return fallback;
    if (has(computed, name) && computed[name] !== undefined && computed[name] !== '') {
      return computed[name];
    }
    var camel = name.replace(/-([a-z])/g, function (m, c) { return c.toUpperCase(); });
    if (has(computed, camel) && computed[camel] !== undefined && computed[camel] !== '') {
      return computed[camel];
    }
    return fallback;
  }

  function fontSizeOf(computed, fallback) {
    var raw = cssValue(computed, 'font-size', '');
    if (isNum(raw)) return raw;
    var key = lower(raw);
    if (has(FONT_SIZE_KEYWORDS, key)) return FONT_SIZE_KEYWORDS[key];
    var parsed = parseLength(raw, { fontSize: 16, percentBase: 16 });
    if (parsed !== null && parsed > 0) return parsed;
    return fallback === undefined ? 16 : fallback;
  }

  function fontWeightOf(computed) {
    var raw = lower(cssValue(computed, 'font-weight', 'normal'));
    if (has(FONT_WEIGHT_NAMES, raw)) return FONT_WEIGHT_NAMES[raw];
    var n = parseInt(raw, 10);
    if (isFinite(n)) return clamp(n, 100, 900);
    return 400;
  }

  function quoteFamily(name) {
    var family = trim(name).replace(/^["']|["']$/g, '');
    if (!family) return '';
    var key = lower(family);
    if (has(GENERIC_FAMILIES, key)) return GENERIC_FAMILIES[key];
    if (/^[a-zA-Z][a-zA-Z0-9-]*$/.test(family)) return family;
    return '"' + family.replace(/"/g, '') + '"';
  }

  function fontFamilyOf(computed) {
    var raw = str(cssValue(computed, 'font-family', 'sans-serif'));
    var families = splitTopLevel(raw, ',')
      .map(quoteFamily)
      .filter(function (f) { return !!f; });
    if (!families.length) return GENERIC_FAMILIES['sans-serif'];
    return families.join(', ');
  }

  /* 由 computed style 組 canvas font 字串。
   * 若 computed 只有 font shorthand，盡量原樣使用（補上 generic fallback）。 */
  function fontString(computed) {
    var c = computed || {};
    var shorthand = trim(cssValue(c, 'font', ''));
    var hasLonghand = cssValue(c, 'font-size', '') !== '' ||
      cssValue(c, 'font-family', '') !== '';
    if (shorthand && !hasLonghand && /\d/.test(shorthand)) {
      return shorthand;
    }
    var style = lower(cssValue(c, 'font-style', 'normal'));
    var variant = lower(cssValue(c, 'font-variant', 'normal'));
    var weight = fontWeightOf(c);
    var size = fontSizeOf(c, 16);
    var parts = [];
    if (style === 'italic' || style === 'oblique') parts.push(style);
    if (variant === 'small-caps') parts.push(variant);
    if (weight !== 400) parts.push(String(weight));
    parts.push(round2(size) + 'px');
    parts.push(fontFamilyOf(c));
    return parts.join(' ');
  }

  function parseFontString(font) {
    var s = str(font);
    var sizeMatch = s.match(/([\d.]+)px/);
    var size = sizeMatch ? parseFloat(sizeMatch[1]) : 16;
    var weight = 400;
    var weightMatch = s.match(/\b([1-9]00|bold|bolder|lighter)\b/);
    if (weightMatch) {
      weight = has(FONT_WEIGHT_NAMES, weightMatch[1])
        ? FONT_WEIGHT_NAMES[weightMatch[1]]
        : parseInt(weightMatch[1], 10);
    }
    return {
      size: size,
      weight: weight,
      italic: /\b(italic|oblique)\b/.test(s),
      monospace: /mono|courier|consolas/i.test(s),
      family: s
    };
  }

  /* ASCII 字寬（em 單位，近似 Helvetica metrics）：
   * estimateTextWidth 與 textOffsetAt 共用，讓 caret／選取位置
   * 在沒有 canvas measureText 時也能 deterministic 估計。 */
  var CHAR_WIDTHS = {
    ' ': 0.278,
    '!': 0.278,
    '"': 0.355,
    '#': 0.556,
    '$': 0.556,
    '%': 0.889,
    '&': 0.667,
    '\'': 0.222,
    '(': 0.333,
    ')': 0.333,
    '*': 0.389,
    '+': 0.584,
    ',': 0.278,
    '-': 0.333,
    '.': 0.278,
    '/': 0.278,
    '0': 0.556,
    '1': 0.556,
    '2': 0.556,
    '3': 0.556,
    '4': 0.556,
    '5': 0.556,
    '6': 0.556,
    '7': 0.556,
    '8': 0.556,
    '9': 0.556,
    ':': 0.278,
    ';': 0.278,
    '<': 0.584,
    '=': 0.584,
    '>': 0.584,
    '?': 0.556,
    '@': 1.015,
    'A': 0.667,
    'B': 0.667,
    'C': 0.722,
    'D': 0.722,
    'E': 0.667,
    'F': 0.611,
    'G': 0.778,
    'H': 0.722,
    'I': 0.278,
    'J': 0.5,
    'K': 0.667,
    'L': 0.556,
    'M': 0.833,
    'N': 0.722,
    'O': 0.778,
    'P': 0.667,
    'Q': 0.778,
    'R': 0.722,
    'S': 0.667,
    'T': 0.611,
    'U': 0.722,
    'V': 0.667,
    'W': 0.944,
    'X': 0.667,
    'Y': 0.667,
    'Z': 0.611,
    '[': 0.278,
    '\\': 0.278,
    ']': 0.278,
    '^': 0.469,
    '_': 0.556,
    '`': 0.222,
    'a': 0.556,
    'b': 0.556,
    'c': 0.5,
    'd': 0.556,
    'e': 0.556,
    'f': 0.278,
    'g': 0.556,
    'h': 0.556,
    'i': 0.222,
    'j': 0.222,
    'k': 0.5,
    'l': 0.222,
    'm': 0.833,
    'n': 0.556,
    'o': 0.556,
    'p': 0.556,
    'q': 0.556,
    'r': 0.333,
    's': 0.5,
    't': 0.278,
    'u': 0.556,
    'v': 0.5,
    'w': 0.722,
    'x': 0.5,
    'y': 0.5,
    'z': 0.5,
    '{': 0.334,
    '|': 0.26,
    '}': 0.334,
    '~': 0.584
  };

  function isWideChar(ch) {
    var code = ch.charCodeAt(0);
    return (code >= 0x1100 && code <= 0x115f) ||
      (code >= 0x2e80 && code <= 0xa4cf) ||
      (code >= 0xac00 && code <= 0xd7a3) ||
      (code >= 0xf900 && code <= 0xfaff) ||
      (code >= 0xfe30 && code <= 0xfe6f) ||
      (code >= 0xff00 && code <= 0xff60) ||
      (code >= 0x20000 && code <= 0x2fffd);
  }

  function charWidthEm(ch, monospace) {
    if (monospace) return 0.6;
    if (ch === '\t') return 2.224;
    if (isWideChar(ch)) return 1;
    if (has(CHAR_WIDTHS, ch)) return CHAR_WIDTHS[ch];
    var code = ch.charCodeAt(0);
    if (code < 32) return 0;
    if (code >= 0x300 && code <= 0x36f) return 0;
    return 0.556;
  }

  function estimateTextWidth(text, fontSize, weight, monospace) {
    var s = str(text);
    var size = num(fontSize, 16) || 16;
    var boldFactor = num(weight, 400) >= 600 ? 1.04 : 1;
    var total = 0;
    for (var i = 0; i < s.length; i++) {
      total += charWidthEm(s.charAt(i), monospace);
    }
    return total * size * boldFactor;
  }

  function measureWithCtx(ctx, text, font) {
    if (ctx && typeof ctx.measureText === 'function') {
      try {
        var prev = ctx.font;
        if (font) ctx.font = font;
        var result = ctx.measureText(str(text));
        if (font && prev !== undefined) ctx.font = prev;
        if (result && isNum(result.width)) return result.width;
      } catch (err) {
        /* 假 ctx 或舊 canvas：落回估計 */
      }
    }
    var parsed = parseFontString(font);
    return estimateTextWidth(text, parsed.size, parsed.weight, parsed.monospace);
  }

  /* ================================================================
   * 6. 漸層解析：linear / radial / conic（含 repeating）
   * ================================================================ */

  var GRADIENT_DIRECTIONS = {
    'to top': 0,
    'to top right': 45,
    'to right top': 45,
    'to right': 90,
    'to bottom right': 135,
    'to right bottom': 135,
    'to bottom': 180,
    'to bottom left': 225,
    'to left bottom': 225,
    'to left': 270,
    'to top left': 315,
    'to left top': 315,
    top: 180,
    right: 270,
    bottom: 0,
    left: 90
  };

  var RADIAL_SIZE_KEYWORDS = {
    'closest-side': 0.5,
    'farthest-side': 1,
    'closest-corner': 0.71,
    'farthest-corner': 1.42
  };

  function normalizeAngle(deg) {
    var a = num(deg) % 360;
    return a < 0 ? a + 360 : a;
  }

  /* 解析單一 color stop："red 20%"、"#fff 0 10%"（雙位置）、"rgb(1,2,3)"。
   * 回傳 [{color,pos}]，雙位置展開成兩個 stop。 */
  function parseColorStop(token) {
    var s = trim(token);
    if (!s) return [];
    var colorToken = '';
    var rest = '';
    var fnMatch = s.match(/^([a-z-]+\([^)]*\))\s*(.*)$/i);
    if (fnMatch && /^(rgb|rgba|hsl|hsla)\(/i.test(s)) {
      colorToken = fnMatch[1];
      rest = trim(fnMatch[2]);
    } else {
      var tokens = splitTokens(s);
      colorToken = tokens[0] || '';
      rest = tokens.slice(1).join(' ');
    }
    if (!parseColor(colorToken) && lower(colorToken) !== 'transparent') {
      return [];
    }
    var positions = splitTokens(rest)
      .map(function (p) {
        if (endsWith(p, '%')) return parseFloat(p) / 100;
        var len = parseLength(p, {});
        return len === null ? null : len;
      })
      .filter(function (p) { return p !== null && isFinite(p); });
    if (!positions.length) {
      return [{ color: colorToken, pos: null }];
    }
    return positions.map(function (pos) {
      return { color: colorToken, pos: pos };
    });
  }

  function distributeStops(stops) {
    if (!stops.length) return stops;
    var result = stops.map(function (s) {
      return { color: s.color, pos: s.pos };
    });
    if (result[0].pos === null) result[0].pos = 0;
    if (result[result.length - 1].pos === null) {
      result[result.length - 1].pos = 1;
    }
    var i = 0;
    while (i < result.length) {
      if (result[i].pos !== null) {
        i++;
        continue;
      }
      var j = i;
      while (j < result.length && result[j].pos === null) j++;
      var startPos = result[i - 1].pos;
      var endPos = result[j].pos;
      var span = j - i + 1;
      for (var k = i; k < j; k++) {
        result[k].pos = startPos + (endPos - startPos) * (k - i + 1) / span;
      }
      i = j;
    }
    var maxSoFar = 0;
    result.forEach(function (stop) {
      stop.pos = clamp01(Math.max(stop.pos, maxSoFar));
      maxSoFar = stop.pos;
    });
    return result;
  }

  function parseRadialPrelude(token, gradient) {
    var tokens = splitTokens(lower(token));
    var i = 0;
    while (i < tokens.length) {
      var t = tokens[i];
      if (t === 'circle' || t === 'ellipse') {
        gradient.shape = t;
      } else if (has(RADIAL_SIZE_KEYWORDS, t)) {
        gradient.sizeKeyword = t;
        gradient.sizeFactor = RADIAL_SIZE_KEYWORDS[t];
      } else if (t === 'at') {
        var posTokens = tokens.slice(i + 1);
        gradient.center = parsePositionTokens(posTokens);
        break;
      } else if (endsWith(t, '%') || parseLength(t, {}) !== null) {
        gradient.explicitSize = gradient.explicitSize || [];
        gradient.explicitSize.push(t);
      }
      i++;
    }
  }

  function parsePositionTokens(tokens) {
    var center = { x: 0.5, y: 0.5 };
    var keywords = {
      left: ['x', 0],
      right: ['x', 1],
      top: ['y', 0],
      bottom: ['y', 1],
      center: [null, 0.5]
    };
    var numeric = [];
    toArray(tokens).forEach(function (token) {
      var t = lower(token);
      if (has(keywords, t)) {
        var axis = keywords[t][0];
        if (axis) center[axis] = keywords[t][1];
      } else if (endsWith(t, '%')) {
        numeric.push(parseFloat(t) / 100);
      } else {
        var len = parseLength(t, {});
        if (len !== null) numeric.push(len);
      }
    });
    if (numeric.length >= 1) center.x = numeric[0];
    if (numeric.length >= 2) center.y = numeric[1];
    return center;
  }

  /* parseGradient(str) -> {type, angle, stops:[{color,pos}], ...} 或 null */
  function parseGradient(input) {
    var s = trim(input);
    var m = s.match(/^(repeating-)?(linear|radial|conic)-gradient\((.*)\)$/i);
    if (!m) return null;
    var gradient = {
      type: lower(m[2]),
      repeating: !!m[1],
      angle: 180,
      shape: 'ellipse',
      sizeKeyword: 'farthest-corner',
      sizeFactor: RADIAL_SIZE_KEYWORDS['farthest-corner'],
      center: { x: 0.5, y: 0.5 },
      explicitSize: null,
      stops: []
    };
    var parts = splitTopLevel(m[3], ',').map(trim).filter(Boolean);
    if (!parts.length) return null;
    var first = lower(parts[0]);
    var stopStart = 0;
    if (gradient.type === 'linear') {
      if (has(GRADIENT_DIRECTIONS, first)) {
        gradient.angle = GRADIENT_DIRECTIONS[first];
        stopStart = 1;
      } else if (/^-?[\d.]+(deg|rad|turn|grad)$/.test(first)) {
        gradient.angle = normalizeAngle(parseAngleValue(first));
        stopStart = 1;
      }
    } else if (gradient.type === 'radial') {
      if (!parseColorStop(parts[0]).length) {
        parseRadialPrelude(parts[0], gradient);
        stopStart = 1;
      }
    } else if (gradient.type === 'conic') {
      if (startsWith(first, 'from ') || first.indexOf(' at ') !== -1) {
        var fromMatch = first.match(/from\s+(-?[\d.]+(?:deg|rad|turn|grad))/);
        if (fromMatch) gradient.angle = normalizeAngle(parseAngleValue(fromMatch[1]));
        var atIndex = first.indexOf(' at ');
        if (atIndex !== -1) {
          gradient.center = parsePositionTokens(splitTokens(first.slice(atIndex + 4)));
        }
        stopStart = 1;
      }
    }
    var stops = [];
    for (var i = stopStart; i < parts.length; i++) {
      var parsed = parseColorStop(parts[i]);
      for (var j = 0; j < parsed.length; j++) stops.push(parsed[j]);
    }
    if (stops.length === 1) {
      stops.push({ color: stops[0].color, pos: 1 });
    }
    if (!stops.length) return null;
    gradient.stops = distributeStops(stops);
    return gradient;
  }

  function isGradientValue(value) {
    return /(repeating-)?(linear|radial|conic)-gradient\(/i.test(str(value));
  }

  /* linear-gradient 角度（0=向上、90=向右）換算成矩形內的起訖點。 */
  function linearGradientEndpoints(x, y, w, h, angleDeg) {
    var rad = normalizeAngle(angleDeg) * Math.PI / 180;
    var dx = Math.sin(rad);
    var dy = -Math.cos(rad);
    var cx = x + w / 2;
    var cy = y + h / 2;
    var half = (Math.abs(w * dx) + Math.abs(h * dy)) / 2;
    return {
      x0: cx - dx * half,
      y0: cy - dy * half,
      x1: cx + dx * half,
      y1: cy + dy * half
    };
  }

  function radialGradientGeometry(x, y, w, h, gradient) {
    var cx = x + clamp01(gradient.center.x) * w;
    var cy = y + clamp01(gradient.center.y) * h;
    var factor = num(gradient.sizeFactor, 1.42);
    var rx;
    var ry;
    if (gradient.shape === 'circle') {
      var r = Math.max(w, h) * 0.5 * factor;
      if (gradient.explicitSize && gradient.explicitSize.length) {
        var parsed = parseLength(gradient.explicitSize[0], { percentBase: Math.max(w, h) });
        if (parsed !== null) r = parsed;
      }
      rx = r;
      ry = r;
    } else {
      rx = Math.max(1, w * 0.5 * factor);
      ry = Math.max(1, h * 0.5 * factor);
      if (gradient.explicitSize && gradient.explicitSize.length >= 2) {
        var px = parseLength(gradient.explicitSize[0], { percentBase: w });
        var py = parseLength(gradient.explicitSize[1], { percentBase: h });
        if (px !== null) rx = px;
        if (py !== null) ry = py;
      }
    }
    return { cx: cx, cy: cy, rx: Math.max(1, rx), ry: Math.max(1, ry) };
  }

  /* 把 gradient 物件變成 canvas gradient（ctx 不支援時回傳第一個 stop 色）。 */
  function createCanvasGradient(ctx, gradient, x, y, w, h) {
    if (!gradient || !gradient.stops.length) return 'rgba(0,0,0,0)';
    var fallback = colorToCss(gradient.stops[0].color);
    if (!ctx) return fallback;
    var canvasGradient = null;
    try {
      if (gradient.type === 'radial' && typeof ctx.createRadialGradient === 'function') {
        var geo = radialGradientGeometry(x, y, w, h, gradient);
        var radius = Math.max(geo.rx, geo.ry);
        canvasGradient = ctx.createRadialGradient(geo.cx, geo.cy, 0, geo.cx, geo.cy, radius);
      } else if (gradient.type === 'conic' && typeof ctx.createConicGradient === 'function') {
        var ccx = x + clamp01(gradient.center.x) * w;
        var ccy = y + clamp01(gradient.center.y) * h;
        canvasGradient = ctx.createConicGradient(
          (normalizeAngle(gradient.angle) - 90) * Math.PI / 180, ccx, ccy);
      } else if (typeof ctx.createLinearGradient === 'function') {
        var angle = gradient.type === 'conic' ? gradient.angle + 90 : gradient.angle;
        var pts = linearGradientEndpoints(x, y, w, h, angle);
        canvasGradient = ctx.createLinearGradient(pts.x0, pts.y0, pts.x1, pts.y1);
      }
    } catch (err) {
      canvasGradient = null;
    }
    if (!canvasGradient || typeof canvasGradient.addColorStop !== 'function') {
      return fallback;
    }
    var stops = gradient.stops;
    if (gradient.repeating && stops.length >= 2) {
      stops = expandRepeatingStops(stops);
    }
    stops.forEach(function (stop) {
      try {
        canvasGradient.addColorStop(clamp01(stop.pos), colorToCss(stop.color));
      } catch (err) {
        /* 個別 stop 失敗不應讓整個繪製中斷 */
      }
    });
    return canvasGradient;
  }

  function expandRepeatingStops(stops) {
    var first = stops[0].pos;
    var last = stops[stops.length - 1].pos;
    var period = last - first;
    if (period <= 0.001 || period >= 0.999) return stops;
    var out = [];
    var offset = -first;
    while (offset < 1 && out.length < 200) {
      for (var i = 0; i < stops.length; i++) {
        var pos = stops[i].pos + offset;
        if (pos >= -0.001 && pos <= 1.001) {
          out.push({ color: stops[i].color, pos: clamp01(pos) });
        }
      }
      offset += period;
    }
    out.sort(function (a, b) { return a.pos - b.pos; });
    return out.length ? out : stops;
  }

  /* ================================================================
   * 7. 幾何：矩形、圓角、裁切
   * ================================================================ */

  function rect(x, y, w, h) {
    return { x: num(x), y: num(y), w: Math.max(0, num(w)), h: Math.max(0, num(h)) };
  }

  function rectFromBox(box) {
    if (!box) return rect(0, 0, 0, 0);
    return rect(box.x, box.y, box.width, box.height);
  }

  function intersectRects(a, b) {
    if (!a) return b ? rect(b.x, b.y, b.w, b.h) : null;
    if (!b) return rect(a.x, a.y, a.w, a.h);
    var x = Math.max(a.x, b.x);
    var y = Math.max(a.y, b.y);
    var right = Math.min(a.x + a.w, b.x + b.w);
    var bottom = Math.min(a.y + a.h, b.y + b.h);
    if (right <= x || bottom <= y) return rect(x, y, 0, 0);
    return rect(x, y, right - x, bottom - y);
  }

  function unionRects(a, b) {
    if (!a) return b;
    if (!b) return a;
    var x = Math.min(a.x, b.x);
    var y = Math.min(a.y, b.y);
    var right = Math.max(a.x + a.w, b.x + b.w);
    var bottom = Math.max(a.y + a.h, b.y + b.h);
    return rect(x, y, right - x, bottom - y);
  }

  function inflateRect(r, amount) {
    var a = num(amount);
    return rect(r.x - a, r.y - a, r.w + a * 2, r.h + a * 2);
  }

  function insetRect(r, insets) {
    var s = normalizeSides(insets);
    return rect(
      r.x + s.left,
      r.y + s.top,
      Math.max(0, r.w - s.left - s.right),
      Math.max(0, r.h - s.top - s.bottom)
    );
  }

  function pointInRect(x, y, r) {
    return !!r && x >= r.x && y >= r.y && x < r.x + r.w && y < r.y + r.h;
  }

  function rectArea(r) {
    return r ? Math.max(0, r.w) * Math.max(0, r.h) : 0;
  }

  function rectIsEmpty(r) {
    return !r || r.w <= 0 || r.h <= 0;
  }

  /* margin/padding/border 可能是 number、[t,r,b,l]、{top,right,bottom,left}。 */
  function normalizeSides(value) {
    if (isNum(value)) {
      return { top: value, right: value, bottom: value, left: value };
    }
    if (Array.isArray(value)) {
      if (value.length === 1) return normalizeSides(num(value[0]));
      if (value.length === 2) {
        return {
          top: num(value[0]), bottom: num(value[0]),
          right: num(value[1]), left: num(value[1])
        };
      }
      if (value.length === 3) {
        return {
          top: num(value[0]), right: num(value[1]),
          bottom: num(value[2]), left: num(value[1])
        };
      }
      return {
        top: num(value[0]), right: num(value[1]),
        bottom: num(value[2]), left: num(value[3])
      };
    }
    if (isPlainObject(value)) {
      return {
        top: num(pick(value, ['top', 't', 'width'], 0)),
        right: num(pick(value, ['right', 'r', 'width'], 0)),
        bottom: num(pick(value, ['bottom', 'b', 'width'], 0)),
        left: num(pick(value, ['left', 'l', 'width'], 0))
      };
    }
    if (typeof value === 'string') {
      var parts = splitTokens(value).map(function (p) {
        return lengthOr(p, 0, {});
      });
      return normalizeSides(parts);
    }
    return { top: 0, right: 0, bottom: 0, left: 0 };
  }

  function sidesFromComputed(computed, prefix, fontSize) {
    var shorthand = cssValue(computed, prefix, '');
    var base = shorthand !== ''
      ? normalizeSides(splitTokens(shorthand).map(function (p) {
          return lengthOr(p, 0, { fontSize: fontSize });
        }))
      : { top: 0, right: 0, bottom: 0, left: 0 };
    ['top', 'right', 'bottom', 'left'].forEach(function (side) {
      var v = cssValue(computed, prefix + '-' + side, '');
      if (prefix === 'border') {
        v = cssValue(computed, 'border-' + side + '-width', v);
      }
      if (v !== '') base[side] = lengthOr(v, base[side], { fontSize: fontSize });
    });
    return base;
  }

  /* border-radius：1~4 值 + 可選「/ 垂直半徑」。回傳四角 {x,y}。 */
  function parseBorderRadius(input, w, h, fontSize) {
    var zero = {
      tl: { x: 0, y: 0 }, tr: { x: 0, y: 0 },
      br: { x: 0, y: 0 }, bl: { x: 0, y: 0 }
    };
    if (isNum(input)) {
      var r = Math.max(0, input);
      return {
        tl: { x: r, y: r }, tr: { x: r, y: r },
        br: { x: r, y: r }, bl: { x: r, y: r }
      };
    }
    if (isPlainObject(input) && input.tl) return clampRadii(input, w, h);
    if (Array.isArray(input)) {
      var arr = input.map(function (v) {
        return isPlainObject(v) ? v : { x: num(v), y: num(v) };
      });
      while (arr.length < 4) arr.push(arr[arr.length - 1] || { x: 0, y: 0 });
      return clampRadii({ tl: arr[0], tr: arr[1], br: arr[2], bl: arr[3] }, w, h);
    }
    var s = trim(input);
    if (!s || s === '0' || s === 'none') return zero;
    var halves = s.split('/');
    function expand(part, percentBase) {
      var values = splitTokens(part).map(function (token) {
        return Math.max(0, lengthOr(token, 0, {
          fontSize: fontSize || 16,
          percentBase: percentBase
        }));
      });
      if (!values.length) values = [0];
      if (values.length === 1) return [values[0], values[0], values[0], values[0]];
      if (values.length === 2) return [values[0], values[1], values[0], values[1]];
      if (values.length === 3) return [values[0], values[1], values[2], values[1]];
      return values.slice(0, 4);
    }
    var xs = expand(halves[0], w);
    var ys = halves.length > 1 ? expand(halves[1], h) : xs;
    return clampRadii({
      tl: { x: xs[0], y: ys[0] },
      tr: { x: xs[1], y: ys[1] },
      br: { x: xs[2], y: ys[2] },
      bl: { x: xs[3], y: ys[3] }
    }, w, h);
  }

  function clampRadii(radii, w, h) {
    var result = {
      tl: { x: Math.max(0, num(radii.tl && radii.tl.x)), y: Math.max(0, num(radii.tl && radii.tl.y)) },
      tr: { x: Math.max(0, num(radii.tr && radii.tr.x)), y: Math.max(0, num(radii.tr && radii.tr.y)) },
      br: { x: Math.max(0, num(radii.br && radii.br.x)), y: Math.max(0, num(radii.br && radii.br.y)) },
      bl: { x: Math.max(0, num(radii.bl && radii.bl.x)), y: Math.max(0, num(radii.bl && radii.bl.y)) }
    };
    if (isNum(w) && isNum(h) && w > 0 && h > 0) {
      var factor = 1;
      var pairs = [
        [result.tl.x + result.tr.x, w],
        [result.bl.x + result.br.x, w],
        [result.tl.y + result.bl.y, h],
        [result.tr.y + result.br.y, h]
      ];
      pairs.forEach(function (pair) {
        if (pair[0] > pair[1] && pair[0] > 0) {
          factor = Math.min(factor, pair[1] / pair[0]);
        }
      });
      if (factor < 1) {
        ['tl', 'tr', 'br', 'bl'].forEach(function (corner) {
          result[corner].x *= factor;
          result[corner].y *= factor;
        });
      }
    }
    return result;
  }

  function radiiFromComputed(computed, w, h, fontSize) {
    var shorthand = cssValue(computed, 'border-radius', '');
    var radii = parseBorderRadius(shorthand, w, h, fontSize);
    var corners = [
      ['tl', 'border-top-left-radius'],
      ['tr', 'border-top-right-radius'],
      ['br', 'border-bottom-right-radius'],
      ['bl', 'border-bottom-left-radius']
    ];
    corners.forEach(function (pair) {
      var v = cssValue(computed, pair[1], '');
      if (v !== '') {
        var parsed = parseBorderRadius(v, w, h, fontSize);
        radii[pair[0]] = parsed.tl;
      }
    });
    return clampRadii(radii, w, h);
  }

  function radiiAreZero(radii) {
    if (!radii) return true;
    return ['tl', 'tr', 'br', 'bl'].every(function (corner) {
      return !radii[corner] || (radii[corner].x <= 0.01 && radii[corner].y <= 0.01);
    });
  }

  function radiiAreUniform(radii) {
    if (!radii) return true;
    var first = radii.tl;
    return ['tr', 'br', 'bl'].every(function (corner) {
      return Math.abs(radii[corner].x - first.x) < 0.01 &&
        Math.abs(radii[corner].y - first.y) < 0.01;
    });
  }

  function normalizeRadiiInput(radii, w, h) {
    if (radii === null || radii === undefined) return parseBorderRadius(0, w, h);
    if (isNum(radii) || typeof radii === 'string' || Array.isArray(radii)) {
      return parseBorderRadius(radii, w, h);
    }
    return clampRadii(radii, w, h);
  }

  /* 在 ctx 上建立圓角矩形路徑（不 fill/stroke）。 */
  function roundRectPath(ctx, x, y, w, h, radii) {
    if (!ctx || typeof ctx.beginPath !== 'function') return;
    var r = normalizeRadiiInput(radii, w, h);
    var left = num(x);
    var top = num(y);
    var right = left + Math.max(0, num(w));
    var bottom = top + Math.max(0, num(h));
    ctx.beginPath();
    ctx.moveTo(left + r.tl.x, top);
    ctx.lineTo(right - r.tr.x, top);
    ctx.quadraticCurveTo(right, top, right, top + r.tr.y);
    ctx.lineTo(right, bottom - r.br.y);
    ctx.quadraticCurveTo(right, bottom, right - r.br.x, bottom);
    ctx.lineTo(left + r.bl.x, bottom);
    ctx.quadraticCurveTo(left, bottom, left, bottom - r.bl.y);
    ctx.lineTo(left, top + r.tl.y);
    ctx.quadraticCurveTo(left, top, left + r.tl.x, top);
    ctx.closePath();
  }

  function rectPath(ctx, x, y, w, h) {
    if (!ctx || typeof ctx.beginPath !== 'function') return;
    ctx.beginPath();
    if (typeof ctx.rect === 'function') {
      ctx.rect(x, y, w, h);
    } else {
      ctx.moveTo(x, y);
      ctx.lineTo(x + w, y);
      ctx.lineTo(x + w, y + h);
      ctx.lineTo(x, y + h);
      ctx.closePath();
    }
  }

  function circlePath(ctx, cx, cy, radius) {
    if (!ctx || typeof ctx.beginPath !== 'function') return;
    ctx.beginPath();
    if (typeof ctx.arc === 'function') {
      ctx.arc(cx, cy, Math.max(0, radius), 0, Math.PI * 2);
    }
    ctx.closePath();
  }

  function ellipsePath(ctx, cx, cy, rx, ry) {
    if (!ctx || typeof ctx.beginPath !== 'function') return;
    ctx.beginPath();
    if (typeof ctx.ellipse === 'function') {
      ctx.ellipse(cx, cy, Math.max(0, rx), Math.max(0, ry), 0, 0, Math.PI * 2);
    } else if (typeof ctx.arc === 'function') {
      ctx.arc(cx, cy, Math.max(0, (rx + ry) / 2), 0, Math.PI * 2);
    }
    ctx.closePath();
  }

  function polygonPath(ctx, points) {
    if (!ctx || typeof ctx.beginPath !== 'function' || !points.length) return;
    ctx.beginPath();
    ctx.moveTo(points[0][0], points[0][1]);
    for (var i = 1; i < points.length; i++) {
      ctx.lineTo(points[i][0], points[i][1]);
    }
    ctx.closePath();
  }

  /* ================================================================
   * 8. 陰影解析：box-shadow / text-shadow
   * ================================================================ */

  function parseShadowList(input, allowInset, fontSize) {
    var s = trim(input);
    if (!s || lower(s) === 'none') return [];
    return splitTopLevel(s, ',').map(function (part) {
      var tokens = splitTokens(part);
      var shadow = {
        offsetX: 0, offsetY: 0, blur: 0, spread: 0,
        color: 'rgba(0,0,0,0.35)', inset: false
      };
      var lengths = [];
      tokens.forEach(function (token) {
        var t = lower(token);
        if (t === 'inset' && allowInset) {
          shadow.inset = true;
        } else if (parseColor(token) || t === 'transparent') {
          shadow.color = token;
        } else {
          var len = parseLength(token, { fontSize: fontSize || 16 });
          if (len !== null) lengths.push(len);
        }
      });
      if (lengths.length < 2) return null;
      shadow.offsetX = lengths[0];
      shadow.offsetY = lengths[1];
      shadow.blur = Math.max(0, lengths[2] || 0);
      shadow.spread = lengths[3] || 0;
      return shadow;
    }).filter(Boolean);
  }

  function parseBoxShadow(input, fontSize) {
    return parseShadowList(input, true, fontSize);
  }

  function parseTextShadow(input, fontSize) {
    return parseShadowList(input, false, fontSize);
  }

  /* ================================================================
   * 9. 背景圖層解析：url()、漸層、size / position / repeat
   * ================================================================ */

  function extractUrl(value) {
    var m = str(value).match(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*))\s*\)/i);
    if (!m) return null;
    return trim(m[1] || m[2] || m[3] || '');
  }

  function parseBackgroundLayers(computed) {
    var imageValue = str(cssValue(computed, 'background-image', ''));
    var shorthand = str(cssValue(computed, 'background', ''));
    var source = imageValue && lower(imageValue) !== 'none' ? imageValue : '';
    if (!source && shorthand && (isGradientValue(shorthand) || /url\(/i.test(shorthand))) {
      source = shorthand;
    }
    if (!source) return [];
    var layers = splitTopLevel(source, ',').map(trim).filter(Boolean);
    var sizes = splitTopLevel(str(cssValue(computed, 'background-size', 'auto')), ',');
    var positions = splitTopLevel(str(cssValue(computed, 'background-position', '0% 0%')), ',');
    var repeats = splitTopLevel(str(cssValue(computed, 'background-repeat', 'repeat')), ',');
    return layers.map(function (layer, index) {
      var url = extractUrl(layer);
      var gradient = isGradientValue(layer) ? parseGradient(layer) : null;
      if (!url && !gradient) {
        var embedded = layer.match(/(repeating-)?(linear|radial|conic)-gradient\(.*\)/i);
        if (embedded) gradient = parseGradient(embedded[0]);
      }
      return {
        raw: layer,
        url: url,
        gradient: gradient,
        size: trim(sizes[index % sizes.length] || 'auto'),
        position: trim(positions[index % positions.length] || '0% 0%'),
        repeat: lower(repeats[index % repeats.length] || 'repeat')
      };
    }).filter(function (layer) {
      return layer.url || layer.gradient;
    });
  }

  function backgroundColorOf(computed) {
    var direct = cssValue(computed, 'background-color', '');
    if (direct !== '') return direct;
    var shorthand = trim(cssValue(computed, 'background', ''));
    if (!shorthand) return '';
    var tokens = splitTokens(shorthand);
    for (var i = 0; i < tokens.length; i++) {
      if (parseColor(tokens[i])) return tokens[i];
    }
    return '';
  }

  function resolveBackgroundSize(sizeValue, areaW, areaH, naturalW, naturalH) {
    var s = lower(sizeValue || 'auto');
    var naturalRatio = naturalW > 0 && naturalH > 0 ? naturalW / naturalH : 4 / 3;
    if (s === 'cover') {
      var coverW = areaW;
      var coverH = coverW / naturalRatio;
      if (coverH < areaH) {
        coverH = areaH;
        coverW = coverH * naturalRatio;
      }
      return { w: coverW, h: coverH };
    }
    if (s === 'contain') {
      var containW = areaW;
      var containH = containW / naturalRatio;
      if (containH > areaH) {
        containH = areaH;
        containW = containH * naturalRatio;
      }
      return { w: containW, h: containH };
    }
    var tokens = splitTokens(s);
    if (!tokens.length || (tokens.length === 1 && tokens[0] === 'auto')) {
      return { w: naturalW || areaW, h: naturalH || areaH };
    }
    var w = tokens[0] === 'auto'
      ? null
      : lengthOr(tokens[0], areaW, { percentBase: areaW });
    var h = tokens.length < 2 || tokens[1] === 'auto'
      ? null
      : lengthOr(tokens[1], areaH, { percentBase: areaH });
    if (w !== null && h === null) h = w / naturalRatio;
    if (h !== null && w === null) w = h * naturalRatio;
    return { w: Math.max(1, w || areaW), h: Math.max(1, h || areaH) };
  }

  function resolveBackgroundPosition(positionValue, area, tileW, tileH) {
    var tokens = splitTokens(lower(positionValue || '0% 0%'));
    var center = parsePositionTokens(tokens);
    var hasKeywordX = tokens.some(function (t) { return t === 'left' || t === 'right'; });
    var hasKeywordY = tokens.some(function (t) { return t === 'top' || t === 'bottom'; });
    var x;
    var y;
    if (hasKeywordX || endsWith(tokens[0] || '', '%')) {
      x = area.x + (area.w - tileW) * clamp01(center.x);
    } else {
      x = area.x + lengthOr(tokens[0], 0, { percentBase: area.w });
    }
    var yToken = tokens.length > 1 ? tokens[1] : '';
    if (hasKeywordY || endsWith(yToken, '%')) {
      y = area.y + (area.h - tileH) * clamp01(center.y);
    } else {
      y = area.y + lengthOr(yToken, 0, { percentBase: area.h });
    }
    return { x: x, y: y };
  }

  /* ================================================================
   * 10. transform 解析（translate / scale / rotate / matrix 近似）
   * ================================================================ */

  function identityMatrix() {
    return { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
  }

  function multiplyMatrix(m1, m2) {
    return {
      a: m1.a * m2.a + m1.c * m2.b,
      b: m1.b * m2.a + m1.d * m2.b,
      c: m1.a * m2.c + m1.c * m2.d,
      d: m1.b * m2.c + m1.d * m2.d,
      e: m1.a * m2.e + m1.c * m2.f + m1.e,
      f: m1.b * m2.e + m1.d * m2.f + m1.f
    };
  }

  function translationMatrix(tx, ty) {
    return { a: 1, b: 0, c: 0, d: 1, e: tx, f: ty };
  }

  function parseTransform(input, boxW, boxH, fontSize) {
    var s = trim(input);
    if (!s || lower(s) === 'none') return null;
    var matrix = identityMatrix();
    var pattern = /([a-z]+)\(([^)]*)\)/gi;
    var match;
    var found = false;
    while ((match = pattern.exec(s)) !== null) {
      found = true;
      var name = lower(match[1]);
      var args = splitTopLevel(match[2], ',').map(trim);
      if (args.length === 1) args = splitTokens(match[2]);
      var step = null;
      if (name === 'translate') {
        step = translationMatrix(
          lengthOr(args[0], 0, { percentBase: boxW, fontSize: fontSize }),
          lengthOr(args[1], 0, { percentBase: boxH, fontSize: fontSize })
        );
      } else if (name === 'translatex') {
        step = translationMatrix(lengthOr(args[0], 0, { percentBase: boxW }), 0);
      } else if (name === 'translatey') {
        step = translationMatrix(0, lengthOr(args[0], 0, { percentBase: boxH }));
      } else if (name === 'scale') {
        var sx = num(args[0], 1);
        var sy = args.length > 1 ? num(args[1], sx) : sx;
        step = { a: sx, b: 0, c: 0, d: sy, e: 0, f: 0 };
      } else if (name === 'scalex') {
        step = { a: num(args[0], 1), b: 0, c: 0, d: 1, e: 0, f: 0 };
      } else if (name === 'scaley') {
        step = { a: 1, b: 0, c: 0, d: num(args[0], 1), e: 0, f: 0 };
      } else if (name === 'rotate') {
        var rad = parseAngleValue(args[0]) * Math.PI / 180;
        var cos = Math.cos(rad);
        var sin = Math.sin(rad);
        step = { a: cos, b: sin, c: -sin, d: cos, e: 0, f: 0 };
      } else if (name === 'skewx') {
        step = { a: 1, b: 0, c: Math.tan(parseAngleValue(args[0]) * Math.PI / 180), d: 1, e: 0, f: 0 };
      } else if (name === 'skewy') {
        step = { a: 1, b: Math.tan(parseAngleValue(args[0]) * Math.PI / 180), c: 0, d: 1, e: 0, f: 0 };
      } else if (name === 'matrix' && args.length >= 6) {
        step = {
          a: num(args[0], 1), b: num(args[1]), c: num(args[2]),
          d: num(args[3], 1), e: num(args[4]), f: num(args[5])
        };
      }
      if (step) matrix = multiplyMatrix(matrix, step);
    }
    return found ? matrix : null;
  }

  function transformOriginOf(computed, box) {
    var raw = lower(cssValue(computed, 'transform-origin', '50% 50%'));
    var center = parsePositionTokens(splitTokens(raw));
    return {
      x: box.x + clamp01(center.x) * box.width,
      y: box.y + clamp01(center.y) * box.height
    };
  }

  function matrixAroundOrigin(matrix, origin) {
    var toOrigin = translationMatrix(origin.x, origin.y);
    var fromOrigin = translationMatrix(-origin.x, -origin.y);
    return multiplyMatrix(multiplyMatrix(toOrigin, matrix), fromOrigin);
  }

  function applyMatrixToPoint(matrix, x, y) {
    if (!matrix) return { x: x, y: y };
    return {
      x: matrix.a * x + matrix.c * y + matrix.e,
      y: matrix.b * x + matrix.d * y + matrix.f
    };
  }

  function invertMatrix(matrix) {
    if (!matrix) return null;
    var det = matrix.a * matrix.d - matrix.b * matrix.c;
    if (!det || !isFinite(det)) return null;
    return {
      a: matrix.d / det,
      b: -matrix.b / det,
      c: -matrix.c / det,
      d: matrix.a / det,
      e: (matrix.c * matrix.f - matrix.d * matrix.e) / det,
      f: (matrix.b * matrix.e - matrix.a * matrix.f) / det
    };
  }

  /* UA 預設繪製值：computed 缺值時（headless stub、未套 UA sheet）使用。
   * 真正的 cascade 仍由 CSS 層負責；這裡只保證畫面不至於全白無邊界。 */
  var UA_PAINT_DEFAULTS = {
    a: {
      background: '#0563c1',
      textDecoration: 'underline'
    },
    button: {
      background: '#e9e9ed',
      textDecoration: ''
    },
    input: {
      background: '#ffffff',
      textDecoration: ''
    },
    select: {
      background: '#ffffff',
      textDecoration: ''
    },
    textarea: {
      background: '#ffffff',
      textDecoration: ''
    },
    hr: {
      background: '#808080',
      textDecoration: ''
    },
    mark: {
      background: '#ffff00',
      textDecoration: ''
    },
    code: {
      background: '#f3f4f6',
      textDecoration: ''
    },
    pre: {
      background: '#f8fafc',
      textDecoration: ''
    },
    blockquote: {
      background: '#f9fafb',
      textDecoration: ''
    },
    th: {
      background: '#f1f5f9',
      textDecoration: ''
    },
    td: {
      background: 'transparent',
      textDecoration: ''
    },
    thead: {
      background: '#f8fafc',
      textDecoration: ''
    },
    caption: {
      background: 'transparent',
      textDecoration: ''
    },
    fieldset: {
      background: 'transparent',
      textDecoration: ''
    },
    legend: {
      background: '#ffffff',
      textDecoration: ''
    },
    details: {
      background: 'transparent',
      textDecoration: ''
    },
    summary: {
      background: 'transparent',
      textDecoration: ''
    },
    progress: {
      background: '#e5e7eb',
      textDecoration: ''
    },
    meter: {
      background: '#e5e7eb',
      textDecoration: ''
    },
    img: {
      background: '#eef2f7',
      textDecoration: ''
    },
    video: {
      background: '#111827',
      textDecoration: ''
    },
    audio: {
      background: '#f3f4f6',
      textDecoration: ''
    },
    canvas: {
      background: '#ffffff',
      textDecoration: ''
    },
    iframe: {
      background: '#ffffff',
      textDecoration: ''
    },
    table: {
      background: 'transparent',
      textDecoration: ''
    },
    ul: {
      background: 'transparent',
      textDecoration: ''
    },
    ol: {
      background: 'transparent',
      textDecoration: ''
    },
    li: {
      background: 'transparent',
      textDecoration: ''
    },
    h1: {
      background: 'transparent',
      textDecoration: ''
    },
    h2: {
      background: 'transparent',
      textDecoration: ''
    },
    h3: {
      background: 'transparent',
      textDecoration: ''
    },
    p: {
      background: 'transparent',
      textDecoration: ''
    },
    div: {
      background: 'transparent',
      textDecoration: ''
    },
    span: {
      background: 'transparent',
      textDecoration: ''
    },
    strong: {
      background: 'transparent',
      textDecoration: ''
    },
    em: {
      background: 'transparent',
      textDecoration: ''
    },
    small: {
      background: 'transparent',
      textDecoration: ''
    },
    sub: {
      background: 'transparent',
      textDecoration: ''
    },
    sup: {
      background: 'transparent',
      textDecoration: ''
    },
    kbd: {
      background: '#111827',
      textDecoration: ''
    },
    samp: {
      background: '#f3f4f6',
      textDecoration: ''
    },
    abbr: {
      background: 'transparent',
      textDecoration: 'dotted'
    },
    del: {
      background: 'transparent',
      textDecoration: 'line-through'
    },
    ins: {
      background: 'transparent',
      textDecoration: 'underline'
    },
    s: {
      background: 'transparent',
      textDecoration: 'line-through'
    },
    u: {
      background: 'transparent',
      textDecoration: 'underline'
    },
    label: {
      background: 'transparent',
      textDecoration: ''
    },
    figure: {
      background: 'transparent',
      textDecoration: ''
    },
    figcaption: {
      background: 'transparent',
      textDecoration: ''
    },
    header: {
      background: 'transparent',
      textDecoration: ''
    },
    footer: {
      background: 'transparent',
      textDecoration: ''
    },
    nav: {
      background: 'transparent',
      textDecoration: ''
    },
    main: {
      background: 'transparent',
      textDecoration: ''
    },
    section: {
      background: 'transparent',
      textDecoration: ''
    },
    article: {
      background: 'transparent',
      textDecoration: ''
    },
    aside: {
      background: 'transparent',
      textDecoration: ''
    },
    form: {
      background: 'transparent',
      textDecoration: ''
    },
    dialog: {
      background: '#ffffff',
      textDecoration: ''
    },
    output: {
      background: 'transparent',
      textDecoration: ''
    },
    option: {
      background: '#ffffff',
      textDecoration: ''
    },
    optgroup: {
      background: '#ffffff',
      textDecoration: ''
    }
  };

  /* ================================================================
   * 11. Node / box 存取器
   * ================================================================ */

  function tagOf(node) {
    if (!node) return '';
    return lower(node.localName || node.tagName || node.tag || '');
  }

  function nodeTypeOf(node) {
    if (!node) return 0;
    if (isNum(node.nodeType)) return node.nodeType;
    return tagOf(node) ? 1 : 3;
  }

  function attrOf(node, name) {
    if (!node) return null;
    if (typeof node.getAttribute === 'function') {
      try {
        var value = node.getAttribute(name);
        if (value !== null && value !== undefined) return value;
      } catch (err) {
        /* 落回屬性存取 */
      }
    }
    if (node.attributes && has(node.attributes, name)) {
      var attr = node.attributes[name];
      return isPlainObject(attr) ? attr.value : attr;
    }
    if (has(node, name)) return node[name];
    return null;
  }

  function hasAttr(node, name) {
    var value = attrOf(node, name);
    return value !== null && value !== undefined && value !== false;
  }

  function textOfNode(node) {
    if (!node) return '';
    if (typeof node.textContent === 'string') return node.textContent;
    if (typeof node.data === 'string') return node.data;
    if (typeof node.nodeValue === 'string') return node.nodeValue;
    var children = node.childNodes || node.children || [];
    var out = '';
    for (var i = 0; i < children.length; i++) out += textOfNode(children[i]);
    return out;
  }

  function valueOfNode(node) {
    if (!node) return '';
    if (node.value !== undefined && node.value !== null) return str(node.value);
    var attr = attrOf(node, 'value');
    if (attr !== null && attr !== undefined) return str(attr);
    return '';
  }

  function checkedOfNode(node) {
    if (!node) return false;
    if (typeof node.checked === 'boolean') return node.checked;
    return hasAttr(node, 'checked');
  }

  function disabledOfNode(node) {
    if (!node) return false;
    if (typeof node.disabled === 'boolean') return node.disabled;
    return hasAttr(node, 'disabled');
  }

  function boxChildren(box) {
    if (!box) return [];
    if (Array.isArray(box.children)) return box.children;
    if (Array.isArray(box.childBoxes)) return box.childBoxes;
    return [];
  }

  function contentRectOf(box) {
    var border = normalizeSides(box.border);
    var padding = normalizeSides(box.padding);
    var x = isNum(box.contentX) ? box.contentX : box.x + border.left + padding.left;
    var y = isNum(box.contentY) ? box.contentY : box.y + border.top + padding.top;
    var w = isNum(box.contentWidth)
      ? box.contentWidth
      : Math.max(0, box.width - border.left - border.right - padding.left - padding.right);
    var h = isNum(box.contentHeight)
      ? box.contentHeight
      : Math.max(0, box.height - border.top - border.bottom - padding.top - padding.bottom);
    return rect(x, y, w, h);
  }

  function paddingRectOf(box) {
    var border = normalizeSides(box.border);
    return rect(
      box.x + border.left,
      box.y + border.top,
      Math.max(0, box.width - border.left - border.right),
      Math.max(0, box.height - border.top - border.bottom)
    );
  }

  function marginRectOf(box) {
    var margin = normalizeSides(box.margin);
    return rect(
      box.x - margin.left,
      box.y - margin.top,
      box.width + margin.left + margin.right,
      box.height + margin.top + margin.bottom
    );
  }

  function isPositioned(computed) {
    var position = lower(cssValue(computed, 'position', 'static'));
    return position !== 'static' && position !== '';
  }

  function zIndexOf(box, computed) {
    if (isNum(box.zIndex)) return box.zIndex;
    var raw = lower(cssValue(computed, 'z-index', 'auto'));
    if (raw === 'auto' || raw === '') return null;
    var parsed = parseInt(raw, 10);
    return isFinite(parsed) ? parsed : null;
  }

  function opacityOf(computed) {
    var raw = cssValue(computed, 'opacity', '');
    if (raw === '') return 1;
    if (typeof raw === 'string' && endsWith(trim(raw), '%')) {
      return clamp01(parseFloat(raw) / 100);
    }
    return clamp01(num(raw, 1));
  }

  function visibilityOf(computed) {
    return lower(cssValue(computed, 'visibility', 'visible')) || 'visible';
  }

  function overflowOf(box, computed) {
    var raw = lower(cssValue(computed, 'overflow', '') || box.overflow || 'visible');
    var x = lower(cssValue(computed, 'overflow-x', raw));
    var y = lower(cssValue(computed, 'overflow-y', raw));
    return { x: x || 'visible', y: y || 'visible', any: raw || 'visible' };
  }

  function clipsOverflow(value) {
    return value === 'hidden' || value === 'scroll' ||
      value === 'auto' || value === 'clip';
  }

  function pointerEventsOf(computed) {
    return lower(cssValue(computed, 'pointer-events', 'auto')) || 'auto';
  }

  function floatOf(box, computed) {
    var raw = lower(cssValue(computed, 'float', '') || box.float || 'none');
    return raw === 'left' || raw === 'right' ? raw : 'none';
  }

  function displayOf(box, computed) {
    return lower(cssValue(computed, 'display', '') || box.display || '') || '';
  }

  var REPLACED_TAGS = {
    img: true, video: true, audio: true, canvas: true, iframe: true,
    embed: true, object: true, svg: true, picture: true, input: true,
    select: true, textarea: true, button: true, progress: true, meter: true
  };

  var FORM_CONTROL_TAGS = {
    input: true, select: true, textarea: true, button: true,
    progress: true, meter: true, output: true
  };

  function isReplacedBox(box) {
    if (!box) return false;
    if (box.type === 'replaced' || box.replaced) return true;
    return !!REPLACED_TAGS[tagOf(box.node)];
  }

  function isFormControlBox(box) {
    return !!box && !!FORM_CONTROL_TAGS[tagOf(box.node)];
  }

  function inputTypeOf(node) {
    return lower(attrOf(node, 'type') || 'text') || 'text';
  }

  /* ================================================================
   * 12. 邊框規格與 list marker 規格
   * ================================================================ */

  var BORDER_STYLES = {
    none: { draws: false, dash: null },
    hidden: { draws: false, dash: null },
    solid: { draws: true, dash: null },
    dashed: { draws: true, dash: [6, 4] },
    dotted: { draws: true, dash: [1, 3], roundCap: true },
    double: { draws: true, dash: null, double: true },
    groove: { draws: true, dash: null, relief: 'groove' },
    ridge: { draws: true, dash: null, relief: 'ridge' },
    inset: { draws: true, dash: null, relief: 'inset' },
    outset: { draws: true, dash: null, relief: 'outset' }
  };

  function borderSideSpec(computed, side, fontSize, currentColor) {
    var widthRaw = cssValue(computed, 'border-' + side + '-width', '');
    var styleRaw = cssValue(computed, 'border-' + side + '-style', '');
    var colorRaw = cssValue(computed, 'border-' + side + '-color', '');
    var shorthand = trim(cssValue(computed, 'border', ''));
    var sideShorthand = trim(cssValue(computed, 'border-' + side, ''));
    [shorthand, sideShorthand].forEach(function (value) {
      if (!value) return;
      splitTokens(value).forEach(function (token) {
        var t = lower(token);
        if (has(BORDER_STYLES, t)) {
          if (!styleRaw) styleRaw = t;
        } else if (parseColor(token)) {
          if (!colorRaw) colorRaw = token;
        } else if (parseLength(token, { fontSize: fontSize }) !== null) {
          if (widthRaw === '') widthRaw = token;
        }
      });
    });
    if (widthRaw === '') widthRaw = cssValue(computed, 'border-width', '');
    if (!styleRaw) styleRaw = cssValue(computed, 'border-style', '');
    if (!colorRaw) colorRaw = cssValue(computed, 'border-color', '');
    var style = lower(styleRaw) || 'none';
    var width = widthRaw === '' ? 0 : lengthOr(widthRaw, 0, { fontSize: fontSize });
    if (style === 'none' || style === 'hidden') width = 0;
    return {
      side: side,
      width: Math.max(0, width),
      style: has(BORDER_STYLES, style) ? style : 'solid',
      color: colorRaw || currentColor || '#000000'
    };
  }

  function borderSpecsOf(computed, fontSize, currentColor) {
    return {
      top: borderSideSpec(computed, 'top', fontSize, currentColor),
      right: borderSideSpec(computed, 'right', fontSize, currentColor),
      bottom: borderSideSpec(computed, 'bottom', fontSize, currentColor),
      left: borderSideSpec(computed, 'left', fontSize, currentColor)
    };
  }

  function reliefColors(color, relief, side) {
    var dark = darken(color, 0.35);
    var light = lighten(color, 0.35);
    var topLeft = side === 'top' || side === 'left';
    if (relief === 'inset') return topLeft ? [dark, light] : [light, dark];
    if (relief === 'outset') return topLeft ? [light, dark] : [dark, light];
    if (relief === 'groove') return topLeft ? [dark, light] : [light, dark];
    return topLeft ? [light, dark] : [dark, light];
  }

  /* list-style-type 規格：kind 決定 marker 形狀，scale 為相對字級大小。 */
  var MARKER_STYLES = {
    disc: {
      kind: 'bullet',
      scale: 0.32
    },
    circle: {
      kind: 'ring',
      scale: 0.3
    },
    square: {
      kind: 'square',
      scale: 0.28
    },
    decimal: {
      kind: 'number',
      scale: 0
    },
    'decimal-leading-zero': {
      kind: 'number',
      scale: 0
    },
    'lower-alpha': {
      kind: 'alpha',
      scale: 0
    },
    'upper-alpha': {
      kind: 'alpha',
      scale: 0
    },
    'lower-latin': {
      kind: 'alpha',
      scale: 0
    },
    'upper-latin': {
      kind: 'alpha',
      scale: 0
    },
    'lower-roman': {
      kind: 'roman',
      scale: 0
    },
    'upper-roman': {
      kind: 'roman',
      scale: 0
    },
    'lower-greek': {
      kind: 'greek',
      scale: 0
    },
    armenian: {
      kind: 'number',
      scale: 0
    },
    georgian: {
      kind: 'number',
      scale: 0
    },
    hebrew: {
      kind: 'number',
      scale: 0
    },
    hiragana: {
      kind: 'kana',
      scale: 0
    },
    katakana: {
      kind: 'kana',
      scale: 0
    },
    'cjk-ideographic': {
      kind: 'cjk',
      scale: 0
    },
    'cjk-decimal': {
      kind: 'cjk',
      scale: 0
    },
    'trad-chinese-informal': {
      kind: 'cjk',
      scale: 0
    },
    'simp-chinese-informal': {
      kind: 'cjk',
      scale: 0
    },
    'disclosure-open': {
      kind: 'triangle-down',
      scale: 0.3
    },
    'disclosure-closed': {
      kind: 'triangle-right',
      scale: 0.3
    },
    none: {
      kind: 'none',
      scale: 0
    }
  };

  function toRoman(value) {
    var n = Math.floor(num(value));
    if (n <= 0 || n > 3999) return String(value);
    var table = [
      [1000, 'M'], [900, 'CM'], [500, 'D'], [400, 'CD'],
      [100, 'C'], [90, 'XC'], [50, 'L'], [40, 'XL'],
      [10, 'X'], [9, 'IX'], [5, 'V'], [4, 'IV'], [1, 'I']
    ];
    var out = '';
    table.forEach(function (pair) {
      while (n >= pair[0]) {
        out += pair[1];
        n -= pair[0];
      }
    });
    return out;
  }

  function toAlpha(value, upper) {
    var n = Math.floor(num(value));
    if (n <= 0) return String(value);
    var out = '';
    while (n > 0) {
      n--;
      out = String.fromCharCode((upper ? 65 : 97) + (n % 26)) + out;
      n = Math.floor(n / 26);
    }
    return out;
  }

  var CJK_NUMERALS = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九'];
  var KANA_SEQUENCE = 'あいうえおかきくけこさしすせそたちつてとなにぬねの';
  var GREEK_SEQUENCE = 'αβγδεζηθικλμνξοπρστυφχψω';

  function toCjkNumeral(value) {
    var n = Math.floor(num(value));
    if (n <= 0 || n > 9999) return String(value);
    if (n < 10) return CJK_NUMERALS[n];
    var units = ['', '十', '百', '千'];
    var digits = String(n).split('').map(Number);
    var out = '';
    digits.forEach(function (digit, index) {
      var unitIndex = digits.length - 1 - index;
      if (digit === 0) {
        if (out && !endsWith(out, '零') && index < digits.length - 1) out += '零';
        return;
      }
      if (!(digit === 1 && unitIndex === 1 && index === 0)) {
        out += CJK_NUMERALS[digit];
      }
      out += units[unitIndex];
    });
    return out.replace(/零$/, '');
  }

  function markerTextFor(style, index) {
    var n = Math.floor(num(index, 1));
    switch (style) {
      case 'decimal':
        return n + '.';
      case 'decimal-leading-zero':
        return (n < 10 && n >= 0 ? '0' : '') + n + '.';
      case 'lower-alpha':
      case 'lower-latin':
        return toAlpha(n, false) + '.';
      case 'upper-alpha':
      case 'upper-latin':
        return toAlpha(n, true) + '.';
      case 'lower-roman':
        return toRoman(n).toLowerCase() + '.';
      case 'upper-roman':
        return toRoman(n) + '.';
      case 'lower-greek':
        return GREEK_SEQUENCE.charAt((n - 1) % GREEK_SEQUENCE.length) + '.';
      case 'hiragana':
        return KANA_SEQUENCE.charAt((n - 1) % KANA_SEQUENCE.length) + '、';
      case 'katakana':
        return KANA_SEQUENCE.charAt((n - 1) % KANA_SEQUENCE.length) + '、';
      case 'cjk-ideographic':
      case 'cjk-decimal':
      case 'trad-chinese-informal':
      case 'simp-chinese-informal':
        return toCjkNumeral(n) + '、';
      default:
        return '';
    }
  }

  /* ================================================================
   * 13. 圖示路徑（表單控制項、破圖、播放鈕等共用）
   * ================================================================ */

  var ICON_PATHS = {
    check: [[0.12, 0.55], [0.38, 0.8], [0.88, 0.2]],
    chevronDown: [[0.2, 0.35], [0.5, 0.65], [0.8, 0.35]],
    chevronUp: [[0.2, 0.65], [0.5, 0.35], [0.8, 0.65]],
    chevronRight: [[0.35, 0.2], [0.65, 0.5], [0.35, 0.8]],
    chevronLeft: [[0.65, 0.2], [0.35, 0.5], [0.65, 0.8]],
    search: [[0.62, 0.62], [0.88, 0.88]],
    calendar: [[0.15, 0.25], [0.85, 0.25], [0.85, 0.85], [0.15, 0.85], [0.15, 0.25]],
    clock: [[0.5, 0.5], [0.5, 0.25], [0.5, 0.5], [0.68, 0.6]],
    file: [[0.25, 0.08], [0.62, 0.08], [0.8, 0.26], [0.8, 0.92], [0.25, 0.92], [0.25, 0.08]],
    image: [[0.1, 0.15], [0.9, 0.15], [0.9, 0.85], [0.1, 0.85], [0.1, 0.15]],
    broken: [[0.1, 0.15], [0.9, 0.15], [0.9, 0.85], [0.1, 0.85], [0.1, 0.15],
      [0.5, 0.15], [0.38, 0.45], [0.58, 0.62], [0.45, 0.85]],
    play: [[0.32, 0.2], [0.8, 0.5], [0.32, 0.8], [0.32, 0.2]],
    pause: [[0.35, 0.2], [0.35, 0.8], [0.65, 0.2], [0.65, 0.8]],
    lock: [[0.28, 0.45], [0.28, 0.35], [0.5, 0.15], [0.72, 0.35], [0.72, 0.45]],
    eye: [[0.08, 0.5], [0.3, 0.25], [0.7, 0.25], [0.92, 0.5],
      [0.7, 0.75], [0.3, 0.75], [0.08, 0.5]],
    warning: [[0.5, 0.12], [0.92, 0.85], [0.08, 0.85], [0.5, 0.12]],
    info: [[0.5, 0.42], [0.5, 0.78]],
    plus: [[0.5, 0.18], [0.5, 0.82], [0.18, 0.5], [0.82, 0.5]],
    minus: [[0.18, 0.5], [0.82, 0.5]],
    close: [[0.22, 0.22], [0.78, 0.78], [0.78, 0.22], [0.22, 0.78]],
    external: [[0.35, 0.2], [0.82, 0.2], [0.82, 0.65], [0.8, 0.22], [0.25, 0.78]],
    download: [[0.5, 0.12], [0.5, 0.68], [0.3, 0.5], [0.5, 0.7],
      [0.7, 0.5], [0.2, 0.86], [0.8, 0.86]],
    star: [[0.5, 0.08], [0.62, 0.38], [0.94, 0.4], [0.68, 0.62],
      [0.78, 0.92], [0.5, 0.74], [0.22, 0.92], [0.32, 0.62],
      [0.06, 0.4], [0.38, 0.38], [0.5, 0.08]],
    heart: [[0.5, 0.86], [0.14, 0.52], [0.14, 0.3], [0.3, 0.16],
      [0.5, 0.3], [0.7, 0.16], [0.86, 0.3], [0.86, 0.52], [0.5, 0.86]],
    pin: [[0.5, 0.92], [0.24, 0.58], [0.24, 0.34], [0.5, 0.12],
      [0.76, 0.34], [0.76, 0.58], [0.5, 0.92]],
    music: [[0.38, 0.78], [0.38, 0.24], [0.78, 0.14], [0.78, 0.66]],
    globe: [[0.5, 0.08], [0.5, 0.92], [0.1, 0.5], [0.9, 0.5]]
  };

  function drawIconPath(ctx, name, x, y, size, color, lineWidth, filled) {
    var points = ICON_PATHS[name];
    if (!ctx || !points || !points.length) return;
    ctx.save();
    ctx.strokeStyle = colorToCss(color || '#374151');
    ctx.fillStyle = colorToCss(color || '#374151');
    ctx.lineWidth = lineWidth || Math.max(1.5, size * 0.09);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    points.forEach(function (point, index) {
      var px = x + point[0] * size;
      var py = y + point[1] * size;
      if (index === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    if (filled) {
      ctx.closePath();
      ctx.fill();
    } else {
      ctx.stroke();
    }
    if (name === 'search') {
      circlePath(ctx, x + size * 0.42, y + size * 0.42, size * 0.26);
      ctx.stroke();
    }
    if (name === 'eye' || name === 'pin' || name === 'globe') {
      circlePath(ctx, x + size * 0.5, y + size * 0.5, size * 0.13);
      ctx.fill();
    }
    if (name === 'info') {
      circlePath(ctx, x + size * 0.5, y + size * 0.24, size * 0.07);
      ctx.fill();
    }
    if (name === 'music') {
      ellipsePath(ctx, x + size * 0.3, y + size * 0.8, size * 0.14, size * 0.1);
      ctx.fill();
      ellipsePath(ctx, x + size * 0.7, y + size * 0.68, size * 0.14, size * 0.1);
      ctx.fill();
    }
    ctx.restore();
  }

  /* placeholder 場景色盤：skyTop/skyBottom 天空、far/near 遠近景、accent 點綴。 */
  var SCENE_PALETTES = [
    {
      name: 'dawn',
      skyTop: '#fde68a',
      skyBottom: '#f59e0b',
      far: '#7c2d12',
      near: '#431407',
      accent: '#fff7ed'
    },
    {
      name: 'day',
      skyTop: '#bae6fd',
      skyBottom: '#38bdf8',
      far: '#166534',
      near: '#14532d',
      accent: '#fefce8'
    },
    {
      name: 'dusk',
      skyTop: '#fda4af',
      skyBottom: '#7c3aed',
      far: '#312e81',
      near: '#1e1b4b',
      accent: '#fff1f2'
    },
    {
      name: 'night',
      skyTop: '#0f172a',
      skyBottom: '#1e3a8a',
      far: '#111827',
      near: '#030712',
      accent: '#e0e7ff'
    },
    {
      name: 'ocean',
      skyTop: '#a5f3fc',
      skyBottom: '#0891b2',
      far: '#155e75',
      near: '#164e63',
      accent: '#ecfeff'
    },
    {
      name: 'forest',
      skyTop: '#bbf7d0',
      skyBottom: '#22c55e',
      far: '#166534',
      near: '#052e16',
      accent: '#f0fdf4'
    },
    {
      name: 'desert',
      skyTop: '#fef3c7',
      skyBottom: '#f59e0b',
      far: '#b45309',
      near: '#78350f',
      accent: '#fffbeb'
    },
    {
      name: 'snow',
      skyTop: '#e0f2fe',
      skyBottom: '#93c5fd',
      far: '#64748b',
      near: '#334155',
      accent: '#ffffff'
    },
    {
      name: 'autumn',
      skyTop: '#fed7aa',
      skyBottom: '#ea580c',
      far: '#9a3412',
      near: '#431407',
      accent: '#fff7ed'
    },
    {
      name: 'spring',
      skyTop: '#fbcfe8',
      skyBottom: '#f472b6',
      far: '#15803d',
      near: '#14532d',
      accent: '#fdf2f8'
    },
    {
      name: 'storm',
      skyTop: '#cbd5e1',
      skyBottom: '#475569',
      far: '#1e293b',
      near: '#0f172a',
      accent: '#f8fafc'
    },
    {
      name: 'meadow',
      skyTop: '#d9f99d',
      skyBottom: '#84cc16',
      far: '#3f6212',
      near: '#1a2e05',
      accent: '#f7fee7'
    },
    {
      name: 'canyon',
      skyTop: '#ffedd5',
      skyBottom: '#c2410c',
      far: '#7c2d12',
      near: '#431407',
      accent: '#fff7ed'
    },
    {
      name: 'lagoon',
      skyTop: '#ccfbf1',
      skyBottom: '#14b8a6',
      far: '#0f766e',
      near: '#042f2e',
      accent: '#f0fdfa'
    },
    {
      name: 'violet',
      skyTop: '#e9d5ff',
      skyBottom: '#9333ea',
      far: '#581c87',
      near: '#2e1065',
      accent: '#faf5ff'
    },
    {
      name: 'rose',
      skyTop: '#ffe4e6',
      skyBottom: '#f43f5e',
      far: '#881337',
      near: '#4c0519',
      accent: '#fff1f2'
    },
    {
      name: 'slate',
      skyTop: '#e2e8f0',
      skyBottom: '#64748b',
      far: '#334155',
      near: '#0f172a',
      accent: '#f8fafc'
    },
    {
      name: 'amber',
      skyTop: '#fef9c3',
      skyBottom: '#eab308',
      far: '#854d0e',
      near: '#422006',
      accent: '#fefce8'
    },
    {
      name: 'teal',
      skyTop: '#99f6e4',
      skyBottom: '#0d9488',
      far: '#134e4a',
      near: '#042f2e',
      accent: '#f0fdfa'
    },
    {
      name: 'indigo',
      skyTop: '#c7d2fe',
      skyBottom: '#4f46e5',
      far: '#312e81',
      near: '#1e1b4b',
      accent: '#eef2ff'
    },
    {
      name: 'coral',
      skyTop: '#ffedd5',
      skyBottom: '#fb923c',
      far: '#9a3412',
      near: '#431407',
      accent: '#fff7ed'
    },
    {
      name: 'mint',
      skyTop: '#d1fae5',
      skyBottom: '#34d399',
      far: '#065f46',
      near: '#022c22',
      accent: '#ecfdf5'
    },
    {
      name: 'sky',
      skyTop: '#e0f2fe',
      skyBottom: '#0284c7',
      far: '#075985',
      near: '#082f49',
      accent: '#f0f9ff'
    },
    {
      name: 'plum',
      skyTop: '#fae8ff',
      skyBottom: '#a21caf',
      far: '#701a75',
      near: '#3b0764',
      accent: '#fdf4ff'
    }
  ];

  var SCENE_VARIANTS = [
    'mountains',
    'ocean',
    'forest',
    'city',
    'desert',
    'abstract'
  ];

  /* ================================================================
   * 14. Placeholder 場景：url() 背景與 img 的 deterministic 替代圖
   * ================================================================ */

  function sceneVariantForSeed(seed) {
    return SCENE_VARIANTS[Math.abs(Math.floor(num(seed))) % SCENE_VARIANTS.length];
  }

  function paletteForSeed(seed) {
    var index = Math.abs(Math.floor(num(seed) / 7)) % SCENE_PALETTES.length;
    return SCENE_PALETTES[index];
  }

  function fillRectColor(ctx, x, y, w, h, color) {
    ctx.fillStyle = colorToCss(color);
    ctx.fillRect(x, y, w, h);
  }

  function paintSky(ctx, x, y, w, h, palette) {
    var gradient = null;
    if (typeof ctx.createLinearGradient === 'function') {
      try {
        gradient = ctx.createLinearGradient(x, y, x, y + h);
        gradient.addColorStop(0, palette.skyTop);
        gradient.addColorStop(1, palette.skyBottom);
      } catch (err) {
        gradient = null;
      }
    }
    ctx.fillStyle = gradient || palette.skyBottom;
    ctx.fillRect(x, y, w, h);
  }

  function paintCelestial(ctx, x, y, w, h, palette, rng, night) {
    var cx = x + w * rngRange(rng, 0.18, 0.82);
    var cy = y + h * rngRange(rng, 0.14, 0.34);
    var radius = Math.max(6, Math.min(w, h) * rngRange(rng, 0.07, 0.13));
    if (night) {
      ctx.fillStyle = palette.accent;
      circlePath(ctx, cx, cy, radius);
      ctx.fill();
      ctx.fillStyle = palette.skyTop;
      circlePath(ctx, cx + radius * 0.45, cy - radius * 0.25, radius * 0.85);
      ctx.fill();
      return;
    }
    ctx.fillStyle = colorToCss(withAlpha(palette.accent, 0.35));
    circlePath(ctx, cx, cy, radius * 1.9);
    ctx.fill();
    ctx.fillStyle = palette.accent;
    circlePath(ctx, cx, cy, radius);
    ctx.fill();
  }

  function paintStars(ctx, x, y, w, h, palette, rng, count) {
    ctx.fillStyle = colorToCss(withAlpha(palette.accent, 0.9));
    for (var i = 0; i < count; i++) {
      var sx = x + rng() * w;
      var sy = y + rng() * h * 0.55;
      var size = rngRange(rng, 1, 2.6);
      ctx.fillRect(sx, sy, size, size);
    }
  }

  function paintClouds(ctx, x, y, w, h, palette, rng, count) {
    ctx.fillStyle = colorToCss(withAlpha('#ffffff', 0.82));
    for (var i = 0; i < count; i++) {
      var cx = x + rng() * w;
      var cy = y + h * rngRange(rng, 0.08, 0.4);
      var scale = Math.min(w, h) * rngRange(rng, 0.05, 0.11);
      ellipsePath(ctx, cx, cy, scale * 1.8, scale * 0.62);
      ctx.fill();
      ellipsePath(ctx, cx - scale, cy + scale * 0.18, scale * 1.15, scale * 0.5);
      ctx.fill();
      ellipsePath(ctx, cx + scale, cy + scale * 0.16, scale * 1.25, scale * 0.52);
      ctx.fill();
    }
    void palette;
  }

  function paintBirds(ctx, x, y, w, h, color, rng, count) {
    ctx.strokeStyle = colorToCss(withAlpha(color, 0.75));
    ctx.lineWidth = Math.max(1, Math.min(w, h) * 0.006);
    ctx.lineCap = 'round';
    for (var i = 0; i < count; i++) {
      var bx = x + rng() * w;
      var by = y + h * rngRange(rng, 0.1, 0.38);
      var wing = Math.min(w, h) * rngRange(rng, 0.02, 0.045);
      ctx.beginPath();
      ctx.moveTo(bx - wing, by);
      ctx.quadraticCurveTo(bx - wing * 0.4, by - wing * 0.55, bx, by);
      ctx.quadraticCurveTo(bx + wing * 0.4, by - wing * 0.55, bx + wing, by);
      ctx.stroke();
    }
  }

  function mountainLayer(ctx, x, y, w, h, baseY, peakRatio, color, rng, snow) {
    var peaks = [];
    var segments = rngInt(rng, 4, 7);
    ctx.fillStyle = colorToCss(color);
    ctx.beginPath();
    ctx.moveTo(x, y + h);
    ctx.lineTo(x, baseY);
    for (var i = 0; i <= segments; i++) {
      var px = x + w * i / segments;
      var py = baseY - h * peakRatio * rngRange(rng, 0.35, 1);
      peaks.push([px, py]);
      ctx.lineTo(px, py);
      if (i < segments) {
        var valleyX = x + w * (i + 0.5) / segments;
        var valleyY = baseY - h * peakRatio * rngRange(rng, 0.05, 0.3);
        ctx.lineTo(valleyX, valleyY);
      }
    }
    ctx.lineTo(x + w, y + h);
    ctx.closePath();
    ctx.fill();
    if (snow) {
      ctx.fillStyle = 'rgba(255,255,255,0.92)';
      peaks.forEach(function (peak) {
        var cap = Math.min(w, h) * 0.045;
        polygonPath(ctx, [
          [peak[0] - cap, peak[1] + cap * 1.15],
          [peak[0], peak[1]],
          [peak[0] + cap, peak[1] + cap * 1.15],
          [peak[0] + cap * 0.35, peak[1] + cap * 0.8],
          [peak[0], peak[1] + cap * 1.05],
          [peak[0] - cap * 0.35, peak[1] + cap * 0.8]
        ]);
        ctx.fill();
      });
    }
  }

  function hillLayer(ctx, x, y, w, h, baseY, color, rng) {
    ctx.fillStyle = colorToCss(color);
    ctx.beginPath();
    ctx.moveTo(x, y + h);
    ctx.lineTo(x, baseY);
    var segments = 4;
    for (var i = 0; i < segments; i++) {
      var x0 = x + w * i / segments;
      var x1 = x + w * (i + 1) / segments;
      var controlY = baseY - h * rngRange(rng, 0.02, 0.16);
      ctx.quadraticCurveTo((x0 + x1) / 2, controlY, x1, baseY + h * rngRange(rng, -0.03, 0.03));
    }
    ctx.lineTo(x + w, y + h);
    ctx.closePath();
    ctx.fill();
  }

  function paintTree(ctx, cx, groundY, size, color) {
    ctx.fillStyle = '#5b3a29';
    ctx.fillRect(cx - size * 0.045, groundY - size * 0.28, size * 0.09, size * 0.28);
    ctx.fillStyle = colorToCss(color);
    for (var i = 0; i < 3; i++) {
      var width = size * (0.72 - i * 0.16);
      var topY = groundY - size * (0.32 + i * 0.24);
      polygonPath(ctx, [
        [cx - width / 2, topY + size * 0.34],
        [cx, topY],
        [cx + width / 2, topY + size * 0.34]
      ]);
      ctx.fill();
    }
  }

  function paintMountainsScene(ctx, x, y, w, h, palette, rng) {
    mountainLayer(ctx, x, y, w, h, y + h * 0.72, 0.42,
      withAlpha(palette.far, 0.62), rng, true);
    mountainLayer(ctx, x, y, w, h, y + h * 0.84, 0.34,
      withAlpha(palette.far, 0.88), rng, true);
    hillLayer(ctx, x, y, w, h, y + h * 0.9, palette.near, rng);
    var trees = Math.max(3, Math.floor(w / 46));
    for (var i = 0; i < trees; i++) {
      paintTree(
        ctx,
        x + rng() * w,
        y + h * rngRange(rng, 0.94, 1.0),
        Math.min(w, h) * rngRange(rng, 0.1, 0.2),
        darken(palette.near, 0.12)
      );
    }
  }

  function paintOceanScene(ctx, x, y, w, h, palette, rng) {
    var horizon = y + h * 0.58;
    mountainLayer(ctx, x, y, w, h * 0.58, horizon, 0.2,
      withAlpha(palette.far, 0.45), rng, false);
    var water = null;
    if (typeof ctx.createLinearGradient === 'function') {
      try {
        water = ctx.createLinearGradient(x, horizon, x, y + h);
        water.addColorStop(0, colorToCss(lighten(palette.skyBottom, 0.18)));
        water.addColorStop(1, colorToCss(palette.far));
      } catch (err) {
        water = null;
      }
    }
    ctx.fillStyle = water || palette.far;
    ctx.fillRect(x, horizon, w, y + h - horizon);
    ctx.strokeStyle = 'rgba(255,255,255,0.65)';
    ctx.lineCap = 'round';
    var waves = Math.max(5, Math.floor(h / 16));
    for (var i = 0; i < waves; i++) {
      var wy = horizon + (y + h - horizon) * (i + 0.5) / waves;
      var segments = rngInt(rng, 2, 5);
      ctx.lineWidth = Math.max(1, h * 0.006);
      for (var j = 0; j < segments; j++) {
        var wx = x + rng() * w * 0.9;
        var length = w * rngRange(rng, 0.05, 0.16);
        ctx.beginPath();
        ctx.moveTo(wx, wy);
        ctx.quadraticCurveTo(wx + length / 2, wy - h * 0.012, wx + length, wy);
        ctx.stroke();
      }
    }
    var boatX = x + w * rngRange(rng, 0.25, 0.7);
    var boatY = horizon + h * 0.16;
    var boatSize = Math.min(w, h) * 0.16;
    ctx.fillStyle = palette.near;
    polygonPath(ctx, [
      [boatX - boatSize * 0.55, boatY],
      [boatX + boatSize * 0.55, boatY],
      [boatX + boatSize * 0.36, boatY + boatSize * 0.24],
      [boatX - boatSize * 0.36, boatY + boatSize * 0.24]
    ]);
    ctx.fill();
    ctx.strokeStyle = palette.near;
    ctx.lineWidth = Math.max(1.5, boatSize * 0.045);
    ctx.beginPath();
    ctx.moveTo(boatX, boatY);
    ctx.lineTo(boatX, boatY - boatSize * 0.85);
    ctx.stroke();
    ctx.fillStyle = palette.accent;
    polygonPath(ctx, [
      [boatX, boatY - boatSize * 0.85],
      [boatX, boatY - boatSize * 0.08],
      [boatX + boatSize * 0.48, boatY - boatSize * 0.08]
    ]);
    ctx.fill();
  }

  function paintForestScene(ctx, x, y, w, h, palette, rng) {
    hillLayer(ctx, x, y, w, h, y + h * 0.68, withAlpha(palette.far, 0.65), rng);
    var rows = 3;
    for (var row = 0; row < rows; row++) {
      var groundY = y + h * (0.74 + row * 0.11);
      var count = Math.max(4, Math.floor(w / (54 - row * 9)));
      for (var i = 0; i < count; i++) {
        var tx = x + w * (i + rngRange(rng, 0.15, 0.85)) / count;
        var size = Math.min(w, h) * (0.16 + row * 0.09) * rngRange(rng, 0.8, 1.2);
        paintTree(ctx, tx, groundY + size * 0.24, size,
          row === rows - 1 ? palette.near : palette.far);
      }
    }
    hillLayer(ctx, x, y, w, h, y + h * 0.96, palette.near, rng);
  }

  function paintCityScene(ctx, x, y, w, h, palette, rng) {
    var groundY = y + h;
    var layers = [
      { color: withAlpha(palette.far, 0.5), minH: 0.28, maxH: 0.58, windows: false },
      { color: palette.near, minH: 0.36, maxH: 0.78, windows: true }
    ];
    layers.forEach(function (layer) {
      var cursor = x - rng() * w * 0.05;
      while (cursor < x + w) {
        var buildingW = w * rngRange(rng, 0.07, 0.16);
        var buildingH = h * rngRange(rng, layer.minH, layer.maxH);
        var top = groundY - buildingH;
        ctx.fillStyle = colorToCss(layer.color);
        ctx.fillRect(cursor, top, buildingW, buildingH);
        if (rngChance(rng, 0.4)) {
          ctx.fillRect(cursor + buildingW * 0.42, top - h * 0.045,
            Math.max(2, buildingW * 0.08), h * 0.045);
        }
        if (layer.windows) {
          var cols = Math.max(1, Math.floor(buildingW / 13));
          var rows = Math.max(1, Math.floor(buildingH / 16));
          for (var col = 0; col < cols; col++) {
            for (var row = 0; row < rows; row++) {
              if (!rngChance(rng, 0.48)) continue;
              ctx.fillStyle = rngChance(rng, 0.72)
                ? 'rgba(253,224,71,0.92)'
                : colorToCss(withAlpha(palette.accent, 0.75));
              ctx.fillRect(
                cursor + 4 + col * (buildingW - 8) / cols,
                top + 6 + row * (buildingH - 12) / rows,
                Math.max(2, buildingW / cols * 0.42),
                Math.max(2, buildingH / rows * 0.42)
              );
            }
          }
        }
        cursor += buildingW + w * rngRange(rng, 0.004, 0.02);
      }
    });
    fillRectColor(ctx, x, groundY - Math.max(2, h * 0.018), w,
      Math.max(2, h * 0.018), darken(palette.near, 0.25));
  }

  function paintDesertScene(ctx, x, y, w, h, palette, rng) {
    hillLayer(ctx, x, y, w, h, y + h * 0.66, withAlpha(palette.far, 0.55), rng);
    hillLayer(ctx, x, y, w, h, y + h * 0.8, withAlpha(palette.far, 0.85), rng);
    hillLayer(ctx, x, y, w, h, y + h * 0.94, palette.near, rng);
    ctx.strokeStyle = colorToCss(withAlpha('#ffffff', 0.4));
    ctx.lineWidth = Math.max(1, h * 0.006);
    for (var i = 0; i < 5; i++) {
      var duneY = y + h * rngRange(rng, 0.68, 0.96);
      ctx.beginPath();
      ctx.moveTo(x + rng() * w * 0.3, duneY);
      ctx.quadraticCurveTo(x + w * 0.55, duneY - h * 0.045, x + w, duneY);
      ctx.stroke();
    }
    var cacti = rngInt(rng, 2, 4);
    for (var c = 0; c < cacti; c++) {
      var cx = x + w * rngRange(rng, 0.1, 0.9);
      var baseY = y + h * rngRange(rng, 0.9, 0.99);
      var size = Math.min(w, h) * rngRange(rng, 0.14, 0.24);
      ctx.strokeStyle = '#15803d';
      ctx.lineWidth = Math.max(3, size * 0.13);
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(cx, baseY);
      ctx.lineTo(cx, baseY - size);
      ctx.moveTo(cx, baseY - size * 0.55);
      ctx.lineTo(cx - size * 0.32, baseY - size * 0.55);
      ctx.lineTo(cx - size * 0.32, baseY - size * 0.82);
      ctx.moveTo(cx, baseY - size * 0.42);
      ctx.lineTo(cx + size * 0.32, baseY - size * 0.42);
      ctx.lineTo(cx + size * 0.32, baseY - size * 0.72);
      ctx.stroke();
    }
  }

  function paintAbstractScene(ctx, x, y, w, h, palette, rng) {
    var shapes = rngInt(rng, 7, 12);
    var colors = [palette.far, palette.near, palette.accent, palette.skyBottom];
    for (var i = 0; i < shapes; i++) {
      var cx = x + rng() * w;
      var cy = y + rng() * h;
      var size = Math.min(w, h) * rngRange(rng, 0.08, 0.34);
      ctx.fillStyle = colorToCss(withAlpha(rngPick(rng, colors), rngRange(rng, 0.28, 0.72)));
      var kind = rngInt(rng, 0, 3);
      if (kind === 0) {
        circlePath(ctx, cx, cy, size / 2);
        ctx.fill();
      } else if (kind === 1) {
        roundRectPath(ctx, cx - size / 2, cy - size / 3, size, size * 0.66, size * 0.16);
        ctx.fill();
      } else if (kind === 2) {
        polygonPath(ctx, [
          [cx, cy - size / 2],
          [cx + size / 2, cy + size / 2],
          [cx - size / 2, cy + size / 2]
        ]);
        ctx.fill();
      } else {
        ctx.strokeStyle = ctx.fillStyle;
        ctx.lineWidth = Math.max(2, size * 0.07);
        ctx.beginPath();
        ctx.arc(cx, cy, size / 2, rng() * Math.PI, rng() * Math.PI + Math.PI);
        ctx.stroke();
      }
    }
    ctx.strokeStyle = colorToCss(withAlpha(palette.near, 0.55));
    ctx.lineWidth = Math.max(1.5, Math.min(w, h) * 0.01);
    ctx.beginPath();
    ctx.moveTo(x, y + h * rngRange(rng, 0.55, 0.9));
    for (var segment = 1; segment <= 4; segment++) {
      ctx.lineTo(x + w * segment / 4, y + h * rngRange(rng, 0.25, 0.9));
    }
    ctx.stroke();
  }

  function paintSceneLabel(ctx, x, y, w, h, label) {
    var text = trim(label);
    if (!text || w < 54 || h < 30) return;
    var fontSize = clamp(Math.min(w, h) * 0.09, 10, 15);
    var display = truncateText(text, Math.max(6, Math.floor(w / (fontSize * 0.62))));
    var textW = estimateTextWidth(display, fontSize, 600, false);
    var plateW = Math.min(w - 12, textW + 16);
    var plateH = fontSize + 10;
    var plateX = x + (w - plateW) / 2;
    var plateY = y + h - plateH - 7;
    ctx.fillStyle = 'rgba(15,23,42,0.58)';
    roundRectPath(ctx, plateX, plateY, plateW, plateH, plateH / 2);
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.font = '600 ' + round2(fontSize) + 'px "Segoe UI", "Microsoft JhengHei", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(display, x + w / 2, plateY + plateH / 2 + 0.5);
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
  }

  /* placeholderScene(ctx,x,y,w,h,seed,label)
   * seed 決定 variant 與色盤；同一 URL 永遠畫同一張替代圖。 */
  function placeholderScene(ctx, x, y, w, h, seed, label) {
    if (!ctx || w <= 0 || h <= 0) return;
    var numericSeed = isNum(seed) ? Math.floor(seed) : hashString(str(seed || label || 'image'));
    var rng = makeRng(numericSeed);
    var palette = paletteForSeed(numericSeed);
    var variant = sceneVariantForSeed(numericSeed);
    var night = palette.name === 'night' || palette.name === 'indigo';
    ctx.save();
    rectPath(ctx, x, y, w, h);
    if (typeof ctx.clip === 'function') ctx.clip();
    paintSky(ctx, x, y, w, h, palette);
    if (night) paintStars(ctx, x, y, w, h, palette, rng, 42);
    paintCelestial(ctx, x, y, w, h, palette, rng, night);
    if (!night && variant !== 'abstract') {
      paintClouds(ctx, x, y, w, h, palette, rng, rngInt(rng, 2, 4));
    }
    if (variant === 'mountains') paintMountainsScene(ctx, x, y, w, h, palette, rng);
    else if (variant === 'ocean') paintOceanScene(ctx, x, y, w, h, palette, rng);
    else if (variant === 'forest') paintForestScene(ctx, x, y, w, h, palette, rng);
    else if (variant === 'city') paintCityScene(ctx, x, y, w, h, palette, rng);
    else if (variant === 'desert') paintDesertScene(ctx, x, y, w, h, palette, rng);
    else paintAbstractScene(ctx, x, y, w, h, palette, rng);
    if (!night && variant !== 'city' && variant !== 'abstract') {
      paintBirds(ctx, x, y, w, h, palette.near, rng, rngInt(rng, 2, 5));
    }
    paintSceneLabel(ctx, x, y, w, h, label);
    ctx.restore();
  }

  /* ================================================================
   * 15. Display list 建構：painting order 分層
   *
   * 近似 CSS painting order（單一 stacking context 內）：
   *   bucket 1：負 z-index positioned
   *   bucket 2：一般 block 背景／邊框（sub 0）與其內容（sub 4）
   *   bucket 3：float
   *   bucket 4：inline 內容（併入 bucket 2 的 sub 4）
   *   bucket 5：positioned z-index auto / 0
   *   bucket 6：正 z-index positioned（依 z 排序）
   * opacity 以 op.alpha 累乘、overflow 以 op.clip 交集、
   * transform 以 op.transform 累積，避免 save/restore 包裹與分層排序衝突。
   * ================================================================ */

  function addOp(ops, env, op) {
    op.alpha = env && isNum(env.alpha) ? env.alpha : 1;
    if (env && env.clip) op.clip = env.clip;
    if (env && env.transform) op.transform = env.transform;
    if (env && env.node && op.node === undefined) op.node = env.node;
    if (env && env.box && op.box === undefined) op.box = env.box;
    ops.push(op);
    return op;
  }

  function envForBox(box, state, opts) {
    var node = box.node || null;
    var computed = computedOf(node);
    if (box.computed) computed = box.computed;
    return {
      box: box,
      node: node,
      tag: tagOf(node),
      computed: computed,
      opts: opts,
      alpha: state.alpha,
      clip: state.clip,
      transform: state.transform,
      visibility: state.visibility,
      fontSize: fontSizeOf(computed, 16),
      color: str(cssValue(computed, 'color', '#000000')) || '#000000'
    };
  }

  function collectEntries(box, state, opts, entries, counter) {
    if (!box || typeof box !== 'object') return;
    var node = box.node || null;
    var computed = computedOf(node);
    if (box.computed) computed = box.computed;
    if (displayOf(box, computed) === 'none') return;
    var visibility = cssValue(computed, 'visibility', '');
    var effectiveVisibility = visibility ? lower(visibility) : state.visibility;
    var alpha = state.alpha * opacityOf(computed);
    var transform = state.transform;
    var parsedTransform = parseTransform(
      cssValue(computed, 'transform', ''),
      num(box.width), num(box.height), fontSizeOf(computed, 16)
    );
    if (parsedTransform) {
      var around = matrixAroundOrigin(parsedTransform, transformOriginOf(computed, box));
      transform = transform ? multiplyMatrix(transform, around) : around;
    }
    var clip = state.clip;
    if (box.clip) {
      var clipRect = rect(
        num(box.clip.x), num(box.clip.y),
        num(box.clip.w !== undefined ? box.clip.w : box.clip.width),
        num(box.clip.h !== undefined ? box.clip.h : box.clip.height)
      );
      clip = intersectRects(clip, clipRect);
    }
    var overflow = overflowOf(box, computed);
    if (clipsOverflow(overflow.x) || clipsOverflow(overflow.y)) {
      var paddingBox = paddingRectOf(box);
      if (clipsOverflow(overflow.x) && !clipsOverflow(overflow.y)) {
        paddingBox = rect(paddingBox.x, -100000, paddingBox.w, 200000);
      }
      if (clipsOverflow(overflow.y) && !clipsOverflow(overflow.x)) {
        paddingBox = rect(-100000, paddingBox.y, 200000, paddingBox.h);
      }
      clip = intersectRects(clip, paddingBox);
    }
    var bucket = state.bucket;
    var z = state.z;
    var positioned = isPositioned(computed) || box.positioned;
    var ownZ = zIndexOf(box, computed);
    if (positioned && ownZ !== null) {
      bucket = ownZ < 0 ? 1 : (ownZ > 0 ? 6 : 5);
      z = ownZ;
    } else if (positioned && state.bucket <= 3) {
      bucket = 5;
      z = 0;
    } else if (floatOf(box, computed) !== 'none' && state.bucket <= 2) {
      bucket = 3;
      z = 0;
    }
    var childState = {
      alpha: alpha,
      clip: clip,
      transform: transform,
      visibility: effectiveVisibility,
      bucket: bucket,
      z: z
    };
    var env = envForBox(box, childState, opts);
    var order = counter.value++;
    if (effectiveVisibility === 'visible' && alpha > 0) {
      entries.push({
        bucket: bucket, z: z, sub: 0, order: order, box: box, env: env,
        kind: 'self'
      });
      entries.push({
        bucket: bucket, z: z, sub: bucket === 3 ? 1 : 4, order: order,
        box: box, env: env, kind: 'content'
      });
    }
    var children = boxChildren(box);
    for (var i = 0; i < children.length; i++) {
      collectEntries(children[i], childState, opts, entries, counter);
    }
  }

  function compareEntries(a, b) {
    if (a.bucket !== b.bucket) return a.bucket - b.bucket;
    if (a.z !== b.z) return a.z - b.z;
    if (a.sub !== b.sub) return a.sub - b.sub;
    return a.order - b.order;
  }

  function backgroundAreaFor(box, computed, kind) {
    var clipValue = lower(cssValue(computed, kind, 'border-box'));
    if (clipValue === 'padding-box') return paddingRectOf(box);
    if (clipValue === 'content-box') return contentRectOf(box);
    if (clipValue === 'text') return contentRectOf(box);
    return rectFromBox(box);
  }

  function radiiForArea(box, computed, area, fontSize) {
    var radii = radiiFromComputed(computed, box.width, box.height, fontSize);
    var insetX = area.x - box.x;
    var insetY = area.y - box.y;
    if (insetX > 0 || insetY > 0) {
      ['tl', 'tr', 'br', 'bl'].forEach(function (corner) {
        radii[corner].x = Math.max(0, radii[corner].x - insetX);
        radii[corner].y = Math.max(0, radii[corner].y - insetY);
      });
    }
    return clampRadii(radii, area.w, area.h);
  }

  function emitShadowOps(ops, env, inset) {
    var shadows = parseBoxShadow(
      cssValue(env.computed, 'box-shadow', ''), env.fontSize);
    var box = env.box;
    var radii = radiiFromComputed(env.computed, box.width, box.height, env.fontSize);
    shadows.forEach(function (shadow) {
      if (!!shadow.inset !== !!inset) return;
      addOp(ops, env, {
        op: 'shadow',
        x: box.x + shadow.offsetX - shadow.spread,
        y: box.y + shadow.offsetY - shadow.spread,
        w: box.width + shadow.spread * 2,
        h: box.height + shadow.spread * 2,
        radii: radii,
        color: shadow.color,
        blur: shadow.blur,
        offsetX: shadow.offsetX,
        offsetY: shadow.offsetY,
        spread: shadow.spread,
        inset: shadow.inset,
        boxX: box.x, boxY: box.y, boxW: box.width, boxH: box.height
      });
    });
  }

  function emitBackgroundOps(ops, env) {
    var box = env.box;
    var computed = env.computed;
    if (box.width <= 0 || box.height <= 0) return;
    if (env.tag === 'td' || env.tag === 'th') {
      var emptyCells = lower(cssValue(computed, 'empty-cells', 'show'));
      if (emptyCells === 'hide' && !trim(textOfNode(env.node)) &&
          !boxChildren(box).length) {
        return;
      }
    }
    var area = backgroundAreaFor(box, computed, 'background-clip');
    var radii = radiiForArea(box, computed, area, env.fontSize);
    var colorValue = backgroundColorOf(computed);
    if (!colorValue && UA_PAINT_DEFAULTS[env.tag] &&
        !isFormControlBox(box) && env.tag !== 'img') {
      colorValue = UA_PAINT_DEFAULTS[env.tag].background;
    }
    if (colorValue && !isTransparentColor(colorValue)) {
      addOp(ops, env, {
        op: radiiAreZero(radii) ? 'rect' : 'roundRect',
        x: area.x, y: area.y, w: area.w, h: area.h,
        radii: radii,
        fill: colorToCss(parseColor(colorValue, env.color) || colorValue)
      });
    }
    var layers = parseBackgroundLayers(computed);
    var originArea = backgroundAreaFor(box, computed, 'background-origin');
    for (var i = layers.length - 1; i >= 0; i--) {
      emitBackgroundLayer(ops, env, layers[i], originArea, area, radii);
    }
  }

  function emitBackgroundLayer(ops, env, layer, originArea, clipArea, radii) {
    if (layer.gradient) {
      addOp(ops, env, {
        op: 'gradient',
        x: clipArea.x, y: clipArea.y, w: clipArea.w, h: clipArea.h,
        radii: radii,
        gradient: layer.gradient,
        fill: layer.gradient.stops.length
          ? colorToCss(layer.gradient.stops[0].color) : 'transparent'
      });
      return;
    }
    if (!layer.url) return;
    var seed = hashString(layer.url);
    var naturalW = 320;
    var naturalH = 240;
    var size = resolveBackgroundSize(layer.size, originArea.w, originArea.h, naturalW, naturalH);
    var repeat = layer.repeat || 'repeat';
    var repeatX = repeat === 'repeat' || repeat === 'repeat-x' || repeat === 'space' || repeat === 'round';
    var repeatY = repeat === 'repeat' || repeat === 'repeat-y' || repeat === 'space' || repeat === 'round';
    if (lower(layer.size) === 'cover' || lower(layer.size) === 'contain') {
      repeatX = false;
      repeatY = false;
    }
    var position = resolveBackgroundPosition(layer.position, originArea, size.w, size.h);
    var startX = position.x;
    var startY = position.y;
    if (repeatX && size.w > 0) {
      while (startX > clipArea.x) startX -= size.w;
      while (startX + size.w <= clipArea.x) startX += size.w;
    }
    if (repeatY && size.h > 0) {
      while (startY > clipArea.y) startY -= size.h;
      while (startY + size.h <= clipArea.y) startY += size.h;
    }
    var layerClip = intersectRects(env.clip, clipArea);
    var count = 0;
    for (var ty = startY; ty < clipArea.y + clipArea.h && count < 256; ty += size.h) {
      for (var tx = startX; tx < clipArea.x + clipArea.w && count < 256; tx += size.w) {
        var tileEnv = {
          box: env.box, node: env.node, tag: env.tag, computed: env.computed,
          opts: env.opts, alpha: env.alpha, clip: layerClip,
          transform: env.transform, visibility: env.visibility,
          fontSize: env.fontSize, color: env.color
        };
        addOp(ops, tileEnv, {
          op: 'image',
          x: tx, y: ty, w: size.w, h: size.h,
          seed: seed,
          variant: sceneVariantForSeed(seed),
          label: labelFromUrl(layer.url),
          src: layer.url,
          background: true
        });
        count++;
        if (!repeatX) break;
      }
      if (!repeatY) break;
    }
  }

  function labelFromUrl(url) {
    var s = str(url);
    if (startsWith(s, 'data:')) return '內嵌圖片';
    var clean = s.split(/[?#]/)[0];
    var parts = clean.split('/').filter(Boolean);
    var last = parts.length ? parts[parts.length - 1] : s;
    try {
      last = decodeURIComponent(last);
    } catch (err) {
      /* 保持原字串 */
    }
    return truncateText(last, 42);
  }

  function borderSidePolygon(box, specs, side) {
    var x = box.x;
    var y = box.y;
    var right = box.x + box.width;
    var bottom = box.y + box.height;
    var t = specs.top.width;
    var r = specs.right.width;
    var b = specs.bottom.width;
    var l = specs.left.width;
    if (side === 'top') {
      return [[x, y], [right, y], [right - r, y + t], [x + l, y + t]];
    }
    if (side === 'right') {
      return [[right, y], [right, bottom], [right - r, bottom - b], [right - r, y + t]];
    }
    if (side === 'bottom') {
      return [[right, bottom], [x, bottom], [x + l, bottom - b], [right - r, bottom - b]];
    }
    return [[x, bottom], [x, y], [x + l, y + t], [x + l, bottom - b]];
  }

  function borderSideCenterLine(box, spec, side) {
    var half = spec.width / 2;
    if (side === 'top') {
      return { x1: box.x, y1: box.y + half, x2: box.x + box.width, y2: box.y + half };
    }
    if (side === 'right') {
      return {
        x1: box.x + box.width - half, y1: box.y,
        x2: box.x + box.width - half, y2: box.y + box.height
      };
    }
    if (side === 'bottom') {
      return {
        x1: box.x, y1: box.y + box.height - half,
        x2: box.x + box.width, y2: box.y + box.height - half
      };
    }
    return { x1: box.x + half, y1: box.y, x2: box.x + half, y2: box.y + box.height };
  }

  function emitBorderSide(ops, env, specs, side) {
    var spec = specs[side];
    var styleSpec = BORDER_STYLES[spec.style] || BORDER_STYLES.solid;
    if (!styleSpec.draws || spec.width <= 0) return;
    var box = env.box;
    var color = colorToCss(parseColor(spec.color, env.color) || spec.color);
    if (styleSpec.double && spec.width >= 3) {
      var third = spec.width / 3;
      [third / 2, spec.width - third / 2].forEach(function (offset) {
        var line = borderSideCenterLine(box, { width: offset * 2 }, side);
        addOp(ops, env, {
          op: 'line',
          x1: line.x1, y1: line.y1, x2: line.x2, y2: line.y2,
          x: Math.min(line.x1, line.x2), y: Math.min(line.y1, line.y2),
          w: Math.abs(line.x2 - line.x1), h: Math.abs(line.y2 - line.y1),
          stroke: color,
          lineWidth: Math.max(1, third)
        });
      });
      return;
    }
    if (styleSpec.relief) {
      var colors = reliefColors(color, styleSpec.relief, side);
      var polygon = borderSidePolygon(box, specs, side);
      var innerSpecs = {
        top: { width: specs.top.width / 2 },
        right: { width: specs.right.width / 2 },
        bottom: { width: specs.bottom.width / 2 },
        left: { width: specs.left.width / 2 }
      };
      var innerPolygon = borderSidePolygon(box, innerSpecs, side);
      addOp(ops, env, {
        op: 'polygon', points: polygon,
        x: box.x, y: box.y, w: box.width, h: box.height,
        fill: colorToCss(colors[0])
      });
      addOp(ops, env, {
        op: 'polygon', points: innerPolygon,
        x: box.x, y: box.y, w: box.width, h: box.height,
        fill: colorToCss(colors[1])
      });
      return;
    }
    if (styleSpec.dash) {
      var dashLine = borderSideCenterLine(box, spec, side);
      var scale = Math.max(1, spec.width);
      addOp(ops, env, {
        op: 'line',
        x1: dashLine.x1, y1: dashLine.y1, x2: dashLine.x2, y2: dashLine.y2,
        x: Math.min(dashLine.x1, dashLine.x2),
        y: Math.min(dashLine.y1, dashLine.y2),
        w: Math.abs(dashLine.x2 - dashLine.x1),
        h: Math.abs(dashLine.y2 - dashLine.y1),
        stroke: color,
        lineWidth: spec.width,
        dash: styleSpec.dash.map(function (d) { return d * scale / 2; }),
        lineCap: styleSpec.roundCap ? 'round' : 'butt'
      });
      return;
    }
    addOp(ops, env, {
      op: 'polygon',
      points: borderSidePolygon(box, specs, side),
      x: box.x, y: box.y, w: box.width, h: box.height,
      fill: color
    });
  }

  function emitBorderOps(ops, env) {
    var box = env.box;
    if (box.width <= 0 || box.height <= 0) return;
    var specs = borderSpecsOf(env.computed, env.fontSize, env.color);
    var sides = ['top', 'right', 'bottom', 'left'];
    var anyBorder = sides.some(function (side) {
      return specs[side].width > 0 &&
        BORDER_STYLES[specs[side].style].draws;
    });
    if (!anyBorder) return;
    var radii = radiiFromComputed(env.computed, box.width, box.height, env.fontSize);
    var first = specs.top;
    var uniform = sides.every(function (side) {
      return Math.abs(specs[side].width - first.width) < 0.01 &&
        specs[side].style === first.style &&
        lower(specs[side].color) === lower(first.color);
    });
    if (uniform && !radiiAreZero(radii) &&
        (first.style === 'solid' || first.style === 'dashed' ||
         first.style === 'dotted' || first.style === 'double')) {
      var inset = first.width / 2;
      var styleSpec = BORDER_STYLES[first.style];
      var op = {
        op: 'roundRect',
        x: box.x + inset, y: box.y + inset,
        w: Math.max(0, box.width - first.width),
        h: Math.max(0, box.height - first.width),
        radii: radiiForArea(box, env.computed,
          rect(box.x + inset, box.y + inset, box.width, box.height), env.fontSize),
        stroke: colorToCss(parseColor(first.color, env.color) || first.color),
        lineWidth: first.width
      };
      if (styleSpec.dash) {
        op.dash = styleSpec.dash.map(function (d) {
          return d * Math.max(1, first.width) / 2;
        });
        op.lineCap = styleSpec.roundCap ? 'round' : 'butt';
      }
      addOp(ops, env, op);
      if (first.style === 'double' && first.width >= 3) {
        var innerInset = first.width * 5 / 6;
        addOp(ops, env, {
          op: 'roundRect',
          x: box.x + innerInset, y: box.y + innerInset,
          w: Math.max(0, box.width - innerInset * 2),
          h: Math.max(0, box.height - innerInset * 2),
          radii: radii,
          stroke: op.stroke,
          lineWidth: Math.max(1, first.width / 3)
        });
      }
      return;
    }
    sides.forEach(function (side) {
      emitBorderSide(ops, env, specs, side);
    });
  }

  function emitOutlineOps(ops, env) {
    var computed = env.computed;
    var style = lower(cssValue(computed, 'outline-style', ''));
    var shorthand = trim(cssValue(computed, 'outline', ''));
    var widthRaw = cssValue(computed, 'outline-width', '');
    var colorRaw = cssValue(computed, 'outline-color', '');
    if (shorthand && lower(shorthand) !== 'none') {
      splitTokens(shorthand).forEach(function (token) {
        var t = lower(token);
        if (has(BORDER_STYLES, t) || t === 'auto') style = t;
        else if (parseColor(token)) colorRaw = colorRaw || token;
        else if (parseLength(token, { fontSize: env.fontSize }) !== null) {
          widthRaw = widthRaw || token;
        }
      });
    }
    var focused = env.opts && env.opts.focusNode && env.opts.focusNode === env.node;
    if ((!style || style === 'none') && focused && isFormControlBox(env.box)) {
      style = 'solid';
      widthRaw = widthRaw || '2px';
      colorRaw = colorRaw || '#2563eb';
    }
    if (!style || style === 'none' || style === 'hidden') return;
    var width = widthRaw === '' ? 2 : lengthOr(widthRaw, 2, { fontSize: env.fontSize });
    if (width <= 0) return;
    var offset = lengthOr(cssValue(computed, 'outline-offset', '0'), 0,
      { fontSize: env.fontSize });
    var box = env.box;
    var expand = offset + width / 2;
    var radii = radiiFromComputed(computed, box.width, box.height, env.fontSize);
    var styleSpec = BORDER_STYLES[style] || BORDER_STYLES.solid;
    var op = {
      op: radiiAreZero(radii) ? 'rect' : 'roundRect',
      x: box.x - expand, y: box.y - expand,
      w: box.width + expand * 2, h: box.height + expand * 2,
      radii: radii,
      stroke: colorToCss(parseColor(colorRaw || env.color, env.color) || '#2563eb'),
      lineWidth: width
    };
    if (styleSpec.dash) {
      op.dash = styleSpec.dash.map(function (d) { return d * Math.max(1, width) / 2; });
    }
    addOp(ops, env, op);
  }

  function emitSelfOps(ops, env) {
    var box = env.box;
    if (box.width < 0 || box.height < 0) return;
    emitShadowOps(ops, env, false);
    if (!isFormControlBox(box)) {
      emitBackgroundOps(ops, env);
      emitBorderOps(ops, env);
    }
    emitShadowOps(ops, env, true);
    emitOutlineOps(ops, env);
  }

  /* ================================================================
   * 16. 文字內容：line items、裝飾、選取與尋找高亮
   * ================================================================ */

  function textDecorationOf(computed, tag) {
    var line = lower(cssValue(computed, 'text-decoration-line', ''));
    var shorthand = lower(cssValue(computed, 'text-decoration', ''));
    var source = line || shorthand;
    var decorations = {
      underline: source.indexOf('underline') !== -1,
      overline: source.indexOf('overline') !== -1,
      lineThrough: source.indexOf('line-through') !== -1,
      style: 'solid',
      color: '',
      thickness: 0
    };
    ['solid', 'double', 'dotted', 'dashed', 'wavy'].forEach(function (style) {
      if (source.indexOf(style) !== -1) decorations.style = style;
    });
    splitTokens(shorthand).forEach(function (token) {
      if (parseColor(token)) decorations.color = token;
      var len = parseLength(token, {});
      if (len !== null && len > 0 && len < 20) decorations.thickness = len;
    });
    if (!source && UA_PAINT_DEFAULTS[tag]) {
      var ua = UA_PAINT_DEFAULTS[tag].textDecoration;
      decorations.underline = ua === 'underline';
      decorations.lineThrough = ua === 'line-through';
      if (ua === 'dotted') {
        decorations.underline = true;
        decorations.style = 'dotted';
      }
    }
    return decorations;
  }

  function itemFont(item, env) {
    if (item.font) return item.font;
    var itemComputed = computedOf(item.node);
    if (cssValue(itemComputed, 'font-size', '') !== '' ||
        cssValue(itemComputed, 'font-family', '') !== '') {
      return fontString(itemComputed);
    }
    return fontString(env.computed);
  }

  function itemColor(item, env) {
    if (item.color) return item.color;
    var itemComputed = computedOf(item.node);
    var color = cssValue(itemComputed, 'color', '');
    if (color) return color;
    return env.color;
  }

  function itemBaseline(item, line, fontSize) {
    if (isNum(item.baseline)) return item.baseline;
    if (isNum(item.baselineY)) return item.baselineY;
    var top = isNum(item.y) ? item.y : (line ? line.y : 0);
    var height = isNum(item.height) ? item.height
      : (line && isNum(line.height) ? line.height : fontSize * 1.2);
    return top + Math.min(height, fontSize * 1.2) * 0.82;
  }

  function subItemRect(item, start, end, font) {
    var text = str(item.text);
    var parsed = parseFontString(font);
    var fullEstimate = estimateTextWidth(text, parsed.size, parsed.weight, parsed.monospace);
    var itemWidth = isNum(item.width) && item.width > 0 ? item.width : fullEstimate;
    var scale = fullEstimate > 0 ? itemWidth / fullEstimate : 1;
    var safeStart = clamp(Math.floor(num(start)), 0, text.length);
    var safeEnd = clamp(Math.floor(num(end, text.length)), safeStart, text.length);
    var before = estimateTextWidth(text.slice(0, safeStart),
      parsed.size, parsed.weight, parsed.monospace) * scale;
    var inside = estimateTextWidth(text.slice(safeStart, safeEnd),
      parsed.size, parsed.weight, parsed.monospace) * scale;
    return {
      x: num(item.x) + before,
      w: Math.max(inside, safeEnd > safeStart ? 1 : 2),
      start: safeStart,
      end: safeEnd
    };
  }

  function emitFindHighlights(ops, env, line, item, font, fontSize) {
    var matches = env.opts && env.opts.findMatches;
    if (!Array.isArray(matches) || !matches.length) return;
    var activeIndex = env.opts.activeFindIndex !== undefined
      ? env.opts.activeFindIndex
      : env.opts.findActiveIndex;
    matches.forEach(function (match, index) {
      if (!match) return;
      var sameItem = match.item === item;
      var sameNode = match.node && item.node && match.node === item.node;
      var sameBoxLine = match.box === env.box && match.line === line &&
        (!match.item || match.item === item);
      if (!sameItem && !sameNode && !sameBoxLine) return;
      var start = match.start !== undefined ? match.start : match.startOffset;
      var end = match.end !== undefined ? match.end : match.endOffset;
      var sub = subItemRect(item, start || 0,
        end === undefined ? str(item.text).length : end, font);
      var active = match.active || index === activeIndex;
      addOp(ops, env, {
        op: 'rect',
        x: sub.x,
        y: isNum(item.y) ? item.y : line.y,
        w: sub.w,
        h: isNum(item.height) ? item.height : (line.height || fontSize * 1.2),
        fill: active ? 'rgba(249,115,22,0.78)' : 'rgba(250,204,21,0.72)',
        findMatch: true,
        activeFindMatch: !!active
      });
    });
  }

  function emitSelectionHighlight(ops, env, line, item, font, fontSize) {
    var selection = env.opts && env.opts.selection;
    if (!selection) return;
    var selNode = selection.node || selection.startNode || selection.anchorNode;
    if (!selNode || !item.node || selNode !== item.node) return;
    var start = selection.start !== undefined ? selection.start
      : (selection.startOffset !== undefined ? selection.startOffset : selection.anchorOffset);
    var end = selection.end !== undefined ? selection.end
      : (selection.endOffset !== undefined ? selection.endOffset : selection.focusOffset);
    if (start === undefined || end === undefined) return;
    if (end < start) {
      var swap = start;
      start = end;
      end = swap;
    }
    var sub = subItemRect(item, start, end, font);
    if (sub.end <= sub.start) return;
    addOp(ops, env, {
      op: 'rect',
      x: sub.x,
      y: isNum(item.y) ? item.y : line.y,
      w: sub.w,
      h: isNum(item.height) ? item.height : (line.height || fontSize * 1.2),
      fill: 'rgba(37,99,235,0.38)',
      selection: true
    });
  }

  function emitDecorationLines(ops, env, item, line, baseline, fontSize, color, decorations) {
    var x = num(item.x);
    var width = isNum(item.width) ? item.width : 0;
    if (width <= 0) return;
    var thickness = decorations.thickness ||
      Math.max(1, fontSize * 0.06);
    var decoColor = colorToCss(
      parseColor(decorations.color || color, color) || color);
    var lines = [];
    if (decorations.underline) lines.push(baseline + fontSize * 0.14);
    if (decorations.overline) lines.push(baseline - fontSize * 0.92);
    if (decorations.lineThrough) lines.push(baseline - fontSize * 0.32);
    lines.forEach(function (y) {
      if (decorations.style === 'wavy') {
        var points = [];
        var wavelength = Math.max(4, fontSize * 0.32);
        var amplitude = Math.max(1, fontSize * 0.07);
        for (var px = 0; px <= width; px += wavelength / 2) {
          points.push([
            x + px,
            y + ((Math.round(px / (wavelength / 2)) % 2) ? amplitude : -amplitude)
          ]);
        }
        addOp(ops, env, {
          op: 'path', points: points,
          x: x, y: y - amplitude, w: width, h: amplitude * 2,
          stroke: decoColor, lineWidth: thickness
        });
        return;
      }
      var op = {
        op: 'line',
        x1: x, y1: y, x2: x + width, y2: y,
        x: x, y: y, w: width, h: thickness,
        stroke: decoColor,
        lineWidth: thickness
      };
      if (decorations.style === 'dashed') op.dash = [fontSize * 0.32, fontSize * 0.2];
      if (decorations.style === 'dotted') {
        op.dash = [thickness, thickness * 2];
        op.lineCap = 'round';
      }
      addOp(ops, env, op);
      if (decorations.style === 'double') {
        addOp(ops, env, {
          op: 'line',
          x1: x, y1: y + thickness * 2.2,
          x2: x + width, y2: y + thickness * 2.2,
          x: x, y: y + thickness * 2.2, w: width, h: thickness,
          stroke: decoColor,
          lineWidth: thickness
        });
      }
    });
    void line;
  }

  function emitTextItem(ops, env, line, item) {
    var text = str(item.text);
    if (!text) return;
    var font = itemFont(item, env);
    var parsedFont = parseFontString(font);
    var fontSize = parsedFont.size || env.fontSize;
    var color = itemColor(item, env);
    var itemComputed = computedOf(item.node);
    var mergedComputed = cssValue(itemComputed, 'color', '') !== '' ||
      cssValue(itemComputed, 'text-decoration', '') !== ''
      ? itemComputed : env.computed;
    var decorations = textDecorationOf(mergedComputed, tagOf(item.node) || env.tag);
    var hovered = env.opts && env.opts.hoverNode &&
      (env.opts.hoverNode === item.node || env.opts.hoverNode === env.node);
    if (hovered && env.tag === 'a') decorations.underline = true;
    emitFindHighlights(ops, env, line, item, font, fontSize);
    emitSelectionHighlight(ops, env, line, item, font, fontSize);
    var baseline = itemBaseline(item, line, fontSize);
    var shadows = parseTextShadow(
      cssValue(mergedComputed, 'text-shadow', ''), fontSize);
    var letterSpacing = lengthOr(
      cssValue(mergedComputed, 'letter-spacing', '0'), 0, { fontSize: fontSize });
    var op = {
      op: 'text',
      x: num(item.x),
      y: isNum(item.y) ? item.y : line.y,
      w: isNum(item.width) ? item.width
        : estimateTextWidth(text, fontSize, parsedFont.weight, parsedFont.monospace),
      h: isNum(item.height) ? item.height : (line.height || fontSize * 1.2),
      text: text,
      font: font,
      fill: colorToCss(parseColor(color, env.color) || color),
      baselineY: baseline,
      textShadows: shadows,
      letterSpacing: letterSpacing,
      node: item.node || env.node,
      lineItem: item
    };
    var strokeWidth = lengthOr(
      cssValue(mergedComputed, '-webkit-text-stroke-width', '0'), 0, {});
    if (strokeWidth > 0) {
      op.stroke = colorToCss(parseColor(
        cssValue(mergedComputed, '-webkit-text-stroke-color', color), color) || color);
      op.lineWidth = strokeWidth;
    }
    addOp(ops, env, op);
    emitDecorationLines(ops, env, item, line, baseline, fontSize, color, decorations);
  }

  function emitLineOps(ops, env) {
    var lines = env.box.lines;
    if (!Array.isArray(lines)) return;
    lines.forEach(function (line) {
      var items = line && Array.isArray(line.items) ? line.items : [];
      items.forEach(function (item) {
        emitTextItem(ops, env, line, item);
      });
    });
  }

  function hasTextLines(box) {
    if (!box) return false;
    if (Array.isArray(box.lines) && box.lines.some(function (line) {
      return line && Array.isArray(line.items) && line.items.length;
    })) return true;
    return boxChildren(box).some(hasTextLines);
  }

  function emitMarkerOps(ops, env) {
    var box = env.box;
    var marker = box.marker;
    var style = lower(cssValue(env.computed, 'list-style-type', ''));
    if (!marker && env.tag !== 'li' && env.tag !== 'summary') return;
    if (style === 'none' && !marker) return;
    if (!style) style = env.tag === 'summary' ? 'disclosure-closed' : 'disc';
    var spec = MARKER_STYLES[style] || MARKER_STYLES.disc;
    var content = contentRectOf(box);
    var fontSize = env.fontSize;
    var markerX = content.x - fontSize * 1.35;
    var markerY = content.y;
    var markerW = fontSize * 1.1;
    var markerH = fontSize * 1.2;
    var index = 1;
    var markerText = '';
    if (isPlainObject(marker)) {
      if (isNum(marker.x)) markerX = marker.x;
      if (isNum(marker.y)) markerY = marker.y;
      if (isNum(marker.width)) markerW = marker.width;
      if (isNum(marker.height)) markerH = marker.height;
      if (marker.style) {
        style = lower(marker.style);
        spec = MARKER_STYLES[style] || spec;
      }
      if (isNum(marker.index)) index = marker.index;
      if (marker.text) markerText = str(marker.text);
    } else if (typeof marker === 'string') {
      markerText = marker;
    }
    if (env.tag === 'summary') {
      var open = hasAttr(env.node && env.node.parentNode, 'open') ||
        hasAttr(env.node, 'open');
      style = open ? 'disclosure-open' : 'disclosure-closed';
      spec = MARKER_STYLES[style];
      markerX = box.x + 4;
      markerW = fontSize;
    }
    var color = colorToCss(parseColor(env.color) || env.color);
    var centerX = markerX + markerW / 2;
    var centerY = markerY + markerH / 2;
    if (spec.kind === 'bullet' || spec.kind === 'ring') {
      addOp(ops, env, {
        op: 'circle',
        x: centerX - fontSize * spec.scale / 2,
        y: centerY - fontSize * spec.scale / 2,
        w: fontSize * spec.scale,
        h: fontSize * spec.scale,
        cx: centerX, cy: centerY, r: fontSize * spec.scale / 2,
        fill: spec.kind === 'bullet' ? color : 'transparent',
        stroke: spec.kind === 'ring' ? color : undefined,
        lineWidth: spec.kind === 'ring' ? Math.max(1, fontSize * 0.07) : undefined,
        marker: true
      });
      return;
    }
    if (spec.kind === 'square') {
      var size = fontSize * spec.scale;
      addOp(ops, env, {
        op: 'rect',
        x: centerX - size / 2, y: centerY - size / 2,
        w: size, h: size, fill: color, marker: true
      });
      return;
    }
    if (spec.kind === 'triangle-right' || spec.kind === 'triangle-down') {
      var tri = fontSize * 0.34;
      var points = spec.kind === 'triangle-right'
        ? [[centerX - tri / 2, centerY - tri / 2],
           [centerX + tri / 2, centerY],
           [centerX - tri / 2, centerY + tri / 2]]
        : [[centerX - tri / 2, centerY - tri / 2],
           [centerX + tri / 2, centerY - tri / 2],
           [centerX, centerY + tri / 2]];
      addOp(ops, env, {
        op: 'polygon', points: points,
        x: centerX - tri / 2, y: centerY - tri / 2, w: tri, h: tri,
        fill: color, marker: true
      });
      return;
    }
    var text = markerText || markerTextFor(style, index);
    if (!text) return;
    var font = fontString(env.computed);
    var textW = estimateTextWidth(text, fontSize, fontWeightOf(env.computed), false);
    addOp(ops, env, {
      op: 'text',
      x: markerX + Math.max(0, markerW - textW),
      y: markerY,
      w: textW,
      h: markerH,
      text: text,
      font: font,
      fill: color,
      baselineY: markerY + fontSize * 0.98,
      marker: true
    });
  }

  /* ================================================================
   * 17. 取代元素與表單控制項
   * ================================================================ */

  function controlColors(env, defaults) {
    var computed = env.computed;
    var background = backgroundColorOf(computed);
    var borderColor = cssValue(computed, 'border-color', '') ||
      cssValue(computed, 'border-top-color', '');
    return {
      background: background && !isTransparentColor(background)
        ? colorToCss(parseColor(background, env.color) || background)
        : defaults.background,
      border: borderColor
        ? colorToCss(parseColor(borderColor, env.color) || borderColor)
        : defaults.border,
      text: colorToCss(parseColor(env.color) || env.color),
      accent: colorToCss(parseColor(
        cssValue(computed, 'accent-color', '#2563eb'), env.color) || '#2563eb')
    };
  }

  function emitControlFrame(ops, env, area, radii, colors, pressed) {
    var gradient = parseGradient(pressed
      ? 'linear-gradient(180deg, #dbeafe, #bfdbfe)'
      : 'linear-gradient(180deg, #ffffff, #e5e7eb)');
    addOp(ops, env, {
      op: 'gradient',
      x: area.x, y: area.y, w: area.w, h: area.h,
      radii: radii,
      gradient: gradient,
      fill: colors.background
    });
    addOp(ops, env, {
      op: 'roundRect',
      x: area.x + 0.5, y: area.y + 0.5,
      w: Math.max(0, area.w - 1), h: Math.max(0, area.h - 1),
      radii: radii,
      stroke: colors.border,
      lineWidth: 1
    });
  }

  function emitFieldFrame(ops, env, area, radii, colors, focused) {
    addOp(ops, env, {
      op: 'roundRect',
      x: area.x, y: area.y, w: area.w, h: area.h,
      radii: radii,
      fill: colors.background
    });
    addOp(ops, env, {
      op: 'roundRect',
      x: area.x + 0.5, y: area.y + 0.5,
      w: Math.max(0, area.w - 1), h: Math.max(0, area.h - 1),
      radii: radii,
      stroke: focused ? colors.accent : colors.border,
      lineWidth: focused ? 2 : 1
    });
  }

  function emitControlText(ops, env, text, x, y, w, h, options) {
    var opts = options || {};
    if (!text) return null;
    var font = opts.font || fontString(env.computed);
    var parsed = parseFontString(font);
    var op = {
      op: 'text',
      x: x, y: y, w: w, h: h,
      text: text,
      font: font,
      fill: opts.color || colorToCss(parseColor(env.color) || env.color),
      baselineY: y + h / 2 + parsed.size * 0.36,
      align: opts.align || 'left',
      clip: opts.clip || undefined
    };
    if (opts.clip) {
      var savedClip = env.clip;
      env.clip = intersectRects(savedClip, opts.clip);
      var result = addOp(ops, env, op);
      env.clip = savedClip;
      return result;
    }
    return addOp(ops, env, op);
  }

  function isFocused(env) {
    return !!(env.opts && env.opts.focusNode && env.opts.focusNode === env.node);
  }

  function isHovered(env) {
    return !!(env.opts && env.opts.hoverNode && env.opts.hoverNode === env.node);
  }

  function isActive(env) {
    return !!(env.opts && env.opts.activeNode && env.opts.activeNode === env.node);
  }

  function caretForNode(env) {
    var caret = env.opts && env.opts.caret;
    if (!caret || caret.visible === false) return null;
    if (caret.node && caret.node !== env.node) return null;
    return caret;
  }

  function emitCaretLine(ops, env, x, y, height) {
    var color = cssValue(env.computed, 'caret-color', '') || env.color;
    addOp(ops, env, {
      op: 'line',
      x1: x, y1: y, x2: x, y2: y + height,
      x: x, y: y, w: 1, h: height,
      stroke: colorToCss(parseColor(color, env.color) || color),
      lineWidth: 1.5,
      caret: true
    });
  }

  function emitImgOps(ops, env) {
    var box = env.box;
    var src = str(attrOf(env.node, 'src') || '');
    var alt = str(attrOf(env.node, 'alt') || '');
    var broken = !src || hasAttr(env.node, 'data-broken') ||
      env.node._broken === true;
    var area = contentRectOf(box);
    if (area.w <= 0 || area.h <= 0) area = rectFromBox(box);
    var radii = radiiFromComputed(env.computed, box.width, box.height, env.fontSize);
    if (broken) {
      addOp(ops, env, {
        op: 'roundRect',
        x: area.x, y: area.y, w: area.w, h: area.h,
        radii: radii,
        fill: '#f8fafc',
        stroke: '#cbd5e1',
        lineWidth: 1
      });
      var iconSize = clamp(Math.min(area.w, area.h) * 0.34, 14, 44);
      addOp(ops, env, {
        op: 'icon',
        icon: 'broken',
        x: area.x + 8,
        y: area.y + Math.max(6, (area.h - iconSize) / 2 - 8),
        w: iconSize, h: iconSize,
        stroke: '#94a3b8',
        broken: true,
        src: src
      });
      var label = alt || '圖片無法載入';
      emitControlText(ops, env, truncateText(label, 48),
        area.x + iconSize + 14, area.y, Math.max(0, area.w - iconSize - 20), area.h,
        { color: '#64748b', clip: area });
      return;
    }
    var seed = hashString(src);
    addOp(ops, env, {
      op: 'image',
      x: area.x, y: area.y, w: area.w, h: area.h,
      radii: radii,
      seed: seed,
      variant: sceneVariantForSeed(seed),
      label: alt || labelFromUrl(src),
      src: src,
      alt: alt,
      objectFit: lower(cssValue(env.computed, 'object-fit', 'fill'))
    });
  }

  function emitMediaOps(ops, env) {
    var box = env.box;
    var area = rectFromBox(box);
    var isVideo = env.tag === 'video';
    var src = str(attrOf(env.node, 'src') || '');
    var label = str(attrOf(env.node, 'aria-label') || attrOf(env.node, 'title') || '');
    if (isVideo) {
      var seed = hashString(src || label || 'video');
      addOp(ops, env, {
        op: 'image',
        x: area.x, y: area.y, w: area.w, h: area.h,
        seed: seed,
        variant: sceneVariantForSeed(seed),
        label: label || labelFromUrl(src) || '影片',
        src: src
      });
      var playSize = clamp(Math.min(area.w, area.h) * 0.24, 28, 72);
      addOp(ops, env, {
        op: 'circle',
        x: area.x + (area.w - playSize) / 2,
        y: area.y + (area.h - playSize) / 2,
        w: playSize, h: playSize,
        cx: area.x + area.w / 2, cy: area.y + area.h / 2, r: playSize / 2,
        fill: 'rgba(15,23,42,0.62)'
      });
      addOp(ops, env, {
        op: 'icon', icon: 'play', filled: true,
        x: area.x + (area.w - playSize * 0.52) / 2,
        y: area.y + (area.h - playSize * 0.52) / 2,
        w: playSize * 0.52, h: playSize * 0.52,
        stroke: '#ffffff', fill: '#ffffff'
      });
      return;
    }
    var colors = controlColors(env, { background: '#f3f4f6', border: '#d1d5db' });
    var radii = parseBorderRadius(Math.min(999, area.h / 2), area.w, area.h);
    emitFieldFrame(ops, env, area, radii, colors, false);
    var iconSize = clamp(area.h * 0.52, 14, 30);
    addOp(ops, env, {
      op: 'icon', icon: 'music',
      x: area.x + 10, y: area.y + (area.h - iconSize) / 2,
      w: iconSize, h: iconSize, stroke: '#475569'
    });
    var trackX = area.x + iconSize + 24;
    var trackW = Math.max(20, area.w - iconSize - 44);
    var trackY = area.y + area.h / 2;
    addOp(ops, env, {
      op: 'line', x1: trackX, y1: trackY, x2: trackX + trackW, y2: trackY,
      x: trackX, y: trackY - 2, w: trackW, h: 4,
      stroke: '#cbd5e1', lineWidth: 4, lineCap: 'round'
    });
    addOp(ops, env, {
      op: 'circle',
      x: trackX - 6, y: trackY - 6, w: 12, h: 12,
      cx: trackX, cy: trackY, r: 6, fill: colors.accent
    });
  }

  function emitEmbeddedOps(ops, env) {
    var area = rectFromBox(env.box);
    var src = str(attrOf(env.node, 'src') || attrOf(env.node, 'data') || '');
    var title = str(attrOf(env.node, 'title') || '');
    if (env.tag === 'canvas') {
      var bg = backgroundColorOf(env.computed);
      if (!bg || isTransparentColor(bg)) {
        addOp(ops, env, {
          op: 'rect', x: area.x, y: area.y, w: area.w, h: area.h,
          fill: '#ffffff', stroke: '#e5e7eb', lineWidth: 1
        });
      }
      return;
    }
    addOp(ops, env, {
      op: 'rect', x: area.x, y: area.y, w: area.w, h: area.h,
      fill: '#ffffff', stroke: '#cbd5e1', lineWidth: 1
    });
    addOp(ops, env, {
      op: 'rect', x: area.x, y: area.y, w: area.w, h: Math.min(28, area.h),
      fill: '#f1f5f9'
    });
    var label = title || labelFromUrl(src) || '內嵌內容';
    emitControlText(ops, env, truncateText(label, 60),
      area.x + 10, area.y, Math.max(0, area.w - 20), Math.min(28, area.h),
      { color: '#475569', clip: area });
    var iconSize = clamp(Math.min(area.w, area.h) * 0.2, 18, 48);
    addOp(ops, env, {
      op: 'icon', icon: 'globe',
      x: area.x + (area.w - iconSize) / 2,
      y: area.y + (area.h - iconSize) / 2 + 8,
      w: iconSize, h: iconSize, stroke: '#94a3b8'
    });
  }

  function emitCheckboxOps(ops, env, radio) {
    var box = env.box;
    var size = Math.max(10, Math.min(box.width || 16, box.height || 16));
    var x = box.x + ((box.width || size) - size) / 2;
    var y = box.y + ((box.height || size) - size) / 2;
    var colors = controlColors(env, { background: '#ffffff', border: '#6b7280' });
    var checked = checkedOfNode(env.node);
    var disabled = disabledOfNode(env.node);
    var indeterminate = env.node && env.node.indeterminate === true;
    if (isHovered(env) && !disabled) {
      addOp(ops, env, {
        op: radio ? 'circle' : 'roundRect',
        x: x - 3, y: y - 3, w: size + 6, h: size + 6,
        cx: x + size / 2, cy: y + size / 2, r: size / 2 + 3,
        radii: parseBorderRadius(5, size + 6, size + 6),
        fill: 'rgba(37,99,235,0.12)'
      });
    }
    if (radio) {
      addOp(ops, env, {
        op: 'circle', x: x, y: y, w: size, h: size,
        cx: x + size / 2, cy: y + size / 2, r: size / 2,
        fill: checked ? colors.accent : colors.background,
        stroke: checked ? colors.accent : colors.border,
        lineWidth: 1.5
      });
      if (checked) {
        addOp(ops, env, {
          op: 'circle',
          x: x + size * 0.32, y: y + size * 0.32,
          w: size * 0.36, h: size * 0.36,
          cx: x + size / 2, cy: y + size / 2, r: size * 0.18,
          fill: '#ffffff'
        });
      }
      return;
    }
    addOp(ops, env, {
      op: 'roundRect', x: x, y: y, w: size, h: size,
      radii: parseBorderRadius(Math.max(2, size * 0.18), size, size),
      fill: checked || indeterminate ? colors.accent : colors.background,
      stroke: checked || indeterminate ? colors.accent : colors.border,
      lineWidth: 1.5
    });
    if (indeterminate && !checked) {
      addOp(ops, env, {
        op: 'line',
        x1: x + size * 0.24, y1: y + size / 2,
        x2: x + size * 0.76, y2: y + size / 2,
        x: x + size * 0.24, y: y + size / 2,
        w: size * 0.52, h: 2,
        stroke: '#ffffff', lineWidth: Math.max(2, size * 0.14),
        lineCap: 'round'
      });
    } else if (checked) {
      addOp(ops, env, {
        op: 'icon', icon: 'check',
        x: x + size * 0.12, y: y + size * 0.12,
        w: size * 0.76, h: size * 0.76,
        stroke: '#ffffff'
      });
    }
  }

  function emitButtonOps(ops, env) {
    var box = env.box;
    var area = rectFromBox(box);
    var colors = controlColors(env, { background: '#e9e9ed', border: '#9ca3af' });
    var radii = radiiFromComputed(env.computed, box.width, box.height, env.fontSize);
    if (radiiAreZero(radii)) radii = parseBorderRadius(6, area.w, area.h);
    var pressed = isActive(env);
    var disabled = disabledOfNode(env.node);
    if (pressed) {
      area = rect(area.x, area.y + 1, area.w, Math.max(0, area.h - 1));
    }
    emitControlFrame(ops, env, area, radii, colors, pressed);
    if (hasTextLines(box)) return;
    var label = valueOfNode(env.node) || trim(textOfNode(env.node)) || '按鈕';
    var font = fontString(env.computed);
    var parsed = parseFontString(font);
    var textW = estimateTextWidth(label, parsed.size, parsed.weight, parsed.monospace);
    emitControlText(ops, env, label,
      area.x + Math.max(6, (area.w - textW) / 2),
      area.y, Math.min(area.w - 12, textW + 2), area.h,
      {
        color: disabled ? '#9ca3af' : colors.text,
        align: 'center',
        clip: insetRect(area, 3)
      });
  }

  function displayValueForInput(env, type) {
    var value = valueOfNode(env.node);
    if (type === 'password') return repeatStr('•', value.length);
    if ((type === 'date' || type === 'month' || type === 'week' ||
         type === 'time' || type === 'datetime-local') && !value) {
      var placeholders = {
        date: '年 / 月 / 日',
        month: '年 / 月',
        week: '年 / 週',
        time: '時 : 分',
        'datetime-local': '年 / 月 / 日 時 : 分'
      };
      return placeholders[type];
    }
    return value;
  }

  function iconForInputType(type) {
    var icons = {
      search: 'search',
      email: 'info',
      url: 'globe',
      tel: 'info',
      date: 'calendar',
      month: 'calendar',
      week: 'calendar',
      time: 'clock',
      'datetime-local': 'calendar',
      password: 'lock',
      number: 'chevronUp'
    };
    return icons[type] || null;
  }

  function emitTextFieldOps(ops, env, type) {
    var box = env.box;
    var area = rectFromBox(box);
    var colors = controlColors(env, { background: '#ffffff', border: '#9ca3af' });
    var radii = radiiFromComputed(env.computed, box.width, box.height, env.fontSize);
    if (radiiAreZero(radii)) radii = parseBorderRadius(5, area.w, area.h);
    var disabled = disabledOfNode(env.node);
    var readOnly = hasAttr(env.node, 'readonly');
    if (disabled || readOnly) colors.background = '#f3f4f6';
    emitFieldFrame(ops, env, area, radii, colors, isFocused(env));
    var padding = normalizeSides(box.padding);
    var textX = area.x + Math.max(7, padding.left);
    var rightReserve = 8;
    var icon = iconForInputType(type);
    if (icon && area.w > 64) {
      var iconSize = clamp(area.h * 0.46, 12, 20);
      addOp(ops, env, {
        op: 'icon', icon: icon,
        x: area.x + area.w - iconSize - 8,
        y: area.y + (area.h - iconSize) / 2,
        w: iconSize, h: iconSize,
        stroke: '#6b7280'
      });
      rightReserve = iconSize + 14;
    }
    if (type === 'number' && area.w > 52) {
      var spinnerX = area.x + area.w - 18;
      addOp(ops, env, {
        op: 'line', x1: spinnerX, y1: area.y + 3,
        x2: spinnerX, y2: area.y + area.h - 3,
        x: spinnerX, y: area.y + 3, w: 1, h: area.h - 6,
        stroke: '#d1d5db', lineWidth: 1
      });
      addOp(ops, env, {
        op: 'icon', icon: 'chevronUp',
        x: spinnerX + 3, y: area.y + 2, w: 12, h: Math.max(8, area.h / 2 - 3),
        stroke: '#6b7280'
      });
      addOp(ops, env, {
        op: 'icon', icon: 'chevronDown',
        x: spinnerX + 3, y: area.y + area.h / 2, w: 12,
        h: Math.max(8, area.h / 2 - 3),
        stroke: '#6b7280'
      });
      rightReserve = 24;
    }
    var value = displayValueForInput(env, type);
    var placeholder = str(attrOf(env.node, 'placeholder') || '');
    var showingPlaceholder = !value && !!placeholder;
    var display = value || placeholder;
    var font = fontString(env.computed);
    var parsed = parseFontString(font);
    var availableW = Math.max(0, area.w - (textX - area.x) - rightReserve);
    var textW = estimateTextWidth(display, parsed.size, parsed.weight, parsed.monospace);
    var scrollX = 0;
    var caret = caretForNode(env);
    var caretOffset = caret && isNum(caret.offset)
      ? clamp(caret.offset, 0, value.length) : value.length;
    if (textW > availableW && value) {
      var caretW = estimateTextWidth(display.slice(0, caretOffset),
        parsed.size, parsed.weight, parsed.monospace);
      scrollX = Math.max(0, Math.min(textW - availableW, caretW - availableW + 8));
    }
    if (display) {
      emitControlText(ops, env, display, textX - scrollX, area.y,
        textW + 2, area.h, {
          color: showingPlaceholder ? '#9ca3af' : (disabled ? '#9ca3af' : colors.text),
          clip: rect(textX, area.y + 2, availableW, Math.max(0, area.h - 4))
        });
    }
    if (caret && !disabled) {
      var caretText = type === 'password'
        ? repeatStr('•', caretOffset)
        : value.slice(0, caretOffset);
      var caretX = textX - scrollX + estimateTextWidth(
        caretText, parsed.size, parsed.weight, parsed.monospace);
      var caretH = Math.min(area.h - 8, parsed.size * 1.25);
      emitCaretLine(ops, env, caretX, area.y + (area.h - caretH) / 2, caretH);
    }
  }

  function emitRangeOps(ops, env) {
    var box = env.box;
    var area = rectFromBox(box);
    var min = num(attrOf(env.node, 'min'), 0);
    var max = num(attrOf(env.node, 'max'), 100);
    var value = num(valueOfNode(env.node), (min + max) / 2);
    var ratio = max > min ? clamp01((value - min) / (max - min)) : 0;
    var colors = controlColors(env, { background: '#e5e7eb', border: '#9ca3af' });
    var trackY = area.y + area.h / 2;
    var thumbR = clamp(Math.min(area.h, 20) / 2, 6, 11);
    var trackX = area.x + thumbR;
    var trackW = Math.max(0, area.w - thumbR * 2);
    addOp(ops, env, {
      op: 'line', x1: trackX, y1: trackY, x2: trackX + trackW, y2: trackY,
      x: trackX, y: trackY - 3, w: trackW, h: 6,
      stroke: '#d1d5db', lineWidth: 6, lineCap: 'round'
    });
    if (ratio > 0) {
      addOp(ops, env, {
        op: 'line', x1: trackX, y1: trackY,
        x2: trackX + trackW * ratio, y2: trackY,
        x: trackX, y: trackY - 3, w: trackW * ratio, h: 6,
        stroke: colors.accent, lineWidth: 6, lineCap: 'round'
      });
    }
    var thumbX = trackX + trackW * ratio;
    addOp(ops, env, {
      op: 'circle',
      x: thumbX - thumbR, y: trackY - thumbR,
      w: thumbR * 2, h: thumbR * 2,
      cx: thumbX, cy: trackY, r: thumbR,
      fill: '#ffffff', stroke: colors.accent, lineWidth: 2,
      shadowColor: 'rgba(0,0,0,0.22)', shadowBlur: 4, shadowOffsetY: 1
    });
  }

  function emitColorInputOps(ops, env) {
    var area = rectFromBox(env.box);
    var colors = controlColors(env, { background: '#ffffff', border: '#9ca3af' });
    var radii = parseBorderRadius(5, area.w, area.h);
    emitFieldFrame(ops, env, area, radii, colors, isFocused(env));
    var value = valueOfNode(env.node) || '#000000';
    var swatch = insetRect(area, 4);
    addOp(ops, env, {
      op: 'roundRect',
      x: swatch.x, y: swatch.y, w: swatch.w, h: swatch.h,
      radii: parseBorderRadius(3, swatch.w, swatch.h),
      fill: colorToCss(parseColor(value) || '#000000'),
      stroke: 'rgba(0,0,0,0.18)', lineWidth: 1
    });
  }

  function emitFileInputOps(ops, env) {
    var area = rectFromBox(env.box);
    var buttonW = Math.min(96, Math.max(64, area.w * 0.34));
    var buttonEnv = env;
    var buttonArea = rect(area.x, area.y, buttonW, area.h);
    var colors = controlColors(env, { background: '#e9e9ed', border: '#9ca3af' });
    emitControlFrame(ops, buttonEnv, buttonArea,
      parseBorderRadius(6, buttonW, area.h), colors, isActive(env));
    var label = '選擇檔案';
    var font = fontString(env.computed);
    var parsed = parseFontString(font);
    var labelW = estimateTextWidth(label, parsed.size, parsed.weight, false);
    emitControlText(ops, env, label,
      area.x + Math.max(4, (buttonW - labelW) / 2), area.y,
      labelW + 2, area.h, { align: 'center', clip: buttonArea });
    var files = env.node && env.node.files;
    var fileName = '';
    if (files && files.length) fileName = str(files[0].name || '');
    if (!fileName) fileName = valueOfNode(env.node);
    emitControlText(ops, env, fileName || '未選擇任何檔案',
      area.x + buttonW + 9, area.y,
      Math.max(0, area.w - buttonW - 12), area.h,
      { color: fileName ? colors.text : '#6b7280', clip: area });
  }

  function emitHiddenInputOps(ops, env) {
    void ops;
    void env;
  }

  function emitInputOps(ops, env) {
    var type = inputTypeOf(env.node);
    if (type === 'hidden') return emitHiddenInputOps(ops, env);
    if (type === 'checkbox') return emitCheckboxOps(ops, env, false);
    if (type === 'radio') return emitCheckboxOps(ops, env, true);
    if (type === 'button' || type === 'submit' || type === 'reset' || type === 'image') {
      return emitButtonOps(ops, env);
    }
    if (type === 'range') return emitRangeOps(ops, env);
    if (type === 'color') return emitColorInputOps(ops, env);
    if (type === 'file') return emitFileInputOps(ops, env);
    return emitTextFieldOps(ops, env, type);
  }

  function selectedOptionText(node) {
    if (!node) return '';
    if (typeof node.selectedIndex === 'number' && node.options) {
      var selected = node.options[node.selectedIndex];
      if (selected) return trim(textOfNode(selected)) || valueOfNode(selected);
    }
    var children = node.childNodes || node.children || [];
    var first = '';
    for (var i = 0; i < children.length; i++) {
      var child = children[i];
      if (tagOf(child) === 'optgroup') {
        var nested = selectedOptionText(child);
        if (nested) return nested;
        continue;
      }
      if (tagOf(child) !== 'option') continue;
      var text = trim(textOfNode(child)) || valueOfNode(child);
      if (!first) first = text;
      if (hasAttr(child, 'selected') || child.selected) return text;
    }
    return valueOfNode(node) || first;
  }

  function emitSelectOps(ops, env) {
    var area = rectFromBox(env.box);
    var colors = controlColors(env, { background: '#ffffff', border: '#9ca3af' });
    var radii = radiiFromComputed(env.computed, area.w, area.h, env.fontSize);
    if (radiiAreZero(radii)) radii = parseBorderRadius(5, area.w, area.h);
    emitFieldFrame(ops, env, area, radii, colors, isFocused(env));
    var label = selectedOptionText(env.node) || '請選擇';
    emitControlText(ops, env, label, area.x + 8, area.y,
      Math.max(0, area.w - 38), area.h,
      { color: disabledOfNode(env.node) ? '#9ca3af' : colors.text, clip: area });
    var chevronSize = clamp(area.h * 0.42, 10, 18);
    addOp(ops, env, {
      op: 'icon', icon: 'chevronDown',
      x: area.x + area.w - chevronSize - 8,
      y: area.y + (area.h - chevronSize) / 2,
      w: chevronSize, h: chevronSize,
      stroke: '#4b5563'
    });
  }

  function wrapPlainText(text, maxWidth, fontSize, weight, monospace) {
    var lines = [];
    str(text).split('\n').forEach(function (paragraph) {
      if (!paragraph) {
        lines.push('');
        return;
      }
      var current = '';
      for (var i = 0; i < paragraph.length; i++) {
        var ch = paragraph.charAt(i);
        var candidate = current + ch;
        if (current && estimateTextWidth(candidate, fontSize, weight, monospace) > maxWidth) {
          lines.push(current);
          current = ch === ' ' ? '' : ch;
        } else {
          current = candidate;
        }
      }
      lines.push(current);
    });
    return lines;
  }

  function emitTextareaOps(ops, env) {
    var area = rectFromBox(env.box);
    var colors = controlColors(env, { background: '#ffffff', border: '#9ca3af' });
    var radii = radiiFromComputed(env.computed, area.w, area.h, env.fontSize);
    if (radiiAreZero(radii)) radii = parseBorderRadius(5, area.w, area.h);
    if (disabledOfNode(env.node) || hasAttr(env.node, 'readonly')) {
      colors.background = '#f3f4f6';
    }
    emitFieldFrame(ops, env, area, radii, colors, isFocused(env));
    var value = valueOfNode(env.node) || trim(textOfNode(env.node));
    var placeholder = str(attrOf(env.node, 'placeholder') || '');
    var display = value || placeholder;
    var font = fontString(env.computed);
    var parsed = parseFontString(font);
    var lineHeight = lengthOr(cssValue(env.computed, 'line-height', ''),
      parsed.size * 1.35, { fontSize: parsed.size, percentBase: parsed.size });
    if (lineHeight < parsed.size) lineHeight = parsed.size * lineHeight;
    var padding = normalizeSides(env.box.padding);
    var textX = area.x + Math.max(8, padding.left);
    var textY = area.y + Math.max(6, padding.top);
    var textW = Math.max(10, area.w - (textX - area.x) * 2 - 6);
    var wrapped = wrapPlainText(display, textW, parsed.size, parsed.weight, parsed.monospace);
    var maxLines = Math.max(1, Math.floor((area.h - (textY - area.y) * 2) / lineHeight));
    wrapped.slice(0, maxLines).forEach(function (lineText, index) {
      if (!lineText) return;
      addOp(ops, env, {
        op: 'text',
        x: textX,
        y: textY + index * lineHeight,
        w: estimateTextWidth(lineText, parsed.size, parsed.weight, parsed.monospace),
        h: lineHeight,
        text: lineText,
        font: font,
        fill: value ? colors.text : '#9ca3af',
        baselineY: textY + index * lineHeight + parsed.size * 0.92
      });
    });
    var caret = caretForNode(env);
    if (caret && !disabledOfNode(env.node)) {
      var offset = isNum(caret.offset) ? clamp(caret.offset, 0, value.length) : value.length;
      var before = value.slice(0, offset);
      var beforeLines = wrapPlainText(before, textW, parsed.size, parsed.weight, parsed.monospace);
      var caretLine = Math.min(beforeLines.length - 1, maxLines - 1);
      var caretText = beforeLines[caretLine] || '';
      var caretX = textX + estimateTextWidth(
        caretText, parsed.size, parsed.weight, parsed.monospace);
      emitCaretLine(ops, env, caretX,
        textY + caretLine * lineHeight + 2, Math.min(lineHeight - 4, parsed.size * 1.25));
    }
  }

  function emitProgressOps(ops, env) {
    var area = rectFromBox(env.box);
    var max = num(attrOf(env.node, 'max'), 1) || 1;
    var hasValue = hasAttr(env.node, 'value') || env.node.value !== undefined;
    var value = num(valueOfNode(env.node), 0);
    var ratio = hasValue ? clamp01(value / max) : 0.35;
    var colors = controlColors(env, { background: '#e5e7eb', border: '#d1d5db' });
    var radii = parseBorderRadius(Math.min(999, area.h / 2), area.w, area.h);
    addOp(ops, env, {
      op: 'roundRect', x: area.x, y: area.y, w: area.w, h: area.h,
      radii: radii, fill: colors.background
    });
    if (ratio > 0) {
      addOp(ops, env, {
        op: 'roundRect', x: area.x, y: area.y,
        w: Math.max(area.h, area.w * ratio), h: area.h,
        radii: radii, fill: colors.accent
      });
    }
    if (!hasValue) {
      addOp(ops, env, {
        op: 'roundRect',
        x: area.x + area.w * 0.42, y: area.y,
        w: area.w * 0.24, h: area.h,
        radii: radii, fill: colorToCss(withAlpha(colors.accent, 0.55))
      });
    }
  }

  function emitMeterOps(ops, env) {
    var area = rectFromBox(env.box);
    var min = num(attrOf(env.node, 'min'), 0);
    var max = num(attrOf(env.node, 'max'), 1);
    var low = num(attrOf(env.node, 'low'), min + (max - min) * 0.25);
    var high = num(attrOf(env.node, 'high'), min + (max - min) * 0.75);
    var optimum = num(attrOf(env.node, 'optimum'), (min + max) / 2);
    var value = num(valueOfNode(env.node), min);
    var ratio = max > min ? clamp01((value - min) / (max - min)) : 0;
    var zoneColor = '#22c55e';
    var optimumHigh = optimum >= high;
    var optimumLow = optimum <= low;
    if (value < low || value > high) {
      zoneColor = (optimumHigh && value > high) || (optimumLow && value < low)
        ? '#22c55e' : '#ef4444';
      if ((optimumHigh && value < low) || (optimumLow && value > high)) {
        zoneColor = '#ef4444';
      } else if (!optimumHigh && !optimumLow) {
        zoneColor = '#eab308';
      }
    }
    var radii = parseBorderRadius(Math.min(999, area.h / 2), area.w, area.h);
    addOp(ops, env, {
      op: 'roundRect', x: area.x, y: area.y, w: area.w, h: area.h,
      radii: radii, fill: '#e5e7eb'
    });
    if (ratio > 0) {
      addOp(ops, env, {
        op: 'roundRect', x: area.x, y: area.y,
        w: Math.max(area.h, area.w * ratio), h: area.h,
        radii: radii, fill: zoneColor
      });
    }
  }

  function emitHrOps(ops, env) {
    var box = env.box;
    var computed = env.computed;
    var borderTop = borderSideSpec(computed, 'top', env.fontSize, env.color);
    var y = box.y + box.height / 2;
    var height = Math.max(1, borderTop.width || 1);
    var color = borderTop.width > 0 ? borderTop.color : '#9ca3af';
    if (borderTop.style === 'dashed' || borderTop.style === 'dotted') {
      addOp(ops, env, {
        op: 'line',
        x1: box.x, y1: y, x2: box.x + box.width, y2: y,
        x: box.x, y: y - height / 2, w: box.width, h: height,
        stroke: colorToCss(parseColor(color, env.color) || color),
        lineWidth: height,
        dash: BORDER_STYLES[borderTop.style].dash
      });
      return;
    }
    addOp(ops, env, {
      op: 'rect',
      x: box.x, y: y - height / 2, w: box.width, h: height,
      fill: colorToCss(parseColor(color, env.color) || color)
    });
  }

  function emitSvgOps(ops, env) {
    var area = rectFromBox(env.box);
    var children = env.node.childNodes || env.node.children || [];
    if (!children.length) {
      addOp(ops, env, {
        op: 'icon', icon: 'image',
        x: area.x + area.w * 0.2, y: area.y + area.h * 0.2,
        w: area.w * 0.6, h: area.h * 0.6,
        stroke: '#94a3b8'
      });
      return;
    }
    children.forEach(function (child) {
      var tag = tagOf(child);
      var fill = str(attrOf(child, 'fill') || env.color);
      var stroke = str(attrOf(child, 'stroke') || '');
      var common = {
        fill: fill === 'none' ? 'transparent' : colorToCss(parseColor(fill) || fill),
        stroke: stroke && stroke !== 'none'
          ? colorToCss(parseColor(stroke) || stroke) : undefined,
        lineWidth: num(attrOf(child, 'stroke-width'), 1)
      };
      if (tag === 'rect') {
        addOp(ops, env, Object.assign({
          op: 'roundRect',
          x: area.x + num(attrOf(child, 'x')),
          y: area.y + num(attrOf(child, 'y')),
          w: num(attrOf(child, 'width')),
          h: num(attrOf(child, 'height')),
          radii: parseBorderRadius(num(attrOf(child, 'rx')), 100, 100)
        }, common));
      } else if (tag === 'circle') {
        var r = num(attrOf(child, 'r'));
        addOp(ops, env, Object.assign({
          op: 'circle',
          x: area.x + num(attrOf(child, 'cx')) - r,
          y: area.y + num(attrOf(child, 'cy')) - r,
          w: r * 2, h: r * 2,
          cx: area.x + num(attrOf(child, 'cx')),
          cy: area.y + num(attrOf(child, 'cy')),
          r: r
        }, common));
      } else if (tag === 'ellipse') {
        var rx = num(attrOf(child, 'rx'));
        var ry = num(attrOf(child, 'ry'));
        addOp(ops, env, Object.assign({
          op: 'ellipse',
          x: area.x + num(attrOf(child, 'cx')) - rx,
          y: area.y + num(attrOf(child, 'cy')) - ry,
          w: rx * 2, h: ry * 2,
          cx: area.x + num(attrOf(child, 'cx')),
          cy: area.y + num(attrOf(child, 'cy')),
          rx: rx, ry: ry
        }, common));
      } else if (tag === 'line') {
        addOp(ops, env, Object.assign({
          op: 'line',
          x1: area.x + num(attrOf(child, 'x1')),
          y1: area.y + num(attrOf(child, 'y1')),
          x2: area.x + num(attrOf(child, 'x2')),
          y2: area.y + num(attrOf(child, 'y2')),
          x: area.x, y: area.y, w: area.w, h: area.h,
          stroke: common.stroke || common.fill
        }, {}));
      } else if (tag === 'path' || tag === 'polygon' || tag === 'polyline') {
        var points = parseSvgPoints(child, area);
        if (points.length) {
          addOp(ops, env, Object.assign({
            op: tag === 'polyline' ? 'path' : 'polygon',
            points: points,
            x: area.x, y: area.y, w: area.w, h: area.h
          }, common));
        }
      } else if (tag === 'text') {
        emitControlText(ops, env, trim(textOfNode(child)),
          area.x + num(attrOf(child, 'x')),
          area.y + num(attrOf(child, 'y')) - env.fontSize,
          area.w, env.fontSize * 1.4, { color: common.fill });
      }
    });
  }

  function parseSvgPoints(node, area) {
    var pointsAttr = str(attrOf(node, 'points') || '');
    var numbers = [];
    if (pointsAttr) {
      numbers = pointsAttr.match(/-?[\d.]+/g) || [];
    } else {
      var d = str(attrOf(node, 'd') || '');
      var commands = d.match(/[MLHVCSQTAZmlhvcsqtaz]|-?[\d.]+/g) || [];
      var current = { x: 0, y: 0 };
      var command = '';
      var i = 0;
      var points = [];
      while (i < commands.length) {
        if (/^[a-z]$/i.test(commands[i])) {
          command = commands[i];
          i++;
          continue;
        }
        var relative = command === command.toLowerCase();
        var upper = command.toUpperCase();
        if (upper === 'M' || upper === 'L') {
          var px = num(commands[i]);
          var py = num(commands[i + 1]);
          i += 2;
          current = relative
            ? { x: current.x + px, y: current.y + py }
            : { x: px, y: py };
          points.push([area.x + current.x, area.y + current.y]);
          if (upper === 'M') command = relative ? 'l' : 'L';
        } else if (upper === 'H') {
          var hx = num(commands[i]);
          i++;
          current.x = relative ? current.x + hx : hx;
          points.push([area.x + current.x, area.y + current.y]);
        } else if (upper === 'V') {
          var vy = num(commands[i]);
          i++;
          current.y = relative ? current.y + vy : vy;
          points.push([area.x + current.x, area.y + current.y]);
        } else {
          i++;
        }
      }
      return points;
    }
    var result = [];
    for (var j = 0; j + 1 < numbers.length; j += 2) {
      result.push([area.x + num(numbers[j]), area.y + num(numbers[j + 1])]);
    }
    return result;
  }

  function emitContentOps(ops, env) {
    emitMarkerOps(ops, env);
    var tag = env.tag;
    if (tag === 'img' || tag === 'picture') {
      emitImgOps(ops, env);
      return;
    }
    if (tag === 'video' || tag === 'audio') {
      emitMediaOps(ops, env);
      return;
    }
    if (tag === 'canvas' || tag === 'iframe' || tag === 'embed' || tag === 'object') {
      emitEmbeddedOps(ops, env);
      return;
    }
    if (tag === 'svg') {
      emitSvgOps(ops, env);
      return;
    }
    if (tag === 'input') {
      emitInputOps(ops, env);
      return;
    }
    if (tag === 'button') {
      emitButtonOps(ops, env);
      emitLineOps(ops, env);
      return;
    }
    if (tag === 'select') {
      emitSelectOps(ops, env);
      return;
    }
    if (tag === 'textarea') {
      emitTextareaOps(ops, env);
      return;
    }
    if (tag === 'progress') {
      emitProgressOps(ops, env);
      return;
    }
    if (tag === 'meter') {
      emitMeterOps(ops, env);
      return;
    }
    if (tag === 'hr') {
      emitHrOps(ops, env);
      return;
    }
    emitLineOps(ops, env);
  }

  /* ================================================================
   * 18. 覆蓋層：caret、開發者工具 highlight
   * ================================================================ */

  function findBoxForNode(rootBox, node) {
    if (!rootBox || !node) return null;
    if (node._box) return node._box;
    if (rootBox.node === node) return rootBox;
    var children = boxChildren(rootBox);
    for (var i = 0; i < children.length; i++) {
      var found = findBoxForNode(children[i], node);
      if (found) return found;
    }
    return null;
  }

  function findTextItem(rootBox, node) {
    if (!rootBox || !node) return null;
    var lines = Array.isArray(rootBox.lines) ? rootBox.lines : [];
    for (var i = 0; i < lines.length; i++) {
      var items = lines[i] && Array.isArray(lines[i].items) ? lines[i].items : [];
      for (var j = 0; j < items.length; j++) {
        if (items[j].node === node) {
          return { box: rootBox, line: lines[i], item: items[j] };
        }
      }
    }
    var children = boxChildren(rootBox);
    for (var k = 0; k < children.length; k++) {
      var found = findTextItem(children[k], node);
      if (found) return found;
    }
    return null;
  }

  function emitCaretOverlay(ops, rootBox, opts) {
    var caret = opts && opts.caret;
    if (!caret || caret.visible === false || !caret.node) return;
    var tag = tagOf(caret.node);
    if (tag === 'input' || tag === 'textarea') return;
    var found = findTextItem(rootBox, caret.node);
    if (!found) return;
    var item = found.item;
    var font = item.font || fontString(computedOf(caret.node));
    var sub = subItemRect(item, caret.offset || 0, caret.offset || 0, font);
    var parsed = parseFontString(font);
    var height = isNum(item.height) ? item.height
      : (found.line.height || parsed.size * 1.2);
    ops.push({
      op: 'line',
      x1: sub.x, y1: num(item.y),
      x2: sub.x, y2: num(item.y) + height,
      x: sub.x, y: num(item.y), w: 1, h: height,
      stroke: '#111827',
      lineWidth: 1.5,
      caret: true,
      alpha: 1,
      node: caret.node,
      box: found.box
    });
  }

  function formatSizeLabel(box, node) {
    var tag = tagOf(node) || 'box';
    var id = attrOf(node, 'id');
    var className = attrOf(node, 'class');
    var label = tag;
    if (id) label += '#' + id;
    else if (className) label += '.' + trim(className).split(/\s+/)[0];
    label += '  ' + Math.round(box.width) + ' × ' + Math.round(box.height);
    return label;
  }

  function emitHighlightOverlay(ops, rootBox, opts) {
    var node = opts && (opts.highlightNode || opts.highlight);
    if (!node) return;
    var box = isPlainObject(node) && isNum(node.width) && node.node
      ? node
      : findBoxForNode(rootBox, node);
    if (!box) return;
    var targetNode = box.node || node;
    var margin = marginRectOf(box);
    var border = rectFromBox(box);
    var padding = paddingRectOf(box);
    var content = contentRectOf(box);
    [
      { area: margin, fill: 'rgba(249,115,22,0.32)', part: 'margin' },
      { area: border, fill: 'rgba(234,179,8,0.30)', part: 'border' },
      { area: padding, fill: 'rgba(34,197,94,0.32)', part: 'padding' },
      { area: content, fill: 'rgba(59,130,246,0.38)', part: 'content' }
    ].forEach(function (layer) {
      ops.push({
        op: 'rect',
        x: layer.area.x, y: layer.area.y,
        w: layer.area.w, h: layer.area.h,
        fill: layer.fill,
        highlight: layer.part,
        alpha: 1,
        node: targetNode,
        box: box
      });
    });
    ops.push({
      op: 'rect',
      x: border.x, y: border.y, w: border.w, h: border.h,
      stroke: '#2563eb', lineWidth: 1.5,
      highlight: 'outline', alpha: 1, node: targetNode, box: box
    });
    var label = formatSizeLabel(box, targetNode);
    var labelW = estimateTextWidth(label, 12, 600, false) + 14;
    var labelH = 20;
    var labelY = margin.y - labelH - 3;
    if (labelY < 0) labelY = margin.y + margin.h + 3;
    ops.push({
      op: 'roundRect',
      x: margin.x, y: labelY, w: labelW, h: labelH,
      radii: parseBorderRadius(4, labelW, labelH),
      fill: 'rgba(15,23,42,0.92)',
      highlight: 'label', alpha: 1, node: targetNode, box: box
    });
    ops.push({
      op: 'text',
      x: margin.x + 7, y: labelY, w: labelW - 14, h: labelH,
      text: label,
      font: '600 12px "Segoe UI", "Microsoft JhengHei", sans-serif',
      fill: '#ffffff',
      baselineY: labelY + 14,
      highlight: 'label-text', alpha: 1, node: targetNode, box: box
    });
  }

  /* buildDisplayList(rootBox, opts) -> ops[]
   * ops 在文件座標（未套用 scroll/zoom），依 painting order 排序。 */
  function buildDisplayList(rootBox, opts) {
    var options = opts || {};
    var ops = [];
    if (!rootBox) return ops;
    var pageW = isNum(options.width) ? options.width
      : Math.max(num(rootBox.width), num(rootBox.x) + num(rootBox.width));
    var pageH = isNum(options.height) ? options.height
      : Math.max(num(rootBox.height), num(rootBox.y) + num(rootBox.height));
    if (options.background !== false) {
      var background = options.background;
      if (!background) {
        background = backgroundColorOf(computedOf(rootBox.node));
      }
      if (!background || isTransparentColor(background)) background = '#ffffff';
      ops.push({
        op: 'rect',
        x: Math.min(0, num(rootBox.x)), y: Math.min(0, num(rootBox.y)),
        w: pageW, h: pageH,
        fill: colorToCss(parseColor(background) || background),
        pageBackground: true,
        alpha: 1
      });
    }
    var entries = [];
    var counter = { value: 0 };
    collectEntries(rootBox, {
      alpha: 1,
      clip: null,
      transform: null,
      visibility: 'visible',
      bucket: 2,
      z: 0
    }, options, entries, counter);
    entries.sort(compareEntries);
    entries.forEach(function (entry) {
      if (entry.kind === 'self') emitSelfOps(ops, entry.env);
      else emitContentOps(ops, entry.env);
    });
    emitCaretOverlay(ops, rootBox, options);
    emitHighlightOverlay(ops, rootBox, options);
    return ops;
  }

  /* ================================================================
   * 19. Display list 執行器
   * ================================================================ */

  function setShadow(ctx, color, blur, offsetX, offsetY) {
    ctx.shadowColor = color ? colorToCss(color) : 'transparent';
    ctx.shadowBlur = Math.max(0, num(blur));
    ctx.shadowOffsetX = num(offsetX);
    ctx.shadowOffsetY = num(offsetY);
  }

  function clearShadow(ctx) {
    setShadow(ctx, 'transparent', 0, 0, 0);
  }

  function pathForOp(ctx, op) {
    if (op.op === 'roundRect' || op.radii) {
      roundRectPath(ctx, op.x, op.y, op.w, op.h, op.radii || 0);
    } else if (op.op === 'circle') {
      circlePath(ctx, isNum(op.cx) ? op.cx : op.x + op.w / 2,
        isNum(op.cy) ? op.cy : op.y + op.h / 2,
        isNum(op.r) ? op.r : Math.min(op.w, op.h) / 2);
    } else if (op.op === 'ellipse') {
      ellipsePath(ctx, isNum(op.cx) ? op.cx : op.x + op.w / 2,
        isNum(op.cy) ? op.cy : op.y + op.h / 2,
        isNum(op.rx) ? op.rx : op.w / 2,
        isNum(op.ry) ? op.ry : op.h / 2);
    } else if (op.op === 'polygon' || op.op === 'path') {
      polygonPath(ctx, op.points || []);
    } else {
      rectPath(ctx, op.x, op.y, op.w, op.h);
    }
  }

  function fillAndStroke(ctx, op) {
    if (op.fill && op.fill !== 'transparent') {
      ctx.fillStyle = op.fill;
      ctx.fill();
    }
    if (op.stroke && op.stroke !== 'transparent') {
      ctx.strokeStyle = op.stroke;
      ctx.lineWidth = Math.max(0.1, num(op.lineWidth, 1));
      if (Array.isArray(op.dash) && typeof ctx.setLineDash === 'function') {
        ctx.setLineDash(op.dash);
      }
      if (op.lineCap) ctx.lineCap = op.lineCap;
      if (op.lineJoin) ctx.lineJoin = op.lineJoin;
      ctx.stroke();
      if (typeof ctx.setLineDash === 'function') ctx.setLineDash([]);
    }
  }

  function executeTextOp(ctx, op) {
    var font = op.font || '16px sans-serif';
    ctx.font = font;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    var baseline = isNum(op.baselineY) ? op.baselineY : op.y + op.h * 0.82;
    var shadows = Array.isArray(op.textShadows) ? op.textShadows : [];
    shadows.forEach(function (shadow) {
      ctx.fillStyle = colorToCss(shadow.color);
      ctx.fillText(op.text, op.x + shadow.offsetX, baseline + shadow.offsetY);
    });
    if (op.shadowColor) {
      setShadow(ctx, op.shadowColor, op.shadowBlur, op.shadowOffsetX, op.shadowOffsetY);
    }
    var letterSpacing = num(op.letterSpacing);
    if (letterSpacing && Math.abs(letterSpacing) > 0.01) {
      var parsed = parseFontString(font);
      var cursor = op.x;
      ctx.fillStyle = op.fill || '#000000';
      for (var i = 0; i < op.text.length; i++) {
        var ch = op.text.charAt(i);
        ctx.fillText(ch, cursor, baseline);
        cursor += estimateTextWidth(ch, parsed.size, parsed.weight, parsed.monospace) +
          letterSpacing;
      }
    } else {
      ctx.fillStyle = op.fill || '#000000';
      ctx.fillText(op.text, op.x, baseline);
      if (op.stroke) {
        ctx.strokeStyle = op.stroke;
        ctx.lineWidth = Math.max(0.1, num(op.lineWidth, 1));
        if (typeof ctx.strokeText === 'function') {
          ctx.strokeText(op.text, op.x, baseline);
        }
      }
    }
    clearShadow(ctx);
  }

  function executeShadowOp(ctx, op) {
    if (op.inset) {
      ctx.save();
      roundRectPath(ctx, op.boxX, op.boxY, op.boxW, op.boxH, op.radii || 0);
      if (typeof ctx.clip === 'function') ctx.clip();
      setShadow(ctx, op.color, op.blur, op.offsetX, op.offsetY);
      ctx.strokeStyle = colorToCss(op.color);
      ctx.lineWidth = Math.max(2, num(op.blur) / 2 + num(op.spread) * 2);
      roundRectPath(ctx, op.boxX, op.boxY, op.boxW, op.boxH, op.radii || 0);
      ctx.stroke();
      ctx.restore();
      return;
    }
    setShadow(ctx, op.color, op.blur, op.offsetX, op.offsetY);
    ctx.fillStyle = colorToCss(op.color);
    roundRectPath(ctx,
      num(op.boxX) - num(op.spread),
      num(op.boxY) - num(op.spread),
      num(op.boxW) + num(op.spread) * 2,
      num(op.boxH) + num(op.spread) * 2,
      op.radii || 0);
    ctx.fill();
    clearShadow(ctx);
  }

  function executeImageOp(ctx, op) {
    ctx.save();
    if (op.radii && !radiiAreZero(normalizeRadiiInput(op.radii, op.w, op.h))) {
      roundRectPath(ctx, op.x, op.y, op.w, op.h, op.radii);
      if (typeof ctx.clip === 'function') ctx.clip();
    }
    placeholderScene(ctx, op.x, op.y, op.w, op.h,
      isNum(op.seed) ? op.seed : hashString(op.src || op.label || ''),
      op.label || '');
    ctx.restore();
  }

  function executeOp(ctx, op) {
    if (!ctx || !op || !op.op) return;
    if (op.alpha !== undefined && op.alpha <= 0) return;
    ctx.save();
    if (op.alpha !== undefined) ctx.globalAlpha = clamp01(op.alpha);
    if (op.transform && typeof ctx.transform === 'function') {
      var m = op.transform;
      ctx.transform(m.a, m.b, m.c, m.d, m.e, m.f);
    }
    if (op.clip && !rectIsEmpty(op.clip)) {
      rectPath(ctx, op.clip.x, op.clip.y, op.clip.w, op.clip.h);
      if (typeof ctx.clip === 'function') ctx.clip();
    } else if (op.clip && rectIsEmpty(op.clip)) {
      ctx.restore();
      return;
    }
    switch (op.op) {
      case 'rect':
      case 'roundRect':
      case 'circle':
      case 'ellipse':
      case 'polygon':
        if (op.shadowColor) {
          setShadow(ctx, op.shadowColor, op.shadowBlur,
            op.shadowOffsetX, op.shadowOffsetY);
        }
        pathForOp(ctx, op);
        fillAndStroke(ctx, op);
        clearShadow(ctx);
        break;
      case 'path':
        ctx.beginPath();
        (op.points || []).forEach(function (point, index) {
          if (index === 0) ctx.moveTo(point[0], point[1]);
          else ctx.lineTo(point[0], point[1]);
        });
        if (op.fill && op.fill !== 'transparent') {
          ctx.closePath();
          ctx.fillStyle = op.fill;
          ctx.fill();
        }
        if (op.stroke) {
          ctx.strokeStyle = op.stroke;
          ctx.lineWidth = Math.max(0.1, num(op.lineWidth, 1));
          ctx.lineCap = op.lineCap || 'round';
          ctx.lineJoin = op.lineJoin || 'round';
          ctx.stroke();
        }
        break;
      case 'line':
        ctx.beginPath();
        ctx.moveTo(op.x1, op.y1);
        ctx.lineTo(op.x2, op.y2);
        ctx.strokeStyle = op.stroke || '#000000';
        ctx.lineWidth = Math.max(0.1, num(op.lineWidth, 1));
        ctx.lineCap = op.lineCap || 'butt';
        if (Array.isArray(op.dash) && typeof ctx.setLineDash === 'function') {
          ctx.setLineDash(op.dash);
        }
        ctx.stroke();
        if (typeof ctx.setLineDash === 'function') ctx.setLineDash([]);
        break;
      case 'text':
        executeTextOp(ctx, op);
        break;
      case 'gradient': {
        pathForOp(ctx, op);
        ctx.fillStyle = createCanvasGradient(
          ctx, op.gradient, op.x, op.y, op.w, op.h);
        ctx.fill();
        if (op.stroke) {
          ctx.strokeStyle = op.stroke;
          ctx.lineWidth = Math.max(0.1, num(op.lineWidth, 1));
          ctx.stroke();
        }
        break;
      }
      case 'image':
        executeImageOp(ctx, op);
        break;
      case 'icon':
        drawIconPath(ctx, op.icon, op.x, op.y, Math.max(op.w, op.h),
          op.stroke || op.fill || '#374151',
          op.lineWidth, op.filled);
        break;
      case 'shadow':
        executeShadowOp(ctx, op);
        break;
      default:
        break;
    }
    ctx.restore();
  }

  function executeOps(ctx, ops) {
    if (!ctx || !Array.isArray(ops)) return;
    ops.forEach(function (op) {
      if (!op) return;
      if (op.op === 'save') {
        ctx.save();
        if (op.alpha !== undefined) ctx.globalAlpha = clamp01(op.alpha);
        return;
      }
      if (op.op === 'restore') {
        ctx.restore();
        return;
      }
      if (op.op === 'clip') {
        var clipRect = rect(op.x, op.y, op.w, op.h);
        if (op.radii) roundRectPath(ctx, clipRect.x, clipRect.y, clipRect.w, clipRect.h, op.radii);
        else rectPath(ctx, clipRect.x, clipRect.y, clipRect.w, clipRect.h);
        if (typeof ctx.clip === 'function') ctx.clip();
        return;
      }
      executeOp(ctx, op);
    });
  }

  /* paint(ctx, rootBox, opts)：套用 scroll/zoom 後執行 display list。
   * opts: scrollX/scrollY/zoom/width/height/hoverNode/activeNode/focusNode/
   *       selection/findMatches/caret/highlightNode/background */
  function paint(ctx, rootBox, opts) {
    if (!ctx) return [];
    var options = opts || {};
    var zoom = isNum(options.zoom) && options.zoom > 0 ? options.zoom : 1;
    var scrollX = num(options.scrollX);
    var scrollY = num(options.scrollY);
    var width = isNum(options.width) ? options.width
      : (ctx.canvas ? num(ctx.canvas.width) : 0);
    var height = isNum(options.height) ? options.height
      : (ctx.canvas ? num(ctx.canvas.height) : 0);
    ctx.save();
    if (options.background !== false && width > 0 && height > 0) {
      var background = options.background;
      if (!background && rootBox) {
        background = backgroundColorOf(computedOf(rootBox.node));
      }
      if (!background || isTransparentColor(background)) background = '#ffffff';
      ctx.fillStyle = colorToCss(parseColor(background) || background);
      ctx.fillRect(0, 0, width, height);
    }
    if (typeof ctx.scale === 'function' && zoom !== 1) ctx.scale(zoom, zoom);
    if (typeof ctx.translate === 'function' && (scrollX || scrollY)) {
      ctx.translate(-scrollX, -scrollY);
    }
    var ops = buildDisplayList(rootBox, options);
    executeOps(ctx, ops);
    ctx.restore();
    return ops;
  }

  /* ================================================================
   * 20. 命中測試
   * ================================================================ */

  /* textOffsetAt(item, x)：由 x 座標估計字元 offset（0..text.length）。 */
  function textOffsetAt(item, x) {
    if (!item) return 0;
    var text = str(item.text);
    if (!text.length) return 0;
    var font = item.font || '16px sans-serif';
    var parsed = parseFontString(font);
    var fullEstimate = estimateTextWidth(
      text, parsed.size, parsed.weight, parsed.monospace);
    var itemWidth = isNum(item.width) && item.width > 0 ? item.width : fullEstimate;
    var scale = fullEstimate > 0 ? itemWidth / fullEstimate : 1;
    var localX = num(x) - num(item.x);
    if (localX <= 0) return 0;
    var cursor = 0;
    for (var i = 0; i < text.length; i++) {
      var charW = estimateTextWidth(text.charAt(i),
        parsed.size, parsed.weight, parsed.monospace) * scale;
      if (localX < cursor + charW / 2) return i;
      cursor += charW;
    }
    return text.length;
  }

  function collectHitCandidates(box, state, candidates, counter) {
    if (!box || typeof box !== 'object') return;
    var node = box.node || null;
    var computed = computedOf(node);
    if (box.computed) computed = box.computed;
    if (displayOf(box, computed) === 'none') return;
    var visibility = cssValue(computed, 'visibility', '');
    var effectiveVisibility = visibility ? lower(visibility) : state.visibility;
    var alpha = state.alpha * opacityOf(computed);
    var transform = state.transform;
    var parsedTransform = parseTransform(
      cssValue(computed, 'transform', ''),
      num(box.width), num(box.height), fontSizeOf(computed, 16));
    if (parsedTransform) {
      var around = matrixAroundOrigin(parsedTransform, transformOriginOf(computed, box));
      transform = transform ? multiplyMatrix(transform, around) : around;
    }
    var clip = state.clip;
    if (box.clip) {
      clip = intersectRects(clip, rect(
        num(box.clip.x), num(box.clip.y),
        num(box.clip.w !== undefined ? box.clip.w : box.clip.width),
        num(box.clip.h !== undefined ? box.clip.h : box.clip.height)));
    }
    var overflow = overflowOf(box, computed);
    if (clipsOverflow(overflow.x) || clipsOverflow(overflow.y)) {
      clip = intersectRects(clip, paddingRectOf(box));
    }
    var bucket = state.bucket;
    var z = state.z;
    var positioned = isPositioned(computed) || box.positioned;
    var ownZ = zIndexOf(box, computed);
    if (positioned && ownZ !== null) {
      bucket = ownZ < 0 ? 1 : (ownZ > 0 ? 6 : 5);
      z = ownZ;
    } else if (positioned && state.bucket <= 3) {
      bucket = 5;
      z = 0;
    } else if (floatOf(box, computed) !== 'none' && state.bucket <= 2) {
      bucket = 3;
      z = 0;
    }
    var order = counter.value++;
    var childState = {
      alpha: alpha, clip: clip, transform: transform,
      visibility: effectiveVisibility, bucket: bucket, z: z
    };
    if (effectiveVisibility === 'visible' && alpha > 0 &&
        pointerEventsOf(computed) !== 'none') {
      candidates.push({
        kind: 'box',
        box: box,
        node: node,
        bucket: bucket, z: z, sub: 2, order: order,
        clip: clip, transform: transform
      });
      var lines = Array.isArray(box.lines) ? box.lines : [];
      lines.forEach(function (line) {
        var items = line && Array.isArray(line.items) ? line.items : [];
        items.forEach(function (item) {
          candidates.push({
            kind: 'text',
            box: box,
            node: item.node || node,
            line: line,
            lineItem: item,
            bucket: bucket, z: z, sub: 4, order: order,
            clip: clip, transform: transform
          });
        });
      });
    }
    boxChildren(box).forEach(function (child) {
      collectHitCandidates(child, childState, candidates, counter);
    });
  }

  function candidateContains(candidate, x, y) {
    var local = { x: x, y: y };
    if (candidate.transform) {
      var inverse = invertMatrix(candidate.transform);
      if (inverse) local = applyMatrixToPoint(inverse, x, y);
    }
    if (candidate.clip && !pointInRect(local.x, local.y, candidate.clip)) {
      return null;
    }
    if (candidate.kind === 'text') {
      var item = candidate.lineItem;
      var itemRect = rect(item.x, item.y,
        isNum(item.width) ? item.width : 0,
        isNum(item.height) ? item.height
          : (candidate.line.height || 18));
      if (!pointInRect(local.x, local.y, itemRect)) return null;
      return local;
    }
    if (!pointInRect(local.x, local.y, rectFromBox(candidate.box))) return null;
    return local;
  }

  /* hitTest(rootBox, x, y) -> {node, box, lineItem, line, offset, x, y} | null
   * 座標為文件座標（呼叫端先把 viewport 座標換算掉 scroll/zoom）。 */
  function hitTest(rootBox, x, y) {
    if (!rootBox) return null;
    var candidates = [];
    collectHitCandidates(rootBox, {
      alpha: 1, clip: null, transform: null,
      visibility: 'visible', bucket: 2, z: 0
    }, candidates, { value: 0 });
    candidates.sort(compareEntries);
    for (var i = candidates.length - 1; i >= 0; i--) {
      var candidate = candidates[i];
      var local = candidateContains(candidate, num(x), num(y));
      if (!local) continue;
      if (candidate.kind === 'text') {
        return {
          node: candidate.node,
          box: candidate.box,
          lineItem: candidate.lineItem,
          line: candidate.line,
          offset: textOffsetAt(candidate.lineItem, local.x),
          x: x,
          y: y
        };
      }
      var lineItem = null;
      var foundLine = null;
      var lines = Array.isArray(candidate.box.lines) ? candidate.box.lines : [];
      for (var li = 0; li < lines.length && !lineItem; li++) {
        var items = lines[li] && Array.isArray(lines[li].items)
          ? lines[li].items : [];
        for (var ii = 0; ii < items.length; ii++) {
          var itemRect = rect(items[ii].x, items[ii].y,
            num(items[ii].width),
            isNum(items[ii].height) ? items[ii].height : (lines[li].height || 18));
          if (pointInRect(local.x, local.y, itemRect)) {
            lineItem = items[ii];
            foundLine = lines[li];
            break;
          }
        }
      }
      return {
        node: lineItem && lineItem.node ? lineItem.node : candidate.node,
        box: candidate.box,
        lineItem: lineItem,
        line: foundLine,
        offset: lineItem ? textOffsetAt(lineItem, local.x) : null,
        x: x,
        y: y
      };
    }
    return null;
  }

  /* viewport 座標轉文件座標（UI 事件處理用）。 */
  function viewportToDocument(x, y, opts) {
    var options = opts || {};
    var zoom = isNum(options.zoom) && options.zoom > 0 ? options.zoom : 1;
    return {
      x: num(x) / zoom + num(options.scrollX),
      y: num(y) / zoom + num(options.scrollY)
    };
  }

  function documentToViewport(x, y, opts) {
    var options = opts || {};
    var zoom = isNum(options.zoom) && options.zoom > 0 ? options.zoom : 1;
    return {
      x: (num(x) - num(options.scrollX)) * zoom,
      y: (num(y) - num(options.scrollY)) * zoom
    };
  }

  /* ================================================================
   * 21. 除錯輔助：display list 摘要與驗證
   * ================================================================ */

  var KNOWN_OPS = {
    rect: true, roundRect: true, text: true, line: true, image: true,
    clip: true, save: true, restore: true, shadow: true, gradient: true,
    circle: true, ellipse: true, polygon: true, path: true, icon: true
  };

  function countOps(ops) {
    var counts = {};
    toArray(ops).forEach(function (op) {
      if (!op || !op.op) return;
      counts[op.op] = (counts[op.op] || 0) + 1;
    });
    return counts;
  }

  function validateOps(ops) {
    var problems = [];
    if (!Array.isArray(ops)) {
      return { ok: false, problems: ['display list 不是陣列'] };
    }
    ops.forEach(function (op, index) {
      if (!op || typeof op !== 'object') {
        problems.push('#' + index + ' 不是物件');
        return;
      }
      if (!KNOWN_OPS[op.op]) {
        problems.push('#' + index + ' 未知 op：' + op.op);
      }
      ['x', 'y', 'w', 'h'].forEach(function (field) {
        if (op[field] !== undefined && !isNum(op[field])) {
          problems.push('#' + index + ' ' + op.op + '.' + field + ' 不是數字');
        }
      });
      if (op.op === 'text' && typeof op.text !== 'string') {
        problems.push('#' + index + ' text op 缺少 text 字串');
      }
      if (op.op === 'gradient' && !op.gradient) {
        problems.push('#' + index + ' gradient op 缺少 gradient');
      }
      if (op.alpha !== undefined && (op.alpha < 0 || op.alpha > 1)) {
        problems.push('#' + index + ' alpha 超出 0..1');
      }
    });
    return { ok: problems.length === 0, problems: problems };
  }

  function describeOp(op, index) {
    var parts = ['#' + index, op.op];
    if (isNum(op.x) && isNum(op.y)) {
      parts.push('@' + round2(op.x) + ',' + round2(op.y));
    }
    if (isNum(op.w) && isNum(op.h)) {
      parts.push(round2(op.w) + '×' + round2(op.h));
    }
    if (op.text) parts.push('「' + truncateText(op.text, 24) + '」');
    if (op.fill) parts.push('fill=' + op.fill);
    if (op.stroke) parts.push('stroke=' + op.stroke);
    if (op.node) parts.push('<' + (tagOf(op.node) || 'text') + '>');
    return parts.join(' ');
  }

  function describeDisplayList(ops, limit) {
    var list = toArray(ops);
    var max = isNum(limit) ? limit : 200;
    var lines = list.slice(0, max).map(describeOp);
    if (list.length > max) {
      lines.push('… 其餘 ' + (list.length - max) + ' 個 ops 省略');
    }
    return lines.join('\n');
  }

  function opsBounds(ops) {
    var bounds = null;
    toArray(ops).forEach(function (op) {
      if (!op || !isNum(op.x) || !isNum(op.y)) return;
      var area = rect(op.x, op.y, num(op.w), num(op.h));
      bounds = bounds ? unionRects(bounds, area) : area;
    });
    return bounds;
  }

  /* ================================================================
   * 22. 匯出
   * ================================================================ */

  B.paint = {
    buildDisplayList: buildDisplayList,
    paint: paint,
    executeOps: executeOps,
    executeOp: executeOp,
    hitTest: hitTest,
    textOffsetAt: textOffsetAt,
    viewportToDocument: viewportToDocument,
    documentToViewport: documentToViewport,
    parseGradient: parseGradient,
    hashString: hashString,
    placeholderScene: placeholderScene,
    fontString: fontString,
    roundRectPath: roundRectPath,
    parseColor: parseColor,
    colorToCss: colorToCss,
    parseLength: parseLength,
    parseBoxShadow: parseBoxShadow,
    parseTextShadow: parseTextShadow,
    parseBorderRadius: parseBorderRadius,
    estimateTextWidth: estimateTextWidth,
    sceneVariantForSeed: sceneVariantForSeed,
    countOps: countOps,
    validateOps: validateOps,
    describeDisplayList: describeDisplayList,
    opsBounds: opsBounds,
    NAMED_COLORS: NAMED_COLORS,
    SCENE_VARIANTS: SCENE_VARIANTS,
    MARKER_STYLES: MARKER_STYLES
  };
})();
