var KOS = globalThis.KOS || (globalThis.KOS = {});
/* WhiskyBoss 文明 UI (site #1002, civ module) — full 4X game interface:
   setup screen, hex map canvas + minimap, unit/city panels, tech & civics
   trees, government/policies, diplomacy & deals, city-states, religion,
   great people, wonders/eras, victory, demographics graphs, advisor,
   civilopedia-lite, dialogs, save/load/export/import, scenario editor-lite,
   keyboard shortcuts, settings, observer/autoplay.
   Consumes KOS.civ core APIs at call time (every call guarded); when a core
   API or data table is absent a local fallback keeps the UI playable.
   All per-window state lives in the open() closure. Headless-safe: no DOM
   access at load time; app registration guarded behind document check. */
(function () {
'use strict';
var civ = KOS.civ || (KOS.civ = {});

/* ============================== utilities ============================== */

function isFn(f) { return typeof f === 'function'; }
function isArr(a) { return Array.isArray(a); }
function isObj(o) { return !!o && typeof o === 'object' && !Array.isArray(o); }
function clamp(v, lo, hi) { v = +v; if (!isFinite(v)) v = lo; return v < lo ? lo : (v > hi ? hi : v); }
function num(v, d) { v = +v; return isFinite(v) ? v : (d || 0); }
function int(v, d) { return Math.round(num(v, d)); }
function round1(v) { return Math.round(num(v) * 10) / 10; }
function fmt(v) {
  v = num(v);
  if (Math.abs(v) >= 10000) return (Math.round(v / 100) / 10).toLocaleString('zh-TW') + 'k';
  if (Math.abs(v) % 1 !== 0) return String(round1(v));
  return v.toLocaleString('zh-TW');
}
function fmtSigned(v) { v = round1(v); return (v > 0 ? '+' : '') + fmt(v); }
function pct(part, whole) {
  if (!whole) return 0;
  return clamp(Math.round(100 * num(part) / num(whole)), 0, 100);
}
function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
function str(v, d) { return v == null || v === '' ? (d || '') : String(v); }
function lower(s) { return String(s == null ? '' : s).toLowerCase(); }
function includesCI(hay, needle) { return lower(hay).indexOf(lower(needle)) >= 0; }
function uid(prefix) {
  return (prefix || 'id') + '-' + Date.now().toString(36) + '-' +
    Math.floor(Math.random() * 1e9).toString(36);
}
function deepClone(o) {
  try { return JSON.parse(JSON.stringify(o)); } catch (e) { return o; }
}
function safeJsonParse(text) {
  try { return { ok: true, value: JSON.parse(text) }; }
  catch (e) { return { ok: false, error: String(e && e.message || e) }; }
}
function nowStamp() {
  var d = new Date();
  function p(n) { return (n < 10 ? '0' : '') + n; }
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) +
    ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
}
function seedFromString(s) {
  var h = 2166136261;
  s = String(s || '');
  for (var i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}
function makeRng(seed) {
  var a = (typeof seed === 'number' ? seed >>> 0 : seedFromString(seed)) || 123456789;
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    var t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function pick(rng, arr) { return arr[Math.floor(rng() * arr.length)]; }
function shuffle(rng, arr) {
  var a = arr.slice();
  for (var i = a.length - 1; i > 0; i--) {
    var j = Math.floor(rng() * (i + 1));
    var t = a[i]; a[i] = a[j]; a[j] = t;
  }
  return a;
}
function debounce(fn, ms) {
  var timer = null;
  return function () {
    var args = arguments, self = this;
    if (timer) clearTimeout(timer);
    timer = setTimeout(function () { timer = null; fn.apply(self, args); }, ms || 120);
  };
}
function callApi(name, fallback) {
  var args = Array.prototype.slice.call(arguments, 2);
  if (isFn(civ[name])) {
    try {
      var r = civ[name].apply(civ, args);
      return r === undefined ? fallback : r;
    } catch (e) {
      if (typeof console !== 'undefined' && console.warn) {
        console.warn('[civ-ui] civ.' + name + ' failed:', e);
      }
      return fallback;
    }
  }
  return fallback;
}
function hasApi(name) { return isFn(civ[name]); }
function notify(title, body) {
  if (isFn(KOS.notify)) {
    try { KOS.notify(title, body); } catch (e) { /* ignore */ }
  }
}
function storageGet(key) {
  try {
    if (KOS.storage && isFn(KOS.storage.get)) return KOS.storage.get(key);
  } catch (e) { /* ignore */ }
  try {
    if (typeof localStorage !== 'undefined') {
      var raw = localStorage.getItem('kos:' + key);
      if (raw != null) return safeJsonParse(raw).value;
    }
  } catch (e2) { /* ignore */ }
  return null;
}
function storageSet(key, value) {
  try {
    if (KOS.storage && isFn(KOS.storage.set)) { KOS.storage.set(key, value); return true; }
  } catch (e) { /* ignore */ }
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem('kos:' + key, JSON.stringify(value));
      return true;
    }
  } catch (e2) { /* ignore */ }
  return false;
}
function storageRemove(key) {
  try {
    if (KOS.storage && isFn(KOS.storage.remove)) { KOS.storage.remove(key); return; }
    if (KOS.storage && isFn(KOS.storage.del)) { KOS.storage.del(key); return; }
    if (KOS.storage && isFn(KOS.storage.set)) { KOS.storage.set(key, null); return; }
  } catch (e) { /* ignore */ }
  try {
    if (typeof localStorage !== 'undefined') localStorage.removeItem('kos:' + key);
  } catch (e2) { /* ignore */ }
}
function fsRead(path) {
  try {
    if (KOS.fs && isFn(KOS.fs.readFile)) return KOS.fs.readFile(path);
    if (KOS.fs && isFn(KOS.fs.read)) return KOS.fs.read(path);
  } catch (e) { /* ignore */ }
  return null;
}
function fsWrite(path, content) {
  try {
    if (KOS.fs && isFn(KOS.fs.writeFile)) { KOS.fs.writeFile(path, content); return true; }
    if (KOS.fs && isFn(KOS.fs.write)) { KOS.fs.write(path, content); return true; }
  } catch (e) { /* ignore */ }
  return false;
}
function fsExists(path) {
  try {
    if (KOS.fs && isFn(KOS.fs.exists)) return !!KOS.fs.exists(path);
    return fsRead(path) != null;
  } catch (e) { return false; }
}
function fsRemove(path) {
  try {
    if (KOS.fs && isFn(KOS.fs.unlink)) { KOS.fs.unlink(path); return true; }
    if (KOS.fs && isFn(KOS.fs.remove)) { KOS.fs.remove(path); return true; }
    if (KOS.fs && isFn(KOS.fs.delete)) { KOS.fs.delete(path); return true; }
  } catch (e) { /* ignore */ }
  return false;
}

/* ============================== DOM helpers ============================== */

function el(tag, cls, text) {
  var node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text != null) node.textContent = String(text);
  return node;
}
function add(parent) {
  for (var i = 1; i < arguments.length; i++) {
    var child = arguments[i];
    if (child == null || child === false) continue;
    if (isArr(child)) {
      for (var j = 0; j < child.length; j++) {
        if (child[j] != null && child[j] !== false) parent.appendChild(child[j]);
      }
    } else if (typeof child === 'string') {
      parent.appendChild(document.createTextNode(child));
    } else {
      parent.appendChild(child);
    }
  }
  return parent;
}
function clear(node) { while (node && node.firstChild) node.removeChild(node.firstChild); return node; }
function on(node, event, fn, opts) {
  node.addEventListener(event, fn, opts || false);
  return node;
}
function btn(label, cls, fn, title) {
  var b = el('button', 'kciv-btn' + (cls ? ' ' + cls : ''), label);
  b.type = 'button';
  if (title) b.title = title;
  if (fn) on(b, 'click', function (ev) { ev.stopPropagation(); fn(ev); });
  return b;
}
function iconBtn(icon, label, cls, fn, title) {
  var b = btn('', cls, fn, title || label);
  add(b, el('span', 'kciv-btn-icon', icon), el('span', 'kciv-btn-label', label));
  return b;
}
function chip(text, cls, title) {
  var c = el('span', 'kciv-chip' + (cls ? ' ' + cls : ''), text);
  if (title) c.title = title;
  return c;
}
function badge(text, cls) { return el('span', 'kciv-badge' + (cls ? ' ' + cls : ''), text); }
function sectionTitle(text, right) {
  var row = el('div', 'kciv-sec-title');
  add(row, el('h4', null, text));
  if (right) add(row, right);
  return row;
}
function note(text) { return el('p', 'kciv-note', text); }
function emptyBox(text) { return el('div', 'kciv-empty', text); }
function kvRow(label, value, cls) {
  var row = el('div', 'kciv-kv' + (cls ? ' ' + cls : ''));
  add(row, el('span', 'kciv-kv-k', label), el('span', 'kciv-kv-v', value));
  return row;
}
function barEl(percent, cls, label) {
  var wrap = el('div', 'kciv-bar-wrap');
  var bar = el('div', 'kciv-bar' + (cls ? ' ' + cls : ''));
  var fill = el('i');
  fill.style.width = clamp(percent, 0, 100) + '%';
  add(bar, fill);
  add(wrap, bar);
  if (label != null) add(wrap, el('span', 'kciv-bar-label', label));
  return wrap;
}
function labeledBar(label, percent, valueText, cls) {
  var row = el('div', 'kciv-labeled-bar');
  add(row, el('span', 'kciv-lb-label', label));
  add(row, barEl(percent, cls));
  add(row, el('b', 'kciv-lb-value', valueText));
  return row;
}
function textInput(value, placeholder, cls) {
  var input = el('input', 'kciv-input' + (cls ? ' ' + cls : ''));
  input.type = 'text';
  input.value = value == null ? '' : String(value);
  if (placeholder) input.placeholder = placeholder;
  return input;
}
function numberInput(value, min, max, step) {
  var input = el('input', 'kciv-input kciv-input-num');
  input.type = 'number';
  input.value = value == null ? '' : String(value);
  if (min != null) input.min = String(min);
  if (max != null) input.max = String(max);
  input.step = String(step || 1);
  return input;
}
function selectEl(options, value, onChange) {
  var sel = el('select', 'kciv-select');
  options.forEach(function (opt) {
    var o = el('option', null, opt.label);
    o.value = String(opt.value);
    if (String(opt.value) === String(value)) o.selected = true;
    if (opt.disabled) o.disabled = true;
    sel.appendChild(o);
  });
  if (onChange) on(sel, 'change', function () { onChange(sel.value, sel); });
  return sel;
}
function fieldRow(label, control, hint) {
  var row = el('label', 'kciv-field');
  add(row, el('span', 'kciv-field-label', label), control);
  if (hint) add(row, el('span', 'kciv-field-hint', hint));
  return row;
}
function toggleEl(checked, label, onChange) {
  var wrap = el('label', 'kciv-toggle');
  var box = el('input');
  box.type = 'checkbox';
  box.checked = !!checked;
  on(box, 'change', function () { if (onChange) onChange(box.checked); });
  add(wrap, box, el('span', null, label));
  wrap._box = box;
  return wrap;
}
function rangeEl(value, min, max, step, onInput) {
  var input = el('input', 'kciv-range');
  input.type = 'range';
  input.min = String(min); input.max = String(max);
  input.step = String(step || 1); input.value = String(value);
  if (onInput) on(input, 'input', function () { onInput(num(input.value)); });
  return input;
}
function tableEl(headers, rows, cls) {
  var table = el('table', 'kciv-table' + (cls ? ' ' + cls : ''));
  if (headers && headers.length) {
    var thead = el('thead');
    var tr = el('tr');
    headers.forEach(function (h) { add(tr, el('th', null, h)); });
    add(thead, tr);
    add(table, thead);
  }
  var tbody = el('tbody');
  rows.forEach(function (row) {
    var tr2 = el('tr', row && row._cls ? row._cls : null);
    var cells = isArr(row) ? row : row.cells;
    cells.forEach(function (cell) {
      var td = el('td');
      if (cell == null) td.textContent = '—';
      else if (typeof cell === 'object' && cell.nodeType) td.appendChild(cell);
      else td.textContent = String(cell);
      add(tr2, td);
    });
    if (row && row._click) {
      tr2.className += ' kciv-row-click';
      on(tr2, 'click', row._click);
    }
    add(tbody, tr2);
  });
  add(table, tbody);
  return table;
}
function tabBar(tabs, activeId, onPick) {
  var bar = el('div', 'kciv-tabs');
  tabs.forEach(function (tab) {
    var b = btn((tab.icon ? tab.icon + ' ' : '') + tab.label,
      'kciv-tab' + (tab.id === activeId ? ' kciv-on' : ''),
      function () { onPick(tab.id); }, tab.title);
    if (tab.badge != null && tab.badge !== '' && tab.badge !== 0) {
      add(b, badge(String(tab.badge), 'kciv-badge-count'));
    }
    add(bar, b);
  });
  return bar;
}
function cardEl(cls) { return el('div', 'kciv-card' + (cls ? ' ' + cls : '')); }
function gridEl(cls) { return el('div', 'kciv-grid' + (cls ? ' ' + cls : '')); }
function rowEl(cls) { return el('div', 'kciv-row' + (cls ? ' ' + cls : '')); }
function colEl(cls) { return el('div', 'kciv-col' + (cls ? ' ' + cls : '')); }
function spacer() { return el('span', 'kciv-spacer'); }
function divider() { return el('hr', 'kciv-divider'); }
function statBox(icon, label, value, sub, cls) {
  var box = el('div', 'kciv-stat' + (cls ? ' ' + cls : ''));
  add(box, el('span', 'kciv-stat-icon', icon));
  var main = colEl('kciv-stat-main');
  add(main, el('b', 'kciv-stat-value', value), el('span', 'kciv-stat-label', label));
  add(box, main);
  if (sub != null && sub !== '') add(box, el('span', 'kciv-stat-sub', sub));
  return box;
}
function yieldChip(kind, value, perTurn) {
  var meta = YIELD_META[kind] || { icon: '•', label: kind, cls: '' };
  var text = meta.icon + ' ' + fmt(value);
  if (perTurn != null) text += ' (' + fmtSigned(perTurn) + ')';
  return chip(text, 'kciv-yield ' + meta.cls, meta.label);
}
function progressText(current, target, unit) {
  return fmt(current) + ' / ' + fmt(target) + (unit ? ' ' + unit : '');
}
function turnsLeft(remaining, perTurn) {
  remaining = num(remaining); perTurn = num(perTurn);
  if (remaining <= 0) return 0;
  if (perTurn <= 0) return Infinity;
  return Math.ceil(remaining / perTurn);
}
function turnsText(remaining, perTurn) {
  var t = turnsLeft(remaining, perTurn);
  if (t === 0) return '即將完成';
  if (!isFinite(t)) return '— 回合';
  return t + ' 回合';
}

/* ============================== labels & meta ============================== */

var YIELD_META = {
  food: { icon: '🌾', label: '食物', cls: 'kciv-y-food', color: '#8fce62' },
  production: { icon: '⚙️', label: '生產力', cls: 'kciv-y-prod', color: '#e0a458' },
  gold: { icon: '🪙', label: '金幣', cls: 'kciv-y-gold', color: '#f5c542' },
  science: { icon: '🔬', label: '科技', cls: 'kciv-y-sci', color: '#5aa9e6' },
  culture: { icon: '🎭', label: '文化', cls: 'kciv-y-cul', color: '#c678dd' },
  faith: { icon: '🕊️', label: '信仰', cls: 'kciv-y-faith', color: '#e8e3d5' },
  housing: { icon: '🏠', label: '住房', cls: 'kciv-y-house', color: '#9db4c8' },
  amenities: { icon: '🎪', label: '宜居度', cls: 'kciv-y-amen', color: '#e68ab0' },
  tourism: { icon: '🧳', label: '觀光', cls: 'kciv-y-tour', color: '#62c8b4' },
  power: { icon: '⚡', label: '電力', cls: 'kciv-y-power', color: '#f0e05a' }
};
var YIELD_ORDER = ['food', 'production', 'gold', 'science', 'culture', 'faith'];
var TERRAIN_META = {
  ocean: { label: '海洋', icon: '🌊', color: '#1d4e79' },
  coast: { label: '沿海', icon: '🏖️', color: '#2e7fb8' },
  lake: { label: '湖泊', icon: '💧', color: '#3a8fb7' },
  grassland: { label: '草原', icon: '🌿', color: '#5d9c4e' },
  plains: { label: '平原', icon: '🌾', color: '#b8a95c' },
  desert: { label: '沙漠', icon: '🏜️', color: '#d9b96a' },
  tundra: { label: '苔原', icon: '🍂', color: '#8a9077' },
  snow: { label: '雪地', icon: '❄️', color: '#dfe6ea' },
  hills: { label: '丘陵', icon: '⛰️', color: '#8a7a5c' },
  mountain: { label: '山脈', icon: '🏔️', color: '#6b6f78' }
};
var FEATURE_META = {
  forest: { label: '森林', icon: '🌲' },
  jungle: { label: '雨林', icon: '🌴' },
  marsh: { label: '沼澤', icon: '🌿' },
  floodplains: { label: '氾濫平原', icon: '🌊' },
  oasis: { label: '綠洲', icon: '🌴' },
  reef: { label: '珊瑚礁', icon: '🪸' },
  ice: { label: '冰層', icon: '🧊' },
  volcanic: { label: '火山土', icon: '🌋' },
  geothermal: { label: '地熱裂縫', icon: '♨️' }
};
var RESOURCE_META = {
  wheat: { label: '小麥', icon: '🌾', kind: 'bonus' },
  rice: { label: '稻米', icon: '🍚', kind: 'bonus' },
  cattle: { label: '牛', icon: '🐄', kind: 'bonus' },
  sheep: { label: '羊', icon: '🐑', kind: 'bonus' },
  deer: { label: '鹿', icon: '🦌', kind: 'bonus' },
  fish: { label: '魚', icon: '🐟', kind: 'bonus' },
  crab: { label: '螃蟹', icon: '🦀', kind: 'bonus' },
  stone: { label: '石材', icon: '🪨', kind: 'bonus' },
  copper: { label: '銅', icon: '🟠', kind: 'bonus' },
  banana: { label: '香蕉', icon: '🍌', kind: 'bonus' },
  horses: { label: '馬', icon: '🐎', kind: 'strategic' },
  iron: { label: '鐵', icon: '⛓️', kind: 'strategic' },
  niter: { label: '硝石', icon: '🧪', kind: 'strategic' },
  coal: { label: '煤炭', icon: '⚫', kind: 'strategic' },
  oil: { label: '石油', icon: '🛢️', kind: 'strategic' },
  aluminum: { label: '鋁', icon: '🥫', kind: 'strategic' },
  uranium: { label: '鈾', icon: '☢️', kind: 'strategic' },
  silk: { label: '絲綢', icon: '🧵', kind: 'luxury' },
  spices: { label: '香料', icon: '🌶️', kind: 'luxury' },
  tea: { label: '茶葉', icon: '🍵', kind: 'luxury' },
  wine: { label: '葡萄酒', icon: '🍷', kind: 'luxury' },
  diamonds: { label: '鑽石', icon: '💎', kind: 'luxury' },
  gold_ore: { label: '金礦', icon: '🥇', kind: 'luxury' },
  silver: { label: '銀', icon: '🥈', kind: 'luxury' },
  ivory: { label: '象牙', icon: '🐘', kind: 'luxury' },
  furs: { label: '毛皮', icon: '🦊', kind: 'luxury' },
  sugar: { label: '糖', icon: '🍬', kind: 'luxury' },
  cotton: { label: '棉花', icon: '☁️', kind: 'luxury' },
  dyes: { label: '染料', icon: '🎨', kind: 'luxury' },
  incense: { label: '薰香', icon: '🪔', kind: 'luxury' },
  jade: { label: '玉石', icon: '🟢', kind: 'luxury' },
  pearls: { label: '珍珠', icon: '🦪', kind: 'luxury' },
  coffee: { label: '咖啡', icon: '☕', kind: 'luxury' },
  tobacco: { label: '菸草', icon: '🍂', kind: 'luxury' }
};
var IMPROVEMENT_META = {
  farm: { label: '農場', icon: '🚜' },
  mine: { label: '礦場', icon: '⛏️' },
  quarry: { label: '採石場', icon: '🪨' },
  pasture: { label: '牧場', icon: '🐄' },
  camp: { label: '營地', icon: '🏕️' },
  plantation: { label: '種植園', icon: '🌱' },
  fishing_boats: { label: '漁船', icon: '🎣' },
  lumber_mill: { label: '伐木場', icon: '🪵' },
  fort: { label: '堡壘', icon: '🏯' },
  airstrip: { label: '機場跑道', icon: '🛫' },
  seaside_resort: { label: '海濱度假村', icon: '🏖️' },
  ski_resort: { label: '滑雪度假村', icon: '🎿' },
  road: { label: '道路', icon: '🛣️' }
};
var UNIT_CLASS_LABEL = {
  melee: '近戰', ranged: '遠程', cavalry: '騎兵', siege: '攻城',
  naval: '海軍', air: '空軍', recon: '偵察', civilian: '平民',
  religious: '宗教', support: '支援', great_person: '偉人', settler: '拓荒'
};
var ATTITUDE_META = {
  allied: { label: '同盟', icon: '🤝', cls: 'kciv-att-ally' },
  friendly: { label: '友好', icon: '😊', cls: 'kciv-att-friend' },
  neutral: { label: '中立', icon: '😐', cls: 'kciv-att-neutral' },
  unfriendly: { label: '不友好', icon: '😠', cls: 'kciv-att-unfriend' },
  hostile: { label: '敵對', icon: '⚔️', cls: 'kciv-att-hostile' },
  war: { label: '戰爭', icon: '🔥', cls: 'kciv-att-war' }
};
var VICTORY_META = {
  science: { label: '科技勝利', icon: '🚀', desc: '率先完成太空競賽：發射衛星、登月並建立火星殖民地。' },
  culture: { label: '文化勝利', icon: '🎭', desc: '吸引比任何文明國內遊客更多的外國觀光客。' },
  domination: { label: '征服勝利', icon: '⚔️', desc: '占領所有文明的原始首都。' },
  religion: { label: '宗教勝利', icon: '🕊️', desc: '讓你的宗教成為每個文明的主流宗教。' },
  diplomatic: { label: '外交勝利', icon: '🗳️', desc: '在世界議會累積足夠的外交勝利點數。' },
  score: { label: '分數勝利', icon: '🏆', desc: '在回合上限到達時擁有最高分數。' }
};
var DIFFICULTIES = [
  { id: 'settler', label: '拓荒者', desc: '非常簡單，適合初次接觸 4X 的玩家。' },
  { id: 'chieftain', label: '酋長', desc: '簡單，AI 發展緩慢。' },
  { id: 'warlord', label: '軍閥', desc: '略為簡單。' },
  { id: 'prince', label: '王子', desc: '公平對局，AI 無額外加成。' },
  { id: 'king', label: '國王', desc: 'AI 獲得小幅產出加成。' },
  { id: 'emperor', label: '皇帝', desc: 'AI 獲得明顯加成與額外拓荒者。' },
  { id: 'immortal', label: '不朽', desc: 'AI 加成強大，需要精準規劃。' },
  { id: 'deity', label: '神祇', desc: '最高難度，AI 開局領先兩座城市。' }
];
var SPEEDS = [
  { id: 'online', label: '線上速度', turns: 250, desc: '節奏最快，約 250 回合。' },
  { id: 'quick', label: '快速', turns: 330, desc: '約 330 回合。' },
  { id: 'standard', label: '標準', turns: 500, desc: '約 500 回合，經典體驗。' },
  { id: 'epic', label: '史詩', turns: 750, desc: '約 750 回合，時代更長。' },
  { id: 'marathon', label: '馬拉松', turns: 1500, desc: '約 1500 回合，極長對局。' }
];
var MAP_TYPES = [
  { id: 'continents', label: '大陸', icon: '🌍', desc: '數個大型大陸被海洋分隔。' },
  { id: 'pangaea', label: '盤古大陸', icon: '🗺️', desc: '所有文明共享一塊超大陸。' },
  { id: 'archipelago', label: '群島', icon: '🏝️', desc: '島嶼星羅棋布，海軍至關重要。' },
  { id: 'fractal', label: '碎形', icon: '🧩', desc: '形狀不規則的隨機陸塊。' },
  { id: 'inland_sea', label: '內海', icon: '🌊', desc: '中央一片內海，陸地環繞四周。' },
  { id: 'highlands', label: '高地', icon: '⛰️', desc: '山脈與丘陵眾多，隘口險要。' },
  { id: 'lakes', label: '湖區', icon: '💧', desc: '湖泊密布的內陸地圖。' },
  { id: 'seven_seas', label: '七海', icon: '🧭', desc: '海洋與陸地交錯的複雜地形。' }
];
var MAP_SIZES = [
  { id: 'duel', label: '決鬥', width: 44, height: 26, ai: 1, cs: 3 },
  { id: 'tiny', label: '微型', width: 60, height: 38, ai: 3, cs: 6 },
  { id: 'small', label: '小型', width: 74, height: 46, ai: 5, cs: 9 },
  { id: 'standard', label: '標準', width: 84, height: 54, ai: 7, cs: 12 },
  { id: 'large', label: '大型', width: 96, height: 60, ai: 9, cs: 15 },
  { id: 'huge', label: '巨大', width: 106, height: 66, ai: 11, cs: 18 }
];

/* ================= fallback data (only used when core tables absent) ================= */

var FALLBACK_ERAS = [
  { id: 'ancient', name: '遠古時代', icon: '🏺' },
  { id: 'classical', name: '古典時代', icon: '🏛️' },
  { id: 'medieval', name: '中世紀', icon: '🏰' },
  { id: 'renaissance', name: '文藝復興', icon: '🎨' },
  { id: 'industrial', name: '工業時代', icon: '🏭' },
  { id: 'modern', name: '現代', icon: '🏙️' },
  { id: 'atomic', name: '原子時代', icon: '⚛️' },
  { id: 'information', name: '資訊時代', icon: '💻' },
  { id: 'future', name: '未來時代', icon: '🚀' }
];
var FALLBACK_CIVS = [
  { id: 'kavalan', name: '噶瑪蘭', leader: '潘賢文', icon: '🥃', color: '#c98a1e', ability: '威士忌之鄉：蒸餾廠提供文化與金幣，丘陵城市食物 +1。', agenda: '欣賞擁有奢侈資源與貿易路線的文明。', capital: '噶瑪蘭城', cities: ['噶瑪蘭城', '員山', '礁溪', '頭城', '羅東', '蘇澳', '冬山', '三星'] },
  { id: 'rome', name: '羅馬', leader: '圖拉真', icon: '🦅', color: '#a83232', ability: '所有道路通羅馬：新城市自動擁有貿易站與道路。', agenda: '欣賞版圖遼闊的文明。', capital: '羅馬', cities: ['羅馬', '奧斯提亞', '安提烏姆', '庫麥', '那不勒斯', '拉文納'] },
  { id: 'egypt', name: '埃及', leader: '克麗奧佩特拉', icon: '🐪', color: '#d9b96a', ability: '地中海新娘：國際貿易路線金幣 +4。', agenda: '欣賞軍事強大的文明。', capital: '拉寇提斯', cities: ['拉寇提斯', '孟菲斯', '底比斯', '赫利奧波利斯', '阿拜多斯'] },
  { id: 'greece', name: '希臘', leader: '伯里克利', icon: '🏛️', color: '#5aa9e6', ability: '柏拉圖共和國：額外一個萬能政策槽。', agenda: '欣賞不爭奪城邦宗主權的文明。', capital: '雅典', cities: ['雅典', '斯巴達', '科林斯', '阿爾戈斯', '邁錫尼'] },
  { id: 'china', name: '中國', leader: '秦始皇', icon: '🐉', color: '#2e9e6b', ability: '朝代更迭：尤里卡與靈感加成提高至 60%。', agenda: '欣賞不搶奇觀的文明。', capital: '西安', cities: ['西安', '北京', '洛陽', '南京', '開封', '成都'] },
  { id: 'japan', name: '日本', leader: '北條時宗', icon: '🌸', color: '#e68ab0', ability: '明治維新：相鄰區域產出加成加倍。', agenda: '欣賞信仰、文化與軍事均衡的文明。', capital: '京都', cities: ['京都', '東京', '大阪', '名古屋', '福岡', '札幌'] },
  { id: 'england', name: '英格蘭', leader: '維多利亞', icon: '👑', color: '#8c3a3a', ability: '日不落帝國：其他大陸城市產出加成。', agenda: '欣賞在大陸上擴張的文明。', capital: '倫敦', cities: ['倫敦', '利物浦', '曼徹斯特', '伯明罕', '利茲'] },
  { id: 'france', name: '法國', leader: '凱薩琳', icon: '⚜️', color: '#5a6a8c', ability: '大旅行：中世紀後奇觀觀光加倍。', agenda: '欣賞間諜活動活躍的文明。', capital: '巴黎', cities: ['巴黎', '里昂', '馬賽', '波爾多', '南特'] },
  { id: 'germany', name: '德國', leader: '巴巴羅薩', icon: '🦅', color: '#6b6f78', ability: '自由帝國城市：每座城市可多建一個區域。', agenda: '欣賞不與城邦結盟的文明。', capital: '亞琛', cities: ['亞琛', '柏林', '慕尼黑', '漢堡', '科隆'] },
  { id: 'india', name: '印度', leader: '甘地', icon: '🕊️', color: '#e07a3a', ability: '非暴力不合作：信仰加成與厭戰懲罰。', agenda: '欣賞保持和平的文明。', capital: '德里', cities: ['德里', '孟買', '加爾各答', '班加羅爾', '清奈'] },
  { id: 'aztec', name: '阿茲特克', leader: '蒙特祖馬', icon: '🌞', color: '#3a8fb7', ability: '五太陽傳說：奢侈資源提供戰鬥加成。', agenda: '欣賞不爭奪奢侈資源的文明。', capital: '特諾奇提特蘭', cities: ['特諾奇提特蘭', '特斯科科', '特拉科潘', '喬盧拉'] },
  { id: 'mongolia', name: '蒙古', leader: '成吉思汗', icon: '🏹', color: '#7a5c2e', ability: '蒙古鐵騎：外交能見度帶來戰鬥加成。', agenda: '欣賞騎兵強大的文明。', capital: '哈拉和林', cities: ['哈拉和林', '烏蘭巴托', '達爾汗', '額爾登特'] },
  { id: 'korea', name: '韓國', leader: '善德女王', icon: '☯️', color: '#4a7fb5', ability: '三韓：書院提供大量科技，相鄰礦場加成。', agenda: '欣賞科技領先的文明。', capital: '慶州', cities: ['慶州', '首爾', '釜山', '仁川', '大邱'] },
  { id: 'spain', name: '西班牙', leader: '腓力二世', icon: '⛵', color: '#b8860b', ability: '寶藏艦隊：跨大陸貿易與征服加成。', agenda: '欣賞同宗教的文明。', capital: '馬德里', cities: ['馬德里', '巴塞隆納', '塞維亞', '瓦倫西亞', '格拉納達'] },
  { id: 'russia', name: '俄羅斯', leader: '彼得大帝', icon: '🐻', color: '#7a8a5c', ability: '祖國母親：新城市領土擴大，苔原產出加成。', agenda: '欣賞文化與科技領先的文明。', capital: '聖彼得堡', cities: ['聖彼得堡', '莫斯科', '諾夫哥羅德', '喀山', '葉卡捷琳堡'] },
  { id: 'america', name: '美國', leader: '西奧多・羅斯福', icon: '🗽', color: '#3a5a8c', ability: '奠基者：本土大陸戰鬥加成，電影製片廠觀光。', agenda: '欣賞在自家大陸保持和平的文明。', capital: '華盛頓', cities: ['華盛頓', '紐約', '波士頓', '費城', '巴爾的摩'] }
];
var FALLBACK_TECHS = [
  ['pottery', '陶器', 'ancient', 25, []], ['animal_husbandry', '畜牧業', 'ancient', 25, []],
  ['mining', '採礦', 'ancient', 25, []], ['sailing', '航海', 'ancient', 50, []],
  ['astrology', '占星術', 'ancient', 50, []], ['irrigation', '灌溉', 'ancient', 50, ['pottery']],
  ['writing', '文字', 'ancient', 50, ['pottery']], ['archery', '箭術', 'ancient', 50, ['animal_husbandry']],
  ['bronze_working', '青銅器', 'ancient', 80, ['mining']], ['wheel', '輪子', 'ancient', 80, ['mining']],
  ['masonry', '石工術', 'ancient', 80, ['mining']], ['celestial_navigation', '天文導航', 'classical', 120, ['sailing', 'astrology']],
  ['currency', '貨幣', 'classical', 120, ['writing']], ['horseback_riding', '騎術', 'classical', 120, ['archery']],
  ['iron_working', '鐵器', 'classical', 120, ['bronze_working']], ['shipbuilding', '造船術', 'classical', 200, ['sailing']],
  ['mathematics', '數學', 'classical', 200, ['currency']], ['construction', '建築工程', 'classical', 200, ['masonry', 'horseback_riding']],
  ['engineering', '工程學', 'classical', 200, ['wheel']], ['military_tactics', '軍事戰術', 'medieval', 275, ['mathematics']],
  ['apprenticeship', '學徒制', 'medieval', 275, ['currency', 'horseback_riding']],
  ['machinery', '機械', 'medieval', 275, ['iron_working', 'engineering']],
  ['education', '教育', 'medieval', 335, ['mathematics', 'apprenticeship']],
  ['stirrups', '馬鐙', 'medieval', 335, ['horseback_riding']],
  ['military_engineering', '軍事工程', 'medieval', 335, ['construction']],
  ['castles', '城堡', 'medieval', 390, ['construction']],
  ['cartography', '製圖學', 'renaissance', 490, ['shipbuilding']],
  ['mass_production', '大量生產', 'renaissance', 490, ['education', 'machinery']],
  ['banking', '銀行業', 'renaissance', 490, ['education']],
  ['gunpowder', '火藥', 'renaissance', 490, ['military_engineering', 'castles']],
  ['printing', '印刷術', 'renaissance', 490, ['machinery']],
  ['square_rigging', '方帆索具', 'renaissance', 600, ['cartography']],
  ['astronomy', '天文學', 'renaissance', 600, ['education']],
  ['metal_casting', '金屬鑄造', 'renaissance', 660, ['gunpowder']],
  ['siege_tactics', '攻城戰術', 'renaissance', 660, ['castles']],
  ['industrialization', '工業化', 'industrial', 845, ['mass_production', 'square_rigging']],
  ['scientific_theory', '科學理論', 'industrial', 845, ['astronomy', 'banking']],
  ['ballistics', '彈道學', 'industrial', 845, ['metal_casting']],
  ['military_science', '軍事科學', 'industrial', 845, ['siege_tactics']],
  ['steam_power', '蒸汽動力', 'industrial', 845, ['industrialization']],
  ['sanitation', '衛生設施', 'industrial', 845, ['scientific_theory']],
  ['economics', '經濟學', 'industrial', 845, ['metal_casting', 'scientific_theory']],
  ['rifling', '來福槍', 'industrial', 970, ['ballistics']],
  ['flight', '飛行', 'modern', 1050, ['industrialization', 'scientific_theory']],
  ['replaceable_parts', '可替換零件', 'modern', 1050, ['economics']],
  ['steel', '鋼鐵', 'modern', 1140, ['rifling']],
  ['refining', '精煉', 'modern', 1250, ['rifling']],
  ['electricity', '電力', 'modern', 1250, ['flight']],
  ['radio', '無線電', 'modern', 1250, ['flight']],
  ['chemistry', '化學', 'modern', 1250, ['sanitation']],
  ['combined_arms', '聯合作戰', 'atomic', 1480, ['steel']],
  ['plastics', '塑膠', 'atomic', 1480, ['refining']],
  ['computers', '電腦', 'atomic', 1480, ['electricity', 'radio']],
  ['advanced_flight', '先進飛行', 'atomic', 1480, ['radio']],
  ['rocketry', '火箭學', 'atomic', 1480, ['rifling', 'chemistry']],
  ['advanced_ballistics', '先進彈道學', 'atomic', 1480, ['replaceable_parts', 'steel']],
  ['nuclear_fission', '核分裂', 'atomic', 1665, ['combined_arms', 'advanced_ballistics']],
  ['synthetic_materials', '合成材料', 'information', 1665, ['plastics']],
  ['telecommunications', '電信', 'information', 1665, ['computers']],
  ['satellites', '衛星', 'information', 1665, ['advanced_flight', 'rocketry']],
  ['guidance_systems', '導引系統', 'information', 1665, ['rocketry', 'advanced_ballistics']],
  ['lasers', '雷射', 'information', 1665, ['nuclear_fission', 'advanced_ballistics']],
  ['composites', '複合材料', 'information', 1665, ['synthetic_materials']],
  ['stealth_technology', '隱形技術', 'information', 1665, ['synthetic_materials', 'telecommunications']],
  ['robotics', '機器人學', 'information', 1665, ['computers']],
  ['nanotechnology', '奈米科技', 'future', 1850, ['composites']],
  ['nuclear_fusion', '核融合', 'future', 1850, ['lasers']],
  ['future_tech', '未來科技', 'future', 1850, ['nanotechnology', 'nuclear_fusion']]
].map(function (r) {
  return { id: r[0], name: r[1], era: r[2], cost: r[3], prereqs: r[4],
    eureka: '完成特定條件可獲得尤里卡（+40% 進度）', unlocks: [] };
});
var FALLBACK_CIVICS = [
  ['code_of_laws', '法典', 'ancient', 20, []], ['craftsmanship', '工藝', 'ancient', 40, ['code_of_laws']],
  ['foreign_trade', '對外貿易', 'ancient', 40, ['code_of_laws']],
  ['military_tradition', '軍事傳統', 'ancient', 40, ['code_of_laws']],
  ['state_workforce', '國家勞動力', 'ancient', 70, ['craftsmanship']],
  ['early_empire', '早期帝國', 'ancient', 70, ['foreign_trade']],
  ['mysticism', '神秘主義', 'ancient', 70, ['foreign_trade']],
  ['games_recreation', '遊戲與娛樂', 'classical', 110, ['state_workforce']],
  ['political_philosophy', '政治哲學', 'classical', 110, ['state_workforce', 'early_empire']],
  ['drama_poetry', '戲劇與詩歌', 'classical', 110, ['state_workforce']],
  ['military_training', '軍事訓練', 'classical', 110, ['military_tradition']],
  ['defensive_tactics', '防禦戰術', 'classical', 110, ['military_tradition']],
  ['recorded_history', '歷史記載', 'classical', 110, ['political_philosophy']],
  ['theology', '神學', 'classical', 120, ['mysticism']],
  ['naval_tradition', '海軍傳統', 'medieval', 200, ['defensive_tactics']],
  ['feudalism', '封建制度', 'medieval', 200, ['defensive_tactics']],
  ['civil_service', '文官制度', 'medieval', 200, ['recorded_history', 'theology']],
  ['mercenaries', '傭兵', 'medieval', 200, ['feudalism']],
  ['medieval_faires', '中世紀市集', 'medieval', 200, ['feudalism']],
  ['guilds', '行會', 'medieval', 200, ['feudalism']],
  ['divine_right', '君權神授', 'medieval', 200, ['theology']],
  ['exploration', '探索', 'renaissance', 290, ['medieval_faires']],
  ['humanism', '人文主義', 'renaissance', 290, ['medieval_faires']],
  ['diplomatic_service', '外交服務', 'renaissance', 290, ['guilds']],
  ['reformed_church', '宗教改革', 'renaissance', 290, ['guilds', 'divine_right']],
  ['mercantilism', '重商主義', 'renaissance', 290, ['guilds']],
  ['enlightenment', '啟蒙運動', 'industrial', 390, ['diplomatic_service', 'humanism']],
  ['colonialism', '殖民主義', 'industrial', 390, ['exploration', 'mercantilism']],
  ['civil_engineering', '土木工程', 'industrial', 390, ['guilds']],
  ['nationalism', '民族主義', 'industrial', 390, ['divine_right', 'enlightenment']],
  ['opera_ballet', '歌劇與芭蕾', 'industrial', 390, ['humanism']],
  ['natural_history', '自然史', 'industrial', 390, ['colonialism', 'civil_engineering']],
  ['urbanization', '都市化', 'industrial', 390, ['civil_engineering']],
  ['conservation', '保育', 'modern', 570, ['natural_history']],
  ['mass_media', '大眾媒體', 'modern', 570, ['opera_ballet']],
  ['mobilization', '動員', 'modern', 570, ['nationalism']],
  ['capitalism', '資本主義', 'modern', 570, ['natural_history']],
  ['ideology', '意識形態', 'modern', 660, ['mass_media', 'mobilization']],
  ['nuclear_program', '核武計畫', 'atomic', 825, ['ideology']],
  ['suffrage', '普選', 'atomic', 825, ['ideology']],
  ['totalitarianism', '極權主義', 'atomic', 825, ['ideology']],
  ['class_struggle', '階級鬥爭', 'atomic', 825, ['ideology']],
  ['cold_war', '冷戰', 'atomic', 825, ['nuclear_program']],
  ['professional_sports', '職業運動', 'atomic', 825, ['suffrage']],
  ['rapid_deployment', '快速部署', 'atomic', 825, ['totalitarianism']],
  ['space_race', '太空競賽', 'information', 1055, ['cold_war']],
  ['globalization', '全球化', 'information', 1055, ['professional_sports', 'rapid_deployment']],
  ['social_media', '社群媒體', 'information', 1055, ['globalization']],
  ['near_future_governance', '近未來治理', 'future', 1350, ['globalization']],
  ['future_civic', '未來市政', 'future', 1350, ['near_future_governance']]
].map(function (r) {
  return { id: r[0], name: r[1], era: r[2], cost: r[3], prereqs: r[4],
    inspiration: '完成特定條件可獲得靈感（+40% 進度）', unlocks: [] };
});
var FALLBACK_UNITS = [
  ['settler', '拓荒者', 'civilian', 80, 0, 2, '🏕️'], ['builder', '建造者', 'civilian', 50, 0, 2, '🔨'],
  ['trader', '商人', 'civilian', 40, 0, 2, '🐫'], ['scout', '偵察兵', 'recon', 30, 10, 3, '🧭'],
  ['warrior', '戰士', 'melee', 40, 20, 2, '🗡️'], ['slinger', '投石兵', 'ranged', 35, 5, 2, '🪨'],
  ['archer', '弓箭手', 'ranged', 60, 15, 2, '🏹'], ['spearman', '矛兵', 'melee', 65, 25, 2, '🔱'],
  ['horseman', '騎手', 'cavalry', 80, 36, 4, '🐎'], ['swordsman', '劍士', 'melee', 90, 36, 2, '⚔️'],
  ['battering_ram', '攻城槌', 'siege', 65, 5, 2, '🪵'], ['catapult', '投石機', 'siege', 120, 25, 2, '☄️'],
  ['galley', '槳帆船', 'naval', 65, 30, 3, '⛵'], ['quadrireme', '四列槳戰船', 'naval', 90, 25, 3, '🚣'],
  ['knight', '騎士', 'cavalry', 180, 48, 4, '🛡️'], ['crossbowman', '弩手', 'ranged', 180, 30, 2, '🎯'],
  ['pikeman', '長槍兵', 'melee', 180, 41, 2, '🗡️'], ['musketman', '火槍手', 'melee', 240, 55, 2, '🔫'],
  ['bombard', '臼炮', 'siege', 280, 43, 2, '💣'], ['frigate', '巡防艦', 'naval', 280, 45, 4, '🚢'],
  ['cavalry', '騎兵', 'cavalry', 330, 62, 5, '🐴'], ['field_cannon', '野戰炮', 'siege', 330, 50, 2, '💥'],
  ['infantry', '步兵', 'melee', 430, 70, 2, '🎖️'], ['artillery', '火炮', 'siege', 430, 58, 2, '🧨'],
  ['tank', '坦克', 'cavalry', 480, 80, 4, '🛡️'], ['battleship', '戰艦', 'naval', 430, 60, 5, '⚓'],
  ['fighter', '戰鬥機', 'air', 430, 80, 6, '✈️'], ['bomber', '轟炸機', 'air', 560, 65, 6, '🛩️'],
  ['mechanized_infantry', '機械化步兵', 'melee', 650, 85, 3, '🚙'],
  ['modern_armor', '現代裝甲', 'cavalry', 680, 90, 4, '🛡️'],
  ['missionary', '傳教士', 'religious', 100, 0, 4, '🕊️'], ['apostle', '使徒', 'religious', 200, 55, 4, '✝️'],
  ['spy', '間諜', 'support', 225, 0, 3, '🕵️'], ['medic', '醫護兵', 'support', 370, 0, 3, '🩺']
].map(function (r) {
  return { id: r[0], name: r[1], class: r[2], cost: r[3], strength: r[4], moves: r[5], icon: r[6] };
});
var FALLBACK_BUILDINGS = [
  ['monument', '紀念碑', 60, { culture: 2 }], ['granary', '穀倉', 65, { food: 1, housing: 2 }],
  ['water_mill', '水車', 80, { food: 1, production: 1 }], ['library', '圖書館', 90, { science: 2 }],
  ['shrine', '神龕', 70, { faith: 2 }], ['market', '市場', 120, { gold: 3 }],
  ['lighthouse', '燈塔', 120, { food: 1, gold: 1 }], ['barracks', '兵營', 90, { production: 1 }],
  ['stable', '馬廄', 90, { production: 1 }], ['walls', '城牆', 80, {}],
  ['amphitheater', '圓形劇場', 150, { culture: 2 }], ['temple', '神廟', 120, { faith: 4 }],
  ['university', '大學', 250, { science: 4, housing: 1 }], ['workshop', '工坊', 195, { production: 3 }],
  ['bank', '銀行', 290, { gold: 5 }], ['factory', '工廠', 330, { production: 4 }],
  ['research_lab', '研究實驗室', 525, { science: 8 }], ['stock_exchange', '證券交易所', 465, { gold: 7 }],
  ['power_plant', '發電廠', 465, { production: 5, power: 4 }], ['stadium', '體育場', 580, { amenities: 2 }],
  ['broadcast_center', '廣播中心', 525, { culture: 8 }], ['sewer', '下水道', 200, { housing: 2 }]
].map(function (r) { return { id: r[0], name: r[1], cost: r[2], yields: r[3] }; });
var FALLBACK_DISTRICTS = [
  ['campus', '學院', '🔬'], ['holy_site', '聖地', '🕊️'], ['encampment', '軍營', '⚔️'],
  ['harbor', '港口', '⚓'], ['commercial_hub', '商業中心', '🪙'],
  ['entertainment_complex', '娛樂園區', '🎪'], ['theater_square', '劇院廣場', '🎭'],
  ['industrial_zone', '工業區', '🏭'], ['aqueduct', '引水渠', '💧'],
  ['neighborhood', '社區', '🏘️'], ['aerodrome', '機場', '✈️'],
  ['spaceport', '太空港', '🚀'], ['government_plaza', '政府廣場', '🏛️'],
  ['diplomatic_quarter', '外交區', '🕴️'], ['preserve', '自然保護區', '🌳']
].map(function (r) { return { id: r[0], name: r[1], icon: r[2], cost: 54 }; });
var FALLBACK_WONDERS = [
  ['stonehenge', '巨石陣', 'ancient', 180, '立即獲得一位大預言家。'],
  ['hanging_gardens', '空中花園', 'ancient', 180, '所有城市人口成長 +15%。'],
  ['oracle', '神諭所', 'ancient', 290, '偉人點數與信仰購買折扣。'],
  ['great_library', '大圖書館', 'ancient', 400, '獲得所有遠古與古典科技的尤里卡。'],
  ['pyramids', '金字塔', 'ancient', 220, '建造者額外一次建造次數。'],
  ['colosseum', '競技場', 'classical', 400, '周圍城市宜居度與文化。'],
  ['terracotta_army', '兵馬俑', 'classical', 400, '所有單位獲得一次晉升。'],
  ['machu_picchu', '馬丘比丘', 'medieval', 710, '山脈相鄰區域加成。'],
  ['forbidden_city', '紫禁城', 'medieval', 920, '額外一個萬能政策槽。'],
  ['al_hambra', '阿爾罕布拉宮', 'medieval', 710, '額外軍事政策槽與宜居度。'],
  ['big_ben', '大笨鐘', 'industrial', 1450, '金庫翻倍，額外經濟政策槽。'],
  ['eiffel_tower', '艾菲爾鐵塔', 'industrial', 1620, '所有格子魅力 +2。'],
  ['oxford_university', '牛津大學', 'industrial', 1450, '免費科技與科技加成。'],
  ['cristo_redentor', '救世基督像', 'modern', 1620, '阻止宗教觀光流失。'],
  ['sydney_opera_house', '雪梨歌劇院', 'atomic', 1850, '大量文化與偉人點數。'],
  ['maracana', '馬拉卡納體育場', 'atomic', 1850, '所有城市宜居度 +2。']
].map(function (r) { return { id: r[0], name: r[1], era: r[2], cost: r[3], effect: r[4] }; });
var FALLBACK_GOVERNMENTS = [
  { id: 'chiefdom', name: '酋邦', era: 'ancient', slots: { military: 1, economic: 1, diplomatic: 0, wildcard: 0 }, bonus: '起始政府。' },
  { id: 'autocracy', name: '獨裁', era: 'ancient', slots: { military: 2, economic: 1, diplomatic: 0, wildcard: 1 }, bonus: '首都產出 +1，奇觀生產 +10%。' },
  { id: 'oligarchy', name: '寡頭', era: 'ancient', slots: { military: 1, economic: 1, diplomatic: 1, wildcard: 1 }, bonus: '近戰單位戰鬥力 +4，經驗 +20%。' },
  { id: 'classical_republic', name: '古典共和', era: 'ancient', slots: { military: 0, economic: 2, diplomatic: 1, wildcard: 1 }, bonus: '城市宜居度 +1，偉人點數 +15%。' },
  { id: 'monarchy', name: '君主制', era: 'medieval', slots: { military: 3, economic: 1, diplomatic: 1, wildcard: 1 }, bonus: '城牆防禦與住房加成。' },
  { id: 'merchant_republic', name: '商業共和', era: 'medieval', slots: { military: 1, economic: 2, diplomatic: 1, wildcard: 2 }, bonus: '貿易路線 +2，購買折扣。' },
  { id: 'theocracy', name: '神權政治', era: 'medieval', slots: { military: 2, economic: 2, diplomatic: 1, wildcard: 1 }, bonus: '信仰購買單位折扣。' },
  { id: 'fascism', name: '法西斯', era: 'modern', slots: { military: 4, economic: 1, diplomatic: 1, wildcard: 2 }, bonus: '軍事單位戰鬥力與生產加成。' },
  { id: 'communism', name: '共產主義', era: 'modern', slots: { military: 3, economic: 3, diplomatic: 1, wildcard: 1 }, bonus: '生產力大幅提升。' },
  { id: 'democracy', name: '民主', era: 'modern', slots: { military: 1, economic: 3, diplomatic: 2, wildcard: 2 }, bonus: '貿易路線與購買折扣。' },
  { id: 'synthetic_technocracy', name: '合成技術官僚', era: 'future', slots: { military: 3, economic: 3, diplomatic: 2, wildcard: 2 }, bonus: '科技與太空計畫加成。' },
  { id: 'digital_democracy', name: '數位民主', era: 'future', slots: { military: 2, economic: 3, diplomatic: 3, wildcard: 2 }, bonus: '文化與觀光加成。' },
  { id: 'corporate_libertarianism', name: '企業自由主義', era: 'future', slots: { military: 2, economic: 4, diplomatic: 2, wildcard: 2 }, bonus: '金幣與貿易加成。' }
];
var FALLBACK_POLICIES = [
  ['discipline', '紀律', 'military', '對蠻族戰鬥力 +5。'],
  ['survey', '勘查', 'military', '偵察單位經驗 +100%。'],
  ['conscription', '徵兵', 'military', '單位維護費 -1 金幣。'],
  ['maneuver', '機動', 'military', '古代與古典近戰/騎兵生產 +50%。'],
  ['raid', '掠奪', 'military', '劫掠產出 +50%。'],
  ['feudal_contract', '封建契約', 'military', '中世紀近戰/騎兵生產 +50%。'],
  ['professional_army', '職業軍隊', 'military', '升級單位金幣費用 -50%。'],
  ['god_king', '神王', 'economic', '首都信仰 +1，金幣 +1。'],
  ['urban_planning', '都市規劃', 'economic', '所有城市生產力 +1。'],
  ['ilkum', '伊爾庫姆', 'economic', '建造者生產 +30%。'],
  ['colonization', '殖民', 'economic', '拓荒者生產 +50%。'],
  ['caravansaries', '商隊驛站', 'economic', '貿易路線金幣 +2。'],
  ['craftsmen', '工匠', 'economic', '工業區相鄰加成翻倍。'],
  ['free_market', '自由市場', 'economic', '商業中心與港口金幣相鄰翻倍。'],
  ['rationalism', '理性主義', 'economic', '學院建築科技加成。'],
  ['charismatic_leader', '魅力領袖', 'diplomatic', '影響力點數 +2/回合。'],
  ['diplomatic_league', '外交聯盟', 'diplomatic', '第一位使節算作兩位。'],
  ['merchant_confederation', '商人聯盟', 'diplomatic', '城邦貿易路線金幣 +1。'],
  ['inspiration', '靈感', 'wildcard', '大科學家點數 +2/回合。'],
  ['revelation', '啟示', 'wildcard', '大預言家點數 +2/回合。'],
  ['literary_tradition', '文學傳統', 'wildcard', '大作家點數 +2/回合。'],
  ['naval_infrastructure', '海軍基礎建設', 'wildcard', '港口建築生產 +30%。'],
  ['invention', '發明', 'wildcard', '大工程師點數 +2/回合。'],
  ['traveling_merchants', '旅行商人', 'wildcard', '大商人點數 +2/回合。']
].map(function (r) { return { id: r[0], name: r[1], type: r[2], effect: r[3] }; });
var FALLBACK_BELIEFS = {
  pantheon: [
    ['god_of_craftsmen', '工匠之神', '可改良戰略資源的城市生產力 +1。'],
    ['fertility_rites', '生育儀式', '城市人口成長 +10%。'],
    ['religious_settlements', '宗教聚落', '邊界擴張速度 +15%。'],
    ['god_of_war', '戰神', '擊敗單位獲得信仰。'],
    ['river_goddess', '河神', '河畔城市宜居度 +2、住房 +2。'],
    ['sacred_path', '神聖之路', '雨林格子文化 +1。'],
    ['dance_of_aurora', '極光之舞', '苔原聖地相鄰信仰加成。'],
    ['desert_folklore', '沙漠民俗', '沙漠聖地相鄰信仰加成。']
  ],
  follower: [
    ['choral_music', '合唱音樂', '神廟提供等同信仰的文化。'],
    ['feed_the_world', '餵養世界', '神龕與神廟提供食物與住房。'],
    ['jesuit_education', '耶穌會教育', '可用信仰購買學院建築。'],
    ['religious_community', '宗教社群', '國際貿易路線金幣 +2。'],
    ['work_ethic', '工作倫理', '聖地相鄰加成轉為生產力。'],
    ['zen_meditation', '禪修', '城市宜居度 +1。']
  ],
  founder: [
    ['church_property', '教會財產', '每座信仰城市金幣 +2。'],
    ['lay_ministry', '平信徒事工', '每座信仰城市文化 +1。'],
    ['pilgrimage', '朝聖', '每座外國信仰城市信仰 +2。'],
    ['stewardship', '管家精神', '學院與商業中心產出加成。'],
    ['tithe', '什一稅', '每 4 位信徒金幣 +1。']
  ],
  enhancer: [
    ['crusade', '十字軍', '在信仰城市領土戰鬥力 +10。'],
    ['defender_of_faith', '信仰捍衛者', '在自家領土戰鬥力 +5。'],
    ['holy_order', '聖騎士團', '宗教單位購買折扣。'],
    ['missionary_zeal', '傳教熱忱', '宗教單位無視地形移動懲罰。'],
    ['scripture', '經文', '宗教壓力 +25%。']
  ],
  worship: [
    ['cathedral', '大教堂', '信仰 +3，額外宗教藝術槽。'],
    ['gurdwara', '謁師所', '信仰 +3，食物 +2，住房 +1。'],
    ['meeting_house', '集會所', '信仰 +3，生產力 +2。'],
    ['mosque', '清真寺', '信仰 +3，傳教士額外傳播次數。'],
    ['pagoda', '寶塔', '信仰 +3，住房 +1。'],
    ['stupa', '佛塔', '信仰 +3，宜居度 +1。'],
    ['synagogue', '猶太會堂', '信仰 +5。'],
    ['wat', '佛寺', '信仰 +3，科技 +2。']
  ]
};
Object.keys(FALLBACK_BELIEFS).forEach(function (kind) {
  FALLBACK_BELIEFS[kind] = FALLBACK_BELIEFS[kind].map(function (r) {
    return { id: r[0], name: r[1], kind: kind, effect: r[2] };
  });
});
var FALLBACK_GREAT_PEOPLE = [
  ['hypatia', '希帕蒂亞', 'scientist', '大科學家', 'classical', '圖書館科技 +1，立即建圖書館。'],
  ['isaac_newton', '牛頓', 'scientist', '大科學家', 'industrial', '大學科技 +2，免費尤里卡。'],
  ['albert_einstein', '愛因斯坦', 'scientist', '大科學家', 'atomic', '大學科技 +4。'],
  ['homer', '荷馬', 'writer', '大作家', 'ancient', '創作《伊利亞德》與《奧德賽》。'],
  ['william_shakespeare', '莎士比亞', 'writer', '大作家', 'renaissance', '創作兩部傳世劇作。'],
  ['michelangelo', '米開朗基羅', 'artist', '大藝術家', 'renaissance', '創作三件宗教藝術品。'],
  ['ludwig_beethoven', '貝多芬', 'musician', '大音樂家', 'industrial', '創作兩首交響曲。'],
  ['leonardo_da_vinci', '達文西', 'engineer', '大工程師', 'renaissance', '工坊文化 +1，奇觀生產加成。'],
  ['gustave_eiffel', '艾菲爾', 'engineer', '大工程師', 'industrial', '奇觀生產 +960。'],
  ['marco_polo', '馬可波羅', 'merchant', '大商人', 'medieval', '貿易路線 +1，金幣 +2000。'],
  ['adam_smith', '亞當・斯密', 'merchant', '大商人', 'industrial', '額外經濟政策槽。'],
  ['sun_tzu', '孫子', 'general', '大將軍', 'classical', '創作《孫子兵法》，周圍單位戰鬥力 +5。'],
  ['napoleon', '拿破崙', 'general', '大將軍', 'industrial', '周圍單位戰鬥力 +5。'],
  ['themistocles', '地米斯托克利', 'admiral', '大海軍上將', 'classical', '海軍單位戰鬥力 +5。'],
  ['zheng_he', '鄭和', 'admiral', '大海軍上將', 'medieval', '貿易路線 +1，探索海域。'],
  ['confucius', '孔子', 'prophet', '大預言家', 'ancient', '創立宗教。'],
  ['buddha', '佛陀', 'prophet', '大預言家', 'ancient', '創立宗教。'],
  ['mary_leakey', '瑪麗・李奇', 'scientist', '大科學家', 'atomic', '文物觀光與文化。']
].map(function (r, i) {
  return { id: r[0], name: r[1], type: r[2], typeLabel: r[3], era: r[4],
    effect: r[5], cost: 60 + i * 35 };
});
var CITY_STATE_TYPES = {
  scientific: { label: '科技', icon: '🔬', color: '#5aa9e6' },
  cultural: { label: '文化', icon: '🎭', color: '#c678dd' },
  militaristic: { label: '軍事', icon: '⚔️', color: '#e05f5f' },
  religious: { label: '宗教', icon: '🕊️', color: '#e8e3d5' },
  trade: { label: '貿易', icon: '🪙', color: '#f5c542' },
  industrial: { label: '工業', icon: '🏭', color: '#e0a458' }
};
var FALLBACK_CITY_STATES = [
  ['geneva', '日內瓦', 'scientific'], ['seoul', '首爾', 'scientific'],
  ['kumasi', '庫馬西', 'cultural'], ['vilnius', '維爾紐斯', 'cultural'],
  ['kabul', '喀布爾', 'militaristic'], ['valletta', '瓦萊塔', 'militaristic'],
  ['jerusalem', '耶路撒冷', 'religious'], ['yerevan', '葉里溫', 'religious'],
  ['lisbon', '里斯本', 'trade'], ['zanzibar', '桑吉巴', 'trade'],
  ['brussels', '布魯塞爾', 'industrial'], ['johannesburg', '約翰尼斯堡', 'industrial'],
  ['auckland', '奧克蘭', 'industrial'], ['singapore', '新加坡', 'trade'],
  ['antananarivo', '安塔那那利佛', 'cultural'], ['nalanda', '那爛陀', 'scientific']
].map(function (r) { return { id: r[0], name: r[1], type: r[2] }; });
var PROMOTIONS = {
  melee: [['battlecry', '戰吼', '戰鬥力 +7。'], ['tortoise', '龜甲陣', '防禦遠程攻擊 +10。'],
    ['commando', '突擊隊', '移動力 +1，無視區域控制。'], ['amphibious', '兩棲作戰', '跨河/登陸無懲罰。'],
    ['zweihander', '雙手劍', '對反騎兵單位 +7。'], ['urban_warfare', '都市戰', '在區域內 +10。'],
    ['elite_guard', '菁英衛隊', '額外一次攻擊。']],
  ranged: [['volley', '齊射', '對陸軍單位 +5。'], ['garrison', '駐防', '在區域內 +10。'],
    ['arrow_storm', '箭雨', '對陸軍與海軍 +7。'], ['incendiaries', '燃燒彈', '對區域 +7。'],
    ['suppression', '壓制', '區域控制。'], ['emplacement', '炮位', '防禦 +10。'],
    ['expert_marksman', '神射手', '額外一次攻擊。']],
  cavalry: [['caparison', '馬鎧', '防禦 +7。'], ['cources', '奔襲', '對遠程單位 +7。'],
    ['depredation', '劫掠', '劫掠不消耗移動力。'], ['double_envelopment', '雙重包抄', '側翼加成加倍。'],
    ['spiking_guns', '破壞火炮', '對攻城單位 +7。'], ['pursuit', '追擊', '移動力 +1。'],
    ['reactive_armor', '反應裝甲', '額外一次攻擊。']],
  recon: [['ranger', '遊俠', '森林/雨林移動加速。'], ['alpine', '高山', '丘陵移動加速。'],
    ['sentry', '哨兵', '視野 +1。'], ['guerrilla', '游擊', '移動後可攻擊。'],
    ['spyglass', '望遠鏡', '視野 +1。'], ['camouflage', '偽裝', '僅相鄰敵人可見。'],
    ['ambush', '伏擊', '戰鬥力 +20。']],
  naval: [['helmsman', '舵手', '移動力 +1。'], ['embolon', '衝角', '對海軍 +7。'],
    ['rutter', '航海圖', '視野 +1。'], ['reinforced_hull', '強化船殼', '防禦 +10。'],
    ['convoy', '護航', '保護登陸單位。'], ['auxiliary_ships', '輔助艦', '治療加倍。'],
    ['creeping_attack', '潛行攻擊', '額外一次攻擊。']],
  siege: [['grape_shot', '葡萄彈', '對陸軍 +7。'], ['crew_weapons', '組員武器', '防禦 +7。'],
    ['shrapnel', '榴霰彈', '對陸軍/海軍 +7。'], ['shells', '炮彈', '對區域 +10。'],
    ['advanced_rangefinding', '先進測距', '射程 +1。'], ['expert_crew', '熟練組員', '移動後可攻擊。'],
    ['forward_observers', '前進觀測', '額外一次攻擊。']],
  religious: [['proselytizer', '勸誘者', '移除其他宗教信徒。'], ['pilgrim', '朝聖者', '移動力 +2。'],
    ['chaplain', '隨軍牧師', '相鄰單位治療。'], ['heathen_conversion', '異教皈依', '感化蠻族。'],
    ['debater', '辯論家', '宗教戰鬥 +20。'], ['orator', '演說家', '傳播次數 +2。'],
    ['translator', '譯者', '傳播力 +30%。']]
};
Object.keys(PROMOTIONS).forEach(function (cls) {
  PROMOTIONS[cls] = PROMOTIONS[cls].map(function (r, i) {
    return { id: r[0], name: r[1], effect: r[2], tier: Math.floor(i / 2) + 1, class: cls };
  });
});
var TUTORIAL_STEPS = [
  { id: 'move', label: '移動你的拓荒者或戰士', hint: '點選單位後右鍵點擊目的地格子。' },
  { id: 'found', label: '建立你的第一座城市', hint: '拓荒者選取後按「建立城市」。淡水旁是好位置。' },
  { id: 'research', label: '選擇一項科技研究', hint: '點上方 🔬 或按科技樹，優先陶器/畜牧/採礦。' },
  { id: 'production', label: '為城市選擇生產項目', hint: '點城市 → 生產清單，先造偵察兵或建造者。' },
  { id: 'civic', label: '選擇一項市政', hint: '法典解鎖第一批政策卡。' },
  { id: 'explore', label: '探索周邊地形', hint: '偵察兵沿河流與海岸探索，尋找村莊與城邦。' },
  { id: 'improve', label: '改良一塊格子', hint: '建造者在資源上建造農場/礦場/牧場。' },
  { id: 'second_city', label: '建立第二座城市', hint: '人口 2 後生產拓荒者，擴張領土。' },
  { id: 'district', label: '建造第一個區域', hint: '人口 4 可建第二個區域，學院或聖地優先。' },
  { id: 'trade', label: '建立貿易路線', hint: '商業中心/港口給商人，路線帶來食物與金幣。' },
  { id: 'meet', label: '遇見另一位領袖', hint: '探索時遇見其他文明，留意他們的議程。' },
  { id: 'government', label: '更換政府並配置政策', hint: '政治哲學解鎖第一批政府。' }
];
var SHORTCUTS = [
  ['Enter', '結束回合（或處理下一個待辦事項）'], ['Tab', '切換到下一個可行動單位'],
  ['方向鍵 / WASD', '平移地圖'], ['+ / -', '放大 / 縮小地圖'],
  ['Esc', '關閉面板或取消目前模式'], ['F', '單位駐防（Fortify）'],
  ['S', '單位睡眠（Sleep）'], ['H', '單位治療（Heal）'],
  ['B', '建造者建造改良 / 拓荒者建城'], ['P', '劫掠（Pillage）'],
  ['M', '移動模式'], ['A', '攻擊模式'], ['C', '開啟城市面板'],
  ['T', '科技樹'], ['V', '市政樹'], ['D', '外交'], ['R', '宗教'],
  ['G', '偉人'], ['Y', '顯示/隱藏格子產出'], ['X', '顯示/隱藏格線'],
  ['Space', '跳過單位本回合'], ['Home', '地圖回到首都'],
  ['1~9', '快速切換上方功能面板'], ['?', '開啟說明與快捷鍵']
];

/* ====================== data-table accessors ====================== */

function entriesOf(table) {
  if (isArr(table)) {
    return table.map(function (entry, i) {
      if (isObj(entry)) return entry.id != null ? entry : Object.assign({ id: String(i) }, entry);
      return { id: String(entry), name: String(entry) };
    });
  }
  if (isObj(table)) {
    return Object.keys(table).map(function (key) {
      var entry = table[key];
      if (isObj(entry)) return entry.id != null ? entry : Object.assign({ id: key }, entry);
      return { id: key, name: String(entry) };
    });
  }
  return [];
}
function tableOf(name, fallback) {
  var raw = civ[name];
  var entries = entriesOf(raw);
  return entries.length ? entries : (fallback || []);
}
function dataTechs() { return tableOf('TECHS', FALLBACK_TECHS); }
function dataCivics() { return tableOf('CIVICS', FALLBACK_CIVICS); }
function dataUnits() { return tableOf('UNITS', FALLBACK_UNITS); }
function dataBuildings() { return tableOf('BUILDINGS', FALLBACK_BUILDINGS); }
function dataDistricts() { return tableOf('DISTRICTS', FALLBACK_DISTRICTS); }
function dataWonders() { return tableOf('WONDERS', FALLBACK_WONDERS); }
function dataCivs() { return tableOf('CIVS', FALLBACK_CIVS); }
function dataEras() { return tableOf('ERAS', FALLBACK_ERAS); }
function dataGovernments() {
  var fromApi = callApi('availableGovernments', null, null);
  if (isArr(fromApi) && fromApi.length && isObj(fromApi[0])) {
    var all = tableOf('GOVERNMENTS', FALLBACK_GOVERNMENTS);
    return all.length ? all : entriesOf(fromApi);
  }
  return tableOf('GOVERNMENTS', FALLBACK_GOVERNMENTS);
}
function dataPolicies() { return tableOf('POLICIES', FALLBACK_POLICIES); }
function dataBeliefs(kind) {
  var raw = civ.BELIEFS;
  if (isObj(raw) && raw[kind]) return entriesOf(raw[kind]);
  if (isArr(raw)) {
    var filtered = entriesOf(raw).filter(function (b) { return b.kind === kind || b.type === kind; });
    if (filtered.length) return filtered;
  }
  return FALLBACK_BELIEFS[kind] || [];
}
function dataGreatPeople() { return tableOf('GREAT_PEOPLE', FALLBACK_GREAT_PEOPLE); }
function dataCityStates() { return tableOf('CITY_STATES', FALLBACK_CITY_STATES); }
function entryById(entries, id) {
  if (id == null) return null;
  for (var i = 0; i < entries.length; i++) {
    if (String(entries[i].id) === String(id)) return entries[i];
  }
  return null;
}
function entryName(entry, fallbackId) {
  if (!entry) return str(fallbackId, '未知');
  return str(entry.nameZh || entry.name_zh || entry.zh || entry.name ||
    entry.title || entry.label, str(fallbackId || entry.id, '未知'));
}
function techById(id) { return entryById(dataTechs(), id); }
function civicById(id) { return entryById(dataCivics(), id); }
function unitDefById(id) { return entryById(dataUnits(), id); }
function buildingById(id) { return entryById(dataBuildings(), id); }
function districtById(id) { return entryById(dataDistricts(), id); }
function wonderById(id) { return entryById(dataWonders(), id); }
function civById(id) { return entryById(dataCivs(), id); }
function eraById(id) { return entryById(dataEras(), id); }
function eraName(game) {
  var eras = dataEras();
  var idx = game ? int(game.eraIndex, 0) : 0;
  if (game && game.era) {
    var byId = eraById(game.era);
    if (byId) return entryName(byId);
    if (typeof game.era === 'string') return game.era;
  }
  var era = eras[clamp(idx, 0, eras.length - 1)];
  return era ? entryName(era) : '遠古時代';
}
function eraIndexOf(entry) {
  if (!entry) return 0;
  if (entry.eraIndex != null) return int(entry.eraIndex);
  var eras = dataEras();
  for (var i = 0; i < eras.length; i++) {
    if (String(eras[i].id) === String(entry.era)) return i;
  }
  return 0;
}
function prereqsOf(entry) {
  if (!entry) return [];
  var raw = entry.prereqs || entry.prerequisites || entry.requires || entry.prereq || [];
  if (typeof raw === 'string') return [raw];
  return isArr(raw) ? raw.map(String) : [];
}
function costOf(entry) {
  if (!entry) return 0;
  return num(entry.cost != null ? entry.cost :
    (entry.productionCost != null ? entry.productionCost : entry.price));
}
function unlocksOf(entry) {
  if (!entry) return [];
  var raw = entry.unlocks || entry.unlock || [];
  return isArr(raw) ? raw : [raw];
}
function describeUnlock(unlock) {
  if (unlock == null) return '';
  if (typeof unlock === 'string') {
    var unit = unitDefById(unlock);
    if (unit) return '🪖 ' + entryName(unit);
    var building = buildingById(unlock);
    if (building) return '🏛️ ' + entryName(building);
    var district = districtById(unlock);
    if (district) return '🏘️ ' + entryName(district);
    var wonder = wonderById(unlock);
    if (wonder) return '⭐ ' + entryName(wonder);
    return unlock;
  }
  if (isObj(unlock)) {
    return str(unlock.icon, '•') + ' ' + entryName(unlock, unlock.id);
  }
  return String(unlock);
}

/* ====================== game-state accessors ====================== */

function gameTiles(game) {
  if (!game) return [];
  var map = game.map || {};
  if (isArr(map)) return map;
  return map.tiles || map.cells || map.hexes || game.tiles || [];
}
function mapWidth(game) {
  var map = (game && game.map) || {};
  if (map.width) return int(map.width);
  var tiles = gameTiles(game);
  var max = 0;
  tiles.forEach(function (t) { max = Math.max(max, tileQ(t) + 1); });
  return max || 40;
}
function mapHeight(game) {
  var map = (game && game.map) || {};
  if (map.height) return int(map.height);
  var tiles = gameTiles(game);
  var max = 0;
  tiles.forEach(function (t) { max = Math.max(max, tileR(t) + 1); });
  return max || 26;
}
function tileQ(tile) { return tile ? int(tile.q != null ? tile.q : tile.x) : 0; }
function tileR(tile) { return tile ? int(tile.r != null ? tile.r : tile.y) : 0; }
function tileKey(q, r) { return q + ',' + r; }
function tileAt(game, q, r) {
  var tiles = gameTiles(game);
  for (var i = 0; i < tiles.length; i++) {
    if (tileQ(tiles[i]) === q && tileR(tiles[i]) === r) return tiles[i];
  }
  return null;
}
function tileIndex(st) {
  if (!st._tileIndex || st._tileIndexGame !== st.game) {
    st._tileIndex = {};
    gameTiles(st.game).forEach(function (t) {
      st._tileIndex[tileKey(tileQ(t), tileR(t))] = t;
    });
    st._tileIndexGame = st.game;
  }
  return st._tileIndex;
}
function tileAtFast(st, q, r) { return tileIndex(st)[tileKey(q, r)] || null; }
function hexNeighbors(q, r) {
  var dirs = [[1, 0], [1, -1], [0, -1], [-1, 0], [-1, 1], [0, 1]];
  return dirs.map(function (d) { return { q: q + d[0], r: r + d[1] }; });
}
function hexDistance(aq, ar, bq, br) {
  var dq = aq - bq, dr = ar - br;
  return (Math.abs(dq) + Math.abs(dr) + Math.abs(dq + dr)) / 2;
}
function hexesInRange(q, r, range) {
  var out = [];
  for (var dq = -range; dq <= range; dq++) {
    for (var dr = Math.max(-range, -dq - range); dr <= Math.min(range, -dq + range); dr++) {
      out.push({ q: q + dq, r: r + dr });
    }
  }
  return out;
}
function playersOf(game) { return (game && game.players) || []; }
function citiesOf(game) { return (game && game.cities) || []; }
function unitsOf(game) { return (game && game.units) || []; }
function playerById(game, id) {
  var players = playersOf(game);
  for (var i = 0; i < players.length; i++) {
    if (String(players[i].id) === String(id)) return players[i];
  }
  return null;
}
function humanPlayer(game) {
  var players = playersOf(game);
  for (var i = 0; i < players.length; i++) {
    if (players[i].isHuman || players[i].human) return players[i];
  }
  if (game && game.humanId != null) return playerById(game, game.humanId);
  if (game && game.currentPlayerId != null && !game.aiTurn) {
    return playerById(game, game.currentPlayerId) || players[0] || null;
  }
  return players[0] || null;
}
function isCityState(player) {
  return !!(player && (player.isCityState || player.cityState || player.type === 'city_state'));
}
function majorPlayers(game) {
  return playersOf(game).filter(function (p) { return !isCityState(p) && !p.isBarbarian; });
}
function cityStatePlayers(game) { return playersOf(game).filter(isCityState); }
function playerCiv(player) {
  if (!player) return null;
  return civById(player.civId || player.civ || player.civilization) || player.civDef || null;
}
function playerName(player) {
  if (!player) return '未知文明';
  if (player.name) return player.name;
  var def = playerCiv(player);
  return def ? entryName(def) : str(player.id, '未知文明');
}
function leaderName(player) {
  if (!player) return '未知領袖';
  if (player.leader) return typeof player.leader === 'string' ? player.leader : entryName(player.leader);
  var def = playerCiv(player);
  return def && def.leader ? str(def.leader) : playerName(player);
}
function playerColor(player) {
  if (!player) return '#888888';
  if (player.color) return player.color;
  var def = playerCiv(player);
  return (def && def.color) || '#888888';
}
function playerIcon(player) {
  if (!player) return '🏳️';
  if (player.icon) return player.icon;
  var def = playerCiv(player);
  return (def && def.icon) || '🏳️';
}
function cityById(game, id) {
  var cities = citiesOf(game);
  for (var i = 0; i < cities.length; i++) {
    if (String(cities[i].id) === String(id)) return cities[i];
  }
  return null;
}
function unitById(game, id) {
  var units = unitsOf(game);
  for (var i = 0; i < units.length; i++) {
    if (String(units[i].id) === String(id)) return units[i];
  }
  return null;
}
function citiesOfPlayer(game, playerId) {
  return citiesOf(game).filter(function (c) { return String(c.ownerId) === String(playerId); });
}
function unitsOfPlayer(game, playerId) {
  return unitsOf(game).filter(function (u) { return String(u.ownerId) === String(playerId); });
}
function cityAt(game, q, r) {
  var cities = citiesOf(game);
  for (var i = 0; i < cities.length; i++) {
    if (int(cities[i].q) === q && int(cities[i].r) === r) return cities[i];
  }
  return null;
}
function unitsAt(game, q, r) {
  return unitsOf(game).filter(function (u) { return int(u.q) === q && int(u.r) === r; });
}
function capitalOf(game, playerId) {
  var cities = citiesOfPlayer(game, playerId);
  for (var i = 0; i < cities.length; i++) if (cities[i].isCapital || cities[i].capital) return cities[i];
  return cities[0] || null;
}
function hasTech(player, techId) {
  if (!player || !techId) return false;
  var techs = player.techs || player.researchedTechs || [];
  if (isArr(techs)) return techs.map(String).indexOf(String(techId)) >= 0;
  if (isObj(techs)) return !!techs[techId];
  return false;
}
function hasCivic(player, civicId) {
  if (!player || !civicId) return false;
  var civics = player.civics || player.researchedCivics || [];
  if (isArr(civics)) return civics.map(String).indexOf(String(civicId)) >= 0;
  if (isObj(civics)) return !!civics[civicId];
  return false;
}
function researchOf(player) {
  if (!player) return { id: null, progress: 0 };
  var r = player.research || player.currentTech || player.researching || null;
  if (typeof r === 'string') return { id: r, progress: num(player.researchProgress) };
  if (isObj(r)) return { id: r.id || r.techId || null, progress: num(r.progress) };
  return { id: player.researchId || null, progress: num(player.researchProgress) };
}
function civicResearchOf(player) {
  if (!player) return { id: null, progress: 0 };
  var r = player.civicResearch || player.currentCivic || player.researchingCivic || null;
  if (typeof r === 'string') return { id: r, progress: num(player.civicProgress) };
  if (isObj(r)) return { id: r.id || r.civicId || null, progress: num(r.progress) };
  return { id: player.civicId || null, progress: num(player.civicProgress) };
}
function relationBetween(game, aId, bId) {
  var fromApi = callApi('relation', null, game, aId, bId);
  if (fromApi != null) return fromApi;
  var a = playerById(game, aId);
  if (a && isObj(a.relations) && a.relations[bId] != null) return a.relations[bId];
  if (game && isObj(game.relations)) {
    var key1 = aId + ':' + bId, key2 = bId + ':' + aId;
    if (game.relations[key1] != null) return game.relations[key1];
    if (game.relations[key2] != null) return game.relations[key2];
  }
  return { attitude: 'neutral', score: 0, met: true, atWar: false };
}
function relationField(rel, field, fallback) {
  if (rel == null) return fallback;
  if (typeof rel === 'number') return field === 'score' ? rel : fallback;
  if (typeof rel === 'string') return field === 'attitude' ? rel : fallback;
  return rel[field] != null ? rel[field] : fallback;
}
function attitudeOf(rel) {
  if (relationField(rel, 'atWar', false) || relationField(rel, 'war', false)) return 'war';
  var att = relationField(rel, 'attitude', null);
  if (att && ATTITUDE_META[att]) return att;
  var score = num(relationField(rel, 'score', 0));
  if (score >= 60) return 'friendly';
  if (score >= 20) return 'neutral';
  if (score >= -20) return 'neutral';
  if (score >= -60) return 'unfriendly';
  return 'hostile';
}
function yearText(game) {
  if (!game) return '';
  if (game.year != null) {
    var y = int(game.year);
    return y < 0 ? '西元前 ' + Math.abs(y) + ' 年' : '西元 ' + y + ' 年';
  }
  var turn = int(game.turn, 1);
  var year = -4000 + turn * 40;
  return year < 0 ? '西元前 ' + Math.abs(year) + ' 年' : '西元 ' + year + ' 年';
}
function scoreOf(game, player) {
  if (!player) return 0;
  if (player.score != null) return int(player.score);
  var cities = citiesOfPlayer(game, player.id);
  var pop = cities.reduce(function (s, c) { return s + int(c.pop, 1); }, 0);
  var techs = isArr(player.techs) ? player.techs.length : Object.keys(player.techs || {}).length;
  var civics = isArr(player.civics) ? player.civics.length : Object.keys(player.civics || {}).length;
  return cities.length * 20 + pop * 2 + techs * 5 + civics * 3 +
    int(player.gold) / 50 + unitsOfPlayer(game, player.id).length * 2;
}
function militaryStrength(game, playerId) {
  return unitsOfPlayer(game, playerId).reduce(function (sum, u) {
    var def = unitDefById(u.type);
    return sum + num(u.strength != null ? u.strength : (def && def.strength));
  }, 0);
}

/* ====================== yields & tile evaluation ====================== */

function blankYields() {
  return { food: 0, production: 0, gold: 0, science: 0, culture: 0, faith: 0,
    housing: 0, amenities: 0, tourism: 0, power: 0 };
}
function addYields(target, source, scale) {
  if (!source) return target;
  scale = scale == null ? 1 : scale;
  Object.keys(YIELD_META).forEach(function (kind) {
    if (source[kind] != null) target[kind] = num(target[kind]) + num(source[kind]) * scale;
  });
  return target;
}
function tileBaseYields(tile) {
  if (!tile) return blankYields();
  if (isObj(tile.yields)) return addYields(blankYields(), tile.yields);
  var y = blankYields();
  switch (tile.terrain) {
    case 'grassland': y.food = 2; break;
    case 'plains': y.food = 1; y.production = 1; break;
    case 'desert': break;
    case 'tundra': y.food = 1; break;
    case 'snow': break;
    case 'coast': y.food = 1; y.gold = 1; break;
    case 'ocean': y.food = 1; break;
    case 'lake': y.food = 2; y.gold = 1; break;
    case 'hills': y.production = 1; break;
    case 'mountain': break;
    default: y.food = 1; break;
  }
  if (tile.hills && tile.terrain !== 'hills' && tile.terrain !== 'mountain') {
    y.production += 1;
    if (y.food > 0) y.food -= 1;
  }
  switch (tile.feature) {
    case 'forest': y.production += 1; break;
    case 'jungle': y.food += 1; break;
    case 'marsh': y.food += 1; break;
    case 'floodplains': y.food += 2; break;
    case 'oasis': y.food += 1; y.gold += 1; break;
    case 'reef': y.food += 1; y.production += 1; break;
    case 'volcanic': y.food += 1; y.production += 1; break;
    case 'geothermal': y.science += 1; break;
    default: break;
  }
  var res = RESOURCE_META[tile.resource];
  if (res) {
    if (res.kind === 'bonus') y.food += 1;
    if (res.kind === 'luxury') y.gold += 1;
    if (res.kind === 'strategic') y.production += 1;
  }
  switch (tile.improvement) {
    case 'farm': y.food += 1; break;
    case 'mine': y.production += 1; break;
    case 'quarry': y.production += 1; break;
    case 'pasture': y.food += 1; y.production += 1; break;
    case 'camp': y.food += 1; y.gold += 1; break;
    case 'plantation': y.food += 1; y.gold += 1; break;
    case 'fishing_boats': y.food += 1; break;
    case 'lumber_mill': y.production += 1; break;
    case 'seaside_resort': y.gold += 2; y.tourism += 2; break;
    default: break;
  }
  if (tile.river) y.gold += 0;
  if (tile.appeal != null && num(tile.appeal) >= 4) y.tourism += 0;
  return y;
}
function tileYieldScore(tile) {
  var y = tileBaseYields(tile);
  return y.food * 2 + y.production * 2 + y.gold + y.science * 2 +
    y.culture * 2 + y.faith + y.tourism;
}
function cityYieldsLocal(game, city) {
  var total = blankYields();
  total.food = 2; total.production = 1; total.gold = 1;
  total.science = 1; total.culture = 1;
  var owned = city.ownedTiles || city.tiles || [];
  var worked = [];
  if (isArr(owned) && owned.length) {
    worked = owned.map(function (ref) {
      if (isObj(ref) && ref.terrain) return ref;
      if (isObj(ref)) return tileAt(game, int(ref.q), int(ref.r));
      return null;
    }).filter(Boolean);
  } else {
    worked = hexesInRange(int(city.q), int(city.r), 1)
      .map(function (h) { return tileAt(game, h.q, h.r); })
      .filter(function (t) { return t && t.terrain !== 'mountain' && t.terrain !== 'ocean'; })
      .sort(function (a, b) { return tileYieldScore(b) - tileYieldScore(a); })
      .slice(0, Math.max(1, int(city.pop, 1)));
  }
  worked.forEach(function (tile) { addYields(total, tileBaseYields(tile)); });
  (city.buildings || []).forEach(function (bid) {
    var def = buildingById(isObj(bid) ? bid.id : bid);
    if (def && def.yields) addYields(total, def.yields);
  });
  (city.districts || []).forEach(function (did) {
    var id = isObj(did) ? (did.type || did.id) : did;
    if (id === 'campus') total.science += 2;
    if (id === 'holy_site') total.faith += 2;
    if (id === 'commercial_hub') total.gold += 3;
    if (id === 'harbor') { total.gold += 2; total.food += 1; }
    if (id === 'theater_square') total.culture += 2;
    if (id === 'industrial_zone') total.production += 2;
    if (id === 'encampment') total.production += 1;
    if (id === 'entertainment_complex') total.amenities += 1;
  });
  total.science += Math.floor(int(city.pop, 1) * 0.5);
  total.culture += Math.floor(int(city.pop, 1) * 0.3);
  total.housing = num(city.housing, 2 + (city.buildings || []).length);
  total.amenities = num(city.amenities, 1);
  return total;
}
function cityYieldsOf(game, city) {
  var fromApi = callApi('cityYields', null, game, city);
  if (isObj(fromApi)) return addYields(blankYields(), fromApi);
  if (city && isObj(city.yields)) return addYields(blankYields(), city.yields);
  return cityYieldsLocal(game, city);
}
function empireYields(game, playerId) {
  var total = blankYields();
  citiesOfPlayer(game, playerId).forEach(function (city) {
    addYields(total, cityYieldsOf(game, city));
  });
  var player = playerById(game, playerId);
  if (player) {
    var upkeep = unitsOfPlayer(game, playerId).reduce(function (sum, u) {
      var def = unitDefById(u.type);
      return sum + num(u.maintenance != null ? u.maintenance :
        (def && def.maintenance != null ? def.maintenance : (def && def.cost > 100 ? 2 : 0)));
    }, 0);
    total.gold -= upkeep;
    total.gold += num(player.goldPerTurnBonus);
    total.science += num(player.scienceBonus);
    total.culture += num(player.cultureBonus);
    total.faith += num(player.faithBonus);
  }
  return total;
}
function growthInfo(game, city) {
  var y = cityYieldsOf(game, city);
  var pop = int(city.pop, 1);
  var foodNeeded = num(city.foodNeeded, 15 + pop * 8 + Math.pow(pop, 1.5));
  var foodStored = num(city.foodStored != null ? city.foodStored : city.food);
  var surplus = y.food - pop * 2;
  var housing = num(city.housing, y.housing || 4);
  var housingFactor = 1;
  if (pop >= housing + 1) housingFactor = 0;
  else if (pop >= housing) housingFactor = 0.25;
  else if (pop >= housing - 1) housingFactor = 0.5;
  var effective = surplus * housingFactor;
  return {
    pop: pop, foodNeeded: Math.round(foodNeeded), foodStored: Math.round(foodStored),
    surplus: round1(surplus), effective: round1(effective),
    turns: effective > 0 ? Math.ceil((foodNeeded - foodStored) / effective) : Infinity,
    housing: housing, housingFactor: housingFactor,
    amenities: num(city.amenities, y.amenities || 1),
    amenityNeed: Math.floor(pop / 2)
  };
}
function amenityStatus(city, growth) {
  var diff = growth.amenities - growth.amenityNeed;
  if (diff >= 3) return { label: '歡欣鼓舞', icon: '😄', cls: 'kciv-good', effect: '產出 +20%，成長 +20%' };
  if (diff >= 1) return { label: '快樂', icon: '😊', cls: 'kciv-good', effect: '產出 +10%，成長 +10%' };
  if (diff >= 0) return { label: '滿意', icon: '😐', cls: '', effect: '無加成或懲罰' };
  if (diff >= -2) return { label: '不滿意', icon: '😟', cls: 'kciv-warn', effect: '產出 -10%，成長 -15%' };
  if (diff >= -4) return { label: '不快樂', icon: '😠', cls: 'kciv-bad', effect: '產出 -20%，成長 -30%，叛軍風險' };
  return { label: '暴動邊緣', icon: '🔥', cls: 'kciv-bad', effect: '產出 -30%，叛軍即將出現' };
}
function productionQueueOf(city) {
  var queue = city.productionQueue || city.queue || [];
  if (!isArr(queue)) queue = [queue];
  return queue.map(function (item) {
    if (typeof item === 'string') return { id: item, type: 'unit', progress: 0 };
    return item || {};
  });
}
function productionItemName(item) {
  if (!item) return '—';
  if (item.name) return item.name;
  var id = item.id || item.typeId || item.unitType || item.buildingId;
  var def = unitDefById(id) || buildingById(id) || districtById(id) || wonderById(id);
  return def ? entryName(def) : str(id, '未知項目');
}
function productionItemIcon(item) {
  if (!item) return '⚙️';
  if (item.icon) return item.icon;
  var id = item.id || item.typeId || item.unitType || item.buildingId;
  var unit = unitDefById(id);
  if (unit) return unit.icon || '🪖';
  if (buildingById(id)) return '🏛️';
  var district = districtById(id);
  if (district) return district.icon || '🏘️';
  if (wonderById(id)) return '⭐';
  if (item.type === 'project') return '📋';
  return '⚙️';
}
function productionItemCost(item) {
  if (!item) return 0;
  if (item.cost != null) return num(item.cost);
  var id = item.id || item.typeId || item.unitType || item.buildingId;
  var def = unitDefById(id) || buildingById(id) || districtById(id) || wonderById(id);
  return def ? costOf(def) : 0;
}
function availableProductionLocal(game, city) {
  var player = playerById(game, city.ownerId);
  var items = [];
  dataUnits().forEach(function (unit) {
    if (unit.requiresTech && player && !hasTech(player, unit.requiresTech)) return;
    if (unit.requiresCivic && player && !hasCivic(player, unit.requiresCivic)) return;
    items.push({ id: unit.id, type: 'unit', name: entryName(unit),
      icon: unit.icon || '🪖', cost: costOf(unit),
      desc: (UNIT_CLASS_LABEL[unit.class] || unit.class || '') +
        (unit.strength ? '・戰鬥力 ' + unit.strength : '') +
        (unit.moves ? '・移動 ' + unit.moves : '') });
  });
  var built = (city.buildings || []).map(function (b) { return String(isObj(b) ? b.id : b); });
  dataBuildings().forEach(function (building) {
    if (built.indexOf(String(building.id)) >= 0) return;
    if (building.requiresTech && player && !hasTech(player, building.requiresTech)) return;
    var yieldText = building.yields ? Object.keys(building.yields).map(function (k) {
      return (YIELD_META[k] ? YIELD_META[k].icon : k) + '+' + building.yields[k];
    }).join(' ') : '';
    items.push({ id: building.id, type: 'building', name: entryName(building),
      icon: '🏛️', cost: costOf(building), desc: yieldText || str(building.desc) });
  });
  var districts = (city.districts || []).map(function (d) {
    return String(isObj(d) ? (d.type || d.id) : d);
  });
  dataDistricts().forEach(function (district) {
    if (districts.indexOf(String(district.id)) >= 0) return;
    items.push({ id: district.id, type: 'district', name: entryName(district),
      icon: district.icon || '🏘️', cost: costOf(district) || 54,
      desc: str(district.desc, '區域（需選擇放置格子）') });
  });
  dataWonders().forEach(function (wonder) {
    var builtElsewhere = citiesOf(game).some(function (c) {
      return (c.wonders || []).map(String).indexOf(String(wonder.id)) >= 0;
    });
    if (builtElsewhere) return;
    items.push({ id: wonder.id, type: 'wonder', name: entryName(wonder),
      icon: '⭐', cost: costOf(wonder), desc: str(wonder.effect || wonder.desc) });
  });
  items.push({ id: 'research_grants', type: 'project', name: '研究補助', icon: '🔬',
    cost: 60, desc: '將生產力轉換為科技。' });
  items.push({ id: 'theater_festival', type: 'project', name: '劇院節慶', icon: '🎭',
    cost: 60, desc: '將生產力轉換為文化。' });
  items.push({ id: 'holy_site_prayers', type: 'project', name: '聖地祈禱', icon: '🕊️',
    cost: 60, desc: '將生產力轉換為信仰。' });
  return items;
}
function availableProductionOf(game, city) {
  var fromApi = callApi('availableProduction', null, game, city);
  if (isArr(fromApi) && fromApi.length) {
    return fromApi.map(function (item) {
      if (typeof item === 'string') {
        return { id: item, type: 'unit', name: productionItemName({ id: item }),
          icon: productionItemIcon({ id: item }),
          cost: productionItemCost({ id: item }), desc: '' };
      }
      return item;
    });
  }
  return availableProductionLocal(game, city);
}

/* ====================== fallback game creation ====================== */

function fallbackGenerateMap(width, height, seed, mapType) {
  var rng = makeRng(seed);
  var tiles = [];
  var landRatio = mapType === 'archipelago' ? 0.32 :
    mapType === 'pangaea' ? 0.55 : mapType === 'inland_sea' ? 0.62 : 0.45;
  var centers = [];
  var centerCount = mapType === 'pangaea' ? 3 : mapType === 'archipelago' ? 14 : 6;
  for (var c = 0; c < centerCount; c++) {
    centers.push({ q: 4 + rng() * (width - 8), r: 3 + rng() * (height - 6),
      radius: (mapType === 'archipelago' ? 3 : 7) + rng() * 6 });
  }
  if (mapType === 'inland_sea') {
    centers = [{ q: width / 2, r: height / 2, radius: Math.max(width, height) }];
  }
  var resources = Object.keys(RESOURCE_META);
  for (var r = 0; r < height; r++) {
    for (var q = 0; q < width; q++) {
      var elevation = 0;
      centers.forEach(function (center) {
        var d = Math.hypot(q - center.q, (r - center.r) * 1.2);
        elevation = Math.max(elevation, 1 - d / center.radius);
      });
      elevation += (rng() - 0.5) * 0.35;
      if (mapType === 'inland_sea') {
        var dc = Math.hypot(q - width / 2, (r - height / 2) * 1.3);
        elevation = dc / (Math.max(width, height) / 2) - 0.35 + (rng() - 0.5) * 0.2;
      }
      var edge = Math.min(q, r, width - 1 - q, height - 1 - r);
      if (edge <= 1) elevation -= 0.5;
      var isLand = elevation > (1 - landRatio) * 0.55;
      var lat = Math.abs(r - height / 2) / (height / 2);
      var terrain, feature = null, resource = null;
      if (!isLand) {
        terrain = elevation > -0.05 ? 'coast' : 'ocean';
        if (lat > 0.92 && rng() < 0.6) feature = 'ice';
        else if (terrain === 'coast' && rng() < 0.08) feature = 'reef';
        if (terrain === 'coast' && rng() < 0.1) resource = pick(rng, ['fish', 'crab', 'pearls']);
      } else if (elevation > 0.82 && rng() < 0.7) {
        terrain = 'mountain';
      } else if (lat > 0.88) {
        terrain = rng() < 0.5 ? 'snow' : 'tundra';
      } else if (lat > 0.72) {
        terrain = 'tundra';
        if (rng() < 0.3) feature = 'forest';
      } else if (lat < 0.22 && rng() < 0.35) {
        terrain = 'desert';
        if (rng() < 0.05) feature = 'oasis';
      } else {
        terrain = rng() < 0.55 ? 'grassland' : 'plains';
        var f = rng();
        if (lat < 0.3 && f < 0.22) feature = 'jungle';
        else if (f < 0.3) feature = 'forest';
        else if (f < 0.34) feature = 'marsh';
      }
      var hills = isLand && terrain !== 'mountain' && rng() < 0.18;
      if (isLand && terrain !== 'mountain' && rng() < 0.14) {
        resource = pick(rng, resources);
      }
      tiles.push({
        q: q, r: r, terrain: terrain, feature: feature, resource: resource,
        hills: hills, river: isLand && rng() < 0.07, improvement: null,
        ownerId: null, cityId: null, district: null, appeal: int(rng() * 6) - 1,
        continent: elevation > 0.3 ? 1 : 0
      });
    }
  }
  return { width: width, height: height, tiles: tiles, type: mapType || 'continents' };
}
function findStartTiles(map, count, rng) {
  var land = map.tiles.filter(function (t) {
    return t.terrain !== 'ocean' && t.terrain !== 'coast' &&
      t.terrain !== 'mountain' && t.terrain !== 'snow';
  }).sort(function (a, b) { return tileYieldScore(b) - tileYieldScore(a); });
  var starts = [];
  var pool = shuffle(rng, land.slice(0, Math.max(60, land.length / 3)));
  for (var i = 0; i < pool.length && starts.length < count; i++) {
    var tile = pool[i];
    var far = starts.every(function (s) {
      return hexDistance(tile.q, tile.r, s.q, s.r) >= 9;
    });
    if (far) starts.push(tile);
  }
  while (starts.length < count && land.length) {
    starts.push(land[Math.floor(rng() * land.length)]);
  }
  return starts;
}
function fallbackCreateGame(opts) {
  opts = opts || {};
  var size = MAP_SIZES.filter(function (s) { return s.id === opts.mapSize; })[0] || MAP_SIZES[3];
  var width = clamp(int(opts.width, Math.min(size.width, 64)), 24, 120);
  var height = clamp(int(opts.height, Math.min(size.height, 42)), 18, 80);
  var seed = opts.seed != null && opts.seed !== '' ? opts.seed : String(Date.now());
  var rng = makeRng(seed);
  var map = fallbackGenerateMap(width, height, seed, opts.mapType || 'continents');
  var civs = dataCivs();
  var humanCiv = civById(opts.civId) || civs[0];
  var aiCount = clamp(int(opts.numAI, size.ai), 0, 15);
  var csCount = clamp(int(opts.numCityStates, size.cs), 0, 24);
  var others = shuffle(rng, civs.filter(function (c) { return c.id !== humanCiv.id; }));
  var starts = findStartTiles(map, 1 + aiCount + csCount, rng);
  var players = [], cities = [], units = [];
  function makePlayer(id, def, isHuman, isCS, start) {
    var player = {
      id: id, civId: def.id, name: entryName(def), leader: def.leader || entryName(def),
      icon: def.icon || '🏳️', color: def.color || '#888888',
      isHuman: !!isHuman, isCityState: !!isCS,
      gold: 50, faith: 0, science: 0, culture: 0,
      techs: [], civics: [], research: null, civicResearch: null,
      government: 'chiefdom', policies: [], relations: {}, envoys: {},
      influence: 0, greatPeoplePoints: {}, score: 0,
      pantheon: null, religion: null, tradeRoutes: []
    };
    players.push(player);
    if (start) {
      var cityNames = def.cities || [entryName(def) + '城'];
      var city = {
        id: uid('city'), ownerId: id, name: cityNames[0],
        q: start.q, r: start.r, pop: 1, isCapital: true, capital: true,
        hp: 100, maxHp: 100, foodStored: 0, productionQueue: [],
        buildings: [], districts: [], wonders: [], housing: 4, amenities: 1,
        focus: 'balanced', originalOwnerId: id
      };
      cities.push(city);
      start.ownerId = id; start.cityId = city.id;
      hexesInRange(start.q, start.r, 1).forEach(function (h) {
        var t = tileAt({ map: map }, h.q, h.r);
        if (t && !t.ownerId) t.ownerId = id;
      });
      units.push({ id: uid('unit'), ownerId: id, type: 'warrior',
        q: start.q, r: start.r, hp: 100, moves: 2, maxMoves: 2, xp: 0,
        level: 1, promotions: [], fortified: false });
      if (isHuman) {
        var near = hexNeighbors(start.q, start.r)
          .map(function (h) { return tileAt({ map: map }, h.q, h.r); })
          .filter(function (t) { return t && t.terrain !== 'ocean' && t.terrain !== 'mountain'; })[0];
        if (near) {
          units.push({ id: uid('unit'), ownerId: id, type: 'settler',
            q: near.q, r: near.r, hp: 100, moves: 2, maxMoves: 2, xp: 0,
            level: 1, promotions: [] });
        }
      }
    }
    return player;
  }
  makePlayer('player-0', humanCiv, true, false, starts[0]);
  for (var i = 0; i < aiCount; i++) {
    var def = others[i % others.length] || humanCiv;
    makePlayer('player-' + (i + 1), def, false, false, starts[1 + i]);
  }
  var csDefs = shuffle(rng, dataCityStates());
  for (var j = 0; j < csCount; j++) {
    var csDef = csDefs[j % csDefs.length];
    var csPlayer = makePlayer('cs-' + j, {
      id: csDef.id, name: entryName(csDef), leader: entryName(csDef),
      icon: (CITY_STATE_TYPES[csDef.type] || {}).icon || '🏙️',
      color: (CITY_STATE_TYPES[csDef.type] || {}).color || '#9db4c8',
      cities: [entryName(csDef)]
    }, false, true, starts[1 + aiCount + j]);
    csPlayer.cityStateType = csDef.type;
    csPlayer.quest = null;
  }
  players.forEach(function (p) {
    players.forEach(function (other) {
      if (p.id !== other.id) {
        p.relations[other.id] = { attitude: 'neutral', score: 0, met: false, atWar: false };
      }
    });
  });
  return {
    turn: 1, year: -4000, eraIndex: 0, map: map, players: players,
    cities: cities, units: units, humanId: 'player-0',
    log: [{ turn: 1, type: 'info', text: '你的文明在遠古時代誕生了。建立城市、探索世界、邁向勝利！' }],
    settings: opts, winner: null, history: [], wondersBuilt: {},
    religions: [], deals: [], wars: []
  };
}
function createGameGuarded(opts) {
  var game = callApi('createGame', null, opts);
  if (game && (game.map || game.players)) return game;
  if (hasApi('generateMap') && !game) {
    /* core map generator exists but createGame missing: still fallback shell */
  }
  return fallbackCreateGame(opts);
}

/* ====================== embedded critical styles ====================== */
/* css/civ.css carries the same rules expanded; this embedded copy keeps the
   app fully styled even when the stylesheet is not linked by index.html. */
var KCIV_CSS = [
'.kciv-root{position:absolute;inset:0;display:flex;flex-direction:column;background:#10141e;color:#e8ecf4;font:13px/1.5 "Noto Sans TC","PingFang TC","Microsoft JhengHei",system-ui,sans-serif;overflow:hidden;outline:none}',
'.kciv-root *{box-sizing:border-box}',
'.kciv-root button{font:inherit;color:inherit}',
'.kciv-root ::-webkit-scrollbar{width:9px;height:9px}',
'.kciv-root ::-webkit-scrollbar-thumb{background:#39435c;border-radius:5px}',
'.kciv-root ::-webkit-scrollbar-track{background:transparent}',
'.kciv-btn{background:#232a3a;border:1px solid #39435c;border-radius:6px;padding:5px 11px;cursor:pointer;white-space:nowrap;display:inline-flex;align-items:center;gap:5px}',
'.kciv-btn:hover{background:#2c3550;border-color:#4d5b80}',
'.kciv-btn:active{transform:translateY(1px)}',
'.kciv-btn:disabled{opacity:.45;cursor:not-allowed;transform:none}',
'.kciv-btn.kciv-primary{background:#8a5a12;border-color:#c98a1e;color:#fff7e6;font-weight:700}',
'.kciv-btn.kciv-primary:hover{background:#a56c16}',
'.kciv-btn.kciv-danger{background:#5c2222;border-color:#8c3a3a}',
'.kciv-btn.kciv-danger:hover{background:#722b2b}',
'.kciv-btn.kciv-on{background:#b97a14;border-color:#f5b942;color:#fff;box-shadow:0 0 0 1px #f5b942 inset}',
'.kciv-btn.kciv-ghost{background:transparent;border-color:transparent}',
'.kciv-btn.kciv-ghost:hover{background:#232a3a}',
'.kciv-btn.kciv-small{padding:2px 8px;font-size:12px}',
'.kciv-btn.kciv-big{padding:10px 22px;font-size:16px;border-radius:8px}',
'.kciv-btn-icon{font-size:15px}',
'.kciv-input,.kciv-select,.kciv-textarea{font:inherit;color:#e8ecf4;background:#0d1119;border:1px solid #39435c;border-radius:6px;padding:5px 8px}',
'.kciv-input:focus,.kciv-select:focus,.kciv-textarea:focus{outline:1px solid #f5b942;border-color:#f5b942}',
'.kciv-textarea{width:100%;min-height:110px;resize:vertical;font-family:ui-monospace,monospace;font-size:11px}',
'.kciv-range{accent-color:#f5b942}',
'.kciv-chip{display:inline-flex;align-items:center;gap:3px;background:#1b2233;border:1px solid #39435c;border-radius:20px;padding:1px 9px;font-size:12px;white-space:nowrap}',
'.kciv-badge{display:inline-block;background:#39435c;border-radius:10px;padding:0 7px;font-size:11px;line-height:1.6}',
'.kciv-badge-count{background:#a83232;color:#fff;font-weight:700}',
'.kciv-badge-gold{background:#8a5a12;color:#ffe9b8}',
'.kciv-badge-good{background:#1e5c3a;color:#b8f0d0}',
'.kciv-badge-bad{background:#6d1f14;color:#ffc9c0}',
'.kciv-note{color:#93a0ba;font-size:12px;margin:4px 0;line-height:1.6}',
'.kciv-empty{color:#93a0ba;text-align:center;padding:22px 12px;border:1px dashed #39435c;border-radius:8px;margin:8px 0}',
'.kciv-good{color:#57c98a}.kciv-warn{color:#f5b942}.kciv-bad{color:#ff7b72}',
'.kciv-sec-title{display:flex;align-items:center;justify-content:space-between;gap:8px;margin:14px 0 7px}',
'.kciv-sec-title h4{margin:0;font-size:12px;color:#f5c86b;letter-spacing:.12em}',
'.kciv-sec-title:first-child{margin-top:0}',
'.kciv-kv{display:flex;justify-content:space-between;gap:10px;padding:3px 2px;border-bottom:1px solid #1e2536}',
'.kciv-kv-k{color:#93a0ba}.kciv-kv-v{font-weight:600;text-align:right;font-variant-numeric:tabular-nums}',
'.kciv-bar-wrap{display:flex;align-items:center;gap:7px;flex:1;min-width:0}',
'.kciv-bar{height:10px;background:#0d1119;border:1px solid #39435c;border-radius:5px;overflow:hidden;flex:1;min-width:40px}',
'.kciv-bar i{display:block;height:100%;background:linear-gradient(90deg,#2e9e6b,#57c98a);transition:width .3s ease}',
'.kciv-bar.kciv-bar-gold i{background:linear-gradient(90deg,#c98a1e,#f5c542)}',
'.kciv-bar.kciv-bar-sci i{background:linear-gradient(90deg,#2e6fb8,#5aa9e6)}',
'.kciv-bar.kciv-bar-cul i{background:linear-gradient(90deg,#8c4fb8,#c678dd)}',
'.kciv-bar.kciv-bar-faith i{background:linear-gradient(90deg,#b8b0a0,#e8e3d5)}',
'.kciv-bar.kciv-bar-hp i{background:linear-gradient(90deg,#a83232,#e05f5f)}',
'.kciv-bar.kciv-bar-food i{background:linear-gradient(90deg,#5d9c4e,#8fce62)}',
'.kciv-bar-label{font-size:11px;color:#93a0ba;white-space:nowrap}',
'.kciv-labeled-bar{display:flex;align-items:center;gap:8px;margin:4px 0;font-size:12px}',
'.kciv-lb-label{flex:0 0 92px;color:#c8d2e4}',
'.kciv-lb-value{flex:0 0 auto;text-align:right;font-variant-numeric:tabular-nums}',
'.kciv-field{display:flex;align-items:center;gap:9px;margin:7px 0;flex-wrap:wrap}',
'.kciv-field-label{flex:0 0 118px;color:#c8d2e4;font-size:12px}',
'.kciv-field-hint{color:#93a0ba;font-size:11px;flex:1 1 100%;margin-left:127px}',
'.kciv-toggle{display:inline-flex;align-items:center;gap:6px;cursor:pointer;padding:3px 0}',
'.kciv-toggle input{accent-color:#f5b942;width:15px;height:15px}',
'.kciv-table{width:100%;border-collapse:collapse;font-variant-numeric:tabular-nums;font-size:12px}',
'.kciv-table th{text-align:left;color:#93a0ba;font-weight:600;padding:5px 6px;border-bottom:1px solid #39435c;white-space:nowrap}',
'.kciv-table td{padding:5px 6px;border-bottom:1px solid #1e2536;vertical-align:middle}',
'.kciv-table tr.kciv-row-click{cursor:pointer}',
'.kciv-table tr.kciv-row-click:hover td{background:#1b2233}',
'.kciv-table tr.kciv-row-on td{background:#2a2416}',
'.kciv-tabs{display:flex;gap:2px;border-bottom:1px solid #39435c;flex-wrap:wrap}',
'.kciv-tab{border:none;border-radius:6px 6px 0 0;background:transparent;padding:7px 13px;color:#93a0ba;cursor:pointer;position:relative}',
'.kciv-tab:hover{background:#1b2233;color:#e8ecf4}',
'.kciv-tab.kciv-on{background:#232a3a;color:#f5c86b;box-shadow:0 -2px 0 #f5b942 inset}',
'.kciv-card{background:#171d2b;border:1px solid #2a3349;border-radius:9px;padding:11px 13px}',
'.kciv-card h3{margin:0 0 5px;font-size:15px}',
'.kciv-card h4{margin:0 0 5px;font-size:13px;color:#f5c86b}',
'.kciv-grid{display:grid;gap:10px}',
'.kciv-grid-2{grid-template-columns:repeat(auto-fill,minmax(240px,1fr))}',
'.kciv-grid-3{grid-template-columns:repeat(auto-fill,minmax(190px,1fr))}',
'.kciv-grid-4{grid-template-columns:repeat(auto-fill,minmax(150px,1fr))}',
'.kciv-row{display:flex;align-items:center;gap:7px;flex-wrap:wrap}',
'.kciv-col{display:flex;flex-direction:column;gap:5px}',
'.kciv-spacer{flex:1}',
'.kciv-divider{border:none;border-top:1px solid #2a3349;margin:12px 0}',
'.kciv-stat{display:flex;align-items:center;gap:7px;background:#171d2b;border:1px solid #2a3349;border-radius:8px;padding:5px 11px}',
'.kciv-stat-icon{font-size:19px}',
'.kciv-stat-main{display:flex;flex-direction:column;line-height:1.15;gap:0}',
'.kciv-stat-value{font-size:15px;font-variant-numeric:tabular-nums}',
'.kciv-stat-label{font-size:10px;color:#93a0ba;letter-spacing:.08em}',
'.kciv-stat-sub{font-size:11px;color:#93a0ba}',
'.kciv-y-food{border-color:#3a5c2e}.kciv-y-prod{border-color:#7a5c2e}',
'.kciv-y-gold{border-color:#8a6a12}.kciv-y-sci{border-color:#2e5c8c}',
'.kciv-y-cul{border-color:#6a3a8c}.kciv-y-faith{border-color:#6a6555}',
/* setup screen */
'.kciv-setup{flex:1;overflow-y:auto;padding:26px 30px;background:radial-gradient(1100px 520px at 50% -10%,#2a3550 0%,#10141e 62%)}',
'.kciv-setup-inner{max-width:1060px;margin:0 auto}',
'.kciv-title{font-size:42px;margin:0;text-align:center;letter-spacing:.06em;color:#f5c86b;text-shadow:0 3px 18px rgba(245,185,66,.25)}',
'.kciv-subtitle{text-align:center;color:#93a0ba;margin:6px 0 22px;font-size:14px}',
'.kciv-setup-cols{display:grid;grid-template-columns:1fr 1.25fr;gap:18px;align-items:start}',
'@media (max-width:860px){.kciv-setup-cols{grid-template-columns:1fr}}',
'.kciv-civ-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(158px,1fr));gap:9px}',
'.kciv-civ-card{background:#171d2b;border:2px solid #2a3349;border-radius:10px;padding:11px;cursor:pointer;text-align:left;color:inherit;width:100%}',
'.kciv-civ-card:hover{border-color:#4d5b80;background:#1b2233}',
'.kciv-civ-card.kciv-on{border-color:#f5b942;background:#2a2416;box-shadow:0 0 0 1px #f5b942,0 6px 18px rgba(0,0,0,.4)}',
'.kciv-civ-icon{font-size:30px;line-height:1.1}',
'.kciv-civ-name{font-size:16px;font-weight:700;margin:3px 0 0}',
'.kciv-civ-leader{color:#93a0ba;font-size:12px}',
'.kciv-civ-ability{font-size:11px;color:#c8d2e4;margin-top:6px;line-height:1.55}',
'.kciv-option-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(128px,1fr));gap:7px;margin:6px 0}',
'.kciv-option{background:#171d2b;border:1px solid #2a3349;border-radius:8px;padding:8px 10px;cursor:pointer;text-align:left;color:inherit;width:100%}',
'.kciv-option:hover{border-color:#4d5b80}',
'.kciv-option.kciv-on{border-color:#f5b942;background:#2a2416}',
'.kciv-option b{display:block;font-size:13px}',
'.kciv-option span{font-size:11px;color:#93a0ba;line-height:1.45;display:block;margin-top:2px}',
/* main layout */
'.kciv-topbar{display:flex;align-items:center;gap:9px;padding:6px 10px;background:linear-gradient(180deg,#1e2536,#151b29);border-bottom:1px solid #39435c;flex:0 0 auto;flex-wrap:wrap;z-index:6}',
'.kciv-turnbox{display:flex;flex-direction:column;line-height:1.15}',
'.kciv-turnbox b{font-size:16px;color:#f5c86b}',
'.kciv-turnbox span{font-size:11px;color:#93a0ba}',
'.kciv-topbtns{display:flex;gap:4px;flex-wrap:wrap}',
'.kciv-topbtns .kciv-btn{padding:4px 9px;font-size:12px}',
'.kciv-main{flex:1;display:flex;min-height:0;position:relative}',
'.kciv-side{flex:0 0 318px;background:#141a28;border-right:1px solid #2a3349;display:flex;flex-direction:column;min-height:0;z-index:4}',
'.kciv-side-body{flex:1;overflow-y:auto;padding:11px 12px;min-height:0}',
'.kciv-mapwrap{flex:1;position:relative;min-width:0;background:#0a1a2a;overflow:hidden}',
'.kciv-map{position:absolute;inset:0;width:100%;height:100%;display:block;touch-action:none;cursor:grab}',
'.kciv-map.kciv-panning{cursor:grabbing}',
'.kciv-map.kciv-targeting{cursor:crosshair}',
'.kciv-hoverline{position:absolute;left:10px;bottom:10px;background:rgba(10,14,22,.9);border:1px solid #39435c;border-radius:7px;padding:5px 11px;font-size:12px;pointer-events:none;max-width:calc(100% - 260px);z-index:3}',
'.kciv-hoverline:empty{display:none}',
'.kciv-modebanner{position:absolute;left:50%;top:12px;transform:translateX(-50%);background:rgba(90,58,12,.94);border:1px solid #f5b942;color:#ffe9b8;border-radius:8px;padding:6px 16px;font-weight:700;z-index:4;pointer-events:none;max-width:92%;text-align:center}',
'.kciv-minimap-wrap{position:absolute;right:10px;bottom:10px;background:rgba(10,14,22,.92);border:1px solid #39435c;border-radius:9px;padding:5px;z-index:3}',
'.kciv-minimap{display:block;width:218px;height:136px;border-radius:5px;cursor:pointer}',
'.kciv-endturn{position:absolute;right:10px;bottom:160px;z-index:4;display:flex;flex-direction:column;gap:6px;align-items:flex-end}',
'.kciv-endturn-btn{font-size:17px;font-weight:800;padding:13px 26px;border-radius:11px;background:linear-gradient(180deg,#b97a14,#8a5a12);border:1px solid #f5b942;color:#fff7e6;cursor:pointer;box-shadow:0 6px 20px rgba(0,0,0,.45)}',
'.kciv-endturn-btn:hover{background:linear-gradient(180deg,#d18f1e,#a56c16)}',
'.kciv-endturn-btn.kciv-attention{background:linear-gradient(180deg,#a83232,#722222);border-color:#e07a5f;animation:kcivpulse 1.2s ease-in-out infinite}',
'@keyframes kcivpulse{0%,100%{box-shadow:0 0 0 0 rgba(224,95,95,.55)}50%{box-shadow:0 0 0 9px rgba(224,95,95,0)}}',
'.kciv-prompt{background:rgba(10,14,22,.94);border:1px solid #e07a5f;border-radius:8px;padding:7px 12px;font-size:12px;max-width:250px}',
'.kciv-notif-stack{position:absolute;left:10px;top:10px;display:flex;flex-direction:column;gap:6px;z-index:4;max-width:330px}',
'.kciv-notif{background:rgba(16,20,30,.94);border:1px solid #39435c;border-left:3px solid #f5b942;border-radius:7px;padding:7px 11px;font-size:12px;cursor:pointer;box-shadow:0 4px 14px rgba(0,0,0,.4)}',
'.kciv-notif.kciv-notif-war{border-left-color:#e05f5f}',
'.kciv-notif.kciv-notif-good{border-left-color:#57c98a}',
'.kciv-notif b{display:block;font-size:12px}',
'.kciv-log-entry{display:flex;gap:8px;padding:5px 4px;border-bottom:1px solid #1e2536;font-size:12px;align-items:flex-start}',
'.kciv-log-turn{flex:0 0 52px;color:#93a0ba;font-variant-numeric:tabular-nums}',
'.kciv-log-icon{flex:0 0 20px;text-align:center}',
/* unit & city panels */
'.kciv-portrait{display:flex;gap:11px;align-items:center;margin-bottom:8px}',
'.kciv-portrait-icon{font-size:40px;width:58px;height:58px;display:flex;align-items:center;justify-content:center;background:#1b2233;border:1px solid #39435c;border-radius:11px;flex:0 0 auto}',
'.kciv-portrait h3{margin:0;font-size:17px}',
'.kciv-portrait .kciv-sub{color:#93a0ba;font-size:12px}',
'.kciv-action-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(92px,1fr));gap:6px;margin:8px 0}',
'.kciv-action{display:flex;flex-direction:column;align-items:center;gap:2px;padding:8px 4px;background:#1b2233;border:1px solid #39435c;border-radius:8px;cursor:pointer;color:inherit;font-size:12px}',
'.kciv-action:hover{background:#232a3a;border-color:#4d5b80}',
'.kciv-action.kciv-on{border-color:#f5b942;background:#2a2416}',
'.kciv-action:disabled{opacity:.42;cursor:not-allowed}',
'.kciv-action .kciv-action-icon{font-size:19px}',
'.kciv-action .kciv-action-key{font-size:9px;color:#93a0ba;border:1px solid #39435c;border-radius:3px;padding:0 4px}',
'.kciv-prod-item{display:flex;gap:9px;align-items:center;width:100%;text-align:left;background:#171d2b;border:1px solid #2a3349;border-radius:8px;padding:7px 10px;cursor:pointer;color:inherit;margin:4px 0}',
'.kciv-prod-item:hover{border-color:#4d5b80;background:#1b2233}',
'.kciv-prod-item.kciv-on{border-color:#f5b942;background:#2a2416}',
'.kciv-prod-item:disabled{opacity:.45;cursor:not-allowed}',
'.kciv-prod-icon{font-size:22px;flex:0 0 30px;text-align:center}',
'.kciv-prod-main{flex:1;min-width:0}',
'.kciv-prod-name{font-weight:700;font-size:13px}',
'.kciv-prod-desc{font-size:11px;color:#93a0ba;line-height:1.45}',
'.kciv-prod-cost{text-align:right;font-size:11px;color:#c8d2e4;white-space:nowrap}',
'.kciv-queue-item{display:flex;align-items:center;gap:7px;background:#1b2233;border:1px solid #39435c;border-radius:7px;padding:5px 9px;margin:4px 0}',
'.kciv-queue-item .kciv-prod-main{flex:1}',
/* full-screen panels */
'.kciv-overlay{position:absolute;inset:0;background:rgba(8,11,18,.72);z-index:20;display:flex;align-items:stretch;justify-content:center}',
'.kciv-panel{flex:1;margin:14px;background:#121826;border:1px solid #39435c;border-radius:13px;display:flex;flex-direction:column;min-height:0;box-shadow:0 18px 50px rgba(0,0,0,.55);overflow:hidden}',
'.kciv-panel-head{display:flex;align-items:center;gap:10px;padding:11px 16px;border-bottom:1px solid #2a3349;background:linear-gradient(180deg,#1e2536,#171d2b);flex:0 0 auto;flex-wrap:wrap}',
'.kciv-panel-head h2{margin:0;font-size:19px;color:#f5c86b}',
'.kciv-panel-body{flex:1;overflow:auto;padding:15px 17px;min-height:0}',
'.kciv-dialog-wrap{align-items:center}',
'.kciv-dialog{flex:0 1 560px;margin:14px;max-height:calc(100% - 28px)}',
'.kciv-dialog-wide{flex-basis:760px}',
'.kciv-leader-hero{text-align:center;padding:8px 0 4px}',
'.kciv-leader-hero .kciv-leader-icon{font-size:64px;line-height:1.15}',
'.kciv-leader-hero h3{margin:4px 0 0;font-size:22px}',
'.kciv-quote{font-style:italic;color:#c8d2e4;background:#171d2b;border-left:3px solid #f5b942;border-radius:0 8px 8px 0;padding:10px 14px;margin:12px 0;line-height:1.7}',
/* tech / civics tree */
'.kciv-tree{display:flex;gap:14px;align-items:flex-start;overflow-x:auto;padding-bottom:10px}',
'.kciv-tree-era{flex:0 0 212px;display:flex;flex-direction:column;gap:8px}',
'.kciv-tree-era-head{text-align:center;font-weight:700;color:#f5c86b;background:#1b2233;border:1px solid #39435c;border-radius:8px;padding:6px 4px;position:sticky;top:0}',
'.kciv-node{background:#171d2b;border:1px solid #2a3349;border-radius:9px;padding:8px 10px;cursor:pointer;text-align:left;color:inherit;width:100%}',
'.kciv-node:hover{border-color:#4d5b80}',
'.kciv-node.kciv-done{border-color:#2e9e6b;background:#14251c}',
'.kciv-node.kciv-available{border-color:#5aa9e6;background:#16222f}',
'.kciv-node.kciv-current{border-color:#f5b942;background:#2a2416;box-shadow:0 0 0 1px #f5b942}',
'.kciv-node.kciv-locked{opacity:.52}',
'.kciv-node-name{font-weight:700;font-size:13px;display:flex;gap:5px;align-items:center}',
'.kciv-node-meta{font-size:11px;color:#93a0ba;margin-top:2px;line-height:1.5}',
'.kciv-node-unlocks{font-size:11px;color:#c8d2e4;margin-top:3px;line-height:1.5}',
/* government & policies */
'.kciv-slot-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(168px,1fr));gap:9px;margin:8px 0}',
'.kciv-slot{border:2px dashed #39435c;border-radius:9px;padding:9px;min-height:76px;background:#141a28}',
'.kciv-slot.kciv-slot-filled{border-style:solid;background:#1b2233}',
'.kciv-slot-type{font-size:11px;letter-spacing:.1em;color:#93a0ba;text-transform:uppercase}',
'.kciv-slot-military{border-color:#8c3a3a}.kciv-slot-economic{border-color:#8a6a12}',
'.kciv-slot-diplomatic{border-color:#2e6fb8}.kciv-slot-wildcard{border-color:#6a3a8c}',
'.kciv-policy-card{background:#171d2b;border:1px solid #2a3349;border-radius:8px;padding:8px 10px;cursor:pointer;text-align:left;color:inherit;width:100%}',
'.kciv-policy-card:hover{border-color:#4d5b80}',
'.kciv-policy-card.kciv-on{border-color:#f5b942;background:#2a2416}',
'.kciv-policy-card:disabled{opacity:.45;cursor:not-allowed}',
/* diplomacy */
'.kciv-leader-row{display:flex;gap:11px;align-items:center;width:100%;text-align:left;background:#171d2b;border:1px solid #2a3349;border-radius:10px;padding:10px 12px;cursor:pointer;color:inherit;margin:5px 0}',
'.kciv-leader-row:hover{border-color:#4d5b80}',
'.kciv-leader-row.kciv-on{border-color:#f5b942;background:#2a2416}',
'.kciv-att-ally{color:#57c98a}.kciv-att-friend{color:#8fce62}',
'.kciv-att-neutral{color:#c8d2e4}.kciv-att-unfriend{color:#f5b942}',
'.kciv-att-hostile{color:#e07a3a}.kciv-att-war{color:#ff7b72;font-weight:700}',
'.kciv-deal-side{flex:1;min-width:230px}',
'.kciv-deal-item{display:flex;align-items:center;gap:7px;background:#1b2233;border:1px solid #39435c;border-radius:7px;padding:6px 9px;margin:4px 0}',
/* charts & misc panels */
'.kciv-chart{width:100%;height:190px;display:block;background:#0d1119;border:1px solid #2a3349;border-radius:9px}',
'.kciv-legend{display:flex;gap:13px;flex-wrap:wrap;font-size:12px;margin:6px 0}',
'.kciv-legend i{width:11px;height:11px;border-radius:3px;display:inline-block;margin-right:4px;vertical-align:-1px}',
'.kciv-timeline{display:flex;gap:0;overflow-x:auto;padding:8px 0}',
'.kciv-timeline-era{flex:1 0 118px;text-align:center;padding:9px 5px;border-top:3px solid #39435c;position:relative}',
'.kciv-timeline-era.kciv-on{border-top-color:#f5b942;color:#f5c86b;font-weight:700}',
'.kciv-timeline-era.kciv-done{border-top-color:#2e9e6b}',
'.kciv-check-item{display:flex;gap:9px;align-items:flex-start;padding:7px 9px;border:1px solid #2a3349;border-radius:8px;margin:5px 0;background:#171d2b}',
'.kciv-check-item.kciv-done{opacity:.62}',
'.kciv-check-item.kciv-done .kciv-check-label{text-decoration:line-through}',
'.kciv-tip{display:flex;gap:10px;background:#171d2b;border:1px solid #2a3349;border-left:3px solid #5aa9e6;border-radius:8px;padding:10px 12px;margin:7px 0}',
'.kciv-tip-icon{font-size:22px;flex:0 0 auto}',
'.kciv-searchbar{display:flex;gap:8px;align-items:center;margin:0 0 12px;flex-wrap:wrap}',
'.kciv-searchbar .kciv-input{flex:1;min-width:200px}',
'.kciv-save-slot{display:flex;gap:10px;align-items:center;background:#171d2b;border:1px solid #2a3349;border-radius:9px;padding:10px 12px;margin:6px 0;flex-wrap:wrap}',
'.kciv-save-slot.kciv-filled{border-color:#4d5b80}',
'.kciv-brush-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(86px,1fr));gap:6px;margin:6px 0}',
'.kciv-brush{padding:7px 4px;font-size:12px;text-align:center}',
'.kciv-kbd{display:inline-block;background:#0d1119;border:1px solid #39435c;border-bottom-width:2px;border-radius:4px;padding:0 6px;font-family:ui-monospace,monospace;font-size:11px}',
'.kciv-victory-hero{text-align:center;padding:16px 0}',
'.kciv-victory-hero .kciv-victory-icon{font-size:76px;line-height:1.15}',
'.kciv-victory-hero h3{font-size:28px;margin:6px 0;color:#f5c86b}',
'.kciv-toast{position:absolute;left:50%;bottom:52px;transform:translateX(-50%);background:rgba(16,20,30,.95);border:1px solid #f5b942;color:#ffe9b8;border-radius:8px;padding:8px 18px;z-index:30;pointer-events:none;opacity:0;transition:opacity .25s ease;max-width:92%;text-align:center}',
'.kciv-toast.kciv-show{opacity:1}',
'@media (max-width:900px){.kciv-side{flex-basis:252px}.kciv-minimap{width:150px;height:94px}.kciv-endturn{bottom:118px}.kciv-hoverline{max-width:calc(100% - 180px)}}',
'@media (max-width:640px){.kciv-side{display:none}.kciv-side.kciv-side-open{display:flex;position:absolute;left:0;top:0;bottom:0;width:82%;z-index:15}.kciv-title{font-size:30px}.kciv-setup{padding:16px}}'
];
var styleInjected = false;
function injectStyles() {
  if (styleInjected || typeof document === 'undefined') return;
  styleInjected = true;
  if (document.getElementById && document.getElementById('kciv-styles')) return;
  var style = document.createElement('style');
  style.id = 'kciv-styles';
  style.textContent = KCIV_CSS.join('\n');
  (document.head || document.documentElement).appendChild(style);
}
civ._uiCss = KCIV_CSS;

/* ====================== per-window state ====================== */

var DEFAULT_SETTINGS = {
  showYields: true, showGrid: false, animations: true, autosave: true,
  showMinimap: true, confirmEndTurn: false, observer: false,
  observerSpeed: 1200, soundHints: false, compactSide: false
};
function loadSettings() {
  var saved = storageGet('civ-ui-settings');
  var settings = Object.assign({}, DEFAULT_SETTINGS);
  if (isObj(saved)) Object.assign(settings, saved);
  return settings;
}
function saveSettings(st) { storageSet('civ-ui-settings', st.settings); }
function newState(win, args) {
  return {
    win: win, args: args || {}, root: null, game: null,
    screen: 'setup', setup: defaultSetup(),
    camera: { x: 0, y: 0, zoom: 1, hexSize: 30 },
    selUnitId: null, selCityId: null, selTile: null, hoverTile: null,
    sideTab: 'selection', panel: null, panelData: {},
    mode: null, modeData: null,
    settings: loadSettings(),
    notifications: [], logFilter: 'all', logSearch: '',
    deal: null, diploTargetId: null,
    techSearch: '', civicSearch: '', pediaSearch: '', pediaCategory: 'all',
    prodFilter: 'all', prodSearch: '',
    editor: null, observerTimer: null, rafId: null, dirty: true,
    dragging: null, keysDown: {}, tutorialDone: storageGet('civ-tutorial') || {},
    history: [], metLeaders: {}, seenWonders: {}, lastEraIndex: 0,
    toastTimer: null, destroyed: false, promptsCache: []
  };
}
function defaultSetup() {
  var civs = dataCivs();
  return {
    civId: civs.length ? civs[0].id : 'kavalan',
    mapType: 'continents', mapSize: 'standard',
    difficulty: 'prince', speed: 'standard',
    numAI: 7, numCityStates: 12,
    victories: { science: true, culture: true, domination: true,
      religion: true, diplomatic: true, score: true },
    seed: '', barbarians: true, tribalVillages: true,
    legendaryStart: false, abundantResources: false
  };
}
function human(st) { return st.game ? humanPlayer(st.game) : null; }
function selUnit(st) {
  return st.game && st.selUnitId != null ? unitById(st.game, st.selUnitId) : null;
}
function selCity(st) {
  return st.game && st.selCityId != null ? cityById(st.game, st.selCityId) : null;
}
function addLog(st, type, text) {
  if (!st.game) return;
  if (!isArr(st.game.log)) st.game.log = [];
  st.game.log.push({ turn: int(st.game.turn, 1), type: type || 'info', text: text });
  if (st.game.log.length > 600) st.game.log.splice(0, st.game.log.length - 600);
}
var LOG_ICONS = {
  info: 'ℹ️', war: '⚔️', peace: '🕊️', city: '🏙️', tech: '🔬', civic: '🎭',
  religion: '🕊️', wonder: '⭐', great: '🌟', diplomacy: '🤝', trade: '🐫',
  combat: '💥', era: '📜', victory: '🏆', warning: '⚠️', quest: '❗'
};
function pushNotification(st, title, body, kind, action) {
  var notif = { id: uid('notif'), title: title, body: body || '',
    kind: kind || 'info', turn: st.game ? int(st.game.turn, 1) : 0, action: action || null };
  st.notifications.unshift(notif);
  if (st.notifications.length > 30) st.notifications.length = 30;
  addLog(st, kind || 'info', title + (body ? '：' + body : ''));
  renderNotifications(st);
  return notif;
}
function toast(st, text) {
  if (!st.toastEl) return;
  st.toastEl.textContent = text;
  st.toastEl.className = 'kciv-toast kciv-show';
  if (st.toastTimer) clearTimeout(st.toastTimer);
  st.toastTimer = setTimeout(function () {
    if (st.toastEl) st.toastEl.className = 'kciv-toast';
  }, 2600);
}
function markTutorial(st, stepId) {
  if (!st.tutorialDone[stepId]) {
    st.tutorialDone[stepId] = true;
    storageSet('civ-tutorial', st.tutorialDone);
  }
}
function snapshotHistory(st) {
  if (!st.game) return;
  var player = human(st);
  if (!player) return;
  var y = empireYields(st.game, player.id);
  var entry = {
    turn: int(st.game.turn, 1),
    science: round1(y.science), culture: round1(y.culture),
    gold: int(player.gold), goldPerTurn: round1(y.gold),
    faith: int(player.faith), military: int(militaryStrength(st.game, player.id)),
    score: int(scoreOf(st.game, player)),
    cities: citiesOfPlayer(st.game, player.id).length,
    population: citiesOfPlayer(st.game, player.id)
      .reduce(function (s, c) { return s + int(c.pop, 1); }, 0)
  };
  var last = st.history[st.history.length - 1];
  if (last && last.turn === entry.turn) st.history[st.history.length - 1] = entry;
  else st.history.push(entry);
  if (st.history.length > 600) st.history.shift();
}
function historyOf(st) {
  if (st.game && isArr(st.game.history) && st.game.history.length > 1) {
    return st.game.history;
  }
  return st.history;
}

/* ====================== prompts (end-turn blockers) ====================== */

function computePrompts(st) {
  var prompts = [];
  if (!st.game) return prompts;
  var player = human(st);
  if (!player) return prompts;
  if (st.game.winner) return prompts;
  var research = researchOf(player);
  if (!research.id) {
    prompts.push({ id: 'research', icon: '🔬', label: '選擇研究科技',
      action: function () { openPanel(st, 'tech'); } });
  }
  var civic = civicResearchOf(player);
  if (!civic.id) {
    prompts.push({ id: 'civic', icon: '🎭', label: '選擇研究市政',
      action: function () { openPanel(st, 'civics'); } });
  }
  citiesOfPlayer(st.game, player.id).forEach(function (city) {
    if (!productionQueueOf(city).length) {
      prompts.push({ id: 'prod-' + city.id, icon: '⚙️',
        label: city.name + ' 需要生產項目',
        action: function () { selectCity(st, city.id, true); } });
    }
  });
  var idleUnits = unitsOfPlayer(st.game, player.id).filter(function (u) {
    return num(u.moves) > 0 && !u.fortified && !u.sleeping && !u.skipped;
  });
  if (idleUnits.length && !st.settings.observer) {
    prompts.push({ id: 'units', icon: '🪖',
      label: idleUnits.length + ' 個單位尚未行動',
      soft: true,
      action: function () { cycleUnits(st); } });
  }
  if (player.pendingGovernment || player.governmentChangeAvailable) {
    prompts.push({ id: 'gov', icon: '🏛️', label: '可更換政府與政策',
      soft: true, action: function () { openPanel(st, 'government'); } });
  }
  if (player.pendingPantheon) {
    prompts.push({ id: 'pantheon', icon: '🕊️', label: '選擇萬神殿信仰',
      action: function () { openPantheonDialog(st); } });
  }
  if (player.pendingReligion) {
    prompts.push({ id: 'religion', icon: '✝️', label: '創立宗教',
      action: function () { openReligionDialog(st); } });
  }
  if (player.pendingPromotion) {
    prompts.push({ id: 'promo', icon: '⬆️', label: '單位可晉升', soft: true,
      action: function () { cycleUnits(st); } });
  }
  st.promptsCache = prompts;
  return prompts;
}
function hardPrompts(st) {
  return computePrompts(st).filter(function (p) { return !p.soft; });
}

/* ====================== setup screen ====================== */

function renderSetup(st) {
  st.screen = 'setup';
  clear(st.root);
  var wrap = el('div', 'kciv-setup');
  var inner = el('div', 'kciv-setup-inner');
  add(inner, el('h1', 'kciv-title', '🏰 WhiskyBoss 文明'));
  add(inner, el('p', 'kciv-subtitle',
    '從遠古時代的拓荒者，到星際殖民的領袖 — 建立經得起時間考驗的帝國。'));
  var cols = el('div', 'kciv-setup-cols');
  add(cols, setupOptionsColumn(st), setupCivColumn(st));
  add(inner, cols);
  add(inner, setupFooter(st));
  add(wrap, inner);
  add(st.root, wrap);
  add(st.root, st.toastEl);
}
function setupOptionsColumn(st) {
  var col = colEl();
  var card = cardEl();
  add(card, sectionTitle('🗺️ 世界設定'));
  add(card, el('div', 'kciv-note', '地圖類型'));
  var typeGrid = el('div', 'kciv-option-grid');
  MAP_TYPES.forEach(function (type) {
    var opt = btn('', 'kciv-option' + (st.setup.mapType === type.id ? ' kciv-on' : ''),
      function () { st.setup.mapType = type.id; renderSetup(st); });
    add(opt, el('b', null, type.icon + ' ' + type.label), el('span', null, type.desc));
    add(typeGrid, opt);
  });
  add(card, typeGrid);
  add(card, el('div', 'kciv-note', '地圖大小'));
  var sizeGrid = el('div', 'kciv-option-grid');
  MAP_SIZES.forEach(function (size) {
    var opt = btn('', 'kciv-option' + (st.setup.mapSize === size.id ? ' kciv-on' : ''),
      function () {
        st.setup.mapSize = size.id;
        st.setup.numAI = size.ai;
        st.setup.numCityStates = size.cs;
        renderSetup(st);
      });
    add(opt, el('b', null, size.label),
      el('span', null, size.width + '×' + size.height + '・AI ' + size.ai + '・城邦 ' + size.cs));
    add(sizeGrid, opt);
  });
  add(card, sizeGrid);
  add(card, fieldRow('AI 文明數量',
    selectEl(rangeOptions(0, 15, ' 個'), st.setup.numAI, function (v) {
      st.setup.numAI = int(v);
    })));
  add(card, fieldRow('城邦數量',
    selectEl(rangeOptions(0, 24, ' 個'), st.setup.numCityStates, function (v) {
      st.setup.numCityStates = int(v);
    })));
  add(card, divider());
  add(card, sectionTitle('🎚️ 難度與速度'));
  add(card, fieldRow('難度',
    selectEl(DIFFICULTIES.map(function (d) {
      return { value: d.id, label: d.label + ' — ' + d.desc };
    }), st.setup.difficulty, function (v) { st.setup.difficulty = v; })));
  add(card, fieldRow('遊戲速度',
    selectEl(SPEEDS.map(function (s) {
      return { value: s.id, label: s.label + ' — ' + s.desc };
    }), st.setup.speed, function (v) { st.setup.speed = v; })));
  var seedInput = textInput(st.setup.seed, '留空 = 隨機種子');
  on(seedInput, 'input', function () { st.setup.seed = seedInput.value.trim(); });
  var seedRow = rowEl();
  add(seedRow, seedInput, btn('🎲 隨機', 'kciv-small', function () {
    st.setup.seed = String(Math.floor(Math.random() * 1e9));
    renderSetup(st);
  }));
  add(card, fieldRow('地圖種子', seedRow, '相同種子 + 相同設定會產生相同地圖（核心支援時）。'));
  add(card, divider());
  add(card, sectionTitle('🏆 勝利條件'));
  Object.keys(VICTORY_META).forEach(function (key) {
    var meta = VICTORY_META[key];
    add(card, toggleEl(st.setup.victories[key],
      meta.icon + ' ' + meta.label + ' — ' + meta.desc,
      function (checked) { st.setup.victories[key] = checked; }));
  });
  add(card, divider());
  add(card, sectionTitle('⚙️ 其他選項'));
  add(card, toggleEl(st.setup.barbarians, '蠻族營地', function (v) { st.setup.barbarians = v; }));
  add(card, toggleEl(st.setup.tribalVillages, '部落村莊（探索獎勵）',
    function (v) { st.setup.tribalVillages = v; }));
  add(card, toggleEl(st.setup.legendaryStart, '傳奇開局（首都周邊資源豐富）',
    function (v) { st.setup.legendaryStart = v; }));
  add(card, toggleEl(st.setup.abundantResources, '資源豐富', function (v) {
    st.setup.abundantResources = v;
  }));
  add(col, card);
  return col;
}
function rangeOptions(min, max, suffix) {
  var options = [];
  for (var i = min; i <= max; i++) options.push({ value: i, label: i + (suffix || '') });
  return options;
}
function setupCivColumn(st) {
  var col = colEl();
  var card = cardEl();
  add(card, sectionTitle('👑 選擇你的文明'));
  var civs = dataCivs();
  var grid = el('div', 'kciv-civ-grid');
  civs.forEach(function (def) {
    var cardBtn = btn('', 'kciv-civ-card' + (String(st.setup.civId) === String(def.id) ? ' kciv-on' : ''),
      function () { st.setup.civId = def.id; renderSetup(st); });
    cardBtn.style.borderTop = '4px solid ' + (def.color || '#888');
    add(cardBtn, el('div', 'kciv-civ-icon', def.icon || '🏳️'));
    add(cardBtn, el('div', 'kciv-civ-name', entryName(def)));
    add(cardBtn, el('div', 'kciv-civ-leader', '領袖：' + str(def.leader, '—')));
    if (def.ability) add(cardBtn, el('div', 'kciv-civ-ability', def.ability));
    if (def.uniqueUnit) add(cardBtn, chip('獨特單位：' + describeUnlock(def.uniqueUnit)));
    if (def.uniqueBuilding) add(cardBtn, chip('獨特建築：' + describeUnlock(def.uniqueBuilding)));
    if (def.uniqueDistrict) add(cardBtn, chip('獨特區域：' + describeUnlock(def.uniqueDistrict)));
    add(grid, cardBtn);
  });
  add(card, grid);
  var chosen = civById(st.setup.civId);
  if (chosen) {
    add(card, divider());
    var detail = el('div', 'kciv-card');
    add(detail, el('h3', null, (chosen.icon || '🏳️') + ' ' + entryName(chosen) +
      ' — ' + str(chosen.leader)));
    if (chosen.ability) add(detail, kvRow('文明能力', chosen.ability));
    if (chosen.leaderAbility) add(detail, kvRow('領袖能力', chosen.leaderAbility));
    if (chosen.agenda) add(detail, kvRow('AI 議程', chosen.agenda));
    if (chosen.capital) add(detail, kvRow('首都', chosen.capital));
    if (chosen.cities) add(detail, kvRow('城市名單', chosen.cities.join('、')));
    add(card, detail);
  }
  add(col, card);
  return col;
}
function setupFooter(st) {
  var footer = colEl();
  footer.style.marginTop = '18px';
  var row = rowEl();
  row.style.justifyContent = 'center';
  add(row, btn('▶️ 開始新遊戲', 'kciv-primary kciv-big', function () {
    startNewGame(st, st.setup);
  }));
  var lastSave = storageGet('civ-last-save-meta');
  if (lastSave) {
    add(row, btn('⏩ 繼續遊戲（回合 ' + int(lastSave.turn, 1) + '）', 'kciv-big',
      function () { loadSlot(st, 'autosave'); }));
  }
  add(row, btn('📂 載入存檔', 'kciv-big', function () {
    if (!st.game) st.game = null;
    openSaveLoadPanel(st, 'load');
  }));
  add(row, btn('🛠️ 情境編輯器', 'kciv-big', function () { openEditor(st); }));
  add(row, btn('📖 文明百科', 'kciv-big', function () { openPanel(st, 'pedia'); }));
  add(footer, row);
  add(footer, note('提示：Enter 結束回合、Tab 切換單位、右鍵下達移動/攻擊指令、' +
    '滾輪縮放地圖、拖曳平移。完整快捷鍵見遊戲內「？說明」。' +
    '所有數值為遊戲模擬（示意），與真實歷史僅供娛樂參考。'));
  return footer;
}
function startNewGame(st, setup) {
  var opts = {
    civId: setup.civId, mapType: setup.mapType, mapSize: setup.mapSize,
    difficulty: setup.difficulty, speed: setup.speed,
    numAI: setup.numAI, numCityStates: setup.numCityStates,
    victories: deepClone(setup.victories),
    seed: setup.seed || String(Math.floor(Math.random() * 1e9)),
    barbarians: setup.barbarians, tribalVillages: setup.tribalVillages,
    legendaryStart: setup.legendaryStart, abundantResources: setup.abundantResources
  };
  var game = createGameGuarded(opts);
  if (!game) { toast(st, '建立遊戲失敗'); return; }
  enterGame(st, game, opts);
  pushNotification(st, '文明誕生', '你的拓荒者已就緒，建立第一座城市吧！', 'info');
  notify('WhiskyBoss 文明', '新遊戲開始：' + playerName(human(st)));
}
function enterGame(st, game, opts) {
  st.game = game;
  st._tileIndex = null;
  st.selUnitId = null; st.selCityId = null; st.selTile = null;
  st.panel = null; st.mode = null; st.notifications = [];
  st.history = []; st.metLeaders = {}; st.seenWonders = {};
  st.lastEraIndex = int(game.eraIndex);
  st.camera = callApi('createCamera', null, game) || { x: 0, y: 0, zoom: 1, hexSize: 30 };
  if (st.camera.zoom == null) st.camera.zoom = 1;
  if (st.camera.hexSize == null) st.camera.hexSize = 30;
  if (st.camera.x == null) st.camera.x = 0;
  if (st.camera.y == null) st.camera.y = 0;
  snapshotHistory(st);
  renderMain(st);
  var player = human(st);
  var capital = player ? capitalOf(game, player.id) : null;
  if (capital) {
    centerOn(st, int(capital.q), int(capital.r));
    selectCity(st, capital.id, false);
  } else if (player) {
    var firstUnit = unitsOfPlayer(game, player.id)[0];
    if (firstUnit) {
      centerOn(st, int(firstUnit.q), int(firstUnit.r));
      selectUnit(st, firstUnit.id, false);
    }
  }
  if (opts) st.setup = Object.assign(defaultSetup(), opts);
  refreshAll(st);
}

/* ====================== main layout ====================== */

var TOP_PANELS = [
  { id: 'tech', icon: '🔬', label: '科技', key: 'T' },
  { id: 'civics', icon: '🎭', label: '市政', key: 'V' },
  { id: 'government', icon: '🏛️', label: '政府', key: '1' },
  { id: 'diplomacy', icon: '🤝', label: '外交', key: 'D' },
  { id: 'religion', icon: '🕊️', label: '宗教', key: 'R' },
  { id: 'great', icon: '🌟', label: '偉人', key: 'G' },
  { id: 'wonders', icon: '⭐', label: '奇觀', key: '2' },
  { id: 'victory', icon: '🏆', label: '勝利', key: '3' },
  { id: 'demographics', icon: '📊', label: '人口統計', key: '4' },
  { id: 'advisor', icon: '🧑‍🏫', label: '顧問', key: '5' },
  { id: 'pedia', icon: '📖', label: '百科', key: '6' }
];
function renderMain(st) {
  st.screen = 'game';
  clear(st.root);
  st.topbarEl = el('div', 'kciv-topbar');
  st.mainEl = el('div', 'kciv-main');
  st.sideEl = el('div', 'kciv-side');
  st.sideTabsEl = el('div');
  st.sideBodyEl = el('div', 'kciv-side-body');
  add(st.sideEl, st.sideTabsEl, st.sideBodyEl);
  st.mapWrapEl = el('div', 'kciv-mapwrap');
  st.canvas = el('canvas', 'kciv-map');
  st.canvas.tabIndex = 0;
  st.notifStackEl = el('div', 'kciv-notif-stack');
  st.modeBannerEl = el('div', 'kciv-modebanner');
  st.modeBannerEl.style.display = 'none';
  st.hoverEl = el('div', 'kciv-hoverline');
  st.minimapWrapEl = el('div', 'kciv-minimap-wrap');
  st.minimap = el('canvas', 'kciv-minimap');
  st.minimap.width = 436; st.minimap.height = 272;
  add(st.minimapWrapEl, st.minimap);
  st.endTurnWrapEl = el('div', 'kciv-endturn');
  add(st.mapWrapEl, st.canvas, st.notifStackEl, st.modeBannerEl,
    st.hoverEl, st.minimapWrapEl, st.endTurnWrapEl);
  add(st.mainEl, st.sideEl, st.mapWrapEl);
  st.overlayEl = el('div');
  add(st.root, st.topbarEl, st.mainEl, st.overlayEl, st.toastEl);
  bindCanvasInput(st);
  bindMinimapInput(st);
  resizeCanvas(st);
  startRenderLoop(st);
}
function refreshAll(st) {
  if (st.screen !== 'game') return;
  renderTopbar(st);
  renderSide(st);
  renderEndTurn(st);
  renderNotifications(st);
  renderModeBanner(st);
  st.dirty = true;
  drawMinimapGuarded(st);
}
function renderTopbar(st) {
  if (!st.topbarEl || !st.game) return;
  clear(st.topbarEl);
  var game = st.game;
  var player = human(st);
  var turnBox = el('div', 'kciv-turnbox');
  add(turnBox, el('b', null, '回合 ' + int(game.turn, 1)));
  add(turnBox, el('span', null, yearText(game) + '・' + eraName(game)));
  add(st.topbarEl, turnBox);
  if (player) {
    var y = empireYields(game, player.id);
    var research = researchOf(player);
    var tech = research.id ? techById(research.id) : null;
    var civicRes = civicResearchOf(player);
    var civic = civicRes.id ? civicById(civicRes.id) : null;
    add(st.topbarEl, statBox('🔬', tech ? entryName(tech) : '未選擇科技',
      fmtSigned(y.science) + '/回合',
      tech ? turnsText(costOf(tech) - research.progress, y.science) : '點擊選擇'));
    add(st.topbarEl, statBox('🎭', civic ? entryName(civic) : '未選擇市政',
      fmtSigned(y.culture) + '/回合',
      civic ? turnsText(costOf(civic) - civicRes.progress, y.culture) : '點擊選擇'));
    add(st.topbarEl, statBox('🕊️', '信仰', fmt(player.faith), fmtSigned(y.faith) + '/回合'));
    add(st.topbarEl, statBox('🪙', '金幣', fmt(player.gold), fmtSigned(y.gold) + '/回合'));
    var resources = player.resources || player.strategicResources || {};
    var resText = Object.keys(resources).filter(function (k) {
      return num(resources[k]) > 0;
    }).map(function (k) {
      var meta = RESOURCE_META[k];
      return (meta ? meta.icon : k) + fmt(resources[k]);
    }).join(' ');
    if (resText) add(st.topbarEl, statBox('⛏️', '戰略資源', resText, ''));
    add(st.topbarEl, statBox(playerIcon(player), playerName(player),
      '分數 ' + fmt(scoreOf(game, player)),
      citiesOfPlayer(game, player.id).length + ' 座城市'));
    if (player.diplomaticFavor != null) {
      add(st.topbarEl, statBox('🗳️', '外交支持', fmt(player.diplomaticFavor),
        fmtSigned(num(player.diplomaticFavorPerTurn)) + '/回合'));
    }
  }
  add(st.topbarEl, spacer());
  var topBtns = el('div', 'kciv-topbtns');
  TOP_PANELS.forEach(function (panel) {
    add(topBtns, btn(panel.icon + ' ' + panel.label,
      st.panel === panel.id ? 'kciv-on' : '',
      function () { togglePanel(st, panel.id); },
      panel.label + '（' + panel.key + '）'));
  });
  add(st.topbarEl, topBtns);
  var menuBtns = el('div', 'kciv-topbtns');
  add(menuBtns, btn('💾', '', function () { openSaveLoadPanel(st, 'save'); }, '存檔 / 載入'));
  add(menuBtns, btn('⚙️', '', function () { openPanel(st, 'settings'); }, '設定'));
  add(menuBtns, btn('？', '', function () { openPanel(st, 'help'); }, '說明與快捷鍵'));
  add(menuBtns, btn('☰', '', function () { openGameMenu(st); }, '遊戲選單'));
  add(st.topbarEl, menuBtns);
}
function renderModeBanner(st) {
  if (!st.modeBannerEl) return;
  var text = modeBannerText(st);
  st.modeBannerEl.textContent = text;
  st.modeBannerEl.style.display = text ? '' : 'none';
  if (st.canvas) {
    st.canvas.className = 'kciv-map' + (st.mode ? ' kciv-targeting' : '');
  }
}
function modeBannerText(st) {
  if (!st.mode) return '';
  var unit = selUnit(st);
  var city = selCity(st);
  switch (st.mode) {
    case 'move': return '🚶 移動模式：點擊目的地格子（Esc 取消）';
    case 'attack': return '⚔️ 攻擊模式：點擊敵方單位或城市（Esc 取消）';
    case 'found-city': return '🏙️ 選擇建城位置（Esc 取消）';
    case 'build': return '🔨 選擇要建造改良的格子（Esc 取消）';
    case 'buy-tile': return '🗺️ 購買格子：點擊城市周邊未擁有格子' +
      (city ? '（' + city.name + '）' : '') + '（Esc 取消）';
    case 'place-district': return '🏘️ 放置區域：點擊高亮格子（Esc 取消）';
    case 'place-wonder': return '⭐ 放置奇觀：點擊符合條件的格子（Esc 取消）';
    case 'trade-route': return '🐫 選擇貿易路線目的地城市（Esc 取消）';
    case 'spread-religion': return '🕊️ 選擇要傳播宗教的城市（Esc 取消）';
    case 'editor-paint': return '🛠️ 編輯器：點擊/拖曳繪製地形（Esc 結束）';
    case 'editor-place': return '🛠️ 編輯器：點擊放置' +
      str(st.modeData && st.modeData.label, '物件') + '（Esc 結束）';
    default: return unit ? '已選取 ' + unitDisplayName(unit) : '';
  }
}
function renderEndTurn(st) {
  if (!st.endTurnWrapEl) return;
  clear(st.endTurnWrapEl);
  var prompts = computePrompts(st);
  var hard = prompts.filter(function (p) { return !p.soft; });
  prompts.slice(0, 3).forEach(function (prompt) {
    var box = el('div', 'kciv-prompt');
    add(box, el('b', null, prompt.icon + ' ' + prompt.label));
    add(box, btn('處理', 'kciv-small kciv-primary', function () { prompt.action(); }));
    add(st.endTurnWrapEl, box);
  });
  var label = st.settings.observer ? '🤖 觀察者模式運行中' :
    hard.length ? '⚠️ ' + hard[0].label :
    prompts.length ? '⏭️ 結束回合（尚有待辦）' : '⏭️ 結束回合';
  var endBtn = btn(label, 'kciv-endturn-btn' + (hard.length ? ' kciv-attention' : ''),
    function () { requestEndTurn(st); });
  endBtn.title = 'Enter';
  add(st.endTurnWrapEl, endBtn);
  if (st.settings.observer) {
    add(st.endTurnWrapEl, btn('⏸️ 停止觀察者', 'kciv-small', function () {
      setObserver(st, false);
    }));
  }
}
function renderNotifications(st) {
  if (!st.notifStackEl) return;
  clear(st.notifStackEl);
  st.notifications.slice(0, 4).forEach(function (notif) {
    var box = el('div', 'kciv-notif' +
      (notif.kind === 'war' || notif.kind === 'warning' ? ' kciv-notif-war' :
        notif.kind === 'victory' || notif.kind === 'wonder' ? ' kciv-notif-good' : ''));
    add(box, el('b', null, (LOG_ICONS[notif.kind] || 'ℹ️') + ' ' + notif.title));
    if (notif.body) add(box, el('span', null, notif.body));
    on(box, 'click', function () {
      st.notifications = st.notifications.filter(function (n) { return n.id !== notif.id; });
      if (notif.action) notif.action();
      renderNotifications(st);
    });
    add(st.notifStackEl, box);
  });
}
function openGameMenu(st) {
  openDialog(st, {
    title: '☰ 遊戲選單',
    build: function (body, close) {
      var player = human(st);
      if (player) {
        add(body, kvRow('文明', playerIcon(player) + ' ' + playerName(player) +
          '（' + leaderName(player) + '）'));
        add(body, kvRow('回合', int(st.game.turn, 1) + '・' + yearText(st.game)));
        add(body, kvRow('時代', eraName(st.game)));
        add(body, kvRow('分數', fmt(scoreOf(st.game, player))));
        add(body, kvRow('種子', str(st.game.settings && st.game.settings.seed, '—')));
      }
      add(body, divider());
      var grid = gridEl('kciv-grid-2');
      add(grid, btn('💾 存檔', '', function () { close(); openSaveLoadPanel(st, 'save'); }));
      add(grid, btn('📂 載入', '', function () { close(); openSaveLoadPanel(st, 'load'); }));
      add(grid, btn('📤 匯出 / 匯入 JSON', '', function () { close(); openExportImport(st); }));
      add(grid, btn('⚙️ 設定', '', function () { close(); openPanel(st, 'settings'); }));
      add(grid, btn('🛠️ 情境編輯器', '', function () { close(); openEditor(st); }));
      add(grid, btn('🤖 觀察者模式', st.settings.observer ? 'kciv-on' : '', function () {
        setObserver(st, !st.settings.observer); close();
      }));
      add(grid, btn('🏳️ 投降', 'kciv-danger', function () {
        close();
        confirmDialog(st, '確定要投降嗎？', '你的文明將被記錄為敗北，遊戲結束。',
          function () { endGame(st, null, '投降'); });
      }));
      add(grid, btn('🏠 回到主選單', '', function () {
        close();
        setObserver(st, false);
        renderSetup(st);
      }));
      add(body, grid);
    }
  });
}

/* ====================== hex geometry & camera ====================== */

function hexSize(st) { return num(st.camera.hexSize, 30) * num(st.camera.zoom, 1); }
function hexToPixel(st, q, r) {
  var size = hexSize(st);
  return {
    x: size * Math.sqrt(3) * (q + r / 2) + num(st.camera.x),
    y: size * 1.5 * r + num(st.camera.y)
  };
}
function pixelToHexLocal(st, px, py) {
  var size = hexSize(st);
  var x = (px - num(st.camera.x)) / size;
  var y = (py - num(st.camera.y)) / size;
  var q = (Math.sqrt(3) / 3 * x - 1 / 3 * y);
  var r = (2 / 3 * y);
  return hexRound(q, r);
}
function hexRound(q, r) {
  var s = -q - r;
  var rq = Math.round(q), rr = Math.round(r), rs = Math.round(s);
  var dq = Math.abs(rq - q), dr = Math.abs(rr - r), ds = Math.abs(rs - s);
  if (dq > dr && dq > ds) rq = -rr - rs;
  else if (dr > ds) rr = -rq - rs;
  return { q: rq, r: rr };
}
function pixelToHexGuarded(st, px, py) {
  var fromApi = callApi('pixelToHex', null, st.game, st.camera, px, py);
  if (fromApi && fromApi.q != null && fromApi.r != null) {
    return { q: int(fromApi.q), r: int(fromApi.r) };
  }
  return pixelToHexLocal(st, px, py);
}
function centerOn(st, q, r) {
  if (!st.canvas) return;
  var size = hexSize(st);
  var w = st.canvas.clientWidth || 900;
  var h = st.canvas.clientHeight || 600;
  st.camera.x = w / 2 - size * Math.sqrt(3) * (q + r / 2);
  st.camera.y = h / 2 - size * 1.5 * r;
  st.dirty = true;
  drawMinimapGuarded(st);
}
function panBy(st, dx, dy) {
  st.camera.x = num(st.camera.x) + dx;
  st.camera.y = num(st.camera.y) + dy;
  st.dirty = true;
}
function zoomAt(st, factor, px, py) {
  var oldZoom = num(st.camera.zoom, 1);
  var newZoom = clamp(oldZoom * factor, 0.32, 2.6);
  if (newZoom === oldZoom) return;
  var ratio = newZoom / oldZoom;
  if (px != null && py != null) {
    st.camera.x = px - (px - num(st.camera.x)) * ratio;
    st.camera.y = py - (py - num(st.camera.y)) * ratio;
  }
  st.camera.zoom = newZoom;
  st.dirty = true;
  drawMinimapGuarded(st);
}
function visibleHexRange(st) {
  var w = st.canvas ? (st.canvas.clientWidth || 900) : 900;
  var h = st.canvas ? (st.canvas.clientHeight || 600) : 600;
  var corners = [
    pixelToHexLocal(st, -80, -80), pixelToHexLocal(st, w + 80, -80),
    pixelToHexLocal(st, -80, h + 80), pixelToHexLocal(st, w + 80, h + 80)
  ];
  var qs = corners.map(function (c) { return c.q; });
  var rs = corners.map(function (c) { return c.r; });
  return {
    minQ: Math.min.apply(null, qs) - 1, maxQ: Math.max.apply(null, qs) + 1,
    minR: Math.min.apply(null, rs) - 1, maxR: Math.max.apply(null, rs) + 1
  };
}

/* ====================== canvas input ====================== */

function canvasPos(st, ev) {
  var rect = st.canvas.getBoundingClientRect();
  return { x: ev.clientX - rect.left, y: ev.clientY - rect.top };
}
function bindCanvasInput(st) {
  var canvas = st.canvas;
  on(canvas, 'contextmenu', function (ev) { ev.preventDefault(); });
  on(canvas, 'pointerdown', function (ev) {
    canvas.focus();
    var pos = canvasPos(st, ev);
    if (ev.button === 2) {
      handleRightClick(st, pos);
      return;
    }
    st.dragging = { startX: pos.x, startY: pos.y, camX: num(st.camera.x),
      camY: num(st.camera.y), moved: false, button: ev.button };
    if (canvas.setPointerCapture) {
      try { canvas.setPointerCapture(ev.pointerId); } catch (e) { /* ignore */ }
    }
    if (st.mode === 'editor-paint') {
      var hex = pixelToHexGuarded(st, pos.x, pos.y);
      editorPaintAt(st, hex.q, hex.r);
      st.dragging.painting = true;
    }
  });
  on(canvas, 'pointermove', function (ev) {
    var pos = canvasPos(st, ev);
    var hex = pixelToHexGuarded(st, pos.x, pos.y);
    var tile = st.game ? tileAtFast(st, hex.q, hex.r) : null;
    if (!st.hoverTile || st.hoverTile.q !== hex.q || st.hoverTile.r !== hex.r) {
      st.hoverTile = hex;
      updateHoverLine(st, tile, hex);
      st.dirty = true;
    }
    if (st.dragging) {
      var dx = pos.x - st.dragging.startX;
      var dy = pos.y - st.dragging.startY;
      if (Math.abs(dx) + Math.abs(dy) > 5) st.dragging.moved = true;
      if (st.dragging.painting) {
        editorPaintAt(st, hex.q, hex.r);
      } else if (st.dragging.moved) {
        st.camera.x = st.dragging.camX + dx;
        st.camera.y = st.dragging.camY + dy;
        canvas.className = 'kciv-map kciv-panning';
        st.dirty = true;
      }
    }
  });
  on(canvas, 'pointerup', function (ev) {
    var pos = canvasPos(st, ev);
    var wasDrag = st.dragging && st.dragging.moved;
    var wasPainting = st.dragging && st.dragging.painting;
    st.dragging = null;
    renderModeBanner(st);
    if (wasPainting) { refreshAll(st); return; }
    if (!wasDrag && ev.button === 0) handleLeftClick(st, pos);
    drawMinimapGuarded(st);
  });
  on(canvas, 'pointerleave', function () {
    st.hoverTile = null;
    if (st.hoverEl) st.hoverEl.textContent = '';
    st.dirty = true;
  });
  on(canvas, 'wheel', function (ev) {
    ev.preventDefault();
    var pos = canvasPos(st, ev);
    zoomAt(st, ev.deltaY < 0 ? 1.13 : 0.885, pos.x, pos.y);
  }, { passive: false });
  on(canvas, 'dblclick', function (ev) {
    var pos = canvasPos(st, ev);
    var hex = pixelToHexGuarded(st, pos.x, pos.y);
    var city = st.game ? cityAt(st.game, hex.q, hex.r) : null;
    if (city) selectCity(st, city.id, true);
  });
}
function bindMinimapInput(st) {
  on(st.minimap, 'pointerdown', function (ev) {
    var rect = st.minimap.getBoundingClientRect();
    var fx = (ev.clientX - rect.left) / rect.width;
    var fy = (ev.clientY - rect.top) / rect.height;
    var q = Math.round(fx * mapWidth(st.game));
    var r = Math.round(fy * mapHeight(st.game));
    centerOn(st, q, r);
  });
}
function updateHoverLine(st, tile, hex) {
  if (!st.hoverEl) return;
  if (!tile) { st.hoverEl.textContent = ''; return; }
  var fromApi = callApi('tileTooltip', null, st.game, tile);
  if (typeof fromApi === 'string' && fromApi) {
    st.hoverEl.textContent = fromApi;
    return;
  }
  st.hoverEl.textContent = tileSummaryText(st, tile, hex);
}
function tileSummaryText(st, tile, hex) {
  var parts = [];
  var terrain = TERRAIN_META[tile.terrain] || { label: tile.terrain || '未知', icon: '⬡' };
  parts.push(terrain.icon + ' ' + terrain.label + (tile.hills ? '（丘陵）' : ''));
  if (tile.feature && FEATURE_META[tile.feature]) {
    parts.push(FEATURE_META[tile.feature].icon + ' ' + FEATURE_META[tile.feature].label);
  }
  if (tile.resource && RESOURCE_META[tile.resource]) {
    parts.push(RESOURCE_META[tile.resource].icon + ' ' + RESOURCE_META[tile.resource].label);
  }
  if (tile.river) parts.push('🏞️ 河流');
  if (tile.improvement && IMPROVEMENT_META[tile.improvement]) {
    parts.push(IMPROVEMENT_META[tile.improvement].icon + ' ' + IMPROVEMENT_META[tile.improvement].label);
  }
  if (tile.district) {
    var district = districtById(tile.district);
    parts.push('🏘️ ' + (district ? entryName(district) : tile.district));
  }
  var y = tileBaseYields(tile);
  var yieldParts = YIELD_ORDER.filter(function (k) { return y[k] > 0; })
    .map(function (k) { return YIELD_META[k].icon + y[k]; });
  if (yieldParts.length) parts.push(yieldParts.join(' '));
  if (tile.ownerId) {
    var owner = playerById(st.game, tile.ownerId);
    if (owner) parts.push('領土：' + playerName(owner));
  }
  if (tile.appeal != null) parts.push('魅力 ' + int(tile.appeal));
  parts.push('(' + hex.q + ', ' + hex.r + ')');
  return parts.join('・');
}

/* ====================== selection & orders ====================== */

function selectUnit(st, unitId, center) {
  st.selUnitId = unitId;
  st.selCityId = null;
  st.sideTab = 'selection';
  var unit = selUnit(st);
  if (unit) {
    st.selTile = { q: int(unit.q), r: int(unit.r) };
    if (center) centerOn(st, int(unit.q), int(unit.r));
  }
  if (st.sideEl) st.sideEl.className = 'kciv-side kciv-side-open';
  refreshAll(st);
}
function selectCity(st, cityId, center) {
  st.selCityId = cityId;
  st.selUnitId = null;
  st.sideTab = 'selection';
  var city = selCity(st);
  if (city) {
    st.selTile = { q: int(city.q), r: int(city.r) };
    if (center) centerOn(st, int(city.q), int(city.r));
  }
  if (st.sideEl) st.sideEl.className = 'kciv-side kciv-side-open';
  refreshAll(st);
}
function selectTile(st, q, r) {
  st.selTile = { q: q, r: r };
  st.selUnitId = null;
  st.selCityId = null;
  st.sideTab = 'selection';
  refreshAll(st);
}
function clearSelection(st) {
  st.selUnitId = null; st.selCityId = null; st.selTile = null;
  st.mode = null; st.modeData = null;
  refreshAll(st);
}
function setMode(st, mode, data) {
  st.mode = mode;
  st.modeData = data || null;
  renderModeBanner(st);
  st.dirty = true;
}
function unitDisplayName(unit) {
  if (!unit) return '單位';
  if (unit.name) return unit.name;
  var def = unitDefById(unit.type);
  return def ? entryName(def) : str(unit.type, '單位');
}
function unitIcon(unit) {
  if (!unit) return '🪖';
  if (unit.icon) return unit.icon;
  var def = unitDefById(unit.type);
  return (def && def.icon) || '🪖';
}
function unitClass(unit) {
  var def = unit ? unitDefById(unit.type) : null;
  return (unit && unit.class) || (def && def.class) || 'melee';
}
function isCivilian(unit) {
  var cls = unitClass(unit);
  return cls === 'civilian' || cls === 'settler' || cls === 'religious' ||
    unit.type === 'settler' || unit.type === 'builder' || unit.type === 'trader';
}
function handleLeftClick(st, pos) {
  if (!st.game) return;
  var hex = pixelToHexGuarded(st, pos.x, pos.y);
  var tile = tileAtFast(st, hex.q, hex.r);
  if (!tile && st.mode !== 'editor-paint') return;
  if (st.mode) {
    if (handleModeClick(st, hex, tile)) return;
  }
  var player = human(st);
  var unitsHere = unitsAt(st.game, hex.q, hex.r);
  var ownUnits = player ? unitsHere.filter(function (u) {
    return String(u.ownerId) === String(player.id);
  }) : [];
  var city = cityAt(st.game, hex.q, hex.r);
  if (ownUnits.length) {
    var currentIndex = ownUnits.findIndex(function (u) {
      return String(u.id) === String(st.selUnitId);
    });
    var next = ownUnits[(currentIndex + 1) % ownUnits.length];
    selectUnit(st, next.id, false);
    return;
  }
  if (city) { selectCity(st, city.id, false); return; }
  if (unitsHere.length) { selectUnit(st, unitsHere[0].id, false); return; }
  selectTile(st, hex.q, hex.r);
}
function handleRightClick(st, pos) {
  if (!st.game) return;
  if (st.mode) { setMode(st, null); return; }
  var unit = selUnit(st);
  if (!unit) return;
  var player = human(st);
  if (!player || String(unit.ownerId) !== String(player.id)) return;
  var hex = pixelToHexGuarded(st, pos.x, pos.y);
  orderUnitTo(st, unit, hex.q, hex.r);
}
function handleModeClick(st, hex, tile) {
  var unit = selUnit(st);
  var city = selCity(st);
  switch (st.mode) {
    case 'move':
      if (unit) orderUnitTo(st, unit, hex.q, hex.r);
      setMode(st, null);
      return true;
    case 'attack':
      if (unit) orderAttack(st, unit, hex.q, hex.r);
      setMode(st, null);
      return true;
    case 'found-city':
      if (unit) foundCityAction(st, unit, hex.q, hex.r);
      setMode(st, null);
      return true;
    case 'build':
      if (unit && st.modeData) buildImprovementAction(st, unit, st.modeData.improvement, hex);
      setMode(st, null);
      return true;
    case 'buy-tile':
      if (city) buyTileAction(st, city, hex);
      return true;
    case 'place-district':
      if (city && st.modeData) placeDistrictAction(st, city, st.modeData.item, hex);
      setMode(st, null);
      return true;
    case 'place-wonder':
      if (city && st.modeData) placeWonderAction(st, city, st.modeData.item, hex);
      setMode(st, null);
      return true;
    case 'trade-route': {
      var dest = cityAt(st.game, hex.q, hex.r);
      if (dest && st.modeData) startTradeRouteAction(st, st.modeData.fromCityId, dest.id);
      else toast(st, '請點擊目的地城市');
      setMode(st, null);
      return true;
    }
    case 'spread-religion': {
      var target = cityAt(st.game, hex.q, hex.r);
      if (unit && target) spreadReligionAction(st, unit, target);
      else toast(st, '請點擊要傳播宗教的城市');
      setMode(st, null);
      return true;
    }
    case 'editor-place':
      editorPlaceAt(st, hex.q, hex.r);
      return true;
    case 'editor-paint':
      editorPaintAt(st, hex.q, hex.r);
      return true;
    default:
      return false;
  }
}
function orderUnitTo(st, unit, q, r) {
  var enemy = unitsAt(st.game, q, r).filter(function (u) {
    return String(u.ownerId) !== String(unit.ownerId);
  })[0];
  var enemyCity = cityAt(st.game, q, r);
  if (enemy && !isCivilian(unit)) { orderAttack(st, unit, q, r); return; }
  if (enemyCity && String(enemyCity.ownerId) !== String(unit.ownerId) && !isCivilian(unit)) {
    orderAttack(st, unit, q, r);
    return;
  }
  var result = callApi('moveUnit', null, st.game, unit.id, q, r);
  if (result === false) { toast(st, '無法移動到該格子'); return; }
  if (result == null && !hasApi('moveUnit')) {
    if (!fallbackMoveUnit(st, unit, q, r)) return;
  }
  markTutorial(st, 'move');
  unit.fortified = false; unit.sleeping = false; unit.skipped = false;
  st.selTile = { q: int(unit.q), r: int(unit.r) };
  refreshAll(st);
}
function fallbackMoveUnit(st, unit, q, r) {
  var tile = tileAtFast(st, q, r);
  if (!tile) { toast(st, '地圖外'); return false; }
  var dist = hexDistance(int(unit.q), int(unit.r), q, r);
  if (dist === 0) return true;
  var moves = num(unit.moves);
  if (moves <= 0) { toast(st, '單位本回合移動力已耗盡'); return false; }
  var isNaval = unitClass(unit) === 'naval';
  var isWater = tile.terrain === 'ocean' || tile.terrain === 'coast' || tile.terrain === 'lake';
  if (tile.terrain === 'mountain') { toast(st, '山脈無法通行'); return false; }
  if (isNaval && !isWater) { toast(st, '海軍單位只能在水域移動'); return false; }
  if (!isNaval && tile.terrain === 'ocean') { toast(st, '需要造船術才能進入海洋'); return false; }
  var cost = 1;
  if (tile.feature === 'forest' || tile.feature === 'jungle' || tile.hills) cost = 2;
  if (dist > moves && dist > 1) {
    unit.destination = { q: q, r: r };
    var step = hexNeighbors(int(unit.q), int(unit.r))
      .sort(function (a, b) {
        return hexDistance(a.q, a.r, q, r) - hexDistance(b.q, b.r, q, r);
      })[0];
    unit.q = step.q; unit.r = step.r;
    unit.moves = Math.max(0, moves - cost);
    toast(st, '單位前往目的地途中（多回合移動）');
    return true;
  }
  unit.q = q; unit.r = r;
  unit.moves = Math.max(0, moves - Math.min(moves, cost));
  return true;
}
function combatPreviewText(st, attacker, q, r) {
  var preview = callApi('combatPreview', null, st.game, attacker.id, q, r);
  if (typeof preview === 'string') return preview;
  if (isObj(preview)) {
    var parts = [];
    if (preview.attackerStrength != null) parts.push('我方戰鬥力 ' + fmt(preview.attackerStrength));
    if (preview.defenderStrength != null) parts.push('敵方戰鬥力 ' + fmt(preview.defenderStrength));
    if (preview.attackerDamage != null) parts.push('預估敵方受傷 ' + fmt(preview.attackerDamage));
    if (preview.defenderDamage != null) parts.push('預估我方受傷 ' + fmt(preview.defenderDamage));
    if (preview.outcome) parts.push(str(preview.outcome));
    if (parts.length) return parts.join('・');
  }
  var def = unitDefById(attacker.type);
  var atkStr = num(attacker.strength != null ? attacker.strength : (def && def.strength));
  var targetUnit = unitsAt(st.game, q, r).filter(function (u) {
    return String(u.ownerId) !== String(attacker.ownerId);
  })[0];
  var targetCity = cityAt(st.game, q, r);
  var defStr = 0, targetName = '目標';
  if (targetUnit) {
    var tDef = unitDefById(targetUnit.type);
    defStr = num(targetUnit.strength != null ? targetUnit.strength : (tDef && tDef.strength));
    targetName = unitDisplayName(targetUnit);
  } else if (targetCity) {
    defStr = 20 + int(targetCity.pop, 1) * 2;
    targetName = targetCity.name;
  }
  var ratio = defStr ? atkStr / defStr : 2;
  var verdict = ratio > 1.4 ? '大勝' : ratio > 1.1 ? '小勝' :
    ratio > 0.9 ? '勢均力敵' : ratio > 0.7 ? '小敗' : '大敗';
  return '攻擊 ' + targetName + '：我方 ' + fmt(atkStr) + ' vs 敵方 ' + fmt(defStr) +
    '（預估：' + verdict + '）';
}
function orderAttack(st, unit, q, r) {
  var previewText = combatPreviewText(st, unit, q, r);
  confirmDialog(st, '⚔️ 確認攻擊', previewText + '。確定要發動攻擊嗎？', function () {
    var result = callApi('attack', null, st.game, unit.id, q, r);
    if (result === false) { toast(st, '無法攻擊該目標'); return; }
    if (result == null && !hasApi('attack')) fallbackAttack(st, unit, q, r);
    unit.moves = 0;
    refreshAll(st);
    checkGameEnd(st);
  });
}
function fallbackAttack(st, attacker, q, r) {
  var rng = Math.random;
  var aDef = unitDefById(attacker.type);
  var atkStr = num(attacker.strength != null ? attacker.strength : (aDef && aDef.strength), 10);
  var targetUnit = unitsAt(st.game, q, r).filter(function (u) {
    return String(u.ownerId) !== String(attacker.ownerId);
  })[0];
  var targetCity = cityAt(st.game, q, r);
  function damage(strength, opposing) {
    var base = 30 * Math.exp(0.04 * (strength - opposing));
    return Math.max(1, Math.round(base * (0.75 + rng() * 0.5)));
  }
  if (targetUnit) {
    var tDef = unitDefById(targetUnit.type);
    var defStr = num(targetUnit.strength != null ? targetUnit.strength : (tDef && tDef.strength), 10);
    var dealt = damage(atkStr, defStr);
    var taken = unitClass(attacker) === 'ranged' || unitClass(attacker) === 'siege' ?
      0 : damage(defStr, atkStr);
    targetUnit.hp = num(targetUnit.hp, 100) - dealt;
    attacker.hp = num(attacker.hp, 100) - taken;
    attacker.xp = num(attacker.xp) + 5;
    pushNotification(st, '戰鬥', unitDisplayName(attacker) + ' 攻擊 ' +
      unitDisplayName(targetUnit) + '，造成 ' + dealt + ' 傷害' +
      (taken ? '，自身受傷 ' + taken : ''), 'combat');
    if (targetUnit.hp <= 0) {
      st.game.units = st.game.units.filter(function (u) { return u !== targetUnit; });
      pushNotification(st, '擊敗敵軍', unitDisplayName(targetUnit) + ' 已被消滅！', 'combat');
      if (unitClass(attacker) === 'melee' || unitClass(attacker) === 'cavalry') {
        attacker.q = q; attacker.r = r;
      }
    }
    if (attacker.hp <= 0) {
      st.game.units = st.game.units.filter(function (u) { return u !== attacker; });
      pushNotification(st, '單位陣亡', unitDisplayName(attacker) + ' 在戰鬥中陣亡。', 'warning');
      st.selUnitId = null;
    }
  } else if (targetCity) {
    var cityStr = 20 + int(targetCity.pop, 1) * 2;
    var cityDamage = damage(atkStr, cityStr);
    targetCity.hp = num(targetCity.hp, 100) - cityDamage;
    attacker.hp = num(attacker.hp, 100) -
      (unitClass(attacker) === 'ranged' ? 0 : damage(cityStr, atkStr) / 2);
    attacker.xp = num(attacker.xp) + 5;
    pushNotification(st, '攻城', unitDisplayName(attacker) + ' 攻擊 ' + targetCity.name +
      '，城市防禦受損 ' + cityDamage, 'combat');
    if (targetCity.hp <= 0 && unitClass(attacker) !== 'ranged' &&
        unitClass(attacker) !== 'siege') {
      captureCityDialog(st, targetCity, attacker);
    }
  } else {
    toast(st, '該格子沒有可攻擊的目標');
  }
}
function captureCityDialog(st, city, attacker) {
  var previousOwner = playerById(st.game, city.ownerId);
  openDialog(st, {
    title: '🏙️ 占領城市：' + city.name,
    build: function (body, close) {
      add(body, el('p', null, '你的軍隊攻陷了' +
        (previousOwner ? playerName(previousOwner) + '的' : '') + city.name +
        '（人口 ' + int(city.pop, 1) + '）。你要如何處置這座城市？'));
      add(body, note('保留城市會帶來厭戰與忠誠度壓力；夷平會引發國際譴責；' +
        '解放則能獲得外交好感。'));
      var grid = gridEl('kciv-grid-3');
      add(grid, btn('🏛️ 保留城市', 'kciv-primary', function () {
        applyCapture(st, city, attacker, 'keep'); close();
      }));
      add(grid, btn('🔥 夷為平地', 'kciv-danger', function () {
        applyCapture(st, city, attacker, 'raze'); close();
      }));
      add(grid, btn('🕊️ 解放城市', '', function () {
        applyCapture(st, city, attacker, 'liberate'); close();
      }));
      add(body, grid);
    }
  });
}
function applyCapture(st, city, attacker, choice) {
  var result = callApi('captureCity', null, st.game, city.id, attacker.ownerId, choice);
  if (result == null && !hasApi('captureCity')) {
    if (choice === 'raze') {
      st.game.cities = st.game.cities.filter(function (c) { return c !== city; });
      var tile = tileAtFast(st, int(city.q), int(city.r));
      if (tile) { tile.cityId = null; tile.ownerId = null; }
      pushNotification(st, '城市夷平', city.name + ' 已被夷為平地。', 'war');
    } else if (choice === 'liberate') {
      city.ownerId = city.originalOwnerId || city.ownerId;
      city.hp = 50;
      pushNotification(st, '解放城市', city.name + ' 已回歸原主。', 'diplomacy');
    } else {
      city.ownerId = attacker.ownerId;
      city.hp = 50;
      city.pop = Math.max(1, int(city.pop, 1) - 1);
      city.occupied = true;
      attacker.q = int(city.q); attacker.r = int(city.r);
      pushNotification(st, '占領城市', city.name + ' 現在屬於你的帝國！', 'city');
    }
  }
  refreshAll(st);
  checkGameEnd(st);
}
function foundCityAction(st, unit, q, r) {
  var result = callApi('foundCity', null, st.game, unit.id, q, r);
  if (result === false) { toast(st, '無法在此建立城市（距離其他城市太近？）'); return; }
  if (result == null && !hasApi('foundCity')) {
    var tooClose = citiesOf(st.game).some(function (c) {
      return hexDistance(int(c.q), int(c.r), q, r) < 4;
    });
    if (tooClose) { toast(st, '距離其他城市太近（至少間隔 3 格）'); return; }
    var player = playerById(st.game, unit.ownerId);
    var def = playerCiv(player);
    var names = (def && def.cities) || ['新城'];
    var used = citiesOfPlayer(st.game, unit.ownerId).length;
    var city = {
      id: uid('city'), ownerId: unit.ownerId,
      name: names[Math.min(used, names.length - 1)] + (used >= names.length ? ' ' + (used + 1) : ''),
      q: q, r: r, pop: 1, isCapital: used === 0, hp: 100, maxHp: 100,
      foodStored: 0, productionQueue: [], buildings: [], districts: [],
      wonders: [], housing: 4, amenities: 1, focus: 'balanced',
      originalOwnerId: unit.ownerId
    };
    st.game.cities.push(city);
    var tile = tileAtFast(st, q, r);
    if (tile) { tile.cityId = city.id; tile.ownerId = unit.ownerId; }
    hexesInRange(q, r, 1).forEach(function (h) {
      var t = tileAtFast(st, h.q, h.r);
      if (t && !t.ownerId) t.ownerId = unit.ownerId;
    });
    st.game.units = st.game.units.filter(function (u) { return u !== unit; });
    pushNotification(st, '新城市建立', city.name + ' 已建立！', 'city');
    markTutorial(st, 'found');
    if (citiesOfPlayer(st.game, unit.ownerId).length >= 2) markTutorial(st, 'second_city');
    selectCity(st, city.id, false);
    return;
  }
  markTutorial(st, 'found');
  st.selUnitId = null;
  refreshAll(st);
}
function buildImprovementAction(st, unit, improvement, hex) {
  var result = callApi('buildImprovement', null, st.game, unit.id, improvement, hex.q, hex.r);
  if (result === false) { toast(st, '無法在此建造該改良設施'); return; }
  if (result == null && !hasApi('buildImprovement')) {
    var tile = tileAtFast(st, hex.q, hex.r);
    if (!tile) return;
    tile.improvement = improvement;
    if (unit.charges != null) unit.charges = Math.max(0, int(unit.charges) - 1);
    else if (unit.builds != null) unit.builds = Math.max(0, int(unit.builds) - 1);
    unit.moves = 0;
    var meta = IMPROVEMENT_META[improvement];
    pushNotification(st, '改良完成', '已建造' + (meta ? meta.label : improvement), 'city');
    if ((unit.charges != null && unit.charges <= 0) ||
        (unit.builds != null && unit.builds <= 0)) {
      st.game.units = st.game.units.filter(function (u) { return u !== unit; });
      st.selUnitId = null;
      toast(st, '建造者次數耗盡');
    }
  }
  markTutorial(st, 'improve');
  refreshAll(st);
}
function buyTileAction(st, city, hex) {
  var tile = tileAtFast(st, hex.q, hex.r);
  if (!tile) return;
  if (tile.ownerId) { toast(st, '該格子已有歸屬'); return; }
  var dist = hexDistance(int(city.q), int(city.r), hex.q, hex.r);
  if (dist > 3) { toast(st, '只能購買城市周邊 3 格內的格子'); return; }
  var cost = 50 + dist * 25;
  var player = human(st);
  confirmDialog(st, '🗺️ 購買格子',
    '以 ' + cost + ' 金幣購買此格子（' + tileSummaryText(st, tile, hex) + '）？' +
    '目前金幣：' + fmt(player ? player.gold : 0),
    function () {
      var result = callApi('buyTile', null, st.game, city.id, hex.q, hex.r);
      if (result === false) { toast(st, '購買失敗'); return; }
      if (result == null && !hasApi('buyTile')) {
        if (player && num(player.gold) < cost) { toast(st, '金幣不足'); return; }
        if (player) player.gold = num(player.gold) - cost;
        tile.ownerId = city.ownerId;
        pushNotification(st, '購買格子', city.name + ' 領土擴張。', 'city');
      }
      refreshAll(st);
    });
}
function placeDistrictAction(st, city, item, hex) {
  var tile = tileAtFast(st, hex.q, hex.r);
  if (!tile || tile.terrain === 'mountain' || tile.terrain === 'ocean') {
    toast(st, '區域不能放置在此地形');
    return;
  }
  var result = callApi('queueProduction', null, st.game, city.id,
    Object.assign({}, item, { q: hex.q, r: hex.r }));
  if (result === false) { toast(st, '無法在此放置區域'); return; }
  if (result == null && !hasApi('queueProduction')) {
    tile.district = item.id;
    tile.ownerId = city.ownerId;
    if (!isArr(city.productionQueue)) city.productionQueue = [];
    city.productionQueue.push({ id: item.id, type: 'district',
      name: item.name, cost: item.cost, progress: 0, q: hex.q, r: hex.r });
    pushNotification(st, '區域規劃', city.name + ' 開始建造' + item.name, 'city');
  }
  markTutorial(st, 'district');
  refreshAll(st);
}
function placeWonderAction(st, city, item, hex) {
  var tile = tileAtFast(st, hex.q, hex.r);
  if (!tile || tile.terrain === 'mountain' || tile.terrain === 'ocean') {
    toast(st, '奇觀不能放置在此地形');
    return;
  }
  var result = callApi('queueProduction', null, st.game, city.id,
    Object.assign({}, item, { q: hex.q, r: hex.r }));
  if (result === false) { toast(st, '無法在此放置奇觀'); return; }
  if (result == null && !hasApi('queueProduction')) {
    if (!isArr(city.productionQueue)) city.productionQueue = [];
    city.productionQueue.push({ id: item.id, type: 'wonder',
      name: item.name, cost: item.cost, progress: 0, q: hex.q, r: hex.r });
    pushNotification(st, '奇觀動工', city.name + ' 開始建造' + item.name, 'wonder');
  }
  refreshAll(st);
}
function cycleUnits(st) {
  var player = human(st);
  if (!player) return;
  var units = unitsOfPlayer(st.game, player.id).filter(function (u) {
    return num(u.moves) > 0 && !u.fortified && !u.sleeping;
  });
  if (!units.length) { toast(st, '所有單位都已行動完畢'); return; }
  var idx = units.findIndex(function (u) { return String(u.id) === String(st.selUnitId); });
  var next = units[(idx + 1) % units.length];
  selectUnit(st, next.id, true);
}

/* ====================== map rendering ====================== */

function resizeCanvas(st) {
  if (!st.canvas) return;
  var wrap = st.mapWrapEl;
  var w = wrap ? wrap.clientWidth : 900;
  var h = wrap ? wrap.clientHeight : 600;
  var dpr = (typeof window !== 'undefined' && window.devicePixelRatio) || 1;
  st.canvas.width = Math.max(50, Math.round(w * dpr));
  st.canvas.height = Math.max(50, Math.round(h * dpr));
  st.canvasDpr = dpr;
  st.dirty = true;
}
function startRenderLoop(st) {
  if (st.rafId != null) return;
  var tick = function () {
    if (st.destroyed || st.screen !== 'game') { st.rafId = null; return; }
    if (st.canvas && st.mapWrapEl) {
      var w = st.mapWrapEl.clientWidth, h = st.mapWrapEl.clientHeight;
      var dpr = st.canvasDpr || 1;
      if (Math.abs(st.canvas.width - w * dpr) > 2 ||
          Math.abs(st.canvas.height - h * dpr) > 2) {
        resizeCanvas(st);
      }
    }
    var panning = Object.keys(st.keysDown).some(function (k) { return st.keysDown[k]; });
    if (panning && !st.panel) applyKeyboardPan(st);
    if (st.dirty || st.settings.animations) drawMap(st);
    st.rafId = requestAnimationFrame(tick);
  };
  st.rafId = requestAnimationFrame(tick);
}
function applyKeyboardPan(st) {
  var speed = 14;
  var dx = 0, dy = 0;
  if (st.keysDown.ArrowLeft || st.keysDown.a) dx += speed;
  if (st.keysDown.ArrowRight || st.keysDown.d) dx -= speed;
  if (st.keysDown.ArrowUp || st.keysDown.w) dy += speed;
  if (st.keysDown.ArrowDown || st.keysDown.s) dy -= speed;
  if (dx || dy) panBy(st, dx, dy);
}
function drawMap(st) {
  if (!st.canvas || !st.game) return;
  st.dirty = false;
  var ctx = st.canvas.getContext('2d');
  if (!ctx) return;
  var dpr = st.canvasDpr || 1;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  var w = st.canvas.width / dpr, h = st.canvas.height / dpr;
  var view = {
    width: w, height: h, camera: st.camera,
    selectedUnitId: st.selUnitId, selectedCityId: st.selCityId,
    selectedTile: st.selTile, hoverTile: st.hoverTile, mode: st.mode,
    showYields: st.settings.showYields, showGrid: st.settings.showGrid,
    time: Date.now()
  };
  var drawn = false;
  if (hasApi('drawGame')) {
    try {
      civ.drawGame(ctx, st.game, st.camera, view);
      drawn = true;
    } catch (e) {
      try { civ.drawGame(st.canvas, st.game, st.camera, view); drawn = true; }
      catch (e2) { drawn = false; }
    }
  }
  if (!drawn) drawMapFallback(st, ctx, w, h);
  drawSelectionOverlay(st, ctx);
}
function hexPath(ctx, cx, cy, size) {
  ctx.beginPath();
  for (var i = 0; i < 6; i++) {
    var angle = Math.PI / 180 * (60 * i - 30);
    var x = cx + size * Math.cos(angle);
    var y = cy + size * Math.sin(angle);
    if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
  }
  ctx.closePath();
}
function drawMapFallback(st, ctx, w, h) {
  ctx.fillStyle = '#0a1a2a';
  ctx.fillRect(0, 0, w, h);
  var size = hexSize(st);
  var range = visibleHexRange(st);
  var index = tileIndex(st);
  var q, r, tile, pos;
  for (r = range.minR; r <= range.maxR; r++) {
    for (q = range.minQ; q <= range.maxQ; q++) {
      tile = index[tileKey(q, r)];
      if (!tile) continue;
      pos = hexToPixel(st, q, r);
      if (pos.x < -size * 2 || pos.y < -size * 2 ||
          pos.x > w + size * 2 || pos.y > h + size * 2) continue;
      var meta = TERRAIN_META[tile.terrain] || { color: '#555555' };
      hexPath(ctx, pos.x, pos.y, size * 0.98);
      ctx.fillStyle = meta.color;
      ctx.fill();
      if (tile.ownerId) {
        var owner = playerById(st.game, tile.ownerId);
        if (owner) {
          ctx.fillStyle = hexWithAlpha(playerColor(owner), 0.22);
          ctx.fill();
          ctx.strokeStyle = hexWithAlpha(playerColor(owner), 0.75);
          ctx.lineWidth = 1.6;
          ctx.stroke();
        }
      }
      if (st.settings.showGrid) {
        hexPath(ctx, pos.x, pos.y, size * 0.98);
        ctx.strokeStyle = 'rgba(0,0,0,0.28)';
        ctx.lineWidth = 1;
        ctx.stroke();
      }
      if (size > 17) {
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        var glyph = '';
        if (tile.feature && FEATURE_META[tile.feature]) glyph = FEATURE_META[tile.feature].icon;
        else if (tile.hills) glyph = '⛰️';
        if (glyph) {
          ctx.font = Math.round(size * 0.52) + 'px sans-serif';
          ctx.fillText(glyph, pos.x - size * 0.34, pos.y - size * 0.3);
        }
        if (tile.resource && RESOURCE_META[tile.resource]) {
          ctx.font = Math.round(size * 0.46) + 'px sans-serif';
          ctx.fillText(RESOURCE_META[tile.resource].icon,
            pos.x + size * 0.38, pos.y - size * 0.32);
        }
        if (tile.improvement && IMPROVEMENT_META[tile.improvement]) {
          ctx.font = Math.round(size * 0.44) + 'px sans-serif';
          ctx.fillText(IMPROVEMENT_META[tile.improvement].icon,
            pos.x + size * 0.36, pos.y + size * 0.36);
        }
        if (tile.district) {
          var district = districtById(tile.district);
          ctx.font = Math.round(size * 0.6) + 'px sans-serif';
          ctx.fillText(district && district.icon ? district.icon : '🏘️', pos.x, pos.y);
        }
        if (st.settings.showYields && size > 24 &&
            tile.terrain !== 'ocean' && tile.terrain !== 'mountain') {
          var y = tileBaseYields(tile);
          var text = YIELD_ORDER.filter(function (k) { return y[k] > 0; })
            .map(function (k) { return YIELD_META[k].icon + y[k]; }).join('');
          if (text) {
            ctx.font = Math.round(size * 0.3) + 'px sans-serif';
            ctx.fillStyle = 'rgba(255,255,255,0.92)';
            ctx.shadowColor = 'rgba(0,0,0,0.8)';
            ctx.shadowBlur = 3;
            ctx.fillText(text, pos.x, pos.y + size * 0.58);
            ctx.shadowBlur = 0;
          }
        }
      }
    }
  }
  citiesOf(st.game).forEach(function (city) {
    var p = hexToPixel(st, int(city.q), int(city.r));
    if (p.x < -80 || p.y < -80 || p.x > w + 80 || p.y > h + 80) return;
    var owner = playerById(st.game, city.ownerId);
    var color = owner ? playerColor(owner) : '#888888';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = Math.round(size * 0.95) + 'px sans-serif';
    ctx.fillText(city.isCapital || city.capital ? '👑' : '🏙️', p.x, p.y - size * 0.08);
    if (size > 15) {
      var label = city.name + ' ' + int(city.pop, 1);
      ctx.font = '700 ' + Math.max(10, Math.round(size * 0.36)) + 'px sans-serif';
      var textW = ctx.measureText(label).width + 12;
      ctx.fillStyle = 'rgba(10,14,22,0.85)';
      roundRect(ctx, p.x - textW / 2, p.y + size * 0.42, textW, size * 0.52, 5);
      ctx.fill();
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.4;
      ctx.stroke();
      ctx.fillStyle = '#ffffff';
      ctx.fillText(label, p.x, p.y + size * 0.68);
      var hp = num(city.hp, 100), maxHp = num(city.maxHp, 100);
      if (hp < maxHp) {
        ctx.fillStyle = 'rgba(0,0,0,0.6)';
        ctx.fillRect(p.x - textW / 2, p.y + size * 0.98, textW, 4);
        ctx.fillStyle = '#e05f5f';
        ctx.fillRect(p.x - textW / 2, p.y + size * 0.98,
          textW * clamp(hp / maxHp, 0, 1), 4);
      }
    }
  });
  unitsOf(st.game).forEach(function (unit) {
    var p = hexToPixel(st, int(unit.q), int(unit.r));
    if (p.x < -60 || p.y < -60 || p.x > w + 60 || p.y > h + 60) return;
    var owner = playerById(st.game, unit.ownerId);
    var color = owner ? playerColor(owner) : '#888888';
    var radius = Math.max(9, size * 0.4);
    ctx.beginPath();
    ctx.arc(p.x, p.y, radius, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(13,17,25,0.88)';
    ctx.fill();
    ctx.strokeStyle = color;
    ctx.lineWidth = 2.2;
    ctx.stroke();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = Math.round(radius * 1.15) + 'px sans-serif';
    ctx.fillText(unitIcon(unit), p.x, p.y + 1);
    var hp = num(unit.hp, 100);
    if (hp < 100) {
      ctx.fillStyle = 'rgba(0,0,0,0.65)';
      ctx.fillRect(p.x - radius, p.y + radius + 2, radius * 2, 4);
      ctx.fillStyle = hp > 50 ? '#57c98a' : hp > 25 ? '#f5b942' : '#e05f5f';
      ctx.fillRect(p.x - radius, p.y + radius + 2, radius * 2 * clamp(hp / 100, 0, 1), 4);
    }
    if (num(unit.moves) <= 0 && owner && owner.isHuman) {
      ctx.fillStyle = 'rgba(255,255,255,0.55)';
      ctx.font = Math.round(radius * 0.8) + 'px sans-serif';
      ctx.fillText('💤', p.x + radius * 0.8, p.y - radius * 0.8);
    }
  });
}
function roundRect(ctx, x, y, w, h, radius) {
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}
function hexWithAlpha(hex, alpha) {
  if (!hex || hex[0] !== '#' || hex.length < 7) return 'rgba(136,136,136,' + alpha + ')';
  var r = parseInt(hex.slice(1, 3), 16);
  var g = parseInt(hex.slice(3, 5), 16);
  var b = parseInt(hex.slice(5, 7), 16);
  return 'rgba(' + r + ',' + g + ',' + b + ',' + alpha + ')';
}
function drawSelectionOverlay(st, ctx) {
  var size = hexSize(st);
  function ring(q, r, color, width, scale) {
    var p = hexToPixel(st, q, r);
    hexPath(ctx, p.x, p.y, size * (scale || 0.98));
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.stroke();
  }
  if (st.hoverTile) ring(st.hoverTile.q, st.hoverTile.r, 'rgba(255,255,255,0.55)', 1.6);
  if (st.selTile) {
    var pulse = st.settings.animations ?
      0.94 + Math.sin(Date.now() / 280) * 0.04 : 0.97;
    ring(st.selTile.q, st.selTile.r, '#f5b942', 3, pulse);
  }
  var unit = selUnit(st);
  if (unit && num(unit.moves) > 0 && !st.mode) {
    hexesInRange(int(unit.q), int(unit.r), Math.max(1, Math.floor(num(unit.moves))))
      .forEach(function (h) {
        if (h.q === int(unit.q) && h.r === int(unit.r)) return;
        var tile = tileAtFast(st, h.q, h.r);
        if (!tile || tile.terrain === 'mountain' || tile.terrain === 'ocean') return;
        ring(h.q, h.r, 'rgba(90,169,230,0.4)', 1.4, 0.9);
      });
  }
  if (st.mode === 'buy-tile' || st.mode === 'place-district' || st.mode === 'place-wonder') {
    var city = selCity(st);
    if (city) {
      hexesInRange(int(city.q), int(city.r), 3).forEach(function (h) {
        var tile = tileAtFast(st, h.q, h.r);
        if (!tile) return;
        var valid = st.mode === 'buy-tile' ? !tile.ownerId :
          tile.terrain !== 'mountain' && tile.terrain !== 'ocean' && !tile.district;
        if (valid) ring(h.q, h.r, 'rgba(87,201,138,0.75)', 2, 0.9);
      });
    }
  }
}
function drawMinimapGuarded(st) {
  if (!st.minimap || !st.game) return;
  if (st.minimapWrapEl) {
    st.minimapWrapEl.style.display = st.settings.showMinimap ? '' : 'none';
  }
  if (!st.settings.showMinimap) return;
  var ctx = st.minimap.getContext('2d');
  if (!ctx) return;
  var drawn = false;
  if (hasApi('drawMinimap')) {
    try {
      civ.drawMinimap(ctx, st.game, st.camera,
        { width: st.minimap.width, height: st.minimap.height });
      drawn = true;
    } catch (e) {
      try { civ.drawMinimap(st.minimap, st.game, st.camera); drawn = true; }
      catch (e2) { drawn = false; }
    }
  }
  if (!drawn) drawMinimapFallback(st, ctx);
}
function drawMinimapFallback(st, ctx) {
  var w = st.minimap.width, h = st.minimap.height;
  ctx.fillStyle = '#0a1a2a';
  ctx.fillRect(0, 0, w, h);
  var mw = mapWidth(st.game), mh = mapHeight(st.game);
  var cellW = w / mw, cellH = h / mh;
  gameTiles(st.game).forEach(function (tile) {
    var meta = TERRAIN_META[tile.terrain] || { color: '#555' };
    ctx.fillStyle = meta.color;
    ctx.fillRect(tileQ(tile) * cellW, tileR(tile) * cellH,
      Math.ceil(cellW), Math.ceil(cellH));
    if (tile.ownerId) {
      var owner = playerById(st.game, tile.ownerId);
      if (owner) {
        ctx.fillStyle = hexWithAlpha(playerColor(owner), 0.45);
        ctx.fillRect(tileQ(tile) * cellW, tileR(tile) * cellH,
          Math.ceil(cellW), Math.ceil(cellH));
      }
    }
  });
  citiesOf(st.game).forEach(function (city) {
    var owner = playerById(st.game, city.ownerId);
    ctx.fillStyle = owner ? playerColor(owner) : '#fff';
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 1;
    var x = int(city.q) * cellW, y = int(city.r) * cellH;
    ctx.fillRect(x - 2.5, y - 2.5, 5, 5);
    ctx.strokeRect(x - 2.5, y - 2.5, 5, 5);
  });
  var range = visibleHexRange(st);
  ctx.strokeStyle = 'rgba(245,185,66,0.9)';
  ctx.lineWidth = 1.6;
  ctx.strokeRect(
    clamp(range.minQ, 0, mw) * cellW, clamp(range.minR, 0, mh) * cellH,
    clamp(range.maxQ - range.minQ, 1, mw) * cellW,
    clamp(range.maxR - range.minR, 1, mh) * cellH);
}

/* ====================== side panel ====================== */

function renderSide(st) {
  if (!st.sideTabsEl || !st.sideBodyEl || !st.game) return;
  clear(st.sideTabsEl);
  var player = human(st);
  var cityCount = player ? citiesOfPlayer(st.game, player.id).length : 0;
  var unitCount = player ? unitsOfPlayer(st.game, player.id).length : 0;
  add(st.sideTabsEl, tabBar([
    { id: 'selection', icon: '🎯', label: '選取' },
    { id: 'cities', icon: '🏙️', label: '城市', badge: cityCount },
    { id: 'units', icon: '🪖', label: '單位', badge: unitCount },
    { id: 'log', icon: '📜', label: '紀錄' }
  ], st.sideTab, function (id) { st.sideTab = id; renderSide(st); }));
  clear(st.sideBodyEl);
  if (st.sideTab === 'cities') renderCityList(st, st.sideBodyEl);
  else if (st.sideTab === 'units') renderUnitList(st, st.sideBodyEl);
  else if (st.sideTab === 'log') renderLogPanel(st, st.sideBodyEl);
  else renderSelection(st, st.sideBodyEl);
}
function renderSelection(st, body) {
  var unit = selUnit(st);
  var city = selCity(st);
  if (unit) { renderUnitPanel(st, body, unit); return; }
  if (city) { renderCityPanel(st, body, city); return; }
  if (st.selTile) {
    var tile = tileAtFast(st, st.selTile.q, st.selTile.r);
    if (tile) { renderTilePanel(st, body, tile); return; }
  }
  add(body, emptyBox('點擊地圖上的單位、城市或格子查看詳情。\n右鍵可命令已選單位移動或攻擊。'));
  renderEmpireSummary(st, body);
}
function renderEmpireSummary(st, body) {
  var player = human(st);
  if (!player) return;
  add(body, sectionTitle('🏛️ 帝國總覽'));
  var y = empireYields(st.game, player.id);
  YIELD_ORDER.forEach(function (kind) {
    add(body, kvRow(YIELD_META[kind].icon + ' ' + YIELD_META[kind].label + '/回合',
      fmtSigned(y[kind])));
  });
  add(body, kvRow('🪙 金庫', fmt(player.gold)));
  add(body, kvRow('🕊️ 信仰儲備', fmt(player.faith)));
  add(body, kvRow('🏙️ 城市', citiesOfPlayer(st.game, player.id).length + ' 座'));
  add(body, kvRow('🪖 軍事力量', fmt(militaryStrength(st.game, player.id))));
  add(body, kvRow('🏆 分數', fmt(scoreOf(st.game, player))));
  var tips = advisorTipsOf(st).slice(0, 2);
  if (tips.length) {
    add(body, sectionTitle('🧑‍🏫 顧問提示'));
    tips.forEach(function (tip) { add(body, tipCard(tip)); });
  }
}
function renderCityList(st, body) {
  var player = human(st);
  add(body, sectionTitle('🏙️ 我的城市'));
  if (!player) { add(body, emptyBox('尚無玩家')); return; }
  var cities = citiesOfPlayer(st.game, player.id)
    .slice().sort(function (a, b) { return int(b.pop) - int(a.pop); });
  if (!cities.length) {
    add(body, emptyBox('尚未建立城市。選取拓荒者並按「建立城市」。'));
    return;
  }
  cities.forEach(function (city) {
    var y = cityYieldsOf(st.game, city);
    var queue = productionQueueOf(city);
    var current = queue[0];
    var row = btn('', 'kciv-leader-row' +
      (String(st.selCityId) === String(city.id) ? ' kciv-on' : ''),
      function () { selectCity(st, city.id, true); });
    add(row, el('span', 'kciv-civ-icon', city.isCapital || city.capital ? '👑' : '🏙️'));
    var main = colEl();
    main.style.flex = '1';
    add(main, el('b', null, city.name + '（人口 ' + int(city.pop, 1) + '）'));
    add(main, el('span', 'kciv-note',
      '🌾' + fmtSigned(y.food - int(city.pop, 1) * 2) + ' ⚙️' + fmt(y.production) +
      ' 🪙' + fmtSigned(y.gold) + ' 🔬' + fmt(y.science) + ' 🎭' + fmt(y.culture)));
    add(main, el('span', 'kciv-note', current ?
      '生產中：' + productionItemName(current) + '（' +
        turnsText(productionItemCost(current) - num(current.progress), y.production) + '）' :
      '⚠️ 未選擇生產項目'));
    add(row, main);
    add(body, row);
  });
  var totalPop = cities.reduce(function (s, c) { return s + int(c.pop, 1); }, 0);
  add(body, kvRow('總人口', fmt(totalPop)));
  add(body, kvRow('城市數量', cities.length + ' 座'));
}
function renderUnitList(st, body) {
  var player = human(st);
  add(body, sectionTitle('🪖 我的單位'));
  if (!player) { add(body, emptyBox('尚無玩家')); return; }
  var units = unitsOfPlayer(st.game, player.id).slice().sort(function (a, b) {
    return num(b.moves) - num(a.moves);
  });
  if (!units.length) { add(body, emptyBox('目前沒有單位。')); return; }
  units.forEach(function (unit) {
    var row = btn('', 'kciv-leader-row' +
      (String(st.selUnitId) === String(unit.id) ? ' kciv-on' : ''),
      function () { selectUnit(st, unit.id, true); });
    add(row, el('span', 'kciv-civ-icon', unitIcon(unit)));
    var main = colEl();
    main.style.flex = '1';
    add(main, el('b', null, unitDisplayName(unit) +
      (unit.level ? '（等級 ' + unit.level + '）' : '')));
    add(main, el('span', 'kciv-note',
      '❤️ ' + int(unit.hp, 100) + '・👣 ' + fmt(unit.moves) + '/' +
      fmt(unit.maxMoves != null ? unit.maxMoves : unit.moves) +
      '・位置 (' + int(unit.q) + ', ' + int(unit.r) + ')' +
      (unit.fortified ? '・駐防中' : '') + (unit.sleeping ? '・睡眠中' : '')));
    add(row, main);
    if (num(unit.moves) > 0 && !unit.fortified && !unit.sleeping) {
      add(row, badge('可行動', 'kciv-badge-good'));
    }
    add(body, row);
  });
  add(body, btn('⏭️ 下一個可行動單位（Tab）', 'kciv-primary', function () {
    cycleUnits(st);
  }));
}
var LOG_FILTERS = [
  { id: 'all', label: '全部' }, { id: 'war', label: '⚔️ 戰爭' },
  { id: 'city', label: '🏙️ 城市' }, { id: 'tech', label: '🔬 科技' },
  { id: 'diplomacy', label: '🤝 外交' }, { id: 'wonder', label: '⭐ 奇觀' },
  { id: 'religion', label: '🕊️ 宗教' }, { id: 'combat', label: '💥 戰鬥' }
];
function renderLogPanel(st, body) {
  add(body, sectionTitle('📜 事件紀錄'));
  var search = textInput(st.logSearch, '搜尋紀錄…');
  on(search, 'input', debounce(function () {
    st.logSearch = search.value;
    renderSide(st);
    var input = st.sideBodyEl.querySelector('.kciv-input');
    if (input) { input.focus(); input.setSelectionRange(input.value.length, input.value.length); }
  }, 250));
  add(body, search);
  var filterRow = rowEl();
  LOG_FILTERS.forEach(function (filter) {
    add(filterRow, btn(filter.label,
      'kciv-small' + (st.logFilter === filter.id ? ' kciv-on' : ''),
      function () { st.logFilter = filter.id; renderSide(st); }));
  });
  add(body, filterRow);
  var entries = (st.game.log || []).slice().reverse().filter(function (entry) {
    if (st.logFilter !== 'all' && entry.type !== st.logFilter) return false;
    if (st.logSearch && !includesCI(entry.text, st.logSearch)) return false;
    return true;
  });
  if (!entries.length) { add(body, emptyBox('沒有符合的紀錄。')); return; }
  entries.slice(0, 160).forEach(function (entry) {
    var row = el('div', 'kciv-log-entry');
    add(row, el('span', 'kciv-log-turn', '回合 ' + int(entry.turn, 1)));
    add(row, el('span', 'kciv-log-icon', LOG_ICONS[entry.type] || 'ℹ️'));
    add(row, el('span', null, entry.text));
    add(body, row);
  });
  if (entries.length > 160) {
    add(body, note('僅顯示最近 160 筆（共 ' + entries.length + ' 筆）。'));
  }
}
function renderTilePanel(st, body, tile) {
  var terrain = TERRAIN_META[tile.terrain] || { label: tile.terrain, icon: '⬡' };
  var portrait = el('div', 'kciv-portrait');
  add(portrait, el('div', 'kciv-portrait-icon', terrain.icon));
  var head = colEl();
  add(head, el('h3', null, terrain.label + (tile.hills ? '丘陵' : '')));
  add(head, el('span', 'kciv-sub', '格子 (' + tileQ(tile) + ', ' + tileR(tile) + ')'));
  add(portrait, head);
  add(body, portrait);
  if (tile.feature && FEATURE_META[tile.feature]) {
    add(body, kvRow('地貌', FEATURE_META[tile.feature].icon + ' ' + FEATURE_META[tile.feature].label));
  }
  if (tile.resource && RESOURCE_META[tile.resource]) {
    var res = RESOURCE_META[tile.resource];
    add(body, kvRow('資源', res.icon + ' ' + res.label + '（' +
      ({ bonus: '加成', strategic: '戰略', luxury: '奢侈' }[res.kind] || res.kind) + '）'));
  }
  if (tile.river) add(body, kvRow('河流', '🏞️ 有（住房與商業加成）'));
  if (tile.improvement && IMPROVEMENT_META[tile.improvement]) {
    add(body, kvRow('改良設施', IMPROVEMENT_META[tile.improvement].icon + ' ' +
      IMPROVEMENT_META[tile.improvement].label));
  }
  if (tile.district) {
    var district = districtById(tile.district);
    add(body, kvRow('區域', (district && district.icon ? district.icon + ' ' : '') +
      (district ? entryName(district) : tile.district)));
  }
  if (tile.appeal != null) add(body, kvRow('魅力', int(tile.appeal)));
  if (tile.ownerId) {
    var owner = playerById(st.game, tile.ownerId);
    add(body, kvRow('歸屬', owner ? playerIcon(owner) + ' ' + playerName(owner) : tile.ownerId));
  } else {
    add(body, kvRow('歸屬', '無主之地'));
  }
  add(body, sectionTitle('產出'));
  var y = tileBaseYields(tile);
  var anyYield = false;
  YIELD_ORDER.forEach(function (kind) {
    if (y[kind] > 0) {
      anyYield = true;
      add(body, kvRow(YIELD_META[kind].icon + ' ' + YIELD_META[kind].label, '+' + fmt(y[kind])));
    }
  });
  if (!anyYield) add(body, note('此格子不提供產出。'));
  var city = cityAt(st.game, tileQ(tile), tileR(tile));
  if (city) {
    add(body, btn('🏙️ 查看城市：' + city.name, 'kciv-primary', function () {
      selectCity(st, city.id, false);
    }));
  }
  var unitsHere = unitsAt(st.game, tileQ(tile), tileR(tile));
  if (unitsHere.length) {
    add(body, sectionTitle('此格單位'));
    unitsHere.forEach(function (unit) {
      var owner = playerById(st.game, unit.ownerId);
      add(body, btn(unitIcon(unit) + ' ' + unitDisplayName(unit) + '（' +
        (owner ? playerName(owner) : '?') + '）', 'kciv-small', function () {
          selectUnit(st, unit.id, false);
        }));
    });
  }
  if (tile.terrain !== 'ocean' && tile.terrain !== 'mountain' && !city) {
    add(body, note('拓荒者可在此附近建立城市；建造者可改良資源格。'));
  }
}

/* ====================== unit panel ====================== */

function renderUnitPanel(st, body, unit) {
  var player = human(st);
  var owner = playerById(st.game, unit.ownerId);
  var isOwn = player && String(unit.ownerId) === String(player.id);
  var def = unitDefById(unit.type);
  var portrait = el('div', 'kciv-portrait');
  var iconBox = el('div', 'kciv-portrait-icon', unitIcon(unit));
  if (owner) iconBox.style.borderColor = playerColor(owner);
  add(portrait, iconBox);
  var head = colEl();
  add(head, el('h3', null, unitDisplayName(unit)));
  add(head, el('span', 'kciv-sub',
    (UNIT_CLASS_LABEL[unitClass(unit)] || unitClass(unit)) + '・' +
    (owner ? playerIcon(owner) + ' ' + playerName(owner) : '未知') +
    (unit.level ? '・等級 ' + unit.level : '')));
  add(portrait, head);
  add(body, portrait);
  var hp = num(unit.hp, 100);
  add(body, labeledBar('❤️ 生命', hp, int(hp) + ' / 100', 'kciv-bar-hp'));
  var maxMoves = num(unit.maxMoves != null ? unit.maxMoves :
    (def && def.moves != null ? def.moves : unit.moves), 2);
  add(body, kvRow('👣 移動力', fmt(unit.moves) + ' / ' + fmt(maxMoves)));
  var strength = num(unit.strength != null ? unit.strength : (def && def.strength));
  if (strength) add(body, kvRow('⚔️ 戰鬥力', fmt(strength)));
  var ranged = num(unit.rangedStrength != null ? unit.rangedStrength :
    (def && def.rangedStrength));
  if (ranged) add(body, kvRow('🏹 遠程戰鬥力', fmt(ranged) +
    (def && def.range ? '（射程 ' + def.range + '）' : '')));
  if (unit.xp != null) {
    var xpNext = num(unit.xpNext, 15 + int(unit.level, 1) * 10);
    add(body, labeledBar('⭐ 經驗', pct(unit.xp, xpNext),
      int(unit.xp) + ' / ' + int(xpNext), 'kciv-bar-gold'));
  }
  if (unit.charges != null) add(body, kvRow('🔨 建造次數', int(unit.charges)));
  if (unit.builds != null) add(body, kvRow('🔨 建造次數', int(unit.builds)));
  if (unit.spreads != null) add(body, kvRow('🕊️ 傳播次數', int(unit.spreads)));
  if (unit.destination) {
    add(body, kvRow('🧭 目的地', '(' + int(unit.destination.q) + ', ' +
      int(unit.destination.r) + ')'));
  }
  var status = [];
  if (unit.fortified) status.push('🛡️ 駐防中');
  if (unit.sleeping) status.push('💤 睡眠中');
  if (unit.healing) status.push('🩺 治療中');
  if (unit.embarked) status.push('⛵ 已登船');
  if (status.length) add(body, kvRow('狀態', status.join('・')));
  if (unit.promotions && unit.promotions.length) {
    add(body, sectionTitle('晉升'));
    var promoRow = rowEl();
    unit.promotions.forEach(function (promoId) {
      var promo = findPromotion(unit, promoId);
      add(promoRow, chip('⬆️ ' + (promo ? promo.name : promoId), '',
        promo ? promo.effect : ''));
    });
    add(body, promoRow);
  }
  var tile = tileAtFast(st, int(unit.q), int(unit.r));
  if (tile) add(body, note('所在格子：' + tileSummaryText(st, tile,
    { q: int(unit.q), r: int(unit.r) })));
  if (!isOwn) {
    add(body, note('這是其他文明的單位。'));
    if (owner && !isCityState(owner)) {
      add(body, btn('🤝 外交：' + leaderName(owner), '', function () {
        st.diploTargetId = owner.id;
        openPanel(st, 'diplomacy');
      }));
    }
    return;
  }
  add(body, sectionTitle('行動'));
  var grid = el('div', 'kciv-action-grid');
  unitActions(st, unit).forEach(function (action) {
    var b = el('button', 'kciv-action' + (action.on ? ' kciv-on' : ''));
    b.type = 'button';
    b.disabled = !!action.disabled;
    if (action.title) b.title = action.title;
    add(b, el('span', 'kciv-action-icon', action.icon));
    add(b, el('span', null, action.label));
    if (action.key) add(b, el('span', 'kciv-action-key', action.key));
    on(b, 'click', function () { if (!action.disabled) action.fn(); });
    add(grid, b);
  });
  add(body, grid);
  var promoChoices = promotionChoicesOf(st, unit);
  if (promoChoices.length) {
    add(body, sectionTitle('⬆️ 選擇晉升'));
    promoChoices.forEach(function (promo) {
      var card = btn('', 'kciv-prod-item', function () {
        promoteAction(st, unit, promo.id);
      });
      add(card, el('span', 'kciv-prod-icon', '⬆️'));
      var main = colEl('kciv-prod-main');
      add(main, el('span', 'kciv-prod-name', promo.name));
      add(main, el('span', 'kciv-prod-desc', promo.effect || ''));
      add(card, main);
      add(body, card);
    });
  }
  var upgrade = upgradeOptionOf(st, unit);
  if (upgrade) {
    add(body, sectionTitle('🔼 升級'));
    add(body, btn('升級為 ' + upgrade.name + '（' + fmt(upgrade.cost) + ' 金幣）',
      'kciv-primary', function () { upgradeAction(st, unit, upgrade); }));
  }
}
function findPromotion(unit, promoId) {
  var list = PROMOTIONS[unitClass(unit)] || [];
  return entryById(list, promoId);
}
function promotionChoicesOf(st, unit) {
  var fromApi = callApi('promotionChoices', null, st.game, unit.id);
  if (isArr(fromApi) && fromApi.length) {
    return fromApi.map(function (p) {
      return typeof p === 'string' ? (findPromotion(unit, p) || { id: p, name: p }) : p;
    });
  }
  var xp = num(unit.xp);
  var level = int(unit.level, 1);
  var needed = 15 + level * 10;
  if (xp < needed && !unit.pendingPromotion) return [];
  var owned = (unit.promotions || []).map(String);
  return (PROMOTIONS[unitClass(unit)] || [])
    .filter(function (p) { return owned.indexOf(String(p.id)) < 0; })
    .slice(0, 2);
}
function promoteAction(st, unit, promoId) {
  var result = callApi('promoteUnit', null, st.game, unit.id, promoId);
  if (result === false) { toast(st, '晉升失敗'); return; }
  if (result == null && !hasApi('promoteUnit')) {
    if (!isArr(unit.promotions)) unit.promotions = [];
    unit.promotions.push(promoId);
    unit.level = int(unit.level, 1) + 1;
    unit.hp = Math.min(100, num(unit.hp, 100) + 50);
    unit.pendingPromotion = false;
    var promo = findPromotion(unit, promoId);
    pushNotification(st, '單位晉升', unitDisplayName(unit) + ' 獲得晉升：' +
      (promo ? promo.name : promoId), 'info');
  }
  refreshAll(st);
}
var UPGRADE_PATH = {
  warrior: 'swordsman', slinger: 'archer', spearman: 'pikeman',
  horseman: 'knight', swordsman: 'musketman', archer: 'crossbowman',
  knight: 'cavalry', pikeman: 'musketman', musketman: 'infantry',
  crossbowman: 'field_cannon', catapult: 'bombard', galley: 'frigate',
  cavalry: 'tank', infantry: 'mechanized_infantry', tank: 'modern_armor'
};
function upgradeOptionOf(st, unit) {
  if (unit.upgradeTo) {
    var def = unitDefById(unit.upgradeTo);
    return { id: unit.upgradeTo, name: def ? entryName(def) : unit.upgradeTo,
      cost: num(unit.upgradeCost, 100) };
  }
  var nextId = UPGRADE_PATH[unit.type];
  if (!nextId) return null;
  var next = unitDefById(nextId);
  if (!next) return null;
  var player = human(st);
  if (next.requiresTech && player && !hasTech(player, next.requiresTech)) return null;
  return { id: nextId, name: entryName(next),
    cost: Math.max(30, Math.round((costOf(next) - costOf(unitDefById(unit.type))) * 1.5)) };
}
function upgradeAction(st, unit, upgrade) {
  var player = human(st);
  confirmDialog(st, '🔼 升級單位',
    '以 ' + fmt(upgrade.cost) + ' 金幣將 ' + unitDisplayName(unit) +
    ' 升級為 ' + upgrade.name + '？目前金幣：' + fmt(player ? player.gold : 0),
    function () {
      var result = callApi('upgradeUnit', null, st.game, unit.id);
      if (result === false) { toast(st, '升級失敗（金幣或資源不足）'); return; }
      if (result == null && !hasApi('upgradeUnit')) {
        if (player && num(player.gold) < upgrade.cost) { toast(st, '金幣不足'); return; }
        if (player) player.gold = num(player.gold) - upgrade.cost;
        unit.type = upgrade.id;
        unit.moves = 0;
        pushNotification(st, '單位升級', '已升級為 ' + upgrade.name, 'info');
      }
      refreshAll(st);
    });
}
function unitActions(st, unit) {
  var actions = [];
  var noMoves = num(unit.moves) <= 0;
  actions.push({ icon: '🚶', label: '移動', key: 'M', disabled: noMoves,
    on: st.mode === 'move', title: '點擊目的地（或直接右鍵地圖）',
    fn: function () { setMode(st, st.mode === 'move' ? null : 'move'); refreshAll(st); } });
  if (!isCivilian(unit)) {
    actions.push({ icon: '⚔️', label: '攻擊', key: 'A', disabled: noMoves,
      on: st.mode === 'attack', title: '點擊敵方單位或城市',
      fn: function () { setMode(st, st.mode === 'attack' ? null : 'attack'); refreshAll(st); } });
    actions.push({ icon: '🛡️', label: unit.fortified ? '解除駐防' : '駐防', key: 'F',
      title: '防禦加成，持續到下令移動',
      fn: function () {
        unit.fortified = !unit.fortified;
        if (unit.fortified) { unit.moves = 0; unit.sleeping = false; }
        refreshAll(st);
      } });
  }
  actions.push({ icon: '🩺', label: '治療', key: 'H', disabled: num(unit.hp, 100) >= 100,
    title: '原地休息回復生命',
    fn: function () {
      unit.healing = true; unit.fortified = true; unit.moves = 0;
      toast(st, unitDisplayName(unit) + ' 開始治療');
      refreshAll(st);
    } });
  actions.push({ icon: '💤', label: unit.sleeping ? '喚醒' : '睡眠', key: 'S',
    title: '跳過回合直到喚醒',
    fn: function () {
      unit.sleeping = !unit.sleeping;
      if (unit.sleeping) unit.moves = 0;
      refreshAll(st);
    } });
  actions.push({ icon: '⏭️', label: '跳過', key: 'Space', disabled: noMoves,
    title: '本回合不再行動',
    fn: function () { unit.skipped = true; unit.moves = 0; cycleUnits(st); refreshAll(st); } });
  if (!isCivilian(unit)) {
    var tile = tileAtFast(st, int(unit.q), int(unit.r));
    var canPillage = tile && (tile.improvement || tile.district);
    actions.push({ icon: '🔥', label: '劫掠', key: 'P', disabled: !canPillage || noMoves,
      title: canPillage ? '破壞改良設施並獲得產出' : '此格沒有可劫掠的設施',
      fn: function () { pillageAction(st, unit, tile); } });
  }
  if (unit.type === 'settler') {
    actions.push({ icon: '🏙️', label: '建立城市', key: 'B',
      title: '在此格建立新城市',
      fn: function () { foundCityAction(st, unit, int(unit.q), int(unit.r)); } });
  }
  if (unit.type === 'builder') {
    actions.push({ icon: '🔨', label: '建造改良', key: 'B',
      title: '選擇改良設施',
      fn: function () { openBuildMenu(st, unit); } });
  }
  if (unit.type === 'trader') {
    actions.push({ icon: '🐫', label: '貿易路線',
      title: '查看可用貿易路線',
      fn: function () { openTradeRoutePicker(st, null); } });
  }
  if (unitClass(unit) === 'religious' || unit.type === 'missionary' || unit.type === 'apostle') {
    actions.push({ icon: '🕊️', label: '傳播宗教',
      title: '點擊目標城市傳播信仰',
      fn: function () { setMode(st, 'spread-religion'); refreshAll(st); } });
  }
  if (unit.type === 'spy') {
    actions.push({ icon: '🕵️', label: '間諜行動',
      title: '竊取科技、破壞區域等（示意）',
      fn: function () { openSpyMenu(st, unit); } });
  }
  actions.push({ icon: '🗑️', label: '解散', title: '解散單位（領土內回收部分金幣）',
    fn: function () {
      confirmDialog(st, '解散單位', '確定要解散 ' + unitDisplayName(unit) + ' 嗎？',
        function () {
          var result = callApi('deleteUnit', null, st.game, unit.id);
          if (result == null && !hasApi('deleteUnit')) {
            st.game.units = st.game.units.filter(function (u) { return u !== unit; });
          }
          st.selUnitId = null;
          refreshAll(st);
        });
    } });
  return actions;
}
function pillageAction(st, unit, tile) {
  var result = callApi('pillage', null, st.game, unit.id);
  if (result === false) { toast(st, '劫掠失敗'); return; }
  if (result == null && !hasApi('pillage')) {
    var player = human(st);
    var gains = { gold: 25, faith: 0, science: 0, culture: 0 };
    if (tile.district === 'campus') gains.science = 30;
    if (tile.district === 'holy_site') gains.faith = 30;
    if (tile.district === 'theater_square') gains.culture = 30;
    if (player) {
      player.gold = num(player.gold) + gains.gold;
      player.faith = num(player.faith) + gains.faith;
    }
    tile.improvement = null;
    tile.pillaged = true;
    unit.moves = Math.max(0, num(unit.moves) - 1);
    pushNotification(st, '劫掠', unitDisplayName(unit) + ' 劫掠了格子，獲得 ' +
      Object.keys(gains).filter(function (k) { return gains[k] > 0; })
        .map(function (k) { return YIELD_META[k].icon + gains[k]; }).join(' '), 'combat');
  }
  refreshAll(st);
}
function openBuildMenu(st, unit) {
  var tile = tileAtFast(st, int(unit.q), int(unit.r));
  openDialog(st, {
    title: '🔨 建造改良設施',
    build: function (body, close) {
      add(body, note('目前格子：' + (tile ? tileSummaryText(st, tile,
        { q: int(unit.q), r: int(unit.r) }) : '未知') +
        '。建造將消耗一次建造次數。'));
      var options = [
        { id: 'farm', hint: '草原/平原：食物 +1' },
        { id: 'mine', hint: '丘陵：生產力 +1' },
        { id: 'quarry', hint: '石材等資源：生產力 +1' },
        { id: 'pasture', hint: '牛/羊/馬：食物與生產力 +1' },
        { id: 'camp', hint: '鹿/毛皮/象牙：食物與金幣 +1' },
        { id: 'plantation', hint: '奢侈作物：食物與金幣 +1' },
        { id: 'fishing_boats', hint: '魚/螃蟹/珍珠：食物 +1' },
        { id: 'lumber_mill', hint: '森林：生產力 +1' },
        { id: 'fort', hint: '防禦工事' },
        { id: 'seaside_resort', hint: '魅力高的海岸：金幣與觀光' }
      ];
      options.forEach(function (opt) {
        var meta = IMPROVEMENT_META[opt.id];
        var card = btn('', 'kciv-prod-item', function () {
          close();
          buildImprovementAction(st, unit, opt.id, { q: int(unit.q), r: int(unit.r) });
        });
        add(card, el('span', 'kciv-prod-icon', meta ? meta.icon : '🔨'));
        var main = colEl('kciv-prod-main');
        add(main, el('span', 'kciv-prod-name', meta ? meta.label : opt.id));
        add(main, el('span', 'kciv-prod-desc', opt.hint));
        add(card, main);
        add(body, card);
      });
      add(body, btn('在其他格子建造…', '', function () {
        close();
        setMode(st, 'build', { improvement: 'farm' });
        toast(st, '點擊要建造農場的格子');
        refreshAll(st);
      }));
    }
  });
}
function openSpyMenu(st, unit) {
  openDialog(st, {
    title: '🕵️ 間諜行動（示意）',
    build: function (body, close) {
      var missions = [
        ['🔬 竊取科技', '從目標文明竊取尤里卡。'],
        ['💰 竊取金庫', '竊取目標城市金幣。'],
        ['🏭 破壞工業區', '使工業區癱瘓數回合。'],
        ['🎭 竊取巨作', '從劇院廣場竊取巨作。'],
        ['🗳️ 操縱城邦', '移除目標使節。'],
        ['🛡️ 防諜', '駐守自家城市防範敵方間諜。']
      ];
      missions.forEach(function (mission) {
        var card = btn('', 'kciv-prod-item', function () {
          close();
          unit.moves = 0;
          pushNotification(st, '間諜行動', mission[0] + ' 已開始（示意）。', 'diplomacy');
          refreshAll(st);
        });
        var main = colEl('kciv-prod-main');
        add(main, el('span', 'kciv-prod-name', mission[0]));
        add(main, el('span', 'kciv-prod-desc', mission[1]));
        add(card, main);
        add(body, card);
      });
    }
  });
}
function spreadReligionAction(st, unit, targetCity) {
  var result = callApi('spreadReligion', null, st.game, unit.id, targetCity.id);
  if (result === false) { toast(st, '無法傳播宗教'); return; }
  if (result == null && !hasApi('spreadReligion')) {
    if (unit.spreads != null) unit.spreads = Math.max(0, int(unit.spreads) - 1);
    unit.moves = Math.max(0, num(unit.moves) - 1);
    pushNotification(st, '傳播宗教', unitDisplayName(unit) + ' 在 ' +
      targetCity.name + ' 傳播了信仰。', 'religion');
    if (unit.spreads != null && unit.spreads <= 0) {
      st.game.units = st.game.units.filter(function (u) { return u !== unit; });
      st.selUnitId = null;
    }
  }
  refreshAll(st);
}

/* ====================== city panel ====================== */

function renderCityPanel(st, body, city) {
  var player = human(st);
  var owner = playerById(st.game, city.ownerId);
  var isOwn = player && String(city.ownerId) === String(player.id);
  var y = cityYieldsOf(st.game, city);
  var growth = growthInfo(st.game, city);
  var portrait = el('div', 'kciv-portrait');
  var iconBox = el('div', 'kciv-portrait-icon',
    city.isCapital || city.capital ? '👑' : '🏙️');
  if (owner) iconBox.style.borderColor = playerColor(owner);
  add(portrait, iconBox);
  var head = colEl();
  add(head, el('h3', null, city.name));
  add(head, el('span', 'kciv-sub',
    '人口 ' + int(city.pop, 1) + '・' +
    (owner ? playerIcon(owner) + ' ' + playerName(owner) : '未知') +
    (city.isCapital || city.capital ? '・首都' : '') +
    (city.occupied ? '・占領中' : '')));
  add(portrait, head);
  add(body, portrait);
  var hp = num(city.hp, 100), maxHp = num(city.maxHp, 100);
  if (hp < maxHp) {
    add(body, labeledBar('🛡️ 城市防禦', pct(hp, maxHp),
      int(hp) + ' / ' + int(maxHp), 'kciv-bar-hp'));
  }
  add(body, sectionTitle('產出（每回合）'));
  YIELD_ORDER.forEach(function (kind) {
    var value = kind === 'food' ? growth.surplus : y[kind];
    var label = YIELD_META[kind].icon + ' ' + YIELD_META[kind].label +
      (kind === 'food' ? '（盈餘）' : '');
    add(body, kvRow(label, fmtSigned(value),
      value < 0 ? 'kciv-bad' : ''));
  });
  add(body, sectionTitle('成長與宜居'));
  add(body, labeledBar('🌾 食物儲備', pct(growth.foodStored, growth.foodNeeded),
    progressText(growth.foodStored, growth.foodNeeded) + '・' +
    (isFinite(growth.turns) ? growth.turns + ' 回合成長' : '不會成長'),
    'kciv-bar-food'));
  add(body, kvRow('🏠 住房', fmt(growth.housing) + '（人口 ' + growth.pop + '）' +
    (growth.housingFactor < 1 ? ' ⚠️ 成長受限' : '')));
  var amenity = amenityStatus(city, growth);
  add(body, kvRow('🎪 宜居度', amenity.icon + ' ' + amenity.label +
    '（' + fmt(growth.amenities) + ' / 需求 ' + growth.amenityNeed + '）'));
  add(body, note(amenity.effect));
  if (city.loyalty != null) {
    add(body, labeledBar('❤️ 忠誠度', num(city.loyalty),
      int(city.loyalty) + ' / 100', num(city.loyalty) < 50 ? 'kciv-bar-hp' : ''));
  }
  if (city.religion || city.majorityReligion) {
    add(body, kvRow('🕊️ 主流宗教', str(city.majorityReligion || city.religion)));
  }
  if (!isOwn) {
    add(body, note('這是其他文明的城市。'));
    if (owner && !isCityState(owner)) {
      add(body, btn('🤝 外交：' + leaderName(owner), '', function () {
        st.diploTargetId = owner.id;
        openPanel(st, 'diplomacy');
      }));
    }
    renderCityBuildings(st, body, city);
    return;
  }
  renderCityProduction(st, body, city, y);
  renderCityFocus(st, body, city);
  renderCityBuildings(st, body, city);
  renderCityActions(st, body, city);
}
function renderCityProduction(st, body, city, y) {
  add(body, sectionTitle('⚙️ 生產'));
  var queue = productionQueueOf(city);
  if (queue.length) {
    queue.forEach(function (item, index) {
      var row = el('div', 'kciv-queue-item');
      add(row, el('span', 'kciv-prod-icon', productionItemIcon(item)));
      var main = colEl('kciv-prod-main');
      add(main, el('span', 'kciv-prod-name',
        (index === 0 ? '' : (index + 1) + '. ') + productionItemName(item)));
      var cost = productionItemCost(item);
      var progress = num(item.progress);
      add(main, barEl(pct(progress, cost), 'kciv-bar-gold',
        fmt(progress) + '/' + fmt(cost) + '・' +
        turnsText(cost - progress, y.production)));
      add(row, main);
      if (index > 0) {
        add(row, btn('⬆️', 'kciv-small', function () {
          moveQueueItem(st, city, index, -1);
        }, '上移'));
      }
      if (index < queue.length - 1) {
        add(row, btn('⬇️', 'kciv-small', function () {
          moveQueueItem(st, city, index, 1);
        }, '下移'));
      }
      add(row, btn('✕', 'kciv-small kciv-danger', function () {
        removeQueueItem(st, city, index);
      }, '移除'));
      add(body, row);
    });
  } else {
    add(body, emptyBox('尚未選擇生產項目 — 從下方清單選擇。'));
  }
  var filterRow = rowEl();
  [['all', '全部'], ['unit', '🪖 單位'], ['building', '🏛️ 建築'],
   ['district', '🏘️ 區域'], ['wonder', '⭐ 奇觀'], ['project', '📋 計畫']
  ].forEach(function (filter) {
    add(filterRow, btn(filter[1],
      'kciv-small' + (st.prodFilter === filter[0] ? ' kciv-on' : ''),
      function () { st.prodFilter = filter[0]; renderSide(st); }));
  });
  add(body, filterRow);
  var search = textInput(st.prodSearch, '搜尋生產項目…');
  on(search, 'input', debounce(function () {
    st.prodSearch = search.value;
    renderSide(st);
  }, 250));
  add(body, search);
  var items = availableProductionOf(st.game, city).filter(function (item) {
    if (st.prodFilter !== 'all' && item.type !== st.prodFilter) return false;
    if (st.prodSearch && !includesCI(item.name || productionItemName(item), st.prodSearch)) {
      return false;
    }
    return true;
  });
  if (!items.length) add(body, emptyBox('沒有符合的生產項目。'));
  items.slice(0, 60).forEach(function (item) {
    add(body, productionItemRow(st, city, item, y));
  });
  if (items.length > 60) add(body, note('僅顯示前 60 項，請用搜尋縮小範圍。'));
}
function productionItemRow(st, city, item, y) {
  var player = human(st);
  var cost = num(item.cost != null ? item.cost : productionItemCost(item));
  var goldCost = num(item.goldCost != null ? item.goldCost : Math.round(cost * 4));
  var faithCost = num(item.faithCost != null ? item.faithCost : Math.round(cost * 2));
  var canBuyGold = item.type !== 'wonder' && item.type !== 'district' &&
    player && num(player.gold) >= goldCost;
  var canBuyFaith = (item.type === 'unit' || item.type === 'building') &&
    player && num(player.faith) >= faithCost;
  var wrap = colEl();
  var card = btn('', 'kciv-prod-item', function () {
    queueProductionAction(st, city, item);
  });
  add(card, el('span', 'kciv-prod-icon', item.icon || productionItemIcon(item)));
  var main = colEl('kciv-prod-main');
  add(main, el('span', 'kciv-prod-name', item.name || productionItemName(item)));
  if (item.desc) add(main, el('span', 'kciv-prod-desc', item.desc));
  add(card, main);
  var costBox = el('span', 'kciv-prod-cost');
  costBox.textContent = '⚙️ ' + fmt(cost) + '\n' + turnsText(cost, y.production);
  add(card, costBox);
  add(wrap, card);
  if (item.type !== 'project') {
    var buyRow = rowEl();
    buyRow.style.marginLeft = '46px';
    var buyGoldBtn = btn('🪙 購買 ' + fmt(goldCost), 'kciv-small',
      function () { purchaseAction(st, city, item, 'gold', goldCost); });
    buyGoldBtn.disabled = !canBuyGold;
    buyGoldBtn.title = canBuyGold ? '立即以金幣購買' : '金幣不足或不可購買';
    add(buyRow, buyGoldBtn);
    var buyFaithBtn = btn('🕊️ 信仰 ' + fmt(faithCost), 'kciv-small',
      function () { purchaseAction(st, city, item, 'faith', faithCost); });
    buyFaithBtn.disabled = !canBuyFaith;
    buyFaithBtn.title = canBuyFaith ? '立即以信仰購買' : '信仰不足或不可購買';
    add(buyRow, buyFaithBtn);
    add(wrap, buyRow);
  }
  return wrap;
}
function queueProductionAction(st, city, item) {
  if (item.type === 'district') {
    setMode(st, 'place-district', { item: item });
    toast(st, '點擊地圖選擇「' + item.name + '」的放置格子');
    refreshAll(st);
    return;
  }
  if (item.type === 'wonder') {
    setMode(st, 'place-wonder', { item: item });
    toast(st, '點擊地圖選擇「' + item.name + '」的放置格子');
    refreshAll(st);
    return;
  }
  var result = callApi('queueProduction', null, st.game, city.id, item);
  if (result === false) { toast(st, '無法生產該項目'); return; }
  if (result == null && !hasApi('queueProduction')) {
    if (!isArr(city.productionQueue)) city.productionQueue = [];
    city.productionQueue.push({ id: item.id, type: item.type,
      name: item.name, cost: item.cost, progress: 0 });
  }
  markTutorial(st, 'production');
  toast(st, city.name + ' 開始生產 ' + (item.name || productionItemName(item)));
  refreshAll(st);
}
function moveQueueItem(st, city, index, delta) {
  var result = callApi('moveProduction', null, st.game, city.id, index, delta);
  if (result == null && !hasApi('moveProduction')) {
    var queue = city.productionQueue;
    if (isArr(queue)) {
      var target = index + delta;
      if (target < 0 || target >= queue.length) return;
      var temp = queue[index];
      queue[index] = queue[target];
      queue[target] = temp;
    }
  }
  refreshAll(st);
}
function removeQueueItem(st, city, index) {
  var result = callApi('removeProduction', null, st.game, city.id, index);
  if (result == null && !hasApi('removeProduction')) {
    if (isArr(city.productionQueue)) city.productionQueue.splice(index, 1);
  }
  refreshAll(st);
}
function purchaseAction(st, city, item, currency, cost) {
  var player = human(st);
  var currencyLabel = currency === 'gold' ? '金幣' : '信仰';
  confirmDialog(st, '購買 ' + (item.name || productionItemName(item)),
    '以 ' + fmt(cost) + ' ' + currencyLabel + '立即購買？目前' + currencyLabel +
    '：' + fmt(player ? player[currency] : 0),
    function () {
      var result = callApi('purchaseItem', null, st.game, city.id, item, currency);
      if (result === false) { toast(st, '購買失敗'); return; }
      if (result == null && !hasApi('purchaseItem')) {
        if (!player || num(player[currency]) < cost) {
          toast(st, currencyLabel + '不足');
          return;
        }
        player[currency] = num(player[currency]) - cost;
        completeProductionLocal(st, city,
          { id: item.id, type: item.type, name: item.name, cost: item.cost });
      }
      refreshAll(st);
    });
}
function completeProductionLocal(st, city, item) {
  if (item.type === 'unit') {
    var def = unitDefById(item.id);
    st.game.units.push({
      id: uid('unit'), ownerId: city.ownerId, type: item.id,
      q: int(city.q), r: int(city.r), hp: 100,
      moves: def ? num(def.moves, 2) : 2, maxMoves: def ? num(def.moves, 2) : 2,
      xp: 0, level: 1, promotions: [],
      charges: item.id === 'builder' ? 3 : undefined,
      spreads: item.id === 'missionary' ? 3 : item.id === 'apostle' ? 3 : undefined
    });
  } else if (item.type === 'building') {
    if (!isArr(city.buildings)) city.buildings = [];
    city.buildings.push(item.id);
  } else if (item.type === 'district') {
    if (!isArr(city.districts)) city.districts = [];
    city.districts.push(item.id);
    markTutorial(st, 'district');
  } else if (item.type === 'wonder') {
    if (!isArr(city.wonders)) city.wonders = [];
    city.wonders.push(item.id);
    wonderBuiltAnnouncement(st, city, item);
  } else if (item.type === 'project') {
    var player = playerById(st.game, city.ownerId);
    if (player && item.id === 'holy_site_prayers') player.faith = num(player.faith) + 30;
  }
  pushNotification(st, '生產完成', city.name + ' 完成了 ' +
    (item.name || productionItemName(item)), 'city');
}
function renderCityFocus(st, body, city) {
  add(body, sectionTitle('🎯 城市專注'));
  var focuses = [
    ['balanced', '⚖️ 均衡'], ['food', '🌾 食物'], ['production', '⚙️ 生產'],
    ['gold', '🪙 金幣'], ['science', '🔬 科技'], ['culture', '🎭 文化'],
    ['faith', '🕊️ 信仰']
  ];
  var row = rowEl();
  focuses.forEach(function (focus) {
    add(row, btn(focus[1],
      'kciv-small' + ((city.focus || 'balanced') === focus[0] ? ' kciv-on' : ''),
      function () {
        var result = callApi('setCityFocus', null, st.game, city.id, focus[0]);
        if (result == null && !hasApi('setCityFocus')) city.focus = focus[0];
        refreshAll(st);
      }));
  });
  add(body, row);
  add(body, note('專注會優先分配市民到對應產出的格子（核心支援時生效）。'));
}
function renderCityBuildings(st, body, city) {
  var buildings = city.buildings || [];
  var districts = city.districts || [];
  var wonders = city.wonders || [];
  if (districts.length) {
    add(body, sectionTitle('🏘️ 區域'));
    var districtRow = rowEl();
    districts.forEach(function (did) {
      var id = isObj(did) ? (did.type || did.id) : did;
      var def = districtById(id);
      add(districtRow, chip((def && def.icon ? def.icon + ' ' : '') +
        (def ? entryName(def) : id)));
    });
    add(body, districtRow);
  }
  if (buildings.length) {
    add(body, sectionTitle('🏛️ 建築'));
    buildings.forEach(function (bid) {
      var id = isObj(bid) ? bid.id : bid;
      var def = buildingById(id);
      var yieldText = def && def.yields ? Object.keys(def.yields).map(function (k) {
        return (YIELD_META[k] ? YIELD_META[k].icon : k) + '+' + def.yields[k];
      }).join(' ') : '';
      add(body, kvRow(def ? entryName(def) : id, yieldText || '—'));
    });
  }
  if (wonders.length) {
    add(body, sectionTitle('⭐ 奇觀'));
    wonders.forEach(function (wid) {
      var def = wonderById(isObj(wid) ? wid.id : wid);
      add(body, kvRow('⭐ ' + (def ? entryName(def) : wid),
        def ? str(def.effect || def.desc) : ''));
    });
  }
  if (!buildings.length && !districts.length && !wonders.length) {
    add(body, note('此城市尚無建築或區域。'));
  }
}
function renderCityActions(st, body, city) {
  add(body, sectionTitle('城市行動'));
  var grid = el('div', 'kciv-action-grid');
  var actions = [
    { icon: '🗺️', label: '購買格子', fn: function () {
      setMode(st, st.mode === 'buy-tile' ? null : 'buy-tile');
      toast(st, '點擊城市周邊未擁有的格子購買');
      refreshAll(st);
    } },
    { icon: '🐫', label: '貿易路線', fn: function () {
      openTradeRoutePicker(st, city.id);
    } },
    { icon: '🎯', label: '遠程攻擊', fn: function () {
      toast(st, '城市遠程攻擊需要城牆（示意）');
    } },
    { icon: '✏️', label: '重新命名', fn: function () {
      renameCityDialog(st, city);
    } }
  ];
  actions.forEach(function (action) {
    var b = el('button', 'kciv-action');
    b.type = 'button';
    add(b, el('span', 'kciv-action-icon', action.icon));
    add(b, el('span', null, action.label));
    on(b, 'click', action.fn);
    add(grid, b);
  });
  add(body, grid);
  var routes = (human(st) && human(st).tradeRoutes) || st.game.tradeRoutes || [];
  var cityRoutes = isArr(routes) ? routes.filter(function (route) {
    return String(route.fromCityId || route.from) === String(city.id) ||
      String(route.toCityId || route.to) === String(city.id);
  }) : [];
  if (cityRoutes.length) {
    add(body, sectionTitle('🐫 貿易路線'));
    cityRoutes.forEach(function (route) {
      var from = cityById(st.game, route.fromCityId || route.from);
      var to = cityById(st.game, route.toCityId || route.to);
      add(body, kvRow((from ? from.name : '?') + ' → ' + (to ? to.name : '?'),
        route.yields ? Object.keys(route.yields).map(function (k) {
          return (YIELD_META[k] ? YIELD_META[k].icon : k) + '+' + route.yields[k];
        }).join(' ') : '進行中'));
    });
  }
}
function renameCityDialog(st, city) {
  openDialog(st, {
    title: '✏️ 重新命名城市',
    build: function (body, close) {
      var input = textInput(city.name, '城市名稱');
      add(body, fieldRow('新名稱', input));
      var row = rowEl();
      add(row, btn('確定', 'kciv-primary', function () {
        var name = input.value.trim();
        if (!name) { toast(st, '名稱不可空白'); return; }
        var result = callApi('renameCity', null, st.game, city.id, name);
        if (result == null && !hasApi('renameCity')) city.name = name;
        close();
        refreshAll(st);
      }));
      add(row, btn('取消', '', close));
      add(body, row);
      setTimeout(function () { input.focus(); input.select(); }, 30);
    }
  });
}

/* ====================== panels & dialogs framework ====================== */

var PANEL_RENDERERS = {};
function registerPanel(id, title, renderer) {
  PANEL_RENDERERS[id] = { title: title, render: renderer };
}
function openPanel(st, panelId, data) {
  st.panel = panelId;
  st.panelData = data || {};
  renderPanel(st);
  renderTopbar(st);
}
function togglePanel(st, panelId) {
  if (st.panel === panelId) closePanel(st);
  else openPanel(st, panelId);
}
function closePanel(st) {
  st.panel = null;
  st.panelData = {};
  if (st.overlayEl) clear(st.overlayEl);
  renderTopbar(st);
  st.dirty = true;
}
function renderPanel(st) {
  if (!st.overlayEl) return;
  clear(st.overlayEl);
  if (!st.panel) return;
  var def = PANEL_RENDERERS[st.panel];
  if (!def) return;
  var overlay = el('div', 'kciv-overlay');
  var panel = el('div', 'kciv-panel');
  var head = el('div', 'kciv-panel-head');
  add(head, el('h2', null, def.title));
  add(head, spacer());
  if (st.game) {
    add(head, chip('回合 ' + int(st.game.turn, 1) + '・' + eraName(st.game)));
  }
  add(head, btn('✕ 關閉（Esc）', '', function () { closePanel(st); }));
  var body = el('div', 'kciv-panel-body');
  add(panel, head, body);
  add(overlay, panel);
  on(overlay, 'pointerdown', function (ev) {
    if (ev.target === overlay) closePanel(st);
  });
  add(st.overlayEl, overlay);
  def.render(st, body);
}
function openDialog(st, opts) {
  if (!st.overlayEl) {
    /* setup screen has no overlay host yet: create one on root */
    st.overlayEl = el('div');
    add(st.root, st.overlayEl);
  }
  var previousPanel = st.panel;
  var overlay = el('div', 'kciv-overlay kciv-dialog-wrap');
  var panel = el('div', 'kciv-panel kciv-dialog' + (opts.wide ? ' kciv-dialog-wide' : ''));
  var head = el('div', 'kciv-panel-head');
  add(head, el('h2', null, opts.title || '對話框'));
  add(head, spacer());
  var closed = false;
  function close() {
    if (closed) return;
    closed = true;
    if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
    if (opts.onClose) opts.onClose();
    if (previousPanel && st.screen === 'game') renderPanel(st);
  }
  if (!opts.noClose) {
    add(head, btn('✕', 'kciv-ghost', close));
  }
  var body = el('div', 'kciv-panel-body');
  add(panel, head, body);
  add(overlay, panel);
  if (!opts.modal) {
    on(overlay, 'pointerdown', function (ev) {
      if (ev.target === overlay) close();
    });
  }
  add(st.overlayEl, overlay);
  opts.build(body, close);
  return close;
}
function confirmDialog(st, title, message, onConfirm, confirmLabel) {
  openDialog(st, {
    title: title,
    build: function (body, close) {
      add(body, el('p', null, message));
      var row = rowEl();
      row.style.justifyContent = 'flex-end';
      add(row, btn('取消', '', close));
      add(row, btn(confirmLabel || '確定', 'kciv-primary', function () {
        close();
        onConfirm();
      }));
      add(body, row);
    }
  });
}
function infoDialog(st, title, lines) {
  openDialog(st, {
    title: title,
    build: function (body, close) {
      (isArr(lines) ? lines : [lines]).forEach(function (line) {
        add(body, el('p', null, line));
      });
      add(body, btn('知道了', 'kciv-primary', close));
    }
  });
}

/* ====================== tech tree panel ====================== */

function availableTechsOf(st) {
  var player = human(st);
  var fromApi = callApi('availableTechs', null, st.game, player && player.id);
  if (isArr(fromApi)) {
    return fromApi.map(function (t) {
      return typeof t === 'string' ? techById(t) : t;
    }).filter(Boolean);
  }
  if (!player) return [];
  return dataTechs().filter(function (tech) {
    if (hasTech(player, tech.id)) return false;
    return prereqsOf(tech).every(function (pre) { return hasTech(player, pre); });
  });
}
function techState(st, tech) {
  var player = human(st);
  if (!player) return 'locked';
  if (hasTech(player, tech.id)) return 'done';
  if (researchOf(player).id === tech.id) return 'current';
  var available = prereqsOf(tech).every(function (pre) { return hasTech(player, pre); });
  return available ? 'available' : 'locked';
}
function setResearchAction(st, techId) {
  var player = human(st);
  var result = callApi('setResearch', null, st.game, player && player.id, techId);
  if (result === false) { toast(st, '無法研究該科技'); return; }
  if (result == null && !hasApi('setResearch') && player) {
    var previous = researchOf(player);
    player.research = { id: techId,
      progress: previous.id === techId ? previous.progress : num(player.techProgress && player.techProgress[techId]) };
  }
  markTutorial(st, 'research');
  var tech = techById(techId);
  toast(st, '開始研究：' + (tech ? entryName(tech) : techId));
  refreshAll(st);
  if (st.panel === 'tech') renderPanel(st);
}
function renderTechPanel(st, body) {
  var player = human(st);
  if (!st.game || !player) {
    add(body, note('開始遊戲後即可在此查看科技樹。以下為完整科技清單預覽。'));
  }
  var y = player ? empireYields(st.game, player.id) : blankYields();
  var research = player ? researchOf(player) : { id: null, progress: 0 };
  var currentTech = research.id ? techById(research.id) : null;
  var summary = rowEl();
  add(summary, statBox('🔬', '科技/回合', fmtSigned(y.science), ''));
  add(summary, statBox('📚', '已研究',
    (player && isArr(player.techs) ? player.techs.length : 0) + ' / ' + dataTechs().length, ''));
  if (currentTech) {
    add(summary, statBox('🎯', '研究中：' + entryName(currentTech),
      progressText(research.progress, costOf(currentTech)),
      turnsText(costOf(currentTech) - research.progress, y.science)));
  }
  add(body, summary);
  var searchBar = el('div', 'kciv-searchbar');
  var search = textInput(st.techSearch, '搜尋科技…');
  on(search, 'input', debounce(function () {
    st.techSearch = search.value;
    renderPanel(st);
  }, 250));
  add(searchBar, search);
  add(searchBar, chip('🟢 已完成'));
  add(searchBar, chip('🔵 可研究'));
  add(searchBar, chip('🟡 研究中'));
  add(searchBar, chip('⚪ 未解鎖'));
  add(searchBar, chip('💡 尤里卡 +40%'));
  add(body, searchBar);
  var eras = dataEras();
  var tree = el('div', 'kciv-tree');
  eras.forEach(function (era, eraIdx) {
    var techs = dataTechs().filter(function (tech) {
      return eraIndexOf(tech) === eraIdx;
    }).filter(function (tech) {
      return !st.techSearch || includesCI(entryName(tech), st.techSearch) ||
        includesCI(tech.id, st.techSearch);
    });
    if (!techs.length && st.techSearch) return;
    var column = el('div', 'kciv-tree-era');
    add(column, el('div', 'kciv-tree-era-head',
      (era.icon || '📜') + ' ' + entryName(era)));
    techs.forEach(function (tech) {
      add(column, techNode(st, tech, y));
    });
    if (!techs.length) add(column, note('（無科技）'));
    add(tree, column);
  });
  add(body, tree);
  add(body, note('點擊可研究的科技開始研究。完成尤里卡條件可獲得 40% 進度加成。'));
}
function techNode(st, tech, y) {
  var player = human(st);
  var state = player ? techState(st, tech) : 'locked';
  var research = player ? researchOf(player) : { progress: 0 };
  var eurekaDone = player && player.eurekas && player.eurekas[tech.id];
  var node = btn('', 'kciv-node kciv-' + state, function () {
    if (state === 'available' || state === 'current') setResearchAction(st, tech.id);
    else if (state === 'done') toast(st, entryName(tech) + ' 已研究完成');
    else toast(st, '需要先研究：' + prereqsOf(tech).map(function (pre) {
      var preTech = techById(pre);
      return preTech ? entryName(preTech) : pre;
    }).join('、'));
  });
  var nameRow = el('span', 'kciv-node-name');
  add(nameRow, el('span', null,
    (state === 'done' ? '✅ ' : state === 'current' ? '🎯 ' : '🔬 ') + entryName(tech)));
  if (eurekaDone) add(nameRow, badge('💡 尤里卡', 'kciv-badge-gold'));
  add(node, nameRow);
  add(node, el('div', 'kciv-node-meta',
    '成本 ' + fmt(costOf(tech)) + ' 🔬' +
    (state === 'available' || state === 'current' ?
      '・' + turnsText(costOf(tech) - (state === 'current' ? research.progress : 0), y.science) : '')));
  var prereqs = prereqsOf(tech);
  if (prereqs.length) {
    add(node, el('div', 'kciv-node-meta', '前置：' + prereqs.map(function (pre) {
      var preTech = techById(pre);
      var done = player && hasTech(player, pre);
      return (done ? '✓' : '✗') + (preTech ? entryName(preTech) : pre);
    }).join('、')));
  }
  var unlocks = unlocksOf(tech);
  if (unlocks.length) {
    add(node, el('div', 'kciv-node-unlocks',
      '解鎖：' + unlocks.map(describeUnlock).join('、')));
  }
  if (tech.eureka) {
    add(node, el('div', 'kciv-node-meta', '💡 ' + tech.eureka));
  }
  if (state === 'current') {
    add(node, barEl(pct(research.progress, costOf(tech)), 'kciv-bar-sci',
      fmt(research.progress) + '/' + fmt(costOf(tech))));
  }
  return node;
}
registerPanel('tech', '🔬 科技樹', renderTechPanel);

/* ====================== civics tree panel ====================== */

function availableCivicsOf(st) {
  var player = human(st);
  var fromApi = callApi('availableCivics', null, st.game, player && player.id);
  if (isArr(fromApi)) {
    return fromApi.map(function (c) {
      return typeof c === 'string' ? civicById(c) : c;
    }).filter(Boolean);
  }
  if (!player) return [];
  return dataCivics().filter(function (civic) {
    if (hasCivic(player, civic.id)) return false;
    return prereqsOf(civic).every(function (pre) { return hasCivic(player, pre); });
  });
}
function civicState(st, civic) {
  var player = human(st);
  if (!player) return 'locked';
  if (hasCivic(player, civic.id)) return 'done';
  if (civicResearchOf(player).id === civic.id) return 'current';
  var available = prereqsOf(civic).every(function (pre) { return hasCivic(player, pre); });
  return available ? 'available' : 'locked';
}
function setCivicAction(st, civicId) {
  var player = human(st);
  var result = callApi('setCivic', null, st.game, player && player.id, civicId);
  if (result === false) { toast(st, '無法研究該市政'); return; }
  if (result == null && !hasApi('setCivic') && player) {
    var previous = civicResearchOf(player);
    player.civicResearch = { id: civicId,
      progress: previous.id === civicId ? previous.progress : 0 };
  }
  markTutorial(st, 'civic');
  var civic = civicById(civicId);
  toast(st, '開始研究市政：' + (civic ? entryName(civic) : civicId));
  refreshAll(st);
  if (st.panel === 'civics') renderPanel(st);
}
function renderCivicsPanel(st, body) {
  var player = human(st);
  if (!st.game || !player) {
    add(body, note('開始遊戲後即可在此查看市政樹。'));
  }
  var y = player ? empireYields(st.game, player.id) : blankYields();
  var research = player ? civicResearchOf(player) : { id: null, progress: 0 };
  var current = research.id ? civicById(research.id) : null;
  var summary = rowEl();
  add(summary, statBox('🎭', '文化/回合', fmtSigned(y.culture), ''));
  add(summary, statBox('📜', '已完成市政',
    (player && isArr(player.civics) ? player.civics.length : 0) + ' / ' +
    dataCivics().length, ''));
  if (current) {
    add(summary, statBox('🎯', '研究中：' + entryName(current),
      progressText(research.progress, costOf(current)),
      turnsText(costOf(current) - research.progress, y.culture)));
  }
  add(summary, btn('🏛️ 政府與政策', 'kciv-primary', function () {
    openPanel(st, 'government');
  }));
  add(body, summary);
  var searchBar = el('div', 'kciv-searchbar');
  var search = textInput(st.civicSearch, '搜尋市政…');
  on(search, 'input', debounce(function () {
    st.civicSearch = search.value;
    renderPanel(st);
  }, 250));
  add(searchBar, search);
  add(searchBar, chip('💡 靈感 +40%'));
  add(body, searchBar);
  var tree = el('div', 'kciv-tree');
  dataEras().forEach(function (era, eraIdx) {
    var civics = dataCivics().filter(function (civic) {
      return eraIndexOf(civic) === eraIdx;
    }).filter(function (civic) {
      return !st.civicSearch || includesCI(entryName(civic), st.civicSearch);
    });
    if (!civics.length && st.civicSearch) return;
    var column = el('div', 'kciv-tree-era');
    add(column, el('div', 'kciv-tree-era-head',
      (era.icon || '📜') + ' ' + entryName(era)));
    civics.forEach(function (civic) {
      add(column, civicNode(st, civic, y));
    });
    if (!civics.length) add(column, note('（無市政）'));
    add(tree, column);
  });
  add(body, tree);
}
function civicNode(st, civic, y) {
  var player = human(st);
  var state = player ? civicState(st, civic) : 'locked';
  var research = player ? civicResearchOf(player) : { progress: 0 };
  var inspired = player && player.inspirations && player.inspirations[civic.id];
  var node = btn('', 'kciv-node kciv-' + state, function () {
    if (state === 'available' || state === 'current') setCivicAction(st, civic.id);
    else if (state === 'done') toast(st, entryName(civic) + ' 已完成');
    else toast(st, '需要先完成：' + prereqsOf(civic).map(function (pre) {
      var preCivic = civicById(pre);
      return preCivic ? entryName(preCivic) : pre;
    }).join('、'));
  });
  var nameRow = el('span', 'kciv-node-name');
  add(nameRow, el('span', null,
    (state === 'done' ? '✅ ' : state === 'current' ? '🎯 ' : '🎭 ') + entryName(civic)));
  if (inspired) add(nameRow, badge('💡 靈感', 'kciv-badge-gold'));
  add(node, nameRow);
  add(node, el('div', 'kciv-node-meta',
    '成本 ' + fmt(costOf(civic)) + ' 🎭' +
    (state === 'available' || state === 'current' ?
      '・' + turnsText(costOf(civic) - (state === 'current' ? research.progress : 0), y.culture) : '')));
  var prereqs = prereqsOf(civic);
  if (prereqs.length) {
    add(node, el('div', 'kciv-node-meta', '前置：' + prereqs.map(function (pre) {
      var preCivic = civicById(pre);
      var done = player && hasCivic(player, pre);
      return (done ? '✓' : '✗') + (preCivic ? entryName(preCivic) : pre);
    }).join('、')));
  }
  var unlocks = unlocksOf(civic);
  if (unlocks.length) {
    add(node, el('div', 'kciv-node-unlocks',
      '解鎖：' + unlocks.map(describeUnlock).join('、')));
  }
  if (civic.inspiration) {
    add(node, el('div', 'kciv-node-meta', '💡 ' + civic.inspiration));
  }
  if (state === 'current') {
    add(node, barEl(pct(research.progress, costOf(civic)), 'kciv-bar-cul',
      fmt(research.progress) + '/' + fmt(costOf(civic))));
  }
  return node;
}
registerPanel('civics', '🎭 市政樹', renderCivicsPanel);

/* ====================== government & policies ====================== */

var SLOT_TYPES = [
  { id: 'military', label: '軍事', icon: '⚔️' },
  { id: 'economic', label: '經濟', icon: '🪙' },
  { id: 'diplomatic', label: '外交', icon: '🤝' },
  { id: 'wildcard', label: '萬能', icon: '🃏' }
];
function governmentOf(player) {
  if (!player) return null;
  var id = typeof player.government === 'string' ? player.government :
    (player.government && player.government.id);
  return entryById(dataGovernments(), id) || dataGovernments()[0] || null;
}
function policySlotsOf(st) {
  var player = human(st);
  var fromApi = callApi('policySlots', null, st.game, player && player.id);
  if (isObj(fromApi)) return fromApi;
  var gov = governmentOf(player);
  return gov && gov.slots ? gov.slots :
    { military: 1, economic: 1, diplomatic: 0, wildcard: 0 };
}
function activePolicies(player) {
  if (!player) return [];
  var policies = player.policies || player.activePolicies || [];
  if (isObj(policies)) {
    return Object.keys(policies).map(function (k) { return policies[k]; }).filter(Boolean);
  }
  return isArr(policies) ? policies.map(function (p) {
    return isObj(p) ? p.id : p;
  }) : [];
}
function unlockedPolicies(st) {
  var player = human(st);
  var fromApi = callApi('availablePolicies', null, st.game, player && player.id);
  if (isArr(fromApi) && fromApi.length) {
    return fromApi.map(function (p) {
      return typeof p === 'string' ? entryById(dataPolicies(), p) : p;
    }).filter(Boolean);
  }
  return dataPolicies().filter(function (policy) {
    if (!policy.requiresCivic || !player) return true;
    return hasCivic(player, policy.requiresCivic);
  });
}
function renderGovernmentPanel(st, body) {
  var player = human(st);
  if (!st.game || !player) { add(body, emptyBox('開始遊戲後可管理政府與政策。')); return; }
  if (!st.panelData.draftPolicies) {
    st.panelData.draftPolicies = activePolicies(player).slice();
    st.panelData.draftGovernment = governmentOf(player) ?
      governmentOf(player).id : 'chiefdom';
  }
  var draft = st.panelData.draftPolicies;
  var slots = policySlotsOf(st);
  var draftGov = entryById(dataGovernments(), st.panelData.draftGovernment);
  if (draftGov && draftGov.slots) slots = draftGov.slots;
  add(body, sectionTitle('🏛️ 目前政府'));
  var currentGov = governmentOf(player);
  if (currentGov) {
    add(body, kvRow('政府', entryName(currentGov)));
    add(body, kvRow('加成', str(currentGov.bonus || currentGov.desc, '—')));
    add(body, kvRow('政策槽', SLOT_TYPES.map(function (slot) {
      return slot.icon + slot.label + ' ' + int(slots[slot.id]);
    }).join('・')));
  }
  add(body, sectionTitle('更換政府'));
  var govGrid = gridEl('kciv-grid-3');
  dataGovernments().forEach(function (gov) {
    var unlocked = !gov.requiresCivic || hasCivic(player, gov.requiresCivic);
    var card = btn('', 'kciv-policy-card' +
      (String(st.panelData.draftGovernment) === String(gov.id) ? ' kciv-on' : ''),
      function () {
        st.panelData.draftGovernment = gov.id;
        trimDraftPolicies(st, gov.slots || slots);
        renderPanel(st);
      });
    card.disabled = !unlocked;
    add(card, el('b', null, entryName(gov) +
      (currentGov && gov.id === currentGov.id ? '（現任）' : '')));
    add(card, el('div', 'kciv-node-meta',
      SLOT_TYPES.map(function (slot) {
        return slot.icon + int(gov.slots && gov.slots[slot.id]);
      }).join(' ') + (gov.era ? '・' + (eraById(gov.era) ?
        entryName(eraById(gov.era)) : gov.era) : '')));
    add(card, el('div', 'kciv-node-meta', str(gov.bonus || gov.desc)));
    if (!unlocked) {
      var req = civicById(gov.requiresCivic);
      add(card, el('div', 'kciv-node-meta', '🔒 需要市政：' +
        (req ? entryName(req) : gov.requiresCivic)));
    }
    add(govGrid, card);
  });
  add(body, govGrid);
  add(body, sectionTitle('🃏 政策配置（點擊下方政策卡放入/移除）'));
  SLOT_TYPES.forEach(function (slot) {
    var count = int(slots[slot.id]);
    if (!count && slot.id !== 'wildcard') return;
    add(body, el('div', 'kciv-note', slot.icon + ' ' + slot.label + '槽 × ' + count));
    var slotGrid = el('div', 'kciv-slot-grid');
    var assigned = draft.filter(function (policyId) {
      var policy = entryById(dataPolicies(), policyId);
      return policy && (policy.type === slot.id ||
        (slot.id === 'wildcard' && policy.type !== 'wildcard' &&
          draft.indexOf(policyId) >= totalTypedSlots(slots)));
    });
    for (var i = 0; i < count; i++) {
      var policyId = assigned[i];
      var policy = policyId ? entryById(dataPolicies(), policyId) : null;
      var slotEl = el('div', 'kciv-slot kciv-slot-' + slot.id +
        (policy ? ' kciv-slot-filled' : ''));
      add(slotEl, el('div', 'kciv-slot-type', slot.icon + ' ' + slot.label));
      if (policy) {
        add(slotEl, el('b', null, entryName(policy)));
        add(slotEl, el('div', 'kciv-node-meta', str(policy.effect || policy.desc)));
        add(slotEl, btn('移除', 'kciv-small', (function (pid) {
          return function () {
            st.panelData.draftPolicies = draft.filter(function (p) { return p !== pid; });
            renderPanel(st);
          };
        })(policyId)));
      } else {
        add(slotEl, el('div', 'kciv-note', '（空槽）'));
      }
      add(slotGrid, slotEl);
    }
    add(body, slotGrid);
  });
  add(body, sectionTitle('可用政策卡'));
  SLOT_TYPES.forEach(function (slot) {
    var policies = unlockedPolicies(st).filter(function (p) { return p.type === slot.id; });
    if (!policies.length) return;
    add(body, el('div', 'kciv-note', slot.icon + ' ' + slot.label + '政策'));
    var grid = gridEl('kciv-grid-3');
    policies.forEach(function (policy) {
      var isActive = draft.map(String).indexOf(String(policy.id)) >= 0;
      var card = btn('', 'kciv-policy-card' + (isActive ? ' kciv-on' : ''),
        function () { toggleDraftPolicy(st, policy, slots); });
      add(card, el('b', null, (isActive ? '✅ ' : '') + entryName(policy)));
      add(card, el('div', 'kciv-node-meta', str(policy.effect || policy.desc)));
      add(grid, card);
    });
    add(body, grid);
  });
  var totalSlots = SLOT_TYPES.reduce(function (sum, slot) {
    return sum + int(slots[slot.id]);
  }, 0);
  add(body, divider());
  var row = rowEl();
  add(row, chip('已配置 ' + draft.length + ' / ' + totalSlots + ' 張政策'));
  add(row, spacer());
  add(row, btn('↩️ 還原', '', function () {
    st.panelData.draftPolicies = activePolicies(player).slice();
    st.panelData.draftGovernment = currentGov ? currentGov.id : 'chiefdom';
    renderPanel(st);
  }));
  add(row, btn('✅ 確認政府與政策', 'kciv-primary', function () {
    applyGovernment(st);
  }));
  add(body, row);
  add(body, note('完成新市政後可免費更換政策；其他時間更換需支付金幣（核心規則）。'));
}
function totalTypedSlots(slots) {
  return int(slots.military) + int(slots.economic) + int(slots.diplomatic);
}
function trimDraftPolicies(st, slots) {
  var total = SLOT_TYPES.reduce(function (sum, slot) {
    return sum + int(slots[slot.id]);
  }, 0);
  if (st.panelData.draftPolicies.length > total) {
    st.panelData.draftPolicies = st.panelData.draftPolicies.slice(0, total);
  }
}
function toggleDraftPolicy(st, policy, slots) {
  var draft = st.panelData.draftPolicies;
  var index = draft.map(String).indexOf(String(policy.id));
  if (index >= 0) {
    draft.splice(index, 1);
  } else {
    var typedCount = draft.filter(function (pid) {
      var p = entryById(dataPolicies(), pid);
      return p && p.type === policy.type;
    }).length;
    var typedSlots = int(slots[policy.type]);
    var wildcardSlots = int(slots.wildcard);
    var wildcardUsed = Math.max(0, draft.length - totalTypedSlots(slots));
    if (typedCount < typedSlots || wildcardUsed < wildcardSlots) {
      draft.push(policy.id);
    } else {
      toast(st, '沒有可用的' + policy.type + '或萬能政策槽');
      return;
    }
  }
  renderPanel(st);
}
function applyGovernment(st) {
  var player = human(st);
  var govId = st.panelData.draftGovernment;
  var policies = st.panelData.draftPolicies.slice();
  var currentGov = governmentOf(player);
  if (currentGov && String(currentGov.id) !== String(govId)) {
    var govResult = callApi('changeGovernment', null, st.game, player.id, govId);
    if (govResult === false) { toast(st, '無法更換政府'); return; }
    if (govResult == null && !hasApi('changeGovernment')) player.government = govId;
    var gov = entryById(dataGovernments(), govId);
    pushNotification(st, '政府更迭', '你的文明採用了' +
      (gov ? entryName(gov) : govId) + '。', 'civic');
    markTutorial(st, 'government');
  }
  var result = callApi('setPolicies', null, st.game, player.id, policies);
  if (result === false) { toast(st, '政策配置無效'); return; }
  if (result == null && !hasApi('setPolicies')) player.policies = policies;
  toast(st, '政府與政策已更新');
  st.panelData.draftPolicies = null;
  closePanel(st);
  refreshAll(st);
}
registerPanel('government', '🏛️ 政府與政策', renderGovernmentPanel);

/* ====================== diplomacy ====================== */

function renderDiplomacyPanel(st, body) {
  var player = human(st);
  if (!st.game || !player) { add(body, emptyBox('開始遊戲後可進行外交。')); return; }
  var majors = majorPlayers(st.game).filter(function (p) {
    return String(p.id) !== String(player.id);
  });
  var cols = el('div', 'kciv-setup-cols');
  var left = colEl();
  add(left, sectionTitle('👑 已知領袖'));
  if (!majors.length) add(left, emptyBox('尚未遇見其他文明。派出偵察兵探索吧！'));
  majors.forEach(function (other) {
    var rel = relationBetween(st.game, player.id, other.id);
    var met = relationField(rel, 'met', true);
    var attitude = attitudeOf(rel);
    var meta = ATTITUDE_META[attitude];
    var row = btn('', 'kciv-leader-row' +
      (String(st.diploTargetId) === String(other.id) ? ' kciv-on' : ''),
      function () {
        st.diploTargetId = other.id;
        st.deal = null;
        renderPanel(st);
      });
    add(row, el('span', 'kciv-civ-icon', met ? playerIcon(other) : '❓'));
    var main = colEl();
    main.style.flex = '1';
    add(main, el('b', null, met ? leaderName(other) + '（' + playerName(other) + '）' :
      '未知文明'));
    add(main, el('span', 'kciv-note ' + meta.cls,
      meta.icon + ' ' + meta.label + '・關係 ' +
      fmtSigned(num(relationField(rel, 'score', 0))) +
      '・分數 ' + fmt(scoreOf(st.game, other))));
    add(row, main);
    if (relationField(rel, 'atWar', false)) add(row, badge('戰爭中', 'kciv-badge-bad'));
    add(left, row);
  });
  add(left, sectionTitle('🏙️ 城邦'));
  var cityStates = cityStatePlayers(st.game);
  if (!cityStates.length) add(left, note('地圖上沒有城邦。'));
  cityStates.forEach(function (cs) {
    var type = CITY_STATE_TYPES[cs.cityStateType] || { label: '城邦', icon: '🏙️' };
    var envoys = num(player.envoys && player.envoys[cs.id]);
    var suzerain = suzerainOfGuarded(st, cs);
    var row = btn('', 'kciv-leader-row' +
      (String(st.diploTargetId) === String(cs.id) ? ' kciv-on' : ''),
      function () { st.diploTargetId = cs.id; renderPanel(st); });
    add(row, el('span', 'kciv-civ-icon', type.icon));
    var main = colEl();
    main.style.flex = '1';
    add(main, el('b', null, playerName(cs) + '（' + type.label + '城邦）'));
    add(main, el('span', 'kciv-note', '使節 ' + envoys +
      (suzerain ? '・宗主：' + playerName(suzerain) : '・無宗主')));
    add(row, main);
    add(left, row);
  });
  add(cols, left);
  var right = colEl();
  var target = st.diploTargetId ? playerById(st.game, st.diploTargetId) : majors[0];
  if (target && isCityState(target)) renderCityStateDetail(st, right, target);
  else if (target) renderLeaderDetail(st, right, target);
  else add(right, emptyBox('選擇左側領袖查看外交詳情。'));
  add(cols, right);
  add(body, cols);
}
function suzerainOfGuarded(st, cityState) {
  var fromApi = callApi('suzerainOf', null, st.game, cityState.id);
  if (fromApi) {
    return typeof fromApi === 'object' ? fromApi : playerById(st.game, fromApi);
  }
  if (cityState.suzerainId) return playerById(st.game, cityState.suzerainId);
  var best = null, bestCount = 2;
  playersOf(st.game).forEach(function (p) {
    var count = num(p.envoys && p.envoys[cityState.id]);
    if (count > bestCount) { bestCount = count; best = p; }
  });
  return best;
}
function renderLeaderDetail(st, body, other) {
  var player = human(st);
  var rel = relationBetween(st.game, player.id, other.id);
  var attitude = attitudeOf(rel);
  var meta = ATTITUDE_META[attitude];
  var hero = el('div', 'kciv-leader-hero');
  add(hero, el('div', 'kciv-leader-icon', playerIcon(other)));
  add(hero, el('h3', null, leaderName(other)));
  add(hero, el('div', 'kciv-note', playerName(other) + '・' + eraName(st.game)));
  add(body, hero);
  var def = playerCiv(other);
  if (def && def.agenda) add(body, kvRow('議程', def.agenda));
  if (def && def.ability) add(body, kvRow('文明能力', def.ability));
  add(body, kvRow('態度', meta.icon + ' ' + meta.label));
  add(body, kvRow('關係分數', fmtSigned(num(relationField(rel, 'score', 0)))));
  add(body, kvRow('城市數量', citiesOfPlayer(st.game, other.id).length + ' 座'));
  add(body, kvRow('軍事力量', fmt(militaryStrength(st.game, other.id))));
  add(body, kvRow('分數', fmt(scoreOf(st.game, other))));
  add(body, kvRow('金庫', fmt(other.gold) + ' 金幣'));
  var modifiers = relationField(rel, 'modifiers', null);
  if (isArr(modifiers) && modifiers.length) {
    add(body, sectionTitle('關係修正'));
    modifiers.forEach(function (mod) {
      if (isObj(mod)) {
        add(body, kvRow(str(mod.label || mod.reason), fmtSigned(num(mod.value))));
      } else {
        add(body, note(String(mod)));
      }
    });
  }
  var atWar = relationField(rel, 'atWar', false) || attitude === 'war';
  add(body, sectionTitle('外交行動'));
  var grid = gridEl('kciv-grid-2');
  if (atWar) {
    add(grid, btn('🕊️ 提議和平', 'kciv-primary', function () {
      peaceDialog(st, other);
    }));
  } else {
    add(grid, btn('⚔️ 宣戰', 'kciv-danger', function () {
      declareWarDialog(st, other);
    }));
    add(grid, btn('😊 宣布友誼', '', function () {
      diplomacyAction(st, other, 'friendship', '宣布友誼');
    }));
    add(grid, btn('🤝 提議同盟', '', function () {
      diplomacyAction(st, other, 'alliance', '提議同盟');
    }));
    add(grid, btn('🛂 開放邊界', '', function () {
      diplomacyAction(st, other, 'open_borders', '開放邊界');
    }));
    add(grid, btn('🏛️ 派遣代表團（25 金幣）', '', function () {
      diplomacyAction(st, other, 'delegation', '派遣代表團');
    }));
    add(grid, btn('🎁 贈送禮物（100 金幣）', '', function () {
      diplomacyAction(st, other, 'gift', '贈送禮物');
    }));
  }
  add(grid, btn('📜 提出交易', 'kciv-primary', function () {
    openDealBuilder(st, other);
  }));
  add(grid, btn('😠 譴責', '', function () {
    diplomacyAction(st, other, 'denounce', '譴責');
  }));
  add(body, grid);
  var deals = (st.game.deals || []).filter(function (deal) {
    return String(deal.fromId) === String(other.id) ||
      String(deal.toId) === String(other.id);
  });
  if (deals.length) {
    add(body, sectionTitle('進行中的協議'));
    deals.forEach(function (deal) {
      add(body, kvRow(str(deal.type, '協議'),
        '剩餘 ' + int(deal.turnsLeft, 0) + ' 回合'));
    });
  }
}
function diplomacyAction(st, other, action, label) {
  var player = human(st);
  var result = callApi('diplomacyAction', null, st.game, player.id, other.id, action);
  if (result === false) { toast(st, label + '被拒絕了'); return; }
  if (result == null && !hasApi('diplomacyAction')) {
    var rel = relationBetween(st.game, player.id, other.id);
    if (isObj(rel)) {
      if (action === 'friendship') { rel.score = num(rel.score) + 10; rel.attitude = 'friendly'; }
      if (action === 'alliance') { rel.score = num(rel.score) + 15; rel.attitude = 'allied'; }
      if (action === 'denounce') { rel.score = num(rel.score) - 15; rel.attitude = 'unfriendly'; }
      if (action === 'delegation') {
        if (num(player.gold) < 25) { toast(st, '金幣不足'); return; }
        player.gold = num(player.gold) - 25;
        rel.score = num(rel.score) + 3;
      }
      if (action === 'gift') {
        if (num(player.gold) < 100) { toast(st, '金幣不足'); return; }
        player.gold = num(player.gold) - 100;
        other.gold = num(other.gold) + 100;
        rel.score = num(rel.score) + 8;
      }
      if (!isObj(player.relations)) player.relations = {};
      player.relations[other.id] = rel;
    }
  }
  pushNotification(st, '外交', '你對' + leaderName(other) + label + '。', 'diplomacy');
  refreshAll(st);
  renderPanel(st);
}
function declareWarDialog(st, other) {
  openDialog(st, {
    title: '⚔️ 宣戰：' + leaderName(other),
    build: function (body, close) {
      add(body, el('div', 'kciv-quote',
        '「' + leaderName(other) + '，你的擴張已經威脅到我們的生存空間。戰爭，開始了。」'));
      add(body, note('宣戰將使雙方進入戰爭狀態：貿易路線中斷、使節被驅逐、' +
        '其他文明可能譴責你。奇襲戰爭的怨恨懲罰高於正式宣戰。'));
      var row = rowEl();
      row.style.justifyContent = 'flex-end';
      add(row, btn('取消', '', close));
      add(row, btn('📜 正式宣戰（先譴責）', '', function () {
        close();
        declareWarAction(st, other, 'formal');
      }));
      add(row, btn('🔥 奇襲宣戰', 'kciv-danger', function () {
        close();
        declareWarAction(st, other, 'surprise');
      }));
      add(body, row);
    }
  });
}
function declareWarAction(st, other, kind) {
  var player = human(st);
  var result = callApi('declareWar', null, st.game, player.id, other.id, kind);
  if (result === false) { toast(st, '無法宣戰'); return; }
  if (result == null && !hasApi('declareWar')) {
    setRelationWar(st, player, other, true);
  }
  pushNotification(st, '戰爭爆發', '你向' + playerName(other) + '宣戰了！', 'war');
  notify('WhiskyBoss 文明', '戰爭爆發：對' + playerName(other) + '宣戰');
  refreshAll(st);
  renderPanel(st);
}
function setRelationWar(st, a, b, atWar) {
  [a, b].forEach(function (p, index) {
    var other = index === 0 ? b : a;
    if (!isObj(p.relations)) p.relations = {};
    var rel = isObj(p.relations[other.id]) ? p.relations[other.id] :
      { attitude: 'neutral', score: 0, met: true };
    rel.atWar = atWar;
    rel.attitude = atWar ? 'war' : 'unfriendly';
    rel.score = atWar ? Math.min(num(rel.score), -60) : Math.max(num(rel.score), -30);
    p.relations[other.id] = rel;
  });
}
function peaceDialog(st, other) {
  openDialog(st, {
    title: '🕊️ 和平提議：' + leaderName(other),
    build: function (body, close) {
      add(body, el('p', null, '向' + playerName(other) +
        '提出和平條約。對方會依戰況決定是否接受，以及是否要求賠償。'));
      var goldInput = numberInput(0, 0, 10000, 10);
      add(body, fieldRow('賠償金幣（我方支付）', goldInput));
      var row = rowEl();
      row.style.justifyContent = 'flex-end';
      add(row, btn('取消', '', close));
      add(row, btn('🕊️ 提出和平', 'kciv-primary', function () {
        close();
        makePeaceAction(st, other, int(goldInput.value));
      }));
      add(body, row);
    }
  });
}
function makePeaceAction(st, other, gold) {
  var player = human(st);
  var result = callApi('makePeace', null, st.game, player.id, other.id,
    { gold: gold });
  if (result === false) {
    pushNotification(st, '和平被拒', leaderName(other) + '拒絕了和平提議。', 'war');
    return;
  }
  if (result == null && !hasApi('makePeace')) {
    if (gold > 0) {
      if (num(player.gold) < gold) { toast(st, '金幣不足'); return; }
      player.gold = num(player.gold) - gold;
      other.gold = num(other.gold) + gold;
    }
    setRelationWar(st, player, other, false);
  }
  pushNotification(st, '和平降臨', '你與' + playerName(other) + '簽訂了和平條約。', 'peace');
  refreshAll(st);
  renderPanel(st);
}

/* ====================== deal builder & city-states ====================== */

function luxuryResourcesOf(player) {
  var resources = (player && (player.luxuries || player.resources)) || {};
  if (isArr(resources)) return resources.map(String);
  return Object.keys(resources).filter(function (k) {
    return RESOURCE_META[k] && RESOURCE_META[k].kind === 'luxury' &&
      num(resources[k]) > 0;
  });
}
function openDealBuilder(st, other) {
  var player = human(st);
  st.deal = {
    targetId: other.id,
    give: { gold: 0, goldPerTurn: 0, luxuries: [], openBorders: false },
    receive: { gold: 0, goldPerTurn: 0, luxuries: [], openBorders: false },
    duration: 30
  };
  openDialog(st, {
    title: '📜 交易提議：' + leaderName(other),
    wide: true,
    build: function (body, close) {
      renderDealBuilder(st, body, other, close);
    }
  });
}
function renderDealBuilder(st, body, other, close) {
  clear(body);
  var player = human(st);
  var deal = st.deal;
  var cols = rowEl();
  cols.style.alignItems = 'flex-start';
  add(cols, dealSide(st, '我方提供', deal.give, player, function () {
    renderDealBuilder(st, body, other, close);
  }));
  add(cols, el('div', 'kciv-civ-icon', '⇄'));
  add(cols, dealSide(st, leaderName(other) + ' 提供', deal.receive, other, function () {
    renderDealBuilder(st, body, other, close);
  }));
  add(body, cols);
  add(body, fieldRow('協議期限（回合）',
    selectEl([10, 20, 30, 50].map(function (n) {
      return { value: n, label: n + ' 回合' };
    }), deal.duration, function (v) { deal.duration = int(v); })));
  var evaluation = evaluateDeal(st, deal);
  add(body, kvRow('交易評估', evaluation.label));
  add(body, note(evaluation.hint));
  var row = rowEl();
  row.style.justifyContent = 'flex-end';
  add(row, btn('取消', '', close));
  add(row, btn('📜 提出交易', 'kciv-primary', function () {
    proposeDealAction(st, other, deal, close);
  }));
  add(body, row);
}
function dealSide(st, title, side, owner, rerender) {
  var col = el('div', 'kciv-deal-side');
  add(col, sectionTitle(title));
  add(col, kvRow('可用金幣', fmt(owner ? owner.gold : 0)));
  var goldInput = numberInput(side.gold, 0, 100000, 10);
  on(goldInput, 'change', function () {
    side.gold = clamp(int(goldInput.value), 0, num(owner && owner.gold));
    rerender();
  });
  add(col, fieldRow('一次性金幣', goldInput));
  var gptInput = numberInput(side.goldPerTurn, 0, 1000, 1);
  on(gptInput, 'change', function () {
    side.goldPerTurn = clamp(int(gptInput.value), 0, 1000);
    rerender();
  });
  add(col, fieldRow('每回合金幣', gptInput));
  add(col, toggleEl(side.openBorders, '🛂 開放邊界', function (v) {
    side.openBorders = v;
    rerender();
  }));
  var luxuries = luxuryResourcesOf(owner);
  if (luxuries.length) {
    add(col, el('div', 'kciv-note', '奢侈資源'));
    luxuries.forEach(function (luxId) {
      var meta = RESOURCE_META[luxId] || { label: luxId, icon: '💎' };
      add(col, toggleEl(side.luxuries.indexOf(luxId) >= 0,
        meta.icon + ' ' + meta.label, function (checked) {
          if (checked) side.luxuries.push(luxId);
          else side.luxuries = side.luxuries.filter(function (l) { return l !== luxId; });
          rerender();
        }));
    });
  } else {
    add(col, note('（無奢侈資源可交易）'));
  }
  return col;
}
function dealValue(side, duration) {
  return num(side.gold) + num(side.goldPerTurn) * duration +
    side.luxuries.length * 120 + (side.openBorders ? 50 : 0);
}
function evaluateDeal(st, deal) {
  var give = dealValue(deal.give, deal.duration);
  var receive = dealValue(deal.receive, deal.duration);
  var diff = give - receive;
  if (give === 0 && receive === 0) {
    return { label: '尚未加入任何項目', hint: '加入金幣、奢侈資源或開放邊界。' };
  }
  if (diff >= 0) {
    return { label: '✅ 對方很可能接受（我方多付 ' + fmt(diff) + ' 價值）',
      hint: '公平或慷慨的交易有助於改善關係。' };
  }
  if (diff >= -80) {
    return { label: '🤔 對方可能接受（我方少付 ' + fmt(-diff) + ' 價值）',
      hint: '關係友好時，對方可能接受略為不利的交易。' };
  }
  return { label: '❌ 對方很可能拒絕（我方少付 ' + fmt(-diff) + ' 價值）',
    hint: '增加我方提供的金幣或資源以提高接受率。' };
}
function proposeDealAction(st, other, deal, close) {
  var player = human(st);
  var result = callApi('proposeDeal', null, st.game, player.id, other.id, deal);
  var accepted;
  if (typeof result === 'boolean') accepted = result;
  else if (isObj(result) && result.accepted != null) accepted = !!result.accepted;
  else if (result == null && !hasApi('proposeDeal')) {
    var evaluation = evaluateDeal(st, deal);
    accepted = dealValue(deal.give, deal.duration) >=
      dealValue(deal.receive, deal.duration) - 80;
    if (accepted) applyDealLocal(st, player, other, deal);
    void evaluation;
  } else {
    accepted = true;
  }
  close();
  if (accepted) {
    pushNotification(st, '交易成立', leaderName(other) + '接受了你的交易提議。', 'diplomacy');
  } else {
    pushNotification(st, '交易被拒', leaderName(other) + '拒絕了你的交易提議。', 'diplomacy');
  }
  st.deal = null;
  refreshAll(st);
  if (st.panel === 'diplomacy') renderPanel(st);
}
function applyDealLocal(st, player, other, deal) {
  player.gold = num(player.gold) - num(deal.give.gold) + num(deal.receive.gold);
  other.gold = num(other.gold) + num(deal.give.gold) - num(deal.receive.gold);
  if (!isArr(st.game.deals)) st.game.deals = [];
  st.game.deals.push({
    id: uid('deal'), type: 'trade', fromId: player.id, toId: other.id,
    give: deepClone(deal.give), receive: deepClone(deal.receive),
    turnsLeft: deal.duration
  });
}
function incomingDealDialog(st, fromPlayer, deal) {
  openDialog(st, {
    title: '📜 交易提議：' + leaderName(fromPlayer),
    modal: true,
    build: function (body, close) {
      add(body, el('div', 'kciv-quote',
        '「朋友，讓我們做筆交易吧。這對雙方都有好處。」— ' + leaderName(fromPlayer)));
      add(body, sectionTitle('對方提供'));
      add(body, dealSummary(deal.give || deal.receive || {}));
      add(body, sectionTitle('要求我方提供'));
      add(body, dealSummary(deal.receive || deal.give || {}));
      var row = rowEl();
      row.style.justifyContent = 'flex-end';
      add(row, btn('❌ 拒絕', 'kciv-danger', function () {
        callApi('respondDeal', null, st.game, deal.id, false);
        pushNotification(st, '拒絕交易', '你拒絕了' + leaderName(fromPlayer) + '的交易。',
          'diplomacy');
        close();
        refreshAll(st);
      }));
      add(row, btn('✅ 接受', 'kciv-primary', function () {
        var result = callApi('respondDeal', null, st.game, deal.id, true);
        if (result == null && !hasApi('respondDeal')) {
          applyDealLocal(st, human(st), fromPlayer, {
            give: deal.receive || {}, receive: deal.give || {},
            duration: deal.duration || 30
          });
        }
        pushNotification(st, '交易成立', '你接受了' + leaderName(fromPlayer) + '的交易。',
          'diplomacy');
        close();
        refreshAll(st);
      }));
      add(body, row);
    }
  });
}
function dealSummary(side) {
  var parts = [];
  if (num(side.gold)) parts.push('🪙 ' + fmt(side.gold) + ' 金幣');
  if (num(side.goldPerTurn)) parts.push('🪙 ' + fmt(side.goldPerTurn) + ' 金幣/回合');
  (side.luxuries || []).forEach(function (luxId) {
    var meta = RESOURCE_META[luxId] || { label: luxId, icon: '💎' };
    parts.push(meta.icon + ' ' + meta.label);
  });
  if (side.openBorders) parts.push('🛂 開放邊界');
  if (!parts.length) parts.push('（無）');
  var list = colEl();
  parts.forEach(function (part) { add(list, kvRow(part, '')); });
  return list;
}
function renderCityStateDetail(st, body, cs) {
  var player = human(st);
  var type = CITY_STATE_TYPES[cs.cityStateType] || { label: '城邦', icon: '🏙️' };
  var hero = el('div', 'kciv-leader-hero');
  add(hero, el('div', 'kciv-leader-icon', type.icon));
  add(hero, el('h3', null, playerName(cs)));
  add(hero, el('div', 'kciv-note', type.label + '城邦'));
  add(body, hero);
  var envoys = num(player.envoys && player.envoys[cs.id]);
  var suzerain = suzerainOfGuarded(st, cs);
  add(body, kvRow('我的使節', envoys + ' 位'));
  add(body, kvRow('宗主國', suzerain ? playerIcon(suzerain) + ' ' + playerName(suzerain) : '無'));
  add(body, kvRow('影響力點數', fmt(player.influence)));
  add(body, sectionTitle('使節加成'));
  var bonusByType = {
    scientific: '首都與學院科技加成', cultural: '首都與劇院廣場文化加成',
    militaristic: '首都與軍營生產力加成', religious: '首都與聖地信仰加成',
    trade: '首都與商業中心金幣加成', industrial: '首都與工業區生產力加成'
  };
  add(body, kvRow('1 位使節', bonusByType[cs.cityStateType] || '產出加成'));
  add(body, kvRow('3 位使節', '所有同類區域加成提高'));
  add(body, kvRow('6 位使節', '加成再次提高'));
  add(body, kvRow('宗主（最多且 ≥3）', '獨特宗主加成 + 徵召軍隊權利'));
  if (cs.quest) {
    add(body, sectionTitle('❗ 城邦任務'));
    add(body, el('p', null, typeof cs.quest === 'string' ? cs.quest :
      str(cs.quest.description || cs.quest.text, '完成任務獲得使節')));
    add(body, note('完成任務可免費獲得 1 位使節。'));
  }
  add(body, sectionTitle('行動'));
  var grid = gridEl('kciv-grid-2');
  add(grid, btn('📨 派遣使節', 'kciv-primary', function () {
    sendEnvoyAction(st, cs);
  }));
  add(grid, btn('⚔️ 宣戰', 'kciv-danger', function () {
    declareWarDialog(st, cs);
  }));
  if (suzerain && String(suzerain.id) === String(player.id)) {
    add(grid, btn('🪖 徵召軍隊', '', function () {
      var result = callApi('levyMilitary', null, st.game, cs.id);
      if (result == null && !hasApi('levyMilitary')) {
        toast(st, '已徵召 ' + playerName(cs) + ' 的軍隊（示意，30 回合）');
      }
      refreshAll(st);
    }));
  }
  add(body, grid);
  add(body, note('影響力點數隨回合累積，政府與政策可加速。'));
}
function sendEnvoyAction(st, cs) {
  var player = human(st);
  var result = callApi('sendEnvoy', null, st.game, player.id, cs.id);
  if (result === false) { toast(st, '沒有可派遣的使節（影響力不足）'); return; }
  if (result == null && !hasApi('sendEnvoy')) {
    if (num(player.influence) < 100 && num(player.envoysAvailable) <= 0) {
      /* still allow in fallback demo, but warn */
      toast(st, '影響力不足 — 示意模式仍派遣使節');
    }
    if (!isObj(player.envoys)) player.envoys = {};
    player.envoys[cs.id] = num(player.envoys[cs.id]) + 1;
    player.influence = Math.max(0, num(player.influence) - 100);
  }
  pushNotification(st, '派遣使節', '你向' + playerName(cs) + '派遣了一位使節。', 'diplomacy');
  refreshAll(st);
  renderPanel(st);
}
registerPanel('diplomacy', '🤝 外交', renderDiplomacyPanel);

/* ====================== trade routes ====================== */

function availableTradeRoutesOf(st, fromCityId) {
  var player = human(st);
  var fromApi = callApi('availableTradeRoutes', null, st.game,
    player && player.id, fromCityId);
  if (isArr(fromApi) && fromApi.length) return fromApi;
  var routes = [];
  var origins = fromCityId ? [cityById(st.game, fromCityId)].filter(Boolean) :
    (player ? citiesOfPlayer(st.game, player.id) : []);
  origins.forEach(function (origin) {
    citiesOf(st.game).forEach(function (dest) {
      if (String(dest.id) === String(origin.id)) return;
      var dist = hexDistance(int(origin.q), int(origin.r), int(dest.q), int(dest.r));
      if (dist > 15) return;
      var international = String(dest.ownerId) !== String(origin.ownerId);
      routes.push({
        fromCityId: origin.id, toCityId: dest.id,
        fromName: origin.name, toName: dest.name,
        international: international, distance: dist,
        yields: international ?
          { gold: 3 + Math.floor(dist / 3), science: 1, culture: 1 } :
          { food: 2, production: 1 }
      });
    });
  });
  return routes.sort(function (a, b) {
    var score = function (r) {
      return Object.keys(r.yields).reduce(function (s, k) { return s + r.yields[k]; }, 0);
    };
    return score(b) - score(a);
  });
}
function openTradeRoutePicker(st, fromCityId) {
  openDialog(st, {
    title: '🐫 選擇貿易路線',
    wide: true,
    build: function (body, close) {
      var routes = availableTradeRoutesOf(st, fromCityId);
      if (!routes.length) {
        add(body, emptyBox('沒有可用的貿易路線。需要商人單位與商業中心/港口。'));
        return;
      }
      add(body, note('國內路線提供食物與生產力；國際路線提供金幣、科技與文化，' +
        '並建立道路與外交能見度。'));
      routes.slice(0, 30).forEach(function (route) {
        var from = cityById(st.game, route.fromCityId || route.from);
        var to = cityById(st.game, route.toCityId || route.to);
        var card = btn('', 'kciv-prod-item', function () {
          close();
          startTradeRouteAction(st, route.fromCityId || route.from,
            route.toCityId || route.to);
        });
        add(card, el('span', 'kciv-prod-icon', '🐫'));
        var main = colEl('kciv-prod-main');
        add(main, el('span', 'kciv-prod-name',
          (from ? from.name : route.fromName || '?') + ' → ' +
          (to ? to.name : route.toName || '?') +
          (route.international ? '（國際）' : '（國內）')));
        var yieldText = route.yields ? Object.keys(route.yields).map(function (k) {
          return (YIELD_META[k] ? YIELD_META[k].icon : k) + '+' + route.yields[k];
        }).join(' ') : '';
        add(main, el('span', 'kciv-prod-desc',
          yieldText + (route.distance ? '・距離 ' + route.distance + ' 格' : '')));
        add(card, main);
        add(body, card);
      });
    }
  });
}
function startTradeRouteAction(st, fromCityId, toCityId) {
  var player = human(st);
  var result = callApi('startTradeRoute', null, st.game, player && player.id,
    fromCityId, toCityId);
  if (result === false) { toast(st, '無法建立貿易路線'); return; }
  if (result == null && !hasApi('startTradeRoute')) {
    if (!isArr(player.tradeRoutes)) player.tradeRoutes = [];
    var from = cityById(st.game, fromCityId);
    var to = cityById(st.game, toCityId);
    var international = from && to && String(from.ownerId) !== String(to.ownerId);
    player.tradeRoutes.push({
      id: uid('route'), fromCityId: fromCityId, toCityId: toCityId,
      yields: international ? { gold: 4, science: 1 } : { food: 2, production: 1 },
      turnsLeft: 20
    });
  }
  var fromCity = cityById(st.game, fromCityId);
  var toCity = cityById(st.game, toCityId);
  pushNotification(st, '貿易路線建立',
    (fromCity ? fromCity.name : '?') + ' → ' + (toCity ? toCity.name : '?'), 'trade');
  markTutorial(st, 'trade');
  refreshAll(st);
}

/* ====================== religion ====================== */

function renderReligionPanel(st, body) {
  var player = human(st);
  if (!st.game || !player) { add(body, emptyBox('開始遊戲後可管理宗教。')); return; }
  var y = empireYields(st.game, player.id);
  var summary = rowEl();
  add(summary, statBox('🕊️', '信仰儲備', fmt(player.faith), fmtSigned(y.faith) + '/回合'));
  add(summary, statBox('🏛️', '萬神殿', player.pantheon ?
    beliefName('pantheon', player.pantheon) : '尚未選擇', ''));
  add(summary, statBox('✝️', '宗教', player.religion ?
    religionName(player.religion) : '尚未創立', ''));
  add(body, summary);
  var actions = rowEl();
  if (!player.pantheon) {
    add(actions, btn('🏛️ 選擇萬神殿（25 信仰）', 'kciv-primary', function () {
      openPantheonDialog(st);
    }));
  }
  if (!player.religion) {
    add(actions, btn('✝️ 創立宗教（需大預言家）', 'kciv-primary', function () {
      openReligionDialog(st);
    }));
  } else {
    add(actions, btn('📿 強化宗教（使徒傳福音）', '', function () {
      openEnhanceReligionDialog(st);
    }));
  }
  add(body, actions);
  add(body, sectionTitle('🕊️ 宗教勝利進度'));
  add(body, religionVictorySection(st));
  add(body, sectionTitle('世界宗教'));
  var religions = st.game.religions || [];
  if (isArr(religions) && religions.length) {
    religions.forEach(function (religion) {
      var founder = playerById(st.game, religion.founderId || religion.ownerId);
      var card = cardEl();
      add(card, el('h4', null, (religion.icon || '🕊️') + ' ' + religionName(religion)));
      add(card, kvRow('創立者', founder ? playerName(founder) : '未知'));
      if (religion.beliefs) {
        add(card, kvRow('信條', (isArr(religion.beliefs) ? religion.beliefs : [])
          .map(function (b) { return beliefName(null, b); }).join('、')));
      }
      if (religion.followers != null) add(card, kvRow('信徒', fmt(religion.followers)));
      if (religion.cities != null) add(card, kvRow('信仰城市', fmt(religion.cities)));
      add(body, card);
    });
  } else {
    add(body, note('尚無文明創立宗教。建造聖地、累積大預言家點數搶先創立！'));
  }
  add(body, sectionTitle('我的城市宗教壓力'));
  var cities = citiesOfPlayer(st.game, player.id);
  if (!cities.length) add(body, emptyBox('尚無城市。'));
  cities.forEach(function (city) {
    var majority = city.majorityReligion || city.religion || '無主流宗教';
    add(body, kvRow(city.name, str(majority) +
      (city.religiousPressure != null ? '・壓力 ' + fmt(city.religiousPressure) : '')));
  });
  add(body, note('宗教壓力來自鄰近信仰城市、貿易路線與宗教單位傳播。' +
    '使徒可在神學戰鬥中擊敗敵方宗教單位。'));
}
function religionName(religion) {
  if (!religion) return '未命名宗教';
  if (typeof religion === 'string') return religion;
  return str(religion.name, '未命名宗教');
}
function beliefName(kind, beliefId) {
  var id = isObj(beliefId) ? beliefId.id : beliefId;
  var kinds = kind ? [kind] : Object.keys(FALLBACK_BELIEFS);
  for (var i = 0; i < kinds.length; i++) {
    var found = entryById(dataBeliefs(kinds[i]), id);
    if (found) return entryName(found);
  }
  return str(id, '未知信條');
}
function religionVictorySection(st) {
  var wrap = colEl();
  var progress = callApi('religionVictoryProgress', null, st.game);
  var rows = [];
  if (isArr(progress)) {
    rows = progress.map(function (entry) {
      return {
        player: playerById(st.game, entry.playerId || entry.id),
        converted: num(entry.converted != null ? entry.converted : entry.civs),
        total: num(entry.total, majorPlayers(st.game).length)
      };
    });
  } else if (isObj(progress)) {
    rows = Object.keys(progress).map(function (pid) {
      return { player: playerById(st.game, pid),
        converted: num(progress[pid]), total: majorPlayers(st.game).length };
    });
  } else {
    var majors = majorPlayers(st.game);
    rows = majors.filter(function (p) { return p.religion; }).map(function (p) {
      var converted = majors.filter(function (other) {
        var cities = citiesOfPlayer(st.game, other.id);
        if (!cities.length) return false;
        var following = cities.filter(function (city) {
          return String(city.majorityReligion || city.religion || '') ===
            religionName(p.religion);
        }).length;
        return following > cities.length / 2;
      }).length;
      return { player: p, converted: converted, total: majors.length };
    });
  }
  if (!rows.length) {
    add(wrap, note('尚無宗教創立，宗教勝利進度為零。'));
    return wrap;
  }
  rows.sort(function (a, b) { return b.converted - a.converted; });
  rows.forEach(function (row) {
    if (!row.player) return;
    add(wrap, labeledBar(
      playerIcon(row.player) + ' ' + playerName(row.player),
      pct(row.converted, row.total),
      row.converted + ' / ' + row.total + ' 文明', 'kciv-bar-faith'));
  });
  add(wrap, note('讓你的宗教成為每個文明超過半數城市的主流宗教即可獲勝。'));
  return wrap;
}
function openPantheonDialog(st) {
  openDialog(st, {
    title: '🏛️ 選擇萬神殿信仰',
    wide: true,
    build: function (body, close) {
      add(body, note('萬神殿是宗教的雛形：選擇一項永久加成（消耗 25 信仰）。'));
      var grid = gridEl('kciv-grid-2');
      dataBeliefs('pantheon').forEach(function (belief) {
        var card = btn('', 'kciv-policy-card', function () {
          foundPantheonAction(st, belief.id);
          close();
        });
        add(card, el('b', null, '🏛️ ' + entryName(belief)));
        add(card, el('div', 'kciv-node-meta', str(belief.effect || belief.desc)));
        add(grid, card);
      });
      add(body, grid);
    }
  });
}
function foundPantheonAction(st, beliefId) {
  var player = human(st);
  var result = callApi('foundPantheon', null, st.game, player.id, beliefId);
  if (result === false) { toast(st, '無法選擇萬神殿（信仰不足？）'); return; }
  if (result == null && !hasApi('foundPantheon')) {
    if (num(player.faith) < 25) { toast(st, '信仰不足（需要 25）'); return; }
    player.faith = num(player.faith) - 25;
    player.pantheon = beliefId;
    player.pendingPantheon = false;
  }
  pushNotification(st, '萬神殿建立', '你的文明選擇了「' +
    beliefName('pantheon', beliefId) + '」。', 'religion');
  refreshAll(st);
  if (st.panel === 'religion') renderPanel(st);
}
var RELIGION_NAMES = ['佛教', '基督教', '伊斯蘭教', '印度教', '猶太教', '道教',
  '神道教', '祆教', '錫克教', '耆那教', '巴哈伊教', '儒教'];
var RELIGION_ICONS = ['☸️', '✝️', '☪️', '🕉️', '✡️', '☯️', '⛩️', '🔥', '🪯', '🪷', '⭐', '📜'];
function openReligionDialog(st) {
  var draft = { name: RELIGION_NAMES[0], icon: RELIGION_ICONS[0],
    follower: null, founder: null };
  openDialog(st, {
    title: '✝️ 創立宗教',
    wide: true,
    build: function (body, close) {
      function rerender() {
        clear(body);
        add(body, note('選擇宗教名稱、圖示，以及信徒信條與創立者信條。' +
          '創立宗教需要大預言家在聖地啟動。'));
        var nameRow = rowEl();
        RELIGION_NAMES.forEach(function (name, index) {
          add(nameRow, btn(RELIGION_ICONS[index] + ' ' + name,
            'kciv-small' + (draft.name === name ? ' kciv-on' : ''), function () {
              draft.name = name;
              draft.icon = RELIGION_ICONS[index];
              rerender();
            }));
        });
        add(body, nameRow);
        var customInput = textInput('', '或輸入自訂宗教名稱…');
        on(customInput, 'input', function () {
          if (customInput.value.trim()) draft.name = customInput.value.trim();
        });
        add(body, fieldRow('自訂名稱', customInput));
        add(body, sectionTitle('信徒信條（所有信仰城市受益）'));
        add(body, beliefPicker('follower', draft.follower, function (id) {
          draft.follower = id; rerender();
        }));
        add(body, sectionTitle('創立者信條（僅創立者受益）'));
        add(body, beliefPicker('founder', draft.founder, function (id) {
          draft.founder = id; rerender();
        }));
        var row = rowEl();
        row.style.justifyContent = 'flex-end';
        add(row, btn('取消', '', close));
        var confirmBtn = btn('✝️ 創立「' + draft.name + '」', 'kciv-primary',
          function () {
            if (!draft.follower || !draft.founder) {
              toast(st, '請選擇信徒信條與創立者信條');
              return;
            }
            foundReligionAction(st, draft);
            close();
          });
        add(row, confirmBtn);
        add(body, row);
      }
      rerender();
    }
  });
}
function beliefPicker(kind, selectedId, onPick) {
  var grid = gridEl('kciv-grid-2');
  dataBeliefs(kind).forEach(function (belief) {
    var card = btn('', 'kciv-policy-card' +
      (String(selectedId) === String(belief.id) ? ' kciv-on' : ''),
      function () { onPick(belief.id); });
    add(card, el('b', null, entryName(belief)));
    add(card, el('div', 'kciv-node-meta', str(belief.effect || belief.desc)));
    add(grid, card);
  });
  return grid;
}
function foundReligionAction(st, draft) {
  var player = human(st);
  var payload = { name: draft.name, icon: draft.icon,
    beliefs: [draft.follower, draft.founder],
    followerBelief: draft.follower, founderBelief: draft.founder };
  var result = callApi('foundReligion', null, st.game, player.id, payload);
  if (result === false) { toast(st, '無法創立宗教（需要大預言家）'); return; }
  if (result == null && !hasApi('foundReligion')) {
    player.religion = payload;
    player.pendingReligion = false;
    if (!isArr(st.game.religions)) st.game.religions = [];
    st.game.religions.push(Object.assign({ founderId: player.id }, payload));
    var capital = capitalOf(st.game, player.id);
    if (capital) capital.majorityReligion = draft.name;
  }
  pushNotification(st, '宗教創立', '「' + draft.name + '」在你的文明誕生了！', 'religion');
  notify('WhiskyBoss 文明', '宗教創立：' + draft.name);
  refreshAll(st);
  if (st.panel === 'religion') renderPanel(st);
}
function openEnhanceReligionDialog(st) {
  var draft = { enhancer: null, worship: null };
  openDialog(st, {
    title: '📿 強化宗教',
    wide: true,
    build: function (body, close) {
      function rerender() {
        clear(body);
        add(body, note('使徒「傳福音」可為宗教新增強化信條與崇拜建築。'));
        add(body, sectionTitle('強化信條'));
        add(body, beliefPicker('enhancer', draft.enhancer, function (id) {
          draft.enhancer = id; rerender();
        }));
        add(body, sectionTitle('崇拜建築'));
        add(body, beliefPicker('worship', draft.worship, function (id) {
          draft.worship = id; rerender();
        }));
        var row = rowEl();
        row.style.justifyContent = 'flex-end';
        add(row, btn('取消', '', close));
        add(row, btn('📿 強化宗教', 'kciv-primary', function () {
          if (!draft.enhancer || !draft.worship) {
            toast(st, '請選擇強化信條與崇拜建築');
            return;
          }
          var player = human(st);
          var result = callApi('enhanceReligion', null, st.game, player.id, draft);
          if (result == null && !hasApi('enhanceReligion') && isObj(player.religion)) {
            if (!isArr(player.religion.beliefs)) player.religion.beliefs = [];
            player.religion.beliefs.push(draft.enhancer, draft.worship);
          }
          pushNotification(st, '宗教強化', '你的宗教獲得了新的信條。', 'religion');
          close();
          refreshAll(st);
        }));
        add(body, row);
      }
      rerender();
    }
  });
}
registerPanel('religion', '🕊️ 宗教', renderReligionPanel);

/* ====================== great people ====================== */

var GREAT_TYPES = [
  { id: 'scientist', label: '大科學家', icon: '🔬' },
  { id: 'writer', label: '大作家', icon: '✍️' },
  { id: 'artist', label: '大藝術家', icon: '🎨' },
  { id: 'musician', label: '大音樂家', icon: '🎵' },
  { id: 'engineer', label: '大工程師', icon: '🏗️' },
  { id: 'merchant', label: '大商人', icon: '💰' },
  { id: 'general', label: '大將軍', icon: '🎖️' },
  { id: 'admiral', label: '大海軍上將', icon: '⚓' },
  { id: 'prophet', label: '大預言家', icon: '🕊️' }
];
function availableGreatPeopleOf(st) {
  var fromApi = callApi('availableGreatPeople', null, st.game);
  if (isArr(fromApi) && fromApi.length) {
    return fromApi.map(function (gp) {
      return typeof gp === 'string' ?
        entryById(dataGreatPeople(), gp) : gp;
    }).filter(Boolean);
  }
  var claimed = (st.game && st.game.claimedGreatPeople) || [];
  return dataGreatPeople().filter(function (gp) {
    return claimed.map(String).indexOf(String(gp.id)) < 0;
  });
}
function greatPointsOf(player, type) {
  if (!player) return 0;
  var points = player.greatPeoplePoints || player.greatPoints || {};
  return num(points[type]);
}
function renderGreatPanel(st, body) {
  var player = human(st);
  if (!st.game || !player) { add(body, emptyBox('開始遊戲後可招募偉人。')); return; }
  add(body, sectionTitle('🌟 我的偉人點數'));
  var pointsGrid = gridEl('kciv-grid-4');
  GREAT_TYPES.forEach(function (type) {
    var card = cardEl();
    add(card, el('h4', null, type.icon + ' ' + type.label));
    add(card, el('b', null, fmt(greatPointsOf(player, type.id)) + ' 點'));
    add(pointsGrid, card);
  });
  add(body, pointsGrid);
  add(body, note('區域建築與政策卡提供偉人點數；點數達標自動招募，' +
    '也可用金幣或信仰提前招募（Patronage）。'));
  add(body, sectionTitle('可招募偉人'));
  var candidates = availableGreatPeopleOf(st);
  if (!candidates.length) add(body, emptyBox('目前沒有可招募的偉人。'));
  GREAT_TYPES.forEach(function (type) {
    var list = candidates.filter(function (gp) { return gp.type === type.id; });
    if (!list.length) return;
    add(body, el('div', 'kciv-note', type.icon + ' ' + type.label));
    list.slice(0, 4).forEach(function (gp) {
      add(body, greatPersonRow(st, gp, type));
    });
  });
  var recruited = player.greatPeople || [];
  if (isArr(recruited) && recruited.length) {
    add(body, sectionTitle('已招募偉人'));
    recruited.forEach(function (gpId) {
      var gp = entryById(dataGreatPeople(), isObj(gpId) ? gpId.id : gpId);
      add(body, kvRow(gp ? entryName(gp) : str(gpId),
        gp ? str(gp.typeLabel || gp.type) : ''));
    });
  }
}
function greatPersonRow(st, gp, type) {
  var player = human(st);
  var cost = num(gp.cost, 100);
  var points = greatPointsOf(player, gp.type);
  var goldCost = Math.max(50, Math.round((cost - points) * 15));
  var faithCost = Math.max(40, Math.round((cost - points) * 10));
  var card = el('div', 'kciv-card');
  card.style.margin = '6px 0';
  var head = rowEl();
  add(head, el('span', 'kciv-civ-icon', type.icon));
  var main = colEl();
  main.style.flex = '1';
  add(main, el('b', null, entryName(gp) + '（' +
    (gp.typeLabel || type.label) + '）'));
  add(main, el('span', 'kciv-note', str(gp.effect || gp.desc) +
    (gp.era ? '・' + (eraById(gp.era) ? entryName(eraById(gp.era)) : gp.era) : '')));
  add(head, main);
  add(card, head);
  add(card, labeledBar('偉人點數', pct(points, cost),
    fmt(points) + ' / ' + fmt(cost), 'kciv-bar-gold'));
  var actions = rowEl();
  var recruitBtn = btn('🌟 招募', 'kciv-primary', function () {
    recruitGreatPersonAction(st, gp, 'points');
  });
  recruitBtn.disabled = points < cost;
  recruitBtn.title = points < cost ? '偉人點數不足' : '以點數招募';
  add(actions, recruitBtn);
  var goldBtn = btn('🪙 贊助 ' + fmt(goldCost), '', function () {
    recruitGreatPersonAction(st, gp, 'gold');
  });
  goldBtn.disabled = num(player.gold) < goldCost;
  add(actions, goldBtn);
  var faithBtn = btn('🕊️ 信仰贊助 ' + fmt(faithCost), '', function () {
    recruitGreatPersonAction(st, gp, 'faith');
  });
  faithBtn.disabled = num(player.faith) < faithCost;
  add(actions, faithBtn);
  add(card, actions);
  return card;
}
function recruitGreatPersonAction(st, gp, method) {
  var player = human(st);
  var result = callApi('recruitGreatPerson', null, st.game, player.id, gp.id, method);
  if (result === false) { toast(st, '招募失敗'); return; }
  if (result == null && !hasApi('recruitGreatPerson')) {
    var cost = num(gp.cost, 100);
    var points = greatPointsOf(player, gp.type);
    if (method === 'gold') {
      var goldCost = Math.max(50, Math.round((cost - points) * 15));
      if (num(player.gold) < goldCost) { toast(st, '金幣不足'); return; }
      player.gold = num(player.gold) - goldCost;
    } else if (method === 'faith') {
      var faithCost = Math.max(40, Math.round((cost - points) * 10));
      if (num(player.faith) < faithCost) { toast(st, '信仰不足'); return; }
      player.faith = num(player.faith) - faithCost;
    }
    if (!isObj(player.greatPeoplePoints)) player.greatPeoplePoints = {};
    player.greatPeoplePoints[gp.type] = 0;
    if (!isArr(player.greatPeople)) player.greatPeople = [];
    player.greatPeople.push(gp.id);
    if (!isArr(st.game.claimedGreatPeople)) st.game.claimedGreatPeople = [];
    st.game.claimedGreatPeople.push(gp.id);
    if (gp.type === 'prophet') player.pendingReligion = true;
  }
  pushNotification(st, '偉人加入', entryName(gp) + ' 加入了你的文明！', 'great');
  refreshAll(st);
  renderPanel(st);
}
registerPanel('great', '🌟 偉人', renderGreatPanel);

/* ====================== wonders & eras ====================== */

function renderWondersPanel(st, body) {
  add(body, sectionTitle('📜 時代進程'));
  add(body, eraTimeline(st));
  if (st.game) {
    var player = human(st);
    add(body, kvRow('目前時代', eraName(st.game)));
    if (player && player.eraScore != null) {
      add(body, labeledBar('時代分數', pct(player.eraScore, 100),
        fmt(player.eraScore) + ' / 100', 'kciv-bar-gold'));
      add(body, note('時代分數決定下個時代是黃金、普通或黑暗時代。' +
        '歷史時刻（建城、奇觀、首次接觸等）可獲得分數。'));
    }
    if (player && player.age) {
      add(body, kvRow('目前狀態', { golden: '🌟 黃金時代', normal: '⚖️ 普通時代',
        dark: '🌑 黑暗時代', heroic: '🦸 英雄時代' }[player.age] || player.age));
    }
  }
  add(body, sectionTitle('⭐ 世界奇觀'));
  var wonders = dataWonders();
  var builtMap = {};
  if (st.game) {
    citiesOf(st.game).forEach(function (city) {
      (city.wonders || []).forEach(function (wid) {
        builtMap[String(isObj(wid) ? wid.id : wid)] = city;
      });
    });
    if (isObj(st.game.wondersBuilt)) {
      Object.keys(st.game.wondersBuilt).forEach(function (wid) {
        builtMap[wid] = st.game.wondersBuilt[wid];
      });
    }
  }
  dataEras().forEach(function (era, eraIdx) {
    var list = wonders.filter(function (w) { return eraIndexOf(w) === eraIdx; });
    if (!list.length) return;
    add(body, el('div', 'kciv-note', (era.icon || '📜') + ' ' + entryName(era)));
    var grid = gridEl('kciv-grid-2');
    list.forEach(function (wonder) {
      var built = builtMap[String(wonder.id)];
      var card = cardEl();
      if (built) card.style.opacity = '0.75';
      add(card, el('h4', null, '⭐ ' + entryName(wonder)));
      add(card, el('div', 'kciv-node-meta', str(wonder.effect || wonder.desc)));
      add(card, kvRow('生產成本', '⚙️ ' + fmt(costOf(wonder))));
      if (built) {
        var cityName = isObj(built) ? built.name : str(built);
        var owner = isObj(built) ? playerById(st.game, built.ownerId) : null;
        add(card, badge('已建成：' + cityName +
          (owner ? '（' + playerName(owner) + '）' : ''), 'kciv-badge-gold'));
      } else if (st.game) {
        add(card, badge('尚未建成', 'kciv-badge-good'));
      }
      add(grid, card);
    });
    add(body, grid);
  });
}
function eraTimeline(st) {
  var timeline = el('div', 'kciv-timeline');
  var current = st.game ? int(st.game.eraIndex) : 0;
  dataEras().forEach(function (era, index) {
    var cell = el('div', 'kciv-timeline-era' +
      (index === current ? ' kciv-on' : index < current ? ' kciv-done' : ''));
    add(cell, el('div', 'kciv-civ-icon', era.icon || '📜'));
    add(cell, el('div', null, entryName(era)));
    if (index === current) add(cell, badge('目前', 'kciv-badge-gold'));
    add(timeline, cell);
  });
  return timeline;
}
registerPanel('wonders', '⭐ 奇觀與時代', renderWondersPanel);

/* ====================== victory ====================== */

function victoryProgressOf(st) {
  var fromApi = callApi('victoryProgress', null, st.game);
  if (isObj(fromApi) || isArr(fromApi)) return fromApi;
  var majors = majorPlayers(st.game);
  var progress = {};
  Object.keys(VICTORY_META).forEach(function (kind) {
    progress[kind] = majors.map(function (player) {
      return { playerId: player.id, value: victoryValueLocal(st, kind, player),
        target: victoryTargetLocal(st, kind) };
    }).sort(function (a, b) { return b.value - a.value; });
  });
  return progress;
}
function victoryTargetLocal(st, kind) {
  switch (kind) {
    case 'science': return 5;
    case 'culture': return 100;
    case 'domination': return majorPlayers(st.game).length;
    case 'religion': return majorPlayers(st.game).length;
    case 'diplomatic': return 20;
    case 'score': return 1500;
    default: return 100;
  }
}
function victoryValueLocal(st, kind, player) {
  var game = st.game;
  switch (kind) {
    case 'science':
      return int(player.spaceProjects || player.scienceVictoryProgress);
    case 'culture':
      return int(player.tourists != null ? player.tourists :
        num(player.tourism) / 10);
    case 'domination': {
      var capitals = citiesOf(game).filter(function (city) {
        return (city.isCapital || city.capital) &&
          String(city.ownerId) === String(player.id);
      }).length;
      return capitals;
    }
    case 'religion': {
      if (!player.religion) return 0;
      return majorPlayers(game).filter(function (other) {
        var cities = citiesOfPlayer(game, other.id);
        if (!cities.length) return false;
        var following = cities.filter(function (city) {
          return String(city.majorityReligion || city.religion || '') ===
            religionName(player.religion);
        }).length;
        return following > cities.length / 2;
      }).length;
    }
    case 'diplomatic':
      return int(player.diplomaticVictoryPoints);
    case 'score':
      return int(scoreOf(game, player));
    default:
      return 0;
  }
}
function renderVictoryPanel(st, body) {
  if (!st.game) { add(body, emptyBox('開始遊戲後可查看勝利進度。')); return; }
  if (st.game.winner) {
    var winner = playerById(st.game, st.game.winner.playerId || st.game.winner);
    add(body, el('div', 'kciv-victory-hero',
      '🏆 ' + (winner ? playerName(winner) : '某文明') + ' 已獲勝'));
  }
  var progress = victoryProgressOf(st);
  var enabled = (st.game.settings && st.game.settings.victories) || {};
  Object.keys(VICTORY_META).forEach(function (kind) {
    var meta = VICTORY_META[kind];
    var card = cardEl();
    card.style.margin = '8px 0';
    add(card, el('h3', null, meta.icon + ' ' + meta.label +
      (enabled[kind] === false ? '（已停用）' : '')));
    add(card, note(meta.desc));
    var entries = isArr(progress) ?
      progress.filter(function (e) { return e.type === kind || e.kind === kind; }) :
      (progress[kind] || []);
    if (!entries.length) {
      add(card, note('尚無進度資料。'));
    }
    entries.slice(0, 6).forEach(function (entry) {
      var player = playerById(st.game, entry.playerId || entry.id);
      if (!player) return;
      var value = num(entry.value != null ? entry.value : entry.progress);
      var target = num(entry.target, victoryTargetLocal(st, kind));
      var isHuman = human(st) && String(player.id) === String(human(st).id);
      add(card, labeledBar(
        (isHuman ? '⭐ ' : '') + playerIcon(player) + ' ' + playerName(player),
        pct(value, target), fmt(value) + ' / ' + fmt(target),
        isHuman ? 'kciv-bar-gold' : ''));
    });
    add(body, card);
  });
}
registerPanel('victory', '🏆 勝利進度', renderVictoryPanel);

/* ====================== demographics & graphs ====================== */

function demographicsOf(st) {
  var fromApi = callApi('demographics', null, st.game);
  if (isArr(fromApi) && fromApi.length) return fromApi;
  if (isObj(fromApi)) {
    return Object.keys(fromApi).map(function (pid) {
      return Object.assign({ playerId: pid }, fromApi[pid]);
    });
  }
  return majorPlayers(st.game).map(function (player) {
    var cities = citiesOfPlayer(st.game, player.id);
    var y = empireYields(st.game, player.id);
    return {
      playerId: player.id,
      population: cities.reduce(function (s, c) { return s + int(c.pop, 1); }, 0),
      cities: cities.length,
      science: round1(y.science), culture: round1(y.culture),
      gold: int(player.gold), faith: int(player.faith),
      military: int(militaryStrength(st.game, player.id)),
      score: int(scoreOf(st.game, player)),
      techs: isArr(player.techs) ? player.techs.length : 0,
      civics: isArr(player.civics) ? player.civics.length : 0,
      land: gameTiles(st.game).filter(function (t) {
        return String(t.ownerId) === String(player.id);
      }).length
    };
  }).sort(function (a, b) { return b.score - a.score; });
}
function renderDemographicsPanel(st, body) {
  if (!st.game) { add(body, emptyBox('開始遊戲後可查看人口統計。')); return; }
  var rows = demographicsOf(st);
  add(body, sectionTitle('📊 文明排名'));
  var tableRows = rows.map(function (row, index) {
    var player = playerById(st.game, row.playerId || row.id);
    var isHuman = human(st) && player &&
      String(player.id) === String(human(st).id);
    return {
      _cls: isHuman ? 'kciv-row-on' : '',
      cells: [
        String(index + 1),
        player ? playerIcon(player) + ' ' + playerName(player) : '?',
        fmt(row.score), fmt(row.population), fmt(row.cities),
        fmt(row.science), fmt(row.culture), fmt(row.gold),
        fmt(row.military), fmt(row.techs), fmt(row.land)
      ]
    };
  });
  add(body, tableEl(
    ['#', '文明', '分數', '人口', '城市', '🔬/回合', '🎭/回合', '🪙 金庫',
     '🪖 軍事', '科技數', '領土'],
    tableRows));
  add(body, sectionTitle('📈 歷史趨勢（我的文明）'));
  var history = historyOf(st);
  if (history.length < 2) {
    add(body, note('歷史資料累積中 — 進行幾個回合後即可看到趨勢圖。'));
  }
  var charts = [
    { key: 'science', label: '🔬 科技/回合', color: '#5aa9e6' },
    { key: 'culture', label: '🎭 文化/回合', color: '#c678dd' },
    { key: 'gold', label: '🪙 金庫', color: '#f5c542' },
    { key: 'military', label: '🪖 軍事力量', color: '#e05f5f' },
    { key: 'score', label: '🏆 分數', color: '#57c98a' },
    { key: 'population', label: '👥 人口', color: '#e68ab0' }
  ];
  var grid = gridEl('kciv-grid-2');
  charts.forEach(function (chart) {
    var card = cardEl();
    add(card, el('h4', null, chart.label));
    var canvas = el('canvas', 'kciv-chart');
    canvas.width = 640; canvas.height = 260;
    add(card, canvas);
    add(grid, card);
    requestAnimationFrame(function () {
      drawLineChart(canvas, history, chart.key, chart.color, chart.label);
    });
  });
  add(body, grid);
  add(body, sectionTitle('多指標比較'));
  var compareCanvas = el('canvas', 'kciv-chart');
  compareCanvas.width = 1100; compareCanvas.height = 320;
  add(body, compareCanvas);
  var legend = el('div', 'kciv-legend');
  charts.slice(0, 5).forEach(function (chart) {
    var item = el('span');
    var swatch = el('i');
    swatch.style.background = chart.color;
    add(item, swatch, chart.label);
    add(legend, item);
  });
  add(body, legend);
  requestAnimationFrame(function () {
    drawMultiChart(compareCanvas, history, charts.slice(0, 5));
  });
}
function chartScales(canvas, history, keys) {
  var minTurn = history.length ? num(history[0].turn, 1) : 1;
  var maxTurn = history.length ? num(history[history.length - 1].turn, 1) : 1;
  var maxValue = 1;
  history.forEach(function (entry) {
    keys.forEach(function (key) {
      maxValue = Math.max(maxValue, num(entry[key]));
    });
  });
  return { minTurn: minTurn, maxTurn: Math.max(maxTurn, minTurn + 1),
    maxValue: maxValue * 1.12, width: canvas.width, height: canvas.height,
    padL: 46, padR: 14, padT: 16, padB: 28 };
}
function drawChartAxes(ctx, scales) {
  ctx.strokeStyle = '#39435c';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(scales.padL, scales.padT);
  ctx.lineTo(scales.padL, scales.height - scales.padB);
  ctx.lineTo(scales.width - scales.padR, scales.height - scales.padB);
  ctx.stroke();
  ctx.fillStyle = '#93a0ba';
  ctx.font = '11px sans-serif';
  ctx.textAlign = 'right';
  for (var i = 0; i <= 4; i++) {
    var value = scales.maxValue * i / 4;
    var y = scales.height - scales.padB -
      (scales.height - scales.padT - scales.padB) * i / 4;
    ctx.fillText(fmt(Math.round(value)), scales.padL - 5, y + 4);
    ctx.strokeStyle = 'rgba(57,67,92,0.4)';
    ctx.beginPath();
    ctx.moveTo(scales.padL, y);
    ctx.lineTo(scales.width - scales.padR, y);
    ctx.stroke();
  }
  ctx.textAlign = 'center';
  ctx.fillText('回合 ' + int(scales.minTurn), scales.padL + 22,
    scales.height - 8);
  ctx.fillText('回合 ' + int(scales.maxTurn),
    scales.width - scales.padR - 26, scales.height - 8);
}
function chartPoint(scales, entry, key) {
  var x = scales.padL + (scales.width - scales.padL - scales.padR) *
    (num(entry.turn, 1) - scales.minTurn) / (scales.maxTurn - scales.minTurn);
  var y = scales.height - scales.padB -
    (scales.height - scales.padT - scales.padB) *
    clamp(num(entry[key]) / scales.maxValue, 0, 1);
  return { x: x, y: y };
}
function drawLineChart(canvas, history, key, color, label) {
  var ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  var scales = chartScales(canvas, history, [key]);
  drawChartAxes(ctx, scales);
  if (history.length < 2) {
    ctx.fillStyle = '#93a0ba';
    ctx.textAlign = 'center';
    ctx.font = '13px sans-serif';
    ctx.fillText('資料累積中…', canvas.width / 2, canvas.height / 2);
    return;
  }
  ctx.beginPath();
  history.forEach(function (entry, index) {
    var point = chartPoint(scales, entry, key);
    if (index === 0) ctx.moveTo(point.x, point.y);
    else ctx.lineTo(point.x, point.y);
  });
  ctx.strokeStyle = color;
  ctx.lineWidth = 2.4;
  ctx.stroke();
  var last = chartPoint(scales, history[history.length - 1], key);
  ctx.beginPath();
  ctx.arc(last.x, last.y, 4, 0, Math.PI * 2);
  ctx.fillStyle = color;
  ctx.fill();
  ctx.fillStyle = '#e8ecf4';
  ctx.font = '700 12px sans-serif';
  ctx.textAlign = 'right';
  ctx.fillText(fmt(history[history.length - 1][key]),
    Math.min(canvas.width - 8, last.x + 4), Math.max(14, last.y - 9));
  void label;
}
function drawMultiChart(canvas, history, series) {
  var ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  var keys = series.map(function (s) { return s.key; });
  var scales = chartScales(canvas, history, keys);
  drawChartAxes(ctx, scales);
  if (history.length < 2) {
    ctx.fillStyle = '#93a0ba';
    ctx.textAlign = 'center';
    ctx.fillText('資料累積中…', canvas.width / 2, canvas.height / 2);
    return;
  }
  series.forEach(function (item) {
    ctx.beginPath();
    history.forEach(function (entry, index) {
      var point = chartPoint(scales, entry, item.key);
      if (index === 0) ctx.moveTo(point.x, point.y);
      else ctx.lineTo(point.x, point.y);
    });
    ctx.strokeStyle = item.color;
    ctx.lineWidth = 2;
    ctx.stroke();
  });
}
registerPanel('demographics', '📊 人口統計', renderDemographicsPanel);

/* ====================== advisor & tutorial ====================== */

function advisorTipsOf(st) {
  var fromApi = callApi('advisorTips', null, st.game, human(st) && human(st).id);
  if (isArr(fromApi) && fromApi.length) {
    return fromApi.map(function (tip) {
      return typeof tip === 'string' ? { icon: '🧑‍🏫', title: '顧問建議', text: tip } : tip;
    });
  }
  return localAdvisorTips(st);
}
function localAdvisorTips(st) {
  var tips = [];
  if (!st.game) return tips;
  var player = human(st);
  if (!player) return tips;
  var cities = citiesOfPlayer(st.game, player.id);
  var units = unitsOfPlayer(st.game, player.id);
  var y = empireYields(st.game, player.id);
  if (!cities.length) {
    tips.push({ icon: '🏙️', title: '建立首都', priority: 100,
      text: '選取拓荒者，在淡水（河流/湖泊）旁的肥沃格子建立第一座城市。' });
  }
  if (!researchOf(player).id) {
    tips.push({ icon: '🔬', title: '選擇科技', priority: 95,
      text: '尚未選擇研究科技。早期推薦陶器、畜牧業或採礦，視周邊資源而定。' });
  }
  if (!civicResearchOf(player).id) {
    tips.push({ icon: '🎭', title: '選擇市政', priority: 94,
      text: '法典是第一個市政，解鎖紀律與都市規劃政策卡。' });
  }
  cities.forEach(function (city) {
    if (!productionQueueOf(city).length) {
      tips.push({ icon: '⚙️', title: city.name + ' 閒置', priority: 90,
        text: city.name + ' 沒有生產項目，閒置的生產力就此浪費。' });
    }
    var growth = growthInfo(st.game, city);
    if (growth.surplus < 0) {
      tips.push({ icon: '🌾', title: city.name + ' 糧食短缺', priority: 85,
        text: city.name + ' 食物盈餘為負，人口將萎縮。建造農場或貿易路線。' });
    }
    if (growth.housingFactor < 1) {
      tips.push({ icon: '🏠', title: city.name + ' 住房不足', priority: 70,
        text: city.name + ' 成長受住房限制。穀倉、引水渠或社區可增加住房。' });
    }
    var amenity = amenityStatus(city, growth);
    if (amenity.cls === 'kciv-bad') {
      tips.push({ icon: '🎪', title: city.name + ' 宜居度危機', priority: 80,
        text: city.name + ' 居民' + amenity.label + '。改良奢侈資源或建造娛樂園區。' });
    }
  });
  if (y.gold < 0) {
    tips.push({ icon: '🪙', title: '財政赤字', priority: 88,
      text: '每回合金幣為負。建造商業中心、市場，或解散多餘單位。' });
  }
  var military = units.filter(function (u) { return !isCivilian(u); }).length;
  if (cities.length && military < cities.length) {
    tips.push({ icon: '🪖', title: '軍力薄弱', priority: 75,
      text: '你的軍隊規模小於城市數量，容易成為蠻族與鄰國的目標。' });
  }
  if (cities.length === 1 && int(st.game.turn, 1) > 30) {
    tips.push({ icon: '🏕️', title: '擴張時機', priority: 65,
      text: '只有一座城市會落後。生產拓荒者建立第二座城市。' });
  }
  if (!player.pantheon && num(player.faith) >= 25) {
    tips.push({ icon: '🏛️', title: '萬神殿就緒', priority: 60,
      text: '信仰已達 25，可選擇萬神殿信仰獲得永久加成。' });
  }
  var idle = units.filter(function (u) {
    return num(u.moves) > 0 && !u.fortified && !u.sleeping;
  });
  if (idle.length > 2) {
    tips.push({ icon: '⏭️', title: '單位待命', priority: 40,
      text: idle.length + ' 個單位尚未行動，按 Tab 依序指揮。' });
  }
  if (!tips.length) {
    tips.push({ icon: '✅', title: '帝國運作良好', priority: 10,
      text: '目前沒有緊急事項。考慮探索地圖、爭取城邦宗主權或規劃奇觀。' });
  }
  return tips.sort(function (a, b) {
    return num(b.priority) - num(a.priority);
  });
}
function tipCard(tip) {
  var card = el('div', 'kciv-tip');
  add(card, el('span', 'kciv-tip-icon', tip.icon || '🧑‍🏫'));
  var main = colEl();
  add(main, el('b', null, tip.title || '顧問建議'));
  add(main, el('span', null, tip.text || tip.body || ''));
  add(card, main);
  return card;
}
function tutorialProgress(st) {
  var done = TUTORIAL_STEPS.filter(function (step) {
    return st.tutorialDone[step.id];
  }).length;
  return { done: done, total: TUTORIAL_STEPS.length };
}
function renderAdvisorPanel(st, body) {
  add(body, sectionTitle('🧑‍🏫 顧問建議'));
  var tips = advisorTipsOf(st);
  if (!tips.length) add(body, emptyBox('開始遊戲後顧問會提供建議。'));
  tips.forEach(function (tip) { add(body, tipCard(tip)); });
  var progress = tutorialProgress(st);
  add(body, sectionTitle('🎓 新手教學清單（' + progress.done + ' / ' +
    progress.total + '）'));
  add(body, barEl(pct(progress.done, progress.total), 'kciv-bar-gold',
    progress.done + '/' + progress.total));
  TUTORIAL_STEPS.forEach(function (step) {
    var done = !!st.tutorialDone[step.id];
    var item = el('div', 'kciv-check-item' + (done ? ' kciv-done' : ''));
    add(item, el('span', 'kciv-civ-icon', done ? '✅' : '⬜'));
    var main = colEl();
    main.style.flex = '1';
    add(main, el('b', 'kciv-check-label', step.label));
    add(main, el('span', 'kciv-note', step.hint));
    add(item, main);
    add(item, btn(done ? '取消完成' : '標記完成', 'kciv-small', function () {
      st.tutorialDone[step.id] = !done;
      storageSet('civ-tutorial', st.tutorialDone);
      renderPanel(st);
    }));
    add(body, item);
  });
  add(body, btn('↩️ 重置教學進度', '', function () {
    st.tutorialDone = {};
    storageSet('civ-tutorial', {});
    renderPanel(st);
  }));
  add(body, sectionTitle('策略小抄'));
  var strategies = [
    ['🌾 早期擴張', '前 50 回合以拓荒者與建造者為主，3~4 座城市是健康節奏。'],
    ['🏘️ 區域相鄰', '學院靠山、聖地靠山、工業區靠礦場與引水渠，規劃相鄰加成。'],
    ['💡 尤里卡', '刻意完成尤里卡/靈感條件，等於免費 40% 研究進度。'],
    ['🐫 貿易路線', '國內路線餵養新城市成長，國際路線賺金幣與外交能見度。'],
    ['🏙️ 城邦', '首位使節加成最划算；宗主加成可能改變戰局。'],
    ['⚔️ 戰爭時機', '獨特單位登場的時代是進攻窗口；攻城需要攻城單位破牆。']
  ];
  strategies.forEach(function (item) {
    add(body, tipCard({ icon: item[0].split(' ')[0],
      title: item[0].slice(item[0].indexOf(' ') + 1), text: item[1] }));
  });
}
registerPanel('advisor', '🧑‍🏫 顧問', renderAdvisorPanel);

/* ====================== civilopedia-lite ====================== */

var PEDIA_CATEGORIES = [
  { id: 'all', label: '全部' }, { id: 'techs', label: '🔬 科技' },
  { id: 'civics', label: '🎭 市政' }, { id: 'units', label: '🪖 單位' },
  { id: 'buildings', label: '🏛️ 建築' }, { id: 'districts', label: '🏘️ 區域' },
  { id: 'wonders', label: '⭐ 奇觀' }, { id: 'civs', label: '👑 文明' },
  { id: 'governments', label: '🏛️ 政府' }, { id: 'policies', label: '🃏 政策' },
  { id: 'beliefs', label: '🕊️ 信條' }, { id: 'great', label: '🌟 偉人' },
  { id: 'terrain', label: '🗺️ 地形資源' }
];
function pediaEntries() {
  var entries = [];
  dataTechs().forEach(function (tech) {
    entries.push({ category: 'techs', icon: '🔬', name: entryName(tech),
      subtitle: (eraById(tech.era) ? entryName(eraById(tech.era)) : tech.era) +
        '・成本 ' + fmt(costOf(tech)) + ' 🔬',
      body: [prereqsOf(tech).length ? '前置科技：' + prereqsOf(tech).map(function (pre) {
          var t = techById(pre); return t ? entryName(t) : pre;
        }).join('、') : '無前置科技',
        unlocksOf(tech).length ? '解鎖：' + unlocksOf(tech).map(describeUnlock).join('、') : '',
        tech.eureka ? '💡 尤里卡：' + tech.eureka : '',
        str(tech.desc)].filter(Boolean).join('\n') });
  });
  dataCivics().forEach(function (civic) {
    entries.push({ category: 'civics', icon: '🎭', name: entryName(civic),
      subtitle: (eraById(civic.era) ? entryName(eraById(civic.era)) : civic.era) +
        '・成本 ' + fmt(costOf(civic)) + ' 🎭',
      body: [prereqsOf(civic).length ? '前置市政：' + prereqsOf(civic).map(function (pre) {
          var c = civicById(pre); return c ? entryName(c) : pre;
        }).join('、') : '無前置市政',
        unlocksOf(civic).length ? '解鎖：' + unlocksOf(civic).map(describeUnlock).join('、') : '',
        civic.inspiration ? '💡 靈感：' + civic.inspiration : '',
        str(civic.desc)].filter(Boolean).join('\n') });
  });
  dataUnits().forEach(function (unit) {
    entries.push({ category: 'units', icon: unit.icon || '🪖', name: entryName(unit),
      subtitle: (UNIT_CLASS_LABEL[unit.class] || unit.class || '') +
        '・成本 ' + fmt(costOf(unit)) + ' ⚙️',
      body: ['戰鬥力 ' + fmt(unit.strength) + '・移動力 ' + fmt(unit.moves),
        unit.rangedStrength ? '遠程戰鬥力 ' + fmt(unit.rangedStrength) +
          '・射程 ' + fmt(unit.range) : '',
        unit.requiresTech ? '需要科技：' + entryName(techById(unit.requiresTech) || {}) : '',
        str(unit.desc)].filter(Boolean).join('\n') });
  });
  dataBuildings().forEach(function (building) {
    entries.push({ category: 'buildings', icon: '🏛️', name: entryName(building),
      subtitle: '成本 ' + fmt(costOf(building)) + ' ⚙️',
      body: [building.yields ? '產出：' + Object.keys(building.yields).map(function (k) {
          return (YIELD_META[k] ? YIELD_META[k].label : k) + ' +' + building.yields[k];
        }).join('、') : '', str(building.desc)].filter(Boolean).join('\n') });
  });
  dataDistricts().forEach(function (district) {
    entries.push({ category: 'districts', icon: district.icon || '🏘️',
      name: entryName(district), subtitle: '區域・成本 ' + fmt(costOf(district)) + ' ⚙️',
      body: str(district.desc, '專門化城市區域，提供相鄰加成與偉人點數。') });
  });
  dataWonders().forEach(function (wonder) {
    entries.push({ category: 'wonders', icon: '⭐', name: entryName(wonder),
      subtitle: (eraById(wonder.era) ? entryName(eraById(wonder.era)) : wonder.era) +
        '・成本 ' + fmt(costOf(wonder)) + ' ⚙️',
      body: str(wonder.effect || wonder.desc) });
  });
  dataCivs().forEach(function (def) {
    entries.push({ category: 'civs', icon: def.icon || '🏳️', name: entryName(def),
      subtitle: '領袖：' + str(def.leader),
      body: [def.ability ? '文明能力：' + def.ability : '',
        def.leaderAbility ? '領袖能力：' + def.leaderAbility : '',
        def.agenda ? 'AI 議程：' + def.agenda : '',
        def.capital ? '首都：' + def.capital : ''].filter(Boolean).join('\n') });
  });
  dataGovernments().forEach(function (gov) {
    entries.push({ category: 'governments', icon: '🏛️', name: entryName(gov),
      subtitle: SLOT_TYPES.map(function (slot) {
        return slot.icon + int(gov.slots && gov.slots[slot.id]);
      }).join(' '),
      body: str(gov.bonus || gov.desc) });
  });
  dataPolicies().forEach(function (policy) {
    entries.push({ category: 'policies', icon: '🃏', name: entryName(policy),
      subtitle: ({ military: '軍事政策', economic: '經濟政策',
        diplomatic: '外交政策', wildcard: '萬能政策' }[policy.type] || policy.type),
      body: str(policy.effect || policy.desc) });
  });
  Object.keys(FALLBACK_BELIEFS).forEach(function (kind) {
    dataBeliefs(kind).forEach(function (belief) {
      entries.push({ category: 'beliefs', icon: '🕊️', name: entryName(belief),
        subtitle: ({ pantheon: '萬神殿信條', follower: '信徒信條',
          founder: '創立者信條', enhancer: '強化信條',
          worship: '崇拜建築' }[kind] || kind),
        body: str(belief.effect || belief.desc) });
    });
  });
  dataGreatPeople().forEach(function (gp) {
    entries.push({ category: 'great', icon: '🌟', name: entryName(gp),
      subtitle: str(gp.typeLabel || gp.type),
      body: str(gp.effect || gp.desc) });
  });
  Object.keys(TERRAIN_META).forEach(function (terrain) {
    var meta = TERRAIN_META[terrain];
    var y = tileBaseYields({ terrain: terrain });
    entries.push({ category: 'terrain', icon: meta.icon, name: meta.label,
      subtitle: '地形',
      body: '基礎產出：' + (YIELD_ORDER.filter(function (k) { return y[k] > 0; })
        .map(function (k) { return YIELD_META[k].label + ' ' + y[k]; }).join('、') || '無') });
  });
  Object.keys(RESOURCE_META).forEach(function (resource) {
    var meta = RESOURCE_META[resource];
    entries.push({ category: 'terrain', icon: meta.icon, name: meta.label,
      subtitle: ({ bonus: '加成資源', strategic: '戰略資源',
        luxury: '奢侈資源' }[meta.kind] || '資源'),
      body: meta.kind === 'luxury' ? '改良後提供宜居度，可與其他文明交易。' :
        meta.kind === 'strategic' ? '建造先進單位所需的戰略物資。' :
        '改良後提高格子產出。' });
  });
  return entries;
}
function renderPediaPanel(st, body) {
  var searchBar = el('div', 'kciv-searchbar');
  var search = textInput(st.pediaSearch, '搜尋文明百科（科技、單位、奇觀、領袖…）');
  on(search, 'input', debounce(function () {
    st.pediaSearch = search.value;
    renderPanel(st);
    var input = body.querySelector('.kciv-input');
    if (input) input.focus();
  }, 250));
  add(searchBar, search);
  add(body, searchBar);
  var filterRow = rowEl();
  PEDIA_CATEGORIES.forEach(function (category) {
    add(filterRow, btn(category.label,
      'kciv-small' + (st.pediaCategory === category.id ? ' kciv-on' : ''),
      function () { st.pediaCategory = category.id; renderPanel(st); }));
  });
  add(body, filterRow);
  var entries = pediaEntries().filter(function (entry) {
    if (st.pediaCategory !== 'all' && entry.category !== st.pediaCategory) return false;
    if (!st.pediaSearch) return true;
    return includesCI(entry.name, st.pediaSearch) ||
      includesCI(entry.subtitle, st.pediaSearch) ||
      includesCI(entry.body, st.pediaSearch);
  });
  add(body, note('共 ' + entries.length + ' 條目' +
    (entries.length > 80 ? '（僅顯示前 80 條，請搜尋縮小範圍）' : '')));
  if (!entries.length) add(body, emptyBox('找不到符合的條目。'));
  var grid = gridEl('kciv-grid-2');
  entries.slice(0, 80).forEach(function (entry) {
    var card = cardEl();
    add(card, el('h4', null, entry.icon + ' ' + entry.name));
    add(card, el('div', 'kciv-node-meta', entry.subtitle));
    entry.body.split('\n').filter(Boolean).forEach(function (line) {
      add(card, el('p', 'kciv-note', line));
    });
    add(grid, card);
  });
  add(body, grid);
}
registerPanel('pedia', '📖 文明百科', renderPediaPanel);

/* ====================== settings & help ====================== */

function renderSettingsPanel(st, body) {
  add(body, sectionTitle('🗺️ 地圖顯示'));
  add(body, toggleEl(st.settings.showYields, '顯示格子產出圖示（Y）', function (v) {
    st.settings.showYields = v; saveSettings(st); st.dirty = true;
  }));
  add(body, toggleEl(st.settings.showGrid, '顯示六角格線（X）', function (v) {
    st.settings.showGrid = v; saveSettings(st); st.dirty = true;
  }));
  add(body, toggleEl(st.settings.showMinimap, '顯示小地圖', function (v) {
    st.settings.showMinimap = v; saveSettings(st); drawMinimapGuarded(st);
  }));
  add(body, toggleEl(st.settings.animations, '動畫效果（選取脈衝等）', function (v) {
    st.settings.animations = v; saveSettings(st); st.dirty = true;
  }));
  add(body, sectionTitle('💾 存檔'));
  add(body, toggleEl(st.settings.autosave, '每回合自動存檔', function (v) {
    st.settings.autosave = v; saveSettings(st);
  }));
  add(body, toggleEl(st.settings.confirmEndTurn, '結束回合前確認', function (v) {
    st.settings.confirmEndTurn = v; saveSettings(st);
  }));
  add(body, sectionTitle('🤖 觀察者 / 自動遊玩'));
  add(body, toggleEl(st.settings.observer, '觀察者模式（AI 代打我的文明）', function (v) {
    setObserver(st, v);
    renderPanel(st);
  }));
  var speedRow = rowEl();
  add(speedRow, el('span', null, '觀察者回合間隔'));
  add(speedRow, rangeEl(st.settings.observerSpeed, 300, 4000, 100, function (v) {
    st.settings.observerSpeed = v;
    saveSettings(st);
    if (st.settings.observer) setObserver(st, true);
  }));
  add(speedRow, el('span', null, fmt(st.settings.observerSpeed) + ' ms'));
  add(body, speedRow);
  add(body, note('觀察者模式適合展示與測試：AI 將自動處理研究、生產與單位移動。'));
  add(body, sectionTitle('🎮 遊戲'));
  var row = rowEl();
  add(row, btn('💾 存檔 / 載入', '', function () { openSaveLoadPanel(st, 'save'); }));
  add(row, btn('📤 匯出 / 匯入', '', function () { openExportImport(st); }));
  add(row, btn('🛠️ 情境編輯器', '', function () { closePanel(st); openEditor(st); }));
  add(row, btn('🏠 回到主選單', '', function () {
    closePanel(st);
    setObserver(st, false);
    renderSetup(st);
  }));
  add(body, row);
}
registerPanel('settings', '⚙️ 設定', renderSettingsPanel);
function renderHelpPanel(st, body) {
  add(body, sectionTitle('🎮 基本操作'));
  var basics = [
    '點擊單位/城市/格子選取；右鍵命令已選單位移動或攻擊。',
    '拖曳平移地圖，滾輪縮放；點擊小地圖快速跳轉。',
    '右下角「結束回合」按鈕會先提示待辦事項（研究、生產等）。',
    '上方按鈕開啟科技、市政、外交、宗教、偉人等全屏面板。',
    '左側面板顯示選取單位/城市詳情、城市與單位清單、事件紀錄。'
  ];
  basics.forEach(function (line) { add(body, el('p', null, '• ' + line)); });
  add(body, sectionTitle('⌨️ 鍵盤快捷鍵'));
  add(body, tableEl(['按鍵', '功能'], SHORTCUTS.map(function (shortcut) {
    var keyCell = el('span', 'kciv-kbd', shortcut[0]);
    return [keyCell, shortcut[1]];
  })));
  add(body, sectionTitle('🏆 勝利方式'));
  Object.keys(VICTORY_META).forEach(function (kind) {
    var meta = VICTORY_META[kind];
    add(body, kvRow(meta.icon + ' ' + meta.label, meta.desc));
  });
  add(body, note('WhiskyBoss 文明為 WhiskyBoss Everything（#1002）的 4X 模組。' +
    '所有數值與歷史人物僅供娛樂模擬（示意）。'));
}
registerPanel('help', '？說明', renderHelpPanel);

/* ====================== event dialogs ====================== */

var LEADER_QUOTES = {
  meet: '陌生人，你的使者帶來了和平的訊息，還是戰爭的號角？',
  war: '你的傲慢終將付出代價。軍隊，出發！',
  peace: '戰爭讓雙方都流血。讓我們放下武器，談談條件吧。',
  friendly: '朋友，你的文明令人敬佩。願我們的友誼長存。',
  denounce: '你的行徑令世人唾棄！我正式譴責你的文明。'
};
function firstMeetDialog(st, other) {
  var def = playerCiv(other);
  openDialog(st, {
    title: '🤝 初次會面',
    build: function (body, close) {
      var hero = el('div', 'kciv-leader-hero');
      add(hero, el('div', 'kciv-leader-icon', playerIcon(other)));
      add(hero, el('h3', null, leaderName(other)));
      add(hero, el('div', 'kciv-note', playerName(other) + '的領袖'));
      add(body, hero);
      add(body, el('div', 'kciv-quote', '「' + LEADER_QUOTES.meet + '」'));
      if (def && def.agenda) add(body, kvRow('已知議程', def.agenda));
      if (def && def.ability) add(body, kvRow('文明能力', def.ability));
      var row = rowEl();
      row.style.justifyContent = 'flex-end';
      add(row, btn('🏛️ 派遣代表團（25 金幣）', '', function () {
        close();
        diplomacyAction(st, other, 'delegation', '派遣代表團');
      }));
      add(row, btn('👋 問候', 'kciv-primary', close));
      add(body, row);
    }
  });
  markTutorial(st, 'meet');
}
function warDeclaredDialog(st, attacker, defender) {
  openDialog(st, {
    title: '🔥 戰爭爆發',
    build: function (body, close) {
      var hero = el('div', 'kciv-leader-hero');
      add(hero, el('div', 'kciv-leader-icon', playerIcon(attacker)));
      add(hero, el('h3', null, leaderName(attacker) + ' 向你宣戰！'));
      add(body, hero);
      add(body, el('div', 'kciv-quote', '「' + LEADER_QUOTES.war + '」'));
      add(body, note(playerName(attacker) + ' 已與' + playerName(defender) +
        '進入戰爭狀態。邊境城市提高警戒，生產軍事單位！'));
      add(body, btn('⚔️ 迎戰', 'kciv-danger', close));
    }
  });
}
function peaceOfferDialog(st, other, terms) {
  openDialog(st, {
    title: '🕊️ 和平提議',
    modal: true,
    build: function (body, close) {
      var hero = el('div', 'kciv-leader-hero');
      add(hero, el('div', 'kciv-leader-icon', playerIcon(other)));
      add(hero, el('h3', null, leaderName(other) + ' 提議和平'));
      add(body, hero);
      add(body, el('div', 'kciv-quote', '「' + LEADER_QUOTES.peace + '」'));
      if (terms && terms.gold) {
        add(body, kvRow('對方賠償', fmt(terms.gold) + ' 金幣'));
      }
      if (terms && terms.cities && terms.cities.length) {
        add(body, kvRow('割讓城市', terms.cities.join('、')));
      }
      var row = rowEl();
      row.style.justifyContent = 'flex-end';
      add(row, btn('❌ 拒絕，繼續戰爭', 'kciv-danger', function () {
        callApi('respondPeace', null, st.game, other.id, false);
        close();
        refreshAll(st);
      }));
      add(row, btn('🕊️ 接受和平', 'kciv-primary', function () {
        var result = callApi('respondPeace', null, st.game, other.id, true);
        if (result == null && !hasApi('respondPeace')) {
          setRelationWar(st, human(st), other, false);
          if (terms && terms.gold) {
            human(st).gold = num(human(st).gold) + num(terms.gold);
          }
        }
        pushNotification(st, '和平降臨', '與' + playerName(other) + '的戰爭結束了。', 'peace');
        close();
        refreshAll(st);
      }));
      add(body, row);
    }
  });
}
function eraAdvancementDialog(st, newEraIndex, ageType) {
  var eras = dataEras();
  var era = eras[clamp(newEraIndex, 0, eras.length - 1)];
  var ageMeta = {
    golden: { icon: '🌟', label: '黃金時代', desc: '忠誠度加成與強大的時代獎勵。' },
    heroic: { icon: '🦸', label: '英雄時代', desc: '從黑暗時代崛起：可選擇三項時代獎勵！' },
    dark: { icon: '🌑', label: '黑暗時代', desc: '忠誠度壓力上升，但黑暗時代政策強大。' },
    normal: { icon: '⚖️', label: '普通時代', desc: '選擇一項時代獎勵。' }
  }[ageType] || { icon: '📜', label: '新時代', desc: '' };
  var dedications = [
    { id: 'monumentality', icon: '🏛️', name: '紀念性', desc: '建造者/拓荒者可用信仰購買，移動力 +2。' },
    { id: 'exodus', icon: '🕊️', name: '出埃及', desc: '宗教單位移動力 +2，傳播壓力 +25%。' },
    { id: 'free_inquiry', icon: '🔬', name: '自由探究', desc: '尤里卡提供額外科技，商業中心科技加成。' },
    { id: 'pen_brush', icon: '🎭', name: '筆與聲音', desc: '靈感提供額外文化，劇院廣場文化加成。' },
    { id: 'heartbeat', icon: '🏭', name: '心跳', desc: '工業區產出與偉人點數加成。' },
    { id: 'reform_coinage', icon: '🪙', name: '貨幣改革', desc: '貿易路線金幣與外交支持加成。' },
    { id: 'twilight_valor', icon: '⚔️', name: '暮光英勇', desc: '軍事單位戰鬥力 +5（黑暗時代政策）。' },
    { id: 'robber_barons', icon: '💰', name: '強盜貴族', desc: '金幣產出大幅提升，宜居度下降（黑暗時代政策）。' }
  ];
  var picksAllowed = ageType === 'heroic' ? 3 : 1;
  var picked = [];
  openDialog(st, {
    title: ageMeta.icon + ' 進入' + (era ? entryName(era) : '新時代'),
    wide: true,
    modal: true,
    build: function (body, close) {
      function rerender() {
        clear(body);
        var hero = el('div', 'kciv-leader-hero');
        add(hero, el('div', 'kciv-leader-icon', era ? (era.icon || '📜') : '📜'));
        add(hero, el('h3', null, ageMeta.icon + ' ' + ageMeta.label));
        add(hero, el('div', 'kciv-note', ageMeta.desc));
        add(body, hero);
        add(body, sectionTitle('選擇時代獎勵（' + picked.length + ' / ' +
          picksAllowed + '）'));
        var grid = gridEl('kciv-grid-2');
        dedications.forEach(function (dedication) {
          var isPicked = picked.indexOf(dedication.id) >= 0;
          var card = btn('', 'kciv-policy-card' + (isPicked ? ' kciv-on' : ''),
            function () {
              if (isPicked) {
                picked = picked.filter(function (p) { return p !== dedication.id; });
              } else if (picked.length < picksAllowed) {
                picked.push(dedication.id);
              } else if (picksAllowed === 1) {
                picked = [dedication.id];
              } else {
                toast(st, '最多選擇 ' + picksAllowed + ' 項');
                return;
              }
              rerender();
            });
          add(card, el('b', null, dedication.icon + ' ' + dedication.name));
          add(card, el('div', 'kciv-node-meta', dedication.desc));
          add(grid, card);
        });
        add(body, grid);
        var row = rowEl();
        row.style.justifyContent = 'flex-end';
        add(row, btn('確認', 'kciv-primary', function () {
          if (picked.length < picksAllowed) {
            toast(st, '請選擇 ' + picksAllowed + ' 項時代獎勵');
            return;
          }
          var player = human(st);
          var result = callApi('chooseDedication', null, st.game,
            player && player.id, picked);
          if (result == null && !hasApi('chooseDedication') && player) {
            player.dedications = picked.slice();
            player.age = ageType;
          }
          close();
          refreshAll(st);
        }));
        add(body, row);
      }
      rerender();
    }
  });
}
function wonderBuiltAnnouncement(st, city, item) {
  var wonder = wonderById(item.id);
  var owner = playerById(st.game, city.ownerId);
  var isHuman = human(st) && String(city.ownerId) === String(human(st).id);
  openDialog(st, {
    title: '⭐ 奇觀建成',
    build: function (body, close) {
      var hero = el('div', 'kciv-leader-hero');
      add(hero, el('div', 'kciv-leader-icon', '⭐'));
      add(hero, el('h3', null, wonder ? entryName(wonder) : item.name));
      add(hero, el('div', 'kciv-note',
        (owner ? playerName(owner) : '') + '・' + city.name));
      add(body, hero);
      if (wonder) {
        add(body, el('div', 'kciv-quote', str(wonder.effect || wonder.desc)));
      }
      add(body, el('p', null, isHuman ?
        '你的工匠完成了這項偉大的工程，舉世矚目！' :
        '遠方的旅行者帶來消息：' + (owner ? playerName(owner) : '某文明') +
        '建成了這座奇觀。'));
      add(body, btn('太棒了', 'kciv-primary', close));
    }
  });
}
function endGame(st, winnerId, reason) {
  if (!st.game) return;
  var player = human(st);
  var winner = winnerId ? playerById(st.game, winnerId) : null;
  var isVictory = winner && player && String(winner.id) === String(player.id);
  st.game.winner = winnerId ? { playerId: winnerId, reason: reason } :
    { playerId: null, reason: reason || 'defeat' };
  setObserver(st, false);
  var victoryKind = reason && VICTORY_META[reason] ? VICTORY_META[reason] : null;
  openDialog(st, {
    title: isVictory ? '🏆 勝利！' : '💀 敗北',
    wide: true,
    modal: true,
    build: function (body, close) {
      var hero = el('div', 'kciv-victory-hero');
      add(hero, el('div', 'kciv-victory-icon',
        isVictory ? (victoryKind ? victoryKind.icon : '🏆') : '💀'));
      add(hero, el('h3', null, isVictory ?
        (victoryKind ? victoryKind.label : '勝利') + '！' :
        (winner ? playerName(winner) + ' 獲勝' : '你的文明隕落了')));
      add(hero, el('div', 'kciv-note',
        '回合 ' + int(st.game.turn, 1) + '・' + yearText(st.game) +
        '・' + eraName(st.game)));
      add(body, hero);
      add(body, sectionTitle('最終排名'));
      var rows = demographicsOf(st);
      add(body, tableEl(['#', '文明', '分數', '城市', '人口', '科技', '軍事'],
        rows.map(function (row, index) {
          var p = playerById(st.game, row.playerId || row.id);
          return [String(index + 1),
            p ? playerIcon(p) + ' ' + playerName(p) : '?',
            fmt(row.score), fmt(row.cities), fmt(row.population),
            fmt(row.techs), fmt(row.military)];
        })));
      add(body, sectionTitle('帝國回顧'));
      var history = historyOf(st);
      if (history.length > 1) {
        var canvas = el('canvas', 'kciv-chart');
        canvas.width = 1000; canvas.height = 280;
        add(body, canvas);
        requestAnimationFrame(function () {
          drawMultiChart(canvas, history, [
            { key: 'science', color: '#5aa9e6' },
            { key: 'culture', color: '#c678dd' },
            { key: 'score', color: '#57c98a' }
          ]);
        });
      }
      var logEntries = (st.game.log || []).filter(function (entry) {
        return ['wonder', 'era', 'war', 'victory', 'religion', 'great']
          .indexOf(entry.type) >= 0;
      }).slice(-12);
      if (logEntries.length) {
        add(body, sectionTitle('歷史大事記'));
        logEntries.forEach(function (entry) {
          var row = el('div', 'kciv-log-entry');
          add(row, el('span', 'kciv-log-turn', '回合 ' + int(entry.turn, 1)));
          add(row, el('span', 'kciv-log-icon', LOG_ICONS[entry.type] || 'ℹ️'));
          add(row, el('span', null, entry.text));
          add(body, row);
        });
      }
      var row = rowEl();
      row.style.justifyContent = 'center';
      add(row, btn('🔁 再來一局', 'kciv-primary kciv-big', function () {
        close();
        renderSetup(st);
      }));
      add(row, btn('👀 繼續觀看地圖', 'kciv-big', function () {
        close();
        refreshAll(st);
      }));
      add(body, row);
    }
  });
  notify('WhiskyBoss 文明', isVictory ? '🏆 勝利！' : '遊戲結束');
}
function checkGameEnd(st) {
  if (!st.game || !st.game.winner) return false;
  var winnerId = st.game.winner.playerId || st.game.winner.id || st.game.winner;
  if (typeof winnerId === 'object') winnerId = winnerId.playerId;
  if (!st._endGameShown) {
    st._endGameShown = true;
    endGame(st, winnerId, st.game.winner.reason || st.game.winner.type);
  }
  return true;
}

/* ====================== end turn ====================== */

function requestEndTurn(st) {
  if (!st.game) return;
  if (st.game.winner) { checkGameEnd(st); return; }
  var hard = hardPrompts(st);
  if (hard.length && !st.settings.observer) {
    toast(st, '⚠️ ' + hard[0].label);
    hard[0].action();
    renderEndTurn(st);
    return;
  }
  if (st.settings.confirmEndTurn && !st.settings.observer) {
    confirmDialog(st, '結束回合', '確定要結束回合 ' + int(st.game.turn, 1) + ' 嗎？',
      function () { doEndTurn(st); });
    return;
  }
  doEndTurn(st);
}
function doEndTurn(st) {
  if (!st.game) return;
  var beforeEra = int(st.game.eraIndex);
  var beforeTurn = int(st.game.turn, 1);
  var result = callApi('endTurn', null, st.game);
  if (result == null && !hasApi('endTurn')) {
    result = callApi('simulateTurn', null, st.game);
  }
  if (result == null && !hasApi('endTurn') && !hasApi('simulateTurn')) {
    fallbackEndTurn(st);
  }
  st._tileIndex = null;
  snapshotHistory(st);
  afterTurnChecks(st, beforeEra, beforeTurn);
  if (st.settings.autosave) saveSlot(st, 'autosave', true);
  var player = human(st);
  if (player) {
    var idle = unitsOfPlayer(st.game, player.id).filter(function (u) {
      return num(u.moves) > 0 && !u.fortified && !u.sleeping;
    });
    if (idle.length && !st.settings.observer) {
      selectUnit(st, idle[0].id, false);
    }
  }
  refreshAll(st);
  checkGameEnd(st);
}
function afterTurnChecks(st, beforeEra, beforeTurn) {
  var game = st.game;
  var player = human(st);
  if (int(game.eraIndex) > beforeEra) {
    var age = (player && player.age) || 'normal';
    eraAdvancementDialog(st, int(game.eraIndex), age);
    pushNotification(st, '新時代', '世界進入了' + eraName(game) + '。', 'era');
  }
  if (player) {
    majorPlayers(game).forEach(function (other) {
      if (String(other.id) === String(player.id)) return;
      var rel = relationBetween(game, player.id, other.id);
      if (relationField(rel, 'met', false) && !st.metLeaders[other.id]) {
        st.metLeaders[other.id] = true;
        if (int(game.turn, 1) > 1) firstMeetDialog(st, other);
      }
    });
    if (player.pendingPantheon) openPantheonDialog(st);
    if (player.pendingReligion && !player.religion) openReligionDialog(st);
  }
  void beforeTurn;
}
function fallbackEndTurn(st) {
  var game = st.game;
  var player = human(st);
  playersOf(game).forEach(function (p) {
    var y = empireYields(game, p.id);
    p.gold = num(p.gold) + y.gold;
    p.faith = num(p.faith) + y.faith;
    p.influence = num(p.influence) + 1;
    var research = researchOf(p);
    if (research.id) {
      var tech = techById(research.id);
      var progress = research.progress + y.science;
      if (tech && progress >= costOf(tech)) {
        if (!isArr(p.techs)) p.techs = [];
        p.techs.push(tech.id);
        p.research = null;
        if (player && String(p.id) === String(player.id)) {
          pushNotification(st, '科技完成', '已研究「' + entryName(tech) + '」。', 'tech');
        }
      } else if (tech) {
        p.research = { id: tech.id, progress: progress };
      }
    }
    var civicRes = civicResearchOf(p);
    if (civicRes.id) {
      var civic = civicById(civicRes.id);
      var civicProgress = civicRes.progress + y.culture;
      if (civic && civicProgress >= costOf(civic)) {
        if (!isArr(p.civics)) p.civics = [];
        p.civics.push(civic.id);
        p.civicResearch = null;
        p.pendingGovernment = true;
        if (player && String(p.id) === String(player.id)) {
          pushNotification(st, '市政完成', '已完成「' + entryName(civic) +
            '」，可免費更換政策。', 'civic');
        }
      } else if (civic) {
        p.civicResearch = { id: civic.id, progress: civicProgress };
      }
    }
    if (p.faith >= 25 && !p.pantheon && !isCityState(p)) p.pendingPantheon = true;
    citiesOfPlayer(game, p.id).forEach(function (city) {
      var cityY = cityYieldsOf(game, city);
      var growth = growthInfo(game, city);
      city.foodStored = Math.max(0, num(city.foodStored) + growth.effective);
      if (city.foodStored >= growth.foodNeeded) {
        city.pop = int(city.pop, 1) + 1;
        city.foodStored = 0;
        if (player && String(p.id) === String(player.id)) {
          pushNotification(st, '城市成長', city.name + ' 人口增至 ' +
            city.pop + '。', 'city');
        }
      }
      var queue = productionQueueOf(city);
      if (queue.length) {
        var item = queue[0];
        item.progress = num(item.progress) + cityY.production;
        if (item.progress >= productionItemCost(item)) {
          city.productionQueue.shift();
          completeProductionLocal(st, city, item);
        }
      }
      if (num(city.hp, 100) < num(city.maxHp, 100)) {
        city.hp = Math.min(num(city.maxHp, 100), num(city.hp, 100) + 20);
      }
    });
    unitsOfPlayer(game, p.id).forEach(function (unit) {
      var def = unitDefById(unit.type);
      unit.moves = num(unit.maxMoves != null ? unit.maxMoves :
        (def && def.moves), 2);
      unit.skipped = false;
      if (unit.healing || unit.fortified) {
        unit.hp = Math.min(100, num(unit.hp, 100) + 15);
        if (unit.hp >= 100) unit.healing = false;
      }
      if (unit.destination) {
        var dest = unit.destination;
        if (hexDistance(int(unit.q), int(unit.r), dest.q, dest.r) <= unit.moves) {
          unit.q = dest.q; unit.r = dest.r;
          unit.destination = null;
          unit.moves = 0;
        } else {
          var step = hexNeighbors(int(unit.q), int(unit.r)).sort(function (a, b) {
            return hexDistance(a.q, a.r, dest.q, dest.r) -
              hexDistance(b.q, b.r, dest.q, dest.r);
          })[0];
          unit.q = step.q; unit.r = step.r;
          unit.moves = Math.max(0, unit.moves - 1);
        }
      }
    });
    if (!p.isHuman && !isCityState(p)) fallbackAiTurn(st, p);
  });
  game.turn = int(game.turn, 1) + 1;
  game.year = num(game.year, -4000) + (game.turn < 100 ? 40 :
    game.turn < 200 ? 20 : game.turn < 300 ? 10 : 5);
  var techCount = player && isArr(player.techs) ? player.techs.length : 0;
  game.eraIndex = clamp(Math.floor(techCount / 8), 0, dataEras().length - 1);
  addLog(st, 'info', '回合 ' + game.turn + ' 開始（' + yearText(game) + '）。');
}
function fallbackAiTurn(st, ai) {
  var cities = citiesOfPlayer(st.game, ai.id);
  cities.forEach(function (city) {
    if (!productionQueueOf(city).length) {
      var options = availableProductionLocal(st.game, city)
        .filter(function (item) { return item.type !== 'wonder'; });
      if (options.length) {
        var pickItem = options[Math.floor(Math.random() *
          Math.min(options.length, 12))];
        if (!isArr(city.productionQueue)) city.productionQueue = [];
        city.productionQueue.push({ id: pickItem.id, type: pickItem.type,
          name: pickItem.name, cost: pickItem.cost, progress: 0 });
      }
    }
  });
  if (!researchOf(ai).id) {
    var techs = dataTechs().filter(function (tech) {
      return !hasTech(ai, tech.id) &&
        prereqsOf(tech).every(function (pre) { return hasTech(ai, pre); });
    });
    if (techs.length) ai.research = { id: techs[0].id, progress: 0 };
  }
  if (!civicResearchOf(ai).id) {
    var civics = dataCivics().filter(function (civic) {
      return !hasCivic(ai, civic.id) &&
        prereqsOf(civic).every(function (pre) { return hasCivic(ai, pre); });
    });
    if (civics.length) ai.civicResearch = { id: civics[0].id, progress: 0 };
  }
  unitsOfPlayer(st.game, ai.id).forEach(function (unit) {
    if (unit.type === 'settler' && cities.length < 6) {
      var tile = tileAtFast(st, int(unit.q), int(unit.r));
      var tooClose = citiesOf(st.game).some(function (c) {
        return hexDistance(int(c.q), int(c.r), int(unit.q), int(unit.r)) < 4;
      });
      if (tile && !tooClose && tile.terrain !== 'ocean') {
        foundCityAction(st, unit, int(unit.q), int(unit.r));
        return;
      }
    }
    var neighbors = hexNeighbors(int(unit.q), int(unit.r))
      .map(function (h) { return tileAtFast(st, h.q, h.r); })
      .filter(function (t) {
        return t && t.terrain !== 'mountain' && t.terrain !== 'ocean';
      });
    if (neighbors.length && Math.random() < 0.6) {
      var dest = neighbors[Math.floor(Math.random() * neighbors.length)];
      unit.q = tileQ(dest); unit.r = tileR(dest);
    }
  });
}
function setObserver(st, enabled) {
  st.settings.observer = !!enabled;
  saveSettings(st);
  if (st.observerTimer) {
    clearInterval(st.observerTimer);
    st.observerTimer = null;
  }
  if (enabled && st.game && !st.game.winner) {
    st.observerTimer = setInterval(function () {
      if (st.destroyed || !st.game || st.game.winner) {
        setObserver(st, false);
        return;
      }
      autoPlayHumanTurn(st);
      doEndTurn(st);
    }, clamp(int(st.settings.observerSpeed, 1200), 250, 10000));
    toast(st, '🤖 觀察者模式已啟動');
  } else if (!enabled) {
    toast(st, '觀察者模式已停止');
  }
  renderEndTurn(st);
}
function autoPlayHumanTurn(st) {
  var player = human(st);
  if (!player) return;
  if (!researchOf(player).id) {
    var techs = availableTechsOf(st);
    if (techs.length) setResearchAction(st, techs[0].id);
  }
  if (!civicResearchOf(player).id) {
    var civics = availableCivicsOf(st);
    if (civics.length) setCivicAction(st, civics[0].id);
  }
  citiesOfPlayer(st.game, player.id).forEach(function (city) {
    if (!productionQueueOf(city).length) {
      var items = availableProductionOf(st.game, city)
        .filter(function (item) {
          return item.type !== 'district' && item.type !== 'wonder';
        });
      if (items.length) queueProductionAction(st, city, items[0]);
    }
  });
  unitsOfPlayer(st.game, player.id).forEach(function (unit) {
    if (unit.type === 'settler') {
      var tooClose = citiesOf(st.game).some(function (c) {
        return hexDistance(int(c.q), int(c.r), int(unit.q), int(unit.r)) < 4;
      });
      if (!tooClose) foundCityAction(st, unit, int(unit.q), int(unit.r));
    }
  });
}

/* ====================== save / load / export / import ====================== */

var SAVE_SLOTS = ['autosave', 'slot-1', 'slot-2', 'slot-3', 'slot-4', 'slot-5'];
function savePath(slot) { return '/home/user/Documents/civ-save-' + slot + '.json'; }
function serializeGame(st) {
  var fromApi = callApi('serialize', null, st.game);
  if (typeof fromApi === 'string') return fromApi;
  if (isObj(fromApi)) return JSON.stringify(fromApi);
  return JSON.stringify({
    format: 'kavalan-civ-save', version: 1, savedAt: nowStamp(),
    game: st.game, history: st.history, setup: st.setup
  });
}
function deserializeGame(text) {
  var fromApi = callApi('deserialize', null, text);
  if (fromApi && (fromApi.map || fromApi.players)) return fromApi;
  var parsed = safeJsonParse(text);
  if (!parsed.ok) return null;
  var value = parsed.value;
  if (value && value.game) return value.game;
  if (value && (value.map || value.players)) return value;
  return null;
}
function saveSlot(st, slot, silent) {
  if (!st.game) { if (!silent) toast(st, '尚無進行中的遊戲'); return false; }
  var text = serializeGame(st);
  var meta = {
    slot: slot, turn: int(st.game.turn, 1), year: yearText(st.game),
    era: eraName(st.game),
    civ: human(st) ? playerName(human(st)) : '未知',
    leader: human(st) ? leaderName(human(st)) : '',
    score: human(st) ? int(scoreOf(st.game, human(st))) : 0,
    savedAt: nowStamp()
  };
  var savedToFs = false;
  if (hasApi('saveToFs')) {
    var result = callApi('saveToFs', null, st.game, savePath(slot));
    savedToFs = result !== false && result != null;
  }
  if (!savedToFs) savedToFs = fsWrite(savePath(slot), text);
  storageSet('civ-save-' + slot, text);
  storageSet('civ-save-meta-' + slot, meta);
  storageSet('civ-last-save-meta', meta);
  if (!silent) {
    toast(st, '💾 已存檔至 ' + slotLabel(slot) +
      (savedToFs ? '（Documents）' : '（本機儲存）'));
    pushNotification(st, '存檔完成', slotLabel(slot) + '・回合 ' + meta.turn, 'info');
  }
  return true;
}
function slotLabel(slot) {
  return slot === 'autosave' ? '自動存檔' : '存檔 ' + slot.replace('slot-', '');
}
function loadSlot(st, slot) {
  var text = null;
  if (hasApi('loadFromFs')) {
    var fromApi = callApi('loadFromFs', null, savePath(slot));
    if (fromApi && (fromApi.map || fromApi.players)) {
      enterGame(st, fromApi);
      toast(st, '📂 已載入 ' + slotLabel(slot));
      return true;
    }
    if (typeof fromApi === 'string') text = fromApi;
  }
  if (!text) text = fsRead(savePath(slot));
  if (!text) text = storageGet('civ-save-' + slot);
  if (!text) { toast(st, '該存檔槽是空的'); return false; }
  var game = deserializeGame(typeof text === 'string' ? text : JSON.stringify(text));
  if (!game) { toast(st, '存檔損毀或格式不符'); return false; }
  enterGame(st, game);
  pushNotification(st, '載入存檔', slotLabel(slot) + '・回合 ' +
    int(game.turn, 1), 'info');
  return true;
}
function deleteSlot(st, slot) {
  fsRemove(savePath(slot));
  storageRemove('civ-save-' + slot);
  storageRemove('civ-save-meta-' + slot);
  toast(st, '已刪除 ' + slotLabel(slot));
}
function slotMeta(slot) {
  var meta = storageGet('civ-save-meta-' + slot);
  if (meta) return meta;
  if (fsExists(savePath(slot)) || storageGet('civ-save-' + slot)) {
    return { slot: slot, turn: '?', savedAt: '（舊存檔）' };
  }
  return null;
}
function openSaveLoadPanel(st, mode) {
  openDialog(st, {
    title: mode === 'save' ? '💾 存檔' : '📂 載入存檔',
    wide: true,
    build: function (body, close) {
      function rerender() {
        clear(body);
        add(body, note('存檔保存在 Documents/civ-save-*.json（KOS.fs），' +
          '並同步一份到本機儲存作為備份。'));
        SAVE_SLOTS.forEach(function (slot) {
          var meta = slotMeta(slot);
          var row = el('div', 'kciv-save-slot' + (meta ? ' kciv-filled' : ''));
          add(row, el('span', 'kciv-civ-icon', slot === 'autosave' ? '🔄' : '💾'));
          var main = colEl();
          main.style.flex = '1';
          add(main, el('b', null, slotLabel(slot)));
          add(main, el('span', 'kciv-note', meta ?
            (meta.civ || '') + '・回合 ' + meta.turn + '・' +
            (meta.era || '') + '・分數 ' + fmt(meta.score) + '・' +
            (meta.savedAt || '') : '（空）'));
          add(row, main);
          if (mode === 'save') {
            var saveBtn = btn('💾 存檔', 'kciv-primary', function () {
              if (meta && slot !== 'autosave') {
                confirmDialog(st, '覆寫存檔',
                  slotLabel(slot) + ' 已有存檔（回合 ' + meta.turn + '），確定覆寫？',
                  function () { saveSlot(st, slot); rerender(); });
              } else {
                saveSlot(st, slot);
                rerender();
              }
            });
            saveBtn.disabled = !st.game;
            add(row, saveBtn);
          } else {
            var loadBtn = btn('📂 載入', 'kciv-primary', function () {
              close();
              loadSlot(st, slot);
            });
            loadBtn.disabled = !meta;
            add(row, loadBtn);
          }
          if (meta) {
            add(row, btn('🗑️', 'kciv-danger', function () {
              confirmDialog(st, '刪除存檔', '確定刪除 ' + slotLabel(slot) + '？',
                function () { deleteSlot(st, slot); rerender(); });
            }));
          }
          add(body, row);
        });
        var row = rowEl();
        add(row, btn('📤 匯出 / 匯入 JSON', '', function () {
          close();
          openExportImport(st);
        }));
        add(row, spacer());
        add(row, btn('關閉', '', close));
        add(body, row);
      }
      rerender();
    }
  });
}
function openExportImport(st) {
  openDialog(st, {
    title: '📤 匯出 / 匯入 JSON',
    wide: true,
    build: function (body, close) {
      add(body, sectionTitle('匯出目前遊戲'));
      var exportArea = el('textarea', 'kciv-textarea');
      exportArea.readOnly = true;
      exportArea.value = st.game ? serializeGame(st) : '（尚無進行中的遊戲）';
      add(body, exportArea);
      var exportRow = rowEl();
      add(exportRow, btn('📋 複製到剪貼簿', '', function () {
        exportArea.select();
        var copied = false;
        try {
          if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(exportArea.value);
            copied = true;
          }
        } catch (e) { copied = false; }
        if (!copied) {
          try { copied = document.execCommand('copy'); } catch (e2) { copied = false; }
        }
        toast(st, copied ? '已複製存檔 JSON' : '複製失敗，請手動選取複製');
      }));
      add(exportRow, btn('💾 存入 Documents', '', function () {
        if (!st.game) { toast(st, '尚無進行中的遊戲'); return; }
        var ok = fsWrite('/home/user/Documents/civ-export.json', exportArea.value);
        toast(st, ok ? '已存入 Documents/civ-export.json' : 'KOS.fs 不可用');
      }));
      add(body, exportRow);
      add(body, sectionTitle('匯入遊戲'));
      var importArea = el('textarea', 'kciv-textarea');
      importArea.placeholder = '在此貼上存檔 JSON…';
      add(body, importArea);
      var importRow = rowEl();
      add(importRow, btn('📥 匯入並開始', 'kciv-primary', function () {
        var text = importArea.value.trim();
        if (!text) { toast(st, '請先貼上 JSON'); return; }
        var game = deserializeGame(text);
        if (!game) { toast(st, 'JSON 格式錯誤或不是有效的存檔'); return; }
        close();
        enterGame(st, game);
        pushNotification(st, '匯入完成', '已載入匯入的遊戲。', 'info');
      }));
      add(importRow, btn('關閉', '', close));
      add(body, importRow);
    }
  });
}

/* ====================== scenario editor-lite ====================== */

function openEditor(st) {
  if (!st.editor) {
    st.editor = {
      brushKind: 'terrain', brushValue: 'grassland',
      ownerId: null, scenarioName: '我的情境'
    };
  }
  if (!st.game) {
    var game = fallbackCreateGame({
      civId: st.setup.civId, mapType: st.setup.mapType,
      mapSize: 'small', numAI: 3, numCityStates: 4,
      seed: st.setup.seed || 'editor'
    });
    enterGame(st, game);
  }
  st.editor.ownerId = human(st) ? human(st).id : null;
  openPanel(st, 'editor');
}
function renderEditorPanel(st, body) {
  if (!st.game) { add(body, emptyBox('先開始一局遊戲或從主選單進入編輯器。')); return; }
  if (!st.editor) {
    st.editor = { brushKind: 'terrain', brushValue: 'grassland',
      ownerId: human(st) ? human(st).id : null, scenarioName: '我的情境' };
  }
  var editor = st.editor;
  add(body, note('選擇筆刷後關閉面板，在地圖上點擊/拖曳繪製。' +
    '完成後可儲存情境或直接開始遊玩。'));
  var nameInput = textInput(editor.scenarioName, '情境名稱');
  on(nameInput, 'input', function () { editor.scenarioName = nameInput.value; });
  add(body, fieldRow('情境名稱', nameInput));
  add(body, sectionTitle('🖌️ 筆刷類型'));
  var kindRow = rowEl();
  [['terrain', '🗺️ 地形'], ['feature', '🌲 地貌'], ['resource', '💎 資源'],
   ['improvement', '🔨 改良'], ['city', '🏙️ 放置城市'], ['unit', '🪖 放置單位'],
   ['erase', '🧽 橡皮擦']].forEach(function (kind) {
    add(kindRow, btn(kind[1],
      'kciv-small' + (editor.brushKind === kind[0] ? ' kciv-on' : ''),
      function () {
        editor.brushKind = kind[0];
        editor.brushValue = defaultBrushValue(kind[0]);
        renderPanel(st);
      }));
  });
  add(body, kindRow);
  add(body, sectionTitle('筆刷內容'));
  add(body, brushGrid(st));
  add(body, fieldRow('歸屬文明',
    selectEl(playersOf(st.game).map(function (p) {
      return { value: p.id, label: playerIcon(p) + ' ' + playerName(p) };
    }), editor.ownerId, function (v) { editor.ownerId = v; })));
  add(body, divider());
  var actions = rowEl();
  add(actions, btn('🖌️ 開始繪製（關閉面板）', 'kciv-primary', function () {
    closePanel(st);
    setMode(st, editor.brushKind === 'city' || editor.brushKind === 'unit' ?
      'editor-place' : 'editor-paint',
      { label: brushLabel(editor) });
    toast(st, '編輯器筆刷：' + brushLabel(editor) + '（Esc 結束）');
    refreshAll(st);
  }));
  add(actions, btn('💾 儲存情境', '', function () { saveScenario(st); }));
  add(actions, btn('📂 載入情境', '', function () { loadScenario(st); }));
  add(actions, btn('▶️ 以此情境開始遊戲', 'kciv-primary', function () {
    closePanel(st);
    setMode(st, null);
    st.game.turn = 1;
    st.game.winner = null;
    st._endGameShown = false;
    snapshotHistory(st);
    pushNotification(st, '情境開始', editor.scenarioName + ' — 祝你好運！', 'info');
    refreshAll(st);
  }));
  add(actions, btn('🎲 重新產生地圖', '', function () {
    confirmDialog(st, '重新產生地圖', '目前地圖將被新地圖取代，確定嗎？',
      function () {
        var game = createGameGuarded(Object.assign({}, st.setup,
          { seed: String(Math.floor(Math.random() * 1e9)) }));
        enterGame(st, game);
        openPanel(st, 'editor');
      });
  }));
  add(body, actions);
  add(body, sectionTitle('地圖資訊'));
  add(body, kvRow('尺寸', mapWidth(st.game) + ' × ' + mapHeight(st.game)));
  add(body, kvRow('文明', majorPlayers(st.game).length + ' 個'));
  add(body, kvRow('城邦', cityStatePlayers(st.game).length + ' 個'));
  add(body, kvRow('城市', citiesOf(st.game).length + ' 座'));
  add(body, kvRow('單位', unitsOf(st.game).length + ' 個'));
}
function defaultBrushValue(kind) {
  switch (kind) {
    case 'terrain': return 'grassland';
    case 'feature': return 'forest';
    case 'resource': return 'wheat';
    case 'improvement': return 'farm';
    case 'unit': return 'warrior';
    default: return null;
  }
}
function brushLabel(editor) {
  switch (editor.brushKind) {
    case 'terrain': return (TERRAIN_META[editor.brushValue] || {}).label || editor.brushValue;
    case 'feature': return (FEATURE_META[editor.brushValue] || {}).label || editor.brushValue;
    case 'resource': return (RESOURCE_META[editor.brushValue] || {}).label || editor.brushValue;
    case 'improvement': return (IMPROVEMENT_META[editor.brushValue] || {}).label || editor.brushValue;
    case 'city': return '城市';
    case 'unit': {
      var def = unitDefById(editor.brushValue);
      return def ? entryName(def) : editor.brushValue;
    }
    case 'erase': return '橡皮擦';
    default: return editor.brushKind;
  }
}
function brushGrid(st) {
  var editor = st.editor;
  var grid = el('div', 'kciv-brush-grid');
  var options = [];
  if (editor.brushKind === 'terrain') {
    options = Object.keys(TERRAIN_META).map(function (id) {
      return { id: id, label: TERRAIN_META[id].icon + ' ' + TERRAIN_META[id].label };
    });
  } else if (editor.brushKind === 'feature') {
    options = Object.keys(FEATURE_META).map(function (id) {
      return { id: id, label: FEATURE_META[id].icon + ' ' + FEATURE_META[id].label };
    });
  } else if (editor.brushKind === 'resource') {
    options = Object.keys(RESOURCE_META).map(function (id) {
      return { id: id, label: RESOURCE_META[id].icon + ' ' + RESOURCE_META[id].label };
    });
  } else if (editor.brushKind === 'improvement') {
    options = Object.keys(IMPROVEMENT_META).map(function (id) {
      return { id: id, label: IMPROVEMENT_META[id].icon + ' ' + IMPROVEMENT_META[id].label };
    });
  } else if (editor.brushKind === 'unit') {
    options = dataUnits().slice(0, 24).map(function (unit) {
      return { id: unit.id, label: (unit.icon || '🪖') + ' ' + entryName(unit) };
    });
  } else if (editor.brushKind === 'city') {
    options = [{ id: 'city', label: '🏙️ 城市' }];
  } else if (editor.brushKind === 'erase') {
    options = [{ id: 'erase', label: '🧽 清除地貌/資源/改良' }];
  }
  options.forEach(function (option) {
    add(grid, btn(option.label,
      'kciv-brush' + (String(editor.brushValue) === String(option.id) ? ' kciv-on' : ''),
      function () {
        editor.brushValue = option.id;
        renderPanel(st);
      }));
  });
  return grid;
}
function editorPaintAt(st, q, r) {
  if (!st.game || !st.editor) return;
  var tile = tileAtFast(st, q, r);
  if (!tile) return;
  var editor = st.editor;
  var result = callApi('paintTile', null, st.game, q, r,
    { kind: editor.brushKind, value: editor.brushValue });
  if (result == null && !hasApi('paintTile')) {
    switch (editor.brushKind) {
      case 'terrain':
        tile.terrain = editor.brushValue;
        if (editor.brushValue === 'ocean' || editor.brushValue === 'mountain') {
          tile.feature = null; tile.improvement = null; tile.hills = false;
        }
        break;
      case 'feature': tile.feature = editor.brushValue; break;
      case 'resource': tile.resource = editor.brushValue; break;
      case 'improvement':
        tile.improvement = editor.brushValue;
        tile.ownerId = editor.ownerId;
        break;
      case 'erase':
        tile.feature = null; tile.resource = null; tile.improvement = null;
        tile.district = null;
        break;
      default: break;
    }
  }
  st.dirty = true;
}
function editorPlaceAt(st, q, r) {
  if (!st.game || !st.editor) return;
  var editor = st.editor;
  var ownerId = editor.ownerId || (human(st) && human(st).id);
  if (editor.brushKind === 'city') {
    if (cityAt(st.game, q, r)) { toast(st, '該格已有城市'); return; }
    var owner = playerById(st.game, ownerId);
    var def = playerCiv(owner);
    var names = (def && def.cities) || ['情境城'];
    var used = citiesOfPlayer(st.game, ownerId).length;
    var city = {
      id: uid('city'), ownerId: ownerId,
      name: names[Math.min(used, names.length - 1)] +
        (used >= names.length ? ' ' + (used + 1) : ''),
      q: q, r: r, pop: 3, isCapital: used === 0, hp: 100, maxHp: 100,
      foodStored: 0, productionQueue: [], buildings: [], districts: [],
      wonders: [], housing: 6, amenities: 2, focus: 'balanced',
      originalOwnerId: ownerId
    };
    st.game.cities.push(city);
    var tile = tileAtFast(st, q, r);
    if (tile) { tile.cityId = city.id; tile.ownerId = ownerId; }
    hexesInRange(q, r, 1).forEach(function (h) {
      var t = tileAtFast(st, h.q, h.r);
      if (t && !t.ownerId) t.ownerId = ownerId;
    });
    toast(st, '已放置城市：' + city.name);
  } else if (editor.brushKind === 'unit') {
    var unitDef = unitDefById(editor.brushValue);
    st.game.units.push({
      id: uid('unit'), ownerId: ownerId, type: editor.brushValue,
      q: q, r: r, hp: 100,
      moves: unitDef ? num(unitDef.moves, 2) : 2,
      maxMoves: unitDef ? num(unitDef.moves, 2) : 2,
      xp: 0, level: 1, promotions: []
    });
    toast(st, '已放置單位：' + (unitDef ? entryName(unitDef) : editor.brushValue));
  }
  st.dirty = true;
  drawMinimapGuarded(st);
}
function saveScenario(st) {
  var name = (st.editor && st.editor.scenarioName) || '情境';
  var text = JSON.stringify({
    format: 'kavalan-civ-scenario', version: 1, name: name,
    savedAt: nowStamp(), game: st.game
  });
  var path = '/home/user/Documents/civ-scenario.json';
  var ok = fsWrite(path, text);
  storageSet('civ-scenario', text);
  toast(st, ok ? '💾 情境已儲存至 Documents/civ-scenario.json' :
    '💾 情境已儲存至本機儲存');
  pushNotification(st, '情境儲存', name, 'info');
}
function loadScenario(st) {
  var text = fsRead('/home/user/Documents/civ-scenario.json') ||
    storageGet('civ-scenario');
  if (!text) { toast(st, '找不到已儲存的情境'); return; }
  var game = deserializeGame(typeof text === 'string' ? text : JSON.stringify(text));
  if (!game) { toast(st, '情境檔案損毀'); return; }
  enterGame(st, game);
  openPanel(st, 'editor');
  toast(st, '📂 情境已載入');
}
registerPanel('editor', '🛠️ 情境編輯器', renderEditorPanel);

/* ====================== keyboard shortcuts ====================== */

function bindKeyboard(st) {
  var root = st.root;
  root.tabIndex = 0;
  on(root, 'keydown', function (ev) {
    var target = ev.target;
    var tag = target && target.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
      if (ev.key === 'Escape') target.blur();
      return;
    }
    var key = ev.key;
    var lowerKey = key.length === 1 ? key.toLowerCase() : key;
    st.keysDown[lowerKey] = true;
    st.keysDown[key] = true;
    if (st.screen !== 'game') return;
    var handled = true;
    switch (key) {
      case 'Enter':
        if (!st.panel) requestEndTurn(st);
        break;
      case 'Escape':
        if (st.mode) { setMode(st, null); refreshAll(st); }
        else if (st.panel) closePanel(st);
        else clearSelection(st);
        break;
      case 'Tab':
        cycleUnits(st);
        break;
      case '+': case '=':
        zoomAt(st, 1.18, (st.canvas.clientWidth || 900) / 2,
          (st.canvas.clientHeight || 600) / 2);
        break;
      case '-': case '_':
        zoomAt(st, 0.85, (st.canvas.clientWidth || 900) / 2,
          (st.canvas.clientHeight || 600) / 2);
        break;
      case 'Home': {
        var player = human(st);
        var capital = player ? capitalOf(st.game, player.id) : null;
        if (capital) centerOn(st, int(capital.q), int(capital.r));
        break;
      }
      case ' ':
        skipSelectedUnit(st);
        break;
      case '?':
        openPanel(st, 'help');
        break;
      default:
        handled = handleLetterShortcut(st, lowerKey);
        break;
    }
    if (handled) ev.preventDefault();
  });
  on(root, 'keyup', function (ev) {
    st.keysDown[ev.key] = false;
    if (ev.key.length === 1) st.keysDown[ev.key.toLowerCase()] = false;
  });
  on(root, 'blur', function () { st.keysDown = {}; }, true);
}
function skipSelectedUnit(st) {
  var unit = selUnit(st);
  if (!unit) return;
  unit.skipped = true;
  unit.moves = 0;
  cycleUnits(st);
  refreshAll(st);
}
function handleLetterShortcut(st, key) {
  var unit = selUnit(st);
  var player = human(st);
  var ownUnit = unit && player && String(unit.ownerId) === String(player.id);
  switch (key) {
    case 'arrowleft': case 'arrowright': case 'arrowup': case 'arrowdown':
      return true;
    case 'w': case 'a': case 's': case 'd':
      if (key === 'a' && ownUnit && st.keysDown.shift) {
        setMode(st, 'attack');
        refreshAll(st);
      }
      return true;
    case 'f':
      if (ownUnit && !isCivilian(unit)) {
        unit.fortified = !unit.fortified;
        if (unit.fortified) unit.moves = 0;
        refreshAll(st);
      }
      return true;
    case 'h':
      if (ownUnit) {
        unit.healing = true;
        unit.fortified = true;
        unit.moves = 0;
        refreshAll(st);
      }
      return true;
    case 'm':
      if (ownUnit) { setMode(st, 'move'); refreshAll(st); }
      return true;
    case 'p':
      if (ownUnit && !isCivilian(unit)) {
        var tile = tileAtFast(st, int(unit.q), int(unit.r));
        if (tile && (tile.improvement || tile.district)) pillageAction(st, unit, tile);
        else toast(st, '此格沒有可劫掠的設施');
      }
      return true;
    case 'b':
      if (ownUnit && unit.type === 'settler') {
        foundCityAction(st, unit, int(unit.q), int(unit.r));
      } else if (ownUnit && unit.type === 'builder') {
        openBuildMenu(st, unit);
      }
      return true;
    case 'c': {
      var capital = player ? capitalOf(st.game, player.id) : null;
      if (capital) selectCity(st, capital.id, true);
      return true;
    }
    case 't': togglePanel(st, 'tech'); return true;
    case 'v': togglePanel(st, 'civics'); return true;
    case 'r': togglePanel(st, 'religion'); return true;
    case 'g': togglePanel(st, 'great'); return true;
    case 'y':
      st.settings.showYields = !st.settings.showYields;
      saveSettings(st);
      st.dirty = true;
      toast(st, '格子產出：' + (st.settings.showYields ? '顯示' : '隱藏'));
      return true;
    case 'x':
      st.settings.showGrid = !st.settings.showGrid;
      saveSettings(st);
      st.dirty = true;
      toast(st, '格線：' + (st.settings.showGrid ? '顯示' : '隱藏'));
      return true;
    case '1': togglePanel(st, 'government'); return true;
    case '2': togglePanel(st, 'wonders'); return true;
    case '3': togglePanel(st, 'victory'); return true;
    case '4': togglePanel(st, 'demographics'); return true;
    case '5': togglePanel(st, 'advisor'); return true;
    case '6': togglePanel(st, 'pedia'); return true;
    case '7': togglePanel(st, 'diplomacy'); return true;
    case '8': openSaveLoadPanel(st, 'save'); return true;
    case '9': togglePanel(st, 'settings'); return true;
    default:
      return false;
  }
}

/* ====================== app entry ====================== */

function openCivApp(args, win) {
  if (typeof document === 'undefined') return null;
  injectStyles();
  var body = win && win.body ? win.body :
    (args && args.body) || document.body;
  var st = newState(win, args);
  st.root = el('div', 'kciv-root');
  st.toastEl = el('div', 'kciv-toast');
  clear(body);
  add(body, st.root);
  bindKeyboard(st);
  if (win && isFn(win.onClose)) {
    win.onClose(function () { destroyState(st); });
  }
  if (win && isFn(win.onResize)) {
    win.onResize(function () { resizeCanvas(st); });
  }
  if (args && args.game) {
    enterGame(st, args.game);
  } else if (args && args.loadSlot) {
    renderSetup(st);
    loadSlot(st, args.loadSlot);
  } else if (args && args.editor) {
    renderSetup(st);
    openEditor(st);
  } else if (args && args.quickStart) {
    startNewGame(st, Object.assign(defaultSetup(), args.quickStart));
  } else {
    renderSetup(st);
  }
  setTimeout(function () {
    if (st.root && st.root.focus) st.root.focus();
  }, 40);
  civ._lastUiState = st;
  return st;
}
function destroyState(st) {
  st.destroyed = true;
  if (st.rafId != null && typeof cancelAnimationFrame !== 'undefined') {
    cancelAnimationFrame(st.rafId);
  }
  st.rafId = null;
  if (st.observerTimer) clearInterval(st.observerTimer);
  st.observerTimer = null;
  if (st.toastTimer) clearTimeout(st.toastTimer);
  st.keysDown = {};
}
civ.openCivApp = openCivApp;
civ.ui = {
  open: openCivApp,
  panels: Object.keys(PANEL_RENDERERS),
  shortcuts: SHORTCUTS,
  fallbackCreateGame: fallbackCreateGame,
  fallbackGenerateMap: fallbackGenerateMap,
  serialize: function (game) {
    return JSON.stringify({ format: 'kavalan-civ-save', version: 1, game: game });
  },
  deserialize: deserializeGame,
  helpers: {
    hexDistance: hexDistance,
    hexNeighbors: hexNeighbors,
    hexRound: hexRound,
    tileBaseYields: tileBaseYields,
    cityYieldsLocal: cityYieldsLocal,
    empireYields: empireYields,
    growthInfo: growthInfo,
    availableProductionLocal: availableProductionLocal,
    localAdvisorTips: function (game) {
      return localAdvisorTips({ game: game, tutorialDone: {} });
    },
    evaluateDeal: evaluateDeal,
    entriesOf: entriesOf
  }
};
if (typeof document !== 'undefined' && KOS.registerApp) {
  KOS.registerApp({
    id: 'civ',
    name: 'WhiskyBoss 文明',
    icon: '🏰',
    category: '遊戲',
    width: 1280,
    height: 800,
    single: true,
    open: function (args, win) { return openCivApp(args, win); }
  });
}
})();
