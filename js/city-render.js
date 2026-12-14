var KOS = globalThis.KOS || (globalThis.KOS = {});
/* WhiskyBoss City — 程序化 canvas 渲染器（地形、道路、建築、覆蓋圖層、小地圖）。
   純繪圖、無圖片素材；所有變化皆由座標雜湊決定，逐幀穩定不閃爍。 */
(function () {
  'use strict';

  /* ---------- 基礎工具 ---------- */
  function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }
  function lerp(a, b, t) { return a + (b - a) * t; }
  function mod1(v) { return v - Math.floor(v); }

  /* 確定性雜湊：同一 (x,y,variant,n) 永遠得到同一值，不使用隨機數 */
  function hash32(x, y, v, n) {
    var h = Math.imul((x | 0) + 0x9e37, 374761393); h ^= Math.imul((y | 0) + 0x85eb, 668265263);
    h ^= Math.imul(((v | 0) + 1) * 31 + (n | 0), 1274126177); h = Math.imul(h ^ (h >>> 13), 1103515245); h ^= h >>> 16;
    return h >>> 0;
  }
  function rf(x, y, v, n) { return hash32(x, y, v, n) / 4294967296; }
  function pick(arr, x, y, v, n) { return arr[hash32(x, y, v, n) % arr.length]; }

  /* ---------- 預先計算的色票（draw() 內不配置大陣列） ---------- */
  var GRASS = ['#7fae56', '#84b45a', '#79a650', '#8ab85f', '#76a34e', '#81b057'];
  var GRASS_DARK = ['#5d8a3e', '#639144', '#588239', '#689747']; var WATER = ['#2e7fb8', '#2b78b0', '#3388c2', '#2a74ac'];
  var FOREST_GROUND = ['#4f7d38', '#54843c', '#4a7534', '#598a40'];
  var TREE_GREENS = ['#2f6626', '#38752c', '#2a5c22', '#417f33', '#356e2a'];
  var WALLS_R = ['#f2e3c6', '#e8d3ae', '#f6ead2', '#e2c9a8', '#efe0c0', '#e9d8c8'];
  var ROOFS_R = ['#b5523c', '#9c4634', '#c4622f', '#7a5a44', '#a34a3a', '#8c5a3c'];
  var WALLS_R2 = ['#d9c8a9', '#cbb894', '#d3bfa0', '#c9b8a4', '#dcc7ad'];
  var WALLS_C = ['#c8d4de', '#b9c9d6', '#d4dde4', '#aec2d2', '#c2cfda'];
  var SIGNS_C = ['#e74c3c', '#f39c12', '#2e86c1', '#27ae60', '#8e44ad', '#e67e22', '#16a085'];
  var WALLS_I = ['#b0a89c', '#a39a8c', '#bab2a4', '#9c9484', '#aca294']; var ROOFS_I = ['#6e6a62', '#7c766a', '#5f5c56', '#847c6e'];
  var CAR_COLORS = ['#d64541', '#ecf0f1', '#2e86c1', '#f5b041', '#27ae60', '#7d3c98', '#2c3e50', '#e67e22'];
  var FLOWER_COLORS = ['#f7dc6f', '#f1948a', '#f8f9f9', '#bb8fce'];

  /* 色階表：101 階預先算好，覆蓋圖層直接查表 */
  function buildRamp(stops) {
    var table = new Array(101);
    for (var i = 0; i <= 100; i++) {
      var t = i / 100, seg = 0;
      while (seg < stops.length - 2 && t > stops[seg + 1][0]) seg++;
      var a = stops[seg], b = stops[seg + 1]; var f = b[0] === a[0] ? 0 : clamp((t - a[0]) / (b[0] - a[0]), 0, 1);
      var r = Math.round(lerp(a[1], b[1], f)); var g = Math.round(lerp(a[2], b[2], f)); var bl = Math.round(lerp(a[3], b[3], f));
      table[i] = 'rgb(' + r + ',' + g + ',' + bl + ')';
    }
    return table;
  }
  var RAMP_POLLUTION = buildRamp([[0, 46, 160, 67], [0.45, 241, 196, 15], [0.75, 230, 126, 34], [1, 192, 30, 30]]);
  var RAMP_LANDVALUE = buildRamp([[0, 30, 60, 140], [0.4, 32, 140, 160], [0.7, 90, 180, 110], [1, 245, 197, 66]]);
  var RAMP_TRAFFIC = buildRamp([[0, 39, 174, 96], [0.45, 241, 196, 15], [0.75, 230, 126, 34], [1, 192, 30, 30]]);

  var TILE_COLORS = {
    grass: '#7fae56', water: '#2e7fb8', forest: '#3d6b2c', road: '#4a4a4f',
    zoneR: '#8fce6e', zoneC: '#6aa8d8', zoneI: '#e0a458',
    powerCoal: '#8d8578', powerWind: '#cfe8d8', powerSolar: '#2c5f8a',
    waterPump: '#5aa7c7', police: '#3b5bdb', fire: '#d64541',
    hospital: '#f2f2f2', school: '#e8b04b', park: '#57a047', rubble: '#8a8378'
  };
  /* 小地圖依發展等級加深的區域色 */
  var ZONE_LEVEL_COLORS = {
    zoneR: ['#a8d88e', '#7fbf5f', '#5da244', '#3f7d2e'],
    zoneC: ['#9cc4e4', '#6aa8d8', '#487fb8', '#2f5f94'],
    zoneI: ['#eec088', '#e0a458', '#c47f34', '#9c6120']
  };
  var SERVICE_COLORS = { police: '#3b82f6', fire: '#ef4444', hospital: '#f472b6', school: '#f59e0b' };
  var PLANTS = { powerCoal: 1, powerWind: 1, powerSolar: 1 };
  var SERVICES = { police: 1, fire: 1, hospital: 1, school: 1 };
  var SPECIALS = {
    powerCoal: 1, powerWind: 1, powerSolar: 1, waterPump: 1,
    police: 1, fire: 1, hospital: 1, school: 1, park: 1
  };

  function isZone(kind) { return kind === 'zoneR' || kind === 'zoneC' || kind === 'zoneI'; }
  function isDeveloped(tile) { return isZone(tile.kind) && tile.level > 0; }
  function isBuilding(tile) { return isDeveloped(tile) || !!SPECIALS[tile.kind]; }
  function needsPower(tile) {
    return isDeveloped(tile) || !!SERVICES[tile.kind] || tile.kind === 'waterPump';
  }
  function needsWater(tile) { return isDeveloped(tile) || !!SERVICES[tile.kind]; }
  function tileAt(city, x, y) {
    if (!city || x < 0 || y < 0 || x >= city.w || y >= city.h) return null;
    return city.tiles[y * city.w + x] || null;
  }
  function kindAt(city, x, y) {
    var t = tileAt(city, x, y);
    return t ? t.kind : null;
  }

  /* ---------- canvas 小工具 ---------- */
  function rect(ctx, x, y, w, h, fill) {
    ctx.fillStyle = fill; ctx.fillRect(x, y, w, h);
  }
  function circle(ctx, x, y, r, fill) {
    ctx.fillStyle = fill; ctx.beginPath(); ctx.arc(x, y, Math.max(0.1, r), 0, Math.PI * 2);
    ctx.fill();
  }
  function ellipse(ctx, x, y, rx, ry, fill) {
    ctx.fillStyle = fill; ctx.beginPath(); ctx.ellipse(x, y, Math.max(0.1, rx), Math.max(0.1, ry), 0, 0, Math.PI * 2);
    ctx.fill();
  }
  function rrPath(ctx, x, y, w, h, r) {
    r = Math.min(r, w / 2, h / 2); ctx.beginPath(); ctx.moveTo(x + r, y);
    ctx.lineTo(x + w - r, y); ctx.arcTo(x + w, y, x + w, y + r, r); ctx.lineTo(x + w, y + h - r);
    ctx.arcTo(x + w, y + h, x + w - r, y + h, r); ctx.lineTo(x + r, y + h); ctx.arcTo(x, y + h, x, y + h - r, r);
    ctx.lineTo(x, y + r); ctx.arcTo(x, y, x + r, y, r); ctx.closePath();
  }
  function rrect(ctx, x, y, w, h, r, fill) {
    ctx.fillStyle = fill; rrPath(ctx, x, y, w, h, r); ctx.fill();
  }
  function tri(ctx, x1, y1, x2, y2, x3, y3, fill) {
    ctx.fillStyle = fill; ctx.beginPath(); ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2); ctx.lineTo(x3, y3); ctx.closePath();
    ctx.fill();
  }
  function poly(ctx, pts, fill) {
    ctx.fillStyle = fill; ctx.beginPath(); ctx.moveTo(pts[0], pts[1]);
    for (var i = 2; i < pts.length; i += 2) ctx.lineTo(pts[i], pts[i + 1]);
    ctx.closePath(); ctx.fill();
  }
  function seg(ctx, x1, y1, x2, y2, stroke, width) {
    ctx.strokeStyle = stroke; ctx.lineWidth = width; ctx.beginPath();
    ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
  }
  function glyph(ctx, text, x, y, size, fill) {
    ctx.fillStyle = fill; ctx.font = 'bold ' + Math.max(6, size) + 'px sans-serif'; ctx.textAlign = 'center';
    ctx.textBaseline = 'middle'; ctx.fillText(text, x, y);
  }
  /* 建築陰影：向東南偏移，高度越高越長 */
  function shadow(ctx, x, y, w, h, s, level) {
    var off = s * (0.04 + level * 0.035); ctx.fillStyle = 'rgba(20,30,15,0.28)'; ctx.fillRect(x + off, y + off * 0.8, w, h);
  }
  /* 一棵樹：樹幹 + 三層樹冠（圓或三角依雜湊） */
  function tree(ctx, cx, cy, r, tx, ty, v, n) {
    rect(ctx, cx - r * 0.09, cy + r * 0.35, r * 0.18, r * 0.5, '#6b4a2f');
    var green = pick(TREE_GREENS, tx, ty, v, n); var green2 = pick(TREE_GREENS, tx, ty, v, n + 40);
    if (rf(tx, ty, v, n + 80) < 0.45) {
      tri(ctx, cx, cy - r * 1.25, cx - r * 0.85, cy + r * 0.45, cx + r * 0.85, cy + r * 0.45, green);
      tri(ctx, cx, cy - r * 0.85, cx - r * 0.6, cy + r * 0.2, cx + r * 0.6, cy + r * 0.2, green2);
    } else {
      circle(ctx, cx, cy, r * 0.85, green); circle(ctx, cx - r * 0.4, cy + r * 0.25, r * 0.55, green2);
      circle(ctx, cx + r * 0.42, cy + r * 0.2, r * 0.5, green);
      circle(ctx, cx - r * 0.2, cy - r * 0.3, r * 0.32, 'rgba(255,255,220,0.18)');
    }
  }
  /* 窗戶格：通電亮暖黃燈、未通電深灰藍；亮燈比例由雜湊決定 */
  function windows(ctx, x, y, w, h, cols, rows, powered, tx, ty, v) {
    if (w < 3 || h < 3 || cols < 1 || rows < 1) return;
    var cw = w / cols, ch = h / rows; var ww = Math.max(1, cw * 0.55), wh = Math.max(1, ch * 0.55);
    for (var r = 0; r < rows; r++) {
      for (var c = 0; c < cols; c++) {
        var lit = powered && rf(tx, ty, v, 200 + r * 17 + c) < 0.72; var wx = x + c * cw + (cw - ww) / 2;
        var wy = y + r * ch + (ch - wh) / 2; rect(ctx, wx, wy, ww, wh, lit ? '#ffd873' : '#33424f');
        if (lit && ww > 3) rect(ctx, wx, wy, ww, wh * 0.35, '#ffe9a8');
      }
    }
  }
  /* 煙霧：相位隨時間上升擴散淡出 */
  function smoke(ctx, cx, cy, s, now, seed, count, strength) {
    for (var i = 0; i < count; i++) {
      var ph = mod1(now / 2600 + i / count + seed);
      var px = cx + ph * s * 0.34 + Math.sin((ph + seed) * 6.28) * s * 0.04; var py = cy - ph * s * 0.95;
      var r = s * (0.055 + ph * 0.15); var a = (1 - ph) * 0.34 * strength;
      if (a > 0.01) circle(ctx, px, py, r, 'rgba(105,105,110,' + a.toFixed(3) + ')');
    }
  }

  /* ---------- 地形 ---------- */
  function drawGrassBase(ctx, sx, sy, s, tx, ty, v, dark) {
    rect(ctx, sx, sy, s + 0.5, s + 0.5, pick(dark ? GRASS_DARK : GRASS, tx, ty, v, 1));
    if (s < 13) return;
    /* 草葉與偶爾的小花，位置固定 */
    ctx.strokeStyle = 'rgba(40,80,30,0.35)'; ctx.lineWidth = Math.max(1, s * 0.03); ctx.beginPath();
    for (var i = 0; i < 4; i++) {
      var gx = sx + (0.12 + rf(tx, ty, v, 10 + i) * 0.76) * s; var gy = sy + (0.15 + rf(tx, ty, v, 20 + i) * 0.75) * s;
      ctx.moveTo(gx, gy); ctx.lineTo(gx + s * 0.03, gy - s * 0.09); ctx.moveTo(gx + s * 0.05, gy);
      ctx.lineTo(gx + s * 0.09, gy - s * 0.07);
    }
    ctx.stroke();
    if (rf(tx, ty, v, 30) < 0.14) {
      circle(ctx, sx + (0.2 + rf(tx, ty, v, 31) * 0.6) * s,
        sy + (0.2 + rf(tx, ty, v, 32) * 0.6) * s,
        Math.max(1, s * 0.045), pick(FLOWER_COLORS, tx, ty, v, 33));
    }
  }

  function drawWater(ctx, city, sx, sy, s, tx, ty, v, now) {
    rect(ctx, sx, sy, s + 0.5, s + 0.5, pick(WATER, tx, ty, v, 2));
    /* 深水斑塊 */
    if (rf(tx, ty, v, 3) < 0.5) {
      ellipse(ctx, sx + s * (0.3 + rf(tx, ty, v, 4) * 0.4), sy + s * (0.3 + rf(tx, ty, v, 5) * 0.4),
        s * 0.34, s * 0.2, 'rgba(18,80,130,0.35)');
    }
    /* 岸線：鄰接陸地的一側畫沙色邊 */
    var sand = '#d9c98f', ew = Math.max(1.5, s * 0.1); var nN = kindAt(city, tx, ty - 1), nS = kindAt(city, tx, ty + 1);
    var nW = kindAt(city, tx - 1, ty), nE = kindAt(city, tx + 1, ty);
    if (nN && nN !== 'water') rect(ctx, sx, sy, s, ew, sand);
    if (nS && nS !== 'water') rect(ctx, sx, sy + s - ew, s, ew, sand);
    if (nW && nW !== 'water') rect(ctx, sx, sy, ew, s, sand);
    if (nE && nE !== 'water') rect(ctx, sx + s - ew, sy, ew, s, sand);
    if (s < 12) return;
    /* 波紋：兩道隨時間緩移的弧線 */
    ctx.strokeStyle = 'rgba(220,242,255,0.5)'; ctx.lineWidth = Math.max(1, s * 0.035);
    for (var i = 0; i < 2; i++) {
      var ph = mod1(now / 3200 + rf(tx, ty, v, 6 + i)); var wy = sy + s * (0.25 + i * 0.42) + Math.sin(ph * 6.28) * s * 0.04;
      var wx = sx + s * (0.14 + rf(tx, ty, v, 8 + i) * 0.3); ctx.beginPath(); ctx.moveTo(wx, wy);
      ctx.quadraticCurveTo(wx + s * 0.14, wy - s * 0.07, wx + s * 0.28, wy);
      ctx.quadraticCurveTo(wx + s * 0.4, wy + s * 0.06, wx + s * 0.5, wy); ctx.stroke();
    }
    if (rf(tx, ty, v, 9) < 0.1 && s >= 20) {
      circle(ctx, sx + s * 0.72, sy + s * 0.3, s * 0.05, 'rgba(255,255,255,0.75)');
    }
  }

  function drawForest(ctx, sx, sy, s, tx, ty, v) {
    rect(ctx, sx, sy, s + 0.5, s + 0.5, pick(FOREST_GROUND, tx, ty, v, 3)); var count = s < 14 ? 3 : 6;
    var spots = [[0.26, 0.3], [0.68, 0.24], [0.48, 0.52], [0.2, 0.72], [0.78, 0.66], [0.55, 0.85]];
    for (var i = 0; i < count; i++) {
      var jx = (rf(tx, ty, v, 40 + i) - 0.5) * 0.14; var jy = (rf(tx, ty, v, 50 + i) - 0.5) * 0.14;
      var r = s * (0.15 + rf(tx, ty, v, 60 + i) * 0.08);
      tree(ctx, sx + (spots[i][0] + jx) * s, sy + (spots[i][1] + jy) * s, r, tx, ty, v, 70 + i);
    }
  }

  function drawPark(ctx, sx, sy, s, tx, ty, v) {
    rect(ctx, sx, sy, s + 0.5, s + 0.5, pick(['#69b356', '#63ab50', '#6fb95c'], tx, ty, v, 4));
    /* 十字小徑與中央圓形廣場 */
    var pw = Math.max(2, s * 0.16); rect(ctx, sx, sy + s / 2 - pw / 2, s, pw, '#e3d3a8');
    rect(ctx, sx + s / 2 - pw / 2, sy, pw, s, '#e3d3a8'); circle(ctx, sx + s / 2, sy + s / 2, s * 0.17, '#d9c491');
    if (v % 3 === 0) {
      circle(ctx, sx + s / 2, sy + s / 2, s * 0.11, '#4aa3c7'); circle(ctx, sx + s / 2, sy + s / 2, s * 0.035, '#eaf6fb');
    } else {
      tree(ctx, sx + s / 2, sy + s / 2, s * 0.13, tx, ty, v, 90);
    }
    tree(ctx, sx + s * 0.2, sy + s * 0.2, s * 0.14, tx, ty, v, 91);
    tree(ctx, sx + s * 0.82, sy + s * 0.22, s * 0.12, tx, ty, v, 92);
    tree(ctx, sx + s * 0.18, sy + s * 0.82, s * 0.12, tx, ty, v, 93);
    tree(ctx, sx + s * 0.84, sy + s * 0.8, s * 0.15, tx, ty, v, 94);
    if (s >= 18) {
      /* 長椅與花壇 */
      rect(ctx, sx + s * 0.3, sy + s * 0.38, s * 0.16, s * 0.05, '#8a5a34');
      rect(ctx, sx + s * 0.56, sy + s * 0.6, s * 0.16, s * 0.05, '#8a5a34');
      for (var i = 0; i < 5; i++) {
        circle(ctx, sx + s * (0.12 + rf(tx, ty, v, 95 + i) * 0.76),
          sy + s * (0.1 + rf(tx, ty, v, 100 + i) * 0.2),
          Math.max(1, s * 0.035), pick(FLOWER_COLORS, tx, ty, v, 105 + i));
      }
    }
  }

  function drawRubble(ctx, sx, sy, s, tx, ty, v) {
    rect(ctx, sx, sy, s + 0.5, s + 0.5, pick(['#8a8378', '#847c70', '#918a7e'], tx, ty, v, 5));
    for (var i = 0; i < 9; i++) {
      var dx = sx + rf(tx, ty, v, 110 + i) * s * 0.88; var dy = sy + rf(tx, ty, v, 120 + i) * s * 0.88;
      var dw = s * (0.08 + rf(tx, ty, v, 130 + i) * 0.16);
      poly(ctx, [dx, dy + dw * 0.6, dx + dw * 0.5, dy, dx + dw, dy + dw * 0.5, dx + dw * 0.7, dy + dw],
        pick(['#6e675c', '#9a9386', '#7a7264', '#5d564c'], tx, ty, v, 140 + i));
    }
    if (s >= 16) {
      /* 倒塌的樑柱與裂縫 */
      ctx.save(); ctx.translate(sx + s * 0.5, sy + s * 0.55); ctx.rotate((rf(tx, ty, v, 150) - 0.5) * 0.9);
      rect(ctx, -s * 0.36, -s * 0.045, s * 0.72, s * 0.09, '#5a5348'); ctx.restore(); ctx.strokeStyle = 'rgba(40,36,30,0.55)';
      ctx.lineWidth = Math.max(1, s * 0.03); ctx.beginPath(); ctx.moveTo(sx + s * 0.15, sy + s * 0.2);
      ctx.lineTo(sx + s * 0.4, sy + s * 0.45); ctx.lineTo(sx + s * 0.32, sy + s * 0.7); ctx.lineTo(sx + s * 0.6, sy + s * 0.88);
      ctx.stroke();
    }
  }

  /* ---------- 道路（依四鄰接續） ---------- */
  function drawRoad(ctx, city, tile, sx, sy, s, tx, ty, v, now, overlay) {
    var nN = kindAt(city, tx, ty - 1) === 'road'; var nS = kindAt(city, tx, ty + 1) === 'road';
    var nW = kindAt(city, tx - 1, ty) === 'road'; var nE = kindAt(city, tx + 1, ty) === 'road';
    var arms = (nN ? 1 : 0) + (nS ? 1 : 0) + (nW ? 1 : 0) + (nE ? 1 : 0);
    /* 人行道底色，柏油依接續方向鋪滿，孤立道路整格鋪滿 */
    rect(ctx, sx, sy, s + 0.5, s + 0.5, '#b9b7ac');
    var sw = Math.max(1, s * 0.09); var asphalt = pick(['#4a4a4f', '#4e4e54', '#46464c'], tx, ty, v, 6);
    var x0 = nW || arms === 0 ? sx : sx + sw; var x1 = nE || arms === 0 ? sx + s : sx + s - sw;
    var y0 = nN || arms === 0 ? sy : sy + sw; var y1 = nS || arms === 0 ? sy + s : sy + s - sw;
    rect(ctx, x0, y0, x1 - x0, y1 - y0, asphalt);
    /* 路緣線 */
    ctx.strokeStyle = 'rgba(240,240,230,0.55)'; ctx.lineWidth = Math.max(1, s * 0.03); ctx.beginPath();
    if (!nN && arms > 0) { ctx.moveTo(x0, sy + sw); ctx.lineTo(x1, sy + sw); }
    if (!nS && arms > 0) { ctx.moveTo(x0, sy + s - sw); ctx.lineTo(x1, sy + s - sw); }
    if (!nW && arms > 0) { ctx.moveTo(sx + sw, y0); ctx.lineTo(sx + sw, y1); }
    if (!nE && arms > 0) { ctx.moveTo(sx + s - sw, y0); ctx.lineTo(sx + s - sw, y1); }
    ctx.stroke();

    var straightH = nW && nE && !nN && !nS; var straightV = nN && nS && !nW && !nE;
    if (s >= 14 && (straightH || straightV || arms === 1)) {
      /* 中央虛線（直線路段） */
      ctx.strokeStyle = '#f2d24b'; ctx.lineWidth = Math.max(1, s * 0.045); ctx.setLineDash([s * 0.22, s * 0.18]);
      ctx.beginPath();
      if (straightV || (arms === 1 && (nN || nS))) {
        ctx.moveTo(sx + s / 2, y0); ctx.lineTo(sx + s / 2, y1);
      } else {
        ctx.moveTo(x0, sy + s / 2); ctx.lineTo(x1, sy + s / 2);
      }
      ctx.stroke(); ctx.setLineDash([]);
    }
    if (s >= 18 && arms >= 3) {
      /* 路口斑馬線 */
      ctx.fillStyle = 'rgba(245,245,240,0.8)'; var zw = s * 0.07, zi;
      if (nN) for (zi = 0; zi < 4; zi++) ctx.fillRect(sx + s * (0.22 + zi * 0.15), sy + s * 0.06, zw, s * 0.14);
      if (nS) for (zi = 0; zi < 4; zi++) ctx.fillRect(sx + s * (0.22 + zi * 0.15), sy + s * 0.8, zw, s * 0.14);
      if (nW) for (zi = 0; zi < 4; zi++) ctx.fillRect(sx + s * 0.06, sy + s * (0.22 + zi * 0.15), s * 0.14, zw);
      if (nE) for (zi = 0; zi < 4; zi++) ctx.fillRect(sx + s * 0.8, sy + s * (0.22 + zi * 0.15), s * 0.14, zw);
    }
    /* 壅塞色暈：一般檢視低調，交通圖層由覆蓋層加強 */
    var traffic = clamp(tile.traffic || 0, 0, 100);
    if (traffic > 55 && overlay !== 'traffic') {
      var a = (traffic - 55) / 45 * 0.32; rect(ctx, x0, y0, x1 - x0, y1 - y0, 'rgba(220,70,40,' + a.toFixed(3) + ')');
    }
    drawCars(ctx, tile, sx, sy, s, tx, ty, v, now, straightH, straightV);
  }

  /* 行駛中的車輛：相位以整列/整行同步，跨格連續移動 */
  function drawCars(ctx, tile, sx, sy, s, tx, ty, v, now, straightH, straightV) {
    var traffic = tile.traffic || 0;
    if (s < 18 || traffic < 8 || (!straightH && !straightV)) return;
    var count = traffic > 68 ? 2 : 1;
    for (var i = 0; i < count; i++) {
      var dir = (hash32(straightH ? 0 : tx, straightH ? ty : 0, v, 300 + i) % 2) ? 1 : -1;
      var lane = dir > 0 ? 0.3 : 0.7; var speed = 0.55 + rf(tx, ty, v, 310 + i) * 0.2; var phase;
      if (straightH) phase = mod1(dir * (now / 1000) * speed + rf(0, ty, v, 320 + i) - tx);
      else phase = mod1(dir * (now / 1000) * speed + rf(tx, 0, v, 320 + i) - ty);
      if (phase < 0.04 || phase > 0.96) continue;
      var color = pick(CAR_COLORS, straightH ? 0 : tx, straightH ? ty : 0, v, 330 + i); var len = s * 0.34, wid = s * 0.17;
      var cx, cy;
      if (straightH) { cx = sx + phase * s; cy = sy + lane * s; }
      else { cx = sx + lane * s; cy = sy + phase * s; }
      ctx.save(); ctx.translate(cx, cy);
      if (straightV) ctx.rotate(Math.PI / 2);
      if (dir < 0) ctx.rotate(Math.PI);
      rrect(ctx, -len / 2, -wid / 2, len, wid, wid * 0.32, color);
      rect(ctx, -len * 0.16, -wid * 0.36, len * 0.34, wid * 0.72, 'rgba(30,45,60,0.85)');
      circle(ctx, len * 0.46, -wid * 0.28, Math.max(1, s * 0.028), '#fff6c9');
      circle(ctx, len * 0.46, wid * 0.28, Math.max(1, s * 0.028), '#fff6c9'); ctx.restore();
    }
  }

  /* ---------- 區域空地 ---------- */
  var ZONE_GROUND = { zoneR: '#9ccb7e', zoneC: '#8fb8dc', zoneI: '#e5bc82' };
  var ZONE_EDGE = { zoneR: '#4e8a38', zoneC: '#33689c', zoneI: '#b06f24' };
  var ZONE_LETTER = { zoneR: 'R', zoneC: 'C', zoneI: 'I' };
  var ZONE_PAVEMENT = { zoneR: '#a9bd96', zoneC: '#a8b4bc', zoneI: '#b3a893' };

  function drawZoneEmpty(ctx, tile, sx, sy, s, tx, ty, v) {
    rect(ctx, sx, sy, s + 0.5, s + 0.5, ZONE_GROUND[tile.kind]);
    /* 地塊分割線 */
    ctx.strokeStyle = 'rgba(255,255,255,0.4)'; ctx.lineWidth = 1; ctx.beginPath();
    ctx.moveTo(sx + s / 2, sy + s * 0.06); ctx.lineTo(sx + s / 2, sy + s * 0.94); ctx.moveTo(sx + s * 0.06, sy + s / 2);
    ctx.lineTo(sx + s * 0.94, sy + s / 2); ctx.stroke();
    /* 虛線邊框 */
    ctx.strokeStyle = ZONE_EDGE[tile.kind]; ctx.lineWidth = Math.max(1, s * 0.045); ctx.setLineDash([s * 0.16, s * 0.11]);
    ctx.strokeRect(sx + s * 0.07, sy + s * 0.07, s * 0.86, s * 0.86); ctx.setLineDash([]);
    if (s >= 15) {
      glyph(ctx, ZONE_LETTER[tile.kind], sx + s / 2, sy + s / 2 + 1, s * 0.42, ZONE_EDGE[tile.kind]);
    }
    if (s >= 22 && rf(tx, ty, v, 7) < 0.4) {
      tree(ctx, sx + s * 0.18, sy + s * 0.2, s * 0.09, tx, ty, v, 160);
    }
  }

  /* ---------- 通用建築量體（屋頂 + 南立面） ---------- */
  function block(ctx, x, y, w, h, facadeH, roofColor, wallColor) {
    rect(ctx, x, y, w, h - facadeH, roofColor); rect(ctx, x, y + h - facadeH, w, facadeH, wallColor);
    /* 屋頂邊緣高光與立面分隔線 */
    rect(ctx, x, y, w, Math.max(1, h * 0.03), 'rgba(255,255,255,0.35)');
    rect(ctx, x, y + h - facadeH, w, Math.max(1, h * 0.025), 'rgba(0,0,0,0.22)'); ctx.strokeStyle = 'rgba(30,30,30,0.28)';
    ctx.lineWidth = 1; ctx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
  }
  function roofDetails(ctx, x, y, w, h, tx, ty, v, s) {
    if (s < 18 || w < s * 0.3) return;
    /* 空調箱與天窗 */
    var n = 1 + (hash32(tx, ty, v, 170) % 3);
    for (var i = 0; i < n; i++) {
      var ax = x + (0.12 + rf(tx, ty, v, 171 + i) * 0.68) * w; var ay = y + (0.14 + rf(tx, ty, v, 175 + i) * 0.55) * h;
      rect(ctx, ax, ay, w * 0.13, h * 0.16, 'rgba(120,128,134,0.9)');
      rect(ctx, ax, ay, w * 0.13, Math.max(1, h * 0.03), 'rgba(255,255,255,0.4)');
    }
    if (rf(tx, ty, v, 179) < 0.5) {
      rect(ctx, x + w * 0.6, y + h * 0.55, w * 0.2, h * 0.22, 'rgba(140,190,220,0.75)');
    }
  }

  /* 住宅 */
  function drawResidential(ctx, tile, sx, sy, s, tx, ty, v) {
    var level = tile.level; rect(ctx, sx, sy, s + 0.5, s + 0.5, ZONE_PAVEMENT.zoneR);
    drawGrassBase(ctx, sx + s * 0.03, sy + s * 0.03, s * 0.94, tx, ty, v, false);
    if (level === 1) {
      /* 一至兩棟透天厝：斜屋頂 + 門窗 + 車道 */
      var houses = rf(tx, ty, v, 180) < 0.45 && s >= 20 ? 2 : 1;
      for (var i = 0; i < houses; i++) {
        var hw = houses === 2 ? s * 0.4 : s * 0.58; var hh = houses === 2 ? s * 0.52 : s * 0.62;
        var hx = sx + (houses === 2 ? 0.07 + i * 0.48 : 0.21) * s; var hy = sy + s * (houses === 2 ? 0.14 + (i % 2) * 0.22 : 0.12);
        shadow(ctx, hx, hy, hw, hh, s, 1); rect(ctx, hx, hy + hh * 0.42, hw, hh * 0.58, pick(WALLS_R, tx, ty, v, 181 + i));
        var roof = pick(ROOFS_R, tx, ty, v, 183 + i);
        poly(ctx, [hx - hw * 0.06, hy + hh * 0.46, hx + hw * 0.5, hy, hx + hw * 1.06, hy + hh * 0.46], roof);
        poly(ctx, [hx + hw * 0.5, hy, hx + hw * 1.06, hy + hh * 0.46, hx + hw * 0.5, hy + hh * 0.46],
          'rgba(0,0,0,0.14)');
        seg(ctx, hx + hw * 0.5, hy, hx + hw * 0.5, hy + hh * 0.46, 'rgba(0,0,0,0.25)', Math.max(1, s * 0.03));
        /* 門與窗 */
        rect(ctx, hx + hw * 0.42, hy + hh * 0.68, hw * 0.17, hh * 0.32, '#6b4a2f');
        windows(ctx, hx + hw * 0.06, hy + hh * 0.55, hw * 0.3, hh * 0.3, 1, 1, tile.powered, tx, ty, v + i);
        windows(ctx, hx + hw * 0.66, hy + hh * 0.55, hw * 0.28, hh * 0.3, 1, 1, tile.powered, tx, ty, v + 9 + i);
        if (rf(tx, ty, v, 186 + i) < 0.5) {
          rect(ctx, hx + hw * 0.72, hy + hh * 0.08, hw * 0.11, hh * 0.2, '#8a5a44');
        }
      }
      rect(ctx, sx + s * 0.42, sy + s * 0.78, s * 0.18, s * 0.2, '#c9c4b4');
      tree(ctx, sx + s * 0.14, sy + s * 0.84, s * 0.11, tx, ty, v, 188);
      if (s >= 20) tree(ctx, sx + s * 0.88, sy + s * 0.16, s * 0.1, tx, ty, v, 189);
    } else if (level === 2) {
      /* 中層公寓：兩棟量體、陽台線、平屋頂水塔 */
      var bx = sx + s * 0.1, by = sy + s * 0.08, bw = s * 0.8, bh = s * 0.84; shadow(ctx, bx, by, bw, bh, s, 2);
      block(ctx, bx, by, bw, bh, bh * 0.52,
        pick(['#9a8a76', '#8d7d68', '#a3937e'], tx, ty, v, 190),
        pick(WALLS_R2, tx, ty, v, 191));
      windows(ctx, bx + bw * 0.07, by + bh * 0.54, bw * 0.86, bh * 0.4, 4, 3, tile.powered, tx, ty, v);
      ctx.strokeStyle = 'rgba(90,70,50,0.5)'; ctx.lineWidth = Math.max(1, s * 0.03); ctx.beginPath();
      for (var r2 = 1; r2 < 3; r2++) {
        ctx.moveTo(bx + bw * 0.05, by + bh * (0.54 + r2 * 0.135)); ctx.lineTo(bx + bw * 0.95, by + bh * (0.54 + r2 * 0.135));
      }
      ctx.stroke(); roofDetails(ctx, bx, by, bw, bh * 0.44, tx, ty, v, s);
      circle(ctx, bx + bw * 0.82, by + bh * 0.16, s * 0.07, '#7d8a94');
      rect(ctx, bx + bw * 0.44, by + bh * 0.9, bw * 0.13, bh * 0.1, '#5d4a36');
    } else {
      /* 高層住宅塔樓 + 附屬裙樓 */
      var txp = sx + s * 0.16, typ = sy + s * 0.05, tw = s * 0.62, th = s * 0.9; shadow(ctx, txp, typ, tw, th, s, 3);
      block(ctx, txp, typ, tw, th, th * 0.66,
        pick(['#7e8a94', '#71808c', '#8a949c'], tx, ty, v, 192),
        pick(['#cfd6da', '#c2ccd2', '#d8dee2'], tx, ty, v, 193));
      windows(ctx, txp + tw * 0.08, typ + th * 0.38, tw * 0.84, th * 0.56, 4, 6, tile.powered, tx, ty, v);
      rect(ctx, txp + tw * 0.42, typ, tw * 0.16, th * 0.34, 'rgba(255,255,255,0.22)');
      roofDetails(ctx, txp, typ, tw, th * 0.3, tx, ty, v, s); var ax2 = sx + s * 0.76, ay2 = sy + s * 0.52;
      shadow(ctx, ax2, ay2, s * 0.2, s * 0.42, s, 2); block(ctx, ax2, ay2, s * 0.2, s * 0.42, s * 0.24, '#8d99a2', '#c8d0d6');
      windows(ctx, ax2 + s * 0.03, ay2 + s * 0.2, s * 0.14, s * 0.18, 1, 2, tile.powered, tx, ty, v + 3);
      tree(ctx, sx + s * 0.1, sy + s * 0.9, s * 0.09, tx, ty, v, 194);
    }
  }

  /* 商業 */
  function drawCommercial(ctx, tile, sx, sy, s, tx, ty, v) {
    var level = tile.level; rect(ctx, sx, sy, s + 0.5, s + 0.5, ZONE_PAVEMENT.zoneC);
    rect(ctx, sx + s * 0.04, sy + s * 0.86, s * 0.92, s * 0.1, '#c9c4b4'); var sign = pick(SIGNS_C, tx, ty, v, 200);
    if (level === 1) {
      /* 店面：招牌帶、條紋遮雨棚、玻璃櫥窗 */
      var bx = sx + s * 0.1, by = sy + s * 0.14, bw = s * 0.8, bh = s * 0.72; shadow(ctx, bx, by, bw, bh, s, 1);
      block(ctx, bx, by, bw, bh, bh * 0.62, '#a89a86', pick(WALLS_R, tx, ty, v, 201));
      rect(ctx, bx, by + bh * 0.38, bw, bh * 0.17, sign);
      if (s >= 20) glyph(ctx, pick(['店', '食', '茶', '書', '藥', '麵'], tx, ty, v, 202),
        bx + bw / 2, by + bh * 0.465, s * 0.17, '#ffffff');
      for (var i = 0; i < 6; i++) {
        poly(ctx, [bx + bw * i / 6, by + bh * 0.55, bx + bw * (i + 1) / 6, by + bh * 0.55,
          bx + bw * (i + 1) / 6 - bw * 0.02, by + bh * 0.68, bx + bw * i / 6 - bw * 0.02, by + bh * 0.68],
          i % 2 ? '#f4f1e8' : sign);
      }
      rect(ctx, bx + bw * 0.06, by + bh * 0.7, bw * 0.58, bh * 0.26,
        tile.powered ? '#ffe3a1' : '#3c4c58');
      rect(ctx, bx + bw * 0.7, by + bh * 0.7, bw * 0.2, bh * 0.3, '#4c5a64'); roofDetails(ctx, bx, by, bw, bh * 0.34, tx, ty, v, s);
    } else if (level === 2) {
      /* 中層辦公/商場：玻璃帷幕 + 直式招牌 */
      var cx2 = sx + s * 0.09, cy2 = sy + s * 0.07, cw2 = s * 0.82, ch2 = s * 0.86; shadow(ctx, cx2, cy2, cw2, ch2, s, 2);
      block(ctx, cx2, cy2, cw2, ch2, ch2 * 0.58, '#7e8c96', pick(WALLS_C, tx, ty, v, 203));
      windows(ctx, cx2 + cw2 * 0.07, cy2 + ch2 * 0.47, cw2 * 0.72, ch2 * 0.44, 4, 3, tile.powered, tx, ty, v);
      rect(ctx, cx2 + cw2 * 0.83, cy2 + ch2 * 0.42, cw2 * 0.13, ch2 * 0.52, sign);
      if (s >= 22) glyph(ctx, pick(['商', '百', '旅', '銀'], tx, ty, v, 204),
        cx2 + cw2 * 0.895, cy2 + ch2 * 0.56, s * 0.14, '#ffffff');
      roofDetails(ctx, cx2, cy2, cw2, ch2 * 0.38, tx, ty, v, s);
      rect(ctx, cx2 + cw2 * 0.34, cy2 + ch2 * 0.9, cw2 * 0.2, ch2 * 0.1, '#33424f');
    } else {
      /* 玻璃帷幕塔樓：反光斜紋、直櫺、頂冠招牌 */
      var gx = sx + s * 0.18, gy = sy + s * 0.04, gw = s * 0.64, gh = s * 0.92; shadow(ctx, gx, gy, gw, gh, s, 3);
      block(ctx, gx, gy, gw, gh, gh * 0.72, '#5d7d94', '#8fb6cc');
      windows(ctx, gx + gw * 0.07, gy + gh * 0.32, gw * 0.86, gh * 0.6, 4, 7, tile.powered, tx, ty, v);
      ctx.strokeStyle = 'rgba(255,255,255,0.35)'; ctx.lineWidth = Math.max(1, s * 0.035); ctx.beginPath();
      ctx.moveTo(gx + gw * 0.15, gy + gh * 0.94); ctx.lineTo(gx + gw * 0.55, gy + gh * 0.3);
      ctx.moveTo(gx + gw * 0.45, gy + gh * 0.94); ctx.lineTo(gx + gw * 0.82, gy + gh * 0.3); ctx.stroke();
      rect(ctx, gx + gw * 0.18, gy + gh * 0.06, gw * 0.64, gh * 0.13, sign);
      if (s >= 22) glyph(ctx, pick(['K', '商', 'M', '百'], tx, ty, v, 205),
        gx + gw / 2, gy + gh * 0.13, s * 0.15, '#ffffff');
      rect(ctx, gx - s * 0.08, gy + gh * 0.78, s * 0.1, gh * 0.18, '#9fb2be');
    }
  }

  /* 工業 */
  function drawIndustrial(ctx, tile, sx, sy, s, tx, ty, v, now) {
    var level = tile.level; rect(ctx, sx, sy, s + 0.5, s + 0.5, ZONE_PAVEMENT.zoneI);
    /* 廠區地面標線與貨櫃 */
    if (s >= 18) {
      rect(ctx, sx + s * 0.06, sy + s * 0.88, s * 0.3, s * 0.08, pick(SIGNS_C, tx, ty, v, 210));
      rect(ctx, sx + s * 0.4, sy + s * 0.88, s * 0.3, s * 0.08, pick(SIGNS_C, tx, ty, v, 211));
    }
    var bx = sx + s * 0.08, by = sy + s * 0.16, bw = s * 0.84, bh = s * 0.68; shadow(ctx, bx, by, bw, bh, s, level);
    block(ctx, bx, by, bw, bh, bh * (level === 1 ? 0.4 : 0.48),
      pick(ROOFS_I, tx, ty, v, 212), pick(WALLS_I, tx, ty, v, 213));
    /* 鋸齒屋頂採光帶 */
    var teeth = level + 2;
    for (var i = 0; i < teeth; i++) {
      var tw2 = bw / teeth;
      poly(ctx, [bx + i * tw2, by + bh * 0.42, bx + i * tw2 + tw2 * 0.55, by + bh * 0.1,
        bx + (i + 1) * tw2, by + bh * 0.42],
        i % 2 ? 'rgba(255,255,255,0.14)' : 'rgba(0,0,0,0.12)');
      rect(ctx, bx + i * tw2 + tw2 * 0.18, by + bh * 0.3, tw2 * 0.5, bh * 0.07,
        tile.powered ? 'rgba(255,216,115,0.8)' : 'rgba(70,90,105,0.8)');
    }
    /* 捲門與小窗 */
    var doors = level + 1;
    for (var d = 0; d < doors; d++) {
      var dx = bx + bw * (0.08 + d * 0.84 / doors); var dw = bw * 0.62 / doors;
      rect(ctx, dx, by + bh * 0.66, dw, bh * 0.34, '#7c8894'); ctx.strokeStyle = 'rgba(40,48,56,0.5)'; ctx.lineWidth = 1;
      ctx.beginPath();
      for (var ln = 1; ln < 4; ln++) {
        ctx.moveTo(dx, by + bh * (0.66 + ln * 0.085)); ctx.lineTo(dx + dw, by + bh * (0.66 + ln * 0.085));
      }
      ctx.stroke();
    }
    windows(ctx, bx + bw * 0.06, by + bh * 0.5, bw * 0.88, bh * 0.12, 6, 1, tile.powered, tx, ty, v);
    if (level >= 2) {
      /* 煙囪 + 依污染程度的煙霧 */
      var chimneys = level === 3 ? 2 : 1;
      for (var c = 0; c < chimneys; c++) {
        var chx = bx + bw * (0.78 - c * 0.2), chy = by - s * 0.1; rect(ctx, chx, chy, s * 0.09, s * 0.24, '#9a5a48');
        rect(ctx, chx, chy, s * 0.09, s * 0.045, '#c0392b'); rect(ctx, chx, chy + s * 0.09, s * 0.09, s * 0.04, '#e8e2d4');
        var strength = 0.35 + clamp(tile.pollution || 0, 0, 100) / 100 * 0.85;
        smoke(ctx, chx + s * 0.045, chy, s, now, rf(tx, ty, v, 214 + c), 4, strength);
      }
      /* 儲槽 */
      var tankX = sx + s * 0.16, tankY = sy + s * 0.14; circle(ctx, tankX, tankY, s * 0.1, '#c8ccd0');
      circle(ctx, tankX, tankY, s * 0.1, 'rgba(0,0,0,0)'); ctx.strokeStyle = '#8a929a'; ctx.lineWidth = Math.max(1, s * 0.03);
      ctx.beginPath(); ctx.arc(tankX, tankY, s * 0.1, 0, Math.PI * 2); ctx.stroke();
      circle(ctx, tankX, tankY, s * 0.035, '#8a929a');
    }
    if (level === 3 && s >= 18) {
      /* 管線 */
      ctx.strokeStyle = '#6e7a84'; ctx.lineWidth = Math.max(1.5, s * 0.045); ctx.beginPath();
      ctx.moveTo(sx + s * 0.16, sy + s * 0.24); ctx.lineTo(sx + s * 0.16, sy + s * 0.5); ctx.lineTo(sx + s * 0.5, sy + s * 0.5);
      ctx.stroke();
    }
  }

  /* ---------- 特殊建築 ---------- */
  function concreteGround(ctx, sx, sy, s, tx, ty, v) {
    rect(ctx, sx, sy, s + 0.5, s + 0.5, pick(['#b5b0a2', '#aca698', '#bab5a8'], tx, ty, v, 8));
    ctx.strokeStyle = 'rgba(90,86,76,0.35)'; ctx.lineWidth = 1; ctx.beginPath();
    ctx.moveTo(sx + s / 2, sy); ctx.lineTo(sx + s / 2, sy + s); ctx.moveTo(sx, sy + s / 2);
    ctx.lineTo(sx + s, sy + s / 2); ctx.stroke();
  }
  function boltPath(ctx, cx, cy, r) {
    ctx.beginPath(); ctx.moveTo(cx + r * 0.25, cy - r); ctx.lineTo(cx - r * 0.55, cy + r * 0.15);
    ctx.lineTo(cx - r * 0.02, cy + r * 0.15); ctx.lineTo(cx - r * 0.25, cy + r); ctx.lineTo(cx + r * 0.55, cy - r * 0.15);
    ctx.lineTo(cx + r * 0.02, cy - r * 0.15); ctx.closePath();
  }
  function flamePath(ctx, cx, cy, r, flick) {
    ctx.beginPath(); ctx.moveTo(cx, cy - r * (1.15 + flick));
    ctx.bezierCurveTo(cx + r * 0.75, cy - r * 0.3, cx + r * 0.6, cy + r * 0.55, cx, cy + r * 0.85);
    ctx.bezierCurveTo(cx - r * 0.6, cy + r * 0.55, cx - r * 0.75, cy - r * 0.3, cx, cy - r * (1.15 + flick)); ctx.closePath();
  }
  function dropletPath(ctx, cx, cy, r) {
    ctx.beginPath(); ctx.moveTo(cx, cy - r * 1.15);
    ctx.bezierCurveTo(cx + r * 0.8, cy - r * 0.1, cx + r * 0.72, cy + r * 0.45, cx, cy + r * 0.85);
    ctx.bezierCurveTo(cx - r * 0.72, cy + r * 0.45, cx - r * 0.8, cy - r * 0.1, cx, cy - r * 1.15); ctx.closePath();
  }

  function drawCoalPlant(ctx, tile, sx, sy, s, tx, ty, v, now) {
    concreteGround(ctx, sx, sy, s, tx, ty, v);
    /* 主廠房 */
    var bx = sx + s * 0.06, by = sy + s * 0.42, bw = s * 0.56, bh = s * 0.5; shadow(ctx, bx, by, bw, bh, s, 3);
    block(ctx, bx, by, bw, bh, bh * 0.55, '#6e6a62', '#a39a8c');
    windows(ctx, bx + bw * 0.08, by + bh * 0.52, bw * 0.84, bh * 0.34, 4, 2, true, tx, ty, v); ctx.fillStyle = '#f2c531';
    boltPath(ctx, bx + bw * 0.5, by + bh * 0.22, s * 0.11); ctx.fill();
    /* 冷卻塔：雙曲線輪廓 + 橢圓塔口 + 蒸氣 */
    var cx = sx + s * 0.78, topY = sy + s * 0.18, botY = sy + s * 0.86;
    shadow(ctx, cx - s * 0.17, topY, s * 0.34, botY - topY, s, 3); ctx.fillStyle = '#c9c2b2'; ctx.beginPath();
    ctx.moveTo(cx - s * 0.13, topY);
    ctx.bezierCurveTo(cx - s * 0.1, sy + s * 0.5, cx - s * 0.19, sy + s * 0.66, cx - s * 0.18, botY);
    ctx.lineTo(cx + s * 0.18, botY);
    ctx.bezierCurveTo(cx + s * 0.19, sy + s * 0.66, cx + s * 0.1, sy + s * 0.5, cx + s * 0.13, topY); ctx.closePath(); ctx.fill();
    ctx.strokeStyle = 'rgba(90,84,72,0.5)'; ctx.lineWidth = 1; ctx.stroke();
    ellipse(ctx, cx, topY, s * 0.13, s * 0.045, '#5d584e'); ellipse(ctx, cx, topY, s * 0.09, s * 0.03, '#3f3b34');
    rect(ctx, cx - s * 0.165, sy + s * 0.62, s * 0.33, s * 0.035, 'rgba(160,60,45,0.75)');
    smoke(ctx, cx, topY - s * 0.03, s, now, rf(tx, ty, v, 220), 4, 0.8);
    /* 高煙囪 */
    var chx = sx + s * 0.16; rect(ctx, chx, sy + s * 0.06, s * 0.1, s * 0.42, '#9a5a48');
    rect(ctx, chx, sy + s * 0.06, s * 0.1, s * 0.06, '#c0392b'); rect(ctx, chx, sy + s * 0.18, s * 0.1, s * 0.05, '#e8e2d4');
    rect(ctx, chx, sy + s * 0.3, s * 0.1, s * 0.05, '#c0392b'); var strength = 0.5 + clamp(tile.pollution || 0, 0, 100) / 100 * 0.8;
    smoke(ctx, chx + s * 0.05, sy + s * 0.05, s, now, rf(tx, ty, v, 221), 5, strength);
    /* 煤堆 */
    poly(ctx, [sx + s * 0.34, sy + s * 0.4, sx + s * 0.46, sy + s * 0.26, sx + s * 0.58, sy + s * 0.4], '#33302c');
    poly(ctx, [sx + s * 0.46, sy + s * 0.26, sx + s * 0.58, sy + s * 0.4, sx + s * 0.46, sy + s * 0.4], '#45413b');
  }

  function drawWindTurbine(ctx, sx, sy, s, tx, ty, v, now) {
    drawGrassBase(ctx, sx, sy, s, tx, ty, v, false);
    /* 維修小徑 */
    poly(ctx, [sx + s * 0.44, sy + s, sx + s * 0.56, sy + s, sx + s * 0.52, sy + s * 0.55, sx + s * 0.48, sy + s * 0.55], '#d8c9a0');
    var hubX = sx + s * 0.5, hubY = sy + s * 0.42;
    ellipse(ctx, hubX + s * 0.08, sy + s * 0.9, s * 0.2, s * 0.06, 'rgba(20,40,20,0.25)');
    /* 塔柱 */
    poly(ctx, [hubX - s * 0.045, sy + s * 0.9, hubX + s * 0.045, sy + s * 0.9,
      hubX + s * 0.02, hubY, hubX - s * 0.02, hubY], '#eef1f3');
    rect(ctx, hubX - s * 0.09, sy + s * 0.86, s * 0.18, s * 0.07, '#c8ccd0');
    /* 三片葉片，隨時間旋轉（相位依格子錯開） */
    var angle = now / 650 + rf(tx, ty, v, 230) * Math.PI * 2; var bladeLen = s * 0.38;
    for (var i = 0; i < 3; i++) {
      var a = angle + i * Math.PI * 2 / 3; var tipX = hubX + Math.cos(a) * bladeLen;
      var tipY = hubY + Math.sin(a) * bladeLen; var px = Math.cos(a + Math.PI / 2), py = Math.sin(a + Math.PI / 2);
      poly(ctx, [hubX + px * s * 0.035, hubY + py * s * 0.035,
        tipX, tipY,
        hubX - px * s * 0.012, hubY - py * s * 0.012], '#f7f9fa');
      ctx.strokeStyle = 'rgba(120,135,145,0.6)'; ctx.lineWidth = 1; ctx.beginPath();
      ctx.moveTo(hubX, hubY); ctx.lineTo(tipX, tipY); ctx.stroke();
    }
    circle(ctx, hubX, hubY, s * 0.05, '#d5dade'); circle(ctx, hubX, hubY, s * 0.022, '#8a959e');
    if (s >= 20) tree(ctx, sx + s * 0.14, sy + s * 0.82, s * 0.1, tx, ty, v, 231);
  }

  function drawSolarPlant(ctx, sx, sy, s, tx, ty, v) {
    rect(ctx, sx, sy, s + 0.5, s + 0.5, pick(['#a8a58e', '#b0ac96', '#a19e88'], tx, ty, v, 9));
    /* 3x2 傾斜光電板陣列 */
    for (var r = 0; r < 2; r++) {
      for (var c = 0; c < 3; c++) {
        var px = sx + s * (0.07 + c * 0.31); var py = sy + s * (0.1 + r * 0.42); var pw = s * 0.27, ph = s * 0.32, skew = s * 0.05;
        poly(ctx, [px + skew, py, px + pw + skew, py, px + pw, py + ph, px, py + ph], '#1f4e79');
        poly(ctx, [px + skew, py, px + pw + skew, py, px + pw, py + ph, px, py + ph], 'rgba(90,160,220,0.25)');
        ctx.strokeStyle = 'rgba(190,225,250,0.55)'; ctx.lineWidth = 1; ctx.beginPath();
        for (var gi = 1; gi < 3; gi++) {
          ctx.moveTo(px + skew + pw * gi / 3, py); ctx.lineTo(px + pw * gi / 3, py + ph);
        }
        ctx.moveTo(px + skew * 0.5, py + ph / 2); ctx.lineTo(px + pw + skew * 0.5, py + ph / 2); ctx.stroke();
        /* 反光斜紋 */
        ctx.strokeStyle = 'rgba(255,255,255,0.4)'; ctx.beginPath(); ctx.moveTo(px + pw * 0.25, py + ph);
        ctx.lineTo(px + pw * 0.65 + skew, py); ctx.stroke(); rect(ctx, px + pw * 0.42, py + ph, pw * 0.16, s * 0.04, '#6e7a84');
      }
    }
    rect(ctx, sx + s * 0.4, sy + s * 0.9, s * 0.2, s * 0.08, '#8a929a');
  }

  function drawWaterPump(ctx, tile, sx, sy, s, tx, ty, v) {
    concreteGround(ctx, sx, sy, s, tx, ty, v);
    /* 圓形蓄水槽 */
    var cx = sx + s * 0.42, cy = sy + s * 0.44, r = s * 0.3; shadow(ctx, cx - r, cy - r * 0.8, r * 2, r * 1.9, s, 2);
    circle(ctx, cx, cy, r, '#7fb6cc'); circle(ctx, cx, cy, r * 0.86, '#5aa7c7'); circle(ctx, cx, cy, r * 0.6, '#4a97ba');
    ctx.fillStyle = '#eaf6fb'; dropletPath(ctx, cx, cy, r * 0.34); ctx.fill();
    ctx.strokeStyle = '#3d7f9e'; ctx.lineWidth = Math.max(1, s * 0.03); ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2); ctx.stroke();
    /* 泵房與管線 */
    var bx = sx + s * 0.68, by = sy + s * 0.58, bw = s * 0.28, bh = s * 0.34; shadow(ctx, bx, by, bw, bh, s, 1);
    block(ctx, bx, by, bw, bh, bh * 0.55, '#5d7d8c', '#d4e2e8');
    windows(ctx, bx + bw * 0.15, by + bh * 0.52, bw * 0.7, bh * 0.3, 2, 1, tile.powered, tx, ty, v); ctx.strokeStyle = '#4a7d96';
    ctx.lineWidth = Math.max(2, s * 0.07); ctx.beginPath(); ctx.moveTo(cx + r * 0.7, cy + r * 0.5);
    ctx.lineTo(bx + bw * 0.3, by + bh * 0.3); ctx.moveTo(bx + bw * 0.5, by + bh); ctx.lineTo(bx + bw * 0.5, sy + s);
    ctx.stroke();
    if (s >= 20) {
      circle(ctx, sx + s * 0.16, sy + s * 0.84, s * 0.07, '#9fc9dc');
      circle(ctx, sx + s * 0.16, sy + s * 0.84, s * 0.04, '#5aa7c7');
    }
  }

  function drawServiceBuilding(ctx, tile, sx, sy, s, tx, ty, v, now) {
    var kind = tile.kind;
    var conf = {
      police: { roof: '#33509e', wall: '#c9d6ee', accent: '#3b5bdb' },
      fire: { roof: '#9e3327', wall: '#f0d9d2', accent: '#d64541' },
      hospital: { roof: '#d8dee2', wall: '#f7f9fa', accent: '#d64541' },
      school: { roof: '#b5713a', wall: '#f2e3c6', accent: '#e8a33d' }
    }[kind];
    rect(ctx, sx, sy, s + 0.5, s + 0.5, kind === 'school' ? '#a9bd96' : '#b3b8ba');
    rect(ctx, sx + s * 0.04, sy + s * 0.88, s * 0.92, s * 0.09, '#c9c4b4');
    var bx = sx + s * 0.09, by = sy + s * 0.12, bw = s * 0.82, bh = s * 0.76; shadow(ctx, bx, by, bw, bh, s, 2);
    block(ctx, bx, by, bw, bh, bh * 0.56, conf.roof, conf.wall);
    windows(ctx, bx + bw * 0.08, by + bh * 0.52, bw * 0.84, bh * 0.3, 4, 2, tile.powered, tx, ty, v);
    rect(ctx, bx + bw * 0.43, by + bh * 0.84, bw * 0.14, bh * 0.16, '#4c4238'); var cx = bx + bw / 2, cy = by + bh * 0.22;
    if (kind === 'police') {
      /* 警徽盾牌 + 星 */
      ctx.fillStyle = '#f2c531'; ctx.beginPath(); ctx.moveTo(cx, cy - s * 0.15);
      ctx.lineTo(cx + s * 0.13, cy - s * 0.09); ctx.lineTo(cx + s * 0.13, cy + s * 0.04);
      ctx.bezierCurveTo(cx + s * 0.13, cy + s * 0.13, cx + s * 0.06, cy + s * 0.17, cx, cy + s * 0.2);
      ctx.bezierCurveTo(cx - s * 0.06, cy + s * 0.17, cx - s * 0.13, cy + s * 0.13, cx - s * 0.13, cy + s * 0.04);
      ctx.lineTo(cx - s * 0.13, cy - s * 0.09); ctx.closePath(); ctx.fill();
      ctx.fillStyle = '#33509e'; ctx.beginPath();
      for (var i = 0; i < 10; i++) {
        var ang = -Math.PI / 2 + i * Math.PI / 5; var rad = i % 2 ? s * 0.035 : s * 0.08;
        var px = cx + Math.cos(ang) * rad, py = cy + Math.sin(ang) * rad;
        if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
      }
      ctx.closePath(); ctx.fill();
      if (s >= 20) glyph(ctx, '警', bx + bw * 0.16, cy, s * 0.16, '#ffffff');
    } else if (kind === 'fire') {
      /* 火焰標誌 + 車庫門 */
      ctx.fillStyle = '#f39c12'; flamePath(ctx, cx, cy, s * 0.15, 0.05); ctx.fill();
      ctx.fillStyle = '#e74c3c'; flamePath(ctx, cx, cy + s * 0.03, s * 0.09, 0); ctx.fill();
      for (var d = 0; d < 2; d++) {
        var dx = bx + bw * (0.1 + d * 0.44); rect(ctx, dx, by + bh * 0.62, bw * 0.36, bh * 0.38, '#e8e2d4');
        ctx.strokeStyle = 'rgba(120,60,50,0.55)'; ctx.lineWidth = 1; ctx.beginPath();
        for (var ln = 1; ln < 4; ln++) {
          ctx.moveTo(dx, by + bh * (0.62 + ln * 0.095)); ctx.lineTo(dx + bw * 0.36, by + bh * (0.62 + ln * 0.095));
        }
        ctx.stroke();
      }
      if (s >= 20) glyph(ctx, '消', bx + bw * 0.16, cy, s * 0.16, '#ffffff');
      /* 瞭望塔 */
      rect(ctx, bx + bw * 0.86, by - s * 0.04, s * 0.09, bh * 0.5, '#c0392b');
      tri(ctx, bx + bw * 0.845, by - s * 0.04, bx + bw * 0.905, by - s * 0.13, bx + bw * 0.965, by - s * 0.04, '#7c241a');
    } else if (kind === 'hospital') {
      /* 紅十字 + 停機坪 */
      rect(ctx, cx - s * 0.055, cy - s * 0.16, s * 0.11, s * 0.32, '#d64541');
      rect(ctx, cx - s * 0.16, cy - s * 0.055, s * 0.32, s * 0.11, '#d64541');
      circle(ctx, bx + bw * 0.84, by + bh * 0.18, s * 0.1, '#5d6a72');
      if (s >= 18) glyph(ctx, 'H', bx + bw * 0.84, by + bh * 0.185, s * 0.13, '#ffffff');
      /* 救護車 */
      if (s >= 22) {
        var ax = sx + s * 0.12, ay = sy + s * 0.9; rrect(ctx, ax, ay, s * 0.3, s * 0.1, s * 0.03, '#ffffff');
        rect(ctx, ax + s * 0.12, ay + s * 0.02, s * 0.06, s * 0.06, '#d64541');
        rect(ctx, ax + s * 0.135, ay + s * 0.008, s * 0.03, s * 0.084, '#d64541');
      }
    } else {
      /* 學校：旗桿國旗、時鐘、操場 */
      var poleX = bx + bw * 0.16; seg(ctx, poleX, by + bh * 0.42, poleX, by - s * 0.08, '#6e7a84', Math.max(1.5, s * 0.035));
      var wave = Math.sin(now / 420 + tx) * s * 0.02;
      poly(ctx, [poleX, by - s * 0.08, poleX + s * 0.24, by - s * 0.05 + wave,
        poleX + s * 0.24, by + s * 0.06 + wave, poleX, by + s * 0.04], '#d64541');
      circle(ctx, poleX + s * 0.07, by - s * 0.005 + wave * 0.4, s * 0.035, '#2e5fa3');
      circle(ctx, cx + bw * 0.18, cy, s * 0.1, '#ffffff'); ctx.strokeStyle = '#6b4a2f'; ctx.lineWidth = Math.max(1, s * 0.03);
      ctx.beginPath(); ctx.arc(cx + bw * 0.18, cy, s * 0.1, 0, Math.PI * 2); ctx.stroke();
      seg(ctx, cx + bw * 0.18, cy, cx + bw * 0.18, cy - s * 0.07, '#333333', Math.max(1, s * 0.025));
      seg(ctx, cx + bw * 0.18, cy, cx + bw * 0.18 + s * 0.055, cy + s * 0.03, '#333333', Math.max(1, s * 0.025));
      if (s >= 20) glyph(ctx, '學', bx + bw * 0.84, cy, s * 0.16, '#ffffff');
      tree(ctx, sx + s * 0.08, sy + s * 0.94, s * 0.08, tx, ty, v, 240);
    }
    roofDetails(ctx, bx + bw * 0.55, by, bw * 0.4, bh * 0.3, tx, ty, v, s);
  }

  /* ---------- 狀態徽章與災害特效 ---------- */
  function drawBadges(ctx, tile, sx, sy, s) {
    if (s < 14) return;
    var r = clamp(s * 0.17, 5, 11);
    if (needsPower(tile) && !tile.powered) {
      var cx = sx + r + 2, cy = sy + r + 2; circle(ctx, cx, cy, r, 'rgba(35,30,20,0.88)'); ctx.strokeStyle = '#f2c531';
      ctx.lineWidth = 1.2; ctx.beginPath(); ctx.arc(cx, cy, r - 0.6, 0, Math.PI * 2);
      ctx.stroke(); ctx.fillStyle = '#ffd23e'; boltPath(ctx, cx, cy, r * 0.62);
      ctx.fill();
    }
    if (needsWater(tile) && !tile.watered) {
      var dx = sx + s - r - 2, dy = sy + r + 2; circle(ctx, dx, dy, r, 'rgba(18,42,60,0.88)'); ctx.strokeStyle = '#6ec3e8';
      ctx.lineWidth = 1.2; ctx.beginPath(); ctx.arc(dx, dy, r - 0.6, 0, Math.PI * 2);
      ctx.stroke(); ctx.fillStyle = '#6ec3e8'; dropletPath(ctx, dx, dy + r * 0.08, r * 0.55);
      ctx.fill();
    }
  }

  function drawFireEffect(ctx, tile, sx, sy, s, tx, ty, v, now) {
    /* 焦黑底 + 橘色光暈 */
    rect(ctx, sx, sy, s, s, 'rgba(45,25,15,0.45)'); circle(ctx, sx + s / 2, sy + s / 2, s * 0.52, 'rgba(255,110,30,0.22)');
    circle(ctx, sx + s / 2, sy + s / 2, s * 0.36, 'rgba(255,150,40,0.25)');
    var spots = [[0.3, 0.62], [0.55, 0.5], [0.74, 0.68], [0.44, 0.78]];
    for (var i = 0; i < spots.length; i++) {
      var flick = Math.sin(now / 110 + hash32(tx, ty, v, 250 + i) % 17) * 0.16;
      var fx = sx + spots[i][0] * s, fy = sy + spots[i][1] * s; var fr = s * (0.16 + rf(tx, ty, v, 255 + i) * 0.08);
      ctx.fillStyle = '#e85d1f'; flamePath(ctx, fx, fy, fr, flick); ctx.fill();
      ctx.fillStyle = '#f7b731'; flamePath(ctx, fx, fy + fr * 0.22, fr * 0.62, flick * 0.7); ctx.fill();
      ctx.fillStyle = '#fff3b0'; flamePath(ctx, fx, fy + fr * 0.4, fr * 0.34, 0); ctx.fill();
    }
    smoke(ctx, sx + s * 0.52, sy + s * 0.34, s, now, rf(tx, ty, v, 260), 4, 1);
    if (s >= 20 && tile.burning > 0) {
      glyph(ctx, '!', sx + s * 0.86, sy + s * 0.16, s * 0.3, '#ffdf6b');
    }
  }

  function drawFloodEffect(ctx, sx, sy, s, tx, ty, v, now) {
    rect(ctx, sx, sy, s, s, 'rgba(40,120,200,0.42)');
    if (s < 13) return;
    ctx.strokeStyle = 'rgba(220,242,255,0.65)'; ctx.lineWidth = Math.max(1, s * 0.04);
    for (var i = 0; i < 2; i++) {
      var wy = sy + s * (0.32 + i * 0.36) + Math.sin(now / 600 + tx * 1.3 + i * 2) * s * 0.03; ctx.beginPath();
      ctx.moveTo(sx + s * 0.08, wy); ctx.quadraticCurveTo(sx + s * 0.3, wy - s * 0.08, sx + s * 0.52, wy);
      ctx.quadraticCurveTo(sx + s * 0.74, wy + s * 0.07, sx + s * 0.92, wy); ctx.stroke();
    }
  }

  /* ---------- 覆蓋圖層著色 ---------- */
  function overlayTint(ctx, tile, sx, sy, s, overlay) {
    if (overlay === 'none' || overlay === 'coverage') {
      if (overlay === 'coverage') rect(ctx, sx, sy, s + 0.5, s + 0.5, 'rgba(8,12,24,0.38)');
      return;
    }
    if (overlay === 'power') {
      if (PLANTS[tile.kind]) {
        rect(ctx, sx, sy, s, s, 'rgba(242,197,49,0.4)'); ctx.strokeStyle = '#f2c531'; ctx.lineWidth = Math.max(1.5, s * 0.06);
        ctx.strokeRect(sx + 1, sy + 1, s - 2, s - 2);
      } else if (needsPower(tile)) {
        rect(ctx, sx, sy, s, s, tile.powered ? 'rgba(46,204,113,0.42)' : 'rgba(231,76,60,0.55)');
      } else if (isZone(tile.kind)) {
        rect(ctx, sx, sy, s, s, tile.powered ? 'rgba(46,204,113,0.16)' : 'rgba(231,76,60,0.16)');
      } else {
        rect(ctx, sx, sy, s, s, 'rgba(10,14,24,0.3)');
      }
    } else if (overlay === 'water') {
      if (tile.kind === 'waterPump') {
        rect(ctx, sx, sy, s, s, 'rgba(64,196,255,0.45)'); ctx.strokeStyle = '#40c4ff'; ctx.lineWidth = Math.max(1.5, s * 0.06);
        ctx.strokeRect(sx + 1, sy + 1, s - 2, s - 2);
      } else if (needsWater(tile)) {
        rect(ctx, sx, sy, s, s, tile.watered ? 'rgba(52,152,219,0.45)' : 'rgba(231,76,60,0.55)');
      } else if (isZone(tile.kind)) {
        rect(ctx, sx, sy, s, s, tile.watered ? 'rgba(52,152,219,0.16)' : 'rgba(231,76,60,0.16)');
      } else if (tile.kind !== 'water') {
        rect(ctx, sx, sy, s, s, 'rgba(10,14,24,0.3)');
      }
    } else if (overlay === 'pollution') {
      var p = clamp(Math.round(tile.pollution || 0), 0, 100); ctx.globalAlpha = 0.22 + p / 100 * 0.55;
      rect(ctx, sx, sy, s + 0.5, s + 0.5, RAMP_POLLUTION[p]); ctx.globalAlpha = 1;
    } else if (overlay === 'landvalue') {
      var lv = clamp(Math.round(tile.landValue || 0), 0, 100); ctx.globalAlpha = 0.3 + lv / 100 * 0.45;
      rect(ctx, sx, sy, s + 0.5, s + 0.5, RAMP_LANDVALUE[lv]); ctx.globalAlpha = 1;
    } else if (overlay === 'traffic') {
      if (tile.kind === 'road') {
        var t = clamp(Math.round(tile.traffic || 0), 0, 100); ctx.globalAlpha = 0.72;
        rect(ctx, sx, sy, s + 0.5, s + 0.5, RAMP_TRAFFIC[t]); ctx.globalAlpha = 1;
      } else {
        rect(ctx, sx, sy, s + 0.5, s + 0.5, 'rgba(8,10,20,0.58)');
      }
    }
  }

  /* ---------- 單格分派 ---------- */
  function drawTile(ctx, city, tile, tx, ty, sx, sy, s, now, overlay) {
    var v = tile.variant | 0;
    switch (tile.kind) {
      case 'water': drawWater(ctx, city, sx, sy, s, tx, ty, v, now); break;
      case 'forest': drawForest(ctx, sx, sy, s, tx, ty, v); break;
      case 'road': drawRoad(ctx, city, tile, sx, sy, s, tx, ty, v, now, overlay); break;
      case 'park': drawPark(ctx, sx, sy, s, tx, ty, v); break;
      case 'rubble': drawRubble(ctx, sx, sy, s, tx, ty, v); break;
      case 'zoneR':
        if (tile.level > 0) drawResidential(ctx, tile, sx, sy, s, tx, ty, v);
        else drawZoneEmpty(ctx, tile, sx, sy, s, tx, ty, v);
        break;
      case 'zoneC':
        if (tile.level > 0) drawCommercial(ctx, tile, sx, sy, s, tx, ty, v);
        else drawZoneEmpty(ctx, tile, sx, sy, s, tx, ty, v);
        break;
      case 'zoneI':
        if (tile.level > 0) drawIndustrial(ctx, tile, sx, sy, s, tx, ty, v, now);
        else drawZoneEmpty(ctx, tile, sx, sy, s, tx, ty, v);
        break;
      case 'powerCoal': drawCoalPlant(ctx, tile, sx, sy, s, tx, ty, v, now); break;
      case 'powerWind': drawWindTurbine(ctx, sx, sy, s, tx, ty, v, now); break;
      case 'powerSolar': drawSolarPlant(ctx, sx, sy, s, tx, ty, v); break;
      case 'waterPump': drawWaterPump(ctx, tile, sx, sy, s, tx, ty, v); break;
      case 'police': case 'fire': case 'hospital': case 'school':
        drawServiceBuilding(ctx, tile, sx, sy, s, tx, ty, v, now); break;
      case 'grass': default:
        drawGrassBase(ctx, sx, sy, s, tx, ty, v, false); break;
    }
  }

  function minimapColor(tile) {
    if (!tile) return '#000000';
    if (tile.burning > 0) return '#ff5722';
    if (tile.flooded) return '#42a5f5';
    if (isZone(tile.kind)) {
      return ZONE_LEVEL_COLORS[tile.kind][clamp(tile.level | 0, 0, 3)];
    }
    return TILE_COLORS[tile.kind] || '#7fae56';
  }

  /* ---------- 渲染器 ---------- */
  var OVERLAYS = [
    { id: 'none', name: '一般' },
    { id: 'power', name: '電力' },
    { id: 'water', name: '供水' },
    { id: 'pollution', name: '污染' },
    { id: 'landvalue', name: '地價' },
    { id: 'traffic', name: '交通' },
    { id: 'coverage', name: '公共服務' }
  ];
  var OVERLAY_IDS = { none: 1, power: 1, water: 1, pollution: 1, landvalue: 1, traffic: 1, coverage: 1 };
  var SERVICE_RADIUS = 10;

  function overlayLegend(id) {
    switch (id) {
      case 'power': return [
        { color: '#2ecc71', label: '已供電' },
        { color: '#e74c3c', label: '未供電' },
        { color: '#f2c531', label: '發電設施' }
      ];
      case 'water': return [
        { color: '#3498db', label: '已供水' },
        { color: '#e74c3c', label: '未供水' },
        { color: '#40c4ff', label: '抽水站' }
      ];
      case 'pollution': return [
        { color: RAMP_POLLUTION[5], label: '污染低' },
        { color: RAMP_POLLUTION[45], label: '污染中' },
        { color: RAMP_POLLUTION[75], label: '污染高' },
        { color: RAMP_POLLUTION[100], label: '污染嚴重' }
      ];
      case 'landvalue': return [
        { color: RAMP_LANDVALUE[5], label: '地價低' },
        { color: RAMP_LANDVALUE[40], label: '地價中' },
        { color: RAMP_LANDVALUE[70], label: '地價高' },
        { color: RAMP_LANDVALUE[100], label: '地價極高' }
      ];
      case 'traffic': return [
        { color: RAMP_TRAFFIC[5], label: '順暢' },
        { color: RAMP_TRAFFIC[45], label: '車多' },
        { color: RAMP_TRAFFIC[75], label: '壅塞' },
        { color: RAMP_TRAFFIC[100], label: '嚴重壅塞' }
      ];
      case 'coverage': return [
        { color: SERVICE_COLORS.police, label: '警察局範圍' },
        { color: SERVICE_COLORS.fire, label: '消防局範圍' },
        { color: SERVICE_COLORS.hospital, label: '醫院範圍' },
        { color: SERVICE_COLORS.school, label: '學校範圍' }
      ];
      default: return [];
    }
  }

  function create(canvas, city, opts) {
    opts = opts || {};
    var ctx = canvas && canvas.getContext ? canvas.getContext('2d') : null; var cssW = 0, cssH = 0, dpr = 1;
    var overlay = OVERLAY_IDS[opts.overlay] ? opts.overlay : 'none'; var hover = null;
    var preview = null; /* {x, y, ok} */
    var destroyed = false;

    var renderer = {
      city: city || null,
      canvas: canvas,
      view: { x: 0, y: 0, scale: opts.tileSize > 0 ? opts.tileSize : 24 }
    };

    renderer.resize = function () {
      if (!canvas) return;
      dpr = (typeof globalThis !== 'undefined' && globalThis.devicePixelRatio) || 1;
      var cw = canvas.clientWidth, ch = canvas.clientHeight;
      if (cw > 0 && ch > 0) {
        cssW = cw; cssH = ch;
      } else if (!cssW || !cssH) {
        cssW = canvas.width || 800; cssH = canvas.height || 600;
      }
      var pw = Math.round(cssW * dpr), ph = Math.round(cssH * dpr);
      if (canvas.width !== pw) canvas.width = pw;
      if (canvas.height !== ph) canvas.height = ph;
    };

    renderer.setCity = function (next) {
      renderer.city = next || null;
    };
    renderer.setOverlay = function (id) {
      overlay = OVERLAY_IDS[id] ? id : 'none';
    };
    renderer.getOverlay = function () { return overlay; };
    renderer.setHover = function (tile) {
      hover = tile ? { x: tile.x | 0, y: tile.y | 0 } : null;
    };
    renderer.setToolPreview = function (tile, ok) {
      preview = tile ? { x: tile.x | 0, y: tile.y | 0, ok: !!ok } : null;
    };

    renderer.screenToTile = function (px, py) {
      var c = renderer.city;
      if (!c) return null;
      var tx = Math.floor((px - renderer.view.x) / renderer.view.scale);
      var ty = Math.floor((py - renderer.view.y) / renderer.view.scale);
      if (tx < 0 || ty < 0 || tx >= c.w || ty >= c.h) return null;
      return { x: tx, y: ty };
    };
    renderer.tileToScreen = function (tx, ty) {
      return {
        x: renderer.view.x + tx * renderer.view.scale,
        y: renderer.view.y + ty * renderer.view.scale
      };
    };
    renderer.panBy = function (dx, dy) {
      renderer.view.x += dx; renderer.view.y += dy;
    };
    renderer.zoomAt = function (px, py, factor) {
      if (!(factor > 0)) return;
      var view = renderer.view; var wx = (px - view.x) / view.scale; var wy = (py - view.y) / view.scale;
      view.scale = clamp(view.scale * factor, 4, 96); view.x = px - wx * view.scale; view.y = py - wy * view.scale;
    };
    renderer.centerOn = function (tx, ty) {
      if (!cssW || !cssH) renderer.resize();
      renderer.view.x = cssW / 2 - (tx + 0.5) * renderer.view.scale; renderer.view.y = cssH / 2 - (ty + 0.5) * renderer.view.scale;
    };
    renderer.fitView = function () {
      var c = renderer.city;
      if (!c || !c.w || !c.h) return;
      if (!cssW || !cssH) renderer.resize();
      renderer.view.scale = clamp(Math.min(cssW / c.w, cssH / c.h), 2, 96);
      renderer.view.x = (cssW - c.w * renderer.view.scale) / 2; renderer.view.y = (cssH - c.h * renderer.view.scale) / 2;
    };

    function drawHighlight(tilePos, fill, stroke) {
      var s = renderer.view.scale; var sx = renderer.view.x + tilePos.x * s; var sy = renderer.view.y + tilePos.y * s;
      rect(ctx, sx, sy, s, s, fill); ctx.strokeStyle = stroke; ctx.lineWidth = 2;
      ctx.strokeRect(sx + 1, sy + 1, s - 2, s - 2);
      /* 四角括號，縮小檢視時仍醒目 */
      var cl = Math.min(s * 0.3, 10); ctx.strokeStyle = stroke; ctx.lineWidth = 2.5;
      ctx.beginPath(); ctx.moveTo(sx, sy + cl); ctx.lineTo(sx, sy); ctx.lineTo(sx + cl, sy);
      ctx.moveTo(sx + s - cl, sy); ctx.lineTo(sx + s, sy); ctx.lineTo(sx + s, sy + cl);
      ctx.moveTo(sx + s, sy + s - cl); ctx.lineTo(sx + s, sy + s); ctx.lineTo(sx + s - cl, sy + s);
      ctx.moveTo(sx + cl, sy + s); ctx.lineTo(sx, sy + s); ctx.lineTo(sx, sy + s - cl); ctx.stroke();
    }

    renderer.draw = function (nowMs) {
      if (destroyed || !ctx || !canvas) return;
      var now = typeof nowMs === 'number' ? nowMs : Date.now();
      if (!cssW || !cssH) renderer.resize();
      var view = renderer.view; var s = view.scale; ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.globalAlpha = 1;
      /* 城市外背景 */
      rect(ctx, 0, 0, cssW, cssH, '#2e4a2a'); var c = renderer.city;
      if (!c || !c.tiles) return;

      var tx0 = clamp(Math.floor(-view.x / s), 0, c.w - 1); var ty0 = clamp(Math.floor(-view.y / s), 0, c.h - 1);
      var tx1 = clamp(Math.floor((cssW - view.x) / s), 0, c.w - 1); var ty1 = clamp(Math.floor((cssH - view.y) / s), 0, c.h - 1);

      /* 地圖投影與外框 */
      ctx.fillStyle = 'rgba(0,0,0,0.35)'; ctx.fillRect(view.x + 6, view.y + 8, c.w * s, c.h * s);

      var tx, ty, tile, sx, sy;
      /* 第一層：地形與建築 */
      for (ty = ty0; ty <= ty1; ty++) {
        sy = view.y + ty * s;
        for (tx = tx0; tx <= tx1; tx++) {
          tile = c.tiles[ty * c.w + tx];
          if (!tile) continue;
          sx = view.x + tx * s; drawTile(ctx, c, tile, tx, ty, sx, sy, s, now, overlay);
        }
      }
      /* 格線（放大時） */
      if (s >= 22) {
        ctx.strokeStyle = 'rgba(30,40,25,0.1)'; ctx.lineWidth = 1; ctx.beginPath();
        for (tx = tx0; tx <= tx1 + 1; tx++) {
          ctx.moveTo(view.x + tx * s + 0.5, view.y + ty0 * s); ctx.lineTo(view.x + tx * s + 0.5, view.y + (ty1 + 1) * s);
        }
        for (ty = ty0; ty <= ty1 + 1; ty++) {
          ctx.moveTo(view.x + tx0 * s, view.y + ty * s + 0.5); ctx.lineTo(view.x + (tx1 + 1) * s, view.y + ty * s + 0.5);
        }
        ctx.stroke();
      }
      /* 第二層：覆蓋圖層著色 */
      if (overlay !== 'none') {
        for (ty = ty0; ty <= ty1; ty++) {
          sy = view.y + ty * s;
          for (tx = tx0; tx <= tx1; tx++) {
            tile = c.tiles[ty * c.w + tx];
            if (!tile) continue;
            overlayTint(ctx, tile, view.x + tx * s, sy, s, overlay);
          }
        }
      }
      /* 公共服務範圍圈（搜尋範圍向外擴一圈半徑） */
      if (overlay === 'coverage') {
        var ex0 = clamp(tx0 - SERVICE_RADIUS, 0, c.w - 1); var ey0 = clamp(ty0 - SERVICE_RADIUS, 0, c.h - 1);
        var ex1 = clamp(tx1 + SERVICE_RADIUS, 0, c.w - 1); var ey1 = clamp(ty1 + SERVICE_RADIUS, 0, c.h - 1);
        for (ty = ey0; ty <= ey1; ty++) {
          for (tx = ex0; tx <= ex1; tx++) {
            tile = c.tiles[ty * c.w + tx];
            if (!tile || !SERVICES[tile.kind]) continue;
            var cx = view.x + (tx + 0.5) * s; var cy = view.y + (ty + 0.5) * s;
            var radius = SERVICE_RADIUS * s; var color = SERVICE_COLORS[tile.kind]; ctx.globalAlpha = 0.13;
            circle(ctx, cx, cy, radius, color); ctx.globalAlpha = 0.65; ctx.strokeStyle = color;
            ctx.lineWidth = 1.5; ctx.setLineDash([6, 5]); ctx.beginPath();
            ctx.arc(cx, cy, radius, 0, Math.PI * 2); ctx.stroke(); ctx.setLineDash([]);
            ctx.globalAlpha = 1; circle(ctx, cx, cy, Math.max(2.5, s * 0.14), color);
            circle(ctx, cx, cy, Math.max(1.2, s * 0.06), '#ffffff');
          }
        }
      }
      /* 第三層：災害特效與狀態徽章（覆蓋圖層之上仍可見） */
      for (ty = ty0; ty <= ty1; ty++) {
        sy = view.y + ty * s;
        for (tx = tx0; tx <= tx1; tx++) {
          tile = c.tiles[ty * c.w + tx];
          if (!tile) continue;
          sx = view.x + tx * s;
          if (tile.flooded) drawFloodEffect(ctx, sx, sy, s, tx, ty, tile.variant | 0, now);
          if (tile.burning > 0) drawFireEffect(ctx, tile, sx, sy, s, tx, ty, tile.variant | 0, now);
          drawBadges(ctx, tile, sx, sy, s);
        }
      }
      /* 地圖外框 */
      ctx.strokeStyle = 'rgba(15,25,15,0.7)'; ctx.lineWidth = 2; ctx.strokeRect(view.x, view.y, c.w * s, c.h * s);
      /* 懸停與工具預覽 */
      if (hover) drawHighlight(hover, 'rgba(255,255,255,0.14)', 'rgba(255,255,255,0.9)');
      if (preview) {
        drawHighlight(preview,
          preview.ok ? 'rgba(46,204,113,0.32)' : 'rgba(231,76,60,0.36)',
          preview.ok ? '#2ecc71' : '#e74c3c');
      }
    };

    renderer.drawMinimap = function (miniCanvas) {
      if (destroyed || !miniCanvas || !miniCanvas.getContext) return;
      var mctx = miniCanvas.getContext('2d');
      if (!mctx) return;
      var mw = miniCanvas.width || 0, mh = miniCanvas.height || 0;
      if (mw <= 0 || mh <= 0) return;
      mctx.setTransform(1, 0, 0, 1, 0, 0); mctx.globalAlpha = 1; rect(mctx, 0, 0, mw, mh, '#22331f');
      var c = renderer.city;
      if (!c || !c.tiles || !c.w || !c.h) return;
      var ts = Math.min(mw / c.w, mh / c.h); var ox = (mw - c.w * ts) / 2;
      var oy = (mh - c.h * ts) / 2; var cell = Math.max(1, Math.ceil(ts));
      for (var ty = 0; ty < c.h; ty++) {
        for (var tx = 0; tx < c.w; tx++) {
          var tile = c.tiles[ty * c.w + tx];
          if (!tile) continue;
          rect(mctx, ox + tx * ts, oy + ty * ts, cell, cell, minimapColor(tile));
        }
      }
      /* 檢視範圍框 */
      if (!cssW || !cssH) renderer.resize();
      var view = renderer.view; var vx = ox + (-view.x / view.scale) * ts;
      var vy = oy + (-view.y / view.scale) * ts; var vw = (cssW / view.scale) * ts; var vh = (cssH / view.scale) * ts;
      mctx.strokeStyle = 'rgba(0,0,0,0.65)'; mctx.lineWidth = 3; mctx.strokeRect(vx, vy, vw, vh);
      mctx.strokeStyle = '#ffffff'; mctx.lineWidth = 1.5; mctx.strokeRect(vx, vy, vw, vh);
      mctx.strokeStyle = 'rgba(0,0,0,0.5)'; mctx.lineWidth = 1; mctx.strokeRect(ox + 0.5, oy + 0.5, c.w * ts - 1, c.h * ts - 1);
    };

    renderer.destroy = function () {
      destroyed = true; hover = null; preview = null;
      ctx = null;
    };

    renderer.resize();
    if (city && city.w && city.h) {
      renderer.centerOn((city.w - 1) / 2, (city.h - 1) / 2);
    }
    return renderer;
  }

  KOS.cityRender = {
    OVERLAYS: OVERLAYS,
    TILE_COLORS: TILE_COLORS,
    overlayLegend: overlayLegend,
    create: create
  };
})();
