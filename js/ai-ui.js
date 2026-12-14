/* WhiskyBoss Everything — ai-ui.js
   AI 實驗室 (app id: ai-lab): tabbed playground UI over the pure-logic
   sibling modules KOS.ai.NN / CNN / RNN / GA / RL / ML / NLP / CV / Games.
   Every sibling access is feature-detected and wrapped in try/catch; when a
   module is missing (or its API shape differs) the tab shows a
   「模組未載入」notice and falls back to a small built-in teaching engine so
   the demo stays playable. Approximate demos are labelled 示意/教學.
   Plain DOM + canvas, no libraries. Safe to load headlessly (no document):
   only KOS.ai.ui is exposed and nothing touches the DOM. */
var KOS = globalThis.KOS || (globalThis.KOS = {});

(function () {
  'use strict';
  KOS.ai = KOS.ai || {};

  /* ================================================================== */
  /* 0. Small numeric / string helpers                                   */
  /* ================================================================== */

  function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }
  function lerp(a, b, t) { return a + (b - a) * t; }
  function fmt(n, digits) {
    if (n === null || n === undefined || !isFinite(n)) return '—';
    var d = (digits === undefined) ? 3 : digits;
    if (Math.abs(n) >= 10000) return Math.round(n).toLocaleString('en-US');
    return Number(n).toFixed(d);
  }
  function pct(n) { return isFinite(n) ? (n * 100).toFixed(1) + '%' : '—'; }
  function pad2(n) { return (n < 10 ? '0' : '') + n; }
  function timeStr(ts) {
    var d = new Date(ts || Date.now());
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) +
      ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds());
  }
  function esc(s) {
    return String(s === null || s === undefined ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }
  /* Deterministic PRNG (mulberry32) so demos are reproducible per seed. */
  function makeRng(seed) {
    var a = (seed >>> 0) || 1;
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function gauss(rng) {
    var u = 0, v = 0;
    while (u === 0) u = rng();
    while (v === 0) v = rng();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  }
  function shuffle(arr, rng) {
    for (var i = arr.length - 1; i > 0; i--) {
      var j = Math.floor(rng() * (i + 1));
      var t = arr[i]; arr[i] = arr[j]; arr[j] = t;
    }
    return arr;
  }
  function argmax(arr) {
    var best = 0;
    for (var i = 1; i < arr.length; i++) if (arr[i] > arr[best]) best = i;
    return best;
  }
  function softmax(arr, temp) {
    var t = Math.max(0.01, temp || 1);
    var m = -Infinity, i, out = new Array(arr.length), sum = 0;
    for (i = 0; i < arr.length; i++) if (arr[i] / t > m) m = arr[i] / t;
    for (i = 0; i < arr.length; i++) { out[i] = Math.exp(arr[i] / t - m); sum += out[i]; }
    for (i = 0; i < arr.length; i++) out[i] /= (sum || 1);
    return out;
  }
  function sampleIndex(probs, rng) {
    var r = rng(), acc = 0;
    for (var i = 0; i < probs.length; i++) { acc += probs[i]; if (r <= acc) return i; }
    return probs.length - 1;
  }
  function dist2(a, b) {
    var s = 0;
    for (var i = 0; i < a.length; i++) { var d = a[i] - b[i]; s += d * d; }
    return s;
  }

  /* ================================================================== */
  /* 1. Host services (all guarded)                                      */
  /* ================================================================== */

  function notify(title, body, icon) {
    try { if (KOS.notify) KOS.notify(title, body, icon || '🤖'); } catch (e) { /* ignore */ }
  }
  function sGet(key, fallback) {
    try {
      if (KOS.storage && KOS.storage.get) return KOS.storage.get(key, fallback);
    } catch (e) { /* ignore */ }
    return fallback;
  }
  function sSet(key, value) {
    try { if (KOS.storage && KOS.storage.set) KOS.storage.set(key, value); }
    catch (e) { /* ignore */ }
  }
  function fsWrite(path, content) {
    try {
      if (KOS.fs && KOS.fs.write) { KOS.fs.write(path, content); return true; }
    } catch (e) { /* ignore */ }
    return false;
  }
  function fsMkdir(path) {
    try { if (KOS.fs && KOS.fs.mkdir) KOS.fs.mkdir(path, true); } catch (e) { /* ignore */ }
  }
  function fsRead(path) {
    try {
      if (KOS.fs && KOS.fs.read) return KOS.fs.read(path);
    } catch (e) { /* ignore */ }
    return null;
  }

  /* ================================================================== */
  /* 2. Sibling-module adapters (feature-detect, never assume shape)     */
  /* ================================================================== */

  var MODULES = [
    { key: 'NN', name: '神經網路', icon: '🧠', desc: 'MLP、XOR、手寫數字辨識' },
    { key: 'CNN', name: '卷積網路', icon: '🖼️', desc: '卷積核、特徵圖、池化' },
    { key: 'RNN', name: '循環網路', icon: '📜', desc: '字元級語言模型與文字生成' },
    { key: 'GA', name: '演化算法', icon: '🧬', desc: '遺傳演算法、TSP、演化小車' },
    { key: 'RL', name: '強化學習', icon: '🎮', desc: 'Q-learning、GridWorld、CartPole' },
    { key: 'ML', name: '經典 ML', icon: '📊', desc: 'K-Means、分類器、決策邊界' },
    { key: 'NLP', name: '自然語言', icon: '💬', desc: 'TF-IDF、情緒分析、聊天機器人' },
    { key: 'CV', name: '電腦視覺', icon: '👁️', desc: '濾鏡、邊緣偵測、OCR-lite' },
    { key: 'Games', name: '遊戲 AI', icon: '♟️', desc: '四子棋、黑白棋 Minimax' }
  ];

  function mod(key) {
    try { return (KOS.ai && KOS.ai[key]) || null; } catch (e) { return null; }
  }
  function modFn(key, names) {
    var m = mod(key);
    if (!m) return null;
    for (var i = 0; i < names.length; i++) {
      try {
        if (typeof m[names[i]] === 'function') return { fn: m[names[i]], self: m, name: names[i] };
      } catch (e) { /* ignore */ }
    }
    return null;
  }
  /* Call a sibling function if present; return {ok, value} / {ok:false}. */
  function tryMod(key, names, args) {
    var hit = modFn(key, names);
    if (!hit) return { ok: false, missing: true };
    try {
      return { ok: true, value: hit.fn.apply(hit.self, args || []), name: hit.name };
    } catch (e) {
      return { ok: false, error: e };
    }
  }
  function moduleStatus() {
    return MODULES.map(function (m) {
      var present = !!mod(m.key);
      var fns = [];
      if (present) {
        try {
          for (var k in mod(m.key)) {
            if (typeof mod(m.key)[k] === 'function') fns.push(k);
          }
        } catch (e) { /* ignore */ }
      }
      return { key: m.key, name: m.name, icon: m.icon, desc: m.desc, present: present, fns: fns };
    });
  }

  /* ================================================================== */
  /* 3. Experiment tracker (KOS.fs + KOS.storage fallback)               */
  /* ================================================================== */

  var EXP_DIR = '/home/user/AI實驗';
  var EXP_FILE = EXP_DIR + '/experiments.json';
  var expCache = null;

  function loadExperiments() {
    if (expCache) return expCache;
    var list = null;
    var raw = fsRead(EXP_FILE);
    if (raw) {
      try { list = JSON.parse(raw); } catch (e) { list = null; }
    }
    if (!Array.isArray(list)) list = sGet('ailab:experiments', []);
    if (!Array.isArray(list)) list = [];
    expCache = list;
    return expCache;
  }
  function saveExperiments() {
    var list = loadExperiments();
    sSet('ailab:experiments', list.slice(-500));
    fsMkdir(EXP_DIR);
    fsWrite(EXP_FILE, JSON.stringify(list.slice(-500), null, 2));
  }
  function logExperiment(moduleName, params, metrics, note) {
    var entry = {
      id: 'exp-' + Date.now().toString(36) + '-' + Math.floor(Math.random() * 1e4),
      time: Date.now(),
      module: moduleName,
      params: params || {},
      metrics: metrics || {},
      note: note || ''
    };
    var list = loadExperiments();
    list.push(entry);
    if (list.length > 500) list.splice(0, list.length - 500);
    saveExperiments();
    return entry;
  }
  function clearExperiments() {
    expCache = [];
    saveExperiments();
  }
  function experimentSummary() {
    var list = loadExperiments();
    var byModule = {};
    list.forEach(function (e) { byModule[e.module] = (byModule[e.module] || 0) + 1; });
    return { total: list.length, byModule: byModule, last: list.length ? list[list.length - 1] : null };
  }

  /* ================================================================== */
  /* 4. DOM builders + injected stylesheet                               */
  /* ================================================================== */

  var styleInjected = false;
  function injectStyle() {
    if (styleInjected || typeof document === 'undefined') return;
    styleInjected = true;
    var css = [
      '.ailab-root{display:flex;height:100%;min-height:0;font-size:13px;color:#1c2430;background:#f4f6fa;}',
      '.ailab-side{width:168px;flex:0 0 168px;background:#141b2d;color:#dbe4f5;display:flex;flex-direction:column;overflow-y:auto;}',
      '.ailab-side-head{padding:14px 14px 8px;font-size:16px;font-weight:700;color:#fff;}',
      '.ailab-side-sub{padding:0 14px 10px;font-size:11px;opacity:.65;line-height:1.5;}',
      '.ailab-tab{display:flex;align-items:center;gap:8px;width:100%;text-align:left;background:none;border:none;color:#c4d2ea;padding:9px 14px;cursor:pointer;font-size:13px;border-left:3px solid transparent;}',
      '.ailab-tab:hover{background:#1e2942;color:#fff;}',
      '.ailab-tab.active{background:#243354;color:#fff;border-left-color:#5b8cff;font-weight:600;}',
      '.ailab-main{flex:1;min-width:0;overflow-y:auto;padding:16px 18px 28px;}',
      '.ailab-h{font-size:19px;font-weight:700;margin:0 0 4px;}',
      '.ailab-sub{color:#5a6a82;margin:0 0 14px;line-height:1.6;}',
      '.ailab-card{background:#fff;border:1px solid #dde4ef;border-radius:10px;padding:14px 16px;margin:0 0 14px;box-shadow:0 1px 3px rgba(20,30,60,.05);}',
      '.ailab-card h3{margin:0 0 8px;font-size:14px;}',
      '.ailab-row{display:flex;flex-wrap:wrap;gap:10px;align-items:flex-end;}',
      '.ailab-col{display:flex;flex-direction:column;gap:4px;}',
      '.ailab-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(210px,1fr));gap:12px;}',
      '.ailab-btn{background:#2f6bff;color:#fff;border:none;border-radius:7px;padding:7px 14px;cursor:pointer;font-size:13px;}',
      '.ailab-btn:hover{background:#2459d8;}',
      '.ailab-btn:disabled{opacity:.45;cursor:default;}',
      '.ailab-btn.ghost{background:#eef2f9;color:#243354;border:1px solid #cfdaec;}',
      '.ailab-btn.ghost:hover{background:#e0e9f7;}',
      '.ailab-btn.warn{background:#d9534f;}',
      '.ailab-btn.small{padding:4px 10px;font-size:12px;}',
      '.ailab-input,.ailab-select,.ailab-textarea{border:1px solid #c6d2e4;border-radius:7px;padding:6px 9px;font-size:13px;background:#fff;color:#1c2430;}',
      '.ailab-textarea{width:100%;box-sizing:border-box;min-height:64px;resize:vertical;font-family:inherit;}',
      '.ailab-label{font-size:12px;color:#5a6a82;}',
      '.ailab-slider{display:flex;align-items:center;gap:8px;}',
      '.ailab-slider input[type=range]{width:130px;}',
      '.ailab-slider .val{min-width:44px;font-variant-numeric:tabular-nums;font-weight:600;}',
      '.ailab-canvas{border:1px solid #cfdaec;border-radius:8px;background:#fff;max-width:100%;}',
      '.ailab-badge{display:inline-block;padding:1px 8px;border-radius:99px;font-size:11px;background:#e6efff;color:#2459d8;margin-left:6px;vertical-align:middle;}',
      '.ailab-badge.ok{background:#e2f5e6;color:#1c7a38;}',
      '.ailab-badge.miss{background:#fdf0e0;color:#9a5b12;}',
      '.ailab-badge.demo{background:#f3e8fd;color:#6d3bbf;}',
      '.ailab-note{background:#fff8e8;border:1px solid #f0dfae;border-radius:8px;padding:9px 12px;margin:0 0 12px;line-height:1.6;color:#6b5510;}',
      '.ailab-stat{display:flex;gap:18px;flex-wrap:wrap;margin:8px 0;}',
      '.ailab-stat b{font-size:16px;}',
      '.ailab-stat span{color:#5a6a82;font-size:12px;display:block;}',
      '.ailab-table{border-collapse:collapse;width:100%;font-size:12px;}',
      '.ailab-table th,.ailab-table td{border-bottom:1px solid #e4eaf4;padding:6px 8px;text-align:left;vertical-align:top;}',
      '.ailab-table th{color:#5a6a82;font-weight:600;}',
      '.ailab-bar-row{display:flex;align-items:center;gap:8px;margin:3px 0;}',
      '.ailab-bar-row .lab{width:34px;text-align:right;font-weight:600;}',
      '.ailab-bar-track{flex:1;height:14px;background:#edf1f8;border-radius:4px;overflow:hidden;}',
      '.ailab-bar-fill{height:100%;background:#2f6bff;border-radius:4px;transition:width .15s;}',
      '.ailab-bar-row .num{width:56px;font-variant-numeric:tabular-nums;}',
      '.ailab-chat{height:260px;overflow-y:auto;border:1px solid #dde4ef;border-radius:8px;padding:10px;background:#fbfcfe;display:flex;flex-direction:column;gap:8px;}',
      '.ailab-msg{max-width:82%;padding:8px 11px;border-radius:12px;line-height:1.55;white-space:pre-wrap;word-break:break-word;}',
      '.ailab-msg.me{align-self:flex-end;background:#2f6bff;color:#fff;border-bottom-right-radius:3px;}',
      '.ailab-msg.bot{align-self:flex-start;background:#e9eef7;border-bottom-left-radius:3px;}',
      '.ailab-kv{font-variant-numeric:tabular-nums;color:#33415c;}',
      '.ailab-mono{font-family:ui-monospace,Menlo,Consolas,monospace;font-size:12px;}',
      '.ailab-scroll{max-height:320px;overflow:auto;}',
      '.ailab-board{display:inline-grid;gap:2px;background:#1b3a6b;padding:8px;border-radius:10px;}',
      '.ailab-cell{width:42px;height:42px;border-radius:50%;background:#f4f6fa;cursor:pointer;border:none;padding:0;}',
      '.ailab-cell.red{background:#e23b3b;}',
      '.ailab-cell.yellow{background:#f5c518;}',
      '.ailab-cell.win{outline:3px solid #22c55e;outline-offset:-3px;}',
      '.ailab-othello{display:inline-grid;gap:2px;background:#177245;padding:8px;border-radius:10px;}',
      '.ailab-sq{width:42px;height:42px;background:#1e9e5a;border:none;border-radius:4px;cursor:pointer;padding:4px;}',
      '.ailab-sq .disc{width:100%;height:100%;border-radius:50%;}',
      '.ailab-sq .hint{width:12px;height:12px;border-radius:50%;background:rgba(255,255,255,.55);margin:auto;}',
      '.ailab-toast{position:absolute;right:14px;bottom:14px;background:#141b2d;color:#fff;padding:9px 14px;border-radius:8px;opacity:0;transition:opacity .25s;pointer-events:none;max-width:320px;z-index:5;}',
      '@media (max-width:720px){.ailab-side{width:56px;flex-basis:56px;}.ailab-tab span{display:none;}.ailab-side-head,.ailab-side-sub{display:none;}}'
    ].join('\n');
    var el = document.createElement('style');
    el.setAttribute('data-ailab', '1');
    el.textContent = css;
    (document.head || document.documentElement).appendChild(el);
  }

  function h(tag, cls, text, parent) {
    var el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text !== null && text !== undefined) el.textContent = text;
    if (parent) parent.appendChild(el);
    return el;
  }
  function btn(label, parent, onClick, cls) {
    var b = h('button', 'ailab-btn' + (cls ? ' ' + cls : ''), label, parent);
    b.type = 'button';
    if (onClick) b.addEventListener('click', onClick);
    return b;
  }
  function card(parent, title, badgeText, badgeCls) {
    var c = h('div', 'ailab-card', null, parent);
    if (title) {
      var t = h('h3', null, title, c);
      if (badgeText) h('span', 'ailab-badge ' + (badgeCls || ''), badgeText, t);
    }
    return c;
  }
  function note(parent, text) {
    return h('div', 'ailab-note', text, parent);
  }
  function moduleNote(parent, key) {
    var m = null;
    MODULES.forEach(function (x) { if (x.key === key) m = x; });
    if (mod(key)) {
      var n = h('div', 'ailab-note', null, parent);
      n.style.background = '#eef8f0'; n.style.borderColor = '#bfe6c9'; n.style.color = '#1c5a2e';
      n.textContent = '✅ 模組 KOS.ai.' + key + ' 已載入（' + (m ? m.name : key) +
        '）；本頁優先呼叫模組 API，形狀不符時自動改用內建教學引擎。';
      return n;
    }
    return note(parent, '⚠️ 模組 KOS.ai.' + key + ' 未載入（模組載入中或尚未整合）——' +
      '以下改用內建教學引擎示意，功能可正常操作；模組上線後會自動優先採用。');
  }
  function slider(parent, label, min, max, step, value, fmtFn, onInput) {
    var wrap = h('div', 'ailab-col', null, parent);
    h('span', 'ailab-label', label, wrap);
    var row = h('div', 'ailab-slider', null, wrap);
    var input = h('input', null, null, row);
    input.type = 'range'; input.min = min; input.max = max;
    input.step = step; input.value = value;
    var val = h('span', 'val', '', row);
    function render() { val.textContent = fmtFn ? fmtFn(parseFloat(input.value)) : input.value; }
    render();
    input.addEventListener('input', function () {
      render();
      if (onInput) onInput(parseFloat(input.value));
    });
    return {
      el: input,
      get: function () { return parseFloat(input.value); },
      set: function (v) { input.value = v; render(); }
    };
  }
  function select(parent, label, options, value, onChange) {
    var wrap = h('div', 'ailab-col', null, parent);
    if (label) h('span', 'ailab-label', label, wrap);
    var sel = h('select', 'ailab-select', null, wrap);
    options.forEach(function (o) {
      var opt = h('option', null, o.label, sel);
      opt.value = o.value;
      if (String(o.value) === String(value)) opt.selected = true;
    });
    sel.addEventListener('change', function () { if (onChange) onChange(sel.value); });
    return { el: sel, get: function () { return sel.value; } };
  }
  function checkbox(parent, label, checked, onChange) {
    var wrap = h('label', 'ailab-slider', null, parent);
    wrap.style.cursor = 'pointer';
    var input = h('input', null, null, wrap);
    input.type = 'checkbox'; input.checked = !!checked;
    h('span', null, label, wrap);
    input.addEventListener('change', function () { if (onChange) onChange(input.checked); });
    return { el: input, get: function () { return input.checked; } };
  }
  function textInput(parent, label, placeholder, width) {
    var wrap = h('div', 'ailab-col', null, parent);
    if (label) h('span', 'ailab-label', label, wrap);
    var input = h('input', 'ailab-input', null, wrap);
    input.type = 'text';
    if (placeholder) input.placeholder = placeholder;
    if (width) input.style.width = width + 'px';
    return input;
  }
  function makeCanvas(parent, w, ht) {
    var c = h('canvas', 'ailab-canvas', null, parent);
    c.width = w; c.height = ht;
    c.style.width = w + 'px'; c.style.height = ht + 'px';
    return c;
  }
  function statRow(parent, items) {
    var row = h('div', 'ailab-stat', null, parent);
    var refs = {};
    items.forEach(function (it) {
      var box = h('div', null, null, row);
      refs[it.key] = h('b', null, it.value || '—', box);
      h('span', null, it.label, box);
    });
    return refs;
  }
  function toast(ctx, text) {
    if (!ctx || !ctx.toastEl) { notify('AI 實驗室', text); return; }
    ctx.toastEl.textContent = text;
    ctx.toastEl.style.opacity = '1';
    if (ctx.toastTimer) clearTimeout(ctx.toastTimer);
    ctx.toastTimer = setTimeout(function () {
      if (ctx.toastEl) ctx.toastEl.style.opacity = '0';
    }, 2400);
  }

  /* ================================================================== */
  /* 5. Chart helpers (line / bars / heatmap)                            */
  /* ================================================================== */

  var PALETTE = ['#2f6bff', '#e23b3b', '#1c9e5a', '#f59e0b', '#8b5cf6',
    '#06b6d4', '#ec4899', '#84cc16', '#f97316', '#64748b'];

  function drawLineChart(canvas, series, opts) {
    opts = opts || {};
    var g = canvas.getContext('2d');
    var W = canvas.width, H = canvas.height;
    g.clearRect(0, 0, W, H);
    g.fillStyle = '#fff'; g.fillRect(0, 0, W, H);
    var padL = 44, padR = 10, padT = 12, padB = 22;
    var iw = W - padL - padR, ih = H - padT - padB;
    var minY = Infinity, maxY = -Infinity, maxN = 0;
    series.forEach(function (s) {
      maxN = Math.max(maxN, s.data.length);
      s.data.forEach(function (v) {
        if (isFinite(v)) { minY = Math.min(minY, v); maxY = Math.max(maxY, v); }
      });
    });
    if (!isFinite(minY)) { minY = 0; maxY = 1; }
    if (opts.minY !== undefined) minY = opts.minY;
    if (opts.maxY !== undefined) maxY = opts.maxY;
    if (maxY - minY < 1e-9) { maxY = minY + 1; }
    var span = maxY - minY;
    minY -= span * 0.06; maxY += span * 0.06;
    g.strokeStyle = '#e4eaf4'; g.fillStyle = '#7a8aa5'; g.font = '10px sans-serif';
    for (var i = 0; i <= 4; i++) {
      var y = padT + ih - (i / 4) * ih;
      var v = minY + (i / 4) * (maxY - minY);
      g.beginPath(); g.moveTo(padL, y); g.lineTo(padL + iw, y); g.stroke();
      g.textAlign = 'right';
      g.fillText(Math.abs(v) >= 100 ? Math.round(v) : v.toFixed(2), padL - 5, y + 3);
    }
    g.textAlign = 'left';
    if (opts.xLabel) g.fillText(opts.xLabel, padL, H - 6);
    if (opts.yLabel) g.fillText(opts.yLabel, padL, 10);
    series.forEach(function (s, si) {
      if (s.data.length < 1) return;
      g.strokeStyle = s.color || PALETTE[si % PALETTE.length];
      g.lineWidth = 1.8;
      g.beginPath();
      s.data.forEach(function (v, idx) {
        var x = padL + (maxN <= 1 ? 0 : (idx / (maxN - 1)) * iw);
        var yy = padT + ih - ((v - minY) / (maxY - minY)) * ih;
        if (idx === 0) g.moveTo(x, yy); else g.lineTo(x, yy);
      });
      g.stroke();
      g.lineWidth = 1;
      if (s.label) {
        g.fillStyle = s.color || PALETTE[si % PALETTE.length];
        g.fillText(s.label, padL + 8 + si * 110, 12);
      }
    });
    if (maxN === 0) {
      g.fillStyle = '#7a8aa5'; g.textAlign = 'center';
      g.fillText('尚無資料', W / 2, H / 2);
    }
  }

  function drawBars(container, labels, values, highlight) {
    container.innerHTML = '';
    labels.forEach(function (lab, i) {
      var row = h('div', 'ailab-bar-row', null, container);
      h('span', 'lab', lab, row);
      var track = h('div', 'ailab-bar-track', null, row);
      var fill = h('div', 'ailab-bar-fill', null, track);
      fill.style.width = clamp(values[i] * 100, 0, 100) + '%';
      if (i === highlight) fill.style.background = '#1c9e5a';
      h('span', 'num', pct(values[i]), row);
    });
  }

  function heatColor(t) {
    t = clamp(t, 0, 1);
    var stops = [[36, 48, 110], [47, 107, 255], [34, 197, 94], [245, 197, 24], [226, 59, 59]];
    var x = t * (stops.length - 1);
    var i = Math.min(stops.length - 2, Math.floor(x));
    var f = x - i;
    var c = stops[i].map(function (v, k) { return Math.round(lerp(v, stops[i + 1][k], f)); });
    return 'rgb(' + c[0] + ',' + c[1] + ',' + c[2] + ')';
  }

  /* ================================================================== */
  /* 6. Built-in teaching engines (fallbacks; also used for visuals)     */
  /* ================================================================== */

  var ACTIVATIONS = {
    tanh: {
      f: function (x) { return Math.tanh(x); },
      d: function (y) { return 1 - y * y; }
    },
    sigmoid: {
      f: function (x) { return 1 / (1 + Math.exp(-x)); },
      d: function (y) { return y * (1 - y); }
    },
    relu: {
      f: function (x) { return x > 0 ? x : 0; },
      d: function (y) { return y > 0 ? 1 : 0; }
    },
    leaky: {
      f: function (x) { return x > 0 ? x : 0.1 * x; },
      d: function (y) { return y > 0 ? 1 : 0.1; }
    }
  };

  /* Small fully-connected MLP with backprop; sizes e.g. [2,8,8,1]. */
  function MLP(sizes, activation, rng) {
    this.sizes = sizes.slice();
    this.actName = ACTIVATIONS[activation] ? activation : 'tanh';
    this.rng = rng || Math.random;
    this.W = []; this.B = [];
    for (var l = 0; l < sizes.length - 1; l++) {
      var scale = Math.sqrt(2 / (sizes[l] + sizes[l + 1]));
      var w = [];
      for (var i = 0; i < sizes[l + 1]; i++) {
        var row = [];
        for (var j = 0; j < sizes[l]; j++) row.push(gauss(this.rng) * scale);
        w.push(row);
      }
      this.W.push(w);
      this.B.push(new Array(sizes[l + 1]).fill(
        (l === sizes.length - 2 && sizes[l + 1] === 1) ? 0.5 : 0));
    }
  }
  MLP.prototype.forward = function (input) {
    var act = ACTIVATIONS[this.actName];
    var layers = [input.slice()];
    var a = input;
    for (var l = 0; l < this.W.length; l++) {
      var out = [];
      var last = (l === this.W.length - 1);
      for (var i = 0; i < this.W[l].length; i++) {
        var s = this.B[l][i];
        for (var j = 0; j < a.length; j++) s += this.W[l][i][j] * a[j];
        out.push(last ? s : act.f(s));
      }
      layers.push(out);
      a = out;
    }
    return layers;
  };
  MLP.prototype.predict = function (input) {
    var layers = this.forward(input);
    return layers[layers.length - 1];
  };
  /* One SGD step; target is raw vector, loss = MSE (or CE if softmaxOut). */
  MLP.prototype.trainStep = function (input, target, lr, softmaxOut) {
    var act = ACTIVATIONS[this.actName];
    var layers = this.forward(input);
    var L = this.W.length;
    var out = layers[L];
    var delta = [];
    var loss = 0, i, j, l;
    if (softmaxOut) {
      var p = softmax(out, 1);
      for (i = 0; i < out.length; i++) {
        delta.push(p[i] - target[i]);
        if (target[i] > 0) loss -= Math.log(Math.max(1e-12, p[i]));
      }
    } else {
      for (i = 0; i < out.length; i++) {
        var diff = out[i] - target[i];
        loss += diff * diff;
        delta.push(2 * diff);
      }
      loss /= out.length;
    }
    for (l = L - 1; l >= 0; l--) {
      var prev = layers[l];
      var nextDelta = new Array(prev.length).fill(0);
      for (i = 0; i < this.W[l].length; i++) {
        for (j = 0; j < prev.length; j++) {
          nextDelta[j] += this.W[l][i][j] * delta[i];
          this.W[l][i][j] -= lr * delta[i] * prev[j];
        }
        this.B[l][i] -= lr * delta[i];
      }
      if (l > 0) {
        for (j = 0; j < prev.length; j++) nextDelta[j] *= act.d(prev[j]);
        delta = nextDelta;
      }
    }
    return loss;
  };

  function makeDataset(kind, n, noise, rng) {
    var pts = [], i, x, y, label;
    for (i = 0; i < n; i++) {
      if (kind === 'xor') {
        x = rng() * 2 - 1; y = rng() * 2 - 1;
        label = (x * y > 0) ? 1 : 0;
      } else if (kind === 'circle') {
        var r = Math.sqrt(rng()) * 0.95, th = rng() * Math.PI * 2;
        x = r * Math.cos(th); y = r * Math.sin(th);
        label = (r < 0.55) ? 1 : 0;
      } else if (kind === 'moons') {
        var t = rng() * Math.PI;
        if (rng() < 0.5) { x = Math.cos(t) * 0.8; y = Math.sin(t) * 0.8 - 0.25; label = 1; }
        else { x = 0.4 - Math.cos(t) * 0.8; y = 0.25 - Math.sin(t) * 0.8; label = 0; }
      } else if (kind === 'spiral') {
        var arm = rng() < 0.5 ? 0 : 1;
        var tt = rng() * 2.6;
        var rr = 0.12 + tt * 0.3;
        x = rr * Math.cos(tt * 2.2 + arm * Math.PI);
        y = rr * Math.sin(tt * 2.2 + arm * Math.PI);
        label = arm;
      } else { /* blobs */
        label = rng() < 0.5 ? 1 : 0;
        var cx = label ? 0.45 : -0.45, cy = label ? 0.4 : -0.4;
        x = cx + gauss(rng) * 0.28; y = cy + gauss(rng) * 0.28;
      }
      x += gauss(rng) * noise; y += gauss(rng) * noise;
      pts.push({ x: clamp(x, -1.15, 1.15), y: clamp(y, -1.15, 1.15), label: label });
    }
    return pts;
  }

  /* 5x7 digit glyphs -> synthetic 14x14 training samples for recognizer. */
  var DIGIT_GLYPHS = [
    ['01110', '10001', '10011', '10101', '11001', '10001', '01110'],
    ['00100', '01100', '00100', '00100', '00100', '00100', '01110'],
    ['01110', '10001', '00001', '00010', '00100', '01000', '11111'],
    ['01110', '10001', '00001', '00110', '00001', '10001', '01110'],
    ['00010', '00110', '01010', '10010', '11111', '00010', '00010'],
    ['11111', '10000', '11110', '00001', '00001', '10001', '01110'],
    ['00110', '01000', '10000', '11110', '10001', '10001', '01110'],
    ['11111', '00001', '00010', '00100', '01000', '01000', '01000'],
    ['01110', '10001', '10001', '01110', '10001', '10001', '01110'],
    ['01110', '10001', '10001', '01111', '00001', '00010', '01100']
  ];
  function glyphSample(digit, rng, size) {
    size = size || 14;
    var img = new Array(size * size).fill(0);
    var glyph = DIGIT_GLYPHS[digit];
    var scaleX = (size * (0.55 + rng() * 0.3)) / 5;
    var scaleY = (size * (0.7 + rng() * 0.25)) / 7;
    var ox = (size - 5 * scaleX) / 2 + (rng() - 0.5) * 2;
    var oy = (size - 7 * scaleY) / 2 + (rng() - 0.5) * 2;
    var thick = 0.8 + rng() * 0.9;
    for (var gy = 0; gy < 7; gy++) {
      for (var gx = 0; gx < 5; gx++) {
        if (glyph[gy][gx] !== '1') continue;
        var cx = ox + (gx + 0.5) * scaleX;
        var cy = oy + (gy + 0.5) * scaleY;
        for (var py = 0; py < size; py++) {
          for (var px = 0; px < size; px++) {
            var d = Math.hypot(px + 0.5 - cx, py + 0.5 - cy);
            var v = clamp(1.15 - d / (thick * Math.min(scaleX, scaleY) * 0.9), 0, 1);
            if (v > img[py * size + px]) img[py * size + px] = v;
          }
        }
      }
    }
    for (var i = 0; i < img.length; i++) {
      img[i] = clamp(img[i] + (rng() - 0.5) * 0.06, 0, 1);
    }
    return img;
  }
  var digitModelCache = null;
  function trainLocalDigitRecognizer(onProgress, done) {
    if (digitModelCache) { if (done) done(digitModelCache); return digitModelCache; }
    var rng = makeRng(20261215);
    var net = new MLP([196, 20, 10], 'relu', rng);
    var samples = [];
    for (var d = 0; d < 10; d++) {
      for (var k = 0; k < 80; k++) samples.push({ img: glyphSample(d, rng), label: d });
    }
    var totalEpochs = 10;
    var totalSteps = samples.length * totalEpochs;
    var doneSteps = 0, epoch = 0, cursor = 0;
    function finish() {
      var correct = 0, check = samples.slice(0, 300);
      check.forEach(function (s) {
        if (argmax(net.predict(s.img)) === s.label) correct++;
      });
      digitModelCache = {
        predict: function (img196) { return softmax(net.predict(img196), 1); },
        accuracy: correct / check.length,
        source: '內建教學引擎（合成字形訓練）'
      };
      if (done) done(digitModelCache);
    }
    /* Train in small slices so the window never janks; progress is
       reported as overall fraction plus a quick accuracy probe. */
    function runSlice() {
      var slice = onProgress ? 140 : samples.length;
      for (var n = 0; n < slice; n++) {
        if (cursor >= samples.length) {
          cursor = 0; epoch++;
          shuffle(samples, rng);
          if (epoch >= totalEpochs) { finish(); return; }
        }
        var s = samples[cursor++];
        var target = new Array(10).fill(0); target[s.label] = 1;
        net.trainStep(s.img, target, 0.1, true);
        doneSteps++;
      }
      if (onProgress) {
        var probe = samples.slice(0, 60), okCount = 0;
        probe.forEach(function (s) {
          if (argmax(net.predict(s.img)) === s.label) okCount++;
        });
        onProgress(doneSteps / totalSteps, okCount / probe.length);
      }
      if (typeof setTimeout !== 'undefined' && onProgress) setTimeout(runSlice, 0);
      else runSlice();
    }
    if (typeof setTimeout !== 'undefined' && onProgress) setTimeout(runSlice, 0);
    else runSlice();
    return null;
  }
  /* NOTE: KOS.ai.NN.trainDigitRecognizer exists but trains synchronously
     (measured several seconds even with light opts) and would freeze the
     window, so the UI uses the chunked local trainer above and caches it.
     wrapRecognizer still understands the sibling return shape
     ({predictDigit} -> {probabilities}) for future async variants. */
  function wrapRecognizer(m, sourceName) {
    var predictFn = null;
    if (typeof m === 'function') predictFn = m;
    else if (m && typeof m.predictDigit === 'function') {
      predictFn = function (img) { return m.predictDigit(img); };
    } else if (m && typeof m.predict === 'function') {
      predictFn = function (img) { return m.predict(img); };
    } else if (m && typeof m.recognize === 'function') {
      predictFn = function (img) { return m.recognize(img); };
    }
    if (!predictFn) return null;
    return {
      source: sourceName,
      accuracy: (m && typeof m.accuracy === 'number') ? m.accuracy : null,
      predict: function (img196) {
        var out = predictFn(Array.prototype.slice.call(img196));
        if (out && out.probabilities) out = out.probabilities;
        if (out && out.probs) out = out.probs;
        if (out && out.scores) out = out.scores;
        if (!out || typeof out.length !== 'number' || out.length !== 10) {
          throw new Error('辨識器輸出形狀不符');
        }
        var arr = Array.prototype.slice.call(out).map(Number);
        var sum = arr.reduce(function (a, b) { return a + b; }, 0);
        if (sum <= 0 || arr.some(function (v) { return v < 0 || v > 1.01; })) {
          return softmax(arr, 1);
        }
        return arr.map(function (v) { return v / sum; });
      }
    };
  }
  function getDigitRecognizer(onProgress, done) {
    return trainLocalDigitRecognizer(onProgress, done);
  }

  /* ---------------- K-Means ---------------- */
  function kmeansInit(points, k, rng) {
    var centers = [points[Math.floor(rng() * points.length)].slice()];
    while (centers.length < k) {
      var weights = points.map(function (p) {
        var best = Infinity;
        centers.forEach(function (c) { best = Math.min(best, dist2(p, c)); });
        return best;
      });
      var total = weights.reduce(function (a, b) { return a + b; }, 0);
      var r = rng() * total, idx = 0;
      while (idx < weights.length - 1 && (r -= weights[idx]) > 0) idx++;
      centers.push(points[idx].slice());
    }
    return centers;
  }
  function kmeansStep(points, centers) {
    var assign = points.map(function (p) {
      var best = 0, bd = Infinity;
      centers.forEach(function (c, i) {
        var d = dist2(p, c);
        if (d < bd) { bd = d; best = i; }
      });
      return best;
    });
    var sums = centers.map(function () { return [0, 0, 0]; });
    points.forEach(function (p, i) {
      sums[assign[i]][0] += p[0]; sums[assign[i]][1] += p[1]; sums[assign[i]][2]++;
    });
    var moved = 0;
    var next = centers.map(function (c, i) {
      if (!sums[i][2]) return c;
      var nc = [sums[i][0] / sums[i][2], sums[i][1] / sums[i][2]];
      moved += Math.hypot(nc[0] - c[0], nc[1] - c[1]);
      return nc;
    });
    var inertia = 0;
    points.forEach(function (p, i) { inertia += dist2(p, next[assign[i]]); });
    return { centers: next, assign: assign, inertia: inertia, moved: moved };
  }

  /* ---------------- Image filters on {w,h,data:Float32Array gray} ---- */
  function convGray(img, kernel, divisor, offset) {
    var w = img.w, hgt = img.h, src = img.data;
    var out = new Float32Array(w * hgt);
    var div = divisor || kernel.reduce(function (a, b) { return a + b; }, 0) || 1;
    for (var y = 0; y < hgt; y++) {
      for (var x = 0; x < w; x++) {
        var s = 0;
        for (var ky = -1; ky <= 1; ky++) {
          for (var kx = -1; kx <= 1; kx++) {
            var sx = clamp(x + kx, 0, w - 1), sy = clamp(y + ky, 0, hgt - 1);
            s += src[sy * w + sx] * kernel[(ky + 1) * 3 + (kx + 1)];
          }
        }
        out[y * w + x] = clamp(s / div + (offset || 0), 0, 255);
      }
    }
    return { w: w, h: hgt, data: out };
  }
  var KERNELS = {
    identity: { name: '原圖 Identity', k: [0, 0, 0, 0, 1, 0, 0, 0, 0] },
    blur: { name: '模糊 Blur', k: [1, 1, 1, 1, 1, 1, 1, 1, 1] },
    gaussian: { name: '高斯模糊 Gaussian', k: [1, 2, 1, 2, 4, 2, 1, 2, 1] },
    sharpen: { name: '銳化 Sharpen', k: [0, -1, 0, -1, 5, -1, 0, -1, 0] },
    edge: { name: '邊緣 Edge', k: [-1, -1, -1, -1, 8, -1, -1, -1, -1] },
    emboss: { name: '浮雕 Emboss', k: [-2, -1, 0, -1, 1, 1, 0, 1, 2], offset: 128 },
    sobelX: { name: 'Sobel X', k: [-1, 0, 1, -2, 0, 2, -1, 0, 1], abs: true },
    sobelY: { name: 'Sobel Y', k: [-1, -2, -1, 0, 0, 0, 1, 2, 1], abs: true },
    outline: { name: '輪廓 Outline', k: [1, 1, 1, 1, -8, 1, 1, 1, 1], abs: true }
  };
  function sobelMagnitude(img) {
    var gx = convGray(img, KERNELS.sobelX.k, 1);
    var gy = convGray(img, KERNELS.sobelY.k, 1);
    /* convGray clamps negatives; recompute signed gradients directly. */
    var w = img.w, hgt = img.h, src = img.data;
    var mag = new Float32Array(w * hgt);
    var dir = new Float32Array(w * hgt);
    for (var y = 0; y < hgt; y++) {
      for (var x = 0; x < w; x++) {
        var sx = 0, sy = 0;
        for (var ky = -1; ky <= 1; ky++) {
          for (var kx = -1; kx <= 1; kx++) {
            var px = src[clamp(y + ky, 0, hgt - 1) * w + clamp(x + kx, 0, w - 1)];
            sx += px * KERNELS.sobelX.k[(ky + 1) * 3 + kx + 1];
            sy += px * KERNELS.sobelY.k[(ky + 1) * 3 + kx + 1];
          }
        }
        mag[y * w + x] = Math.hypot(sx, sy);
        dir[y * w + x] = Math.atan2(sy, sx);
      }
    }
    void gx; void gy;
    return { w: w, h: hgt, data: mag, dir: dir };
  }
  function cannyLite(img, low, high) {
    var blur = convGray(img, KERNELS.gaussian.k);
    var grad = sobelMagnitude(blur);
    var w = img.w, hgt = img.h;
    var mag = grad.data, dir = grad.dir;
    var nms = new Float32Array(w * hgt);
    for (var y = 1; y < hgt - 1; y++) {
      for (var x = 1; x < w - 1; x++) {
        var i = y * w + x;
        var ang = ((dir[i] * 180 / Math.PI) + 180) % 180;
        var a, b;
        if (ang < 22.5 || ang >= 157.5) { a = mag[i - 1]; b = mag[i + 1]; }
        else if (ang < 67.5) { a = mag[i - w + 1]; b = mag[i + w - 1]; }
        else if (ang < 112.5) { a = mag[i - w]; b = mag[i + w]; }
        else { a = mag[i - w - 1]; b = mag[i + w + 1]; }
        nms[i] = (mag[i] >= a && mag[i] >= b) ? mag[i] : 0;
      }
    }
    var out = new Float32Array(w * hgt);
    var stack = [];
    var j;
    for (j = 0; j < nms.length; j++) {
      if (nms[j] >= high) { out[j] = 255; stack.push(j); }
    }
    while (stack.length) {
      var cur = stack.pop();
      var cx = cur % w, cy = Math.floor(cur / w);
      for (var dy = -1; dy <= 1; dy++) {
        for (var dx = -1; dx <= 1; dx++) {
          var nx = cx + dx, ny = cy + dy;
          if (nx < 0 || ny < 0 || nx >= w || ny >= hgt) continue;
          var ni = ny * w + nx;
          if (!out[ni] && nms[ni] >= low) { out[ni] = 255; stack.push(ni); }
        }
      }
    }
    return { w: w, h: hgt, data: out };
  }
  function otsuThreshold(img) {
    var hist = new Array(256).fill(0);
    for (var i = 0; i < img.data.length; i++) hist[clamp(Math.round(img.data[i]), 0, 255)]++;
    var total = img.data.length;
    var sumAll = 0;
    for (i = 0; i < 256; i++) sumAll += i * hist[i];
    var sumB = 0, wB = 0, best = 0, threshold = 127;
    for (i = 0; i < 256; i++) {
      wB += hist[i];
      if (!wB) continue;
      var wF = total - wB;
      if (!wF) break;
      sumB += i * hist[i];
      var mB = sumB / wB, mF = (sumAll - sumB) / wF;
      var between = wB * wF * (mB - mF) * (mB - mF);
      if (between > best) { best = between; threshold = i; }
    }
    var out = new Float32Array(img.data.length);
    for (i = 0; i < img.data.length; i++) out[i] = img.data[i] > threshold ? 255 : 0;
    return { img: { w: img.w, h: img.h, data: out }, threshold: threshold };
  }
  function maxPool(img, size) {
    size = size || 2;
    var w = Math.floor(img.w / size), hgt = Math.floor(img.h / size);
    var out = new Float32Array(w * hgt);
    for (var y = 0; y < hgt; y++) {
      for (var x = 0; x < w; x++) {
        var m = -Infinity;
        for (var dy = 0; dy < size; dy++) {
          for (var dx = 0; dx < size; dx++) {
            m = Math.max(m, img.data[(y * size + dy) * img.w + x * size + dx]);
          }
        }
        out[y * w + x] = m;
      }
    }
    return { w: w, h: hgt, data: out };
  }
  function generateScene(w, hgt, seed, kind) {
    var rng = makeRng(seed || 7);
    var data = new Float32Array(w * hgt);
    var shapes = [];
    var i;
    for (i = 0; i < 7; i++) {
      shapes.push({
        type: ['circle', 'rect', 'triangle'][i % 3],
        x: rng() * w, y: rng() * hgt,
        r: 12 + rng() * 34, v: 60 + rng() * 180
      });
    }
    for (var y = 0; y < hgt; y++) {
      for (var x = 0; x < w; x++) {
        var v;
        if (kind === 'gradient') v = (x / w) * 160 + (y / hgt) * 80;
        else if (kind === 'checker') v = ((Math.floor(x / 16) + Math.floor(y / 16)) % 2) ? 220 : 40;
        else v = 30 + (y / hgt) * 60;
        shapes.forEach(function (s) {
          var inside = false;
          if (s.type === 'circle') inside = Math.hypot(x - s.x, y - s.y) < s.r;
          else if (s.type === 'rect') inside = Math.abs(x - s.x) < s.r && Math.abs(y - s.y) < s.r * 0.7;
          else inside = (y > s.y - s.r) && (y < s.y + s.r) &&
            Math.abs(x - s.x) < (s.y + s.r - y) * 0.7;
          if (inside) v = s.v;
        });
        data[y * w + x] = clamp(v + gauss(rng) * 4, 0, 255);
      }
    }
    return { w: w, h: hgt, data: data };
  }
  function drawGray(canvas, img, invert) {
    var g = canvas.getContext('2d');
    canvas.width = img.w; canvas.height = img.h;
    var imageData = g.createImageData(img.w, img.h);
    var max = 0, i;
    for (i = 0; i < img.data.length; i++) if (img.data[i] > max) max = img.data[i];
    var scale = max > 255 ? 255 / max : 1;
    for (i = 0; i < img.data.length; i++) {
      var v = clamp(img.data[i] * scale, 0, 255);
      if (invert) v = 255 - v;
      imageData.data[i * 4] = v;
      imageData.data[i * 4 + 1] = v;
      imageData.data[i * 4 + 2] = v;
      imageData.data[i * 4 + 3] = 255;
    }
    g.putImageData(imageData, 0, 0);
  }

  /* ---------------- NLP teaching engines ---------------- */
  var ZH_DICT = ['人工智慧', '機器學習', '深度學習', '神經網路', '自然語言', '處理', '台灣',
    '台北', '大學', '學生', '老師', '研究', '資料', '模型', '訓練', '電腦', '程式', '設計',
    '學習', '語言', '文字', '生成', '聊天', '機器人', '天氣', '今天', '明天', '喜歡', '威士忌',
    '飛行', '模擬器', '股票', '市場', '法律', '遊戲', '音樂', '電影', '旅行', '美食', '夜市',
    '珍珠奶茶', '半導體', '晶片', '演算法', '最佳化', '分類', '預測', '分析', '系統', '網路',
    '我們', '你們', '他們', '可以', '需要', '想要', '知道', '覺得', '因為', '所以', '但是',
    '如果', '已經', '正在', '非常', '真的', '一個', '這個', '那個', '什麼', '怎麼', '為什麼'];
  function segmentZh(text) {
    var words = [], i = 0;
    var sorted = ZH_DICT.slice().sort(function (a, b) { return b.length - a.length; });
    while (i < text.length) {
      var ch = text[i];
      if (/\s/.test(ch)) { i++; continue; }
      if (/[A-Za-z0-9]/.test(ch)) {
        var j = i;
        while (j < text.length && /[A-Za-z0-9]/.test(text[j])) j++;
        words.push(text.slice(i, j).toLowerCase());
        i = j; continue;
      }
      var matched = null;
      for (var k = 0; k < sorted.length; k++) {
        if (text.substr(i, sorted[k].length) === sorted[k]) { matched = sorted[k]; break; }
      }
      if (matched) { words.push(matched); i += matched.length; }
      else { words.push(ch); i++; }
    }
    return words;
  }
  function tokenize(text) {
    return segmentZh(String(text || '')).filter(function (w) {
      return !/^[，。！？、；：「」『』（）,.!?;:"'()\-—…·]+$/.test(w);
    });
  }
  function buildTfidf(docs) {
    var tokenized = docs.map(function (d) { return tokenize(d.title + ' ' + d.body); });
    var df = {};
    tokenized.forEach(function (toks) {
      var seen = {};
      toks.forEach(function (t) { if (!seen[t]) { seen[t] = 1; df[t] = (df[t] || 0) + 1; } });
    });
    var N = docs.length;
    function vectorize(toks) {
      var tf = {};
      toks.forEach(function (t) { tf[t] = (tf[t] || 0) + 1; });
      var vec = {}, norm = 0;
      Object.keys(tf).forEach(function (t) {
        var idf = Math.log((N + 1) / ((df[t] || 0) + 1)) + 1;
        vec[t] = (1 + Math.log(tf[t])) * idf;
        norm += vec[t] * vec[t];
      });
      norm = Math.sqrt(norm) || 1;
      Object.keys(vec).forEach(function (t) { vec[t] /= norm; });
      return vec;
    }
    var docVecs = tokenized.map(vectorize);
    return {
      search: function (query, topN) {
        var qv = vectorize(tokenize(query));
        var scored = docs.map(function (doc, idx) {
          var score = 0, hits = [];
          Object.keys(qv).forEach(function (t) {
            if (docVecs[idx][t]) { score += qv[t] * docVecs[idx][t]; hits.push(t); }
          });
          return { doc: doc, score: score, hits: hits };
        });
        scored.sort(function (a, b) { return b.score - a.score; });
        return scored.slice(0, topN || 5);
      },
      vocabSize: Object.keys(df).length
    };
  }
  var SENTIMENT_LEXICON = {
    '好': 1, '棒': 2, '讚': 2, '喜歡': 2, '愛': 2, '開心': 2, '快樂': 2, '優秀': 2,
    '精彩': 2, '推薦': 1.5, '滿意': 2, '好吃': 2, '漂亮': 1.5, '聰明': 1.5, '成功': 2,
    '希望': 1, '謝謝': 1, '有趣': 1.5, '厲害': 2, '完美': 2.5, '幸福': 2,
    '差': -1.5, '爛': -2.5, '討厭': -2, '難吃': -2, '失望': -2, '生氣': -2, '難過': -2,
    '失敗': -2, '糟糕': -2.5, '無聊': -1.5, '痛苦': -2.5, '害怕': -1.5, '貴': -0.5,
    '慢': -1, '壞': -2, '醜': -1.5, '笨': -2, '恨': -2.5, '悲傷': -2,
    'good': 1.5, 'great': 2, 'love': 2, 'happy': 2, 'excellent': 2.5, 'amazing': 2.5,
    'bad': -1.5, 'terrible': -2.5, 'hate': -2.5, 'sad': -2, 'awful': -2.5, 'boring': -1.5
  };
  function sentimentAnalyze(text) {
    var toks = tokenize(text);
    var score = 0, hits = [];
    var negate = false;
    toks.forEach(function (t) {
      if (t === '不' || t === '沒' || t === 'not' || t === 'no') { negate = true; return; }
      if (SENTIMENT_LEXICON[t] !== undefined) {
        var v = SENTIMENT_LEXICON[t] * (negate ? -1 : 1);
        score += v;
        hits.push({ word: t, value: v });
        negate = false;
      }
    });
    var normalized = Math.tanh(score / 3);
    return {
      score: score, normalized: normalized, hits: hits,
      label: normalized > 0.15 ? '正面 😊' : (normalized < -0.15 ? '負面 😞' : '中性 😐')
    };
  }
  function MarkovChain(order) {
    this.order = order || 2;
    this.map = {};
    this.starts = [];
  }
  MarkovChain.prototype.train = function (text) {
    var toks = tokenize(text);
    var i;
    for (i = 0; i + this.order < toks.length; i++) {
      var key = toks.slice(i, i + this.order).join(' ');
      if (!this.map[key]) this.map[key] = [];
      this.map[key].push(toks[i + this.order]);
      if (i === 0 || /[。！？.!?]/.test(toks[i - 1])) this.starts.push(key);
    }
    if (!this.starts.length) this.starts = Object.keys(this.map).slice(0, 20);
    return toks.length;
  };
  MarkovChain.prototype.generate = function (seedText, maxWords, rng) {
    rng = rng || Math.random;
    var keys = Object.keys(this.map);
    if (!keys.length) return '（尚無訓練資料）';
    var seedToks = seedText ? tokenize(seedText) : [];
    var state = null;
    if (seedToks.length >= this.order) {
      var cand = seedToks.slice(-this.order).join(' ');
      if (this.map[cand]) state = cand.split(' ');
    }
    if (!state) {
      var start = this.starts[Math.floor(rng() * this.starts.length)] || keys[0];
      state = start.split(' ');
    }
    var out = state.slice();
    for (var i = 0; i < (maxWords || 40); i++) {
      var key = state.join(' ');
      var nexts = this.map[key];
      if (!nexts || !nexts.length) break;
      var next = nexts[Math.floor(rng() * nexts.length)];
      out.push(next);
      state = state.slice(1).concat([next]);
      if (/[。！？.!?]$/.test(next) && out.length > 8) break;
    }
    return out.join(' ').replace(/ ([，。！？、；：])/g, '$1');
  };

  /* ---------------- Board game logic ---------------- */
  var C4 = { ROWS: 6, COLS: 7 };
  function c4Empty() {
    var b = [];
    for (var r = 0; r < C4.ROWS; r++) b.push(new Array(C4.COLS).fill(0));
    return b;
  }
  function c4Drop(board, col, player) {
    for (var r = C4.ROWS - 1; r >= 0; r--) {
      if (!board[r][col]) { board[r][col] = player; return r; }
    }
    return -1;
  }
  function c4Winner(board) {
    var dirs = [[0, 1], [1, 0], [1, 1], [1, -1]];
    for (var r = 0; r < C4.ROWS; r++) {
      for (var c = 0; c < C4.COLS; c++) {
        var p = board[r][c];
        if (!p) continue;
        for (var d = 0; d < dirs.length; d++) {
          var cells = [[r, c]], ok = true;
          for (var k = 1; k < 4; k++) {
            var nr = r + dirs[d][0] * k, nc = c + dirs[d][1] * k;
            if (nr < 0 || nr >= C4.ROWS || nc < 0 || nc >= C4.COLS || board[nr][nc] !== p) {
              ok = false; break;
            }
            cells.push([nr, nc]);
          }
          if (ok) return { player: p, cells: cells };
        }
      }
    }
    var full = board[0].every(function (v) { return v !== 0; });
    return full ? { player: 0, cells: [] } : null;
  }
  function c4ScoreWindow(win, player) {
    var opp = player === 1 ? 2 : 1;
    var mine = win.filter(function (v) { return v === player; }).length;
    var theirs = win.filter(function (v) { return v === opp; }).length;
    var empty = win.filter(function (v) { return v === 0; }).length;
    if (mine === 4) return 100000;
    if (theirs === 4) return -100000;
    var s = 0;
    if (mine === 3 && empty === 1) s += 90;
    if (mine === 2 && empty === 2) s += 12;
    if (theirs === 3 && empty === 1) s -= 110;
    if (theirs === 2 && empty === 2) s -= 10;
    return s;
  }
  function c4Evaluate(board, player) {
    var score = 0, r, c, k;
    var center = Math.floor(C4.COLS / 2);
    for (r = 0; r < C4.ROWS; r++) if (board[r][center] === player) score += 6;
    for (r = 0; r < C4.ROWS; r++) {
      for (c = 0; c < C4.COLS; c++) {
        var dirs = [[0, 1], [1, 0], [1, 1], [1, -1]];
        for (var d = 0; d < dirs.length; d++) {
          var win = [], valid = true;
          for (k = 0; k < 4; k++) {
            var nr = r + dirs[d][0] * k, nc = c + dirs[d][1] * k;
            if (nr < 0 || nr >= C4.ROWS || nc < 0 || nc >= C4.COLS) { valid = false; break; }
            win.push(board[nr][nc]);
          }
          if (valid) score += c4ScoreWindow(win, player);
        }
      }
    }
    return score;
  }
  function c4Minimax(board, depth, alpha, beta, maximizing, aiPlayer) {
    var win = c4Winner(board);
    if (win) {
      if (win.player === aiPlayer) return { score: 1000000 + depth * 1000 };
      if (win.player !== 0) return { score: -1000000 - depth * 1000 };
      return { score: 0 };
    }
    if (depth === 0) return { score: c4Evaluate(board, aiPlayer) };
    var order = [3, 2, 4, 1, 5, 0, 6];
    var human = aiPlayer === 1 ? 2 : 1;
    var bestCol = order[0];
    var i, col, row, res;
    if (maximizing) {
      var best = -Infinity;
      for (i = 0; i < order.length; i++) {
        col = order[i];
        if (board[0][col]) continue;
        row = c4Drop(board, col, aiPlayer);
        res = c4Minimax(board, depth - 1, alpha, beta, false, aiPlayer);
        board[row][col] = 0;
        if (res.score > best) { best = res.score; bestCol = col; }
        alpha = Math.max(alpha, best);
        if (alpha >= beta) break;
      }
      return { score: best, col: bestCol };
    }
    var worst = Infinity;
    for (i = 0; i < order.length; i++) {
      col = order[i];
      if (board[0][col]) continue;
      row = c4Drop(board, col, human);
      res = c4Minimax(board, depth - 1, alpha, beta, true, aiPlayer);
      board[row][col] = 0;
      if (res.score < worst) { worst = res.score; bestCol = col; }
      beta = Math.min(beta, worst);
      if (alpha >= beta) break;
    }
    return { score: worst, col: bestCol };
  }

  var OTHELLO_WEIGHTS = [
    [120, -20, 20, 5, 5, 20, -20, 120],
    [-20, -40, -5, -5, -5, -5, -40, -20],
    [20, -5, 15, 3, 3, 15, -5, 20],
    [5, -5, 3, 3, 3, 3, -5, 5],
    [5, -5, 3, 3, 3, 3, -5, 5],
    [20, -5, 15, 3, 3, 15, -5, 20],
    [-20, -40, -5, -5, -5, -5, -40, -20],
    [120, -20, 20, 5, 5, 20, -20, 120]
  ];
  function othelloEmpty() {
    var b = [];
    for (var r = 0; r < 8; r++) b.push(new Array(8).fill(0));
    b[3][3] = 2; b[3][4] = 1; b[4][3] = 1; b[4][4] = 2;
    return b;
  }
  function othelloFlips(board, r, c, player) {
    if (board[r][c]) return [];
    var opp = player === 1 ? 2 : 1;
    var flips = [];
    for (var dr = -1; dr <= 1; dr++) {
      for (var dc = -1; dc <= 1; dc++) {
        if (!dr && !dc) continue;
        var line = [], nr = r + dr, nc = c + dc;
        while (nr >= 0 && nr < 8 && nc >= 0 && nc < 8 && board[nr][nc] === opp) {
          line.push([nr, nc]); nr += dr; nc += dc;
        }
        if (line.length && nr >= 0 && nr < 8 && nc >= 0 && nc < 8 && board[nr][nc] === player) {
          flips = flips.concat(line);
        }
      }
    }
    return flips;
  }
  function othelloMoves(board, player) {
    var moves = [];
    for (var r = 0; r < 8; r++) {
      for (var c = 0; c < 8; c++) {
        var flips = othelloFlips(board, r, c, player);
        if (flips.length) moves.push({ r: r, c: c, flips: flips });
      }
    }
    return moves;
  }
  function othelloApply(board, move, player) {
    var next = board.map(function (row) { return row.slice(); });
    next[move.r][move.c] = player;
    move.flips.forEach(function (f) { next[f[0]][f[1]] = player; });
    return next;
  }
  function othelloEvaluate(board, player) {
    var opp = player === 1 ? 2 : 1;
    var score = 0, mine = 0, theirs = 0;
    for (var r = 0; r < 8; r++) {
      for (var c = 0; c < 8; c++) {
        if (board[r][c] === player) { score += OTHELLO_WEIGHTS[r][c]; mine++; }
        else if (board[r][c] === opp) { score -= OTHELLO_WEIGHTS[r][c]; theirs++; }
      }
    }
    var mobility = othelloMoves(board, player).length - othelloMoves(board, opp).length;
    var empties = 64 - mine - theirs;
    if (empties < 10) score += (mine - theirs) * 12;
    return score + mobility * 8;
  }
  function othelloMinimax(board, depth, alpha, beta, player, aiPlayer) {
    var moves = othelloMoves(board, player);
    var opp = player === 1 ? 2 : 1;
    if (depth === 0 || (!moves.length && !othelloMoves(board, opp).length)) {
      return { score: othelloEvaluate(board, aiPlayer) };
    }
    if (!moves.length) return othelloMinimax(board, depth - 1, alpha, beta, opp, aiPlayer);
    var maximizing = (player === aiPlayer);
    var best = maximizing ? -Infinity : Infinity;
    var bestMove = moves[0];
    for (var i = 0; i < moves.length; i++) {
      var next = othelloApply(board, moves[i], player);
      var res = othelloMinimax(next, depth - 1, alpha, beta, opp, aiPlayer);
      if (maximizing ? (res.score > best) : (res.score < best)) {
        best = res.score; bestMove = moves[i];
      }
      if (maximizing) alpha = Math.max(alpha, best); else beta = Math.min(beta, best);
      if (alpha >= beta) break;
    }
    return { score: best, move: bestMove };
  }

  /* ================================================================== */
  /* 7. Per-window context: animation loops + timers, cleaned on close   */
  /* ================================================================== */

  function makeContext(win) {
    var ctx = {
      win: win,
      closed: false,
      loops: {},       /* name -> {raf, running} */
      timers: [],
      toastEl: null,
      toastTimer: null,
      activeTab: null,
      tabState: {}
    };
    ctx.startLoop = function (name, fn) {
      ctx.stopLoop(name);
      var entry = { raf: 0, running: true };
      ctx.loops[name] = entry;
      var last = 0;
      function frame(ts) {
        if (!entry.running || ctx.closed) return;
        var dt = last ? Math.min(100, ts - last) : 16;
        last = ts;
        try { fn(dt, ts); } catch (e) { entry.running = false; return; }
        if (entry.running && !ctx.closed) {
          entry.raf = requestAnimationFrame(frame);
        }
      }
      if (typeof requestAnimationFrame !== 'undefined') {
        entry.raf = requestAnimationFrame(frame);
      }
      return entry;
    };
    ctx.stopLoop = function (name) {
      var entry = ctx.loops[name];
      if (entry) {
        entry.running = false;
        if (entry.raf && typeof cancelAnimationFrame !== 'undefined') {
          cancelAnimationFrame(entry.raf);
        }
        delete ctx.loops[name];
      }
    };
    ctx.stopAllLoops = function () {
      Object.keys(ctx.loops).forEach(function (name) { ctx.stopLoop(name); });
    };
    ctx.later = function (fn, ms) {
      var id = setTimeout(function () {
        if (!ctx.closed) fn();
      }, ms);
      ctx.timers.push(id);
      return id;
    };
    ctx.every = function (fn, ms) {
      var id = setInterval(function () {
        if (!ctx.closed) fn();
      }, ms);
      ctx.timers.push(id);
      return id;
    };
    ctx.cleanup = function () {
      ctx.closed = true;
      ctx.stopAllLoops();
      ctx.timers.forEach(function (id) {
        clearTimeout(id); clearInterval(id);
      });
      ctx.timers = [];
      if (ctx.toastTimer) clearTimeout(ctx.toastTimer);
    };
    if (win && typeof win.onClose === 'function') {
      try { win.onClose(function () { ctx.cleanup(); }); } catch (e) { /* ignore */ }
    }
    return ctx;
  }

  /* ================================================================== */
  /* 8. Tab 1 — 總覽 dashboard                                            */
  /* ================================================================== */

  function tabOverview(ctx, root) {
    h('h2', 'ailab-h', '🤖 AI 實驗室總覽', root);
    h('p', 'ailab-sub',
      '神經網路、演化算法、強化學習、經典 ML、NLP、電腦視覺與遊戲 AI 的互動實驗台。' +
      '每個分頁都會優先呼叫對應的 KOS.ai.* 模組；模組未載入時顯示提示並改用內建教學引擎，' +
      '標示「示意/教學」者為概念演示、非生產級模型。', root);

    var summary = experimentSummary();
    var statCard = card(root, '實驗紀錄摘要');
    var stats = statRow(statCard, [
      { key: 'total', label: '累計實驗次數', value: String(summary.total) },
      { key: 'modules', label: '涵蓋模組數', value: String(Object.keys(summary.byModule).length) },
      { key: 'last', label: '最近一次實驗', value: summary.last ? summary.last.module : '尚無' },
      { key: 'loaded', label: '已載入模組', value: '' }
    ]);
    var status = moduleStatus();
    stats.loaded.textContent =
      status.filter(function (s) { return s.present; }).length + ' / ' + status.length;
    if (summary.last) {
      h('p', 'ailab-kv', '最近實驗：' + summary.last.module + ' · ' +
        timeStr(summary.last.time) + ' · ' +
        Object.keys(summary.last.metrics).map(function (k) {
          return k + '=' + fmt(summary.last.metrics[k]);
        }).join('，'), statCard);
    }
    var row = h('div', 'ailab-row', null, statCard);
    btn('📋 查看實驗紀錄', row, function () { ctx.switchTab('experiments'); }, 'ghost');
    btn('🧠 開始神經網路實驗', row, function () { ctx.switchTab('nn'); });

    var gridCard = card(root, '模組狀態');
    var grid = h('div', 'ailab-grid', null, gridCard);
    var tabForModule = {
      NN: 'nn', CNN: 'cnn', RNN: 'rnn', GA: 'ga', RL: 'rl',
      ML: 'ml', NLP: 'nlp', CV: 'cv', Games: 'games'
    };
    status.forEach(function (s) {
      var c = h('div', 'ailab-card', null, grid);
      c.style.margin = '0';
      var title = h('h3', null, s.icon + ' ' + s.name, c);
      h('span', 'ailab-badge ' + (s.present ? 'ok' : 'miss'),
        s.present ? '已載入' : '未載入', title);
      h('p', 'ailab-sub', 'KOS.ai.' + s.key + ' — ' + s.desc, c);
      if (s.present && s.fns.length) {
        h('p', 'ailab-mono', s.fns.slice(0, 8).join(', ') +
          (s.fns.length > 8 ? ' …' : ''), c);
      } else if (!s.present) {
        h('p', 'ailab-kv', '模組載入中/未載入：分頁將使用內建教學引擎示意。', c);
      }
      btn('開啟實驗 →', c, function () { ctx.switchTab(tabForModule[s.key]); }, 'ghost small');
    });

    var guide = card(root, '使用指南');
    [
      '🧠 神經網路：調整學習率/隱藏層/啟動函數，即時看決策邊界與損失曲線；下方可手寫數字辨識。',
      '🧬 演化算法：演化小車在地形上競速、TSP 旅行商路徑最佳化，觀察適應度爬升。',
      '🎮 強化學習：GridWorld 的 Q 值熱力圖與策略箭頭；CartPole 平衡桿訓練。',
      '💬 NLP：TF-IDF 搜尋、情緒分析、Markov 聊天機器人與中文斷詞。',
      '♟️ 遊戲 AI：與 Minimax（α-β 剪枝）AI 對弈四子棋與黑白棋。',
      '📋 每次訓練/對弈都會自動寫入實驗紀錄（' + EXP_FILE + '），可匯出 JSON 比較。'
    ].forEach(function (line) {
      h('p', 'ailab-kv', line, guide).style.margin = '4px 0';
    });
  }

  /* ================================================================== */
  /* 9. Tab 2 — 神經網路 playground + 手寫數字 + 網路圖                   */
  /* ================================================================== */

  function tabNN(ctx, root) {
    h('h2', 'ailab-h', '🧠 神經網路', root);
    h('p', 'ailab-sub', '即時訓練 MLP 分類 2D 資料，觀察決策邊界、損失曲線與權重；' +
      '下方手寫數字辨識器會在開啟時訓練（或呼叫 KOS.ai.NN）並快取。', root);
    moduleNote(root, 'NN');

    /* ---- Playground ---- */
    var play = card(root, '決策邊界 Playground');
    var controls = h('div', 'ailab-row', null, play);
    var datasetSel = select(controls, '資料集', [
      { value: 'xor', label: 'XOR' },
      { value: 'circle', label: '同心圓 Circle' },
      { value: 'moons', label: '雙月 Moons' },
      { value: 'spiral', label: '螺旋 Spiral' },
      { value: 'blobs', label: '雙群 Blobs' }
    ], 'xor', function () { resetNet(); });
    var actSel = select(controls, '啟動函數', [
      { value: 'tanh', label: 'tanh' },
      { value: 'sigmoid', label: 'sigmoid' },
      { value: 'relu', label: 'ReLU' },
      { value: 'leaky', label: 'Leaky ReLU' }
    ], 'tanh', function () { resetNet(); });
    var lrSlider = slider(controls, '學習率', 0.005, 0.5, 0.005, 0.08,
      function (v) { return v.toFixed(3); });
    var hiddenSlider = slider(controls, '隱藏神經元（每層）', 2, 16, 1, 8,
      function (v) { return String(Math.round(v)); }, function () { resetNet(); });
    var layersSlider = slider(controls, '隱藏層數', 1, 3, 1, 2,
      function (v) { return String(Math.round(v)); }, function () { resetNet(); });
    var noiseSlider = slider(controls, '資料雜訊', 0, 0.25, 0.01, 0.03,
      function (v) { return v.toFixed(2); }, function () { regenData(); });
    var speedSlider = slider(controls, '每幀訓練步數', 1, 60, 1, 12,
      function (v) { return String(Math.round(v)); });

    var btnRow = h('div', 'ailab-row', null, play);
    btnRow.style.margin = '10px 0';
    var trainBtn = btn('▶ 開始訓練', btnRow, function () { toggleTrain(); });
    btn('⏭ 單步 50 次', btnRow, function () { trainSteps(50); redrawAll(); }, 'ghost');
    btn('↺ 重置網路', btnRow, function () { resetNet(); }, 'ghost');
    btn('🎲 重新產生資料', btnRow, function () { regenData(); }, 'ghost');
    btn('💾 記錄實驗', btnRow, function () {
      var e = logExperiment('神經網路', {
        dataset: datasetSel.get(), activation: actSel.get(),
        lr: lrSlider.get(), hidden: Math.round(hiddenSlider.get()),
        layers: Math.round(layersSlider.get())
      }, { loss: lastLoss, accuracy: lastAcc, epochs: epoch });
      toast(ctx, '已記錄實驗 ' + e.id);
    }, 'ghost');

    var canvasRow = h('div', 'ailab-row', null, play);
    canvasRow.style.alignItems = 'flex-start';
    var boundary = makeCanvas(canvasRow, 340, 340);
    var rightCol = h('div', 'ailab-col', null, canvasRow);
    var lossCanvas = makeCanvas(rightCol, 340, 150);
    var diagram = makeCanvas(rightCol, 340, 170);
    var stats = statRow(play, [
      { key: 'epoch', label: 'Epoch（批次）' },
      { key: 'loss', label: '損失 Loss' },
      { key: 'acc', label: '訓練準確率' },
      { key: 'arch', label: '架構' }
    ]);

    var rng = makeRng(12345);
    var data = [], net = null, training = false;
    var epoch = 0, lastLoss = NaN, lastAcc = NaN, lossHistory = [], accHistory = [];

    function archSizes() {
      var sizes = [2];
      for (var i = 0; i < Math.round(layersSlider.get()); i++) {
        sizes.push(Math.round(hiddenSlider.get()));
      }
      sizes.push(1);
      return sizes;
    }
    function regenData() {
      data = makeDataset(datasetSel.get(), 220, noiseSlider.get(), rng);
      redrawAll();
    }
    function resetNet() {
      training = false;
      trainBtn.textContent = '▶ 開始訓練';
      ctx.stopLoop('nn-train');
      net = new MLP(archSizes(), actSel.get(), rng);
      epoch = 0; lossHistory = []; accHistory = [];
      lastLoss = NaN; lastAcc = NaN;
      if (!data.length) regenData(); else redrawAll();
    }
    function evaluate() {
      var correct = 0;
      data.forEach(function (p) {
        var out = net.predict([p.x, p.y])[0];
        var pred = out > 0.5 ? 1 : 0;
        if (pred === p.label) correct++;
      });
      return data.length ? correct / data.length : 0;
    }
    function trainSteps(steps) {
      if (!net || !data.length) return;
      var totalLoss = 0;
      for (var s = 0; s < steps; s++) {
        var batchLoss = 0;
        for (var i = 0; i < data.length; i++) {
          var p = data[Math.floor(rng() * data.length)];
          batchLoss += net.trainStep([p.x, p.y], [p.label], lrSlider.get(), false);
        }
        totalLoss = batchLoss / data.length;
        epoch++;
      }
      lastLoss = totalLoss;
      lastAcc = evaluate();
      lossHistory.push(lastLoss);
      accHistory.push(lastAcc);
      if (lossHistory.length > 400) { lossHistory.shift(); accHistory.shift(); }
    }
    function drawBoundary() {
      var g = boundary.getContext('2d');
      var W = boundary.width, H = boundary.height, cell = 6;
      for (var py = 0; py < H; py += cell) {
        for (var px = 0; px < W; px += cell) {
          var x = (px / W) * 2.3 - 1.15;
          var y = 1.15 - (py / H) * 2.3;
          var out = clamp(net.predict([x, y])[0], 0, 1);
          var r = Math.round(lerp(219, 254, out));
          var gg = Math.round(lerp(234, 226, out));
          var b = Math.round(lerp(254, 226, out));
          g.fillStyle = 'rgb(' + r + ',' + gg + ',' + b + ')';
          g.fillRect(px, py, cell, cell);
        }
      }
      g.strokeStyle = 'rgba(90,106,130,.35)';
      g.beginPath();
      g.moveTo(W / 2, 0); g.lineTo(W / 2, H);
      g.moveTo(0, H / 2); g.lineTo(W, H / 2);
      g.stroke();
      data.forEach(function (p) {
        var cx = ((p.x + 1.15) / 2.3) * W;
        var cy = ((1.15 - p.y) / 2.3) * H;
        g.beginPath();
        g.arc(cx, cy, 4, 0, Math.PI * 2);
        g.fillStyle = p.label ? '#e23b3b' : '#2f6bff';
        g.fill();
        g.strokeStyle = '#fff'; g.lineWidth = 1.2; g.stroke();
      });
      g.fillStyle = '#33415c'; g.font = '11px sans-serif';
      g.fillText('紅=類別1　藍=類別0　背景=預測機率', 8, 16);
    }
    function drawDiagram() {
      var g = diagram.getContext('2d');
      var W = diagram.width, H = diagram.height;
      g.clearRect(0, 0, W, H);
      g.fillStyle = '#fbfcfe'; g.fillRect(0, 0, W, H);
      if (!net) return;
      var sizes = net.sizes;
      var positions = sizes.map(function (n, l) {
        var x = 36 + (l / Math.max(1, sizes.length - 1)) * (W - 72);
        var col = [];
        for (var i = 0; i < n; i++) {
          var y = n === 1 ? H / 2 : 24 + (i / (n - 1)) * (H - 48);
          col.push([x, y]);
        }
        return col;
      });
      for (var l = 0; l < net.W.length; l++) {
        for (var i = 0; i < net.W[l].length; i++) {
          for (var j = 0; j < net.W[l][i].length; j++) {
            var w = net.W[l][i][j];
            g.strokeStyle = w >= 0
              ? 'rgba(226,59,59,' + clamp(Math.abs(w) / 3, 0.06, 0.85) + ')'
              : 'rgba(47,107,255,' + clamp(Math.abs(w) / 3, 0.06, 0.85) + ')';
            g.lineWidth = clamp(Math.abs(w), 0.4, 3);
            g.beginPath();
            g.moveTo(positions[l][j][0], positions[l][j][1]);
            g.lineTo(positions[l + 1][i][0], positions[l + 1][i][1]);
            g.stroke();
          }
        }
      }
      g.lineWidth = 1;
      positions.forEach(function (col, li) {
        col.forEach(function (pos) {
          g.beginPath();
          g.arc(pos[0], pos[1], 9, 0, Math.PI * 2);
          g.fillStyle = li === 0 ? '#dbeafe' : (li === positions.length - 1 ? '#fee2e2' : '#fef3c7');
          g.fill();
          g.strokeStyle = '#64748b'; g.stroke();
        });
      });
      g.fillStyle = '#5a6a82'; g.font = '10px sans-serif';
      g.fillText('網路圖：紅=正權重 藍=負權重 粗細=|w|', 8, 12);
    }
    function redrawAll() {
      if (!net) return;
      drawBoundary();
      drawLineChart(lossCanvas, [
        { label: 'Loss', data: lossHistory, color: '#e23b3b' },
        { label: 'Accuracy', data: accHistory, color: '#1c9e5a' }
      ], { xLabel: 'epoch →' });
      drawDiagram();
      stats.epoch.textContent = String(epoch);
      stats.loss.textContent = fmt(lastLoss, 4);
      stats.acc.textContent = pct(lastAcc);
      stats.arch.textContent = net.sizes.join('→');
    }
    function toggleTrain() {
      training = !training;
      trainBtn.textContent = training ? '⏸ 暫停' : '▶ 開始訓練';
      if (training) {
        ctx.startLoop('nn-train', function () {
          trainSteps(Math.round(speedSlider.get()));
          redrawAll();
          if (lastAcc >= 0.995 && epoch > 30) {
            toggleTrain();
            toast(ctx, '🎉 準確率達 ' + pct(lastAcc) + '，自動暫停');
            logExperiment('神經網路', {
              dataset: datasetSel.get(), activation: actSel.get(), lr: lrSlider.get()
            }, { loss: lastLoss, accuracy: lastAcc, epochs: epoch }, '自動完成');
          }
        });
      } else {
        ctx.stopLoop('nn-train');
      }
    }
    regenData();
    resetNet();

    /* ---- 手寫數字辨識 ---- */
    var digitCard = card(root, '手寫數字辨識', '示意/教學', 'demo');
    h('p', 'ailab-sub', '在左側畫布寫一個 0–9 數字，辨識器會即時輸出各類別機率。' +
      '內建模型以合成字形訓練（非 MNIST），寫法差異大時可能誤判。', digitCard);
    var digitRow = h('div', 'ailab-row', null, digitCard);
    digitRow.style.alignItems = 'flex-start';
    var drawCanvas = makeCanvas(digitRow, 224, 224);
    drawCanvas.style.cursor = 'crosshair';
    drawCanvas.style.touchAction = 'none';
    var digitRight = h('div', 'ailab-col', null, digitRow);
    digitRight.style.flex = '1';
    digitRight.style.minWidth = '240px';
    var digitStatus = h('p', 'ailab-kv', '辨識器準備中…', digitRight);
    var barsBox = h('div', null, null, digitRight);
    var digitBtns = h('div', 'ailab-row', null, digitRight);
    btn('🧹 清除畫布', digitBtns, function () { clearDraw(); }, 'ghost');
    btn('✍️ 範例數字', digitBtns, function () { drawExample(); }, 'ghost');
    var preview = makeCanvas(digitRight, 84, 84);
    h('span', 'ailab-label', '縮小至 14×14 的模型輸入', digitRight);

    var dctx = drawCanvas.getContext('2d');
    var drawing = false, lastPos = null, recognizer = null;
    function clearDraw() {
      dctx.fillStyle = '#fff';
      dctx.fillRect(0, 0, drawCanvas.width, drawCanvas.height);
      predictDigit();
    }
    function canvasPos(ev) {
      var rect = drawCanvas.getBoundingClientRect();
      var cx = (ev.touches && ev.touches[0]) ? ev.touches[0].clientX : ev.clientX;
      var cy = (ev.touches && ev.touches[0]) ? ev.touches[0].clientY : ev.clientY;
      return {
        x: (cx - rect.left) * (drawCanvas.width / rect.width),
        y: (cy - rect.top) * (drawCanvas.height / rect.height)
      };
    }
    function strokeTo(pos) {
      dctx.strokeStyle = '#111827';
      dctx.lineWidth = 16;
      dctx.lineCap = 'round';
      dctx.lineJoin = 'round';
      dctx.beginPath();
      dctx.moveTo(lastPos.x, lastPos.y);
      dctx.lineTo(pos.x, pos.y);
      dctx.stroke();
      lastPos = pos;
    }
    drawCanvas.addEventListener('pointerdown', function (ev) {
      drawing = true; lastPos = canvasPos(ev); strokeTo(lastPos);
      drawCanvas.setPointerCapture && ev.pointerId !== undefined &&
        drawCanvas.setPointerCapture(ev.pointerId);
    });
    drawCanvas.addEventListener('pointermove', function (ev) {
      if (drawing) { strokeTo(canvasPos(ev)); predictDigit(); }
    });
    ['pointerup', 'pointerleave', 'pointercancel'].forEach(function (name) {
      drawCanvas.addEventListener(name, function () {
        if (drawing) { drawing = false; predictDigit(true); }
      });
    });
    function extractInput() {
      var img = dctx.getImageData(0, 0, drawCanvas.width, drawCanvas.height);
      var size = 14, cell = drawCanvas.width / size;
      var out = new Array(size * size).fill(0);
      var ink = 0;
      for (var y = 0; y < size; y++) {
        for (var x = 0; x < size; x++) {
          var sum = 0, count = 0;
          for (var py = 0; py < cell; py += 2) {
            for (var px = 0; px < cell; px += 2) {
              var sx = Math.floor(x * cell + px), sy = Math.floor(y * cell + py);
              var idx = (sy * drawCanvas.width + sx) * 4;
              sum += 1 - img.data[idx] / 255;
              count++;
            }
          }
          out[y * size + x] = clamp(sum / count * 1.6, 0, 1);
          ink += out[y * size + x];
        }
      }
      return { input: out, ink: ink };
    }
    function predictDigit(logIt) {
      var ext = extractInput();
      var pg = preview.getContext('2d');
      var cell = preview.width / 14;
      for (var y = 0; y < 14; y++) {
        for (var x = 0; x < 14; x++) {
          var v = Math.round(255 - ext.input[y * 14 + x] * 255);
          pg.fillStyle = 'rgb(' + v + ',' + v + ',' + v + ')';
          pg.fillRect(x * cell, y * cell, cell, cell);
        }
      }
      if (!recognizer) {
        drawBars(barsBox, '0123456789'.split(''), new Array(10).fill(0), -1);
        return;
      }
      if (ext.ink < 0.5) {
        drawBars(barsBox, '0123456789'.split(''), new Array(10).fill(0), -1);
        digitStatus.textContent = '辨識器就緒（' + recognizer.source + '）— 請寫一個數字';
        return;
      }
      try {
        var probs = recognizer.predict(ext.input);
        var best = argmax(probs);
        drawBars(barsBox, '0123456789'.split(''), probs, best);
        digitStatus.textContent = '預測：' + best + '（信心 ' + pct(probs[best]) +
          '）· 來源：' + recognizer.source;
        if (logIt) {
          logExperiment('手寫數字', {}, { prediction: best, confidence: probs[best] });
        }
      } catch (e) {
        digitStatus.textContent = '辨識失敗：' + e.message + '（改用內建模型重試中）';
        recognizer = null;
        trainLocalDigitRecognizer(null, function (m) {
          recognizer = m; predictDigit();
        });
      }
    }
    function drawExample() {
      clearDraw();
      var digit = Math.floor(Math.random() * 10);
      var img = glyphSample(digit, makeRng(Date.now() % 100000));
      var cell = drawCanvas.width / 14;
      for (var y = 0; y < 14; y++) {
        for (var x = 0; x < 14; x++) {
          var v = Math.round(255 - img[y * 14 + x] * 255);
          dctx.fillStyle = 'rgb(' + v + ',' + v + ',' + v + ')';
          dctx.fillRect(x * cell, y * cell, cell + 1, cell + 1);
        }
      }
      predictDigit(true);
      toast(ctx, '範例數字是 ' + digit + '，看辨識器猜對沒');
    }
    clearDraw();
    digitStatus.textContent = '辨識器訓練中…（合成字形，約需數秒）';
    getDigitRecognizer(function (progress, acc) {
      digitStatus.textContent = '辨識器訓練中… ' + Math.round(progress * 100) +
        '%（驗證準確率 ' + pct(acc) + '）';
    }, function (model) {
      recognizer = model;
      digitStatus.textContent = '辨識器就緒（' + model.source +
        (model.accuracy ? '，準確率 ' + pct(model.accuracy) : '') + '）— 請寫一個數字';
      predictDigit();
    });
  }

  /* ================================================================== */
  /* 10. Tab 3 — CNN 卷積核 playground                                   */
  /* ================================================================== */

  function tabCNN(ctx, root) {
    h('h2', 'ailab-h', '🖼️ 卷積神經網路 CNN', root);
    h('p', 'ailab-sub', '在產生的測試圖上套用 3×3 卷積核，觀察特徵圖（feature maps）、' +
      'ReLU 與最大池化如何逐層萃取形狀。', root);
    moduleNote(root, 'CNN');

    var cardEl = card(root, '卷積核 Playground', '示意/教學', 'demo');
    var controls = h('div', 'ailab-row', null, cardEl);
    var sceneSel = select(controls, '測試圖', [
      { value: 'shapes', label: '幾何圖形' },
      { value: 'gradient', label: '漸層' },
      { value: 'checker', label: '棋盤格' }
    ], 'shapes', function () { regen(); });
    var kernelSel = select(controls, '卷積核', Object.keys(KERNELS).map(function (k) {
      return { value: k, label: KERNELS[k].name };
    }), 'edge', function () { syncKernelInputs(); apply(); });
    var reluBox = checkbox(controls, 'ReLU', true, function () { apply(); });
    var poolBox = checkbox(controls, '2×2 最大池化', false, function () { apply(); });
    btn('🎲 換一張圖', controls, function () { seed += 1; regen(); }, 'ghost');

    var kernelGrid = h('div', null, null, cardEl);
    kernelGrid.style.display = 'inline-grid';
    kernelGrid.style.gridTemplateColumns = 'repeat(3, 56px)';
    kernelGrid.style.gap = '4px';
    kernelGrid.style.margin = '10px 0';
    var kernelInputs = [];
    for (var ki = 0; ki < 9; ki++) {
      var inp = h('input', 'ailab-input', null, kernelGrid);
      inp.type = 'number'; inp.step = '0.5';
      inp.style.textAlign = 'center';
      inp.addEventListener('input', function () { apply(); });
      kernelInputs.push(inp);
    }
    h('span', 'ailab-label', '　← 可直接編輯 3×3 卷積核數值', cardEl);

    var row = h('div', 'ailab-row', null, cardEl);
    row.style.alignItems = 'flex-start';
    var srcCol = h('div', 'ailab-col', null, row);
    h('span', 'ailab-label', '輸入影像 160×120', srcCol);
    var srcCanvas = makeCanvas(srcCol, 320, 240);
    srcCanvas.style.imageRendering = 'pixelated';
    var dstCol = h('div', 'ailab-col', null, row);
    h('span', 'ailab-label', '卷積輸出（特徵圖）', dstCol);
    var dstCanvas = makeCanvas(dstCol, 320, 240);
    dstCanvas.style.imageRendering = 'pixelated';
    var cnnStats = statRow(cardEl, [
      { key: 'kernel', label: '目前卷積核' },
      { key: 'out', label: '輸出尺寸' },
      { key: 'mean', label: '輸出平均值' },
      { key: 'source', label: '運算來源' }
    ]);

    var seed = 7;
    var scene = null;
    function syncKernelInputs() {
      var k = KERNELS[kernelSel.get()].k;
      kernelInputs.forEach(function (inp, i) { inp.value = k[i]; });
    }
    function currentKernel() {
      return kernelInputs.map(function (inp) {
        var v = parseFloat(inp.value);
        return isFinite(v) ? v : 0;
      });
    }
    function apply() {
      if (!scene) return;
      var kernel = currentKernel();
      var preset = KERNELS[kernelSel.get()];
      var out = null, source = '內建教學引擎';
      var res = tryMod('CNN', ['conv2d', 'convolve', 'applyKernel'], [scene, kernel]);
      if (res.ok && res.value && res.value.data && res.value.w) {
        out = res.value; source = 'KOS.ai.CNN.' + res.name;
      } else {
        out = convGray(scene, kernel, null, preset.offset || 0);
        if (preset.abs) {
          var signed = convGray(scene, kernel, 1, 128);
          for (var i = 0; i < signed.data.length; i++) {
            signed.data[i] = clamp(Math.abs(signed.data[i] - 128) * 2, 0, 255);
          }
          out = signed;
        }
      }
      if (reluBox.get() && !preset.abs) {
        var copy = new Float32Array(out.data.length);
        for (var j = 0; j < out.data.length; j++) copy[j] = Math.max(0, out.data[j] - 0);
        out = { w: out.w, h: out.h, data: copy };
      }
      if (poolBox.get()) out = maxPool(out, 2);
      drawGray(srcCanvas, scene);
      srcCanvas.style.width = '320px'; srcCanvas.style.height = '240px';
      drawGray(dstCanvas, out);
      dstCanvas.style.width = '320px'; dstCanvas.style.height = '240px';
      var mean = 0;
      for (var m = 0; m < out.data.length; m++) mean += out.data[m];
      mean /= Math.max(1, out.data.length);
      cnnStats.kernel.textContent = preset.name;
      cnnStats.out.textContent = out.w + '×' + out.h;
      cnnStats.mean.textContent = fmt(mean, 1);
      cnnStats.source.textContent = source;
    }
    function regen() {
      scene = generateScene(160, 120, seed, sceneSel.get());
      apply();
    }
    syncKernelInputs();
    regen();

    var mapsCard = card(root, '多通道特徵圖總覽');
    h('p', 'ailab-sub', '同一個輸入同時通過 6 種卷積核——這就是 CNN 第一層在做的事：' +
      '每個通道偵測一種局部圖案（邊、角、紋理）。', mapsCard);
    var mapsRow = h('div', 'ailab-row', null, mapsCard);
    mapsRow.style.alignItems = 'flex-start';
    ['sobelX', 'sobelY', 'edge', 'sharpen', 'gaussian', 'emboss'].forEach(function (key) {
      var col = h('div', 'ailab-col', null, mapsRow);
      h('span', 'ailab-label', KERNELS[key].name, col);
      var c = makeCanvas(col, 160, 120);
      c.style.imageRendering = 'pixelated';
      c.dataset.kernel = key;
      col._canvas = c;
    });
    function refreshMaps() {
      if (!scene) return;
      Array.prototype.forEach.call(mapsRow.children, function (col) {
        var c = col._canvas;
        if (!c) return;
        var preset = KERNELS[c.dataset.kernel];
        var out = convGray(scene, preset.k, null, preset.offset || 0);
        if (preset.abs) {
          var signed = convGray(scene, preset.k, 1, 128);
          for (var i = 0; i < signed.data.length; i++) {
            signed.data[i] = clamp(Math.abs(signed.data[i] - 128) * 2, 0, 255);
          }
          out = signed;
        }
        drawGray(c, out);
        c.style.width = '160px'; c.style.height = '120px';
      });
    }
    btn('🔄 更新特徵圖', mapsCard, function () {
      refreshMaps();
      logExperiment('CNN', { scene: sceneSel.get(), kernel: kernelSel.get() },
        { channels: 6 });
      toast(ctx, '特徵圖已更新');
    }, 'ghost');
    refreshMaps();
    var origRegen = regen;
    regen = function () { origRegen(); refreshMaps(); };
  }

  /* ================================================================== */
  /* 11. Tab 4 — RNN 字元級語言模型                                      */
  /* ================================================================== */

  var CORPORA = {
    poetry: {
      name: '中文短詩（自撰）',
      text: '山風吹過松林，月光落在湖面。' +
        '小船輕輕搖晃，漁火一點一點亮起。' +
        '春雨洗淨石階，花香漫過小巷。' +
        '秋葉飄落庭院，雁群飛向南方。' +
        '清晨的霧氣散開，遠山露出青色的臉。' +
        '夜裡星星眨眼，銀河靜靜流淌。' +
        '風把雲吹成馬，雨把田澆成鏡。' +
        '月亮升起的時候，村莊安靜下來。' +
        '山風吹過竹林，溪水唱著歌。' +
        '春天的花開了，蜜蜂忙著採蜜。'
    },
    story: {
      name: '童話片段（自撰）',
      text: '從前有一隻小兔子，住在森林邊的小木屋裡。' +
        '每天早上，小兔子都會去河邊喝水，然後到草地上玩耍。' +
        '有一天，小兔子遇到了一隻迷路的小鳥。' +
        '小兔子說：「不要怕，我帶你回家。」' +
        '他們走過高高的山，穿過深深的谷，終於找到了小鳥的家。' +
        '小鳥的媽媽非常感謝小兔子，送給他一籃子胡蘿蔔。' +
        '從那天起，小兔子和小鳥成了最好的朋友。' +
        '每天早上，他們一起去河邊喝水，一起到草地上玩耍。'
    },
    code: {
      name: '程式碼片段',
      text: 'function add(a, b) { return a + b; }\n' +
        'function mul(a, b) { return a * b; }\n' +
        'var total = 0;\nfor (var i = 0; i < 10; i++) { total += i; }\n' +
        'if (total > 40) { print(total); } else { print("small"); }\n' +
        'function square(x) { return x * x; }\n' +
        'var list = [1, 2, 3, 4, 5];\n' +
        'for (var j = 0; j < list.length; j++) { print(square(list[j])); }\n'
    },
    english: {
      name: 'English pangrams',
      text: 'the quick brown fox jumps over the lazy dog. ' +
        'pack my box with five dozen liquor jugs. ' +
        'how vexingly quick daft zebras jump. ' +
        'the five boxing wizards jump quickly. ' +
        'sphinx of black quartz judge my vow. ' +
        'the quick brown fox jumps over the lazy dog again. ' +
        'jack amazed a few girls by dropping the antique vase. '
    }
  };

  /* Tiny Elman RNN over characters, truncated BPTT. Teaching scale. */
  function CharRNN(text, hiddenSize, rng) {
    this.chars = [];
    var seen = {};
    for (var i = 0; i < text.length; i++) {
      if (!seen[text[i]]) { seen[text[i]] = 1; this.chars.push(text[i]); }
    }
    this.index = {};
    var self = this;
    this.chars.forEach(function (c, idx) { self.index[c] = idx; });
    this.data = [];
    for (i = 0; i < text.length; i++) this.data.push(this.index[text[i]]);
    this.V = this.chars.length;
    this.H = hiddenSize || 32;
    this.rng = rng || Math.random;
    function mat(rows, cols, scale) {
      var m = [];
      for (var r = 0; r < rows; r++) {
        var row = [];
        for (var c = 0; c < cols; c++) row.push(gauss(self.rng) * scale);
        m.push(row);
      }
      return m;
    }
    this.Wxh = mat(this.H, this.V, 0.08);
    this.Whh = mat(this.H, this.H, 0.08);
    this.Why = mat(this.V, this.H, 0.08);
    this.bh = new Array(this.H).fill(0);
    this.by = new Array(this.V).fill(0);
    this.pos = 0;
    this.hPrev = new Array(this.H).fill(0);
  }
  CharRNN.prototype.stepForward = function (idx, hPrev) {
    var h = new Array(this.H), i, j;
    for (i = 0; i < this.H; i++) {
      var s = this.bh[i] + this.Wxh[i][idx];
      for (j = 0; j < this.H; j++) s += this.Whh[i][j] * hPrev[j];
      h[i] = Math.tanh(s);
    }
    var logits = new Array(this.V);
    for (i = 0; i < this.V; i++) {
      var t = this.by[i];
      for (j = 0; j < this.H; j++) t += this.Why[i][j] * h[j];
      logits[i] = t;
    }
    return { h: h, logits: logits, probs: softmax(logits, 1) };
  };
  CharRNN.prototype.trainChunk = function (seqLen, lr) {
    var inputs = [], targets = [], i;
    for (i = 0; i < seqLen; i++) {
      inputs.push(this.data[(this.pos + i) % this.data.length]);
      targets.push(this.data[(this.pos + i + 1) % this.data.length]);
    }
    this.pos = (this.pos + seqLen) % this.data.length;
    /* Forward pass, cache states. */
    var hs = [this.hPrev], probsList = [], loss = 0;
    for (i = 0; i < seqLen; i++) {
      var step = this.stepForward(inputs[i], hs[i]);
      hs.push(step.h);
      probsList.push(step.probs);
      loss -= Math.log(Math.max(1e-12, step.probs[targets[i]]));
    }
    loss /= seqLen;
    /* Gradients (truncated BPTT over this chunk). */
    var dWxh = this.Wxh.map(function (r) { return new Array(r.length).fill(0); });
    var dWhh = this.Whh.map(function (r) { return new Array(r.length).fill(0); });
    var dWhy = this.Why.map(function (r) { return new Array(r.length).fill(0); });
    var dbh = new Array(this.H).fill(0), dby = new Array(this.V).fill(0);
    var dhNext = new Array(this.H).fill(0);
    var a, b;
    for (i = seqLen - 1; i >= 0; i--) {
      var dy = probsList[i].slice();
      dy[targets[i]] -= 1;
      var dh = dhNext.slice();
      for (a = 0; a < this.V; a++) {
        dby[a] += dy[a];
        for (b = 0; b < this.H; b++) {
          dWhy[a][b] += dy[a] * hs[i + 1][b];
          dh[b] += this.Why[a][b] * dy[a];
        }
      }
      var dhRaw = new Array(this.H);
      for (a = 0; a < this.H; a++) dhRaw[a] = dh[a] * (1 - hs[i + 1][a] * hs[i + 1][a]);
      dhNext = new Array(this.H).fill(0);
      for (a = 0; a < this.H; a++) {
        dbh[a] += dhRaw[a];
        dWxh[a][inputs[i]] += dhRaw[a];
        for (b = 0; b < this.H; b++) {
          dWhh[a][b] += dhRaw[a] * hs[i][b];
          dhNext[b] += this.Whh[a][b] * dhRaw[a];
        }
      }
    }
    /* Clip + SGD update. */
    var self = this;
    function applyGrad(W, dW) {
      for (var r = 0; r < W.length; r++) {
        for (var c = 0; c < W[r].length; c++) {
          var g = clamp(dW[r][c] / seqLen, -5, 5);
          W[r][c] -= lr * g;
        }
      }
    }
    applyGrad(this.Wxh, dWxh);
    applyGrad(this.Whh, dWhh);
    applyGrad(this.Why, dWhy);
    for (i = 0; i < this.H; i++) this.bh[i] -= lr * clamp(dbh[i] / seqLen, -5, 5);
    for (i = 0; i < this.V; i++) this.by[i] -= lr * clamp(dby[i] / seqLen, -5, 5);
    this.hPrev = hs[seqLen];
    void self;
    return loss;
  };
  CharRNN.prototype.generate = function (seedText, length, temperature, rng) {
    rng = rng || Math.random;
    var h = new Array(this.H).fill(0);
    var idx = Math.floor(rng() * this.V);
    var out = '';
    var seed = String(seedText || '');
    var i, step;
    for (i = 0; i < seed.length; i++) {
      if (this.index[seed[i]] !== undefined) {
        idx = this.index[seed[i]];
        step = this.stepForward(idx, h);
        h = step.h;
      }
    }
    out = seed;
    for (i = 0; i < length; i++) {
      step = this.stepForward(idx, h);
      h = step.h;
      var probs = softmax(step.logits, temperature);
      idx = sampleIndex(probs, rng);
      out += this.chars[idx];
    }
    return out;
  };

  function tabRNN(ctx, root) {
    h('h2', 'ailab-h', '📜 循環神經網路 RNN', root);
    h('p', 'ailab-sub', '字元級 Elman RNN（截斷 BPTT 訓練）：選語料、訓練、再用溫度參數' +
      '控制生成文字的隨機程度。模型很小，生成結果屬教學示意。', root);
    moduleNote(root, 'RNN');

    var cardEl = card(root, '訓練與生成', '示意/教學', 'demo');
    var controls = h('div', 'ailab-row', null, cardEl);
    var corpusSel = select(controls, '語料庫', Object.keys(CORPORA).map(function (k) {
      return { value: k, label: CORPORA[k].name };
    }), 'poetry', function () { resetModel(); });
    var hiddenSlider = slider(controls, '隱藏單元', 12, 64, 4, 32,
      function (v) { return String(Math.round(v)); }, function () { resetModel(); });
    var lrSlider = slider(controls, '學習率', 0.01, 0.3, 0.01, 0.1,
      function (v) { return v.toFixed(2); });
    var tempSlider = slider(controls, '生成溫度', 0.2, 1.8, 0.05, 0.8,
      function (v) { return v.toFixed(2); });
    var lenSlider = slider(controls, '生成長度（字元）', 20, 400, 10, 160,
      function (v) { return String(Math.round(v)); });

    var corpusPreview = h('p', 'ailab-mono', '', cardEl);
    corpusPreview.style.whiteSpace = 'pre-wrap';
    corpusPreview.style.maxHeight = '90px';
    corpusPreview.style.overflow = 'auto';
    corpusPreview.style.background = '#f7f9fc';
    corpusPreview.style.padding = '8px 10px';
    corpusPreview.style.borderRadius = '8px';

    var btnRow = h('div', 'ailab-row', null, cardEl);
    btnRow.style.margin = '10px 0';
    var trainBtn = btn('▶ 開始訓練', btnRow, function () { toggleTrain(); });
    btn('⏭ 訓練 200 步', btnRow, function () { trainSteps(200); }, 'ghost');
    btn('↺ 重置模型', btnRow, function () { resetModel(); }, 'ghost');
    var seedInput = textInput(btnRow, '生成種子文字', '例如：山風', 180);
    btn('✨ 生成文字', btnRow, function () { generate(); });

    var lossCanvas = makeCanvas(cardEl, 680, 170);
    var stats = statRow(cardEl, [
      { key: 'steps', label: '訓練步數' },
      { key: 'loss', label: '損失（每字元）' },
      { key: 'ppl', label: '困惑度 Perplexity' },
      { key: 'vocab', label: '字彙量' }
    ]);
    var outBox = h('div', 'ailab-card', null, cardEl);
    outBox.style.background = '#fbfcfe';
    h('h3', null, '生成結果', outBox);
    var outText = h('p', null, '（尚未生成）', outBox);
    outText.style.whiteSpace = 'pre-wrap';
    outText.style.lineHeight = '1.8';

    var rng = makeRng(98765);
    var model = null, training = false, steps = 0, lossHistory = [], lastLoss = NaN;

    function resetModel() {
      training = false;
      trainBtn.textContent = '▶ 開始訓練';
      ctx.stopLoop('rnn-train');
      var corpus = CORPORA[corpusSel.get()];
      corpusPreview.textContent = corpus.text;
      model = new CharRNN(corpus.text.repeat(3), Math.round(hiddenSlider.get()), rng);
      steps = 0; lossHistory = []; lastLoss = NaN;
      redraw();
    }
    function trainSteps(n) {
      if (!model) return;
      var res = tryMod('RNN', ['train'], [model, n]);
      void res; /* sibling shape unknown; local engine remains authoritative */
      var acc = 0;
      for (var i = 0; i < n; i++) acc += model.trainChunk(16, lrSlider.get());
      steps += n;
      lastLoss = acc / n;
      lossHistory.push(lastLoss);
      if (lossHistory.length > 300) lossHistory.shift();
      redraw();
    }
    function redraw() {
      drawLineChart(lossCanvas, [
        { label: 'Loss', data: lossHistory, color: '#8b5cf6' }
      ], { xLabel: '訓練批次 →', yLabel: 'loss' });
      stats.steps.textContent = String(steps);
      stats.loss.textContent = fmt(lastLoss, 3);
      stats.ppl.textContent = isFinite(lastLoss) ? fmt(Math.exp(lastLoss), 1) : '—';
      stats.vocab.textContent = model ? String(model.V) : '—';
    }
    function toggleTrain() {
      training = !training;
      trainBtn.textContent = training ? '⏸ 暫停' : '▶ 開始訓練';
      if (training) {
        ctx.startLoop('rnn-train', function () { trainSteps(6); });
      } else {
        ctx.stopLoop('rnn-train');
        logExperiment('RNN', {
          corpus: corpusSel.get(), hidden: Math.round(hiddenSlider.get()),
          lr: lrSlider.get()
        }, { loss: lastLoss, steps: steps });
        toast(ctx, '訓練暫停，已記錄實驗');
      }
    }
    function generate() {
      if (!model) return;
      var seed = seedInput.value.trim();
      var text = null;
      var res = tryMod('RNN', ['generate', 'sample'],
        [seed, Math.round(lenSlider.get()), tempSlider.get()]);
      if (res.ok && typeof res.value === 'string' && res.value.length > 4) {
        text = res.value;
      } else {
        text = model.generate(seed, Math.round(lenSlider.get()), tempSlider.get(), rng);
      }
      outText.textContent = text;
      logExperiment('RNN 生成', {
        corpus: corpusSel.get(), temperature: tempSlider.get(), seed: seed
      }, { loss: lastLoss, steps: steps, length: text.length });
    }
    resetModel();
  }

  /* ================================================================== */
  /* 12. Tab 5 — 演化算法：演化小車 + TSP                                 */
  /* ================================================================== */

  function terrainHeight(x, seed) {
    return Math.sin(x * 0.008 + seed) * 34 +
      Math.sin(x * 0.021 + seed * 2.1) * 18 +
      Math.sin(x * 0.055 + seed * 0.7) * 6;
  }
  function randomGenome(rng) {
    return {
      wheelR: [10 + rng() * 16, 10 + rng() * 16],
      motor: 0.6 + rng() * 1.4,
      bodyLen: 44 + rng() * 36,
      bodyH: 12 + rng() * 22,
      hue: Math.floor(rng() * 360)
    };
  }
  function mutateGenome(g, rng, rate) {
    function mut(v, scale, lo, hi) {
      return rng() < rate ? clamp(v + gauss(rng) * scale, lo, hi) : v;
    }
    return {
      wheelR: [mut(g.wheelR[0], 3, 6, 32), mut(g.wheelR[1], 3, 6, 32)],
      motor: mut(g.motor, 0.25, 0.2, 2.6),
      bodyLen: mut(g.bodyLen, 8, 30, 95),
      bodyH: mut(g.bodyH, 5, 8, 42),
      hue: (g.hue + (rng() < rate ? gauss(rng) * 30 : 0) + 360) % 360
    };
  }
  function crossoverGenome(a, b, rng) {
    return {
      wheelR: [rng() < 0.5 ? a.wheelR[0] : b.wheelR[0],
        rng() < 0.5 ? a.wheelR[1] : b.wheelR[1]],
      motor: rng() < 0.5 ? a.motor : b.motor,
      bodyLen: rng() < 0.5 ? a.bodyLen : b.bodyLen,
      bodyH: rng() < 0.5 ? a.bodyH : b.bodyH,
      hue: rng() < 0.5 ? a.hue : b.hue
    };
  }

  function tabGA(ctx, root) {
    h('h2', 'ailab-h', '🧬 演化算法', root);
    h('p', 'ailab-sub', '遺傳演算法：選擇、交配、突變。左邊是演化小車（輪徑/馬達/車身為基因），' +
      '右邊是 TSP 旅行商路徑最佳化。', root);
    moduleNote(root, 'GA');

    /* ---- Evolving cars ---- */
    var carCard = card(root, '演化小車', '示意/教學', 'demo');
    var controls = h('div', 'ailab-row', null, carCard);
    var popSlider = slider(controls, '族群大小', 8, 40, 2, 20,
      function (v) { return String(Math.round(v)); });
    var mutSlider = slider(controls, '突變率', 0, 0.8, 0.05, 0.3,
      function (v) { return v.toFixed(2); });
    var speedSlider = slider(controls, '模擬速度', 1, 6, 1, 2,
      function (v) { return '×' + Math.round(v); });
    var btnRow = h('div', 'ailab-row', null, carCard);
    btnRow.style.margin = '10px 0';
    var runBtn = btn('▶ 開始演化', btnRow, function () { toggleRun(); });
    btn('⏭ 下一代', btnRow, function () { finishGeneration(); }, 'ghost');
    btn('↺ 重置族群', btnRow, function () { resetCars(); }, 'ghost');
    btn('🏔️ 換地形', btnRow, function () {
      terrainSeed += 1.7; resetCars();
    }, 'ghost');
    var carCanvas = makeCanvas(carCard, 720, 280);
    var fitCanvas = makeCanvas(carCard, 720, 130);
    var carStats = statRow(carCard, [
      { key: 'gen', label: '世代' },
      { key: 'best', label: '本代最佳距離 (m)' },
      { key: 'allBest', label: '歷史最佳 (m)' },
      { key: 'alive', label: '存活車輛' }
    ]);

    var rng = makeRng(4242);
    var terrainSeed = 3.1;
    var cars = [], generation = 0, running = false, simTime = 0;
    var bestHistory = [], meanHistory = [], allBest = 0;

    function spawnCar(genome) {
      return {
        genome: genome, x: 0, vx: 0, angle: 0, wheelAngle: 0,
        alive: true, stuckTime: 0, fitness: 0
      };
    }
    function resetCars() {
      running = false;
      runBtn.textContent = '▶ 開始演化';
      ctx.stopLoop('ga-cars');
      generation = 0; simTime = 0; allBest = 0;
      bestHistory = []; meanHistory = [];
      cars = [];
      for (var i = 0; i < Math.round(popSlider.get()); i++) {
        cars.push(spawnCar(randomGenome(rng)));
      }
      drawCars(); redrawCarStats();
    }
    function stepCar(car, dt) {
      if (!car.alive) return;
      var g = car.genome;
      var slope = (terrainHeight(car.x + 14, terrainSeed) -
        terrainHeight(car.x - 14, terrainSeed)) / 28;
      var gravityPull = -slope * 130;
      var motorForce = g.motor * 95 * (0.7 + Math.min(g.wheelR[0], g.wheelR[1]) / 40);
      var drag = car.vx * 0.35;
      var accel = motorForce + gravityPull - drag;
      car.vx = clamp(car.vx + accel * dt, -60, 260);
      car.x += car.vx * dt;
      if (car.x < 0) { car.x = 0; car.vx = Math.max(0, car.vx); }
      car.wheelAngle += (car.vx * dt) / Math.max(6, g.wheelR[0]);
      car.angle = Math.atan2(
        terrainHeight(car.x + g.bodyLen / 2, terrainSeed) -
        terrainHeight(car.x - g.bodyLen / 2, terrainSeed), g.bodyLen);
      if (Math.abs(car.vx) < 4 && simTime > 2) car.stuckTime += dt;
      else car.stuckTime = 0;
      if (car.stuckTime > 2.5) car.alive = false;
      car.fitness = car.x;
    }
    function finishGeneration() {
      cars.forEach(function (c) { c.fitness = Math.max(0, c.x); });
      var sorted = cars.slice().sort(function (a, b) { return b.fitness - a.fitness; });
      var best = sorted[0] ? sorted[0].fitness : 0;
      var mean = cars.reduce(function (s, c) { return s + c.fitness; }, 0) /
        Math.max(1, cars.length);
      bestHistory.push(best / 10);
      meanHistory.push(mean / 10);
      allBest = Math.max(allBest, best / 10);
      generation++;
      logExperiment('演化小車', {
        population: cars.length, mutation: mutSlider.get()
      }, { generation: generation, best: best / 10, mean: mean / 10 });
      var eliteCount = Math.max(2, Math.floor(cars.length * 0.25));
      var parents = sorted.slice(0, eliteCount);
      var next = [spawnCar(parents[0].genome), spawnCar(parents[1] ? parents[1].genome : parents[0].genome)];
      while (next.length < Math.round(popSlider.get())) {
        var p1 = parents[Math.floor(rng() * parents.length)].genome;
        var p2 = parents[Math.floor(rng() * parents.length)].genome;
        next.push(spawnCar(mutateGenome(crossoverGenome(p1, p2, rng), rng, mutSlider.get())));
      }
      cars = next;
      simTime = 0;
      drawCars(); redrawCarStats();
    }
    function drawCars() {
      var g = carCanvas.getContext('2d');
      var W = carCanvas.width, H = carCanvas.height;
      var leader = cars.reduce(function (m, c) { return Math.max(m, c.x); }, 0);
      var camX = Math.max(0, leader - 180);
      var sky = g.createLinearGradient(0, 0, 0, H);
      sky.addColorStop(0, '#dbeafe'); sky.addColorStop(1, '#f8fafc');
      g.fillStyle = sky; g.fillRect(0, 0, W, H);
      g.fillStyle = '#94a3b8';
      g.font = '11px sans-serif';
      for (var m = 0; m * 100 < camX + W; m++) {
        var mx = m * 100 - camX;
        if (mx < -40) continue;
        var my = H - 70 - terrainHeight(m * 100, terrainSeed);
        g.fillRect(mx, my - 26, 2, 26);
        g.fillText((m * 10) + 'm', mx - 8, my - 30);
      }
      g.beginPath();
      for (var px = 0; px <= W; px += 4) {
        var wy = H - 70 - terrainHeight(camX + px, terrainSeed);
        if (px === 0) g.moveTo(px, wy); else g.lineTo(px, wy);
      }
      g.lineTo(W, H); g.lineTo(0, H); g.closePath();
      g.fillStyle = '#86b06a'; g.fill();
      g.strokeStyle = '#5d8a45'; g.lineWidth = 2; g.stroke();
      g.lineWidth = 1;
      var sorted = cars.slice().sort(function (a, b) { return a.x - b.x; });
      sorted.forEach(function (car, idx) {
        var sx = car.x - camX;
        if (sx < -90 || sx > W + 90) return;
        var groundY = H - 70 - terrainHeight(car.x, terrainSeed);
        var isLeader = idx === sorted.length - 1;
        g.save();
        g.translate(sx, groundY - Math.max(car.genome.wheelR[0], car.genome.wheelR[1]) - 2);
        g.rotate(-car.angle * 0.7);
        g.globalAlpha = car.alive ? (isLeader ? 1 : 0.55) : 0.2;
        var bl = car.genome.bodyLen, bh = car.genome.bodyH;
        g.fillStyle = 'hsl(' + car.genome.hue + ',65%,52%)';
        g.beginPath();
        g.roundRect ? g.roundRect(-bl / 2, -bh, bl, bh, 6) : g.rect(-bl / 2, -bh, bl, bh);
        g.fill();
        g.fillStyle = 'rgba(255,255,255,.75)';
        g.fillRect(-bl * 0.18, -bh - 9, bl * 0.36, 10);
        [-bl / 2 + 10, bl / 2 - 10].forEach(function (wx, wi) {
          var r = car.genome.wheelR[wi];
          g.beginPath();
          g.arc(wx, 0, r, 0, Math.PI * 2);
          g.fillStyle = '#1f2937'; g.fill();
          g.strokeStyle = '#e5e7eb';
          for (var s = 0; s < 3; s++) {
            var a = car.wheelAngle + s * Math.PI * 2 / 3;
            g.beginPath();
            g.moveTo(wx, 0);
            g.lineTo(wx + Math.cos(a) * r, Math.sin(a) * r);
            g.stroke();
          }
        });
        if (isLeader) {
          g.fillStyle = '#b45309';
          g.font = 'bold 12px sans-serif';
          g.fillText('👑 ' + Math.round(car.x / 10) + 'm', -18, -bh - 18);
        }
        g.restore();
      });
      g.globalAlpha = 1;
      g.fillStyle = '#33415c'; g.font = '12px sans-serif';
      g.fillText('第 ' + (generation + 1) + ' 代 · 時間 ' + simTime.toFixed(1) + 's', 10, 18);
    }
    function redrawCarStats() {
      var alive = cars.filter(function (c) { return c.alive; }).length;
      var best = cars.reduce(function (m, c) { return Math.max(m, c.x); }, 0);
      carStats.gen.textContent = String(generation + 1);
      carStats.best.textContent = fmt(best / 10, 1);
      carStats.allBest.textContent = fmt(allBest, 1);
      carStats.alive.textContent = alive + ' / ' + cars.length;
      drawLineChart(fitCanvas, [
        { label: '最佳適應度', data: bestHistory, color: '#1c9e5a' },
        { label: '平均適應度', data: meanHistory, color: '#f59e0b' }
      ], { xLabel: '世代 →', yLabel: '距離(m)' });
    }
    function toggleRun() {
      running = !running;
      runBtn.textContent = running ? '⏸ 暫停演化' : '▶ 開始演化';
      if (running) {
        ctx.startLoop('ga-cars', function (dtMs) {
          var steps = Math.round(speedSlider.get());
          for (var s = 0; s < steps; s++) {
            simTime += 1 / 60;
            cars.forEach(function (c) { stepCar(c, 1 / 60); });
          }
          drawCars(); redrawCarStats();
          var anyAlive = cars.some(function (c) { return c.alive; });
          if (!anyAlive || simTime > 22) finishGeneration();
        });
      } else {
        ctx.stopLoop('ga-cars');
      }
    }
    resetCars();

    /* ---- TSP ---- */
    var tspCard = card(root, 'TSP 旅行商問題');
    h('p', 'ailab-sub', '遺傳演算法搜尋拜訪所有城市的最短環路（順序交配 OX + 交換突變）。', tspCard);
    var tspControls = h('div', 'ailab-row', null, tspCard);
    var citySlider = slider(tspControls, '城市數', 6, 30, 1, 16,
      function (v) { return String(Math.round(v)); }, function () { resetTsp(); });
    var tspMut = slider(tspControls, '突變率', 0, 0.6, 0.02, 0.12,
      function (v) { return v.toFixed(2); });
    var tspBtnRow = h('div', 'ailab-row', null, tspCard);
    tspBtnRow.style.margin = '10px 0';
    var tspRunBtn = btn('▶ 開始最佳化', tspBtnRow, function () { toggleTsp(); });
    btn('⏭ 演化 20 代', tspBtnRow, function () {
      for (var i = 0; i < 20; i++) tspGeneration();
      drawTsp();
    }, 'ghost');
    btn('🎲 新城市', tspBtnRow, function () { resetTsp(); }, 'ghost');
    var tspRow = h('div', 'ailab-row', null, tspCard);
    tspRow.style.alignItems = 'flex-start';
    var tspCanvas = makeCanvas(tspRow, 440, 340);
    var tspChart = makeCanvas(tspRow, 300, 200);
    var tspStats = statRow(tspCard, [
      { key: 'gen', label: '世代' },
      { key: 'best', label: '最佳路徑長度' },
      { key: 'init', label: '初始最佳' },
      { key: 'improve', label: '改善幅度' }
    ]);

    var cities = [], tspPop = [], tspGen = 0, tspBest = Infinity, tspInit = Infinity;
    var tspHistory = [], tspRunning = false;
    function tourLength(tour) {
      var s = 0;
      for (var i = 0; i < tour.length; i++) {
        var a = cities[tour[i]], b = cities[tour[(i + 1) % tour.length]];
        s += Math.hypot(a[0] - b[0], a[1] - b[1]);
      }
      return s;
    }
    function resetTsp() {
      tspRunning = false;
      tspRunBtn.textContent = '▶ 開始最佳化';
      ctx.stopLoop('ga-tsp');
      var n = Math.round(citySlider.get());
      cities = [];
      for (var i = 0; i < n; i++) {
        cities.push([30 + rng() * 380, 30 + rng() * 280]);
      }
      tspPop = [];
      for (i = 0; i < 60; i++) {
        tspPop.push(shuffle(cities.map(function (_, idx) { return idx; }), rng));
      }
      tspGen = 0; tspHistory = [];
      tspBest = Math.min.apply(null, tspPop.map(tourLength));
      tspInit = tspBest;
      drawTsp();
    }
    function oxCrossover(p1, p2) {
      var n = p1.length;
      var a = Math.floor(rng() * n), b = Math.floor(rng() * n);
      if (a > b) { var t = a; a = b; b = t; }
      var child = new Array(n).fill(-1);
      var used = {};
      for (var i = a; i <= b; i++) { child[i] = p1[i]; used[p1[i]] = 1; }
      var pos = (b + 1) % n;
      for (i = 0; i < n; i++) {
        var gene = p2[(b + 1 + i) % n];
        if (!used[gene]) { child[pos] = gene; pos = (pos + 1) % n; }
      }
      return child;
    }
    function tspGeneration() {
      var scored = tspPop.map(function (tour) {
        return { tour: tour, len: tourLength(tour) };
      }).sort(function (a, b) { return a.len - b.len; });
      tspBest = scored[0].len;
      tspHistory.push(tspBest);
      if (tspHistory.length > 400) tspHistory.shift();
      tspGen++;
      var next = scored.slice(0, 4).map(function (s) { return s.tour.slice(); });
      function tournament() {
        var best = null;
        for (var i = 0; i < 4; i++) {
          var cand = scored[Math.floor(rng() * scored.length)];
          if (!best || cand.len < best.len) best = cand;
        }
        return best.tour;
      }
      while (next.length < tspPop.length) {
        var child = oxCrossover(tournament(), tournament());
        if (rng() < tspMut.get()) {
          var i1 = Math.floor(rng() * child.length);
          var i2 = Math.floor(rng() * child.length);
          var tmp = child[i1]; child[i1] = child[i2]; child[i2] = tmp;
        }
        if (rng() < tspMut.get() * 0.5) {
          var a = Math.floor(rng() * child.length);
          var b = Math.floor(rng() * child.length);
          if (a > b) { var t2 = a; a = b; b = t2; }
          var seg = child.slice(a, b + 1).reverse();
          child.splice.apply(child, [a, b - a + 1].concat(seg));
        }
        next.push(child);
      }
      tspPop = next;
    }
    function bestTour() {
      var best = null, bestLen = Infinity;
      tspPop.forEach(function (tour) {
        var len = tourLength(tour);
        if (len < bestLen) { bestLen = len; best = tour; }
      });
      return { tour: best, len: bestLen };
    }
    function drawTsp() {
      var g = tspCanvas.getContext('2d');
      g.clearRect(0, 0, tspCanvas.width, tspCanvas.height);
      g.fillStyle = '#fbfcfe'; g.fillRect(0, 0, tspCanvas.width, tspCanvas.height);
      var bt = bestTour();
      if (bt.tour) {
        g.strokeStyle = '#2f6bff'; g.lineWidth = 2;
        g.beginPath();
        bt.tour.forEach(function (ci, i) {
          var c = cities[ci];
          if (i === 0) g.moveTo(c[0], c[1]); else g.lineTo(c[0], c[1]);
        });
        g.closePath(); g.stroke();
        g.lineWidth = 1;
      }
      cities.forEach(function (c, i) {
        g.beginPath();
        g.arc(c[0], c[1], i === 0 ? 8 : 6, 0, Math.PI * 2);
        g.fillStyle = i === 0 ? '#e23b3b' : '#f59e0b';
        g.fill();
        g.strokeStyle = '#fff'; g.stroke();
        g.fillStyle = '#33415c'; g.font = '10px sans-serif';
        g.fillText(String(i), c[0] + 8, c[1] - 6);
      });
      drawLineChart(tspChart, [
        { label: '最佳路徑', data: tspHistory, color: '#2f6bff' }
      ], { xLabel: '世代 →' });
      tspStats.gen.textContent = String(tspGen);
      tspStats.best.textContent = fmt(bt.len, 0);
      tspStats.init.textContent = fmt(tspInit, 0);
      tspStats.improve.textContent = tspInit > 0 ? pct(1 - bt.len / tspInit) : '—';
    }
    function toggleTsp() {
      tspRunning = !tspRunning;
      tspRunBtn.textContent = tspRunning ? '⏸ 暫停' : '▶ 開始最佳化';
      if (tspRunning) {
        ctx.startLoop('ga-tsp', function () {
          for (var i = 0; i < 3; i++) tspGeneration();
          drawTsp();
        });
      } else {
        ctx.stopLoop('ga-tsp');
        logExperiment('TSP', {
          cities: cities.length, mutation: tspMut.get()
        }, { generations: tspGen, bestLength: bestTour().len });
        toast(ctx, 'TSP 已暫停並記錄實驗');
      }
    }
    resetTsp();
  }

  /* ================================================================== */
  /* 13. Tab 6 — 強化學習：GridWorld + CartPole                           */
  /* ================================================================== */

  function tabRL(ctx, root) {
    h('h2', 'ailab-h', '🎮 強化學習', root);
    h('p', 'ailab-sub', 'Q-learning：在 GridWorld 中看 Q 值熱力圖與策略箭頭逐漸成形；' +
      '下方 CartPole 用離散化 Q 表學習平衡桿子。', root);
    moduleNote(root, 'RL');

    /* ---- GridWorld ---- */
    var gwCard = card(root, 'GridWorld Q-Learning');
    var controls = h('div', 'ailab-row', null, gwCard);
    var alphaSlider = slider(controls, '學習率 α', 0.01, 0.9, 0.01, 0.25,
      function (v) { return v.toFixed(2); });
    var gammaSlider = slider(controls, '折扣因子 γ', 0.5, 0.999, 0.005, 0.95,
      function (v) { return v.toFixed(3); });
    var epsSlider = slider(controls, '探索率 ε', 0, 0.9, 0.01, 0.25,
      function (v) { return v.toFixed(2); });
    var layoutSel = select(controls, '地圖', [
      { value: 'classic', label: '經典（牆+陷阱）' },
      { value: 'maze', label: '迷宮' },
      { value: 'open', label: '空曠' }
    ], 'classic', function () { resetGrid(); });
    var showQ = checkbox(controls, '顯示 Q 熱力圖', true, function () { drawGrid(); });
    var showPolicy = checkbox(controls, '顯示策略箭頭', true, function () { drawGrid(); });

    var btnRow = h('div', 'ailab-row', null, gwCard);
    btnRow.style.margin = '10px 0';
    var trainBtn = btn('▶ 快速訓練', btnRow, function () { toggleTrain(); });
    btn('⏭ 訓練 100 回合', btnRow, function () { trainEpisodes(100); drawGrid(); }, 'ghost');
    btn('🚶 執行策略一步', btnRow, function () { agentStep(true); }, 'ghost');
    btn('↺ 重置 Q 表', btnRow, function () { resetGrid(); }, 'ghost');
    var gwRow = h('div', 'ailab-row', null, gwCard);
    gwRow.style.alignItems = 'flex-start';
    var gwCanvas = makeCanvas(gwRow, 400, 400);
    var gwChart = makeCanvas(gwRow, 320, 200);
    var gwStats = statRow(gwCard, [
      { key: 'episodes', label: '訓練回合' },
      { key: 'success', label: '近 100 回合成功率' },
      { key: 'steps', label: '平均步數（成功）' },
      { key: 'agent', label: '代理位置' }
    ]);

    var GRID = 8;
    var walls = {}, pits = {}, goal = [7, 0], start = [0, 7];
    var Q = null, episodes = 0, recentResults = [], rewardHistory = [];
    var agent = { x: 0, y: 7 }, agentTrail = [];
    var rng = makeRng(777);
    var ACTIONS = [
      { dx: 0, dy: -1, arrow: '↑' }, { dx: 1, dy: 0, arrow: '→' },
      { dx: 0, dy: 1, arrow: '↓' }, { dx: -1, dy: 0, arrow: '←' }
    ];

    function buildLayout() {
      walls = {}; pits = {};
      goal = [7, 0]; start = [0, 7];
      if (layoutSel.get() === 'classic') {
        [[2, 2], [2, 3], [2, 4], [4, 5], [5, 5], [5, 2], [6, 2]].forEach(function (w) {
          walls[w[0] + ',' + w[1]] = 1;
        });
        [[4, 2], [6, 5]].forEach(function (p) { pits[p[0] + ',' + p[1]] = 1; });
      } else if (layoutSel.get() === 'maze') {
        [[1, 1], [1, 2], [1, 3], [3, 3], [3, 4], [3, 5], [5, 1], [5, 2],
          [5, 5], [5, 6], [6, 3]].forEach(function (w) { walls[w[0] + ',' + w[1]] = 1; });
        [[4, 6]].forEach(function (p) { pits[p[0] + ',' + p[1]] = 1; });
      } else {
        [[3, 3]].forEach(function (p) { pits[p[0] + ',' + p[1]] = 1; });
      }
    }
    function resetGrid() {
      buildLayout();
      Q = {};
      episodes = 0; recentResults = []; rewardHistory = [];
      agent = { x: start[0], y: start[1] };
      agentTrail = [];
      training = false;
      trainBtn.textContent = '▶ 快速訓練';
      ctx.stopLoop('rl-grid');
      drawGrid();
    }
    function qValues(x, y) {
      var key = x + ',' + y;
      if (!Q[key]) Q[key] = [0, 0, 0, 0];
      return Q[key];
    }
    function envStep(x, y, action) {
      var a = ACTIONS[action];
      var nx = clamp(x + a.dx, 0, GRID - 1);
      var ny = clamp(y + a.dy, 0, GRID - 1);
      if (walls[nx + ',' + ny]) { nx = x; ny = y; }
      if (nx === goal[0] && ny === goal[1]) return { x: nx, y: ny, reward: 10, done: true, success: true };
      if (pits[nx + ',' + ny]) return { x: nx, y: ny, reward: -10, done: true, success: false };
      return { x: nx, y: ny, reward: -0.1, done: false, success: false };
    }
    function chooseAction(x, y, epsilon) {
      if (rng() < epsilon) return Math.floor(rng() * 4);
      return argmax(qValues(x, y));
    }
    function trainEpisodes(n) {
      var alpha = alphaSlider.get(), gamma = gammaSlider.get(), eps = epsSlider.get();
      for (var ep = 0; ep < n; ep++) {
        var x = start[0], y = start[1], totalReward = 0, steps = 0, success = false;
        while (steps < 200) {
          var action = chooseAction(x, y, eps);
          var res = envStep(x, y, action);
          var q = qValues(x, y);
          var nextMax = res.done ? 0 : Math.max.apply(null, qValues(res.x, res.y));
          q[action] += alpha * (res.reward + gamma * nextMax - q[action]);
          totalReward += res.reward;
          x = res.x; y = res.y; steps++;
          if (res.done) { success = res.success; break; }
        }
        episodes++;
        recentResults.push({ success: success, steps: steps });
        if (recentResults.length > 100) recentResults.shift();
        if (episodes % 10 === 0) {
          rewardHistory.push(totalReward);
          if (rewardHistory.length > 300) rewardHistory.shift();
        }
      }
    }
    function agentStep(manual) {
      var action = chooseAction(agent.x, agent.y, 0);
      var res = envStep(agent.x, agent.y, action);
      agentTrail.push([agent.x, agent.y]);
      if (agentTrail.length > 60) agentTrail.shift();
      agent = { x: res.x, y: res.y };
      if (res.done) {
        toast(ctx, res.success ? '🎉 到達目標！' : '💥 掉進陷阱，回到起點');
        agent = { x: start[0], y: start[1] };
        agentTrail = [];
      }
      if (manual) drawGrid();
      return res;
    }
    function drawGrid() {
      var g = gwCanvas.getContext('2d');
      var cell = gwCanvas.width / GRID;
      var maxQ = 0.001, minQ = 0;
      Object.keys(Q || {}).forEach(function (k) {
        Q[k].forEach(function (v) {
          maxQ = Math.max(maxQ, v); minQ = Math.min(minQ, v);
        });
      });
      for (var y = 0; y < GRID; y++) {
        for (var x = 0; x < GRID; x++) {
          var px = x * cell, py = y * cell;
          if (walls[x + ',' + y]) {
            g.fillStyle = '#33415c';
          } else if (pits[x + ',' + y]) {
            g.fillStyle = '#7f1d1d';
          } else if (x === goal[0] && y === goal[1]) {
            g.fillStyle = '#bbf7d0';
          } else if (showQ.get() && Q[x + ',' + y]) {
            var best = Math.max.apply(null, Q[x + ',' + y]);
            g.fillStyle = heatColor(clamp((best - minQ) / (maxQ - minQ + 1e-9), 0, 1));
            g.globalAlpha = 0.55;
          } else {
            g.fillStyle = (x + y) % 2 ? '#f8fafc' : '#eef2f9';
          }
          g.fillRect(px, py, cell, cell);
          g.globalAlpha = 1;
          g.strokeStyle = '#cbd5e1';
          g.strokeRect(px + 0.5, py + 0.5, cell - 1, cell - 1);
          g.textAlign = 'center';
          if (x === goal[0] && y === goal[1]) {
            g.font = '22px sans-serif'; g.fillText('🏁', px + cell / 2, py + cell / 2 + 8);
          } else if (pits[x + ',' + y]) {
            g.font = '20px sans-serif'; g.fillText('🕳️', px + cell / 2, py + cell / 2 + 7);
          } else if (!walls[x + ',' + y] && showPolicy.get() && Q[x + ',' + y]) {
            var bestAction = argmax(Q[x + ',' + y]);
            g.fillStyle = '#1c2430';
            g.font = 'bold 18px sans-serif';
            g.fillText(ACTIONS[bestAction].arrow, px + cell / 2, py + cell / 2 + 2);
            g.font = '9px sans-serif';
            g.fillStyle = 'rgba(28,36,48,.75)';
            g.fillText(fmt(Math.max.apply(null, Q[x + ',' + y]), 1),
              px + cell / 2, py + cell - 5);
          }
          if (x === start[0] && y === start[1]) {
            g.fillStyle = '#5a6a82'; g.font = '10px sans-serif';
            g.fillText('起點', px + cell / 2, py + 12);
          }
        }
      }
      agentTrail.forEach(function (p, i) {
        g.beginPath();
        g.arc(p[0] * cell + cell / 2, p[1] * cell + cell / 2,
          3 + i * 0.08, 0, Math.PI * 2);
        g.fillStyle = 'rgba(245,158,11,.5)';
        g.fill();
      });
      g.font = '26px sans-serif';
      g.textAlign = 'center';
      g.fillText('🤖', agent.x * cell + cell / 2, agent.y * cell + cell / 2 + 9);
      drawLineChart(gwChart, [
        { label: '回合獎勵', data: rewardHistory, color: '#f59e0b' }
      ], { xLabel: '每 10 回合 →' });
      var successes = recentResults.filter(function (r) { return r.success; });
      gwStats.episodes.textContent = String(episodes);
      gwStats.success.textContent = recentResults.length
        ? pct(successes.length / recentResults.length) : '—';
      gwStats.steps.textContent = successes.length
        ? fmt(successes.reduce(function (s, r) { return s + r.steps; }, 0) / successes.length, 1)
        : '—';
      gwStats.agent.textContent = '(' + agent.x + ', ' + agent.y + ')';
    }
    var training = false;
    function toggleTrain() {
      training = !training;
      trainBtn.textContent = training ? '⏸ 暫停訓練' : '▶ 快速訓練';
      if (training) {
        ctx.startLoop('rl-grid', function () {
          trainEpisodes(60);
          agentStep(false);
          drawGrid();
        });
      } else {
        ctx.stopLoop('rl-grid');
        var successes = recentResults.filter(function (r) { return r.success; });
        logExperiment('GridWorld RL', {
          alpha: alphaSlider.get(), gamma: gammaSlider.get(),
          epsilon: epsSlider.get(), layout: layoutSel.get()
        }, {
          episodes: episodes,
          successRate: recentResults.length ? successes.length / recentResults.length : 0
        });
        toast(ctx, '訓練暫停，已記錄實驗');
      }
    }
    resetGrid();

    /* ---- CartPole ---- */
    var cpCard = card(root, 'CartPole 平衡桿', '示意/教學', 'demo');
    h('p', 'ailab-sub', '離散化狀態（位置/速度/角度/角速度）的 Q 表學習。' +
      '先訓練數百回合，再看代理能平衡多久（上限 500 步）。', cpCard);
    var cpBtnRow = h('div', 'ailab-row', null, cpCard);
    var cpTrainBtn = btn('▶ 訓練並演示', cpBtnRow, function () { toggleCartpole(); });
    btn('⏭ 訓練 200 回合', cpBtnRow, function () {
      trainCartpole(200); drawCartpole(); updateCpStats();
    }, 'ghost');
    btn('↺ 重置 Q 表', cpBtnRow, function () { resetCartpole(); }, 'ghost');
    var cpCanvas = makeCanvas(cpCard, 720, 260);
    var cpChart = makeCanvas(cpCard, 720, 120);
    var cpStats = statRow(cpCard, [
      { key: 'episodes', label: '訓練回合' },
      { key: 'best', label: '最佳平衡步數' },
      { key: 'recent', label: '近 50 回合平均' },
      { key: 'states', label: '已探索狀態數' }
    ]);

    var cpQ = {}, cpEpisodes = 0, cpBest = 0, cpRecent = [], cpHistory = [];
    var cpState = null, cpRunning = false, cpDemoSteps = 0;
    function cpResetState() {
      return {
        x: (rng() - 0.5) * 0.1, xDot: (rng() - 0.5) * 0.1,
        theta: (rng() - 0.5) * 0.1, thetaDot: (rng() - 0.5) * 0.1
      };
    }
    function cpDiscretize(s) {
      function bucket(v, lo, hi, n) {
        return clamp(Math.floor((v - lo) / (hi - lo) * n), 0, n - 1);
      }
      return [
        bucket(s.x, -2.4, 2.4, 6),
        bucket(s.xDot, -2, 2, 6),
        bucket(s.theta, -0.25, 0.25, 12),
        bucket(s.thetaDot, -2, 2, 12)
      ].join(',');
    }
    function cpQValues(s) {
      var key = cpDiscretize(s);
      if (!cpQ[key]) cpQ[key] = [0, 0];
      return cpQ[key];
    }
    function cpStep(s, action) {
      var force = action === 1 ? 10 : -10;
      var gravity = 9.8, massCart = 1.0, massPole = 0.1, length = 0.5;
      var totalMass = massCart + massPole;
      var sinT = Math.sin(s.theta), cosT = Math.cos(s.theta);
      var temp = (force + massPole * length * s.thetaDot * s.thetaDot * sinT) / totalMass;
      var thetaAcc = (gravity * sinT - cosT * temp) /
        (length * (4 / 3 - massPole * cosT * cosT / totalMass));
      var xAcc = temp - massPole * length * thetaAcc * cosT / totalMass;
      var dt = 0.02;
      var ns = {
        x: s.x + dt * s.xDot,
        xDot: s.xDot + dt * xAcc,
        theta: s.theta + dt * s.thetaDot,
        thetaDot: s.thetaDot + dt * thetaAcc
      };
      var done = Math.abs(ns.x) > 2.4 || Math.abs(ns.theta) > 0.21;
      return { state: ns, reward: done ? -1 : 1, done: done };
    }
    function trainCartpole(n) {
      for (var ep = 0; ep < n; ep++) {
        var s = cpResetState();
        var epsilon = Math.max(0.02, 0.35 * Math.pow(0.995, cpEpisodes));
        var steps = 0;
        while (steps < 500) {
          var q = cpQValues(s);
          var action = rng() < epsilon ? Math.floor(rng() * 2) : argmax(q);
          var res = cpStep(s, action);
          var nextQ = cpQValues(res.state);
          var target = res.reward + (res.done ? 0 : 0.99 * Math.max(nextQ[0], nextQ[1]));
          q[action] += 0.18 * (target - q[action]);
          s = res.state; steps++;
          if (res.done) break;
        }
        cpEpisodes++;
        cpBest = Math.max(cpBest, steps);
        cpRecent.push(steps);
        if (cpRecent.length > 50) cpRecent.shift();
        if (cpEpisodes % 10 === 0) {
          cpHistory.push(cpRecent.reduce(function (a, b) { return a + b; }, 0) /
            Math.max(1, cpRecent.length));
          if (cpHistory.length > 300) cpHistory.shift();
        }
      }
    }
    function drawCartpole() {
      var g = cpCanvas.getContext('2d');
      var W = cpCanvas.width, H = cpCanvas.height;
      g.clearRect(0, 0, W, H);
      var sky = g.createLinearGradient(0, 0, 0, H);
      sky.addColorStop(0, '#e0f2fe'); sky.addColorStop(1, '#f8fafc');
      g.fillStyle = sky; g.fillRect(0, 0, W, H);
      var trackY = H - 56;
      g.strokeStyle = '#64748b'; g.lineWidth = 3;
      g.beginPath(); g.moveTo(30, trackY); g.lineTo(W - 30, trackY); g.stroke();
      g.lineWidth = 1;
      [-2.4, 0, 2.4].forEach(function (xv) {
        var px = W / 2 + xv * 120;
        g.strokeStyle = '#cbd5e1';
        g.beginPath(); g.moveTo(px, trackY - 8); g.lineTo(px, trackY + 8); g.stroke();
        g.fillStyle = '#7a8aa5'; g.font = '10px sans-serif'; g.textAlign = 'center';
        g.fillText(xv.toFixed(1), px, trackY + 22);
      });
      if (!cpState) cpState = cpResetState();
      var cartX = W / 2 + cpState.x * 120;
      var cartY = trackY - 22;
      g.fillStyle = '#2f6bff';
      g.beginPath();
      if (g.roundRect) g.roundRect(cartX - 34, cartY - 14, 68, 26, 6);
      else g.rect(cartX - 34, cartY - 14, 68, 26);
      g.fill();
      [-20, 20].forEach(function (off) {
        g.beginPath();
        g.arc(cartX + off, trackY - 6, 9, 0, Math.PI * 2);
        g.fillStyle = '#1f2937'; g.fill();
      });
      var poleLen = 118;
      var tipX = cartX + Math.sin(cpState.theta) * poleLen;
      var tipY = cartY - 14 - Math.cos(cpState.theta) * poleLen;
      g.strokeStyle = '#b45309'; g.lineWidth = 7; g.lineCap = 'round';
      g.beginPath(); g.moveTo(cartX, cartY - 14); g.lineTo(tipX, tipY); g.stroke();
      g.lineWidth = 1;
      g.beginPath();
      g.arc(tipX, tipY, 10, 0, Math.PI * 2);
      g.fillStyle = '#e23b3b'; g.fill();
      g.fillStyle = '#33415c'; g.font = '12px sans-serif'; g.textAlign = 'left';
      g.fillText('演示步數 ' + cpDemoSteps + ' · 角度 ' +
        (cpState.theta * 180 / Math.PI).toFixed(1) + '° · 位置 ' +
        cpState.x.toFixed(2), 12, 20);
      drawLineChart(cpChart, [
        { label: '近50回合平均步數', data: cpHistory, color: '#06b6d4' }
      ], { xLabel: '每 10 回合 →' });
    }
    function updateCpStats() {
      cpStats.episodes.textContent = String(cpEpisodes);
      cpStats.best.textContent = String(cpBest);
      cpStats.recent.textContent = cpRecent.length
        ? fmt(cpRecent.reduce(function (a, b) { return a + b; }, 0) / cpRecent.length, 0)
        : '—';
      cpStats.states.textContent = String(Object.keys(cpQ).length);
    }
    function resetCartpole() {
      cpQ = {}; cpEpisodes = 0; cpBest = 0; cpRecent = []; cpHistory = [];
      cpState = cpResetState(); cpDemoSteps = 0; cpRunning = false;
      cpTrainBtn.textContent = '▶ 訓練並演示';
      ctx.stopLoop('rl-cartpole');
      drawCartpole(); updateCpStats();
    }
    function toggleCartpole() {
      cpRunning = !cpRunning;
      cpTrainBtn.textContent = cpRunning ? '⏸ 暫停' : '▶ 訓練並演示';
      if (cpRunning) {
        ctx.startLoop('rl-cartpole', function () {
          trainCartpole(4);
          for (var i = 0; i < 2; i++) {
            var action = argmax(cpQValues(cpState));
            var res = cpStep(cpState, action);
            cpState = res.state;
            cpDemoSteps++;
            if (res.done || cpDemoSteps > 500) {
              cpState = cpResetState();
              cpDemoSteps = 0;
            }
          }
          drawCartpole(); updateCpStats();
        });
      } else {
        ctx.stopLoop('rl-cartpole');
        logExperiment('CartPole RL', {}, {
          episodes: cpEpisodes, best: cpBest,
          recentAvg: cpRecent.length
            ? cpRecent.reduce(function (a, b) { return a + b; }, 0) / cpRecent.length : 0
        });
        toast(ctx, 'CartPole 已暫停並記錄實驗');
      }
    }
    resetCartpole();
  }

  /* ================================================================== */
  /* 14. Tab 7 — 經典 ML：K-Means + 分類器決策邊界                        */
  /* ================================================================== */

  function tabML(ctx, root) {
    h('h2', 'ailab-h', '📊 經典機器學習', root);
    h('p', 'ailab-sub', '非監督式 K-Means 分群動畫，以及監督式分類器（kNN / 邏輯迴歸 / ' +
      '決策樹樁）的決策邊界與指標比較。', root);
    moduleNote(root, 'ML');

    var rng = makeRng(2024);
    var points = [];      /* [x,y] in [-1.15,1.15] */
    var labels = [];

    var dataCard = card(root, '資料集');
    var controls = h('div', 'ailab-row', null, dataCard);
    var datasetSel = select(controls, '資料形狀', [
      { value: 'blobs', label: 'Blobs 群聚' },
      { value: 'moons', label: 'Moons 雙月' },
      { value: 'circle', label: 'Circle 同心圓' },
      { value: 'xor', label: 'XOR' }
    ], 'blobs', function () { regen(); });
    var nSlider = slider(controls, '樣本數', 60, 500, 20, 240,
      function (v) { return String(Math.round(v)); }, function () { regen(); });
    var noiseSlider = slider(controls, '雜訊', 0, 0.3, 0.01, 0.05,
      function (v) { return v.toFixed(2); }, function () { regen(); });
    btn('🎲 重新產生', controls, function () { regen(); }, 'ghost');

    /* ---- K-Means ---- */
    var kmCard = card(root, 'K-Means 分群');
    var kmControls = h('div', 'ailab-row', null, kmCard);
    var kSlider = slider(kmControls, 'K（群數）', 2, 8, 1, 3,
      function (v) { return String(Math.round(v)); }, function () { resetKmeans(); });
    var kmBtnRow = h('div', 'ailab-row', null, kmCard);
    kmBtnRow.style.margin = '10px 0';
    var kmRunBtn = btn('▶ 動畫迭代', kmBtnRow, function () { toggleKmeans(); });
    btn('⏭ 單步迭代', kmBtnRow, function () { kmeansIterate(); }, 'ghost');
    btn('↺ 重新初始化中心', kmBtnRow, function () { resetKmeans(); }, 'ghost');
    var kmRow = h('div', 'ailab-row', null, kmCard);
    kmRow.style.alignItems = 'flex-start';
    var kmCanvas = makeCanvas(kmRow, 380, 380);
    var kmChart = makeCanvas(kmRow, 320, 190);
    var kmStats = statRow(kmCard, [
      { key: 'iter', label: '迭代次數' },
      { key: 'inertia', label: 'Inertia（群內平方和）' },
      { key: 'sizes', label: '各群大小' },
      { key: 'source', label: '運算來源' }
    ]);

    var centers = [], assign = [], kmIter = 0, inertiaHistory = [], kmRunning = false;
    function resetKmeans() {
      kmRunning = false;
      kmRunBtn.textContent = '▶ 動畫迭代';
      ctx.stopLoop('ml-kmeans');
      /* KOS.ai.ML.KMeans is a fit()-style estimator; using it would
         pre-converge the centers and kill the iteration animation, so
         initial centers come from local K-Means++ seeding. */
      var source = '內建教學引擎（K-Means++ 初始化）';
      centers = kmeansInit(points, Math.round(kSlider.get()), rng);
      kmStats.source.textContent = source;
      kmIter = 0; inertiaHistory = [];
      var step = kmeansStep(points, centers);
      assign = step.assign;
      drawKmeans(step.inertia);
    }
    function kmeansIterate() {
      var step = kmeansStep(points, centers);
      centers = step.centers;
      assign = step.assign;
      kmIter++;
      inertiaHistory.push(step.inertia);
      drawKmeans(step.inertia);
      if (step.moved < 1e-5) {
        if (kmRunning) toggleKmeans();
        toast(ctx, '✅ K-Means 已收斂（' + kmIter + ' 次迭代）');
        logExperiment('K-Means', { k: Math.round(kSlider.get()), n: points.length },
          { iterations: kmIter, inertia: step.inertia });
      }
      return step;
    }
    function drawKmeans(inertia) {
      var g = kmCanvas.getContext('2d');
      var W = kmCanvas.width, H = kmCanvas.height;
      g.clearRect(0, 0, W, H);
      g.fillStyle = '#fbfcfe'; g.fillRect(0, 0, W, H);
      function px(p) {
        return [((p[0] + 1.15) / 2.3) * W, ((1.15 - p[1]) / 2.3) * H];
      }
      points.forEach(function (p, i) {
        var pos = px(p);
        g.beginPath();
        g.arc(pos[0], pos[1], 3.6, 0, Math.PI * 2);
        g.fillStyle = PALETTE[(assign[i] || 0) % PALETTE.length];
        g.globalAlpha = 0.75;
        g.fill();
        g.globalAlpha = 1;
      });
      centers.forEach(function (c, i) {
        var pos = px(c);
        g.strokeStyle = '#111827'; g.lineWidth = 2.4;
        g.beginPath();
        g.moveTo(pos[0] - 9, pos[1] - 9); g.lineTo(pos[0] + 9, pos[1] + 9);
        g.moveTo(pos[0] + 9, pos[1] - 9); g.lineTo(pos[0] - 9, pos[1] + 9);
        g.stroke();
        g.lineWidth = 1;
        g.fillStyle = PALETTE[i % PALETTE.length];
        g.font = 'bold 11px sans-serif';
        g.fillText('C' + i, pos[0] + 11, pos[1] - 8);
      });
      drawLineChart(kmChart, [
        { label: 'Inertia', data: inertiaHistory, color: '#2f6bff' }
      ], { xLabel: '迭代 →' });
      var sizes = centers.map(function () { return 0; });
      assign.forEach(function (a) { if (sizes[a] !== undefined) sizes[a]++; });
      kmStats.iter.textContent = String(kmIter);
      kmStats.inertia.textContent = fmt(inertia, 2);
      kmStats.sizes.textContent = sizes.join(' / ');
    }
    function toggleKmeans() {
      kmRunning = !kmRunning;
      kmRunBtn.textContent = kmRunning ? '⏸ 暫停' : '▶ 動畫迭代';
      if (kmRunning) {
        var acc = 0;
        ctx.startLoop('ml-kmeans', function (dt) {
          acc += dt;
          if (acc > 420) { acc = 0; kmeansIterate(); }
        });
      } else {
        ctx.stopLoop('ml-kmeans');
      }
    }

    /* ---- Classifiers ---- */
    var clfCard = card(root, '分類器決策邊界與指標');
    var clfControls = h('div', 'ailab-row', null, clfCard);
    var clfSel = select(clfControls, '分類器', [
      { value: 'knn', label: 'kNN（k 可調）' },
      { value: 'logreg', label: '邏輯迴歸' },
      { value: 'tree', label: '決策樹（深度可調）' }
    ], 'knn', function () { runClassifier(); });
    var paramSlider = slider(clfControls, '參數（k / 深度）', 1, 25, 1, 5,
      function (v) { return String(Math.round(v)); }, function () { runClassifier(); });
    btn('▶ 訓練並評估', clfControls, function () { runClassifier(true); });
    var clfRow = h('div', 'ailab-row', null, clfCard);
    clfRow.style.alignItems = 'flex-start';
    var clfCanvas = makeCanvas(clfRow, 380, 380);
    var metricsBox = h('div', 'ailab-col', null, clfRow);
    metricsBox.style.flex = '1';
    metricsBox.style.minWidth = '260px';

    function splitData() {
      var idx = shuffle(points.map(function (_, i) { return i; }), rng);
      var cut = Math.floor(idx.length * 0.75);
      return {
        train: idx.slice(0, cut).map(function (i) { return { p: points[i], y: labels[i] }; }),
        test: idx.slice(cut).map(function (i) { return { p: points[i], y: labels[i] }; })
      };
    }
    function trainKnn(train, k) {
      return function (p) {
        var dists = train.map(function (t) {
          return { d: dist2(p, t.p), y: t.y };
        }).sort(function (a, b) { return a.d - b.d; });
        var votes = 0;
        for (var i = 0; i < Math.min(k, dists.length); i++) votes += dists[i].y;
        return votes / Math.min(k, dists.length);
      };
    }
    function trainLogReg(train) {
      var w = [0, 0], b = 0, lr = 0.4;
      for (var epoch = 0; epoch < 300; epoch++) {
        var gw = [0, 0], gb = 0;
        train.forEach(function (t) {
          var z = w[0] * t.p[0] + w[1] * t.p[1] + b;
          var pred = 1 / (1 + Math.exp(-z));
          var err = pred - t.y;
          gw[0] += err * t.p[0]; gw[1] += err * t.p[1]; gb += err;
        });
        w[0] -= lr * gw[0] / train.length;
        w[1] -= lr * gw[1] / train.length;
        b -= lr * gb / train.length;
      }
      return function (p) {
        return 1 / (1 + Math.exp(-(w[0] * p[0] + w[1] * p[1] + b)));
      };
    }
    function trainTree(train, maxDepth) {
      function entropy(data) {
        if (!data.length) return 0;
        var p1 = data.reduce(function (s, t) { return s + t.y; }, 0) / data.length;
        if (p1 === 0 || p1 === 1) return 0;
        return -p1 * Math.log2(p1) - (1 - p1) * Math.log2(1 - p1);
      }
      function build(data, depth) {
        var p1 = data.length
          ? data.reduce(function (s, t) { return s + t.y; }, 0) / data.length : 0;
        if (depth >= maxDepth || data.length < 6 || p1 === 0 || p1 === 1) {
          return { leaf: true, prob: p1 };
        }
        var best = null;
        [0, 1].forEach(function (dim) {
          var values = data.map(function (t) { return t.p[dim]; })
            .sort(function (a, b) { return a - b; });
          for (var i = 4; i < values.length - 4; i += 4) {
            var thr = (values[i] + values[i + 1]) / 2;
            var left = data.filter(function (t) { return t.p[dim] <= thr; });
            var right = data.filter(function (t) { return t.p[dim] > thr; });
            if (!left.length || !right.length) continue;
            var gain = entropy(data) -
              (left.length / data.length) * entropy(left) -
              (right.length / data.length) * entropy(right);
            if (!best || gain > best.gain) {
              best = { dim: dim, thr: thr, gain: gain, left: left, right: right };
            }
          }
        });
        if (!best || best.gain <= 1e-6) return { leaf: true, prob: p1 };
        return {
          leaf: false, dim: best.dim, thr: best.thr,
          left: build(best.left, depth + 1),
          right: build(best.right, depth + 1)
        };
      }
      var tree = build(train, 0);
      return function (p) {
        var node = tree;
        while (!node.leaf) node = p[node.dim] <= node.thr ? node.left : node.right;
        return node.prob;
      };
    }
    function runClassifier(logIt) {
      if (!points.length) return;
      var split = splitData();
      var kind = clfSel.get();
      var param = Math.round(paramSlider.get());
      var predict;
      if (kind === 'knn') predict = trainKnn(split.train, param);
      else if (kind === 'logreg') predict = trainLogReg(split.train);
      else predict = trainTree(split.train, clamp(param, 1, 8));
      function metrics(data) {
        var tp = 0, tn = 0, fp = 0, fn = 0;
        data.forEach(function (t) {
          var pred = predict(t.p) > 0.5 ? 1 : 0;
          if (pred === 1 && t.y === 1) tp++;
          else if (pred === 0 && t.y === 0) tn++;
          else if (pred === 1) fp++;
          else fn++;
        });
        var acc = data.length ? (tp + tn) / data.length : 0;
        var precision = (tp + fp) ? tp / (tp + fp) : 0;
        var recall = (tp + fn) ? tp / (tp + fn) : 0;
        var f1 = (precision + recall) ? 2 * precision * recall / (precision + recall) : 0;
        return { tp: tp, tn: tn, fp: fp, fn: fn, acc: acc,
          precision: precision, recall: recall, f1: f1 };
      }
      var trainM = metrics(split.train);
      var testM = metrics(split.test);
      /* Decision boundary */
      var g = clfCanvas.getContext('2d');
      var W = clfCanvas.width, H = clfCanvas.height, cell = 7;
      for (var py = 0; py < H; py += cell) {
        for (var px = 0; px < W; px += cell) {
          var x = (px / W) * 2.3 - 1.15;
          var y = 1.15 - (py / H) * 2.3;
          var prob = clamp(predict([x, y]), 0, 1);
          g.fillStyle = 'rgb(' + Math.round(lerp(219, 254, prob)) + ',' +
            Math.round(lerp(234, 226, prob)) + ',' +
            Math.round(lerp(254, 226, prob)) + ')';
          g.fillRect(px, py, cell, cell);
        }
      }
      split.train.forEach(function (t) {
        var cx = ((t.p[0] + 1.15) / 2.3) * W;
        var cy = ((1.15 - t.p[1]) / 2.3) * H;
        g.beginPath(); g.arc(cx, cy, 3.6, 0, Math.PI * 2);
        g.fillStyle = t.y ? '#e23b3b' : '#2f6bff'; g.fill();
      });
      split.test.forEach(function (t) {
        var cx = ((t.p[0] + 1.15) / 2.3) * W;
        var cy = ((1.15 - t.p[1]) / 2.3) * H;
        g.strokeStyle = t.y ? '#991b1b' : '#1e3a8a';
        g.lineWidth = 1.6;
        g.strokeRect(cx - 4, cy - 4, 8, 8);
        g.lineWidth = 1;
      });
      g.fillStyle = '#33415c'; g.font = '11px sans-serif';
      g.fillText('圓點=訓練集 方框=測試集', 8, 16);
      /* Metrics table */
      metricsBox.innerHTML = '';
      h('h3', null, '評估指標（75% 訓練 / 25% 測試）', metricsBox);
      var table = h('table', 'ailab-table', null, metricsBox);
      var thead = h('tr', null, null, table);
      ['指標', '訓練集', '測試集'].forEach(function (t) { h('th', null, t, thead); });
      [
        ['準確率 Accuracy', pct(trainM.acc), pct(testM.acc)],
        ['精確率 Precision', pct(trainM.precision), pct(testM.precision)],
        ['召回率 Recall', pct(trainM.recall), pct(testM.recall)],
        ['F1 分數', fmt(trainM.f1, 3), fmt(testM.f1, 3)],
        ['混淆矩陣 TP/TN/FP/FN',
          trainM.tp + '/' + trainM.tn + '/' + trainM.fp + '/' + trainM.fn,
          testM.tp + '/' + testM.tn + '/' + testM.fp + '/' + testM.fn]
      ].forEach(function (rowData) {
        var tr = h('tr', null, null, table);
        rowData.forEach(function (v) { h('td', null, v, tr); });
      });
      if (logIt) {
        logExperiment('經典 ML', {
          classifier: kind, param: param, dataset: datasetSel.get(), n: points.length
        }, { trainAcc: trainM.acc, testAcc: testM.acc, f1: testM.f1 });
        toast(ctx, '分類器已訓練並記錄實驗');
      }
    }

    function regen() {
      var data = makeDataset(datasetSel.get(), Math.round(nSlider.get()),
        noiseSlider.get(), rng);
      points = data.map(function (p) { return [p.x, p.y]; });
      labels = data.map(function (p) { return p.label; });
      resetKmeans();
      runClassifier();
    }
    regen();
  }

  /* ================================================================== */
  /* 15. Tab 8 — NLP：TF-IDF / 情緒 / Markov 聊天 / 斷詞                  */
  /* ================================================================== */

  var NLP_DOCS = [
    { title: '人工智慧入門', body: '人工智慧與機器學習正在改變世界。深度學習神經網路可以處理影像、語言與聲音，模型訓練需要大量資料。' },
    { title: '台灣夜市美食', body: '台灣夜市有珍珠奶茶、鹽酥雞與蚵仔煎。台北的夜市最熱鬧，美食吸引許多旅行的人。' },
    { title: '威士忌品飲指南', body: '威士忌的香氣來自橡木桶陳年。單一麥芽威士忌有花香、果香與煙燻味，品飲時加一點水可以打開香氣。未滿十八歲禁止飲酒。' },
    { title: '飛行模擬器', body: '飛行模擬器讓玩家在電腦上駕駛飛機，學習起飛、降落與導航。真實的天氣系統讓飛行更有挑戰。' },
    { title: '股票市場分析', body: '股票市場的價格受到公司財報與經濟數據影響。投資人分析市場趨勢，預測股價走勢，但投資有風險。' },
    { title: '半導體與晶片', body: '台灣的半導體產業領先全球，晶片製造需要精密的系統與演算法。人工智慧晶片需求快速成長。' },
    { title: '程式設計學習', body: '學習程式設計要從演算法與資料結構開始。每天寫程式、做專案，是進步最快的方法。' },
    { title: '百岳登山指南', body: '台灣有許多高山，登山前要看天氣預報，準備食物與裝備。玉山是台灣最高的山，風景非常美麗。' },
    { title: '自然語言處理', body: '自然語言處理讓電腦理解文字。斷詞、情緒分析與聊天機器人都是自然語言處理的應用，語言模型可以生成文字。' },
    { title: '法律常識', body: '法律保護每個人的權利。公司法、民法與商業登記法是常見的法規，查詢法條可以幫助理解權利義務。' },
    { title: '音樂與節奏', body: '音樂的節奏與和弦讓人快樂。學習樂器需要練習，鋼琴與吉他都是受歡迎的樂器。' },
    { title: '遊戲 AI', body: '遊戲人工智慧用搜尋演算法下棋。四子棋與黑白棋的 AI 會預測對手的下一步，選擇最佳化的一步。' }
  ];

  function tabNLP(ctx, root) {
    h('h2', 'ailab-h', '💬 自然語言處理 NLP', root);
    h('p', 'ailab-sub', 'TF-IDF 文件搜尋、詞典情緒分析、Markov 鏈聊天機器人與中文最大匹配斷詞。', root);
    moduleNote(root, 'NLP');

    /* ---- TF-IDF search ---- */
    var searchCard = card(root, 'TF-IDF 搜尋');
    var tfidf = buildTfidf(NLP_DOCS);
    h('p', 'ailab-kv', '文件庫 ' + NLP_DOCS.length + ' 篇 · 詞彙量 ' + tfidf.vocabSize +
      ' · 以餘弦相似度排序', searchCard);
    var searchRow = h('div', 'ailab-row', null, searchCard);
    var queryInput = textInput(searchRow, '查詢', '例如：人工智慧 模型 / 台灣 美食 / 晶片', 320);
    queryInput.value = '人工智慧 模型';
    btn('🔍 搜尋', searchRow, function () { doSearch(); });
    ['威士忌', '飛行 模擬器', '股票 市場', '聊天機器人', '登山 天氣'].forEach(function (q) {
      btn(q, searchRow, function () { queryInput.value = q; doSearch(); }, 'ghost small');
    });
    queryInput.addEventListener('keydown', function (ev) {
      if (ev.key === 'Enter') doSearch();
    });
    var resultsBox = h('div', null, null, searchCard);
    function doSearch() {
      var query = queryInput.value.trim();
      resultsBox.innerHTML = '';
      if (!query) { h('p', 'ailab-kv', '請輸入查詢關鍵字。', resultsBox); return; }
      var results = null;
      var engineRes = tryMod('NLP', ['createSearchEngine'], [NLP_DOCS.map(function (d) {
        return { title: d.title, text: d.body, body: d.body };
      })]);
      if (engineRes.ok && engineRes.value &&
          typeof engineRes.value.search === 'function') {
        try {
          var found = engineRes.value.search(query, 6, 'tfidf');
          if (Array.isArray(found)) {
            results = found.map(function (r) {
              var doc = r.doc || {};
              return {
                doc: { title: doc.title || r.title || '', body: doc.body || doc.text || '' },
                score: r.score || 0, hits: r.hits || []
              };
            });
          }
        } catch (e) { results = null; }
      }
      if (!results) results = tfidf.search(query, 6);
      var shown = results.filter(function (r) { return r.score > 0; });
      if (!shown.length) {
        h('p', 'ailab-kv', '找不到相關文件，換個關鍵字試試。', resultsBox);
        return;
      }
      shown.forEach(function (r, i) {
        var item = h('div', 'ailab-card', null, resultsBox);
        item.style.margin = '8px 0';
        item.style.padding = '10px 14px';
        var title = h('h3', null, (i + 1) + '. ' + r.doc.title, item);
        h('span', 'ailab-badge', '相似度 ' + fmt(r.score, 3), title);
        h('p', 'ailab-kv', r.doc.body, item);
        if (r.hits.length) {
          h('p', 'ailab-mono', '命中詞：' + r.hits.join('、'), item);
        }
        var track = h('div', 'ailab-bar-track', null, item);
        var fill = h('div', 'ailab-bar-fill', null, track);
        fill.style.width = clamp(r.score * 100, 2, 100) + '%';
      });
      logExperiment('NLP 搜尋', { query: query },
        { results: shown.length, topScore: shown[0].score });
    }
    doSearch();

    /* ---- Sentiment ---- */
    var sentCard = card(root, '情緒分析', '示意/教學', 'demo');
    h('p', 'ailab-sub', '詞典法：正負面詞加權（含「不」否定翻轉），分數經 tanh 正規化。', sentCard);
    var sentInput = h('textarea', 'ailab-textarea', null, sentCard);
    sentInput.value = '這家夜市的珍珠奶茶真的很好喝，我非常喜歡，推薦大家來！';
    var sentRow = h('div', 'ailab-row', null, sentCard);
    sentRow.style.margin = '8px 0';
    btn('😊 分析情緒', sentRow, function () { doSentiment(); });
    ['今天天氣很好，心情開心', '服務很差，東西難吃，我很失望',
      '我不喜歡這個無聊的遊戲', '這部電影精彩又有趣，演員很厲害'].forEach(function (s) {
      btn(s.slice(0, 10) + '…', sentRow, function () {
        sentInput.value = s; doSentiment();
      }, 'ghost small');
    });
    var sentOut = h('div', null, null, sentCard);
    function doSentiment() {
      var text = sentInput.value.trim();
      sentOut.innerHTML = '';
      if (!text) return;
      var result = null;
      var res = tryMod('NLP', ['sentiment', 'analyzeSentiment'], [text]);
      if (res.ok && res.value && typeof res.value.score === 'number') {
        result = {
          score: res.value.score,
          normalized: res.value.normalized !== undefined
            ? res.value.normalized : Math.tanh(res.value.score / 3),
          label: res.value.labelZh
            ? res.value.labelZh + (res.value.labelZh === '正面' ? ' 😊'
              : (res.value.labelZh === '負面' ? ' 😞' : ' 😐'))
            : '',
          hits: (res.value.hits || []).map(function (hit) {
            return {
              word: hit.word,
              value: hit.value !== undefined ? hit.value
                : (hit.contribution !== undefined ? hit.contribution : hit.weight || 0)
            };
          })
        };
        if (!result.label) {
          result.label = result.normalized > 0.15 ? '正面 😊'
            : (result.normalized < -0.15 ? '負面 😞' : '中性 😐');
        }
      } else {
        result = sentimentAnalyze(text);
      }
      var stats = statRow(sentOut, [
        { key: 'label', label: '情緒判定', value: result.label },
        { key: 'score', label: '原始分數', value: fmt(result.score, 1) },
        { key: 'norm', label: '正規化分數', value: fmt(result.normalized, 3) }
      ]);
      void stats;
      var track = h('div', 'ailab-bar-track', null, sentOut);
      track.style.height = '18px';
      track.style.position = 'relative';
      var fill = h('div', 'ailab-bar-fill', null, track);
      var half = 50;
      if (result.normalized >= 0) {
        fill.style.marginLeft = half + '%';
        fill.style.width = (result.normalized * 50) + '%';
        fill.style.background = '#1c9e5a';
      } else {
        fill.style.marginLeft = (half + result.normalized * 50) + '%';
        fill.style.width = (-result.normalized * 50) + '%';
        fill.style.background = '#e23b3b';
      }
      if (result.hits.length) {
        h('p', 'ailab-mono', '情緒詞：' + result.hits.map(function (hit) {
          return hit.word + ' (' + (hit.value > 0 ? '+' : '') + hit.value + ')';
        }).join('、'), sentOut);
      } else {
        h('p', 'ailab-kv', '未偵測到詞典中的情緒詞。', sentOut);
      }
      logExperiment('情緒分析', {}, { score: result.score, normalized: result.normalized });
    }
    doSentiment();

    /* ---- Segmentation ---- */
    var segCard = card(root, '中文斷詞（最大匹配）');
    var segInput = textInput(segCard, '輸入句子', '例如：我們正在研究人工智慧與機器學習', 420);
    segInput.value = '我們正在研究人工智慧與自然語言處理';
    var segRow = h('div', 'ailab-row', null, segCard);
    segRow.style.margin = '8px 0';
    btn('✂️ 斷詞', segRow, function () { doSegment(); });
    var segOut = h('p', null, '', segCard);
    segOut.style.lineHeight = '2';
    function doSegment() {
      var text = segInput.value.trim();
      segOut.innerHTML = '';
      if (!text) return;
      var words = null;
      var res = tryMod('NLP', ['segmentZh', 'segment', 'tokenize'], [text]);
      if (res.ok && Array.isArray(res.value) && res.value.length) words = res.value;
      else words = segmentZh(text);
      words.forEach(function (w) {
        var chip = h('span', 'ailab-badge', w, segOut);
        chip.style.fontSize = '13px';
        chip.style.padding = '3px 10px';
        chip.style.margin = '2px';
      });
      h('p', 'ailab-kv', '共 ' + words.length + ' 個詞（詞典 ' + ZH_DICT.length +
        ' 詞，未知字逐字切分）', segCard);
    }
    doSegment();

    /* ---- Markov chatbot ---- */
    var chatCard = card(root, 'Markov 聊天機器人', '示意/教學', 'demo');
    h('p', 'ailab-sub', '以文件庫 + 對話語料訓練的二階 Markov 鏈：依你的輸入找種子詞生成回覆，' +
      '語意不保證正確，純屬統計文字遊戲。', chatCard);
    var bot = new MarkovChain(2);
    var corpusText = NLP_DOCS.map(function (d) { return d.body; }).join('') +
      '你好，我是聊天機器人，很高興認識你。今天天氣很好，我們一起聊天吧。' +
      '你喜歡人工智慧嗎？我喜歡學習新的知識。謝謝你的問題，這是一個有趣的問題。' +
      '我覺得學習程式設計非常有趣，寫程式可以創造很多東西。' +
      '台灣的夜市美食很好吃，珍珠奶茶是我的最愛。' +
      '我們可以聊聊威士忌、飛行模擬器或是股票市場。';
    bot.train(corpusText);
    var chatBox = h('div', 'ailab-chat', null, chatCard);
    var chatRow = h('div', 'ailab-row', null, chatCard);
    chatRow.style.marginTop = '10px';
    var chatInput = textInput(chatRow, null, '輸入訊息…（Enter 送出）', 380);
    btn('送出', chatRow, function () { sendChat(); });
    btn('🎲 隨機生成一句', chatRow, function () {
      addMsg('bot', bot.generate('', 36, Math.random));
    }, 'ghost');
    function addMsg(who, text) {
      var msg = h('div', 'ailab-msg ' + who, text, chatBox);
      chatBox.scrollTop = chatBox.scrollHeight;
      return msg;
    }
    addMsg('bot', '你好！我是 Markov 聊天機器人 🤖 問我人工智慧、夜市美食或飛行模擬器吧。');
    function sendChat() {
      var text = chatInput.value.trim();
      if (!text) return;
      chatInput.value = '';
      addMsg('me', text);
      var thinking = addMsg('bot', '思考中…');
      ctx.later(function () {
        var reply = null;
        if (!chatCard._bot) {
          var botRes = tryMod('NLP', ['createChatbot'], [{}]);
          if (botRes.ok && botRes.value &&
              typeof botRes.value.reply === 'function') chatCard._bot = botRes.value;
        }
        if (chatCard._bot) {
          try {
            var botOut = chatCard._bot.reply(text);
            if (typeof botOut === 'string' && botOut.length) reply = botOut;
            else if (botOut && typeof botOut.response === 'string' &&
                botOut.response.length) reply = botOut.response;
          } catch (e) { reply = null; }
        }
        if (!reply) {
          var sentiment = sentimentAnalyze(text);
          if (/你好|嗨|hello|hi/i.test(text)) {
            reply = '你好！' + bot.generate('今天天氣', 28, Math.random);
          } else if (sentiment.normalized < -0.3) {
            reply = '聽起來你有點難過。' + bot.generate('我覺得', 28, Math.random);
          } else {
            reply = bot.generate(text, 36, Math.random);
          }
        }
        thinking.textContent = reply;
        chatBox.scrollTop = chatBox.scrollHeight;
        logExperiment('Markov 聊天', {}, { replyLength: reply.length });
      }, 350);
    }
    chatInput.addEventListener('keydown', function (ev) {
      if (ev.key === 'Enter') sendChat();
    });
  }

  /* ================================================================== */
  /* 16. Tab 9 — 電腦視覺：濾鏡管線 + OCR-lite                             */
  /* ================================================================== */

  function tabCV(ctx, root) {
    h('h2', 'ailab-h', '👁️ 電腦視覺', root);
    h('p', 'ailab-sub', '影像處理管線：灰階 → 高斯模糊 → Sobel 梯度 → Canny-lite 邊緣 / ' +
      'Otsu 二值化。每一步都可以單獨查看（before / after）。', root);
    moduleNote(root, 'CV');

    var cardEl = card(root, '濾鏡管線', '示意/教學', 'demo');
    var controls = h('div', 'ailab-row', null, cardEl);
    var sceneSel = select(controls, '測試影像', [
      { value: 'shapes', label: '幾何圖形' },
      { value: 'gradient', label: '漸層' },
      { value: 'checker', label: '棋盤格' }
    ], 'shapes', function () { regen(); });
    var stageSel = select(controls, '管線階段', [
      { value: 'gray', label: '1. 灰階原圖' },
      { value: 'blur', label: '2. 高斯模糊' },
      { value: 'sobel', label: '3. Sobel 梯度強度' },
      { value: 'canny', label: '4. Canny-lite 邊緣' },
      { value: 'otsu', label: '5. Otsu 二值化' },
      { value: 'sharpen', label: '銳化 Sharpen' },
      { value: 'emboss', label: '浮雕 Emboss' }
    ], 'canny', function () { apply(); });
    var lowSlider = slider(controls, 'Canny 低閾值', 10, 300, 5, 60,
      function (v) { return String(Math.round(v)); }, function () { apply(); });
    var highSlider = slider(controls, 'Canny 高閾值', 50, 600, 5, 180,
      function (v) { return String(Math.round(v)); }, function () { apply(); });
    btn('🎲 換一張圖', controls, function () { seed += 1; regen(); }, 'ghost');

    var row = h('div', 'ailab-row', null, cardEl);
    row.style.alignItems = 'flex-start';
    row.style.marginTop = '10px';
    var beforeCol = h('div', 'ailab-col', null, row);
    h('span', 'ailab-label', 'Before（原圖）', beforeCol);
    var beforeCanvas = makeCanvas(beforeCol, 320, 240);
    beforeCanvas.style.imageRendering = 'pixelated';
    var afterCol = h('div', 'ailab-col', null, row);
    h('span', 'ailab-label', 'After（處理後）', afterCol);
    var afterCanvas = makeCanvas(afterCol, 320, 240);
    afterCanvas.style.imageRendering = 'pixelated';
    var histCanvas = makeCanvas(cardEl, 680, 120);
    var cvStats = statRow(cardEl, [
      { key: 'stage', label: '階段' },
      { key: 'mean', label: '輸出平均值' },
      { key: 'edges', label: '邊緣像素比例' },
      { key: 'extra', label: '附加資訊' }
    ]);

    var seed = 11;
    var scene = null;
    function asCvImage(img) {
      var data = new Uint8ClampedArray(img.data.length);
      for (var i = 0; i < img.data.length; i++) data[i] = clamp(img.data[i], 0, 255);
      return { w: img.w, h: img.h, channels: 1, data: data };
    }
    function fromCvImage(out) {
      if (!out || !out.data || !out.w || !out.h) return null;
      var data = new Float32Array(out.w * out.h);
      var channels = out.channels || 1;
      for (var i = 0; i < data.length; i++) data[i] = out.data[i * channels];
      return { w: out.w, h: out.h, data: data };
    }
    function runStage(stage, img) {
      /* Prefer KOS.ai.CV (same {w,h,data} gray format) when available. */
      var cvImg = asCvImage(img);
      var cvOut = null, cvExtra = '';
      try {
        if (stage === 'canny') {
          var cr = tryMod('CV', ['canny'], [cvImg,
            { low: lowSlider.get(), high: highSlider.get() }]);
          if (cr.ok) { cvOut = fromCvImage(cr.value); cvExtra = 'KOS.ai.CV.canny'; }
        } else if (stage === 'otsu') {
          var or = tryMod('CV', ['otsu'], [cvImg]);
          if (or.ok && or.value && or.value.image) {
            cvOut = fromCvImage(or.value.image);
            cvExtra = 'KOS.ai.CV.otsu · 閾值 = ' + or.value.threshold;
          }
        } else if (stage === 'sobel') {
          var sr = tryMod('CV', ['sobelMagnitude'], [cvImg]);
          if (sr.ok) { cvOut = fromCvImage(sr.value); cvExtra = 'KOS.ai.CV.sobelMagnitude'; }
        } else if (stage === 'blur') {
          var br = tryMod('CV', ['gaussianBlur'], [cvImg, 1.2]);
          if (br.ok) { cvOut = fromCvImage(br.value); cvExtra = 'KOS.ai.CV.gaussianBlur'; }
        } else if (stage === 'sharpen' || stage === 'emboss') {
          var fr = tryMod('CV', [stage], [cvImg]);
          if (fr.ok) { cvOut = fromCvImage(fr.value); cvExtra = 'KOS.ai.CV.' + stage; }
        }
      } catch (e) { cvOut = null; }
      if (cvOut) return { img: cvOut, extra: cvExtra };
      switch (stage) {
        case 'gray': return { img: img, extra: '原始灰階' };
        case 'blur': return { img: convGray(img, KERNELS.gaussian.k), extra: '3×3 高斯核' };
        case 'sobel': {
          var grad = sobelMagnitude(convGray(img, KERNELS.gaussian.k));
          return { img: grad, extra: '梯度強度（已正規化顯示）' };
        }
        case 'canny':
          return {
            img: cannyLite(img, lowSlider.get(), highSlider.get()),
            extra: 'NMS + 雙閾值遲滯連接'
          };
        case 'otsu': {
          var otsu = otsuThreshold(img);
          return { img: otsu.img, extra: 'Otsu 閾值 = ' + otsu.threshold };
        }
        case 'sharpen':
          return { img: convGray(img, KERNELS.sharpen.k), extra: '銳化核' };
        case 'emboss':
          return { img: convGray(img, KERNELS.emboss.k, null, 128), extra: '浮雕核 +128' };
        default: return { img: img, extra: '' };
      }
    }
    function drawHistogram(img) {
      var hist = new Array(32).fill(0);
      var maxV = 0, i;
      for (i = 0; i < img.data.length; i++) maxV = Math.max(maxV, img.data[i]);
      for (i = 0; i < img.data.length; i++) {
        var bin = clamp(Math.floor(img.data[i] / (maxV + 1e-9) * 32), 0, 31);
        hist[bin]++;
      }
      var g = histCanvas.getContext('2d');
      var W = histCanvas.width, H = histCanvas.height;
      g.clearRect(0, 0, W, H);
      g.fillStyle = '#fff'; g.fillRect(0, 0, W, H);
      var maxCount = Math.max.apply(null, hist);
      var bw = (W - 50) / 32;
      hist.forEach(function (count, idx) {
        var bh = (count / maxCount) * (H - 34);
        g.fillStyle = '#2f6bff';
        g.fillRect(40 + idx * bw, H - 22 - bh, bw - 2, bh);
      });
      g.fillStyle = '#7a8aa5'; g.font = '10px sans-serif';
      g.fillText('輸出直方圖（32 bins）', 40, 12);
      g.fillText('0', 40, H - 8);
      g.fillText(fmt(maxV, 0), W - 44, H - 8);
    }
    function apply() {
      if (!scene) return;
      drawGray(beforeCanvas, scene);
      beforeCanvas.style.width = '320px'; beforeCanvas.style.height = '240px';
      var stage = stageSel.get();
      var result = runStage(stage, scene);
      drawGray(afterCanvas, result.img);
      afterCanvas.style.width = '320px'; afterCanvas.style.height = '240px';
      drawHistogram(result.img);
      var mean = 0, edgeCount = 0;
      for (var i = 0; i < result.img.data.length; i++) {
        mean += result.img.data[i];
        if (result.img.data[i] > 200) edgeCount++;
      }
      mean /= Math.max(1, result.img.data.length);
      cvStats.stage.textContent = stageSel.el.options[stageSel.el.selectedIndex].text;
      cvStats.mean.textContent = fmt(mean, 1);
      cvStats.edges.textContent = pct(edgeCount / result.img.data.length);
      cvStats.extra.textContent = result.extra;
    }
    function regen() {
      scene = generateScene(160, 120, seed, sceneSel.get());
      apply();
    }
    regen();
    btn('💾 記錄管線實驗', cardEl, function () {
      logExperiment('電腦視覺', { stage: stageSel.get(), scene: sceneSel.get() },
        { low: lowSlider.get(), high: highSlider.get() });
      toast(ctx, '已記錄實驗');
    }, 'ghost');

    /* ---- OCR-lite ---- */
    var ocrCard = card(root, 'OCR-lite 數字辨識', '示意/教學', 'demo');
    h('p', 'ailab-sub', '產生一串數字影像 → Otsu 二值化 → 連通元件切割 → 與字形模板比對。' +
      '僅支援印刷體數字，非真實 OCR 引擎。', ocrCard);
    var ocrRow = h('div', 'ailab-row', null, ocrCard);
    var ocrInput = textInput(ocrRow, '要渲染的數字串', '例如 20261215', 200);
    ocrInput.value = '20261215';
    btn('🔤 渲染並辨識', ocrRow, function () { runOcr(); });
    btn('🎲 隨機數字', ocrRow, function () {
      var s = '';
      for (var i = 0; i < 6; i++) s += Math.floor(Math.random() * 10);
      ocrInput.value = s;
      runOcr();
    }, 'ghost');
    var ocrCanvas = makeCanvas(ocrCard, 560, 110);
    ocrCanvas.style.imageRendering = 'pixelated';
    var ocrOut = h('p', 'ailab-kv', '', ocrCard);
    ocrOut.style.fontSize = '15px';

    function runOcr() {
      var text = ocrInput.value.replace(/[^0-9]/g, '').slice(0, 12) || '12345';
      var rngOcr = makeRng(31337);
      var cellW = 44, cellH = 64, pad = 12;
      var w = pad * 2 + text.length * cellW;
      var hgt = cellH + pad * 2;
      var img = { w: w, h: hgt, data: new Float32Array(w * hgt).fill(245) };
      var templates = [];
      for (var d = 0; d < 10; d++) templates.push(glyphSample(d, makeRng(100 + d), 14));
      text.split('').forEach(function (ch, idx) {
        var glyph = glyphSample(Number(ch), rngOcr, 14);
        for (var y = 0; y < cellH; y++) {
          for (var x = 0; x < cellW - 8; x++) {
            var gx = Math.floor(x / (cellW - 8) * 14);
            var gy = Math.floor(y / cellH * 14);
            var v = glyph[gy * 14 + gx];
            if (v > 0.25) {
              img.data[(pad + y) * w + pad + idx * cellW + x] = 30;
            }
          }
        }
      });
      var binary = otsuThreshold(img).img;
      drawGray(ocrCanvas, binary);
      ocrCanvas.style.width = Math.min(680, w * 1.4) + 'px';
      ocrCanvas.style.height = (hgt * 1.4) + 'px';
      /* Segment by vertical projection, then template-match each glyph. */
      var colHasInk = [];
      for (var x = 0; x < w; x++) {
        var ink = false;
        for (var y = 0; y < hgt; y++) {
          if (binary.data[y * w + x] < 128) { ink = true; break; }
        }
        colHasInk.push(ink);
      }
      var segments = [], inSeg = false, segStart = 0;
      for (x = 0; x <= w; x++) {
        var has = x < w && colHasInk[x];
        if (has && !inSeg) { inSeg = true; segStart = x; }
        if (!has && inSeg) {
          inSeg = false;
          if (x - segStart > 3) segments.push([segStart, x]);
        }
      }
      var recognized = '', confidences = [];
      segments.forEach(function (seg) {
        var sample = new Array(196).fill(0);
        for (var gy = 0; gy < 14; gy++) {
          for (var gx = 0; gx < 14; gx++) {
            var sx = Math.floor(seg[0] + gx / 14 * (seg[1] - seg[0]));
            var sy = Math.floor(pad + gy / 14 * cellH);
            sample[gy * 14 + gx] = binary.data[clamp(sy, 0, hgt - 1) * w + clamp(sx, 0, w - 1)] < 128 ? 1 : 0;
          }
        }
        var bestDigit = 0, bestScore = -Infinity, second = -Infinity;
        templates.forEach(function (tpl, digit) {
          var score = 0;
          for (var i = 0; i < 196; i++) {
            score += (sample[i] > 0.5) === (tpl[i] > 0.35) ? 1 : -1;
          }
          if (score > bestScore) { second = bestScore; bestScore = score; bestDigit = digit; }
          else if (score > second) second = score;
        });
        recognized += bestDigit;
        confidences.push(clamp((bestScore - second) / 60, 0, 1));
      });
      var correct = 0;
      for (var i = 0; i < Math.min(text.length, recognized.length); i++) {
        if (text[i] === recognized[i]) correct++;
      }
      ocrOut.textContent = '原始：' + text + '　→　辨識結果：' + (recognized || '（無）') +
        '　·　切割出 ' + segments.length + ' 個字元 · 正確率 ' +
        pct(text.length ? correct / text.length : 0) +
        ' · 平均信心 ' + pct(confidences.length
          ? confidences.reduce(function (a, b) { return a + b; }, 0) / confidences.length : 0);
      logExperiment('OCR-lite', { text: text },
        { accuracy: text.length ? correct / text.length : 0 });
    }
    runOcr();
  }

  /* ================================================================== */
  /* 17. Tab 10 — 遊戲 AI：四子棋 + 黑白棋                                 */
  /* ================================================================== */

  function tabGames(ctx, root) {
    h('h2', 'ailab-h', '♟️ 遊戲 AI', root);
    h('p', 'ailab-sub', '與 Minimax + α-β 剪枝 AI 對弈。難度決定搜尋深度：' +
      '簡單偶爾隨機、普通中等深度、困難深搜尋。', root);
    moduleNote(root, 'Games');

    var diffRow = h('div', 'ailab-row', null, root);
    var diffSel = select(diffRow, 'AI 難度', [
      { value: 'easy', label: '簡單（淺搜尋+隨機）' },
      { value: 'normal', label: '普通' },
      { value: 'hard', label: '困難（深搜尋）' }
    ], 'normal');
    var score = { player: 0, ai: 0, draw: 0 };
    var scoreLabel = h('span', 'ailab-kv', '', diffRow);
    function renderScore() {
      scoreLabel.textContent = '戰績 — 你 ' + score.player + ' 勝 · AI ' +
        score.ai + ' 勝 · 和局 ' + score.draw;
    }
    renderScore();

    /* ---- Connect Four ---- */
    var c4Card = card(root, '四子棋 Connect Four（你 = 紅，AI = 黃）');
    var c4Status = h('p', 'ailab-kv', '點擊任一欄落子，先連成四子者勝。', c4Card);
    var c4BoardEl = h('div', 'ailab-board', null, c4Card);
    c4BoardEl.style.gridTemplateColumns = 'repeat(7, 42px)';
    var c4BtnRow = h('div', 'ailab-row', null, c4Card);
    c4BtnRow.style.marginTop = '10px';
    btn('↺ 新對局', c4BtnRow, function () { resetC4(); }, 'ghost');
    btn('🤖 AI 先手', c4BtnRow, function () { resetC4(); aiMoveC4(); }, 'ghost');
    var c4Cells = [];
    var c4Board = c4Empty(), c4Over = false, c4Thinking = false;
    for (var r = 0; r < C4.ROWS; r++) {
      c4Cells.push([]);
      for (var c = 0; c < C4.COLS; c++) {
        (function (col) {
          var cell = h('button', 'ailab-cell', null, c4BoardEl);
          cell.type = 'button';
          cell.addEventListener('click', function () { playerMoveC4(col); });
          c4Cells[r].push(cell);
        })(c);
      }
    }
    function renderC4(winCells) {
      for (var rr = 0; rr < C4.ROWS; rr++) {
        for (var cc = 0; cc < C4.COLS; cc++) {
          var v = c4Board[rr][cc];
          c4Cells[rr][cc].className = 'ailab-cell' +
            (v === 1 ? ' red' : (v === 2 ? ' yellow' : '')) +
            (winCells && winCells.some(function (w) { return w[0] === rr && w[1] === cc; })
              ? ' win' : '');
        }
      }
    }
    function resetC4() {
      c4Board = c4Empty();
      c4Over = false; c4Thinking = false;
      c4Status.textContent = '新對局開始，點擊任一欄落子。';
      renderC4();
    }
    function finishC4(result) {
      c4Over = true;
      renderC4(result.cells);
      if (result.player === 1) {
        score.player++;
        c4Status.textContent = '🎉 你贏了！漂亮的四連。';
      } else if (result.player === 2) {
        score.ai++;
        c4Status.textContent = '🤖 AI 獲勝，再挑戰一次吧。';
      } else {
        score.draw++;
        c4Status.textContent = '🤝 和局，棋盤已滿。';
      }
      renderScore();
      logExperiment('四子棋', { difficulty: diffSel.get() },
        { winner: result.player });
    }
    function playerMoveC4(col) {
      if (c4Over || c4Thinking) return;
      if (c4Board[0][col]) { toast(ctx, '這一欄已滿'); return; }
      c4Drop(c4Board, col, 1);
      renderC4();
      var result = c4Winner(c4Board);
      if (result) { finishC4(result); return; }
      aiMoveC4();
    }
    function aiMoveC4() {
      if (c4Over) return;
      c4Thinking = true;
      c4Status.textContent = '🤖 AI 思考中…';
      ctx.later(function () {
        c4Thinking = false;
        if (c4Over || ctx.closed) return;
        var depth = diffSel.get() === 'easy' ? 2 : (diffSel.get() === 'hard' ? 7 : 5);
        var col = null;
        var res = tryMod('Games', ['connect4BestMove', 'bestMoveConnect4'],
          [c4Board.map(function (row) { return row.slice(); }), 2, depth]);
        if (res.ok && typeof res.value === 'number' &&
            res.value >= 0 && res.value < C4.COLS && !c4Board[0][res.value]) {
          col = res.value;
        } else if (diffSel.get() === 'easy' && Math.random() < 0.35) {
          var open = [];
          for (var c = 0; c < C4.COLS; c++) if (!c4Board[0][c]) open.push(c);
          col = open[Math.floor(Math.random() * open.length)];
        } else {
          col = c4Minimax(c4Board, depth, -Infinity, Infinity, true, 2).col;
        }
        if (col === undefined || col === null || c4Board[0][col]) {
          for (var cc = 0; cc < C4.COLS; cc++) {
            if (!c4Board[0][cc]) { col = cc; break; }
          }
        }
        c4Drop(c4Board, col, 2);
        renderC4();
        var result = c4Winner(c4Board);
        if (result) { finishC4(result); return; }
        c4Status.textContent = 'AI 下在第 ' + (col + 1) + ' 欄，輪到你。';
      }, 60);
    }
    resetC4();

    /* ---- Othello ---- */
    var otCard = card(root, '黑白棋 Othello（你 = 黑，AI = 白）');
    var otStatus = h('p', 'ailab-kv', '點擊提示格落子，夾住對方棋子即可翻面。', otCard);
    var otBoardEl = h('div', 'ailab-othello', null, otCard);
    otBoardEl.style.gridTemplateColumns = 'repeat(8, 42px)';
    var otBtnRow = h('div', 'ailab-row', null, otCard);
    otBtnRow.style.marginTop = '10px';
    btn('↺ 新對局', otBtnRow, function () { resetOthello(); }, 'ghost');
    btn('💡 提示最佳一步', otBtnRow, function () { hintOthello(); }, 'ghost');
    var otCells = [];
    var otBoard = othelloEmpty(), otOver = false, otThinking = false, otHint = null;
    for (var orow = 0; orow < 8; orow++) {
      otCells.push([]);
      for (var ocol = 0; ocol < 8; ocol++) {
        (function (rr, cc) {
          var sq = h('button', 'ailab-sq', null, otBoardEl);
          sq.type = 'button';
          sq.addEventListener('click', function () { playerMoveOthello(rr, cc); });
          otCells[rr].push(sq);
        })(orow, ocol);
      }
    }
    function otCounts() {
      var black = 0, white = 0;
      otBoard.forEach(function (row) {
        row.forEach(function (v) {
          if (v === 1) black++; else if (v === 2) white++;
        });
      });
      return { black: black, white: white };
    }
    function renderOthello() {
      var moves = otOver ? [] : othelloMoves(otBoard, 1);
      var moveSet = {};
      moves.forEach(function (m) { moveSet[m.r + ',' + m.c] = 1; });
      for (var rr = 0; rr < 8; rr++) {
        for (var cc = 0; cc < 8; cc++) {
          var sq = otCells[rr][cc];
          sq.innerHTML = '';
          sq.style.outline = (otHint && otHint.r === rr && otHint.c === cc)
            ? '3px solid #f59e0b' : '';
          var v = otBoard[rr][cc];
          if (v) {
            var disc = h('div', 'disc', null, sq);
            disc.style.background = v === 1 ? '#111827' : '#f8fafc';
            disc.style.boxShadow = '0 1px 3px rgba(0,0,0,.35)';
          } else if (moveSet[rr + ',' + cc] && !otThinking) {
            h('div', 'hint', null, sq);
          }
        }
      }
      var counts = otCounts();
      if (!otOver) {
        otStatus.textContent = '黑（你）' + counts.black + ' · 白（AI）' + counts.white +
          (otThinking ? ' · 🤖 AI 思考中…' : ' · 輪到你，可下 ' + moves.length + ' 處');
      }
    }
    function resetOthello() {
      otBoard = othelloEmpty();
      otOver = false; otThinking = false; otHint = null;
      renderOthello();
    }
    function finishOthello() {
      otOver = true;
      var counts = otCounts();
      renderOthello();
      if (counts.black > counts.white) {
        score.player++;
        otStatus.textContent = '🎉 你贏了！黑 ' + counts.black + ' : 白 ' + counts.white;
      } else if (counts.white > counts.black) {
        score.ai++;
        otStatus.textContent = '🤖 AI 獲勝。黑 ' + counts.black + ' : 白 ' + counts.white;
      } else {
        score.draw++;
        otStatus.textContent = '🤝 和局 ' + counts.black + ' : ' + counts.white;
      }
      renderScore();
      logExperiment('黑白棋', { difficulty: diffSel.get() },
        { black: counts.black, white: counts.white });
    }
    function afterOthelloMove() {
      var aiMoves = othelloMoves(otBoard, 2);
      var playerMoves = othelloMoves(otBoard, 1);
      if (!aiMoves.length && !playerMoves.length) { finishOthello(); return; }
      if (!aiMoves.length) {
        toast(ctx, 'AI 無處可下，跳過一回合');
        renderOthello();
        return;
      }
      aiMoveOthello();
    }
    function playerMoveOthello(r, c) {
      if (otOver || otThinking) return;
      var flips = othelloFlips(otBoard, r, c, 1);
      if (!flips.length) { toast(ctx, '這裡不能下（必須夾住白棋）'); return; }
      otHint = null;
      otBoard = othelloApply(otBoard, { r: r, c: c, flips: flips }, 1);
      renderOthello();
      afterOthelloMove();
    }
    function aiMoveOthello() {
      otThinking = true;
      renderOthello();
      ctx.later(function () {
        otThinking = false;
        if (otOver || ctx.closed) return;
        var empties = 64 - otCounts().black - otCounts().white;
        var depth = diffSel.get() === 'easy' ? 1 : (diffSel.get() === 'hard' ? 5 : 3);
        if (empties <= 10 && diffSel.get() !== 'easy') depth = Math.max(depth, 7);
        var move = null;
        var res = tryMod('Games', ['othelloBestMove', 'bestMoveOthello'],
          [otBoard.map(function (row) { return row.slice(); }), 2, depth]);
        if (res.ok && res.value && typeof res.value.r === 'number') {
          var flips = othelloFlips(otBoard, res.value.r, res.value.c, 2);
          if (flips.length) move = { r: res.value.r, c: res.value.c, flips: flips };
        }
        if (!move) {
          if (diffSel.get() === 'easy' && Math.random() < 0.3) {
            var moves = othelloMoves(otBoard, 2);
            move = moves[Math.floor(Math.random() * moves.length)];
          } else {
            move = othelloMinimax(otBoard, depth, -Infinity, Infinity, 2, 2).move;
          }
        }
        if (move) otBoard = othelloApply(otBoard, move, 2);
        var playerMoves = othelloMoves(otBoard, 1);
        var aiMoves = othelloMoves(otBoard, 2);
        if (!playerMoves.length && !aiMoves.length) { finishOthello(); return; }
        renderOthello();
        if (!playerMoves.length) {
          toast(ctx, '你無處可下，AI 繼續');
          ctx.later(function () { if (!otOver) aiMoveOthello(); }, 500);
        }
      }, 60);
    }
    function hintOthello() {
      if (otOver || otThinking) return;
      var result = othelloMinimax(otBoard, 4, -Infinity, Infinity, 1, 1);
      if (result.move) {
        otHint = result.move;
        renderOthello();
        toast(ctx, '💡 建議下在 (' + (result.move.r + 1) + ', ' +
          (result.move.c + 1) + ')，可翻 ' + result.move.flips.length + ' 子');
      }
    }
    resetOthello();
  }

  /* ================================================================== */
  /* 18. Tab 11 — 生成藝術（GAN-lite 概念示意）                            */
  /* ================================================================== */

  function latentPattern(g, W, H, latent, style) {
    var img = g.createImageData(W, H);
    var seed = latent.reduce(function (s, v, i) { return s + v * (i + 3) * 17.31; }, 0);
    for (var y = 0; y < H; y++) {
      for (var x = 0; x < W; x++) {
        var u = x / W * 2 - 1, v = y / H * 2 - 1;
        var r = Math.hypot(u, v);
        var theta = Math.atan2(v, u);
        var n1 = Math.sin(u * (3 + latent[0] * 6) + seed) *
          Math.cos(v * (3 + latent[1] * 6) - seed * 0.7);
        var n2 = Math.sin(r * (6 + latent[2] * 14) - theta * Math.round(2 + latent[3] * 7));
        var n3 = Math.sin((u + v) * (4 + latent[4] * 10) + n1 * 3.2);
        var t = clamp(0.5 + (n1 * 0.4 + n2 * 0.35 + n3 * 0.35), 0, 1);
        var hue = (style.hue + t * style.hueRange + latent[5] * 90) % 360;
        var light = 18 + t * 62;
        var sat = style.sat;
        /* HSL -> RGB */
        var c = (1 - Math.abs(2 * light / 100 - 1)) * sat / 100;
        var xx = c * (1 - Math.abs(((hue / 60) % 2) - 1));
        var m = light / 100 - c / 2;
        var rgb;
        if (hue < 60) rgb = [c, xx, 0];
        else if (hue < 120) rgb = [xx, c, 0];
        else if (hue < 180) rgb = [0, c, xx];
        else if (hue < 240) rgb = [0, xx, c];
        else if (hue < 300) rgb = [xx, 0, c];
        else rgb = [c, 0, xx];
        var idx = (y * W + x) * 4;
        img.data[idx] = (rgb[0] + m) * 255;
        img.data[idx + 1] = (rgb[1] + m) * 255;
        img.data[idx + 2] = (rgb[2] + m) * 255;
        img.data[idx + 3] = 255;
      }
    }
    g.putImageData(img, 0, 0);
  }

  function tabGenerative(ctx, root) {
    h('h2', 'ailab-h', '🎨 生成藝術', root);
    note(root, '⚠️ 本頁為 GAN 概念示意/教學：以下圖案由潛在向量（latent vector）驅動的' +
      '程序化函數生成，並非真實 GAN / 擴散模型輸出。真實生成模型需要大型神經網路與訓練資料，' +
      '此處僅演示「潛在空間插值」與「風格參數」的概念。');

    var cardEl = card(root, '潛在空間插值（Latent Interpolation）', '示意/教學', 'demo');
    h('p', 'ailab-sub', '左右兩端是兩個隨機潛在向量，中間 6 格是線性插值——' +
      '在真實 GAN 中，沿潛在空間移動會讓生成影像平滑變形。', cardEl);
    var stripRow = h('div', 'ailab-row', null, cardEl);
    stripRow.style.alignItems = 'flex-start';
    var stripCanvases = [];
    for (var i = 0; i < 8; i++) {
      var col = h('div', 'ailab-col', null, stripRow);
      var c = makeCanvas(col, 84, 84);
      h('span', 'ailab-label', i === 0 ? 'z₀ 起點' : (i === 7 ? 'z₁ 終點' : 't=' + (i / 7).toFixed(2)), col);
      stripCanvases.push(c);
    }
    var styleRow = h('div', 'ailab-row', null, cardEl);
    styleRow.style.marginTop = '10px';
    var hueSlider = slider(styleRow, '基礎色相', 0, 360, 1, 210,
      function (v) { return Math.round(v) + '°'; }, function () { drawStrip(); });
    var rangeSlider = slider(styleRow, '色相範圍', 20, 320, 1, 160,
      function (v) { return Math.round(v) + '°'; }, function () { drawStrip(); });
    var satSlider = slider(styleRow, '飽和度', 10, 100, 1, 72,
      function (v) { return Math.round(v) + '%'; }, function () { drawStrip(); });
    var btnRow = h('div', 'ailab-row', null, cardEl);
    btnRow.style.marginTop = '10px';
    var animBtn = btn('▶ 播放插值動畫', btnRow, function () { toggleAnim(); });
    btn('🎲 隨機新潛在向量', btnRow, function () { randomizeLatents(); }, 'ghost');

    var rng = makeRng(555);
    var z0 = [], z1 = [], animating = false, animT = 0;
    function randomLatent() {
      var z = [];
      for (var i = 0; i < 6; i++) z.push(rng());
      return z;
    }
    function currentStyle() {
      return { hue: hueSlider.get(), hueRange: rangeSlider.get(), sat: satSlider.get() };
    }
    function drawStrip() {
      stripCanvases.forEach(function (canvas, idx) {
        var t = idx / 7;
        var z = z0.map(function (v, k) { return lerp(v, z1[k], t); });
        latentPattern(canvas.getContext('2d'), canvas.width, canvas.height, z, currentStyle());
      });
    }
    function randomizeLatents() {
      z0 = randomLatent();
      z1 = randomLatent();
      drawStrip();
    }
    var mainCanvas = makeCanvas(cardEl, 340, 340);
    mainCanvas.style.marginTop = '12px';
    function drawMain(t) {
      var z = z0.map(function (v, k) { return lerp(v, z1[k], t); });
      latentPattern(mainCanvas.getContext('2d'), 170, 170, z, currentStyle());
      mainCanvas.style.width = '340px';
      mainCanvas.style.height = '340px';
      mainCanvas.style.imageRendering = 'auto';
    }
    function toggleAnim() {
      animating = !animating;
      animBtn.textContent = animating ? '⏸ 暫停動畫' : '▶ 播放插值動畫';
      if (animating) {
        ctx.startLoop('gen-anim', function (dt) {
          animT += dt / 4200;
          var phase = animT % 2;
          var t = phase < 1 ? phase : 2 - phase;
          var smooth = t * t * (3 - 2 * t);
          drawMain(smooth);
        });
      } else {
        ctx.stopLoop('gen-anim');
      }
    }
    randomizeLatents();
    drawMain(0);

    /* ---- Style pattern generator ---- */
    var styleCard = card(root, '風格圖案產生器', '示意/教學', 'demo');
    h('p', 'ailab-sub', '調整潛在向量各維度，即時觀察圖案變化——' +
      '類似真實模型中「風格向量」控制生成結果的概念。', styleCard);
    var styleCanvas = makeCanvas(styleCard, 300, 300);
    var latentSliders = [];
    var sliderBox = h('div', 'ailab-row', null, styleCard);
    sliderBox.style.marginTop = '10px';
    var latentNames = ['紋理頻率 X', '紋理頻率 Y', '放射密度', '對稱階數', '扭曲強度', '色相偏移'];
    latentNames.forEach(function (name, idx) {
      latentSliders.push(slider(sliderBox, 'z' + idx + ' ' + name, 0, 1, 0.01,
        0.2 + idx * 0.12, function (v) { return v.toFixed(2); },
        function () { drawStyle(); }));
    });
    function drawStyle() {
      var z = latentSliders.map(function (s) { return s.get(); });
      latentPattern(styleCanvas.getContext('2d'), 200, 200, z, currentStyle());
      styleCanvas.style.width = '300px';
      styleCanvas.style.height = '300px';
    }
    var styleBtnRow = h('div', 'ailab-row', null, styleCard);
    styleBtnRow.style.marginTop = '10px';
    btn('🎲 隨機風格', styleBtnRow, function () {
      latentSliders.forEach(function (s) { s.set(Math.random()); });
      drawStyle();
    }, 'ghost');
    btn('💾 存到檔案系統', styleBtnRow, function () {
      try {
        var dataUrl = styleCanvas.toDataURL('image/png');
        fsMkdir(EXP_DIR);
        var path = EXP_DIR + '/generative-' + Date.now() + '.txt';
        var ok = fsWrite(path, dataUrl);
        if (ok) toast(ctx, '已儲存 PNG data URL 至 ' + path);
        else toast(ctx, '檔案系統不可用，無法儲存');
        logExperiment('生成藝術', { style: currentStyle() }, {});
      } catch (e) {
        toast(ctx, '儲存失敗：' + e.message);
      }
    }, 'ghost');
    drawStyle();
  }

  /* ================================================================== */
  /* 19. Tab 12 — 實驗紀錄 tracker                                        */
  /* ================================================================== */

  function tabExperiments(ctx, root) {
    h('h2', 'ailab-h', '📋 實驗紀錄', root);
    h('p', 'ailab-sub', '所有分頁的訓練/對弈/分析都會自動記錄到此（' + EXP_FILE +
      '，並同步 KOS.storage）。可篩選、比較指標趨勢與匯出 JSON。', root);

    var cardEl = card(root, '紀錄列表');
    var controls = h('div', 'ailab-row', null, cardEl);
    var filterSel = select(controls, '篩選模組', [{ value: '', label: '全部模組' }],
      '', function () { render(); });
    btn('🔄 重新整理', controls, function () { render(); }, 'ghost');
    btn('⬇ 匯出 JSON 到檔案系統', controls, function () { exportJson(); });
    btn('🗑 清除全部紀錄', controls, function () {
      clearExperiments();
      toast(ctx, '實驗紀錄已清除');
      render();
    }, 'warn');

    var chartCanvas = makeCanvas(cardEl, 720, 200);
    chartCanvas.style.margin = '12px 0';
    var tableBox = h('div', 'ailab-scroll', null, cardEl);
    var stats = statRow(cardEl, [
      { key: 'total', label: '總紀錄數' },
      { key: 'shown', label: '顯示中' },
      { key: 'modules', label: '模組種類' },
      { key: 'storage', label: '儲存位置' }
    ]);
    stats.storage.textContent = EXP_FILE;

    function refreshFilterOptions(list) {
      var current = filterSel.get();
      var modules = [];
      list.forEach(function (e) {
        if (modules.indexOf(e.module) < 0) modules.push(e.module);
      });
      filterSel.el.innerHTML = '';
      var all = h('option', null, '全部模組', filterSel.el);
      all.value = '';
      modules.forEach(function (m) {
        var opt = h('option', null, m, filterSel.el);
        opt.value = m;
        if (m === current) opt.selected = true;
      });
    }
    function primaryMetric(entry) {
      var keys = ['accuracy', 'testAcc', 'successRate', 'best', 'loss',
        'inertia', 'bestLength', 'score', 'topScore'];
      for (var i = 0; i < keys.length; i++) {
        if (typeof entry.metrics[keys[i]] === 'number') {
          return { key: keys[i], value: entry.metrics[keys[i]] };
        }
      }
      var anyKey = Object.keys(entry.metrics).filter(function (k) {
        return typeof entry.metrics[k] === 'number';
      })[0];
      return anyKey ? { key: anyKey, value: entry.metrics[anyKey] } : null;
    }
    function render() {
      var list = loadExperiments();
      refreshFilterOptions(list);
      var filter = filterSel.get();
      var shown = list.filter(function (e) { return !filter || e.module === filter; });
      stats.total.textContent = String(list.length);
      stats.shown.textContent = String(shown.length);
      var moduleSet = {};
      list.forEach(function (e) { moduleSet[e.module] = 1; });
      stats.modules.textContent = String(Object.keys(moduleSet).length);

      /* Compare chart: primary metric per module over time. */
      var byModule = {};
      shown.forEach(function (e) {
        var pm = primaryMetric(e);
        if (!pm) return;
        if (!byModule[e.module]) byModule[e.module] = [];
        byModule[e.module].push(pm.value);
      });
      var series = Object.keys(byModule).slice(0, 6).map(function (m, i) {
        return { label: m, data: byModule[m], color: PALETTE[i % PALETTE.length] };
      });
      drawLineChart(chartCanvas, series, { xLabel: '實驗序號 →', yLabel: '主要指標' });

      tableBox.innerHTML = '';
      if (!shown.length) {
        h('p', 'ailab-kv', '尚無實驗紀錄——去其他分頁訓練一個模型吧！', tableBox);
        return;
      }
      var table = h('table', 'ailab-table', null, tableBox);
      var thead = h('tr', null, null, table);
      ['時間', '模組', '參數', '指標', '備註'].forEach(function (t) {
        h('th', null, t, thead);
      });
      shown.slice().reverse().slice(0, 120).forEach(function (e) {
        var tr = h('tr', null, null, table);
        h('td', 'ailab-mono', timeStr(e.time), tr);
        h('td', null, e.module, tr);
        h('td', 'ailab-mono', Object.keys(e.params).map(function (k) {
          return k + '=' + e.params[k];
        }).join(', ') || '—', tr);
        h('td', 'ailab-mono', Object.keys(e.metrics).map(function (k) {
          var v = e.metrics[k];
          return k + '=' + (typeof v === 'number' ? fmt(v, 3) : v);
        }).join(', ') || '—', tr);
        h('td', null, e.note || '', tr);
      });
    }
    function exportJson() {
      var list = loadExperiments();
      var payload = JSON.stringify({
        exportedAt: new Date().toISOString(),
        app: 'ai-lab',
        count: list.length,
        experiments: list
      }, null, 2);
      fsMkdir(EXP_DIR);
      var path = EXP_DIR + '/export-' + Date.now() + '.json';
      if (fsWrite(path, payload)) {
        toast(ctx, '已匯出 ' + list.length + ' 筆紀錄至 ' + path);
        notify('AI 實驗室', '實驗紀錄已匯出至 ' + path);
      } else {
        sSet('ailab:export', payload);
        toast(ctx, '檔案系統不可用，已存入 KOS.storage（ailab:export）');
      }
    }
    render();
  }

  /* ================================================================== */
  /* 20. Shell: sidebar tabs + lazy tab init                             */
  /* ================================================================== */

  var TABS = [
    { id: 'overview', icon: '🏠', name: '總覽', build: tabOverview },
    { id: 'nn', icon: '🧠', name: '神經網路', build: tabNN },
    { id: 'cnn', icon: '🖼️', name: 'CNN', build: tabCNN },
    { id: 'rnn', icon: '📜', name: 'RNN', build: tabRNN },
    { id: 'ga', icon: '🧬', name: '演化算法', build: tabGA },
    { id: 'rl', icon: '🎮', name: '強化學習', build: tabRL },
    { id: 'ml', icon: '📊', name: '經典 ML', build: tabML },
    { id: 'nlp', icon: '💬', name: 'NLP', build: tabNLP },
    { id: 'cv', icon: '👁️', name: '電腦視覺', build: tabCV },
    { id: 'games', icon: '♟️', name: '遊戲 AI', build: tabGames },
    { id: 'generative', icon: '🎨', name: '生成藝術', build: tabGenerative },
    { id: 'experiments', icon: '📋', name: '實驗紀錄', build: tabExperiments }
  ];

  function buildUI(win, args) {
    injectStyle();
    var body = (win && win.body) ? win.body : document.body;
    body.innerHTML = '';
    body.style.position = 'relative';
    var ctx = makeContext(win);
    var root = h('div', 'ailab-root', null, body);
    var side = h('div', 'ailab-side', null, root);
    h('div', 'ailab-side-head', '🤖 AI 實驗室', side);
    h('div', 'ailab-side-sub', 'WhiskyBoss Everything\n互動式 AI 實驗台', side)
      .style.whiteSpace = 'pre-line';
    var main = h('div', 'ailab-main', null, root);
    var toastEl = h('div', 'ailab-toast', '', body);
    ctx.toastEl = toastEl;

    var tabButtons = {};
    var tabPanels = {};
    TABS.forEach(function (tab) {
      var b = h('button', 'ailab-tab', null, side);
      b.type = 'button';
      h('span', null, tab.icon, b).style.fontSize = '16px';
      var label = h('span', null, tab.name, b);
      label.style.display = '';
      b.addEventListener('click', function () { switchTab(tab.id); });
      tabButtons[tab.id] = b;
      var panel = h('div', null, null, main);
      panel.style.display = 'none';
      tabPanels[tab.id] = panel;
    });
    var sideFoot = h('div', 'ailab-side-sub', '', side);
    sideFoot.style.marginTop = 'auto';
    var loaded = moduleStatus().filter(function (s) { return s.present; }).length;
    sideFoot.textContent = '模組載入 ' + loaded + ' / ' + MODULES.length +
      ' · 示意/教學標示見各分頁';

    function switchTab(id) {
      if (!tabPanels[id]) id = 'overview';
      /* Stop animations of the tab we are leaving; state is kept. */
      ctx.stopAllLoops();
      ctx.activeTab = id;
      TABS.forEach(function (tab) {
        tabButtons[tab.id].classList.toggle('active', tab.id === id);
        tabPanels[tab.id].style.display = tab.id === id ? '' : 'none';
      });
      var panel = tabPanels[id];
      if (!ctx.tabState[id]) {
        ctx.tabState[id] = { built: true };
        var tab = TABS.filter(function (t) { return t.id === id; })[0];
        try {
          tab.build(ctx, panel);
        } catch (e) {
          panel.innerHTML = '';
          h('h2', 'ailab-h', tab.icon + ' ' + tab.name, panel);
          note(panel, '⚠️ 此分頁初始化失敗（' + e.message +
            '）。模組可能尚未載入或 API 形狀不符，請稍後再試。');
          if (typeof console !== 'undefined' && console.error) console.error(e);
        }
      }
      if (win && typeof win.setTitle === 'function') {
        var current = TABS.filter(function (t) { return t.id === id; })[0];
        try { win.setTitle('AI 實驗室 — ' + current.name); } catch (e) { /* ignore */ }
      }
      main.scrollTop = 0;
    }
    ctx.switchTab = switchTab;
    var initial = (args && args.tab && tabPanels[args.tab]) ? args.tab : 'overview';
    switchTab(initial);
    return ctx;
  }

  /* ================================================================== */
  /* 21. Public surface + app registration                               */
  /* ================================================================== */

  KOS.ai.ui = {
    openLab: function (win, args) { return buildUI(win, args || {}); },
    demos: TABS.map(function (t) {
      return { id: t.id, icon: t.icon, name: t.name };
    }),
    moduleStatus: moduleStatus,
    logExperiment: logExperiment,
    loadExperiments: loadExperiments,
    experimentSummary: experimentSummary,
    /* Exposed for headless tests of the teaching engines. */
    _internals: {
      MLP: MLP,
      CharRNN: CharRNN,
      MarkovChain: MarkovChain,
      makeDataset: makeDataset,
      glyphSample: glyphSample,
      kmeansInit: kmeansInit,
      kmeansStep: kmeansStep,
      convGray: convGray,
      cannyLite: cannyLite,
      otsuThreshold: otsuThreshold,
      sobelMagnitude: sobelMagnitude,
      generateScene: generateScene,
      segmentZh: segmentZh,
      tokenize: tokenize,
      buildTfidf: buildTfidf,
      sentimentAnalyze: sentimentAnalyze,
      c4Empty: c4Empty,
      c4Drop: c4Drop,
      c4Winner: c4Winner,
      c4Minimax: c4Minimax,
      othelloEmpty: othelloEmpty,
      othelloMoves: othelloMoves,
      othelloApply: othelloApply,
      othelloMinimax: othelloMinimax,
      terrainHeight: terrainHeight,
      randomGenome: randomGenome,
      mutateGenome: mutateGenome,
      makeRng: makeRng,
      softmax: softmax,
      heatColor: heatColor,
      getDigitRecognizer: getDigitRecognizer,
      KERNELS: KERNELS,
      CORPORA: CORPORA,
      NLP_DOCS: NLP_DOCS
    }
  };

  if (typeof document === 'undefined' || !KOS.registerApp) return;
  KOS.registerApp({
    id: 'ai-lab',
    name: 'AI 實驗室',
    icon: '🤖',
    category: 'AI',
    width: 1100,
    height: 760,
    open: function (args, win) { buildUI(win, args || {}); }
  });
})();
