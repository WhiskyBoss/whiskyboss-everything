/* WhiskyBoss Everything — pro-circuit-ui.js（site #1002）
   電路模擬編輯器 UI：原理圖畫布（元件符號、接線、網表電壓著色）、
   元件面板、DC 工作點、暫態示波器、真值表、預設電路、ERC 檢查、
   SPICE 風格網表匯出、VFS 存讀與 JSON 下載/匯入。
   核心引擎為 KOS.pro.circuit（先載入）；本檔以防禦式轉接層使用它，
   核心缺席或回傳不可用時，改用內建簡化 MNA 求解器，確保可獨立運作。
   純邏輯部分可在 Node vm 無 DOM 載入；app 註冊以 document 守衛。
   教學示意，非專業設計依據。BJT/555 為簡化模型示意。 */
var KOS = globalThis.KOS || (globalThis.KOS = {});
KOS.pro = KOS.pro || {};

(function () {
  'use strict';

  /* ================================================================== */
  /* 小工具                                                              */
  /* ================================================================== */

  var GRID = 20;                 /* 一格 = 20px（zoom=1） */
  var uidSeq = 1;

  function uid(prefix) {
    uidSeq += 1;
    return (prefix || 'id') + uidSeq.toString(36) +
      Math.floor(Math.random() * 46656).toString(36);
  }
  function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }
  function isNum(v) { return typeof v === 'number' && isFinite(v); }
  function num(v, fb) { return isNum(v) ? v : (fb === undefined ? 0 : fb); }
  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }
  function clone(o) {
    if (o == null) return o;
    return JSON.parse(JSON.stringify(o));
  }
  function core() {
    var c = KOS.pro && KOS.pro.circuit;
    return (c && typeof c === 'object') ? c : null;
  }
  function notify(title, body, icon) {
    try { if (KOS.notify) KOS.notify(title, body, icon); } catch (e) { /* 忽略 */ }
  }
  function sGet(key, fb) {
    try {
      if (KOS.storage && KOS.storage.get) return KOS.storage.get(key, fb);
    } catch (e) { /* 儲存不可用 */ }
    return fb;
  }
  function sSet(key, value) {
    try { if (KOS.storage && KOS.storage.set) KOS.storage.set(key, value); }
    catch (e) { /* 忽略 */ }
  }

  /* ---------- SI 數值解析 / 格式化（4.7k、100n、1meg、2.2M…） ---------- */

  var SI_SUFFIX = {
    't': 1e12, 'g': 1e9, 'meg': 1e6, 'm': 1e-3, 'k': 1e3,
    'u': 1e-6, 'µ': 1e-6, 'μ': 1e-6, 'n': 1e-9, 'p': 1e-12, 'f': 1e-15
  };

  function parseSI(text) {
    if (isNum(text)) return text;
    if (text == null) return NaN;
    var s = String(text).trim().replace(/,/g, '').replace(/Ω|ohm|ohms/gi, '');
    if (!s) return NaN;
    var m = s.match(/^([+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)\s*([a-zA-Zµμ]*)$/);
    if (!m) {
      /* 4k7 這種工程寫法：數字夾後綴 */
      var m2 = s.match(/^([+-]?\d+)([a-zA-Zµμ])(\d+)$/);
      if (m2) {
        var mult = siMult(m2[2]);
        if (mult != null) {
          return parseFloat(m2[1] + '.' + m2[3]) * mult *
            (m2[1].charAt(0) === '-' ? 1 : 1);
        }
      }
      return NaN;
    }
    var value = parseFloat(m[1]);
    var suffix = m[2] || '';
    if (!suffix) return value;
    var mult2 = siMult(suffix);
    if (mult2 == null) {
      /* 尾巴是單位（V、A、Hz、F、H、s、W）時只取數值 */
      if (/^(v|a|hz|f|h|s|w|ω)$/i.test(suffix)) return value;
      var first = suffix.charAt(0);
      var mFirst = siMult(first);
      if (mFirst != null && /^(v|a|hz|f|h|s|w)$/i.test(suffix.slice(1))) {
        return value * mFirst;
      }
      return NaN;
    }
    return value * mult2;
  }

  function siMult(suffix) {
    if (!suffix) return 1;
    var low = suffix.toLowerCase();
    if (low === 'meg') return 1e6;
    if (suffix === 'M') return 1e6;          /* 大寫 M = mega */
    if (low === 'm' && suffix === 'm') return 1e-3;
    if (Object.prototype.hasOwnProperty.call(SI_SUFFIX, low)) {
      return SI_SUFFIX[low];
    }
    return null;
  }

  var SI_STEPS = [
    [1e12, 'T'], [1e9, 'G'], [1e6, 'M'], [1e3, 'k'], [1, ''],
    [1e-3, 'm'], [1e-6, 'µ'], [1e-9, 'n'], [1e-12, 'p'], [1e-15, 'f']
  ];

  function formatSI(value, unit, digits) {
    if (!isNum(value)) return '—';
    if (value === 0) return '0' + (unit ? ' ' + unit : '');
    var abs = Math.abs(value);
    var step = SI_STEPS[SI_STEPS.length - 1];
    for (var i = 0; i < SI_STEPS.length; i++) {
      if (abs >= SI_STEPS[i][0] * 0.9995) { step = SI_STEPS[i]; break; }
    }
    var scaled = value / step[0];
    var d = digits == null ? 3 : digits;
    var text = scaled.toPrecision(d);
    if (text.indexOf('e') >= 0) text = scaled.toFixed(2);
    text = text.replace(/\.?0+$/, '');
    if (text === '-0') text = '0';
    return text + step[1] + (unit ? ' ' + unit : '');
  }

  function fmtV(v) { return formatSI(v, 'V'); }
  function fmtI(a) { return formatSI(a, 'A'); }
  function fmtP(w) { return formatSI(w, 'W'); }
  function fmtT(s) { return formatSI(s, 's'); }
  function fmtHz(f) { return formatSI(f, 'Hz'); }

  function fmtPlain(v, digits) {
    if (!isNum(v)) return '—';
    var d = digits == null ? 4 : digits;
    var t = v.toPrecision(d);
    if (t.indexOf('e') >= 0) return v.toExponential(2);
    return t.replace(/\.?0+$/, '');
  }

  /* 電壓 → 顏色：負藍、零灰綠、正紅橙；vmax 為滿刻度 */
  function voltageColor(v, vmax) {
    if (!isNum(v)) return '#8a93a6';
    var scale = Math.max(1, Math.abs(vmax || 5));
    var t = clamp(v / scale, -1, 1);
    if (Math.abs(t) < 0.02) return '#5f7a68';
    if (t > 0) {
      var hue = 45 - 45 * t;                 /* 黃 → 紅 */
      var light = 62 - 14 * t;
      return 'hsl(' + hue.toFixed(0) + ',92%,' + light.toFixed(0) + '%)';
    }
    var hue2 = 205 + 35 * t;                 /* 淺藍 → 深藍紫 */
    var light2 = 62 + 8 * t;
    return 'hsl(' + hue2.toFixed(0) + ',90%,' + light2.toFixed(0) + '%)';
  }

  /* ================================================================== */
  /* 元件目錄（內建備援；核心 COMPONENT_TYPES 存在時合併）               */
  /* ================================================================== */

  /* pins: [名稱, x, y]（格為單位，未旋轉） */
  function P(name, x, y) { return { name: name, x: x, y: y }; }
  var P2 = [P('a', -2, 0), P('b', 2, 0)];
  var P2V = [P('+', 0, -2), P('-', 0, 2)];

  var BUILTIN_TYPES = [
    /* 電源 */
    { type: 'vdc', name: '直流電壓源', category: '電源', unit: 'V', defaultValue: 5, prefix: 'V', pins: P2V },
    { type: 'battery', name: '電池', category: '電源', unit: 'V', defaultValue: 9, prefix: 'BT', pins: P2V },
    { type: 'vac', name: '交流電壓源', category: '電源', unit: 'V', defaultValue: 5, prefix: 'V', pins: P2V },
    { type: 'vsquare', name: '方波源', category: '電源', unit: 'Hz', defaultValue: 1000, prefix: 'V', pins: P2V },
    { type: 'clock', name: '時脈源', category: '電源', unit: 'Hz', defaultValue: 2, prefix: 'CLK', pins: [P('out', 2, 0), P('gnd', 0, 2)] },
    { type: 'idc', name: '直流電流源', category: '電源', unit: 'A', defaultValue: 0.01, prefix: 'I', pins: P2V },
    { type: 'ground', name: '接地', category: '電源', unit: '', defaultValue: 0, prefix: 'GND', pins: [P('gnd', 0, -1)] },
    /* 被動 */
    { type: 'resistor', name: '電阻', category: '被動元件', unit: 'Ω', defaultValue: 1000, prefix: 'R', pins: P2 },
    { type: 'potentiometer', name: '可變電阻', category: '被動元件', unit: 'Ω', defaultValue: 10000, prefix: 'RV', pins: [P('a', -2, 0), P('wiper', 0, -2), P('b', 2, 0)] },
    { type: 'capacitor', name: '電容', category: '被動元件', unit: 'F', defaultValue: 1e-6, prefix: 'C', pins: P2 },
    { type: 'inductor', name: '電感', category: '被動元件', unit: 'H', defaultValue: 1e-3, prefix: 'L', pins: P2 },
    { type: 'fuse', name: '保險絲', category: '被動元件', unit: 'A', defaultValue: 1, prefix: 'F', pins: P2 },
    /* 半導體 */
    { type: 'diode', name: '二極體', category: '半導體', unit: 'V', defaultValue: 0.7, prefix: 'D', pins: [P('anode', -2, 0), P('cathode', 2, 0)] },
    { type: 'led', name: 'LED', category: '半導體', unit: 'V', defaultValue: 2.0, prefix: 'LED', pins: [P('anode', -2, 0), P('cathode', 2, 0)] },
    { type: 'zener', name: '稽納二極體', category: '半導體', unit: 'V', defaultValue: 5.1, prefix: 'DZ', pins: [P('anode', -2, 0), P('cathode', 2, 0)] },
    { type: 'bjt_npn', name: 'NPN 電晶體', category: '半導體', unit: '', defaultValue: 100, prefix: 'Q', pins: [P('b', -2, 0), P('c', 1, -2), P('e', 1, 2)] },
    { type: 'bjt_pnp', name: 'PNP 電晶體', category: '半導體', unit: '', defaultValue: 100, prefix: 'Q', pins: [P('b', -2, 0), P('c', 1, -2), P('e', 1, 2)] },
    { type: 'mosfet_n', name: 'NMOS', category: '半導體', unit: '', defaultValue: 0.02, prefix: 'M', pins: [P('g', -2, 0), P('d', 1, -2), P('s', 1, 2)] },
    { type: 'mosfet_p', name: 'PMOS', category: '半導體', unit: '', defaultValue: 0.02, prefix: 'M', pins: [P('g', -2, 0), P('d', 1, -2), P('s', 1, 2)] },
    /* 類比 IC */
    { type: 'opamp', name: '運算放大器', category: '類比 IC', unit: 'V', defaultValue: 15, prefix: 'U',
      pins: [P('in-', -3, -1), P('in+', -3, 1), P('out', 3, 0), P('vcc', 0, -2), P('vee', 0, 2)] },
    { type: 'comparator', name: '比較器', category: '類比 IC', unit: 'V', defaultValue: 5, prefix: 'U',
      pins: [P('in-', -3, -1), P('in+', -3, 1), P('out', 3, 0), P('vcc', 0, -2), P('vee', 0, 2)] },
    { type: 'timer555', name: '555 計時器', category: '類比 IC', unit: '', defaultValue: 0, prefix: 'U',
      pins: [P('gnd', -3, 2), P('trig', -3, 1), P('out', 3, 1), P('reset', -3, -2),
             P('ctrl', 3, 2), P('thres', 3, -1), P('dis', 3, -2), P('vcc', -3, -1)] },
    /* 邏輯 */
    { type: 'logic_and', name: 'AND 閘', category: '邏輯閘', unit: '', defaultValue: 0, prefix: 'U', pins: [P('a', -3, -1), P('b', -3, 1), P('y', 3, 0)] },
    { type: 'logic_or', name: 'OR 閘', category: '邏輯閘', unit: '', defaultValue: 0, prefix: 'U', pins: [P('a', -3, -1), P('b', -3, 1), P('y', 3, 0)] },
    { type: 'logic_nand', name: 'NAND 閘', category: '邏輯閘', unit: '', defaultValue: 0, prefix: 'U', pins: [P('a', -3, -1), P('b', -3, 1), P('y', 3, 0)] },
    { type: 'logic_nor', name: 'NOR 閘', category: '邏輯閘', unit: '', defaultValue: 0, prefix: 'U', pins: [P('a', -3, -1), P('b', -3, 1), P('y', 3, 0)] },
    { type: 'logic_xor', name: 'XOR 閘', category: '邏輯閘', unit: '', defaultValue: 0, prefix: 'U', pins: [P('a', -3, -1), P('b', -3, 1), P('y', 3, 0)] },
    { type: 'logic_xnor', name: 'XNOR 閘', category: '邏輯閘', unit: '', defaultValue: 0, prefix: 'U', pins: [P('a', -3, -1), P('b', -3, 1), P('y', 3, 0)] },
    { type: 'logic_not', name: 'NOT 閘', category: '邏輯閘', unit: '', defaultValue: 0, prefix: 'U', pins: [P('a', -3, 0), P('y', 3, 0)] },
    { type: 'logic_buffer', name: '緩衝器', category: '邏輯閘', unit: '', defaultValue: 0, prefix: 'U', pins: [P('a', -3, 0), P('y', 3, 0)] },
    { type: 'dff', name: 'D 型正反器', category: '邏輯閘', unit: '', defaultValue: 0, prefix: 'U',
      pins: [P('d', -3, -1), P('clk', -3, 1), P('q', 3, -1), P('qbar', 3, 1)] },
    { type: 'logic_input', name: '邏輯輸入', category: '邏輯閘', unit: '', defaultValue: 0, prefix: 'IN', pins: [P('out', 2, 0)] },
    { type: 'logic_output', name: '邏輯輸出', category: '邏輯閘', unit: '', defaultValue: 0, prefix: 'OUT', pins: [P('in', -2, 0)] },
    /* 輸出與開關 */
    { type: 'switch', name: '開關', category: '開關與輸出', unit: '', defaultValue: 0, prefix: 'SW', pins: P2 },
    { type: 'pushbutton', name: '按鈕', category: '開關與輸出', unit: '', defaultValue: 0, prefix: 'PB', pins: P2 },
    { type: 'lamp', name: '燈泡', category: '開關與輸出', unit: 'Ω', defaultValue: 50, prefix: 'LP', pins: P2 },
    { type: 'buzzer', name: '蜂鳴器', category: '開關與輸出', unit: 'Ω', defaultValue: 100, prefix: 'BZ', pins: P2 },
    { type: 'motor', name: '直流馬達', category: '開關與輸出', unit: 'Ω', defaultValue: 20, prefix: 'MT', pins: P2 },
    { type: 'relay_coil', name: '繼電器線圈', category: '開關與輸出', unit: 'Ω', defaultValue: 200, prefix: 'K', pins: P2 },
    /* 量測 */
    { type: 'ammeter', name: '電流表', category: '量測', unit: '', defaultValue: 0, prefix: 'AM', pins: P2 },
    { type: 'voltmeter', name: '電壓表', category: '量測', unit: '', defaultValue: 0, prefix: 'VM', pins: P2 },
    { type: 'probe', name: '探棒', category: '量測', unit: '', defaultValue: 0, prefix: 'TP', pins: [P('in', 0, 1)] }
  ];

  var TYPE_ALIASES = {
    r: 'resistor', res: 'resistor', c: 'capacitor', cap: 'capacitor',
    l: 'inductor', ind: 'inductor', d: 'diode', led_diode: 'led',
    vsource: 'vdc', voltage_source: 'vdc', vs: 'vdc', dc_source: 'vdc',
    ac_source: 'vac', sine: 'vac', pulse: 'vsquare', square: 'vsquare',
    isource: 'idc', current_source: 'idc', gnd: 'ground', earth: 'ground',
    npn: 'bjt_npn', pnp: 'bjt_pnp', transistor_npn: 'bjt_npn',
    transistor_pnp: 'bjt_pnp', nmos: 'mosfet_n', pmos: 'mosfet_p',
    '555': 'timer555', ne555: 'timer555', timer_555: 'timer555',
    and: 'logic_and', or: 'logic_or', nand: 'logic_nand', nor: 'logic_nor',
    xor: 'logic_xor', xnor: 'logic_xnor', not: 'logic_not',
    inv: 'logic_not', inverter: 'logic_not', buffer: 'logic_buffer',
    buf: 'logic_buffer', and_gate: 'logic_and', or_gate: 'logic_or',
    nand_gate: 'logic_nand', nor_gate: 'logic_nor', xor_gate: 'logic_xor',
    xnor_gate: 'logic_xnor', not_gate: 'logic_not',
    pot: 'potentiometer', variable_resistor: 'potentiometer',
    bulb: 'lamp', light: 'lamp', button: 'pushbutton',
    input: 'logic_input', output: 'logic_output',
    d_flipflop: 'dff', d_flip_flop: 'dff',
    voltagesource: 'vdc', currentsource: 'idc', zener_lite: 'zener',
    bjtnpn: 'bjt_npn', bjtpnp: 'bjt_pnp', mosfetn_lite: 'mosfet_n',
    mosfetp_lite: 'mosfet_p', pushbutton: 'pushbutton',
    opamp_lite: 'opamp', andgate: 'logic_and', orgate: 'logic_or',
    nandgate: 'logic_nand', norgate: 'logic_nor', xorgate: 'logic_xor',
    xnorgate: 'logic_xnor', notgate: 'logic_not', buffergate: 'logic_buffer',
    dflipflop_lite: 'dff', motor_lite: 'motor', speaker_lite: 'buzzer'
  };

  /* 核心引擎（pro-circuit.js）的型別名 → UI 型別（大小寫敏感） */
  var CORE_TYPE_TO_UI = {
    voltageSource: 'vdc', currentSource: 'idc', 'zener-lite': 'zener',
    bjtNPN: 'bjt_npn', bjtPNP: 'bjt_pnp', 'mosfetN-lite': 'mosfet_n',
    'mosfetP-lite': 'mosfet_p', pushButton: 'pushbutton',
    'opamp-lite': 'opamp', andGate: 'logic_and', orGate: 'logic_or',
    nandGate: 'logic_nand', norGate: 'logic_nor', xorGate: 'logic_xor',
    xnorGate: 'logic_xnor', notGate: 'logic_not', bufferGate: 'logic_buffer',
    'dFlipFlop-lite': 'dff', 'motor-lite': 'motor', 'speaker-lite': 'buzzer'
  };

  function canonicalType(type) {
    var t = String(type || '').trim();
    if (!t) return 'resistor';
    if (CORE_TYPE_TO_UI[t]) return CORE_TYPE_TO_UI[t];
    var low = t.toLowerCase().replace(/[\s-]+/g, '_');
    if (TYPE_ALIASES[low]) return TYPE_ALIASES[low];
    return low;
  }

  var builtinByType = {};
  BUILTIN_TYPES.forEach(function (def) { builtinByType[def.type] = def; });

  function genericPins(count) {
    var pins = [];
    var i;
    if (count <= 1) return [P('p1', 0, 1)];
    if (count === 2) return [P('p1', -2, 0), P('p2', 2, 0)];
    var left = Math.ceil(count / 2);
    for (i = 0; i < count; i++) {
      if (i < left) pins.push(P('p' + (i + 1), -3, i - (left - 1) / 2));
      else pins.push(P('p' + (i + 1), 3, (i - left) - (count - left - 1) / 2));
    }
    return pins;
  }

  /* 合併核心目錄：核心條目優先（保留其原始 type 供 addComponent），
     缺的欄位以內建定義補齊；內建有而核心沒有的也列入面板。 */
  function buildCatalog() {
    var byType = {};
    var order = [];
    function put(def) {
      if (!byType[def.type]) order.push(def.type);
      byType[def.type] = def;
    }
    BUILTIN_TYPES.forEach(function (def) {
      put({
        type: def.type, coreType: def.type, name: def.name,
        category: def.category, unit: def.unit,
        defaultValue: def.defaultValue, prefix: def.prefix,
        pins: def.pins.map(function (p) { return { name: p.name, x: p.x, y: p.y }; })
      });
    });
    var c = core();
    var raw = c && (c.COMPONENT_TYPES || c.componentTypes || c.TYPES || c.catalog);
    var entries = [];
    if (Array.isArray(raw)) entries = raw;
    else if (raw && typeof raw === 'object') {
      Object.keys(raw).forEach(function (k) {
        var v = raw[k];
        if (v && typeof v === 'object') {
          var copy = {};
          Object.keys(v).forEach(function (kk) { copy[kk] = v[kk]; });
          if (!copy.type) copy.type = k;
          entries.push(copy);
        }
      });
    }
    entries.forEach(function (entry) {
      if (!entry || typeof entry !== 'object') return;
      var rawType = entry.type || entry.id || entry.key;
      if (!rawType) return;
      var canon = canonicalType(rawType);
      var base = builtinByType[canon];
      if (base) {
        /* 已知型別：保留 UI 的接腳順序/預設值（核心腳序不同，轉接層處理），
           只記錄核心型別名。 */
        var existing = byType[canon];
        if (existing) existing.coreType = String(rawType);
        return;
      }
      var pins = null;
      var rawPins = entry.pins || entry.terminals || entry.ports;
      if (Array.isArray(rawPins) && rawPins.length) {
        if (!pins || rawPins.length !== pins.length) {
          pins = rawPins.map(function (rp, i) {
            var g = genericPins(rawPins.length)[i];
            var name = typeof rp === 'string' ? rp
              : (rp && (rp.name || rp.id || rp.label)) || g.name;
            var x = rp && isNum(rp.x) ? rp.x : g.x;
            var y = rp && isNum(rp.y) ? rp.y : g.y;
            return { name: String(name), x: x, y: y };
          });
        } else {
          rawPins.forEach(function (rp, i) {
            var name = typeof rp === 'string' ? rp
              : (rp && (rp.name || rp.id || rp.label));
            if (name) pins[i].name = String(name);
          });
        }
      } else if (isNum(rawPins)) {
        if (!pins) pins = genericPins(rawPins);
      }
      if (!pins) pins = genericPins(2);
      put({
        type: canon,
        coreType: String(rawType),
        name: entry.name || entry.label || (base && base.name) || String(rawType),
        category: entry.category || entry.group || (base && base.category) || '其他',
        unit: entry.unit != null ? entry.unit : (base ? base.unit : ''),
        defaultValue: isNum(entry.defaultValue) ? entry.defaultValue
          : (isNum(entry.value) ? entry.value
            : (base ? base.defaultValue : 0)),
        prefix: entry.prefix || (base && base.prefix) || 'X',
        pins: pins
      });
    });
    return order.map(function (t) { return byType[t]; });
  }

  function catalogMap(catalog) {
    var map = {};
    catalog.forEach(function (def) { map[def.type] = def; });
    return map;
  }

  /* 每種元件可編輯的額外屬性（檢查器面板用） */
  var PROP_DEFS = {
    vac: [
      { key: 'freq', label: '頻率', unit: 'Hz', def: 1000 },
      { key: 'offset', label: '直流偏移', unit: 'V', def: 0 },
      { key: 'phase', label: '相位', unit: '°', def: 0 }
    ],
    vsquare: [
      { key: 'vhigh', label: '高電位', unit: 'V', def: 5 },
      { key: 'vlow', label: '低電位', unit: 'V', def: 0 },
      { key: 'duty', label: '工作週期', unit: '%', def: 50 }
    ],
    clock: [
      { key: 'vhigh', label: '高電位', unit: 'V', def: 5 },
      { key: 'duty', label: '工作週期', unit: '%', def: 50 }
    ],
    potentiometer: [
      { key: 'wiper', label: '滑動端位置', unit: '%', def: 50 }
    ],
    capacitor: [
      { key: 'v0', label: '初始電壓', unit: 'V', def: 0 }
    ],
    inductor: [
      { key: 'i0', label: '初始電流', unit: 'A', def: 0 },
      { key: 'dcr', label: '直流電阻', unit: 'Ω', def: 0.1 }
    ],
    bjt_npn: [{ key: 'vbe', label: 'Vbe（示意）', unit: 'V', def: 0.7 }],
    bjt_pnp: [{ key: 'vbe', label: 'Veb（示意）', unit: 'V', def: 0.7 }],
    mosfet_n: [{ key: 'vth', label: '臨界電壓 Vth', unit: 'V', def: 2 }],
    mosfet_p: [{ key: 'vth', label: '臨界電壓 Vth', unit: 'V', def: -2 }],
    resistor: [{ key: 'rating', label: '額定功率', unit: 'W', def: 0.25 }],
    lamp: [{ key: 'rating', label: '額定功率', unit: 'W', def: 1 }],
    led: [{ key: 'color', label: '顏色（red/green/blue/yellow）', unit: '', def: 'red', text: true }],
    logic_and: [{ key: 'vcc', label: '邏輯電源', unit: 'V', def: 5 }],
    logic_or: [{ key: 'vcc', label: '邏輯電源', unit: 'V', def: 5 }],
    logic_nand: [{ key: 'vcc', label: '邏輯電源', unit: 'V', def: 5 }],
    logic_nor: [{ key: 'vcc', label: '邏輯電源', unit: 'V', def: 5 }],
    logic_xor: [{ key: 'vcc', label: '邏輯電源', unit: 'V', def: 5 }],
    logic_xnor: [{ key: 'vcc', label: '邏輯電源', unit: 'V', def: 5 }],
    logic_not: [{ key: 'vcc', label: '邏輯電源', unit: 'V', def: 5 }],
    logic_buffer: [{ key: 'vcc', label: '邏輯電源', unit: 'V', def: 5 }],
    logic_input: [{ key: 'vcc', label: '邏輯電源', unit: 'V', def: 5 }],
    dff: [{ key: 'vcc', label: '邏輯電源', unit: 'V', def: 5 }]
  };

  function defaultProps(type) {
    var props = {};
    (PROP_DEFS[type] || []).forEach(function (pd) { props[pd.key] = pd.def; });
    return props;
  }

  var LOGIC_GATES = {
    logic_and: 1, logic_or: 1, logic_nand: 1, logic_nor: 1,
    logic_xor: 1, logic_xnor: 1, logic_not: 1, logic_buffer: 1
  };

  function gateEval(type, inputs) {
    var a = inputs[0] ? 1 : 0;
    var b = inputs.length > 1 && inputs[1] ? 1 : 0;
    switch (type) {
      case 'logic_and': return a & b;
      case 'logic_or': return a | b;
      case 'logic_nand': return (a & b) ? 0 : 1;
      case 'logic_nor': return (a | b) ? 0 : 1;
      case 'logic_xor': return a ^ b;
      case 'logic_xnor': return (a ^ b) ? 0 : 1;
      case 'logic_not': return a ? 0 : 1;
      case 'logic_buffer': return a;
      default: return 0;
    }
  }

  /* ================================================================== */
  /* 電路模型（UI 自有格式）                                             */
  /* ================================================================== */

  function emptyModel(name) {
    return {
      format: 'kavalan-circuit', version: 1,
      name: name || '未命名電路',
      components: [], wires: [], counters: {}
    };
  }

  function nextLabel(model, def) {
    var prefix = (def && def.prefix) || 'X';
    model.counters = model.counters || {};
    var n = (model.counters[prefix] || 0) + 1;
    var used = {};
    model.components.forEach(function (c) { used[c.label] = 1; });
    while (used[prefix + n]) n += 1;
    model.counters[prefix] = n;
    return prefix + n;
  }

  function makeComponent(model, def, x, y, rot) {
    var comp = {
      id: uid('c'),
      type: def.type,
      coreType: def.coreType || def.type,
      label: nextLabel(model, def),
      x: x, y: y,
      rot: ((rot || 0) % 4 + 4) % 4,
      value: def.defaultValue,
      props: defaultProps(def.type),
      state: {}
    };
    if (def.type === 'switch' || def.type === 'pushbutton') comp.state.closed = false;
    if (def.type === 'logic_input') comp.state.level = 0;
    if (def.type === 'dff') comp.state.q = 0;
    if (def.type === 'timer555') comp.state.out = 0;
    return comp;
  }

  function compById(model, id) {
    for (var i = 0; i < model.components.length; i++) {
      if (model.components[i].id === id) return model.components[i];
    }
    return null;
  }

  function pinLocal(def, pinIndex) {
    var pins = (def && def.pins) || genericPins(2);
    var p = pins[clamp(pinIndex, 0, pins.length - 1)] || { name: '?', x: 0, y: 0 };
    return p;
  }

  function rotatePoint(x, y, rot) {
    var r = ((rot || 0) % 4 + 4) % 4;
    if (r === 0) return { x: x, y: y };
    if (r === 1) return { x: -y, y: x };
    if (r === 2) return { x: -x, y: -y };
    return { x: y, y: -x };
  }

  function pinWorld(comp, def, pinIndex) {
    var p = pinLocal(def, pinIndex);
    var rp = rotatePoint(p.x, p.y, comp.rot);
    return { x: comp.x + rp.x, y: comp.y + rp.y };
  }

  function pinKey(compId, pinIndex) { return compId + ':' + pinIndex; }

  /* ---------- 網表（union-find 連通接腳） ---------- */

  function buildNets(model, catMap) {
    var parent = {};
    function find(k) {
      if (parent[k] === undefined) parent[k] = k;
      var root = k;
      while (parent[root] !== root) root = parent[root];
      while (parent[k] !== root) { var nxt = parent[k]; parent[k] = root; k = nxt; }
      return root;
    }
    function union(a, b) {
      var ra = find(a), rb = find(b);
      if (ra !== rb) parent[rb] = ra;
    }
    model.components.forEach(function (comp) {
      var def = catMap[comp.type];
      var n = def ? def.pins.length : 2;
      for (var i = 0; i < n; i++) find(pinKey(comp.id, i));
    });
    model.wires.forEach(function (w) {
      union(pinKey(w.a.c, w.a.p), pinKey(w.b.c, w.b.p));
    });
    var groups = {};
    Object.keys(parent).forEach(function (k) {
      var root = find(k);
      if (!groups[root]) groups[root] = [];
      var idx = k.lastIndexOf(':');
      groups[root].push({ compId: k.slice(0, idx), pin: parseInt(k.slice(idx + 1), 10) });
    });
    var nets = [];
    var pinToNet = {};
    var groundNetId = null;
    Object.keys(groups).forEach(function (root) {
      var pins = groups[root];
      var isGround = pins.some(function (pr) {
        var comp = compById(model, pr.compId);
        return comp && comp.type === 'ground';
      });
      var id = 'net' + nets.length;
      nets.push({ id: id, pins: pins, isGround: isGround, name: '' });
      pins.forEach(function (pr) { pinToNet[pinKey(pr.compId, pr.pin)] = id; });
      if (isGround && groundNetId === null) groundNetId = id;
    });
    /* 命名：接地 GND，其餘 N1、N2…（依接腳數多者優先，方便閱讀） */
    var sorted = nets.slice().sort(function (a, b) {
      return b.pins.length - a.pins.length;
    });
    var counter = 1;
    sorted.forEach(function (net) {
      if (net.isGround) net.name = 'GND';
      else { net.name = 'N' + counter; counter += 1; }
    });
    var netById = {};
    nets.forEach(function (net) { netById[net.id] = net; });
    return {
      nets: nets, netById: netById, pinToNet: pinToNet,
      groundNetId: groundNetId
    };
  }

  function netOfPin(netInfo, compId, pinIndex) {
    return netInfo.pinToNet[pinKey(compId, pinIndex)] || null;
  }

  /* ---------- 序列化 / 反序列化（容忍核心與外部格式） ---------- */

  /* 序列化：同時寫入核心格式（type/params/wires.from-to，核心
     deserializeCircuit 可直接讀）與 UI 欄位（uiType/props/state/a-b，
     本 UI 無損還原）。 */
  function serializeModel(model) {
    return JSON.stringify({
      format: 'kavalan-circuit', version: 1, name: model.name,
      components: model.components.map(function (comp) {
        var spec = coreSpecFor(comp);
        return {
          id: comp.id,
          type: spec ? spec.coreType : comp.type,
          uiType: comp.type,
          label: comp.label,
          x: comp.x, y: comp.y,
          rot: comp.rot, rotation: comp.rot * 90,
          value: spec ? spec.value : comp.value,
          uiValue: comp.value,
          params: spec ? spec.params : {},
          props: comp.props || {},
          state: comp.state || {}
        };
      }),
      wires: model.wires.map(function (w) {
        var compA = compById(model, w.a.c);
        var compB = compById(model, w.b.c);
        return {
          id: w.id,
          a: w.a, b: w.b,
          from: {
            componentId: w.a.c,
            pinIndex: compA ? Math.max(0, corePinFor(compA, w.a.p)) : w.a.p
          },
          to: {
            componentId: w.b.c,
            pinIndex: compB ? Math.max(0, corePinFor(compB, w.b.p)) : w.b.p
          }
        };
      }),
      counters: model.counters || {}
    }, null, 2);
  }

  /* 核心 params → UI props/state/value 轉換（匯入核心電路時） */
  function applyCoreParams(comp, rc) {
    var params = rc.params || {};
    comp.props = comp.props || {};
    comp.state = comp.state || {};
    switch (comp.type) {
      case 'resistor':
        if (params.rating != null) comp.props.rating = params.rating;
        break;
      case 'capacitor':
        if (params.initialVoltage != null) comp.props.v0 = params.initialVoltage;
        break;
      case 'inductor':
        if (params.initialCurrent != null) comp.props.i0 = params.initialCurrent;
        if (params.seriesResistance != null) comp.props.dcr = params.seriesResistance;
        break;
      case 'led': {
        if (params.vf != null) comp.value = params.vf;
        var colorMap = { '紅': 'red', '綠': 'green', '藍': 'blue',
          '黃': 'yellow', '白': 'white' };
        if (params.color) comp.props.color = colorMap[params.color] || params.color;
        break;
      }
      case 'zener':
        if (params.vz != null) comp.value = params.vz;
        break;
      case 'switch':
        comp.state.closed = params.closed !== false;
        break;
      case 'pushbutton':
        comp.state.closed = !!params.pressed;
        break;
      case 'potentiometer':
        if (params.position != null) comp.props.wiper = params.position * 100;
        break;
      case 'bjt_npn': case 'bjt_pnp':
        if (params.beta != null) comp.value = params.beta;
        break;
      case 'mosfet_n': case 'mosfet_p':
        if (params.k != null) comp.value = params.k / 2;
        if (params.vth != null) comp.props.vth = params.vth;
        break;
      case 'opamp': case 'comparator':
        if (params.vcc != null) comp.value = Math.abs(params.vcc);
        break;
      case 'timer555':
        comp.value = 0;
        break;
      case 'lamp':
        if (params.resistance != null) comp.value = params.resistance;
        if (params.ratedPower != null) comp.props.rating = params.ratedPower;
        break;
      case 'motor': case 'buzzer':
        if (params.resistance != null) comp.value = params.resistance;
        break;
      default:
        if (LOGIC_GATES[comp.type] || comp.type === 'dff' ||
            comp.type === 'logic_input') {
          comp.props.vcc = params.vcc != null ? params.vcc
            : (isNum(rc.value) && rc.value > 0 ? rc.value : 5);
          if (comp.type !== 'logic_input') comp.value = 0;
        }
        break;
    }
  }

  function deserializeModel(data, catMap) {
    var obj = data;
    if (typeof data === 'string') {
      try { obj = JSON.parse(data); } catch (e) { return null; }
    }
    if (!obj || typeof obj !== 'object') return null;
    /* 核心 deserialize 若存在且格式看起來不是我們的，先試核心再轉換 */
    var rawComps = obj.components || obj.parts || obj.elements || obj.nodes;
    if (!Array.isArray(rawComps)) {
      var c = core();
      if (c && typeof c.deserialize === 'function') {
        try {
          var converted = convertCoreCircuit(c.deserialize(data), catMap);
          if (converted) return converted;
        } catch (e) { /* 落回下方 */ }
      }
      return null;
    }
    var model = emptyModel(obj.name || obj.title || '匯入電路');
    var idMap = {};
    rawComps.forEach(function (rc, i) {
      if (!rc || typeof rc !== 'object') return;
      var type = canonicalType(rc.uiType || rc.type || rc.kind ||
        rc.componentType);
      var params = rc.params || {};
      /* 核心電壓源依波形還原為 vac / vsquare / vdc */
      if (!rc.uiType && type === 'vdc' && params.waveform &&
          params.waveform !== 'dc') {
        type = params.waveform === 'square' ? 'vsquare' : 'vac';
      }
      var def = catMap[type] || builtinByType[type] ||
        { type: type, coreType: type, name: type, prefix: 'X', defaultValue: 0, pins: genericPins(2) };
      var rot = rc.rot != null ? rc.rot
        : Math.round(num(rc.rotation, 0) / 90);
      var comp = {
        id: uid('c'),
        coreId: rc.id != null ? String(rc.id) : null,
        type: type,
        coreType: rc.coreType || rc.type || type,
        label: rc.label || rc.name || rc.ref ||
          (rc.id != null ? String(rc.id) : nextLabel(model, def)),
        x: isNum(rc.x) ? rc.x : (i % 6) * 6 - 12,
        y: isNum(rc.y) ? rc.y : Math.floor(i / 6) * 6 - 6,
        rot: ((rot % 4) + 4) % 4,
        value: isNum(rc.uiValue) ? rc.uiValue
          : (isNum(rc.value) ? rc.value
            : (isNum(rc.val) ? rc.val : def.defaultValue)),
        props: Object.assign(defaultProps(type), rc.props || {}),
        state: rc.state || {}
      };
      if (!rc.uiType && rc.params) {
        applyCoreParams(comp, rc);
        if (type === 'vac') {
          comp.value = params.amplitude != null ? params.amplitude : comp.value;
          comp.props.freq = num(params.frequency, 1000);
          comp.props.offset = num(params.offset, 0);
          comp.props.phase = num(params.phase, 0);
        } else if (type === 'vsquare') {
          var amp = num(params.amplitude, 2.5);
          var off = num(params.offset, 2.5);
          comp.value = num(params.frequency, 1000);
          comp.props.vhigh = off + amp;
          comp.props.vlow = off - amp;
          comp.props.duty = clamp(num(params.duty, 0.5), 0, 1) * 100;
        }
      }
      if (comp.type === 'switch' && comp.state.closed === undefined) comp.state.closed = false;
      if (comp.type === 'logic_input' && comp.state.level === undefined) comp.state.level = 0;
      model.components.push(comp);
      if (rc.id != null) idMap[String(rc.id)] = comp.id;
      idMap['#' + i] = comp.id;
    });
    var rawWires = obj.wires || obj.connections || obj.links || obj.edges || [];
    if (Array.isArray(rawWires)) {
      rawWires.forEach(function (rw) {
        var coreFormat = !!(rw && !rw.a && (rw.from || rw.to));
        var a = normalizeEndpoint(rw && (rw.a || rw.from || rw[0]), idMap, model, catMap);
        var b = normalizeEndpoint(rw && (rw.b || rw.to || rw[1]), idMap, model, catMap);
        if (coreFormat) {
          [a, b].forEach(function (ep) {
            if (!ep) return;
            var comp = compById(model, ep.c);
            if (comp) ep.p = uiPinForCorePin(comp.type, ep.p);
          });
        }
        if (a && b && !(a.c === b.c && a.p === b.p)) {
          model.wires.push({ id: uid('w'), a: a, b: b });
        }
      });
    }
    if (obj.counters && typeof obj.counters === 'object') model.counters = obj.counters;
    return model;
  }

  function normalizeEndpoint(ep, idMap, model, catMap) {
    if (!ep) return null;
    var compRef = null, pinRef = 0;
    if (typeof ep === 'string') {
      var parts = ep.split(/[:.]/);
      compRef = parts[0];
      pinRef = parts.length > 1 ? parts[1] : 0;
    } else if (Array.isArray(ep)) {
      compRef = ep[0]; pinRef = ep.length > 1 ? ep[1] : 0;
    } else if (typeof ep === 'object') {
      compRef = ep.c != null ? ep.c
        : (ep.compId != null ? ep.compId
          : (ep.componentId != null ? ep.componentId
            : (ep.component != null ? ep.component : ep.id)));
      pinRef = ep.p != null ? ep.p
        : (ep.pin != null ? ep.pin
          : (ep.pinIndex != null ? ep.pinIndex
            : (ep.terminal != null ? ep.terminal : 0)));
    }
    if (compRef == null) return null;
    var compId = idMap[String(compRef)];
    if (!compId) {
      /* 以標籤或索引尋找 */
      var byLabel = model.components.filter(function (c) {
        return c.label === String(compRef);
      })[0];
      if (byLabel) compId = byLabel.id;
      else if (isNum(compRef) && model.components[compRef]) {
        compId = model.components[compRef].id;
      } else return null;
    }
    var comp = compById(model, compId);
    var def = catMap[comp.type];
    var pinIndex = 0;
    if (isNum(pinRef)) pinIndex = pinRef;
    else if (def) {
      var found = -1;
      def.pins.forEach(function (p, i) {
        if (p.name === String(pinRef)) found = i;
      });
      pinIndex = found >= 0 ? found : (parseInt(pinRef, 10) || 0);
    }
    if (def) pinIndex = clamp(pinIndex, 0, def.pins.length - 1);
    return { c: compId, p: pinIndex };
  }

  /* 核心電路物件 → UI 模型（盡力轉換） */
  function convertCoreCircuit(obj, catMap) {
    if (!obj || typeof obj !== 'object') return null;
    if (obj.circuit && typeof obj.circuit === 'object') {
      obj = obj.circuit;
    }
    if (Array.isArray(obj.components)) return deserializeModel(obj, catMap);
    var c = core();
    if (c && typeof c.serialize === 'function') {
      try {
        var text = c.serialize(obj);
        var parsed = typeof text === 'string' ? JSON.parse(text) : text;
        if (parsed && Array.isArray(parsed.components)) {
          return deserializeModel(parsed, catMap);
        }
      } catch (e) { /* 忽略 */ }
    }
    return null;
  }

  /* ================================================================== */
  /* ERC 電路規則檢查                                                    */
  /* ================================================================== */

  function ercCheck(model, catMap, netInfo) {
    var issues = [];
    function add(level, msg, compId) {
      issues.push({ level: level, msg: msg, compId: compId || null });
    }
    if (!model.components.length) {
      add('info', '畫布是空的：從左側面板點選元件，再點畫布放置。');
      return issues;
    }
    var hasGround = model.components.some(function (c) { return c.type === 'ground'; });
    var hasSource = model.components.some(function (c) {
      return ['vdc', 'battery', 'vac', 'vsquare', 'idc', 'clock', 'logic_input']
        .indexOf(c.type) >= 0;
    });
    if (!hasGround) add('warn', '沒有接地元件：求解將以電源負端為參考點，建議加入接地。');
    if (!hasSource) add('warn', '沒有任何電源或邏輯輸入，電路不會有訊號。');

    /* 浮接接腳：所在網只有自己一個接腳 */
    model.components.forEach(function (comp) {
      var def = catMap[comp.type];
      if (!def) return;
      def.pins.forEach(function (pin, i) {
        var netId = netOfPin(netInfo, comp.id, i);
        var net = netId && netInfo.netById[netId];
        if (net && net.pins.length < 2) {
          var optional = (comp.type === 'opamp' || comp.type === 'comparator') &&
            (pin.name === 'vcc' || pin.name === 'vee');
          var optional555 = comp.type === 'timer555' &&
            (pin.name === 'ctrl' || pin.name === 'reset');
          if (!optional && !optional555) {
            add('warn', comp.label + ' 的接腳「' + pin.name + '」未連接。', comp.id);
          }
        }
      });
    });

    /* 電壓源短路 / 輸出互短 */
    model.components.forEach(function (comp) {
      if (['vdc', 'battery', 'vac', 'vsquare'].indexOf(comp.type) >= 0) {
        var n0 = netOfPin(netInfo, comp.id, 0);
        var n1 = netOfPin(netInfo, comp.id, 1);
        if (n0 && n0 === n1) {
          add('error', comp.label + ' 正負端被短路！', comp.id);
        }
      }
    });
    var outputNets = {};
    model.components.forEach(function (comp) {
      var outPin = -1;
      if (LOGIC_GATES[comp.type]) outPin = (catMap[comp.type].pins.length - 1);
      if (comp.type === 'opamp' || comp.type === 'comparator') outPin = 2;
      if (comp.type === 'timer555') outPin = 2;
      if (comp.type === 'logic_input' || comp.type === 'clock') outPin = 0;
      if (outPin < 0) return;
      var netId = netOfPin(netInfo, comp.id, outPin);
      if (!netId) return;
      if (outputNets[netId] && outputNets[netId] !== comp.id) {
        var other = compById(model, outputNets[netId]);
        add('error', comp.label + ' 與 ' + (other ? other.label : '?') +
          ' 的輸出接在同一網，可能互短。', comp.id);
      } else {
        outputNets[netId] = comp.id;
      }
    });

    /* LED 限流啟發式檢查：陽極網直接接電壓源正端 */
    model.components.forEach(function (comp) {
      if (comp.type !== 'led') return;
      var anodeNet = netOfPin(netInfo, comp.id, 0);
      var net = anodeNet && netInfo.netById[anodeNet];
      if (!net) return;
      var direct = net.pins.some(function (pr) {
        var other = compById(model, pr.compId);
        return other && (other.type === 'vdc' || other.type === 'battery') && pr.pin === 0;
      });
      if (direct) {
        add('warn', comp.label + ' 陽極直接接電源，缺少限流電阻，電流可能過大。', comp.id);
      }
    });

    /* 555 電源腳 */
    model.components.forEach(function (comp) {
      if (comp.type !== 'timer555') return;
      var def = catMap[comp.type];
      ['vcc', 'gnd'].forEach(function (pinName) {
        var idx = def.pins.findIndex(function (p) { return p.name === pinName; });
        var netId = netOfPin(netInfo, comp.id, idx);
        var net = netId && netInfo.netById[netId];
        if (net && net.pins.length < 2) {
          add('error', comp.label + ' 的 ' + pinName + ' 腳未接電源/接地。', comp.id);
        }
      });
    });

    /* 重複接線 */
    var seenWire = {};
    model.wires.forEach(function (w) {
      var k1 = pinKey(w.a.c, w.a.p), k2 = pinKey(w.b.c, w.b.p);
      var key = k1 < k2 ? k1 + '|' + k2 : k2 + '|' + k1;
      if (seenWire[key]) add('info', '有重複的接線，可刪除其一。');
      seenWire[key] = 1;
      if (w.a.c === w.b.c) {
        var comp = compById(model, w.a.c);
        add('warn', (comp ? comp.label : '元件') + ' 的兩個接腳被直接相連。', w.a.c);
      }
    });
    return issues;
  }

  /* ================================================================== */
  /* 內建簡化求解器（MNA 改良節點法）                                    */
  /* ================================================================== */

  var VT = 0.02585;

  function sourceVoltageAt(comp, t) {
    var props = comp.props || {};
    switch (comp.type) {
      case 'vdc':
      case 'battery':
        return comp.value;
      case 'vac': {
        var freq = num(props.freq, 1000);
        var phase = num(props.phase, 0) * Math.PI / 180;
        return num(props.offset, 0) +
          comp.value * Math.sin(2 * Math.PI * freq * t + phase);
      }
      case 'vsquare': {
        var f = Math.max(1e-9, comp.value);
        var duty = clamp(num(props.duty, 50), 0, 100) / 100;
        var frac = ((t * f) % 1 + 1) % 1;
        return frac < duty ? num(props.vhigh, 5) : num(props.vlow, 0);
      }
      case 'clock': {
        var f2 = Math.max(1e-9, comp.value);
        var duty2 = clamp(num(props.duty, 50), 0, 100) / 100;
        var frac2 = ((t * f2) % 1 + 1) % 1;
        return frac2 < duty2 ? num(props.vhigh, 5) : 0;
      }
      default:
        return comp.value;
    }
  }

  function diodeParams(comp) {
    /* 以 Vf（1mA 時）反推 Is */
    var vf = comp.type === 'zener' ? 0.7 : Math.max(0.1, num(comp.value, 0.7));
    var is = 1e-3 / Math.exp(vf / VT);
    return { vf: vf, is: is };
  }

  function diodeCurrent(comp, vd) {
    var p = diodeParams(comp);
    var v = clamp(vd, -30, p.vf + 0.22);
    var i = p.is * (Math.exp(v / VT) - 1);
    if (comp.type === 'zener') {
      var vz = Math.max(0.5, num(comp.value, 5.1));
      if (vd < -vz + 0.2) {
        var u = clamp(-vd - vz, -1, 0.18);
        i += -1e-3 * Math.exp(u / VT);
      }
    }
    return i;
  }

  /* 解線性系統 Ax=b（高斯消去 + 部分主元） */
  function solveLinear(A, b) {
    var n = b.length;
    var M = A.map(function (row, i) { return row.concat([b[i]]); });
    var col, row, k;
    for (col = 0; col < n; col++) {
      var pivot = col;
      var best = Math.abs(M[col][col]);
      for (row = col + 1; row < n; row++) {
        if (Math.abs(M[row][col]) > best) {
          best = Math.abs(M[row][col]); pivot = row;
        }
      }
      if (best < 1e-14) return null;
      if (pivot !== col) { var tmp = M[col]; M[col] = M[pivot]; M[pivot] = tmp; }
      var div = M[col][col];
      for (row = col + 1; row < n; row++) {
        var factor = M[row][col] / div;
        if (factor === 0) continue;
        for (k = col; k <= n; k++) M[row][k] -= factor * M[col][k];
      }
    }
    var x = new Array(n).fill(0);
    for (row = n - 1; row >= 0; row--) {
      var sum = M[row][n];
      for (k = row + 1; k < n; k++) sum -= M[row][k] * x[k];
      x[row] = sum / M[row][row];
    }
    return x;
  }

  function createSimState(model) {
    var state = {
      time: 0, capV: {}, indI: {}, dffQ: {}, dffClk: {},
      timerOut: {}, voltages: {}
    };
    model.components.forEach(function (comp) {
      if (comp.type === 'capacitor') state.capV[comp.id] = num(comp.props && comp.props.v0, 0);
      if (comp.type === 'inductor') state.indI[comp.id] = num(comp.props && comp.props.i0, 0);
      if (comp.type === 'dff') {
        state.dffQ[comp.id] = comp.state && comp.state.q ? 1 : 0;
        state.dffClk[comp.id] = 0;
      }
      if (comp.type === 'timer555') {
        state.timerOut[comp.id] = comp.state && comp.state.out ? 1 : 0;
      }
    });
    return state;
  }

  /* 主求解：opts {time, dt(null=DC), state, advance, prevVoltages}
     回傳 {ok, voltages, results, warnings, netInfo, error, source} */
  function solveModel(model, catMap, opts) {
    opts = opts || {};
    var t = num(opts.time, 0);
    var dt = opts.dt == null ? null : Math.max(1e-12, opts.dt);
    var state = opts.state || createSimState(model);
    var netInfo = buildNets(model, catMap);
    var warnings = [];

    /* 參考網：所有含接地元件的網；無接地時取第一個電壓源負端 */
    var refNets = {};
    netInfo.nets.forEach(function (net) { if (net.isGround) refNets[net.id] = 1; });
    if (!Object.keys(refNets).length) {
      var refComp = model.components.filter(function (c) {
        return ['vdc', 'battery', 'vac', 'vsquare'].indexOf(c.type) >= 0;
      })[0];
      if (refComp) {
        var rn = netOfPin(netInfo, refComp.id, 1);
        if (rn) refNets[rn] = 1;
      }
      if (!Object.keys(refNets).length && netInfo.nets.length) {
        refNets[netInfo.nets[0].id] = 1;
      }
      warnings.push('無接地元件，已自動選參考點（0V）。');
    }

    var nodeIndex = {};
    var nodeCount = 0;
    netInfo.nets.forEach(function (net) {
      if (!refNets[net.id]) { nodeIndex[net.id] = nodeCount; nodeCount += 1; }
    });

    function netIdx(compId, pin) {
      var netId = netOfPin(netInfo, compId, pin);
      if (!netId || refNets[netId]) return -1;
      return nodeIndex[netId];
    }
    function netVoltage(voltages, compId, pin) {
      var netId = netOfPin(netInfo, compId, pin);
      if (!netId || refNets[netId]) return 0;
      return num(voltages[netId], 0);
    }
    function pinConnected(compId, pin) {
      var netId = netOfPin(netInfo, compId, pin);
      var net = netId && netInfo.netById[netId];
      return !!(net && net.pins.length >= 2);
    }

    /* 電壓源分支清單（每輪迭代依非線性狀態重建值，分支數固定） */
    var branches = [];
    model.components.forEach(function (comp) {
      var def = catMap[comp.type];
      if (!def) return;
      function branch(plusPin, minusPin, kind) {
        branches.push({
          compId: comp.id, kind: kind,
          plus: plusPin == null ? -2 : netIdx(comp.id, plusPin),
          minus: minusPin == null ? -2 : netIdx(comp.id, minusPin),
          plusPin: plusPin, minusPin: minusPin
        });
      }
      switch (comp.type) {
        case 'vdc': case 'battery': case 'vac': case 'vsquare':
          branch(0, 1, 'vsource'); break;
        case 'clock':
          branch(0, 1, 'vsource'); break;
        case 'logic_input':
          branch(0, null, 'vsource'); break;
        case 'logic_and': case 'logic_or': case 'logic_nand':
        case 'logic_nor': case 'logic_xor': case 'logic_xnor':
        case 'logic_not': case 'logic_buffer':
          branch(def.pins.length - 1, null, 'gate'); break;
        case 'dff':
          branch(2, null, 'dffq'); branch(3, null, 'dffqbar'); break;
        case 'opamp': case 'comparator':
          branch(2, null, 'opamp'); break;
        case 'timer555':
          branch(2, 0, 'timer'); break;
        default:
          break;
      }
    });

    var size = nodeCount + branches.length;
    var voltages = {};
    netInfo.nets.forEach(function (net) {
      voltages[net.id] = refNets[net.id] ? 0
        : num((opts.prevVoltages || state.voltages || {})[net.id], 0);
    });
    var branchCurrents = {};
    var saturated = {};
    var timerCandidate = {};
    var junctionPrev = {};
    var converged = false;
    var maxIter = 80;

    /* SPICE 式 PN 接面電壓限制：避免指數模型 Newton 迭代衝過頭 */
    function limitJunction(vNew, vOld, vCrit) {
      if (vNew > vCrit - 0.2 && vNew - vOld > 2 * VT) {
        return vOld + VT * Math.log(1 + (vNew - vOld) / VT);
      }
      return vNew;
    }

    for (var iter = 0; iter < maxIter; iter++) {
      var A = [];
      var b = new Array(size).fill(0);
      for (var r = 0; r < size; r++) A.push(new Array(size).fill(0));

      function stampG(i, j, g) {
        if (i >= 0) A[i][i] += g;
        if (j >= 0) A[j][j] += g;
        if (i >= 0 && j >= 0) { A[i][j] -= g; A[j][i] -= g; }
      }
      function stampI(i, j, current) {
        /* 電流由節點 i 流向 j */
        if (i >= 0) b[i] -= current;
        if (j >= 0) b[j] += current;
      }
      function stampVCCS(i, j, cp, cm, gm) {
        /* 電流 i→j = gm*(Vcp - Vcm) */
        if (i >= 0 && cp >= 0) A[i][cp] += gm;
        if (i >= 0 && cm >= 0) A[i][cm] -= gm;
        if (j >= 0 && cp >= 0) A[j][cp] -= gm;
        if (j >= 0 && cm >= 0) A[j][cm] += gm;
      }
      /* gmin 防奇異 */
      for (var gi = 0; gi < nodeCount; gi++) A[gi][gi] += 1e-9;

      model.components.forEach(function (comp) {
        var def = catMap[comp.type];
        if (!def) return;
        var props = comp.props || {};
        function idx(pin) { return netIdx(comp.id, pin); }
        function pv(pin) { return netVoltage(voltages, comp.id, pin); }
        switch (comp.type) {
          case 'resistor': case 'lamp': case 'buzzer': case 'motor':
          case 'relay_coil': {
            var resistance = Math.max(1e-6, Math.abs(num(comp.value, 1000)) || 1000);
            stampG(idx(0), idx(1), 1 / resistance);
            break;
          }
          case 'potentiometer': {
            var total = Math.max(1, Math.abs(num(comp.value, 10000)));
            var f = clamp(num(props.wiper, 50), 0, 100) / 100;
            stampG(idx(0), idx(1), 1 / (total * (1 - f) + 0.1));
            stampG(idx(1), idx(2), 1 / (total * f + 0.1));
            break;
          }
          case 'fuse': case 'ammeter':
            stampG(idx(0), idx(1), 100);
            break;
          case 'voltmeter':
            stampG(idx(0), idx(1), 1e-7);
            break;
          case 'probe': case 'logic_output':
            stampG(idx(0), -1, 1e-7);
            break;
          case 'switch': case 'pushbutton': {
            var closed = !!(comp.state && comp.state.closed);
            stampG(idx(0), idx(1), closed ? 100 : 1e-9);
            break;
          }
          case 'capacitor': {
            if (dt == null) {
              stampG(idx(0), idx(1), 1e-12);
            } else {
              var geq = Math.max(1e-15, Math.abs(num(comp.value, 1e-6))) / dt;
              var vPrev = num(state.capV[comp.id], num(props.v0, 0));
              stampG(idx(0), idx(1), geq);
              stampI(idx(0), idx(1), -geq * vPrev);
            }
            break;
          }
          case 'inductor': {
            var dcr = Math.max(0, num(props.dcr, 0.1));
            if (dt == null) {
              stampG(idx(0), idx(1), 1 / Math.max(0.001, dcr));
            } else {
              var ldt = Math.max(1e-12, Math.abs(num(comp.value, 1e-3))) / dt;
              var geqL = 1 / (ldt + dcr);
              var iPrev = num(state.indI[comp.id], num(props.i0, 0));
              stampG(idx(0), idx(1), geqL);
              stampI(idx(0), idx(1), ldt * iPrev * geqL);
            }
            break;
          }
          case 'diode': case 'led': case 'zener': {
            var vdRaw = pv(0) - pv(1);
            var vdOld = junctionPrev[comp.id];
            if (vdOld == null) vdOld = 0;
            junctionPrev[comp.id] = vdRaw;
            var dParams = diodeParams(comp);
            var vd = limitJunction(vdRaw, vdOld, dParams.vf);
            if (comp.type === 'zener') {
              var vzLim = Math.max(0.5, num(comp.value, 5.1));
              vd = -limitJunction(-vd, -vdOld, vzLim);
            }
            vd = clamp(vd, -40, dParams.vf + 0.22);
            var iNow = diodeCurrent(comp, vd);
            var dv = 1e-4;
            var g = (diodeCurrent(comp, vd + dv) -
              diodeCurrent(comp, vd - dv)) / (2 * dv);
            g = clamp(g, 1e-12, 50);
            stampG(idx(0), idx(1), g);
            stampI(idx(0), idx(1), iNow - g * vd);
            break;
          }
          case 'idc': {
            /* 電流由負端經電源流向正端 */
            stampI(idx(1), idx(0), comp.value);
            break;
          }
          case 'bjt_npn': case 'bjt_pnp': {
            var npn = comp.type === 'bjt_npn';
            var beta = clamp(Math.abs(num(comp.value, 100)) || 100, 1, 2000);
            var vbe0 = num(props.vbe, 0.7);
            var isb = 1e-5 / Math.exp(vbe0 / VT);
            var vbeRaw = npn ? (pv(0) - pv(2)) : (pv(2) - pv(0));
            var vce = npn ? (pv(1) - pv(2)) : (pv(2) - pv(1));
            var vbeOld = junctionPrev[comp.id];
            if (vbeOld == null) vbeOld = 0;
            junctionPrev[comp.id] = vbeRaw;
            var vbe = clamp(limitJunction(vbeRaw, vbeOld, vbe0),
              -2, vbe0 + 0.18);
            var ib = isb * Math.exp(vbe / VT);
            var gbe = clamp(ib / VT, 1e-12, 5);
            var satScale = clamp(vce / 0.25, 0.02, 1);
            var ic = beta * ib * satScale;
            var gm = beta * gbe * satScale;
            if (npn) {
              stampG(idx(0), idx(2), gbe);
              stampI(idx(0), idx(2), ib - gbe * vbe);
              stampVCCS(idx(1), idx(2), idx(0), idx(2), gm);
              stampI(idx(1), idx(2), ic - gm * vbe);
            } else {
              stampG(idx(2), idx(0), gbe);
              stampI(idx(2), idx(0), ib - gbe * vbe);
              stampVCCS(idx(2), idx(1), idx(2), idx(0), gm);
              stampI(idx(2), idx(1), ic - gm * vbe);
            }
            break;
          }
          case 'mosfet_n': case 'mosfet_p': {
            var nmos = comp.type === 'mosfet_n';
            var k = Math.max(1e-9, Math.abs(num(comp.value, 0.02)));
            var vth = Math.abs(num(props.vth, 2));
            var vgs = nmos ? (pv(0) - pv(2)) : (pv(2) - pv(0));
            var vds = nmos ? (pv(1) - pv(2)) : (pv(2) - pv(1));
            var id = 0, gmM = 0, gds = 1e-9;
            var vov = vgs - vth;
            if (vov > 0) {
              if (vds >= vov) {
                id = k * vov * vov * (1 + 0.01 * Math.max(0, vds));
                gmM = 2 * k * vov;
                gds = k * vov * vov * 0.01 + 1e-9;
              } else if (vds > 0) {
                id = k * (2 * vov * vds - vds * vds);
                gmM = 2 * k * vds;
                gds = 2 * k * (vov - vds) + 1e-9;
              }
            }
            var ieq = id - gmM * vgs - gds * vds;
            if (nmos) {
              stampG(idx(1), idx(2), gds);
              stampVCCS(idx(1), idx(2), idx(0), idx(2), gmM);
              stampI(idx(1), idx(2), ieq);
            } else {
              stampG(idx(2), idx(1), gds);
              stampVCCS(idx(2), idx(1), idx(2), idx(0), gmM);
              stampI(idx(2), idx(1), ieq);
            }
            stampG(idx(0), idx(2), 1e-10);
            break;
          }
          case 'opamp': case 'comparator': {
            stampG(idx(0), -1, 1e-10);
            stampG(idx(1), -1, 1e-10);
            break;
          }
          case 'timer555': {
            var vccNet = pv(7);
            var vcc = pinConnected(comp.id, 7) && vccNet > 0.5 ? vccNet : 5;
            var outState = state.timerOut[comp.id] ? 1 : 0;
            var vTrig = pv(1), vThres = pv(5), vReset = pv(3);
            var next = outState;
            if (pinConnected(comp.id, 3) && vReset < 0.7) next = 0;
            else if (pinConnected(comp.id, 1) && vTrig < vcc / 3) next = 1;
            else if (pinConnected(comp.id, 5) && vThres > 2 * vcc / 3) next = 0;
            timerCandidate[comp.id] = next;
            /* 放電腳：輸出低時導通到 gnd 腳 */
            if (!next) stampG(idx(6), idx(0), 0.2);
            else stampG(idx(6), idx(0), 1e-9);
            stampG(idx(4), idx(0), 1e-6);
            stampG(idx(1), idx(0), 1e-9);
            stampG(idx(5), idx(0), 1e-9);
            break;
          }
          case 'dff': {
            stampG(idx(0), -1, 1e-9);
            stampG(idx(1), -1, 1e-9);
            break;
          }
          default: {
            if (LOGIC_GATES[comp.type]) {
              for (var pi = 0; pi < def.pins.length - 1; pi++) {
                stampG(idx(pi), -1, 1e-9);
              }
            }
            break;
          }
        }
      });

      /* 電壓源分支方程式 */
      branches.forEach(function (br, bi) {
        var row = nodeCount + bi;
        var comp = compById(model, br.compId);
        if (br.plus >= 0) { A[br.plus][row] += 1; A[row][br.plus] += 1; }
        if (br.minus >= 0) { A[br.minus][row] -= 1; A[row][br.minus] -= 1; }
        var props = comp.props || {};
        if (br.kind === 'vsource') {
          if (comp.type === 'logic_input') {
            b[row] = (comp.state && comp.state.level ? 1 : 0) * num(props.vcc, 5);
          } else {
            b[row] = sourceVoltageAt(comp, t);
          }
        } else if (br.kind === 'gate') {
          var vccG = num(props.vcc, 5);
          var inputs = [];
          var defG = catMap[comp.type];
          for (var gi2 = 0; gi2 < defG.pins.length - 1; gi2++) {
            inputs.push(netVoltage(voltages, comp.id, gi2) > vccG / 2 ? 1 : 0);
          }
          b[row] = gateEval(comp.type, inputs) * vccG;
        } else if (br.kind === 'dffq' || br.kind === 'dffqbar') {
          var q = state.dffQ[comp.id] ? 1 : 0;
          b[row] = (br.kind === 'dffq' ? q : 1 - q) * num(props.vcc, 5);
        } else if (br.kind === 'timer') {
          var vccT = pinConnected(comp.id, 7)
            ? netVoltage(voltages, comp.id, 7) : 5;
          if (!(vccT > 0.5)) vccT = 5;
          var outNow = timerCandidate[comp.id] != null
            ? timerCandidate[comp.id] : (state.timerOut[comp.id] ? 1 : 0);
          b[row] = outNow ? vccT * 0.95 : 0.1;
        } else if (br.kind === 'opamp') {
          var vccRail = pinConnected(comp.id, 3)
            ? netVoltage(voltages, comp.id, 3) : Math.abs(num(comp.value, 15));
          var veeRail = pinConnected(comp.id, 4)
            ? netVoltage(voltages, comp.id, 4) : -Math.abs(num(comp.value, 15));
          if (comp.type === 'comparator' && !pinConnected(comp.id, 3)) {
            vccRail = Math.abs(num(comp.value, 5));
          }
          if (comp.type === 'comparator' && !pinConnected(comp.id, 4)) veeRail = 0;
          var vDiff = netVoltage(voltages, comp.id, 1) -
            netVoltage(voltages, comp.id, 0);
          saturated[comp.id] = false;
          if (comp.type === 'comparator') {
            b[row] = vDiff >= 0 ? vccRail - 0.1 : veeRail + 0.1;
          } else {
            var gain = 3000;
            var ideal = gain * vDiff;
            var hi = vccRail - 0.5, lo = veeRail + 0.5;
            if (ideal > hi && iter > 0) {
              b[row] = hi; saturated[comp.id] = true;
            } else if (ideal < lo && iter > 0) {
              b[row] = lo; saturated[comp.id] = true;
            } else {
              /* Vout - gain*V+ + gain*V- = 0 */
              var iPlus = netIdx(comp.id, 1);
              var iMinus = netIdx(comp.id, 0);
              if (iPlus >= 0) A[row][iPlus] -= gain;
              if (iMinus >= 0) A[row][iMinus] += gain;
              b[row] = 0;
            }
          }
        }
      });

      var x = size ? solveLinear(A, b) : [];
      if (!x) {
        return {
          ok: false, voltages: voltages, results: {}, warnings: warnings,
          netInfo: netInfo, source: '內建簡化求解器',
          error: '矩陣奇異：可能有浮接節點或電壓源互短，請檢查接線與接地。'
        };
      }
      var maxDelta = 0;
      var nextVoltages = {};
      netInfo.nets.forEach(function (net) {
        var v = refNets[net.id] ? 0 : x[nodeIndex[net.id]];
        if (!isFinite(v)) v = 0;
        v = clamp(v, -1e6, 1e6);
        nextVoltages[net.id] = v;
        maxDelta = Math.max(maxDelta, Math.abs(v - voltages[net.id]));
      });
      branches.forEach(function (br, bi) {
        branchCurrents[br.compId + ':' + br.kind] = x[nodeCount + bi];
      });
      /* 阻尼 + 步長限制，避免二極體/BJT 指數模型迭代爆炸（SPICE 式限制） */
      var damp = iter < 3 ? 1 : 0.75;
      var hasNonlinear = model.components.some(function (c) {
        return ['diode', 'led', 'zener', 'bjt_npn', 'bjt_pnp',
          'mosfet_n', 'mosfet_p'].indexOf(c.type) >= 0;
      });
      netInfo.nets.forEach(function (net) {
        var delta = damp * (nextVoltages[net.id] - voltages[net.id]);
        if (hasNonlinear) delta = clamp(delta, -2, 2);
        voltages[net.id] = voltages[net.id] + delta;
      });
      if (maxDelta < 1e-7) { converged = true; break; }
      if (iter === maxIter - 1 && maxDelta > 0.05) {
        warnings.push('迭代未完全收斂（可能有邏輯振盪或強非線性），結果僅供參考。');
      }
    }

    /* 元件結果 */
    var results = {};
    model.components.forEach(function (comp) {
      var def = catMap[comp.type];
      if (!def) return;
      var props = comp.props || {};
      function pv(pin) { return netVoltage(voltages, comp.id, pin); }
      var voltage = def.pins.length >= 2 ? pv(0) - pv(1) : pv(0);
      var current = 0;
      var extra = {};
      switch (comp.type) {
        case 'resistor': case 'lamp': case 'buzzer': case 'motor':
        case 'relay_coil': {
          var rr = Math.max(1e-6, Math.abs(num(comp.value, 1000)) || 1000);
          current = voltage / rr;
          if (comp.type === 'lamp') {
            extra.brightness = clamp(Math.abs(voltage * current) /
              Math.max(0.01, num(props.rating, 1)), 0, 1.4);
          }
          break;
        }
        case 'potentiometer': {
          var f2 = clamp(num(props.wiper, 50), 0, 100) / 100;
          var tot = Math.max(1, Math.abs(num(comp.value, 10000)));
          current = (pv(0) - pv(1)) / (tot * (1 - f2) + 0.1);
          extra.wiperVoltage = pv(1);
          break;
        }
        case 'switch': case 'pushbutton':
          current = voltage / ((comp.state && comp.state.closed) ? 0.01 : 1e9);
          extra.closed = !!(comp.state && comp.state.closed);
          break;
        case 'fuse': case 'ammeter':
          current = voltage / 0.01;
          extra.reading = current;
          break;
        case 'voltmeter':
          current = voltage * 1e-7;
          extra.reading = voltage;
          break;
        case 'probe': case 'logic_output':
          voltage = pv(0);
          current = voltage * 1e-7;
          extra.level = voltage > 2.5 ? 1 : 0;
          extra.reading = voltage;
          break;
        case 'capacitor': {
          if (dt == null) current = 0;
          else {
            var geqC = Math.abs(num(comp.value, 1e-6)) / dt;
            current = geqC * (voltage - num(state.capV[comp.id], 0));
          }
          extra.charge = Math.abs(num(comp.value, 1e-6)) * voltage;
          break;
        }
        case 'inductor': {
          if (dt == null) {
            current = voltage / Math.max(0.001, num(props.dcr, 0.1));
          } else {
            var ldt2 = Math.abs(num(comp.value, 1e-3)) / dt;
            var geqL2 = 1 / (ldt2 + Math.max(0, num(props.dcr, 0.1)));
            current = geqL2 * voltage +
              ldt2 * num(state.indI[comp.id], 0) * geqL2;
          }
          break;
        }
        case 'diode': case 'led': case 'zener':
          current = diodeCurrent(comp, voltage);
          if (comp.type === 'led') {
            extra.brightness = clamp(current / 0.02, 0, 1.6);
          }
          break;
        case 'vdc': case 'battery': case 'vac': case 'vsquare': case 'clock':
          current = num(branchCurrents[comp.id + ':vsource'], 0);
          break;
        case 'logic_input':
          voltage = pv(0);
          current = num(branchCurrents[comp.id + ':vsource'], 0);
          extra.level = comp.state && comp.state.level ? 1 : 0;
          break;
        case 'idc':
          current = -comp.value;
          break;
        case 'bjt_npn': case 'bjt_pnp': {
          var npn2 = comp.type === 'bjt_npn';
          var vbe2 = npn2 ? pv(0) - pv(2) : pv(2) - pv(0);
          var beta2 = clamp(Math.abs(num(comp.value, 100)) || 100, 1, 2000);
          var isb2 = 1e-5 / Math.exp(num(props.vbe, 0.7) / VT);
          var ib2 = isb2 * Math.exp(clamp(vbe2, -2, 1.2) / VT);
          var vce2 = npn2 ? pv(1) - pv(2) : pv(2) - pv(1);
          current = beta2 * ib2 * clamp(vce2 / 0.25, 0.02, 1);
          voltage = vce2;
          extra.ib = ib2; extra.vbe = vbe2; extra.ic = current;
          extra.region = vbe2 < 0.4 ? '截止' : (vce2 < 0.3 ? '飽和' : '主動');
          break;
        }
        case 'mosfet_n': case 'mosfet_p': {
          var nmos2 = comp.type === 'mosfet_n';
          var vgs2 = nmos2 ? pv(0) - pv(2) : pv(2) - pv(0);
          var vds2 = nmos2 ? pv(1) - pv(2) : pv(2) - pv(1);
          var k2 = Math.abs(num(comp.value, 0.02));
          var vov2 = vgs2 - Math.abs(num(props.vth, 2));
          current = vov2 <= 0 ? 0
            : (vds2 >= vov2 ? k2 * vov2 * vov2
              : k2 * Math.max(0, 2 * vov2 * vds2 - vds2 * vds2));
          voltage = vds2;
          extra.vgs = vgs2;
          extra.region = vov2 <= 0 ? '截止' : (vds2 >= vov2 ? '飽和' : '線性');
          break;
        }
        case 'opamp': case 'comparator':
          voltage = pv(2);
          current = num(branchCurrents[comp.id + ':opamp'], 0);
          extra.vdiff = pv(1) - pv(0);
          extra.saturated = !!saturated[comp.id];
          break;
        case 'timer555':
          voltage = pv(2) - pv(0);
          current = num(branchCurrents[comp.id + ':timer'], 0);
          extra.out = timerCandidate[comp.id] != null
            ? timerCandidate[comp.id] : (state.timerOut[comp.id] ? 1 : 0);
          break;
        case 'dff':
          voltage = pv(2);
          current = num(branchCurrents[comp.id + ':dffq'], 0);
          extra.q = state.dffQ[comp.id] ? 1 : 0;
          break;
        case 'ground':
          voltage = 0; current = 0;
          break;
        default:
          if (LOGIC_GATES[comp.type]) {
            voltage = pv(def.pins.length - 1);
            current = num(branchCurrents[comp.id + ':gate'], 0);
            extra.level = voltage > num(props.vcc, 5) / 2 ? 1 : 0;
          }
          break;
      }
      if (!isFinite(current)) current = 0;
      if (!isFinite(voltage)) voltage = 0;
      results[comp.id] = {
        voltage: voltage, current: current,
        power: voltage * current, extra: extra
      };
    });

    /* 過載警告 */
    model.components.forEach(function (comp) {
      var res = results[comp.id];
      if (!res) return;
      var props = comp.props || {};
      if (comp.type === 'resistor' &&
          Math.abs(res.power) > num(props.rating, 0.25)) {
        warnings.push(comp.label + ' 功耗 ' + fmtP(Math.abs(res.power)) +
          ' 超過額定 ' + fmtP(num(props.rating, 0.25)) + '，可能過熱！');
      }
      if (comp.type === 'led' && res.current > 0.03) {
        warnings.push(comp.label + ' 電流 ' + fmtI(res.current) +
          ' 過大（一般 LED 約 20mA），請加大限流電阻。');
      }
      if (comp.type === 'fuse' && Math.abs(res.current) > Math.abs(num(comp.value, 1))) {
        warnings.push(comp.label + ' 電流超過額定 ' + fmtI(comp.value) + '，保險絲會熔斷（示意）。');
      }
      if ((comp.type === 'vdc' || comp.type === 'battery') &&
          Math.abs(res.current) > 5) {
        warnings.push(comp.label + ' 輸出電流 ' + fmtI(Math.abs(res.current)) +
          ' 很大，請檢查是否短路。');
      }
      if (comp.type === 'opamp' && res.extra.saturated) {
        warnings.push(comp.label + ' 輸出已飽和（貼近電源軌）。');
      }
    });

    /* 推進狀態（暫態 / 即時模式） */
    if (opts.advance) {
      model.components.forEach(function (comp) {
        var res = results[comp.id];
        if (comp.type === 'capacitor' && dt != null) {
          state.capV[comp.id] = netVoltage(voltages, comp.id, 0) -
            netVoltage(voltages, comp.id, 1);
        }
        if (comp.type === 'inductor' && dt != null && res) {
          state.indI[comp.id] = res.current;
        }
        if (comp.type === 'timer555' && timerCandidate[comp.id] != null) {
          state.timerOut[comp.id] = timerCandidate[comp.id];
        }
        if (comp.type === 'dff') {
          var vccD = num(comp.props && comp.props.vcc, 5);
          var clkNow = netVoltage(voltages, comp.id, 1) > vccD / 2 ? 1 : 0;
          var clkPrev = state.dffClk[comp.id] ? 1 : 0;
          if (clkNow && !clkPrev) {
            state.dffQ[comp.id] =
              netVoltage(voltages, comp.id, 0) > vccD / 2 ? 1 : 0;
          }
          state.dffClk[comp.id] = clkNow;
        }
      });
      state.voltages = clone(voltages);
      state.time = t;
    }

    return {
      ok: true, voltages: voltages, results: results,
      warnings: warnings, netInfo: netInfo,
      converged: converged, source: '內建簡化求解器', state: state
    };
  }

  /* 暫態模擬（內建）：probeNets 為 netId 陣列 */
  function simulateTransientLocal(model, catMap, opts) {
    opts = opts || {};
    var tStop = Math.max(1e-9, num(opts.tStop, 0.01));
    var dt = Math.max(1e-12, num(opts.dt, tStop / 1000));
    var steps = Math.floor(tStop / dt);
    var MAX_STEPS = 20000;
    var adjusted = false;
    if (steps > MAX_STEPS) {
      steps = MAX_STEPS;
      dt = tStop / steps;
      adjusted = true;
    }
    if (steps < 2) { steps = 2; dt = tStop / 2; }
    var probeNets = opts.probeNets || [];
    var state = createSimState(model);
    var time = [];
    var series = probeNets.map(function (netId) {
      return { netId: netId, name: netId, data: [] };
    });
    var last = null;
    for (var i = 0; i <= steps; i++) {
      var t = i * dt;
      last = solveModel(model, catMap, {
        time: t, dt: dt, state: state, advance: true
      });
      if (!last.ok) {
        return { ok: false, error: last.error, time: time, series: series };
      }
      time.push(t);
      series.forEach(function (s) {
        s.data.push(num(last.voltages[s.netId], 0));
      });
    }
    return {
      ok: true, time: time, series: series, dt: dt, steps: steps,
      adjusted: adjusted, last: last, source: '內建簡化求解器'
    };
  }

  /* ================================================================== */
  /* 核心引擎轉接層（KOS.pro.circuit，防禦式）                            */
  /* ================================================================== */

  function tryCall(fn, thisArg, argSets) {
    for (var i = 0; i < argSets.length; i++) {
      try {
        var out = fn.apply(thisArg, argSets[i]);
        if (out !== undefined && out !== null && out !== false) return out;
      } catch (e) { /* 試下一種呼叫方式 */ }
    }
    return null;
  }

  /* UI 元件 → 核心引擎規格：型別名、值、params、接腳對應
     （pinMap[UI 腳索引] = 核心腳索引，-1 表示核心無此腳，如 OpAmp 電源腳）。
     回傳 null 表示核心無法正確表示（PNP/PMOS），改用內建求解器。 */
  function coreSpecFor(comp) {
    var props = comp.props || {};
    var state = comp.state || {};
    function spec(coreType, value, params, pinMap) {
      return { coreType: coreType, value: value, params: params || {},
        pinMap: pinMap || [0, 1] };
    }
    switch (comp.type) {
      case 'resistor':
        return spec('resistor', comp.value, { rating: num(props.rating, 0.25) });
      case 'capacitor':
        return spec('capacitor', comp.value,
          { initialVoltage: num(props.v0, 0) });
      case 'inductor':
        return spec('inductor', comp.value, {
          initialCurrent: num(props.i0, 0),
          seriesResistance: Math.max(0.001, num(props.dcr, 0.1))
        });
      case 'ground':
        return spec('ground', 0, {}, [0]);
      case 'diode':
        return spec('diode', comp.value, {});
      case 'led': {
        var colorMap = { red: '紅', green: '綠', blue: '藍',
          yellow: '黃', white: '白' };
        return spec('led', comp.value, {
          vf: comp.value,
          color: colorMap[String(props.color || 'red').toLowerCase()] || '紅'
        });
      }
      case 'zener':
        return spec('zener-lite', comp.value, { vz: comp.value });
      case 'vdc': case 'battery':
        return spec('voltageSource', comp.value, { waveform: 'dc' });
      case 'vac':
        return spec('voltageSource', comp.value, {
          waveform: 'sine', amplitude: comp.value,
          frequency: num(props.freq, 1000), offset: num(props.offset, 0),
          phase: num(props.phase, 0)
        });
      case 'vsquare': {
        var vhigh = num(props.vhigh, 5), vlow = num(props.vlow, 0);
        return spec('voltageSource', comp.value, {
          waveform: 'square', amplitude: (vhigh - vlow) / 2,
          offset: (vhigh + vlow) / 2, frequency: comp.value,
          duty: clamp(num(props.duty, 50), 0, 100) / 100
        });
      }
      case 'clock': {
        var chigh = num(props.vhigh, 5);
        return spec('voltageSource', comp.value, {
          waveform: 'square', amplitude: chigh / 2, offset: chigh / 2,
          frequency: comp.value,
          duty: clamp(num(props.duty, 50), 0, 100) / 100
        });
      }
      case 'idc':
        return spec('currentSource', comp.value, { waveform: 'dc' });
      case 'logic_input':
        return spec('voltageSource',
          (state.level ? 1 : 0) * num(props.vcc, 5),
          { waveform: 'dc' }, [0]);
      case 'logic_output': case 'probe':
        return spec('probe', 0, {}, [0]);
      case 'switch':
        return spec('switch', state.closed ? 1 : 0,
          { closed: !!state.closed });
      case 'pushbutton':
        return spec('pushButton', state.closed ? 1 : 0,
          { pressed: !!state.closed });
      case 'potentiometer':
        return spec('potentiometer', comp.value, {
          position: clamp(num(props.wiper, 50), 0, 100) / 100
        }, [0, 1, 2]);
      case 'bjt_npn':
        /* UI 腳序 b,c,e → 核心 c,b,e */
        return spec('bjtNPN', comp.value, { beta: comp.value }, [1, 0, 2]);
      case 'mosfet_n':
        /* UI 腳序 g,d,s → 核心 d,g,s；核心 Id=½k(Vov)²，UI 為 k(Vov)² */
        return spec('mosfetN-lite', Math.abs(num(props.vth, 2)), {
          vth: Math.abs(num(props.vth, 2)),
          k: Math.abs(num(comp.value, 0.02)) * 2
        }, [1, 0, 2]);
      case 'bjt_pnp': case 'mosfet_p':
        return null;
      case 'opamp': case 'comparator':
        /* UI 腳序 in-,in+,out,vcc,vee → 核心 out,inPlus,inMinus */
        return spec('opamp-lite', 1000000, {
          gain: 1000000,
          vcc: Math.abs(num(comp.value, 15)),
          vee: comp.type === 'comparator' ? 0 : -Math.abs(num(comp.value, 15))
        }, [2, 1, 0, -1, -1]);
      case 'logic_and': case 'logic_or': case 'logic_nand':
      case 'logic_nor': case 'logic_xor': case 'logic_xnor':
        return spec({
          logic_and: 'andGate', logic_or: 'orGate', logic_nand: 'nandGate',
          logic_nor: 'norGate', logic_xor: 'xorGate', logic_xnor: 'xnorGate'
        }[comp.type], num(props.vcc, 5), { vcc: num(props.vcc, 5) },
        [0, 1, 2]);
      case 'logic_not': case 'logic_buffer':
        return spec(comp.type === 'logic_not' ? 'notGate' : 'bufferGate',
          num(props.vcc, 5), { vcc: num(props.vcc, 5) }, [0, 1]);
      case 'dff':
        /* UI 腳序 d,clk,q,qbar → 核心 clk,d,q,qbar */
        return spec('dFlipFlop-lite', num(props.vcc, 5), {
          vcc: num(props.vcc, 5), initialQ: state.q ? 1 : 0
        }, [1, 0, 2, 3]);
      case 'timer555':
        /* UI 腳序 gnd,trig,out,reset,ctrl,thres,dis,vcc
           → 核心 vcc,gnd,trig,thr,out,dis,rst,ctl */
        return spec('timer555', 5, { vcc: 5 }, [1, 2, 4, 6, 7, 3, 5, 0]);
      case 'lamp':
        return spec('lamp', comp.value, {
          resistance: comp.value, ratedPower: num(props.rating, 1)
        });
      case 'motor':
        return spec('motor-lite', comp.value, { resistance: comp.value });
      case 'buzzer':
        return spec('speaker-lite', comp.value, { resistance: comp.value });
      case 'fuse': case 'ammeter':
        return spec('resistor', 0.01, { rating: 100 });
      case 'voltmeter':
        return spec('resistor', 1e7, { rating: 100 });
      case 'relay_coil':
        return spec('resistor', comp.value, { rating: 10 });
      default:
        return spec(comp.coreType || comp.type, comp.value, {},
          null);
    }
  }

  function corePinFor(comp, uiPin) {
    var spec = coreSpecFor(comp);
    if (!spec) return -1;
    if (!spec.pinMap) return uiPin;
    return spec.pinMap[uiPin] == null ? -1 : spec.pinMap[uiPin];
  }

  function uiPinForCorePin(compType, corePin) {
    var probe = { type: compType, value: 0, props: {}, state: {} };
    var spec = coreSpecFor(probe);
    if (!spec || !spec.pinMap) return corePin;
    var idx = spec.pinMap.indexOf(corePin);
    return idx >= 0 ? idx : corePin;
  }

  /* 把 UI 模型建成核心電路物件；失敗回傳 null */
  function buildCoreCircuit(model, catMap) {
    var c = core();
    if (!c || typeof c.createCircuit !== 'function' ||
        typeof c.addComponent !== 'function' ||
        typeof c.connect !== 'function') return null;
    var circuit = tryCall(c.createCircuit, c,
      [[model.name], [], [{ name: model.name }]]);
    if (!circuit || typeof circuit !== 'object') return null;
    var idMap = {};
    var specs = {};
    var failed = 0;
    model.components.forEach(function (comp) {
      var spec = coreSpecFor(comp);
      if (!spec) { failed += 1; return; }
      specs[comp.id] = spec;
      var created = null;
      try {
        created = c.addComponent(circuit, spec.coreType, comp.x, comp.y, {
          id: comp.id, value: spec.value, label: comp.label,
          rotation: comp.rot * 90, params: spec.params
        });
      } catch (e) {
        created = tryCall(c.addComponent, c, [
          [circuit, spec.coreType, {
            id: comp.id, value: spec.value, label: comp.label,
            x: comp.x, y: comp.y, params: spec.params
          }]
        ]);
      }
      if (created === null) { failed += 1; return; }
      idMap[comp.id] = (created && typeof created === 'object' &&
        created.id != null) ? created.id : comp.id;
    });
    if (failed > 0 || (model.components.length && !Object.keys(idMap).length)) {
      return null;
    }
    /* 邏輯輸入在核心是電壓源，負端需接地 */
    var logicInputs = model.components.filter(function (comp) {
      return comp.type === 'logic_input';
    });
    if (logicInputs.length) {
      var groundComp = model.components.filter(function (comp) {
        return comp.type === 'ground';
      })[0];
      var groundId = groundComp ? idMap[groundComp.id] : null;
      if (!groundId) {
        try {
          var g = c.addComponent(circuit, 'ground', 0, 12,
            { id: '__ui_gnd', label: 'GND' });
          groundId = (g && g.id) || '__ui_gnd';
        } catch (e) { return null; }
      }
      logicInputs.forEach(function (comp) {
        try { c.connect(circuit, idMap[comp.id], 1, groundId, 0); }
        catch (e) { /* 忽略 */ }
      });
    }
    var wired = 0;
    model.wires.forEach(function (w) {
      var compA = compById(model, w.a.c);
      var compB = compById(model, w.b.c);
      if (!compA || !compB) return;
      var pinA = corePinFor(compA, w.a.p);
      var pinB = corePinFor(compB, w.b.p);
      if (pinA < 0 || pinB < 0) { wired += 1; return; }
      try {
        c.connect(circuit, idMap[w.a.c], pinA, idMap[w.b.c], pinB);
        wired += 1;
      } catch (e) { /* 計入未接 */ }
    });
    if (model.wires.length && wired < model.wires.length) return null;
    return { circuit: circuit, idMap: idMap, specs: specs };
  }

  function entriesOf(container) {
    var out = [];
    if (!container) return out;
    if (typeof Map !== 'undefined' && container instanceof Map) {
      container.forEach(function (v, k) { out.push([k, v]); });
      return out;
    }
    if (Array.isArray(container)) {
      container.forEach(function (v, i) {
        if (v && typeof v === 'object') {
          out.push([v.id != null ? v.id : (v.name != null ? v.name : i), v]);
        } else out.push([i, v]);
      });
      return out;
    }
    if (typeof container === 'object') {
      Object.keys(container).forEach(function (k) { out.push([k, container[k]]); });
    }
    return out;
  }

  function pickNum(obj, keys) {
    if (isNum(obj)) return obj;
    if (!obj || typeof obj !== 'object') return null;
    for (var i = 0; i < keys.length; i++) {
      if (isNum(obj[keys[i]])) return obj[keys[i]];
    }
    return null;
  }

  /* 核心 solveDC → 統一格式；對應不到足夠節點時回傳 null 改用內建 */
  function solveViaCore(model, catMap) {
    var c = core();
    if (!c || typeof c.solveDC !== 'function') return null;
    var built = buildCoreCircuit(model, catMap);
    if (!built) return null;
    var raw = tryCall(c.solveDC, c, [[built.circuit], [built.circuit, {}]]);
    if (!raw || typeof raw !== 'object' || raw.ok === false) return null;
    var netInfo = buildNets(model, catMap);
    var rawVoltages = raw.nodeVoltages || raw.voltages || raw.nodes ||
      raw.netVoltages || raw.nodeVoltage;
    if (!rawVoltages) return null;
    var lookup = {};
    entriesOf(rawVoltages).forEach(function (pair) {
      var v = pickNum(pair[1], ['voltage', 'v', 'value', 'volts']);
      if (v != null) lookup[String(pair[0])] = v;
    });
    if (!Object.keys(lookup).length) return null;
    var voltages = {};
    var mapped = 0, total = 0;
    netInfo.nets.forEach(function (net, netIdx) {
      if (net.isGround) { voltages[net.id] = 0; return; }
      total += 1;
      /* 精確對應：核心 netOfPin[核心元件id:核心腳索引] → 核心 net id
         → nodeVoltages[netId] */
      if (raw.netOfPin) {
        for (var pi = 0; pi < net.pins.length; pi++) {
          var pr0 = net.pins[pi];
          var comp0 = compById(model, pr0.compId);
          if (!comp0) continue;
          var corePin0 = corePinFor(comp0, pr0.pin);
          if (corePin0 < 0) continue;
          var coreNetId = raw.netOfPin[
            built.idMap[pr0.compId] + ':' + corePin0];
          if (coreNetId != null && lookup[String(coreNetId)] != null) {
            voltages[net.id] = lookup[String(coreNetId)];
            mapped += 1;
            return;
          }
        }
      }
      var candidates = [net.name, net.id, String(netIdx), 'N' + netIdx];
      net.pins.forEach(function (pr) {
        var comp = compById(model, pr.compId);
        var def = comp && catMap[comp.type];
        var pinName = def ? def.pins[pr.pin].name : pr.pin;
        candidates.push(pr.compId + ':' + pr.pin);
        candidates.push(pr.compId + '.' + pinName);
        if (comp) {
          candidates.push(comp.label + ':' + pr.pin);
          candidates.push(comp.label + '.' + pinName);
          candidates.push(comp.label + ':' + pinName);
        }
        if (built.idMap[pr.compId] != null) {
          candidates.push(built.idMap[pr.compId] + ':' + pr.pin);
          candidates.push(built.idMap[pr.compId] + '.' + pinName);
        }
      });
      var found = null;
      for (var i = 0; i < candidates.length; i++) {
        if (lookup[String(candidates[i])] != null) {
          found = lookup[String(candidates[i])];
          break;
        }
      }
      if (found != null) { voltages[net.id] = found; mapped += 1; }
      else voltages[net.id] = 0;
    });
    if (total > 0 && mapped < Math.ceil(total * 0.6)) return null;
    var results = {};
    var rawResults = raw.componentResults || raw.components || raw.results ||
      raw.elementResults;
    var byKey = {};
    entriesOf(rawResults).forEach(function (pair) {
      byKey[String(pair[0])] = pair[1];
      if (pair[1] && typeof pair[1] === 'object') {
        if (pair[1].id != null) byKey[String(pair[1].id)] = pair[1];
        if (pair[1].label != null) byKey[String(pair[1].label)] = pair[1];
        if (pair[1].name != null) byKey[String(pair[1].name)] = pair[1];
      }
    });
    model.components.forEach(function (comp) {
      var entry = byKey[comp.id] || byKey[comp.label] ||
        byKey[String(built.idMap[comp.id])];
      var def = catMap[comp.type];
      function pv(pin) {
        var netId = netOfPin(netInfo, comp.id, pin);
        return netId ? num(voltages[netId], 0) : 0;
      }
      var voltage = entry ? pickNum(entry, ['voltage', 'v', 'volts', 'vAcross']) : null;
      var current = entry ? pickNum(entry, ['current', 'i', 'amps', 'currentThrough']) : null;
      var power = entry ? pickNum(entry, ['power', 'p', 'watts']) : null;
      if (voltage == null) {
        voltage = def && def.pins.length >= 2 ? pv(0) - pv(1) : pv(0);
      }
      if (current == null) current = 0;
      if (power == null) power = voltage * current;
      var extra = {};
      if (entry && entry.extra && typeof entry.extra === 'object') {
        Object.keys(entry.extra).forEach(function (k) {
          extra[k] = entry.extra[k];
        });
      }
      if (comp.type === 'idc') current = -current;
      if (comp.type === 'led' && extra.brightness == null) {
        extra.brightness = clamp(current / 0.02, 0, 1.6);
      }
      if (comp.type === 'lamp') {
        extra.brightness = clamp(Math.abs(power) /
          Math.max(0.01, num(comp.props && comp.props.rating, 1)), 0, 1.4);
      }
      if (LOGIC_GATES[comp.type] || comp.type === 'logic_output' ||
          comp.type === 'probe') {
        extra.level = pv(def.pins.length - 1) > 2.5 ? 1 : 0;
      }
      results[comp.id] = {
        voltage: voltage, current: current, power: power, extra: extra
      };
    });
    var warnings = [];
    var rawWarnings = raw.warnings || raw.messages || raw.errors;
    if (Array.isArray(rawWarnings)) {
      rawWarnings.forEach(function (w) {
        warnings.push(typeof w === 'string' ? w : (w && w.msg) || String(w));
      });
    }
    return {
      ok: true, voltages: voltages, results: results, warnings: warnings,
      netInfo: netInfo, converged: true, source: '核心引擎 KOS.pro.circuit'
    };
  }

  /* 統一 DC 求解入口：核心優先，不可用時內建 */
  function solveDCUnified(model, catMap, opts) {
    opts = opts || {};
    if (!opts.forceLocal) {
      var viaCore = null;
      try { viaCore = solveViaCore(model, catMap); } catch (e) { viaCore = null; }
      if (viaCore) return viaCore;
    }
    return solveModel(model, catMap, opts);
  }

  /* 核心暫態 → 統一格式 */
  function transientViaCore(model, catMap, opts) {
    var c = core();
    if (!c || typeof c.simulateTransient !== 'function') return null;
    var built = buildCoreCircuit(model, catMap);
    if (!built) return null;
    var netInfo = buildNets(model, catMap);
    var probeSpecs = [];
    var probeOk = true;
    (opts.probeNets || []).forEach(function (netId) {
      var net = netInfo.netById[netId];
      var first = net && net.pins[0];
      var comp = first && compById(model, first.compId);
      var corePin = comp ? corePinFor(comp, first.pin) : -1;
      if (!comp || corePin < 0) { probeOk = false; return; }
      var coreId = built.idMap[comp.id];
      var coreDef = c.COMPONENT_TYPES &&
        c.COMPONENT_TYPES[built.specs[comp.id].coreType];
      var corePinName = coreDef && coreDef.pins[corePin];
      probeSpecs.push({
        netId: netId,
        name: net ? net.name : netId,
        compId: coreId,
        pin: corePin,
        key: corePinName ? coreId + ':' + corePinName : null,
        pinRef: coreId + ':' + corePin
      });
    });
    if (!probeOk || !probeSpecs.length) return null;
    var probeNames = probeSpecs.map(function (p) { return p.key || p.pinRef; });
    var probeRefs = probeSpecs.map(function (p) {
      return { componentId: p.compId, pin: p.pin };
    });
    var raw = tryCall(c.simulateTransient, c, [
      [built.circuit, { tStop: opts.tStop, dt: opts.dt, probes: probeRefs }],
      [built.circuit, { tStop: opts.tStop, dt: opts.dt, probes: probeNames }],
      [built.circuit, opts.tStop, opts.dt, probeNames],
      [built.circuit, { duration: opts.tStop, dt: opts.dt, probes: probeNames }]
    ]);
    if (!raw || typeof raw !== 'object' || raw.ok === false) return null;
    var time = raw.time || raw.times || raw.t || raw.timeAxis;
    if (!Array.isArray(time) || time.length < 2) return null;
    var rawSeries = raw.series || raw.traces || raw.waveforms || raw.data;
    if (!rawSeries) return null;
    var seriesList = [];
    entriesOf(rawSeries).forEach(function (pair) {
      var entry = pair[1];
      var data = null, name = String(pair[0]);
      if (Array.isArray(entry)) data = entry;
      else if (entry && typeof entry === 'object') {
        data = entry.data || entry.values || entry.voltage || entry.y;
        name = entry.name || entry.label || name;
      }
      if (Array.isArray(data) && data.length) {
        seriesList.push({ name: String(name), data: data.map(function (v) {
          return pickNum(v, ['voltage', 'v', 'value']) || 0;
        }) });
      }
    });
    if (!seriesList.length) return null;
    var series = probeSpecs.map(function (spec, i) {
      var match = seriesList.filter(function (s) {
        return s.name === spec.key || s.name === spec.name ||
          s.name === spec.pinRef;
      })[0] || seriesList[i];
      return {
        netId: spec.netId, name: spec.name,
        data: match ? match.data.slice(0, time.length) : []
      };
    });
    if (series.some(function (s) { return s.data.length < 2; })) return null;
    return {
      ok: true, time: time.slice(), series: series,
      dt: time.length > 1 ? time[1] - time[0] : opts.dt,
      steps: time.length - 1, adjusted: false,
      source: '核心引擎 KOS.pro.circuit'
    };
  }

  function transientUnified(model, catMap, opts) {
    if (!opts.forceLocal) {
      var viaCore = null;
      try { viaCore = transientViaCore(model, catMap, opts); }
      catch (e) { viaCore = null; }
      if (viaCore) return viaCore;
    }
    var local = simulateTransientLocal(model, catMap, opts);
    if (local.ok) {
      var netInfo = buildNets(model, catMap);
      local.series.forEach(function (s) {
        var net = netInfo.netById[s.netId];
        s.name = net ? net.name : s.netId;
      });
    }
    return local;
  }

  /* ================================================================== */
  /* 邏輯運算式解析與真值表                                              */
  /* ================================================================== */

  function tokenizeExpression(text) {
    var tokens = [];
    var i = 0;
    var s = String(text || '');
    while (i < s.length) {
      var ch = s.charAt(i);
      if (/\s/.test(ch)) { i += 1; continue; }
      if ('()&|^!~'.indexOf(ch) >= 0) {
        tokens.push({ kind: ch === '~' ? '!' : ch });
        i += 1; continue;
      }
      if (ch === '·' || ch === '*') { tokens.push({ kind: '&' }); i += 1; continue; }
      if (ch === '+') { tokens.push({ kind: '|' }); i += 1; continue; }
      if (/[A-Za-z0-9_]/.test(ch)) {
        var j = i;
        while (j < s.length && /[A-Za-z0-9_]/.test(s.charAt(j))) j += 1;
        var word = s.slice(i, j);
        var upper = word.toUpperCase();
        if (['AND', 'OR', 'NOT', 'XOR', 'NAND', 'NOR', 'XNOR'].indexOf(upper) >= 0) {
          tokens.push({ kind: upper });
        } else if (word === '0' || word === '1') {
          tokens.push({ kind: 'const', value: parseInt(word, 10) });
        } else {
          tokens.push({ kind: 'var', name: word });
        }
        i = j; continue;
      }
      throw new Error('運算式中有不認識的字元：' + ch);
    }
    return tokens;
  }

  /* 遞迴下降：OR < XOR < AND < NOT < 原子；NAND/NOR/XNOR 為二元運算子 */
  function parseExpression(text) {
    var tokens = tokenizeExpression(text);
    var pos = 0;
    var vars = [];
    function peek() { return tokens[pos]; }
    function eat(kind) {
      if (tokens[pos] && tokens[pos].kind === kind) { pos += 1; return true; }
      return false;
    }
    function parseOr() {
      var left = parseXor();
      while (peek() && (peek().kind === '|' || peek().kind === 'OR' ||
             peek().kind === 'NOR')) {
        var op = tokens[pos].kind; pos += 1;
        var right = parseXor();
        left = { op: op === 'NOR' ? 'nor' : 'or', a: left, b: right };
      }
      return left;
    }
    function parseXor() {
      var left = parseAnd();
      while (peek() && (peek().kind === '^' || peek().kind === 'XOR' ||
             peek().kind === 'XNOR')) {
        var op = tokens[pos].kind; pos += 1;
        var right = parseAnd();
        left = { op: op === 'XNOR' ? 'xnor' : 'xor', a: left, b: right };
      }
      return left;
    }
    function parseAnd() {
      var left = parseUnary();
      for (;;) {
        var tk = peek();
        if (tk && (tk.kind === '&' || tk.kind === 'AND' || tk.kind === 'NAND')) {
          var op = tk.kind; pos += 1;
          var right = parseUnary();
          left = { op: op === 'NAND' ? 'nand' : 'and', a: left, b: right };
        } else if (tk && (tk.kind === 'var' || tk.kind === 'const' ||
                   tk.kind === '(' || tk.kind === '!' || tk.kind === 'NOT')) {
          /* 並列視為 AND：A B、A(B) */
          var right2 = parseUnary();
          left = { op: 'and', a: left, b: right2 };
        } else break;
      }
      return left;
    }
    function parseUnary() {
      var tk = peek();
      if (tk && (tk.kind === '!' || tk.kind === 'NOT')) {
        pos += 1;
        return { op: 'not', a: parseUnary() };
      }
      return parseAtom();
    }
    function parseAtom() {
      var tk = tokens[pos];
      if (!tk) throw new Error('運算式不完整');
      if (tk.kind === '(') {
        pos += 1;
        var inner = parseOr();
        if (!eat(')')) throw new Error('缺少右括號 )');
        return inner;
      }
      if (tk.kind === 'var') {
        pos += 1;
        if (vars.indexOf(tk.name) < 0) vars.push(tk.name);
        return { op: 'var', name: tk.name };
      }
      if (tk.kind === 'const') {
        pos += 1;
        return { op: 'const', value: tk.value };
      }
      throw new Error('運算式語法錯誤，位置 ' + (pos + 1));
    }
    if (!tokens.length) throw new Error('請輸入邏輯運算式，例如 A AND (B OR NOT C)');
    var ast = parseOr();
    if (pos < tokens.length) throw new Error('運算式尾端有多餘內容');
    return { ast: ast, vars: vars };
  }

  function evalAst(node, env) {
    switch (node.op) {
      case 'const': return node.value ? 1 : 0;
      case 'var': return env[node.name] ? 1 : 0;
      case 'not': return evalAst(node.a, env) ? 0 : 1;
      case 'and': return evalAst(node.a, env) & evalAst(node.b, env);
      case 'or': return evalAst(node.a, env) | evalAst(node.b, env);
      case 'xor': return evalAst(node.a, env) ^ evalAst(node.b, env);
      case 'nand': return (evalAst(node.a, env) & evalAst(node.b, env)) ? 0 : 1;
      case 'nor': return (evalAst(node.a, env) | evalAst(node.b, env)) ? 0 : 1;
      case 'xnor': return (evalAst(node.a, env) ^ evalAst(node.b, env)) ? 0 : 1;
      default: return 0;
    }
  }

  function truthTableExpression(text) {
    var parsed;
    try {
      parsed = parseExpression(text);
    } catch (e) {
      return { ok: false, error: e.message };
    }
    var vars = parsed.vars;
    if (vars.length > 8) {
      return { ok: false, error: '變數最多 8 個（目前 ' + vars.length + ' 個）。' };
    }
    var rows = [];
    var total = Math.pow(2, vars.length);
    for (var i = 0; i < total; i++) {
      var env = {};
      var inputs = vars.map(function (name, vi) {
        var bit = (i >> (vars.length - 1 - vi)) & 1;
        env[name] = bit;
        return bit;
      });
      rows.push({ inputs: inputs, output: evalAst(parsed.ast, env) });
    }
    return {
      ok: true, vars: vars, rows: rows,
      minterms: rows.map(function (r, i) { return r.output ? i : -1; })
        .filter(function (i) { return i >= 0; }),
      sop: sopExpression(vars, rows)
    };
  }

  function sopExpression(vars, rows) {
    if (!vars.length) return rows.length && rows[0].output ? '1' : '0';
    var terms = [];
    rows.forEach(function (row) {
      if (!row.output) return;
      var lits = vars.map(function (name, i) {
        return row.inputs[i] ? name : '¬' + name;
      });
      terms.push(lits.length > 1 ? '(' + lits.join('∧') + ')' : lits[0]);
    });
    if (!terms.length) return '0';
    if (terms.length === rows.length) return '1';
    return terms.join(' ∨ ');
  }

  /* 從原理圖萃取真值表：邏輯輸入/開關為輸入，邏輯輸出/探棒/閘輸出為輸出 */
  function truthTableSchematic(model, catMap) {
    var inputs = model.components.filter(function (c) {
      return c.type === 'logic_input' || c.type === 'switch';
    });
    var outputs = model.components.filter(function (c) {
      return c.type === 'logic_output' || c.type === 'probe';
    });
    if (!outputs.length) {
      outputs = model.components.filter(function (c) { return LOGIC_GATES[c.type]; });
    }
    if (!inputs.length) {
      return { ok: false, error: '原理圖中沒有邏輯輸入或開關可作為輸入。' };
    }
    if (!outputs.length) {
      return { ok: false, error: '原理圖中沒有邏輯輸出、探棒或邏輯閘可作為輸出。' };
    }
    if (inputs.length > 6) {
      return { ok: false, error: '輸入最多 6 個（目前 ' + inputs.length + ' 個）。' };
    }
    var saved = inputs.map(function (c) { return clone(c.state || {}); });
    var rows = [];
    var total = Math.pow(2, inputs.length);
    for (var i = 0; i < total; i++) {
      var bits = inputs.map(function (comp, vi) {
        var bit = (i >> (inputs.length - 1 - vi)) & 1;
        comp.state = comp.state || {};
        if (comp.type === 'logic_input') comp.state.level = bit;
        else comp.state.closed = !!bit;
        return bit;
      });
      var solved = solveModel(model, catMap, {});
      var outBits = outputs.map(function (comp) {
        var def = catMap[comp.type];
        var pin = LOGIC_GATES[comp.type] ? def.pins.length - 1 : 0;
        var netId = netOfPin(solved.netInfo, comp.id, pin);
        var v = netId ? num(solved.voltages[netId], 0) : 0;
        return v > 2.5 ? 1 : 0;
      });
      rows.push({ inputs: bits, outputs: outBits, output: outBits[0] });
    }
    inputs.forEach(function (comp, i) { comp.state = saved[i]; });
    var vars = inputs.map(function (c) { return c.label; });
    return {
      ok: true, vars: vars, rows: rows,
      outputNames: outputs.map(function (c) { return c.label; }),
      minterms: rows.map(function (r, i) { return r.output ? i : -1; })
        .filter(function (i) { return i >= 0; }),
      sop: sopExpression(vars, rows)
    };
  }

  /* 核心 truthTable 嘗試（形狀明確才採用） */
  function truthTableViaCore(text) {
    var c = core();
    if (!c || typeof c.truthTable !== 'function') return null;
    var raw = tryCall(c.truthTable, c, [[text], [{ expression: text }]]);
    if (!raw || typeof raw !== 'object') return null;
    var rowsRaw = raw.rows || raw.table || (Array.isArray(raw) ? raw : null);
    var vars = raw.vars || raw.variables || raw.inputs;
    if (!Array.isArray(rowsRaw) || !Array.isArray(vars)) return null;
    if (rowsRaw.length !== Math.pow(2, vars.length)) return null;
    var rows = rowsRaw.map(function (r) {
      if (Array.isArray(r)) {
        return { inputs: r.slice(0, vars.length), output: r[vars.length] ? 1 : 0 };
      }
      return {
        inputs: r.inputs || vars.map(function (v) { return r[v] ? 1 : 0; }),
        output: (r.output != null ? r.output : r.y) ? 1 : 0
      };
    });
    return {
      ok: true, vars: vars.map(String), rows: rows,
      minterms: rows.map(function (r, i) { return r.output ? i : -1; })
        .filter(function (i) { return i >= 0; }),
      sop: sopExpression(vars.map(String), rows),
      source: '核心引擎'
    };
  }

  /* ================================================================== */
  /* 網表匯出 / BOM / 分析摘要                                           */
  /* ================================================================== */

  function spiceValue(comp) {
    var v = comp.value;
    if (!isNum(v)) return '0';
    if (v === 0) return '0';
    var abs = Math.abs(v);
    if (abs >= 1e6) return fmtPlain(v / 1e6) + 'Meg';
    if (abs >= 1e3) return fmtPlain(v / 1e3) + 'k';
    if (abs >= 1) return fmtPlain(v);
    if (abs >= 1e-3) return fmtPlain(v / 1e-3) + 'm';
    if (abs >= 1e-6) return fmtPlain(v / 1e-6) + 'u';
    if (abs >= 1e-9) return fmtPlain(v / 1e-9) + 'n';
    return fmtPlain(v / 1e-12) + 'p';
  }

  function exportNetlist(model, catMap) {
    var netInfo = buildNets(model, catMap);
    var lines = [];
    lines.push('* ' + (model.name || 'WhiskyBoss 電路') + '（WhiskyBoss Everything 匯出）');
    lines.push('* 教學示意，非專業設計依據。BJT/555 為簡化模型示意。');
    model.components.forEach(function (comp) {
      var def = catMap[comp.type];
      if (!def) return;
      var nodes = def.pins.map(function (pin, i) {
        var netId = netOfPin(netInfo, comp.id, i);
        var net = netId && netInfo.netById[netId];
        if (!net) return 'NC';
        return net.isGround ? '0' : net.name;
      });
      var label = comp.label.replace(/\s+/g, '_');
      var comment = ' ; ' + def.name;
      switch (comp.type) {
        case 'ground':
          lines.push('* ' + label + ' 接地 → 節點 0');
          break;
        case 'vdc': case 'battery':
          lines.push(label + ' ' + nodes[0] + ' ' + nodes[1] +
            ' DC ' + spiceValue(comp) + comment);
          break;
        case 'vac':
          lines.push(label + ' ' + nodes[0] + ' ' + nodes[1] + ' AC ' +
            spiceValue(comp) + ' SIN(0 ' + spiceValue(comp) + ' ' +
            fmtPlain(num(comp.props && comp.props.freq, 1000)) + ')' + comment);
          break;
        case 'idc':
          lines.push(label + ' ' + nodes[0] + ' ' + nodes[1] +
            ' DC ' + spiceValue(comp) + comment);
          break;
        case 'resistor': case 'capacitor': case 'inductor':
          lines.push(label + ' ' + nodes[0] + ' ' + nodes[1] + ' ' +
            spiceValue(comp) + comment);
          break;
        case 'diode': case 'led': case 'zener':
          lines.push(label + ' ' + nodes[0] + ' ' + nodes[1] +
            ' D_' + label + comment + ' Vf≈' + fmtV(comp.value));
          break;
        case 'bjt_npn': case 'bjt_pnp':
          lines.push(label + ' ' + nodes[1] + ' ' + nodes[0] + ' ' + nodes[2] +
            ' Q_' + label + comment + ' beta=' + fmtPlain(comp.value) + '（簡化）');
          break;
        case 'mosfet_n': case 'mosfet_p':
          lines.push(label + ' ' + nodes[1] + ' ' + nodes[0] + ' ' + nodes[2] +
            ' M_' + label + comment + '（簡化）');
          break;
        case 'switch': case 'pushbutton':
          lines.push(label + ' ' + nodes[0] + ' ' + nodes[1] + ' ' +
            (comp.state && comp.state.closed ? '0.01' : '1G') + comment +
            (comp.state && comp.state.closed ? '（閉合）' : '（斷開）'));
          break;
        default:
          lines.push('* ' + label + ' ' + nodes.join(' ') + ' ' + def.name +
            '（行為模型示意，值=' + fmtPlain(comp.value) + (def.unit || '') + '）');
          break;
      }
    });
    lines.push('.op');
    lines.push('.end');
    return lines.join('\n');
  }

  function buildBom(model, catMap) {
    var groups = {};
    model.components.forEach(function (comp) {
      var def = catMap[comp.type];
      var key = comp.type + '|' + comp.value;
      if (!groups[key]) {
        groups[key] = {
          type: comp.type, name: def ? def.name : comp.type,
          value: comp.value, unit: def ? def.unit : '',
          labels: [], count: 0
        };
      }
      groups[key].labels.push(comp.label);
      groups[key].count += 1;
    });
    return Object.keys(groups).map(function (k) { return groups[k]; })
      .sort(function (a, b) { return b.count - a.count; });
  }

  function analysisSummary(model, catMap, solved) {
    var netInfo = solved ? solved.netInfo : buildNets(model, catMap);
    var summary = {
      componentCount: model.components.length,
      wireCount: model.wires.length,
      netCount: netInfo.nets.length,
      maxVoltage: null, minVoltage: null,
      totalAbsorbed: 0, totalDelivered: 0,
      hottest: null
    };
    if (solved && solved.ok) {
      var vs = Object.keys(solved.voltages).map(function (k) {
        return solved.voltages[k];
      });
      if (vs.length) {
        summary.maxVoltage = Math.max.apply(null, vs);
        summary.minVoltage = Math.min.apply(null, vs);
      }
      model.components.forEach(function (comp) {
        var res = solved.results[comp.id];
        if (!res) return;
        if (res.power >= 0) summary.totalAbsorbed += res.power;
        else summary.totalDelivered += -res.power;
        if (!summary.hottest ||
            Math.abs(res.power) > Math.abs(summary.hottest.power)) {
          summary.hottest = { label: comp.label, power: res.power };
        }
      });
    }
    /* 核心分析輔助（若存在） */
    var c = core();
    summary.coreNotes = [];
    if (c) {
      ['analyze', 'analysis', 'powerSummary', 'summarize'].forEach(function (fn) {
        if (typeof c[fn] === 'function') {
          try {
            var built = buildCoreCircuit(model, catMap);
            if (built) {
              var out = c[fn](built.circuit);
              if (out && typeof out === 'object') {
                Object.keys(out).slice(0, 8).forEach(function (k) {
                  if (isNum(out[k]) || typeof out[k] === 'string') {
                    summary.coreNotes.push(fn + '.' + k + ' = ' + out[k]);
                  }
                });
              }
            }
          } catch (e) { /* 忽略 */ }
        }
      });
    }
    return summary;
  }

  /* ================================================================== */
  /* 預設電路（內建）                                                    */
  /* ================================================================== */

  function presetBuilder(model, catMap) {
    function add(type, x, y, rot, value, props, state) {
      var def = catMap[type] || builtinByType[type];
      var comp = makeComponent(model, def, x, y, rot || 0);
      if (value != null) comp.value = value;
      if (props) Object.assign(comp.props, props);
      if (state) Object.assign(comp.state, state);
      model.components.push(comp);
      return comp;
    }
    function pinIndex(comp, pin) {
      if (isNum(pin)) return pin;
      var def = catMap[comp.type];
      var idx = def.pins.findIndex(function (p) { return p.name === pin; });
      return idx >= 0 ? idx : 0;
    }
    function wire(a, pinA, b, pinB) {
      model.wires.push({
        id: uid('w'),
        a: { c: a.id, p: pinIndex(a, pinA) },
        b: { c: b.id, p: pinIndex(b, pinB) }
      });
    }
    return { add: add, wire: wire };
  }

  var BUILTIN_PRESETS = [
    {
      id: 'divider', name: '電阻分壓', desc: '9V 經 10k/10k 分壓，探棒量測中點應為 4.5V。',
      build: function (B) {
        var v = B.add('vdc', -8, 0, 0, 9);
        var r1 = B.add('resistor', 0, -4, 0, 10000);
        var r2 = B.add('resistor', 0, 2, 1, 10000);
        var tp = B.add('probe', 6, -1, 0);
        var g = B.add('ground', -8, 6, 0);
        B.wire(v, '+', r1, 'a');
        B.wire(r1, 'b', r2, 'a');
        B.wire(r1, 'b', tp, 'in');
        B.wire(r2, 'b', v, '-');
        B.wire(v, '-', g, 'gnd');
      }
    },
    {
      id: 'led-basic', name: 'LED 限流', desc: '5V + 220Ω 限流點亮紅色 LED，開關控制。',
      build: function (B) {
        var v = B.add('vdc', -10, 0, 0, 5);
        var sw = B.add('switch', -4, -4, 0, 0, null, { closed: true });
        var r = B.add('resistor', 2, -4, 0, 220);
        var led = B.add('led', 8, -4, 0, 2.0);
        var g = B.add('ground', -10, 6, 0);
        B.wire(v, '+', sw, 'a');
        B.wire(sw, 'b', r, 'a');
        B.wire(r, 'b', led, 'anode');
        B.wire(led, 'cathode', v, '-');
        B.wire(v, '-', g, 'gnd');
      }
    },
    {
      id: 'rc-lowpass', name: 'RC 低通濾波', desc: '1kΩ + 1µF，截止頻率約 159Hz；暫態探測輸出波形。',
      build: function (B) {
        var v = B.add('vac', -10, 0, 0, 5, { freq: 100 });
        var r = B.add('resistor', -2, -4, 0, 1000);
        var c = B.add('capacitor', 4, 0, 1, 1e-6);
        var tp = B.add('probe', 9, -3, 0);
        var g = B.add('ground', -10, 6, 0);
        B.wire(v, '+', r, 'a');
        B.wire(r, 'b', c, 'a');
        B.wire(r, 'b', tp, 'in');
        B.wire(c, 'b', v, '-');
        B.wire(v, '-', g, 'gnd');
      }
    },
    {
      id: 'rc-charge', name: 'RC 充電曲線', desc: '開關閉合後電容以 τ=RC 充電；用暫態看指數曲線。',
      build: function (B) {
        var v = B.add('vdc', -10, 0, 0, 5);
        var sw = B.add('switch', -4, -4, 0, 0, null, { closed: true });
        var r = B.add('resistor', 2, -4, 0, 10000);
        var c = B.add('capacitor', 8, 0, 1, 100e-6);
        var tp = B.add('probe', 12, -3, 0);
        var g = B.add('ground', -10, 6, 0);
        B.wire(v, '+', sw, 'a');
        B.wire(sw, 'b', r, 'a');
        B.wire(r, 'b', c, 'a');
        B.wire(r, 'b', tp, 'in');
        B.wire(c, 'b', v, '-');
        B.wire(v, '-', g, 'gnd');
      }
    },
    {
      id: 'rectifier', name: '半波整流 + 濾波', desc: '交流經二極體半波整流，電容平滑漣波。',
      build: function (B) {
        var v = B.add('vac', -10, 0, 0, 9, { freq: 60 });
        var d = B.add('diode', -2, -4, 0, 0.7);
        var c = B.add('capacitor', 4, 0, 1, 470e-6);
        var r = B.add('resistor', 10, 0, 1, 1000);
        var tp = B.add('probe', 7, -4, 0);
        var g = B.add('ground', -10, 6, 0);
        B.wire(v, '+', d, 'anode');
        B.wire(d, 'cathode', c, 'a');
        B.wire(d, 'cathode', r, 'a');
        B.wire(d, 'cathode', tp, 'in');
        B.wire(c, 'b', v, '-');
        B.wire(r, 'b', v, '-');
        B.wire(v, '-', g, 'gnd');
      }
    },
    {
      id: 'bjt-switch', name: '電晶體開關（BJT 簡化）', desc: '邏輯輸入經基極電阻驅動 NPN，點亮集極 LED。',
      build: function (B) {
        var v = B.add('vdc', -6, -6, 0, 5);
        var rLed = B.add('resistor', 2, -8, 0, 220);
        var led = B.add('led', 8, -8, 0, 2.0);
        var q = B.add('bjt_npn', 6, 0, 0, 150);
        var rb = B.add('resistor', -4, 0, 0, 4700);
        var input = B.add('logic_input', -10, 0, 0, 0, null, { level: 1 });
        var g = B.add('ground', -6, 2, 0);
        B.wire(v, '+', rLed, 'a');
        B.wire(rLed, 'b', led, 'anode');
        B.wire(led, 'cathode', q, 'c');
        B.wire(input, 'out', rb, 'a');
        B.wire(rb, 'b', q, 'b');
        B.wire(q, 'e', v, '-');
        B.wire(v, '-', g, 'gnd');
      }
    },
    {
      id: 'opamp-inv', name: 'OpAmp 反相放大器', desc: '增益 -Rf/Rin = -10，輸入 0.5V 輸出約 -5V。',
      build: function (B) {
        var vin = B.add('vdc', -12, -4, 0, 0.5);
        var rin = B.add('resistor', -6, -5, 0, 10000);
        var rf = B.add('resistor', 1, -8, 0, 100000);
        var op = B.add('opamp', 2, -3, 0, 15);
        var vcc = B.add('vdc', 2, -11, 0, 15);
        var vee = B.add('vdc', 2, 3, 0, 15);
        var tp = B.add('probe', 9, -4, 0);
        var g = B.add('ground', -12, 4, 0);
        B.wire(vin, '+', rin, 'a');
        B.wire(rin, 'b', op, 'in-');
        B.wire(rin, 'b', rf, 'a');
        B.wire(rf, 'b', op, 'out');
        B.wire(op, 'out', tp, 'in');
        B.wire(op, 'in+', g, 'gnd');
        B.wire(vcc, '+', op, 'vcc');
        B.wire(vee, '-', op, 'vee');
        B.wire(vin, '-', g, 'gnd');
        B.wire(vcc, '-', g, 'gnd');
        B.wire(vee, '+', g, 'gnd');
      }
    },
    {
      id: 'opamp-follower', name: 'OpAmp 電壓隨耦器', desc: '輸出回授到反相端，輸出追隨輸入（緩衝）。',
      build: function (B) {
        var vin = B.add('vac', -10, 0, 0, 3, { freq: 100 });
        var op = B.add('opamp', 0, -2, 0, 15);
        var load = B.add('resistor', 8, 2, 1, 1000);
        var tp = B.add('probe', 8, -4, 0);
        var g = B.add('ground', -10, 6, 0);
        B.wire(vin, '+', op, 'in+');
        B.wire(op, 'out', op, 'in-');
        B.wire(op, 'out', load, 'a');
        B.wire(op, 'out', tp, 'in');
        B.wire(load, 'b', g, 'gnd');
        B.wire(vin, '-', g, 'gnd');
      }
    },
    {
      id: 'logic-gates', name: '邏輯閘示範', desc: '兩個邏輯輸入餵 AND / OR / XOR，點輸入切換 0/1。',
      build: function (B) {
        var a = B.add('logic_input', -12, -6, 0, 0, null, { level: 1 });
        var b = B.add('logic_input', -12, 2, 0, 0, null, { level: 0 });
        var andG = B.add('logic_and', -2, -6, 0);
        var orG = B.add('logic_or', -2, 0, 0);
        var xorG = B.add('logic_xor', -2, 6, 0);
        var outA = B.add('logic_output', 6, -6, 0);
        var outO = B.add('logic_output', 6, 0, 0);
        var outX = B.add('logic_output', 6, 6, 0);
        var g = B.add('ground', -12, 8, 0);
        [andG, orG, xorG].forEach(function (gate) {
          B.wire(a, 'out', gate, 'a');
          B.wire(b, 'out', gate, 'b');
        });
        B.wire(andG, 'y', outA, 'in');
        B.wire(orG, 'y', outO, 'in');
        B.wire(xorG, 'y', outX, 'in');
        void g;
      }
    },
    {
      id: 'half-adder', name: '半加器', desc: 'XOR 為和（Sum）、AND 為進位（Carry）。',
      build: function (B) {
        var a = B.add('logic_input', -12, -4, 0, 0, null, { level: 1 });
        var b = B.add('logic_input', -12, 4, 0, 0, null, { level: 1 });
        var xorG = B.add('logic_xor', -2, -4, 0);
        var andG = B.add('logic_and', -2, 4, 0);
        var sum = B.add('logic_output', 6, -4, 0);
        var carry = B.add('logic_output', 6, 4, 0);
        var g = B.add('ground', -12, 9, 0);
        B.wire(a, 'out', xorG, 'a');
        B.wire(b, 'out', xorG, 'b');
        B.wire(a, 'out', andG, 'a');
        B.wire(b, 'out', andG, 'b');
        B.wire(xorG, 'y', sum, 'in');
        B.wire(andG, 'y', carry, 'in');
        void g;
      }
    },
    {
      id: '555-astable', name: '555 無穩態振盪（簡化）', desc: 'Ra=1k、Rb=10k、C=10µF，輸出驅動 LED；用即時模式看閃爍。',
      build: function (B) {
        var v = B.add('vdc', -12, -6, 0, 5);
        var ra = B.add('resistor', -4, -8, 0, 1000);
        var rb = B.add('resistor', 4, -8, 1, 10000);
        var timer = B.add('timer555', 0, 0, 0);
        var c = B.add('capacitor', 4, 6, 1, 10e-6);
        var rLed = B.add('resistor', 8, 1, 0, 220);
        var led = B.add('led', 13, 1, 1, 2.0);
        var tp = B.add('probe', 8, -2, 0);
        var g = B.add('ground', -12, 4, 0);
        B.wire(v, '+', timer, 'vcc');
        B.wire(v, '+', timer, 'reset');
        B.wire(v, '+', ra, 'a');
        B.wire(ra, 'b', rb, 'a');
        B.wire(ra, 'b', timer, 'dis');
        B.wire(rb, 'b', timer, 'thres');
        B.wire(rb, 'b', timer, 'trig');
        B.wire(rb, 'b', c, 'a');
        B.wire(c, 'b', g, 'gnd');
        B.wire(timer, 'gnd', g, 'gnd');
        B.wire(timer, 'out', rLed, 'a');
        B.wire(timer, 'out', tp, 'in');
        B.wire(rLed, 'b', led, 'anode');
        B.wire(led, 'cathode', g, 'gnd');
        B.wire(v, '-', g, 'gnd');
      }
    },
    {
      id: 'rlc-series', name: 'RLC 串聯諧振', desc: 'L=10mH、C=1µF 諧振約 1.59kHz；暫態看電容電壓。',
      build: function (B) {
        var v = B.add('vac', -12, 0, 0, 5, { freq: 1592 });
        var r = B.add('resistor', -6, -4, 0, 47);
        var l = B.add('inductor', 0, -4, 0, 10e-3);
        var c = B.add('capacitor', 6, 0, 1, 1e-6);
        var tp = B.add('probe', 10, -3, 0);
        var g = B.add('ground', -12, 6, 0);
        B.wire(v, '+', r, 'a');
        B.wire(r, 'b', l, 'a');
        B.wire(l, 'b', c, 'a');
        B.wire(l, 'b', tp, 'in');
        B.wire(c, 'b', v, '-');
        B.wire(v, '-', g, 'gnd');
      }
    },
    {
      id: 'wheatstone', name: '惠斯登電橋', desc: '四臂電阻橋，平衡時探棒差壓為零。',
      build: function (B) {
        var v = B.add('vdc', -12, 0, 0, 10);
        var r1 = B.add('resistor', -4, -4, 0, 1000);
        var r2 = B.add('resistor', -4, 4, 1, 1000);
        var r3 = B.add('resistor', 4, -4, 0, 2000);
        var r4 = B.add('resistor', 4, 4, 1, 2000);
        var vm = B.add('voltmeter', 0, 0, 0);
        var g = B.add('ground', -12, 6, 0);
        B.wire(v, '+', r1, 'a');
        B.wire(v, '+', r3, 'a');
        B.wire(r1, 'b', r2, 'a');
        B.wire(r3, 'b', r4, 'a');
        B.wire(r1, 'b', vm, 'a');
        B.wire(r3, 'b', vm, 'b');
        B.wire(r2, 'b', v, '-');
        B.wire(r4, 'b', v, '-');
        B.wire(v, '-', g, 'gnd');
      }
    },
    {
      id: 'zener-reg', name: '稽納穩壓', desc: '12V 經 470Ω 餵 5.1V 稽納，負載端穩壓。',
      build: function (B) {
        var v = B.add('vdc', -10, 0, 0, 12);
        var r = B.add('resistor', -2, -4, 0, 470);
        var dz = B.add('zener', 4, 0, 3, 5.1);
        var load = B.add('resistor', 10, 0, 1, 1000);
        var tp = B.add('probe', 7, -4, 0);
        var g = B.add('ground', -10, 6, 0);
        B.wire(v, '+', r, 'a');
        B.wire(r, 'b', dz, 'cathode');
        B.wire(r, 'b', load, 'a');
        B.wire(r, 'b', tp, 'in');
        B.wire(dz, 'anode', v, '-');
        B.wire(load, 'b', v, '-');
        B.wire(v, '-', g, 'gnd');
      }
    },
    {
      id: 'mosfet-switch', name: 'MOSFET 開關負載', desc: '邏輯輸入驅動 NMOS 閘極，控制燈泡。',
      build: function (B) {
        var v = B.add('vdc', -4, -6, 0, 12);
        var lamp = B.add('lamp', 4, -8, 0, 24, { rating: 6 });
        var m = B.add('mosfet_n', 8, 0, 0, 0.05, { vth: 2 });
        var input = B.add('logic_input', -8, 0, 0, 0, null, { level: 1 });
        var rg = B.add('resistor', -2, 0, 0, 100);
        var g = B.add('ground', -4, 4, 0);
        B.wire(v, '+', lamp, 'a');
        B.wire(lamp, 'b', m, 'd');
        B.wire(input, 'out', rg, 'a');
        B.wire(rg, 'b', m, 'g');
        B.wire(m, 's', v, '-');
        B.wire(v, '-', g, 'gnd');
      }
    },
    {
      id: 'dff-divider', name: 'D 正反器二分頻', desc: 'Q̅ 回授到 D，每個時脈上升緣翻轉，輸出頻率減半。',
      build: function (B) {
        var clk = B.add('clock', -10, 2, 0, 2);
        var ff = B.add('dff', 0, 0, 0);
        var out = B.add('logic_output', 8, -1, 0);
        var g = B.add('ground', -10, 8, 0);
        B.wire(clk, 'out', ff, 'clk');
        B.wire(ff, 'qbar', ff, 'd');
        B.wire(ff, 'q', out, 'in');
        B.wire(clk, 'gnd', g, 'gnd');
      }
    },
    {
      id: 'potentiometer', name: '可變電阻分壓', desc: '拖動檢查器中的滑動端位置改變輸出電壓。',
      build: function (B) {
        var v = B.add('vdc', -10, 0, 0, 5);
        var pot = B.add('potentiometer', 0, -2, 0, 10000, { wiper: 30 });
        var tp = B.add('probe', 0, -7, 0);
        var g = B.add('ground', -10, 6, 0);
        B.wire(v, '+', pot, 'a');
        B.wire(pot, 'b', v, '-');
        B.wire(pot, 'wiper', tp, 'in');
        B.wire(v, '-', g, 'gnd');
      }
    }
  ];

  function buildBuiltinPreset(preset, catMap) {
    var model = emptyModel(preset.name);
    var B = presetBuilder(model, catMap);
    preset.build(B);
    return model;
  }

  /* 核心預設清單正規化 */
  function corePresetList() {
    var c = core();
    if (!c) return [];
    var raw = null;
    if (typeof c.listPresets === 'function') {
      try { raw = c.listPresets(); } catch (e) { raw = null; }
    }
    if (!raw) raw = c.presets || c.PRESETS || c.presetCircuits || c.examples;
    var out = [];
    if (Array.isArray(raw)) {
      raw.forEach(function (entry, i) {
        if (typeof entry === 'function') {
          out.push({ id: 'core-' + i, name: entry.name || ('核心預設 ' + (i + 1)), build: entry });
        } else if (entry && typeof entry === 'object') {
          var builder = entry.build || entry.create || entry.factory ||
            entry.make || entry.circuit;
          out.push({
            id: 'core-' + (entry.id || i), rawId: entry.id,
            name: entry.name || entry.label || entry.title || ('核心預設 ' + (i + 1)),
            desc: entry.description || entry.desc || '',
            build: builder,
            data: entry.data || entry.model || null
          });
        }
      });
    } else if (raw && typeof raw === 'object') {
      Object.keys(raw).forEach(function (key) {
        var entry = raw[key];
        if (typeof entry === 'function') {
          out.push({ id: 'core-' + key, name: key, build: entry });
        } else if (entry && typeof entry === 'object') {
          out.push({
            id: 'core-' + key, rawId: key,
            name: entry.name || key,
            desc: entry.description || '',
            build: entry.build || entry.create || entry.factory,
            data: entry.data || entry.model || entry
          });
        }
      });
    }
    return out;
  }

  function loadCorePreset(preset, catMap) {
    var c = core();
    var produced = null;
    if (c && typeof c.buildPreset === 'function' && preset.rawId != null) {
      try { produced = c.buildPreset(preset.rawId); } catch (e) { produced = null; }
    }
    if (!produced && typeof preset.build === 'function') {
      produced = tryCall(preset.build, c, [[], [c]]);
    }
    if (!produced && preset.data) produced = preset.data;
    if (!produced && c && typeof c.loadPreset === 'function') {
      produced = tryCall(c.loadPreset, c,
        [[preset.rawId || preset.id], [preset.name]]);
    }
    if (!produced) return null;
    var hints = null;
    var circuitObj = produced;
    if (produced && typeof produced === 'object' && produced.circuit) {
      hints = {
        description: produced.description || '',
        suggestedProbes: produced.suggestedProbes || [],
        suggestedTransient: produced.suggestedTransient || null
      };
      circuitObj = produced.circuit;
    }
    var model = convertCoreCircuit(circuitObj, catMap) ||
      deserializeModel(circuitObj, catMap);
    if (model) {
      model.name = preset.name;
      model._hints = hints;
    }
    return model;
  }

  /* ================================================================== */
  /* 波形量測                                                            */
  /* ================================================================== */

  function measureSeries(time, data) {
    if (!data || data.length < 2) return null;
    var min = Infinity, max = -Infinity, sum = 0, sumSq = 0;
    data.forEach(function (v) {
      min = Math.min(min, v); max = Math.max(max, v);
      sum += v; sumSq += v * v;
    });
    var mean = sum / data.length;
    var rms = Math.sqrt(sumSq / data.length);
    var mid = (min + max) / 2;
    var crossings = [];
    for (var i = 1; i < data.length; i++) {
      if ((data[i - 1] - mid) < 0 && (data[i] - mid) >= 0) {
        var frac = (mid - data[i - 1]) / ((data[i] - data[i - 1]) || 1);
        crossings.push(time[i - 1] + frac * (time[i] - time[i - 1]));
      }
    }
    var freq = null, period = null;
    if (crossings.length >= 2) {
      period = (crossings[crossings.length - 1] - crossings[0]) /
        (crossings.length - 1);
      if (period > 0) freq = 1 / period;
    }
    return {
      min: min, max: max, peakToPeak: max - min, mean: mean, rms: rms,
      freq: freq, period: period, duty: dutyCycle(time, data, mid)
    };
  }

  function dutyCycle(time, data, mid) {
    if (!data || data.length < 2) return null;
    var above = 0;
    for (var i = 1; i < data.length; i++) {
      if (data[i] >= mid) above += time[i] - time[i - 1];
    }
    var total = time[time.length - 1] - time[0];
    return total > 0 ? above / total * 100 : null;
  }

  function niceStep(range, targetTicks) {
    if (!(range > 0)) return 1;
    var rough = range / Math.max(2, targetTicks || 6);
    var pow = Math.pow(10, Math.floor(Math.log10(rough)));
    var norm = rough / pow;
    var step = norm < 1.5 ? 1 : (norm < 3.5 ? 2 : (norm < 7.5 ? 5 : 10));
    return step * pow;
  }

  /* ================================================================== */
  /* UI 樣式（pro-circuit- 前綴，只注入一次）                             */
  /* ================================================================== */

  var styleInjected = false;
  function injectStyle() {
    if (styleInjected || typeof document === 'undefined') return;
    styleInjected = true;
    var css = [
      '.pro-circuit-root{display:flex;flex-direction:column;height:100%;min-height:0;',
      'background:#141a26;color:#e6ebf5;font-size:13px;',
      'font-family:"Noto Sans TC","PingFang TC","Microsoft JhengHei",system-ui,sans-serif}',
      '.pro-circuit-root *{box-sizing:border-box}',
      '.pro-circuit-toolbar{display:flex;flex-wrap:wrap;gap:4px;align-items:center;',
      'padding:6px 8px;background:#1b2334;border-bottom:1px solid #2c3850}',
      '.pro-circuit-btn{background:#26324a;color:#e6ebf5;border:1px solid #3a4a6b;',
      'border-radius:6px;padding:4px 9px;cursor:pointer;font-size:12px;line-height:1.4}',
      '.pro-circuit-btn:hover{background:#31405f}',
      '.pro-circuit-btn:disabled{opacity:.45;cursor:default}',
      '.pro-circuit-btn.pro-circuit-on{background:#b8860b;border-color:#e0aa3e;color:#fff8e6}',
      '.pro-circuit-btn.pro-circuit-primary{background:#2563eb;border-color:#3b82f6;color:#fff}',
      '.pro-circuit-btn.pro-circuit-danger{background:#5b2333;border-color:#8a3049}',
      '.pro-circuit-sep{width:1px;align-self:stretch;background:#2c3850;margin:2px 3px}',
      '.pro-circuit-input,.pro-circuit-select{background:#0f1522;color:#e6ebf5;',
      'border:1px solid #3a4a6b;border-radius:6px;padding:4px 7px;font-size:12px;min-width:0}',
      '.pro-circuit-input:focus,.pro-circuit-select:focus{outline:2px solid #3b82f6}',
      '.pro-circuit-main{flex:1;display:flex;min-height:0}',
      '.pro-circuit-palette{width:188px;flex:0 0 188px;overflow-y:auto;',
      'background:#182032;border-right:1px solid #2c3850;padding:6px}',
      '.pro-circuit-palette h4{margin:8px 2px 4px;font-size:12px;color:#9fb4d8;',
      'cursor:pointer;user-select:none}',
      '.pro-circuit-pal-btn{display:flex;justify-content:space-between;gap:6px;width:100%;',
      'text-align:left;background:#212c44;color:#e6ebf5;border:1px solid #31405f;',
      'border-radius:6px;padding:5px 8px;margin:0 0 4px;cursor:pointer;font-size:12px}',
      '.pro-circuit-pal-btn:hover{background:#2a3a5c}',
      '.pro-circuit-pal-btn.pro-circuit-on{background:#b8860b;border-color:#e0aa3e}',
      '.pro-circuit-pal-val{color:#8fa5c9;font-size:11px;white-space:nowrap}',
      '.pro-circuit-pal-btn.pro-circuit-on .pro-circuit-pal-val{color:#ffe9b0}',
      '.pro-circuit-center{flex:1;display:flex;flex-direction:column;min-width:0;min-height:0}',
      '.pro-circuit-canvas-wrap{flex:1;position:relative;min-height:0;background:#0d1220}',
      '.pro-circuit-canvas{position:absolute;inset:0;width:100%;height:100%;display:block;',
      'touch-action:none}',
      '.pro-circuit-status{display:flex;gap:14px;flex-wrap:wrap;padding:4px 10px;',
      'background:#1b2334;border-top:1px solid #2c3850;font-size:12px;color:#a9bcd9}',
      '.pro-circuit-legend{display:inline-block;width:90px;height:8px;border-radius:4px;',
      'vertical-align:middle;background:linear-gradient(90deg,#3b4fd8,#5f7a68,#f5c542,#e03131)}',
      '.pro-circuit-right{width:318px;flex:0 0 318px;display:flex;flex-direction:column;',
      'background:#182032;border-left:1px solid #2c3850;min-height:0}',
      '.pro-circuit-tabs{display:flex;gap:2px;padding:6px 6px 0;flex-wrap:wrap}',
      '.pro-circuit-tab{flex:1;background:#212c44;color:#c7d4ec;border:1px solid #31405f;',
      'border-bottom:none;border-radius:7px 7px 0 0;padding:5px 2px;cursor:pointer;font-size:12px}',
      '.pro-circuit-tab.pro-circuit-on{background:#26324a;color:#fff;font-weight:700}',
      '.pro-circuit-panel{flex:1;overflow-y:auto;padding:10px;background:#1e2940;',
      'border-top:1px solid #31405f;min-height:0}',
      '.pro-circuit-panel h3{margin:10px 0 6px;font-size:13px;color:#cfe0ff}',
      '.pro-circuit-panel h3:first-child{margin-top:0}',
      '.pro-circuit-row{display:flex;gap:6px;align-items:center;margin:5px 0;flex-wrap:wrap}',
      '.pro-circuit-row label{flex:0 0 92px;color:#a9bcd9;font-size:12px}',
      '.pro-circuit-row .pro-circuit-input{flex:1}',
      '.pro-circuit-table{width:100%;border-collapse:collapse;font-size:12px}',
      '.pro-circuit-table th,.pro-circuit-table td{border-bottom:1px solid #2c3850;',
      'padding:4px 5px;text-align:right;white-space:nowrap}',
      '.pro-circuit-table th{color:#9fb4d8;text-align:right;position:sticky;top:0;background:#1e2940}',
      '.pro-circuit-table td:first-child,.pro-circuit-table th:first-child{text-align:left}',
      '.pro-circuit-table tr.pro-circuit-clickable{cursor:pointer}',
      '.pro-circuit-table tr.pro-circuit-clickable:hover td{background:#26324a}',
      '.pro-circuit-warn{margin:4px 0;padding:6px 8px;border-radius:6px;font-size:12px;',
      'background:#3a2f14;border:1px solid #8a6d1f;color:#ffe1a0}',
      '.pro-circuit-error{background:#3d1a24;border-color:#8a3049;color:#ffc4d1}',
      '.pro-circuit-info{background:#17301f;border-color:#2f6b45;color:#b9f0cd}',
      '.pro-circuit-scope{width:100%;height:210px;background:#0a0f1a;border:1px solid #31405f;',
      'border-radius:8px;display:block;touch-action:none}',
      '.pro-circuit-pre{white-space:pre-wrap;word-break:break-all;background:#0f1522;',
      'border:1px solid #2c3850;border-radius:8px;padding:8px;font-size:11px;',
      'font-family:ui-monospace,Menlo,Consolas,monospace;max-height:300px;overflow:auto}',
      '.pro-circuit-chip{display:inline-flex;gap:5px;align-items:center;background:#26324a;',
      'border:1px solid #3a4a6b;border-radius:999px;padding:2px 4px 2px 9px;font-size:12px;margin:2px}',
      '.pro-circuit-chip button{background:#3a4a6b;color:#fff;border:none;border-radius:999px;',
      'width:17px;height:17px;cursor:pointer;line-height:1;padding:0}',
      '.pro-circuit-footer{padding:5px 10px;background:#141a26;color:#8fa5c9;',
      'font-size:11px;border-top:1px solid #2c3850;text-align:center}',
      '.pro-circuit-muted{color:#8fa5c9;font-size:12px}',
      '.pro-circuit-kbd{background:#0f1522;border:1px solid #3a4a6b;border-bottom-width:2px;',
      'border-radius:4px;padding:0 5px;font-family:ui-monospace,monospace;font-size:11px}',
      '@media (max-width:900px){.pro-circuit-palette{width:140px;flex-basis:140px}',
      '.pro-circuit-right{width:250px;flex-basis:250px}}'
    ].join('');
    var style = document.createElement('style');
    style.setAttribute('data-pro-circuit', '1');
    style.textContent = css;
    document.head.appendChild(style);
  }

  /* ================================================================== */
  /* App 本體                                                            */
  /* ================================================================== */

  function openCircuitApp(args, win) {
    args = args || {};
    injectStyle();
    var catalog = buildCatalog();
    var catMap = catalogMap(catalog);
    var body = win && win.body ? win.body : document.createElement('div');

    var S = {
      model: emptyModel('未命名電路'),
      tool: 'select',               /* select | wire | place | probe | pan */
      placeType: null,
      placeRot: 0,
      selected: {},                 /* compId -> 1 */
      selectedWire: null,
      wireStart: null,              /* {c,p} */
      hover: null,                  /* {kind:'comp'|'pin'|'wire', ...} */
      mouseWorld: { x: 0, y: 0 },
      view: { ox: 0, oy: 0, zoom: 1 },
      snap: true,
      showGrid: true,
      showCurrents: false,
      colorByVoltage: true,
      solved: null,
      live: false,
      liveTimer: null,
      liveState: null,
      liveTime: 0,
      liveSpeed: 1,
      probes: [],                   /* netId 陣列（依目前網表） */
      probePins: [],                /* {c,p,label} 探測點（跨編輯保留） */
      scope: null,                  /* {time, series, source} */
      scopeCursor: null,
      scopeHidden: {},
      undoStack: [],
      redoStack: [],
      drag: null,
      paletteFilter: '',
      collapsedCats: {},
      currentPath: null,
      dirty: false,
      destroyed: false,
      rafPending: false
    };

    /* ---------- DOM 建構 ---------- */
    function el(tag, cls, text, parent) {
      var node = document.createElement(tag);
      if (cls) node.className = cls;
      if (text != null) node.textContent = text;
      if (parent) parent.appendChild(node);
      return node;
    }
    function btn(label, parent, fn, title, cls) {
      var b = el('button', 'pro-circuit-btn' + (cls ? ' ' + cls : ''), label, parent);
      b.type = 'button';
      if (title) b.title = title;
      b.addEventListener('click', function (ev) { ev.preventDefault(); fn(ev); });
      return b;
    }
    function sep(parent) { return el('span', 'pro-circuit-sep', null, parent); }

    var root = el('div', 'pro-circuit-root', null, body);
    root.tabIndex = 0;

    var toolbar = el('div', 'pro-circuit-toolbar', null, root);
    var presetSelect = el('select', 'pro-circuit-select', null, toolbar);
    presetSelect.title = '預設電路';
    presetSelect.style.maxWidth = '190px';
    btn('載入預設', toolbar, function () { loadSelectedPreset(); }, '載入所選預設電路');
    sep(toolbar);
    var toolBtns = {};
    [
      ['select', '🖱 選取', '選取/拖曳 (V)'],
      ['wire', '〰 接線', '點接腳再點另一接腳 (W)'],
      ['probe', '📍 探棒', '點接線/接腳加入波形探測 (P)'],
      ['pan', '✋ 平移', '拖曳平移畫布 (H)']
    ].forEach(function (spec) {
      toolBtns[spec[0]] = btn(spec[1], toolbar, function () {
        setTool(spec[0]);
      }, spec[2]);
    });
    sep(toolbar);
    var undoBtn = btn('↩ 復原', toolbar, undo, '復原 (Ctrl+Z)');
    var redoBtn = btn('↪ 重做', toolbar, redo, '重做 (Ctrl+Y)');
    btn('⟳ 旋轉', toolbar, rotateSelected, '旋轉選取元件 (R)');
    btn('⧉ 複製', toolbar, duplicateSelected, '複製選取元件 (Ctrl+D)');
    btn('🗑 刪除', toolbar, deleteSelected, '刪除選取 (Delete)', 'pro-circuit-danger');
    sep(toolbar);
    btn('－', toolbar, function () { zoomBy(0.8); }, '縮小');
    btn('＋', toolbar, function () { zoomBy(1.25); }, '放大');
    btn('⛶ 適應', toolbar, fitView, '適應畫面');
    sep(toolbar);
    btn('▶ DC 求解', toolbar, function () { runDC(true); },
      '直流工作點求解', 'pro-circuit-primary');
    var liveBtn = btn('⏵ 即時', toolbar, toggleLive,
      '即時步進（555/邏輯/交流動畫）');
    var currentBtn = btn('電流箭頭', toolbar, function () {
      S.showCurrents = !S.showCurrents;
      currentBtn.classList.toggle('pro-circuit-on', S.showCurrents);
      requestDraw();
    }, '在元件上顯示電流方向');
    var colorBtn = btn('電壓著色', toolbar, function () {
      S.colorByVoltage = !S.colorByVoltage;
      colorBtn.classList.toggle('pro-circuit-on', S.colorByVoltage);
      requestDraw();
    }, '依網表電壓著色接線');
    colorBtn.classList.add('pro-circuit-on');

    var toolbar2 = el('div', 'pro-circuit-toolbar', null, root);
    el('span', 'pro-circuit-muted', '電路名稱', toolbar2);
    var nameInput = el('input', 'pro-circuit-input', null, toolbar2);
    nameInput.style.width = '150px';
    nameInput.value = S.model.name;
    nameInput.addEventListener('change', function () {
      S.model.name = nameInput.value || '未命名電路';
      markDirty();
    });
    btn('🆕 新電路', toolbar2, newCircuit, '清空畫布');
    sep(toolbar2);
    el('span', 'pro-circuit-muted', 'VFS 路徑', toolbar2);
    var pathInput = el('input', 'pro-circuit-input', null, toolbar2);
    pathInput.style.width = '210px';
    pathInput.value = '/home/user/circuit.json';
    pathInput.title = '虛擬檔案系統路徑';
    btn('💾 存到 VFS', toolbar2, saveToVfs, '儲存 JSON 到虛擬檔案系統 (Ctrl+S)');
    btn('📂 從 VFS 讀', toolbar2, loadFromVfs, '從虛擬檔案系統讀取');
    btn('⬇ 下載 JSON', toolbar2, downloadJson, '下載電路 JSON');
    var importBtn = btn('⬆ 匯入 JSON', toolbar2, function () {
      fileInput.click();
    }, '匯入電路 JSON 檔');
    var fileInput = el('input', null, null, toolbar2);
    fileInput.type = 'file';
    fileInput.accept = '.json,application/json';
    fileInput.style.display = 'none';
    fileInput.addEventListener('change', importJsonFile);
    sep(toolbar2);
    btn('網表', toolbar2, function () {
      switchTab('analysis'); renderAnalysis('netlist');
    }, '匯出 SPICE 風格網表');
    btn('ERC 檢查', toolbar2, function () {
      switchTab('analysis'); renderAnalysis('erc');
    }, '電路規則檢查');
    var coreLabel = el('span', 'pro-circuit-muted',
      core() ? '引擎：KOS.pro.circuit（核心）' : '引擎：內建簡化求解器', toolbar2);
    coreLabel.style.marginLeft = 'auto';

    var main = el('div', 'pro-circuit-main', null, root);

    /* 左：元件面板 */
    var palette = el('div', 'pro-circuit-palette', null, main);
    var searchInput = el('input', 'pro-circuit-input', null, palette);
    searchInput.placeholder = '🔍 搜尋元件…';
    searchInput.style.width = '100%';
    searchInput.addEventListener('input', function () {
      S.paletteFilter = searchInput.value.trim().toLowerCase();
      renderPalette();
    });
    var paletteBody = el('div', null, null, palette);
    var paletteHint = el('div', 'pro-circuit-muted', null, palette);
    paletteHint.style.marginTop = '8px';
    paletteHint.innerHTML =
      '點元件後點畫布放置；<span class="pro-circuit-kbd">R</span> 旋轉、' +
      '<span class="pro-circuit-kbd">Esc</span> 取消。雙擊元件編輯數值。' +
      '點開關/邏輯輸入可切換狀態。';

    /* 中：畫布 */
    var center = el('div', 'pro-circuit-center', null, main);
    var canvasWrap = el('div', 'pro-circuit-canvas-wrap', null, center);
    var canvas = el('canvas', 'pro-circuit-canvas', null, canvasWrap);
    var statusBar = el('div', 'pro-circuit-status', null, center);
    var statusTool = el('span', null, '', statusBar);
    var statusPos = el('span', null, '', statusBar);
    var statusCounts = el('span', null, '', statusBar);
    var statusSolve = el('span', null, '', statusBar);
    var legendWrap = el('span', null, null, statusBar);
    legendWrap.style.marginLeft = 'auto';
    legendWrap.innerHTML = '電壓 <span class="pro-circuit-legend"></span> 負→正';

    /* 右：分頁面板 */
    var right = el('div', 'pro-circuit-right', null, main);
    var tabsBar = el('div', 'pro-circuit-tabs', null, right);
    var panels = {};
    var tabBtns = {};
    [
      ['inspector', '屬性'], ['results', '結果'], ['scope', '波形'],
      ['truth', '真值表'], ['analysis', '分析']
    ].forEach(function (spec) {
      tabBtns[spec[0]] = btn(spec[1], tabsBar, function () {
        switchTab(spec[0]);
      }, null, 'pro-circuit-tab');
      tabBtns[spec[0]].classList.remove('pro-circuit-btn');
    });
    ['inspector', 'results', 'scope', 'truth', 'analysis'].forEach(function (id) {
      panels[id] = el('div', 'pro-circuit-panel', null, right);
      panels[id].style.display = 'none';
    });

    var footer = el('div', 'pro-circuit-footer',
      '教學示意，非專業設計依據。BJT/555 為簡化模型示意。', root);

    /* 波形分頁骨架（控制項固定，內容動態更新） */
    var scopePanel = panels.scope;
    el('h3', null, '暫態模擬 / 示波器', scopePanel);
    var tStopRow = el('div', 'pro-circuit-row', null, scopePanel);
    el('label', null, '結束時間 tStop', tStopRow);
    var tStopInput = el('input', 'pro-circuit-input', null, tStopRow);
    tStopInput.value = '20m';
    tStopInput.title = '支援 SI 後綴，如 20m、1、500u';
    var dtRow = el('div', 'pro-circuit-row', null, scopePanel);
    el('label', null, '時間步 dt', dtRow);
    var dtInput = el('input', 'pro-circuit-input', null, dtRow);
    dtInput.value = '20u';
    dtInput.title = '支援 SI 後綴；步數上限 20000';
    el('div', 'pro-circuit-muted',
      '探測點：用「📍 探棒」工具點接線/接腳，或放置探棒元件後按下方按鈕。',
      scopePanel);
    var probeChips = el('div', null, null, scopePanel);
    var scopeBtnRow = el('div', 'pro-circuit-row', null, scopePanel);
    btn('▶ 執行暫態', scopeBtnRow, runTransient, null, 'pro-circuit-primary');
    btn('加入探棒元件', scopeBtnRow, addProbeComponentsAsProbes);
    btn('清除探測', scopeBtnRow, function () {
      S.probePins = []; renderProbeChips(); requestDraw();
    });
    var scopeCanvas = el('canvas', 'pro-circuit-scope', null, scopePanel);
    var scopeInfo = el('div', 'pro-circuit-muted', '', scopePanel);
    var measureBox = el('div', null, null, scopePanel);
    var scopeBtnRow2 = el('div', 'pro-circuit-row', null, scopePanel);
    btn('⬇ 波形 CSV', scopeBtnRow2, downloadScopeCsv);
    btn('自動縮放', scopeBtnRow2, function () { drawScope(); });

    /* 真值表分頁骨架 */
    var truthPanel = panels.truth;
    el('h3', null, '真值表', truthPanel);
    el('div', 'pro-circuit-muted',
      '運算式支援 AND OR NOT XOR NAND NOR XNOR 與 & | ^ ! ~ ( )，' +
      '例如 A AND (B OR NOT C)。', truthPanel);
    var exprRow = el('div', 'pro-circuit-row', null, truthPanel);
    var exprInput = el('input', 'pro-circuit-input', null, exprRow);
    exprInput.value = 'A XOR B';
    exprInput.placeholder = '邏輯運算式…';
    var truthBtnRow = el('div', 'pro-circuit-row', null, truthPanel);
    btn('由運算式產生', truthBtnRow, renderTruthFromExpression, null,
      'pro-circuit-primary');
    btn('由原理圖產生', truthBtnRow, renderTruthFromSchematic);
    btn('複製 CSV', truthBtnRow, copyTruthCsv);
    var truthBox = el('div', null, null, truthPanel);
    var lastTruth = null;

    /* 分析分頁骨架 */
    var analysisPanel = panels.analysis;
    el('h3', null, '分析與匯出', analysisPanel);
    var analysisBtnRow = el('div', 'pro-circuit-row', null, analysisPanel);
    btn('摘要', analysisBtnRow, function () { renderAnalysis('summary'); });
    btn('ERC', analysisBtnRow, function () { renderAnalysis('erc'); });
    btn('網表', analysisBtnRow, function () { renderAnalysis('netlist'); });
    btn('BOM', analysisBtnRow, function () { renderAnalysis('bom'); });
    var analysisBox = el('div', null, null, analysisPanel);

    function switchTab(id) {
      Object.keys(panels).forEach(function (key) {
        panels[key].style.display = key === id ? '' : 'none';
        tabBtns[key].classList.toggle('pro-circuit-on', key === id);
      });
      if (id === 'scope') drawScope();
      if (id === 'inspector') renderInspector();
      if (id === 'results') renderResults();
    }

    /* ---------- 面板 / 預設選單 ---------- */

    function renderPalette() {
      paletteBody.innerHTML = '';
      var cats = [];
      var byCat = {};
      catalog.forEach(function (def) {
        var hay = (def.name + ' ' + def.type + ' ' + def.category).toLowerCase();
        if (S.paletteFilter && hay.indexOf(S.paletteFilter) < 0) return;
        if (!byCat[def.category]) { byCat[def.category] = []; cats.push(def.category); }
        byCat[def.category].push(def);
      });
      if (!cats.length) {
        el('div', 'pro-circuit-muted', '找不到符合的元件。', paletteBody);
        return;
      }
      cats.forEach(function (cat) {
        var collapsed = !!S.collapsedCats[cat] && !S.paletteFilter;
        var head = el('h4', null,
          (collapsed ? '▸ ' : '▾ ') + cat + '（' + byCat[cat].length + '）',
          paletteBody);
        head.addEventListener('click', function () {
          S.collapsedCats[cat] = !S.collapsedCats[cat];
          renderPalette();
        });
        if (collapsed) return;
        byCat[cat].forEach(function (def) {
          var b = el('button', 'pro-circuit-pal-btn', null, paletteBody);
          b.type = 'button';
          b.title = def.name + '（' + def.type + '）— 點選後在畫布放置';
          var nameSpan = el('span', null, def.name, b);
          nameSpan.style.overflow = 'hidden';
          nameSpan.style.textOverflow = 'ellipsis';
          nameSpan.style.whiteSpace = 'nowrap';
          el('span', 'pro-circuit-pal-val',
            def.unit ? formatSI(def.defaultValue, def.unit) : '', b);
          if (S.tool === 'place' && S.placeType === def.type) {
            b.classList.add('pro-circuit-on');
          }
          b.addEventListener('click', function () {
            S.placeType = def.type;
            setTool('place');
            renderPalette();
            updateStatus();
          });
        });
      });
    }

    function fillPresetSelect() {
      presetSelect.innerHTML = '';
      var ownGroup = el('optgroup', null, null, presetSelect);
      ownGroup.label = '內建預設';
      BUILTIN_PRESETS.forEach(function (preset) {
        var opt = el('option', null, preset.name, ownGroup);
        opt.value = 'builtin:' + preset.id;
        opt.title = preset.desc || '';
      });
      var corePresets = corePresetList();
      if (corePresets.length) {
        var coreGroup = el('optgroup', null, null, presetSelect);
        coreGroup.label = '核心引擎預設';
        corePresets.forEach(function (preset) {
          var opt = el('option', null, preset.name, coreGroup);
          opt.value = 'core:' + preset.id;
          opt.title = preset.desc || '';
        });
      }
      S.corePresets = corePresets;
    }

    function loadSelectedPreset() {
      var value = presetSelect.value || '';
      var model = null;
      var desc = '';
      if (value.indexOf('builtin:') === 0) {
        var id = value.slice(8);
        var preset = BUILTIN_PRESETS.filter(function (p) { return p.id === id; })[0];
        if (preset) {
          model = buildBuiltinPreset(preset, catMap);
          desc = preset.desc || '';
        }
      } else if (value.indexOf('core:') === 0) {
        var cid = value.slice(5);
        var cpreset = (S.corePresets || []).filter(function (p) {
          return p.id === cid;
        })[0];
        if (cpreset) {
          model = loadCorePreset(cpreset, catMap);
          desc = cpreset.desc || '';
          if (!model) {
            notify('預設載入失敗', '核心預設「' + cpreset.name + '」無法轉換為編輯格式。', '⚠️');
            return;
          }
        }
      }
      if (!model) return;
      pushUndo();
      if (model._hints) {
        desc = desc || model._hints.description || '';
        var hints = model._hints;
        delete model._hints;
        S.probePins = [];
        (hints.suggestedProbes || []).forEach(function (probeSpec) {
          var text = String(probeSpec);
          if (text.indexOf(':current') > 0) return;
          var compRef = text.split(':')[0];
          var comp = model.components.filter(function (c) {
            return c.coreId === compRef || c.label === compRef;
          })[0];
          if (comp) {
            S.probePins.push({ c: comp.id, p: 0, label: comp.label + '.in' });
          }
        });
        if (hints.suggestedTransient) {
          if (hints.suggestedTransient.tStop) {
            tStopInput.value = formatSI(hints.suggestedTransient.tStop, '')
              .replace('µ', 'u');
          }
          if (hints.suggestedTransient.dt) {
            dtInput.value = formatSI(hints.suggestedTransient.dt, '')
              .replace('µ', 'u');
          }
        }
      }
      setModel(model);
      fitView();
      runDC(false);
      if (desc) notify('已載入預設', model.name + '：' + desc, '🔌');
    }

    /* ---------- 模型變更 / 復原 ---------- */

    function snapshot() {
      return JSON.stringify({
        name: S.model.name, components: S.model.components,
        wires: S.model.wires, counters: S.model.counters
      });
    }
    function pushUndo() {
      S.undoStack.push(snapshot());
      if (S.undoStack.length > 100) S.undoStack.shift();
      S.redoStack = [];
      updateUndoBtns();
    }
    function restoreSnapshot(text) {
      try {
        var obj = JSON.parse(text);
        S.model = {
          format: 'kavalan-circuit', version: 1, name: obj.name,
          components: obj.components || [], wires: obj.wires || [],
          counters: obj.counters || {}
        };
      } catch (e) { return; }
      S.selected = {};
      S.selectedWire = null;
      S.wireStart = null;
      S.solved = null;
      nameInput.value = S.model.name;
      markDirty();
      renderInspector();
      renderResults();
      renderProbeChips();
      requestDraw();
      updateStatus();
    }
    function undo() {
      if (!S.undoStack.length) return;
      S.redoStack.push(snapshot());
      restoreSnapshot(S.undoStack.pop());
      updateUndoBtns();
    }
    function redo() {
      if (!S.redoStack.length) return;
      S.undoStack.push(snapshot());
      restoreSnapshot(S.redoStack.pop());
      updateUndoBtns();
    }
    function updateUndoBtns() {
      undoBtn.disabled = !S.undoStack.length;
      redoBtn.disabled = !S.redoStack.length;
    }
    function markDirty() {
      S.dirty = true;
      autosave();
      updateStatus();
    }
    function autosave() {
      sSet('pro-circuit:autosave', serializeModel(S.model));
    }
    function setModel(model) {
      S.model = model;
      S.selected = {};
      S.selectedWire = null;
      S.wireStart = null;
      S.solved = null;
      S.probePins = S.probePins.filter(function (pp) {
        return !!compById(S.model, pp.c);
      });
      nameInput.value = model.name || '未命名電路';
      markDirty();
      renderInspector();
      renderResults();
      renderProbeChips();
      requestDraw();
      updateStatus();
    }
    function newCircuit() {
      pushUndo();
      S.currentPath = null;
      S.probePins = [];
      setModel(emptyModel('未命名電路'));
      setTool('select');
    }

    function addComponentAt(type, x, y, rot) {
      var def = catMap[type];
      if (!def) return null;
      pushUndo();
      var comp = makeComponent(S.model, def, x, y, rot || 0);
      S.model.components.push(comp);
      S.selected = {};
      S.selected[comp.id] = 1;
      S.solved = null;
      markDirty();
      renderInspector();
      requestDraw();
      updateStatus();
      return comp;
    }

    function selectedComps() {
      return S.model.components.filter(function (c) { return S.selected[c.id]; });
    }

    function deleteSelected() {
      var comps = selectedComps();
      if (!comps.length && !S.selectedWire) return;
      pushUndo();
      if (S.selectedWire) {
        S.model.wires = S.model.wires.filter(function (w) {
          return w.id !== S.selectedWire;
        });
        S.selectedWire = null;
      }
      if (comps.length) {
        var ids = {};
        comps.forEach(function (c) { ids[c.id] = 1; });
        S.model.components = S.model.components.filter(function (c) {
          return !ids[c.id];
        });
        S.model.wires = S.model.wires.filter(function (w) {
          return !ids[w.a.c] && !ids[w.b.c];
        });
        S.probePins = S.probePins.filter(function (pp) { return !ids[pp.c]; });
        S.selected = {};
      }
      S.solved = null;
      markDirty();
      renderInspector();
      renderProbeChips();
      requestDraw();
      updateStatus();
    }

    function rotateSelected() {
      var comps = selectedComps();
      if (S.tool === 'place') {
        S.placeRot = (S.placeRot + 1) % 4;
        requestDraw();
        return;
      }
      if (!comps.length) return;
      pushUndo();
      comps.forEach(function (c) { c.rot = (c.rot + 1) % 4; });
      markDirty();
      renderInspector();
      requestDraw();
    }

    function duplicateSelected() {
      var comps = selectedComps();
      if (!comps.length) return;
      pushUndo();
      var idMap = {};
      var newSelection = {};
      comps.forEach(function (comp) {
        var def = catMap[comp.type];
        var copy = clone(comp);
        copy.id = uid('c');
        copy.label = nextLabel(S.model, def);
        copy.x += 3; copy.y += 3;
        S.model.components.push(copy);
        idMap[comp.id] = copy.id;
        newSelection[copy.id] = 1;
      });
      S.model.wires.slice().forEach(function (w) {
        if (idMap[w.a.c] && idMap[w.b.c]) {
          S.model.wires.push({
            id: uid('w'),
            a: { c: idMap[w.a.c], p: w.a.p },
            b: { c: idMap[w.b.c], p: w.b.p }
          });
        }
      });
      S.selected = newSelection;
      markDirty();
      renderInspector();
      requestDraw();
      updateStatus();
    }

    function connectPins(a, b) {
      if (a.c === b.c && a.p === b.p) return false;
      var exists = S.model.wires.some(function (w) {
        return (w.a.c === a.c && w.a.p === a.p && w.b.c === b.c && w.b.p === b.p) ||
          (w.a.c === b.c && w.a.p === b.p && w.b.c === a.c && w.b.p === a.p);
      });
      if (exists) return false;
      pushUndo();
      S.model.wires.push({ id: uid('w'), a: { c: a.c, p: a.p }, b: { c: b.c, p: b.p } });
      S.solved = null;
      markDirty();
      requestDraw();
      updateStatus();
      return true;
    }

    function setTool(tool) {
      S.tool = tool;
      if (tool !== 'wire') S.wireStart = null;
      Object.keys(toolBtns).forEach(function (key) {
        toolBtns[key].classList.toggle('pro-circuit-on', key === tool);
      });
      canvas.style.cursor = tool === 'pan' ? 'grab'
        : (tool === 'place' || tool === 'wire' || tool === 'probe')
          ? 'crosshair' : 'default';
      if (tool !== 'place') renderPalette();
      updateStatus();
      requestDraw();
    }

    /* ---------- 座標 / 視圖 ---------- */

    function canvasSize() {
      var rect = canvasWrap.getBoundingClientRect();
      return {
        w: Math.max(50, rect.width || canvasWrap.clientWidth || 600),
        h: Math.max(50, rect.height || canvasWrap.clientHeight || 400)
      };
    }
    function resizeCanvas() {
      var size = canvasSize();
      var dpr = (typeof window !== 'undefined' && window.devicePixelRatio) || 1;
      canvas.width = Math.round(size.w * dpr);
      canvas.height = Math.round(size.h * dpr);
      canvas._cssW = size.w;
      canvas._cssH = size.h;
      canvas._dpr = dpr;
      requestDraw();
    }
    function worldToScreen(wx, wy) {
      var size = canvasSize();
      return {
        x: size.w / 2 + (wx * GRID + S.view.ox) * S.view.zoom,
        y: size.h / 2 + (wy * GRID + S.view.oy) * S.view.zoom
      };
    }
    function screenToWorld(sx, sy) {
      var size = canvasSize();
      return {
        x: ((sx - size.w / 2) / S.view.zoom - S.view.ox) / GRID,
        y: ((sy - size.h / 2) / S.view.zoom - S.view.oy) / GRID
      };
    }
    function snapValue(v) { return S.snap ? Math.round(v) : Math.round(v * 2) / 2; }
    function zoomBy(factor, centerScreen) {
      var size = canvasSize();
      var cx = centerScreen ? centerScreen.x : size.w / 2;
      var cy = centerScreen ? centerScreen.y : size.h / 2;
      var before = screenToWorld(cx, cy);
      S.view.zoom = clamp(S.view.zoom * factor, 0.25, 4);
      var afterScreen = worldToScreen(before.x, before.y);
      S.view.ox += (cx - afterScreen.x) / S.view.zoom;
      S.view.oy += (cy - afterScreen.y) / S.view.zoom;
      requestDraw();
      updateStatus();
    }
    function fitView() {
      if (!S.model.components.length) {
        S.view = { ox: 0, oy: 0, zoom: 1 };
        requestDraw();
        return;
      }
      var minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
      S.model.components.forEach(function (comp) {
        var def = catMap[comp.type];
        def.pins.forEach(function (pin, i) {
          var p = pinWorld(comp, def, i);
          minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x);
          minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y);
        });
        minX = Math.min(minX, comp.x - 2); maxX = Math.max(maxX, comp.x + 2);
        minY = Math.min(minY, comp.y - 2); maxY = Math.max(maxY, comp.y + 2);
      });
      var size = canvasSize();
      var spanX = Math.max(8, (maxX - minX + 4) * GRID);
      var spanY = Math.max(8, (maxY - minY + 4) * GRID);
      S.view.zoom = clamp(Math.min(size.w / spanX, size.h / spanY), 0.25, 2.2);
      S.view.ox = -((minX + maxX) / 2) * GRID;
      S.view.oy = -((minY + maxY) / 2) * GRID;
      requestDraw();
      updateStatus();
    }

    /* ---------- 接線幾何 ---------- */

    function wirePoints(wire) {
      var compA = compById(S.model, wire.a.c);
      var compB = compById(S.model, wire.b.c);
      if (!compA || !compB) return null;
      var a = pinWorld(compA, catMap[compA.type], wire.a.p);
      var b = pinWorld(compB, catMap[compB.type], wire.b.p);
      return routePoints(a, b);
    }
    function routePoints(a, b) {
      if (Math.abs(a.x - b.x) < 0.01 || Math.abs(a.y - b.y) < 0.01) {
        return [a, b];
      }
      var midX = (a.x + b.x) / 2;
      return [a, { x: midX, y: a.y }, { x: midX, y: b.y }, b];
    }
    function distToSegment(p, a, b) {
      var dx = b.x - a.x, dy = b.y - a.y;
      var lenSq = dx * dx + dy * dy;
      var t = lenSq ? ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq : 0;
      t = clamp(t, 0, 1);
      var cx = a.x + t * dx, cy = a.y + t * dy;
      return Math.hypot(p.x - cx, p.y - cy);
    }
    function compBounds(comp) {
      var def = catMap[comp.type];
      var minX = -1.6, maxX = 1.6, minY = -1.4, maxY = 1.4;
      def.pins.forEach(function (pin) {
        minX = Math.min(minX, pin.x); maxX = Math.max(maxX, pin.x);
        minY = Math.min(minY, pin.y); maxY = Math.max(maxY, pin.y);
      });
      return { minX: minX - 0.4, maxX: maxX + 0.4, minY: minY - 0.5, maxY: maxY + 0.5 };
    }
    function hitTest(world) {
      var i, comp, def;
      /* 接腳優先 */
      for (i = S.model.components.length - 1; i >= 0; i--) {
        comp = S.model.components[i];
        def = catMap[comp.type];
        for (var pi = 0; pi < def.pins.length; pi++) {
          var p = pinWorld(comp, def, pi);
          if (Math.hypot(world.x - p.x, world.y - p.y) < 0.5) {
            return { kind: 'pin', comp: comp, pin: pi, point: p };
          }
        }
      }
      for (i = S.model.components.length - 1; i >= 0; i--) {
        comp = S.model.components[i];
        var local = rotatePoint(world.x - comp.x, world.y - comp.y, (4 - comp.rot) % 4);
        var bounds = compBounds(comp);
        if (local.x >= bounds.minX && local.x <= bounds.maxX &&
            local.y >= bounds.minY && local.y <= bounds.maxY) {
          return { kind: 'comp', comp: comp };
        }
      }
      var bestWire = null, bestDist = 0.4;
      S.model.wires.forEach(function (wire) {
        var pts = wirePoints(wire);
        if (!pts) return;
        for (var si = 0; si < pts.length - 1; si++) {
          var d = distToSegment(world, pts[si], pts[si + 1]);
          if (d < bestDist) { bestDist = d; bestWire = wire; }
        }
      });
      if (bestWire) return { kind: 'wire', wire: bestWire };
      return null;
    }

    /* ---------- 原理圖繪製 ---------- */

    function requestDraw() {
      if (S.destroyed || S.rafPending) return;
      if (typeof requestAnimationFrame === 'function') {
        S.rafPending = true;
        requestAnimationFrame(function () {
          S.rafPending = false;
          draw();
        });
      } else {
        draw();
      }
    }

    function draw() {
      var ctx = canvas.getContext && canvas.getContext('2d');
      if (!ctx) return;
      var size = canvasSize();
      var dpr = canvas._dpr || 1;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.fillStyle = '#0d1220';
      ctx.fillRect(0, 0, size.w, size.h);
      drawGrid(ctx, size);
      drawWires(ctx);
      S.model.components.forEach(function (comp) {
        drawComponent(ctx, comp, false);
      });
      drawPinDots(ctx);
      drawNetLabels(ctx);
      drawOverlays(ctx);
      if (!S.model.components.length) {
        ctx.fillStyle = 'rgba(159,180,216,0.75)';
        ctx.font = '15px "Noto Sans TC",sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText('從左側面板選擇元件放置，或載入上方預設電路', size.w / 2, size.h / 2 - 10);
        ctx.font = '12px "Noto Sans TC",sans-serif';
        ctx.fillText('接線工具：點一個接腳，再點另一個接腳', size.w / 2, size.h / 2 + 16);
      }
    }

    function drawGrid(ctx, size) {
      if (!S.showGrid) return;
      var tl = screenToWorld(0, 0);
      var br = screenToWorld(size.w, size.h);
      var step = S.view.zoom < 0.45 ? 5 : 1;
      ctx.fillStyle = 'rgba(120,150,200,0.28)';
      for (var gx = Math.floor(tl.x / step) * step; gx <= br.x; gx += step) {
        for (var gy = Math.floor(tl.y / step) * step; gy <= br.y; gy += step) {
          var p = worldToScreen(gx, gy);
          var major = (gx % 5 === 0 && gy % 5 === 0);
          ctx.globalAlpha = major ? 0.9 : 0.45;
          ctx.fillRect(p.x - 1, p.y - 1, 2, 2);
        }
      }
      ctx.globalAlpha = 1;
      /* 原點十字 */
      var origin = worldToScreen(0, 0);
      ctx.strokeStyle = 'rgba(245,197,66,0.35)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(origin.x - 8, origin.y); ctx.lineTo(origin.x + 8, origin.y);
      ctx.moveTo(origin.x, origin.y - 8); ctx.lineTo(origin.x, origin.y + 8);
      ctx.stroke();
    }

    function netVoltageRange() {
      if (!S.solved || !S.solved.ok) return 5;
      var max = 1;
      Object.keys(S.solved.voltages).forEach(function (k) {
        max = Math.max(max, Math.abs(S.solved.voltages[k]));
      });
      return max;
    }

    function drawWires(ctx) {
      var vmax = netVoltageRange();
      var netInfo = S.solved && S.solved.netInfo;
      S.model.wires.forEach(function (wire) {
        var pts = wirePoints(wire);
        if (!pts) return;
        var isSelected = S.selectedWire === wire.id;
        var isHover = S.hover && S.hover.kind === 'wire' &&
          S.hover.wire.id === wire.id;
        var color = '#7fd4a8';
        if (S.solved && S.solved.ok && S.colorByVoltage && netInfo) {
          var netId = netOfPin(netInfo, wire.a.c, wire.a.p);
          if (netId) color = voltageColor(S.solved.voltages[netId], vmax);
        }
        ctx.strokeStyle = isSelected ? '#f5c542' : color;
        ctx.lineWidth = isSelected || isHover ? 3.4 : 2.2;
        ctx.lineJoin = 'round';
        ctx.beginPath();
        pts.forEach(function (p, i) {
          var s = worldToScreen(p.x, p.y);
          if (i === 0) ctx.moveTo(s.x, s.y);
          else ctx.lineTo(s.x, s.y);
        });
        ctx.stroke();
        /* 轉角接點 */
        ctx.fillStyle = isSelected ? '#f5c542' : color;
        pts.slice(1, -1).forEach(function (p) {
          var s = worldToScreen(p.x, p.y);
          ctx.beginPath();
          ctx.arc(s.x, s.y, 2.6, 0, Math.PI * 2);
          ctx.fill();
        });
      });
      /* 接線中的預覽 */
      if (S.tool === 'wire' && S.wireStart) {
        var startComp = compById(S.model, S.wireStart.c);
        if (startComp) {
          var a = pinWorld(startComp, catMap[startComp.type], S.wireStart.p);
          var target = S.hover && S.hover.kind === 'pin'
            ? S.hover.point
            : { x: snapValue(S.mouseWorld.x), y: snapValue(S.mouseWorld.y) };
          var pts2 = routePoints(a, target);
          ctx.strokeStyle = '#f5c542';
          ctx.lineWidth = 2;
          ctx.setLineDash([6, 4]);
          ctx.beginPath();
          pts2.forEach(function (p, i) {
            var s = worldToScreen(p.x, p.y);
            if (i === 0) ctx.moveTo(s.x, s.y);
            else ctx.lineTo(s.x, s.y);
          });
          ctx.stroke();
          ctx.setLineDash([]);
        }
      }
    }

    function drawPinDots(ctx) {
      S.model.components.forEach(function (comp) {
        var def = catMap[comp.type];
        def.pins.forEach(function (pin, i) {
          var p = pinWorld(comp, def, i);
          var s = worldToScreen(p.x, p.y);
          var isHover = S.hover && S.hover.kind === 'pin' &&
            S.hover.comp.id === comp.id && S.hover.pin === i;
          var isStart = S.wireStart && S.wireStart.c === comp.id &&
            S.wireStart.p === i;
          var isProbe = S.probePins.some(function (pp) {
            return pp.c === comp.id && pp.p === i;
          });
          ctx.fillStyle = isStart ? '#f5c542'
            : (isProbe ? '#ff7ab6' : (isHover ? '#ffffff' : '#9fd8ff'));
          ctx.beginPath();
          ctx.arc(s.x, s.y, isHover || isStart ? 5 : 3.2, 0, Math.PI * 2);
          ctx.fill();
          if (isProbe) {
            ctx.strokeStyle = '#ff7ab6';
            ctx.lineWidth = 1.6;
            ctx.beginPath();
            ctx.arc(s.x, s.y, 8, 0, Math.PI * 2);
            ctx.stroke();
          }
        });
      });
    }

    function drawNetLabels(ctx) {
      if (!S.solved || !S.solved.ok || !S.colorByVoltage) return;
      var netInfo = S.solved.netInfo;
      var labelled = {};
      ctx.font = '10px ui-monospace,monospace';
      ctx.textAlign = 'center';
      S.model.wires.forEach(function (wire) {
        var netId = netOfPin(netInfo, wire.a.c, wire.a.p);
        if (!netId || labelled[netId]) return;
        var pts = wirePoints(wire);
        if (!pts || pts.length < 2) return;
        var mid = pts[Math.floor(pts.length / 2)];
        var prev = pts[Math.floor(pts.length / 2) - 1] || pts[0];
        var mx = (mid.x + prev.x) / 2, my = (mid.y + prev.y) / 2;
        var s = worldToScreen(mx, my);
        var net = netInfo.netById[netId];
        var text = net.name + ' ' + fmtV(S.solved.voltages[netId]);
        var w = ctx.measureText(text).width + 8;
        ctx.fillStyle = 'rgba(10,15,26,0.82)';
        ctx.fillRect(s.x - w / 2, s.y - 15, w, 13);
        ctx.fillStyle = '#cfe6ff';
        ctx.fillText(text, s.x, s.y - 5);
        labelled[netId] = 1;
      });
    }

    function drawOverlays(ctx) {
      /* 放置預覽 */
      if (S.tool === 'place' && S.placeType && S.mouseInCanvas) {
        var def = catMap[S.placeType];
        var ghost = {
          id: '__ghost', type: S.placeType, label: '',
          x: snapValue(S.mouseWorld.x), y: snapValue(S.mouseWorld.y),
          rot: S.placeRot, value: def.defaultValue,
          props: defaultProps(S.placeType), state: {}
        };
        if (S.placeType === 'switch') ghost.state.closed = false;
        if (S.placeType === 'logic_input') ghost.state.level = 0;
        ctx.globalAlpha = 0.55;
        drawComponent(ctx, ghost, true);
        ctx.globalAlpha = 1;
      }
      /* 框選 */
      if (S.drag && S.drag.kind === 'marquee') {
        var a = worldToScreen(S.drag.startWorld.x, S.drag.startWorld.y);
        var b = worldToScreen(S.mouseWorld.x, S.mouseWorld.y);
        ctx.strokeStyle = '#f5c542';
        ctx.fillStyle = 'rgba(245,197,66,0.12)';
        ctx.lineWidth = 1.2;
        var x = Math.min(a.x, b.x), y = Math.min(a.y, b.y);
        var w = Math.abs(b.x - a.x), h = Math.abs(b.y - a.y);
        ctx.fillRect(x, y, w, h);
        ctx.strokeRect(x, y, w, h);
      }
      /* hover 提示 */
      if (S.hover && S.mouseInCanvas && S.tool !== 'place') {
        var text = hoverText();
        if (text) {
          var pos = worldToScreen(S.mouseWorld.x, S.mouseWorld.y);
          ctx.font = '11px "Noto Sans TC",sans-serif';
          var lines = text.split('\n');
          var width = 0;
          lines.forEach(function (line) {
            width = Math.max(width, ctx.measureText(line).width);
          });
          var boxW = width + 14, boxH = lines.length * 15 + 10;
          var bx = clamp(pos.x + 14, 4, Math.max(4, canvasSize().w - boxW - 4));
          var by = clamp(pos.y + 14, 4, Math.max(4, canvasSize().h - boxH - 4));
          ctx.fillStyle = 'rgba(10,15,26,0.92)';
          ctx.strokeStyle = '#3a4a6b';
          ctx.beginPath();
          ctx.rect(bx, by, boxW, boxH);
          ctx.fill(); ctx.stroke();
          ctx.fillStyle = '#e6ebf5';
          ctx.textAlign = 'left';
          lines.forEach(function (line, i) {
            ctx.fillText(line, bx + 7, by + 16 + i * 15);
          });
        }
      }
    }

    function hoverText() {
      var hover = S.hover;
      if (!hover) return '';
      if (hover.kind === 'pin') {
        var def = catMap[hover.comp.type];
        var lines = [hover.comp.label + ' · 接腳 ' + def.pins[hover.pin].name];
        if (S.solved && S.solved.ok) {
          var netId = netOfPin(S.solved.netInfo, hover.comp.id, hover.pin);
          var net = netId && S.solved.netInfo.netById[netId];
          if (net) {
            lines.push('網 ' + net.name + ' = ' + fmtV(S.solved.voltages[netId]));
          }
        }
        if (S.tool === 'wire') lines.push(S.wireStart ? '點此完成接線' : '點此開始接線');
        if (S.tool === 'probe') lines.push('點此加入/移除探測點');
        return lines.join('\n');
      }
      if (hover.kind === 'comp') {
        var comp = hover.comp;
        var cdef = catMap[comp.type];
        var lines2 = [comp.label + ' · ' + cdef.name +
          (cdef.unit ? ' ' + formatSI(comp.value, cdef.unit) : '')];
        var res = S.solved && S.solved.results[comp.id];
        if (res) {
          lines2.push('V ' + fmtV(res.voltage) + '　I ' + fmtI(res.current) +
            '　P ' + fmtP(res.power));
        }
        if (comp.type === 'switch' || comp.type === 'pushbutton') {
          lines2.push(comp.state && comp.state.closed ? '狀態：閉合（點切換）' : '狀態：斷開（點切換）');
        }
        if (comp.type === 'logic_input') {
          lines2.push('邏輯值：' + (comp.state && comp.state.level ? '1' : '0') + '（點切換）');
        }
        return lines2.join('\n');
      }
      if (hover.kind === 'wire') {
        if (S.solved && S.solved.ok) {
          var netId2 = netOfPin(S.solved.netInfo, hover.wire.a.c, hover.wire.a.p);
          var net2 = netId2 && S.solved.netInfo.netById[netId2];
          if (net2) return '網 ' + net2.name + ' = ' + fmtV(S.solved.voltages[netId2]);
        }
        return '接線（點選取，Delete 刪除）';
      }
      return '';
    }

    function drawComponent(ctx, comp, isGhost) {
      var def = catMap[comp.type];
      if (!def) return;
      var center = worldToScreen(comp.x, comp.y);
      var scale = GRID * S.view.zoom;
      var res = !isGhost && S.solved ? S.solved.results[comp.id] : null;
      var isSelected = !isGhost && !!S.selected[comp.id];
      var isHover = !isGhost && S.hover && S.hover.kind === 'comp' &&
        S.hover.comp.id === comp.id;

      /* 發光（LED / 燈泡） */
      var brightness = res && res.extra ? num(res.extra.brightness, 0) : 0;
      if (brightness > 0.02 && (comp.type === 'led' || comp.type === 'lamp')) {
        var glowColor = comp.type === 'lamp' ? '255,214,90'
          : ledColorRgb(comp.props && comp.props.color);
        var radius = scale * (1.1 + brightness * 1.6);
        var grad = ctx.createRadialGradient(
          center.x, center.y, 2, center.x, center.y, radius);
        grad.addColorStop(0, 'rgba(' + glowColor + ',' +
          clamp(0.55 * brightness, 0, 0.8) + ')');
        grad.addColorStop(1, 'rgba(' + glowColor + ',0)');
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.arc(center.x, center.y, radius, 0, Math.PI * 2);
        ctx.fill();
      }

      ctx.save();
      ctx.translate(center.x, center.y);
      ctx.rotate(comp.rot * Math.PI / 2);
      ctx.scale(scale, scale);
      ctx.lineWidth = 2.1 / scale;
      ctx.strokeStyle = isSelected ? '#f5c542' : (isHover ? '#ffffff' : '#dbe6ff');
      ctx.fillStyle = '#16203a';
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      drawSymbol(ctx, comp, def, res);
      ctx.restore();

      if (isGhost) return;

      /* 選取框 */
      if (isSelected) {
        var bounds = compBounds(comp);
        var corners = [
          rotatePoint(bounds.minX, bounds.minY, comp.rot),
          rotatePoint(bounds.maxX, bounds.minY, comp.rot),
          rotatePoint(bounds.maxX, bounds.maxY, comp.rot),
          rotatePoint(bounds.minX, bounds.maxY, comp.rot)
        ].map(function (p) {
          return worldToScreen(comp.x + p.x, comp.y + p.y);
        });
        ctx.strokeStyle = 'rgba(245,197,66,0.9)';
        ctx.lineWidth = 1.4;
        ctx.setLineDash([5, 4]);
        ctx.beginPath();
        corners.forEach(function (p, i) {
          if (i === 0) ctx.moveTo(p.x, p.y);
          else ctx.lineTo(p.x, p.y);
        });
        ctx.closePath();
        ctx.stroke();
        ctx.setLineDash([]);
      }

      /* 標籤（保持正向） */
      var labelOffset = labelOffsetFor(comp);
      var lp = worldToScreen(comp.x + labelOffset.x, comp.y + labelOffset.y);
      ctx.font = '600 11px "Noto Sans TC",sans-serif';
      ctx.textAlign = 'center';
      ctx.fillStyle = isSelected ? '#ffe9b0' : '#c7d4ec';
      var valueText = def.unit ? formatSI(comp.value, def.unit) : '';
      if (comp.type === 'bjt_npn' || comp.type === 'bjt_pnp') {
        valueText = 'β=' + fmtPlain(comp.value, 3);
      }
      ctx.fillText(comp.label + (valueText ? ' ' + valueText : ''), lp.x, lp.y);

      /* 電流箭頭 */
      if (S.showCurrents && res && Math.abs(res.current) > 1e-9 &&
          def.pins.length >= 2 && comp.type !== 'ground') {
        drawCurrentArrow(ctx, comp, def, res.current);
      }
    }

    function labelOffsetFor(comp) {
      var bounds = compBounds(comp);
      var bottom = rotatePoint(0, bounds.maxY + 0.55, comp.rot);
      if (comp.rot === 1 || comp.rot === 3) {
        return { x: comp.rot === 1 ? -2.6 : 2.6, y: 0.35 };
      }
      return { x: bottom.x, y: Math.abs(bottom.y) };
    }

    function ledColorRgb(color) {
      switch (String(color || 'red').toLowerCase()) {
        case 'green': return '80,255,140';
        case 'blue': return '90,160,255';
        case 'yellow': return '255,230,90';
        case 'white': return '255,255,240';
        default: return '255,80,80';
      }
    }

    function drawCurrentArrow(ctx, comp, def, current) {
      var a = pinWorld(comp, def, 0);
      var b = pinWorld(comp, def, 1);
      if (current < 0) { var tmp = a; a = b; b = tmp; }
      var mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      var dx = b.x - a.x, dy = b.y - a.y;
      var len = Math.hypot(dx, dy) || 1;
      dx /= len; dy /= len;
      var mag = clamp(0.35 + Math.log10(Math.abs(current) * 1000 + 1) * 0.35, 0.35, 1.4);
      var tip = worldToScreen(mid.x + dx * mag * 0.5, mid.y + dy * mag * 0.5);
      var tail = worldToScreen(mid.x - dx * mag * 0.5, mid.y - dy * mag * 0.5);
      ctx.strokeStyle = '#ffb020';
      ctx.fillStyle = '#ffb020';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(tail.x, tail.y);
      ctx.lineTo(tip.x, tip.y);
      ctx.stroke();
      var angle = Math.atan2(tip.y - tail.y, tip.x - tail.x);
      ctx.beginPath();
      ctx.moveTo(tip.x, tip.y);
      ctx.lineTo(tip.x - 8 * Math.cos(angle - 0.45), tip.y - 8 * Math.sin(angle - 0.45));
      ctx.lineTo(tip.x - 8 * Math.cos(angle + 0.45), tip.y - 8 * Math.sin(angle + 0.45));
      ctx.closePath();
      ctx.fill();
    }

    /* 元件符號（本機座標，格為單位；ctx 已平移/旋轉/縮放） */
    function drawSymbol(ctx, comp, def, res) {
      var scale = GRID * S.view.zoom;
      function line(x1, y1, x2, y2) {
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.stroke();
      }
      function poly(points, close, fill) {
        ctx.beginPath();
        points.forEach(function (p, i) {
          if (i === 0) ctx.moveTo(p[0], p[1]);
          else ctx.lineTo(p[0], p[1]);
        });
        if (close) ctx.closePath();
        if (fill) ctx.fill();
        ctx.stroke();
      }
      function circle(x, y, r, fill) {
        ctx.beginPath();
        ctx.arc(x, y, r, 0, Math.PI * 2);
        if (fill) ctx.fill();
        ctx.stroke();
      }
      function text(str, x, y, size, color) {
        ctx.save();
        ctx.fillStyle = color || '#c7d4ec';
        ctx.font = '600 ' + (size || 0.55) + 'px "Noto Sans TC",sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(str, x, y);
        ctx.restore();
      }
      function arrowHead(x, y, angle, size) {
        var s = size || 0.32;
        poly([
          [x, y],
          [x - s * Math.cos(angle - 0.45), y - s * Math.sin(angle - 0.45)],
          [x - s * Math.cos(angle + 0.45), y - s * Math.sin(angle + 0.45)]
        ], true, true);
      }
      function leadsToBody(bodyHalf) {
        line(-2, 0, -bodyHalf, 0);
        line(bodyHalf, 0, 2, 0);
      }
      void scale;

      switch (comp.type) {
        case 'resistor': {
          leadsToBody(1);
          var pts = [[-1, 0]];
          for (var i = 0; i < 6; i++) {
            pts.push([-1 + (i + 0.5) * (2 / 6), i % 2 === 0 ? -0.38 : 0.38]);
          }
          pts.push([1, 0]);
          poly(pts, false, false);
          break;
        }
        case 'potentiometer': {
          line(-2, 0, -1, 0);
          line(1, 0, 2, 0);
          var ppts = [[-1, 0]];
          for (var pi = 0; pi < 6; pi++) {
            ppts.push([-1 + (pi + 0.5) * (2 / 6), pi % 2 === 0 ? -0.38 : 0.38]);
          }
          ppts.push([1, 0]);
          poly(ppts, false, false);
          var f = clamp(num(comp.props && comp.props.wiper, 50), 0, 100) / 100;
          var wx = -1 + f * 2;
          line(0, -2, wx, -0.55);
          arrowHead(wx, -0.42, Math.PI / 2, 0.3);
          break;
        }
        case 'capacitor': {
          line(-2, 0, -0.18, 0);
          line(0.18, 0, 2, 0);
          line(-0.18, -0.85, -0.18, 0.85);
          line(0.18, -0.85, 0.18, 0.85);
          break;
        }
        case 'inductor': {
          line(-2, 0, -1, 0);
          line(1, 0, 2, 0);
          ctx.beginPath();
          for (var li = 0; li < 4; li++) {
            ctx.arc(-0.75 + li * 0.5, 0, 0.25, Math.PI, 0, false);
          }
          ctx.stroke();
          break;
        }
        case 'fuse': {
          leadsToBody(0.9);
          ctx.strokeRect(-0.9, -0.32, 1.8, 0.64);
          line(-0.9, 0, 0.9, 0);
          break;
        }
        case 'diode': case 'led': case 'zener': {
          line(-2, 0, -0.55, 0);
          line(0.55, 0, 2, 0);
          poly([[-0.55, -0.6], [-0.55, 0.6], [0.55, 0]], true, true);
          if (comp.type === 'zener') {
            poly([[0.55, -0.85], [0.55, 0.6], [0.85, 0.6]], false, false);
            poly([[0.55, 0.85], [0.55, -0.6], [0.25, -0.6]], false, false);
          } else {
            line(0.55, -0.6, 0.55, 0.6);
          }
          if (comp.type === 'led') {
            var bright = res && res.extra ? num(res.extra.brightness, 0) : 0;
            ctx.save();
            ctx.strokeStyle = bright > 0.05 ? '#ffd166' : ctx.strokeStyle;
            [[0.1, -0.95], [0.75, -0.95]].forEach(function (origin) {
              line(origin[0], origin[1], origin[0] + 0.45, origin[1] - 0.45);
              arrowHead(origin[0] + 0.45, origin[1] - 0.45, -Math.PI / 4, 0.26);
            });
            ctx.restore();
          }
          break;
        }
        case 'vdc': case 'battery': case 'vac': case 'vsquare': case 'idc': {
          line(0, -2, 0, -0.95);
          line(0, 0.95, 0, 2);
          if (comp.type === 'battery') {
            line(-0.85, -0.35, 0.85, -0.35);
            line(-0.4, 0.35, 0.4, 0.35);
            ctx.save();
            ctx.lineWidth *= 2.4;
            line(-0.4, 0.5, 0.4, 0.5);
            ctx.restore();
            text('+', 1.15, -0.35, 0.6);
            text('−', 1.15, 0.42, 0.6);
          } else {
            circle(0, 0, 0.95, true);
            if (comp.type === 'vdc') {
              text('+', 0, -0.42, 0.75);
              line(-0.32, 0.42, 0.32, 0.42);
            } else if (comp.type === 'vac') {
              ctx.beginPath();
              for (var ai = 0; ai <= 24; ai++) {
                var ax = -0.6 + ai * (1.2 / 24);
                var ay = -0.42 * Math.sin(ai / 24 * Math.PI * 2);
                if (ai === 0) ctx.moveTo(ax, ay);
                else ctx.lineTo(ax, ay);
              }
              ctx.stroke();
            } else if (comp.type === 'vsquare') {
              poly([[-0.6, 0.4], [-0.6, -0.4], [0, -0.4], [0, 0.4],
                [0.6, 0.4], [0.6, -0.4]], false, false);
            } else if (comp.type === 'idc') {
              line(0, 0.55, 0, -0.4);
              arrowHead(0, -0.58, -Math.PI / 2, 0.36);
            }
          }
          break;
        }
        case 'clock': {
          ctx.strokeRect(-1.5, -0.95, 2.4, 1.9);
          poly([[-1.05, 0.4], [-1.05, -0.4], [-0.35, -0.4], [-0.35, 0.4],
            [0.35, 0.4], [0.35, -0.4]], false, false);
          line(0.9, 0, 2, 0);
          line(-0.3, 0.95, 0, 0.95);
          line(0, 0.95, 0, 2);
          break;
        }
        case 'ground': {
          line(0, -1, 0, 0);
          line(-0.85, 0, 0.85, 0);
          line(-0.55, 0.3, 0.55, 0.3);
          line(-0.25, 0.6, 0.25, 0.6);
          break;
        }
        case 'bjt_npn': case 'bjt_pnp': {
          var npn = comp.type === 'bjt_npn';
          line(-2, 0, -0.25, 0);
          ctx.save();
          ctx.lineWidth *= 2.2;
          line(-0.25, -0.9, -0.25, 0.9);
          ctx.restore();
          line(0.05, -0.55, 1, -1.15);
          line(1, -1.15, 1, -2);
          line(0.05, 0.55, 1, 1.15);
          line(1, 1.15, 1, 2);
          if (npn) arrowHead(0.78, 1.0, Math.atan2(0.6, 0.95), 0.34);
          else arrowHead(0.28, 0.68, Math.atan2(-0.6, -0.95), 0.34);
          text(npn ? 'NPN' : 'PNP', 0.15, 0, 0.42, '#8fa5c9');
          break;
        }
        case 'mosfet_n': case 'mosfet_p': {
          var nmos = comp.type === 'mosfet_n';
          line(-2, 0, -0.55, 0);
          line(-0.55, -0.9, -0.55, 0.9);
          ctx.save();
          ctx.lineWidth *= 2;
          line(0.05, -0.9, 0.05, -0.35);
          line(0.05, -0.18, 0.05, 0.18);
          line(0.05, 0.35, 0.05, 0.9);
          ctx.restore();
          line(0.05, -0.62, 1, -0.62);
          line(1, -0.62, 1, -2);
          line(0.05, 0.62, 1, 0.62);
          line(1, 0.62, 1, 2);
          line(0.05, 0, 0.75, 0);
          if (nmos) arrowHead(0.72, 0, 0, 0.3);
          else arrowHead(0.1, 0, Math.PI, 0.3);
          text(nmos ? 'N' : 'P', -1.25, -0.75, 0.5, '#8fa5c9');
          break;
        }
        case 'opamp': case 'comparator': {
          line(-3, -1, -1.55, -1);
          line(-3, 1, -1.55, 1);
          line(1.75, 0, 3, 0);
          line(0, -2, 0, -1.05);
          line(0, 1.05, 0, 2);
          poly([[-1.55, -1.5], [-1.55, 1.5], [1.75, 0]], true, true);
          text('−', -1.05, -0.95, 0.7);
          text('+', -1.05, 0.95, 0.7);
          if (comp.type === 'comparator') {
            poly([[-0.5, 0.35], [-0.1, 0.35], [-0.1, -0.35], [0.3, -0.35]],
              false, false);
          }
          break;
        }
        case 'timer555': {
          ctx.fillRect(-2, -2.5, 4, 5);
          ctx.strokeRect(-2, -2.5, 4, 5);
          def.pins.forEach(function (pin) {
            line(pin.x, pin.y, pin.x < 0 ? -2 : 2, pin.y);
            text(pin.name, pin.x < 0 ? -1.25 : 1.25, pin.y, 0.42, '#9fb4d8');
          });
          var outLevel = res && res.extra ? res.extra.out
            : (comp.state && comp.state.out ? 1 : 0);
          text('555', 0, -0.25, 0.85, '#ffffff');
          text(outLevel ? 'OUT=1' : 'OUT=0', 0, 0.55, 0.45,
            outLevel ? '#7dff9a' : '#8fa5c9');
          break;
        }
        case 'logic_and': case 'logic_nand': {
          line(-3, -1, -1.2, -1);
          line(-3, 1, -1.2, 1);
          var outX = comp.type === 'logic_nand' ? 1.05 : 1.5;
          line(outX, 0, 3, 0);
          ctx.beginPath();
          ctx.moveTo(-1.2, -1.5);
          ctx.lineTo(0.1, -1.5);
          ctx.arc(0.1, 0, 1.5, -Math.PI / 2, Math.PI / 2, false);
          ctx.lineTo(-1.2, 1.5);
          ctx.closePath();
          ctx.fill(); ctx.stroke();
          if (comp.type === 'logic_nand') circle(1.35, 0, 0.3, true);
          text('&', -0.55, 0, 0.7, '#8fa5c9');
          break;
        }
        case 'logic_or': case 'logic_nor':
        case 'logic_xor': case 'logic_xnor': {
          line(-3, -1, -1.05, -1);
          line(-3, 1, -1.05, 1);
          var invert = comp.type === 'logic_nor' || comp.type === 'logic_xnor';
          line(invert ? 1.35 : 1.8, 0, 3, 0);
          function orShape(offsetX) {
            ctx.beginPath();
            ctx.moveTo(-1.4 + offsetX, -1.5);
            ctx.quadraticCurveTo(0.5 + offsetX, -1.35, 1.8 + offsetX, 0);
            ctx.quadraticCurveTo(0.5 + offsetX, 1.35, -1.4 + offsetX, 1.5);
            ctx.quadraticCurveTo(-0.75 + offsetX, 0, -1.4 + offsetX, -1.5);
            ctx.closePath();
            ctx.fill(); ctx.stroke();
          }
          if (comp.type === 'logic_xor' || comp.type === 'logic_xnor') {
            ctx.beginPath();
            ctx.moveTo(-1.75, -1.5);
            ctx.quadraticCurveTo(-1.1, 0, -1.75, 1.5);
            ctx.stroke();
          }
          orShape(invert ? -0.45 : 0);
          if (invert) circle(1.62, 0, 0.3, true);
          text(comp.type.indexOf('xor') >= 0 || comp.type === 'logic_xnor'
            ? '=1' : '≥1', -0.35, 0, 0.55, '#8fa5c9');
          break;
        }
        case 'logic_not': case 'logic_buffer': {
          line(-3, 0, -1.2, 0);
          line(comp.type === 'logic_not' ? 1.45 : 1.9, 0, 3, 0);
          poly([[-1.2, -1.2], [-1.2, 1.2], [0.95, 0]], true, true);
          if (comp.type === 'logic_not') circle(1.25, 0, 0.3, true);
          text('1', -0.55, 0, 0.6, '#8fa5c9');
          break;
        }
        case 'dff': {
          ctx.fillRect(-2, -2, 4, 4);
          ctx.strokeRect(-2, -2, 4, 4);
          line(-3, -1, -2, -1);
          line(-3, 1, -2, 1);
          line(2, -1, 3, -1);
          line(2, 1, 3, 1);
          text('D', -1.45, -1, 0.55);
          poly([[-2, 0.65], [-1.45, 1], [-2, 1.35]], false, false);
          text('Q', 1.45, -1, 0.55);
          text('Q̅', 1.45, 1, 0.55);
          var q = res && res.extra ? res.extra.q : (comp.state && comp.state.q ? 1 : 0);
          text('Q=' + q, 0, 0, 0.55, q ? '#7dff9a' : '#8fa5c9');
          break;
        }
        case 'logic_input': {
          var level = comp.state && comp.state.level ? 1 : 0;
          ctx.save();
          ctx.fillStyle = level ? '#14532d' : '#3d1a24';
          ctx.fillRect(-1.7, -0.85, 2.9, 1.7);
          ctx.restore();
          ctx.strokeRect(-1.7, -0.85, 2.9, 1.7);
          line(1.2, 0, 2, 0);
          text(String(level), -0.25, 0, 0.95, level ? '#7dff9a' : '#ff9db1');
          break;
        }
        case 'logic_output': {
          var outLvl = res && res.extra ? res.extra.level : 0;
          line(-2, 0, -1.15, 0);
          ctx.save();
          ctx.fillStyle = outLvl ? '#14532d' : '#232c42';
          circle(-0.1, 0, 1.0, true);
          ctx.restore();
          text(String(outLvl), -0.1, 0, 0.95, outLvl ? '#7dff9a' : '#8fa5c9');
          break;
        }
        case 'switch': case 'pushbutton': {
          var closed = !!(comp.state && comp.state.closed);
          line(-2, 0, -1, 0);
          line(1, 0, 2, 0);
          circle(-1, 0, 0.16, true);
          circle(1, 0, 0.16, true);
          if (comp.type === 'switch') {
            if (closed) line(-1, 0, 1, 0);
            else line(-1, 0, 0.85, -0.85);
          } else {
            line(-1, -0.75, 1, -0.75);
            line(0, -0.75, 0, -1.25);
            line(-0.55, -1.25, 0.55, -1.25);
            if (closed) {
              line(-1, 0, -1, -0.75);
              line(1, 0, 1, -0.75);
            }
          }
          break;
        }
        case 'lamp': {
          leadsToBody(0.95);
          var lampBright = res && res.extra ? num(res.extra.brightness, 0) : 0;
          ctx.save();
          if (lampBright > 0.05) ctx.fillStyle = 'rgba(255,214,90,0.55)';
          circle(0, 0, 0.95, true);
          ctx.restore();
          line(-0.67, -0.67, 0.67, 0.67);
          line(-0.67, 0.67, 0.67, -0.67);
          break;
        }
        case 'buzzer': {
          leadsToBody(0.8);
          ctx.beginPath();
          ctx.arc(0, 0.35, 0.85, Math.PI, 0, false);
          ctx.closePath();
          ctx.fill(); ctx.stroke();
          var buzzing = res && Math.abs(res.power) > 0.001;
          if (buzzing) {
            [1.15, 1.5].forEach(function (r) {
              ctx.beginPath();
              ctx.arc(0, -0.3, r, -Math.PI * 0.78, -Math.PI * 0.22, false);
              ctx.stroke();
            });
          }
          break;
        }
        case 'motor': {
          leadsToBody(0.95);
          circle(0, 0, 0.95, true);
          text('M', 0, 0, 0.85);
          if (res && Math.abs(res.current) > 0.001) {
            var angle = (Date.now() / 90) % (Math.PI * 2);
            line(0, 0, Math.cos(angle) * 0.7, Math.sin(angle) * 0.7);
          }
          break;
        }
        case 'relay_coil': {
          leadsToBody(0.95);
          ctx.strokeRect(-0.95, -0.55, 1.9, 1.1);
          ctx.beginPath();
          for (var ri = 0; ri < 3; ri++) {
            ctx.arc(-0.55 + ri * 0.55, 0, 0.27, Math.PI * 0.5, Math.PI * 1.5, false);
          }
          ctx.stroke();
          break;
        }
        case 'ammeter': case 'voltmeter': {
          leadsToBody(0.95);
          circle(0, 0, 0.95, true);
          text(comp.type === 'ammeter' ? 'A' : 'V', 0, -0.22, 0.7);
          if (res) {
            var reading = comp.type === 'ammeter'
              ? fmtI(res.current) : fmtV(res.voltage);
            text(reading.replace(' ', ''), 0, 0.42, 0.38, '#7dff9a');
          }
          break;
        }
        case 'probe': {
          line(0, 1, 0, -0.2);
          poly([[0, -1.15], [0.75, -0.55], [0, 0.05]], true, true);
          text('TP', 0.05, -0.55, 0.34, '#0d1220');
          break;
        }
        default: {
          var bounds = compBounds(comp);
          var bx = Math.max(1.2, Math.min(2.2, (bounds.maxX - bounds.minX) / 2 - 0.6));
          var by = Math.max(0.9, Math.min(2.4, (bounds.maxY - bounds.minY) / 2 - 0.2));
          def.pins.forEach(function (pin) {
            line(pin.x, pin.y, clamp(pin.x, -bx, bx), pin.y);
            text(pin.name, pin.x < 0 ? -bx + 0.45 : bx - 0.45, pin.y, 0.4, '#9fb4d8');
          });
          ctx.fillRect(-bx, -by, bx * 2, by * 2);
          ctx.strokeRect(-bx, -by, bx * 2, by * 2);
          text(def.name.slice(0, 6), 0, 0, 0.45);
          break;
        }
      }
    }

    /* ---------- 互動 ---------- */

    function eventPos(ev) {
      var rect = canvas.getBoundingClientRect();
      return { x: ev.clientX - rect.left, y: ev.clientY - rect.top };
    }

    function toggleCompState(comp) {
      comp.state = comp.state || {};
      if (comp.type === 'switch' || comp.type === 'pushbutton') {
        comp.state.closed = !comp.state.closed;
      } else if (comp.type === 'logic_input') {
        comp.state.level = comp.state.level ? 0 : 1;
      } else {
        return false;
      }
      markDirty();
      renderInspector();
      if (S.solved || S.live) runDC(false);
      requestDraw();
      return true;
    }

    canvas.addEventListener('mousedown', function (ev) {
      root.focus();
      var pos = eventPos(ev);
      var world = screenToWorld(pos.x, pos.y);
      S.mouseWorld = world;
      S.mouseInCanvas = true;
      if (ev.button === 2) {
        if (S.wireStart) { S.wireStart = null; requestDraw(); }
        else if (S.tool === 'place') { setTool('select'); renderPalette(); }
        return;
      }
      if (ev.button === 1 || S.tool === 'pan' || S.spaceDown) {
        S.drag = {
          kind: 'pan', startScreen: pos,
          startOx: S.view.ox, startOy: S.view.oy
        };
        canvas.style.cursor = 'grabbing';
        ev.preventDefault();
        return;
      }
      if (ev.button !== 0) return;
      var hit = hitTest(world);

      if (S.tool === 'place' && S.placeType) {
        addComponentAt(S.placeType, snapValue(world.x), snapValue(world.y),
          S.placeRot);
        if (!ev.shiftKey) {
          /* 連續放置同種元件很方便；Esc 或右鍵離開 */
        }
        return;
      }
      if (S.tool === 'wire') {
        if (hit && hit.kind === 'pin') {
          var endpoint = { c: hit.comp.id, p: hit.pin };
          if (!S.wireStart) {
            S.wireStart = endpoint;
          } else {
            var started = S.wireStart;
            if (connectPins(started, endpoint)) {
              S.wireStart = ev.shiftKey ? endpoint : null;
              if (S.solved) runDC(false);
            } else {
              S.wireStart = endpoint;
            }
          }
          requestDraw();
          updateStatus();
        } else {
          S.wireStart = null;
          requestDraw();
        }
        return;
      }
      if (S.tool === 'probe') {
        var probeEndpoint = null;
        if (hit && hit.kind === 'pin') {
          probeEndpoint = { c: hit.comp.id, p: hit.pin };
        } else if (hit && hit.kind === 'wire') {
          probeEndpoint = { c: hit.wire.a.c, p: hit.wire.a.p };
        } else if (hit && hit.kind === 'comp') {
          probeEndpoint = { c: hit.comp.id, p: 0 };
        }
        if (probeEndpoint) toggleProbe(probeEndpoint);
        return;
      }
      /* select 工具 */
      if (hit && (hit.kind === 'comp' || hit.kind === 'pin')) {
        var comp = hit.comp;
        S.selectedWire = null;
        if (ev.shiftKey) {
          if (S.selected[comp.id]) delete S.selected[comp.id];
          else S.selected[comp.id] = 1;
        } else if (!S.selected[comp.id]) {
          S.selected = {};
          S.selected[comp.id] = 1;
        }
        var starts = {};
        selectedComps().forEach(function (c) {
          starts[c.id] = { x: c.x, y: c.y };
        });
        S.drag = {
          kind: 'move', startWorld: world, starts: starts,
          moved: false, undoPushed: false, clickComp: comp,
          wasSelected: true
        };
        if (comp.type === 'pushbutton' && !ev.shiftKey) {
          comp.state = comp.state || {};
          comp.state.closed = true;
          S.drag.pushbutton = comp;
          if (S.solved || S.live) runDC(false);
          requestDraw();
        }
        renderInspector();
        requestDraw();
        updateStatus();
        return;
      }
      if (hit && hit.kind === 'wire') {
        S.selected = {};
        S.selectedWire = hit.wire.id;
        renderInspector();
        requestDraw();
        updateStatus();
        return;
      }
      /* 空白：框選 */
      if (!ev.shiftKey) {
        S.selected = {};
        S.selectedWire = null;
      }
      S.drag = {
        kind: 'marquee', startWorld: world,
        additive: !!ev.shiftKey, base: clone(S.selected)
      };
      renderInspector();
      requestDraw();
    });

    canvas.addEventListener('mousemove', function (ev) {
      var pos = eventPos(ev);
      var world = screenToWorld(pos.x, pos.y);
      S.mouseWorld = world;
      S.mouseInCanvas = true;
      if (S.drag && S.drag.kind === 'pan') {
        S.view.ox = S.drag.startOx + (pos.x - S.drag.startScreen.x) / S.view.zoom;
        S.view.oy = S.drag.startOy + (pos.y - S.drag.startScreen.y) / S.view.zoom;
        requestDraw();
        return;
      }
      if (S.drag && S.drag.kind === 'move') {
        var dx = snapValue(world.x - S.drag.startWorld.x);
        var dy = snapValue(world.y - S.drag.startWorld.y);
        if ((dx !== 0 || dy !== 0) && !S.drag.undoPushed) {
          pushUndo();
          S.drag.undoPushed = true;
          S.drag.moved = true;
        }
        if (S.drag.moved) {
          Object.keys(S.drag.starts).forEach(function (id) {
            var comp = compById(S.model, id);
            if (comp) {
              comp.x = S.drag.starts[id].x + dx;
              comp.y = S.drag.starts[id].y + dy;
            }
          });
          requestDraw();
          updateStatus();
        }
        return;
      }
      S.hover = hitTest(world);
      canvas.style.cursor = S.tool === 'pan' ? 'grab'
        : (S.hover && S.hover.kind !== 'wire') ? 'pointer'
          : (S.tool === 'select' ? 'default' : 'crosshair');
      requestDraw();
      updateStatus();
    });

    function endDrag(ev) {
      if (!S.drag) return;
      var drag = S.drag;
      S.drag = null;
      canvas.style.cursor = S.tool === 'pan' ? 'grab' : 'default';
      if (drag.kind === 'move') {
        if (drag.pushbutton) {
          drag.pushbutton.state.closed = false;
          if (S.solved || S.live) runDC(false);
        } else if (!drag.moved && drag.clickComp) {
          toggleCompState(drag.clickComp);
        }
        if (drag.moved) {
          markDirty();
          renderInspector();
        }
      }
      if (drag.kind === 'marquee') {
        var x1 = Math.min(drag.startWorld.x, S.mouseWorld.x);
        var x2 = Math.max(drag.startWorld.x, S.mouseWorld.x);
        var y1 = Math.min(drag.startWorld.y, S.mouseWorld.y);
        var y2 = Math.max(drag.startWorld.y, S.mouseWorld.y);
        if (x2 - x1 > 0.3 || y2 - y1 > 0.3) {
          S.selected = drag.additive ? drag.base : {};
          S.model.components.forEach(function (comp) {
            if (comp.x >= x1 && comp.x <= x2 && comp.y >= y1 && comp.y <= y2) {
              S.selected[comp.id] = 1;
            }
          });
          renderInspector();
        }
      }
      requestDraw();
      updateStatus();
      void ev;
    }
    canvas.addEventListener('mouseup', endDrag);
    canvas.addEventListener('mouseleave', function () {
      S.mouseInCanvas = false;
      S.hover = null;
      if (S.drag && S.drag.kind !== 'pan') endDrag();
      requestDraw();
    });
    canvas.addEventListener('contextmenu', function (ev) { ev.preventDefault(); });
    canvas.addEventListener('wheel', function (ev) {
      ev.preventDefault();
      var pos = eventPos(ev);
      zoomBy(ev.deltaY < 0 ? 1.12 : 0.89, pos);
    }, { passive: false });
    canvas.addEventListener('dblclick', function (ev) {
      var pos = eventPos(ev);
      var hit = hitTest(screenToWorld(pos.x, pos.y));
      if (hit && (hit.kind === 'comp' || hit.kind === 'pin')) {
        S.selected = {};
        S.selected[hit.comp.id] = 1;
        switchTab('inspector');
        renderInspector();
        if (S.valueInput) {
          S.valueInput.focus();
          S.valueInput.select();
        }
      }
    });

    /* 觸控：單指等同滑鼠、雙指縮放 */
    var touchState = null;
    canvas.addEventListener('touchstart', function (ev) {
      if (ev.touches.length === 2) {
        var t1 = ev.touches[0], t2 = ev.touches[1];
        touchState = {
          dist: Math.hypot(t1.clientX - t2.clientX, t1.clientY - t2.clientY),
          zoom: S.view.zoom
        };
        ev.preventDefault();
      } else if (ev.touches.length === 1) {
        var t = ev.touches[0];
        canvas.dispatchEvent(new MouseEvent('mousedown', {
          clientX: t.clientX, clientY: t.clientY, button: 0, bubbles: true
        }));
        ev.preventDefault();
      }
    }, { passive: false });
    canvas.addEventListener('touchmove', function (ev) {
      if (ev.touches.length === 2 && touchState) {
        var t1 = ev.touches[0], t2 = ev.touches[1];
        var dist = Math.hypot(t1.clientX - t2.clientX, t1.clientY - t2.clientY);
        var rect = canvas.getBoundingClientRect();
        var center = {
          x: (t1.clientX + t2.clientX) / 2 - rect.left,
          y: (t1.clientY + t2.clientY) / 2 - rect.top
        };
        var factor = (touchState.zoom * dist / Math.max(1, touchState.dist)) /
          S.view.zoom;
        zoomBy(factor, center);
        ev.preventDefault();
      } else if (ev.touches.length === 1) {
        var t = ev.touches[0];
        canvas.dispatchEvent(new MouseEvent('mousemove', {
          clientX: t.clientX, clientY: t.clientY, button: 0, bubbles: true
        }));
        ev.preventDefault();
      }
    }, { passive: false });
    canvas.addEventListener('touchend', function (ev) {
      touchState = null;
      canvas.dispatchEvent(new MouseEvent('mouseup', { button: 0, bubbles: true }));
      ev.preventDefault();
    }, { passive: false });

    root.addEventListener('keydown', function (ev) {
      var target = ev.target;
      var tag = target && target.tagName;
      var inField = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
      if (ev.key === 'Escape') {
        if (S.wireStart) { S.wireStart = null; requestDraw(); return; }
        if (S.tool === 'place') { setTool('select'); renderPalette(); return; }
        if (inField) { target.blur(); return; }
        S.selected = {};
        S.selectedWire = null;
        renderInspector();
        requestDraw();
        return;
      }
      if (inField) return;
      var key = ev.key.toLowerCase();
      if ((ev.ctrlKey || ev.metaKey) && key === 'z') {
        ev.preventDefault();
        if (ev.shiftKey) redo(); else undo();
      } else if ((ev.ctrlKey || ev.metaKey) && key === 'y') {
        ev.preventDefault(); redo();
      } else if ((ev.ctrlKey || ev.metaKey) && key === 'd') {
        ev.preventDefault(); duplicateSelected();
      } else if ((ev.ctrlKey || ev.metaKey) && key === 's') {
        ev.preventDefault(); saveToVfs();
      } else if ((ev.ctrlKey || ev.metaKey) && key === 'a') {
        ev.preventDefault();
        S.selected = {};
        S.model.components.forEach(function (c) { S.selected[c.id] = 1; });
        renderInspector();
        requestDraw();
      } else if (key === 'delete' || key === 'backspace') {
        ev.preventDefault(); deleteSelected();
      } else if (key === 'r') {
        rotateSelected();
      } else if (key === 'v') {
        setTool('select');
      } else if (key === 'w') {
        setTool('wire');
      } else if (key === 'p') {
        setTool('probe');
      } else if (key === 'h') {
        setTool('pan');
      } else if (key === 'f') {
        fitView();
      } else if (key === ' ') {
        S.spaceDown = true;
        ev.preventDefault();
      } else if (key.indexOf('arrow') === 0) {
        ev.preventDefault();
        var comps = selectedComps();
        if (!comps.length) return;
        pushUndo();
        var step = ev.shiftKey ? 5 : 1;
        comps.forEach(function (c) {
          if (key === 'arrowleft') c.x -= step;
          if (key === 'arrowright') c.x += step;
          if (key === 'arrowup') c.y -= step;
          if (key === 'arrowdown') c.y += step;
        });
        markDirty();
        requestDraw();
      }
    });
    root.addEventListener('keyup', function (ev) {
      if (ev.key === ' ') S.spaceDown = false;
    });

    function updateStatus() {
      var toolNames = {
        select: '選取', wire: S.wireStart ? '接線中（點目標接腳）' : '接線',
        place: '放置 ' + (catMap[S.placeType] ? catMap[S.placeType].name : ''),
        probe: '探棒', pan: '平移'
      };
      statusTool.textContent = '工具：' + (toolNames[S.tool] || S.tool);
      statusPos.textContent = '座標 (' + snapValue(S.mouseWorld.x) + ', ' +
        snapValue(S.mouseWorld.y) + ')　縮放 ' +
        Math.round(S.view.zoom * 100) + '%';
      var netInfo = buildNets(S.model, catMap);
      statusCounts.textContent = '元件 ' + S.model.components.length +
        '　接線 ' + S.model.wires.length + '　網 ' + netInfo.nets.length +
        (selectedComps().length ? '　已選 ' + selectedComps().length : '');
      if (S.live) {
        statusSolve.textContent = '⏵ 即時模擬 t=' + fmtT(S.liveTime);
      } else if (S.solved) {
        statusSolve.textContent = S.solved.ok
          ? '✓ ' + S.solved.source
          : '✗ 求解失敗';
      } else {
        statusSolve.textContent = '尚未求解';
      }
    }

    /* ---------- 檢查器（屬性分頁） ---------- */

    function renderInspector() {
      var panel = panels.inspector;
      panel.innerHTML = '';
      S.valueInput = null;
      var comps = selectedComps();
      if (S.selectedWire) {
        var wire = S.model.wires.filter(function (w) {
          return w.id === S.selectedWire;
        })[0];
        el('h3', null, '接線', panel);
        if (wire) {
          var compA = compById(S.model, wire.a.c);
          var compB = compById(S.model, wire.b.c);
          el('div', null,
            (compA ? compA.label : '?') + ' 接腳 ' + wire.a.p + ' ↔ ' +
            (compB ? compB.label : '?') + ' 接腳 ' + wire.b.p, panel);
          if (S.solved && S.solved.ok) {
            var netId = netOfPin(S.solved.netInfo, wire.a.c, wire.a.p);
            var net = netId && S.solved.netInfo.netById[netId];
            if (net) {
              el('div', null, '網 ' + net.name + ' = ' +
                fmtV(S.solved.voltages[netId]), panel);
            }
          }
          var wireRow = el('div', 'pro-circuit-row', null, panel);
          btn('加入探測點', wireRow, function () {
            toggleProbe({ c: wire.a.c, p: wire.a.p });
          });
          btn('刪除接線', wireRow, deleteSelected, null, 'pro-circuit-danger');
        }
        return;
      }
      if (!comps.length) {
        el('h3', null, '電路概覽', panel);
        var netInfo = buildNets(S.model, catMap);
        el('div', null, '名稱：' + S.model.name, panel);
        el('div', null, '元件 ' + S.model.components.length + ' 個、接線 ' +
          S.model.wires.length + ' 條、網 ' + netInfo.nets.length + ' 個', panel);
        var issues = ercCheck(S.model, catMap, netInfo);
        var errors = issues.filter(function (i) { return i.level === 'error'; });
        var warns = issues.filter(function (i) { return i.level === 'warn'; });
        el('div', null, 'ERC：' + errors.length + ' 個錯誤、' + warns.length +
          ' 個警告', panel);
        el('h3', null, '操作提示', panel);
        var tips = [
          '左側點元件 → 點畫布放置，R 旋轉、Esc 結束放置。',
          '接線工具：點接腳再點另一接腳（Shift 連續接線）。',
          '雙擊元件或在此編輯數值，支援 4.7k、100n、1meg 等 SI 寫法。',
          '點開關 / 邏輯輸入切換狀態；按鈕按住導通。',
          '▶ DC 求解後接線依電壓著色，滑鼠停留看節點電壓。',
          '波形分頁：探棒工具點接線加入探測，再執行暫態。',
          '快捷鍵：V/W/P/H 工具、Ctrl+Z/Y 復原重做、F 適應畫面。'
        ];
        tips.forEach(function (tip) {
          var row = el('div', 'pro-circuit-muted', '• ' + tip, panel);
          row.style.margin = '3px 0';
        });
        var quickRow = el('div', 'pro-circuit-row', null, panel);
        btn('▶ DC 求解', quickRow, function () { runDC(true); }, null,
          'pro-circuit-primary');
        btn('全選', quickRow, function () {
          S.selected = {};
          S.model.components.forEach(function (c) { S.selected[c.id] = 1; });
          renderInspector();
          requestDraw();
        });
        return;
      }
      if (comps.length > 1) {
        el('h3', null, '已選 ' + comps.length + ' 個元件', panel);
        el('div', 'pro-circuit-muted',
          comps.map(function (c) { return c.label; }).join('、'), panel);
        var multiRow = el('div', 'pro-circuit-row', null, panel);
        btn('⟳ 旋轉', multiRow, rotateSelected);
        btn('⧉ 複製', multiRow, duplicateSelected);
        btn('🗑 刪除', multiRow, deleteSelected, null, 'pro-circuit-danger');
        var alignRow = el('div', 'pro-circuit-row', null, panel);
        btn('靠左對齊', alignRow, function () { alignSelected('left'); });
        btn('靠上對齊', alignRow, function () { alignSelected('top'); });
        btn('水平置中', alignRow, function () { alignSelected('centerX'); });
        return;
      }
      var comp = comps[0];
      var def = catMap[comp.type];
      el('h3', null, comp.label + ' · ' + def.name, panel);
      el('div', 'pro-circuit-muted',
        '類型 ' + comp.type + '　位置 (' + comp.x + ', ' + comp.y +
        ')　旋轉 ' + (comp.rot * 90) + '°', panel);

      var labelRow = el('div', 'pro-circuit-row', null, panel);
      el('label', null, '標籤', labelRow);
      var labelInput = el('input', 'pro-circuit-input', null, labelRow);
      labelInput.value = comp.label;
      labelInput.addEventListener('change', function () {
        if (!labelInput.value.trim()) { labelInput.value = comp.label; return; }
        pushUndo();
        comp.label = labelInput.value.trim();
        markDirty();
        renderInspector();
        requestDraw();
      });

      if (def.unit || comp.type === 'bjt_npn' || comp.type === 'bjt_pnp' ||
          comp.type === 'mosfet_n' || comp.type === 'mosfet_p') {
        var valueRow = el('div', 'pro-circuit-row', null, panel);
        el('label', null,
          '數值' + (def.unit ? '（' + def.unit + '）' : '（β/k）'), valueRow);
        var valueInput = el('input', 'pro-circuit-input', null, valueRow);
        valueInput.value = formatSI(comp.value, '').replace('µ', 'u');
        valueInput.title = '支援 SI 後綴：4.7k、100n、1meg、2.2M';
        S.valueInput = valueInput;
        var applyValue = function () {
          var parsed = parseSI(valueInput.value);
          if (!isFinite(parsed)) {
            valueInput.style.borderColor = '#e03131';
            notify('數值格式錯誤', '無法解析「' + valueInput.value +
              '」，範例：4.7k、100n、0.01', '⚠️');
            return;
          }
          valueInput.style.borderColor = '';
          pushUndo();
          comp.value = parsed;
          markDirty();
          if (S.solved) runDC(false);
          renderInspector();
          requestDraw();
        };
        valueInput.addEventListener('change', applyValue);
        valueInput.addEventListener('keydown', function (ev) {
          if (ev.key === 'Enter') { applyValue(); valueInput.blur(); }
        });
        btn('套用', valueRow, applyValue);
        var quickRow2 = el('div', 'pro-circuit-row', null, panel);
        el('label', null, '快速值', quickRow2);
        quickValuesFor(comp).forEach(function (qv) {
          btn(formatSI(qv, def.unit), quickRow2, function () {
            pushUndo();
            comp.value = qv;
            markDirty();
            if (S.solved) runDC(false);
            renderInspector();
            requestDraw();
          });
        });
      }

      (PROP_DEFS[comp.type] || []).forEach(function (pd) {
        var row = el('div', 'pro-circuit-row', null, panel);
        el('label', null, pd.label + (pd.unit ? '（' + pd.unit + '）' : ''), row);
        var input = el('input', 'pro-circuit-input', null, row);
        var current = comp.props && comp.props[pd.key] != null
          ? comp.props[pd.key] : pd.def;
        input.value = pd.text ? String(current) : formatSI(current, '').replace('µ', 'u');
        input.addEventListener('change', function () {
          pushUndo();
          comp.props = comp.props || {};
          if (pd.text) {
            comp.props[pd.key] = input.value.trim() || pd.def;
          } else {
            var parsed = parseSI(input.value);
            if (!isFinite(parsed)) {
              notify('數值格式錯誤', '無法解析「' + input.value + '」', '⚠️');
              input.value = formatSI(current, '');
              return;
            }
            comp.props[pd.key] = parsed;
          }
          markDirty();
          if (S.solved) runDC(false);
          renderInspector();
          requestDraw();
        });
        if (pd.key === 'wiper') {
          var slider = el('input', null, null, panel);
          slider.type = 'range';
          slider.min = '0'; slider.max = '100';
          slider.value = String(current);
          slider.style.width = '100%';
          slider.addEventListener('input', function () {
            comp.props = comp.props || {};
            comp.props.wiper = parseFloat(slider.value);
            input.value = slider.value;
            if (S.solved) runDC(false);
            requestDraw();
          });
          slider.addEventListener('change', function () { markDirty(); });
        }
      });

      if (comp.type === 'switch' || comp.type === 'pushbutton' ||
          comp.type === 'logic_input') {
        var stateRow = el('div', 'pro-circuit-row', null, panel);
        el('label', null, '狀態', stateRow);
        var stateText = comp.type === 'logic_input'
          ? '邏輯值 ' + (comp.state && comp.state.level ? '1' : '0')
          : (comp.state && comp.state.closed ? '閉合' : '斷開');
        btn(stateText + '（點切換）', stateRow, function () {
          pushUndo();
          toggleCompState(comp);
        });
      }

      var actionRow = el('div', 'pro-circuit-row', null, panel);
      btn('⟳ 旋轉 90°', actionRow, rotateSelected);
      btn('⧉ 複製', actionRow, duplicateSelected);
      btn('🗑 刪除', actionRow, deleteSelected, null, 'pro-circuit-danger');

      var res = S.solved && S.solved.results[comp.id];
      if (res) {
        el('h3', null, '求解結果', panel);
        var table = el('table', 'pro-circuit-table', null, panel);
        var rows = [
          ['電壓', fmtV(res.voltage)],
          ['電流', fmtI(res.current)],
          ['功率（吸收）', fmtP(res.power)]
        ];
        if (res.extra) {
          if (res.extra.region) rows.push(['工作區', res.extra.region]);
          if (res.extra.vbe != null) rows.push(['Vbe', fmtV(res.extra.vbe)]);
          if (res.extra.ib != null) rows.push(['Ib', fmtI(res.extra.ib)]);
          if (res.extra.vgs != null) rows.push(['Vgs', fmtV(res.extra.vgs)]);
          if (res.extra.brightness != null) {
            rows.push(['亮度（相對）', Math.round(res.extra.brightness * 100) + '%']);
          }
          if (res.extra.level != null) rows.push(['邏輯值', String(res.extra.level)]);
          if (res.extra.saturated) rows.push(['狀態', '輸出飽和']);
        }
        rows.forEach(function (row) {
          var tr = el('tr', null, null, table);
          el('td', null, row[0], tr);
          el('td', null, row[1], tr);
        });
        el('h3', null, '接腳電壓', panel);
        var pinTable = el('table', 'pro-circuit-table', null, panel);
        def.pins.forEach(function (pin, i) {
          var netId = netOfPin(S.solved.netInfo, comp.id, i);
          var net = netId && S.solved.netInfo.netById[netId];
          var tr = el('tr', null, null, pinTable);
          el('td', null, pin.name, tr);
          el('td', null, net ? net.name : '—', tr);
          el('td', null, netId ? fmtV(S.solved.voltages[netId]) : '—', tr);
        });
      }
    }

    function quickValuesFor(comp) {
      switch (comp.type) {
        case 'resistor': case 'potentiometer':
          return [100, 220, 1000, 4700, 10000, 100000];
        case 'capacitor':
          return [100e-12, 10e-9, 1e-6, 10e-6, 100e-6, 1000e-6];
        case 'inductor':
          return [10e-6, 100e-6, 1e-3, 10e-3, 100e-3];
        case 'vdc': case 'battery':
          return [1.5, 3.3, 5, 9, 12, 24];
        case 'vac':
          return [1, 3.3, 5, 12];
        case 'idc':
          return [0.001, 0.01, 0.1, 1];
        case 'lamp': case 'buzzer': case 'motor':
          return [10, 24, 50, 100, 200];
        default:
          return [];
      }
    }

    function alignSelected(mode) {
      var comps = selectedComps();
      if (comps.length < 2) return;
      pushUndo();
      if (mode === 'left') {
        var minX = Math.min.apply(null, comps.map(function (c) { return c.x; }));
        comps.forEach(function (c) { c.x = minX; });
      } else if (mode === 'top') {
        var minY = Math.min.apply(null, comps.map(function (c) { return c.y; }));
        comps.forEach(function (c) { c.y = minY; });
      } else if (mode === 'centerX') {
        var avg = comps.reduce(function (s, c) { return s + c.x; }, 0) / comps.length;
        comps.forEach(function (c) { c.x = Math.round(avg); });
      }
      markDirty();
      requestDraw();
    }

    /* ---------- DC 求解與結果 ---------- */

    function runDC(switchToResults) {
      if (!S.model.components.length) {
        S.solved = null;
        renderResults();
        requestDraw();
        updateStatus();
        return null;
      }
      var solved;
      try {
        solved = solveDCUnified(S.model, catMap, {
          time: S.live ? S.liveTime : 0,
          state: S.liveState || undefined
        });
      } catch (e) {
        solved = {
          ok: false, error: '求解器例外：' + e.message,
          voltages: {}, results: {}, warnings: [],
          netInfo: buildNets(S.model, catMap), source: '—'
        };
      }
      S.solved = solved;
      renderResults();
      renderInspector();
      requestDraw();
      updateStatus();
      if (switchToResults) switchTab('results');
      return solved;
    }

    function renderResults() {
      var panel = panels.results;
      panel.innerHTML = '';
      el('h3', null, 'DC 工作點結果', panel);
      var runRow = el('div', 'pro-circuit-row', null, panel);
      btn('▶ 重新求解', runRow, function () { runDC(false); }, null,
        'pro-circuit-primary');
      btn('電流箭頭', runRow, function () {
        S.showCurrents = !S.showCurrents;
        currentBtn.classList.toggle('pro-circuit-on', S.showCurrents);
        requestDraw();
      });
      if (!S.solved) {
        el('div', 'pro-circuit-muted',
          '尚未求解。放置元件、接好線後按「DC 求解」。', panel);
        renderErcInto(panel);
        return;
      }
      if (!S.solved.ok) {
        var errBox = el('div', 'pro-circuit-warn pro-circuit-error',
          '求解失敗：' + (S.solved.error || '未知錯誤'), panel);
        void errBox;
        renderErcInto(panel);
        return;
      }
      el('div', 'pro-circuit-muted',
        '引擎：' + S.solved.source +
        (S.solved.converged === false ? '（未完全收斂）' : ''), panel);
      var summary = analysisSummary(S.model, catMap, S.solved);
      el('div', null,
        '節點電壓範圍 ' + fmtV(summary.minVoltage) + ' ~ ' +
        fmtV(summary.maxVoltage) + '；負載吸收 ' + fmtP(summary.totalAbsorbed) +
        '，電源供應 ' + fmtP(summary.totalDelivered), panel);
      if (summary.hottest) {
        el('div', 'pro-circuit-muted',
          '功率最大：' + summary.hottest.label + ' ' +
          fmtP(Math.abs(summary.hottest.power)), panel);
      }

      var warnings = (S.solved.warnings || []).slice();
      var erc = ercCheck(S.model, catMap, S.solved.netInfo);
      erc.forEach(function (issue) {
        if (issue.level !== 'info') {
          warnings.push((issue.level === 'error' ? '⛔ ' : '⚠ ') + issue.msg);
        }
      });
      if (warnings.length) {
        el('h3', null, '警告（' + warnings.length + '）', panel);
        warnings.slice(0, 14).forEach(function (msg) {
          el('div', 'pro-circuit-warn' +
            (msg.indexOf('⛔') === 0 ? ' pro-circuit-error' : ''), msg, panel);
        });
        if (warnings.length > 14) {
          el('div', 'pro-circuit-muted',
            '…另有 ' + (warnings.length - 14) + ' 則，見「分析」分頁 ERC。', panel);
        }
      }

      el('h3', null, '節點電壓', panel);
      var netTable = el('table', 'pro-circuit-table', null, panel);
      var netHead = el('tr', null, null, netTable);
      ['網', '電壓', '連接接腳'].forEach(function (h) {
        el('th', null, h, netHead);
      });
      var netsSorted = S.solved.netInfo.nets.slice().sort(function (a, b) {
        if (a.isGround) return -1;
        if (b.isGround) return 1;
        return Math.abs(S.solved.voltages[b.id]) -
          Math.abs(S.solved.voltages[a.id]);
      });
      netsSorted.forEach(function (net) {
        var tr = el('tr', null, null, netTable);
        var nameCell = el('td', null, net.name, tr);
        nameCell.style.color = voltageColor(
          S.solved.voltages[net.id], netVoltageRange());
        nameCell.style.fontWeight = '700';
        el('td', null, fmtV(S.solved.voltages[net.id]), tr);
        var pinText = net.pins.map(function (pr) {
          var comp = compById(S.model, pr.compId);
          var def = comp && catMap[comp.type];
          return (comp ? comp.label : '?') + '.' +
            (def ? def.pins[pr.pin].name : pr.pin);
        }).join('、');
        var pinsCell = el('td', null, pinText, tr);
        pinsCell.style.textAlign = 'left';
        pinsCell.style.whiteSpace = 'normal';
        pinsCell.style.fontSize = '11px';
      });

      el('h3', null, '元件電壓 / 電流 / 功率', panel);
      el('div', 'pro-circuit-muted', '點列選取元件；點欄位標題排序。', panel);
      var table = el('table', 'pro-circuit-table', null, panel);
      var head = el('tr', null, null, table);
      [['label', '元件'], ['voltage', 'V'], ['current', 'I'], ['power', 'P']]
        .forEach(function (spec) {
          var th = el('th', null,
            spec[1] + (S.resultSort === spec[0] ? ' ▼' : ''), head);
          th.style.cursor = 'pointer';
          th.addEventListener('click', function () {
            S.resultSort = spec[0];
            renderResults();
          });
        });
      var rows = S.model.components.map(function (comp) {
        return { comp: comp, res: S.solved.results[comp.id] };
      }).filter(function (row) { return row.res; });
      var sortKey = S.resultSort || 'label';
      rows.sort(function (a, b) {
        if (sortKey === 'label') {
          return a.comp.label.localeCompare(b.comp.label, 'zh-Hant');
        }
        return Math.abs(b.res[sortKey]) - Math.abs(a.res[sortKey]);
      });
      rows.forEach(function (row) {
        var tr = el('tr', 'pro-circuit-clickable', null, table);
        if (S.selected[row.comp.id]) tr.style.background = '#31405f';
        el('td', null, row.comp.label, tr);
        el('td', null, fmtV(row.res.voltage), tr);
        el('td', null, fmtI(row.res.current), tr);
        el('td', null, fmtP(row.res.power), tr);
        tr.addEventListener('click', function () {
          S.selected = {};
          S.selected[row.comp.id] = 1;
          S.selectedWire = null;
          renderResults();
          renderInspector();
          requestDraw();
        });
      });
    }

    function renderErcInto(panel) {
      var netInfo = buildNets(S.model, catMap);
      var issues = ercCheck(S.model, catMap, netInfo);
      if (!issues.length) {
        el('div', 'pro-circuit-warn pro-circuit-info',
          'ERC 檢查通過，沒有發現問題。', panel);
        return;
      }
      el('h3', null, 'ERC 檢查', panel);
      issues.slice(0, 16).forEach(function (issue) {
        var cls = 'pro-circuit-warn' +
          (issue.level === 'error' ? ' pro-circuit-error'
            : issue.level === 'info' ? ' pro-circuit-info' : '');
        var box = el('div', cls,
          (issue.level === 'error' ? '⛔ ' : issue.level === 'warn' ? '⚠ ' : 'ℹ ') +
          issue.msg, panel);
        if (issue.compId) {
          box.style.cursor = 'pointer';
          box.title = '點此選取相關元件';
          box.addEventListener('click', function () {
            S.selected = {};
            S.selected[issue.compId] = 1;
            renderInspector();
            requestDraw();
          });
        }
      });
    }

    /* ---------- 即時模式 ---------- */

    function toggleLive() {
      if (S.live) stopLive();
      else startLive();
    }
    function startLive() {
      if (!S.model.components.length) {
        notify('即時模式', '畫布是空的，先放置元件或載入預設。', '🔌');
        return;
      }
      S.live = true;
      S.liveTime = 0;
      S.liveState = createSimState(S.model);
      liveBtn.textContent = '⏸ 停止即時';
      liveBtn.classList.add('pro-circuit-on');
      var lastTick = Date.now();
      var stepCount = 0;
      S.liveTimer = setInterval(function () {
        if (S.destroyed) { stopLive(); return; }
        var now = Date.now();
        var realDt = Math.min(0.1, (now - lastTick) / 1000);
        lastTick = now;
        /* 依電路中最快的週期性來源決定步長 */
        var simDt = liveStepSize();
        var advance = realDt * S.liveSpeed;
        var steps = clamp(Math.round(advance / simDt), 1, 160);
        var solved = null;
        for (var i = 0; i < steps; i++) {
          S.liveTime += simDt;
          try {
            solved = solveModel(S.model, catMap, {
              time: S.liveTime, dt: simDt,
              state: S.liveState, advance: true
            });
          } catch (e) {
            solved = null;
            break;
          }
          if (!solved.ok) break;
        }
        stepCount += steps;
        if (solved && solved.ok) {
          S.solved = solved;
          /* 同步 555 / DFF 狀態回元件，讓符號顯示正確 */
          S.model.components.forEach(function (comp) {
            if (comp.type === 'timer555') {
              comp.state = comp.state || {};
              comp.state.out = S.liveState.timerOut[comp.id] ? 1 : 0;
            }
            if (comp.type === 'dff') {
              comp.state = comp.state || {};
              comp.state.q = S.liveState.dffQ[comp.id] ? 1 : 0;
            }
          });
          recordLiveProbes(solved);
        }
        if (stepCount % 6 === 0) {
          renderResults();
          renderInspector();
        }
        requestDraw();
        updateStatus();
      }, 50);
      notify('即時模式', '步進模擬中：555 / 邏輯 / 交流來源會動起來，LED 與燈泡依功率發光。', '⏵');
      updateStatus();
    }
    function stopLive() {
      S.live = false;
      if (S.liveTimer) clearInterval(S.liveTimer);
      S.liveTimer = null;
      liveBtn.textContent = '⏵ 即時';
      liveBtn.classList.remove('pro-circuit-on');
      updateStatus();
      requestDraw();
    }
    function liveStepSize() {
      var minPeriod = Infinity;
      S.model.components.forEach(function (comp) {
        if (comp.type === 'vac') {
          var f = num(comp.props && comp.props.freq, 1000);
          if (f > 0) minPeriod = Math.min(minPeriod, 1 / f);
        }
        if (comp.type === 'vsquare' || comp.type === 'clock') {
          if (comp.value > 0) minPeriod = Math.min(minPeriod, 1 / comp.value);
        }
      });
      /* RC 時間常數也納入考量，避免步長過大 */
      var hasCap = S.model.components.some(function (c) {
        return c.type === 'capacitor';
      });
      if (minPeriod === Infinity) {
        return hasCap ? 0.0005 : 0.005;
      }
      return clamp(minPeriod / 200, 1e-7, 0.01);
    }
    function recordLiveProbes(solved) {
      if (!S.probePins.length) return;
      var netInfo = solved.netInfo;
      if (!S.scope || !S.scope.live) {
        S.scope = { time: [], series: [], live: true, source: '即時模式' };
      }
      var names = S.probePins.map(function (pp) {
        var netId = netOfPin(netInfo, pp.c, pp.p);
        var net = netId && netInfo.netById[netId];
        return net ? net.name : pp.label;
      });
      if (S.scope.series.length !== names.length ||
          S.scope.series.some(function (s, i) { return s.name !== names[i]; })) {
        S.scope.series = names.map(function (name) {
          return { name: name, data: [] };
        });
        S.scope.time = [];
      }
      S.scope.time.push(S.liveTime);
      S.probePins.forEach(function (pp, i) {
        var netId = netOfPin(netInfo, pp.c, pp.p);
        S.scope.series[i].data.push(netId ? num(solved.voltages[netId], 0) : 0);
      });
      var MAX_POINTS = 1200;
      if (S.scope.time.length > MAX_POINTS) {
        var cut = S.scope.time.length - MAX_POINTS;
        S.scope.time.splice(0, cut);
        S.scope.series.forEach(function (s) { s.data.splice(0, cut); });
      }
      drawScope();
    }

    /* ---------- 探測點 ---------- */

    function toggleProbe(endpoint) {
      var idx = S.probePins.findIndex(function (pp) {
        return pp.c === endpoint.c && pp.p === endpoint.p;
      });
      if (idx >= 0) {
        S.probePins.splice(idx, 1);
      } else {
        var comp = compById(S.model, endpoint.c);
        var def = comp && catMap[comp.type];
        S.probePins.push({
          c: endpoint.c, p: endpoint.p,
          label: (comp ? comp.label : '?') + '.' +
            (def ? def.pins[endpoint.p].name : endpoint.p)
        });
      }
      renderProbeChips();
      requestDraw();
    }
    function renderProbeChips() {
      probeChips.innerHTML = '';
      if (!S.probePins.length) {
        el('span', 'pro-circuit-muted', '（尚無探測點）', probeChips);
        return;
      }
      var netInfo = buildNets(S.model, catMap);
      S.probePins.forEach(function (pp, i) {
        var chip = el('span', 'pro-circuit-chip', null, probeChips);
        var netId = netOfPin(netInfo, pp.c, pp.p);
        var net = netId && netInfo.netById[netId];
        el('span', null, pp.label + (net ? '（網 ' + net.name + '）' : ''), chip);
        var remove = el('button', null, '✕', chip);
        remove.type = 'button';
        remove.title = '移除探測點';
        remove.addEventListener('click', function () {
          S.probePins.splice(i, 1);
          renderProbeChips();
          requestDraw();
        });
      });
    }
    function addProbeComponentsAsProbes() {
      var added = 0;
      S.model.components.forEach(function (comp) {
        if (comp.type === 'probe' || comp.type === 'logic_output') {
          var exists = S.probePins.some(function (pp) {
            return pp.c === comp.id && pp.p === 0;
          });
          if (!exists) {
            S.probePins.push({ c: comp.id, p: 0, label: comp.label + '.in' });
            added += 1;
          }
        }
      });
      renderProbeChips();
      requestDraw();
      if (!added) {
        notify('探測點', '沒有新的探棒/邏輯輸出元件可加入；可用探棒工具點接線。', '📍');
      }
    }

    /* ---------- 暫態與示波器 ---------- */

    function runTransient() {
      if (!S.model.components.length) {
        notify('暫態模擬', '畫布是空的。', '🔌');
        return;
      }
      if (!S.probePins.length) addProbeComponentsAsProbes();
      if (!S.probePins.length) {
        notify('暫態模擬', '請先用探棒工具點一條接線加入探測點。', '📍');
        switchTab('scope');
        return;
      }
      var tStop = parseSI(tStopInput.value);
      var dt = parseSI(dtInput.value);
      if (!isFinite(tStop) || tStop <= 0) {
        notify('暫態模擬', 'tStop 格式錯誤，範例：20m、1、500u', '⚠️');
        return;
      }
      if (!isFinite(dt) || dt <= 0) {
        dt = tStop / 1000;
        dtInput.value = formatSI(dt, '').replace('µ', 'u');
      }
      var netInfo = buildNets(S.model, catMap);
      var probeNets = [];
      var seen = {};
      S.probePins.forEach(function (pp) {
        var netId = netOfPin(netInfo, pp.c, pp.p);
        if (netId && !seen[netId]) {
          seen[netId] = 1;
          probeNets.push(netId);
        }
      });
      var result;
      try {
        result = transientUnified(S.model, catMap, {
          tStop: tStop, dt: dt, probeNets: probeNets
        });
      } catch (e) {
        result = { ok: false, error: e.message };
      }
      if (!result.ok) {
        scopeInfo.textContent = '暫態模擬失敗：' + (result.error || '未知錯誤');
        switchTab('scope');
        return;
      }
      S.scope = result;
      S.scopeCursor = null;
      if (result.last) S.solved = result.last;
      scopeInfo.textContent = '引擎：' + result.source + '　步數 ' +
        result.steps + '　dt ' + fmtT(result.dt) +
        (result.adjusted ? '（dt 已自動放大以符合步數上限）' : '') +
        '　點波形可放游標讀值。';
      switchTab('scope');
      drawScope();
      renderMeasurements();
      requestDraw();
      updateStatus();
    }

    var SCOPE_COLORS = ['#ffd166', '#7dff9a', '#6ec3ff', '#ff7ab6',
      '#c39bff', '#ffb020', '#5eead4', '#fda4af'];

    function drawScope() {
      var ctx = scopeCanvas.getContext && scopeCanvas.getContext('2d');
      if (!ctx) return;
      var rect = scopeCanvas.getBoundingClientRect();
      var w = Math.max(80, rect.width || 290);
      var h = 210;
      var dpr = (typeof window !== 'undefined' && window.devicePixelRatio) || 1;
      if (scopeCanvas.width !== Math.round(w * dpr)) {
        scopeCanvas.width = Math.round(w * dpr);
        scopeCanvas.height = Math.round(h * dpr);
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.fillStyle = '#0a0f1a';
      ctx.fillRect(0, 0, w, h);
      var padL = 46, padR = 10, padT = 14, padB = 26;
      var plotW = w - padL - padR, plotH = h - padT - padB;
      if (!S.scope || !S.scope.time || S.scope.time.length < 2) {
        ctx.fillStyle = '#8fa5c9';
        ctx.font = '12px "Noto Sans TC",sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText('執行暫態後波形會顯示在這裡', w / 2, h / 2);
        return;
      }
      var time = S.scope.time;
      var tMin = time[0], tMax = time[time.length - 1];
      var vMin = Infinity, vMax = -Infinity;
      S.scope.series.forEach(function (s, i) {
        if (S.scopeHidden[i]) return;
        s.data.forEach(function (v) {
          vMin = Math.min(vMin, v);
          vMax = Math.max(vMax, v);
        });
      });
      if (!isFinite(vMin)) { vMin = -1; vMax = 1; }
      if (vMax - vMin < 1e-9) { vMax += 0.5; vMin -= 0.5; }
      var vPad = (vMax - vMin) * 0.12;
      vMin -= vPad; vMax += vPad;
      if (vMin < 0 && vMax > 0) { /* 保留零線 */ }
      function xOf(t) { return padL + (t - tMin) / Math.max(1e-15, tMax - tMin) * plotW; }
      function yOf(v) { return padT + (vMax - v) / (vMax - vMin) * plotH; }
      S.scopeGeom = { padL: padL, plotW: plotW, tMin: tMin, tMax: tMax };

      /* 格線與刻度 */
      ctx.font = '10px ui-monospace,monospace';
      var vStep = niceStep(vMax - vMin, 6);
      ctx.textAlign = 'right';
      for (var gv = Math.ceil(vMin / vStep) * vStep; gv <= vMax; gv += vStep) {
        var gy = yOf(gv);
        ctx.strokeStyle = Math.abs(gv) < vStep / 100
          ? 'rgba(230,235,245,0.45)' : 'rgba(120,150,200,0.18)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(padL, gy);
        ctx.lineTo(padL + plotW, gy);
        ctx.stroke();
        ctx.fillStyle = '#8fa5c9';
        ctx.fillText(formatSI(gv, ''), padL - 5, gy + 3);
      }
      var tStep = niceStep(tMax - tMin, 6);
      ctx.textAlign = 'center';
      for (var gt = Math.ceil(tMin / tStep) * tStep; gt <= tMax; gt += tStep) {
        var gx = xOf(gt);
        ctx.strokeStyle = 'rgba(120,150,200,0.18)';
        ctx.beginPath();
        ctx.moveTo(gx, padT);
        ctx.lineTo(gx, padT + plotH);
        ctx.stroke();
        ctx.fillStyle = '#8fa5c9';
        ctx.fillText(formatSI(gt, 's'), gx, padT + plotH + 15);
      }
      ctx.strokeStyle = '#3a4a6b';
      ctx.strokeRect(padL, padT, plotW, plotH);
      ctx.fillStyle = '#8fa5c9';
      ctx.textAlign = 'left';
      ctx.fillText('V', 6, padT + 4);

      /* 波形 */
      S.scope.series.forEach(function (s, si) {
        if (S.scopeHidden[si]) return;
        ctx.strokeStyle = SCOPE_COLORS[si % SCOPE_COLORS.length];
        ctx.lineWidth = 1.8;
        ctx.beginPath();
        var stride = Math.max(1, Math.floor(s.data.length / (plotW * 2)));
        for (var i = 0; i < s.data.length; i += stride) {
          var x = xOf(time[Math.min(i, time.length - 1)]);
          var y = yOf(s.data[i]);
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.stroke();
      });

      /* 圖例（點切換顯示） */
      ctx.font = '11px "Noto Sans TC",sans-serif';
      var legendX = padL + 6;
      S.scopeLegend = [];
      S.scope.series.forEach(function (s, si) {
        var label = s.name;
        var labelW = ctx.measureText(label).width + 22;
        ctx.globalAlpha = S.scopeHidden[si] ? 0.35 : 1;
        ctx.fillStyle = SCOPE_COLORS[si % SCOPE_COLORS.length];
        ctx.fillRect(legendX, padT + 5, 12, 3);
        ctx.fillStyle = '#e6ebf5';
        ctx.textAlign = 'left';
        ctx.fillText(label, legendX + 16, padT + 11);
        ctx.globalAlpha = 1;
        S.scopeLegend.push({ x: legendX, w: labelW, index: si });
        legendX += labelW + 8;
      });

      /* 游標 */
      if (S.scopeCursor != null) {
        var idx = clamp(S.scopeCursor, 0, time.length - 1);
        var cx = xOf(time[idx]);
        ctx.strokeStyle = 'rgba(255,255,255,0.65)';
        ctx.setLineDash([4, 3]);
        ctx.beginPath();
        ctx.moveTo(cx, padT);
        ctx.lineTo(cx, padT + plotH);
        ctx.stroke();
        ctx.setLineDash([]);
        var lines = ['t = ' + fmtT(time[idx])];
        S.scope.series.forEach(function (s, si) {
          if (S.scopeHidden[si]) return;
          lines.push(s.name + ' = ' + fmtV(s.data[idx]));
          ctx.fillStyle = SCOPE_COLORS[si % SCOPE_COLORS.length];
          ctx.beginPath();
          ctx.arc(cx, yOf(s.data[idx]), 3.4, 0, Math.PI * 2);
          ctx.fill();
        });
        ctx.font = '11px ui-monospace,monospace';
        var boxW = 0;
        lines.forEach(function (line) {
          boxW = Math.max(boxW, ctx.measureText(line).width);
        });
        boxW += 14;
        var boxH = lines.length * 15 + 8;
        var bx = cx + 10 + boxW > w ? cx - boxW - 10 : cx + 10;
        ctx.fillStyle = 'rgba(10,15,26,0.92)';
        ctx.fillRect(bx, padT + 16, boxW, boxH);
        ctx.strokeStyle = '#3a4a6b';
        ctx.strokeRect(bx, padT + 16, boxW, boxH);
        ctx.fillStyle = '#e6ebf5';
        ctx.textAlign = 'left';
        lines.forEach(function (line, li) {
          ctx.fillText(line, bx + 7, padT + 32 + li * 15);
        });
      }
    }

    scopeCanvas.addEventListener('click', function (ev) {
      if (!S.scope || !S.scopeGeom) return;
      var rect = scopeCanvas.getBoundingClientRect();
      var x = ev.clientX - rect.left;
      var y = ev.clientY - rect.top;
      if (y < 32 && S.scopeLegend) {
        for (var i = 0; i < S.scopeLegend.length; i++) {
          var item = S.scopeLegend[i];
          if (x >= item.x && x <= item.x + item.w) {
            S.scopeHidden[item.index] = !S.scopeHidden[item.index];
            drawScope();
            renderMeasurements();
            return;
          }
        }
      }
      var geom = S.scopeGeom;
      var frac = clamp((x - geom.padL) / geom.plotW, 0, 1);
      var targetT = geom.tMin + frac * (geom.tMax - geom.tMin);
      var best = 0, bestDiff = Infinity;
      S.scope.time.forEach(function (t, idx) {
        var diff = Math.abs(t - targetT);
        if (diff < bestDiff) { bestDiff = diff; best = idx; }
      });
      S.scopeCursor = best;
      drawScope();
    });
    scopeCanvas.addEventListener('mousemove', function (ev) {
      if (ev.buttons !== 1 || !S.scope || !S.scopeGeom) return;
      var rect = scopeCanvas.getBoundingClientRect();
      var x = ev.clientX - rect.left;
      var geom = S.scopeGeom;
      var frac = clamp((x - geom.padL) / geom.plotW, 0, 1);
      S.scopeCursor = Math.round(frac * (S.scope.time.length - 1));
      drawScope();
    });

    function renderMeasurements() {
      measureBox.innerHTML = '';
      if (!S.scope || !S.scope.series) return;
      el('h3', null, '波形量測', measureBox);
      var table = el('table', 'pro-circuit-table', null, measureBox);
      var head = el('tr', null, null, table);
      ['探測', 'Vpp', '平均', 'RMS', '頻率'].forEach(function (h) {
        el('th', null, h, head);
      });
      S.scope.series.forEach(function (s, si) {
        if (S.scopeHidden[si]) return;
        var m = measureSeries(S.scope.time, s.data);
        if (!m) return;
        var tr = el('tr', null, null, table);
        var nameCell = el('td', null, s.name, tr);
        nameCell.style.color = SCOPE_COLORS[si % SCOPE_COLORS.length];
        el('td', null, fmtV(m.peakToPeak), tr);
        el('td', null, fmtV(m.mean), tr);
        el('td', null, fmtV(m.rms), tr);
        el('td', null, m.freq ? fmtHz(m.freq) : '—', tr);
        var detail = el('tr', null, null, table);
        var detailCell = el('td', 'pro-circuit-muted',
          'min ' + fmtV(m.min) + '　max ' + fmtV(m.max) +
          (m.period ? '　週期 ' + fmtT(m.period) : '') +
          (m.duty != null && m.freq ? '　工作週期 ' + m.duty.toFixed(1) + '%' : ''),
          detail);
        detailCell.colSpan = 5;
        detailCell.style.textAlign = 'left';
      });
    }

    function downloadScopeCsv() {
      if (!S.scope || !S.scope.time) {
        notify('波形 CSV', '尚無波形資料，先執行暫態。', '📈');
        return;
      }
      var header = ['time_s'].concat(S.scope.series.map(function (s) {
        return s.name + '_V';
      })).join(',');
      var lines = [header];
      for (var i = 0; i < S.scope.time.length; i++) {
        var row = [S.scope.time[i]];
        S.scope.series.forEach(function (s) { row.push(s.data[i]); });
        lines.push(row.join(','));
      }
      downloadText(lines.join('\n'), 'waveform.csv', 'text/csv');
    }

    /* ---------- 真值表 UI ---------- */

    function renderTruthTable(result, title) {
      truthBox.innerHTML = '';
      lastTruth = result && result.ok ? result : null;
      if (!result || !result.ok) {
        el('div', 'pro-circuit-warn pro-circuit-error',
          (result && result.error) || '真值表產生失敗。', truthBox);
        return;
      }
      el('h3', null, title || '真值表', truthBox);
      if (result.source) {
        el('div', 'pro-circuit-muted', '來源：' + result.source, truthBox);
      }
      var table = el('table', 'pro-circuit-table', null, truthBox);
      var head = el('tr', null, null, table);
      result.vars.forEach(function (v) { el('th', null, v, head); });
      var outNames = result.outputNames || ['Y'];
      outNames.forEach(function (name) { el('th', null, name, head); });
      result.rows.forEach(function (row, ri) {
        var tr = el('tr', null, null, table);
        if (row.output) tr.style.background = 'rgba(20,83,45,0.45)';
        row.inputs.forEach(function (bit) {
          var td = el('td', null, String(bit), tr);
          td.style.textAlign = 'center';
        });
        var outs = row.outputs || [row.output];
        outs.forEach(function (bit) {
          var td = el('td', null, String(bit), tr);
          td.style.textAlign = 'center';
          td.style.fontWeight = '700';
          td.style.color = bit ? '#7dff9a' : '#ff9db1';
        });
        tr.title = '最小項 m' + ri;
      });
      el('div', null, '最小項 Σm(' + result.minterms.join(', ') + ')', truthBox);
      el('div', null, '積之和（未化簡）：Y = ' + result.sop, truthBox);
    }

    function renderTruthFromExpression() {
      var text = exprInput.value.trim();
      var viaCore = null;
      try { viaCore = truthTableViaCore(text); } catch (e) { viaCore = null; }
      var result = viaCore || truthTableExpression(text);
      renderTruthTable(result, '真值表：' + text);
    }
    function renderTruthFromSchematic() {
      var result = truthTableSchematic(S.model, catMap);
      renderTruthTable(result, '真值表（原理圖）');
      if (result.ok) runDC(false);
    }
    function copyTruthCsv() {
      if (!lastTruth) {
        notify('真值表', '先產生真值表再複製。', '🧮');
        return;
      }
      var outNames = lastTruth.outputNames || ['Y'];
      var lines = [lastTruth.vars.concat(outNames).join(',')];
      lastTruth.rows.forEach(function (row) {
        lines.push(row.inputs.concat(row.outputs || [row.output]).join(','));
      });
      copyText(lines.join('\n'), '真值表 CSV 已複製');
    }
    exprInput.addEventListener('keydown', function (ev) {
      if (ev.key === 'Enter') renderTruthFromExpression();
    });

    /* ---------- 分析 UI ---------- */

    function renderAnalysis(kind) {
      analysisBox.innerHTML = '';
      if (kind === 'erc') {
        el('h3', null, 'ERC 電路規則檢查', analysisBox);
        renderErcInto(analysisBox);
        return;
      }
      if (kind === 'netlist') {
        el('h3', null, 'SPICE 風格網表', analysisBox);
        var netlist = exportNetlist(S.model, catMap);
        el('pre', 'pro-circuit-pre', netlist, analysisBox);
        var row = el('div', 'pro-circuit-row', null, analysisBox);
        btn('複製網表', row, function () { copyText(netlist, '網表已複製'); });
        btn('⬇ 下載 .cir', row, function () {
          downloadText(netlist, (S.model.name || 'circuit') + '.cir', 'text/plain');
        });
        return;
      }
      if (kind === 'bom') {
        el('h3', null, '材料清單（BOM）', analysisBox);
        var bom = buildBom(S.model, catMap);
        if (!bom.length) {
          el('div', 'pro-circuit-muted', '尚無元件。', analysisBox);
          return;
        }
        var table = el('table', 'pro-circuit-table', null, analysisBox);
        var head = el('tr', null, null, table);
        ['元件', '數值', '數量', '標籤'].forEach(function (h) {
          el('th', null, h, head);
        });
        bom.forEach(function (item) {
          var tr = el('tr', null, null, table);
          el('td', null, item.name, tr);
          el('td', null, item.unit ? formatSI(item.value, item.unit) : '—', tr);
          el('td', null, String(item.count), tr);
          var labels = el('td', null, item.labels.join('、'), tr);
          labels.style.textAlign = 'left';
          labels.style.whiteSpace = 'normal';
        });
        var bomRow = el('div', 'pro-circuit-row', null, analysisBox);
        btn('⬇ BOM CSV', bomRow, function () {
          var lines = ['type,name,value,unit,count,labels'];
          bom.forEach(function (item) {
            lines.push([item.type, item.name, item.value, item.unit,
              item.count, '"' + item.labels.join(' ') + '"'].join(','));
          });
          downloadText(lines.join('\n'), 'bom.csv', 'text/csv');
        });
        return;
      }
      /* summary */
      el('h3', null, '分析摘要', analysisBox);
      if (!S.solved) runDC(false);
      var summary = analysisSummary(S.model, catMap, S.solved);
      var table2 = el('table', 'pro-circuit-table', null, analysisBox);
      [
        ['元件數', summary.componentCount],
        ['接線數', summary.wireCount],
        ['網（節點）數', summary.netCount],
        ['最高節點電壓', summary.maxVoltage == null ? '—' : fmtV(summary.maxVoltage)],
        ['最低節點電壓', summary.minVoltage == null ? '—' : fmtV(summary.minVoltage)],
        ['負載吸收功率', fmtP(summary.totalAbsorbed)],
        ['電源供應功率', fmtP(summary.totalDelivered)],
        ['功率最大元件', summary.hottest
          ? summary.hottest.label + '（' + fmtP(Math.abs(summary.hottest.power)) + '）'
          : '—']
      ].forEach(function (row) {
        var tr = el('tr', null, null, table2);
        el('td', null, row[0], tr);
        el('td', null, String(row[1]), tr);
      });
      if (summary.coreNotes && summary.coreNotes.length) {
        el('h3', null, '核心引擎分析', analysisBox);
        summary.coreNotes.forEach(function (note) {
          el('div', 'pro-circuit-muted', note, analysisBox);
        });
      }
      el('h3', null, '等效與估算（示意）', analysisBox);
      estimateNotes().forEach(function (note) {
        el('div', null, '• ' + note, analysisBox);
      });
      renderErcInto(analysisBox);
    }

    function estimateNotes() {
      var notes = [];
      var resistors = S.model.components.filter(function (c) {
        return c.type === 'resistor';
      });
      if (resistors.length >= 2) {
        var series = resistors.reduce(function (s, c) {
          return s + Math.abs(c.value);
        }, 0);
        var parallel = 1 / resistors.reduce(function (s, c) {
          return s + 1 / Math.max(1e-9, Math.abs(c.value));
        }, 0);
        notes.push('全部電阻串聯等效 ' + formatSI(series, 'Ω') +
          '；並聯等效 ' + formatSI(parallel, 'Ω') + '（僅供對照）。');
      }
      S.model.components.forEach(function (comp) {
        if (comp.type === 'capacitor' && resistors.length) {
          var tau = Math.abs(resistors[0].value * comp.value);
          notes.push(comp.label + ' 與 ' + resistors[0].label +
            ' 的時間常數 τ≈' + fmtT(tau) + '，截止頻率約 ' +
            fmtHz(1 / (2 * Math.PI * tau)) + '。');
        }
        if (comp.type === 'timer555') {
          notes.push(comp.label + ' 為簡化模型：輸出在觸發 < VCC/3 時為高、' +
            '門檻 > 2VCC/3 時為低，放電腳於低電位導通。');
        }
      });
      var inductors = S.model.components.filter(function (c) {
        return c.type === 'inductor';
      });
      var caps = S.model.components.filter(function (c) {
        return c.type === 'capacitor';
      });
      if (inductors.length && caps.length) {
        var f0 = 1 / (2 * Math.PI *
          Math.sqrt(Math.abs(inductors[0].value * caps[0].value)));
        notes.push('LC 諧振頻率約 ' + fmtHz(f0) + '。');
      }
      if (!notes.length) notes.push('加入電阻/電容/電感後這裡會顯示等效估算。');
      return notes;
    }

    /* ---------- 存讀 / 下載 / 匯入 ---------- */

    function downloadText(text, filename, mime) {
      try {
        var blob = new Blob([text], { type: mime || 'text/plain' });
        var url = URL.createObjectURL(blob);
        var a = document.createElement('a');
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(function () { URL.revokeObjectURL(url); }, 2000);
      } catch (e) {
        notify('下載失敗', e.message, '⚠️');
      }
    }
    function copyText(text, doneMsg) {
      function fallback() {
        var area = document.createElement('textarea');
        area.value = text;
        area.style.position = 'fixed';
        area.style.opacity = '0';
        document.body.appendChild(area);
        area.select();
        try { document.execCommand('copy'); } catch (e) { /* 忽略 */ }
        area.remove();
        notify('已複製', doneMsg || '內容已複製到剪貼簿', '📋');
      }
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(function () {
          notify('已複製', doneMsg || '內容已複製到剪貼簿', '📋');
        }, fallback);
      } else {
        fallback();
      }
    }
    function saveToVfs() {
      var path = pathInput.value.trim() || '/home/user/circuit.json';
      if (!KOS.fs || typeof KOS.fs.write !== 'function') {
        notify('VFS 不可用', '虛擬檔案系統尚未就緒，改用下載 JSON。', '⚠️');
        downloadJson();
        return;
      }
      try {
        var dir = path.slice(0, path.lastIndexOf('/')) || '/';
        if (KOS.fs.mkdir) {
          try { KOS.fs.mkdir(dir, true); } catch (e) { /* 已存在 */ }
        }
        KOS.fs.write(path, serializeModel(S.model));
        S.currentPath = path;
        S.dirty = false;
        notify('已儲存', '電路已存到 ' + path, '💾');
        updateStatus();
      } catch (e) {
        notify('儲存失敗', e.message, '⚠️');
      }
    }
    function loadFromVfs() {
      var path = pathInput.value.trim() || '/home/user/circuit.json';
      if (!KOS.fs || typeof KOS.fs.read !== 'function') {
        notify('VFS 不可用', '虛擬檔案系統尚未就緒。', '⚠️');
        return;
      }
      try {
        var text = KOS.fs.read(path);
        var model = deserializeModel(text, catMap);
        if (!model) {
          notify('讀取失敗', path + ' 不是有效的電路 JSON。', '⚠️');
          return;
        }
        pushUndo();
        S.currentPath = path;
        setModel(model);
        fitView();
        runDC(false);
        notify('已讀取', '從 ' + path + ' 載入「' + model.name + '」', '📂');
      } catch (e) {
        notify('讀取失敗', e.message, '⚠️');
      }
    }
    function downloadJson() {
      downloadText(serializeModel(S.model),
        (S.model.name || 'circuit').replace(/[\\/:*?"<>|]/g, '_') + '.json',
        'application/json');
    }
    function importJsonFile() {
      var file = fileInput.files && fileInput.files[0];
      if (!file) return;
      var reader = new FileReader();
      reader.onload = function () {
        var model = deserializeModel(String(reader.result || ''), catMap);
        if (!model) {
          notify('匯入失敗', '檔案不是有效的電路 JSON。', '⚠️');
          return;
        }
        pushUndo();
        setModel(model);
        fitView();
        runDC(false);
        notify('已匯入', '載入「' + model.name + '」', '⬆');
      };
      reader.onerror = function () {
        notify('匯入失敗', '無法讀取檔案。', '⚠️');
      };
      reader.readAsText(file);
      fileInput.value = '';
    }

    /* ---------- 初始化 ---------- */

    fillPresetSelect();
    renderPalette();
    renderProbeChips();
    switchTab('inspector');
    setTool('select');
    updateUndoBtns();

    var initialModel = null;
    if (args.model || args.data) {
      initialModel = deserializeModel(args.model || args.data, catMap);
    } else if (args.preset) {
      var preset = BUILTIN_PRESETS.filter(function (p) {
        return p.id === args.preset;
      })[0];
      if (preset) initialModel = buildBuiltinPreset(preset, catMap);
    } else if (args.path && KOS.fs && KOS.fs.read) {
      try {
        initialModel = deserializeModel(KOS.fs.read(args.path), catMap);
        if (initialModel) {
          S.currentPath = args.path;
          pathInput.value = args.path;
        }
      } catch (e) { initialModel = null; }
    }
    if (!initialModel && args.restore !== false) {
      var saved = sGet('pro-circuit:autosave', null);
      if (saved) {
        var restored = deserializeModel(saved, catMap);
        if (restored && restored.components.length) initialModel = restored;
      }
    }
    if (initialModel) {
      S.model = initialModel;
      nameInput.value = initialModel.name;
    }
    renderInspector();
    renderResults();
    updateStatus();

    resizeCanvas();
    fitView();
    if (S.model.components.length) runDC(false);

    var resizeObserver = null;
    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(function () {
        resizeCanvas();
        if (panels.scope.style.display !== 'none') drawScope();
      });
      resizeObserver.observe(canvasWrap);
    }
    function onWindowResize() { resizeCanvas(); }
    if (typeof window !== 'undefined' && window.addEventListener) {
      window.addEventListener('resize', onWindowResize);
    }
    if (win && typeof win.onClose === 'function') {
      win.onClose(function () {
        S.destroyed = true;
        stopLive();
        if (resizeObserver) resizeObserver.disconnect();
        if (typeof window !== 'undefined' && window.removeEventListener) {
          window.removeEventListener('resize', onWindowResize);
        }
        autosave();
      });
    }
    if (win && typeof win.setTitle === 'function') {
      try { win.setTitle('電路模擬 — ' + S.model.name); } catch (e) { /* 忽略 */ }
    }
    void footer;
    void importBtn;

    /* 供測試 / 其他模組操作的控制器 */
    var controller = {
      state: S,
      getModel: function () { return S.model; },
      setModel: function (model) { pushUndo(); setModel(model); },
      loadPreset: function (id) {
        presetSelect.value = 'builtin:' + id;
        loadSelectedPreset();
        return S.model;
      },
      addComponentAt: addComponentAt,
      connectPins: connectPins,
      runDC: function () { return runDC(false); },
      runTransient: runTransient,
      getSolved: function () { return S.solved; },
      getScope: function () { return S.scope; },
      addProbe: toggleProbe,
      undo: undo,
      redo: redo,
      fitView: fitView,
      draw: draw,
      destroy: function () {
        S.destroyed = true;
        stopLive();
        if (resizeObserver) resizeObserver.disconnect();
      }
    };
    root._proCircuit = controller;
    return controller;
  }

  /* ================================================================== */
  /* 對外 API 與 app 註冊                                                */
  /* ================================================================== */

  KOS.pro.circuitUI = {
    open: openCircuitApp,
    parseSI: parseSI,
    formatSI: formatSI,
    voltageColor: voltageColor,
    buildCatalog: buildCatalog,
    canonicalType: canonicalType,
    emptyModel: emptyModel,
    buildNets: buildNets,
    ercCheck: ercCheck,
    solveModel: solveModel,
    solveDC: solveDCUnified,
    simulateTransient: transientUnified,
    createSimState: createSimState,
    truthTableExpression: truthTableExpression,
    truthTableSchematic: truthTableSchematic,
    parseExpression: parseExpression,
    exportNetlist: exportNetlist,
    buildBom: buildBom,
    analysisSummary: analysisSummary,
    serializeModel: serializeModel,
    deserializeModel: deserializeModel,
    builtinPresets: BUILTIN_PRESETS,
    buildBuiltinPreset: buildBuiltinPreset,
    corePresetList: corePresetList,
    loadCorePreset: loadCorePreset,
    coreSpecFor: coreSpecFor,
    buildCoreCircuit: buildCoreCircuit,
    measureSeries: measureSeries,
    gateEval: gateEval
  };

  if (typeof document !== 'undefined' && KOS.registerApp) {
    KOS.registerApp({
      id: 'pro-circuit',
      name: '電路模擬',
      icon: '🔌',
      category: '專業工具',
      width: 1100,
      height: 720,
      open: function (args, win) {
        return openCircuitApp(args, win);
      }
    });
  }
})();
