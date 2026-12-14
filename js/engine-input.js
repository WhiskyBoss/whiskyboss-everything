// WhiskyBoss Everything — 遊戲引擎輸入系統
// 鍵盤 / 滑鼠 / 觸控 / 手把、動作映射、輸入緩衝、連段、手勢、虛擬搖桿、錄製重播。
// 純邏輯（動作狀態、手勢辨識、連段、搖桿數學）不依賴 DOM，可在 Node vm 中測試；
// 所有 DOM 監聽皆經 attach() 守衛，無 document 時自動略過。
globalThis.KOS = globalThis.KOS || {};
(function () {
  'use strict';
  var KOS = globalThis.KOS;
  KOS.engine = KOS.engine || {};
  var E = KOS.engine;

  // ---------- 小工具 ----------
  function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }
  function nowMs() {
    if (typeof performance !== 'undefined' && performance && typeof performance.now === 'function') {
      return performance.now();
    }
    return Date.now();
  }
  function isNum(v) { return typeof v === 'number' && isFinite(v); }
  function copyObj(o) {
    var r = {}, k;
    for (k in o) if (Object.prototype.hasOwnProperty.call(o, k)) r[k] = o[k];
    return r;
  }
  // 死區處理：|v| <= dz 回 0，超出部分重新縮放到 0..1（避免跳變）
  function applyDeadzone(v, dz) {
    if (!isNum(v)) return 0;
    dz = clamp(isNum(dz) ? dz : 0.15, 0, 0.95);
    var a = Math.abs(v);
    if (a <= dz) return 0;
    return (v < 0 ? -1 : 1) * Math.min(1, (a - dz) / (1 - dz));
  }
  // 徑向死區：對向量長度套用死區，保留方向
  function applyRadialDeadzone(x, y, dz) {
    var len = Math.hypot(x, y);
    if (len === 0) return { x: 0, y: 0, magnitude: 0 };
    var m = applyDeadzone(len, dz);
    if (m === 0) return { x: 0, y: 0, magnitude: 0 };
    var s = m / len;
    return { x: x * s, y: y * s, magnitude: m };
  }
  // 反應曲線：指數調整手感（exp>1 更細膩，<1 更靈敏）
  function applyResponseCurve(v, exp) {
    if (!isNum(v) || v === 0) return 0;
    exp = isNum(exp) && exp > 0 ? exp : 1;
    return (v < 0 ? -1 : 1) * Math.pow(Math.min(1, Math.abs(v)), exp);
  }

  // ---------- 鍵名 / 按鈕常數 ----------
  // 以 KeyboardEvent.code 為準（與鍵盤佈局無關），附中文顯示名供設定介面使用。
  var KEY_LABELS = {
    KeyW: 'W', KeyA: 'A', KeyS: 'S', KeyD: 'D', KeyQ: 'Q', KeyE: 'E',
    KeyR: 'R', KeyF: 'F', KeyG: 'G', KeyZ: 'Z', KeyX: 'X', KeyC: 'C',
    KeyV: 'V', KeyB: 'B', KeyH: 'H', KeyJ: 'J', KeyK: 'K', KeyL: 'L',
    KeyI: 'I', KeyO: 'O', KeyP: 'P', KeyU: 'U', KeyY: 'Y', KeyT: 'T',
    KeyN: 'N', KeyM: 'M',
    Digit0: '0', Digit1: '1', Digit2: '2', Digit3: '3', Digit4: '4',
    Digit5: '5', Digit6: '6', Digit7: '7', Digit8: '8', Digit9: '9',
    ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→',
    Space: '空白鍵', Enter: 'Enter', Escape: 'Esc', Tab: 'Tab',
    ShiftLeft: '左 Shift', ShiftRight: '右 Shift',
    ControlLeft: '左 Ctrl', ControlRight: '右 Ctrl',
    AltLeft: '左 Alt', AltRight: '右 Alt',
    Backspace: '退格', Delete: 'Del', Insert: 'Ins',
    Home: 'Home', End: 'End', PageUp: 'PgUp', PageDown: 'PgDn',
    CapsLock: 'Caps', Minus: '-', Equal: '=', BracketLeft: '[',
    BracketRight: ']', Semicolon: ';', Quote: "'", Comma: ',',
    Period: '.', Slash: '/', Backslash: '\\', Backquote: '`',
    Numpad0: '數字鍵 0', Numpad1: '數字鍵 1', Numpad2: '數字鍵 2',
    Numpad3: '數字鍵 3', Numpad4: '數字鍵 4', Numpad5: '數字鍵 5',
    Numpad6: '數字鍵 6', Numpad7: '數字鍵 7', Numpad8: '數字鍵 8',
    Numpad9: '數字鍵 9', NumpadAdd: '數字鍵 +', NumpadSubtract: '數字鍵 -',
    NumpadMultiply: '數字鍵 *', NumpadDivide: '數字鍵 /',
    NumpadEnter: '數字鍵 Enter', NumpadDecimal: '數字鍵 .',
    F1: 'F1', F2: 'F2', F3: 'F3', F4: 'F4', F5: 'F5', F6: 'F6',
    F7: 'F7', F8: 'F8', F9: 'F9', F10: 'F10', F11: 'F11', F12: 'F12'
  };
  var MOUSE_LABELS = { 0: '滑鼠左鍵', 1: '滑鼠中鍵', 2: '滑鼠右鍵', 3: '滑鼠側鍵 4', 4: '滑鼠側鍵 5' };
  // 標準手把映射（W3C standard mapping）
  var GAMEPAD_BUTTONS = [
    'PadA', 'PadB', 'PadX', 'PadY', 'PadLB', 'PadRB', 'PadLT', 'PadRT',
    'PadBack', 'PadStart', 'PadLStick', 'PadRStick',
    'PadUp', 'PadDown', 'PadLeft', 'PadRight', 'PadHome'
  ];
  var GAMEPAD_LABELS = {
    PadA: '手把 A', PadB: '手把 B', PadX: '手把 X', PadY: '手把 Y',
    PadLB: '手把 LB', PadRB: '手把 RB', PadLT: '手把 LT', PadRT: '手把 RT',
    PadBack: '手把 Back', PadStart: '手把 Start',
    PadLStick: '左搖桿按下', PadRStick: '右搖桿按下',
    PadUp: '十字鍵 ↑', PadDown: '十字鍵 ↓', PadLeft: '十字鍵 ←',
    PadRight: '十字鍵 →', PadHome: '手把 Home'
  };
  var GAMEPAD_AXES = ['PadAxisLX', 'PadAxisLY', 'PadAxisRX', 'PadAxisRY'];

  function keyLabel(code) { return KEY_LABELS[code] || code; }
  function bindingLabel(b) {
    var n = normalizeBinding(b);
    if (!n) return '未綁定';
    if (n.type === 'key') return keyLabel(n.code);
    if (n.type === 'mouse') return MOUSE_LABELS[n.button] || ('滑鼠鍵 ' + n.button);
    if (n.type === 'pad') return GAMEPAD_LABELS[n.button] || n.button;
    if (n.type === 'padAxis') {
      return n.axis + (n.direction < 0 ? ' −' : ' +');
    }
    if (n.type === 'touch') return '觸控按鈕 ' + n.id;
    return n.type;
  }

  // ---------- 綁定正規化 ----------
  // 接受字串簡寫（'KeyW'、'Mouse0'、'PadA'、'PadAxisLX+'）或物件。
  function normalizeBinding(b) {
    if (!b) return null;
    if (typeof b === 'string') {
      if (b.indexOf('Mouse') === 0) {
        var mb = parseInt(b.slice(5), 10);
        return isNaN(mb) ? null : { type: 'mouse', button: mb };
      }
      if (GAMEPAD_BUTTONS.indexOf(b) >= 0) return { type: 'pad', button: b };
      var m = /^(PadAxis[LR][XY])([+-])$/.exec(b);
      if (m) return { type: 'padAxis', axis: m[1], direction: m[2] === '-' ? -1 : 1, threshold: 0.5 };
      if (b.indexOf('Touch:') === 0) return { type: 'touch', id: b.slice(6) };
      return { type: 'key', code: b };
    }
    if (typeof b === 'object') {
      if (b.type === 'key' && b.code) return { type: 'key', code: String(b.code) };
      if (b.type === 'mouse' && isNum(b.button)) return { type: 'mouse', button: b.button | 0 };
      if (b.type === 'pad' && b.button) return { type: 'pad', button: String(b.button) };
      if (b.type === 'padAxis' && b.axis) {
        return {
          type: 'padAxis', axis: String(b.axis),
          direction: b.direction < 0 ? -1 : 1,
          threshold: clamp(isNum(b.threshold) ? b.threshold : 0.5, 0.05, 0.99)
        };
      }
      if (b.type === 'touch' && b.id !== undefined) return { type: 'touch', id: String(b.id) };
    }
    return null;
  }
  function bindingToString(b) {
    var n = normalizeBinding(b);
    if (!n) return '';
    if (n.type === 'key') return n.code;
    if (n.type === 'mouse') return 'Mouse' + n.button;
    if (n.type === 'pad') return n.button;
    if (n.type === 'padAxis') return n.axis + (n.direction < 0 ? '-' : '+');
    if (n.type === 'touch') return 'Touch:' + n.id;
    return '';
  }
  function bindingsEqual(a, b) { return bindingToString(a) === bindingToString(b); }

  // ---------- 預設動作預設組 ----------
  var ACTION_LABELS = {
    up: '上', down: '下', left: '左', right: '右',
    confirm: '確認', cancel: '取消', menu: '選單', attack: '攻擊',
    dodge: '閃避', jump: '跳躍', dash: '衝刺', interact: '互動',
    skill1: '技能 1', skill2: '技能 2', skill3: '技能 3', skill4: '技能 4',
    item: '道具', map: '地圖', pause: '暫停', run: '奔跑',
    block: '格擋', lockOn: '鎖定', cameraLeft: '鏡頭左轉',
    cameraRight: '鏡頭右轉', cameraUp: '鏡頭上仰', cameraDown: '鏡頭下俯',
    pageUp: '上一頁', pageDown: '下一頁', screenshot: '截圖'
  };
  function presetRPG() {
    return {
      up: ['KeyW', 'ArrowUp', 'PadUp', 'PadAxisLY-'],
      down: ['KeyS', 'ArrowDown', 'PadDown', 'PadAxisLY+'],
      left: ['KeyA', 'ArrowLeft', 'PadLeft', 'PadAxisLX-'],
      right: ['KeyD', 'ArrowRight', 'PadRight', 'PadAxisLX+'],
      confirm: ['Enter', 'Space', 'KeyZ', 'PadA'],
      cancel: ['Escape', 'KeyX', 'PadB'],
      menu: ['KeyM', 'Tab', 'PadStart'],
      attack: ['KeyJ', 'Mouse0', 'PadX'],
      dodge: ['KeyK', 'ShiftLeft', 'PadB'],
      jump: ['Space', 'PadA'],
      dash: ['ShiftLeft', 'PadRB'],
      interact: ['KeyE', 'KeyF', 'PadA'],
      skill1: ['Digit1', 'KeyQ'],
      skill2: ['Digit2', 'KeyE'],
      skill3: ['Digit3', 'KeyR'],
      skill4: ['Digit4', 'KeyF'],
      item: ['KeyI', 'PadY'],
      map: ['KeyM', 'PadBack'],
      pause: ['Escape', 'KeyP', 'PadStart'],
      run: ['ShiftLeft', 'ShiftRight'],
      block: ['KeyL', 'Mouse2', 'PadLB'],
      lockOn: ['KeyT', 'PadRStick'],
      cameraLeft: ['KeyQ', 'PadAxisRX-'],
      cameraRight: ['KeyE', 'PadAxisRX+'],
      cameraUp: ['PadAxisRY-'],
      cameraDown: ['PadAxisRY+'],
      pageUp: ['PageUp', 'PadLB'],
      pageDown: ['PageDown', 'PadRB']
    };
  }
  function presetPlatformer() {
    return {
      left: ['KeyA', 'ArrowLeft', 'PadLeft', 'PadAxisLX-'],
      right: ['KeyD', 'ArrowRight', 'PadRight', 'PadAxisLX+'],
      up: ['KeyW', 'ArrowUp', 'PadUp'],
      down: ['KeyS', 'ArrowDown', 'PadDown', 'PadAxisLY+'],
      jump: ['Space', 'KeyZ', 'PadA'],
      attack: ['KeyX', 'KeyJ', 'PadX'],
      dash: ['ShiftLeft', 'KeyC', 'PadRB'],
      confirm: ['Enter', 'PadA'],
      cancel: ['Escape', 'PadB'],
      menu: ['Tab', 'PadStart'],
      pause: ['KeyP', 'Escape', 'PadStart']
    };
  }
  function presetFighting() {
    return {
      up: ['KeyW', 'ArrowUp', 'PadUp', 'PadAxisLY-'],
      down: ['KeyS', 'ArrowDown', 'PadDown', 'PadAxisLY+'],
      left: ['KeyA', 'ArrowLeft', 'PadLeft', 'PadAxisLX-'],
      right: ['KeyD', 'ArrowRight', 'PadRight', 'PadAxisLX+'],
      attack: ['KeyJ', 'PadX'],
      skill1: ['KeyK', 'PadY'],
      skill2: ['KeyU', 'PadA'],
      skill3: ['KeyI', 'PadB'],
      block: ['KeyL', 'PadRB'],
      dash: ['ShiftLeft'],
      confirm: ['Enter', 'PadA'],
      cancel: ['Escape', 'PadB'],
      pause: ['KeyP', 'PadStart']
    };
  }
  var PRESETS = {
    rpg: { label: 'RPG 預設', bindings: presetRPG },
    platformer: { label: '平台跳躍預設', bindings: presetPlatformer },
    fighting: { label: '格鬥預設', bindings: presetFighting }
  };

  // ---------- 輸入緩衝（格鬥遊戲式） ----------
  // 記錄最近的動作按下事件（含時間戳），遊戲可在窗口內「消費」它，
  // 例如落地前先按跳躍，落地瞬間仍能觸發（coyote / buffer 手感）。
  function InputBuffer(capacity) {
    this.capacity = capacity > 0 ? capacity | 0 : 64;
    this.entries = []; // {action, t, consumed}
  }
  InputBuffer.prototype.push = function (action, t) {
    this.entries.push({ action: action, t: isNum(t) ? t : nowMs(), consumed: false });
    if (this.entries.length > this.capacity) {
      this.entries.splice(0, this.entries.length - this.capacity);
    }
  };
  InputBuffer.prototype.prune = function (t, maxAgeMs) {
    var cutoff = (isNum(t) ? t : nowMs()) - (isNum(maxAgeMs) ? maxAgeMs : 2000);
    this.entries = this.entries.filter(function (e) { return e.t >= cutoff; });
  };
  // 窗口內是否有未消費的該動作；有則標記消費並回 true
  InputBuffer.prototype.consume = function (action, windowMs, t) {
    var now = isNum(t) ? t : nowMs();
    var win = isNum(windowMs) ? windowMs : 150;
    for (var i = this.entries.length - 1; i >= 0; i--) {
      var e = this.entries[i];
      if (e.action === action && !e.consumed && now - e.t <= win && now - e.t >= 0) {
        e.consumed = true;
        return true;
      }
    }
    return false;
  };
  InputBuffer.prototype.peek = function (action, windowMs, t) {
    var now = isNum(t) ? t : nowMs();
    var win = isNum(windowMs) ? windowMs : 150;
    for (var i = this.entries.length - 1; i >= 0; i--) {
      var e = this.entries[i];
      if (e.action === action && !e.consumed && now - e.t <= win) return e;
    }
    return null;
  };
  InputBuffer.prototype.recent = function (windowMs, t) {
    var now = isNum(t) ? t : nowMs();
    var win = isNum(windowMs) ? windowMs : 1000;
    return this.entries.filter(function (e) { return now - e.t <= win; })
      .map(function (e) { return { action: e.action, t: e.t, age: now - e.t }; });
  };
  InputBuffer.prototype.clear = function () { this.entries.length = 0; };

  // ---------- 連段 / 指令偵測 ----------
  // 序列如 ['down','right','attack']（波動拳）或 [{token:'down',within:300},...]。
  // feed(token,t) 回傳剛完成的指令名稱陣列；逾時自動重置進度。
  function ComboDetector() {
    this.combos = {};   // name -> {steps:[{token,within}], index, lastT, priority}
    this.history = [];  // {token,t}
    this.maxHistory = 32;
  }
  ComboDetector.prototype.define = function (name, sequence, opts) {
    opts = opts || {};
    var steps = (sequence || []).map(function (s) {
      if (typeof s === 'string') return { token: s, within: opts.within || 400 };
      return { token: s.token || s.action, within: s.within || opts.within || 400 };
    });
    this.combos[name] = {
      name: name, steps: steps, index: 0, lastT: -Infinity,
      priority: opts.priority || steps.length,
      totalWindow: opts.totalWindow || 0, startT: 0
    };
    return this;
  };
  ComboDetector.prototype.remove = function (name) { delete this.combos[name]; };
  ComboDetector.prototype.reset = function () {
    for (var k in this.combos) { this.combos[k].index = 0; this.combos[k].lastT = -Infinity; }
    this.history.length = 0;
  };
  ComboDetector.prototype.progress = function (name) {
    var c = this.combos[name];
    if (!c) return null;
    return { index: c.index, total: c.steps.length, next: c.steps[c.index] ? c.steps[c.index].token : null };
  };
  ComboDetector.prototype.feed = function (token, t) {
    t = isNum(t) ? t : nowMs();
    this.history.push({ token: token, t: t });
    if (this.history.length > this.maxHistory) this.history.shift();
    var matched = [];
    for (var name in this.combos) {
      var c = this.combos[name];
      if (!c.steps.length) continue;
      var step = c.steps[c.index];
      var timedOut = c.index > 0 && (t - c.lastT > step.within ||
        (c.totalWindow > 0 && t - c.startT > c.totalWindow));
      if (timedOut) c.index = 0;
      step = c.steps[c.index];
      if (token === step.token) {
        if (c.index === 0) c.startT = t;
        c.index++;
        c.lastT = t;
        if (c.index >= c.steps.length) {
          matched.push(c);
          c.index = 0;
          c.lastT = -Infinity;
        }
      } else if (c.index > 0 && token === c.steps[0].token) {
        // 錯誤輸入但剛好是起手式：重新起算而非全丟
        c.index = 1;
        c.startT = t;
        c.lastT = t;
      } else if (c.index > 0) {
        c.index = 0;
        c.lastT = -Infinity;
      }
    }
    matched.sort(function (a, b) { return b.priority - a.priority; });
    return matched.map(function (c) { return c.name; });
  };
  // 小鍵盤記法解析："236P" → ['down','downRight','right','attack']；
  // "623K"、"41236P"、"66"（前衝）、"22P" 等格鬥常見記法。
  var NUMPAD_DIRS = {
    '1': 'downLeft', '2': 'down', '3': 'downRight', '4': 'left',
    '5': 'neutral', '6': 'right', '7': 'upLeft', '8': 'up', '9': 'upRight'
  };
  var MOTION_BUTTONS = {
    P: 'attack', K: 'skill1', S: 'skill2', H: 'skill3',
    A: 'attack', B: 'skill1', C: 'skill2', D: 'skill3'
  };
  function parseMotionNotation(str, buttonMap) {
    var map = buttonMap || MOTION_BUTTONS;
    var out = [];
    String(str || '').split('').forEach(function (ch) {
      if (NUMPAD_DIRS[ch]) out.push(NUMPAD_DIRS[ch]);
      else if (map[ch]) out.push(map[ch]);
      else if (map[ch.toUpperCase()]) out.push(map[ch.toUpperCase()]);
    });
    return out;
  }
  // 由目前方向動作組合成八方向 token（供連段餵入）
  function directionToken(up, down, left, right) {
    var v = up && !down ? 'up' : (down && !up ? 'down' : '');
    var h = left && !right ? 'Left' : (right && !left ? 'Right' : '');
    if (!v && !h) return 'neutral';
    if (!v) return h.toLowerCase();
    return v + h;
  }

  // ---------- 手勢辨識（純函數，輸入點串流） ----------
  // 點格式 {x,y,t}；串流為單一指標由按下到放開的點陣列。
  var GESTURE_DEFAULTS = {
    tapMaxMs: 250, tapMaxDist: 12,
    doubleTapMaxGapMs: 350, doubleTapMaxDist: 40,
    longPressMs: 500, longPressMaxDist: 16,
    swipeMinDist: 48, swipeMaxMs: 600, flickMinVelocity: 0.55 // px/ms
  };
  function streamStats(points) {
    if (!points || !points.length) return null;
    var first = points[0], last = points[points.length - 1];
    var maxDist = 0, pathLen = 0, i, d;
    for (i = 1; i < points.length; i++) {
      d = Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y);
      pathLen += d;
      var dd = Math.hypot(points[i].x - first.x, points[i].y - first.y);
      if (dd > maxDist) maxDist = dd;
    }
    var dx = last.x - first.x, dy = last.y - first.y;
    var dist = Math.hypot(dx, dy);
    var dt = Math.max(0, (last.t || 0) - (first.t || 0));
    return {
      startX: first.x, startY: first.y, endX: last.x, endY: last.y,
      dx: dx, dy: dy, dist: dist, maxDist: maxDist, pathLen: pathLen,
      dt: dt, velocity: dt > 0 ? dist / dt : 0,
      angle: Math.atan2(dy, dx),
      straightness: pathLen > 0 ? dist / pathLen : 1
    };
  }
  function swipeDirection(dx, dy, eightWay) {
    if (dx === 0 && dy === 0) return 'none';
    var deg = Math.atan2(dy, dx) * 180 / Math.PI; // 螢幕座標 y 向下
    if (eightWay) {
      var dirs = ['right', 'downRight', 'down', 'downLeft', 'left', 'upLeft', 'up', 'upRight'];
      var idx = Math.round(((deg + 360) % 360) / 45) % 8;
      return dirs[idx];
    }
    if (Math.abs(dx) >= Math.abs(dy)) return dx > 0 ? 'right' : 'left';
    return dy > 0 ? 'down' : 'up';
  }
  var SWIPE_LABELS = {
    right: '向右滑', left: '向左滑', up: '向上滑', down: '向下滑',
    upRight: '向右上滑', upLeft: '向左上滑',
    downRight: '向右下滑', downLeft: '向左下滑', none: '無方向'
  };
  // 分析單一指標串流 → 手勢物件或 null
  function analyzePointerStream(points, opts) {
    var o = copyObj(GESTURE_DEFAULTS);
    if (opts) for (var k in opts) o[k] = opts[k];
    var s = streamStats(points);
    if (!s) return null;
    var base = {
      x: s.endX, y: s.endY, startX: s.startX, startY: s.startY,
      dx: s.dx, dy: s.dy, dist: s.dist, dt: s.dt, velocity: s.velocity
    };
    if (s.maxDist <= o.tapMaxDist && s.dt <= o.tapMaxMs) {
      base.type = 'tap'; return base;
    }
    if (s.maxDist <= o.longPressMaxDist && s.dt >= o.longPressMs) {
      base.type = 'longPress'; return base;
    }
    if (s.dist >= o.swipeMinDist && s.dt <= o.swipeMaxMs) {
      base.type = s.velocity >= o.flickMinVelocity ? 'flick' : 'swipe';
      base.direction = swipeDirection(s.dx, s.dy, o.eightWay);
      base.directionLabel = SWIPE_LABELS[base.direction];
      return base;
    }
    if (s.dist >= o.swipeMinDist) {
      base.type = 'drag';
      base.direction = swipeDirection(s.dx, s.dy, o.eightWay);
      return base;
    }
    base.type = 'press';
    return base;
  }
  // 雙指捏合：由前後兩組雙點計算縮放比、旋轉角、中心位移
  function pinchTransform(a0, b0, a1, b1) {
    var d0 = Math.hypot(b0.x - a0.x, b0.y - a0.y);
    var d1 = Math.hypot(b1.x - a1.x, b1.y - a1.y);
    var ang0 = Math.atan2(b0.y - a0.y, b0.x - a0.x);
    var ang1 = Math.atan2(b1.y - a1.y, b1.x - a1.x);
    var rot = ang1 - ang0;
    while (rot > Math.PI) rot -= Math.PI * 2;
    while (rot < -Math.PI) rot += Math.PI * 2;
    return {
      scale: d0 > 0 ? d1 / d0 : 1,
      rotation: rot,
      rotationDeg: rot * 180 / Math.PI,
      centerX: (a1.x + b1.x) / 2, centerY: (a1.y + b1.y) / 2,
      centerDx: (a1.x + b1.x) / 2 - (a0.x + b0.x) / 2,
      centerDy: (a1.y + b1.y) / 2 - (a0.y + b0.y) / 2,
      distance: d1
    };
  }
  // 即時手勢追蹤器：餵入 pointer 事件（down/move/up），回傳觸發的手勢陣列。
  // 支援 tap / doubleTap / longPress（需 tick）/ swipe / flick / pinch / rotate。
  function GestureTracker(opts) {
    this.opts = copyObj(GESTURE_DEFAULTS);
    if (opts) for (var k in opts) this.opts[k] = opts[k];
    this.pointers = {};   // id -> {points:[], longFired:bool}
    this.lastTap = null;  // {x,y,t}
    this.pinchStart = null;
    this.onGesture = (opts && opts.onGesture) || null;
  }
  GestureTracker.prototype._emit = function (list, g) {
    list.push(g);
    if (this.onGesture) this.onGesture(g);
  };
  GestureTracker.prototype.feed = function (ev) {
    var out = [];
    if (!ev || ev.id === undefined) return out;
    var t = isNum(ev.t) ? ev.t : nowMs();
    var p = { x: ev.x || 0, y: ev.y || 0, t: t };
    if (ev.type === 'down') {
      this.pointers[ev.id] = { points: [p], longFired: false };
      var ids = Object.keys(this.pointers);
      if (ids.length === 2) {
        var a = this.pointers[ids[0]].points.slice(-1)[0];
        var b = this.pointers[ids[1]].points.slice(-1)[0];
        this.pinchStart = { a: { x: a.x, y: a.y }, b: { x: b.x, y: b.y } };
      }
    } else if (ev.type === 'move') {
      var rec = this.pointers[ev.id];
      if (!rec) return out;
      rec.points.push(p);
      var ids2 = Object.keys(this.pointers);
      if (ids2.length === 2 && this.pinchStart) {
        var pa = this.pointers[ids2[0]].points.slice(-1)[0];
        var pb = this.pointers[ids2[1]].points.slice(-1)[0];
        var tr = pinchTransform(this.pinchStart.a, this.pinchStart.b, pa, pb);
        tr.type = Math.abs(tr.rotationDeg) > 12 && Math.abs(tr.scale - 1) < 0.15
          ? 'rotate' : 'pinch';
        tr.t = t;
        this._emit(out, tr);
      }
    } else if (ev.type === 'up' || ev.type === 'cancel') {
      var rec2 = this.pointers[ev.id];
      if (!rec2) return out;
      rec2.points.push(p);
      delete this.pointers[ev.id];
      if (Object.keys(this.pointers).length < 2) this.pinchStart = null;
      if (rec2.longFired) return out; // 長按已觸發，放開不再算 tap
      var g = analyzePointerStream(rec2.points, this.opts);
      if (!g) return out;
      g.t = t;
      if (g.type === 'tap' && this.lastTap &&
          t - this.lastTap.t <= this.opts.doubleTapMaxGapMs &&
          Math.hypot(g.x - this.lastTap.x, g.y - this.lastTap.y) <= this.opts.doubleTapMaxDist) {
        this.lastTap = null;
        this._emit(out, { type: 'doubleTap', x: g.x, y: g.y, t: t });
      } else {
        if (g.type === 'tap') this.lastTap = { x: g.x, y: g.y, t: t };
        this._emit(out, g);
      }
    }
    return out;
  };
  // 長按需由遊戲迴圈定期 tick 檢查（按下未放開超過門檻即觸發一次）
  GestureTracker.prototype.tick = function (t) {
    t = isNum(t) ? t : nowMs();
    var out = [];
    for (var id in this.pointers) {
      var rec = this.pointers[id];
      if (rec.longFired || !rec.points.length) continue;
      var first = rec.points[0];
      var last = rec.points[rec.points.length - 1];
      if (t - first.t >= this.opts.longPressMs &&
          Math.hypot(last.x - first.x, last.y - first.y) <= this.opts.longPressMaxDist) {
        rec.longFired = true;
        this._emit(out, { type: 'longPress', x: last.x, y: last.y, t: t });
      }
    }
    return out;
  };
  GestureTracker.prototype.reset = function () {
    this.pointers = {}; this.lastTap = null; this.pinchStart = null;
  };

  // ---------- 虛擬搖桿（純數學 + 守衛 DOM 小工具） ----------
  // knob 位移 → 正規化向量：超出半徑夾住、死區、八方向吸附（可選）。
  function joystickVector(dx, dy, radius, opts) {
    opts = opts || {};
    radius = radius > 0 ? radius : 48;
    var len = Math.hypot(dx, dy);
    var clamped = Math.min(len, radius);
    var ux = len > 0 ? dx / len : 0;
    var uy = len > 0 ? dy / len : 0;
    var mag = clamped / radius;
    mag = applyDeadzone(mag, isNum(opts.deadzone) ? opts.deadzone : 0.12);
    if (opts.curve) mag = applyResponseCurve(mag, opts.curve);
    var x = ux * mag, y = uy * mag;
    var angle = Math.atan2(y, x);
    var direction = mag === 0 ? 'neutral' : swipeDirection(x, y, true);
    if (opts.snap8 && mag > 0) {
      var snapped = Math.round(angle / (Math.PI / 4)) * (Math.PI / 4);
      x = Math.cos(snapped) * mag;
      y = Math.sin(snapped) * mag;
      angle = snapped;
    }
    return {
      x: x, y: y, magnitude: mag, angle: angle,
      angleDeg: angle * 180 / Math.PI, direction: direction,
      knobX: ux * clamped, knobY: uy * clamped,
      active: mag > 0
    };
  }
  function VirtualJoystick(opts) {
    opts = opts || {};
    this.radius = opts.radius || 56;
    this.deadzone = isNum(opts.deadzone) ? opts.deadzone : 0.12;
    this.snap8 = !!opts.snap8;
    this.floating = opts.floating !== false; // 浮動式：按下處即中心
    this.centerX = opts.x || 0;
    this.centerY = opts.y || 0;
    this.pointerId = null;
    this.vector = joystickVector(0, 0, this.radius, this);
    this.onChange = opts.onChange || null;
    this.el = null; this.knobEl = null;
  }
  VirtualJoystick.prototype.pointerDown = function (id, x, y) {
    if (this.pointerId !== null) return false;
    this.pointerId = id;
    if (this.floating) { this.centerX = x; this.centerY = y; }
    return this.pointerMove(id, x, y);
  };
  VirtualJoystick.prototype.pointerMove = function (id, x, y) {
    if (id !== this.pointerId) return false;
    this.vector = joystickVector(x - this.centerX, y - this.centerY, this.radius, this);
    if (this.onChange) this.onChange(this.vector);
    this._renderKnob();
    return true;
  };
  VirtualJoystick.prototype.pointerUp = function (id) {
    if (id !== this.pointerId) return false;
    this.pointerId = null;
    this.vector = joystickVector(0, 0, this.radius, this);
    if (this.onChange) this.onChange(this.vector);
    this._renderKnob();
    return true;
  };
  VirtualJoystick.prototype._renderKnob = function () {
    if (!this.knobEl) return;
    var k = this.vector;
    this.knobEl.style.transform =
      'translate(calc(-50% + ' + k.knobX + 'px), calc(-50% + ' + k.knobY + 'px))';
  };
  // 建立 DOM 小工具（無 document 時回 null，純邏輯仍可用）
  VirtualJoystick.prototype.mount = function (parent) {
    if (typeof document === 'undefined' || !parent || !parent.appendChild) return null;
    var self = this;
    var el = document.createElement('div');
    el.className = 'kos-vjoystick';
    el.setAttribute('aria-label', '虛擬搖桿');
    el.style.cssText = 'position:relative;width:' + (this.radius * 2) + 'px;height:' +
      (this.radius * 2) + 'px;border-radius:50%;background:rgba(255,255,255,.12);' +
      'border:2px solid rgba(255,255,255,.35);touch-action:none;user-select:none;';
    var knob = document.createElement('div');
    knob.style.cssText = 'position:absolute;left:50%;top:50%;width:44%;height:44%;' +
      'border-radius:50%;background:rgba(255,255,255,.45);pointer-events:none;';
    el.appendChild(knob);
    parent.appendChild(el);
    this.el = el; this.knobEl = knob;
    this._renderKnob();
    function local(e) {
      var r = el.getBoundingClientRect();
      return { x: e.clientX - r.left - self.radius, y: e.clientY - r.top - self.radius };
    }
    el.addEventListener('pointerdown', function (e) {
      el.setPointerCapture && el.setPointerCapture(e.pointerId);
      var p = local(e);
      self.centerX = 0; self.centerY = 0;
      self.pointerDown(e.pointerId, p.x, p.y);
      e.preventDefault();
    });
    el.addEventListener('pointermove', function (e) {
      var p = local(e); self.pointerMove(e.pointerId, p.x, p.y);
    });
    function up(e) { self.pointerUp(e.pointerId); }
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
    return el;
  };
  VirtualJoystick.prototype.destroy = function () {
    if (this.el && this.el.parentNode) this.el.parentNode.removeChild(this.el);
    this.el = null; this.knobEl = null;
  };
  // 虛擬按鈕資料（供觸控 UI 排版與 InputManager touch 綁定對應）
  function virtualButtonLayout(preset) {
    if (preset === 'fighting') {
      return [
        { id: 'attack', label: '拳', action: 'attack', x: 0.82, y: 0.72, r: 34 },
        { id: 'skill1', label: '腳', action: 'skill1', x: 0.92, y: 0.62, r: 34 },
        { id: 'block', label: '防', action: 'block', x: 0.72, y: 0.60, r: 30 },
        { id: 'dash', label: '衝', action: 'dash', x: 0.90, y: 0.82, r: 28 }
      ];
    }
    return [
      { id: 'attack', label: '攻', action: 'attack', x: 0.86, y: 0.74, r: 36 },
      { id: 'jump', label: '跳', action: 'jump', x: 0.94, y: 0.60, r: 32 },
      { id: 'dodge', label: '閃', action: 'dodge', x: 0.76, y: 0.60, r: 30 },
      { id: 'skill1', label: '技', action: 'skill1', x: 0.78, y: 0.84, r: 28 },
      { id: 'menu', label: '單', action: 'menu', x: 0.94, y: 0.10, r: 24 }
    ];
  }

  // ---------- InputManager ----------
  // 每幀流程：事件（或注入）更新即時狀態 → update() 計算 pressed/released 邊緣
  // 與動作狀態 → 遊戲查詢 isActionDown/Pressed/Released。幀內按下又放開不會遺失
  // （事件佇列保留 press/release 邊緣至下一次 update）。
  function InputManager(opts) {
    opts = opts || {};
    this.keys = {};            // code -> bool（即時）
    this._prevKeys = {};
    this._keyPressed = {};     // 本幀邊緣（update 後）
    this._keyReleased = {};
    this._keyPressQueue = {};  // 幀間累積
    this._keyReleaseQueue = {};
    this.mouse = {
      x: 0, y: 0, prevX: 0, prevY: 0, dx: 0, dy: 0,
      buttons: {}, pressed: {}, released: {},
      wheelX: 0, wheelY: 0, wheelAccumX: 0, wheelAccumY: 0,
      dragging: false, dragStartX: 0, dragStartY: 0, dragButton: -1,
      inside: false
    };
    this._mousePressQueue = {};
    this._mouseReleaseQueue = {};
    this._wheelQueueX = 0; this._wheelQueueY = 0;
    this.touches = {};         // id -> {x,y,startX,startY,t,force}
    this.touchButtons = {};    // 虛擬按鈕 id -> bool
    this.gamepads = [];        // 正規化後的手把狀態
    this.padDeadzone = isNum(opts.padDeadzone) ? opts.padDeadzone : 0.18;
    this.padCurve = isNum(opts.padCurve) ? opts.padCurve : 1;
    this.actions = {};         // name -> {bindings:[normalized], label}
    this._actionDown = {};
    this._actionPressed = {};
    this._actionReleased = {};
    this._prevActionDown = {};
    this._actionPressQueue = {};
    this._actionReleaseQueue = {};
    this.buffer = new InputBuffer(opts.bufferCapacity || 64);
    this.bufferWindowMs = isNum(opts.bufferWindowMs) ? opts.bufferWindowMs : 180;
    this.combos = new ComboDetector();
    this._comboCallbacks = [];
    this._lastDirection = 'neutral';
    this.textMode = false;     // 文字輸入模式：遊戲動作停用（打字不觸發攻擊）
    this.preventDefaultKeys = {};
    (opts.preventDefaultKeys || ['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft',
      'ArrowRight', 'Tab']).forEach(function (c) { this.preventDefaultKeys[c] = true; }, this);
    this._listeners = [];
    this._attachedEl = null;
    this._recording = null;
    this.frame = 0;
    this.timeMs = 0;
    this._lastUpdateT = null;
    this.onAction = opts.onAction || null; // (name, 'pressed'|'released', t)
    if (opts.preset !== null) this.applyPreset(opts.preset || 'rpg');
    if (opts.bindings) this.deserializeBindings(opts.bindings);
  }

  // ----- 動作定義與映射 -----
  InputManager.prototype.defineAction = function (name, bindings, label) {
    var list = (bindings || []).map(normalizeBinding).filter(Boolean);
    this.actions[name] = { bindings: list, label: label || ACTION_LABELS[name] || name };
    return this;
  };
  InputManager.prototype.removeAction = function (name) {
    delete this.actions[name];
    delete this._actionDown[name];
    return this;
  };
  InputManager.prototype.hasAction = function (name) { return !!this.actions[name]; };
  InputManager.prototype.actionNames = function () { return Object.keys(this.actions); };
  InputManager.prototype.actionLabel = function (name) {
    return this.actions[name] ? this.actions[name].label : (ACTION_LABELS[name] || name);
  };
  InputManager.prototype.getBindings = function (name) {
    return this.actions[name] ? this.actions[name].bindings.slice() : [];
  };
  InputManager.prototype.applyPreset = function (presetName) {
    var p = PRESETS[presetName];
    if (!p) return false;
    var map = p.bindings();
    this.actions = {};
    for (var name in map) this.defineAction(name, map[name]);
    this.presetName = presetName;
    return true;
  };
  // 重新綁定：mode 'replace'（取代全部）/ 'add' / 'replaceOne'（取代同型別第一個）
  InputManager.prototype.remap = function (name, binding, mode) {
    var n = normalizeBinding(binding);
    if (!n) return false;
    if (!this.actions[name]) this.defineAction(name, []);
    var list = this.actions[name].bindings;
    mode = mode || 'replace';
    if (mode === 'add') {
      if (!list.some(function (b) { return bindingsEqual(b, n); })) list.push(n);
    } else if (mode === 'replaceOne') {
      var idx = -1;
      for (var i = 0; i < list.length; i++) if (list[i].type === n.type) { idx = i; break; }
      if (idx >= 0) list[idx] = n; else list.push(n);
    } else {
      this.actions[name].bindings = [n];
    }
    return true;
  };
  InputManager.prototype.unbind = function (name, binding) {
    if (!this.actions[name]) return false;
    if (!binding) { this.actions[name].bindings = []; return true; }
    var s = bindingToString(binding);
    this.actions[name].bindings = this.actions[name].bindings.filter(function (b) {
      return bindingToString(b) !== s;
    });
    return true;
  };
  // 衝突偵測：同一綁定被哪些動作使用（設定介面提示用）
  InputManager.prototype.findConflicts = function (binding, exceptAction) {
    var s = bindingToString(binding);
    var out = [];
    for (var name in this.actions) {
      if (name === exceptAction) continue;
      if (this.actions[name].bindings.some(function (b) { return bindingToString(b) === s; })) {
        out.push(name);
      }
    }
    return out;
  };
  InputManager.prototype.allConflicts = function () {
    var seen = {}, out = [];
    for (var name in this.actions) {
      var self = this;
      this.actions[name].bindings.forEach(function (b) {
        var s = bindingToString(b);
        if (seen[s] && seen[s] !== name) {
          out.push({ binding: s, label: bindingLabel(b), actions: [seen[s], name] });
        } else seen[s] = name;
      });
    }
    return out;
  };
  // 序列化 / 還原（JSON 安全格式：{action:[bindingString,...]}）
  InputManager.prototype.serializeBindings = function () {
    var out = {};
    for (var name in this.actions) {
      out[name] = this.actions[name].bindings.map(bindingToString);
    }
    return { version: 1, preset: this.presetName || null, actions: out };
  };
  InputManager.prototype.deserializeBindings = function (data) {
    if (!data) return false;
    var map = data.actions || data; // 容許直接傳 {action:[...]}
    if (typeof map !== 'object') return false;
    this.actions = {};
    for (var name in map) {
      if (Array.isArray(map[name])) this.defineAction(name, map[name]);
    }
    if (data.preset) this.presetName = data.preset;
    return true;
  };
  InputManager.prototype.saveBindings = function (key) {
    key = key || 'engine-input-bindings';
    if (KOS.storage && typeof KOS.storage.set === 'function') {
      try { return KOS.storage.set(key, this.serializeBindings()) !== false; }
      catch (e) { return false; }
    }
    return false;
  };
  InputManager.prototype.loadBindings = function (key) {
    key = key || 'engine-input-bindings';
    if (KOS.storage && typeof KOS.storage.get === 'function') {
      try {
        var data = KOS.storage.get(key, null);
        if (data) return this.deserializeBindings(data);
      } catch (e) { /* 忽略損壞存檔 */ }
    }
    return false;
  };

  // ----- 即時狀態注入（DOM 事件與測試/重播共用同一入口） -----
  InputManager.prototype._record = function (ev) {
    if (this._recording) {
      ev.t = Math.round((isNum(ev.t) ? ev.t : nowMs()) - this._recording.startT);
      this._recording.events.push(ev);
    }
  };
  InputManager.prototype.keyDown = function (code, t, repeat) {
    if (!code) return;
    this._record({ type: 'keyDown', code: code, t: t });
    if (this.keys[code] && repeat) return;
    if (!this.keys[code]) {
      this.keys[code] = true;
      this._keyPressQueue[code] = true;
      this._queueActionEdges(t);
    }
  };
  InputManager.prototype.keyUp = function (code, t) {
    if (!code) return;
    this._record({ type: 'keyUp', code: code, t: t });
    if (this.keys[code]) {
      this.keys[code] = false;
      this._keyReleaseQueue[code] = true;
      this._queueActionEdges(t);
    }
  };
  InputManager.prototype.mouseMove = function (x, y, t) {
    this._record({ type: 'mouseMove', x: x, y: y, t: t });
    this.mouse.x = x; this.mouse.y = y; this.mouse.inside = true;
  };
  InputManager.prototype.mouseDown = function (button, x, y, t) {
    this._record({ type: 'mouseDown', button: button, x: x, y: y, t: t });
    if (isNum(x)) { this.mouse.x = x; this.mouse.y = y; }
    if (!this.mouse.buttons[button]) {
      this.mouse.buttons[button] = true;
      this._mousePressQueue[button] = true;
      this.mouse.dragging = true;
      this.mouse.dragButton = button;
      this.mouse.dragStartX = this.mouse.x;
      this.mouse.dragStartY = this.mouse.y;
      this._queueActionEdges(t);
    }
  };
  InputManager.prototype.mouseUp = function (button, x, y, t) {
    this._record({ type: 'mouseUp', button: button, x: x, y: y, t: t });
    if (isNum(x)) { this.mouse.x = x; this.mouse.y = y; }
    if (this.mouse.buttons[button]) {
      this.mouse.buttons[button] = false;
      this._mouseReleaseQueue[button] = true;
      if (this.mouse.dragButton === button) this.mouse.dragging = false;
      this._queueActionEdges(t);
    }
  };
  InputManager.prototype.mouseWheel = function (dx, dy, t) {
    this._record({ type: 'mouseWheel', dx: dx, dy: dy, t: t });
    this._wheelQueueX += dx || 0;
    this._wheelQueueY += dy || 0;
  };
  InputManager.prototype.touchStart = function (id, x, y, t, force) {
    this._record({ type: 'touchStart', id: id, x: x, y: y, t: t });
    this.touches[id] = {
      id: id, x: x, y: y, startX: x, startY: y,
      prevX: x, prevY: y, t: isNum(t) ? t : nowMs(), force: force || 0
    };
  };
  InputManager.prototype.touchMove = function (id, x, y, t) {
    this._record({ type: 'touchMove', id: id, x: x, y: y, t: t });
    var tc = this.touches[id];
    if (!tc) { this.touchStart(id, x, y, t); return; }
    tc.prevX = tc.x; tc.prevY = tc.y; tc.x = x; tc.y = y;
  };
  InputManager.prototype.touchEnd = function (id, x, y, t) {
    this._record({ type: 'touchEnd', id: id, x: x, y: y, t: t });
    delete this.touches[id];
  };
  InputManager.prototype.setTouchButton = function (id, down, t) {
    this._record({ type: 'touchButton', id: id, down: !!down, t: t });
    if (!!this.touchButtons[id] !== !!down) {
      this.touchButtons[id] = !!down;
      this._queueActionEdges(t);
    }
  };
  // 手把狀態注入（測試與 DOM 輪詢共用）：pads = [{buttons:[bool|{pressed,value}], axes:[n]}]
  InputManager.prototype.injectGamepads = function (pads, t) {
    var prev = this.gamepads;
    this.gamepads = (pads || []).map(function (pad, i) {
      if (!pad) return null;
      var buttons = {};
      GAMEPAD_BUTTONS.forEach(function (name, idx) {
        var b = pad.buttons && pad.buttons[idx];
        buttons[name] = typeof b === 'object' && b !== null
          ? { pressed: !!b.pressed, value: isNum(b.value) ? b.value : (b.pressed ? 1 : 0) }
          : { pressed: !!b, value: b ? 1 : 0 };
      });
      var axes = {};
      GAMEPAD_AXES.forEach(function (name, idx) {
        axes[name] = pad.axes && isNum(pad.axes[idx]) ? clamp(pad.axes[idx], -1, 1) : 0;
      });
      return {
        index: i, id: pad.id || ('手把 ' + (i + 1)),
        connected: pad.connected !== false, buttons: buttons, axes: axes
      };
    });
    // 按鈕邊緣 → 動作佇列
    var changed = false;
    for (var i = 0; i < this.gamepads.length; i++) {
      var cur = this.gamepads[i], old = prev[i];
      if (!cur) continue;
      for (var b = 0; b < GAMEPAD_BUTTONS.length; b++) {
        var name = GAMEPAD_BUTTONS[b];
        var was = old && old.buttons[name] ? old.buttons[name].pressed : false;
        if (cur.buttons[name].pressed !== was) changed = true;
      }
    }
    if (changed) this._queueActionEdges(t);
  };
  InputManager.prototype.pollGamepads = function (t) {
    if (typeof navigator === 'undefined' || !navigator.getGamepads) return false;
    var raw;
    try { raw = navigator.getGamepads(); } catch (e) { return false; }
    if (!raw) return false;
    var pads = [];
    for (var i = 0; i < raw.length; i++) {
      var p = raw[i];
      pads.push(p ? { id: p.id, connected: p.connected, buttons: p.buttons, axes: p.axes } : null);
    }
    this.injectGamepads(pads, t);
    return true;
  };

  // ----- 動作狀態計算 -----
  InputManager.prototype._bindingDown = function (b) {
    if (b.type === 'key') return !!this.keys[b.code];
    if (b.type === 'mouse') return !!this.mouse.buttons[b.button];
    if (b.type === 'touch') return !!this.touchButtons[b.id];
    if (b.type === 'pad') {
      for (var i = 0; i < this.gamepads.length; i++) {
        var p = this.gamepads[i];
        if (p && p.buttons[b.button] && p.buttons[b.button].pressed) return true;
      }
      return false;
    }
    if (b.type === 'padAxis') {
      for (var j = 0; j < this.gamepads.length; j++) {
        var q = this.gamepads[j];
        if (!q) continue;
        var v = q.axes[b.axis] || 0;
        if (b.direction > 0 ? v >= b.threshold : v <= -b.threshold) return true;
      }
      return false;
    }
    return false;
  };
  InputManager.prototype._computeActionDown = function (name) {
    if (this.textMode) return false;
    var a = this.actions[name];
    if (!a) return false;
    for (var i = 0; i < a.bindings.length; i++) {
      if (this._bindingDown(a.bindings[i])) return true;
    }
    return false;
  };
  // 事件發生當下就比對動作邊緣並排入佇列，確保快速點按不遺失；
  // 同時寫入輸入緩衝與連段偵測器。
  InputManager.prototype._queueActionEdges = function (t) {
    t = isNum(t) ? t : nowMs();
    for (var name in this.actions) {
      var down = this._computeActionDown(name);
      var was = !!this._actionDown[name];
      if (down && !was) {
        this._actionDown[name] = true;
        this._actionPressQueue[name] = true;
        this.buffer.push(name, t);
        // 方向動作不直接餵連段：由 _feedDirection 的八方向 token 代表，
        // 避免 'down' 動作與 'down' 方向重複餵入污染序列比對。
        if (name !== 'up' && name !== 'down' && name !== 'left' && name !== 'right') {
          this._feedCombo(name, t);
        }
        if (this.onAction) this.onAction(name, 'pressed', t);
      } else if (!down && was) {
        this._actionDown[name] = false;
        this._actionReleaseQueue[name] = true;
        if (this.onAction) this.onAction(name, 'released', t);
      }
    }
    this._feedDirection(t);
  };
  InputManager.prototype._feedDirection = function (t) {
    var dir = directionToken(
      this._computeActionDown('up'), this._computeActionDown('down'),
      this._computeActionDown('left'), this._computeActionDown('right'));
    if (dir !== this._lastDirection) {
      this._lastDirection = dir;
      if (dir !== 'neutral') this._feedCombo(dir, t);
    }
  };
  InputManager.prototype._feedCombo = function (token, t) {
    var matched = this.combos.feed(token, t);
    if (matched.length && this._comboCallbacks.length) {
      var self = this;
      matched.forEach(function (name) {
        self._comboCallbacks.forEach(function (cb) { cb(name, t); });
      });
    }
    return matched;
  };
  InputManager.prototype.defineCombo = function (name, sequence, opts) {
    if (typeof sequence === 'string') sequence = parseMotionNotation(sequence, opts && opts.buttonMap);
    this.combos.define(name, sequence, opts);
    return this;
  };
  InputManager.prototype.onCombo = function (cb) {
    if (typeof cb === 'function') this._comboCallbacks.push(cb);
    return this;
  };

  // 每幀呼叫一次：結算邊緣、滑鼠位移、滾輪、手把輪詢。
  InputManager.prototype.update = function (t) {
    t = isNum(t) ? t : nowMs();
    this.frame++;
    this.timeMs = t;
    this.pollGamepads(t);
    // 軸向綁定（搖桿推過門檻）沒有事件，靠每幀比對補邊緣
    this._queueActionEdges(t);
    var name, code;
    this._keyPressed = {}; this._keyReleased = {};
    for (code in this._keyPressQueue) this._keyPressed[code] = true;
    for (code in this._keyReleaseQueue) this._keyReleased[code] = true;
    this._keyPressQueue = {}; this._keyReleaseQueue = {};
    this.mouse.pressed = {}; this.mouse.released = {};
    for (var mb in this._mousePressQueue) this.mouse.pressed[mb] = true;
    for (var mr in this._mouseReleaseQueue) this.mouse.released[mr] = true;
    this._mousePressQueue = {}; this._mouseReleaseQueue = {};
    this.mouse.dx = this.mouse.x - this.mouse.prevX;
    this.mouse.dy = this.mouse.y - this.mouse.prevY;
    this.mouse.prevX = this.mouse.x; this.mouse.prevY = this.mouse.y;
    this.mouse.wheelX = this._wheelQueueX;
    this.mouse.wheelY = this._wheelQueueY;
    this.mouse.wheelAccumX += this._wheelQueueX;
    this.mouse.wheelAccumY += this._wheelQueueY;
    this._wheelQueueX = 0; this._wheelQueueY = 0;
    this._actionPressed = {}; this._actionReleased = {};
    for (name in this._actionPressQueue) this._actionPressed[name] = true;
    for (name in this._actionReleaseQueue) this._actionReleased[name] = true;
    this._actionPressQueue = {}; this._actionReleaseQueue = {};
    for (name in this.actions) {
      this._prevActionDown[name] = !!this._actionDown[name];
      this._trackHold(name, t);
    }
    this._prevKeys = copyObj(this.keys);
    this.buffer.prune(t, 3000);
    this._lastUpdateT = t;
    return this;
  };

  // ----- 查詢 API -----
  InputManager.prototype.isKeyDown = function (code) { return !!this.keys[code]; };
  InputManager.prototype.isKeyPressed = function (code) { return !!this._keyPressed[code]; };
  InputManager.prototype.isKeyReleased = function (code) { return !!this._keyReleased[code]; };
  InputManager.prototype.anyKeyDown = function () {
    for (var c in this.keys) if (this.keys[c]) return true;
    return false;
  };
  InputManager.prototype.isMouseDown = function (b) { return !!this.mouse.buttons[b || 0]; };
  InputManager.prototype.isMousePressed = function (b) { return !!this.mouse.pressed[b || 0]; };
  InputManager.prototype.isMouseReleased = function (b) { return !!this.mouse.released[b || 0]; };
  InputManager.prototype.touchCount = function () { return Object.keys(this.touches).length; };
  InputManager.prototype.touchList = function () {
    var out = [];
    for (var id in this.touches) out.push(this.touches[id]);
    return out;
  };
  InputManager.prototype.isActionDown = function (name) {
    return !this.textMode && !!this._actionDown[name];
  };
  InputManager.prototype.isActionPressed = function (name) {
    return !this.textMode && !!this._actionPressed[name];
  };
  InputManager.prototype.isActionReleased = function (name) {
    return !!this._actionReleased[name];
  };
  InputManager.prototype.anyActionPressed = function () {
    for (var n in this._actionPressed) if (this._actionPressed[n]) return n;
    return null;
  };
  // 軸：負/正動作合成 -1..1（同按抵銷）；可疊加類比搖桿值取較大者
  InputManager.prototype.getAxis = function (negative, positive) {
    var v = 0;
    if (this.isActionDown(negative)) v -= 1;
    if (this.isActionDown(positive)) v += 1;
    return v;
  };
  InputManager.prototype.getAnalogAxis = function (axisName, padIndex) {
    var pad = this.gamepads[padIndex || 0];
    if (!pad) return 0;
    var v = applyDeadzone(pad.axes[axisName] || 0, this.padDeadzone);
    return applyResponseCurve(v, this.padCurve);
  };
  InputManager.prototype.getStick = function (side, padIndex) {
    var pad = this.gamepads[padIndex || 0];
    if (!pad) return { x: 0, y: 0, magnitude: 0 };
    var x = pad.axes[side === 'right' ? 'PadAxisRX' : 'PadAxisLX'] || 0;
    var y = pad.axes[side === 'right' ? 'PadAxisRY' : 'PadAxisLY'] || 0;
    var r = applyRadialDeadzone(x, y, this.padDeadzone);
    if (this.padCurve !== 1 && r.magnitude > 0) {
      var m = applyResponseCurve(r.magnitude, this.padCurve);
      r.x *= m / r.magnitude; r.y *= m / r.magnitude; r.magnitude = m;
    }
    return r;
  };
  InputManager.prototype.isPadButtonDown = function (button, padIndex) {
    if (padIndex !== undefined) {
      var p = this.gamepads[padIndex];
      return !!(p && p.buttons[button] && p.buttons[button].pressed);
    }
    for (var i = 0; i < this.gamepads.length; i++) {
      var q = this.gamepads[i];
      if (q && q.buttons[button] && q.buttons[button].pressed) return true;
    }
    return false;
  };
  InputManager.prototype.padButtonValue = function (button, padIndex) {
    var p = this.gamepads[padIndex || 0];
    return p && p.buttons[button] ? p.buttons[button].value : 0;
  };
  // 移動向量：鍵盤/十字鍵與左搖桿取一，斜向正規化（不會斜走比較快）
  InputManager.prototype.getMoveVector = function (opts) {
    opts = opts || {};
    var x = this.getAxis(opts.left || 'left', opts.right || 'right');
    var y = this.getAxis(opts.up || 'up', opts.down || 'down');
    var stick = this.getStick('left');
    if (Math.abs(stick.x) > Math.abs(x)) x = stick.x;
    if (Math.abs(stick.y) > Math.abs(y)) y = stick.y;
    var len = Math.hypot(x, y);
    if (len > 1) { x /= len; y /= len; len = 1; }
    return {
      x: x, y: y, magnitude: len,
      angle: len > 0 ? Math.atan2(y, x) : 0,
      direction: len > 0.01 ? swipeDirection(x, y, true) : 'neutral'
    };
  };
  // 緩衝消費：窗口內按過即觸發一次（跳躍預輸入、攻擊取消窗口等）
  InputManager.prototype.consumeBuffered = function (action, windowMs, t) {
    return this.buffer.consume(action, isNum(windowMs) ? windowMs : this.bufferWindowMs, t);
  };
  InputManager.prototype.peekBuffered = function (action, windowMs, t) {
    return this.buffer.peek(action, isNum(windowMs) ? windowMs : this.bufferWindowMs, t);
  };

  // ----- 模式與焦點 -----
  InputManager.prototype.setTextMode = function (on, t) {
    var was = this.textMode;
    this.textMode = !!on;
    if (was !== this.textMode) this._queueActionEdges(t);
    return this.textMode;
  };
  InputManager.prototype.setPreventDefault = function (code, on) {
    if (on === false) delete this.preventDefaultKeys[code];
    else this.preventDefaultKeys[code] = true;
    return this;
  };
  // 失焦自動釋放：避免切視窗回來角色還在跑
  InputManager.prototype.releaseAll = function (t) {
    var code;
    for (code in this.keys) {
      if (this.keys[code]) { this.keys[code] = false; this._keyReleaseQueue[code] = true; }
    }
    for (var b in this.mouse.buttons) {
      if (this.mouse.buttons[b]) {
        this.mouse.buttons[b] = false; this._mouseReleaseQueue[b] = true;
      }
    }
    this.mouse.dragging = false;
    this.touches = {};
    for (var id in this.touchButtons) this.touchButtons[id] = false;
    this._queueActionEdges(t);
  };

  // ----- DOM 監聽（守衛） -----
  InputManager.prototype._listen = function (target, type, fn, opts) {
    if (!target || !target.addEventListener) return;
    target.addEventListener(type, fn, opts);
    this._listeners.push({ target: target, type: type, fn: fn, opts: opts });
  };
  // attach(element)：鍵盤掛在 window（或 element 可聚焦時掛 element），
  // 滑鼠/觸控掛 element，座標換算為 element 內座標。
  InputManager.prototype.attach = function (element) {
    if (typeof document === 'undefined') return false;
    this.detach();
    var self = this;
    var el = element || document.body;
    this._attachedEl = el;
    var keyTarget = (typeof window !== 'undefined') ? window : el;
    function localPos(e) {
      if (el && el.getBoundingClientRect) {
        var r = el.getBoundingClientRect();
        return { x: e.clientX - r.left, y: e.clientY - r.top };
      }
      return { x: e.clientX || 0, y: e.clientY || 0 };
    }
    this._listen(keyTarget, 'keydown', function (e) {
      if (!self.textMode && self.preventDefaultKeys[e.code]) e.preventDefault();
      self.keyDown(e.code, e.timeStamp, e.repeat);
    });
    this._listen(keyTarget, 'keyup', function (e) {
      self.keyUp(e.code, e.timeStamp);
    });
    this._listen(el, 'mousemove', function (e) {
      var p = localPos(e); self.mouseMove(p.x, p.y, e.timeStamp);
    });
    this._listen(el, 'mousedown', function (e) {
      var p = localPos(e); self.mouseDown(e.button, p.x, p.y, e.timeStamp);
    });
    this._listen(typeof window !== 'undefined' ? window : el, 'mouseup', function (e) {
      var p = localPos(e); self.mouseUp(e.button, p.x, p.y, e.timeStamp);
    });
    this._listen(el, 'mouseenter', function () { self.mouse.inside = true; });
    this._listen(el, 'mouseleave', function () { self.mouse.inside = false; });
    this._listen(el, 'wheel', function (e) {
      var scale = e.deltaMode === 1 ? 16 : (e.deltaMode === 2 ? 400 : 1);
      self.mouseWheel(e.deltaX * scale, e.deltaY * scale, e.timeStamp);
      if (!self.textMode) e.preventDefault();
    }, { passive: false });
    this._listen(el, 'contextmenu', function (e) {
      if (!self.textMode) e.preventDefault();
    });
    function touchHandler(kind) {
      return function (e) {
        if (e.changedTouches) {
          for (var i = 0; i < e.changedTouches.length; i++) {
            var tc = e.changedTouches[i];
            var p = localPos(tc);
            if (kind === 'start') self.touchStart(tc.identifier, p.x, p.y, e.timeStamp, tc.force);
            else if (kind === 'move') self.touchMove(tc.identifier, p.x, p.y, e.timeStamp);
            else self.touchEnd(tc.identifier, p.x, p.y, e.timeStamp);
          }
        }
        if (!self.textMode && e.cancelable) e.preventDefault();
      };
    }
    this._listen(el, 'touchstart', touchHandler('start'), { passive: false });
    this._listen(el, 'touchmove', touchHandler('move'), { passive: false });
    this._listen(el, 'touchend', touchHandler('end'));
    this._listen(el, 'touchcancel', touchHandler('end'));
    if (typeof window !== 'undefined') {
      this._listen(window, 'blur', function () { self.releaseAll(); });
      this._listen(window, 'gamepadconnected', function () { self.pollGamepads(); });
      this._listen(window, 'gamepaddisconnected', function () { self.pollGamepads(); });
    }
    if (typeof document !== 'undefined') {
      this._listen(document, 'visibilitychange', function () {
        if (document.hidden) self.releaseAll();
      });
    }
    return true;
  };
  InputManager.prototype.detach = function () {
    this._listeners.forEach(function (l) {
      if (l.target.removeEventListener) l.target.removeEventListener(l.type, l.fn, l.opts);
    });
    this._listeners = [];
    this._attachedEl = null;
  };
  // 等待下一次任意輸入（重新綁定介面用）：回傳 Promise<bindingString>，
  // 無 DOM 時回傳已拒絕的 Promise 讓呼叫端自行處理。
  InputManager.prototype.captureNextBinding = function (timeoutMs) {
    var self = this;
    if (typeof document === 'undefined' || typeof Promise === 'undefined') {
      return Promise.reject(new Error('此環境無法擷取輸入'));
    }
    return new Promise(function (resolve, reject) {
      var done = false;
      var timer = timeoutMs > 0 ? setTimeout(function () { finish(null); }, timeoutMs) : null;
      function finish(v) {
        if (done) return;
        done = true;
        if (timer) clearTimeout(timer);
        document.removeEventListener('keydown', onKey, true);
        document.removeEventListener('mousedown', onMouse, true);
        if (v) resolve(v); else reject(new Error('擷取逾時或取消'));
      }
      function onKey(e) {
        e.preventDefault(); e.stopPropagation();
        if (e.code === 'Escape') finish(null);
        else finish(e.code);
      }
      function onMouse(e) { e.preventDefault(); finish('Mouse' + e.button); }
      document.addEventListener('keydown', onKey, true);
      document.addEventListener('mousedown', onMouse, true);
      self._cancelCapture = function () { finish(null); };
    });
  };

  // ----- 錄製 / 重播 -----
  InputManager.prototype.startRecording = function (t) {
    this._recording = {
      version: 1, startT: isNum(t) ? t : nowMs(),
      bindings: this.serializeBindings(), events: []
    };
    return this._recording;
  };
  InputManager.prototype.stopRecording = function () {
    var rec = this._recording;
    this._recording = null;
    if (!rec) return null;
    rec.durationMs = rec.events.length ? rec.events[rec.events.length - 1].t : 0;
    delete rec.startT;
    return rec;
  };
  InputManager.prototype.isRecording = function () { return !!this._recording; };
  function serializeRecording(rec) { return JSON.stringify(rec); }
  function deserializeRecording(json) {
    var rec = typeof json === 'string' ? JSON.parse(json) : json;
    if (!rec || !Array.isArray(rec.events)) throw new Error('錄製資料格式錯誤');
    return rec;
  }
  // 把單一錄製事件套用到 manager（重播與測試共用）
  function applyRecordedEvent(manager, ev, baseT) {
    var t = (baseT || 0) + (ev.t || 0);
    switch (ev.type) {
      case 'keyDown': manager.keyDown(ev.code, t); break;
      case 'keyUp': manager.keyUp(ev.code, t); break;
      case 'mouseMove': manager.mouseMove(ev.x, ev.y, t); break;
      case 'mouseDown': manager.mouseDown(ev.button, ev.x, ev.y, t); break;
      case 'mouseUp': manager.mouseUp(ev.button, ev.x, ev.y, t); break;
      case 'mouseWheel': manager.mouseWheel(ev.dx, ev.dy, t); break;
      case 'touchStart': manager.touchStart(ev.id, ev.x, ev.y, t); break;
      case 'touchMove': manager.touchMove(ev.id, ev.x, ev.y, t); break;
      case 'touchEnd': manager.touchEnd(ev.id, ev.x, ev.y, t); break;
      case 'touchButton': manager.setTouchButton(ev.id, ev.down, t); break;
      case 'gamepads': manager.injectGamepads(ev.pads, t); break;
    }
  }
  // 確定性重播：以固定步長逐幀推進，onFrame(manager, frame, t) 供遊戲邏輯/斷言。
  // 回傳 {frames, durationMs}。不使用計時器，純同步跑完（測試友善）。
  function replayRecording(manager, recording, opts) {
    opts = opts || {};
    var rec = deserializeRecording(recording);
    var stepMs = opts.stepMs || 1000 / 60;
    var baseT = opts.baseT || 0;
    if (opts.restoreBindings && rec.bindings) manager.deserializeBindings(rec.bindings);
    var events = rec.events.slice().sort(function (a, b) { return a.t - b.t; });
    var duration = isNum(rec.durationMs) ? rec.durationMs
      : (events.length ? events[events.length - 1].t : 0);
    var idx = 0, frame = 0;
    for (var t = 0; t <= duration + stepMs; t += stepMs) {
      while (idx < events.length && events[idx].t <= t) {
        applyRecordedEvent(manager, events[idx], baseT);
        idx++;
      }
      manager.update(baseT + t);
      if (opts.onFrame) opts.onFrame(manager, frame, baseT + t);
      frame++;
      if (frame > 1000000) break; // 安全上限
    }
    return { frames: frame, durationMs: duration };
  }
  // 即時重播（瀏覽器）：以 rAF/計時器依原速或倍速播放，回傳取消函數。
  function playRecordingLive(manager, recording, opts) {
    opts = opts || {};
    var rec = deserializeRecording(recording);
    var speed = opts.speed || 1;
    var events = rec.events.slice().sort(function (a, b) { return a.t - b.t; });
    var start = nowMs();
    var idx = 0, cancelled = false;
    var raf = typeof requestAnimationFrame !== 'undefined'
      ? requestAnimationFrame : function (fn) { return setTimeout(fn, 16); };
    function tick() {
      if (cancelled) return;
      var elapsed = (nowMs() - start) * speed;
      while (idx < events.length && events[idx].t <= elapsed) {
        applyRecordedEvent(manager, events[idx], start);
        idx++;
      }
      manager.update(nowMs());
      if (opts.onFrame) opts.onFrame(manager, elapsed);
      if (idx < events.length) raf(tick);
      else if (opts.onDone) opts.onDone();
    }
    raf(tick);
    return function cancel() { cancelled = true; };
  }

  // ---------- 輸入情境堆疊 ----------
  // 遊戲 / 選單 / 對話 / 暫停等情境各有啟用動作集；堆疊頂端決定哪些動作生效，
  // 例如開啟選單時攻擊鍵失效但確認/取消有效。與 InputManager 搭配：
  // manager.isActionInContext(name) 或直接用 context.filter(manager)。
  function InputContextStack() {
    this.stack = [];
  }
  InputContextStack.prototype.push = function (name, allowedActions) {
    this.stack.push({
      name: name,
      allowed: allowedActions ? allowedActions.slice() : null // null = 全部允許
    });
    return this;
  };
  InputContextStack.prototype.pop = function () {
    return this.stack.pop() || null;
  };
  InputContextStack.prototype.replace = function (name, allowedActions) {
    this.stack.pop();
    return this.push(name, allowedActions);
  };
  InputContextStack.prototype.current = function () {
    return this.stack.length ? this.stack[this.stack.length - 1].name : null;
  };
  InputContextStack.prototype.depth = function () { return this.stack.length; };
  InputContextStack.prototype.allows = function (action) {
    if (!this.stack.length) return true;
    var top = this.stack[this.stack.length - 1];
    return !top.allowed || top.allowed.indexOf(action) >= 0;
  };
  InputContextStack.prototype.clear = function () { this.stack.length = 0; };
  var CONTEXT_PRESETS = {
    gameplay: null,
    menu: ['up', 'down', 'left', 'right', 'confirm', 'cancel', 'menu', 'pageUp', 'pageDown'],
    dialogue: ['confirm', 'cancel', 'up', 'down'],
    paused: ['pause', 'menu', 'confirm', 'cancel', 'up', 'down'],
    cutscene: ['confirm', 'cancel', 'pause']
  };
  InputManager.prototype.pushContext = function (name) {
    if (!this.contexts) this.contexts = new InputContextStack();
    this.contexts.push(name, CONTEXT_PRESETS[name] === undefined ? null : CONTEXT_PRESETS[name]);
    return this;
  };
  InputManager.prototype.popContext = function () {
    if (this.contexts) this.contexts.pop();
    return this;
  };
  InputManager.prototype.isActionInContext = function (name) {
    if (this.contexts && !this.contexts.allows(name)) return false;
    return this.isActionDown(name);
  };
  InputManager.prototype.isActionPressedInContext = function (name) {
    if (this.contexts && !this.contexts.allows(name)) return false;
    return this.isActionPressed(name);
  };

  // ---------- 平滑軸（類比手感） ----------
  // 鍵盤數位輸入直接跳到 ±1 很生硬；平滑軸以加速度逼近目標，
  // 放開時以較快速度回正，模擬搖桿推程。update(dtSec) 每幀呼叫。
  function SmoothedAxis(opts) {
    opts = opts || {};
    this.value = 0;
    this.target = 0;
    this.accel = opts.accel || 8;       // 每秒趨近速率（按下）
    this.decel = opts.decel || 14;      // 每秒回正速率（放開/反向）
    this.snap = opts.snap !== false;    // 反向輸入直接吸附（格鬥/平台手感）
  }
  SmoothedAxis.prototype.setTarget = function (v) {
    this.target = clamp(isNum(v) ? v : 0, -1, 1);
    return this;
  };
  SmoothedAxis.prototype.update = function (dtSec) {
    var dt = clamp(isNum(dtSec) ? dtSec : 1 / 60, 0, 0.1);
    if (this.snap && this.target !== 0 && this.value !== 0 &&
        Math.sign(this.target) !== Math.sign(this.value)) {
      this.value = 0;
    }
    var rate = (this.target === 0 ||
      Math.abs(this.target) < Math.abs(this.value)) ? this.decel : this.accel;
    var diff = this.target - this.value;
    var step = rate * dt;
    if (Math.abs(diff) <= step) this.value = this.target;
    else this.value += Math.sign(diff) * step;
    if (Math.abs(this.value) < 0.001 && this.target === 0) this.value = 0;
    return this.value;
  };
  SmoothedAxis.prototype.reset = function () { this.value = 0; this.target = 0; };
  // 二維平滑移動向量（x/y 各一軸，輸出正規化）
  function SmoothedVector(opts) {
    this.xAxis = new SmoothedAxis(opts);
    this.yAxis = new SmoothedAxis(opts);
  }
  SmoothedVector.prototype.setTarget = function (x, y) {
    this.xAxis.setTarget(x); this.yAxis.setTarget(y);
    return this;
  };
  SmoothedVector.prototype.update = function (dtSec) {
    var x = this.xAxis.update(dtSec);
    var y = this.yAxis.update(dtSec);
    var len = Math.hypot(x, y);
    if (len > 1) { x /= len; y /= len; len = 1; }
    return { x: x, y: y, magnitude: len };
  };
  SmoothedVector.prototype.reset = function () {
    this.xAxis.reset(); this.yAxis.reset();
  };

  // ---------- 按住時間與連發（選單長按捲動） ----------
  // 追蹤每個動作按下時刻：heldMs 查詢、repeat 判斷（首次延遲後等間隔觸發）。
  InputManager.prototype._trackHold = function (name, t) {
    if (!this._holdStart) this._holdStart = {};
    if (!this._lastRepeat) this._lastRepeat = {};
    if (this._actionPressed[name]) {
      this._holdStart[name] = t;
      this._lastRepeat[name] = t;
    }
    if (this._actionReleased[name]) {
      delete this._holdStart[name];
      delete this._lastRepeat[name];
    }
  };
  InputManager.prototype.heldMs = function (name, t) {
    if (!this._holdStart || this._holdStart[name] === undefined) return 0;
    return Math.max(0, (isNum(t) ? t : this.timeMs) - this._holdStart[name]);
  };
  // 剛按下回 true；按住超過 delayMs 後每 intervalMs 回 true 一次（需每幀呼叫）
  InputManager.prototype.isActionRepeat = function (name, delayMs, intervalMs, t) {
    t = isNum(t) ? t : this.timeMs;
    delayMs = isNum(delayMs) ? delayMs : 400;
    intervalMs = isNum(intervalMs) ? intervalMs : 90;
    if (this.isActionPressed(name)) return true;
    if (!this.isActionDown(name)) return false;
    if (this.heldMs(name, t) < delayMs) return false;
    if (!this._lastRepeat) this._lastRepeat = {};
    var last = this._lastRepeat[name];
    if (last === undefined || t - last >= intervalMs) {
      this._lastRepeat[name] = t;
      return true;
    }
    return false;
  };

  // ---------- 雙擊偵測（雙擊方向衝刺） ----------
  function DoubleTapDetector(windowMs) {
    this.windowMs = windowMs || 280;
    this.lastPress = {}; // action -> t
  }
  DoubleTapDetector.prototype.feed = function (action, t) {
    t = isNum(t) ? t : nowMs();
    var last = this.lastPress[action];
    this.lastPress[action] = t;
    if (last !== undefined && t - last <= this.windowMs && t - last > 0) {
      delete this.lastPress[action]; // 避免三連擊連續觸發
      return true;
    }
    return false;
  };
  DoubleTapDetector.prototype.reset = function () { this.lastPress = {}; };

  // ---------- 同時按壓（Chord）偵測 ----------
  // 例：同時按攻擊+閃避=特殊技。define(name, [actions], windowMs)，
  // check(manager,t) 在全部按下的瞬間（容忍窗口內先後）回傳觸發清單。
  function ChordDetector() {
    this.chords = {};
    this._fired = {};
  }
  ChordDetector.prototype.define = function (name, actions, windowMs) {
    this.chords[name] = { actions: actions.slice(), windowMs: windowMs || 80 };
    return this;
  };
  ChordDetector.prototype.remove = function (name) { delete this.chords[name]; };
  ChordDetector.prototype.check = function (manager, t) {
    t = isNum(t) ? t : manager.timeMs;
    var out = [];
    for (var name in this.chords) {
      var c = this.chords[name];
      var allDown = c.actions.every(function (a) { return manager.isActionDown(a); });
      if (!allDown) { this._fired[name] = false; continue; }
      if (this._fired[name]) continue;
      // 最後按下的動作必須在窗口內，且其餘動作都還按著
      var anyRecent = c.actions.some(function (a) {
        return manager.isActionPressed(a) ||
          manager.peekBuffered(a, c.windowMs, t) !== null;
      });
      if (anyRecent) {
        this._fired[name] = true;
        out.push(name);
      }
    }
    return out;
  };

  // ---------- 秘技序列（Konami 式） ----------
  function CheatCodeDetector() {
    this.codes = {};
    this.history = [];
    this.maxLen = 0;
  }
  CheatCodeDetector.prototype.define = function (name, sequence) {
    this.codes[name] = sequence.slice();
    this.maxLen = Math.max(this.maxLen, sequence.length);
    return this;
  };
  CheatCodeDetector.prototype.feed = function (token) {
    this.history.push(token);
    if (this.history.length > this.maxLen) {
      this.history.splice(0, this.history.length - this.maxLen);
    }
    var out = [];
    for (var name in this.codes) {
      var seq = this.codes[name];
      if (seq.length > this.history.length) continue;
      var tail = this.history.slice(this.history.length - seq.length);
      var ok = true;
      for (var i = 0; i < seq.length; i++) {
        if (tail[i] !== seq[i]) { ok = false; break; }
      }
      if (ok) out.push(name);
    }
    return out;
  };
  var KONAMI_CODE = ['up', 'up', 'down', 'down', 'left', 'right',
    'left', 'right', 'skill1', 'attack'];

  // ---------- 指標速度追蹤（投擲/滑動慣性） ----------
  function PointerVelocityTracker(sampleWindowMs) {
    this.windowMs = sampleWindowMs || 100;
    this.samples = []; // {x,y,t}
  }
  PointerVelocityTracker.prototype.push = function (x, y, t) {
    t = isNum(t) ? t : nowMs();
    this.samples.push({ x: x, y: y, t: t });
    var cutoff = t - this.windowMs;
    while (this.samples.length > 2 && this.samples[0].t < cutoff) this.samples.shift();
  };
  PointerVelocityTracker.prototype.velocity = function () {
    if (this.samples.length < 2) return { vx: 0, vy: 0, speed: 0 };
    var first = this.samples[0];
    var last = this.samples[this.samples.length - 1];
    var dt = (last.t - first.t) / 1000;
    if (dt <= 0) return { vx: 0, vy: 0, speed: 0 };
    var vx = (last.x - first.x) / dt;
    var vy = (last.y - first.y) / dt;
    return { vx: vx, vy: vy, speed: Math.hypot(vx, vy) };
  };
  PointerVelocityTracker.prototype.reset = function () { this.samples.length = 0; };

  // ---------- 綁定設定檔（多組存檔） ----------
  // 讓玩家保存多組鍵位（例如「鍵盤流」「手把流」），經 KOS.storage 持久化。
  function BindingProfiles(storageKey) {
    this.storageKey = storageKey || 'engine-input-profiles';
    this.profiles = {}; // name -> serializeBindings() 結果
    this.active = null;
  }
  BindingProfiles.prototype.save = function (name, manager) {
    this.profiles[name] = manager.serializeBindings();
    this.active = name;
    this.persist();
    return this;
  };
  BindingProfiles.prototype.apply = function (name, manager) {
    if (!this.profiles[name]) return false;
    this.active = name;
    return manager.deserializeBindings(this.profiles[name]);
  };
  BindingProfiles.prototype.remove = function (name) {
    delete this.profiles[name];
    if (this.active === name) this.active = null;
    this.persist();
  };
  BindingProfiles.prototype.names = function () { return Object.keys(this.profiles); };
  BindingProfiles.prototype.persist = function () {
    if (KOS.storage && KOS.storage.set) {
      try {
        KOS.storage.set(this.storageKey,
          { profiles: this.profiles, active: this.active });
        return true;
      } catch (e) { return false; }
    }
    return false;
  };
  BindingProfiles.prototype.load = function () {
    if (KOS.storage && KOS.storage.get) {
      try {
        var data = KOS.storage.get(this.storageKey, null);
        if (data && data.profiles) {
          this.profiles = data.profiles;
          this.active = data.active || null;
          return true;
        }
      } catch (e) { /* 損壞則用空設定 */ }
    }
    return false;
  };

  // ---------- 手把震動（守衛）與綁定表 ----------
  // 震動強度包絡：依事件類型給弱/強馬達強度與時長，瀏覽器不支援時靜默略過。
  var RUMBLE_PRESETS = {
    hit: { weak: 0.4, strong: 0.7, durationMs: 120 },
    hurt: { weak: 0.8, strong: 1.0, durationMs: 250 },
    explosion: { weak: 1.0, strong: 1.0, durationMs: 500 },
    confirm: { weak: 0.25, strong: 0.0, durationMs: 60 },
    pickup: { weak: 0.35, strong: 0.15, durationMs: 90 },
    rumble: { weak: 0.5, strong: 0.5, durationMs: 400 }
  };
  function rumble(padIndex, preset, scale) {
    var p = typeof preset === 'string' ? RUMBLE_PRESETS[preset] : preset;
    if (!p) return false;
    if (typeof navigator === 'undefined' || !navigator.getGamepads) return false;
    var pads;
    try { pads = navigator.getGamepads(); } catch (e) { return false; }
    var pad = pads && pads[padIndex || 0];
    if (!pad || !pad.vibrationActuator || !pad.vibrationActuator.playEffect) return false;
    var s = clamp(isNum(scale) ? scale : 1, 0, 1);
    try {
      pad.vibrationActuator.playEffect('dual-rumble', {
        duration: p.durationMs,
        weakMagnitude: clamp(p.weak * s, 0, 1),
        strongMagnitude: clamp(p.strong * s, 0, 1)
      });
      return true;
    } catch (e) { return false; }
  }
  // 綁定表列（設定介面直接渲染）：[{action,label,bindings:[顯示字串]}]
  InputManager.prototype.describeBindings = function () {
    var self = this;
    return this.actionNames().map(function (name) {
      return {
        action: name,
        label: self.actionLabel(name),
        bindings: self.getBindings(name).map(bindingLabel),
        bindingStrings: self.getBindings(name).map(bindingToString)
      };
    });
  };

  // ---------- 匯出 ----------
  E.input = {
    InputManager: InputManager,
    InputBuffer: InputBuffer,
    ComboDetector: ComboDetector,
    GestureTracker: GestureTracker,
    VirtualJoystick: VirtualJoystick,
    InputContextStack: InputContextStack,
    CONTEXT_PRESETS: CONTEXT_PRESETS,
    SmoothedAxis: SmoothedAxis,
    SmoothedVector: SmoothedVector,
    DoubleTapDetector: DoubleTapDetector,
    ChordDetector: ChordDetector,
    CheatCodeDetector: CheatCodeDetector,
    KONAMI_CODE: KONAMI_CODE,
    PointerVelocityTracker: PointerVelocityTracker,
    BindingProfiles: BindingProfiles,
    rumble: rumble,
    RUMBLE_PRESETS: RUMBLE_PRESETS,
    analyzePointerStream: analyzePointerStream,
    streamStats: streamStats,
    swipeDirection: swipeDirection,
    pinchTransform: pinchTransform,
    joystickVector: joystickVector,
    virtualButtonLayout: virtualButtonLayout,
    parseMotionNotation: parseMotionNotation,
    directionToken: directionToken,
    normalizeBinding: normalizeBinding,
    bindingToString: bindingToString,
    bindingLabel: bindingLabel,
    keyLabel: keyLabel,
    applyDeadzone: applyDeadzone,
    applyRadialDeadzone: applyRadialDeadzone,
    applyResponseCurve: applyResponseCurve,
    serializeRecording: serializeRecording,
    deserializeRecording: deserializeRecording,
    applyRecordedEvent: applyRecordedEvent,
    replayRecording: replayRecording,
    playRecordingLive: playRecordingLive,
    PRESETS: PRESETS,
    ACTION_LABELS: ACTION_LABELS,
    KEY_LABELS: KEY_LABELS,
    GAMEPAD_BUTTONS: GAMEPAD_BUTTONS,
    GAMEPAD_AXES: GAMEPAD_AXES,
    GESTURE_DEFAULTS: GESTURE_DEFAULTS,
    SWIPE_LABELS: SWIPE_LABELS,
    create: function (opts) { return new InputManager(opts); }
  };
  E.InputManager = InputManager;
})();
