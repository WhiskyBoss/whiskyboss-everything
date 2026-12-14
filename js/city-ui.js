var KOS = globalThis.KOS || (globalThis.KOS = {});
/* WhiskyBoss City UI (site #1001) — toolbar / HUD / budget / charts / info /
   advisor ticker / minimap / save-load-export. Consumes KOS.city (sim) and
   KOS.cityRender (renderer) per SPEC.md contracts. All state lives in the
   open() closure so multiple city windows can run side by side. */

var KCITY_CSS = [
'.kcity-root{position:absolute;inset:0;display:flex;flex-direction:column;background:#141821;color:#e8ecf4;', ' font:13px/1.45 "Noto Sans TC","PingFang TC","Microsoft JhengHei",system-ui,sans-serif;overflow:hidden;outline:none}',
'.kcity-root *{box-sizing:border-box}', '.kcity-root button{font:inherit;color:inherit;background:#232a3a;border:1px solid #39435c;border-radius:6px;',
' padding:4px 10px;cursor:pointer;white-space:nowrap}', '.kcity-root button:hover{background:#2c3550;border-color:#4d5b80}',
'.kcity-root button:active{transform:translateY(1px)}', '.kcity-root button.kcity-primary{background:#8a5a12;border-color:#c98a1e;color:#fff7e6}',
'.kcity-root button.kcity-primary:hover{background:#a56c16}', '.kcity-root button.kcity-danger{background:#5c2222;border-color:#8c3a3a}',
'.kcity-root button.kcity-danger:hover{background:#722b2b}', '.kcity-root button.kcity-on{background:#b97a14;border-color:#f5b942;color:#fff;box-shadow:0 0 0 1px #f5b942 inset}',
'.kcity-root input,.kcity-root select{font:inherit;color:#e8ecf4;background:#10141e;border:1px solid #39435c;', ' border-radius:6px;padding:4px 8px}',
'.kcity-root input:focus,.kcity-root select:focus{outline:1px solid #f5b942;border-color:#f5b942}', '.kcity-root ::-webkit-scrollbar{width:9px;height:9px}',
'.kcity-root ::-webkit-scrollbar-thumb{background:#39435c;border-radius:5px}', '.kcity-root ::-webkit-scrollbar-track{background:transparent}',
/* top status bar */
'.kcity-top{display:flex;align-items:center;gap:10px;padding:6px 10px;background:linear-gradient(180deg,#1e2536,#171d2b);', ' border-bottom:1px solid #39435c;flex:0 0 auto;flex-wrap:wrap}',
'.kcity-filebtns{display:flex;gap:4px;flex-wrap:wrap}', '.kcity-filebtns button{padding:3px 8px;font-size:12px}',
'.kcity-cityname{font-size:16px;font-weight:700;color:#f5c86b;max-width:220px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}', '.kcity-stat{display:flex;flex-direction:column;align-items:flex-start;line-height:1.15;min-width:64px}',
'.kcity-stat b{font-size:14px;font-variant-numeric:tabular-nums}', '.kcity-stat span{font-size:10px;color:#93a0ba;letter-spacing:.08em}',
'.kcity-neg{color:#ff7b72!important}', '.kcity-flash{animation:kcityflash .45s ease}',
'@keyframes kcityflash{0%{background:#7a2020;border-radius:4px}100%{background:transparent}}', '.kcity-rci{display:flex;gap:6px;align-items:flex-end}',
'.kcity-rci-col{display:flex;flex-direction:column;align-items:center;gap:1px}', '.kcity-rci-track{width:14px;height:34px;background:#10141e;border:1px solid #39435c;border-radius:3px;position:relative;overflow:hidden}',
'.kcity-rci-mid{position:absolute;left:0;right:0;top:50%;height:1px;background:#5a6a8c}', '.kcity-rci-fill{position:absolute;left:1px;right:1px}',
'.kcity-rci-lab{font-size:10px;font-weight:700}', '.kcity-happy{font-size:14px}',
'.kcity-top .kcity-spacer{flex:1}',
/* main row */
'.kcity-main{flex:1;display:flex;min-height:0}', '.kcity-tools{flex:0 0 158px;background:#171d2b;border-right:1px solid #39435c;overflow-y:auto;padding:6px;',
' display:flex;flex-direction:column;gap:4px}', '.kcity-tools h4{margin:2px 2px 4px;font-size:11px;color:#93a0ba;letter-spacing:.12em}',
'.kcity-tool{display:flex;align-items:center;gap:7px;text-align:left;padding:5px 7px;width:100%}', '.kcity-tool .kcity-ticon{font-size:17px;flex:0 0 22px;text-align:center}',
'.kcity-tool .kcity-tname{flex:1;font-size:12px;line-height:1.2}', '.kcity-tool .kcity-tcost{font-size:10px;color:#f5c86b;font-variant-numeric:tabular-nums}',
'.kcity-tool.kcity-on .kcity-tcost{color:#ffe9b8}', '.kcity-tool .kcity-tkey{font-size:9px;color:#93a0ba;border:1px solid #39435c;border-radius:3px;padding:0 3px}',
'.kcity-tool.kcity-cant{opacity:.45}', '.kcity-toolhint{font-size:11px;color:#93a0ba;padding:6px 4px;border-top:1px solid #2a3349;margin-top:4px;min-height:44px}',
/* map */
'.kcity-mapwrap{flex:1;position:relative;min-width:0;background:#0b2a1e;overflow:hidden}', '.kcity-map{position:absolute;inset:0;width:100%;height:100%;display:block;touch-action:none;cursor:crosshair}',
'.kcity-map.kcity-panning{cursor:grabbing}', '.kcity-hoverline{position:absolute;left:8px;bottom:8px;background:rgba(10,14,22,.86);border:1px solid #39435c;',
' border-radius:6px;padding:4px 9px;font-size:12px;pointer-events:none;max-width:calc(100% - 16px);', ' overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
'.kcity-legend{position:absolute;right:8px;top:8px;background:rgba(10,14,22,.86);border:1px solid #39435c;', ' border-radius:6px;padding:6px 9px;font-size:11px;pointer-events:none}',
'.kcity-legend:empty{display:none}', '.kcity-legend div{display:flex;align-items:center;gap:6px;margin:2px 0}',
'.kcity-legend i{width:12px;height:12px;border-radius:3px;display:inline-block;border:1px solid rgba(255,255,255,.35)}', '.kcity-banner{position:absolute;left:50%;top:14px;transform:translateX(-50%) translateY(-70px);',
' background:linear-gradient(180deg,#8c2b1e,#6d1f14);border:1px solid #e07a5f;color:#fff;border-radius:8px;', ' padding:8px 18px;font-size:15px;font-weight:700;box-shadow:0 6px 24px rgba(0,0,0,.5);transition:transform .3s ease;',
' pointer-events:none;z-index:5;text-align:center;max-width:92%}', '.kcity-banner.kcity-show{transform:translateX(-50%) translateY(0)}',
'.kcity-toast{position:absolute;left:50%;bottom:44px;transform:translateX(-50%);background:rgba(16,20,30,.94);', ' border:1px solid #f5b942;color:#ffe9b8;border-radius:8px;padding:7px 16px;font-size:13px;z-index:5;',
' pointer-events:none;opacity:0;transition:opacity .25s ease;max-width:92%;text-align:center}', '.kcity-toast.kcity-show{opacity:1}',
/* right panel */
'.kcity-side{flex:0 0 308px;background:#171d2b;border-left:1px solid #39435c;display:flex;flex-direction:column;min-height:0}', '.kcity-tabs{display:flex;border-bottom:1px solid #39435c;flex:0 0 auto}',
'.kcity-tabs button{flex:1;border:none;border-radius:0;background:transparent;padding:8px 0;font-size:13px;color:#93a0ba}', '.kcity-tabs button.kcity-on{background:#232a3a;color:#f5c86b;box-shadow:0 -2px 0 #f5b942 inset}',
'.kcity-tabbody{flex:1;overflow-y:auto;padding:10px 12px;min-height:0}', '.kcity-tabbody h4{margin:12px 0 6px;font-size:12px;color:#f5c86b;letter-spacing:.1em}',
'.kcity-tabbody h4:first-child{margin-top:0}', '.kcity-table{width:100%;border-collapse:collapse;font-variant-numeric:tabular-nums}',
'.kcity-table td{padding:3px 4px;border-bottom:1px solid #232a3a}', '.kcity-table td:last-child{text-align:right}',
'.kcity-table tr.kcity-total td{font-weight:700;border-top:1px solid #39435c;border-bottom:1px solid #39435c}', '.kcity-sliderrow{display:flex;align-items:center;gap:8px;margin:5px 0}',
'.kcity-sliderrow label{flex:0 0 74px;font-size:12px}', '.kcity-sliderrow input[type=range]{flex:1;accent-color:#f5b942;padding:0}',
'.kcity-sliderrow b{flex:0 0 44px;text-align:right;font-variant-numeric:tabular-nums}', '.kcity-bar{height:10px;background:#10141e;border:1px solid #39435c;border-radius:5px;overflow:hidden;flex:1}',
'.kcity-bar i{display:block;height:100%;background:linear-gradient(90deg,#2e9e6b,#57c98a)}', '.kcity-bar.kcity-warn i{background:linear-gradient(90deg,#c98a1e,#f5b942)}',
'.kcity-bar.kcity-bad i{background:linear-gradient(90deg,#a83232,#e05f5f)}', '.kcity-barrows{display:flex;flex-direction:column;gap:5px}',
'.kcity-barrow{display:flex;align-items:center;gap:8px;font-size:12px}', '.kcity-barrow label{flex:0 0 86px}',
'.kcity-barrow b{flex:0 0 92px;text-align:right;font-variant-numeric:tabular-nums;font-size:11px}', '.kcity-btnrow{display:flex;gap:6px;flex-wrap:wrap;margin:6px 0}',
'.kcity-note{font-size:11px;color:#93a0ba;line-height:1.55}', '.kcity-chart{width:100%;height:138px;display:block;background:#10141e;border:1px solid #2a3349;border-radius:6px;margin-bottom:10px}',
'.kcity-inspect{background:#10141e;border:1px solid #2a3349;border-radius:6px;padding:8px 10px;font-size:12px}', '.kcity-inspect table{width:100%;border-collapse:collapse}',
'.kcity-inspect td{padding:2px 2px}', '.kcity-inspect td:first-child{color:#93a0ba;width:86px}',
'.kcity-help{font-size:11px;color:#93a0ba;line-height:1.7}', '.kcity-help b{color:#e8ecf4;background:#232a3a;border:1px solid #39435c;border-radius:3px;padding:0 4px;font-weight:600}',
/* bottom bar */
'.kcity-bottom{flex:0 0 auto;display:flex;align-items:center;gap:12px;padding:6px 10px;background:#171d2b;', ' border-top:1px solid #39435c}',
'.kcity-advisor{flex:1;display:flex;align-items:center;gap:8px;min-width:0;cursor:pointer}', '.kcity-advisor .kcity-advicon{font-size:19px;flex:0 0 auto}',
'.kcity-advisor .kcity-advtext{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:13px}', '.kcity-advisor .kcity-advtext small{color:#93a0ba}',
'.kcity-speed{display:flex;gap:4px;align-items:center}', '.kcity-speed button{padding:4px 11px}',
'.kcity-overlaybox{display:flex;align-items:center;gap:6px;font-size:12px;color:#93a0ba}', '.kcity-minimap{flex:0 0 auto;width:168px;height:92px;border:1px solid #39435c;border-radius:6px;cursor:pointer;background:#0b2a1e}',
/* dialog */
'.kcity-modal{position:absolute;inset:0;background:rgba(5,8,14,.62);display:flex;align-items:center;justify-content:center;z-index:20}', '.kcity-dialog{background:#1c2333;border:1px solid #4d5b80;border-radius:10px;box-shadow:0 14px 44px rgba(0,0,0,.6);',
' width:min(430px,calc(100% - 32px));max-height:calc(100% - 32px);overflow-y:auto;padding:16px 18px}', '.kcity-dialog h3{margin:0 0 12px;font-size:16px;color:#f5c86b}',
'.kcity-dialog .kcity-field{margin:9px 0}', '.kcity-dialog .kcity-field label{display:block;font-size:12px;color:#93a0ba;margin-bottom:3px}',
'.kcity-dialog .kcity-field input,.kcity-dialog .kcity-field select{width:100%}', '.kcity-dialog .kcity-dbtns{display:flex;gap:8px;justify-content:flex-end;margin-top:16px;flex-wrap:wrap}',
'.kcity-filelist{border:1px solid #39435c;border-radius:6px;max-height:190px;overflow-y:auto;margin:6px 0}', '.kcity-filelist button{display:flex;width:100%;justify-content:space-between;border:none;border-radius:0;',
' background:transparent;padding:7px 10px;text-align:left}', '.kcity-filelist button:hover{background:#2c3550}',
'.kcity-filelist .kcity-empty{padding:12px;color:#93a0ba;font-size:12px;text-align:center}', '.kcity-fatal{padding:36px;text-align:center;color:#ffb4a8;font-size:15px;line-height:1.8}',
'@media (max-width:900px){.kcity-side{flex-basis:248px}.kcity-tools{flex-basis:118px}.kcity-minimap{display:none}}', '@media (max-width:680px){.kcity-side{display:none}.kcity-tools{flex-basis:64px}',
' .kcity-tool .kcity-tname,.kcity-tool .kcity-tkey{display:none}.kcity-stat{min-width:48px}}'
].join('\n');

function kcityEnsureStyle() {
  if (typeof document === 'undefined') return;
  if (document.getElementById('kos-city-style')) return;
  var st = document.createElement('style');
  st.id = 'kos-city-style';
  st.textContent = KCITY_CSS;
  document.head.appendChild(st);
}

/* ---------- pure helpers (no DOM, safe anywhere) ---------- */

function kcityFmt(n) {
  if (n === null || n === undefined || !isFinite(n)) return '—';
  var neg = n < 0;
  var s = String(Math.round(Math.abs(n)));
  var out = '';
  while (s.length > 3) { out = ',' + s.slice(-3) + out; s = s.slice(0, -3); }
  return (neg ? '-' : '') + s + out;
}
function kcityMoney(n) {
  if (n === null || n === undefined || !isFinite(n)) return '$—';
  return (n < 0 ? '-$' : '$') + kcityFmt(Math.abs(n));
}
function kcityCompact(n) {
  if (!isFinite(n)) return '—';
  var a = Math.abs(n);
  if (a >= 1000000) return (n / 1000000).toFixed(a >= 10000000 ? 0 : 1) + 'M';
  if (a >= 10000) return Math.round(n / 1000) + 'k';
  if (a >= 1000) return (n / 1000).toFixed(1) + 'k';
  return String(Math.round(n));
}
function kcityClamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }
function kcityNum(v, fallback) {
  var n = Number(v);
  return isFinite(n) ? n : (fallback || 0);
}
/* values that may be stored as fraction (0..1) or percent (0..100) */
function kcityPct(v) {
  var n = kcityNum(v, 0);
  if (n !== 0 && Math.abs(n) <= 1) n *= 100;
  return n;
}
function kcityDemandPct(v) {
  var n = kcityNum(v, 0);
  if (n !== 0 && Math.abs(n) <= 1.5) n *= 100;
  return kcityClamp(n, -100, 100);
}
function kcityMsgText(m) {
  if (m === null || m === undefined) return '';
  if (typeof m === 'string') return m;
  return String(m.text || m.msg || m.message || m.title || '');
}
function kcityLoanBalance(loan) {
  if (typeof loan === 'number') return loan;
  if (!loan) return 0;
  var v = loan.balance;
  if (v === undefined) v = loan.remaining;
  if (v === undefined) v = loan.amount;
  if (v === undefined) v = loan.principal;
  return kcityNum(v, 0);
}
function kcitySanitizeName(name) {
  var s = String(name || '未命名城市').replace(/[\\/:*?"<>|]/g, '').trim();
  return s || '未命名城市';
}
function kcityDirOf(path) {
  var i = String(path).lastIndexOf('/');
  return i <= 0 ? '/' : String(path).slice(0, i);
}

var KCITY_KIND_NAMES = {
  empty: '空地', grass: '草地', land: '空地', water: '水域', forest: '森林', trees: '樹木',
  tree: '樹木', road: '道路', zoneR: '住宅區', zoneC: '商業區', zoneI: '工業區',
  residential: '住宅', commercial: '商業', industrial: '工業',
  house: '住宅建築', apartment: '公寓', shop: '商店', office: '辦公大樓', factory: '工廠',
  powerCoal: '燃煤發電廠', powerWind: '風力發電機', powerSolar: '太陽能電廠', power: '發電設施',
  waterPump: '抽水站', police: '警察局', fire: '消防局', hospital: '醫院',
  school: '學校', park: '公園', rubble: '廢墟', ruin: '廢墟'
};
function kcityKindName(kind) {
  if (!kind) return '空地';
  try {
    var b = KOS.city && KOS.city.BUILDINGS && KOS.city.BUILDINGS[kind];
    if (b && b.name) return b.name;
  } catch (e) { /* fall through */ }
  return KCITY_KIND_NAMES[kind] || String(kind);
}

/* tool hotkeys, shown as badges + tooltips */
var KCITY_HOTKEYS = {
  inspect: '1', road: '2', zoneR: '3', zoneC: '4', zoneI: '5',
  powerCoal: '6', powerWind: '7', waterPump: '8', police: '9', fire: '0',
  hospital: 'Q', school: 'W', park: 'E', trees: 'T', bulldoze: 'B', powerSolar: 'G'
};
var KCITY_FALLBACK_TOOLS = [
  { id: 'inspect', name: '檢視', icon: '🔍', cost: 0, desc: '點選地塊查看詳細資訊' },
  { id: 'road', name: '道路', icon: '🛣️', cost: 10, desc: '鋪設道路連接分區' },
  { id: 'zoneR', name: '住宅區', icon: '🏠', cost: 5, desc: '劃定住宅用地' },
  { id: 'zoneC', name: '商業區', icon: '🏬', cost: 5, desc: '劃定商業用地' },
  { id: 'zoneI', name: '工業區', icon: '🏭', cost: 5, desc: '劃定工業用地' },
  { id: 'powerCoal', name: '燃煤電廠', icon: '🏭', cost: 3000, desc: '大量發電但有污染' },
  { id: 'powerWind', name: '風力發電', icon: '🌬️', cost: 800, desc: '乾淨但發電量較小' },
  { id: 'powerSolar', name: '太陽能電廠', icon: '☀️', cost: 2000, desc: '乾淨的中型發電設施' },
  { id: 'waterPump', name: '抽水站', icon: '💧', cost: 500, desc: '供應全市用水' },
  { id: 'police', name: '警察局', icon: '🚓', cost: 500, desc: '治安覆蓋範圍' },
  { id: 'fire', name: '消防局', icon: '🚒', cost: 500, desc: '消防覆蓋範圍' },
  { id: 'hospital', name: '醫院', icon: '🏥', cost: 1000, desc: '醫療覆蓋範圍' },
  { id: 'school', name: '學校', icon: '🏫', cost: 600, desc: '教育覆蓋範圍' },
  { id: 'park', name: '公園', icon: '🌳', cost: 100, desc: '提升地價與幸福度' },
  { id: 'trees', name: '植樹', icon: '🌲', cost: 10, desc: '種樹降低污染' },
  { id: 'bulldoze', name: '拆除', icon: '🚜', cost: 5, desc: '清除地塊上的建設' }
];
var KCITY_FALLBACK_OVERLAYS = [
  { id: 'none', name: '一般' }, { id: 'power', name: '供電' }, { id: 'water', name: '供水' },
  { id: 'pollution', name: '污染' }, { id: 'landvalue', name: '地價' },
  { id: 'traffic', name: '交通' }, { id: 'coverage', name: '公共服務覆蓋' }
];

/* ---------- fallback renderer (only if city-render.js failed to load) ----
   Implements the same renderer contract with plain coloured tiles so the
   game stays playable instead of showing a dead canvas. */
function kcityFallbackRenderer(canvas, city) {
  var view = { cx: city.w / 2, cy: city.h / 2, scale: 14 };
  var overlay = 'none', hover = null, preview = null, previewOk = true, cur = city;
  var COLORS = {
    water: '#1d5f8a', forest: '#1e5c34', trees: '#2e7d46', road: '#3c414d',
    zoneR: '#7fae5a', zoneC: '#5a8fc9', zoneI: '#c98a4b', powerCoal: '#6b4a2f',
    powerWind: '#cfd8e3', waterPump: '#3f9db8', police: '#3455a8', fire: '#b83a2e',
    hospital: '#e8e8f0', school: '#c9b458', park: '#3fae6b', rubble: '#555049'
  };
  function size() {
    var r = canvas.getBoundingClientRect();
    return { w: Math.max(50, r.width), h: Math.max(50, r.height) };
  }
  function tileColor(t) {
    if (!t) return '#2e6b3e';
    if (overlay === 'power') return t.powered ? '#f5d13d' : '#333a4a';
    if (overlay === 'water') return t.watered ? '#3f9db8' : '#333a4a';
    if (overlay === 'pollution') {
      var p = kcityClamp(kcityNum(t.pollution) / 100, 0, 1);
      return 'rgb(' + Math.round(60 + 180 * p) + ',' + Math.round(140 - 90 * p) + ',60)';
    }
    if (overlay === 'landvalue') {
      var v = kcityClamp(kcityNum(t.landValue) / 200, 0, 1);
      return 'rgb(' + Math.round(40 + 60 * v) + ',' + Math.round(70 + 150 * v) + ',' + Math.round(160 - 60 * v) + ')';
    }
    if (overlay === 'traffic') {
      var tr = kcityClamp(kcityNum(t.traffic) / 100, 0, 1);
      return t.kind === 'road' ? 'rgb(' + Math.round(80 + 175 * tr) + ',70,60)' : '#243028';
    }
    var base = COLORS[t.kind] || (t.level > 0 ? '#8a9a5b' : '#2e6b3e');
    if (t.burning) return '#e05f2e';
    if (t.flooded) return '#2e6ba8';
    return base;
  }
  var api = {
    view: view,
    setCity: function (c) { cur = c; api.fitView(); },
    setOverlay: function (id) { overlay = id || 'none'; },
    resize: function () {
      var s = size(), dpr = (typeof window !== 'undefined' && window.devicePixelRatio) || 1;
      canvas.width = Math.round(s.w * dpr);
      canvas.height = Math.round(s.h * dpr);
    },
    fitView: function () {
      var s = size();
      view.scale = Math.max(3, Math.min(s.w / cur.w, s.h / cur.h));
      view.cx = cur.w / 2; view.cy = cur.h / 2;
    },
    centerOn: function (tx, ty) { view.cx = tx; view.cy = ty; },
    panBy: function (dx, dy) { view.cx -= dx / view.scale; view.cy -= dy / view.scale; },
    zoomAt: function (px, py, factor) {
      var before = api.screenToTileF(px, py);
      view.scale = kcityClamp(view.scale * factor, 3, 64);
      var after = api.screenToTileF(px, py);
      view.cx += before.x - after.x; view.cy += before.y - after.y;
    },
    screenToTileF: function (px, py) {
      var s = size();
      return { x: view.cx + (px - s.w / 2) / view.scale, y: view.cy + (py - s.h / 2) / view.scale };
    },
    screenToTile: function (px, py) {
      var f = api.screenToTileF(px, py);
      var x = Math.floor(f.x), y = Math.floor(f.y);
      if (x < 0 || y < 0 || x >= cur.w || y >= cur.h) return null;
      return { x: x, y: y };
    },
    setHover: function (t) { hover = t; },
    setToolPreview: function (t, ok) { preview = t; previewOk = ok !== false; },
    draw: function () {
      var ctx = canvas.getContext('2d');
      if (!ctx) return;
      var s = size(), dpr = (typeof window !== 'undefined' && window.devicePixelRatio) || 1;
      if (canvas.width !== Math.round(s.w * dpr)) api.resize();
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.fillStyle = '#123524';
      ctx.fillRect(0, 0, s.w, s.h);
      var x0 = Math.max(0, Math.floor(view.cx - s.w / 2 / view.scale));
      var x1 = Math.min(cur.w - 1, Math.ceil(view.cx + s.w / 2 / view.scale));
      var y0 = Math.max(0, Math.floor(view.cy - s.h / 2 / view.scale));
      var y1 = Math.min(cur.h - 1, Math.ceil(view.cy + s.h / 2 / view.scale));
      for (var y = y0; y <= y1; y++) {
        for (var x = x0; x <= x1; x++) {
          var t = cur.tileAt ? cur.tileAt(x, y) : null;
          ctx.fillStyle = tileColor(t);
          var sx = s.w / 2 + (x - view.cx) * view.scale;
          var sy = s.h / 2 + (y - view.cy) * view.scale;
          ctx.fillRect(sx, sy, Math.ceil(view.scale), Math.ceil(view.scale));
          if (t && t.level > 0 && view.scale >= 10) {
            ctx.fillStyle = 'rgba(0,0,0,.35)';
            var bh = Math.min(view.scale - 2, 2 + t.level * 2);
            ctx.fillRect(sx + 2, sy + view.scale - bh - 1, view.scale - 4, bh);
          }
        }
      }
      function outline(t, color, width) {
        if (!t) return;
        ctx.strokeStyle = color; ctx.lineWidth = width;
        ctx.strokeRect(s.w / 2 + (t.x - view.cx) * view.scale + 1,
          s.h / 2 + (t.y - view.cy) * view.scale + 1, view.scale - 2, view.scale - 2);
      }
      outline(hover, 'rgba(255,255,255,.85)', 1.5);
      outline(preview, previewOk ? '#f5b942' : '#ff5f4d', 2);
    },
    drawMinimap: function (mini) {
      var ctx = mini.getContext('2d');
      if (!ctx) return;
      var mw = mini.width || 168, mh = mini.height || 92;
      ctx.fillStyle = '#123524'; ctx.fillRect(0, 0, mw, mh);
      var sc = Math.min(mw / cur.w, mh / cur.h);
      var ox = (mw - cur.w * sc) / 2, oy = (mh - cur.h * sc) / 2;
      for (var y = 0; y < cur.h; y++) {
        for (var x = 0; x < cur.w; x++) {
          ctx.fillStyle = tileColor(cur.tileAt ? cur.tileAt(x, y) : null);
          ctx.fillRect(ox + x * sc, oy + y * sc, Math.ceil(sc), Math.ceil(sc));
        }
      }
      var s = size();
      ctx.strokeStyle = '#f5b942'; ctx.lineWidth = 1.5;
      ctx.strokeRect(ox + (view.cx - s.w / 2 / view.scale) * sc,
        oy + (view.cy - s.h / 2 / view.scale) * sc,
        (s.w / view.scale) * sc, (s.h / view.scale) * sc);
    },
    destroy: function () {}
  };
  api.resize();
  api.fitView();
  return api;
}

/* ---------- line chart (budget/history graphs) ---------- */
function kcityDrawChart(canvas, series, opts) {
  opts = opts || {};
  var ctx = canvas.getContext && canvas.getContext('2d');
  if (!ctx) return;
  var rect = canvas.getBoundingClientRect();
  var W = Math.max(120, rect.width || 280), H = Math.max(80, rect.height || 138);
  var dpr = (typeof window !== 'undefined' && window.devicePixelRatio) || 1;
  canvas.width = Math.round(W * dpr);
  canvas.height = Math.round(H * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = '#10141e';
  ctx.fillRect(0, 0, W, H);

  var min = Infinity, max = -Infinity, longest = 0;
  series.forEach(function (s) {
    longest = Math.max(longest, s.data.length);
    s.data.forEach(function (v) {
      if (isFinite(v)) { if (v < min) min = v; if (v > max) max = v; }
    });
  });
  ctx.font = '11px system-ui,sans-serif';
  ctx.fillStyle = '#f5c86b';
  ctx.fillText(opts.title || '', 8, 15);
  if (!isFinite(min)) {
    ctx.fillStyle = '#93a0ba';
    ctx.fillText('尚無資料 — 讓城市運轉幾個月後會出現曲線', 8, H / 2);
    return;
  }
  if (opts.zeroBase && min > 0) min = 0;
  if (min === max) { min -= 1; max += 1; }
  var pad = (max - min) * 0.08;
  min -= pad; max += pad;

  var left = 44, right = W - 8, top = 24, bottom = H - 20;
  function X(i) { return longest <= 1 ? (left + right) / 2 : left + (right - left) * i / (longest - 1); }
  function Y(v) { return bottom - (bottom - top) * (v - min) / (max - min); }

  /* gridlines + y labels */
  ctx.strokeStyle = '#232a3a'; ctx.lineWidth = 1;
  ctx.fillStyle = '#93a0ba'; ctx.textAlign = 'right';
  for (var g = 0; g <= 4; g++) {
    var v = min + (max - min) * g / 4, yy = Y(v);
    ctx.beginPath(); ctx.moveTo(left, yy); ctx.lineTo(right, yy); ctx.stroke();
    ctx.fillText(kcityCompact(v), left - 4, yy + 3);
  }
  /* zero line */
  if (min < 0 && max > 0) {
    ctx.strokeStyle = '#4d5b80';
    ctx.beginPath(); ctx.moveTo(left, Y(0)); ctx.lineTo(right, Y(0)); ctx.stroke();
  }
  /* x labels: first / last month */
  ctx.textAlign = 'left'; ctx.fillStyle = '#93a0ba';
  if (opts.xLabels && opts.xLabels.length) {
    ctx.fillText(String(opts.xLabels[0]), left, H - 6);
    ctx.textAlign = 'right';
    ctx.fillText(String(opts.xLabels[opts.xLabels.length - 1]), right, H - 6);
    ctx.textAlign = 'left';
  }
  /* series */
  series.forEach(function (s) {
    if (!s.data.length) return;
    ctx.strokeStyle = s.color; ctx.lineWidth = 1.8;
    ctx.beginPath();
    var started = false;
    s.data.forEach(function (v, i) {
      if (!isFinite(v)) { started = false; return; }
      if (!started) { ctx.moveTo(X(i), Y(v)); started = true; }
      else ctx.lineTo(X(i), Y(v));
    });
    ctx.stroke();
    var last = s.data[s.data.length - 1];
    if (isFinite(last)) {
      ctx.fillStyle = s.color;
      ctx.beginPath();
      ctx.arc(X(s.data.length - 1), Y(last), 2.6, 0, Math.PI * 2);
      ctx.fill();
    }
  });
  /* legend with latest values, top-right */
  var lx = W - 8;
  ctx.textAlign = 'right';
  for (var i = series.length - 1; i >= 0; i--) {
    var s2 = series[i];
    var lastV = s2.data.length ? s2.data[s2.data.length - 1] : NaN;
    var label = s2.label + ' ' + (isFinite(lastV) ? kcityCompact(lastV) : '—');
    ctx.fillStyle = s2.color;
    ctx.fillText(label, lx, 15);
    lx -= ctx.measureText(label).width + 14;
  }
  ctx.textAlign = 'left';
}

/* DOM builder shorthand (only called inside open) */
function kcityEl(tag, cls, text) {
  var e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined && text !== null) e.textContent = text;
  return e;
}
function kcityBtn(label, title, onClick, cls) {
  var b = kcityEl('button', cls || '', label);
  b.type = 'button';
  if (title) b.title = title;
  if (onClick) b.addEventListener('click', onClick);
  return b;
}

/* ============================ the app ============================ */

function kcityOpen(args, win) {
  kcityEnsureStyle();
  var body = (win && win.body) || document.body;
  body.innerHTML = '';

  if (!KOS.city || typeof KOS.city.createCity !== 'function') {
    var fatal = kcityEl('div', 'kcity-fatal',
      '⚠️ 城市模擬核心（city-sim.js）尚未載入，WhiskyBoss City 無法啟動。請重新整理 WhiskyBoss OS 後再試。');
    body.appendChild(fatal);
    return;
  }
  var TOOLS = (KOS.city.TOOLS && KOS.city.TOOLS.length) ? KOS.city.TOOLS : KCITY_FALLBACK_TOOLS;
  var OVERLAYS = (KOS.cityRender && KOS.cityRender.OVERLAYS && KOS.cityRender.OVERLAYS.length)
    ? KOS.cityRender.OVERLAYS : KCITY_FALLBACK_OVERLAYS;

  /* ---- per-instance state (multi-window safe) ---- */
  var city = null;
  var renderer = null;
  var toolId = 'inspect';
  var overlayId = 'none';
  var speed = 1;                 /* 0 pause, 1 normal, 4 fast */
  var dirty = false;
  var currentPath = null;
  var activeTab = 'budget';
  var hoverTile = null;
  var selectedTile = null;
  var lastReport = null;
  var localMsgs = [];            /* UI-side advisor messages, newest first */
  var advisorIdx = 0;
  var taxScale = 'frac';         /* detected from the city object */
  var fundingScale = 'frac';
  var destroyed = false;
  var allowClose = false;
  var focused = false;
  var spaceDown = false, spacePanned = false;
  var rafId = 0, advisorTimer = 0, toastTimer = 0, bannerTimer = 0;
  var lastTickAt = 0, lastMinimapAt = 0, lastMsgShown = '', lastMsgAt = 0;
  var resizeObs = null;
  var ui = {};                   /* element refs */
  var toolBtns = {};
  var speedBtns = {};
  var tabBtns = {};
  var budgetRefs = null, infoRefs = null, chartRefs = null;

  /* ================= DOM skeleton ================= */
  var root = kcityEl('div', 'kcity-root');
  root.tabIndex = 0;
  body.appendChild(root);

  /* ---- top status bar ---- */
  var top = kcityEl('div', 'kcity-top');
  root.appendChild(top);
  var fileBtns = kcityEl('div', 'kcity-filebtns');
  fileBtns.appendChild(kcityBtn('🆕 新城市', '建立新城市 (Ctrl+N)', function () { newCityDialog(); }));
  fileBtns.appendChild(kcityBtn('📂 開啟', '開啟 .city 檔案 (Ctrl+O)', function () { openDialog(); }));
  fileBtns.appendChild(kcityBtn('💾 儲存', '儲存城市 (Ctrl+S)', function () { saveCity(false); }));
  fileBtns.appendChild(kcityBtn('另存新檔', '另存為新的 .city 檔案', function () { saveCity(true); }));
  fileBtns.appendChild(kcityBtn('📊 匯出預算', '把預算匯出到 WhiskyBoss Sheet', function () { exportBudget(); }));
  top.appendChild(fileBtns);

  ui.cityName = kcityEl('div', 'kcity-cityname', '—');
  top.appendChild(ui.cityName);

  function makeStat(label) {
    var wrap = kcityEl('div', 'kcity-stat');
    var val = kcityEl('b', '', '—');
    wrap.appendChild(val);
    wrap.appendChild(kcityEl('span', '', label));
    top.appendChild(wrap);
    return val;
  }
  ui.dateVal = makeStat('日期');
  ui.popVal = makeStat('人口');
  ui.fundsVal = makeStat('資金');
  ui.jobsVal = makeStat('工作機會');

  /* RCI demand mini-bars */
  var rci = kcityEl('div', 'kcity-rci');
  rci.title = '需求指標：住宅 / 商業 / 工業（條往上 = 需求高）';
  ui.rciFills = {};
  [['r', 'R', '#57c98a'], ['c', 'C', '#5aa2e8'], ['i', 'I', '#f5b942']].forEach(function (cfg) {
    var col = kcityEl('div', 'kcity-rci-col');
    var track = kcityEl('div', 'kcity-rci-track');
    track.appendChild(kcityEl('div', 'kcity-rci-mid'));
    var fill = kcityEl('div', 'kcity-rci-fill');
    fill.style.background = cfg[2];
    track.appendChild(fill);
    col.appendChild(track);
    var lab = kcityEl('div', 'kcity-rci-lab', cfg[1]);
    lab.style.color = cfg[2];
    col.appendChild(lab);
    rci.appendChild(col);
    ui.rciFills[cfg[0]] = fill;
  });
  top.appendChild(rci);

  var happyWrap = kcityEl('div', 'kcity-stat');
  ui.happyVal = kcityEl('b', 'kcity-happy', '—');
  happyWrap.appendChild(ui.happyVal);
  happyWrap.appendChild(kcityEl('span', '', '幸福度'));
  top.appendChild(happyWrap);
  top.appendChild(kcityEl('div', 'kcity-spacer'));
  ui.dirtyVal = kcityEl('div', 'kcity-note', '');
  top.appendChild(ui.dirtyVal);

  /* ---- main row: tools | map | side panel ---- */
  var main = kcityEl('div', 'kcity-main');
  root.appendChild(main);

  var toolsBox = kcityEl('div', 'kcity-tools');
  toolsBox.appendChild(kcityEl('h4', '', '建設工具'));
  main.appendChild(toolsBox);
  TOOLS.forEach(function (tool) {
    var key = KCITY_HOTKEYS[tool.id] || '';
    var b = kcityEl('button', 'kcity-tool');
    b.type = 'button';
    b.title = (tool.name || tool.id) +
      (tool.cost ? ' — ' + kcityMoney(tool.cost) : ' — 免費') +
      (tool.desc ? '\n' + tool.desc : '') +
      (key ? '\n快捷鍵：' + key : '');
    b.appendChild(kcityEl('span', 'kcity-ticon', tool.icon || '🔧'));
    var nameWrap = kcityEl('span', 'kcity-tname');
    nameWrap.appendChild(document.createTextNode(tool.name || tool.id));
    if (tool.cost) {
      nameWrap.appendChild(document.createElement('br'));
      nameWrap.appendChild(kcityEl('span', 'kcity-tcost', kcityMoney(tool.cost)));
    }
    b.appendChild(nameWrap);
    if (key) b.appendChild(kcityEl('span', 'kcity-tkey', key));
    b.addEventListener('click', function () { selectTool(tool.id); root.focus(); });
    toolsBox.appendChild(b);
    toolBtns[tool.id] = b;
  });
  ui.toolHint = kcityEl('div', 'kcity-toolhint', '');
  toolsBox.appendChild(ui.toolHint);
  var fitBtn = kcityBtn('🗺️ 全圖顯示 (F)', '縮放至顯示整座城市', function () {
    if (renderer && renderer.fitView) renderer.fitView();
    drawMap();
  });
  fitBtn.style.marginTop = '2px';
  toolsBox.appendChild(fitBtn);

  /* map */
  var mapWrap = kcityEl('div', 'kcity-mapwrap');
  main.appendChild(mapWrap);
  ui.canvas = kcityEl('canvas', 'kcity-map');
  mapWrap.appendChild(ui.canvas);
  ui.legend = kcityEl('div', 'kcity-legend');
  mapWrap.appendChild(ui.legend);
  ui.banner = kcityEl('div', 'kcity-banner', '');
  mapWrap.appendChild(ui.banner);
  ui.toast = kcityEl('div', 'kcity-toast', '');
  mapWrap.appendChild(ui.toast);
  ui.hoverLine = kcityEl('div', 'kcity-hoverline', '把滑鼠移到地圖上查看地塊；左鍵建設、右鍵拖曳平移、滾輪縮放。');
  mapWrap.appendChild(ui.hoverLine);
  ui.mapWrap = mapWrap;

  /* side panel with tabs */
  var side = kcityEl('div', 'kcity-side');
  main.appendChild(side);
  var tabsBar = kcityEl('div', 'kcity-tabs');
  side.appendChild(tabsBar);
  [['budget', '💰 預算'], ['charts', '📈 圖表'], ['info', 'ℹ️ 資訊']].forEach(function (cfg) {
    var b = kcityBtn(cfg[1], '', function () { switchTab(cfg[0]); });
    tabsBar.appendChild(b);
    tabBtns[cfg[0]] = b;
  });
  ui.tabBody = kcityEl('div', 'kcity-tabbody');
  side.appendChild(ui.tabBody);

  /* ---- bottom bar: advisor + speed + overlay + minimap ---- */
  var bottom = kcityEl('div', 'kcity-bottom');
  root.appendChild(bottom);
  var advisor = kcityEl('div', 'kcity-advisor');
  advisor.title = '顧問訊息（點一下看下一則）';
  ui.advIcon = kcityEl('span', 'kcity-advicon', '🧑‍💼');
  ui.advText = kcityEl('span', 'kcity-advtext', '');
  advisor.appendChild(ui.advIcon);
  advisor.appendChild(ui.advText);
  advisor.addEventListener('click', function () {
    advisorIdx++;
    renderAdvisor();
  });
  bottom.appendChild(advisor);

  var speedBox = kcityEl('div', 'kcity-speed');
  [[0, '⏸', '暫停（空白鍵）'], [1, '▶ 1x', '正常速度：約 1.2 秒一個月'], [4, '⏩ 4x', '快速：約 0.3 秒一個月']]
    .forEach(function (cfg) {
      var b = kcityBtn(cfg[1], cfg[2], function () { setSpeed(cfg[0]); });
      speedBox.appendChild(b);
      speedBtns[cfg[0]] = b;
    });
  bottom.appendChild(speedBox);

  var overlayBox = kcityEl('div', 'kcity-overlaybox');
  overlayBox.appendChild(kcityEl('span', '', '圖層'));
  ui.overlaySel = kcityEl('select');
  OVERLAYS.forEach(function (ov) {
    var opt = kcityEl('option', '', ov.name || ov.id);
    opt.value = ov.id;
    ui.overlaySel.appendChild(opt);
  });
  ui.overlaySel.addEventListener('change', function () { setOverlay(ui.overlaySel.value); });
  overlayBox.appendChild(ui.overlaySel);
  bottom.appendChild(overlayBox);

  ui.minimap = kcityEl('canvas', 'kcity-minimap');
  ui.minimap.width = 336;   /* 2x for retina; CSS box is 168x92 */
  ui.minimap.height = 184;
  ui.minimap.title = '小地圖 — 點按或拖曳跳到該位置';
  bottom.appendChild(ui.minimap);

  /* ================= side-panel tabs (built once) ================= */
  var panes = {};
  ['budget', 'charts', 'info'].forEach(function (id) {
    panes[id] = kcityEl('div');
    panes[id].style.display = 'none';
    ui.tabBody.appendChild(panes[id]);
  });

  function switchTab(id) {
    activeTab = id;
    Object.keys(panes).forEach(function (k) {
      panes[k].style.display = k === id ? '' : 'none';
      tabBtns[k].classList.toggle('kcity-on', k === id);
    });
    if (id === 'budget') refreshBudget();
    if (id === 'info') refreshInfo();
    if (id === 'charts') refreshCharts();
  }

  /* ---- 預算 tab ---- */
  (function buildBudget() {
    var pane = panes.budget;
    pane.appendChild(kcityEl('h4', '', '上月收支'));
    var table = kcityEl('table', 'kcity-table');
    var rows = {};
    [
      ['incomeRes', '住宅稅收'], ['incomeCom', '商業稅收'], ['incomeInd', '工業稅收'],
      ['incomeTotal', '稅收合計', 1],
      ['expPower', '電力維護'], ['expWater', '供水維護'], ['expPolice', '警察'],
      ['expFire', '消防'], ['expHealth', '醫療'], ['expEducation', '教育'],
      ['expTransport', '交通（道路）'], ['expLoans', '貸款還款'],
      ['expTotal', '支出合計', 1], ['net', '本月淨額', 1]
    ].forEach(function (cfg) {
      var tr = kcityEl('tr', cfg[2] ? 'kcity-total' : '');
      tr.appendChild(kcityEl('td', '', cfg[1]));
      var val = kcityEl('td', '', '$0');
      tr.appendChild(val);
      table.appendChild(tr);
      rows[cfg[0]] = val;
    });
    pane.appendChild(table);

    pane.appendChild(kcityEl('h4', '', '稅率'));
    var taxRow = kcityEl('div', 'kcity-sliderrow');
    taxRow.appendChild(kcityEl('label', '', '全市稅率'));
    var taxSlider = kcityEl('input');
    taxSlider.type = 'range'; taxSlider.min = '0'; taxSlider.max = '25'; taxSlider.step = '0.5';
    var taxVal = kcityEl('b', '', '—');
    taxRow.appendChild(taxSlider);
    taxRow.appendChild(taxVal);
    pane.appendChild(taxRow);
    pane.appendChild(kcityEl('div', 'kcity-note',
      '稅率太高會趕走居民與企業，太低則入不敷出。調整後下個月生效。'));
    taxSlider.addEventListener('input', function () {
      taxVal.textContent = Number(taxSlider.value).toFixed(1) + '%';
    });
    taxSlider.addEventListener('change', function () {
      var pct = Number(taxSlider.value);
      try { city.setTax(taxScale === 'frac' ? pct / 100 : pct); } catch (e) { /* keep UI value */ }
      markDirty();
      pushAdvisor('稅率已調整為 ' + pct.toFixed(1) + '%，下個月結算時生效。');
      refreshBudget();
    });

    pane.appendChild(kcityEl('h4', '', '公共服務經費（佔建議預算 %）'));
    var funding = {};
    [['police', '🚓 警察'], ['fire', '🚒 消防'], ['health', '🏥 醫療'],
     ['education', '🏫 教育'], ['transport', '🛣️ 交通']].forEach(function (cfg) {
      var row = kcityEl('div', 'kcity-sliderrow');
      row.appendChild(kcityEl('label', '', cfg[1]));
      var slider = kcityEl('input');
      slider.type = 'range'; slider.min = '0'; slider.max = '150'; slider.step = '5';
      var val = kcityEl('b', '', '100%');
      row.appendChild(slider);
      row.appendChild(val);
      pane.appendChild(row);
      funding[cfg[0]] = { slider: slider, val: val };
      slider.addEventListener('input', function () { val.textContent = slider.value + '%'; });
      slider.addEventListener('change', function () {
        var pct = Number(slider.value);
        try { city.setFunding(cfg[0], fundingScale === 'frac' ? pct / 100 : pct); } catch (e) { /* noop */ }
        markDirty();
        if (pct < 60) pushAdvisor('⚠️ ' + cfg[1] + '經費只剩 ' + pct + '%，服務品質與覆蓋率會明顯下降。');
        refreshBudget();
      });
    });
    pane.appendChild(kcityEl('div', 'kcity-note',
      '經費不足會降低覆蓋率與幸福度；超過 100% 效果遞減，但能應付成長中的城市。'));

    pane.appendChild(kcityEl('h4', '', '貸款'));
    var loanInfo = kcityEl('div', 'kcity-note', '');
    pane.appendChild(loanInfo);
    var loanBtns = kcityEl('div', 'kcity-btnrow');
    [5000, 20000].forEach(function (amount) {
      loanBtns.appendChild(kcityBtn('🏦 貸款 ' + kcityMoney(amount),
        '向銀行貸款，每月需還款並付利息', function () { loanDialog(amount); }));
    });
    pane.appendChild(loanBtns);

    pane.appendChild(kcityEl('h4', '', '匯出'));
    var exportRow = kcityEl('div', 'kcity-btnrow');
    exportRow.appendChild(kcityBtn('📊 匯出預算到試算表', '寫入 /home/user/Sheets/ 並可開啟',
      function () { exportBudget(); }, 'kcity-primary'));
    pane.appendChild(exportRow);
    pane.appendChild(kcityEl('div', 'kcity-note',
      '匯出為 .sheet 檔案，可在 WhiskyBoss Sheet 裡繼續分析與畫圖表。'));

    budgetRefs = { rows: rows, taxSlider: taxSlider, taxVal: taxVal, funding: funding, loanInfo: loanInfo };
  })();

  /* ---- 圖表 tab ---- */
  (function buildCharts() {
    var pane = panes.charts;
    pane.appendChild(kcityEl('h4', '', '城市走勢（每月）'));
    var pop = kcityEl('canvas', 'kcity-chart');
    var funds = kcityEl('canvas', 'kcity-chart');
    var rci = kcityEl('canvas', 'kcity-chart');
    pane.appendChild(pop);
    pane.appendChild(funds);
    pane.appendChild(rci);
    pane.appendChild(kcityEl('div', 'kcity-note',
      'RCI 需求：正值代表市場想蓋更多該類建築，負值代表供過於求。圖表隨每月結算更新。'));
    chartRefs = { pop: pop, funds: funds, rci: rci };
  })();

  /* ---- 資訊 tab ---- */
  (function buildInfo() {
    var pane = panes.info;
    pane.appendChild(kcityEl('h4', '', '基礎設施'));
    var bars = {};
    [['power', '⚡ 電力'], ['water', '💧 供水']].forEach(function (cfg) {
      var row = kcityEl('div', 'kcity-barrow');
      row.appendChild(kcityEl('label', '', cfg[1]));
      var bar = kcityEl('div', 'kcity-bar');
      var fill = kcityEl('i');
      bar.appendChild(fill);
      row.appendChild(bar);
      var val = kcityEl('b', '', '—');
      row.appendChild(val);
      var wrap = kcityEl('div', 'kcity-barrows');
      wrap.appendChild(row);
      pane.appendChild(wrap);
      bars[cfg[0]] = { bar: bar, fill: fill, val: val };
    });

    pane.appendChild(kcityEl('h4', '', '公共服務覆蓋率'));
    var coverage = {};
    [['police', '🚓 警察'], ['fire', '🚒 消防'], ['health', '🏥 醫療'], ['education', '🏫 教育']]
      .forEach(function (cfg) {
        var row = kcityEl('div', 'kcity-barrow');
        row.appendChild(kcityEl('label', '', cfg[1]));
        var bar = kcityEl('div', 'kcity-bar');
        var fill = kcityEl('i');
        bar.appendChild(fill);
        row.appendChild(bar);
        var val = kcityEl('b', '', '—');
        row.appendChild(val);
        var wrap = kcityEl('div', 'kcity-barrows');
        wrap.appendChild(row);
        pane.appendChild(wrap);
        coverage[cfg[0]] = { bar: bar, fill: fill, val: val };
      });

    pane.appendChild(kcityEl('h4', '', '城市指標'));
    var statsTable = kcityEl('table', 'kcity-table');
    var stats = {};
    [['population', '人口'], ['workforce', '勞動人口'], ['jobs', '工作機會'],
     ['unemployment', '失業率'], ['happiness', '幸福度'], ['pollution', '平均污染'],
     ['landValue', '平均地價'], ['loans', '貸款餘額'], ['size', '地圖大小']]
      .forEach(function (cfg) {
        var tr = kcityEl('tr');
        tr.appendChild(kcityEl('td', '', cfg[1]));
        var val = kcityEl('td', '', '—');
        tr.appendChild(val);
        statsTable.appendChild(tr);
        stats[cfg[0]] = val;
      });
    pane.appendChild(statsTable);

    pane.appendChild(kcityEl('h4', '', '地塊檢視'));
    var inspectBox = kcityEl('div', 'kcity-inspect', '點選地圖上的地塊（或用 🔍 檢視工具）查看詳情。');
    pane.appendChild(inspectBox);

    pane.appendChild(kcityEl('h4', '', '天災（示意）'));
    var disasterRow = kcityEl('div', 'kcity-btnrow');
    [['fire', '🔥 觸發火災'], ['earthquake', '🌋 觸發地震'], ['flood', '🌊 觸發洪水']]
      .forEach(function (cfg) {
        disasterRow.appendChild(kcityBtn(cfg[1], '在城市中隨機引發災害（模擬示意）',
          function () { disasterDialog(cfg[0], cfg[1]); }, 'kcity-danger'));
      });
    pane.appendChild(disasterRow);
    pane.appendChild(kcityEl('div', 'kcity-note',
      '消防覆蓋越好，火災蔓延越慢。災害為遊戲模擬示意。'));

    pane.appendChild(kcityEl('h4', '', '操作說明'));
    var help = kcityEl('div', 'kcity-help');
    help.innerHTML =
      '<b>左鍵</b> 建設（可拖曳連續鋪設）　<b>右鍵/中鍵拖曳</b> 平移地圖<br>' +
      '<b>滾輪</b> 以游標為中心縮放　<b>空白鍵</b> 暫停/繼續（按住拖曳 = 平移）<br>' +
      '<b>1</b>–<b>0</b>、<b>Q</b> <b>W</b> <b>E</b> <b>T</b> <b>B</b> <b>G</b> 切換工具　<b>+</b>/<b>-</b> 縮放　<b>方向鍵</b> 平移<br>' +
      '<b>F</b> 全圖顯示　<b>Ctrl+S</b> 儲存　<b>Ctrl+O</b> 開啟　<b>Ctrl+N</b> 新城市<br>' +
      '觸控：單指建設、雙指平移與捏合縮放。';
    pane.appendChild(help);

    pane.appendChild(kcityEl('h4', '', '關於'));
    pane.appendChild(kcityEl('div', 'kcity-note',
      'WhiskyBoss City 是 WhiskyBoss OS 內建的城市模擬遊戲。所有模型（需求、污染、地價、災害）皆為簡化示意，' +
      '非真實都市規劃建議。非營利教育用途。'));

    infoRefs = { bars: bars, coverage: coverage, stats: stats, inspectBox: inspectBox };
  })();

  /* ================= feedback: toast / banner / advisor ================= */
  function toast(msg) {
    ui.toast.textContent = msg;
    ui.toast.classList.add('kcity-show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { ui.toast.classList.remove('kcity-show'); }, 2600);
  }
  function banner(msg) {
    ui.banner.textContent = msg;
    ui.banner.classList.add('kcity-show');
    clearTimeout(bannerTimer);
    bannerTimer = setTimeout(function () { ui.banner.classList.remove('kcity-show'); }, 5200);
  }
  function notify(title, text, icon) {
    try { if (KOS.notify) KOS.notify(title, text, icon || '🏙️'); } catch (e) { /* optional */ }
  }
  /* throttled failure feedback while painting */
  function feedback(msg) {
    var now = Date.now();
    if (msg === lastMsgShown && now - lastMsgAt < 1600) return;
    lastMsgShown = msg; lastMsgAt = now;
    toast(msg);
    if (/資金|錢|不足|買不起/.test(msg)) {
      ui.fundsVal.classList.remove('kcity-flash');
      void ui.fundsVal.offsetWidth; /* restart animation */
      ui.fundsVal.classList.add('kcity-flash');
    }
  }
  function advisorMessages() {
    var fromCity = [];
    if (city && city.messages) {
      for (var i = city.messages.length - 1; i >= 0; i--) {
        var t = kcityMsgText(city.messages[i]);
        if (t) fromCity.push(t);
      }
    }
    return localMsgs.concat(fromCity);
  }
  function advisorIcon(text) {
    if (/火災|起火|燃燒/.test(text)) return '🔥';
    if (/地震/.test(text)) return '🌋';
    if (/洪水|淹水/.test(text)) return '🌊';
    if (/電力|供電|停電|發電/.test(text)) return '⚡';
    if (/供水|水/.test(text)) return '💧';
    if (/資金|赤字|貸款|預算|稅/.test(text)) return '💰';
    if (/警察|治安|犯罪/.test(text)) return '🚓';
    if (/醫院|醫療|健康/.test(text)) return '🏥';
    if (/學校|教育/.test(text)) return '🏫';
    if (/失業|工作/.test(text)) return '💼';
    if (/歡迎|市長/.test(text)) return '🎩';
    return '🧑‍💼';
  }
  function renderAdvisor() {
    var msgs = advisorMessages();
    if (!msgs.length) {
      ui.advIcon.textContent = '🧑‍💼';
      ui.advText.textContent = '顧問：城市運作平穩，繼續建設吧，市長。';
      return;
    }
    var idx = ((advisorIdx % msgs.length) + msgs.length) % msgs.length;
    ui.advIcon.textContent = advisorIcon(msgs[idx]);
    ui.advText.textContent = msgs[idx];
    ui.advText.title = msgs[idx] + '（' + (idx + 1) + '/' + msgs.length + '，點一下看下一則）';
  }
  function pushAdvisor(text) {
    if (!text) return;
    localMsgs.unshift(text);
    if (localMsgs.length > 30) localMsgs.length = 30;
    advisorIdx = 0;
    renderAdvisor();
  }

  /* ================= title / dirty ================= */
  function updateTitle() {
    var name = city ? (city.name || '未命名城市') : 'WhiskyBoss City';
    ui.cityName.textContent = name;
    ui.dirtyVal.textContent = dirty ? '● 未儲存' : (currentPath ? '已儲存' : '');
    ui.dirtyVal.style.color = dirty ? '#f5b942' : '#93a0ba';
    if (win && win.setTitle) {
      try { win.setTitle('🏙️ WhiskyBoss City — ' + name + (dirty ? ' ●' : '')); } catch (e) { /* noop */ }
    }
  }
  function markDirty() {
    if (!dirty) { dirty = true; updateTitle(); }
  }

  /* ================= HUD / panel refresh ================= */
  function dateText() {
    if (lastReport && lastReport.year) {
      return lastReport.year + ' 年 ' + (lastReport.monthOfYear || 1) + ' 月';
    }
    var m = Math.max(0, Math.floor(kcityNum(city && city.month)));
    return (2026 + Math.floor(m / 12)) + ' 年 ' + ((m % 12) + 1) + ' 月';
  }
  function setDemandBar(key, value) {
    var fill = ui.rciFills[key];
    var v = kcityDemandPct(value);           /* -100..100 */
    var h = Math.abs(v) / 2;                  /* % of track */
    fill.style.height = h + '%';
    fill.style.top = v >= 0 ? (50 - h) + '%' : '50%';
    fill.parentNode.title = key.toUpperCase() + ' 需求：' + Math.round(v);
  }
  function refreshHUD() {
    if (!city) return;
    ui.dateVal.textContent = dateText();
    ui.popVal.textContent = kcityFmt(city.population);
    ui.fundsVal.textContent = kcityMoney(city.funds);
    ui.fundsVal.classList.toggle('kcity-neg', kcityNum(city.funds) < 0);
    ui.jobsVal.textContent = kcityFmt(city.jobs);
    var d = city.demand || {};
    setDemandBar('r', d.r); setDemandBar('c', d.c); setDemandBar('i', d.i);
    var happy = kcityPct(city.happiness);
    var face = happy >= 75 ? '😄' : happy >= 55 ? '🙂' : happy >= 35 ? '😐' : '😟';
    ui.happyVal.textContent = face + ' ' + Math.round(happy) + '%';
    updateTitle();
    refreshToolAffordability();
  }
  function refreshToolAffordability() {
    if (!city) return;
    TOOLS.forEach(function (tool) {
      var b = toolBtns[tool.id];
      if (b) b.classList.toggle('kcity-cant', kcityNum(tool.cost) > kcityNum(city.funds));
    });
  }
  function refreshBudget() {
    if (!city || !budgetRefs) return;
    var b = city.budget || {};
    Object.keys(budgetRefs.rows).forEach(function (key) {
      var cell = budgetRefs.rows[key];
      var v = kcityNum(b[key]);
      cell.textContent = (key === 'net' && v > 0 ? '+' : '') + kcityMoney(v);
      cell.classList.toggle('kcity-neg', v < 0);
    });
    if (document.activeElement !== budgetRefs.taxSlider) {
      var taxPct = taxScale === 'frac' ? kcityNum(city.taxRate) * 100 : kcityNum(city.taxRate);
      budgetRefs.taxSlider.value = String(kcityClamp(taxPct, 0, 25));
      budgetRefs.taxVal.textContent = kcityClamp(taxPct, 0, 25).toFixed(1) + '%';
    }
    var funding = city.funding || {};
    Object.keys(budgetRefs.funding).forEach(function (svc) {
      var ref = budgetRefs.funding[svc];
      if (document.activeElement === ref.slider) return;
      var raw = kcityNum(funding[svc], fundingScale === 'frac' ? 1 : 100);
      var pct = fundingScale === 'frac' ? raw * 100 : raw;
      ref.slider.value = String(kcityClamp(Math.round(pct), 0, 150));
      ref.val.textContent = Math.round(kcityClamp(pct, 0, 150)) + '%';
    });
    var loans = city.loans || [];
    var total = loans.reduce(function (sum, l) { return sum + kcityLoanBalance(l); }, 0);
    if (!loans.length || total <= 0) {
      budgetRefs.loanInfo.textContent = '目前沒有貸款。資金周轉不靈時可以向銀行借錢，但每月要還款付息。';
    } else {
      var parts = loans.map(function (l, i) {
        var monthly = (l && typeof l === 'object')
          ? (l.monthly || l.payment || l.monthlyPayment) : null;
        return '貸款 ' + (i + 1) + '：餘額 ' + kcityMoney(kcityLoanBalance(l)) +
          (monthly ? '（每月還 ' + kcityMoney(monthly) + '）' : '');
      });
      budgetRefs.loanInfo.textContent = '貸款總餘額 ' + kcityMoney(total) + '。' + parts.join('；');
    }
  }
  function setBar(ref, ratio, text) {
    var r = kcityClamp(kcityNum(ratio), 0, 1);
    ref.fill.style.width = (r * 100) + '%';
    ref.bar.classList.toggle('kcity-bad', r < 0.45);
    ref.bar.classList.toggle('kcity-warn', r >= 0.45 && r < 0.75);
    ref.val.textContent = text;
  }
  function refreshInfo() {
    if (!city || !infoRefs) return;
    var pc = kcityNum(city.powerCapacity), pu = kcityNum(city.powerUsed);
    setBar(infoRefs.bars.power, pc > 0 ? pu / pc : 0,
      kcityFmt(pu) + ' / ' + kcityFmt(pc) + ' MW');
    var wc = kcityNum(city.waterCapacity), wu = kcityNum(city.waterUsed);
    setBar(infoRefs.bars.water, wc > 0 ? wu / wc : 0,
      kcityFmt(wu) + ' / ' + kcityFmt(wc));
    var cov = city.coverage || {};
    Object.keys(infoRefs.coverage).forEach(function (svc) {
      var pct = kcityPct(cov[svc]);
      setBar(infoRefs.coverage[svc], pct / 100, Math.round(pct) + '%');
    });
    var s = infoRefs.stats;
    s.population.textContent = kcityFmt(city.population);
    s.workforce.textContent = kcityFmt(city.workforce);
    s.jobs.textContent = kcityFmt(city.jobs);
    s.unemployment.textContent = kcityPct(city.unemployment).toFixed(1) + '%';
    s.happiness.textContent = Math.round(kcityPct(city.happiness)) + '%';
    s.pollution.textContent = Math.round(kcityNum(city.avgPollution)) + '';
    s.landValue.textContent = kcityMoney(city.avgLandValue);
    var total = (city.loans || []).reduce(function (sum, l) { return sum + kcityLoanBalance(l); }, 0);
    s.loans.textContent = kcityMoney(total);
    s.size.textContent = city.w + ' × ' + city.h;
    renderInspect(selectedTile || hoverTile);
  }
  function refreshCharts() {
    if (!city || !chartRefs || activeTab !== 'charts') return;
    var h = city.history || {};
    var months = (h.month || []).map(function (m) {
      var mm = Math.max(0, Math.floor(kcityNum(m)));
      return (2026 + Math.floor(mm / 12)) + '/' + ((mm % 12) + 1);
    });
    kcityDrawChart(chartRefs.pop,
      [{ label: '人口', color: '#57c98a', data: h.population || [] },
       { label: '工作', color: '#5aa2e8', data: h.jobs || [] }],
      { title: '人口與工作機會', zeroBase: true, xLabels: months });
    kcityDrawChart(chartRefs.funds,
      [{ label: '資金', color: '#f5b942', data: h.funds || [] }],
      { title: '市庫資金 ($)', xLabels: months });
    kcityDrawChart(chartRefs.rci,
      [{ label: '住宅 R', color: '#57c98a', data: (h.demandR || []).map(kcityDemandPct) },
       { label: '商業 C', color: '#5aa2e8', data: (h.demandC || []).map(kcityDemandPct) },
       { label: '工業 I', color: '#f5b942', data: (h.demandI || []).map(kcityDemandPct) }],
      { title: 'RCI 需求', xLabels: months });
  }
  function refreshAll() {
    refreshHUD();
    if (activeTab === 'budget') refreshBudget();
    if (activeTab === 'info') refreshInfo();
    if (activeTab === 'charts') refreshCharts();
    renderAdvisor();
  }

  /* ================= tile inspect ================= */
  function tileInfoText(x, y) {
    if (!city || !city.tileAt) return '';
    var t = city.tileAt(x, y);
    if (!t) return '(' + x + ', ' + y + ') 地圖外';
    var parts = ['(' + x + ', ' + y + ') ' + kcityKindName(t.kind)];
    if (t.level) parts.push('等級 ' + t.level);
    if (t.pop) parts.push('人口 ' + kcityFmt(t.pop));
    if (t.jobs) parts.push('工作 ' + kcityFmt(t.jobs));
    parts.push(t.powered ? '⚡有電' : '⚡無電');
    parts.push(t.watered ? '💧有水' : '💧無水');
    if (t.pollution) parts.push('污染 ' + Math.round(t.pollution));
    if (t.landValue) parts.push('地價 ' + kcityMoney(t.landValue));
    if (t.burning) parts.push('🔥 燃燒中！');
    if (t.flooded) parts.push('🌊 淹水中');
    return parts.join(' · ');
  }
  function renderInspect(tile) {
    if (!infoRefs) return;
    var box = infoRefs.inspectBox;
    if (!tile || !city || !city.tileAt) {
      box.textContent = '點選地圖上的地塊（或用 🔍 檢視工具）查看詳情。';
      return;
    }
    var t = city.tileAt(tile.x, tile.y);
    if (!t) { box.textContent = '地圖外'; return; }
    box.innerHTML = '';
    var table = kcityEl('table');
    function row(label, value) {
      var tr = kcityEl('tr');
      tr.appendChild(kcityEl('td', '', label));
      tr.appendChild(kcityEl('td', '', value));
      table.appendChild(tr);
    }
    row('座標', '(' + tile.x + ', ' + tile.y + ')');
    row('種類', kcityKindName(t.kind));
    row('等級', t.level ? String(t.level) : '—');
    row('人口 / 工作', kcityFmt(t.pop) + ' / ' + kcityFmt(t.jobs));
    row('供電', t.powered ? '✅ 已供電' : '❌ 未供電');
    row('供水', t.watered ? '✅ 已供水' : '❌ 未供水');
    row('污染', String(Math.round(kcityNum(t.pollution))));
    row('地價', kcityMoney(t.landValue));
    if (t.traffic) row('交通流量', String(Math.round(kcityNum(t.traffic))));
    if (t.burning) row('狀態', '🔥 燃燒中！');
    if (t.flooded) row('狀態', '🌊 淹水中');
    box.appendChild(table);
  }

  /* ================= tool / speed / overlay ================= */
  function toolById(id) {
    for (var i = 0; i < TOOLS.length; i++) if (TOOLS[i].id === id) return TOOLS[i];
    return null;
  }
  function selectTool(id) {
    if (!toolById(id)) return;
    toolId = id;
    TOOLS.forEach(function (tool) {
      toolBtns[tool.id].classList.toggle('kcity-on', tool.id === id);
    });
    var tool = toolById(id);
    ui.toolHint.textContent = (tool.icon || '') + ' ' + (tool.name || id) +
      (tool.cost ? '（' + kcityMoney(tool.cost) + '）' : '') +
      (tool.desc ? '：' + tool.desc : '');
    updatePreview();
  }
  function setSpeed(next) {
    speed = next;
    Object.keys(speedBtns).forEach(function (k) {
      speedBtns[k].classList.toggle('kcity-on', Number(k) === next);
    });
    lastTickAt = performance.now();
  }
  function setOverlay(id) {
    overlayId = id;
    ui.overlaySel.value = id;
    if (renderer && renderer.setOverlay) {
      try { renderer.setOverlay(id); } catch (e) { /* noop */ }
    }
    ui.legend.innerHTML = '';
    if (id !== 'none' && KOS.cityRender && KOS.cityRender.overlayLegend) {
      try {
        (KOS.cityRender.overlayLegend(id) || []).forEach(function (item) {
          var row = kcityEl('div');
          var sw = kcityEl('i');
          sw.style.background = item.color || '#888';
          row.appendChild(sw);
          row.appendChild(document.createTextNode(item.label || ''));
          ui.legend.appendChild(row);
        });
      } catch (e) { /* legend optional */ }
    }
    drawMap();
  }

  /* ================= dialogs (own implementation) ================= */
  var modalEl = null;
  function closeDialog() {
    if (modalEl && modalEl.parentNode) modalEl.parentNode.removeChild(modalEl);
    modalEl = null;
    root.focus();
  }
  /* buttons: [{label, cls, value}] — onDone(value); Esc / backdrop = null */
  function showDialog(title, buildBody, buttons, onDone) {
    closeDialog();
    modalEl = kcityEl('div', 'kcity-modal');
    var dlg = kcityEl('div', 'kcity-dialog');
    dlg.appendChild(kcityEl('h3', '', title));
    var content = kcityEl('div');
    dlg.appendChild(content);
    var fields = buildBody ? buildBody(content) : null;
    var btnRow = kcityEl('div', 'kcity-dbtns');
    (buttons || [{ label: '確定', value: true, cls: 'kcity-primary' }]).forEach(function (cfg) {
      btnRow.appendChild(kcityBtn(cfg.label, '', function () {
        var value = cfg.value;
        closeDialog();
        if (onDone) onDone(value, fields);
      }, cfg.cls || ''));
    });
    dlg.appendChild(btnRow);
    modalEl.appendChild(dlg);
    modalEl.addEventListener('pointerdown', function (ev) {
      if (ev.target === modalEl) { closeDialog(); if (onDone) onDone(null, fields); }
    });
    modalEl.addEventListener('keydown', function (ev) {
      if (ev.key === 'Escape') { ev.stopPropagation(); closeDialog(); if (onDone) onDone(null, fields); }
      if (ev.key === 'Enter' && ev.target.tagName !== 'SELECT') {
        var primary = btnRow.querySelector('.kcity-primary') || btnRow.lastChild;
        if (primary) primary.click();
      }
    });
    root.appendChild(modalEl);
    var first = content.querySelector('input,select') || btnRow.querySelector('button');
    if (first) setTimeout(function () { first.focus(); if (first.select) first.select(); }, 30);
    return fields;
  }
  function field(content, label, input) {
    var wrap = kcityEl('div', 'kcity-field');
    wrap.appendChild(kcityEl('label', '', label));
    wrap.appendChild(input);
    content.appendChild(wrap);
    return input;
  }
  function textInput(value, placeholder) {
    var i = kcityEl('input');
    i.type = 'text'; i.value = value || '';
    if (placeholder) i.placeholder = placeholder;
    return i;
  }
  function selectInput(options, value) {
    var s = kcityEl('select');
    options.forEach(function (opt) {
      var o = kcityEl('option', '', opt[1]);
      o.value = opt[0];
      if (String(opt[0]) === String(value)) o.selected = true;
      s.appendChild(o);
    });
    return s;
  }
  function confirmDialog(title, text, confirmLabel, onYes, danger) {
    showDialog(title, function (content) {
      content.appendChild(kcityEl('div', 'kcity-note', text));
    }, [
      { label: '取消', value: false },
      { label: confirmLabel, value: true, cls: danger ? 'kcity-danger' : 'kcity-primary' }
    ], function (value) { if (value) onYes(); });
  }
  /* run fn, asking first when there are unsaved changes */
  function guardDirty(actionLabel, fn) {
    if (!dirty) { fn(); return; }
    confirmDialog('尚未儲存', '目前城市有未儲存的變更。' + actionLabel + '將會遺失這些變更，確定嗎？',
      '確定' + actionLabel, fn, true);
  }

  function newCityDialog() {
    guardDirty('建立新城市', function () {
      showDialog('🆕 建立新城市', function (content) {
        var name = field(content, '城市名稱', textInput('WhiskyBoss 市', '例如：噶瑪蘭市'));
        var size = field(content, '地圖大小', selectInput(
          [['48', '小（48 × 48）'], ['64', '中（64 × 64）'], ['96', '大（96 × 96）']], '64'));
        var seedRow = kcityEl('div', 'kcity-field');
        seedRow.appendChild(kcityEl('label', '', '地形種子（相同種子 = 相同地形）'));
        var seedWrap = kcityEl('div');
        seedWrap.style.display = 'flex'; seedWrap.style.gap = '6px';
        var seed = textInput(String(Math.floor(Math.random() * 1000000)));
        seed.style.flex = '1';
        seedWrap.appendChild(seed);
        seedWrap.appendChild(kcityBtn('🎲 隨機', '隨機種子', function () {
          seed.value = String(Math.floor(Math.random() * 1000000));
        }));
        seedRow.appendChild(seedWrap);
        content.appendChild(seedRow);
        var funds = field(content, '起始資金', selectInput(
          [['10000', '困難 — $10,000'], ['20000', '標準 — $20,000'],
           ['50000', '寬裕 — $50,000'], ['100000', '富裕 — $100,000']], '20000'));
        content.appendChild(kcityEl('div', 'kcity-note',
          '小提示：先蓋發電廠與抽水站，再鋪道路、劃分區，居民才會搬進來。'));
        return { name: name, size: size, seed: seed, funds: funds };
      }, [
        { label: '取消', value: false },
        { label: '🏙️ 建立城市', value: true, cls: 'kcity-primary' }
      ], function (value, f) {
        if (!value) return;
        var size = Number(f.size.value) || 64;
        startNewCity({
          name: f.name.value.trim() || '未命名城市',
          w: size, h: size,
          seed: Number(f.seed.value) || Math.floor(Math.random() * 1000000),
          funds: Number(f.funds.value) || 20000
        });
      });
    });
  }

  function openDialog() {
    guardDirty('開啟其他城市', function () {
      showDialog('📂 開啟城市', function (content) {
        content.appendChild(kcityEl('div', 'kcity-note', '/home/user/Cities/ 裡的城市檔案：'));
        var list = kcityEl('div', 'kcity-filelist');
        content.appendChild(list);
        var path = field(content, '或輸入完整路徑',
          textInput('/home/user/Cities/', '/home/user/Cities/我的城市.city'));
        var entries = [];
        try {
          if (KOS.fs && KOS.fs.list) entries = KOS.fs.list('/home/user/Cities') || [];
        } catch (e) { entries = []; }
        var cities = entries.filter(function (e) {
          return e && e.type !== 'dir' && /\.city$/i.test(e.name || '');
        });
        if (!cities.length) {
          list.appendChild(kcityEl('div', 'kcity-empty',
            '（沒有找到 .city 檔案 — 先儲存一座城市，或在下方輸入路徑）'));
        }
        cities.forEach(function (entry) {
          var b = kcityEl('button');
          b.type = 'button';
          b.appendChild(kcityEl('span', '', '🏙️ ' + entry.name));
          if (entry.size !== undefined) {
            b.appendChild(kcityEl('span', 'kcity-note', kcityFmt(entry.size) + ' B'));
          }
          b.addEventListener('click', function () {
            path.value = '/home/user/Cities/' + entry.name;
            path.focus();
          });
          b.addEventListener('dblclick', function () {
            closeDialog();
            loadFromPath('/home/user/Cities/' + entry.name);
          });
          list.appendChild(b);
        });
        return { path: path };
      }, [
        { label: '取消', value: false },
        { label: '📂 開啟', value: true, cls: 'kcity-primary' }
      ], function (value, f) {
        if (!value) return;
        var p = f.path.value.trim();
        if (!p || p.endsWith('/')) { toast('請選擇或輸入 .city 檔案路徑'); return; }
        loadFromPath(p);
      });
    });
  }

  function loanDialog(amount) {
    confirmDialog('🏦 銀行貸款',
      '向銀行貸款 ' + kcityMoney(amount) + '？款項會立即入帳，之後每月從預算中還款並支付利息。' +
      '目前貸款總餘額：' + kcityMoney((city.loans || []).reduce(function (s, l) {
        return s + kcityLoanBalance(l);
      }, 0)) + '。',
      '確定貸款', function () {
        var res;
        try { res = city.takeLoan(amount); } catch (e) { res = { ok: false, msg: String(e.message || e) }; }
        if (res && res.ok === false) {
          feedback(res.msg || '貸款失敗');
        } else {
          markDirty();
          toast('🏦 已貸入 ' + kcityMoney(amount));
          pushAdvisor('銀行已撥款 ' + kcityMoney(amount) + '，記得每月還款，別讓利息吃掉預算。');
        }
        refreshAll();
      });
  }

  function disasterDialog(type, label) {
    confirmDialog(label + '（示意）',
      '確定要在「' + (city.name || '城市') + '」引發這場災害嗎？建築可能受損，消防覆蓋越好損失越小。此為遊戲模擬示意。',
      '引發災害', function () {
        var res;
        try { res = city.triggerDisaster(type); } catch (e) { res = { ok: false, msg: String(e.message || e) }; }
        if (res && res.ok === false) {
          feedback(res.msg || '災害觸發失敗');
        } else {
          markDirty();
          var msg = (res && res.msg) || (label.replace('觸發', '') + '發生了！');
          banner('⚠️ ' + msg);
          pushAdvisor(msg);
          notify('WhiskyBoss City 災害', msg, '⚠️');
        }
        drawMap(); refreshAll();
      }, true);
  }

  /* ================= city lifecycle & file ops ================= */
  function detectScales() {
    taxScale = (city && Math.abs(kcityNum(city.taxRate)) <= 1) ? 'frac' : 'pct';
    var f = (city && city.funding) || {};
    var sample = f.police !== undefined ? f.police : 1;
    fundingScale = Math.abs(kcityNum(sample, 1)) <= 2 ? 'frac' : 'pct';
  }
  function setCity(nextCity, path, isDirty) {
    city = nextCity;
    currentPath = path || null;
    dirty = !!isDirty;
    lastReport = null;
    hoverTile = null;
    selectedTile = null;
    localMsgs = [];
    advisorIdx = 0;
    detectScales();
    if (!renderer) {
      if (KOS.cityRender && typeof KOS.cityRender.create === 'function') {
        try { renderer = KOS.cityRender.create(ui.canvas, city, {}); }
        catch (e) { renderer = null; }
      }
      if (!renderer) renderer = kcityFallbackRenderer(ui.canvas, city);
    } else if (renderer.setCity) {
      try { renderer.setCity(city); } catch (e) { /* keep old view */ }
    }
    if (renderer.setOverlay) { try { renderer.setOverlay(overlayId); } catch (e) { /* noop */ } }
    requestAnimationFrame(function () {
      if (destroyed) return;
      if (renderer.resize) renderer.resize();
      if (renderer.fitView) renderer.fitView();
      drawMap();
      drawMinimap(true);
    });
    selectTool(toolId);
    refreshAll();
    updateTitle();
  }
  function startNewCity(opts) {
    var next;
    try { next = KOS.city.createCity(opts); }
    catch (e) { toast('建立城市失敗：' + (e.message || e)); return; }
    setCity(next, null, false);
    pushAdvisor('🎩 歡迎來到「' + (next.name || opts.name) + '」，市長！先蓋發電廠⚡與抽水站💧，' +
      '再鋪道路🛣️、劃住宅區🏠，居民就會搬進來。記得看右上角的 RCI 需求條。');
    toast('🏙️ 新城市「' + (next.name || opts.name) + '」已建立');
  }
  function loadFromPath(path) {
    try {
      if (!KOS.fs || !KOS.fs.read) throw new Error('虛擬檔案系統尚未就緒');
      var text = KOS.fs.read(path);
      var loaded = KOS.city.deserialize(text);
      if (!loaded) throw new Error('檔案內容不是有效的城市存檔');
      setCity(loaded, path, false);
      pushAdvisor('📂 已載入「' + (loaded.name || path) + '」，人口 ' +
        kcityFmt(loaded.population) + '，資金 ' + kcityMoney(loaded.funds) + '。繼續建設吧，市長！');
      toast('📂 已開啟 ' + path);
    } catch (e) {
      if (!city) startNewCity({ name: 'WhiskyBoss 市', w: 64, h: 64, seed: Math.floor(Math.random() * 1000000), funds: 20000 });
      toast('開啟失敗：' + (e.message || e));
      pushAdvisor('⚠️ 無法開啟 ' + path + '：' + (e.message || e) + '。已改為建立新城市。');
    }
  }
  function writeFile(path, content) {
    if (!KOS.fs || !KOS.fs.write) throw new Error('虛擬檔案系統尚未就緒');
    if (KOS.fs.mkdir) {
      try { KOS.fs.mkdir(kcityDirOf(path), true); } catch (e) { /* may already exist */ }
    }
    KOS.fs.write(path, content);
  }
  function doSave(path) {
    try {
      writeFile(path, KOS.city.serialize(city));
      currentPath = path;
      dirty = false;
      updateTitle();
      toast('💾 已儲存到 ' + path);
      notify('WhiskyBoss City', '「' + (city.name || '城市') + '」已儲存到 ' + path, '💾');
      return true;
    } catch (e) {
      toast('儲存失敗：' + (e.message || e));
      pushAdvisor('⚠️ 儲存失敗：' + (e.message || e));
      return false;
    }
  }
  function saveCity(saveAs) {
    if (!city) return;
    if (!saveAs && currentPath) { doSave(currentPath); return; }
    var suggested = currentPath ||
      '/home/user/Cities/' + kcitySanitizeName(city.name) + '.city';
    if (!saveAs) { doSave(suggested); return; }
    showDialog('💾 另存新檔', function (content) {
      var path = field(content, '儲存路徑（.city）', textInput(suggested));
      content.appendChild(kcityEl('div', 'kcity-note',
        '檔案會存進 WhiskyBoss OS 的虛擬檔案系統，可在檔案總管裡找到。'));
      return { path: path };
    }, [
      { label: '取消', value: false },
      { label: '💾 儲存', value: true, cls: 'kcity-primary' }
    ], function (value, f) {
      if (!value) return;
      var p = f.path.value.trim();
      if (!p) { toast('請輸入儲存路徑'); return; }
      if (!/\.city$/i.test(p)) p += '.city';
      var exists = false;
      try { exists = !!(KOS.fs && KOS.fs.exists && KOS.fs.exists(p)); } catch (e) { exists = false; }
      if (exists && p !== currentPath) {
        confirmDialog('覆寫檔案？', p + ' 已存在，確定要覆寫嗎？', '覆寫',
          function () { doSave(p); }, true);
      } else {
        doSave(p);
      }
    });
  }
  function exportBudget() {
    if (!city) return;
    var path = '/home/user/Sheets/' + kcitySanitizeName(city.name) + '預算.sheet';
    try {
      if (typeof KOS.city.budgetSheet !== 'function') throw new Error('模擬核心不支援預算匯出');
      writeFile(path, KOS.city.budgetSheet(city));
    } catch (e) {
      toast('匯出失敗：' + (e.message || e));
      return;
    }
    toast('📊 預算已匯出到 ' + path);
    pushAdvisor('預算表已匯出到 ' + path + '，可以在 WhiskyBoss Sheet 裡做進一步分析。');
    if (KOS.openApp) {
      confirmDialog('📊 匯出完成', '預算已寫入 ' + path + '。要現在用 WhiskyBoss Sheet 開啟嗎？',
        '開啟試算表', function () {
          try { KOS.openApp('sheet', { path: path }); }
          catch (e) { toast('開啟試算表失敗：' + (e.message || e)); }
        });
    }
  }

  /* ================= map drawing ================= */
  function drawMap(now) {
    if (!renderer || destroyed) return;
    try { renderer.draw(now); } catch (e) { /* renderer hiccup: keep UI alive */ }
  }
  function drawMinimap(force) {
    if (!renderer || !renderer.drawMinimap || destroyed) return;
    var now = performance.now();
    if (!force && now - lastMinimapAt < 600) return;
    lastMinimapAt = now;
    try { renderer.drawMinimap(ui.minimap); } catch (e) { /* optional */ }
  }
  function updatePreview() {
    if (!renderer || !renderer.setToolPreview) return;
    var tool = toolById(toolId);
    var ok = !tool || !tool.cost || !city || kcityNum(tool.cost) <= kcityNum(city.funds);
    try { renderer.setToolPreview(hoverTile, ok); } catch (e) { /* noop */ }
  }
  function setHover(tile) {
    hoverTile = tile;
    if (renderer && renderer.setHover) {
      try { renderer.setHover(tile); } catch (e) { /* noop */ }
    }
    updatePreview();
    if (tile) {
      ui.hoverLine.textContent = tileInfoText(tile.x, tile.y);
      if (activeTab === 'info') renderInspect(tile);
    } else {
      ui.hoverLine.textContent = '左鍵建設（可拖曳）· 右鍵拖曳平移 · 滾輪縮放 · 空白鍵暫停';
      if (activeTab === 'info') renderInspect(selectedTile);
    }
  }

  /* ================= painting & navigation ================= */
  var pointers = new Map();
  var dragMode = null;        /* 'paint' | 'pan' | 'pinch' */
  var lastPos = null;
  var lastPaintTile = null;
  var pinchDist = 0, pinchMid = null;

  function canvasPos(ev) {
    var rect = ui.canvas.getBoundingClientRect();
    return { x: ev.clientX - rect.left, y: ev.clientY - rect.top };
  }
  function tileAtPos(pos) {
    if (!renderer || !renderer.screenToTile) return null;
    try { return renderer.screenToTile(pos.x, pos.y); } catch (e) { return null; }
  }
  function applyAt(tile) {
    if (!tile || !city) return;
    selectedTile = tile;
    if (toolId === 'inspect') {
      ui.hoverLine.textContent = tileInfoText(tile.x, tile.y);
      if (activeTab === 'info') renderInspect(tile);
      return;
    }
    var res;
    try { res = city.apply(tile.x, tile.y, toolId); }
    catch (e) { res = { ok: false, msg: String(e.message || e) }; }
    if (res && res.ok) {
      markDirty();
      if (res.msg) ui.hoverLine.textContent = res.msg;
      else ui.hoverLine.textContent = tileInfoText(tile.x, tile.y);
      refreshHUD();
      if (activeTab === 'info') renderInspect(tile);
      drawMinimap(false);
    } else {
      feedback((res && res.msg) || '無法在這裡建設');
      refreshHUD();
    }
    updatePreview();
    drawMap();
  }
  /* Bresenham line so fast drags paint a continuous row of tiles */
  function paintLine(from, to) {
    if (!from) { applyAt(to); return; }
    var x0 = from.x, y0 = from.y, x1 = to.x, y1 = to.y;
    var dx = Math.abs(x1 - x0), dy = -Math.abs(y1 - y0);
    var sx = x0 < x1 ? 1 : -1, sy = y0 < y1 ? 1 : -1;
    var err = dx + dy, guard = 0;
    while (guard++ < 512) {
      if (x0 !== from.x || y0 !== from.y) applyAt({ x: x0, y: y0 });
      if (x0 === x1 && y0 === y1) break;
      var e2 = 2 * err;
      if (e2 >= dy) { err += dy; x0 += sx; }
      if (e2 <= dx) { err += dx; y0 += sy; }
    }
  }

  ui.canvas.addEventListener('contextmenu', function (ev) { ev.preventDefault(); });
  ui.canvas.addEventListener('pointerdown', function (ev) {
    focused = true;
    root.focus();
    var pos = canvasPos(ev);
    pointers.set(ev.pointerId, pos);
    try { ui.canvas.setPointerCapture(ev.pointerId); } catch (e) { /* noop */ }
    if (pointers.size === 2) {
      dragMode = 'pinch';
      var pts = Array.from(pointers.values());
      pinchDist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
      pinchMid = { x: (pts[0].x + pts[1].x) / 2, y: (pts[0].y + pts[1].y) / 2 };
      return;
    }
    if (pointers.size > 2) return;
    lastPos = pos;
    if (ev.button === 2 || ev.button === 1 || (ev.button === 0 && spaceDown)) {
      dragMode = 'pan';
      if (spaceDown) spacePanned = true;
      ui.canvas.classList.add('kcity-panning');
      ev.preventDefault();
      return;
    }
    if (ev.button === 0) {
      dragMode = 'paint';
      var tile = tileAtPos(pos);
      lastPaintTile = tile;
      if (tile) {
        applyAt(tile);
        if (toolId === 'inspect') switchTab('info');
      }
    }
  });
  ui.canvas.addEventListener('pointermove', function (ev) {
    var pos = canvasPos(ev);
    if (pointers.has(ev.pointerId)) pointers.set(ev.pointerId, pos);
    if (dragMode === 'pinch' && pointers.size >= 2) {
      var pts = Array.from(pointers.values());
      var dist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
      var mid = { x: (pts[0].x + pts[1].x) / 2, y: (pts[0].y + pts[1].y) / 2 };
      if (renderer) {
        if (pinchDist > 0 && renderer.zoomAt) {
          try { renderer.zoomAt(mid.x, mid.y, dist / pinchDist); } catch (e) { /* noop */ }
        }
        if (pinchMid && renderer.panBy) {
          try { renderer.panBy(mid.x - pinchMid.x, mid.y - pinchMid.y); } catch (e) { /* noop */ }
        }
      }
      pinchDist = dist; pinchMid = mid;
      drawMap();
      return;
    }
    if (dragMode === 'pan' && lastPos) {
      if (renderer && renderer.panBy) {
        try { renderer.panBy(pos.x - lastPos.x, pos.y - lastPos.y); } catch (e) { /* noop */ }
      }
      lastPos = pos;
      drawMap();
      drawMinimap(false);
      return;
    }
    var tile = tileAtPos(pos);
    if (!hoverTile || !tile || hoverTile.x !== tile.x || hoverTile.y !== tile.y) {
      setHover(tile);
    }
    if (dragMode === 'paint' && tile) {
      if (!lastPaintTile || lastPaintTile.x !== tile.x || lastPaintTile.y !== tile.y) {
        if (toolId === 'inspect') applyAt(tile);
        else paintLine(lastPaintTile, tile);
        lastPaintTile = tile;
      }
    }
    lastPos = pos;
  });
  function endPointer(ev) {
    pointers.delete(ev.pointerId);
    if (pointers.size === 0) {
      var wasPainting = dragMode === 'paint';
      dragMode = null;
      lastPaintTile = null;
      ui.canvas.classList.remove('kcity-panning');
      if (wasPainting) { refreshAll(); drawMinimap(true); }
    } else if (pointers.size === 1 && dragMode === 'pinch') {
      dragMode = null;   /* wait for a fresh touch before painting again */
      lastPos = Array.from(pointers.values())[0];
    }
  }
  ui.canvas.addEventListener('pointerup', endPointer);
  ui.canvas.addEventListener('pointercancel', endPointer);
  ui.canvas.addEventListener('pointerleave', function () {
    if (!dragMode) setHover(null);
  });
  ui.canvas.addEventListener('wheel', function (ev) {
    ev.preventDefault();
    focused = true;
    var pos = canvasPos(ev);
    var factor = Math.exp(-ev.deltaY * 0.0012);
    if (renderer && renderer.zoomAt) {
      try { renderer.zoomAt(pos.x, pos.y, factor); } catch (e) { /* noop */ }
    }
    setHover(tileAtPos(pos));
    drawMap();
    drawMinimap(false);
  }, { passive: false });
  ui.canvas.addEventListener('dblclick', function (ev) {
    var pos = canvasPos(ev);
    if (renderer && renderer.zoomAt) {
      try { renderer.zoomAt(pos.x, pos.y, 1.45); } catch (e) { /* noop */ }
    }
    drawMap();
  });

  /* minimap click / drag to jump */
  var minimapDrag = false;
  function minimapJump(ev) {
    if (!city || !renderer || !renderer.centerOn) return;
    var rect = ui.minimap.getBoundingClientRect();
    var tx = (ev.clientX - rect.left) / Math.max(1, rect.width) * city.w;
    var ty = (ev.clientY - rect.top) / Math.max(1, rect.height) * city.h;
    try { renderer.centerOn(kcityClamp(tx, 0, city.w - 1), kcityClamp(ty, 0, city.h - 1)); }
    catch (e) { /* noop */ }
    drawMap();
    drawMinimap(true);
  }
  ui.minimap.addEventListener('pointerdown', function (ev) {
    minimapDrag = true;
    try { ui.minimap.setPointerCapture(ev.pointerId); } catch (e) { /* noop */ }
    minimapJump(ev);
  });
  ui.minimap.addEventListener('pointermove', function (ev) {
    if (minimapDrag) minimapJump(ev);
  });
  ui.minimap.addEventListener('pointerup', function () { minimapDrag = false; });
  ui.minimap.addEventListener('pointercancel', function () { minimapDrag = false; });

  /* ================= keyboard ================= */
  var keyToTool = {};
  Object.keys(KCITY_HOTKEYS).forEach(function (id) {
    keyToTool[KCITY_HOTKEYS[id].toLowerCase()] = id;
  });
  function isTypingTarget(ev) {
    var t = ev.target;
    return t && (t.tagName === 'INPUT' || t.tagName === 'SELECT' ||
      t.tagName === 'TEXTAREA' || t.isContentEditable);
  }
  function zoomCenter(factor) {
    var rect = ui.canvas.getBoundingClientRect();
    if (renderer && renderer.zoomAt) {
      try { renderer.zoomAt(rect.width / 2, rect.height / 2, factor); } catch (e) { /* noop */ }
    }
    drawMap();
    drawMinimap(false);
  }
  function cycleTool(dir) {
    var idx = 0;
    TOOLS.forEach(function (tool, i) { if (tool.id === toolId) idx = i; });
    var next = TOOLS[(idx + dir + TOOLS.length) % TOOLS.length];
    if (next) selectTool(next.id);
  }
  function onKeyDown(ev) {
    if (destroyed || !focused || modalEl || !root.isConnected) return;
    if ((ev.ctrlKey || ev.metaKey) && !ev.altKey) {
      var ck = ev.key.toLowerCase();
      if (ck === 's') { ev.preventDefault(); saveCity(false); }
      else if (ck === 'o') { ev.preventDefault(); openDialog(); }
      else if (ck === 'n') { ev.preventDefault(); newCityDialog(); }
      return;
    }
    if (isTypingTarget(ev)) return;
    var key = ev.key;
    if (key === ' ' || key === 'Spacebar') {
      ev.preventDefault();
      if (!ev.repeat) { spaceDown = true; spacePanned = false; }
      return;
    }
    if (key === '+' || key === '=') { zoomCenter(1.25); return; }
    if (key === '-' || key === '_') { zoomCenter(0.8); return; }
    if (key === '[') { cycleTool(-1); return; }
    if (key === ']') { cycleTool(1); return; }
    if (key.indexOf('Arrow') === 0) {
      ev.preventDefault();
      var step = ev.shiftKey ? 120 : 44;
      var dx = key === 'ArrowLeft' ? step : key === 'ArrowRight' ? -step : 0;
      var dy = key === 'ArrowUp' ? step : key === 'ArrowDown' ? -step : 0;
      if (renderer && renderer.panBy) {
        try { renderer.panBy(dx, dy); } catch (e) { /* noop */ }
      }
      drawMap();
      drawMinimap(false);
      return;
    }
    var lower = key.toLowerCase();
    if (lower === 'f') {
      if (renderer && renderer.fitView) renderer.fitView();
      drawMap(); drawMinimap(true);
      return;
    }
    if (lower === 'p') { setSpeed(speed === 0 ? 1 : 0); return; }
    if (key === 'Escape') { selectTool('inspect'); return; }
    if (keyToTool[lower] && toolById(keyToTool[lower])) selectTool(keyToTool[lower]);
  }
  function onKeyUp(ev) {
    if (ev.key === ' ' || ev.key === 'Spacebar') {
      var wasDown = spaceDown;
      spaceDown = false;
      /* plain space tap = pause toggle; space+drag was panning */
      if (wasDown && !spacePanned && focused && !modalEl && !isTypingTarget(ev)) {
        setSpeed(speed === 0 ? 1 : 0);
        toast(speed === 0 ? '⏸ 已暫停' : '▶ 繼續運轉');
      }
      spacePanned = false;
    }
  }
  function onDocPointerDown(ev) {
    focused = root.contains(ev.target);
  }
  root.addEventListener('focusin', function () { focused = true; });
  document.addEventListener('keydown', onKeyDown);
  document.addEventListener('keyup', onKeyUp);
  document.addEventListener('pointerdown', onDocPointerDown, true);

  /* ================= simulation loop ================= */
  function doTick() {
    if (!city || destroyed) return;
    var report;
    try { report = city.tick(); }
    catch (e) {
      setSpeed(0);
      pushAdvisor('⚠️ 模擬發生錯誤，已自動暫停：' + (e.message || e));
      return;
    }
    lastReport = report || lastReport;
    markDirty();
    var disasters = (report && report.disasters) || [];
    disasters.forEach(function (d) {
      var text = kcityMsgText(d) || '城市發生災害！';
      banner('⚠️ ' + text);
      pushAdvisor(text);
      notify('WhiskyBoss City 災害', text, '⚠️');
    });
    if (report && report.messages && report.messages.length && !disasters.length) {
      advisorIdx = 0;   /* newest city message first */
    }
    if (city && kcityNum(city.funds) < 0 && kcityNum(city.funds) > -5000) {
      /* occasional nudge, not every month */
      if (Math.floor(kcityNum(city.month)) % 3 === 0) {
        pushAdvisor('💰 市庫已經赤字（' + kcityMoney(city.funds) +
          '）！考慮調高稅率、削減經費，或向銀行貸款周轉。');
      }
    }
    refreshAll();
    drawMinimap(false);
  }
  function frame(now) {
    if (destroyed) return;
    rafId = requestAnimationFrame(frame);
    if (speed > 0 && city) {
      var interval = speed >= 4 ? 300 : 1200;
      if (!lastTickAt) lastTickAt = now;
      if (now - lastTickAt >= interval) {
        lastTickAt = now;
        doTick();
      }
    } else {
      lastTickAt = now;
    }
    drawMap(now);
  }

  /* ================= resize / close / cleanup ================= */
  function handleResize() {
    if (destroyed) return;
    if (renderer && renderer.resize) {
      try { renderer.resize(); } catch (e) { /* noop */ }
    }
    drawMap();
    drawMinimap(true);
    if (activeTab === 'charts') refreshCharts();
  }
  if (win && win.onResize) {
    try { win.onResize(handleResize); } catch (e) { /* optional */ }
  }
  if (typeof ResizeObserver !== 'undefined') {
    var resizeQueued = false;
    resizeObs = new ResizeObserver(function () {
      if (resizeQueued || destroyed) return;
      resizeQueued = true;
      requestAnimationFrame(function () { resizeQueued = false; handleResize(); });
    });
    resizeObs.observe(ui.mapWrap);
  }
  function cleanup() {
    if (destroyed) return;
    destroyed = true;
    cancelAnimationFrame(rafId);
    clearInterval(advisorTimer);
    clearTimeout(toastTimer);
    clearTimeout(bannerTimer);
    document.removeEventListener('keydown', onKeyDown);
    document.removeEventListener('keyup', onKeyUp);
    document.removeEventListener('pointerdown', onDocPointerDown, true);
    if (resizeObs) resizeObs.disconnect();
    if (renderer && renderer.destroy) {
      try { renderer.destroy(); } catch (e) { /* noop */ }
    }
  }
  if (win && win.onClose) {
    try {
      win.onClose(function () {
        if (dirty && !allowClose) {
          /* Try to veto the close and ask; if the WM closes anyway,
             the timeout below notices the detached root and cleans up. */
          showDialog('尚未儲存的城市',
            function (content) {
              content.appendChild(kcityEl('div', 'kcity-note',
                '「' + (city ? city.name : '城市') + '」有未儲存的變更。關閉前要先儲存嗎？'));
            }, [
              { label: '取消', value: 'cancel' },
              { label: '不儲存關閉', value: 'discard', cls: 'kcity-danger' },
              { label: '💾 儲存並關閉', value: 'save', cls: 'kcity-primary' }
            ], function (value) {
              if (value === 'save') {
                saveCity(false);
                allowClose = true;
                if (win.close) win.close();
              } else if (value === 'discard') {
                allowClose = true;
                if (win.close) win.close();
              }
            });
          setTimeout(function () {
            if (!root.isConnected) {
              notify('WhiskyBoss City', '城市視窗已關閉，未儲存的變更已遺失。', '⚠️');
              cleanup();
            }
          }, 80);
          return false;
        }
        cleanup();
        return true;
      });
    } catch (e) { /* onClose optional */ }
  }

  /* ================= init ================= */
  switchTab('budget');
  setSpeed(1);
  selectTool('inspect');
  setOverlay('none');
  advisorTimer = setInterval(function () {
    if (destroyed) return;
    if (advisorMessages().length > 1) { advisorIdx++; renderAdvisor(); }
  }, 7000);

  if (args && args.path) {
    loadFromPath(args.path);
  } else {
    startNewCity({
      name: 'WhiskyBoss 市', w: 64, h: 64,
      seed: Math.floor(Math.random() * 1000000), funds: 20000
    });
  }
  focused = true;
  lastTickAt = performance.now();
  rafId = requestAnimationFrame(frame);
  setTimeout(function () { if (!destroyed) root.focus(); }, 60);
}

if (KOS.registerApp) {
  KOS.registerApp({
    id: 'city',
    name: 'WhiskyBoss City',
    icon: '🏙️',
    category: '遊戲',
    width: 1120,
    height: 740,
    open: function (args, win) { kcityOpen(args, win); }
  });
}
