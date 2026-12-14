/* WhiskyBoss Everything — engine-demo.js
   引擎展示 playground app: 物理沙盒 / 粒子 / 光影 / 地圖尋路 / 群體行為 / 動畫.
   Uses KOS.engine.* modules when present, with self-contained fallbacks so
   the demo never crashes regardless of script load order. zh-TW UI. */
globalThis.KOS = globalThis.KOS || {};
(function () {
  'use strict';
  var KOS = globalThis.KOS;
  KOS.engine = KOS.engine || {};
  var E = KOS.engine;

  /* ============================== helpers ============================== */

  function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }
  function clamp01(v) { return clamp(v, 0, 1); }
  function lerp(a, b, t) { return a + (b - a) * t; }
  function isNum(v) { return typeof v === 'number' && isFinite(v); }
  function num(v, dflt) { return isNum(v) ? v : dflt; }
  function dist(x1, y1, x2, y2) { var dx = x2 - x1, dy = y2 - y1; return Math.sqrt(dx * dx + dy * dy); }
  function rand(lo, hi) { return lo + Math.random() * (hi - lo); }
  function randInt(lo, hi) { return Math.floor(rand(lo, hi + 1)); }
  function pick(arr) { return arr[Math.floor(Math.random() * arr.length)]; }

  /* Seeded RNG (mulberry32) for reproducible scenes. */
  function makeRng(seed) {
    var a = (seed >>> 0) || 1;
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  /* Feature-detect sibling engine modules; never assume their API. */
  function engineModule(name) {
    try {
      var m = E[name];
      return m && typeof m === 'object' ? m : null;
    } catch (err) { return null; }
  }
  function tryCall(fn, thisArg, args) {
    try {
      var result = fn.apply(thisArg, args || []);
      return result === undefined ? null : result;
    } catch (err) { return null; }
  }
  function availableModules() {
    var names = ['math', 'render', 'physics', 'particles', 'anim', 'input', 'audio', 'ai', 'core', 'ui'];
    var out = {};
    names.forEach(function (n) { out[n] = !!engineModule(n); });
    return out;
  }

  var PALETTE = ['#f5b942', '#4cc9f0', '#ef476f', '#06d6a0', '#b388ff',
    '#ff8c42', '#80ed99', '#ffd166', '#f72585', '#4361ee'];

  /* ========================= fallback physics ========================== */
  /* Circles + axis-aligned boxes, gravity, restitution, friction,
     circle-circle impulse, circle-box and box-box AABB resolution. */

  function PhysicsWorld(opts) {
    opts = opts || {};
    this.width = num(opts.width, 800);
    this.height = num(opts.height, 500);
    this.gravity = num(opts.gravity, 900);
    this.bodies = [];
    this._nextId = 1;
    this.sleepThreshold = num(opts.sleepThreshold, 6);
  }
  PhysicsWorld.prototype.addBall = function (x, y, r, opts) {
    opts = opts || {};
    var body = {
      id: this._nextId++, kind: 'ball',
      x: x, y: y, vx: num(opts.vx, 0), vy: num(opts.vy, 0),
      r: Math.max(3, num(r, 14)),
      mass: Math.max(0.1, num(opts.mass, Math.PI * r * r / 900)),
      restitution: clamp(num(opts.restitution, 0.72), 0, 1),
      friction: clamp(num(opts.friction, 0.12), 0, 1),
      color: opts.color || pick(PALETTE),
      angle: 0, angularVel: num(opts.angularVel, 0),
      sleeping: false, restTime: 0
    };
    this.bodies.push(body);
    return body;
  };
  PhysicsWorld.prototype.addBox = function (x, y, w, h, opts) {
    opts = opts || {};
    var body = {
      id: this._nextId++, kind: 'box',
      x: x, y: y, vx: num(opts.vx, 0), vy: num(opts.vy, 0),
      w: Math.max(6, num(w, 34)), h: Math.max(6, num(h, 34)),
      mass: Math.max(0.1, num(opts.mass, w * h / 900)),
      restitution: clamp(num(opts.restitution, 0.35), 0, 1),
      friction: clamp(num(opts.friction, 0.35), 0, 1),
      color: opts.color || pick(PALETTE),
      angle: 0, angularVel: 0,
      sleeping: false, restTime: 0
    };
    this.bodies.push(body);
    return body;
  };
  PhysicsWorld.prototype.clear = function () { this.bodies = []; };
  PhysicsWorld.prototype.count = function () { return this.bodies.length; };
  PhysicsWorld.prototype.resize = function (w, h) { this.width = w; this.height = h; };
  PhysicsWorld.prototype.bodyRadius = function (b) {
    return b.kind === 'ball' ? b.r : Math.max(b.w, b.h) / 2;
  };
  PhysicsWorld.prototype.explode = function (x, y, power, radius) {
    power = num(power, 620);
    radius = num(radius, 230);
    var affected = 0;
    for (var i = 0; i < this.bodies.length; i++) {
      var b = this.bodies[i];
      var dx = b.x - x, dy = b.y - y;
      var d = Math.sqrt(dx * dx + dy * dy) || 1;
      if (d < radius) {
        var falloff = 1 - d / radius;
        var impulse = power * falloff / Math.sqrt(b.mass);
        b.vx += (dx / d) * impulse;
        b.vy += (dy / d) * impulse - impulse * 0.35;
        b.sleeping = false;
        b.restTime = 0;
        if (b.kind === 'ball') b.angularVel += (Math.random() - 0.5) * 14 * falloff;
        affected++;
      }
    }
    return affected;
  };
  PhysicsWorld.prototype.applyWind = function (fx, fy, dt) {
    for (var i = 0; i < this.bodies.length; i++) {
      var b = this.bodies[i];
      b.vx += fx * dt / Math.sqrt(b.mass);
      b.vy += fy * dt / Math.sqrt(b.mass);
      b.sleeping = false;
    }
  };
  PhysicsWorld.prototype.step = function (dt) {
    dt = clamp(num(dt, 0), 0, 1 / 30);
    if (dt <= 0) return;
    var substeps = 2;
    var h = dt / substeps;
    for (var s = 0; s < substeps; s++) {
      this._integrate(h);
      this._collideWalls();
      this._collidePairs();
    }
  };
  PhysicsWorld.prototype._integrate = function (h) {
    for (var i = 0; i < this.bodies.length; i++) {
      var b = this.bodies[i];
      if (b.sleeping) continue;
      b.vy += this.gravity * h;
      /* mild air drag */
      var drag = Math.pow(0.995, h * 60);
      b.vx *= drag;
      b.vy *= Math.pow(0.999, h * 60);
      b.x += b.vx * h;
      b.y += b.vy * h;
      if (b.kind === 'ball') {
        b.angle += b.angularVel * h;
        b.angularVel *= Math.pow(0.98, h * 60);
      }
      var speed2 = b.vx * b.vx + b.vy * b.vy;
      if (speed2 < this.sleepThreshold * this.sleepThreshold && this.gravity !== 0) {
        b.restTime += h;
        if (b.restTime > 0.6) { b.sleeping = true; b.vx = 0; b.vy = 0; }
      } else {
        b.restTime = 0;
      }
    }
  };
  PhysicsWorld.prototype._collideWalls = function () {
    for (var i = 0; i < this.bodies.length; i++) {
      var b = this.bodies[i];
      var hw = b.kind === 'ball' ? b.r : b.w / 2;
      var hh = b.kind === 'ball' ? b.r : b.h / 2;
      if (b.x - hw < 0) {
        b.x = hw;
        if (b.vx < 0) b.vx = -b.vx * b.restitution;
        b.sleeping = false;
      } else if (b.x + hw > this.width) {
        b.x = this.width - hw;
        if (b.vx > 0) b.vx = -b.vx * b.restitution;
        b.sleeping = false;
      }
      if (b.y - hh < 0) {
        b.y = hh;
        if (b.vy < 0) b.vy = -b.vy * b.restitution;
        b.sleeping = false;
      } else if (b.y + hh > this.height) {
        b.y = this.height - hh;
        if (b.vy > 0) {
          b.vy = Math.abs(b.vy) < 42 ? 0 : -b.vy * b.restitution;
          b.vx *= (1 - b.friction);
          if (b.kind === 'ball') b.angularVel = b.vx / Math.max(4, b.r);
        }
      }
    }
  };
  PhysicsWorld.prototype._collidePairs = function () {
    var bodies = this.bodies;
    for (var i = 0; i < bodies.length; i++) {
      for (var j = i + 1; j < bodies.length; j++) {
        var a = bodies[i], b = bodies[j];
        if (a.sleeping && b.sleeping) continue;
        var ra = this.bodyRadius(a), rb = this.bodyRadius(b);
        var dx = b.x - a.x, dy = b.y - a.y;
        var rr = ra + rb;
        if (dx * dx + dy * dy > rr * rr * 1.44) continue; /* broad phase */
        if (a.kind === 'ball' && b.kind === 'ball') this._ballBall(a, b);
        else if (a.kind === 'box' && b.kind === 'box') this._boxBox(a, b);
        else if (a.kind === 'ball') this._ballBox(a, b);
        else this._ballBox(b, a);
      }
    }
  };
  PhysicsWorld.prototype._ballBall = function (a, b) {
    var dx = b.x - a.x, dy = b.y - a.y;
    var d = Math.sqrt(dx * dx + dy * dy);
    var minD = a.r + b.r;
    if (d === 0) { dx = 0.01; dy = 0; d = 0.01; }
    if (d >= minD) return;
    var nx = dx / d, ny = dy / d;
    var overlap = minD - d;
    var totalMass = a.mass + b.mass;
    a.x -= nx * overlap * (b.mass / totalMass);
    a.y -= ny * overlap * (b.mass / totalMass);
    b.x += nx * overlap * (a.mass / totalMass);
    b.y += ny * overlap * (a.mass / totalMass);
    var rvx = b.vx - a.vx, rvy = b.vy - a.vy;
    var velAlongNormal = rvx * nx + rvy * ny;
    if (velAlongNormal > 0) return;
    var restitution = Math.min(a.restitution, b.restitution);
    var impulseMag = -(1 + restitution) * velAlongNormal / (1 / a.mass + 1 / b.mass);
    a.vx -= impulseMag * nx / a.mass;
    a.vy -= impulseMag * ny / a.mass;
    b.vx += impulseMag * nx / b.mass;
    b.vy += impulseMag * ny / b.mass;
    a.sleeping = b.sleeping = false;
    a.restTime = b.restTime = 0;
  };
  PhysicsWorld.prototype._boxBox = function (a, b) {
    var dx = b.x - a.x, dy = b.y - a.y;
    var overlapX = (a.w + b.w) / 2 - Math.abs(dx);
    var overlapY = (a.h + b.h) / 2 - Math.abs(dy);
    if (overlapX <= 0 || overlapY <= 0) return;
    var totalMass = a.mass + b.mass;
    if (overlapX < overlapY) {
      var sx = dx >= 0 ? 1 : -1;
      a.x -= sx * overlapX * (b.mass / totalMass);
      b.x += sx * overlapX * (a.mass / totalMass);
      var rvx = b.vx - a.vx;
      if (rvx * sx < 0) {
        var e = Math.min(a.restitution, b.restitution);
        var jx = -(1 + e) * rvx / (1 / a.mass + 1 / b.mass);
        a.vx -= jx / a.mass;
        b.vx += jx / b.mass;
      }
    } else {
      var sy = dy >= 0 ? 1 : -1;
      a.y -= sy * overlapY * (b.mass / totalMass);
      b.y += sy * overlapY * (a.mass / totalMass);
      var rvy = b.vy - a.vy;
      if (rvy * sy < 0) {
        var e2 = Math.min(a.restitution, b.restitution);
        var jy = -(1 + e2) * rvy / (1 / a.mass + 1 / b.mass);
        a.vy -= jy / a.mass;
        b.vy += jy / b.mass;
        /* friction on the resting axis */
        a.vx *= (1 - a.friction * 0.5);
        b.vx *= (1 - b.friction * 0.5);
      }
    }
    a.sleeping = b.sleeping = false;
    a.restTime = b.restTime = 0;
  };
  PhysicsWorld.prototype._ballBox = function (ball, box) {
    var closestX = clamp(ball.x, box.x - box.w / 2, box.x + box.w / 2);
    var closestY = clamp(ball.y, box.y - box.h / 2, box.y + box.h / 2);
    var dx = ball.x - closestX, dy = ball.y - closestY;
    var d2 = dx * dx + dy * dy;
    if (d2 > ball.r * ball.r) return;
    var nx, ny, overlap;
    if (d2 > 0.0001) {
      var d = Math.sqrt(d2);
      nx = dx / d; ny = dy / d;
      overlap = ball.r - d;
    } else {
      /* centre inside box: push out along smallest penetration axis */
      var left = ball.x - (box.x - box.w / 2);
      var right = (box.x + box.w / 2) - ball.x;
      var top = ball.y - (box.y - box.h / 2);
      var bottom = (box.y + box.h / 2) - ball.y;
      var minPen = Math.min(left, right, top, bottom);
      if (minPen === left) { nx = -1; ny = 0; overlap = left + ball.r; }
      else if (minPen === right) { nx = 1; ny = 0; overlap = right + ball.r; }
      else if (minPen === top) { nx = 0; ny = -1; overlap = top + ball.r; }
      else { nx = 0; ny = 1; overlap = bottom + ball.r; }
    }
    var totalMass = ball.mass + box.mass;
    ball.x += nx * overlap * (box.mass / totalMass);
    ball.y += ny * overlap * (box.mass / totalMass);
    box.x -= nx * overlap * (ball.mass / totalMass);
    box.y -= ny * overlap * (ball.mass / totalMass);
    var rvx = ball.vx - box.vx, rvy = ball.vy - box.vy;
    var velAlongNormal = rvx * nx + rvy * ny;
    if (velAlongNormal < 0) {
      var e = Math.min(ball.restitution, box.restitution);
      var j = -(1 + e) * velAlongNormal / (1 / ball.mass + 1 / box.mass);
      ball.vx += j * nx / ball.mass;
      ball.vy += j * ny / ball.mass;
      box.vx -= j * nx / box.mass;
      box.vy -= j * ny / box.mass;
      ball.angularVel += (rvx * ny - rvy * nx) / Math.max(4, ball.r) * 0.4;
    }
    ball.sleeping = box.sleeping = false;
    ball.restTime = box.restTime = 0;
  };
  PhysicsWorld.prototype.kineticEnergy = function () {
    var total = 0;
    for (var i = 0; i < this.bodies.length; i++) {
      var b = this.bodies[i];
      total += 0.5 * b.mass * (b.vx * b.vx + b.vy * b.vy);
    }
    return total;
  };

  /* ========================= fallback particles ======================== */

  var PARTICLE_PRESETS = {
    explosion: {
      label: '爆炸', count: 90, speed: [60, 420], life: [0.4, 1.1],
      size: [2, 5], gravity: 260, drag: 0.92, spread: Math.PI * 2,
      colors: ['#ffd166', '#ff8c42', '#ef476f', '#ffffff'], additive: true
    },
    fireworks: {
      label: '煙火', count: 130, speed: [120, 380], life: [0.8, 1.9],
      size: [1.8, 3.6], gravity: 190, drag: 0.965, spread: Math.PI * 2,
      colors: PALETTE, additive: true, trail: true
    },
    fountain: {
      label: '噴泉', count: 26, speed: [240, 420], life: [0.9, 1.6],
      size: [2, 4.4], gravity: 620, drag: 0.995, spread: 0.42,
      angle: -Math.PI / 2, colors: ['#4cc9f0', '#a8dadc', '#ffffff'], additive: true
    },
    snow: {
      label: '下雪', count: 8, speed: [14, 46], life: [3.5, 6],
      size: [1.6, 4.2], gravity: 16, drag: 0.99, spread: 0.9,
      angle: Math.PI / 2, colors: ['#ffffff', '#eaf6ff'], sway: 26
    },
    rain: {
      label: '下雨', count: 30, speed: [520, 760], life: [0.7, 1.1],
      size: [1, 1.8], gravity: 60, drag: 1, spread: 0.08,
      angle: Math.PI / 2 + 0.12, colors: ['#8ecae6', '#caf0f8'], streak: true
    },
    smoke: {
      label: '煙霧', count: 14, speed: [18, 62], life: [1.6, 3.2],
      size: [8, 20], gravity: -42, drag: 0.97, spread: 0.7,
      angle: -Math.PI / 2, colors: ['#9aa7bd', '#6b7a94'], grow: 2.6, alpha: 0.32
    },
    magic: {
      label: '魔法星塵', count: 60, speed: [24, 150], life: [1, 2.4],
      size: [1.6, 3.8], gravity: -26, drag: 0.94, spread: Math.PI * 2,
      colors: ['#b388ff', '#f5b942', '#4cc9f0', '#ffffff'], additive: true, twinkle: true
    },
    confetti: {
      label: '彩帶', count: 90, speed: [180, 460], life: [1.4, 2.8],
      size: [3, 6], gravity: 330, drag: 0.965, spread: 1.5,
      angle: -Math.PI / 2, colors: PALETTE, flutter: true
    },
    leaves: {
      label: '落葉', count: 10, speed: [22, 58], life: [3, 5.5],
      size: [4, 8], gravity: 30, drag: 0.985, spread: 1.1,
      angle: Math.PI / 2, colors: ['#e07a2f', '#c94f30', '#e8b13c', '#7a9e43'],
      sway: 44, flutter: true
    },
    bubbles: {
      label: '泡泡', count: 12, speed: [26, 78], life: [1.8, 3.4],
      size: [3, 11], gravity: -58, drag: 0.985, spread: 0.8,
      angle: -Math.PI / 2, colors: ['#caf0f8', '#ffffff'], ring: true, sway: 18
    }
  };

  function ParticleSystem(opts) {
    opts = opts || {};
    this.particles = [];
    this.maxCount = Math.max(100, Math.floor(num(opts.maxCount, 2600)));
    this.emitters = [];
  }
  ParticleSystem.prototype.burst = function (x, y, presetName, overrides) {
    var preset = PARTICLE_PRESETS[presetName] || PARTICLE_PRESETS.explosion;
    var cfg = {};
    var k;
    for (k in preset) cfg[k] = preset[k];
    if (overrides) for (k in overrides) cfg[k] = overrides[k];
    var count = Math.floor(num(cfg.count, 40));
    for (var i = 0; i < count; i++) {
      var baseAngle = isNum(cfg.angle) ? cfg.angle : -Math.PI / 2;
      var angle = cfg.spread >= Math.PI * 2 - 0.01
        ? Math.random() * Math.PI * 2
        : baseAngle + (Math.random() - 0.5) * cfg.spread;
      var speed = rand(cfg.speed[0], cfg.speed[1]);
      this.particles.push({
        x: x + rand(-3, 3), y: y + rand(-3, 3),
        vx: Math.cos(angle) * speed, vy: Math.sin(angle) * speed,
        life: rand(cfg.life[0], cfg.life[1]), age: 0,
        size: rand(cfg.size[0], cfg.size[1]),
        gravity: cfg.gravity, drag: cfg.drag,
        color: pick(cfg.colors),
        additive: !!cfg.additive, streak: !!cfg.streak, ring: !!cfg.ring,
        grow: num(cfg.grow, 0), alpha: num(cfg.alpha, 1),
        sway: num(cfg.sway, 0), flutter: !!cfg.flutter, twinkle: !!cfg.twinkle,
        trail: !!cfg.trail,
        rotation: rand(0, Math.PI * 2), spin: rand(-7, 7),
        phase: rand(0, Math.PI * 2), preset: presetName
      });
    }
    while (this.particles.length > this.maxCount) this.particles.shift();
    return count;
  };
  ParticleSystem.prototype.addEmitter = function (emitter) {
    var e = {
      x: num(emitter.x, 0), y: num(emitter.y, 0),
      preset: emitter.preset || 'fountain',
      rate: num(emitter.rate, 60), /* particles per second */
      accumulator: 0, active: emitter.active !== false
    };
    this.emitters.push(e);
    return e;
  };
  ParticleSystem.prototype.clearEmitters = function () { this.emitters = []; };
  ParticleSystem.prototype.clear = function () { this.particles = []; };
  ParticleSystem.prototype.count = function () { return this.particles.length; };
  ParticleSystem.prototype.update = function (dt, bounds) {
    dt = clamp(num(dt, 0), 0, 0.05);
    var self = this;
    this.emitters.forEach(function (e) {
      if (!e.active) return;
      e.accumulator += e.rate * dt;
      var preset = PARTICLE_PRESETS[e.preset];
      var perBurst = preset ? preset.count : 20;
      while (e.accumulator >= perBurst) {
        e.accumulator -= perBurst;
        self.burst(e.x, e.y, e.preset);
      }
      if (e.accumulator > 0 && Math.random() < e.accumulator / perBurst) {
        self.burst(e.x, e.y, e.preset, { count: Math.max(1, Math.floor(e.accumulator)) });
        e.accumulator = 0;
      }
    });
    for (var i = 0; i < this.particles.length; i++) {
      var p = this.particles[i];
      p.age += dt;
      p.vy += p.gravity * dt;
      var dragF = Math.pow(p.drag, dt * 60);
      p.vx *= dragF;
      p.vy *= dragF;
      if (p.sway) p.vx += Math.sin(p.age * 3.1 + p.phase) * p.sway * dt;
      if (p.flutter) {
        p.vx += Math.sin(p.age * 9 + p.phase) * 130 * dt;
        p.rotation += p.spin * dt;
      }
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      if (bounds && p.y > bounds.height + 30) p.age = p.life;
    }
    this.particles = this.particles.filter(function (p) { return p.age < p.life; });
  };
  ParticleSystem.prototype.draw = function (ctx) {
    if (!ctx) return;
    var pass;
    for (pass = 0; pass < 2; pass++) {
      ctx.save();
      if (pass === 1) ctx.globalCompositeOperation = 'lighter';
      for (var i = 0; i < this.particles.length; i++) {
        var p = this.particles[i];
        if (!!p.additive !== (pass === 1)) continue;
        var t = p.age / p.life;
        var alpha = p.alpha * (t < 0.1 ? t / 0.1 : 1 - Math.max(0, (t - 0.55) / 0.45));
        if (p.twinkle) alpha *= 0.55 + 0.45 * Math.sin(p.age * 17 + p.phase);
        if (alpha <= 0.01) continue;
        var size = p.size * (p.grow ? 1 + (p.grow - 1) * t : 1 - t * 0.45);
        ctx.globalAlpha = clamp01(alpha);
        ctx.fillStyle = p.color;
        ctx.strokeStyle = p.color;
        if (p.streak) {
          ctx.lineWidth = Math.max(1, size);
          ctx.beginPath();
          ctx.moveTo(p.x, p.y);
          ctx.lineTo(p.x - p.vx * 0.028, p.y - p.vy * 0.028);
          ctx.stroke();
        } else if (p.ring) {
          ctx.lineWidth = 1.4;
          ctx.beginPath();
          ctx.arc(p.x, p.y, Math.max(1, size), 0, Math.PI * 2);
          ctx.stroke();
          ctx.globalAlpha = clamp01(alpha * 0.7);
          ctx.beginPath();
          ctx.arc(p.x - size * 0.32, p.y - size * 0.32, Math.max(0.8, size * 0.22), 0, Math.PI * 2);
          ctx.fillStyle = '#ffffff';
          ctx.fill();
        } else if (p.flutter) {
          ctx.save();
          ctx.translate(p.x, p.y);
          ctx.rotate(p.rotation);
          ctx.fillRect(-size / 2, -size / 4, size, size / 2);
          ctx.restore();
        } else {
          ctx.beginPath();
          ctx.arc(p.x, p.y, Math.max(0.6, size), 0, Math.PI * 2);
          ctx.fill();
          if (p.trail) {
            ctx.globalAlpha = clamp01(alpha * 0.35);
            ctx.beginPath();
            ctx.arc(p.x - p.vx * 0.03, p.y - p.vy * 0.03, Math.max(0.5, size * 0.7), 0, Math.PI * 2);
            ctx.fill();
          }
        }
      }
      ctx.restore();
    }
  };

  /* ============================ A* pathfinding ========================= */
  /* grid: {cols, rows, blocked: Uint8Array|Array<boolean>} or 2D array.
     Returns {path:[{x,y}...], visited:[...], cost} or null. */

  function gridBlocked(grid, x, y) {
    if (x < 0 || y < 0 || x >= grid.cols || y >= grid.rows) return true;
    var b = grid.blocked;
    if (!b) return false;
    if (Array.isArray(b) && Array.isArray(b[0])) return !!b[y][x];
    return !!b[y * grid.cols + x];
  }

  function astar(grid, start, goal, opts) {
    opts = opts || {};
    var diagonal = opts.diagonal !== false;
    if (!grid || gridBlocked(grid, start.x, start.y) || gridBlocked(grid, goal.x, goal.y)) {
      return null;
    }
    var cols = grid.cols, rows = grid.rows;
    var open = []; /* simple binary heap of nodes */
    var cameFrom = new Map();
    var gScore = new Map();
    var closed = new Set();
    var visited = [];
    function key(x, y) { return y * cols + x; }
    function heuristic(x, y) {
      var dx = Math.abs(x - goal.x), dy = Math.abs(y - goal.y);
      return diagonal
        ? Math.max(dx, dy) + (Math.SQRT2 - 1) * Math.min(dx, dy)
        : dx + dy;
    }
    function heapPush(node) {
      open.push(node);
      var i = open.length - 1;
      while (i > 0) {
        var parent = (i - 1) >> 1;
        if (open[parent].f <= open[i].f) break;
        var tmp = open[parent]; open[parent] = open[i]; open[i] = tmp;
        i = parent;
      }
    }
    function heapPop() {
      var top = open[0];
      var last = open.pop();
      if (open.length) {
        open[0] = last;
        var i = 0;
        for (;;) {
          var l = i * 2 + 1, r = l + 1, smallest = i;
          if (l < open.length && open[l].f < open[smallest].f) smallest = l;
          if (r < open.length && open[r].f < open[smallest].f) smallest = r;
          if (smallest === i) break;
          var tmp = open[smallest]; open[smallest] = open[i]; open[i] = tmp;
          i = smallest;
        }
      }
      return top;
    }
    var startKey = key(start.x, start.y);
    gScore.set(startKey, 0);
    heapPush({ x: start.x, y: start.y, f: heuristic(start.x, start.y) });
    var dirs = diagonal
      ? [[1, 0, 1], [-1, 0, 1], [0, 1, 1], [0, -1, 1],
         [1, 1, Math.SQRT2], [1, -1, Math.SQRT2], [-1, 1, Math.SQRT2], [-1, -1, Math.SQRT2]]
      : [[1, 0, 1], [-1, 0, 1], [0, 1, 1], [0, -1, 1]];
    var guard = cols * rows * 4 + 16;
    while (open.length && guard-- > 0) {
      var current = heapPop();
      var ck = key(current.x, current.y);
      if (closed.has(ck)) continue;
      closed.add(ck);
      visited.push({ x: current.x, y: current.y });
      if (current.x === goal.x && current.y === goal.y) {
        var path = [{ x: current.x, y: current.y }];
        var k = ck;
        while (cameFrom.has(k)) {
          k = cameFrom.get(k);
          path.push({ x: k % cols, y: Math.floor(k / cols) });
        }
        path.reverse();
        return { path: path, visited: visited, cost: gScore.get(ck) };
      }
      for (var d = 0; d < dirs.length; d++) {
        var nx = current.x + dirs[d][0];
        var ny = current.y + dirs[d][1];
        if (gridBlocked(grid, nx, ny)) continue;
        /* no corner cutting through diagonal walls */
        if (dirs[d][0] !== 0 && dirs[d][1] !== 0) {
          if (gridBlocked(grid, current.x + dirs[d][0], current.y) ||
              gridBlocked(grid, current.x, current.y + dirs[d][1])) continue;
        }
        var nk = key(nx, ny);
        if (closed.has(nk)) continue;
        var tentative = gScore.get(ck) + dirs[d][2];
        if (tentative < (gScore.has(nk) ? gScore.get(nk) : Infinity)) {
          cameFrom.set(nk, ck);
          gScore.set(nk, tentative);
          heapPush({ x: nx, y: ny, f: tentative + heuristic(nx, ny) });
        }
      }
    }
    return null;
  }

  /* Prefer engine-ai when it offers a compatible finder; validate shape. */
  function findPath(grid, start, goal, opts) {
    var ai = engineModule('ai');
    var candidates = ai ? [ai.findPath, ai.astar, ai.aStar,
      ai.pathfinding && ai.pathfinding.findPath] : [];
    for (var i = 0; i < candidates.length; i++) {
      if (typeof candidates[i] !== 'function') continue;
      var result = tryCall(candidates[i], ai, [grid, start, goal, opts]);
      var path = Array.isArray(result) ? result : (result && result.path);
      if (Array.isArray(path) && path.length &&
          isNum(path[0].x) && isNum(path[0].y)) {
        return { path: path, visited: result.visited || [], cost: result.cost || path.length, source: 'engine-ai' };
      }
    }
    var own = astar(grid, start, goal, opts);
    if (own) own.source = 'fallback';
    return own;
  }

  /* Procedural maze-ish map: random walls + guaranteed corridor carving. */
  function generateGrid(cols, rows, wallRatio, seed) {
    var rng = makeRng(seed || Math.floor(Math.random() * 1e9));
    var blocked = new Uint8Array(cols * rows);
    for (var y = 0; y < rows; y++) {
      for (var x = 0; x < cols; x++) {
        if (x === 0 || y === 0 || x === cols - 1 || y === rows - 1) {
          blocked[y * cols + x] = 1;
        } else if (rng() < wallRatio) {
          blocked[y * cols + x] = 1;
        }
      }
    }
    /* carve some horizontal/vertical corridors so maps stay navigable */
    var corridors = Math.max(2, Math.floor(rows / 5));
    for (var c = 0; c < corridors; c++) {
      var cy = 1 + Math.floor(rng() * (rows - 2));
      for (var cx = 1; cx < cols - 1; cx++) if (rng() < 0.92) blocked[cy * cols + cx] = 0;
      var vx = 1 + Math.floor(rng() * (cols - 2));
      for (var vy = 1; vy < rows - 1; vy++) if (rng() < 0.92) blocked[vy * cols + vx] = 0;
    }
    return { cols: cols, rows: rows, blocked: blocked };
  }

  /* Agent that follows a cell path smoothly in pixel space. */
  function PathAgent(opts) {
    opts = opts || {};
    this.x = num(opts.x, 0);
    this.y = num(opts.y, 0);
    this.speed = num(opts.speed, 190);
    this.path = [];
    this.index = 0;
    this.cellSize = num(opts.cellSize, 28);
    this.angle = 0;
    this.arrived = true;
    this.trail = [];
  }
  PathAgent.prototype.setPath = function (cells, cellSize) {
    if (cellSize) this.cellSize = cellSize;
    this.path = (cells || []).map(function (c) {
      return { x: (c.x + 0.5) * this.cellSize, y: (c.y + 0.5) * this.cellSize, cell: c };
    }, this);
    this.index = this.path.length > 1 ? 1 : 0;
    this.arrived = this.path.length === 0;
    return this.path.length;
  };
  PathAgent.prototype.update = function (dt) {
    dt = clamp(num(dt, 0), 0, 0.05);
    if (this.arrived || this.index >= this.path.length) {
      this.arrived = true;
      return false;
    }
    var target = this.path[this.index];
    var dx = target.x - this.x, dy = target.y - this.y;
    var d = Math.sqrt(dx * dx + dy * dy);
    var step = this.speed * dt;
    if (d <= step || d < 1.5) {
      this.x = target.x;
      this.y = target.y;
      this.index++;
      if (this.index >= this.path.length) this.arrived = true;
    } else {
      this.x += dx / d * step;
      this.y += dy / d * step;
      this.angle = Math.atan2(dy, dx);
    }
    this.trail.push({ x: this.x, y: this.y });
    if (this.trail.length > 90) this.trail.shift();
    return !this.arrived;
  };
  PathAgent.prototype.remainingDistance = function () {
    if (this.arrived) return 0;
    var total = 0, px = this.x, py = this.y;
    for (var i = this.index; i < this.path.length; i++) {
      total += dist(px, py, this.path[i].x, this.path[i].y);
      px = this.path[i].x; py = this.path[i].y;
    }
    return total;
  };

  /* ============================== Boids ================================ */

  function BoidFlock(opts) {
    opts = opts || {};
    this.width = num(opts.width, 800);
    this.height = num(opts.height, 500);
    this.boids = [];
    this.perception = num(opts.perception, 64);
    this.separationDist = num(opts.separationDist, 30);
    this.maxSpeed = num(opts.maxSpeed, 190);
    this.minSpeed = num(opts.minSpeed, 80);
    this.weights = {
      separation: 1.55, alignment: 0.85, cohesion: 0.72, target: 0.9, avoid: 2.4
    };
    if (opts.weights) {
      for (var k in opts.weights) this.weights[k] = opts.weights[k];
    }
    this.target = null;
    this.obstacles = opts.obstacles || [];
    this.wrapEdges = opts.wrapEdges !== false;
    if (opts.count) this.spawn(opts.count);
  }
  BoidFlock.prototype.spawn = function (count) {
    for (var i = 0; i < count; i++) {
      var angle = rand(0, Math.PI * 2);
      var speed = rand(this.minSpeed, this.maxSpeed);
      this.boids.push({
        x: rand(30, this.width - 30), y: rand(30, this.height - 30),
        vx: Math.cos(angle) * speed, vy: Math.sin(angle) * speed,
        color: pick(PALETTE), size: rand(4.5, 7.5)
      });
    }
    return this.boids.length;
  };
  BoidFlock.prototype.setCount = function (count) {
    count = clamp(Math.floor(count), 0, 600);
    if (count > this.boids.length) this.spawn(count - this.boids.length);
    else this.boids.length = count;
    return this.boids.length;
  };
  BoidFlock.prototype.resize = function (w, h) { this.width = w; this.height = h; };
  BoidFlock.prototype.scatter = function (x, y, radius, power) {
    radius = num(radius, 150);
    power = num(power, 320);
    var hit = 0;
    for (var i = 0; i < this.boids.length; i++) {
      var b = this.boids[i];
      var d = dist(x, y, b.x, b.y);
      if (d < radius && d > 0.01) {
        var f = (1 - d / radius) * power;
        b.vx += (b.x - x) / d * f;
        b.vy += (b.y - y) / d * f;
        hit++;
      }
    }
    return hit;
  };
  BoidFlock.prototype.update = function (dt) {
    dt = clamp(num(dt, 0), 0, 0.05);
    if (dt <= 0) return;
    var boids = this.boids;
    var perception2 = this.perception * this.perception;
    var separation2 = this.separationDist * this.separationDist;
    var accelerations = new Array(boids.length);
    for (var i = 0; i < boids.length; i++) {
      var b = boids[i];
      var sepX = 0, sepY = 0, aliX = 0, aliY = 0, cohX = 0, cohY = 0, neighbours = 0;
      for (var j = 0; j < boids.length; j++) {
        if (i === j) continue;
        var o = boids[j];
        var dx = b.x - o.x, dy = b.y - o.y;
        var d2 = dx * dx + dy * dy;
        if (d2 > perception2 || d2 === 0) continue;
        neighbours++;
        aliX += o.vx; aliY += o.vy;
        cohX += o.x; cohY += o.y;
        if (d2 < separation2) {
          var inv = 1 / Math.max(4, d2);
          sepX += dx * inv;
          sepY += dy * inv;
        }
      }
      var ax = 0, ay = 0;
      var w = this.weights;
      ax += sepX * 2600 * w.separation;
      ay += sepY * 2600 * w.separation;
      if (neighbours > 0) {
        aliX /= neighbours; aliY /= neighbours;
        cohX = cohX / neighbours - b.x;
        cohY = cohY / neighbours - b.y;
        ax += (aliX - b.vx) * 1.7 * w.alignment;
        ay += (aliY - b.vy) * 1.7 * w.alignment;
        ax += cohX * 1.15 * w.cohesion;
        ay += cohY * 1.15 * w.cohesion;
      }
      if (this.target) {
        var tdx = this.target.x - b.x, tdy = this.target.y - b.y;
        var td = Math.sqrt(tdx * tdx + tdy * tdy) || 1;
        var pull = td > 90 ? 1 : td / 90;
        ax += tdx / td * 240 * w.target * pull;
        ay += tdy / td * 240 * w.target * pull;
      }
      for (var k = 0; k < this.obstacles.length; k++) {
        var ob = this.obstacles[k];
        var odx = b.x - ob.x, ody = b.y - ob.y;
        var od = Math.sqrt(odx * odx + ody * ody);
        var safe = ob.r + 46;
        if (od < safe && od > 0.01) {
          var strength = (1 - od / safe) * 900 * w.avoid;
          ax += odx / od * strength;
          ay += ody / od * strength;
        }
      }
      if (!this.wrapEdges) {
        var margin = 54;
        if (b.x < margin) ax += (margin - b.x) * 14;
        if (b.x > this.width - margin) ax -= (b.x - (this.width - margin)) * 14;
        if (b.y < margin) ay += (margin - b.y) * 14;
        if (b.y > this.height - margin) ay -= (b.y - (this.height - margin)) * 14;
      }
      accelerations[i] = { ax: ax, ay: ay };
    }
    for (var m = 0; m < boids.length; m++) {
      var boid = boids[m];
      boid.vx += accelerations[m].ax * dt;
      boid.vy += accelerations[m].ay * dt;
      var speed = Math.sqrt(boid.vx * boid.vx + boid.vy * boid.vy);
      if (speed > this.maxSpeed) {
        boid.vx *= this.maxSpeed / speed;
        boid.vy *= this.maxSpeed / speed;
      } else if (speed < this.minSpeed && speed > 0.01) {
        boid.vx *= this.minSpeed / speed;
        boid.vy *= this.minSpeed / speed;
      }
      boid.x += boid.vx * dt;
      boid.y += boid.vy * dt;
      if (this.wrapEdges) {
        if (boid.x < -12) boid.x = this.width + 12;
        if (boid.x > this.width + 12) boid.x = -12;
        if (boid.y < -12) boid.y = this.height + 12;
        if (boid.y > this.height + 12) boid.y = -12;
      } else {
        boid.x = clamp(boid.x, 4, this.width - 4);
        boid.y = clamp(boid.y, 4, this.height - 4);
      }
    }
  };
  BoidFlock.prototype.averageSpeed = function () {
    if (!this.boids.length) return 0;
    var total = 0;
    for (var i = 0; i < this.boids.length; i++) {
      total += Math.sqrt(this.boids[i].vx * this.boids[i].vx + this.boids[i].vy * this.boids[i].vy);
    }
    return total / this.boids.length;
  };
  BoidFlock.prototype.draw = function (ctx, opts) {
    if (!ctx) return;
    opts = opts || {};
    for (var i = 0; i < this.boids.length; i++) {
      var b = this.boids[i];
      var angle = Math.atan2(b.vy, b.vx);
      var flap = Math.sin(performanceNow() * 0.012 + i * 1.7) * 0.35;
      ctx.save();
      ctx.translate(b.x, b.y);
      ctx.rotate(angle);
      ctx.fillStyle = b.color;
      ctx.beginPath();
      ctx.moveTo(b.size * 1.7, 0);
      ctx.lineTo(-b.size, b.size * (0.72 + flap));
      ctx.lineTo(-b.size * 0.45, 0);
      ctx.lineTo(-b.size, -b.size * (0.72 + flap));
      ctx.closePath();
      ctx.fill();
      ctx.restore();
      if (opts.trails) {
        ctx.save();
        ctx.strokeStyle = b.color;
        ctx.globalAlpha = 0.25;
        ctx.beginPath();
        ctx.moveTo(b.x, b.y);
        ctx.lineTo(b.x - b.vx * 0.09, b.y - b.vy * 0.09);
        ctx.stroke();
        ctx.restore();
      }
    }
  };
  function performanceNow() {
    return typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now();
  }

  /* ===================== procedural character ========================== */
  /* Stick/sprite hybrid hero: walk cycle, bounce, wave, jump, dance.
     Pose computation is pure; drawing consumes the pose. */

  var ANIM_MODES = [
    { id: 'walk', label: '行走' },
    { id: 'run', label: '奔跑' },
    { id: 'bounce', label: '彈跳' },
    { id: 'wave', label: '揮手' },
    { id: 'jump', label: '跳躍' },
    { id: 'dance', label: '跳舞' },
    { id: 'idle', label: '待機' }
  ];

  function characterPose(mode, t, speed) {
    t = num(t, 0);
    speed = num(speed, 1);
    var pose = {
      hipY: 0, lean: 0, headTilt: 0, squash: 1,
      armL: 0.25, armR: -0.25, elbowL: 0.35, elbowR: 0.35,
      legL: 0, legR: 0, kneeL: 0.1, kneeR: 0.1,
      bob: 0, spin: 0
    };
    var phase = t * speed;
    if (mode === 'walk' || mode === 'run') {
      var freq = mode === 'run' ? 11 : 7.2;
      var swing = mode === 'run' ? 0.95 : 0.62;
      var p = phase * freq;
      pose.legL = Math.sin(p) * swing;
      pose.legR = Math.sin(p + Math.PI) * swing;
      pose.kneeL = Math.max(0.08, -Math.cos(p)) * (mode === 'run' ? 1.25 : 0.8);
      pose.kneeR = Math.max(0.08, Math.cos(p)) * (mode === 'run' ? 1.25 : 0.8);
      pose.armL = Math.sin(p + Math.PI) * swing * 0.8;
      pose.armR = Math.sin(p) * swing * 0.8;
      pose.elbowL = 0.5 + Math.max(0, Math.sin(p)) * 0.5;
      pose.elbowR = 0.5 + Math.max(0, -Math.sin(p)) * 0.5;
      pose.bob = Math.abs(Math.cos(p)) * (mode === 'run' ? 9 : 4.5);
      pose.lean = mode === 'run' ? 0.24 : 0.08;
      pose.headTilt = Math.sin(p * 2) * 0.045;
    } else if (mode === 'bounce') {
      var bp = phase * 5.2;
      var air = Math.abs(Math.sin(bp));
      pose.bob = air * 46;
      pose.squash = air < 0.18 ? 0.78 + air : 1 + Math.sin(bp * 2) * 0.05;
      pose.armL = -0.7 - air * 1.5;
      pose.armR = 0.7 + air * 1.5;
      pose.elbowL = pose.elbowR = 0.25;
      pose.legL = -0.22 - air * 0.3;
      pose.legR = 0.22 + air * 0.3;
      pose.kneeL = pose.kneeR = air < 0.2 ? 0.85 : 0.3;
      pose.headTilt = Math.sin(bp) * 0.08;
    } else if (mode === 'wave') {
      pose.armR = -2.65 + Math.sin(phase * 9) * 0.42;
      pose.elbowR = 0.18 + Math.sin(phase * 9 + 0.6) * 0.3;
      pose.armL = 0.32;
      pose.bob = Math.sin(phase * 3.4) * 2.2;
      pose.headTilt = 0.1 + Math.sin(phase * 4.5) * 0.05;
      pose.legL = 0.07; pose.legR = -0.07;
    } else if (mode === 'jump') {
      var cycle = (phase * 0.9) % 1;
      var height = Math.sin(cycle * Math.PI);
      pose.bob = height * 118;
      var crouch = cycle < 0.14 || cycle > 0.9 ? 0.8 : 1;
      pose.squash = crouch + height * 0.07;
      pose.armL = -height * 2.5 + 0.3;
      pose.armR = height * 2.5 - 0.3;
      pose.legL = -0.35 * height;
      pose.legR = 0.5 * height;
      pose.kneeL = 0.25 + height * 0.7;
      pose.kneeR = 0.25 + (1 - height) * 0.4;
      pose.spin = cycle > 0.2 && cycle < 0.85 ? (cycle - 0.2) / 0.65 * Math.PI * 2 : 0;
    } else if (mode === 'dance') {
      var dp = phase * 6.4;
      pose.bob = Math.abs(Math.sin(dp)) * 13;
      pose.lean = Math.sin(dp) * 0.2;
      pose.armL = -1.9 + Math.sin(dp * 2) * 0.85;
      pose.armR = 1.9 + Math.cos(dp * 2) * 0.85;
      pose.elbowL = 0.7 + Math.sin(dp * 3) * 0.55;
      pose.elbowR = 0.7 + Math.cos(dp * 3) * 0.55;
      pose.legL = Math.sin(dp) * 0.55;
      pose.legR = Math.sin(dp + Math.PI) * 0.55;
      pose.kneeL = 0.35 + Math.max(0, Math.cos(dp)) * 0.7;
      pose.kneeR = 0.35 + Math.max(0, -Math.cos(dp)) * 0.7;
      pose.headTilt = Math.sin(dp * 2) * 0.16;
      pose.squash = 1 + Math.sin(dp * 2) * 0.045;
    } else { /* idle breathing */
      var ip = phase * 2.1;
      pose.bob = Math.sin(ip) * 1.8;
      pose.armL = 0.24 + Math.sin(ip) * 0.045;
      pose.armR = -0.24 - Math.sin(ip) * 0.045;
      pose.headTilt = Math.sin(ip * 0.6) * 0.05;
      pose.legL = 0.06; pose.legR = -0.06;
    }
    return pose;
  }

  function drawCharacter(ctx, x, groundY, scale, pose, colors) {
    if (!ctx) return;
    colors = colors || {};
    var body = colors.body || '#4361ee';
    var skin = colors.skin || '#f2c29b';
    var pants = colors.pants || '#2b2d5c';
    var shoe = colors.shoe || '#ef476f';
    var hat = colors.hat || '#f5b942';
    var s = num(scale, 1);
    var hipY = groundY - 74 * s - pose.bob * s;
    var shoulderY = hipY - 52 * s * pose.squash;
    var leanX = Math.sin(pose.lean) * 30 * s;
    var shoulderX = x + leanX;
    ctx.save();
    /* shadow */
    var shadowScale = clamp(1 - pose.bob / 190, 0.35, 1);
    ctx.fillStyle = 'rgba(0,0,0,0.32)';
    ctx.beginPath();
    ctx.ellipse(x, groundY + 6 * s, 34 * s * shadowScale, 8 * s * shadowScale, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.lineCap = 'round';
    function limb(x1, y1, angle, len1, bend, len2, width, color) {
      var jx = x1 + Math.sin(angle) * len1;
      var jy = y1 + Math.cos(angle) * len1;
      var a2 = angle - bend;
      var ex = jx + Math.sin(a2) * len2;
      var ey = jy + Math.cos(a2) * len2;
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(jx, jy);
      ctx.lineTo(ex, ey);
      ctx.stroke();
      return { x: ex, y: ey };
    }
    /* far-side limbs darker */
    var far = 'rgba(0,0,0,0.28)';
    limb(x - 5 * s, hipY, pose.legR, 38 * s, -pose.kneeR, 38 * s, 11 * s, pants);
    ctx.fillStyle = far;
    ctx.fillRect(x - 30 * s, hipY - 58 * s, 60 * s, 62 * s);
    /* torso */
    ctx.strokeStyle = body;
    ctx.lineWidth = 25 * s;
    ctx.beginPath();
    ctx.moveTo(x, hipY + 4 * s);
    ctx.lineTo(shoulderX, shoulderY);
    ctx.stroke();
    /* belt */
    ctx.strokeStyle = '#ffd166';
    ctx.lineWidth = 6 * s;
    ctx.beginPath();
    ctx.moveTo(x - 12 * s, hipY + 2 * s);
    ctx.lineTo(x + 12 * s, hipY + 2 * s);
    ctx.stroke();
    /* legs */
    var footL = limb(x - 6 * s, hipY, pose.legL, 38 * s, -pose.kneeL, 38 * s, 12 * s, pants);
    var footR = limb(x + 6 * s, hipY, pose.legR, 38 * s, -pose.kneeR, 38 * s, 12 * s, pants);
    ctx.fillStyle = shoe;
    [footL, footR].forEach(function (f) {
      ctx.beginPath();
      ctx.ellipse(f.x + 5 * s, f.y, 11 * s, 5.5 * s, 0, 0, Math.PI * 2);
      ctx.fill();
    });
    /* arms */
    var handL = limb(shoulderX - 8 * s, shoulderY + 4 * s, pose.armL, 32 * s, pose.elbowL, 30 * s, 10 * s, body);
    var handR = limb(shoulderX + 8 * s, shoulderY + 4 * s, pose.armR, 32 * s, pose.elbowR, 30 * s, 10 * s, body);
    ctx.fillStyle = skin;
    [handL, handR].forEach(function (hnd) {
      ctx.beginPath();
      ctx.arc(hnd.x, hnd.y, 6.5 * s, 0, Math.PI * 2);
      ctx.fill();
    });
    /* head */
    var headX = shoulderX + Math.sin(pose.headTilt + pose.lean) * 10 * s;
    var headY = shoulderY - 26 * s;
    ctx.fillStyle = skin;
    ctx.beginPath();
    ctx.arc(headX, headY, 19 * s, 0, Math.PI * 2);
    ctx.fill();
    /* hat */
    ctx.fillStyle = hat;
    ctx.beginPath();
    ctx.arc(headX, headY - 5 * s, 19.5 * s, Math.PI, Math.PI * 2);
    ctx.fill();
    ctx.fillRect(headX - 24 * s, headY - 7 * s, 48 * s, 5 * s);
    /* face */
    ctx.fillStyle = '#20242e';
    ctx.beginPath();
    ctx.arc(headX - 6.5 * s, headY + 2 * s, 2.2 * s, 0, Math.PI * 2);
    ctx.arc(headX + 6.5 * s, headY + 2 * s, 2.2 * s, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#20242e';
    ctx.lineWidth = 2 * s;
    ctx.beginPath();
    ctx.arc(headX, headY + 7 * s, 6.5 * s, 0.15 * Math.PI, 0.85 * Math.PI);
    ctx.stroke();
    ctx.fillStyle = 'rgba(239,71,111,0.45)';
    ctx.beginPath();
    ctx.arc(headX - 12 * s, headY + 8 * s, 4 * s, 0, Math.PI * 2);
    ctx.arc(headX + 12 * s, headY + 8 * s, 4 * s, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  /* ============================ lighting =============================== */

  function MovingLight(opts) {
    opts = opts || {};
    this.cx = num(opts.cx, 400);
    this.cy = num(opts.cy, 250);
    this.orbitR = num(opts.orbitR, 150);
    this.speed = num(opts.speed, 0.7);
    this.phase = num(opts.phase, rand(0, Math.PI * 2));
    this.radius = num(opts.radius, 170);
    this.color = opts.color || '#ffd166';
    this.x = this.cx;
    this.y = this.cy;
    this.wobble = num(opts.wobble, 0.35);
  }
  MovingLight.prototype.update = function (t) {
    var a = t * this.speed + this.phase;
    this.x = this.cx + Math.cos(a) * this.orbitR;
    this.y = this.cy + Math.sin(a * 1.37) * this.orbitR * 0.62;
    this.flicker = 1 + Math.sin(t * 13 + this.phase * 7) * 0.035 * this.wobble * 3;
    return this;
  };
  MovingLight.prototype.intensityAt = function (x, y) {
    var d = dist(x, y, this.x, this.y);
    if (d >= this.radius) return 0;
    var f = 1 - d / this.radius;
    return f * f * num(this.flicker, 1);
  };

  var LIGHT_SCENE_PROPS = [
    { kind: 'house', x: 0.16, y: 0.62, scale: 1.15, label: '小屋' },
    { kind: 'tree', x: 0.34, y: 0.66, scale: 1.3, label: '大樹' },
    { kind: 'lamp', x: 0.52, y: 0.7, scale: 1, label: '路燈' },
    { kind: 'house', x: 0.72, y: 0.6, scale: 0.9, label: '倉庫' },
    { kind: 'tree', x: 0.88, y: 0.68, scale: 1.05, label: '松樹' },
    { kind: 'rock', x: 0.44, y: 0.82, scale: 1, label: '岩石' },
    { kind: 'mushroom', x: 0.62, y: 0.86, scale: 1.2, label: '蘑菇' }
  ];

  function drawLightProp(ctx, prop, w, h) {
    if (!ctx) return;
    var x = prop.x * w, y = prop.y * h, s = prop.scale;
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(s, s);
    if (prop.kind === 'house') {
      ctx.fillStyle = '#8a6a4f';
      ctx.fillRect(-42, -46, 84, 62);
      ctx.fillStyle = '#a63d40';
      ctx.beginPath();
      ctx.moveTo(-52, -46); ctx.lineTo(0, -86); ctx.lineTo(52, -46);
      ctx.closePath(); ctx.fill();
      ctx.fillStyle = '#ffd166';
      ctx.fillRect(-28, -32, 18, 18);
      ctx.fillRect(12, -32, 18, 18);
      ctx.fillStyle = '#5b3a29';
      ctx.fillRect(-9, -24, 18, 40);
    } else if (prop.kind === 'tree') {
      ctx.fillStyle = '#5b3a29';
      ctx.fillRect(-7, -34, 14, 50);
      ctx.fillStyle = '#2d6a4f';
      [[0, -88, 40], [-28, -58, 30], [28, -58, 30], [0, -52, 36]].forEach(function (c) {
        ctx.beginPath();
        ctx.arc(c[0], c[1], c[2], 0, Math.PI * 2);
        ctx.fill();
      });
      ctx.fillStyle = '#ef476f';
      [[-18, -72], [14, -92], [24, -52], [-30, -48]].forEach(function (p) {
        ctx.beginPath(); ctx.arc(p[0], p[1], 4, 0, Math.PI * 2); ctx.fill();
      });
    } else if (prop.kind === 'lamp') {
      ctx.fillStyle = '#39415a';
      ctx.fillRect(-3, -92, 6, 108);
      ctx.fillRect(-16, -98, 32, 6);
      ctx.fillStyle = '#ffe9a8';
      ctx.beginPath(); ctx.arc(0, -84, 11, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = '#39415a';
      ctx.lineWidth = 3;
      ctx.stroke();
    } else if (prop.kind === 'rock') {
      ctx.fillStyle = '#6b7a94';
      ctx.beginPath();
      ctx.moveTo(-38, 14); ctx.lineTo(-22, -18); ctx.lineTo(8, -30);
      ctx.lineTo(36, -8); ctx.lineTo(40, 14);
      ctx.closePath(); ctx.fill();
      ctx.fillStyle = 'rgba(255,255,255,0.16)';
      ctx.beginPath();
      ctx.moveTo(-22, -18); ctx.lineTo(8, -30); ctx.lineTo(14, -6); ctx.lineTo(-8, 2);
      ctx.closePath(); ctx.fill();
    } else if (prop.kind === 'mushroom') {
      ctx.fillStyle = '#f2e6cf';
      ctx.fillRect(-8, -16, 16, 30);
      ctx.fillStyle = '#d64550';
      ctx.beginPath();
      ctx.arc(0, -14, 30, Math.PI, Math.PI * 2);
      ctx.closePath(); ctx.fill();
      ctx.fillStyle = '#ffffff';
      [[-14, -30, 5], [8, -38, 6], [18, -22, 4]].forEach(function (p) {
        ctx.beginPath(); ctx.arc(p[0], p[1], p[2], 0, Math.PI * 2); ctx.fill();
      });
    }
    ctx.restore();
  }

  /* FPS meter with rolling average + worst-frame tracking. */
  function FpsMeter() {
    this.samples = [];
    this.fps = 0;
    this.worstMs = 0;
    this._accum = 0;
    this._frames = 0;
  }
  FpsMeter.prototype.tick = function (dt) {
    if (dt <= 0) return this.fps;
    this.samples.push(dt);
    if (this.samples.length > 45) this.samples.shift();
    this.worstMs = Math.max.apply(null, this.samples) * 1000;
    var sum = 0;
    for (var i = 0; i < this.samples.length; i++) sum += this.samples[i];
    this.fps = sum > 0 ? this.samples.length / sum : 0;
    return this.fps;
  };
  FpsMeter.prototype.label = function () {
    return Math.round(this.fps) + ' FPS';
  };

  /* ============================ exports (logic) ======================== */

  E.demo = {
    PhysicsWorld: PhysicsWorld,
    ParticleSystem: ParticleSystem,
    PARTICLE_PRESETS: PARTICLE_PRESETS,
    astar: astar,
    findPath: findPath,
    generateGrid: generateGrid,
    gridBlocked: gridBlocked,
    PathAgent: PathAgent,
    BoidFlock: BoidFlock,
    characterPose: characterPose,
    drawCharacter: drawCharacter,
    ANIM_MODES: ANIM_MODES,
    MovingLight: MovingLight,
    FpsMeter: FpsMeter,
    makeRng: makeRng,
    availableModules: availableModules,
    PALETTE: PALETTE
  };

  if (typeof document === 'undefined' || !KOS.registerApp) return;

  /* ============================== DOM app ============================== */

  var MODES = [
    { id: 'physics', label: '物理沙盒', icon: '🧱', hint: '點擊生成物體，拖曳可拋擲；按「爆炸」試試看！' },
    { id: 'particles', label: '粒子', icon: '✨', hint: '點擊畫布施放粒子，拖曳連續噴灑。' },
    { id: 'lighting', label: '光影', icon: '🔦', hint: '移動滑鼠控制手電筒，彩色光源會自動巡遊。' },
    { id: 'path', label: '地圖尋路', icon: '🗺️', hint: '點擊任意空地設定目標，角色以 A* 尋路前往；Shift+點擊切換牆壁。' },
    { id: 'boids', label: '群體行為', icon: '🐦', hint: '鳥群遵循分離／對齊／凝聚三規則；點擊可驚散鳥群。' },
    { id: 'anim', label: '動畫', icon: '🏃', hint: '程序化角色動畫：骨架姿勢由三角函數即時計算。' }
  ];

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  }
  function button(label, className, onClick) {
    var b = el('button', 'eng-btn ' + (className || ''), label);
    b.type = 'button';
    if (onClick) b.addEventListener('click', onClick);
    return b;
  }
  function sliderRow(label, min, max, step, value, format, onInput) {
    var row = el('label', 'eng-control');
    var head = el('span', 'eng-control-head');
    head.appendChild(el('span', '', label));
    var val = el('span', 'eng-control-value', format(value));
    head.appendChild(val);
    var input = document.createElement('input');
    input.type = 'range';
    input.min = min; input.max = max; input.step = step; input.value = value;
    input.className = 'eng-range';
    input.addEventListener('input', function () {
      var v = parseFloat(input.value);
      val.textContent = format(v);
      onInput(v);
    });
    row.appendChild(head);
    row.appendChild(input);
    row._input = input;
    row._set = function (v) { input.value = v; val.textContent = format(v); };
    return row;
  }
  function toggleRow(label, value, onChange) {
    var row = el('label', 'eng-control eng-toggle');
    var input = document.createElement('input');
    input.type = 'checkbox';
    input.checked = !!value;
    input.className = 'eng-checkbox';
    input.addEventListener('change', function () { onChange(input.checked); });
    row.appendChild(input);
    row.appendChild(el('span', '', label));
    return row;
  }
  function sectionTitle(text) { return el('div', 'eng-section-title', text); }

  KOS.registerApp({
    id: 'engine-demo',
    name: '引擎展示',
    icon: '🎮',
    category: '遊戲',
    width: 1060,
    height: 700,
    open: function (args, win) {
      args = args || {};
      var body = win.body;
      body.innerHTML = '';
      var disposers = [];
      function on(target, type, fn, opts) {
        target.addEventListener(type, fn, opts);
        disposers.push(function () { target.removeEventListener(type, fn, opts); });
      }

      var root = el('div', 'eng-demo');
      var toolbar = el('div', 'eng-toolbar');
      var main = el('div', 'eng-main');
      var stageWrap = el('div', 'eng-stage-wrap');
      var canvas = document.createElement('canvas');
      canvas.className = 'eng-canvas';
      canvas.tabIndex = 0;
      var hintBar = el('div', 'eng-hint');
      var side = el('aside', 'eng-side');
      var statsBar = el('div', 'eng-stats');
      stageWrap.appendChild(canvas);
      stageWrap.appendChild(hintBar);
      main.appendChild(stageWrap);
      main.appendChild(side);
      root.appendChild(toolbar);
      root.appendChild(main);
      root.appendChild(statsBar);
      body.appendChild(root);

      var ctx = canvas.getContext('2d');
      var state = {
        mode: 'physics',
        paused: false,
        time: 0,
        mouse: { x: 300, y: 220, down: false, inside: false },
        width: 760,
        height: 500,
        fps: new FpsMeter(),
        entityCount: 0,
        extraInfo: ''
      };

      /* ---------- per-mode state ---------- */
      var physics = {
        world: new PhysicsWorld({ width: 760, height: 500, gravity: 900 }),
        spawnKind: 'ball',
        restitution: 0.72,
        dragStart: null,
        dragCurrent: null
      };
      var particles = {
        system: new ParticleSystem({}),
        preset: 'explosion',
        auto: false,
        emitter: null,
        continuous: true
      };
      var lighting = {
        darkness: 0.86,
        lights: [],
        lightCount: 3,
        flashlight: true,
        stars: []
      };
      var pathMode = {
        cols: 30, rows: 20, cell: 25,
        grid: null, agent: new PathAgent({ speed: 210 }),
        start: { x: 2, y: 2 }, goal: { x: 26, y: 16 },
        result: null, showVisited: true, diagonal: true,
        wallRatio: 0.2, visitedShown: 0
      };
      var boids = {
        flock: new BoidFlock({ width: 760, height: 500, count: 90 }),
        followMouse: true,
        showTrails: false,
        obstacles: []
      };
      var anim = {
        mode: 'walk', speed: 1, scale: 1.15, party: false,
        scrollX: 0, colors: { body: '#4361ee', hat: '#f5b942' }
      };

      function seedPhysics() {
        physics.world.clear();
        for (var i = 0; i < 14; i++) {
          physics.world.addBall(rand(60, state.width - 60), rand(30, 220), rand(11, 24), {
            vx: rand(-120, 120), restitution: physics.restitution
          });
        }
        for (var j = 0; j < 6; j++) {
          physics.world.addBox(state.width / 2 + (j % 3 - 1) * 42,
            state.height - 24 - Math.floor(j / 3) * 42, 38, 38, {});
        }
      }
      function seedLighting() {
        lighting.lights = [];
        var colors = ['#ffd166', '#4cc9f0', '#ef476f', '#06d6a0', '#b388ff', '#ff8c42'];
        for (var i = 0; i < lighting.lightCount; i++) {
          lighting.lights.push(new MovingLight({
            cx: state.width * (0.25 + 0.5 * (lighting.lightCount === 1 ? 0.5 : i / (lighting.lightCount - 1))),
            cy: state.height * 0.48,
            orbitR: rand(70, 150),
            speed: rand(0.45, 0.95) * (i % 2 ? -1 : 1),
            radius: rand(150, 210),
            color: colors[i % colors.length]
          }));
        }
        lighting.stars = [];
        var rng = makeRng(20261215);
        for (var s = 0; s < 130; s++) {
          lighting.stars.push({ x: rng(), y: rng() * 0.55, r: rng() * 1.6 + 0.4, tw: rng() * 6.28 });
        }
      }
      function seedPath() {
        pathMode.cell = Math.max(14, Math.floor(Math.min(state.width / pathMode.cols, state.height / pathMode.rows)));
        pathMode.grid = generateGrid(pathMode.cols, pathMode.rows, pathMode.wallRatio);
        pathMode.start = { x: 1, y: 1 };
        pathMode.goal = { x: pathMode.cols - 2, y: pathMode.rows - 2 };
        pathMode.grid.blocked[pathMode.start.y * pathMode.cols + pathMode.start.x] = 0;
        pathMode.grid.blocked[pathMode.goal.y * pathMode.cols + pathMode.goal.x] = 0;
        pathMode.agent.x = (pathMode.start.x + 0.5) * pathMode.cell;
        pathMode.agent.y = (pathMode.start.y + 0.5) * pathMode.cell;
        pathMode.agent.trail = [];
        computePath();
      }
      function computePath() {
        if (!pathMode.grid) return;
        pathMode.result = findPath(pathMode.grid, pathMode.start, pathMode.goal, {
          diagonal: pathMode.diagonal
        });
        pathMode.visitedShown = 0;
        if (pathMode.result) {
          pathMode.agent.setPath(pathMode.result.path, pathMode.cell);
          state.extraInfo = '路徑 ' + pathMode.result.path.length + ' 格 · 成本 ' +
            pathMode.result.cost.toFixed(1) + ' · 探索 ' + pathMode.result.visited.length +
            ' 格（' + (pathMode.result.source === 'engine-ai' ? 'engine-ai' : '內建 A*') + '）';
        } else {
          pathMode.agent.path = [];
          pathMode.agent.arrived = true;
          state.extraInfo = '找不到路徑！試著降低牆壁密度或重新產生地圖。';
        }
      }
      function seedBoids() {
        boids.flock.resize(state.width, state.height);
        boids.obstacles = [
          { x: state.width * 0.3, y: state.height * 0.38, r: 34 },
          { x: state.width * 0.68, y: state.height * 0.62, r: 42 }
        ];
        boids.flock.obstacles = boids.obstacles;
      }

      /* ---------- toolbar ---------- */
      var modeButtons = {};
      MODES.forEach(function (m, idx) {
        var b = button(m.icon + ' ' + m.label, 'eng-mode-btn', function () { setMode(m.id); });
        b.title = m.label + '（快捷鍵 ' + (idx + 1) + '）';
        modeButtons[m.id] = b;
        toolbar.appendChild(b);
      });
      var spacer = el('div', 'eng-spacer');
      toolbar.appendChild(spacer);
      var pauseBtn = button('⏸ 暫停', '', function () { setPaused(!state.paused); });
      toolbar.appendChild(pauseBtn);
      toolbar.appendChild(button('🧹 清除', '', function () { clearCurrent(); }));

      function setPaused(v) {
        state.paused = !!v;
        pauseBtn.textContent = state.paused ? '▶ 繼續' : '⏸ 暫停';
        pauseBtn.classList.toggle('eng-active', state.paused);
      }
      function clearCurrent() {
        if (state.mode === 'physics') physics.world.clear();
        else if (state.mode === 'particles') particles.system.clear();
        else if (state.mode === 'boids') boids.flock.setCount(0);
        else if (state.mode === 'path') seedPath();
      }

      /* ---------- side controls per mode ---------- */
      function buildControls() {
        side.innerHTML = '';
        var mode = MODES.filter(function (m) { return m.id === state.mode; })[0];
        side.appendChild(el('h3', 'eng-side-title', mode.icon + ' ' + mode.label));
        if (state.mode === 'physics') buildPhysicsControls();
        else if (state.mode === 'particles') buildParticleControls();
        else if (state.mode === 'lighting') buildLightingControls();
        else if (state.mode === 'path') buildPathControls();
        else if (state.mode === 'boids') buildBoidControls();
        else if (state.mode === 'anim') buildAnimControls();
        buildModuleInfo();
      }
      function buildModuleInfo() {
        var mods = availableModules();
        var box = el('div', 'eng-modules');
        box.appendChild(sectionTitle('引擎模組偵測'));
        var names = {
          math: '數學', render: '渲染', physics: '物理', particles: '粒子',
          anim: '動畫', input: '輸入', audio: '音訊', ai: 'AI', core: '核心', ui: 'UI'
        };
        Object.keys(names).forEach(function (key) {
          var chip = el('span', 'eng-chip' + (mods[key] ? ' eng-chip-on' : ''),
            (mods[key] ? '● ' : '○ ') + names[key]);
          chip.title = 'KOS.engine.' + key + (mods[key] ? ' 已載入' : ' 未載入（使用內建備援）');
          box.appendChild(chip);
        });
        box.appendChild(el('p', 'eng-note', '未載入的模組會自動改用展示內建的備援實作，不會當機。'));
        side.appendChild(box);
      }
      function buildPhysicsControls() {
        var kindRow = el('div', 'eng-btn-row');
        var ballBtn = button('⚪ 球', '', function () { physics.spawnKind = 'ball'; refreshKind(); });
        var boxBtn = button('🟦 箱子', '', function () { physics.spawnKind = 'box'; refreshKind(); });
        var mixedBtn = button('🎲 隨機', '', function () { physics.spawnKind = 'mixed'; refreshKind(); });
        function refreshKind() {
          ballBtn.classList.toggle('eng-active', physics.spawnKind === 'ball');
          boxBtn.classList.toggle('eng-active', physics.spawnKind === 'box');
          mixedBtn.classList.toggle('eng-active', physics.spawnKind === 'mixed');
        }
        refreshKind();
        kindRow.appendChild(ballBtn);
        kindRow.appendChild(boxBtn);
        kindRow.appendChild(mixedBtn);
        side.appendChild(sectionTitle('生成類型'));
        side.appendChild(kindRow);
        side.appendChild(sliderRow('重力', -600, 1800, 30, physics.world.gravity,
          function (v) { return Math.round(v) + ' px/s²'; },
          function (v) {
            physics.world.gravity = v;
            physics.world.bodies.forEach(function (b) { b.sleeping = false; b.restTime = 0; });
          }));
        side.appendChild(sliderRow('彈性（恢復係數）', 0, 0.98, 0.02, physics.restitution,
          function (v) { return v.toFixed(2); },
          function (v) {
            physics.restitution = v;
            physics.world.bodies.forEach(function (b) {
              if (b.kind === 'ball') b.restitution = v;
            });
          }));
        var actions = el('div', 'eng-btn-grid');
        actions.appendChild(button('💥 爆炸', 'eng-btn-danger', function () {
          var n = physics.world.explode(state.width / 2, state.height - 60, 680, 320);
          particles.system.burst(state.width / 2, state.height - 60, 'explosion');
          state.extraInfo = '爆炸影響了 ' + n + ' 個物體';
        }));
        actions.appendChild(button('🌧 物體雨', '', function () {
          for (var i = 0; i < 24; i++) spawnBody(rand(30, state.width - 30), rand(-160, -20), rand(-60, 60), rand(0, 80));
        }));
        actions.appendChild(button('🗼 疊塔', '', function () {
          var baseX = state.width / 2;
          for (var row = 0; row < 6; row++) {
            for (var col = 0; col <= row; col++) {
              physics.world.addBox(baseX + (col - row / 2) * 40,
                state.height - 21 - (5 - row) * 40, 38, 38, {});
            }
          }
        }));
        actions.appendChild(button('↩ 重置場景', '', seedPhysics));
        side.appendChild(sectionTitle('動作'));
        side.appendChild(actions);
        side.appendChild(el('p', 'eng-note', '拖曳後放開可以拋擲物體，箭頭顯示初速度。物體靜止後會自動睡眠省效能。'));
      }
      function spawnBody(x, y, vx, vy) {
        var kind = physics.spawnKind === 'mixed'
          ? (Math.random() < 0.6 ? 'ball' : 'box') : physics.spawnKind;
        if (kind === 'ball') {
          return physics.world.addBall(x, y, rand(10, 26), {
            vx: vx, vy: vy, restitution: physics.restitution
          });
        }
        var size = rand(24, 48);
        return physics.world.addBox(x, y, size, size * rand(0.7, 1.2), { vx: vx, vy: vy });
      }
      function buildParticleControls() {
        side.appendChild(sectionTitle('粒子預設'));
        var grid = el('div', 'eng-btn-grid');
        var presetButtons = {};
        Object.keys(PARTICLE_PRESETS).forEach(function (key) {
          var b = button(PARTICLE_PRESETS[key].label, '', function () {
            particles.preset = key;
            Object.keys(presetButtons).forEach(function (k) {
              presetButtons[k].classList.toggle('eng-active', k === key);
            });
            particles.system.burst(state.width / 2, state.height * 0.45, key);
          });
          b.classList.toggle('eng-active', key === particles.preset);
          presetButtons[key] = b;
          grid.appendChild(b);
        });
        side.appendChild(grid);
        side.appendChild(toggleRow('自動發射器（畫面中央）', particles.auto, function (v) {
          particles.auto = v;
          particles.system.clearEmitters();
          if (v) {
            particles.emitter = particles.system.addEmitter({
              x: state.width / 2, y: state.height * 0.72,
              preset: particles.preset, rate: 240
            });
          }
        }));
        side.appendChild(toggleRow('拖曳連續噴灑', particles.continuous, function (v) {
          particles.continuous = v;
        }));
        var actions = el('div', 'eng-btn-grid');
        actions.appendChild(button('🎆 煙火秀', 'eng-btn-primary', function () {
          for (var i = 0; i < 6; i++) {
            (function (delay) {
              setTimeout(function () {
                if (!state.closed) {
                  particles.system.burst(rand(80, state.width - 80),
                    rand(70, state.height * 0.5), 'fireworks');
                }
              }, delay);
            })(i * 260);
          }
        }));
        actions.appendChild(button('🧹 清除粒子', '', function () { particles.system.clear(); }));
        side.appendChild(sectionTitle('動作'));
        side.appendChild(actions);
        side.appendChild(el('p', 'eng-note', '加色混合（lighter）讓火焰、煙火與星塵發光；煙霧與落葉使用一般混合。'));
      }
      function buildLightingControls() {
        side.appendChild(sliderRow('黑暗程度', 0.3, 0.97, 0.01, lighting.darkness,
          function (v) { return Math.round(v * 100) + '%'; },
          function (v) { lighting.darkness = v; }));
        side.appendChild(sliderRow('巡遊光源數量', 0, 6, 1, lighting.lightCount,
          function (v) { return Math.round(v) + ' 盞'; },
          function (v) { lighting.lightCount = Math.round(v); seedLighting(); }));
        side.appendChild(toggleRow('滑鼠手電筒', lighting.flashlight, function (v) {
          lighting.flashlight = v;
        }));
        var actions = el('div', 'eng-btn-grid');
        actions.appendChild(button('🌅 天亮', '', function () { lighting.darkness = 0.25; buildControls(); }));
        actions.appendChild(button('🌃 深夜', '', function () { lighting.darkness = 0.94; buildControls(); }));
        side.appendChild(sectionTitle('氛圍'));
        side.appendChild(actions);
        side.appendChild(el('p', 'eng-note', '光照以徑向漸層 + destination-out 挖洞合成；手電筒帶有方向性光錐。'));
      }
      function buildPathControls() {
        side.appendChild(sliderRow('牆壁密度', 0.05, 0.38, 0.01, pathMode.wallRatio,
          function (v) { return Math.round(v * 100) + '%'; },
          function (v) { pathMode.wallRatio = v; }));
        side.appendChild(sliderRow('角色速度', 60, 420, 10, pathMode.agent.speed,
          function (v) { return Math.round(v) + ' px/s'; },
          function (v) { pathMode.agent.speed = v; }));
        side.appendChild(toggleRow('允許斜向移動', pathMode.diagonal, function (v) {
          pathMode.diagonal = v;
          computePath();
        }));
        side.appendChild(toggleRow('顯示 A* 探索範圍', pathMode.showVisited, function (v) {
          pathMode.showVisited = v;
        }));
        var actions = el('div', 'eng-btn-grid');
        actions.appendChild(button('🎲 重新產生地圖', 'eng-btn-primary', seedPath));
        actions.appendChild(button('🎯 隨機目標', '', function () {
          for (var tries = 0; tries < 80; tries++) {
            var gx = randInt(1, pathMode.cols - 2);
            var gy = randInt(1, pathMode.rows - 2);
            if (!gridBlocked(pathMode.grid, gx, gy)) {
              pathMode.goal = { x: gx, y: gy };
              pathMode.start = {
                x: clamp(Math.floor(pathMode.agent.x / pathMode.cell), 0, pathMode.cols - 1),
                y: clamp(Math.floor(pathMode.agent.y / pathMode.cell), 0, pathMode.rows - 1)
              };
              computePath();
              break;
            }
          }
        }));
        side.appendChild(sectionTitle('動作'));
        side.appendChild(actions);
        side.appendChild(el('p', 'eng-note', '點擊設定目標；Shift+點擊切換牆壁並即時重新尋路。斜向移動禁止穿牆角。'));
      }
      function buildBoidControls() {
        side.appendChild(sliderRow('鳥群數量', 0, 260, 5, boids.flock.boids.length,
          function (v) { return Math.round(v) + ' 隻'; },
          function (v) { boids.flock.setCount(Math.round(v)); }));
        side.appendChild(sliderRow('分離權重', 0, 3, 0.05, boids.flock.weights.separation,
          function (v) { return v.toFixed(2); },
          function (v) { boids.flock.weights.separation = v; }));
        side.appendChild(sliderRow('對齊權重', 0, 2.5, 0.05, boids.flock.weights.alignment,
          function (v) { return v.toFixed(2); },
          function (v) { boids.flock.weights.alignment = v; }));
        side.appendChild(sliderRow('凝聚權重', 0, 2.5, 0.05, boids.flock.weights.cohesion,
          function (v) { return v.toFixed(2); },
          function (v) { boids.flock.weights.cohesion = v; }));
        side.appendChild(sliderRow('感知半徑', 26, 130, 2, boids.flock.perception,
          function (v) { return Math.round(v) + ' px'; },
          function (v) { boids.flock.perception = v; }));
        side.appendChild(toggleRow('跟隨滑鼠', boids.followMouse, function (v) {
          boids.followMouse = v;
          if (!v) boids.flock.target = null;
        }));
        side.appendChild(toggleRow('顯示軌跡', boids.showTrails, function (v) {
          boids.showTrails = v;
        }));
        var actions = el('div', 'eng-btn-grid');
        actions.appendChild(button('💨 驚散鳥群', 'eng-btn-danger', function () {
          var n = boids.flock.scatter(state.width / 2, state.height / 2, 9999, 420);
          state.extraInfo = '驚散了 ' + n + ' 隻鳥';
        }));
        actions.appendChild(button('↩ 重置鳥群', '', function () {
          boids.flock.setCount(0);
          boids.flock.spawn(90);
          buildControls();
        }));
        side.appendChild(sectionTitle('動作'));
        side.appendChild(actions);
        side.appendChild(el('p', 'eng-note', '灰色圓圈是障礙物，鳥群會自動繞開。點擊畫布可在該處驚散鳥群。'));
      }
      function buildAnimControls() {
        side.appendChild(sectionTitle('動作模式'));
        var grid = el('div', 'eng-btn-grid');
        var animButtons = {};
        ANIM_MODES.forEach(function (m) {
          var b = button(m.label, '', function () {
            anim.mode = m.id;
            Object.keys(animButtons).forEach(function (k) {
              animButtons[k].classList.toggle('eng-active', k === m.id);
            });
          });
          b.classList.toggle('eng-active', m.id === anim.mode);
          animButtons[m.id] = b;
          grid.appendChild(b);
        });
        side.appendChild(grid);
        side.appendChild(sliderRow('播放速度', 0.1, 2.6, 0.05, anim.speed,
          function (v) { return v.toFixed(2) + '×'; },
          function (v) { anim.speed = v; }));
        side.appendChild(sliderRow('角色大小', 0.55, 1.9, 0.05, anim.scale,
          function (v) { return v.toFixed(2) + '×'; },
          function (v) { anim.scale = v; }));
        side.appendChild(toggleRow('派對模式（多位舞者）', anim.party, function (v) {
          anim.party = v;
          if (v) anim.mode = 'dance';
          buildControls();
        }));
        side.appendChild(sectionTitle('配色'));
        var colorRow = el('div', 'eng-btn-row');
        [['#4361ee', '#f5b942'], ['#06d6a0', '#ef476f'], ['#b388ff', '#ffd166'], ['#ff8c42', '#2b2d5c']]
          .forEach(function (pair) {
            var b = button('●', 'eng-swatch', function () {
              anim.colors = { body: pair[0], hat: pair[1] };
            });
            b.style.color = pair[0];
            b.title = '換裝';
            colorRow.appendChild(b);
          });
        side.appendChild(colorRow);
        side.appendChild(el('p', 'eng-note', '姿勢（手臂、膝蓋、彈跳、擠壓）全部由 characterPose() 即時計算，沒有任何圖片素材。'));
      }

      function setMode(modeId) {
        state.mode = modeId;
        MODES.forEach(function (m) {
          modeButtons[m.id].classList.toggle('eng-active', m.id === modeId);
        });
        var mode = MODES.filter(function (m) { return m.id === modeId; })[0];
        hintBar.textContent = mode.icon + ' ' + mode.hint;
        state.extraInfo = '';
        if (modeId === 'path' && !pathMode.grid) seedPath();
        if (modeId === 'lighting' && !lighting.lights.length) seedLighting();
        buildControls();
        canvas.focus();
      }

      /* ---------- sizing ---------- */
      function resize() {
        var rect = stageWrap.getBoundingClientRect();
        var w = Math.max(320, Math.floor(rect.width));
        var h = Math.max(260, Math.floor(rect.height - 34));
        var dpr = Math.min(2, window.devicePixelRatio || 1);
        canvas.width = Math.floor(w * dpr);
        canvas.height = Math.floor(h * dpr);
        canvas.style.width = w + 'px';
        canvas.style.height = h + 'px';
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        var changed = w !== state.width || h !== state.height;
        state.width = w;
        state.height = h;
        physics.world.resize(w, h);
        boids.flock.resize(w, h);
        if (changed && state.mode === 'path') {
          pathMode.cell = Math.max(14, Math.floor(Math.min(w / pathMode.cols, h / pathMode.rows)));
          if (pathMode.result) pathMode.agent.setPath(pathMode.result.path, pathMode.cell);
        }
        if (changed && state.mode === 'lighting') seedLighting();
        if (particles.emitter) {
          particles.emitter.x = w / 2;
          particles.emitter.y = h * 0.72;
        }
      }
      var resizeObserver = null;
      if (typeof ResizeObserver !== 'undefined') {
        resizeObserver = new ResizeObserver(function () { resize(); });
        resizeObserver.observe(stageWrap);
        disposers.push(function () { resizeObserver.disconnect(); });
      }
      on(window, 'resize', resize);
      if (win.onResize) win.onResize(function () { resize(); });

      /* ---------- pointer input ---------- */
      function pointerPos(ev) {
        var rect = canvas.getBoundingClientRect();
        return { x: ev.clientX - rect.left, y: ev.clientY - rect.top };
      }
      on(canvas, 'pointermove', function (ev) {
        var p = pointerPos(ev);
        state.mouse.x = p.x;
        state.mouse.y = p.y;
        state.mouse.inside = true;
        if (state.mode === 'physics' && physics.dragStart) {
          physics.dragCurrent = p;
        }
        if (state.mode === 'particles' && state.mouse.down && particles.continuous) {
          particles.system.burst(p.x, p.y, particles.preset, {
            count: Math.max(4, Math.floor((PARTICLE_PRESETS[particles.preset].count || 40) / 6))
          });
        }
        if (state.mode === 'boids' && boids.followMouse) {
          boids.flock.target = { x: p.x, y: p.y };
        }
      });
      on(canvas, 'pointerdown', function (ev) {
        canvas.focus();
        var p = pointerPos(ev);
        state.mouse.x = p.x;
        state.mouse.y = p.y;
        state.mouse.down = true;
        if (canvas.setPointerCapture) {
          try { canvas.setPointerCapture(ev.pointerId); } catch (err) { /* ignore */ }
        }
        if (state.mode === 'physics') {
          physics.dragStart = p;
          physics.dragCurrent = p;
        } else if (state.mode === 'particles') {
          particles.system.burst(p.x, p.y, particles.preset);
        } else if (state.mode === 'path') {
          handlePathClick(p, ev.shiftKey);
        } else if (state.mode === 'boids') {
          var n = boids.flock.scatter(p.x, p.y, 170, 380);
          particles.system.burst(p.x, p.y, 'magic', { count: 26 });
          state.extraInfo = '驚散了附近 ' + n + ' 隻鳥';
        } else if (state.mode === 'lighting') {
          particles.system.burst(p.x, p.y, 'magic', { count: 34 });
        } else if (state.mode === 'anim') {
          particles.system.burst(p.x, p.y, 'confetti', { count: 42 });
        }
      });
      on(canvas, 'pointerup', function (ev) {
        var p = pointerPos(ev);
        state.mouse.down = false;
        if (state.mode === 'physics' && physics.dragStart) {
          var vx = (p.x - physics.dragStart.x) * 4.2;
          var vy = (p.y - physics.dragStart.y) * 4.2;
          spawnBody(physics.dragStart.x, physics.dragStart.y, clamp(vx, -720, 720), clamp(vy, -720, 720));
          physics.dragStart = null;
          physics.dragCurrent = null;
        }
      });
      on(canvas, 'pointerleave', function () {
        state.mouse.inside = false;
        state.mouse.down = false;
        physics.dragStart = null;
      });
      function handlePathClick(p, toggleWall) {
        if (!pathMode.grid) return;
        var cx = Math.floor((p.x - (pathMode.offsetX || 0)) / pathMode.cell);
        var cy = Math.floor((p.y - (pathMode.offsetY || 0)) / pathMode.cell);
        if (cx < 0 || cy < 0 || cx >= pathMode.cols || cy >= pathMode.rows) return;
        if (toggleWall) {
          var idx = cy * pathMode.cols + cx;
          pathMode.grid.blocked[idx] = pathMode.grid.blocked[idx] ? 0 : 1;
          pathMode.start = {
            x: clamp(Math.floor(pathMode.agent.x / pathMode.cell), 0, pathMode.cols - 1),
            y: clamp(Math.floor(pathMode.agent.y / pathMode.cell), 0, pathMode.rows - 1)
          };
          pathMode.grid.blocked[pathMode.start.y * pathMode.cols + pathMode.start.x] = 0;
          computePath();
          return;
        }
        if (gridBlocked(pathMode.grid, cx, cy)) {
          state.extraInfo = '那裡是牆壁，換個目標吧。';
          return;
        }
        pathMode.goal = { x: cx, y: cy };
        pathMode.start = {
          x: clamp(Math.floor(pathMode.agent.x / pathMode.cell), 0, pathMode.cols - 1),
          y: clamp(Math.floor(pathMode.agent.y / pathMode.cell), 0, pathMode.rows - 1)
        };
        pathMode.grid.blocked[pathMode.start.y * pathMode.cols + pathMode.start.x] = 0;
        computePath();
      }
      on(canvas, 'keydown', function (ev) {
        var idx = parseInt(ev.key, 10) - 1;
        if (idx >= 0 && idx < MODES.length) { setMode(MODES[idx].id); ev.preventDefault(); }
        else if (ev.key === ' ') { setPaused(!state.paused); ev.preventDefault(); }
        else if (ev.key === 'c' || ev.key === 'C') clearCurrent();
        else if (ev.key === 'x' || ev.key === 'X') {
          if (state.mode === 'physics') {
            physics.world.explode(state.mouse.x, state.mouse.y, 680, 300);
            particles.system.burst(state.mouse.x, state.mouse.y, 'explosion');
          }
        }
      });

      /* ---------- update ---------- */
      function update(dt) {
        state.time += dt;
        if (state.mode === 'physics') {
          /* prefer engine-physics world stepping if it ever matches our
             shape; otherwise the fallback world above is authoritative. */
          var phys = engineModule('physics');
          var stepped = false;
          if (phys && typeof phys.stepWorld === 'function' && physics.externalWorld) {
            stepped = tryCall(phys.stepWorld, phys, [physics.externalWorld, dt]) !== null;
          }
          if (!stepped) physics.world.step(dt);
          particles.system.update(dt, { width: state.width, height: state.height });
          state.entityCount = physics.world.count();
          if (!state.extraInfo || state.time % 1 < dt) {
            state.extraInfo = '動能 ' + Math.round(physics.world.kineticEnergy() / 1000) + ' kJ（示意）';
          }
        } else if (state.mode === 'particles') {
          if (particles.auto && particles.emitter) {
            particles.emitter.preset = particles.preset;
          }
          particles.system.update(dt, { width: state.width, height: state.height });
          state.entityCount = particles.system.count();
          state.extraInfo = '預設：' + PARTICLE_PRESETS[particles.preset].label;
        } else if (state.mode === 'lighting') {
          lighting.lights.forEach(function (light) { light.update(state.time); });
          particles.system.update(dt, { width: state.width, height: state.height });
          state.entityCount = lighting.lights.length + (lighting.flashlight ? 1 : 0);
          state.extraInfo = '光源 ' + state.entityCount + ' 盞 · 黑暗 ' +
            Math.round(lighting.darkness * 100) + '%';
        } else if (state.mode === 'path') {
          pathMode.agent.update(dt);
          if (pathMode.result && pathMode.visitedShown < pathMode.result.visited.length) {
            pathMode.visitedShown = Math.min(pathMode.result.visited.length,
              pathMode.visitedShown + Math.ceil(dt * 420));
          }
          state.entityCount = pathMode.result ? pathMode.result.path.length : 0;
          if (pathMode.agent.arrived && pathMode.result) {
            state.extraInfo = '已抵達目標 🎉 點擊其他位置繼續探索。';
          }
        } else if (state.mode === 'boids') {
          if (boids.followMouse && state.mouse.inside) {
            boids.flock.target = { x: state.mouse.x, y: state.mouse.y };
          }
          boids.flock.update(dt);
          particles.system.update(dt, { width: state.width, height: state.height });
          state.entityCount = boids.flock.boids.length;
          state.extraInfo = '平均速度 ' + Math.round(boids.flock.averageSpeed()) + ' px/s';
        } else if (state.mode === 'anim') {
          if (anim.mode === 'walk' || anim.mode === 'run') {
            anim.scrollX += dt * (anim.mode === 'run' ? 260 : 130) * anim.speed;
          }
          particles.system.update(dt, { width: state.width, height: state.height });
          state.entityCount = anim.party ? 5 : 1;
          var modeLabel = ANIM_MODES.filter(function (m) { return m.id === anim.mode; })[0];
          state.extraInfo = '目前動作：' + (modeLabel ? modeLabel.label : anim.mode) +
            ' · ' + anim.speed.toFixed(2) + '×';
        }
      }

      /* ---------- draw helpers ---------- */
      function drawBackdrop(top, bottom) {
        var grad = ctx.createLinearGradient(0, 0, 0, state.height);
        grad.addColorStop(0, top);
        grad.addColorStop(1, bottom);
        ctx.fillStyle = grad;
        ctx.fillRect(0, 0, state.width, state.height);
      }
      function drawGridLines(step, color) {
        ctx.save();
        ctx.strokeStyle = color;
        ctx.lineWidth = 1;
        ctx.beginPath();
        for (var x = step; x < state.width; x += step) {
          ctx.moveTo(x, 0); ctx.lineTo(x, state.height);
        }
        for (var y = step; y < state.height; y += step) {
          ctx.moveTo(0, y); ctx.lineTo(state.width, y);
        }
        ctx.stroke();
        ctx.restore();
      }
      function drawGround(y, color) {
        ctx.fillStyle = color;
        ctx.fillRect(0, y, state.width, state.height - y);
        ctx.fillStyle = 'rgba(255,255,255,0.14)';
        ctx.fillRect(0, y, state.width, 2);
      }

      function drawPhysics() {
        drawBackdrop('#141b30', '#0b0f1e');
        drawGridLines(44, 'rgba(255,255,255,0.045)');
        drawGround(state.height - 2, 'rgba(245,185,66,0.5)');
        physics.world.bodies.forEach(function (b) {
          ctx.save();
          ctx.translate(b.x, b.y);
          if (b.kind === 'ball') {
            var grad = ctx.createRadialGradient(-b.r * 0.35, -b.r * 0.4, b.r * 0.15, 0, 0, b.r);
            grad.addColorStop(0, '#ffffff');
            grad.addColorStop(0.35, b.color);
            grad.addColorStop(1, shade(b.color, -42));
            ctx.fillStyle = grad;
            ctx.beginPath();
            ctx.arc(0, 0, b.r, 0, Math.PI * 2);
            ctx.fill();
            ctx.rotate(b.angle);
            ctx.strokeStyle = 'rgba(0,0,0,0.3)';
            ctx.lineWidth = 2;
            ctx.beginPath();
            ctx.moveTo(-b.r, 0); ctx.lineTo(b.r, 0);
            ctx.moveTo(0, -b.r); ctx.lineTo(0, b.r);
            ctx.stroke();
          } else {
            ctx.fillStyle = b.color;
            roundRect(-b.w / 2, -b.h / 2, b.w, b.h, 5);
            ctx.fill();
            ctx.strokeStyle = 'rgba(0,0,0,0.35)';
            ctx.lineWidth = 2;
            ctx.stroke();
            ctx.strokeStyle = 'rgba(255,255,255,0.28)';
            ctx.beginPath();
            ctx.moveTo(-b.w / 2 + 4, -b.h / 2 + 4);
            ctx.lineTo(b.w / 2 - 4, b.h / 2 - 4);
            ctx.moveTo(b.w / 2 - 4, -b.h / 2 + 4);
            ctx.lineTo(-b.w / 2 + 4, b.h / 2 - 4);
            ctx.stroke();
          }
          ctx.restore();
        });
        particles.system.draw(ctx);
        if (physics.dragStart && physics.dragCurrent) {
          var dx = physics.dragCurrent.x - physics.dragStart.x;
          var dy = physics.dragCurrent.y - physics.dragStart.y;
          ctx.save();
          ctx.strokeStyle = '#ffd166';
          ctx.fillStyle = '#ffd166';
          ctx.lineWidth = 2.5;
          ctx.setLineDash([6, 5]);
          ctx.beginPath();
          ctx.moveTo(physics.dragStart.x, physics.dragStart.y);
          ctx.lineTo(physics.dragStart.x + dx, physics.dragStart.y + dy);
          ctx.stroke();
          ctx.setLineDash([]);
          var angle = Math.atan2(dy, dx);
          ctx.beginPath();
          ctx.moveTo(physics.dragStart.x + dx, physics.dragStart.y + dy);
          ctx.lineTo(physics.dragStart.x + dx - Math.cos(angle - 0.42) * 14,
            physics.dragStart.y + dy - Math.sin(angle - 0.42) * 14);
          ctx.lineTo(physics.dragStart.x + dx - Math.cos(angle + 0.42) * 14,
            physics.dragStart.y + dy - Math.sin(angle + 0.42) * 14);
          ctx.closePath();
          ctx.fill();
          ctx.beginPath();
          ctx.arc(physics.dragStart.x, physics.dragStart.y, 13, 0, Math.PI * 2);
          ctx.globalAlpha = 0.55;
          ctx.fill();
          ctx.restore();
        }
      }
      function shade(hex, amount) {
        var m = /^#?([0-9a-f]{6})$/i.exec(hex || '');
        if (!m) return hex;
        var n = parseInt(m[1], 16);
        var r = clamp((n >> 16) + amount, 0, 255);
        var g = clamp(((n >> 8) & 0xff) + amount, 0, 255);
        var b = clamp((n & 0xff) + amount, 0, 255);
        return 'rgb(' + r + ',' + g + ',' + b + ')';
      }
      function roundRect(x, y, w, h, r) {
        r = Math.min(r, w / 2, h / 2);
        ctx.beginPath();
        ctx.moveTo(x + r, y);
        ctx.arcTo(x + w, y, x + w, y + h, r);
        ctx.arcTo(x + w, y + h, x, y + h, r);
        ctx.arcTo(x, y + h, x, y, r);
        ctx.arcTo(x, y, x + r, y, r);
        ctx.closePath();
      }

      function drawParticles() {
        drawBackdrop('#101426', '#070a16');
        drawGridLines(56, 'rgba(255,255,255,0.035)');
        if (particles.preset === 'snow' || particles.preset === 'leaves') {
          drawGround(state.height - 26, 'rgba(255,255,255,0.10)');
        }
        if (particles.auto) {
          ctx.save();
          ctx.fillStyle = '#39415a';
          ctx.beginPath();
          ctx.moveTo(state.width / 2 - 22, state.height * 0.72 + 26);
          ctx.lineTo(state.width / 2 + 22, state.height * 0.72 + 26);
          ctx.lineTo(state.width / 2 + 9, state.height * 0.72 - 4);
          ctx.lineTo(state.width / 2 - 9, state.height * 0.72 - 4);
          ctx.closePath();
          ctx.fill();
          ctx.restore();
        }
        particles.system.draw(ctx);
        if (state.mouse.inside) {
          ctx.save();
          ctx.strokeStyle = 'rgba(255,209,102,0.65)';
          ctx.lineWidth = 1.6;
          ctx.beginPath();
          ctx.arc(state.mouse.x, state.mouse.y, 12 + Math.sin(state.time * 6) * 2.5, 0, Math.PI * 2);
          ctx.stroke();
          ctx.restore();
        }
      }

      function drawLighting() {
        var w = state.width, h = state.height;
        /* sky + stars + moon */
        drawBackdrop('#16213e', '#0a1020');
        lighting.stars.forEach(function (star) {
          ctx.save();
          ctx.globalAlpha = 0.45 + 0.55 * Math.abs(Math.sin(state.time * 1.6 + star.tw));
          ctx.fillStyle = '#ffffff';
          ctx.beginPath();
          ctx.arc(star.x * w, star.y * h, star.r, 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();
        });
        ctx.save();
        ctx.fillStyle = '#f4f1de';
        ctx.beginPath();
        ctx.arc(w - 76, 66, 27, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#16213e';
        ctx.beginPath();
        ctx.arc(w - 62, 58, 23, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
        /* distant hills + ground */
        ctx.fillStyle = '#1d3557';
        ctx.beginPath();
        ctx.moveTo(0, h * 0.72);
        for (var x = 0; x <= w; x += 40) {
          ctx.lineTo(x, h * 0.72 - Math.sin(x * 0.008 + 1.3) * 34 - 18);
        }
        ctx.lineTo(w, h);
        ctx.lineTo(0, h);
        ctx.closePath();
        ctx.fill();
        drawGround(h * 0.78, '#14301f');
        LIGHT_SCENE_PROPS.forEach(function (prop) { drawLightProp(ctx, prop, w, h); });
        particles.system.draw(ctx);

        /* darkness overlay with light holes */
        var overlay = drawLighting._overlay;
        if (!overlay && typeof document !== 'undefined') {
          overlay = document.createElement('canvas');
          drawLighting._overlay = overlay;
        }
        if (overlay) {
          if (overlay.width !== canvas.width || overlay.height !== canvas.height) {
            overlay.width = canvas.width;
            overlay.height = canvas.height;
          }
          var octx = overlay.getContext('2d');
          var dpr = Math.min(2, window.devicePixelRatio || 1);
          octx.setTransform(dpr, 0, 0, dpr, 0, 0);
          octx.clearRect(0, 0, w, h);
          octx.globalCompositeOperation = 'source-over';
          octx.fillStyle = 'rgba(3,5,14,' + lighting.darkness.toFixed(3) + ')';
          octx.fillRect(0, 0, w, h);
          octx.globalCompositeOperation = 'destination-out';
          lighting.lights.forEach(function (light) {
            punchLight(octx, light.x, light.y, light.radius * num(light.flicker, 1), 0.92);
          });
          /* lamp prop glow */
          punchLight(octx, 0.52 * w, 0.7 * h - 84, 120, 0.8);
          punchLight(octx, w - 76, 66, 150, 0.5);
          if (lighting.flashlight && state.mouse.inside) {
            punchLight(octx, state.mouse.x, state.mouse.y, 185, 0.96);
            /* directional cone toward bottom-right of cursor */
            var cone = octx.createRadialGradient(
              state.mouse.x, state.mouse.y, 10, state.mouse.x, state.mouse.y, 300);
            cone.addColorStop(0, 'rgba(0,0,0,0.55)');
            cone.addColorStop(1, 'rgba(0,0,0,0)');
            octx.fillStyle = cone;
            octx.beginPath();
            octx.moveTo(state.mouse.x, state.mouse.y);
            octx.arc(state.mouse.x, state.mouse.y, 300, -0.42, 0.42);
            octx.closePath();
            octx.fill();
          }
          ctx.save();
          ctx.setTransform(1, 0, 0, 1, 0, 0);
          ctx.drawImage(overlay, 0, 0);
          ctx.restore();
          /* coloured glow tint on top */
          ctx.save();
          ctx.globalCompositeOperation = 'lighter';
          lighting.lights.forEach(function (light) {
            var grad = ctx.createRadialGradient(light.x, light.y, 0, light.x, light.y, light.radius);
            grad.addColorStop(0, hexToRgba(light.color, 0.34));
            grad.addColorStop(1, hexToRgba(light.color, 0));
            ctx.fillStyle = grad;
            ctx.beginPath();
            ctx.arc(light.x, light.y, light.radius, 0, Math.PI * 2);
            ctx.fill();
            ctx.fillStyle = '#ffffff';
            ctx.beginPath();
            ctx.arc(light.x, light.y, 4.5, 0, Math.PI * 2);
            ctx.fill();
          });
          if (lighting.flashlight && state.mouse.inside) {
            var fg = ctx.createRadialGradient(state.mouse.x, state.mouse.y, 0,
              state.mouse.x, state.mouse.y, 185);
            fg.addColorStop(0, 'rgba(255,240,200,0.30)');
            fg.addColorStop(1, 'rgba(255,240,200,0)');
            ctx.fillStyle = fg;
            ctx.beginPath();
            ctx.arc(state.mouse.x, state.mouse.y, 185, 0, Math.PI * 2);
            ctx.fill();
          }
          ctx.restore();
        }
      }
      function punchLight(octx, x, y, radius, strength) {
        var grad = octx.createRadialGradient(x, y, 0, x, y, radius);
        grad.addColorStop(0, 'rgba(0,0,0,' + strength + ')');
        grad.addColorStop(0.55, 'rgba(0,0,0,' + (strength * 0.55) + ')');
        grad.addColorStop(1, 'rgba(0,0,0,0)');
        octx.fillStyle = grad;
        octx.beginPath();
        octx.arc(x, y, radius, 0, Math.PI * 2);
        octx.fill();
      }
      function hexToRgba(hex, alpha) {
        var m = /^#?([0-9a-f]{6})$/i.exec(hex || '');
        if (!m) return 'rgba(255,209,102,' + alpha + ')';
        var n = parseInt(m[1], 16);
        return 'rgba(' + (n >> 16) + ',' + ((n >> 8) & 0xff) + ',' + (n & 0xff) + ',' + alpha + ')';
      }

      function drawPath() {
        drawBackdrop('#10182c', '#0a0f1e');
        if (!pathMode.grid) return;
        var cell = pathMode.cell;
        var grid = pathMode.grid;
        var offsetX = (state.width - grid.cols * cell) / 2;
        var offsetY = (state.height - grid.rows * cell) / 2;
        pathMode.offsetX = offsetX;
        pathMode.offsetY = offsetY;
        var visitedSet = {};
        if (pathMode.result && pathMode.showVisited) {
          for (var v = 0; v < pathMode.visitedShown && v < pathMode.result.visited.length; v++) {
            var vc = pathMode.result.visited[v];
            visitedSet[vc.y * grid.cols + vc.x] = true;
          }
        }
        for (var y = 0; y < grid.rows; y++) {
          for (var x = 0; x < grid.cols; x++) {
            var px = offsetX + x * cell;
            var py = offsetY + y * cell;
            if (gridBlocked(grid, x, y)) {
              ctx.fillStyle = '#33415e';
              ctx.fillRect(px + 1, py + 1, cell - 2, cell - 2);
              ctx.fillStyle = 'rgba(255,255,255,0.10)';
              ctx.fillRect(px + 1, py + 1, cell - 2, 3);
            } else if (visitedSet[y * grid.cols + x]) {
              ctx.fillStyle = 'rgba(76,201,240,0.20)';
              ctx.fillRect(px + 1, py + 1, cell - 2, cell - 2);
            } else {
              ctx.fillStyle = (x + y) % 2 ? 'rgba(255,255,255,0.028)' : 'rgba(255,255,255,0.012)';
              ctx.fillRect(px + 1, py + 1, cell - 2, cell - 2);
            }
          }
        }
        /* path line */
        if (pathMode.result && pathMode.result.path.length > 1) {
          ctx.save();
          ctx.strokeStyle = '#f5b942';
          ctx.lineWidth = Math.max(3, cell * 0.18);
          ctx.lineCap = 'round';
          ctx.lineJoin = 'round';
          ctx.setLineDash([cell * 0.55, cell * 0.34]);
          ctx.lineDashOffset = -state.time * 46;
          ctx.beginPath();
          pathMode.result.path.forEach(function (c, i) {
            var cx = offsetX + (c.x + 0.5) * cell;
            var cy = offsetY + (c.y + 0.5) * cell;
            if (i === 0) ctx.moveTo(cx, cy);
            else ctx.lineTo(cx, cy);
          });
          ctx.stroke();
          ctx.restore();
        }
        /* goal flag */
        var gx = offsetX + (pathMode.goal.x + 0.5) * cell;
        var gy = offsetY + (pathMode.goal.y + 0.5) * cell;
        ctx.save();
        ctx.strokeStyle = '#e8ecf5';
        ctx.lineWidth = 2.4;
        ctx.beginPath();
        ctx.moveTo(gx, gy + cell * 0.34);
        ctx.lineTo(gx, gy - cell * 0.42);
        ctx.stroke();
        ctx.fillStyle = '#ef476f';
        var wave = Math.sin(state.time * 7) * 2;
        ctx.beginPath();
        ctx.moveTo(gx, gy - cell * 0.42);
        ctx.lineTo(gx + cell * 0.52, gy - cell * 0.3 + wave);
        ctx.lineTo(gx, gy - cell * 0.14);
        ctx.closePath();
        ctx.fill();
        ctx.restore();
        /* agent trail + body (agent coords are cell-space; add offset) */
        var agent = pathMode.agent;
        ctx.save();
        ctx.strokeStyle = 'rgba(6,214,160,0.45)';
        ctx.lineWidth = 3;
        ctx.beginPath();
        agent.trail.forEach(function (p, i) {
          if (i === 0) ctx.moveTo(offsetX + p.x, offsetY + p.y);
          else ctx.lineTo(offsetX + p.x, offsetY + p.y);
        });
        ctx.stroke();
        ctx.restore();
        var ax = offsetX + agent.x;
        var ay = offsetY + agent.y;
        var bob = agent.arrived ? Math.sin(state.time * 4) * 1.6 : Math.abs(Math.sin(state.time * 13)) * 3;
        ctx.save();
        ctx.fillStyle = 'rgba(0,0,0,0.35)';
        ctx.beginPath();
        ctx.ellipse(ax, ay + cell * 0.36, cell * 0.34, cell * 0.12, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#06d6a0';
        ctx.beginPath();
        ctx.arc(ax, ay - bob, cell * 0.36, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#ffffff';
        var eyeDx = Math.cos(agent.angle) * cell * 0.13;
        var eyeDy = Math.sin(agent.angle) * cell * 0.13;
        ctx.beginPath();
        ctx.arc(ax + eyeDx - cell * 0.11, ay - bob + eyeDy - 2, cell * 0.085, 0, Math.PI * 2);
        ctx.arc(ax + eyeDx + cell * 0.11, ay - bob + eyeDy - 2, cell * 0.085, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#123';
        ctx.beginPath();
        ctx.arc(ax + eyeDx * 1.5 - cell * 0.11, ay - bob + eyeDy * 1.5 - 2, cell * 0.04, 0, Math.PI * 2);
        ctx.arc(ax + eyeDx * 1.5 + cell * 0.11, ay - bob + eyeDy * 1.5 - 2, cell * 0.04, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
        if (!pathMode.result) {
          ctx.save();
          ctx.fillStyle = 'rgba(239,71,111,0.92)';
          ctx.font = '700 17px sans-serif';
          ctx.textAlign = 'center';
          ctx.fillText('⚠️ 找不到路徑', state.width / 2, 34);
          ctx.restore();
        }
      }

      function drawBoids() {
        drawBackdrop('#0e2a3a', '#081826');
        /* soft clouds */
        ctx.save();
        ctx.fillStyle = 'rgba(255,255,255,0.07)';
        for (var i = 0; i < 6; i++) {
          var cx = ((i * 173 + state.time * (9 + i * 3)) % (state.width + 220)) - 110;
          var cy = 46 + (i % 3) * 74;
          ctx.beginPath();
          ctx.ellipse(cx, cy, 64, 19, 0, 0, Math.PI * 2);
          ctx.ellipse(cx + 38, cy + 5, 44, 15, 0, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.restore();
        boids.obstacles.forEach(function (ob) {
          ctx.save();
          var grad = ctx.createRadialGradient(ob.x - ob.r * 0.3, ob.y - ob.r * 0.35, 4, ob.x, ob.y, ob.r);
          grad.addColorStop(0, '#8fa3c4');
          grad.addColorStop(1, '#46587a');
          ctx.fillStyle = grad;
          ctx.beginPath();
          ctx.arc(ob.x, ob.y, ob.r, 0, Math.PI * 2);
          ctx.fill();
          ctx.strokeStyle = 'rgba(255,255,255,0.16)';
          ctx.setLineDash([5, 6]);
          ctx.beginPath();
          ctx.arc(ob.x, ob.y, ob.r + 46, 0, Math.PI * 2);
          ctx.stroke();
          ctx.restore();
        });
        if (boids.followMouse && state.mouse.inside) {
          ctx.save();
          ctx.strokeStyle = 'rgba(245,185,66,0.8)';
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.arc(state.mouse.x, state.mouse.y, 15 + Math.sin(state.time * 5) * 3, 0, Math.PI * 2);
          ctx.stroke();
          ctx.fillStyle = '#f5b942';
          ctx.beginPath();
          ctx.arc(state.mouse.x, state.mouse.y, 3.4, 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();
        }
        boids.flock.draw(ctx, { trails: boids.showTrails });
        particles.system.draw(ctx);
      }

      function drawAnim() {
        var w = state.width, h = state.height;
        drawBackdrop('#87b7e8', '#dcefff');
        /* sun + clouds */
        ctx.save();
        ctx.fillStyle = '#ffd93b';
        ctx.beginPath();
        ctx.arc(74, 70, 34, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = 'rgba(255,217,59,0.55)';
        ctx.lineWidth = 5;
        for (var r = 0; r < 8; r++) {
          var a = r * Math.PI / 4 + state.time * 0.14;
          ctx.beginPath();
          ctx.moveTo(74 + Math.cos(a) * 44, 70 + Math.sin(a) * 44);
          ctx.lineTo(74 + Math.cos(a) * 58, 70 + Math.sin(a) * 58);
          ctx.stroke();
        }
        ctx.fillStyle = 'rgba(255,255,255,0.92)';
        for (var i = 0; i < 5; i++) {
          var cx = ((i * 211 + state.time * 16 - anim.scrollX * 0.14) % (w + 240) + w + 240) % (w + 240) - 120;
          var cy = 52 + (i % 3) * 46;
          ctx.beginPath();
          ctx.ellipse(cx, cy, 52, 18, 0, 0, Math.PI * 2);
          ctx.ellipse(cx + 34, cy + 6, 38, 14, 0, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.restore();
        /* parallax hills */
        drawHills(h * 0.74, '#7fb069', anim.scrollX * 0.32, 30, 0.006);
        drawHills(h * 0.82, '#588157', anim.scrollX * 0.58, 22, 0.009);
        /* ground with scrolling stripes */
        var groundY = h - 64;
        ctx.fillStyle = '#3a5a40';
        ctx.fillRect(0, groundY, w, h - groundY);
        ctx.fillStyle = 'rgba(255,255,255,0.16)';
        var stripeW = 54;
        var offset = -(anim.scrollX % (stripeW * 2));
        for (var sx = offset; sx < w; sx += stripeW * 2) {
          ctx.fillRect(sx, groundY + 8, stripeW, 5);
        }
        /* flowers */
        for (var f = 0; f < 26; f++) {
          var fx = ((f * 97 - anim.scrollX) % (w + 60) + w + 60) % (w + 60) - 30;
          var fy = groundY + 22 + (f % 4) * 10;
          ctx.fillStyle = PALETTE[f % PALETTE.length];
          ctx.beginPath();
          ctx.arc(fx, fy, 3.4, 0, Math.PI * 2);
          ctx.fill();
        }
        var pose = characterPose(anim.mode, state.time, anim.speed);
        if (anim.party) {
          var partyColors = [
            { body: '#4361ee', hat: '#f5b942' }, { body: '#06d6a0', hat: '#ef476f' },
            { body: '#b388ff', hat: '#ffd166' }, { body: '#ff8c42', hat: '#2b2d5c' },
            { body: '#f72585', hat: '#4cc9f0' }
          ];
          for (var d = 0; d < 5; d++) {
            var dancerPose = characterPose('dance', state.time + d * 0.37, anim.speed);
            drawCharacter(ctx, w * (0.18 + d * 0.16), groundY + 4,
              anim.scale * (d === 2 ? 1.08 : 0.92), dancerPose, partyColors[d]);
          }
          if (Math.random() < 0.06) {
            particles.system.burst(rand(40, w - 40), rand(50, 150), 'confetti', { count: 9 });
          }
        } else {
          drawCharacter(ctx, w / 2, groundY + 4, anim.scale, pose, anim.colors);
          /* mirror ghost for bounce/jump height reference */
          if (anim.mode === 'bounce' || anim.mode === 'jump') {
            ctx.save();
            ctx.strokeStyle = 'rgba(20,40,80,0.25)';
            ctx.setLineDash([4, 6]);
            ctx.beginPath();
            ctx.moveTo(w / 2 - 90, groundY + 4 - 168 * anim.scale);
            ctx.lineTo(w / 2 + 90, groundY + 4 - 168 * anim.scale);
            ctx.stroke();
            ctx.restore();
          }
        }
        particles.system.draw(ctx);
      }
      function drawHills(baseY, color, scroll, amp, freq) {
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.moveTo(0, state.height);
        for (var x = 0; x <= state.width; x += 24) {
          ctx.lineTo(x, baseY - Math.sin((x + scroll) * freq) * amp - amp * 0.4);
        }
        ctx.lineTo(state.width, state.height);
        ctx.closePath();
        ctx.fill();
      }

      function draw() {
        if (!ctx) return;
        if (state.mode === 'physics') drawPhysics();
        else if (state.mode === 'particles') drawParticles();
        else if (state.mode === 'lighting') drawLighting();
        else if (state.mode === 'path') drawPath();
        else if (state.mode === 'boids') drawBoids();
        else if (state.mode === 'anim') drawAnim();
        if (state.paused) {
          ctx.save();
          ctx.fillStyle = 'rgba(5,8,16,0.45)';
          ctx.fillRect(0, 0, state.width, state.height);
          ctx.fillStyle = '#ffffff';
          ctx.font = '700 30px sans-serif';
          ctx.textAlign = 'center';
          ctx.fillText('⏸ 已暫停', state.width / 2, state.height / 2);
          ctx.font = '14px sans-serif';
          ctx.fillText('按空白鍵繼續', state.width / 2, state.height / 2 + 32);
          ctx.restore();
        }
      }

      /* ---------- main loop + stats ---------- */
      var rafId = null;
      var lastTs = 0;
      var statsTimer = 0;
      function frame(ts) {
        if (state.closed) return;
        rafId = requestAnimationFrame(frame);
        if (!lastTs) lastTs = ts;
        var dt = Math.min(0.05, Math.max(0, (ts - lastTs) / 1000));
        lastTs = ts;
        state.fps.tick(dt);
        if (!state.paused && dt > 0) update(dt);
        draw();
        statsTimer += dt;
        if (statsTimer > 0.22) {
          statsTimer = 0;
          var mode = MODES.filter(function (m) { return m.id === state.mode; })[0];
          statsBar.textContent =
            mode.icon + ' ' + mode.label +
            '　·　' + state.fps.label() +
            '（最慢幀 ' + state.fps.worstMs.toFixed(1) + ' ms）' +
            '　·　實體 ' + state.entityCount +
            (state.extraInfo ? '　·　' + state.extraInfo : '') +
            '　·　快捷鍵 1–6 切換模式、空白暫停、C 清除';
        }
      }

      /* ---------- init ---------- */
      resize();
      seedPhysics();
      seedLighting();
      seedBoids();
      boids.flock.spawn(0);
      seedPath();
      particles.system.burst(state.width / 2, state.height * 0.42, 'fireworks');
      var startMode = MODES.some(function (m) { return m.id === args.mode; }) ? args.mode : 'physics';
      setMode(startMode);
      resize();
      rafId = requestAnimationFrame(frame);

      if (win.onClose) {
        win.onClose(function () {
          state.closed = true;
          if (rafId !== null && typeof cancelAnimationFrame !== 'undefined') {
            cancelAnimationFrame(rafId);
          }
          disposers.forEach(function (dispose) {
            try { dispose(); } catch (err) { /* already gone */ }
          });
          particles.system.clearEmitters();
          drawLighting._overlay = null;
        });
      }
    }
  });
})();
