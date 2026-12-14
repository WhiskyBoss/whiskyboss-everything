globalThis.KOS = globalThis.KOS || {};
(function () {
  'use strict';
  var KOS = globalThis.KOS;
  KOS.engine = KOS.engine || {};
  var E = KOS.engine;

  // ============================================================
  // WhiskyBoss Engine — 渲染核心 engine-render.js
  // 相機、Canvas 渲染器、程序化精靈、地圖、視差、光照、後製、文字、小地圖、天氣
  // 純邏輯（像素資料、自動拼貼、相機數學、陰影多邊形）可在 Node vm 無頭執行；
  // 所有 DOM / Canvas 操作皆以 typeof document 守衛。
  // ============================================================

  var HAS_DOC = typeof document !== 'undefined';
  var TAU = Math.PI * 2;
  var DEG = Math.PI / 180;

  // ---------- 數學工具（優先用 KOS.engine.math，否則本地後備） ----------
  var M = (E.math && typeof E.math.clamp === 'function') ? E.math : null;
  function clamp(v, lo, hi) {
    if (M) return M.clamp(v, lo, hi);
    return v < lo ? lo : (v > hi ? hi : v);
  }
  function lerp(a, b, t) {
    if (M && M.lerp) return M.lerp(a, b, t);
    return a + (b - a) * t;
  }
  function damp(current, target, lambda, dt) {
    // 指數平滑，與幀率無關
    return lerp(current, target, 1 - Math.exp(-lambda * Math.max(0, dt)));
  }
  function sign(v) { return v > 0 ? 1 : (v < 0 ? -1 : 0); }
  function mod(n, m) { return ((n % m) + m) % m; }
  function dist2(ax, ay, bx, by) {
    var dx = bx - ax, dy = by - ay;
    return dx * dx + dy * dy;
  }
  function dist(ax, ay, bx, by) { return Math.sqrt(dist2(ax, ay, bx, by)); }
  function angleLerp(a, b, t) {
    var d = mod(b - a + Math.PI, TAU) - Math.PI;
    return a + d * t;
  }
  function angleDiff(a, b) {
    return mod(b - a + Math.PI, TAU) - Math.PI;
  }
  function smoothstep(edge0, edge1, x) {
    var t = clamp((x - edge0) / (edge1 - edge0 || 1), 0, 1);
    return t * t * (3 - 2 * t);
  }
  function easeOutCubic(t) { t = clamp(t, 0, 1); return 1 - Math.pow(1 - t, 3); }
  function easeInCubic(t) { t = clamp(t, 0, 1); return t * t * t; }
  function easeOutBack(t) {
    t = clamp(t, 0, 1);
    var c = 1.70158;
    return 1 + (c + 1) * Math.pow(t - 1, 3) + c * Math.pow(t - 1, 2);
  }
  function easeOutBounce(t) {
    t = clamp(t, 0, 1);
    var n1 = 7.5625, d1 = 2.75;
    if (t < 1 / d1) return n1 * t * t;
    if (t < 2 / d1) return n1 * (t -= 1.5 / d1) * t + 0.75;
    if (t < 2.5 / d1) return n1 * (t -= 2.25 / d1) * t + 0.9375;
    return n1 * (t -= 2.625 / d1) * t + 0.984375;
  }
  var EASINGS = {
    linear: function (t) { return clamp(t, 0, 1); },
    easeOutCubic: easeOutCubic,
    easeInCubic: easeInCubic,
    easeOutBack: easeOutBack,
    easeOutBounce: easeOutBounce,
    easeInOutQuad: function (t) {
      t = clamp(t, 0, 1);
      return t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
    },
    easeOutElastic: function (t) {
      t = clamp(t, 0, 1);
      if (t === 0 || t === 1) return t;
      return Math.pow(2, -10 * t) * Math.sin((t * 10 - 0.75) * (TAU / 3)) + 1;
    }
  };

  // ---------- 亂數：可重現的種子 RNG（mulberry32）與雜湊雜訊 ----------
  function makeRng(seed) {
    var s = (seed == null ? 123456789 : seed) >>> 0;
    if (s === 0) s = 0x9e3779b9;
    function next() {
      s = (s + 0x6d2b79f5) >>> 0;
      var t = s;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    }
    next.range = function (lo, hi) { return lo + next() * (hi - lo); };
    next.int = function (lo, hi) { return lo + Math.floor(next() * (hi - lo + 1)); };
    next.pick = function (arr) { return arr[Math.floor(next() * arr.length)]; };
    next.chance = function (p) { return next() < p; };
    next.sign = function () { return next() < 0.5 ? -1 : 1; };
    next.state = function () { return s; };
    return next;
  }
  function hash2(x, y, seed) {
    var h = (seed || 0) >>> 0;
    h = Math.imul(h ^ (x | 0), 0x27d4eb2d);
    h = Math.imul(h ^ (y | 0), 0x165667b1);
    h ^= h >>> 15;
    h = Math.imul(h, 0x85ebca6b);
    h ^= h >>> 13;
    return (h >>> 0) / 4294967296;
  }
  function valueNoise(x, y, seed) {
    var xi = Math.floor(x), yi = Math.floor(y);
    var xf = x - xi, yf = y - yi;
    var u = xf * xf * (3 - 2 * xf);
    var v = yf * yf * (3 - 2 * yf);
    var a = hash2(xi, yi, seed);
    var b = hash2(xi + 1, yi, seed);
    var c = hash2(xi, yi + 1, seed);
    var d = hash2(xi + 1, yi + 1, seed);
    return lerp(lerp(a, b, u), lerp(c, d, u), v);
  }
  function fbm(x, y, seed, octaves) {
    var sum = 0, amp = 0.5, freq = 1, norm = 0;
    var n = octaves || 4;
    for (var i = 0; i < n; i++) {
      sum += amp * valueNoise(x * freq, y * freq, (seed || 0) + i * 101);
      norm += amp;
      amp *= 0.5;
      freq *= 2.03;
    }
    return sum / norm;
  }

  // ---------- 顏色工具 ----------
  function clamp255(v) { return clamp(Math.round(v), 0, 255); }
  function rgba(r, g, b, a) {
    return { r: clamp255(r), g: clamp255(g), b: clamp255(b), a: a == null ? 255 : clamp255(a) };
  }
  function parseColor(input) {
    if (input == null) return rgba(0, 0, 0, 0);
    if (typeof input === 'object') {
      return rgba(input.r || 0, input.g || 0, input.b || 0, input.a == null ? 255 : input.a);
    }
    if (typeof input === 'number') {
      return rgba((input >> 16) & 255, (input >> 8) & 255, input & 255, 255);
    }
    var s = String(input).trim().toLowerCase();
    if (s === 'transparent') return rgba(0, 0, 0, 0);
    var named = NAMED_COLORS[s];
    if (named) return parseColor(named);
    var m = s.match(/^#([0-9a-f]{3,8})$/);
    if (m) {
      var hex = m[1];
      if (hex.length === 3) {
        return rgba(parseInt(hex[0] + hex[0], 16), parseInt(hex[1] + hex[1], 16), parseInt(hex[2] + hex[2], 16));
      }
      if (hex.length === 4) {
        return rgba(parseInt(hex[0] + hex[0], 16), parseInt(hex[1] + hex[1], 16),
          parseInt(hex[2] + hex[2], 16), parseInt(hex[3] + hex[3], 16));
      }
      if (hex.length === 6) {
        return rgba(parseInt(hex.slice(0, 2), 16), parseInt(hex.slice(2, 4), 16), parseInt(hex.slice(4, 6), 16));
      }
      if (hex.length === 8) {
        return rgba(parseInt(hex.slice(0, 2), 16), parseInt(hex.slice(2, 4), 16),
          parseInt(hex.slice(4, 6), 16), parseInt(hex.slice(6, 8), 16));
      }
    }
    m = s.match(/^rgba?\(([^)]+)\)$/);
    if (m) {
      var parts = m[1].split(',').map(function (p) { return parseFloat(p); });
      var alpha = parts.length > 3 ? parts[3] : 1;
      if (alpha <= 1) alpha = alpha * 255;
      return rgba(parts[0], parts[1], parts[2], alpha);
    }
    m = s.match(/^hsla?\(([^)]+)\)$/);
    if (m) {
      var hp = m[1].split(',').map(function (p) { return parseFloat(p); });
      var col = hslToRgb(hp[0], hp[1] / 100, hp[2] / 100);
      col.a = hp.length > 3 ? clamp255(hp[3] * 255) : 255;
      return col;
    }
    return rgba(255, 0, 255, 255); // 解析失敗顯示洋紅，方便除錯
  }
  var NAMED_COLORS = {
    black: '#000000', white: '#ffffff', red: '#ff0000', green: '#008000',
    blue: '#0000ff', yellow: '#ffff00', cyan: '#00ffff', magenta: '#ff00ff',
    orange: '#ffa500', purple: '#800080', pink: '#ffc0cb', brown: '#a52a2a',
    gray: '#808080', grey: '#808080', silver: '#c0c0c0', gold: '#ffd700',
    lime: '#00ff00', navy: '#000080', teal: '#008080', maroon: '#800000',
    olive: '#808000', aqua: '#00ffff', fuchsia: '#ff00ff', coral: '#ff7f50',
    crimson: '#dc143c', indigo: '#4b0082', ivory: '#fffff0', khaki: '#f0e68c',
    lavender: '#e6e6fa', salmon: '#fa8072', skyblue: '#87ceeb', tomato: '#ff6347',
    turquoise: '#40e0d0', violet: '#ee82ee', wheat: '#f5deb3'
  };
  function colorToCss(c, alphaOverride) {
    var col = parseColor(c);
    var a = alphaOverride == null ? col.a / 255 : clamp(alphaOverride, 0, 1);
    if (a >= 1) {
      return '#' + [col.r, col.g, col.b].map(function (v) {
        var h = v.toString(16);
        return h.length < 2 ? '0' + h : h;
      }).join('');
    }
    return 'rgba(' + col.r + ',' + col.g + ',' + col.b + ',' + a.toFixed(3) + ')';
  }
  function hslToRgb(h, s, l) {
    h = mod(h, 360) / 360;
    s = clamp(s, 0, 1); l = clamp(l, 0, 1);
    if (s === 0) { var v = clamp255(l * 255); return rgba(v, v, v); }
    var q = l < 0.5 ? l * (1 + s) : l + s - l * s;
    var p = 2 * l - q;
    function hue(t) {
      if (t < 0) t += 1;
      if (t > 1) t -= 1;
      if (t < 1 / 6) return p + (q - p) * 6 * t;
      if (t < 1 / 2) return q;
      if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
      return p;
    }
    return rgba(hue(h + 1 / 3) * 255, hue(h) * 255, hue(h - 1 / 3) * 255);
  }
  function rgbToHsl(c) {
    var col = parseColor(c);
    var r = col.r / 255, g = col.g / 255, b = col.b / 255;
    var max = Math.max(r, g, b), min = Math.min(r, g, b);
    var l = (max + min) / 2;
    if (max === min) return { h: 0, s: 0, l: l };
    var d = max - min;
    var s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    var h;
    if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) * 60;
    else if (max === g) h = ((b - r) / d + 2) * 60;
    else h = ((r - g) / d + 4) * 60;
    return { h: h, s: s, l: l };
  }
  function mixColor(a, b, t) {
    var ca = parseColor(a), cb = parseColor(b);
    t = clamp(t, 0, 1);
    return rgba(lerp(ca.r, cb.r, t), lerp(ca.g, cb.g, t), lerp(ca.b, cb.b, t), lerp(ca.a, cb.a, t));
  }
  function shadeColor(c, amount) {
    // amount -1..1：負變暗、正變亮
    var col = parseColor(c);
    if (amount >= 0) return mixColor(col, rgba(255, 255, 255, col.a), amount);
    return mixColor(col, rgba(0, 0, 0, col.a), -amount);
  }
  function adjustHsl(c, dh, ds, dl) {
    var hsl = rgbToHsl(c);
    var out = hslToRgb(hsl.h + (dh || 0), clamp(hsl.s + (ds || 0), 0, 1), clamp(hsl.l + (dl || 0), 0, 1));
    out.a = parseColor(c).a;
    return out;
  }
  function luminance(c) {
    var col = parseColor(c);
    function lin(v) {
      v = v / 255;
      return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
    }
    return 0.2126 * lin(col.r) + 0.7152 * lin(col.g) + 0.0722 * lin(col.b);
  }
  function contrastRatio(a, b) {
    var la = luminance(a), lb = luminance(b);
    var hi = Math.max(la, lb), lo = Math.min(la, lb);
    return (hi + 0.05) / (lo + 0.05);
  }
  function gradientStops(stops, t) {
    // stops: [{at:0..1, color}] 或顏色陣列（均分）
    if (!stops || !stops.length) return rgba(0, 0, 0);
    var norm = stops.map(function (s, i) {
      if (s && typeof s === 'object' && 'at' in s) return { at: s.at, color: parseColor(s.color) };
      return { at: stops.length === 1 ? 0 : i / (stops.length - 1), color: parseColor(s) };
    }).sort(function (a, b) { return a.at - b.at; });
    t = clamp(t, 0, 1);
    if (t <= norm[0].at) return norm[0].color;
    for (var i = 1; i < norm.length; i++) {
      if (t <= norm[i].at) {
        var span = norm[i].at - norm[i - 1].at || 1;
        return mixColor(norm[i - 1].color, norm[i].color, (t - norm[i - 1].at) / span);
      }
    }
    return norm[norm.length - 1].color;
  }
  function paletteRamp(base, steps) {
    // 由深到淺產生色階，適合像素美術陰影
    var out = [];
    var n = steps || 5;
    for (var i = 0; i < n; i++) {
      var t = n === 1 ? 0 : i / (n - 1);
      out.push(shadeColor(base, lerp(-0.45, 0.45, t)));
    }
    return out;
  }

  // ============================================================
  // 精靈（像素資料）— headless 可用
  // ============================================================
  function Sprite(width, height, pixels, palette) {
    this.width = Math.max(1, width | 0);
    this.height = Math.max(1, height | 0);
    this.pixels = pixels instanceof Uint8ClampedArray && pixels.length === this.width * this.height * 4
      ? pixels : new Uint8ClampedArray(this.width * this.height * 4);
    this.palette = palette || null;
    this.anchorX = 0.5;
    this.anchorY = 0.5;
    this.name = '';
    this._canvas = null;
    this._dirty = true;
  }
  Sprite.prototype.index = function (x, y) { return (y * this.width + x) * 4; };
  Sprite.prototype.inBounds = function (x, y) {
    return x >= 0 && y >= 0 && x < this.width && y < this.height;
  };
  Sprite.prototype.setPixel = function (x, y, color) {
    x |= 0; y |= 0;
    if (!this.inBounds(x, y)) return this;
    var c = parseColor(color);
    var i = this.index(x, y);
    this.pixels[i] = c.r; this.pixels[i + 1] = c.g;
    this.pixels[i + 2] = c.b; this.pixels[i + 3] = c.a;
    this._dirty = true;
    return this;
  };
  Sprite.prototype.getPixel = function (x, y) {
    x |= 0; y |= 0;
    if (!this.inBounds(x, y)) return rgba(0, 0, 0, 0);
    var i = this.index(x, y);
    return rgba(this.pixels[i], this.pixels[i + 1], this.pixels[i + 2], this.pixels[i + 3]);
  };
  Sprite.prototype.isOpaque = function (x, y, threshold) {
    return this.getPixel(x, y).a > (threshold == null ? 10 : threshold);
  };
  Sprite.prototype.clear = function (color) {
    var c = parseColor(color || 'transparent');
    for (var i = 0; i < this.pixels.length; i += 4) {
      this.pixels[i] = c.r; this.pixels[i + 1] = c.g;
      this.pixels[i + 2] = c.b; this.pixels[i + 3] = c.a;
    }
    this._dirty = true;
    return this;
  };
  Sprite.prototype.clone = function () {
    var s = new Sprite(this.width, this.height, new Uint8ClampedArray(this.pixels),
      this.palette ? this.palette.slice() : null);
    s.anchorX = this.anchorX; s.anchorY = this.anchorY; s.name = this.name;
    return s;
  };
  Sprite.prototype.fillRect = function (x, y, w, h, color) {
    var c = parseColor(color);
    var x0 = Math.max(0, Math.floor(x)), y0 = Math.max(0, Math.floor(y));
    var x1 = Math.min(this.width, Math.ceil(x + w)), y1 = Math.min(this.height, Math.ceil(y + h));
    for (var yy = y0; yy < y1; yy++) {
      for (var xx = x0; xx < x1; xx++) {
        var i = this.index(xx, yy);
        this.pixels[i] = c.r; this.pixels[i + 1] = c.g;
        this.pixels[i + 2] = c.b; this.pixels[i + 3] = c.a;
      }
    }
    this._dirty = true;
    return this;
  };
  Sprite.prototype.strokeRect = function (x, y, w, h, color, thickness) {
    var t = thickness || 1;
    this.fillRect(x, y, w, t, color);
    this.fillRect(x, y + h - t, w, t, color);
    this.fillRect(x, y, t, h, color);
    this.fillRect(x + w - t, y, t, h, color);
    return this;
  };
  Sprite.prototype.fillCircle = function (cx, cy, radius, color) {
    var c = parseColor(color);
    var r2 = radius * radius;
    var x0 = Math.floor(cx - radius), x1 = Math.ceil(cx + radius);
    var y0 = Math.floor(cy - radius), y1 = Math.ceil(cy + radius);
    for (var y = y0; y <= y1; y++) {
      for (var x = x0; x <= x1; x++) {
        if (dist2(x + 0.5, y + 0.5, cx, cy) <= r2) this.setPixel(x, y, c);
      }
    }
    return this;
  };
  Sprite.prototype.fillEllipse = function (cx, cy, rx, ry, color) {
    for (var y = Math.floor(cy - ry); y <= Math.ceil(cy + ry); y++) {
      for (var x = Math.floor(cx - rx); x <= Math.ceil(cx + rx); x++) {
        var nx = (x + 0.5 - cx) / (rx || 1);
        var ny = (y + 0.5 - cy) / (ry || 1);
        if (nx * nx + ny * ny <= 1) this.setPixel(x, y, color);
      }
    }
    return this;
  };
  Sprite.prototype.drawLine = function (x0, y0, x1, y1, color, thickness) {
    // Bresenham，thickness 以方形筆刷擴張
    x0 |= 0; y0 |= 0; x1 |= 0; y1 |= 0;
    var t = thickness || 1;
    var dx = Math.abs(x1 - x0), sx = x0 < x1 ? 1 : -1;
    var dy = -Math.abs(y1 - y0), sy = y0 < y1 ? 1 : -1;
    var err = dx + dy, guard = 0;
    while (guard++ < 100000) {
      if (t <= 1) this.setPixel(x0, y0, color);
      else this.fillRect(x0 - Math.floor(t / 2), y0 - Math.floor(t / 2), t, t, color);
      if (x0 === x1 && y0 === y1) break;
      var e2 = 2 * err;
      if (e2 >= dy) { err += dy; x0 += sx; }
      if (e2 <= dx) { err += dx; y0 += sy; }
    }
    return this;
  };
  Sprite.prototype.fillPolygon = function (points, color) {
    if (!points || points.length < 3) return this;
    var minY = Infinity, maxY = -Infinity, i;
    for (i = 0; i < points.length; i++) {
      minY = Math.min(minY, points[i].y);
      maxY = Math.max(maxY, points[i].y);
    }
    for (var y = Math.floor(minY); y <= Math.ceil(maxY); y++) {
      var nodes = [];
      for (i = 0; i < points.length; i++) {
        var a = points[i], b = points[(i + 1) % points.length];
        if ((a.y <= y + 0.5 && b.y > y + 0.5) || (b.y <= y + 0.5 && a.y > y + 0.5)) {
          nodes.push(a.x + (y + 0.5 - a.y) / (b.y - a.y) * (b.x - a.x));
        }
      }
      nodes.sort(function (p, q) { return p - q; });
      for (i = 0; i + 1 < nodes.length; i += 2) {
        this.fillRect(Math.ceil(nodes[i]), y, Math.floor(nodes[i + 1]) - Math.ceil(nodes[i]) + 1, 1, color);
      }
    }
    return this;
  };
  Sprite.prototype.floodFill = function (sx, sy, color) {
    sx |= 0; sy |= 0;
    if (!this.inBounds(sx, sy)) return this;
    var target = this.getPixel(sx, sy);
    var replacement = parseColor(color);
    if (target.r === replacement.r && target.g === replacement.g &&
        target.b === replacement.b && target.a === replacement.a) return this;
    var stack = [[sx, sy]];
    var seen = {};
    while (stack.length) {
      var cur = stack.pop();
      var x = cur[0], y = cur[1];
      var key = x + ',' + y;
      if (seen[key] || !this.inBounds(x, y)) continue;
      seen[key] = true;
      var p = this.getPixel(x, y);
      if (p.r !== target.r || p.g !== target.g || p.b !== target.b || p.a !== target.a) continue;
      this.setPixel(x, y, replacement);
      stack.push([x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]);
    }
    return this;
  };
  Sprite.prototype.blit = function (src, dx, dy, opts) {
    opts = opts || {};
    var flipX = !!opts.flipX, flipY = !!opts.flipY;
    var alpha = opts.alpha == null ? 1 : clamp(opts.alpha, 0, 1);
    for (var y = 0; y < src.height; y++) {
      for (var x = 0; x < src.width; x++) {
        var sx = flipX ? src.width - 1 - x : x;
        var sy = flipY ? src.height - 1 - y : y;
        var c = src.getPixel(sx, sy);
        if (c.a === 0) continue;
        var tx = (dx | 0) + x, ty = (dy | 0) + y;
        if (!this.inBounds(tx, ty)) continue;
        if (c.a >= 255 && alpha >= 1) {
          this.setPixel(tx, ty, c);
        } else {
          var dst = this.getPixel(tx, ty);
          var sa = (c.a / 255) * alpha;
          var da = dst.a / 255;
          var outA = sa + da * (1 - sa);
          if (outA <= 0) continue;
          this.setPixel(tx, ty, rgba(
            (c.r * sa + dst.r * da * (1 - sa)) / outA,
            (c.g * sa + dst.g * da * (1 - sa)) / outA,
            (c.b * sa + dst.b * da * (1 - sa)) / outA,
            outA * 255));
        }
      }
    }
    return this;
  };
  Sprite.prototype.flipHorizontal = function () {
    var out = new Sprite(this.width, this.height);
    for (var y = 0; y < this.height; y++) {
      for (var x = 0; x < this.width; x++) {
        out.setPixel(this.width - 1 - x, y, this.getPixel(x, y));
      }
    }
    out.anchorX = 1 - this.anchorX; out.anchorY = this.anchorY; out.name = this.name;
    return out;
  };
  Sprite.prototype.flipVertical = function () {
    var out = new Sprite(this.width, this.height);
    for (var y = 0; y < this.height; y++) {
      for (var x = 0; x < this.width; x++) {
        out.setPixel(x, this.height - 1 - y, this.getPixel(x, y));
      }
    }
    out.anchorX = this.anchorX; out.anchorY = 1 - this.anchorY; out.name = this.name;
    return out;
  };
  Sprite.prototype.rotate90 = function (clockwise) {
    var out = new Sprite(this.height, this.width);
    for (var y = 0; y < this.height; y++) {
      for (var x = 0; x < this.width; x++) {
        if (clockwise === false) out.setPixel(y, this.width - 1 - x, this.getPixel(x, y));
        else out.setPixel(this.height - 1 - y, x, this.getPixel(x, y));
      }
    }
    return out;
  };
  Sprite.prototype.tint = function (color, strength) {
    var out = this.clone();
    var t = parseColor(color);
    var s = strength == null ? 1 : clamp(strength, 0, 1);
    for (var i = 0; i < out.pixels.length; i += 4) {
      if (out.pixels[i + 3] === 0) continue;
      out.pixels[i] = clamp255(lerp(out.pixels[i], out.pixels[i] * t.r / 255, s));
      out.pixels[i + 1] = clamp255(lerp(out.pixels[i + 1], out.pixels[i + 1] * t.g / 255, s));
      out.pixels[i + 2] = clamp255(lerp(out.pixels[i + 2], out.pixels[i + 2] * t.b / 255, s));
    }
    out._dirty = true;
    return out;
  };
  Sprite.prototype.silhouette = function (color) {
    var out = this.clone();
    var c = parseColor(color || '#ffffff');
    for (var i = 0; i < out.pixels.length; i += 4) {
      if (out.pixels[i + 3] === 0) continue;
      out.pixels[i] = c.r; out.pixels[i + 1] = c.g; out.pixels[i + 2] = c.b;
    }
    out._dirty = true;
    return out;
  };
  Sprite.prototype.outline = function (color, thickness) {
    var t = thickness || 1;
    var out = new Sprite(this.width + t * 2, this.height + t * 2);
    var sil = this.silhouette(color || '#1a1a2e');
    var dirs = [[-1, 0], [1, 0], [0, -1], [0, 1], [-1, -1], [1, -1], [-1, 1], [1, 1]];
    for (var d = 1; d <= t; d++) {
      for (var i = 0; i < dirs.length; i++) {
        out.blit(sil, t + dirs[i][0] * d, t + dirs[i][1] * d);
      }
    }
    out.blit(this, t, t);
    out.anchorX = this.anchorX; out.anchorY = this.anchorY;
    return out;
  };
  Sprite.prototype.scaleNearest = function (factor) {
    var f = Math.max(1, Math.round(factor || 1));
    var out = new Sprite(this.width * f, this.height * f);
    for (var y = 0; y < out.height; y++) {
      for (var x = 0; x < out.width; x++) {
        out.setPixel(x, y, this.getPixel(Math.floor(x / f), Math.floor(y / f)));
      }
    }
    out.anchorX = this.anchorX; out.anchorY = this.anchorY;
    return out;
  };
  Sprite.prototype.resize = function (newW, newH) {
    var out = new Sprite(newW, newH);
    for (var y = 0; y < newH; y++) {
      for (var x = 0; x < newW; x++) {
        out.setPixel(x, y, this.getPixel(
          Math.floor(x / newW * this.width), Math.floor(y / newH * this.height)));
      }
    }
    return out;
  };
  Sprite.prototype.crop = function (x, y, w, h) {
    var out = new Sprite(w, h);
    for (var yy = 0; yy < h; yy++) {
      for (var xx = 0; xx < w; xx++) {
        out.setPixel(xx, yy, this.getPixel(x + xx, y + yy));
      }
    }
    return out;
  };
  Sprite.prototype.trim = function () {
    var minX = this.width, minY = this.height, maxX = -1, maxY = -1;
    for (var y = 0; y < this.height; y++) {
      for (var x = 0; x < this.width; x++) {
        if (this.isOpaque(x, y)) {
          minX = Math.min(minX, x); maxX = Math.max(maxX, x);
          minY = Math.min(minY, y); maxY = Math.max(maxY, y);
        }
      }
    }
    if (maxX < 0) return { sprite: new Sprite(1, 1), offsetX: 0, offsetY: 0 };
    return {
      sprite: this.crop(minX, minY, maxX - minX + 1, maxY - minY + 1),
      offsetX: minX, offsetY: minY
    };
  };
  Sprite.prototype.opaqueBounds = function () {
    var t = this.trim();
    return { x: t.offsetX, y: t.offsetY, width: t.sprite.width, height: t.sprite.height };
  };
  Sprite.prototype.countOpaque = function () {
    var n = 0;
    for (var i = 3; i < this.pixels.length; i += 4) if (this.pixels[i] > 10) n++;
    return n;
  };
  Sprite.prototype.extractPalette = function (maxColors) {
    var counts = {};
    for (var i = 0; i < this.pixels.length; i += 4) {
      if (this.pixels[i + 3] === 0) continue;
      var key = this.pixels[i] + ',' + this.pixels[i + 1] + ',' + this.pixels[i + 2] + ',' + this.pixels[i + 3];
      counts[key] = (counts[key] || 0) + 1;
    }
    var list = Object.keys(counts).map(function (key) {
      var p = key.split(',').map(Number);
      return { color: rgba(p[0], p[1], p[2], p[3]), count: counts[key] };
    }).sort(function (a, b) { return b.count - a.count; });
    if (maxColors) list = list.slice(0, maxColors);
    this.palette = list.map(function (e) { return e.color; });
    return list;
  };
  Sprite.prototype.applyColorGrade = function (preset) {
    var out = this.clone();
    for (var i = 0; i < out.pixels.length; i += 4) {
      if (out.pixels[i + 3] === 0) continue;
      var c = gradePixel(rgba(out.pixels[i], out.pixels[i + 1], out.pixels[i + 2], out.pixels[i + 3]), preset);
      out.pixels[i] = c.r; out.pixels[i + 1] = c.g; out.pixels[i + 2] = c.b;
    }
    out._dirty = true;
    return out;
  };
  Sprite.prototype.toCanvas = function () {
    if (!HAS_DOC) return null;
    if (this._canvas && !this._dirty) return this._canvas;
    var canvas = document.createElement('canvas');
    canvas.width = this.width;
    canvas.height = this.height;
    var ctx = canvas.getContext('2d');
    var img = ctx.createImageData(this.width, this.height);
    img.data.set(this.pixels);
    ctx.putImageData(img, 0, 0);
    this._canvas = canvas;
    this._dirty = false;
    return canvas;
  };
  Sprite.prototype.toDataURL = function () {
    var canvas = this.toCanvas();
    return canvas ? canvas.toDataURL() : null;
  };
  function spriteFromAscii(rows, paletteMap, name) {
    var height = rows.length;
    var width = 0;
    rows.forEach(function (r) { width = Math.max(width, r.length); });
    var sprite = new Sprite(width, height);
    sprite.name = name || '';
    var palette = [];
    for (var y = 0; y < height; y++) {
      for (var x = 0; x < rows[y].length; x++) {
        var ch = rows[y][x];
        if (ch === '.' || ch === ' ') continue;
        var color = paletteMap[ch];
        if (!color) continue;
        sprite.setPixel(x, y, color);
        var parsed = parseColor(color);
        var exists = palette.some(function (p) {
          return p.r === parsed.r && p.g === parsed.g && p.b === parsed.b && p.a === parsed.a;
        });
        if (!exists) palette.push(parsed);
      }
    }
    sprite.palette = palette;
    return sprite;
  }
  function sliceSpriteSheet(sheet, frameW, frameH, opts) {
    opts = opts || {};
    var margin = opts.margin || 0;
    var spacing = opts.spacing || 0;
    var cols = opts.columns || Math.floor((sheet.width - margin * 2 + spacing) / (frameW + spacing));
    var rows = opts.rows || Math.floor((sheet.height - margin * 2 + spacing) / (frameH + spacing));
    var frames = [];
    for (var r = 0; r < rows; r++) {
      for (var c = 0; c < cols; c++) {
        var x = margin + c * (frameW + spacing);
        var y = margin + r * (frameH + spacing);
        if (x + frameW > sheet.width || y + frameH > sheet.height) continue;
        var frame = sheet.crop(x, y, frameW, frameH);
        frame.name = (opts.namePrefix || 'frame') + '_' + frames.length;
        frames.push(frame);
      }
    }
    return frames;
  }
  function packSpriteSheet(sprites, columns, padding) {
    var pad = padding == null ? 1 : padding;
    var cols = columns || Math.ceil(Math.sqrt(sprites.length));
    var cellW = 0, cellH = 0;
    sprites.forEach(function (s) {
      cellW = Math.max(cellW, s.width);
      cellH = Math.max(cellH, s.height);
    });
    var rows = Math.ceil(sprites.length / cols);
    var sheet = new Sprite(cols * (cellW + pad) + pad, rows * (cellH + pad) + pad);
    var rects = [];
    sprites.forEach(function (s, i) {
      var cx = pad + (i % cols) * (cellW + pad);
      var cy = pad + Math.floor(i / cols) * (cellH + pad);
      sheet.blit(s, cx, cy);
      rects.push({ x: cx, y: cy, width: s.width, height: s.height, name: s.name || String(i) });
    });
    return { sheet: sheet, rects: rects, columns: cols, rows: rows, cellWidth: cellW, cellHeight: cellH };
  }

  // ============================================================
  // 程序化精靈產生器
  // ============================================================
  function shade3(base) {
    return {
      dark: shadeColor(base, -0.35),
      mid: parseColor(base),
      light: shadeColor(base, 0.28),
      lightest: shadeColor(base, 0.5)
    };
  }
  function genCharacter(opts) {
    opts = opts || {};
    var w = opts.width || 16, h = opts.height || 24;
    var skin = shade3(opts.skin || '#f2c79b');
    var hair = shade3(opts.hair || '#4a2f1d');
    var shirt = shade3(opts.shirt || '#3a7bd5');
    var pants = shade3(opts.pants || '#3b3b5c');
    var shoes = parseColor(opts.shoes || '#2b2118');
    var dir = opts.direction || 'down';
    var frame = opts.frame || 0; // 0 站立, 1 左腳, 2 右腳
    var hairStyle = opts.hairStyle || 'short';
    var s = new Sprite(w, h);
    s.name = 'character_' + dir + '_' + frame;
    s.anchorX = 0.5; s.anchorY = 1;
    var cx = Math.floor(w / 2);
    var legSwing = frame === 1 ? 1 : (frame === 2 ? -1 : 0);
    var bob = frame === 0 ? 0 : -1;
    // 腿與鞋
    var legY = h - 7;
    s.fillRect(cx - 4, legY, 3, 5, pants.mid);
    s.fillRect(cx + 1, legY, 3, 5, pants.dark);
    if (dir === 'left' || dir === 'right') {
      s.fillRect(cx - 2 + legSwing * 2, legY, 3, 5, pants.mid);
      s.fillRect(cx - 2 - legSwing * 2, legY, 3, 5, pants.dark);
    } else if (frame !== 0) {
      s.fillRect(cx - 4, legY + (legSwing > 0 ? -1 : 0), 3, 5, pants.mid);
      s.fillRect(cx + 1, legY + (legSwing < 0 ? -1 : 0), 3, 5, pants.dark);
    }
    s.fillRect(cx - 4, h - 2, 4, 2, shoes);
    s.fillRect(cx + 1, h - 2, 4, 2, shoes);
    if (dir === 'left') { s.fillRect(cx - 5, h - 2, 4, 2, shoes); }
    if (dir === 'right') { s.fillRect(cx + 2, h - 2, 4, 2, shoes); }
    // 身體
    var bodyY = 10 + bob;
    s.fillRect(cx - 5, bodyY, 10, 8, shirt.mid);
    s.fillRect(cx - 5, bodyY, 10, 2, shirt.light);
    s.fillRect(cx + 3, bodyY, 2, 8, shirt.dark);
    if (opts.belt !== false) s.fillRect(cx - 5, bodyY + 7, 10, 1, shadeColor(opts.pants || '#3b3b5c', -0.2));
    if (opts.emblem) s.fillRect(cx - 1, bodyY + 3, 2, 2, opts.emblem);
    // 手臂（走路時擺動）
    var armSwing = frame === 1 ? -1 : (frame === 2 ? 1 : 0);
    s.fillRect(cx - 7, bodyY + 1 + armSwing, 2, 6, shirt.dark);
    s.fillRect(cx + 5, bodyY + 1 - armSwing, 2, 6, shirt.dark);
    s.fillRect(cx - 7, bodyY + 7 + armSwing, 2, 2, skin.mid);
    s.fillRect(cx + 5, bodyY + 7 - armSwing, 2, 2, skin.mid);
    if (dir === 'left') {
      s.fillRect(cx - 6, bodyY + 1 + armSwing, 2, 6, shirt.mid);
      s.fillRect(cx - 6, bodyY + 7 + armSwing, 2, 2, skin.mid);
    }
    if (dir === 'right') {
      s.fillRect(cx + 4, bodyY + 1 - armSwing, 2, 6, shirt.mid);
      s.fillRect(cx + 4, bodyY + 7 - armSwing, 2, 2, skin.mid);
    }
    // 頭
    var headY = 1 + bob;
    s.fillRect(cx - 4, headY + 2, 8, 7, skin.mid);
    s.fillRect(cx - 4, headY + 8, 8, 1, skin.dark);
    s.fillRect(cx - 5, headY + 4, 1, 3, skin.mid);
    s.fillRect(cx + 4, headY + 4, 1, 3, skin.mid);
    // 頭髮樣式
    if (hairStyle === 'short') {
      s.fillRect(cx - 5, headY, 10, 4, hair.mid);
      s.fillRect(cx - 5, headY, 10, 1, hair.light);
      s.fillRect(cx - 5, headY + 4, 2, 2, hair.mid);
      s.fillRect(cx + 3, headY + 4, 2, 2, hair.mid);
      if (dir === 'up') s.fillRect(cx - 5, headY + 4, 10, 5, hair.dark);
    } else if (hairStyle === 'long') {
      s.fillRect(cx - 5, headY, 10, 4, hair.mid);
      s.fillRect(cx - 6, headY + 2, 2, 10, hair.dark);
      s.fillRect(cx + 4, headY + 2, 2, 10, hair.dark);
      if (dir === 'up') s.fillRect(cx - 5, headY + 4, 10, 9, hair.mid);
      s.fillRect(cx - 5, headY, 10, 1, hair.light);
    } else if (hairStyle === 'spiky') {
      var spikes = [-5, -3, -1, 1, 3];
      for (var i = 0; i < spikes.length; i++) {
        s.fillRect(cx + spikes[i], headY - 1 + (i % 2), 2, 4, hair.mid);
      }
      s.fillRect(cx - 5, headY + 2, 10, 2, hair.dark);
      if (dir === 'up') s.fillRect(cx - 5, headY + 4, 10, 5, hair.dark);
    } else if (hairStyle === 'bald') {
      s.fillRect(cx - 3, headY + 2, 3, 1, skin.light);
    } else if (hairStyle === 'hat') {
      s.fillRect(cx - 6, headY + 3, 12, 2, hair.dark);
      s.fillRect(cx - 4, headY - 1, 8, 4, hair.mid);
      s.fillRect(cx - 4, headY + 2, 8, 1, opts.hatBand || '#c0392b');
    } else if (hairStyle === 'hood') {
      s.fillRect(cx - 6, headY, 12, 10, hair.mid);
      s.fillRect(cx - 4, headY + 3, 8, 6, skin.mid);
      s.fillRect(cx - 6, headY, 12, 1, hair.light);
      if (dir === 'up') s.fillRect(cx - 6, headY, 12, 11, hair.dark);
    }
    // 臉（朝上不畫臉）
    if (dir === 'down') {
      s.setPixel(cx - 2, headY + 6, '#22222e');
      s.setPixel(cx + 2, headY + 6, '#22222e');
      s.setPixel(cx - 2, headY + 5, '#ffffff');
      s.setPixel(cx + 2, headY + 5, '#ffffff');
      s.fillRect(cx - 1, headY + 8, 2, 1, shadeColor(skin.mid, -0.25));
      if (opts.blush) {
        s.setPixel(cx - 4, headY + 7, '#f0a0a0');
        s.setPixel(cx + 3, headY + 7, '#f0a0a0');
      }
      if (opts.beard) s.fillRect(cx - 4, headY + 7, 8, 3, hair.dark);
      if (opts.glasses) {
        s.strokeRect(cx - 4, headY + 5, 3, 3, '#333333');
        s.strokeRect(cx + 1, headY + 5, 3, 3, '#333333');
      }
    } else if (dir === 'left') {
      s.setPixel(cx - 3, headY + 6, '#22222e');
      s.fillRect(cx - 5, headY + 6, 1, 2, skin.dark);
    } else if (dir === 'right') {
      s.setPixel(cx + 3, headY + 6, '#22222e');
      s.fillRect(cx + 4, headY + 6, 1, 2, skin.dark);
    }
    s.extractPalette(24);
    return s;
  }
  function genCharacterSet(opts) {
    opts = opts || {};
    var dirs = ['down', 'left', 'right', 'up'];
    var set = {};
    dirs.forEach(function (dir) {
      set[dir] = [0, 1, 2, 1].map(function (frame) {
        var o = Object.assign({}, opts, { direction: dir, frame: frame });
        return genCharacter(o);
      });
    });
    set.all = dirs.reduce(function (acc, d) { return acc.concat(set[d]); }, []);
    return set;
  }
  function genSlime(opts) {
    opts = opts || {};
    var size = opts.size || 18;
    var body = shade3(opts.color || '#4ade80');
    var frame = opts.frame || 0;
    var squash = frame === 1 ? 0.82 : (frame === 2 ? 1.08 : 1);
    var s = new Sprite(size, size);
    s.name = 'slime_' + frame;
    s.anchorX = 0.5; s.anchorY = 1;
    var cx = size / 2;
    var rx = size * 0.42 * (2 - squash) * 0.92;
    var ry = size * 0.36 * squash;
    var cy = size - ry - 1;
    s.fillEllipse(cx, cy, rx, ry, body.mid);
    s.fillEllipse(cx, cy + ry * 0.35, rx * 0.92, ry * 0.6, body.dark);
    s.fillEllipse(cx, cy - ry * 0.18, rx * 0.88, ry * 0.72, body.mid);
    s.fillEllipse(cx - rx * 0.38, cy - ry * 0.45, rx * 0.28, ry * 0.2, body.lightest);
    // 眼睛與嘴
    var eyeY = Math.round(cy - ry * 0.1);
    s.fillRect(Math.round(cx - rx * 0.42), eyeY, 2, 3, '#1c2b1c');
    s.fillRect(Math.round(cx + rx * 0.42) - 1, eyeY, 2, 3, '#1c2b1c');
    s.setPixel(Math.round(cx - rx * 0.42), eyeY, '#ffffff');
    s.setPixel(Math.round(cx + rx * 0.42) - 1, eyeY, '#ffffff');
    if (opts.angry) {
      s.drawLine(Math.round(cx - rx * 0.55), eyeY - 2, Math.round(cx - rx * 0.2), eyeY, '#1c2b1c');
      s.drawLine(Math.round(cx + rx * 0.55), eyeY - 2, Math.round(cx + rx * 0.2), eyeY, '#1c2b1c');
      s.fillRect(Math.round(cx - 2), eyeY + 4, 4, 1, '#1c2b1c');
    } else {
      s.setPixel(Math.round(cx - 1), eyeY + 4, '#1c2b1c');
      s.setPixel(Math.round(cx), eyeY + 5, '#1c2b1c');
      s.setPixel(Math.round(cx + 1), eyeY + 4, '#1c2b1c');
    }
    if (opts.crown) {
      var gold = shade3('#f5c542');
      s.fillRect(Math.round(cx - 4), Math.round(cy - ry - 3), 8, 3, gold.mid);
      s.fillRect(Math.round(cx - 4), Math.round(cy - ry - 5), 2, 2, gold.light);
      s.fillRect(Math.round(cx - 1), Math.round(cy - ry - 6), 2, 3, gold.light);
      s.fillRect(Math.round(cx + 2), Math.round(cy - ry - 5), 2, 2, gold.light);
      s.setPixel(Math.round(cx), Math.round(cy - ry - 2), '#e63946');
    }
    s.extractPalette(16);
    return s;
  }
  function genMonster(kind, opts) {
    opts = opts || {};
    kind = kind || 'slime';
    if (kind === 'slime') return genSlime(opts);
    var size = opts.size || 24;
    var s = new Sprite(size, size);
    s.anchorX = 0.5; s.anchorY = 1;
    s.name = 'monster_' + kind;
    var cx = size / 2;
    var rng = makeRng(opts.seed || 42);
    if (kind === 'bat') {
      var body = shade3(opts.color || '#6d5ba8');
      var flap = opts.frame === 1 ? -3 : 2;
      s.fillPolygon([{ x: cx - 3, y: 10 }, { x: 1, y: 6 + flap }, { x: 4, y: 13 + flap },
        { x: 7, y: 10 + flap }, { x: cx - 3, y: 15 }], body.dark);
      s.fillPolygon([{ x: cx + 3, y: 10 }, { x: size - 1, y: 6 + flap }, { x: size - 4, y: 13 + flap },
        { x: size - 7, y: 10 + flap }, { x: cx + 3, y: 15 }], body.dark);
      s.fillEllipse(cx, 13, 5, 6, body.mid);
      s.fillPolygon([{ x: cx - 4, y: 8 }, { x: cx - 3, y: 3 }, { x: cx - 1, y: 8 }], body.mid);
      s.fillPolygon([{ x: cx + 4, y: 8 }, { x: cx + 3, y: 3 }, { x: cx + 1, y: 8 }], body.mid);
      s.setPixel(Math.round(cx - 2), 12, '#ffd166');
      s.setPixel(Math.round(cx + 2), 12, '#ffd166');
      s.setPixel(Math.round(cx - 1), 15, '#ffffff');
      s.setPixel(Math.round(cx + 1), 15, '#ffffff');
    } else if (kind === 'skeleton') {
      var bone = shade3(opts.color || '#e8e4d8');
      s.fillRect(cx - 5, 2, 10, 9, bone.mid);
      s.fillRect(cx - 5, 2, 10, 2, bone.light);
      s.fillRect(cx - 4, 6, 3, 3, '#1a1a22');
      s.fillRect(cx + 1, 6, 3, 3, '#1a1a22');
      s.setPixel(Math.round(cx - 3), 7, '#ff4444');
      s.setPixel(Math.round(cx + 2), 7, '#ff4444');
      s.fillRect(cx - 1, 9, 2, 2, '#1a1a22');
      for (var i = 0; i < 4; i++) s.fillRect(cx - 4 + i * 2, 11, 1, 2, bone.dark);
      s.fillRect(cx - 1, 13, 2, 6, bone.mid);
      for (i = 0; i < 3; i++) s.fillRect(cx - 5, 14 + i * 2, 10, 1, bone.light);
      s.drawLine(cx - 5, 14, cx - 9, 19, bone.mid, 2);
      s.drawLine(cx + 5, 14, cx + 9, 19, bone.mid, 2);
      s.drawLine(cx - 2, 19, cx - 4, size - 1, bone.mid, 2);
      s.drawLine(cx + 2, 19, cx + 4, size - 1, bone.mid, 2);
    } else if (kind === 'goblin') {
      var skin = shade3(opts.color || '#6aa84f');
      s.fillPolygon([{ x: cx - 5, y: 7 }, { x: 1, y: 4 }, { x: cx - 5, y: 11 }], skin.dark);
      s.fillPolygon([{ x: cx + 5, y: 7 }, { x: size - 1, y: 4 }, { x: cx + 5, y: 11 }], skin.dark);
      s.fillEllipse(cx, 9, 6, 6, skin.mid);
      s.setPixel(Math.round(cx - 3), 9, '#1a1a22');
      s.setPixel(Math.round(cx + 3), 9, '#1a1a22');
      s.fillRect(cx - 3, 12, 6, 1, shadeColor(skin.mid, -0.4));
      s.setPixel(Math.round(cx - 2), 13, '#ffffff');
      s.setPixel(Math.round(cx + 2), 13, '#ffffff');
      s.fillRect(cx - 5, 15, 10, 6, shade3(opts.cloth || '#8a5a33').mid);
      s.fillRect(cx - 5, 20, 10, 1, '#4a3220');
      s.fillRect(cx - 4, 21, 3, 3, skin.dark);
      s.fillRect(cx + 1, 21, 3, 3, skin.dark);
      if (opts.weapon !== false) {
        s.drawLine(cx + 7, 18, cx + 10, 10, '#c0c8d0', 2);
        s.drawLine(cx + 6, 19, cx + 8, 17, '#6b4423', 2);
      }
    } else if (kind === 'spider') {
      var dark = shade3(opts.color || '#3a3040');
      for (var leg = 0; leg < 4; leg++) {
        var ly = 9 + leg * 3;
        s.drawLine(cx - 4, ly, 2, ly - 4 + leg * 2, dark.dark, 1);
        s.drawLine(2, ly - 4 + leg * 2, 1, ly + 4, dark.dark, 1);
        s.drawLine(cx + 4, ly, size - 2, ly - 4 + leg * 2, dark.dark, 1);
        s.drawLine(size - 2, ly - 4 + leg * 2, size - 1, ly + 4, dark.dark, 1);
      }
      s.fillEllipse(cx, 15, 6, 7, dark.mid);
      s.fillEllipse(cx, 9, 4, 4, dark.dark);
      s.setPixel(Math.round(cx - 2), 9, '#ff3355');
      s.setPixel(Math.round(cx + 2), 9, '#ff3355');
      s.setPixel(Math.round(cx - 1), 7, '#ff3355');
      s.setPixel(Math.round(cx + 1), 7, '#ff3355');
      s.fillEllipse(cx, 16, 3, 4, shadeColor(dark.mid, 0.2));
    } else if (kind === 'mushroom') {
      var cap = shade3(opts.color || '#d64545');
      var stem = shade3('#efe3c8');
      s.fillRect(cx - 4, 13, 8, 9, stem.mid);
      s.fillRect(cx + 2, 13, 2, 9, stem.dark);
      s.fillEllipse(cx, 11, 10, 7, cap.mid);
      s.fillRect(cx - 10, 11, 20, 2, cap.dark);
      var spots = [[-6, 7], [0, 5], [6, 8], [-3, 10], [4, 11]];
      spots.forEach(function (p) { s.fillCircle(cx + p[0], p[1], 1.6, '#fff5e6'); });
      s.setPixel(Math.round(cx - 2), 16, '#2b2118');
      s.setPixel(Math.round(cx + 2), 16, '#2b2118');
      s.fillRect(cx - 4, size - 2, 3, 2, stem.dark);
      s.fillRect(cx + 1, size - 2, 3, 2, stem.dark);
    } else if (kind === 'ghost') {
      var ghost = parseColor(opts.color || '#dfe9ff');
      ghost.a = 215;
      var wave = opts.frame || 0;
      s.fillEllipse(cx, 10, 8, 9, ghost);
      s.fillRect(cx - 8, 10, 16, 9, ghost);
      for (var wx = 0; wx < 4; wx++) {
        var wy = 19 + ((wx + wave) % 2) * 2;
        s.fillPolygon([{ x: cx - 8 + wx * 4, y: 19 }, { x: cx - 4 + wx * 4, y: 19 },
          { x: cx - 6 + wx * 4, y: wy + 3 }], ghost);
      }
      s.fillEllipse(cx - 3, 10, 1.6, 2.4, '#26304d');
      s.fillEllipse(cx + 3, 10, 1.6, 2.4, '#26304d');
      s.fillEllipse(cx, 14, 1.6, 2, '#26304d');
      s.setPixel(Math.round(cx - 6), 13, '#f4a9c0');
      s.setPixel(Math.round(cx + 6), 13, '#f4a9c0');
    } else if (kind === 'dragon') {
      var scale = shade3(opts.color || '#c0392b');
      var belly = shade3('#f2d492');
      s.fillPolygon([{ x: cx, y: 12 }, { x: 2, y: 4 }, { x: 5, y: 13 }, { x: 9, y: 9 }, { x: cx - 2, y: 16 }], scale.dark);
      s.fillPolygon([{ x: cx, y: 12 }, { x: size - 2, y: 4 }, { x: size - 5, y: 13 }, { x: size - 9, y: 9 }, { x: cx + 2, y: 16 }], scale.dark);
      s.fillEllipse(cx, 16, 6, 7, scale.mid);
      s.fillEllipse(cx, 18, 3.5, 5, belly.mid);
      s.fillEllipse(cx, 8, 5, 5, scale.mid);
      s.fillPolygon([{ x: cx - 4, y: 5 }, { x: cx - 6, y: 1 }, { x: cx - 2, y: 4 }], belly.light);
      s.fillPolygon([{ x: cx + 4, y: 5 }, { x: cx + 6, y: 1 }, { x: cx + 2, y: 4 }], belly.light);
      s.setPixel(Math.round(cx - 2), 8, '#ffd166');
      s.setPixel(Math.round(cx + 2), 8, '#ffd166');
      s.fillRect(cx - 2, 11, 4, 1, scale.dark);
      s.setPixel(Math.round(cx - 1), 12, '#ffffff');
      s.setPixel(Math.round(cx + 1), 12, '#ffffff');
      if (opts.fire) {
        s.fillPolygon([{ x: cx - 2, y: 13 }, { x: cx + 2, y: 13 }, { x: cx, y: 20 }], '#ff7b2f');
        s.fillPolygon([{ x: cx - 1, y: 13 }, { x: cx + 1, y: 13 }, { x: cx, y: 17 }], '#ffd166');
      }
      s.drawLine(cx + 5, 20, size - 2, size - 2, scale.dark, 3);
    } else if (kind === 'knight') {
      var armor = shade3(opts.color || '#9aa7b8');
      var plume = shade3(opts.plume || '#c0392b');
      s.fillRect(cx - 2, 0, 4, 4, plume.mid);
      s.fillRect(cx - 5, 3, 10, 9, armor.mid);
      s.fillRect(cx - 5, 3, 10, 2, armor.light);
      s.fillRect(cx - 4, 7, 8, 2, '#1c2430');
      s.fillRect(cx - 1, 9, 2, 3, armor.dark);
      s.fillRect(cx - 6, 12, 12, 8, armor.mid);
      s.fillRect(cx - 6, 12, 12, 2, armor.light);
      s.fillRect(cx - 1, 13, 2, 6, plume.dark);
      s.fillRect(cx - 9, 12, 3, 9, armor.dark);
      s.fillRect(cx - 9, 14, 3, 2, plume.mid);
      s.drawLine(cx + 7, 16, cx + 11, 6, '#dfe7ef', 2);
      s.fillRect(cx - 5, 20, 4, 4, armor.dark);
      s.fillRect(cx + 1, 20, 4, 4, armor.dark);
    } else if (kind === 'slimeKing') {
      return genSlime(Object.assign({}, opts, { crown: true, size: size }));
    } else {
      // 未知種類：以種子產生抽象怪獸（眼睛數量/角/顏色隨機但可重現）
      var hue = rng.range(0, 360);
      var blob = shade3(hslToRgb(hue, 0.55, 0.5));
      s.fillEllipse(cx, 14, 8, 9, blob.mid);
      s.fillEllipse(cx - 3, 9, 3, 2, blob.light);
      var eyes = rng.int(1, 3);
      for (var e = 0; e < eyes; e++) {
        var ex = cx + (e - (eyes - 1) / 2) * 5;
        s.fillCircle(ex, 12, 2.2, '#ffffff');
        s.fillCircle(ex, 12, 1.1, '#1a1a22');
      }
      if (rng.chance(0.6)) {
        s.fillPolygon([{ x: cx - 6, y: 7 }, { x: cx - 8, y: 2 }, { x: cx - 3, y: 6 }], blob.dark);
        s.fillPolygon([{ x: cx + 6, y: 7 }, { x: cx + 8, y: 2 }, { x: cx + 3, y: 6 }], blob.dark);
      }
      s.fillRect(cx - 3, 17, 6, 1, blob.dark);
      for (e = 0; e < 3; e++) s.setPixel(Math.round(cx - 2 + e * 2), 18, '#ffffff');
    }
    s.extractPalette(20);
    return s;
  }
  var MONSTER_KINDS = ['slime', 'bat', 'skeleton', 'goblin', 'spider', 'mushroom', 'ghost', 'dragon', 'knight', 'slimeKing'];

  function genTree(opts) {
    opts = opts || {};
    var w = opts.width || 32, h = opts.height || 40;
    var kind = opts.kind || 'oak';
    var rng = makeRng(opts.seed || 7);
    var s = new Sprite(w, h);
    s.name = 'tree_' + kind;
    s.anchorX = 0.5; s.anchorY = 1;
    var cx = w / 2;
    var trunk = shade3(opts.trunk || '#6b4423');
    if (kind === 'pine') {
      var pine = shade3(opts.leaf || '#2e6b3e');
      s.fillRect(cx - 2, h - 8, 4, 8, trunk.mid);
      s.fillRect(cx + 1, h - 8, 1, 8, trunk.dark);
      var tiers = 4;
      for (var i = 0; i < tiers; i++) {
        var ty = 4 + i * Math.floor((h - 14) / tiers);
        var tw = 6 + i * 4;
        s.fillPolygon([{ x: cx, y: ty }, { x: cx - tw, y: ty + 11 }, { x: cx + tw, y: ty + 11 }], i % 2 ? pine.mid : pine.dark);
        s.fillPolygon([{ x: cx, y: ty }, { x: cx - tw * 0.4, y: ty + 11 }, { x: cx + tw * 0.2, y: ty + 11 }], pine.light);
      }
      if (opts.snow) {
        for (i = 0; i < 14; i++) s.setPixel(rng.int(4, w - 5), rng.int(4, h - 12), '#ffffff');
      }
    } else if (kind === 'palm') {
      var palm = shade3(opts.leaf || '#3da35d');
      for (var y = 0; y < h - 12; y++) {
        var bend = Math.floor(Math.sin(y / (h - 12) * 1.2) * 5);
        s.fillRect(cx - 2 + bend, h - 1 - y, 4, 1, y % 4 === 0 ? trunk.dark : trunk.mid);
      }
      var topX = cx + Math.floor(Math.sin(1.2) * 5);
      var topY = 10;
      for (var f = 0; f < 7; f++) {
        var ang = -Math.PI * 0.95 + f * (Math.PI * 0.95 / 6);
        for (var d = 0; d < 13; d++) {
          var fx = topX + Math.cos(ang) * d;
          var fy = topY + Math.sin(ang) * d * 0.55 + d * d * 0.045;
          s.fillRect(Math.round(fx), Math.round(fy), 2, 2, d % 3 ? palm.mid : palm.dark);
        }
      }
      s.fillCircle(topX - 2, topY + 2, 2.4, '#8a5a33');
      s.fillCircle(topX + 2, topY + 3, 2.4, '#75502e');
    } else if (kind === 'dead') {
      s.fillRect(cx - 2, h - 18, 4, 18, shade3('#7a7268').mid);
      var branches = [[-1, -14, -10, -24], [1, -16, 9, -27], [-1, -10, -12, -16], [1, -12, 12, -18], [0, -18, 2, -30]];
      branches.forEach(function (b) {
        s.drawLine(cx + b[0], h + b[1], cx + b[2], h + b[3], '#5d564d', 2);
        s.drawLine(cx + b[2], h + b[3], cx + b[2] + sign(b[2]) * 4, h + b[3] - 5, '#5d564d', 1);
      });
    } else if (kind === 'sakura' || kind === 'oak' || kind === 'autumn') {
      var leafColor = opts.leaf || (kind === 'sakura' ? '#f2a7c3' : (kind === 'autumn' ? '#e07a2f' : '#3f8f4f'));
      var leaf = shade3(leafColor);
      s.fillRect(cx - 3, h - 14, 6, 14, trunk.mid);
      s.fillRect(cx + 1, h - 14, 2, 14, trunk.dark);
      s.drawLine(cx, h - 12, cx - 8, h - 20, trunk.mid, 3);
      s.drawLine(cx, h - 13, cx + 8, h - 21, trunk.mid, 3);
      s.fillRect(cx - 5, h - 2, 3, 2, trunk.dark);
      s.fillRect(cx + 2, h - 2, 3, 2, trunk.dark);
      var blobs = [[0, 12, 13], [-9, 16, 9], [9, 16, 9], [-5, 8, 9], [6, 8, 9], [0, 18, 11]];
      blobs.forEach(function (b, idx) {
        s.fillCircle(cx + b[0], b[1], b[2], idx % 2 ? leaf.mid : leaf.dark);
      });
      blobs.forEach(function (b) {
        s.fillCircle(cx + b[0] - 3, b[1] - 3, b[2] * 0.55, leaf.light);
      });
      for (var n = 0; n < 60; n++) {
        var lx = rng.int(2, w - 3), ly = rng.int(2, 24);
        if (s.isOpaque(lx, ly)) s.setPixel(lx, ly, rng.chance(0.5) ? leaf.lightest : leaf.dark);
      }
      if (opts.fruit) {
        for (n = 0; n < 10; n++) {
          var fx2 = rng.int(4, w - 5), fy2 = rng.int(6, 24);
          if (s.isOpaque(fx2, fy2)) s.fillCircle(fx2, fy2, 1.6, opts.fruit);
        }
      }
    } else if (kind === 'bamboo') {
      var bamboo = shade3(opts.leaf || '#5da85f');
      [-8, -3, 3, 8].forEach(function (off, idx) {
        var bx = cx + off;
        var top = 2 + (idx % 2) * 5;
        s.fillRect(bx - 1, top, 3, h - top, bamboo.mid);
        s.fillRect(bx + 1, top, 1, h - top, bamboo.dark);
        for (var seg = top + 7; seg < h; seg += 8) s.fillRect(bx - 1, seg, 3, 1, bamboo.dark);
        for (var lf = 0; lf < 5; lf++) {
          var ly2 = top + 3 + lf * 6;
          s.drawLine(bx, ly2, bx - 6, ly2 - 3, bamboo.light, 1);
          s.drawLine(bx, ly2 + 2, bx + 6, ly2 - 1, bamboo.light, 1);
        }
      });
    }
    s.extractPalette(20);
    return s;
  }
  function genRock(opts) {
    opts = opts || {};
    var w = opts.width || 24, h = opts.height || 18;
    var rng = makeRng(opts.seed || 11);
    var rock = shade3(opts.color || '#8d9299');
    var s = new Sprite(w, h);
    s.name = 'rock';
    s.anchorX = 0.5; s.anchorY = 1;
    var points = [];
    var n = 8;
    for (var i = 0; i < n; i++) {
      var ang = (i / n) * TAU;
      var rr = 0.72 + rng.range(0, 0.28);
      points.push({
        x: w / 2 + Math.cos(ang) * (w / 2 - 1) * rr,
        y: h / 2 + 2 + Math.sin(ang) * (h / 2 - 2) * rr
      });
    }
    s.fillPolygon(points, rock.mid);
    // 切面陰影
    s.fillPolygon([points[0], points[1], points[2], { x: w / 2, y: h / 2 }], rock.dark);
    s.fillPolygon([points[5], points[6], points[7], { x: w / 2, y: h / 2 }], rock.light);
    for (i = 0; i < 26; i++) {
      var x = rng.int(1, w - 2), y = rng.int(1, h - 2);
      if (s.isOpaque(x, y)) s.setPixel(x, y, rng.chance(0.5) ? rock.lightest : rock.dark);
    }
    if (opts.moss) {
      for (i = 0; i < 16; i++) {
        var mx = rng.int(2, w - 3), my = rng.int(1, Math.floor(h / 2));
        if (s.isOpaque(mx, my)) s.fillRect(mx, my, 2, 1, '#4f8f4a');
      }
    }
    if (opts.crystal) {
      var cry = shade3(opts.crystal);
      s.fillPolygon([{ x: w * 0.62, y: h * 0.55 }, { x: w * 0.72, y: h * 0.12 }, { x: w * 0.82, y: h * 0.55 }], cry.mid);
      s.fillPolygon([{ x: w * 0.72, y: h * 0.12 }, { x: w * 0.82, y: h * 0.55 }, { x: w * 0.72, y: h * 0.55 }], cry.light);
      s.fillPolygon([{ x: w * 0.5, y: h * 0.6 }, { x: w * 0.58, y: h * 0.3 }, { x: w * 0.66, y: h * 0.6 }], cry.dark);
    }
    s.extractPalette(16);
    return s;
  }
  function genHouse(opts) {
    opts = opts || {};
    var w = opts.width || 64, h = opts.height || 56;
    var wall = shade3(opts.wall || '#e8d8b8');
    var roof = shade3(opts.roof || '#b04a3a');
    var wood = shade3(opts.wood || '#7a5230');
    var s = new Sprite(w, h);
    s.name = 'house';
    s.anchorX = 0.5; s.anchorY = 1;
    var wallY = Math.floor(h * 0.42);
    // 牆面與磚紋噪點
    s.fillRect(6, wallY, w - 12, h - wallY - 2, wall.mid);
    s.fillRect(w - 12, wallY, 6, h - wallY - 2, wall.dark);
    var rng = makeRng(opts.seed || 3);
    for (var i = 0; i < 40; i++) {
      s.setPixel(rng.int(7, w - 8), rng.int(wallY + 1, h - 4), wall.light);
    }
    // 木樑
    s.fillRect(6, wallY, w - 12, 3, wood.mid);
    s.fillRect(6, wallY, 3, h - wallY - 2, wood.mid);
    s.fillRect(w - 9, wallY, 3, h - wallY - 2, wood.mid);
    // 屋頂
    s.fillPolygon([{ x: 0, y: wallY + 2 }, { x: w / 2, y: 2 }, { x: w, y: wallY + 2 }], roof.mid);
    s.fillPolygon([{ x: w / 2, y: 2 }, { x: w, y: wallY + 2 }, { x: w / 2, y: wallY + 2 }], roof.dark);
    for (var row = 0; row < 4; row++) {
      var ry = 8 + row * Math.floor(wallY / 4);
      var inset = Math.floor((wallY - ry) * 0.9);
      s.fillRect(inset, ry, w - inset * 2, 1, roof.dark);
    }
    s.fillRect(w / 2 - 2, 0, 4, 5, roof.light);
    // 煙囪
    if (opts.chimney !== false) {
      s.fillRect(w - 18, 6, 7, 14, shade3('#9a6a5a').mid);
      s.fillRect(w - 19, 4, 9, 3, shade3('#9a6a5a').dark);
    }
    // 門
    var doorW = 12, doorH = Math.floor((h - wallY) * 0.72);
    var doorX = Math.floor(w / 2 - doorW / 2);
    s.fillRect(doorX - 1, h - doorH - 3, doorW + 2, doorH + 1, wood.dark);
    s.fillRect(doorX, h - doorH - 2, doorW, doorH, wood.mid);
    for (i = 1; i < 3; i++) s.fillRect(doorX + i * 4, h - doorH - 2, 1, doorH, wood.dark);
    s.fillCircle(doorX + doorW - 3, h - Math.floor(doorH / 2) - 2, 1.4, '#f5c542');
    s.fillRect(doorX - 3, h - 2, doorW + 6, 2, shade3('#a8a29a').mid);
    // 窗（夜晚亮燈）
    var winColor = opts.lit ? '#ffd97a' : '#9fd4e8';
    [12, w - 24].forEach(function (wx) {
      s.fillRect(wx - 1, wallY + 8, 13, 13, wood.dark);
      s.fillRect(wx, wallY + 9, 11, 11, winColor);
      s.fillRect(wx + 5, wallY + 9, 1, 11, wood.mid);
      s.fillRect(wx, wallY + 14, 11, 1, wood.mid);
      s.fillRect(wx + 1, wallY + 10, 3, 3, '#ffffff');
      if (opts.flowerBox) {
        s.fillRect(wx - 1, wallY + 21, 13, 3, wood.mid);
        for (var f = 0; f < 5; f++) s.setPixel(wx + 1 + f * 2, wallY + 20, ['#e63946', '#f5c542', '#f2a7c3'][f % 3]);
      }
    });
    // 招牌
    if (opts.sign) {
      s.fillRect(doorX + doorW + 4, wallY + 6, 10, 7, wood.light);
      s.strokeRect(doorX + doorW + 4, wallY + 6, 10, 7, wood.dark);
      s.setPixel(doorX + doorW + 8, wallY + 9, '#c0392b');
    }
    s.extractPalette(24);
    return s;
  }
  function genItemIcon(kind, opts) {
    opts = opts || {};
    var size = opts.size || 20;
    var s = new Sprite(size, size);
    s.name = 'item_' + kind;
    s.anchorX = 0.5; s.anchorY = 0.5;
    var cx = size / 2;
    var rng = makeRng(opts.seed || 5);
    switch (kind) {
      case 'sword': {
        var blade = shade3(opts.color || '#cfd8e3');
        s.drawLine(4, size - 5, size - 5, 4, blade.mid, 3);
        s.drawLine(5, size - 6, size - 5, 5, blade.light, 1);
        s.fillPolygon([{ x: size - 6, y: 2 }, { x: size - 2, y: 2 }, { x: size - 2, y: 6 }], blade.light);
        s.drawLine(3, size - 8, 8, size - 3, '#c9a227', 2);
        s.drawLine(3, size - 3, 6, size - 6, '#6b4423', 3);
        s.fillCircle(3, size - 3, 1.8, '#c9a227');
        break;
      }
      case 'axe': {
        s.drawLine(6, size - 3, size - 7, 4, '#7a5230', 3);
        s.fillPolygon([{ x: size - 10, y: 2 }, { x: size - 2, y: 4 }, { x: size - 3, y: 11 }, { x: size - 10, y: 9 }], shade3('#b8c2cc').mid);
        s.drawLine(size - 3, 4, size - 4, 11, '#eef3f8', 1);
        break;
      }
      case 'bow': {
        for (var i = 0; i <= 20; i++) {
          var t = i / 20;
          var bx = 5 + Math.sin(t * Math.PI) * 6;
          var by = 2 + t * (size - 4);
          s.fillRect(Math.round(bx), Math.round(by), 2, 2, '#8a5a33');
        }
        s.drawLine(5, 2, 5, size - 2, '#e8e4d8', 1);
        s.drawLine(4, cx, size - 3, cx, '#a8743c', 1);
        s.fillPolygon([{ x: size - 3, y: cx }, { x: size - 7, y: cx - 2 }, { x: size - 7, y: cx + 2 }], '#cfd8e3');
        break;
      }
      case 'shield': {
        var shieldC = shade3(opts.color || '#3a7bd5');
        s.fillPolygon([{ x: 4, y: 3 }, { x: size - 4, y: 3 }, { x: size - 4, y: 10 },
          { x: cx, y: size - 2 }, { x: 4, y: 10 }], shieldC.mid);
        s.fillPolygon([{ x: cx, y: 3 }, { x: size - 4, y: 3 }, { x: size - 4, y: 10 }, { x: cx, y: size - 2 }], shieldC.dark);
        s.strokeRect(4, 3, size - 8, 8, '#d8dee6');
        s.fillRect(cx - 1, 5, 2, 9, '#f5c542');
        s.fillRect(cx - 4, 8, 8, 2, '#f5c542');
        break;
      }
      case 'potion': case 'elixir': {
        var liquid = shade3(opts.color || (kind === 'elixir' ? '#9b5de5' : '#e63946'));
        s.fillRect(cx - 2, 2, 4, 3, '#c9a06a');
        s.fillRect(cx - 2, 5, 4, 3, '#d8e6ea');
        s.fillEllipse(cx, size - 7, 6, 6, '#d8e6ea');
        s.fillEllipse(cx, size - 6, 5, 5, liquid.mid);
        s.fillEllipse(cx - 2, size - 9, 2, 2.6, liquid.light);
        s.fillCircle(cx + 2, size - 5, 1.2, liquid.lightest);
        s.fillCircle(cx - 1, size - 4, 0.9, liquid.lightest);
        break;
      }
      case 'gem': {
        var gem = shade3(opts.color || '#2ec4b6');
        s.fillPolygon([{ x: 5, y: 6 }, { x: size - 5, y: 6 }, { x: cx, y: size - 3 }], gem.mid);
        s.fillPolygon([{ x: 5, y: 6 }, { x: cx, y: 6 }, { x: cx, y: size - 3 }], gem.light);
        s.fillPolygon([{ x: 7, y: 3 }, { x: size - 7, y: 3 }, { x: size - 5, y: 6 }, { x: 5, y: 6 }], gem.lightest);
        s.drawLine(5, 6, size - 5, 6, gem.dark, 1);
        s.setPixel(8, 5, '#ffffff');
        break;
      }
      case 'key': {
        var gold = shade3(opts.color || '#f5c542');
        s.fillCircle(6, 6, 4, gold.mid);
        s.fillCircle(6, 6, 2, 'transparent');
        // 上面透明圓會被 setPixel 寫入 alpha 0，達成鑰匙圈孔
        s.drawLine(9, 9, size - 3, size - 3, gold.mid, 3);
        s.fillRect(size - 6, size - 4, 2, 4, gold.dark);
        s.fillRect(size - 3, size - 7, 2, 4, gold.dark);
        break;
      }
      case 'coin': {
        var coin = shade3(opts.color || '#f5c542');
        s.fillCircle(cx, cx, size * 0.4, coin.dark);
        s.fillCircle(cx, cx, size * 0.36, coin.mid);
        s.fillCircle(cx, cx, size * 0.27, coin.light);
        s.fillRect(cx - 1, cx - 4, 2, 8, coin.dark);
        s.setPixel(Math.round(cx - 3), Math.round(cx - 3), '#fff7d6');
        break;
      }
      case 'heart': {
        var heart = shade3(opts.color || '#e63946');
        s.fillCircle(cx - 3.5, 7, 4, heart.mid);
        s.fillCircle(cx + 3.5, 7, 4, heart.mid);
        s.fillPolygon([{ x: 3, y: 8 }, { x: size - 3, y: 8 }, { x: cx, y: size - 2 }], heart.mid);
        s.fillCircle(cx - 4, 6, 1.6, heart.lightest);
        break;
      }
      case 'star': {
        var star = shade3(opts.color || '#ffd166');
        var pts = [];
        for (var k = 0; k < 10; k++) {
          var ang = -Math.PI / 2 + k * Math.PI / 5;
          var rr = k % 2 === 0 ? size * 0.44 : size * 0.19;
          pts.push({ x: cx + Math.cos(ang) * rr, y: cx + Math.sin(ang) * rr });
        }
        s.fillPolygon(pts, star.mid);
        s.fillCircle(cx - 2, cx - 2, 1.4, star.lightest);
        break;
      }
      case 'scroll': {
        s.fillRect(5, 4, size - 10, size - 8, '#f2e3c2');
        s.fillRect(4, 3, size - 8, 3, '#d9c08f');
        s.fillRect(4, size - 6, size - 8, 3, '#d9c08f');
        for (var line = 0; line < 4; line++) {
          s.fillRect(7, 8 + line * 3, size - 14 - (line % 2) * 3, 1, '#8a7a5a');
        }
        s.fillCircle(size - 7, size - 8, 2.2, '#c0392b');
        break;
      }
      case 'book': {
        var cover = shade3(opts.color || '#7a3b2e');
        s.fillRect(4, 3, size - 8, size - 6, cover.mid);
        s.fillRect(6, 4, size - 10, size - 8, '#f6ecd4');
        s.fillRect(cx - 1, 4, 2, size - 8, cover.dark);
        s.fillRect(4, 3, 2, size - 6, cover.dark);
        s.fillRect(cx - 4, 7, 8, 1, '#b8a67e');
        s.fillRect(cx - 4, 10, 8, 1, '#b8a67e');
        break;
      }
      case 'bomb': {
        s.fillCircle(cx, size - 7, 6.5, '#2e3440');
        s.fillCircle(cx - 2, size - 10, 2, '#5a6577');
        s.fillRect(cx - 2, 4, 4, 3, '#8d9299');
        s.drawLine(cx + 1, 4, cx + 5, 1, '#c9a06a', 1);
        s.fillCircle(cx + 6, 2, 1.8, '#ff9f2f');
        s.setPixel(Math.round(cx + 6), 2, '#fff3b0');
        break;
      }
      case 'apple': case 'food': {
        var fruit = shade3(opts.color || '#e63946');
        s.fillCircle(cx - 3, size - 8, 5, fruit.mid);
        s.fillCircle(cx + 3, size - 8, 5, fruit.mid);
        s.fillCircle(cx, size - 6, 5.5, fruit.mid);
        s.fillCircle(cx - 3, size - 10, 1.8, fruit.lightest);
        s.drawLine(cx, size - 12, cx + 1, 4, '#6b4423', 2);
        s.fillEllipse(cx + 4, 5, 3.4, 1.8, '#3f8f4f');
        break;
      }
      case 'chest': {
        var chestWood = shade3(opts.color || '#8a5a33');
        s.fillRect(3, 8, size - 6, size - 11, chestWood.mid);
        s.fillEllipse(cx, 9, size / 2 - 3, 6, chestWood.dark);
        s.fillRect(3, 8, size - 6, 2, chestWood.light);
        s.fillRect(cx - 2, 7, 4, size - 10, '#c9a227');
        s.fillRect(cx - 2, 11, 4, 5, '#f5c542');
        s.fillCircle(cx, 13, 1.4, '#5a4510');
        break;
      }
      case 'ring': {
        var ringC = shade3(opts.color || '#f5c542');
        s.fillCircle(cx, size - 7, 5.5, ringC.mid);
        s.fillCircle(cx, size - 7, 3.2, 'transparent');
        var gemIcon = genItemIcon('gem', { size: 10, color: opts.gemColor || '#e63946' });
        s.blit(gemIcon, Math.round(cx - 5), 0);
        break;
      }
      case 'herb': case 'flower': {
        s.drawLine(cx, size - 2, cx, 9, '#3f8f4f', 2);
        s.fillEllipse(cx - 4, size - 7, 3.6, 1.8, '#4fae5f');
        s.fillEllipse(cx + 4, size - 10, 3.6, 1.8, '#4fae5f');
        var petal = shade3(opts.color || '#f2a7c3');
        for (var p = 0; p < 5; p++) {
          var pa = p / 5 * TAU - Math.PI / 2;
          s.fillCircle(cx + Math.cos(pa) * 3.6, 7 + Math.sin(pa) * 3.6, 2.6, petal.mid);
        }
        s.fillCircle(cx, 7, 2.4, '#ffd166');
        break;
      }
      case 'fish': {
        var fish = shade3(opts.color || '#4aa3d8');
        s.fillEllipse(cx - 1, cx, 7, 4.4, fish.mid);
        s.fillPolygon([{ x: size - 5, y: cx }, { x: size - 1, y: cx - 5 }, { x: size - 1, y: cx + 5 }], fish.dark);
        s.setPixel(5, Math.round(cx - 1), '#12202e');
        s.drawLine(8, cx - 3, 8, cx + 3, fish.light, 1);
        s.fillPolygon([{ x: cx, y: cx - 4 }, { x: cx + 3, y: cx - 7 }, { x: cx + 4, y: cx - 3 }], fish.dark);
        break;
      }
      case 'egg': {
        var egg = shade3(opts.color || '#f2e8d8');
        s.fillEllipse(cx, cx + 1, 5.6, 7.4, egg.mid);
        s.fillEllipse(cx - 2, cx - 2, 2, 3, egg.lightest);
        for (var sp = 0; sp < 6; sp++) {
          s.setPixel(rng.int(6, size - 7), rng.int(6, size - 5), opts.spot || '#c9a8d8');
        }
        break;
      }
      case 'crown': {
        var crown = shade3(opts.color || '#f5c542');
        s.fillPolygon([{ x: 3, y: size - 5 }, { x: 3, y: 7 }, { x: 7, y: 12 }, { x: cx, y: 4 },
          { x: size - 7, y: 12 }, { x: size - 3, y: 7 }, { x: size - 3, y: size - 5 }], crown.mid);
        s.fillRect(3, size - 6, size - 6, 3, crown.dark);
        s.fillCircle(cx, size - 8, 1.8, '#e63946');
        s.fillCircle(6, size - 8, 1.4, '#2ec4b6');
        s.fillCircle(size - 6, size - 8, 1.4, '#3a7bd5');
        break;
      }
      case 'wand': case 'staff': {
        s.drawLine(5, size - 3, size - 7, 7, '#7a5230', 3);
        var orb = genItemIcon('gem', { size: 11, color: opts.color || '#9b5de5' });
        s.blit(orb, size - 12, 0);
        s.setPixel(4, 5, '#ffd166');
        s.setPixel(size - 4, 12, '#ffd166');
        break;
      }
      case 'armor': {
        var armorC = shade3(opts.color || '#9aa7b8');
        s.fillPolygon([{ x: 5, y: 4 }, { x: size - 5, y: 4 }, { x: size - 3, y: 9 },
          { x: size - 5, y: size - 3 }, { x: 5, y: size - 3 }, { x: 3, y: 9 }], armorC.mid);
        s.fillRect(cx - 3, 4, 6, 3, armorC.dark);
        s.fillRect(cx - 1, 8, 2, 8, '#c9a227');
        break;
      }
      case 'boots': {
        var boot = shade3(opts.color || '#7a5230');
        s.fillRect(4, 4, 5, 10, boot.mid);
        s.fillRect(4, 13, 8, 4, boot.dark);
        s.fillRect(size - 9, 4, 5, 10, boot.mid);
        s.fillRect(size - 12, 13, 8, 4, boot.dark);
        s.fillRect(4, 4, 5, 2, boot.light);
        s.fillRect(size - 9, 4, 5, 2, boot.light);
        break;
      }
      default: {
        // 未知道具：問號箱
        s.fillRect(3, 3, size - 6, size - 6, shade3(opts.color || '#8d9299').mid);
        s.strokeRect(3, 3, size - 6, size - 6, '#3a3f47', 2);
        s.fillRect(cx - 3, 6, 6, 2, '#ffffff');
        s.fillRect(cx + 1, 8, 2, 3, '#ffffff');
        s.fillRect(cx - 1, 11, 2, 2, '#ffffff');
        s.fillRect(cx - 1, 15, 2, 2, '#ffffff');
      }
    }
    s.extractPalette(16);
    return s;
  }
  var ITEM_KINDS = ['sword', 'axe', 'bow', 'shield', 'potion', 'elixir', 'gem', 'key', 'coin',
    'heart', 'star', 'scroll', 'book', 'bomb', 'apple', 'chest', 'ring', 'herb', 'flower',
    'fish', 'egg', 'crown', 'wand', 'staff', 'armor', 'boots'];

  // ---------- 地磚與圖案 ----------
  var TILE_DEFS = {
    grass: { base: '#5da85f', dark: '#47854a', light: '#7cc47f', speck: '#3d7340', solid: false, name: '草地' },
    water: { base: '#2e7fc2', dark: '#1f639e', light: '#5aa9dd', speck: '#bfe6ff', solid: true, name: '水' },
    stone: { base: '#8d9299', dark: '#6e737a', light: '#aab0b8', speck: '#5a5f66', solid: true, name: '石頭' },
    wood: { base: '#a8743c', dark: '#85592c', light: '#c48f52', speck: '#6b4423', solid: false, name: '木板' },
    sand: { base: '#e6cf94', dark: '#cdb279', light: '#f4e3b2', speck: '#bfa668', solid: false, name: '沙地' },
    snow: { base: '#f2f7fb', dark: '#d3e2ee', light: '#ffffff', speck: '#bcd2e4', solid: false, name: '雪地' },
    lava: { base: '#e85d1f', dark: '#b03a10', light: '#ff9f2f', speck: '#ffd166', solid: true, name: '熔岩' },
    dirt: { base: '#8a6242', dark: '#6e4c32', light: '#a67c54', speck: '#573d28', solid: false, name: '泥土' },
    brick: { base: '#b05a44', dark: '#8a4232', light: '#c97a62', speck: '#e0d4c2', solid: true, name: '磚牆' },
    ice: { base: '#bfe6f2', dark: '#93c9de', light: '#e8f8ff', speck: '#ffffff', solid: false, name: '冰面' },
    forest: { base: '#3d7340', dark: '#2c5730', light: '#548f57', speck: '#1f4423', solid: true, name: '森林' },
    path: { base: '#c9b18a', dark: '#ab9470', light: '#e0cca4', speck: '#96805e', solid: false, name: '小徑' },
    marble: { base: '#e9e7e2', dark: '#c9c6bf', light: '#ffffff', speck: '#9aa3ad', solid: false, name: '大理石' },
    obsidian: { base: '#2b2733', dark: '#1a1721', light: '#453f52', speck: '#6d5ba8', solid: true, name: '黑曜石' },
    gold: { base: '#e8b93c', dark: '#c29424', light: '#ffd95e', speck: '#fff3b0', solid: true, name: '金塊' },
    swamp: { base: '#5c7350', dark: '#44573c', light: '#7a9468', speck: '#2e4a3a', solid: false, name: '沼澤' }
  };
  function genTile(kind, opts) {
    opts = opts || {};
    var size = opts.size || 32;
    var def = TILE_DEFS[kind] || TILE_DEFS.grass;
    var seed = opts.seed == null ? 1 : opts.seed;
    var variant = opts.variant || 0;
    var frame = opts.frame || 0;
    var s = new Sprite(size, size);
    s.name = 'tile_' + kind + '_' + variant + '_' + frame;
    s.anchorX = 0; s.anchorY = 0;
    var rng = makeRng(seed * 7919 + variant * 131 + kind.length * 17);
    s.clear(def.base);
    // 基礎噪點變化（fbm 決定明暗，避免每格看起來一模一樣）
    for (var y = 0; y < size; y++) {
      for (var x = 0; x < size; x++) {
        var n = fbm((x + variant * size) / 9, (y + seed * 13) / 9, seed, 3);
        if (n > 0.68) s.setPixel(x, y, def.light);
        else if (n < 0.32) s.setPixel(x, y, def.dark);
      }
    }
    if (kind === 'grass' || kind === 'forest') {
      for (var i = 0; i < size * 1.6; i++) {
        var gx = rng.int(0, size - 1), gy = rng.int(2, size - 1);
        s.setPixel(gx, gy, def.speck);
        s.setPixel(gx, gy - 1, def.light);
        if (rng.chance(0.3)) s.setPixel(gx + 1, gy - 2, def.light);
      }
      if (opts.flowers) {
        for (i = 0; i < 4; i++) {
          s.setPixel(rng.int(2, size - 3), rng.int(2, size - 3),
            rng.pick(['#f2a7c3', '#ffd166', '#ffffff', '#c39bd3']));
        }
      }
    } else if (kind === 'water' || kind === 'lava' || kind === 'swamp') {
      // 波紋隨 frame 位移，可做動畫磚
      for (var wave = 0; wave < 5; wave++) {
        var wy = Math.floor(mod(wave * (size / 5) + frame * 3 + rng.range(0, 3), size));
        var wx = rng.int(0, Math.floor(size / 2));
        var len = rng.int(5, 12);
        for (var k = 0; k < len; k++) {
          s.setPixel(mod(wx + k, size), wy, def.speck);
          if (k % 3 === 0) s.setPixel(mod(wx + k, size), mod(wy + 1, size), def.light);
        }
      }
      if (kind === 'lava') {
        for (i = 0; i < 8; i++) {
          s.fillCircle(rng.int(3, size - 4), rng.int(3, size - 4), rng.range(1, 2.6), def.light);
        }
      }
    } else if (kind === 'stone' || kind === 'obsidian' || kind === 'gold') {
      // 裂紋
      for (i = 0; i < 3; i++) {
        var px = rng.int(2, size - 3), py = rng.int(2, size - 3);
        for (var step = 0; step < 9; step++) {
          s.setPixel(px, py, def.speck);
          px += rng.int(-1, 1); py += rng.int(0, 1);
          px = clamp(px, 0, size - 1); py = clamp(py, 0, size - 1);
        }
      }
      s.strokeRect(0, 0, size, size, def.dark);
      s.fillRect(0, 0, size, 1, def.light);
    } else if (kind === 'wood') {
      var plankH = Math.floor(size / 4);
      for (var p = 0; p < 4; p++) {
        s.fillRect(0, p * plankH, size, 1, def.dark);
        var seam = mod(p * 13 + variant * 7, size);
        s.fillRect(seam, p * plankH, 1, plankH, def.dark);
        for (i = 0; i < 7; i++) {
          var gy2 = p * plankH + rng.int(2, plankH - 2);
          s.fillRect(rng.int(0, size - 9), gy2, rng.int(4, 9), 1, def.speck);
        }
        s.setPixel(2, p * plankH + 2, def.speck);
        s.setPixel(size - 3, p * plankH + plankH - 3, def.speck);
      }
    } else if (kind === 'brick') {
      var bh = Math.floor(size / 4), bw = Math.floor(size / 2);
      for (var r = 0; r < 4; r++) {
        s.fillRect(0, r * bh, size, 1, def.speck);
        var offset = r % 2 ? Math.floor(bw / 2) : 0;
        for (var cix = -1; cix < 3; cix++) {
          s.fillRect(mod(cix * bw + offset, size), r * bh, 1, bh, def.speck);
        }
      }
    } else if (kind === 'sand' || kind === 'snow' || kind === 'dirt' || kind === 'path') {
      for (i = 0; i < size * 2; i++) {
        s.setPixel(rng.int(0, size - 1), rng.int(0, size - 1), rng.chance(0.5) ? def.speck : def.light);
      }
      if (kind === 'path') {
        for (i = 0; i < 5; i++) {
          s.fillEllipse(rng.int(4, size - 5), rng.int(4, size - 5), rng.range(2, 4), rng.range(1.4, 2.6), def.dark);
        }
      }
      if (kind === 'snow') {
        for (i = 0; i < 6; i++) s.setPixel(rng.int(0, size - 1), rng.int(0, size - 1), '#ffffff');
      }
    } else if (kind === 'ice') {
      for (i = 0; i < 5; i++) {
        var ix = rng.int(0, size - 10), iy = rng.int(0, size - 1);
        s.drawLine(ix, iy, ix + rng.int(5, 10), iy + rng.int(-3, 3), def.speck);
      }
      s.fillRect(0, 0, size, 2, def.light);
    } else if (kind === 'marble') {
      for (i = 0; i < 4; i++) {
        var mx = rng.int(0, size - 1), my = 0;
        while (my < size) {
          s.setPixel(mx, my, def.speck);
          mx = clamp(mx + rng.int(-1, 1), 0, size - 1);
          my++;
        }
      }
    }
    s.extractPalette(16);
    return s;
  }
  function genPattern(kind, opts) {
    opts = opts || {};
    var size = opts.size || 32;
    var a = opts.colorA || '#3a3f47';
    var b = opts.colorB || '#e8e4d8';
    var s = new Sprite(size, size);
    s.name = 'pattern_' + kind;
    s.anchorX = 0; s.anchorY = 0;
    var cell = opts.cell || 8;
    var x, y;
    if (kind === 'checker') {
      for (y = 0; y < size; y++) for (x = 0; x < size; x++) {
        s.setPixel(x, y, (Math.floor(x / cell) + Math.floor(y / cell)) % 2 ? a : b);
      }
    } else if (kind === 'brick') {
      var tile = genTile('brick', { size: size, seed: opts.seed || 2 });
      s.blit(tile, 0, 0);
      if (opts.colorA) {
        var tinted = s.tint(opts.colorA, 0.55);
        s.pixels.set(tinted.pixels);
      }
    } else if (kind === 'planks') {
      s.blit(genTile('wood', { size: size, seed: opts.seed || 2 }), 0, 0);
    } else if (kind === 'stone') {
      s.blit(genTile('stone', { size: size, seed: opts.seed || 2 }), 0, 0);
    } else if (kind === 'stripes') {
      for (y = 0; y < size; y++) for (x = 0; x < size; x++) {
        var idx = opts.diagonal ? Math.floor((x + y) / cell) : Math.floor(x / cell);
        s.setPixel(x, y, idx % 2 ? a : b);
      }
    } else if (kind === 'dots') {
      s.clear(b);
      for (y = cell / 2; y < size; y += cell) {
        for (x = cell / 2; x < size; x += cell) {
          s.fillCircle(x, y, cell * 0.28, a);
        }
      }
    } else if (kind === 'grid') {
      s.clear(b);
      for (x = 0; x < size; x += cell) s.fillRect(x, 0, 1, size, a);
      for (y = 0; y < size; y += cell) s.fillRect(0, y, size, 1, a);
    } else if (kind === 'diamonds') {
      for (y = 0; y < size; y++) for (x = 0; x < size; x++) {
        var d = Math.abs(mod(x, cell * 2) - cell) + Math.abs(mod(y, cell * 2) - cell);
        s.setPixel(x, y, d < cell ? a : b);
      }
    } else if (kind === 'waves') {
      for (y = 0; y < size; y++) for (x = 0; x < size; x++) {
        var v = Math.sin((x / size) * TAU * 2 + Math.sin(y / size * TAU) * 1.5);
        s.setPixel(x, y, v > 0 ? a : b);
      }
    } else if (kind === 'noise') {
      var rng = makeRng(opts.seed || 9);
      for (y = 0; y < size; y++) for (x = 0; x < size; x++) {
        var n = fbm(x / 7, y / 7, opts.seed || 9, 4);
        s.setPixel(x, y, mixColor(parseColor(b), parseColor(a), n));
      }
      void rng;
    } else {
      s.clear(a);
    }
    s.extractPalette(16);
    return s;
  }
  function genGradientSky(opts) {
    opts = opts || {};
    var w = opts.width || 256, h = opts.height || 160;
    var stops = opts.stops || ['#1b2a52', '#3a6ea8', '#a8d4f0', '#f7e3b0'];
    var s = new Sprite(w, h);
    s.name = 'sky';
    s.anchorX = 0; s.anchorY = 0;
    for (var y = 0; y < h; y++) {
      var color = gradientStops(stops, h === 1 ? 0 : y / (h - 1));
      s.fillRect(0, y, w, 1, color);
    }
    if (opts.sun) {
      var sx = opts.sunX == null ? w * 0.78 : opts.sunX;
      var sy = opts.sunY == null ? h * 0.28 : opts.sunY;
      var sr = opts.sunRadius || 16;
      for (var r = sr * 2.4; r > sr; r -= 2) {
        var glow = parseColor(opts.sunColor || '#ffd97a');
        glow.a = Math.floor(28 * (1 - r / (sr * 2.4)));
        s.fillCircle(sx, sy, r, glow);
      }
      s.fillCircle(sx, sy, sr, opts.sunColor || '#ffe9a8');
      s.fillCircle(sx, sy, sr * 0.82, '#fff7d6');
    }
    if (opts.moon) {
      var mx = opts.moonX == null ? w * 0.2 : opts.moonX;
      var my = opts.moonY == null ? h * 0.22 : opts.moonY;
      s.fillCircle(mx, my, 13, '#f2ecd8');
      s.fillCircle(mx + 6, my - 3, 11, gradientStops(stops, my / h));
      s.fillCircle(mx - 4, my + 4, 2.4, '#ddd2b2');
    }
    if (opts.stars) {
      var starLayer = genStarfield({ width: w, height: Math.floor(h * 0.7), count: opts.stars, seed: opts.seed || 4 });
      s.blit(starLayer, 0, 0);
    }
    if (opts.clouds) {
      var rng = makeRng(opts.seed || 6);
      for (var i = 0; i < opts.clouds; i++) {
        var cloud = genCloud({ width: rng.int(46, 90), height: rng.int(18, 28), seed: rng.int(1, 9999),
          color: opts.cloudColor || '#ffffff', alpha: opts.cloudAlpha == null ? 200 : opts.cloudAlpha });
        s.blit(cloud, rng.int(0, Math.max(1, w - 50)), rng.int(4, Math.floor(h * 0.45)));
      }
    }
    return s;
  }
  function genStarfield(opts) {
    opts = opts || {};
    var w = opts.width || 256, h = opts.height || 160;
    var count = opts.count || 140;
    var rng = makeRng(opts.seed || 42);
    var s = new Sprite(w, h);
    s.name = 'starfield';
    s.anchorX = 0; s.anchorY = 0;
    var stars = [];
    for (var i = 0; i < count; i++) {
      var star = {
        x: rng.range(0, w), y: rng.range(0, h),
        radius: rng.chance(0.08) ? rng.range(1.4, 2.2) : rng.range(0.5, 1.1),
        brightness: rng.range(0.35, 1),
        twinklePhase: rng.range(0, TAU),
        twinkleSpeed: rng.range(0.6, 2.4),
        tint: rng.pick(['#ffffff', '#dbeafe', '#fef3c7', '#fbcfe8'])
      };
      stars.push(star);
      var c = parseColor(star.tint);
      c.a = Math.floor(255 * star.brightness);
      s.fillCircle(star.x, star.y, star.radius, c);
      if (star.radius > 1.4) {
        var halo = parseColor(star.tint);
        halo.a = 70;
        s.fillRect(Math.round(star.x - 3), Math.round(star.y), 7, 1, halo);
        s.fillRect(Math.round(star.x), Math.round(star.y - 3), 1, 7, halo);
      }
    }
    s.stars = stars; // 供閃爍動畫重繪使用
    return s;
  }
  function starBrightnessAt(star, time) {
    return clamp(star.brightness * (0.72 + 0.28 * Math.sin(time * star.twinkleSpeed + star.twinklePhase)), 0, 1);
  }
  function genCloud(opts) {
    opts = opts || {};
    var w = opts.width || 72, h = opts.height || 28;
    var rng = makeRng(opts.seed || 8);
    var s = new Sprite(w, h);
    s.name = 'cloud';
    var base = parseColor(opts.color || '#ffffff');
    base.a = opts.alpha == null ? 225 : opts.alpha;
    var shadow = shadeColor(base, -0.14);
    shadow.a = base.a;
    var puffs = opts.puffs || 7;
    for (var i = 0; i < puffs; i++) {
      var t = puffs === 1 ? 0.5 : i / (puffs - 1);
      var px = w * (0.16 + t * 0.68) + rng.range(-3, 3);
      var pr = h * (0.28 + Math.sin(t * Math.PI) * 0.24) * rng.range(0.85, 1.15);
      var py = h * 0.58 - Math.sin(t * Math.PI) * h * 0.16 + rng.range(-2, 2);
      s.fillEllipse(px, py + 2, pr, pr * 0.72, shadow);
      s.fillEllipse(px, py, pr, pr * 0.72, base);
    }
    s.fillRect(Math.floor(w * 0.14), Math.floor(h * 0.55), Math.floor(w * 0.72), Math.floor(h * 0.3), base);
    return s;
  }
  function genMountainSilhouette(opts) {
    opts = opts || {};
    var w = opts.width || 512, h = opts.height || 140;
    var seed = opts.seed || 12;
    var roughness = opts.roughness == null ? 0.62 : opts.roughness;
    var baseY = opts.baseY == null ? h : opts.baseY;
    var peakH = opts.peakHeight || h * 0.82;
    // 中點位移法產生山脊折線（純資料，可直接繪製或做視差）
    var points = [{ x: 0, y: baseY - peakH * (0.35 + hash2(0, seed, seed) * 0.3) },
      { x: w, y: baseY - peakH * (0.35 + hash2(99, seed, seed) * 0.3) }];
    var rng = makeRng(seed);
    for (var iter = 0; iter < 8; iter++) {
      var next = [points[0]];
      var amp = peakH * 0.32 * Math.pow(roughness, iter);
      for (var i = 1; i < points.length; i++) {
        var a = points[i - 1], b = points[i];
        next.push({ x: (a.x + b.x) / 2, y: clamp((a.y + b.y) / 2 + rng.range(-amp, amp), baseY - peakH, baseY - 4) });
        next.push(b);
      }
      points = next;
    }
    return points;
  }
  function genForestSilhouette(opts) {
    opts = opts || {};
    var w = opts.width || 512, h = opts.height || 90;
    var rng = makeRng(opts.seed || 21);
    var trees = [];
    var x = -10;
    while (x < w + 10) {
      var treeH = rng.range(h * 0.45, h);
      var treeW = rng.range(16, 34);
      trees.push({ x: x, width: treeW, height: treeH, kind: rng.chance(0.72) ? 'pine' : 'round' });
      x += treeW * rng.range(0.45, 0.8);
    }
    return trees;
  }
  function silhouetteToSprite(points, width, height, color, baseY) {
    var s = new Sprite(width, height);
    s.anchorX = 0; s.anchorY = 0;
    var poly = points.slice();
    poly.push({ x: width, y: baseY == null ? height : baseY });
    poly.push({ x: 0, y: baseY == null ? height : baseY });
    s.fillPolygon(poly, color);
    return s;
  }

  // ============================================================
  // 相機 Camera
  // ============================================================
  function Camera(opts) {
    opts = opts || {};
    this.x = opts.x || 0;           // 世界座標（視口中心）
    this.y = opts.y || 0;
    this.zoom = opts.zoom || 1;
    this.rotation = opts.rotation || 0; // 弧度
    this.viewportWidth = opts.viewportWidth || opts.width || 800;
    this.viewportHeight = opts.viewportHeight || opts.height || 600;
    this.minZoom = opts.minZoom == null ? 0.2 : opts.minZoom;
    this.maxZoom = opts.maxZoom == null ? 5 : opts.maxZoom;
    this.bounds = opts.bounds || null; // {x,y,width,height} 世界邊界
    this.target = null;
    this.followLerp = opts.followLerp == null ? 6 : opts.followLerp; // damp lambda
    this.deadzone = opts.deadzone || null; // {width,height} 世界單位，目標在此區內不移動相機
    this.lookahead = opts.lookahead == null ? 0.35 : opts.lookahead; // 秒，前瞻係數
    this.lookaheadMax = opts.lookaheadMax || 140;
    this.offsetX = opts.offsetX || 0;
    this.offsetY = opts.offsetY || 0;
    this.trauma = 0;               // 0..1，震動強度 = trauma^2
    this.traumaDecay = opts.traumaDecay == null ? 1.6 : opts.traumaDecay;
    this.shakeMaxOffset = opts.shakeMaxOffset || 26;
    this.shakeMaxAngle = opts.shakeMaxAngle || 0.035;
    this.shakeTime = 0;
    this.shakeSeed = opts.shakeSeed || 1337;
    this._shakeX = 0;
    this._shakeY = 0;
    this._shakeAngle = 0;
    this._prevTargetX = null;
    this._prevTargetY = null;
    this._targetVx = 0;
    this._targetVy = 0;
    this.snapToPixels = !!opts.snapToPixels;
    this.zoomTarget = null;
    this.zoomLerp = opts.zoomLerp == null ? 8 : opts.zoomLerp;
  }
  Camera.prototype.setViewport = function (w, h) {
    this.viewportWidth = Math.max(1, w);
    this.viewportHeight = Math.max(1, h);
    return this;
  };
  Camera.prototype.setPosition = function (x, y) {
    this.x = x; this.y = y;
    this.clampToBounds();
    return this;
  };
  Camera.prototype.moveBy = function (dx, dy) {
    return this.setPosition(this.x + dx, this.y + dy);
  };
  Camera.prototype.setZoom = function (zoom, anchorScreen) {
    var next = clamp(zoom, this.minZoom, this.maxZoom);
    if (anchorScreen) {
      // 以螢幕錨點為中心縮放：錨點下的世界點保持不動
      var before = this.screenToWorld(anchorScreen.x, anchorScreen.y);
      this.zoom = next;
      var after = this.screenToWorld(anchorScreen.x, anchorScreen.y);
      this.x += before.x - after.x;
      this.y += before.y - after.y;
    } else {
      this.zoom = next;
    }
    this.clampToBounds();
    return this;
  };
  Camera.prototype.zoomBy = function (factor, anchorScreen) {
    return this.setZoom(this.zoom * factor, anchorScreen);
  };
  Camera.prototype.animateZoomTo = function (zoom) {
    this.zoomTarget = clamp(zoom, this.minZoom, this.maxZoom);
    return this;
  };
  Camera.prototype.setRotation = function (radians) {
    this.rotation = radians;
    return this;
  };
  Camera.prototype.rotateBy = function (delta) {
    this.rotation += delta;
    return this;
  };
  Camera.prototype.setBounds = function (bounds) {
    this.bounds = bounds;
    this.clampToBounds();
    return this;
  };
  Camera.prototype.viewWidthWorld = function () {
    // 考慮旋轉後的可見世界寬度（保守外接）
    var w = this.viewportWidth / this.zoom;
    var h = this.viewportHeight / this.zoom;
    var c = Math.abs(Math.cos(this.rotation)), s = Math.abs(Math.sin(this.rotation));
    return w * c + h * s;
  };
  Camera.prototype.viewHeightWorld = function () {
    var w = this.viewportWidth / this.zoom;
    var h = this.viewportHeight / this.zoom;
    var c = Math.abs(Math.cos(this.rotation)), s = Math.abs(Math.sin(this.rotation));
    return w * s + h * c;
  };
  Camera.prototype.clampToBounds = function () {
    if (!this.bounds) return this;
    var b = this.bounds;
    var vw = this.viewWidthWorld();
    var vh = this.viewHeightWorld();
    if (vw >= b.width) this.x = b.x + b.width / 2;
    else this.x = clamp(this.x, b.x + vw / 2, b.x + b.width - vw / 2);
    if (vh >= b.height) this.y = b.y + b.height / 2;
    else this.y = clamp(this.y, b.y + vh / 2, b.y + b.height - vh / 2);
    return this;
  };
  Camera.prototype.follow = function (target, opts) {
    opts = opts || {};
    this.target = target;
    if (opts.lerp != null) this.followLerp = opts.lerp;
    if (opts.deadzone !== undefined) this.deadzone = opts.deadzone;
    if (opts.lookahead != null) this.lookahead = opts.lookahead;
    if (opts.snap) this.snapToTarget();
    this._prevTargetX = target ? target.x : null;
    this._prevTargetY = target ? target.y : null;
    return this;
  };
  Camera.prototype.unfollow = function () {
    this.target = null;
    return this;
  };
  Camera.prototype.targetPoint = function () {
    if (!this.target) return null;
    var t = this.target;
    var x = typeof t.x === 'function' ? t.x() : t.x;
    var y = typeof t.y === 'function' ? t.y() : t.y;
    if (t.width != null && t.anchorCenter) { x += t.width / 2; y += t.height / 2; }
    return { x: x, y: y, vx: t.vx || 0, vy: t.vy || 0 };
  };
  Camera.prototype.snapToTarget = function () {
    var p = this.targetPoint();
    if (p) this.setPosition(p.x + this.offsetX, p.y + this.offsetY);
    return this;
  };
  Camera.prototype.addTrauma = function (amount) {
    this.trauma = clamp(this.trauma + (amount || 0.25), 0, 1);
    return this;
  };
  Camera.prototype.shake = function (intensity) {
    // 便利方法：intensity 0..1 直接設定 trauma 下限
    this.trauma = clamp(Math.max(this.trauma, intensity == null ? 0.5 : intensity), 0, 1);
    return this;
  };
  Camera.prototype.updateShake = function (dt) {
    this.shakeTime += dt;
    if (this.trauma > 0) {
      this.trauma = Math.max(0, this.trauma - this.traumaDecay * dt);
    }
    var strength = this.trauma * this.trauma;
    if (strength <= 0.0001) {
      this._shakeX = 0; this._shakeY = 0; this._shakeAngle = 0;
      return;
    }
    // 以平滑雜訊取樣，避免純隨機抖動看起來像故障
    var t = this.shakeTime * 28;
    this._shakeX = (valueNoise(t, 0.5, this.shakeSeed) * 2 - 1) * this.shakeMaxOffset * strength;
    this._shakeY = (valueNoise(0.5, t, this.shakeSeed + 77) * 2 - 1) * this.shakeMaxOffset * strength;
    this._shakeAngle = (valueNoise(t * 0.7, 9.5, this.shakeSeed + 191) * 2 - 1) * this.shakeMaxAngle * strength;
  };
  Camera.prototype.shakeOffset = function () {
    return { x: this._shakeX, y: this._shakeY, angle: this._shakeAngle };
  };
  Camera.prototype.update = function (dt) {
    dt = Math.max(0, Math.min(dt == null ? 1 / 60 : dt, 0.1));
    if (this.zoomTarget != null) {
      this.zoom = damp(this.zoom, this.zoomTarget, this.zoomLerp, dt);
      if (Math.abs(this.zoom - this.zoomTarget) < 0.001) {
        this.zoom = this.zoomTarget;
        this.zoomTarget = null;
      }
    }
    var p = this.targetPoint();
    if (p) {
      // 估計目標速度（目標未提供 vx/vy 時用位移推算）
      if (this._prevTargetX != null && dt > 0) {
        var estVx = (p.x - this._prevTargetX) / dt;
        var estVy = (p.y - this._prevTargetY) / dt;
        this._targetVx = damp(this._targetVx, p.vx || estVx, 10, dt);
        this._targetVy = damp(this._targetVy, p.vy || estVy, 10, dt);
      }
      this._prevTargetX = p.x;
      this._prevTargetY = p.y;
      var lookX = clamp(this._targetVx * this.lookahead, -this.lookaheadMax, this.lookaheadMax);
      var lookY = clamp(this._targetVy * this.lookahead, -this.lookaheadMax, this.lookaheadMax);
      var desiredX = p.x + lookX + this.offsetX;
      var desiredY = p.y + lookY + this.offsetY;
      if (this.deadzone) {
        // 死區：目標在區內時相機不動，超出才推到邊界
        var halfW = this.deadzone.width / 2;
        var halfH = this.deadzone.height / 2;
        if (desiredX > this.x + halfW) desiredX = desiredX - halfW;
        else if (desiredX < this.x - halfW) desiredX = desiredX + halfW;
        else desiredX = this.x;
        if (desiredY > this.y + halfH) desiredY = desiredY - halfH;
        else if (desiredY < this.y - halfH) desiredY = desiredY + halfH;
        else desiredY = this.y;
      }
      if (this.followLerp <= 0) {
        this.x = desiredX;
        this.y = desiredY;
      } else {
        this.x = damp(this.x, desiredX, this.followLerp, dt);
        this.y = damp(this.y, desiredY, this.followLerp, dt);
      }
    }
    this.clampToBounds();
    this.updateShake(dt);
    return this;
  };
  Camera.prototype.effectiveX = function () {
    var x = this.x + this._shakeX / this.zoom;
    return this.snapToPixels ? Math.round(x * this.zoom) / this.zoom : x;
  };
  Camera.prototype.effectiveY = function () {
    var y = this.y + this._shakeY / this.zoom;
    return this.snapToPixels ? Math.round(y * this.zoom) / this.zoom : y;
  };
  Camera.prototype.effectiveRotation = function () {
    return this.rotation + this._shakeAngle;
  };
  Camera.prototype.worldToScreen = function (wx, wy) {
    var dx = wx - this.effectiveX();
    var dy = wy - this.effectiveY();
    var rot = -this.effectiveRotation();
    var c = Math.cos(rot), s = Math.sin(rot);
    var rx = dx * c - dy * s;
    var ry = dx * s + dy * c;
    return {
      x: rx * this.zoom + this.viewportWidth / 2,
      y: ry * this.zoom + this.viewportHeight / 2
    };
  };
  Camera.prototype.screenToWorld = function (sx, sy) {
    var dx = (sx - this.viewportWidth / 2) / this.zoom;
    var dy = (sy - this.viewportHeight / 2) / this.zoom;
    var rot = this.effectiveRotation();
    var c = Math.cos(rot), s = Math.sin(rot);
    return {
      x: dx * c - dy * s + this.effectiveX(),
      y: dx * s + dy * c + this.effectiveY()
    };
  };
  Camera.prototype.visibleRect = function (margin) {
    margin = margin || 0;
    var corners = [
      this.screenToWorld(-margin, -margin),
      this.screenToWorld(this.viewportWidth + margin, -margin),
      this.screenToWorld(this.viewportWidth + margin, this.viewportHeight + margin),
      this.screenToWorld(-margin, this.viewportHeight + margin)
    ];
    var minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    corners.forEach(function (p) {
      minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x);
      minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y);
    });
    return { x: minX, y: minY, width: maxX - minX, height: maxY - minY,
      right: maxX, bottom: maxY, centerX: this.x, centerY: this.y };
  };
  Camera.prototype.isVisible = function (x, y, w, h, margin) {
    var rect = this.visibleRect(margin || 0);
    w = w || 0; h = h || 0;
    return x + w >= rect.x && x <= rect.right && y + h >= rect.y && y <= rect.bottom;
  };
  Camera.prototype.applyToContext = function (ctx) {
    if (!ctx) return;
    ctx.translate(this.viewportWidth / 2, this.viewportHeight / 2);
    ctx.rotate(-this.effectiveRotation());
    ctx.scale(this.zoom, this.zoom);
    ctx.translate(-this.effectiveX(), -this.effectiveY());
  };
  Camera.prototype.applyParallaxToContext = function (ctx, factor) {
    // factor 0 = 固定背景，1 = 與世界同速，>1 = 前景
    if (!ctx) return;
    var f = factor == null ? 1 : factor;
    ctx.translate(this.viewportWidth / 2, this.viewportHeight / 2);
    ctx.rotate(-this.effectiveRotation() * Math.min(1, f));
    ctx.scale(this.zoom, this.zoom);
    ctx.translate(-this.effectiveX() * f, -this.effectiveY() * f);
  };
  Camera.prototype.parallaxOffset = function (factor) {
    return { x: this.effectiveX() * factor, y: this.effectiveY() * factor };
  };
  Camera.prototype.clone = function () {
    var c = new Camera({
      x: this.x, y: this.y, zoom: this.zoom, rotation: this.rotation,
      viewportWidth: this.viewportWidth, viewportHeight: this.viewportHeight,
      bounds: this.bounds ? Object.assign({}, this.bounds) : null,
      followLerp: this.followLerp, lookahead: this.lookahead
    });
    c.trauma = this.trauma;
    return c;
  };
  Camera.prototype.serialize = function () {
    return { x: this.x, y: this.y, zoom: this.zoom, rotation: this.rotation,
      viewportWidth: this.viewportWidth, viewportHeight: this.viewportHeight, bounds: this.bounds };
  };
  Camera.deserialize = function (data) {
    return new Camera(data || {});
  };

  // 相機路徑（過場鏡頭）：關鍵幀插值
  function CameraPath(keyframes) {
    this.keyframes = (keyframes || []).slice().sort(function (a, b) { return a.time - b.time; });
  }
  CameraPath.prototype.add = function (time, x, y, zoom, rotation) {
    this.keyframes.push({ time: time, x: x, y: y, zoom: zoom == null ? 1 : zoom, rotation: rotation || 0 });
    this.keyframes.sort(function (a, b) { return a.time - b.time; });
    return this;
  };
  CameraPath.prototype.duration = function () {
    return this.keyframes.length ? this.keyframes[this.keyframes.length - 1].time : 0;
  };
  CameraPath.prototype.sample = function (time) {
    var frames = this.keyframes;
    if (!frames.length) return { x: 0, y: 0, zoom: 1, rotation: 0 };
    if (time <= frames[0].time) return Object.assign({}, frames[0]);
    if (time >= frames[frames.length - 1].time) return Object.assign({}, frames[frames.length - 1]);
    for (var i = 1; i < frames.length; i++) {
      if (time <= frames[i].time) {
        var a = frames[i - 1], b = frames[i];
        var span = b.time - a.time || 1;
        var t = easeInOutLocal((time - a.time) / span);
        return {
          x: lerp(a.x, b.x, t), y: lerp(a.y, b.y, t),
          zoom: lerp(a.zoom, b.zoom, t), rotation: angleLerp(a.rotation, b.rotation, t)
        };
      }
    }
    return Object.assign({}, frames[frames.length - 1]);
  };
  CameraPath.prototype.applyTo = function (camera, time) {
    var s = this.sample(time);
    camera.x = s.x; camera.y = s.y; camera.zoom = s.zoom; camera.rotation = s.rotation;
    camera.clampToBounds();
    return camera;
  };
  function easeInOutLocal(t) {
    t = clamp(t, 0, 1);
    return t * t * (3 - 2 * t);
  }

  // ============================================================
  // 渲染器 Renderer（Canvas 2D 包裝，headless 時僅記錄指令）
  // ============================================================
  function RenderLayer(name, opts) {
    opts = opts || {};
    this.name = name || 'layer';
    this.parallax = opts.parallax == null ? 1 : opts.parallax;
    this.zIndex = opts.zIndex || 0;
    this.visible = opts.visible !== false;
    this.opacity = opts.opacity == null ? 1 : opts.opacity;
    this.blendMode = opts.blendMode || 'source-over';
    this.commands = [];
  }
  RenderLayer.prototype.add = function (command) {
    this.commands.push(command);
    return this;
  };
  RenderLayer.prototype.clear = function () {
    this.commands.length = 0;
    return this;
  };
  RenderLayer.prototype.sortByY = function () {
    this.commands.sort(function (a, b) { return (a.sortY || a.y || 0) - (b.sortY || b.y || 0); });
    return this;
  };
  RenderLayer.prototype.sortByDepth = function () {
    this.commands.sort(function (a, b) {
      var dz = (a.z || 0) - (b.z || 0);
      if (dz !== 0) return dz;
      return (a.sortY || a.y || 0) - (b.sortY || b.y || 0);
    });
    return this;
  };

  function Renderer(canvasOrCtx, opts) {
    opts = opts || {};
    this.canvas = null;
    this.ctx = null;
    if (canvasOrCtx && typeof canvasOrCtx.getContext === 'function') {
      this.canvas = canvasOrCtx;
      this.ctx = canvasOrCtx.getContext('2d');
    } else if (canvasOrCtx && typeof canvasOrCtx.save === 'function') {
      this.ctx = canvasOrCtx;
      this.canvas = canvasOrCtx.canvas || null;
    }
    this.width = opts.width || (this.canvas ? this.canvas.width : 800);
    this.height = opts.height || (this.canvas ? this.canvas.height : 600);
    this.resolutionScale = opts.resolutionScale || 1;
    this.pixelPerfect = !!opts.pixelPerfect;
    this.background = opts.background || '#10131c';
    this.camera = opts.camera || new Camera({ viewportWidth: this.width, viewportHeight: this.height });
    this.layers = {};
    this.layerOrder = [];
    this.stats = { drawCalls: 0, sprites: 0, primitives: 0, texts: 0, batches: 0, culled: 0, frames: 0 };
    this._batch = {};       // textureKey -> [commands]
    this._batchOrder = [];
    this._batching = false;
    this.commandLog = [];   // headless / 除錯用：記錄最近一幀指令
    this.recordCommands = opts.recordCommands == null ? !this.ctx : !!opts.recordCommands;
    this.defaultFont = opts.font || '16px "Noto Sans TC", sans-serif';
    if (this.ctx && this.pixelPerfect) this.ctx.imageSmoothingEnabled = false;
  }
  Renderer.prototype.setCanvas = function (canvas) {
    if (!canvas || typeof canvas.getContext !== 'function') return this;
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.resize(canvas.width, canvas.height);
    return this;
  };
  Renderer.prototype.resize = function (width, height, scale) {
    this.width = Math.max(1, Math.floor(width));
    this.height = Math.max(1, Math.floor(height));
    if (scale != null) this.resolutionScale = clamp(scale, 0.25, 4);
    if (this.canvas) {
      this.canvas.width = Math.floor(this.width * this.resolutionScale);
      this.canvas.height = Math.floor(this.height * this.resolutionScale);
      if (this.canvas.style) {
        this.canvas.style.width = this.width + 'px';
        this.canvas.style.height = this.height + 'px';
      }
    }
    if (this.ctx && this.pixelPerfect) this.ctx.imageSmoothingEnabled = false;
    if (this.camera) this.camera.setViewport(this.width, this.height);
    return this;
  };
  Renderer.prototype.setPixelPerfect = function (enabled) {
    this.pixelPerfect = !!enabled;
    if (this.ctx) this.ctx.imageSmoothingEnabled = !this.pixelPerfect;
    return this;
  };
  Renderer.prototype.setResolutionScale = function (scale) {
    return this.resize(this.width, this.height, scale);
  };
  Renderer.prototype.fitToContainer = function (container, aspect) {
    if (!HAS_DOC || !container) return this;
    var w = container.clientWidth || this.width;
    var h = aspect ? Math.floor(w / aspect) : (container.clientHeight || this.height);
    return this.resize(w, h);
  };
  Renderer.prototype.createLayer = function (name, opts) {
    if (this.layers[name]) return this.layers[name];
    var layer = new RenderLayer(name, opts);
    this.layers[name] = layer;
    this.layerOrder.push(layer);
    this.layerOrder.sort(function (a, b) { return a.zIndex - b.zIndex; });
    return layer;
  };
  Renderer.prototype.getLayer = function (name) {
    return this.layers[name] || this.createLayer(name);
  };
  Renderer.prototype.removeLayer = function (name) {
    var layer = this.layers[name];
    if (!layer) return false;
    delete this.layers[name];
    this.layerOrder = this.layerOrder.filter(function (l) { return l !== layer; });
    return true;
  };
  Renderer.prototype.beginFrame = function (background) {
    this.stats = { drawCalls: 0, sprites: 0, primitives: 0, texts: 0, batches: 0, culled: 0, frames: this.stats.frames + 1 };
    this.commandLog.length = 0;
    this.clear(background);
    return this;
  };
  Renderer.prototype.clear = function (background) {
    var color = background || this.background;
    if (this.recordCommands) this.commandLog.push({ type: 'clear', color: color });
    if (!this.ctx) return this;
    var ctx = this.ctx;
    ctx.save();
    ctx.setTransform(this.resolutionScale, 0, 0, this.resolutionScale, 0, 0);
    if (color === 'transparent') ctx.clearRect(0, 0, this.width, this.height);
    else {
      ctx.fillStyle = typeof color === 'string' ? color : colorToCss(color);
      ctx.fillRect(0, 0, this.width, this.height);
    }
    ctx.restore();
    this.stats.drawCalls++;
    return this;
  };
  Renderer.prototype._record = function (command) {
    if (this.recordCommands) this.commandLog.push(command);
  };
  Renderer.prototype._withCamera = function (parallax, drawFn) {
    if (!this.ctx) { drawFn(null); return; }
    var ctx = this.ctx;
    ctx.save();
    ctx.setTransform(this.resolutionScale, 0, 0, this.resolutionScale, 0, 0);
    if (parallax == null) {
      // 螢幕空間（UI）
    } else if (parallax === 1) {
      this.camera.applyToContext(ctx);
    } else {
      this.camera.applyParallaxToContext(ctx, parallax);
    }
    drawFn(ctx);
    ctx.restore();
  };
  Renderer.prototype.drawSprite = function (sprite, x, y, opts) {
    opts = opts || {};
    if (!sprite) return this;
    var w = opts.width || sprite.width * (opts.scale || 1);
    var h = opts.height || sprite.height * (opts.scaleY || opts.scale || 1);
    var anchorX = opts.anchorX == null ? (sprite.anchorX == null ? 0 : sprite.anchorX) : opts.anchorX;
    var anchorY = opts.anchorY == null ? (sprite.anchorY == null ? 0 : sprite.anchorY) : opts.anchorY;
    var command = {
      type: 'sprite', sprite: sprite, x: x, y: y, width: w, height: h,
      rotation: opts.rotation || 0, alpha: opts.alpha == null ? 1 : opts.alpha,
      flipX: !!opts.flipX, flipY: !!opts.flipY, tint: opts.tint || null,
      parallax: opts.parallax, layer: opts.layer, z: opts.z || 0,
      sortY: opts.sortY == null ? y : opts.sortY,
      textureKey: opts.textureKey || sprite.name || 'sprite',
      anchorX: anchorX, anchorY: anchorY, blendMode: opts.blendMode
    };
    if (opts.layer) { this.getLayer(opts.layer).add(command); return this; }
    if (this._batching) { this._enqueueBatch(command); return this; }
    this._executeSprite(command);
    return this;
  };
  Renderer.prototype._executeSprite = function (command) {
    this.stats.drawCalls++;
    this.stats.sprites++;
    this._record(command);
    if (!this.ctx) return;
    var sprite = command.sprite;
    var source = null;
    if (sprite instanceof Sprite) {
      var drawable = command.tint ? sprite.tint(command.tint, command.tintStrength) : sprite;
      source = drawable.toCanvas();
    } else if (sprite && typeof sprite === 'object') {
      source = sprite; // 已是 canvas / image
    }
    if (!source) return;
    var self = this;
    this._withCamera(command.parallax === undefined ? 1 : command.parallax, function (ctx) {
      if (!ctx) return;
      ctx.globalAlpha = clamp(command.alpha, 0, 1);
      if (command.blendMode) ctx.globalCompositeOperation = command.blendMode;
      ctx.translate(command.x, command.y);
      if (command.rotation) ctx.rotate(command.rotation);
      ctx.scale(command.flipX ? -1 : 1, command.flipY ? -1 : 1);
      var dx = -command.width * command.anchorX;
      var dy = -command.height * command.anchorY;
      if (self.pixelPerfect) { dx = Math.round(dx); dy = Math.round(dy); }
      ctx.drawImage(source, dx, dy, command.width, command.height);
    });
  };
  Renderer.prototype.drawRect = function (x, y, w, h, opts) {
    opts = opts || {};
    var command = { type: 'rect', x: x, y: y, width: w, height: h,
      fill: opts.fill, stroke: opts.stroke, lineWidth: opts.lineWidth || 1,
      radius: opts.radius || 0, alpha: opts.alpha == null ? 1 : opts.alpha,
      parallax: opts.parallax, layer: opts.layer, z: opts.z || 0, sortY: opts.sortY == null ? y + h : opts.sortY };
    if (opts.layer) { this.getLayer(opts.layer).add(command); return this; }
    this._executeShape(command);
    return this;
  };
  Renderer.prototype.drawCircle = function (x, y, radius, opts) {
    opts = opts || {};
    var command = { type: 'circle', x: x, y: y, radius: radius, radiusY: opts.radiusY,
      fill: opts.fill, stroke: opts.stroke, lineWidth: opts.lineWidth || 1,
      startAngle: opts.startAngle || 0, endAngle: opts.endAngle == null ? TAU : opts.endAngle,
      alpha: opts.alpha == null ? 1 : opts.alpha, parallax: opts.parallax,
      layer: opts.layer, z: opts.z || 0, sortY: opts.sortY == null ? y + radius : opts.sortY };
    if (opts.layer) { this.getLayer(opts.layer).add(command); return this; }
    this._executeShape(command);
    return this;
  };
  Renderer.prototype.drawLine = function (x1, y1, x2, y2, opts) {
    opts = opts || {};
    var command = { type: 'line', x: x1, y: y1, x2: x2, y2: y2,
      stroke: opts.stroke || opts.color || '#ffffff', lineWidth: opts.lineWidth || 1,
      dash: opts.dash, alpha: opts.alpha == null ? 1 : opts.alpha,
      parallax: opts.parallax, layer: opts.layer, z: opts.z || 0, sortY: Math.max(y1, y2) };
    if (opts.layer) { this.getLayer(opts.layer).add(command); return this; }
    this._executeShape(command);
    return this;
  };
  Renderer.prototype.drawPolygon = function (points, opts) {
    opts = opts || {};
    var command = { type: 'polygon', points: points, x: points && points[0] ? points[0].x : 0,
      y: points && points[0] ? points[0].y : 0, fill: opts.fill, stroke: opts.stroke,
      lineWidth: opts.lineWidth || 1, closed: opts.closed !== false,
      alpha: opts.alpha == null ? 1 : opts.alpha, parallax: opts.parallax,
      layer: opts.layer, z: opts.z || 0,
      sortY: opts.sortY == null ? Math.max.apply(null, (points || [{ y: 0 }]).map(function (p) { return p.y; })) : opts.sortY };
    if (opts.layer) { this.getLayer(opts.layer).add(command); return this; }
    this._executeShape(command);
    return this;
  };
  Renderer.prototype.drawText = function (text, x, y, opts) {
    opts = opts || {};
    var command = { type: 'text', text: String(text), x: x, y: y,
      font: opts.font || this.defaultFont, fill: opts.fill || opts.color || '#ffffff',
      stroke: opts.stroke, lineWidth: opts.lineWidth || 3,
      align: opts.align || 'left', baseline: opts.baseline || 'alphabetic',
      shadow: opts.shadow, alpha: opts.alpha == null ? 1 : opts.alpha,
      parallax: opts.parallax, layer: opts.layer, z: opts.z || 0, sortY: y,
      maxWidth: opts.maxWidth, letterSpacing: opts.letterSpacing || 0 };
    if (opts.layer) { this.getLayer(opts.layer).add(command); return this; }
    this._executeText(command);
    return this;
  };
  Renderer.prototype._executeShape = function (command) {
    this.stats.drawCalls++;
    this.stats.primitives++;
    this._record(command);
    if (!this.ctx) return;
    this._withCamera(command.parallax === undefined ? 1 : command.parallax, function (ctx) {
      if (!ctx) return;
      ctx.globalAlpha = clamp(command.alpha == null ? 1 : command.alpha, 0, 1);
      ctx.beginPath();
      if (command.type === 'rect') {
        if (command.radius > 0 && ctx.roundRect) ctx.roundRect(command.x, command.y, command.width, command.height, command.radius);
        else ctx.rect(command.x, command.y, command.width, command.height);
      } else if (command.type === 'circle') {
        if (command.radiusY && ctx.ellipse) {
          ctx.ellipse(command.x, command.y, command.radius, command.radiusY, 0, command.startAngle, command.endAngle);
        } else {
          ctx.arc(command.x, command.y, command.radius, command.startAngle, command.endAngle);
        }
      } else if (command.type === 'line') {
        ctx.moveTo(command.x, command.y);
        ctx.lineTo(command.x2, command.y2);
        if (command.dash && ctx.setLineDash) ctx.setLineDash(command.dash);
      } else if (command.type === 'polygon') {
        var pts = command.points || [];
        if (pts.length) {
          ctx.moveTo(pts[0].x, pts[0].y);
          for (var i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
          if (command.closed) ctx.closePath();
        }
      }
      if (command.fill) {
        ctx.fillStyle = typeof command.fill === 'string' ? command.fill : colorToCss(command.fill);
        ctx.fill();
      }
      if (command.stroke) {
        ctx.strokeStyle = typeof command.stroke === 'string' ? command.stroke : colorToCss(command.stroke);
        ctx.lineWidth = command.lineWidth || 1;
        ctx.stroke();
      }
      if (ctx.setLineDash) ctx.setLineDash([]);
    });
  };
  Renderer.prototype._executeText = function (command) {
    this.stats.drawCalls++;
    this.stats.texts++;
    this._record(command);
    if (!this.ctx) return;
    this._withCamera(command.parallax === undefined ? null : command.parallax, function (ctx) {
      if (!ctx) return;
      ctx.globalAlpha = clamp(command.alpha, 0, 1);
      ctx.font = command.font;
      ctx.textAlign = command.align;
      ctx.textBaseline = command.baseline;
      if (command.shadow) {
        ctx.shadowColor = command.shadow.color || 'rgba(0,0,0,0.6)';
        ctx.shadowBlur = command.shadow.blur || 0;
        ctx.shadowOffsetX = command.shadow.x == null ? 2 : command.shadow.x;
        ctx.shadowOffsetY = command.shadow.y == null ? 2 : command.shadow.y;
      }
      if (command.stroke) {
        ctx.strokeStyle = typeof command.stroke === 'string' ? command.stroke : colorToCss(command.stroke);
        ctx.lineWidth = command.lineWidth;
        ctx.lineJoin = 'round';
        ctx.strokeText(command.text, command.x, command.y, command.maxWidth);
      }
      ctx.fillStyle = typeof command.fill === 'string' ? command.fill : colorToCss(command.fill);
      ctx.fillText(command.text, command.x, command.y, command.maxWidth);
    });
  };
  Renderer.prototype.measureText = function (text, font) {
    if (this.ctx) {
      this.ctx.save();
      this.ctx.font = font || this.defaultFont;
      var w = this.ctx.measureText(String(text)).width;
      this.ctx.restore();
      return w;
    }
    return measureTextFallback(text, fontSizeFromFont(font || this.defaultFont));
  };
  // 批次：同 textureKey 一起 flush，減少狀態切換（Canvas 2D 仍逐張 drawImage）
  Renderer.prototype.beginBatch = function () {
    this._batching = true;
    this._batch = {};
    this._batchOrder = [];
    return this;
  };
  Renderer.prototype._enqueueBatch = function (command) {
    var key = command.textureKey || 'default';
    if (!this._batch[key]) {
      this._batch[key] = [];
      this._batchOrder.push(key);
    }
    this._batch[key].push(command);
  };
  Renderer.prototype.flushBatch = function () {
    var self = this;
    this._batchOrder.forEach(function (key) {
      var commands = self._batch[key];
      // 批次內依 y 排序，維持俯視角遮擋正確性
      commands.sort(function (a, b) { return (a.sortY || 0) - (b.sortY || 0); });
      commands.forEach(function (command) { self._executeSprite(command); });
      self.stats.batches++;
    });
    this._batch = {};
    this._batchOrder = [];
    this._batching = false;
    return this;
  };
  Renderer.prototype.batchCount = function () {
    var n = 0;
    for (var key in this._batch) n += this._batch[key].length;
    return n;
  };
  Renderer.prototype.flushLayers = function (opts) {
    opts = opts || {};
    var self = this;
    var visible = this.camera ? this.camera.visibleRect(opts.margin || 64) : null;
    this.layerOrder.forEach(function (layer) {
      if (!layer.visible) { layer.clear(); return; }
      layer.sortByDepth();
      layer.commands.forEach(function (command) {
        if (visible && command.parallax === 1 && command.x != null && opts.cull !== false) {
          var w = command.width || command.radius * 2 || 0;
          var h = command.height || command.radius * 2 || 0;
          if (command.x + w < visible.x || command.x > visible.right ||
              command.y + h < visible.y || command.y > visible.bottom) {
            self.stats.culled++;
            return;
          }
        }
        var originalParallax = command.parallax;
        if (command.parallax === undefined) command.parallax = layer.parallax;
        command.alpha = (command.alpha == null ? 1 : command.alpha) * layer.opacity;
        if (command.type === 'sprite') self._executeSprite(command);
        else if (command.type === 'text') self._executeText(command);
        else self._executeShape(command);
        command.parallax = originalParallax;
      });
      layer.clear();
    });
    return this;
  };
  Renderer.prototype.drawGradientRect = function (x, y, w, h, stops, opts) {
    opts = opts || {};
    this.stats.drawCalls++;
    this._record({ type: 'gradientRect', x: x, y: y, width: w, height: h, stops: stops });
    if (!this.ctx) return this;
    this._withCamera(opts.parallax === undefined ? null : opts.parallax, function (ctx) {
      if (!ctx) return;
      var vertical = opts.direction !== 'horizontal';
      var grad = vertical ? ctx.createLinearGradient(x, y, x, y + h)
        : ctx.createLinearGradient(x, y, x + w, y);
      (stops || []).forEach(function (stop, i, arr) {
        var at = stop && stop.at != null ? stop.at : (arr.length === 1 ? 0 : i / (arr.length - 1));
        var color = stop && stop.color != null ? stop.color : stop;
        grad.addColorStop(clamp(at, 0, 1), typeof color === 'string' ? color : colorToCss(color));
      });
      ctx.globalAlpha = opts.alpha == null ? 1 : opts.alpha;
      ctx.fillStyle = grad;
      ctx.fillRect(x, y, w, h);
    });
    return this;
  };
  Renderer.prototype.drawHealthBar = function (x, y, w, h, ratio, opts) {
    opts = opts || {};
    ratio = clamp(ratio, 0, 1);
    var parallax = opts.parallax;
    this.drawRect(x - 1, y - 1, w + 2, h + 2, { fill: opts.border || 'rgba(0,0,0,0.65)', parallax: parallax });
    this.drawRect(x, y, w, h, { fill: opts.background || '#3a1f24', parallax: parallax });
    var color = opts.color || (ratio > 0.5 ? '#4ade80' : (ratio > 0.25 ? '#f5c542' : '#e63946'));
    if (ratio > 0) this.drawRect(x, y, Math.max(1, w * ratio), h, { fill: color, parallax: parallax });
    if (opts.segments) {
      for (var i = 1; i < opts.segments; i++) {
        this.drawRect(x + (w / opts.segments) * i, y, 1, h, { fill: 'rgba(0,0,0,0.5)', parallax: parallax });
      }
    }
    return this;
  };
  Renderer.prototype.drawShadowEllipse = function (x, y, rx, ry, alpha) {
    return this.drawCircle(x, y, rx, {
      radiusY: ry, fill: 'rgba(0,0,0,' + (alpha == null ? 0.28 : alpha) + ')', parallax: 1
    });
  };
  Renderer.prototype.getStats = function () {
    return Object.assign({}, this.stats, {
      layers: this.layerOrder.length,
      queuedBatch: this.batchCount(),
      width: this.width, height: this.height,
      resolutionScale: this.resolutionScale
    });
  };
  Renderer.prototype.snapshotDataURL = function () {
    return this.canvas && this.canvas.toDataURL ? this.canvas.toDataURL() : null;
  };

  function fontSizeFromFont(font) {
    var m = String(font || '').match(/(\d+(?:\.\d+)?)px/);
    return m ? parseFloat(m[1]) : 16;
  }
  function measureTextFallback(text, fontSize) {
    // 無 Canvas 時的近似量測：全形字約 1em、半形約 0.55em
    var size = fontSize || 16;
    var width = 0;
    var str = String(text);
    for (var i = 0; i < str.length; i++) {
      var code = str.charCodeAt(i);
      if (code === 32) width += size * 0.3;
      else if (code > 0x2e7f) width += size;
      else if ('iljI.,:;!|'.indexOf(str[i]) >= 0) width += size * 0.28;
      else if ('mwMW'.indexOf(str[i]) >= 0) width += size * 0.86;
      else width += size * 0.55;
    }
    return width;
  }
  function wrapText(text, maxWidth, measureFn, fontSize) {
    var measure = measureFn || function (t) { return measureTextFallback(t, fontSize); };
    var lines = [];
    String(text).split('\n').forEach(function (paragraph) {
      if (!paragraph) { lines.push(''); return; }
      var current = '';
      var tokens = paragraph.match(/[A-Za-z0-9]+|\s+|./g) || [];
      tokens.forEach(function (token) {
        var candidate = current + token;
        if (measure(candidate) > maxWidth && current.trim()) {
          lines.push(current.trimEnd ? current.trimEnd() : current);
          current = token.trim() ? token : '';
        } else {
          current = candidate;
        }
      });
      if (current) lines.push(current.trimEnd ? current.trimEnd() : current);
    });
    return lines;
  }

  // ============================================================
  // 自動拼貼 Autotiling（純邏輯）
  // 方向位元：N=1, E=2, S=4, W=8（4-bit）；blob 另含 NE=16, SE=32, SW=64, NW=128
  // ============================================================
  var DIR = { N: 1, E: 2, S: 4, W: 8, NE: 16, SE: 32, SW: 64, NW: 128 };
  var NEIGHBORS_4 = [
    { dx: 0, dy: -1, bit: DIR.N, name: 'N' },
    { dx: 1, dy: 0, bit: DIR.E, name: 'E' },
    { dx: 0, dy: 1, bit: DIR.S, name: 'S' },
    { dx: -1, dy: 0, bit: DIR.W, name: 'W' }
  ];
  var NEIGHBORS_8 = NEIGHBORS_4.concat([
    { dx: 1, dy: -1, bit: DIR.NE, name: 'NE' },
    { dx: 1, dy: 1, bit: DIR.SE, name: 'SE' },
    { dx: -1, dy: 1, bit: DIR.SW, name: 'SW' },
    { dx: -1, dy: -1, bit: DIR.NW, name: 'NW' }
  ]);
  function neighborMask(isSame, x, y, diagonal) {
    var mask = 0;
    var list = diagonal ? NEIGHBORS_8 : NEIGHBORS_4;
    for (var i = 0; i < list.length; i++) {
      if (isSame(x + list[i].dx, y + list[i].dy)) mask |= list[i].bit;
    }
    return mask;
  }
  function reduceBlobMask(mask) {
    // blob 規則：對角鄰居僅在兩側正交鄰居都存在時才計入 → 256 種收斂為 47 種
    var out = mask & 15;
    if ((mask & DIR.N) && (mask & DIR.E) && (mask & DIR.NE)) out |= DIR.NE;
    if ((mask & DIR.E) && (mask & DIR.S) && (mask & DIR.SE)) out |= DIR.SE;
    if ((mask & DIR.S) && (mask & DIR.W) && (mask & DIR.SW)) out |= DIR.SW;
    if ((mask & DIR.W) && (mask & DIR.N) && (mask & DIR.NW)) out |= DIR.NW;
    return out;
  }
  var BLOB_47 = (function () {
    var seen = {};
    var list = [];
    for (var mask = 0; mask < 256; mask++) {
      var reduced = reduceBlobMask(mask);
      if (!(reduced in seen)) {
        seen[reduced] = list.length;
        list.push(reduced);
      }
    }
    list.sort(function (a, b) { return a - b; });
    var index = {};
    list.forEach(function (m, i) { index[m] = i; });
    return { masks: list, index: index, count: list.length };
  })();
  function blobTileIndex(mask) {
    var reduced = reduceBlobMask(mask);
    var idx = BLOB_47.index[reduced];
    return idx == null ? 0 : idx;
  }
  function wangTileIndex(mask4) {
    // Wang 16：直接以 4-bit 鄰居遮罩為索引
    return mask4 & 15;
  }
  function autotileVariant(mask, mode) {
    if (mode === 'wang' || mode === 'simple') return wangTileIndex(mask);
    return blobTileIndex(mask); // 預設 blob 47
  }
  function maskToEdges(mask) {
    // 回傳哪些邊是「外露邊界」（鄰居不同），供描邊/懸崖繪製
    return {
      north: !(mask & DIR.N), east: !(mask & DIR.E),
      south: !(mask & DIR.S), west: !(mask & DIR.W),
      northEast: !(mask & DIR.NE), southEast: !(mask & DIR.SE),
      southWest: !(mask & DIR.SW), northWest: !(mask & DIR.NW)
    };
  }
  function computeAutotileGrid(grid, width, height, targetId, mode) {
    // grid: 一維陣列；回傳每格的 variant 索引（非 target 為 -1）
    var out = new Int16Array(width * height);
    function at(x, y) {
      if (x < 0 || y < 0 || x >= width || y >= height) return null;
      return grid[y * width + x];
    }
    for (var y = 0; y < height; y++) {
      for (var x = 0; x < width; x++) {
        if (at(x, y) !== targetId) { out[y * width + x] = -1; continue; }
        var mask = neighborMask(function (nx, ny) { return at(nx, ny) === targetId; }, x, y, true);
        out[y * width + x] = autotileVariant(mask, mode);
      }
    }
    return out;
  }

  // ============================================================
  // Tilemap
  // ============================================================
  var DEFAULT_TILE_PROPERTIES = {
    0: { name: '空', solid: false, transparent: true },
    1: { name: '草地', kind: 'grass', solid: false },
    2: { name: '水', kind: 'water', solid: true, liquid: true, animated: true },
    3: { name: '石牆', kind: 'stone', solid: true, opaque: true },
    4: { name: '木地板', kind: 'wood', solid: false },
    5: { name: '沙地', kind: 'sand', solid: false },
    6: { name: '雪地', kind: 'snow', solid: false, slippery: 0.4 },
    7: { name: '熔岩', kind: 'lava', solid: true, liquid: true, animated: true, damage: 10 },
    8: { name: '泥土', kind: 'dirt', solid: false },
    9: { name: '磚牆', kind: 'brick', solid: true, opaque: true },
    10: { name: '冰面', kind: 'ice', solid: false, slippery: 0.95 },
    11: { name: '森林', kind: 'forest', solid: true, opaque: true },
    12: { name: '小徑', kind: 'path', solid: false },
    13: { name: '大理石', kind: 'marble', solid: false },
    14: { name: '黑曜石', kind: 'obsidian', solid: true, opaque: true },
    15: { name: '金塊', kind: 'gold', solid: true, opaque: true },
    16: { name: '沼澤', kind: 'swamp', solid: false, slow: 0.55 },
    17: { name: '橋', kind: 'wood', solid: false, bridge: true },
    18: { name: '門', kind: 'wood', solid: true, door: true },
    19: { name: '樓梯上', kind: 'stone', solid: false, stairs: 'up' },
    20: { name: '樓梯下', kind: 'stone', solid: false, stairs: 'down' }
  };
  function Tilemap(opts) {
    opts = opts || {};
    this.width = opts.width || 32;
    this.height = opts.height || 32;
    this.tileSize = opts.tileSize || 32;
    this.layers = [];
    this.properties = {};
    var self = this;
    Object.keys(DEFAULT_TILE_PROPERTIES).forEach(function (id) {
      self.properties[id] = Object.assign({}, DEFAULT_TILE_PROPERTIES[id]);
    });
    if (opts.properties) {
      Object.keys(opts.properties).forEach(function (id) {
        self.properties[id] = Object.assign({}, self.properties[id] || {}, opts.properties[id]);
      });
    }
    this.animatedTiles = {}; // id -> {frames:[sprite], duration, elapsed}
    this.chunkSize = opts.chunkSize || 16;
    this._spriteCache = {};
    this.autotileMode = opts.autotileMode || 'blob';
    this.seed = opts.seed || 1;
    var layerCount = opts.layers || 2;
    for (var i = 0; i < layerCount; i++) this.addLayer(opts.layerNames && opts.layerNames[i]);
    if (opts.data) this.loadData(opts.data);
  }
  Tilemap.prototype.addLayer = function (name, fill) {
    var layer = {
      name: name || ('圖層' + this.layers.length),
      data: new Int16Array(this.width * this.height),
      visible: true,
      opacity: 1,
      parallax: 1
    };
    if (fill) layer.data.fill(fill);
    this.layers.push(layer);
    return layer;
  };
  Tilemap.prototype.removeLayer = function (index) {
    if (index < 0 || index >= this.layers.length) return false;
    this.layers.splice(index, 1);
    return true;
  };
  Tilemap.prototype.inBounds = function (x, y) {
    return x >= 0 && y >= 0 && x < this.width && y < this.height;
  };
  Tilemap.prototype.getTile = function (x, y, layer) {
    if (!this.inBounds(x, y)) return -1;
    var l = this.layers[layer || 0];
    if (!l) return -1;
    return l.data[y * this.width + x];
  };
  Tilemap.prototype.setTile = function (x, y, id, layer) {
    if (!this.inBounds(x, y)) return false;
    var l = this.layers[layer || 0];
    if (!l) return false;
    l.data[y * this.width + x] = id;
    return true;
  };
  Tilemap.prototype.fillRect = function (x, y, w, h, id, layer) {
    var count = 0;
    for (var yy = y; yy < y + h; yy++) {
      for (var xx = x; xx < x + w; xx++) {
        if (this.setTile(xx, yy, id, layer)) count++;
      }
    }
    return count;
  };
  Tilemap.prototype.fillAll = function (id, layer) {
    return this.fillRect(0, 0, this.width, this.height, id, layer);
  };
  Tilemap.prototype.floodFill = function (sx, sy, id, layer) {
    layer = layer || 0;
    var target = this.getTile(sx, sy, layer);
    if (target < 0 || target === id) return 0;
    var stack = [[sx, sy]];
    var seen = {};
    var count = 0;
    while (stack.length) {
      var cur = stack.pop();
      var x = cur[0], y = cur[1];
      var key = x + ',' + y;
      if (seen[key] || !this.inBounds(x, y)) continue;
      seen[key] = true;
      if (this.getTile(x, y, layer) !== target) continue;
      this.setTile(x, y, id, layer);
      count++;
      stack.push([x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]);
    }
    return count;
  };
  Tilemap.prototype.registerTile = function (id, props) {
    this.properties[id] = Object.assign({}, this.properties[id] || {}, props);
    delete this._spriteCache[id];
    return this;
  };
  Tilemap.prototype.tileProperties = function (id) {
    return this.properties[id] || { name: '未知', solid: false };
  };
  Tilemap.prototype.isSolid = function (x, y) {
    // 任一圖層有實心磚即視為碰撞（上層橋可覆蓋下層水）
    for (var i = this.layers.length - 1; i >= 0; i--) {
      var id = this.getTile(x, y, i);
      if (id <= 0) continue;
      var props = this.tileProperties(id);
      if (props.bridge) return false;
      if (props.solid) return true;
      if (i === 0) return !!props.solid;
    }
    return !this.inBounds(x, y); // 地圖外視為牆
  };
  Tilemap.prototype.isSolidAtWorld = function (wx, wy) {
    return this.isSolid(Math.floor(wx / this.tileSize), Math.floor(wy / this.tileSize));
  };
  Tilemap.prototype.isOpaque = function (x, y) {
    for (var i = 0; i < this.layers.length; i++) {
      var id = this.getTile(x, y, i);
      if (id > 0 && this.tileProperties(id).opaque) return true;
    }
    return false;
  };
  Tilemap.prototype.tileAtWorld = function (wx, wy, layer) {
    return this.getTile(Math.floor(wx / this.tileSize), Math.floor(wy / this.tileSize), layer);
  };
  Tilemap.prototype.worldToTile = function (wx, wy) {
    return { x: Math.floor(wx / this.tileSize), y: Math.floor(wy / this.tileSize) };
  };
  Tilemap.prototype.tileToWorld = function (tx, ty) {
    return { x: tx * this.tileSize, y: ty * this.tileSize };
  };
  Tilemap.prototype.tileCenterWorld = function (tx, ty) {
    return { x: (tx + 0.5) * this.tileSize, y: (ty + 0.5) * this.tileSize };
  };
  Tilemap.prototype.pixelWidth = function () { return this.width * this.tileSize; };
  Tilemap.prototype.pixelHeight = function () { return this.height * this.tileSize; };
  Tilemap.prototype.neighborMaskAt = function (x, y, layer, diagonal) {
    var id = this.getTile(x, y, layer);
    var self = this;
    return neighborMask(function (nx, ny) {
      return self.getTile(nx, ny, layer) === id;
    }, x, y, diagonal !== false);
  };
  Tilemap.prototype.autotileAt = function (x, y, layer, mode) {
    var mask = this.neighborMaskAt(x, y, layer, true);
    return { mask: mask, reducedMask: reduceBlobMask(mask),
      variant: autotileVariant(mask, mode || this.autotileMode),
      edges: maskToEdges(mask) };
  };
  Tilemap.prototype.computeAutotileLayer = function (layer, targetId, mode) {
    var l = this.layers[layer || 0];
    if (!l) return new Int16Array(0);
    return computeAutotileGrid(l.data, this.width, this.height, targetId, mode || this.autotileMode);
  };
  Tilemap.prototype.registerAnimatedTile = function (id, frames, duration) {
    this.animatedTiles[id] = {
      frames: frames, duration: duration || 0.8, elapsed: 0
    };
    var props = this.tileProperties(id);
    props.animated = true;
    this.properties[id] = props;
    return this;
  };
  Tilemap.prototype.updateAnimations = function (dt) {
    var self = this;
    Object.keys(this.animatedTiles).forEach(function (id) {
      self.animatedTiles[id].elapsed += dt;
    });
  };
  Tilemap.prototype.animatedFrameIndex = function (id, time) {
    var anim = this.animatedTiles[id];
    if (!anim || !anim.frames.length) return 0;
    var t = time == null ? anim.elapsed : time;
    var frameDuration = anim.duration / anim.frames.length;
    return Math.floor(mod(t, anim.duration) / frameDuration) % anim.frames.length;
  };
  Tilemap.prototype.tileSprite = function (id, variant, time) {
    if (id <= 0) return null;
    var anim = this.animatedTiles[id];
    if (anim) return anim.frames[this.animatedFrameIndex(id, time)];
    var key = id + ':' + (variant || 0);
    if (!this._spriteCache[key]) {
      var props = this.tileProperties(id);
      var kind = props.kind || 'grass';
      var sprite = genTile(kind, {
        size: this.tileSize, seed: this.seed + id * 31,
        variant: variant || 0,
        frame: props.animated ? Math.floor((time || 0) * 2) % 4 : 0
      });
      // 自動拼貼邊界：variant 帶邊界資訊時由 draw 另行描邊，這裡僅快取底圖
      this._spriteCache[key] = sprite;
    }
    return this._spriteCache[key];
  };
  Tilemap.prototype.visibleTileRange = function (camera, marginTiles) {
    var rect = camera.visibleRect((marginTiles || 1) * this.tileSize);
    return {
      minX: clamp(Math.floor(rect.x / this.tileSize), 0, this.width - 1),
      minY: clamp(Math.floor(rect.y / this.tileSize), 0, this.height - 1),
      maxX: clamp(Math.floor(rect.right / this.tileSize), 0, this.width - 1),
      maxY: clamp(Math.floor(rect.bottom / this.tileSize), 0, this.height - 1),
      rect: rect
    };
  };
  Tilemap.prototype.chunksInView = function (camera) {
    var range = this.visibleTileRange(camera, 0);
    var chunks = [];
    var minCx = Math.floor(range.minX / this.chunkSize);
    var maxCx = Math.floor(range.maxX / this.chunkSize);
    var minCy = Math.floor(range.minY / this.chunkSize);
    var maxCy = Math.floor(range.maxY / this.chunkSize);
    for (var cy = minCy; cy <= maxCy; cy++) {
      for (var cx = minCx; cx <= maxCx; cx++) {
        chunks.push({
          cx: cx, cy: cy,
          x: cx * this.chunkSize, y: cy * this.chunkSize,
          width: Math.min(this.chunkSize, this.width - cx * this.chunkSize),
          height: Math.min(this.chunkSize, this.height - cy * this.chunkSize)
        });
      }
    }
    return chunks;
  };
  Tilemap.prototype.draw = function (renderer, opts) {
    opts = opts || {};
    var camera = renderer.camera;
    var range = this.visibleTileRange(camera, 1);
    var drawn = 0, culled = (this.width * this.height) -
      ((range.maxX - range.minX + 1) * (range.maxY - range.minY + 1));
    var time = opts.time || 0;
    for (var li = 0; li < this.layers.length; li++) {
      var layer = this.layers[li];
      if (!layer.visible) continue;
      if (opts.layers && opts.layers.indexOf(li) < 0) continue;
      for (var y = range.minY; y <= range.maxY; y++) {
        for (var x = range.minX; x <= range.maxX; x++) {
          var id = this.getTile(x, y, li);
          if (id <= 0) continue;
          var variant = opts.autotile === false ? (x * 7 + y * 13) % 4
            : this.autotileAt(x, y, li).variant % 4;
          var sprite = this.tileSprite(id, variant, time);
          if (!sprite) continue;
          renderer.drawSprite(sprite, x * this.tileSize, y * this.tileSize, {
            anchorX: 0, anchorY: 0, alpha: layer.opacity,
            parallax: layer.parallax, textureKey: 'tile_' + id
          });
          drawn++;
          if (opts.drawEdges && li === (opts.edgeLayer || 0)) {
            this._drawTileEdges(renderer, x, y, li);
          }
        }
      }
    }
    renderer.stats.culled += Math.max(0, culled);
    return { drawn: drawn, culled: Math.max(0, culled), range: range };
  };
  Tilemap.prototype._drawTileEdges = function (renderer, x, y, layer) {
    var info = this.autotileAt(x, y, layer);
    var px = x * this.tileSize, py = y * this.tileSize, ts = this.tileSize;
    var color = 'rgba(0,0,0,0.28)';
    var thickness = Math.max(2, Math.floor(ts / 10));
    if (info.edges.north) renderer.drawRect(px, py, ts, thickness, { fill: color, parallax: 1 });
    if (info.edges.south) renderer.drawRect(px, py + ts - thickness, ts, thickness, { fill: color, parallax: 1 });
    if (info.edges.west) renderer.drawRect(px, py, thickness, ts, { fill: color, parallax: 1 });
    if (info.edges.east) renderer.drawRect(px + ts - thickness, py, thickness, ts, { fill: color, parallax: 1 });
  };
  Tilemap.prototype.loadData = function (data) {
    // data: 二維陣列（單層）或 {layers:[二維陣列,...]}
    var layerArrays = Array.isArray(data) && Array.isArray(data[0]) && !Array.isArray(data[0][0])
      ? [data] : (data.layers || []);
    var self = this;
    layerArrays.forEach(function (rows, li) {
      while (self.layers.length <= li) self.addLayer();
      rows.forEach(function (row, y) {
        if (typeof row === 'string') {
          row.split('').forEach(function (ch, x) {
            self.setTile(x, y, self.charToTileId(ch), li);
          });
        } else {
          row.forEach(function (id, x) { self.setTile(x, y, id, li); });
        }
      });
    });
    return this;
  };
  Tilemap.prototype.charToTileId = function (ch) {
    var map = {
      '.': 1, '~': 2, '#': 3, '=': 4, 's': 5, '*': 6, 'L': 7, 'd': 8,
      'B': 9, 'i': 10, 'T': 11, 'p': 12, 'm': 13, 'O': 14, 'G': 15,
      '%': 16, 'H': 17, 'D': 18, '^': 19, 'v': 20, ' ': 0, '0': 0
    };
    return map[ch] == null ? 0 : map[ch];
  };
  Tilemap.prototype.fromLevel = function (levelData) {
    // 整合關卡資料：{width,height,tileSize,layers/tiles,properties,spawn,entities,...}
    if (!levelData) return this;
    if (levelData.width) this.width = levelData.width;
    if (levelData.height) this.height = levelData.height;
    if (levelData.tileSize) this.tileSize = levelData.tileSize;
    if (levelData.properties) {
      var self = this;
      Object.keys(levelData.properties).forEach(function (id) {
        self.registerTile(id, levelData.properties[id]);
      });
    }
    this.layers = [];
    var data = levelData.layers || levelData.tiles || levelData.data;
    if (data) {
      // 若是字串列（單層 ['..','#..'] 或多層 [['..'],['#..']]），由資料推斷尺寸
      if (Array.isArray(data) && typeof data[0] === 'string') {
        data = [data];
      }
      if (Array.isArray(data) && Array.isArray(data[0]) && typeof data[0][0] === 'string') {
        if (!levelData.height) this.height = data[0].length;
        if (!levelData.width) {
          this.width = Math.max.apply(null, data[0].map(function (r) { return r.length; }));
        }
      }
      this.loadData(Array.isArray(data) && data.layers ? data : { layers: data });
    } else {
      this.addLayer('地面', levelData.fill || 1);
    }
    this.spawn = levelData.spawn || null;
    this.entities = levelData.entities || [];
    this.levelName = levelData.name || '';
    this._spriteCache = {};
    return this;
  };
  Tilemap.fromLevel = function (levelData) {
    var map = new Tilemap({
      width: (levelData && levelData.width) || 32,
      height: (levelData && levelData.height) || 32,
      tileSize: (levelData && levelData.tileSize) || 32,
      layers: 0
    });
    map.layers = [];
    return map.fromLevel(levelData);
  };
  Tilemap.prototype.serialize = function () {
    return {
      width: this.width, height: this.height, tileSize: this.tileSize,
      seed: this.seed, autotileMode: this.autotileMode,
      layers: this.layers.map(function (layer) {
        return { name: layer.name, visible: layer.visible, opacity: layer.opacity,
          data: Array.from(layer.data) };
      }),
      properties: this.properties
    };
  };
  Tilemap.deserialize = function (data) {
    var map = new Tilemap({
      width: data.width, height: data.height, tileSize: data.tileSize,
      seed: data.seed, autotileMode: data.autotileMode, layers: 0,
      properties: data.properties
    });
    map.layers = [];
    (data.layers || []).forEach(function (layerData) {
      var layer = map.addLayer(layerData.name);
      layer.visible = layerData.visible !== false;
      layer.opacity = layerData.opacity == null ? 1 : layerData.opacity;
      layer.data.set(layerData.data || []);
    });
    return map;
  };
  Tilemap.prototype.countTiles = function (id, layer) {
    var n = 0;
    var layersToCheck = layer == null ? this.layers : [this.layers[layer]];
    layersToCheck.forEach(function (l) {
      if (!l) return;
      for (var i = 0; i < l.data.length; i++) if (l.data[i] === id) n++;
    });
    return n;
  };
  Tilemap.prototype.findTiles = function (id, layer) {
    var found = [];
    var l = this.layers[layer || 0];
    if (!l) return found;
    for (var y = 0; y < this.height; y++) {
      for (var x = 0; x < this.width; x++) {
        if (l.data[y * this.width + x] === id) found.push({ x: x, y: y });
      }
    }
    return found;
  };
  Tilemap.prototype.collisionRectsIn = function (worldRect) {
    // 回傳範圍內實心磚的世界矩形，供物理引擎使用
    var rects = [];
    var minX = Math.floor(worldRect.x / this.tileSize);
    var minY = Math.floor(worldRect.y / this.tileSize);
    var maxX = Math.floor((worldRect.x + worldRect.width) / this.tileSize);
    var maxY = Math.floor((worldRect.y + worldRect.height) / this.tileSize);
    for (var y = minY; y <= maxY; y++) {
      for (var x = minX; x <= maxX; x++) {
        if (this.isSolid(x, y)) {
          rects.push({ x: x * this.tileSize, y: y * this.tileSize,
            width: this.tileSize, height: this.tileSize, tileX: x, tileY: y });
        }
      }
    }
    return rects;
  };
  Tilemap.prototype.raycast = function (x0, y0, x1, y1, step) {
    // 沿線取樣找第一個實心磚（世界座標）
    var distance = dist(x0, y0, x1, y1);
    var steps = Math.max(1, Math.ceil(distance / (step || this.tileSize / 4)));
    for (var i = 0; i <= steps; i++) {
      var t = i / steps;
      var x = lerp(x0, x1, t), y = lerp(y0, y1, t);
      var tile = this.worldToTile(x, y);
      if (this.isSolid(tile.x, tile.y)) {
        return { hit: true, x: x, y: y, tileX: tile.x, tileY: tile.y, distance: distance * t, t: t };
      }
    }
    return { hit: false, x: x1, y: y1, distance: distance, t: 1 };
  };
  Tilemap.prototype.hasLineOfSight = function (x0, y0, x1, y1) {
    return !this.raycast(x0, y0, x1, y1).hit;
  };

  // ============================================================
  // 視差 Parallax
  // ============================================================
  function ParallaxLayer(opts) {
    opts = opts || {};
    this.name = opts.name || '視差層';
    this.factor = opts.factor == null ? 0.5 : opts.factor; // 0 固定、1 同世界
    this.factorY = opts.factorY == null ? this.factor * 0.6 : opts.factorY;
    this.kind = opts.kind || 'mountains'; // mountains/forest/clouds/stars/sprite/custom
    this.color = opts.color || '#3a4a6b';
    this.baseY = opts.baseY == null ? 0.78 : opts.baseY; // 螢幕高度比例
    this.heightRatio = opts.heightRatio || 0.42;
    this.seed = opts.seed || 1;
    this.width = opts.width || 1024;
    this.sprite = opts.sprite || null;
    this.opacity = opts.opacity == null ? 1 : opts.opacity;
    this.scrollSpeed = opts.scrollSpeed || 0; // 自動捲動（雲）
    this.scrollOffset = 0;
    this.points = null;
    this.trees = null;
    this.clouds = null;
    this.stars = null;
    this.regenerate(opts);
  }
  ParallaxLayer.prototype.regenerate = function (opts) {
    opts = opts || {};
    var h = 220;
    if (this.kind === 'mountains' || this.kind === 'hills') {
      this.points = genMountainSilhouette({
        width: this.width, height: h, seed: this.seed,
        roughness: this.kind === 'hills' ? 0.45 : 0.62,
        peakHeight: h * (this.kind === 'hills' ? 0.45 : 0.85), baseY: h
      });
      // 首尾 y 對齊以便無縫平鋪
      var avgY = (this.points[0].y + this.points[this.points.length - 1].y) / 2;
      this.points[0].y = avgY;
      this.points[this.points.length - 1].y = avgY;
    } else if (this.kind === 'forest') {
      this.trees = genForestSilhouette({ width: this.width, height: h, seed: this.seed });
    } else if (this.kind === 'clouds') {
      var rng = makeRng(this.seed);
      this.clouds = [];
      var count = opts.cloudCount || 9;
      for (var i = 0; i < count; i++) {
        this.clouds.push({
          x: rng.range(0, this.width), y: rng.range(0.04, 0.4),
          scale: rng.range(0.7, 1.7),
          sprite: genCloud({ width: rng.int(60, 110), height: rng.int(22, 34),
            seed: rng.int(1, 99999), color: this.color, alpha: 210 })
        });
      }
    } else if (this.kind === 'stars') {
      this.stars = genStarfield({ width: this.width, height: 300, count: opts.starCount || 160, seed: this.seed }).stars;
    }
    return this;
  };
  ParallaxLayer.prototype.update = function (dt) {
    this.scrollOffset = mod(this.scrollOffset + this.scrollSpeed * dt, this.width);
    return this;
  };
  ParallaxLayer.prototype.offsetFor = function (camera) {
    return {
      x: mod(camera.effectiveX() * this.factor + this.scrollOffset, this.width),
      y: camera.effectiveY() * this.factorY
    };
  };
  ParallaxLayer.prototype.tilePositions = function (camera, viewportWidth) {
    // 無限捲動：回傳需要繪製的平鋪 x 位置（螢幕空間）
    var offset = this.offsetFor(camera).x;
    var positions = [];
    var start = -offset;
    while (start > -this.width) start -= this.width;
    for (var x = start; x < viewportWidth + this.width; x += this.width) {
      positions.push(x);
    }
    return positions;
  };
  ParallaxLayer.prototype.draw = function (renderer, camera, time) {
    camera = camera || renderer.camera;
    var vw = renderer.width, vh = renderer.height;
    var baseY = vh * this.baseY - mod(camera.effectiveY() * this.factorY, vh) * 0.15;
    var layerHeight = vh * this.heightRatio;
    var positions = this.tilePositions(camera, vw);
    var self = this;
    positions.forEach(function (tileX) {
      if (self.kind === 'mountains' || self.kind === 'hills') {
        var scaled = self.points.map(function (p) {
          return { x: tileX + p.x / self.width * self.width,
            y: baseY - (220 - p.y) / 220 * layerHeight };
        });
        scaled.push({ x: tileX + self.width, y: vh + 4 });
        scaled.push({ x: tileX, y: vh + 4 });
        renderer.drawPolygon(scaled, { fill: self.color, alpha: self.opacity, parallax: null });
        if (self.snowCaps) {
          self.points.forEach(function (p, idx) {
            if (idx % 17 === 0 && p.y < 70) {
              var sx = tileX + p.x;
              var sy = baseY - (220 - p.y) / 220 * layerHeight;
              renderer.drawPolygon([
                { x: sx, y: sy }, { x: sx - 9, y: sy + 13 }, { x: sx + 9, y: sy + 13 }
              ], { fill: '#ffffff', alpha: 0.9 * self.opacity, parallax: null });
            }
          });
        }
      } else if (self.kind === 'forest') {
        renderer.drawRect(tileX, baseY, self.width, vh - baseY + 4,
          { fill: self.color, alpha: self.opacity, parallax: null });
        self.trees.forEach(function (tree) {
          var treeH = tree.height / 220 * layerHeight * 1.6;
          var tx = tileX + tree.x;
          if (tree.kind === 'pine') {
            renderer.drawPolygon([
              { x: tx + tree.width / 2, y: baseY - treeH },
              { x: tx, y: baseY + 2 }, { x: tx + tree.width, y: baseY + 2 }
            ], { fill: self.color, alpha: self.opacity, parallax: null });
          } else {
            renderer.drawCircle(tx + tree.width / 2, baseY - treeH * 0.62, tree.width * 0.55,
              { fill: self.color, alpha: self.opacity, parallax: null });
            renderer.drawRect(tx + tree.width / 2 - 2, baseY - treeH * 0.4, 4, treeH * 0.42,
              { fill: self.color, alpha: self.opacity, parallax: null });
          }
        });
      } else if (self.kind === 'clouds') {
        self.clouds.forEach(function (cloud) {
          renderer.drawSprite(cloud.sprite, tileX + cloud.x, cloud.y * vh, {
            anchorX: 0, anchorY: 0, scale: cloud.scale,
            alpha: self.opacity, parallax: null
          });
        });
      } else if (self.kind === 'stars') {
        self.stars.forEach(function (star) {
          var brightness = time == null ? star.brightness : starBrightnessAt(star, time);
          var c = parseColor(star.tint);
          c.a = Math.floor(255 * brightness * self.opacity);
          renderer.drawCircle(tileX + star.x, star.y / 300 * vh * 0.75, star.radius,
            { fill: colorToCss(c), parallax: null });
        });
      } else if ((self.kind === 'sprite' || self.kind === 'custom') && self.sprite) {
        renderer.drawSprite(self.sprite, tileX, baseY - self.sprite.height, {
          anchorX: 0, anchorY: 0, alpha: self.opacity, parallax: null
        });
      }
    });
    return this;
  };
  function ParallaxBackground(preset) {
    this.layers = [];
    if (preset) this.applyPreset(preset);
  }
  ParallaxBackground.prototype.addLayer = function (layerOrOpts) {
    var layer = layerOrOpts instanceof ParallaxLayer ? layerOrOpts : new ParallaxLayer(layerOrOpts);
    this.layers.push(layer);
    this.layers.sort(function (a, b) { return a.factor - b.factor; });
    return layer;
  };
  ParallaxBackground.prototype.applyPreset = function (preset) {
    this.layers = [];
    if (preset === 'day') {
      this.addLayer({ name: '遠山', kind: 'mountains', factor: 0.12, color: '#8fb4d8', baseY: 0.72, heightRatio: 0.5, seed: 31 });
      this.addLayer({ name: '雲', kind: 'clouds', factor: 0.2, color: '#ffffff', scrollSpeed: 6, seed: 32 });
      this.addLayer({ name: '近山', kind: 'mountains', factor: 0.32, color: '#5d8a6b', baseY: 0.82, heightRatio: 0.42, seed: 33 });
      this.addLayer({ name: '森林', kind: 'forest', factor: 0.55, color: '#33573c', baseY: 0.92, heightRatio: 0.34, seed: 34 });
    } else if (preset === 'sunset') {
      this.addLayer({ name: '遠山', kind: 'mountains', factor: 0.12, color: '#7a5a8a', baseY: 0.72, heightRatio: 0.5, seed: 41 });
      this.addLayer({ name: '雲', kind: 'clouds', factor: 0.2, color: '#ffb8a0', scrollSpeed: 4, seed: 42 });
      this.addLayer({ name: '近山', kind: 'mountains', factor: 0.32, color: '#4a3a5e', baseY: 0.84, heightRatio: 0.4, seed: 43 });
      this.addLayer({ name: '森林', kind: 'forest', factor: 0.55, color: '#2b2138', baseY: 0.94, heightRatio: 0.3, seed: 44 });
    } else if (preset === 'night') {
      this.addLayer({ name: '星空', kind: 'stars', factor: 0.05, seed: 51 });
      this.addLayer({ name: '遠山', kind: 'mountains', factor: 0.14, color: '#2c3a5c', baseY: 0.74, heightRatio: 0.48, seed: 52 });
      this.addLayer({ name: '近山', kind: 'mountains', factor: 0.34, color: '#1e2a44', baseY: 0.86, heightRatio: 0.38, seed: 53 });
      this.addLayer({ name: '森林', kind: 'forest', factor: 0.58, color: '#121c2e', baseY: 0.95, heightRatio: 0.28, seed: 54 });
    } else if (preset === 'snow') {
      var far = this.addLayer({ name: '雪山', kind: 'mountains', factor: 0.14, color: '#b8cddd', baseY: 0.74, heightRatio: 0.55, seed: 61 });
      far.snowCaps = true;
      this.addLayer({ name: '雲', kind: 'clouds', factor: 0.22, color: '#eef4fa', scrollSpeed: 9, seed: 62 });
      this.addLayer({ name: '松林', kind: 'forest', factor: 0.52, color: '#4a6b62', baseY: 0.93, heightRatio: 0.36, seed: 63 });
    } else if (preset === 'desert') {
      this.addLayer({ name: '遠丘', kind: 'hills', factor: 0.15, color: '#e0bc82', baseY: 0.78, heightRatio: 0.4, seed: 71 });
      this.addLayer({ name: '近丘', kind: 'hills', factor: 0.38, color: '#c99e5e', baseY: 0.9, heightRatio: 0.34, seed: 72 });
    } else if (preset === 'cave') {
      this.addLayer({ name: '岩壁', kind: 'mountains', factor: 0.2, color: '#332c40', baseY: 0.9, heightRatio: 0.7, seed: 81 });
      this.addLayer({ name: '近岩', kind: 'mountains', factor: 0.45, color: '#211c2c', baseY: 0.97, heightRatio: 0.5, seed: 82 });
    }
    this.preset = preset;
    return this;
  };
  ParallaxBackground.prototype.update = function (dt) {
    this.layers.forEach(function (layer) { layer.update(dt); });
    return this;
  };
  ParallaxBackground.prototype.draw = function (renderer, camera, time) {
    this.layers.forEach(function (layer) { layer.draw(renderer, camera, time); });
    return this;
  };
  var SKY_PRESETS = {
    day: ['#2e6fc2', '#6db3e8', '#bfe3f7', '#eaf7ff'],
    dawn: ['#2c3a6b', '#7a5a9e', '#e88ca0', '#ffd9a0'],
    sunset: ['#2b2a5e', '#8a4a7a', '#e86a4a', '#ffb35c'],
    night: ['#050914', '#0d1830', '#1c2f52', '#2c4470'],
    overcast: ['#5a6b7a', '#8496a6', '#aebfcc', '#d3dde6'],
    storm: ['#232a36', '#3a4556', '#57667a', '#7d8ea3'],
    underwater: ['#062a3a', '#0a4a63', '#127a94', '#2aa3b8'],
    lava: ['#1c0a08', '#4a1408', '#8a2c10', '#c85a1e'],
    sakura: ['#7ab3e0', '#b8d8f2', '#f7d9e8', '#fff0f5']
  };

  // ============================================================
  // 光照 Lighting + 可視多邊形（陰影投射，純數學可測）
  // ============================================================
  function segmentIntersection(p, p2, q, q2) {
    // 回傳交點與參數 t（沿 p->p2）、u（沿 q->q2），平行回 null
    var r = { x: p2.x - p.x, y: p2.y - p.y };
    var s = { x: q2.x - q.x, y: q2.y - q.y };
    var denom = r.x * s.y - r.y * s.x;
    if (Math.abs(denom) < 1e-12) return null;
    var qp = { x: q.x - p.x, y: q.y - p.y };
    var t = (qp.x * s.y - qp.y * s.x) / denom;
    var u = (qp.x * r.y - qp.y * r.x) / denom;
    if (t < 0 || u < 0 || u > 1) return null;
    return { x: p.x + r.x * t, y: p.y + r.y * t, t: t, u: u };
  }
  function raySegment(origin, direction, a, b) {
    var end = { x: origin.x + direction.x, y: origin.y + direction.y };
    var hit = segmentIntersection(origin, end, a, b);
    if (!hit) return null;
    hit.distance = hit.t; // direction 為單位向量時即距離
    return hit;
  }
  function computeVisibilityPolygon(origin, segments, radius, opts) {
    // 對每條線段端點射出三條微偏移光線，取最近交點，依角度排序成可視多邊形
    opts = opts || {};
    radius = radius || 400;
    var angles = [];
    var epsilon = opts.epsilon == null ? 0.0001 : opts.epsilon;
    (segments || []).forEach(function (seg) {
      [seg.a || { x: seg.x1, y: seg.y1 }, seg.b || { x: seg.x2, y: seg.y2 }].forEach(function (pt) {
        var ang = Math.atan2(pt.y - origin.y, pt.x - origin.x);
        angles.push(ang - epsilon, ang, ang + epsilon);
      });
    });
    if (opts.bounds) {
      var b = opts.bounds;
      [[b.x, b.y], [b.x + b.width, b.y], [b.x + b.width, b.y + b.height], [b.x, b.y + b.height]]
        .forEach(function (corner) {
          angles.push(Math.atan2(corner[1] - origin.y, corner[0] - origin.x));
        });
    }
    // 額外均勻取樣，確保無遮蔽時多邊形接近圓形
    var extraRays = opts.extraRays == null ? 24 : opts.extraRays;
    for (var i = 0; i < extraRays; i++) angles.push((i / extraRays) * TAU);
    if (opts.cone) {
      // 手電筒錐形：只保留錐內角度並加入錐邊界
      var half = opts.cone.halfAngle;
      var center = opts.cone.angle;
      angles = angles.filter(function (ang) {
        return Math.abs(angleDiff(center, ang)) <= half + epsilon;
      });
      angles.push(center - half, center + half);
      for (i = 0; i <= 12; i++) angles.push(center - half + (i / 12) * half * 2);
    }
    // 正規化角度到同一區間再排序，避免 2π 附近的角度排到最後造成多邊形自交
    var angleBase = opts.cone ? opts.cone.angle : 0;
    angles = angles.map(function (ang) { return angleBase + angleDiff(angleBase, ang); });
    var points = [];
    angles.forEach(function (ang) {
      var dir = { x: Math.cos(ang), y: Math.sin(ang) };
      var nearest = null;
      (segments || []).forEach(function (seg) {
        var a = seg.a || { x: seg.x1, y: seg.y1 };
        var b = seg.b || { x: seg.x2, y: seg.y2 };
        var hit = raySegment(origin, dir, a, b);
        if (hit && hit.distance <= radius && (!nearest || hit.distance < nearest.distance)) {
          nearest = hit;
        }
      });
      if (nearest) {
        points.push({ x: nearest.x, y: nearest.y, angle: ang, distance: nearest.distance });
      } else {
        points.push({
          x: origin.x + dir.x * radius, y: origin.y + dir.y * radius,
          angle: ang, distance: radius
        });
      }
    });
    points.sort(function (a, b) { return a.angle - b.angle; });
    // 去除幾乎重合的點
    var deduped = [];
    points.forEach(function (p) {
      var last = deduped[deduped.length - 1];
      if (!last || dist2(p.x, p.y, last.x, last.y) > 0.01) deduped.push(p);
    });
    if (opts.cone) {
      // 錐形多邊形需包含光源原點，否則只剩弧形帽蓋
      deduped.unshift({ x: origin.x, y: origin.y, angle: opts.cone.angle, distance: 0 });
    }
    return deduped;
  }
  function pointInPolygon(point, polygon) {
    var inside = false;
    for (var i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
      var xi = polygon[i].x, yi = polygon[i].y;
      var xj = polygon[j].x, yj = polygon[j].y;
      var intersects = ((yi > point.y) !== (yj > point.y)) &&
        (point.x < (xj - xi) * (point.y - yi) / (yj - yi) + xi);
      if (intersects) inside = !inside;
    }
    return inside;
  }
  function polygonArea(polygon) {
    var area = 0;
    for (var i = 0; i < polygon.length; i++) {
      var a = polygon[i], b = polygon[(i + 1) % polygon.length];
      area += a.x * b.y - b.x * a.y;
    }
    return Math.abs(area / 2);
  }
  function occluderSegmentsFromTilemap(tilemap, rect) {
    // 只為實心磚的外露邊產生線段，減少光線數量
    var segments = [];
    var minX = rect ? Math.floor(rect.x / tilemap.tileSize) : 0;
    var minY = rect ? Math.floor(rect.y / tilemap.tileSize) : 0;
    var maxX = rect ? Math.floor((rect.x + rect.width) / tilemap.tileSize) : tilemap.width - 1;
    var maxY = rect ? Math.floor((rect.y + rect.height) / tilemap.tileSize) : tilemap.height - 1;
    minX = clamp(minX, 0, tilemap.width - 1);
    minY = clamp(minY, 0, tilemap.height - 1);
    maxX = clamp(maxX, 0, tilemap.width - 1);
    maxY = clamp(maxY, 0, tilemap.height - 1);
    var ts = tilemap.tileSize;
    for (var y = minY; y <= maxY; y++) {
      for (var x = minX; x <= maxX; x++) {
        if (!tilemap.isOpaque(x, y) && !tilemap.isSolid(x, y)) continue;
        var px = x * ts, py = y * ts;
        if (!tilemap.isSolid(x, y - 1)) segments.push({ a: { x: px, y: py }, b: { x: px + ts, y: py } });
        if (!tilemap.isSolid(x, y + 1)) segments.push({ a: { x: px, y: py + ts }, b: { x: px + ts, y: py + ts } });
        if (!tilemap.isSolid(x - 1, y)) segments.push({ a: { x: px, y: py }, b: { x: px, y: py + ts } });
        if (!tilemap.isSolid(x + 1, y)) segments.push({ a: { x: px + ts, y: py }, b: { x: px + ts, y: py + ts } });
      }
    }
    return segments;
  }
  function mergeCollinearSegments(segments) {
    // 合併共線相鄰線段（簡化版：水平/垂直同線合併），降低光線成本
    var horizontals = {};
    var verticals = {};
    var others = [];
    segments.forEach(function (seg) {
      if (Math.abs(seg.a.y - seg.b.y) < 0.001) {
        var key = 'h' + seg.a.y;
        horizontals[key] = horizontals[key] || [];
        horizontals[key].push([Math.min(seg.a.x, seg.b.x), Math.max(seg.a.x, seg.b.x)]);
      } else if (Math.abs(seg.a.x - seg.b.x) < 0.001) {
        var vkey = 'v' + seg.a.x;
        verticals[vkey] = verticals[vkey] || [];
        verticals[vkey].push([Math.min(seg.a.y, seg.b.y), Math.max(seg.a.y, seg.b.y)]);
      } else {
        others.push(seg);
      }
    });
    function mergeIntervals(intervals) {
      intervals.sort(function (a, b) { return a[0] - b[0]; });
      var merged = [];
      intervals.forEach(function (interval) {
        var last = merged[merged.length - 1];
        if (last && interval[0] <= last[1] + 0.001) last[1] = Math.max(last[1], interval[1]);
        else merged.push(interval.slice());
      });
      return merged;
    }
    var out = others.slice();
    Object.keys(horizontals).forEach(function (key) {
      var y = parseFloat(key.slice(1));
      mergeIntervals(horizontals[key]).forEach(function (interval) {
        out.push({ a: { x: interval[0], y: y }, b: { x: interval[1], y: y } });
      });
    });
    Object.keys(verticals).forEach(function (key) {
      var x = parseFloat(key.slice(1));
      mergeIntervals(verticals[key]).forEach(function (interval) {
        out.push({ a: { x: x, y: interval[0] }, b: { x: x, y: interval[1] } });
      });
    });
    return out;
  }

  function Light(opts) {
    opts = opts || {};
    this.x = opts.x || 0;
    this.y = opts.y || 0;
    this.radius = opts.radius || 180;
    this.intensity = opts.intensity == null ? 1 : opts.intensity;
    this.color = opts.color || '#ffd9a0';
    this.flicker = opts.flicker || 0;       // 0..1 閃爍幅度
    this.flickerSpeed = opts.flickerSpeed || 9;
    this.seed = opts.seed || Math.random() * 1000;
    this.cone = opts.cone || null;          // {angle, halfAngle}
    this.castShadow = opts.castShadow !== false;
    this.enabled = opts.enabled !== false;
    this.pulse = opts.pulse || 0;
    this.time = 0;
  }
  Light.prototype.update = function (dt) {
    this.time += dt;
    return this;
  };
  Light.prototype.currentRadius = function () {
    var r = this.radius;
    if (this.flicker > 0) {
      var n = valueNoise(this.time * this.flickerSpeed, this.seed, 777);
      r *= 1 + (n - 0.5) * 2 * this.flicker * 0.22;
    }
    if (this.pulse > 0) r *= 1 + Math.sin(this.time * 2.4) * this.pulse * 0.12;
    return Math.max(1, r);
  };
  Light.prototype.currentIntensity = function () {
    var value = this.intensity;
    if (this.flicker > 0) {
      var n = valueNoise(this.seed, this.time * this.flickerSpeed * 1.3, 555);
      value *= 1 + (n - 0.5) * 2 * this.flicker * 0.3;
    }
    return clamp(value, 0, 2);
  };
  Light.prototype.falloffAt = function (distance) {
    var r = this.currentRadius();
    if (distance >= r) return 0;
    var t = 1 - distance / r;
    return t * t * (3 - 2 * t) * this.currentIntensity();
  };
  Light.prototype.illuminationAt = function (x, y) {
    var d = dist(this.x, this.y, x, y);
    if (this.cone) {
      var ang = Math.atan2(y - this.y, x - this.x);
      var diff = Math.abs(angleDiff(this.cone.angle, ang));
      if (diff > this.cone.halfAngle) return 0;
      var coneFade = 1 - smoothstep(this.cone.halfAngle * 0.65, this.cone.halfAngle, diff);
      return this.falloffAt(d) * coneFade;
    }
    return this.falloffAt(d);
  };

  function LightingSystem(opts) {
    opts = opts || {};
    this.ambient = opts.ambient == null ? 0.35 : opts.ambient; // 0 全黑、1 全亮
    this.ambientColor = opts.ambientColor || '#1a2340';
    this.lights = [];
    this.occluders = opts.occluders || [];
    this.enabled = opts.enabled !== false;
    this.timeOfDay = opts.timeOfDay == null ? 12 : opts.timeOfDay; // 0..24
    this._lightCanvas = null;
  }
  LightingSystem.prototype.addLight = function (lightOrOpts) {
    var light = lightOrOpts instanceof Light ? lightOrOpts : new Light(lightOrOpts);
    this.lights.push(light);
    return light;
  };
  LightingSystem.prototype.removeLight = function (light) {
    var idx = this.lights.indexOf(light);
    if (idx >= 0) this.lights.splice(idx, 1);
    return idx >= 0;
  };
  LightingSystem.prototype.clearLights = function () {
    this.lights.length = 0;
    return this;
  };
  LightingSystem.prototype.setOccludersFromTilemap = function (tilemap, rect) {
    this.occluders = mergeCollinearSegments(occluderSegmentsFromTilemap(tilemap, rect));
    return this.occluders;
  };
  LightingSystem.prototype.update = function (dt) {
    this.lights.forEach(function (light) { light.update(dt); });
    return this;
  };
  LightingSystem.prototype.setTimeOfDay = function (hour) {
    this.timeOfDay = mod(hour, 24);
    // 依時刻推算環境光：正午最亮、午夜最暗，黃昏偏橘、夜晚偏藍
    var sun = Math.sin((this.timeOfDay - 6) / 12 * Math.PI); // 6 時日出、18 時日落
    this.ambient = clamp(0.12 + Math.max(0, sun) * 0.88, 0.08, 1);
    if (this.timeOfDay > 16.5 && this.timeOfDay < 19.5) this.ambientColor = '#5e3a4a';
    else if (sun <= 0.05) this.ambientColor = '#141c36';
    else if (this.timeOfDay < 8.5) this.ambientColor = '#3a4a6e';
    else this.ambientColor = '#2c3a52';
    return this;
  };
  LightingSystem.prototype.darknessAlpha = function () {
    return clamp(1 - this.ambient, 0, 0.96);
  };
  LightingSystem.prototype.illuminationAt = function (x, y, useOcclusion) {
    var total = this.ambient;
    var self = this;
    this.lights.forEach(function (light) {
      if (!light.enabled) return;
      var value = light.illuminationAt(x, y);
      if (value <= 0) return;
      if (useOcclusion && light.castShadow && self.occluders.length) {
        var blocked = self.occluders.some(function (seg) {
          var hit = segmentIntersection({ x: light.x, y: light.y }, { x: x, y: y }, seg.a, seg.b);
          return hit && hit.t > 0.001 && hit.t < 0.999;
        });
        if (blocked) return;
      }
      total += value;
    });
    return clamp(total, 0, 1.6);
  };
  LightingSystem.prototype.visibilityFor = function (light) {
    return computeVisibilityPolygon(
      { x: light.x, y: light.y },
      light.castShadow ? this.occluders : [],
      light.currentRadius(),
      { cone: light.cone }
    );
  };
  LightingSystem.prototype.composeLightmap = function (width, height, camera, cellSize) {
    // 純邏輯光照圖：回傳每格亮度（0..1.6），供除錯/小地圖/ headless 測試
    var cell = cellSize || 16;
    var cols = Math.ceil(width / cell);
    var rows = Math.ceil(height / cell);
    var data = new Float32Array(cols * rows);
    for (var row = 0; row < rows; row++) {
      for (var col = 0; col < cols; col++) {
        var screenX = (col + 0.5) * cell;
        var screenY = (row + 0.5) * cell;
        var world = camera ? camera.screenToWorld(screenX, screenY) : { x: screenX, y: screenY };
        data[row * cols + col] = this.illuminationAt(world.x, world.y, false);
      }
    }
    return { data: data, cols: cols, rows: rows, cellSize: cell };
  };
  LightingSystem.prototype.draw = function (renderer) {
    if (!this.enabled) return this;
    var darkness = this.darknessAlpha();
    if (darkness <= 0.01 && !this.lights.length) return this;
    if (!renderer.ctx || !HAS_DOC) {
      renderer._record({ type: 'lighting', darkness: darkness, lights: this.lights.length });
      renderer.stats.drawCalls++;
      return this;
    }
    var w = renderer.width, h = renderer.height;
    if (!this._lightCanvas) this._lightCanvas = document.createElement('canvas');
    var canvas = this._lightCanvas;
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    var lctx = canvas.getContext('2d');
    lctx.save();
    lctx.globalCompositeOperation = 'source-over';
    var ambient = parseColor(this.ambientColor);
    ambient.a = Math.floor(255 * darkness);
    lctx.fillStyle = colorToCss(ambient);
    lctx.fillRect(0, 0, w, h);
    // 以 destination-out 挖出光照範圍
    lctx.globalCompositeOperation = 'destination-out';
    var camera = renderer.camera;
    var self = this;
    this.lights.forEach(function (light) {
      if (!light.enabled) return;
      var screen = camera.worldToScreen(light.x, light.y);
      var radiusPx = light.currentRadius() * camera.zoom;
      if (screen.x + radiusPx < 0 || screen.y + radiusPx < 0 ||
          screen.x - radiusPx > w || screen.y - radiusPx > h) return;
      lctx.save();
      if (light.castShadow && self.occluders.length) {
        var polygon = self.visibilityFor(light);
        lctx.beginPath();
        polygon.forEach(function (p, i) {
          var sp = camera.worldToScreen(p.x, p.y);
          if (i === 0) lctx.moveTo(sp.x, sp.y);
          else lctx.lineTo(sp.x, sp.y);
        });
        lctx.closePath();
        lctx.clip();
      } else if (light.cone) {
        lctx.beginPath();
        lctx.moveTo(screen.x, screen.y);
        lctx.arc(screen.x, screen.y, radiusPx,
          light.cone.angle - light.cone.halfAngle - camera.effectiveRotation(),
          light.cone.angle + light.cone.halfAngle - camera.effectiveRotation());
        lctx.closePath();
        lctx.clip();
      }
      var grad = lctx.createRadialGradient(screen.x, screen.y, 0, screen.x, screen.y, radiusPx);
      var strength = clamp(light.currentIntensity(), 0, 1);
      grad.addColorStop(0, 'rgba(0,0,0,' + strength + ')');
      grad.addColorStop(0.55, 'rgba(0,0,0,' + (strength * 0.72) + ')');
      grad.addColorStop(1, 'rgba(0,0,0,0)');
      lctx.fillStyle = grad;
      lctx.fillRect(screen.x - radiusPx, screen.y - radiusPx, radiusPx * 2, radiusPx * 2);
      lctx.restore();
    });
    lctx.restore();
    var ctx = renderer.ctx;
    ctx.save();
    ctx.setTransform(renderer.resolutionScale, 0, 0, renderer.resolutionScale, 0, 0);
    ctx.drawImage(canvas, 0, 0);
    // 光源色暈（加色混合）
    ctx.globalCompositeOperation = 'lighter';
    this.lights.forEach(function (light) {
      if (!light.enabled) return;
      var screen = camera.worldToScreen(light.x, light.y);
      var radiusPx = light.currentRadius() * camera.zoom * 0.55;
      var color = parseColor(light.color);
      var grad = ctx.createRadialGradient(screen.x, screen.y, 0, screen.x, screen.y, radiusPx);
      color.a = Math.floor(90 * clamp(light.currentIntensity(), 0, 1) * darkness);
      grad.addColorStop(0, colorToCss(color));
      color.a = 0;
      grad.addColorStop(1, colorToCss(color));
      ctx.fillStyle = grad;
      ctx.fillRect(screen.x - radiusPx, screen.y - radiusPx, radiusPx * 2, radiusPx * 2);
    });
    ctx.restore();
    renderer.stats.drawCalls += 1 + this.lights.length;
    return this;
  };
  function makeFlashlight(x, y, angle, opts) {
    opts = opts || {};
    return new Light({
      x: x, y: y, radius: opts.radius || 320,
      intensity: opts.intensity == null ? 1.15 : opts.intensity,
      color: opts.color || '#fff3c4',
      cone: { angle: angle || 0, halfAngle: opts.halfAngle || 0.42 },
      castShadow: opts.castShadow !== false
    });
  }
  function makeTorch(x, y, opts) {
    opts = opts || {};
    return new Light({
      x: x, y: y, radius: opts.radius || 150,
      intensity: opts.intensity == null ? 0.95 : opts.intensity,
      color: opts.color || '#ffb35c', flicker: opts.flicker == null ? 0.7 : opts.flicker,
      flickerSpeed: 11
    });
  }

  // ============================================================
  // 後製效果 PostFX（參數邏輯純函式 + ctx 繪製守衛）
  // ============================================================
  var COLOR_GRADE_PRESETS = {
    none: { brightness: 0, contrast: 1, saturation: 1, tint: null, tintStrength: 0 },
    sepia: { brightness: 0.02, contrast: 1.05, saturation: 0.55, tint: '#c8a165', tintStrength: 0.45, matrix: 'sepia' },
    noir: { brightness: -0.02, contrast: 1.35, saturation: 0, tint: null, tintStrength: 0 },
    sunset: { brightness: 0.03, contrast: 1.08, saturation: 1.25, tint: '#ff9a5c', tintStrength: 0.28 },
    underwater: { brightness: -0.04, contrast: 0.95, saturation: 0.85, tint: '#1e7a94', tintStrength: 0.42 },
    night: { brightness: -0.18, contrast: 1.05, saturation: 0.7, tint: '#2c4470', tintStrength: 0.4 },
    autumn: { brightness: 0.01, contrast: 1.06, saturation: 1.3, tint: '#e07a2f', tintStrength: 0.22 },
    winter: { brightness: 0.05, contrast: 0.98, saturation: 0.72, tint: '#bcd8f2', tintStrength: 0.3 },
    toxic: { brightness: 0, contrast: 1.12, saturation: 1.35, tint: '#7ac74f', tintStrength: 0.3 },
    dream: { brightness: 0.09, contrast: 0.88, saturation: 1.15, tint: '#f2c4e0', tintStrength: 0.24 },
    horror: { brightness: -0.12, contrast: 1.28, saturation: 0.45, tint: '#3a5e4a', tintStrength: 0.35 },
    golden: { brightness: 0.05, contrast: 1.1, saturation: 1.32, tint: '#ffd166', tintStrength: 0.2 }
  };
  function gradePixel(color, preset) {
    var params = typeof preset === 'string' ? (COLOR_GRADE_PRESETS[preset] || COLOR_GRADE_PRESETS.none) : (preset || {});
    var c = parseColor(color);
    var r = c.r / 255, g = c.g / 255, b = c.b / 255;
    if (params.matrix === 'sepia') {
      var sr = clamp(0.393 * r + 0.769 * g + 0.189 * b, 0, 1);
      var sg = clamp(0.349 * r + 0.686 * g + 0.168 * b, 0, 1);
      var sb = clamp(0.272 * r + 0.534 * g + 0.131 * b, 0, 1);
      r = sr; g = sg; b = sb;
    }
    var gray = 0.299 * r + 0.587 * g + 0.114 * b;
    var sat = params.saturation == null ? 1 : params.saturation;
    r = gray + (r - gray) * sat;
    g = gray + (g - gray) * sat;
    b = gray + (b - gray) * sat;
    var contrast = params.contrast == null ? 1 : params.contrast;
    r = (r - 0.5) * contrast + 0.5;
    g = (g - 0.5) * contrast + 0.5;
    b = (b - 0.5) * contrast + 0.5;
    var brightness = params.brightness || 0;
    r += brightness; g += brightness; b += brightness;
    var out = rgba(r * 255, g * 255, b * 255, c.a);
    if (params.tint && params.tintStrength) {
      var tinted = mixColor(out, parseColor(params.tint), params.tintStrength * 0.55);
      tinted.a = c.a;
      return tinted;
    }
    return out;
  }
  function PostFX(opts) {
    opts = opts || {};
    this.vignette = opts.vignette == null ? 0 : opts.vignette;       // 0..1
    this.vignetteColor = opts.vignetteColor || '#000000';
    this.scanlines = opts.scanlines == null ? 0 : opts.scanlines;    // 0..1
    this.scanlineSpacing = opts.scanlineSpacing || 3;
    this.crtCurvature = opts.crtCurvature || 0;                      // 0..1 參數（近似）
    this.chromaticAberration = opts.chromaticAberration || 0;        // 像素偏移
    this.pixelate = opts.pixelate || 1;                              // >1 馬賽克倍率
    this.bloomThreshold = opts.bloomThreshold == null ? 0.72 : opts.bloomThreshold;
    this.bloomIntensity = opts.bloomIntensity || 0;
    this.colorGrade = opts.colorGrade || 'none';
    this.letterbox = opts.letterbox || 0;                            // 0..0.5 比例
    this.flashColor = '#ffffff';
    this.flashAlpha = 0;
    this.flashDecay = 2.4;
    this.fadeAlpha = 0;
    this.fadeColor = '#000000';
    this.fadeTarget = 0;
    this.fadeSpeed = 1.6;
    this.grain = opts.grain || 0;
    this.time = 0;
    this._grainSeed = 99;
  }
  PostFX.prototype.setPreset = function (name) {
    var presets = {
      none: { vignette: 0, scanlines: 0, chromaticAberration: 0, pixelate: 1, bloomIntensity: 0, colorGrade: 'none', grain: 0 },
      retro: { vignette: 0.55, scanlines: 0.5, crtCurvature: 0.35, chromaticAberration: 2, pixelate: 1, colorGrade: 'sepia', grain: 0.18 },
      crt: { vignette: 0.7, scanlines: 0.75, crtCurvature: 0.6, chromaticAberration: 3, colorGrade: 'none', grain: 0.1 },
      cinematic: { vignette: 0.45, letterbox: 0.11, colorGrade: 'sunset', bloomIntensity: 0.35 },
      horror: { vignette: 0.85, colorGrade: 'horror', grain: 0.32, chromaticAberration: 1 },
      dreamy: { vignette: 0.3, colorGrade: 'dream', bloomIntensity: 0.6 },
      underwater: { vignette: 0.5, colorGrade: 'underwater', chromaticAberration: 2 },
      pixel: { pixelate: 4, scanlines: 0.22, vignette: 0.35 }
    };
    var preset = presets[name];
    if (!preset) return false;
    Object.assign(this, preset);
    this.presetName = name;
    return true;
  };
  PostFX.prototype.flash = function (color, strength) {
    this.flashColor = color || '#ffffff';
    this.flashAlpha = clamp(strength == null ? 0.85 : strength, 0, 1);
    return this;
  };
  PostFX.prototype.fadeTo = function (alpha, color, speed) {
    this.fadeTarget = clamp(alpha, 0, 1);
    if (color) this.fadeColor = color;
    if (speed) this.fadeSpeed = speed;
    return this;
  };
  PostFX.prototype.fadeOut = function (color, speed) { return this.fadeTo(1, color, speed); };
  PostFX.prototype.fadeIn = function (speed) { return this.fadeTo(0, null, speed); };
  PostFX.prototype.isFading = function () {
    return Math.abs(this.fadeAlpha - this.fadeTarget) > 0.001;
  };
  PostFX.prototype.update = function (dt) {
    this.time += dt;
    if (this.flashAlpha > 0) {
      this.flashAlpha = Math.max(0, this.flashAlpha - this.flashDecay * dt);
    }
    if (this.isFading()) {
      var direction = sign(this.fadeTarget - this.fadeAlpha);
      this.fadeAlpha = clamp(this.fadeAlpha + direction * this.fadeSpeed * dt, 0, 1);
      if ((direction > 0 && this.fadeAlpha >= this.fadeTarget) ||
          (direction < 0 && this.fadeAlpha <= this.fadeTarget)) {
        this.fadeAlpha = this.fadeTarget;
      }
    }
    return this;
  };
  PostFX.prototype.chromaticOffsets = function () {
    var amount = this.chromaticAberration;
    return {
      red: { x: -amount, y: 0 },
      green: { x: 0, y: 0 },
      blue: { x: amount, y: 0 }
    };
  };
  PostFX.prototype.crtDistort = function (u, v) {
    // UV 桶形失真（純數學，可供 shader 或取樣使用）
    var k = this.crtCurvature * 0.32;
    var cx = u - 0.5, cy = v - 0.5;
    var r2 = cx * cx + cy * cy;
    var factor = 1 + k * r2;
    return { u: 0.5 + cx * factor, v: 0.5 + cy * factor };
  };
  PostFX.prototype.pixelateSize = function (width, height) {
    var factor = Math.max(1, this.pixelate);
    return {
      width: Math.max(1, Math.floor(width / factor)),
      height: Math.max(1, Math.floor(height / factor)),
      factor: factor
    };
  };
  PostFX.prototype.bloomConfig = function () {
    return {
      threshold: clamp(this.bloomThreshold, 0, 1),
      intensity: clamp(this.bloomIntensity, 0, 2),
      passes: this.bloomIntensity > 0.5 ? 3 : (this.bloomIntensity > 0 ? 2 : 0),
      radius: 4 + this.bloomIntensity * 10
    };
  };
  PostFX.prototype.isBloomPixel = function (color) {
    return luminance(color) >= this.bloomThreshold;
  };
  PostFX.prototype.apply = function (renderer) {
    var w = renderer.width, h = renderer.height;
    if (!renderer.ctx) {
      renderer._record({
        type: 'postfx', vignette: this.vignette, scanlines: this.scanlines,
        chromaticAberration: this.chromaticAberration, pixelate: this.pixelate,
        colorGrade: this.colorGrade, flashAlpha: this.flashAlpha,
        fadeAlpha: this.fadeAlpha, letterbox: this.letterbox,
        bloom: this.bloomConfig()
      });
      renderer.stats.drawCalls++;
      return this;
    }
    var ctx = renderer.ctx;
    ctx.save();
    ctx.setTransform(renderer.resolutionScale, 0, 0, renderer.resolutionScale, 0, 0);
    // 色彩分級（以色罩近似；精確分級可用 gradePixel 處理像素）
    var grade = COLOR_GRADE_PRESETS[this.colorGrade];
    if (grade && grade.tint && grade.tintStrength) {
      var tint = parseColor(grade.tint);
      tint.a = Math.floor(255 * grade.tintStrength * 0.32);
      ctx.globalCompositeOperation = 'overlay';
      ctx.fillStyle = colorToCss(tint);
      ctx.fillRect(0, 0, w, h);
      ctx.globalCompositeOperation = 'source-over';
    }
    if (grade && grade.saturation === 0) {
      ctx.globalCompositeOperation = 'saturation';
      ctx.fillStyle = '#808080';
      ctx.fillRect(0, 0, w, h);
      ctx.globalCompositeOperation = 'source-over';
    }
    // 暗角
    if (this.vignette > 0) {
      var radius = Math.sqrt(w * w + h * h) / 2;
      var grad = ctx.createRadialGradient(w / 2, h / 2, radius * (1 - this.vignette * 0.75),
        w / 2, h / 2, radius);
      var vc = parseColor(this.vignetteColor);
      vc.a = 0;
      grad.addColorStop(0, colorToCss(vc));
      vc.a = Math.floor(255 * clamp(this.vignette, 0, 1));
      grad.addColorStop(1, colorToCss(vc));
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, w, h);
    }
    // 掃描線
    if (this.scanlines > 0) {
      ctx.fillStyle = 'rgba(0,0,0,' + (clamp(this.scanlines, 0, 1) * 0.42) + ')';
      for (var y = 0; y < h; y += this.scanlineSpacing) {
        ctx.fillRect(0, y, w, 1);
      }
    }
    // 膠片噪點（稀疏取樣避免效能問題）
    if (this.grain > 0) {
      var rng = makeRng(this._grainSeed + Math.floor(this.time * 24));
      var count = Math.floor(w * h * 0.012 * this.grain);
      for (var i = 0; i < count; i++) {
        var gray = rng.int(0, 255);
        ctx.fillStyle = 'rgba(' + gray + ',' + gray + ',' + gray + ',0.16)';
        ctx.fillRect(rng.int(0, w - 1), rng.int(0, h - 1), 1, 1);
      }
    }
    // 電影黑邊
    if (this.letterbox > 0) {
      var barH = Math.floor(h * clamp(this.letterbox, 0, 0.5));
      ctx.fillStyle = '#000000';
      ctx.fillRect(0, 0, w, barH);
      ctx.fillRect(0, h - barH, w, barH);
    }
    // 閃光與淡入淡出
    if (this.flashAlpha > 0) {
      var fc = parseColor(this.flashColor);
      fc.a = Math.floor(255 * this.flashAlpha);
      ctx.fillStyle = colorToCss(fc);
      ctx.fillRect(0, 0, w, h);
    }
    if (this.fadeAlpha > 0) {
      var fade = parseColor(this.fadeColor);
      fade.a = Math.floor(255 * this.fadeAlpha);
      ctx.fillStyle = colorToCss(fade);
      ctx.fillRect(0, 0, w, h);
    }
    ctx.restore();
    renderer.stats.drawCalls++;
    return this;
  };
  PostFX.prototype.applyPixelate = function (renderer, sourceCanvas) {
    // 將來源以低解析度重繪達成馬賽克（需真實 canvas）
    if (!renderer.ctx || !sourceCanvas || this.pixelate <= 1) return false;
    var size = this.pixelateSize(renderer.width, renderer.height);
    if (!HAS_DOC) return false;
    if (!this._pixelCanvas) this._pixelCanvas = document.createElement('canvas');
    var small = this._pixelCanvas;
    small.width = size.width;
    small.height = size.height;
    var sctx = small.getContext('2d');
    sctx.imageSmoothingEnabled = false;
    sctx.drawImage(sourceCanvas, 0, 0, size.width, size.height);
    var ctx = renderer.ctx;
    ctx.save();
    ctx.setTransform(renderer.resolutionScale, 0, 0, renderer.resolutionScale, 0, 0);
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(small, 0, 0, renderer.width, renderer.height);
    ctx.restore();
    return true;
  };
  // 轉場助手：淡出 -> 回呼 -> 淡入
  function Transition(postfx) {
    this.postfx = postfx || new PostFX();
    this.state = 'idle'; // idle/fadingOut/fadingIn
    this.onMidpoint = null;
    this.onComplete = null;
  }
  Transition.prototype.start = function (onMidpoint, onComplete, opts) {
    opts = opts || {};
    this.onMidpoint = onMidpoint;
    this.onComplete = onComplete;
    this.state = 'fadingOut';
    this.postfx.fadeOut(opts.color || '#000000', opts.speed || 1.8);
    return this;
  };
  Transition.prototype.update = function (dt) {
    this.postfx.update(dt);
    if (this.state === 'fadingOut' && !this.postfx.isFading()) {
      if (this.onMidpoint) this.onMidpoint();
      this.state = 'fadingIn';
      this.postfx.fadeIn();
    } else if (this.state === 'fadingIn' && !this.postfx.isFading()) {
      this.state = 'idle';
      if (this.onComplete) this.onComplete();
    }
    return this;
  };
  Transition.prototype.isActive = function () { return this.state !== 'idle'; };

  // ============================================================
  // 文字：打字機、浮動文字（傷害數字）
  // ============================================================
  var BITMAP_FONT = (function () {
    // 3x5 點陣字型（數字與常用符號），供像素風格 HUD 使用
    var glyphs = {
      '0': ['###', '#.#', '#.#', '#.#', '###'],
      '1': ['.#.', '##.', '.#.', '.#.', '###'],
      '2': ['##.', '..#', '.#.', '#..', '###'],
      '3': ['##.', '..#', '.#.', '..#', '##.'],
      '4': ['#.#', '#.#', '###', '..#', '..#'],
      '5': ['###', '#..', '##.', '..#', '##.'],
      '6': ['.##', '#..', '##.', '#.#', '.#.'],
      '7': ['###', '..#', '.#.', '.#.', '.#.'],
      '8': ['.#.', '#.#', '.#.', '#.#', '.#.'],
      '9': ['.#.', '#.#', '.##', '..#', '##.'],
      '+': ['...', '.#.', '###', '.#.', '...'],
      '-': ['...', '...', '###', '...', '...'],
      '!': ['.#.', '.#.', '.#.', '...', '.#.'],
      '?': ['##.', '..#', '.#.', '...', '.#.'],
      '.': ['...', '...', '...', '...', '.#.'],
      ':': ['...', '.#.', '...', '.#.', '...'],
      '/': ['..#', '..#', '.#.', '#..', '#..'],
      '%': ['#.#', '..#', '.#.', '#..', '#.#'],
      ' ': ['...', '...', '...', '...', '...'],
      'A': ['.#.', '#.#', '###', '#.#', '#.#'],
      'B': ['##.', '#.#', '##.', '#.#', '##.'],
      'C': ['.##', '#..', '#..', '#..', '.##'],
      'D': ['##.', '#.#', '#.#', '#.#', '##.'],
      'E': ['###', '#..', '##.', '#..', '###'],
      'F': ['###', '#..', '##.', '#..', '#..'],
      'G': ['.##', '#..', '#.#', '#.#', '.##'],
      'H': ['#.#', '#.#', '###', '#.#', '#.#'],
      'I': ['###', '.#.', '.#.', '.#.', '###'],
      'J': ['..#', '..#', '..#', '#.#', '.#.'],
      'K': ['#.#', '#.#', '##.', '#.#', '#.#'],
      'L': ['#..', '#..', '#..', '#..', '###'],
      'M': ['#.#', '###', '###', '#.#', '#.#'],
      'N': ['#.#', '##.#'.slice(0, 3), '#.#', '#.#', '#.#'],
      'O': ['.#.', '#.#', '#.#', '#.#', '.#.'],
      'P': ['##.', '#.#', '##.', '#..', '#..'],
      'Q': ['.#.', '#.#', '#.#', '##.', '.##'],
      'R': ['##.', '#.#', '##.', '#.#', '#.#'],
      'S': ['.##', '#..', '.#.', '..#', '##.'],
      'T': ['###', '.#.', '.#.', '.#.', '.#.'],
      'U': ['#.#', '#.#', '#.#', '#.#', '###'],
      'V': ['#.#', '#.#', '#.#', '#.#', '.#.'],
      'W': ['#.#', '#.#', '###', '###', '#.#'],
      'X': ['#.#', '#.#', '.#.', '#.#', '#.#'],
      'Y': ['#.#', '#.#', '.#.', '.#.', '.#.'],
      'Z': ['###', '..#', '.#.', '#..', '###']
    };
    return { glyphs: glyphs, width: 3, height: 5, spacing: 1 };
  })();
  function measureBitmapText(text, scale) {
    var s = scale || 1;
    var str = String(text);
    if (!str.length) return { width: 0, height: BITMAP_FONT.height * s };
    return {
      width: (str.length * (BITMAP_FONT.width + BITMAP_FONT.spacing) - BITMAP_FONT.spacing) * s,
      height: BITMAP_FONT.height * s
    };
  }
  function drawBitmapText(renderer, text, x, y, opts) {
    opts = opts || {};
    var scale = opts.scale || 2;
    var color = opts.color || '#ffffff';
    var str = String(text).toUpperCase();
    var measured = measureBitmapText(str, scale);
    var startX = x;
    if (opts.align === 'center') startX = x - measured.width / 2;
    else if (opts.align === 'right') startX = x - measured.width;
    var parallax = opts.parallax === undefined ? null : opts.parallax;
    if (opts.outline) {
      var offsets = [[-1, 0], [1, 0], [0, -1], [0, 1]];
      offsets.forEach(function (off) {
        drawBitmapText(renderer, str, x + off[0] * scale * 0.5, y + off[1] * scale * 0.5,
          Object.assign({}, opts, { color: opts.outline, outline: null }));
      });
    }
    for (var i = 0; i < str.length; i++) {
      var glyph = BITMAP_FONT.glyphs[str[i]] || BITMAP_FONT.glyphs['?'];
      for (var row = 0; row < BITMAP_FONT.height; row++) {
        for (var col = 0; col < BITMAP_FONT.width; col++) {
          if (glyph[row][col] === '#') {
            renderer.drawRect(
              startX + (i * (BITMAP_FONT.width + BITMAP_FONT.spacing) + col) * scale,
              y + row * scale, scale, scale,
              { fill: color, parallax: parallax, alpha: opts.alpha });
          }
        }
      }
    }
    return measured;
  }
  function Typewriter(text, opts) {
    opts = opts || {};
    this.fullText = String(text || '');
    this.charsPerSecond = opts.charsPerSecond || 28;
    this.elapsed = 0;
    this.paused = false;
    this.onChar = opts.onChar || null;
    this._lastCount = 0;
  }
  Typewriter.prototype.setText = function (text) {
    this.fullText = String(text || '');
    this.elapsed = 0;
    this._lastCount = 0;
    return this;
  };
  Typewriter.prototype.update = function (dt) {
    if (!this.paused) this.elapsed += dt;
    var count = this.visibleCount();
    if (count > this._lastCount && this.onChar) {
      for (var i = this._lastCount; i < count; i++) this.onChar(this.fullText[i], i);
    }
    this._lastCount = count;
    return this;
  };
  Typewriter.prototype.visibleCount = function () {
    return Math.min(this.fullText.length, Math.floor(this.elapsed * this.charsPerSecond));
  };
  Typewriter.prototype.visibleText = function () {
    return this.fullText.slice(0, this.visibleCount());
  };
  Typewriter.prototype.isDone = function () {
    return this.visibleCount() >= this.fullText.length;
  };
  Typewriter.prototype.skip = function () {
    this.elapsed = this.fullText.length / this.charsPerSecond + 1;
    this._lastCount = this.fullText.length;
    return this;
  };
  Typewriter.prototype.progress = function () {
    return this.fullText.length ? this.visibleCount() / this.fullText.length : 1;
  };

  function FloatingTextManager(opts) {
    opts = opts || {};
    this.items = [];
    this.maxItems = opts.maxItems || 120;
    this.defaultLifetime = opts.lifetime || 1.1;
    this.gravity = opts.gravity == null ? 260 : opts.gravity;
  }
  FloatingTextManager.prototype.spawn = function (text, x, y, opts) {
    opts = opts || {};
    var item = {
      text: String(text), x: x, y: y,
      vx: opts.vx == null ? (Math.random() - 0.5) * 36 : opts.vx,
      vy: opts.vy == null ? -92 : opts.vy,
      gravity: opts.gravity == null ? this.gravity : opts.gravity,
      lifetime: opts.lifetime || this.defaultLifetime,
      age: 0,
      color: opts.color || '#ffffff',
      font: opts.font || 'bold 16px "Noto Sans TC", sans-serif',
      outline: opts.outline === undefined ? 'rgba(0,0,0,0.75)' : opts.outline,
      scale: opts.scale || 1,
      popScale: opts.pop === false ? 0 : 0.55,
      kind: opts.kind || 'damage'
    };
    this.items.push(item);
    if (this.items.length > this.maxItems) this.items.splice(0, this.items.length - this.maxItems);
    return item;
  };
  FloatingTextManager.prototype.spawnDamage = function (amount, x, y, opts) {
    opts = opts || {};
    var critical = !!opts.critical;
    return this.spawn((opts.prefix || '') + Math.round(amount) + (critical ? '!' : ''), x, y, {
      color: critical ? '#ffd166' : (opts.heal ? '#4ade80' : '#ffffff'),
      font: 'bold ' + (critical ? 24 : 17) + 'px "Noto Sans TC", sans-serif',
      lifetime: critical ? 1.4 : 1.05,
      vy: critical ? -128 : -92,
      kind: opts.heal ? 'heal' : 'damage'
    });
  };
  FloatingTextManager.prototype.spawnPickup = function (text, x, y) {
    return this.spawn(text, x, y, {
      color: '#a7f3d0', vy: -54, gravity: 40, lifetime: 1.5, kind: 'pickup'
    });
  };
  FloatingTextManager.prototype.update = function (dt) {
    for (var i = this.items.length - 1; i >= 0; i--) {
      var item = this.items[i];
      item.age += dt;
      item.vy += item.gravity * dt;
      item.x += item.vx * dt;
      item.y += item.vy * dt;
      item.vx *= Math.pow(0.12, dt); // 水平阻尼
      if (item.age >= item.lifetime) this.items.splice(i, 1);
    }
    return this;
  };
  FloatingTextManager.prototype.itemState = function (item) {
    var t = clamp(item.age / item.lifetime, 0, 1);
    var alpha = t < 0.65 ? 1 : 1 - (t - 0.65) / 0.35;
    var pop = item.popScale ? 1 + item.popScale * Math.max(0, 1 - item.age * 6) : 1;
    return { alpha: clamp(alpha, 0, 1), scale: item.scale * pop, progress: t };
  };
  FloatingTextManager.prototype.draw = function (renderer) {
    var self = this;
    this.items.forEach(function (item) {
      var state = self.itemState(item);
      var font = item.font.replace(/(\d+(?:\.\d+)?)px/, function (match, size) {
        return Math.max(8, Math.round(parseFloat(size) * state.scale)) + 'px';
      });
      renderer.drawText(item.text, item.x, item.y, {
        font: font, fill: item.color, stroke: item.outline, lineWidth: 3,
        align: 'center', alpha: state.alpha, parallax: 1
      });
    });
    return this;
  };
  FloatingTextManager.prototype.clear = function () {
    this.items.length = 0;
    return this;
  };
  FloatingTextManager.prototype.count = function () { return this.items.length; };

  // ============================================================
  // 小地圖 Minimap
  // ============================================================
  var MINIMAP_TILE_COLORS = {
    0: null, 1: '#5da85f', 2: '#2e7fc2', 3: '#8d9299', 4: '#a8743c',
    5: '#e6cf94', 6: '#f2f7fb', 7: '#e85d1f', 8: '#8a6242', 9: '#b05a44',
    10: '#bfe6f2', 11: '#2c5730', 12: '#c9b18a', 13: '#e9e7e2', 14: '#2b2733',
    15: '#e8b93c', 16: '#5c7350', 17: '#c48f52', 18: '#7a5230', 19: '#aab0b8', 20: '#6e737a'
  };
  function Minimap(opts) {
    opts = opts || {};
    this.x = opts.x == null ? 12 : opts.x;
    this.y = opts.y == null ? 12 : opts.y;
    this.width = opts.width || 168;
    this.height = opts.height || 168;
    this.background = opts.background || 'rgba(10,14,24,0.78)';
    this.borderColor = opts.borderColor || 'rgba(255,255,255,0.55)';
    this.showViewport = opts.showViewport !== false;
    this.showEntities = opts.showEntities !== false;
    this.fogOfWar = !!opts.fogOfWar;
    this.explored = {}; // "x,y" -> true
    this.tileColors = Object.assign({}, MINIMAP_TILE_COLORS, opts.tileColors || {});
    this.shape = opts.shape || 'rect'; // rect / circle
  }
  Minimap.prototype.mapping = function (tilemap) {
    // 純邏輯：世界座標 -> 小地圖座標的縮放與偏移（保持長寬比置中）
    var scale = Math.min(this.width / tilemap.pixelWidth(), this.height / tilemap.pixelHeight());
    var drawnW = tilemap.pixelWidth() * scale;
    var drawnH = tilemap.pixelHeight() * scale;
    return {
      scale: scale,
      offsetX: this.x + (this.width - drawnW) / 2,
      offsetY: this.y + (this.height - drawnH) / 2,
      drawnWidth: drawnW, drawnHeight: drawnH,
      tilePixel: Math.max(1, tilemap.tileSize * scale)
    };
  };
  Minimap.prototype.worldToMinimap = function (tilemap, wx, wy) {
    var m = this.mapping(tilemap);
    return { x: m.offsetX + wx * m.scale, y: m.offsetY + wy * m.scale };
  };
  Minimap.prototype.minimapToWorld = function (tilemap, mx, my) {
    var m = this.mapping(tilemap);
    return { x: (mx - m.offsetX) / m.scale, y: (my - m.offsetY) / m.scale };
  };
  Minimap.prototype.markExplored = function (tileX, tileY, radius) {
    var r = radius || 3;
    for (var y = tileY - r; y <= tileY + r; y++) {
      for (var x = tileX - r; x <= tileX + r; x++) {
        if (dist2(x, y, tileX, tileY) <= r * r) this.explored[x + ',' + y] = true;
      }
    }
    return this;
  };
  Minimap.prototype.isExplored = function (tileX, tileY) {
    return !this.fogOfWar || !!this.explored[tileX + ',' + tileY];
  };
  Minimap.prototype.exploredRatio = function (tilemap) {
    if (!this.fogOfWar) return 1;
    return clamp(Object.keys(this.explored).length / (tilemap.width * tilemap.height), 0, 1);
  };
  Minimap.prototype.draw = function (renderer, tilemap, opts) {
    opts = opts || {};
    var m = this.mapping(tilemap);
    // 背景與邊框
    if (this.shape === 'circle') {
      renderer.drawCircle(this.x + this.width / 2, this.y + this.height / 2,
        Math.min(this.width, this.height) / 2,
        { fill: this.background, stroke: this.borderColor, lineWidth: 2, parallax: null });
    } else {
      renderer.drawRect(this.x - 2, this.y - 2, this.width + 4, this.height + 4,
        { fill: this.background, stroke: this.borderColor, lineWidth: 2, parallax: null, radius: 6 });
    }
    // 地磚（合併同色橫向連續格，減少繪製次數）
    var runs = this.computeTileRuns(tilemap);
    var self = this;
    runs.forEach(function (run) {
      renderer.drawRect(
        m.offsetX + run.x * tilemap.tileSize * m.scale,
        m.offsetY + run.y * tilemap.tileSize * m.scale,
        run.length * tilemap.tileSize * m.scale + 0.5,
        tilemap.tileSize * m.scale + 0.5,
        { fill: run.color, parallax: null });
    });
    void self;
    // 實體點
    if (this.showEntities && opts.entities) {
      opts.entities.forEach(function (entity) {
        var p = self.worldToMinimap(tilemap, entity.x, entity.y);
        renderer.drawCircle(p.x, p.y, entity.minimapRadius || 2.6, {
          fill: entity.minimapColor || entity.color || '#ffd166',
          stroke: 'rgba(0,0,0,0.6)', lineWidth: 1, parallax: null
        });
      });
    }
    // 玩家（帶方向箭頭）
    if (opts.player) {
      var pp = this.worldToMinimap(tilemap, opts.player.x, opts.player.y);
      if (opts.player.angle != null) {
        var ang = opts.player.angle;
        renderer.drawPolygon([
          { x: pp.x + Math.cos(ang) * 6, y: pp.y + Math.sin(ang) * 6 },
          { x: pp.x + Math.cos(ang + 2.5) * 4.4, y: pp.y + Math.sin(ang + 2.5) * 4.4 },
          { x: pp.x + Math.cos(ang - 2.5) * 4.4, y: pp.y + Math.sin(ang - 2.5) * 4.4 }
        ], { fill: '#ffffff', stroke: 'rgba(0,0,0,0.7)', lineWidth: 1, parallax: null });
      } else {
        renderer.drawCircle(pp.x, pp.y, 3.4,
          { fill: '#ffffff', stroke: 'rgba(0,0,0,0.7)', lineWidth: 1, parallax: null });
      }
    }
    // 標記點（任務/興趣點）
    if (opts.markers) {
      opts.markers.forEach(function (marker) {
        var p = self.worldToMinimap(tilemap, marker.x, marker.y);
        var pulse = marker.pulse ? 1 + Math.sin((opts.time || 0) * 4) * 0.25 : 1;
        renderer.drawCircle(p.x, p.y, 3.2 * pulse, {
          fill: marker.color || '#e63946', stroke: '#ffffff', lineWidth: 1.2, parallax: null
        });
        if (marker.label) {
          renderer.drawText(marker.label, p.x, p.y - 6, {
            font: '10px "Noto Sans TC", sans-serif', fill: '#ffffff',
            align: 'center', stroke: 'rgba(0,0,0,0.7)', lineWidth: 2, parallax: null
          });
        }
      });
    }
    // 視口框
    if (this.showViewport && renderer.camera) {
      var rect = renderer.camera.visibleRect(0);
      var topLeft = this.worldToMinimap(tilemap, rect.x, rect.y);
      renderer.drawRect(topLeft.x, topLeft.y, rect.width * m.scale, rect.height * m.scale, {
        stroke: 'rgba(255,255,255,0.85)', lineWidth: 1.4, parallax: null
      });
    }
    if (opts.title) {
      renderer.drawText(opts.title, this.x + this.width / 2, this.y - 8, {
        font: 'bold 12px "Noto Sans TC", sans-serif', fill: '#ffffff',
        align: 'center', stroke: 'rgba(0,0,0,0.7)', lineWidth: 3, parallax: null
      });
    }
    return { runs: runs.length, mapping: m };
  };
  Minimap.prototype.computeTileRuns = function (tilemap) {
    // 純邏輯：把同色連續磚合併成橫向 run
    var runs = [];
    for (var y = 0; y < tilemap.height; y++) {
      var runColor = null;
      var runStart = 0;
      for (var x = 0; x <= tilemap.width; x++) {
        var color = null;
        if (x < tilemap.width && this.isExplored(x, y)) {
          // 取最上層非空磚的顏色
          for (var li = tilemap.layers.length - 1; li >= 0; li--) {
            var id = tilemap.getTile(x, y, li);
            if (id > 0) {
              color = this.tileColors[id] || '#888888';
              break;
            }
          }
        }
        if (color !== runColor) {
          if (runColor) runs.push({ x: runStart, y: y, length: x - runStart, color: runColor });
          runColor = color;
          runStart = x;
        }
      }
    }
    return runs;
  };

  // ============================================================
  // 天氣覆蓋層 Weather（粒子資料純邏輯 + 繪製守衛）
  // ============================================================
  var WEATHER_PRESETS = {
    clear: { kind: 'none', intensity: 0, wind: 0, fog: 0, label: '晴天' },
    rain: { kind: 'rain', intensity: 0.65, wind: -60, fog: 0.08, label: '下雨' },
    storm: { kind: 'rain', intensity: 1, wind: -190, fog: 0.16, lightning: true, label: '暴風雨' },
    snow: { kind: 'snow', intensity: 0.7, wind: 26, fog: 0.12, label: '下雪' },
    blizzard: { kind: 'snow', intensity: 1, wind: 170, fog: 0.34, label: '暴風雪' },
    fog: { kind: 'fog', intensity: 0.8, wind: 12, fog: 0.55, label: '濃霧' },
    leaves: { kind: 'leaves', intensity: 0.55, wind: 48, fog: 0, label: '落葉' },
    petals: { kind: 'petals', intensity: 0.6, wind: 36, fog: 0, label: '櫻花瓣' },
    ash: { kind: 'ash', intensity: 0.7, wind: 30, fog: 0.2, label: '火山灰' },
    embers: { kind: 'embers', intensity: 0.6, wind: 18, fog: 0.05, label: '火星' }
  };
  function WeatherOverlay(opts) {
    opts = opts || {};
    this.kind = opts.kind || 'none';
    this.intensity = opts.intensity == null ? 0.6 : opts.intensity;
    this.wind = opts.wind || 0;
    this.fogDensity = opts.fog || 0;
    this.fogColor = opts.fogColor || '#c8d4e2';
    this.width = opts.width || 960;
    this.height = opts.height || 600;
    this.maxParticles = opts.maxParticles || 900;
    this.particles = [];
    this.time = 0;
    this.lightning = !!opts.lightning;
    this.lightningTimer = 3;
    this.lightningFlash = 0;
    this.rng = makeRng(opts.seed || 2024);
    this._spawnAccumulator = 0;
    if (opts.preset) this.applyPreset(opts.preset);
  }
  WeatherOverlay.prototype.applyPreset = function (name) {
    var preset = WEATHER_PRESETS[name];
    if (!preset) return false;
    this.kind = preset.kind;
    this.intensity = preset.intensity;
    this.wind = preset.wind;
    this.fogDensity = preset.fog;
    this.lightning = !!preset.lightning;
    this.presetName = name;
    this.label = preset.label;
    if (this.kind === 'none') this.particles.length = 0;
    return true;
  };
  WeatherOverlay.prototype.setSize = function (w, h) {
    this.width = w;
    this.height = h;
    return this;
  };
  WeatherOverlay.prototype.targetCount = function () {
    if (this.kind === 'none' || this.kind === 'fog') return 0;
    var base = { rain: 650, snow: 420, leaves: 130, petals: 160, ash: 300, embers: 180 }[this.kind] || 300;
    return Math.min(this.maxParticles, Math.floor(base * clamp(this.intensity, 0, 1.4)));
  };
  WeatherOverlay.prototype.spawnParticle = function (anywhere) {
    var rng = this.rng;
    var p = {
      x: rng.range(-40, this.width + 40),
      y: anywhere ? rng.range(-20, this.height) : rng.range(-60, -6),
      vx: 0, vy: 0, size: 1, rotation: rng.range(0, TAU),
      rotationSpeed: rng.range(-2.4, 2.4),
      swayPhase: rng.range(0, TAU), swaySpeed: rng.range(0.8, 2.2),
      alpha: rng.range(0.45, 1), kind: this.kind, age: 0
    };
    if (this.kind === 'rain') {
      p.vy = rng.range(620, 940);
      p.vx = this.wind * rng.range(0.75, 1.15);
      p.size = rng.range(9, 18); // 雨絲長度
      p.alpha = rng.range(0.24, 0.55);
    } else if (this.kind === 'snow') {
      p.vy = rng.range(34, 96);
      p.vx = this.wind * rng.range(0.4, 0.9);
      p.size = rng.range(1.2, 3.6);
    } else if (this.kind === 'leaves' || this.kind === 'petals') {
      p.vy = rng.range(26, 64);
      p.vx = this.wind * rng.range(0.5, 1.1);
      p.size = rng.range(3.4, 6.4);
      p.color = this.kind === 'leaves'
        ? rng.pick(['#e07a2f', '#c85a1e', '#e8b93c', '#a85a2e'])
        : rng.pick(['#f7c8dc', '#f2a7c3', '#fde2ee']);
    } else if (this.kind === 'ash') {
      p.vy = rng.range(22, 58);
      p.vx = this.wind * rng.range(0.5, 1);
      p.size = rng.range(1, 2.6);
      p.alpha = rng.range(0.35, 0.8);
    } else if (this.kind === 'embers') {
      p.y = anywhere ? rng.range(0, this.height) : this.height + rng.range(4, 30);
      p.vy = rng.range(-88, -38);
      p.vx = this.wind * rng.range(0.3, 0.8);
      p.size = rng.range(1, 2.8);
      p.color = rng.pick(['#ffb35c', '#ff7b2f', '#ffd166']);
    }
    return p;
  };
  WeatherOverlay.prototype.update = function (dt, cameraVelocity) {
    this.time += dt;
    var target = this.targetCount();
    // 平滑增減粒子數，避免切換天氣時突兀
    var spawnRate = 420;
    this._spawnAccumulator += dt * spawnRate;
    while (this._spawnAccumulator >= 1 && this.particles.length < target) {
      this._spawnAccumulator -= 1;
      this.particles.push(this.spawnParticle(this.particles.length < target * 0.4));
    }
    if (this.particles.length > target) {
      this.particles.length = Math.max(target, this.particles.length - Math.ceil(dt * 300));
    }
    var camVx = cameraVelocity ? cameraVelocity.x || 0 : 0;
    var camVy = cameraVelocity ? cameraVelocity.y || 0 : 0;
    for (var i = this.particles.length - 1; i >= 0; i--) {
      var p = this.particles[i];
      p.age += dt;
      var sway = 0;
      if (this.kind === 'snow' || this.kind === 'leaves' || this.kind === 'petals' || this.kind === 'ash') {
        sway = Math.sin(this.time * p.swaySpeed + p.swayPhase) * (this.kind === 'snow' ? 22 : 38);
      }
      p.x += (p.vx + sway - camVx * 0.55) * dt;
      p.y += (p.vy - camVy * 0.55) * dt;
      p.rotation += p.rotationSpeed * dt;
      if (this.kind === 'embers') {
        p.alpha = clamp(p.alpha - dt * 0.14, 0, 1);
        if (p.alpha <= 0.02) { this.particles.splice(i, 1); continue; }
      }
      // 超出畫面則回收到另一側（無限循環）
      if (p.y > this.height + 24) {
        if (this.kind === 'embers') { this.particles.splice(i, 1); continue; }
        p.y = -14;
        p.x = this.rng.range(-40, this.width + 40);
      }
      if (p.y < -80 && this.kind !== 'embers') p.y = this.height + 10;
      if (p.x < -70) p.x = this.width + 50;
      if (p.x > this.width + 70) p.x = -50;
    }
    // 閃電
    if (this.lightning) {
      this.lightningTimer -= dt;
      if (this.lightningTimer <= 0) {
        this.lightningFlash = this.rng.range(0.45, 0.95);
        this.lightningTimer = this.rng.range(2.2, 7.5);
        this.lastLightningAt = this.time;
      }
    }
    if (this.lightningFlash > 0) {
      this.lightningFlash = Math.max(0, this.lightningFlash - dt * 5.5);
    }
    return this;
  };
  WeatherOverlay.prototype.fogAlphaAt = function (depth) {
    // depth 0 近、1 遠：霧隨距離增濃
    return clamp(this.fogDensity * (0.35 + clamp(depth || 0, 0, 1) * 0.9), 0, 0.92);
  };
  WeatherOverlay.prototype.draw = function (renderer) {
    this.setSize(renderer.width, renderer.height);
    if (this.kind === 'none' && this.fogDensity <= 0 && this.lightningFlash <= 0) return this;
    if (!renderer.ctx) {
      renderer._record({ type: 'weather', kind: this.kind, particles: this.particles.length,
        fog: this.fogDensity, lightningFlash: this.lightningFlash });
      renderer.stats.drawCalls++;
      return this;
    }
    var self = this;
    this.particles.forEach(function (p) {
      if (self.kind === 'rain') {
        var angle = Math.atan2(p.vy, p.vx || 0.001);
        renderer.drawLine(p.x, p.y,
          p.x - Math.cos(angle) * p.size, p.y - Math.sin(angle) * p.size,
          { stroke: 'rgba(174,205,235,' + p.alpha + ')', lineWidth: 1.2, parallax: null });
      } else if (self.kind === 'snow' || self.kind === 'ash') {
        var color = self.kind === 'snow' ? '255,255,255' : '190,190,195';
        renderer.drawCircle(p.x, p.y, p.size,
          { fill: 'rgba(' + color + ',' + (p.alpha * 0.92) + ')', parallax: null });
      } else if (self.kind === 'leaves' || self.kind === 'petals') {
        var c = parseColor(p.color || '#e07a2f');
        c.a = Math.floor(255 * p.alpha);
        renderer.drawCircle(p.x, p.y, p.size * 0.62, {
          radiusY: p.size * 0.34 * (0.5 + Math.abs(Math.sin(p.rotation)) * 0.7),
          fill: colorToCss(c), parallax: null
        });
      } else if (self.kind === 'embers') {
        var ec = parseColor(p.color || '#ffb35c');
        ec.a = Math.floor(255 * p.alpha);
        renderer.drawCircle(p.x, p.y, p.size, { fill: colorToCss(ec), parallax: null });
        ec.a = Math.floor(90 * p.alpha);
        renderer.drawCircle(p.x, p.y, p.size * 2.4, { fill: colorToCss(ec), parallax: null });
      }
    });
    // 霧層（多層半透明漸層 + 漂移霧團）
    if (this.fogDensity > 0) {
      var fog = parseColor(this.fogColor);
      fog.a = Math.floor(255 * this.fogAlphaAt(0.4));
      renderer.drawGradientRect(0, 0, renderer.width, renderer.height, [
        { at: 0, color: colorToCss(Object.assign({}, fog, { a: Math.floor(fog.a * 0.45) })) },
        { at: 0.55, color: colorToCss(fog) },
        { at: 1, color: colorToCss(Object.assign({}, fog, { a: Math.floor(fog.a * 1.25) })) }
      ], { parallax: null });
      for (var i = 0; i < 7; i++) {
        var fx = mod(i * 271 + this.time * (9 + this.wind * 0.16), renderer.width + 360) - 180;
        var fy = renderer.height * (0.32 + (i % 4) * 0.17);
        var blob = parseColor(this.fogColor);
        blob.a = Math.floor(255 * this.fogDensity * 0.2);
        renderer.drawCircle(fx, fy, 130 + (i % 3) * 44, {
          radiusY: 30 + (i % 3) * 10, fill: colorToCss(blob), parallax: null
        });
      }
    }
    if (this.lightningFlash > 0) {
      renderer.drawRect(0, 0, renderer.width, renderer.height, {
        fill: 'rgba(235,242,255,' + (this.lightningFlash * 0.72) + ')', parallax: null
      });
    }
    return this;
  };
  WeatherOverlay.prototype.particleCount = function () { return this.particles.length; };

  // ============================================================
  // 動畫與圖集（渲染輔助）
  // ============================================================
  function Animation(frames, opts) {
    opts = opts || {};
    this.frames = frames || [];
    this.frameDuration = opts.frameDuration || (opts.fps ? 1 / opts.fps : 0.14);
    this.loop = opts.loop !== false;
    this.pingPong = !!opts.pingPong;
    this.elapsed = 0;
    this.playing = opts.autoplay !== false;
    this.speed = opts.speed || 1;
    this._direction = 1;
    this.onComplete = opts.onComplete || null;
    this._completed = false;
  }
  Animation.prototype.update = function (dt) {
    if (!this.playing || !this.frames.length) return this;
    this.elapsed += dt * this.speed * this._direction;
    var total = this.duration();
    if (this.pingPong) {
      if (this.elapsed >= total) { this.elapsed = total; this._direction = -1; }
      if (this.elapsed <= 0 && this._direction < 0) {
        this.elapsed = 0;
        this._direction = 1;
        if (!this.loop) this.playing = false;
      }
    } else if (this.elapsed >= total) {
      if (this.loop) this.elapsed = mod(this.elapsed, total);
      else {
        this.elapsed = total - 0.0001;
        this.playing = false;
        if (!this._completed && this.onComplete) this.onComplete();
        this._completed = true;
      }
    }
    return this;
  };
  Animation.prototype.duration = function () {
    return Math.max(0.0001, this.frames.length * this.frameDuration);
  };
  Animation.prototype.frameIndex = function () {
    if (!this.frames.length) return 0;
    var idx = Math.floor(clamp(this.elapsed, 0, this.duration() - 0.0001) / this.frameDuration);
    return clamp(idx, 0, this.frames.length - 1);
  };
  Animation.prototype.currentFrame = function () {
    return this.frames[this.frameIndex()] || null;
  };
  Animation.prototype.reset = function () {
    this.elapsed = 0;
    this._direction = 1;
    this._completed = false;
    this.playing = true;
    return this;
  };
  Animation.prototype.isFinished = function () {
    return !this.loop && !this.playing;
  };
  function Animator(animations) {
    this.animations = animations || {};
    this.currentName = null;
    this.current = null;
  }
  Animator.prototype.add = function (name, animation) {
    this.animations[name] = animation instanceof Animation ? animation : new Animation(animation);
    return this;
  };
  Animator.prototype.play = function (name, restart) {
    if (this.currentName === name && !restart) return this.current;
    var anim = this.animations[name];
    if (!anim) return null;
    this.currentName = name;
    this.current = anim;
    anim.reset();
    return anim;
  };
  Animator.prototype.update = function (dt) {
    if (this.current) this.current.update(dt);
    return this;
  };
  Animator.prototype.currentFrame = function () {
    return this.current ? this.current.currentFrame() : null;
  };
  function characterAnimator(opts) {
    var set = genCharacterSet(opts || {});
    var animator = new Animator();
    ['down', 'left', 'right', 'up'].forEach(function (dir) {
      animator.add('idle_' + dir, new Animation([set[dir][0]], { frameDuration: 0.4 }));
      animator.add('walk_' + dir, new Animation(set[dir], { fps: 8 }));
    });
    animator.play('idle_down');
    animator.spriteSet = set;
    return animator;
  }
  function SpriteAtlas() {
    this.sprites = {};
    this.sheet = null;
    this.rects = {};
  }
  SpriteAtlas.prototype.add = function (name, sprite) {
    sprite.name = name;
    this.sprites[name] = sprite;
    this.sheet = null;
    return this;
  };
  SpriteAtlas.prototype.get = function (name) {
    return this.sprites[name] || null;
  };
  SpriteAtlas.prototype.has = function (name) {
    return Object.prototype.hasOwnProperty.call(this.sprites, name);
  };
  SpriteAtlas.prototype.names = function () {
    return Object.keys(this.sprites);
  };
  SpriteAtlas.prototype.pack = function (columns) {
    var names = this.names();
    var sprites = names.map(function (name) { return this.sprites[name]; }.bind(this));
    var packed = packSpriteSheet(sprites, columns, 1);
    this.sheet = packed.sheet;
    this.rects = {};
    var self = this;
    packed.rects.forEach(function (rect, i) { self.rects[names[i]] = rect; });
    return packed;
  };
  SpriteAtlas.prototype.generateDefaults = function () {
    var self = this;
    ITEM_KINDS.forEach(function (kind) {
      self.add('item_' + kind, genItemIcon(kind, { size: 24 }));
    });
    MONSTER_KINDS.forEach(function (kind) {
      self.add('monster_' + kind, genMonster(kind, { size: 28 }));
    });
    Object.keys(TILE_DEFS).forEach(function (kind) {
      self.add('tile_' + kind, genTile(kind, { size: 32 }));
    });
    self.add('tree_oak', genTree({ kind: 'oak' }));
    self.add('tree_pine', genTree({ kind: 'pine' }));
    self.add('tree_sakura', genTree({ kind: 'sakura' }));
    self.add('rock', genRock({}));
    self.add('house', genHouse({}));
    return this;
  };

  // ============================================================
  // 場景組合器：把天空/視差/地圖/實體/光照/天氣/後製串成一幀
  // ============================================================
  function RenderScene(opts) {
    opts = opts || {};
    this.renderer = opts.renderer || new Renderer(null, opts);
    this.camera = this.renderer.camera;
    this.skyPreset = opts.skyPreset || 'day';
    this.skySprite = null;
    this.parallax = opts.parallax || null;
    this.tilemap = opts.tilemap || null;
    this.lighting = opts.lighting || null;
    this.weather = opts.weather || null;
    this.postfx = opts.postfx || new PostFX();
    this.floatingText = opts.floatingText || new FloatingTextManager();
    this.minimap = opts.minimap || null;
    this.time = 0;
    this.entities = [];
  }
  RenderScene.prototype.setSky = function (preset) {
    this.skyPreset = preset;
    this.skySprite = null;
    return this;
  };
  RenderScene.prototype.ensureSky = function () {
    var w = Math.max(64, this.renderer.width);
    var h = Math.max(64, this.renderer.height);
    if (!this.skySprite || this.skySprite.width !== w || this.skySprite.height !== h) {
      this.skySprite = genGradientSky({
        width: w, height: h,
        stops: SKY_PRESETS[this.skyPreset] || SKY_PRESETS.day,
        sun: this.skyPreset === 'day' || this.skyPreset === 'sunset' || this.skyPreset === 'dawn',
        moon: this.skyPreset === 'night',
        stars: this.skyPreset === 'night' ? 160 : 0,
        seed: 17
      });
    }
    return this.skySprite;
  };
  RenderScene.prototype.addEntity = function (entity) {
    this.entities.push(entity);
    return entity;
  };
  RenderScene.prototype.removeEntity = function (entity) {
    var idx = this.entities.indexOf(entity);
    if (idx >= 0) this.entities.splice(idx, 1);
    return idx >= 0;
  };
  RenderScene.prototype.update = function (dt) {
    this.time += dt;
    this.camera.update(dt);
    if (this.parallax) this.parallax.update(dt);
    if (this.tilemap) this.tilemap.updateAnimations(dt);
    if (this.lighting) this.lighting.update(dt);
    if (this.weather) this.weather.update(dt);
    this.postfx.update(dt);
    this.floatingText.update(dt);
    this.entities.forEach(function (entity) {
      if (entity.animator) entity.animator.update(dt);
      if (typeof entity.update === 'function') entity.update(dt);
    });
    return this;
  };
  RenderScene.prototype.drawEntity = function (entity) {
    var sprite = entity.sprite ||
      (entity.animator ? entity.animator.currentFrame() : null);
    if (entity.shadow !== false) {
      this.renderer.drawShadowEllipse(entity.x, entity.y,
        (entity.shadowRadius || (sprite ? sprite.width * 0.34 : 12)),
        (entity.shadowRadiusY || 5), entity.shadowAlpha);
    }
    if (sprite) {
      this.renderer.drawSprite(sprite, entity.x, entity.y, {
        anchorX: entity.anchorX == null ? sprite.anchorX : entity.anchorX,
        anchorY: entity.anchorY == null ? sprite.anchorY : entity.anchorY,
        flipX: !!entity.flipX, alpha: entity.alpha,
        rotation: entity.rotation || 0, tint: entity.tint,
        scale: entity.scale || 1, parallax: 1,
        textureKey: sprite.name || entity.id || 'entity'
      });
    } else if (entity.color) {
      this.renderer.drawCircle(entity.x, entity.y - (entity.radius || 10),
        entity.radius || 10, { fill: entity.color, parallax: 1 });
    }
    if (entity.hp != null && entity.maxHp) {
      var barW = entity.barWidth || 34;
      this.renderer.drawHealthBar(entity.x - barW / 2,
        entity.y - (sprite ? sprite.height * (entity.scale || 1) : 28) - 10,
        barW, 5, entity.hp / entity.maxHp, { parallax: 1, segments: entity.barSegments });
    }
    if (entity.name && entity.showName) {
      this.renderer.drawText(entity.name, entity.x,
        entity.y - (sprite ? sprite.height * (entity.scale || 1) : 28) - 16, {
          font: 'bold 12px "Noto Sans TC", sans-serif', fill: '#ffffff',
          align: 'center', stroke: 'rgba(0,0,0,0.75)', lineWidth: 3, parallax: 1
        });
    }
  };
  RenderScene.prototype.render = function (opts) {
    opts = opts || {};
    var renderer = this.renderer;
    renderer.beginFrame(opts.background || '#10131c');
    // 天空（螢幕空間）
    renderer.drawSprite(this.ensureSky(), 0, 0, { anchorX: 0, anchorY: 0, parallax: null });
    if (this.parallax) this.parallax.draw(renderer, this.camera, this.time);
    if (this.tilemap) this.tilemap.draw(renderer, { time: this.time, drawEdges: opts.drawEdges });
    // 實體依 y 排序（俯視角遮擋）
    var sorted = this.entities.slice().sort(function (a, b) {
      return (a.z || 0) - (b.z || 0) || a.y - b.y;
    });
    var self = this;
    sorted.forEach(function (entity) {
      if (entity.visible === false) return;
      self.drawEntity(entity);
    });
    renderer.flushLayers();
    if (this.lighting) this.lighting.draw(renderer);
    if (this.weather) this.weather.draw(renderer);
    this.floatingText.draw(renderer);
    if (this.minimap && this.tilemap) {
      this.minimap.draw(renderer, this.tilemap, {
        entities: opts.minimapEntities || this.entities,
        player: opts.player, markers: opts.markers, time: this.time,
        title: opts.minimapTitle
      });
    }
    this.postfx.apply(renderer);
    if (opts.debug) this.drawDebugOverlay(opts.debugInfo);
    return renderer.getStats();
  };
  RenderScene.prototype.drawDebugOverlay = function (extra) {
    var stats = this.renderer.getStats();
    var lines = [
      '繪製呼叫 ' + stats.drawCalls + '｜精靈 ' + stats.sprites + '｜圖形 ' + stats.primitives,
      '剔除 ' + stats.culled + '｜批次 ' + stats.batches + '｜幀 ' + stats.frames,
      '相機 (' + Math.round(this.camera.x) + ',' + Math.round(this.camera.y) + ') 縮放 ' +
        this.camera.zoom.toFixed(2) + ' 震動 ' + this.camera.trauma.toFixed(2)
    ];
    if (extra) lines = lines.concat(extra);
    this.renderer.drawRect(8, 8, 330, 22 + lines.length * 18, {
      fill: 'rgba(8,12,20,0.78)', stroke: 'rgba(255,255,255,0.35)', radius: 6, parallax: null
    });
    var self = this;
    lines.forEach(function (line, i) {
      self.renderer.drawText(line, 16, 30 + i * 18, {
        font: '12px "Noto Sans TC", sans-serif', fill: '#dbeafe', parallax: null
      });
    });
    return this;
  };

  // ---------- 匯出 ----------
  var renderApi = {
    version: '1.0.0',
    // 工具
    clamp: clamp, lerp: lerp, damp: damp, mod: mod, dist: dist, dist2: dist2,
    angleLerp: angleLerp, angleDiff: angleDiff, smoothstep: smoothstep,
    easings: EASINGS, makeRng: makeRng, hash2: hash2,
    valueNoise: valueNoise, fbm: fbm,
    parseColor: parseColor, colorToCss: colorToCss, hslToRgb: hslToRgb,
    rgbToHsl: rgbToHsl, mixColor: mixColor, shadeColor: shadeColor,
    adjustHsl: adjustHsl, luminance: luminance, contrastRatio: contrastRatio,
    gradientStops: gradientStops, paletteRamp: paletteRamp, NAMED_COLORS: NAMED_COLORS,
    // 精靈
    Sprite: Sprite, spriteFromAscii: spriteFromAscii,
    sliceSpriteSheet: sliceSpriteSheet, packSpriteSheet: packSpriteSheet,
    genCharacter: genCharacter, genCharacterSet: genCharacterSet,
    genSlime: genSlime, genMonster: genMonster, MONSTER_KINDS: MONSTER_KINDS,
    genTree: genTree, genRock: genRock, genHouse: genHouse,
    genItemIcon: genItemIcon, ITEM_KINDS: ITEM_KINDS,
    genTile: genTile, TILE_DEFS: TILE_DEFS, genPattern: genPattern,
    genGradientSky: genGradientSky, genStarfield: genStarfield,
    starBrightnessAt: starBrightnessAt, genCloud: genCloud,
    genMountainSilhouette: genMountainSilhouette,
    genForestSilhouette: genForestSilhouette,
    silhouetteToSprite: silhouetteToSprite, SKY_PRESETS: SKY_PRESETS,
    // 相機與渲染器
    Camera: Camera, CameraPath: CameraPath,
    Renderer: Renderer, RenderLayer: RenderLayer,
    measureTextFallback: measureTextFallback, wrapText: wrapText,
    // 地圖與自動拼貼
    Tilemap: Tilemap, DEFAULT_TILE_PROPERTIES: DEFAULT_TILE_PROPERTIES,
    DIR: DIR, NEIGHBORS_4: NEIGHBORS_4, NEIGHBORS_8: NEIGHBORS_8,
    neighborMask: neighborMask, reduceBlobMask: reduceBlobMask,
    BLOB_47: BLOB_47, blobTileIndex: blobTileIndex, wangTileIndex: wangTileIndex,
    autotileVariant: autotileVariant, maskToEdges: maskToEdges,
    computeAutotileGrid: computeAutotileGrid,
    // 視差
    ParallaxLayer: ParallaxLayer, ParallaxBackground: ParallaxBackground,
    // 光照
    Light: Light, LightingSystem: LightingSystem,
    makeFlashlight: makeFlashlight, makeTorch: makeTorch,
    segmentIntersection: segmentIntersection, raySegment: raySegment,
    computeVisibilityPolygon: computeVisibilityPolygon,
    pointInPolygon: pointInPolygon, polygonArea: polygonArea,
    occluderSegmentsFromTilemap: occluderSegmentsFromTilemap,
    mergeCollinearSegments: mergeCollinearSegments,
    // 後製與文字
    PostFX: PostFX, Transition: Transition,
    COLOR_GRADE_PRESETS: COLOR_GRADE_PRESETS, gradePixel: gradePixel,
    BITMAP_FONT: BITMAP_FONT, measureBitmapText: measureBitmapText,
    drawBitmapText: drawBitmapText, Typewriter: Typewriter,
    FloatingTextManager: FloatingTextManager,
    // 小地圖與天氣
    Minimap: Minimap, MINIMAP_TILE_COLORS: MINIMAP_TILE_COLORS,
    WeatherOverlay: WeatherOverlay, WEATHER_PRESETS: WEATHER_PRESETS,
    // 動畫與場景
    Animation: Animation, Animator: Animator, characterAnimator: characterAnimator,
    SpriteAtlas: SpriteAtlas, RenderScene: RenderScene
  };
  E.render = renderApi;
  E.Camera = Camera;
  E.Tilemap = Tilemap;
  E.Renderer = Renderer;
  E.Sprite = Sprite;
  E.ParallaxLayer = ParallaxLayer;
  E.LightingSystem = LightingSystem;
  E.PostFX = PostFX;
  E.Minimap = Minimap;
  E.WeatherOverlay = WeatherOverlay;
})();
