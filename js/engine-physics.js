// WhiskyBoss Everything — 2D 物理引擎（engine-physics）
// 座標系：螢幕座標，x 向右、y 向下；重力預設 +y（980 px/s^2）。
// Body 位置為形狀中心；AABB 以半寬/半高表示，圓以半徑表示，多邊形以本地頂點表示。
// 純邏輯、無 DOM，可在 Node vm 以 stub KOS 載入測試。
globalThis.KOS = globalThis.KOS || {};
(function () {
  'use strict';
  var KOS = globalThis.KOS;
  KOS.engine = KOS.engine || {};
  var E = KOS.engine;

  // ---------- 基礎數學（優先借用 engine.math，缺席時本地 fallback） ----------
  var M = E.math || null;
  function clamp(v, lo, hi) {
    if (M && typeof M.clamp === 'function') return M.clamp(v, lo, hi);
    return v < lo ? lo : (v > hi ? hi : v);
  }
  function lerp(a, b, t) {
    if (M && typeof M.lerp === 'function') return M.lerp(a, b, t);
    return a + (b - a) * t;
  }
  function sign(v) { return v > 0 ? 1 : (v < 0 ? -1 : 0); }
  function abs(v) { return v < 0 ? -v : v; }
  function min(a, b) { return a < b ? a : b; }
  function max(a, b) { return a > b ? a : b; }
  function isFiniteNum(v) { return typeof v === 'number' && isFinite(v); }
  function num(v, dflt) { return isFiniteNum(v) ? v : dflt; }
  function hypot(x, y) { return Math.sqrt(x * x + y * y); }
  function dist2(ax, ay, bx, by) {
    var dx = bx - ax, dy = by - ay;
    return dx * dx + dy * dy;
  }
  function dist(ax, ay, bx, by) { return Math.sqrt(dist2(ax, ay, bx, by)); }
  function dot(ax, ay, bx, by) { return ax * bx + ay * by; }
  function cross(ax, ay, bx, by) { return ax * by - ay * bx; }
  // 將 (x,y) 正規化寫入 out，回傳原長度；零向量寫入 (0,0)
  function normalizeInto(x, y, out) {
    var len = hypot(x, y);
    if (len < 1e-12) { out.x = 0; out.y = 0; return 0; }
    out.x = x / len; out.y = y / len;
    return len;
  }
  function rotatePoint(x, y, cos, sin, out) {
    out.x = x * cos - y * sin;
    out.y = x * sin + y * cos;
    return out;
  }
  // 朝 target 移動至多 maxDelta（用於加速度平滑、速度趨近）
  function moveTowards(v, target, maxDelta) {
    if (abs(target - v) <= maxDelta) return target;
    return v + sign(target - v) * maxDelta;
  }
  function angleWrap(a) {
    while (a > Math.PI) a -= Math.PI * 2;
    while (a < -Math.PI) a += Math.PI * 2;
    return a;
  }
  function angleLerp(a, b, t) { return a + angleWrap(b - a) * clamp(t, 0, 1); }

  // ---------- AABB 工具（bounds 格式 {minX,minY,maxX,maxY}） ----------
  function makeBounds(minX, minY, maxX, maxY) {
    return { minX: minX, minY: minY, maxX: maxX, maxY: maxY };
  }
  function boundsWidth(b) { return b.maxX - b.minX; }
  function boundsHeight(b) { return b.maxY - b.minY; }
  function boundsCenterX(b) { return (b.minX + b.maxX) / 2; }
  function boundsCenterY(b) { return (b.minY + b.maxY) / 2; }
  function boundsOverlap(a, b) {
    return a.minX < b.maxX && a.maxX > b.minX &&
           a.minY < b.maxY && a.maxY > b.minY;
  }
  function boundsContainsPoint(b, x, y) {
    return x >= b.minX && x <= b.maxX && y >= b.minY && y <= b.maxY;
  }
  function boundsExpand(b, pad) {
    return makeBounds(b.minX - pad, b.minY - pad, b.maxX + pad, b.maxY + pad);
  }
  function boundsUnion(a, b) {
    return makeBounds(min(a.minX, b.minX), min(a.minY, b.minY),
                      max(a.maxX, b.maxX), max(a.maxY, b.maxY));
  }
  function boundsIntersection(a, b) {
    var r = makeBounds(max(a.minX, b.minX), max(a.minY, b.minY),
                       min(a.maxX, b.maxX), min(a.maxY, b.maxY));
    if (r.maxX < r.minX || r.maxY < r.minY) return null;
    return r;
  }
  function boundsArea(b) { return boundsWidth(b) * boundsHeight(b); }
  // 點到 bounds 的最近點
  function closestPointOnBounds(b, x, y, out) {
    out = out || {};
    out.x = clamp(x, b.minX, b.maxX);
    out.y = clamp(y, b.minY, b.maxY);
    return out;
  }
  // 兩 bounds 之間的間隙（重疊時為負的較淺穿透）
  function boundsGap(a, b) {
    var dx = max(a.minX - b.maxX, b.minX - a.maxX);
    var dy = max(a.minY - b.maxY, b.minY - a.maxY);
    if (dx > 0 && dy > 0) return hypot(dx, dy);
    return max(dx, dy);
  }

  // ---------- 材質預設（摩擦/彈性/密度，可直接傳入 Body opts.material） ----------
  var MATERIALS = {
    'default': { friction: 0.5, staticFriction: 0.7, restitution: 0.1, density: 1 },
    wood:      { friction: 0.6, staticFriction: 0.8, restitution: 0.25, density: 0.7 },
    ice:       { friction: 0.02, staticFriction: 0.05, restitution: 0.05, density: 0.9 },
    rubber:    { friction: 0.9, staticFriction: 1.1, restitution: 0.85, density: 1.1 },
    metal:     { friction: 0.35, staticFriction: 0.5, restitution: 0.4, density: 7.8 },
    stone:     { friction: 0.8, staticFriction: 1.0, restitution: 0.1, density: 2.6 },
    glass:     { friction: 0.15, staticFriction: 0.2, restitution: 0.5, density: 2.5 },
    sand:      { friction: 1.0, staticFriction: 1.2, restitution: 0.0, density: 1.6 },
    mud:       { friction: 0.95, staticFriction: 1.1, restitution: 0.0, density: 1.4 },
    bouncy:    { friction: 0.3, staticFriction: 0.4, restitution: 0.95, density: 0.8 },
    sticky:    { friction: 1.5, staticFriction: 2.0, restitution: 0.0, density: 1 },
    slippery:  { friction: 0.05, staticFriction: 0.08, restitution: 0.2, density: 1 },
    flesh:     { friction: 0.7, staticFriction: 0.9, restitution: 0.2, density: 1.05 },
    paper:     { friction: 0.4, staticFriction: 0.5, restitution: 0.05, density: 0.1 },
    lead:      { friction: 0.5, staticFriction: 0.6, restitution: 0.05, density: 11.3 },
    cork:      { friction: 0.55, staticFriction: 0.7, restitution: 0.45, density: 0.24 }
  };
  function materialByName(name) {
    var m = MATERIALS[name] || MATERIALS['default'];
    return {
      friction: m.friction, staticFriction: m.staticFriction,
      restitution: m.restitution, density: m.density
    };
  }
  function materialNames() { return Object.keys(MATERIALS); }

  // 碰撞層級常用位元（使用者也可自訂任意位元）
  var LAYERS = {
    none: 0,
    'default': 1,
    player: 2,
    enemy: 4,
    projectile: 8,
    pickup: 16,
    platform: 32,
    wall: 64,
    sensor: 128,
    particle: 256,
    all: 0xFFFFFFFF
  };

  var nextBodyId = 1;
  var nextJointId = 1;
  var nextFieldId = 1;

  // ---------- Body ----------
  // opts: {shape:'aabb'|'circle'|'polygon', x,y, width,height | halfWidth,halfHeight |
  //        radius, vertices:[{x,y}], type:'static'|'dynamic'|'kinematic',
  //        mass, density, restitution, friction, staticFriction, material,
  //        vx,vy, angle, angularVelocity, gravityScale, linearDamping,
  //        angularDamping, isSensor, oneWay, layer, mask, userData, name,
  //        fixedRotation, allowSleep, bullet（高速連續碰撞）, maxSpeed}
  function Body(opts) {
    opts = opts || {};
    this.id = nextBodyId++;
    this.name = opts.name || '';
    this.shape = opts.shape || (opts.radius != null ? 'circle' :
                 (opts.vertices ? 'polygon' : 'aabb'));
    this.type = opts.type || 'dynamic';
    if (this.type !== 'static' && this.type !== 'dynamic' &&
        this.type !== 'kinematic') this.type = 'dynamic';

    this.x = num(opts.x, 0);
    this.y = num(opts.y, 0);
    this.prevX = this.x;
    this.prevY = this.y;
    this.vx = num(opts.vx, 0);
    this.vy = num(opts.vy, 0);
    this.angle = num(opts.angle, 0);
    this.prevAngle = this.angle;
    this.angularVelocity = num(opts.angularVelocity, 0);
    // 本步累積的力與力矩（step 後清除）
    this.forceX = 0;
    this.forceY = 0;
    this.torque = 0;

    // 形狀尺寸
    if (this.shape === 'circle') {
      this.radius = max(0.5, num(opts.radius, 16));
      this.halfWidth = this.radius;
      this.halfHeight = this.radius;
      this.vertices = null;
    } else if (this.shape === 'polygon') {
      var verts = opts.vertices && opts.vertices.length >= 3 ? opts.vertices :
        [{ x: -16, y: -16 }, { x: 16, y: -16 }, { x: 16, y: 16 }, { x: -16, y: 16 }];
      this.vertices = verts.map(function (v) {
        return { x: num(v.x, 0), y: num(v.y, 0) };
      });
      this.radius = 0;
      var bb = polygonLocalBounds(this.vertices);
      this.halfWidth = max(0.5, (bb.maxX - bb.minX) / 2);
      this.halfHeight = max(0.5, (bb.maxY - bb.minY) / 2);
      for (var i = 0; i < this.vertices.length; i++) {
        this.radius = max(this.radius,
          hypot(this.vertices[i].x, this.vertices[i].y));
      }
    } else {
      this.shape = 'aabb';
      this.halfWidth = max(0.5, opts.halfWidth != null ? num(opts.halfWidth, 16) :
                           num(opts.width, 32) / 2);
      this.halfHeight = max(0.5, opts.halfHeight != null ? num(opts.halfHeight, 16) :
                            num(opts.height, 32) / 2);
      this.radius = hypot(this.halfWidth, this.halfHeight);
      this.vertices = null;
    }

    // 材質與質量
    var mat = opts.material ? materialByName(opts.material) : null;
    this.density = num(opts.density, mat ? mat.density : 1);
    this.friction = clamp(num(opts.friction, mat ? mat.friction : 0.5), 0, 4);
    this.staticFriction = clamp(
      num(opts.staticFriction, mat ? mat.staticFriction : this.friction * 1.4), 0, 4);
    this.restitution = clamp(
      num(opts.restitution, mat ? mat.restitution : 0.1), 0, 1.5);
    if (opts.mass != null) {
      this.mass = max(0.0001, num(opts.mass, 1));
    } else {
      this.mass = max(0.0001, this.computeArea() * this.density / 1000);
    }
    this.fixedRotation = !!opts.fixedRotation || this.shape === 'aabb';
    this.recomputeInertia();
    if (this.type !== 'dynamic') {
      this.invMass = 0;
      this.invInertia = 0;
    }

    this.gravityScale = num(opts.gravityScale, 1);
    this.linearDamping = clamp(num(opts.linearDamping, 0), 0, 1);
    this.angularDamping = clamp(num(opts.angularDamping, 0.05), 0, 1);
    this.isSensor = !!opts.isSensor;
    this.oneWay = !!opts.oneWay;
    this.layer = opts.layer != null ? (opts.layer | 0) : LAYERS['default'];
    this.mask = opts.mask != null ? (opts.mask | 0) : LAYERS.all;
    this.userData = opts.userData != null ? opts.userData : null;
    this.bullet = !!opts.bullet;
    this.maxSpeed = opts.maxSpeed != null ? max(0, num(opts.maxSpeed, 0)) : 0;
    this.allowSleep = opts.allowSleep !== false;
    this.sleeping = false;
    this.sleepTimer = 0;
    this.enabled = opts.enabled !== false;
    // 落下穿越單向平台的截止時間（世界時間，由 World 設定）
    this.dropThroughUntil = -Infinity;
    this.world = null;
    // 每步由 World 更新的接觸狀態
    this.grounded = false;
    this.groundBody = null;
    this.groundNormalX = 0;
    this.groundNormalY = -1;
    this.touchingLeft = false;
    this.touchingRight = false;
    this.touchingCeiling = false;
    this.wallNormalX = 0;
    this.contacts = []; // 本步接觸 {other, normalX, normalY, penetration, isSensor}
    this.onCollide = typeof opts.onCollide === 'function' ? opts.onCollide : null;
    this._boundsCache = null;
    this._boundsDirty = true;
  }

  function polygonLocalBounds(verts) {
    var b = makeBounds(Infinity, Infinity, -Infinity, -Infinity);
    for (var i = 0; i < verts.length; i++) {
      b.minX = min(b.minX, verts[i].x); b.maxX = max(b.maxX, verts[i].x);
      b.minY = min(b.minY, verts[i].y); b.maxY = max(b.maxY, verts[i].y);
    }
    return b;
  }
  // 多邊形面積（鞋帶公式，取絕對值）
  function polygonArea(verts) {
    var sum = 0;
    for (var i = 0; i < verts.length; i++) {
      var a = verts[i], b = verts[(i + 1) % verts.length];
      sum += a.x * b.y - b.x * a.y;
    }
    return abs(sum) / 2;
  }
  function polygonCentroid(verts) {
    var cx = 0, cy = 0, a2 = 0;
    for (var i = 0; i < verts.length; i++) {
      var p = verts[i], q = verts[(i + 1) % verts.length];
      var f = p.x * q.y - q.x * p.y;
      a2 += f; cx += (p.x + q.x) * f; cy += (p.y + q.y) * f;
    }
    if (abs(a2) < 1e-9) return { x: 0, y: 0 };
    return { x: cx / (3 * a2), y: cy / (3 * a2) };
  }

  Body.prototype.computeArea = function () {
    if (this.shape === 'circle') return Math.PI * this.radius * this.radius;
    if (this.shape === 'polygon') return polygonArea(this.vertices);
    return this.halfWidth * 2 * this.halfHeight * 2;
  };
  Body.prototype.recomputeInertia = function () {
    if (this.type !== 'dynamic') {
      this.invMass = 0; this.inertia = Infinity; this.invInertia = 0;
      return;
    }
    this.invMass = this.mass > 0 ? 1 / this.mass : 0;
    if (this.shape === 'circle') {
      this.inertia = 0.5 * this.mass * this.radius * this.radius;
    } else if (this.shape === 'polygon') {
      // 以外接圓近似多邊形轉動慣量（足夠遊戲使用）
      this.inertia = 0.5 * this.mass * this.radius * this.radius;
    } else {
      var w = this.halfWidth * 2, h = this.halfHeight * 2;
      this.inertia = this.mass * (w * w + h * h) / 12;
    }
    this.invInertia = (this.fixedRotation || this.inertia <= 0) ?
      0 : 1 / this.inertia;
  };
  Body.prototype.setMass = function (m) {
    this.mass = max(0.0001, num(m, this.mass));
    this.recomputeInertia();
    return this;
  };
  Body.prototype.setType = function (type) {
    if (type !== 'static' && type !== 'dynamic' && type !== 'kinematic') return this;
    this.type = type;
    if (type === 'static') { this.vx = 0; this.vy = 0; this.angularVelocity = 0; }
    this.recomputeInertia();
    this.wake();
    return this;
  };
  Body.prototype.isDynamic = function () { return this.type === 'dynamic'; };
  Body.prototype.isStatic = function () { return this.type === 'static'; };
  Body.prototype.isKinematic = function () { return this.type === 'kinematic'; };

  Body.prototype.left = function () { return this.getBounds().minX; };
  Body.prototype.right = function () { return this.getBounds().maxX; };
  Body.prototype.top = function () { return this.getBounds().minY; };
  Body.prototype.bottom = function () { return this.getBounds().maxY; };
  Body.prototype.width = function () { return this.halfWidth * 2; };
  Body.prototype.height = function () { return this.halfHeight * 2; };
  Body.prototype.speed = function () { return hypot(this.vx, this.vy); };
  Body.prototype.speed2 = function () { return this.vx * this.vx + this.vy * this.vy; };
  Body.prototype.velocityAngle = function () { return Math.atan2(this.vy, this.vx); };
  Body.prototype.kineticEnergy = function () {
    return 0.5 * this.mass * this.speed2() +
           0.5 * (isFinite(this.inertia) ? this.inertia : 0) *
             this.angularVelocity * this.angularVelocity;
  };
  Body.prototype.momentum = function () {
    return { x: this.mass * this.vx, y: this.mass * this.vy };
  };

  Body.prototype.getBounds = function () {
    if (!this._boundsDirty && this._boundsCache) return this._boundsCache;
    var b;
    if (this.shape === 'circle') {
      b = makeBounds(this.x - this.radius, this.y - this.radius,
                     this.x + this.radius, this.y + this.radius);
    } else if (this.shape === 'polygon') {
      var wv = this.worldVertices();
      b = polygonLocalBounds(wv);
    } else if (this.angle !== 0 && !this.fixedRotation) {
      // 旋轉中的 AABB 以外接圓包覆（broadphase 保守估計）
      b = makeBounds(this.x - this.radius, this.y - this.radius,
                     this.x + this.radius, this.y + this.radius);
    } else {
      b = makeBounds(this.x - this.halfWidth, this.y - this.halfHeight,
                     this.x + this.halfWidth, this.y + this.halfHeight);
    }
    this._boundsCache = b;
    this._boundsDirty = false;
    return b;
  };
  Body.prototype.invalidateBounds = function () { this._boundsDirty = true; };
  // 掃掠 bounds：上一位置與目前位置的聯集（高速物體 broadphase 用）
  Body.prototype.getSweptBounds = function () {
    var b = this.getBounds();
    var dx = this.x - this.prevX, dy = this.y - this.prevY;
    return makeBounds(min(b.minX, b.minX - dx), min(b.minY, b.minY - dy),
                      max(b.maxX, b.maxX - dx), max(b.maxY, b.maxY - dy));
  };
  Body.prototype.worldVertices = function () {
    if (this.shape !== 'polygon') {
      // AABB 四角（考慮旋轉）/ 圓以八邊形近似，供 SAT 與繪製共用
      var pts = [];
      var i, a;
      if (this.shape === 'circle') {
        for (i = 0; i < 8; i++) {
          a = this.angle + i * Math.PI / 4;
          pts.push({ x: this.x + Math.cos(a) * this.radius,
                     y: this.y + Math.sin(a) * this.radius });
        }
        return pts;
      }
      var corners = [
        { x: -this.halfWidth, y: -this.halfHeight },
        { x: this.halfWidth, y: -this.halfHeight },
        { x: this.halfWidth, y: this.halfHeight },
        { x: -this.halfWidth, y: this.halfHeight }
      ];
      var cos = Math.cos(this.angle), sin = Math.sin(this.angle);
      for (i = 0; i < 4; i++) {
        pts.push({
          x: this.x + corners[i].x * cos - corners[i].y * sin,
          y: this.y + corners[i].x * sin + corners[i].y * cos
        });
      }
      return pts;
    }
    var c = Math.cos(this.angle), s = Math.sin(this.angle);
    var out = new Array(this.vertices.length);
    for (var j = 0; j < this.vertices.length; j++) {
      var v = this.vertices[j];
      out[j] = { x: this.x + v.x * c - v.y * s, y: this.y + v.x * s + v.y * c };
    }
    return out;
  };
  // 本地座標轉世界座標
  Body.prototype.localToWorld = function (lx, ly) {
    var c = Math.cos(this.angle), s = Math.sin(this.angle);
    return { x: this.x + lx * c - ly * s, y: this.y + lx * s + ly * c };
  };
  Body.prototype.worldToLocal = function (wx, wy) {
    var dx = wx - this.x, dy = wy - this.y;
    var c = Math.cos(-this.angle), s = Math.sin(-this.angle);
    return { x: dx * c - dy * s, y: dx * s + dy * c };
  };
  // 世界座標點在剛體上的速度（含角速度貢獻）
  Body.prototype.velocityAtPoint = function (wx, wy) {
    var rx = wx - this.x, ry = wy - this.y;
    return {
      x: this.vx - this.angularVelocity * ry,
      y: this.vy + this.angularVelocity * rx
    };
  };

  Body.prototype.setPosition = function (x, y) {
    this.x = num(x, this.x); this.y = num(y, this.y);
    this.prevX = this.x; this.prevY = this.y;
    this.invalidateBounds();
    return this;
  };
  Body.prototype.translate = function (dx, dy) {
    this.x += num(dx, 0); this.y += num(dy, 0);
    this.invalidateBounds();
    return this;
  };
  Body.prototype.setVelocity = function (vx, vy) {
    this.vx = num(vx, 0); this.vy = num(vy, 0);
    if (this.vx !== 0 || this.vy !== 0) this.wake();
    return this;
  };
  Body.prototype.setAngle = function (a) {
    this.angle = num(a, 0); this.prevAngle = this.angle;
    this.invalidateBounds();
    return this;
  };
  Body.prototype.setAngularVelocity = function (w) {
    this.angularVelocity = this.fixedRotation ? 0 : num(w, 0);
    if (this.angularVelocity !== 0) this.wake();
    return this;
  };
  Body.prototype.applyForce = function (fx, fy) {
    if (this.type !== 'dynamic') return this;
    this.forceX += num(fx, 0); this.forceY += num(fy, 0);
    this.wake();
    return this;
  };
  // 在世界座標點施力（產生力矩）
  Body.prototype.applyForceAtPoint = function (fx, fy, wx, wy) {
    if (this.type !== 'dynamic') return this;
    this.forceX += num(fx, 0); this.forceY += num(fy, 0);
    this.torque += cross(wx - this.x, wy - this.y, fx, fy);
    this.wake();
    return this;
  };
  Body.prototype.applyImpulse = function (ix, iy) {
    if (this.type !== 'dynamic') return this;
    this.vx += ix * this.invMass;
    this.vy += iy * this.invMass;
    this.wake();
    return this;
  };
  Body.prototype.applyImpulseAtPoint = function (ix, iy, wx, wy) {
    if (this.type !== 'dynamic') return this;
    this.vx += ix * this.invMass;
    this.vy += iy * this.invMass;
    this.angularVelocity += this.invInertia *
      cross(wx - this.x, wy - this.y, ix, iy);
    this.wake();
    return this;
  };
  Body.prototype.applyAngularImpulse = function (imp) {
    if (this.type !== 'dynamic') return this;
    this.angularVelocity += imp * this.invInertia;
    this.wake();
    return this;
  };
  Body.prototype.applyTorque = function (t) {
    if (this.type !== 'dynamic') return this;
    this.torque += num(t, 0);
    this.wake();
    return this;
  };
  // 直接以加速度推動（與質量無關，角色移動常用）
  Body.prototype.accelerate = function (ax, ay, dt) {
    if (this.type !== 'dynamic') return this;
    this.vx += ax * dt; this.vy += ay * dt;
    this.wake();
    return this;
  };
  Body.prototype.wake = function () {
    this.sleeping = false;
    this.sleepTimer = 0;
    return this;
  };
  Body.prototype.sleep = function () {
    if (this.type !== 'dynamic' || !this.allowSleep) return this;
    this.sleeping = true;
    this.vx = 0; this.vy = 0; this.angularVelocity = 0;
    return this;
  };
  Body.prototype.canCollideWith = function (other) {
    return (this.layer & other.mask) !== 0 && (other.layer & this.mask) !== 0;
  };
  Body.prototype.containsPoint = function (x, y) {
    return pointInBody(this, x, y);
  };
  Body.prototype.clone = function () {
    var b = new Body(this.toJSON());
    b.vx = this.vx; b.vy = this.vy;
    b.angle = this.angle; b.angularVelocity = this.angularVelocity;
    return b;
  };
  Body.prototype.toJSON = function () {
    return {
      name: this.name, shape: this.shape, type: this.type,
      x: this.x, y: this.y, vx: this.vx, vy: this.vy,
      angle: this.angle, angularVelocity: this.angularVelocity,
      halfWidth: this.halfWidth, halfHeight: this.halfHeight,
      radius: this.radius,
      vertices: this.vertices ? this.vertices.map(function (v) {
        return { x: v.x, y: v.y };
      }) : null,
      mass: this.mass, density: this.density,
      friction: this.friction, staticFriction: this.staticFriction,
      restitution: this.restitution, gravityScale: this.gravityScale,
      linearDamping: this.linearDamping, angularDamping: this.angularDamping,
      isSensor: this.isSensor, oneWay: this.oneWay,
      layer: this.layer, mask: this.mask,
      fixedRotation: this.fixedRotation, bullet: this.bullet,
      maxSpeed: this.maxSpeed, allowSleep: this.allowSleep
    };
  };
  Body.fromJSON = function (data) { return new Body(data || {}); };

  // ---------- 點包含與最近點 ----------
  function pointInBody(body, x, y) {
    if (body.shape === 'circle') {
      return dist2(body.x, body.y, x, y) <= body.radius * body.radius;
    }
    if (body.shape === 'polygon') {
      return pointInPolygon(body.worldVertices(), x, y);
    }
    if (body.angle !== 0 && !body.fixedRotation) {
      var local = body.worldToLocal(x, y);
      return abs(local.x) <= body.halfWidth && abs(local.y) <= body.halfHeight;
    }
    return abs(x - body.x) <= body.halfWidth &&
           abs(y - body.y) <= body.halfHeight;
  }
  // 射線法（偶奇規則），任意多邊形皆可
  function pointInPolygon(verts, x, y) {
    var inside = false;
    for (var i = 0, j = verts.length - 1; i < verts.length; j = i++) {
      var xi = verts[i].x, yi = verts[i].y;
      var xj = verts[j].x, yj = verts[j].y;
      var intersect = ((yi > y) !== (yj > y)) &&
        (x < (xj - xi) * (y - yi) / (yj - yi) + xi);
      if (intersect) inside = !inside;
    }
    return inside;
  }
  function closestPointOnSegment(ax, ay, bx, by, px, py, out) {
    out = out || {};
    var abx = bx - ax, aby = by - ay;
    var len2 = abx * abx + aby * aby;
    var t = len2 > 0 ? clamp(((px - ax) * abx + (py - ay) * aby) / len2, 0, 1) : 0;
    out.x = ax + abx * t; out.y = ay + aby * t; out.t = t;
    return out;
  }
  function distancePointToSegment(ax, ay, bx, by, px, py) {
    var c = closestPointOnSegment(ax, ay, bx, by, px, py, {});
    return dist(c.x, c.y, px, py);
  }
  // 剛體表面上離 (x,y) 最近的點
  function closestPointOnBody(body, x, y, out) {
    out = out || {};
    if (body.shape === 'circle') {
      var n = {};
      var len = normalizeInto(x - body.x, y - body.y, n);
      if (len < 1e-9) { out.x = body.x + body.radius; out.y = body.y; return out; }
      out.x = body.x + n.x * body.radius;
      out.y = body.y + n.y * body.radius;
      return out;
    }
    if (body.shape === 'aabb' && (body.angle === 0 || body.fixedRotation)) {
      return closestPointOnBounds(body.getBounds(), x, y, out);
    }
    var verts = body.worldVertices();
    var best = Infinity, tmp = {};
    for (var i = 0; i < verts.length; i++) {
      var a = verts[i], b = verts[(i + 1) % verts.length];
      closestPointOnSegment(a.x, a.y, b.x, b.y, x, y, tmp);
      var d = dist2(tmp.x, tmp.y, x, y);
      if (d < best) { best = d; out.x = tmp.x; out.y = tmp.y; }
    }
    return out;
  }
  // 兩剛體中心距離與表面間隙近似（以 bounding radius 估計）
  function bodyDistance(a, b) {
    return max(0, dist(a.x, a.y, b.x, b.y) - a.radius - b.radius);
  }

  // ---------- Narrowphase：接觸流形 ----------
  // Manifold: {a,b,normalX,normalY（由 a 指向 b）,penetration,contactX,contactY,
  //            isSensor, toi（掃掠命中時 0~1，否則 null）}
  function makeManifold(a, b, nx, ny, penetration, cx, cy) {
    return {
      a: a, b: b, normalX: nx, normalY: ny,
      penetration: penetration, contactX: cx, contactY: cy,
      isSensor: a.isSensor || b.isSensor, toi: null
    };
  }
  function collideAABB(a, b) {
    var dx = b.x - a.x, dy = b.y - a.y;
    var overlapX = a.halfWidth + b.halfWidth - abs(dx);
    if (overlapX <= 0) return null;
    var overlapY = a.halfHeight + b.halfHeight - abs(dy);
    if (overlapY <= 0) return null;
    // 取穿透較淺的軸作為分離方向
    if (overlapX < overlapY) {
      var sx = dx >= 0 ? 1 : -1;
      return makeManifold(a, b, sx, 0, overlapX,
        a.x + sx * a.halfWidth, clamp(b.y, a.y - a.halfHeight, a.y + a.halfHeight));
    }
    var sy = dy >= 0 ? 1 : -1;
    return makeManifold(a, b, 0, sy, overlapY,
      clamp(b.x, a.x - a.halfWidth, a.x + a.halfWidth), a.y + sy * a.halfHeight);
  }
  function collideCircleCircle(a, b) {
    var dx = b.x - a.x, dy = b.y - a.y;
    var rSum = a.radius + b.radius;
    var d2 = dx * dx + dy * dy;
    if (d2 >= rSum * rSum) return null;
    var d = Math.sqrt(d2);
    var nx, ny;
    if (d < 1e-9) { nx = 1; ny = 0; d = 0; }
    else { nx = dx / d; ny = dy / d; }
    return makeManifold(a, b, nx, ny, rSum - d,
      a.x + nx * a.radius, a.y + ny * a.radius);
  }
  // a 為圓、b 為 AABB；回傳法線由 a 指向 b
  function collideCircleAABB(circle, box) {
    var bounds = box.getBounds();
    var closest = closestPointOnBounds(bounds, circle.x, circle.y, {});
    var dx = circle.x - closest.x, dy = circle.y - closest.y;
    var d2 = dx * dx + dy * dy;
    if (d2 > circle.radius * circle.radius) return null;
    if (d2 > 1e-12) {
      var d = Math.sqrt(d2);
      // 法線由圓指向盒 = -(圓心-最近點) 方向
      return makeManifold(circle, box, -dx / d, -dy / d,
        circle.radius - d, closest.x, closest.y);
    }
    // 圓心在盒內：找最淺的出口方向
    var toLeft = circle.x - bounds.minX;
    var toRight = bounds.maxX - circle.x;
    var toTop = circle.y - bounds.minY;
    var toBottom = bounds.maxY - circle.y;
    var m = min(min(toLeft, toRight), min(toTop, toBottom));
    if (m === toLeft) {
      return makeManifold(circle, box, 1, 0, circle.radius + toLeft,
        bounds.minX, circle.y);
    }
    if (m === toRight) {
      return makeManifold(circle, box, -1, 0, circle.radius + toRight,
        bounds.maxX, circle.y);
    }
    if (m === toTop) {
      return makeManifold(circle, box, 0, 1, circle.radius + toTop,
        circle.x, bounds.minY);
    }
    return makeManifold(circle, box, 0, -1, circle.radius + toBottom,
      circle.x, bounds.maxY);
  }
  // SAT：投影多邊形到軸上
  function projectPolygon(verts, axisX, axisY, out) {
    var mn = Infinity, mx = -Infinity;
    for (var i = 0; i < verts.length; i++) {
      var p = verts[i].x * axisX + verts[i].y * axisY;
      if (p < mn) mn = p;
      if (p > mx) mx = p;
    }
    out.min = mn; out.max = mx;
    return out;
  }
  // 凸多邊形 SAT（a、b 皆為世界頂點陣列）；法線由 a 指向 b
  function collidePolygonPolygon(a, b, vertsA, vertsB) {
    var bestOverlap = Infinity, bestNX = 0, bestNY = 0;
    var projA = {}, projB = {};
    var polys = [vertsA, vertsB];
    for (var p = 0; p < 2; p++) {
      var verts = polys[p];
      for (var i = 0; i < verts.length; i++) {
        var v1 = verts[i], v2 = verts[(i + 1) % verts.length];
        var edgeX = v2.x - v1.x, edgeY = v2.y - v1.y;
        var n = {};
        if (normalizeInto(-edgeY, edgeX, n) < 1e-12) continue;
        projectPolygon(vertsA, n.x, n.y, projA);
        projectPolygon(vertsB, n.x, n.y, projB);
        var overlap = min(projA.max, projB.max) - max(projA.min, projB.min);
        if (overlap <= 0) return null; // 找到分離軸
        if (overlap < bestOverlap) {
          bestOverlap = overlap; bestNX = n.x; bestNY = n.y;
        }
      }
    }
    // 法線朝向 b
    if (dot(b.x - a.x, b.y - a.y, bestNX, bestNY) < 0) {
      bestNX = -bestNX; bestNY = -bestNY;
    }
    return makeManifold(a, b, bestNX, bestNY, bestOverlap,
      (a.x + b.x) / 2, (a.y + b.y) / 2);
  }
  // 圓 vs 凸多邊形：SAT 軸 + 圓心到最近頂點軸
  function collideCirclePolygon(circle, poly) {
    var verts = poly.worldVertices();
    var bestOverlap = Infinity, bestNX = 0, bestNY = 0;
    var projP = {};
    var axes = [];
    var i, v1, v2, n;
    for (i = 0; i < verts.length; i++) {
      v1 = verts[i]; v2 = verts[(i + 1) % verts.length];
      n = {};
      if (normalizeInto(-(v2.y - v1.y), v2.x - v1.x, n) > 1e-12) axes.push(n);
    }
    // 最近頂點軸
    var closestV = null, bestD2 = Infinity;
    for (i = 0; i < verts.length; i++) {
      var d2 = dist2(circle.x, circle.y, verts[i].x, verts[i].y);
      if (d2 < bestD2) { bestD2 = d2; closestV = verts[i]; }
    }
    n = {};
    if (closestV && normalizeInto(closestV.x - circle.x, closestV.y - circle.y, n) > 1e-12) {
      axes.push(n);
    }
    for (i = 0; i < axes.length; i++) {
      var axis = axes[i];
      projectPolygon(verts, axis.x, axis.y, projP);
      var cProj = circle.x * axis.x + circle.y * axis.y;
      var overlap = min(cProj + circle.radius, projP.max) -
                    max(cProj - circle.radius, projP.min);
      if (overlap <= 0) return null;
      if (overlap < bestOverlap) {
        bestOverlap = overlap; bestNX = axis.x; bestNY = axis.y;
      }
    }
    if (dot(poly.x - circle.x, poly.y - circle.y, bestNX, bestNY) < 0) {
      bestNX = -bestNX; bestNY = -bestNY;
    }
    var cp = closestPointOnBody(poly, circle.x, circle.y, {});
    return makeManifold(circle, poly, bestNX, bestNY, bestOverlap, cp.x, cp.y);
  }
  function flipManifold(m) {
    if (!m) return null;
    return {
      a: m.b, b: m.a, normalX: -m.normalX, normalY: -m.normalY,
      penetration: m.penetration, contactX: m.contactX, contactY: m.contactY,
      isSensor: m.isSensor, toi: m.toi
    };
  }
  // 通用 narrowphase 分派；回傳 manifold 或 null
  function collideBodies(a, b) {
    if (a.shape === 'aabb' && b.shape === 'aabb' &&
        (a.angle === 0 || a.fixedRotation) && (b.angle === 0 || b.fixedRotation)) {
      return collideAABB(a, b);
    }
    if (a.shape === 'circle' && b.shape === 'circle') {
      return collideCircleCircle(a, b);
    }
    if (a.shape === 'circle' && b.shape === 'aabb' &&
        (b.angle === 0 || b.fixedRotation)) {
      return collideCircleAABB(a, b);
    }
    if (a.shape === 'aabb' && b.shape === 'circle' &&
        (a.angle === 0 || a.fixedRotation)) {
      return flipManifold(collideCircleAABB(b, a));
    }
    if (a.shape === 'circle' && b.shape === 'polygon') {
      return collideCirclePolygon(a, b);
    }
    if (a.shape === 'polygon' && b.shape === 'circle') {
      return flipManifold(collideCirclePolygon(b, a));
    }
    // 其餘（多邊形參與或旋轉 AABB）走 SAT
    return collidePolygonPolygon(a, b, a.worldVertices(), b.worldVertices());
  }
  function bodiesOverlap(a, b) { return collideBodies(a, b) !== null; }

  // ---------- 掃掠碰撞（連續碰撞 / 防穿透） ----------
  // 移動 AABB（中心 from + 位移 d）vs 靜止 bounds；回傳 {toi,normalX,normalY} 或 null
  function sweptAABBVsBounds(cx, cy, halfW, halfH, dx, dy, target) {
    // Minkowski 擴張目標，問題化為射線 vs 擴張盒
    var expanded = makeBounds(target.minX - halfW, target.minY - halfH,
                              target.maxX + halfW, target.maxY + halfH);
    return rayVsBounds(cx, cy, dx, dy, expanded);
  }
  // 射線（起點 + 方向* t，t 為參數）vs bounds，slab 法
  function rayVsBounds(ox, oy, dx, dy, bounds) {
    var tMin = -Infinity, tMax = Infinity;
    var normalX = 0, normalY = 0;
    if (abs(dx) < 1e-12) {
      if (ox < bounds.minX || ox > bounds.maxX) return null;
    } else {
      var invX = 1 / dx;
      var t1 = (bounds.minX - ox) * invX;
      var t2 = (bounds.maxX - ox) * invX;
      var nxSign = -1;
      if (t1 > t2) { var tmp = t1; t1 = t2; t2 = tmp; nxSign = 1; }
      if (t1 > tMin) { tMin = t1; normalX = nxSign; normalY = 0; }
      tMax = min(tMax, t2);
      if (tMin > tMax) return null;
    }
    if (abs(dy) < 1e-12) {
      if (oy < bounds.minY || oy > bounds.maxY) return null;
    } else {
      var invY = 1 / dy;
      var t3 = (bounds.minY - oy) * invY;
      var t4 = (bounds.maxY - oy) * invY;
      var nySign = -1;
      if (t3 > t4) { var tmp2 = t3; t3 = t4; t4 = tmp2; nySign = 1; }
      if (t3 > tMin) { tMin = t3; normalX = 0; normalY = nySign; }
      tMax = min(tMax, t4);
      if (tMin > tMax) return null;
    }
    return { toi: tMin, tExit: tMax, normalX: normalX, normalY: normalY };
  }
  // 移動圓 vs 靜止圓的掃掠（相對運動化為射線 vs 擴張圓）
  function sweptCircleVsCircle(cx, cy, radius, dx, dy, tx, ty, tRadius) {
    return rayVsCircle(cx, cy, dx, dy, tx, ty, radius + tRadius);
  }
  function rayVsCircle(ox, oy, dx, dy, cx, cy, radius) {
    var fx = ox - cx, fy = oy - cy;
    var a = dx * dx + dy * dy;
    if (a < 1e-12) return null;
    var b = 2 * (fx * dx + fy * dy);
    var c = fx * fx + fy * fy - radius * radius;
    var disc = b * b - 4 * a * c;
    if (disc < 0) return null;
    var sqrtDisc = Math.sqrt(disc);
    var t = (-b - sqrtDisc) / (2 * a);
    if (t < 0) t = (-b + sqrtDisc) / (2 * a);
    var hitX = ox + dx * t, hitY = oy + dy * t;
    var n = {};
    normalizeInto(hitX - cx, hitY - cy, n);
    return { toi: t, normalX: n.x, normalY: n.y, x: hitX, y: hitY };
  }
  // 兩剛體本步相對運動的掃掠檢測；僅處理 aabb/circle 組合，多邊形回傳 null
  // 位移取 prev->current；命中且 toi 在 [0,1] 時回傳帶 toi 的 manifold
  function sweptCollide(a, b) {
    var adx = a.x - a.prevX, ady = a.y - a.prevY;
    var bdx = b.x - b.prevX, bdy = b.y - b.prevY;
    var relX = adx - bdx, relY = ady - bdy;
    if (abs(relX) < 1e-9 && abs(relY) < 1e-9) return null;
    var hit = null;
    if (a.shape === 'circle' && b.shape === 'circle') {
      hit = sweptCircleVsCircle(a.prevX, a.prevY, a.radius, relX, relY,
                                b.prevX, b.prevY, b.radius);
      if (!hit) return null;
      // rayVsCircle 法線由 b 指向 a，接觸法線（a->b）取反
      var m1 = makeManifold(a, b, -hit.normalX, -hit.normalY, 0,
        a.prevX + relX * hit.toi - hit.normalX * a.radius,
        a.prevY + relY * hit.toi - hit.normalY * a.radius);
      m1.toi = hit.toi;
      return m1;
    }
    if (a.shape === 'polygon' || b.shape === 'polygon') return null;
    // aabb/circle 皆以 AABB 近似掃掠（圓用其外接盒，保守但防穿透）
    var bBoundsPrev = makeBounds(b.prevX - b.halfWidth, b.prevY - b.halfHeight,
                                 b.prevX + b.halfWidth, b.prevY + b.halfHeight);
    hit = sweptAABBVsBounds(a.prevX, a.prevY, a.halfWidth, a.halfHeight,
                            relX, relY, bBoundsPrev);
    if (!hit) return null;
    // hit 法線為 b 表面朝向 a 的法線；manifold 法線 a->b 取反
    var m2 = makeManifold(a, b, -hit.normalX, -hit.normalY, 0,
      a.prevX + relX * hit.toi + (-hit.normalX) * a.halfWidth,
      a.prevY + relY * hit.toi + (-hit.normalY) * a.halfHeight);
    m2.toi = hit.toi;
    return m2;
  }

  // ---------- 空間雜湊（broadphase） ----------
  function SpatialHash(cellSize) {
    this.cellSize = max(8, num(cellSize, 128));
    this.cells = {};       // "cx,cy" -> [body,...]
    this.bodyCount = 0;
    this.cellCount = 0;
  }
  SpatialHash.prototype.key = function (cx, cy) { return cx + ',' + cy; };
  SpatialHash.prototype.cellCoord = function (v) {
    return Math.floor(v / this.cellSize);
  };
  SpatialHash.prototype.clear = function () {
    this.cells = {};
    this.bodyCount = 0;
    this.cellCount = 0;
  };
  SpatialHash.prototype.insert = function (body, bounds) {
    bounds = bounds || body.getBounds();
    var x0 = this.cellCoord(bounds.minX), x1 = this.cellCoord(bounds.maxX);
    var y0 = this.cellCoord(bounds.minY), y1 = this.cellCoord(bounds.maxY);
    // 防止異常巨大 bounds 爆炸 cell 數
    if ((x1 - x0 + 1) * (y1 - y0 + 1) > 4096) {
      x1 = x0; y1 = y0;
    }
    for (var cx = x0; cx <= x1; cx++) {
      for (var cy = y0; cy <= y1; cy++) {
        var k = this.key(cx, cy);
        var arr = this.cells[k];
        if (!arr) { arr = []; this.cells[k] = arr; this.cellCount++; }
        arr.push(body);
      }
    }
    this.bodyCount++;
  };
  SpatialHash.prototype.remove = function (body, bounds) {
    bounds = bounds || body.getBounds();
    var x0 = this.cellCoord(bounds.minX), x1 = this.cellCoord(bounds.maxX);
    var y0 = this.cellCoord(bounds.minY), y1 = this.cellCoord(bounds.maxY);
    for (var cx = x0; cx <= x1; cx++) {
      for (var cy = y0; cy <= y1; cy++) {
        var k = this.key(cx, cy);
        var arr = this.cells[k];
        if (!arr) continue;
        var idx = arr.indexOf(body);
        if (idx >= 0) arr.splice(idx, 1);
        if (arr.length === 0) { delete this.cells[k]; this.cellCount--; }
      }
    }
    if (this.bodyCount > 0) this.bodyCount--;
  };
  // 查詢與 bounds 相交 cell 內的候選剛體（去重）
  SpatialHash.prototype.query = function (bounds, out) {
    out = out || [];
    var seen = {};
    var x0 = this.cellCoord(bounds.minX), x1 = this.cellCoord(bounds.maxX);
    var y0 = this.cellCoord(bounds.minY), y1 = this.cellCoord(bounds.maxY);
    if ((x1 - x0 + 1) * (y1 - y0 + 1) > 16384) {
      // 範圍異常巨大：改掃全部 cell，避免迴圈爆炸
      for (var k in this.cells) {
        if (!Object.prototype.hasOwnProperty.call(this.cells, k)) continue;
        var all = this.cells[k];
        for (var n = 0; n < all.length; n++) {
          if (!seen[all[n].id]) { seen[all[n].id] = true; out.push(all[n]); }
        }
      }
      return out;
    }
    for (var cx = x0; cx <= x1; cx++) {
      for (var cy = y0; cy <= y1; cy++) {
        var arr = this.cells[this.key(cx, cy)];
        if (!arr) continue;
        for (var i = 0; i < arr.length; i++) {
          var body = arr[i];
          if (!seen[body.id]) { seen[body.id] = true; out.push(body); }
        }
      }
    }
    return out;
  };
  SpatialHash.prototype.queryPoint = function (x, y, out) {
    out = out || [];
    var arr = this.cells[this.key(this.cellCoord(x), this.cellCoord(y))];
    if (arr) for (var i = 0; i < arr.length; i++) out.push(arr[i]);
    return out;
  };
  SpatialHash.prototype.queryCircle = function (x, y, radius, out) {
    return this.query(makeBounds(x - radius, y - radius, x + radius, y + radius), out);
  };
  // 產生所有候選配對（id 較小者在前，去重）
  SpatialHash.prototype.pairs = function () {
    var result = [];
    var seen = {};
    for (var k in this.cells) {
      if (!Object.prototype.hasOwnProperty.call(this.cells, k)) continue;
      var arr = this.cells[k];
      for (var i = 0; i < arr.length; i++) {
        for (var j = i + 1; j < arr.length; j++) {
          var a = arr[i], b = arr[j];
          if (a === b) continue;
          var lo = min(a.id, b.id), hi = max(a.id, b.id);
          var pk = lo + ':' + hi;
          if (seen[pk]) continue;
          seen[pk] = true;
          result.push(a.id < b.id ? [a, b] : [b, a]);
        }
      }
    }
    return result;
  };
  SpatialHash.prototype.rebuild = function (bodies, useSwept) {
    this.clear();
    for (var i = 0; i < bodies.length; i++) {
      var body = bodies[i];
      if (!body.enabled) continue;
      this.insert(body, useSwept ? body.getSweptBounds() : body.getBounds());
    }
  };
  SpatialHash.prototype.stats = function () {
    var maxCell = 0, total = 0;
    for (var k in this.cells) {
      if (!Object.prototype.hasOwnProperty.call(this.cells, k)) continue;
      maxCell = max(maxCell, this.cells[k].length);
      total += this.cells[k].length;
    }
    return {
      cellSize: this.cellSize, bodyCount: this.bodyCount,
      cellCount: this.cellCount, entries: total, maxCellOccupancy: maxCell
    };
  };

  // ---------- 關節 / 約束 ----------
  // 共通欄位：bodyA, bodyB（可為 null 表示錨定世界點）, anchorA/anchorB 本地錨點,
  // stiffness（0~1 位置修正比例）, enabled, collideConnected
  function Joint(type, opts) {
    opts = opts || {};
    this.id = nextJointId++;
    this.type = type;
    this.bodyA = opts.bodyA || opts.a || null;
    this.bodyB = opts.bodyB || opts.b || null;
    this.anchorA = opts.anchorA || { x: 0, y: 0 };
    this.anchorB = opts.anchorB || { x: 0, y: 0 };
    // 世界錨點（bodyB 為 null 時使用）
    this.worldAnchor = opts.worldAnchor || opts.anchor ||
      (this.bodyB ? null : { x: 0, y: 0 });
    this.stiffness = clamp(num(opts.stiffness, 1), 0, 1);
    this.enabled = opts.enabled !== false;
    this.collideConnected = !!opts.collideConnected;
    this.breakForce = opts.breakForce != null ? num(opts.breakForce, Infinity) : Infinity;
    this.broken = false;
    this.userData = opts.userData != null ? opts.userData : null;
    this.onBreak = typeof opts.onBreak === 'function' ? opts.onBreak : null;
    this.lastForce = 0;
  }
  Joint.prototype.anchorWorldA = function () {
    if (!this.bodyA) return this.worldAnchor || { x: 0, y: 0 };
    return this.bodyA.localToWorld(this.anchorA.x, this.anchorA.y);
  };
  Joint.prototype.anchorWorldB = function () {
    if (!this.bodyB) return this.worldAnchor || { x: 0, y: 0 };
    return this.bodyB.localToWorld(this.anchorB.x, this.anchorB.y);
  };
  Joint.prototype.currentDistance = function () {
    var pa = this.anchorWorldA(), pb = this.anchorWorldB();
    return dist(pa.x, pa.y, pb.x, pb.y);
  };
  // 依 invMass 比例把兩端沿 (dx,dy) 總修正量分配移動；回傳實際修正量大小
  Joint.prototype.applyPositional = function (dx, dy) {
    var invA = this.bodyA ? this.bodyA.invMass : 0;
    var invB = this.bodyB ? this.bodyB.invMass : 0;
    var invSum = invA + invB;
    if (invSum <= 0) return 0;
    // (dx,dy) 為由 A 指向 B 的待消除誤差：A 朝 B 移動、B 朝 A 移動
    if (this.bodyA && invA > 0) {
      this.bodyA.x += dx * (invA / invSum);
      this.bodyA.y += dy * (invA / invSum);
      this.bodyA.invalidateBounds();
      this.bodyA.wake();
    }
    if (this.bodyB && invB > 0) {
      this.bodyB.x -= dx * (invB / invSum);
      this.bodyB.y -= dy * (invB / invSum);
      this.bodyB.invalidateBounds();
      this.bodyB.wake();
    }
    return hypot(dx, dy);
  };
  Joint.prototype.checkBreak = function (forceEstimate) {
    this.lastForce = forceEstimate;
    if (!this.broken && forceEstimate > this.breakForce) {
      this.broken = true;
      this.enabled = false;
      if (this.onBreak) this.onBreak(this);
      return true;
    }
    return false;
  };
  Joint.prototype.solve = function (dt) { /* 子類覆寫 */ return 0; };

  // 距離關節：維持兩錨點距離 = length（剛性連桿）
  function DistanceJoint(opts) {
    Joint.call(this, 'distance', opts);
    this.length = opts && opts.length != null ? max(0, num(opts.length, 0)) :
      this.currentDistance();
    this.minLength = opts && opts.minLength != null ? num(opts.minLength, 0) : null;
    this.maxLength = opts && opts.maxLength != null ? num(opts.maxLength, 0) : null;
  }
  DistanceJoint.prototype = Object.create(Joint.prototype);
  DistanceJoint.prototype.constructor = DistanceJoint;
  DistanceJoint.prototype.solve = function (dt) {
    if (!this.enabled || this.broken) return 0;
    var pa = this.anchorWorldA(), pb = this.anchorWorldB();
    var dx = pb.x - pa.x, dy = pb.y - pa.y;
    var d = hypot(dx, dy);
    if (d < 1e-9) return 0;
    var target = this.length;
    if (this.minLength != null) target = max(target, this.minLength);
    if (this.maxLength != null) target = min(target, this.maxLength);
    var diff = (d - target) / d;
    var corrX = dx * diff * this.stiffness;
    var corrY = dy * diff * this.stiffness;
    var moved = this.applyPositional(corrX, corrY);
    // 移除沿連桿方向的相對速度（避免抖動累積）
    this.dampRelativeVelocity(dx / d, dy / d);
    this.checkBreak(abs(d - target) * 1000);
    return moved;
  };
  Joint.prototype.dampRelativeVelocity = function (nx, ny) {
    var va = this.bodyA ? { x: this.bodyA.vx, y: this.bodyA.vy } : { x: 0, y: 0 };
    var vb = this.bodyB ? { x: this.bodyB.vx, y: this.bodyB.vy } : { x: 0, y: 0 };
    var rel = (vb.x - va.x) * nx + (vb.y - va.y) * ny;
    var invA = this.bodyA ? this.bodyA.invMass : 0;
    var invB = this.bodyB ? this.bodyB.invMass : 0;
    var invSum = invA + invB;
    if (invSum <= 0) return;
    var impulse = -rel / invSum;
    if (this.bodyA && invA > 0) {
      this.bodyA.vx -= impulse * invA * nx;
      this.bodyA.vy -= impulse * invA * ny;
    }
    if (this.bodyB && invB > 0) {
      this.bodyB.vx += impulse * invB * nx;
      this.bodyB.vy += impulse * invB * ny;
    }
  };

  // 彈簧關節：虎克定律 + 阻尼，以力施加（需在積分前呼叫 applyForces）
  function SpringJoint(opts) {
    Joint.call(this, 'spring', opts);
    opts = opts || {};
    this.restLength = opts.restLength != null ? max(0, num(opts.restLength, 0)) :
      this.currentDistance();
    this.springK = num(opts.springK != null ? opts.springK : opts.k, 50);
    this.damping = num(opts.damping, 2);
    this.maxForce = opts.maxForce != null ? num(opts.maxForce, Infinity) : Infinity;
  }
  SpringJoint.prototype = Object.create(Joint.prototype);
  SpringJoint.prototype.constructor = SpringJoint;
  SpringJoint.prototype.applyForces = function (dt) {
    if (!this.enabled || this.broken) return 0;
    var pa = this.anchorWorldA(), pb = this.anchorWorldB();
    var dx = pb.x - pa.x, dy = pb.y - pa.y;
    var d = hypot(dx, dy);
    if (d < 1e-9) return 0;
    var nx = dx / d, ny = dy / d;
    var stretch = d - this.restLength;
    var va = this.bodyA ? this.bodyA.velocityAtPoint(pa.x, pa.y) : { x: 0, y: 0 };
    var vb = this.bodyB ? this.bodyB.velocityAtPoint(pb.x, pb.y) : { x: 0, y: 0 };
    var relVel = (vb.x - va.x) * nx + (vb.y - va.y) * ny;
    var force = this.springK * stretch + this.damping * relVel;
    force = clamp(force, -this.maxForce, this.maxForce);
    if (this.bodyA) this.bodyA.applyForceAtPoint(force * nx, force * ny, pa.x, pa.y);
    if (this.bodyB) this.bodyB.applyForceAtPoint(-force * nx, -force * ny, pb.x, pb.y);
    this.checkBreak(abs(force));
    return force;
  };
  SpringJoint.prototype.solve = function () { return 0; }; // 力型關節無位置修正
  SpringJoint.prototype.potentialEnergy = function () {
    var stretch = this.currentDistance() - this.restLength;
    return 0.5 * this.springK * stretch * stretch;
  };

  // 繩索：距離不可超過 maxLength（只拉不推）
  function RopeJoint(opts) {
    Joint.call(this, 'rope', opts);
    opts = opts || {};
    this.maxLength = opts.maxLength != null ? max(0, num(opts.maxLength, 0)) :
      (opts.length != null ? num(opts.length, 0) : this.currentDistance());
    this.slack = 0;
  }
  RopeJoint.prototype = Object.create(Joint.prototype);
  RopeJoint.prototype.constructor = RopeJoint;
  RopeJoint.prototype.solve = function () {
    if (!this.enabled || this.broken) return 0;
    var pa = this.anchorWorldA(), pb = this.anchorWorldB();
    var dx = pb.x - pa.x, dy = pb.y - pa.y;
    var d = hypot(dx, dy);
    this.slack = max(0, this.maxLength - d);
    if (d <= this.maxLength || d < 1e-9) return 0;
    var diff = (d - this.maxLength) / d;
    var moved = this.applyPositional(dx * diff * this.stiffness,
                                     dy * diff * this.stiffness);
    // 繩子繃緊時移除向外相對速度
    var nx = dx / d, ny = dy / d;
    var va = this.bodyA || { vx: 0, vy: 0 };
    var vb = this.bodyB || { vx: 0, vy: 0 };
    var rel = (vb.vx - va.vx) * nx + (vb.vy - va.vy) * ny;
    if (rel > 0) this.dampRelativeVelocity(nx, ny);
    this.checkBreak((d - this.maxLength) * 1000);
    return moved;
  };
  RopeJoint.prototype.isTaut = function () {
    return this.currentDistance() >= this.maxLength - 1e-6;
  };

  // 釘 / 錨點關節：兩錨點重合（可旋轉的鉸鏈，位置版）
  function PinJoint(opts) {
    Joint.call(this, 'pin', opts);
    opts = opts || {};
    if (opts.anchor && !opts.anchorA && !opts.anchorB) {
      // 以世界錨點換算兩端本地錨點
      if (this.bodyA) this.anchorA = this.bodyA.worldToLocal(opts.anchor.x, opts.anchor.y);
      if (this.bodyB) this.anchorB = this.bodyB.worldToLocal(opts.anchor.x, opts.anchor.y);
      if (!this.bodyB) this.worldAnchor = { x: opts.anchor.x, y: opts.anchor.y };
    }
    this.motorSpeed = num(opts.motorSpeed, 0);
    this.motorEnabled = !!opts.motorEnabled;
    this.maxMotorTorque = num(opts.maxMotorTorque, Infinity);
    this.angleLimits = opts.angleLimits || null; // {min,max} 相對角度
    this.referenceAngle = this.relativeAngle();
  }
  PinJoint.prototype = Object.create(Joint.prototype);
  PinJoint.prototype.constructor = PinJoint;
  PinJoint.prototype.relativeAngle = function () {
    var aa = this.bodyA ? this.bodyA.angle : 0;
    var ab = this.bodyB ? this.bodyB.angle : 0;
    return angleWrap(ab - aa);
  };
  PinJoint.prototype.solve = function (dt) {
    if (!this.enabled || this.broken) return 0;
    var pa = this.anchorWorldA(), pb = this.anchorWorldB();
    var dx = (pb.x - pa.x) * this.stiffness;
    var dy = (pb.y - pa.y) * this.stiffness;
    var moved = this.applyPositional(dx, dy);
    // 馬達：驅動相對角速度
    if (this.motorEnabled && dt > 0) {
      var wa = this.bodyA ? this.bodyA.angularVelocity : 0;
      var wb = this.bodyB ? this.bodyB.angularVelocity : 0;
      var err = this.motorSpeed - (wb - wa);
      var invIA = this.bodyA ? this.bodyA.invInertia : 0;
      var invIB = this.bodyB ? this.bodyB.invInertia : 0;
      var invSum = invIA + invIB;
      if (invSum > 0) {
        var imp = clamp(err / invSum, -this.maxMotorTorque * dt,
                        this.maxMotorTorque * dt);
        if (this.bodyA) this.bodyA.angularVelocity -= imp * invIA;
        if (this.bodyB) this.bodyB.angularVelocity += imp * invIB;
      }
    }
    // 角度限制
    if (this.angleLimits) {
      var rel = angleWrap(this.relativeAngle() - this.referenceAngle);
      if (rel < this.angleLimits.min && this.bodyB && this.bodyB.invInertia > 0) {
        this.bodyB.angle += (this.angleLimits.min - rel) * this.stiffness;
        if (this.bodyB.angularVelocity < 0) this.bodyB.angularVelocity = 0;
      } else if (rel > this.angleLimits.max && this.bodyB &&
                 this.bodyB.invInertia > 0) {
        this.bodyB.angle += (this.angleLimits.max - rel) * this.stiffness;
        if (this.bodyB.angularVelocity > 0) this.bodyB.angularVelocity = 0;
      }
    }
    this.checkBreak(hypot(dx, dy) * 1000);
    return moved;
  };

  // 角度約束（lite）：限制單一剛體角度範圍或維持目標角度
  function AngleConstraint(opts) {
    Joint.call(this, 'angle', opts);
    opts = opts || {};
    this.body = opts.body || this.bodyA;
    this.minAngle = opts.minAngle != null ? num(opts.minAngle, -Infinity) : -Infinity;
    this.maxAngle = opts.maxAngle != null ? num(opts.maxAngle, Infinity) : Infinity;
    this.targetAngle = opts.targetAngle != null ? num(opts.targetAngle, 0) : null;
    this.angularStiffness = clamp(num(opts.angularStiffness, 0.2), 0, 1);
  }
  AngleConstraint.prototype = Object.create(Joint.prototype);
  AngleConstraint.prototype.constructor = AngleConstraint;
  AngleConstraint.prototype.solve = function () {
    if (!this.enabled || this.broken || !this.body) return 0;
    var body = this.body;
    var before = body.angle;
    if (this.targetAngle != null) {
      body.angle = angleLerp(body.angle, this.targetAngle, this.angularStiffness);
      body.angularVelocity *= (1 - this.angularStiffness);
    }
    if (body.angle < this.minAngle) {
      body.angle = this.minAngle;
      if (body.angularVelocity < 0) body.angularVelocity = 0;
    }
    if (body.angle > this.maxAngle) {
      body.angle = this.maxAngle;
      if (body.angularVelocity > 0) body.angularVelocity = 0;
    }
    if (body.angle !== before) body.invalidateBounds();
    return abs(body.angle - before);
  };

  // 焊接關節：相對位置與角度完全固定
  function WeldJoint(opts) {
    Joint.call(this, 'weld', opts);
    this.relX = 0; this.relY = 0; this.relAngle = 0;
    if (this.bodyA && this.bodyB) {
      var local = this.bodyA.worldToLocal(this.bodyB.x, this.bodyB.y);
      this.relX = local.x; this.relY = local.y;
      this.relAngle = angleWrap(this.bodyB.angle - this.bodyA.angle);
    }
  }
  WeldJoint.prototype = Object.create(Joint.prototype);
  WeldJoint.prototype.constructor = WeldJoint;
  WeldJoint.prototype.solve = function () {
    if (!this.enabled || this.broken || !this.bodyA || !this.bodyB) return 0;
    var target = this.bodyA.localToWorld(this.relX, this.relY);
    var dx = (this.bodyB.x - target.x) * this.stiffness;
    var dy = (this.bodyB.y - target.y) * this.stiffness;
    var moved = this.applyPositional(dx, dy);
    var targetAngle = this.bodyA.angle + this.relAngle;
    this.bodyB.angle = angleLerp(this.bodyB.angle, targetAngle, this.stiffness);
    this.bodyB.angularVelocity = lerp(this.bodyB.angularVelocity,
                                      this.bodyA.angularVelocity, this.stiffness);
    this.bodyB.invalidateBounds();
    return moved;
  };

  // 滑鼠/拖曳關節：以彈簧把剛體拉向目標點（編輯器拖曳、抓取）
  function MouseJoint(opts) {
    Joint.call(this, 'mouse', opts);
    opts = opts || {};
    this.body = opts.body || this.bodyA;
    this.targetX = num(opts.targetX, this.body ? this.body.x : 0);
    this.targetY = num(opts.targetY, this.body ? this.body.y : 0);
    this.springK = num(opts.springK, 300);
    this.damping = num(opts.damping, 20);
    this.maxForce = opts.maxForce != null ? num(opts.maxForce, Infinity) :
      (this.body ? this.body.mass * 5000 : Infinity);
  }
  MouseJoint.prototype = Object.create(Joint.prototype);
  MouseJoint.prototype.constructor = MouseJoint;
  MouseJoint.prototype.setTarget = function (x, y) {
    this.targetX = num(x, this.targetX);
    this.targetY = num(y, this.targetY);
    if (this.body) this.body.wake();
  };
  MouseJoint.prototype.applyForces = function () {
    if (!this.enabled || this.broken || !this.body) return 0;
    var body = this.body;
    var fx = (this.targetX - body.x) * this.springK - body.vx * this.damping;
    var fy = (this.targetY - body.y) * this.springK - body.vy * this.damping;
    var fLen = hypot(fx, fy);
    if (fLen > this.maxForce && fLen > 0) {
      fx *= this.maxForce / fLen;
      fy *= this.maxForce / fLen;
    }
    body.applyForce(fx * body.mass / 10, fy * body.mass / 10);
    return fLen;
  };
  MouseJoint.prototype.solve = function () { return 0; };

  var JOINT_TYPES = {
    distance: DistanceJoint, spring: SpringJoint, rope: RopeJoint,
    pin: PinJoint, anchor: PinJoint, angle: AngleConstraint,
    weld: WeldJoint, mouse: MouseJoint
  };
  function createJoint(type, opts) {
    var Ctor = JOINT_TYPES[type];
    if (!Ctor) throw new Error('未知關節類型：' + type);
    return new Ctor(opts || {});
  }

  // ---------- 力場（風 / 浮力 / 重力井 / 阻力區 / 輸送帶） ----------
  // type: 'wind'|'buoyancy'|'gravityWell'|'drag'|'conveyor'|'vortex'|'uniform'
  function ForceField(opts) {
    opts = opts || {};
    this.id = nextFieldId++;
    this.type = opts.type || 'wind';
    this.name = opts.name || '';
    // 作用範圍：bounds 或圓（center+radius），皆無則全域
    this.bounds = opts.bounds || null;
    this.x = num(opts.x, 0);
    this.y = num(opts.y, 0);
    this.radius = opts.radius != null ? num(opts.radius, 0) : 0;
    this.fx = num(opts.fx, 0);
    this.fy = num(opts.fy, 0);
    this.strength = num(opts.strength, 1000);
    this.damping = num(opts.damping, 1);       // drag 區速度衰減率
    this.density = num(opts.density, 1);       // buoyancy 流體密度
    this.surfaceY = opts.surfaceY != null ? num(opts.surfaceY, 0) : null;
    this.beltVx = num(opts.beltVx, 0);         // conveyor 帶速
    this.beltVy = num(opts.beltVy, 0);
    this.grip = clamp(num(opts.grip, 8), 0, 60); // conveyor 抓力（1/s）
    this.falloff = opts.falloff || 'inverseSquare'; // gravityWell 衰減
    this.minDistance = max(1, num(opts.minDistance, 24));
    this.layerMask = opts.layerMask != null ? (opts.layerMask | 0) : LAYERS.all;
    this.enabled = opts.enabled !== false;
    this.userData = opts.userData != null ? opts.userData : null;
  }
  ForceField.prototype.contains = function (x, y) {
    if (this.bounds) return boundsContainsPoint(this.bounds, x, y);
    if (this.radius > 0) return dist2(this.x, this.y, x, y) <= this.radius * this.radius;
    return true;
  };
  ForceField.prototype.affects = function (body) {
    if (!this.enabled || body.type !== 'dynamic' || body.sleeping) return false;
    if ((body.layer & this.layerMask) === 0) return false;
    return this.contains(body.x, body.y);
  };
  // 對單一剛體施加本場的力/加速度；gravity 為世界重力（浮力計算用）
  ForceField.prototype.apply = function (body, dt, gravityX, gravityY) {
    if (!this.affects(body)) return false;
    var m = body.mass;
    switch (this.type) {
      case 'wind':
      case 'uniform':
        body.applyForce(this.fx * m, this.fy * m);
        return true;
      case 'drag': {
        // 指數衰減速度；同時給予輕微角阻尼
        var k = Math.exp(-this.damping * dt);
        body.vx *= k; body.vy *= k;
        body.angularVelocity *= k;
        return true;
      }
      case 'buoyancy': {
        // 依浸沒比例計算浮力（與重力反向）+ 水中阻力
        var bounds = body.getBounds();
        var surface = this.surfaceY != null ? this.surfaceY :
          (this.bounds ? this.bounds.minY : body.y);
        var submerged = clamp((bounds.maxY - surface) /
                              max(1, bounds.maxY - bounds.minY), 0, 1);
        if (submerged <= 0) return false;
        var lift = this.density * submerged;
        body.applyForce(-gravityX * m * lift, -gravityY * m * lift);
        var dk = Math.exp(-this.damping * submerged * dt);
        body.vx *= dk; body.vy *= dk;
        body.angularVelocity *= Math.exp(-2 * submerged * dt);
        // 浮力扶正：圓/多邊形緩慢回正
        if (!body.fixedRotation) {
          body.applyTorque(-angleWrap(body.angle) * m * 200 * submerged);
        }
        return true;
      }
      case 'gravityWell': {
        var dx = this.x - body.x, dy = this.y - body.y;
        var d = max(this.minDistance, hypot(dx, dy));
        var mag;
        if (this.falloff === 'linear') {
          mag = this.strength * clamp(1 - d / max(1, this.radius || d), 0, 1);
        } else if (this.falloff === 'inverse') {
          mag = this.strength / d * 100;
        } else if (this.falloff === 'constant') {
          mag = this.strength;
        } else {
          mag = this.strength * 10000 / (d * d);
        }
        var n = {};
        normalizeInto(dx, dy, n);
        body.applyForce(n.x * mag * m, n.y * mag * m);
        return true;
      }
      case 'vortex': {
        var vx2 = body.x - this.x, vy2 = body.y - this.y;
        var dd = max(this.minDistance, hypot(vx2, vy2));
        // 切線方向（逆時針為正 strength）
        var tx = -vy2 / dd, ty = vx2 / dd;
        var vmag = this.strength * 100 / dd;
        body.applyForce(tx * vmag * m, ty * vmag * m);
        return true;
      }
      case 'conveyor': {
        // 把水平/垂直速度拉向帶速（只作用於接觸帶面的剛體由呼叫端決定範圍）
        var blend = clamp(this.grip * dt, 0, 1);
        body.vx = lerp(body.vx, this.beltVx, blend);
        if (this.beltVy !== 0) body.vy = lerp(body.vy, this.beltVy, blend);
        return true;
      }
      default:
        return false;
    }
  };

  // ---------- World ----------
  // opts: {gravityX, gravityY | gravity, cellSize, substeps, solverIterations,
  //        timeScale, sleepSpeed, sleepTime, restitutionThreshold,
  //        positionalPercent, slop, enableSleep, sweptThreshold}
  function World(opts) {
    opts = opts || {};
    this.gravityX = num(opts.gravityX, 0);
    this.gravityY = opts.gravityY != null ? num(opts.gravityY, 980) :
      (opts.gravity != null ? num(opts.gravity, 980) : 980);
    this.bodies = [];
    this.joints = [];
    this.forceFields = [];
    this.hash = new SpatialHash(num(opts.cellSize, 128));
    this.substeps = max(1, Math.floor(num(opts.substeps, 1)));
    this.solverIterations = max(1, Math.floor(num(opts.solverIterations, 4)));
    this.timeScale = num(opts.timeScale, 1);
    this.time = 0;
    this.stepCount = 0;
    this.enableSleep = opts.enableSleep !== false;
    this.sleepSpeed = num(opts.sleepSpeed, 8);       // px/s 以下視為靜止
    this.sleepAngularSpeed = num(opts.sleepAngularSpeed, 0.15);
    this.sleepTime = num(opts.sleepTime, 0.6);       // 靜止持續秒數後睡眠
    this.restitutionThreshold = num(opts.restitutionThreshold, 40);
    this.positionalPercent = clamp(num(opts.positionalPercent, 0.8), 0, 1);
    this.slop = num(opts.slop, 0.01);
    // 單步位移超過此倍數的最小半徑時啟用掃掠（bullet 恆啟用）
    this.sweptFactor = num(opts.sweptFactor, 0.5);
    this._contactMap = {};   // "loId:hiId" -> contact record（begin/end 追蹤）
    this._listeners = { collide: [], beginContact: [], endContact: [], sensor: [] };
    this.stats = {
      pairsChecked: 0, contacts: 0, sensorOverlaps: 0,
      bodiesAwake: 0, bodiesSleeping: 0, jointsSolved: 0,
      lastStepMs: 0, broadphasePairs: 0
    };
    this.paused = false;
  }
  World.prototype.setGravity = function (gx, gy) {
    if (gy == null) { this.gravityX = 0; this.gravityY = num(gx, 980); }
    else { this.gravityX = num(gx, 0); this.gravityY = num(gy, 980); }
    this.wakeAll();
    return this;
  };
  World.prototype.setTimeScale = function (scale) {
    this.timeScale = clamp(num(scale, 1), 0, 10);
    return this;
  };
  World.prototype.addBody = function (body) {
    if (!body) return body;
    if (body.world && body.world !== this) body.world.removeBody(body);
    if (this.bodies.indexOf(body) < 0) this.bodies.push(body);
    body.world = this;
    return body;
  };
  World.prototype.removeBody = function (body) {
    var idx = this.bodies.indexOf(body);
    if (idx >= 0) this.bodies.splice(idx, 1);
    if (body.world === this) body.world = null;
    // 移除相關關節與接觸紀錄
    this.joints = this.joints.filter(function (j) {
      return j.bodyA !== body && j.bodyB !== body && j.body !== body;
    });
    for (var k in this._contactMap) {
      if (!Object.prototype.hasOwnProperty.call(this._contactMap, k)) continue;
      var rec = this._contactMap[k];
      if (rec.a === body || rec.b === body) delete this._contactMap[k];
    }
    return body;
  };
  World.prototype.clearBodies = function () {
    for (var i = 0; i < this.bodies.length; i++) this.bodies[i].world = null;
    this.bodies = [];
    this.joints = [];
    this._contactMap = {};
  };
  World.prototype.addJoint = function (joint) {
    if (joint && this.joints.indexOf(joint) < 0) this.joints.push(joint);
    return joint;
  };
  World.prototype.removeJoint = function (joint) {
    var idx = this.joints.indexOf(joint);
    if (idx >= 0) this.joints.splice(idx, 1);
    return joint;
  };
  World.prototype.addForceField = function (field) {
    if (field && this.forceFields.indexOf(field) < 0) this.forceFields.push(field);
    return field;
  };
  World.prototype.removeForceField = function (field) {
    var idx = this.forceFields.indexOf(field);
    if (idx >= 0) this.forceFields.splice(idx, 1);
    return field;
  };
  World.prototype.on = function (event, fn) {
    if (!this._listeners[event]) this._listeners[event] = [];
    this._listeners[event].push(fn);
    return this;
  };
  World.prototype.off = function (event, fn) {
    var arr = this._listeners[event];
    if (!arr) return this;
    var idx = arr.indexOf(fn);
    if (idx >= 0) arr.splice(idx, 1);
    return this;
  };
  // 便利註冊：onCollide(fn(manifold)) 每步接觸觸發；
  // onBeginContact / onEndContact 僅在接觸開始/結束時觸發
  World.prototype.onCollide = function (fn) { return this.on('collide', fn); };
  World.prototype.onBeginContact = function (fn) { return this.on('beginContact', fn); };
  World.prototype.onEndContact = function (fn) { return this.on('endContact', fn); };
  World.prototype.onSensor = function (fn) { return this.on('sensor', fn); };
  World.prototype._emit = function (event, payload) {
    var arr = this._listeners[event];
    if (!arr) return;
    for (var i = 0; i < arr.length; i++) arr[i](payload);
  };
  World.prototype.wakeAll = function () {
    for (var i = 0; i < this.bodies.length; i++) this.bodies[i].wake();
  };
  World.prototype.bodyCount = function () { return this.bodies.length; };
  World.prototype.findBodyByName = function (name) {
    for (var i = 0; i < this.bodies.length; i++) {
      if (this.bodies[i].name === name) return this.bodies[i];
    }
    return null;
  };
  World.prototype.bodiesByType = function (type) {
    return this.bodies.filter(function (b) { return b.type === type; });
  };

  // 單向平台過濾：oneWay 剛體只在對方由上方落下時碰撞
  World.prototype._passesOneWay = function (a, b) {
    // 回傳 true 表示允許碰撞
    var platform = null, other = null;
    if (a.oneWay && !b.oneWay) { platform = a; other = b; }
    else if (b.oneWay && !a.oneWay) { platform = b; other = a; }
    else if (a.oneWay && b.oneWay) return false;
    else return true;
    if (other.type === 'static') return false;
    if (this.time < other.dropThroughUntil) return false;
    // 對方上一幀底部需在平台頂部附近或之上，且正在下落（或靜止站立）
    var otherPrevBottom = other.prevY + other.halfHeight;
    var platformTop = platform.y - platform.halfHeight;
    var tolerance = max(8, abs(other.vy) * (1 / 60) + 2);
    if (otherPrevBottom > platformTop + tolerance) return false;
    if (other.vy < -1) return false; // 上升中穿越
    return true;
  };
  World.prototype._shouldCollide = function (a, b) {
    if (!a.enabled || !b.enabled) return false;
    if (a === b) return false;
    if (a.type !== 'dynamic' && b.type !== 'dynamic') return false;
    if (a.sleeping && b.sleeping) return false;
    if (!a.canCollideWith(b)) return false;
    // 關節相連且未允許碰撞者跳過
    for (var i = 0; i < this.joints.length; i++) {
      var j = this.joints[i];
      if (j.collideConnected) continue;
      if ((j.bodyA === a && j.bodyB === b) ||
          (j.bodyA === b && j.bodyB === a)) return false;
    }
    return this._passesOneWay(a, b);
  };

  World.prototype.step = function (dt) {
    if (this.paused) return;
    dt = num(dt, 1 / 60) * this.timeScale;
    if (dt <= 0) return;
    // 夾住異常大的 dt，避免爆炸（分頁切換回來等）
    dt = min(dt, 1 / 20);
    var start = (typeof performance !== 'undefined' && performance.now) ?
      performance.now() : Date.now();
    var subDt = dt / this.substeps;
    this.stats.pairsChecked = 0;
    this.stats.contacts = 0;
    this.stats.sensorOverlaps = 0;
    this.stats.broadphasePairs = 0;
    this.stats.jointsSolved = 0;
    for (var s = 0; s < this.substeps; s++) {
      this._substep(subDt);
    }
    this.time += dt;
    this.stepCount++;
    var awake = 0, sleeping = 0;
    for (var i = 0; i < this.bodies.length; i++) {
      if (this.bodies[i].type !== 'dynamic') continue;
      if (this.bodies[i].sleeping) sleeping++; else awake++;
    }
    this.stats.bodiesAwake = awake;
    this.stats.bodiesSleeping = sleeping;
    var end = (typeof performance !== 'undefined' && performance.now) ?
      performance.now() : Date.now();
    this.stats.lastStepMs = end - start;
  };

  World.prototype._substep = function (dt) {
    var i, body;
    // 1) 記錄前一位置、重置接觸旗標
    for (i = 0; i < this.bodies.length; i++) {
      body = this.bodies[i];
      body.prevX = body.x; body.prevY = body.y;
      body.prevAngle = body.angle;
      body.grounded = false;
      body.groundBody = null;
      body.touchingLeft = false;
      body.touchingRight = false;
      body.touchingCeiling = false;
      body.contacts.length = 0;
    }
    // 2) 移動平台承載：站在 kinematic 平台上的動態剛體先跟隨平台位移
    this._carryRiders(dt);
    // 3) 力型關節（彈簧/拖曳）與力場施力
    for (i = 0; i < this.joints.length; i++) {
      var joint = this.joints[i];
      if (joint.enabled && typeof joint.applyForces === 'function') {
        joint.applyForces(dt);
      }
    }
    for (i = 0; i < this.forceFields.length; i++) {
      var field = this.forceFields[i];
      if (!field.enabled) continue;
      for (var j = 0; j < this.bodies.length; j++) {
        field.apply(this.bodies[j], dt, this.gravityX, this.gravityY);
      }
    }
    // 4) 積分速度與位置（semi-implicit Euler）
    for (i = 0; i < this.bodies.length; i++) {
      this._integrate(this.bodies[i], dt);
    }
    // 5) Broadphase：空間雜湊重建（高速物體用掃掠 bounds）
    this.hash.rebuild(this.bodies, true);
    var pairs = this.hash.pairs();
    this.stats.broadphasePairs += pairs.length;
    // 6) Narrowphase 收集接觸（含掃掠防穿透）
    var manifolds = [];
    for (i = 0; i < pairs.length; i++) {
      var a = pairs[i][0], b = pairs[i][1];
      if (!this._shouldCollide(a, b)) continue;
      this.stats.pairsChecked++;
      var m = this._detectContact(a, b);
      if (m) manifolds.push(m);
    }
    // 7) 求解：速度衝量 + 位置修正 + 關節迭代
    for (var iter = 0; iter < this.solverIterations; iter++) {
      for (i = 0; i < manifolds.length; i++) {
        if (!manifolds[i].isSensor) this._solveVelocity(manifolds[i], iter === 0);
      }
      for (i = 0; i < this.joints.length; i++) {
        if (this.joints[i].enabled) {
          this.joints[i].solve(dt);
          if (iter === 0) this.stats.jointsSolved++;
        }
      }
    }
    for (i = 0; i < manifolds.length; i++) {
      if (!manifolds[i].isSensor) this._solvePosition(manifolds[i]);
    }
    // 8) 接觸旗標、事件（begin/end）、睡眠更新
    this._processContacts(manifolds, dt);
    this._updateSleep(dt);
    // 9) 清除累積力
    for (i = 0; i < this.bodies.length; i++) {
      body = this.bodies[i];
      body.forceX = 0; body.forceY = 0; body.torque = 0;
    }
  };

  World.prototype._carryRiders = function (dt) {
    // 利用上一子步的 groundBody 關係：本子步開始時旗標已被重置，
    // 故改用 _riders 快取（_processContacts 維護）
    if (!this._riders) return;
    for (var i = 0; i < this._riders.length; i++) {
      var rider = this._riders[i].rider;
      var platform = this._riders[i].platform;
      if (rider.type !== 'dynamic' || platform.type !== 'kinematic') continue;
      if (this.bodies.indexOf(rider) < 0 || this.bodies.indexOf(platform) < 0) continue;
      rider.x += platform.vx * dt;
      rider.y += platform.vy * dt;
      rider.invalidateBounds();
      rider.wake();
    }
  };

  World.prototype._integrate = function (body, dt) {
    if (!body.enabled) return;
    if (body.type === 'static') return;
    if (body.type === 'kinematic') {
      body.x += body.vx * dt;
      body.y += body.vy * dt;
      body.angle += body.angularVelocity * dt;
      body.invalidateBounds();
      return;
    }
    if (body.sleeping) return;
    // 重力 + 外力
    var ax = this.gravityX * body.gravityScale + body.forceX * body.invMass;
    var ay = this.gravityY * body.gravityScale + body.forceY * body.invMass;
    body.vx += ax * dt;
    body.vy += ay * dt;
    if (!body.fixedRotation) {
      body.angularVelocity += body.torque * body.invInertia * dt;
    }
    // 阻尼（指數形式，與 dt 無關）
    if (body.linearDamping > 0) {
      var ld = Math.exp(-body.linearDamping * dt);
      body.vx *= ld; body.vy *= ld;
    }
    if (body.angularDamping > 0 && !body.fixedRotation) {
      body.angularVelocity *= Math.exp(-body.angularDamping * dt);
    }
    if (body.maxSpeed > 0) {
      var sp = body.speed();
      if (sp > body.maxSpeed) {
        body.vx *= body.maxSpeed / sp;
        body.vy *= body.maxSpeed / sp;
      }
    }
    body.x += body.vx * dt;
    body.y += body.vy * dt;
    if (!body.fixedRotation) body.angle += body.angularVelocity * dt;
    body.invalidateBounds();
  };

  World.prototype._detectContact = function (a, b) {
    var needSwept = a.bullet || b.bullet ||
      this._isFast(a) || this._isFast(b);
    if (needSwept) {
      // 上一位置分離、現在卻可能已穿越中心：掃掠結果優先於離散重疊，
      // 否則高速物體會被位置修正從錯誤的一側推出（穿牆）
      var prevOverlap =
        abs(b.prevX - a.prevX) < a.halfWidth + b.halfWidth &&
        abs(b.prevY - a.prevY) < a.halfHeight + b.halfHeight;
      if (!prevOverlap) {
        var swept = sweptCollide(a, b);
        if (swept && swept.toi != null && swept.toi >= 0 && swept.toi <= 1) {
          this._applySweptPosition(swept);
          swept.penetration = 0.01;
          return swept;
        }
      }
    }
    return collideBodies(a, b);
  };
  World.prototype._isFast = function (body) {
    if (body.type !== 'dynamic') return false;
    var moveX = abs(body.x - body.prevX);
    var moveY = abs(body.y - body.prevY);
    var threshold = min(body.halfWidth, body.halfHeight) * this.sweptFactor;
    return moveX > threshold || moveY > threshold;
  };
  World.prototype._applySweptPosition = function (m) {
    var a = m.a, b = m.b, toi = clamp(m.toi, 0, 1);
    // 相對位移分配：只移動動態端（雙動態時依 invMass 分配）
    var relX = (a.x - a.prevX) - (b.x - b.prevX);
    var relY = (a.y - a.prevY) - (b.y - b.prevY);
    var invA = a.invMass, invB = b.invMass;
    var invSum = invA + invB;
    if (invSum <= 0) return;
    // 需要把相對位置退回 (1-toi) 的相對位移
    var backX = relX * (1 - toi), backY = relY * (1 - toi);
    if (invA > 0) {
      a.x -= backX * (invA / invSum);
      a.y -= backY * (invA / invSum);
      a.invalidateBounds();
    }
    if (invB > 0) {
      b.x += backX * (invB / invSum);
      b.y += backY * (invB / invSum);
      b.invalidateBounds();
    }
  };

  // 速度求解：法線衝量（彈性）+ 切線衝量（靜/動摩擦）
  World.prototype._solveVelocity = function (m, firstIteration) {
    var a = m.a, b = m.b;
    var nx = m.normalX, ny = m.normalY;
    var invMassSum = a.invMass + b.invMass;
    if (invMassSum <= 0) return;
    var rvx = b.vx - a.vx, rvy = b.vy - a.vy;
    var velAlongNormal = rvx * nx + rvy * ny;
    if (velAlongNormal > 0 && m.toi == null) {
      // 正在分離：仍需摩擦（站立滑動），但不施加法線衝量
      if (velAlongNormal > 1) return;
    }
    var restitution = max(a.restitution, b.restitution);
    // 低速接觸不彈跳，避免抖動
    if (abs(velAlongNormal) < this.restitutionThreshold) restitution = 0;
    if (!firstIteration) restitution = 0;
    var jImpulse = -(1 + restitution) * velAlongNormal / invMassSum;
    if (jImpulse < 0) jImpulse = 0;
    a.vx -= jImpulse * a.invMass * nx;
    a.vy -= jImpulse * a.invMass * ny;
    b.vx += jImpulse * b.invMass * nx;
    b.vy += jImpulse * b.invMass * ny;
    m.normalImpulse = jImpulse;
    m.impactSpeed = abs(velAlongNormal);
    // 摩擦
    rvx = b.vx - a.vx; rvy = b.vy - a.vy;
    // 站在 kinematic 平台上時位移已由承載（carry）處理，摩擦不再重複
    // 把平台速度灌進乘客，否則乘客會以兩倍速度被甩出平台
    if (abs(ny) > 0.5) {
      if (a.type === 'kinematic' && b.type === 'dynamic') { rvx = b.vx; rvy = b.vy - a.vy; }
      if (b.type === 'kinematic' && a.type === 'dynamic') { rvx = -a.vx; rvy = b.vy - a.vy; }
    }
    var tx = -ny, ty = nx;
    var velAlongTangent = rvx * tx + rvy * ty;
    var jt = -velAlongTangent / invMassSum;
    var muStatic = Math.sqrt(a.staticFriction * b.staticFriction);
    var muDynamic = Math.sqrt(a.friction * b.friction);
    var maxStatic = jImpulse * muStatic;
    var frictionImpulse;
    if (abs(jt) <= maxStatic) {
      frictionImpulse = jt; // 靜摩擦：完全抵銷切線相對速度
      m.frictionMode = 'static';
    } else {
      // 摩擦衝量方向與 jt 相同，但大小受動摩擦上限限制
      frictionImpulse = sign(jt) * jImpulse * muDynamic;
      m.frictionMode = 'dynamic';
    }
    a.vx -= frictionImpulse * a.invMass * tx;
    a.vy -= frictionImpulse * a.invMass * ty;
    b.vx += frictionImpulse * b.invMass * tx;
    b.vy += frictionImpulse * b.invMass * ty;
    m.frictionImpulse = frictionImpulse;
    // 接觸使睡眠中的動態剛體醒來（衝擊夠大時）
    if (jImpulse > 0.01) {
      if (a.sleeping && a.type === 'dynamic') a.wake();
      if (b.sleeping && b.type === 'dynamic') b.wake();
    }
  };

  // 位置修正：依 invMass 比例推出穿透（保留 slop）
  World.prototype._solvePosition = function (m) {
    var a = m.a, b = m.b;
    var invMassSum = a.invMass + b.invMass;
    if (invMassSum <= 0) return;
    var correctionMag = max(m.penetration - this.slop, 0) /
      invMassSum * this.positionalPercent;
    var cx = correctionMag * m.normalX;
    var cy = correctionMag * m.normalY;
    a.x -= cx * a.invMass;
    a.y -= cy * a.invMass;
    b.x += cx * b.invMass;
    b.y += cy * b.invMass;
    a.invalidateBounds();
    b.invalidateBounds();
  };

  World.prototype._processContacts = function (manifolds, dt) {
    var seenKeys = {};
    var riders = [];
    for (var i = 0; i < manifolds.length; i++) {
      var m = manifolds[i];
      var a = m.a, b = m.b;
      var key = min(a.id, b.id) + ':' + max(a.id, b.id);
      seenKeys[key] = true;
      var isNew = !this._contactMap[key];
      this._contactMap[key] = { a: a, b: b, manifold: m, time: this.time };
      if (m.isSensor) {
        this.stats.sensorOverlaps++;
        if (isNew) this._emit('sensor', m);
      } else {
        this.stats.contacts++;
      }
      // 記錄每顆剛體的接觸與方向旗標
      this._recordContactFor(a, b, m.normalX, m.normalY, m);
      this._recordContactFor(b, a, -m.normalX, -m.normalY, m);
      if (a.groundBody === b && b.type === 'kinematic') {
        riders.push({ rider: a, platform: b });
      }
      if (b.groundBody === a && a.type === 'kinematic') {
        riders.push({ rider: b, platform: a });
      }
      this._emit('collide', m);
      if (a.onCollide) a.onCollide(b, m);
      if (b.onCollide) b.onCollide(a, flipManifold(m));
      if (isNew) this._emit('beginContact', m);
    }
    // 結束的接觸
    for (var k in this._contactMap) {
      if (!Object.prototype.hasOwnProperty.call(this._contactMap, k)) continue;
      if (!seenKeys[k]) {
        var rec = this._contactMap[k];
        delete this._contactMap[k];
        this._emit('endContact', rec.manifold);
      }
    }
    this._riders = riders;
  };
  // normal 為「由 other 指向 body」的反方向定義：
  // 此處傳入 normalX/Y 為由 body 指向 other 的法線
  World.prototype._recordContactFor = function (body, other, nx, ny, m) {
    body.contacts.push({
      other: other, normalX: nx, normalY: ny,
      penetration: m.penetration, isSensor: m.isSensor,
      contactX: m.contactX, contactY: m.contactY
    });
    if (m.isSensor) return;
    // other 在 body 下方（法線指向下方）=> 站在地面上
    if (ny > 0.5) {
      body.grounded = true;
      body.groundBody = other;
      body.groundNormalX = -nx;
      body.groundNormalY = -ny;
    } else if (ny < -0.5) {
      body.touchingCeiling = true;
    }
    if (nx > 0.5) { body.touchingRight = true; body.wallNormalX = -nx; }
    if (nx < -0.5) { body.touchingLeft = true; body.wallNormalX = -nx; }
  };

  World.prototype._updateSleep = function (dt) {
    if (!this.enableSleep) return;
    for (var i = 0; i < this.bodies.length; i++) {
      var body = this.bodies[i];
      if (body.type !== 'dynamic' || !body.allowSleep || body.sleeping) continue;
      if (body.speed() < this.sleepSpeed &&
          abs(body.angularVelocity) < this.sleepAngularSpeed &&
          body.grounded) {
        body.sleepTimer += dt;
        if (body.sleepTimer >= this.sleepTime) body.sleep();
      } else {
        body.sleepTimer = 0;
      }
    }
  };

  // ---------- 世界查詢（raycast / 範圍 / 點） ----------
  // 射線 vs 單一剛體；方向需正規化，maxDist 為最大距離
  // 回傳 {body, distance, x, y, normalX, normalY, fraction} 或 null
  function raycastBody(body, ox, oy, dirX, dirY, maxDist) {
    var hit = null;
    if (body.shape === 'circle') {
      hit = rayVsCircle(ox, oy, dirX, dirY, body.x, body.y, body.radius);
      if (!hit) return null;
      return {
        body: body, distance: hit.toi, x: hit.x, y: hit.y,
        normalX: hit.normalX, normalY: hit.normalY,
        fraction: maxDist > 0 ? hit.toi / maxDist : 0
      };
    }
    if (body.shape === 'aabb' && (body.angle === 0 || body.fixedRotation)) {
      hit = rayVsBounds(ox, oy, dirX, dirY, body.getBounds());
      if (!hit) return null;
      return {
        body: body, distance: hit.toi,
        x: ox + dirX * hit.toi, y: oy + dirY * hit.toi,
        normalX: hit.normalX, normalY: hit.normalY,
        fraction: maxDist > 0 ? hit.toi / maxDist : 0
      };
    }
    // 多邊形 / 旋轉 AABB：逐邊求交
    var verts = body.worldVertices();
    var best = null;
    for (var i = 0; i < verts.length; i++) {
      var p1 = verts[i], p2 = verts[(i + 1) % verts.length];
      var segHit = rayVsSegment(ox, oy, dirX, dirY, p1.x, p1.y, p2.x, p2.y);
      if (!segHit) continue;
      if (!best || segHit.distance < best.distance) {
        var edgeX = p2.x - p1.x, edgeY = p2.y - p1.y;
        var n = {};
        normalizeInto(-edgeY, edgeX, n);
        if (dot(n.x, n.y, dirX, dirY) > 0) { n.x = -n.x; n.y = -n.y; }
        best = {
          body: body, distance: segHit.distance,
          x: segHit.x, y: segHit.y, normalX: n.x, normalY: n.y,
          fraction: maxDist > 0 ? segHit.distance / maxDist : 0
        };
      }
    }
    return best;
  }
  function rayVsSegment(ox, oy, dirX, dirY, ax, ay, bx, by) {
    var segX = bx - ax, segY = by - ay;
    var denom = cross(dirX, dirY, segX, segY);
    if (abs(denom) < 1e-12) return null;
    var dx = ax - ox, dy = ay - oy;
    var t = cross(dx, dy, segX, segY) / denom;
    var u = cross(dx, dy, dirX, dirY) / denom;
    if (t < 0 || u < 0 || u > 1) return null;
    return { distance: t, x: ox + dirX * t, y: oy + dirY * t, u: u };
  }
  // opts: {layerMask, ignoreSensors, ignoreBody, filter(body)->bool}
  World.prototype.raycast = function (ox, oy, dirX, dirY, maxDist, opts) {
    opts = opts || {};
    maxDist = maxDist != null ? num(maxDist, 1000) : 1000;
    var n = {};
    if (normalizeInto(dirX, dirY, n) < 1e-12) return null;
    var layerMask = opts.layerMask != null ? (opts.layerMask | 0) : LAYERS.all;
    var best = null;
    for (var i = 0; i < this.bodies.length; i++) {
      var body = this.bodies[i];
      if (!body.enabled || body === opts.ignoreBody) continue;
      if ((body.layer & layerMask) === 0) continue;
      if (opts.ignoreSensors && body.isSensor) continue;
      if (opts.filter && !opts.filter(body)) continue;
      var hit = raycastBody(body, ox, oy, n.x, n.y, maxDist);
      if (!hit || hit.distance < 0 || hit.distance > maxDist) continue;
      if (!best || hit.distance < best.distance) best = hit;
    }
    return best;
  };
  World.prototype.raycastAll = function (ox, oy, dirX, dirY, maxDist, opts) {
    opts = opts || {};
    maxDist = maxDist != null ? num(maxDist, 1000) : 1000;
    var n = {};
    if (normalizeInto(dirX, dirY, n) < 1e-12) return [];
    var layerMask = opts.layerMask != null ? (opts.layerMask | 0) : LAYERS.all;
    var hits = [];
    for (var i = 0; i < this.bodies.length; i++) {
      var body = this.bodies[i];
      if (!body.enabled || body === opts.ignoreBody) continue;
      if ((body.layer & layerMask) === 0) continue;
      if (opts.ignoreSensors && body.isSensor) continue;
      if (opts.filter && !opts.filter(body)) continue;
      var hit = raycastBody(body, ox, oy, n.x, n.y, maxDist);
      if (hit && hit.distance >= 0 && hit.distance <= maxDist) hits.push(hit);
    }
    hits.sort(function (p, q) { return p.distance - q.distance; });
    return hits;
  };
  // 向下探測地面距離（角色/載具貼地常用）
  World.prototype.groundDistance = function (x, y, maxDist, opts) {
    var hit = this.raycast(x, y, 0, 1, maxDist || 1000, opts);
    return hit ? hit.distance : Infinity;
  };
  World.prototype.lineOfSight = function (x1, y1, x2, y2, opts) {
    var d = dist(x1, y1, x2, y2);
    if (d < 1e-9) return true;
    var hit = this.raycast(x1, y1, x2 - x1, y2 - y1, d, opts);
    return !hit || hit.distance >= d - 1;
  };
  World.prototype.queryAABB = function (bounds, opts) {
    opts = opts || {};
    var layerMask = opts.layerMask != null ? (opts.layerMask | 0) : LAYERS.all;
    var candidates = this.hash.query(bounds);
    // hash 可能是上一步的；若為空則退回全掃描以保證正確性
    var pool = candidates.length > 0 ? candidates : this.bodies;
    var result = [];
    var seen = {};
    for (var i = 0; i < pool.length; i++) {
      var body = pool[i];
      if (seen[body.id] || !body.enabled) continue;
      seen[body.id] = true;
      if ((body.layer & layerMask) === 0) continue;
      if (opts.ignoreSensors && body.isSensor) continue;
      if (opts.filter && !opts.filter(body)) continue;
      if (boundsOverlap(body.getBounds(), bounds)) result.push(body);
    }
    // hash 候選可能漏掉剛加入未 step 的剛體，補掃不在 hash 中的
    if (pool !== this.bodies) {
      for (var j = 0; j < this.bodies.length; j++) {
        var b2 = this.bodies[j];
        if (seen[b2.id] || !b2.enabled) continue;
        if ((b2.layer & layerMask) === 0) continue;
        if (opts.ignoreSensors && b2.isSensor) continue;
        if (opts.filter && !opts.filter(b2)) continue;
        if (boundsOverlap(b2.getBounds(), bounds)) result.push(b2);
      }
    }
    return result;
  };
  World.prototype.queryCircle = function (x, y, radius, opts) {
    opts = opts || {};
    var bounds = makeBounds(x - radius, y - radius, x + radius, y + radius);
    var found = this.queryAABB(bounds, opts);
    var probe = new Body({ shape: 'circle', x: x, y: y, radius: radius,
                           type: 'static' });
    return found.filter(function (body) {
      return collideBodies(probe, body) !== null;
    });
  };
  World.prototype.pointQuery = function (x, y, opts) {
    opts = opts || {};
    var layerMask = opts.layerMask != null ? (opts.layerMask | 0) : LAYERS.all;
    var result = [];
    for (var i = 0; i < this.bodies.length; i++) {
      var body = this.bodies[i];
      if (!body.enabled) continue;
      if ((body.layer & layerMask) === 0) continue;
      if (opts.ignoreSensors && body.isSensor) continue;
      if (opts.filter && !opts.filter(body)) continue;
      if (pointInBody(body, x, y)) result.push(body);
    }
    return result;
  };
  // 與指定剛體重疊的所有剛體（感測器/拾取判定）
  World.prototype.overlaps = function (body, opts) {
    opts = opts || {};
    var result = [];
    for (var i = 0; i < this.bodies.length; i++) {
      var other = this.bodies[i];
      if (other === body || !other.enabled) continue;
      if (!body.canCollideWith(other)) continue;
      if (opts.filter && !opts.filter(other)) continue;
      var m = collideBodies(body, other);
      if (m) result.push({ body: other, manifold: m });
    }
    return result;
  };
  World.prototype.nearestBody = function (x, y, opts) {
    opts = opts || {};
    var maxDist = opts.maxDistance != null ? num(opts.maxDistance, Infinity) : Infinity;
    var best = null, bestD = Infinity;
    for (var i = 0; i < this.bodies.length; i++) {
      var body = this.bodies[i];
      if (!body.enabled || body === opts.ignoreBody) continue;
      if (opts.filter && !opts.filter(body)) continue;
      var cp = closestPointOnBody(body, x, y, {});
      var d = dist(cp.x, cp.y, x, y);
      if (d < bestD && d <= maxDist) { bestD = d; best = body; }
    }
    return best ? { body: best, distance: bestD } : null;
  };

  // ---------- 爆炸 / 徑向衝量 ----------
  // opts: {falloff:'linear'|'inverseSquare'|'constant', upwardBias,
  //        layerMask, ignoreBody, maxImpulse}
  World.prototype.applyExplosion = function (x, y, radius, power, opts) {
    opts = opts || {};
    var affected = [];
    var layerMask = opts.layerMask != null ? (opts.layerMask | 0) : LAYERS.all;
    for (var i = 0; i < this.bodies.length; i++) {
      var body = this.bodies[i];
      if (body.type !== 'dynamic' || !body.enabled) continue;
      if (body === opts.ignoreBody) continue;
      if ((body.layer & layerMask) === 0) continue;
      var dx = body.x - x, dy = body.y - y;
      var d = hypot(dx, dy);
      if (d > radius + body.radius) continue;
      var effectiveD = max(0, d - body.radius * 0.5);
      var t = clamp(1 - effectiveD / max(1, radius), 0, 1);
      var falloff;
      if (opts.falloff === 'constant') falloff = 1;
      else if (opts.falloff === 'inverseSquare') falloff = t * t;
      else falloff = t;
      var n = {};
      if (normalizeInto(dx, dy, n) < 1e-9) { n.x = 0; n.y = -1; }
      var impulse = power * falloff;
      if (opts.maxImpulse != null) impulse = min(impulse, num(opts.maxImpulse, impulse));
      var upward = num(opts.upwardBias, 0) * impulse;
      body.wake();
      body.applyImpulse(n.x * impulse * body.mass,
                        n.y * impulse * body.mass - upward * body.mass);
      // 爆炸同時給予隨機感的角衝量（依偏移方向決定，非隨機數）
      if (!body.fixedRotation) {
        body.applyAngularImpulse(cross(n.x, n.y, 0, -1) * impulse * body.mass * 4);
      }
      affected.push({ body: body, impulse: impulse, distance: d, falloff: falloff });
    }
    return affected;
  };
  // 徑向吸引/排斥力（黑洞、磁鐵）：strength 正=吸引
  World.prototype.applyRadialForce = function (x, y, radius, strength, dt, opts) {
    opts = opts || {};
    var count = 0;
    for (var i = 0; i < this.bodies.length; i++) {
      var body = this.bodies[i];
      if (body.type !== 'dynamic' || !body.enabled) continue;
      var dx = x - body.x, dy = y - body.y;
      var d = hypot(dx, dy);
      if (d > radius || d < 1e-6) continue;
      var t = 1 - d / radius;
      var mag = strength * t * body.mass;
      body.applyForce(dx / d * mag, dy / d * mag);
      count++;
    }
    return count;
  };

  // ---------- 除錯繪製資料與統計 ----------
  World.prototype.getDebugShapes = function () {
    var shapes = [];
    for (var i = 0; i < this.bodies.length; i++) {
      var body = this.bodies[i];
      var bounds = body.getBounds();
      var color = body.isSensor ? 'sensor' :
        (body.type === 'static' ? 'static' :
        (body.type === 'kinematic' ? 'kinematic' :
        (body.sleeping ? 'sleeping' : 'dynamic')));
      if (body.shape === 'circle') {
        shapes.push({
          kind: 'circle', x: body.x, y: body.y, radius: body.radius,
          angle: body.angle, color: color, bodyId: body.id,
          sleeping: body.sleeping, sensor: body.isSensor
        });
      } else if (body.shape === 'polygon' ||
                 (body.angle !== 0 && !body.fixedRotation)) {
        shapes.push({
          kind: 'polygon', points: body.worldVertices(),
          color: color, bodyId: body.id,
          sleeping: body.sleeping, sensor: body.isSensor
        });
      } else {
        shapes.push({
          kind: 'rect', x: bounds.minX, y: bounds.minY,
          width: boundsWidth(bounds), height: boundsHeight(bounds),
          color: color, bodyId: body.id,
          sleeping: body.sleeping, sensor: body.isSensor,
          oneWay: body.oneWay
        });
      }
      // 速度向量
      if (body.type !== 'static' && body.speed() > 1) {
        shapes.push({
          kind: 'vector', x: body.x, y: body.y,
          dx: body.vx * 0.1, dy: body.vy * 0.1,
          color: 'velocity', bodyId: body.id
        });
      }
      // 地面法線
      if (body.grounded) {
        shapes.push({
          kind: 'vector', x: body.x, y: body.y + body.halfHeight,
          dx: body.groundNormalX * 24, dy: body.groundNormalY * 24,
          color: 'groundNormal', bodyId: body.id
        });
      }
    }
    // 關節連線
    for (var j = 0; j < this.joints.length; j++) {
      var joint = this.joints[j];
      if (!joint.enabled) continue;
      var pa = joint.anchorWorldA(), pb = joint.anchorWorldB();
      shapes.push({
        kind: 'line', x1: pa.x, y1: pa.y, x2: pb.x, y2: pb.y,
        color: 'joint', jointType: joint.type, jointId: joint.id
      });
    }
    // 力場範圍
    for (var f = 0; f < this.forceFields.length; f++) {
      var field = this.forceFields[f];
      if (!field.enabled) continue;
      if (field.bounds) {
        shapes.push({
          kind: 'rect', x: field.bounds.minX, y: field.bounds.minY,
          width: boundsWidth(field.bounds), height: boundsHeight(field.bounds),
          color: 'forceField', fieldType: field.type, dashed: true
        });
      } else if (field.radius > 0) {
        shapes.push({
          kind: 'circle', x: field.x, y: field.y, radius: field.radius,
          color: 'forceField', fieldType: field.type, dashed: true
        });
      }
    }
    // 接觸點
    for (var k in this._contactMap) {
      if (!Object.prototype.hasOwnProperty.call(this._contactMap, k)) continue;
      var m = this._contactMap[k].manifold;
      shapes.push({
        kind: 'point', x: m.contactX, y: m.contactY,
        normalX: m.normalX, normalY: m.normalY,
        penetration: m.penetration, color: 'contact'
      });
    }
    return shapes;
  };
  World.prototype.getStats = function () {
    return {
      bodies: this.bodies.length,
      joints: this.joints.length,
      forceFields: this.forceFields.length,
      time: this.time,
      stepCount: this.stepCount,
      pairsChecked: this.stats.pairsChecked,
      broadphasePairs: this.stats.broadphasePairs,
      contacts: this.stats.contacts,
      sensorOverlaps: this.stats.sensorOverlaps,
      bodiesAwake: this.stats.bodiesAwake,
      bodiesSleeping: this.stats.bodiesSleeping,
      jointsSolved: this.stats.jointsSolved,
      lastStepMs: this.stats.lastStepMs,
      hash: this.hash.stats()
    };
  };
  World.prototype.toJSON = function () {
    return {
      gravityX: this.gravityX, gravityY: this.gravityY,
      timeScale: this.timeScale, substeps: this.substeps,
      bodies: this.bodies.map(function (b) { return b.toJSON(); })
    };
  };
  World.fromJSON = function (data) {
    data = data || {};
    var world = new World(data);
    (data.bodies || []).forEach(function (bd) {
      world.addBody(Body.fromJSON(bd));
    });
    return world;
  };

  // ---------- 斜坡 ----------
  // 斜坡類型（tile 內地面高度函數，localX 為 0~1，回傳距 tile 頂部的地面 y 比例）
  // 'upRight'：左低右高（/），'downRight'：左高右低（\），
  // 'upRightHalf'/'downRightHalf'：半高斜坡，'flat'：平地（底部）
  function slopeGroundRatio(type, localX01) {
    var t = clamp(localX01, 0, 1);
    switch (type) {
      case 'upRight': return 1 - t;
      case 'downRight': return t;
      case 'upRightHalf': return 1 - t * 0.5;
      case 'downRightHalf': return 0.5 + t * 0.5;
      case 'upRightTopHalf': return 0.5 - t * 0.5;
      case 'downRightTopHalf': return t * 0.5;
      case 'flat': return 1;
      case 'ceiling': return 0;
      default: return 1;
    }
  }
  function slopeAngle(type) {
    switch (type) {
      case 'upRight': return -Math.PI / 4;
      case 'downRight': return Math.PI / 4;
      case 'upRightHalf': case 'upRightTopHalf': return -Math.atan(0.5);
      case 'downRightHalf': case 'downRightTopHalf': return Math.atan(0.5);
      default: return 0;
    }
  }
  function isSlopeType(type) {
    return type === 'upRight' || type === 'downRight' ||
           type === 'upRightHalf' || type === 'downRightHalf' ||
           type === 'upRightTopHalf' || type === 'downRightTopHalf';
  }
  // 給定世界 x 與 tile 資訊，回傳斜坡地面世界 y
  function slopeGroundY(type, tileX, tileY, tileSize, worldX) {
    var localX = (worldX - tileX * tileSize) / tileSize;
    return tileY * tileSize + slopeGroundRatio(type, localX) * tileSize;
  }

  // ---------- Tilemap 碰撞 ----------
  // isSolid(tx,ty) -> bool；opts.getSlope(tx,ty) -> 斜坡類型或 null；
  // opts.isOneWay(tx,ty) -> bool；opts.tileSize 預設 32
  function TileCollider(opts) {
    opts = opts || {};
    this.tileSize = max(1, num(opts.tileSize, 32));
    this.isSolid = typeof opts.isSolid === 'function' ? opts.isSolid :
      function () { return false; };
    this.getSlope = typeof opts.getSlope === 'function' ? opts.getSlope :
      function () { return null; };
    this.isOneWay = typeof opts.isOneWay === 'function' ? opts.isOneWay :
      function () { return false; };
    this.widthTiles = opts.widthTiles != null ? num(opts.widthTiles, Infinity) : Infinity;
    this.heightTiles = opts.heightTiles != null ? num(opts.heightTiles, Infinity) : Infinity;
  }
  // 由二維陣列建立：solid 值集合、slope 對照表 {值:類型}、oneWay 值集合
  TileCollider.fromGrid = function (grid, opts) {
    opts = opts || {};
    var solidValues = opts.solidValues || [1];
    var slopeMap = opts.slopeMap || {};
    var oneWayValues = opts.oneWayValues || [];
    function tileAt(tx, ty) {
      if (ty < 0 || ty >= grid.length) return 0;
      var row = grid[ty];
      if (!row || tx < 0 || tx >= row.length) return 0;
      return row[tx];
    }
    return new TileCollider({
      tileSize: opts.tileSize,
      widthTiles: grid[0] ? grid[0].length : 0,
      heightTiles: grid.length,
      isSolid: function (tx, ty) {
        var v = tileAt(tx, ty);
        return solidValues.indexOf(v) >= 0;
      },
      getSlope: function (tx, ty) {
        var v = tileAt(tx, ty);
        return slopeMap[v] || null;
      },
      isOneWay: function (tx, ty) {
        return oneWayValues.indexOf(tileAt(tx, ty)) >= 0;
      }
    });
  };
  TileCollider.prototype.worldToTile = function (x, y) {
    return {
      tx: Math.floor(x / this.tileSize),
      ty: Math.floor(y / this.tileSize)
    };
  };
  TileCollider.prototype.tileBounds = function (tx, ty) {
    return makeBounds(tx * this.tileSize, ty * this.tileSize,
                      (tx + 1) * this.tileSize, (ty + 1) * this.tileSize);
  };
  TileCollider.prototype.isSolidAtWorld = function (x, y) {
    var t = this.worldToTile(x, y);
    return this.isSolid(t.tx, t.ty);
  };
  // 剛體 bounds 覆蓋的 tile 範圍
  TileCollider.prototype.tilesOverlapping = function (bounds) {
    var ts = this.tileSize;
    return {
      x0: Math.floor(bounds.minX / ts),
      x1: Math.floor((bounds.maxX - 0.001) / ts),
      y0: Math.floor(bounds.minY / ts),
      y1: Math.floor((bounds.maxY - 0.001) / ts)
    };
  };
  // 軸分離移動並碰撞：先 X 後 Y（平台遊戲標準做法）
  // body 需有 x,y,halfWidth,halfHeight,vx,vy；回傳 hit flags
  // opts: {dropThrough:boolean, groundSnap:number（貼地吸附距離）}
  TileCollider.prototype.moveAndCollide = function (body, dx, dy, opts) {
    opts = opts || {};
    var hits = {
      left: false, right: false, top: false, bottom: false,
      grounded: false, onSlope: false, slopeAngle: 0,
      hitTiles: []
    };
    var ts = this.tileSize;
    var prevBottom = body.y + body.halfHeight;
    // --- X 軸 ---
    body.x += dx;
    body.invalidateBounds();
    if (dx !== 0) {
      var rangeX = this.tilesOverlapping(body.getBounds());
      for (var ty = rangeX.y0; ty <= rangeX.y1; ty++) {
        for (var tx = rangeX.x0; tx <= rangeX.x1; tx++) {
          if (!this.isSolid(tx, ty)) continue;
          if (this.getSlope(tx, ty)) continue; // 斜坡不擋水平移動
          if (this.isOneWay(tx, ty)) continue;
          var tb = this.tileBounds(tx, ty);
          if (!boundsOverlap(body.getBounds(), tb)) continue;
          if (dx > 0) {
            body.x = tb.minX - body.halfWidth - 0.001;
            hits.right = true;
          } else {
            body.x = tb.maxX + body.halfWidth + 0.001;
            hits.left = true;
          }
          hits.hitTiles.push({ tx: tx, ty: ty, axis: 'x' });
          body.invalidateBounds();
        }
      }
    }
    // --- Y 軸 ---
    body.y += dy;
    body.invalidateBounds();
    var rangeY = this.tilesOverlapping(body.getBounds());
    for (var ty2 = rangeY.y0; ty2 <= rangeY.y1; ty2++) {
      for (var tx2 = rangeY.x0; tx2 <= rangeY.x1; tx2++) {
        var slope = this.getSlope(tx2, ty2);
        if (slope) {
          if (dy < 0) continue; // 上升不處理斜坡
          var groundY = slopeGroundY(slope, tx2, ty2, ts, body.x);
          var bottom = body.y + body.halfHeight;
          // 只有腳底接近斜坡面時才吸附，避免從側面被吸上去
          if (bottom >= groundY && prevBottom <= groundY + ts) {
            body.y = groundY - body.halfHeight;
            hits.bottom = true;
            hits.grounded = true;
            hits.onSlope = true;
            hits.slopeAngle = slopeAngle(slope);
            hits.hitTiles.push({ tx: tx2, ty: ty2, axis: 'y', slope: slope });
            body.invalidateBounds();
          }
          continue;
        }
        if (!this.isSolid(tx2, ty2)) continue;
        var tb2 = this.tileBounds(tx2, ty2);
        if (!boundsOverlap(body.getBounds(), tb2)) continue;
        if (this.isOneWay(tx2, ty2)) {
          if (opts.dropThrough) continue;
          if (dy < 0) continue;
          if (prevBottom > tb2.minY + 4) continue;
          body.y = tb2.minY - body.halfHeight - 0.001;
          hits.bottom = true;
          hits.grounded = true;
          hits.hitTiles.push({ tx: tx2, ty: ty2, axis: 'y', oneWay: true });
          body.invalidateBounds();
          continue;
        }
        if (dy > 0) {
          body.y = tb2.minY - body.halfHeight - 0.001;
          hits.bottom = true;
          hits.grounded = true;
        } else if (dy < 0) {
          body.y = tb2.maxY + body.halfHeight + 0.001;
          hits.top = true;
        } else {
          // dy=0 卻重疊：往上推出
          body.y = tb2.minY - body.halfHeight - 0.001;
          hits.bottom = true;
          hits.grounded = true;
        }
        hits.hitTiles.push({ tx: tx2, ty: ty2, axis: 'y' });
        body.invalidateBounds();
      }
    }
    // --- 貼地吸附（下坡/走下小階時保持 grounded） ---
    if (!hits.grounded && dy >= 0 && opts.groundSnap > 0) {
      var snap = this.groundSnap(body, opts.groundSnap, opts);
      if (snap.snapped) {
        hits.grounded = true;
        hits.bottom = true;
        hits.onSlope = snap.onSlope;
        hits.slopeAngle = snap.slopeAngle;
      }
    }
    if (hits.left || hits.right) body.vx = 0;
    if (hits.top && body.vy < 0) body.vy = 0;
    if (hits.bottom && body.vy > 0) body.vy = 0;
    body.grounded = hits.grounded;
    body.touchingLeft = hits.left;
    body.touchingRight = hits.right;
    body.touchingCeiling = hits.top;
    return hits;
  };
  // 向下探測並吸附到地面（斜坡或實心 tile 頂部）
  TileCollider.prototype.groundSnap = function (body, maxDistance, opts) {
    opts = opts || {};
    var ts = this.tileSize;
    var bottom = body.y + body.halfHeight;
    var footTiles = [
      this.worldToTile(body.x - body.halfWidth + 2, bottom),
      this.worldToTile(body.x, bottom),
      this.worldToTile(body.x + body.halfWidth - 2, bottom)
    ];
    var bestY = Infinity, bestSlope = null;
    for (var i = 0; i < footTiles.length; i++) {
      for (var dy = 0; dy <= 1; dy++) {
        var tx = footTiles[i].tx, ty = footTiles[i].ty + dy;
        var slope = this.getSlope(tx, ty);
        if (slope) {
          var gy = slopeGroundY(slope, tx, ty, ts, body.x);
          if (gy >= bottom - 1 && gy - bottom <= maxDistance && gy < bestY) {
            bestY = gy; bestSlope = slope;
          }
        } else if (this.isSolid(tx, ty)) {
          if (this.isOneWay(tx, ty) && opts.dropThrough) continue;
          var top = ty * ts;
          if (top >= bottom - 1 && top - bottom <= maxDistance && top < bestY) {
            bestY = top; bestSlope = null;
          }
        }
      }
    }
    if (bestY === Infinity) {
      return { snapped: false, onSlope: false, slopeAngle: 0, distance: Infinity };
    }
    var distance = bestY - bottom;
    body.y += distance;
    body.invalidateBounds();
    return {
      snapped: true, onSlope: !!bestSlope,
      slopeAngle: bestSlope ? slopeAngle(bestSlope) : 0,
      distance: distance, groundY: bestY
    };
  };
  // 腳下地面資訊（不移動剛體）
  TileCollider.prototype.groundInfo = function (body, maxDistance) {
    var probe = { x: body.x, y: body.y, halfWidth: body.halfWidth,
                  halfHeight: body.halfHeight,
                  invalidateBounds: function () {},
                  getBounds: function () {
                    return makeBounds(this.x - this.halfWidth,
                                      this.y - this.halfHeight,
                                      this.x + this.halfWidth,
                                      this.y + this.halfHeight);
                  } };
    var result = this.groundSnap(probe, maxDistance || this.tileSize, {});
    return result;
  };
  // tile 網格射線（DDA 逐格走訪）
  TileCollider.prototype.raycast = function (ox, oy, dirX, dirY, maxDist) {
    var n = {};
    if (normalizeInto(dirX, dirY, n) < 1e-12) return null;
    var ts = this.tileSize;
    var tx = Math.floor(ox / ts), ty = Math.floor(oy / ts);
    var stepX = n.x > 0 ? 1 : -1, stepY = n.y > 0 ? 1 : -1;
    var tDeltaX = abs(n.x) > 1e-12 ? abs(ts / n.x) : Infinity;
    var tDeltaY = abs(n.y) > 1e-12 ? abs(ts / n.y) : Infinity;
    var boundaryX = (n.x > 0 ? (tx + 1) * ts : tx * ts);
    var boundaryY = (n.y > 0 ? (ty + 1) * ts : ty * ts);
    var tMaxX = abs(n.x) > 1e-12 ? abs((boundaryX - ox) / n.x) : Infinity;
    var tMaxY = abs(n.y) > 1e-12 ? abs((boundaryY - oy) / n.y) : Infinity;
    var t = 0, normalX = 0, normalY = 0;
    var limit = maxDist != null ? num(maxDist, 4096) : 4096;
    for (var i = 0; i < 4096; i++) {
      if (this.isSolid(tx, ty) && t > 0) {
        return {
          tx: tx, ty: ty, distance: t,
          x: ox + n.x * t, y: oy + n.y * t,
          normalX: normalX, normalY: normalY
        };
      }
      if (tMaxX < tMaxY) {
        tx += stepX; t = tMaxX; tMaxX += tDeltaX;
        normalX = -stepX; normalY = 0;
      } else {
        ty += stepY; t = tMaxY; tMaxY += tDeltaY;
        normalX = 0; normalY = -stepY;
      }
      if (t > limit) return null;
    }
    return null;
  };
  // 檢查 bounds 內是否有實心 tile（生成點/傳送安全檢查）
  TileCollider.prototype.boundsBlocked = function (bounds) {
    var range = this.tilesOverlapping(bounds);
    for (var ty = range.y0; ty <= range.y1; ty++) {
      for (var tx = range.x0; tx <= range.x1; tx++) {
        if (this.isSolid(tx, ty) && !this.getSlope(tx, ty)) return true;
      }
    }
    return false;
  };
  // 找出 bounds 附近最近的空位（卡牆脫困）
  TileCollider.prototype.findFreePosition = function (body, searchRadius) {
    searchRadius = searchRadius || this.tileSize * 3;
    if (!this.boundsBlocked(body.getBounds())) {
      return { x: body.x, y: body.y };
    }
    var step = this.tileSize / 2;
    for (var r = step; r <= searchRadius; r += step) {
      for (var a = 0; a < 8; a++) {
        var angle = a * Math.PI / 4;
        var nx = body.x + Math.cos(angle) * r;
        var ny = body.y + Math.sin(angle) * r;
        var bounds = makeBounds(nx - body.halfWidth, ny - body.halfHeight,
                                nx + body.halfWidth, ny + body.halfHeight);
        if (!this.boundsBlocked(bounds)) return { x: nx, y: ny };
      }
    }
    return null;
  };

  // ---------- 角色控制器 ----------
  // 包裝一顆 AABB 動態剛體，提供平台遊戲手感：土狼時間、跳躍緩衝、
  // 可變跳躍高度、牆滑/牆跳、最大落速、踏階（step-up）、下穿單向平台。
  // 使用方式：world.addBody(cc.body); 每幀 cc.update(dt, input) 後 world.step(dt)
  // input: {left,right,jumpPressed,jumpHeld,down,moveX(-1~1)}
  function CharacterController(world, opts) {
    opts = opts || {};
    this.world = world || null;
    this.body = opts.body || new Body({
      shape: 'aabb',
      x: num(opts.x, 0), y: num(opts.y, 0),
      width: num(opts.width, 28), height: num(opts.height, 44),
      type: 'dynamic', fixedRotation: true,
      friction: 0, staticFriction: 0, restitution: 0,
      layer: opts.layer != null ? opts.layer : LAYERS.player,
      mask: opts.mask != null ? opts.mask : LAYERS.all,
      userData: opts.userData != null ? opts.userData : null,
      name: opts.name || 'character'
    });
    this.body.gravityScale = num(opts.gravityScale, 1);
    this.moveSpeed = num(opts.moveSpeed, 260);
    this.acceleration = num(opts.acceleration, 3000);
    this.deceleration = num(opts.deceleration, 3000);
    this.airAcceleration = num(opts.airAcceleration, 1800);
    this.airDeceleration = num(opts.airDeceleration, 400);
    this.jumpSpeed = num(opts.jumpSpeed, 620);
    this.coyoteTime = num(opts.coyoteTime, 0.1);
    this.jumpBufferTime = num(opts.jumpBufferTime, 0.12);
    this.jumpCutMultiplier = clamp(num(opts.jumpCutMultiplier, 0.45), 0, 1);
    this.fallGravityMultiplier = num(opts.fallGravityMultiplier, 1.6);
    this.lowJumpGravityMultiplier = num(opts.lowJumpGravityMultiplier, 2.2);
    this.maxFallSpeed = num(opts.maxFallSpeed, 900);
    this.wallSlideSpeed = num(opts.wallSlideSpeed, 120);
    this.wallJumpSpeedX = num(opts.wallJumpSpeedX, 320);
    this.wallJumpSpeedY = num(opts.wallJumpSpeedY, 580);
    this.wallJumpLockTime = num(opts.wallJumpLockTime, 0.15);
    this.enableWallSlide = opts.enableWallSlide !== false;
    this.enableWallJump = opts.enableWallJump !== false;
    this.maxJumps = max(1, Math.floor(num(opts.maxJumps, 1)));
    this.stepHeight = num(opts.stepHeight, 10);
    this.groundSnapDistance = num(opts.groundSnapDistance, 8);
    this.dropThroughTime = num(opts.dropThroughTime, 0.25);
    this.tileCollider = opts.tileCollider || null;
    // 狀態
    this.facing = 1;
    this.grounded = false;
    this.wasGrounded = false;
    this.coyoteTimer = 0;
    this.jumpBufferTimer = 0;
    this.jumpsUsed = 0;
    this.isJumping = false;
    this.jumpHeld = false;
    this.wallSliding = false;
    this.wallDirection = 0; // -1 左牆、1 右牆
    this.wallJumpLockTimer = 0;
    this.timeSinceGrounded = Infinity;
    this.airTime = 0;
    this.lastGroundY = this.body.y;
    this.fallDistance = 0;
    this.onJump = typeof opts.onJump === 'function' ? opts.onJump : null;
    this.onLand = typeof opts.onLand === 'function' ? opts.onLand : null;
    this.onWallJump = typeof opts.onWallJump === 'function' ? opts.onWallJump : null;
    if (this.world && opts.addToWorld !== false) this.world.addBody(this.body);
  }
  CharacterController.prototype.setTileCollider = function (tc) {
    this.tileCollider = tc;
    return this;
  };
  CharacterController.prototype.isGrounded = function () { return this.grounded; };
  CharacterController.prototype.canJump = function () {
    return this.grounded || this.coyoteTimer > 0 ||
           this.jumpsUsed < this.maxJumps;
  };
  CharacterController.prototype.jump = function () {
    // 從移動平台起跳時繼承平台水平速度
    if (this.body.groundBody && this.body.groundBody.type === 'kinematic') {
      this.body.vx += this.body.groundBody.vx;
    }
    this.body.vy = -this.jumpSpeed;
    this.jumpsUsed++;
    this.isJumping = true;
    this.coyoteTimer = 0;
    this.jumpBufferTimer = 0;
    this.grounded = false;
    this.body.grounded = false;
    this.body.wake();
    if (this.onJump) this.onJump(this);
  };
  CharacterController.prototype.wallJump = function () {
    var dir = -this.wallDirection;
    this.body.vx = dir * this.wallJumpSpeedX;
    this.body.vy = -this.wallJumpSpeedY;
    this.facing = dir;
    this.isJumping = true;
    this.wallSliding = false;
    this.jumpBufferTimer = 0;
    this.wallJumpLockTimer = this.wallJumpLockTime;
    this.jumpsUsed = 1;
    this.body.wake();
    if (this.onWallJump) this.onWallJump(this);
    else if (this.onJump) this.onJump(this);
  };
  CharacterController.prototype.dropThrough = function () {
    if (this.world) {
      this.body.dropThroughUntil = this.world.time + this.dropThroughTime;
    }
    this.grounded = false;
    this.body.grounded = false;
    // 輕推向下確保離開平台
    if (this.body.vy < 60) this.body.vy = 60;
  };
  CharacterController.prototype.teleport = function (x, y) {
    this.body.setPosition(x, y);
    this.body.setVelocity(0, 0);
    this.jumpsUsed = 0;
    this.isJumping = false;
    this.airTime = 0;
  };
  // 主更新：在 world.step 之前呼叫，設定速度與重力倍率
  CharacterController.prototype.update = function (dt, input) {
    input = input || {};
    var body = this.body;
    dt = max(0, num(dt, 1 / 60));
    this.wasGrounded = this.grounded;
    // 地面狀態取自上一步物理結果
    this.grounded = body.grounded;
    if (this.grounded) {
      this.coyoteTimer = this.coyoteTime;
      this.jumpsUsed = 0;
      this.isJumping = false;
      this.timeSinceGrounded = 0;
      if (!this.wasGrounded) {
        this.fallDistance = body.y - this.lastGroundY;
        if (this.onLand) this.onLand(this, this.fallDistance, this.airTime);
      }
      this.lastGroundY = body.y;
      this.airTime = 0;
    } else {
      this.coyoteTimer = max(0, this.coyoteTimer - dt);
      this.timeSinceGrounded += dt;
      this.airTime += dt;
    }
    // 牆面偵測（來自接觸旗標）
    if (body.touchingLeft) this.wallDirection = -1;
    else if (body.touchingRight) this.wallDirection = 1;
    else this.wallDirection = 0;
    // 輸入方向
    var moveX = 0;
    if (input.moveX != null) moveX = clamp(num(input.moveX, 0), -1, 1);
    else {
      if (input.left) moveX -= 1;
      if (input.right) moveX += 1;
    }
    if (moveX !== 0) this.facing = moveX > 0 ? 1 : -1;
    this.wallJumpLockTimer = max(0, this.wallJumpLockTimer - dt);
    // 水平移動（加速度趨近目標速度）
    if (this.wallJumpLockTimer <= 0) {
      var targetVx = moveX * this.moveSpeed;
      var accel;
      if (this.grounded) {
        accel = moveX !== 0 ? this.acceleration : this.deceleration;
      } else {
        accel = moveX !== 0 ? this.airAcceleration : this.airDeceleration;
      }
      body.vx = moveTowards(body.vx, targetVx, accel * dt);
    }
    // 跳躍緩衝
    if (input.jumpPressed) this.jumpBufferTimer = this.jumpBufferTime;
    else this.jumpBufferTimer = max(0, this.jumpBufferTimer - dt);
    this.jumpHeld = !!input.jumpHeld;
    // 下穿單向平台：下 + 跳
    if (input.down && input.jumpPressed && this.grounded &&
        body.groundBody && body.groundBody.oneWay) {
      this.dropThrough();
      this.jumpBufferTimer = 0;
    } else if (this.jumpBufferTimer > 0) {
      if (this.grounded || this.coyoteTimer > 0) {
        this.jump();
      } else if (this.enableWallJump && this.wallDirection !== 0) {
        this.wallJump();
      } else if (this.jumpsUsed < this.maxJumps) {
        this.jump();
      }
    }
    // 可變跳躍高度：放開跳躍鍵時截斷上升速度
    if (this.isJumping && !this.jumpHeld && body.vy < 0) {
      body.vy *= this.jumpCutMultiplier;
      this.isJumping = false;
    }
    // 重力倍率：下落更重、短跳更重（手感核心）
    if (body.vy > 0) {
      body.gravityScale = this.fallGravityMultiplier;
    } else if (body.vy < 0 && !this.jumpHeld) {
      body.gravityScale = this.lowJumpGravityMultiplier;
    } else {
      body.gravityScale = 1;
    }
    // 牆滑
    this.wallSliding = false;
    if (this.enableWallSlide && !this.grounded && this.wallDirection !== 0 &&
        body.vy > 0 && moveX === this.wallDirection) {
      this.wallSliding = true;
      if (body.vy > this.wallSlideSpeed) body.vy = this.wallSlideSpeed;
      this.jumpsUsed = min(this.jumpsUsed, 1);
    }
    // 最大落速
    if (body.vy > this.maxFallSpeed) body.vy = this.maxFallSpeed;
    body.wake();
    return this;
  };
  // 踏階：水平移動被矮障礙擋住時嘗試抬升 stepHeight 再前進
  // 需配合 TileCollider；回傳是否成功踏上
  CharacterController.prototype.tryStepUp = function (dx) {
    if (!this.tileCollider || dx === 0) return false;
    var body = this.body;
    var tc = this.tileCollider;
    var startX = body.x, startY = body.y;
    // 抬升後嘗試水平移動
    body.y -= this.stepHeight;
    body.invalidateBounds();
    if (tc.boundsBlocked(body.getBounds())) {
      body.y = startY; body.invalidateBounds();
      return false;
    }
    var hits = tc.moveAndCollide(body, dx, 0, {});
    if (hits.left || hits.right) {
      body.x = startX; body.y = startY;
      body.invalidateBounds();
      return false;
    }
    // 落回地面（吸附）
    var snap = tc.groundSnap(body, this.stepHeight + 2, {});
    if (!snap.snapped) {
      body.x = startX; body.y = startY;
      body.invalidateBounds();
      return false;
    }
    this.grounded = true;
    body.grounded = true;
    return true;
  };
  // 以 TileCollider 驅動的完整移動（不經 World 時使用）：
  // 先 update 設定速度，再呼叫此函數做軸分離移動
  CharacterController.prototype.moveWithTiles = function (dt, input) {
    if (!this.tileCollider) return null;
    this.update(dt, input);
    var body = this.body;
    // 手動重力（World 未參與時）
    var gravity = this.world ? this.world.gravityY : 980;
    body.vy += gravity * body.gravityScale * dt;
    if (body.vy > this.maxFallSpeed) body.vy = this.maxFallSpeed;
    var dx = body.vx * dt, dy = body.vy * dt;
    var dropThrough = this.world ?
      this.world.time < body.dropThroughUntil : false;
    var hits = this.tileCollider.moveAndCollide(body, dx, dy, {
      dropThrough: dropThrough,
      groundSnap: this.grounded ? this.groundSnapDistance : 0
    });
    if ((hits.left || hits.right) && this.grounded && dx !== 0) {
      // 嘗試踏階（回到移動前位置重試）
      body.x -= dx;
      body.invalidateBounds();
      if (this.tryStepUp(dx)) {
        hits.left = false; hits.right = false;
        hits.grounded = true; hits.bottom = true;
      } else {
        body.x += dx;
        body.invalidateBounds();
      }
    }
    this.grounded = hits.grounded;
    return hits;
  };
  CharacterController.prototype.getState = function () {
    return {
      x: this.body.x, y: this.body.y,
      vx: this.body.vx, vy: this.body.vy,
      grounded: this.grounded, facing: this.facing,
      wallSliding: this.wallSliding, wallDirection: this.wallDirection,
      jumpsUsed: this.jumpsUsed, airTime: this.airTime,
      coyoteTimer: this.coyoteTimer, jumpBufferTimer: this.jumpBufferTimer
    };
  };

  // ---------- 移動平台（kinematic 路徑巡邏） ----------
  // waypoints: [{x,y},...]；mode: 'pingpong'|'loop'|'once'
  function MovingPlatform(world, opts) {
    opts = opts || {};
    this.world = world;
    this.waypoints = (opts.waypoints && opts.waypoints.length >= 2) ?
      opts.waypoints.map(function (p) { return { x: p.x, y: p.y }; }) :
      [{ x: num(opts.x, 0), y: num(opts.y, 0) },
       { x: num(opts.x, 0) + num(opts.travelX, 200), y: num(opts.y, 0) + num(opts.travelY, 0) }];
    this.speed = num(opts.speed, 80);
    this.mode = opts.mode || 'pingpong';
    this.waitTime = num(opts.waitTime, 0);
    this.ease = opts.ease || 'linear'; // 'linear'|'sine'
    this.body = new Body({
      shape: 'aabb', type: 'kinematic',
      x: this.waypoints[0].x, y: this.waypoints[0].y,
      width: num(opts.width, 128), height: num(opts.height, 20),
      friction: num(opts.friction, 0.8),
      oneWay: !!opts.oneWay,
      layer: opts.layer != null ? opts.layer : LAYERS.platform,
      name: opts.name || 'movingPlatform',
      userData: opts.userData != null ? opts.userData : null
    });
    this.segment = 0;
    this.direction = 1;
    this.segmentT = 0;
    this.waitTimer = 0;
    this.finished = false;
    this.onArrive = typeof opts.onArrive === 'function' ? opts.onArrive : null;
    if (world) world.addBody(this.body);
  }
  MovingPlatform.prototype._segmentLength = function (i) {
    var a = this.waypoints[i];
    var b = this.waypoints[(i + 1) % this.waypoints.length];
    return dist(a.x, a.y, b.x, b.y);
  };
  MovingPlatform.prototype.update = function (dt) {
    if (this.finished) { this.body.vx = 0; this.body.vy = 0; return; }
    if (this.waitTimer > 0) {
      this.waitTimer -= dt;
      this.body.vx = 0; this.body.vy = 0;
      return;
    }
    var from = this.waypoints[this.segment];
    var toIndex = this.segment + this.direction;
    if (this.mode === 'loop') {
      toIndex = ((toIndex % this.waypoints.length) + this.waypoints.length) %
        this.waypoints.length;
    }
    var to = this.waypoints[toIndex];
    if (!to) { this.finished = true; return; }
    var segLen = max(1, dist(from.x, from.y, to.x, to.y));
    var advance = this.speed * dt / segLen;
    this.segmentT += advance;
    var t = clamp(this.segmentT, 0, 1);
    var eased = this.ease === 'sine' ? (1 - Math.cos(t * Math.PI)) / 2 : t;
    var targetX = lerp(from.x, to.x, eased);
    var targetY = lerp(from.y, to.y, eased);
    // 以速度驅動 kinematic 剛體，讓承載/摩擦自然運作
    if (dt > 0) {
      this.body.vx = (targetX - this.body.x) / dt;
      this.body.vy = (targetY - this.body.y) / dt;
    }
    if (this.segmentT >= 1) {
      this.segmentT = 0;
      this.waitTimer = this.waitTime;
      if (this.onArrive) this.onArrive(this, toIndex);
      if (this.mode === 'once') {
        if (toIndex >= this.waypoints.length - 1) {
          this.finished = true;
          this.body.vx = 0; this.body.vy = 0;
        } else {
          this.segment = toIndex;
        }
      } else if (this.mode === 'loop') {
        this.segment = toIndex;
      } else { // pingpong
        if (toIndex >= this.waypoints.length - 1) this.direction = -1;
        else if (toIndex <= 0) this.direction = 1;
        this.segment = toIndex;
      }
    }
  };
  MovingPlatform.prototype.reset = function () {
    this.segment = 0;
    this.direction = 1;
    this.segmentT = 0;
    this.waitTimer = 0;
    this.finished = false;
    this.body.setPosition(this.waypoints[0].x, this.waypoints[0].y);
    this.body.vx = 0; this.body.vy = 0;
  };

  // ---------- 觸發區（sensor + 進出回呼） ----------
  function TriggerZone(world, opts) {
    opts = opts || {};
    this.world = world;
    this.body = new Body({
      shape: opts.shape || 'aabb',
      x: num(opts.x, 0), y: num(opts.y, 0),
      width: num(opts.width, 64), height: num(opts.height, 64),
      radius: opts.radius,
      type: 'static', isSensor: true,
      layer: opts.layer != null ? opts.layer : LAYERS.sensor,
      mask: opts.mask != null ? opts.mask : LAYERS.all,
      name: opts.name || 'trigger',
      userData: opts.userData != null ? opts.userData : null
    });
    this.onEnter = typeof opts.onEnter === 'function' ? opts.onEnter : null;
    this.onExit = typeof opts.onExit === 'function' ? opts.onExit : null;
    this.onStay = typeof opts.onStay === 'function' ? opts.onStay : null;
    this.filter = typeof opts.filter === 'function' ? opts.filter : null;
    this.inside = {}; // bodyId -> body
    if (world) world.addBody(this.body);
  }
  TriggerZone.prototype.update = function () {
    if (!this.world) return;
    var overlaps = this.world.overlaps(this.body, { filter: this.filter });
    var nowInside = {};
    var i, other;
    for (i = 0; i < overlaps.length; i++) {
      other = overlaps[i].body;
      nowInside[other.id] = other;
      if (!this.inside[other.id]) {
        if (this.onEnter) this.onEnter(other, this);
      } else if (this.onStay) {
        this.onStay(other, this);
      }
    }
    for (var id in this.inside) {
      if (!Object.prototype.hasOwnProperty.call(this.inside, id)) continue;
      if (!nowInside[id] && this.onExit) this.onExit(this.inside[id], this);
    }
    this.inside = nowInside;
  };
  TriggerZone.prototype.occupantCount = function () {
    return Object.keys(this.inside).length;
  };
  TriggerZone.prototype.containsBody = function (body) {
    return !!this.inside[body.id];
  };
  TriggerZone.prototype.destroy = function () {
    if (this.world) this.world.removeBody(this.body);
    this.inside = {};
  };

  // ---------- 固定步長累積器 ----------
  function FixedStepper(world, opts) {
    opts = opts || {};
    this.world = world;
    this.stepSize = num(opts.stepSize, 1 / 60);
    this.maxSteps = max(1, Math.floor(num(opts.maxSteps, 5)));
    this.accumulator = 0;
    this.totalSteps = 0;
    this.droppedTime = 0;
  }
  // 回傳本幀實際執行的步數；alpha 為渲染插值比例
  FixedStepper.prototype.advance = function (frameDt) {
    this.accumulator += min(num(frameDt, 0), 0.25);
    var steps = 0;
    while (this.accumulator >= this.stepSize && steps < this.maxSteps) {
      this.world.step(this.stepSize);
      this.accumulator -= this.stepSize;
      steps++;
      this.totalSteps++;
    }
    if (this.accumulator >= this.stepSize) {
      // 落後太多：丟棄剩餘時間避免死亡螺旋
      this.droppedTime += this.accumulator;
      this.accumulator = 0;
    }
    this.alpha = this.accumulator / this.stepSize;
    return steps;
  };
  FixedStepper.prototype.reset = function () {
    this.accumulator = 0;
    this.totalSteps = 0;
    this.droppedTime = 0;
  };

  // ---------- 工廠與場景搭建輔助 ----------
  function createBox(x, y, width, height, opts) {
    opts = opts || {};
    opts.shape = 'aabb'; opts.x = x; opts.y = y;
    opts.width = width; opts.height = height;
    return new Body(opts);
  }
  function createCircle(x, y, radius, opts) {
    opts = opts || {};
    opts.shape = 'circle'; opts.x = x; opts.y = y; opts.radius = radius;
    return new Body(opts);
  }
  function createStaticBox(x, y, width, height, opts) {
    opts = opts || {}; opts.type = 'static';
    return createBox(x, y, width, height, opts);
  }
  function createFloor(x, y, width, opts) {
    opts = opts || {};
    if (opts.friction == null) opts.friction = 0.8;
    return createStaticBox(x, y, width, num(opts.thickness, 32), opts);
  }
  function createWall(x, y, height, opts) {
    opts = opts || {};
    return createStaticBox(x, y, num(opts.thickness, 32), height, opts);
  }
  function createOneWayPlatform(x, y, width, opts) {
    opts = opts || {};
    opts.type = opts.type || 'static';
    opts.oneWay = true;
    if (opts.layer == null) opts.layer = LAYERS.platform;
    return createBox(x, y, width, num(opts.thickness, 16), opts);
  }
  function createPolygon(x, y, vertices, opts) {
    opts = opts || {};
    opts.shape = 'polygon'; opts.x = x; opts.y = y; opts.vertices = vertices;
    return new Body(opts);
  }
  // 正多邊形頂點
  function regularPolygonVertices(sides, radius, rotation) {
    var verts = [];
    var rot = num(rotation, -Math.PI / 2);
    for (var i = 0; i < sides; i++) {
      var a = rot + i * Math.PI * 2 / sides;
      verts.push({ x: Math.cos(a) * radius, y: Math.sin(a) * radius });
    }
    return verts;
  }
  function createRegularPolygon(x, y, sides, radius, opts) {
    return createPolygon(x, y, regularPolygonVertices(sides, radius), opts);
  }
  // 房間四面牆（回傳剛體陣列）
  function createRoom(world, x, y, width, height, thickness, opts) {
    opts = opts || {};
    var t = num(thickness, 32);
    var walls = [
      createStaticBox(x + width / 2, y + height + t / 2, width + t * 2, t, opts),
      createStaticBox(x + width / 2, y - t / 2, width + t * 2, t, opts),
      createStaticBox(x - t / 2, y + height / 2, t, height, opts),
      createStaticBox(x + width + t / 2, y + height / 2, t, height, opts)
    ];
    if (world) walls.forEach(function (w) { world.addBody(w); });
    return walls;
  }
  // 金字塔堆疊
  function createPyramid(world, baseX, baseY, rows, boxSize, opts) {
    opts = opts || {};
    var bodies = [];
    for (var row = 0; row < rows; row++) {
      var count = rows - row;
      for (var i = 0; i < count; i++) {
        var x = baseX + (i - (count - 1) / 2) * (boxSize + 1);
        var y = baseY - boxSize / 2 - row * (boxSize + 1);
        var body = createBox(x, y, boxSize, boxSize, {
          material: opts.material || 'wood',
          friction: opts.friction, restitution: opts.restitution
        });
        bodies.push(body);
        if (world) world.addBody(body);
      }
    }
    return bodies;
  }
  // 鏈條：以距離關節串連小圓
  function createChain(world, x, y, links, linkLength, opts) {
    opts = opts || {};
    var bodies = [], joints = [];
    var prev = null;
    if (opts.anchorBody) {
      prev = opts.anchorBody;
    } else if (opts.anchor !== false) {
      prev = createStaticBox(x, y, 8, 8, {});
      bodies.push(prev);
      if (world) world.addBody(prev);
    }
    for (var i = 0; i < links; i++) {
      var link = createCircle(x, y + (i + 1) * linkLength,
        num(opts.linkRadius, 6), { material: opts.material || 'metal' });
      bodies.push(link);
      if (world) world.addBody(link);
      if (prev) {
        var joint = new DistanceJoint({
          bodyA: prev, bodyB: link, length: linkLength,
          stiffness: num(opts.stiffness, 0.9)
        });
        joints.push(joint);
        if (world) world.addJoint(joint);
      }
      prev = link;
    }
    return { bodies: bodies, joints: joints, end: prev };
  }
  // 吊橋：兩端錨定、繩索串連木板
  function createBridge(world, x1, y1, x2, y2, planks, opts) {
    opts = opts || {};
    var bodies = [], joints = [];
    var totalLen = dist(x1, y1, x2, y2);
    var plankLen = totalLen / planks;
    var prev = createStaticBox(x1, y1, 10, 10, {});
    bodies.push(prev);
    if (world) world.addBody(prev);
    for (var i = 0; i < planks; i++) {
      var t = (i + 0.5) / planks;
      var plank = createBox(lerp(x1, x2, t), lerp(y1, y2, t) + num(opts.sag, 0) * Math.sin(t * Math.PI),
        plankLen * 0.92, num(opts.plankHeight, 10), { material: 'wood' });
      bodies.push(plank);
      if (world) world.addBody(plank);
      var joint = new RopeJoint({
        bodyA: prev, bodyB: plank, maxLength: plankLen,
        stiffness: num(opts.stiffness, 0.85)
      });
      joints.push(joint);
      if (world) world.addJoint(joint);
      prev = plank;
    }
    var endAnchor = createStaticBox(x2, y2, 10, 10, {});
    bodies.push(endAnchor);
    if (world) world.addBody(endAnchor);
    var endJoint = new RopeJoint({
      bodyA: prev, bodyB: endAnchor, maxLength: plankLen,
      stiffness: num(opts.stiffness, 0.85)
    });
    joints.push(endJoint);
    if (world) world.addJoint(endJoint);
    return { bodies: bodies, joints: joints };
  }
  // 跷蹺板：長板 + 中央釘關節
  function createSeesaw(world, x, y, length, opts) {
    opts = opts || {};
    var pivot = createStaticBox(x, y + num(opts.pivotHeight, 24), 16,
      num(opts.pivotHeight, 24) * 2, {});
    var plank = createBox(x, y, length, num(opts.thickness, 14),
      { material: 'wood', fixedRotation: false });
    plank.fixedRotation = false;
    plank.recomputeInertia();
    var joint = new PinJoint({
      bodyA: pivot, bodyB: plank, anchor: { x: x, y: y },
      angleLimits: { min: -0.45, max: 0.45 }
    });
    if (world) {
      world.addBody(pivot);
      world.addBody(plank);
      world.addJoint(joint);
    }
    return { pivot: pivot, plank: plank, joint: joint };
  }
  // 彈簧平台（彈跳墊）：感測器式，站上給予向上衝量
  function createBouncePad(world, x, y, width, power, opts) {
    opts = opts || {};
    var pad = createStaticBox(x, y, width, num(opts.thickness, 16), {
      restitution: 0, friction: 0.4, name: 'bouncePad'
    });
    pad.userData = { bouncePower: num(power, 900) };
    if (world) {
      world.addBody(pad);
      world.onBeginContact(function (m) {
        var other = m.a === pad ? m.b : (m.b === pad ? m.a : null);
        if (!other || other.type !== 'dynamic') return;
        // 只在由上方落下時彈起
        if (other.y < pad.y) {
          other.vy = -pad.userData.bouncePower;
          other.wake();
        }
      });
    }
    return pad;
  }
  // 輸送帶：靜態平台 + conveyor 力場覆蓋其上方
  function createConveyor(world, x, y, width, beltVx, opts) {
    opts = opts || {};
    var belt = createStaticBox(x, y, width, num(opts.thickness, 20), {
      friction: 0, name: 'conveyor'
    });
    var field = new ForceField({
      type: 'conveyor', beltVx: beltVx, grip: num(opts.grip, 10),
      bounds: makeBounds(x - width / 2, y - num(opts.zoneHeight, 48),
                         x + width / 2, y)
    });
    if (world) {
      world.addBody(belt);
      world.addForceField(field);
    }
    return { body: belt, field: field };
  }
  // 水池：浮力力場 + 可選池壁
  function createWaterPool(world, x, y, width, height, opts) {
    opts = opts || {};
    var field = new ForceField({
      type: 'buoyancy',
      density: num(opts.density, 0.85),
      damping: num(opts.damping, 2.5),
      surfaceY: y,
      bounds: makeBounds(x - width / 2, y, x + width / 2, y + height)
    });
    if (world) world.addForceField(field);
    return field;
  }

  // ---------- 進階輔助 ----------
  // 預測彈道軌跡點（瞄準線、投擲預覽；不考慮碰撞）
  function predictTrajectory(x, y, vx, vy, gravityY, steps, dt) {
    steps = steps || 30;
    dt = dt || 1 / 30;
    var points = [];
    var px = x, py = y, pvx = vx, pvy = vy;
    for (var i = 0; i < steps; i++) {
      pvy += gravityY * dt;
      px += pvx * dt;
      py += pvy * dt;
      points.push({ x: px, y: py, vx: pvx, vy: pvy, t: (i + 1) * dt });
    }
    return points;
  }
  // 以固定角度求擊中目標所需初速（無解回傳 null）
  function solveProjectileSpeed(x, y, targetX, targetY, angle, gravityY) {
    var dx = targetX - x, dy = targetY - y;
    var cos = Math.cos(angle), tan = Math.tan(angle);
    if (abs(cos) < 1e-9 || abs(dx) < 1e-9) return null;
    var denom = 2 * cos * cos * (dx * tan - dy);
    if (denom <= 0) return null;
    var speed2 = gravityY * dx * dx / denom;
    if (speed2 < 0) return null;
    return Math.sqrt(speed2);
  }
  // 以固定初速求擊中目標的兩個角度（低拋/高拋）
  function solveProjectileAngles(x, y, targetX, targetY, speed, gravityY) {
    var dx = targetX - x, dy = targetY - y;
    if (abs(dx) < 1e-9 || speed <= 0) return null;
    var v2 = speed * speed;
    var disc = v2 * v2 - gravityY * (gravityY * dx * dx + 2 * dy * v2);
    if (disc < 0) return null;
    var sqrtDisc = Math.sqrt(disc);
    return {
      low: Math.atan((v2 - sqrtDisc) / (gravityY * dx)),
      high: Math.atan((v2 + sqrtDisc) / (gravityY * dx))
    };
  }
  // 兩剛體是否即將碰撞（相對運動外推 time 秒）
  function willCollide(a, b, time) {
    var probeA = a.clone(), probeB = b.clone();
    probeA.x += a.vx * time; probeA.y += a.vy * time;
    probeB.x += b.vx * time; probeB.y += b.vy * time;
    probeA.invalidateBounds(); probeB.invalidateBounds();
    return collideBodies(probeA, probeB) !== null;
  }
  // 分離重疊的兩剛體（生成時避免嵌入）
  function separateBodies(a, b) {
    var m = collideBodies(a, b);
    if (!m) return false;
    var invSum = a.invMass + b.invMass;
    if (invSum <= 0) {
      // 雙靜態：各退一半
      a.x -= m.normalX * m.penetration / 2;
      a.y -= m.normalY * m.penetration / 2;
      b.x += m.normalX * m.penetration / 2;
      b.y += m.normalY * m.penetration / 2;
    } else {
      a.x -= m.normalX * m.penetration * (a.invMass / invSum);
      a.y -= m.normalY * m.penetration * (a.invMass / invSum);
      b.x += m.normalX * m.penetration * (b.invMass / invSum);
      b.y += m.normalY * m.penetration * (b.invMass / invSum);
    }
    a.invalidateBounds(); b.invalidateBounds();
    return true;
  }
  // 將剛體吸附到地面（向下射線找最近靜態/運動學表面）
  function snapBodyToGround(world, body, maxDistance) {
    var hit = world.raycast(body.x, body.y, 0, 1,
      (maxDistance || 256) + body.halfHeight,
      { ignoreBody: body, ignoreSensors: true });
    if (!hit) return false;
    body.y = hit.y - body.halfHeight;
    if (body.vy > 0) body.vy = 0;
    body.grounded = true;
    body.groundBody = hit.body;
    body.invalidateBounds();
    return true;
  }
  // 世界總動能（效能/穩定性監控）
  function worldKineticEnergy(world) {
    var total = 0;
    for (var i = 0; i < world.bodies.length; i++) {
      if (world.bodies[i].type === 'dynamic') {
        total += world.bodies[i].kineticEnergy();
      }
    }
    return total;
  }
  // 清除飛出邊界的剛體，回傳移除數量
  function cullOutOfBounds(world, bounds, margin) {
    margin = num(margin, 512);
    var expanded = boundsExpand(bounds, margin);
    var removed = 0;
    for (var i = world.bodies.length - 1; i >= 0; i--) {
      var body = world.bodies[i];
      if (body.type !== 'dynamic') continue;
      if (!boundsContainsPoint(expanded, body.x, body.y)) {
        world.removeBody(body);
        removed++;
      }
    }
    return removed;
  }

  // ---------- 匯出 ----------
  E.physics = {
    World: World,
    Body: Body,
    CharacterController: CharacterController,
    SpatialHash: SpatialHash,
    TileCollider: TileCollider,
    ForceField: ForceField,
    MovingPlatform: MovingPlatform,
    TriggerZone: TriggerZone,
    FixedStepper: FixedStepper,
    Joint: Joint,
    DistanceJoint: DistanceJoint,
    SpringJoint: SpringJoint,
    RopeJoint: RopeJoint,
    PinJoint: PinJoint,
    AngleConstraint: AngleConstraint,
    WeldJoint: WeldJoint,
    MouseJoint: MouseJoint,
    createJoint: createJoint,
    MATERIALS: MATERIALS,
    materialByName: materialByName,
    materialNames: materialNames,
    LAYERS: LAYERS,
    // 碰撞檢測
    collideBodies: collideBodies,
    collideAABB: collideAABB,
    collideCircleCircle: collideCircleCircle,
    collideCircleAABB: collideCircleAABB,
    collideCirclePolygon: collideCirclePolygon,
    collidePolygonPolygon: collidePolygonPolygon,
    bodiesOverlap: bodiesOverlap,
    sweptCollide: sweptCollide,
    sweptAABBVsBounds: sweptAABBVsBounds,
    rayVsBounds: rayVsBounds,
    rayVsCircle: rayVsCircle,
    rayVsSegment: rayVsSegment,
    raycastBody: raycastBody,
    // 幾何工具
    pointInBody: pointInBody,
    pointInPolygon: pointInPolygon,
    closestPointOnBody: closestPointOnBody,
    closestPointOnSegment: closestPointOnSegment,
    distancePointToSegment: distancePointToSegment,
    bodyDistance: bodyDistance,
    polygonArea: polygonArea,
    polygonCentroid: polygonCentroid,
    makeBounds: makeBounds,
    boundsOverlap: boundsOverlap,
    boundsContainsPoint: boundsContainsPoint,
    boundsExpand: boundsExpand,
    boundsUnion: boundsUnion,
    boundsIntersection: boundsIntersection,
    // 斜坡
    slopeGroundRatio: slopeGroundRatio,
    slopeGroundY: slopeGroundY,
    slopeAngle: slopeAngle,
    isSlopeType: isSlopeType,
    // 工廠
    createBox: createBox,
    createCircle: createCircle,
    createStaticBox: createStaticBox,
    createFloor: createFloor,
    createWall: createWall,
    createOneWayPlatform: createOneWayPlatform,
    createPolygon: createPolygon,
    createRegularPolygon: createRegularPolygon,
    regularPolygonVertices: regularPolygonVertices,
    createRoom: createRoom,
    createPyramid: createPyramid,
    createChain: createChain,
    createBridge: createBridge,
    createSeesaw: createSeesaw,
    createBouncePad: createBouncePad,
    createConveyor: createConveyor,
    createWaterPool: createWaterPool,
    // 進階輔助
    predictTrajectory: predictTrajectory,
    solveProjectileSpeed: solveProjectileSpeed,
    solveProjectileAngles: solveProjectileAngles,
    willCollide: willCollide,
    separateBodies: separateBodies,
    snapBodyToGround: snapBodyToGround,
    worldKineticEnergy: worldKineticEnergy,
    cullOutOfBounds: cullOutOfBounds,
    // 數學小工具（供其他引擎模組共用）
    clamp: clamp,
    lerp: lerp,
    moveTowards: moveTowards
  };
  E.PhysicsWorld = World;
  E.PhysicsBody = Body;
})();
