globalThis.KOS = globalThis.KOS || {};
(function () {
  'use strict';
  var KOS = globalThis.KOS;
  KOS.engine = KOS.engine || {};
  var E = KOS.engine;

  /* =====================================================================
   * WhiskyBoss Engine 核心（engine-core）
   * ECS 世界、場景圖、場景管理、固定步長遊戲迴圈、資產管理、
   * 排程器、存檔系統、關卡格式、除錯工具與通用基礎設施。
   * 設計原則：
   *  - 零外部相依；可在 Node vm 以 stub KOS 載入（headless 測試）。
   *  - 所有 DOM / canvas / requestAnimationFrame 存取都經 typeof 守衛。
   *  - KOS.engine.math 若存在則優先使用其 clamp/lerp，否則用本地後備。
   * ===================================================================== */

  E.VERSION = '1.0.0';
  E.CORE_VERSION = 1;

  /* ---------------- 基礎型別與數值工具 ---------------- */

  function isFn(v) { return typeof v === 'function'; }
  function isObj(v) { return v !== null && typeof v === 'object' && !Array.isArray(v); }
  function isArr(v) { return Array.isArray(v); }
  function isNum(v) { return typeof v === 'number' && isFinite(v); }
  function hasOwn(o, k) { return Object.prototype.hasOwnProperty.call(o, k); }

  function mathLib() {
    return (E.math && isFn(E.math.clamp)) ? E.math : null;
  }

  function clamp(v, lo, hi) {
    var m = mathLib();
    if (m) return m.clamp(v, lo, hi);
    if (v < lo) return lo;
    if (v > hi) return hi;
    return v;
  }

  function lerp(a, b, t) {
    var m = (E.math && isFn(E.math.lerp)) ? E.math : null;
    if (m) return m.lerp(a, b, t);
    return a + (b - a) * t;
  }

  function invLerp(a, b, v) {
    if (a === b) return 0;
    return (v - a) / (b - a);
  }

  function remap(v, inLo, inHi, outLo, outHi) {
    return lerp(outLo, outHi, invLerp(inLo, inHi, v));
  }

  function deg2rad(d) { return d * Math.PI / 180; }
  function rad2deg(r) { return r * 180 / Math.PI; }

  function wrapAngle(a) {
    while (a > Math.PI) a -= Math.PI * 2;
    while (a <= -Math.PI) a += Math.PI * 2;
    return a;
  }

  function angleLerp(a, b, t) {
    return a + wrapAngle(b - a) * t;
  }

  function moveTowards(current, target, maxDelta) {
    var d = target - current;
    if (Math.abs(d) <= maxDelta) return target;
    return current + (d > 0 ? maxDelta : -maxDelta);
  }

  function damp(current, target, lambda, dt) {
    return lerp(current, target, 1 - Math.exp(-lambda * dt));
  }

  function sign(v) { return v > 0 ? 1 : (v < 0 ? -1 : 0); }

  function approx(a, b, eps) {
    return Math.abs(a - b) <= (eps === undefined ? 1e-6 : eps);
  }

  var uidCounter = 0;
  function uid(prefix) {
    uidCounter += 1;
    return (prefix || 'id') + '-' + uidCounter.toString(36) + '-' +
      Math.floor(Math.random() * 0xffffffff).toString(36);
  }

  function nowMs() {
    if (typeof performance !== 'undefined' && performance && isFn(performance.now)) {
      return performance.now();
    }
    return Date.now();
  }

  function deepClone(value) {
    if (value === null || typeof value !== 'object') return value;
    if (value instanceof Date) return new Date(value.getTime());
    if (isArr(value)) {
      var arr = new Array(value.length);
      for (var i = 0; i < value.length; i++) arr[i] = deepClone(value[i]);
      return arr;
    }
    var out = {};
    for (var k in value) {
      if (hasOwn(value, k)) out[k] = deepClone(value[k]);
    }
    return out;
  }

  /* 深合併：回傳新物件，不修改輸入；陣列與非純物件直接以來源覆蓋。 */
  function deepMerge(base, override) {
    if (!isObj(base)) return deepClone(override);
    var out = deepClone(base);
    if (!isObj(override)) return out;
    for (var k in override) {
      if (!hasOwn(override, k)) continue;
      var v = override[k];
      if (v === undefined) continue;
      if (isObj(v) && isObj(out[k])) out[k] = deepMerge(out[k], v);
      else out[k] = deepClone(v);
    }
    return out;
  }

  function getPath(obj, path, fallback) {
    if (!obj || !path) return fallback;
    var parts = String(path).split('.');
    var cur = obj;
    for (var i = 0; i < parts.length; i++) {
      if (cur === null || typeof cur !== 'object' || !hasOwn(cur, parts[i])) {
        return fallback;
      }
      cur = cur[parts[i]];
    }
    return cur === undefined ? fallback : cur;
  }

  function setPath(obj, path, value) {
    var parts = String(path).split('.');
    var cur = obj;
    for (var i = 0; i < parts.length - 1; i++) {
      if (!isObj(cur[parts[i]])) cur[parts[i]] = {};
      cur = cur[parts[i]];
    }
    cur[parts[parts.length - 1]] = value;
    return obj;
  }

  /* FNV-1a 32 位元雜湊（存檔校驗與佔位圖顏色種子共用）。 */
  function fnv1a(str) {
    var hash = 0x811c9dc5;
    var s = String(str);
    for (var i = 0; i < s.length; i++) {
      hash ^= s.charCodeAt(i) & 0xff;
      hash = (hash * 0x01000193) >>> 0;
      var hi = (s.charCodeAt(i) >> 8) & 0xff;
      if (hi) {
        hash ^= hi;
        hash = (hash * 0x01000193) >>> 0;
      }
    }
    return ('0000000' + hash.toString(16)).slice(-8);
  }

  var crcTable = null;
  function crc32(str) {
    if (!crcTable) {
      crcTable = [];
      for (var n = 0; n < 256; n++) {
        var c = n;
        for (var k = 0; k < 8; k++) {
          c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
        }
        crcTable[n] = c >>> 0;
      }
    }
    var s = String(str);
    var crc = 0xffffffff;
    for (var i = 0; i < s.length; i++) {
      var code = s.charCodeAt(i);
      crc = crcTable[(crc ^ code) & 0xff] ^ (crc >>> 8);
      crc = crcTable[(crc ^ (code >> 8)) & 0xff] ^ (crc >>> 8);
    }
    return ('0000000' + ((crc ^ 0xffffffff) >>> 0).toString(16)).slice(-8);
  }

  function checksum(str) {
    return fnv1a(str) + '-' + crc32(str);
  }

  function formatBytes(n) {
    if (!isNum(n)) return '未知';
    if (n < 1024) return n + ' B';
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
    return (n / (1024 * 1024)).toFixed(2) + ' MB';
  }

  function formatDuration(sec) {
    if (!isNum(sec) || sec < 0) return '0 秒';
    if (sec < 60) return sec.toFixed(sec < 10 ? 1 : 0) + ' 秒';
    var m = Math.floor(sec / 60);
    var s = Math.floor(sec % 60);
    if (m < 60) return m + ' 分 ' + s + ' 秒';
    var h = Math.floor(m / 60);
    return h + ' 小時 ' + (m % 60) + ' 分';
  }

  E.util = {
    isFn: isFn, isObj: isObj, isArr: isArr, isNum: isNum,
    clamp: clamp, lerp: lerp, invLerp: invLerp, remap: remap,
    deg2rad: deg2rad, rad2deg: rad2deg, wrapAngle: wrapAngle,
    angleLerp: angleLerp, moveTowards: moveTowards, damp: damp,
    sign: sign, approx: approx, uid: uid, nowMs: nowMs,
    deepClone: deepClone, deepMerge: deepMerge,
    getPath: getPath, setPath: setPath,
    fnv1a: fnv1a, crc32: crc32, checksum: checksum,
    formatBytes: formatBytes, formatDuration: formatDuration
  };

  /* ---------------- 緩動函式（排程器 tween 使用） ---------------- */

  var Easing = {
    linear: function (t) { return t; },
    easeInQuad: function (t) { return t * t; },
    easeOutQuad: function (t) { return t * (2 - t); },
    easeInOutQuad: function (t) {
      return t < 0.5 ? 2 * t * t : -1 + (4 - 2 * t) * t;
    },
    easeInCubic: function (t) { return t * t * t; },
    easeOutCubic: function (t) { var u = t - 1; return u * u * u + 1; },
    easeInOutCubic: function (t) {
      return t < 0.5 ? 4 * t * t * t : (t - 1) * (2 * t - 2) * (2 * t - 2) + 1;
    },
    easeInQuart: function (t) { return t * t * t * t; },
    easeOutQuart: function (t) { var u = t - 1; return 1 - u * u * u * u; },
    easeInOutQuart: function (t) {
      if (t < 0.5) return 8 * t * t * t * t;
      var u = t - 1;
      return 1 - 8 * u * u * u * u;
    },
    easeInSine: function (t) { return 1 - Math.cos(t * Math.PI / 2); },
    easeOutSine: function (t) { return Math.sin(t * Math.PI / 2); },
    easeInOutSine: function (t) { return -(Math.cos(Math.PI * t) - 1) / 2; },
    easeInExpo: function (t) { return t === 0 ? 0 : Math.pow(2, 10 * t - 10); },
    easeOutExpo: function (t) { return t === 1 ? 1 : 1 - Math.pow(2, -10 * t); },
    easeInBack: function (t) {
      var c = 1.70158;
      return (c + 1) * t * t * t - c * t * t;
    },
    easeOutBack: function (t) {
      var c = 1.70158;
      var u = t - 1;
      return 1 + (c + 1) * u * u * u + c * u * u;
    },
    easeInOutBack: function (t) {
      var c = 1.70158 * 1.525;
      if (t < 0.5) return (Math.pow(2 * t, 2) * ((c + 1) * 2 * t - c)) / 2;
      return (Math.pow(2 * t - 2, 2) * ((c + 1) * (t * 2 - 2) + c) + 2) / 2;
    },
    easeOutBounce: function (t) {
      var n1 = 7.5625, d1 = 2.75;
      if (t < 1 / d1) return n1 * t * t;
      if (t < 2 / d1) { t -= 1.5 / d1; return n1 * t * t + 0.75; }
      if (t < 2.5 / d1) { t -= 2.25 / d1; return n1 * t * t + 0.9375; }
      t -= 2.625 / d1;
      return n1 * t * t + 0.984375;
    },
    easeInBounce: function (t) { return 1 - Easing.easeOutBounce(1 - t); },
    easeOutElastic: function (t) {
      if (t === 0 || t === 1) return t;
      var c = (2 * Math.PI) / 3;
      return Math.pow(2, -10 * t) * Math.sin((t * 10 - 0.75) * c) + 1;
    },
    easeInElastic: function (t) {
      if (t === 0 || t === 1) return t;
      var c = (2 * Math.PI) / 3;
      return -Math.pow(2, 10 * t - 10) * Math.sin((t * 10 - 10.75) * c);
    },
    smoothStep: function (t) { return t * t * (3 - 2 * t); },
    smootherStep: function (t) { return t * t * t * (t * (t * 6 - 15) + 10); }
  };
  E.easing = Easing;

  function resolveEasing(easing) {
    if (isFn(easing)) return easing;
    if (typeof easing === 'string' && Easing[easing]) return Easing[easing];
    return Easing.linear;
  }

  /* ---------------- 2D 仿射矩陣 ----------------
   * 表示法 {a,b,c,d,e,f}，對應 canvas setTransform(a,b,c,d,e,f)：
   *   x' = a*x + c*y + e
   *   y' = b*x + d*y + f
   * ------------------------------------------------- */

  var Matrix = {
    identity: function () { return { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }; },
    translation: function (x, y) { return { a: 1, b: 0, c: 0, d: 1, e: x, f: y }; },
    rotation: function (rad) {
      var cos = Math.cos(rad), sin = Math.sin(rad);
      return { a: cos, b: sin, c: -sin, d: cos, e: 0, f: 0 };
    },
    scaling: function (sx, sy) {
      return { a: sx, b: 0, c: 0, d: sy === undefined ? sx : sy, e: 0, f: 0 };
    },
    compose: function (x, y, rotation, scaleX, scaleY) {
      var cos = Math.cos(rotation), sin = Math.sin(rotation);
      return {
        a: cos * scaleX, b: sin * scaleX,
        c: -sin * scaleY, d: cos * scaleY,
        e: x, f: y
      };
    },
    /* 回傳 m1 * m2（先套用 m2，再套用 m1）。 */
    multiply: function (m1, m2) {
      return {
        a: m1.a * m2.a + m1.c * m2.b,
        b: m1.b * m2.a + m1.d * m2.b,
        c: m1.a * m2.c + m1.c * m2.d,
        d: m1.b * m2.c + m1.d * m2.d,
        e: m1.a * m2.e + m1.c * m2.f + m1.e,
        f: m1.b * m2.e + m1.d * m2.f + m1.f
      };
    },
    invert: function (m) {
      var det = m.a * m.d - m.b * m.c;
      if (Math.abs(det) < 1e-12) return null;
      var inv = 1 / det;
      return {
        a: m.d * inv,
        b: -m.b * inv,
        c: -m.c * inv,
        d: m.a * inv,
        e: (m.c * m.f - m.d * m.e) * inv,
        f: (m.b * m.e - m.a * m.f) * inv
      };
    },
    apply: function (m, x, y) {
      return { x: m.a * x + m.c * y + m.e, y: m.b * x + m.d * y + m.f };
    },
    applyVector: function (m, x, y) {
      return { x: m.a * x + m.c * y, y: m.b * x + m.d * y };
    },
    determinant: function (m) { return m.a * m.d - m.b * m.c; },
    /* 分解出平移 / 旋轉 / 縮放（假設無切變，場景圖矩陣皆如此）。 */
    decompose: function (m) {
      var scaleX = Math.sqrt(m.a * m.a + m.b * m.b);
      var scaleY = Math.sqrt(m.c * m.c + m.d * m.d);
      if (Matrix.determinant(m) < 0) scaleY = -scaleY;
      return {
        x: m.e, y: m.f,
        rotation: Math.atan2(m.b, m.a),
        scaleX: scaleX, scaleY: scaleY
      };
    },
    clone: function (m) {
      return { a: m.a, b: m.b, c: m.c, d: m.d, e: m.e, f: m.f };
    },
    equals: function (m1, m2, eps) {
      var e = eps === undefined ? 1e-9 : eps;
      return Math.abs(m1.a - m2.a) <= e && Math.abs(m1.b - m2.b) <= e &&
        Math.abs(m1.c - m2.c) <= e && Math.abs(m1.d - m2.d) <= e &&
        Math.abs(m1.e - m2.e) <= e && Math.abs(m1.f - m2.f) <= e;
    }
  };
  E.Matrix = Matrix;

  /* ---------------- EventEmitter ----------------
   * 支援：
   *  - on / once / off / emit，emit 回傳實際送達的監聽器數量
   *  - 萬用字元 '*'：收到 (eventName, ...args)
   *  - 命名空間萬用 'entity:*'：比對 'entity:created' 等，收到 (eventName, ...args)
   *  - priority（數字大者先執行）、context（this 綁定）
   *  - 監聽器拋錯不中斷其他監聽器（錯誤收集至 emitter.errors）
   * ------------------------------------------------ */

  function EventEmitter(opts) {
    opts = opts || {};
    this._listeners = {};      /* event -> [{fn, once, priority, context, seq}] */
    this._seq = 0;
    this.maxListeners = opts.maxListeners || 0;  /* 0 = 不限制 */
    this.wildcard = opts.wildcard !== false;
    this.errors = [];
    this._onError = isFn(opts.onError) ? opts.onError : null;
  }

  EventEmitter.prototype.on = function (event, fn, opts) {
    if (!isFn(fn)) throw new TypeError('事件監聽器必須是函式');
    opts = opts || {};
    var list = this._listeners[event];
    if (!list) list = this._listeners[event] = [];
    var entry = {
      fn: fn,
      once: !!opts.once,
      priority: isNum(opts.priority) ? opts.priority : 0,
      context: opts.context || null,
      seq: this._seq++
    };
    list.push(entry);
    list.sort(function (p, q) {
      if (q.priority !== p.priority) return q.priority - p.priority;
      return p.seq - q.seq;
    });
    if (this.maxListeners > 0 && list.length > this.maxListeners &&
        typeof console !== 'undefined' && console.warn) {
      console.warn('[engine] 事件 "' + event + '" 監聽器數量超過上限 ' +
        this.maxListeners + '，可能有洩漏');
    }
    var self = this;
    return function unsubscribe() { self.off(event, fn); };
  };

  EventEmitter.prototype.once = function (event, fn, opts) {
    opts = opts || {};
    opts.once = true;
    return this.on(event, fn, opts);
  };

  /* off() 清空全部；off(event) 清空該事件；off(event, fn) 移除指定監聽器。 */
  EventEmitter.prototype.off = function (event, fn) {
    if (event === undefined) {
      this._listeners = {};
      return this;
    }
    var list = this._listeners[event];
    if (!list) return this;
    if (!fn) {
      delete this._listeners[event];
      return this;
    }
    for (var i = list.length - 1; i >= 0; i--) {
      if (list[i].fn === fn) list.splice(i, 1);
    }
    if (list.length === 0) delete this._listeners[event];
    return this;
  };

  EventEmitter.prototype._deliver = function (entry, args, event) {
    try {
      entry.fn.apply(entry.context, args);
      return true;
    } catch (err) {
      this.errors.push({ event: event, error: err, at: Date.now() });
      if (this.errors.length > 50) this.errors.shift();
      if (this._onError) {
        try { this._onError(err, event); } catch (ignored) { /* 忽略 */ }
      } else if (typeof console !== 'undefined' && console.error) {
        console.error('[engine] 事件監聽器錯誤 (' + event + '):', err);
      }
      return false;
    }
  };

  EventEmitter.prototype.emit = function (event) {
    var args = Array.prototype.slice.call(arguments, 1);
    var delivered = 0;
    var exact = this._listeners[event] ? this._listeners[event].slice() : [];
    var i, entry;
    for (i = 0; i < exact.length; i++) {
      entry = exact[i];
      if (entry.once) this.off(event, entry.fn);
      if (this._deliver(entry, args, event)) delivered++;
    }
    if (this.wildcard && event !== '*') {
      var wildArgs = [event].concat(args);
      var star = this._listeners['*'] ? this._listeners['*'].slice() : [];
      for (i = 0; i < star.length; i++) {
        entry = star[i];
        if (entry.once) this.off('*', entry.fn);
        if (this._deliver(entry, wildArgs, event)) delivered++;
      }
      var colon = event.indexOf(':');
      if (colon > 0) {
        var nsEvent = event.slice(0, colon) + ':*';
        var ns = this._listeners[nsEvent] ? this._listeners[nsEvent].slice() : [];
        for (i = 0; i < ns.length; i++) {
          entry = ns[i];
          if (entry.once) this.off(nsEvent, entry.fn);
          if (this._deliver(entry, wildArgs, event)) delivered++;
        }
      }
    }
    return delivered;
  };

  EventEmitter.prototype.listenerCount = function (event) {
    if (event === undefined) {
      var total = 0;
      for (var k in this._listeners) {
        if (hasOwn(this._listeners, k)) total += this._listeners[k].length;
      }
      return total;
    }
    var list = this._listeners[event];
    return list ? list.length : 0;
  };

  EventEmitter.prototype.eventNames = function () {
    return Object.keys(this._listeners);
  };

  EventEmitter.prototype.hasListeners = function (event) {
    return this.listenerCount(event) > 0;
  };

  EventEmitter.prototype.clear = function () {
    this._listeners = {};
    return this;
  };

  /* 等待事件發生（Promise）；timeoutMs > 0 時逾時 reject。 */
  EventEmitter.prototype.waitFor = function (event, timeoutMs) {
    var self = this;
    return new Promise(function (resolve, reject) {
      var timer = null;
      var off = self.once(event, function () {
        if (timer !== null && typeof clearTimeout !== 'undefined') clearTimeout(timer);
        resolve(Array.prototype.slice.call(arguments));
      });
      if (timeoutMs > 0 && typeof setTimeout !== 'undefined') {
        timer = setTimeout(function () {
          off();
          reject(new Error('等待事件 "' + event + '" 逾時'));
        }, timeoutMs);
      }
    });
  };

  /* 將本 emitter 的所有事件轉發到另一個 emitter（可加前綴）。回傳取消函式。 */
  EventEmitter.prototype.pipe = function (target, prefix) {
    var self = this;
    var handler = function (event) {
      var args = Array.prototype.slice.call(arguments, 1);
      target.emit.apply(target, [(prefix || '') + event].concat(args));
    };
    this.on('*', handler);
    return function unpipe() { self.off('*', handler); };
  };

  E.EventEmitter = EventEmitter;

  /* ---------------- Signal（型別化單一事件） ---------------- */

  function Signal(name) {
    this.name = name || 'signal';
    this._slots = [];
    this._seq = 0;
    this.errors = [];
  }

  Signal.prototype.connect = function (fn, opts) {
    if (!isFn(fn)) throw new TypeError('Signal 接收者必須是函式');
    opts = opts || {};
    var slot = {
      fn: fn,
      once: !!opts.once,
      priority: isNum(opts.priority) ? opts.priority : 0,
      context: opts.context || null,
      seq: this._seq++
    };
    this._slots.push(slot);
    this._slots.sort(function (p, q) {
      if (q.priority !== p.priority) return q.priority - p.priority;
      return p.seq - q.seq;
    });
    var self = this;
    return function disconnect() { self.disconnect(fn); };
  };

  Signal.prototype.connectOnce = function (fn, opts) {
    opts = opts || {};
    opts.once = true;
    return this.connect(fn, opts);
  };

  Signal.prototype.disconnect = function (fn) {
    for (var i = this._slots.length - 1; i >= 0; i--) {
      if (this._slots[i].fn === fn) this._slots.splice(i, 1);
    }
    return this;
  };

  Signal.prototype.disconnectAll = function () {
    this._slots = [];
    return this;
  };

  Signal.prototype.emit = function () {
    var args = Array.prototype.slice.call(arguments);
    var snapshot = this._slots.slice();
    var delivered = 0;
    for (var i = 0; i < snapshot.length; i++) {
      var slot = snapshot[i];
      if (slot.once) this.disconnect(slot.fn);
      try {
        slot.fn.apply(slot.context, args);
        delivered++;
      } catch (err) {
        this.errors.push({ error: err, at: Date.now() });
        if (typeof console !== 'undefined' && console.error) {
          console.error('[engine] Signal "' + this.name + '" 接收者錯誤:', err);
        }
      }
    }
    return delivered;
  };

  Object.defineProperty(Signal.prototype, 'count', {
    get: function () { return this._slots.length; }
  });

  Signal.prototype.has = function (fn) {
    for (var i = 0; i < this._slots.length; i++) {
      if (this._slots[i].fn === fn) return true;
    }
    return false;
  };

  E.Signal = Signal;

  /* ---------------- 物件池 Pool ----------------
   * factory(...args) 建立新物件；reset(obj) 歸還時重置。
   * acquire 傳入參數會轉給 factory（僅新建時）或 opts.init(obj, ...args)。
   * ------------------------------------------------ */

  function Pool(factory, opts) {
    if (!isFn(factory)) throw new TypeError('Pool 需要 factory 函式');
    opts = opts || {};
    this._factory = factory;
    this._reset = isFn(opts.reset) ? opts.reset : null;
    this._init = isFn(opts.init) ? opts.init : null;
    this.maxSize = isNum(opts.maxSize) ? opts.maxSize : 1024;
    this._free = [];
    this._active = [];
    this.stats = { created: 0, acquired: 0, released: 0, discarded: 0 };
    var prewarm = isNum(opts.prewarm) ? opts.prewarm : 0;
    for (var i = 0; i < prewarm; i++) {
      this._free.push(this._create([]));
    }
  }

  Pool.prototype._create = function (args) {
    this.stats.created++;
    return this._factory.apply(null, args);
  };

  Pool.prototype.acquire = function () {
    var args = Array.prototype.slice.call(arguments);
    var obj;
    if (this._free.length > 0) {
      obj = this._free.pop();
      if (this._init) this._init.apply(null, [obj].concat(args));
    } else {
      obj = this._create(args);
    }
    this._active.push(obj);
    this.stats.acquired++;
    return obj;
  };

  Pool.prototype.release = function (obj) {
    var idx = this._active.indexOf(obj);
    if (idx === -1) return false;
    this._active.splice(idx, 1);
    this.stats.released++;
    if (this._reset) {
      try { this._reset(obj); } catch (err) { /* 重置失敗直接丟棄 */ this.stats.discarded++; return true; }
    }
    if (this._free.length < this.maxSize) this._free.push(obj);
    else this.stats.discarded++;
    return true;
  };

  Pool.prototype.releaseAll = function () {
    var snapshot = this._active.slice();
    for (var i = 0; i < snapshot.length; i++) this.release(snapshot[i]);
    return snapshot.length;
  };

  Pool.prototype.drain = function () {
    var n = this._free.length;
    this._free = [];
    return n;
  };

  Pool.prototype.forEachActive = function (fn) {
    var snapshot = this._active.slice();
    for (var i = 0; i < snapshot.length; i++) fn(snapshot[i], i);
  };

  Object.defineProperty(Pool.prototype, 'activeCount', {
    get: function () { return this._active.length; }
  });
  Object.defineProperty(Pool.prototype, 'freeCount', {
    get: function () { return this._free.length; }
  });

  Pool.prototype.summary = function () {
    return {
      active: this._active.length,
      free: this._free.length,
      created: this.stats.created,
      acquired: this.stats.acquired,
      released: this.stats.released,
      discarded: this.stats.discarded,
      reuseRate: this.stats.acquired > 0
        ? (this.stats.acquired - this.stats.created) / this.stats.acquired
        : 0
    };
  };

  E.Pool = Pool;

  /* ---------------- Config（預設值合併與點路徑存取） ---------------- */

  function Config(defaults, overrides) {
    this._defaults = deepClone(defaults || {});
    this._values = deepMerge(this._defaults, overrides || {});
    this.events = new EventEmitter();
  }

  Config.prototype.get = function (path, fallback) {
    if (path === undefined) return deepClone(this._values);
    return getPath(this._values, path, fallback);
  };

  Config.prototype.set = function (path, value) {
    var old = getPath(this._values, path, undefined);
    setPath(this._values, path, deepClone(value));
    this.events.emit('change', path, value, old);
    this.events.emit('change:' + path, value, old);
    return this;
  };

  Config.prototype.has = function (path) {
    return getPath(this._values, path, undefined) !== undefined;
  };

  Config.prototype.merge = function (obj) {
    this._values = deepMerge(this._values, obj || {});
    this.events.emit('merge', obj);
    return this;
  };

  Config.prototype.reset = function (path) {
    if (path === undefined) {
      this._values = deepClone(this._defaults);
    } else {
      var def = getPath(this._defaults, path, undefined);
      if (def === undefined) {
        var parts = String(path).split('.');
        var cur = this._values;
        for (var i = 0; i < parts.length - 1 && cur; i++) cur = cur[parts[i]];
        if (cur) delete cur[parts[parts.length - 1]];
      } else {
        setPath(this._values, path, deepClone(def));
      }
    }
    this.events.emit('reset', path);
    return this;
  };

  Config.prototype.toObject = function () { return deepClone(this._values); };
  Config.prototype.defaults = function () { return deepClone(this._defaults); };

  Config.prototype.diff = function () {
    var out = {};
    var self = this;
    (function walk(cur, def, prefix) {
      for (var k in cur) {
        if (!hasOwn(cur, k)) continue;
        var path = prefix ? prefix + '.' + k : k;
        if (isObj(cur[k]) && isObj(def ? def[k] : null)) {
          walk(cur[k], def[k], path);
        } else if (JSON.stringify(cur[k]) !== JSON.stringify(def ? def[k] : undefined)) {
          setPath(out, path, deepClone(cur[k]));
        }
      }
    })(this._values, this._defaults, '');
    return out;
  };

  /* 靜態合併工具：Config.merge(defaults, a, b, ...) 後者覆蓋前者。 */
  Config.merge = function () {
    var out = {};
    for (var i = 0; i < arguments.length; i++) {
      out = deepMerge(out, arguments[i] || {});
    }
    return out;
  };

  E.Config = Config;
  E.mergeConfig = Config.merge;

  /* 引擎全域預設設定（各子系統可讀取覆寫）。 */
  E.config = new Config({
    fixedDt: 1 / 60,
    maxFrameTime: 0.25,
    maxStepsPerFrame: 5,
    clearColor: '#10141c',
    debugOverlay: false,
    savePrefix: 'engine-save:',
    assetBasePath: '',
    logCapacity: 300
  });

  /* ---------------- 亂數 Random（可播種、決定性） ----------------
   * mulberry32 演算法；相同種子產生相同序列，方便重播與測試。
   * ------------------------------------------------------------ */

  function Random(seed) {
    this._state = (isNum(seed) ? Math.floor(seed) : Math.floor(Math.random() * 0xffffffff)) >>> 0;
    if (this._state === 0) this._state = 0x9e3779b9;
    this.seed = this._state;
  }

  Random.prototype.next = function () {
    this._state = (this._state + 0x6d2b79f5) >>> 0;
    var t = this._state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  Random.prototype.range = function (min, max) {
    return min + this.next() * (max - min);
  };

  /* 含上下界的整數。 */
  Random.prototype.int = function (min, max) {
    return Math.floor(this.range(min, max + 1));
  };

  Random.prototype.bool = function (probability) {
    return this.next() < (probability === undefined ? 0.5 : probability);
  };

  Random.prototype.sign = function () { return this.next() < 0.5 ? -1 : 1; };

  Random.prototype.pick = function (arr) {
    if (!arr || arr.length === 0) return undefined;
    return arr[Math.floor(this.next() * arr.length)];
  };

  Random.prototype.shuffle = function (arr) {
    var out = arr.slice();
    for (var i = out.length - 1; i > 0; i--) {
      var j = Math.floor(this.next() * (i + 1));
      var tmp = out[i]; out[i] = out[j]; out[j] = tmp;
    }
    return out;
  };

  Random.prototype.sample = function (arr, count) {
    return this.shuffle(arr).slice(0, Math.min(count, arr.length));
  };

  /* items: 陣列；weights: 對應權重陣列（或 items 為 {value, weight} 物件陣列）。 */
  Random.prototype.weighted = function (items, weights) {
    if (!items || items.length === 0) return undefined;
    var total = 0;
    var i, w;
    var ws = [];
    for (i = 0; i < items.length; i++) {
      if (weights) w = weights[i];
      else if (isObj(items[i]) && isNum(items[i].weight)) w = items[i].weight;
      else w = 1;
      ws.push(Math.max(0, w));
      total += ws[i];
    }
    if (total <= 0) return this.pick(items);
    var roll = this.next() * total;
    for (i = 0; i < items.length; i++) {
      roll -= ws[i];
      if (roll <= 0) {
        return (!weights && isObj(items[i]) && hasOwn(items[i], 'value'))
          ? items[i].value : items[i];
      }
    }
    var last = items[items.length - 1];
    return (!weights && isObj(last) && hasOwn(last, 'value')) ? last.value : last;
  };

  /* Box-Muller 常態分佈（近似）。 */
  Random.prototype.gaussian = function (mean, stddev) {
    var u = 0, v = 0;
    while (u === 0) u = this.next();
    while (v === 0) v = this.next();
    var z = Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
    return (mean || 0) + z * (stddev === undefined ? 1 : stddev);
  };

  Random.prototype.pointInCircle = function (radius) {
    var angle = this.next() * Math.PI * 2;
    var r = radius * Math.sqrt(this.next());
    return { x: Math.cos(angle) * r, y: Math.sin(angle) * r };
  };

  Random.prototype.reseed = function (seed) {
    this._state = (Math.floor(seed) >>> 0) || 0x9e3779b9;
    this.seed = this._state;
    return this;
  };

  Random.prototype.getState = function () { return this._state; };
  Random.prototype.setState = function (state) {
    this._state = (Math.floor(state) >>> 0) || 0x9e3779b9;
    return this;
  };

  Random.prototype.fork = function () {
    return new Random(Math.floor(this.next() * 0xffffffff));
  };

  E.Random = Random;
  E.random = new Random();

  /* ---------------- 空間雜湊 SpatialHash ----------------
   * 以格子分桶加速鄰近查詢；id 可為數字或字串，附帶任意 data。
   * ------------------------------------------------------- */

  function SpatialHash(cellSize) {
    this.cellSize = isNum(cellSize) && cellSize > 0 ? cellSize : 64;
    this._cells = {};    /* "cx,cy" -> [id,...] */
    this._entries = {};  /* id -> {x, y, radius, data, cellKey} */
    this.count = 0;
  }

  SpatialHash.prototype._cellKey = function (x, y) {
    return Math.floor(x / this.cellSize) + ',' + Math.floor(y / this.cellSize);
  };

  SpatialHash.prototype.insert = function (id, x, y, data, radius) {
    if (this._entries[id]) this.remove(id);
    var key = this._cellKey(x, y);
    if (!this._cells[key]) this._cells[key] = [];
    this._cells[key].push(id);
    this._entries[id] = {
      x: x, y: y, data: data,
      radius: isNum(radius) ? radius : 0,
      cellKey: key
    };
    this.count++;
    return this;
  };

  SpatialHash.prototype.remove = function (id) {
    var entry = this._entries[id];
    if (!entry) return false;
    var bucket = this._cells[entry.cellKey];
    if (bucket) {
      var idx = bucket.indexOf(id);
      if (idx !== -1) bucket.splice(idx, 1);
      if (bucket.length === 0) delete this._cells[entry.cellKey];
    }
    delete this._entries[id];
    this.count--;
    return true;
  };

  SpatialHash.prototype.move = function (id, x, y) {
    var entry = this._entries[id];
    if (!entry) return false;
    var key = this._cellKey(x, y);
    if (key !== entry.cellKey) {
      var old = this._cells[entry.cellKey];
      if (old) {
        var idx = old.indexOf(id);
        if (idx !== -1) old.splice(idx, 1);
        if (old.length === 0) delete this._cells[entry.cellKey];
      }
      if (!this._cells[key]) this._cells[key] = [];
      this._cells[key].push(id);
      entry.cellKey = key;
    }
    entry.x = x;
    entry.y = y;
    return true;
  };

  SpatialHash.prototype.get = function (id) { return this._entries[id] || null; };
  SpatialHash.prototype.has = function (id) { return !!this._entries[id]; };

  SpatialHash.prototype.clear = function () {
    this._cells = {};
    this._entries = {};
    this.count = 0;
    return this;
  };

  /* 回傳矩形範圍內的 [{id, x, y, data, distance}]（distance 為到矩形中心距離）。 */
  SpatialHash.prototype.queryRect = function (x, y, width, height) {
    var cs = this.cellSize;
    var cx0 = Math.floor(x / cs), cx1 = Math.floor((x + width) / cs);
    var cy0 = Math.floor(y / cs), cy1 = Math.floor((y + height) / cs);
    var centerX = x + width / 2, centerY = y + height / 2;
    var out = [];
    for (var cx = cx0; cx <= cx1; cx++) {
      for (var cy = cy0; cy <= cy1; cy++) {
        var bucket = this._cells[cx + ',' + cy];
        if (!bucket) continue;
        for (var i = 0; i < bucket.length; i++) {
          var id = bucket[i];
          var e = this._entries[id];
          if (e.x >= x && e.x <= x + width && e.y >= y && e.y <= y + height) {
            var dx = e.x - centerX, dy = e.y - centerY;
            out.push({
              id: id, x: e.x, y: e.y, data: e.data,
              distance: Math.sqrt(dx * dx + dy * dy)
            });
          }
        }
      }
    }
    return out;
  };

  SpatialHash.prototype.queryCircle = function (x, y, radius) {
    var found = this.queryRect(x - radius, y - radius, radius * 2, radius * 2);
    var out = [];
    for (var i = 0; i < found.length; i++) {
      var dx = found[i].x - x, dy = found[i].y - y;
      var dist = Math.sqrt(dx * dx + dy * dy);
      if (dist <= radius) {
        found[i].distance = dist;
        out.push(found[i]);
      }
    }
    out.sort(function (p, q) { return p.distance - q.distance; });
    return out;
  };

  SpatialHash.prototype.nearest = function (x, y, maxRadius) {
    var found = this.queryCircle(x, y, isNum(maxRadius) ? maxRadius : this.cellSize * 4);
    return found.length > 0 ? found[0] : null;
  };

  SpatialHash.prototype.stats = function () {
    var cells = Object.keys(this._cells).length;
    var maxBucket = 0;
    for (var k in this._cells) {
      if (hasOwn(this._cells, k)) {
        maxBucket = Math.max(maxBucket, this._cells[k].length);
      }
    }
    return {
      count: this.count,
      cells: cells,
      cellSize: this.cellSize,
      avgPerCell: cells > 0 ? this.count / cells : 0,
      maxPerCell: maxBucket
    };
  };

  E.SpatialHash = SpatialHash;

  /* ---------------- 元件型別註冊表 ----------------
   * defineComponent(name, defaults, opts)
   *  - defaults：物件（深複製）或函式（每次呼叫產生新預設）
   *  - opts.validate(data) 回傳錯誤字串陣列（空陣列 = 通過）
   *  - opts.description：zh-TW 說明（供編輯器/檢視器顯示）
   * --------------------------------------------------- */

  var componentRegistry = {};

  function defineComponent(name, defaults, opts) {
    if (!name || typeof name !== 'string') {
      throw new TypeError('元件名稱必須是非空字串');
    }
    opts = opts || {};
    var def = {
      name: name,
      defaults: defaults || {},
      validate: isFn(opts.validate) ? opts.validate : null,
      description: opts.description || '',
      category: opts.category || '一般'
    };
    componentRegistry[name] = def;
    return def;
  }

  function getComponentDef(name) { return componentRegistry[name] || null; }
  function hasComponentDef(name) { return !!componentRegistry[name]; }
  function listComponents() { return Object.keys(componentRegistry).sort(); }

  function createComponent(name, overrides) {
    var def = componentRegistry[name];
    var base;
    if (!def) {
      /* 未註冊的元件仍可使用：直接以 overrides 為資料（彈性優先）。 */
      base = {};
    } else if (isFn(def.defaults)) {
      base = def.defaults();
    } else {
      base = deepClone(def.defaults);
    }
    var data = deepMerge(base, overrides || {});
    if (def && def.validate) {
      var errors = def.validate(data) || [];
      if (errors.length > 0) {
        throw new Error('元件 "' + name + '" 資料不合法：' + errors.join('；'));
      }
    }
    return data;
  }

  function validateComponent(name, data) {
    var def = componentRegistry[name];
    if (!def || !def.validate) return [];
    return def.validate(data || {}) || [];
  }

  E.defineComponent = defineComponent;
  E.getComponentDef = getComponentDef;
  E.hasComponentDef = hasComponentDef;
  E.listComponents = listComponents;
  E.createComponent = createComponent;
  E.validateComponent = validateComponent;

  /* 內建元件（其他團隊可覆寫或擴充；defaults 皆可序列化）。 */
  defineComponent('Transform2D',
    { x: 0, y: 0, rotation: 0, scaleX: 1, scaleY: 1 },
    { category: '空間', description: '二維位置、旋轉與縮放' });
  defineComponent('Velocity',
    { vx: 0, vy: 0, angular: 0, maxSpeed: 0 },
    { category: '空間', description: '線性與角速度（單位/秒）' });
  defineComponent('Sprite', {
    texture: '', frame: 0, width: 32, height: 32,
    anchorX: 0.5, anchorY: 0.5, tint: '#ffffff', alpha: 1,
    visible: true, layer: 0, flipX: false, flipY: false
  }, { category: '渲染', description: '精靈圖渲染參數' });
  defineComponent('Health', {
    current: 100, max: 100, regenPerSec: 0, invulnerable: false,
    dead: false
  }, {
    category: '遊戲性', description: '生命值',
    validate: function (d) {
      var errs = [];
      if (!isNum(d.max) || d.max <= 0) errs.push('max 必須大於 0');
      if (!isNum(d.current)) errs.push('current 必須是數字');
      return errs;
    }
  });
  defineComponent('Lifetime',
    { remaining: 1, total: 1 },
    { category: '遊戲性', description: '存活時間，歸零後由 lifetime 系統銷毀' });
  defineComponent('Name',
    { value: '' },
    { category: '一般', description: '顯示名稱' });
  defineComponent('Collider', {
    shape: 'circle', radius: 16, width: 32, height: 32,
    offsetX: 0, offsetY: 0, isTrigger: false, layer: 1, mask: 0xffff
  }, {
    category: '物理', description: '碰撞形狀（物理團隊使用）',
    validate: function (d) {
      var errs = [];
      if (['circle', 'box', 'point'].indexOf(d.shape) === -1) {
        errs.push('shape 必須是 circle / box / point');
      }
      if (d.shape === 'circle' && (!isNum(d.radius) || d.radius < 0)) {
        errs.push('radius 不可為負');
      }
      return errs;
    }
  });
  defineComponent('Body', {
    mass: 1, gravityScale: 1, drag: 0, bounce: 0,
    grounded: false, sleeping: false, isStatic: false
  }, { category: '物理', description: '剛體-lite 參數' });
  defineComponent('Animation', {
    clip: '', frame: 0, time: 0, speed: 1, playing: true,
    loop: true, finished: false
  }, { category: '渲染', description: '動畫播放狀態' });
  defineComponent('Spin',
    { speed: 1 },
    { category: '空間', description: '固定角速度旋轉（弧度/秒）' });
  defineComponent('Follow', {
    targetId: 0, offsetX: 0, offsetY: 0, stiffness: 8, maxDistance: 0
  }, { category: '空間', description: '跟隨目標實體' });
  defineComponent('Parent',
    { entityId: 0 },
    { category: '空間', description: '父實體參照（階層關係）' });
  defineComponent('Bounds', {
    minX: -1000000, minY: -1000000, maxX: 1000000, maxY: 1000000,
    bounce: false
  }, { category: '空間', description: '位置活動範圍' });
  defineComponent('Timer',
    { elapsed: 0, duration: 1, repeat: false, fired: false, tag: '' },
    { category: '遊戲性', description: '實體計時器' });
  defineComponent('AIState',
    { state: 'idle', timeInState: 0, data: {} },
    { category: 'AI', description: 'AI 狀態（AI 團隊擴充）' });
  defineComponent('Renderable', {
    visible: true, layer: 0, zIndex: 0, alpha: 1
  }, { category: '渲染', description: '通用渲染排序與可見性' });

  /* =====================================================================
   * ECS World
   * 實體是純物件 {id, name, tags:[], components:{}, alive, node?}，
   * 元件是純資料物件（可序列化）。查詢以版本號快取失效。
   * 系統分四階段：preUpdate / update / postUpdate / render。
   * 迭代（forEach / 系統執行）期間的銷毀會延遲到安全時點執行。
   * ===================================================================== */

  var SYSTEM_PHASES = ['preUpdate', 'update', 'postUpdate', 'render'];

  function World(opts) {
    opts = opts || {};
    this.name = opts.name || '世界';
    this._entities = {};       /* id -> entity */
    this._entityList = [];     /* 依建立順序的實體陣列（查詢來源） */
    this._nextId = 1;
    this._systems = { preUpdate: [], update: [], postUpdate: [], render: [] };
    this._prefabs = {};
    this._deferredDestroy = [];
    this._iterating = 0;
    this._queryCache = {};
    this._version = 0;         /* 結構變更版本（查詢快取失效依據） */
    this.tick = 0;
    this.time = 0;
    this.events = new EventEmitter();
    this._pool = [];           /* 已銷毀實體物件池（重用物件殼） */
    this._poolMax = isNum(opts.poolSize) ? opts.poolSize : 256;
    this.stats = { created: 0, destroyed: 0, pooled: 0, reused: 0 };
  }

  World.PHASES = SYSTEM_PHASES.slice();

  World.prototype._touch = function () {
    this._version++;
    this._queryCache = {};
  };

  World.prototype.on = function (event, fn, opts) {
    return this.events.on(event, fn, opts);
  };

  /* createEntity() / createEntity('名稱') / createEntity({name, tags, components}) */
  World.prototype.createEntity = function (nameOrOpts) {
    var opts = {};
    if (typeof nameOrOpts === 'string') opts.name = nameOrOpts;
    else if (isObj(nameOrOpts)) opts = nameOrOpts;
    var entity;
    if (this._pool.length > 0) {
      entity = this._pool.pop();
      this.stats.reused++;
    } else {
      entity = {};
    }
    entity.id = this._nextId++;
    entity.name = opts.name || ('實體' + entity.id);
    entity.tags = isArr(opts.tags) ? opts.tags.slice() : [];
    entity.components = {};
    entity.alive = true;
    entity.createdTick = this.tick;
    entity.node = null;
    this._entities[entity.id] = entity;
    this._entityList.push(entity);
    this.stats.created++;
    if (isObj(opts.components)) {
      for (var compName in opts.components) {
        if (hasOwn(opts.components, compName)) {
          entity.components[compName] =
            createComponent(compName, opts.components[compName]);
        }
      }
    }
    this._touch();
    this.events.emit('entity:created', entity);
    return entity;
  };

  World.prototype.getEntity = function (id) {
    return this._entities[id] || null;
  };

  World.prototype.isAlive = function (entityOrId) {
    var entity = isObj(entityOrId) ? entityOrId : this._entities[entityOrId];
    return !!entity && entity.alive && this._entities[entity.id] === entity;
  };

  World.prototype.entityCount = function () { return this._entityList.length; };

  World.prototype.allEntities = function () { return this._entityList.slice(); };

  /* 銷毀實體；迭代中呼叫會排入延遲佇列並回傳 'deferred'。 */
  World.prototype.destroyEntity = function (entityOrId) {
    var entity = isObj(entityOrId) ? entityOrId : this._entities[entityOrId];
    if (!entity || !entity.alive) return false;
    if (this._iterating > 0) {
      if (this._deferredDestroy.indexOf(entity) === -1) {
        this._deferredDestroy.push(entity);
      }
      entity.alive = false;   /* 立即標記，查詢/系統應跳過 */
      return 'deferred';
    }
    return this._destroyNow(entity);
  };

  World.prototype._destroyNow = function (entity) {
    if (this._entities[entity.id] !== entity) return false;
    entity.alive = false;
    this.events.emit('entity:destroyed', entity);
    delete this._entities[entity.id];
    var idx = this._entityList.indexOf(entity);
    if (idx !== -1) this._entityList.splice(idx, 1);
    if (entity.node && isFn(entity.node.removeFromParent)) {
      entity.node.removeFromParent();
    }
    entity.components = {};
    entity.tags = [];
    entity.node = null;
    this.stats.destroyed++;
    if (this._pool.length < this._poolMax) {
      this._pool.push(entity);
      this.stats.pooled++;
    }
    this._touch();
    return true;
  };

  World.prototype.flushDeferred = function () {
    if (this._deferredDestroy.length === 0) return 0;
    var queue = this._deferredDestroy;
    this._deferredDestroy = [];
    var n = 0;
    for (var i = 0; i < queue.length; i++) {
      if (this._destroyNow(queue[i])) n++;
    }
    return n;
  };

  World.prototype.destroyAll = function () {
    var snapshot = this._entityList.slice();
    var n = 0;
    for (var i = 0; i < snapshot.length; i++) {
      if (this._destroyNow(snapshot[i])) n++;
    }
    this._deferredDestroy = [];
    return n;
  };

  World.prototype.clear = function () {
    this.destroyAll();
    this.tick = 0;
    this.time = 0;
    this.events.emit('world:cleared');
    return this;
  };

  /* ---------------- 元件操作 ---------------- */

  World.prototype.addComponent = function (entity, name, data) {
    if (!entity || !entity.alive) throw new Error('無法為已銷毀實體新增元件');
    if (hasOwn(entity.components, name)) {
      /* 已存在：合併資料並回傳既有元件。 */
      entity.components[name] = deepMerge(entity.components[name], data || {});
      this.events.emit('component:changed', entity, name, entity.components[name]);
      return entity.components[name];
    }
    entity.components[name] = createComponent(name, data);
    this._touch();
    this.events.emit('component:added', entity, name, entity.components[name]);
    return entity.components[name];
  };

  World.prototype.removeComponent = function (entity, name) {
    if (!entity || !hasOwn(entity.components, name)) return false;
    var removed = entity.components[name];
    delete entity.components[name];
    this._touch();
    this.events.emit('component:removed', entity, name, removed);
    return true;
  };

  World.prototype.getComponent = function (entity, name) {
    if (!entity) return null;
    return hasOwn(entity.components, name) ? entity.components[name] : null;
  };

  World.prototype.hasComponent = function (entity, name) {
    return !!entity && hasOwn(entity.components, name);
  };

  World.prototype.hasAllComponents = function (entity, names) {
    for (var i = 0; i < names.length; i++) {
      if (!hasOwn(entity.components, names[i])) return false;
    }
    return true;
  };

  World.prototype.hasAnyComponent = function (entity, names) {
    for (var i = 0; i < names.length; i++) {
      if (hasOwn(entity.components, names[i])) return true;
    }
    return false;
  };

  World.prototype.componentNames = function (entity) {
    return entity ? Object.keys(entity.components) : [];
  };

  /* 確保元件存在（不存在則以預設建立），回傳元件。 */
  World.prototype.ensureComponent = function (entity, name, data) {
    if (hasOwn(entity.components, name)) return entity.components[name];
    return this.addComponent(entity, name, data);
  };

  /* ---------------- 標籤 ---------------- */

  World.prototype.addTag = function (entity, tag) {
    if (!entity || entity.tags.indexOf(tag) !== -1) return false;
    entity.tags.push(tag);
    this._touch();
    this.events.emit('tag:added', entity, tag);
    return true;
  };

  World.prototype.removeTag = function (entity, tag) {
    if (!entity) return false;
    var idx = entity.tags.indexOf(tag);
    if (idx === -1) return false;
    entity.tags.splice(idx, 1);
    this._touch();
    this.events.emit('tag:removed', entity, tag);
    return true;
  };

  World.prototype.hasTag = function (entity, tag) {
    return !!entity && entity.tags.indexOf(tag) !== -1;
  };

  World.prototype.entitiesWithTag = function (tag) {
    var out = [];
    for (var i = 0; i < this._entityList.length; i++) {
      var e = this._entityList[i];
      if (e.alive && e.tags.indexOf(tag) !== -1) out.push(e);
    }
    return out;
  };

  World.prototype.findByName = function (name) {
    for (var i = 0; i < this._entityList.length; i++) {
      if (this._entityList[i].alive && this._entityList[i].name === name) {
        return this._entityList[i];
      }
    }
    return null;
  };

  World.prototype.findAllByName = function (name) {
    var out = [];
    for (var i = 0; i < this._entityList.length; i++) {
      var e = this._entityList[i];
      if (e.alive && e.name === name) out.push(e);
    }
    return out;
  };

  World.prototype.findFirst = function (predicate) {
    for (var i = 0; i < this._entityList.length; i++) {
      var e = this._entityList[i];
      if (e.alive && predicate(e)) return e;
    }
    return null;
  };

  /* ---------------- 查詢 ----------------
   * query('Transform2D', 'Velocity')           → 同時具備全部元件
   * query({all:[...], any:[...], none:[...], tags:[...]})
   * 結果依結構版本快取；回傳複本陣列，呼叫端可安全修改。
   * -------------------------------------------- */

  World.prototype.query = function () {
    var spec;
    if (arguments.length === 1 && isObj(arguments[0])) {
      spec = {
        all: arguments[0].all || [],
        any: arguments[0].any || [],
        none: arguments[0].none || [],
        tags: arguments[0].tags || []
      };
    } else {
      spec = {
        all: Array.prototype.slice.call(arguments),
        any: [], none: [], tags: []
      };
    }
    var cacheKey = spec.all.join(',') + '|' + spec.any.join(',') + '|' +
      spec.none.join(',') + '|' + spec.tags.join(',');
    var cached = this._queryCache[cacheKey];
    if (cached && cached.version === this._version) {
      return cached.result.slice();
    }
    var out = [];
    for (var i = 0; i < this._entityList.length; i++) {
      var e = this._entityList[i];
      if (!e.alive) continue;
      if (spec.all.length && !this.hasAllComponents(e, spec.all)) continue;
      if (spec.any.length && !this.hasAnyComponent(e, spec.any)) continue;
      var excluded = false;
      for (var j = 0; j < spec.none.length; j++) {
        if (hasOwn(e.components, spec.none[j])) { excluded = true; break; }
      }
      if (excluded) continue;
      for (var t = 0; t < spec.tags.length; t++) {
        if (e.tags.indexOf(spec.tags[t]) === -1) { excluded = true; break; }
      }
      if (excluded) continue;
      out.push(e);
    }
    this._queryCache[cacheKey] = { version: this._version, result: out };
    return out.slice();
  };

  World.prototype.queryCount = function () {
    return this.query.apply(this, arguments).length;
  };

  /* 迭代安全版查詢：回呼中銷毀實體會延遲處理。 */
  World.prototype.forEach = function (componentNames, fn) {
    var names = isArr(componentNames) ? componentNames : [componentNames];
    var entities = this.query.apply(this, names);
    this._iterating++;
    try {
      for (var i = 0; i < entities.length; i++) {
        if (entities[i].alive) fn(entities[i], i);
      }
    } finally {
      this._iterating--;
      if (this._iterating === 0) this.flushDeferred();
    }
    return entities.length;
  };

  /* ---------------- 系統 ----------------
   * addSystem(fn, phase, opts) 或 addSystem({name, phase, priority, update, init, destroy})
   * 系統簽名：update(world, dt, ctx)；render 階段 ctx 含 alpha。
   * ------------------------------------------------ */

  World.prototype.addSystem = function (system, phase, opts) {
    opts = opts || {};
    var sys;
    if (isFn(system)) {
      sys = {
        name: opts.name || system.name || ('系統' + uid('')),
        phase: phase || 'update',
        priority: isNum(opts.priority) ? opts.priority : 0,
        enabled: opts.enabled !== false,
        update: system,
        init: isFn(opts.init) ? opts.init : null,
        destroy: isFn(opts.destroy) ? opts.destroy : null
      };
    } else if (isObj(system) && isFn(system.update)) {
      sys = {
        name: system.name || opts.name || '未命名系統',
        phase: system.phase || phase || 'update',
        priority: isNum(system.priority) ? system.priority
          : (isNum(opts.priority) ? opts.priority : 0),
        enabled: system.enabled !== false,
        update: system.update,
        init: isFn(system.init) ? system.init : null,
        destroy: isFn(system.destroy) ? system.destroy : null
      };
    } else {
      throw new TypeError('系統必須是函式或含 update 的物件');
    }
    if (SYSTEM_PHASES.indexOf(sys.phase) === -1) {
      throw new Error('未知系統階段：' + sys.phase +
        '（可用：' + SYSTEM_PHASES.join(' / ') + '）');
    }
    var list = this._systems[sys.phase];
    list.push(sys);
    list.sort(function (p, q) { return q.priority - p.priority; });
    if (sys.init) sys.init(this);
    this.events.emit('system:added', sys);
    return sys;
  };

  World.prototype.removeSystem = function (nameOrSystem) {
    for (var p = 0; p < SYSTEM_PHASES.length; p++) {
      var list = this._systems[SYSTEM_PHASES[p]];
      for (var i = list.length - 1; i >= 0; i--) {
        if (list[i] === nameOrSystem || list[i].name === nameOrSystem) {
          var removed = list.splice(i, 1)[0];
          if (removed.destroy) removed.destroy(this);
          this.events.emit('system:removed', removed);
          return true;
        }
      }
    }
    return false;
  };

  World.prototype.getSystems = function (phase) {
    if (phase) return (this._systems[phase] || []).slice();
    var out = [];
    for (var p = 0; p < SYSTEM_PHASES.length; p++) {
      out = out.concat(this._systems[SYSTEM_PHASES[p]]);
    }
    return out;
  };

  World.prototype.setSystemEnabled = function (name, enabled) {
    var systems = this.getSystems();
    for (var i = 0; i < systems.length; i++) {
      if (systems[i].name === name) {
        systems[i].enabled = !!enabled;
        return true;
      }
    }
    return false;
  };

  World.prototype._runPhase = function (phase, dt, ctx) {
    var list = this._systems[phase].slice();
    this._iterating++;
    try {
      for (var i = 0; i < list.length; i++) {
        if (list[i].enabled) list[i].update(this, dt, ctx || {});
      }
    } finally {
      this._iterating--;
    }
    this.flushDeferred();
  };

  /* 推進一個固定步長：preUpdate → update → postUpdate。 */
  World.prototype.update = function (dt, ctx) {
    this.tick++;
    this.time += dt;
    var context = ctx || {};
    context.tick = this.tick;
    context.time = this.time;
    context.dt = dt;
    this._runPhase('preUpdate', dt, context);
    this._runPhase('update', dt, context);
    this._runPhase('postUpdate', dt, context);
    this.events.emit('world:updated', dt, this.tick);
  };

  World.prototype.render = function (alpha, ctx) {
    var context = ctx || {};
    context.alpha = isNum(alpha) ? alpha : 0;
    this._runPhase('render', 0, context);
  };

  /* ---------------- 預製件 Prefab ---------------- */

  World.prototype.definePrefab = function (name, template) {
    if (!isObj(template)) throw new TypeError('Prefab 範本必須是物件');
    this._prefabs[name] = deepClone(template);
    return this;
  };

  World.prototype.hasPrefab = function (name) { return !!this._prefabs[name]; };
  World.prototype.listPrefabs = function () { return Object.keys(this._prefabs); };

  /* overrides 可覆寫 name / tags（附加）/ components（深合併）。 */
  World.prototype.spawnPrefab = function (name, overrides) {
    var template = this._prefabs[name];
    if (!template) throw new Error('未知 Prefab：' + name);
    overrides = overrides || {};
    var components = deepMerge(template.components || {}, overrides.components || {});
    var tags = (template.tags || []).concat(overrides.tags || []);
    var entity = this.createEntity({
      name: overrides.name || template.name || name,
      tags: tags,
      components: components
    });
    this.events.emit('prefab:spawned', entity, name);
    return entity;
  };

  World.prototype.cloneEntity = function (entity, overrides) {
    if (!entity) return null;
    overrides = overrides || {};
    var components = {};
    for (var name in entity.components) {
      if (hasOwn(entity.components, name)) {
        components[name] = deepClone(entity.components[name]);
      }
    }
    components = deepMerge(components, overrides.components || {});
    return this.createEntity({
      name: overrides.name || (entity.name + ' 複本'),
      tags: overrides.tags || entity.tags.slice(),
      components: components
    });
  };

  /* ---------------- 序列化 ---------------- */

  World.prototype.serialize = function () {
    var entities = [];
    for (var i = 0; i < this._entityList.length; i++) {
      var e = this._entityList[i];
      if (!e.alive) continue;
      entities.push({
        id: e.id,
        name: e.name,
        tags: e.tags.slice(),
        components: deepClone(e.components)
      });
    }
    return {
      format: 'kavalan-world',
      version: 1,
      name: this.name,
      tick: this.tick,
      time: this.time,
      nextId: this._nextId,
      prefabs: deepClone(this._prefabs),
      entities: entities
    };
  };

  /* 將序列化資料載入本世界（預設先清空）。回傳 id 對照表 {舊id: 新實體}。 */
  World.prototype.deserialize = function (data, opts) {
    opts = opts || {};
    if (!isObj(data) || !isArr(data.entities)) {
      throw new Error('世界資料格式不正確');
    }
    if (opts.clear !== false) this.destroyAll();
    this.name = data.name || this.name;
    this.tick = isNum(data.tick) ? data.tick : 0;
    this.time = isNum(data.time) ? data.time : 0;
    if (isObj(data.prefabs)) this._prefabs = deepClone(data.prefabs);
    var idMap = {};
    for (var i = 0; i < data.entities.length; i++) {
      var saved = data.entities[i];
      var entity = this.createEntity({
        name: saved.name,
        tags: saved.tags || [],
        components: saved.components || {}
      });
      idMap[saved.id] = entity;
    }
    /* 修正指向其他實體的參照（Parent / Follow 的 entityId / targetId）。 */
    for (var oldId in idMap) {
      if (!hasOwn(idMap, oldId)) continue;
      var ent = idMap[oldId];
      var parent = ent.components.Parent;
      if (parent && idMap[parent.entityId]) {
        parent.entityId = idMap[parent.entityId].id;
      }
      var follow = ent.components.Follow;
      if (follow && idMap[follow.targetId]) {
        follow.targetId = idMap[follow.targetId].id;
      }
    }
    this.events.emit('world:deserialized', Object.keys(idMap).length);
    return idMap;
  };

  World.deserialize = function (data, opts) {
    var world = new World(opts);
    world.deserialize(data, { clear: false });
    return world;
  };

  World.prototype.summary = function () {
    var componentCounts = {};
    var tagCounts = {};
    for (var i = 0; i < this._entityList.length; i++) {
      var e = this._entityList[i];
      if (!e.alive) continue;
      for (var name in e.components) {
        if (hasOwn(e.components, name)) {
          componentCounts[name] = (componentCounts[name] || 0) + 1;
        }
      }
      for (var t = 0; t < e.tags.length; t++) {
        tagCounts[e.tags[t]] = (tagCounts[e.tags[t]] || 0) + 1;
      }
    }
    return {
      name: this.name,
      entityCount: this.entityCount(),
      tick: this.tick,
      time: this.time,
      componentCounts: componentCounts,
      tagCounts: tagCounts,
      systems: this.getSystems().map(function (s) {
        return { name: s.name, phase: s.phase, enabled: s.enabled };
      }),
      pool: {
        pooled: this._pool.length,
        created: this.stats.created,
        destroyed: this.stats.destroyed,
        reused: this.stats.reused
      }
    };
  };

  E.World = World;

  /* =====================================================================
   * 場景圖 Node2D
   * 每個節點有 position {x,y}、rotation（弧度）、scale {x,y}、
   * zIndex、visible、alpha；世界矩陣以 dirty 標記快取。
   * x / y 為 position 的同步存取器，方便快速操作。
   * ===================================================================== */

  function Node2D(name, opts) {
    opts = opts || {};
    this.name = name || opts.name || '節點';
    this.position = {
      x: isNum(opts.x) ? opts.x : 0,
      y: isNum(opts.y) ? opts.y : 0
    };
    this.rotation = isNum(opts.rotation) ? opts.rotation : 0;
    this.scale = {
      x: isNum(opts.scaleX) ? opts.scaleX : 1,
      y: isNum(opts.scaleY) ? opts.scaleY : 1
    };
    this.zIndex = isNum(opts.zIndex) ? opts.zIndex : 0;
    this.visible = opts.visible !== false;
    this.alpha = isNum(opts.alpha) ? clamp(opts.alpha, 0, 1) : 1;
    this.width = isNum(opts.width) ? opts.width : 0;
    this.height = isNum(opts.height) ? opts.height : 0;
    this.anchorX = isNum(opts.anchorX) ? opts.anchorX : 0.5;
    this.anchorY = isNum(opts.anchorY) ? opts.anchorY : 0.5;
    this.parent = null;
    this.children = [];
    this.entity = null;          /* EntityNode 橋接用 */
    this.data = isObj(opts.data) ? opts.data : {};
    this.onUpdate = isFn(opts.onUpdate) ? opts.onUpdate : null;
    this.onRender = isFn(opts.onRender) ? opts.onRender : null;
    this.events = new EventEmitter();
    this._worldMatrix = null;
    this._matrixDirty = true;
    this._sortDirty = false;
  }

  Object.defineProperty(Node2D.prototype, 'x', {
    get: function () { return this.position.x; },
    set: function (v) { this.position.x = v; this.markDirty(); }
  });
  Object.defineProperty(Node2D.prototype, 'y', {
    get: function () { return this.position.y; },
    set: function (v) { this.position.y = v; this.markDirty(); }
  });

  Node2D.prototype.markDirty = function () {
    this._matrixDirty = true;
    for (var i = 0; i < this.children.length; i++) {
      this.children[i].markDirty();
    }
    return this;
  };

  Node2D.prototype.setPosition = function (x, y) {
    this.position.x = x;
    this.position.y = y;
    this.markDirty();
    return this;
  };

  Node2D.prototype.getPosition = function () {
    return { x: this.position.x, y: this.position.y };
  };

  Node2D.prototype.setRotation = function (rad) {
    this.rotation = rad;
    this.markDirty();
    return this;
  };

  Node2D.prototype.setScale = function (sx, sy) {
    this.scale.x = sx;
    this.scale.y = sy === undefined ? sx : sy;
    this.markDirty();
    return this;
  };

  Node2D.prototype.setTransform = function (x, y, rotation, scaleX, scaleY) {
    this.position.x = x;
    this.position.y = y;
    this.rotation = rotation || 0;
    this.scale.x = scaleX === undefined ? 1 : scaleX;
    this.scale.y = scaleY === undefined ? this.scale.x : scaleY;
    this.markDirty();
    return this;
  };

  Node2D.prototype.resetTransform = function () {
    return this.setTransform(0, 0, 0, 1, 1);
  };

  Node2D.prototype.translate = function (dx, dy) {
    this.position.x += dx;
    this.position.y += dy;
    this.markDirty();
    return this;
  };

  /* 沿自身朝向移動（rotation 0 朝 +x）。 */
  Node2D.prototype.moveForward = function (distance) {
    this.position.x += Math.cos(this.rotation) * distance;
    this.position.y += Math.sin(this.rotation) * distance;
    this.markDirty();
    return this;
  };

  Node2D.prototype.rotate = function (deltaRad) {
    this.rotation = wrapAngle(this.rotation + deltaRad);
    this.markDirty();
    return this;
  };

  Node2D.prototype.lookAt = function (worldX, worldY) {
    var wp = this.getWorldPosition();
    this.rotation = Math.atan2(worldY - wp.y, worldX - wp.x);
    if (this.parent) {
      this.rotation = wrapAngle(this.rotation - this.parent.getWorldRotation());
    }
    this.markDirty();
    return this;
  };

  /* ---------------- 階層操作 ---------------- */

  Node2D.prototype.addChild = function (child, index) {
    if (!child || child === this) throw new Error('無法加入無效子節點');
    if (child.isAncestorOf(this)) {
      throw new Error('無法形成循環階層：' + child.name + ' 是 ' + this.name + ' 的祖先');
    }
    if (child.parent) child.removeFromParent();
    child.parent = this;
    if (isNum(index) && index >= 0 && index <= this.children.length) {
      this.children.splice(index, 0, child);
    } else {
      this.children.push(child);
    }
    this._sortDirty = true;
    child.markDirty();
    this.events.emit('child:added', child);
    child.events.emit('added', this);
    return child;
  };

  Node2D.prototype.removeChild = function (child) {
    var idx = this.children.indexOf(child);
    if (idx === -1) return false;
    this.children.splice(idx, 1);
    child.parent = null;
    child.markDirty();
    this.events.emit('child:removed', child);
    child.events.emit('removed', this);
    return true;
  };

  Node2D.prototype.removeFromParent = function () {
    if (this.parent) return this.parent.removeChild(this);
    return false;
  };

  Node2D.prototype.removeAllChildren = function () {
    var snapshot = this.children.slice();
    for (var i = 0; i < snapshot.length; i++) this.removeChild(snapshot[i]);
    return snapshot.length;
  };

  Node2D.prototype.getChildAt = function (index) {
    return this.children[index] || null;
  };

  Object.defineProperty(Node2D.prototype, 'childCount', {
    get: function () { return this.children.length; }
  });

  Node2D.prototype.isAncestorOf = function (node) {
    var cur = node ? node.parent : null;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parent;
    }
    return false;
  };

  Node2D.prototype.getRoot = function () {
    var cur = this;
    while (cur.parent) cur = cur.parent;
    return cur;
  };

  Node2D.prototype.depth = function () {
    var d = 0;
    var cur = this.parent;
    while (cur) { d++; cur = cur.parent; }
    return d;
  };

  Node2D.prototype.getPath = function () {
    var parts = [];
    var cur = this;
    while (cur) {
      parts.unshift(cur.name);
      cur = cur.parent;
    }
    return parts.join('/');
  };

  /* ---------------- 矩陣與座標轉換 ---------------- */

  Node2D.prototype.localMatrix = function () {
    return Matrix.compose(
      this.position.x, this.position.y,
      this.rotation, this.scale.x, this.scale.y);
  };

  Node2D.prototype.worldMatrix = function () {
    if (!this._matrixDirty && this._worldMatrix) return this._worldMatrix;
    var local = this.localMatrix();
    this._worldMatrix = this.parent
      ? Matrix.multiply(this.parent.worldMatrix(), local)
      : local;
    this._matrixDirty = false;
    return this._worldMatrix;
  };

  Node2D.prototype.getWorldPosition = function () {
    var m = this.worldMatrix();
    return { x: m.e, y: m.f };
  };

  Node2D.prototype.getWorldRotation = function () {
    return Matrix.decompose(this.worldMatrix()).rotation;
  };

  Node2D.prototype.getWorldScale = function () {
    var d = Matrix.decompose(this.worldMatrix());
    return { x: d.scaleX, y: d.scaleY };
  };

  Node2D.prototype.getWorldAlpha = function () {
    var alpha = this.alpha;
    var cur = this.parent;
    while (cur) {
      alpha *= cur.alpha;
      cur = cur.parent;
    }
    return alpha;
  };

  Node2D.prototype.isVisibleInTree = function () {
    var cur = this;
    while (cur) {
      if (!cur.visible) return false;
      cur = cur.parent;
    }
    return true;
  };

  Node2D.prototype.localToWorld = function (point) {
    return Matrix.apply(this.worldMatrix(), point.x, point.y);
  };

  Node2D.prototype.worldToLocal = function (point) {
    var inv = Matrix.invert(this.worldMatrix());
    if (!inv) return { x: 0, y: 0 };
    return Matrix.apply(inv, point.x, point.y);
  };

  /* 以 width/height/anchor 計算世界座標 AABB（近似，含旋轉取四角極值）。 */
  Node2D.prototype.getWorldBounds = function () {
    var w = this.width, h = this.height;
    var x0 = -w * this.anchorX, x1 = w * (1 - this.anchorX);
    var y0 = -h * this.anchorY, y1 = h * (1 - this.anchorY);
    var corners = [
      this.localToWorld({ x: x0, y: y0 }),
      this.localToWorld({ x: x1, y: y0 }),
      this.localToWorld({ x: x1, y: y1 }),
      this.localToWorld({ x: x0, y: y1 })
    ];
    var minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (var i = 0; i < corners.length; i++) {
      minX = Math.min(minX, corners[i].x);
      minY = Math.min(minY, corners[i].y);
      maxX = Math.max(maxX, corners[i].x);
      maxY = Math.max(maxY, corners[i].y);
    }
    return {
      x: minX, y: minY,
      width: maxX - minX, height: maxY - minY,
      centerX: (minX + maxX) / 2, centerY: (minY + maxY) / 2
    };
  };

  Node2D.prototype.containsWorldPoint = function (point) {
    var local = this.worldToLocal(point);
    var x0 = -this.width * this.anchorX;
    var y0 = -this.height * this.anchorY;
    return local.x >= x0 && local.x <= x0 + this.width &&
      local.y >= y0 && local.y <= y0 + this.height;
  };

  /* ---------------- 走訪與搜尋 ----------------
   * traverse(fn, {order:'pre'|'post', visibleOnly, includeSelf})
   * fn 回傳 false 時停止深入該節點的子樹（pre 順序）。
   * ------------------------------------------------ */

  Node2D.prototype.traverse = function (fn, opts) {
    opts = opts || {};
    var order = opts.order || 'pre';
    var visibleOnly = !!opts.visibleOnly;
    var count = 0;
    function visit(node, isSelf) {
      if (visibleOnly && !node.visible) return;
      if (order === 'pre') {
        if (!isSelf || opts.includeSelf !== false) {
          count++;
          if (fn(node) === false) return;
        }
        var kids = node.sortedChildren();
        for (var i = 0; i < kids.length; i++) visit(kids[i], false);
      } else {
        var kids2 = node.sortedChildren();
        for (var j = 0; j < kids2.length; j++) visit(kids2[j], false);
        if (!isSelf || opts.includeSelf !== false) {
          count++;
          fn(node);
        }
      }
    }
    visit(this, true);
    return count;
  };

  Node2D.prototype.sortedChildren = function () {
    if (this._sortDirty) {
      this.children.sort(function (p, q) { return p.zIndex - q.zIndex; });
      this._sortDirty = false;
    }
    return this.children;
  };

  Node2D.prototype.sortChildren = function (recursive) {
    this._sortDirty = true;
    this.sortedChildren();
    if (recursive) {
      for (var i = 0; i < this.children.length; i++) {
        this.children[i].sortChildren(true);
      }
    }
    return this;
  };

  Node2D.prototype.setZIndex = function (z) {
    this.zIndex = z;
    if (this.parent) this.parent._sortDirty = true;
    return this;
  };

  Node2D.prototype.findByName = function (name, recursive) {
    var kids = this.children;
    var i;
    for (i = 0; i < kids.length; i++) {
      if (kids[i].name === name) return kids[i];
    }
    if (recursive !== false) {
      for (i = 0; i < kids.length; i++) {
        var found = kids[i].findByName(name, true);
        if (found) return found;
      }
    }
    return null;
  };

  /* findByPath('敵人/小怪/血條')：以名稱逐層尋找。 */
  Node2D.prototype.findByPath = function (path) {
    var parts = String(path).split('/').filter(function (p) { return p.length > 0; });
    var cur = this;
    for (var i = 0; i < parts.length; i++) {
      cur = cur.findByName(parts[i], false);
      if (!cur) return null;
    }
    return cur;
  };

  Node2D.prototype.findAll = function (predicate) {
    var out = [];
    this.traverse(function (node) {
      if (predicate(node)) out.push(node);
    }, { includeSelf: false });
    return out;
  };

  Node2D.prototype.descendantCount = function () {
    var n = 0;
    this.traverse(function () { n++; }, { includeSelf: false });
    return n;
  };

  /* ---------------- 更新 / 渲染 / 複製 / 序列化 ---------------- */

  Node2D.prototype.update = function (dt, ctx) {
    if (this.onUpdate) this.onUpdate(this, dt, ctx);
    var kids = this.children.slice();
    for (var i = 0; i < kids.length; i++) kids[i].update(dt, ctx);
  };

  /* 渲染：套用世界矩陣與 alpha 後呼叫 onRender(ctx, node, alpha)。
   * 無 ctx（headless）時直接回傳 false，不做任何事。 */
  Node2D.prototype.render = function (ctx, alpha) {
    if (!ctx || !isFn(ctx.save)) return false;
    if (!this.visible) return true;
    var kids = this.sortedChildren().slice();
    var i;
    for (i = 0; i < kids.length; i++) {
      if (kids[i].zIndex < 0) kids[i].render(ctx, alpha);
    }
    if (this.onRender) {
      ctx.save();
      var m = this.worldMatrix();
      if (isFn(ctx.setTransform)) ctx.setTransform(m.a, m.b, m.c, m.d, m.e, m.f);
      ctx.globalAlpha = this.getWorldAlpha();
      try {
        this.onRender(ctx, this, alpha);
      } finally {
        ctx.restore();
      }
    }
    for (i = 0; i < kids.length; i++) {
      if (kids[i].zIndex >= 0) kids[i].render(ctx, alpha);
    }
    return true;
  };

  Node2D.prototype.clone = function (deep) {
    var copy = new Node2D(this.name, {
      x: this.position.x, y: this.position.y,
      rotation: this.rotation,
      scaleX: this.scale.x, scaleY: this.scale.y,
      zIndex: this.zIndex, visible: this.visible, alpha: this.alpha,
      width: this.width, height: this.height,
      anchorX: this.anchorX, anchorY: this.anchorY,
      data: deepClone(this.data)
    });
    copy.onUpdate = this.onUpdate;
    copy.onRender = this.onRender;
    if (deep !== false) {
      for (var i = 0; i < this.children.length; i++) {
        copy.addChild(this.children[i].clone(true));
      }
    }
    return copy;
  };

  Node2D.prototype.serialize = function () {
    var children = [];
    for (var i = 0; i < this.children.length; i++) {
      children.push(this.children[i].serialize());
    }
    return {
      name: this.name,
      x: this.position.x, y: this.position.y,
      rotation: this.rotation,
      scaleX: this.scale.x, scaleY: this.scale.y,
      zIndex: this.zIndex, visible: this.visible, alpha: this.alpha,
      width: this.width, height: this.height,
      anchorX: this.anchorX, anchorY: this.anchorY,
      data: deepClone(this.data),
      children: children
    };
  };

  Node2D.deserialize = function (data) {
    if (!isObj(data)) throw new Error('節點資料格式不正確');
    var node = new Node2D(data.name, data);
    var children = isArr(data.children) ? data.children : [];
    for (var i = 0; i < children.length; i++) {
      node.addChild(Node2D.deserialize(children[i]));
    }
    return node;
  };

  Node2D.prototype.summary = function () {
    var wp = this.getWorldPosition();
    return {
      name: this.name,
      path: this.getPath(),
      local: { x: this.position.x, y: this.position.y, rotation: this.rotation },
      world: { x: wp.x, y: wp.y, rotation: this.getWorldRotation() },
      visible: this.visible,
      zIndex: this.zIndex,
      childCount: this.children.length,
      descendantCount: this.descendantCount()
    };
  };

  E.Node2D = Node2D;

  /* ---------------- EntityNode（ECS ↔ 場景圖橋接） ----------------
   * mode：'entityToNode'（預設，元件驅動節點）、'nodeToEntity'、'manual'
   * 同步 Transform2D 元件與節點變換；實體銷毀時 World 會移除節點。
   * ------------------------------------------------------------------ */

  function EntityNode(entity, opts) {
    opts = opts || {};
    Node2D.call(this, opts.name || (entity ? entity.name : '實體節點'), opts);
    this.entity = entity || null;
    this.syncMode = opts.syncMode || 'entityToNode';
    if (entity) {
      entity.node = this;
      this.syncFromEntity();
    }
  }

  EntityNode.prototype = Object.create(Node2D.prototype);
  EntityNode.prototype.constructor = EntityNode;

  EntityNode.prototype.syncFromEntity = function () {
    if (!this.entity) return this;
    var t = this.entity.components.Transform2D;
    if (t) {
      this.position.x = t.x;
      this.position.y = t.y;
      this.rotation = t.rotation;
      this.scale.x = t.scaleX;
      this.scale.y = t.scaleY;
      this.markDirty();
    }
    var sprite = this.entity.components.Sprite;
    if (sprite) {
      this.visible = sprite.visible !== false;
      this.alpha = isNum(sprite.alpha) ? sprite.alpha : 1;
      this.width = sprite.width || this.width;
      this.height = sprite.height || this.height;
      if (isNum(sprite.layer)) this.setZIndex(sprite.layer);
    }
    var renderable = this.entity.components.Renderable;
    if (renderable) {
      this.visible = renderable.visible !== false;
      this.alpha = isNum(renderable.alpha) ? renderable.alpha : this.alpha;
      if (isNum(renderable.zIndex)) this.setZIndex(renderable.zIndex);
    }
    return this;
  };

  EntityNode.prototype.syncToEntity = function () {
    if (!this.entity) return this;
    var t = this.entity.components.Transform2D;
    if (!t) {
      t = createComponent('Transform2D');
      this.entity.components.Transform2D = t;
    }
    t.x = this.position.x;
    t.y = this.position.y;
    t.rotation = this.rotation;
    t.scaleX = this.scale.x;
    t.scaleY = this.scale.y;
    return this;
  };

  EntityNode.prototype.update = function (dt, ctx) {
    if (this.syncMode === 'entityToNode') this.syncFromEntity();
    Node2D.prototype.update.call(this, dt, ctx);
    if (this.syncMode === 'nodeToEntity') this.syncToEntity();
  };

  EntityNode.prototype.detach = function () {
    if (this.entity && this.entity.node === this) this.entity.node = null;
    this.entity = null;
    this.removeFromParent();
    return this;
  };

  E.EntityNode = EntityNode;

  /* ---------------- Camera2D ----------------
   * 場景相機：位置/縮放/旋轉、跟隨、震動、座標轉換、可視範圍。
   * 渲染團隊可讀取 getViewMatrix() 套用到 canvas。
   * --------------------------------------------- */

  function Camera2D(opts) {
    opts = opts || {};
    this.x = isNum(opts.x) ? opts.x : 0;
    this.y = isNum(opts.y) ? opts.y : 0;
    this.zoom = isNum(opts.zoom) && opts.zoom > 0 ? opts.zoom : 1;
    this.rotation = isNum(opts.rotation) ? opts.rotation : 0;
    this.viewportWidth = isNum(opts.viewportWidth) ? opts.viewportWidth : 960;
    this.viewportHeight = isNum(opts.viewportHeight) ? opts.viewportHeight : 540;
    this.minZoom = isNum(opts.minZoom) ? opts.minZoom : 0.1;
    this.maxZoom = isNum(opts.maxZoom) ? opts.maxZoom : 8;
    this.bounds = isObj(opts.bounds) ? opts.bounds : null;
    this._followTarget = null;
    this._followStiffness = 6;
    this._followOffset = { x: 0, y: 0 };
    this._shakeTime = 0;
    this._shakeDuration = 0;
    this._shakeMagnitude = 0;
    this._shakeOffset = { x: 0, y: 0 };
    this._random = new Random(opts.shakeSeed);
  }

  Camera2D.prototype.setPosition = function (x, y) {
    this.x = x; this.y = y;
    this._clampToBounds();
    return this;
  };

  Camera2D.prototype.setZoom = function (zoom) {
    this.zoom = clamp(zoom, this.minZoom, this.maxZoom);
    return this;
  };

  Camera2D.prototype.setViewport = function (width, height) {
    this.viewportWidth = width;
    this.viewportHeight = height;
    return this;
  };

  /* target 可為 Node2D、實體（含 Transform2D）或 {x,y}。 */
  Camera2D.prototype.follow = function (target, opts) {
    opts = opts || {};
    this._followTarget = target || null;
    this._followStiffness = isNum(opts.stiffness) ? opts.stiffness : 6;
    this._followOffset = {
      x: isNum(opts.offsetX) ? opts.offsetX : 0,
      y: isNum(opts.offsetY) ? opts.offsetY : 0
    };
    if (target && opts.snap) {
      var p = this._targetPosition();
      if (p) this.setPosition(p.x + this._followOffset.x, p.y + this._followOffset.y);
    }
    return this;
  };

  Camera2D.prototype.stopFollowing = function () {
    this._followTarget = null;
    return this;
  };

  Camera2D.prototype._targetPosition = function () {
    var t = this._followTarget;
    if (!t) return null;
    if (isFn(t.getWorldPosition)) return t.getWorldPosition();
    if (t.components && t.components.Transform2D) {
      return { x: t.components.Transform2D.x, y: t.components.Transform2D.y };
    }
    if (isNum(t.x) && isNum(t.y)) return { x: t.x, y: t.y };
    return null;
  };

  Camera2D.prototype.shake = function (duration, magnitude) {
    this._shakeDuration = Math.max(0, duration || 0.3);
    this._shakeTime = this._shakeDuration;
    this._shakeMagnitude = isNum(magnitude) ? magnitude : 8;
    return this;
  };

  Camera2D.prototype.update = function (dt) {
    var p = this._targetPosition();
    if (p) {
      var tx = p.x + this._followOffset.x;
      var ty = p.y + this._followOffset.y;
      if (this._followStiffness <= 0) {
        this.x = tx; this.y = ty;
      } else {
        this.x = damp(this.x, tx, this._followStiffness, dt);
        this.y = damp(this.y, ty, this._followStiffness, dt);
      }
    }
    if (this._shakeTime > 0) {
      this._shakeTime = Math.max(0, this._shakeTime - dt);
      var strength = this._shakeDuration > 0
        ? this._shakeMagnitude * (this._shakeTime / this._shakeDuration)
        : 0;
      this._shakeOffset.x = this._random.range(-strength, strength);
      this._shakeOffset.y = this._random.range(-strength, strength);
    } else {
      this._shakeOffset.x = 0;
      this._shakeOffset.y = 0;
    }
    this._clampToBounds();
    return this;
  };

  Camera2D.prototype._clampToBounds = function () {
    if (!this.bounds) return;
    var halfW = this.viewportWidth / (2 * this.zoom);
    var halfH = this.viewportHeight / (2 * this.zoom);
    var b = this.bounds;
    if (isNum(b.minX) && isNum(b.maxX) && b.maxX - b.minX > halfW * 2) {
      this.x = clamp(this.x, b.minX + halfW, b.maxX - halfW);
    }
    if (isNum(b.minY) && isNum(b.maxY) && b.maxY - b.minY > halfH * 2) {
      this.y = clamp(this.y, b.minY + halfH, b.maxY - halfH);
    }
  };

  /* 世界 → 螢幕矩陣（以視口中心為相機位置）。 */
  Camera2D.prototype.getViewMatrix = function () {
    var cx = this.viewportWidth / 2;
    var cy = this.viewportHeight / 2;
    var m = Matrix.translation(cx, cy);
    m = Matrix.multiply(m, Matrix.scaling(this.zoom, this.zoom));
    m = Matrix.multiply(m, Matrix.rotation(-this.rotation));
    m = Matrix.multiply(m, Matrix.translation(
      -(this.x + this._shakeOffset.x),
      -(this.y + this._shakeOffset.y)));
    return m;
  };

  Camera2D.prototype.worldToScreen = function (point) {
    return Matrix.apply(this.getViewMatrix(), point.x, point.y);
  };

  Camera2D.prototype.screenToWorld = function (point) {
    var inv = Matrix.invert(this.getViewMatrix());
    if (!inv) return { x: this.x, y: this.y };
    return Matrix.apply(inv, point.x, point.y);
  };

  Camera2D.prototype.visibleRect = function () {
    var halfW = this.viewportWidth / (2 * this.zoom);
    var halfH = this.viewportHeight / (2 * this.zoom);
    return {
      x: this.x - halfW, y: this.y - halfH,
      width: halfW * 2, height: halfH * 2,
      minX: this.x - halfW, minY: this.y - halfH,
      maxX: this.x + halfW, maxY: this.y + halfH
    };
  };

  Camera2D.prototype.isPointVisible = function (x, y, margin) {
    var r = this.visibleRect();
    var m = isNum(margin) ? margin : 0;
    return x >= r.minX - m && x <= r.maxX + m &&
      y >= r.minY - m && y <= r.maxY + m;
  };

  Camera2D.prototype.reset = function () {
    this.x = 0; this.y = 0; this.zoom = 1; this.rotation = 0;
    this._followTarget = null;
    this._shakeTime = 0;
    this._shakeOffset = { x: 0, y: 0 };
    return this;
  };

  Camera2D.prototype.serialize = function () {
    return {
      x: this.x, y: this.y, zoom: this.zoom, rotation: this.rotation,
      viewportWidth: this.viewportWidth, viewportHeight: this.viewportHeight,
      bounds: deepClone(this.bounds)
    };
  };

  E.Camera2D = Camera2D;

  /* =====================================================================
   * 排程器 Scheduler / Timer
   * after / every / tween，皆回傳可取消、暫停的 handle。
   * 時間以 update(dt) 推進（受 timeScale 影響），headless 可手動驅動。
   * ===================================================================== */

  function TimerHandle(scheduler, entry) {
    this._scheduler = scheduler;
    this._entry = entry;
    this.id = entry.id;
  }
  TimerHandle.prototype.cancel = function () {
    return this._scheduler._cancel(this._entry);
  };
  TimerHandle.prototype.pause = function () {
    this._entry.paused = true;
    return this;
  };
  TimerHandle.prototype.resume = function () {
    this._entry.paused = false;
    return this;
  };
  Object.defineProperty(TimerHandle.prototype, 'cancelled', {
    get: function () { return this._entry.cancelled; }
  });
  Object.defineProperty(TimerHandle.prototype, 'done', {
    get: function () { return this._entry.done; }
  });
  Object.defineProperty(TimerHandle.prototype, 'remaining', {
    get: function () {
      var e = this._entry;
      if (e.kind === 'tween') {
        return Math.max(0, e.delay + e.duration - e.elapsed);
      }
      return Math.max(0, e.interval - e.elapsed);
    }
  });
  Object.defineProperty(TimerHandle.prototype, 'progress', {
    get: function () {
      var e = this._entry;
      if (e.kind === 'tween') {
        if (e.duration <= 0) return 1;
        return clamp((e.elapsed - e.delay) / e.duration, 0, 1);
      }
      return e.interval > 0 ? clamp(e.elapsed / e.interval, 0, 1) : 1;
    }
  });

  function Scheduler(opts) {
    opts = opts || {};
    this.timeScale = isNum(opts.timeScale) ? opts.timeScale : 1;
    this.time = 0;
    this.paused = false;
    this._entries = [];
    this._nextId = 1;
    this.events = new EventEmitter();
  }

  Scheduler.prototype._add = function (entry) {
    entry.id = this._nextId++;
    entry.elapsed = 0;
    entry.paused = false;
    entry.cancelled = false;
    entry.done = false;
    this._entries.push(entry);
    return new TimerHandle(this, entry);
  };

  Scheduler.prototype._cancel = function (entry) {
    if (entry.done || entry.cancelled) return false;
    entry.cancelled = true;
    return true;
  };

  /* delay 秒後執行一次。opts: {tag} */
  Scheduler.prototype.after = function (delay, fn, opts) {
    if (!isFn(fn)) throw new TypeError('after 需要回呼函式');
    opts = opts || {};
    return this._add({
      kind: 'after', interval: Math.max(0, delay), fn: fn,
      tag: opts.tag || null, repeatLeft: 1
    });
  };

  Scheduler.prototype.delay = Scheduler.prototype.after;

  /* 每 interval 秒執行；opts.times 限制次數（預設無限），immediate 立即先跑一次。 */
  Scheduler.prototype.every = function (interval, fn, opts) {
    if (!isFn(fn)) throw new TypeError('every 需要回呼函式');
    opts = opts || {};
    var handle = this._add({
      kind: 'every', interval: Math.max(0.0001, interval), fn: fn,
      tag: opts.tag || null,
      repeatLeft: isNum(opts.times) ? opts.times : Infinity
    });
    if (opts.immediate) {
      var entry = handle._entry;
      entry.repeatLeft--;
      fn(0);
      if (entry.repeatLeft <= 0) entry.done = true;
    }
    return handle;
  };

  /* tween(target, {x:100, alpha:0}, duration, opts)
   * opts: easing（名稱或函式）、delay、repeat（額外次數，-1 無限）、
   *       yoyo、onUpdate(target, progress)、onComplete、tag。
   * 起始值在 delay 結束、第一次推進時擷取。
   * --------------------------------------------------------------- */
  Scheduler.prototype.tween = function (target, props, duration, opts) {
    if (!target || typeof target !== 'object') {
      throw new TypeError('tween 目標必須是物件');
    }
    opts = opts || {};
    return this._add({
      kind: 'tween',
      target: target,
      props: props || {},
      duration: Math.max(0, duration),
      delay: Math.max(0, opts.delay || 0),
      easing: resolveEasing(opts.easing),
      repeatLeft: isNum(opts.repeat) ? opts.repeat : 0,
      yoyo: !!opts.yoyo,
      reversed: false,
      startValues: null,
      onUpdate: isFn(opts.onUpdate) ? opts.onUpdate : null,
      onComplete: isFn(opts.onComplete) ? opts.onComplete : null,
      tag: opts.tag || null
    });
  };

  Scheduler.prototype.cancelAll = function (tag) {
    var n = 0;
    for (var i = 0; i < this._entries.length; i++) {
      var e = this._entries[i];
      if (e.done || e.cancelled) continue;
      if (tag !== undefined && e.tag !== tag) continue;
      e.cancelled = true;
      n++;
    }
    return n;
  };

  Scheduler.prototype.pause = function () { this.paused = true; return this; };
  Scheduler.prototype.resume = function () { this.paused = false; return this; };
  Scheduler.prototype.setTimeScale = function (scale) {
    this.timeScale = Math.max(0, scale);
    return this;
  };

  Object.defineProperty(Scheduler.prototype, 'count', {
    get: function () {
      var n = 0;
      for (var i = 0; i < this._entries.length; i++) {
        if (!this._entries[i].done && !this._entries[i].cancelled) n++;
      }
      return n;
    }
  });

  Scheduler.prototype.clear = function () {
    this._entries = [];
    return this;
  };

  Scheduler.prototype._updateTween = function (entry, dt) {
    var before = entry.elapsed;
    entry.elapsed += dt;
    if (entry.elapsed < entry.delay) return;
    if (!entry.startValues) {
      entry.startValues = {};
      for (var key in entry.props) {
        if (hasOwn(entry.props, key)) {
          entry.startValues[key] = isNum(entry.target[key]) ? entry.target[key] : 0;
        }
      }
      before = entry.delay;
    }
    var local = entry.elapsed - entry.delay;
    var progress = entry.duration <= 0 ? 1 : clamp(local / entry.duration, 0, 1);
    var eased = entry.easing(entry.reversed ? 1 - progress : progress);
    for (var k in entry.props) {
      if (!hasOwn(entry.props, k)) continue;
      var from = entry.startValues[k];
      var to = entry.props[k];
      if (isNum(from) && isNum(to)) {
        entry.target[k] = lerp(from, to, eased);
      }
    }
    if (entry.onUpdate) entry.onUpdate(entry.target, progress);
    if (progress >= 1) {
      if (entry.repeatLeft !== 0) {
        if (entry.repeatLeft > 0) entry.repeatLeft--;
        entry.elapsed = entry.delay;
        if (entry.yoyo) {
          entry.reversed = !entry.reversed;
        } else {
          entry.startValues = null;
        }
      } else {
        entry.done = true;
        if (entry.onComplete) entry.onComplete(entry.target);
        this.events.emit('tween:complete', entry.target);
      }
    }
  };

  Scheduler.prototype.update = function (dt) {
    if (this.paused || dt <= 0) return 0;
    var scaled = dt * this.timeScale;
    this.time += scaled;
    var fired = 0;
    var snapshot = this._entries.slice();
    for (var i = 0; i < snapshot.length; i++) {
      var entry = snapshot[i];
      if (entry.done || entry.cancelled || entry.paused) continue;
      if (entry.kind === 'tween') {
        this._updateTween(entry, scaled);
        if (entry.done) fired++;
        continue;
      }
      entry.elapsed += scaled;
      /* every 在大 dt 下可連續觸發多次（上限防無限迴圈）。 */
      var guard = 0;
      while (!entry.done && !entry.cancelled &&
             entry.elapsed >= entry.interval && guard < 1000) {
        guard++;
        entry.elapsed -= entry.interval;
        entry.repeatLeft--;
        fired++;
        try {
          entry.fn(entry.interval);
        } catch (err) {
          this.events.emit('error', err, entry);
          if (typeof console !== 'undefined' && console.error) {
            console.error('[engine] 排程回呼錯誤:', err);
          }
        }
        if (entry.repeatLeft <= 0) entry.done = true;
        if (entry.kind === 'after') break;
      }
      if (entry.kind === 'after' && entry.elapsed >= 0 && entry.repeatLeft <= 0) {
        entry.done = true;
      }
    }
    /* 清理已完成 / 已取消項目。 */
    this._entries = this._entries.filter(function (e) {
      return !e.done && !e.cancelled;
    });
    return fired;
  };

  E.Scheduler = Scheduler;
  E.TimerHandle = TimerHandle;

  /* 單一計時器 Timer：手動 update 推進，適合冷卻、蓄力等。 */
  function Timer(duration, opts) {
    opts = opts || {};
    this.duration = Math.max(0, duration);
    this.elapsed = 0;
    this.running = opts.autoStart !== false;
    this.repeat = !!opts.repeat;
    this.onComplete = isFn(opts.onComplete) ? opts.onComplete : null;
    this.onTick = isFn(opts.onTick) ? opts.onTick : null;
    this.firedCount = 0;
  }

  Timer.prototype.update = function (dt) {
    if (!this.running) return false;
    this.elapsed += dt;
    if (this.onTick) this.onTick(this.progress, this.remaining);
    if (this.elapsed >= this.duration) {
      this.firedCount++;
      if (this.onComplete) this.onComplete(this);
      if (this.repeat && this.duration > 0) {
        this.elapsed = this.elapsed % this.duration;
      } else {
        this.elapsed = this.duration;
        this.running = false;
      }
      return true;
    }
    return false;
  };

  Object.defineProperty(Timer.prototype, 'progress', {
    get: function () {
      return this.duration <= 0 ? 1 : clamp(this.elapsed / this.duration, 0, 1);
    }
  });
  Object.defineProperty(Timer.prototype, 'remaining', {
    get: function () { return Math.max(0, this.duration - this.elapsed); }
  });
  Object.defineProperty(Timer.prototype, 'done', {
    get: function () { return !this.running && this.elapsed >= this.duration; }
  });

  Timer.prototype.start = function () { this.running = true; return this; };
  Timer.prototype.pause = function () { this.running = false; return this; };
  Timer.prototype.reset = function (duration) {
    if (isNum(duration)) this.duration = Math.max(0, duration);
    this.elapsed = 0;
    this.running = true;
    return this;
  };

  E.Timer = Timer;

  /* =====================================================================
   * 通用狀態機 StateMachine（簡版；AI 團隊有更豐富版本）
   * states: { 名稱: {enter(ctx,payload,sm), exit, update(dt,ctx,sm),
   *                   transitions: { 事件: '目標' | {target, guard, action} } } }
   * ===================================================================== */

  function StateMachine(opts) {
    opts = opts || {};
    this.context = opts.context || {};
    this._states = {};
    this.current = null;
    this.previous = null;
    this.timeInState = 0;
    this.history = [];
    this._historyLimit = isNum(opts.historyLimit) ? opts.historyLimit : 50;
    this.events = new EventEmitter();
    this.onTransition = isFn(opts.onTransition) ? opts.onTransition : null;
    if (isObj(opts.states)) {
      for (var name in opts.states) {
        if (hasOwn(opts.states, name)) this.addState(name, opts.states[name]);
      }
    }
    if (opts.initial) this._enterInitial(opts.initial, opts.initialPayload);
  }

  StateMachine.prototype.addState = function (name, def) {
    def = def || {};
    this._states[name] = {
      name: name,
      enter: isFn(def.enter) ? def.enter : null,
      exit: isFn(def.exit) ? def.exit : null,
      update: isFn(def.update) ? def.update : null,
      transitions: isObj(def.transitions) ? def.transitions : {}
    };
    return this;
  };

  StateMachine.prototype.addTransition = function (from, event, to, guard, action) {
    if (!this._states[from]) this.addState(from, {});
    this._states[from].transitions[event] = {
      target: to,
      guard: isFn(guard) ? guard : null,
      action: isFn(action) ? action : null
    };
    return this;
  };

  StateMachine.prototype.hasState = function (name) { return !!this._states[name]; };
  StateMachine.prototype.stateNames = function () { return Object.keys(this._states); };
  StateMachine.prototype.is = function (name) { return this.current === name; };

  StateMachine.prototype._enterInitial = function (name, payload) {
    if (!this._states[name]) throw new Error('未知初始狀態：' + name);
    this.current = name;
    this.timeInState = 0;
    var def = this._states[name];
    if (def.enter) def.enter(this.context, payload, this);
    this.events.emit('enter', name, null, payload);
  };

  StateMachine.prototype.can = function (event, payload) {
    if (!this.current) return false;
    var def = this._states[this.current];
    var transition = def ? def.transitions[event] : null;
    if (!transition) return false;
    if (isObj(transition) && transition.guard) {
      return !!transition.guard(this.context, payload, this);
    }
    return true;
  };

  /* 送出事件；成功轉換回傳 true，無此轉換或 guard 擋下回傳 false。 */
  StateMachine.prototype.send = function (event, payload) {
    if (!this.current) return false;
    var def = this._states[this.current];
    var transition = def ? def.transitions[event] : null;
    if (!transition) return false;
    var target = typeof transition === 'string' ? transition : transition.target;
    if (isObj(transition) && transition.guard &&
        !transition.guard(this.context, payload, this)) {
      this.events.emit('blocked', event, this.current, target);
      return false;
    }
    if (isObj(transition) && transition.action) {
      transition.action(this.context, payload, this);
    }
    return this.transitionTo(target, payload, event);
  };

  StateMachine.prototype.transitionTo = function (target, payload, event) {
    if (!this._states[target]) throw new Error('未知目標狀態：' + target);
    var from = this.current;
    if (from && this._states[from] && this._states[from].exit) {
      this._states[from].exit(this.context, payload, this);
    }
    if (from) this.events.emit('exit', from, target, payload);
    this.previous = from;
    this.current = target;
    this.timeInState = 0;
    this.history.push({
      from: from, to: target, event: event || null, at: Date.now()
    });
    if (this.history.length > this._historyLimit) this.history.shift();
    var def = this._states[target];
    if (def.enter) def.enter(this.context, payload, this);
    this.events.emit('enter', target, from, payload);
    this.events.emit('transition', from, target, event, payload);
    if (this.onTransition) this.onTransition(from, target, event, payload);
    return true;
  };

  StateMachine.prototype.update = function (dt) {
    if (!this.current) return;
    this.timeInState += dt;
    var def = this._states[this.current];
    if (def && def.update) def.update(dt, this.context, this);
  };

  StateMachine.prototype.reset = function (initial, payload) {
    this.history = [];
    this.previous = null;
    this.current = null;
    if (initial) this._enterInitial(initial, payload);
    return this;
  };

  E.StateMachine = StateMachine;

  /* =====================================================================
   * Scene 場景
   * 持有 World + 根節點 + Camera2D + Scheduler。
   * 子類別或 opts 回呼覆寫 onEnter/onExit/update/render。
   * ===================================================================== */

  function Scene(name, opts) {
    opts = opts || {};
    this.name = name || opts.name || '場景';
    this.world = opts.world || new World({ name: this.name + ' 世界' });
    this.root = opts.root || new Node2D(this.name + ' 根節點');
    this.camera = opts.camera || new Camera2D(opts.cameraOpts);
    this.scheduler = opts.scheduler || new Scheduler();
    this.events = new EventEmitter();
    this.data = isObj(opts.data) ? opts.data : {};
    this.game = null;
    this.entered = false;
    this.time = 0;
    this._hooks = {
      onEnter: isFn(opts.onEnter) ? opts.onEnter : null,
      onExit: isFn(opts.onExit) ? opts.onExit : null,
      onPause: isFn(opts.onPause) ? opts.onPause : null,
      onResume: isFn(opts.onResume) ? opts.onResume : null,
      update: isFn(opts.update) ? opts.update : null,
      render: isFn(opts.render) ? opts.render : null
    };
  }

  Scene.prototype.onEnter = function (game, data) {
    this.game = game || this.game;
    this.entered = true;
    this.events.emit('enter', data);
    if (this._hooks.onEnter) this._hooks.onEnter(this, game, data);
  };

  Scene.prototype.onExit = function (game) {
    this.entered = false;
    this.events.emit('exit');
    if (this._hooks.onExit) this._hooks.onExit(this, game);
  };

  Scene.prototype.onPause = function () {
    this.events.emit('pause');
    if (this._hooks.onPause) this._hooks.onPause(this);
  };

  Scene.prototype.onResume = function () {
    this.events.emit('resume');
    if (this._hooks.onResume) this._hooks.onResume(this);
  };

  /* 預設更新順序：排程器 → ECS 系統 → 場景圖 → 相機 → 自訂 hook。 */
  Scene.prototype.update = function (dt, game) {
    this.time += dt;
    this.scheduler.update(dt);
    this.world.update(dt, { scene: this, game: game });
    this.root.update(dt, { scene: this, game: game });
    this.camera.update(dt);
    if (this._hooks.update) this._hooks.update(this, dt, game);
  };

  /* 預設渲染：套用相機矩陣後繪製場景圖，再跑 render 階段系統與 hook。
   * opts.useCamera=false 時不套用相機（UI 場景用）。 */
  Scene.prototype.render = function (ctx, alpha, game, opts) {
    opts = opts || {};
    if (ctx && isFn(ctx.save)) {
      ctx.save();
      if (opts.useCamera !== false && isFn(ctx.setTransform)) {
        var m = this.camera.getViewMatrix();
        ctx.setTransform(m.a, m.b, m.c, m.d, m.e, m.f);
      }
      this.root.render(ctx, alpha);
      ctx.restore();
      if (isFn(ctx.setTransform)) ctx.setTransform(1, 0, 0, 1, 0, 0);
    }
    this.world.render(alpha, { scene: this, game: game, ctx: ctx });
    if (this._hooks.render) this._hooks.render(this, ctx, alpha, game);
  };

  /* 建立實體並（預設）掛上 EntityNode 到場景圖。
   * spawn('玩家', {Transform2D:{x:10}}, {tags:['player'], parent: node, node:false})
   * 回傳實體；節點在 entity.node。 */
  Scene.prototype.spawn = function (name, components, opts) {
    opts = opts || {};
    var entity = this.world.createEntity({
      name: name,
      tags: opts.tags || [],
      components: components || {}
    });
    if (opts.node !== false) {
      var node = new EntityNode(entity, {
        syncMode: opts.syncMode || 'entityToNode',
        onRender: isFn(opts.onRender) ? opts.onRender : null
      });
      (opts.parent || this.root).addChild(node);
    }
    return entity;
  };

  Scene.prototype.spawnPrefab = function (prefabName, overrides, opts) {
    opts = opts || {};
    var entity = this.world.spawnPrefab(prefabName, overrides);
    if (opts.node !== false) {
      var node = new EntityNode(entity, {
        onRender: isFn(opts.onRender) ? opts.onRender : null
      });
      (opts.parent || this.root).addChild(node);
    }
    return entity;
  };

  Scene.prototype.despawn = function (entity) {
    return this.world.destroyEntity(entity);
  };

  Scene.prototype.addNode = function (node, parent) {
    (parent || this.root).addChild(node);
    return node;
  };

  Scene.prototype.findNode = function (name) {
    return this.root.findByName(name, true);
  };

  Scene.prototype.query = function () {
    return this.world.query.apply(this.world, arguments);
  };

  Scene.prototype.serialize = function () {
    return {
      format: 'kavalan-scene',
      version: 1,
      name: this.name,
      time: this.time,
      data: deepClone(this.data),
      camera: this.camera.serialize(),
      world: this.world.serialize(),
      root: this.root.serialize()
    };
  };

  Scene.prototype.deserialize = function (data) {
    if (!isObj(data)) throw new Error('場景資料格式不正確');
    this.name = data.name || this.name;
    this.time = isNum(data.time) ? data.time : 0;
    this.data = deepClone(data.data || {});
    if (data.camera) {
      this.camera = new Camera2D(data.camera);
    }
    if (data.world) this.world.deserialize(data.world);
    if (data.root) this.root = Node2D.deserialize(data.root);
    return this;
  };

  Scene.prototype.summary = function () {
    return {
      name: this.name,
      entered: this.entered,
      time: this.time,
      entities: this.world.entityCount(),
      nodes: this.root.descendantCount(),
      camera: { x: this.camera.x, y: this.camera.y, zoom: this.camera.zoom },
      scheduled: this.scheduler.count
    };
  };

  E.Scene = Scene;

  /* =====================================================================
   * SceneManager 場景堆疊
   * push（覆蓋，舊場景 onPause）、pop（回到舊場景 onResume）、
   * replace（取代頂端）。轉場為視覺資料：type/duration/progress，
   * 場景切換立即生效，render 時繪製轉場遮罩（fade/slide）。
   * ===================================================================== */

  var TRANSITION_TYPES = ['none', 'fade', 'slide-left', 'slide-right', 'zoom'];

  function SceneManager(game) {
    this.game = game || null;
    this._stack = [];
    this.events = new EventEmitter();
    this.transition = null;   /* {type, duration, elapsed, from, to, color} */
  }

  SceneManager.TRANSITION_TYPES = TRANSITION_TYPES.slice();

  SceneManager.prototype.current = function () {
    return this._stack.length > 0 ? this._stack[this._stack.length - 1] : null;
  };

  SceneManager.prototype.depth = function () { return this._stack.length; };
  SceneManager.prototype.stackNames = function () {
    return this._stack.map(function (s) { return s.name; });
  };

  SceneManager.prototype._beginTransition = function (from, to, opts) {
    opts = opts || {};
    var type = TRANSITION_TYPES.indexOf(opts.type) !== -1 ? opts.type : 'none';
    var duration = isNum(opts.duration) ? opts.duration : 0.35;
    if (type === 'none' || duration <= 0) {
      this.transition = null;
      return;
    }
    this.transition = {
      type: type,
      duration: duration,
      elapsed: 0,
      from: from ? from.name : null,
      to: to ? to.name : null,
      color: opts.color || '#000000'
    };
    this.events.emit('transition:start', this.transition);
  };

  SceneManager.prototype.push = function (scene, opts) {
    opts = opts || {};
    var previous = this.current();
    if (previous) previous.onPause();
    this._stack.push(scene);
    scene.onEnter(this.game, opts.data);
    this._beginTransition(previous, scene, opts.transition);
    this.events.emit('push', scene, previous);
    return scene;
  };

  SceneManager.prototype.pop = function (opts) {
    opts = opts || {};
    var top = this._stack.pop();
    if (!top) return null;
    top.onExit(this.game);
    var next = this.current();
    if (next) next.onResume();
    this._beginTransition(top, next, opts.transition);
    this.events.emit('pop', top, next);
    return top;
  };

  SceneManager.prototype.replace = function (scene, opts) {
    opts = opts || {};
    var top = this._stack.pop();
    if (top) top.onExit(this.game);
    this._stack.push(scene);
    scene.onEnter(this.game, opts.data);
    this._beginTransition(top, scene, opts.transition);
    this.events.emit('replace', scene, top);
    return scene;
  };

  SceneManager.prototype.clear = function () {
    while (this._stack.length > 0) {
      var top = this._stack.pop();
      top.onExit(this.game);
    }
    this.transition = null;
    this.events.emit('clear');
    return this;
  };

  /* 轉場進度 0..1（無轉場回傳 1）；遮罩不透明度為三角波。 */
  SceneManager.prototype.transitionProgress = function () {
    if (!this.transition) return 1;
    return clamp(this.transition.elapsed / this.transition.duration, 0, 1);
  };

  SceneManager.prototype.transitionAlpha = function () {
    if (!this.transition) return 0;
    var p = this.transitionProgress();
    return p < 0.5 ? p * 2 : (1 - p) * 2;
  };

  SceneManager.prototype.update = function (dt) {
    if (this.transition) {
      this.transition.elapsed += dt;
      if (this.transition.elapsed >= this.transition.duration) {
        var finished = this.transition;
        this.transition = null;
        this.events.emit('transition:end', finished);
      }
    }
    var scene = this.current();
    if (scene) scene.update(dt, this.game);
  };

  SceneManager.prototype.render = function (ctx, alpha) {
    var scene = this.current();
    if (scene) scene.render(ctx, alpha, this.game);
    if (ctx && this.transition && isFn(ctx.fillRect)) {
      var width = this.game ? this.game.width : 960;
      var height = this.game ? this.game.height : 540;
      var progress = this.transitionProgress();
      ctx.save();
      if (isFn(ctx.setTransform)) ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.fillStyle = this.transition.color;
      if (this.transition.type === 'fade' || this.transition.type === 'zoom') {
        ctx.globalAlpha = this.transitionAlpha();
        ctx.fillRect(0, 0, width, height);
      } else if (this.transition.type === 'slide-left') {
        ctx.globalAlpha = 1;
        ctx.fillRect(width * (1 - progress * 2), 0, width, height);
      } else if (this.transition.type === 'slide-right') {
        ctx.globalAlpha = 1;
        ctx.fillRect(width * (progress * 2 - 1), 0, width, height);
      }
      ctx.restore();
    }
  };

  E.SceneManager = SceneManager;

  /* =====================================================================
   * AssetManager 資產管理
   * 支援程序化資產（generator 函式，同步或 Promise）、瀏覽器圖片/音訊
   * （守衛）、JSON/文字 fetch（守衛）、快取與參照計數、清單批次載入
   * 與進度回呼、佔位圖生成（headless 回傳描述物件）。
   * 資產狀態：registered → loading → loaded / error
   * ===================================================================== */

  var PLACEHOLDER_PALETTE = [
    '#e4572e', '#17bebb', '#ffc914', '#76b041', '#5e60ce',
    '#ef476f', '#118ab2', '#06d6a0', '#9b5de5', '#f15bb5'
  ];

  function AssetManager(opts) {
    opts = opts || {};
    this.basePath = opts.basePath || '';
    this._entries = {};   /* key -> entry */
    this.events = new EventEmitter();
    this.stats = { loaded: 0, failed: 0, cacheHits: 0, generated: 0 };
  }

  AssetManager.prototype._resolveUrl = function (url) {
    if (!url) return url;
    if (/^(https?:|data:|blob:|\/)/.test(url)) return url;
    return this.basePath + url;
  };

  /* register(key, {type, url, generator, meta}) 或 register(key, generatorFn) */
  AssetManager.prototype.register = function (key, def) {
    if (!key) throw new TypeError('資產 key 不可為空');
    if (isFn(def)) def = { type: 'procedural', generator: def };
    def = def || {};
    var existing = this._entries[key];
    this._entries[key] = {
      key: key,
      type: def.type || (def.generator ? 'procedural' : 'unknown'),
      url: def.url ? this._resolveUrl(def.url) : null,
      generator: isFn(def.generator) ? def.generator : null,
      meta: isObj(def.meta) ? def.meta : {},
      state: existing && existing.state === 'loaded' ? 'loaded' : 'registered',
      asset: existing ? existing.asset : null,
      error: null,
      refcount: existing ? existing.refcount : 0,
      loadCount: existing ? existing.loadCount : 0
    };
    return this._entries[key];
  };

  AssetManager.prototype.registerGenerator = function (key, generator, meta) {
    return this.register(key, { type: 'procedural', generator: generator, meta: meta });
  };

  AssetManager.prototype.has = function (key) { return !!this._entries[key]; };

  AssetManager.prototype.isLoaded = function (key) {
    var e = this._entries[key];
    return !!e && e.state === 'loaded';
  };

  AssetManager.prototype.getEntry = function (key) {
    var e = this._entries[key];
    if (!e) return null;
    return {
      key: e.key, type: e.type, url: e.url, state: e.state,
      refcount: e.refcount, loadCount: e.loadCount,
      error: e.error ? String(e.error.message || e.error) : null,
      meta: deepClone(e.meta)
    };
  };

  AssetManager.prototype.list = function () {
    var out = [];
    for (var key in this._entries) {
      if (hasOwn(this._entries, key)) out.push(this.getEntry(key));
    }
    return out;
  };

  /* 取得資產；未載入時回傳佔位資產（不拋錯，渲染不中斷）。 */
  AssetManager.prototype.get = function (key) {
    var e = this._entries[key];
    if (e && e.state === 'loaded') {
      this.stats.cacheHits++;
      return e.asset;
    }
    return this.generatePlaceholder(key, e ? e.meta : {});
  };

  AssetManager.prototype.acquire = function (key) {
    var e = this._entries[key];
    if (e) e.refcount++;
    return this.get(key);
  };

  AssetManager.prototype.release = function (key) {
    var e = this._entries[key];
    if (!e) return false;
    e.refcount = Math.max(0, e.refcount - 1);
    return true;
  };

  /* 卸載資產（refcount > 0 且未 force 時拒絕）。 */
  AssetManager.prototype.unload = function (key, force) {
    var e = this._entries[key];
    if (!e) return false;
    if (e.refcount > 0 && !force) return false;
    e.asset = null;
    e.state = 'registered';
    e.error = null;
    e.refcount = 0;
    this.events.emit('unloaded', key);
    return true;
  };

  AssetManager.prototype.clear = function (force) {
    var n = 0;
    for (var key in this._entries) {
      if (hasOwn(this._entries, key) && this.unload(key, force)) n++;
    }
    return n;
  };

  /* 佔位資產：瀏覽器中產生棋盤格 canvas，headless 產生描述物件。 */
  AssetManager.prototype.generatePlaceholder = function (key, opts) {
    opts = opts || {};
    var width = isNum(opts.width) ? opts.width : 64;
    var height = isNum(opts.height) ? opts.height : 64;
    var hash = parseInt(fnv1a(String(key)).slice(0, 6), 16);
    var color = opts.color || PLACEHOLDER_PALETTE[hash % PLACEHOLDER_PALETTE.length];
    var label = opts.label || String(key);
    if (typeof document !== 'undefined' && document &&
        isFn(document.createElement)) {
      try {
        var canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        var ctx = isFn(canvas.getContext) ? canvas.getContext('2d') : null;
        if (ctx) {
          var cell = Math.max(4, Math.floor(Math.min(width, height) / 4));
          for (var y = 0; y < height; y += cell) {
            for (var x = 0; x < width; x += cell) {
              var dark = ((x / cell + y / cell) % 2) === 0;
              ctx.fillStyle = dark ? color : '#22262e';
              ctx.fillRect(x, y, cell, cell);
            }
          }
          ctx.fillStyle = 'rgba(255,255,255,0.92)';
          ctx.font = 'bold ' + Math.max(9, Math.floor(height / 5)) + 'px sans-serif';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(label.slice(0, 12), width / 2, height / 2);
        }
        canvas.__placeholder = true;
        canvas.__key = key;
        return canvas;
      } catch (err) {
        /* 落入描述物件路徑 */
      }
    }
    return {
      placeholder: true,
      key: key,
      width: width,
      height: height,
      color: color,
      label: label
    };
  };

  AssetManager.prototype._loadImage = function (entry) {
    var self = this;
    return new Promise(function (resolve, reject) {
      if (typeof Image === 'undefined') {
        resolve(self.generatePlaceholder(entry.key, entry.meta));
        return;
      }
      var img = new Image();
      img.onload = function () { resolve(img); };
      img.onerror = function () {
        reject(new Error('圖片載入失敗：' + entry.url));
      };
      img.src = entry.url;
    });
  };

  AssetManager.prototype._loadAudio = function (entry) {
    var self = this;
    return new Promise(function (resolve, reject) {
      if (typeof Audio === 'undefined') {
        resolve({
          placeholder: true, key: entry.key, type: 'audio',
          url: entry.url, duration: 0
        });
        return;
      }
      var audio = new Audio();
      audio.preload = 'auto';
      audio.oncanplaythrough = function () { resolve(audio); };
      audio.onerror = function () {
        reject(new Error('音訊載入失敗：' + entry.url));
      };
      audio.src = entry.url;
      if (isFn(audio.load)) audio.load();
      /* 部分瀏覽器不觸發 canplaythrough 時的保險逾時。 */
      if (typeof setTimeout !== 'undefined') {
        setTimeout(function () { resolve(audio); }, 4000);
      }
      void self;
    });
  };

  AssetManager.prototype._loadFetch = function (entry) {
    if (typeof fetch === 'undefined') {
      return Promise.reject(new Error('此環境不支援 fetch：' + entry.url));
    }
    return fetch(entry.url).then(function (res) {
      if (!res.ok) throw new Error('HTTP ' + res.status + '：' + entry.url);
      return entry.type === 'json' ? res.json() : res.text();
    });
  };

  /* 載入單一資產（Promise）。已載入直接回傳快取。
   * opts.fallbackToPlaceholder=true 時失敗改回傳佔位資產而非 reject。 */
  AssetManager.prototype.load = function (key, opts) {
    opts = opts || {};
    var entry = this._entries[key];
    if (!entry) {
      if (opts.def) entry = this.register(key, opts.def);
      else return Promise.reject(new Error('未註冊的資產：' + key));
    }
    if (entry.state === 'loaded' && !opts.force) {
      this.stats.cacheHits++;
      return Promise.resolve(entry.asset);
    }
    if (entry.state === 'loading' && entry._promise) return entry._promise;
    entry.state = 'loading';
    entry.error = null;
    entry.loadCount++;
    var self = this;
    var work;
    try {
      if (entry.generator) {
        work = Promise.resolve(entry.generator(key, entry.meta, self));
        this.stats.generated++;
      } else if (entry.type === 'image') {
        work = this._loadImage(entry);
      } else if (entry.type === 'audio') {
        work = this._loadAudio(entry);
      } else if (entry.type === 'json' || entry.type === 'text') {
        work = this._loadFetch(entry);
      } else if (entry.url) {
        work = this._loadFetch(entry);
      } else {
        work = Promise.resolve(this.generatePlaceholder(key, entry.meta));
      }
    } catch (err) {
      work = Promise.reject(err);
    }
    entry._promise = work.then(function (asset) {
      entry.asset = asset;
      entry.state = 'loaded';
      entry._promise = null;
      self.stats.loaded++;
      self.events.emit('loaded', key, asset);
      return asset;
    }, function (err) {
      entry.state = 'error';
      entry.error = err;
      entry._promise = null;
      self.stats.failed++;
      self.events.emit('error', key, err);
      if (opts.fallbackToPlaceholder) {
        entry.asset = self.generatePlaceholder(key, entry.meta);
        entry.state = 'loaded';
        return entry.asset;
      }
      throw err;
    });
    return entry._promise;
  };

  AssetManager.prototype.loadImage = function (key, url, meta) {
    this.register(key, { type: 'image', url: url, meta: meta });
    return this.load(key, { fallbackToPlaceholder: true });
  };

  AssetManager.prototype.loadAudio = function (key, url, meta) {
    this.register(key, { type: 'audio', url: url, meta: meta });
    return this.load(key, { fallbackToPlaceholder: true });
  };

  /* 批次載入；onProgress({loaded, total, key, ratio}) 每完成一項呼叫。
   * 單項失敗不中斷整批，結果 {assets:{}, errors:{}}。 */
  AssetManager.prototype.loadMany = function (keys, onProgress) {
    var self = this;
    var total = keys.length;
    var loaded = 0;
    var assets = {};
    var errors = {};
    var chain = Promise.resolve();
    keys.forEach(function (key) {
      chain = chain.then(function () {
        return self.load(key).then(function (asset) {
          assets[key] = asset;
        }, function (err) {
          errors[key] = err;
        }).then(function () {
          loaded++;
          var info = {
            loaded: loaded, total: total, key: key,
            ratio: total > 0 ? loaded / total : 1
          };
          self.events.emit('progress', info);
          if (isFn(onProgress)) onProgress(info);
        });
      });
    });
    return chain.then(function () {
      self.events.emit('batch:complete', { assets: assets, errors: errors });
      return { assets: assets, errors: errors };
    });
  };

  /* 清單格式：{assets:[{key,type,url,meta}]} 或 {key:{type,url}} 對照表。
   * generator 無法序列化，清單僅支援 url 型資產與已註冊的 generator。 */
  AssetManager.prototype.loadManifest = function (manifest, onProgress) {
    var items = [];
    if (isObj(manifest) && isArr(manifest.assets)) {
      items = manifest.assets;
    } else if (isObj(manifest)) {
      for (var key in manifest) {
        if (hasOwn(manifest, key) && isObj(manifest[key])) {
          var item = deepClone(manifest[key]);
          item.key = key;
          items.push(item);
        }
      }
    } else {
      return Promise.reject(new Error('資產清單格式不正確'));
    }
    var keys = [];
    for (var i = 0; i < items.length; i++) {
      var def = items[i];
      if (!def.key) continue;
      if (!this._entries[def.key] || def.url || def.type) {
        this.register(def.key, def);
      }
      keys.push(def.key);
    }
    return this.loadMany(keys, onProgress);
  };

  AssetManager.prototype.summary = function () {
    var counts = { registered: 0, loading: 0, loaded: 0, error: 0 };
    var totalRefs = 0;
    for (var key in this._entries) {
      if (!hasOwn(this._entries, key)) continue;
      var e = this._entries[key];
      counts[e.state] = (counts[e.state] || 0) + 1;
      totalRefs += e.refcount;
    }
    return {
      total: Object.keys(this._entries).length,
      states: counts,
      totalRefs: totalRefs,
      stats: deepClone(this.stats)
    };
  };

  E.AssetManager = AssetManager;

  /* =====================================================================
   * 存檔系統 Save
   * 信封格式：{format:'kavalan-save', version, savedAt, meta, checksum, data}
   * checksum 對 data 的 JSON 字串計算，竄改/損壞會在 deserialize 拋錯。
   * 遷移：registerMigration(fromVersion, fn) 將資料由 from 升至 from+1。
   * 插槽儲存：優先 KOS.storage，否則記憶體（headless / 測試）。
   * ===================================================================== */

  function SaveManager(opts) {
    opts = opts || {};
    this.prefix = opts.prefix || E.config.get('savePrefix', 'engine-save:');
    this.currentVersion = isNum(opts.version) ? opts.version : 1;
    this._migrations = {};    /* fromVersion -> fn(data) -> data */
    this._memory = {};
    this.events = new EventEmitter();
  }

  SaveManager.prototype._storage = function () {
    var s = KOS.storage;
    if (s && isFn(s.get) && isFn(s.set) && isFn(s.remove)) return s;
    return null;
  };

  SaveManager.prototype._readRaw = function (key) {
    var storage = this._storage();
    if (storage) {
      var value = storage.get(this.prefix + key, null);
      return value === undefined ? null : value;
    }
    return hasOwn(this._memory, key) ? this._memory[key] : null;
  };

  SaveManager.prototype._writeRaw = function (key, value) {
    var storage = this._storage();
    if (storage) return storage.set(this.prefix + key, value) !== false;
    this._memory[key] = value;
    return true;
  };

  SaveManager.prototype._removeRaw = function (key) {
    var storage = this._storage();
    if (storage) storage.remove(this.prefix + key);
    delete this._memory[key];
  };

  SaveManager.prototype.checksum = function (data) {
    return checksum(JSON.stringify(data));
  };

  /* serialize(state, version?, meta?) → JSON 字串 */
  SaveManager.prototype.serialize = function (state, version, meta) {
    var envelope = {
      format: 'kavalan-save',
      version: isNum(version) ? version : this.currentVersion,
      savedAt: new Date().toISOString(),
      meta: isObj(meta) ? meta : {},
      checksum: this.checksum(state),
      data: state
    };
    return JSON.stringify(envelope);
  };

  SaveManager.prototype.registerMigration = function (fromVersion, fn) {
    if (!isFn(fn)) throw new TypeError('遷移函式必須是函式');
    this._migrations[fromVersion] = fn;
    return this;
  };

  SaveManager.prototype.migrationVersions = function () {
    return Object.keys(this._migrations).map(Number).sort(function (a, b) {
      return a - b;
    });
  };

  /* 將 data 由 fromVersion 逐步遷移至 toVersion；缺遷移步驟時拋錯。 */
  SaveManager.prototype.migrate = function (data, fromVersion, toVersion) {
    var version = fromVersion;
    var current = deepClone(data);
    while (version < toVersion) {
      var fn = this._migrations[version];
      if (!fn) {
        throw new Error('缺少存檔遷移步驟：版本 ' + version + ' → ' + (version + 1));
      }
      current = fn(current);
      version++;
      this.events.emit('migrated', version - 1, version);
    }
    return current;
  };

  /* deserialize(json, opts{targetVersion}) → data（已驗證、已遷移）
   * 亦接受裸資料物件（無信封時視為 version 0 直接回傳/遷移）。 */
  SaveManager.prototype.deserialize = function (json, opts) {
    opts = opts || {};
    var envelope = json;
    if (typeof json === 'string') {
      try {
        envelope = JSON.parse(json);
      } catch (err) {
        throw new Error('存檔不是合法的 JSON');
      }
    }
    var target = isNum(opts.targetVersion) ? opts.targetVersion : this.currentVersion;
    if (!isObj(envelope) || envelope.format !== 'kavalan-save') {
      /* 裸資料：以版本 0 處理。 */
      if (target > 0 && this._migrations[0]) {
        return this.migrate(envelope, 0, target);
      }
      return envelope;
    }
    if (envelope.checksum !== this.checksum(envelope.data)) {
      throw new Error('存檔校驗失敗，資料可能已損壞或被竄改');
    }
    var version = isNum(envelope.version) ? envelope.version : 0;
    if (version > target) {
      throw new Error('存檔版本 ' + version + ' 比目前支援的 ' + target +
        ' 新，請更新遊戲');
    }
    if (version < target) {
      return this.migrate(envelope.data, version, target);
    }
    return envelope.data;
  };

  /* 僅驗證不拋錯：回傳 {ok, version, savedAt, error}。 */
  SaveManager.prototype.verify = function (json) {
    try {
      var envelope = typeof json === 'string' ? JSON.parse(json) : json;
      if (!isObj(envelope) || envelope.format !== 'kavalan-save') {
        return { ok: false, error: '不是 kavalan-save 格式' };
      }
      var ok = envelope.checksum === this.checksum(envelope.data);
      return {
        ok: ok,
        version: envelope.version,
        savedAt: envelope.savedAt,
        meta: envelope.meta || {},
        error: ok ? null : '校驗碼不符'
      };
    } catch (err) {
      return { ok: false, error: String(err.message || err) };
    }
  };

  /* ---------------- 插槽 ---------------- */

  SaveManager.prototype._indexKey = function () { return '__index__'; };

  SaveManager.prototype._readIndex = function () {
    var index = this._readRaw(this._indexKey());
    return isObj(index) ? index : {};
  };

  SaveManager.prototype._writeIndex = function (index) {
    this._writeRaw(this._indexKey(), index);
  };

  SaveManager.prototype.slotSave = function (slot, state, opts) {
    opts = opts || {};
    var json = this.serialize(state, opts.version, opts.meta);
    var ok = this._writeRaw('slot:' + slot, json);
    var index = this._readIndex();
    index[slot] = {
      savedAt: new Date().toISOString(),
      version: isNum(opts.version) ? opts.version : this.currentVersion,
      meta: isObj(opts.meta) ? opts.meta : {},
      size: json.length
    };
    this._writeIndex(index);
    this.events.emit('slot:saved', slot, index[slot]);
    return ok;
  };

  /* 插槽不存在回傳 null；損壞則拋錯（呼叫端可 catch 後提示玩家）。 */
  SaveManager.prototype.slotLoad = function (slot, opts) {
    var raw = this._readRaw('slot:' + slot);
    if (raw === null || raw === undefined) return null;
    var data = this.deserialize(raw, opts);
    this.events.emit('slot:loaded', slot);
    return data;
  };

  SaveManager.prototype.slotExists = function (slot) {
    return this._readRaw('slot:' + slot) !== null;
  };

  SaveManager.prototype.slotDelete = function (slot) {
    var existed = this.slotExists(slot);
    this._removeRaw('slot:' + slot);
    var index = this._readIndex();
    delete index[slot];
    this._writeIndex(index);
    if (existed) this.events.emit('slot:deleted', slot);
    return existed;
  };

  SaveManager.prototype.slotList = function () {
    var index = this._readIndex();
    var out = [];
    for (var slot in index) {
      if (!hasOwn(index, slot)) continue;
      if (!this.slotExists(slot)) continue;
      out.push({
        slot: slot,
        savedAt: index[slot].savedAt,
        version: index[slot].version,
        meta: index[slot].meta || {},
        size: index[slot].size || 0,
        sizeText: formatBytes(index[slot].size || 0)
      });
    }
    out.sort(function (p, q) {
      return String(q.savedAt).localeCompare(String(p.savedAt));
    });
    return out;
  };

  SaveManager.prototype.slotMeta = function (slot) {
    var index = this._readIndex();
    return index[slot] ? deepClone(index[slot]) : null;
  };

  /* ---------------- 匯出 / 匯入字串（分享存檔） ---------------- */

  SaveManager.prototype.exportString = function (state, version, meta) {
    var json = this.serialize(state, version, meta);
    if (typeof btoa !== 'undefined') {
      return btoa(unescape(encodeURIComponent(json)));
    }
    if (typeof Buffer !== 'undefined') {
      return Buffer.from(json, 'utf8').toString('base64');
    }
    return json;
  };

  SaveManager.prototype.importString = function (str, opts) {
    var json = str;
    try {
      if (typeof atob !== 'undefined') {
        json = decodeURIComponent(escape(atob(str)));
      } else if (typeof Buffer !== 'undefined') {
        json = Buffer.from(str, 'base64').toString('utf8');
      }
    } catch (err) {
      json = str;   /* 可能本來就是 JSON 字串 */
    }
    return this.deserialize(json, opts);
  };

  /* 自動存檔器：update(dt) 累計，間隔到時呼叫 getState 並寫入插槽。 */
  SaveManager.prototype.createAutosaver = function (opts) {
    opts = opts || {};
    var self = this;
    var autosaver = {
      slot: opts.slot || 'autosave',
      interval: isNum(opts.interval) ? opts.interval : 60,
      elapsed: 0,
      enabled: true,
      saveCount: 0,
      getState: isFn(opts.getState) ? opts.getState : function () { return {}; },
      update: function (dt) {
        if (!autosaver.enabled) return false;
        autosaver.elapsed += dt;
        if (autosaver.elapsed >= autosaver.interval) {
          autosaver.elapsed = 0;
          return autosaver.saveNow();
        }
        return false;
      },
      saveNow: function () {
        var state = autosaver.getState();
        if (state === null || state === undefined) return false;
        self.slotSave(autosaver.slot, state, { meta: { autosave: true } });
        autosaver.saveCount++;
        return true;
      },
      stop: function () { autosaver.enabled = false; },
      start: function () { autosaver.enabled = true; }
    };
    return autosaver;
  };

  E.SaveManager = SaveManager;
  E.save = new SaveManager();

  /* =====================================================================
   * 關卡格式 Level
   * 純資料物件：{format, version, name, width, height, tileSize,
   *   layers:[{name,type:'tile',visible,opacity,properties,data:[扁平陣列]}],
   *   entities:[{id,type,x,y,properties}], properties:{}}
   * tile 座標以格為單位；entity 座標亦以格為單位（可為小數）。
   * ===================================================================== */

  var levelApi = {};

  function makeTileLayer(name, width, height, fill) {
    var data = new Array(width * height);
    for (var i = 0; i < data.length; i++) data[i] = fill || 0;
    return {
      name: name,
      type: 'tile',
      visible: true,
      opacity: 1,
      properties: {},
      data: data
    };
  }

  levelApi.create = function (width, height, tileSize, opts) {
    opts = opts || {};
    width = Math.max(1, Math.floor(width) || 1);
    height = Math.max(1, Math.floor(height) || 1);
    var level = {
      format: 'kavalan-level',
      version: 1,
      name: opts.name || '未命名關卡',
      width: width,
      height: height,
      tileSize: isNum(tileSize) && tileSize > 0 ? tileSize : 32,
      layers: [],
      entities: [],
      properties: isObj(opts.properties) ? deepClone(opts.properties) : {},
      nextEntityId: 1
    };
    var layerNames = isArr(opts.layers) && opts.layers.length > 0
      ? opts.layers : ['地面'];
    for (var i = 0; i < layerNames.length; i++) {
      level.layers.push(makeTileLayer(layerNames[i], width, height, 0));
    }
    return level;
  };

  levelApi.getLayer = function (level, layerRef) {
    if (isObj(layerRef) && isArr(layerRef.data)) return layerRef;
    if (isNum(layerRef)) return level.layers[layerRef] || null;
    for (var i = 0; i < level.layers.length; i++) {
      if (level.layers[i].name === layerRef) return level.layers[i];
    }
    return null;
  };

  levelApi.addLayer = function (level, name, fill) {
    var layer = makeTileLayer(name || ('圖層' + (level.layers.length + 1)),
      level.width, level.height, fill || 0);
    level.layers.push(layer);
    return layer;
  };

  levelApi.removeLayer = function (level, layerRef) {
    var layer = levelApi.getLayer(level, layerRef);
    if (!layer) return false;
    var idx = level.layers.indexOf(layer);
    if (idx === -1) return false;
    level.layers.splice(idx, 1);
    return true;
  };

  levelApi.inBounds = function (level, x, y) {
    return x >= 0 && y >= 0 && x < level.width && y < level.height;
  };

  levelApi.getTile = function (level, layerRef, x, y) {
    var layer = levelApi.getLayer(level, layerRef);
    if (!layer || !levelApi.inBounds(level, x, y)) return 0;
    return layer.data[y * level.width + x];
  };

  levelApi.setTile = function (level, layerRef, x, y, value) {
    var layer = levelApi.getLayer(level, layerRef);
    if (!layer || !levelApi.inBounds(level, x, y)) return false;
    layer.data[y * level.width + x] = value;
    return true;
  };

  levelApi.fillLayer = function (level, layerRef, value) {
    var layer = levelApi.getLayer(level, layerRef);
    if (!layer) return false;
    for (var i = 0; i < layer.data.length; i++) layer.data[i] = value;
    return true;
  };

  levelApi.fillRect = function (level, layerRef, x, y, width, height, value) {
    var n = 0;
    for (var dy = 0; dy < height; dy++) {
      for (var dx = 0; dx < width; dx++) {
        if (levelApi.setTile(level, layerRef, x + dx, y + dy, value)) n++;
      }
    }
    return n;
  };

  levelApi.strokeRect = function (level, layerRef, x, y, width, height, value) {
    var n = 0;
    var dx, dy;
    for (dx = 0; dx < width; dx++) {
      if (levelApi.setTile(level, layerRef, x + dx, y, value)) n++;
      if (levelApi.setTile(level, layerRef, x + dx, y + height - 1, value)) n++;
    }
    for (dy = 1; dy < height - 1; dy++) {
      if (levelApi.setTile(level, layerRef, x, y + dy, value)) n++;
      if (levelApi.setTile(level, layerRef, x + width - 1, y + dy, value)) n++;
    }
    return n;
  };

  /* 洪水填滿（四方向），回傳變更格數。 */
  levelApi.floodFill = function (level, layerRef, startX, startY, value) {
    var layer = levelApi.getLayer(level, layerRef);
    if (!layer || !levelApi.inBounds(level, startX, startY)) return 0;
    var target = levelApi.getTile(level, layer, startX, startY);
    if (target === value) return 0;
    var stack = [[startX, startY]];
    var changed = 0;
    while (stack.length > 0) {
      var cell = stack.pop();
      var x = cell[0], y = cell[1];
      if (!levelApi.inBounds(level, x, y)) continue;
      if (levelApi.getTile(level, layer, x, y) !== target) continue;
      levelApi.setTile(level, layer, x, y, value);
      changed++;
      stack.push([x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]);
    }
    return changed;
  };

  /* 調整尺寸，保留左上對齊的既有資料。 */
  levelApi.resize = function (level, newWidth, newHeight) {
    newWidth = Math.max(1, Math.floor(newWidth));
    newHeight = Math.max(1, Math.floor(newHeight));
    for (var l = 0; l < level.layers.length; l++) {
      var layer = level.layers[l];
      var data = new Array(newWidth * newHeight);
      var i;
      for (i = 0; i < data.length; i++) data[i] = 0;
      var copyW = Math.min(level.width, newWidth);
      var copyH = Math.min(level.height, newHeight);
      for (var y = 0; y < copyH; y++) {
        for (var x = 0; x < copyW; x++) {
          data[y * newWidth + x] = layer.data[y * level.width + x];
        }
      }
      layer.data = data;
    }
    level.width = newWidth;
    level.height = newHeight;
    return level;
  };

  levelApi.findTiles = function (level, layerRef, value) {
    var layer = levelApi.getLayer(level, layerRef);
    var out = [];
    if (!layer) return out;
    for (var y = 0; y < level.height; y++) {
      for (var x = 0; x < level.width; x++) {
        if (layer.data[y * level.width + x] === value) out.push({ x: x, y: y });
      }
    }
    return out;
  };

  levelApi.countTiles = function (level, layerRef) {
    var layer = levelApi.getLayer(level, layerRef);
    var counts = {};
    if (!layer) return counts;
    for (var i = 0; i < layer.data.length; i++) {
      var v = layer.data[i];
      counts[v] = (counts[v] || 0) + 1;
    }
    return counts;
  };

  /* 鄰居位元遮罩（autotile 用）：上=1 右=2 下=4 左=8；
   * opts.diagonals 時加上 右上=16 右下=32 左下=64 左上=128。
   * predicate(value) 決定是否視為同類（預設與中心相同且非 0）。 */
  levelApi.neighborMask = function (level, layerRef, x, y, opts) {
    opts = opts || {};
    var center = levelApi.getTile(level, layerRef, x, y);
    var predicate = isFn(opts.predicate)
      ? opts.predicate
      : function (v) { return v === center && v !== 0; };
    function matches(dx, dy) {
      if (!levelApi.inBounds(level, x + dx, y + dy)) {
        return !!opts.outOfBoundsAsMatch;
      }
      return predicate(levelApi.getTile(level, layerRef, x + dx, y + dy));
    }
    var mask = 0;
    if (matches(0, -1)) mask |= 1;
    if (matches(1, 0)) mask |= 2;
    if (matches(0, 1)) mask |= 4;
    if (matches(-1, 0)) mask |= 8;
    if (opts.diagonals) {
      if (matches(1, -1)) mask |= 16;
      if (matches(1, 1)) mask |= 32;
      if (matches(-1, 1)) mask |= 64;
      if (matches(-1, -1)) mask |= 128;
    }
    return mask;
  };

  /* ---------------- 關卡實體 ---------------- */

  levelApi.addEntity = function (level, type, x, y, properties) {
    var entity = {
      id: level.nextEntityId++,
      type: type,
      x: x, y: y,
      properties: isObj(properties) ? deepClone(properties) : {}
    };
    level.entities.push(entity);
    return entity;
  };

  levelApi.removeEntity = function (level, id) {
    for (var i = 0; i < level.entities.length; i++) {
      if (level.entities[i].id === id) {
        level.entities.splice(i, 1);
        return true;
      }
    }
    return false;
  };

  levelApi.entitiesAt = function (level, x, y) {
    return level.entities.filter(function (e) {
      return Math.floor(e.x) === x && Math.floor(e.y) === y;
    });
  };

  levelApi.entitiesOfType = function (level, type) {
    return level.entities.filter(function (e) { return e.type === type; });
  };

  /* 格座標 ↔ 世界座標（tileSize 換算，格中心對齊）。 */
  levelApi.tileToWorld = function (level, x, y) {
    return {
      x: (x + 0.5) * level.tileSize,
      y: (y + 0.5) * level.tileSize
    };
  };

  levelApi.worldToTile = function (level, worldX, worldY) {
    return {
      x: Math.floor(worldX / level.tileSize),
      y: Math.floor(worldY / level.tileSize)
    };
  };

  levelApi.clone = function (level) {
    return deepClone(level);
  };

  /* ---------------- 序列化 / 驗證 ---------------- */

  levelApi.serialize = function (level) {
    return JSON.stringify(level);
  };

  levelApi.deserialize = function (json) {
    var level = typeof json === 'string' ? JSON.parse(json) : deepClone(json);
    var errors = levelApi.validate(level);
    if (errors.length > 0) {
      throw new Error('關卡資料不合法：' + errors.join('；'));
    }
    if (!isNum(level.nextEntityId)) {
      var maxId = 0;
      for (var i = 0; i < level.entities.length; i++) {
        maxId = Math.max(maxId, level.entities[i].id || 0);
      }
      level.nextEntityId = maxId + 1;
    }
    return level;
  };

  /* validate 回傳錯誤字串陣列（空陣列 = 合法）。 */
  levelApi.validate = function (level) {
    return levelApi.validateDetailed(level).errors;
  };

  levelApi.validateDetailed = function (level) {
    var errors = [];
    var warnings = [];
    if (!isObj(level)) {
      return { ok: false, errors: ['關卡必須是物件'], warnings: warnings };
    }
    if (level.format !== 'kavalan-level') {
      warnings.push('format 不是 kavalan-level（目前：' + level.format + '）');
    }
    if (!isNum(level.width) || level.width <= 0) errors.push('width 必須大於 0');
    if (!isNum(level.height) || level.height <= 0) errors.push('height 必須大於 0');
    if (!isNum(level.tileSize) || level.tileSize <= 0) {
      errors.push('tileSize 必須大於 0');
    }
    if (!isArr(level.layers) || level.layers.length === 0) {
      errors.push('至少需要一個圖層');
    } else {
      var seenNames = {};
      for (var i = 0; i < level.layers.length; i++) {
        var layer = level.layers[i];
        var label = '圖層[' + i + ']' + (layer.name ? '「' + layer.name + '」' : '');
        if (!layer.name) errors.push(label + ' 缺少名稱');
        if (seenNames[layer.name]) warnings.push(label + ' 名稱重複');
        seenNames[layer.name] = true;
        if (!isArr(layer.data)) {
          errors.push(label + ' data 必須是陣列');
        } else if (isNum(level.width) && isNum(level.height) &&
                   layer.data.length !== level.width * level.height) {
          errors.push(label + ' data 長度 ' + layer.data.length +
            ' 與 width*height ' + (level.width * level.height) + ' 不符');
        }
        if (isNum(layer.opacity) && (layer.opacity < 0 || layer.opacity > 1)) {
          warnings.push(label + ' opacity 超出 0..1');
        }
      }
    }
    if (!isArr(level.entities)) {
      errors.push('entities 必須是陣列');
    } else {
      var seenIds = {};
      for (var j = 0; j < level.entities.length; j++) {
        var e = level.entities[j];
        var eLabel = '實體[' + j + ']' + (e.type ? '「' + e.type + '」' : '');
        if (!e.type) errors.push(eLabel + ' 缺少 type');
        if (!isNum(e.x) || !isNum(e.y)) {
          errors.push(eLabel + ' 座標必須是數字');
        } else if (isNum(level.width) && isNum(level.height) &&
                   (e.x < 0 || e.y < 0 || e.x >= level.width || e.y >= level.height)) {
          warnings.push(eLabel + ' 座標 (' + e.x + ',' + e.y + ') 超出關卡範圍');
        }
        if (e.id !== undefined) {
          if (seenIds[e.id]) errors.push(eLabel + ' id 重複：' + e.id);
          seenIds[e.id] = true;
        }
      }
    }
    return { ok: errors.length === 0, errors: errors, warnings: warnings };
  };

  /* ---------------- ASCII 建造 / 匯出 ----------------
   * fromASCII(rows, legend, opts)
   *  rows：字串陣列；legend：字元 → tile 值，或
   *        {tile: 值, layer: '圖層名', entity: '類型', properties:{}}
   *  未在 legend 的字元（含 '.' 與空白）視為空地 0。
   * toASCII(level, opts{layer, emptyChar, tileChars:{值:字元}, entities:{類型:字元}})
   * --------------------------------------------------- */

  levelApi.fromASCII = function (rows, legend, opts) {
    opts = opts || {};
    legend = legend || {};
    if (!isArr(rows) || rows.length === 0) {
      throw new Error('ASCII 關卡至少需要一列');
    }
    var height = rows.length;
    var width = 0;
    var i, x, y;
    for (i = 0; i < rows.length; i++) {
      width = Math.max(width, String(rows[i]).length);
    }
    var level = levelApi.create(width, height, opts.tileSize || 32, {
      name: opts.name || 'ASCII 關卡',
      layers: opts.layers || ['地面'],
      properties: opts.properties
    });
    for (y = 0; y < height; y++) {
      var row = String(rows[y]);
      for (x = 0; x < width; x++) {
        var ch = x < row.length ? row.charAt(x) : ' ';
        if (!hasOwn(legend, ch)) continue;
        var def = legend[ch];
        if (isNum(def) || typeof def === 'string') {
          levelApi.setTile(level, opts.layer || 0, x, y, def);
        } else if (isObj(def)) {
          if (def.tile !== undefined) {
            var layerRef = def.layer !== undefined ? def.layer : (opts.layer || 0);
            if (!levelApi.getLayer(level, layerRef)) {
              levelApi.addLayer(level, String(layerRef));
            }
            levelApi.setTile(level, layerRef, x, y, def.tile);
          }
          if (def.entity) {
            levelApi.addEntity(level, def.entity, x, y, def.properties);
          }
        }
      }
    }
    return level;
  };

  levelApi.toASCII = function (level, opts) {
    opts = opts || {};
    var layer = levelApi.getLayer(level, opts.layer !== undefined ? opts.layer : 0);
    var emptyChar = opts.emptyChar || '.';
    var tileChars = opts.tileChars || {};
    var entityChars = opts.entities || {};
    var grid = [];
    var x, y;
    for (y = 0; y < level.height; y++) {
      var row = [];
      for (x = 0; x < level.width; x++) {
        var value = layer ? layer.data[y * level.width + x] : 0;
        if (value === 0 || value === undefined || value === null) {
          row.push(emptyChar);
        } else if (hasOwn(tileChars, value)) {
          row.push(tileChars[value]);
        } else if (typeof value === 'string' && value.length === 1) {
          row.push(value);
        } else {
          row.push('#');
        }
      }
      grid.push(row);
    }
    for (var i = 0; i < level.entities.length; i++) {
      var e = level.entities[i];
      var ch = entityChars[e.type];
      if (!ch) continue;
      var ex = Math.floor(e.x), ey = Math.floor(e.y);
      if (ex >= 0 && ey >= 0 && ex < level.width && ey < level.height) {
        grid[ey][ex] = ch;
      }
    }
    return grid.map(function (r) { return r.join(''); });
  };

  levelApi.summary = function (level) {
    return {
      name: level.name,
      size: level.width + 'x' + level.height,
      tileSize: level.tileSize,
      layers: level.layers.map(function (l) { return l.name; }),
      entityCount: level.entities.length,
      entityTypes: level.entities.reduce(function (acc, e) {
        acc[e.type] = (acc[e.type] || 0) + 1;
        return acc;
      }, {})
    };
  };

  E.level = levelApi;
  E.createLevel = levelApi.create;

  /* =====================================================================
   * 除錯工具 Debug
   * log 環形緩衝、Profiler、FPSMeter、實體檢視器、覆蓋層繪製、watch。
   * ===================================================================== */

  var LOG_LEVELS = { debug: 0, info: 1, warn: 2, error: 3 };

  function Profiler(opts) {
    opts = opts || {};
    this._marks = {};       /* name -> {count,total,min,max,last,samples:[]} */
    this._open = {};        /* name -> startMs */
    this._windowSize = isNum(opts.windowSize) ? opts.windowSize : 60;
    this._now = isFn(opts.now) ? opts.now : nowMs;
    this.frameCount = 0;
    this._frameStart = null;
    this.lastFrameMs = 0;
  }

  Profiler.prototype.begin = function (name) {
    this._open[name] = this._now();
    return this;
  };

  Profiler.prototype.end = function (name) {
    var start = this._open[name];
    if (start === undefined) return 0;
    delete this._open[name];
    var elapsed = this._now() - start;
    this.record(name, elapsed);
    return elapsed;
  };

  Profiler.prototype.record = function (name, ms) {
    var mark = this._marks[name];
    if (!mark) {
      mark = this._marks[name] = {
        count: 0, total: 0, min: Infinity, max: 0, last: 0, samples: []
      };
    }
    mark.count++;
    mark.total += ms;
    mark.min = Math.min(mark.min, ms);
    mark.max = Math.max(mark.max, ms);
    mark.last = ms;
    mark.samples.push(ms);
    if (mark.samples.length > this._windowSize) mark.samples.shift();
    return this;
  };

  Profiler.prototype.measure = function (name, fn) {
    this.begin(name);
    try {
      return fn();
    } finally {
      this.end(name);
    }
  };

  Profiler.prototype.beginFrame = function () {
    this._frameStart = this._now();
    return this;
  };

  Profiler.prototype.endFrame = function () {
    if (this._frameStart === null) return 0;
    this.lastFrameMs = this._now() - this._frameStart;
    this._frameStart = null;
    this.frameCount++;
    this.record('frame', this.lastFrameMs);
    return this.lastFrameMs;
  };

  Profiler.prototype.stats = function (name) {
    var mark = this._marks[name];
    if (!mark) return null;
    var rolling = 0;
    for (var i = 0; i < mark.samples.length; i++) rolling += mark.samples[i];
    rolling = mark.samples.length > 0 ? rolling / mark.samples.length : 0;
    return {
      name: name,
      count: mark.count,
      total: mark.total,
      avg: mark.count > 0 ? mark.total / mark.count : 0,
      rollingAvg: rolling,
      min: mark.min === Infinity ? 0 : mark.min,
      max: mark.max,
      last: mark.last
    };
  };

  Profiler.prototype.allStats = function () {
    var out = [];
    for (var name in this._marks) {
      if (hasOwn(this._marks, name)) out.push(this.stats(name));
    }
    out.sort(function (p, q) { return q.rollingAvg - p.rollingAvg; });
    return out;
  };

  Profiler.prototype.report = function () {
    var lines = ['效能分析（共 ' + this.frameCount + ' 幀）'];
    var stats = this.allStats();
    for (var i = 0; i < stats.length; i++) {
      var s = stats[i];
      lines.push(
        '  ' + s.name + '：平均 ' + s.rollingAvg.toFixed(3) + ' ms' +
        '（最小 ' + s.min.toFixed(3) + ' / 最大 ' + s.max.toFixed(3) +
        '，共 ' + s.count + ' 次）');
    }
    return lines.join('\n');
  };

  Profiler.prototype.reset = function () {
    this._marks = {};
    this._open = {};
    this.frameCount = 0;
    this.lastFrameMs = 0;
    return this;
  };

  function FPSMeter(opts) {
    opts = opts || {};
    this._windowSize = isNum(opts.windowSize) ? opts.windowSize : 60;
    this._samples = [];     /* 每幀 dt（秒） */
    this.fps = 0;
    this.frameTimeMs = 0;
    this.minFps = Infinity;
    this.maxFps = 0;
    this.totalFrames = 0;
    this._lastTimestamp = null;
  }

  /* update(dtSeconds) 或 updateTimestamp(ms) 二選一。 */
  FPSMeter.prototype.update = function (dt) {
    if (!isNum(dt) || dt <= 0) return this.fps;
    this._samples.push(dt);
    if (this._samples.length > this._windowSize) this._samples.shift();
    var total = 0;
    for (var i = 0; i < this._samples.length; i++) total += this._samples[i];
    var avg = total / this._samples.length;
    this.fps = avg > 0 ? 1 / avg : 0;
    this.frameTimeMs = avg * 1000;
    this.totalFrames++;
    if (this.totalFrames > 10) {
      this.minFps = Math.min(this.minFps, this.fps);
      this.maxFps = Math.max(this.maxFps, this.fps);
    }
    return this.fps;
  };

  FPSMeter.prototype.updateTimestamp = function (timestampMs) {
    if (this._lastTimestamp === null) {
      this._lastTimestamp = timestampMs;
      return this.fps;
    }
    var dt = (timestampMs - this._lastTimestamp) / 1000;
    this._lastTimestamp = timestampMs;
    return this.update(dt);
  };

  FPSMeter.prototype.summary = function () {
    return {
      fps: Math.round(this.fps * 10) / 10,
      frameTimeMs: Math.round(this.frameTimeMs * 100) / 100,
      minFps: this.minFps === Infinity ? 0 : Math.round(this.minFps),
      maxFps: Math.round(this.maxFps),
      totalFrames: this.totalFrames
    };
  };

  FPSMeter.prototype.reset = function () {
    this._samples = [];
    this.fps = 0;
    this.frameTimeMs = 0;
    this.minFps = Infinity;
    this.maxFps = 0;
    this.totalFrames = 0;
    this._lastTimestamp = null;
    return this;
  };

  var debugApi = {
    enabled: false,
    Profiler: Profiler,
    FPSMeter: FPSMeter,
    profiler: new Profiler(),
    fpsMeter: new FPSMeter(),
    _logEntries: [],
    _logCapacity: E.config.get('logCapacity', 300),
    _logLevel: 'debug',
    _logSubscribers: [],
    _watches: {}
  };

  debugApi.setLogCapacity = function (capacity) {
    debugApi._logCapacity = Math.max(1, Math.floor(capacity));
    while (debugApi._logEntries.length > debugApi._logCapacity) {
      debugApi._logEntries.shift();
    }
  };

  debugApi.setLogLevel = function (level) {
    if (hasOwn(LOG_LEVELS, level)) debugApi._logLevel = level;
  };

  debugApi.log = function (level, message, data) {
    if (!hasOwn(LOG_LEVELS, level)) {
      data = message;
      message = level;
      level = 'info';
    }
    if (LOG_LEVELS[level] < LOG_LEVELS[debugApi._logLevel]) return null;
    var entry = {
      level: level,
      message: String(message),
      data: data === undefined ? null : data,
      at: Date.now(),
      timeText: new Date().toLocaleTimeString('zh-TW', { hour12: false })
    };
    debugApi._logEntries.push(entry);
    while (debugApi._logEntries.length > debugApi._logCapacity) {
      debugApi._logEntries.shift();
    }
    for (var i = 0; i < debugApi._logSubscribers.length; i++) {
      try { debugApi._logSubscribers[i](entry); } catch (err) { /* 忽略 */ }
    }
    return entry;
  };

  debugApi.debug = function (message, data) { return debugApi.log('debug', message, data); };
  debugApi.info = function (message, data) { return debugApi.log('info', message, data); };
  debugApi.warn = function (message, data) { return debugApi.log('warn', message, data); };
  debugApi.error = function (message, data) { return debugApi.log('error', message, data); };

  debugApi.entries = function (level) {
    if (!level) return debugApi._logEntries.slice();
    return debugApi._logEntries.filter(function (e) { return e.level === level; });
  };

  debugApi.clearLog = function () { debugApi._logEntries = []; };

  debugApi.onLog = function (fn) {
    debugApi._logSubscribers.push(fn);
    return function () {
      var idx = debugApi._logSubscribers.indexOf(fn);
      if (idx !== -1) debugApi._logSubscribers.splice(idx, 1);
    };
  };

  debugApi.formatEntry = function (entry) {
    var levelText = {
      debug: '除錯', info: '資訊', warn: '警告', error: '錯誤'
    }[entry.level] || entry.level;
    var text = '[' + entry.timeText + '] [' + levelText + '] ' + entry.message;
    if (entry.data !== null && entry.data !== undefined) {
      try { text += ' ' + JSON.stringify(entry.data); } catch (err) { /* 忽略 */ }
    }
    return text;
  };

  debugApi.watch = function (name, getter) {
    if (!isFn(getter)) throw new TypeError('watch 需要 getter 函式');
    debugApi._watches[name] = getter;
  };

  debugApi.unwatch = function (name) { delete debugApi._watches[name]; };

  debugApi.watches = function () {
    var out = {};
    for (var name in debugApi._watches) {
      if (!hasOwn(debugApi._watches, name)) continue;
      try {
        out[name] = debugApi._watches[name]();
      } catch (err) {
        out[name] = '（錯誤：' + (err.message || err) + '）';
      }
    }
    return out;
  };

  debugApi.assert = function (condition, message) {
    if (!condition) {
      debugApi.error('斷言失敗：' + (message || '未知'));
      if (debugApi.enabled) throw new Error('斷言失敗：' + (message || '未知'));
      return false;
    }
    return true;
  };

  /* 實體檢視器：回傳可直接呈現於 UI 的摘要資料。 */
  debugApi.entityInspector = function (world, opts) {
    opts = opts || {};
    var limit = isNum(opts.limit) ? opts.limit : 100;
    var summary = world.summary();
    var entities = world.allEntities()
      .filter(function (e) { return e.alive; })
      .slice(0, limit)
      .map(function (e) {
        return {
          id: e.id,
          name: e.name,
          tags: e.tags.slice(),
          components: Object.keys(e.components),
          transform: e.components.Transform2D
            ? {
                x: Math.round(e.components.Transform2D.x * 10) / 10,
                y: Math.round(e.components.Transform2D.y * 10) / 10,
                rotation: Math.round(e.components.Transform2D.rotation * 100) / 100
              }
            : null
        };
      });
    return {
      worldName: summary.name,
      entityCount: summary.entityCount,
      tick: summary.tick,
      time: Math.round(summary.time * 100) / 100,
      componentCounts: summary.componentCounts,
      tagCounts: summary.tagCounts,
      systems: summary.systems,
      pool: summary.pool,
      entities: entities,
      truncated: summary.entityCount > entities.length
    };
  };

  /* 除錯覆蓋層：無 ctx 時回傳 false；有 ctx 時繪製左上角資訊面板。 */
  debugApi.drawOverlay = function (ctx, game, opts) {
    if (!ctx || !isFn(ctx.fillRect) || !isFn(ctx.fillText)) return false;
    opts = opts || {};
    var lines = [];
    if (game && isFn(game.getStats)) {
      var stats = game.getStats();
      lines.push('FPS ' + stats.fps.toFixed(0) +
        '（幀 ' + stats.frameTimeMs.toFixed(2) + ' ms）');
      lines.push('場景 ' + (stats.sceneName || '無') +
        '　實體 ' + stats.entityCount +
        '　時間 x' + stats.timeScale);
      lines.push('更新 ' + stats.updateMs.toFixed(2) + ' ms　渲染 ' +
        stats.renderMs.toFixed(2) + ' ms　步數 ' + stats.stepsLastFrame);
    }
    var top = debugApi.profiler.allStats().slice(0, 4);
    for (var i = 0; i < top.length; i++) {
      if (top[i].name === 'frame') continue;
      lines.push(top[i].name + ' ' + top[i].rollingAvg.toFixed(2) + ' ms');
    }
    var watches = debugApi.watches();
    for (var name in watches) {
      if (hasOwn(watches, name)) lines.push(name + '：' + watches[name]);
    }
    var x = isNum(opts.x) ? opts.x : 8;
    var y = isNum(opts.y) ? opts.y : 8;
    var lineHeight = 16;
    var width = isNum(opts.width) ? opts.width : 300;
    ctx.save();
    if (isFn(ctx.setTransform)) ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 0.78;
    ctx.fillStyle = '#0b0e13';
    ctx.fillRect(x, y, width, lines.length * lineHeight + 12);
    ctx.globalAlpha = 1;
    ctx.fillStyle = '#9be15d';
    ctx.font = '12px monospace';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    for (var j = 0; j < lines.length; j++) {
      ctx.fillText(lines[j], x + 8, y + 6 + j * lineHeight);
    }
    ctx.restore();
    return true;
  };

  E.debug = debugApi;
  E.Profiler = Profiler;
  E.FPSMeter = FPSMeter;

  /* =====================================================================
   * 內建系統（可直接 addSystem 加入 World）
   * 簽名皆為 (world, dt, ctx)；工廠版 createXxxSystem(opts) 可帶參數。
   * ===================================================================== */

  function movementSystem(world, dt) {
    var entities = world.query('Transform2D', 'Velocity');
    for (var i = 0; i < entities.length; i++) {
      var e = entities[i];
      if (!e.alive) continue;
      var t = e.components.Transform2D;
      var v = e.components.Velocity;
      if (v.maxSpeed > 0) {
        var speed = Math.sqrt(v.vx * v.vx + v.vy * v.vy);
        if (speed > v.maxSpeed) {
          v.vx = v.vx / speed * v.maxSpeed;
          v.vy = v.vy / speed * v.maxSpeed;
        }
      }
      t.x += v.vx * dt;
      t.y += v.vy * dt;
      if (v.angular) t.rotation = wrapAngle(t.rotation + v.angular * dt);
    }
  }

  function spinSystem(world, dt) {
    var entities = world.query('Transform2D', 'Spin');
    for (var i = 0; i < entities.length; i++) {
      var t = entities[i].components.Transform2D;
      t.rotation = wrapAngle(t.rotation + entities[i].components.Spin.speed * dt);
    }
  }

  function lifetimeSystem(world, dt) {
    var entities = world.query('Lifetime');
    for (var i = 0; i < entities.length; i++) {
      var e = entities[i];
      if (!e.alive) continue;
      var life = e.components.Lifetime;
      life.remaining -= dt;
      if (life.remaining <= 0) {
        world.events.emit('lifetime:expired', e);
        world.destroyEntity(e);
      }
    }
  }

  function healthRegenSystem(world, dt) {
    var entities = world.query('Health');
    for (var i = 0; i < entities.length; i++) {
      var h = entities[i].components.Health;
      if (h.dead || !h.regenPerSec) continue;
      h.current = clamp(h.current + h.regenPerSec * dt, 0, h.max);
      if (h.current <= 0 && !h.dead) {
        h.dead = true;
        world.events.emit('health:dead', entities[i]);
      }
    }
  }

  function followSystem(world, dt) {
    var entities = world.query('Transform2D', 'Follow');
    for (var i = 0; i < entities.length; i++) {
      var e = entities[i];
      var follow = e.components.Follow;
      var target = world.getEntity(follow.targetId);
      if (!target || !target.components.Transform2D) continue;
      var t = e.components.Transform2D;
      var tt = target.components.Transform2D;
      var goalX = tt.x + follow.offsetX;
      var goalY = tt.y + follow.offsetY;
      if (follow.stiffness <= 0) {
        t.x = goalX;
        t.y = goalY;
      } else {
        t.x = damp(t.x, goalX, follow.stiffness, dt);
        t.y = damp(t.y, goalY, follow.stiffness, dt);
      }
      if (follow.maxDistance > 0) {
        var dx = t.x - goalX, dy = t.y - goalY;
        var dist = Math.sqrt(dx * dx + dy * dy);
        if (dist > follow.maxDistance) {
          t.x = goalX + dx / dist * follow.maxDistance;
          t.y = goalY + dy / dist * follow.maxDistance;
        }
      }
    }
  }

  function boundsSystem(world) {
    var entities = world.query('Transform2D', 'Bounds');
    for (var i = 0; i < entities.length; i++) {
      var e = entities[i];
      var t = e.components.Transform2D;
      var b = e.components.Bounds;
      var v = e.components.Velocity;
      if (t.x < b.minX) {
        t.x = b.minX;
        if (b.bounce && v) v.vx = Math.abs(v.vx);
      } else if (t.x > b.maxX) {
        t.x = b.maxX;
        if (b.bounce && v) v.vx = -Math.abs(v.vx);
      }
      if (t.y < b.minY) {
        t.y = b.minY;
        if (b.bounce && v) v.vy = Math.abs(v.vy);
      } else if (t.y > b.maxY) {
        t.y = b.maxY;
        if (b.bounce && v) v.vy = -Math.abs(v.vy);
      }
    }
  }

  function timerComponentSystem(world, dt) {
    var entities = world.query('Timer');
    for (var i = 0; i < entities.length; i++) {
      var e = entities[i];
      var timer = e.components.Timer;
      if (timer.fired && !timer.repeat) continue;
      timer.elapsed += dt;
      if (timer.elapsed >= timer.duration) {
        timer.fired = true;
        world.events.emit('timer:fired', e, timer.tag);
        if (timer.repeat && timer.duration > 0) {
          timer.elapsed = timer.elapsed % timer.duration;
          timer.fired = false;
        }
      }
    }
  }

  /* 重力系統工廠：opts.gravity（單位/秒²，向下為正）、opts.maxFallSpeed。 */
  function createGravitySystem(opts) {
    opts = opts || {};
    var gravity = isNum(opts.gravity) ? opts.gravity : 980;
    var maxFall = isNum(opts.maxFallSpeed) ? opts.maxFallSpeed : 0;
    return {
      name: opts.name || '重力系統',
      phase: 'preUpdate',
      update: function (world, dt) {
        var entities = world.query('Velocity', 'Body');
        for (var i = 0; i < entities.length; i++) {
          var body = entities[i].components.Body;
          if (body.isStatic || body.sleeping) continue;
          var v = entities[i].components.Velocity;
          v.vy += gravity * (body.gravityScale || 0) * dt;
          if (body.drag) {
            var dragFactor = Math.max(0, 1 - body.drag * dt);
            v.vx *= dragFactor;
            v.vy *= dragFactor;
          }
          if (maxFall > 0 && v.vy > maxFall) v.vy = maxFall;
        }
      }
    };
  }

  /* 節點同步系統：把 Transform2D 同步到 entity.node（渲染前階段）。 */
  function nodeSyncSystem(world) {
    var entities = world.allEntities();
    for (var i = 0; i < entities.length; i++) {
      var e = entities[i];
      if (e.alive && e.node && isFn(e.node.syncFromEntity) &&
          e.node.syncMode === 'entityToNode') {
        e.node.syncFromEntity();
      }
    }
  }

  E.systems = {
    movement: movementSystem,
    spin: spinSystem,
    lifetime: lifetimeSystem,
    healthRegen: healthRegenSystem,
    follow: followSystem,
    bounds: boundsSystem,
    timer: timerComponentSystem,
    nodeSync: nodeSyncSystem,
    createGravity: createGravitySystem,
    /* 一次加入常用系統組合，回傳加入的系統清單。 */
    installDefaults: function (world, opts) {
      opts = opts || {};
      var added = [];
      if (opts.gravity !== false) {
        added.push(world.addSystem(createGravitySystem(opts.gravityOpts)));
      }
      added.push(world.addSystem(
        { name: '移動系統', phase: 'update', update: movementSystem }));
      added.push(world.addSystem(
        { name: '跟隨系統', phase: 'update', priority: -10, update: followSystem }));
      added.push(world.addSystem(
        { name: '旋轉系統', phase: 'update', update: spinSystem }));
      added.push(world.addSystem(
        { name: '生命回復系統', phase: 'update', update: healthRegenSystem }));
      added.push(world.addSystem(
        { name: '計時器系統', phase: 'update', update: timerComponentSystem }));
      added.push(world.addSystem(
        { name: '邊界系統', phase: 'postUpdate', update: boundsSystem }));
      added.push(world.addSystem(
        { name: '存活時間系統', phase: 'postUpdate', priority: -20, update: lifetimeSystem }));
      added.push(world.addSystem(
        { name: '節點同步系統', phase: 'render', priority: 100, update: nodeSyncSystem }));
      return added;
    }
  };

  /* =====================================================================
   * createGame 遊戲主迴圈
   * 固定步長 + 累加器 + 插值 alpha；headless（canvas=null）可手動
   * game.step(dtSeconds) 推進，方便測試與伺服器模擬。
   * opts: canvas, width, height, fixedDt, maxFrameTime, maxSteps,
   *       timeScale, clearColor, scene, onUpdate(game,dt), onRender(game,ctx,alpha),
   *       autoResize, pixelRatio, debugOverlay
   * ===================================================================== */

  function createGame(canvas, opts) {
    opts = opts || {};
    var game = {
      canvas: canvas || null,
      ctx: null,
      width: isNum(opts.width) ? opts.width : 960,
      height: isNum(opts.height) ? opts.height : 540,
      fixedDt: isNum(opts.fixedDt) && opts.fixedDt > 0
        ? opts.fixedDt : E.config.get('fixedDt', 1 / 60),
      maxFrameTime: isNum(opts.maxFrameTime)
        ? opts.maxFrameTime : E.config.get('maxFrameTime', 0.25),
      maxSteps: isNum(opts.maxSteps)
        ? opts.maxSteps : E.config.get('maxStepsPerFrame', 5),
      timeScale: isNum(opts.timeScale) ? opts.timeScale : 1,
      clearColor: opts.clearColor || E.config.get('clearColor', '#10141c'),
      pixelRatio: isNum(opts.pixelRatio) ? opts.pixelRatio : 1,
      debugOverlay: !!opts.debugOverlay,
      scenes: null,
      scheduler: new Scheduler(),
      assets: new AssetManager({ basePath: opts.assetBasePath || '' }),
      events: new EventEmitter(),
      profiler: new Profiler(),
      fpsMeter: new FPSMeter(),
      time: 0,             /* 遊戲內累計時間（秒，受 timeScale 影響） */
      realTime: 0,         /* 實際流逝時間（秒） */
      frame: 0,
      alpha: 0,            /* 插值係數 0..1 */
      paused: false,
      running: false,
      destroyed: false,
      _accumulator: 0,
      _lastTimestamp: null,
      _rafId: null,
      _onUpdate: isFn(opts.onUpdate) ? opts.onUpdate : null,
      _onRender: isFn(opts.onRender) ? opts.onRender : null,
      _resizeHandler: null,
      stats: {
        fps: 0,
        frameTimeMs: 0,
        updateMs: 0,
        renderMs: 0,
        stepsLastFrame: 0,
        totalSteps: 0,
        droppedTime: 0,
        longestFrameMs: 0
      }
    };

    game.scenes = new SceneManager(game);

    if (game.canvas && isFn(game.canvas.getContext)) {
      try {
        game.ctx = game.canvas.getContext('2d');
      } catch (err) {
        game.ctx = null;
      }
    }
    if (opts.ctx) game.ctx = opts.ctx;

    /* ---------------- 尺寸 / resize（守衛） ---------------- */

    game.resize = function (width, height) {
      game.width = Math.max(1, Math.floor(width));
      game.height = Math.max(1, Math.floor(height));
      if (game.canvas) {
        game.canvas.width = Math.floor(game.width * game.pixelRatio);
        game.canvas.height = Math.floor(game.height * game.pixelRatio);
        if (game.canvas.style) {
          game.canvas.style.width = game.width + 'px';
          game.canvas.style.height = game.height + 'px';
        }
      }
      var scene = game.scenes.current();
      if (scene) scene.camera.setViewport(game.width, game.height);
      game.events.emit('resize', game.width, game.height);
      return game;
    };

    game.fitToCanvas = function () {
      if (!game.canvas) return false;
      var w = game.canvas.clientWidth || game.canvas.width || game.width;
      var h = game.canvas.clientHeight || game.canvas.height || game.height;
      game.resize(w, h);
      return true;
    };

    if (opts.autoResize && typeof window !== 'undefined' && window &&
        isFn(window.addEventListener)) {
      game._resizeHandler = function () { game.fitToCanvas(); };
      window.addEventListener('resize', game._resizeHandler);
    }

    if (game.canvas && (opts.width || opts.height)) {
      game.resize(game.width, game.height);
    }

    /* ---------------- 場景捷徑 ---------------- */

    game.setScene = function (scene, sceneOpts) {
      return game.scenes.replace(scene, sceneOpts);
    };
    game.pushScene = function (scene, sceneOpts) {
      return game.scenes.push(scene, sceneOpts);
    };
    game.popScene = function (sceneOpts) {
      return game.scenes.pop(sceneOpts);
    };
    game.currentScene = function () { return game.scenes.current(); };

    if (opts.scene) game.scenes.push(opts.scene);

    /* ---------------- 更新 / 渲染核心 ---------------- */

    game._fixedUpdate = function (dt) {
      var start = nowMs();
      game.time += dt;
      game.scheduler.update(dt);
      game.scenes.update(dt);
      if (game._onUpdate) game._onUpdate(game, dt);
      game.stats.updateMs = nowMs() - start;
      game.profiler.record('update', game.stats.updateMs);
    };

    game.render = function (alpha) {
      var ctx = game.ctx;
      var start = nowMs();
      if (ctx && isFn(ctx.save)) {
        ctx.save();
        if (isFn(ctx.setTransform)) {
          ctx.setTransform(game.pixelRatio, 0, 0, game.pixelRatio, 0, 0);
        }
        if (game.clearColor && isFn(ctx.fillRect)) {
          ctx.fillStyle = game.clearColor;
          ctx.fillRect(0, 0, game.width, game.height);
        }
        ctx.restore();
        if (game.pixelRatio !== 1 && isFn(ctx.setTransform)) {
          /* 場景渲染在邏輯座標；以 transform 疊加 pixelRatio。 */
          ctx.save();
          ctx.setTransform(game.pixelRatio, 0, 0, game.pixelRatio, 0, 0);
          game.scenes.render(ctx, alpha);
          ctx.restore();
        } else {
          game.scenes.render(ctx, alpha);
        }
        if (game._onRender) game._onRender(game, ctx, alpha);
        if (game.debugOverlay || debugApi.enabled) {
          debugApi.drawOverlay(ctx, game);
        }
      } else {
        /* headless：仍推進 render 階段系統與回呼（ctx 為 null）。 */
        game.scenes.render(null, alpha);
        if (game._onRender) game._onRender(game, null, alpha);
      }
      game.stats.renderMs = nowMs() - start;
      game.profiler.record('render', game.stats.renderMs);
      game.events.emit('render', alpha);
    };

    /* 以 dt 秒推進一幀（累加器邏輯）；回傳本幀執行的固定步數。
     * 暫停時 step 仍強制推進（手動步進/測試用），但 rAF 迴圈會跳過。 */
    game.step = function (dt) {
      if (game.destroyed) return 0;
      if (!isNum(dt) || dt < 0) dt = game.fixedDt;
      var frameStart = nowMs();
      game.frame++;
      game.realTime += dt;
      var clamped = Math.min(dt, game.maxFrameTime);
      if (dt > game.maxFrameTime) {
        game.stats.droppedTime += dt - game.maxFrameTime;
      }
      game._accumulator += clamped * game.timeScale;
      var steps = 0;
      while (game._accumulator >= game.fixedDt && steps < game.maxSteps) {
        game._fixedUpdate(game.fixedDt);
        game._accumulator -= game.fixedDt;
        steps++;
      }
      if (steps >= game.maxSteps && game._accumulator >= game.fixedDt) {
        /* 螺旋死亡防護：丟棄落後時間，避免越跑越慢。 */
        game.stats.droppedTime += game._accumulator;
        game._accumulator = 0;
      }
      game.alpha = game.fixedDt > 0 ? game._accumulator / game.fixedDt : 0;
      game.stats.stepsLastFrame = steps;
      game.stats.totalSteps += steps;
      game.fpsMeter.update(dt);
      game.stats.fps = game.fpsMeter.fps;
      game.stats.frameTimeMs = game.fpsMeter.frameTimeMs;
      game.render(game.alpha);
      var frameMs = nowMs() - frameStart;
      game.stats.longestFrameMs = Math.max(game.stats.longestFrameMs, frameMs);
      game.profiler.record('frame', frameMs);
      game.events.emit('frame', game.frame, steps, game.alpha);
      return steps;
    };

    /* 單次固定更新（不經累加器、不渲染）。 */
    game.updateOnce = function (dt) {
      game._fixedUpdate(isNum(dt) ? dt : game.fixedDt);
      return game;
    };

    /* rAF 回呼入口（timestamp 毫秒）；亦可由測試手動呼叫。 */
    game.frameCallback = function (timestamp) {
      if (!game.running || game.destroyed) return;
      if (game._lastTimestamp === null) {
        game._lastTimestamp = timestamp;
      }
      var dt = (timestamp - game._lastTimestamp) / 1000;
      game._lastTimestamp = timestamp;
      if (!game.paused) {
        game.step(dt);
      } else {
        game.render(game.alpha);
      }
      if (typeof requestAnimationFrame !== 'undefined' &&
          isFn(requestAnimationFrame)) {
        game._rafId = requestAnimationFrame(game.frameCallback);
      }
    };

    game.start = function () {
      if (game.running || game.destroyed) return false;
      game.running = true;
      game._lastTimestamp = null;
      game.events.emit('start');
      if (typeof requestAnimationFrame !== 'undefined' &&
          isFn(requestAnimationFrame)) {
        game._rafId = requestAnimationFrame(game.frameCallback);
        return true;
      }
      /* headless：running 標記為真，呼叫端以 step() 手動推進。 */
      return false;
    };

    game.stop = function () {
      game.running = false;
      if (game._rafId !== null &&
          typeof cancelAnimationFrame !== 'undefined' &&
          isFn(cancelAnimationFrame)) {
        cancelAnimationFrame(game._rafId);
      }
      game._rafId = null;
      game.events.emit('stop');
      return game;
    };

    game.pause = function () {
      if (!game.paused) {
        game.paused = true;
        game.events.emit('pause');
      }
      return game;
    };

    game.resume = function () {
      if (game.paused) {
        game.paused = false;
        game._lastTimestamp = null;
        game.events.emit('resume');
      }
      return game;
    };

    game.togglePause = function () {
      return game.paused ? game.resume() : game.pause();
    };

    game.setTimeScale = function (scale) {
      game.timeScale = clamp(isNum(scale) ? scale : 1, 0, 8);
      game.events.emit('timescale', game.timeScale);
      return game;
    };

    game.onUpdate = function (fn) {
      game._onUpdate = isFn(fn) ? fn : null;
      return game;
    };

    game.onRender = function (fn) {
      game._onRender = isFn(fn) ? fn : null;
      return game;
    };

    game.getStats = function () {
      var scene = game.scenes.current();
      return {
        fps: game.stats.fps,
        frameTimeMs: game.stats.frameTimeMs,
        updateMs: game.stats.updateMs,
        renderMs: game.stats.renderMs,
        stepsLastFrame: game.stats.stepsLastFrame,
        totalSteps: game.stats.totalSteps,
        droppedTime: game.stats.droppedTime,
        longestFrameMs: game.stats.longestFrameMs,
        frame: game.frame,
        time: game.time,
        realTime: game.realTime,
        alpha: game.alpha,
        paused: game.paused,
        running: game.running,
        timeScale: game.timeScale,
        sceneName: scene ? scene.name : null,
        sceneDepth: game.scenes.depth(),
        entityCount: scene ? scene.world.entityCount() : 0,
        scheduled: game.scheduler.count,
        assets: game.assets.summary()
      };
    };

    game.destroy = function () {
      if (game.destroyed) return;
      game.stop();
      game.scenes.clear();
      game.scheduler.clear();
      if (game._resizeHandler && typeof window !== 'undefined' && window &&
          isFn(window.removeEventListener)) {
        window.removeEventListener('resize', game._resizeHandler);
      }
      game._resizeHandler = null;
      game.destroyed = true;
      game.events.emit('destroy');
      game.events.clear();
    };

    debugApi.info('遊戲建立完成（' + game.width + 'x' + game.height +
      '，固定步長 ' + game.fixedDt.toFixed(4) + ' 秒）');
    return game;
  }

  E.createGame = createGame;

  /* ---------------- 模組資訊 ---------------- */

  E.coreInfo = function () {
    return {
      name: 'WhiskyBoss Engine 核心',
      version: E.VERSION,
      components: listComponents(),
      phases: SYSTEM_PHASES.slice(),
      transitions: TRANSITION_TYPES.slice(),
      saveVersion: E.save.currentVersion,
      headless: typeof document === 'undefined'
    };
  };

  debugApi.info('WhiskyBoss Engine 核心載入完成，版本 ' + E.VERSION);
})();
