/* WhiskyBoss Everything — os2-themes.js
   OS 2.0 主題引擎 + 程序化桌布產生器。
   14 個內建主題、自訂主題 CRUD、色彩數學（hex/rgb/hsl/hsv、對比度、
   色彩和諧配色）、12 種種子隨機桌布、外觀偏好（字型/密度/圓角/模糊）、
   依時間自動深淺色排程與無障礙對比報告。
   主題透過 CSS 自訂屬性（--os2-* 與既有 --accent/--surface/--text 等）
   加上注入的 <style id="os2-theme-style"> 套用，不依賴桌面內部實作。
   Plain script, no modules, no external dependencies.
   Safe to load in Node without a DOM (registrations are guarded). */
var KOS = globalThis.KOS || (globalThis.KOS = {});

(function () {
  'use strict';

  /* ------------------------------------------------------------------ */
  /* Small shared helpers                                                */
  /* ------------------------------------------------------------------ */

  function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }
  function isNum(v) { return typeof v === 'number' && isFinite(v); }
  function num(v, fallback) { return isNum(v) ? v : fallback; }
  function pad2(n) { return (n < 10 ? '0' : '') + n; }
  function clone(obj) {
    if (obj == null) return obj;
    return JSON.parse(JSON.stringify(obj));
  }
  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }
  function slugify(name, fallback) {
    var s = String(name == null ? '' : name).trim().toLowerCase()
      .replace(/[^a-z0-9\u4e00-\u9fff]+/g, '-')
      .replace(/^-+|-+$/g, '');
    return s || (fallback || 'custom');
  }

  /* Defensive wrappers around contracts owned by other teams. A private
     in-memory store keeps CRUD working in headless tests (stub KOS). */
  var memStore = {};
  function sGet(key, fallback) {
    try {
      if (KOS.storage && KOS.storage.get) {
        var v = KOS.storage.get(key, undefined);
        if (v !== undefined) return v;
      }
    } catch (e) { /* storage unavailable */ }
    if (Object.prototype.hasOwnProperty.call(memStore, key)) {
      return clone(memStore[key]);
    }
    return fallback;
  }
  function sSet(key, value) {
    memStore[key] = clone(value);
    try { if (KOS.storage && KOS.storage.set) KOS.storage.set(key, value); }
    catch (e) { /* ignore */ }
  }
  function notify(title, body, icon) {
    try { if (KOS.notify) KOS.notify(title, body, icon); } catch (e) { /* ignore */ }
  }
  function emit(name, data) {
    try { if (KOS.bus && KOS.bus.emit) KOS.bus.emit(name, data); } catch (e) { /* ignore */ }
  }
  function settingSet(key, value) {
    try { if (KOS.settings && KOS.settings.set) KOS.settings.set(key, value); }
    catch (e) { /* ignore */ }
  }
  function fs() { return KOS.fs || null; }
  function fsExists(path) {
    try { return !!(fs() && fs().exists(path)); } catch (e) { return false; }
  }
  function ensureDir(path) {
    var f = fs();
    if (!f) return false;
    var parts = path.split('/').filter(Boolean);
    var cur = '';
    for (var i = 0; i < parts.length; i++) {
      cur += '/' + parts[i];
      if (!fsExists(cur)) { try { f.mkdir(cur); } catch (e) { /* race */ } }
    }
    return fsExists(path);
  }
  function hasDom() {
    return typeof document !== 'undefined' && !!document &&
      typeof document.createElement === 'function';
  }

  /* DOM helpers (only called inside open(), i.e. in a browser). */
  function h(tag, style, text, parent) {
    var el = document.createElement(tag);
    if (style) el.setAttribute('style', style);
    if (text != null) el.textContent = text;
    if (parent) parent.appendChild(el);
    return el;
  }
  var BTN = 'padding:5px 10px;border:1px solid rgba(128,128,128,.45);' +
    'border-radius:6px;background:rgba(128,128,128,.12);color:inherit;' +
    'cursor:pointer;font-size:13px;line-height:1.2;white-space:nowrap;';
  var BTN_ON = BTN + 'background:var(--os2-accent,#2f6fed);color:#fff;' +
    'border-color:var(--os2-accent,#2f6fed);';
  var INPUT = 'padding:5px 8px;border:1px solid rgba(128,128,128,.45);' +
    'border-radius:6px;background:rgba(128,128,128,.08);color:inherit;' +
    'font-size:13px;box-sizing:border-box;';
  var TOOLBAR = 'display:flex;align-items:center;gap:6px;flex-wrap:wrap;' +
    'padding:7px 9px;border-bottom:1px solid rgba(128,128,128,.3);' +
    'flex:0 0 auto;';
  var STATUSBAR = 'display:flex;align-items:center;gap:14px;flex-wrap:wrap;' +
    'padding:5px 10px;border-top:1px solid rgba(128,128,128,.3);' +
    'font-size:12px;opacity:.85;flex:0 0 auto;';
  var SECTION = 'font-size:13px;font-weight:700;margin:14px 0 7px;';
  var HINT = 'font-size:12px;opacity:.75;line-height:1.55;';

  function btn(label, parent, onClick, title) {
    var b = h('button', BTN, label, parent);
    b.type = 'button';
    if (title) b.title = title;
    if (onClick) b.addEventListener('click', onClick);
    return b;
  }
  function rootBox(win) {
    var body = win.body;
    body.innerHTML = '';
    body.style.display = 'flex';
    body.style.flexDirection = 'column';
    body.style.height = '100%';
    body.style.overflow = 'hidden';
    if (!body.style.position) body.style.position = 'relative';
    return body;
  }
  function labeledRow(parent, labelText) {
    var row = h('div',
      'display:flex;align-items:center;gap:8px;margin:5px 0;flex-wrap:wrap;',
      null, parent);
    h('span', 'min-width:104px;font-size:13px;', labelText, row);
    return row;
  }
  function selectBox(parent, options, value, onChange) {
    var sel = h('select', INPUT, null, parent);
    options.forEach(function (opt) {
      var o = h('option', null, opt.label, sel);
      o.value = opt.value;
      if (String(opt.value) === String(value)) o.selected = true;
    });
    if (onChange) sel.addEventListener('change', function () { onChange(sel.value); });
    return sel;
  }
  function sliderRow(parent, labelText, min, max, step, value, fmt, onInput) {
    var row = labeledRow(parent, labelText);
    var input = h('input', 'flex:1 1 140px;min-width:110px;', null, row);
    input.type = 'range';
    input.min = min; input.max = max; input.step = step; input.value = value;
    var out = h('span', 'min-width:58px;font-size:12px;text-align:right;',
      fmt ? fmt(value) : String(value), row);
    input.addEventListener('input', function () {
      var v = parseFloat(input.value);
      out.textContent = fmt ? fmt(v) : String(v);
      if (onInput) onInput(v);
    });
    return { row: row, input: input, out: out };
  }

  /* ------------------------------------------------------------------ */
  /* Seeded RNG (mulberry32) — same seed, same sequence, everywhere.     */
  /* ------------------------------------------------------------------ */

  function hashSeed(seed) {
    if (isNum(seed)) return Math.floor(Math.abs(seed)) >>> 0 || 1;
    var s = String(seed == null ? 'kavalan' : seed);
    var hash = 2166136261 >>> 0;
    for (var i = 0; i < s.length; i++) {
      hash ^= s.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }
    return (hash >>> 0) || 1;
  }
  function makeRng(seed) {
    var state = hashSeed(seed);
    function next() {
      state = (state + 0x6D2B79F5) >>> 0;
      var t = state;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    }
    next.range = function (lo, hi) { return lo + next() * (hi - lo); };
    next.int = function (lo, hi) { return Math.floor(next.range(lo, hi + 1)); };
    next.pick = function (arr) { return arr[Math.floor(next() * arr.length)]; };
    next.chance = function (p) { return next() < p; };
    next.sign = function () { return next() < 0.5 ? -1 : 1; };
    return next;
  }
  function rngSequence(seed, count) {
    var rng = makeRng(seed);
    var out = [];
    for (var i = 0; i < (count || 8); i++) out.push(rng());
    return out;
  }

  /* ------------------------------------------------------------------ */
  /* Color math                                                          */
  /* ------------------------------------------------------------------ */

  var NAMED_COLORS = {
    black: '#000000', white: '#ffffff', red: '#ff0000', green: '#008000',
    blue: '#0000ff', yellow: '#ffff00', cyan: '#00ffff', magenta: '#ff00ff',
    gray: '#808080', grey: '#808080', silver: '#c0c0c0', maroon: '#800000',
    olive: '#808000', lime: '#00ff00', aqua: '#00ffff', teal: '#008080',
    navy: '#000080', purple: '#800080', fuchsia: '#ff00ff', orange: '#ffa500',
    pink: '#ffc0cb', brown: '#a52a2a', gold: '#ffd700', coral: '#ff7f50',
    salmon: '#fa8072', khaki: '#f0e68c', beige: '#f5f5dc', ivory: '#fffff0',
    lavender: '#e6e6fa', violet: '#ee82ee', indigo: '#4b0082',
    crimson: '#dc143c', tomato: '#ff6347', turquoise: '#40e0d0',
    skyblue: '#87ceeb', steelblue: '#4682b4', seagreen: '#2e8b57',
    forestgreen: '#228b22', darkblue: '#00008b', hotpink: '#ff69b4',
    orchid: '#da70d6', plum: '#dda0dd', slateblue: '#6a5acd',
    chocolate: '#d2691e', peru: '#cd853f', tan: '#d2b48c', wheat: '#f5deb3',
    snow: '#fffafa', azure: '#f0ffff', mintcream: '#f5fffa',
    transparent: '#00000000'
  };

  function parseColor(input) {
    if (input == null) return null;
    if (typeof input === 'object') {
      if (isNum(input.r) && isNum(input.g) && isNum(input.b)) {
        return {
          r: clamp(Math.round(input.r), 0, 255),
          g: clamp(Math.round(input.g), 0, 255),
          b: clamp(Math.round(input.b), 0, 255),
          a: clamp(isNum(input.a) ? input.a : 1, 0, 1)
        };
      }
      if (isNum(input.h) && isNum(input.s) && isNum(input.l)) {
        var fromHsl = hslToRgb(input.h, input.s, input.l);
        fromHsl.a = clamp(isNum(input.a) ? input.a : 1, 0, 1);
        return fromHsl;
      }
      return null;
    }
    var s = String(input).trim().toLowerCase();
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
      return null;
    }
    m = s.match(/^rgba?\(\s*([\d.]+)(%?)\s*[, ]\s*([\d.]+)(%?)\s*[, ]\s*([\d.]+)(%?)\s*(?:[,/]\s*([\d.]+)(%?)\s*)?\)$/);
    if (m) {
      function chan(v, pct) {
        var n = parseFloat(v);
        return clamp(Math.round(pct ? n * 255 / 100 : n), 0, 255);
      }
      var alpha = 1;
      if (m[7] !== undefined) {
        alpha = parseFloat(m[7]);
        if (m[8]) alpha = alpha / 100;
      }
      return {
        r: chan(m[1], m[2]), g: chan(m[3], m[4]), b: chan(m[5], m[6]),
        a: clamp(alpha, 0, 1)
      };
    }
    m = s.match(/^hsla?\(\s*(-?[\d.]+)(?:deg)?\s*[, ]\s*([\d.]+)%\s*[, ]\s*([\d.]+)%\s*(?:[,/]\s*([\d.]+)(%?)\s*)?\)$/);
    if (m) {
      var rgb = hslToRgb(parseFloat(m[1]),
        parseFloat(m[2]) / 100, parseFloat(m[3]) / 100);
      var ha = 1;
      if (m[4] !== undefined) {
        ha = parseFloat(m[4]);
        if (m[5]) ha = ha / 100;
      }
      rgb.a = clamp(ha, 0, 1);
      return rgb;
    }
    return null;
  }
  function isValidColor(input) { return parseColor(input) !== null; }
  function toHex(color, withAlpha) {
    var c = parseColor(color);
    if (!c) return '#000000';
    function part(v) {
      var t = clamp(Math.round(v), 0, 255).toString(16);
      return t.length === 1 ? '0' + t : t;
    }
    var out = '#' + part(c.r) + part(c.g) + part(c.b);
    if (withAlpha || c.a < 1) out += part(c.a * 255);
    return out;
  }
  function normalizeHex(color, fallback) {
    var c = parseColor(color);
    return c ? toHex({ r: c.r, g: c.g, b: c.b, a: 1 }) : (fallback || '#000000');
  }
  function rgbString(color) {
    var c = parseColor(color) || { r: 0, g: 0, b: 0, a: 1 };
    return 'rgb(' + c.r + ', ' + c.g + ', ' + c.b + ')';
  }
  function rgbaString(color, alpha) {
    var c = parseColor(color) || { r: 0, g: 0, b: 0, a: 1 };
    var a = isNum(alpha) ? clamp(alpha, 0, 1) : c.a;
    return 'rgba(' + c.r + ', ' + c.g + ', ' + c.b + ', ' +
      (Math.round(a * 1000) / 1000) + ')';
  }
  function rgbToHsl(color) {
    var c = parseColor(color);
    if (!c) return { h: 0, s: 0, l: 0, a: 1 };
    var r = c.r / 255, g = c.g / 255, b = c.b / 255;
    var max = Math.max(r, g, b), min = Math.min(r, g, b);
    var l = (max + min) / 2;
    var d = max - min;
    var h = 0, s = 0;
    if (d !== 0) {
      s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
      if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) * 60;
      else if (max === g) h = ((b - r) / d + 2) * 60;
      else h = ((r - g) / d + 4) * 60;
    }
    return { h: h, s: s, l: l, a: c.a };
  }
  function hueToRgb(p, q, t) {
    if (t < 0) t += 1;
    if (t > 1) t -= 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t;
    if (t < 1 / 2) return q;
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
    return p;
  }
  function hslToRgb(h, s, l) {
    h = ((num(h, 0) % 360) + 360) % 360;
    s = clamp(num(s, 0), 0, 1);
    l = clamp(num(l, 0), 0, 1);
    var hk = h / 360;
    var r, g, b;
    if (s === 0) {
      r = g = b = l;
    } else {
      var q = l < 0.5 ? l * (1 + s) : l + s - l * s;
      var p = 2 * l - q;
      r = hueToRgb(p, q, hk + 1 / 3);
      g = hueToRgb(p, q, hk);
      b = hueToRgb(p, q, hk - 1 / 3);
    }
    return {
      r: clamp(Math.round(r * 255), 0, 255),
      g: clamp(Math.round(g * 255), 0, 255),
      b: clamp(Math.round(b * 255), 0, 255),
      a: 1
    };
  }
  function hslString(color) {
    var hsl = rgbToHsl(color);
    return 'hsl(' + Math.round(hsl.h) + ', ' + Math.round(hsl.s * 100) +
      '%, ' + Math.round(hsl.l * 100) + '%)';
  }
  function rgbToHsv(color) {
    var c = parseColor(color);
    if (!c) return { h: 0, s: 0, v: 0, a: 1 };
    var r = c.r / 255, g = c.g / 255, b = c.b / 255;
    var max = Math.max(r, g, b), min = Math.min(r, g, b);
    var d = max - min;
    var h = 0;
    if (d !== 0) {
      if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) * 60;
      else if (max === g) h = ((b - r) / d + 2) * 60;
      else h = ((r - g) / d + 4) * 60;
    }
    return { h: h, s: max === 0 ? 0 : d / max, v: max, a: c.a };
  }
  function hsvToRgb(h, s, v) {
    h = ((num(h, 0) % 360) + 360) % 360;
    s = clamp(num(s, 0), 0, 1);
    v = clamp(num(v, 0), 0, 1);
    var c = v * s;
    var x = c * (1 - Math.abs((h / 60) % 2 - 1));
    var m = v - c;
    var r = 0, g = 0, b = 0;
    if (h < 60) { r = c; g = x; }
    else if (h < 120) { r = x; g = c; }
    else if (h < 180) { g = c; b = x; }
    else if (h < 240) { g = x; b = c; }
    else if (h < 300) { r = x; b = c; }
    else { r = c; b = x; }
    return {
      r: clamp(Math.round((r + m) * 255), 0, 255),
      g: clamp(Math.round((g + m) * 255), 0, 255),
      b: clamp(Math.round((b + m) * 255), 0, 255),
      a: 1
    };
  }
  function withHsl(color, patch) {
    var hsl = rgbToHsl(color);
    if (isNum(patch.h)) hsl.h = patch.h;
    if (isNum(patch.s)) hsl.s = patch.s;
    if (isNum(patch.l)) hsl.l = patch.l;
    var rgb = hslToRgb(hsl.h, hsl.s, hsl.l);
    rgb.a = hsl.a;
    return toHex(rgb);
  }
  function lighten(color, amount) {
    var hsl = rgbToHsl(color);
    return withHsl(color, { l: clamp(hsl.l + num(amount, 0.1), 0, 1) });
  }
  function darken(color, amount) {
    return lighten(color, -Math.abs(num(amount, 0.1)));
  }
  function saturate(color, amount) {
    var hsl = rgbToHsl(color);
    return withHsl(color, { s: clamp(hsl.s + num(amount, 0.1), 0, 1) });
  }
  function desaturate(color, amount) {
    return saturate(color, -Math.abs(num(amount, 0.1)));
  }
  function rotateHue(color, degrees) {
    var hsl = rgbToHsl(color);
    return withHsl(color, { h: hsl.h + num(degrees, 0) });
  }
  function complement(color) { return rotateHue(color, 180); }
  function invert(color) {
    var c = parseColor(color) || { r: 0, g: 0, b: 0, a: 1 };
    return toHex({ r: 255 - c.r, g: 255 - c.g, b: 255 - c.b, a: c.a });
  }
  function grayscale(color) {
    var c = parseColor(color) || { r: 0, g: 0, b: 0, a: 1 };
    var y = Math.round(0.299 * c.r + 0.587 * c.g + 0.114 * c.b);
    return toHex({ r: y, g: y, b: y, a: c.a });
  }
  function mix(colorA, colorB, weight) {
    var a = parseColor(colorA) || { r: 0, g: 0, b: 0, a: 1 };
    var b = parseColor(colorB) || { r: 255, g: 255, b: 255, a: 1 };
    var w = clamp(isNum(weight) ? weight : 0.5, 0, 1);
    return toHex({
      r: a.r + (b.r - a.r) * w,
      g: a.g + (b.g - a.g) * w,
      b: a.b + (b.b - a.b) * w,
      a: a.a + (b.a - a.a) * w
    });
  }
  function withAlpha(color, alpha) {
    var c = parseColor(color) || { r: 0, g: 0, b: 0, a: 1 };
    c.a = clamp(num(alpha, 1), 0, 1);
    return toHex(c, true);
  }
  function channelLuminance(v) {
    var s = v / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  }
  function luminance(color) {
    var c = parseColor(color);
    if (!c) return 0;
    return 0.2126 * channelLuminance(c.r) +
      0.7152 * channelLuminance(c.g) +
      0.0722 * channelLuminance(c.b);
  }
  function contrastRatio(colorA, colorB) {
    var la = luminance(colorA);
    var lb = luminance(colorB);
    var hi = Math.max(la, lb), lo = Math.min(la, lb);
    return (hi + 0.05) / (lo + 0.05);
  }
  function isDark(color) { return luminance(color) < 0.18; }
  function readableText(bg, darkText, lightText) {
    var dark = darkText || '#111418';
    var light = lightText || '#f7f9fb';
    return contrastRatio(bg, dark) >= contrastRatio(bg, light) ? dark : light;
  }
  function ensureContrast(fg, bg, target) {
    var goal = clamp(num(target, 4.5), 1, 21);
    var current = normalizeHex(fg, '#000000');
    if (contrastRatio(current, bg) >= goal) return current;
    var hsl = rgbToHsl(current);
    var direction = luminance(bg) > 0.18 ? -1 : 1;
    for (var i = 1; i <= 40; i++) {
      var l = clamp(hsl.l + direction * i * 0.025, 0, 1);
      var candidate = withHsl(current, { l: l });
      if (contrastRatio(candidate, bg) >= goal) return candidate;
      if (l === 0 || l === 1) break;
    }
    return readableText(bg);
  }
  function colorDistance(colorA, colorB) {
    var a = parseColor(colorA), b = parseColor(colorB);
    if (!a || !b) return Infinity;
    var dr = a.r - b.r, dg = a.g - b.g, db = a.b - b.b;
    var rm = (a.r + b.r) / 2;
    return Math.sqrt((2 + rm / 256) * dr * dr + 4 * dg * dg +
      (2 + (255 - rm) / 256) * db * db);
  }
  function colorTemperature(color) {
    var hsl = rgbToHsl(color);
    if (hsl.s < 0.08) return '中性';
    if (hsl.h < 75 || hsl.h >= 330) return '暖色';
    if (hsl.h < 165) return '中性偏暖';
    return '冷色';
  }
  function hueName(color) {
    var hsl = rgbToHsl(color);
    if (hsl.s < 0.08) return hsl.l > 0.85 ? '白' : (hsl.l < 0.12 ? '黑' : '灰');
    var names = ['紅', '橙', '黃', '黃綠', '綠', '青綠', '青', '藍',
      '靛', '紫', '洋紅', '粉紅'];
    return names[Math.floor(((hsl.h + 15) % 360) / 30)];
  }
  function gradientStops(colors, angle) {
    var list = (colors || []).filter(isValidColor).map(function (c) {
      return normalizeHex(c);
    });
    if (!list.length) list = ['#0b1220', '#14b8a6'];
    if (list.length === 1) list.push(lighten(list[0], 0.18));
    var parts = list.map(function (c, i) {
      return c + ' ' + Math.round(i * 100 / (list.length - 1)) + '%';
    });
    return 'linear-gradient(' + Math.round(num(angle, 135)) + 'deg, ' +
      parts.join(', ') + ')';
  }

  /* ------------------------------------------------------------------ */
  /* Palette generation from a single seed color                         */
  /* ------------------------------------------------------------------ */

  var HARMONIES = [
    { id: 'complementary', name: '互補色', offsets: [0, 180] },
    { id: 'analogous', name: '類似色', offsets: [-40, -20, 0, 20, 40] },
    { id: 'triadic', name: '三角色', offsets: [0, 120, 240] },
    { id: 'split', name: '分裂互補', offsets: [0, 150, 210] },
    { id: 'tetradic', name: '四角色', offsets: [0, 90, 180, 270] },
    { id: 'square', name: '正方形', offsets: [0, 90, 180, 270] },
    { id: 'monochromatic', name: '單色階', offsets: [0, 0, 0, 0, 0] }
  ];
  function harmonyById(id) {
    for (var i = 0; i < HARMONIES.length; i++) {
      if (HARMONIES[i].id === id) return HARMONIES[i];
    }
    return HARMONIES[1];
  }
  function harmonyColors(seed, harmonyId) {
    var base = normalizeHex(seed, '#2f6fed');
    var harmony = harmonyById(harmonyId);
    if (harmony.id === 'monochromatic') {
      var hsl = rgbToHsl(base);
      return [0.18, 0.34, 0.5, 0.66, 0.82].map(function (l) {
        return withHsl(base, { l: l, s: clamp(hsl.s, 0.25, 0.85) });
      });
    }
    return harmony.offsets.map(function (offset) {
      return rotateHue(base, offset);
    });
  }
  function shadeScale(seed, steps) {
    var n = clamp(Math.round(num(steps, 9)), 2, 21);
    var hsl = rgbToHsl(normalizeHex(seed, '#2f6fed'));
    var out = [];
    for (var i = 0; i < n; i++) {
      var t = i / (n - 1);
      out.push({
        step: i,
        hex: withHsl(seed, {
          l: 0.94 - t * 0.84,
          s: clamp(hsl.s * (0.55 + t * 0.6), 0.08, 0.95)
        })
      });
    }
    return out;
  }
  function generatePalette(seed, options) {
    options = options || {};
    var base = normalizeHex(seed, '#2f6fed');
    var hsl = rgbToHsl(base);
    var mode = options.mode === 'light' ? 'light' : 'dark';
    var harmony = harmonyById(options.harmony || 'analogous');
    var hues = harmonyColors(base, harmony.id);
    var accent = ensureContrast(
      withHsl(base, { s: clamp(Math.max(hsl.s, 0.55), 0, 0.92),
        l: mode === 'dark' ? clamp(hsl.l, 0.52, 0.68) : clamp(hsl.l, 0.34, 0.48) }),
      mode === 'dark' ? '#10141c' : '#ffffff', 3);
    var accent2raw = hues.length > 1 ? hues[hues.length - 1] : complement(base);
    var accent2 = withHsl(accent2raw, {
      s: clamp(Math.max(rgbToHsl(accent2raw).s, 0.5), 0, 0.92),
      l: mode === 'dark' ? 0.62 : 0.42
    });
    var colors;
    if (mode === 'dark') {
      colors = {
        bg: withHsl(base, { s: clamp(hsl.s * 0.45, 0.08, 0.4), l: 0.07 }),
        surface: withHsl(base, { s: clamp(hsl.s * 0.4, 0.06, 0.36), l: 0.12 }),
        surface2: withHsl(base, { s: clamp(hsl.s * 0.38, 0.06, 0.34), l: 0.18 }),
        text: withHsl(base, { s: clamp(hsl.s * 0.25, 0.04, 0.2), l: 0.93 }),
        muted: withHsl(base, { s: clamp(hsl.s * 0.3, 0.05, 0.25), l: 0.68 }),
        accent: accent,
        accent2: accent2,
        border: withHsl(base, { s: clamp(hsl.s * 0.35, 0.06, 0.3), l: 0.28 }),
        success: '#34d399',
        warning: '#fbbf24',
        danger: '#f87171'
      };
    } else {
      colors = {
        bg: withHsl(base, { s: clamp(hsl.s * 0.35, 0.05, 0.3), l: 0.96 }),
        surface: '#ffffff',
        surface2: withHsl(base, { s: clamp(hsl.s * 0.4, 0.06, 0.34), l: 0.91 }),
        text: withHsl(base, { s: clamp(hsl.s * 0.45, 0.08, 0.4), l: 0.13 }),
        muted: withHsl(base, { s: clamp(hsl.s * 0.35, 0.06, 0.3), l: 0.42 }),
        accent: accent,
        accent2: accent2,
        border: withHsl(base, { s: clamp(hsl.s * 0.35, 0.06, 0.3), l: 0.8 }),
        success: '#059669',
        warning: '#d97706',
        danger: '#dc2626'
      };
    }
    colors.text = ensureContrast(colors.text, colors.bg, 7);
    colors.muted = ensureContrast(colors.muted, colors.bg, 4.5);
    return {
      seed: base,
      mode: mode,
      harmony: harmony.id,
      harmonyName: harmony.name,
      hues: hues,
      colors: colors,
      shades: shadeScale(base, 9),
      wallpaperPalette: mode === 'dark'
        ? [colors.bg, darken(accent, 0.18), accent, accent2]
        : [colors.bg, lighten(accent, 0.28), accent, accent2]
    };
  }
  function themeFromSeed(seed, options) {
    options = options || {};
    var palette = generatePalette(seed, options);
    var name = options.name ||
      (hueName(seed) + (palette.mode === 'dark' ? '夜色' : '晨光'));
    return normalizeTheme({
      id: options.id || ('seed-' + slugify(name) + '-' +
        palette.seed.slice(1)),
      name: name,
      mode: palette.mode,
      colors: palette.colors,
      radius: num(options.radius, 12),
      fontScale: num(options.fontScale, 1),
      shadow: palette.mode === 'dark'
        ? '0 18px 55px rgba(0,0,0,.55)' : '0 14px 40px rgba(30,40,60,.18)',
      wallpaper: {
        type: options.wallpaperType || 'aurora',
        params: {
          palette: palette.wallpaperPalette,
          seed: options.seedValue == null ? hashSeed(palette.seed) % 100000
            : options.seedValue,
          density: 0.6,
          angle: 135
        }
      },
      custom: true
    });
  }

  /* ------------------------------------------------------------------ */
  /* Built-in themes                                                     */
  /* ------------------------------------------------------------------ */

  var COLOR_KEYS = ['bg', 'surface', 'surface2', 'text', 'muted', 'accent',
    'accent2', 'border', 'success', 'warning', 'danger'];
  var COLOR_LABELS = {
    bg: '背景', surface: '表面', surface2: '次表面', text: '文字',
    muted: '次要文字', accent: '主色', accent2: '輔色', border: '邊框',
    success: '成功', warning: '警告', danger: '危險'
  };

  function builtinTheme(id, name, mode, colors, radius, wallpaperType,
      palette, seed) {
    return {
      id: id, name: name, mode: mode, colors: colors, radius: radius,
      fontScale: 1,
      shadow: mode === 'dark'
        ? '0 18px 55px rgba(0,0,0,.55), 0 4px 16px rgba(0,0,0,.4)'
        : '0 14px 40px rgba(30,40,60,.16), 0 3px 12px rgba(30,40,60,.1)',
      wallpaper: {
        type: wallpaperType,
        params: { palette: palette, seed: seed, density: 0.6, angle: 135 }
      },
      custom: false
    };
  }

  var BUILTIN_THEMES = [
    builtinTheme('deep-sea', '深海藍', 'dark', {
      bg: '#071423', surface: '#0d2138', surface2: '#16304f',
      text: '#e8f2fb', muted: '#9db8d2', accent: '#38bdf8',
      accent2: '#2dd4bf', border: '#274a6b', success: '#34d399',
      warning: '#fbbf24', danger: '#f87171'
    }, 12, 'waves', ['#04101f', '#0a2c4a', '#0ea5e9', '#2dd4bf'], 1101),
    builtinTheme('sakura', '櫻花粉', 'light', {
      bg: '#fff5f7', surface: '#ffffff', surface2: '#ffe4ec',
      text: '#4a2432', muted: '#8a5a6b', accent: '#e75480',
      accent2: '#f59e0b', border: '#f3c3d2', success: '#059669',
      warning: '#d97706', danger: '#dc2626'
    }, 16, 'sakura', ['#fff0f4', '#ffd3e0', '#f78fb3', '#e75480'], 2202),
    builtinTheme('matcha', '抹茶', 'light', {
      bg: '#f3f6ec', surface: '#ffffff', surface2: '#e3ecd2',
      text: '#2c3a22', muted: '#63755a', accent: '#5b8c3e',
      accent2: '#c98a2d', border: '#c9d8b4', success: '#2f855a',
      warning: '#b7791f', danger: '#c53030'
    }, 14, 'mountains', ['#eef4e2', '#b7d18f', '#5b8c3e', '#2c4a22'], 3303),
    builtinTheme('neon-night', '霓虹夜', 'dark', {
      bg: '#0a0a18', surface: '#151530', surface2: '#20204a',
      text: '#f0f0ff', muted: '#a5a5d6', accent: '#ff2e9a',
      accent2: '#00e5ff', border: '#34346e', success: '#00e676',
      warning: '#ffea00', danger: '#ff5252'
    }, 10, 'grid', ['#050510', '#1a0b2e', '#ff2e9a', '#00e5ff'], 4404),
    builtinTheme('retro-amber', '復古琥珀', 'dark', {
      bg: '#1d1206', surface: '#2e1c08', surface2: '#45300f',
      text: '#ffe9c4', muted: '#c9a876', accent: '#f59e0b',
      accent2: '#b45309', border: '#5f4318', success: '#a3b86b',
      warning: '#fbbf24', danger: '#e0654a'
    }, 6, 'gradient', ['#170d03', '#3a2408', '#b45309', '#f5b544'], 5505),
    builtinTheme('minimal-white', '極簡白', 'light', {
      bg: '#fafafa', surface: '#ffffff', surface2: '#f0f0f0',
      text: '#171717', muted: '#5f5f5f', accent: '#171717',
      accent2: '#737373', border: '#e2e2e2', success: '#15803d',
      warning: '#b45309', danger: '#b91c1c'
    }, 8, 'geometric', ['#ffffff', '#f0f0f0', '#d4d4d4', '#a3a3a3'], 6606),
    builtinTheme('midnight-purple', '午夜紫', 'dark', {
      bg: '#150b26', surface: '#22123f', surface2: '#311a59',
      text: '#f1eaff', muted: '#b7a6d9', accent: '#a855f7',
      accent2: '#ec4899', border: '#472a75', success: '#34d399',
      warning: '#fbbf24', danger: '#fb7185'
    }, 14, 'aurora', ['#0d0620', '#2b1055', '#7c3aed', '#ec4899'], 7707),
    builtinTheme('lava', '熔岩', 'dark', {
      bg: '#1a0805', surface: '#2b1008', surface2: '#421a0c',
      text: '#ffe8d6', muted: '#d2a184', accent: '#ff5722',
      accent2: '#ffc107', border: '#5c2a12', success: '#8bc34a',
      warning: '#ffb300', danger: '#ff1744'
    }, 10, 'mountains', ['#120402', '#3d0f04', '#e64a19', '#ffb300'], 8808),
    builtinTheme('forest', '森林', 'dark', {
      bg: '#081a12', surface: '#0f2b1d', surface2: '#17402b',
      text: '#e6f5ea', muted: '#9fc4ab', accent: '#4ade80',
      accent2: '#a3e635', border: '#24573c', success: '#4ade80',
      warning: '#facc15', danger: '#f87171'
    }, 14, 'mountains', ['#04120b', '#0d2a1a', '#22c55e', '#a3e635'], 9909),
    builtinTheme('ocean-sunset', '海洋日落', 'dark', {
      bg: '#1b1030', surface: '#2a1a45', surface2: '#3b2560',
      text: '#fff1e6', muted: '#cbb3d9', accent: '#fb923c',
      accent2: '#38bdf8', border: '#52387a', success: '#34d399',
      warning: '#fbbf24', danger: '#fb7185'
    }, 16, 'waves', ['#160b2e', '#5c1f2e', '#f97316', '#38bdf8'], 1010),
    builtinTheme('candy', '糖果', 'light', {
      bg: '#fff7ed', surface: '#ffffff', surface2: '#ffe9d6',
      text: '#4a2c14', muted: '#8a6a52', accent: '#ec4899',
      accent2: '#06b6d4', border: '#f5d0b8', success: '#059669',
      warning: '#d97706', danger: '#e11d48'
    }, 20, 'bubbles', ['#fff1f2', '#fbcfe8', '#67e8f9', '#fde68a'], 1111),
    builtinTheme('ink', '黑白墨', 'dark', {
      bg: '#0c0c0e', surface: '#17181c', surface2: '#23242a',
      text: '#f4f4f5', muted: '#a1a1aa', accent: '#f4f4f5',
      accent2: '#71717a', border: '#33343c', success: '#a3a3a3',
      warning: '#d4d4d8', danger: '#e4e4e7'
    }, 4, 'rain', ['#050506', '#17181c', '#3f3f46', '#a1a1aa'], 1212),
    builtinTheme('cyberpunk', '賽博龐克', 'dark', {
      bg: '#0d0221', surface: '#1a0533', surface2: '#2a0a4a',
      text: '#e8fbff', muted: '#9d8fd0', accent: '#fcee0a',
      accent2: '#00f0ff', border: '#3d1470', success: '#00ff9d',
      warning: '#fcee0a', danger: '#ff003c'
    }, 2, 'city', ['#0d0221', '#2a0a4a', '#ff003c', '#00f0ff'], 1313),
    builtinTheme('nordic-gray', '北歐灰', 'light', {
      bg: '#eceff4', surface: '#ffffff', surface2: '#d8dee9',
      text: '#2e3440', muted: '#5b6577', accent: '#5e81ac',
      accent2: '#88c0d0', border: '#c3cad6', success: '#4c7a5b',
      warning: '#b7791f', danger: '#bf616a'
    }, 10, 'geometric', ['#eceff4', '#d8dee9', '#88c0d0', '#5e81ac'], 1414)
  ];

  /* ------------------------------------------------------------------ */
  /* Theme validation / normalisation / contrast report                  */
  /* ------------------------------------------------------------------ */

  var FALLBACK_COLORS = {
    bg: '#10141c', surface: '#1a2130', surface2: '#242f42',
    text: '#eef2f7', muted: '#a7b4c2', accent: '#2f6fed',
    accent2: '#14b8a6', border: '#35445c', success: '#34d399',
    warning: '#fbbf24', danger: '#f87171'
  };
  function normalizeTheme(theme) {
    theme = theme && typeof theme === 'object' ? theme : {};
    var colorsIn = theme.colors && typeof theme.colors === 'object'
      ? theme.colors : {};
    var colors = {};
    COLOR_KEYS.forEach(function (key) {
      colors[key] = normalizeHex(colorsIn[key], FALLBACK_COLORS[key]);
    });
    var mode = theme.mode === 'light' || theme.mode === 'dark'
      ? theme.mode
      : (isDark(colors.bg) ? 'dark' : 'light');
    var wallpaperIn = theme.wallpaper && typeof theme.wallpaper === 'object'
      ? theme.wallpaper : {};
    var paramsIn = wallpaperIn.params && typeof wallpaperIn.params === 'object'
      ? wallpaperIn.params : {};
    var palette = Array.isArray(paramsIn.palette)
      ? paramsIn.palette.filter(isValidColor).map(function (c) {
          return normalizeHex(c);
        })
      : [];
    if (palette.length < 2) {
      palette = [colors.bg, darken(colors.accent, 0.15),
        colors.accent, colors.accent2];
    }
    return {
      id: slugify(theme.id || theme.name, 'custom-theme'),
      name: String(theme.name || '自訂主題').slice(0, 60),
      mode: mode,
      colors: colors,
      radius: clamp(num(theme.radius, 12), 0, 32),
      fontScale: clamp(num(theme.fontScale, 1), 0.8, 1.4),
      shadow: typeof theme.shadow === 'string' && theme.shadow.length < 200
        ? theme.shadow
        : (mode === 'dark'
          ? '0 18px 55px rgba(0,0,0,.55)' : '0 14px 40px rgba(30,40,60,.16)'),
      wallpaper: {
        type: typeof wallpaperIn.type === 'string' ? wallpaperIn.type : 'aurora',
        params: {
          palette: palette.slice(0, 8),
          seed: paramsIn.seed == null ? 42 : paramsIn.seed,
          density: clamp(num(paramsIn.density, 0.6), 0.05, 1),
          angle: num(paramsIn.angle, 135)
        }
      },
      custom: !!theme.custom
    };
  }
  function cloneTheme(theme) { return normalizeTheme(clone(theme)); }

  var CONTRAST_PAIRS = [
    { fg: 'text', bg: 'bg', label: '文字 / 背景', large: false },
    { fg: 'text', bg: 'surface', label: '文字 / 表面', large: false },
    { fg: 'text', bg: 'surface2', label: '文字 / 次表面', large: false },
    { fg: 'muted', bg: 'bg', label: '次要文字 / 背景', large: false },
    { fg: 'muted', bg: 'surface', label: '次要文字 / 表面', large: false },
    { fg: 'accent', bg: 'bg', label: '主色 / 背景', large: true },
    { fg: 'accent', bg: 'surface', label: '主色 / 表面', large: true },
    { fg: 'accent2', bg: 'bg', label: '輔色 / 背景', large: true },
    { fg: 'success', bg: 'surface', label: '成功 / 表面', large: true },
    { fg: 'warning', bg: 'surface', label: '警告 / 表面', large: true },
    { fg: 'danger', bg: 'surface', label: '危險 / 表面', large: true }
  ];
  function contrastReport(theme) {
    var t = normalizeTheme(theme);
    var rows = CONTRAST_PAIRS.map(function (pair) {
      var ratio = contrastRatio(t.colors[pair.fg], t.colors[pair.bg]);
      return {
        label: pair.label,
        fgKey: pair.fg, bgKey: pair.bg,
        fg: t.colors[pair.fg], bg: t.colors[pair.bg],
        ratio: Math.round(ratio * 100) / 100,
        large: pair.large,
        aa: ratio >= (pair.large ? 3 : 4.5),
        aaa: ratio >= (pair.large ? 4.5 : 7),
        grade: ratio >= 7 ? 'AAA' : ratio >= 4.5 ? 'AA'
          : ratio >= 3 ? 'AA 大字' : '不足'
      };
    });
    var passed = rows.filter(function (r) { return r.aa; }).length;
    return {
      themeId: t.id,
      rows: rows,
      passed: passed,
      total: rows.length,
      score: Math.round(passed * 100 / rows.length),
      worst: rows.slice().sort(function (a, b) { return a.ratio - b.ratio; })[0]
    };
  }
  function validateTheme(theme) {
    var errors = [];
    var warnings = [];
    if (!theme || typeof theme !== 'object') {
      return { ok: false, errors: ['主題不是物件'], warnings: [], theme: null };
    }
    if (!theme.name || !String(theme.name).trim()) errors.push('缺少主題名稱');
    if (theme.mode && theme.mode !== 'dark' && theme.mode !== 'light') {
      errors.push('mode 必須是 dark 或 light');
    }
    var colors = theme.colors || {};
    COLOR_KEYS.forEach(function (key) {
      if (colors[key] == null) warnings.push('缺少顏色 ' + key + '，將使用預設值');
      else if (!isValidColor(colors[key])) {
        errors.push('顏色 ' + key + ' 無法解析：' + colors[key]);
      }
    });
    if (isNum(theme.radius) && (theme.radius < 0 || theme.radius > 32)) {
      warnings.push('radius 超出 0–32，將被夾限');
    }
    if (isNum(theme.fontScale) && (theme.fontScale < 0.8 || theme.fontScale > 1.4)) {
      warnings.push('fontScale 超出 0.8–1.4，將被夾限');
    }
    var normalized = normalizeTheme(theme);
    if (normalized.mode === 'dark' && !isDark(normalized.colors.bg)) {
      warnings.push('深色主題的背景偏亮，可能刺眼');
    }
    if (normalized.mode === 'light' && isDark(normalized.colors.bg)) {
      warnings.push('淺色主題的背景偏暗');
    }
    contrastReport(normalized).rows.forEach(function (row) {
      if (!row.aa) {
        warnings.push(row.label + ' 對比 ' + row.ratio.toFixed(2) +
          ' 未達 AA（需 ' + (row.large ? '3' : '4.5') + '）');
      }
    });
    if (colorDistance(normalized.colors.accent, normalized.colors.accent2) < 40) {
      warnings.push('主色與輔色太接近，層次不明顯');
    }
    return {
      ok: errors.length === 0,
      errors: errors,
      warnings: warnings,
      theme: normalized
    };
  }

  /* ------------------------------------------------------------------ */
  /* Appearance preferences: fonts, density, icon size, blur             */
  /* ------------------------------------------------------------------ */

  var FONT_STACKS = [
    { id: 'system', name: '系統字體',
      stack: '"Noto Sans TC","PingFang TC","Microsoft JhengHei",system-ui,-apple-system,"Segoe UI",sans-serif' },
    { id: 'rounded', name: '圓體風',
      stack: '"PingFang TC","Yuanti TC","Microsoft JhengHei UI",ui-rounded,system-ui,sans-serif' },
    { id: 'serif', name: '襯線（明體風）',
      stack: '"Noto Serif TC","Songti TC","PMingLiU",Georgia,serif' },
    { id: 'mono', name: '等寬字體',
      stack: '"JetBrains Mono",ui-monospace,SFMono-Regular,Menlo,Consolas,"Noto Sans Mono TC",monospace' },
    { id: 'kai', name: '楷體風',
      stack: '"Kaiti TC","DFKai-SB","BiauKai",serif' },
    { id: 'hei', name: '黑體粗壯',
      stack: '"Heiti TC","Microsoft JhengHei",Arial,sans-serif' },
    { id: 'humanist', name: '人文無襯線',
      stack: '"Segoe UI","Noto Sans TC","Helvetica Neue",Arial,sans-serif' },
    { id: 'condensed', name: '窄體',
      stack: '"Arial Narrow","Noto Sans TC Condensed","PingFang TC",sans-serif' }
  ];
  function fontById(id) {
    for (var i = 0; i < FONT_STACKS.length; i++) {
      if (FONT_STACKS[i].id === id) return FONT_STACKS[i];
    }
    return FONT_STACKS[0];
  }
  var DENSITIES = [
    { id: 'comfortable', name: '舒適', pad: 12, gap: 10, row: 40 },
    { id: 'cozy', name: '適中', pad: 9, gap: 7, row: 34 },
    { id: 'compact', name: '緊湊', pad: 6, gap: 4, row: 28 }
  ];
  function densityById(id) {
    for (var i = 0; i < DENSITIES.length; i++) {
      if (DENSITIES[i].id === id) return DENSITIES[i];
    }
    return DENSITIES[0];
  }
  var DEFAULT_PREFS = {
    font: 'system',
    fontScale: 1,
    density: 'comfortable',
    iconSize: 48,
    radiusScale: 1,
    blur: true,
    reduceMotion: false
  };
  function normalizePrefs(prefs) {
    prefs = prefs && typeof prefs === 'object' ? prefs : {};
    return {
      font: fontById(prefs.font).id,
      fontScale: clamp(num(prefs.fontScale, 1), 0.8, 1.4),
      density: densityById(prefs.density).id,
      iconSize: clamp(Math.round(num(prefs.iconSize, 48)), 28, 80),
      radiusScale: clamp(num(prefs.radiusScale, 1), 0, 2),
      blur: prefs.blur !== false,
      reduceMotion: prefs.reduceMotion === true
    };
  }
  var currentPrefs = null;
  function getPrefs() {
    if (!currentPrefs) {
      currentPrefs = normalizePrefs(sGet('os2:appearance', null));
    }
    return clone(currentPrefs);
  }
  function setPrefs(patch, options) {
    options = options || {};
    var next = normalizePrefs(Object.assign({}, getPrefs(), patch || {}));
    currentPrefs = next;
    sSet('os2:appearance', next);
    if (options.apply !== false && currentThemeState) {
      applyTheme(currentThemeState, { keepWallpaper: true, silent: true });
    } else if (options.apply !== false && hasDom()) {
      injectStyle(buildThemeCss(currentThemeState || BUILTIN_THEMES[0], next));
      setRootVars(currentThemeState || BUILTIN_THEMES[0], next);
    }
    emit('os2:appearance', clone(next));
    return clone(next);
  }

  /* ------------------------------------------------------------------ */
  /* Applying a theme: CSS vars + injected stylesheet                    */
  /* ------------------------------------------------------------------ */

  var currentThemeState = null;
  var currentWallpaperState = null;

  function themeCssVars(theme, prefs) {
    var t = normalizeTheme(theme);
    var p = normalizePrefs(prefs || getPrefs());
    var c = t.colors;
    var radius = Math.round(t.radius * p.radiusScale);
    var density = densityById(p.density);
    var font = fontById(p.font);
    var vars = {};
    vars['--os2-bg'] = c.bg;
    vars['--os2-surface'] = c.surface;
    vars['--os2-surface2'] = c.surface2;
    vars['--os2-text'] = c.text;
    vars['--os2-muted'] = c.muted;
    vars['--os2-accent'] = c.accent;
    vars['--os2-accent2'] = c.accent2;
    vars['--os2-accent-text'] = readableText(c.accent);
    vars['--os2-border'] = c.border;
    vars['--os2-success'] = c.success;
    vars['--os2-warning'] = c.warning;
    vars['--os2-danger'] = c.danger;
    vars['--os2-radius'] = radius + 'px';
    vars['--os2-radius-sm'] = Math.max(0, Math.round(radius * 0.65)) + 'px';
    vars['--os2-font'] = font.stack;
    vars['--os2-font-scale'] = String(t.fontScale * p.fontScale);
    vars['--os2-font-size'] = (14 * t.fontScale * p.fontScale).toFixed(1) + 'px';
    vars['--os2-shadow'] = t.shadow;
    vars['--os2-pad'] = density.pad + 'px';
    vars['--os2-gap'] = density.gap + 'px';
    vars['--os2-row-h'] = density.row + 'px';
    vars['--os2-icon-size'] = p.iconSize + 'px';
    vars['--os2-blur'] = p.blur ? '14px' : '0px';
    vars['--os2-mode'] = t.mode;
    /* Bridge onto the base WhiskyBoss OS variables so existing chrome
       (windows, taskbar, start menu) follows the theme too. */
    vars['--accent'] = c.accent;
    vars['--accent-strong'] = darken(c.accent, 0.12);
    vars['--accent-soft'] = rgbaString(c.accent, 0.18);
    vars['--accent-glow'] = rgbaString(c.accent, 0.45);
    vars['--danger'] = c.danger;
    vars['--warn'] = c.warning;
    vars['--ok'] = c.success;
    vars['--text'] = c.text;
    vars['--text-dim'] = c.muted;
    vars['--text-faint'] = mix(c.muted, c.bg, 0.35);
    vars['--surface'] = rgbaString(c.surface, p.blur ? 0.86 : 0.97);
    vars['--surface-solid'] = c.surface;
    vars['--surface-raised'] = rgbaString(c.surface2, p.blur ? 0.92 : 0.98);
    vars['--surface-hover'] = rgbaString(c.text, 0.08);
    vars['--surface-active'] = rgbaString(c.text, 0.14);
    vars['--border'] = rgbaString(c.border, 0.65);
    vars['--border-strong'] = c.border;
    vars['--shadow-window'] = t.shadow;
    vars['--radius'] = radius + 'px';
    vars['--radius-sm'] = Math.max(0, Math.round(radius * 0.65)) + 'px';
    vars['--font'] = font.stack;
    return vars;
  }
  function buildThemeCss(theme, prefs) {
    var t = normalizeTheme(theme);
    var p = normalizePrefs(prefs || getPrefs());
    var vars = themeCssVars(t, p);
    var rootLines = Object.keys(vars).map(function (key) {
      return '  ' + key + ': ' + vars[key] + ';';
    });
    var lines = [];
    lines.push('/* os2 theme: ' + t.id + ' (' + t.mode + ') */');
    lines.push(':root {');
    lines.push.apply(lines, rootLines);
    lines.push('  color-scheme: ' + t.mode + ';');
    lines.push('}');
    lines.push('body {');
    lines.push('  color: var(--os2-text);');
    lines.push('  font-family: var(--os2-font);');
    lines.push('  font-size: var(--os2-font-size);');
    lines.push('}');
    lines.push('.kos-window {');
    lines.push('  background: var(--surface);');
    lines.push('  color: var(--os2-text);');
    lines.push('  border-color: var(--os2-border);');
    lines.push('  border-radius: var(--os2-radius);');
    lines.push('  box-shadow: var(--os2-shadow);');
    if (p.blur) {
      lines.push('  backdrop-filter: blur(var(--os2-blur)) saturate(1.25);');
      lines.push('  -webkit-backdrop-filter: blur(var(--os2-blur)) saturate(1.25);');
    } else {
      lines.push('  backdrop-filter: none;');
      lines.push('  -webkit-backdrop-filter: none;');
    }
    lines.push('}');
    lines.push('.kos-window.focused { border-color: var(--os2-accent); }');
    lines.push('.kos-titlebar { color: var(--os2-text); }');
    lines.push('#kos-taskbar, #kos-startmenu, .kos-notify-item {');
    lines.push('  background: var(--surface);');
    lines.push('  color: var(--os2-text);');
    lines.push('  border-color: var(--os2-border);');
    if (p.blur) {
      lines.push('  backdrop-filter: blur(var(--os2-blur)) saturate(1.25);');
      lines.push('  -webkit-backdrop-filter: blur(var(--os2-blur)) saturate(1.25);');
    }
    lines.push('}');
    lines.push('.kos-start-app:hover, .kos-task-btn:hover {');
    lines.push('  background: var(--surface-hover);');
    lines.push('}');
    lines.push('.kos-icon { width: calc(var(--os2-icon-size) + 34px); }');
    lines.push('.kos-icon.selected { background: var(--accent-soft); }');
    lines.push('::selection { background: var(--accent-soft); color: var(--os2-text); }');
    lines.push(':focus-visible { outline-color: var(--os2-accent); }');
    if (p.reduceMotion) {
      lines.push('*, *::before, *::after {');
      lines.push('  animation-duration: 0.01ms !important;');
      lines.push('  transition-duration: 0.01ms !important;');
      lines.push('}');
    }
    if (p.density === 'compact') {
      lines.push('.kos-start-apps { gap: 2px; }');
      lines.push('.kos-start-app { padding: 5px 4px; }');
    }
    return lines.join('\n');
  }
  function injectStyle(css) {
    if (!hasDom()) return null;
    var el = document.getElementById('os2-theme-style');
    if (!el) {
      el = document.createElement('style');
      el.id = 'os2-theme-style';
      (document.head || document.documentElement).appendChild(el);
    }
    el.textContent = css;
    return el;
  }
  function setRootVars(theme, prefs) {
    if (!hasDom() || !document.documentElement) return;
    var vars = themeCssVars(theme, prefs);
    var style = document.documentElement.style;
    Object.keys(vars).forEach(function (key) {
      try { style.setProperty(key, vars[key]); } catch (e) { /* ignore */ }
    });
    try {
      document.documentElement.setAttribute('data-os2-theme',
        normalizeTheme(theme).id);
      document.documentElement.setAttribute('data-os2-mode',
        normalizeTheme(theme).mode);
    } catch (e) { /* ignore */ }
  }

  /* ------------------------------------------------------------------ */
  /* Theme registry + custom theme CRUD                                  */
  /* ------------------------------------------------------------------ */

  var customThemesCache = null;
  function loadCustomThemes() {
    if (customThemesCache) return customThemesCache;
    var saved = sGet('os2:customThemes', []);
    customThemesCache = Array.isArray(saved)
      ? saved.map(function (t) {
          var n = normalizeTheme(t);
          n.custom = true;
          return n;
        })
      : [];
    return customThemesCache;
  }
  function persistCustomThemes() {
    sSet('os2:customThemes', loadCustomThemes());
  }
  function listThemes() {
    return BUILTIN_THEMES.map(cloneTheme).concat(
      loadCustomThemes().map(cloneTheme));
  }
  function builtinById(id) {
    for (var i = 0; i < BUILTIN_THEMES.length; i++) {
      if (BUILTIN_THEMES[i].id === id) return BUILTIN_THEMES[i];
    }
    return null;
  }
  function customById(id) {
    var list = loadCustomThemes();
    for (var i = 0; i < list.length; i++) {
      if (list[i].id === id) return list[i];
    }
    return null;
  }
  function getTheme(id) {
    var found = builtinById(id) || customById(id);
    return found ? cloneTheme(found) : null;
  }
  function uniqueThemeId(base) {
    var id = slugify(base, 'custom-theme');
    if (!getTheme(id)) return id;
    var n = 2;
    while (getTheme(id + '-' + n)) n++;
    return id + '-' + n;
  }
  function createCustomTheme(theme, options) {
    options = options || {};
    var candidate = clone(theme) || {};
    if (!candidate.id || builtinById(candidate.id) ||
        (customById(candidate.id) && !options.overwrite)) {
      candidate.id = uniqueThemeId(candidate.id || candidate.name);
    }
    candidate.custom = true;
    var check = validateTheme(candidate);
    if (!check.ok) {
      return { ok: false, errors: check.errors, warnings: check.warnings };
    }
    var normalized = check.theme;
    normalized.custom = true;
    var list = loadCustomThemes();
    var existing = -1;
    list.forEach(function (t, i) { if (t.id === normalized.id) existing = i; });
    if (existing >= 0) list[existing] = normalized;
    else list.push(normalized);
    persistCustomThemes();
    emit('os2:customThemes', { action: existing >= 0 ? 'update' : 'create',
      theme: cloneTheme(normalized) });
    return { ok: true, theme: cloneTheme(normalized),
      warnings: check.warnings };
  }
  function createFromBase(baseId, name) {
    var base = getTheme(baseId) || cloneTheme(BUILTIN_THEMES[0]);
    base.name = name || (base.name + ' 副本');
    base.id = uniqueThemeId(base.name);
    base.custom = true;
    return createCustomTheme(base);
  }
  function updateCustomTheme(id, patch) {
    var existing = customById(id);
    if (!existing) {
      return { ok: false, errors: ['找不到自訂主題：' + id], warnings: [] };
    }
    var merged = cloneTheme(existing);
    patch = patch || {};
    if (patch.name != null) merged.name = patch.name;
    if (patch.mode != null) merged.mode = patch.mode;
    if (patch.radius != null) merged.radius = patch.radius;
    if (patch.fontScale != null) merged.fontScale = patch.fontScale;
    if (patch.shadow != null) merged.shadow = patch.shadow;
    if (patch.colors) {
      COLOR_KEYS.forEach(function (key) {
        if (patch.colors[key] != null) merged.colors[key] = patch.colors[key];
      });
    }
    if (patch.wallpaper) merged.wallpaper = patch.wallpaper;
    merged.id = id;
    merged.custom = true;
    return createCustomTheme(merged, { overwrite: true });
  }
  function duplicateTheme(id, name) {
    var source = getTheme(id);
    if (!source) return { ok: false, errors: ['找不到主題：' + id] };
    source.name = name || (source.name + ' 副本');
    source.id = uniqueThemeId(source.name);
    source.custom = true;
    return createCustomTheme(source);
  }
  function deleteCustomTheme(id) {
    var list = loadCustomThemes();
    var before = list.length;
    customThemesCache = list.filter(function (t) { return t.id !== id; });
    if (customThemesCache.length === before) return false;
    persistCustomThemes();
    emit('os2:customThemes', { action: 'delete', id: id });
    return true;
  }
  function exportTheme(idOrTheme) {
    var theme = typeof idOrTheme === 'string'
      ? getTheme(idOrTheme) : normalizeTheme(idOrTheme);
    if (!theme) return null;
    return JSON.stringify({
      kind: 'kavalan-os2-theme',
      version: 1,
      exportedAt: new Date().toISOString(),
      theme: theme
    }, null, 2);
  }
  function exportAllCustomThemes() {
    return JSON.stringify({
      kind: 'kavalan-os2-theme-pack',
      version: 1,
      exportedAt: new Date().toISOString(),
      themes: loadCustomThemes().map(cloneTheme)
    }, null, 2);
  }
  function importTheme(json) {
    var data = json;
    if (typeof json === 'string') {
      try { data = JSON.parse(json); }
      catch (e) { return { ok: false, errors: ['JSON 解析失敗：' + e.message] }; }
    }
    if (!data || typeof data !== 'object') {
      return { ok: false, errors: ['匯入內容不是物件'] };
    }
    if (Array.isArray(data.themes)) {
      var results = data.themes.map(function (t) {
        return importTheme({ theme: t });
      });
      var imported = results.filter(function (r) { return r.ok; });
      return {
        ok: imported.length > 0,
        imported: imported.length,
        failed: results.length - imported.length,
        themes: imported.map(function (r) { return r.theme; }),
        errors: results.reduce(function (acc, r) {
          return acc.concat(r.errors || []);
        }, [])
      };
    }
    var theme = data.theme && typeof data.theme === 'object' ? data.theme : data;
    var candidate = clone(theme);
    candidate.custom = true;
    if (builtinById(candidate.id)) {
      candidate.id = uniqueThemeId(candidate.name || candidate.id);
    }
    return createCustomTheme(candidate);
  }

  /* ------------------------------------------------------------------ */
  /* applyTheme / currentTheme                                           */
  /* ------------------------------------------------------------------ */

  function resolveTheme(idOrTheme) {
    if (typeof idOrTheme === 'string') return getTheme(idOrTheme);
    if (idOrTheme && typeof idOrTheme === 'object') {
      return normalizeTheme(idOrTheme);
    }
    return null;
  }
  function currentTheme() {
    if (currentThemeState) return cloneTheme(currentThemeState);
    var savedId = sGet('os2:theme', null);
    var saved = typeof savedId === 'string' ? getTheme(savedId) : null;
    return saved || cloneTheme(BUILTIN_THEMES[0]);
  }
  function applyTheme(idOrTheme, options) {
    options = options || {};
    var theme = resolveTheme(idOrTheme);
    if (!theme) {
      return { ok: false, errors: ['找不到主題：' + idOrTheme] };
    }
    var check = validateTheme(theme);
    theme = check.theme;
    theme.custom = !!resolveTheme(idOrTheme).custom;
    currentThemeState = theme;
    var prefs = getPrefs();
    if (hasDom()) {
      injectStyle(buildThemeCss(theme, prefs));
      setRootVars(theme, prefs);
    }
    sSet('os2:theme', theme.id);
    settingSet('theme', theme.id);
    settingSet('accent', theme.colors.accent);
    if (!options.keepWallpaper && theme.wallpaper) {
      applyWallpaper({
        type: theme.wallpaper.type,
        params: clone(theme.wallpaper.params)
      }, { silent: true });
    }
    if (!options.silent) {
      emit('os2:theme', { theme: cloneTheme(theme), warnings: check.warnings });
      notify('主題已套用', theme.name + '（' +
        (theme.mode === 'dark' ? '深色' : '淺色') + '）', '🎨');
    } else {
      emit('os2:theme', { theme: cloneTheme(theme), warnings: check.warnings });
    }
    return { ok: true, theme: cloneTheme(theme), warnings: check.warnings };
  }
  function resetTheme() {
    currentThemeState = null;
    sSet('os2:theme', BUILTIN_THEMES[0].id);
    if (hasDom()) {
      var el = document.getElementById('os2-theme-style');
      if (el && el.parentNode) el.parentNode.removeChild(el);
    }
    settingSet('theme', 'teal');
    settingSet('accent', '#2dd4bf');
    emit('os2:theme', { theme: null, reset: true });
    return true;
  }

  /* ------------------------------------------------------------------ */
  /* Schedule: sunrise/sunset approximation (示意) + rules               */
  /* ------------------------------------------------------------------ */

  function dayOfYear(date) {
    var start = new Date(date.getFullYear(), 0, 0);
    return Math.floor((date - start) / 86400000);
  }
  function sunTimes(date, lat, lon) {
    date = date instanceof Date ? date : new Date(date || Date.now());
    var latitude = clamp(num(lat, 25.03), -66.5, 66.5);
    var longitude = clamp(num(lon, 121.56), -180, 180);
    var n = dayOfYear(date);
    var decl = -23.44 * Math.cos((360 / 365) * (n + 10) * Math.PI / 180);
    var latRad = latitude * Math.PI / 180;
    var declRad = decl * Math.PI / 180;
    var cosHour = clamp(-Math.tan(latRad) * Math.tan(declRad), -1, 1);
    var hourAngle = Math.acos(cosHour) * 180 / Math.PI;
    /* Solar noon on the local clock (示意): longitude shifts it away
       from 12:00, the timezone offset shifts it back. */
    var tzOffsetHours = -date.getTimezoneOffset() / 60;
    var solarNoon = 12 + tzOffsetHours - longitude / 15;
    var halfDay = hourAngle / 15;
    function wrap24(hours) { return ((hours % 24) + 24) % 24; }
    var sunrise = wrap24(solarNoon - halfDay);
    var sunset = wrap24(solarNoon + halfDay);
    function fmt(hours) {
      var wrapped = ((hours % 24) + 24) % 24;
      var hh = Math.floor(wrapped);
      var mm = Math.floor((wrapped - hh) * 60);
      return pad2(hh) + ':' + pad2(mm);
    }
    return {
      date: date.toISOString().slice(0, 10),
      lat: latitude, lon: longitude,
      sunrise: fmt(sunrise), sunset: fmt(sunset),
      sunriseHours: sunrise, sunsetHours: sunset,
      dayLengthHours: Math.round(halfDay * 2 * 100) / 100,
      declination: Math.round(decl * 100) / 100,
      note: '示意計算，未含大氣折射與地形遮蔽'
    };
  }
  function parseTimeToMinutes(text) {
    var m = String(text == null ? '' : text).match(/^(\d{1,2}):(\d{2})$/);
    if (!m) return null;
    var hh = parseInt(m[1], 10), mm = parseInt(m[2], 10);
    if (hh > 23 || mm > 59) return null;
    return hh * 60 + mm;
  }
  function minutesOfDay(date) {
    return date.getHours() * 60 + date.getMinutes() +
      date.getSeconds() / 60;
  }
  var DEFAULT_SCHEDULE = {
    enabled: false,
    mode: 'sun',
    lat: 25.03,
    lon: 121.56,
    lightTheme: 'nordic-gray',
    darkTheme: 'deep-sea',
    lightAt: '07:00',
    darkAt: '19:00',
    rules: []
  };
  function normalizeSchedule(schedule) {
    schedule = schedule && typeof schedule === 'object' ? schedule : {};
    var rules = Array.isArray(schedule.rules) ? schedule.rules : [];
    return {
      enabled: schedule.enabled === true,
      mode: schedule.mode === 'clock' ? 'clock' : 'sun',
      lat: clamp(num(schedule.lat, DEFAULT_SCHEDULE.lat), -90, 90),
      lon: clamp(num(schedule.lon, DEFAULT_SCHEDULE.lon), -180, 180),
      lightTheme: typeof schedule.lightTheme === 'string'
        ? schedule.lightTheme : DEFAULT_SCHEDULE.lightTheme,
      darkTheme: typeof schedule.darkTheme === 'string'
        ? schedule.darkTheme : DEFAULT_SCHEDULE.darkTheme,
      lightAt: parseTimeToMinutes(schedule.lightAt) != null
        ? schedule.lightAt : DEFAULT_SCHEDULE.lightAt,
      darkAt: parseTimeToMinutes(schedule.darkAt) != null
        ? schedule.darkAt : DEFAULT_SCHEDULE.darkAt,
      rules: rules.map(normalizeRule).filter(Boolean)
    };
  }
  function normalizeRule(rule) {
    if (!rule || typeof rule !== 'object') return null;
    var at = parseTimeToMinutes(rule.at);
    if (at == null || !rule.themeId) return null;
    var days = Array.isArray(rule.days)
      ? rule.days.filter(function (d) {
          return Number.isInteger(d) && d >= 0 && d <= 6;
        })
      : [0, 1, 2, 3, 4, 5, 6];
    return {
      id: slugify(rule.id || ('rule-' + rule.at + '-' + rule.themeId)),
      name: String(rule.name || '排程規則').slice(0, 40),
      at: pad2(Math.floor(at / 60)) + ':' + pad2(at % 60),
      themeId: String(rule.themeId),
      days: days.length ? days : [0, 1, 2, 3, 4, 5, 6],
      enabled: rule.enabled !== false
    };
  }
  function getSchedule() {
    return normalizeSchedule(sGet('os2:schedule', null));
  }
  function setSchedule(patch) {
    var next = normalizeSchedule(Object.assign({}, getSchedule(), patch || {}));
    sSet('os2:schedule', next);
    emit('os2:schedule', clone(next));
    return clone(next);
  }
  function addScheduleRule(rule) {
    var normalized = normalizeRule(rule);
    if (!normalized) return { ok: false, errors: ['規則需要 at（HH:MM）與 themeId'] };
    var schedule = getSchedule();
    var baseId = normalized.id;
    var n = 2;
    while (schedule.rules.some(function (r) { return r.id === normalized.id; })) {
      normalized.id = baseId + '-' + n;
      n++;
    }
    schedule.rules.push(normalized);
    schedule.rules.sort(function (a, b) {
      return parseTimeToMinutes(a.at) - parseTimeToMinutes(b.at);
    });
    setSchedule(schedule);
    return { ok: true, rule: clone(normalized) };
  }
  function updateScheduleRule(id, patch) {
    var schedule = getSchedule();
    var found = false;
    schedule.rules = schedule.rules.map(function (rule) {
      if (rule.id !== id) return rule;
      found = true;
      return normalizeRule(Object.assign({}, rule, patch || {}, { id: id })) || rule;
    });
    if (!found) return { ok: false, errors: ['找不到規則：' + id] };
    setSchedule(schedule);
    return { ok: true, schedule: getSchedule() };
  }
  function deleteScheduleRule(id) {
    var schedule = getSchedule();
    var before = schedule.rules.length;
    schedule.rules = schedule.rules.filter(function (r) { return r.id !== id; });
    if (schedule.rules.length === before) return false;
    setSchedule(schedule);
    return true;
  }
  function evaluateSchedule(now, scheduleIn) {
    var date = now instanceof Date ? now
      : new Date(now == null ? Date.now() : now);
    var schedule = normalizeSchedule(scheduleIn || getSchedule());
    var mins = minutesOfDay(date);
    var day = date.getDay();
    /* Explicit rules win: the latest rule at or before now (today or,
       wrapping around, the last rule of a previous applicable day). */
    var applicable = schedule.rules.filter(function (r) { return r.enabled; });
    if (applicable.length) {
      var best = null;
      var bestScore = -Infinity;
      applicable.forEach(function (rule) {
        for (var back = 0; back < 7; back++) {
          var ruleDay = (day - back + 7) % 7;
          if (rule.days.indexOf(ruleDay) === -1) continue;
          var score = -back * 1440 + parseTimeToMinutes(rule.at) - mins;
          if (score > 0) continue; /* not yet today; try previous day */
          if (score > bestScore) {
            bestScore = score;
            best = rule;
          }
          break; /* most recent occurrence of this rule found */
        }
      });
      if (best) {
        return {
          themeId: best.themeId,
          source: 'rule',
          rule: clone(best),
          at: date.toISOString()
        };
      }
    }
    var lightStart, darkStart, sun = null;
    if (schedule.mode === 'sun') {
      sun = sunTimes(date, schedule.lat, schedule.lon);
      lightStart = sun.sunriseHours * 60;
      darkStart = sun.sunsetHours * 60;
    } else {
      lightStart = parseTimeToMinutes(schedule.lightAt);
      darkStart = parseTimeToMinutes(schedule.darkAt);
    }
    var isLight;
    if (lightStart <= darkStart) {
      isLight = mins >= lightStart && mins < darkStart;
    } else {
      isLight = mins >= lightStart || mins < darkStart;
    }
    return {
      themeId: isLight ? schedule.lightTheme : schedule.darkTheme,
      source: schedule.mode,
      isLight: isLight,
      sun: sun,
      at: date.toISOString()
    };
  }
  var scheduleTimer = null;
  function applyScheduleNow(now) {
    var schedule = getSchedule();
    if (!schedule.enabled) return { ok: false, errors: ['排程未啟用'] };
    var result = evaluateSchedule(now, schedule);
    if (currentTheme().id === result.themeId) {
      return { ok: true, unchanged: true, result: result };
    }
    var applied = applyTheme(result.themeId);
    return { ok: applied.ok, result: result, theme: applied.theme };
  }
  function startScheduleTimer(intervalMs) {
    stopScheduleTimer();
    if (typeof setInterval === 'undefined') return null;
    scheduleTimer = setInterval(function () {
      if (getSchedule().enabled) applyScheduleNow();
    }, clamp(num(intervalMs, 60000), 5000, 3600000));
    return scheduleTimer;
  }
  function stopScheduleTimer() {
    if (scheduleTimer != null && typeof clearInterval !== 'undefined') {
      clearInterval(scheduleTimer);
    }
    scheduleTimer = null;
  }

  /* ------------------------------------------------------------------ */
  /* Wallpaper generator                                                 */
  /* ------------------------------------------------------------------ */

  var WALLPAPER_TYPES = [
    { id: 'gradient', name: '多段漸層', icon: '🌈',
      desc: '多色停點線性漸層加柔光暈' },
    { id: 'aurora', name: '極光帶', icon: '🌌',
      desc: '夜空星點與流動極光簾幕' },
    { id: 'waves', name: '波浪', icon: '🌊',
      desc: '多層正弦波浪與泡沫點' },
    { id: 'geometric', name: '幾何拼貼', icon: '🔷',
      desc: '三角與六邊形低多邊形拼貼' },
    { id: 'stars', name: '星空', icon: '✨',
      desc: '星點、銀河帶與流星' },
    { id: 'mountains', name: '分層山巒', icon: '⛰️',
      desc: '遠近山稜、太陽與霧帶' },
    { id: 'city', name: '城市天際線', icon: '🌆',
      desc: '大樓剪影與亮窗' },
    { id: 'bubbles', name: '泡泡', icon: '🫧',
      desc: '半透明泡泡與高光' },
    { id: 'grid', name: '霓虹格線', icon: '🕹️',
      desc: '透視格線與霓虹太陽' },
    { id: 'sakura', name: '櫻花瓣', icon: '🌸',
      desc: '飄落花瓣與枝影' },
    { id: 'rain', name: '雨絲', icon: '🌧️',
      desc: '斜雨、漣漪與霧氣' },
    { id: 'mandala', name: '曼陀羅', icon: '🪷',
      desc: '放射對稱花紋' }
  ];
  function wallpaperTypeById(id) {
    for (var i = 0; i < WALLPAPER_TYPES.length; i++) {
      if (WALLPAPER_TYPES[i].id === id) return WALLPAPER_TYPES[i];
    }
    return WALLPAPER_TYPES[0];
  }
  var DEFAULT_WALLPAPER_PARAMS = {
    palette: ['#0b1220', '#0d3b4c', '#14b8a6', '#7dd3fc'],
    seed: 42,
    density: 0.6,
    angle: 135,
    complexity: 0.6,
    glow: 0.6,
    vignette: 0.35,
    brightness: 1,
    saturation: 1
  };
  function normalizeWallpaperParams(params) {
    params = params && typeof params === 'object' ? params : {};
    var palette = Array.isArray(params.palette)
      ? params.palette.filter(isValidColor).map(function (c) {
          return normalizeHex(c);
        })
      : [];
    if (palette.length < 2) palette = DEFAULT_WALLPAPER_PARAMS.palette.slice();
    var brightness = clamp(num(params.brightness, 1), 0.4, 1.6);
    var saturation = clamp(num(params.saturation, 1), 0, 2);
    if (brightness !== 1 || saturation !== 1) {
      palette = palette.map(function (c) {
        var hsl = rgbToHsl(c);
        return withHsl(c, {
          s: clamp(hsl.s * saturation, 0, 1),
          l: clamp(hsl.l * brightness, 0, 1)
        });
      });
    }
    return {
      palette: palette.slice(0, 8),
      seed: params.seed == null ? 42 : params.seed,
      density: clamp(num(params.density, 0.6), 0.05, 1),
      angle: num(params.angle, 135),
      complexity: clamp(num(params.complexity, 0.6), 0.05, 1),
      glow: clamp(num(params.glow, 0.6), 0, 1),
      vignette: clamp(num(params.vignette, 0.35), 0, 1),
      brightness: brightness,
      saturation: saturation
    };
  }
  function normalizeWallpaper(input) {
    input = input && typeof input === 'object' ? input : {};
    var params = input.params && typeof input.params === 'object'
      ? input.params : input;
    return {
      type: wallpaperTypeById(input.type).id,
      params: normalizeWallpaperParams(params)
    };
  }

  var WALLPAPER_PRESETS = [
    { id: 'preset-aurora-taipei', name: '台北極光', type: 'aurora',
      params: { palette: ['#04101f', '#0a2c4a', '#2dd4bf', '#a855f7'],
        seed: 2024, density: 0.7, angle: 120 } },
    { id: 'preset-sakura-rain', name: '櫻雨', type: 'sakura',
      params: { palette: ['#fff0f4', '#ffd3e0', '#f78fb3', '#c2185b'],
        seed: 314, density: 0.75, angle: 30 } },
    { id: 'preset-neon-grid', name: '霓虹大道', type: 'grid',
      params: { palette: ['#0d0221', '#2a0a4a', '#ff2e9a', '#00e5ff'],
        seed: 1984, density: 0.65, angle: 90 } },
    { id: 'preset-alishan', name: '阿里山雲海', type: 'mountains',
      params: { palette: ['#dbeafe', '#93c5fd', '#3b6ea5', '#173a5e'],
        seed: 3952, density: 0.55, angle: 100 } },
    { id: 'preset-whisky-city', name: '威士忌之夜', type: 'city',
      params: { palette: ['#170d03', '#3a2408', '#f59e0b', '#fde68a'],
        seed: 101, density: 0.8, angle: 90 } },
    { id: 'preset-deep-stars', name: '深空', type: 'stars',
      params: { palette: ['#020617', '#0f172a', '#38bdf8', '#e0f2fe'],
        seed: 777, density: 0.9, angle: 45 } },
    { id: 'preset-ocean-waves', name: '黑潮', type: 'waves',
      params: { palette: ['#04202f', '#075985', '#0ea5e9', '#a5f3fc'],
        seed: 808, density: 0.6, angle: 160 } },
    { id: 'preset-matcha-geo', name: '抹茶幾何', type: 'geometric',
      params: { palette: ['#eef4e2', '#b7d18f', '#5b8c3e', '#2c4a22'],
        seed: 606, density: 0.6, angle: 60 } },
    { id: 'preset-candy-bubbles', name: '糖果泡泡', type: 'bubbles',
      params: { palette: ['#fff1f2', '#fbcfe8', '#67e8f9', '#fde68a'],
        seed: 505, density: 0.7, angle: 135 } },
    { id: 'preset-ink-rain', name: '水墨雨', type: 'rain',
      params: { palette: ['#101114', '#23242a', '#71717a', '#d4d4d8'],
        seed: 404, density: 0.85, angle: 75 } },
    { id: 'preset-mandala-gold', name: '金色曼陀羅', type: 'mandala',
      params: { palette: ['#1d1206', '#45300f', '#f59e0b', '#fde68a'],
        seed: 303, density: 0.7, angle: 0 } },
    { id: 'preset-sunset-gradient', name: '日落漸層', type: 'gradient',
      params: { palette: ['#1b1030', '#7c2d5e', '#f97316', '#fde68a'],
        seed: 202, density: 0.5, angle: 160 } }
  ].map(function (preset) {
    var normalized = normalizeWallpaper(preset);
    return { id: preset.id, name: preset.name, type: normalized.type,
      params: normalized.params };
  });
  function wallpaperPresetById(id) {
    for (var i = 0; i < WALLPAPER_PRESETS.length; i++) {
      if (WALLPAPER_PRESETS[i].id === id) return clone(WALLPAPER_PRESETS[i]);
    }
    return null;
  }

  /* Canvas drawing primitives. Only a small ctx subset is used so a
     recording fake ctx can verify determinism headlessly. */
  function fillAll(ctx, w, hgt, color) {
    ctx.fillStyle = color;
    ctx.fillRect(0, 0, w, hgt);
  }
  function linearGradient(ctx, x0, y0, x1, y1, colors) {
    if (typeof ctx.createLinearGradient !== 'function') {
      return colors[Math.floor(colors.length / 2)];
    }
    var grad = ctx.createLinearGradient(x0, y0, x1, y1);
    colors.forEach(function (c, i) {
      grad.addColorStop(colors.length === 1 ? 0 : i / (colors.length - 1), c);
    });
    return grad;
  }
  function radialGlow(ctx, x, y, radius, color, alpha) {
    if (typeof ctx.createRadialGradient !== 'function') {
      ctx.fillStyle = rgbaString(color, alpha * 0.5);
      ctx.beginPath();
      ctx.arc(x, y, radius, 0, Math.PI * 2);
      ctx.fill();
      return;
    }
    var grad = ctx.createRadialGradient(x, y, 0, x, y, radius);
    grad.addColorStop(0, rgbaString(color, alpha));
    grad.addColorStop(1, rgbaString(color, 0));
    ctx.fillStyle = grad;
    ctx.fillRect(x - radius, y - radius, radius * 2, radius * 2);
  }
  function circle(ctx, x, y, r, color) {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(x, y, Math.max(0.1, r), 0, Math.PI * 2);
    ctx.fill();
  }
  function polygon(ctx, points, color) {
    if (!points.length) return;
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(points[0][0], points[0][1]);
    for (var i = 1; i < points.length; i++) ctx.lineTo(points[i][0], points[i][1]);
    ctx.closePath();
    ctx.fill();
  }
  function paletteAt(palette, t) {
    if (palette.length === 1) return palette[0];
    var scaled = clamp(t, 0, 1) * (palette.length - 1);
    var i = Math.min(Math.floor(scaled), palette.length - 2);
    return mix(palette[i], palette[i + 1], scaled - i);
  }
  function applyVignette(ctx, w, hgt, params) {
    if (!params.vignette) return;
    var radius = Math.max(w, hgt) * 0.75;
    if (typeof ctx.createRadialGradient !== 'function') return;
    var grad = ctx.createRadialGradient(w / 2, hgt / 2, radius * 0.35,
      w / 2, hgt / 2, radius);
    grad.addColorStop(0, 'rgba(0,0,0,0)');
    grad.addColorStop(1, 'rgba(0,0,0,' + (params.vignette * 0.55) + ')');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, hgt);
  }
  function starField(ctx, w, hgt, rng, count, color, maxR) {
    for (var i = 0; i < count; i++) {
      var x = rng() * w;
      var y = rng() * hgt;
      var r = 0.4 + rng() * (maxR || 1.6);
      var a = 0.25 + rng() * 0.75;
      circle(ctx, x, y, r, rgbaString(color, a));
      if (rng() < 0.04) {
        ctx.strokeStyle = rgbaString(color, a * 0.7);
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(x - r * 4, y);
        ctx.lineTo(x + r * 4, y);
        ctx.moveTo(x, y - r * 4);
        ctx.lineTo(x, y + r * 4);
        ctx.stroke();
      }
    }
  }

  function drawGradient(ctx, w, hgt, params, rng) {
    var rad = params.angle * Math.PI / 180;
    var cx = w / 2, cy = hgt / 2;
    var dist = Math.sqrt(w * w + hgt * hgt) / 2;
    ctx.fillStyle = linearGradient(ctx,
      cx - Math.cos(rad) * dist, cy - Math.sin(rad) * dist,
      cx + Math.cos(rad) * dist, cy + Math.sin(rad) * dist,
      params.palette);
    ctx.fillRect(0, 0, w, hgt);
    var blobs = Math.round(3 + params.complexity * 6);
    for (var i = 0; i < blobs; i++) {
      radialGlow(ctx, rng() * w, rng() * hgt,
        (0.18 + rng() * 0.3) * Math.max(w, hgt),
        paletteAt(params.palette, rng()),
        0.16 + params.glow * 0.3);
    }
    var bands = Math.round(params.density * 14);
    for (var b = 0; b < bands; b++) {
      var y = (b + rng() * 0.6) * hgt / Math.max(1, bands);
      ctx.fillStyle = rgbaString('#ffffff', 0.015 + rng() * 0.03);
      ctx.fillRect(0, y, w, 1 + rng() * 3);
    }
  }
  function drawAurora(ctx, w, hgt, params, rng) {
    fillAll(ctx, w, hgt, linearGradient(ctx, 0, 0, 0, hgt,
      [darken(params.palette[0], 0.06), params.palette[0],
        paletteAt(params.palette, 0.35)]));
    starField(ctx, w, hgt * 0.85, rng,
      Math.round(90 + params.density * 260), '#ffffff', 1.5);
    var bands = Math.round(3 + params.complexity * 4);
    for (var band = 0; band < bands; band++) {
      var baseY = hgt * (0.12 + band * 0.11) + rng() * hgt * 0.05;
      var amp = hgt * (0.05 + rng() * 0.09);
      var phase = rng() * Math.PI * 2;
      var freq = 1.4 + rng() * 1.8;
      var color = paletteAt(params.palette,
        0.45 + band / Math.max(1, bands) * 0.55);
      var thickness = hgt * (0.1 + rng() * 0.14);
      var steps = 48;
      var top = [];
      var bottom = [];
      for (var i = 0; i <= steps; i++) {
        var x = i / steps * w;
        var y = baseY + Math.sin(i / steps * Math.PI * 2 * freq + phase) * amp +
          Math.sin(i / steps * Math.PI * 5 + phase * 2) * amp * 0.3;
        top.push([x, y]);
        bottom.unshift([x, y + thickness *
          (0.6 + 0.4 * Math.sin(i / steps * Math.PI))]);
      }
      ctx.fillStyle = rgbaString(color, 0.1 + params.glow * 0.22);
      ctx.beginPath();
      ctx.moveTo(top[0][0], top[0][1]);
      top.forEach(function (p) { ctx.lineTo(p[0], p[1]); });
      bottom.forEach(function (p) { ctx.lineTo(p[0], p[1]); });
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = rgbaString(lighten(color, 0.25),
        0.35 + params.glow * 0.4);
      ctx.lineWidth = 1.5 + params.glow * 2;
      ctx.beginPath();
      top.forEach(function (p, idx) {
        if (idx === 0) ctx.moveTo(p[0], p[1]);
        else ctx.lineTo(p[0], p[1]);
      });
      ctx.stroke();
      var rays = Math.round(14 + params.density * 30);
      for (var r = 0; r < rays; r++) {
        var rx = rng() * w;
        var ry = baseY + Math.sin(rx / w * Math.PI * 2 * freq + phase) * amp;
        ctx.strokeStyle = rgbaString(color, 0.05 + rng() * 0.12);
        ctx.lineWidth = 1 + rng() * 2;
        ctx.beginPath();
        ctx.moveTo(rx, ry);
        ctx.lineTo(rx + (rng() - 0.5) * 14, ry + thickness * (0.7 + rng() * 0.7));
        ctx.stroke();
      }
    }
    polygon(ctx, [[0, hgt], [0, hgt * 0.88],
      [w * 0.25, hgt * 0.8], [w * 0.5, hgt * 0.9],
      [w * 0.78, hgt * 0.82], [w, hgt * 0.9], [w, hgt]],
      rgbaString(darken(params.palette[0], 0.1), 0.9));
  }
  function drawWaves(ctx, w, hgt, params, rng) {
    fillAll(ctx, w, hgt, linearGradient(ctx, 0, 0, 0, hgt,
      [paletteAt(params.palette, 0.25), params.palette[0]]));
    radialGlow(ctx, w * (0.2 + rng() * 0.6), hgt * 0.22,
      Math.max(w, hgt) * 0.42,
      params.palette[params.palette.length - 1], 0.25 + params.glow * 0.3);
    var layers = Math.round(5 + params.complexity * 8);
    for (var layer = 0; layer < layers; layer++) {
      var t = layer / Math.max(1, layers - 1);
      var baseY = hgt * (0.3 + t * 0.68);
      var amp = hgt * (0.015 + rng() * 0.035) * (1 + t);
      var phase = rng() * Math.PI * 2;
      var freq = 1 + rng() * 2.4;
      var color = paletteAt(params.palette, 0.25 + t * 0.75);
      ctx.fillStyle = rgbaString(color, 0.35 + t * 0.6);
      ctx.beginPath();
      ctx.moveTo(0, hgt);
      var steps = 56;
      for (var i = 0; i <= steps; i++) {
        var x = i / steps * w;
        var y = baseY +
          Math.sin(i / steps * Math.PI * 2 * freq + phase) * amp +
          Math.sin(i / steps * Math.PI * 7 + phase * 3) * amp * 0.35;
        ctx.lineTo(x, y);
      }
      ctx.lineTo(w, hgt);
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = rgbaString(lighten(color, 0.3), 0.25 + t * 0.4);
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      for (var j = 0; j <= steps; j++) {
        var x2 = j / steps * w;
        var y2 = baseY +
          Math.sin(j / steps * Math.PI * 2 * freq + phase) * amp +
          Math.sin(j / steps * Math.PI * 7 + phase * 3) * amp * 0.35;
        if (j === 0) ctx.moveTo(x2, y2);
        else ctx.lineTo(x2, y2);
      }
      ctx.stroke();
    }
    var foam = Math.round(params.density * 130);
    for (var f = 0; f < foam; f++) {
      circle(ctx, rng() * w, hgt * (0.45 + rng() * 0.55),
        0.6 + rng() * 2.2, rgbaString('#ffffff', 0.12 + rng() * 0.4));
    }
  }
  function drawGeometric(ctx, w, hgt, params, rng) {
    fillAll(ctx, w, hgt, params.palette[0]);
    var cols = Math.round(6 + params.density * 14);
    var rows = Math.round(cols * hgt / Math.max(1, w)) + 2;
    var cellW = w / cols;
    var cellH = hgt / rows;
    var jitter = 0.32;
    var points = [];
    for (var r = 0; r <= rows; r++) {
      points.push([]);
      for (var c = 0; c <= cols; c++) {
        var edge = r === 0 || c === 0 || r === rows || c === cols;
        points[r].push([
          c * cellW + (edge ? 0 : (rng() - 0.5) * cellW * jitter * 2),
          r * cellH + (edge ? 0 : (rng() - 0.5) * cellH * jitter * 2)
        ]);
      }
    }
    var rad = params.angle * Math.PI / 180;
    for (var rr = 0; rr < rows; rr++) {
      for (var cc = 0; cc < cols; cc++) {
        var cx = (cc + 0.5) / cols, cy = (rr + 0.5) / rows;
        var t = clamp(0.5 + (cx - 0.5) * Math.cos(rad) +
          (cy - 0.5) * Math.sin(rad) + (rng() - 0.5) * 0.16, 0, 1);
        var flip = rng() < 0.5;
        var a = points[rr][cc], b = points[rr][cc + 1];
        var d = points[rr + 1][cc], e = points[rr + 1][cc + 1];
        if (flip) {
          polygon(ctx, [a, b, e], paletteAt(params.palette, t));
          polygon(ctx, [a, e, d],
            paletteAt(params.palette, clamp(t + (rng() - 0.5) * 0.14, 0, 1)));
        } else {
          polygon(ctx, [a, b, d], paletteAt(params.palette, t));
          polygon(ctx, [b, e, d],
            paletteAt(params.palette, clamp(t + (rng() - 0.5) * 0.14, 0, 1)));
        }
      }
    }
    var hexes = Math.round(params.complexity * 9);
    for (var hx = 0; hx < hexes; hx++) {
      var centerX = rng() * w, centerY = rng() * hgt;
      var radius = (0.03 + rng() * 0.07) * Math.max(w, hgt);
      var hexPoints = [];
      for (var k = 0; k < 6; k++) {
        var ang = k * Math.PI / 3 + rng() * 0.12;
        hexPoints.push([centerX + Math.cos(ang) * radius,
          centerY + Math.sin(ang) * radius]);
      }
      ctx.strokeStyle = rgbaString(
        paletteAt(params.palette, rng()), 0.35 + params.glow * 0.4);
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      hexPoints.forEach(function (p, idx) {
        if (idx === 0) ctx.moveTo(p[0], p[1]);
        else ctx.lineTo(p[0], p[1]);
      });
      ctx.closePath();
      ctx.stroke();
    }
  }
  function drawStars(ctx, w, hgt, params, rng) {
    fillAll(ctx, w, hgt, linearGradient(ctx, 0, 0, w, hgt,
      [darken(params.palette[0], 0.05), params.palette[0],
        paletteAt(params.palette, 0.3)]));
    var nebulae = Math.round(3 + params.complexity * 5);
    for (var n = 0; n < nebulae; n++) {
      radialGlow(ctx, rng() * w, rng() * hgt,
        (0.16 + rng() * 0.3) * Math.max(w, hgt),
        paletteAt(params.palette, 0.4 + rng() * 0.6),
        0.1 + params.glow * 0.22);
    }
    /* Milky-way band along the chosen angle. */
    var rad = params.angle * Math.PI / 180;
    var bandCount = Math.round(params.density * 420);
    for (var i = 0; i < bandCount; i++) {
      var along = (rng() - 0.5) * Math.max(w, hgt) * 1.25;
      var spread = (rng() + rng() + rng() - 1.5) * hgt * 0.13;
      var x = w / 2 + Math.cos(rad) * along - Math.sin(rad) * spread;
      var y = hgt / 2 + Math.sin(rad) * along + Math.cos(rad) * spread;
      if (x < 0 || x > w || y < 0 || y > hgt) continue;
      circle(ctx, x, y, 0.4 + rng() * 1.3,
        rgbaString('#ffffff', 0.15 + rng() * 0.65));
    }
    starField(ctx, w, hgt, rng, Math.round(80 + params.density * 300),
      '#ffffff', 1.9);
    var meteors = Math.round(1 + params.complexity * 4);
    for (var m = 0; m < meteors; m++) {
      var mx = rng() * w * 0.85;
      var my = rng() * hgt * 0.45;
      var len = (0.08 + rng() * 0.16) * w;
      var mAng = Math.PI * (0.12 + rng() * 0.1);
      var tail = linearGradient(ctx, mx, my,
        mx + Math.cos(mAng) * len, my + Math.sin(mAng) * len,
        ['rgba(255,255,255,0.95)', 'rgba(255,255,255,0)']);
      ctx.strokeStyle = tail;
      ctx.lineWidth = 1.6 + rng() * 1.4;
      ctx.beginPath();
      ctx.moveTo(mx, my);
      ctx.lineTo(mx + Math.cos(mAng) * len, my + Math.sin(mAng) * len);
      ctx.stroke();
      circle(ctx, mx, my, 2 + rng() * 1.6, 'rgba(255,255,255,0.95)');
    }
    var moonX = w * (0.72 + rng() * 0.18);
    var moonY = hgt * (0.12 + rng() * 0.16);
    var moonR = Math.min(w, hgt) * 0.045;
    radialGlow(ctx, moonX, moonY, moonR * 4, '#e0f2fe',
      0.18 + params.glow * 0.25);
    circle(ctx, moonX, moonY, moonR, '#f8fafc');
    circle(ctx, moonX - moonR * 0.35, moonY - moonR * 0.2,
      moonR * 0.18, 'rgba(148,163,184,0.5)');
    circle(ctx, moonX + moonR * 0.3, moonY + moonR * 0.35,
      moonR * 0.13, 'rgba(148,163,184,0.45)');
  }
  function ridgePoints(w, baseY, amp, rng, segments) {
    var points = [[0, baseY + (rng() - 0.5) * amp]];
    var y = baseY;
    for (var i = 1; i < segments; i++) {
      y += (rng() - 0.5) * amp * 1.5;
      y = clamp(y, baseY - amp * 1.6, baseY + amp * 0.7);
      points.push([i / segments * w, y]);
    }
    points.push([w, baseY + (rng() - 0.5) * amp]);
    return points;
  }
  function drawMountains(ctx, w, hgt, params, rng) {
    var skyTop = paletteAt(params.palette, 0.12);
    var skyBottom = paletteAt(params.palette, 0.55);
    fillAll(ctx, w, hgt, linearGradient(ctx, 0, 0, 0, hgt,
      [skyTop, skyBottom]));
    var sunX = w * (0.2 + rng() * 0.6);
    var sunY = hgt * (0.18 + rng() * 0.2);
    var sunR = Math.min(w, hgt) * (0.05 + rng() * 0.035);
    radialGlow(ctx, sunX, sunY, sunR * 5,
      params.palette[params.palette.length - 1], 0.3 + params.glow * 0.35);
    circle(ctx, sunX, sunY, sunR,
      lighten(params.palette[params.palette.length - 1], 0.18));
    var clouds = Math.round(4 + params.density * 8);
    for (var c = 0; c < clouds; c++) {
      var cloudX = rng() * w;
      var cloudY = hgt * (0.06 + rng() * 0.3);
      var cloudW = w * (0.08 + rng() * 0.16);
      for (var puff = 0; puff < 5; puff++) {
        circle(ctx, cloudX + (puff - 2) * cloudW * 0.22,
          cloudY + (rng() - 0.5) * 8,
          cloudW * (0.14 + rng() * 0.12),
          rgbaString('#ffffff', 0.1 + rng() * 0.16));
      }
    }
    var layers = Math.round(4 + params.complexity * 5);
    for (var layer = 0; layer < layers; layer++) {
      var t = layer / Math.max(1, layers - 1);
      var baseY = hgt * (0.42 + t * 0.52);
      var amp = hgt * (0.05 + t * 0.09);
      var ridge = ridgePoints(w, baseY, amp, rng,
        Math.round(9 + params.density * 16));
      var color = paletteAt(params.palette, 0.35 + t * 0.65);
      polygon(ctx, ridge.concat([[w, hgt], [0, hgt]]),
        rgbaString(color, 0.55 + t * 0.45));
      if (t < 0.45) {
        ridge.forEach(function (p) {
          if (rng() < 0.4) {
            polygon(ctx, [
              [p[0] - 9, p[1] + 13], [p[0], p[1]], [p[0] + 9, p[1] + 13]
            ], rgbaString('#ffffff', 0.55));
          }
        });
      }
      if (layer < layers - 1) {
        ctx.fillStyle = rgbaString('#ffffff', 0.05 + rng() * 0.07);
        ctx.fillRect(0, baseY + amp * 0.4, w, hgt * 0.045);
      }
    }
    var birds = Math.round(params.density * 14);
    ctx.strokeStyle = rgbaString(darken(params.palette[0], 0.2), 0.75);
    ctx.lineWidth = 1.6;
    for (var b = 0; b < birds; b++) {
      var bx = rng() * w;
      var by = hgt * (0.1 + rng() * 0.3);
      var size = 4 + rng() * 7;
      ctx.beginPath();
      ctx.moveTo(bx - size, by);
      ctx.quadraticCurveTo(bx - size * 0.4, by - size * 0.6, bx, by);
      ctx.quadraticCurveTo(bx + size * 0.4, by - size * 0.6, bx + size, by);
      ctx.stroke();
    }
  }

  function drawCity(ctx, w, hgt, params, rng) {
    fillAll(ctx, w, hgt, linearGradient(ctx, 0, 0, 0, hgt,
      [darken(params.palette[0], 0.05), paletteAt(params.palette, 0.4),
        paletteAt(params.palette, 0.62)]));
    starField(ctx, w, hgt * 0.55, rng,
      Math.round(params.density * 160), '#ffffff', 1.3);
    var moonX = w * (0.78 + rng() * 0.14);
    var moonY = hgt * (0.1 + rng() * 0.12);
    var moonR = Math.min(w, hgt) * 0.04;
    radialGlow(ctx, moonX, moonY, moonR * 4.5, '#fef9c3',
      0.2 + params.glow * 0.3);
    circle(ctx, moonX, moonY, moonR, '#fefce8');
    circle(ctx, moonX + moonR * 0.45, moonY - moonR * 0.25,
      moonR * 0.85, paletteAt(params.palette, 0.22));
    var layers = 3;
    for (var layer = 0; layer < layers; layer++) {
      var t = layer / (layers - 1);
      var groundY = hgt * (0.86 + t * 0.14);
      var color = paletteAt(params.palette, 0.3 + t * 0.45);
      var x = -10;
      while (x < w + 10) {
        var bw = w * (0.035 + rng() * 0.07) * (0.8 + t * 0.5);
        var bh = hgt * (0.18 + rng() * 0.5) * (0.65 + t * 0.55);
        var top = groundY - bh;
        ctx.fillStyle = rgbaString(darken(color, 0.12 + t * 0.1),
          0.72 + t * 0.28);
        ctx.fillRect(x, top, bw, bh);
        if (rng() < 0.3) {
          ctx.fillRect(x + bw * 0.3, top - bh * 0.06, bw * 0.4, bh * 0.06);
        }
        if (rng() < 0.22) {
          ctx.strokeStyle = rgbaString(darken(color, 0.2), 0.9);
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.moveTo(x + bw / 2, top);
          ctx.lineTo(x + bw / 2, top - hgt * (0.03 + rng() * 0.05));
          ctx.stroke();
          circle(ctx, x + bw / 2, top - hgt * 0.045, 2,
            rgbaString(params.palette[params.palette.length - 1], 0.95));
        }
        var cols = Math.max(2, Math.floor(bw / 13));
        var rows = Math.max(3, Math.floor(bh / 17));
        for (var wy = 0; wy < rows; wy++) {
          for (var wx = 0; wx < cols; wx++) {
            if (rng() > 0.28 + params.density * 0.45) continue;
            var lit = rng();
            var winColor = lit < 0.72
              ? params.palette[params.palette.length - 1]
              : paletteAt(params.palette, 0.85);
            ctx.fillStyle = rgbaString(winColor,
              (0.35 + rng() * 0.6) * (0.55 + t * 0.45));
            ctx.fillRect(
              x + 4 + wx * (bw - 8) / cols,
              top + 6 + wy * (bh - 12) / rows,
              Math.max(2.5, (bw - 8) / cols - 4),
              Math.max(3.5, (bh - 12) / rows - 6));
          }
        }
        x += bw + 2 + rng() * w * 0.012;
      }
      ctx.fillStyle = rgbaString(darken(color, 0.25), 0.55 + t * 0.45);
      ctx.fillRect(0, groundY, w, hgt - groundY);
    }
    var reflections = Math.round(params.density * 90);
    for (var r = 0; r < reflections; r++) {
      var rx = rng() * w;
      var ry = hgt * (0.93 + rng() * 0.06);
      ctx.fillStyle = rgbaString(
        paletteAt(params.palette, 0.6 + rng() * 0.4),
        0.12 + rng() * 0.3);
      ctx.fillRect(rx, ry, 8 + rng() * 34, 1.6);
    }
  }
  function drawBubbles(ctx, w, hgt, params, rng) {
    fillAll(ctx, w, hgt, linearGradient(ctx, 0, 0, w, hgt,
      params.palette.slice(0, 3)));
    var count = Math.round(24 + params.density * 120);
    var bubbles = [];
    for (var i = 0; i < count; i++) {
      bubbles.push({
        x: rng() * w, y: rng() * hgt,
        r: 3 + Math.pow(rng(), 1.7) * Math.min(w, hgt) * 0.13,
        t: rng()
      });
    }
    bubbles.sort(function (a, b) { return b.r - a.r; });
    bubbles.forEach(function (bubble) {
      var color = paletteAt(params.palette, 0.35 + bubble.t * 0.65);
      circle(ctx, bubble.x, bubble.y, bubble.r,
        rgbaString(color, 0.1 + params.glow * 0.16));
      ctx.strokeStyle = rgbaString(lighten(color, 0.22), 0.4 + params.glow * 0.35);
      ctx.lineWidth = Math.max(1, bubble.r * 0.045);
      ctx.beginPath();
      ctx.arc(bubble.x, bubble.y, bubble.r, 0, Math.PI * 2);
      ctx.stroke();
      ctx.strokeStyle = rgbaString('#ffffff', 0.55);
      ctx.lineWidth = Math.max(1.2, bubble.r * 0.07);
      ctx.beginPath();
      ctx.arc(bubble.x, bubble.y, bubble.r * 0.78,
        Math.PI * 1.05, Math.PI * 1.45);
      ctx.stroke();
      circle(ctx, bubble.x - bubble.r * 0.36, bubble.y - bubble.r * 0.4,
        Math.max(1, bubble.r * 0.11), rgbaString('#ffffff', 0.8));
    });
    var sparkles = Math.round(params.density * 60);
    for (var s = 0; s < sparkles; s++) {
      circle(ctx, rng() * w, rng() * hgt, 0.6 + rng() * 1.8,
        rgbaString('#ffffff', 0.25 + rng() * 0.55));
    }
  }
  function drawGrid(ctx, w, hgt, params, rng) {
    fillAll(ctx, w, hgt, linearGradient(ctx, 0, 0, 0, hgt,
      [darken(params.palette[0], 0.04), paletteAt(params.palette, 0.32)]));
    starField(ctx, w, hgt * 0.6, rng,
      Math.round(params.density * 190), '#ffffff', 1.4);
    var horizon = hgt * 0.62;
    var sunX = w * (0.38 + rng() * 0.24);
    var sunR = Math.min(w, hgt) * (0.17 + params.complexity * 0.08);
    radialGlow(ctx, sunX, horizon, sunR * 2.6,
      paletteAt(params.palette, 0.72), 0.3 + params.glow * 0.4);
    ctx.fillStyle = linearGradient(ctx, 0, horizon - sunR, 0, horizon + sunR,
      [params.palette[params.palette.length - 1],
        paletteAt(params.palette, 0.72),
        paletteAt(params.palette, 0.5)]);
    ctx.beginPath();
    ctx.arc(sunX, horizon, sunR, Math.PI, 0);
    ctx.closePath();
    ctx.fill();
    var stripes = Math.round(4 + params.density * 7);
    for (var s = 0; s < stripes; s++) {
      var sy = horizon - sunR + (s + 1) * sunR / (stripes + 1);
      ctx.fillStyle = rgbaString(params.palette[0], 0.55);
      ctx.fillRect(sunX - sunR, sy, sunR * 2, 2 + s * 1.1);
    }
    var ridge = ridgePoints(w, horizon, hgt * 0.05, rng, 14);
    polygon(ctx, ridge.concat([[w, horizon], [0, horizon]]),
      rgbaString(darken(params.palette[0], 0.08), 0.92));
    ctx.fillStyle = rgbaString(darken(params.palette[0], 0.1), 0.96);
    ctx.fillRect(0, horizon, w, hgt - horizon);
    var vanishX = w / 2;
    var lineColor = paletteAt(params.palette, 0.9);
    var verticals = Math.round(13 + params.density * 17);
    ctx.lineWidth = 1.4 + params.glow * 1.4;
    for (var v = -verticals; v <= verticals; v++) {
      ctx.strokeStyle = rgbaString(lineColor,
        0.28 + params.glow * 0.5 - Math.abs(v) / verticals * 0.18);
      ctx.beginPath();
      ctx.moveTo(vanishX + v * w * 0.018, horizon);
      ctx.lineTo(vanishX + v * w * 0.14, hgt);
      ctx.stroke();
    }
    var horizontals = Math.round(9 + params.density * 12);
    for (var hz = 0; hz <= horizontals; hz++) {
      var t = hz / horizontals;
      var y = horizon + Math.pow(t, 2.1) * (hgt - horizon);
      ctx.strokeStyle = rgbaString(lineColor, 0.2 + t * 0.55);
      ctx.lineWidth = 1 + t * 2.2;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(w, y);
      ctx.stroke();
    }
    ctx.strokeStyle = rgbaString(lighten(lineColor, 0.2), 0.9);
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    ctx.moveTo(0, horizon);
    ctx.lineTo(w, horizon);
    ctx.stroke();
  }
  function petalPath(ctx, x, y, size, rotation) {
    ctx.beginPath();
    var cos = Math.cos(rotation), sin = Math.sin(rotation);
    function pt(px, py) {
      return [x + px * cos - py * sin, y + px * sin + py * cos];
    }
    var tip = pt(0, -size);
    var right = pt(size * 0.62, -size * 0.15);
    var base = pt(0, size * 0.72);
    var left = pt(-size * 0.62, -size * 0.15);
    var notch = pt(0, -size * 0.78);
    ctx.moveTo(tip[0], tip[1]);
    ctx.quadraticCurveTo(right[0], right[1], base[0], base[1]);
    ctx.quadraticCurveTo(left[0], left[1], tip[0], tip[1]);
    ctx.lineTo(notch[0], notch[1]);
    ctx.closePath();
  }
  function drawSakura(ctx, w, hgt, params, rng) {
    fillAll(ctx, w, hgt, linearGradient(ctx, 0, 0, w * 0.4, hgt,
      [params.palette[0], paletteAt(params.palette, 0.35),
        paletteAt(params.palette, 0.55)]));
    radialGlow(ctx, w * 0.82, hgt * 0.14, Math.max(w, hgt) * 0.5,
      '#ffffff', 0.28 + params.glow * 0.25);
    /* Branch sweeping in from the top-left corner. */
    ctx.strokeStyle = rgbaString('#4a2c2a', 0.82);
    ctx.lineCap = 'round';
    var branch = [[-20, hgt * 0.05], [w * 0.18, hgt * 0.1],
      [w * 0.34, hgt * 0.2], [w * 0.46, hgt * 0.17]];
    for (var seg = 0; seg < branch.length - 1; seg++) {
      ctx.lineWidth = 13 - seg * 3.4;
      ctx.beginPath();
      ctx.moveTo(branch[seg][0], branch[seg][1]);
      ctx.quadraticCurveTo(
        (branch[seg][0] + branch[seg + 1][0]) / 2,
        (branch[seg][1] + branch[seg + 1][1]) / 2 - 14,
        branch[seg + 1][0], branch[seg + 1][1]);
      ctx.stroke();
    }
    var blossoms = Math.round(26 + params.density * 70);
    for (var b = 0; b < blossoms; b++) {
      var along = Math.pow(rng(), 1.4);
      var bx = along * w * 0.52 + (rng() - 0.5) * w * 0.09;
      var by = hgt * (0.04 + along * 0.16) + (rng() - 0.5) * hgt * 0.13;
      var br = 4 + rng() * 11;
      for (var p = 0; p < 5; p++) {
        var ang = p * Math.PI * 2 / 5 + rng() * 0.4;
        circle(ctx, bx + Math.cos(ang) * br * 0.55,
          by + Math.sin(ang) * br * 0.55, br * 0.55,
          rgbaString(paletteAt(params.palette, 0.55 + rng() * 0.4),
            0.75 + rng() * 0.25));
      }
      circle(ctx, bx, by, br * 0.22, rgbaString('#f59e0b', 0.9));
    }
    var petals = Math.round(30 + params.density * 130);
    var drift = params.angle * Math.PI / 180;
    for (var i = 0; i < petals; i++) {
      var px = rng() * w;
      var py = rng() * hgt;
      var size = 4 + rng() * 13;
      var depth = rng();
      ctx.fillStyle = rgbaString(
        paletteAt(params.palette, 0.5 + rng() * 0.5),
        0.35 + depth * 0.6);
      petalPath(ctx, px + Math.cos(drift) * depth * 26,
        py + Math.sin(drift) * depth * 10,
        size * (0.55 + depth * 0.8), rng() * Math.PI * 2);
      ctx.fill();
    }
    ctx.fillStyle = rgbaString(paletteAt(params.palette, 0.45), 0.5);
    ctx.beginPath();
    ctx.ellipse(w / 2, hgt * 1.02, w * 0.62, hgt * 0.13,
      0, Math.PI, Math.PI * 2);
    ctx.fill();
  }
  function drawRain(ctx, w, hgt, params, rng) {
    fillAll(ctx, w, hgt, linearGradient(ctx, 0, 0, 0, hgt,
      [paletteAt(params.palette, 0.18), params.palette[0],
        darken(params.palette[0], 0.08)]));
    var fogBands = Math.round(3 + params.complexity * 5);
    for (var f = 0; f < fogBands; f++) {
      var fy = hgt * (0.14 + rng() * 0.68);
      ctx.fillStyle = rgbaString(paletteAt(params.palette, 0.6),
        0.04 + rng() * 0.07);
      ctx.fillRect(0, fy, w, hgt * (0.05 + rng() * 0.1));
    }
    radialGlow(ctx, w * (0.25 + rng() * 0.5), hgt * 0.16,
      Math.max(w, hgt) * 0.44,
      params.palette[params.palette.length - 1],
      0.12 + params.glow * 0.2);
    var slant = Math.tan((params.angle - 90) * Math.PI / 180) * 0.55;
    var layers = 3;
    for (var layer = 0; layer < layers; layer++) {
      var drops = Math.round((50 + params.density * 260) / layers);
      var lenBase = hgt * (0.025 + layer * 0.022);
      ctx.lineWidth = 0.8 + layer * 0.7;
      for (var i = 0; i < drops; i++) {
        var x = rng() * (w + hgt * 0.3) - hgt * 0.15;
        var y = rng() * hgt;
        var len = lenBase * (0.6 + rng() * 0.9);
        ctx.strokeStyle = rgbaString(
          paletteAt(params.palette, 0.65 + rng() * 0.35),
          0.14 + layer * 0.13 + rng() * 0.25);
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(x + slant * len, y + len);
        ctx.stroke();
      }
    }
    var groundY = hgt * 0.9;
    ctx.fillStyle = rgbaString(darken(params.palette[0], 0.12), 0.85);
    ctx.fillRect(0, groundY, w, hgt - groundY);
    var ripples = Math.round(12 + params.density * 46);
    for (var r = 0; r < ripples; r++) {
      var rx = rng() * w;
      var ry = groundY + rng() * (hgt - groundY) * 0.85;
      var rr = 4 + rng() * 20;
      ctx.strokeStyle = rgbaString(
        paletteAt(params.palette, 0.75), 0.2 + rng() * 0.4);
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.ellipse(rx, ry, rr, rr * 0.28, 0, 0, Math.PI * 2);
      ctx.stroke();
      if (rng() < 0.5) {
        ctx.beginPath();
        ctx.ellipse(rx, ry, rr * 0.55, rr * 0.16, 0, 0, Math.PI * 2);
        ctx.stroke();
      }
    }
    var splashes = Math.round(params.density * 70);
    for (var s = 0; s < splashes; s++) {
      circle(ctx, rng() * w, groundY + rng() * (hgt - groundY),
        0.7 + rng() * 1.6,
        rgbaString(params.palette[params.palette.length - 1],
          0.3 + rng() * 0.5));
    }
  }
  function drawMandala(ctx, w, hgt, params, rng) {
    fillAll(ctx, w, hgt, linearGradient(ctx, 0, 0, w, hgt,
      [darken(params.palette[0], 0.05), params.palette[0]]));
    var cx = w / 2, cy = hgt / 2;
    var maxR = Math.min(w, hgt) * 0.48;
    radialGlow(ctx, cx, cy, maxR * 1.5,
      paletteAt(params.palette, 0.7), 0.16 + params.glow * 0.28);
    var symmetry = Math.round(8 + params.complexity * 16);
    var rings = Math.round(4 + params.density * 6);
    var rotation = params.angle * Math.PI / 180 + rng() * 0.2;
    for (var ring = rings; ring >= 1; ring--) {
      var t = ring / rings;
      var radius = maxR * t;
      var color = paletteAt(params.palette, 0.35 + t * 0.65);
      ctx.strokeStyle = rgbaString(color, 0.35 + params.glow * 0.4);
      ctx.lineWidth = 1.2 + (1 - t) * 1.6;
      ctx.beginPath();
      ctx.arc(cx, cy, radius, 0, Math.PI * 2);
      ctx.stroke();
      for (var k = 0; k < symmetry; k++) {
        var ang = rotation + k * Math.PI * 2 / symmetry +
          (ring % 2 ? Math.PI / symmetry : 0);
        var px = cx + Math.cos(ang) * radius;
        var py = cy + Math.sin(ang) * radius;
        var petalSize = radius * (0.1 + rng() * 0.05);
        ctx.fillStyle = rgbaString(color, 0.28 + rng() * 0.4);
        petalPath(ctx, px, py, petalSize, ang + Math.PI / 2);
        ctx.fill();
        circle(ctx, cx + Math.cos(ang + Math.PI / symmetry) * radius * 0.92,
          cy + Math.sin(ang + Math.PI / symmetry) * radius * 0.92,
          1.6 + rng() * 2.6, rgbaString(lighten(color, 0.25), 0.8));
      }
      var spokes = symmetry;
      ctx.strokeStyle = rgbaString(color, 0.16 + params.glow * 0.2);
      ctx.lineWidth = 1;
      for (var sp = 0; sp < spokes; sp++) {
        var sang = rotation + sp * Math.PI * 2 / spokes;
        ctx.beginPath();
        ctx.moveTo(cx + Math.cos(sang) * radius * 0.82,
          cy + Math.sin(sang) * radius * 0.82);
        ctx.lineTo(cx + Math.cos(sang) * radius, cy + Math.sin(sang) * radius);
        ctx.stroke();
      }
    }
    circle(ctx, cx, cy, maxR * 0.09,
      paletteAt(params.palette, 0.92));
    circle(ctx, cx, cy, maxR * 0.045,
      lighten(params.palette[params.palette.length - 1], 0.2));
    var cornerDots = Math.round(params.density * 90);
    for (var d = 0; d < cornerDots; d++) {
      var dx = rng() * w, dy = rng() * hgt;
      var dist = Math.sqrt((dx - cx) * (dx - cx) + (dy - cy) * (dy - cy));
      if (dist < maxR * 1.04) continue;
      circle(ctx, dx, dy, 0.7 + rng() * 2,
        rgbaString(paletteAt(params.palette, 0.7), 0.2 + rng() * 0.5));
    }
  }

  var WALLPAPER_DRAWERS = {
    gradient: drawGradient,
    aurora: drawAurora,
    waves: drawWaves,
    geometric: drawGeometric,
    stars: drawStars,
    mountains: drawMountains,
    city: drawCity,
    bubbles: drawBubbles,
    grid: drawGrid,
    sakura: drawSakura,
    rain: drawRain,
    mandala: drawMandala
  };
  function drawWallpaper(ctx, w, hgt, type, params) {
    if (!ctx) return false;
    var normalized = normalizeWallpaper({ type: type, params: params });
    var drawer = WALLPAPER_DRAWERS[normalized.type] || drawGradient;
    var rng = makeRng(normalized.params.seed);
    ctx.save && ctx.save();
    drawer(ctx, Math.max(1, w), Math.max(1, hgt), normalized.params, rng);
    applyVignette(ctx, w, hgt, normalized.params);
    ctx.restore && ctx.restore();
    return true;
  }
  function renderWallpaper(canvas, type, params) {
    if (!canvas || typeof canvas.getContext !== 'function') return false;
    var ctx = canvas.getContext('2d');
    if (!ctx) return false;
    return drawWallpaper(ctx, canvas.width || 1920, canvas.height || 1080,
      type, params);
  }
  function makeCanvas(w, hgt) {
    if (!hasDom()) return null;
    var canvas = document.createElement('canvas');
    canvas.width = w || 1920;
    canvas.height = hgt || 1080;
    return canvas;
  }
  function wallpaperToDataURL(type, params, w, hgt) {
    var canvas = makeCanvas(w || 1920, hgt || 1080);
    if (!canvas) return null;
    renderWallpaper(canvas, type, params);
    try { return canvas.toDataURL('image/png'); }
    catch (e) { return null; }
  }
  function currentWallpaper() {
    if (currentWallpaperState) return clone(currentWallpaperState);
    var saved = sGet('os2:wallpaper', null);
    if (saved && typeof saved === 'object') return normalizeWallpaper(saved);
    return { type: 'aurora', params: clone(DEFAULT_WALLPAPER_PARAMS) };
  }
  function applyWallpaper(input, options) {
    options = options || {};
    var wallpaper = normalizeWallpaper(input);
    currentWallpaperState = wallpaper;
    sSet('os2:wallpaper', wallpaper);
    settingSet('wallpaper', 'os2-custom');
    var dataUrl = null;
    if (hasDom() && document.body) {
      dataUrl = wallpaperToDataURL(wallpaper.type, wallpaper.params,
        options.width || 1920, options.height || 1080);
      if (dataUrl) {
        document.body.style.backgroundImage = 'url(' + dataUrl + ')';
        document.body.style.backgroundSize = 'cover';
        document.body.style.backgroundPosition = 'center';
        document.body.style.backgroundRepeat = 'no-repeat';
        document.body.style.backgroundColor = wallpaper.params.palette[0];
      }
      try {
        document.body.setAttribute('data-os2-wallpaper', wallpaper.type);
      } catch (e) { /* ignore */ }
    }
    emit('os2:wallpaper', { wallpaper: clone(wallpaper) });
    if (!options.silent) {
      notify('桌布已套用',
        wallpaperTypeById(wallpaper.type).name +
        '（種子 ' + wallpaper.params.seed + '）', '🖼️');
    }
    return { ok: true, wallpaper: clone(wallpaper), dataUrl: dataUrl };
  }
  function randomWallpaper(seed) {
    var rng = makeRng(seed == null
      ? Math.floor(Math.random() * 1000000000) : seed);
    var type = rng.pick(WALLPAPER_TYPES).id;
    var seedColor = hslToRgb(rng() * 360, 0.45 + rng() * 0.45,
      0.4 + rng() * 0.25);
    var palette = generatePalette(toHex(seedColor), {
      mode: rng.chance(0.68) ? 'dark' : 'light',
      harmony: rng.pick(HARMONIES).id
    });
    return {
      type: type,
      params: normalizeWallpaperParams({
        palette: palette.wallpaperPalette,
        seed: Math.floor(rng() * 1000000),
        density: 0.35 + rng() * 0.6,
        angle: Math.floor(rng() * 360),
        complexity: 0.3 + rng() * 0.65,
        glow: 0.3 + rng() * 0.65,
        vignette: rng() * 0.6
      })
    };
  }
  function wallpaperSignature(type, params, w, hgt) {
    /* Deterministic fingerprint: record every ctx call argument. */
    var calls = [];
    function record(name) {
      return function () {
        calls.push(name + ':' + Array.prototype.join.call(arguments, ','));
      };
    }
    var gradientStub = {
      addColorStop: function (offset, color) {
        calls.push('stop:' + offset + ',' + color);
      }
    };
    var ctx = {
      fillStyle: '', strokeStyle: '', lineWidth: 1, lineCap: '',
      save: record('save'), restore: record('restore'),
      fillRect: record('fillRect'), beginPath: record('beginPath'),
      closePath: record('closePath'), moveTo: record('moveTo'),
      lineTo: record('lineTo'), arc: record('arc'),
      ellipse: record('ellipse'),
      quadraticCurveTo: record('quadraticCurveTo'),
      fill: record('fill'), stroke: record('stroke'),
      createLinearGradient: function () {
        calls.push('linearGradient:' +
          Array.prototype.join.call(arguments, ','));
        return gradientStub;
      },
      createRadialGradient: function () {
        calls.push('radialGradient:' +
          Array.prototype.join.call(arguments, ','));
        return gradientStub;
      }
    };
    drawWallpaper(ctx, w || 640, hgt || 360, type, params);
    var text = calls.join('|') + '|' + ctx.fillStyle;
    var hash = 2166136261 >>> 0;
    for (var i = 0; i < text.length; i++) {
      hash ^= text.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }
    return {
      hash: (hash >>> 0).toString(16),
      calls: calls.length,
      type: wallpaperTypeById(type).id
    };
  }
  function saveWallpaperPresetToVfs(wallpaper, name) {
    var normalized = normalizeWallpaper(wallpaper);
    var seedPart = slugify(String(normalized.params.seed), 'seed');
    var path = '/home/user/Pictures/wallpaper-' + seedPart + '.json';
    var payload = {
      kind: 'kavalan-os2-wallpaper',
      version: 1,
      name: name || (wallpaperTypeById(normalized.type).name +
        ' #' + normalized.params.seed),
      savedAt: new Date().toISOString(),
      type: normalized.type,
      params: normalized.params
    };
    if (!fs()) return { ok: false, errors: ['虛擬檔案系統不可用'], path: path };
    ensureDir('/home/user/Pictures');
    try {
      fs().write(path, JSON.stringify(payload, null, 2));
    } catch (e) {
      return { ok: false, errors: [String(e && e.message || e)], path: path };
    }
    emit('os2:wallpaperSaved', { path: path, wallpaper: normalized });
    return { ok: true, path: path, payload: payload };
  }
  function listSavedWallpapers() {
    var f = fs();
    if (!f || typeof f.list !== 'function') return [];
    var entries;
    try { entries = f.list('/home/user/Pictures') || []; }
    catch (e) { return []; }
    return entries.filter(function (entry) {
      var name = typeof entry === 'string' ? entry : entry && entry.name;
      return name && /^wallpaper-.*\.json$/.test(name);
    }).map(function (entry) {
      var name = typeof entry === 'string' ? entry : entry.name;
      var path = '/home/user/Pictures/' + name;
      var parsed = null;
      try { parsed = JSON.parse(f.read(path)); } catch (e) { /* skip */ }
      if (!parsed) return null;
      var normalized = normalizeWallpaper(parsed);
      return {
        path: path,
        name: parsed.name || name,
        type: normalized.type,
        params: normalized.params
      };
    }).filter(Boolean);
  }

  /* ------------------------------------------------------------------ */
  /* Shared UI helpers for the two apps                                  */
  /* ------------------------------------------------------------------ */

  function downloadHref(href, filename) {
    var a = document.createElement('a');
    a.href = href;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
  }
  function downloadText(text, filename, mime) {
    var blob = new Blob([text], { type: mime || 'application/json' });
    var url = URL.createObjectURL(blob);
    downloadHref(url, filename);
    setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
  }
  function swatchRow(parent, colors, size) {
    var row = h('div', 'display:flex;gap:4px;flex-wrap:wrap;', null, parent);
    colors.forEach(function (color) {
      var sw = h('span',
        'width:' + (size || 22) + 'px;height:' + (size || 22) + 'px;' +
        'border-radius:6px;border:1px solid rgba(128,128,128,.4);' +
        'background:' + normalizeHex(color) + ';display:inline-block;',
        null, row);
      sw.title = normalizeHex(color);
    });
    return row;
  }
  function gradeBadge(parent, row) {
    var color = row.aaa ? '#16a34a' : row.aa ? '#65a30d'
      : row.ratio >= 3 ? '#d97706' : '#dc2626';
    var badge = h('span',
      'padding:1px 7px;border-radius:999px;font-size:11px;color:#fff;' +
      'background:' + color + ';white-space:nowrap;',
      row.grade, parent);
    return badge;
  }
  function checkboxRow(parent, labelText, checked, onChange) {
    var row = labeledRow(parent, labelText);
    var input = h('input', 'width:17px;height:17px;', null, row);
    input.type = 'checkbox';
    input.checked = !!checked;
    input.addEventListener('change', function () { onChange(input.checked); });
    return input;
  }
  function colorField(parent, labelText, value, onChange) {
    var row = labeledRow(parent, labelText);
    var picker = h('input',
      'width:44px;height:30px;padding:0;border:1px solid ' +
      'rgba(128,128,128,.45);border-radius:6px;background:none;cursor:pointer;',
      null, row);
    picker.type = 'color';
    picker.value = normalizeHex(value);
    var text = h('input', INPUT + 'width:104px;font-family:monospace;',
      null, row);
    text.value = normalizeHex(value);
    picker.addEventListener('input', function () {
      text.value = picker.value;
      onChange(picker.value);
    });
    text.addEventListener('change', function () {
      if (isValidColor(text.value)) {
        var hex = normalizeHex(text.value);
        picker.value = hex;
        text.value = hex;
        onChange(hex);
      } else {
        text.value = picker.value;
      }
    });
    return { row: row, picker: picker, text: text };
  }
  function themeOptions() {
    return listThemes().map(function (t) {
      return { value: t.id, label: t.name + '（' +
        (t.mode === 'dark' ? '深' : '淺') + '）' };
    });
  }

  /* ------------------------------------------------------------------ */
  /* App 1: 主題工作室                                                    */
  /* ------------------------------------------------------------------ */

  function openThemesApp(args, win) {
    var body = rootBox(win);
    var state = {
      query: '',
      modeFilter: 'all',
      draft: currentTheme(),
      seed: '#7c3aed',
      harmony: 'analogous',
      seedMode: 'dark',
      seedPalette: null
    };
    if (args && args.themeId && getTheme(args.themeId)) {
      state.draft = getTheme(args.themeId);
    }

    var toolbar = h('div', TOOLBAR, null, body);
    h('strong', 'font-size:15px;', '🎨 主題工作室', toolbar);
    var search = h('input', INPUT + 'flex:1 1 140px;min-width:110px;',
      null, toolbar);
    search.placeholder = '搜尋主題…';
    search.addEventListener('input', function () {
      state.query = search.value.trim();
      renderGrid();
    });
    selectBox(toolbar, [
      { value: 'all', label: '全部' },
      { value: 'dark', label: '深色' },
      { value: 'light', label: '淺色' },
      { value: 'custom', label: '自訂' }
    ], 'all', function (value) {
      state.modeFilter = value;
      renderGrid();
    });
    btn('🖼️ 桌布工坊', toolbar, function () {
      if (KOS.openApp) KOS.openApp('os2-wallpaper');
    });
    btn('↺ 還原預設', toolbar, function () {
      resetTheme();
      state.draft = cloneTheme(BUILTIN_THEMES[0]);
      renderAll();
      setStatus('已還原為系統預設外觀');
    });

    var scroll = h('div',
      'flex:1 1 auto;overflow:auto;padding:12px 14px 20px;', null, body);
    var status = h('div', STATUSBAR, '選擇主題卡片套用，或在下方編輯自訂主題。', body);
    function setStatus(text) { status.textContent = text; }

    h('div', SECTION, '主題庫', scroll);
    var grid = h('div',
      'display:grid;grid-template-columns:repeat(auto-fill,minmax(196px,1fr));' +
      'gap:12px;', null, scroll);

    function previewCard(theme) {
      var c = theme.colors;
      var card = h('div',
        'border:2px solid ' +
        (currentTheme().id === theme.id ? c.accent : 'rgba(128,128,128,.35)') +
        ';border-radius:12px;overflow:hidden;background:' + c.surface +
        ';color:' + c.text + ';', null, grid);
      var stage = h('div',
        'height:104px;padding:10px;box-sizing:border-box;background:' +
        gradientStops(theme.wallpaper.params.palette,
          theme.wallpaper.params.angle) + ';', null, card);
      var miniWin = h('div',
        'background:' + rgbaString(c.surface, 0.94) + ';border:1px solid ' +
        c.border + ';border-radius:' + Math.min(theme.radius, 16) +
        'px;padding:7px 9px;box-shadow:' + theme.shadow + ';', null, stage);
      var titleRow = h('div',
        'display:flex;align-items:center;gap:5px;', null, miniWin);
      [c.danger, c.warning, c.success].forEach(function (dot) {
        h('span', 'width:8px;height:8px;border-radius:50%;background:' +
          dot + ';display:inline-block;', null, titleRow);
      });
      h('span', 'font-size:11px;font-weight:700;margin-left:3px;',
        theme.name, titleRow);
      h('div', 'height:7px;border-radius:4px;background:' + c.surface2 +
        ';margin:8px 0 5px;', null, miniWin);
      h('div', 'height:7px;width:68%;border-radius:4px;background:' +
        c.muted + ';opacity:.55;', null, miniWin);
      var btnRow = h('div', 'display:flex;gap:5px;margin-top:8px;', null, miniWin);
      h('span', 'font-size:10px;padding:2px 8px;border-radius:999px;' +
        'background:' + c.accent + ';color:' + readableText(c.accent) + ';',
        '主色', btnRow);
      h('span', 'font-size:10px;padding:2px 8px;border-radius:999px;' +
        'background:' + c.accent2 + ';color:' + readableText(c.accent2) + ';',
        '輔色', btnRow);
      var meta = h('div', 'padding:9px 11px 11px;', null, card);
      var nameRow = h('div',
        'display:flex;align-items:center;gap:6px;', null, meta);
      h('strong', 'font-size:13px;margin-right:auto;', theme.name, nameRow);
      h('span', 'font-size:11px;opacity:.7;',
        (theme.mode === 'dark' ? '深色' : '淺色') +
        (theme.custom ? ' · 自訂' : ''), nameRow);
      swatchRow(meta, [c.bg, c.surface, c.accent, c.accent2, c.text], 16)
        .style.margin = '7px 0';
      var actions = h('div', 'display:flex;gap:5px;flex-wrap:wrap;', null, meta);
      var applyBtn = btn(currentTheme().id === theme.id ? '✓ 使用中' : '套用',
        actions, function () {
          applyTheme(theme.id);
          state.draft = getTheme(theme.id);
          renderAll();
          setStatus('已套用主題「' + theme.name + '」，桌布同步更新。');
        });
      if (currentTheme().id === theme.id) applyBtn.setAttribute('style', BTN_ON);
      btn('編輯', actions, function () {
        state.draft = cloneTheme(theme);
        renderEditor();
        renderContrast();
        editorAnchor.scrollIntoView({ behavior: 'smooth', block: 'start' });
      });
      btn('複製', actions, function () {
        var result = duplicateTheme(theme.id);
        if (result.ok) {
          renderGrid();
          setStatus('已複製為自訂主題「' + result.theme.name + '」');
        }
      });
      if (theme.custom) {
        btn('刪除', actions, function () {
          if (deleteCustomTheme(theme.id)) {
            renderGrid();
            setStatus('已刪除自訂主題「' + theme.name + '」');
          }
        });
      }
      return card;
    }
    function renderGrid() {
      grid.innerHTML = '';
      var themes = listThemes().filter(function (theme) {
        if (state.modeFilter === 'dark' && theme.mode !== 'dark') return false;
        if (state.modeFilter === 'light' && theme.mode !== 'light') return false;
        if (state.modeFilter === 'custom' && !theme.custom) return false;
        if (state.query &&
            theme.name.indexOf(state.query) === -1 &&
            theme.id.indexOf(state.query.toLowerCase()) === -1) return false;
        return true;
      });
      if (!themes.length) {
        h('div', HINT, '沒有符合的主題，換個關鍵字試試。', grid);
        return;
      }
      themes.forEach(previewCard);
    }

    var editorAnchor = h('div', SECTION, '主題編輯器', scroll);
    var editorBox = h('div', null, null, scroll);
    function renderEditor() {
      editorBox.innerHTML = '';
      var draft = state.draft;
      var nameRow = labeledRow(editorBox, '名稱');
      var nameInput = h('input', INPUT + 'flex:1 1 160px;', null, nameRow);
      nameInput.value = draft.name;
      nameInput.addEventListener('input', function () {
        draft.name = nameInput.value;
      });
      h('span', 'font-size:12px;opacity:.7;',
        draft.custom ? '自訂主題' : '內建主題（儲存時另存為自訂）', nameRow);
      var modeRow = labeledRow(editorBox, '模式');
      selectBox(modeRow, [
        { value: 'dark', label: '深色' },
        { value: 'light', label: '淺色' }
      ], draft.mode, function (value) { draft.mode = value; });
      var colorGrid = h('div',
        'display:grid;grid-template-columns:repeat(auto-fill,minmax(230px,1fr));' +
        'gap:0 18px;', null, editorBox);
      COLOR_KEYS.forEach(function (key) {
        colorField(colorGrid, COLOR_LABELS[key] + ' ' + key,
          draft.colors[key], function (hex) {
            draft.colors[key] = hex;
            renderDraftPreview();
            renderContrast();
          });
      });
      sliderRow(editorBox, '圓角 radius', 0, 32, 1, draft.radius,
        function (v) { return Math.round(v) + ' px'; },
        function (v) { draft.radius = v; renderDraftPreview(); });
      sliderRow(editorBox, '字體縮放', 0.8, 1.4, 0.05, draft.fontScale,
        function (v) { return Math.round(v * 100) + '%'; },
        function (v) { draft.fontScale = v; });
      var wallpaperRow = labeledRow(editorBox, '搭配桌布');
      selectBox(wallpaperRow, WALLPAPER_TYPES.map(function (t) {
        return { value: t.id, label: t.icon + ' ' + t.name };
      }), draft.wallpaper.type, function (value) {
        draft.wallpaper.type = value;
        renderDraftPreview();
      });
      btn('🎲 換種子', wallpaperRow, function () {
        draft.wallpaper.params.seed = Math.floor(Math.random() * 100000);
        renderDraftPreview();
        setStatus('桌布種子已換為 ' + draft.wallpaper.params.seed);
      });
      var previewBox = h('div', 'margin:10px 0;', null, editorBox);
      editorBox._previewBox = previewBox;
      renderDraftPreview();
      var actions = h('div',
        'display:flex;gap:6px;flex-wrap:wrap;margin-top:8px;', null, editorBox);
      btn('💾 儲存為自訂主題', actions, function () {
        var toSave = cloneTheme(draft);
        toSave.wallpaper.params.palette = [
          toSave.colors.bg, darken(toSave.colors.accent, 0.15),
          toSave.colors.accent, toSave.colors.accent2
        ];
        var result;
        if (draft.custom && customById(draft.id)) {
          result = updateCustomTheme(draft.id, toSave);
        } else {
          toSave.id = uniqueThemeId(toSave.name);
          result = createCustomTheme(toSave);
        }
        if (result.ok) {
          state.draft = result.theme;
          renderGrid();
          renderEditor();
          setStatus('已儲存自訂主題「' + result.theme.name + '」' +
            (result.warnings && result.warnings.length
              ? '（提醒：' + result.warnings[0] + '）' : ''));
        } else {
          setStatus('儲存失敗：' + (result.errors || []).join('；'));
        }
      });
      btn('▶ 套用草稿（不儲存）', actions, function () {
        var preview = cloneTheme(draft);
        preview.wallpaper.params.palette = [
          preview.colors.bg, darken(preview.colors.accent, 0.15),
          preview.colors.accent, preview.colors.accent2
        ];
        applyTheme(preview);
        renderGrid();
        setStatus('已套用草稿主題，重新整理後會回到已儲存的主題。');
      });
      btn('修復對比', actions, function () {
        draft.colors.text = ensureContrast(draft.colors.text, draft.colors.bg, 7);
        draft.colors.muted = ensureContrast(draft.colors.muted, draft.colors.bg, 4.5);
        draft.colors.accent = ensureContrast(draft.colors.accent, draft.colors.bg, 3);
        renderEditor();
        renderContrast();
        setStatus('已自動調整文字／次要文字／主色至 AA 對比。');
      });
    }
    function renderDraftPreview() {
      var box = editorBox._previewBox;
      if (!box) return;
      box.innerHTML = '';
      var draft = state.draft;
      var canvas = h('canvas',
        'width:100%;height:150px;border-radius:10px;display:block;' +
        'border:1px solid rgba(128,128,128,.4);', null, box);
      canvas.width = 880;
      canvas.height = 300;
      renderWallpaper(canvas, draft.wallpaper.type, {
        palette: [draft.colors.bg, darken(draft.colors.accent, 0.15),
          draft.colors.accent, draft.colors.accent2],
        seed: draft.wallpaper.params.seed,
        density: draft.wallpaper.params.density,
        angle: draft.wallpaper.params.angle
      });
      var caption = h('div', HINT + 'margin-top:5px;',
        '即時預覽：' + wallpaperTypeById(draft.wallpaper.type).name +
        '桌布 + 目前配色（種子 ' + draft.wallpaper.params.seed + '）', box);
      return caption;
    }

    h('div', SECTION, '種子色配色工具', scroll);
    var seedBox = h('div', null, null, scroll);
    colorField(seedBox, '種子色', state.seed, function (hex) {
      state.seed = hex;
      renderSeedPalette();
    });
    var harmonyRow = labeledRow(seedBox, '色彩和諧');
    selectBox(harmonyRow, HARMONIES.map(function (harmony) {
      return { value: harmony.id, label: harmony.name };
    }), state.harmony, function (value) {
      state.harmony = value;
      renderSeedPalette();
    });
    var seedModeRow = labeledRow(seedBox, '產生模式');
    selectBox(seedModeRow, [
      { value: 'dark', label: '深色主題' },
      { value: 'light', label: '淺色主題' }
    ], state.seedMode, function (value) {
      state.seedMode = value;
      renderSeedPalette();
    });
    var seedResult = h('div', 'margin:8px 0;', null, seedBox);
    function renderSeedPalette() {
      seedResult.innerHTML = '';
      var palette = generatePalette(state.seed, {
        mode: state.seedMode, harmony: state.harmony
      });
      state.seedPalette = palette;
      h('div', HINT, hueName(state.seed) + ' · ' +
        colorTemperature(state.seed) + ' · ' + palette.harmonyName +
        ' · ' + hslString(state.seed), seedResult);
      var huesRow = labeledRow(seedResult, '和諧色相');
      swatchRow(huesRow, palette.hues, 26);
      var colorsRow = labeledRow(seedResult, '主題配色');
      swatchRow(colorsRow, COLOR_KEYS.map(function (key) {
        return palette.colors[key];
      }), 26);
      var shadesRow = labeledRow(seedResult, '色階');
      swatchRow(shadesRow, palette.shades.map(function (s) { return s.hex; }), 20);
      var actions = h('div', 'display:flex;gap:6px;flex-wrap:wrap;', null, seedResult);
      btn('✨ 產生並套用', actions, function () {
        var theme = themeFromSeed(state.seed, {
          mode: state.seedMode, harmony: state.harmony
        });
        var saved = createCustomTheme(theme);
        if (saved.ok) {
          applyTheme(saved.theme.id);
          state.draft = saved.theme;
          renderAll();
          setStatus('已由種子色產生並套用「' + saved.theme.name + '」');
        }
      });
      btn('載入編輯器', actions, function () {
        state.draft = themeFromSeed(state.seed, {
          mode: state.seedMode, harmony: state.harmony
        });
        renderEditor();
        renderContrast();
        setStatus('種子配色已載入編輯器，調整後再儲存。');
      });
    }

    h('div', SECTION, '無障礙對比報告（WCAG）', scroll);
    var contrastBox = h('div', null, null, scroll);
    function renderContrast() {
      contrastBox.innerHTML = '';
      var report = contrastReport(state.draft);
      h('div', HINT, '「' + state.draft.name + '」AA 通過 ' +
        report.passed + ' / ' + report.total + '（' + report.score +
        '%），最弱組合：' + report.worst.label + ' ' +
        report.worst.ratio.toFixed(2) + '。', contrastBox);
      var table = h('table',
        'width:100%;border-collapse:collapse;font-size:12px;margin-top:7px;',
        null, contrastBox);
      var head = h('tr', 'text-align:left;opacity:.75;', null, table);
      ['組合', '範例', '對比', '等級', 'AA', 'AAA'].forEach(function (label) {
        h('th', 'padding:4px 6px;border-bottom:1px solid rgba(128,128,128,.35);',
          label, head);
      });
      report.rows.forEach(function (row) {
        var tr = h('tr', null, null, table);
        h('td', 'padding:4px 6px;', row.label, tr);
        var sampleCell = h('td', 'padding:4px 6px;', null, tr);
        h('span', 'padding:2px 9px;border-radius:6px;background:' + row.bg +
          ';color:' + row.fg + ';border:1px solid rgba(128,128,128,.4);',
          '文字 Aa', sampleCell);
        h('td', 'padding:4px 6px;font-family:monospace;',
          row.ratio.toFixed(2), tr);
        var gradeCell = h('td', 'padding:4px 6px;', null, tr);
        gradeBadge(gradeCell, row);
        h('td', 'padding:4px 6px;', row.aa ? '✓' : '✗', tr);
        h('td', 'padding:4px 6px;', row.aaa ? '✓' : '—', tr);
      });
    }

    h('div', SECTION, '外觀偏好', scroll);
    var prefsBox = h('div', null, null, scroll);
    var prefs = getPrefs();
    var fontRow = labeledRow(prefsBox, '字型');
    selectBox(fontRow, FONT_STACKS.map(function (font) {
      return { value: font.id, label: font.name };
    }), prefs.font, function (value) {
      setPrefs({ font: value });
      setStatus('字型已切換為 ' + fontById(value).name);
    });
    sliderRow(prefsBox, '介面字體縮放', 0.8, 1.4, 0.05, prefs.fontScale,
      function (v) { return Math.round(v * 100) + '%'; },
      function (v) { setPrefs({ fontScale: v }); });
    var densityRow = labeledRow(prefsBox, '介面密度');
    selectBox(densityRow, DENSITIES.map(function (density) {
      return { value: density.id, label: density.name };
    }), prefs.density, function (value) {
      setPrefs({ density: value });
      setStatus('密度已切換為 ' + densityById(value).name);
    });
    sliderRow(prefsBox, '桌面圖示大小', 28, 80, 2, prefs.iconSize,
      function (v) { return Math.round(v) + ' px'; },
      function (v) { setPrefs({ iconSize: Math.round(v) }); });
    sliderRow(prefsBox, '圓角倍率', 0, 2, 0.1, prefs.radiusScale,
      function (v) { return v.toFixed(1) + '×'; },
      function (v) { setPrefs({ radiusScale: v }); });
    checkboxRow(prefsBox, '毛玻璃模糊', prefs.blur, function (checked) {
      setPrefs({ blur: checked });
      setStatus(checked ? '已開啟視窗模糊' : '已關閉視窗模糊（較省效能）');
    });
    checkboxRow(prefsBox, '減少動態', prefs.reduceMotion, function (checked) {
      setPrefs({ reduceMotion: checked });
    });

    h('div', SECTION, '自動深淺色排程', scroll);
    var scheduleBox = h('div', null, null, scroll);
    function renderSchedule() {
      scheduleBox.innerHTML = '';
      var schedule = getSchedule();
      checkboxRow(scheduleBox, '啟用排程', schedule.enabled, function (checked) {
        setSchedule({ enabled: checked });
        if (checked) {
          startScheduleTimer();
          var result = applyScheduleNow();
          setStatus(result.ok
            ? '排程已啟用，目前應使用「' +
              (getTheme(result.result.themeId) || {}).name + '」'
            : '排程已啟用');
          renderGrid();
        } else {
          stopScheduleTimer();
          setStatus('排程已停用');
        }
      });
      var modeRow = labeledRow(scheduleBox, '判斷方式');
      selectBox(modeRow, [
        { value: 'sun', label: '依日出日落（示意）' },
        { value: 'clock', label: '依固定時刻' }
      ], schedule.mode, function (value) {
        setSchedule({ mode: value });
        renderSchedule();
      });
      if (schedule.mode === 'sun') {
        var latRow = labeledRow(scheduleBox, '緯度 / 經度');
        var latInput = h('input', INPUT + 'width:92px;', null, latRow);
        latInput.type = 'number'; latInput.step = '0.01';
        latInput.value = schedule.lat;
        var lonInput = h('input', INPUT + 'width:92px;', null, latRow);
        lonInput.type = 'number'; lonInput.step = '0.01';
        lonInput.value = schedule.lon;
        btn('套用座標', latRow, function () {
          setSchedule({ lat: parseFloat(latInput.value),
            lon: parseFloat(lonInput.value) });
          renderSchedule();
        });
        var sun = sunTimes(new Date(), schedule.lat, schedule.lon);
        h('div', HINT, '今日示意日出 ' + sun.sunrise + '、日落 ' +
          sun.sunset + '、晝長約 ' + sun.dayLengthHours + ' 小時。' +
          sun.note + '。', scheduleBox);
      } else {
        var timeRow = labeledRow(scheduleBox, '淺色 / 深色時刻');
        var lightAt = h('input', INPUT, null, timeRow);
        lightAt.type = 'time'; lightAt.value = schedule.lightAt;
        var darkAt = h('input', INPUT, null, timeRow);
        darkAt.type = 'time'; darkAt.value = schedule.darkAt;
        btn('套用時刻', timeRow, function () {
          setSchedule({ lightAt: lightAt.value, darkAt: darkAt.value });
          setStatus('排程時刻已更新');
        });
      }
      var lightRow = labeledRow(scheduleBox, '淺色主題');
      selectBox(lightRow, themeOptions(), schedule.lightTheme, function (value) {
        setSchedule({ lightTheme: value });
      });
      var darkRow = labeledRow(scheduleBox, '深色主題');
      selectBox(darkRow, themeOptions(), schedule.darkTheme, function (value) {
        setSchedule({ darkTheme: value });
      });
      var evalRow = h('div',
        'display:flex;gap:6px;flex-wrap:wrap;margin:8px 0;', null, scheduleBox);
      btn('立即評估', evalRow, function () {
        var result = evaluateSchedule(new Date());
        var theme = getTheme(result.themeId);
        setStatus('現在應使用「' + (theme ? theme.name : result.themeId) +
          '」（來源：' + result.source + '）');
      });
      btn('評估並套用', evalRow, function () {
        var wasEnabled = getSchedule().enabled;
        if (!wasEnabled) setSchedule({ enabled: true });
        var result = applyScheduleNow();
        if (!wasEnabled) setSchedule({ enabled: false });
        renderGrid();
        setStatus(result.ok ? '已依排程套用主題' : '排程套用失敗');
      });
      h('div', 'font-size:13px;font-weight:700;margin:12px 0 5px;',
        '自訂時刻規則（優先於深淺色判斷）', scheduleBox);
      if (!schedule.rules.length) {
        h('div', HINT, '尚無規則。例如 22:30 自動切換到「霓虹夜」。', scheduleBox);
      }
      schedule.rules.forEach(function (rule) {
        var row = h('div',
          'display:flex;align-items:center;gap:8px;margin:4px 0;flex-wrap:wrap;',
          null, scheduleBox);
        h('span', 'font-family:monospace;', rule.at, row);
        h('span', 'flex:1 1 auto;font-size:13px;',
          rule.name + ' → ' +
          ((getTheme(rule.themeId) || {}).name || rule.themeId), row);
        var toggle = h('input', 'width:16px;height:16px;', null, row);
        toggle.type = 'checkbox';
        toggle.checked = rule.enabled;
        toggle.title = '啟用此規則';
        toggle.addEventListener('change', function () {
          updateScheduleRule(rule.id, { enabled: toggle.checked });
        });
        btn('刪除', row, function () {
          deleteScheduleRule(rule.id);
          renderSchedule();
        });
      });
      var addRow = h('div',
        'display:flex;gap:6px;flex-wrap:wrap;margin-top:8px;', null, scheduleBox);
      var ruleTime = h('input', INPUT, null, addRow);
      ruleTime.type = 'time'; ruleTime.value = '22:30';
      var ruleTheme = selectBox(addRow, themeOptions(),
        schedule.darkTheme, null);
      var ruleName = h('input', INPUT + 'flex:1 1 120px;', null, addRow);
      ruleName.placeholder = '規則名稱（可空）';
      btn('＋ 新增規則', addRow, function () {
        var result = addScheduleRule({
          at: ruleTime.value,
          themeId: ruleTheme.value,
          name: ruleName.value.trim() || '定時切換'
        });
        if (result.ok) {
          renderSchedule();
          setStatus('已新增排程規則 ' + result.rule.at);
        } else {
          setStatus('新增失敗：' + result.errors.join('；'));
        }
      });
    }

    h('div', SECTION, '匯出 / 匯入', scroll);
    var ioBox = h('div', null, null, scroll);
    var ioText = h('textarea',
      INPUT + 'width:100%;height:130px;font-family:monospace;' +
      'font-size:11px;resize:vertical;', null, ioBox);
    ioText.placeholder = '主題 JSON 會顯示在這裡，也可以貼上 JSON 後按「匯入」。';
    var ioActions = h('div',
      'display:flex;gap:6px;flex-wrap:wrap;margin-top:7px;', null, ioBox);
    btn('匯出目前草稿', ioActions, function () {
      ioText.value = exportTheme(state.draft);
      setStatus('已匯出「' + state.draft.name + '」JSON');
    });
    btn('匯出全部自訂', ioActions, function () {
      ioText.value = exportAllCustomThemes();
      setStatus('已匯出 ' + loadCustomThemes().length + ' 個自訂主題');
    });
    btn('下載 JSON', ioActions, function () {
      if (!ioText.value.trim()) ioText.value = exportTheme(state.draft);
      downloadText(ioText.value,
        'kavalan-theme-' + state.draft.id + '.json');
    });
    btn('匯入', ioActions, function () {
      var result = importTheme(ioText.value);
      if (result.ok) {
        renderGrid();
        renderSchedule();
        setStatus(result.imported
          ? '已匯入 ' + result.imported + ' 個主題'
          : '已匯入主題「' + result.theme.name + '」');
      } else {
        setStatus('匯入失敗：' + (result.errors || []).join('；'));
      }
    });
    btn('存到 VFS', ioActions, function () {
      if (!fs()) { setStatus('虛擬檔案系統不可用'); return; }
      ensureDir('/home/user/Documents');
      var path = '/home/user/Documents/theme-' + state.draft.id + '.json';
      try {
        fs().write(path, exportTheme(state.draft));
        setStatus('已儲存到 ' + path);
        notify('主題已匯出', path, '🎨');
      } catch (e) {
        setStatus('寫入失敗：' + (e && e.message || e));
      }
    });

    function renderAll() {
      renderGrid();
      renderEditor();
      renderSeedPalette();
      renderContrast();
      renderSchedule();
    }
    renderAll();
    return { refresh: renderAll };
  }

  /* ------------------------------------------------------------------ */
  /* App 2: 桌布工坊                                                      */
  /* ------------------------------------------------------------------ */

  function openWallpaperApp(args, win) {
    var body = rootBox(win);
    var initial = args && (args.type || args.params)
      ? normalizeWallpaper(args)
      : currentWallpaper();
    var state = {
      type: initial.type,
      params: clone(initial.params)
    };
    while (state.params.palette.length < 5) {
      state.params.palette.push(
        lighten(state.params.palette[state.params.palette.length - 1], 0.14));
    }

    var toolbar = h('div', TOOLBAR, null, body);
    h('strong', 'font-size:15px;', '🖼️ 桌布工坊', toolbar);
    btn('🎲 隨機桌布', toolbar, function () {
      var random = randomWallpaper();
      state.type = random.type;
      state.params = clone(random.params);
      while (state.params.palette.length < 5) {
        state.params.palette.push(lighten(
          state.params.palette[state.params.palette.length - 1], 0.14));
      }
      syncControls();
      redraw();
      setStatus('已產生隨機桌布：' + wallpaperTypeById(state.type).name +
        '（種子 ' + state.params.seed + '）');
    });
    btn('🎨 主題工作室', toolbar, function () {
      if (KOS.openApp) KOS.openApp('os2-themes');
    });
    var applyTop = btn('✓ 套用為桌布', toolbar, function () { doApply(); });
    applyTop.setAttribute('style', BTN_ON);

    var scroll = h('div',
      'flex:1 1 auto;overflow:auto;padding:12px 14px 20px;', null, body);
    var status = h('div', STATUSBAR,
      '調整參數即時預覽，滿意後按「套用為桌布」。', body);
    function setStatus(text) { status.textContent = text; }
    function doApply() {
      var result = applyWallpaper({
        type: state.type, params: clone(state.params)
      });
      setStatus(result.ok
        ? '已套用桌布：' + wallpaperTypeById(state.type).name +
          '（種子 ' + state.params.seed + '）'
        : '套用失敗');
    }

    h('div', SECTION, '桌布類型', scroll);
    var typeGrid = h('div',
      'display:flex;gap:6px;flex-wrap:wrap;', null, scroll);
    var typeButtons = {};
    WALLPAPER_TYPES.forEach(function (type) {
      var button = btn(type.icon + ' ' + type.name, typeGrid, function () {
        state.type = type.id;
        syncTypeButtons();
        redraw();
        setStatus(type.name + '：' + type.desc);
      }, type.desc);
      typeButtons[type.id] = button;
    });
    function syncTypeButtons() {
      WALLPAPER_TYPES.forEach(function (type) {
        typeButtons[type.id].setAttribute('style',
          type.id === state.type ? BTN_ON : BTN);
      });
    }

    h('div', SECTION, '即時預覽', scroll);
    var canvas = h('canvas',
      'width:100%;aspect-ratio:16/9;border-radius:12px;display:block;' +
      'border:1px solid rgba(128,128,128,.45);background:#0b1220;',
      null, scroll);
    canvas.width = 960;
    canvas.height = 540;
    var previewMeta = h('div', HINT + 'margin-top:5px;', '', scroll);
    function redraw() {
      renderWallpaper(canvas, state.type, state.params);
      var signature = wallpaperSignature(state.type, state.params, 320, 180);
      previewMeta.textContent = wallpaperTypeById(state.type).name +
        ' · 種子 ' + state.params.seed + ' · 指紋 ' + signature.hash +
        '（相同參數永遠產生相同圖案）';
    }

    var columns = h('div',
      'display:grid;grid-template-columns:repeat(auto-fit,minmax(280px,1fr));' +
      'gap:6px 26px;', null, scroll);
    var leftCol = h('div', null, null, columns);
    var rightCol = h('div', null, null, columns);

    h('div', SECTION, '參數', leftCol);
    var sliders = {};
    function paramSlider(key, label, min, max, step, fmt) {
      sliders[key] = sliderRow(leftCol, label, min, max, step,
        state.params[key], fmt, function (value) {
          state.params[key] = value;
          redraw();
        });
    }
    paramSlider('density', '密度', 0.05, 1, 0.01,
      function (v) { return Math.round(v * 100) + '%'; });
    paramSlider('complexity', '複雜度', 0.05, 1, 0.01,
      function (v) { return Math.round(v * 100) + '%'; });
    paramSlider('glow', '光暈強度', 0, 1, 0.01,
      function (v) { return Math.round(v * 100) + '%'; });
    paramSlider('vignette', '暗角', 0, 1, 0.01,
      function (v) { return Math.round(v * 100) + '%'; });
    paramSlider('angle', '角度', 0, 360, 1,
      function (v) { return Math.round(v) + '°'; });
    paramSlider('brightness', '亮度', 0.4, 1.6, 0.02,
      function (v) { return Math.round(v * 100) + '%'; });
    paramSlider('saturation', '飽和度', 0, 2, 0.02,
      function (v) { return Math.round(v * 100) + '%'; });

    var seedRow = labeledRow(leftCol, '種子 seed');
    var seedInput = h('input', INPUT + 'width:130px;font-family:monospace;',
      null, seedRow);
    seedInput.type = 'number';
    seedInput.value = state.params.seed;
    seedInput.addEventListener('change', function () {
      var value = parseInt(seedInput.value, 10);
      state.params.seed = isNaN(value) ? 42 : value;
      seedInput.value = state.params.seed;
      redraw();
    });
    btn('🎲', seedRow, function () {
      state.params.seed = Math.floor(Math.random() * 1000000);
      seedInput.value = state.params.seed;
      redraw();
    }, '隨機種子');
    btn('＋1', seedRow, function () {
      state.params.seed = (parseInt(state.params.seed, 10) || 0) + 1;
      seedInput.value = state.params.seed;
      redraw();
    }, '下一個種子');

    h('div', SECTION, '色票', rightCol);
    var paletteBox = h('div', null, null, rightCol);
    var paletteFields = [];
    function renderPaletteFields() {
      paletteBox.innerHTML = '';
      paletteFields = [];
      state.params.palette.slice(0, 5).forEach(function (color, index) {
        var field = colorField(paletteBox, '顏色 ' + (index + 1), color,
          function (hex) {
            state.params.palette[index] = hex;
            redraw();
          });
        paletteFields.push(field);
      });
      var paletteActions = h('div',
        'display:flex;gap:6px;flex-wrap:wrap;margin-top:7px;',
        null, paletteBox);
      btn('用目前主題配色', paletteActions, function () {
        var theme = currentTheme();
        state.params.palette = [theme.colors.bg,
          darken(theme.colors.accent, 0.15), theme.colors.accent,
          theme.colors.accent2, lighten(theme.colors.accent2, 0.2)];
        renderPaletteFields();
        redraw();
        setStatus('已套用目前主題「' + theme.name + '」的配色');
      });
      btn('隨機配色', paletteActions, function () {
        var seedColor = toHex(hslToRgb(Math.random() * 360,
          0.5 + Math.random() * 0.4, 0.45 + Math.random() * 0.2));
        var palette = generatePalette(seedColor, {
          mode: Math.random() < 0.7 ? 'dark' : 'light',
          harmony: HARMONIES[Math.floor(Math.random() * HARMONIES.length)].id
        });
        state.params.palette = palette.wallpaperPalette.concat([
          lighten(palette.wallpaperPalette[3], 0.18)
        ]);
        renderPaletteFields();
        redraw();
      });
      btn('反轉色票', paletteActions, function () {
        state.params.palette = state.params.palette.slice().reverse();
        renderPaletteFields();
        redraw();
      });
    }

    h('div', SECTION, '輸出', rightCol);
    var outputActions = h('div',
      'display:flex;gap:6px;flex-wrap:wrap;', null, rightCol);
    var applyBtn = btn('✓ 套用為桌布', outputActions, doApply);
    applyBtn.setAttribute('style', BTN_ON);
    btn('⬇ 下載 PNG', outputActions, function () {
      var dataUrl = wallpaperToDataURL(state.type, state.params, 1920, 1080);
      if (dataUrl) {
        downloadHref(dataUrl,
          'kavalan-wallpaper-' + state.type + '-' + state.params.seed + '.png');
        setStatus('已下載 1920×1080 PNG');
      } else {
        setStatus('PNG 產生失敗');
      }
    });
    btn('💾 存預設到 Pictures', outputActions, function () {
      var result = saveWallpaperPresetToVfs({
        type: state.type, params: clone(state.params)
      });
      if (result.ok) {
        renderSaved();
        setStatus('已儲存預設到 ' + result.path);
        notify('桌布預設已儲存', result.path, '🖼️');
      } else {
        setStatus('儲存失敗：' + (result.errors || []).join('；'));
      }
    });
    btn('複製參數 JSON', outputActions, function () {
      var text = JSON.stringify({
        type: state.type, params: state.params
      }, null, 2);
      if (typeof navigator !== 'undefined' && navigator.clipboard &&
          navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(function () {
          setStatus('參數 JSON 已複製到剪貼簿');
        }, function () { setStatus(text); });
      } else {
        setStatus(text);
      }
    });

    h('div', SECTION, '預設藝廊', scroll);
    var gallery = h('div',
      'display:grid;grid-template-columns:repeat(auto-fill,minmax(190px,1fr));' +
      'gap:12px;', null, scroll);
    WALLPAPER_PRESETS.forEach(function (preset) {
      var card = h('div',
        'border:1px solid rgba(128,128,128,.4);border-radius:11px;' +
        'overflow:hidden;cursor:pointer;', null, gallery);
      card.title = '載入預設「' + preset.name + '」';
      var thumb = h('canvas',
        'width:100%;aspect-ratio:16/9;display:block;', null, card);
      thumb.width = 380;
      thumb.height = 214;
      renderWallpaper(thumb, preset.type, preset.params);
      var meta = h('div',
        'display:flex;align-items:center;gap:6px;padding:8px 10px;',
        null, card);
      h('strong', 'font-size:13px;margin-right:auto;', preset.name, meta);
      h('span', 'font-size:11px;opacity:.7;',
        wallpaperTypeById(preset.type).name, meta);
      card.addEventListener('click', function () {
        state.type = preset.type;
        state.params = clone(preset.params);
        while (state.params.palette.length < 5) {
          state.params.palette.push(lighten(
            state.params.palette[state.params.palette.length - 1], 0.14));
        }
        syncControls();
        redraw();
        setStatus('已載入預設「' + preset.name + '」，按套用即可換桌布。');
        canvas.scrollIntoView({ behavior: 'smooth', block: 'center' });
      });
    });

    h('div', SECTION, '已存預設（/home/user/Pictures）', scroll);
    var savedBox = h('div', null, null, scroll);
    function renderSaved() {
      savedBox.innerHTML = '';
      var saved = listSavedWallpapers();
      if (!saved.length) {
        h('div', HINT,
          '尚無已存預設。調整好參數後按「存預設到 Pictures」。', savedBox);
        return;
      }
      var list = h('div',
        'display:grid;grid-template-columns:repeat(auto-fill,minmax(190px,1fr));' +
        'gap:12px;', null, savedBox);
      saved.forEach(function (entry) {
        var card = h('div',
          'border:1px solid rgba(128,128,128,.4);border-radius:11px;' +
          'overflow:hidden;cursor:pointer;', null, list);
        var thumb = h('canvas',
          'width:100%;aspect-ratio:16/9;display:block;', null, card);
        thumb.width = 380;
        thumb.height = 214;
        renderWallpaper(thumb, entry.type, entry.params);
        var meta = h('div', 'padding:8px 10px;', null, card);
        h('strong', 'font-size:13px;display:block;', entry.name, meta);
        h('span', 'font-size:11px;opacity:.7;',
          entry.path, meta);
        card.addEventListener('click', function () {
          state.type = entry.type;
          state.params = clone(entry.params);
          while (state.params.palette.length < 5) {
            state.params.palette.push(lighten(
              state.params.palette[state.params.palette.length - 1], 0.14));
          }
          syncControls();
          redraw();
          setStatus('已載入已存預設「' + entry.name + '」');
        });
      });
    }

    function syncControls() {
      syncTypeButtons();
      Object.keys(sliders).forEach(function (key) {
        var value = state.params[key] == null
          ? DEFAULT_WALLPAPER_PARAMS[key] : state.params[key];
        sliders[key].input.value = value;
        sliders[key].input.dispatchEvent(new Event('input'));
      });
      seedInput.value = state.params.seed;
      renderPaletteFields();
    }

    syncTypeButtons();
    renderPaletteFields();
    renderSaved();
    redraw();
    return { redraw: redraw };
  }

  /* ------------------------------------------------------------------ */
  /* Public API + registration + restore on boot                         */
  /* ------------------------------------------------------------------ */

  KOS.os2 = KOS.os2 || {};
  KOS.os2.themes = {
    /* color math */
    parseColor: parseColor,
    isValidColor: isValidColor,
    toHex: toHex,
    normalizeHex: normalizeHex,
    rgbString: rgbString,
    rgbaString: rgbaString,
    rgbToHsl: rgbToHsl,
    hslToRgb: hslToRgb,
    hslString: hslString,
    rgbToHsv: rgbToHsv,
    hsvToRgb: hsvToRgb,
    lighten: lighten,
    darken: darken,
    saturate: saturate,
    desaturate: desaturate,
    rotateHue: rotateHue,
    complement: complement,
    invert: invert,
    grayscale: grayscale,
    mix: mix,
    withAlpha: withAlpha,
    luminance: luminance,
    contrastRatio: contrastRatio,
    isDark: isDark,
    readableText: readableText,
    ensureContrast: ensureContrast,
    colorDistance: colorDistance,
    colorTemperature: colorTemperature,
    hueName: hueName,
    gradientStops: gradientStops,
    /* palettes */
    harmonies: clone(HARMONIES),
    harmonyColors: harmonyColors,
    shadeScale: shadeScale,
    generatePalette: generatePalette,
    themeFromSeed: themeFromSeed,
    /* themes */
    builtinThemes: function () { return BUILTIN_THEMES.map(cloneTheme); },
    listThemes: listThemes,
    getTheme: getTheme,
    currentTheme: currentTheme,
    applyTheme: applyTheme,
    resetTheme: resetTheme,
    validateTheme: validateTheme,
    normalizeTheme: normalizeTheme,
    contrastReport: contrastReport,
    colorKeys: COLOR_KEYS.slice(),
    colorLabels: clone(COLOR_LABELS),
    /* custom CRUD + IO */
    listCustomThemes: function () { return loadCustomThemes().map(cloneTheme); },
    createCustomTheme: createCustomTheme,
    createFromBase: createFromBase,
    updateCustomTheme: updateCustomTheme,
    duplicateTheme: duplicateTheme,
    deleteCustomTheme: deleteCustomTheme,
    exportTheme: exportTheme,
    exportAllCustomThemes: exportAllCustomThemes,
    importTheme: importTheme,
    /* appearance prefs */
    fonts: clone(FONT_STACKS),
    densities: clone(DENSITIES),
    getPrefs: getPrefs,
    setPrefs: setPrefs,
    normalizePrefs: normalizePrefs,
    themeCssVars: themeCssVars,
    buildThemeCss: buildThemeCss,
    /* schedule */
    sunTimes: sunTimes,
    getSchedule: getSchedule,
    setSchedule: setSchedule,
    addScheduleRule: addScheduleRule,
    updateScheduleRule: updateScheduleRule,
    deleteScheduleRule: deleteScheduleRule,
    evaluateSchedule: evaluateSchedule,
    applyScheduleNow: applyScheduleNow,
    startScheduleTimer: startScheduleTimer,
    stopScheduleTimer: stopScheduleTimer,
    /* wallpaper */
    wallpaperTypes: clone(WALLPAPER_TYPES),
    wallpaperPresets: function () { return clone(WALLPAPER_PRESETS); },
    wallpaperPresetById: wallpaperPresetById,
    normalizeWallpaper: normalizeWallpaper,
    normalizeWallpaperParams: normalizeWallpaperParams,
    drawWallpaper: drawWallpaper,
    renderWallpaper: renderWallpaper,
    wallpaperToDataURL: wallpaperToDataURL,
    applyWallpaper: applyWallpaper,
    currentWallpaper: currentWallpaper,
    randomWallpaper: randomWallpaper,
    wallpaperSignature: wallpaperSignature,
    saveWallpaperPresetToVfs: saveWallpaperPresetToVfs,
    listSavedWallpapers: listSavedWallpapers,
    /* rng */
    hashSeed: hashSeed,
    makeRng: makeRng,
    rngSequence: rngSequence
  };

  if (hasDom() && KOS.registerApp) {
    KOS.registerApp({
      id: 'os2-themes',
      name: '主題工作室',
      icon: '🎨',
      category: '系統',
      width: 920,
      height: 680,
      open: openThemesApp
    });
    KOS.registerApp({
      id: 'os2-wallpaper',
      name: '桌布工坊',
      icon: '🖼️',
      category: '系統',
      width: 920,
      height: 700,
      open: openWallpaperApp
    });
  }

  /* Restore the persisted theme/wallpaper/schedule on boot, but only
     when the user actually saved one — first boot keeps base look. */
  function restoreOnBoot() {
    if (!hasDom()) return;
    try {
      var savedThemeId = sGet('os2:theme', null);
      var savedWallpaper = sGet('os2:wallpaper', null);
      if (typeof savedThemeId === 'string' && getTheme(savedThemeId)) {
        applyTheme(savedThemeId, { silent: true, keepWallpaper: !!savedWallpaper });
      }
      if (savedWallpaper && typeof savedWallpaper === 'object') {
        applyWallpaper(savedWallpaper, { silent: true });
      }
      if (getSchedule().enabled) {
        applyScheduleNow();
        startScheduleTimer();
      }
    } catch (e) { /* boot must never break on a theme */ }
  }
  if (hasDom()) {
    if (document.readyState === 'loading' &&
        typeof document.addEventListener === 'function') {
      document.addEventListener('DOMContentLoaded', restoreOnBoot);
    } else {
      restoreOnBoot();
    }
  }
})();
