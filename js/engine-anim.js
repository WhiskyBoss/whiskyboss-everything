globalThis.KOS = globalThis.KOS || {};
(function () {
  'use strict';
  var KOS = globalThis.KOS;
  KOS.engine = KOS.engine || {};
  var E = KOS.engine;

  // ===== 動畫引擎：精靈表、剪輯、狀態機、補間、骨骼 IK、關鍵影格 =====
  // 純邏輯可在 Node vm 執行；不依賴 DOM/canvas。

  function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }
  function lerp(a, b, t) { return a + (b - a) * t; }
  function isNum(v) { return typeof v === 'number' && isFinite(v); }
  function num(v, d) { return isNum(v) ? v : d; }
  function TAU() { return Math.PI * 2; }
  function wrapAngle(a) {
    while (a > Math.PI) a -= TAU();
    while (a < -Math.PI) a += TAU();
    return a;
  }
  function lerpAngle(a, b, t) { return a + wrapAngle(b - a) * t; }

  // ===== 緩動函式庫 =====
  var EASING = {
    linear: function (t) { return t; },
    easeInQuad: function (t) { return t * t; },
    easeOutQuad: function (t) { return 1 - (1 - t) * (1 - t); },
    easeInOutQuad: function (t) { return t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2; },
    easeInCubic: function (t) { return t * t * t; },
    easeOutCubic: function (t) { return 1 - Math.pow(1 - t, 3); },
    easeInOutCubic: function (t) { return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2; },
    easeInQuart: function (t) { return t * t * t * t; },
    easeOutQuart: function (t) { return 1 - Math.pow(1 - t, 4); },
    easeInOutQuart: function (t) { return t < 0.5 ? 8 * t * t * t * t : 1 - Math.pow(-2 * t + 2, 4) / 2; },
    easeInQuint: function (t) { return t * t * t * t * t; },
    easeOutQuint: function (t) { return 1 - Math.pow(1 - t, 5); },
    easeInOutQuint: function (t) { return t < 0.5 ? 16 * Math.pow(t, 5) : 1 - Math.pow(-2 * t + 2, 5) / 2; },
    easeInSine: function (t) { return 1 - Math.cos(t * Math.PI / 2); },
    easeOutSine: function (t) { return Math.sin(t * Math.PI / 2); },
    easeInOutSine: function (t) { return -(Math.cos(Math.PI * t) - 1) / 2; },
    easeInExpo: function (t) { return t <= 0 ? 0 : Math.pow(2, 10 * t - 10); },
    easeOutExpo: function (t) { return t >= 1 ? 1 : 1 - Math.pow(2, -10 * t); },
    easeInOutExpo: function (t) {
      if (t <= 0) return 0; if (t >= 1) return 1;
      return t < 0.5 ? Math.pow(2, 20 * t - 10) / 2 : (2 - Math.pow(2, -20 * t + 10)) / 2;
    },
    easeInCirc: function (t) { return 1 - Math.sqrt(Math.max(0, 1 - t * t)); },
    easeOutCirc: function (t) { return Math.sqrt(Math.max(0, 1 - (t - 1) * (t - 1))); },
    easeInOutCirc: function (t) {
      return t < 0.5
        ? (1 - Math.sqrt(Math.max(0, 1 - Math.pow(2 * t, 2)))) / 2
        : (Math.sqrt(Math.max(0, 1 - Math.pow(-2 * t + 2, 2))) + 1) / 2;
    },
    easeInBack: function (t) { var c = 1.70158; return (c + 1) * t * t * t - c * t * t; },
    easeOutBack: function (t) {
      var c = 1.70158, u = t - 1;
      return 1 + (c + 1) * u * u * u + c * u * u;
    },
    easeInOutBack: function (t) {
      var c = 1.70158 * 1.525;
      return t < 0.5
        ? (Math.pow(2 * t, 2) * ((c + 1) * 2 * t - c)) / 2
        : (Math.pow(2 * t - 2, 2) * ((c + 1) * (t * 2 - 2) + c) + 2) / 2;
    },
    easeOutElastic: function (t) {
      if (t <= 0) return 0; if (t >= 1) return 1;
      var c = TAU() / 3;
      return Math.pow(2, -10 * t) * Math.sin((t * 10 - 0.75) * c) + 1;
    },
    easeInElastic: function (t) {
      if (t <= 0) return 0; if (t >= 1) return 1;
      var c = TAU() / 3;
      return -Math.pow(2, 10 * t - 10) * Math.sin((t * 10 - 10.75) * c);
    },
    easeOutBounce: function (t) {
      var n = 7.5625, d = 2.75;
      if (t < 1 / d) return n * t * t;
      if (t < 2 / d) { t -= 1.5 / d; return n * t * t + 0.75; }
      if (t < 2.5 / d) { t -= 2.25 / d; return n * t * t + 0.9375; }
      t -= 2.625 / d; return n * t * t + 0.984375;
    },
    easeInBounce: function (t) { return 1 - EASING.easeOutBounce(1 - t); },
    easeInOutBounce: function (t) {
      return t < 0.5 ? (1 - EASING.easeOutBounce(1 - 2 * t)) / 2
        : (1 + EASING.easeOutBounce(2 * t - 1)) / 2;
    },
    // 遊戲常用別名與形狀曲線。
    easeIn: function (t) { return t * t; },
    easeOut: function (t) { return 1 - (1 - t) * (1 - t); },
    easeInOut: function (t) { return EASING.easeInOutQuad(t); },
    smoothstep: function (t) { t = clamp(t, 0, 1); return t * t * (3 - 2 * t); },
    smootherstep: function (t) { t = clamp(t, 0, 1); return t * t * t * (t * (t * 6 - 15) + 10); },
    bell: function (t) { return Math.sin(clamp(t, 0, 1) * Math.PI); },
    pop: function (t) { return t < 0.25 ? (t / 0.25) * 1.15 : 1.15 - ((t - 0.25) / 0.75) * 0.15; },
    steps: function (t) { return Math.floor(clamp(t, 0, 1) * 4) / 4; }
  };
  function ease(nameOrFn, t) {
    t = clamp(num(t, 0), 0, 1);
    if (typeof nameOrFn === 'function') return nameOrFn(t);
    if (E.math && E.math.easing && typeof E.math.easing[nameOrFn] === 'function' && !EASING[nameOrFn]) {
      return E.math.easing[nameOrFn](t);
    }
    var fn = EASING[nameOrFn] || EASING.linear;
    return fn(t);
  }
  function easingNames() { return Object.keys(EASING); }
  // 數值微分，供速度估計/動態模糊方向。
  function easeDerivative(name, t) {
    var h = 0.001;
    var a = ease(name, clamp(t - h, 0, 1)), b = ease(name, clamp(t + h, 0, 1));
    return (b - a) / (2 * h);
  }
  // cubic-bezier(x1,y1,x2,y2) 求解（牛頓法 + 二分後備）。
  function cubicBezier(x1, y1, x2, y2) {
    function sampleX(u) {
      var v = 1 - u;
      return 3 * v * v * u * x1 + 3 * v * u * u * x2 + u * u * u;
    }
    function sampleY(u) {
      var v = 1 - u;
      return 3 * v * v * u * y1 + 3 * v * u * u * y2 + u * u * u;
    }
    function sampleDX(u) {
      var v = 1 - u;
      return 3 * v * v * x1 + 6 * v * u * (x2 - x1) + 3 * u * u * (1 - x2);
    }
    return function (t) {
      t = clamp(t, 0, 1);
      var u = t;
      for (var i = 0; i < 6; i++) {
        var err = sampleX(u) - t;
        if (Math.abs(err) < 1e-6) break;
        var d = sampleDX(u);
        if (Math.abs(d) < 1e-6) break;
        u = clamp(u - err / d, 0, 1);
      }
      if (Math.abs(sampleX(u) - t) > 1e-4) {
        var lo = 0, hi = 1;
        for (var j = 0; j < 24; j++) {
          u = (lo + hi) / 2;
          if (sampleX(u) < t) lo = u; else hi = u;
        }
      }
      return sampleY(u);
    };
  }

  // ===== 值內插（number / vec2 / color / angle）=====
  function parseColor(c) {
    if (E.particles && E.particles.color) return E.particles.color.parse(c);
    if (c && typeof c === 'object' && !Array.isArray(c)) {
      return { r: num(c.r, 255), g: num(c.g, 255), b: num(c.b, 255), a: num(c.a, 1) };
    }
    if (Array.isArray(c)) return { r: num(c[0], 255), g: num(c[1], 255), b: num(c[2], 255), a: num(c[3], 1) };
    if (typeof c === 'string' && c[0] === '#') {
      var h = c.slice(1);
      if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
      var n = parseInt(h, 16);
      return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255, a: 1 };
    }
    return { r: 255, g: 255, b: 255, a: 1 };
  }
  function isColorLike(v) {
    return (typeof v === 'string' && (v[0] === '#' || v.indexOf('rgb') === 0)) ||
      (v && typeof v === 'object' && 'r' in v && 'g' in v && 'b' in v);
  }
  function isVecLike(v) {
    return v && typeof v === 'object' && isNum(v.x) && isNum(v.y) && !('r' in v);
  }
  function cloneValue(v) {
    if (isColorLike(v) && typeof v !== 'string') return parseColor(v);
    if (isVecLike(v)) return { x: v.x, y: v.y };
    if (v && typeof v === 'object') {
      var out = {};
      for (var k in v) if (isNum(v[k])) out[k] = v[k];
      return out;
    }
    return v;
  }
  // 依型別內插；out 可重用以減少配置。
  function interpolateValue(from, to, t, out) {
    if (isNum(from) && isNum(to)) return lerp(from, to, t);
    if (isColorLike(from) || isColorLike(to)) {
      var a = parseColor(from), b = parseColor(to);
      out = out && typeof out === 'object' ? out : {};
      out.r = lerp(a.r, b.r, t); out.g = lerp(a.g, b.g, t);
      out.b = lerp(a.b, b.b, t); out.a = lerp(a.a, b.a, t);
      return out;
    }
    if (isVecLike(from) && isVecLike(to)) {
      out = out && typeof out === 'object' ? out : {};
      out.x = lerp(from.x, to.x, t); out.y = lerp(from.y, to.y, t);
      if (isNum(from.z) || isNum(to.z)) out.z = lerp(num(from.z, 0), num(to.z, 0), t);
      return out;
    }
    if (from && to && typeof from === 'object' && typeof to === 'object') {
      out = out && typeof out === 'object' ? out : {};
      for (var k in to) {
        if (isNum(to[k])) out[k] = lerp(num(from[k], 0), to[k], t);
      }
      return out;
    }
    return t < 1 ? from : to;
  }

  // ===== 精靈表 =====
  function SpriteSheet(opts) {
    opts = opts || {};
    this.image = opts.image || null;         // 可為 canvas/Image/路徑字串（僅保存參照）
    this.imageWidth = num(opts.imageWidth, num(opts.width, 0));
    this.imageHeight = num(opts.imageHeight, num(opts.height, 0));
    this.frameWidth = num(opts.frameWidth, 32);
    this.frameHeight = num(opts.frameHeight, 32);
    this.margin = num(opts.margin, 0);
    this.spacing = num(opts.spacing, 0);
    this.columns = opts.columns ? Math.max(1, Math.floor(opts.columns))
      : Math.max(1, Math.floor((this.imageWidth - this.margin * 2 + this.spacing) /
          (this.frameWidth + this.spacing)) || 1);
    this.rows = opts.rows ? Math.max(1, Math.floor(opts.rows))
      : Math.max(1, Math.floor((this.imageHeight - this.margin * 2 + this.spacing) /
          (this.frameHeight + this.spacing)) || 1);
    this.frameCount = opts.frameCount ? Math.floor(opts.frameCount) : this.columns * this.rows;
    this.names = {}; // 名稱 → 影格索引（圖集）
    if (opts.names) for (var k in opts.names) this.names[k] = opts.names[k];
    this.frames = opts.frames || null; // 圖集模式：[{x,y,w,h,name}]
    if (this.frames) {
      this.frameCount = this.frames.length;
      var self = this;
      this.frames.forEach(function (f, i) { if (f.name) self.names[f.name] = i; });
    }
  }
  SpriteSheet.prototype.rect = function (index) {
    index = clamp(Math.floor(num(index, 0)), 0, Math.max(0, this.frameCount - 1));
    if (this.frames) {
      var f = this.frames[index];
      return { x: f.x, y: f.y, w: f.w || f.width, h: f.h || f.height, index: index, name: f.name || null };
    }
    var col = index % this.columns;
    var row = Math.floor(index / this.columns);
    return {
      x: this.margin + col * (this.frameWidth + this.spacing),
      y: this.margin + row * (this.frameHeight + this.spacing),
      w: this.frameWidth, h: this.frameHeight, index: index, col: col, row: row
    };
  };
  SpriteSheet.prototype.uv = function (index) {
    var r = this.rect(index);
    var w = this.imageWidth || (this.columns * this.frameWidth);
    var h = this.imageHeight || (this.rows * this.frameHeight);
    return { u0: r.x / w, v0: r.y / h, u1: (r.x + r.w) / w, v1: (r.y + r.h) / h };
  };
  SpriteSheet.prototype.frameByName = function (name) {
    return name in this.names ? this.names[name] : -1;
  };
  SpriteSheet.prototype.rowFrames = function (row, count) {
    var start = row * this.columns;
    var n = count === undefined ? this.columns : count;
    var out = [];
    for (var i = 0; i < n && start + i < this.frameCount; i++) out.push(start + i);
    return out;
  };
  SpriteSheet.prototype.rangeFrames = function (start, end) {
    var out = [];
    var step = end >= start ? 1 : -1;
    for (var i = start; step > 0 ? i <= end : i >= end; i += step) out.push(i);
    return out;
  };
  // 建立剪輯：frames 可為索引陣列或 [start,end]。
  SpriteSheet.prototype.clip = function (name, frames, opts) {
    opts = opts || {};
    var list = frames;
    if (Array.isArray(frames) && frames.length === 2 && opts.range) {
      list = this.rangeFrames(frames[0], frames[1]);
    }
    return new AnimationClip({
      name: name, frames: list, fps: opts.fps, loop: opts.loop,
      sheet: this, events: opts.events
    });
  };
  // 解析 TexturePacker 風格 JSON（frames 物件或陣列）。
  SpriteSheet.fromAtlas = function (json, image) {
    var frames = [];
    var src = (json && json.frames) || {};
    if (Array.isArray(src)) {
      src.forEach(function (f) {
        var fr = f.frame || f;
        frames.push({ name: f.filename || f.name, x: fr.x, y: fr.y, w: fr.w, h: fr.h });
      });
    } else {
      Object.keys(src).sort().forEach(function (name) {
        var fr = src[name].frame || src[name];
        frames.push({ name: name, x: fr.x, y: fr.y, w: fr.w, h: fr.h });
      });
    }
    var size = (json && json.meta && json.meta.size) || {};
    return new SpriteSheet({ image: image, frames: frames, imageWidth: size.w, imageHeight: size.h });
  };

  // ===== 動畫剪輯 =====
  var LOOP_MODES = ['once', 'loop', 'pingpong'];
  function AnimationClip(opts) {
    opts = opts || {};
    this.name = opts.name || 'clip';
    this.sheet = opts.sheet || null;
    this.fps = Math.max(0.1, num(opts.fps, 12));
    this.loop = LOOP_MODES.indexOf(opts.loop) >= 0 ? opts.loop : 'loop';
    this.frames = [];
    var raw = opts.frames || [];
    for (var i = 0; i < raw.length; i++) {
      var f = raw[i];
      if (typeof f === 'number') this.frames.push({ index: f, duration: null, event: null });
      else if (f && typeof f === 'object') {
        this.frames.push({
          index: num(f.index, num(f.frame, i)),
          duration: isNum(f.duration) ? f.duration : null,
          event: f.event || null, data: f.data || null
        });
      }
    }
    if (!this.frames.length) this.frames.push({ index: 0, duration: null, event: null });
    this.events = []; // {frame, name, data}
    var self = this;
    this.frames.forEach(function (f, i) {
      if (f.event) self.events.push({ frame: i, name: f.event, data: f.data });
    });
    (opts.events || []).forEach(function (e) { self.addEvent(e.frame, e.name, e.data); });
    this._recompute();
  }
  AnimationClip.prototype._recompute = function () {
    this.frameDurations = this.frames.map(function (f) {
      return f.duration !== null ? Math.max(0.001, f.duration) : 1 / this.fps;
    }, this);
    this.duration = this.frameDurations.reduce(function (s, d) { return s + d; }, 0);
    // 累積時間表，供二分查找。
    this._starts = [];
    var acc = 0;
    for (var i = 0; i < this.frameDurations.length; i++) {
      this._starts.push(acc);
      acc += this.frameDurations[i];
    }
  };
  AnimationClip.prototype.setFps = function (fps) {
    this.fps = Math.max(0.1, num(fps, this.fps));
    this._recompute();
    return this;
  };
  AnimationClip.prototype.addEvent = function (frame, name, data) {
    this.events.push({ frame: clamp(Math.floor(frame), 0, this.frames.length - 1), name: name, data: data || null });
    this.events.sort(function (a, b) { return a.frame - b.frame; });
    return this;
  };
  AnimationClip.prototype.frameCount = function () { return this.frames.length; };
  // 將任意時間正規化到剪輯時間軸（處理 loop/pingpong/once）。
  AnimationClip.prototype.normalizeTime = function (time) {
    var d = this.duration;
    if (d <= 0) return { time: 0, finished: true, cycle: 0 };
    if (this.loop === 'once') {
      return { time: clamp(time, 0, d), finished: time >= d, cycle: time >= d ? 1 : 0 };
    }
    if (this.loop === 'loop') {
      var cycle = Math.floor(time / d);
      return { time: ((time % d) + d) % d, finished: false, cycle: cycle };
    }
    // pingpong：週期 2d（不重複端點影格由 frameAt 處理）。
    var period = d * 2;
    var t = ((time % period) + period) % period;
    return { time: t <= d ? t : period - t, finished: false, cycle: Math.floor(time / period), reversed: t > d };
  };
  AnimationClip.prototype.frameAt = function (time) {
    var norm = this.normalizeTime(time);
    var t = Math.min(norm.time, this.duration - 1e-9);
    if (t < 0) t = 0;
    // 二分查找起始時間。
    var lo = 0, hi = this._starts.length - 1, idx = 0;
    while (lo <= hi) {
      var mid = (lo + hi) >> 1;
      if (this._starts[mid] <= t) { idx = mid; lo = mid + 1; } else hi = mid - 1;
    }
    return {
      frameIndex: idx,
      spriteIndex: this.frames[idx].index,
      localTime: t - this._starts[idx],
      frameDuration: this.frameDurations[idx],
      progress: this.duration ? norm.time / this.duration : 1,
      finished: norm.finished, cycle: norm.cycle, reversed: !!norm.reversed,
      rect: this.sheet ? this.sheet.rect(this.frames[idx].index) : null
    };
  };
  // 取得 (t0, t1] 區間內跨過的事件（含循環跨界）。
  AnimationClip.prototype.eventsBetween = function (t0, t1) {
    var out = [];
    if (t1 <= t0 || !this.events.length) return out;
    var guard = 0;
    var cursor = t0;
    while (cursor < t1 && guard++ < 64) {
      var norm = this.normalizeTime(cursor + 1e-9);
      var cycleStart;
      if (this.loop === 'loop') cycleStart = Math.floor((cursor + 1e-9) / this.duration) * this.duration;
      else if (this.loop === 'pingpong') cycleStart = Math.floor((cursor + 1e-9) / (this.duration * 2)) * this.duration * 2;
      else cycleStart = 0;
      var segmentEnd = Math.min(t1, cycleStart + (this.loop === 'pingpong' ? this.duration * 2 : this.duration));
      if (segmentEnd <= cursor) break;
      for (var i = 0; i < this.events.length; i++) {
        var ev = this.events[i];
        var evTime = this._starts[ev.frame];
        var candidates = [cycleStart + evTime];
        if (this.loop === 'pingpong') candidates.push(cycleStart + this.duration * 2 - evTime);
        for (var c = 0; c < candidates.length; c++) {
          var at = candidates[c];
          if (at > cursor + 1e-9 && at <= segmentEnd + 1e-9 && at <= t1 + 1e-9) {
            out.push({ name: ev.name, frame: ev.frame, data: ev.data, time: at, clip: this.name });
          }
        }
      }
      cursor = segmentEnd;
      if (this.loop === 'once') break;
    }
    out.sort(function (a, b) { return a.time - b.time; });
    return out;
  };

  // ===== Animator：播放/交叉淡化/事件 =====
  function Animator(opts) {
    opts = opts || {};
    this.clips = {};
    this.current = null;       // {clip, time, speed}
    this.previous = null;      // 淡出中的前一剪輯
    this.fadeDuration = 0;
    this.fadeElapsed = 0;
    this.speed = num(opts.speed, 1);
    this.paused = false;
    this.listeners = {};       // 事件名 → [fn]，'*' 為全部
    this.onFinished = typeof opts.onFinished === 'function' ? opts.onFinished : null;
    this.defaultFade = num(opts.defaultFade, 0.12);
    if (opts.clips) {
      for (var name in opts.clips) this.addClip(name, opts.clips[name]);
    }
  }
  Animator.prototype.addClip = function (name, clip) {
    if (typeof name === 'object' && name) { clip = name; name = clip.name; }
    if (!(clip instanceof AnimationClip)) clip = new AnimationClip(clip);
    clip.name = name || clip.name;
    this.clips[clip.name] = clip;
    return clip;
  };
  Animator.prototype.getClip = function (name) { return this.clips[name] || null; };
  Animator.prototype.clipNames = function () { return Object.keys(this.clips); };
  Animator.prototype.onEvent = function (name, fn) {
    if (typeof name === 'function') { fn = name; name = '*'; }
    (this.listeners[name] = this.listeners[name] || []).push(fn);
    return this;
  };
  Animator.prototype.offEvent = function (name, fn) {
    var list = this.listeners[name];
    if (list) {
      var i = list.indexOf(fn);
      if (i >= 0) list.splice(i, 1);
    }
    return this;
  };
  Animator.prototype._fire = function (ev) {
    var self = this;
    [ev.name, '*'].forEach(function (key) {
      (self.listeners[key] || []).slice().forEach(function (fn) { fn(ev, self); });
    });
  };
  Animator.prototype.play = function (name, opts) {
    opts = opts || {};
    var clip = typeof name === 'string' ? this.clips[name] : name;
    if (!clip) return false;
    if (this.current && this.current.clip === clip && !opts.restart) {
      if (opts.speed !== undefined) this.current.speed = opts.speed;
      return true;
    }
    var fade = opts.fade !== undefined ? num(opts.fade, 0) : this.defaultFade;
    if (this.current && fade > 0) {
      this.previous = this.current;
      this.fadeDuration = fade;
      this.fadeElapsed = 0;
    } else {
      this.previous = null;
      this.fadeDuration = 0;
    }
    this.current = {
      clip: clip, time: num(opts.startTime, 0),
      speed: num(opts.speed, 1), finishedFired: false
    };
    this.paused = false;
    return true;
  };
  Animator.prototype.stop = function () {
    this.current = null; this.previous = null; this.fadeDuration = 0;
    return this;
  };
  Animator.prototype.pause = function () { this.paused = true; return this; };
  Animator.prototype.resume = function () { this.paused = false; return this; };
  Animator.prototype.seek = function (time) {
    if (this.current) { this.current.time = Math.max(0, time); this.current.finishedFired = false; }
    return this;
  };
  Animator.prototype.seekNormalized = function (t) {
    if (this.current) this.seek(clamp(t, 0, 1) * this.current.clip.duration);
    return this;
  };
  Animator.prototype.setSpeed = function (speed) { this.speed = num(speed, 1); return this; };
  Animator.prototype.isPlaying = function (name) {
    if (!this.current || this.paused) return false;
    return name ? this.current.clip.name === name : true;
  };
  Animator.prototype.currentClipName = function () {
    return this.current ? this.current.clip.name : null;
  };
  Animator.prototype.update = function (dt) {
    if (this.paused || !this.current) return this.sample();
    var step = num(dt, 0) * this.speed * this.current.speed;
    if (step !== 0) {
      var from = this.current.time;
      this.current.time += step;
      if (this.current.time < 0) this.current.time = 0;
      if (step > 0) {
        var events = this.current.clip.eventsBetween(from, this.current.time);
        for (var i = 0; i < events.length; i++) this._fire(events[i]);
      }
      var norm = this.current.clip.normalizeTime(this.current.time);
      if (norm.finished && !this.current.finishedFired) {
        this.current.finishedFired = true;
        this._fire({ name: 'finished', clip: this.current.clip.name, frame: this.current.clip.frames.length - 1 });
        if (this.onFinished) this.onFinished(this.current.clip.name, this);
      }
    }
    if (this.previous) {
      this.previous.time += num(dt, 0) * this.speed * this.previous.speed;
      this.fadeElapsed += Math.abs(num(dt, 0));
      if (this.fadeElapsed >= this.fadeDuration) {
        this.previous = null; this.fadeDuration = 0; this.fadeElapsed = 0;
      }
    }
    return this.sample();
  };
  // 目前取樣：含交叉淡化權重，供渲染器疊繪。
  Animator.prototype.sample = function () {
    if (!this.current) return null;
    var cur = this.current.clip.frameAt(this.current.time);
    var fadeT = this.previous && this.fadeDuration > 0
      ? clamp(this.fadeElapsed / this.fadeDuration, 0, 1) : 1;
    var out = {
      clip: this.current.clip.name, frameIndex: cur.frameIndex,
      spriteIndex: cur.spriteIndex, rect: cur.rect, progress: cur.progress,
      finished: cur.finished, weight: fadeT, time: this.current.time,
      previous: null
    };
    if (this.previous) {
      var prev = this.previous.clip.frameAt(this.previous.time);
      out.previous = {
        clip: this.previous.clip.name, frameIndex: prev.frameIndex,
        spriteIndex: prev.spriteIndex, rect: prev.rect, weight: 1 - fadeT
      };
    }
    return out;
  };
  Animator.prototype.currentFrame = function () {
    var s = this.sample();
    return s ? s.spriteIndex : -1;
  };

  // ===== 動畫狀態機 =====
  function AnimStateMachine(opts) {
    opts = opts || {};
    this.animator = opts.animator || new Animator();
    this.states = {};        // name → {clip, speed, blendTree, onEnter, onExit}
    this.transitions = [];   // {from,to,conditions,exitTime,fade,priority}
    this.params = {};        // name → {type:'bool'|'float'|'trigger', value}
    this.current = null;
    this.timeInState = 0;
    this.listeners = [];
    if (opts.states) for (var s in opts.states) this.addState(s, opts.states[s]);
    if (opts.transitions) {
      var self = this;
      opts.transitions.forEach(function (t) { self.addTransition(t); });
    }
    if (opts.params) for (var p in opts.params) this.defineParam(p, opts.params[p]);
    if (opts.initial) this.enter(opts.initial, true);
  }
  AnimStateMachine.prototype.defineParam = function (name, typeOrValue) {
    var type = 'float', value = 0;
    if (typeof typeOrValue === 'string') type = typeOrValue;
    else if (typeof typeOrValue === 'boolean') { type = 'bool'; value = typeOrValue; }
    else if (isNum(typeOrValue)) { type = 'float'; value = typeOrValue; }
    else if (typeOrValue && typeof typeOrValue === 'object') {
      type = typeOrValue.type || 'float';
      value = typeOrValue.value !== undefined ? typeOrValue.value : (type === 'bool' ? false : 0);
    }
    if (type === 'bool') value = !!value;
    if (type === 'trigger') value = false;
    this.params[name] = { type: type, value: value };
    return this;
  };
  AnimStateMachine.prototype._param = function (name, type) {
    if (!this.params[name]) this.defineParam(name, type || 'float');
    return this.params[name];
  };
  AnimStateMachine.prototype.setBool = function (name, v) { this._param(name, 'bool').value = !!v; return this; };
  AnimStateMachine.prototype.getBool = function (name) { return !!this._param(name, 'bool').value; };
  AnimStateMachine.prototype.setFloat = function (name, v) { this._param(name, 'float').value = num(v, 0); return this; };
  AnimStateMachine.prototype.getFloat = function (name) { return num(this._param(name, 'float').value, 0); };
  AnimStateMachine.prototype.setTrigger = function (name) { this._param(name, 'trigger').value = true; return this; };
  AnimStateMachine.prototype.resetTrigger = function (name) { this._param(name, 'trigger').value = false; return this; };
  AnimStateMachine.prototype.addState = function (name, def) {
    def = def || {};
    var clip = def.clip || def;
    var clipName = null;
    if (typeof clip === 'string') clipName = clip;
    else if (clip instanceof AnimationClip || (clip && clip.frames)) {
      clipName = this.animator.addClip(name, clip).name;
    }
    this.states[name] = {
      name: name, clip: clipName,
      speed: num(def.speed, 1),
      blendTree: def.blendTree || null, // {param, thresholds:[{value,clip}]}
      onEnter: typeof def.onEnter === 'function' ? def.onEnter : null,
      onExit: typeof def.onExit === 'function' ? def.onExit : null
    };
    if (def.blendTree && def.blendTree.thresholds) {
      var self = this;
      def.blendTree.thresholds.forEach(function (th) {
        if (th.clip && typeof th.clip !== 'string') {
          th.clip = self.animator.addClip(name + '@' + th.value, th.clip).name;
        }
      });
    }
    return this;
  };
  AnimStateMachine.prototype.addTransition = function (t) {
    this.transitions.push({
      from: t.from || '*', to: t.to,
      conditions: t.conditions || (t.condition ? [t.condition] : []),
      exitTime: t.exitTime === undefined ? null : num(t.exitTime, 1), // 0..1 正規化
      fade: t.fade, priority: num(t.priority, 0)
    });
    this.transitions.sort(function (a, b) { return b.priority - a.priority; });
    return this;
  };
  AnimStateMachine.prototype.onTransition = function (fn) { this.listeners.push(fn); return this; };
  AnimStateMachine.prototype._conditionMet = function (cond) {
    var p = this.params[cond.param];
    if (!p) return false;
    if (p.type === 'trigger') return !!p.value;
    if (p.type === 'bool') {
      var want = cond.value === undefined ? true : !!cond.value;
      return !!p.value === want;
    }
    var v = num(p.value, 0), target = num(cond.value, 0);
    switch (cond.op || '>') {
      case '>': return v > target;
      case '>=': return v >= target;
      case '<': return v < target;
      case '<=': return v <= target;
      case '==': case '=': return Math.abs(v - target) < 1e-9;
      case '!=': return Math.abs(v - target) >= 1e-9;
      case 'between': return v >= num(cond.min, -Infinity) && v <= num(cond.max, Infinity);
      default: return false;
    }
  };
  AnimStateMachine.prototype.enter = function (name, instant) {
    var next = this.states[name];
    if (!next) return false;
    var prev = this.current ? this.states[this.current] : null;
    if (prev && prev.onExit) prev.onExit(this);
    this.current = name;
    this.timeInState = 0;
    if (next.blendTree) {
      var blend = this.blendSample(name);
      if (blend.primary) this.animator.play(blend.primary, { fade: instant ? 0 : 0.12, speed: next.speed, restart: true });
    } else if (next.clip) {
      this.animator.play(next.clip, { fade: instant ? 0 : 0.12, speed: next.speed, restart: true });
    }
    if (next.onEnter) next.onEnter(this);
    var self = this;
    this.listeners.forEach(function (fn) { fn(prev ? prev.name : null, name, self); });
    return true;
  };
  // 1D 混合樹：依參數值在門檻剪輯間算權重。
  AnimStateMachine.prototype.blendSample = function (stateName) {
    var state = this.states[stateName || this.current];
    if (!state || !state.blendTree) return { primary: state ? state.clip : null, weights: [] };
    var tree = state.blendTree;
    var value = this.getFloat(tree.param);
    var ths = tree.thresholds.slice().sort(function (a, b) { return a.value - b.value; });
    if (!ths.length) return { primary: null, weights: [] };
    if (value <= ths[0].value) {
      return { primary: ths[0].clip, weights: [{ clip: ths[0].clip, weight: 1 }], value: value };
    }
    if (value >= ths[ths.length - 1].value) {
      var last = ths[ths.length - 1];
      return { primary: last.clip, weights: [{ clip: last.clip, weight: 1 }], value: value };
    }
    for (var i = 1; i < ths.length; i++) {
      if (value <= ths[i].value) {
        var span = ths[i].value - ths[i - 1].value || 1;
        var t = (value - ths[i - 1].value) / span;
        return {
          primary: t < 0.5 ? ths[i - 1].clip : ths[i].clip, value: value,
          weights: [
            { clip: ths[i - 1].clip, weight: 1 - t },
            { clip: ths[i].clip, weight: t }
          ]
        };
      }
    }
    return { primary: ths[0].clip, weights: [{ clip: ths[0].clip, weight: 1 }], value: value };
  };
  AnimStateMachine.prototype.update = function (dt) {
    dt = num(dt, 0);
    this.timeInState += dt;
    var state = this.current ? this.states[this.current] : null;
    // 混合樹：參數跨過中點時切換主剪輯（保留播放進度比例）。
    if (state && state.blendTree) {
      var blend = this.blendSample(this.current);
      if (blend.primary && this.animator.currentClipName() !== blend.primary) {
        var progress = this.animator.sample() ? this.animator.sample().progress : 0;
        this.animator.play(blend.primary, { fade: 0.15, speed: state.speed, restart: true });
        this.animator.seekNormalized(progress);
      }
    }
    this.animator.update(dt);
    // 檢查轉移（依優先序）。
    for (var i = 0; i < this.transitions.length; i++) {
      var tr = this.transitions[i];
      if (tr.from !== '*' && tr.from !== this.current) continue;
      if (tr.to === this.current && tr.from !== '*') continue;
      if (tr.exitTime !== null) {
        var sample = this.animator.sample();
        var progressNow = sample ? sample.progress : 1;
        var finished = sample ? sample.finished : true;
        if (!finished && progressNow < tr.exitTime) continue;
      }
      var all = true;
      for (var c = 0; c < tr.conditions.length; c++) {
        if (!this._conditionMet(tr.conditions[c])) { all = false; break; }
      }
      if (!all) continue;
      // 消耗觸發器。
      tr.conditions.forEach(function (cond) {
        var p = this.params[cond.param];
        if (p && p.type === 'trigger') p.value = false;
      }, this);
      this.enter(tr.to);
      break;
    }
    return this.current;
  };
  AnimStateMachine.prototype.currentState = function () { return this.current; };

  // ===== 補間（Tween）引擎 =====
  var tweenIdSeq = 1;
  function Tween(target, props, opts) {
    opts = opts || {};
    this.id = tweenIdSeq++;
    this.target = target || {};
    this.props = props || {};
    this.duration = Math.max(0.0001, num(opts.duration, 0.5));
    this.delay = Math.max(0, num(opts.delay, 0));
    this.ease = opts.ease || opts.easing || 'easeOutQuad';
    this.yoyo = !!opts.yoyo;
    this.repeat = opts.repeat === undefined ? 0 : opts.repeat; // -1/ Infinity = 無限
    this.repeatDelay = Math.max(0, num(opts.repeatDelay, 0));
    this.onUpdate = typeof opts.onUpdate === 'function' ? opts.onUpdate : null;
    this.onComplete = typeof opts.onComplete === 'function' ? opts.onComplete : null;
    this.onRepeat = typeof opts.onRepeat === 'function' ? opts.onRepeat : null;
    this.onStart = typeof opts.onStart === 'function' ? opts.onStart : null;
    this.time = 0;             // 含 delay 的總時間
    this.cycle = 0;
    this.paused = false;
    this.killed = false;
    this.done = false;
    this.started = false;
    this._from = null;         // 首次啟動時擷取起始值
    this._keys = Object.keys(this.props);
    if (opts.from) {
      // fromTo：先寫入起始值。
      for (var k in opts.from) this.target[k] = cloneValue(opts.from[k]);
    }
  }
  Tween.prototype._capture = function () {
    this._from = {};
    for (var i = 0; i < this._keys.length; i++) {
      var k = this._keys[i];
      var cur = this.target[k];
      if (cur === undefined) cur = isNum(this.props[k]) ? 0 : cloneValue(this.props[k]);
      this._from[k] = cloneValue(cur);
    }
  };
  Tween.prototype.totalDuration = function () {
    if (this.repeat < 0 || this.repeat === Infinity) return Infinity;
    var cycles = this.repeat + 1;
    return this.delay + cycles * this.duration + this.repeat * this.repeatDelay;
  };
  Tween.prototype.progress = function () {
    var local = clamp((this.time - this.delay) / this.duration, 0, 1);
    return local;
  };
  Tween.prototype._apply = function (t) {
    if (!this._from) this._capture();
    var eased = ease(this.ease, clamp(t, 0, 1));
    for (var i = 0; i < this._keys.length; i++) {
      var k = this._keys[i];
      var from = this._from[k], to = this.props[k];
      if (isNum(from) && isNum(to)) this.target[k] = lerp(from, to, eased);
      else if (isVecLike(from) && isVecLike(to)) {
        if (!isVecLike(this.target[k])) this.target[k] = { x: from.x, y: from.y };
        this.target[k].x = lerp(from.x, to.x, eased);
        this.target[k].y = lerp(from.y, to.y, eased);
        if (isNum(from.z) || isNum(to.z)) this.target[k].z = lerp(num(from.z, 0), num(to.z, 0), eased);
      } else if (isColorLike(from) || isColorLike(to)) {
        if (!this.target[k] || typeof this.target[k] !== 'object') this.target[k] = parseColor(from);
        interpolateValue(from, to, eased, this.target[k]);
      } else {
        this.target[k] = interpolateValue(from, to, eased, this.target[k]);
      }
    }
    if (this.onUpdate) this.onUpdate(this, eased);
  };
  Tween.prototype.update = function (dt) {
    if (this.paused || this.killed || this.done) return this.done;
    dt = Math.max(0, num(dt, 0));
    this.time += dt;
    if (this.time < this.delay) return false;
    if (!this.started) {
      this.started = true;
      this._capture();
      if (this.onStart) this.onStart(this);
    }
    var local = this.time - this.delay;
    var cycleSpan = this.duration + this.repeatDelay;
    var cycle = Math.floor(local / cycleSpan);
    var inCycle = local - cycle * cycleSpan;
    var maxCycles = (this.repeat < 0 || this.repeat === Infinity) ? Infinity : this.repeat + 1;
    if (cycle >= maxCycles) {
      // 結束：停在最後一週期的終點（yoyo 奇數週期回到起點）。
      var lastCycle = maxCycles - 1;
      var endT = (this.yoyo && lastCycle % 2 === 1) ? 0 : 1;
      this._apply(endT);
      this.done = true;
      if (this.onComplete) this.onComplete(this);
      return true;
    }
    if (cycle !== this.cycle) {
      this.cycle = cycle;
      if (this.onRepeat) this.onRepeat(this, cycle);
    }
    var t = clamp(inCycle / this.duration, 0, 1);
    if (this.yoyo && cycle % 2 === 1) t = 1 - t;
    this._apply(t);
    return false;
  };
  Tween.prototype.seek = function (time) {
    this.time = Math.max(0, num(time, 0));
    this.done = false; this.killed = false;
    if (this.time >= this.delay) {
      if (!this.started) { this.started = true; this._capture(); }
      var local = this.time - this.delay;
      var cycleSpan = this.duration + this.repeatDelay;
      var cycle = Math.floor(local / cycleSpan);
      var t = clamp((local - cycle * cycleSpan) / this.duration, 0, 1);
      if (this.yoyo && cycle % 2 === 1) t = 1 - t;
      this.cycle = cycle;
      this._apply(t);
    }
    return this;
  };
  Tween.prototype.pause = function () { this.paused = true; return this; };
  Tween.prototype.resume = function () { this.paused = false; return this; };
  Tween.prototype.kill = function () { this.killed = true; return this; };
  Tween.prototype.finish = function () {
    var total = this.totalDuration();
    if (total === Infinity) { this._apply(1); this.done = true; }
    else this.seek(total);
    if (!this.done) {
      this.done = true;
      if (this.onComplete) this.onComplete(this);
    }
    return this;
  };
  Tween.prototype.restart = function () {
    this.time = 0; this.cycle = 0; this.done = false; this.killed = false;
    this.started = false; this._from = null;
    return this;
  };

  function TweenManager() {
    this.tweens = [];
    this.timeScale = 1;
    this.paused = false;
  }
  TweenManager.prototype.add = function (tween) {
    if (tween) this.tweens.push(tween);
    return tween;
  };
  TweenManager.prototype.to = function (target, props, opts) {
    return this.add(new Tween(target, props, opts));
  };
  TweenManager.prototype.fromTo = function (target, from, to, opts) {
    opts = opts || {};
    opts.from = from;
    return this.add(new Tween(target, to, opts));
  };
  TweenManager.prototype.update = function (dt) {
    if (this.paused) return 0;
    var step = num(dt, 0) * this.timeScale;
    var alive = 0;
    for (var i = this.tweens.length - 1; i >= 0; i--) {
      var tw = this.tweens[i];
      tw.update(step);
      if (tw.done || tw.killed) this.tweens.splice(i, 1);
      else alive++;
    }
    return alive;
  };
  TweenManager.prototype.killOf = function (target) {
    var n = 0;
    this.tweens.forEach(function (tw) { if (tw.target === target) { tw.kill(); n++; } });
    this.tweens = this.tweens.filter(function (tw) { return !tw.killed; });
    return n;
  };
  TweenManager.prototype.killAll = function () {
    this.tweens.forEach(function (tw) { tw.kill(); });
    this.tweens.length = 0;
  };
  TweenManager.prototype.count = function () { return this.tweens.length; };
  TweenManager.prototype.pauseAll = function () { this.paused = true; };
  TweenManager.prototype.resumeAll = function () { this.paused = false; };

  var defaultTweens = new TweenManager();

  // ===== 序列/平行群組/時間軸 =====
  // Sequence：子補間依序播放；Parallel：同時播放。兩者皆有 update(dt)。
  function TweenGroup(children, parallel) {
    this.children = children || [];
    this.parallel = !!parallel;
    this.index = 0;
    this.done = false; this.killed = false; this.paused = false;
    this.onComplete = null;
    this.time = 0;
  }
  TweenGroup.prototype.update = function (dt) {
    if (this.paused || this.killed || this.done) return this.done;
    dt = Math.max(0, num(dt, 0));
    this.time += dt;
    if (this.parallel) {
      var allDone = true;
      this.children.forEach(function (c) {
        if (!c.done && !c.killed) { c.update(dt); if (!c.done && !c.killed) allDone = false; }
      });
      if (allDone) this._finish();
      return this.done;
    }
    var remaining = dt;
    var guard = 0;
    while (remaining > 0 && this.index < this.children.length && guard++ < 100) {
      var child = this.children[this.index];
      var before = child.time || 0;
      child.update(remaining);
      if (child.done || child.killed) {
        var consumed = child.totalDuration && child.totalDuration() !== Infinity
          ? Math.max(0, child.totalDuration() - before) : remaining;
        remaining = Math.max(0, remaining - consumed);
        this.index++;
        if (remaining <= 0) break;
      } else break;
    }
    if (this.index >= this.children.length) this._finish();
    return this.done;
  };
  TweenGroup.prototype._finish = function () {
    this.done = true;
    if (this.onComplete) this.onComplete(this);
  };
  TweenGroup.prototype.pause = function () { this.paused = true; return this; };
  TweenGroup.prototype.resume = function () { this.paused = false; return this; };
  TweenGroup.prototype.kill = function () {
    this.killed = true;
    this.children.forEach(function (c) { if (c.kill) c.kill(); });
    return this;
  };
  TweenGroup.prototype.totalDuration = function () {
    var durations = this.children.map(function (c) {
      return c.totalDuration ? c.totalDuration() : Infinity;
    });
    if (durations.indexOf(Infinity) >= 0) return Infinity;
    return this.parallel
      ? Math.max.apply(null, durations.concat([0]))
      : durations.reduce(function (s, d) { return s + d; }, 0);
  };
  function sequence(items) {
    var children = (items || []).map(function (it) {
      if (it instanceof Tween || it instanceof TweenGroup) return it;
      return new Tween(it.target, it.props, it.opts || it);
    });
    return defaultTweens.add(new TweenGroup(children, false));
  }
  function parallel(items) {
    var children = (items || []).map(function (it) {
      if (it instanceof Tween || it instanceof TweenGroup) return it;
      return new Tween(it.target, it.props, it.opts || it);
    });
    return defaultTweens.add(new TweenGroup(children, true));
  }
  // 鏈式建構器：chain(target).to(...).wait(0.2).to(...).call(fn)
  function chain(target) {
    var items = [];
    var builder = {
      to: function (props, opts) { items.push(new Tween(target, props, opts)); return builder; },
      wait: function (seconds) {
        items.push(new Tween({}, {}, { duration: Math.max(0.001, seconds) }));
        return builder;
      },
      call: function (fn) {
        items.push(new Tween({}, {}, { duration: 0.001, onComplete: function () { fn(); } }));
        return builder;
      },
      build: function () { return new TweenGroup(items.slice(), false); },
      play: function () { return defaultTweens.add(builder.build()); }
    };
    return builder;
  }

  // Timeline：以絕對時間/標籤安排補間，可 seek。
  function TweenTimeline(opts) {
    opts = opts || {};
    this.items = [];   // {tween, start}
    this.labels = {};
    this.time = 0;
    this.playing = opts.autoplay !== false;
    this.paused = false;
    this.timeScale = num(opts.timeScale, 1);
    this.loop = !!opts.loop;
    this.onComplete = typeof opts.onComplete === 'function' ? opts.onComplete : null;
    this._completed = false;
  }
  TweenTimeline.prototype.addLabel = function (name, time) {
    this.labels[name] = time === undefined ? this.duration() : num(time, 0);
    return this;
  };
  TweenTimeline.prototype.resolveTime = function (at) {
    if (at === undefined || at === null) return this.duration();
    if (typeof at === 'string') {
      if (at in this.labels) return this.labels[at];
      var m = at.match(/^([+-])=([\d.]+)$/);
      if (m) return Math.max(0, this.duration() + (m[1] === '+' ? 1 : -1) * parseFloat(m[2]));
      return this.duration();
    }
    return Math.max(0, num(at, 0));
  };
  TweenTimeline.prototype.add = function (tween, at) {
    var start = this.resolveTime(at);
    this.items.push({ tween: tween, start: start });
    this.items.sort(function (a, b) { return a.start - b.start; });
    return this;
  };
  TweenTimeline.prototype.to = function (target, props, opts, at) {
    return this.add(new Tween(target, props, opts), at);
  };
  TweenTimeline.prototype.call = function (fn, at) {
    return this.add(new Tween({}, {}, { duration: 0.001, onComplete: fn }), at);
  };
  TweenTimeline.prototype.duration = function () {
    var end = 0;
    this.items.forEach(function (it) {
      var d = it.tween.totalDuration ? it.tween.totalDuration() : 0;
      if (d !== Infinity) end = Math.max(end, it.start + d);
    });
    return end;
  };
  TweenTimeline.prototype.seek = function (time) {
    this.time = clamp(num(time, 0), 0, Math.max(this.duration(), 0));
    this._completed = false;
    var self = this;
    this.items.forEach(function (it) {
      var local = self.time - it.start;
      if (local < 0) {
        it.tween.done = false; it.tween.started = false; it.tween.time = 0;
      } else if (it.tween.seek) it.tween.seek(local);
    });
    return this;
  };
  TweenTimeline.prototype.seekLabel = function (name) {
    if (name in this.labels) this.seek(this.labels[name]);
    return this;
  };
  TweenTimeline.prototype.play = function () { this.playing = true; this.paused = false; return this; };
  TweenTimeline.prototype.pause = function () { this.paused = true; return this; };
  TweenTimeline.prototype.restart = function () { this.seek(0); this.play(); return this; };
  TweenTimeline.prototype.update = function (dt) {
    if (!this.playing || this.paused) return this.time;
    var step = num(dt, 0) * this.timeScale;
    var prev = this.time;
    this.time += step;
    var dur = this.duration();
    var self = this;
    this.items.forEach(function (it) {
      var localPrev = prev - it.start, localNow = self.time - it.start;
      if (localNow < 0) return;
      if (localPrev < 0) {
        // 剛進入：以 seek 對齊再推進，避免跳過 onStart。
        it.tween.seek(0);
        it.tween.update(localNow);
      } else if (!it.tween.done && !it.tween.killed) {
        it.tween.update(step);
      }
    });
    if (dur > 0 && this.time >= dur) {
      if (this.loop) this.seek(0);
      else if (!this._completed) {
        this._completed = true;
        this.playing = false;
        if (this.onComplete) this.onComplete(this);
      }
    }
    return this.time;
  };

  // ===== 骨骼與 IK =====
  function Bone(name, length, angle) {
    this.name = name || 'bone';
    this.length = num(length, 40);
    this.angle = num(angle, 0);       // 相對父骨骼角度
    this.parent = null;
    this.children = [];
    this.worldX = 0; this.worldY = 0; this.worldAngle = 0;
    this.endX = 0; this.endY = 0;
  }
  Bone.prototype.addChild = function (bone) {
    bone.parent = this;
    this.children.push(bone);
    return bone;
  };
  Bone.prototype.find = function (name) {
    if (this.name === name) return this;
    for (var i = 0; i < this.children.length; i++) {
      var found = this.children[i].find(name);
      if (found) return found;
    }
    return null;
  };
  // 前向運動學：由根位置/角度遞迴計算世界座標。
  Bone.prototype.updateWorld = function (x, y, parentAngle) {
    this.worldX = num(x, 0); this.worldY = num(y, 0);
    this.worldAngle = num(parentAngle, 0) + this.angle;
    this.endX = this.worldX + Math.cos(this.worldAngle) * this.length;
    this.endY = this.worldY + Math.sin(this.worldAngle) * this.length;
    for (var i = 0; i < this.children.length; i++) {
      this.children[i].updateWorld(this.endX, this.endY, this.worldAngle);
    }
    return this;
  };
  Bone.prototype.chainTo = function (name) {
    if (this.name === name) return [this];
    for (var i = 0; i < this.children.length; i++) {
      var sub = this.children[i].chainTo(name);
      if (sub) return [this].concat(sub);
    }
    return null;
  };

  function Skeleton(rootX, rootY) {
    this.x = num(rootX, 0); this.y = num(rootY, 0);
    this.rootAngle = 0;
    this.root = null;
    this.bones = {};
  }
  Skeleton.prototype.setRoot = function (bone) {
    this.root = bone;
    this.bones = {};
    var self = this;
    (function walk(b) {
      self.bones[b.name] = b;
      b.children.forEach(walk);
    })(bone);
    return this;
  };
  Skeleton.prototype.bone = function (name) { return this.bones[name] || null; };
  Skeleton.prototype.update = function () {
    if (this.root) this.root.updateWorld(this.x, this.y, this.rootAngle);
    return this;
  };
  Skeleton.prototype.pose = function () {
    var out = {};
    for (var name in this.bones) {
      var b = this.bones[name];
      out[name] = { x: b.worldX, y: b.worldY, endX: b.endX, endY: b.endY, angle: b.worldAngle };
    }
    return out;
  };
  // 簡易人形骨架：骨盆→軀幹→頭，雙臂雙腿。
  Skeleton.humanoid = function (scale) {
    var s = num(scale, 1);
    var pelvis = new Bone('pelvis', 18 * s, -Math.PI / 2);
    var spine = pelvis.addChild(new Bone('spine', 34 * s, 0));
    var chest = spine.addChild(new Bone('chest', 26 * s, 0));
    chest.addChild(new Bone('neck', 10 * s, 0)).addChild(new Bone('head', 22 * s, 0));
    var upperArmL = chest.addChild(new Bone('upperArmL', 30 * s, 2.6));
    upperArmL.addChild(new Bone('forearmL', 26 * s, 0.15)).addChild(new Bone('handL', 12 * s, 0));
    var upperArmR = chest.addChild(new Bone('upperArmR', 30 * s, -2.6));
    upperArmR.addChild(new Bone('forearmR', 26 * s, -0.15)).addChild(new Bone('handR', 12 * s, 0));
    var thighL = new Bone('thighL', 42 * s, Math.PI * 0.96);
    // 大腿掛在骨盆起點：以零長度 hip 骨骼轉接。
    var hipL = pelvis.addChild(new Bone('hipL', 0, Math.PI));
    hipL.addChild(thighL).addChild(new Bone('shinL', 40 * s, 0.08)).addChild(new Bone('footL', 14 * s, Math.PI / 2));
    var hipR = pelvis.addChild(new Bone('hipR', 0, Math.PI));
    hipR.addChild(new Bone('thighR', 42 * s, Math.PI * 1.04))
      .addChild(new Bone('shinR', 40 * s, -0.08)).addChild(new Bone('footR', 14 * s, Math.PI / 2));
    var skel = new Skeleton(0, 0);
    skel.setRoot(pelvis);
    return skel;
  };

  // 兩骨 IK：回傳兩節的世界角度；bend=1/-1 決定彎曲方向。
  function twoBoneIK(rootX, rootY, len1, len2, targetX, targetY, bend) {
    var dx = targetX - rootX, dy = targetY - rootY;
    var dist = Math.hypot(dx, dy);
    var maxReach = len1 + len2 - 1e-6;
    var minReach = Math.abs(len1 - len2) + 1e-6;
    var clamped = clamp(dist, minReach, maxReach);
    var baseAngle = Math.atan2(dy, dx);
    var cosA = clamp((len1 * len1 + clamped * clamped - len2 * len2) / (2 * len1 * clamped), -1, 1);
    var a1 = Math.acos(cosA);
    var dir = bend === -1 ? -1 : 1;
    var angle1 = baseAngle - dir * a1;
    var jointX = rootX + Math.cos(angle1) * len1;
    var jointY = rootY + Math.sin(angle1) * len1;
    var endX = rootX + Math.cos(baseAngle) * clamped;
    var endY = rootY + Math.sin(baseAngle) * clamped;
    var angle2 = Math.atan2(endY - jointY, endX - jointX);
    return {
      angle1: angle1, angle2: angle2,
      relative2: wrapAngle(angle2 - angle1),
      joint: { x: jointX, y: jointY },
      end: { x: endX, y: endY },
      reached: dist <= maxReach + 1e-6,
      distance: dist
    };
  }
  // 將兩骨 IK 套用到骨骼鏈（boneA→boneB），需先 updateWorld。
  function applyTwoBoneIK(boneA, boneB, targetX, targetY, bend) {
    var parentAngle = boneA.parent ? boneA.parent.worldAngle : 0;
    var sol = twoBoneIK(boneA.worldX, boneA.worldY, boneA.length, boneB.length, targetX, targetY, bend);
    boneA.angle = wrapAngle(sol.angle1 - parentAngle);
    boneB.angle = sol.relative2;
    return sol;
  }
  // FABRIK：任意節數鏈，points 為 [{x,y}]（會就地修改並回傳）。
  function fabrik(points, lengths, targetX, targetY, iterations, tolerance) {
    var n = points.length;
    if (n < 2) return points;
    var total = lengths.reduce(function (s, l) { return s + l; }, 0);
    var rootX = points[0].x, rootY = points[0].y;
    var distToTarget = Math.hypot(targetX - rootX, targetY - rootY);
    var tol = num(tolerance, 0.5);
    if (distToTarget > total) {
      // 不可達：朝目標拉直。
      var ang = Math.atan2(targetY - rootY, targetX - rootX);
      var cx = rootX, cy = rootY;
      for (var i = 1; i < n; i++) {
        cx += Math.cos(ang) * lengths[i - 1];
        cy += Math.sin(ang) * lengths[i - 1];
        points[i].x = cx; points[i].y = cy;
      }
      return points;
    }
    var iters = Math.max(1, Math.floor(num(iterations, 12)));
    for (var it = 0; it < iters; it++) {
      // 向後：末端放到目標，逐節拉回。
      points[n - 1].x = targetX; points[n - 1].y = targetY;
      for (var b = n - 2; b >= 0; b--) {
        var dx = points[b].x - points[b + 1].x;
        var dy = points[b].y - points[b + 1].y;
        var d = Math.hypot(dx, dy) || 1;
        points[b].x = points[b + 1].x + (dx / d) * lengths[b];
        points[b].y = points[b + 1].y + (dy / d) * lengths[b];
      }
      // 向前：根固定，逐節推回。
      points[0].x = rootX; points[0].y = rootY;
      for (var f = 1; f < n; f++) {
        var fdx = points[f].x - points[f - 1].x;
        var fdy = points[f].y - points[f - 1].y;
        var fd = Math.hypot(fdx, fdy) || 1;
        points[f].x = points[f - 1].x + (fdx / fd) * lengths[f - 1];
        points[f].y = points[f - 1].y + (fdy / fd) * lengths[f - 1];
      }
      var err = Math.hypot(points[n - 1].x - targetX, points[n - 1].y - targetY);
      if (err < tol) break;
    }
    return points;
  }
  // 由骨骼鏈建立 FABRIK 點列並解算後寫回角度。
  function solveChainFABRIK(chain, targetX, targetY, iterations) {
    if (!chain || chain.length < 1) return null;
    var points = chain.map(function (b) { return { x: b.worldX, y: b.worldY }; });
    var last = chain[chain.length - 1];
    points.push({ x: last.endX, y: last.endY });
    var lengths = chain.map(function (b) { return b.length; });
    fabrik(points, lengths, targetX, targetY, iterations);
    var parentAngle = chain[0].parent ? chain[0].parent.worldAngle : 0;
    var prevWorld = parentAngle;
    for (var i = 0; i < chain.length; i++) {
      var world = Math.atan2(points[i + 1].y - points[i].y, points[i + 1].x - points[i].x);
      chain[i].angle = wrapAngle(world - prevWorld);
      prevWorld = world;
    }
    return points;
  }
  // CCD IK（循環座標下降），適合長鏈尾巴/觸手。
  function ccdIK(chain, targetX, targetY, iterations) {
    if (!chain || !chain.length) return null;
    var iters = Math.max(1, Math.floor(num(iterations, 8)));
    var root = chain[0];
    for (var it = 0; it < iters; it++) {
      for (var i = chain.length - 1; i >= 0; i--) {
        root.updateWorld(root.worldX, root.worldY,
          root.parent ? root.parent.worldAngle : 0);
        var bone = chain[i];
        var end = chain[chain.length - 1];
        var toEnd = Math.atan2(end.endY - bone.worldY, end.endX - bone.worldX);
        var toTarget = Math.atan2(targetY - bone.worldY, targetX - bone.worldX);
        bone.angle += wrapAngle(toTarget - toEnd);
      }
    }
    root.updateWorld(root.worldX, root.worldY, root.parent ? root.parent.worldAngle : 0);
    var lastBone = chain[chain.length - 1];
    return { x: lastBone.endX, y: lastBone.endY };
  }

  // ===== 程序化步行/待機 =====
  function walkPose(phase, opts) {
    opts = opts || {};
    var stride = num(opts.stride, 0.65);       // 髖部擺幅（弧度）
    var kneeBend = num(opts.kneeBend, 0.9);
    var armSwing = num(opts.armSwing, 0.55);
    var bobAmp = num(opts.bob, 4);
    var lean = num(opts.lean, 0.08);
    var p = phase * TAU();
    function leg(offset) {
      var s = Math.sin(p + offset);
      // 膝蓋只在抬腿期彎曲（相位後半）。
      var lift = Math.max(0, Math.sin(p + offset - 0.6));
      return { hip: s * stride, knee: lift * kneeBend, ankle: -s * stride * 0.5 + lift * 0.3 };
    }
    var left = leg(0), right = leg(Math.PI);
    return {
      phase: phase,
      hipL: left.hip, kneeL: left.knee, ankleL: left.ankle,
      hipR: right.hip, kneeR: right.knee, ankleR: right.ankle,
      shoulderL: Math.sin(p + Math.PI) * armSwing,
      shoulderR: Math.sin(p) * armSwing,
      elbowL: 0.35 + Math.max(0, Math.sin(p + Math.PI)) * 0.4,
      elbowR: 0.35 + Math.max(0, Math.sin(p)) * 0.4,
      bobY: -Math.abs(Math.cos(p)) * bobAmp,
      swayX: Math.sin(p) * num(opts.sway, 2),
      lean: lean + Math.sin(p * 2) * 0.02,
      twist: Math.sin(p) * 0.12
    };
  }
  function WalkCycle(opts) {
    opts = opts || {};
    this.phase = 0;
    this.strideLength = num(opts.strideLength, 64); // 每完整週期前進距離
    this.opts = opts;
    this.speed = 0;
    this.blend = 0; // 0 待機 → 1 步行
  }
  WalkCycle.prototype.update = function (dt, speed) {
    this.speed = num(speed, this.speed);
    var moving = Math.abs(this.speed) > 4;
    this.blend = clamp(this.blend + (moving ? dt * 6 : -dt * 6), 0, 1);
    if (moving) {
      this.phase = (this.phase + (Math.abs(this.speed) * dt) / this.strideLength) % 1;
    }
    return this.pose();
  };
  WalkCycle.prototype.pose = function () {
    var pose = walkPose(this.phase, this.opts);
    var b = this.blend;
    for (var k in pose) {
      if (k !== 'phase' && isNum(pose[k])) pose[k] *= b;
    }
    pose.blend = b;
    return pose;
  };
  // 將步行姿勢套用到 humanoid 骨架（角度為相對偏移）。
  function applyWalkPose(skeleton, pose) {
    function set(name, base, offset) {
      var b = skeleton.bone(name);
      if (b) b.angle = base + offset;
    }
    set('thighL', Math.PI * 0.96, pose.hipL);
    set('thighR', Math.PI * 1.04, pose.hipR);
    set('shinL', 0.08, -pose.kneeL);
    set('shinR', -0.08, -pose.kneeR);
    set('upperArmL', 2.6, pose.shoulderL);
    set('upperArmR', -2.6, pose.shoulderR);
    set('forearmL', 0.15, pose.elbowL);
    set('forearmR', -0.15, -pose.elbowR);
    set('spine', 0, pose.lean);
    skeleton.update();
    return skeleton;
  }
  // 擠壓拉伸：保持面積（scaleX * scaleY ≈ 1）。
  function squashStretch(amount) {
    var sy = clamp(1 + num(amount, 0), 0.2, 3);
    return { scaleX: 1 / Math.sqrt(sy), scaleY: sy };
  }
  function squashFromVelocity(vy, maxVy, maxSquash) {
    var t = clamp(Math.abs(num(vy, 0)) / Math.max(1, num(maxVy, 600)), 0, 1);
    return squashStretch(t * num(maxSquash, 0.35) * (vy < 0 ? 1 : -0.6));
  }
  function breathing(time, rate, amp) {
    var s = Math.sin(num(time, 0) * num(rate, 1.6));
    return { scaleY: 1 + s * num(amp, 0.02), scaleX: 1 - s * num(amp, 0.02) * 0.6, offsetY: s * 1.5 };
  }
  function idleBob(time, amp, freq) {
    return Math.sin(num(time, 0) * num(freq, 2.2)) * num(amp, 3);
  }

  // ===== 彈簧與程序化小效果 =====
  function Spring(opts) {
    opts = opts || {};
    this.value = num(opts.value, 0);
    this.target = num(opts.target, this.value);
    this.velocity = 0;
    this.stiffness = num(opts.stiffness, 120);
    this.damping = num(opts.damping, 14);
    this.mass = Math.max(0.01, num(opts.mass, 1));
  }
  Spring.prototype.update = function (dt) {
    dt = clamp(num(dt, 0), 0, 0.05);
    var force = -this.stiffness * (this.value - this.target) - this.damping * this.velocity;
    this.velocity += (force / this.mass) * dt;
    this.value += this.velocity * dt;
    return this.value;
  };
  Spring.prototype.impulse = function (v) { this.velocity += num(v, 0); return this; };
  Spring.prototype.setTarget = function (v) { this.target = num(v, 0); return this; };
  Spring.prototype.settled = function (eps) {
    return Math.abs(this.value - this.target) < num(eps, 0.01) && Math.abs(this.velocity) < num(eps, 0.01);
  };
  function Spring2D(opts) {
    opts = opts || {};
    this.x = new Spring(opts); this.y = new Spring(opts);
    this.x.value = num(opts.x, 0); this.x.target = this.x.value;
    this.y.value = num(opts.y, 0); this.y.target = this.y.value;
  }
  Spring2D.prototype.update = function (dt) {
    return { x: this.x.update(dt), y: this.y.update(dt) };
  };
  Spring2D.prototype.setTarget = function (x, y) {
    this.x.setTarget(x); this.y.setTarget(y); return this;
  };
  Spring2D.prototype.impulse = function (vx, vy) {
    this.x.impulse(vx); this.y.impulse(vy); return this;
  };

  // 後座力：射擊時瞬間偏移後彈簧回復。
  function Recoil(opts) {
    opts = opts || {};
    this.spring = new Spring({ stiffness: num(opts.stiffness, 260), damping: num(opts.damping, 18) });
    this.angleSpring = new Spring({ stiffness: 300, damping: 20 });
    this.kick = num(opts.kick, 10);
    this.angleKick = num(opts.angleKick, 0.06);
  }
  Recoil.prototype.fire = function (dirX, dirY) {
    var len = Math.hypot(num(dirX, 1), num(dirY, 0)) || 1;
    this.spring.impulse(-this.kick * 22);
    this.angleSpring.impulse(this.angleKick * 22 * (dirY === undefined ? 1 : Math.sign(dirX || 1)));
    this.dirX = num(dirX, 1) / len; this.dirY = num(dirY, 0) / len;
    return this;
  };
  Recoil.prototype.update = function (dt) {
    var offset = this.spring.update(dt);
    var angle = this.angleSpring.update(dt);
    return {
      offsetX: offset * num(this.dirX, 1), offsetY: offset * num(this.dirY, 0),
      angle: angle, amount: offset
    };
  };
  // 受擊閃白計時器。
  function HitFlash(duration) {
    this.duration = num(duration, 0.12);
    this.timer = 0;
  }
  HitFlash.prototype.trigger = function (duration) {
    this.timer = duration === undefined ? this.duration : num(duration, this.duration);
    return this;
  };
  HitFlash.prototype.update = function (dt) {
    this.timer = Math.max(0, this.timer - num(dt, 0));
    return this.intensity();
  };
  HitFlash.prototype.intensity = function () {
    return this.duration > 0 ? clamp(this.timer / this.duration, 0, 1) : 0;
  };
  HitFlash.prototype.active = function () { return this.timer > 0; };
  // 漂浮（道具/存檔點）：正弦上下 + 微旋轉。
  function floatingBob(time, opts) {
    opts = opts || {};
    var t = num(time, 0);
    return {
      offsetY: Math.sin(t * num(opts.freq, 2.4) + num(opts.phase, 0)) * num(opts.amp, 5),
      rotation: Math.sin(t * num(opts.rotFreq, 1.3) + num(opts.phase, 0)) * num(opts.rotAmp, 0.08),
      scale: 1 + Math.sin(t * num(opts.freq, 2.4) * 2) * num(opts.scaleAmp, 0.03)
    };
  }
  // 巡邏搖擺：來回轉向的守衛/探照燈。
  function patrolSway(time, opts) {
    opts = opts || {};
    var period = num(opts.period, 4);
    var t = ((num(time, 0) % period) + period) % period / period;
    // 平滑往返：三角波經 smoothstep 修飾端點停留感。
    var tri = t < 0.5 ? t * 2 : 2 - t * 2;
    var smooth = ease('smootherstep', tri);
    return {
      angle: lerp(num(opts.minAngle, -0.7), num(opts.maxAngle, 0.7), smooth),
      t: tri, direction: t < 0.5 ? 1 : -1
    };
  }
  // 螢幕震動衰減。
  function ScreenShake() {
    this.trauma = 0;
    this.time = 0;
    this.maxOffset = 18; this.maxAngle = 0.035;
  }
  ScreenShake.prototype.add = function (amount) {
    this.trauma = clamp(this.trauma + num(amount, 0.3), 0, 1);
    return this;
  };
  ScreenShake.prototype.update = function (dt) {
    this.time += num(dt, 0);
    this.trauma = Math.max(0, this.trauma - num(dt, 0) * 1.4);
    var shake = this.trauma * this.trauma;
    var t = this.time * 42;
    return {
      offsetX: shake * this.maxOffset * Math.sin(t * 1.1),
      offsetY: shake * this.maxOffset * Math.cos(t * 1.7),
      angle: shake * this.maxAngle * Math.sin(t * 0.9),
      trauma: this.trauma
    };
  };

  // ===== 關鍵影格軌道 =====
  function Track(name, keys, opts) {
    opts = opts || {};
    this.name = name || 'track';
    this.type = opts.type || 'number'; // number|vec2|color|step
    this.keys = (keys || []).map(function (k) {
      return { t: num(k.t, num(k.time, 0)), value: cloneValue(k.value), ease: k.ease || null };
    }).sort(function (a, b) { return a.t - b.t; });
    this.defaultEase = opts.ease || 'linear';
  }
  Track.prototype.addKey = function (t, value, easeName) {
    this.keys.push({ t: num(t, 0), value: cloneValue(value), ease: easeName || null });
    this.keys.sort(function (a, b) { return a.t - b.t; });
    return this;
  };
  Track.prototype.removeKeyAt = function (t, epsilon) {
    var eps = num(epsilon, 1e-6);
    var before = this.keys.length;
    this.keys = this.keys.filter(function (k) { return Math.abs(k.t - t) > eps; });
    return before - this.keys.length;
  };
  Track.prototype.duration = function () {
    return this.keys.length ? this.keys[this.keys.length - 1].t : 0;
  };
  Track.prototype.sample = function (time) {
    if (!this.keys.length) return null;
    if (time <= this.keys[0].t) return cloneValue(this.keys[0].value);
    var last = this.keys[this.keys.length - 1];
    if (time >= last.t) return cloneValue(last.value);
    for (var i = 1; i < this.keys.length; i++) {
      if (time <= this.keys[i].t) {
        var a = this.keys[i - 1], b = this.keys[i];
        if (this.type === 'step') return cloneValue(a.value);
        var span = Math.max(1e-9, b.t - a.t);
        var t = ease(b.ease || a.ease || this.defaultEase, (time - a.t) / span);
        return interpolateValue(a.value, b.value, t, {});
      }
    }
    return cloneValue(last.value);
  };
  // 在時間 t 插入目前取樣值為新關鍵影格（編輯器用）。
  Track.prototype.bakeKeyAt = function (time) {
    var v = this.sample(time);
    this.addKey(time, v);
    return v;
  };

  // ===== 過場時間軸（攝影機/淡入淡出/對話事件）=====
  function Cutscene(opts) {
    opts = opts || {};
    this.name = opts.name || 'cutscene';
    this.tracks = {};    // name → Track
    this.events = [];    // {t, type, data, fired}
    this.duration = num(opts.duration, 0);
    this.time = 0;
    this.playing = false;
    this.loop = !!opts.loop;
    this.listeners = [];
    this.onComplete = typeof opts.onComplete === 'function' ? opts.onComplete : null;
    if (opts.tracks) {
      for (var name in opts.tracks) {
        var def = opts.tracks[name];
        this.addTrack(name, def.keys || def, def);
      }
    }
    var self = this;
    (opts.events || []).forEach(function (e) { self.addEvent(e.t, e.type, e.data); });
    this._recomputeDuration();
  }
  Cutscene.prototype.addTrack = function (name, keys, opts) {
    var track = keys instanceof Track ? keys : new Track(name, keys, opts || {});
    this.tracks[name] = track;
    this._recomputeDuration();
    return track;
  };
  Cutscene.prototype.addEvent = function (t, type, data) {
    this.events.push({ t: num(t, 0), type: type || 'event', data: data || null, fired: false });
    this.events.sort(function (a, b) { return a.t - b.t; });
    this._recomputeDuration();
    return this;
  };
  // 便利方法：攝影機移動、淡入淡出、對話觸發皆以資料事件/軌道表示。
  Cutscene.prototype.cameraMove = function (from, to, start, duration, easeName) {
    var track = this.tracks.camera || this.addTrack('camera', [], { type: 'vec2' });
    track.addKey(start, from);
    track.addKey(start + duration, to, easeName || 'easeInOutQuad');
    this._recomputeDuration();
    return this;
  };
  Cutscene.prototype.fade = function (from, to, start, duration) {
    var track = this.tracks.fade || this.addTrack('fade', [], { type: 'number' });
    track.addKey(start, from);
    track.addKey(start + duration, to, 'linear');
    this._recomputeDuration();
    return this;
  };
  Cutscene.prototype.dialogue = function (at, speaker, text) {
    return this.addEvent(at, 'dialogue', { speaker: speaker, text: text });
  };
  Cutscene.prototype._recomputeDuration = function () {
    var end = this.duration;
    for (var name in this.tracks) end = Math.max(end, this.tracks[name].duration());
    this.events.forEach(function (e) { end = Math.max(end, e.t); });
    this.duration = end;
  };
  Cutscene.prototype.onEvent = function (fn) { this.listeners.push(fn); return this; };
  Cutscene.prototype.play = function () { this.playing = true; return this; };
  Cutscene.prototype.pause = function () { this.playing = false; return this; };
  Cutscene.prototype.seek = function (time) {
    this.time = clamp(num(time, 0), 0, this.duration);
    var self = this;
    this.events.forEach(function (e) { e.fired = e.t < self.time; });
    return this.sample();
  };
  Cutscene.prototype.restart = function () { this.seek(0); this.play(); return this; };
  Cutscene.prototype.sample = function () {
    var out = { time: this.time, duration: this.duration, tracks: {} };
    for (var name in this.tracks) out.tracks[name] = this.tracks[name].sample(this.time);
    out.camera = out.tracks.camera || null;
    out.fade = out.tracks.fade === undefined ? 0 : out.tracks.fade;
    return out;
  };
  Cutscene.prototype.update = function (dt) {
    if (!this.playing) return { sample: this.sample(), events: [] };
    var prev = this.time;
    this.time += Math.max(0, num(dt, 0));
    var fired = [];
    var self = this;
    this.events.forEach(function (e) {
      if (!e.fired && e.t > prev && e.t <= self.time) {
        e.fired = true;
        fired.push(e);
        self.listeners.forEach(function (fn) { fn(e, self); });
      }
    });
    if (this.time >= this.duration) {
      if (this.loop) this.seek(0);
      else {
        this.time = this.duration;
        this.playing = false;
        if (this.onComplete) this.onComplete(this);
      }
    }
    return { sample: this.sample(), events: fired };
  };
  Cutscene.prototype.finished = function () {
    return !this.playing && this.time >= this.duration && this.duration > 0;
  };
  Cutscene.prototype.serialize = function () {
    var tracks = {};
    for (var name in this.tracks) {
      tracks[name] = {
        type: this.tracks[name].type,
        keys: this.tracks[name].keys.map(function (k) {
          return { t: k.t, value: cloneValue(k.value), ease: k.ease };
        })
      };
    }
    return {
      name: this.name, duration: this.duration, tracks: tracks,
      events: this.events.map(function (e) { return { t: e.t, type: e.type, data: e.data }; })
    };
  };
  Cutscene.deserialize = function (data) {
    return new Cutscene(data || {});
  };

  // ===== 常用動畫庫（由精靈表列建立 idle/walk/run/attack/hurt/die）=====
  function buildCharacterAnimator(sheet, rows) {
    rows = rows || {};
    var animator = new Animator({ defaultFade: 0.1 });
    function addFromRow(name, row, count, fps, loop, events) {
      if (row === undefined) return;
      animator.addClip(sheet.clip(name, sheet.rowFrames(row, count),
        { fps: fps, loop: loop, events: events }));
    }
    addFromRow('idle', rows.idle, rows.idleCount, 6, 'loop');
    addFromRow('walk', rows.walk, rows.walkCount, 10, 'loop',
      [{ frame: 0, name: 'footstep' }, { frame: Math.floor((rows.walkCount || 6) / 2), name: 'footstep' }]);
    addFromRow('run', rows.run, rows.runCount, 14, 'loop',
      [{ frame: 0, name: 'footstep' }, { frame: Math.floor((rows.runCount || 8) / 2), name: 'footstep' }]);
    addFromRow('attack', rows.attack, rows.attackCount, 16, 'once',
      [{ frame: Math.floor((rows.attackCount || 6) * 0.55), name: 'hit' }]);
    addFromRow('hurt', rows.hurt, rows.hurtCount, 12, 'once');
    addFromRow('die', rows.die, rows.dieCount, 8, 'once',
      [{ frame: (rows.dieCount || 6) - 1, name: 'landed' }]);
    addFromRow('jump', rows.jump, rows.jumpCount, 10, 'once');
    return animator;
  }
  // 標準角色狀態機：idle/walk/run 依速度、attack/hurt 觸發器。
  function buildCharacterStateMachine(animator) {
    var sm = new AnimStateMachine({ animator: animator });
    sm.defineParam('speed', 'float');
    sm.defineParam('attack', 'trigger');
    sm.defineParam('hurt', 'trigger');
    sm.defineParam('dead', 'bool');
    sm.addState('idle', { clip: 'idle' });
    sm.addState('walk', { clip: 'walk' });
    sm.addState('run', { clip: 'run' });
    if (animator.getClip('attack')) sm.addState('attack', { clip: 'attack' });
    if (animator.getClip('hurt')) sm.addState('hurt', { clip: 'hurt' });
    if (animator.getClip('die')) sm.addState('die', { clip: 'die' });
    sm.addTransition({ from: 'idle', to: 'walk', conditions: [{ param: 'speed', op: '>', value: 8 }] });
    sm.addTransition({ from: 'walk', to: 'idle', conditions: [{ param: 'speed', op: '<=', value: 8 }] });
    sm.addTransition({ from: 'walk', to: 'run', conditions: [{ param: 'speed', op: '>', value: 180 }] });
    sm.addTransition({ from: 'run', to: 'walk', conditions: [{ param: 'speed', op: '<=', value: 180 }] });
    if (sm.states.attack) {
      sm.addTransition({ from: '*', to: 'attack', conditions: [{ param: 'attack' }], priority: 5 });
      sm.addTransition({ from: 'attack', to: 'idle', conditions: [], exitTime: 1 });
    }
    if (sm.states.hurt) {
      sm.addTransition({ from: '*', to: 'hurt', conditions: [{ param: 'hurt' }], priority: 8 });
      sm.addTransition({ from: 'hurt', to: 'idle', conditions: [], exitTime: 1 });
    }
    if (sm.states.die) {
      sm.addTransition({ from: '*', to: 'die', conditions: [{ param: 'dead', value: true }], priority: 10 });
    }
    sm.enter('idle', true);
    return sm;
  }
  // 根運動：由剪輯進度推算每幀位移（走/跑循環對齊步幅）。
  function rootMotion(clip, fromTime, toTime, strideLength) {
    if (!clip || clip.duration <= 0) return 0;
    var cycles = (toTime - fromTime) / clip.duration;
    return cycles * num(strideLength, 64);
  }

  // ===== 匯出 =====
  E.anim = {
    SpriteSheet: SpriteSheet,
    AnimationClip: AnimationClip,
    Animator: Animator,
    StateMachine: AnimStateMachine,
    AnimStateMachine: AnimStateMachine,
    Tween: Tween,
    TweenManager: TweenManager,
    TweenGroup: TweenGroup,
    TweenTimeline: TweenTimeline,
    Timeline: Cutscene,
    Cutscene: Cutscene,
    Track: Track,
    Bone: Bone,
    Skeleton: Skeleton,
    WalkCycle: WalkCycle,
    Spring: Spring,
    Spring2D: Spring2D,
    Recoil: Recoil,
    HitFlash: HitFlash,
    ScreenShake: ScreenShake,
    easing: EASING,
    ease: ease,
    easingNames: easingNames,
    easeDerivative: easeDerivative,
    cubicBezier: cubicBezier,
    interpolateValue: interpolateValue,
    lerpAngle: lerpAngle,
    wrapAngle: wrapAngle,
    // 補間捷徑（共用預設管理器）。
    tweens: defaultTweens,
    tween: function (target, props, opts) { return defaultTweens.to(target, props, opts); },
    fromTo: function (target, from, to, opts) { return defaultTweens.fromTo(target, from, to, opts); },
    updateTweens: function (dt) { return defaultTweens.update(dt); },
    killTweensOf: function (target) { return defaultTweens.killOf(target); },
    sequence: sequence,
    parallel: parallel,
    chain: chain,
    timeline: function (opts) { return new TweenTimeline(opts); },
    // 骨骼/程序化。
    twoBoneIK: twoBoneIK,
    applyTwoBoneIK: applyTwoBoneIK,
    fabrik: fabrik,
    solveChainFABRIK: solveChainFABRIK,
    ccdIK: ccdIK,
    walkPose: walkPose,
    applyWalkPose: applyWalkPose,
    squashStretch: squashStretch,
    squashFromVelocity: squashFromVelocity,
    breathing: breathing,
    idleBob: idleBob,
    floatingBob: floatingBob,
    patrolSway: patrolSway,
    buildCharacterAnimator: buildCharacterAnimator,
    buildCharacterStateMachine: buildCharacterStateMachine,
    rootMotion: rootMotion,
    LOOP_MODES: LOOP_MODES.slice()
  };
  E.Animator = Animator;
  E.AnimationClip = AnimationClip;
  E.SpriteSheet = SpriteSheet;
})();
