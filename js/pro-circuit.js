/* WhiskyBoss Everything — pro-circuit.js
 * 電路模擬核心（純邏輯，無 DOM 相依，可在 Node vm 中執行）。
 *
 * 模型說明（示意教學模型，非 SPICE 等級）：
 * - 直流與暫態皆以 MNA（Modified Nodal Analysis）組裝線性方程組求解。
 * - 二極體 / LED / Zener / BJT / MOSFET 為非線性元件，以 Newton 疊代 +
 *   電壓步進限制（damping）求解；BJT 為 Ebers-Moll-lite（僅主動區公式
 *   加上簡化飽和因子），MOSFET 為平方律-lite，皆屬示意模型。
 * - OpAmp-lite 為理想 VCVS（電壓控制電壓源），輸出超過電源軌時改以
 *   飽和電壓源重解；邏輯閘 / 555 / 正反器輸出為 Thevenin 等效
 *   （目標電壓串聯約 10 ohm），輸入為高阻抗；暫態中數位狀態以
 *   一個時間步的延遲傳播（propagation delay 示意）。
 * - 電容 / 電感暫態使用 Backward Euler 伴隨模型（companion model）。
 * - timer555 為行為模型：trig < Vcc/3 時輸出高、dis 截止；
 *   thr > 2Vcc/3 時輸出低、dis 以約 10 ohm 對地導通；rst 低電位強制低輸出。
 * - 電流慣例：componentResults.current 為「由第一支腳流入元件」的電流，
 *   power = voltage * current 為元件吸收功率（電源供電時為負值）。
 */
(function () {
  'use strict';
  var KOS = globalThis.KOS || (globalThis.KOS = {});
  KOS.pro = KOS.pro || {};

  /* ============================================================
   * 1. 基礎工具
   * ============================================================ */

  var VT = 0.02585; /* 室溫熱電壓 kT/q，單位 V */
  var GMIN = 1e-13; /* 每個節點對地的微小電導，避免浮接節點造成奇異矩陣 */
  var EPS = 1e-12;

  function isNum(v) { return typeof v === 'number' && isFinite(v); }
  function num(v, fallback) { return isNum(v) ? v : fallback; }
  function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }
  function sign(v) { return v > 0 ? 1 : (v < 0 ? -1 : 0); }
  function deepClone(obj) {
    if (obj === null || obj === undefined) return obj;
    return JSON.parse(JSON.stringify(obj));
  }
  function has(obj, key) {
    return Object.prototype.hasOwnProperty.call(obj, key);
  }
  function keysOf(obj) {
    var out = [];
    for (var k in obj) if (has(obj, k)) out.push(k);
    return out;
  }
  function padLeft(s, width, ch) {
    s = String(s);
    while (s.length < width) s = (ch || ' ') + s;
    return s;
  }

  /* SI 前綴格式化：4700 ohm -> "4.7 kΩ"（單位由呼叫端提供） */
  var SI_PREFIXES = [
    { exp: 12, sym: 'T' }, { exp: 9, sym: 'G' }, { exp: 6, sym: 'M' },
    { exp: 3, sym: 'k' }, { exp: 0, sym: '' }, { exp: -3, sym: 'm' },
    { exp: -6, sym: 'µ' }, { exp: -9, sym: 'n' }, { exp: -12, sym: 'p' }
  ];

  function formatSI(value, unit, digits) {
    if (!isNum(value)) return '—';
    if (value === 0) return '0 ' + (unit || '');
    digits = digits === undefined ? 3 : digits;
    var abs = Math.abs(value);
    var chosen = SI_PREFIXES[SI_PREFIXES.length - 1];
    for (var i = 0; i < SI_PREFIXES.length; i++) {
      if (abs >= Math.pow(10, SI_PREFIXES[i].exp)) {
        chosen = SI_PREFIXES[i];
        break;
      }
    }
    var scaled = value / Math.pow(10, chosen.exp);
    var text = scaled.toPrecision(digits);
    if (text.indexOf('.') >= 0 && text.indexOf('e') < 0) {
      text = text.replace(/0+$/, '').replace(/\.$/, '');
    }
    return text + ' ' + chosen.sym + (unit || '');
  }

  function formatVoltage(v) { return formatSI(v, 'V'); }
  function formatCurrent(i) { return formatSI(i, 'A'); }
  function formatResistance(r) { return formatSI(r, 'Ω'); }
  function formatPower(p) { return formatSI(p, 'W'); }
  function formatCapacitance(c) { return formatSI(c, 'F'); }
  function formatInductance(l) { return formatSI(l, 'H'); }
  function formatFrequency(f) { return formatSI(f, 'Hz'); }

  /* 解析 "4.7k"、"10u"、"2M2"、"100nF"、"1e3" 等工程記法 */
  var SI_MULTIPLIERS = {
    't': 1e12, 'g': 1e9, 'meg': 1e6, 'm': 1e6, 'k': 1e3,
    '': 1, 'mil': 1e-3, 'u': 1e-6, 'µ': 1e-6, 'n': 1e-9, 'p': 1e-12, 'f': 1e-15
  };

  function parseSI(text) {
    if (isNum(text)) return text;
    if (typeof text !== 'string') return NaN;
    var s = text.trim().replace(/\s+/g, '');
    if (!s) return NaN;
    /* SPICE 風格：4k7 表示 4.7k，2M2 表示 2.2M */
    var embedded = s.match(/^([+-]?\d+)([a-zA-Zµ])(\d+)$/);
    if (embedded) {
      var multE = SI_MULTIPLIERS[embedded[2].toLowerCase()];
      if (multE === undefined) return NaN;
      var whole = parseFloat(embedded[1] + '.' + embedded[3]);
      return whole * multE;
    }
    var m = s.match(/^([+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)([a-zA-ZµΩ]*)$/);
    if (!m) return NaN;
    var value = parseFloat(m[1]);
    var suffix = m[2].toLowerCase()
      .replace(/ohm|Ω|f$|h$|v$|a$|hz$/g, function (hit, offset, wholeStr) {
        /* 單位字尾只剝除尾端出現者，避免誤刪前綴字母 */
        return offset + hit.length === wholeStr.length ? '' : hit;
      });
    if (suffix === 'm') {
      /* 電子學慣例：M 為 mega；milli 寫成 mil。大小寫在 SPICE 中不分。 */
      suffix = 'meg';
    }
    var mult = SI_MULTIPLIERS[suffix];
    if (mult === undefined) return NaN;
    return value * mult;
  }

  /* 高斯消去法（部分主元），解 A x = b；奇異時回傳 null。
   * A、b 會被複製，不修改呼叫端資料。 */
  function gaussianSolve(Ain, bin) {
    var n = bin.length;
    if (n === 0) return [];
    var A = [];
    var b = bin.slice();
    var i, j, k;
    for (i = 0; i < n; i++) A.push(Ain[i].slice());
    for (k = 0; k < n; k++) {
      var pivot = k;
      var best = Math.abs(A[k][k]);
      for (i = k + 1; i < n; i++) {
        var cand = Math.abs(A[i][k]);
        if (cand > best) { best = cand; pivot = i; }
      }
      if (best < 1e-15) return null;
      if (pivot !== k) {
        var tmpRow = A[k]; A[k] = A[pivot]; A[pivot] = tmpRow;
        var tmpB = b[k]; b[k] = b[pivot]; b[pivot] = tmpB;
      }
      var diag = A[k][k];
      for (i = k + 1; i < n; i++) {
        var factor = A[i][k] / diag;
        if (factor === 0) continue;
        A[i][k] = 0;
        for (j = k + 1; j < n; j++) A[i][j] -= factor * A[k][j];
        b[i] -= factor * b[k];
      }
    }
    var x = new Array(n);
    for (i = n - 1; i >= 0; i--) {
      var sum = b[i];
      for (j = i + 1; j < n; j++) sum -= A[i][j] * x[j];
      x[i] = sum / A[i][i];
    }
    return x;
  }

  /* 優先使用共用模組的 solveLinear（若存在），否則用自備高斯消去。 */
  function solveLinear(A, b) {
    var shared = KOS.pro && KOS.pro.shared;
    if (shared && typeof shared.solveLinear === 'function') {
      try {
        var result = shared.solveLinear(deepClone(A), b.slice());
        if (result && result.length === b.length) {
          var ok = true;
          for (var i = 0; i < result.length; i++) {
            if (!isNum(result[i])) { ok = false; break; }
          }
          if (ok) return result.slice();
        }
      } catch (err) {
        /* 共用求解器失敗時退回自備實作 */
      }
    }
    return gaussianSolve(A, b);
  }

  /* 複數運算（AC 分析用） */
  function cx(re, im) { return { re: re || 0, im: im || 0 }; }
  function cxAdd(a, b) { return cx(a.re + b.re, a.im + b.im); }
  function cxSub(a, b) { return cx(a.re - b.re, a.im - b.im); }
  function cxMul(a, b) {
    return cx(a.re * b.re - a.im * b.im, a.re * b.im + a.im * b.re);
  }
  function cxDiv(a, b) {
    var d = b.re * b.re + b.im * b.im;
    if (d === 0) return cx(0, 0);
    return cx((a.re * b.re + a.im * b.im) / d,
              (a.im * b.re - a.re * b.im) / d);
  }
  function cxAbs(a) { return Math.sqrt(a.re * a.re + a.im * a.im); }
  function cxPhaseDeg(a) { return Math.atan2(a.im, a.re) * 180 / Math.PI; }
  function cxFromPolar(mag, deg) {
    var rad = deg * Math.PI / 180;
    return cx(mag * Math.cos(rad), mag * Math.sin(rad));
  }

  function gaussianSolveComplex(Ain, bin) {
    var n = bin.length;
    if (n === 0) return [];
    var A = [], b = [], i, j, k;
    for (i = 0; i < n; i++) {
      A.push(Ain[i].map(function (v) { return cx(v.re, v.im); }));
      b.push(cx(bin[i].re, bin[i].im));
    }
    for (k = 0; k < n; k++) {
      var pivot = k, best = cxAbs(A[k][k]);
      for (i = k + 1; i < n; i++) {
        var cand = cxAbs(A[i][k]);
        if (cand > best) { best = cand; pivot = i; }
      }
      if (best < 1e-14) return null;
      if (pivot !== k) {
        var tr = A[k]; A[k] = A[pivot]; A[pivot] = tr;
        var tb = b[k]; b[k] = b[pivot]; b[pivot] = tb;
      }
      for (i = k + 1; i < n; i++) {
        var factor = cxDiv(A[i][k], A[k][k]);
        if (factor.re === 0 && factor.im === 0) continue;
        A[i][k] = cx(0, 0);
        for (j = k + 1; j < n; j++) {
          A[i][j] = cxSub(A[i][j], cxMul(factor, A[k][j]));
        }
        b[i] = cxSub(b[i], cxMul(factor, b[k]));
      }
    }
    var x = new Array(n);
    for (i = n - 1; i >= 0; i--) {
      var sum = b[i];
      for (j = i + 1; j < n; j++) sum = cxSub(sum, cxMul(A[i][j], x[j]));
      x[i] = cxDiv(sum, A[i][i]);
    }
    return x;
  }

  /* Union-Find（網路節點合併用） */
  function UnionFind() { this.parent = {}; }
  UnionFind.prototype.find = function (key) {
    var p = this.parent;
    if (!(key in p)) { p[key] = key; return key; }
    var root = key;
    while (p[root] !== root) root = p[root];
    while (p[key] !== root) { var next = p[key]; p[key] = root; key = next; }
    return root;
  };
  UnionFind.prototype.union = function (a, b) {
    var ra = this.find(a), rb = this.find(b);
    if (ra !== rb) this.parent[rb] = ra;
  };

  /* ============================================================
   * 2. 元件目錄（供 UI 面板使用）
   * ============================================================ */

  var COMPONENT_TYPES = {
    resistor: {
      type: 'resistor', name: '電阻', pins: ['a', 'b'],
      defaultValue: 1000, unit: 'Ω', category: '被動元件',
      description: '歐姆定律 V = I·R，params.rating 為額定功率（W）。',
      defaultParams: { rating: 0.25 }
    },
    capacitor: {
      type: 'capacitor', name: '電容', pins: ['a', 'b'],
      defaultValue: 1e-6, unit: 'F', category: '被動元件',
      description: '直流穩態視為開路；暫態以 Backward Euler 伴隨模型模擬，params.initialVoltage 為初始電壓。',
      defaultParams: { initialVoltage: 0, rating: 25 }
    },
    inductor: {
      type: 'inductor', name: '電感', pins: ['a', 'b'],
      defaultValue: 1e-3, unit: 'H', category: '被動元件',
      description: '直流穩態視為短路（串聯微小電阻）；暫態以伴隨模型模擬，params.initialCurrent 為初始電流。',
      defaultParams: { initialCurrent: 0, seriesResistance: 0.1 }
    },
    voltageSource: {
      type: 'voltageSource', name: '電壓源', pins: ['plus', 'minus'],
      defaultValue: 5, unit: 'V', category: '電源',
      description: 'params.waveform 可為 dc/sine/square/triangle/pulse/sawtooth，amplitude/frequency/offset/duty/phase 控制波形。',
      defaultParams: { waveform: 'dc', amplitude: 5, frequency: 50, offset: 0, duty: 0.5, phase: 0 }
    },
    currentSource: {
      type: 'currentSource', name: '電流源', pins: ['plus', 'minus'],
      defaultValue: 0.01, unit: 'A', category: '電源',
      description: '理想電流源，電流由 plus 腳流向 minus 腳（經元件內部），波形參數同電壓源。',
      defaultParams: { waveform: 'dc', amplitude: 0.01, frequency: 50, offset: 0, duty: 0.5, phase: 0 }
    },
    ground: {
      type: 'ground', name: '接地', pins: ['gnd'],
      defaultValue: 0, unit: '', category: '電源',
      description: '所有接地腳屬於同一個 0V 參考節點（net 0）。',
      defaultParams: {}
    },
    diode: {
      type: 'diode', name: '二極體', pins: ['anode', 'cathode'],
      defaultValue: 0.7, unit: 'V', category: '半導體',
      description: 'Shockley 方程 I = Is·(exp(V/(n·Vt)) − 1)，params.Is / params.n 可調；Newton 疊代求解。',
      defaultParams: { Is: 1e-14, n: 1, maxCurrent: 1 }
    },
    led: {
      type: 'led', name: 'LED 發光二極體', pins: ['anode', 'cathode'],
      defaultValue: 2.0, unit: 'V', category: '半導體',
      description: '以 params.vf / params.if 推導 Is 的二極體模型；結果含 brightness（0~1 示意亮度）。',
      defaultParams: { vf: 2.0, if: 0.01, n: 1.8, maxCurrent: 0.02, color: '紅' }
    },
    'zener-lite': {
      type: 'zener-lite', name: 'Zener 二極體（簡化）', pins: ['anode', 'cathode'],
      defaultValue: 5.1, unit: 'V', category: '半導體',
      description: '順向同一般二極體；逆向超過 params.vz 後以 params.rz 動態電阻崩潰導通（示意）。',
      defaultParams: { vz: 5.1, rz: 10, Is: 1e-14, n: 1, maxCurrent: 0.1 }
    },
    bjtNPN: {
      type: 'bjtNPN', name: 'NPN 電晶體', pins: ['c', 'b', 'e'],
      defaultValue: 100, unit: 'β', category: '半導體',
      description: 'Ebers-Moll-lite：Ic = Is·exp(Vbe/Vt)（含 Early 效應與簡化飽和因子），Ib = Ic/β，示意模型。',
      defaultParams: { beta: 100, Is: 1e-14, va: 100, maxCurrent: 0.5 }
    },
    'mosfetN-lite': {
      type: 'mosfetN-lite', name: 'N 通道 MOSFET（簡化）', pins: ['d', 'g', 's'],
      defaultValue: 1.0, unit: 'V', category: '半導體',
      description: '平方律-lite：飽和區 Id = ½·k·(Vgs−Vth)²，線性區含 Vds 項，示意模型。',
      defaultParams: { vth: 1.0, k: 0.2, lambda: 0.01, maxCurrent: 2 }
    },
    switch: {
      type: 'switch', name: '開關', pins: ['a', 'b'],
      defaultValue: 1, unit: '', category: '控制',
      description: 'params.closed 為 true 時約 0.01Ω 導通，否則近乎開路。',
      defaultParams: { closed: true }
    },
    pushButton: {
      type: 'pushButton', name: '按鈕', pins: ['a', 'b'],
      defaultValue: 0, unit: '', category: '控制',
      description: 'params.pressed 為 true 時導通（約 0.01Ω），放開即斷路。',
      defaultParams: { pressed: false }
    },
    potentiometer: {
      type: 'potentiometer', name: '可變電阻', pins: ['a', 'wiper', 'b'],
      defaultValue: 10000, unit: 'Ω', category: '被動元件',
      description: '總阻值為 value，params.position（0~1）決定滑臂位置，拆成兩段電阻模擬。',
      defaultParams: { position: 0.5, rating: 0.5 }
    },
    'opamp-lite': {
      type: 'opamp-lite', name: '運算放大器（理想）', pins: ['out', 'inPlus', 'inMinus'],
      defaultValue: 1000000, unit: 'A/V', category: '類比 IC',
      description: '理想 VCVS：Vout = gain·(V+ − V−)，params.vcc/vee 為輸出飽和軌；輸入高阻抗，示意模型。',
      defaultParams: { gain: 1000000, vcc: 15, vee: -15, offset: 0 }
    },
    andGate: {
      type: 'andGate', name: 'AND 及閘', pins: ['in1', 'in2', 'out'],
      defaultValue: 5, unit: 'V', category: '邏輯閘',
      description: '輸出 Thevenin 等效至 params.vcc 或 0V，門檻為 vcc/2（示意）。',
      defaultParams: { vcc: 5 }
    },
    orGate: {
      type: 'orGate', name: 'OR 或閘', pins: ['in1', 'in2', 'out'],
      defaultValue: 5, unit: 'V', category: '邏輯閘',
      description: '任一輸入為高電位時輸出高電位。',
      defaultParams: { vcc: 5 }
    },
    nandGate: {
      type: 'nandGate', name: 'NAND 反及閘', pins: ['in1', 'in2', 'out'],
      defaultValue: 5, unit: 'V', category: '邏輯閘',
      description: 'AND 輸出反相。',
      defaultParams: { vcc: 5 }
    },
    norGate: {
      type: 'norGate', name: 'NOR 反或閘', pins: ['in1', 'in2', 'out'],
      defaultValue: 5, unit: 'V', category: '邏輯閘',
      description: 'OR 輸出反相。',
      defaultParams: { vcc: 5 }
    },
    xorGate: {
      type: 'xorGate', name: 'XOR 互斥或閘', pins: ['in1', 'in2', 'out'],
      defaultValue: 5, unit: 'V', category: '邏輯閘',
      description: '兩輸入不同時輸出高電位。',
      defaultParams: { vcc: 5 }
    },
    xnorGate: {
      type: 'xnorGate', name: 'XNOR 互斥反或閘', pins: ['in1', 'in2', 'out'],
      defaultValue: 5, unit: 'V', category: '邏輯閘',
      description: '兩輸入相同時輸出高電位。',
      defaultParams: { vcc: 5 }
    },
    notGate: {
      type: 'notGate', name: 'NOT 反閘', pins: ['in', 'out'],
      defaultValue: 5, unit: 'V', category: '邏輯閘',
      description: '輸出為輸入的反相。',
      defaultParams: { vcc: 5 }
    },
    bufferGate: {
      type: 'bufferGate', name: 'Buffer 緩衝閘', pins: ['in', 'out'],
      defaultValue: 5, unit: 'V', category: '邏輯閘',
      description: '輸出跟隨輸入，用於訊號整形與驅動（示意）。',
      defaultParams: { vcc: 5 }
    },
    'dFlipFlop-lite': {
      type: 'dFlipFlop-lite', name: 'D 正反器（簡化）', pins: ['clk', 'd', 'q', 'qbar'],
      defaultValue: 5, unit: 'V', category: '數位 IC',
      description: 'clk 上升緣時 q 鎖存 d 的狀態；暫態分析中以邊緣偵測實作（示意）。',
      defaultParams: { vcc: 5, initialQ: 0 }
    },
    timer555: {
      type: 'timer555', name: '555 定時器', pins: ['vcc', 'gnd', 'trig', 'thr', 'out', 'dis', 'rst', 'ctl'],
      defaultValue: 5, unit: 'V', category: '數位 IC',
      description: '行為模型：trig < Vcc/3 觸發高輸出，thr > 2Vcc/3 轉低輸出並導通 dis 放電腳；rst 低電位強制重置（示意）。',
      defaultParams: { vcc: 5 }
    },
    lamp: {
      type: 'lamp', name: '燈泡', pins: ['a', 'b'],
      defaultValue: 60, unit: 'Ω', category: '負載',
      description: '以 params.resistance 或額定電壓/功率推導電阻；結果含 brightness（示意亮度）。',
      defaultParams: { resistance: 60, ratedVoltage: 12, ratedPower: 2.4 }
    },
    'motor-lite': {
      type: 'motor-lite', name: '直流馬達（簡化）', pins: ['a', 'b'],
      defaultValue: 10, unit: 'Ω', category: '負載',
      description: '串聯 R-L 模型；結果含 speed（與電流成正比的示意轉速）。',
      defaultParams: { resistance: 10, inductance: 0.01, ratedVoltage: 12 }
    },
    'speaker-lite': {
      type: 'speaker-lite', name: '喇叭（簡化）', pins: ['a', 'b'],
      defaultValue: 8, unit: 'Ω', category: '負載',
      description: '串聯 R-L 模型（典型 8Ω）；結果含 level（示意音量）。',
      defaultParams: { resistance: 8, inductance: 0.0005, ratedPower: 1 }
    },
    probe: {
      type: 'probe', name: '探棒', pins: ['in'],
      defaultValue: 0, unit: 'V', category: '量測',
      description: '高阻抗（約 10GΩ 示意）對地量測點，幾乎不影響電路。',
      defaultParams: {}
    }
  };

  var TYPE_ALIASES = {
    'zener': 'zener-lite', 'zenerDiode': 'zener-lite',
    'mosfet': 'mosfetN-lite', 'mosfetN': 'mosfetN-lite', 'nmos': 'mosfetN-lite',
    'opamp': 'opamp-lite', 'opAmp': 'opamp-lite',
    'dFlipFlop': 'dFlipFlop-lite', 'flipFlop': 'dFlipFlop-lite', 'dff': 'dFlipFlop-lite',
    'motor': 'motor-lite', 'speaker': 'speaker-lite',
    'and': 'andGate', 'or': 'orGate', 'nand': 'nandGate', 'nor': 'norGate',
    'xor': 'xorGate', 'xnor': 'xnorGate', 'not': 'notGate', 'buffer': 'bufferGate',
    'vsource': 'voltageSource', 'isource': 'currentSource',
    'r': 'resistor', 'c': 'capacitor', 'l': 'inductor', 'd': 'diode',
    'pot': 'potentiometer', 'button': 'pushButton', '555': 'timer555'
  };

  function normalizeType(type) {
    if (COMPONENT_TYPES[type]) return type;
    if (TYPE_ALIASES[type]) return TYPE_ALIASES[type];
    return null;
  }

  function isGateType(type) {
    return type === 'andGate' || type === 'orGate' || type === 'nandGate' ||
      type === 'norGate' || type === 'xorGate' || type === 'xnorGate' ||
      type === 'notGate' || type === 'bufferGate';
  }

  function gateFunction(type, inputs) {
    var a = inputs[0] ? 1 : 0;
    var b = inputs.length > 1 ? (inputs[1] ? 1 : 0) : 0;
    switch (type) {
      case 'andGate': return a & b;
      case 'orGate': return a | b;
      case 'nandGate': return (a & b) ? 0 : 1;
      case 'norGate': return (a | b) ? 0 : 1;
      case 'xorGate': return a ^ b;
      case 'xnorGate': return (a ^ b) ? 0 : 1;
      case 'notGate': return a ? 0 : 1;
      case 'bufferGate': return a;
      default: return 0;
    }
  }

  var CATEGORIES = ['被動元件', '電源', '半導體', '控制', '類比 IC', '邏輯閘', '數位 IC', '負載', '量測'];

  function catalogByCategory() {
    var out = {};
    CATEGORIES.forEach(function (cat) { out[cat] = []; });
    keysOf(COMPONENT_TYPES).forEach(function (type) {
      var entry = COMPONENT_TYPES[type];
      if (!out[entry.category]) out[entry.category] = [];
      out[entry.category].push(entry);
    });
    return out;
  }

  /* ============================================================
   * 3. 電路模型：建立 / 元件 CRUD / 接線 / 網路節點
   * ============================================================ */

  function createCircuit(name) {
    return {
      name: name || '未命名電路',
      components: [],
      wires: [],
      nextId: 1,
      state: {},
      createdAt: null
    };
  }

  function findComponent(circuit, id) {
    if (!circuit || !circuit.components) return null;
    for (var i = 0; i < circuit.components.length; i++) {
      if (circuit.components[i].id === id) return circuit.components[i];
    }
    return null;
  }

  function componentIndex(circuit, id) {
    for (var i = 0; i < circuit.components.length; i++) {
      if (circuit.components[i].id === id) return i;
    }
    return -1;
  }

  /* addComponent(circuit, type, x, y, opts)
   * opts: {value, params, rotation, label, id}；回傳元件物件。
   * 元件 id 形如 "R1"、"C2"（依型別前綴自動編號），也可由 opts.id 指定。 */
  var ID_PREFIX = {
    resistor: 'R', capacitor: 'C', inductor: 'L', voltageSource: 'V',
    currentSource: 'I', ground: 'GND', diode: 'D', led: 'LED',
    'zener-lite': 'DZ', bjtNPN: 'Q', 'mosfetN-lite': 'M', switch: 'SW',
    pushButton: 'BTN', potentiometer: 'POT', 'opamp-lite': 'U',
    andGate: 'U', orGate: 'U', nandGate: 'U', norGate: 'U',
    xorGate: 'U', xnorGate: 'U', notGate: 'U', bufferGate: 'U',
    'dFlipFlop-lite': 'FF', timer555: 'U', lamp: 'LAMP',
    'motor-lite': 'MOT', 'speaker-lite': 'SPK', probe: 'TP'
  };

  function nextComponentId(circuit, type) {
    var prefix = ID_PREFIX[type] || 'X';
    var n = circuit.nextId || 1;
    var id;
    do {
      id = prefix + n;
      n++;
    } while (findComponent(circuit, id));
    circuit.nextId = n;
    return id;
  }

  function addComponent(circuit, type, x, y, opts) {
    var normalized = normalizeType(type);
    if (!normalized) throw new Error('未知元件型別：' + type);
    opts = opts || {};
    var def = COMPONENT_TYPES[normalized];
    var params = deepClone(def.defaultParams || {});
    if (opts.params) {
      keysOf(opts.params).forEach(function (k) { params[k] = opts.params[k]; });
    }
    var comp = {
      id: opts.id || nextComponentId(circuit, normalized),
      type: normalized,
      x: num(x, 0),
      y: num(y, 0),
      rotation: num(opts.rotation, 0),
      value: opts.value !== undefined ? opts.value : def.defaultValue,
      params: params,
      label: opts.label || ''
    };
    if (findComponent(circuit, comp.id)) {
      throw new Error('元件 id 重複：' + comp.id);
    }
    circuit.components.push(comp);
    return comp;
  }

  function removeComponent(circuit, id) {
    var idx = componentIndex(circuit, id);
    if (idx < 0) return false;
    circuit.components.splice(idx, 1);
    circuit.wires = circuit.wires.filter(function (w) {
      return w.from.componentId !== id && w.to.componentId !== id;
    });
    if (circuit.state) delete circuit.state[id];
    return true;
  }

  function moveComponent(circuit, id, x, y) {
    var comp = findComponent(circuit, id);
    if (!comp) return null;
    comp.x = num(x, comp.x);
    comp.y = num(y, comp.y);
    return comp;
  }

  function rotateComponent(circuit, id, degrees) {
    var comp = findComponent(circuit, id);
    if (!comp) return null;
    var step = degrees === undefined ? 90 : degrees;
    comp.rotation = ((comp.rotation + step) % 360 + 360) % 360;
    return comp;
  }

  function setComponentValue(circuit, id, value) {
    var comp = findComponent(circuit, id);
    if (!comp) return null;
    comp.value = value;
    return comp;
  }

  function setComponentParam(circuit, id, key, value) {
    var comp = findComponent(circuit, id);
    if (!comp) return null;
    comp.params[key] = value;
    return comp;
  }

  /* 腳位解析：pin 可為索引、腳名或常見別名（'+'、'-'、'in+' 等） */
  var PIN_ALIASES = {
    '+': ['plus', 'inPlus', 'anode', 'a'],
    '-': ['minus', 'inMinus', 'cathode', 'b'],
    'in+': ['inPlus'], 'in-': ['inMinus'],
    'pos': ['plus'], 'neg': ['minus'],
    'collector': ['c'], 'base': ['b'], 'emitter': ['e'],
    'drain': ['d'], 'gate': ['g'], 'source': ['s'],
    'trigger': ['trig'], 'threshold': ['thr'], 'output': ['out'],
    'discharge': ['dis'], 'reset': ['rst'], 'control': ['ctl'],
    'clock': ['clk'], 'wiperPin': ['wiper'], 'w': ['wiper']
  };

  function pinIndexOf(comp, pin) {
    var def = COMPONENT_TYPES[comp.type];
    if (!def) return -1;
    if (typeof pin === 'number') {
      return (pin >= 0 && pin < def.pins.length) ? pin : -1;
    }
    var idx = def.pins.indexOf(pin);
    if (idx >= 0) return idx;
    var aliases = PIN_ALIASES[pin];
    if (aliases) {
      for (var i = 0; i < aliases.length; i++) {
        idx = def.pins.indexOf(aliases[i]);
        if (idx >= 0) return idx;
      }
    }
    return -1;
  }

  function pinNameOf(comp, pinIndex) {
    var def = COMPONENT_TYPES[comp.type];
    return def ? def.pins[pinIndex] : ('pin' + pinIndex);
  }

  /* 腳位相對座標（供 UI 繪圖；單位為格，元件中心為原點，未旋轉時） */
  function pinOffsets(comp) {
    var def = COMPONENT_TYPES[comp.type];
    var n = def.pins.length;
    var offsets = [];
    var i;
    if (n === 1) {
      offsets.push({ dx: 0, dy: 1 });
    } else if (n === 2) {
      offsets.push({ dx: -2, dy: 0 }, { dx: 2, dy: 0 });
    } else if (comp.type === 'bjtNPN' || comp.type === 'mosfetN-lite') {
      offsets.push({ dx: 2, dy: -2 }, { dx: -2, dy: 0 }, { dx: 2, dy: 2 });
    } else if (comp.type === 'opamp-lite') {
      offsets.push({ dx: 3, dy: 0 }, { dx: -3, dy: 1 }, { dx: -3, dy: -1 });
    } else if (comp.type === 'potentiometer') {
      offsets.push({ dx: -2, dy: 0 }, { dx: 0, dy: -2 }, { dx: 2, dy: 0 });
    } else if (n === 3) {
      offsets.push({ dx: -2, dy: -1 }, { dx: -2, dy: 1 }, { dx: 2, dy: 0 });
    } else if (n === 4) {
      offsets.push(
        { dx: -2, dy: -1 }, { dx: -2, dy: 1 },
        { dx: 2, dy: -1 }, { dx: 2, dy: 1 }
      );
    } else {
      /* 555 等多腳 IC：左右兩排 */
      var leftCount = Math.ceil(n / 2);
      for (i = 0; i < n; i++) {
        if (i < leftCount) offsets.push({ dx: -3, dy: i * 2 - (leftCount - 1) });
        else offsets.push({ dx: 3, dy: (i - leftCount) * 2 - (n - leftCount - 1) });
      }
    }
    return offsets;
  }

  function pinPosition(comp, pin) {
    var idx = pinIndexOf(comp, pin);
    if (idx < 0) return null;
    var off = pinOffsets(comp)[idx];
    var rad = (comp.rotation || 0) * Math.PI / 180;
    var cos = Math.round(Math.cos(rad) * 1e6) / 1e6;
    var sin = Math.round(Math.sin(rad) * 1e6) / 1e6;
    return {
      x: comp.x + off.dx * cos - off.dy * sin,
      y: comp.y + off.dx * sin + off.dy * cos,
      pinIndex: idx,
      pinName: pinNameOf(comp, idx)
    };
  }

  function allPinPositions(circuit) {
    var out = [];
    circuit.components.forEach(function (comp) {
      var def = COMPONENT_TYPES[comp.type];
      def.pins.forEach(function (pinName, idx) {
        var pos = pinPosition(comp, idx);
        out.push({
          componentId: comp.id, pinIndex: idx, pinName: pinName,
          x: pos.x, y: pos.y
        });
      });
    });
    return out;
  }

  /* connect(circuit, compA, pinA, compB, pinB)
   * compA/compB 可為元件物件或 id 字串；pin 可為索引或腳名。
   * 回傳 wire 物件；重複接線回傳既有 wire。 */
  function resolveComponent(circuit, ref) {
    if (!ref) return null;
    if (typeof ref === 'string') return findComponent(circuit, ref);
    return findComponent(circuit, ref.id) || ref;
  }

  function connect(circuit, compA, pinA, compB, pinB) {
    var a = resolveComponent(circuit, compA);
    var b = resolveComponent(circuit, compB);
    if (!a || !b) throw new Error('connect：找不到元件');
    var ia = pinIndexOf(a, pinA);
    var ib = pinIndexOf(b, pinB);
    if (ia < 0) throw new Error('connect：' + a.id + ' 無腳位 ' + pinA);
    if (ib < 0) throw new Error('connect：' + b.id + ' 無腳位 ' + pinB);
    for (var i = 0; i < circuit.wires.length; i++) {
      var w = circuit.wires[i];
      var same = (w.from.componentId === a.id && w.from.pinIndex === ia &&
                  w.to.componentId === b.id && w.to.pinIndex === ib);
      var swapped = (w.from.componentId === b.id && w.from.pinIndex === ib &&
                     w.to.componentId === a.id && w.to.pinIndex === ia);
      if (same || swapped) return w;
    }
    var wire = {
      id: 'W' + (circuit.nextId++),
      from: { componentId: a.id, pinIndex: ia, pinName: pinNameOf(a, ia) },
      to: { componentId: b.id, pinIndex: ib, pinName: pinNameOf(b, ib) }
    };
    circuit.wires.push(wire);
    return wire;
  }

  function disconnect(circuit, wireId) {
    var before = circuit.wires.length;
    circuit.wires = circuit.wires.filter(function (w) { return w.id !== wireId; });
    return circuit.wires.length < before;
  }

  function disconnectPin(circuit, compRef, pin) {
    var comp = resolveComponent(circuit, compRef);
    if (!comp) return 0;
    var idx = pinIndexOf(comp, pin);
    var before = circuit.wires.length;
    circuit.wires = circuit.wires.filter(function (w) {
      var hitFrom = w.from.componentId === comp.id && w.from.pinIndex === idx;
      var hitTo = w.to.componentId === comp.id && w.to.pinIndex === idx;
      return !hitFrom && !hitTo;
    });
    return before - circuit.wires.length;
  }

  function wiresOfPin(circuit, compRef, pin) {
    var comp = resolveComponent(circuit, compRef);
    if (!comp) return [];
    var idx = pinIndexOf(comp, pin);
    return circuit.wires.filter(function (w) {
      return (w.from.componentId === comp.id && w.from.pinIndex === idx) ||
             (w.to.componentId === comp.id && w.to.pinIndex === idx);
    });
  }

  function pinKey(componentId, pinIndex) { return componentId + ':' + pinIndex; }

  /* buildNets：以 union-find 合併所有以導線相連的腳位。
   * 接地腳所屬網路固定為 net 0；其餘依元件出現順序編號 1..N。
   * 回傳 {netOfPin, nets:[{id, pins:[{componentId,pinIndex,pinName}], isGround}],
   *       groundNet:0, netCount}；netOfPin 同時提供 "R1:0" 與 "R1:a" 兩種鍵。 */
  function buildNets(circuit) {
    var uf = new UnionFind();
    var allPins = [];
    circuit.components.forEach(function (comp) {
      var def = COMPONENT_TYPES[comp.type];
      if (!def) return;
      def.pins.forEach(function (pinName, idx) {
        var key = pinKey(comp.id, idx);
        uf.find(key);
        allPins.push({
          componentId: comp.id, pinIndex: idx, pinName: pinName, key: key,
          isGroundPin: comp.type === 'ground'
        });
      });
    });
    circuit.wires.forEach(function (w) {
      uf.union(pinKey(w.from.componentId, w.from.pinIndex),
               pinKey(w.to.componentId, w.to.pinIndex));
    });
    /* 所有接地腳強制同屬一個網路 */
    var groundPins = allPins.filter(function (p) { return p.isGroundPin; });
    for (var g = 1; g < groundPins.length; g++) {
      uf.union(groundPins[0].key, groundPins[g].key);
    }
    var groups = {};
    var groupOrder = [];
    allPins.forEach(function (p) {
      var root = uf.find(p.key);
      if (!groups[root]) {
        groups[root] = { root: root, pins: [], isGround: false };
        groupOrder.push(groups[root]);
      }
      groups[root].pins.push(p);
      if (p.isGroundPin) groups[root].isGround = true;
    });
    var nets = [];
    var netOfPin = {};
    var nextNetId = 1;
    var groundAssigned = false;
    groupOrder.forEach(function (group) {
      var id;
      if (group.isGround && !groundAssigned) {
        id = 0;
        groundAssigned = true;
      } else {
        id = nextNetId++;
      }
      var net = {
        id: id,
        isGround: id === 0,
        pins: group.pins.map(function (p) {
          return {
            componentId: p.componentId,
            pinIndex: p.pinIndex,
            pinName: p.pinName
          };
        })
      };
      nets.push(net);
      group.pins.forEach(function (p) {
        netOfPin[pinKey(p.componentId, p.pinIndex)] = id;
        netOfPin[p.componentId + ':' + p.pinName] = id;
      });
    });
    nets.sort(function (a, b) { return a.id - b.id; });
    return {
      netOfPin: netOfPin,
      nets: nets,
      groundNet: 0,
      hasGround: groundAssigned,
      netCount: nets.length
    };
  }

  function netOf(circuit, compRef, pin) {
    var comp = resolveComponent(circuit, compRef);
    if (!comp) return null;
    var idx = pinIndexOf(comp, pin);
    if (idx < 0) return null;
    var built = buildNets(circuit);
    return built.netOfPin[pinKey(comp.id, idx)];
  }

  function cloneCircuit(circuit) {
    return {
      name: circuit.name,
      components: deepClone(circuit.components),
      wires: deepClone(circuit.wires),
      nextId: circuit.nextId,
      state: deepClone(circuit.state || {}),
      createdAt: circuit.createdAt || null
    };
  }

  /* 電路檢查：回傳問題清單（zh-TW），不丟例外 */
  function validateCircuit(circuit) {
    var issues = [];
    if (!circuit || !Array.isArray(circuit.components)) {
      return [{ level: 'error', message: '電路物件格式不正確' }];
    }
    var seenIds = {};
    circuit.components.forEach(function (comp) {
      if (seenIds[comp.id]) {
        issues.push({ level: 'error', componentId: comp.id, message: '元件 id 重複：' + comp.id });
      }
      seenIds[comp.id] = true;
      if (!COMPONENT_TYPES[comp.type]) {
        issues.push({ level: 'error', componentId: comp.id, message: '未知元件型別：' + comp.type });
        return;
      }
      if ((comp.type === 'resistor' || comp.type === 'capacitor' ||
           comp.type === 'inductor' || comp.type === 'potentiometer') &&
          !(comp.value > 0)) {
        issues.push({
          level: 'error', componentId: comp.id,
          message: comp.id + ' 的值必須為正數（目前 ' + comp.value + '）'
        });
      }
      if (comp.type === 'potentiometer' &&
          (comp.params.position < 0 || comp.params.position > 1)) {
        issues.push({
          level: 'warning', componentId: comp.id,
          message: comp.id + ' 滑臂位置超出 0~1，將被夾限'
        });
      }
    });
    circuit.wires.forEach(function (w) {
      if (!findComponent(circuit, w.from.componentId) ||
          !findComponent(circuit, w.to.componentId)) {
        issues.push({ level: 'error', message: '導線 ' + w.id + ' 連到不存在的元件' });
      }
    });
    var built = buildNets(circuit);
    if (!built.hasGround && circuit.components.length > 0) {
      issues.push({ level: 'warning', message: '電路沒有接地（ground），電壓將以浮接參考計算（示意）' });
    }
    built.nets.forEach(function (net) {
      if (net.pins.length === 1 && !net.isGround) {
        var p = net.pins[0];
        var comp = findComponent(circuit, p.componentId);
        if (comp && comp.type !== 'probe') {
          issues.push({
            level: 'warning', componentId: p.componentId,
            message: p.componentId + ' 的 ' + p.pinName + ' 腳未連接（浮接）'
          });
        }
      }
    });
    /* 電壓源直接短路檢查：plus 與 minus 同屬一網路 */
    circuit.components.forEach(function (comp) {
      if (comp.type === 'voltageSource') {
        var np = built.netOfPin[pinKey(comp.id, 0)];
        var nm = built.netOfPin[pinKey(comp.id, 1)];
        if (np === nm && Math.abs(sourceValueAt(comp, 0)) > EPS) {
          issues.push({
            level: 'error', componentId: comp.id,
            message: comp.id + ' 電壓源被導線直接短路'
          });
        }
      }
    });
    return issues;
  }

  function circuitStats(circuit) {
    var built = buildNets(circuit);
    var byType = {};
    circuit.components.forEach(function (comp) {
      byType[comp.type] = (byType[comp.type] || 0) + 1;
    });
    var pinCount = 0;
    circuit.components.forEach(function (comp) {
      var def = COMPONENT_TYPES[comp.type];
      if (def) pinCount += def.pins.length;
    });
    return {
      name: circuit.name,
      componentCount: circuit.components.length,
      wireCount: circuit.wires.length,
      pinCount: pinCount,
      netCount: built.netCount,
      hasGround: built.hasGround,
      byType: byType
    };
  }

  /* ============================================================
   * 4. 波形與電源值
   * ============================================================ */

  /* sourceValueAt(comp, t)：電壓源/電流源在時間 t 的瞬時值。
   * waveform: dc | sine | square | triangle | pulse | sawtooth
   * dc 時回傳 value（或 params.dc）；其餘以 offset + amplitude·f(t) 計算，
   * square/pulse 的高電位為 offset+amplitude，低電位為 offset-amplitude
   * （pulse 例外：低電位為 offset，見下方說明）。 */
  function sourceValueAt(comp, t) {
    var p = comp.params || {};
    var waveform = p.waveform || 'dc';
    if (waveform === 'dc') {
      return p.dc !== undefined ? p.dc : num(comp.value, 0);
    }
    var amp = p.amplitude !== undefined ? p.amplitude : num(comp.value, 0);
    var offset = num(p.offset, 0);
    var freq = num(p.frequency, 50);
    var phase = num(p.phase, 0) * Math.PI / 180;
    var duty = clamp(num(p.duty, 0.5), 0, 1);
    if (freq <= 0) return offset;
    var cycles = freq * t + phase / (2 * Math.PI);
    var frac = cycles - Math.floor(cycles);
    switch (waveform) {
      case 'sine':
      case 'sin':
        return offset + amp * Math.sin(2 * Math.PI * cycles);
      case 'square':
        return offset + (frac < duty ? amp : -amp);
      case 'triangle': {
        var tri;
        if (frac < duty) tri = -1 + 2 * (frac / Math.max(duty, EPS));
        else tri = 1 - 2 * ((frac - duty) / Math.max(1 - duty, EPS));
        return offset + amp * tri;
      }
      case 'sawtooth':
        return offset + amp * (2 * frac - 1);
      case 'pulse': {
        /* pulse：offset 為低電位，offset+amplitude 為高電位；
         * params.delay 延遲、params.width 脈寬（秒，優先於 duty） */
        var delay = num(p.delay, 0);
        if (t < delay) return offset;
        var period = 1 / freq;
        var width = p.width !== undefined ? p.width : duty * period;
        var local = (t - delay) % period;
        var rise = num(p.riseTime, 0);
        var fall = num(p.fallTime, 0);
        if (rise > 0 && local < rise) return offset + amp * (local / rise);
        if (local < width) return offset + amp;
        if (fall > 0 && local < width + fall) {
          return offset + amp * (1 - (local - width) / fall);
        }
        return offset;
      }
      default:
        return num(comp.value, 0);
    }
  }

  function sourcePeriod(comp) {
    var p = comp.params || {};
    if (!p.waveform || p.waveform === 'dc') return Infinity;
    var freq = num(p.frequency, 0);
    return freq > 0 ? 1 / freq : Infinity;
  }

  /* 取樣波形（供 UI 繪圖或分析） */
  function sampleWaveform(comp, tStart, tStop, points) {
    points = Math.max(2, Math.min(points || 200, 10000));
    var time = [], values = [];
    for (var i = 0; i < points; i++) {
      var t = tStart + (tStop - tStart) * i / (points - 1);
      time.push(t);
      values.push(sourceValueAt(comp, t));
    }
    return { time: time, values: values };
  }

  /* ============================================================
   * 5. 非線性元件模型（示意）
   * ============================================================ */

  function safeExp(x) {
    return Math.exp(clamp(x, -100, 80));
  }

  function diodeParams(comp) {
    var p = comp.params || {};
    if (comp.type === 'led') {
      var n = num(p.n, 1.8);
      var vf = num(p.vf, num(comp.value, 2.0));
      var iRef = num(p.if, 0.01);
      var Is = p.Is !== undefined ? p.Is : iRef / safeExp(vf / (n * VT));
      return { Is: Math.max(Is, 1e-30), n: n };
    }
    return { Is: Math.max(num(p.Is, 1e-14), 1e-30), n: num(p.n, 1) };
  }

  /* 二極體電流與小訊號電導：I = Is(exp(V/(nVt)) − 1) */
  function diodeCurrent(comp, vd) {
    var dp = diodeParams(comp);
    var vClamped = clamp(vd, -20, comp.type === 'led' ? 5 : 2);
    var expTerm = safeExp(vClamped / (dp.n * VT));
    var current = dp.Is * (expTerm - 1);
    var conductance = dp.Is * expTerm / (dp.n * VT);
    return { current: current, conductance: Math.max(conductance, 1e-12), vd: vClamped };
  }

  /* Zener：順向同二極體；逆向崩潰區 I ≈ (V + Vz)/rz（膝點連續，示意） */
  function zenerCurrent(comp, vd) {
    var p = comp.params || {};
    var vz = num(p.vz, num(comp.value, 5.1));
    var rz = Math.max(num(p.rz, 10), 0.1);
    if (vd < -vz) {
      /* 崩潰區電流在膝點連續（vd=-vz 時 I=0），避免 Newton 疊代在不連續點震盪 */
      return {
        current: (vd + vz) / rz,
        conductance: 1 / rz,
        vd: vd,
        breakdown: true
      };
    }
    var d = diodeCurrent(comp, vd);
    /* 逆向漏電流以大電阻近似，讓崩潰轉折不至於完全不連續 */
    if (vd < 0) {
      var leakG = 1 / 1e7;
      return {
        current: d.current + vd * leakG,
        conductance: d.conductance + leakG,
        vd: d.vd,
        breakdown: false
      };
    }
    d.breakdown = false;
    return d;
  }

  /* BJT NPN（Ebers-Moll-lite 傳輸模型，示意）：
   * If = Is·exp(Vbe/Vt)·(1+Vce/VA)（順向注入），Ir = Is·exp(Vbc/Vt)（逆向注入）
   * Ic = αF·If − Ir，Ib = (1−αF)·If + (1−αR)·Ir，α = β/(β+1)。
   * 飽和時 Vbc 上升、Ir 抵消 Ic，集極電流自然受外部電路限制。 */
  function bjtCurrents(comp, vbe, vce) {
    var p = comp.params || {};
    var beta = Math.max(num(p.beta, num(comp.value, 100)), 1);
    var betaR = Math.max(num(p.betaReverse, 5), 0.1);
    var Is = Math.max(num(p.Is, 1e-14), 1e-30);
    var va = Math.max(num(p.va, 100), 1);
    var alphaF = beta / (beta + 1);
    var alphaR = betaR / (betaR + 1);
    var vbeC = clamp(vbe, -5, 1.2);
    var vbc = vbe - vce;
    var vbcC = clamp(vbc, -5, 1.2);
    var early = 1 + Math.max(vce, 0) / va;
    var iF = Is * safeExp(vbeC / VT) * early;
    var iR = Is * safeExp(vbcC / VT);
    var ic = alphaF * iF - iR;
    var ib = (1 - alphaF) * iF + (1 - alphaR) * iR;
    var gf = iF / VT;
    var gr = iR / VT;
    return {
      ic: ic,
      ib: ib,
      ie: ic + ib,
      gm: alphaF * gf,
      gbe: (1 - alphaF) * gf,
      gce: Math.max(ic, 0) / va,
      gf: gf,
      gr: gr,
      alphaF: alphaF,
      alphaR: alphaR,
      vbe: vbeC,
      vbc: vbcC,
      beta: beta
    };
  }

  /* MOSFET N 通道（平方律-lite，示意）：
   * 截止區 Id≈0；線性區 Id = k[(Vgs−Vth)Vds − Vds²/2]；
   * 飽和區 Id = ½k(Vgs−Vth)²(1+λVds)。Vds<0 時以對稱方式處理（示意）。 */
  function mosfetCurrents(comp, vgs, vds) {
    var p = comp.params || {};
    var vth = num(p.vth, num(comp.value, 1.0));
    var k = Math.max(num(p.k, 0.2), 1e-9);
    var lambda = num(p.lambda, 0.01);
    var vov = vgs - vth;
    if (vov <= 0) {
      return { id: 0, gm: 0, gds: 1e-9, region: '截止區', vgs: vgs, vds: vds };
    }
    var signVds = vds < 0 ? -1 : 1;
    var avds = Math.abs(vds);
    var id, gm, gds, region;
    if (avds < vov) {
      region = '線性區';
      id = k * (vov * avds - avds * avds / 2);
      gm = k * avds;
      gds = k * (vov - avds);
    } else {
      region = '飽和區';
      id = 0.5 * k * vov * vov * (1 + lambda * avds);
      gm = k * vov * (1 + lambda * avds);
      gds = 0.5 * k * vov * vov * lambda;
    }
    return {
      id: signVds * id,
      gm: gm,
      gds: Math.max(gds, 1e-9),
      region: region,
      vgs: vgs,
      vds: vds
    };
  }

  function lampResistance(comp) {
    var p = comp.params || {};
    if (p.resistance) return Math.max(p.resistance, 0.01);
    if (p.ratedVoltage && p.ratedPower) {
      return Math.max(p.ratedVoltage * p.ratedVoltage / p.ratedPower, 0.01);
    }
    return Math.max(num(comp.value, 60), 0.01);
  }

  function switchResistance(comp) {
    var p = comp.params || {};
    var closed = comp.type === 'pushButton' ? !!p.pressed : p.closed !== false;
    return closed ? num(p.onResistance, 0.01) : num(p.offResistance, 1e9);
  }

  function isSwitchClosed(comp) {
    var p = comp.params || {};
    return comp.type === 'pushButton' ? !!p.pressed : p.closed !== false;
  }

  /* ============================================================
   * 6. MNA 組裝與求解核心
   * ============================================================ */

  function initialDigitalState(circuit, state) {
    var digital = {};
    circuit.components.forEach(function (comp) {
      var saved = state && state[comp.id];
      if (isGateType(comp.type)) {
        digital[comp.id] = saved && saved.logic !== undefined ? saved.logic : 0;
      } else if (comp.type === 'dFlipFlop-lite') {
        if (saved && saved.q !== undefined) digital[comp.id] = saved.q;
        else digital[comp.id] = comp.params.initialQ ? 1 : 0;
      } else if (comp.type === 'timer555') {
        if (saved && saved.out !== undefined) digital[comp.id] = saved.out;
        else {
          digital[comp.id] = comp.params.initialOutput !== undefined
            ? (comp.params.initialOutput ? 1 : 0) : 1;
        }
      }
    });
    return digital;
  }

  function netVoltage(voltagesByNet, netId) {
    if (netId === 0 || netId === null || netId === undefined) return 0;
    return voltagesByNet[netId] || 0;
  }

  function pinVoltage(comp, pinIndex, built, voltagesByNet) {
    var netId = built.netOfPin[pinKey(comp.id, pinIndex)];
    return netVoltage(voltagesByNet, netId);
  }

  function pinNet(comp, pinIndex, built) {
    return built.netOfPin[pinKey(comp.id, pinIndex)];
  }

  function netIsConnected(built, netId) {
    for (var i = 0; i < built.nets.length; i++) {
      if (built.nets[i].id === netId) return built.nets[i].pins.length > 1;
    }
    return false;
  }

  /* 555 供電電壓：vcc 腳有接線且電壓合理時用實際電壓，否則用 params.vcc */
  function timerSupply(comp, built, voltagesByNet) {
    var vccNet = pinNet(comp, 0, built);
    var gndNet = pinNet(comp, 1, built);
    var vGnd = netVoltage(voltagesByNet, gndNet);
    var vVcc = netVoltage(voltagesByNet, vccNet);
    var supply = vVcc - vGnd;
    if (!netIsConnected(built, vccNet) || supply < 1) {
      supply = num(comp.params.vcc, num(comp.value, 5));
    }
    return { supply: supply, vGnd: vGnd, vVcc: vVcc };
  }

  /* 依目前節點電壓計算數位元件的下一狀態。
   * includeFlipFlop=false 時正反器維持原狀態（邊緣觸發另行處理）。 */
  function computeDigitalState(circuit, built, voltagesByNet, digital) {
    var next = {};
    keysOf(digital).forEach(function (id) { next[id] = digital[id]; });
    circuit.components.forEach(function (comp) {
      if (isGateType(comp.type)) {
        var vcc = num(comp.params.vcc, num(comp.value, 5));
        var threshold = vcc / 2;
        var inputs = [];
        var inputCount = (comp.type === 'notGate' || comp.type === 'bufferGate') ? 1 : 2;
        for (var i = 0; i < inputCount; i++) {
          inputs.push(pinVoltage(comp, i, built, voltagesByNet) > threshold ? 1 : 0);
        }
        next[comp.id] = gateFunction(comp.type, inputs);
      } else if (comp.type === 'timer555') {
        var info = timerSupply(comp, built, voltagesByNet);
        var vTrig = pinVoltage(comp, 2, built, voltagesByNet) - info.vGnd;
        var vThr = pinVoltage(comp, 3, built, voltagesByNet) - info.vGnd;
        var vRst = pinVoltage(comp, 6, built, voltagesByNet) - info.vGnd;
        var rstConnected = netIsConnected(built, pinNet(comp, 6, built));
        if (rstConnected && vRst < info.supply / 2) {
          next[comp.id] = 0;
        } else if (vTrig < info.supply / 3) {
          next[comp.id] = 1;
        } else if (vThr > 2 * info.supply / 3) {
          next[comp.id] = 0;
        }
        /* 介於門檻之間維持原狀態（遲滯） */
      }
      /* dFlipFlop-lite：不在此更新，由邊緣偵測處理 */
    });
    return next;
  }

  function digitalChanged(a, b) {
    var changed = [];
    keysOf(b).forEach(function (id) {
      if (a[id] !== b[id]) changed.push(id);
    });
    return changed;
  }

  /* 組裝 MNA 方程組。ctx 欄位見 solveCircuitInternal。
   * 未知數順序：非接地節點電壓（netId-1），其後為電壓源類支路電流。 */
  function stampCircuit(circuit, ctx) {
    var built = ctx.built;
    var nodeCount = 0;
    built.nets.forEach(function (net) { if (net.id > 0) nodeCount++; });
    /* 先掃描需要支路未知數的元件 */
    var branchComps = [];
    circuit.components.forEach(function (comp) {
      if (comp.type === 'voltageSource' || comp.type === 'opamp-lite') {
        branchComps.push(comp.id);
      } else if (ctx.initial && comp.type === 'capacitor') {
        branchComps.push(comp.id);
      }
    });
    var size = nodeCount + branchComps.length;
    var A = [];
    var b = [];
    var i, j;
    for (i = 0; i < size; i++) {
      A.push(new Array(size).fill(0));
      b.push(0);
    }
    var branchIndex = {};
    branchComps.forEach(function (id, idx) {
      branchIndex[id] = nodeCount + idx;
    });

    function idx(netId) { return netId > 0 ? netId - 1 : -1; }

    /* 電導 g 接於 net1-net2 之間 */
    function stampG(net1, net2, g) {
      var i1 = idx(net1), i2 = idx(net2);
      if (i1 >= 0) A[i1][i1] += g;
      if (i2 >= 0) A[i2][i2] += g;
      if (i1 >= 0 && i2 >= 0) { A[i1][i2] -= g; A[i2][i1] -= g; }
    }

    /* 電流源：電流由 fromNet 流向 toNet（經元件） */
    function stampI(fromNet, toNet, current) {
      var i1 = idx(fromNet), i2 = idx(toNet);
      if (i1 >= 0) b[i1] -= current;
      if (i2 >= 0) b[i2] += current;
    }

    /* 電壓控制電流源：電流由 fromNet 流向 toNet，值 = gm*(V(ctrlP)-V(ctrlN)) */
    function stampVCCS(fromNet, toNet, ctrlP, ctrlN, gm) {
      var iF = idx(fromNet), iT = idx(toNet);
      var iP = idx(ctrlP), iN = idx(ctrlN);
      if (iF >= 0 && iP >= 0) A[iF][iP] += gm;
      if (iF >= 0 && iN >= 0) A[iF][iN] -= gm;
      if (iT >= 0 && iP >= 0) A[iT][iP] -= gm;
      if (iT >= 0 && iN >= 0) A[iT][iN] += gm;
    }

    /* 電壓支路：V(plus)-V(minus) - gain*(V(ctrlP)-V(ctrlN)) = value
     * gain=0 時為一般電壓源；支路電流定義為由 plus 流入元件。 */
    function stampVoltageBranch(comp, plusNet, minusNet, value, gain, ctrlP, ctrlN) {
      var bi = branchIndex[comp.id];
      var iP = idx(plusNet), iM = idx(minusNet);
      if (iP >= 0) { A[iP][bi] += 1; A[bi][iP] += 1; }
      if (iM >= 0) { A[iM][bi] -= 1; A[bi][iM] -= 1; }
      if (gain) {
        var iCP = idx(ctrlP), iCN = idx(ctrlN);
        if (iCP >= 0) A[bi][iCP] -= gain;
        if (iCN >= 0) A[bi][iCN] += gain;
      }
      b[bi] += value;
    }

    /* Thevenin 輸出：目標電壓 target（相對 refNet）串聯 1/g 電阻 */
    function stampThevenin(outNet, refNet, target, g) {
      stampG(outNet, refNet, g);
      stampI(refNet, outNet, g * target);
    }

    /* 每個節點加 GMIN 防浮接奇異 */
    built.nets.forEach(function (net) {
      if (net.id > 0) A[net.id - 1][net.id - 1] += GMIN;
    });

    var prevV = ctx.prevVoltages || [];
    function pv(netId) { return netVoltage(prevV, netId); }
    var state = ctx.state || {};
    var hasNonlinear = false;

    circuit.components.forEach(function (comp) {
      var def = COMPONENT_TYPES[comp.type];
      if (!def) return;
      var nets = def.pins.map(function (pinName, pinIdx) {
        return pinNet(comp, pinIdx, built);
      });
      var p = comp.params || {};
      var saved = state[comp.id] || {};
      switch (comp.type) {
        case 'resistor': {
          var r = Math.max(num(comp.value, 1000), 1e-6);
          stampG(nets[0], nets[1], 1 / r);
          break;
        }
        case 'capacitor': {
          var cap = Math.max(num(comp.value, 1e-6), 1e-15);
          if (ctx.initial) {
            var vInit = saved.capV !== undefined ? saved.capV : num(p.initialVoltage, 0);
            stampVoltageBranch(comp, nets[0], nets[1], vInit, 0);
          } else if (ctx.dt) {
            var gCap = cap / ctx.dt;
            var vPrev = saved.capV !== undefined ? saved.capV : num(p.initialVoltage, 0);
            stampG(nets[0], nets[1], gCap);
            stampI(nets[0], nets[1], -gCap * vPrev);
          } else {
            stampG(nets[0], nets[1], 1e-12); /* 直流穩態開路 */
          }
          break;
        }
        case 'inductor': {
          var ind = Math.max(num(comp.value, 1e-3), 1e-12);
          var rsL = Math.max(num(p.seriesResistance, 0.1), 0.001);
          if (ctx.initial) {
            var iInit = saved.indI !== undefined ? saved.indI : num(p.initialCurrent, 0);
            stampI(nets[0], nets[1], iInit);
            stampG(nets[0], nets[1], 1e-9);
          } else if (ctx.dt) {
            var lOverDt = ind / ctx.dt;
            var gInd = 1 / (rsL + lOverDt);
            var iPrev = saved.indI !== undefined ? saved.indI : num(p.initialCurrent, 0);
            stampG(nets[0], nets[1], gInd);
            stampI(nets[0], nets[1], gInd * lOverDt * iPrev);
          } else {
            stampG(nets[0], nets[1], 1 / rsL); /* 直流穩態近似短路 */
          }
          break;
        }
        case 'voltageSource': {
          stampVoltageBranch(comp, nets[0], nets[1], sourceValueAt(comp, ctx.time), 0);
          break;
        }
        case 'currentSource': {
          stampI(nets[0], nets[1], sourceValueAt(comp, ctx.time));
          break;
        }
        case 'ground':
          break;
        case 'diode':
        case 'led': {
          hasNonlinear = true;
          var vd0 = pv(nets[0]) - pv(nets[1]);
          var dc = diodeCurrent(comp, vd0);
          stampG(nets[0], nets[1], dc.conductance);
          stampI(nets[0], nets[1], dc.current - dc.conductance * dc.vd);
          break;
        }
        case 'zener-lite': {
          hasNonlinear = true;
          var vzd0 = pv(nets[0]) - pv(nets[1]);
          var zc = zenerCurrent(comp, vzd0);
          stampG(nets[0], nets[1], zc.conductance);
          stampI(nets[0], nets[1], zc.current - zc.conductance * zc.vd);
          break;
        }
        case 'bjtNPN': {
          hasNonlinear = true;
          var vbe0 = pv(nets[1]) - pv(nets[2]);
          var vce0 = pv(nets[0]) - pv(nets[2]);
          var bc = bjtCurrents(comp, vbe0, vce0);
          /* 以 Jacobian 線性化：Ic/Ib 為 (Vbe, Vbc) 的函數。
           * dIc/dVbe=αF·gf，dIc/dVbc=−gr；
           * dIb/dVbe=(1−αF)·gf，dIb/dVbc=(1−αR)·gr。
           * Vbe=Vb−Ve、Vbc=Vb−Vc，換算至節點電壓係數後填入 MNA；
           * 射極列為集極列與基極列之負和（KCL）。 */
          var dIcBe = bc.alphaF * bc.gf;
          var dIcBc = -bc.gr;
          var dIbBe = (1 - bc.alphaF) * bc.gf;
          var dIbBc = (1 - bc.alphaR) * bc.gr;
          var iEqC = bc.ic - (dIcBe * bc.vbe + dIcBc * bc.vbc);
          var iEqB = bc.ib - (dIbBe * bc.vbe + dIbBc * bc.vbc);
          var rows = [
            { net: nets[0], dBe: dIcBe, dBc: dIcBc, iEq: iEqC, sign: 1 },
            { net: nets[1], dBe: dIbBe, dBc: dIbBc, iEq: iEqB, sign: 1 },
            { net: nets[2], dBe: dIcBe + dIbBe, dBc: dIcBc + dIbBc,
              iEq: iEqC + iEqB, sign: -1 }
          ];
          rows.forEach(function (row) {
            var iRow = idx(row.net);
            var coeffB = row.sign * (row.dBe + row.dBc);
            var coeffC = row.sign * (-row.dBc);
            var coeffE = row.sign * (-row.dBe);
            if (iRow >= 0) {
              if (idx(nets[1]) >= 0) A[iRow][idx(nets[1])] += coeffB;
              if (idx(nets[0]) >= 0) A[iRow][idx(nets[0])] += coeffC;
              if (idx(nets[2]) >= 0) A[iRow][idx(nets[2])] += coeffE;
              b[iRow] -= row.sign * row.iEq;
            }
          });
          stampG(nets[0], nets[2], bc.gce);
          break;
        }
        case 'mosfetN-lite': {
          hasNonlinear = true;
          var vgs0 = pv(nets[1]) - pv(nets[2]);
          var vds0 = pv(nets[0]) - pv(nets[2]);
          var mc = mosfetCurrents(comp, vgs0, vds0);
          stampG(nets[1], nets[2], 1e-10); /* 閘極近乎絕緣 */
          stampVCCS(nets[0], nets[2], nets[1], nets[2], mc.gm);
          stampG(nets[0], nets[2], mc.gds);
          stampI(nets[0], nets[2], mc.id - mc.gm * vgs0 - mc.gds * vds0);
          break;
        }
        case 'switch':
        case 'pushButton': {
          stampG(nets[0], nets[1], 1 / switchResistance(comp));
          break;
        }
        case 'potentiometer': {
          var totalR = Math.max(num(comp.value, 10000), 1);
          var pos = clamp(num(p.position, 0.5), 0, 1);
          var r1 = Math.max(totalR * pos, 0.1);
          var r2 = Math.max(totalR * (1 - pos), 0.1);
          stampG(nets[0], nets[1], 1 / r1);
          stampG(nets[1], nets[2], 1 / r2);
          break;
        }
        case 'opamp-lite': {
          stampG(nets[1], 0, 1e-9);
          stampG(nets[2], 0, 1e-9);
          var clampV = ctx.opampClamp ? ctx.opampClamp[comp.id] : null;
          if (clampV !== null && clampV !== undefined) {
            stampVoltageBranch(comp, nets[0], 0, clampV, 0);
          } else {
            var gain = num(p.gain, num(comp.value, 100000));
            stampVoltageBranch(comp, nets[0], 0, num(p.offset, 0), gain, nets[1], nets[2]);
          }
          break;
        }
        case 'andGate': case 'orGate': case 'nandGate': case 'norGate':
        case 'xorGate': case 'xnorGate': case 'notGate': case 'bufferGate': {
          var inputCount = (comp.type === 'notGate' || comp.type === 'bufferGate') ? 1 : 2;
          for (var gi = 0; gi < inputCount; gi++) stampG(nets[gi], 0, 1e-6);
          var vccG = num(p.vcc, num(comp.value, 5));
          var outVal = ctx.digital[comp.id] ? vccG : 0;
          stampThevenin(nets[inputCount], 0, outVal, 0.1);
          break;
        }
        case 'dFlipFlop-lite': {
          stampG(nets[0], 0, 1e-6); /* clk */
          stampG(nets[1], 0, 1e-6); /* d */
          var vccF = num(p.vcc, num(comp.value, 5));
          var q = ctx.digital[comp.id] ? 1 : 0;
          stampThevenin(nets[2], 0, q ? vccF : 0, 0.1);
          stampThevenin(nets[3], 0, q ? 0 : vccF, 0.1);
          break;
        }
        case 'timer555': {
          var info = timerSupply(comp, built, prevV);
          stampG(nets[0], nets[1], 1e-6);  /* vcc 腳取電流（示意） */
          stampG(nets[2], nets[1], 1e-9);  /* trig 高阻抗 */
          stampG(nets[3], nets[1], 1e-9);  /* thr 高阻抗 */
          stampG(nets[6], nets[0], 1e-6);  /* rst 內部上拉至 vcc */
          stampG(nets[7], nets[1], 1e-6);  /* ctl 分壓（示意） */
          stampG(nets[7], nets[0], 2e-6);
          var outHigh = ctx.digital[comp.id] ? 1 : 0;
          var target = outHigh ? Math.max(info.supply - 1.5, info.supply * 0.8) : 0.1;
          stampThevenin(nets[4], nets[1], target, 0.1);
          if (!outHigh) {
            stampG(nets[5], nets[1], 0.1); /* dis 放電導通約 10Ω */
          } else {
            stampG(nets[5], nets[1], 1e-9);
          }
          break;
        }
        case 'lamp': {
          stampG(nets[0], nets[1], 1 / lampResistance(comp));
          break;
        }
        case 'motor-lite':
        case 'speaker-lite': {
          var rLoad = Math.max(num(p.resistance, num(comp.value, 10)), 0.01);
          var lLoad = Math.max(num(p.inductance, 0), 0);
          if (ctx.initial) {
            stampI(nets[0], nets[1], num(saved.loadI, num(p.initialCurrent, 0)));
            stampG(nets[0], nets[1], 1 / rLoad);
          } else if (ctx.dt && lLoad > 0) {
            var lDt = lLoad / ctx.dt;
            var gLoad = 1 / (rLoad + lDt);
            var iLoadPrev = num(saved.loadI, num(p.initialCurrent, 0));
            stampG(nets[0], nets[1], gLoad);
            stampI(nets[0], nets[1], gLoad * lDt * iLoadPrev);
          } else {
            stampG(nets[0], nets[1], 1 / rLoad);
          }
          break;
        }
        case 'probe': {
          stampG(nets[0], 0, 1e-10); /* 約 10GΩ 探棒阻抗（示意） */
          break;
        }
        default:
          break;
      }
    });

    if (ctx.extraCurrent) {
      stampI(ctx.extraCurrent.fromNet, ctx.extraCurrent.toNet, ctx.extraCurrent.value);
    }
    if (ctx.extraConductance) {
      stampG(ctx.extraConductance.net1, ctx.extraConductance.net2,
             ctx.extraConductance.value);
    }

    return {
      A: A, b: b, size: size, nodeCount: nodeCount,
      branchIndex: branchIndex, hasNonlinear: hasNonlinear
    };
  }

  /* 非線性接面電壓變化量（用於 Newton 步進限制） */
  function junctionVoltageChanges(circuit, built, oldV, newV) {
    var changes = [];
    circuit.components.forEach(function (comp) {
      var def = COMPONENT_TYPES[comp.type];
      if (!def) return;
      function pv(pinIdx, arr) {
        return netVoltage(arr, pinNet(comp, pinIdx, built));
      }
      if (comp.type === 'diode' || comp.type === 'led' || comp.type === 'zener-lite') {
        changes.push((pv(0, newV) - pv(1, newV)) - (pv(0, oldV) - pv(1, oldV)));
      } else if (comp.type === 'bjtNPN') {
        changes.push((pv(1, newV) - pv(2, newV)) - (pv(1, oldV) - pv(2, oldV)));
        changes.push((pv(1, newV) - pv(0, newV)) - (pv(1, oldV) - pv(0, oldV)));
      } else if (comp.type === 'mosfetN-lite') {
        changes.push((pv(1, newV) - pv(2, newV)) - (pv(1, oldV) - pv(2, oldV)));
      }
    });
    return changes;
  }

  function voltagesFromSolution(built, x, nodeCount) {
    var voltages = [];
    var maxNet = 0;
    built.nets.forEach(function (net) { if (net.id > maxNet) maxNet = net.id; });
    for (var i = 0; i <= maxNet; i++) voltages.push(0);
    built.nets.forEach(function (net) {
      if (net.id > 0) voltages[net.id] = x[net.id - 1] || 0;
    });
    return voltages;
  }

  /* 核心求解器：Newton 疊代 + 數位狀態固定點 + OpAmp 飽和重解。
   * opts: {time, dt, initial, state, digital, prevVoltages,
   *        updateDigital (預設 true；暫態每步傳 false 以形成傳播延遲),
   *        extraCurrent, extraConductance, maxIterations, built} */
  function solveCircuitInternal(circuit, opts) {
    opts = opts || {};
    var built = opts.built || buildNets(circuit);
    var state = opts.state || circuit.state || {};
    var digital = opts.digital || initialDigitalState(circuit, state);
    var maxIter = opts.maxIterations || 100;
    var updateDigital = opts.updateDigital !== false;
    var warnings = [];
    var opampClamp = {};
    var voltages = opts.prevVoltages ? opts.prevVoltages.slice() : [];
    if (!voltages.length) {
      var maxNetId = 0;
      built.nets.forEach(function (net) { if (net.id > maxNetId) maxNetId = net.id; });
      for (var vz = 0; vz <= maxNetId; vz++) voltages.push(0);
    }
    var x = null;
    var branchCurrents = {};
    var converged = false;
    var digitalChanges = 0;
    var iterations = 0;
    var hasNonlinear = false;

    for (var iter = 0; iter < maxIter; iter++) {
      iterations = iter + 1;
      var ctx = {
        built: built,
        time: num(opts.time, 0),
        dt: opts.dt || null,
        initial: !!opts.initial,
        state: state,
        digital: digital,
        prevVoltages: voltages,
        opampClamp: opampClamp,
        extraCurrent: opts.extraCurrent || null,
        extraConductance: opts.extraConductance || null
      };
      var stamped = stampCircuit(circuit, ctx);
      hasNonlinear = stamped.hasNonlinear;
      if (stamped.size === 0) {
        x = [];
        voltages = [0];
        converged = true;
        break;
      }
      var solved = solveLinear(stamped.A, stamped.b);
      if (!solved) {
        return {
          ok: false, built: built, digital: digital, state: state,
          error: '方程組奇異（singular）：可能有浮接節點、電壓源並聯衝突或短路',
          warnings: warnings, iterations: iterations
        };
      }
      var solvedVoltages = voltagesFromSolution(built, solved, stamped.nodeCount);
      var bad = false;
      solvedVoltages.forEach(function (v) { if (!isNum(v)) bad = true; });
      if (bad) {
        return {
          ok: false, built: built, digital: digital, state: state,
          error: '求解結果包含非數值（NaN/Infinity），請檢查元件參數',
          warnings: warnings, iterations: iterations
        };
      }
      /* Newton 步進限制：接面電壓單步變化不超過 0.2V */
      var alpha = 1;
      if (hasNonlinear && voltages.length) {
        var changes = junctionVoltageChanges(circuit, built, voltages, solvedVoltages);
        changes.forEach(function (dV) {
          if (Math.abs(dV) > 0.2) alpha = Math.min(alpha, 0.2 / Math.abs(dV));
        });
        alpha = Math.max(alpha, 0.01);
      }
      var maxDelta = 0;
      var newVoltages = solvedVoltages.slice();
      if (alpha < 1 && voltages.length) {
        for (var vi = 0; vi < newVoltages.length; vi++) {
          var oldV = voltages[vi] || 0;
          newVoltages[vi] = oldV + alpha * (solvedVoltages[vi] - oldV);
        }
      }
      for (var di = 0; di < newVoltages.length; di++) {
        var delta = Math.abs(newVoltages[di] - (voltages[di] || 0));
        if (delta > maxDelta) maxDelta = delta;
      }
      voltages = newVoltages;
      x = solved;
      branchCurrents = {};
      keysOf(stamped.branchIndex).forEach(function (id) {
        branchCurrents[id] = solved[stamped.branchIndex[id]];
      });

      /* OpAmp 飽和偵測 */
      var clampChanged = false;
      circuit.components.forEach(function (comp) {
        if (comp.type !== 'opamp-lite') return;
        var vOut = pinVoltage(comp, 0, built, voltages);
        var vPlus = pinVoltage(comp, 1, built, voltages);
        var vMinus = pinVoltage(comp, 2, built, voltages);
        var vcc = num(comp.params.vcc, 15);
        var vee = num(comp.params.vee, -15);
        var current = opampClamp[comp.id];
        if (current === null || current === undefined) {
          if (vOut > vcc + 1e-9) { opampClamp[comp.id] = vcc; clampChanged = true; }
          else if (vOut < vee - 1e-9) { opampClamp[comp.id] = vee; clampChanged = true; }
        } else if (current === vcc && vPlus - vMinus < 0) {
          delete opampClamp[comp.id]; clampChanged = true;
        } else if (current === vee && vPlus - vMinus > 0) {
          delete opampClamp[comp.id]; clampChanged = true;
        }
      });
      if (clampChanged) continue;

      /* 數位狀態固定點疊代（直流模式） */
      if (updateDigital) {
        var nextDigital = computeDigitalState(circuit, built, voltages, digital);
        var changed = digitalChanged(digital, nextDigital);
        if (changed.length > 0) {
          digitalChanges++;
          digital = nextDigital;
          if (digitalChanges > 24) {
            warnings.push('數位狀態未收斂（可能為振盪電路，如 555 無穩態或邏輯迴路），結果為最後一次疊代狀態（示意）');
            converged = true;
            break;
          }
          continue;
        }
      }

      if (!hasNonlinear) { converged = true; break; }
      if (alpha === 1 && maxDelta < 1e-8) { converged = true; break; }
      if (alpha === 1 && maxDelta < 1e-6 && iter > 4) { converged = true; break; }
    }

    if (!converged) {
      warnings.push('Newton 疊代未完全收斂，結果為近似值（示意）');
    }
    var nodeVoltages = {};
    built.nets.forEach(function (net) {
      nodeVoltages[net.id] = netVoltage(voltages, net.id);
    });
    return {
      ok: true,
      built: built,
      voltagesByNet: voltages,
      nodeVoltages: nodeVoltages,
      branchCurrents: branchCurrents,
      digital: digital,
      state: state,
      opampClamp: opampClamp,
      converged: converged,
      iterations: iterations,
      warnings: warnings,
      time: num(opts.time, 0),
      dt: opts.dt || null,
      initial: !!opts.initial
    };
  }

  /* 依求解結果計算每個元件的電壓 / 電流 / 功率與額外資訊 */
  function componentResultsFor(circuit, solution) {
    var built = solution.built;
    var voltages = solution.voltagesByNet;
    var state = solution.state || {};
    var results = {};
    circuit.components.forEach(function (comp) {
      var def = COMPONENT_TYPES[comp.type];
      if (!def) return;
      var pinVoltages = {};
      def.pins.forEach(function (pinName, idx) {
        pinVoltages[pinName] = pinVoltage(comp, idx, built, voltages);
      });
      var p = comp.params || {};
      var saved = state[comp.id] || {};
      var voltage = 0, current = 0;
      var extra = {};
      function pv(idx) { return pinVoltage(comp, idx, built, voltages); }
      switch (comp.type) {
        case 'resistor': {
          voltage = pv(0) - pv(1);
          current = voltage / Math.max(num(comp.value, 1000), 1e-9);
          extra.rating = num(p.rating, 0.25);
          extra.loadPercent = extra.rating > 0
            ? Math.abs(voltage * current) / extra.rating * 100 : 0;
          break;
        }
        case 'capacitor': {
          voltage = pv(0) - pv(1);
          if (solution.initial) {
            current = solution.branchCurrents[comp.id] || 0;
          } else if (solution.dt) {
            var vPrevC = saved.capV !== undefined ? saved.capV : num(p.initialVoltage, 0);
            current = num(comp.value, 1e-6) * (voltage - vPrevC) / solution.dt;
          } else current = 0;
          extra.charge = num(comp.value, 1e-6) * voltage;
          extra.energy = 0.5 * num(comp.value, 1e-6) * voltage * voltage;
          break;
        }
        case 'inductor': {
          voltage = pv(0) - pv(1);
          var rs = Math.max(num(p.seriesResistance, 0.1), 0.001);
          if (solution.initial) {
            current = saved.indI !== undefined ? saved.indI : num(p.initialCurrent, 0);
          } else if (solution.dt) {
            var lDt = num(comp.value, 1e-3) / solution.dt;
            var gL = 1 / (rs + lDt);
            var iPrevL = saved.indI !== undefined ? saved.indI : num(p.initialCurrent, 0);
            current = gL * voltage + gL * lDt * iPrevL;
          } else current = voltage / rs;
          extra.energy = 0.5 * num(comp.value, 1e-3) * current * current;
          extra.fluxLinkage = num(comp.value, 1e-3) * current;
          break;
        }
        case 'voltageSource': {
          voltage = pv(0) - pv(1);
          current = solution.branchCurrents[comp.id] || 0;
          extra.suppliedPower = -voltage * current;
          break;
        }
        case 'currentSource': {
          voltage = pv(0) - pv(1);
          current = sourceValueAt(comp, solution.time);
          extra.suppliedPower = -voltage * current;
          break;
        }
        case 'ground': {
          voltage = 0; current = 0;
          break;
        }
        case 'diode':
        case 'led': {
          voltage = pv(0) - pv(1);
          current = diodeCurrent(comp, voltage).current;
          if (comp.type === 'led') {
            var iRated = num(p.if, 0.01);
            extra.brightness = clamp(current / (iRated * 2), 0, 1);
            extra.color = p.color || '紅';
            extra.forwardVoltage = num(p.vf, 2.0);
          }
          break;
        }
        case 'zener-lite': {
          voltage = pv(0) - pv(1);
          var zc = zenerCurrent(comp, voltage);
          current = zc.current;
          extra.breakdown = !!zc.breakdown;
          extra.zenerVoltage = num(p.vz, 5.1);
          break;
        }
        case 'bjtNPN': {
          var vbe = pv(1) - pv(2);
          var vce = pv(0) - pv(2);
          var bc = bjtCurrents(comp, vbe, vce);
          voltage = vce;
          current = bc.ic;
          extra.vbe = vbe;
          extra.vce = vce;
          extra.ib = bc.ib;
          extra.ic = bc.ic;
          extra.ie = bc.ie;
          extra.beta = bc.beta;
          extra.region = vbe < 0.4 ? '截止區' : (vce < 0.3 ? '飽和區' : '主動區');
          break;
        }
        case 'mosfetN-lite': {
          var vgs = pv(1) - pv(2);
          var vds = pv(0) - pv(2);
          var mc = mosfetCurrents(comp, vgs, vds);
          voltage = vds;
          current = mc.id;
          extra.vgs = vgs;
          extra.vds = vds;
          extra.id = mc.id;
          extra.region = mc.region;
          extra.thresholdVoltage = num(p.vth, 1.0);
          break;
        }
        case 'switch':
        case 'pushButton': {
          voltage = pv(0) - pv(1);
          current = voltage / switchResistance(comp);
          extra.closed = isSwitchClosed(comp);
          break;
        }
        case 'potentiometer': {
          var totalR = Math.max(num(comp.value, 10000), 1);
          var pos = clamp(num(p.position, 0.5), 0, 1);
          var r1 = Math.max(totalR * pos, 0.1);
          var r2 = Math.max(totalR * (1 - pos), 0.1);
          voltage = pv(0) - pv(2);
          current = (pv(0) - pv(1)) / r1;
          extra.position = pos;
          extra.r1 = r1;
          extra.r2 = r2;
          extra.wiperVoltage = pv(1);
          extra.wiperCurrent = current - (pv(1) - pv(2)) / r2;
          break;
        }
        case 'opamp-lite': {
          voltage = pv(0);
          current = solution.branchCurrents[comp.id] || 0;
          extra.outputVoltage = pv(0);
          extra.outputCurrent = -current;
          extra.differentialInput = pv(1) - pv(2);
          extra.saturated = !!(solution.opampClamp && solution.opampClamp[comp.id] !== undefined);
          extra.gain = num(p.gain, 100000);
          break;
        }
        case 'andGate': case 'orGate': case 'nandGate': case 'norGate':
        case 'xorGate': case 'xnorGate': case 'notGate': case 'bufferGate': {
          var inCount = (comp.type === 'notGate' || comp.type === 'bufferGate') ? 1 : 2;
          var vccG = num(p.vcc, 5);
          var logicOut = solution.digital[comp.id] ? 1 : 0;
          voltage = pv(inCount);
          current = 0.1 * (voltage - (logicOut ? vccG : 0));
          extra.logicOutput = logicOut;
          extra.logicInputs = [];
          for (var gi = 0; gi < inCount; gi++) {
            extra.logicInputs.push(pv(gi) > vccG / 2 ? 1 : 0);
          }
          break;
        }
        case 'dFlipFlop-lite': {
          var vccF = num(p.vcc, 5);
          var q = solution.digital[comp.id] ? 1 : 0;
          voltage = pv(2);
          current = 0.1 * (voltage - (q ? vccF : 0));
          extra.q = q;
          extra.qbar = q ? 0 : 1;
          extra.clock = pv(0) > vccF / 2 ? 1 : 0;
          extra.d = pv(1) > vccF / 2 ? 1 : 0;
          break;
        }
        case 'timer555': {
          var info = timerSupply(comp, built, voltages);
          var outHigh = solution.digital[comp.id] ? 1 : 0;
          var target = outHigh ? Math.max(info.supply - 1.5, info.supply * 0.8) : 0.1;
          voltage = pv(4) - info.vGnd;
          current = 0.1 * (voltage - target);
          extra.outputState = outHigh;
          extra.supplyVoltage = info.supply;
          extra.triggerVoltage = pv(2) - info.vGnd;
          extra.thresholdVoltage = pv(3) - info.vGnd;
          extra.dischargeActive = !outHigh;
          break;
        }
        case 'lamp': {
          voltage = pv(0) - pv(1);
          current = voltage / lampResistance(comp);
          var ratedP = num(p.ratedPower, 2.4);
          extra.brightness = clamp(Math.abs(voltage * current) / ratedP, 0, 1);
          break;
        }
        case 'motor-lite':
        case 'speaker-lite': {
          voltage = pv(0) - pv(1);
          var rLoad = Math.max(num(p.resistance, num(comp.value, 10)), 0.01);
          var lLoad = Math.max(num(p.inductance, 0), 0);
          if (solution.initial) {
            current = num(saved.loadI, num(p.initialCurrent, 0));
          } else if (solution.dt && lLoad > 0) {
            var lDt2 = lLoad / solution.dt;
            var gLoad = 1 / (rLoad + lDt2);
            var iPrevLoad = num(saved.loadI, num(p.initialCurrent, 0));
            current = gLoad * voltage + gLoad * lDt2 * iPrevLoad;
          } else current = voltage / rLoad;
          if (comp.type === 'motor-lite') {
            extra.speedRpm = current * num(p.rpmPerAmp, 1000);
            extra.direction = current > 1e-9 ? '正轉' : (current < -1e-9 ? '反轉' : '停止');
          } else {
            extra.level = clamp(Math.abs(current) / 0.5, 0, 1);
          }
          break;
        }
        case 'probe': {
          voltage = pv(0);
          current = voltage * 1e-10;
          extra.measuredVoltage = voltage;
          break;
        }
        default:
          break;
      }
      var result = {
        voltage: voltage,
        current: current,
        power: voltage * current,
        pinVoltages: pinVoltages
      };
      keysOf(extra).forEach(function (k) { result[k] = extra[k]; });
      results[comp.id] = result;
    });
    return results;
  }

  /* 安全檢查：依求解結果產生警告（示意門檻） */
  function safetyWarnings(circuit, componentResults, solution) {
    var warnings = [];
    circuit.components.forEach(function (comp) {
      var r = componentResults[comp.id];
      if (!r) return;
      var p = comp.params || {};
      if (comp.type === 'led' && r.current > num(p.maxCurrent, 0.02)) {
        warnings.push({
          componentId: comp.id, level: 'warning',
          message: comp.id + ' LED 電流 ' + formatCurrent(r.current) +
            ' 超過建議上限 ' + formatCurrent(num(p.maxCurrent, 0.02)) + '，可能燒毀（示意）'
        });
      }
      if (comp.type === 'diode' && r.current > num(p.maxCurrent, 1)) {
        warnings.push({
          componentId: comp.id, level: 'warning',
          message: comp.id + ' 二極體電流 ' + formatCurrent(r.current) + ' 過大（示意）'
        });
      }
      if (comp.type === 'resistor' && Math.abs(r.power) > num(p.rating, 0.25)) {
        warnings.push({
          componentId: comp.id, level: 'warning',
          message: comp.id + ' 電阻功率 ' + formatPower(Math.abs(r.power)) +
            ' 超過額定 ' + formatPower(num(p.rating, 0.25)) + '（示意）'
        });
      }
      if (comp.type === 'capacitor' && Math.abs(r.voltage) > num(p.rating, 25)) {
        warnings.push({
          componentId: comp.id, level: 'warning',
          message: comp.id + ' 電容電壓 ' + formatVoltage(r.voltage) +
            ' 超過耐壓 ' + formatVoltage(num(p.rating, 25)) + '（示意）'
        });
      }
      if (comp.type === 'voltageSource' && Math.abs(r.current) > 10) {
        warnings.push({
          componentId: comp.id, level: 'warning',
          message: comp.id + ' 電壓源電流 ' + formatCurrent(Math.abs(r.current)) +
            ' 異常大，可能短路（示意）'
        });
      }
      if (comp.type === 'bjtNPN' && r.ic > num(p.maxCurrent, 0.5)) {
        warnings.push({
          componentId: comp.id, level: 'warning',
          message: comp.id + ' 集極電流 ' + formatCurrent(r.ic) + ' 過大（示意）'
        });
      }
      if (comp.type === 'opamp-lite' && r.saturated) {
        warnings.push({
          componentId: comp.id, level: 'info',
          message: comp.id + ' 運算放大器輸出飽和於 ' + formatVoltage(r.outputVoltage)
        });
      }
      if (comp.type === 'lamp' && r.brightness > 1) {
        warnings.push({
          componentId: comp.id, level: 'warning',
          message: comp.id + ' 燈泡超功率運作（示意）'
        });
      }
    });
    if (solution && solution.warnings) {
      solution.warnings.forEach(function (w) {
        warnings.push({ level: 'info', message: w });
      });
    }
    return warnings;
  }

  /* solveDC(circuit, opts)：直流工作點分析。
   * 電容視為開路、電感視為串聯電阻短路；交流源取 t=opts.time（預設 0）瞬時值。
   * 回傳 {ok, nodeVoltages, branchCurrents, componentResults, nets,
   *       netOfPin, warnings, iterations, converged, error?} */
  function solveDC(circuit, opts) {
    opts = opts || {};
    var issues = validateCircuit(circuit).filter(function (i) {
      return i.level === 'error';
    });
    if (issues.length && !opts.ignoreValidation) {
      return { ok: false, error: issues[0].message, issues: issues };
    }
    var solution = solveCircuitInternal(circuit, {
      time: num(opts.time, 0),
      dt: null,
      state: opts.state || circuit.state || {},
      digital: opts.digital || null,
      prevVoltages: opts.prevVoltages || null,
      updateDigital: true,
      maxIterations: opts.maxIterations
    });
    if (!solution.ok) {
      return {
        ok: false, error: solution.error,
        nodeVoltages: {}, branchCurrents: {}, componentResults: {},
        warnings: solution.warnings || []
      };
    }
    var results = componentResultsFor(circuit, solution);
    return {
      ok: true,
      nodeVoltages: solution.nodeVoltages,
      voltagesByNet: solution.voltagesByNet,
      branchCurrents: solution.branchCurrents,
      componentResults: results,
      nets: solution.built.nets,
      netOfPin: solution.built.netOfPin,
      digital: solution.digital,
      warnings: safetyWarnings(circuit, results, solution),
      iterations: solution.iterations,
      converged: solution.converged,
      time: solution.time
    };
  }

  /* 取得某元件腳位的電壓（直流解） */
  function pinVoltageDC(circuit, dcResult, compRef, pin) {
    var comp = resolveComponent(circuit, compRef);
    if (!comp || !dcResult || !dcResult.ok) return null;
    var idx = pinIndexOf(comp, pin);
    if (idx < 0) return null;
    var netId = dcResult.netOfPin[pinKey(comp.id, idx)];
    return dcResult.nodeVoltages[netId];
  }

  /* ============================================================
   * 7. 暫態分析（Backward Euler）
   * ============================================================ */

  function normalizeProbe(circuit, built, probe) {
    /* probe 形式：netId 數字、"net:3"、compId、"compId:current"、
     * "compId:pinName"、{net}、{componentId, quantity}、{componentId, pin} */
    if (typeof probe === 'number') {
      return { key: 'net:' + probe, kind: 'net', netId: probe };
    }
    if (probe && typeof probe === 'object') {
      if (probe.net !== undefined) {
        return { key: 'net:' + probe.net, kind: 'net', netId: probe.net };
      }
      var compObj = resolveComponent(circuit, probe.componentId || probe.component);
      if (compObj) {
        if (probe.pin !== undefined) {
          var pIdx = pinIndexOf(compObj, probe.pin);
          return {
            key: compObj.id + ':' + pinNameOf(compObj, pIdx),
            kind: 'pin', componentId: compObj.id, pinIndex: pIdx
          };
        }
        var q = probe.quantity || 'voltage';
        return {
          key: compObj.id + (q === 'voltage' ? '' : ':' + q),
          kind: 'component', componentId: compObj.id, quantity: q
        };
      }
      return null;
    }
    var text = String(probe);
    if (text.indexOf('net:') === 0) {
      var netId = parseInt(text.slice(4), 10);
      return { key: text, kind: 'net', netId: netId };
    }
    var colon = text.indexOf(':');
    if (colon > 0) {
      var compId = text.slice(0, colon);
      var suffix = text.slice(colon + 1);
      var comp = findComponent(circuit, compId);
      if (!comp) return null;
      if (suffix === 'current' || suffix === 'power' || suffix === 'voltage') {
        return { key: text, kind: 'component', componentId: compId, quantity: suffix };
      }
      var idx = pinIndexOf(comp, suffix);
      if (idx >= 0) {
        return { key: text, kind: 'pin', componentId: compId, pinIndex: idx };
      }
      return { key: text, kind: 'component', componentId: compId, quantity: suffix };
    }
    if (findComponent(circuit, text)) {
      return { key: text, kind: 'component', componentId: text, quantity: 'voltage' };
    }
    var asNet = parseInt(text, 10);
    if (!isNaN(asNet) && String(asNet) === text) {
      return { key: 'net:' + asNet, kind: 'net', netId: asNet };
    }
    return null;
  }

  function probeValue(probeDef, circuit, solution, componentResults) {
    if (probeDef.kind === 'net') {
      return netVoltage(solution.voltagesByNet, probeDef.netId);
    }
    if (probeDef.kind === 'pin') {
      var comp = findComponent(circuit, probeDef.componentId);
      return pinVoltage(comp, probeDef.pinIndex, solution.built, solution.voltagesByNet);
    }
    var result = componentResults[probeDef.componentId];
    if (!result) return 0;
    var value = result[probeDef.quantity];
    return isNum(value) ? value : 0;
  }

  /* simulateTransient(circuit, {tStop, dt, probes, maxSteps, initialState})
   * - 電容/電感以 Backward Euler 伴隨模型推進；
   * - 數位元件（邏輯閘/555）狀態以一個時間步延遲更新；
   * - D 正反器以 clk 上升緣偵測鎖存 d；
   * - 不修改原電路的 state，回傳 finalState 供續跑。
   * 回傳 {ok, time:[], series:{key:[]}, dt, steps, warnings, finalState,
   *       finalVoltages, adjustedDt?} */
  function simulateTransient(circuit, opts) {
    opts = opts || {};
    var tStop = num(opts.tStop, 0.01);
    if (!(tStop > 0)) {
      return { ok: false, error: 'tStop 必須為正數', time: [], series: {} };
    }
    var maxSteps = Math.min(num(opts.maxSteps, 50000), 200000);
    var dt = num(opts.dt, tStop / 1000);
    var adjustedDt = false;
    if (!(dt > 0)) dt = tStop / 1000;
    var steps = Math.ceil(tStop / dt);
    if (steps > maxSteps) {
      steps = maxSteps;
      dt = tStop / steps;
      adjustedDt = true;
    }
    var built = buildNets(circuit);
    var probeDefs = [];
    (opts.probes || []).forEach(function (probe) {
      var def = normalizeProbe(circuit, built, probe);
      if (def) probeDefs.push(def);
    });
    var state = deepClone(opts.initialState || circuit.state || {});
    var digital = initialDigitalState(circuit, state);
    var time = [];
    var series = {};
    probeDefs.forEach(function (def) { series[def.key] = []; });
    var warnings = [];
    if (adjustedDt) {
      warnings.push('步數超過上限，dt 已自動調整為 ' + dt.toExponential(3) + ' s');
    }

    /* 初始條件求解：電容等效電壓源、電感等效電流源 */
    var solution = solveCircuitInternal(circuit, {
      built: built, time: 0, dt: null, initial: true,
      state: state, digital: digital, updateDigital: false
    });
    if (!solution.ok) {
      return { ok: false, error: solution.error, time: [], series: {}, warnings: warnings };
    }
    var prevVoltages = solution.voltagesByNet;
    var prevClock = {};
    circuit.components.forEach(function (comp) {
      if (comp.type === 'dFlipFlop-lite') {
        var vcc = num(comp.params.vcc, 5);
        prevClock[comp.id] = pinVoltage(comp, 0, built, prevVoltages) > vcc / 2 ? 1 : 0;
      }
    });
    function record(t, sol) {
      time.push(t);
      if (probeDefs.length) {
        var results = componentResultsFor(circuit, sol);
        probeDefs.forEach(function (def) {
          series[def.key].push(probeValue(def, circuit, sol, results));
        });
      }
    }
    record(0, solution);
    var nonConvergedSteps = 0;

    for (var step = 1; step <= steps; step++) {
      var t = step * dt;
      solution = solveCircuitInternal(circuit, {
        built: built, time: t, dt: dt, initial: false,
        state: state, digital: digital,
        prevVoltages: prevVoltages, updateDigital: false
      });
      if (!solution.ok) {
        return {
          ok: false, error: solution.error + '（t=' + t + '）',
          time: time, series: series, dt: dt, steps: step - 1,
          warnings: warnings
        };
      }
      var voltages = solution.voltagesByNet;
      /* 更新儲能元件狀態 */
      circuit.components.forEach(function (comp) {
        if (!state[comp.id]) state[comp.id] = {};
        var saved = state[comp.id];
        if (comp.type === 'capacitor') {
          saved.capV = pinVoltage(comp, 0, built, voltages) -
                       pinVoltage(comp, 1, built, voltages);
        } else if (comp.type === 'inductor') {
          var rs = Math.max(num(comp.params.seriesResistance, 0.1), 0.001);
          var lDt = num(comp.value, 1e-3) / dt;
          var gL = 1 / (rs + lDt);
          var vL = pinVoltage(comp, 0, built, voltages) -
                   pinVoltage(comp, 1, built, voltages);
          var iPrev = saved.indI !== undefined ? saved.indI
            : num(comp.params.initialCurrent, 0);
          saved.indI = gL * vL + gL * lDt * iPrev;
        } else if (comp.type === 'motor-lite' || comp.type === 'speaker-lite') {
          var rLoad = Math.max(num(comp.params.resistance, num(comp.value, 10)), 0.01);
          var lLoad = Math.max(num(comp.params.inductance, 0), 0);
          var vLoad = pinVoltage(comp, 0, built, voltages) -
                      pinVoltage(comp, 1, built, voltages);
          if (lLoad > 0) {
            var lDt2 = lLoad / dt;
            var gLoad = 1 / (rLoad + lDt2);
            var iPrevLoad = num(saved.loadI, num(comp.params.initialCurrent, 0));
            saved.loadI = gLoad * vLoad + gLoad * lDt2 * iPrevLoad;
          } else {
            saved.loadI = vLoad / rLoad;
          }
        }
      });
      record(t, solution);
      /* 數位狀態以一步延遲更新（傳播延遲示意） */
      digital = computeDigitalState(circuit, built, voltages, digital);
      /* D 正反器邊緣偵測 */
      circuit.components.forEach(function (comp) {
        if (comp.type !== 'dFlipFlop-lite') return;
        var vcc = num(comp.params.vcc, 5);
        var clkNow = pinVoltage(comp, 0, built, voltages) > vcc / 2 ? 1 : 0;
        if (prevClock[comp.id] === 0 && clkNow === 1) {
          digital[comp.id] = pinVoltage(comp, 1, built, voltages) > vcc / 2 ? 1 : 0;
        }
        prevClock[comp.id] = clkNow;
      });
      prevVoltages = voltages;
      if (!solution.converged) nonConvergedSteps++;
    }

    if (nonConvergedSteps > 0) {
      warnings.push('有 ' + nonConvergedSteps + ' 個時間步 Newton 疊代未完全收斂，該處結果為近似值（示意）');
    }
    /* 將數位狀態寫回 finalState 供續跑 */
    keysOf(digital).forEach(function (id) {
      if (!state[id]) state[id] = {};
      var comp = findComponent(circuit, id);
      if (!comp) return;
      if (comp.type === 'dFlipFlop-lite') state[id].q = digital[id];
      else if (comp.type === 'timer555') state[id].out = digital[id];
      else state[id].logic = digital[id];
    });

    var finalResults = componentResultsFor(circuit, solution);
    return {
      ok: true,
      time: time,
      series: series,
      dt: dt,
      steps: steps,
      tStop: tStop,
      adjustedDt: adjustedDt,
      warnings: warnings,
      finalState: state,
      finalVoltages: solution.nodeVoltages,
      finalComponentResults: finalResults,
      digital: digital,
      nets: built.nets,
      netOfPin: built.netOfPin
    };
  }

  /* 波形量測工具（作用於暫態 series） */
  function seriesStats(values) {
    if (!values || !values.length) return null;
    var min = Infinity, max = -Infinity, sum = 0, sumSq = 0;
    values.forEach(function (v) {
      if (v < min) min = v;
      if (v > max) max = v;
      sum += v;
      sumSq += v * v;
    });
    var mean = sum / values.length;
    return {
      min: min, max: max,
      peakToPeak: max - min,
      mean: mean,
      rms: Math.sqrt(sumSq / values.length),
      count: values.length,
      first: values[0],
      last: values[values.length - 1]
    };
  }

  function countThresholdCrossings(time, values, threshold, direction) {
    var crossings = [];
    for (var i = 1; i < values.length; i++) {
      var before = values[i - 1] - threshold;
      var after = values[i] - threshold;
      var rising = before < 0 && after >= 0;
      var falling = before > 0 && after <= 0;
      if ((direction === 'rising' && rising) ||
          (direction === 'falling' && falling) ||
          (!direction && (rising || falling))) {
        var span = values[i] - values[i - 1];
        var frac = span !== 0 ? (threshold - values[i - 1]) / span : 0;
        crossings.push(time[i - 1] + frac * (time[i] - time[i - 1]));
      }
    }
    return crossings;
  }

  function measureFrequency(time, values) {
    var stats = seriesStats(values);
    if (!stats || stats.peakToPeak === 0) {
      return { frequency: 0, period: Infinity, crossings: 0 };
    }
    var mid = (stats.max + stats.min) / 2;
    var rising = countThresholdCrossings(time, values, mid, 'rising');
    if (rising.length < 2) {
      return { frequency: 0, period: Infinity, crossings: rising.length };
    }
    var period = (rising[rising.length - 1] - rising[0]) / (rising.length - 1);
    return {
      frequency: period > 0 ? 1 / period : 0,
      period: period,
      crossings: rising.length,
      threshold: mid
    };
  }

  function measureDutyCycle(time, values, threshold) {
    var stats = seriesStats(values);
    if (!stats) return 0;
    var level = threshold !== undefined ? threshold : (stats.max + stats.min) / 2;
    var highTime = 0;
    for (var i = 1; i < values.length; i++) {
      if (values[i] > level) highTime += time[i] - time[i - 1];
    }
    var total = time[time.length - 1] - time[0];
    return total > 0 ? highTime / total : 0;
  }

  function measureRiseTime(time, values) {
    var stats = seriesStats(values);
    if (!stats || stats.peakToPeak === 0) return null;
    var low = stats.min + 0.1 * stats.peakToPeak;
    var high = stats.min + 0.9 * stats.peakToPeak;
    var tLow = countThresholdCrossings(time, values, low, 'rising')[0];
    var tHigh = countThresholdCrossings(time, values, high, 'rising')[0];
    if (tLow === undefined || tHigh === undefined) return null;
    return tHigh - tLow;
  }

  /* 將暫態結果轉為 CSV（供匯出至試算表等） */
  function transientToCsv(result) {
    if (!result || !result.ok) return '';
    var keys = keysOf(result.series);
    var lines = ['time,' + keys.join(',')];
    for (var i = 0; i < result.time.length; i++) {
      var row = [result.time[i].toExponential(6)];
      keys.forEach(function (key) {
        row.push(Number(result.series[key][i]).toPrecision(8));
      });
      lines.push(row.join(','));
    }
    return lines.join('\n');
  }

  /* ============================================================
   * 8. AC 小訊號分析（複數 MNA，線性化於直流工作點）
   * ============================================================ */

  /* solveAC(circuit, frequency)：回傳各節點電壓相量（magnitude/phase）。
   * 電容導納 jωC、電感 1/(jωL+Rs)；二極體以工作點小訊號電導 gd 代替；
   * 電壓源以 amplitude/phase 為相量（dc 源視為短路），電流源同理（dc 開路）。 */
  function solveAC(circuit, frequency) {
    var freq = num(frequency, 1000);
    if (!(freq > 0)) return { ok: false, error: '頻率必須為正數' };
    var omega = 2 * Math.PI * freq;
    var built = buildNets(circuit);
    var dc = solveDC(circuit, { ignoreValidation: true });
    var dcVoltages = dc.ok ? dc.voltagesByNet : [];
    var digital = dc.ok ? dc.digital : initialDigitalState(circuit, circuit.state || {});
    var nodeCount = 0;
    built.nets.forEach(function (net) { if (net.id > 0) nodeCount++; });
    var branchComps = [];
    circuit.components.forEach(function (comp) {
      if (comp.type === 'voltageSource' || comp.type === 'opamp-lite') {
        branchComps.push(comp.id);
      }
    });
    var size = nodeCount + branchComps.length;
    var A = [], b = [], i;
    for (i = 0; i < size; i++) {
      var row = [];
      for (var j = 0; j < size; j++) row.push(cx(0, 0));
      A.push(row);
      b.push(cx(0, 0));
    }
    var branchIndex = {};
    branchComps.forEach(function (id, idx) { branchIndex[id] = nodeCount + idx; });
    function idx(netId) { return netId > 0 ? netId - 1 : -1; }
    function stampY(net1, net2, y) {
      var i1 = idx(net1), i2 = idx(net2);
      if (i1 >= 0) A[i1][i1] = cxAdd(A[i1][i1], y);
      if (i2 >= 0) A[i2][i2] = cxAdd(A[i2][i2], y);
      if (i1 >= 0 && i2 >= 0) {
        A[i1][i2] = cxSub(A[i1][i2], y);
        A[i2][i1] = cxSub(A[i2][i1], y);
      }
    }
    function stampIcx(fromNet, toNet, current) {
      var i1 = idx(fromNet), i2 = idx(toNet);
      if (i1 >= 0) b[i1] = cxSub(b[i1], current);
      if (i2 >= 0) b[i2] = cxAdd(b[i2], current);
    }
    function stampBranch(comp, plusNet, minusNet, value, gain, ctrlP, ctrlN) {
      var bi = branchIndex[comp.id];
      var iP = idx(plusNet), iM = idx(minusNet);
      if (iP >= 0) { A[iP][bi] = cxAdd(A[iP][bi], cx(1, 0)); A[bi][iP] = cxAdd(A[bi][iP], cx(1, 0)); }
      if (iM >= 0) { A[iM][bi] = cxSub(A[iM][bi], cx(1, 0)); A[bi][iM] = cxSub(A[bi][iM], cx(1, 0)); }
      if (gain) {
        var iCP = idx(ctrlP), iCN = idx(ctrlN);
        if (iCP >= 0) A[bi][iCP] = cxSub(A[bi][iCP], cx(gain, 0));
        if (iCN >= 0) A[bi][iCN] = cxAdd(A[bi][iCN], cx(gain, 0));
      }
      b[bi] = cxAdd(b[bi], value);
    }
    built.nets.forEach(function (net) {
      if (net.id > 0) A[net.id - 1][net.id - 1] = cxAdd(A[net.id - 1][net.id - 1], cx(GMIN, 0));
    });
    function sourcePhasor(comp) {
      var p = comp.params || {};
      if (!p.waveform || p.waveform === 'dc') return cx(0, 0);
      var amp = p.amplitude !== undefined ? p.amplitude : num(comp.value, 0);
      /* sine 波形以餘弦相量參考：sin(x)=cos(x−90°) */
      var phase = num(p.phase, 0) - 90;
      return cxFromPolar(amp, phase);
    }
    circuit.components.forEach(function (comp) {
      var def = COMPONENT_TYPES[comp.type];
      if (!def) return;
      var nets = def.pins.map(function (pinName, pinIdx) {
        return pinNet(comp, pinIdx, built);
      });
      var p = comp.params || {};
      switch (comp.type) {
        case 'resistor':
          stampY(nets[0], nets[1], cx(1 / Math.max(num(comp.value, 1000), 1e-9), 0));
          break;
        case 'capacitor':
          stampY(nets[0], nets[1], cx(0, omega * num(comp.value, 1e-6)));
          break;
        case 'inductor': {
          var z = cx(Math.max(num(p.seriesResistance, 0.1), 0.001),
                     omega * num(comp.value, 1e-3));
          stampY(nets[0], nets[1], cxDiv(cx(1, 0), z));
          break;
        }
        case 'voltageSource':
          stampBranch(comp, nets[0], nets[1], sourcePhasor(comp), 0);
          break;
        case 'currentSource':
          stampIcx(nets[0], nets[1], sourcePhasor(comp));
          break;
        case 'diode': case 'led': case 'zener-lite': {
          var vd = netVoltage(dcVoltages, nets[0]) - netVoltage(dcVoltages, nets[1]);
          var gd = comp.type === 'zener-lite'
            ? zenerCurrent(comp, vd).conductance
            : diodeCurrent(comp, vd).conductance;
          stampY(nets[0], nets[1], cx(Math.max(gd, 1e-12), 0));
          break;
        }
        case 'bjtNPN': {
          var vbe = netVoltage(dcVoltages, nets[1]) - netVoltage(dcVoltages, nets[2]);
          var vce = netVoltage(dcVoltages, nets[0]) - netVoltage(dcVoltages, nets[2]);
          var bc = bjtCurrents(comp, vbe, vce);
          stampY(nets[1], nets[2], cx(Math.max(bc.gbe, 1e-12), 0));
          var iC = idx(nets[0]), iE = idx(nets[2]), iB = idx(nets[1]);
          if (iC >= 0 && iB >= 0) A[iC][iB] = cxAdd(A[iC][iB], cx(bc.gm, 0));
          if (iC >= 0 && iE >= 0) A[iC][iE] = cxSub(A[iC][iE], cx(bc.gm, 0));
          if (iE >= 0 && iB >= 0) A[iE][iB] = cxSub(A[iE][iB], cx(bc.gm, 0));
          if (iE >= 0 && iE >= 0) A[iE][iE] = cxAdd(A[iE][iE], cx(bc.gm, 0));
          stampY(nets[0], nets[2], cx(Math.max(bc.gce, 1e-12), 0));
          break;
        }
        case 'mosfetN-lite': {
          var vgs = netVoltage(dcVoltages, nets[1]) - netVoltage(dcVoltages, nets[2]);
          var vds = netVoltage(dcVoltages, nets[0]) - netVoltage(dcVoltages, nets[2]);
          var mc = mosfetCurrents(comp, vgs, vds);
          stampY(nets[1], nets[2], cx(1e-10, 0));
          var iD = idx(nets[0]), iS = idx(nets[2]), iG = idx(nets[1]);
          if (iD >= 0 && iG >= 0) A[iD][iG] = cxAdd(A[iD][iG], cx(mc.gm, 0));
          if (iD >= 0 && iS >= 0) A[iD][iS] = cxSub(A[iD][iS], cx(mc.gm, 0));
          if (iS >= 0 && iG >= 0) A[iS][iG] = cxSub(A[iS][iG], cx(mc.gm, 0));
          if (iS >= 0) A[iS][iS] = cxAdd(A[iS][iS], cx(mc.gm, 0));
          stampY(nets[0], nets[2], cx(Math.max(mc.gds, 1e-12), 0));
          break;
        }
        case 'switch': case 'pushButton':
          stampY(nets[0], nets[1], cx(1 / switchResistance(comp), 0));
          break;
        case 'potentiometer': {
          var totalR = Math.max(num(comp.value, 10000), 1);
          var pos = clamp(num(p.position, 0.5), 0, 1);
          stampY(nets[0], nets[1], cx(1 / Math.max(totalR * pos, 0.1), 0));
          stampY(nets[1], nets[2], cx(1 / Math.max(totalR * (1 - pos), 0.1), 0));
          break;
        }
        case 'opamp-lite':
          stampY(nets[1], 0, cx(1e-9, 0));
          stampY(nets[2], 0, cx(1e-9, 0));
          stampBranch(comp, nets[0], 0, cx(0, 0), num(p.gain, 100000), nets[1], nets[2]);
          break;
        case 'lamp':
          stampY(nets[0], nets[1], cx(1 / lampResistance(comp), 0));
          break;
        case 'motor-lite': case 'speaker-lite': {
          var zLoad = cx(Math.max(num(p.resistance, num(comp.value, 10)), 0.01),
                         omega * num(p.inductance, 0));
          stampY(nets[0], nets[1], cxDiv(cx(1, 0), zLoad));
          break;
        }
        case 'probe':
          stampY(nets[0], 0, cx(1e-10, 0));
          break;
        default: {
          /* 數位元件輸出視為交流地（10Ω），輸入高阻抗 */
          if (isGateType(comp.type)) {
            var inCount = (comp.type === 'notGate' || comp.type === 'bufferGate') ? 1 : 2;
            for (var gi = 0; gi < inCount; gi++) stampY(nets[gi], 0, cx(1e-6, 0));
            stampY(nets[inCount], 0, cx(0.1, 0));
          }
          break;
        }
      }
    });
    if (size === 0) return { ok: true, frequency: freq, nodeVoltages: { 0: { re: 0, im: 0, magnitude: 0, phaseDeg: 0 } } };
    var x = gaussianSolveComplex(A, b);
    if (!x) return { ok: false, error: 'AC 方程組奇異' };
    var nodeVoltages = {};
    built.nets.forEach(function (net) {
      var phasor = net.id === 0 ? cx(0, 0) : x[net.id - 1];
      nodeVoltages[net.id] = {
        re: phasor.re, im: phasor.im,
        magnitude: cxAbs(phasor),
        phaseDeg: cxPhaseDeg(phasor)
      };
    });
    var branchCurrents = {};
    keysOf(branchIndex).forEach(function (id) {
      var phasor = x[branchIndex[id]];
      branchCurrents[id] = {
        re: phasor.re, im: phasor.im,
        magnitude: cxAbs(phasor), phaseDeg: cxPhaseDeg(phasor)
      };
    });
    return {
      ok: true,
      frequency: freq,
      omega: omega,
      nodeVoltages: nodeVoltages,
      branchCurrents: branchCurrents,
      nets: built.nets,
      netOfPin: built.netOfPin,
      digital: digital
    };
  }

  /* Bode 掃描：對指定節點在對數頻率軸上取樣增益/相位 */
  function bodeSweep(circuit, probeNet, fStart, fStop, points) {
    points = Math.max(2, Math.min(points || 50, 500));
    var frequencies = [], magnitudeDb = [], phaseDeg = [], magnitude = [];
    var logStart = Math.log10(Math.max(fStart, 1e-3));
    var logStop = Math.log10(Math.max(fStop, fStart * 10));
    for (var i = 0; i < points; i++) {
      var freq = Math.pow(10, logStart + (logStop - logStart) * i / (points - 1));
      var result = solveAC(circuit, freq);
      frequencies.push(freq);
      if (result.ok && result.nodeVoltages[probeNet]) {
        var mag = result.nodeVoltages[probeNet].magnitude;
        magnitude.push(mag);
        magnitudeDb.push(mag > 0 ? 20 * Math.log10(mag) : -200);
        phaseDeg.push(result.nodeVoltages[probeNet].phaseDeg);
      } else {
        magnitude.push(0);
        magnitudeDb.push(-200);
        phaseDeg.push(0);
      }
    }
    return {
      frequencies: frequencies, magnitude: magnitude,
      magnitudeDb: magnitudeDb, phaseDeg: phaseDeg, probeNet: probeNet
    };
  }

  /* 找 -3dB 截止頻率（由 Bode 資料線性內插，示意） */
  function findCutoffFrequency(bode) {
    if (!bode || !bode.magnitudeDb.length) return null;
    var passband = Math.max.apply(null, bode.magnitudeDb);
    var target = passband - 3.0103;
    for (var i = 1; i < bode.magnitudeDb.length; i++) {
      var a = bode.magnitudeDb[i - 1], b = bode.magnitudeDb[i];
      if ((a >= target && b <= target) || (a <= target && b >= target)) {
        var frac = b !== a ? (target - a) / (b - a) : 0;
        var logF = Math.log10(bode.frequencies[i - 1]) +
          frac * (Math.log10(bode.frequencies[i]) - Math.log10(bode.frequencies[i - 1]));
        return Math.pow(10, logF);
      }
    }
    return null;
  }

  /* ============================================================
   * 9. 分析與設計輔助公式
   * ============================================================ */

  function parallelResistance(resistances) {
    var g = 0;
    resistances.forEach(function (r) { if (r > 0) g += 1 / r; });
    return g > 0 ? 1 / g : Infinity;
  }
  function seriesResistance(resistances) {
    return resistances.reduce(function (sum, r) { return sum + r; }, 0);
  }
  function parallelCapacitance(caps) {
    return caps.reduce(function (sum, c) { return sum + c; }, 0);
  }
  function seriesCapacitance(caps) {
    var inv = 0;
    caps.forEach(function (c) { if (c > 0) inv += 1 / c; });
    return inv > 0 ? 1 / inv : 0;
  }
  function seriesInductance(inductors) {
    return inductors.reduce(function (sum, l) { return sum + l; }, 0);
  }
  function parallelInductance(inductors) {
    var inv = 0;
    inductors.forEach(function (l) { if (l > 0) inv += 1 / l; });
    return inv > 0 ? 1 / inv : 0;
  }

  function voltageDividerCalc(vIn, r1, r2) {
    var total = r1 + r2;
    var vOut = total > 0 ? vIn * r2 / total : 0;
    var current = total > 0 ? vIn / total : 0;
    return {
      vOut: vOut, current: current,
      ratio: total > 0 ? r2 / total : 0,
      powerR1: current * current * r1,
      powerR2: current * current * r2,
      theveninResistance: parallelResistance([r1, r2])
    };
  }

  function ledSeriesResistor(vSupply, vForward, iForward) {
    if (!(iForward > 0)) return { resistance: Infinity, error: '電流必須為正數' };
    var drop = vSupply - vForward;
    if (drop <= 0) {
      return { resistance: 0, error: '電源電壓不足以點亮 LED（Vs ≤ Vf）' };
    }
    var r = drop / iForward;
    return {
      resistance: r,
      nearestE12: nearestStandardValue(r, 'E12'),
      nearestE24: nearestStandardValue(r, 'E24'),
      resistorPower: drop * iForward,
      recommendedRating: drop * iForward * 2
    };
  }

  function rcTimeConstant(r, c) {
    var tau = r * c;
    return {
      tau: tau,
      cutoffFrequency: tau > 0 ? 1 / (2 * Math.PI * tau) : Infinity,
      riseTime1090: 2.2 * tau,
      settleTime99: 4.6 * tau
    };
  }

  function rlTimeConstant(r, l) {
    var tau = r > 0 ? l / r : Infinity;
    return {
      tau: tau,
      cutoffFrequency: tau > 0 && isFinite(tau) ? 1 / (2 * Math.PI * tau) : 0
    };
  }

  function resonantFrequency(l, c) {
    if (!(l > 0) || !(c > 0)) return { frequency: 0, omega: 0, period: Infinity };
    var omega = 1 / Math.sqrt(l * c);
    return {
      frequency: omega / (2 * Math.PI),
      omega: omega,
      period: 2 * Math.PI / omega,
      characteristicImpedance: Math.sqrt(l / c)
    };
  }

  function lcTankAnalysis(l, c, seriesR) {
    var res = resonantFrequency(l, c);
    var q = seriesR > 0 ? res.characteristicImpedance / seriesR : Infinity;
    return {
      frequency: res.frequency,
      period: res.period,
      characteristicImpedance: res.characteristicImpedance,
      qualityFactor: q,
      bandwidth: q > 0 && isFinite(q) ? res.frequency / q : 0
    };
  }

  function rcFilterCutoff(r, c) {
    return rcTimeConstant(r, c).cutoffFrequency;
  }

  function capacitiveReactance(c, frequency) {
    return frequency > 0 && c > 0 ? 1 / (2 * Math.PI * frequency * c) : Infinity;
  }
  function inductiveReactance(l, frequency) {
    return 2 * Math.PI * frequency * l;
  }
  function impedanceMagnitude(r, x) {
    return Math.sqrt(r * r + x * x);
  }

  function opampGainCalc(config, r1, rf) {
    if (config === 'nonInverting' || config === 'non-inverting') {
      return { gain: 1 + rf / r1, config: '非反相放大器' };
    }
    if (config === 'inverting') {
      return { gain: -rf / r1, config: '反相放大器' };
    }
    if (config === 'follower' || config === 'buffer') {
      return { gain: 1, config: '電壓隨耦器' };
    }
    return { gain: NaN, error: '未知組態：' + config };
  }

  function timer555AstableCalc(rA, rB, c) {
    var tHigh = 0.693 * (rA + rB) * c;
    var tLow = 0.693 * rB * c;
    var period = tHigh + tLow;
    return {
      tHigh: tHigh, tLow: tLow, period: period,
      frequency: period > 0 ? 1 / period : 0,
      dutyCycle: period > 0 ? tHigh / period : 0
    };
  }

  function timer555MonostableCalc(r, c) {
    return { pulseWidth: 1.1 * r * c };
  }

  function transistorBaseResistor(vIn, vbe, iCollector, beta, overdrive) {
    var iBase = (iCollector / Math.max(beta, 1)) * num(overdrive, 2);
    var drop = vIn - num(vbe, 0.7);
    return {
      baseCurrent: iBase,
      resistance: iBase > 0 ? drop / iBase : Infinity,
      nearestE12: iBase > 0 ? nearestStandardValue(drop / iBase, 'E12') : null
    };
  }

  function powerCheck(voltage, current, rating) {
    var power = Math.abs(voltage * current);
    return {
      power: power,
      rating: rating,
      loadPercent: rating > 0 ? power / rating * 100 : Infinity,
      safe: power <= rating,
      message: power <= rating ? '功率在額定範圍內' : '功率超過額定值（示意）'
    };
  }

  /* E 系列標準阻值 */
  var E_SERIES = {
    E6: [1.0, 1.5, 2.2, 3.3, 4.7, 6.8],
    E12: [1.0, 1.2, 1.5, 1.8, 2.2, 2.7, 3.3, 3.9, 4.7, 5.6, 6.8, 8.2],
    E24: [1.0, 1.1, 1.2, 1.3, 1.5, 1.6, 1.8, 2.0, 2.2, 2.4, 2.7, 3.0,
          3.3, 3.6, 3.9, 4.3, 4.7, 5.1, 5.6, 6.2, 6.8, 7.5, 8.2, 9.1]
  };

  function nearestStandardValue(value, seriesName) {
    if (!(value > 0)) return value;
    var series = E_SERIES[seriesName] || E_SERIES.E12;
    var decade = Math.pow(10, Math.floor(Math.log10(value)));
    var best = null, bestError = Infinity;
    [-1, 0, 1].forEach(function (shift) {
      series.forEach(function (mantissa) {
        var candidate = mantissa * decade * Math.pow(10, shift);
        var error = Math.abs(Math.log(candidate / value));
        if (error < bestError) { bestError = error; best = candidate; }
      });
    });
    return best;
  }

  /* 電阻色碼 */
  var RESISTOR_COLORS = [
    { name: '黑', digit: 0 }, { name: '棕', digit: 1 }, { name: '紅', digit: 2 },
    { name: '橙', digit: 3 }, { name: '黃', digit: 4 }, { name: '綠', digit: 5 },
    { name: '藍', digit: 6 }, { name: '紫', digit: 7 }, { name: '灰', digit: 8 },
    { name: '白', digit: 9 }
  ];

  function resistorColorCode(value, bands) {
    bands = bands || 4;
    if (!(value > 0)) return null;
    var digits = bands === 5 ? 3 : 2;
    var exponent = Math.floor(Math.log10(value)) - (digits - 1);
    var mantissa = Math.round(value / Math.pow(10, exponent));
    if (mantissa >= Math.pow(10, digits)) { mantissa /= 10; exponent++; }
    var digitList = String(padLeft(mantissa, digits, '0')).split('').map(Number);
    var colors = digitList.map(function (d) { return RESISTOR_COLORS[d].name; });
    var multiplierName;
    if (exponent >= 0 && exponent <= 9) multiplierName = RESISTOR_COLORS[exponent].name;
    else if (exponent === -1) multiplierName = '金';
    else if (exponent === -2) multiplierName = '銀';
    else multiplierName = '（超出色碼範圍）';
    colors.push(multiplierName);
    colors.push('金'); /* ±5% 誤差 */
    return { bands: colors, mantissa: mantissa, exponent: exponent, tolerance: '±5%' };
  }

  function decodeResistorColors(colors) {
    var nameToDigit = {};
    RESISTOR_COLORS.forEach(function (c) { nameToDigit[c.name] = c.digit; });
    if (!colors || colors.length < 3) return null;
    var digitCount = colors.length >= 5 ? 3 : 2;
    var mantissa = 0;
    for (var i = 0; i < digitCount; i++) {
      if (nameToDigit[colors[i]] === undefined) return null;
      mantissa = mantissa * 10 + nameToDigit[colors[i]];
    }
    var multColor = colors[digitCount];
    var exponent;
    if (multColor === '金') exponent = -1;
    else if (multColor === '銀') exponent = -2;
    else exponent = nameToDigit[multColor];
    if (exponent === undefined) return null;
    return mantissa * Math.pow(10, exponent);
  }

  /* 等效電阻：以測試電流源注入 netA→netB，量測電壓差（獨立源保留，
   * 故結果為含源網路的增量等效電阻，示意）。 */
  function equivalentResistance(circuit, netA, netB, opts) {
    opts = opts || {};
    var testCurrent = num(opts.testCurrent, 0.001);
    var base = solveCircuitInternal(circuit, {
      time: num(opts.time, 0), state: circuit.state || {}, updateDigital: true
    });
    if (!base.ok) return { ok: false, error: base.error };
    var withTest = solveCircuitInternal(circuit, {
      time: num(opts.time, 0), state: circuit.state || {},
      digital: base.digital, prevVoltages: base.voltagesByNet,
      updateDigital: false,
      extraCurrent: { fromNet: netA, toNet: netB, value: testCurrent }
    });
    if (!withTest.ok) return { ok: false, error: withTest.error };
    var vBase = netVoltage(base.voltagesByNet, netA) - netVoltage(base.voltagesByNet, netB);
    var vTest = netVoltage(withTest.voltagesByNet, netA) -
                netVoltage(withTest.voltagesByNet, netB);
    /* 測試電流由 netA 流向 netB（經測試源），使 V(netA) 下降，故取負號 */
    var resistance = (vBase - vTest) / testCurrent;
    return {
      ok: true,
      resistance: resistance,
      openCircuitVoltage: vBase,
      testCurrent: testCurrent,
      note: '以測試電流源量測之增量等效電阻（示意）'
    };
  }

  /* 戴維寧等效（lite）：Vth = 開路電壓，Rth = 等效電阻，
   * In = Vth/Rth 為諾頓短路電流。 */
  function theveninLite(circuit, netA, netB) {
    var equiv = equivalentResistance(circuit, netA, netB);
    if (!equiv.ok) return equiv;
    var rth = equiv.resistance;
    return {
      ok: true,
      vThevenin: equiv.openCircuitVoltage,
      rThevenin: rth,
      iNorton: rth !== 0 && isFinite(rth) ? equiv.openCircuitVoltage / rth : Infinity,
      note: '戴維寧等效（lite，示意）'
    };
  }

  function maxPowerTransfer(vThevenin, rThevenin) {
    return {
      loadResistance: rThevenin,
      maxPower: rThevenin > 0 ? vThevenin * vThevenin / (4 * rThevenin) : Infinity,
      loadVoltage: vThevenin / 2,
      efficiency: 0.5
    };
  }

  /* ============================================================
   * 10. 數位邏輯評估與真值表
   * ============================================================ */

  /* evaluateLogic(circuit, inputs)：純數位評估邏輯閘網路。
   * inputs 為 {compId: 0/1}，可指定電壓源/開關/按鈕的邏輯值，
   * 或直接指定某閘輸出（覆寫）。未指定的電源依其電壓 > 2.5V 判斷。
   * 回傳 {values:{compId:0/1}, netValues:{netId:0/1}, iterations, stable} */
  function evaluateLogic(circuit, inputs) {
    inputs = inputs || {};
    var built = buildNets(circuit);
    var netValues = {};
    built.nets.forEach(function (net) {
      netValues[net.id] = net.isGround ? 0 : null;
    });
    var values = {};
    /* 先放入已知來源 */
    circuit.components.forEach(function (comp) {
      if (has(inputs, comp.id)) {
        values[comp.id] = inputs[comp.id] ? 1 : 0;
      } else if (comp.type === 'voltageSource') {
        values[comp.id] = sourceValueAt(comp, 0) > 2.5 ? 1 : 0;
      } else if (comp.type === 'ground') {
        values[comp.id] = 0;
      }
    });
    function driveNet(netId, value) {
      if (netValues[netId] === null || netValues[netId] === undefined) {
        netValues[netId] = value;
        return true;
      }
      return false;
    }
    /* 來源元件驅動其輸出網路 */
    circuit.components.forEach(function (comp) {
      if (values[comp.id] === undefined) return;
      if (comp.type === 'voltageSource') {
        driveNet(pinNet(comp, 0, built), values[comp.id]);
        driveNet(pinNet(comp, 1, built), 0);
      } else if (comp.type === 'ground') {
        driveNet(pinNet(comp, 0, built), 0);
      }
    });
    /* 開關/按鈕：導通時兩端同值（傳遞） */
    var stable = false;
    var iterations = 0;
    for (var iter = 0; iter < 100; iter++) {
      iterations = iter + 1;
      var changed = false;
      circuit.components.forEach(function (comp) {
        if ((comp.type === 'switch' || comp.type === 'pushButton') &&
            isSwitchClosed(comp)) {
          var na = pinNet(comp, 0, built), nb = pinNet(comp, 1, built);
          if (netValues[na] !== null && netValues[nb] === null) {
            netValues[nb] = netValues[na]; changed = true;
          } else if (netValues[nb] !== null && netValues[na] === null) {
            netValues[na] = netValues[nb]; changed = true;
          }
        }
        if (isGateType(comp.type)) {
          var inCount = (comp.type === 'notGate' || comp.type === 'bufferGate') ? 1 : 2;
          var gateInputs = [];
          var allKnown = true;
          for (var gi = 0; gi < inCount; gi++) {
            var v = netValues[pinNet(comp, gi, built)];
            if (v === null || v === undefined) { allKnown = false; v = 0; }
            gateInputs.push(v);
          }
          var out = has(inputs, comp.id)
            ? (inputs[comp.id] ? 1 : 0)
            : gateFunction(comp.type, gateInputs);
          if (values[comp.id] !== out) { values[comp.id] = out; changed = true; }
          if (driveNet(pinNet(comp, inCount, built), out)) changed = true;
          else if (netValues[pinNet(comp, inCount, built)] !== out && allKnown) {
            /* 輸出網路被其他來源驅動為不同值：更新（組合邏輯收斂用） */
            if (iter < 50) {
              netValues[pinNet(comp, inCount, built)] = out;
              changed = true;
            }
          }
        }
        if (comp.type === 'dFlipFlop-lite') {
          var q = has(inputs, comp.id) ? (inputs[comp.id] ? 1 : 0)
            : (comp.params.initialQ ? 1 : 0);
          values[comp.id] = q;
          if (driveNet(pinNet(comp, 2, built), q)) changed = true;
          if (driveNet(pinNet(comp, 3, built), q ? 0 : 1)) changed = true;
        }
      });
      if (!changed) { stable = true; break; }
    }
    /* 未知網路預設為 0 並標記 */
    var unknownNets = [];
    built.nets.forEach(function (net) {
      if (netValues[net.id] === null || netValues[net.id] === undefined) {
        unknownNets.push(net.id);
        netValues[net.id] = 0;
      }
    });
    return {
      values: values,
      netValues: netValues,
      iterations: iterations,
      stable: stable,
      unknownNets: unknownNets
    };
  }

  /* truthTable 支援三種形式：
   * 1. truthTable('xorGate') 或 truthTable('XOR', 2)
   * 2. truthTable(function(inputs){...}, inputCount)
   * 3. truthTable('A AND B') 布林運算式字串
   * 回傳 {variables:[...], rows:[{inputs:[...], output}]} */
  function truthTable(source, inputCount) {
    var fn = null;
    var variables = null;
    if (typeof source === 'function') {
      fn = source;
      var n = inputCount || 2;
      variables = [];
      for (var i = 0; i < n; i++) variables.push(String.fromCharCode(65 + i));
    } else if (typeof source === 'string') {
      var gateType = normalizeType(source) || normalizeType(source.toLowerCase()) ||
        ({ 'AND': 'andGate', 'OR': 'orGate', 'NAND': 'nandGate', 'NOR': 'norGate',
           'XOR': 'xorGate', 'XNOR': 'xnorGate', 'NOT': 'notGate',
           'BUFFER': 'bufferGate' })[source.toUpperCase()];
      if (gateType && isGateType(gateType)) {
        var count = (gateType === 'notGate' || gateType === 'bufferGate')
          ? 1 : (inputCount || 2);
        variables = [];
        for (var gi = 0; gi < count; gi++) variables.push(String.fromCharCode(65 + gi));
        fn = (function (type) {
          return function (inputs) {
            if (inputs.length <= 2) return gateFunction(type, inputs);
            /* 多輸入閘：AND/OR/NAND/NOR 泛化，XOR 為奇偶校驗 */
            var result;
            if (type === 'andGate' || type === 'nandGate') {
              result = inputs.every(function (v) { return v; }) ? 1 : 0;
              if (type === 'nandGate') result = result ? 0 : 1;
            } else if (type === 'orGate' || type === 'norGate') {
              result = inputs.some(function (v) { return v; }) ? 1 : 0;
              if (type === 'norGate') result = result ? 0 : 1;
            } else {
              result = inputs.reduce(function (acc, v) { return acc ^ v; }, 0);
              if (type === 'xnorGate') result = result ? 0 : 1;
            }
            return result;
          };
        })(gateType);
      } else {
        var parsed = parseBooleanExpression(source);
        variables = parsed.variables;
        fn = function (inputs) {
          var env = {};
          variables.forEach(function (name, idx) { env[name] = inputs[idx]; });
          return evaluateBoolean(parsed.ast, env);
        };
      }
    }
    if (!fn) throw new Error('truthTable：無法辨識的來源');
    var total = Math.pow(2, variables.length);
    if (total > 4096) throw new Error('truthTable：變數過多（上限 12）');
    var rows = [];
    for (var row = 0; row < total; row++) {
      var inputs = [];
      for (var bit = variables.length - 1; bit >= 0; bit--) {
        inputs.push((row >> bit) & 1);
      }
      rows.push({ inputs: inputs, output: fn(inputs) ? 1 : 0 });
    }
    return { variables: variables, rows: rows };
  }

  function truthTableToText(table) {
    var header = table.variables.join(' ') + ' | Y';
    var lines = [header, header.replace(/[^|]/g, '-')];
    table.rows.forEach(function (row) {
      lines.push(row.inputs.join(' ') + ' | ' + row.output);
    });
    return lines.join('\n');
  }

  /* ============================================================
   * 11. 布林運算式解析 / 評估 / 化簡
   * 支援：AND OR NOT XOR NAND NOR XNOR、&& || ! ^ & | ~、括號、
   * 變數（英文字母開頭）、常數 0/1、後綴 ' 表示 NOT（如 A'）。
   * 優先序：NOT > AND > XOR > OR。
   * ============================================================ */

  function tokenizeBoolean(text) {
    var tokens = [];
    var i = 0;
    var keywords = ['AND', 'OR', 'NOT', 'XOR', 'NAND', 'NOR', 'XNOR'];
    while (i < text.length) {
      var ch = text[i];
      if (ch === ' ' || ch === '\t' || ch === '\n') { i++; continue; }
      if (ch === '(' || ch === ')') { tokens.push({ type: ch }); i++; continue; }
      if (ch === "'") { tokens.push({ type: 'POSTFIX_NOT' }); i++; continue; }
      if (ch === '!' || ch === '~') { tokens.push({ type: 'NOT' }); i++; continue; }
      if (ch === '&') {
        tokens.push({ type: 'AND' });
        i += text[i + 1] === '&' ? 2 : 1;
        continue;
      }
      if (ch === '|') {
        tokens.push({ type: 'OR' });
        i += text[i + 1] === '|' ? 2 : 1;
        continue;
      }
      if (ch === '^') { tokens.push({ type: 'XOR' }); i++; continue; }
      if (ch === '0' || ch === '1') {
        tokens.push({ type: 'CONST', value: Number(ch) });
        i++;
        continue;
      }
      if (/[A-Za-z_]/.test(ch)) {
        var word = '';
        while (i < text.length && /[A-Za-z0-9_]/.test(text[i])) {
          word += text[i];
          i++;
        }
        var upper = word.toUpperCase();
        if (keywords.indexOf(upper) >= 0 && word === upper || keywords.indexOf(upper) >= 0 && word.length > 1) {
          tokens.push({ type: upper });
        } else {
          tokens.push({ type: 'VAR', name: word });
        }
        continue;
      }
      throw new Error('布林運算式：無法辨識的字元「' + ch + '」');
    }
    return tokens;
  }

  function parseBooleanExpression(text) {
    if (typeof text !== 'string' || !text.trim()) {
      throw new Error('布林運算式不可為空');
    }
    var tokens = tokenizeBoolean(text);
    var pos = 0;
    var variables = [];
    function peek() { return tokens[pos]; }
    function consume(type) {
      if (peek() && peek().type === type) { pos++; return true; }
      return false;
    }
    function parseOr() {
      var left = parseXor();
      while (peek() && (peek().type === 'OR' || peek().type === 'NOR')) {
        var op = tokens[pos++].type;
        var right = parseXor();
        left = { op: op, left: left, right: right };
      }
      return left;
    }
    function parseXor() {
      var left = parseAnd();
      while (peek() && (peek().type === 'XOR' || peek().type === 'XNOR')) {
        var op = tokens[pos++].type;
        var right = parseAnd();
        left = { op: op, left: left, right: right };
      }
      return left;
    }
    function parseAnd() {
      var left = parseUnary();
      while (true) {
        if (peek() && (peek().type === 'AND' || peek().type === 'NAND')) {
          var op = tokens[pos++].type;
          var right = parseUnary();
          left = { op: op, left: left, right: right };
        } else if (peek() && (peek().type === 'VAR' || peek().type === '(' ||
                   peek().type === 'NOT' || peek().type === 'CONST')) {
          /* 隱含 AND：AB 表示 A AND B（僅當相鄰運算元出現） */
          var rightImplicit = parseUnary();
          left = { op: 'AND', left: left, right: rightImplicit };
        } else break;
      }
      return left;
    }
    function parseUnary() {
      if (consume('NOT')) {
        return { op: 'NOT', operand: parseUnary() };
      }
      var node = parsePrimary();
      while (consume('POSTFIX_NOT')) {
        node = { op: 'NOT', operand: node };
      }
      return node;
    }
    function parsePrimary() {
      var token = peek();
      if (!token) throw new Error('布林運算式不完整');
      if (token.type === '(') {
        pos++;
        var inner = parseOr();
        if (!consume(')')) throw new Error('布林運算式：缺少右括號');
        return inner;
      }
      if (token.type === 'CONST') {
        pos++;
        return { op: 'CONST', value: token.value };
      }
      if (token.type === 'VAR') {
        pos++;
        if (variables.indexOf(token.name) < 0) variables.push(token.name);
        return { op: 'VAR', name: token.name };
      }
      throw new Error('布林運算式：非預期的符號 ' + token.type);
    }
    var ast = parseOr();
    if (pos < tokens.length) {
      throw new Error('布林運算式：尾端有多餘符號');
    }
    variables.sort();
    return { ast: ast, variables: variables, source: text };
  }

  function evaluateBoolean(node, env) {
    env = env || {};
    switch (node.op) {
      case 'CONST': return node.value ? 1 : 0;
      case 'VAR': return env[node.name] ? 1 : 0;
      case 'NOT': return evaluateBoolean(node.operand, env) ? 0 : 1;
      case 'AND':
        return (evaluateBoolean(node.left, env) && evaluateBoolean(node.right, env)) ? 1 : 0;
      case 'OR':
        return (evaluateBoolean(node.left, env) || evaluateBoolean(node.right, env)) ? 1 : 0;
      case 'XOR':
        return evaluateBoolean(node.left, env) ^ evaluateBoolean(node.right, env);
      case 'NAND':
        return (evaluateBoolean(node.left, env) && evaluateBoolean(node.right, env)) ? 0 : 1;
      case 'NOR':
        return (evaluateBoolean(node.left, env) || evaluateBoolean(node.right, env)) ? 0 : 1;
      case 'XNOR':
        return (evaluateBoolean(node.left, env) ^ evaluateBoolean(node.right, env)) ? 0 : 1;
      default:
        throw new Error('未知布林運算子：' + node.op);
    }
  }

  function evaluateBooleanExpression(text, env) {
    var parsed = parseBooleanExpression(text);
    return evaluateBoolean(parsed.ast, env);
  }

  function booleanToString(node) {
    switch (node.op) {
      case 'CONST': return String(node.value);
      case 'VAR': return node.name;
      case 'NOT': return 'NOT ' + wrapBoolean(node.operand);
      default:
        return wrapBoolean(node.left) + ' ' + node.op + ' ' + wrapBoolean(node.right);
    }
  }
  function wrapBoolean(node) {
    if (node.op === 'VAR' || node.op === 'CONST') return booleanToString(node);
    return '(' + booleanToString(node) + ')';
  }

  function mintermsOfExpression(text) {
    var table = truthTable(text);
    var minterms = [], maxterms = [];
    table.rows.forEach(function (row, idx) {
      if (row.output) minterms.push(idx);
      else maxterms.push(idx);
    });
    return { variables: table.variables, minterms: minterms, maxterms: maxterms };
  }

  /* Quine-McCluskey 化簡（lite，上限 6 變數）：
   * 由最小項求質蘊涵項，再以貪婪覆蓋選取（示意化簡）。 */
  function simplifyBoolean(text) {
    var parsed = parseBooleanExpression(text);
    var variables = parsed.variables;
    if (variables.length > 6) {
      return { ok: false, error: '變數超過 6 個，化簡-lite 不支援', variables: variables };
    }
    var info = mintermsOfExpression(text);
    var minterms = info.minterms;
    if (minterms.length === 0) {
      return { ok: true, expression: '0', variables: variables, minterms: [] };
    }
    if (minterms.length === Math.pow(2, variables.length)) {
      return { ok: true, expression: '1', variables: variables, minterms: minterms };
    }
    var n = variables.length;
    function termBits(value) {
      var bits = [];
      for (var i = n - 1; i >= 0; i--) bits.push((value >> i) & 1);
      return bits;
    }
    /* 項以字串表示，如 "10-1"（- 為 don't care） */
    var current = {};
    minterms.forEach(function (m) { current[termBits(m).join('')] = [m]; });
    var primeImplicants = {};
    while (true) {
      var terms = keysOf(current);
      var combined = {};
      var used = {};
      for (var i = 0; i < terms.length; i++) {
        for (var j = i + 1; j < terms.length; j++) {
          var a = terms[i], b = terms[j];
          var diffPos = -1, diffCount = 0;
          for (var k = 0; k < n; k++) {
            if (a[k] !== b[k]) { diffCount++; diffPos = k; }
          }
          if (diffCount === 1 && a[diffPos] !== '-' && b[diffPos] !== '-') {
            var merged = a.slice(0, diffPos) + '-' + a.slice(diffPos + 1);
            combined[merged] = (current[a] || []).concat(current[b] || []);
            used[a] = true;
            used[b] = true;
          }
        }
      }
      terms.forEach(function (term) {
        if (!used[term]) primeImplicants[term] = current[term];
      });
      if (keysOf(combined).length === 0) break;
      current = combined;
    }
    /* 貪婪覆蓋：先選必要質蘊涵項，再補齊未覆蓋最小項 */
    var uncovered = {};
    minterms.forEach(function (m) { uncovered[m] = true; });
    var chosen = [];
    var primeTerms = keysOf(primeImplicants);
    var progress = true;
    while (keysOf(uncovered).length > 0 && progress) {
      progress = false;
      /* 找只被一個質蘊涵項覆蓋的最小項 */
      var essential = null;
      keysOf(uncovered).forEach(function (mKey) {
        var covering = primeTerms.filter(function (term) {
          return chosen.indexOf(term) < 0 &&
            primeImplicants[term].indexOf(Number(mKey)) >= 0;
        });
        if (covering.length === 1) essential = covering[0];
      });
      var pick = essential;
      if (!pick) {
        var bestCover = 0;
        primeTerms.forEach(function (term) {
          if (chosen.indexOf(term) >= 0) return;
          var cover = primeImplicants[term].filter(function (m) {
            return uncovered[m];
          }).length;
          if (cover > bestCover) { bestCover = cover; pick = term; }
        });
      }
      if (pick) {
        chosen.push(pick);
        primeImplicants[pick].forEach(function (m) { delete uncovered[m]; });
        progress = true;
      }
    }
    function termToExpression(term) {
      var parts = [];
      for (var i = 0; i < n; i++) {
        if (term[i] === '1') parts.push(variables[i]);
        else if (term[i] === '0') parts.push('NOT ' + variables[i]);
      }
      if (parts.length === 0) return '1';
      return parts.length === 1 ? parts[0] : '(' + parts.join(' AND ') + ')';
    }
    return {
      ok: true,
      expression: chosen.map(termToExpression).join(' OR '),
      variables: variables,
      minterms: minterms,
      primeImplicants: primeTerms,
      chosenTerms: chosen
    };
  }

  /* 由真值表反推 SOP 運算式 */
  function sumOfProducts(variables, minterms) {
    var n = variables.length;
    if (minterms.length === 0) return '0';
    return minterms.map(function (m) {
      var parts = [];
      for (var i = 0; i < n; i++) {
        var bit = (m >> (n - 1 - i)) & 1;
        parts.push(bit ? variables[i] : 'NOT ' + variables[i]);
      }
      return '(' + parts.join(' AND ') + ')';
    }).join(' OR ');
  }

  /* ============================================================
   * 12. 預設電路（presets）
   * 每個 builder 回傳 {circuit, description, suggestedProbes,
   * suggestedTransient?}；suggestedProbes 為探棒字串陣列。
   * ============================================================ */

  function presetResult(circuit, description, suggestedProbes, suggestedTransient) {
    return {
      circuit: circuit,
      name: circuit.name,
      description: description,
      suggestedProbes: suggestedProbes || [],
      suggestedTransient: suggestedTransient || null
    };
  }

  function buildVoltageDivider() {
    var c = createCircuit('電壓分壓器');
    var vs = addComponent(c, 'voltageSource', 0, 0, { value: 10, label: 'Vs' });
    var r1 = addComponent(c, 'resistor', 4, -2, { value: 1000 });
    var r2 = addComponent(c, 'resistor', 4, 2, { value: 1000 });
    var gnd = addComponent(c, 'ground', 0, 4);
    var probe = addComponent(c, 'probe', 8, 0, { label: 'Vout' });
    connect(c, vs, 'plus', r1, 'a');
    connect(c, r1, 'b', r2, 'a');
    connect(c, r2, 'b', vs, 'minus');
    connect(c, vs, 'minus', gnd, 'gnd');
    connect(c, probe, 'in', r2, 'a');
    return presetResult(c,
      '10V 經兩顆 1kΩ 電阻分壓，中點輸出 5V。改變 R1/R2 可觀察分壓比與負載效應。',
      [probe.id, r1.id + ':current']);
  }

  function buildRcLowPass() {
    var c = createCircuit('RC 低通濾波器');
    var vs = addComponent(c, 'voltageSource', 0, 0, {
      value: 5, label: 'Vin',
      params: { waveform: 'sine', amplitude: 5, frequency: 159, offset: 0 }
    });
    var r = addComponent(c, 'resistor', 4, 0, { value: 1000 });
    var cap = addComponent(c, 'capacitor', 8, 2, { value: 1e-6 });
    var gnd = addComponent(c, 'ground', 0, 4);
    var probe = addComponent(c, 'probe', 8, -2, { label: 'Vout' });
    connect(c, vs, 'plus', r, 'a');
    connect(c, r, 'b', cap, 'a');
    connect(c, cap, 'b', vs, 'minus');
    connect(c, vs, 'minus', gnd, 'gnd');
    connect(c, probe, 'in', cap, 'a');
    return presetResult(c,
      'R=1kΩ、C=1µF，截止頻率約 159Hz。輸入 159Hz 正弦波時輸出衰減約 −3dB、相位落後 45°；也可用 AC 分析掃描 Bode 圖。',
      [probe.id, cap.id],
      { tStop: 0.02, dt: 0.00002 });
  }

  function buildRlCircuit() {
    var c = createCircuit('RL 電路');
    var vs = addComponent(c, 'voltageSource', 0, 0, { value: 10, label: 'Vs' });
    var r = addComponent(c, 'resistor', 4, 0, { value: 100 });
    var ind = addComponent(c, 'inductor', 8, 2, {
      value: 0.1, params: { seriesResistance: 1 }
    });
    var gnd = addComponent(c, 'ground', 0, 4);
    var probe = addComponent(c, 'probe', 8, -2, { label: 'VL' });
    connect(c, vs, 'plus', r, 'a');
    connect(c, r, 'b', ind, 'a');
    connect(c, ind, 'b', vs, 'minus');
    connect(c, vs, 'minus', gnd, 'gnd');
    connect(c, probe, 'in', ind, 'a');
    return presetResult(c,
      '10V 驅動 100Ω 與 100mH 電感，時間常數 τ=L/R≈1ms；暫態中電流指數上升至約 0.1A。',
      [probe.id, ind.id + ':current'],
      { tStop: 0.005, dt: 0.000005 });
  }

  function buildBridgeRectifier() {
    var c = createCircuit('橋式整流器');
    var vs = addComponent(c, 'voltageSource', 0, 0, {
      value: 10, label: 'AC',
      params: { waveform: 'sine', amplitude: 10, frequency: 50, offset: 0 }
    });
    var d1 = addComponent(c, 'diode', 6, -3, { label: 'D1' });
    var d2 = addComponent(c, 'diode', 6, 3, { label: 'D2' });
    var d3 = addComponent(c, 'diode', 10, -3, { label: 'D3' });
    var d4 = addComponent(c, 'diode', 10, 3, { label: 'D4' });
    var cap = addComponent(c, 'capacitor', 14, 0, { value: 100e-6 });
    var load = addComponent(c, 'resistor', 18, 0, { value: 1000, label: '負載' });
    var gnd = addComponent(c, 'ground', 14, 4);
    var probe = addComponent(c, 'probe', 18, -3, { label: 'Vout' });
    /* AC 兩端接橋的左右節點（d1/d2 交點與 d3/d4 交點）；
     * 上方共同陰極為正輸出，下方共同陽極為負輸出（接地）。 */
    connect(c, vs, 'plus', d1, 'anode');
    connect(c, vs, 'plus', d2, 'cathode');
    connect(c, vs, 'minus', d3, 'anode');
    connect(c, vs, 'minus', d4, 'cathode');
    connect(c, d1, 'cathode', d3, 'cathode');
    connect(c, d2, 'anode', d4, 'anode');
    connect(c, d1, 'cathode', cap, 'a');
    connect(c, cap, 'b', d2, 'anode');
    connect(c, cap, 'a', load, 'a');
    connect(c, load, 'b', cap, 'b');
    connect(c, cap, 'b', gnd, 'gnd');
    connect(c, probe, 'in', cap, 'a');
    return presetResult(c,
      '10V/50Hz 交流經四顆二極體全波整流，100µF 電容濾波後供給 1kΩ 負載，輸出約 8~9V 直流帶漣波（示意）。',
      [probe.id, load.id + ':current'],
      { tStop: 0.1, dt: 0.00005 });
  }

  function buildLedDriver() {
    var c = createCircuit('LED 驅動電路');
    var vs = addComponent(c, 'voltageSource', 0, 0, { value: 5, label: 'Vcc' });
    var sw = addComponent(c, 'switch', 3, 0, { params: { closed: true } });
    var r = addComponent(c, 'resistor', 6, 0, { value: 220 });
    var led = addComponent(c, 'led', 10, 0, {
      params: { vf: 2.0, if: 0.01, color: '紅' }
    });
    var gnd = addComponent(c, 'ground', 10, 4);
    connect(c, vs, 'plus', sw, 'a');
    connect(c, sw, 'b', r, 'a');
    connect(c, r, 'b', led, 'anode');
    connect(c, led, 'cathode', vs, 'minus');
    connect(c, vs, 'minus', gnd, 'gnd');
    return presetResult(c,
      '5V 經開關與 220Ω 限流電阻驅動紅色 LED（Vf≈2V），電流約 13mA。試著把電阻改小，觀察過電流警告。',
      [led.id, led.id + ':current']);
  }

  function buildTransistorSwitch() {
    var c = createCircuit('電晶體開關');
    var vcc = addComponent(c, 'voltageSource', 0, -4, { value: 12, label: 'Vcc' });
    var vin = addComponent(c, 'voltageSource', 0, 2, { value: 5, label: 'Vin' });
    var rb = addComponent(c, 'resistor', 4, 2, { value: 10000, label: 'Rb' });
    var q = addComponent(c, 'bjtNPN', 8, 0, { params: { beta: 100 } });
    var rc = addComponent(c, 'resistor', 8, -4, { value: 1000, label: 'Rc' });
    var gnd = addComponent(c, 'ground', 4, 5);
    var probe = addComponent(c, 'probe', 12, -2, { label: 'Vc' });
    connect(c, vcc, 'plus', rc, 'a');
    connect(c, rc, 'b', q, 'c');
    connect(c, vin, 'plus', rb, 'a');
    connect(c, rb, 'b', q, 'b');
    connect(c, q, 'e', vcc, 'minus');
    connect(c, q, 'e', vin, 'minus');
    connect(c, q, 'e', gnd, 'gnd');
    connect(c, probe, 'in', q, 'c');
    return presetResult(c,
      'NPN 電晶體開關（Ebers-Moll-lite 示意）：Vin=5V 經 10kΩ 驅動基極，集極經 1kΩ 接 12V，電晶體飽和使 Vc 降至約 0.2V；Vin 改 0V 則截止、Vc≈12V。',
      [probe.id, q.id + ':current']);
  }

  function buildOpampAmplifier() {
    var c = createCircuit('非反相放大器');
    var vin = addComponent(c, 'voltageSource', 0, 2, { value: 0.5, label: 'Vin' });
    var op = addComponent(c, 'opamp-lite', 8, 0, {
      params: { gain: 1000000, vcc: 15, vee: -15 }
    });
    var r1 = addComponent(c, 'resistor', 8, 4, { value: 1000, label: 'R1' });
    var rf = addComponent(c, 'resistor', 12, -3, { value: 10000, label: 'Rf' });
    var load = addComponent(c, 'resistor', 14, 2, { value: 10000, label: '負載' });
    var gnd = addComponent(c, 'ground', 4, 5);
    var probe = addComponent(c, 'probe', 14, -2, { label: 'Vout' });
    connect(c, vin, 'plus', op, 'inPlus');
    connect(c, vin, 'minus', gnd, 'gnd');
    connect(c, op, 'inMinus', r1, 'a');
    connect(c, r1, 'b', gnd, 'gnd');
    connect(c, op, 'out', rf, 'a');
    connect(c, rf, 'b', op, 'inMinus');
    connect(c, op, 'out', load, 'a');
    connect(c, load, 'b', gnd, 'gnd');
    connect(c, probe, 'in', op, 'out');
    return presetResult(c,
      '理想運算放大器（VCVS 示意）非反相組態：增益 = 1 + Rf/R1 = 11，Vin=0.5V 時 Vout=5.5V。輸入加大至超過電源軌將飽和於 ±15V。',
      [probe.id, op.id]);
  }

  function buildLogicAdder(full) {
    var c = createCircuit(full ? '全加器' : '半加器');
    var a = addComponent(c, 'voltageSource', 0, -4, { value: 5, label: 'A' });
    var b = addComponent(c, 'voltageSource', 0, 0, { value: 5, label: 'B' });
    var gnd = addComponent(c, 'ground', 0, 6);
    connect(c, a, 'minus', gnd, 'gnd');
    connect(c, b, 'minus', gnd, 'gnd');
    var xor1 = addComponent(c, 'xorGate', 6, -2, { label: 'XOR1' });
    var and1 = addComponent(c, 'andGate', 6, 2, { label: 'AND1' });
    connect(c, a, 'plus', xor1, 'in1');
    connect(c, b, 'plus', xor1, 'in2');
    connect(c, a, 'plus', and1, 'in1');
    connect(c, b, 'plus', and1, 'in2');
    if (!full) {
      var probeSum = addComponent(c, 'probe', 11, -2, { label: 'Sum' });
      var probeCarry = addComponent(c, 'probe', 11, 2, { label: 'Carry' });
      connect(c, probeSum, 'in', xor1, 'out');
      connect(c, probeCarry, 'in', and1, 'out');
      return presetResult(c,
        '半加器：Sum = A XOR B，Carry = A AND B。A=B=1 時 Sum=0、Carry=1。改 A/B 電壓源（5V=1、0V=0）驗證真值表。',
        [probeSum.id, probeCarry.id]);
    }
    var cin = addComponent(c, 'voltageSource', 0, 4, { value: 0, label: 'Cin' });
    connect(c, cin, 'minus', gnd, 'gnd');
    var xor2 = addComponent(c, 'xorGate', 11, -2, { label: 'XOR2' });
    var and2 = addComponent(c, 'andGate', 11, 2, { label: 'AND2' });
    var orGate = addComponent(c, 'orGate', 16, 1, { label: 'OR' });
    connect(c, xor1, 'out', xor2, 'in1');
    connect(c, cin, 'plus', xor2, 'in2');
    connect(c, xor1, 'out', and2, 'in1');
    connect(c, cin, 'plus', and2, 'in2');
    connect(c, and1, 'out', orGate, 'in1');
    connect(c, and2, 'out', orGate, 'in2');
    var probeSumF = addComponent(c, 'probe', 16, -2, { label: 'Sum' });
    var probeCout = addComponent(c, 'probe', 20, 1, { label: 'Cout' });
    connect(c, probeSumF, 'in', xor2, 'out');
    connect(c, probeCout, 'in', orGate, 'out');
    return presetResult(c,
      '全加器：Sum = A XOR B XOR Cin，Cout = (A AND B) OR (Cin AND (A XOR B))。A=B=1、Cin=0 時 Sum=0、Cout=1。',
      [probeSumF.id, probeCout.id]);
  }

  function buildTimer555Astable() {
    var c = createCircuit('555 無穩態振盪器');
    var vcc = addComponent(c, 'voltageSource', 0, -4, { value: 5, label: 'Vcc' });
    var timer = addComponent(c, 'timer555', 8, 0, { params: { vcc: 5 } });
    var ra = addComponent(c, 'resistor', 4, -4, { value: 1000, label: 'RA' });
    var rb = addComponent(c, 'resistor', 4, 0, { value: 4700, label: 'RB' });
    var cap = addComponent(c, 'capacitor', 4, 4, { value: 1e-6, label: 'C' });
    var rLed = addComponent(c, 'resistor', 13, -2, { value: 330 });
    var led = addComponent(c, 'led', 16, -2, { params: { vf: 2.0, if: 0.01 } });
    var gnd = addComponent(c, 'ground', 8, 6);
    var probe = addComponent(c, 'probe', 13, 2, { label: 'OUT' });
    connect(c, vcc, 'plus', timer, 'vcc');
    connect(c, vcc, 'plus', timer, 'rst');
    connect(c, vcc, 'plus', ra, 'a');
    connect(c, ra, 'b', timer, 'dis');
    connect(c, ra, 'b', rb, 'a');
    connect(c, rb, 'b', timer, 'thr');
    connect(c, rb, 'b', timer, 'trig');
    connect(c, rb, 'b', cap, 'a');
    connect(c, cap, 'b', gnd, 'gnd');
    connect(c, timer, 'gnd', gnd, 'gnd');
    connect(c, vcc, 'minus', gnd, 'gnd');
    connect(c, timer, 'out', rLed, 'a');
    connect(c, rLed, 'b', led, 'anode');
    connect(c, led, 'cathode', gnd, 'gnd');
    connect(c, probe, 'in', timer, 'out');
    return presetResult(c,
      '555 無穩態（行為模型示意）：RA=1kΩ、RB=4.7kΩ、C=1µF，頻率約 138Hz、工作週期約 55%，輸出驅動 LED 閃爍。以暫態分析觀察 OUT 方波與電容充放電。',
      [probe.id, cap.id],
      { tStop: 0.03, dt: 0.00001 });
  }

  function buildFlipFlopDemo() {
    var c = createCircuit('D 正反器示範');
    var clk = addComponent(c, 'voltageSource', 0, -3, {
      value: 2.5, label: 'CLK',
      params: { waveform: 'square', amplitude: 2.5, offset: 2.5, frequency: 10, duty: 0.5 }
    });
    var dSrc = addComponent(c, 'voltageSource', 0, 2, { value: 5, label: 'D' });
    var ff = addComponent(c, 'dFlipFlop-lite', 7, 0, { params: { vcc: 5, initialQ: 0 } });
    var r = addComponent(c, 'resistor', 12, -2, { value: 330 });
    var led = addComponent(c, 'led', 15, -2, { params: { vf: 2.0, if: 0.01 } });
    var gnd = addComponent(c, 'ground', 7, 5);
    var probeQ = addComponent(c, 'probe', 12, 2, { label: 'Q' });
    connect(c, clk, 'plus', ff, 'clk');
    connect(c, clk, 'minus', gnd, 'gnd');
    connect(c, dSrc, 'plus', ff, 'd');
    connect(c, dSrc, 'minus', gnd, 'gnd');
    connect(c, ff, 'q', r, 'a');
    connect(c, r, 'b', led, 'anode');
    connect(c, led, 'cathode', gnd, 'gnd');
    connect(c, probeQ, 'in', ff, 'q');
    return presetResult(c,
      'D 正反器（簡化示意）：CLK 為 10Hz 方波，D=1 時第一個上升緣後 Q 變為 1 並點亮 LED；把 D 改為 0 後 Q 於下一個上升緣清零。',
      [probeQ.id, clk.id],
      { tStop: 0.35, dt: 0.0002 });
  }

  function buildDiodeClipper() {
    var c = createCircuit('二極體截波器');
    var vs = addComponent(c, 'voltageSource', 0, 0, {
      value: 5, label: 'Vin',
      params: { waveform: 'sine', amplitude: 5, frequency: 100, offset: 0 }
    });
    var r = addComponent(c, 'resistor', 4, 0, { value: 1000 });
    var diode = addComponent(c, 'diode', 8, 2, { label: 'D1' });
    var zener = addComponent(c, 'zener-lite', 11, 2, { params: { vz: 3.3 } });
    var gnd = addComponent(c, 'ground', 8, 5);
    var probe = addComponent(c, 'probe', 11, -2, { label: 'Vout' });
    connect(c, vs, 'plus', r, 'a');
    connect(c, r, 'b', diode, 'anode');
    connect(c, diode, 'cathode', gnd, 'gnd');
    connect(c, r, 'b', zener, 'anode');
    connect(c, zener, 'cathode', gnd, 'gnd');
    connect(c, vs, 'minus', gnd, 'gnd');
    connect(c, probe, 'in', r, 'b');
    return presetResult(c,
      '並聯截波器：正半週被二極體順向鉗制於約 +0.7V，負半週 Zener 逆向崩潰鉗制於約 −3.3V（示意模型）。',
      [probe.id, vs.id],
      { tStop: 0.03, dt: 0.00001 });
  }

  function buildLcTank() {
    var c = createCircuit('LC 諧振槽路');
    var cap = addComponent(c, 'capacitor', 4, 0, {
      value: 1e-6, params: { initialVoltage: 5 }
    });
    var ind = addComponent(c, 'inductor', 8, 0, {
      value: 0.01, params: { seriesResistance: 1, initialCurrent: 0 }
    });
    var r = addComponent(c, 'resistor', 12, 0, { value: 10000, label: '負載' });
    var gnd = addComponent(c, 'ground', 8, 4);
    var probe = addComponent(c, 'probe', 12, -3, { label: 'Vtank' });
    connect(c, cap, 'a', ind, 'a');
    connect(c, cap, 'a', r, 'a');
    connect(c, cap, 'b', ind, 'b');
    connect(c, cap, 'b', r, 'b');
    connect(c, cap, 'b', gnd, 'gnd');
    connect(c, probe, 'in', cap, 'a');
    return presetResult(c,
      '並聯 LC 槽路：L=10mH、C=1µF，諧振頻率約 1592Hz；電容初始電壓 5V 激發衰減振盪，能量在電場與磁場間交換（示意）。',
      [probe.id, ind.id + ':current'],
      { tStop: 0.005, dt: 0.000001 });
  }

  function buildZenerRegulator() {
    var c = createCircuit('Zener 穩壓器');
    var vs = addComponent(c, 'voltageSource', 0, 0, { value: 12, label: 'Vin' });
    var r = addComponent(c, 'resistor', 4, 0, { value: 470 });
    var zener = addComponent(c, 'zener-lite', 8, 2, { params: { vz: 5.1, rz: 10 } });
    var load = addComponent(c, 'resistor', 12, 2, { value: 1000, label: '負載' });
    var gnd = addComponent(c, 'ground', 8, 5);
    var probe = addComponent(c, 'probe', 12, -2, { label: 'Vout' });
    connect(c, vs, 'plus', r, 'a');
    connect(c, r, 'b', zener, 'cathode');
    connect(c, zener, 'anode', gnd, 'gnd');
    connect(c, r, 'b', load, 'a');
    connect(c, load, 'b', gnd, 'gnd');
    connect(c, vs, 'minus', gnd, 'gnd');
    connect(c, probe, 'in', load, 'a');
    return presetResult(c,
      'Zener 並聯穩壓（簡化示意）：12V 經 470Ω 限流，5.1V Zener 崩潰導通將輸出穩在約 5.1V 供給 1kΩ 負載。',
      [probe.id, zener.id + ':current']);
  }

  function buildMosfetSwitch() {
    var c = createCircuit('MOSFET 開關');
    var vdd = addComponent(c, 'voltageSource', 0, -4, { value: 12, label: 'Vdd' });
    var vgs = addComponent(c, 'voltageSource', 0, 2, { value: 5, label: 'Vgs' });
    var motor = addComponent(c, 'motor-lite', 8, -4, {
      params: { resistance: 20, inductance: 0.01, ratedVoltage: 12 }
    });
    var mos = addComponent(c, 'mosfetN-lite', 8, 0, {
      params: { vth: 1.0, k: 0.2 }
    });
    var gnd = addComponent(c, 'ground', 4, 5);
    var probe = addComponent(c, 'probe', 12, -2, { label: 'Vd' });
    connect(c, vdd, 'plus', motor, 'a');
    connect(c, motor, 'b', mos, 'd');
    connect(c, vgs, 'plus', mos, 'g');
    connect(c, mos, 's', gnd, 'gnd');
    connect(c, vdd, 'minus', gnd, 'gnd');
    connect(c, vgs, 'minus', gnd, 'gnd');
    connect(c, probe, 'in', mos, 'd');
    return presetResult(c,
      'N 通道 MOSFET（平方律-lite 示意）以 Vgs=5V 驅動直流馬達；Vgs 低於門檻電壓 1V 時馬達停止。',
      [probe.id, motor.id + ':current'],
      { tStop: 0.01, dt: 0.00001 });
  }

  function buildPotentiometerDemo() {
    var c = createCircuit('可變電阻調光');
    var vs = addComponent(c, 'voltageSource', 0, 0, { value: 9, label: 'Vs' });
    var pot = addComponent(c, 'potentiometer', 5, 0, {
      value: 200, params: { position: 0.5 }
    });
    var lamp = addComponent(c, 'lamp', 10, 2, {
      params: { resistance: 60, ratedVoltage: 12, ratedPower: 2.4 }
    });
    var gnd = addComponent(c, 'ground', 5, 5);
    var probe = addComponent(c, 'probe', 10, -2, { label: 'Vwiper' });
    connect(c, vs, 'plus', pot, 'a');
    connect(c, pot, 'wiper', lamp, 'a');
    connect(c, pot, 'b', pot, 'wiper');
    connect(c, lamp, 'b', gnd, 'gnd');
    connect(c, vs, 'minus', gnd, 'gnd');
    connect(c, probe, 'in', pot, 'wiper');
    return presetResult(c,
      '200Ω 可變電阻作串聯變阻器（rheostat）控制燈泡電流；滑臂位置 params.position 0~1 調整亮度，0 最亮、1 最暗。',
      [probe.id, lamp.id]);
  }

  function buildRcCharge() {
    var c = createCircuit('RC 充電曲線');
    var vs = addComponent(c, 'voltageSource', 0, 0, { value: 5, label: 'Vs' });
    var r = addComponent(c, 'resistor', 4, 0, { value: 1000 });
    var cap = addComponent(c, 'capacitor', 8, 2, {
      value: 1e-6, params: { initialVoltage: 0 }
    });
    var gnd = addComponent(c, 'ground', 0, 4);
    var probe = addComponent(c, 'probe', 8, -2, { label: 'Vc' });
    connect(c, vs, 'plus', r, 'a');
    connect(c, r, 'b', cap, 'a');
    connect(c, cap, 'b', vs, 'minus');
    connect(c, vs, 'minus', gnd, 'gnd');
    connect(c, probe, 'in', cap, 'a');
    return presetResult(c,
      'RC 充電：τ=RC=1ms，電容電壓於 t=τ 時達電源的 63.2%，約 5τ 後視為充滿。',
      [probe.id, cap.id + ':current'],
      { tStop: 0.005, dt: 0.00001 });
  }

  var PRESETS = [
    { id: 'voltageDivider', name: '電壓分壓器', category: '基礎', build: buildVoltageDivider },
    { id: 'rcCharge', name: 'RC 充電曲線', category: '基礎', build: buildRcCharge },
    { id: 'rcLowPass', name: 'RC 低通濾波器', category: '濾波', build: buildRcLowPass },
    { id: 'rlCircuit', name: 'RL 電路', category: '基礎', build: buildRlCircuit },
    { id: 'bridgeRectifier', name: '橋式整流器', category: '電源', build: buildBridgeRectifier },
    { id: 'ledDriver', name: 'LED 驅動', category: '基礎', build: buildLedDriver },
    { id: 'transistorSwitch', name: '電晶體開關', category: '半導體', build: buildTransistorSwitch },
    { id: 'mosfetSwitch', name: 'MOSFET 開關', category: '半導體', build: buildMosfetSwitch },
    { id: 'zenerRegulator', name: 'Zener 穩壓器', category: '電源', build: buildZenerRegulator },
    { id: 'opampAmplifier', name: '非反相放大器', category: '類比', build: buildOpampAmplifier },
    { id: 'diodeClipper', name: '二極體截波器', category: '半導體', build: buildDiodeClipper },
    { id: 'lcTank', name: 'LC 諧振槽路', category: '濾波', build: buildLcTank },
    { id: 'potentiometerDemo', name: '可變電阻調光', category: '基礎', build: buildPotentiometerDemo },
    { id: 'logicHalfAdder', name: '半加器', category: '數位', build: function () { return buildLogicAdder(false); } },
    { id: 'logicFullAdder', name: '全加器', category: '數位', build: function () { return buildLogicAdder(true); } },
    { id: 'timer555Astable', name: '555 無穩態振盪器', category: '數位', build: buildTimer555Astable },
    { id: 'flipFlopDemo', name: 'D 正反器示範', category: '數位', build: buildFlipFlopDemo }
  ];

  function listPresets() {
    return PRESETS.map(function (preset) {
      return { id: preset.id, name: preset.name, category: preset.category };
    });
  }

  function buildPreset(id) {
    for (var i = 0; i < PRESETS.length; i++) {
      if (PRESETS[i].id === id) return PRESETS[i].build();
    }
    return null;
  }

  /* ============================================================
   * 13. 序列化 / VFS / 網表（netlist）
   * ============================================================ */

  var SERIALIZE_VERSION = 1;

  function serializeCircuit(circuit) {
    return JSON.stringify({
      format: 'kavalan-circuit',
      version: SERIALIZE_VERSION,
      name: circuit.name,
      nextId: circuit.nextId,
      components: circuit.components.map(function (comp) {
        return {
          id: comp.id, type: comp.type, x: comp.x, y: comp.y,
          rotation: comp.rotation, value: comp.value,
          params: deepClone(comp.params), label: comp.label || ''
        };
      }),
      wires: deepClone(circuit.wires),
      state: deepClone(circuit.state || {})
    }, null, 2);
  }

  function deserializeCircuit(json) {
    var data = typeof json === 'string' ? JSON.parse(json) : json;
    if (!data || !Array.isArray(data.components)) {
      throw new Error('電路檔案格式不正確');
    }
    var circuit = createCircuit(data.name || '未命名電路');
    data.components.forEach(function (saved) {
      var type = normalizeType(saved.type);
      if (!type) throw new Error('電路檔案含未知元件型別：' + saved.type);
      var def = COMPONENT_TYPES[type];
      var params = deepClone(def.defaultParams || {});
      if (saved.params) {
        keysOf(saved.params).forEach(function (k) { params[k] = saved.params[k]; });
      }
      circuit.components.push({
        id: saved.id,
        type: type,
        x: num(saved.x, 0),
        y: num(saved.y, 0),
        rotation: num(saved.rotation, 0),
        value: saved.value !== undefined ? saved.value : def.defaultValue,
        params: params,
        label: saved.label || ''
      });
    });
    circuit.wires = (data.wires || []).filter(function (w) {
      return findComponent(circuit, w.from.componentId) &&
             findComponent(circuit, w.to.componentId);
    }).map(function (w) {
      var fromComp = findComponent(circuit, w.from.componentId);
      var toComp = findComponent(circuit, w.to.componentId);
      return {
        id: w.id || ('W' + (circuit.nextId++)),
        from: {
          componentId: w.from.componentId,
          pinIndex: w.from.pinIndex,
          pinName: pinNameOf(fromComp, w.from.pinIndex)
        },
        to: {
          componentId: w.to.componentId,
          pinIndex: w.to.pinIndex,
          pinName: pinNameOf(toComp, w.to.pinIndex)
        }
      };
    });
    circuit.nextId = num(data.nextId, circuit.components.length + circuit.wires.length + 1);
    circuit.state = deepClone(data.state || {});
    return circuit;
  }

  /* VFS 整合（guarded：KOS.fs 不存在時回傳 ok:false，不丟例外） */
  function saveToVFS(circuit, path) {
    if (!KOS.fs || typeof KOS.fs.write !== 'function') {
      return { ok: false, error: 'VFS（KOS.fs）不可用' };
    }
    try {
      KOS.fs.write(path, serializeCircuit(circuit));
      return { ok: true, path: path };
    } catch (err) {
      return { ok: false, error: String(err && err.message || err) };
    }
  }

  function loadFromVFS(path) {
    if (!KOS.fs || typeof KOS.fs.read !== 'function') {
      return { ok: false, error: 'VFS（KOS.fs）不可用' };
    }
    try {
      var text = KOS.fs.read(path);
      return { ok: true, circuit: deserializeCircuit(text), path: path };
    } catch (err) {
      return { ok: false, error: String(err && err.message || err) };
    }
  }

  /* SPICE 風格網表匯出（lite，示意）：節點以 net 編號表示，0 為地 */
  function exportNetlist(circuit) {
    var built = buildNets(circuit);
    var lines = ['* ' + circuit.name + '（WhiskyBoss Everything 電路模擬匯出，示意）'];
    circuit.components.forEach(function (comp) {
      var def = COMPONENT_TYPES[comp.type];
      if (!def) return;
      var nets = def.pins.map(function (pinName, idx) {
        return pinNet(comp, idx, built);
      });
      var p = comp.params || {};
      switch (comp.type) {
        case 'resistor':
          lines.push(comp.id + ' ' + nets[0] + ' ' + nets[1] + ' ' + comp.value);
          break;
        case 'capacitor':
          lines.push(comp.id + ' ' + nets[0] + ' ' + nets[1] + ' ' + comp.value +
            (p.initialVoltage ? ' IC=' + p.initialVoltage : ''));
          break;
        case 'inductor':
          lines.push(comp.id + ' ' + nets[0] + ' ' + nets[1] + ' ' + comp.value);
          break;
        case 'voltageSource':
          if (p.waveform === 'sine') {
            lines.push(comp.id + ' ' + nets[0] + ' ' + nets[1] + ' SIN(' +
              num(p.offset, 0) + ' ' + num(p.amplitude, comp.value) + ' ' +
              num(p.frequency, 50) + ')');
          } else {
            lines.push(comp.id + ' ' + nets[0] + ' ' + nets[1] + ' DC ' +
              sourceValueAt(comp, 0));
          }
          break;
        case 'currentSource':
          lines.push(comp.id + ' ' + nets[0] + ' ' + nets[1] + ' DC ' +
            sourceValueAt(comp, 0));
          break;
        case 'diode': case 'led': case 'zener-lite':
          lines.push(comp.id + ' ' + nets[0] + ' ' + nets[1] + ' DMOD_' + comp.id);
          lines.push('.model DMOD_' + comp.id + ' D(Is=' +
            diodeParams(comp).Is.toExponential(3) + ' N=' + diodeParams(comp).n + ')');
          break;
        case 'bjtNPN':
          lines.push(comp.id + ' ' + nets[0] + ' ' + nets[1] + ' ' + nets[2] +
            ' QMOD_' + comp.id);
          lines.push('.model QMOD_' + comp.id + ' NPN(BF=' + num(p.beta, 100) + ')');
          break;
        case 'mosfetN-lite':
          lines.push(comp.id + ' ' + nets[0] + ' ' + nets[1] + ' ' + nets[2] + ' ' +
            nets[2] + ' MMOD_' + comp.id);
          lines.push('.model MMOD_' + comp.id + ' NMOS(VTO=' + num(p.vth, 1) + ')');
          break;
        case 'ground':
          lines.push('* ' + comp.id + ' 接地（net 0）');
          break;
        default:
          lines.push('* ' + comp.id + ' ' + comp.type + ' 節點 ' + nets.join(' ') +
            '（行為模型，無 SPICE 對應，示意）');
          break;
      }
    });
    lines.push('.op');
    lines.push('.end');
    return lines.join('\n');
  }

  /* 網表匯入（lite）：支援 R/C/L/V/I/D/Q 行與節點編號，0 為地。
   * 相同節點編號的腳位以導線相連；佈局以格狀自動排列（示意）。 */
  function parseNetlist(text) {
    var circuit = createCircuit('匯入的網表');
    var nodePins = {};
    var layoutIndex = 0;
    function place() {
      var pos = {
        x: (layoutIndex % 6) * 5,
        y: Math.floor(layoutIndex / 6) * 5
      };
      layoutIndex++;
      return pos;
    }
    function registerPin(node, comp, pinIndex) {
      if (!nodePins[node]) nodePins[node] = [];
      nodePins[node].push({ componentId: comp.id, pinIndex: pinIndex });
    }
    var lines = String(text).split(/\r?\n/);
    lines.forEach(function (rawLine) {
      var line = rawLine.trim();
      if (!line || line[0] === '*' || line[0] === '.') return;
      var parts = line.split(/\s+/);
      var name = parts[0];
      var kind = name[0].toUpperCase();
      var pos = place();
      var comp = null;
      if (kind === 'R' && parts.length >= 4) {
        comp = addComponent(circuit, 'resistor', pos.x, pos.y, {
          id: name, value: parseSI(parts[3])
        });
        registerPin(parts[1], comp, 0);
        registerPin(parts[2], comp, 1);
      } else if (kind === 'C' && parts.length >= 4) {
        comp = addComponent(circuit, 'capacitor', pos.x, pos.y, {
          id: name, value: parseSI(parts[3])
        });
        registerPin(parts[1], comp, 0);
        registerPin(parts[2], comp, 1);
      } else if (kind === 'L' && parts.length >= 4) {
        comp = addComponent(circuit, 'inductor', pos.x, pos.y, {
          id: name, value: parseSI(parts[3])
        });
        registerPin(parts[1], comp, 0);
        registerPin(parts[2], comp, 1);
      } else if (kind === 'V' && parts.length >= 4) {
        var vValue = parts[3].toUpperCase() === 'DC' ? parseSI(parts[4]) : parseSI(parts[3]);
        comp = addComponent(circuit, 'voltageSource', pos.x, pos.y, {
          id: name, value: vValue
        });
        registerPin(parts[1], comp, 0);
        registerPin(parts[2], comp, 1);
      } else if (kind === 'I' && parts.length >= 4) {
        var iValue = parts[3].toUpperCase() === 'DC' ? parseSI(parts[4]) : parseSI(parts[3]);
        comp = addComponent(circuit, 'currentSource', pos.x, pos.y, {
          id: name, value: iValue
        });
        registerPin(parts[1], comp, 0);
        registerPin(parts[2], comp, 1);
      } else if (kind === 'D' && parts.length >= 3) {
        comp = addComponent(circuit, 'diode', pos.x, pos.y, { id: name });
        registerPin(parts[1], comp, 0);
        registerPin(parts[2], comp, 1);
      } else if (kind === 'Q' && parts.length >= 4) {
        comp = addComponent(circuit, 'bjtNPN', pos.x, pos.y, { id: name });
        registerPin(parts[1], comp, 0);
        registerPin(parts[2], comp, 1);
        registerPin(parts[3], comp, 2);
      }
    });
    /* 節點 0 接地 */
    if (nodePins['0'] && nodePins['0'].length) {
      var gnd = addComponent(circuit, 'ground', -5, 0);
      nodePins['0'].forEach(function (pin) {
        connect(circuit, pin.componentId, pin.pinIndex, gnd, 'gnd');
      });
    }
    keysOf(nodePins).forEach(function (node) {
      if (node === '0') return;
      var pins = nodePins[node];
      for (var i = 1; i < pins.length; i++) {
        connect(circuit, pins[0].componentId, pins[0].pinIndex,
                pins[i].componentId, pins[i].pinIndex);
      }
    });
    return circuit;
  }

  /* ============================================================
   * 14. 圖形輔助與報告
   * ============================================================ */

  /* 元件鄰接表（經導線相連的元件） */
  function adjacencyList(circuit) {
    var built = buildNets(circuit);
    var adjacency = {};
    circuit.components.forEach(function (comp) { adjacency[comp.id] = {}; });
    built.nets.forEach(function (net) {
      net.pins.forEach(function (pinA) {
        net.pins.forEach(function (pinB) {
          if (pinA.componentId !== pinB.componentId) {
            adjacency[pinA.componentId][pinB.componentId] = true;
          }
        });
      });
    });
    var out = {};
    keysOf(adjacency).forEach(function (id) { out[id] = keysOf(adjacency[id]); });
    return out;
  }

  function findComponentPath(circuit, fromId, toId) {
    var adjacency = adjacencyList(circuit);
    if (!adjacency[fromId] || !adjacency[toId]) return null;
    var queue = [fromId];
    var parent = {};
    parent[fromId] = null;
    while (queue.length) {
      var current = queue.shift();
      if (current === toId) break;
      adjacency[current].forEach(function (next) {
        if (!(next in parent)) {
          parent[next] = current;
          queue.push(next);
        }
      });
    }
    if (!(toId in parent)) return null;
    var path = [];
    var node = toId;
    while (node !== null) {
      path.unshift(node);
      node = parent[node];
    }
    return path;
  }

  function connectedGroups(circuit) {
    var adjacency = adjacencyList(circuit);
    var visited = {};
    var groups = [];
    circuit.components.forEach(function (comp) {
      if (visited[comp.id]) return;
      var group = [];
      var queue = [comp.id];
      visited[comp.id] = true;
      while (queue.length) {
        var current = queue.shift();
        group.push(current);
        (adjacency[current] || []).forEach(function (next) {
          if (!visited[next]) {
            visited[next] = true;
            queue.push(next);
          }
        });
      }
      groups.push(group);
    });
    return groups;
  }

  /* 材料清單（BOM，示意價格區間僅供教學估算） */
  var INDICATIVE_PRICES = {
    resistor: 1, capacitor: 3, inductor: 15, voltageSource: 0,
    currentSource: 0, ground: 0, diode: 2, led: 3, 'zener-lite': 3,
    bjtNPN: 5, 'mosfetN-lite': 10, switch: 8, pushButton: 6,
    potentiometer: 15, 'opamp-lite': 20, andGate: 12, orGate: 12,
    nandGate: 12, norGate: 12, xorGate: 15, xnorGate: 15,
    notGate: 12, bufferGate: 12, 'dFlipFlop-lite': 18, timer555: 10,
    lamp: 25, 'motor-lite': 120, 'speaker-lite': 60, probe: 0
  };

  function billOfMaterials(circuit) {
    var counts = {};
    circuit.components.forEach(function (comp) {
      var key = comp.type + '|' + comp.value;
      if (!counts[key]) {
        counts[key] = {
          type: comp.type,
          name: COMPONENT_TYPES[comp.type] ? COMPONENT_TYPES[comp.type].name : comp.type,
          value: comp.value,
          unit: COMPONENT_TYPES[comp.type] ? COMPONENT_TYPES[comp.type].unit : '',
          quantity: 0,
          unitPrice: INDICATIVE_PRICES[comp.type] || 0
        };
      }
      counts[key].quantity++;
    });
    var items = keysOf(counts).map(function (key) {
      var item = counts[key];
      item.subtotal = item.quantity * item.unitPrice;
      item.valueText = item.unit
        ? formatSI(item.value, item.unit) : String(item.value);
      return item;
    });
    var total = items.reduce(function (sum, item) { return sum + item.subtotal; }, 0);
    return {
      items: items,
      totalIndicativePrice: total,
      currency: 'TWD',
      note: '價格為教學示意估算，非實際報價'
    };
  }

  /* 直流分析文字報告（zh-TW） */
  function dcReportText(circuit, dcResult) {
    if (!dcResult || !dcResult.ok) {
      return '直流分析失敗：' + (dcResult ? dcResult.error : '未知錯誤');
    }
    var lines = [];
    lines.push('=== ' + circuit.name + ' 直流工作點分析 ===');
    lines.push('');
    lines.push('節點電壓：');
    keysOf(dcResult.nodeVoltages).sort(function (a, b) {
      return Number(a) - Number(b);
    }).forEach(function (netId) {
      lines.push('  net ' + netId + '：' + formatVoltage(dcResult.nodeVoltages[netId]));
    });
    lines.push('');
    lines.push('元件結果（電流為流入第一腳，功率為吸收功率）：');
    circuit.components.forEach(function (comp) {
      var r = dcResult.componentResults[comp.id];
      if (!r) return;
      var def = COMPONENT_TYPES[comp.type];
      lines.push('  ' + comp.id + '（' + (def ? def.name : comp.type) + '）' +
        ' V=' + formatVoltage(r.voltage) +
        ' I=' + formatCurrent(r.current) +
        ' P=' + formatPower(r.power));
    });
    if (dcResult.warnings && dcResult.warnings.length) {
      lines.push('');
      lines.push('警告：');
      dcResult.warnings.forEach(function (w) {
        lines.push('  ⚠ ' + w.message);
      });
    }
    lines.push('');
    lines.push('（示意教學模型：BJT/MOSFET/OpAmp/555 為簡化模型，結果僅供學習參考）');
    return lines.join('\n');
  }

  /* 元件顯示字串（供 UI 標籤） */
  function componentDisplayValue(comp) {
    var def = COMPONENT_TYPES[comp.type];
    if (!def) return String(comp.value);
    switch (comp.type) {
      case 'resistor': case 'potentiometer':
        return formatResistance(comp.value);
      case 'capacitor': return formatCapacitance(comp.value);
      case 'inductor': return formatInductance(comp.value);
      case 'voltageSource': {
        var p = comp.params || {};
        if (p.waveform && p.waveform !== 'dc') {
          return p.waveform + ' ' + formatVoltage(num(p.amplitude, comp.value)) +
            ' ' + formatFrequency(num(p.frequency, 50));
        }
        return formatVoltage(comp.value);
      }
      case 'currentSource': return formatCurrent(comp.value);
      case 'led': return 'Vf ' + formatVoltage(num(comp.params.vf, 2));
      case 'zener-lite': return 'Vz ' + formatVoltage(num(comp.params.vz, 5.1));
      case 'bjtNPN': return 'β=' + num(comp.params.beta, 100);
      case 'mosfetN-lite': return 'Vth ' + formatVoltage(num(comp.params.vth, 1));
      case 'switch': return comp.params.closed !== false ? '閉合' : '斷開';
      case 'pushButton': return comp.params.pressed ? '按下' : '放開';
      default:
        return def.unit ? formatSI(comp.value, def.unit) : def.name;
    }
  }

  /* ============================================================
   * 15. 對外 API
   * ============================================================ */

  KOS.pro.circuit = {
    /* 目錄 */
    COMPONENT_TYPES: COMPONENT_TYPES,
    CATEGORIES: CATEGORIES,
    catalogByCategory: catalogByCategory,
    normalizeType: normalizeType,
    isGateType: isGateType,
    gateFunction: gateFunction,

    /* 模型 */
    createCircuit: createCircuit,
    addComponent: addComponent,
    removeComponent: removeComponent,
    moveComponent: moveComponent,
    rotateComponent: rotateComponent,
    setComponentValue: setComponentValue,
    setComponentParam: setComponentParam,
    findComponent: findComponent,
    connect: connect,
    disconnect: disconnect,
    disconnectPin: disconnectPin,
    wiresOfPin: wiresOfPin,
    pinIndexOf: pinIndexOf,
    pinNameOf: pinNameOf,
    pinPosition: pinPosition,
    allPinPositions: allPinPositions,
    buildNets: buildNets,
    netOf: netOf,
    cloneCircuit: cloneCircuit,
    validateCircuit: validateCircuit,
    circuitStats: circuitStats,

    /* 波形 */
    sourceValueAt: sourceValueAt,
    sourcePeriod: sourcePeriod,
    sampleWaveform: sampleWaveform,

    /* 求解 */
    solveDC: solveDC,
    pinVoltageDC: pinVoltageDC,
    simulateTransient: simulateTransient,
    solveAC: solveAC,
    bodeSweep: bodeSweep,
    findCutoffFrequency: findCutoffFrequency,
    safetyWarnings: safetyWarnings,

    /* 波形量測 */
    seriesStats: seriesStats,
    measureFrequency: measureFrequency,
    measureDutyCycle: measureDutyCycle,
    measureRiseTime: measureRiseTime,
    countThresholdCrossings: countThresholdCrossings,
    transientToCsv: transientToCsv,

    /* 數位邏輯 */
    evaluateLogic: evaluateLogic,
    truthTable: truthTable,
    truthTableToText: truthTableToText,
    parseBooleanExpression: parseBooleanExpression,
    evaluateBoolean: evaluateBoolean,
    evaluateBooleanExpression: evaluateBooleanExpression,
    booleanToString: booleanToString,
    mintermsOfExpression: mintermsOfExpression,
    simplifyBoolean: simplifyBoolean,
    sumOfProducts: sumOfProducts,

    /* 分析與設計 */
    equivalentResistance: equivalentResistance,
    theveninLite: theveninLite,
    maxPowerTransfer: maxPowerTransfer,
    voltageDividerCalc: voltageDividerCalc,
    ledSeriesResistor: ledSeriesResistor,
    rcTimeConstant: rcTimeConstant,
    rlTimeConstant: rlTimeConstant,
    resonantFrequency: resonantFrequency,
    lcTankAnalysis: lcTankAnalysis,
    rcFilterCutoff: rcFilterCutoff,
    capacitiveReactance: capacitiveReactance,
    inductiveReactance: inductiveReactance,
    impedanceMagnitude: impedanceMagnitude,
    opampGainCalc: opampGainCalc,
    timer555AstableCalc: timer555AstableCalc,
    timer555MonostableCalc: timer555MonostableCalc,
    transistorBaseResistor: transistorBaseResistor,
    powerCheck: powerCheck,
    parallelResistance: parallelResistance,
    seriesResistance: seriesResistance,
    parallelCapacitance: parallelCapacitance,
    seriesCapacitance: seriesCapacitance,
    parallelInductance: parallelInductance,
    seriesInductance: seriesInductance,
    nearestStandardValue: nearestStandardValue,
    resistorColorCode: resistorColorCode,
    decodeResistorColors: decodeResistorColors,

    /* 預設電路 */
    PRESETS: PRESETS,
    presets: PRESETS,
    listPresets: listPresets,
    buildPreset: buildPreset,

    /* 序列化與網表 */
    serializeCircuit: serializeCircuit,
    deserializeCircuit: deserializeCircuit,
    serialize: serializeCircuit,
    deserialize: deserializeCircuit,
    saveToVFS: saveToVFS,
    loadFromVFS: loadFromVFS,
    exportNetlist: exportNetlist,
    parseNetlist: parseNetlist,

    /* 圖形與報告 */
    adjacencyList: adjacencyList,
    findComponentPath: findComponentPath,
    connectedGroups: connectedGroups,
    billOfMaterials: billOfMaterials,
    dcReportText: dcReportText,
    componentDisplayValue: componentDisplayValue,

    /* 工具 */
    formatSI: formatSI,
    parseSI: parseSI,
    formatVoltage: formatVoltage,
    formatCurrent: formatCurrent,
    formatResistance: formatResistance,
    formatPower: formatPower,
    formatCapacitance: formatCapacitance,
    formatInductance: formatInductance,
    formatFrequency: formatFrequency,
    gaussianSolve: gaussianSolve,
    diodeCurrent: diodeCurrent,
    zenerCurrent: zenerCurrent,
    bjtCurrents: bjtCurrents,
    mosfetCurrents: mosfetCurrents,
    VT: VT
  };
})();
