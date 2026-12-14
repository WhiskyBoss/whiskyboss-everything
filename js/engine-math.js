globalThis.KOS = globalThis.KOS || {};
(function () {
  'use strict';
  var KOS = globalThis.KOS;
  KOS.engine = KOS.engine || {};
  var E = KOS.engine;

  /* ============================================================
     WhiskyBoss Engine — 數學核心 (engine-math)
     純邏輯、零外部相依、可在 Node vm 以 stub KOS 載入。
     涵蓋：純量、向量、矩陣、幾何、隨機、噪聲、緩動、曲線、
     顏色與常用資料結構。所有角度預設為弧度。
     ============================================================ */

  var PI = Math.PI;
  var TAU = PI * 2;
  var DEG2RAD = PI / 180;
  var RAD2DEG = 180 / PI;
  var EPSILON = 1e-9;

  /* ---------------- 純量函式 ---------------- */

  // 將數值夾在 [min, max] 之間；min > max 時自動交換，避免呼叫端出錯。
  function clamp(v, min, max) {
    if (min > max) { var t = min; min = max; max = t; }
    if (v < min) return min;
    if (v > max) return max;
    return v;
  }

  function clamp01(v) {
    if (v < 0) return 0;
    if (v > 1) return 1;
    return v;
  }

  // 線性插值；t 不夾限，允許外推。
  function lerp(a, b, t) {
    return a + (b - a) * t;
  }

  function lerpClamped(a, b, t) {
    return a + (b - a) * clamp01(t);
  }

  // 反插值：v 在 a..b 之間的比例；a == b 時回傳 0 避免除以零。
  function inverseLerp(a, b, v) {
    if (a === b) return 0;
    return (v - a) / (b - a);
  }

  function remap(v, inMin, inMax, outMin, outMax) {
    return lerp(outMin, outMax, inverseLerp(inMin, inMax, v));
  }

  function remapClamped(v, inMin, inMax, outMin, outMax) {
    return lerp(outMin, outMax, clamp01(inverseLerp(inMin, inMax, v)));
  }

  // 經典 smoothstep：3t²-2t³，兩端導數為零。
  function smoothstep(edge0, edge1, x) {
    var t = clamp01(inverseLerp(edge0, edge1, x));
    return t * t * (3 - 2 * t);
  }

  // smootherstep：6t⁵-15t⁴+10t³，兩端一、二階導數皆為零。
  function smootherstep(edge0, edge1, x) {
    var t = clamp01(inverseLerp(edge0, edge1, x));
    return t * t * t * (t * (t * 6 - 15) + 10);
  }

  function step(edge, x) {
    return x < edge ? 0 : 1;
  }

  function sign(v) {
    if (v > 0) return 1;
    if (v < 0) return -1;
    return 0;
  }

  // 小數部分，永遠落在 [0, 1)。
  function fract(v) {
    return v - Math.floor(v);
  }

  // 在 0..length 之間來回彈跳（三角波）。
  function pingPong(t, length) {
    if (length <= 0) return 0;
    var m = repeat(t, length * 2);
    return length - Math.abs(m - length);
  }

  // 將 t 包覆進 [0, length)。
  function repeat(t, length) {
    if (length <= 0) return 0;
    return clamp(t - Math.floor(t / length) * length, 0, length);
  }

  // 將角度包覆到 [-π, π)。
  function wrapAngle(a) {
    a = (a + PI) % TAU;
    if (a < 0) a += TAU;
    return a - PI;
  }

  // 將角度包覆到 [0, 2π)。
  function wrapAnglePositive(a) {
    a = a % TAU;
    if (a < 0) a += TAU;
    return a;
  }

  // 由 a 到 b 的最短有號角度差，落在 [-π, π)。
  function angleDiff(a, b) {
    return wrapAngle(b - a);
  }

  // 沿最短路徑插值角度。
  function angleLerp(a, b, t) {
    return a + angleDiff(a, b) * t;
  }

  function degToRad(deg) { return deg * DEG2RAD; }
  function radToDeg(rad) { return rad * RAD2DEG; }

  function approxEqual(a, b, eps) {
    var e = (eps === undefined) ? 1e-6 : eps;
    return Math.abs(a - b) <= e;
  }

  // 四捨五入到指定小數位數。
  function roundTo(v, digits) {
    var f = Math.pow(10, digits || 0);
    return Math.round(v * f) / f;
  }

  // 對齊到 step 的倍數（格線吸附）。
  function snap(v, stepSize) {
    if (!stepSize) return v;
    return Math.round(v / stepSize) * stepSize;
  }

  function snapFloor(v, stepSize) {
    if (!stepSize) return v;
    return Math.floor(v / stepSize) * stepSize;
  }

  function snapCeil(v, stepSize) {
    if (!stepSize) return v;
    return Math.ceil(v / stepSize) * stepSize;
  }

  // 以最大步幅朝目標移動，不會 overshoot。
  function moveTowards(current, target, maxDelta) {
    var d = target - current;
    if (Math.abs(d) <= maxDelta) return target;
    return current + sign(d) * Math.abs(maxDelta);
  }

  function moveTowardsAngle(current, target, maxDelta) {
    var d = angleDiff(current, target);
    if (Math.abs(d) <= maxDelta) return target;
    return current + sign(d) * Math.abs(maxDelta);
  }

  // 指數平滑（與幀率無關）：lambda 越大追得越快。
  function damp(current, target, lambda, dt) {
    return lerp(current, target, 1 - Math.exp(-lambda * dt));
  }

  function dampAngle(current, target, lambda, dt) {
    return current + angleDiff(current, target) * (1 - Math.exp(-lambda * dt));
  }

  function minMax(values) {
    var mn = Infinity, mx = -Infinity;
    for (var i = 0; i < values.length; i++) {
      if (values[i] < mn) mn = values[i];
      if (values[i] > mx) mx = values[i];
    }
    return { min: mn, max: mx };
  }

  function sum(values) {
    var s = 0;
    for (var i = 0; i < values.length; i++) s += values[i];
    return s;
  }

  function mean(values) {
    if (!values.length) return 0;
    return sum(values) / values.length;
  }

  function median(values) {
    if (!values.length) return 0;
    var sorted = values.slice().sort(function (a, b) { return a - b; });
    var mid = Math.floor(sorted.length / 2);
    if (sorted.length % 2) return sorted[mid];
    return (sorted[mid - 1] + sorted[mid]) / 2;
  }

  function variance(values) {
    if (!values.length) return 0;
    var m = mean(values), acc = 0;
    for (var i = 0; i < values.length; i++) {
      var d = values[i] - m;
      acc += d * d;
    }
    return acc / values.length;
  }

  function stdDev(values) {
    return Math.sqrt(variance(values));
  }

  function distance1D(a, b) { return Math.abs(b - a); }

  function isPowerOfTwo(n) {
    return n > 0 && (n & (n - 1)) === 0;
  }

  function nextPowerOfTwo(n) {
    if (n <= 1) return 1;
    var p = 1;
    while (p < n) p <<= 1;
    return p;
  }

  function gcd(a, b) {
    a = Math.abs(Math.floor(a));
    b = Math.abs(Math.floor(b));
    while (b) { var t = b; b = a % b; a = t; }
    return a;
  }

  function lcm(a, b) {
    if (!a || !b) return 0;
    return Math.abs(a * b) / gcd(a, b);
  }

  function factorial(n) {
    n = Math.floor(n);
    if (n < 0) return NaN;
    var r = 1;
    for (var i = 2; i <= n; i++) r *= i;
    return r;
  }

  function binomial(n, k) {
    if (k < 0 || k > n) return 0;
    k = Math.min(k, n - k);
    var r = 1;
    for (var i = 0; i < k; i++) r = r * (n - i) / (i + 1);
    return Math.round(r);
  }

  // 解二次方程式 ax²+bx+c=0，回傳實根陣列（0、1 或 2 個）。
  function solveQuadratic(a, b, c) {
    if (Math.abs(a) < EPSILON) {
      if (Math.abs(b) < EPSILON) return [];
      return [-c / b];
    }
    var disc = b * b - 4 * a * c;
    if (disc < 0) return [];
    var sq = Math.sqrt(disc);
    if (disc === 0) return [-b / (2 * a)];
    return [(-b - sq) / (2 * a), (-b + sq) / (2 * a)];
  }

  /* ---------------- 彈簧（臨界阻尼） ---------------- */

  // 臨界阻尼彈簧：以 smoothTime 描述反應速度，數值穩定（Game Programming Gems 公式）。
  function Spring(value, smoothTime, maxSpeed) {
    this.value = value || 0;
    this.velocity = 0;
    this.smoothTime = (smoothTime === undefined) ? 0.3 : Math.max(0.0001, smoothTime);
    this.maxSpeed = (maxSpeed === undefined) ? Infinity : maxSpeed;
  }
  Spring.prototype.set = function (value) {
    this.value = value;
    this.velocity = 0;
    return this;
  };
  Spring.prototype.update = function (target, dt) {
    if (dt <= 0) return this.value;
    var omega = 2 / this.smoothTime;
    var x = omega * dt;
    var exp = 1 / (1 + x + 0.48 * x * x + 0.235 * x * x * x);
    var change = this.value - target;
    var maxChange = this.maxSpeed * this.smoothTime;
    change = clamp(change, -maxChange, maxChange);
    var temp = (this.velocity + omega * change) * dt;
    this.velocity = (this.velocity - omega * temp) * exp;
    var out = target + (change + temp) * exp;
    // 防止 overshoot 穿越目標
    if ((target - this.value > 0) === (out > target)) {
      out = target;
      this.velocity = (out - target) / dt;
    }
    this.value = out;
    return this.value;
  };
  Spring.prototype.isSettled = function (target, eps) {
    var e = (eps === undefined) ? 0.001 : eps;
    return Math.abs(this.value - target) <= e && Math.abs(this.velocity) <= e;
  };

  // 二維彈簧（位置追蹤用），內部用兩個一維彈簧。
  function Spring2D(x, y, smoothTime) {
    this.sx = new Spring(x || 0, smoothTime);
    this.sy = new Spring(y || 0, smoothTime);
  }
  Spring2D.prototype.update = function (tx, ty, dt) {
    return { x: this.sx.update(tx, dt), y: this.sy.update(ty, dt) };
  };
  Spring2D.prototype.set = function (x, y) {
    this.sx.set(x); this.sy.set(y);
    return this;
  };
  Object.defineProperty(Spring2D.prototype, 'x', {
    get: function () { return this.sx.value; }
  });
  Object.defineProperty(Spring2D.prototype, 'y', {
    get: function () { return this.sy.value; }
  });

  /* ---------------- PID 控制器 ---------------- */

  function PID(kp, ki, kd, options) {
    options = options || {};
    this.kp = kp || 0;
    this.ki = ki || 0;
    this.kd = kd || 0;
    this.integral = 0;
    this.prevError = null;
    this.prevMeasurement = null;
    this.outputMin = (options.outputMin === undefined) ? -Infinity : options.outputMin;
    this.outputMax = (options.outputMax === undefined) ? Infinity : options.outputMax;
    this.integralLimit = (options.integralLimit === undefined) ? Infinity : options.integralLimit;
    // derivativeOnMeasurement 可避免 setpoint 突變造成的微分衝擊
    this.derivativeOnMeasurement = !!options.derivativeOnMeasurement;
  }
  PID.prototype.reset = function () {
    this.integral = 0;
    this.prevError = null;
    this.prevMeasurement = null;
  };
  PID.prototype.update = function (setpoint, measurement, dt) {
    if (dt <= 0) dt = EPSILON;
    var error = setpoint - measurement;
    this.integral += error * dt;
    this.integral = clamp(this.integral, -this.integralLimit, this.integralLimit);
    var derivative = 0;
    if (this.derivativeOnMeasurement) {
      if (this.prevMeasurement !== null) {
        derivative = -(measurement - this.prevMeasurement) / dt;
      }
    } else if (this.prevError !== null) {
      derivative = (error - this.prevError) / dt;
    }
    this.prevError = error;
    this.prevMeasurement = measurement;
    var out = this.kp * error + this.ki * this.integral + this.kd * derivative;
    return clamp(out, this.outputMin, this.outputMax);
  };
  PID.prototype.setGains = function (kp, ki, kd) {
    this.kp = kp; this.ki = ki; this.kd = kd;
  };

  /* ---------------- Vec2 ---------------- */

  function Vec2(x, y) {
    this.x = x || 0;
    this.y = y || 0;
  }
  Vec2.zero = function () { return new Vec2(0, 0); };
  Vec2.one = function () { return new Vec2(1, 1); };
  Vec2.up = function () { return new Vec2(0, -1); };
  Vec2.down = function () { return new Vec2(0, 1); };
  Vec2.left = function () { return new Vec2(-1, 0); };
  Vec2.right = function () { return new Vec2(1, 0); };
  Vec2.fromAngle = function (angle, length) {
    var l = (length === undefined) ? 1 : length;
    return new Vec2(Math.cos(angle) * l, Math.sin(angle) * l);
  };
  Vec2.fromArray = function (arr) { return new Vec2(arr[0] || 0, arr[1] || 0); };
  Vec2.fromPolar = function (radius, angle) { return Vec2.fromAngle(angle, radius); };
  // rng 可傳入有 next() 的物件；未傳則用 Math.random。
  Vec2.random = function (rng) {
    var a = (rng ? rng.next() : Math.random()) * TAU;
    return Vec2.fromAngle(a, 1);
  };
  Vec2.randomInCircle = function (radius, rng) {
    var r = radius || 1;
    var a = (rng ? rng.next() : Math.random()) * TAU;
    var d = Math.sqrt(rng ? rng.next() : Math.random()) * r;
    return new Vec2(Math.cos(a) * d, Math.sin(a) * d);
  };
  Vec2.lerp = function (a, b, t) {
    return new Vec2(lerp(a.x, b.x, t), lerp(a.y, b.y, t));
  };
  Vec2.distance = function (a, b) {
    var dx = b.x - a.x, dy = b.y - a.y;
    return Math.sqrt(dx * dx + dy * dy);
  };
  Vec2.distanceSq = function (a, b) {
    var dx = b.x - a.x, dy = b.y - a.y;
    return dx * dx + dy * dy;
  };
  Vec2.dot = function (a, b) { return a.x * b.x + a.y * b.y; };
  Vec2.cross = function (a, b) { return a.x * b.y - a.y * b.x; };
  Vec2.min = function (a, b) {
    return new Vec2(Math.min(a.x, b.x), Math.min(a.y, b.y));
  };
  Vec2.max = function (a, b) {
    return new Vec2(Math.max(a.x, b.x), Math.max(a.y, b.y));
  };
  Vec2.angleBetween = function (a, b) {
    var d = a.length() * b.length();
    if (d < EPSILON) return 0;
    return Math.acos(clamp(Vec2.dot(a, b) / d, -1, 1));
  };
  Vec2.signedAngle = function (a, b) {
    return Math.atan2(Vec2.cross(a, b), Vec2.dot(a, b));
  };

  Vec2.prototype.clone = function () { return new Vec2(this.x, this.y); };
  Vec2.prototype.set = function (x, y) { this.x = x; this.y = y; return this; };
  Vec2.prototype.copy = function (v) { this.x = v.x; this.y = v.y; return this; };
  Vec2.prototype.add = function (v) { return new Vec2(this.x + v.x, this.y + v.y); };
  Vec2.prototype.sub = function (v) { return new Vec2(this.x - v.x, this.y - v.y); };
  Vec2.prototype.addSelf = function (v) { this.x += v.x; this.y += v.y; return this; };
  Vec2.prototype.subSelf = function (v) { this.x -= v.x; this.y -= v.y; return this; };
  Vec2.prototype.scale = function (s) { return new Vec2(this.x * s, this.y * s); };
  Vec2.prototype.scaleSelf = function (s) { this.x *= s; this.y *= s; return this; };
  Vec2.prototype.mul = function (v) { return new Vec2(this.x * v.x, this.y * v.y); };
  Vec2.prototype.div = function (v) {
    return new Vec2(v.x !== 0 ? this.x / v.x : 0, v.y !== 0 ? this.y / v.y : 0);
  };
  Vec2.prototype.negate = function () { return new Vec2(-this.x, -this.y); };
  Vec2.prototype.dot = function (v) { return this.x * v.x + this.y * v.y; };
  // 二維外積（z 分量），正值表示 v 在本向量逆時針方向。
  Vec2.prototype.cross = function (v) { return this.x * v.y - this.y * v.x; };
  Vec2.prototype.length = function () {
    return Math.sqrt(this.x * this.x + this.y * this.y);
  };
  Vec2.prototype.lengthSq = function () { return this.x * this.x + this.y * this.y; };
  Vec2.prototype.manhattan = function () {
    return Math.abs(this.x) + Math.abs(this.y);
  };
  Vec2.prototype.normalize = function () {
    var l = this.length();
    if (l < EPSILON) return new Vec2(0, 0);
    return new Vec2(this.x / l, this.y / l);
  };
  Vec2.prototype.normalizeSelf = function () {
    var l = this.length();
    if (l >= EPSILON) { this.x /= l; this.y /= l; }
    return this;
  };
  Vec2.prototype.isZero = function (eps) {
    return this.lengthSq() <= (eps || EPSILON) * (eps || EPSILON);
  };
  Vec2.prototype.angle = function () { return Math.atan2(this.y, this.x); };
  Vec2.prototype.rotate = function (angle) {
    var c = Math.cos(angle), s = Math.sin(angle);
    return new Vec2(this.x * c - this.y * s, this.x * s + this.y * c);
  };
  Vec2.prototype.rotateAround = function (center, angle) {
    return center.add(this.sub(center).rotate(angle));
  };
  // 垂直向量：perp 為逆時針 90°（螢幕座標 y 向下時視覺為順時針）。
  Vec2.prototype.perp = function () { return new Vec2(-this.y, this.x); };
  Vec2.prototype.perpCW = function () { return new Vec2(this.y, -this.x); };
  // 沿法線 n（假設已單位化）反射。
  Vec2.prototype.reflect = function (n) {
    var d = 2 * this.dot(n);
    return new Vec2(this.x - d * n.x, this.y - d * n.y);
  };
  // 投影到 v 上。
  Vec2.prototype.project = function (v) {
    var denom = v.lengthSq();
    if (denom < EPSILON) return new Vec2(0, 0);
    var s = this.dot(v) / denom;
    return new Vec2(v.x * s, v.y * s);
  };
  Vec2.prototype.reject = function (v) { return this.sub(this.project(v)); };
  Vec2.prototype.lerp = function (v, t) { return Vec2.lerp(this, v, t); };
  // 球面插值近似：沿角度最短路徑、長度線性插值，適合方向混合。
  Vec2.prototype.slerp = function (v, t) {
    var a0 = this.angle(), a1 = v.angle();
    var len = lerp(this.length(), v.length(), t);
    return Vec2.fromAngle(angleLerp(a0, a1, t), len);
  };
  Vec2.prototype.clampLength = function (maxLen) {
    var l = this.length();
    if (l <= maxLen || l < EPSILON) return this.clone();
    return this.scale(maxLen / l);
  };
  Vec2.prototype.withLength = function (len) {
    var n = this.normalize();
    return n.scale(len);
  };
  Vec2.prototype.distanceTo = function (v) { return Vec2.distance(this, v); };
  Vec2.prototype.distanceSqTo = function (v) { return Vec2.distanceSq(this, v); };
  Vec2.prototype.equals = function (v, eps) {
    var e = (eps === undefined) ? EPSILON : eps;
    return Math.abs(this.x - v.x) <= e && Math.abs(this.y - v.y) <= e;
  };
  Vec2.prototype.abs = function () {
    return new Vec2(Math.abs(this.x), Math.abs(this.y));
  };
  Vec2.prototype.floor = function () {
    return new Vec2(Math.floor(this.x), Math.floor(this.y));
  };
  Vec2.prototype.ceil = function () {
    return new Vec2(Math.ceil(this.x), Math.ceil(this.y));
  };
  Vec2.prototype.round = function () {
    return new Vec2(Math.round(this.x), Math.round(this.y));
  };
  Vec2.prototype.clamp = function (min, max) {
    return new Vec2(clamp(this.x, min.x, max.x), clamp(this.y, min.y, max.y));
  };
  Vec2.prototype.moveTowards = function (target, maxDelta) {
    var d = target.sub(this);
    var dist = d.length();
    if (dist <= maxDelta || dist < EPSILON) return target.clone();
    return this.add(d.scale(maxDelta / dist));
  };
  Vec2.prototype.toArray = function () { return [this.x, this.y]; };
  Vec2.prototype.toString = function () {
    return '(' + roundTo(this.x, 3) + ', ' + roundTo(this.y, 3) + ')';
  };

  /* ---------------- Vec3 ---------------- */

  function Vec3(x, y, z) {
    this.x = x || 0;
    this.y = y || 0;
    this.z = z || 0;
  }
  Vec3.zero = function () { return new Vec3(0, 0, 0); };
  Vec3.one = function () { return new Vec3(1, 1, 1); };
  Vec3.up = function () { return new Vec3(0, 1, 0); };
  Vec3.forward = function () { return new Vec3(0, 0, -1); };
  Vec3.right = function () { return new Vec3(1, 0, 0); };
  Vec3.fromArray = function (arr) {
    return new Vec3(arr[0] || 0, arr[1] || 0, arr[2] || 0);
  };
  Vec3.fromSpherical = function (radius, theta, phi) {
    var sp = Math.sin(phi);
    return new Vec3(
      radius * sp * Math.cos(theta),
      radius * Math.cos(phi),
      radius * sp * Math.sin(theta)
    );
  };
  Vec3.random = function (rng) {
    // Marsaglia 方法均勻取樣單位球面
    var u, v, s;
    do {
      u = (rng ? rng.next() : Math.random()) * 2 - 1;
      v = (rng ? rng.next() : Math.random()) * 2 - 1;
      s = u * u + v * v;
    } while (s >= 1 || s < EPSILON);
    var f = 2 * Math.sqrt(1 - s);
    return new Vec3(u * f, v * f, 1 - 2 * s);
  };
  Vec3.lerp = function (a, b, t) {
    return new Vec3(lerp(a.x, b.x, t), lerp(a.y, b.y, t), lerp(a.z, b.z, t));
  };
  Vec3.distance = function (a, b) {
    var dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z;
    return Math.sqrt(dx * dx + dy * dy + dz * dz);
  };
  Vec3.dot = function (a, b) { return a.x * b.x + a.y * b.y + a.z * b.z; };
  Vec3.cross = function (a, b) {
    return new Vec3(
      a.y * b.z - a.z * b.y,
      a.z * b.x - a.x * b.z,
      a.x * b.y - a.y * b.x
    );
  };
  Vec3.angleBetween = function (a, b) {
    var d = a.length() * b.length();
    if (d < EPSILON) return 0;
    return Math.acos(clamp(Vec3.dot(a, b) / d, -1, 1));
  };

  Vec3.prototype.clone = function () { return new Vec3(this.x, this.y, this.z); };
  Vec3.prototype.set = function (x, y, z) {
    this.x = x; this.y = y; this.z = z; return this;
  };
  Vec3.prototype.copy = function (v) {
    this.x = v.x; this.y = v.y; this.z = v.z; return this;
  };
  Vec3.prototype.add = function (v) {
    return new Vec3(this.x + v.x, this.y + v.y, this.z + v.z);
  };
  Vec3.prototype.sub = function (v) {
    return new Vec3(this.x - v.x, this.y - v.y, this.z - v.z);
  };
  Vec3.prototype.addSelf = function (v) {
    this.x += v.x; this.y += v.y; this.z += v.z; return this;
  };
  Vec3.prototype.subSelf = function (v) {
    this.x -= v.x; this.y -= v.y; this.z -= v.z; return this;
  };
  Vec3.prototype.scale = function (s) {
    return new Vec3(this.x * s, this.y * s, this.z * s);
  };
  Vec3.prototype.scaleSelf = function (s) {
    this.x *= s; this.y *= s; this.z *= s; return this;
  };
  Vec3.prototype.mul = function (v) {
    return new Vec3(this.x * v.x, this.y * v.y, this.z * v.z);
  };
  Vec3.prototype.negate = function () { return new Vec3(-this.x, -this.y, -this.z); };
  Vec3.prototype.dot = function (v) { return Vec3.dot(this, v); };
  Vec3.prototype.cross = function (v) { return Vec3.cross(this, v); };
  Vec3.prototype.length = function () {
    return Math.sqrt(this.x * this.x + this.y * this.y + this.z * this.z);
  };
  Vec3.prototype.lengthSq = function () {
    return this.x * this.x + this.y * this.y + this.z * this.z;
  };
  Vec3.prototype.normalize = function () {
    var l = this.length();
    if (l < EPSILON) return new Vec3(0, 0, 0);
    return new Vec3(this.x / l, this.y / l, this.z / l);
  };
  Vec3.prototype.normalizeSelf = function () {
    var l = this.length();
    if (l >= EPSILON) { this.x /= l; this.y /= l; this.z /= l; }
    return this;
  };
  Vec3.prototype.reflect = function (n) {
    var d = 2 * this.dot(n);
    return new Vec3(this.x - d * n.x, this.y - d * n.y, this.z - d * n.z);
  };
  Vec3.prototype.project = function (v) {
    var denom = v.lengthSq();
    if (denom < EPSILON) return new Vec3(0, 0, 0);
    return v.scale(this.dot(v) / denom);
  };
  Vec3.prototype.lerp = function (v, t) { return Vec3.lerp(this, v, t); };
  // 真正的球面線性插值（方向），長度另外線性插值。
  Vec3.prototype.slerp = function (v, t) {
    var a = this.normalize(), b = v.normalize();
    var dot = clamp(a.dot(b), -1, 1);
    var theta = Math.acos(dot) * t;
    var rel = b.sub(a.scale(dot)).normalize();
    var dir = a.scale(Math.cos(theta)).add(rel.scale(Math.sin(theta)));
    return dir.scale(lerp(this.length(), v.length(), t));
  };
  // 繞任意軸旋轉（Rodrigues 公式），axis 假設已單位化。
  Vec3.prototype.rotateAroundAxis = function (axis, angle) {
    var c = Math.cos(angle), s = Math.sin(angle);
    var term1 = this.scale(c);
    var term2 = axis.cross(this).scale(s);
    var term3 = axis.scale(axis.dot(this) * (1 - c));
    return term1.add(term2).add(term3);
  };
  Vec3.prototype.rotateX = function (a) {
    var c = Math.cos(a), s = Math.sin(a);
    return new Vec3(this.x, this.y * c - this.z * s, this.y * s + this.z * c);
  };
  Vec3.prototype.rotateY = function (a) {
    var c = Math.cos(a), s = Math.sin(a);
    return new Vec3(this.x * c + this.z * s, this.y, -this.x * s + this.z * c);
  };
  Vec3.prototype.rotateZ = function (a) {
    var c = Math.cos(a), s = Math.sin(a);
    return new Vec3(this.x * c - this.y * s, this.x * s + this.y * c, this.z);
  };
  Vec3.prototype.clampLength = function (maxLen) {
    var l = this.length();
    if (l <= maxLen || l < EPSILON) return this.clone();
    return this.scale(maxLen / l);
  };
  Vec3.prototype.distanceTo = function (v) { return Vec3.distance(this, v); };
  Vec3.prototype.equals = function (v, eps) {
    var e = (eps === undefined) ? EPSILON : eps;
    return Math.abs(this.x - v.x) <= e &&
      Math.abs(this.y - v.y) <= e &&
      Math.abs(this.z - v.z) <= e;
  };
  Vec3.prototype.toVec2 = function () { return new Vec2(this.x, this.y); };
  Vec3.prototype.toArray = function () { return [this.x, this.y, this.z]; };
  Vec3.prototype.toString = function () {
    return '(' + roundTo(this.x, 3) + ', ' + roundTo(this.y, 3) +
      ', ' + roundTo(this.z, 3) + ')';
  };

  /* ---------------- Mat3（2D 仿射） ----------------
     儲存格式（列優先概念、陣列 a..f）：
       | a c e |
       | b d f |
       | 0 0 1 |
     與 Canvas setTransform(a,b,c,d,e,f) 相同順序，方便直接套用。 */

  function Mat3(a, b, c, d, e, f) {
    this.a = (a === undefined) ? 1 : a;
    this.b = b || 0;
    this.c = c || 0;
    this.d = (d === undefined) ? 1 : d;
    this.e = e || 0;
    this.f = f || 0;
  }
  Mat3.identity = function () { return new Mat3(); };
  Mat3.translation = function (x, y) { return new Mat3(1, 0, 0, 1, x, y); };
  Mat3.rotation = function (angle) {
    var c = Math.cos(angle), s = Math.sin(angle);
    return new Mat3(c, s, -s, c, 0, 0);
  };
  Mat3.scaling = function (sx, sy) {
    return new Mat3(sx, 0, 0, (sy === undefined) ? sx : sy, 0, 0);
  };
  Mat3.skew = function (skewX, skewY) {
    return new Mat3(1, Math.tan(skewY || 0), Math.tan(skewX || 0), 1, 0, 0);
  };
  // 由位置/旋轉/縮放/原點組成（遊戲物件最常用）。
  Mat3.compose = function (x, y, rotation, sx, sy, pivotX, pivotY) {
    var m = Mat3.translation(x, y)
      .multiply(Mat3.rotation(rotation || 0))
      .multiply(Mat3.scaling(sx === undefined ? 1 : sx, sy));
    if (pivotX || pivotY) {
      m = m.multiply(Mat3.translation(-(pivotX || 0), -(pivotY || 0)));
    }
    return m;
  };
  Mat3.fromArray = function (arr) {
    return new Mat3(arr[0], arr[1], arr[2], arr[3], arr[4], arr[5]);
  };

  Mat3.prototype.clone = function () {
    return new Mat3(this.a, this.b, this.c, this.d, this.e, this.f);
  };
  Mat3.prototype.copy = function (m) {
    this.a = m.a; this.b = m.b; this.c = m.c;
    this.d = m.d; this.e = m.e; this.f = m.f;
    return this;
  };
  Mat3.prototype.setIdentity = function () {
    this.a = 1; this.b = 0; this.c = 0;
    this.d = 1; this.e = 0; this.f = 0;
    return this;
  };
  // 回傳 this * m（先套用 m，再套用 this）。
  Mat3.prototype.multiply = function (m) {
    return new Mat3(
      this.a * m.a + this.c * m.b,
      this.b * m.a + this.d * m.b,
      this.a * m.c + this.c * m.d,
      this.b * m.c + this.d * m.d,
      this.a * m.e + this.c * m.f + this.e,
      this.b * m.e + this.d * m.f + this.f
    );
  };
  Mat3.prototype.multiplySelf = function (m) {
    return this.copy(this.multiply(m));
  };
  Mat3.prototype.translate = function (x, y) {
    return this.multiply(Mat3.translation(x, y));
  };
  Mat3.prototype.rotate = function (angle) {
    return this.multiply(Mat3.rotation(angle));
  };
  Mat3.prototype.scale = function (sx, sy) {
    return this.multiply(Mat3.scaling(sx, sy));
  };
  Mat3.prototype.determinant = function () {
    return this.a * this.d - this.b * this.c;
  };
  // 奇異矩陣（det≈0）回傳 null，呼叫端需處理。
  Mat3.prototype.invert = function () {
    var det = this.determinant();
    if (Math.abs(det) < EPSILON) return null;
    var inv = 1 / det;
    return new Mat3(
      this.d * inv,
      -this.b * inv,
      -this.c * inv,
      this.a * inv,
      (this.c * this.f - this.d * this.e) * inv,
      (this.b * this.e - this.a * this.f) * inv
    );
  };
  Mat3.prototype.transformPoint = function (p) {
    return new Vec2(
      this.a * p.x + this.c * p.y + this.e,
      this.b * p.x + this.d * p.y + this.f
    );
  };
  // 方向向量不受平移影響。
  Mat3.prototype.transformVector = function (v) {
    return new Vec2(
      this.a * v.x + this.c * v.y,
      this.b * v.x + this.d * v.y
    );
  };
  // 分解出平移、旋轉、縮放（假設無切變；切變會被吸收進縮放近似）。
  Mat3.prototype.decompose = function () {
    var sx = Math.sqrt(this.a * this.a + this.b * this.b);
    var det = this.determinant();
    var sy = sx > EPSILON ? det / sx : 0;
    return {
      x: this.e,
      y: this.f,
      rotation: Math.atan2(this.b, this.a),
      scaleX: sx,
      scaleY: sy
    };
  };
  Mat3.prototype.toArray = function () {
    return [this.a, this.b, this.c, this.d, this.e, this.f];
  };
  Mat3.prototype.equals = function (m, eps) {
    var e = (eps === undefined) ? EPSILON : eps;
    return Math.abs(this.a - m.a) <= e && Math.abs(this.b - m.b) <= e &&
      Math.abs(this.c - m.c) <= e && Math.abs(this.d - m.d) <= e &&
      Math.abs(this.e - m.e) <= e && Math.abs(this.f - m.f) <= e;
  };

  /* ---------------- Mat4（最小可用版） ----------------
     列優先儲存（與 WebGL uniformMatrix4fv 相同），m[0..15]。 */

  function Mat4(elements) {
    this.m = elements ? elements.slice(0, 16) : [
      1, 0, 0, 0,
      0, 1, 0, 0,
      0, 0, 1, 0,
      0, 0, 0, 1
    ];
  }
  Mat4.identity = function () { return new Mat4(); };
  Mat4.translation = function (x, y, z) {
    var r = new Mat4();
    r.m[12] = x; r.m[13] = y; r.m[14] = z;
    return r;
  };
  Mat4.scaling = function (sx, sy, sz) {
    var r = new Mat4();
    r.m[0] = sx;
    r.m[5] = (sy === undefined) ? sx : sy;
    r.m[10] = (sz === undefined) ? sx : sz;
    return r;
  };
  Mat4.rotationX = function (a) {
    var c = Math.cos(a), s = Math.sin(a), r = new Mat4();
    r.m[5] = c; r.m[6] = s; r.m[9] = -s; r.m[10] = c;
    return r;
  };
  Mat4.rotationY = function (a) {
    var c = Math.cos(a), s = Math.sin(a), r = new Mat4();
    r.m[0] = c; r.m[2] = -s; r.m[8] = s; r.m[10] = c;
    return r;
  };
  Mat4.rotationZ = function (a) {
    var c = Math.cos(a), s = Math.sin(a), r = new Mat4();
    r.m[0] = c; r.m[1] = s; r.m[4] = -s; r.m[5] = c;
    return r;
  };
  Mat4.rotationAxis = function (axis, angle) {
    var n = axis.normalize();
    var x = n.x, y = n.y, z = n.z;
    var c = Math.cos(angle), s = Math.sin(angle), t = 1 - c;
    var r = new Mat4();
    r.m[0] = t * x * x + c;     r.m[1] = t * x * y + s * z; r.m[2] = t * x * z - s * y;
    r.m[4] = t * x * y - s * z; r.m[5] = t * y * y + c;     r.m[6] = t * y * z + s * x;
    r.m[8] = t * x * z + s * y; r.m[9] = t * y * z - s * x; r.m[10] = t * z * z + c;
    return r;
  };
  // OpenGL 風格透視投影，fovY 為弧度，NDC z ∈ [-1, 1]。
  Mat4.perspective = function (fovY, aspect, near, far) {
    var f = 1 / Math.tan(fovY / 2);
    var r = new Mat4();
    r.m[0] = f / aspect;
    r.m[5] = f;
    r.m[10] = (far + near) / (near - far);
    r.m[11] = -1;
    r.m[14] = (2 * far * near) / (near - far);
    r.m[15] = 0;
    return r;
  };
  Mat4.ortho = function (left, right, bottom, top, near, far) {
    var r = new Mat4();
    r.m[0] = 2 / (right - left);
    r.m[5] = 2 / (top - bottom);
    r.m[10] = -2 / (far - near);
    r.m[12] = -(right + left) / (right - left);
    r.m[13] = -(top + bottom) / (top - bottom);
    r.m[14] = -(far + near) / (far - near);
    return r;
  };
  // 右手座標、相機看向 -Z 的 view matrix。
  Mat4.lookAt = function (eye, center, up) {
    var z = eye.sub(center).normalize();
    var x = up.cross(z).normalize();
    if (x.lengthSq() < EPSILON) x = new Vec3(1, 0, 0);
    var y = z.cross(x);
    var r = new Mat4();
    r.m[0] = x.x; r.m[1] = y.x; r.m[2] = z.x;
    r.m[4] = x.y; r.m[5] = y.y; r.m[6] = z.y;
    r.m[8] = x.z; r.m[9] = y.z; r.m[10] = z.z;
    r.m[12] = -x.dot(eye);
    r.m[13] = -y.dot(eye);
    r.m[14] = -z.dot(eye);
    return r;
  };

  Mat4.prototype.clone = function () { return new Mat4(this.m); };
  Mat4.prototype.multiply = function (other) {
    var a = this.m, b = other.m, out = new Array(16);
    for (var col = 0; col < 4; col++) {
      for (var row = 0; row < 4; row++) {
        var sum = 0;
        for (var k = 0; k < 4; k++) sum += a[k * 4 + row] * b[col * 4 + k];
        out[col * 4 + row] = sum;
      }
    }
    return new Mat4(out);
  };
  Mat4.prototype.transpose = function () {
    var out = new Array(16);
    for (var col = 0; col < 4; col++) {
      for (var row = 0; row < 4; row++) out[row * 4 + col] = this.m[col * 4 + row];
    }
    return new Mat4(out);
  };
  // 一般 4x4 反矩陣（餘因子展開）；奇異時回傳 null。
  Mat4.prototype.invert = function () {
    // Gauss-Jordan 消去法求反矩陣（列優先儲存，內部轉成列列式操作）
    var a = [];
    var j, col, row;
    for (row = 0; row < 4; row++) {
      a.push([]);
      for (col = 0; col < 4; col++) a[row].push(this.m[col * 4 + row]);
      for (col = 0; col < 4; col++) a[row].push(row === col ? 1 : 0);
    }
    for (col = 0; col < 4; col++) {
      // 部分樞軸：選絕對值最大的列交換，提升數值穩定性
      var pivotRow = col;
      var pivotAbs = Math.abs(a[col][col]);
      for (row = col + 1; row < 4; row++) {
        if (Math.abs(a[row][col]) > pivotAbs) {
          pivotAbs = Math.abs(a[row][col]);
          pivotRow = row;
        }
      }
      if (pivotAbs < EPSILON) return null;
      if (pivotRow !== col) {
        var tmpRow = a[col]; a[col] = a[pivotRow]; a[pivotRow] = tmpRow;
      }
      var pivot = a[col][col];
      for (j = 0; j < 8; j++) a[col][j] /= pivot;
      for (row = 0; row < 4; row++) {
        if (row === col) continue;
        var factor = a[row][col];
        if (factor === 0) continue;
        for (j = 0; j < 8; j++) a[row][j] -= factor * a[col][j];
      }
    }
    var out = new Array(16);
    for (row = 0; row < 4; row++) {
      for (col = 0; col < 4; col++) out[col * 4 + row] = a[row][4 + col];
    }
    return new Mat4(out);
  };
  // 含透視除法；w≈0 時回傳原點投影的近似值。
  Mat4.prototype.transformPoint = function (p) {
    var m = this.m;
    var x = m[0] * p.x + m[4] * p.y + m[8] * p.z + m[12];
    var y = m[1] * p.x + m[5] * p.y + m[9] * p.z + m[13];
    var z = m[2] * p.x + m[6] * p.y + m[10] * p.z + m[14];
    var w = m[3] * p.x + m[7] * p.y + m[11] * p.z + m[15];
    if (Math.abs(w) > EPSILON && w !== 1) { x /= w; y /= w; z /= w; }
    return new Vec3(x, y, z);
  };
  Mat4.prototype.transformVector = function (v) {
    var m = this.m;
    return new Vec3(
      m[0] * v.x + m[4] * v.y + m[8] * v.z,
      m[1] * v.x + m[5] * v.y + m[9] * v.z,
      m[2] * v.x + m[6] * v.y + m[10] * v.z
    );
  };
  Mat4.prototype.getTranslation = function () {
    return new Vec3(this.m[12], this.m[13], this.m[14]);
  };
  Mat4.prototype.toArray = function () { return this.m.slice(); };

  /* ---------------- Rect（AABB） ---------------- */

  function Rect(x, y, width, height) {
    this.x = x || 0;
    this.y = y || 0;
    this.width = width || 0;
    this.height = height || 0;
  }
  Rect.fromCenter = function (cx, cy, w, h) {
    return new Rect(cx - w / 2, cy - h / 2, w, h);
  };
  Rect.fromPoints = function (points) {
    if (!points.length) return new Rect(0, 0, 0, 0);
    var minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (var i = 0; i < points.length; i++) {
      minX = Math.min(minX, points[i].x);
      minY = Math.min(minY, points[i].y);
      maxX = Math.max(maxX, points[i].x);
      maxY = Math.max(maxY, points[i].y);
    }
    return new Rect(minX, minY, maxX - minX, maxY - minY);
  };
  Object.defineProperty(Rect.prototype, 'left', {
    get: function () { return Math.min(this.x, this.x + this.width); }
  });
  Object.defineProperty(Rect.prototype, 'right', {
    get: function () { return Math.max(this.x, this.x + this.width); }
  });
  Object.defineProperty(Rect.prototype, 'top', {
    get: function () { return Math.min(this.y, this.y + this.height); }
  });
  Object.defineProperty(Rect.prototype, 'bottom', {
    get: function () { return Math.max(this.y, this.y + this.height); }
  });
  Rect.prototype.clone = function () {
    return new Rect(this.x, this.y, this.width, this.height);
  };
  Rect.prototype.center = function () {
    return new Vec2(this.x + this.width / 2, this.y + this.height / 2);
  };
  Rect.prototype.area = function () {
    return Math.abs(this.width * this.height);
  };
  Rect.prototype.perimeter = function () {
    return 2 * (Math.abs(this.width) + Math.abs(this.height));
  };
  Rect.prototype.containsPoint = function (p) {
    return p.x >= this.left && p.x <= this.right &&
      p.y >= this.top && p.y <= this.bottom;
  };
  Rect.prototype.containsRect = function (r) {
    return r.left >= this.left && r.right <= this.right &&
      r.top >= this.top && r.bottom <= this.bottom;
  };
  Rect.prototype.intersects = function (r) {
    return this.left < r.right && this.right > r.left &&
      this.top < r.bottom && this.bottom > r.top;
  };
  // 交集矩形；不相交回傳 null。
  Rect.prototype.intersection = function (r) {
    var x = Math.max(this.left, r.left);
    var y = Math.max(this.top, r.top);
    var right = Math.min(this.right, r.right);
    var bottom = Math.min(this.bottom, r.bottom);
    if (right <= x || bottom <= y) return null;
    return new Rect(x, y, right - x, bottom - y);
  };
  Rect.prototype.union = function (r) {
    var x = Math.min(this.left, r.left);
    var y = Math.min(this.top, r.top);
    var right = Math.max(this.right, r.right);
    var bottom = Math.max(this.bottom, r.bottom);
    return new Rect(x, y, right - x, bottom - y);
  };
  Rect.prototype.expand = function (amount) {
    return new Rect(
      this.x - amount, this.y - amount,
      this.width + amount * 2, this.height + amount * 2
    );
  };
  Rect.prototype.expandToInclude = function (p) {
    var left = Math.min(this.left, p.x);
    var top = Math.min(this.top, p.y);
    var right = Math.max(this.right, p.x);
    var bottom = Math.max(this.bottom, p.y);
    return new Rect(left, top, right - left, bottom - top);
  };
  Rect.prototype.closestPoint = function (p) {
    return new Vec2(
      clamp(p.x, this.left, this.right),
      clamp(p.y, this.top, this.bottom)
    );
  };
  Rect.prototype.distanceToPoint = function (p) {
    return Vec2.distance(p, this.closestPoint(p));
  };
  Rect.prototype.corners = function () {
    return [
      new Vec2(this.left, this.top),
      new Vec2(this.right, this.top),
      new Vec2(this.right, this.bottom),
      new Vec2(this.left, this.bottom)
    ];
  };
  Rect.prototype.randomPoint = function (rng) {
    var rx = rng ? rng.next() : Math.random();
    var ry = rng ? rng.next() : Math.random();
    return new Vec2(this.left + rx * (this.right - this.left),
      this.top + ry * (this.bottom - this.top));
  };
  // AABB 對 AABB 的最小穿透向量（MTV），不相交回傳 null。
  Rect.prototype.penetration = function (r) {
    var overlapX = Math.min(this.right, r.right) - Math.max(this.left, r.left);
    var overlapY = Math.min(this.bottom, r.bottom) - Math.max(this.top, r.top);
    if (overlapX <= 0 || overlapY <= 0) return null;
    var dx = this.center().x < r.center().x ? -overlapX : overlapX;
    var dy = this.center().y < r.center().y ? -overlapY : overlapY;
    if (overlapX < overlapY) return new Vec2(dx, 0);
    return new Vec2(0, dy);
  };

  /* ---------------- Circle ---------------- */

  function Circle(x, y, radius) {
    this.x = x || 0;
    this.y = y || 0;
    this.radius = radius || 0;
  }
  Circle.prototype.clone = function () {
    return new Circle(this.x, this.y, this.radius);
  };
  Circle.prototype.center = function () { return new Vec2(this.x, this.y); };
  Circle.prototype.area = function () { return PI * this.radius * this.radius; };
  Circle.prototype.circumference = function () { return TAU * this.radius; };
  Circle.prototype.containsPoint = function (p) {
    var dx = p.x - this.x, dy = p.y - this.y;
    return dx * dx + dy * dy <= this.radius * this.radius;
  };
  Circle.prototype.intersectsCircle = function (c) {
    var dx = c.x - this.x, dy = c.y - this.y;
    var r = this.radius + c.radius;
    return dx * dx + dy * dy < r * r;
  };
  Circle.prototype.intersectsRect = function (rect) {
    var closest = rect.closestPoint(this.center());
    return this.containsPoint(closest);
  };
  Circle.prototype.closestPoint = function (p) {
    var d = new Vec2(p.x - this.x, p.y - this.y);
    if (d.lengthSq() < EPSILON) return new Vec2(this.x + this.radius, this.y);
    return this.center().add(d.normalize().scale(this.radius));
  };
  Circle.prototype.bounds = function () {
    return new Rect(
      this.x - this.radius, this.y - this.radius,
      this.radius * 2, this.radius * 2
    );
  };
  Circle.prototype.pointAt = function (angle) {
    return new Vec2(
      this.x + Math.cos(angle) * this.radius,
      this.y + Math.sin(angle) * this.radius
    );
  };
  // 兩圓交點（0、1 或 2 個）。
  Circle.prototype.intersectionPoints = function (c) {
    var dx = c.x - this.x, dy = c.y - this.y;
    var d = Math.sqrt(dx * dx + dy * dy);
    if (d > this.radius + c.radius) return [];
    if (d < Math.abs(this.radius - c.radius)) return [];
    if (d < EPSILON) return [];
    var a = (this.radius * this.radius - c.radius * c.radius + d * d) / (2 * d);
    var hSq = this.radius * this.radius - a * a;
    var h = hSq > 0 ? Math.sqrt(hSq) : 0;
    var xm = this.x + a * dx / d;
    var ym = this.y + a * dy / d;
    var rx = -dy * h / d, ry = dx * h / d;
    if (h < EPSILON) return [new Vec2(xm, ym)];
    return [new Vec2(xm + rx, ym + ry), new Vec2(xm - rx, ym - ry)];
  };
  // 圓對圓 MTV（把 this 推開 c 的向量），不相交回傳 null。
  Circle.prototype.penetration = function (c) {
    var d = new Vec2(this.x - c.x, this.y - c.y);
    var dist = d.length();
    var overlap = this.radius + c.radius - dist;
    if (overlap <= 0) return null;
    if (dist < EPSILON) return new Vec2(overlap, 0);
    return d.scale(overlap / dist);
  };

  /* ---------------- Segment ---------------- */

  function Segment(a, b) {
    this.a = a.clone ? a.clone() : new Vec2(a.x, a.y);
    this.b = b.clone ? b.clone() : new Vec2(b.x, b.y);
  }
  Segment.prototype.clone = function () { return new Segment(this.a, this.b); };
  Segment.prototype.length = function () { return Vec2.distance(this.a, this.b); };
  Segment.prototype.lengthSq = function () {
    return Vec2.distanceSq(this.a, this.b);
  };
  Segment.prototype.direction = function () {
    return this.b.sub(this.a).normalize();
  };
  Segment.prototype.midpoint = function () {
    return Vec2.lerp(this.a, this.b, 0.5);
  };
  Segment.prototype.pointAt = function (t) {
    return Vec2.lerp(this.a, this.b, t);
  };
  // 線段上離 p 最近的點，以及參數 t（0..1）。
  Segment.prototype.closestPointInfo = function (p) {
    var ab = this.b.sub(this.a);
    var denom = ab.lengthSq();
    var t = denom < EPSILON ? 0 : clamp01(p.sub(this.a).dot(ab) / denom);
    return { point: this.pointAt(t), t: t };
  };
  Segment.prototype.closestPoint = function (p) {
    return this.closestPointInfo(p).point;
  };
  Segment.prototype.distanceToPoint = function (p) {
    return Vec2.distance(p, this.closestPoint(p));
  };
  // 線段交點；平行或不相交回傳 null，含端點。
  Segment.prototype.intersection = function (other) {
    var r = this.b.sub(this.a);
    var s = other.b.sub(other.a);
    var denom = r.cross(s);
    if (Math.abs(denom) < EPSILON) return null;
    var qp = other.a.sub(this.a);
    var t = qp.cross(s) / denom;
    var u = qp.cross(r) / denom;
    if (t < 0 || t > 1 || u < 0 || u > 1) return null;
    return { point: this.pointAt(t), t: t, u: u };
  };
  Segment.prototype.intersects = function (other) {
    return this.intersection(other) !== null;
  };
  Segment.prototype.intersectsCircle = function (circle) {
    return this.distanceToPoint(circle.center()) <= circle.radius;
  };
  Segment.prototype.intersectsRect = function (rect) {
    if (rect.containsPoint(this.a) || rect.containsPoint(this.b)) return true;
    var corners = rect.corners();
    for (var i = 0; i < 4; i++) {
      var edge = new Segment(corners[i], corners[(i + 1) % 4]);
      if (this.intersects(edge)) return true;
    }
    return false;
  };

  // 點到直線（無限延伸）的有號距離，正負代表左右側。
  function pointLineDistance(p, a, b) {
    var ab = b.sub(a);
    var len = ab.length();
    if (len < EPSILON) return Vec2.distance(p, a);
    return ab.cross(p.sub(a)) / len;
  }

  // 三點方向：正 = 逆時針轉、負 = 順時針、0 = 共線。
  function orientation(a, b, c) {
    return (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
  }

  function triangleArea(a, b, c) {
    return Math.abs(orientation(a, b, c)) / 2;
  }

  function pointInTriangle(p, a, b, c) {
    var d1 = orientation(a, b, p);
    var d2 = orientation(b, c, p);
    var d3 = orientation(c, a, p);
    var hasNeg = (d1 < 0) || (d2 < 0) || (d3 < 0);
    var hasPos = (d1 > 0) || (d2 > 0) || (d3 > 0);
    return !(hasNeg && hasPos);
  }

  // 三角形重心座標；退化三角形回傳 null。
  function barycentric(p, a, b, c) {
    var denom = orientation(a, b, c);
    if (Math.abs(denom) < EPSILON) return null;
    var u = orientation(p, b, c) / denom;
    var v = orientation(a, p, c) / denom;
    return { u: u, v: v, w: 1 - u - v };
  }

  /* ---------------- Polygon ---------------- */

  function Polygon(points) {
    this.points = (points || []).map(function (p) {
      return p.clone ? p.clone() : new Vec2(p.x, p.y);
    });
  }
  // 正多邊形（中心 cx,cy、半徑 r、邊數 n、起始角 rotation）。
  Polygon.regular = function (cx, cy, r, n, rotation) {
    var pts = [];
    var start = rotation || 0;
    for (var i = 0; i < n; i++) {
      var a = start + (i / n) * TAU;
      pts.push(new Vec2(cx + Math.cos(a) * r, cy + Math.sin(a) * r));
    }
    return new Polygon(pts);
  };
  Polygon.fromRect = function (rect) {
    return new Polygon(rect.corners());
  };
  Polygon.prototype.clone = function () { return new Polygon(this.points); };
  // 有號面積：正 = 逆時針（數學座標；螢幕 y 向下時視覺相反）。
  Polygon.prototype.signedArea = function () {
    var sum = 0, n = this.points.length;
    for (var i = 0; i < n; i++) {
      var p = this.points[i], q = this.points[(i + 1) % n];
      sum += p.x * q.y - q.x * p.y;
    }
    return sum / 2;
  };
  Polygon.prototype.area = function () { return Math.abs(this.signedArea()); };
  Polygon.prototype.isClockwise = function () { return this.signedArea() < 0; };
  Polygon.prototype.perimeter = function () {
    var sum = 0, n = this.points.length;
    for (var i = 0; i < n; i++) {
      sum += Vec2.distance(this.points[i], this.points[(i + 1) % n]);
    }
    return sum;
  };
  // 面積重心；退化（面積≈0）時退回頂點平均。
  Polygon.prototype.centroid = function () {
    var n = this.points.length;
    if (!n) return new Vec2(0, 0);
    var cx = 0, cy = 0, a2 = 0;
    for (var i = 0; i < n; i++) {
      var p = this.points[i], q = this.points[(i + 1) % n];
      var cross = p.x * q.y - q.x * p.y;
      a2 += cross;
      cx += (p.x + q.x) * cross;
      cy += (p.y + q.y) * cross;
    }
    if (Math.abs(a2) < EPSILON) {
      var avg = new Vec2(0, 0);
      for (var j = 0; j < n; j++) avg.addSelf(this.points[j]);
      return avg.scale(1 / n);
    }
    var f = 1 / (3 * a2);
    return new Vec2(cx * f, cy * f);
  };
  Polygon.prototype.bounds = function () {
    return Rect.fromPoints(this.points);
  };
  // 射線法 point-in-polygon，邊界視為內部近似（由交點規則決定）。
  Polygon.prototype.containsPoint = function (p) {
    var inside = false, n = this.points.length;
    for (var i = 0, j = n - 1; i < n; j = i++) {
      var pi = this.points[i], pj = this.points[j];
      var crosses = (pi.y > p.y) !== (pj.y > p.y);
      if (crosses) {
        var xInt = pi.x + (p.y - pi.y) / (pj.y - pi.y) * (pj.x - pi.x);
        if (p.x < xInt) inside = !inside;
      }
    }
    return inside;
  };
  Polygon.prototype.isConvex = function () {
    var n = this.points.length;
    if (n < 3) return false;
    var signSeen = 0;
    for (var i = 0; i < n; i++) {
      var a = this.points[i];
      var b = this.points[(i + 1) % n];
      var c = this.points[(i + 2) % n];
      var cross = orientation(a, b, c);
      if (Math.abs(cross) > EPSILON) {
        var s = cross > 0 ? 1 : -1;
        if (signSeen === 0) signSeen = s;
        else if (s !== signSeen) return false;
      }
    }
    return true;
  };
  Polygon.prototype.edges = function () {
    var out = [], n = this.points.length;
    for (var i = 0; i < n; i++) {
      out.push(new Segment(this.points[i], this.points[(i + 1) % n]));
    }
    return out;
  };
  Polygon.prototype.closestPoint = function (p) {
    var best = null, bestSq = Infinity;
    var edges = this.edges();
    for (var i = 0; i < edges.length; i++) {
      var cp = edges[i].closestPoint(p);
      var d = Vec2.distanceSq(p, cp);
      if (d < bestSq) { bestSq = d; best = cp; }
    }
    return best;
  };
  Polygon.prototype.translate = function (dx, dy) {
    return new Polygon(this.points.map(function (p) {
      return new Vec2(p.x + dx, p.y + dy);
    }));
  };
  Polygon.prototype.transform = function (mat) {
    return new Polygon(this.points.map(function (p) {
      return mat.transformPoint(p);
    }));
  };
  Polygon.prototype.intersectsPolygon = function (other) {
    if (!this.bounds().intersects(other.bounds())) return false;
    var e1 = this.edges(), e2 = other.edges();
    var i, j;
    for (i = 0; i < e1.length; i++) {
      for (j = 0; j < e2.length; j++) {
        if (e1[i].intersects(e2[j])) return true;
      }
    }
    if (this.points.length && other.containsPoint(this.points[0])) return true;
    if (other.points.length && this.containsPoint(other.points[0])) return true;
    return false;
  };
  Polygon.prototype.intersectsCircle = function (circle) {
    if (this.containsPoint(circle.center())) return true;
    return Vec2.distance(circle.center(), this.closestPoint(circle.center())) <=
      circle.radius;
  };

  /* ---------------- SAT（凸多邊形碰撞） ---------------- */

  function projectPolygon(points, axis) {
    var min = Infinity, max = -Infinity;
    for (var i = 0; i < points.length; i++) {
      var d = points[i].dot(axis);
      if (d < min) min = d;
      if (d > max) max = d;
    }
    return { min: min, max: max };
  }

  // 分離軸定理：回傳 {colliding, axis, overlap, mtv}。
  // mtv 為把 polyA 推離 polyB 的最小向量；未碰撞時 mtv 為 null。
  function satCollide(polyA, polyB) {
    var ptsA = polyA.points || polyA;
    var ptsB = polyB.points || polyB;
    var minOverlap = Infinity;
    var smallestAxis = null;
    var polygons = [ptsA, ptsB];
    for (var p = 0; p < 2; p++) {
      var pts = polygons[p];
      for (var i = 0; i < pts.length; i++) {
        var a = pts[i], b = pts[(i + 1) % pts.length];
        var edge = b.sub(a);
        var axis = edge.perp().normalize();
        if (axis.lengthSq() < EPSILON) continue;
        var projA = projectPolygon(ptsA, axis);
        var projB = projectPolygon(ptsB, axis);
        var overlap = Math.min(projA.max, projB.max) -
          Math.max(projA.min, projB.min);
        if (overlap <= 0) {
          return { colliding: false, axis: axis, overlap: overlap, mtv: null };
        }
        if (overlap < minOverlap) {
          minOverlap = overlap;
          smallestAxis = axis;
        }
      }
    }
    // 確保 mtv 方向由 B 中心指向 A 中心
    var centerA = new Polygon(ptsA).centroid();
    var centerB = new Polygon(ptsB).centroid();
    var dir = centerA.sub(centerB);
    if (dir.dot(smallestAxis) < 0) smallestAxis = smallestAxis.negate();
    return {
      colliding: true,
      axis: smallestAxis,
      overlap: minOverlap,
      mtv: smallestAxis.scale(minOverlap)
    };
  }

  // 圓 vs 凸多邊形 SAT（含最近頂點軸）。
  function circlePolygonCollide(circle, poly) {
    var pts = poly.points || poly;
    var center = circle.center();
    var axes = [];
    var i;
    for (i = 0; i < pts.length; i++) {
      var edge = pts[(i + 1) % pts.length].sub(pts[i]);
      axes.push(edge.perp().normalize());
    }
    var closest = null, bestSq = Infinity;
    for (i = 0; i < pts.length; i++) {
      var d = Vec2.distanceSq(center, pts[i]);
      if (d < bestSq) { bestSq = d; closest = pts[i]; }
    }
    if (closest) axes.push(center.sub(closest).normalize());
    var minOverlap = Infinity, smallestAxis = null;
    for (i = 0; i < axes.length; i++) {
      var axis = axes[i];
      if (axis.lengthSq() < EPSILON) continue;
      var proj = projectPolygon(pts, axis);
      var cProj = center.dot(axis);
      var overlap = Math.min(proj.max, cProj + circle.radius) -
        Math.max(proj.min, cProj - circle.radius);
      if (overlap <= 0) return { colliding: false, mtv: null, overlap: overlap };
      if (overlap < minOverlap) { minOverlap = overlap; smallestAxis = axis; }
    }
    var centroid = new Polygon(pts).centroid();
    if (center.sub(centroid).dot(smallestAxis) < 0) {
      smallestAxis = smallestAxis.negate();
    }
    return {
      colliding: true,
      axis: smallestAxis,
      overlap: minOverlap,
      mtv: smallestAxis.scale(minOverlap)
    };
  }

  /* ---------------- 射線 ---------------- */

  function Ray(origin, direction) {
    this.origin = origin.clone ? origin.clone() : new Vec2(origin.x, origin.y);
    this.direction = direction.normalize();
  }
  Ray.prototype.pointAt = function (t) {
    return this.origin.add(this.direction.scale(t));
  };
  // 射線 vs AABB（slab 法）：回傳 {t, point, normal} 或 null。
  Ray.prototype.intersectRect = function (rect) {
    var tMin = -Infinity, tMax = Infinity;
    var normal = new Vec2(0, 0);
    var axes = [
      { o: this.origin.x, d: this.direction.x, lo: rect.left, hi: rect.right, nx: -1, ny: 0 },
      { o: this.origin.y, d: this.direction.y, lo: rect.top, hi: rect.bottom, nx: 0, ny: -1 }
    ];
    for (var i = 0; i < 2; i++) {
      var ax = axes[i];
      if (Math.abs(ax.d) < EPSILON) {
        if (ax.o < ax.lo || ax.o > ax.hi) return null;
      } else {
        var inv = 1 / ax.d;
        var t1 = (ax.lo - ax.o) * inv;
        var t2 = (ax.hi - ax.o) * inv;
        var nSign = -1;
        if (t1 > t2) { var tmp = t1; t1 = t2; t2 = tmp; nSign = 1; }
        if (t1 > tMin) {
          tMin = t1;
          normal = new Vec2(ax.nx * -nSign * -1, ax.ny * -nSign * -1);
          // 上式等價於沿該軸、與射線方向相反的法線
          normal = i === 0 ? new Vec2(-sign(ax.d), 0) : new Vec2(0, -sign(ax.d));
        }
        tMax = Math.min(tMax, t2);
        if (tMin > tMax) return null;
      }
    }
    if (tMax < 0) return null;
    var t = tMin >= 0 ? tMin : tMax;
    return { t: t, point: this.pointAt(t), normal: normal };
  };
  // 射線 vs 圓：回傳最近的正 t 交點資訊或 null。
  Ray.prototype.intersectCircle = function (circle) {
    var oc = this.origin.sub(circle.center());
    var b = oc.dot(this.direction);
    var c = oc.lengthSq() - circle.radius * circle.radius;
    var disc = b * b - c;
    if (disc < 0) return null;
    var sq = Math.sqrt(disc);
    var t = -b - sq;
    if (t < 0) t = -b + sq;
    if (t < 0) return null;
    var point = this.pointAt(t);
    var normal = point.sub(circle.center()).normalize();
    return { t: t, point: point, normal: normal };
  };
  Ray.prototype.intersectSegment = function (segment) {
    var s = segment.b.sub(segment.a);
    var denom = this.direction.cross(s);
    if (Math.abs(denom) < EPSILON) return null;
    var qp = segment.a.sub(this.origin);
    var t = qp.cross(s) / denom;
    var u = qp.cross(this.direction) / denom;
    if (t < 0 || u < 0 || u > 1) return null;
    var normal = s.perp().normalize();
    if (normal.dot(this.direction) > 0) normal = normal.negate();
    return { t: t, point: this.pointAt(t), normal: normal };
  };
  Ray.prototype.intersectPolygon = function (poly) {
    var best = null;
    var edges = poly.edges();
    for (var i = 0; i < edges.length; i++) {
      var hit = this.intersectSegment(edges[i]);
      if (hit && (!best || hit.t < best.t)) best = hit;
    }
    return best;
  };

  /* ---------------- 凸包 / 三角化 / 簡化 ---------------- */

  // Monotone chain 凸包，回傳逆時針（數學座標）點陣列，不重複起點。
  function convexHull(points) {
    var pts = points.map(function (p) {
      return p.clone ? p.clone() : new Vec2(p.x, p.y);
    }).sort(function (a, b) {
      return a.x === b.x ? a.y - b.y : a.x - b.x;
    });
    // 去重
    var uniq = [];
    for (var i = 0; i < pts.length; i++) {
      var last = uniq[uniq.length - 1];
      if (!last || last.x !== pts[i].x || last.y !== pts[i].y) uniq.push(pts[i]);
    }
    if (uniq.length <= 1) return uniq;
    function buildHalf(list) {
      var half = [];
      for (var j = 0; j < list.length; j++) {
        while (half.length >= 2 &&
          orientation(half[half.length - 2], half[half.length - 1], list[j]) <= 0) {
          half.pop();
        }
        half.push(list[j]);
      }
      return half;
    }
    var lower = buildHalf(uniq);
    var upper = buildHalf(uniq.slice().reverse());
    lower.pop();
    upper.pop();
    return lower.concat(upper);
  }

  // Ear clipping 三角化（簡單多邊形）：回傳三角形陣列 [[a,b,c],...]。
  function triangulate(points) {
    var pts = (points.points || points).map(function (p) {
      return p.clone ? p.clone() : new Vec2(p.x, p.y);
    });
    var n = pts.length;
    if (n < 3) return [];
    if (n === 3) return [[pts[0], pts[1], pts[2]]];
    // 統一為逆時針（有號面積為正）以便判斷 ear
    var poly = new Polygon(pts);
    var idx = [];
    var i;
    for (i = 0; i < n; i++) idx.push(i);
    if (poly.signedArea() < 0) idx.reverse();
    var triangles = [];
    var guard = n * n * 4;
    function isEar(prev, curr, next) {
      var a = pts[prev], b = pts[curr], c = pts[next];
      if (orientation(a, b, c) <= 0) return false;
      for (var j = 0; j < idx.length; j++) {
        var k = idx[j];
        if (k === prev || k === curr || k === next) continue;
        if (pointInTriangle(pts[k], a, b, c)) return false;
      }
      return true;
    }
    while (idx.length > 3 && guard-- > 0) {
      var clipped = false;
      for (i = 0; i < idx.length; i++) {
        var prev = idx[(i + idx.length - 1) % idx.length];
        var curr = idx[i];
        var next = idx[(i + 1) % idx.length];
        if (isEar(prev, curr, next)) {
          triangles.push([pts[prev], pts[curr], pts[next]]);
          idx.splice(i, 1);
          clipped = true;
          break;
        }
      }
      if (!clipped) break; // 自交或退化多邊形：回傳已切出的部分
    }
    if (idx.length === 3) {
      triangles.push([pts[idx[0]], pts[idx[1]], pts[idx[2]]]);
    }
    return triangles;
  }

  // Douglas-Peucker 折線簡化，epsilon 為最大允許偏差。
  function simplifyLine(points, epsilon) {
    if (points.length <= 2) return points.slice();
    var eps = (epsilon === undefined) ? 1 : epsilon;
    var keep = new Array(points.length);
    keep[0] = true;
    keep[points.length - 1] = true;
    var stack = [[0, points.length - 1]];
    while (stack.length) {
      var range = stack.pop();
      var start = range[0], end = range[1];
      var a = points[start], b = points[end];
      var maxDist = 0, maxIdx = -1;
      for (var i = start + 1; i < end; i++) {
        var d = Math.abs(pointLineDistance(points[i], a, b));
        if (d > maxDist) { maxDist = d; maxIdx = i; }
      }
      if (maxDist > eps && maxIdx > 0) {
        keep[maxIdx] = true;
        stack.push([start, maxIdx]);
        stack.push([maxIdx, end]);
      }
    }
    var out = [];
    for (var j = 0; j < points.length; j++) {
      if (keep[j]) out.push(points[j]);
    }
    return out;
  }

  /* ---------------- 種子雜湊 ---------------- */

  // FNV-1a 32-bit 字串雜湊。
  function fnv1a(str) {
    var hash = 0x811c9dc5;
    for (var i = 0; i < str.length; i++) {
      hash ^= str.charCodeAt(i) & 0xff;
      hash = Math.imul(hash, 0x01000193);
      // 納入高位元組，讓非 ASCII 字元也有影響
      hash ^= (str.charCodeAt(i) >> 8) & 0xff;
      hash = Math.imul(hash, 0x01000193);
    }
    return hash >>> 0;
  }

  // xmur3：回傳一個可連續產生 32-bit 種子的函式。
  function xmur3(str) {
    var h = 1779033703 ^ str.length;
    for (var i = 0; i < str.length; i++) {
      h = Math.imul(h ^ str.charCodeAt(i), 3432918353);
      h = (h << 13) | (h >>> 19);
    }
    return function () {
      h = Math.imul(h ^ (h >>> 16), 2246822507);
      h = Math.imul(h ^ (h >>> 13), 3266489909);
      h ^= h >>> 16;
      return h >>> 0;
    };
  }

  // 將任意種子（數字/字串/undefined）正規化為 uint32。
  function normalizeSeed(seed) {
    if (seed === undefined || seed === null) {
      return (Math.random() * 4294967296) >>> 0;
    }
    if (typeof seed === 'string') return fnv1a(seed);
    if (typeof seed === 'number') return seed >>> 0;
    return fnv1a(String(seed));
  }

  /* ---------------- RNG 基底（共用方法混入） ----------------
     子類只需實作 nextUint32()，其餘方法共用。 */

  function rngMethods(proto) {
    // [0, 1) 浮點數，取 32-bit 的高品質映射。
    proto.next = function () {
      return this.nextUint32() / 4294967296;
    };
    proto.range = function (min, max) {
      if (max === undefined) { max = min; min = 0; }
      return min + this.next() * (max - min);
    };
    // [min, max] 含端點整數；只給一個參數時為 [0, min)。
    proto.int = function (min, max) {
      if (max === undefined) { max = min - 1; min = 0; }
      if (max < min) { var t = min; min = max; max = t; }
      return min + Math.floor(this.next() * (max - min + 1));
    };
    proto.bool = function (probability) {
      var p = (probability === undefined) ? 0.5 : probability;
      return this.next() < p;
    };
    proto.sign = function () { return this.next() < 0.5 ? -1 : 1; };
    // Box-Muller 高斯分布，含 spare 快取。
    proto.gaussian = function (mean, stdDev) {
      var m = (mean === undefined) ? 0 : mean;
      var sd = (stdDev === undefined) ? 1 : stdDev;
      if (this._gaussSpare !== null && this._gaussSpare !== undefined) {
        var spare = this._gaussSpare;
        this._gaussSpare = null;
        return m + spare * sd;
      }
      var u, v, s;
      do {
        u = this.next() * 2 - 1;
        v = this.next() * 2 - 1;
        s = u * u + v * v;
      } while (s >= 1 || s === 0);
      var mul = Math.sqrt(-2 * Math.log(s) / s);
      this._gaussSpare = v * mul;
      return m + u * mul * sd;
    };
    // Fisher-Yates 原地洗牌，回傳同一陣列。
    proto.shuffle = function (arr) {
      for (var i = arr.length - 1; i > 0; i--) {
        var j = Math.floor(this.next() * (i + 1));
        var tmp = arr[i]; arr[i] = arr[j]; arr[j] = tmp;
      }
      return arr;
    };
    proto.pick = function (arr) {
      if (!arr.length) return undefined;
      return arr[Math.floor(this.next() * arr.length)];
    };
    // weights 與 items 等長；權重可為任意非負數。
    proto.weightedPick = function (items, weights) {
      var total = 0, i;
      for (i = 0; i < weights.length; i++) total += Math.max(0, weights[i]);
      if (total <= 0) return this.pick(items);
      var r = this.next() * total;
      for (i = 0; i < items.length; i++) {
        r -= Math.max(0, weights[i]);
        if (r < 0) return items[i];
      }
      return items[items.length - 1];
    };
    // 不重複抽樣 n 個（partial Fisher-Yates，不修改原陣列）。
    proto.sample = function (arr, n) {
      var copy = arr.slice();
      var count = Math.min(n, copy.length);
      for (var i = 0; i < count; i++) {
        var j = i + Math.floor(this.next() * (copy.length - i));
        var tmp = copy[i]; copy[i] = copy[j]; copy[j] = tmp;
      }
      return copy.slice(0, count);
    };
    proto.angle = function () { return this.next() * TAU; };
    proto.pointInCircle = function (radius) {
      return Vec2.randomInCircle(radius, this);
    };
    proto.pointInRect = function (rect) { return rect.randomPoint(this); };
    proto.uuid = function () { return uuidFromRng(this); };
    // 衍生子 RNG：以目前輸出為種子，方便分流（地圖/戰利品各自獨立）。
    proto.fork = function (label) {
      var seed = (this.nextUint32() ^ fnv1a(String(label || ''))) >>> 0;
      return new Mulberry32(seed);
    };
  }

  /* ---------------- Mulberry32 ---------------- */

  function Mulberry32(seed) {
    this.state = normalizeSeed(seed);
    this._gaussSpare = null;
  }
  Mulberry32.prototype.nextUint32 = function () {
    this.state = (this.state + 0x6D2B79F5) >>> 0;
    var t = this.state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return (t ^ (t >>> 14)) >>> 0;
  };
  Mulberry32.prototype.reseed = function (seed) {
    this.state = normalizeSeed(seed);
    this._gaussSpare = null;
  };
  Mulberry32.prototype.getState = function () { return this.state; };
  Mulberry32.prototype.setState = function (state) {
    this.state = state >>> 0;
  };
  rngMethods(Mulberry32.prototype);

  /* ---------------- SFC32 ---------------- */

  function SFC32(seed) {
    var gen;
    if (typeof seed === 'string') {
      gen = xmur3(seed);
      this.a = gen(); this.b = gen(); this.c = gen(); this.d = gen();
    } else {
      var s = normalizeSeed(seed);
      var m = new Mulberry32(s);
      this.a = m.nextUint32(); this.b = m.nextUint32();
      this.c = m.nextUint32(); this.d = m.nextUint32();
    }
    this._gaussSpare = null;
    // 暖機：丟棄前 12 個輸出，避免相近種子初期相關
    for (var i = 0; i < 12; i++) this.nextUint32();
  }
  SFC32.prototype.nextUint32 = function () {
    var t = (this.a + this.b + this.d) >>> 0;
    this.d = (this.d + 1) >>> 0;
    this.a = (this.b ^ (this.b >>> 9)) >>> 0;
    this.b = (this.c + ((this.c << 3) >>> 0)) >>> 0;
    this.c = (((this.c << 21) | (this.c >>> 11)) + t) >>> 0;
    return t;
  };
  SFC32.prototype.getState = function () {
    return [this.a, this.b, this.c, this.d];
  };
  SFC32.prototype.setState = function (state) {
    this.a = state[0] >>> 0; this.b = state[1] >>> 0;
    this.c = state[2] >>> 0; this.d = state[3] >>> 0;
  };
  rngMethods(SFC32.prototype);

  /* ---------------- Xoshiro128** ---------------- */

  function rotl32(x, k) {
    return ((x << k) | (x >>> (32 - k))) >>> 0;
  }

  function Xoshiro128(seed) {
    var m;
    if (typeof seed === 'string') {
      var gen = xmur3(seed);
      this.s = [gen(), gen(), gen(), gen()];
    } else {
      m = new Mulberry32(normalizeSeed(seed));
      this.s = [m.nextUint32(), m.nextUint32(), m.nextUint32(), m.nextUint32()];
    }
    if ((this.s[0] | this.s[1] | this.s[2] | this.s[3]) === 0) this.s[0] = 1;
    this._gaussSpare = null;
  }
  Xoshiro128.prototype.nextUint32 = function () {
    var s = this.s;
    var result = Math.imul(rotl32(Math.imul(s[1], 5), 7), 9) >>> 0;
    var t = (s[1] << 9) >>> 0;
    s[2] = (s[2] ^ s[0]) >>> 0;
    s[3] = (s[3] ^ s[1]) >>> 0;
    s[1] = (s[1] ^ s[2]) >>> 0;
    s[0] = (s[0] ^ s[3]) >>> 0;
    s[2] = (s[2] ^ t) >>> 0;
    s[3] = rotl32(s[3], 11);
    return result;
  };
  Xoshiro128.prototype.getState = function () { return this.s.slice(); };
  Xoshiro128.prototype.setState = function (state) {
    this.s = [state[0] >>> 0, state[1] >>> 0, state[2] >>> 0, state[3] >>> 0];
  };
  rngMethods(Xoshiro128.prototype);

  /* ---------------- PCG-ish（32-bit 輸出） ----------------
     以兩個 32-bit 半部模擬 64-bit LCG 狀態（JS 無原生 uint64，
     用 Math.imul 做低位乘法），輸出採 PCG 的 XSH RR 旋轉。 */

  function PCG(seed) {
    var s = normalizeSeed(seed);
    var m = new Mulberry32(s);
    this.stateHi = m.nextUint32();
    this.stateLo = m.nextUint32();
    this.incHi = m.nextUint32() | 1;
    this.incLo = m.nextUint32() | 1;
    this._gaussSpare = null;
    for (var i = 0; i < 4; i++) this.nextUint32();
  }
  PCG.prototype.nextUint32 = function () {
    var oldHi = this.stateHi, oldLo = this.stateLo;
    // state = state * 6364136223846793005 + inc（64-bit，拆半計算）
    var mulHi = 0x5851F42D, mulLo = 0x4C957F2D;
    var loLo = Math.imul(oldLo, mulLo) >>> 0;
    // 低 32x32 乘法的高位進位（用 16-bit 拆分避免精度問題）
    var aL = oldLo & 0xffff, aH = oldLo >>> 16;
    var bL = mulLo & 0xffff, bH = mulLo >>> 16;
    var mid = aH * bL + aL * bH + Math.floor(aL * bL / 65536);
    var carry = aH * bH + Math.floor(mid / 65536);
    var newHi = (carry + Math.imul(oldHi, mulLo) +
      Math.imul(oldLo, mulHi)) >>> 0;
    var newLo = (loLo + this.incLo) >>> 0;
    if (newLo < loLo) newHi = (newHi + 1) >>> 0;
    newHi = (newHi + this.incHi) >>> 0;
    this.stateHi = newHi;
    this.stateLo = newLo;
    // XSH RR 輸出函式（以舊狀態計算）
    var xorshifted = (((oldHi >>> 18) ^ oldHi) >>> 0);
    var rot = oldHi >>> 27;
    var word = ((xorshifted >>> 0) ^ (oldLo >>> 0)) >>> 0;
    // 以高位為主的近似旋轉輸出，品質足供遊戲使用（示意 PCG）
    return rotl32(word ^ xorshifted, rot & 31);
  };
  PCG.prototype.getState = function () {
    return [this.stateHi, this.stateLo, this.incHi, this.incLo];
  };
  PCG.prototype.setState = function (state) {
    this.stateHi = state[0] >>> 0; this.stateLo = state[1] >>> 0;
    this.incHi = state[2] >>> 0; this.incLo = state[3] >>> 0;
  };
  rngMethods(PCG.prototype);

  /* ---------------- RNG 工廠與 UUID ---------------- */

  // 預設 Mulberry32（快、品質足夠）；algorithm 可選 sfc32/xoshiro/pcg。
  function createRNG(seed, algorithm) {
    switch (algorithm) {
      case 'sfc32': return new SFC32(seed);
      case 'xoshiro': return new Xoshiro128(seed);
      case 'pcg': return new PCG(seed);
      default: return new Mulberry32(seed);
    }
  }

  function uuidFromRng(rng) {
    var bytes = new Array(16);
    for (var i = 0; i < 16; i += 4) {
      var v = rng.nextUint32();
      bytes[i] = v & 0xff;
      bytes[i + 1] = (v >>> 8) & 0xff;
      bytes[i + 2] = (v >>> 16) & 0xff;
      bytes[i + 3] = (v >>> 24) & 0xff;
    }
    bytes[6] = (bytes[6] & 0x0f) | 0x40; // version 4
    bytes[8] = (bytes[8] & 0x3f) | 0x80; // variant 10xx
    var hex = bytes.map(function (b) {
      return (b < 16 ? '0' : '') + b.toString(16);
    }).join('');
    return hex.slice(0, 8) + '-' + hex.slice(8, 12) + '-' +
      hex.slice(12, 16) + '-' + hex.slice(16, 20) + '-' + hex.slice(20);
  }

  function uuid(seed) {
    return uuidFromRng(createRNG(seed));
  }

  /* ---------------- 噪聲共用 ---------------- */

  // 由種子產生 0..255 排列並複製成 512 長，避免索引取模。
  function makePermutation(seed) {
    var rng = new Mulberry32(normalizeSeed(seed));
    var p = new Array(256);
    var i;
    for (i = 0; i < 256; i++) p[i] = i;
    rng.shuffle(p);
    var perm = new Array(512);
    for (i = 0; i < 512; i++) perm[i] = p[i & 255];
    return perm;
  }

  function fade(t) {
    return t * t * t * (t * (t * 6 - 15) + 10);
  }

  /* ---------------- Value Noise 2D ---------------- */

  function ValueNoise2D(seed) {
    this.perm = makePermutation(seed);
  }
  ValueNoise2D.prototype._value = function (ix, iy) {
    var p = this.perm;
    return p[(p[ix & 255] + iy) & 255] / 255;
  };
  // 輸出約 [-1, 1]。
  ValueNoise2D.prototype.noise = function (x, y) {
    var ix = Math.floor(x), iy = Math.floor(y);
    var fx = x - ix, fy = y - iy;
    var u = fade(fx), v = fade(fy);
    var a = this._value(ix, iy);
    var b = this._value(ix + 1, iy);
    var c = this._value(ix, iy + 1);
    var d = this._value(ix + 1, iy + 1);
    var top = lerp(a, b, u);
    var bottom = lerp(c, d, u);
    return lerp(top, bottom, v) * 2 - 1;
  };
  ValueNoise2D.prototype.fbm = function (x, y, octaves, lacunarity, gain) {
    return fbm2D(this, x, y, octaves, lacunarity, gain);
  };

  /* ---------------- Perlin Noise（改良版） ---------------- */

  function grad2(hash, x, y) {
    switch (hash & 7) {
      case 0: return x + y;
      case 1: return x - y;
      case 2: return -x + y;
      case 3: return -x - y;
      case 4: return x;
      case 5: return -x;
      case 6: return y;
      default: return -y;
    }
  }

  function Perlin2D(seed) {
    this.perm = makePermutation(seed);
  }
  // 輸出約 [-1, 1]（理論上界略小於 1）。
  Perlin2D.prototype.noise = function (x, y) {
    var p = this.perm;
    var ix = Math.floor(x), iy = Math.floor(y);
    var fx = x - ix, fy = y - iy;
    var X = ix & 255, Y = iy & 255;
    var u = fade(fx), v = fade(fy);
    var aa = p[p[X] + Y];
    var ab = p[p[X] + Y + 1];
    var ba = p[p[X + 1] + Y];
    var bb = p[p[X + 1] + Y + 1];
    var x1 = lerp(grad2(aa, fx, fy), grad2(ba, fx - 1, fy), u);
    var x2 = lerp(grad2(ab, fx, fy - 1), grad2(bb, fx - 1, fy - 1), u);
    return clamp(lerp(x1, x2, v) * 0.7071, -1, 1);
  };
  Perlin2D.prototype.fbm = function (x, y, octaves, lacunarity, gain) {
    return fbm2D(this, x, y, octaves, lacunarity, gain);
  };

  function grad3(hash, x, y, z) {
    var h = hash & 15;
    var u = h < 8 ? x : y;
    var v = h < 4 ? y : (h === 12 || h === 14 ? x : z);
    return ((h & 1) === 0 ? u : -u) + ((h & 2) === 0 ? v : -v);
  }

  function Perlin3D(seed) {
    this.perm = makePermutation(seed);
  }
  Perlin3D.prototype.noise = function (x, y, z) {
    var p = this.perm;
    var ix = Math.floor(x), iy = Math.floor(y), iz = Math.floor(z);
    var fx = x - ix, fy = y - iy, fz = z - iz;
    var X = ix & 255, Y = iy & 255, Z = iz & 255;
    var u = fade(fx), v = fade(fy), w = fade(fz);
    var A = p[X] + Y, AA = p[A] + Z, AB = p[A + 1] + Z;
    var B = p[X + 1] + Y, BA = p[B] + Z, BB = p[B + 1] + Z;
    return clamp(lerp(
      lerp(
        lerp(grad3(p[AA], fx, fy, fz), grad3(p[BA], fx - 1, fy, fz), u),
        lerp(grad3(p[AB], fx, fy - 1, fz), grad3(p[BB], fx - 1, fy - 1, fz), u),
        v
      ),
      lerp(
        lerp(grad3(p[AA + 1], fx, fy, fz - 1), grad3(p[BA + 1], fx - 1, fy, fz - 1), u),
        lerp(grad3(p[AB + 1], fx, fy - 1, fz - 1),
          grad3(p[BB + 1], fx - 1, fy - 1, fz - 1), u),
        v
      ),
      w
    ), -1, 1);
  };
  Perlin3D.prototype.fbm = function (x, y, z, octaves, lacunarity, gain) {
    var oct = octaves || 4;
    var lac = lacunarity || 2;
    var g = (gain === undefined) ? 0.5 : gain;
    var amp = 1, freq = 1, sum = 0, norm = 0;
    for (var i = 0; i < oct; i++) {
      sum += amp * this.noise(x * freq, y * freq, z * freq);
      norm += amp;
      amp *= g;
      freq *= lac;
    }
    return norm > 0 ? sum / norm : 0;
  };

  /* ---------------- Simplex Noise 2D ---------------- */

  var SIMPLEX_GRAD = [
    [1, 1], [-1, 1], [1, -1], [-1, -1],
    [1, 0], [-1, 0], [1, 0], [-1, 0],
    [0, 1], [0, -1], [0, 1], [0, -1]
  ];
  var F2 = 0.5 * (Math.sqrt(3) - 1);
  var G2 = (3 - Math.sqrt(3)) / 6;

  function Simplex2D(seed) {
    this.perm = makePermutation(seed);
    this.permMod12 = new Array(512);
    for (var i = 0; i < 512; i++) this.permMod12[i] = this.perm[i] % 12;
  }
  Simplex2D.prototype.noise = function (x, y) {
    var perm = this.perm, permMod12 = this.permMod12;
    var n0 = 0, n1 = 0, n2 = 0;
    var s = (x + y) * F2;
    var i = Math.floor(x + s), j = Math.floor(y + s);
    var t = (i + j) * G2;
    var x0 = x - (i - t), y0 = y - (j - t);
    var i1, j1;
    if (x0 > y0) { i1 = 1; j1 = 0; } else { i1 = 0; j1 = 1; }
    var x1 = x0 - i1 + G2, y1 = y0 - j1 + G2;
    var x2 = x0 - 1 + 2 * G2, y2 = y0 - 1 + 2 * G2;
    var ii = i & 255, jj = j & 255;
    var t0 = 0.5 - x0 * x0 - y0 * y0;
    if (t0 >= 0) {
      var g0 = SIMPLEX_GRAD[permMod12[ii + perm[jj]]];
      t0 *= t0;
      n0 = t0 * t0 * (g0[0] * x0 + g0[1] * y0);
    }
    var t1 = 0.5 - x1 * x1 - y1 * y1;
    if (t1 >= 0) {
      var g1 = SIMPLEX_GRAD[permMod12[ii + i1 + perm[jj + j1]]];
      t1 *= t1;
      n1 = t1 * t1 * (g1[0] * x1 + g1[1] * y1);
    }
    var t2 = 0.5 - x2 * x2 - y2 * y2;
    if (t2 >= 0) {
      var g2 = SIMPLEX_GRAD[permMod12[ii + 1 + perm[jj + 1]]];
      t2 *= t2;
      n2 = t2 * t2 * (g2[0] * x2 + g2[1] * y2);
    }
    return clamp(70 * (n0 + n1 + n2), -1, 1);
  };
  Simplex2D.prototype.fbm = function (x, y, octaves, lacunarity, gain) {
    return fbm2D(this, x, y, octaves, lacunarity, gain);
  };

  /* ---------------- Worley / Cellular ---------------- */

  function Worley2D(seed) {
    this.seed = normalizeSeed(seed);
  }
  // 每格一個特徵點，以整數雜湊決定位置（與種子綁定、可無限延伸）。
  Worley2D.prototype._featurePoint = function (ix, iy) {
    var h = (Math.imul(ix, 374761393) + Math.imul(iy, 668265263) +
      Math.imul(this.seed, 2246822519)) >>> 0;
    h = Math.imul(h ^ (h >>> 13), 1274126177) >>> 0;
    var rx = ((h >>> 8) & 0xffff) / 65535;
    var ry = ((h >>> 24) & 0xff) / 255;
    // ry 只有 8-bit 太粗，再混一次取低位
    var h2 = Math.imul(h ^ (h >>> 11), 3266489917) >>> 0;
    ry = ((h2 >>> 8) & 0xffff) / 65535;
    return { x: ix + rx, y: iy + ry, id: h };
  };
  // 回傳 {f1, f2, id}：最近與次近特徵點距離、最近格的識別值。
  Worley2D.prototype.sample = function (x, y) {
    var ix = Math.floor(x), iy = Math.floor(y);
    var f1 = Infinity, f2 = Infinity, id = 0;
    for (var dy = -1; dy <= 1; dy++) {
      for (var dx = -1; dx <= 1; dx++) {
        var fp = this._featurePoint(ix + dx, iy + dy);
        var ddx = fp.x - x, ddy = fp.y - y;
        var d = Math.sqrt(ddx * ddx + ddy * ddy);
        if (d < f1) { f2 = f1; f1 = d; id = fp.id; }
        else if (d < f2) { f2 = d; }
      }
    }
    return { f1: f1, f2: f2, id: id };
  };
  // 常用輸出：1 - F1（細胞中心亮），約 [0, 1]。
  Worley2D.prototype.noise = function (x, y) {
    return clamp01(1 - this.sample(x, y).f1);
  };
  // F2 - F1：細胞邊界處接近 0，適合畫裂紋/石板縫。
  Worley2D.prototype.edge = function (x, y) {
    var s = this.sample(x, y);
    return s.f2 - s.f1;
  };

  /* ---------------- fbm 家族 ---------------- */

  function fbm2D(noiseObj, x, y, octaves, lacunarity, gain) {
    var oct = octaves || 4;
    var lac = lacunarity || 2;
    var g = (gain === undefined) ? 0.5 : gain;
    var amp = 1, freq = 1, sum = 0, norm = 0;
    for (var i = 0; i < oct; i++) {
      sum += amp * noiseObj.noise(x * freq, y * freq);
      norm += amp;
      amp *= g;
      freq *= lac;
    }
    return norm > 0 ? sum / norm : 0;
  }

  // 山脊噪聲：1-|n| 形成尖脊，輸出約 [0, 1]。
  function ridged2D(noiseObj, x, y, octaves, lacunarity, gain) {
    var oct = octaves || 4;
    var lac = lacunarity || 2;
    var g = (gain === undefined) ? 0.5 : gain;
    var amp = 1, freq = 1, sum = 0, norm = 0;
    for (var i = 0; i < oct; i++) {
      var n = 1 - Math.abs(noiseObj.noise(x * freq, y * freq));
      sum += amp * n * n;
      norm += amp;
      amp *= g;
      freq *= lac;
    }
    return norm > 0 ? clamp01(sum / norm) : 0;
  }

  // 棉絮噪聲：|n| 形成圓潤團塊，輸出約 [0, 1]。
  function billow2D(noiseObj, x, y, octaves, lacunarity, gain) {
    var oct = octaves || 4;
    var lac = lacunarity || 2;
    var g = (gain === undefined) ? 0.5 : gain;
    var amp = 1, freq = 1, sum = 0, norm = 0;
    for (var i = 0; i < oct; i++) {
      sum += amp * Math.abs(noiseObj.noise(x * freq, y * freq));
      norm += amp;
      amp *= g;
      freq *= lac;
    }
    return norm > 0 ? clamp01(sum / norm) : 0;
  }

  // Domain warp：先用噪聲扭曲座標再取樣，產生流動感地形。
  function domainWarp2D(noiseObj, x, y, strength, octaves) {
    var s = (strength === undefined) ? 1 : strength;
    var qx = fbm2D(noiseObj, x, y, octaves || 4);
    var qy = fbm2D(noiseObj, x + 5.2, y + 1.3, octaves || 4);
    return fbm2D(noiseObj, x + s * qx, y + s * qy, octaves || 4);
  }

  // 一維噪聲（沿 x 取 Perlin），給地形剖面/抖動用。
  function noise1D(noiseObj, x) {
    return noiseObj.noise(x, 0.5);
  }

  /* ---------------- Easing（Penner 全集） ----------------
     所有函式輸入 t ∈ [0,1]，輸出進度（back/elastic 可超出 [0,1]）。 */

  var easing = {};
  easing.linear = function (t) { return t; };

  function makeInOut(inFn, outFn) {
    return function (t) {
      return t < 0.5 ? inFn(t * 2) / 2 : outFn(t * 2 - 1) / 2 + 0.5;
    };
  }
  function makeOutFromIn(inFn) {
    return function (t) { return 1 - inFn(1 - t); };
  }

  // quad / cubic / quart / quint：冪次家族
  [2, 3, 4, 5].forEach(function (power) {
    var names = { 2: 'Quad', 3: 'Cubic', 4: 'Quart', 5: 'Quint' };
    var name = names[power];
    var inFn = function (t) { return Math.pow(t, power); };
    var outFn = makeOutFromIn(inFn);
    easing['in' + name] = inFn;
    easing['out' + name] = outFn;
    easing['inOut' + name] = makeInOut(inFn, outFn);
  });

  easing.inSine = function (t) { return 1 - Math.cos(t * PI / 2); };
  easing.outSine = function (t) { return Math.sin(t * PI / 2); };
  easing.inOutSine = function (t) { return -(Math.cos(PI * t) - 1) / 2; };

  easing.inExpo = function (t) {
    return t === 0 ? 0 : Math.pow(2, 10 * t - 10);
  };
  easing.outExpo = function (t) {
    return t === 1 ? 1 : 1 - Math.pow(2, -10 * t);
  };
  easing.inOutExpo = function (t) {
    if (t === 0) return 0;
    if (t === 1) return 1;
    return t < 0.5
      ? Math.pow(2, 20 * t - 10) / 2
      : (2 - Math.pow(2, -20 * t + 10)) / 2;
  };

  easing.inCirc = function (t) {
    return 1 - Math.sqrt(1 - t * t);
  };
  easing.outCirc = function (t) {
    return Math.sqrt(1 - (t - 1) * (t - 1));
  };
  easing.inOutCirc = function (t) {
    return t < 0.5
      ? (1 - Math.sqrt(1 - 4 * t * t)) / 2
      : (Math.sqrt(1 - Math.pow(-2 * t + 2, 2)) + 1) / 2;
  };

  var BACK_S = 1.70158;
  easing.inBack = function (t) {
    return (BACK_S + 1) * t * t * t - BACK_S * t * t;
  };
  easing.outBack = function (t) {
    var u = t - 1;
    return 1 + (BACK_S + 1) * u * u * u + BACK_S * u * u;
  };
  easing.inOutBack = function (t) {
    var s = BACK_S * 1.525;
    if (t < 0.5) {
      var u = 2 * t;
      return (u * u * ((s + 1) * u - s)) / 2;
    }
    var v = 2 * t - 2;
    return (v * v * ((s + 1) * v + s) + 2) / 2;
  };
  // 可自訂 overshoot 強度的 back 工廠。
  easing.makeBack = function (s) {
    var strength = (s === undefined) ? BACK_S : s;
    return {
      in: function (t) {
        return (strength + 1) * t * t * t - strength * t * t;
      },
      out: function (t) {
        var u = t - 1;
        return 1 + (strength + 1) * u * u * u + strength * u * u;
      }
    };
  };

  easing.inElastic = function (t) {
    if (t === 0) return 0;
    if (t === 1) return 1;
    var c = (2 * PI) / 3;
    return -Math.pow(2, 10 * t - 10) * Math.sin((t * 10 - 10.75) * c);
  };
  easing.outElastic = function (t) {
    if (t === 0) return 0;
    if (t === 1) return 1;
    var c = (2 * PI) / 3;
    return Math.pow(2, -10 * t) * Math.sin((t * 10 - 0.75) * c) + 1;
  };
  easing.inOutElastic = function (t) {
    if (t === 0) return 0;
    if (t === 1) return 1;
    var c = (2 * PI) / 4.5;
    if (t < 0.5) {
      return -(Math.pow(2, 20 * t - 10) *
        Math.sin((20 * t - 11.125) * c)) / 2;
    }
    return (Math.pow(2, -20 * t + 10) *
      Math.sin((20 * t - 11.125) * c)) / 2 + 1;
  };

  easing.outBounce = function (t) {
    var n1 = 7.5625, d1 = 2.75;
    if (t < 1 / d1) {
      return n1 * t * t;
    } else if (t < 2 / d1) {
      t -= 1.5 / d1;
      return n1 * t * t + 0.75;
    } else if (t < 2.5 / d1) {
      t -= 2.25 / d1;
      return n1 * t * t + 0.9375;
    }
    t -= 2.625 / d1;
    return n1 * t * t + 0.984375;
  };
  easing.inBounce = function (t) { return 1 - easing.outBounce(1 - t); };
  easing.inOutBounce = function (t) {
    return t < 0.5
      ? (1 - easing.outBounce(1 - 2 * t)) / 2
      : (1 + easing.outBounce(2 * t - 1)) / 2;
  };

  // 階梯緩動（像素風/逐幀動畫）：steps 階，position 為 'end' 或 'start'。
  easing.steps = function (steps, position) {
    var n = Math.max(1, Math.floor(steps));
    if (position === 'start') {
      return function (t) {
        return clamp01((Math.floor(t * n) + 1) / n);
      };
    }
    return function (t) {
      if (t >= 1) return 1;
      return Math.floor(t * n) / n;
    };
  };

  // CSS cubic-bezier 求解器：給控制點 (x1,y1),(x2,y2)，回傳 easing 函式。
  // 以 Newton 法求 x(t)=input，失敗時退回二分法。
  function cubicBezier(x1, y1, x2, y2) {
    function sampleX(t) {
      var u = 1 - t;
      return 3 * u * u * t * x1 + 3 * u * t * t * x2 + t * t * t;
    }
    function sampleY(t) {
      var u = 1 - t;
      return 3 * u * u * t * y1 + 3 * u * t * t * y2 + t * t * t;
    }
    function sampleDerivativeX(t) {
      var u = 1 - t;
      return 3 * u * u * x1 + 6 * u * t * (x2 - x1) + 3 * t * t * (1 - x2);
    }
    function solveX(x) {
      var t = x;
      var i;
      for (i = 0; i < 8; i++) {
        var err = sampleX(t) - x;
        if (Math.abs(err) < 1e-6) return t;
        var d = sampleDerivativeX(t);
        if (Math.abs(d) < 1e-6) break;
        t -= err / d;
      }
      var lo = 0, hi = 1;
      t = x;
      for (i = 0; i < 32; i++) {
        var v = sampleX(t);
        if (Math.abs(v - x) < 1e-6) return t;
        if (v < x) lo = t; else hi = t;
        t = (lo + hi) / 2;
      }
      return t;
    }
    return function (t) {
      if (t <= 0) return 0;
      if (t >= 1) return 1;
      return sampleY(solveX(t));
    };
  }
  easing.cubicBezier = cubicBezier;
  // 常用 CSS 預設
  easing.cssEase = cubicBezier(0.25, 0.1, 0.25, 1);
  easing.cssEaseIn = cubicBezier(0.42, 0, 1, 1);
  easing.cssEaseOut = cubicBezier(0, 0, 0.58, 1);
  easing.cssEaseInOut = cubicBezier(0.42, 0, 0.58, 1);

  // 以名稱取得緩動（動畫資料驅動用），找不到回退 linear。
  function getEasing(name) {
    if (typeof name === 'function') return name;
    return easing[name] || easing.linear;
  }

  /* ---------------- 曲線 ---------------- */

  // 二次貝茲：p0 起點、p1 控制點、p2 終點。
  function quadraticBezier(p0, p1, p2, t) {
    var u = 1 - t;
    var a = u * u, b = 2 * u * t, c = t * t;
    return new Vec2(
      a * p0.x + b * p1.x + c * p2.x,
      a * p0.y + b * p1.y + c * p2.y
    );
  }
  function quadraticBezierTangent(p0, p1, p2, t) {
    var a = p1.sub(p0).scale(2 * (1 - t));
    var b = p2.sub(p1).scale(2 * t);
    return a.add(b).normalize();
  }

  // 三次貝茲：p0、p3 端點，p1、p2 控制點。
  function cubicBezierPoint(p0, p1, p2, p3, t) {
    var u = 1 - t;
    var a = u * u * u;
    var b = 3 * u * u * t;
    var c = 3 * u * t * t;
    var d = t * t * t;
    return new Vec2(
      a * p0.x + b * p1.x + c * p2.x + d * p3.x,
      a * p0.y + b * p1.y + c * p2.y + d * p3.y
    );
  }
  function cubicBezierTangent(p0, p1, p2, p3, t) {
    var u = 1 - t;
    var a = p1.sub(p0).scale(3 * u * u);
    var b = p2.sub(p1).scale(6 * u * t);
    var c = p3.sub(p2).scale(3 * t * t);
    return a.add(b).add(c).normalize();
  }
  // 以取樣折線近似曲線長度。
  function curveLength(pointFn, samples) {
    var n = samples || 32;
    var prev = pointFn(0);
    var total = 0;
    for (var i = 1; i <= n; i++) {
      var p = pointFn(i / n);
      total += Vec2.distance(prev, p);
      prev = p;
    }
    return total;
  }
  function cubicBezierLength(p0, p1, p2, p3, samples) {
    return curveLength(function (t) {
      return cubicBezierPoint(p0, p1, p2, p3, t);
    }, samples);
  }
  function quadraticBezierLength(p0, p1, p2, samples) {
    return curveLength(function (t) {
      return quadraticBezier(p0, p1, p2, t);
    }, samples);
  }

  // Catmull-Rom：通過 p1、p2，p0/p3 為鄰點；tension 預設 0.5（標準）。
  function catmullRom(p0, p1, p2, p3, t, tension) {
    var s = (tension === undefined) ? 0.5 : tension;
    var t2 = t * t, t3 = t2 * t;
    function component(a, b, c, d) {
      return 0.5 * (
        (2 * b) +
        (-a + c) * t * (s / 0.5) +
        (2 * a - 5 * b + 4 * c - d) * t2 +
        (-a + 3 * b - 3 * c + d) * t3
      );
    }
    // tension 非 0.5 時用 Cardinal 形式重算，確保參數真的有效
    if (s !== 0.5) {
      var m1x = s * (p2.x - p0.x), m1y = s * (p2.y - p0.y);
      var m2x = s * (p3.x - p1.x), m2y = s * (p3.y - p1.y);
      return hermite(
        p1, new Vec2(m1x, m1y),
        p2, new Vec2(m2x, m2y), t
      );
    }
    return new Vec2(
      component(p0.x, p1.x, p2.x, p3.x),
      component(p0.y, p1.y, p2.y, p3.y)
    );
  }
  function catmullRomTangent(p0, p1, p2, p3, t) {
    var eps = 0.001;
    var a = catmullRom(p0, p1, p2, p3, clamp01(t - eps));
    var b = catmullRom(p0, p1, p2, p3, clamp01(t + eps));
    return b.sub(a).normalize();
  }

  // Hermite 曲線：端點 + 切線向量。
  function hermite(p0, m0, p1, m1, t) {
    var t2 = t * t, t3 = t2 * t;
    var h00 = 2 * t3 - 3 * t2 + 1;
    var h10 = t3 - 2 * t2 + t;
    var h01 = -2 * t3 + 3 * t2;
    var h11 = t3 - t2;
    return new Vec2(
      h00 * p0.x + h10 * m0.x + h01 * p1.x + h11 * m1.x,
      h00 * p0.y + h10 * m0.y + h01 * p1.y + h11 * m1.y
    );
  }
  function hermiteTangent(p0, m0, p1, m1, t) {
    var t2 = t * t;
    var h00 = 6 * t2 - 6 * t;
    var h10 = 3 * t2 - 4 * t + 1;
    var h01 = -6 * t2 + 6 * t;
    var h11 = 3 * t2 - 2 * t;
    return new Vec2(
      h00 * p0.x + h10 * m0.x + h01 * p1.x + h11 * m1.x,
      h00 * p0.y + h10 * m0.y + h01 * p1.y + h11 * m1.y
    ).normalize();
  }

  /* 弧長參數化：包裝任意 pointFn(t)，提供等速取點。
     建構時取樣建立累積長度表，查詢時二分搜尋 + 插值。 */
  function ArcLengthCurve(pointFn, samples) {
    this.pointFn = pointFn;
    this.samples = samples || 100;
    this._build();
  }
  ArcLengthCurve.prototype._build = function () {
    this._lengths = [0];
    this._points = [this.pointFn(0)];
    var total = 0;
    for (var i = 1; i <= this.samples; i++) {
      var p = this.pointFn(i / this.samples);
      total += Vec2.distance(this._points[i - 1], p);
      this._points.push(p);
      this._lengths.push(total);
    }
    this.length = total;
  };
  // u ∈ [0,1] 為弧長比例，回傳等速參數化後的點。
  ArcLengthCurve.prototype.pointAt = function (u) {
    var target = clamp01(u) * this.length;
    return this.pointAtDistance(target);
  };
  ArcLengthCurve.prototype.pointAtDistance = function (distance) {
    var d = clamp(distance, 0, this.length);
    var lo = 0, hi = this._lengths.length - 1;
    while (lo < hi) {
      var mid = (lo + hi) >> 1;
      if (this._lengths[mid] < d) lo = mid + 1;
      else hi = mid;
    }
    if (lo === 0) return this._points[0].clone();
    var segStart = this._lengths[lo - 1];
    var segLen = this._lengths[lo] - segStart;
    var t = segLen < EPSILON ? 0 : (d - segStart) / segLen;
    return Vec2.lerp(this._points[lo - 1], this._points[lo], t);
  };
  ArcLengthCurve.prototype.tangentAt = function (u) {
    var eps = 0.001;
    var a = this.pointAt(clamp01(u - eps));
    var b = this.pointAt(clamp01(u + eps));
    return b.sub(a).normalize();
  };
  // 沿曲線等距取 n 個點（含兩端）。
  ArcLengthCurve.prototype.spacedPoints = function (n) {
    var out = [];
    for (var i = 0; i < n; i++) {
      out.push(this.pointAt(n === 1 ? 0 : i / (n - 1)));
    }
    return out;
  };

  // 多點 Catmull-Rom 路徑（可封閉），供巡邏路線/賽道使用。
  function CatmullRomPath(points, closed, tension) {
    this.points = points.map(function (p) {
      return p.clone ? p.clone() : new Vec2(p.x, p.y);
    });
    this.closed = !!closed;
    this.tension = tension;
  }
  CatmullRomPath.prototype._segmentCount = function () {
    return this.closed ? this.points.length : this.points.length - 1;
  };
  CatmullRomPath.prototype._pointAtIndex = function (i) {
    var n = this.points.length;
    if (this.closed) return this.points[((i % n) + n) % n];
    return this.points[clamp(i, 0, n - 1)];
  };
  CatmullRomPath.prototype.pointAt = function (t) {
    var segments = this._segmentCount();
    if (segments <= 0) return this.points[0] ? this.points[0].clone() : new Vec2();
    var scaled = clamp01(t) * segments;
    var seg = Math.min(Math.floor(scaled), segments - 1);
    var localT = scaled - seg;
    return catmullRom(
      this._pointAtIndex(seg - 1),
      this._pointAtIndex(seg),
      this._pointAtIndex(seg + 1),
      this._pointAtIndex(seg + 2),
      localT, this.tension
    );
  };
  CatmullRomPath.prototype.tangentAt = function (t) {
    var eps = 0.001;
    var a = this.pointAt(clamp01(t - eps));
    var b = this.pointAt(clamp01(t + eps));
    return b.sub(a).normalize();
  };
  CatmullRomPath.prototype.length = function (samples) {
    var self = this;
    return curveLength(function (t) { return self.pointAt(t); }, samples || 200);
  };
  CatmullRomPath.prototype.toArcLengthCurve = function (samples) {
    var self = this;
    return new ArcLengthCurve(function (t) {
      return self.pointAt(t);
    }, samples || 200);
  };

  /* ---------------- 顏色 ----------------
     內部以 {r,g,b,a} 表示，r/g/b 為 0..255 整數、a 為 0..1。 */

  function makeColor(r, g, b, a) {
    return {
      r: clamp(Math.round(r), 0, 255),
      g: clamp(Math.round(g), 0, 255),
      b: clamp(Math.round(b), 0, 255),
      a: (a === undefined) ? 1 : clamp01(a)
    };
  }

  // 解析 #rgb / #rrggbb / #rrggbbaa；失敗回傳 null。
  function parseHex(str) {
    if (typeof str !== 'string') return null;
    var s = str.trim().replace(/^#/, '');
    if (/^[0-9a-fA-F]{3}$/.test(s)) {
      return makeColor(
        parseInt(s[0] + s[0], 16),
        parseInt(s[1] + s[1], 16),
        parseInt(s[2] + s[2], 16)
      );
    }
    if (/^[0-9a-fA-F]{6}$/.test(s)) {
      return makeColor(
        parseInt(s.slice(0, 2), 16),
        parseInt(s.slice(2, 4), 16),
        parseInt(s.slice(4, 6), 16)
      );
    }
    if (/^[0-9a-fA-F]{8}$/.test(s)) {
      return makeColor(
        parseInt(s.slice(0, 2), 16),
        parseInt(s.slice(2, 4), 16),
        parseInt(s.slice(4, 6), 16),
        parseInt(s.slice(6, 8), 16) / 255
      );
    }
    return null;
  }

  function colorToHex(c, includeAlpha) {
    function byte(v) {
      var h = clamp(Math.round(v), 0, 255).toString(16);
      return h.length === 1 ? '0' + h : h;
    }
    var out = '#' + byte(c.r) + byte(c.g) + byte(c.b);
    if (includeAlpha) out += byte((c.a === undefined ? 1 : c.a) * 255);
    return out;
  }

  function colorToCss(c) {
    var a = (c.a === undefined) ? 1 : c.a;
    if (a >= 1) return 'rgb(' + c.r + ',' + c.g + ',' + c.b + ')';
    return 'rgba(' + c.r + ',' + c.g + ',' + c.b + ',' + roundTo(a, 3) + ')';
  }

  // RGB -> HSL：h ∈ [0,360)，s/l ∈ [0,1]。
  function rgbToHsl(c) {
    var r = c.r / 255, g = c.g / 255, b = c.b / 255;
    var max = Math.max(r, g, b), min = Math.min(r, g, b);
    var l = (max + min) / 2;
    var h = 0, s = 0;
    var d = max - min;
    if (d > EPSILON) {
      s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
      if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) * 60;
      else if (max === g) h = ((b - r) / d + 2) * 60;
      else h = ((r - g) / d + 4) * 60;
    }
    return { h: h, s: s, l: l, a: c.a === undefined ? 1 : c.a };
  }

  function hslToRgb(hsl) {
    var h = ((hsl.h % 360) + 360) % 360 / 360;
    var s = clamp01(hsl.s), l = clamp01(hsl.l);
    var r, g, b;
    if (s < EPSILON) {
      r = g = b = l;
    } else {
      var q = l < 0.5 ? l * (1 + s) : l + s - l * s;
      var p = 2 * l - q;
      function hueToRgb(pp, qq, t) {
        if (t < 0) t += 1;
        if (t > 1) t -= 1;
        if (t < 1 / 6) return pp + (qq - pp) * 6 * t;
        if (t < 1 / 2) return qq;
        if (t < 2 / 3) return pp + (qq - pp) * (2 / 3 - t) * 6;
        return pp;
      }
      r = hueToRgb(p, q, h + 1 / 3);
      g = hueToRgb(p, q, h);
      b = hueToRgb(p, q, h - 1 / 3);
    }
    return makeColor(r * 255, g * 255, b * 255, hsl.a);
  }

  function rgbToHsv(c) {
    var r = c.r / 255, g = c.g / 255, b = c.b / 255;
    var max = Math.max(r, g, b), min = Math.min(r, g, b);
    var d = max - min;
    var h = 0;
    if (d > EPSILON) {
      if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) * 60;
      else if (max === g) h = ((b - r) / d + 2) * 60;
      else h = ((r - g) / d + 4) * 60;
    }
    return {
      h: h,
      s: max < EPSILON ? 0 : d / max,
      v: max,
      a: c.a === undefined ? 1 : c.a
    };
  }

  function hsvToRgb(hsv) {
    var h = ((hsv.h % 360) + 360) % 360;
    var s = clamp01(hsv.s), v = clamp01(hsv.v);
    var c = v * s;
    var x = c * (1 - Math.abs((h / 60) % 2 - 1));
    var m = v - c;
    var r, g, b;
    if (h < 60) { r = c; g = x; b = 0; }
    else if (h < 120) { r = x; g = c; b = 0; }
    else if (h < 180) { r = 0; g = c; b = x; }
    else if (h < 240) { r = 0; g = x; b = c; }
    else if (h < 300) { r = x; g = 0; b = c; }
    else { r = c; g = 0; b = x; }
    return makeColor((r + m) * 255, (g + m) * 255, (b + m) * 255, hsv.a);
  }

  function lerpColor(a, b, t) {
    return makeColor(
      lerp(a.r, b.r, t),
      lerp(a.g, b.g, t),
      lerp(a.b, b.b, t),
      lerp(a.a === undefined ? 1 : a.a, b.a === undefined ? 1 : b.a, t)
    );
  }

  // 在 HSL 空間插值（色相沿最短路徑），適合彩虹/漸層動畫。
  function lerpColorHsl(a, b, t) {
    var ha = rgbToHsl(a), hb = rgbToHsl(b);
    var dh = ((hb.h - ha.h + 540) % 360) - 180;
    return hslToRgb({
      h: ha.h + dh * t,
      s: lerp(ha.s, hb.s, t),
      l: lerp(ha.l, hb.l, t),
      a: lerp(ha.a, hb.a, t)
    });
  }

  function lighten(c, amount) {
    var hsl = rgbToHsl(c);
    hsl.l = clamp01(hsl.l + amount);
    return hslToRgb(hsl);
  }
  function darken(c, amount) { return lighten(c, -amount); }
  function saturate(c, amount) {
    var hsl = rgbToHsl(c);
    hsl.s = clamp01(hsl.s + amount);
    return hslToRgb(hsl);
  }
  function rotateHue(c, degrees) {
    var hsl = rgbToHsl(c);
    hsl.h += degrees;
    return hslToRgb(hsl);
  }
  function grayscale(c) {
    var y = Math.round(0.299 * c.r + 0.587 * c.g + 0.114 * c.b);
    return makeColor(y, y, y, c.a);
  }
  // 相對亮度（WCAG 公式），0..1。
  function luminance(c) {
    function channel(v) {
      var s = v / 255;
      return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
    }
    return 0.2126 * channel(c.r) + 0.7152 * channel(c.g) +
      0.0722 * channel(c.b);
  }
  function contrastRatio(a, b) {
    var la = luminance(a), lb = luminance(b);
    var lighter = Math.max(la, lb), darker = Math.min(la, lb);
    return (lighter + 0.05) / (darker + 0.05);
  }
  // 在背景色上挑黑或白字（可讀性）。
  function readableTextColor(bg) {
    var white = makeColor(255, 255, 255);
    var black = makeColor(0, 0, 0);
    return contrastRatio(bg, white) >= contrastRatio(bg, black) ? white : black;
  }

  /* ---------------- 色盤產生 ---------------- */

  function paletteAnalogous(base, count, spread) {
    var hsl = rgbToHsl(base);
    var n = count || 5;
    var step = (spread === undefined ? 30 : spread);
    var out = [];
    for (var i = 0; i < n; i++) {
      var offset = (i - (n - 1) / 2) * step;
      out.push(hslToRgb({ h: hsl.h + offset, s: hsl.s, l: hsl.l, a: hsl.a }));
    }
    return out;
  }
  function paletteComplementary(base) {
    return [makeColor(base.r, base.g, base.b, base.a), rotateHue(base, 180)];
  }
  function paletteTriadic(base) {
    return [
      makeColor(base.r, base.g, base.b, base.a),
      rotateHue(base, 120),
      rotateHue(base, 240)
    ];
  }
  function paletteSplitComplementary(base) {
    return [
      makeColor(base.r, base.g, base.b, base.a),
      rotateHue(base, 150),
      rotateHue(base, 210)
    ];
  }
  function paletteTetradic(base) {
    return [
      makeColor(base.r, base.g, base.b, base.a),
      rotateHue(base, 90),
      rotateHue(base, 180),
      rotateHue(base, 270)
    ];
  }
  function paletteMonochrome(base, count) {
    var hsl = rgbToHsl(base);
    var n = count || 5;
    var out = [];
    for (var i = 0; i < n; i++) {
      var l = n === 1 ? hsl.l : lerp(0.15, 0.85, i / (n - 1));
      out.push(hslToRgb({ h: hsl.h, s: hsl.s, l: l, a: hsl.a }));
    }
    return out;
  }
  // 依色盤名稱分派，給編輯器 UI 用。
  function generatePalette(base, scheme, count) {
    switch (scheme) {
      case 'analogous': return paletteAnalogous(base, count);
      case 'complementary': return paletteComplementary(base);
      case 'triadic': return paletteTriadic(base);
      case 'split': return paletteSplitComplementary(base);
      case 'tetradic': return paletteTetradic(base);
      case 'monochrome': return paletteMonochrome(base, count);
      default: return paletteAnalogous(base, count);
    }
  }

  /* ---------------- Gradient ---------------- */

  function Gradient(stops) {
    this.stops = [];
    if (stops) {
      for (var i = 0; i < stops.length; i++) {
        this.addStop(stops[i].offset, stops[i].color);
      }
    }
  }
  Gradient.prototype.addStop = function (offset, color) {
    var c = (typeof color === 'string') ? parseHex(color) : color;
    this.stops.push({ offset: clamp01(offset), color: c });
    this.stops.sort(function (a, b) { return a.offset - b.offset; });
    return this;
  };
  Gradient.prototype.sample = function (t) {
    if (!this.stops.length) return makeColor(0, 0, 0);
    var x = clamp01(t);
    if (x <= this.stops[0].offset) return this.stops[0].color;
    var last = this.stops[this.stops.length - 1];
    if (x >= last.offset) return last.color;
    for (var i = 1; i < this.stops.length; i++) {
      if (x <= this.stops[i].offset) {
        var a = this.stops[i - 1], b = this.stops[i];
        var local = inverseLerp(a.offset, b.offset, x);
        return lerpColor(a.color, b.color, local);
      }
    }
    return last.color;
  };
  Gradient.prototype.sampleHex = function (t) {
    return colorToHex(this.sample(t));
  };
  Gradient.prototype.toCss = function (angle) {
    var parts = this.stops.map(function (s) {
      return colorToCss(s.color) + ' ' + Math.round(s.offset * 100) + '%';
    });
    return 'linear-gradient(' + (angle || 90) + 'deg, ' +
      parts.join(', ') + ')';
  };

  // 具名遊戲色盤（hex 陣列，真正被 samplePalette 使用）。
  var NAMED_PALETTES = {
    sunset: ['#2b1055', '#7597de', '#ff7e5f', '#feb47b', '#fff3b0'],
    ocean: ['#03045e', '#0077b6', '#00b4d8', '#90e0ef', '#caf0f8'],
    forest: ['#081c15', '#1b4332', '#2d6a4f', '#40916c', '#95d5b2'],
    lava: ['#370617', '#9d0208', '#dc2f02', '#f48c06', '#ffba08'],
    pastel: ['#ffadad', '#ffd6a5', '#fdffb6', '#caffbf', '#9bf6ff'],
    neon: ['#0f0f1a', '#ff2975', '#f222ff', '#8c1eff', '#00e5ff'],
    earth: ['#582f0e', '#7f4f24', '#936639', '#a68a64', '#b6ad90'],
    ice: ['#e0fbfc', '#c2dfe3', '#9db4c0', '#5c6b73', '#253237'],
    candy: ['#ff5d8f', '#ff97b7', '#ffacc5', '#ffc4d6', '#ffe5ec'],
    retro: ['#264653', '#2a9d8f', '#e9c46a', '#f4a261', '#e76f51'],
    grayscale: ['#111111', '#444444', '#777777', '#aaaaaa', '#eeeeee'],
    healthbar: ['#d00000', '#dc2f02', '#f48c06', '#80b918', '#2b9348']
  };

  function getPalette(name) {
    var list = NAMED_PALETTES[name];
    if (!list) return null;
    return list.map(function (hex) { return parseHex(hex); });
  }
  function paletteGradient(name) {
    var list = NAMED_PALETTES[name];
    if (!list) return null;
    var g = new Gradient();
    for (var i = 0; i < list.length; i++) {
      g.addStop(list.length === 1 ? 0 : i / (list.length - 1), list[i]);
    }
    return g;
  }
  function samplePalette(name, t) {
    var g = paletteGradient(name);
    return g ? g.sample(t) : makeColor(0, 0, 0);
  }

  /* ---------------- 雜湊與編碼 ---------------- */

  // djb2 字串雜湊（uint32）。
  function djb2(str) {
    var hash = 5381;
    for (var i = 0; i < str.length; i++) {
      hash = ((hash << 5) + hash + str.charCodeAt(i)) >>> 0;
    }
    return hash >>> 0;
  }

  // 整數雜湊（Thomas Wang），給格子座標散列用。
  function hashInt(n) {
    var x = n >>> 0;
    x = (x ^ 61) ^ (x >>> 16);
    x = (x + (x << 3)) >>> 0;
    x = x ^ (x >>> 4);
    x = Math.imul(x, 0x27d4eb2d) >>> 0;
    x = x ^ (x >>> 15);
    return x >>> 0;
  }

  function hash2D(x, y, seed) {
    var h = Math.imul(x | 0, 374761393) +
      Math.imul(y | 0, 668265263) +
      Math.imul(seed | 0, 2246822519);
    return hashInt(h >>> 0);
  }

  // 將雜湊映射為 [0,1) 浮點（確定性格子隨機）。
  function hashToFloat(x, y, seed) {
    return hash2D(x, y, seed) / 4294967296;
  }

  var BASE64_CHARS =
    'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  var BASE64_LOOKUP = {};
  for (var _b64i = 0; _b64i < BASE64_CHARS.length; _b64i++) {
    BASE64_LOOKUP[BASE64_CHARS[_b64i]] = _b64i;
  }

  // 純 JS base64：輸入位元組陣列（或 Uint8Array），輸出字串。
  function base64Encode(bytes) {
    var out = '';
    var len = bytes.length;
    for (var i = 0; i < len; i += 3) {
      var b0 = bytes[i];
      var hasB1 = i + 1 < len;
      var hasB2 = i + 2 < len;
      var b1 = hasB1 ? bytes[i + 1] : 0;
      var b2 = hasB2 ? bytes[i + 2] : 0;
      out += BASE64_CHARS[b0 >> 2];
      out += BASE64_CHARS[((b0 & 3) << 4) | (b1 >> 4)];
      out += hasB1 ? BASE64_CHARS[((b1 & 15) << 2) | (b2 >> 6)] : '=';
      out += hasB2 ? BASE64_CHARS[b2 & 63] : '=';
    }
    return out;
  }

  function base64Decode(str) {
    var clean = String(str).replace(/[^A-Za-z0-9+/=]/g, '');
    var bytes = [];
    for (var i = 0; i < clean.length; i += 4) {
      var c0 = BASE64_LOOKUP[clean[i]] || 0;
      var c1 = BASE64_LOOKUP[clean[i + 1]] || 0;
      var pad2 = clean[i + 2] === '=' || clean[i + 2] === undefined;
      var pad3 = clean[i + 3] === '=' || clean[i + 3] === undefined;
      var c2 = pad2 ? 0 : (BASE64_LOOKUP[clean[i + 2]] || 0);
      var c3 = pad3 ? 0 : (BASE64_LOOKUP[clean[i + 3]] || 0);
      bytes.push(((c0 << 2) | (c1 >> 4)) & 0xff);
      if (!pad2) bytes.push((((c1 & 15) << 4) | (c2 >> 2)) & 0xff);
      if (!pad3) bytes.push((((c2 & 3) << 6) | c3) & 0xff);
    }
    return bytes;
  }

  // UTF-8 字串 <-> base64（存檔/分享碼用）。
  function stringToBase64(str) {
    var bytes = [];
    var encoded = unescape(encodeURIComponent(str));
    for (var i = 0; i < encoded.length; i++) {
      bytes.push(encoded.charCodeAt(i) & 0xff);
    }
    return base64Encode(bytes);
  }
  function base64ToString(b64) {
    var bytes = base64Decode(b64);
    var encoded = '';
    for (var i = 0; i < bytes.length; i++) {
      encoded += String.fromCharCode(bytes[i]);
    }
    return decodeURIComponent(escape(encoded));
  }

  /* ---------------- RLE 壓縮 ----------------
     格式：重複段以 [count, value] 表示且 count>=2 時才壓縮；
     這裡用簡單明確的 pair 陣列格式 [[count, value], ...]，
     適合 tilemap 等整數陣列，避免逃逸字元複雜度。 */

  function rleCompress(values) {
    var out = [];
    if (!values.length) return out;
    var current = values[0];
    var count = 1;
    for (var i = 1; i < values.length; i++) {
      if (values[i] === current) {
        count++;
      } else {
        out.push([count, current]);
        current = values[i];
        count = 1;
      }
    }
    out.push([count, current]);
    return out;
  }

  function rleDecompress(pairs) {
    var out = [];
    for (var i = 0; i < pairs.length; i++) {
      var count = pairs[i][0], value = pairs[i][1];
      for (var j = 0; j < count; j++) out.push(value);
    }
    return out;
  }

  // 字串版 RLE：輸出 "3a2b1c" 形式；數字字元本身會被跳脫為 \d。
  function rleCompressString(str) {
    if (!str) return '';
    var out = '';
    var current = str[0], count = 1;
    function flush() {
      var ch = /[0-9\\]/.test(current) ? '\\' + current : current;
      out += count + ch;
    }
    for (var i = 1; i < str.length; i++) {
      if (str[i] === current) count++;
      else { flush(); current = str[i]; count = 1; }
    }
    flush();
    return out;
  }

  function rleDecompressString(str) {
    var out = '';
    var i = 0;
    while (i < str.length) {
      var numStr = '';
      while (i < str.length && str[i] >= '0' && str[i] <= '9') {
        numStr += str[i];
        i++;
      }
      if (i >= str.length) break;
      var ch = str[i];
      if (ch === '\\' && i + 1 < str.length) {
        ch = str[i + 1];
        i += 2;
      } else {
        i += 1;
      }
      var count = numStr ? parseInt(numStr, 10) : 1;
      for (var j = 0; j < count; j++) out += ch;
    }
    return out;
  }

  /* ---------------- Checksum ---------------- */

  // Adler-32（存檔完整性檢查）。
  function adler32(bytes) {
    var MOD = 65521;
    var a = 1, b = 0;
    for (var i = 0; i < bytes.length; i++) {
      var v = (typeof bytes === 'string')
        ? bytes.charCodeAt(i) & 0xff : bytes[i] & 0xff;
      a = (a + v) % MOD;
      b = (b + a) % MOD;
    }
    return ((b << 16) | a) >>> 0;
  }

  var CRC32_TABLE = null;
  function crc32(bytes) {
    if (!CRC32_TABLE) {
      CRC32_TABLE = new Array(256);
      for (var n = 0; n < 256; n++) {
        var c = n;
        for (var k = 0; k < 8; k++) {
          c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
        }
        CRC32_TABLE[n] = c >>> 0;
      }
    }
    var crc = 0xFFFFFFFF;
    for (var i = 0; i < bytes.length; i++) {
      var v = (typeof bytes === 'string')
        ? bytes.charCodeAt(i) & 0xff : bytes[i] & 0xff;
      crc = CRC32_TABLE[(crc ^ v) & 0xff] ^ (crc >>> 8);
    }
    return (crc ^ 0xFFFFFFFF) >>> 0;
  }

  /* ---------------- 深拷貝 / 深比較 ---------------- */

  function deepClone(value, seen) {
    if (value === null || typeof value !== 'object') return value;
    if (value instanceof Date) return new Date(value.getTime());
    if (value instanceof Vec2) return value.clone();
    if (value instanceof Vec3) return value.clone();
    seen = seen || [];
    if (seen.indexOf(value) !== -1) {
      throw new Error('deepClone 不支援循環參照');
    }
    seen.push(value);
    var out;
    var i;
    if (Array.isArray(value)) {
      out = new Array(value.length);
      for (i = 0; i < value.length; i++) out[i] = deepClone(value[i], seen);
    } else {
      out = {};
      var keys = Object.keys(value);
      for (i = 0; i < keys.length; i++) {
        out[keys[i]] = deepClone(value[keys[i]], seen);
      }
    }
    seen.pop();
    return out;
  }

  function deepEqual(a, b) {
    if (a === b) return true;
    if (typeof a === 'number' && typeof b === 'number' &&
      isNaN(a) && isNaN(b)) return true;
    if (a === null || b === null) return false;
    if (typeof a !== 'object' || typeof b !== 'object') return false;
    if (a instanceof Date && b instanceof Date) {
      return a.getTime() === b.getTime();
    }
    var aIsArray = Array.isArray(a), bIsArray = Array.isArray(b);
    if (aIsArray !== bIsArray) return false;
    if (aIsArray) {
      if (a.length !== b.length) return false;
      for (var i = 0; i < a.length; i++) {
        if (!deepEqual(a[i], b[i])) return false;
      }
      return true;
    }
    var keysA = Object.keys(a), keysB = Object.keys(b);
    if (keysA.length !== keysB.length) return false;
    for (var j = 0; j < keysA.length; j++) {
      var key = keysA[j];
      if (!Object.prototype.hasOwnProperty.call(b, key)) return false;
      if (!deepEqual(a[key], b[key])) return false;
    }
    return true;
  }

  /* ---------------- debounce / throttle ----------------
     純邏輯版本：以注入的 now 函式判斷時間，方便測試；
     未注入時用 Date.now。回傳的函式帶 cancel/flush。 */

  function debounce(fn, wait, options) {
    options = options || {};
    var now = options.now || function () { return Date.now(); };
    var timer = null;
    var lastArgs = null, lastThis = null, lastCall = 0;
    function invoke() {
      var args = lastArgs, self = lastThis;
      lastArgs = null;
      timer = null;
      return fn.apply(self, args);
    }
    function debounced() {
      lastArgs = Array.prototype.slice.call(arguments);
      lastThis = this;
      lastCall = now();
      if (options.leading && timer === null) {
        timer = setTimeout(function () { timer = null; }, wait);
        return invoke();
      }
      if (timer !== null) clearTimeout(timer);
      timer = setTimeout(invoke, wait);
      return undefined;
    }
    debounced.cancel = function () {
      if (timer !== null) clearTimeout(timer);
      timer = null;
      lastArgs = null;
    };
    debounced.flush = function () {
      if (timer !== null && lastArgs) {
        clearTimeout(timer);
        return invoke();
      }
      return undefined;
    };
    debounced.pending = function () { return timer !== null && !!lastArgs; };
    debounced.lastCallTime = function () { return lastCall; };
    return debounced;
  }

  function throttle(fn, wait, options) {
    options = options || {};
    var now = options.now || function () { return Date.now(); };
    var lastRun = -Infinity;
    var timer = null;
    var pendingArgs = null, pendingThis = null;
    function run() {
      lastRun = now();
      var args = pendingArgs, self = pendingThis;
      pendingArgs = null;
      timer = null;
      return fn.apply(self, args);
    }
    function throttled() {
      pendingArgs = Array.prototype.slice.call(arguments);
      pendingThis = this;
      var elapsed = now() - lastRun;
      if (elapsed >= wait) {
        if (timer !== null) { clearTimeout(timer); timer = null; }
        return run();
      }
      if (options.trailing !== false && timer === null) {
        timer = setTimeout(run, wait - elapsed);
      }
      return undefined;
    }
    throttled.cancel = function () {
      if (timer !== null) clearTimeout(timer);
      timer = null;
      pendingArgs = null;
    };
    return throttled;
  }

  // 只執行一次的包裝（初始化/事件用）。
  function once(fn) {
    var called = false, result;
    return function () {
      if (!called) {
        called = true;
        result = fn.apply(this, arguments);
      }
      return result;
    };
  }

  /* ---------------- 二分搜尋 ---------------- */

  // 在已排序陣列中找 target 索引，找不到回傳 -1。
  function binarySearch(arr, target, compare) {
    var cmp = compare || function (a, b) { return a < b ? -1 : (a > b ? 1 : 0); };
    var lo = 0, hi = arr.length - 1;
    while (lo <= hi) {
      var mid = (lo + hi) >> 1;
      var c = cmp(arr[mid], target);
      if (c === 0) return mid;
      if (c < 0) lo = mid + 1;
      else hi = mid - 1;
    }
    return -1;
  }

  // 第一個 >= target 的位置（插入點）。
  function lowerBound(arr, target, compare) {
    var cmp = compare || function (a, b) { return a < b ? -1 : (a > b ? 1 : 0); };
    var lo = 0, hi = arr.length;
    while (lo < hi) {
      var mid = (lo + hi) >> 1;
      if (cmp(arr[mid], target) < 0) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  function upperBound(arr, target, compare) {
    var cmp = compare || function (a, b) { return a < b ? -1 : (a > b ? 1 : 0); };
    var lo = 0, hi = arr.length;
    while (lo < hi) {
      var mid = (lo + hi) >> 1;
      if (cmp(arr[mid], target) <= 0) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  // 維持排序插入，回傳插入索引。
  function sortedInsert(arr, value, compare) {
    var idx = lowerBound(arr, value, compare);
    arr.splice(idx, 0, value);
    return idx;
  }

  /* ---------------- PriorityQueue（二元堆） ----------------
     預設 min-heap：compare(a,b) < 0 表示 a 優先取出。
     A* 尋路等場景傳入以 f 值比較的函式即可。 */

  function PriorityQueue(compare) {
    this._compare = compare || function (a, b) { return a - b; };
    this._heap = [];
  }
  Object.defineProperty(PriorityQueue.prototype, 'size', {
    get: function () { return this._heap.length; }
  });
  PriorityQueue.prototype.isEmpty = function () {
    return this._heap.length === 0;
  };
  PriorityQueue.prototype.peek = function () {
    return this._heap.length ? this._heap[0] : undefined;
  };
  PriorityQueue.prototype.clear = function () { this._heap.length = 0; };
  PriorityQueue.prototype.push = function (item) {
    var heap = this._heap;
    heap.push(item);
    var i = heap.length - 1;
    while (i > 0) {
      var parent = (i - 1) >> 1;
      if (this._compare(heap[i], heap[parent]) < 0) {
        var tmp = heap[i]; heap[i] = heap[parent]; heap[parent] = tmp;
        i = parent;
      } else break;
    }
    return this;
  };
  PriorityQueue.prototype.pop = function () {
    var heap = this._heap;
    if (!heap.length) return undefined;
    var top = heap[0];
    var last = heap.pop();
    if (heap.length) {
      heap[0] = last;
      this._siftDown(0);
    }
    return top;
  };
  PriorityQueue.prototype._siftDown = function (start) {
    var heap = this._heap;
    var i = start;
    var n = heap.length;
    while (true) {
      var left = i * 2 + 1;
      var right = left + 1;
      var smallest = i;
      if (left < n && this._compare(heap[left], heap[smallest]) < 0) {
        smallest = left;
      }
      if (right < n && this._compare(heap[right], heap[smallest]) < 0) {
        smallest = right;
      }
      if (smallest === i) break;
      var tmp = heap[i]; heap[i] = heap[smallest]; heap[smallest] = tmp;
      i = smallest;
    }
  };
  // 移除任意元素（以 === 比對），成功回傳 true。
  PriorityQueue.prototype.remove = function (item) {
    var idx = this._heap.indexOf(item);
    if (idx === -1) return false;
    var last = this._heap.pop();
    if (idx < this._heap.length) {
      this._heap[idx] = last;
      // 可能需要上浮或下沉，兩者都試（其一會立刻停止）
      var i = idx;
      while (i > 0) {
        var parent = (i - 1) >> 1;
        if (this._compare(this._heap[i], this._heap[parent]) < 0) {
          var tmp = this._heap[i];
          this._heap[i] = this._heap[parent];
          this._heap[parent] = tmp;
          i = parent;
        } else break;
      }
      this._siftDown(idx);
    }
    return true;
  };
  // 元素優先級改變後重新定位（decrease-key 的簡化版）。
  PriorityQueue.prototype.update = function (item) {
    if (this.remove(item)) {
      this.push(item);
      return true;
    }
    return false;
  };
  PriorityQueue.prototype.toArray = function () {
    return this._heap.slice();
  };
  // 由陣列 O(n) 建堆。
  PriorityQueue.fromArray = function (arr, compare) {
    var pq = new PriorityQueue(compare);
    pq._heap = arr.slice();
    for (var i = (pq._heap.length >> 1) - 1; i >= 0; i--) {
      pq._siftDown(i);
    }
    return pq;
  };

  /* ---------------- RingBuffer ---------------- */

  function RingBuffer(capacity) {
    this.capacity = Math.max(1, Math.floor(capacity) || 16);
    this._buffer = new Array(this.capacity);
    this._head = 0; // 最舊元素索引
    this._count = 0;
  }
  Object.defineProperty(RingBuffer.prototype, 'size', {
    get: function () { return this._count; }
  });
  RingBuffer.prototype.isEmpty = function () { return this._count === 0; };
  RingBuffer.prototype.isFull = function () {
    return this._count === this.capacity;
  };
  // 推入元素；滿時覆寫最舊者並回傳被覆寫的值，否則回傳 undefined。
  RingBuffer.prototype.push = function (item) {
    var overwritten;
    if (this._count === this.capacity) {
      overwritten = this._buffer[this._head];
      this._buffer[this._head] = item;
      this._head = (this._head + 1) % this.capacity;
    } else {
      var idx = (this._head + this._count) % this.capacity;
      this._buffer[idx] = item;
      this._count++;
    }
    return overwritten;
  };
  // 取出最舊元素。
  RingBuffer.prototype.shift = function () {
    if (!this._count) return undefined;
    var item = this._buffer[this._head];
    this._buffer[this._head] = undefined;
    this._head = (this._head + 1) % this.capacity;
    this._count--;
    return item;
  };
  // 取出最新元素。
  RingBuffer.prototype.pop = function () {
    if (!this._count) return undefined;
    var idx = (this._head + this._count - 1) % this.capacity;
    var item = this._buffer[idx];
    this._buffer[idx] = undefined;
    this._count--;
    return item;
  };
  RingBuffer.prototype.peek = function () {
    return this._count ? this._buffer[this._head] : undefined;
  };
  RingBuffer.prototype.peekLast = function () {
    if (!this._count) return undefined;
    return this._buffer[(this._head + this._count - 1) % this.capacity];
  };
  // 以邏輯索引存取（0 = 最舊），支援負索引由尾端算。
  RingBuffer.prototype.get = function (index) {
    var i = index < 0 ? this._count + index : index;
    if (i < 0 || i >= this._count) return undefined;
    return this._buffer[(this._head + i) % this.capacity];
  };
  RingBuffer.prototype.clear = function () {
    this._buffer = new Array(this.capacity);
    this._head = 0;
    this._count = 0;
  };
  RingBuffer.prototype.toArray = function () {
    var out = new Array(this._count);
    for (var i = 0; i < this._count; i++) {
      out[i] = this._buffer[(this._head + i) % this.capacity];
    }
    return out;
  };
  RingBuffer.prototype.forEach = function (fn) {
    for (var i = 0; i < this._count; i++) {
      fn(this.get(i), i);
    }
  };
  // 數值型 ring buffer 的統計（FPS 歷史等）。
  RingBuffer.prototype.average = function () {
    if (!this._count) return 0;
    var sum = 0;
    for (var i = 0; i < this._count; i++) sum += this.get(i);
    return sum / this._count;
  };

  /* ---------------- ObjectPool ---------------- */

  // factory 建立新物件、reset 在回收/取出時重置狀態。
  function ObjectPool(factory, reset, initialSize) {
    this._factory = factory;
    this._reset = reset || null;
    this._free = [];
    this._activeCount = 0;
    this._createdCount = 0;
    var n = initialSize || 0;
    for (var i = 0; i < n; i++) this._free.push(this._create());
  }
  ObjectPool.prototype._create = function () {
    this._createdCount++;
    return this._factory();
  };
  ObjectPool.prototype.obtain = function () {
    var obj = this._free.length ? this._free.pop() : this._create();
    this._activeCount++;
    return obj;
  };
  ObjectPool.prototype.release = function (obj) {
    if (this._reset) this._reset(obj);
    this._free.push(obj);
    if (this._activeCount > 0) this._activeCount--;
  };
  ObjectPool.prototype.releaseAll = function (objects) {
    for (var i = 0; i < objects.length; i++) this.release(objects[i]);
  };
  ObjectPool.prototype.preallocate = function (n) {
    for (var i = 0; i < n; i++) this._free.push(this._create());
  };
  ObjectPool.prototype.clear = function () {
    this._free.length = 0;
  };
  ObjectPool.prototype.stats = function () {
    return {
      free: this._free.length,
      active: this._activeCount,
      created: this._createdCount
    };
  };

  /* ---------------- Quadtree（空間分割） ----------------
     存放帶有 x/y 的點物件，或帶 bounds 的矩形物件。
     insert(item) 以 item.x/item.y 或 item.bounds 中心定位；
     query(rect) 回傳範圍內物件，queryCircle 亦可。 */

  function Quadtree(bounds, capacity, maxDepth, depth) {
    this.bounds = bounds;
    this.capacity = capacity || 8;
    this.maxDepth = (maxDepth === undefined) ? 6 : maxDepth;
    this.depth = depth || 0;
    this.items = [];
    this.children = null; // [NW, NE, SW, SE]
  }
  Quadtree.prototype._itemPoint = function (item) {
    if (item.bounds) return item.bounds.center();
    return new Vec2(item.x || 0, item.y || 0);
  };
  Quadtree.prototype._subdivide = function () {
    var x = this.bounds.x, y = this.bounds.y;
    var hw = this.bounds.width / 2, hh = this.bounds.height / 2;
    var d = this.depth + 1;
    this.children = [
      new Quadtree(new Rect(x, y, hw, hh), this.capacity, this.maxDepth, d),
      new Quadtree(new Rect(x + hw, y, hw, hh), this.capacity, this.maxDepth, d),
      new Quadtree(new Rect(x, y + hh, hw, hh), this.capacity, this.maxDepth, d),
      new Quadtree(new Rect(x + hw, y + hh, hw, hh), this.capacity, this.maxDepth, d)
    ];
    var existing = this.items;
    this.items = [];
    for (var i = 0; i < existing.length; i++) {
      this._insertIntoChild(existing[i]);
    }
  };
  Quadtree.prototype._insertIntoChild = function (item) {
    var p = this._itemPoint(item);
    for (var i = 0; i < 4; i++) {
      if (this.children[i].bounds.containsPoint(p)) {
        return this.children[i].insert(item);
      }
    }
    // 落在子節點邊界外（浮點誤差）時留在本節點
    this.items.push(item);
    return true;
  };
  Quadtree.prototype.insert = function (item) {
    var p = this._itemPoint(item);
    if (!this.bounds.containsPoint(p)) return false;
    if (this.children) return this._insertIntoChild(item);
    this.items.push(item);
    if (this.items.length > this.capacity && this.depth < this.maxDepth) {
      this._subdivide();
    }
    return true;
  };
  Quadtree.prototype.query = function (rect, found) {
    found = found || [];
    if (!this.bounds.intersects(rect) &&
      !rect.containsRect(this.bounds)) {
      // intersects 用嚴格不等式；完全包覆或邊界相接也要查
      if (!this.bounds.intersection(rect) &&
        !rect.containsPoint(this.bounds.center())) return found;
    }
    var i;
    for (i = 0; i < this.items.length; i++) {
      if (rect.containsPoint(this._itemPoint(this.items[i]))) {
        found.push(this.items[i]);
      }
    }
    if (this.children) {
      for (i = 0; i < 4; i++) this.children[i].query(rect, found);
    }
    return found;
  };
  Quadtree.prototype.queryCircle = function (circle, found) {
    found = found || [];
    if (!circle.intersectsRect(this.bounds)) return found;
    var i;
    for (i = 0; i < this.items.length; i++) {
      if (circle.containsPoint(this._itemPoint(this.items[i]))) {
        found.push(this.items[i]);
      }
    }
    if (this.children) {
      for (i = 0; i < 4; i++) this.children[i].queryCircle(circle, found);
    }
    return found;
  };
  // 找最近的物件（以包圍盒距離剪枝的近似搜尋，結果精確）。
  Quadtree.prototype.nearest = function (point, maxDistance) {
    var limit = (maxDistance === undefined) ? Infinity : maxDistance;
    var best = null, bestSq = limit * limit;
    var stack = [this];
    while (stack.length) {
      var node = stack.pop();
      if (node.bounds.distanceToPoint(point) * node.bounds.distanceToPoint(point) > bestSq) {
        continue;
      }
      for (var i = 0; i < node.items.length; i++) {
        var p = node._itemPoint(node.items[i]);
        var d = Vec2.distanceSq(point, p);
        if (d < bestSq) { bestSq = d; best = node.items[i]; }
      }
      if (node.children) {
        for (var j = 0; j < 4; j++) stack.push(node.children[j]);
      }
    }
    return best;
  };
  Quadtree.prototype.remove = function (item) {
    var idx = this.items.indexOf(item);
    if (idx !== -1) {
      this.items.splice(idx, 1);
      return true;
    }
    if (this.children) {
      for (var i = 0; i < 4; i++) {
        if (this.children[i].remove(item)) return true;
      }
    }
    return false;
  };
  Quadtree.prototype.clear = function () {
    this.items = [];
    this.children = null;
  };
  Quadtree.prototype.count = function () {
    var total = this.items.length;
    if (this.children) {
      for (var i = 0; i < 4; i++) total += this.children[i].count();
    }
    return total;
  };
  Quadtree.prototype.all = function (found) {
    found = found || [];
    for (var i = 0; i < this.items.length; i++) found.push(this.items[i]);
    if (this.children) {
      for (var j = 0; j < 4; j++) this.children[j].all(found);
    }
    return found;
  };

  /* ---------------- 匯出 ---------------- */

  E.math = {
    // 常數
    PI: PI,
    TAU: TAU,
    DEG2RAD: DEG2RAD,
    RAD2DEG: RAD2DEG,
    EPSILON: EPSILON,

    // 純量
    clamp: clamp,
    clamp01: clamp01,
    lerp: lerp,
    lerpClamped: lerpClamped,
    inverseLerp: inverseLerp,
    remap: remap,
    remapClamped: remapClamped,
    smoothstep: smoothstep,
    smootherstep: smootherstep,
    step: step,
    sign: sign,
    fract: fract,
    pingPong: pingPong,
    repeat: repeat,
    wrapAngle: wrapAngle,
    wrapAnglePositive: wrapAnglePositive,
    angleDiff: angleDiff,
    angleLerp: angleLerp,
    degToRad: degToRad,
    radToDeg: radToDeg,
    deg: radToDeg,
    rad: degToRad,
    approxEqual: approxEqual,
    roundTo: roundTo,
    snap: snap,
    snapFloor: snapFloor,
    snapCeil: snapCeil,
    moveTowards: moveTowards,
    moveTowardsAngle: moveTowardsAngle,
    damp: damp,
    dampAngle: dampAngle,
    minMax: minMax,
    sum: sum,
    mean: mean,
    median: median,
    variance: variance,
    stdDev: stdDev,
    distance1D: distance1D,
    isPowerOfTwo: isPowerOfTwo,
    nextPowerOfTwo: nextPowerOfTwo,
    gcd: gcd,
    lcm: lcm,
    factorial: factorial,
    binomial: binomial,
    solveQuadratic: solveQuadratic,
    Spring: Spring,
    Spring2D: Spring2D,
    PID: PID,

    // 向量與矩陣
    Vec2: Vec2,
    Vec3: Vec3,
    Mat3: Mat3,
    Mat4: Mat4,

    // 幾何
    Rect: Rect,
    Circle: Circle,
    Segment: Segment,
    Polygon: Polygon,
    Ray: Ray,
    pointLineDistance: pointLineDistance,
    orientation: orientation,
    triangleArea: triangleArea,
    pointInTriangle: pointInTriangle,
    barycentric: barycentric,
    projectPolygon: projectPolygon,
    satCollide: satCollide,
    circlePolygonCollide: circlePolygonCollide,
    convexHull: convexHull,
    triangulate: triangulate,
    simplifyLine: simplifyLine,

    // 隨機
    Mulberry32: Mulberry32,
    SFC32: SFC32,
    Xoshiro128: Xoshiro128,
    PCG: PCG,
    createRNG: createRNG,
    RNG: createRNG,
    fnv1a: fnv1a,
    xmur3: xmur3,
    normalizeSeed: normalizeSeed,
    uuid: uuid,
    uuidFromRng: uuidFromRng,

    // 噪聲
    ValueNoise2D: ValueNoise2D,
    Perlin2D: Perlin2D,
    Perlin3D: Perlin3D,
    Simplex2D: Simplex2D,
    Worley2D: Worley2D,
    fbm2D: fbm2D,
    ridged2D: ridged2D,
    billow2D: billow2D,
    domainWarp2D: domainWarp2D,
    noise1D: noise1D,

    // 緩動
    easing: easing,
    cubicBezier: cubicBezier,
    getEasing: getEasing,

    // 曲線
    quadraticBezier: quadraticBezier,
    quadraticBezierTangent: quadraticBezierTangent,
    quadraticBezierLength: quadraticBezierLength,
    cubicBezierPoint: cubicBezierPoint,
    cubicBezierTangent: cubicBezierTangent,
    cubicBezierLength: cubicBezierLength,
    catmullRom: catmullRom,
    catmullRomTangent: catmullRomTangent,
    hermite: hermite,
    hermiteTangent: hermiteTangent,
    curveLength: curveLength,
    ArcLengthCurve: ArcLengthCurve,
    CatmullRomPath: CatmullRomPath,

    // 顏色
    makeColor: makeColor,
    parseHex: parseHex,
    colorToHex: colorToHex,
    colorToCss: colorToCss,
    rgbToHsl: rgbToHsl,
    hslToRgb: hslToRgb,
    rgbToHsv: rgbToHsv,
    hsvToRgb: hsvToRgb,
    lerpColor: lerpColor,
    lerpColorHsl: lerpColorHsl,
    lighten: lighten,
    darken: darken,
    saturate: saturate,
    rotateHue: rotateHue,
    grayscale: grayscale,
    luminance: luminance,
    contrastRatio: contrastRatio,
    readableTextColor: readableTextColor,
    paletteAnalogous: paletteAnalogous,
    paletteComplementary: paletteComplementary,
    paletteTriadic: paletteTriadic,
    paletteSplitComplementary: paletteSplitComplementary,
    paletteTetradic: paletteTetradic,
    paletteMonochrome: paletteMonochrome,
    generatePalette: generatePalette,
    Gradient: Gradient,
    NAMED_PALETTES: NAMED_PALETTES,
    getPalette: getPalette,
    paletteGradient: paletteGradient,
    samplePalette: samplePalette,

    // 雜項工具
    djb2: djb2,
    hashInt: hashInt,
    hash2D: hash2D,
    hashToFloat: hashToFloat,
    base64Encode: base64Encode,
    base64Decode: base64Decode,
    stringToBase64: stringToBase64,
    base64ToString: base64ToString,
    rleCompress: rleCompress,
    rleDecompress: rleDecompress,
    rleCompressString: rleCompressString,
    rleDecompressString: rleDecompressString,
    adler32: adler32,
    crc32: crc32,
    deepClone: deepClone,
    deepEqual: deepEqual,
    debounce: debounce,
    throttle: throttle,
    once: once,
    binarySearch: binarySearch,
    lowerBound: lowerBound,
    upperBound: upperBound,
    sortedInsert: sortedInsert,
    PriorityQueue: PriorityQueue,
    RingBuffer: RingBuffer,
    ObjectPool: ObjectPool,
    Quadtree: Quadtree
  };

  // 便利別名：引擎其他模組可直接用 KOS.engine.Vec2 等。
  E.Vec2 = Vec2;
  E.Vec3 = Vec3;
  E.Mat3 = Mat3;
  E.Mat4 = Mat4;
  E.Rect = Rect;
  E.Circle = Circle;
  E.RNG = createRNG;
  E.createRNG = createRNG;
  E.clamp = clamp;
  E.clamp01 = clamp01;
  E.lerp = lerp;
  E.easing = easing;
})();
