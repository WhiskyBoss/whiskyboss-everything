globalThis.KOS = globalThis.KOS || {};
(function () {
  'use strict';
  var KOS = globalThis.KOS;
  KOS.engine = KOS.engine || {};
  var E = KOS.engine;

  // ===== 粒子引擎：物件池、發射器、力場、軌跡、子發射器與預設特效 =====
  // 純邏輯可在 Node vm 中執行；繪圖僅在傳入有效 canvas context 時運作。

  function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }
  function lerp(a, b, t) { return a + (b - a) * t; }
  function isNum(v) { return typeof v === 'number' && isFinite(v); }
  function num(v, d) { return isNum(v) ? v : d; }
  function TAU() { return Math.PI * 2; }

  // 可重現的種子亂數（mulberry32），方便測試與重播。
  function makeRng(seed) {
    var s = (seed >>> 0) || 0x9e3779b9;
    return function () {
      s = (s + 0x6D2B79F5) >>> 0;
      var t = s;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function defaultRng() {
    if (E.math && typeof E.math.random === 'function') return E.math.random;
    if (E.math && typeof E.math.rng === 'function') return E.math.rng;
    return Math.random;
  }
  function randRange(rng, a, b) { return a + (b - a) * rng(); }
  // 數值或 [min,max] 區間都可當作隨機範圍。
  function sampleRange(rng, v, dflt) {
    if (Array.isArray(v)) {
      var a = num(v[0], dflt), b = num(v[1], a);
      return a + (b - a) * rng();
    }
    return num(v, dflt);
  }
  function rangeMid(v, dflt) {
    if (Array.isArray(v)) return (num(v[0], dflt) + num(v[1], dflt)) / 2;
    return num(v, dflt);
  }

  // ===== 顏色 =====
  function parseColor(c, dflt) {
    if (!c) return dflt ? parseColor(dflt) : { r: 255, g: 255, b: 255, a: 1 };
    if (typeof c === 'object' && !Array.isArray(c)) {
      return {
        r: clamp(num(c.r, 255), 0, 255), g: clamp(num(c.g, 255), 0, 255),
        b: clamp(num(c.b, 255), 0, 255), a: clamp(num(c.a, 1), 0, 1)
      };
    }
    if (Array.isArray(c)) {
      return {
        r: clamp(num(c[0], 255), 0, 255), g: clamp(num(c[1], 255), 0, 255),
        b: clamp(num(c[2], 255), 0, 255), a: clamp(num(c[3], 1), 0, 1)
      };
    }
    if (typeof c === 'string') {
      var s = c.trim();
      if (s[0] === '#') {
        var h = s.slice(1);
        if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
        if (h.length === 6 || h.length === 8) {
          var n = parseInt(h, 16);
          if (h.length === 6) return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255, a: 1 };
          return { r: (n >> 24) & 255, g: (n >> 16) & 255, b: (n >> 8) & 255, a: (n & 255) / 255 };
        }
      }
      var m = s.match(/rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,\s/]+([\d.]+))?\)/);
      if (m) return { r: +m[1], g: +m[2], b: +m[3], a: m[4] === undefined ? 1 : +m[4] };
      var named = NAMED_COLORS[s.toLowerCase()];
      if (named) return parseColor(named);
    }
    return { r: 255, g: 255, b: 255, a: 1 };
  }
  var NAMED_COLORS = {
    white: '#ffffff', black: '#000000', red: '#ff3b30', orange: '#ff9500',
    yellow: '#ffcc00', green: '#34c759', cyan: '#32ade6', blue: '#0a84ff',
    purple: '#bf5af2', pink: '#ff375f', gold: '#ffd60a', gray: '#8e8e93',
    transparent: 'rgba(0,0,0,0)'
  };
  function lerpColor(a, b, t, out) {
    out = out || {};
    out.r = lerp(a.r, b.r, t); out.g = lerp(a.g, b.g, t);
    out.b = lerp(a.b, b.b, t); out.a = lerp(a.a, b.a, t);
    return out;
  }
  function colorCss(c, alphaScale) {
    var a = clamp(c.a * (alphaScale === undefined ? 1 : alphaScale), 0, 1);
    return 'rgba(' + Math.round(clamp(c.r, 0, 255)) + ',' + Math.round(clamp(c.g, 0, 255)) +
      ',' + Math.round(clamp(c.b, 0, 255)) + ',' + a.toFixed(3) + ')';
  }
  function colorToHex(c) {
    function h(v) { var s = Math.round(clamp(v, 0, 255)).toString(16); return s.length < 2 ? '0' + s : s; }
    return '#' + h(c.r) + h(c.g) + h(c.b);
  }

  // 生命週期漸層：stops 為 [{t:0..1, color}]，依 t 內插。
  function Gradient(stops) {
    this.stops = [];
    var list = (stops && stops.length) ? stops : [{ t: 0, color: '#ffffff' }, { t: 1, color: 'rgba(255,255,255,0)' }];
    for (var i = 0; i < list.length; i++) {
      var st = list[i];
      if (Array.isArray(st)) this.stops.push({ t: clamp(num(st[0], 0), 0, 1), color: parseColor(st[1]) });
      else this.stops.push({ t: clamp(num(st.t, 0), 0, 1), color: parseColor(st.color) });
    }
    this.stops.sort(function (a, b) { return a.t - b.t; });
  }
  Gradient.prototype.sample = function (t, out) {
    t = clamp(t, 0, 1);
    var stops = this.stops;
    if (t <= stops[0].t) return lerpColor(stops[0].color, stops[0].color, 0, out);
    for (var i = 1; i < stops.length; i++) {
      if (t <= stops[i].t) {
        var a = stops[i - 1], b = stops[i];
        var span = Math.max(1e-9, b.t - a.t);
        return lerpColor(a.color, b.color, (t - a.t) / span, out);
      }
    }
    var last = stops[stops.length - 1];
    return lerpColor(last.color, last.color, 0, out);
  };
  Gradient.prototype.toJSON = function () {
    return this.stops.map(function (s) {
      return { t: s.t, color: [Math.round(s.color.r), Math.round(s.color.g), Math.round(s.color.b), s.color.a] };
    });
  };
  // 兩色捷徑漸層，alpha 由 a0 淡到 a1。
  function fadeGradient(c0, c1, a0, a1) {
    var A = parseColor(c0), B = parseColor(c1 || c0);
    A.a = a0 === undefined ? A.a : a0;
    B.a = a1 === undefined ? 0 : a1;
    return new Gradient([{ t: 0, color: A }, { t: 1, color: B }]);
  }

  // ===== 曲線（尺寸/透明度隨生命變化）=====
  var EASINGS = {
    linear: function (t) { return t; },
    easeIn: function (t) { return t * t; },
    easeOut: function (t) { return 1 - (1 - t) * (1 - t); },
    easeInOut: function (t) { return t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2; },
    easeOutCubic: function (t) { return 1 - Math.pow(1 - t, 3); },
    easeInCubic: function (t) { return t * t * t; },
    bell: function (t) { return Math.sin(clamp(t, 0, 1) * Math.PI); },
    fadeInOut: function (t) { return Math.sin(clamp(t, 0, 1) * Math.PI); },
    pop: function (t) { return t < 0.2 ? t / 0.2 * 1.2 : 1.2 - (t - 0.2) / 0.8 * 0.2; },
    shrink: function (t) { return 1 - t; },
    grow: function (t) { return t; }
  };
  function easeByName(name, t) {
    if (E.math && E.math.easing && typeof E.math.easing[name] === 'function') return E.math.easing[name](t);
    if (E.anim && typeof E.anim.ease === 'function') {
      var v = E.anim.ease(name, t);
      if (isNum(v)) return v;
    }
    var fn = EASINGS[name] || EASINGS.linear;
    return fn(clamp(t, 0, 1));
  }
  // curve 可為 easing 名稱、函式、或 [[t,value],...] 停點。
  function sampleCurve(curve, t, dflt) {
    if (curve === undefined || curve === null) return dflt === undefined ? 1 : dflt;
    if (typeof curve === 'function') return curve(clamp(t, 0, 1));
    if (typeof curve === 'string') return easeByName(curve, t);
    if (Array.isArray(curve) && curve.length) {
      var pts = curve.slice().sort(function (a, b) { return a[0] - b[0]; });
      if (t <= pts[0][0]) return num(pts[0][1], 1);
      for (var i = 1; i < pts.length; i++) {
        if (t <= pts[i][0]) {
          var span = Math.max(1e-9, pts[i][0] - pts[i - 1][0]);
          return lerp(num(pts[i - 1][1], 1), num(pts[i][1], 1), (t - pts[i - 1][0]) / span);
        }
      }
      return num(pts[pts.length - 1][1], 1);
    }
    return dflt === undefined ? 1 : dflt;
  }

  // ===== 值噪聲（亂流用）=====
  function hash2(x, y, seed) {
    var h = Math.sin(x * 127.1 + y * 311.7 + (seed || 0) * 74.7) * 43758.5453;
    return h - Math.floor(h);
  }
  function smooth(t) { return t * t * (3 - 2 * t); }
  function valueNoise(x, y, seed) {
    var xi = Math.floor(x), yi = Math.floor(y);
    var xf = x - xi, yf = y - yi;
    var a = hash2(xi, yi, seed), b = hash2(xi + 1, yi, seed);
    var c = hash2(xi, yi + 1, seed), d = hash2(xi + 1, yi + 1, seed);
    var u = smooth(xf), v = smooth(yf);
    return lerp(lerp(a, b, u), lerp(c, d, u), v) * 2 - 1; // -1..1
  }
  function fbm(x, y, octaves, seed) {
    var sum = 0, amp = 0.5, freq = 1, norm = 0;
    var n = Math.max(1, Math.min(6, octaves || 3));
    for (var i = 0; i < n; i++) {
      sum += valueNoise(x * freq, y * freq, (seed || 0) + i * 17) * amp;
      norm += amp; amp *= 0.5; freq *= 2.03;
    }
    return norm ? sum / norm : 0;
  }
  // curl-ish 流場：用噪聲梯度旋轉 90 度，產生漩渦感亂流。
  function turbulenceAt(x, y, time, scale, strength, seed, out) {
    var e = 0.35;
    var sx = x * scale, sy = y * scale;
    var t = time * 0.35;
    var n1 = fbm(sx, sy + e + t, 3, seed);
    var n2 = fbm(sx, sy - e + t, 3, seed);
    var n3 = fbm(sx + e, sy + t, 3, seed);
    var n4 = fbm(sx - e, sy + t, 3, seed);
    out.x = ((n1 - n2) / (2 * e)) * strength;
    out.y = -((n3 - n4) / (2 * e)) * strength;
    return out;
  }

  // ===== 力場工廠 =====
  // 每個力場：{type, enabled, apply(p, dt, sys)}；p.ax/ay 為加速度累加器。
  function forceGravity(gx, gy) {
    return { type: 'gravity', x: num(gx, 0), y: num(gy, 300), enabled: true,
      apply: function (p) { p.ax += this.x * p.gravityScale; p.ay += this.y * p.gravityScale; } };
  }
  function forceWind(wx, wy, gust, gustFreq) {
    return { type: 'wind', x: num(wx, 40), y: num(wy, 0), gust: num(gust, 0),
      gustFreq: num(gustFreq, 0.7), enabled: true,
      apply: function (p, dt, sys) {
        var g = 1 + this.gust * Math.sin(sys.time * this.gustFreq * TAU() + p.seedPhase);
        p.ax += this.x * g * p.windScale;
        p.ay += this.y * g * p.windScale;
      } };
  }
  function forceDrag(coeff) {
    return { type: 'drag', coeff: num(coeff, 0.6), enabled: true,
      apply: function (p) { p.ax -= p.vx * this.coeff * p.dragScale; p.ay -= p.vy * this.coeff * p.dragScale; } };
  }
  function forceVortex(cx, cy, strength, radius, inward) {
    return { type: 'vortex', x: num(cx, 0), y: num(cy, 0), strength: num(strength, 600),
      radius: num(radius, 220), inward: num(inward, 0.25), enabled: true,
      apply: function (p) {
        var dx = p.x - this.x, dy = p.y - this.y;
        var d = Math.sqrt(dx * dx + dy * dy) || 1;
        if (this.radius > 0 && d > this.radius) return;
        var fall = this.radius > 0 ? 1 - d / this.radius : 1;
        var tx = -dy / d, ty = dx / d; // 切線方向
        p.ax += (tx * this.strength - (dx / d) * this.strength * this.inward) * fall;
        p.ay += (ty * this.strength - (dy / d) * this.strength * this.inward) * fall;
      } };
  }
  function forceAttractor(cx, cy, strength, radius, minDist) {
    return { type: 'attractor', x: num(cx, 0), y: num(cy, 0), strength: num(strength, 900),
      radius: num(radius, 320), minDist: num(minDist, 24), enabled: true,
      apply: function (p) {
        var dx = this.x - p.x, dy = this.y - p.y;
        var d = Math.sqrt(dx * dx + dy * dy) || 1;
        if (this.radius > 0 && d > this.radius) return;
        var eff = Math.max(d, this.minDist);
        var f = this.strength * (this.minDist / eff);
        p.ax += (dx / d) * f; p.ay += (dy / d) * f;
      } };
  }
  function forceRepulsor(cx, cy, strength, radius) {
    var f = forceAttractor(cx, cy, -Math.abs(num(strength, 900)), radius, 18);
    f.type = 'repulsor';
    return f;
  }
  function forceTurbulence(scale, strength, seed) {
    return { type: 'turbulence', scale: num(scale, 0.012), strength: num(strength, 260),
      seed: num(seed, 7), enabled: true, _tmp: { x: 0, y: 0 },
      apply: function (p, dt, sys) {
        turbulenceAt(p.x, p.y, sys.time, this.scale, this.strength, this.seed, this._tmp);
        p.ax += this._tmp.x * p.turbulenceScale;
        p.ay += this._tmp.y * p.turbulenceScale;
      } };
  }
  function forceBuoyancy(upward, surfaceY) {
    return { type: 'buoyancy', strength: num(upward, -260), surfaceY: surfaceY, enabled: true,
      apply: function (p) {
        if (this.surfaceY === undefined || p.y > this.surfaceY) p.ay += this.strength;
      } };
  }
  function forceOrbit(cx, cy, speed, radius) {
    return { type: 'orbit', x: num(cx, 0), y: num(cy, 0), speed: num(speed, 2.4),
      radius: num(radius, 90), enabled: true,
      apply: function (p, dt) {
        var dx = p.x - this.x, dy = p.y - this.y;
        var d = Math.sqrt(dx * dx + dy * dy) || 1;
        var tx = -dy / d, ty = dx / d;
        var radial = (d - this.radius) * 6;
        p.ax += tx * this.speed * 120 - (dx / d) * radial;
        p.ay += ty * this.speed * 120 - (dy / d) * radial;
      } };
  }
  function forceFromConfig(cfg) {
    if (!cfg) return null;
    if (typeof cfg.apply === 'function') return cfg;
    switch (cfg.type) {
      case 'gravity': return forceGravity(cfg.x, cfg.y);
      case 'wind': return forceWind(cfg.x, cfg.y, cfg.gust, cfg.gustFreq);
      case 'drag': return forceDrag(cfg.coeff);
      case 'vortex': return forceVortex(cfg.x, cfg.y, cfg.strength, cfg.radius, cfg.inward);
      case 'attractor': return forceAttractor(cfg.x, cfg.y, cfg.strength, cfg.radius, cfg.minDist);
      case 'repulsor': return forceRepulsor(cfg.x, cfg.y, cfg.strength, cfg.radius);
      case 'turbulence': return forceTurbulence(cfg.scale, cfg.strength, cfg.seed);
      case 'buoyancy': return forceBuoyancy(cfg.strength, cfg.surfaceY);
      case 'orbit': return forceOrbit(cfg.x, cfg.y, cfg.speed, cfg.radius);
      default: return null;
    }
  }
  function serializeForce(f) {
    var out = { type: f.type };
    ['x', 'y', 'coeff', 'strength', 'radius', 'inward', 'gust', 'gustFreq',
     'scale', 'seed', 'minDist', 'surfaceY', 'speed'].forEach(function (k) {
      if (isNum(f[k])) out[k] = f[k];
    });
    return out;
  }

  // ===== 發射形狀取樣 =====
  // 回傳 {x,y,angle}：位置偏移與建議發射方向（弧度）。
  function sampleShape(rng, shape, cfg, out) {
    out.x = 0; out.y = 0; out.angle = null;
    var type = (shape && shape.type) || 'point';
    var r, a;
    switch (type) {
      case 'point':
        break;
      case 'circle': {
        r = num(shape.radius, 24) * Math.sqrt(rng());
        a = rng() * TAU();
        out.x = Math.cos(a) * r; out.y = Math.sin(a) * r;
        if (shape.outward) out.angle = a;
        break;
      }
      case 'ring': {
        r = num(shape.radius, 32) + randRange(rng, -num(shape.thickness, 2), num(shape.thickness, 2));
        a = rng() * TAU();
        out.x = Math.cos(a) * r; out.y = Math.sin(a) * r;
        if (shape.outward !== false) out.angle = a;
        break;
      }
      case 'arc': {
        var start = num(shape.startAngle, 0), sweep = num(shape.sweep, Math.PI);
        a = start + rng() * sweep;
        r = num(shape.radius, 32);
        out.x = Math.cos(a) * r; out.y = Math.sin(a) * r;
        out.angle = a;
        break;
      }
      case 'rect': {
        out.x = randRange(rng, -num(shape.width, 60) / 2, num(shape.width, 60) / 2);
        out.y = randRange(rng, -num(shape.height, 20) / 2, num(shape.height, 20) / 2);
        break;
      }
      case 'line': {
        var x2 = num(shape.x2, 80), y2 = num(shape.y2, 0), t = rng();
        out.x = x2 * t; out.y = y2 * t;
        var jitter = num(shape.jitter, 0);
        if (jitter) { out.x += randRange(rng, -jitter, jitter); out.y += randRange(rng, -jitter, jitter); }
        if (shape.normal) out.angle = Math.atan2(y2, x2) - Math.PI / 2;
        break;
      }
      case 'cone': {
        // 錐形：沿方向距離遞增、寬度隨距離張開（噴泉/火焰噴射）。
        var dir = num(shape.angle, -Math.PI / 2);
        var len = num(shape.length, 60) * Math.pow(rng(), 0.7);
        var half = num(shape.spread, 0.35);
        var off = randRange(rng, -half, half) * len;
        out.x = Math.cos(dir) * len - Math.sin(dir) * off;
        out.y = Math.sin(dir) * len + Math.cos(dir) * off;
        out.angle = dir + randRange(rng, -half, half);
        break;
      }
      case 'disc-edge': {
        a = rng() * TAU();
        r = num(shape.radius, 40);
        out.x = Math.cos(a) * r; out.y = Math.sin(a) * r;
        out.angle = a + Math.PI / 2; // 切線，適合漩渦門
        break;
      }
      default:
        break;
    }
    return out;
  }
  var SHAPE_TYPES = ['point', 'circle', 'ring', 'arc', 'rect', 'line', 'cone', 'disc-edge'];

  // ===== 單一粒子（物件池重用，避免 GC 抖動）=====
  function Particle() {
    this.alive = false;
    this.x = 0; this.y = 0; this.prevX = 0; this.prevY = 0;
    this.vx = 0; this.vy = 0; this.ax = 0; this.ay = 0;
    this.life = 0; this.maxLife = 1; this.age = 0;
    this.size = 4; this.sizeStart = 4; this.sizeEnd = 0;
    this.rotation = 0; this.angularVel = 0;
    this.color = { r: 255, g: 255, b: 255, a: 1 };
    this.alpha = 1;
    this.gradient = null;
    this.sizeCurve = null; this.alphaCurve = null;
    this.gravityScale = 1; this.dragScale = 1; this.windScale = 1; this.turbulenceScale = 1;
    this.shape = 'circle'; // circle|rect|star|ring|line|spark|diamond|cross
    this.blend = 'source-over';
    this.bounce = 0; this.friction = 0.8;
    this.seedPhase = 0;
    this.wobbleAmp = 0; this.wobbleFreq = 0;
    this.trail = null; this.trailMax = 0; this.trailTimer = 0;
    this.subEmitter = null; this.emitter = null;
    this.data = null;
  }
  Particle.prototype.reset = function () {
    this.alive = false; this.age = 0; this.life = 0;
    this.vx = 0; this.vy = 0; this.ax = 0; this.ay = 0;
    this.trail = null; this.subEmitter = null; this.emitter = null; this.data = null;
    return this;
  };
  Particle.prototype.lifeT = function () {
    return this.maxLife > 0 ? clamp(this.age / this.maxLife, 0, 1) : 1;
  };
  Particle.prototype.speed = function () { return Math.sqrt(this.vx * this.vx + this.vy * this.vy); };
  Particle.prototype.heading = function () { return Math.atan2(this.vy, this.vx); };

  // ===== 發射器設定正規化 =====
  function normalizeEmitterConfig(cfg) {
    cfg = cfg || {};
    var out = {};
    out.name = cfg.name || 'emitter';
    out.x = num(cfg.x, 0); out.y = num(cfg.y, 0);
    out.rate = Math.max(0, num(cfg.rate, 30));           // 每秒粒子數
    out.burst = Math.max(0, Math.floor(num(cfg.burst, 0)));
    out.duration = cfg.duration === undefined ? Infinity : num(cfg.duration, Infinity);
    out.loop = cfg.loop !== false;
    out.delay = Math.max(0, num(cfg.delay, 0));
    out.shape = cfg.shape || { type: 'point' };
    out.lifetime = cfg.lifetime !== undefined ? cfg.lifetime : [0.6, 1.2];
    out.speed = cfg.speed !== undefined ? cfg.speed : [40, 120];
    out.angle = num(cfg.angle, -Math.PI / 2);            // 預設向上
    out.spread = num(cfg.spread, 0.5);                   // 弧度半寬
    out.sizeStart = cfg.sizeStart !== undefined ? cfg.sizeStart : (cfg.size !== undefined ? cfg.size : [3, 6]);
    out.sizeEnd = cfg.sizeEnd !== undefined ? cfg.sizeEnd : 0;
    out.sizeCurve = cfg.sizeCurve || null;
    out.alphaCurve = cfg.alphaCurve || null;
    out.gradient = cfg.gradient instanceof Gradient ? cfg.gradient
      : (cfg.gradient ? new Gradient(cfg.gradient)
        : fadeGradient(cfg.colorStart || cfg.color || '#ffffff', cfg.colorEnd || cfg.colorStart || cfg.color || '#ffffff',
            cfg.alphaStart, cfg.alphaEnd));
    out.rotation = cfg.rotation !== undefined ? cfg.rotation : [0, TAU()];
    out.angularVel = cfg.angularVel !== undefined ? cfg.angularVel : [-2, 2];
    out.gravityScale = num(cfg.gravityScale, 1);
    out.dragScale = num(cfg.dragScale, 1);
    out.windScale = num(cfg.windScale, 1);
    out.turbulenceScale = num(cfg.turbulenceScale, 1);
    out.particleShape = cfg.particleShape || cfg.drawShape || 'circle';
    out.blend = cfg.blend || 'source-over';
    out.bounce = clamp(num(cfg.bounce, 0), 0, 1);
    out.friction = clamp(num(cfg.friction, 0.8), 0, 1);
    out.wobbleAmp = num(cfg.wobbleAmp, 0);
    out.wobbleFreq = num(cfg.wobbleFreq, 4);
    out.trailLength = Math.max(0, Math.floor(num(cfg.trailLength, 0)));
    out.trailInterval = num(cfg.trailInterval, 0.016);
    out.subEmitter = cfg.subEmitter || null;   // 死亡時觸發：preset 名稱或設定物件
    out.subBurst = Math.max(1, Math.floor(num(cfg.subBurst, 6)));
    out.inheritVelocity = num(cfg.inheritVelocity, 0); // 繼承發射器速度比例
    out.maxParticles = cfg.maxParticles ? Math.max(1, Math.floor(cfg.maxParticles)) : 0;
    out.onSpawn = typeof cfg.onSpawn === 'function' ? cfg.onSpawn : null;
    out.onDeath = typeof cfg.onDeath === 'function' ? cfg.onDeath : null;
    out.data = cfg.data || null;
    return out;
  }
  function serializeEmitterConfig(cfg) {
    var out = {
      name: cfg.name, x: cfg.x, y: cfg.y, rate: cfg.rate, burst: cfg.burst,
      duration: cfg.duration === Infinity ? null : cfg.duration, loop: cfg.loop,
      delay: cfg.delay, shape: cfg.shape, lifetime: cfg.lifetime, speed: cfg.speed,
      angle: cfg.angle, spread: cfg.spread, sizeStart: cfg.sizeStart, sizeEnd: cfg.sizeEnd,
      sizeCurve: typeof cfg.sizeCurve === 'string' || Array.isArray(cfg.sizeCurve) ? cfg.sizeCurve : null,
      alphaCurve: typeof cfg.alphaCurve === 'string' || Array.isArray(cfg.alphaCurve) ? cfg.alphaCurve : null,
      gradient: cfg.gradient ? cfg.gradient.toJSON() : null,
      rotation: cfg.rotation, angularVel: cfg.angularVel,
      gravityScale: cfg.gravityScale, dragScale: cfg.dragScale, windScale: cfg.windScale,
      turbulenceScale: cfg.turbulenceScale, particleShape: cfg.particleShape, blend: cfg.blend,
      bounce: cfg.bounce, friction: cfg.friction, wobbleAmp: cfg.wobbleAmp,
      wobbleFreq: cfg.wobbleFreq, trailLength: cfg.trailLength, subBurst: cfg.subBurst,
      inheritVelocity: cfg.inheritVelocity,
      subEmitter: typeof cfg.subEmitter === 'string' ? cfg.subEmitter : null
    };
    return out;
  }

  // ===== 發射器執行個體 =====
  function Emitter(cfg, system) {
    this.config = normalizeEmitterConfig(cfg);
    this.system = system || null;
    this.x = this.config.x; this.y = this.config.y;
    this.vx = 0; this.vy = 0; // 發射器自身速度（供 inheritVelocity）
    this.active = true;
    this.elapsed = 0;
    this.accumulator = 0;
    this.burstDone = false;
    this.finished = false;
    this.spawnedTotal = 0;
    this.aliveCount = 0;
    this._shapeOut = { x: 0, y: 0, angle: null };
  }
  Emitter.prototype.setPosition = function (x, y) {
    this.vx = x - this.x; this.vy = y - this.y;
    this.x = x; this.y = y;
    this.config.x = x; this.config.y = y;
    return this;
  };
  Emitter.prototype.start = function () { this.active = true; this.finished = false; return this; };
  Emitter.prototype.stop = function () { this.active = false; return this; };
  Emitter.prototype.restart = function () {
    this.elapsed = 0; this.accumulator = 0; this.burstDone = false;
    this.finished = false; this.active = true;
    return this;
  };
  Emitter.prototype.isEmitting = function () {
    return this.active && !this.finished && this.elapsed >= this.config.delay;
  };
  // 依速率與爆發量計算本幀應生成數，並實際生成。
  Emitter.prototype.update = function (dt, system) {
    if (!this.active || this.finished) return 0;
    this.elapsed += dt;
    if (this.elapsed < this.config.delay) return 0;
    var spawned = 0;
    if (!this.burstDone && this.config.burst > 0) {
      spawned += this.emit(this.config.burst, system);
      this.burstDone = true;
    }
    var local = this.elapsed - this.config.delay;
    if (this.config.duration !== Infinity && local > this.config.duration) {
      if (this.config.loop) {
        this.elapsed = this.config.delay;
        this.burstDone = this.config.burst === 0;
        local = 0;
      } else {
        this.finished = true;
        return spawned;
      }
    }
    if (this.config.rate > 0) {
      this.accumulator += this.config.rate * dt;
      var n = Math.floor(this.accumulator);
      if (n > 0) {
        this.accumulator -= n;
        spawned += this.emit(n, system);
      }
    }
    return spawned;
  };
  Emitter.prototype.emit = function (count, system, atX, atY) {
    system = system || this.system;
    if (!system) return 0;
    var made = 0;
    for (var i = 0; i < count; i++) {
      if (this.config.maxParticles && this.aliveCount >= this.config.maxParticles) break;
      var p = system.obtainParticle();
      if (!p) break;
      this.initParticle(p, system, atX, atY);
      system.addAlive(p);
      this.aliveCount++;
      this.spawnedTotal++;
      made++;
      if (this.config.onSpawn) this.config.onSpawn(p, this);
    }
    return made;
  };
  Emitter.prototype.initParticle = function (p, system, atX, atY) {
    var cfg = this.config, rng = system.rng;
    sampleShape(rng, cfg.shape, cfg, this._shapeOut);
    var baseX = atX === undefined ? this.x : atX;
    var baseY = atY === undefined ? this.y : atY;
    p.x = baseX + this._shapeOut.x;
    p.y = baseY + this._shapeOut.y;
    p.prevX = p.x; p.prevY = p.y;
    var angle = this._shapeOut.angle !== null && this._shapeOut.angle !== undefined
      ? this._shapeOut.angle : cfg.angle;
    angle += randRange(rng, -cfg.spread, cfg.spread);
    var speed = sampleRange(rng, cfg.speed, 80);
    p.vx = Math.cos(angle) * speed + this.vx * cfg.inheritVelocity * 60;
    p.vy = Math.sin(angle) * speed + this.vy * cfg.inheritVelocity * 60;
    p.ax = 0; p.ay = 0;
    p.maxLife = Math.max(0.01, sampleRange(rng, cfg.lifetime, 1));
    p.life = p.maxLife; p.age = 0;
    p.sizeStart = Math.max(0, sampleRange(rng, cfg.sizeStart, 4));
    p.sizeEnd = Math.max(0, sampleRange(rng, cfg.sizeEnd, 0));
    p.size = p.sizeStart;
    p.rotation = sampleRange(rng, cfg.rotation, 0);
    p.angularVel = sampleRange(rng, cfg.angularVel, 0);
    p.gradient = cfg.gradient;
    p.sizeCurve = cfg.sizeCurve; p.alphaCurve = cfg.alphaCurve;
    p.gravityScale = cfg.gravityScale; p.dragScale = cfg.dragScale;
    p.windScale = cfg.windScale; p.turbulenceScale = cfg.turbulenceScale;
    p.shape = cfg.particleShape; p.blend = cfg.blend;
    p.bounce = cfg.bounce; p.friction = cfg.friction;
    p.wobbleAmp = cfg.wobbleAmp; p.wobbleFreq = cfg.wobbleFreq;
    p.seedPhase = rng() * TAU();
    p.trailMax = cfg.trailLength;
    p.trail = cfg.trailLength > 0 ? [{ x: p.x, y: p.y }] : null;
    p.trailTimer = 0;
    p.subEmitter = cfg.subEmitter;
    p.emitter = this;
    p.alive = true;
    p.alpha = 1;
    if (cfg.gradient) cfg.gradient.sample(0, p.color);
    return p;
  };

  // ===== 粒子系統 =====
  function ParticleSystem(opts) {
    opts = opts || {};
    this.maxParticles = Math.max(1, Math.floor(num(opts.maxParticles, 4000)));
    this.rng = typeof opts.rng === 'function' ? opts.rng
      : (opts.seed !== undefined ? makeRng(opts.seed) : defaultRng());
    this.time = 0;
    this.timeScale = num(opts.timeScale, 1);
    this.paused = !!opts.paused;
    this.gravity = { x: num(opts.gravityX, 0), y: num(opts.gravityY, opts.gravity !== undefined ? opts.gravity : 0) };
    this.wind = { x: num(opts.windX, 0), y: num(opts.windY, 0) };
    this.drag = num(opts.drag, 0);
    this.groundY = opts.groundY === undefined ? null : num(opts.groundY, null);
    this.groundBounce = clamp(num(opts.groundBounce, 0.45), 0, 1);
    this.groundFriction = clamp(num(opts.groundFriction, 0.82), 0, 1);
    this.bounds = opts.bounds || null; // {x,y,w,h,mode:'kill'|'wrap'|'bounce'}
    this.forces = [];
    this.emitters = [];
    this.particles = [];   // 存活粒子
    this.pool = [];        // 回收池
    this.colliders = [];   // {type:'circle'|'rect', ...}
    this.substeps = Math.max(1, Math.min(8, Math.floor(num(opts.substeps, 1))));
    this.stats = { spawned: 0, died: 0, peak: 0, dropped: 0, updates: 0 };
    this._pendingSub = []; // 死亡子發射佇列，避免迭代中改陣列
    var self = this;
    (opts.forces || []).forEach(function (f) { self.addForce(f); });
    (opts.emitters || []).forEach(function (e) { self.addEmitter(e); });
    if (opts.preset) this.addPreset(opts.preset, opts.x || 0, opts.y || 0, opts.presetOpts);
  }
  ParticleSystem.prototype.obtainParticle = function () {
    if (this.particles.length >= this.maxParticles) { this.stats.dropped++; return null; }
    var p = this.pool.pop() || new Particle();
    return p.reset();
  };
  ParticleSystem.prototype.addAlive = function (p) {
    this.particles.push(p);
    this.stats.spawned++;
    if (this.particles.length > this.stats.peak) this.stats.peak = this.particles.length;
    return p;
  };
  ParticleSystem.prototype.addForce = function (force) {
    var f = forceFromConfig(force);
    if (f) this.forces.push(f);
    return f;
  };
  ParticleSystem.prototype.removeForce = function (force) {
    var i = this.forces.indexOf(force);
    if (i >= 0) this.forces.splice(i, 1);
    return i >= 0;
  };
  ParticleSystem.prototype.clearForces = function () { this.forces.length = 0; };
  ParticleSystem.prototype.addEmitter = function (cfg) {
    var e = cfg instanceof Emitter ? cfg : new Emitter(cfg, this);
    e.system = this;
    this.emitters.push(e);
    return e;
  };
  ParticleSystem.prototype.removeEmitter = function (emitter) {
    var i = this.emitters.indexOf(emitter);
    if (i >= 0) this.emitters.splice(i, 1);
    return i >= 0;
  };
  ParticleSystem.prototype.addPreset = function (name, x, y, overrides) {
    var cfg = presetConfig(name, overrides);
    if (!cfg) return null;
    cfg.x = num(x, cfg.x || 0); cfg.y = num(y, cfg.y || 0);
    if (cfg.system) this.applySystemHints(cfg.system);
    return this.addEmitter(cfg);
  };
  ParticleSystem.prototype.applySystemHints = function (hints) {
    if (!hints) return;
    if (hints.gravityY !== undefined && this.gravity.y === 0) this.gravity.y = hints.gravityY;
    if (hints.gravityX !== undefined) this.gravity.x = hints.gravityX;
    if (hints.windX !== undefined && this.wind.x === 0) this.wind.x = hints.windX;
    if (hints.drag !== undefined && this.drag === 0) this.drag = hints.drag;
    var self = this;
    (hints.forces || []).forEach(function (f) { self.addForce(f); });
  };
  ParticleSystem.prototype.addCollider = function (c) {
    if (c && (c.type === 'circle' || c.type === 'rect')) this.colliders.push(c);
    return c;
  };
  ParticleSystem.prototype.clear = function () {
    for (var i = 0; i < this.particles.length; i++) {
      var p = this.particles[i];
      if (p.emitter) p.emitter.aliveCount = Math.max(0, p.emitter.aliveCount - 1);
      this.pool.push(p.reset());
    }
    this.particles.length = 0;
    this._pendingSub.length = 0;
  };
  ParticleSystem.prototype.setPaused = function (v) { this.paused = !!v; return this; };
  ParticleSystem.prototype.aliveCount = function () { return this.particles.length; };
  // 直接生成單顆（自訂邏輯/測試用）。
  ParticleSystem.prototype.spawnOne = function (props) {
    var p = this.obtainParticle();
    if (!p) return null;
    props = props || {};
    p.x = num(props.x, 0); p.y = num(props.y, 0);
    p.prevX = p.x; p.prevY = p.y;
    p.vx = num(props.vx, 0); p.vy = num(props.vy, 0);
    p.maxLife = Math.max(0.01, num(props.lifetime, num(props.maxLife, 1)));
    p.life = p.maxLife; p.age = 0;
    p.sizeStart = num(props.sizeStart, num(props.size, 4));
    p.sizeEnd = num(props.sizeEnd, 0);
    p.size = p.sizeStart;
    p.rotation = num(props.rotation, 0);
    p.angularVel = num(props.angularVel, 0);
    p.gradient = props.gradient instanceof Gradient ? props.gradient
      : (props.gradient ? new Gradient(props.gradient) : fadeGradient(props.color || '#ffffff'));
    p.shape = props.shape || 'circle';
    p.blend = props.blend || 'source-over';
    p.gravityScale = num(props.gravityScale, 1);
    p.bounce = clamp(num(props.bounce, 0), 0, 1);
    p.seedPhase = this.rng() * TAU();
    p.alive = true;
    p.gradient.sample(0, p.color);
    return this.addAlive(p);
  };
  // 在指定位置爆發一組粒子（不建立常駐發射器）。
  ParticleSystem.prototype.burstAt = function (cfg, x, y, count) {
    var tmp = new Emitter(cfg, this);
    tmp.x = num(x, tmp.x); tmp.y = num(y, tmp.y);
    var n = count === undefined ? Math.max(1, tmp.config.burst || 24) : count;
    return tmp.emit(n, this, tmp.x, tmp.y);
  };

  // ===== 系統更新：發射 → 力場 → 積分 → 碰撞 → 死亡/子發射 =====
  ParticleSystem.prototype.update = function (dt) {
    if (this.paused) return 0;
    dt = clamp(num(dt, 0), 0, 0.1) * this.timeScale;
    if (dt <= 0) return this.particles.length;
    this.stats.updates++;
    var steps = this.substeps;
    var h = dt / steps;
    for (var s = 0; s < steps; s++) this._step(h);
    this._flushSubEmitters();
    return this.particles.length;
  };
  ParticleSystem.prototype._step = function (dt) {
    this.time += dt;
    var i, e;
    for (i = 0; i < this.emitters.length; i++) {
      e = this.emitters[i];
      e.update(dt, this);
      // 發射器速度逐幀衰減，避免 inheritVelocity 殘留。
      e.vx *= 0.6; e.vy *= 0.6;
    }
    // 移除已結束且不循環的發射器（保留供查詢的標記在 finished）。
    for (i = this.emitters.length - 1; i >= 0; i--) {
      if (this.emitters[i].finished && this.emitters[i].config.autoRemove) {
        this.emitters.splice(i, 1);
      }
    }
    var list = this.particles;
    for (i = list.length - 1; i >= 0; i--) {
      var p = list[i];
      p.age += dt;
      p.life -= dt;
      if (p.life <= 0) {
        this._killAt(i);
        continue;
      }
      p.prevX = p.x; p.prevY = p.y;
      p.ax = this.gravity.x * p.gravityScale + this.wind.x * p.windScale;
      p.ay = this.gravity.y * p.gravityScale + this.wind.y * p.windScale;
      if (this.drag) {
        p.ax -= p.vx * this.drag * p.dragScale;
        p.ay -= p.vy * this.drag * p.dragScale;
      }
      for (var f = 0; f < this.forces.length; f++) {
        var force = this.forces[f];
        if (force.enabled !== false) force.apply(p, dt, this);
      }
      p.vx += p.ax * dt;
      p.vy += p.ay * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      if (p.wobbleAmp) {
        // 側向擺動（落葉/雪花）：垂直於速度方向的正弦偏移。
        var wob = Math.sin(this.time * p.wobbleFreq + p.seedPhase) * p.wobbleAmp * dt;
        p.x += wob;
      }
      p.rotation += p.angularVel * dt;
      var t = p.lifeT();
      var sizeT = p.sizeCurve ? sampleCurve(p.sizeCurve, t, t) : t;
      p.size = Math.max(0, lerp(p.sizeStart, p.sizeEnd, clamp(sizeT, 0, 1.5)));
      if (p.gradient) p.gradient.sample(t, p.color);
      p.alpha = p.alphaCurve ? clamp(sampleCurve(p.alphaCurve, t, 1), 0, 1) : p.color.a;
      this._collide(p);
      if (this.bounds && !this._applyBounds(p)) { this._killAt(i); continue; }
      if (p.trail) {
        p.trailTimer += dt;
        if (p.trailTimer >= 0.016) {
          p.trailTimer = 0;
          p.trail.push({ x: p.x, y: p.y });
          while (p.trail.length > p.trailMax) p.trail.shift();
        }
      }
    }
  };
  ParticleSystem.prototype._killAt = function (index) {
    var p = this.particles[index];
    var last = this.particles.pop();
    if (index < this.particles.length) this.particles[index] = last;
    this.stats.died++;
    if (p.emitter) {
      p.emitter.aliveCount = Math.max(0, p.emitter.aliveCount - 1);
      if (p.emitter.config.onDeath) p.emitter.config.onDeath(p, p.emitter);
    }
    if (p.subEmitter) {
      this._pendingSub.push({
        sub: p.subEmitter, x: p.x, y: p.y,
        count: p.emitter ? p.emitter.config.subBurst : 6,
        vx: p.vx, vy: p.vy
      });
    }
    this.pool.push(p.reset());
  };
  ParticleSystem.prototype._flushSubEmitters = function () {
    if (!this._pendingSub.length) return;
    var queue = this._pendingSub;
    this._pendingSub = [];
    for (var i = 0; i < queue.length; i++) {
      var item = queue[i];
      var cfg = typeof item.sub === 'string' ? presetConfig(item.sub) : item.sub;
      if (!cfg) continue;
      cfg = shallowClone(cfg);
      cfg.rate = 0;
      if (cfg.system) this.applySystemHints(cfg.system);
      this.burstAt(cfg, item.x, item.y, item.count);
    }
  };
  ParticleSystem.prototype._collide = function (p) {
    if (this.groundY !== null && p.y > this.groundY) {
      p.y = this.groundY;
      var b = Math.max(p.bounce, this.groundBounce && p.bounce ? p.bounce : (p.bounce || 0));
      if (p.vy > 0) {
        p.vy = -p.vy * (p.bounce || this.groundBounce * (p.bounce ? 1 : 0));
        if (Math.abs(p.vy) < 12) p.vy = 0;
        p.vx *= (p.friction !== undefined ? p.friction : this.groundFriction);
        p.angularVel *= 0.7;
      }
      void b;
    }
    for (var i = 0; i < this.colliders.length; i++) {
      var c = this.colliders[i];
      if (c.type === 'circle') {
        var dx = p.x - c.x, dy = p.y - c.y;
        var rr = num(c.r, 20) + p.size * 0.5;
        var d2 = dx * dx + dy * dy;
        if (d2 < rr * rr && d2 > 0.0001) {
          var d = Math.sqrt(d2), nx = dx / d, ny = dy / d;
          p.x = c.x + nx * rr; p.y = c.y + ny * rr;
          var vn = p.vx * nx + p.vy * ny;
          if (vn < 0) {
            var rest = num(c.bounce, p.bounce || 0.4);
            p.vx -= (1 + rest) * vn * nx;
            p.vy -= (1 + rest) * vn * ny;
          }
        }
      } else if (c.type === 'rect') {
        var x0 = c.x, y0 = c.y, x1 = c.x + num(c.w, 40), y1 = c.y + num(c.h, 40);
        if (p.x > x0 && p.x < x1 && p.y > y0 && p.y < y1) {
          // 從最近邊推出。
          var dl = p.x - x0, dr = x1 - p.x, dtp = p.y - y0, db = y1 - p.y;
          var m = Math.min(dl, dr, dtp, db);
          var rest2 = num(c.bounce, p.bounce || 0.4);
          if (m === dtp) { p.y = y0; if (p.vy > 0) p.vy = -p.vy * rest2; }
          else if (m === db) { p.y = y1; if (p.vy < 0) p.vy = -p.vy * rest2; }
          else if (m === dl) { p.x = x0; if (p.vx > 0) p.vx = -p.vx * rest2; }
          else { p.x = x1; if (p.vx < 0) p.vx = -p.vx * rest2; }
        }
      }
    }
  };
  // 回傳 false 表示粒子應被移除（kill 模式出界）。
  ParticleSystem.prototype._applyBounds = function (p) {
    var b = this.bounds, mode = b.mode || 'kill';
    var x0 = num(b.x, 0), y0 = num(b.y, 0), x1 = x0 + num(b.w, 800), y1 = y0 + num(b.h, 600);
    if (mode === 'wrap') {
      if (p.x < x0) p.x = x1; else if (p.x > x1) p.x = x0;
      if (p.y < y0) p.y = y1; else if (p.y > y1) p.y = y0;
      return true;
    }
    if (mode === 'bounce') {
      if (p.x < x0) { p.x = x0; p.vx = Math.abs(p.vx) * 0.8; }
      if (p.x > x1) { p.x = x1; p.vx = -Math.abs(p.vx) * 0.8; }
      if (p.y < y0) { p.y = y0; p.vy = Math.abs(p.vy) * 0.8; }
      if (p.y > y1) { p.y = y1; p.vy = -Math.abs(p.vy) * 0.8; }
      return true;
    }
    return p.x >= x0 - 64 && p.x <= x1 + 64 && p.y >= y0 - 64 && p.y <= y1 + 64;
  };
  // 查詢：半徑內粒子、質心、平均速度（給 AI/互動用）。
  ParticleSystem.prototype.queryRadius = function (x, y, r, out) {
    out = out || [];
    var r2 = r * r;
    for (var i = 0; i < this.particles.length; i++) {
      var p = this.particles[i];
      var dx = p.x - x, dy = p.y - y;
      if (dx * dx + dy * dy <= r2) out.push(p);
    }
    return out;
  };
  ParticleSystem.prototype.centroid = function () {
    if (!this.particles.length) return { x: 0, y: 0, count: 0 };
    var sx = 0, sy = 0;
    for (var i = 0; i < this.particles.length; i++) { sx += this.particles[i].x; sy += this.particles[i].y; }
    return { x: sx / this.particles.length, y: sy / this.particles.length, count: this.particles.length };
  };
  ParticleSystem.prototype.applyImpulse = function (x, y, radius, power) {
    var affected = 0;
    for (var i = 0; i < this.particles.length; i++) {
      var p = this.particles[i];
      var dx = p.x - x, dy = p.y - y;
      var d = Math.sqrt(dx * dx + dy * dy) || 1;
      if (d > radius) continue;
      var f = power * (1 - d / radius);
      p.vx += (dx / d) * f; p.vy += (dy / d) * f;
      affected++;
    }
    return affected;
  };
  function shallowClone(o) {
    var out = {};
    for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) out[k] = o[k];
    return out;
  }

  // ===== 繪圖（guarded）=====
  function drawParticleShape(ctx, p) {
    var s = p.size;
    if (s <= 0.05) return;
    ctx.save();
    ctx.translate(p.x, p.y);
    if (p.rotation) ctx.rotate(p.rotation);
    ctx.fillStyle = colorCss(p.color, p.alpha / Math.max(0.0001, p.color.a || 1) * (p.color.a ? 1 : 1));
    ctx.fillStyle = 'rgba(' + Math.round(p.color.r) + ',' + Math.round(p.color.g) + ',' +
      Math.round(p.color.b) + ',' + clamp(p.alpha, 0, 1).toFixed(3) + ')';
    ctx.strokeStyle = ctx.fillStyle;
    switch (p.shape) {
      case 'rect':
        ctx.fillRect(-s / 2, -s / 2, s, s * 0.72);
        break;
      case 'star': {
        ctx.beginPath();
        for (var i = 0; i < 10; i++) {
          var r = i % 2 === 0 ? s : s * 0.45;
          var a = -Math.PI / 2 + i * Math.PI / 5;
          var px = Math.cos(a) * r, py = Math.sin(a) * r;
          if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
        }
        ctx.closePath(); ctx.fill();
        break;
      }
      case 'ring':
        ctx.lineWidth = Math.max(1, s * 0.18);
        ctx.beginPath(); ctx.arc(0, 0, s, 0, TAU()); ctx.stroke();
        break;
      case 'line': case 'spark': {
        var heading = Math.atan2(p.vy, p.vx);
        ctx.rotate(heading - p.rotation);
        ctx.lineWidth = Math.max(1, s * 0.28);
        ctx.lineCap = 'round';
        ctx.beginPath(); ctx.moveTo(-s * 1.6, 0); ctx.lineTo(s * 0.4, 0); ctx.stroke();
        break;
      }
      case 'diamond':
        ctx.beginPath();
        ctx.moveTo(0, -s); ctx.lineTo(s * 0.62, 0); ctx.lineTo(0, s); ctx.lineTo(-s * 0.62, 0);
        ctx.closePath(); ctx.fill();
        break;
      case 'cross':
        ctx.lineWidth = Math.max(1, s * 0.3); ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(-s, 0); ctx.lineTo(s, 0);
        ctx.moveTo(0, -s); ctx.lineTo(0, s);
        ctx.stroke();
        break;
      case 'leaf':
        ctx.beginPath();
        ctx.ellipse(0, 0, s, s * 0.45, 0, 0, TAU());
        ctx.fill();
        break;
      case 'bubble':
        ctx.lineWidth = 1.2;
        ctx.beginPath(); ctx.arc(0, 0, s, 0, TAU()); ctx.stroke();
        ctx.beginPath(); ctx.arc(-s * 0.35, -s * 0.35, s * 0.22, 0, TAU()); ctx.fill();
        break;
      case 'coin':
        ctx.beginPath(); ctx.ellipse(0, 0, s * Math.abs(Math.cos(p.rotation)) + 1, s, 0, 0, TAU()); ctx.fill();
        break;
      default: // circle
        ctx.beginPath(); ctx.arc(0, 0, s, 0, TAU()); ctx.fill();
        break;
    }
    ctx.restore();
  }
  ParticleSystem.prototype.draw = function (ctx, camera) {
    if (!ctx || typeof ctx.save !== 'function' || typeof ctx.beginPath !== 'function') return false;
    camera = camera || {};
    var camX = num(camera.x, 0), camY = num(camera.y, 0), zoom = num(camera.zoom, 1) || 1;
    ctx.save();
    if (camX || camY || zoom !== 1) {
      ctx.translate(-camX * zoom, -camY * zoom);
      ctx.scale(zoom, zoom);
    }
    var lastBlend = null;
    for (var i = 0; i < this.particles.length; i++) {
      var p = this.particles[i];
      if (p.blend !== lastBlend) {
        ctx.globalCompositeOperation = p.blend || 'source-over';
        lastBlend = p.blend;
      }
      if (p.trail && p.trail.length > 1) {
        // 軌跡緞帶：以漸細線段連接歷史點。
        ctx.save();
        ctx.lineCap = 'round'; ctx.lineJoin = 'round';
        for (var j = 1; j < p.trail.length; j++) {
          var tt = j / p.trail.length;
          ctx.strokeStyle = 'rgba(' + Math.round(p.color.r) + ',' + Math.round(p.color.g) + ',' +
            Math.round(p.color.b) + ',' + (clamp(p.alpha, 0, 1) * tt * 0.55).toFixed(3) + ')';
          ctx.lineWidth = Math.max(0.5, p.size * tt * 0.8);
          ctx.beginPath();
          ctx.moveTo(p.trail[j - 1].x, p.trail[j - 1].y);
          ctx.lineTo(p.trail[j].x, p.trail[j].y);
          ctx.stroke();
        }
        ctx.restore();
      }
      drawParticleShape(ctx, p);
    }
    ctx.globalCompositeOperation = 'source-over';
    ctx.restore();
    return true;
  };
  // 軌跡資料匯出（給外部緞帶渲染器）。
  ParticleSystem.prototype.trailData = function () {
    var out = [];
    for (var i = 0; i < this.particles.length; i++) {
      var p = this.particles[i];
      if (p.trail && p.trail.length > 1) {
        out.push({ points: p.trail.slice(), width: p.size, alpha: p.alpha,
          color: colorCss(p.color) });
      }
    }
    return out;
  };

  // ===== 序列化 =====
  ParticleSystem.prototype.serialize = function () {
    return {
      version: 1, maxParticles: this.maxParticles, timeScale: this.timeScale,
      gravity: { x: this.gravity.x, y: this.gravity.y },
      wind: { x: this.wind.x, y: this.wind.y }, drag: this.drag,
      groundY: this.groundY, bounds: this.bounds,
      forces: this.forces.map(serializeForce),
      emitters: this.emitters.map(function (e) { return serializeEmitterConfig(e.config); })
    };
  };
  ParticleSystem.deserialize = function (data) {
    if (!data || typeof data !== 'object') return new ParticleSystem();
    var sys = new ParticleSystem({
      maxParticles: data.maxParticles, timeScale: data.timeScale,
      gravityX: data.gravity && data.gravity.x, gravityY: data.gravity && data.gravity.y,
      windX: data.wind && data.wind.x, windY: data.wind && data.wind.y,
      drag: data.drag, groundY: data.groundY === null ? undefined : data.groundY,
      bounds: data.bounds || undefined
    });
    (data.forces || []).forEach(function (f) { sys.addForce(f); });
    (data.emitters || []).forEach(function (e) {
      var cfg = shallowClone(e);
      if (cfg.duration === null) cfg.duration = Infinity;
      sys.addEmitter(cfg);
    });
    return sys;
  };
  ParticleSystem.prototype.toJSON = function () { return this.serialize(); };

  // ===== 預設特效庫（每種皆為可覆寫的設定工廠）=====
  function mergePreset(base, overrides) {
    if (!overrides) return base;
    var out = shallowClone(base);
    for (var k in overrides) {
      if (!Object.prototype.hasOwnProperty.call(overrides, k)) continue;
      if (k === 'system' && overrides.system && base.system) {
        out.system = shallowClone(base.system);
        for (var sk in overrides.system) out.system[sk] = overrides.system[sk];
      } else out[k] = overrides[k];
    }
    return out;
  }
  function grad() { // grad([t,color],[t,color],...)
    var stops = [];
    for (var i = 0; i < arguments.length; i++) stops.push({ t: arguments[i][0], color: arguments[i][1] });
    return stops;
  }

  var PRESETS = {
    // 火焰：窄錐上升、白黃→橘→暗紅、加色混合、尺寸先漲後縮。
    fire: function (o) {
      return mergePreset({
        name: 'fire', rate: 90, shape: { type: 'circle', radius: 14 },
        lifetime: [0.35, 0.8], speed: [70, 150], angle: -Math.PI / 2, spread: 0.28,
        sizeStart: [10, 20], sizeEnd: 1, sizeCurve: [[0, 0.55], [0.3, 1], [1, 0.1]],
        gradient: grad([0, 'rgba(255,246,200,0.95)'], [0.25, 'rgba(255,180,60,0.9)'],
          [0.6, 'rgba(240,90,20,0.65)'], [1, 'rgba(120,20,0,0)']),
        gravityScale: -0.25, dragScale: 1.4, turbulenceScale: 0.5,
        blend: 'lighter', particleShape: 'circle',
        system: { drag: 0.9, forces: [{ type: 'turbulence', scale: 0.02, strength: 90, seed: 3 }] }
      }, o);
    },
    // 煙霧：慢速膨脹、灰階、低透明、受風影響大。
    smoke: function (o) {
      return mergePreset({
        name: 'smoke', rate: 22, shape: { type: 'circle', radius: 16 },
        lifetime: [1.8, 3.6], speed: [18, 46], angle: -Math.PI / 2, spread: 0.4,
        sizeStart: [12, 22], sizeEnd: [46, 78],
        gradient: grad([0, 'rgba(70,70,78,0.42)'], [0.5, 'rgba(110,110,118,0.30)'], [1, 'rgba(150,150,158,0)']),
        gravityScale: -0.06, windScale: 1.6, turbulenceScale: 0.8,
        angularVel: [-0.5, 0.5], particleShape: 'circle',
        system: { drag: 0.55, windX: 14, forces: [{ type: 'turbulence', scale: 0.008, strength: 55, seed: 11 }] }
      }, o);
    },
    // 爆炸：一次性全向爆發 + 死亡子火花。
    explosion: function (o) {
      return mergePreset({
        name: 'explosion', rate: 0, burst: 130, duration: 0.1, loop: false,
        shape: { type: 'circle', radius: 8 },
        lifetime: [0.4, 1.1], speed: [120, 460], angle: 0, spread: Math.PI,
        sizeStart: [6, 16], sizeEnd: 0, sizeCurve: 'easeOut',
        gradient: grad([0, 'rgba(255,255,230,1)'], [0.3, 'rgba(255,170,40,0.95)'],
          [0.7, 'rgba(220,60,10,0.7)'], [1, 'rgba(60,10,0,0)']),
        gravityScale: 0.35, dragScale: 1.6, blend: 'lighter',
        subEmitter: 'sparks', subBurst: 2,
        system: { drag: 1.7 }
      }, o);
    },
    // 火花：細長亮線、重力落下、彈跳。
    sparks: function (o) {
      return mergePreset({
        name: 'sparks', rate: 0, burst: 36, duration: 0.1, loop: false,
        lifetime: [0.3, 0.9], speed: [140, 420], angle: -Math.PI / 2, spread: 1.2,
        sizeStart: [1.6, 3.2], sizeEnd: 0.4,
        gradient: grad([0, 'rgba(255,255,220,1)'], [0.6, 'rgba(255,190,60,0.95)'], [1, 'rgba(255,90,0,0)']),
        gravityScale: 1, bounce: 0.55, friction: 0.75, blend: 'lighter',
        particleShape: 'spark', trailLength: 5,
        system: { gravityY: 620, drag: 0.25 }
      }, o);
    },
    // 魔法閃爍：緩升星點、呼吸式透明。
    magicSparkle: function (o) {
      return mergePreset({
        name: 'magicSparkle', rate: 42, shape: { type: 'circle', radius: 30 },
        lifetime: [0.9, 2.0], speed: [12, 52], angle: -Math.PI / 2, spread: 0.9,
        sizeStart: [2.5, 6], sizeEnd: 0.5, sizeCurve: 'bell', alphaCurve: 'bell',
        gradient: grad([0, 'rgba(210,170,255,0)'], [0.35, 'rgba(235,210,255,1)'],
          [0.7, 'rgba(150,110,255,0.9)'], [1, 'rgba(90,50,220,0)']),
        gravityScale: -0.05, angularVel: [-3, 3], blend: 'lighter', particleShape: 'star',
        system: { drag: 0.7, forces: [{ type: 'turbulence', scale: 0.015, strength: 70, seed: 21 }] }
      }, o);
    },
    // 治療：綠色十字與光點上浮。
    healing: function (o) {
      return mergePreset({
        name: 'healing', rate: 30, shape: { type: 'rect', width: 52, height: 10 },
        lifetime: [1.0, 1.9], speed: [34, 74], angle: -Math.PI / 2, spread: 0.22,
        sizeStart: [4, 8], sizeEnd: 2, alphaCurve: 'bell',
        gradient: grad([0, 'rgba(170,255,190,0)'], [0.3, 'rgba(120,255,160,0.95)'], [1, 'rgba(40,200,110,0)']),
        gravityScale: -0.12, wobbleAmp: 16, wobbleFreq: 2.6,
        blend: 'lighter', particleShape: 'cross',
        system: { drag: 0.5 }
      }, o);
    },
    // 雨：寬幅矩形上方生成、高速斜落、短線。
    rain: function (o) {
      return mergePreset({
        name: 'rain', rate: 420, shape: { type: 'rect', width: 900, height: 6 },
        lifetime: [0.55, 0.8], speed: [640, 820], angle: Math.PI / 2 + 0.14, spread: 0.02,
        sizeStart: [1.4, 2.4], sizeEnd: 1.4,
        gradient: grad([0, 'rgba(170,200,255,0.55)'], [1, 'rgba(150,185,255,0.35)']),
        gravityScale: 0.25, windScale: 0.35, particleShape: 'line',
        rotation: [0, 0], angularVel: [0, 0],
        system: { drag: 0.02 }
      }, o);
    },
    // 雪：慢落、擺動、大小不一。
    snow: function (o) {
      return mergePreset({
        name: 'snow', rate: 90, shape: { type: 'rect', width: 900, height: 8 },
        lifetime: [4.5, 8], speed: [26, 62], angle: Math.PI / 2, spread: 0.35,
        sizeStart: [1.6, 4.6], sizeEnd: [1.6, 4.6], alphaCurve: [[0, 0], [0.08, 1], [0.9, 1], [1, 0]],
        gradient: grad([0, 'rgba(255,255,255,0.95)'], [1, 'rgba(225,238,255,0.85)']),
        gravityScale: 0.05, windScale: 1.3, wobbleAmp: 34, wobbleFreq: 1.4,
        angularVel: [-1, 1], particleShape: 'circle',
        system: { drag: 0.35, windX: 10 }
      }, o);
    },
    // 落葉：翻轉橢圓、秋色、強擺動。
    leaves: function (o) {
      return mergePreset({
        name: 'leaves', rate: 16, shape: { type: 'rect', width: 760, height: 10 },
        lifetime: [4, 7.5], speed: [22, 55], angle: Math.PI / 2, spread: 0.55,
        sizeStart: [5, 9], sizeEnd: [5, 9],
        gradient: grad([0, 'rgba(222,140,50,0.95)'], [0.5, 'rgba(196,90,36,0.95)'], [1, 'rgba(150,60,30,0.9)']),
        gravityScale: 0.1, windScale: 1.5, wobbleAmp: 70, wobbleFreq: 2.2,
        angularVel: [-3.2, 3.2], particleShape: 'leaf',
        system: { drag: 0.8, windX: 22 }
      }, o);
    },
    // 灰塵：環境浮塵，極慢、微光。
    dust: function (o) {
      return mergePreset({
        name: 'dust', rate: 14, shape: { type: 'rect', width: 640, height: 420 },
        lifetime: [3, 7], speed: [3, 14], angle: 0, spread: Math.PI,
        sizeStart: [1, 3], sizeEnd: [1, 3], alphaCurve: 'bell',
        gradient: grad([0, 'rgba(255,240,210,0)'], [0.5, 'rgba(255,240,210,0.5)'], [1, 'rgba(255,240,210,0)']),
        gravityScale: 0, windScale: 0.5, turbulenceScale: 0.6, blend: 'lighter',
        system: { drag: 0.4, forces: [{ type: 'turbulence', scale: 0.006, strength: 26, seed: 5 }] }
      }, o);
    },
    // 泡泡：上浮、擺動、環形高光。
    bubbles: function (o) {
      return mergePreset({
        name: 'bubbles', rate: 26, shape: { type: 'rect', width: 180, height: 8 },
        lifetime: [2.2, 4.5], speed: [30, 78], angle: -Math.PI / 2, spread: 0.18,
        sizeStart: [3, 10], sizeEnd: [4, 13],
        gradient: grad([0, 'rgba(190,230,255,0.75)'], [1, 'rgba(160,215,255,0.25)']),
        gravityScale: -0.16, wobbleAmp: 26, wobbleFreq: 3.1,
        particleShape: 'bubble',
        system: { drag: 0.65 }
      }, o);
    },
    // 五彩紙屑：爆發、翻轉矩形、重力+高阻力如紙片。
    confetti: function (o) {
      return mergePreset({
        name: 'confetti', rate: 0, burst: 160, duration: 0.1, loop: false,
        lifetime: [1.8, 3.4], speed: [180, 480], angle: -Math.PI / 2, spread: 0.85,
        sizeStart: [4, 8], sizeEnd: [4, 8],
        gradient: grad([0, 'rgba(255,80,120,1)'], [0.33, 'rgba(255,205,60,1)'],
          [0.66, 'rgba(70,200,255,1)'], [1, 'rgba(140,255,150,0.9)']),
        gravityScale: 0.42, dragScale: 2.2, wobbleAmp: 46, wobbleFreq: 5,
        angularVel: [-9, 9], particleShape: 'rect', bounce: 0.15,
        system: { gravityY: 560, drag: 1.15 }
      }, o);
    },
    // 受擊星爆（無血腥）：星星放射。
    hitStars: function (o) {
      return mergePreset({
        name: 'hitStars', rate: 0, burst: 22, duration: 0.1, loop: false,
        lifetime: [0.35, 0.7], speed: [90, 260], angle: 0, spread: Math.PI,
        sizeStart: [5, 10], sizeEnd: 0, sizeCurve: 'pop', alphaCurve: 'easeOut',
        gradient: grad([0, 'rgba(255,250,190,1)'], [0.6, 'rgba(255,205,60,0.95)'], [1, 'rgba(255,150,30,0)']),
        gravityScale: 0.22, angularVel: [-6, 6], blend: 'lighter', particleShape: 'star',
        system: { gravityY: 420, drag: 1.3 }
      }, o);
    },
    // 傳送門漩渦：環形切線生成 + 渦流力場。
    portal: function (o) {
      return mergePreset({
        name: 'portal', rate: 150, shape: { type: 'disc-edge', radius: 64 },
        lifetime: [0.9, 1.7], speed: [60, 120], angle: 0, spread: 0.15,
        sizeStart: [3, 7], sizeEnd: 0.5, alphaCurve: 'bell',
        gradient: grad([0, 'rgba(120,220,255,0)'], [0.35, 'rgba(150,240,255,1)'],
          [0.75, 'rgba(120,90,255,0.9)'], [1, 'rgba(60,30,180,0)']),
        gravityScale: 0, blend: 'lighter', particleShape: 'circle', trailLength: 7,
        system: { drag: 0.35, forces: [{ type: 'vortex', x: 0, y: 0, strength: 720, radius: 190, inward: 0.4 }] }
      }, o);
    },
    // 瀑布水霧：底部擴散的白色膨脹霧。
    waterfallMist: function (o) {
      return mergePreset({
        name: 'waterfallMist', rate: 70, shape: { type: 'rect', width: 150, height: 14 },
        lifetime: [1.2, 2.6], speed: [16, 58], angle: -Math.PI / 2, spread: 1.0,
        sizeStart: [10, 20], sizeEnd: [38, 66],
        gradient: grad([0, 'rgba(240,250,255,0.5)'], [0.6, 'rgba(220,240,255,0.32)'], [1, 'rgba(210,235,255,0)']),
        gravityScale: -0.04, windScale: 0.9, turbulenceScale: 0.7,
        system: { drag: 0.7, forces: [{ type: 'turbulence', scale: 0.01, strength: 60, seed: 31 }] }
      }, o);
    },
    // 營火餘燼：細小亮點緩升、閃爍。
    campfireEmbers: function (o) {
      return mergePreset({
        name: 'campfireEmbers', rate: 26, shape: { type: 'circle', radius: 20 },
        lifetime: [1.4, 3.2], speed: [26, 84], angle: -Math.PI / 2, spread: 0.34,
        sizeStart: [1.4, 3.2], sizeEnd: 0.3, alphaCurve: [[0, 1], [0.2, 0.35], [0.4, 1], [0.65, 0.4], [1, 0]],
        gradient: grad([0, 'rgba(255,220,140,1)'], [0.6, 'rgba(255,140,40,0.9)'], [1, 'rgba(180,40,0,0)']),
        gravityScale: -0.1, wobbleAmp: 20, wobbleFreq: 2.8, blend: 'lighter',
        trailLength: 4,
        system: { drag: 0.55, windX: 8 }
      }, o);
    },
    // 升級光柱：直線上升光粒 + 環形擴散。
    levelUp: function (o) {
      return mergePreset({
        name: 'levelUp', rate: 120, duration: 1.4, loop: false,
        shape: { type: 'rect', width: 56, height: 8 },
        lifetime: [0.7, 1.3], speed: [190, 330], angle: -Math.PI / 2, spread: 0.1,
        sizeStart: [2.5, 5.5], sizeEnd: 0.4, alphaCurve: 'bell',
        gradient: grad([0, 'rgba(255,246,190,0)'], [0.3, 'rgba(255,236,150,1)'], [1, 'rgba(255,190,60,0)']),
        gravityScale: -0.08, blend: 'lighter', particleShape: 'diamond', trailLength: 8,
        system: { drag: 0.45 }
      }, o);
    },
    // 金幣爆發：金色橢圓翻轉、彈跳。
    coinBurst: function (o) {
      return mergePreset({
        name: 'coinBurst', rate: 0, burst: 42, duration: 0.1, loop: false,
        lifetime: [0.9, 1.7], speed: [160, 420], angle: -Math.PI / 2, spread: 0.75,
        sizeStart: [5, 8.5], sizeEnd: [5, 8.5],
        gradient: grad([0, 'rgba(255,226,110,1)'], [0.7, 'rgba(245,190,50,1)'], [1, 'rgba(210,150,30,0.95)']),
        gravityScale: 1, bounce: 0.5, friction: 0.72,
        angularVel: [-11, 11], particleShape: 'coin',
        system: { gravityY: 760, drag: 0.28 }
      }, o);
    },
    // 毒雲：綠色膨脹、貼地擴散。
    poisonCloud: function (o) {
      return mergePreset({
        name: 'poisonCloud', rate: 34, shape: { type: 'circle', radius: 34 },
        lifetime: [2.0, 4.2], speed: [12, 44], angle: 0, spread: Math.PI,
        sizeStart: [14, 26], sizeEnd: [42, 74],
        gradient: grad([0, 'rgba(110,220,90,0.4)'], [0.55, 'rgba(80,190,80,0.3)'], [1, 'rgba(50,140,70,0)']),
        gravityScale: 0.02, windScale: 1.1, turbulenceScale: 0.9,
        angularVel: [-0.4, 0.4],
        system: { drag: 0.6, forces: [{ type: 'turbulence', scale: 0.009, strength: 48, seed: 41 }] }
      }, o);
    },
    // 寒霜：冰藍菱形、緩降、閃爍。
    frost: function (o) {
      return mergePreset({
        name: 'frost', rate: 64, shape: { type: 'circle', radius: 46 },
        lifetime: [1.1, 2.4], speed: [18, 66], angle: Math.PI / 2, spread: 0.8,
        sizeStart: [2.5, 6], sizeEnd: 0.5, alphaCurve: 'bell', sizeCurve: 'bell',
        gradient: grad([0, 'rgba(220,245,255,0)'], [0.35, 'rgba(190,235,255,1)'],
          [0.75, 'rgba(120,200,255,0.85)'], [1, 'rgba(80,160,255,0)']),
        gravityScale: 0.08, wobbleAmp: 18, wobbleFreq: 2.0,
        angularVel: [-2.5, 2.5], blend: 'lighter', particleShape: 'diamond',
        system: { drag: 0.6 }
      }, o);
    }
  };
  // 別名，讓呼叫端用自然名稱。
  PRESETS.magic = PRESETS.magicSparkle;
  PRESETS.sparkle = PRESETS.magicSparkle;
  PRESETS.portalSwirl = PRESETS.portal;
  PRESETS.embers = PRESETS.campfireEmbers;
  PRESETS.levelUpRays = PRESETS.levelUp;
  PRESETS.coins = PRESETS.coinBurst;
  PRESETS.poison = PRESETS.poisonCloud;
  PRESETS.hitBurst = PRESETS.hitStars;
  PRESETS.mist = PRESETS.waterfallMist;

  function presetNames() {
    return ['fire', 'smoke', 'explosion', 'sparks', 'magicSparkle', 'healing', 'rain',
      'snow', 'leaves', 'dust', 'bubbles', 'confetti', 'hitStars', 'portal',
      'waterfallMist', 'campfireEmbers', 'levelUp', 'coinBurst', 'poisonCloud', 'frost'];
  }
  function presetConfig(name, overrides) {
    var fn = PRESETS[name];
    if (!fn) return null;
    return fn(overrides);
  }
  function createPresetSystem(name, x, y, overrides, systemOpts) {
    var sys = new ParticleSystem(systemOpts || {});
    var emitter = sys.addPreset(name, x || 0, y || 0, overrides);
    if (!emitter) return null;
    // 渦流等以原點為中心力場需移到發射器位置。
    sys.forces.forEach(function (f) {
      if ((f.type === 'vortex' || f.type === 'attractor' || f.type === 'orbit') && f.x === 0 && f.y === 0) {
        f.x = x || 0; f.y = y || 0;
      }
    });
    return sys;
  }
  // 一次性爆發 API：burst(system, presetOrConfig, x, y, overrides)
  function burst(system, preset, x, y, overrides) {
    if (!system || typeof system.burstAt !== 'function') return 0;
    var cfg = typeof preset === 'string' ? presetConfig(preset, overrides)
      : mergePreset(shallowClone(preset || {}), overrides);
    if (!cfg) return 0;
    if (cfg.system) {
      system.applySystemHints(cfg.system);
      system.forces.forEach(function (f) {
        if ((f.type === 'vortex') && f.x === 0 && f.y === 0) { f.x = x || 0; f.y = y || 0; }
      });
    }
    var count = cfg.burst > 0 ? cfg.burst : Math.max(12, Math.round((cfg.rate || 30) * 0.6));
    cfg.rate = 0;
    return system.burstAt(cfg, x || 0, y || 0, count);
  }

  // ===== 設定驗證 =====
  function validateConfig(cfg) {
    var errors = [], warnings = [];
    if (!cfg || typeof cfg !== 'object') {
      return { ok: false, errors: ['設定必須是物件'], warnings: warnings };
    }
    if (cfg.rate !== undefined && (!isNum(cfg.rate) || cfg.rate < 0)) errors.push('rate 必須是非負數');
    if (cfg.rate > 5000) warnings.push('rate 過高，可能超過粒子上限');
    if (cfg.burst !== undefined && (!isNum(cfg.burst) || cfg.burst < 0)) errors.push('burst 必須是非負數');
    if (cfg.shape && SHAPE_TYPES.indexOf(cfg.shape.type || 'point') < 0) {
      errors.push('未知發射形狀：' + cfg.shape.type);
    }
    ['lifetime', 'speed', 'sizeStart', 'sizeEnd'].forEach(function (k) {
      var v = cfg[k];
      if (Array.isArray(v) && v.length >= 2 && num(v[0], 0) > num(v[1], 0)) {
        warnings.push(k + ' 區間下限大於上限，將反向取樣');
      }
      if (isNum(v) && v < 0 && k !== 'speed') errors.push(k + ' 不可為負');
    });
    if (cfg.gradient && Array.isArray(cfg.gradient)) {
      cfg.gradient.forEach(function (s, i) {
        var t = Array.isArray(s) ? s[0] : s.t;
        if (!isNum(t) || t < 0 || t > 1) errors.push('gradient[' + i + '].t 必須在 0..1');
      });
    }
    if (cfg.subEmitter && typeof cfg.subEmitter === 'string' && !PRESETS[cfg.subEmitter]) {
      errors.push('未知子發射器預設：' + cfg.subEmitter);
    }
    if (cfg.duration !== undefined && cfg.duration !== Infinity && num(cfg.duration, -1) <= 0) {
      errors.push('duration 必須為正數或 Infinity');
    }
    return { ok: errors.length === 0, errors: errors, warnings: warnings };
  }
  function estimatePeak(cfg) {
    var c = normalizeEmitterConfig(cfg || {});
    var life = Math.max(rangeMid(c.lifetime, 1), 0.01);
    return Math.ceil(c.rate * life + c.burst);
  }

  // ===== 附著到實體的元件 =====
  // entity 可為 {x,y} 或 {position:{x,y}}；offset 為相對位移。
  function entityPos(entity) {
    if (!entity) return { x: 0, y: 0 };
    if (entity.position && isNum(entity.position.x)) return entity.position;
    return entity;
  }
  function attachTo(entity, systemOrPreset, opts) {
    opts = opts || {};
    var system, emitter;
    var pos = entityPos(entity);
    var ox = num(opts.offsetX, 0), oy = num(opts.offsetY, 0);
    if (systemOrPreset instanceof ParticleSystem) {
      system = systemOrPreset;
      emitter = opts.config ? system.addEmitter(mergePreset(shallowClone(opts.config),
        { x: num(pos.x, 0) + ox, y: num(pos.y, 0) + oy })) : system.emitters[0];
    } else if (typeof systemOrPreset === 'string') {
      system = opts.system || new ParticleSystem(opts.systemOpts || {});
      emitter = system.addPreset(systemOrPreset, num(pos.x, 0) + ox, num(pos.y, 0) + oy, opts.overrides);
      system.forces.forEach(function (f) {
        if (f.type === 'vortex' && f.x === 0 && f.y === 0) { f.x = emitter.x; f.y = emitter.y; }
      });
    } else if (systemOrPreset && typeof systemOrPreset === 'object') {
      system = opts.system || new ParticleSystem(opts.systemOpts || {});
      emitter = system.addEmitter(mergePreset(shallowClone(systemOrPreset),
        { x: num(pos.x, 0) + ox, y: num(pos.y, 0) + oy }));
    }
    var component = {
      entity: entity, system: system, emitter: emitter,
      offsetX: ox, offsetY: oy, enabled: true, ownsSystem: !opts.system,
      update: function (dt) {
        if (!this.enabled || !this.emitter) return 0;
        var p = entityPos(this.entity);
        this.emitter.setPosition(num(p.x, 0) + this.offsetX, num(p.y, 0) + this.offsetY);
        if (this.ownsSystem) return this.system.update(dt);
        return this.system.particles.length;
      },
      burst: function (count) {
        if (!this.emitter) return 0;
        return this.emitter.emit(count || this.emitter.config.burst || 24, this.system);
      },
      setEnabled: function (v) {
        this.enabled = !!v;
        if (this.emitter) this.emitter.active = !!v;
        return this;
      },
      detach: function () {
        if (this.emitter) this.system.removeEmitter(this.emitter);
        this.emitter = null;
        this.enabled = false;
      },
      draw: function (ctx, camera) { return this.system.draw(ctx, camera); }
    };
    if (entity && typeof entity === 'object') {
      entity.particleComponent = component;
    }
    return component;
  }

  // 天氣組合：同時建立雨+霧或雪+風等場景。
  function weatherSystem(kind, width, height) {
    var sys = new ParticleSystem({ maxParticles: 6000, bounds: { x: -80, y: -40, w: (width || 960) + 160, h: (height || 600) + 80, mode: 'kill' } });
    if (kind === 'rain') {
      sys.addPreset('rain', (width || 960) / 2, -10);
      sys.addPreset('waterfallMist', (width || 960) / 2, (height || 600) - 24, { rate: 26 });
    } else if (kind === 'snow') {
      sys.addPreset('snow', (width || 960) / 2, -10);
      sys.wind.x = 16;
    } else if (kind === 'autumn') {
      sys.addPreset('leaves', (width || 960) / 2, -10);
      sys.addPreset('dust', (width || 960) / 2, (height || 600) / 2);
    } else if (kind === 'campfire') {
      sys.addPreset('fire', (width || 960) / 2, (height || 600) - 90);
      sys.addPreset('smoke', (width || 960) / 2, (height || 600) - 130);
      sys.addPreset('campfireEmbers', (width || 960) / 2, (height || 600) - 90);
    }
    return sys;
  }

  // ===== 發射器運動控制器（軌道/擺盪/路徑）=====
  function orbitController(emitter, cx, cy, radius, angularSpeed, phase) {
    return {
      emitter: emitter, cx: cx, cy: cy, radius: num(radius, 80),
      speed: num(angularSpeed, 1.6), angle: num(phase, 0), enabled: true,
      update: function (dt) {
        if (!this.enabled) return;
        this.angle += this.speed * dt;
        this.emitter.setPosition(this.cx + Math.cos(this.angle) * this.radius,
          this.cy + Math.sin(this.angle) * this.radius);
        this.emitter.config.angle = this.angle + Math.PI / 2;
      }
    };
  }
  function oscillateController(emitter, cx, cy, ampX, ampY, freqX, freqY) {
    return {
      emitter: emitter, cx: cx, cy: cy, ampX: num(ampX, 60), ampY: num(ampY, 0),
      freqX: num(freqX, 0.8), freqY: num(freqY, 1.3), time: 0, enabled: true,
      update: function (dt) {
        if (!this.enabled) return;
        this.time += dt;
        this.emitter.setPosition(
          this.cx + Math.sin(this.time * this.freqX * TAU()) * this.ampX,
          this.cy + Math.sin(this.time * this.freqY * TAU()) * this.ampY);
      }
    };
  }
  // 沿折線路徑等速移動發射器（巡邏尾跡、魔法彈道）。
  function pathController(emitter, points, speed, loop) {
    var pts = (points || []).map(function (p) { return { x: num(p.x, 0), y: num(p.y, 0) }; });
    var lengths = [], total = 0;
    for (var i = 1; i < pts.length; i++) {
      var d = Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
      lengths.push(d); total += d;
    }
    return {
      emitter: emitter, points: pts, speed: num(speed, 120),
      loop: loop !== false, distance: 0, total: total, done: pts.length < 2,
      positionAt: function (dist) {
        if (!pts.length) return { x: 0, y: 0 };
        if (pts.length === 1) return pts[0];
        var d = this.loop && total > 0 ? ((dist % total) + total) % total : clamp(dist, 0, total);
        for (var j = 0; j < lengths.length; j++) {
          if (d <= lengths[j] || j === lengths.length - 1) {
            var t = lengths[j] > 0 ? clamp(d / lengths[j], 0, 1) : 0;
            return { x: lerp(pts[j].x, pts[j + 1].x, t), y: lerp(pts[j].y, pts[j + 1].y, t) };
          }
          d -= lengths[j];
        }
        return pts[pts.length - 1];
      },
      update: function (dt) {
        if (this.done) return;
        this.distance += this.speed * dt;
        if (!this.loop && this.distance >= total) { this.distance = total; this.done = true; }
        var p = this.positionAt(this.distance);
        this.emitter.setPosition(p.x, p.y);
      },
      reset: function () { this.distance = 0; this.done = pts.length < 2; }
    };
  }

  // ===== 組合圖樣設定（螺旋/噴泉/環爆/十字）=====
  function patternConfigs() {
    return {
      spiral: function (o) {
        return mergePreset({ name: 'spiral', rate: 120, lifetime: [1.2, 1.8],
          speed: [70, 95], angle: 0, spread: 0.04, sizeStart: [3, 5], sizeEnd: 0,
          gradient: grad([0, 'rgba(160,240,255,1)'], [1, 'rgba(120,80,255,0)']),
          gravityScale: 0, blend: 'lighter', trailLength: 6,
          system: { drag: 0.3 } }, o);
      },
      fountain: function (o) {
        return mergePreset({ name: 'fountain', rate: 160, lifetime: [1.1, 1.9],
          speed: [300, 430], angle: -Math.PI / 2, spread: 0.16,
          sizeStart: [2, 4], sizeEnd: 1.2, bounce: 0.35,
          gradient: grad([0, 'rgba(210,240,255,0.9)'], [1, 'rgba(120,190,255,0.15)']),
          gravityScale: 1, system: { gravityY: 720, drag: 0.12 } }, o);
      },
      ringBurst: function (o) {
        return mergePreset({ name: 'ringBurst', rate: 0, burst: 72, loop: false,
          duration: 0.1, shape: { type: 'ring', radius: 10, thickness: 1 },
          lifetime: [0.5, 0.85], speed: [230, 260], spread: 0.03,
          sizeStart: [3, 5], sizeEnd: 0, gravityScale: 0, blend: 'lighter',
          gradient: grad([0, 'rgba(255,255,255,1)'], [1, 'rgba(120,200,255,0)']),
          system: { drag: 1.6 } }, o);
      },
      shockwave: function (o) {
        return mergePreset({ name: 'shockwave', rate: 0, burst: 1, loop: false,
          duration: 0.1, lifetime: [0.45, 0.45], speed: [0, 0],
          sizeStart: [8, 8], sizeEnd: [190, 190], sizeCurve: 'easeOut',
          alphaCurve: 'easeOut', particleShape: 'ring', gravityScale: 0,
          gradient: grad([0, 'rgba(255,255,255,0.85)'], [1, 'rgba(255,255,255,0)']) }, o);
      }
    };
  }
  var PATTERNS = patternConfigs();

  // ===== 漸層預設庫 =====
  var GRADIENT_PRESETS = {
    fire: function () { return grad([0, '#fff6c8'], [0.4, '#ffb43c'], [0.75, '#f05a14'], [1, 'rgba(120,20,0,0)']); },
    ice: function () { return grad([0, '#e8fbff'], [0.6, '#8fd8ff'], [1, 'rgba(60,140,255,0)']); },
    poison: function () { return grad([0, '#c8ffb0'], [0.6, '#62d84e'], [1, 'rgba(30,110,40,0)']); },
    shadow: function () { return grad([0, 'rgba(70,50,110,0.85)'], [1, 'rgba(10,5,25,0)']); },
    holy: function () { return grad([0, '#ffffff'], [0.5, '#ffe98a'], [1, 'rgba(255,190,60,0)']); },
    bloodFree: function () { return grad([0, '#fff2b0'], [1, 'rgba(255,160,40,0)']); },
    rainbow: function () {
      return grad([0, '#ff5a5a'], [0.2, '#ffb84d'], [0.4, '#f7e94d'],
        [0.6, '#62d84e'], [0.8, '#4da6ff'], [1, '#b45aff']);
    }
  };

  // ===== 系統額外操作 =====
  ParticleSystem.prototype.killRadius = function (x, y, r) {
    var killed = 0;
    for (var i = this.particles.length - 1; i >= 0; i--) {
      var p = this.particles[i];
      if (Math.hypot(p.x - x, p.y - y) <= r) { this._killAt(i); killed++; }
    }
    this._flushSubEmitters();
    return killed;
  };
  ParticleSystem.prototype.sortByY = function () {
    this.particles.sort(function (a, b) { return a.y - b.y; });
    return this;
  };
  ParticleSystem.prototype.sortBySize = function (descending) {
    this.particles.sort(function (a, b) { return descending ? b.size - a.size : a.size - b.size; });
    return this;
  };
  ParticleSystem.prototype.recolor = function (gradient) {
    var g = gradient instanceof Gradient ? gradient : new Gradient(gradient);
    this.particles.forEach(function (p) { p.gradient = g; });
    this.emitters.forEach(function (e) { e.config.gradient = g; });
    return this;
  };
  ParticleSystem.prototype.scaleSpeed = function (factor) {
    this.particles.forEach(function (p) { p.vx *= factor; p.vy *= factor; });
    return this;
  };
  ParticleSystem.prototype.setEmitterRate = function (name, rate) {
    var changed = 0;
    this.emitters.forEach(function (e) {
      if (e.config.name === name) { e.config.rate = Math.max(0, rate); changed++; }
    });
    return changed;
  };
  ParticleSystem.prototype.debugInfo = function () {
    return {
      alive: this.particles.length, pooled: this.pool.length,
      maxParticles: this.maxParticles, emitters: this.emitters.length,
      forces: this.forces.length, time: this.time,
      spawned: this.stats.spawned, died: this.stats.died,
      peak: this.stats.peak, dropped: this.stats.dropped,
      utilization: this.maxParticles ? this.particles.length / this.maxParticles : 0
    };
  };
  // 螺旋發射：每幀旋轉發射角度，配合 spiral 圖樣。
  ParticleSystem.prototype.addSpiral = function (x, y, rotationsPerSecond, overrides) {
    var emitter = this.addEmitter(PATTERNS.spiral(mergePreset({ x: x, y: y }, overrides)));
    var controller = {
      emitter: emitter, angle: 0, speed: num(rotationsPerSecond, 1.2) * TAU(), enabled: true,
      update: function (dt) {
        if (!this.enabled) return;
        this.angle += this.speed * dt;
        this.emitter.config.angle = this.angle;
      }
    };
    emitter.controller = controller;
    return { emitter: emitter, controller: controller };
  };

  // ===== 多系統管理器 =====
  function ParticleManager() {
    this.systems = [];
    this.controllers = [];
    this.paused = false;
    this.timeScale = 1;
  }
  ParticleManager.prototype.add = function (system) {
    if (system && this.systems.indexOf(system) < 0) this.systems.push(system);
    return system;
  };
  ParticleManager.prototype.create = function (opts) {
    return this.add(new ParticleSystem(opts));
  };
  ParticleManager.prototype.createPreset = function (name, x, y, overrides) {
    var sys = createPresetSystem(name, x, y, overrides);
    if (sys) this.add(sys);
    return sys;
  };
  ParticleManager.prototype.addController = function (controller) {
    if (controller) this.controllers.push(controller);
    return controller;
  };
  ParticleManager.prototype.remove = function (system) {
    var i = this.systems.indexOf(system);
    if (i >= 0) this.systems.splice(i, 1);
    return i >= 0;
  };
  ParticleManager.prototype.update = function (dt) {
    if (this.paused) return 0;
    var scaled = num(dt, 0) * this.timeScale;
    this.controllers.forEach(function (c) { if (c.update) c.update(scaled); });
    var total = 0;
    this.systems.forEach(function (s) { total += s.update(scaled); });
    return total;
  };
  ParticleManager.prototype.draw = function (ctx, camera) {
    if (!ctx || typeof ctx.save !== 'function') return false;
    var ok = true;
    this.systems.forEach(function (s) { ok = s.draw(ctx, camera) && ok; });
    return ok;
  };
  ParticleManager.prototype.clear = function () {
    this.systems.forEach(function (s) { s.clear(); });
  };
  ParticleManager.prototype.totalAlive = function () {
    return this.systems.reduce(function (sum, s) { return sum + s.particles.length; }, 0);
  };
  ParticleManager.prototype.serialize = function () {
    return { version: 1, systems: this.systems.map(function (s) { return s.serialize(); }) };
  };
  ParticleManager.deserialize = function (data) {
    var mgr = new ParticleManager();
    ((data && data.systems) || []).forEach(function (s) {
      mgr.add(ParticleSystem.deserialize(s));
    });
    return mgr;
  };

  // ===== 組合特效（一鍵多層）=====
  function compositeExplosion(manager, x, y, scale) {
    var s = num(scale, 1);
    var systems = [];
    systems.push(manager.createPreset('explosion', x, y, { burst: Math.round(130 * s) }));
    systems.push(manager.createPreset('smoke', x, y - 10 * s,
      { rate: 0, burst: Math.round(26 * s), duration: 0.1, loop: false }));
    systems.push(manager.createPreset('sparks', x, y, { burst: Math.round(48 * s) }));
    var shock = new ParticleSystem();
    shock.burstAt(PATTERNS.shockwave({ sizeEnd: [190 * s, 190 * s] }), x, y, 1);
    manager.add(shock);
    systems.push(shock);
    return systems;
  }
  function compositeLevelUp(manager, x, y) {
    var systems = [];
    systems.push(manager.createPreset('levelUp', x, y));
    systems.push(manager.createPreset('magicSparkle', x, y - 40, { rate: 60 }));
    var ring = new ParticleSystem();
    ring.burstAt(PATTERNS.ringBurst({
      gradient: grad([0, 'rgba(255,240,170,1)'], [1, 'rgba(255,190,60,0)'])
    }), x, y, 56);
    manager.add(ring);
    systems.push(ring);
    return systems;
  }
  function compositeHit(manager, x, y, dirX) {
    var systems = [];
    systems.push(manager.createPreset('hitStars', x, y));
    systems.push(manager.createPreset('sparks', x, y, {
      burst: 18, angle: Math.atan2(0, num(dirX, 1)), spread: 0.7
    }));
    return systems;
  }
  function compositePortal(manager, x, y) {
    var systems = [];
    systems.push(manager.createPreset('portal', x, y));
    systems.push(manager.createPreset('magicSparkle', x, y, { rate: 24 }));
    systems.push(manager.createPreset('dust', x, y, { rate: 8 }));
    return systems;
  }
  // 依名稱分派組合特效，回傳建立的系統陣列。
  function playEffect(manager, name, x, y, opts) {
    opts = opts || {};
    switch (name) {
      case 'explosion': return compositeExplosion(manager, x, y, opts.scale);
      case 'levelUp': return compositeLevelUp(manager, x, y);
      case 'hit': return compositeHit(manager, x, y, opts.dirX);
      case 'portal': return compositePortal(manager, x, y);
      default: {
        var sys = manager.createPreset(name, x, y, opts.overrides);
        return sys ? [sys] : [];
      }
    }
  }

  E.particles = {
    ParticleSystem: ParticleSystem,
    Emitter: Emitter,
    Particle: Particle,
    Gradient: Gradient,
    presets: PRESETS,
    presetNames: presetNames,
    presetConfig: presetConfig,
    createPresetSystem: createPresetSystem,
    burst: burst,
    attachTo: attachTo,
    weatherSystem: weatherSystem,
    validateConfig: validateConfig,
    estimatePeak: estimatePeak,
    normalizeConfig: normalizeEmitterConfig,
    serializeConfig: serializeEmitterConfig,
    forces: {
      gravity: forceGravity, wind: forceWind, drag: forceDrag, vortex: forceVortex,
      attractor: forceAttractor, repulsor: forceRepulsor, turbulence: forceTurbulence,
      buoyancy: forceBuoyancy, orbit: forceOrbit, fromConfig: forceFromConfig
    },
    color: { parse: parseColor, lerp: lerpColor, css: colorCss, hex: colorToHex, fadeGradient: fadeGradient },
    noise: { value: valueNoise, fbm: fbm, turbulenceAt: turbulenceAt },
    sampleShape: sampleShape,
    sampleCurve: sampleCurve,
    makeRng: makeRng,
    ParticleManager: ParticleManager,
    playEffect: playEffect,
    composite: { explosion: compositeExplosion, levelUp: compositeLevelUp, hit: compositeHit, portal: compositePortal },
    patterns: PATTERNS,
    gradients: GRADIENT_PRESETS,
    controllers: {
      orbit: orbitController, oscillate: oscillateController, path: pathController
    },
    SHAPE_TYPES: SHAPE_TYPES.slice()
  };
  E.ParticleSystem = ParticleSystem;
  E.ParticleEmitter = Emitter;
})();
